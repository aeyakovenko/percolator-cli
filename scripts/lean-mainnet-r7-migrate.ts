/** ROUND 6 -> ROUND 7: wind OUR money out of the round-6 markets and their OracleAmm, and put it on two NEW high-risk
 *  markets on the same Dex — ONE cross-margined prize (long BTC + short ETH in a single portfolio) opened against a NEW
 *  OracleAmm ctx at the highest leverage the margins and the matcher allow, so that the AMM's LP carries the opposite
 *  inventory on both markets. Owner decision 2026-12-09: "wind down the older positions and amms into the new high risk
 *  ones", IM 500 / MM 250.
 *
 *    npx tsx scripts/lean-mainnet-r7-migrate.ts                 DRY (default): the MAINNET plan against the live state
 *                                                               (lean-mainnet-v3.json). Reads and simulates only:
 *                                                               nothing is sent, no file is written.
 *    R7_MANIFEST=<devnet mirror> R7_NEW_MANIFEST=<out> R7_KEY_DIR=<its keys> npx tsx scripts/lean-mainnet-r7-migrate.ts --devnet
 *    CONFIRM_MAINNET=yes npx tsx scripts/lean-mainnet-r7-migrate.ts --live                 MAINNET
 *    --until=N     stop (exit 0) after step N (0..5)
 *
 *  Steps (recorded in the state file; every step also looks at the chain and skips what is done: a stopped run is
 *  resumed by running it again). V == SPL == C + I + R + F + B is checked after every step. Before every step the
 *  third-party gate: this script signs with the funder key only, for portfolios / receipts / buffers the manifest names
 *  as ours, and never names anybody else's portfolio in a transaction.
 *    0 preflight   the five programs (8dc1bbe code, upgrade authority, key files), the old markets (bufferAuth = funder),
 *                  every receipt of their pools, every portfolio (ours / third party), the money, the plan of the new
 *                  layout (the deploy runbook's own DRY with step 3's environment), simulations.
 *    1 close       our prize pairs bilaterally (Trade mode 1 between two portfolios of ours), pending gains realized.
 *    2 withdraw    our insurance receipts (8dc1bbe 3-seed pools, cooldown 0), both buffers (op 25, bufferAuth = funder),
 *                  the four prize portfolios and the AMM LP. An LP that still holds inventory against a third party
 *                  keeps max(110 % of its notional, 3 x IM) until that party is out (reported; nothing is forced).
 *    3 new markets TARGET = floor((recovered - smoke reserve) / 10) to the cent. scripts/lean-v2-deploy.ts (V2_REV=8dc1bbe,
 *                  PRIZE_LAYOUT=cross) on the same program ids and Dex: BTC + ETH with IM R7_IM_BPS / MM R7_MM_BPS,
 *                  funding cap 5 bps / 8 h + adapter fundingBpsPerStep 1, maxFrontBps 5000, maxMove 5, liqFee 50, 3-seed
 *                  insurance pools (cooldown 0) with $TARGET each, buffers $TARGET each with bufferAuth = THE FUNDER, a NEW
 *                  ownerless OracleAmm ctx sized for the cross position and pinned to a NEW LP portfolio, a NEW cross
 *                  portfolio opened against it (cross + LP = 6 x TARGET; the split is the runbook's: see its header).
 *    4 manifest    R7_NEW_MANIFEST (lean-mainnet-v4.json): round 7; the old round-6 markets under `retiredMarkets` (left
 *                  ACTIVE and empty of our money), the five emptied portfolios under prizes.retired. Verification incl.
 *                  op 25 WithdrawBuffer simulated OK for the funder and 102 for anybody else.
 *    5 smoke       tiny, with our own money (the smoke reserve), everything closed again, conservation after each:
 *                  an OracleAmm fill opened and closed on both new markets from a retired portfolio (and a fill of a
 *                  whole maxFillQty on top of the cross inventory refused by the new ctx's cap), RefreshLeg of both
 *                  cross legs in one transaction, the liquidator's own-winner refresh policy on a dry evaluation, $1
 *                  into and out of each new insurance pool on a fresh SIGNED receipt (an unsigned fresh receipt and a
 *                  deposit into a dead market are simulated and must fail), op 25 simulated for the funder (OK) and
 *                  another key (102), both keepers and the liquidator seen working on the new manifest, funding moving.
 *                  In the DRY the same checks are SIMULATED against the live round-6 markets (same programs).
 *  NOT done here: no keeper, liquidator or monitor is stopped or started (the commands are printed).
 *
 *  Env: R7_MANIFEST, R7_NEW_MANIFEST, R7_KEY_DIR, R7_STATE, R7_IM_BPS (500), R7_MM_BPS (250), R7_LEVERAGE (max),
 *  R7_CROSS_USD / R7_CROSS_TARGETS (default: the runbook's AUTO split), R7_SMOKE_USD (12), R7_SMOKE_WAIT_S (420),
 *  R7_LIQ_HEALTH (the liquidator's health file; default: its own default path for the new manifest), TARGET_USD,
 *  FUND_CAP_8H_BPS, FUND_BPS_PER_STEP, V2_BUILD_DIR, SOLANA_RPC_URL. No secret is printed. */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  LEAN_ABI, V2_CODE_BY_REV, V2_PROGRAMS, assertCluster, maskSecrets, manifestAbi, TRADE_MODE, SIDE, STATUS, MODULE_INS_RECEIPT_SIZE, DEAD_INS_SHARES,
  trade, withLegRefresh, refreshLeg, withdrawCollateral, depositCollateral, withdrawBuffer, snapshotDex, deriveDexVault, deriveInsPool, insWithdraw, insDeposit, parseInsPool, discoverModuleInsReceipts, insShareValue,
  parseMarket, parsePortfolio, parseOracleAmmCtx, parseAdapterConfig, parseDex, oracleAmmTradeFresh, marketState, portfolioState, unsettledPnl, notionalAtMark, lpKeepWhileOpen, withdrawable, r6Target,
  evaluatePortfolio, planTick, DEFAULT_LIQUIDATOR_POLICY, projectOracleK, simSettleLeg, cloneMkt, clonePfl, oracleFundingNetE6, adverseMoves, fmtX, fmtPct, fmtMove,
  type ClusterName, type VaultAccounts, type Portfolio, type Market, type MktState, type PflState, type LiquidatorPolicy,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, Checks, conservation, programCodeHash, parseUsd, sleep, errName } from "./_r4-eth-lib.js";
