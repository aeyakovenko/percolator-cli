/** ROUND 5 -> 08abab6 WITH FUNDING: in-place upgrade of the five round-5 programs (06b4f17 -> 08abab6) and a move of the
 *  movable prizes onto two NEW Pyth-fed BTC / ETH markets that carry funding, on the SAME Dex.
 *
 *    npx tsx scripts/lean-mainnet-r5-migrate.ts            DRY (default): the MAINNET plan against the live round-5 state
 *                                                           (lean-mainnet-v2.json). Reads and simulates only: nothing is
 *                                                           sent, no file is written, no key is persisted.
 *    MIG_MANIFEST=<mirror.json> MIG_KEY_DIR=<its key dir> npx tsx scripts/lean-mainnet-r5-migrate.ts --devnet
 *                                                           the same steps EXECUTED on a devnet mirror made by
 *                                                           V2_REV=06b4f17 scripts/lean-v2-deploy.ts --devnet
 *    CONFIRM_MAINNET=yes npx tsx scripts/lean-mainnet-r5-migrate.ts --live     MAINNET
 *
 *  WHY IN PLACE (option a) and not fresh program ids (option b): see lean-devnet/08abab6/README.md "Migration". In short:
 *  no account size / offset / opcode changed, so every live account keeps working under 08abab6 — with ONE exception, the
 *  OracleAmm ctx (its LP pin @80 is zero: the 08abab6 matcher gives it no quote). And the two legacy bad-debt buffers
 *  (bufferAuth zero) can never be withdrawn: they leave only as bad-debt payments, or go to the reward pot when their
 *  market is resolved. They stay where they are in BOTH options; in place, one Dex / one vault / one set of keepers and
 *  one takeover portfolio serve the legacy markets and the funded ones.
 *
 *  Steps (each is recorded in the state file and skipped when done: a stopped run is resumed by running it again):
 *    0 preflight   programs (code hash, upgrade authority, program-data capacity), every account of the Dex (sizes ==
 *                  the v2 table), third-party portfolios / open legs, the LP's inventory, the money that can move.
 *                  REFUSES (before anything is sent) when a third party holds an open leg on a legacy market or the LP
 *                  holds inventory: both would lose their AMM exit at the matcher upgrade.
 *    1 upgrade     percolator, oracle_adapter, reward_module, insurance_module, oracle_amm_matcher (last): `solana program
 *                  extend` where the new ELF is larger than the program-data account, then `solana program deploy
 *                  --program-id <id>`; the on-chain sha256 must equal the 08abab6 build after each. From the matcher
 *                  upgrade on the legacy ctx gives no quote (605) — for good.
 *    2 close       the legacy long / short prize pair of each market, bilaterally (both portfolios are ours)
 *    3 insurance   withdraw our module receipts of the legacy pools (cooldown 0; the 1000 dead shares stay)
 *    4 rebalance   every prize portfolio to TARGET, the LP portfolio to 2 x TARGET (excess -> the funder, a shortfall
 *                  <- the funder)
 *    5 funded      steps 3..7 of scripts/lean-v2-deploy.ts on the upgraded programs and the same Dex, with the SAME
 *                  portfolios: two new markets with a funding cap (FUND_CAP_8H_BPS, default 5) and an adapter
 *                  fundingBpsPerStep (default 1), module insurance TARGET + buffer TARGET each (bufferAuth zero), a new
 *                  OracleAmm ctx pinned to the LP portfolio + SetPortfolioMatcher, the prize pairs reopened at 2x
 *    6 manifest    the new manifest (MIG_NEW_MANIFEST) gets the legacy markets as BTC0 / ETH0 (legacy: true) so the
 *                  liquidator and the monitor keep covering their buffers; the legacy manifest is NOT rewritten
 *  NOT done here: no keeper is stopped or started (the commands are printed).
 *
 *  TARGET (USDC per target on the funded markets; 10 targets: 4 prize portfolios, 2 x the LP's half, 2 insurance,
 *  2 buffers): TARGET_USD, default = floor((everything movable + the funder's USDC) / 10) to the cent — the layout that
 *  needs NO new USDC. TARGET_USD=694.20 keeps the round-5 size and needs the difference in the funder's token account.
 *  Env: MIG_MANIFEST, MIG_KEY_DIR, MIG_NEW_MANIFEST, MIG_STATE, TARGET_USD, FUND_CAP_8H_BPS, FUND_BPS_PER_STEP,
 *  V2_BUILD_DIR, SOLANA_CLI, SOLANA_RPC_URL. No secret is printed: keypairs are only loaded, RPC keys are masked. */
import { Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  LEAN_ABI, V2_CODE_BY_REV, V2_PROGRAMS, type V2Program, assertCluster, maskSecrets, manifestAbi, PORTFOLIO_SIZE, REWARD_CFG_SIZE, TRADE_MODE, SIDE, STATUS, POS_SCALE,
  trade, withLegRefresh, refreshLeg, withdrawCollateral, depositCollateral, snapshotDex, deriveDexVault, deriveInsPool, insWithdraw, parseInsPool, parseModuleInsReceipt, insShareValue,
  insModuleWithdrawReadyAt, INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, INS_POOL_MIN_RENT_LAMPORTS, parseMarket, parsePortfolio, parseAdapterConfig, parseOracleAmmCtx, parseRewardCfg, parseDex,
  type ClusterName, type VaultAccounts, type Portfolio,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, Checks, conservation, programCodeHash, parseUsd, sleep, detectV2Rev } from "./_r4-eth-lib.js";