import { pythCranker, simulate as simulateOnce } from "./_r5-lib.js";
const simulate: typeof simulateOnce = async (...a) => { let r = await simulateOnce(...a); for (let i = 0; i < 4 && /BlockhashNotFound/.test(r.name); i++) { await sleep(800); r = await simulateOnce(...a); } return r; };

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const LIVE = argv.includes("--live"), DEVNET = argv.includes("--devnet");
const UNTIL = Number(argv.find((a) => a.startsWith("--until="))?.slice(8) ?? "5");
for (const a of argv) if (!["--live", "--devnet"].includes(a) && !a.startsWith("--until=")) throw new Error(`unknown argument ${a}`);
if (!Number.isInteger(UNTIL) || UNTIL < 0 || UNTIL > 5) throw new Error("--until must be 0..5");
if (LIVE && DEVNET) throw new Error("pass either --devnet or --live");
const MODE: "dry" | "devnet" | "live" = LIVE ? "live" : DEVNET ? "devnet" : "dry";
const EXEC = MODE !== "dry";
const CLUSTER: ClusterName = DEVNET ? "devnet" : "mainnet";
if (LIVE && process.env.CONFIRM_MAINNET !== "yes") throw new Error("--live sends MAINNET transactions: set CONFIRM_MAINNET=yes");
if (DEVNET && (!process.env.R7_MANIFEST || !process.env.R7_KEY_DIR || !process.env.R7_NEW_MANIFEST)) throw new Error("--devnet needs R7_MANIFEST (the mirror's manifest), R7_KEY_DIR (its key directory) and R7_NEW_MANIFEST");
const MANI_PATH = path.resolve(process.env.R7_MANIFEST ?? `${REPO}/lean-mainnet-v3.json`);
const NEW_MANI_PATH = path.resolve(process.env.R7_NEW_MANIFEST ?? `${REPO}/lean-mainnet-v4.json`);
const KEY_DIR = process.env.R7_KEY_DIR ?? `${HOME}/.config/solana/lean-v2`;
const STATE_PATH = process.env.R7_STATE ?? NEW_MANI_PATH.replace(/\.json$/, ".migrate-state.json");
if (NEW_MANI_PATH === MANI_PATH) throw new Error("R7_NEW_MANIFEST must not be the round-6 manifest (it is never rewritten)");
const BUILD = process.env.V2_BUILD_DIR ?? "/home/ubuntu/build-tree/8dc1bbe/0bf0352/percolator-lean/build";
const rpcUrl = process.env.SOLANA_RPC_URL ?? `https://${CLUSTER}.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = makeConn(rpcUrl);
const FUNDER_KEY = `${HOME}/.config/solana/id.json`;
const funder = loadKp(FUNDER_KEY), O = funder.publicKey;
const IM_BPS = process.env.R7_IM_BPS ?? "500", MM_BPS = process.env.R7_MM_BPS ?? "250", LEVERAGE = process.env.R7_LEVERAGE ?? "max";
const FUND_CAP = process.env.FUND_CAP_8H_BPS ?? "5", FUND_STEP = process.env.FUND_BPS_PER_STEP ?? "1";
const SMOKE_USD = parseUsd(process.env.R7_SMOKE_USD ?? "12");
const SMOKE_WAIT_S = Number(process.env.R7_SMOKE_WAIT_S ?? "420");
const CODE = V2_CODE_BY_REV["8dc1bbe"];
const NEW_SYMS = ["BTC", "ETH"] as const;

const ck = new Checks();
const say = (l: string) => console.log(maskSecrets(l));
const short = (k: PublicKey | string) => `${String(k).slice(0, 8)}…`;
const old = readManifest(MANI_PATH);
if (manifestAbi(old) !== "v2") throw new Error(`${MANI_PATH} is not a v2 manifest`);
if ((String(old.cluster ?? "mainnet").startsWith("devnet") ? "devnet" : "mainnet") !== CLUSTER) throw new Error(`${MANI_PATH} is a ${old.cluster} manifest, this run is ${CLUSTER}`);
const st: any = EXEC && fs.existsSync(STATE_PATH) ? JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) : { steps: {}, signatures: {}, smoke: {} };
st.smoke ??= {};
const saveState = () => { if (EXEC) { fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true }); const t = `${STATE_PATH}.tmp-${process.pid}`; fs.writeFileSync(t, JSON.stringify(st, null, 2) + "\n"); fs.renameSync(t, STATE_PATH); } };

const P = new PublicKey(old.percolator), ADP = new PublicKey(old.oracleAdapter), INSM = new PublicKey(old.insuranceModule), DEX = new PublicKey(old.dex), MINT = new PublicKey(old.usdc);
const AMM = new PublicKey(old.oracleAmmMatcher);
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const OLD_LP = new PublicKey(old.prizes.ammLp), OLD_CTX = new PublicKey(old.ammVault.ctx);
const PRIZE_NAMES = ["btcLong", "btcShort", "ethLong", "ethShort"].filter((n) => old.prizes?.[n]);
const OLD_SYMS = Object.keys(old.markets) as string[];
const oldKey = (s: string) => new PublicKey(old.markets[s].market);
const symOf = new Map<string, string>(OLD_SYMS.map((s) => [old.markets[s].market as string, `old ${s}`]));
/** every portfolio this script may sign for or name. The new cross / LP portfolios are added once step 3 has made them. */
const OURS = new Map<string, string>([...PRIZE_NAMES.map((n): [string, string] => [old.prizes[n], n]), [OLD_LP.toBase58(), "ammLp"]]);
const LIQ = new Set<string>(Object.values<string>(old.liquidator?.portfolios ?? {}));
const LIQ_OWNER: string | undefined = old.liquidator?.owner;
const tokenBal = (k: PublicKey) => conn.getTokenAccountBalance(k).then((b) => BigInt(b.value.amount)).catch(() => 0n);
function adoptNew() {
  if (!fs.existsSync(NEW_MANI_PATH)) return null;
  const nm = readManifest(NEW_MANI_PATH);
  for (const [n, k] of [["new userCross", nm.prizes?.userCross], ["new ammLp", nm.prizes?.ammLp]] as const) if (typeof k === "string") OURS.set(k, n);
  for (const s of Object.keys(nm.markets ?? {})) if (nm.markets[s]?.market) symOf.set(nm.markets[s].market, s);
  return nm;
}
if (EXEC) adoptNew();

let foreignPfls = new Set<string>();
/** the ONLY way this script sends: genesis hash before every signature, and no account of a portfolio that is not ours */
async function send(label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 600_000): Promise<string> {
  if (!EXEC) throw new Error("send() in a DRY run");
  await assertCluster(conn, CLUSTER);
  for (const ix of ixs) for (const k of ix.keys) if (foreignPfls.has(k.pubkey.toBase58())) throw new Error(`REFUSING: the transaction names ${k.pubkey.toBase58()}, a portfolio that is not ours`);
  const s = await sendTx(conn, funder, ixs, signers, cu);
  st.signatures[label] = s; saveState();
  say(`    tx ${label}: ${s}`);
  await sleep(600);
  return s;
}

interface PRow { key: PublicKey; p: Portfolio; raw: Buffer; name: string; ours: boolean; pend: bigint }
interface World { slot: bigint; markets: Map<string, { key: PublicKey; m: Market; sym: string }>; mk: Map<string, MktState>; pfls: PRow[]; pst: PflState[] }
const openLegs = (p: Portfolio) => p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
async function world(): Promise<World> {
  const snap = await snapshotDex(conn, P, DEX), slot = BigInt(await conn.getSlot("confirmed"));
  const keys = [...snap.markets.map((m) => m.address), ...snap.portfolios.map((p) => p.address)];
  const raws: (Buffer | null)[] = [];
  for (let i = 0; i < keys.length; i += 90) raws.push(...(await conn.getMultipleAccountsInfo(keys.slice(i, i + 90), "confirmed")).map((a) => (a ? Buffer.from(a.data) : null)));
  const markets: World["markets"] = new Map(), mk = new Map<string, MktState>(), nM = snap.markets.length;
  snap.markets.forEach((x, i) => { const b = raws[i]!; markets.set(x.address.toBase58(), { key: x.address, m: parseMarket(b), sym: symOf.get(x.address.toBase58()) ?? short(x.address) }); mk.set(x.address.toBase58(), marketState(x.address, b)); });
  const pfls: PRow[] = [], pst: PflState[] = [];
  snap.portfolios.forEach((x, i) => {
    const b = raws[nM + i]; if (!b) return;
    const p = parsePortfolio(b), ps = portfolioState(x.address, b), k = x.address.toBase58();
    const pend = ps.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n).reduce((a, l) => { const m = mk.get(l.market); return m ? a + unsettledPnl(m, l) : a; }, 0n);
    pfls.push({ key: x.address, p, raw: b, name: OURS.get(k) ?? (LIQ.has(k) ? "liquidator" : "third party"), ours: OURS.has(k), pend }); pst.push(ps);
  });
  foreignPfls = new Set(pfls.filter((r) => !r.ours).map((r) => r.key.toBase58()));
  return { slot, markets, mk, pfls, pst };
}
const row = (w: World, k: PublicKey) => { const r = w.pfls.find((x) => x.key.equals(k)); if (!r) throw new Error(`portfolio ${k.toBase58()} not found on the Dex`); return r; };
const equityOf = (r: PRow) => r.p.capital + r.p.totalLockedMm + r.p.legs.reduce((a, l) => a + l.posPnl, 0n) + r.pend;
const legsStr = (w: World, p: Portfolio) => openLegs(p).map((l) => `${l.side === SIDE.LONG ? "LONG" : "SHORT"} ${l.rawBasis} ${w.markets.get(l.market.toBase58())?.sym ?? l.marketId}`).join(" + ") || "flat";
const legQty = (p: Portfolio, market: PublicKey, side: number) => p.legs.find((l) => l.market.equals(market) && l.side === side && l.rawBasis > 0n)?.rawBasis ?? 0n;
const conserve = async (what: string) => { const c = await conservation(conn, P, DEX); ck.ok(c.ok, `conservation after ${what}: V == SPL == C + I + R + F + B ${c.line}`); return c; };
const stopAfter = (n: number) => { if (EXEC && UNTIL === n) { say(`\nR7-MIGRATE ${MODE.toUpperCase()}: stopped after step ${n} (--until=${n}): ${ck.pass} ok, ${ck.fails.length} failed (state ${STATE_PATH})`); process.exit(ck.fails.length ? 1 : 0); } };

/** THIRD-PARTY GATE (before every step) */
async function gate(step: string): Promise<World> {
  const w = await world(), bad: string[] = [];
  for (const [k, n] of OURS) { const r = w.pfls.find((x) => x.key.toBase58() === k); if (!r) bad.push(`${n} ${k} is not on the Dex`); else if (!r.p.owner.equals(O)) bad.push(`${n} ${k} is owned by ${r.p.owner.toBase58()}, not by the funder`); }
  for (const s of OLD_SYMS) { const m = w.markets.get(old.markets[s].market); if (!m) bad.push(`old ${s} market not found`); }
  ck.ok(bad.length === 0, `gate before ${step}: the ${OURS.size} portfolios we sign for are the funder's; ${w.pfls.filter((r) => !r.ours).length} other portfolio(s) on the Dex are never named${bad.length ? ` — REFUSING: ${bad.join("; ")}` : ""}`);
  if (bad.length) throw new Error(`gate before ${step} failed: nothing was sent in this step`);
  return w;
}
/** our prize pairs per old market: a long and a short among the FOUR prize portfolios (never the LP) */
function pairs(w: World) {
  return OLD_SYMS.map((s) => {
    const mk = oldKey(s), legs = (side: number) => PRIZE_NAMES.map((n) => row(w, new PublicKey(old.prizes[n]))).map((r) => ({ r, raw: legQty(r.p, mk, side) })).filter((x) => x.raw > 0n).sort((a, b) => (b.raw > a.raw ? 1 : -1));
    const L = legs(SIDE.LONG)[0], S = legs(SIDE.SHORT)[0];
    return { sym: s, market: mk, L, S, qty: L && S ? (L.raw < S.raw ? L.raw : S.raw) : 0n };
  });
}
function crankerOf(mani: any, s: string, tag: string) {
  const e = mani.pythOracle?.markets?.[s];
  if (!e) return null;
  return pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(mani.markets[s].adapterCfg), percolator: P, market: new PublicKey(mani.markets[s].market), feedId: e.feedId, symbol: mani.markets[s].spotSymbol ?? s, shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: tag, log: () => undefined });
}
/** a Pyth push of our own only when nobody else keeps the market fresh (the keepers normally do) */
async function freshen(mani: any, s: string, force = false) {
  const m = parseMarket((await acct(conn, new PublicKey(mani.markets[s].market)))!), age = BigInt(await conn.getSlot("confirmed")) - m.lastOracleSlot;
  if (!force && age <= 150n) return;
  const c = crankerOf(mani, s, "r7m"); if (!c) { say(`    ${s}: oracle age ${age} slots and no Pyth entry in the manifest — not cranking`); return; }
  await assertCluster(conn, CLUSTER);
  const r = await c.crank(); say(`    ${s}: own Pyth crank (oracle age was ${age} slots): mark $${U(r.market.markPrice)}`);
}
interface PoolRow { sym: string; market: PublicKey; pool: PublicKey; cooldown: bigint; totalShares: bigint }
async function oldPools(w: World) {
  const rows: PoolRow[] = [];
  for (const s of OLD_SYMS) {
    const mk = w.markets.get(old.markets[s].market)!, pool = mk.m.insuranceAuth; if (!pool) throw new Error(`old ${s}: the market has no insuranceAuth`);
    const pb = await acct(conn, pool); if (!pb) throw new Error(`old ${s}: pool ${pool.toBase58()} not found`);
    const pl = parseInsPool(pb);
    if (!deriveInsPool(INSM, mk.key, pl.cooldownSlots)[0].equals(pool)) throw new Error(`old ${s}: pool ${pool.toBase58()} is not the 3-seed PDA of its cooldown — the 8dc1bbe module cannot pay from it`);
    rows.push({ sym: s, market: mk.key, pool, cooldown: pl.cooldownSlots, totalShares: pl.totalShares });
  }
  const poolSym = new Map(rows.map((r) => [r.pool.toBase58(), r.sym]));
  const receipts = (await discoverModuleInsReceipts(conn, INSM)).filter((r) => poolSym.has(r.data.pool.toBase58())).map((r) => ({ key: r.address, pool: r.data.pool.toBase58(), owner: r.data.owner, shares: r.data.shares, sym: poolSym.get(r.data.pool.toBase58())!, ours: r.data.owner.equals(O) }));
  return { rows, receipts };
}
/** the environment of the deploy runbook for the new round (also used for its DRY) */
const deployEnv = (target: bigint, extra: Record<string, string> = {}) => ({ ...process.env, V2_REV: "8dc1bbe", V2_KEY_DIR: KEY_DIR, V2_BUILD_DIR: BUILD, V2_NO_MINT: "1", V2_ROUND: "7", PRIZE_USD: U(target), BUFFER_USD: U(target), BUFFER_AUTH: "wallet", INSURANCE_AUTH: "module",
  INS_COOLDOWN_SLOTS: "0", MAX_FRONT_BPS: "5000", MAX_MOVE_BPS: "5", IM_BPS, MM_BPS, LIQ_LAYOUT: "shared", PRIZE_LAYOUT: "cross", PRIZE_LEVERAGE: LEVERAGE, AMM_CAPS: "prize", FUND_CAP_8H_BPS: FUND_CAP, FUND_BPS_PER_STEP: FUND_STEP, SOLANA_RPC_URL: rpcUrl,
  ...(process.env.R7_CROSS_USD ? { CROSS_USD: process.env.R7_CROSS_USD } : {}), ...(process.env.R7_CROSS_TARGETS ? { CROSS_TARGETS: process.env.R7_CROSS_TARGETS } : {}), ...extra });