import { pythCranker, simulate } from "./_r5-lib.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const LIVE = argv.includes("--live"), DEVNET = argv.includes("--devnet");
if (LIVE && DEVNET) throw new Error("pass either --devnet or --live");
const MODE: "dry" | "devnet" | "live" = LIVE ? "live" : DEVNET ? "devnet" : "dry";
const EXEC = MODE !== "dry";
const CLUSTER: ClusterName = DEVNET ? "devnet" : "mainnet";
if (LIVE && process.env.CONFIRM_MAINNET !== "yes") throw new Error("--live sends MAINNET transactions: set CONFIRM_MAINNET=yes");
if (DEVNET && (!process.env.MIG_MANIFEST || !process.env.MIG_KEY_DIR)) throw new Error("--devnet needs MIG_MANIFEST (the 06b4f17 mirror's manifest) and MIG_KEY_DIR (its key directory)");
const MANI_PATH = process.env.MIG_MANIFEST ?? `${REPO}/lean-mainnet-v2.json`;
const KEY_DIR = process.env.MIG_KEY_DIR ?? `${HOME}/.config/solana/lean-v2`;
const NEW_MANI_PATH = process.env.MIG_NEW_MANIFEST ?? (DEVNET ? MANI_PATH.replace(/\.json$/, ".funded.json") : `${REPO}/lean-mainnet-v2-funded.json`);
const STATE_PATH = process.env.MIG_STATE ?? NEW_MANI_PATH.replace(/\.json$/, ".migrate-state.json");
if (path.resolve(NEW_MANI_PATH) === path.resolve(MANI_PATH)) throw new Error("MIG_NEW_MANIFEST must not be the legacy manifest (it is never rewritten)");
const BUILD = process.env.V2_BUILD_DIR ?? "/home/ubuntu/build-tree/08abab6/0bf0352/percolator-lean/build";
const SOLANA_CLI = process.env.SOLANA_CLI ?? `${HOME}/.local/agave-latest/bin/solana`;
const FUNDER_KEY = `${HOME}/.config/solana/id.json`;
const rpcUrl = process.env.SOLANA_RPC_URL ?? `https://${CLUSTER}.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = makeConn(rpcUrl);
const funder = loadKp(FUNDER_KEY), O = funder.publicKey;
const FUND_CAP = process.env.FUND_CAP_8H_BPS ?? "5", FUND_STEP = process.env.FUND_BPS_PER_STEP ?? "1";
const NEW = V2_CODE_BY_REV["08abab6"], OLD = V2_CODE_BY_REV["06b4f17"];
const V2 = LEAN_ABI.v2;
const SYMS = ["BTC", "ETH"] as const;
type Sym = (typeof SYMS)[number];
/** the matcher goes last: its upgrade is the moment the legacy ctx stops quoting */
const UPGRADE_ORDER: V2Program[] = ["percolator", "oracle_adapter", "reward_module", "insurance_module", "oracle_amm_matcher"];
const CENT = 10_000n;
/** the loader refuses an ExtendProgram of less than 10,240 bytes (unless it reaches the maximum size) */
const MIN_EXTEND = 10_240;

const ck = new Checks();
const say = (l: string) => console.log(maskSecrets(l));
const sol = (lamports: number | bigint) => (Number(lamports) / 1e9).toFixed(5);
const sha256File = (p: string) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const rent = (n: number) => conn.getMinimumBalanceForRentExemption(n);
const legacy = readManifest(MANI_PATH);
if (manifestAbi(legacy) !== "v2") throw new Error(`${MANI_PATH} is not a v2 manifest`);
if ((String(legacy.cluster ?? "mainnet").startsWith("devnet") ? "devnet" : "mainnet") !== CLUSTER) throw new Error(`${MANI_PATH} is a ${legacy.cluster} manifest, this run is ${CLUSTER}`);
const st: any = EXEC && fs.existsSync(STATE_PATH) ? JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) : { steps: {}, signatures: {} };
const saveState = () => { if (EXEC) { fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true }); const t = `${STATE_PATH}.tmp-${process.pid}`; fs.writeFileSync(t, JSON.stringify(st, null, 2) + "\n"); fs.renameSync(t, STATE_PATH); } };
async function send(label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 600_000): Promise<string> {
  if (!EXEC) throw new Error("send() in a DRY run");
  await assertCluster(conn, CLUSTER);                       // before EVERY signature
  const s = await sendTx(conn, funder, ixs, signers, cu);
  st.signatures[label] = s; saveState();
  say(`    tx ${label}: ${s}`);
  await sleep(700);
  return s;
}
const P = new PublicKey(legacy.percolator), ADP = new PublicKey(legacy.oracleAdapter), INSM = new PublicKey(legacy.insuranceModule), AMM = new PublicKey(legacy.oracleAmmMatcher), DEX = new PublicKey(legacy.dex);
const MINT = new PublicKey(legacy.usdc);
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const PRIZE_NAMES = ["btcLong", "btcShort", "ethLong", "ethShort"] as const;
const prizeKey = (n: string) => new PublicKey(legacy.prizes[n]);
const LP = new PublicKey(legacy.prizes.ammLp);
const pfl = async (k: PublicKey): Promise<Portfolio> => parsePortfolio((await acct(conn, k))!);
const tokenBal = (k: PublicKey) => conn.getTokenAccountBalance(k).then((b) => BigInt(b.value.amount)).catch(() => 0n);
const openLegsOf = (p: Portfolio) => p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
const conserve = async (what: string) => { const c = await conservation(conn, P, DEX); ck.ok(c.ok, `conservation after ${what}: V == SPL == C + I + R + F + B ${c.line}`); return c; };

(async () => {
  await assertCluster(conn, CLUSTER);
  say(`round 5 -> 08abab6 with funding — ${MODE === "dry" ? "DRY RUN (mainnet plan; nothing is sent, nothing is written)" : MODE === "devnet" ? "DEVNET (executing)" : "MAINNET LIVE"}`);
  say(`legacy manifest ${MANI_PATH} (commit ${legacy.commit}) | new manifest ${NEW_MANI_PATH}${EXEC ? "" : " (not written in DRY)"} | keys ${KEY_DIR} | funder / upgrade authority ${O.toBase58()}`);

  // ------------------------------------------------------------------ 0 preflight
  say("\n[0a local 08abab6 build]");
  for (const p of V2_PROGRAMS) {
    const f = `${BUILD}/${p}.so`, size = fs.statSync(f).size;
    ck.ok(size === NEW[p].len && sha256File(f) === NEW[p].sha256, `${p}.so: ${size} B sha256 ${NEW[p].sha256.slice(0, 16)}… == the pinned 08abab6 build${NEW[p].sha256 === OLD[p].sha256 ? " (byte-identical to the 06b4f17 ELF)" : ` (06b4f17: ${OLD[p].len} B ${OLD[p].sha256.slice(0, 8)}…)`}`);
  }
  if (ck.fails.length) throw new Error("the local build is not the pinned 08abab6 build");

  say("\n[0b programs on chain]");
  const progs = {} as Record<V2Program, { id: PublicKey; rev: string; capacity: number; extend: number; done: boolean }>;
  let solExtend = 0, solBuffers = 0;
  for (const p of V2_PROGRAMS) {
    const id = new PublicKey(legacy.programs[p].id);
    const d = await detectV2Rev(conn, p, id, legacy), h = await programCodeHash(conn, id, NEW[p].len);
    if (!h) throw new Error(`${p} ${id.toBase58()} is not an upgradeable program`);
    const done = h.sha256 === NEW[p].sha256 && h.restZero, missing = Math.max(0, NEW[p].len - h.codeLen), extend = missing > 0 ? Math.max(missing, MIN_EXTEND) : 0;
    progs[p] = { id, rev: d.source === "code" ? d.rev : "unknown", capacity: h.codeLen, extend, done };
    ck.ok(d.source === "code" && h.authority === O.toBase58(), `${p} ${id.toBase58()}: deployed code = ${d.source === "code" ? d.rev : `UNKNOWN (sha256 ${d.sha256?.slice(0, 16)}…)`}, upgrade authority ${h.authority ?? "NONE"}${h.authority === O.toBase58() ? " = funder" : " != funder"}; program data holds ${h.codeLen} B, the 08abab6 ELF is ${NEW[p].len} B${done ? " — ALREADY 08abab6" : extend > 0 ? ` -> ${missing} B short: ExtendProgram by ${extend} B first (the loader's minimum is ${MIN_EXTEND} B)` : " (fits)"}`);
    // step 5 runs the deploy runbook with V2_KEY_DIR = this directory: it takes each program id from <program>-keypair.json
    // there. A missing or different key would make it deploy a NEW program instead of using the upgraded one.
    const kf = `${KEY_DIR}/${p}-keypair.json`;
    ck.ok(fs.existsSync(kf) && loadKp(kf).publicKey.equals(id), `${p}: ${KEY_DIR}/${p}-keypair.json is the key of ${id.toBase58()} (the runbook of step 5 finds the existing program, it does not deploy)`);
    if (!done) {
      const rBuf = await rent(37 + NEW[p].len);
      solExtend += extend * 6960; solBuffers = Math.max(solBuffers, rBuf);   // rent is 6,960 lamports per byte
    }
  }

  say("\n[0c accounts of the Dex: layout]");
  const snap = await snapshotDex(conn, P, DEX);
  const dexInfo = await conn.getAccountInfo(DEX, "confirmed");
  ck.ok(dexInfo!.data.length === V2.sizes.dex && snap.dex.abi === "v2", `Dex ${DEX.toBase58()}: ${dexInfo!.data.length} B == the v2 table (${V2.sizes.dex} B, unchanged at 08abab6); nextMarketId ${snap.dex.nextMarketId}`);
  const mkt = {} as Record<Sym, { key: PublicKey; m: ReturnType<typeof parseMarket>; adapterCfg: PublicKey }>;
  for (const s of SYMS) {
    const e = legacy.markets[s], key = new PublicKey(e.market), info = await conn.getAccountInfo(key, "confirmed"), m = parseMarket(Buffer.from(info!.data));
    const ai = await conn.getAccountInfo(new PublicKey(e.adapterCfg), "confirmed"), a = parseAdapterConfig(Buffer.from(ai!.data));
    mkt[s] = { key, m, adapterCfg: new PublicKey(e.adapterCfg) };
    ck.ok(info!.data.length === V2.sizes.market && m.status === STATUS.ACTIVE && m.fundingCfg === 0n && ai!.data.length === V2.sizes.adapterCfg && a.fundingBpsPerStep === 0n,
      `legacy ${s} market ${e.market} (id ${m.marketId}): ${info!.data.length} B, ACTIVE, fundingCfg ${m.fundingCfg} (frozen at birth: this market can never carry funding); adapter cfg ${ai!.data.length} B, fundingBpsPerStep ${a.fundingBpsPerStep} — under the 08abab6 adapter its crank passes no funding, as now`);
    ck.ok(m.bufferAuth === null && (m.buffer ?? 0n) > 0n, `legacy ${s} buffer $${U(m.buffer ?? 0n)}, bufferAuth ZERO: nobody can withdraw it (op 25 fails 102 for everyone). It stays on this market; it leaves only as bad-debt payments, or to the market's reward pot when the market is resolved`);
  }
  const ctxInfo = await conn.getAccountInfo(new PublicKey(legacy.ammVault.ctx), "confirmed"), ctx = parseOracleAmmCtx(Buffer.from(ctxInfo!.data));
  ck.ok(ctxInfo!.data.length === V2.sizes.oracleAmmCtx, `legacy OracleAmm ctx ${legacy.ammVault.ctx}: ${ctxInfo!.data.length} B (unchanged size); LP pin @80 = ${ctx.lpPfl?.toBase58() ?? "ZERO"} — ${ctx.lpPfl === null ? "the 08abab6 matcher requires lpPfl == ctx.lpPfl: EVERY quote on this ctx fails 605 from the matcher upgrade on. A new ctx (pinned to the LP portfolio) + SetPortfolioMatcher replaces it; the legacy markets are not listed in it" : "already pinned"}`);
  ck.ok((await conn.getAccountInfo(LP, "confirmed"))!.data.length === PORTFOLIO_SIZE, `portfolios: ${snap.portfolios.length} on the Dex, ${PORTFOLIO_SIZE} B each (layout unchanged)`);

  say("\n[0d who is on the Dex]");
  const liqOwner = legacy.liquidator?.owner as string | undefined;
  const names = new Map<string, string>();
  for (const n of PRIZE_NAMES) names.set(legacy.prizes[n], n);
  names.set(legacy.prizes.ammLp, "ammLp");
  for (const [k, v] of Object.entries<string>(legacy.liquidator?.portfolios ?? {})) names.set(v, `liquidator.${k}`);
  const legacyMarketKeys = new Set(SYMS.map((s) => mkt[s].key.toBase58()));
  let thirdCapital = 0n, thirdLegs = 0;
  for (const row of snap.portfolios) {
    const a = row.address.toBase58(), p = row.data, legs = openLegsOf(p), name = names.get(a);
    const ours = p.owner.equals(O) || p.owner.toBase58() === liqOwner;
    const legTxt = legs.length ? legs.map((l) => `market ${l.marketId} ${l.side === SIDE.LONG ? "LONG" : "SHORT"} ${l.rawBasis}`).join(", ") : "no open leg";
    if (!ours) { thirdCapital += p.capital + p.totalLockedMm; thirdLegs += legs.filter((l) => legacyMarketKeys.has(l.market.toBase58())).length; }
    say(`  ${ours ? "ours       " : "THIRD PARTY"} ${a} ${name ?? (ours ? "(unnamed)" : "")} owner ${p.owner.toBase58()}: capital $${U(p.capital)} + locked $${U(p.totalLockedMm)}; ${legTxt}`);
  }
  // START CONDITIONS are enforced only while the step they protect is still ahead: a resumed run finds the LP re-bound
  // (and possibly holding inventory), the money moved, and may find new bilateral legs on the legacy markets
  const matcherDone = !!st.steps["upgrade.oracle_amm_matcher"];
  if (matcherDone) say(`  (resumed after the matcher upgrade: third-party legs on the legacy markets now ${thirdLegs}, not a start condition any more)`);
  else ck.ok(thirdLegs === 0, `third-party open legs on the legacy markets: ${thirdLegs}${thirdLegs ? " — REFUSING: their AMM exit ends at the matcher upgrade (wait until they are closed, or migrate with a ctx that lists the legacy markets)" : " (third-party collateral on the Dex: $" + U(thirdCapital) + " — WithdrawCollateral is untouched by the upgrade)"}`);
  const lp0 = await pfl(LP);
  if (st.steps.rebalanced) say(`  (resumed after the rebalance: AMM LP ${LP.toBase58()} capital $${U(lp0.capital)} + locked $${U(lp0.totalLockedMm)}, ${openLegsOf(lp0).length} open legs, bound to ${lp0.matcherCtx.toBase58()})`);
  else ck.ok(openLegsOf(lp0).length === 0 && (matcherDone || lp0.matcherCtx.toBase58() === legacy.ammVault.ctx), `AMM LP ${LP.toBase58()}: ${openLegsOf(lp0).length} open legs (must be 0: the legacy ctx cannot unwind inventory after the matcher upgrade), capital $${U(lp0.capital)}, bound to the legacy ctx`);

  say("\n[0e the money]");
  const slot = BigInt(await conn.getSlot("confirmed"));
  let pairTotal = 0n, closeFees = 0n, insCash = 0n, buffers = 0n;
  const ins = {} as Record<Sym, { receipt: PublicKey; shares: bigint; cash: bigint; ready: boolean }>;
  const pairs = {} as Record<Sym, { L: PublicKey; S: PublicKey; qty: bigint }>;
  for (const s of SYMS) {
    const m = mkt[s].m, L = prizeKey(`${s.toLowerCase()}Long`), S = prizeKey(`${s.toLowerCase()}Short`), pl = await pfl(L), ps = await pfl(S);
    const ll = openLegsOf(pl).find((l) => l.market.equals(mkt[s].key)), ls = openLegsOf(ps).find((l) => l.market.equals(mkt[s].key));
    const qty = ll && ls ? (ll.rawBasis < ls.rawBasis ? ll.rawBasis : ls.rawBasis) : 0n;
    pairs[s] = { L, S, qty };
    const notional = (qty * m.markPrice) / POS_SCALE, fee = 2n * ((notional * m.tradeFeeBps) / 10_000n);
    const eq = pl.capital + pl.totalLockedMm + ps.capital + ps.totalLockedMm;
    // the pair's settled value: both portfolios' equity + what the market's pot holds for the unsettled winner (R_m) — every
    // other claim on R_m is 0 while the pair is the market's whole open interest
    const whole = m.oiLong === qty && m.oiShort === qty;
    const pending = whole ? m.realizedPool : 0n;
    pairTotal += eq + pending - fee; closeFees += fee; buffers += m.buffer ?? 0n;
    say(`  ${s} prize pair: long ${L.toBase58()} $${U(pl.capital + pl.totalLockedMm)}, short ${S.toBase58()} $${U(ps.capital + ps.totalLockedMm)}, ${qty} units each (notional $${U(notional)})${whole ? `; the market's pot R_m $${U(m.realizedPool)} is the unsettled winner's` : " — NOT the market's whole open interest: R_m is left out of the estimate"}; closing costs 2 x ${m.tradeFeeBps} bps = $${U(fee)} (to the legacy reward pot)`);
    const pool = deriveInsPool(INSM, mkt[s].key)[0], pb = await acct(conn, pool), rb = legacy.markets[s].insReceipt ? await acct(conn, new PublicKey(legacy.markets[s].insReceipt)) : null;
    if (pb && rb) {
      const pl2 = parseInsPool(pb), rc = parseModuleInsReceipt(rb), v = insShareValue(rc.shares, pl2.totalShares, m), rdy = insModuleWithdrawReadyAt(pl2, rc, slot);
      ins[s] = { receipt: new PublicKey(legacy.markets[s].insReceipt), shares: rc.shares, cash: v.cash, ready: rdy.ready };
      insCash += v.cash;
      ck.ok(rc.owner.equals(O) && rdy.ready && m.insFronted === 0n, `${s} insurance: I $${U(m.insurance)}, fronted $${U(m.insFronted)}; our module receipt holds ${rc.shares} of ${pl2.totalShares} shares = $${U(v.cash)} cash, withdrawable ${rdy.ready ? "now (cooldown " + pl2.cooldownSlots + " slots)" : `from slot ${rdy.readySlot}`}; ${pl2.totalShares - rc.shares} shares stay behind (dead shares + anybody else's): $${U(m.insurance - v.cash)}`);
    } else { ins[s] = { receipt: PublicKey.default, shares: 0n, cash: 0n, ready: true }; ck.ok(st.steps[`insurance.${s}`] !== undefined, `${s} insurance: no module pool / receipt found (${st.steps[`insurance.${s}`] ? "already withdrawn" : "MISSING"})`); }
  }
  const lpCap = lp0.capital + lp0.totalLockedMm, funderUsdc = await tokenBal(fTok), funderSol = await conn.getBalance(O);
  // prize portfolios that are already flat (a resumed run) count with their capital
  const movable = st.steps.target ? BigInt(st.steps.target.movable) : pairTotal + insCash + lpCap;
  // auto: everything movable + the funder's USDC, less a $1 cushion (the closing prices and fees are estimates until
  // step 2 has run), split over the 10 funded targets, to the cent. Without TARGET_USD an executing run fixes it in
  // step 4 from the amounts actually there.
  const CUSHION = 1_000_000n;
  const autoOf = (total: bigint) => (((total > CUSHION ? total - CUSHION : 0n) / 10n) / CENT) * CENT;
  let TARGET = st.steps.target ? BigInt(st.steps.target.target) : process.env.TARGET_USD ? parseUsd(process.env.TARGET_USD) : autoOf(movable + funderUsdc);
  const need10 = 10n * TARGET, short = need10 > movable + funderUsdc ? need10 - (movable + funderUsdc) : 0n;
  say(`  movable: prize pairs $${U(pairTotal)} (after $${U(closeFees)} of closing fees) + insurance receipts $${U(insCash)} + AMM LP $${U(lpCap)} = $${U(movable)}; funder holds $${U(funderUsdc)} USDC, ${sol(funderSol)} SOL`);
  say(`  NOT movable: the two legacy buffers $${U(buffers)} (bufferAuth zero). They stay on the legacy markets, which stay ACTIVE and are kept cranked: 2 further targets of $${U(buffers / 2n)}. If a legacy market is ever resolved its buffer goes to its reward pot and is auctioned for burned wSOL — to us it is lost either way`);
  say(`  TARGET per funded target: $${U(TARGET)}${process.env.TARGET_USD || st.steps.target ? "" : " (auto: no new USDC needed; an estimate until the pairs are closed — fixed in step 4)"} x 10 = $${U(need10)}${short > 0n ? ` — SHORT by $${U(short)}: put that much USDC into ${fTok.toBase58()} first` : `; left with the funder afterwards: $${U(movable + funderUsdc - need10)}`}`);
  say(`  the round-5 size $694.20 x 10 = $6,942.00 on the funded markets would need $${U(6_942_000_000n > movable + funderUsdc ? 6_942_000_000n - movable - funderUsdc : 0n)} of NEW USDC (the legacy buffers hold $${U(buffers)})`);
  say(`  bounty after the migration at TARGET $${U(TARGET)}: 10 funded targets $${U(need10)} + 2 legacy buffers $${U(buffers)} = $${U(need10 + buffers)} in 12 targets (now: $${U(movable + buffers)} in 10)`);
  if (st.steps.target) say(`  (resumed: TARGET $${U(TARGET)} was fixed at the rebalance from $${U(BigInt(st.steps.target.totalAtRebalance))})`);
  else ck.ok(short === 0n, `USDC: 10 x $${U(TARGET)} <= movable $${U(movable)} + funder $${U(funderUsdc)}`);
  // SOL: extends + the largest transient deploy buffer + the new accounts of step 5
  const newRent = 2 * ((await rent(V2.sizes.market)) + (await rent(V2.sizes.adapterCfg)) + (await rent(REWARD_CFG_SIZE)) + 3 * (await rent(165)) + Number(INS_POOL_MIN_RENT_LAMPORTS) + (await rent(MODULE_INS_RECEIPT_SIZE))) + (await rent(V2.sizes.oracleAmmCtx));
  const fees = 0.02e9;
  ck.ok(funderSol > solExtend + solBuffers + newRent + fees, `SOL: ExtendProgram rent ${sol(solExtend)} + new accounts ${sol(newRent)} (2 markets, adapters, pools, receipts, reward cfgs + token accounts, 1 ctx) + fees ~${sol(fees)} = ${sol(solExtend + newRent + fees)} spent; a transient deploy buffer of up to ${sol(solBuffers)} per upgrade (refunded); funder holds ${sol(funderSol)}`);
  await conserve("the preflight (nothing sent)");

  // ---- simulations against the present state (sigVerify off; nothing is sent)
  say("\n[0f simulations on the present state]");
  for (const s of SYMS) {
    if (pairs[s].qty === 0n) { say(`  ${s}: no open prize pair (already closed)`); continue; }
    const ixs = (await withLegRefresh(conn, [trade(P, { dex: DEX, market: mkt[s].key, longPortfolio: pairs[s].L, longOwner: O, shortPortfolio: pairs[s].S, shortOwner: O, mode: TRADE_MODE.CLOSE as any, qty: pairs[s].qty })], { percolator: P })).instructions;
    const r = await simulate(conn, O, ixs);
    ck.ok(r.ok, `${s}: bilateral close of the prize pair (${pairs[s].qty} units, Trade mode 1, ${ixs.length} instructions) simulates ${r.name} (${r.cu} CU)`);
    if (ins[s].shares > 0n) {
      const ri = await simulate(conn, O, [insWithdraw(INSM, VA, { market: mkt[s].key, receipt: ins[s].receipt, owner: O, percolatorProgram: P, destToken: fTok, burnShares: ins[s].shares })]);
      ck.ok(ri.ok, `${s}: InsuranceModule Withdraw of all ${ins[s].shares} shares simulates ${ri.name} (${ri.cu} CU)`);
    }
  }
  if (!st.steps.rebalanced && lpCap > 2n * TARGET) { const r = await simulate(conn, O, [withdrawCollateral(P, VA, { portfolio: LP, owner: O, destToken: fTok, amount: lpCap - 2n * TARGET })]); ck.ok(r.ok, `AMM LP: WithdrawCollateral of the excess $${U(lpCap - 2n * TARGET)} (down to 2 x TARGET) simulates ${r.name}`); }

  if (!EXEC) {
    say("\n[PLAN]");
    say(`  1 upgrade in place, in this order: ${UPGRADE_ORDER.filter((p) => !progs[p].done).map((p) => `${p}${progs[p].extend ? ` (extend +${progs[p].extend} B)` : ""}`).join(", ") || "nothing (all five are 08abab6)"}; a program whose deployed sha256 already equals the 08abab6 build (reward_module, insurance_module: the same ELF in both revisions) is not touched`);
    say(`    the live keepers keep cranking the legacy markets through the upgrade (the client detects the adapter revision by code hash; the legacy markets carry no funding under either adapter). From the matcher upgrade on the legacy ctx ${legacy.ammVault.ctx} gives no quote`);
    say(`  2 close the BTC and the ETH prize pair bilaterally (Pyth crank + Trade mode 1), settle any pending gain`);
    say(`  3 withdraw the two insurance receipts: $${U(insCash)} to ${fTok.toBase58()}`);
    say(`  4 rebalance: each of the 4 prize portfolios to $${U(TARGET)}, the LP to $${U(2n * TARGET)}`);
    say(`  5 scripts/lean-v2-deploy.ts steps 3..7 on the same program ids / Dex / portfolios (V2_KEY_DIR=${KEY_DIR}): markets BTC, ETH with funding cap ${FUND_CAP} bps / 8 h + adapter fundingBpsPerStep ${FUND_STEP}, module insurance $${U(TARGET)} + buffer $${U(TARGET)} each (bufferAuth zero), tight OracleAmm ctx pinned to ${LP.toBase58()} + SetPortfolioMatcher, prize pairs at 2x ($${U(2n * TARGET)} notional per leg)`);
    say(`  6 new manifest ${path.basename(NEW_MANI_PATH)}: markets BTC / ETH (funded) + BTC0 / ETH0 (the legacy markets, legacy: true); the legacy manifest ${path.basename(MANI_PATH)} is not rewritten`);
    say(`  keepers / liquidator (NOT touched by this script; lean-devnet/08abab6/README.md "Keepers and liquidator"): the running keepers keep cranking the legacy markets. Once ${path.basename(NEW_MANI_PATH)} is complete the cron start scripts (this client on master) start the funded markets' keepers by themselves; the running LIQUIDATOR must be stopped once so that the next cron run starts it on the new manifest. By hand, the same thing is:`);
    say(`    LEAN_R5_KEEPERS_ENV=~/.lean-r5-funded-keepers.env (LEAN_MANIFEST=${path.basename(NEW_MANI_PATH)} PYTH_SEED_TAG=fd — REQUIRED while the legacy keepers run with the same fee payer: both sets post the same Pyth feeds and would otherwise fight over one encoded-VAA scratch account; devnet: every post failed) scripts/lean-r5-keepers-start.sh`);
    say(`    legacy markets, once the funded keepers run: the same start script with a second settings file — LEAN_MANIFEST=${path.basename(NEW_MANI_PATH)} R5_KEEPER_SYMBOLS="BTC0 ETH0" PYTH_SEED_TAG=lg THRESHOLD_BPS=50 FEED_MAX_AGE_S=0 (PYTH_SEED_TAG: two keeper sets with one fee payer and one Pyth feed must not share the encoded-VAA scratch account; no AMM reads their feed any more; the liveness push at 0.4 x maxStaleness = every ~24 min keeps them out of StartWindDown, which anyone may call after 9000 slots without an oracle update)`);
    say(`\nR5-MIGRATE DRY: ${ck.pass} ok, ${ck.fails.length} failed — nothing was sent, no file was written`);
    process.exit(ck.fails.length ? 1 : 0);
  }
  if (ck.fails.length) throw new Error(`preflight failed (${ck.fails.length}): nothing was sent`);

  // ------------------------------------------------------------------ 1 upgrade in place
  say("\n[1 upgrade the five programs in place]");
  const cli = (args: string[]) => {
    const r = spawnSync(SOLANA_CLI, [...args, "-u", rpcUrl, "-k", FUNDER_KEY], { encoding: "utf8", maxBuffer: 1 << 24 });
    // the CLI prints a recovery seed phrase for the intermediate buffer keypair: keep only the result lines
    return `${r.stdout ?? ""}\n${r.stderr ?? ""}`.split("\n").filter((l) => /^(Program Id|Signature|Error|error|Extended)/.test(l));
  };
  for (const p of UPGRADE_ORDER) {
    const id = progs[p].id;
    let h = await programCodeHash(conn, id, NEW[p].len);
    if (h && h.sha256 === NEW[p].sha256 && h.restZero) { say(`  ${p} ${id.toBase58()}: already 08abab6`); st.steps[`upgrade.${p}`] ??= { at: new Date().toISOString(), note: "found upgraded" }; saveState(); continue; }
    await assertCluster(conn, CLUSTER);
    if (p === "oracle_amm_matcher") {
      // the preflight is minutes old by now, and this upgrade ends every exit through the legacy ctx: look again
      const now = await snapshotDex(conn, P, DEX);
      const strangers = now.portfolios.filter((r) => !(r.data.owner.equals(O) || r.data.owner.toBase58() === liqOwner) && openLegsOf(r.data).some((l) => legacyMarketKeys.has(l.market.toBase58())));
      const lpNow = now.portfolios.find((r) => r.address.equals(LP));
      const lpLegs = lpNow ? openLegsOf(lpNow.data).length : 0;
      ck.ok(strangers.length === 0 && lpLegs === 0, `re-check before the matcher upgrade: third-party portfolios with an open leg on a legacy market ${strangers.length}${strangers.length ? ` (${strangers.map((r) => r.address.toBase58()).join(", ")})` : ""}, LP open legs ${lpLegs}`);
      if (ck.fails.length) throw new Error("somebody holds a position that needs the legacy AMM: STOPPING before the matcher upgrade (core and adapter are upgraded, which changes nothing for the legacy markets; run again once the legs are closed)");
    }
    if (h!.codeLen < NEW[p].len) {
      const add = Math.max(NEW[p].len - h!.codeLen, MIN_EXTEND);
      say(`  ${p}: ExtendProgram ${id.toBase58()} by ${add} B …`);
      for (const l of cli(["program", "extend", id.toBase58(), String(add)])) say(`    ${l}`);
      for (let i = 0; i < 20; i++) { h = await programCodeHash(conn, id, NEW[p].len); if (h && h.codeLen >= NEW[p].len) break; await sleep(1500); }
      if (!h || h.codeLen < NEW[p].len) throw new Error(`${p}: the program data account was not extended`);
    }
    say(`  ${p}: upgrading ${id.toBase58()} to the 08abab6 ELF (${NEW[p].len} B) …`);
    const lines = cli(["program", "deploy", `${BUILD}/${p}.so`, "--program-id", id.toBase58(), "--upgrade-authority", FUNDER_KEY]);
    for (const l of lines) say(`    ${l}`);
    const sig = lines.map((l) => /^Signature: (\S+)/.exec(l)?.[1]).find(Boolean);
    for (let i = 0; i < 30; i++) { h = await programCodeHash(conn, id, NEW[p].len); if (h && h.sha256 === NEW[p].sha256 && h.restZero) break; await sleep(1500); }
    ck.ok(!!h && h.sha256 === NEW[p].sha256 && h.restZero && h.authority === O.toBase58(), `${p} ${id.toBase58()}: on-chain code sha256 ${h?.sha256.slice(0, 16)}… == the 08abab6 build (${NEW[p].len} B), upgrade authority = funder`);
    if (ck.fails.length) throw new Error(`upgrade of ${p} failed: stopping (run again to resume)`);
    st.steps[`upgrade.${p}`] = { at: new Date().toISOString(), sig: sig ?? null, slot: await conn.getSlot("confirmed") }; saveState();
  }
  await conserve("the upgrade");
  // the legacy markets must still take a crank under the new adapter + core
  for (const s of SYMS) {
    if (st.steps[`postUpgradeCrank.${s}`]) continue;
    const cr = pythCranker(conn, funder, { adapter: ADP, adapterCfg: mkt[s].adapterCfg, percolator: P, market: mkt[s].key, feedId: legacy.pythOracle.markets[s].feedId, symbol: s, shardId: legacy.pythOracle.shardId, treasuryId: legacy.pythOracle.treasuryId, seedTag: "mig", log: () => undefined });
    const c = await cr.crank();
    ck.ok(true, `legacy ${s}: a Pyth crank through the UPGRADED adapter + core landed (mark $${U(c.market.markPrice)}, slot ${c.market.lastOracleSlot})`);
    st.steps[`postUpgradeCrank.${s}`] = { at: new Date().toISOString(), sig: c.sig }; saveState();
  }

  // ------------------------------------------------------------------ 2 close the legacy prize pairs
  say("\n[2 close the legacy prize pairs]");
  for (const s of SYMS) {
    const { L, S } = pairs[s];
    if (st.steps[`close.${s}`]) { say(`  ${s}: already closed`); continue; }
    for (let i = 0; i < 6; i++) {
      const pl = await pfl(L), ps = await pfl(S);
      const ll = openLegsOf(pl).find((l) => l.market.equals(mkt[s].key)), ls = openLegsOf(ps).find((l) => l.market.equals(mkt[s].key));
      if (!ll && !ls) break;
      if (!ll || !ls) throw new Error(`${s}: only one of the two prize legs is open — not a bilateral pair any more; stopping`);
      const qty = ll.rawBasis < ls.rawBasis ? ll.rawBasis : ls.rawBasis;
      try {
        const cr = pythCranker(conn, funder, { adapter: ADP, adapterCfg: mkt[s].adapterCfg, percolator: P, market: mkt[s].key, feedId: legacy.pythOracle.markets[s].feedId, symbol: s, shardId: legacy.pythOracle.shardId, treasuryId: legacy.pythOracle.treasuryId, seedTag: "mig", log: () => undefined });
        await cr.crank();
        await send(`${s}.close-legacy-pair`, (await withLegRefresh(conn, [trade(P, { dex: DEX, market: mkt[s].key, longPortfolio: L, longOwner: O, shortPortfolio: S, shortOwner: O, mode: TRADE_MODE.CLOSE as any, qty })], { percolator: P })).instructions);
      } catch (e) { if (i >= 5) throw e; say(`    retry ${s} close (${maskSecrets(String((e as Error).message)).slice(0, 160)})`); await sleep(1500); }
    }
    // a gain that was left pending on a flat slot is realized by a RefreshLeg
    for (const k of [L, S]) for (let i = 0; i < 4; i++) {
      const p = await pfl(k), pend = p.legs.find((l) => l.market.equals(mkt[s].key) && l.posPnl > 0n);
      if (!pend) break;
      await send(`${s}.realize.${k.toBase58().slice(0, 6)}.${i}`, [refreshLeg(P, { dex: DEX, market: mkt[s].key, portfolio: k })]);
    }
    const pl = await pfl(L), ps = await pfl(S), m = parseMarket((await acct(conn, mkt[s].key))!);
    ck.ok(!openLegsOf(pl).some((l) => l.market.equals(mkt[s].key)) && !openLegsOf(ps).some((l) => l.market.equals(mkt[s].key)),
      `${s}: prize pair closed — long $${U(pl.capital)}, short $${U(ps.capital)} (sum $${U(pl.capital + ps.capital)}); legacy market oi ${m.oiLong}/${m.oiShort}, R_m $${U(m.realizedPool)}, P+ $${U(m.totalPosPnl)}`);
    if (ck.fails.length) throw new Error(`${s}: the legacy prize pair is not closed: stopping`);
    st.steps[`close.${s}`] = { at: new Date().toISOString() }; saveState();
  }
  await conserve("closing the legacy pairs");

  // ------------------------------------------------------------------ 3 withdraw the legacy insurance receipts
  say("\n[3 withdraw the legacy insurance receipts]");
  for (const s of SYMS) {
    if (!legacy.markets[s].insReceipt) continue;
    const rb = await acct(conn, new PublicKey(legacy.markets[s].insReceipt));
    const rc = rb ? parseModuleInsReceipt(rb) : null;
    if (rc && rc.shares > 0n) {
      const before = await tokenBal(fTok);
      await send(`${s}.withdraw-legacy-insurance`, [insWithdraw(INSM, VA, { market: mkt[s].key, receipt: new PublicKey(legacy.markets[s].insReceipt), owner: O, percolatorProgram: P, destToken: fTok, burnShares: rc.shares })]);
      const got = (await tokenBal(fTok)) - before, m = parseMarket((await acct(conn, mkt[s].key))!);
      ck.ok(got > 0n, `${s}: insurance receipt withdrawn: ${rc.shares} shares -> $${U(got)}; the legacy market keeps I $${U(m.insurance)} (dead shares)`);
      st.steps[`insurance.${s}`] = { at: new Date().toISOString(), shares: rc.shares.toString(), cash: got.toString() }; saveState();
    } else say(`  ${s}: receipt already empty`);
  }
  await conserve("the insurance withdrawals");

  // ------------------------------------------------------------------ 4 rebalance to TARGET
  say("\n[4 rebalance the prize portfolios and the LP]");
  if (st.steps.rebalanced) say(`  already done (TARGET $${U(TARGET)})`);
  else {
    const caps: [string, PublicKey, bigint, bigint][] = [];
    for (const n of PRIZE_NAMES) { const p = await pfl(prizeKey(n)); caps.push([n, prizeKey(n), p.capital, TARGET]); }
    { const p = await pfl(LP); if (openLegsOf(p).length) throw new Error("the AMM LP holds inventory: cannot resize it"); caps.push(["ammLp", LP, p.capital, 2n * TARGET]); }
    if (!st.steps.target) {
      const total = caps.reduce((a, c) => a + c[2], 0n) + (await tokenBal(fTok));
      if (!process.env.TARGET_USD) { TARGET = autoOf(total); say(`  TARGET fixed from what is there now ($${U(total)}): $${U(TARGET)} per funded target`); for (const c of caps) c[3] = c[0] === "ammLp" ? 2n * TARGET : TARGET; }
      const need = 10n * TARGET;
      // 6 x TARGET stay in the portfolios, 4 x TARGET (two insurance + two buffer deposits) come from the funder in step 5
      if (total < need) throw new Error(`after closing and withdrawing there is $${U(total)} for 10 x $${U(TARGET)} = $${U(need)}: SHORT by $${U(need - total)} — lower TARGET_USD or add USDC to ${fTok.toBase58()}`);
      st.steps.target = { target: TARGET.toString(), movable: movable.toString(), totalAtRebalance: total.toString(), at: new Date().toISOString() }; saveState();
    }
    for (const [n, k, cap, want] of caps.filter((c) => c[2] > c[3])) await send(`rebalance.withdraw.${n}`, [withdrawCollateral(P, VA, { portfolio: k, owner: O, destToken: fTok, amount: cap - want })]);
    for (const [n, k, cap, want] of caps.filter((c) => c[2] < c[3])) await send(`rebalance.deposit.${n}`, [depositCollateral(P, VA, { portfolio: k, depositor: O, sourceToken: fTok, amount: want - cap })]);
    for (const [n, k, , want] of caps) { const p = await pfl(k); ck.ok(p.capital === want, `${n} ${k.toBase58()}: capital $${U(p.capital)} == ${n === "ammLp" ? "2 x " : ""}TARGET`); }
    const fb = await tokenBal(fTok);
    ck.ok(fb >= 4n * TARGET, `funder token account: $${U(fb)} >= 4 x TARGET $${U(4n * TARGET)} (two insurance + two buffer deposits of step 5)`);
    if (ck.fails.length) throw new Error("rebalance failed: stopping");
    st.steps.rebalanced = { at: new Date().toISOString() }; saveState();
  }
  await conserve("the rebalance");

  // ------------------------------------------------------------------ 5 the funded markets, the pinned ctx, the prize pairs (deploy runbook steps 3..7)
  say("\n[5 funded markets + pinned OracleAmm ctx + prize pairs: scripts/lean-v2-deploy.ts on the same program ids / Dex / portfolios]");
  if (!fs.existsSync(NEW_MANI_PATH)) {
    const seed: any = { signatures: {}, usdc: legacy.usdc, dex: legacy.dex, cluster: legacy.cluster,
      prizes: Object.fromEntries(["ammLp", ...PRIZE_NAMES].map((n) => [n, legacy.prizes[n]])), liquidator: legacy.liquidator,
      migratedFrom: { manifest: path.basename(MANI_PATH), commit: legacy.commit, at: new Date().toISOString(), how: "in-place upgrade 06b4f17 -> 08abab6 of the same program ids; same Dex; same prize / LP / takeover portfolios" } };
    fs.mkdirSync(path.dirname(NEW_MANI_PATH), { recursive: true }); writeManifest(NEW_MANI_PATH, seed);
    st.steps.seed = { at: new Date().toISOString() }; saveState();
  }
  if (!st.steps.funded) {
    const env = { ...process.env, V2_REV: "08abab6", V2_MANIFEST: NEW_MANI_PATH, V2_KEY_DIR: KEY_DIR, V2_BUILD_DIR: BUILD, V2_NO_MINT: "1", PRIZE_USD: U(TARGET), BUFFER_USD: U(TARGET), BUFFER_AUTH: "none", INSURANCE_AUTH: "module",
      INS_COOLDOWN_SLOTS: "0", LIQ_LAYOUT: "shared", PRIZE_LAYOUT: "pairs", PRIZE_LEVERAGE: "2", AMM_CAPS: "prize", FUND_CAP_8H_BPS: FUND_CAP, FUND_BPS_PER_STEP: FUND_STEP, SOLANA_RPC_URL: rpcUrl };
    await assertCluster(conn, CLUSTER);
    const r = spawnSync("npx", ["tsx", `${REPO}/scripts/lean-v2-deploy.ts`, DEVNET ? "--devnet" : "--live"], { encoding: "utf8", env, maxBuffer: 1 << 26, cwd: REPO });
    for (const l of `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n")) if (l.trim() && !/npm warn/.test(l)) say(`  | ${l}`);
    ck.ok(r.status === 0, `deploy runbook on the upgraded deployment exited ${r.status}`);
    if (r.status !== 0) throw new Error("step 5 failed: run again to resume (the runbook skips what its manifest records)");
    st.steps.funded = { at: new Date().toISOString() }; saveState();
  }

  // ------------------------------------------------------------------ 6 manifest + final verification
  say("\n[6 new manifest: legacy markets as BTC0 / ETH0; verification]");
  const nm = readManifest(NEW_MANI_PATH);
  for (const s of SYMS) {
    const k = `${s}0`;
    nm.markets[k] ??= { ...legacy.markets[s], legacy: true, spotSymbol: s, legacyNote: "06b4f17-born market without funding (fundingCfg 0, frozen): kept ACTIVE for its bad-debt buffer (bufferAuth zero). No OracleAmm slot, our insurance receipt withdrawn, our prize pair closed." };
    nm.pythOracle.markets[k] ??= { ...legacy.pythOracle.markets[s] };
  }
  nm.legacy ??= { manifest: path.basename(MANI_PATH), ammCtx: legacy.ammVault.ctx, ammCtxNote: "dead under the 08abab6 matcher (no LP pin): no quote", buffers: Object.fromEntries(SYMS.map((s) => [`${s}0`, legacy.markets[s].bufferDeposited])) };
  writeManifest(NEW_MANI_PATH, nm);
  for (const s of SYMS) {
    const lm = parseMarket((await acct(conn, mkt[s].key))!), fm = parseMarket((await acct(conn, new PublicKey(nm.markets[s].market)))!), fa = parseAdapterConfig((await acct(conn, new PublicKey(nm.markets[s].adapterCfg)))!);
    ck.ok(lm.status === STATUS.ACTIVE && (lm.buffer ?? 0n) === mkt[s].m.buffer && lm.oiLong === 0n && lm.oiShort === 0n, `legacy ${s} (${s}0) ${mkt[s].key.toBase58()}: ACTIVE, buffer $${U(lm.buffer ?? 0n)} untouched, no open interest, insurance $${U(lm.insurance)}`);
    ck.ok(fm.status === STATUS.ACTIVE && fm.fundingCfg !== 0n && fa.fundingBpsPerStep > 0n && fm.insurance >= TARGET && (fm.buffer ?? 0n) >= TARGET && fm.bufferAuth === null && fm.oiLong > 0n && fm.oiLong === fm.oiShort,
      `funded ${s} ${nm.markets[s].market} (id ${fm.marketId}): ACTIVE, funding cap ${fm.funding?.maxFund8hBps} bps / 8 h, adapter fundingBpsPerStep ${fa.fundingBpsPerStep}, insurance $${U(fm.insurance)}, buffer $${U(fm.buffer ?? 0n)} (bufferAuth zero), oi ${fm.oiLong}/${fm.oiShort}`);
  }
  const nctx = parseOracleAmmCtx((await acct(conn, new PublicKey(nm.ammVault.ctx)))!), lp1 = await pfl(LP);
  ck.ok(nctx.lpPfl?.equals(LP) === true && lp1.matcherCtx.toBase58() === nm.ammVault.ctx && nctx.slots.length === 2, `new OracleAmm ctx ${nm.ammVault.ctx}: pinned to the LP ${LP.toBase58()}, LP bound to it, ${nctx.slots.length} slots (market ids ${nctx.allowedMarkets.join(", ")}); LP capital $${U(lp1.capital)}`);
  const d = parseDex((await acct(conn, DEX))!);
  ck.ok(d.totalBuffer === 2n * TARGET + SYMS.reduce((a, s) => a + (mkt[s].m.buffer ?? 0n), 0n), `Dex buffers: $${U(d.totalBuffer ?? 0n)} = 2 x TARGET + the two legacy buffers`);
  const c = await conserve("the migration");
  st.steps.done = { at: new Date().toISOString(), conservation: c.line }; saveState();
  say(`\nR5-MIGRATE ${MODE.toUpperCase()}: ${ck.pass} ok, ${ck.fails.length} failed -> ${NEW_MANI_PATH} (state ${STATE_PATH})`);
  say(`keepers: nothing was stopped or started. scripts/lean-r5-keepers-start.sh now starts the funded BTC / ETH keepers from ${path.basename(NEW_MANI_PATH)} (PYTH_SEED_TAG=fd) next to the running legacy ones (cron does it within 5 minutes).`);
  say(`LIQUIDATOR: STOP the running one NOW (it is bound to ${path.basename(MANI_PATH)} and does not see the funded markets), then scripts/lean-r5-liquidator-start.sh — it picks ${path.basename(NEW_MANI_PATH)} and serves all four markets.`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.message ?? e)).slice(0, 900)); process.exit(1); });