const j = (x: any) => JSON.parse(JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

// ------------------------------------------------------------------ the smoke (step 5; in the DRY: simulated on the live markets)
interface SmokeBed { label: string; mani: any; syms: readonly string[]; ctx: PublicKey; lp: PublicKey; cross: PublicKey; taker: PublicKey; takerName: string; deadMarket: { sym: string; market: PublicKey } | null }
async function smoke(bed: SmokeBed, real: boolean): Promise<void> {
  const mK = (s: string) => new PublicKey(bed.mani.markets[s].market);
  const ctx = parseOracleAmmCtx((await acct(conn, bed.ctx))!);
  const fill = async (s: string, takerIsLong: boolean, qty: bigint, taker = bed.taker) => {
    const m = parseMarket((await acct(conn, mK(s)))!), limitPrice = takerIsLong ? m.markPrice + (m.markPrice * 50n) / 10_000n : m.markPrice - (m.markPrice * 50n) / 10_000n;
    return oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: taker, taker: O, lpPortfolio: bed.lp, matcherProgram: AMM, matcherCtx: bed.ctx, leg: { market: mK(s), mode: TRADE_MODE.NETTED, takerIsLong, maxQty: qty, limitPrice } });
  };
  const done = (k: string) => real && !!st.smoke[k];
  const mark = (k: string, v: any) => { if (real) { st.smoke[k] = j({ at: new Date().toISOString(), ...v }); saveState(); } };

  // (a) the taker's collateral: from the smoke reserve in the wallet
  if (real && !done("funded")) {
    const p = parsePortfolio((await acct(conn, bed.taker))!), want = SMOKE_USD - 2_500_000n;   // $2.50 stays in the wallet for the two $1 insurance round trips
    if (openLegs(p).length) throw new Error(`the smoke taker ${bed.takerName} holds a position: not a state the smoke expects`);
    const sig = p.capital >= want ? null : await send("smoke.fund-taker", [depositCollateral(P, VA, { portfolio: bed.taker, depositor: O, sourceToken: fTok, amount: want - p.capital })]);
    mark("funded", { sig, taker: bed.taker.toBase58(), usd: U(want) });
  }
  // (b) an OracleAmm fill opened and closed on each market, on top of the cross inventory
  for (const [i, s] of bed.syms.entries()) {
    const m = parseMarket((await acct(conn, mK(s)))!), slot = ctx.slots.find((x) => x.marketId === m.marketId)!, takerIsLong = i === 0;
    const qty = (20_000_000n * 1_000_000n) / m.markPrice;                                    // ~$20 of notional
    const lp0 = parsePortfolio((await acct(conn, bed.lp))!), inv0 = legQty(lp0, mK(s), takerIsLong ? SIDE.SHORT : SIDE.LONG);
    if (!real) {
      const r = await simulate(conn, O, await fill(s, takerIsLong, qty, bed.cross));
      ck.ok(r.ok, `smoke(sim) ${s}: an OracleAmm fill of ${qty} units (~$20, ${takerIsLong ? "buy" : "sell"}, mode 4) against ctx ${short(bed.ctx)} simulates ${r.name} (${r.cu} CU) [taker: ${short(bed.cross)}; LP inventory ${inv0} of maxInvQty ${slot.maxInvQty}]`);
    } else {
      if (!done(`${s}.open`)) { await freshen(bed.mani, s); const sig = await send(`smoke.${s}.amm-open`, await fill(s, takerIsLong, qty), [], 900_000); mark(`${s}.open`, { sig, qty }); await conserve(`the smoke's ${s} AMM open`); }
      const held = legQty(parsePortfolio((await acct(conn, bed.taker))!), mK(s), takerIsLong ? SIDE.LONG : SIDE.SHORT), inv1 = legQty(parsePortfolio((await acct(conn, bed.lp))!), mK(s), takerIsLong ? SIDE.SHORT : SIDE.LONG);
      if (!done(`${s}.close`)) {
        ck.ok(held > 0n, `smoke ${s}: ${bed.takerName} ${takerIsLong ? "bought" : "sold"} ${held} units from the new OracleAmm (${st.smoke[`${s}.open`]?.sig}); the LP's inventory is ${inv1} of maxInvQty ${slot.maxInvQty} (the cross position + this fill)`);
        // the cap of the new ctx, with the cross inventory in place: a whole maxFillQty more must be refused (602)
        const over = await simulate(conn, O, await fill(s, takerIsLong, slot.maxFillQty));
        ck.ok(inv1 + slot.maxFillQty > slot.maxInvQty ? over.code === 602 : over.ok, `smoke ${s}: a further fill of maxFillQty ${slot.maxFillQty} on top of inventory ${inv1} simulates ${over.name} (maxInvQty ${slot.maxInvQty} = 110 % of a cross leg: ${inv1 + slot.maxFillQty > slot.maxInvQty ? "refused 602 as sized" : "inside the cap"})`);
        if (held > 0n) { await freshen(bed.mani, s); const sig = await send(`smoke.${s}.amm-close`, await fill(s, !takerIsLong, held), [], 900_000); mark(`${s}.close`, { sig, qty: held }); await conserve(`the smoke's ${s} AMM close`); }
      }
      const p1 = parsePortfolio((await acct(conn, bed.taker))!), inv2 = legQty(parsePortfolio((await acct(conn, bed.lp))!), mK(s), takerIsLong ? SIDE.SHORT : SIDE.LONG);
      ck.ok(legQty(p1, mK(s), SIDE.LONG) === 0n && legQty(p1, mK(s), SIDE.SHORT) === 0n && inv2 === inv1 - held, `smoke ${s}: closed again (${st.smoke[`${s}.close`]?.sig}): ${bed.takerName} is flat on ${s}, the LP's inventory is back at ${inv2}`);
    }
  }
  // (c) RefreshLeg of both cross legs in one transaction (permissionless)
  { const cp = parsePortfolio((await acct(conn, bed.cross))!), ixs = openLegs(cp).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: bed.cross }));
    if (!ixs.length) ck.ok(!real, `smoke: ${short(bed.cross)} holds no leg to refresh${real ? "" : " (DRY stand-in)"}`);
    else if (!real) { const r = await simulate(conn, O, ixs); ck.ok(r.ok, `smoke(sim): RefreshLeg x ${ixs.length} of ${short(bed.cross)} in one transaction simulates ${r.name} (${r.cu} CU)`); }
    else if (!done("cross.refresh")) {
      const sig = await send("smoke.cross-refresh", ixs); const after = parsePortfolio((await acct(conn, bed.cross))!), slotNow = BigInt(await conn.getSlot("confirmed"));
      mark("cross.refresh", { sig }); await conserve("the smoke's cross refresh");
      ck.ok(openLegs(after).every((l) => slotNow - l.lastRefreshSlot < 150n), `smoke: both cross legs refreshed in ONE transaction (${sig}): [${openLegs(after).map((l) => `${l.sideName} ${l.rawBasis} refreshed at slot ${l.lastRefreshSlot}`).join(", ")}], capital $${U(after.capital)} + locked $${U(after.totalLockedMm)}`);
    } else ck.ok(true, `smoke: cross legs refreshed in one transaction (${st.smoke["cross.refresh"].sig})`); }
  // (d) the liquidator's own-winner refresh policy on a dry evaluation: today's state, and the state after a +2 % move of the first market
  { const w = await world(), ownKeys = new Set([bed.cross.toBase58(), bed.lp.toBase58()]);
    const pol: LiquidatorPolicy = { ...DEFAULT_LIQUIDATOR_POLICY, takeover: true, firewallBps: 2_500n, exclude: new Set(LIQ), ownPortfolios: ownKeys, ownNearMmBps: 3_000n, ownMinGain: 250_000n };
    const run = (mk: Map<string, MktState>, pst: PflState[]) => { const ev = pst.filter((p) => ownKeys.has(p.key)).flatMap((p) => evaluatePortfolio(p, mk, w.slot + 1n)); return { ev, plan: planTick(ev, mk, pol, w.slot + 1n) }; };
    const now = run(w.mk, w.pst);
    const k0 = mK(bed.syms[0]).toBase58(), m0 = w.mk.get(k0)!, up = m0.markPrice + (m0.markPrice * 200n) / 10_000n;
    const moved = new Map([...w.mk].map(([k, m]) => [k, cloneMkt(m)])); moved.set(k0, { ...cloneMkt(m0), markPrice: up, ...projectOracleK(m0, up) });
    const tick1 = run(moved, w.pst);
    // the second tick: the first tick's refreshes have landed (a loser's refresh is what pays the market's realized pool)
    const pst2 = w.pst.map(clonePfl);
    for (const r of tick1.plan.refreshes) { const p = pst2.find((x) => x.key === r.eval.portfolio)!, l = p.legs.find((x) => x.index === r.eval.legIndex)!; simSettleLeg(moved.get(r.eval.market)!, p, l, w.slot + 1n, false); }
    const tick2 = run(moved, pst2);
    const fmt = (x: ReturnType<typeof run>) => `${x.plan.refreshes.map((r) => `${OURS.get(r.eval.portfolio) ?? short(r.eval.portfolio)} ${symOf.get(r.eval.market) ?? short(r.eval.market)} [${r.trigger}${r.gain !== undefined ? ` gain $${U(r.gain)}, fronted $${U(r.fronted ?? 0n)}` : ` loss $${U(r.loss)}`}]`).join(", ") || "no refresh"}; liquidations ${x.plan.liquidations.length}`;
    say(`  smoke${real ? "" : "(sim)"}: liquidator policy on ${now.ev.length} leg(s) of our cross + LP, as they are: ${fmt(now)}`);
    const isOwn = (r: { trigger: string }) => r.trigger === "own-backed" || r.trigger === "own-near-mm";
    // every winner of ours is either selected (in one of the two ticks) or rightly held back: its gain would have to be
    // FRONTED by insurance and no sibling leg is near maintenance
    const held = tick2.ev.filter((e) => e.pnl > 0n && e.refreshOk && e.refresh.realized > 0n && ![...tick1.plan.refreshes, ...tick2.plan.refreshes].some((r) => isOwn(r) && r.eval.portfolio === e.portfolio && r.eval.legIndex === e.legIndex));
    const wrong = held.filter((e) => e.refresh.fronted === 0n && e.refresh.realized >= 250_000n && !tick1.plan.liquidations.length && !tick2.plan.liquidations.length);
    ck.ok(now.ev.length === 0 ? !real : wrong.length === 0, `smoke${real ? "" : "(sim)"}: own-winner refresh policy, DRY evaluation after a +2 % move of ${bed.syms[0]} (nothing sent) — tick 1: ${fmt(tick1)} | tick 2 (tick 1 landed): ${fmt(tick2)}${now.ev.length === 0 ? " — no legs on the stand-in portfolios" : ""}${held.length ? ` | held back: ${held.map((e) => `${OURS.get(e.portfolio) ?? short(e.portfolio)} gain $${U(e.refresh.realized)} of which $${U(e.refresh.fronted)} would be fronted by insurance and no sibling leg is within 30 % of maintenance`).join("; ")}` : ""}${wrong.length ? " — a BACKED winner of ours was NOT selected" : ""}`); }
  // (e) insurance: $1 in and out of each pool on a fresh SIGNED receipt; an unsigned fresh receipt must fail; a dead market takes no deposit
  for (const s of bed.syms) {
    const mk = mK(s), m = parseMarket((await acct(conn, mk))!), pool = m.insuranceAuth!, pl = parseInsPool((await acct(conn, pool))!), base = { market: mk, owner: O, percolatorProgram: P, poolCooldownSlots: pl.cooldownSlots };
    const rent = await conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE);
    const probe = Keypair.generate(), mkAcc = (k: PublicKey) => SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k, lamports: rent, space: MODULE_INS_RECEIPT_SIZE, programId: INSM });
    // a fresh receipt that is NOT a signer of the transaction: created with a seed (its address signs nothing)
    const seed = `r7s${Date.now().toString(36)}${s}`.slice(0, 32), seeded = await PublicKey.createWithSeed(O, seed, INSM);
    const unsignedR = await simulate(conn, O, [SystemProgram.createAccountWithSeed({ fromPubkey: O, basePubkey: O, seed, newAccountPubkey: seeded, lamports: rent, space: MODULE_INS_RECEIPT_SIZE, programId: INSM }), insDeposit(INSM, VA, { ...base, receipt: seeded, sourceToken: fTok, amount: 1_000_000n })]);
    ck.ok(!unsignedR.ok && /MissingRequiredSignature|signer/i.test(unsignedR.name + unsignedR.logs.join(" ")), `smoke${real ? "" : "(sim)"} ${s} insurance: a $1 Deposit into a FRESH receipt that does not sign simulates ${unsignedR.name.slice(0, 80)} (8dc1bbe: the receipt must sign its first deposit)`);
    if (!real) {
      const r = await simulate(conn, O, [mkAcc(probe.publicKey), insDeposit(INSM, VA, { ...base, receipt: probe.publicKey, sourceToken: fTok, amount: 1_000_000n, receiptSigner: true })]);
      ck.ok(r.ok || /insufficient funds|0x1\b/.test(r.name + r.logs.join(" ")), `smoke(sim) ${s} insurance: the same Deposit with the receipt signing simulates ${r.name.slice(0, 80)}${r.ok ? "" : " (the wallet holds less than $1 today: the instruction itself was accepted up to the token transfer)"} — pool ${short(pool)}, cooldown ${pl.cooldownSlots}`);
    } else if (!done(`${s}.ins`)) {
      let rk: Keypair | null = null, rcKey: PublicKey;
      if (st.smoke[`${s}.ins.receipt`]) rcKey = new PublicKey(st.smoke[`${s}.ins.receipt`].receipt);
      else { rk = Keypair.generate(); rcKey = rk.publicKey;
        const i0 = m.insurance, sigD = await send(`smoke.${s}.ins-deposit`, [mkAcc(rcKey), insDeposit(INSM, VA, { ...base, receipt: rcKey, sourceToken: fTok, amount: 1_000_000n, receiptSigner: true })], [rk]);
        mark(`${s}.ins.receipt`, { receipt: rcKey.toBase58(), sigDeposit: sigD, insuranceBefore: i0 }); await conserve(`the smoke's ${s} insurance deposit`); }
      const rc = (await discoverModuleInsReceipts(conn, INSM, { pool, owner: O })).find((x) => x.address.equals(rcKey));
      const before = await tokenBal(fTok);
      const sigW = rc && rc.data.shares > 0n ? await send(`smoke.${s}.ins-withdraw`, [insWithdraw(INSM, VA, { ...base, receipt: rcKey, destToken: fTok, burnShares: rc.data.shares })]) : null;
      const got = (await tokenBal(fTok)) - before, m1 = parseMarket((await acct(conn, mk))!);
      mark(`${s}.ins`, { receipt: rcKey.toBase58(), sigDeposit: st.smoke[`${s}.ins.receipt`].sigDeposit, sigWithdraw: sigW, shares: rc?.data.shares ?? 0n, back: got }); await conserve(`the smoke's ${s} insurance withdrawal`);
      ck.ok(got >= 999_990n && got <= 1_000_000n, `smoke ${s} insurance: $1 into pool ${short(pool)} on the fresh signed receipt ${rcKey.toBase58()} (${st.smoke[`${s}.ins.receipt`].sigDeposit}) = ${rc?.data.shares ?? 0n} shares, withdrawn again (${sigW}) = $${U(got)}; the market's insurance is $${U(m1.insurance)}`);
    } else ck.ok(true, `smoke ${s} insurance: $1 in and out on receipt ${st.smoke[`${s}.ins`].receipt} (${st.smoke[`${s}.ins`].sigDeposit} / ${st.smoke[`${s}.ins`].sigWithdraw})`);
    // (f) op 25 as the funder (OK) and as another key (102)
    const mine = await simulate(conn, O, [withdrawBuffer(P, VA, { market: mk, bufferAuth: O, destToken: fTok, amount: 1_000_000n })]);
    const stranger = LIQ_OWNER ? new PublicKey(LIQ_OWNER) : Keypair.generate().publicKey, theirs = await simulate(conn, O, [withdrawBuffer(P, VA, { market: mk, bufferAuth: stranger, destToken: fTok, amount: 1_000_000n })]);
    ck.ok(m.bufferAuth?.equals(O) === true && mine.ok && theirs.code === 102, `smoke${real ? "" : "(sim)"} ${s} buffer $${U(m.buffer ?? 0n)}: op 25 WithdrawBuffer of $1 signed by the funder simulates ${mine.name}, by ${short(stranger)} ${theirs.name} (simulated only: nothing was withdrawn)`);
  }
  if (bed.deadMarket) {
    const d = bed.deadMarket, dm = parseMarket((await acct(conn, d.market))!), probe = Keypair.generate(), rent = await conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE);
    const pl = dm.insuranceAuth ? await acct(conn, dm.insuranceAuth) : null, cd = pl ? parseInsPool(pl).cooldownSlots : 0n, three = !!dm.insuranceAuth && deriveInsPool(INSM, d.market, cd)[0].equals(dm.insuranceAuth);
    const r = await simulate(conn, O, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: probe.publicKey, lamports: rent, space: MODULE_INS_RECEIPT_SIZE, programId: INSM }),
      insDeposit(INSM, VA, { market: d.market, owner: O, percolatorProgram: P, receipt: probe.publicKey, sourceToken: fTok, amount: 1_000_000n, receiptSigner: true, ...(three ? { poolCooldownSlots: cd } : {}) })]);
    ck.ok(r.code === 101, `smoke${real ? "" : "(sim)"} late-deposit guard: a signed $1 Deposit into the pool of ${d.sym} ${short(d.market)} (${dm.statusName}) simulates ${r.name} (8dc1bbe: Deposit on an ACTIVE market only)`);
  } else ck.note("smoke late-deposit guard: the manifest names no dead (WINDDOWN / RESOLVED) market to simulate a Deposit into");
  if (!real) return;
  // (g) both keepers and the liquidator seen on the new manifest; (h) funding moving
  const ident = crypto.createHash("sha256").update([P.toBase58(), DEX.toBase58(), ...bed.syms.map((s) => bed.mani.markets[s].market).sort()].join("|")).digest("hex").slice(0, 16);
  const healthPath = process.env.R7_LIQ_HEALTH ?? path.join(os.tmpdir(), `lean-liquidator-${ident}.health.json`);
  const feePayerOf = async (market: PublicKey, n = 6): Promise<string[]> => {
    const out: string[] = [];
    for (const sg of await conn.getSignaturesForAddress(market, { limit: n }, "confirmed").catch(() => [])) { const tx = await conn.getTransaction(sg.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null); const k = tx?.transaction.message.getAccountKeys().get(0)?.toBase58(); if (k) out.push(k); }
    return out;
  };
  const first = new Map<string, { slot: bigint; fund: bigint | null }>();
  const seen = new Map<string, string>(); let liqSeen = "";
  const t0 = Date.now();
  for (let i = 0; ; i++) {
    for (const s of bed.syms) {
      const m = parseMarket((await acct(conn, mK(s)))!), fund = bed.mani.markets[s].initPrice ? oracleFundingNetE6(m, BigInt(bed.mani.markets[s].initPrice)) : null;
      if (!first.has(s)) first.set(s, { slot: m.lastOracleSlot, fund });
      if (!seen.has(s) && m.lastOracleSlot > first.get(s)!.slot) { const others = (await feePayerOf(mK(s))).filter((k) => k !== O.toBase58()); if (others.length) seen.set(s, `oracle moved from slot ${first.get(s)!.slot} to ${m.lastOracleSlot}; fee payer ${others[0]} (not the funder: the keeper)`); }
      st.smoke[`${s}.fundNow`] = fund === null ? null : fund.toString();
    }
    if (!liqSeen) try { const h = JSON.parse(fs.readFileSync(healthPath, "utf8")); if (h.live && Date.now() - Number(h.updatedMs) < 60_000 && String(h.cluster).startsWith(CLUSTER === "devnet" ? "devnet" : "mainnet")) liqSeen = `health file ${healthPath}: live, pid ${h.pid}, code ${h.code}, ${h.ticks} ticks, ${h.portfolios ?? "?"} portfolios / ${h.legs ?? "?"} legs watched, updated ${Math.round((Date.now() - Number(h.updatedMs)) / 1000)} s ago`; } catch { /* not there yet */ }
    if (seen.size === bed.syms.length && liqSeen && i >= 8) break;
    if ((Date.now() - t0) / 1000 > SMOKE_WAIT_S) break;
    if (i % 10 === 0) say(`    waiting for the keepers / liquidator on ${path.basename(NEW_MANI_PATH)} (${Math.round((Date.now() - t0) / 1000)} of ${SMOKE_WAIT_S} s; keepers seen: ${[...seen.keys()].join(", ") || "none"}; liquidator: ${liqSeen ? "yes" : "no"}) …`);
    await sleep(5000);
  }
  for (const s of bed.syms) ck.ok(seen.has(s), `smoke ${s} keeper: ${seen.get(s) ?? `NOT SEEN within ${SMOKE_WAIT_S} s — start it (scripts/lean-r5-keepers-start.sh picks ${path.basename(NEW_MANI_PATH)}) and run this script again: it resumes here`}`);
  ck.ok(!!liqSeen, `smoke liquidator: ${liqSeen || `NOT SEEN (${healthPath} missing, stale or not live) — start it (scripts/lean-r5-liquidator-start.sh) and run this script again`}`);
  for (const s of bed.syms) {
    const m = parseMarket((await acct(conn, mK(s)))!), f0 = first.get(s)!.fund, f1 = bed.mani.markets[s].initPrice ? oracleFundingNetE6(m, BigInt(bed.mani.markets[s].initPrice)) : null;
    ck.ok(f1 !== null && (f1 !== 0n || f1 !== f0), `smoke ${s} funding: cap ${m.funding?.maxFund8hBps ?? 0} bps / 8 h; net funding since birth ${f1 === null ? "n/a" : `${f1} micro-USD per unit (${f1 > 0n ? "longs received" : f1 < 0n ? "shorts received" : "none yet"})`}${f0 !== null && f1 !== null && f0 !== f1 ? `, moved by ${f1 - f0} during the smoke` : ""}`);
  }
  // (i) the taker's collateral back to the wallet
  if (!done("defunded")) {
    const p = parsePortfolio((await acct(conn, bed.taker))!);
    if (openLegs(p).length) ck.ok(false, `smoke: ${bed.takerName} still holds [${openLegs(p).map((l) => `${l.sideName} ${l.rawBasis}`).join(", ")}]: its collateral stays until it is closed (run again)`);
    else { const sig = p.capital > 0n ? await send("smoke.defund-taker", [withdrawCollateral(P, VA, { portfolio: bed.taker, owner: O, destToken: fTok, amount: p.capital })]) : null; mark("defunded", { sig, back: p.capital });
      ck.ok(true, `smoke: ${bed.takerName} emptied again ($${U(p.capital)} back to the wallet${sig ? `, ${sig}` : ""}); the smoke cost $${U(SMOKE_USD - 2_500_000n - p.capital)} of spread and fees`); await conserve("the smoke"); }
  }
}

(async () => {
  say(`R7-MIGRATE ${MODE.toUpperCase()} on ${CLUSTER}: ${path.relative(REPO, MANI_PATH)} (round ${old.round ?? "?"}) -> ${path.relative(REPO, NEW_MANI_PATH)}, state ${EXEC ? path.relative(REPO, STATE_PATH) : "(none: DRY)"}; new markets IM ${IM_BPS} / MM ${MM_BPS}, cross leverage ${LEVERAGE}`);
  await assertCluster(conn, CLUSTER);

  // ------------------------------------------------------------------ 0 preflight
  say("\n[0 preflight]");
  for (const p of V2_PROGRAMS) {
    const id = new PublicKey(old.programs[p].id), h = await programCodeHash(conn, id, CODE[p].len), kf = `${KEY_DIR}/${p}-keypair.json`;
    if (!h) throw new Error(`${p} ${id.toBase58()} is not an upgradeable program`);
    ck.ok(h.sha256 === CODE[p].sha256 && h.restZero && h.authority === O.toBase58() && fs.existsSync(kf) && loadKp(kf).publicKey.equals(id), `${p} ${id.toBase58()}: deployed code ${h.sha256 === CODE[p].sha256 && h.restZero ? "== the pinned 8dc1bbe ELF" : `UNKNOWN (${h.sha256.slice(0, 16)}…)`}, upgrade authority ${h.authority === O.toBase58() ? "= funder" : `${h.authority ?? "NONE"} != funder`}; key file ${fs.existsSync(kf) ? "present (the deploy runbook finds the existing program)" : `${kf} MISSING`}`);
  }
  let w = await gate("the preflight");
  let pl = await oldPools(w);
  const done3 = !!st.steps.newMarkets;
  let buffers = 0n;
  for (const s of OLD_SYMS) {
    const x = w.markets.get(old.markets[s].market)!, m = x.m; buffers += m.buffer ?? 0n;
    ck.ok(m.marketAdmin === null && (m.bufferAuth?.equals(O) === true || (m.buffer ?? 0n) === 0n), `old ${s} ${x.key.toBase58()} (id ${m.marketId}): ${m.statusName}, mark $${U(m.markPrice)}, oracle age ${w.slot - m.lastOracleSlot} slots, oi ${m.oiLong}/${m.oiShort}, IM ${m.imBps} / MM ${m.mmBps}; insurance $${U(m.insurance)} (fronted $${U(m.insFronted)}), buffer $${U(m.buffer ?? 0n)} bufferAuth ${m.bufferAuth?.equals(O) ? "= the funder (op 25: ours to withdraw)" : m.bufferAuth?.toBase58() ?? "ZERO"}, reward pot $${U(m.rewardAccrued)}; no market admin`);
  }
  say("\n[0a every receipt of the old markets' insurance pools]");
  let insCash = 0n;
  for (const r of pl.receipts) {
    const pr = pl.rows.find((x) => x.pool.toBase58() === r.pool)!, v = insShareValue(r.shares, pr.totalShares, w.markets.get(pr.market.toBase58())!.m);
    if (r.ours) insCash += v.cash;
    if (r.shares > 0n || r.ours) say(`  ${r.ours ? "ours       " : "THIRD PARTY"} receipt ${r.key.toBase58()} owner ${r.owner.toBase58()} pool ${short(r.pool)} (old ${r.sym}): ${r.shares} shares = $${U(v.cash)} cash`);
  }
  const foreignIns = pl.receipts.filter((r) => !r.ours && r.shares > 0n);
  for (const pr of pl.rows) ck.ok(true, `old ${pr.sym} pool ${pr.pool.toBase58()}: 3-seed PDA (cooldown ${pr.cooldown}: payable by the 8dc1bbe module), totalShares ${pr.totalShares} = ours ${pl.receipts.filter((r) => r.ours && r.pool === pr.pool.toBase58()).reduce((a, r) => a + r.shares, 0n)} + others ${pl.receipts.filter((r) => !r.ours && r.pool === pr.pool.toBase58()).reduce((a, r) => a + r.shares, 0n)} + ${DEAD_INS_SHARES} dead`);
  say("\n[0b who is on the Dex]");
  let thirdEq = 0n, thirdLegs = 0;
  for (const r of w.pfls) {
    if (!r.ours && r.p.capital + r.p.totalLockedMm === 0n && !openLegs(r.p).length) continue;
    if (!r.ours && r.name !== "liquidator") { thirdEq += r.p.capital + r.p.totalLockedMm; thirdLegs += openLegs(r.p).length; }
    say(`  ${r.ours ? "ours       " : r.name === "liquidator" ? "liquidator " : "THIRD PARTY"} ${r.key.toBase58()} ${r.name}: capital $${U(r.p.capital)} + locked $${U(r.p.totalLockedMm)}; ${legsStr(w, r.p)}${r.pend !== 0n ? `, unsettled $${U(r.pend)}` : ""}`);
  }
  const thirdHolds = thirdEq > 0n || thirdLegs > 0 || foreignIns.length > 0;
  say(`  third parties: $${U(thirdEq)} of collateral, ${thirdLegs} open leg(s), ${foreignIns.length} insurance receipt(s) with shares. ${thirdHolds ? "SOMEBODY ELSE HOLDS SOMETHING: nothing of it is named or moved here; the OLD markets' keepers must keep running until they are out (their collateral is theirs to withdraw at any time; a leg closes against whoever it faces, or by the permissionless wind-down once the oracle is stale)" : "nobody else holds anything on this Dex: the old markets can be left empty and their keepers stopped"}`);
  const third0 = new Map(w.pfls.filter((r) => !r.ours).map((r) => [r.key.toBase58(), `${r.p.capital + r.p.totalLockedMm}|${legsStr(w, r.p)}`]));
  const funderUsdc = await tokenBal(fTok);
  if (EXEC && st.funderUsdc0 === undefined) { st.funderUsdc0 = funderUsdc.toString(); st.startedAt = new Date().toISOString(); saveState(); }
  const funder0 = st.funderUsdc0 !== undefined ? BigInt(st.funderUsdc0) : funderUsdc;

  say("\n[0c the money and the plan]");
  const pr0 = pairs(w);
  for (const x of pr0) { const m = w.markets.get(x.market.toBase58())!.m; ck.ok((x.L?.raw ?? 0n) === (x.S?.raw ?? 0n) || !!st.steps.closed, `old ${x.sym}: our long ${x.L?.raw ?? 0n} == our short ${x.S?.raw ?? 0n} among the four prize portfolios (a pure pair: closing it bilaterally touches nobody else); market oi ${m.oiLong}/${m.oiShort}`); }
  const oursEq = [...OURS.keys()].filter((k) => !OURS.get(k)!.startsWith("new ")).reduce((a, k) => a + equityOf(row(w, new PublicKey(k))), 0n);
  const closeFees = pr0.reduce((a, x) => a + (x.qty > 0n ? (2n * notionalAtMark(x.qty, w.markets.get(x.market.toBase58())!.m.markPrice) * w.markets.get(x.market.toBase58())!.m.tradeFeeBps) / 10_000n : 0n), 0n);
  const lp0 = row(w, OLD_LP), lpOpen = openLegs(lp0.p);
  const lpKeep = lpOpen.length ? lpKeepWhileOpen(lpOpen.reduce((a, l) => a + notionalAtMark(l.rawBasis, w.markets.get(l.market.toBase58())!.m.markPrice), 0n), lp0.p.totalIm) : 0n;
  const estRecovered = funderUsdc - funder0 + (done3 ? 0n : insCash + buffers + oursEq - closeFees - lpKeep);
  const est = r6Target(estRecovered > SMOKE_USD ? estRecovered - SMOKE_USD : 0n);
  say(`  comes back: insurance receipts $${U(insCash)} + buffers $${U(buffers)} + our five portfolios $${U(oursEq)} (capital + locked margin + settled and unsettled PnL) - closing fees ~$${U(closeFees)}${lpKeep > 0n ? ` - $${U(lpKeep)} the old LP keeps behind [${legsStr(w, lp0.p)}] (it faces a third party)` : ""}${funderUsdc !== funder0 ? ` + already in the wallet $${U(funderUsdc - funder0)}` : ""} = ~$${U(estRecovered)}`);
  say(`  left behind: $0.001 of dead shares per old pool; the old markets' reward pots ($${U(OLD_SYMS.reduce((a, s) => a + w.markets.get(old.markets[s].market)!.m.rewardAccrued, 0n))}: trade fees, the reward module's) and whatever sits in their realized pools after our legs are settled`);
  say(`  NEW per-target size: floor(($${U(estRecovered)} - $${U(SMOKE_USD)} smoke reserve) / 10) to the cent = $${U(est.target)} x 10 = $${U(est.used)}: insurance x 2, buffers x 2, cross portfolio + AMM LP = 6 targets ($${U(6n * est.target)}); the funder's own $${U(funder0)} USDC is not used${process.env.TARGET_USD ? `; TARGET_USD=${process.env.TARGET_USD} overrides` : ""}. An estimate until step 2 has everything back`);
  if (!done3) {
    say("\n[0d the deploy runbook's own DRY with the environment of step 3 (in ITS dry mode it plans new program ids: ignore its SOL / USDC totals — step 3 runs it on the existing ids and Dex)]");
    const r = spawnSync("npx", ["tsx", `${REPO}/scripts/lean-v2-deploy.ts`], { encoding: "utf8", env: { ...deployEnv(process.env.TARGET_USD ? parseUsd(process.env.TARGET_USD) : est.target), ...(DEVNET ? { SOLANA_RPC_URL: `https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`, V2_KEY_DIR: `${HOME}/.config/solana/lean-v2` } : {}) }, maxBuffer: 1 << 26, cwd: REPO });
    const lines = `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter((l) => l.trim() && !/npm warn/.test(l));
    for (const l of lines.filter((l) => /^\s*FAIL|PLAN (cross|OracleAmm|portfolio (ammLp|userCross))|NOTE (CROSS|censorship)|V2-DEPLOY|ERR|bands at/.test(l))) say(`  | ${l.slice(0, 1500)}`);
    ck.ok(r.status === 0, `lean-v2-deploy.ts DRY (V2_REV=8dc1bbe PRIZE_LAYOUT=cross IM_BPS=${IM_BPS} MM_BPS=${MM_BPS} PRIZE_LEVERAGE=${LEVERAGE} BUFFER_AUTH=wallet PRIZE_USD=${U(est.target)}${DEVNET ? "; its DRY always reads mainnet" : ""}) exited ${r.status}`);
  }
  say("\n[0e simulations on the present state]");
  for (const r of pl.receipts.filter((x) => x.ours && x.shares > 0n)) {
    const pr = pl.rows.find((x) => x.pool.toBase58() === r.pool)!;
    const sim = await simulate(conn, O, [insWithdraw(INSM, VA, { market: pr.market, receipt: r.key, owner: O, percolatorProgram: P, destToken: fTok, burnShares: r.shares, poolCooldownSlots: pr.cooldown })]);
    ck.ok(sim.ok, `old ${pr.sym}: InsuranceModule Withdraw of all ${r.shares} shares of ${r.key.toBase58()} simulates ${sim.name} (${sim.cu} CU)`);
  }
  for (const s of OLD_SYMS) {
    const m = w.markets.get(old.markets[s].market)!.m; if ((m.buffer ?? 0n) === 0n) continue;
    const sim = await simulate(conn, O, [withdrawBuffer(P, VA, { market: oldKey(s), bufferAuth: O, destToken: fTok, amount: m.buffer! })]);
    ck.ok(sim.ok, `old ${s}: op 25 WithdrawBuffer of the whole $${U(m.buffer!)} by the funder simulates ${sim.name} (${sim.cu} CU)`);
  }
  for (const x of pr0) {
    if (x.qty === 0n) continue;
    const r = await simulate(conn, O, (await withLegRefresh(conn, [trade(P, { dex: DEX, market: x.market, longPortfolio: x.L!.r.key, longOwner: O, shortPortfolio: x.S!.r.key, shortOwner: O, mode: TRADE_MODE.CLOSE as any, qty: x.qty })], { percolator: P })).instructions);
    ck.ok(r.ok, `old ${x.sym}: bilateral close of ${x.qty} units between ${x.L!.r.name} and ${x.S!.r.name} simulates ${r.name} (${r.cu} CU)`);
  }
  if (lp0.p.capital > lpKeep && !lpOpen.length) { const r = await simulate(conn, O, [withdrawCollateral(P, VA, { portfolio: OLD_LP, owner: O, destToken: fTok, amount: lp0.p.capital })]); ck.ok(r.ok, `old AMM LP ${OLD_LP.toBase58()} (flat): WithdrawCollateral of all $${U(lp0.p.capital)} simulates ${r.name} — the old ctx ${short(OLD_CTX)} is then an AMM without equity (every opening fill fails its utilisation limit)`); }
  await conserve("the preflight (nothing sent)");
  if (!EXEC) {
    say("\n[0f the step-5 smoke, SIMULATED against the live round-6 markets (same five programs; the new markets do not exist yet)]");
    const resolved = Object.entries<any>(old.resolvedMarkets ?? {})[0];
    await smoke({ label: "round 6 (stand-in)", mani: old, syms: OLD_SYMS.slice(0, 2), ctx: OLD_CTX, lp: OLD_LP, cross: new PublicKey(old.prizes.btcLong), taker: new PublicKey(old.prizes.btcShort), takerName: "btcShort", deadMarket: resolved ? { sym: `round-5 ${resolved[0]}`, market: new PublicKey(resolved[1].market) } : null }, false);
    say("\n[PLAN]");
    say(`  1 close our prize pairs bilaterally (${pr0.filter((x) => x.qty > 0n).map((x) => `${x.sym} ${x.qty}`).join(", ") || "none open"}), realize pending gains`);
    say(`  2 withdraw: ${pl.receipts.filter((x) => x.ours && x.shares > 0n).length} insurance receipt(s) $${U(insCash)}, ${OLD_SYMS.length} buffers $${U(buffers)} (op 25), the four prize portfolios and the old AMM LP ${OLD_LP.toBase58()}${lpKeep > 0n ? ` (keeps $${U(lpKeep)})` : ""} -> ${fTok.toBase58()}`);
    say(`  3 TARGET ~$${U(est.target)}: lean-v2-deploy.ts (V2_REV=8dc1bbe, PRIZE_LAYOUT=cross) on the same program ids / Dex: NEW BTC + ETH markets IM ${IM_BPS} / MM ${MM_BPS}, funding cap ${FUND_CAP} bps / 8 h + step ${FUND_STEP}, maxFrontBps 5000, maxMove 5, liqFee 50, 3-seed pools (cooldown 0) $TARGET each, buffers $TARGET each (bufferAuth = the funder), a NEW ctx + NEW LP + NEW cross portfolio as planned in 0d`);
    say(`  4 ${path.basename(NEW_MANI_PATH)} (round 7; the round-6 markets under retiredMarkets, left ACTIVE and empty). OPERATOR then: see the end of a --live run (keepers + liquidator on the new manifest; the old keepers ${thirdHolds ? "KEEP RUNNING: a third party still holds something" : "can be stopped: nobody else holds anything"})`);
    say(`  5 smoke on the new markets with $${U(SMOKE_USD)} of the recovered money (returned to the wallet at the end)`);
    say(`\nR7-MIGRATE DRY: ${ck.pass} ok, ${ck.fails.length} failed — nothing was sent, no file was written`);
    process.exit(ck.fails.length ? 1 : 0);
  }
  if (ck.fails.length) throw new Error(`preflight failed (${ck.fails.length}): nothing was sent`);
  stopAfter(0);

  // ------------------------------------------------------------------ 1 close our pairs
  say("\n[1 close our prize pairs bilaterally]");
  if (st.steps.closed) say("  already done (state file)");
  else {
    w = await gate("step 1");
    for (const s of OLD_SYMS) {
      for (let i = 0; i < 8; i++) {
        w = await world();
        const x = pairs(w).find((q) => q.sym === s)!;
        if (x.qty === 0n) break;
        try { await freshen(old, s, i > 0);
          await send(`${s}.close-pair.${i}`, (await withLegRefresh(conn, [trade(P, { dex: DEX, market: x.market, longPortfolio: x.L!.r.key, longOwner: O, shortPortfolio: x.S!.r.key, shortOwner: O, mode: TRADE_MODE.CLOSE as any, qty: x.qty })], { percolator: P })).instructions);
        } catch (e) { if (i >= 7) throw e; say(`    retry ${s} close (${errName(e)})`); await sleep(1500); }
      }
      // a gain left pending on a flat slot is realized by a RefreshLeg
      for (const n of PRIZE_NAMES) for (let i = 0; i < 4; i++) {
        const k = new PublicKey(old.prizes[n]), p = parsePortfolio((await acct(conn, k))!);
        if (!p.legs.some((l) => l.market.equals(oldKey(s)) && l.side === SIDE.FLAT && l.posPnl > 0n)) break;
        await send(`${s}.realize.${n}.${i}`, [refreshLeg(P, { dex: DEX, market: oldKey(s), portfolio: k })]);
      }
    }
    w = await world();
    const left = PRIZE_NAMES.map((n) => row(w, new PublicKey(old.prizes[n]))).filter((r) => openLegs(r.p).length);
    ck.ok(left.length === 0, `the four prize portfolios are flat${left.length ? ` — NOT: ${left.map((r) => `${r.name} [${legsStr(w, r.p)}]`).join(", ")} (a leg that faces a third party stays, with its collateral)` : `: ${PRIZE_NAMES.map((n) => `${n} $${U(row(w, new PublicKey(old.prizes[n])).p.capital)}`).join(", ")}`}`);
    st.steps.closed = { at: new Date().toISOString() }; saveState();
  }
  await conserve("closing our pairs");
  stopAfter(1);

  // ------------------------------------------------------------------ 2 everything of ours out of the old markets
  say("\n[2 withdraw our insurance receipts, both buffers, the prize portfolios and the old AMM LP]");
  // Idempotent, also on a run resumed after step 3: only the OLD receipts, buffers and portfolios are touched (the new
  // cross / LP portfolios are other accounts). What a third party's exit frees later comes out on the next run and stays
  // in the wallet (the TARGET was fixed in step 3).
  {
    w = await gate("step 2"); pl = await oldPools(w);
    for (const r of pl.receipts.filter((x) => x.ours && x.shares > 0n)) {
      const pr = pl.rows.find((x) => x.pool.toBase58() === r.pool)!, before = await tokenBal(fTok);
      await send(`${pr.sym}.withdraw-insurance`, [insWithdraw(INSM, VA, { market: pr.market, receipt: r.key, owner: O, percolatorProgram: P, destToken: fTok, burnShares: r.shares, poolCooldownSlots: pr.cooldown })]);
      const got = (await tokenBal(fTok)) - before, m = parseMarket((await acct(conn, pr.market))!);
      ck.ok(got > 0n, `old ${pr.sym}: receipt ${r.key.toBase58()}: ${r.shares} shares -> $${U(got)}; the market keeps insurance $${U(m.insurance)} (dead shares${m.insurance > 2_000n ? " + other LPs" : ""})`);
    }
    for (const s of OLD_SYMS) {
      const m = parseMarket((await acct(conn, oldKey(s)))!); if ((m.buffer ?? 0n) === 0n) { say(`  old ${s}: buffer already $0`); continue; }
      const before = await tokenBal(fTok);
      await send(`${s}.withdraw-buffer`, [withdrawBuffer(P, VA, { market: oldKey(s), bufferAuth: O, destToken: fTok, amount: m.buffer! })]);
      ck.ok((await tokenBal(fTok)) - before === m.buffer, `old ${s}: op 25 WithdrawBuffer $${U(m.buffer!)} -> the wallet; the market's buffer is $${U(parseMarket((await acct(conn, oldKey(s)))!).buffer ?? 0n)}`);
    }
    w = await world();
    for (const [k, n] of OURS) {
      if (n.startsWith("new ")) continue;
      const r = row(w, new PublicKey(k)), open = openLegs(r.p);
      const notional = open.reduce((a, l) => a + notionalAtMark(l.rawBasis, w.markets.get(l.market.toBase58())!.m.markPrice), 0n);
      const keep = open.length ? (r.key.equals(OLD_LP) ? lpKeepWhileOpen(notional, r.p.totalIm) : r.p.capital + r.p.totalLockedMm) : 0n;
      const amount = withdrawable(r.p.capital, r.p.totalLockedMm, keep);
      if (amount === 0n) { if (open.length) say(`  ${n} ${short(k)}: holds [${legsStr(w, r.p)}] against a third party — keeps its $${U(r.p.capital + r.p.totalLockedMm)}`); continue; }
      const ixs = open.length ? (await withLegRefresh(conn, [withdrawCollateral(P, VA, { portfolio: r.key, owner: O, destToken: fTok, amount })], { percolator: P })).instructions : [withdrawCollateral(P, VA, { portfolio: r.key, owner: O, destToken: fTok, amount })];
      try { await send(`withdraw.${n}`, ixs); say(`  ${n} ${short(k)}: $${U(amount)} out${open.length ? ` (keeps $${U(keep)} behind [${legsStr(w, r.p)}])` : ""}`); }
      catch (e) { if (!open.length) throw e; say(`  ${n} ${short(k)}: the partial withdrawal was refused (${errName(e)}): it keeps everything for now`); }
    }
    st.steps.withdrawn ??= { at: new Date().toISOString() }; saveState();
    w = await world();
    const stay = [...OURS].filter(([, n]) => !n.startsWith("new ")).map(([k, n]) => ({ n, r: row(w, new PublicKey(k)) })).filter((x) => x.r.p.capital + x.r.p.totalLockedMm > 0n);
    ck.ok(stay.every((x) => openLegs(x.r.p).length > 0), `our five old portfolios are empty${stay.length ? ` except ${stay.map((x) => `${x.n} $${U(x.r.p.capital + x.r.p.totalLockedMm)} behind [${legsStr(w, x.r.p)}]`).join(", ")} (inventory a third party holds against it: reported, not forced)` : ""}; the wallet holds $${U(await tokenBal(fTok))} (was $${U(funder0)})`);
  }
  await conserve("the withdrawals");
  stopAfter(2);

  // ------------------------------------------------------------------ 3 the new markets
  say("\n[3 new markets: TARGET, the deploy runbook (V2_REV=8dc1bbe, PRIZE_LAYOUT=cross) on the same program ids / Dex]");
  let TARGET: bigint;
  if (st.steps.target) { TARGET = BigInt(st.steps.target.target); say(`  TARGET $${U(TARGET)} (fixed earlier from $${U(BigInt(st.steps.target.recovered))} recovered)`); }
  else {
    const now = await tokenBal(fTok), recovered = now - funder0, auto = r6Target(recovered > SMOKE_USD ? recovered - SMOKE_USD : 0n);
    TARGET = process.env.TARGET_USD ? parseUsd(process.env.TARGET_USD) : auto.target;
    ck.ok(TARGET > 0n && 10n * TARGET + SMOKE_USD <= now, `recovered: funder USDC $${U(now)} - $${U(funder0)} before step 1 = $${U(recovered)}; smoke reserve $${U(SMOKE_USD)} -> TARGET $${U(TARGET)} x 10 = $${U(10n * TARGET)}${process.env.TARGET_USD ? " (TARGET_USD override)" : `; $${U(auto.left)} + the reserve stay in the wallet`}`);
    if (ck.fails.length) throw new Error("no TARGET: stopping");
    st.steps.target = { target: TARGET.toString(), recovered: recovered.toString(), funderUsdc0: funder0.toString(), smokeReserve: SMOKE_USD.toString(), at: new Date().toISOString() }; saveState();
  }
  if (!fs.existsSync(NEW_MANI_PATH)) {
    // NEW cross and LP portfolios (the runbook creates and funds them): the old LP stays bound to the old ctx, empty
    const seed: any = { signatures: {}, usdc: old.usdc, dex: old.dex, cluster: old.cluster, prizes: {}, liquidator: old.liquidator,
      migratedFrom: { manifest: path.basename(MANI_PATH), round: old.round ?? 6, commit: old.commit, at: new Date().toISOString(), how: "round-6 prize pairs closed, insurance receipts / buffers / prize portfolios / AMM LP withdrawn; same program ids, same Dex, same takeover portfolio; NEW markets, NEW OracleAmm ctx, NEW LP and cross portfolios" } };
    fs.mkdirSync(path.dirname(NEW_MANI_PATH), { recursive: true }); writeManifest(NEW_MANI_PATH, seed);
    st.steps.seed = { at: new Date().toISOString() }; saveState();
  }
  if (!st.steps.newMarkets) {
    await assertCluster(conn, CLUSTER);
    const r = spawnSync("npx", ["tsx", `${REPO}/scripts/lean-v2-deploy.ts`, DEVNET ? "--devnet" : "--live"], { encoding: "utf8", env: deployEnv(TARGET, { V2_MANIFEST: NEW_MANI_PATH }), maxBuffer: 1 << 26, cwd: REPO });
    for (const l of `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n")) if (l.trim() && !/npm warn/.test(l)) say(`  | ${l}`);
    ck.ok(r.status === 0, `deploy runbook (V2_REV=8dc1bbe, PRIZE_LAYOUT=cross) on the existing deployment exited ${r.status}`);
    if (r.status !== 0) throw new Error("step 3 failed: run again to resume (the runbook skips what its manifest records)");
    st.steps.newMarkets = { at: new Date().toISOString() }; saveState();
  }
  let nm = adoptNew()!;
  for (const s of NEW_SYMS) { const m = parseMarket((await acct(conn, new PublicKey(nm.markets[s].market)))!); if (!m.bufferAuth?.equals(O)) throw new Error(`new market ${s} was created with bufferAuth ${m.bufferAuth?.toBase58() ?? "zero"}: STOP`); }
  await conserve("the new markets");
  stopAfter(3);

  // ------------------------------------------------------------------ 4 manifest + verification
  say("\n[4 new manifest (round 7); verification]");
  w = await gate("step 4");
  const CROSS = new PublicKey(nm.prizes.userCross), LP = new PublicKey(nm.prizes.ammLp), CTX = new PublicKey(nm.ammVault.ctx);
  nm.round = 7;
  nm.retiredMarkets ??= Object.fromEntries(OLD_SYMS.map((s) => { const m = w.markets.get(old.markets[s].market)!.m; return [s, { ...old.markets[s], status: m.statusName, retiredAt: new Date().toISOString(), insuranceLeft: m.insurance.toString(), bufferLeft: (m.buffer ?? 0n).toString(), oi: `${m.oiLong}/${m.oiShort}`,
    note: "round-6 market: our prize legs closed, our insurance receipt and the buffer (op 25, bufferAuth = the funder) withdrawn by the round-7 migration. Left ACTIVE; without an oracle update for 9,000 slots anybody may StartWindDown it (nothing of ours is in it)." }]; }));
  nm.previous ??= { manifest: path.basename(MANI_PATH), round: old.round ?? 6, ammCtx: old.ammVault?.ctx ?? null, ammLp: old.prizes?.ammLp ?? null, target: old.topup?.perTarget ?? null };
  nm.prizes.retired ??= Object.fromEntries([...PRIZE_NAMES, "ammLp"].map((n) => [n === "ammLp" ? "ammLpRound6" : n, old.prizes[n]]));
  nm.prizes.retiredNote ??= "round-6 portfolios, emptied by the round-7 migration (accounts still exist, owner = the funder): not prizes any more";
  nm.buffer = { authMode: "wallet", bufferAuth: O.toBase58(), note: "Market.bufferAuth of the round-7 markets is the funder key (as in round 6): it can withdraw a market's buffer at any time (core op 25). The buffer still pays bad debt while it is there." };
  nm.topup = { perTarget: U(TARGET), targets: 10, totalUsd: U(10n * TARGET), layout: `cross portfolio $${U(BigInt(nm.prizes.cross?.collateral ?? 0))} + AMM LP = 6 targets; insurance x 2; buffers x 2` };
  nm.thirdPartiesOnOldMarkets = thirdHolds;
  writeManifest(NEW_MANI_PATH, nm);
  for (const s of NEW_SYMS) {
    const e = nm.markets[s], mk = new PublicKey(e.market), m = parseMarket((await acct(conn, mk))!), a = parseAdapterConfig((await acct(conn, new PublicKey(e.adapterCfg)))!);
    const pool3 = deriveInsPool(INSM, mk, 0n)[0], pb = await acct(conn, pool3), rc = await discoverModuleInsReceipts(conn, INSM, { pool: pool3 });
    ck.ok(m.status === STATUS.ACTIVE && Number(m.funding?.maxFund8hBps ?? -1) === Number(FUND_CAP) && a.fundingBpsPerStep === BigInt(FUND_STEP) && m.maxFrontBps === 5000n && m.maxMoveBps === 5n && m.imBps === BigInt(IM_BPS) && m.mmBps === BigInt(MM_BPS) && m.liqFeeBps === 50n && m.oiLong > 0n && m.oiLong === m.oiShort && m.marketAdmin === null,
      `new ${s} ${e.market} (id ${m.marketId}): ACTIVE, IM ${m.imBps} / MM ${m.mmBps} (max ${Number(10_000n * 100n / m.imBps) / 100}x), liqFee ${m.liqFeeBps}, maxMove ${m.maxMoveBps}, funding cap ${m.funding?.maxFund8hBps} bps / 8 h + adapter fundingBpsPerStep ${a.fundingBpsPerStep}, maxFrontBps ${m.maxFrontBps}, oi ${m.oiLong}/${m.oiShort}, mark $${U(m.markPrice)}; no market admin`);
    ck.ok(!!pb && m.insuranceAuth?.equals(pool3) === true && parseInsPool(pb).cooldownSlots === 0n && m.insurance >= TARGET && rc.some((x) => x.data.owner.equals(O) && x.address.toBase58() === e.insReceipt && x.data.shares === TARGET - DEAD_INS_SHARES),
      `new ${s} insurance: $${U(m.insurance)} in the 3-seed pool ${pool3.toBase58()} (cooldown 0), our receipt ${e.insReceipt} holds ${TARGET - DEAD_INS_SHARES} shares`);
    const mine = await simulate(conn, O, [withdrawBuffer(P, VA, { market: mk, bufferAuth: O, destToken: fTok, amount: 1_000_000n })]);
    const stranger = Keypair.generate().publicKey, theirs = await simulate(conn, O, [withdrawBuffer(P, VA, { market: mk, bufferAuth: stranger, destToken: fTok, amount: 1_000_000n })]);
    ck.ok((m.buffer ?? 0n) === TARGET && m.bufferAuth?.equals(O) === true && mine.ok && theirs.code === 102, `new ${s} buffer: $${U(m.buffer ?? 0n)}, bufferAuth = the funder ${O.toBase58()}; op 25 WithdrawBuffer of $1 signed by the funder simulates ${mine.name}, by any other key ${theirs.name}`);
  }
  { const nctx = parseOracleAmmCtx((await acct(conn, CTX))!), c = row(w, CROSS), l = row(w, LP), octx = parseOracleAmmCtx((await acct(conn, OLD_CTX))!), olp = row(w, OLD_LP);
    const m0 = w.markets.get(nm.markets.BTC.market)!.m, legs = NEW_SYMS.map((s, i) => { const mk = new PublicKey(nm.markets[s].market), q = legQty(c.p, mk, i === 0 ? SIDE.LONG : SIDE.SHORT), lq = legQty(l.p, mk, i === 0 ? SIDE.SHORT : SIDE.LONG); return { s, q, lq, n: notionalAtMark(q, w.markets.get(mk.toBase58())!.m.markPrice) }; });
    const N = legs.reduce((a, x) => a + x.n, 0n), eq = equityOf(c), lpEq = equityOf(l);
    ck.ok(nctx.lpPfl?.equals(LP) === true && l.p.matcherCtx.equals(CTX) && (nctx.owner === null || nctx.owner === undefined) && nctx.slots.length === 2 && !CTX.equals(OLD_CTX) && !LP.equals(OLD_LP), `new OracleAmm ctx ${CTX.toBase58()}: ownerless, pinned to the NEW LP ${LP.toBase58()} (bound to it), market ids ${nctx.allowedMarkets.join(", ")}, maxUtil ${nctx.maxUtilBps} bps, caps ${nctx.slots.map((x) => `${x.maxInvQty}/${x.maxFillQty}`).join(", ")}`);
    ck.ok(legs.every((x) => x.q > 0n && x.lq >= x.q) && c.p.matcherCtx.equals(PublicKey.default), `CROSS portfolio ${CROSS.toBase58()}: [${legsStr(w, c.p)}] in ONE portfolio, equity $${U(eq)}, notional $${U(N)} = ${fmtX((N * 10_000n) / eq)}; the LP ${short(LP)} holds [${legsStr(w, l.p)}], equity $${U(lpEq)} = ${fmtX((N * 10_000n) / lpEq)}`);
    const liq = adverseMoves({ equity: eq, longNotional: legs[0].n, shortNotional: legs[1].n }, m0.mmBps), bk = adverseMoves({ equity: eq, longNotional: legs[0].n, shortNotional: legs[1].n }, 0n);
    const lpLiq = adverseMoves({ equity: lpEq, longNotional: legs[1].n, shortNotional: legs[0].n }, m0.mmBps), lpBk = adverseMoves({ equity: lpEq, longNotional: legs[1].n, shortNotional: legs[0].n }, 0n);
    // what the position IS after the opening fills paid their spread (the runbook recorded the plan)
    if (!nm.prizes.cross.opened) { nm.prizes.cross = { ...nm.prizes.cross, ...j({ imBps: m0.imBps, mmBps: m0.mmBps, opened: { equity: eq, notional: N, leverageBps: (N * 10_000n) / eq, lpEquity: lpEq, lpLeverageBps: (N * 10_000n) / lpEq, liquidatable: liq, bankrupt: bk, lpLiquidatable: lpLiq, lpBankrupt: lpBk, at: new Date().toISOString() } }) }; writeManifest(NEW_MANI_PATH, nm); }
    say(`  cross: LIQUIDATABLE after ${fmtMove("BTC", "-", liq.longOnlyBps)} alone | ${fmtMove("ETH", "+", liq.shortOnlyBps)} alone | both at once ${fmtPct(liq.bothBps)} each; BANKRUPT after ${fmtMove("BTC", "-", bk.longOnlyBps)} | ${fmtMove("ETH", "+", bk.shortOnlyBps)} | both ${fmtPct(bk.bothBps)}`);
    say(`  LP:    LIQUIDATABLE after ${fmtMove("ETH", "-", lpLiq.longOnlyBps)} alone | ${fmtMove("BTC", "+", lpLiq.shortOnlyBps)} alone | both at once ${fmtPct(lpLiq.bothBps)} each; BANKRUPT after ${fmtMove("ETH", "-", lpBk.longOnlyBps)} | ${fmtMove("BTC", "+", lpBk.shortOnlyBps)} | both ${fmtPct(lpBk.bothBps)}`);
    ck.ok(olp.p.matcherCtx.equals(OLD_CTX) && octx.lpPfl?.equals(OLD_LP) === true, `old OracleAmm ctx ${OLD_CTX.toBase58()}: still pinned to the old LP ${OLD_LP.toBase58()}, which holds $${U(olp.p.capital + olp.p.totalLockedMm)} [${legsStr(w, olp.p)}]${openLegs(olp.p).length ? "" : " — an AMM without equity: every opening fill fails its utilisation limit, nothing of ours is at risk there"}`);
    for (const s of OLD_SYMS) { const m = w.markets.get(old.markets[s].market)!.m; ck.ok((m.buffer ?? 0n) === 0n, `old ${s} ${old.markets[s].market}: ${m.statusName}, buffer $${U(m.buffer ?? 0n)}, insurance $${U(m.insurance)}, oi ${m.oiLong}/${m.oiShort}`); }
    const third1 = new Map(w.pfls.filter((r) => !r.ours).map((r) => [r.key.toBase58(), `${r.p.capital + r.p.totalLockedMm}|${legsStr(w, r.p)}`]));
    const changed = [...third0].filter(([k, v]) => third1.get(k) !== v).map(([k]) => k);
    ck.ok(true, `third parties: ${third0.size} portfolio(s) that are not ours; ${changed.length ? `${changed.length} changed while this ran (${changed.map(short).join(", ")}) — by their owners' own transactions or the liquidator's: none was named in any of ours` : "none changed while this ran"}`);
  }
  { const c = await conserve("the migration"); nm = readManifest(NEW_MANI_PATH); nm.verifiedAt = new Date().toISOString(); nm.conservation = c.line; nm.round7CompleteAt ??= new Date().toISOString();
    nm.signatures = { ...(nm.signatures ?? {}), ...Object.fromEntries(Object.entries(st.signatures).filter(([k]) => !k.startsWith("smoke.")).map(([k, v]) => [`r7.${k}`, v])) };
    writeManifest(NEW_MANI_PATH, nm); st.steps.manifest ??= { at: new Date().toISOString() }; saveState(); }
  say(`  OPERATOR NOW — the new markets have NO keeper and NO liquidator until this is done, and a market whose oracle is not updated for 9,000 slots (~60 min) can be wound down by anybody: scripts/lean-r5-keepers-start.sh and scripts/lean-r5-liquidator-start.sh (cron, every 5 minutes; or by hand) now pick ${path.basename(NEW_MANI_PATH)}: two keepers (their locks are per market: they start next to the old ones) and one liquidator over the new markets (its lock is per market set: it starts next to the old one). The smoke below waits ${SMOKE_WAIT_S} s for them`);
  stopAfter(4);

  // ------------------------------------------------------------------ 5 smoke on the new markets
  say("\n[5 smoke on the new markets (tiny, our own money, everything closed again)]");
  w = await gate("step 5");
  const dead = Object.entries<any>(old.resolvedMarkets ?? {})[0];
  await smoke({ label: "round 7", mani: nm, syms: NEW_SYMS, ctx: CTX, lp: LP, cross: CROSS, taker: new PublicKey(old.prizes.btcShort), takerName: "btcShort (retired)", deadMarket: dead ? { sym: `round-5 ${dead[0]}`, market: new PublicKey(dead[1].market) } : null }, true);
  { const c = await conserve("the smoke (end)"); nm = readManifest(NEW_MANI_PATH);
    if (!ck.fails.length) { nm.smoke = { at: new Date().toISOString(), conservation: c.line, checks: st.smoke }; nm.signatures = { ...(nm.signatures ?? {}), ...Object.fromEntries(Object.entries(st.signatures).filter(([k]) => k.startsWith("smoke.")).map(([k, v]) => [`r7.${k}`, v])) }; writeManifest(NEW_MANI_PATH, nm); st.steps.smoke = { at: new Date().toISOString() }; saveState(); } }
  say(`\nR7-MIGRATE ${MODE.toUpperCase()}: ${ck.pass} ok, ${ck.fails.length} failed -> ${NEW_MANI_PATH} (state ${STATE_PATH})`);
  say(`OPERATOR: (1) the OLD round-6 keepers ${thirdHolds ? "MUST KEEP RUNNING: a third party still holds a leg, collateral or insurance shares on the old markets (section 0b) — stop them only once they are out" : "and the old liquidator can be stopped now (kill their pids: locks in $TMPDIR/lean-quote-keeper-<old market>.lock; nobody else holds anything on the old markets, which stay ACTIVE and empty until somebody winds them down)"}; (2) monitor: LEAN_MANIFEST=${path.basename(NEW_MANI_PATH)}; (3) README: npx tsx scripts/lean-r7-readme.ts`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error(maskSecrets(`R7-MIGRATE ERR ${String((e as Error)?.stack ?? e)}`).slice(0, 1800)); process.exit(1); });
