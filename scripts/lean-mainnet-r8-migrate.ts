/** ROUND 7 -> ROUND 8: move the live bounty onto the insurance module of percolator-lean 2bb0aa2 (the 1bcb95f ELF:
 *  minShares, queued withdrawals, 160 B pools / 104 B receipts), upgrading the module IN PLACE (same program id).
 *  The new module refuses every 152 B pool and 88 B receipt (InvalidAccountData; lean-devnet/r8/README.md), so
 *  everything of ours leaves the round-7 markets FIRST, while the old module is still live, and comes back on NEW
 *  markets with new pools. Owner decision 2026-12-09: "once smokes on devnet do the migration"; pools with a withdraw
 *  hold of R8_INS_DELAY_SLOTS (1500); standing rule "admin free but reversable, and max risk positions".
 *
 *    npx tsx scripts/lean-mainnet-r8-migrate.ts                 DRY (default): the MAINNET plan against the live state
 *                                                               (lean-mainnet-v4.json). Reads and simulates only:
 *                                                               nothing is sent, no file is written.
 *    R8_MANIFEST=<devnet mirror> R8_NEW_MANIFEST=<out> R8_KEY_DIR=<its keys> npx tsx scripts/lean-mainnet-r8-migrate.ts --devnet
 *    CONFIRM_MAINNET=yes npx tsx scripts/lean-mainnet-r8-migrate.ts --live                 MAINNET
 *    --until=N        stop (exit 0) after step N (0..6)
 *    --finish-smoke   only the end of step 6: withdraw the two $1 smoke receipts once their queued requests have
 *                     matured, close them (a plain re-run does the same)
 *
 *  Steps (recorded in the state file; every step also looks at the chain and skips what is done: a stopped run is
 *  resumed by running it again). V == SPL == C + I + R + F + B is checked after every step. This script signs with the
 *  funder key only, for portfolios / receipts / buffers that are the funder's, and never names anybody else's portfolio.
 *    0 preflight   the five programs (code, upgrade authority = the funder, key files), the standing rule on the old
 *                  markets (bufferAuth = the funder, no other authority), EVERY account the module owns (pools and
 *                  receipts of any size), every portfolio on the Dex (ours / liquidator / third party), the money, the
 *                  plan of the new layout (the deploy runbook's own DRY), simulations.
 *    1 close       the cross position and the liquidation canary against the AMM's LP (bilateral Trade mode 1 between
 *                  two portfolios of the funder when the program takes it, else reduce-only OracleAmm fills in slices);
 *                  the LP ends flat. REFUSED while a third party (or the liquidator's takeover portfolio) holds a leg.
 *    2 withdraw    our insurance receipts in full, CloseReceipt of EVERY receipt of the funder (they can never be closed
 *                  after the upgrade), both buffers (op 25, bufferAuth = the funder), the cross / canary / LP collateral.
 *    3 upgrade     gate: no receipt account left under the module, no third-party collateral / leg / receipt. Then the
 *                  pinned ELF is written to a buffer (solana program write-buffer; buffer key 0600), the gate is checked
 *                  AGAIN, and ONE transaction upgrades the module. On-chain sha256 == abi.ts LEAN_CODE.
 *    4 new markets TARGET = floor((recovered - smoke reserve - canary) / 10) to the cent. scripts/lean-v2-deploy.ts on
 *                  the same program ids and Dex: BTC + ETH, IM 500 / MM 250, maxMove 5, liqFee 50, funding cap 5 bps /
 *                  8 h + adapter step 1, maxFrontBps 5000, insurance pools with cooldown 0 and the withdraw hold
 *                  ($TARGET each on 104 B receipts, nothing queued), buffers $TARGET each (bufferAuth = THE FUNDER), a NEW
 *                  PercolatorVault program (NEW id, deployed here) whose adminless vault owns the LP portfolio of a NEW
 *                  ownerless OracleAmm ctx — our LP money is our SHARES in that vault (lockup R8_VAULT_LOCKUP_SLOTS after
 *                  the last deposit), funded only after one tiny fill proved the bind — a NEW cross portfolio at the IM
 *                  limit (cross + LP = 6 x TARGET), then scripts/lean-canary.ts: a NEW liquidation canary of R8_CANARY_USD.
 *                  ONE-WAY DOOR: from the first deposit under the new module a rollback to the old ELF would strand it.
 *    5 manifest    R8_NEW_MANIFEST (lean-mainnet-v5.json): round 8, the round-7 markets under `retiredMarkets`.
 *                  Verification incl. the standing rule on the new state (no authority that is not a PDA or the funder,
 *                  bufferAuth = the funder, cross leverage >= 18x as opened).
 *    6 smoke       tiny, with our own money: an OracleAmm fill opened and closed on both markets, RefreshLeg of both
 *                  cross legs in one transaction, per pool $1 on a fresh SIGNED 104 B receipt with minShares (one share
 *                  more: 510; unsigned receipt: refused) -> Withdraw without a request 511 -> RequestWithdraw ->
 *                  Withdraw before the unlock slot 513 -> second request 514 -> after the hold: Withdraw + CloseReceipt
 *                  (waits R8_QUEUE_WAIT_S for it, else --finish-smoke); $1 into the LP vault on a fresh receipt ->
 *                  WithdrawVault inside the lockup 501 -> after it: WithdrawVault of all shares (the receipt closes);
 *                  a Deposit into an OLD 152 B pool is refused;
 *                  op 25 simulated for the funder (OK) and another key (102); keepers and liquidator seen on the new
 *                  manifest; funding moving.
 *  NOT done here: no keeper, liquidator or monitor is stopped or started (the commands are printed).
 *
 *  Env: R8_MANIFEST, R8_NEW_MANIFEST, R8_KEY_DIR, R8_STATE, R8_IM_BPS (500), R8_MM_BPS (250), R8_LEVERAGE (max),
 *  R8_INS_DELAY_SLOTS (1500), R8_VAULT_LOCKUP_SLOTS (= R8_INS_DELAY_SLOTS), R8_SMOKE_USD (13), R8_CANARY_USD (10), R8_SMOKE_WAIT_S (420), R8_QUEUE_WAIT_S (900),
 *  R8_CLOSE_ROUTE (auto | bilateral | amm), R8_LIQ_HEALTH, TARGET_USD, FUND_CAP_8H_BPS, FUND_BPS_PER_STEP, V2_BUILD_DIR,
 *  SOLANA_CLI, SOLANA_RPC_URL. No secret is printed. */
import { Keypair, PublicKey, SystemProgram, SYSVAR_CLOCK_PUBKEY, SYSVAR_RENT_PUBKEY, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  LEAN_CODE, LEAN_PROGRAMS, LEAN_REV, assertCluster, maskSecrets, manifestAbi, TRADE_MODE, SIDE, STATUS, MARKET_SIZE, ADAPTER_CFG_SIZE, REWARD_CFG_SIZE, PORTFOLIO_SIZE, ORACLE_AMM_CTX_SIZE,
  INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, MAGIC_INS_POOL, MAGIC_INS_RECEIPT, DEAD_INS_SHARES, INS_POOL_MIN_RENT_LAMPORTS,
  trade, withLegRefresh, refreshLeg, withdrawCollateral, depositCollateral, withdrawBuffer, snapshotDex, deriveDexVault, deriveOracleAuth, deriveRewAuth,
  deriveInsPool, insWithdraw, insDeposit, insRequestWithdraw, insCloseReceipt, parseInsPool, parseModuleInsReceipt, insShareValue, insDepositMint, insQueuedWithdrawProblem,
  PV_RECEIPT_SIZE, DEAD_PV_SHARES, deriveVaultAuthority, pvDeposit, pvWithdraw, parsePvVault, parsePvReceipt, pvWithdrawProblem, vaultMaxBurn,
  parseMarket, parsePortfolio, parseOracleAmmCtx, parseAdapterConfig, oracleAmmTradeFresh, marketState, portfolioState, unsettledPnl, notionalAtMark, oracleFundingNetE6, adverseMoves, fmtX, fmtPct, fmtMove,
  type ClusterName, type VaultAccounts, type Portfolio, type Market, type MktState,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, keypairFile, Checks, conservation, programCodeHash, parseUsd, sleep, errName, pythCranker, simulate as simulateOnce } from "./_lean-lib.js";
const simulate: typeof simulateOnce = async (...a) => { let r = await simulateOnce(...a); for (let i = 0; i < 4 && /BlockhashNotFound/.test(r.name); i++) { await sleep(800); r = await simulateOnce(...a); } return r; };

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const LIVE = argv.includes("--live"), DEVNET = argv.includes("--devnet"), FINISH = argv.includes("--finish-smoke");
const LAST = 6;
const UNTIL = Number(argv.find((a) => a.startsWith("--until="))?.slice(8) ?? String(LAST));
for (const a of argv) if (!["--live", "--devnet", "--finish-smoke"].includes(a) && !a.startsWith("--until=")) throw new Error(`unknown argument ${a}`);
if (!Number.isInteger(UNTIL) || UNTIL < 0 || UNTIL > LAST) throw new Error(`--until must be 0..${LAST}`);
if (LIVE && DEVNET) throw new Error("pass either --devnet or --live");
const MODE: "dry" | "devnet" | "live" = LIVE ? "live" : DEVNET ? "devnet" : "dry";
const EXEC = MODE !== "dry";
if (FINISH && !EXEC) throw new Error("--finish-smoke needs --devnet or --live");
const CLUSTER: ClusterName = DEVNET ? "devnet" : "mainnet";
if (LIVE && process.env.CONFIRM_MAINNET !== "yes") throw new Error("--live sends MAINNET transactions: set CONFIRM_MAINNET=yes");
if (DEVNET && (!process.env.R8_MANIFEST || !process.env.R8_KEY_DIR || !process.env.R8_NEW_MANIFEST)) throw new Error("--devnet needs R8_MANIFEST (the mirror's manifest), R8_KEY_DIR (its key directory) and R8_NEW_MANIFEST");
const MANI_PATH = path.resolve(process.env.R8_MANIFEST ?? `${REPO}/lean-mainnet-v4.json`);
const NEW_MANI_PATH = path.resolve(process.env.R8_NEW_MANIFEST ?? `${REPO}/lean-mainnet-v5.json`);
const KEY_DIR = process.env.R8_KEY_DIR ?? `${HOME}/.config/solana/lean-v2`;
const STATE_PATH = process.env.R8_STATE ?? NEW_MANI_PATH.replace(/\.json$/, ".migrate-state.json");
if (NEW_MANI_PATH === MANI_PATH) throw new Error("R8_NEW_MANIFEST must not be the round-7 manifest (it is never rewritten)");
const BUILD = process.env.V2_BUILD_DIR ?? `/home/ubuntu/build-tree/${LEAN_REV}/percolator-lean/build`;
const SOLANA_CLI = process.env.SOLANA_CLI ?? `${HOME}/.local/agave-latest/bin/solana`;
const rpcUrl = process.env.SOLANA_RPC_URL ?? `https://${CLUSTER}.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = makeConn(rpcUrl);
const FUNDER_KEY = `${HOME}/.config/solana/id.json`;
const funder = loadKp(FUNDER_KEY), O = funder.publicKey;
const IM_BPS = process.env.R8_IM_BPS ?? "500", MM_BPS = process.env.R8_MM_BPS ?? "250", LEVERAGE = process.env.R8_LEVERAGE ?? "max";
const FUND_CAP = process.env.FUND_CAP_8H_BPS ?? "5", FUND_STEP = process.env.FUND_BPS_PER_STEP ?? "1";
const INS_DELAY = BigInt(process.env.R8_INS_DELAY_SLOTS ?? "1500");
const VAULT_LOCKUP = BigInt(process.env.R8_VAULT_LOCKUP_SLOTS ?? INS_DELAY.toString());
const SMOKE_USD = parseUsd(process.env.R8_SMOKE_USD ?? "13"), CANARY_USD = parseUsd(process.env.R8_CANARY_USD ?? "10"), RESERVE = SMOKE_USD + CANARY_USD;
const SMOKE_WAIT_S = Number(process.env.R8_SMOKE_WAIT_S ?? "420"), QUEUE_WAIT_S = Number(process.env.R8_QUEUE_WAIT_S ?? "900");
const CLOSE_ROUTE = (process.env.R8_CLOSE_ROUTE ?? "auto").toLowerCase();
if (!["auto", "bilateral", "amm"].includes(CLOSE_ROUTE)) throw new Error("R8_CLOSE_ROUTE must be auto, bilateral or amm");
/** the standing rule's floor on the cross position, as opened (bps of its equity) */
const MIN_CROSS_LEV_BPS = 180_000n;
/** THE ONLY LEGACY IN THIS FILE: the module ELF of rounds 5-7 (c1edaff .. cac0572) and its account sizes — what this
 *  migration winds down. The client (src/lean/insurance-module.ts) speaks the new module only. Withdraw / CloseReceipt
 *  bytes, the account lists and the address of a delay-0 pool are the same in both. */
const OLD_INS = { len: 16_264, sha256: "59514756634c1b57434ef37ad046a23384f8551620fab38274538d8ebc533667", poolSize: 152, receiptSize: 88, rev: "c1edaff" } as const;
const NEW_INS = LEAN_CODE.insurance_module;
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const NEW_SYMS = ["BTC", "ETH"] as const;

const ck = new Checks();
const say = (l: string) => console.log(maskSecrets(l));
const short = (k: PublicKey | string) => `${String(k).slice(0, 8)}…`;
const sol = (lamports: number | bigint) => (Number(lamports) / 1e9).toFixed(5);
const old = readManifest(MANI_PATH);
if (manifestAbi(old) !== "v2") throw new Error(`${MANI_PATH} is not a v2 manifest`);
if ((String(old.cluster ?? "mainnet").startsWith("devnet") ? "devnet" : "mainnet") !== CLUSTER) throw new Error(`${MANI_PATH} is a ${old.cluster} manifest, this run is ${CLUSTER}`);
if (old.prizes?.layout !== "cross-amm" || !old.prizes?.userCross || !old.prizes?.ammLp) throw new Error(`${MANI_PATH} is not a round-7 (cross-amm) manifest`);
const st: any = EXEC && fs.existsSync(STATE_PATH) ? JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) : { steps: {}, signatures: {}, smoke: {} };
st.smoke ??= {};
const saveState = () => { if (EXEC) { fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true }); const t = `${STATE_PATH}.tmp-${process.pid}`; fs.writeFileSync(t, JSON.stringify(st, null, 2) + "\n"); fs.renameSync(t, STATE_PATH); } };

const P = new PublicKey(old.percolator), ADP = new PublicKey(old.oracleAdapter), RM = new PublicKey(old.rewardModule), INSM = new PublicKey(old.insuranceModule), DEX = new PublicKey(old.dex), MINT = new PublicKey(old.usdc);
const AMM = new PublicKey(old.oracleAmmMatcher);
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const OLD_LP = new PublicKey(old.prizes.ammLp), OLD_CTX = new PublicKey(old.ammVault.ctx), OLD_CROSS = new PublicKey(old.prizes.userCross);
const OLD_CANARY = old.canary?.portfolio ? new PublicKey(old.canary.portfolio) : null;
const OLD_SYMS = Object.keys(old.markets) as string[];
const oldKey = (s: string) => new PublicKey(old.markets[s].market);
const symOf = new Map<string, string>(OLD_SYMS.map((s) => [old.markets[s].market as string, `old ${s}`]));
/** every portfolio this script may sign for or name (all owned by the funder: checked by the gate). The new cross / LP /
 *  canary portfolios are added once step 4 has made them. */
const OURS = new Map<string, string>([[OLD_CROSS.toBase58(), "userCross"], [OLD_LP.toBase58(), "ammLp"], ...(OLD_CANARY ? [[OLD_CANARY.toBase58(), "canary"] as [string, string]] : [])]);
/** the positions step 1 closes against the LP */
const OLD_TAKERS = [OLD_CROSS, ...(OLD_CANARY ? [OLD_CANARY] : [])];
const LIQ = new Set<string>(Object.values<string>(old.liquidator?.portfolios ?? {}));
const LIQ_OWNER: string | undefined = old.liquidator?.owner;
const tokenBal = (k: PublicKey) => conn.getTokenAccountBalance(k).then((b) => BigInt(b.value.amount)).catch(() => 0n);
const j = (x: any) => JSON.parse(JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
/** the new LP portfolio: owned by the PercolatorVault's PDA, not by the funder — nobody signs for it; our fills name it */
const VAULT_LP = new Map<string, string>();
function adoptNew() {
  if (!fs.existsSync(NEW_MANI_PATH)) return null;
  const nm = readManifest(NEW_MANI_PATH);
  for (const [n, k] of [["new userCross", nm.prizes?.userCross], ["new ammLp", nm.prizes?.ammLp], ["new canary", nm.canary?.portfolio]] as const) if (typeof k === "string") OURS.set(k, n);
  if (nm.ammVault?.vault?.portfolio && nm.ammVault.vault.authority) VAULT_LP.set(nm.ammVault.vault.portfolio, nm.ammVault.vault.authority);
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

// ------------------------------------------------------------------ the Dex: markets and portfolios
interface PRow { key: PublicKey; p: Portfolio; name: string; ours: boolean; pend: bigint }
interface World { slot: bigint; markets: Map<string, { key: PublicKey; m: Market; sym: string }>; mk: Map<string, MktState>; pfls: PRow[] }
const openLegs = (p: Portfolio) => p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
async function world(): Promise<World> {
  const snap = await snapshotDex(conn, P, DEX), slot = BigInt(await conn.getSlot("confirmed"));
  const keys = [...snap.markets.map((m) => m.address), ...snap.portfolios.map((p) => p.address)];
  const raws: (Buffer | null)[] = [];
  for (let i = 0; i < keys.length; i += 90) raws.push(...(await conn.getMultipleAccountsInfo(keys.slice(i, i + 90), "confirmed")).map((a) => (a ? Buffer.from(a.data) : null)));
  const markets: World["markets"] = new Map(), mk = new Map<string, MktState>(), nM = snap.markets.length;
  snap.markets.forEach((x, i) => { const b = raws[i]!; markets.set(x.address.toBase58(), { key: x.address, m: parseMarket(b), sym: symOf.get(x.address.toBase58()) ?? short(x.address) }); mk.set(x.address.toBase58(), marketState(x.address, b)); });
  const pfls: PRow[] = [];
  snap.portfolios.forEach((x, i) => {
    const b = raws[nM + i]; if (!b) return;
    const p = parsePortfolio(b), ps = portfolioState(x.address, b), k = x.address.toBase58();
    const pend = ps.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n).reduce((a, l) => { const m = mk.get(l.market); return m ? a + unsettledPnl(m, l) : a; }, 0n);
    pfls.push({ key: x.address, p, name: OURS.get(k) ?? (LIQ.has(k) ? "liquidator" : "third party"), ours: OURS.has(k), pend });
  });
  foreignPfls = new Set(pfls.filter((r) => !r.ours).map((r) => r.key.toBase58()));
  return { slot, markets, mk, pfls };
}
const row = (w: World, k: PublicKey) => { const r = w.pfls.find((x) => x.key.equals(k)); if (!r) throw new Error(`portfolio ${k.toBase58()} not found on the Dex`); return r; };
const equityOf = (r: PRow) => r.p.capital + r.p.totalLockedMm + r.p.legs.reduce((a, l) => a + l.posPnl, 0n) + r.pend;
const legsStr = (w: World, p: Portfolio) => openLegs(p).map((l) => `${l.side === SIDE.LONG ? "LONG" : "SHORT"} ${l.rawBasis} ${w.markets.get(l.market.toBase58())?.sym ?? l.marketId}`).join(" + ") || "flat";
const legQty = (p: Portfolio, market: PublicKey, side: number) => p.legs.find((l) => l.market.equals(market) && l.side === side && l.rawBasis > 0n)?.rawBasis ?? 0n;
const conserve = async (what: string) => { const c = await conservation(conn, P, DEX); ck.ok(c.ok, `conservation after ${what}: V == SPL == C + I + R + F + B ${c.line}`); return c; };
const stopAfter = (n: number) => { if (EXEC && UNTIL === n) { say(`\nR8-MIGRATE ${MODE.toUpperCase()}: stopped after step ${n} (--until=${n}): ${ck.pass} ok, ${ck.fails.length} failed (state ${STATE_PATH})`); process.exit(ck.fails.length ? 1 : 0); } };

/** Who else is on the Dex. `blockers` = what stops the close-out and the upgrade: a third party's collateral or leg, a
 *  leg on the liquidator's takeover portfolio (the LP would face it), a portfolio we sign for that is not the funder's. */
function others(w: World) {
  const blockers: string[] = [], third = w.pfls.filter((r) => !r.ours && r.name !== "liquidator"), liq = w.pfls.filter((r) => r.name === "liquidator");
  for (const [k, n] of OURS) { const r = w.pfls.find((x) => x.key.toBase58() === k); if (!r) { if (!n.startsWith("new ")) blockers.push(`${n} ${k} is not on the Dex`); } else if (r.p.owner.toBase58() !== (VAULT_LP.get(k) ?? O.toBase58())) blockers.push(`${n} ${k} is owned by ${r.p.owner.toBase58()}, not by the funder`); }
  for (const r of third) { const eq = r.p.capital + r.p.totalLockedMm; if (eq > 0n || openLegs(r.p).length) blockers.push(`THIRD PARTY ${r.key.toBase58()} (owner ${r.p.owner.toBase58()}) holds $${U(eq)} of collateral, [${legsStr(w, r.p)}]`); }
  for (const r of liq) if (openLegs(r.p).length) blockers.push(`the liquidator's takeover portfolio ${r.key.toBase58()} holds [${legsStr(w, r.p)}] (it unloads to the AMM by itself: wait for it, or close it with the liquidator key)`);
  return { blockers, third, liq };
}
/** THIRD-PARTY GATE (before every step that moves something): REFUSES when somebody else holds anything */
async function gate(step: string, strict = true): Promise<World> {
  const w = await world(), o = others(w);
  ck.ok(o.blockers.length === 0 || !strict, `gate before ${step}: the ${OURS.size} portfolios we sign for are the funder's; ${w.pfls.filter((r) => !r.ours).length} other portfolio(s) on the Dex are never named${o.blockers.length ? ` — ${strict ? "REFUSING" : "NOTE"}: ${o.blockers.join("; ")}` : "; no third party holds collateral or a leg"}`);
  if (o.blockers.length && strict) throw new Error(`gate before ${step} failed — STOP: nothing was sent in this step. ${o.blockers.join("; ")}`);
  return w;
}

// ------------------------------------------------------------------ every account the insurance module owns (any size)
interface ModPool { key: PublicKey; size: number; lamports: number; cooldown: bigint; delay: bigint; totalShares: bigint; market: PublicKey; dex: PublicKey }
interface ModReceipt { key: PublicKey; size: number; lamports: number; shares: bigint; pool: PublicKey; owner: PublicKey; pending: bigint; unlock: bigint; ours: boolean }
/** offsets common to the 152 / 160 B pools and the 88 / 104 B receipts (InsPoolOff / InsRecOff); the tail fields exist
 *  only in the larger ones */
async function moduleAccounts() {
  const all = await conn.getProgramAccounts(INSM, { commitment: "confirmed" });
  const pools: ModPool[] = [], receipts: ModReceipt[] = [], unknown: string[] = [];
  const pk = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
  for (const { pubkey, account } of all) {
    const b = Buffer.from(account.data), magic = b.length >= 4 ? b.readUInt32LE(0) : 0;
    if (magic === MAGIC_INS_POOL && (b.length === OLD_INS.poolSize || b.length === INS_POOL_SIZE))
      pools.push({ key: pubkey, size: b.length, lamports: account.lamports, cooldown: b.readBigUInt64LE(8), totalShares: b.readBigUInt64LE(16), dex: pk(b, 56), market: pk(b, 88), delay: b.length >= INS_POOL_SIZE ? b.readBigUInt64LE(152) : 0n });
    else if (magic === MAGIC_INS_RECEIPT && (b.length === OLD_INS.receiptSize || b.length === MODULE_INS_RECEIPT_SIZE))
      receipts.push({ key: pubkey, size: b.length, lamports: account.lamports, shares: b.readBigUInt64LE(8), pool: pk(b, 16), owner: pk(b, 48), ours: pk(b, 48).equals(O), pending: b.length >= MODULE_INS_RECEIPT_SIZE ? b.readBigUInt64LE(88) : 0n, unlock: b.length >= MODULE_INS_RECEIPT_SIZE ? b.readBigUInt64LE(96) : 0n });
    else if (magic !== 0 || !b.every((x) => x === 0)) unknown.push(`${pubkey.toBase58()} (${b.length} B, magic 0x${magic.toString(16)})`);
    // an all-zero account of the module = a receipt account that was created and never deposited into: nobody's money
  }
  return { pools, receipts, unknown, zeroed: all.length - pools.length - receipts.length - unknown.length };
}
type Mod = Awaited<ReturnType<typeof moduleAccounts>>;
/** what the in-place upgrade would freeze: any receipt of the OLD size (ours must be closed first; a third party's is a STOP) */
const upgradeBlockers = (mod: Mod): string[] => [
  ...mod.receipts.filter((r) => !r.ours && r.size === OLD_INS.receiptSize).map((r) => `THIRD-PARTY receipt ${r.key.toBase58()} (owner ${r.owner.toBase58()}, ${r.shares} shares, pool ${short(r.pool)}): the upgrade would freeze it`),
  ...mod.receipts.filter((r) => r.ours && r.size === OLD_INS.receiptSize).map((r) => `our receipt ${r.key.toBase58()} (${r.shares} shares, pool ${short(r.pool)}) is not closed yet`),
  ...mod.unknown.map((u) => `an account of the module this script does not understand: ${u}`),
];

// ------------------------------------------------------------------ oracle freshness, closing fills
function crankerOf(mani: any, s: string, tag: string) {
  const e = mani.pythOracle?.markets?.[s];
  if (!e) return null;
  return pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(mani.markets[s].adapterCfg), percolator: P, market: new PublicKey(mani.markets[s].market), feedId: e.feedId, symbol: mani.markets[s].spotSymbol ?? s, shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: tag, log: () => undefined });
}
/** a Pyth push of our own only when nobody else keeps the market fresh (the keepers normally do) */
async function freshen(mani: any, s: string, force = false) {
  const m = parseMarket((await acct(conn, new PublicKey(mani.markets[s].market)))!), age = BigInt(await conn.getSlot("confirmed")) - m.lastOracleSlot;
  if (!force && age <= 150n) return;
  const c = crankerOf(mani, s, "r8m"); if (!c) { say(`    ${s}: oracle age ${age} slots and no Pyth entry in the manifest — not cranking`); return; }
  await assertCluster(conn, CLUSTER);
  const r = await c.crank(); say(`    ${s}: own Pyth crank (oracle age was ${age} slots): mark $${U(r.market.markPrice)}`);
}
/** closing instructions for `qty` of a taker's leg against the old LP: bilateral (Trade mode 1, both portfolios the
 *  funder's, at the mark: no spread) or a reduce-only OracleAmm fill (mode 1) */
async function closeIxs(route: "bilateral" | "amm", taker: PublicKey, market: PublicKey, takerIsLong: boolean, qty: bigint) {
  if (route === "bilateral")
    return (await withLegRefresh(conn, [trade(P, { dex: DEX, market, longPortfolio: takerIsLong ? taker : OLD_LP, longOwner: O, shortPortfolio: takerIsLong ? OLD_LP : taker, shortOwner: O, mode: TRADE_MODE.CLOSE, qty })], { percolator: P })).instructions;
  const m = parseMarket((await acct(conn, market))!);
  return oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: taker, taker: O, lpPortfolio: OLD_LP, matcherProgram: AMM, matcherCtx: OLD_CTX, leg: { market, mode: TRADE_MODE.CLOSE, takerIsLong, maxQty: qty, limitPrice: takerIsLong ? 1n : m.markPrice * 2n } });
}
/** our open legs on the old markets, taker by taker */
function oldLegs(w: World) {
  return OLD_TAKERS.flatMap((k) => { const r = row(w, k); return openLegs(r.p).filter((l) => symOf.get(l.market.toBase58())?.startsWith("old ")).map((l) => ({ r, market: l.market, sym: symOf.get(l.market.toBase58())!.slice(4), takerIsLong: l.side === SIDE.LONG, qty: l.rawBasis })); });
}

// ------------------------------------------------------------------ the in-place upgrade (step 3)
const BUFFER_KEY_FILE = `${KEY_DIR}/r8-insurance-upgrade-buffer.json`;
const elfPath = `${BUILD}/insurance_module.so`;
const programData = PublicKey.findProgramAddressSync([INSM.toBuffer()], LOADER)[0];
async function moduleCode(): Promise<"old" | "new" | "unknown"> {
  const hn = await programCodeHash(conn, INSM, NEW_INS.len); if (hn && hn.sha256 === NEW_INS.sha256 && hn.restZero) return "new";
  const ho = await programCodeHash(conn, INSM, OLD_INS.len); return ho && ho.sha256 === OLD_INS.sha256 && ho.restZero ? "old" : "unknown";
}
/** the buffer account as it is: complete (the pinned ELF, zero padding) and owned by the funder as buffer authority? */
async function bufferState(buffer: PublicKey) {
  const a = await conn.getAccountInfo(buffer, "confirmed");
  if (!a) return { exists: false, ok: false, why: "no buffer account" };
  const d = Buffer.from(a.data), code = d.subarray(37);
  const ok = a.owner.equals(LOADER) && d.readUInt32LE(0) === 1 && d[4] === 1 && new PublicKey(d.subarray(5, 37)).equals(O) && code.length >= NEW_INS.len
    && crypto.createHash("sha256").update(code.subarray(0, NEW_INS.len)).digest("hex") === NEW_INS.sha256 && code.subarray(NEW_INS.len).every((x) => x === 0);
  return { exists: true, ok, why: ok ? "" : "the buffer is not the complete pinned ELF with the funder as its authority", lamports: a.lamports };
}

// ------------------------------------------------------------------ the smoke (step 6; in the DRY: simulated on the live markets)
interface SmokeBed { mani: any; syms: readonly string[]; ctx: PublicKey; lp: PublicKey; cross: PublicKey; taker: PublicKey; takerName: string }
const mKof = (mani: any, s: string) => new PublicKey(mani.markets[s].market);
async function slotMs(): Promise<number> {
  const ps = await conn.getRecentPerformanceSamples(30).catch(() => []);
  const slots = ps.reduce((a, x) => a + x.numSlots, 0), secs = ps.reduce((a, x) => a + x.samplePeriodSecs, 0);
  return slots > 0 ? (secs * 1000) / slots : 400;
}
/** the end of the queue test: Withdraw of the queued shares once their unlock slot has passed, then CloseReceipt */
async function finishQueue(mani: any, syms: readonly string[], waitS: number): Promise<boolean> {
  let all = true;
  for (const s of syms) {
    const q = st.smoke[`${s}.ins.queue`]; if (!q) { all = false; ck.ok(false, `smoke ${s} insurance queue: no request recorded (step 6 has not reached it)`); continue; }
    if (st.smoke[`${s}.ins`]) { ck.ok(true, `smoke ${s} insurance queue: $1 in, queued, out after the hold and the receipt closed (${st.smoke[`${s}.ins`].sigDeposit} / ${q.sigRequest} / ${st.smoke[`${s}.ins`].sigWithdraw})`); continue; }
    const mk = mKof(mani, s), rcKey = new PublicKey(q.receipt), unlock = BigInt(q.unlockSlot), base = { market: mk, owner: O, percolatorProgram: P, poolCooldownSlots: BigInt(mani.markets[s].insCooldownSlots ?? "0"), poolWithdrawDelaySlots: BigInt(mani.markets[s].insWithdrawDelaySlots ?? "0") };
    const t0 = Date.now(); let slot = BigInt(await conn.getSlot("confirmed"));
    if (slot < unlock) say(`    ${s}: the request unlocks at slot ${unlock}, now ${slot}: ${unlock - slot} slots = ~${Math.round((Number(unlock - slot) * (await slotMs())) / 1000)} s; waiting up to ${waitS} s`);
    while (slot < unlock && (Date.now() - t0) / 1000 < waitS) { await sleep(Math.min(15_000, Math.max(1_000, Number(unlock - slot) * 300))); slot = BigInt(await conn.getSlot("confirmed")); }
    if (slot < unlock) { all = false; ck.note(`smoke ${s} insurance queue: receipt ${q.receipt} is still locked (${unlock - slot} slots to go): its $1 stays queued — run this script again with --finish-smoke after slot ${unlock}`); continue; }
    const rb = await acct(conn, rcKey), rc = rb ? parseModuleInsReceipt(rb) : null, before = await tokenBal(fTok);
    const sigW = rc && rc.shares > 0n ? await send(`smoke.${s}.ins-withdraw`, [insWithdraw(INSM, VA, { ...base, receipt: rcKey, destToken: fTok, burnShares: rc.shares })]) : st.signatures[`smoke.${s}.ins-withdraw`] ?? null;
    const got = (await tokenBal(fTok)) - before;
    const sigC = rb ? await send(`smoke.${s}.ins-close-receipt`, [insCloseReceipt(INSM, { receipt: rcKey, owner: O })]) : st.signatures[`smoke.${s}.ins-close-receipt`] ?? null;
    st.smoke[`${s}.ins`] = j({ at: new Date().toISOString(), receipt: q.receipt, sigDeposit: q.sigDeposit, sigRequest: q.sigRequest, sigWithdraw: sigW, sigClose: sigC, shares: q.shares, unlockSlot: q.unlockSlot, withdrawnAtSlot: slot, back: got }); saveState();
    await conserve(`the smoke's ${s} queued insurance withdrawal`);
    ck.ok((rc === null || rc.shares === 0n || (got >= 999_990n && got <= 1_000_000n)) && (await acct(conn, rcKey)) === null, `smoke ${s} insurance queue: after the hold (unlock slot ${unlock}, now ${slot}) Withdraw of the ${q.shares} queued shares paid $${U(got)} (${sigW}); CloseReceipt (${sigC}) returned the receipt's rent`);
  }
  return all;
}
/** RefreshLeg of every open leg of the vault's counterparties (losers first: their payment is what backs the vault's
 *  gain), then of the vault's own legs — what DepositVault / WithdrawVault need in the same transaction */
async function vaultRefresh(mani: any) {
  const vi = mani.ammVault.vault, pf = new PublicKey(vi.portfolio), ixs: TransactionInstruction[] = [];
  const legsOf = async (k: PublicKey) => { const b = await acct(conn, k); return b ? openLegs(parsePortfolio(b)).map((l) => l.market) : []; };
  for (const k of [mani.prizes?.userCross, mani.canary?.portfolio].filter((x) => typeof x === "string")) for (const m of await legsOf(new PublicKey(k))) ixs.push(refreshLeg(P, { dex: DEX, market: m, portfolio: new PublicKey(k) }));
  const markets = await legsOf(pf);
  for (const m of markets) ixs.push(refreshLeg(P, { dex: DEX, market: m, portfolio: pf }));
  return { ixs, markets, base: { vault: new PublicKey(vi.state), owner: O, vaultPortfolio: pf, percolatorProgram: P, openLegMarkets: markets }, program: new PublicKey(vi.program) };
}
/** the end of the vault test: WithdrawVault of the $1 receipt's shares once its lockup has passed (a full burn closes it) */
async function finishVault(mani: any, waitS: number): Promise<boolean> {
  const q = st.smoke["vault.queue"]; if (!mani.ammVault?.vault) return true;
  if (!q) { ck.ok(false, "smoke vault: no deposit recorded (step 6 has not reached it)"); return false; }
  if (st.smoke.vault) { ck.ok(true, `smoke vault: $1 in, locked, out after the lockup and the receipt closed (${q.sigDeposit} / ${st.smoke.vault.sigWithdraw})`); return true; }
  const unlock = BigInt(q.unlockSlot), rcKey = new PublicKey(q.receipt), t0 = Date.now(); let slot = BigInt(await conn.getSlot("confirmed"));
  if (slot < unlock) say(`    vault: the $1 receipt unlocks at slot ${unlock}, now ${slot}: ~${Math.round((Number(unlock - slot) * (await slotMs())) / 1000)} s; waiting up to ${waitS} s`);
  while (slot < unlock && (Date.now() - t0) / 1000 < waitS) { await sleep(Math.min(15_000, Math.max(1_000, Number(unlock - slot) * 300))); slot = BigInt(await conn.getSlot("confirmed")); }
  if (slot < unlock) { ck.note(`smoke vault: receipt ${q.receipt} is still locked (${unlock - slot} slots to go): its $1 stays in the vault — run this script again with --finish-smoke after slot ${unlock}`); return false; }
  const rb = await acct(conn, rcKey), before = await tokenBal(fTok); let sigW: string | null = st.signatures["smoke.vault.withdraw"] ?? null;
  if (rb) { const rc = parsePvReceipt(rb), vr = await vaultRefresh(mani); sigW = await send("smoke.vault.withdraw", [...vr.ixs, pvWithdraw(vr.program, VA, { ...vr.base, receipt: rcKey, destToken: fTok, burnShares: rc.shares })], [], 900_000); }
  const got = (await tokenBal(fTok)) - before;
  st.smoke.vault = j({ at: new Date().toISOString(), receipt: q.receipt, sigDeposit: q.sigDeposit, sigWithdraw: sigW, shares: q.shares, unlockSlot: q.unlockSlot, withdrawnAtSlot: slot, back: got }); saveState();
  await conserve("the smoke's vault withdrawal");
  ck.ok((!rb || (got >= 990_000n && got <= 1_010_000n)) && (await acct(conn, rcKey)) === null, `smoke vault: after the lockup (unlock slot ${unlock}, now ${slot}) WithdrawVault of all ${q.shares} shares paid $${U(got)} (${sigW}); the full burn closed the receipt and returned its rent`);
  return true;
}
async function smoke(bed: SmokeBed, real: boolean): Promise<void> {
  const mK = (s: string) => mKof(bed.mani, s);
  const ctx = parseOracleAmmCtx((await acct(conn, bed.ctx))!);
  const fill = async (s: string, takerIsLong: boolean, qty: bigint, taker = bed.taker) => {
    const m = parseMarket((await acct(conn, mK(s)))!), limitPrice = takerIsLong ? m.markPrice + (m.markPrice * 50n) / 10_000n : m.markPrice - (m.markPrice * 50n) / 10_000n;
    return oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: taker, taker: O, lpPortfolio: bed.lp, matcherProgram: AMM, matcherCtx: bed.ctx, leg: { market: mK(s), mode: TRADE_MODE.NETTED, takerIsLong, maxQty: qty, limitPrice } });
  };
  const done = (k: string) => real && !!st.smoke[k];
  const mark = (k: string, v: any) => { if (real) { st.smoke[k] = j({ at: new Date().toISOString(), ...v }); saveState(); } };
  const TAKER_USD = SMOKE_USD - 3_500_000n;   // $3.50 stays in the wallet for the three $1 round trips (two insurance pools, the vault)

  // (a) the taker's collateral: from the smoke reserve in the wallet
  if (real && !done("funded")) {
    const p = parsePortfolio((await acct(conn, bed.taker))!);
    if (openLegs(p).length) throw new Error(`the smoke taker ${bed.takerName} holds a position: not a state the smoke expects`);
    const sig = p.capital >= TAKER_USD ? null : await send("smoke.fund-taker", [depositCollateral(P, VA, { portfolio: bed.taker, depositor: O, sourceToken: fTok, amount: TAKER_USD - p.capital })]);
    mark("funded", { sig, taker: bed.taker.toBase58(), usd: U(TAKER_USD) });
  }
  // (b) an OracleAmm fill opened and closed on each market, on top of the cross inventory
  for (const [i, s] of bed.syms.entries()) {
    const m = parseMarket((await acct(conn, mK(s)))!), slot = ctx.slots.find((x) => x.marketId === m.marketId)!, takerIsLong = i === 0;
    const qty = (20_000_000n * 1_000_000n) / m.markPrice;                                    // ~$20 of notional
    const lp0 = parsePortfolio((await acct(conn, bed.lp))!), inv0 = legQty(lp0, mK(s), takerIsLong ? SIDE.SHORT : SIDE.LONG);
    if (!real) {
      const r = await simulate(conn, O, await fill(s, takerIsLong, qty, bed.cross));
      ck.ok(r.ok, `smoke(sim) ${s}: an OracleAmm fill of ${qty} units (~$20, ${takerIsLong ? "buy" : "sell"}, mode 4) against ctx ${short(bed.ctx)} simulates ${r.name} (${r.cu} CU) [taker: ${short(bed.cross)}; LP inventory ${inv0} of maxInvQty ${slot.maxInvQty}]`);
      continue;
    }
    if (!done(`${s}.open`)) { await freshen(bed.mani, s); const sig = await send(`smoke.${s}.amm-open`, await fill(s, takerIsLong, qty), [], 900_000); mark(`${s}.open`, { sig, qty }); await conserve(`the smoke's ${s} AMM open`); }
    const held = legQty(parsePortfolio((await acct(conn, bed.taker))!), mK(s), takerIsLong ? SIDE.LONG : SIDE.SHORT), inv1 = legQty(parsePortfolio((await acct(conn, bed.lp))!), mK(s), takerIsLong ? SIDE.SHORT : SIDE.LONG);
    if (!done(`${s}.close`)) {
      ck.ok(held > 0n, `smoke ${s}: ${bed.takerName} ${takerIsLong ? "bought" : "sold"} ${held} units from the new OracleAmm (${st.smoke[`${s}.open`]?.sig}); the LP's inventory is ${inv1} of maxInvQty ${slot.maxInvQty} (the cross position + the canary + this fill)`);
      if (held > 0n) { await freshen(bed.mani, s); const sig = await send(`smoke.${s}.amm-close`, await fill(s, !takerIsLong, held), [], 900_000); mark(`${s}.close`, { sig, qty: held }); await conserve(`the smoke's ${s} AMM close`); }
    }
    const p1 = parsePortfolio((await acct(conn, bed.taker))!);
    ck.ok(legQty(p1, mK(s), SIDE.LONG) === 0n && legQty(p1, mK(s), SIDE.SHORT) === 0n, `smoke ${s}: closed again (${st.smoke[`${s}.close`]?.sig}): ${bed.takerName} is flat on ${s}`);
  }
  // (c) RefreshLeg of both cross legs in one transaction (permissionless)
  { const cp = parsePortfolio((await acct(conn, bed.cross))!), ixs = openLegs(cp).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: bed.cross }));
    if (done("cross.refresh")) ck.ok(true, `smoke: cross legs refreshed in one transaction (${st.smoke["cross.refresh"].sig})`);
    else if (!ixs.length) ck.ok(false, `smoke: ${short(bed.cross)} holds no leg to refresh`);
    else if (!real) { const r = await simulate(conn, O, ixs); ck.ok(r.ok, `smoke(sim): RefreshLeg x ${ixs.length} of ${short(bed.cross)} in one transaction simulates ${r.name} (${r.cu} CU)`); }
    else {
      const sig = await send("smoke.cross-refresh", ixs); const after = parsePortfolio((await acct(conn, bed.cross))!), slotNow = BigInt(await conn.getSlot("confirmed"));
      mark("cross.refresh", { sig }); await conserve("the smoke's cross refresh");
      ck.ok(openLegs(after).every((l) => slotNow - l.lastRefreshSlot < 150n), `smoke: both cross legs refreshed in ONE transaction (${sig}): [${openLegs(after).map((l) => `${l.sideName} ${l.rawBasis} refreshed at slot ${l.lastRefreshSlot}`).join(", ")}], capital $${U(after.capital)} + locked $${U(after.totalLockedMm)}`);
    } }
  // (d) op 25 as the funder (OK) and as another key (102)
  for (const s of bed.syms) {
    const mk = mK(s), m = parseMarket((await acct(conn, mk))!);
    const mine = await simulate(conn, O, [withdrawBuffer(P, VA, { market: mk, bufferAuth: O, destToken: fTok, amount: 1_000_000n })]);
    const stranger = LIQ_OWNER ? new PublicKey(LIQ_OWNER) : Keypair.generate().publicKey, theirs = await simulate(conn, O, [withdrawBuffer(P, VA, { market: mk, bufferAuth: stranger, destToken: fTok, amount: 1_000_000n })]);
    ck.ok(m.bufferAuth?.equals(O) === true && mine.ok && theirs.code === 102, `smoke${real ? "" : "(sim)"} ${s} buffer $${U(m.buffer)}: op 25 WithdrawBuffer of $1 signed by the funder simulates ${mine.name}, by ${short(stranger)} ${theirs.name} (simulated only: nothing was withdrawn; core op 25 has NO delay — the hold is on insurance LP withdrawals only)`);
  }
  if (!real) { ck.note("smoke(sim): the insurance checks (104 B receipt, minShares 510, the queue 511 / 513 / 514, the hold) need the NEW module: they run in step 6 after the upgrade and were proven on the devnet rehearsal (lean-devnet/r8/README.md) — not simulated against the old code"); return; }
  // (e) insurance on the new module: $1 on a fresh signed 104 B receipt with minShares, then the whole queue
  for (const s of bed.syms) {
    const mk = mK(s), m = parseMarket((await acct(conn, mk))!), pool = m.insuranceAuth!, pl = parseInsPool((await acct(conn, pool))!);
    const base = { market: mk, owner: O, percolatorProgram: P, poolCooldownSlots: pl.cooldownSlots, poolWithdrawDelaySlots: pl.withdrawDelaySlots };
    if (!done(`${s}.ins.queue`) && !done(`${s}.ins`)) {
      const rent = await conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE), AMT = 1_000_000n;
      const mkAcc = (k: PublicKey) => SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k, lamports: rent, space: MODULE_INS_RECEIPT_SIZE, programId: INSM });
      const mint = insDepositMint(pl.totalShares, m, AMT); if (!mint.ok) throw new Error(`${s}: a $1 deposit would fail ${mint.code} (${mint.why})`);
      let rcKey: PublicKey, sigD: string;
      if (st.smoke[`${s}.ins.receipt`]) { rcKey = new PublicKey(st.smoke[`${s}.ins.receipt`].receipt); sigD = st.smoke[`${s}.ins.receipt`].sigDeposit; }
      else {
        // a fresh receipt that is NOT a signer of the transaction: created with a seed (its address signs nothing)
        const seed = `r8s${Date.now().toString(36)}${s}`.slice(0, 32), seeded = await PublicKey.createWithSeed(O, seed, INSM);
        const unsignedR = await simulate(conn, O, [SystemProgram.createAccountWithSeed({ fromPubkey: O, basePubkey: O, seed, newAccountPubkey: seeded, lamports: rent, space: MODULE_INS_RECEIPT_SIZE, programId: INSM }), insDeposit(INSM, VA, { ...base, receipt: seeded, sourceToken: fTok, amount: AMT })]);
        ck.ok(!unsignedR.ok && /MissingRequiredSignature|signer/i.test(unsignedR.name + unsignedR.logs.join(" ")), `smoke ${s} insurance: a $1 Deposit into a FRESH receipt that does not sign simulates ${unsignedR.name.slice(0, 80)}`);
        const rk = Keypair.generate(); rcKey = rk.publicKey;
        const small = await simulate(conn, O, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rcKey, lamports: await conn.getMinimumBalanceForRentExemption(OLD_INS.receiptSize), space: OLD_INS.receiptSize, programId: INSM }), insDeposit(INSM, VA, { ...base, receipt: rcKey, sourceToken: fTok, amount: AMT, receiptSigner: true })]);
        ck.ok(!small.ok && /InvalidAccountData|invalid account data/i.test(small.name + small.logs.join(" ")), `smoke ${s} insurance: the same Deposit with an OLD-size (${OLD_INS.receiptSize} B) receipt simulates ${small.name.slice(0, 60)} (the new module takes ${MODULE_INS_RECEIPT_SIZE} B receipts only)`);
        const tooMany = await simulate(conn, O, [mkAcc(rcKey), insDeposit(INSM, VA, { ...base, receipt: rcKey, sourceToken: fTok, amount: AMT, minShares: mint.minted + 1n, receiptSigner: true })]);
        ck.ok(tooMany.code === 510, `smoke ${s} insurance: Deposit $1 with minShares ${mint.minted + 1n} (one more than the ${mint.minted} it mints) simulates ${tooMany.name}`);
        sigD = await send(`smoke.${s}.ins-deposit`, [mkAcc(rcKey), insDeposit(INSM, VA, { ...base, receipt: rcKey, sourceToken: fTok, amount: AMT, minShares: mint.minted, receiptSigner: true })], [rk]);
        mark(`${s}.ins.receipt`, { receipt: rcKey.toBase58(), sigDeposit: sigD, minShares: mint.minted }); await conserve(`the smoke's ${s} insurance deposit`);
      }
      const ra = await conn.getAccountInfo(rcKey, "confirmed"), rc = parseModuleInsReceipt(Buffer.from(ra!.data));
      ck.ok(ra!.data.length === MODULE_INS_RECEIPT_SIZE && rc.owner.equals(O) && rc.pool.equals(pool) && rc.shares >= mint.minted && rc.pendingWithdrawShares === 0n, `smoke ${s} insurance: $1 into pool ${short(pool)} (${INS_POOL_SIZE} B, withdraw delay ${pl.withdrawDelaySlots} slots) on the fresh SIGNED ${MODULE_INS_RECEIPT_SIZE} B receipt ${rcKey.toBase58()} with minShares ${mint.minted} (${sigD}) = ${rc.shares} shares, nothing queued`);
      const wd = (burn: bigint) => [insWithdraw(INSM, VA, { ...base, receipt: rcKey, destToken: fTok, burnShares: burn })];
      if (pl.withdrawDelaySlots > 0n) {
        const noReq = await simulate(conn, O, wd(rc.shares));
        ck.ok(noReq.code === 511 && insQueuedWithdrawProblem(pl, rc, rc.shares, 0)?.code === 511, `smoke ${s} insurance queue: Withdraw without a request simulates ${noReq.name}`);
      }
      const sigR = await send(`smoke.${s}.ins-request-withdraw`, [insRequestWithdraw(INSM, { ...base, receipt: rcKey, shares: rc.shares })]);
      const rc2 = parseModuleInsReceipt((await acct(conn, rcKey))!), slotNow = BigInt(await conn.getSlot("confirmed")), ms = await slotMs();
      mark(`${s}.ins.queue`, { receipt: rcKey.toBase58(), sigDeposit: sigD, sigRequest: sigR, shares: rc.shares, unlockSlot: rc2.withdrawUnlockSlot, requestedNearSlot: slotNow, slotMs: Math.round(ms) });
      ck.ok(rc2.pendingWithdrawShares === rc.shares && rc2.shares === rc.shares && rc2.withdrawUnlockSlot > slotNow - 50n + pl.withdrawDelaySlots - 50n, `smoke ${s} insurance queue: RequestWithdraw of all ${rc.shares} shares (${sigR}): pending ${rc2.pendingWithdrawShares}, shares not burned, unlock slot ${rc2.withdrawUnlockSlot} = the request's slot + ${pl.withdrawDelaySlots} (now ${slotNow}; ~${Math.round((Number(pl.withdrawDelaySlots) * ms) / 1000)} s at the observed ${ms.toFixed(0)} ms / slot)`);
      if (pl.withdrawDelaySlots > 0n) {
        const early = await simulate(conn, O, wd(rc.shares)), again = await simulate(conn, O, [insRequestWithdraw(INSM, { ...base, receipt: rcKey, shares: 1n })]);
        ck.ok(early.code === 513 && again.code === 514, `smoke ${s} insurance queue: Withdraw before the unlock slot simulates ${early.name}; a second RequestWithdraw simulates ${again.name}`);
      }
    }
  }
  // (e2) the LP vault: $1 on a fresh receipt of ours; inside the lockup WithdrawVault is refused (501)
  if (bed.mani.ammVault?.vault && !done("vault.queue") && !done("vault")) {
    const vi = bed.mani.ammVault.vault, rk = Keypair.generate(), vr = await vaultRefresh(bed.mani), rent = await conn.getMinimumBalanceForRentExemption(PV_RECEIPT_SIZE);
    const sigD = await send("smoke.vault.deposit", [...vr.ixs, SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rk.publicKey, lamports: rent, space: PV_RECEIPT_SIZE, programId: vr.program }),
      pvDeposit(vr.program, VA, { ...vr.base, receipt: rk.publicKey, sourceToken: fTok, amount: 1_000_000n, receiptSigner: true })], [rk], 900_000);
    const rc = parsePvReceipt((await acct(conn, rk.publicKey))!), v = parsePvVault((await acct(conn, vr.base.vault))!), slotNow = BigInt(await conn.getSlot("confirmed")), ms = await slotMs();
    mark("vault.queue", { receipt: rk.publicKey.toBase58(), sigDeposit: sigD, shares: rc.shares, unlockSlot: rc.lastDepositSlot + v.lockupSlots, slotMs: Math.round(ms) }); await conserve("the smoke's vault deposit");
    const vr2 = await vaultRefresh(bed.mani), early = await simulate(conn, O, [...vr2.ixs, pvWithdraw(vr2.program, VA, { ...vr2.base, receipt: rk.publicKey, destToken: fTok, burnShares: rc.shares })]);
    const locked = pvWithdrawProblem(v, rc, rc.shares, slotNow)?.code === 501;
    ck.ok(rc.owner.equals(O) && rc.shares > 0n && (v.lockupSlots === 0n || (early.code === 501 && locked)), `smoke vault: $1 into the PercolatorVault ${vi.state} on the fresh ${PV_RECEIPT_SIZE} B receipt ${rk.publicKey.toBase58()} of the funder (${sigD}, ${vr.ixs.length} RefreshLeg first) = ${rc.shares} of ${v.totalShares} shares; WithdrawVault inside the lockup simulates ${early.name} (lockup ${v.lockupSlots} slots after the last deposit = ~${Math.round((Number(v.lockupSlots) * ms) / 1000)} s; unlock slot ${rc.lastDepositSlot + v.lockupSlots})`);
  }
  // the old pools are shut for good: a Deposit into a 152 B pool is refused by the new module
  for (const s of OLD_SYMS.slice(0, 1)) {
    const probe = Keypair.generate(), rent = await conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE), opool = parseMarket((await acct(conn, oldKey(s)))!).insuranceAuth!;
    const r = await simulate(conn, O, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: probe.publicKey, lamports: rent, space: MODULE_INS_RECEIPT_SIZE, programId: INSM }), insDeposit(INSM, VA, { market: oldKey(s), owner: O, percolatorProgram: P, poolCooldownSlots: BigInt(old.markets[s].insCooldownSlots ?? "0"), receipt: probe.publicKey, sourceToken: fTok, amount: 1_000_000n, receiptSigner: true })]);
    ck.ok(!r.ok && /InvalidAccountData|invalid account data/i.test(r.name + r.logs.join(" ")), `smoke: a signed $1 Deposit into the OLD ${OLD_INS.poolSize} B pool ${short(opool)} of the round-7 ${s} market simulates ${r.name.slice(0, 60)}: the old pools take nothing any more (nothing of ours is in them)`);
  }
  // (f) both keepers and the liquidator seen on the new manifest; (g) funding moving
  const ident = crypto.createHash("sha256").update([P.toBase58(), DEX.toBase58(), ...bed.syms.map((s) => bed.mani.markets[s].market).sort()].join("|")).digest("hex").slice(0, 16);
  const healthPath = process.env.R8_LIQ_HEALTH ?? path.join(os.tmpdir(), `lean-liquidator-${ident}.health.json`);
  const feePayerOf = async (market: PublicKey, n = 6): Promise<string[]> => {
    const out: string[] = [];
    for (const sg of await conn.getSignaturesForAddress(market, { limit: n }, "confirmed").catch(() => [])) { const tx = await conn.getTransaction(sg.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null); const k = tx?.transaction.message.getAccountKeys().get(0)?.toBase58(); if (k) out.push(k); }
    return out;
  };
  const first = new Map<string, { slot: bigint; fund: bigint | null }>(), seen = new Map<string, string>(); let liqSeen = "";
  const t0 = Date.now();
  for (let i = 0; ; i++) {
    for (const s of bed.syms) {
      const m = parseMarket((await acct(conn, mK(s)))!), fund = bed.mani.markets[s].initPrice ? oracleFundingNetE6(m, BigInt(bed.mani.markets[s].initPrice)) : null;
      if (!first.has(s)) first.set(s, { slot: m.lastOracleSlot, fund });
      if (!seen.has(s) && m.lastOracleSlot > first.get(s)!.slot) { const othersK = (await feePayerOf(mK(s))).filter((k) => k !== O.toBase58()); if (othersK.length) seen.set(s, `oracle moved from slot ${first.get(s)!.slot} to ${m.lastOracleSlot}; fee payer ${othersK[0]} (not the funder: the keeper)`); }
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
    ck.ok(f1 !== null && (f1 !== 0n || f1 !== f0), `smoke ${s} funding: cap ${m.maxFund8hBps} bps / 8 h; net funding since birth ${f1 === null ? "n/a" : `${f1} micro-USD per unit (${f1 > 0n ? "longs received" : f1 < 0n ? "shorts received" : "none yet"})`}${f0 !== null && f1 !== null && f0 !== f1 ? `, moved by ${f1 - f0} during the smoke` : ""}`);
  }
  // (h) the taker's collateral back to the wallet
  if (!done("defunded")) {
    const p = parsePortfolio((await acct(conn, bed.taker))!);
    if (openLegs(p).length) ck.ok(false, `smoke: ${bed.takerName} still holds [${openLegs(p).map((l) => `${l.sideName} ${l.rawBasis}`).join(", ")}]: its collateral stays until it is closed (run again)`);
    else { const sig = p.capital > 0n ? await send("smoke.defund-taker", [withdrawCollateral(P, VA, { portfolio: bed.taker, owner: O, destToken: fTok, amount: p.capital })]) : null; mark("defunded", { sig, back: p.capital });
      ck.ok(true, `smoke: ${bed.takerName} emptied again ($${U(p.capital)} back to the wallet${sig ? `, ${sig}` : ""}); the fills cost $${U(TAKER_USD - p.capital)} of spread and fees`); await conserve("the smoke's fills"); }
  }
}

(async () => {
  say(`R8-MIGRATE ${MODE.toUpperCase()}${FINISH ? " (--finish-smoke)" : ""} on ${CLUSTER}: ${path.relative(REPO, MANI_PATH)} (round ${old.round ?? "?"}) -> ${path.relative(REPO, NEW_MANI_PATH)}, state ${EXEC ? path.relative(REPO, STATE_PATH) : "(none: DRY)"}; insurance module ${INSM.toBase58()} ${OLD_INS.rev} -> ${LEAN_REV} in place; new pools: withdraw delay ${INS_DELAY} slots`);
  await assertCluster(conn, CLUSTER);
  if (FINISH) {
    const nm = adoptNew(); if (!nm) throw new Error(`${NEW_MANI_PATH} does not exist`);
    const all = (await finishQueue(nm, NEW_SYMS, QUEUE_WAIT_S)) && (await finishVault(nm, QUEUE_WAIT_S));
    const c = await conserve("--finish-smoke");
    if (all && !ck.fails.length) { const m2 = readManifest(NEW_MANI_PATH); m2.smoke = { ...(m2.smoke ?? {}), queueFinishedAt: new Date().toISOString(), conservation: c.line, checks: st.smoke }; m2.signatures = { ...(m2.signatures ?? {}), ...Object.fromEntries(Object.entries(st.signatures).filter(([k]) => k.startsWith("smoke.")).map(([k, v]) => [`r8.${k}`, v])) }; writeManifest(NEW_MANI_PATH, m2); st.steps.queueFinished = { at: new Date().toISOString() }; saveState(); }
    say(`\nR8-MIGRATE ${MODE.toUpperCase()} --finish-smoke: ${ck.pass} ok, ${ck.fails.length} failed${all ? "" : " — a request is still locked: run it again later"}`);
    process.exit(ck.fails.length ? 1 : 0);
  }

  // ------------------------------------------------------------------ 0 preflight
  say("\n[0 preflight]");
  const code0 = await moduleCode(), upgraded = code0 === "new";
  for (const p of LEAN_PROGRAMS) {
    if (p === "percolator_vault") {   // NEW in round 8: deployed by step 4's runbook to a NEW id (its key file is created there)
      const kf = `${KEY_DIR}/${p}-keypair.json`, id = fs.existsSync(kf) ? loadKp(kf).publicKey : null, h = id ? await programCodeHash(conn, id, LEAN_CODE[p].len) : null, f = `${BUILD}/${p}.so`;
      const local = fs.existsSync(f) && fs.statSync(f).size === LEAN_CODE[p].len && crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex") === LEAN_CODE[p].sha256;
      const progRent = (await conn.getMinimumBalanceForRentExemption(36)) + (await conn.getMinimumBalanceForRentExemption(45 + LEAN_CODE[p].len));
      ck.ok(local && (!h || (h.sha256 === LEAN_CODE[p].sha256 && h.restZero && h.authority === O.toBase58())), `${p}: ${h ? `deployed at ${id!.toBase58()}, code == the pinned ${LEAN_REV} ELF, upgrade authority = the funder` : `NOT DEPLOYED YET — step 4 deploys ${f} (${LEAN_CODE[p].len} B, sha256 ${LEAN_CODE[p].sha256.slice(0, 16)}…${local ? ", local file matches" : ", LOCAL FILE MISSING OR DIFFERENT"}) to a NEW program id, upgrade authority = the funder: rent ${sol(progRent)} SOL + the same again for the transient deploy buffer`}`);
      continue;
    }
    const id = new PublicKey(old.programs[p].id), want = p === "insurance_module" && !upgraded ? OLD_INS : LEAN_CODE[p], h = await programCodeHash(conn, id, want.len), kf = `${KEY_DIR}/${p}-keypair.json`;
    if (!h) throw new Error(`${p} ${id.toBase58()} is not an upgradeable program`);
    ck.ok(h.sha256 === want.sha256 && h.restZero && h.authority === O.toBase58() && fs.existsSync(kf) && loadKp(kf).publicKey.equals(id), `${p} ${id.toBase58()}: deployed code ${h.sha256 === want.sha256 && h.restZero ? (p === "insurance_module" ? (upgraded ? `== the pinned ${LEAN_REV} ELF (ALREADY UPGRADED)` : `== the ${OLD_INS.rev} ELF of round 7 (${OLD_INS.len} B; to be upgraded in step 3)`) : `== the pinned ${LEAN_REV} ELF (unchanged since round 7)`) : `UNKNOWN (${h.sha256.slice(0, 16)}…)`}, upgrade authority ${h.authority === O.toBase58() ? "= the funder (kept, disclosed: our recovery lever)" : `${h.authority ?? "NONE"} != funder`}; code space ${h.codeLen} B; key file ${fs.existsSync(kf) ? "present" : `${kf} MISSING`}`);
    if (p === "insurance_module") ck.ok(h.codeLen >= NEW_INS.len, `insurance_module: the program data holds ${h.codeLen} B of code space >= the new ELF's ${NEW_INS.len} B (no ExtendProgram needed)`);
  }
  { const sz = fs.existsSync(elfPath) ? fs.statSync(elfPath).size : -1, sha = sz >= 0 ? crypto.createHash("sha256").update(fs.readFileSync(elfPath)).digest("hex") : "";
    ck.ok(sz === NEW_INS.len && sha === NEW_INS.sha256, `local ELF ${elfPath}: ${sz} B sha256 ${sha.slice(0, 16)}… == the pinned ${LEAN_REV} insurance_module (abi.ts LEAN_CODE)`); }
  // not strict yet: the preflight REPORTS who is there; the steps that move something refuse
  let w = await gate("the preflight", false);
  let mod = await moduleAccounts();
  const done4 = !!st.steps.newMarkets;
  let buffers = 0n;
  say("\n[0a the standing rule on the round-7 markets: admin free but reversible]");
  for (const s of OLD_SYMS) {
    const x = w.markets.get(old.markets[s].market); if (!x) throw new Error(`old ${s} market ${old.markets[s].market} not found on the Dex`);
    const m = x.m, e = old.markets[s]; buffers += m.buffer;
    const oracleOk = m.oracleAuth.equals(deriveOracleAuth(ADP, new PublicKey(e.adapterCfg))[0]), insOk = m.insuranceAuth?.equals(deriveInsPool(INSM, x.key, BigInt(e.insCooldownSlots ?? "0"))[0]) === true, rewOk = m.rewardRecipient.equals(deriveRewAuth(RM, new PublicKey(e.rewardCfg))[0]);
    ck.ok(oracleOk && insOk && rewOk && (m.bufferAuth?.equals(O) === true || m.buffer === 0n), `old ${s} ${x.key.toBase58()} (id ${m.marketId}): ${m.statusName}, mark $${U(m.markPrice)}, oracle age ${w.slot - m.lastOracleSlot} slots, oi ${m.oiLong}/${m.oiShort}, IM ${m.imBps} / MM ${m.mmBps}; insurance $${U(m.insurance)} (fronted $${U(m.insFronted)}), buffer $${U(m.buffer)}, reward pot $${U(m.rewardAccrued)}. Authorities: oracleAuth ${oracleOk ? "= its adapter PDA" : "NOT its adapter PDA"}, insuranceAuth ${insOk ? "= its module pool PDA" : "NOT its module pool PDA"}, rewardRecipient ${rewOk ? "= its reward-module PDA" : "NOT its reward PDA"}, bufferAuth ${m.bufferAuth?.equals(O) ? "= the funder (op 25: ours to withdraw)" : m.bufferAuth?.toBase58() ?? "ZERO"}`);
    if (!done4) ck.ok(m.status === STATUS.ACTIVE, `old ${s}: ACTIVE (the close-out needs live markets)`);
  }
  say(`\n[0b every account the insurance module ${INSM.toBase58()} owns]`);
  const mkOfPool = (p: ModPool) => w.markets.get(p.market.toBase58());
  let insCash = 0n, receiptRent = 0n;
  for (const p of mod.pools) {
    const mk = mkOfPool(p), rs = mod.receipts.filter((r) => r.pool.equals(p.key)), sum = rs.reduce((a, r) => a + r.shares, 0n);
    say(`  pool ${p.key.toBase58()} ${p.size} B (cooldown ${p.cooldown}${p.size >= INS_POOL_SIZE ? `, withdraw delay ${p.delay}` : ""}): market ${mk ? `${mk.sym} ${mk.m.statusName}, insurance $${U(mk.m.insurance)}` : `${short(p.market)} (not on this Dex / closed)`}; totalShares ${p.totalShares} = receipts ${sum} + ${p.totalShares - sum} dead`);
  }
  for (const r of mod.receipts) {
    const p = mod.pools.find((x) => x.key.equals(r.pool)), mk = p ? mkOfPool(p) : undefined, v = p && mk ? insShareValue(r.shares, p.totalShares, mk.m) : { cash: 0n };
    if (r.ours && r.size === OLD_INS.receiptSize) { insCash += v.cash; receiptRent += BigInt(r.lamports); }
    say(`  ${r.ours ? "ours       " : "THIRD PARTY"} receipt ${r.key.toBase58()} ${r.size} B owner ${r.owner.toBase58()} pool ${short(r.pool)}${mk ? ` (${mk.sym})` : ""}: ${r.shares} shares = $${U(v.cash)} cash${r.pending > 0n ? `, ${r.pending} queued until slot ${r.unlock}` : ""}`);
  }
  const oldPools = mod.pools.filter((p) => p.size === OLD_INS.poolSize), oldRc = mod.receipts.filter((r) => r.size === OLD_INS.receiptSize), foreignRc = mod.receipts.filter((r) => !r.ours);
  ck.ok(mod.unknown.length === 0, `the module owns ${mod.pools.length} pool(s) (${oldPools.length} of ${OLD_INS.poolSize} B, ${mod.pools.length - oldPools.length} of ${INS_POOL_SIZE} B), ${mod.receipts.length} receipt(s) (${oldRc.length} of ${OLD_INS.receiptSize} B, ${mod.receipts.length - oldRc.length} of ${MODULE_INS_RECEIPT_SIZE} B), ${mod.zeroed} never-used zeroed account(s)${mod.unknown.length ? `, and UNKNOWN: ${mod.unknown.join(", ")}` : ""}`);
  ck.ok(foreignRc.length === 0 || upgraded, `third-party receipts: ${foreignRc.length}${foreignRc.length ? ` — ${foreignRc.map((r) => `${r.key.toBase58()} (owner ${r.owner.toBase58()}, ${r.shares} shares)`).join(", ")}${upgraded ? "" : ": the upgrade would freeze them — STOP before step 3"}` : " (every receipt is the funder's)"}`);
  // our old receipts with shares must be payable: the pool is the delay-0 PDA of its market and cooldown
  for (const r of oldRc.filter((x) => x.ours && x.shares > 0n)) { const p = mod.pools.find((x) => x.key.equals(r.pool)); ck.ok(!!p && !!mkOfPool(p) && deriveInsPool(INSM, p.market, p.cooldown)[0].equals(p.key), `our receipt ${r.key.toBase58()} (${r.shares} shares): its pool ${short(r.pool)} is the PDA of a market on this Dex — withdrawable`); }
  say("\n[0c who is on the Dex]");
  for (const r of w.pfls) {
    if (!r.ours && r.p.capital + r.p.totalLockedMm === 0n && !openLegs(r.p).length) continue;
    say(`  ${r.ours ? "ours       " : r.name === "liquidator" ? "liquidator " : "THIRD PARTY"} ${r.key.toBase58()} ${r.name}: capital $${U(r.p.capital)} + locked $${U(r.p.totalLockedMm)}; ${legsStr(w, r.p)}${r.pend !== 0n ? `, unsettled $${U(r.pend)}` : ""}`);
  }
  { const o = others(w), empties = o.third.filter((r) => r.p.capital + r.p.totalLockedMm === 0n && !openLegs(r.p).length).length;
    ck.ok(o.blockers.length === 0 || done4, `third parties: ${o.third.length} portfolio(s) of other owners (${empties} empty), ${o.liq.length} liquidator takeover portfolio(s) [${o.liq.map((r) => `$${U(r.p.capital + r.p.totalLockedMm)} ${legsStr(w, r.p)}`).join("; ")}]. ${o.blockers.length ? `STOP — ${o.blockers.join("; ")}` : "Nobody else holds collateral or a leg on this Dex (receipts: 0b)"}`); }
  const funderUsdc = await tokenBal(fTok), funderSol = await conn.getBalance(O);
  if (EXEC && st.funderUsdc0 === undefined) { st.funderUsdc0 = funderUsdc.toString(); st.startedAt = new Date().toISOString(); saveState(); }
  const funder0 = st.funderUsdc0 !== undefined ? BigInt(st.funderUsdc0) : funderUsdc;

  say("\n[0d the money and the plan]");
  const legs0 = oldLegs(w), lp0 = row(w, OLD_LP);
  for (const l of legs0) say(`  to close: ${l.r.name} ${l.takerIsLong ? "LONG" : "SHORT"} ${l.qty} ${l.sym} (~$${U(notionalAtMark(l.qty, w.markets.get(l.market.toBase58())!.m.markPrice))})`);
  // the LP must hold exactly the other side of our takers: then closing them leaves it flat
  const lpMatch = OLD_SYMS.every((s) => { const mk = oldKey(s), net = (side: number) => legs0.filter((l) => l.market.equals(mk) && l.takerIsLong === (side === SIDE.LONG)).reduce((a, l) => a + l.qty, 0n); return legQty(lp0.p, mk, SIDE.SHORT) === net(SIDE.LONG) && legQty(lp0.p, mk, SIDE.LONG) === net(SIDE.SHORT); });
  ck.ok(lpMatch || !!st.steps.closed, `the old AMM LP ${OLD_LP.toBase58()} [${legsStr(w, lp0.p)}] holds exactly the other side of our ${OLD_TAKERS.length} position(s): closing them leaves it flat${lpMatch ? "" : " — NOT SO: somebody else trades against the LP (see 0c)"}`);
  const oursEq = [...OURS.keys()].filter((k) => !OURS.get(k)!.startsWith("new ")).reduce((a, k) => a + equityOf(row(w, new PublicKey(k))), 0n);
  const closeFees = legs0.reduce((a, l) => { const m = w.markets.get(l.market.toBase58())!.m; return a + (2n * notionalAtMark(l.qty, m.markPrice) * m.tradeFeeBps) / 10_000n; }, 0n);
  const estRecovered = funderUsdc - funder0 + (done4 ? 0n : insCash + buffers + oursEq - closeFees);
  const targetOf = (recovered: bigint) => (recovered > RESERVE ? ((recovered - RESERVE) / 10n / 10_000n) * 10_000n : 0n);
  // a resumed run keeps the target fixed in step 4 (the money is in the new markets by then, not in the wallet)
  const estTarget = process.env.TARGET_USD ? parseUsd(process.env.TARGET_USD) : st.steps.target ? BigInt(st.steps.target.target) : targetOf(estRecovered);
  say(`  comes back: insurance receipts $${U(insCash)} + buffers $${U(buffers)} + our ${OURS.size} portfolios $${U(oursEq)} (capital + locked margin + settled and unsettled PnL) - closing fees ~$${U(closeFees)} (2 bps per side, to the old markets' reward pots)${funderUsdc !== funder0 ? ` + already in the wallet $${U(funderUsdc - funder0)}` : ""} = ~$${U(estRecovered)}; plus ${sol(receiptRent)} SOL of receipt rent (${oldRc.filter((r) => r.ours).length} CloseReceipt)`);
  say(`  left behind: the dead shares of each old pool ($0.001), the old markets' reward pots ($${U(OLD_SYMS.reduce((a, s) => a + w.markets.get(old.markets[s].market)!.m.rewardAccrued, 0n))}: trade fees, the reward module's), the old pools' rent (a pool has no close instruction)`);
  say(`  NEW per-target size: floor(($${U(estRecovered)} - $${U(SMOKE_USD)} smoke reserve - $${U(CANARY_USD)} new canary) / 10) to the cent = $${U(estTarget)} x 10 = $${U(10n * estTarget)}: insurance x 2, buffers x 2, cross portfolio + AMM LP = 6 targets ($${U(6n * estTarget)}); the funder's own $${U(funder0)} USDC is not used${process.env.TARGET_USD ? `; TARGET_USD=${process.env.TARGET_USD} overrides` : ""}. An estimate until step 2 has everything back`);
  { const ms = await slotMs(); say(`  insurance withdraw hold: ${INS_DELAY} slots = ~${((Number(INS_DELAY) * ms) / 60_000).toFixed(1)} min at the ${ms.toFixed(0)} ms / slot observed now (${((Number(INS_DELAY) * 400) / 60_000).toFixed(1)} min at the nominal 400 ms); 10 min of wall clock at today's pace would be ${Math.round(600_000 / ms)} slots (R8_INS_DELAY_SLOTS)`); }
  { const rents = await Promise.all([MARKET_SIZE, ADAPTER_CFG_SIZE, REWARD_CFG_SIZE, 165, MODULE_INS_RECEIPT_SIZE, ORACLE_AMM_CTX_SIZE, PORTFOLIO_SIZE, 37 + NEW_INS.len].map((n) => conn.getMinimumBalanceForRentExemption(n)));
    const perMarket = rents[0] + rents[1] + rents[2] + 3 * rents[3] + rents[4] + Number(INS_POOL_MIN_RENT_LAMPORTS), newRent = 2 * perMarket + rents[5] + 3 * rents[6] + 2 * rents[4] + (await conn.getMinimumBalanceForRentExemption(264)) + rents[3] + 2 * (await conn.getMinimumBalanceForRentExemption(PV_RECEIPT_SIZE));
    const pvKf = `${KEY_DIR}/percolator_vault-keypair.json`, pvThere = fs.existsSync(pvKf) && !!(await programCodeHash(conn, loadKp(pvKf).publicKey, LEAN_CODE.percolator_vault.len));
    const pvRent = pvThere ? 0 : (await conn.getMinimumBalanceForRentExemption(36)) + (await conn.getMinimumBalanceForRentExemption(45 + LEAN_CODE.percolator_vault.len));
    ck.ok(funderSol > rents[7] + 2 * pvRent + newRent + 50_000_000, `SOL: the funder holds ${sol(funderSol)}; needs ${sol(rents[7])} for the upgrade buffer (transient: refunded by the upgrade) + ${sol(pvRent)} of program rent for percolator_vault (kept while deployed) + the same again for its transient deploy buffer (refunded) + ${sol(newRent)} of rent for the new accounts (2 markets with adapter cfg, reward cfg, 3 token accounts, pool, receipt; the ctx; the vault state, its portfolio, its fee token account, our receipt; cross and canary portfolios; 3 smoke receipts, returned) + ~0.03 of fees => ~${sol(pvRent + newRent + 30_000_000)} SOL spent or locked, ~${sol(rents[7] + 2 * pvRent + newRent + 30_000_000)} SOL needed at the peak; ${sol(receiptRent)} comes back from the old receipts`); }
  let planLev: bigint | null = null;
  if (!done4) {
    say("\n[0e the deploy runbook's own DRY with the environment of step 4 (in ITS dry mode it plans new program ids: ignore its SOL / USDC totals — step 4 runs it on the existing ids and Dex)]");
    const r = spawnSync("npx", ["tsx", `${REPO}/scripts/lean-v2-deploy.ts`], { encoding: "utf8", env: { ...deployEnv(estTarget), V2_REF_MANIFEST: DEVNET ? `${REPO}/lean-mainnet-v4.json` : MANI_PATH, ...(DEVNET ? { SOLANA_RPC_URL: `https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`, V2_KEY_DIR: `${HOME}/.config/solana/lean-v2` } : {}) }, maxBuffer: 1 << 26, cwd: REPO });
    const lines = `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter((l) => l.trim() && !/npm warn/.test(l));
    for (const l of lines.filter((l) => /^\s*FAIL|PLAN (cross|OracleAmm|PercolatorVault|portfolio (ammLp|userCross)|BTC: CreateMarket|BTC insurance)|NOTE (CROSS|censorship)|V2-DEPLOY|ERR|bands at|market-birth/.test(l))) say(`  | ${l.slice(0, 1500)}`);
    ck.ok(r.status === 0, `lean-v2-deploy.ts DRY (${LEAN_REV}; IM_BPS=${IM_BPS} MM_BPS=${MM_BPS} PRIZE_LEVERAGE=${LEVERAGE} BUFFER_AUTH=wallet INS_WITHDRAW_DELAY_SLOTS=${INS_DELAY} PRIZE_USD=${U(estTarget)}${DEVNET ? "; its DRY always reads mainnet" : ""}) exited ${r.status}`);
    const lv = /against the OracleAmm = (\d+)\.(\d\d)x/.exec(lines.find((l) => /PLAN cross portfolio/.test(l)) ?? "");
    planLev = lv ? BigInt(lv[1]) * 10_000n + BigInt(lv[2]) * 100n : null;
    ck.ok(planLev !== null && planLev >= MIN_CROSS_LEV_BPS, `standing rule, max risk: the planned cross position is ${planLev === null ? "UNREADABLE" : fmtX(planLev)} >= ${fmtX(MIN_CROSS_LEV_BPS)} (single cross vs the AMM; LP inventory; canary $${U(CANARY_USD)}; funding on; maxFrontBps 5000; reward auctions; liquidator with own-winner refresh)`);
  }
  say("\n[0f simulations on the present state]");
  let route: "bilateral" | "amm" = CLOSE_ROUTE === "amm" ? "amm" : "bilateral";
  if (legs0.length && !st.steps.closed) {
    const l = legs0[0], octx = parseOracleAmmCtx((await acct(conn, OLD_CTX))!), slot = octx.slots.find((x) => x.marketId === w.markets.get(l.market.toBase58())!.m.marketId)!;
    const bi = await simulate(conn, O, await closeIxs("bilateral", l.r.key, l.market, l.takerIsLong, l.qty));
    const q = l.qty < slot.maxFillQty ? l.qty : slot.maxFillQty, am = await simulate(conn, O, await closeIxs("amm", l.r.key, l.market, l.takerIsLong, q));
    if (CLOSE_ROUTE === "auto") route = bi.ok ? "bilateral" : "amm";
    ck.ok(route === "bilateral" ? bi.ok : am.ok, `closing route: BILATERAL (Trade mode 1 between ${l.r.name} and the LP, both the funder's, the whole ${l.qty} ${l.sym} at the mark) simulates ${bi.name} (${bi.cu} CU); OracleAmm reduce-only fill of ${q} (a maxFillQty slice) simulates ${am.name} (${am.cu} CU) -> using ${route.toUpperCase()}${CLOSE_ROUTE !== "auto" ? " (R8_CLOSE_ROUTE)" : ""}`);
    for (const x of legs0.slice(1)) { const s2 = parseOracleAmmCtx((await acct(conn, OLD_CTX))!).slots.find((y) => y.marketId === w.markets.get(x.market.toBase58())!.m.marketId)!; const qq = route === "amm" && x.qty > s2.maxFillQty ? s2.maxFillQty : x.qty; const r = await simulate(conn, O, await closeIxs(route, x.r.key, x.market, x.takerIsLong, qq)); ck.ok(r.ok, `close ${x.r.name} ${x.takerIsLong ? "LONG" : "SHORT"} ${qq}${qq < x.qty ? ` of ${x.qty}` : ""} ${x.sym} (${route}) simulates ${r.name} (${r.cu} CU)`); }
  }
  if (!upgraded) {
    for (const r of oldRc.filter((x) => x.ours && x.shares > 0n)) {
      const p = mod.pools.find((x) => x.key.equals(r.pool))!;
      const sim = await simulate(conn, O, [insWithdraw(INSM, VA, { market: p.market, receipt: r.key, owner: O, percolatorProgram: P, destToken: fTok, burnShares: r.shares, poolCooldownSlots: p.cooldown })]);
      ck.ok(sim.ok, `old module: Withdraw of all ${r.shares} shares of ${r.key.toBase58()} simulates ${sim.name} (${sim.cu} CU)`);
    }
    const empty = oldRc.filter((x) => x.ours && x.shares === 0n);
    if (empty.length) { const sim = await simulate(conn, O, empty.slice(0, 8).map((r) => insCloseReceipt(INSM, { receipt: r.key, owner: O }))); ck.ok(sim.ok, `old module: CloseReceipt x ${Math.min(8, empty.length)} (of the ${empty.length} empty receipts of ours) in one transaction simulates ${sim.name} (${sim.cu} CU)`); }
  }
  for (const s of OLD_SYMS) {
    const m = w.markets.get(old.markets[s].market)!.m; if (m.buffer === 0n) continue;
    const sim = await simulate(conn, O, [withdrawBuffer(P, VA, { market: oldKey(s), bufferAuth: O, destToken: fTok, amount: m.buffer })]);
    ck.ok(sim.ok, `old ${s}: op 25 WithdrawBuffer of the whole $${U(m.buffer)} by the funder simulates ${sim.name} (${sim.cu} CU)`);
  }
  await conserve("the preflight (nothing sent)");
  if (!EXEC) {
    say("\n[0g the step-6 smoke, SIMULATED against the live round-7 markets (same core / adapter / matcher code; the new markets do not exist yet)]");
    await smoke({ mani: old, syms: OLD_SYMS.slice(0, 2), ctx: OLD_CTX, lp: OLD_LP, cross: OLD_CROSS, taker: OLD_CROSS, takerName: "userCross" }, false);
    const bufRent = await conn.getMinimumBalanceForRentExemption(37 + NEW_INS.len);
    say("\n[PLAN]");
    say(`  1 close (${route}): ${legs0.map((l) => `${l.r.name} ${l.takerIsLong ? "LONG" : "SHORT"} ${l.qty} ${l.sym}`).join(", ") || "nothing open"} against the old LP; the LP ends flat`);
    say(`  2 withdraw: ${oldRc.filter((x) => x.ours && x.shares > 0n).length} insurance receipt(s) $${U(insCash)}; CloseReceipt x ${oldRc.filter((x) => x.ours).length} (${sol(receiptRent)} SOL); ${OLD_SYMS.length} buffers $${U(buffers)} (op 25); the cross${OLD_CANARY ? ", the canary" : ""} and the LP collateral -> ${fTok.toBase58()}`);
    say(`  3 upgrade ${INSM.toBase58()} in place: write the ${NEW_INS.len} B ELF (sha256 ${NEW_INS.sha256}) to a buffer (${sol(bufRent)} SOL, refunded), re-check that no ${OLD_INS.receiptSize} B receipt and no third party is left, ONE Upgrade transaction; verify the on-chain hash. ROLLBACK (only before step 4's first deposit): solana program deploy the ${OLD_INS.rev} insurance_module.so onto the same id`);
    say(`  4 TARGET ~$${U(estTarget)}: lean-v2-deploy.ts on the same program ids / Dex: NEW BTC + ETH markets IM ${IM_BPS} / MM ${MM_BPS}, funding cap ${FUND_CAP} bps / 8 h + step ${FUND_STEP}, maxFrontBps 5000, maxMove 5, liqFee 50, ${INS_POOL_SIZE} B pools (cooldown 0, withdraw delay ${INS_DELAY}) $TARGET each on ${MODULE_INS_RECEIPT_SIZE} B receipts, buffers $TARGET each (bufferAuth = the funder), percolator_vault deployed to a NEW program id, a NEW ctx whose LP is a NEW PercolatorVault (lockup ${VAULT_LOCKUP} slots; funded after a probe fill) + NEW cross portfolio as planned in 0e; then a NEW canary of $${U(CANARY_USD)}`);
    say(`  5 ${path.basename(NEW_MANI_PATH)} (round 8; the round-7 markets under retiredMarkets, left ACTIVE and empty). OPERATOR then: keepers + liquidator + monitor on the new manifest (the start scripts pick it once it is complete)`);
    say(`  6 smoke on the new markets with $${U(SMOKE_USD)} of the recovered money (returned to the wallet at the end; $2 of it waits ${INS_DELAY} slots in the insurance withdraw queues and $1 ${VAULT_LOCKUP} slots in the vault)`);
    say(`\nR8-MIGRATE DRY: ${ck.pass} ok, ${ck.fails.length} failed — nothing was sent, no file was written`);
    process.exit(ck.fails.length ? 1 : 0);
  }
  if (ck.fails.length) throw new Error(`preflight failed (${ck.fails.length}): nothing was sent`);
  stopAfter(0);

  // ------------------------------------------------------------------ 1 close our positions against the LP
  say("\n[1 close the cross position and the canary against the old LP]");
  if (st.steps.closed) say("  already done (state file)");
  else {
    w = await gate("step 1");
    for (let i = 0; i < 60; i++) {
      w = await world();
      const l = oldLegs(w)[0]; if (!l) break;
      let q = l.qty;
      if (route === "amm") { const slot = parseOracleAmmCtx((await acct(conn, OLD_CTX))!).slots.find((x) => x.marketId === w.markets.get(l.market.toBase58())!.m.marketId)!; if (q > slot.maxFillQty) q = slot.maxFillQty; }
      try { await freshen(old, l.sym, i > 0 && route === "amm");
        await send(`close.${l.r.name}.${l.sym}.${l.qty}`, await closeIxs(route, l.r.key, l.market, l.takerIsLong, q), [], 900_000);
      } catch (e) {
        say(`    ${l.r.name} ${l.sym} close of ${q} (${route}) refused (${errName(e)})`);
        if (i >= 40) throw e;
        if (route === "bilateral" && CLOSE_ROUTE === "auto" && i >= 2) { route = "amm"; say("    switching to the OracleAmm route"); }
        await freshen(old, l.sym, true).catch(() => undefined); await sleep(1500);
      }
    }
    // a gain left pending on a flat slot is realized by a RefreshLeg
    for (const [k, n] of OURS) for (const s of OLD_SYMS) for (let i = 0; i < 4; i++) {
      if (n.startsWith("new ")) break;
      const p = parsePortfolio((await acct(conn, new PublicKey(k)))!);
      if (!p.legs.some((l) => l.market.equals(oldKey(s)) && l.side === SIDE.FLAT && l.posPnl > 0n)) break;
      await send(`realize.${n}.${s}.${i}`, [refreshLeg(P, { dex: DEX, market: oldKey(s), portfolio: new PublicKey(k) })]);
    }
    w = await world();
    const left = [...OURS].filter(([, n]) => !n.startsWith("new ")).map(([k]) => row(w, new PublicKey(k))).filter((r) => openLegs(r.p).length);
    ck.ok(left.length === 0, `our ${OURS.size} round-7 portfolios are flat${left.length ? ` — NOT: ${left.map((r) => `${r.name} [${legsStr(w, r.p)}]`).join(", ")}` : `: ${[...OURS].map(([k, n]) => `${n} $${U(row(w, new PublicKey(k)).p.capital)}`).join(", ")}`}`);
    if (left.length) throw new Error("step 1 did not leave our portfolios flat: STOP (nothing is withdrawn while a position is open)");
    st.steps.closed = { at: new Date().toISOString(), route }; saveState();
  }
  await conserve("closing our positions");
  stopAfter(1);

  // ------------------------------------------------------------------ 2 everything of ours out of the old markets
  say("\n[2 withdraw our insurance receipts, close every receipt of ours, both buffers, the portfolios]");
  // Idempotent, also on a run resumed after step 4: only the OLD receipts, buffers and portfolios are touched.
  if ((await moduleCode()) === "old") {
    w = await gate("step 2"); mod = await moduleAccounts();
    for (const r of mod.receipts.filter((x) => x.ours && x.size === OLD_INS.receiptSize && x.shares > 0n)) {
      const p = mod.pools.find((x) => x.key.equals(r.pool))!, before = await tokenBal(fTok), sym = w.markets.get(p.market.toBase58())?.sym ?? short(p.market);
      await send(`withdraw-insurance.${r.key.toBase58().slice(0, 8)}`, [insWithdraw(INSM, VA, { market: p.market, receipt: r.key, owner: O, percolatorProgram: P, destToken: fTok, burnShares: r.shares, poolCooldownSlots: p.cooldown })]);
      const got = (await tokenBal(fTok)) - before, m = parseMarket((await acct(conn, p.market))!);
      ck.ok(got > 0n, `${sym}: receipt ${r.key.toBase58()}: ${r.shares} shares -> $${U(got)}; the market keeps insurance $${U(m.insurance)} (the dead shares)`);
    }
    mod = await moduleAccounts();
    const mine = mod.receipts.filter((x) => x.ours && x.size === OLD_INS.receiptSize);
    if (mine.some((r) => r.shares > 0n)) throw new Error("a receipt of ours still holds shares: STOP");
    const sol0 = await conn.getBalance(O);
    for (let i = 0; i < mine.length; i += 8) await send(`close-receipts.${i}`, mine.slice(i, i + 8).map((r) => insCloseReceipt(INSM, { receipt: r.key, owner: O })));
    if (mine.length) ck.ok(true, `CloseReceipt x ${mine.length}: every ${OLD_INS.receiptSize} B receipt of the funder is closed (${sol((await conn.getBalance(O)) - sol0)} SOL net of fees back)`);
  } else say("  the module is already upgraded: the old receipts were closed before (step 3's gate)");
  {
    for (const s of OLD_SYMS) {
      const m = parseMarket((await acct(conn, oldKey(s)))!); if (m.buffer === 0n) { say(`  old ${s}: buffer already $0`); continue; }
      const before = await tokenBal(fTok);
      await send(`${s}.withdraw-buffer`, [withdrawBuffer(P, VA, { market: oldKey(s), bufferAuth: O, destToken: fTok, amount: m.buffer })]);
      ck.ok((await tokenBal(fTok)) - before === m.buffer, `old ${s}: op 25 WithdrawBuffer $${U(m.buffer)} -> the wallet; the market's buffer is $${U(parseMarket((await acct(conn, oldKey(s)))!).buffer)}`);
    }
    w = await world();
    for (const [k, n] of OURS) {
      if (n.startsWith("new ") || (st.smoke.funded && !st.smoke.defunded && k === OLD_CROSS.toBase58())) continue;   // the old cross is the smoke's taker
      const r = row(w, new PublicKey(k));
      if (openLegs(r.p).length) throw new Error(`${n} ${k} holds [${legsStr(w, r.p)}]: STOP`);
      if (r.p.capital === 0n) continue;
      await send(`withdraw.${n}`, [withdrawCollateral(P, VA, { portfolio: r.key, owner: O, destToken: fTok, amount: r.p.capital })]); say(`  ${n} ${short(k)}: $${U(r.p.capital)} out`);
    }
    st.steps.withdrawn ??= { at: new Date().toISOString() }; saveState();
    ck.ok(true, `our round-7 portfolios are empty; the wallet holds $${U(await tokenBal(fTok))} (was $${U(funder0)})`);
  }
  await conserve("the withdrawals");
  stopAfter(2);

  // ------------------------------------------------------------------ 3 the in-place upgrade
  say(`\n[3 upgrade the insurance module ${INSM.toBase58()} in place: ${OLD_INS.rev} -> ${LEAN_REV}]`);
  const upgradeGate = async (when: string) => {
    const wg = await gate(when), mg = await moduleAccounts(), bad = upgradeBlockers(mg);
    for (const s of OLD_SYMS) { const m = wg.markets.get(old.markets[s].market)!.m; if (m.oiLong !== 0n || m.oiShort !== 0n) bad.push(`old ${s} still has open interest ${m.oiLong}/${m.oiShort}`); }
    ck.ok(bad.length === 0, `gate right before ${when}: no ${OLD_INS.receiptSize} B receipt is left under the module (${mg.receipts.length} receipt(s) in all), ${mg.pools.filter((p) => p.size === OLD_INS.poolSize).length} old pool(s) hold only their dead shares [${mg.pools.filter((p) => p.size === OLD_INS.poolSize).map((p) => p.totalShares).join(", ")}], the old markets have no open interest${bad.length ? ` — STOP: ${bad.join("; ")}` : ""}`);
    if (bad.length) throw new Error(`gate before ${when} failed — STOP before the upgrade: ${bad.join("; ")}`);
  };
  if ((await moduleCode()) === "new") say("  already upgraded (on-chain code hash)");
  else {
    if ((await moduleCode()) !== "old") throw new Error("the deployed insurance module is neither the round-7 ELF nor the pinned one: STOP");
    await upgradeGate("writing the buffer");
    const buf = keypairFile(BUFFER_KEY_FILE, true).kp, bufRent0 = await conn.getMinimumBalanceForRentExemption(37 + NEW_INS.len);
    let bs = await bufferState(buf.publicKey);
    if (!bs.ok) {
      await assertCluster(conn, CLUSTER);
      say(`  writing ${path.basename(elfPath)} (${NEW_INS.len} B) to the buffer ${buf.publicKey.toBase58()} (rent ${sol(bufRent0)} SOL, refunded by the upgrade) …`);
      const r = spawnSync(SOLANA_CLI, ["program", "write-buffer", elfPath, "--buffer", BUFFER_KEY_FILE, "--buffer-authority", FUNDER_KEY, "-u", rpcUrl, "-k", FUNDER_KEY], { encoding: "utf8", maxBuffer: 1 << 24 });
      for (const l of `${r.stdout ?? ""}\n${r.stderr ?? ""}`.split("\n").filter((x) => /^(Buffer|Error|error)/.test(x))) say(`    ${l}`);
      for (let i = 0; i < 20 && !(bs = await bufferState(buf.publicKey)).ok; i++) await sleep(1500);
      if (!bs.ok) throw new Error(`the buffer is not ready (${bs.why}): run again (write-buffer resumes)`);
    }
    ck.ok(bs.ok, `buffer ${buf.publicKey.toBase58()}: the complete pinned ELF (sha256 ${NEW_INS.sha256.slice(0, 16)}…), buffer authority = the funder`);
    // the buffer took many transactions: look again, then ONE transaction swaps the code
    await upgradeGate("the Upgrade transaction");
    const up = new TransactionInstruction({ programId: LOADER, data: Buffer.from([3, 0, 0, 0]), keys: [
      { pubkey: programData, isSigner: false, isWritable: true }, { pubkey: INSM, isSigner: false, isWritable: true }, { pubkey: buf.publicKey, isSigner: false, isWritable: true }, { pubkey: O, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false }, { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false }, { pubkey: O, isSigner: true, isWritable: false }] });
    const sig = await send("upgrade.insurance_module", [up], [], 200_000);
    for (let i = 0; i < 20 && (await moduleCode()) !== "new"; i++) await sleep(1500);
    st.steps.upgraded = { at: new Date().toISOString(), sig, from: OLD_INS.sha256, to: NEW_INS.sha256, buffer: buf.publicKey.toBase58() }; saveState();
  }
  { const h = (await programCodeHash(conn, INSM, NEW_INS.len))!;
    ck.ok(h.sha256 === NEW_INS.sha256 && h.restZero && h.authority === O.toBase58(), `insurance_module ${INSM.toBase58()}: on-chain code sha256 ${h.sha256} == the pinned ${LEAN_REV} ELF (${NEW_INS.len} B in ${h.codeLen} B of code space, the rest zero), upgrade authority = the funder${st.steps.upgraded ? ` (${st.steps.upgraded.sig})` : ""}`);
    if (ck.fails.length) throw new Error("the upgrade is not verified: STOP");
    say(`  ROLLBACK is possible ONLY until step 4 deposits under the new module: ${SOLANA_CLI.replace(HOME, "~")} program deploy /home/ubuntu/build-tree/${OLD_INS.rev}/…/insurance_module.so --program-id ${INSM.toBase58()} (afterwards it would strand every ${MODULE_INS_RECEIPT_SIZE} B receipt)`); }
  await conserve("the upgrade");
  stopAfter(3);

  // ------------------------------------------------------------------ 4 the new markets
  say(`\n[4 new markets: TARGET, the deploy runbook (${LEAN_REV}) on the same program ids / Dex, the new canary]`);
  let TARGET: bigint;
  if (st.steps.target) { TARGET = BigInt(st.steps.target.target); say(`  TARGET $${U(TARGET)} (fixed earlier from $${U(BigInt(st.steps.target.recovered))} recovered)`); }
  else {
    const now = await tokenBal(fTok), recovered = now - funder0;
    TARGET = process.env.TARGET_USD ? parseUsd(process.env.TARGET_USD) : targetOf(recovered);
    ck.ok(TARGET > 0n && 10n * TARGET + RESERVE <= now, `recovered: funder USDC $${U(now)} - $${U(funder0)} before step 1 = $${U(recovered)}; smoke reserve $${U(SMOKE_USD)} + canary $${U(CANARY_USD)} -> TARGET $${U(TARGET)} x 10 = $${U(10n * TARGET)}${process.env.TARGET_USD ? " (TARGET_USD override)" : `; $${U(recovered - RESERVE - 10n * TARGET)} + the reserve stay in the wallet`}`);
    if (ck.fails.length) throw new Error("no TARGET: stopping");
    st.steps.target = { target: TARGET.toString(), recovered: recovered.toString(), funderUsdc0: funder0.toString(), smokeReserve: SMOKE_USD.toString(), canary: CANARY_USD.toString(), at: new Date().toISOString() }; saveState();
  }
  if (!fs.existsSync(NEW_MANI_PATH)) {
    // NEW cross and LP portfolios (the runbook creates and funds them): the old LP stays bound to the old ctx, empty
    const seed: any = { signatures: {}, usdc: old.usdc, dex: old.dex, cluster: old.cluster, prizes: {}, liquidator: old.liquidator,
      migratedFrom: { manifest: path.basename(MANI_PATH), round: old.round ?? 7, commit: old.commit, at: new Date().toISOString(), how: `round-7 cross position and canary closed against the LP, insurance receipts withdrawn and closed, buffers / portfolios withdrawn; insurance_module upgraded IN PLACE ${OLD_INS.rev} -> ${LEAN_REV} (${st.steps.upgraded?.sig ?? "see programs"}); same program ids, same Dex, same takeover portfolio; NEW markets, NEW 160 B insurance pools, NEW OracleAmm ctx, NEW LP, cross and canary portfolios` } };
    fs.mkdirSync(path.dirname(NEW_MANI_PATH), { recursive: true }); writeManifest(NEW_MANI_PATH, seed);
    st.steps.seed = { at: new Date().toISOString() }; saveState();
  }
  const child = (label: string, script: string, env: NodeJS.ProcessEnv) => {
    const r = spawnSync("npx", ["tsx", `${REPO}/scripts/${script}`, DEVNET ? "--devnet" : "--live"], { encoding: "utf8", env, maxBuffer: 1 << 26, cwd: REPO });
    for (const l of `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n")) if (l.trim() && !/npm warn/.test(l)) say(`  | ${l}`);
    ck.ok(r.status === 0, `${label} exited ${r.status}`);
    if (r.status !== 0) throw new Error(`step 4 failed in ${script}: run again to resume (it skips what its manifest / state records)`);
  };
  if (!st.steps.newMarkets) {
    await assertCluster(conn, CLUSTER);
    child(`deploy runbook (${LEAN_REV}) on the existing deployment`, "lean-v2-deploy.ts", deployEnv(TARGET, { V2_MANIFEST: NEW_MANI_PATH, V2_REF_MANIFEST: MANI_PATH }));
    st.steps.newMarkets = { at: new Date().toISOString() }; saveState();
  }
  let nm = adoptNew()!;
  for (const s of NEW_SYMS) { const m = parseMarket((await acct(conn, new PublicKey(nm.markets[s].market)))!); if (!m.bufferAuth?.equals(O)) throw new Error(`new market ${s} was created with bufferAuth ${m.bufferAuth?.toBase58() ?? "zero"}: STOP`); }
  await conserve("the new markets");
  if (!st.steps.canary) {
    if (CANARY_USD > 0n) { await assertCluster(conn, CLUSTER); child(`the new liquidation canary ($${U(CANARY_USD)})`, "lean-canary.ts", { ...process.env, CANARY_MANIFEST: NEW_MANI_PATH, CANARY_KEY_DIR: KEY_DIR, CANARY_USD: U(CANARY_USD), CANARY_KEEP_USD: "0", SOLANA_RPC_URL: rpcUrl }); }
    st.steps.canary = { at: new Date().toISOString(), usd: CANARY_USD.toString() }; saveState();
    nm = adoptNew()!;
    await conserve("the new canary");
  }
  stopAfter(4);

  // ------------------------------------------------------------------ 5 manifest + verification
  say("\n[5 new manifest (round 8); verification; the standing rule]");
  w = await gate("step 5", false);
  // FIRST run of this step: the state is exactly as funded and is checked exactly. A RESUMED run (the manifest step is
  // recorded) meets a live round — fronted insurance, a buffer that paid a bankruptcy, other LPs in the vault, a
  // liquidated canary, a cross that moved — and checks only what cannot change.
  const asFunded = !st.steps.manifest;
  const CROSS = new PublicKey(nm.prizes.userCross), LP = new PublicKey(nm.prizes.ammLp), CTX = new PublicKey(nm.ammVault.ctx);
  nm.round = 8;
  nm.retiredMarkets ??= Object.fromEntries(OLD_SYMS.map((s) => { const m = w.markets.get(old.markets[s].market)!.m; return [s, { ...old.markets[s], status: m.statusName, retiredAt: new Date().toISOString(), insuranceLeft: m.insurance.toString(), bufferLeft: m.buffer.toString(), oi: `${m.oiLong}/${m.oiShort}`,
    note: `round-7 market: our cross position and canary closed, our insurance receipt withdrawn and closed, the buffer (op 25) withdrawn by the round-8 migration. Its ${OLD_INS.poolSize} B insurance pool is refused by the upgraded module (nothing can be deposited or withdrawn there any more; it holds the dead shares only). Left ACTIVE; without an oracle update for 9,000 slots anybody may StartWindDown it (nothing of ours is in it).` }]; }));
  nm.previous ??= { manifest: path.basename(MANI_PATH), round: old.round ?? 7, ammCtx: old.ammVault?.ctx ?? null, ammLp: old.prizes?.ammLp ?? null, target: old.topup?.perTarget ?? null };
  nm.prizes.retired ??= { userCrossRound7: OLD_CROSS.toBase58(), ammLpRound7: OLD_LP.toBase58(), ...(OLD_CANARY ? { canaryRound7: OLD_CANARY.toBase58() } : {}) };
  nm.prizes.retiredNote ??= "round-7 portfolios, emptied by the round-8 migration (accounts still exist, owner = the funder): not prizes any more";
  nm.buffer = { authMode: "wallet", bufferAuth: O.toBase58(), note: "Market.bufferAuth of the round-8 markets is the funder key (standing rule: never burned): it can withdraw a market's buffer at any time (core op 25, NO delay — the withdraw hold is on insurance LP shares only; a hold on the buffer needs a program change). The buffer still pays bad debt while it is there." };
  nm.topup = { perTarget: U(TARGET), targets: 10, totalUsd: U(10n * TARGET), layout: `cross portfolio $${U(BigInt(nm.prizes.cross?.collateral ?? 0))} + AMM LP = 6 targets; insurance x 2; buffers x 2` };
  nm.standingRule = "admin free but reversible, and max risk positions: no admin key over market rules or users' funds (oracleAuth / insuranceAuth / rewardRecipient are program-derived addresses, the OracleAmm ctx is ownerless, its LP is an adminless PercolatorVault, insurance LP and vault LP are permissionless); our two recovery levers are disclosed and kept — the program upgrade authority (six programs) and bufferAuth = the funder";
  writeManifest(NEW_MANI_PATH, nm);
  for (const p of LEAN_PROGRAMS) { const h = (await programCodeHash(conn, new PublicKey(nm.programs[p].id), LEAN_CODE[p].len))!, isNew = p === "percolator_vault"; ck.ok(h.sha256 === LEAN_CODE[p].sha256 && h.restZero && h.authority === O.toBase58() && (isNew || nm.programs[p].id === old.programs[p].id), `${p} ${nm.programs[p].id}: ${isNew ? "a NEW program in round 8" : "the same program id as round 7"}, code == the pinned ${LEAN_REV} ELF, upgrade authority = the funder (kept, disclosed)`); }
  for (const s of NEW_SYMS) {
    const e = nm.markets[s], mk = new PublicKey(e.market), m = parseMarket((await acct(conn, mk))!), a = parseAdapterConfig((await acct(conn, new PublicKey(e.adapterCfg)))!);
    const pool = deriveInsPool(INSM, mk, 0n, INS_DELAY)[0], pa = await conn.getAccountInfo(pool, "confirmed"), pl = pa ? parseInsPool(Buffer.from(pa.data)) : null, rb = await acct(conn, new PublicKey(e.insReceipt)), rc = rb ? parseModuleInsReceipt(rb) : null;
    ck.ok(m.status === STATUS.ACTIVE && Number(m.maxFund8hBps) === Number(FUND_CAP) && a.fundingBpsPerStep === BigInt(FUND_STEP) && m.maxFrontBps === 5000n && m.maxMoveBps === 5n && m.imBps === BigInt(IM_BPS) && m.mmBps === BigInt(MM_BPS) && m.liqFeeBps === 50n && (!asFunded || m.oiLong > 0n) && m.oiLong === m.oiShort,
      `new ${s} ${e.market} (id ${m.marketId}): ACTIVE, IM ${m.imBps} / MM ${m.mmBps} (max ${Number(10_000n * 100n / m.imBps) / 100}x), liqFee ${m.liqFeeBps}, maxMove ${m.maxMoveBps}, funding cap ${m.maxFund8hBps} bps / 8 h + adapter fundingBpsPerStep ${a.fundingBpsPerStep}, maxFrontBps ${m.maxFrontBps}, oi ${m.oiLong}/${m.oiShort}, mark $${U(m.markPrice)}`);
    ck.ok(m.oracleAuth.equals(deriveOracleAuth(ADP, new PublicKey(e.adapterCfg))[0]) && m.insuranceAuth?.equals(pool) === true && m.rewardRecipient.equals(deriveRewAuth(RM, new PublicKey(e.rewardCfg))[0]) && m.bufferAuth?.equals(O) === true && e.rewardCfgInitialized === true,
      `new ${s} standing rule: oracleAuth = its Pyth adapter PDA, insuranceAuth = its module pool PDA, rewardRecipient = its reward-module PDA (reward cfg initialized: auctions on) — no key of anybody; bufferAuth = the funder ${O.toBase58()} (our recovery lever, not burned)`);
    ck.ok(!!pa && !!pl && !!rc && pa.owner.equals(INSM) && pa.data.length === INS_POOL_SIZE && pl.cooldownSlots === 0n && pl.withdrawDelaySlots === INS_DELAY && rb!.length === MODULE_INS_RECEIPT_SIZE && rc.owner.equals(O) && rc.pool.equals(pool) && (!asFunded || (m.insurance + m.insFronted >= TARGET && m.cumBadDebtPaid === 0n && rc.shares === TARGET - DEAD_INS_SHARES && rc.pendingWithdrawShares === 0n)),
      `new ${s} insurance: $${U(m.insurance)} + fronted $${U(m.insFronted)} (no bad debt paid) in the ${INS_POOL_SIZE} B pool ${pool.toBase58()} (cooldown 0, withdraw delay ${pl?.withdrawDelaySlots} slots: the 5-seed address), our ${MODULE_INS_RECEIPT_SIZE} B receipt ${e.insReceipt} holds ${rc?.shares} shares, nothing queued; anybody may deposit next to it`);
    const mine = await simulate(conn, O, [withdrawBuffer(P, VA, { market: mk, bufferAuth: O, destToken: fTok, amount: 1_000_000n })]);
    const stranger = Keypair.generate().publicKey, theirs = await simulate(conn, O, [withdrawBuffer(P, VA, { market: mk, bufferAuth: stranger, destToken: fTok, amount: 1_000_000n })]);
    ck.ok((asFunded ? m.buffer === TARGET : m.buffer === 0n || mine.ok) && (mine.ok || !asFunded) && theirs.code === 102, `new ${s} buffer: $${U(m.buffer)}; op 25 WithdrawBuffer of $1 signed by the funder simulates ${mine.name}, by any other key ${theirs.name}`);
  }
  { const nctx = parseOracleAmmCtx((await acct(conn, CTX))!), c = row(w, CROSS), l = row(w, LP), octx = parseOracleAmmCtx((await acct(conn, OLD_CTX))!), olp = row(w, OLD_LP);
    const m0 = w.markets.get(nm.markets.BTC.market)!.m, legs = NEW_SYMS.map((s, i) => { const mk = new PublicKey(nm.markets[s].market), q = legQty(c.p, mk, i === 0 ? SIDE.LONG : SIDE.SHORT), lq = legQty(l.p, mk, i === 0 ? SIDE.SHORT : SIDE.LONG); return { s, q, lq, n: notionalAtMark(q, w.markets.get(mk.toBase58())!.m.markPrice) }; });
    const N = legs.reduce((a, x) => a + x.n, 0n), eq = equityOf(c), lpEq = equityOf(l), lev = eq > 0n ? (N * 10_000n) / eq : 0n, lpLev = lpEq > 0n ? (N * 10_000n) / lpEq : 0n;
    ck.ok(nctx.lpPfl?.equals(LP) === true && l.p.matcherCtx.equals(CTX) && nctx.slots.length === 2 && !CTX.equals(OLD_CTX) && !LP.equals(OLD_LP) && c.p.owner.equals(O), `new OracleAmm ctx ${CTX.toBase58()}: ownerless (the matcher has no owner role), pinned to the NEW LP portfolio ${LP.toBase58()} (bound to it), market ids ${nctx.allowedMarkets.join(", ")}, maxUtil ${nctx.maxUtilBps} bps, caps ${nctx.slots.map((x) => `${x.maxInvQty}/${x.maxFillQty}`).join(", ")}`);
    ck.ok((!asFunded || legs.every((x) => x.q > 0n && x.lq >= x.q)) && c.p.matcherCtx.equals(PublicKey.default), `CROSS portfolio ${CROSS.toBase58()}: [${legsStr(w, c.p)}] in ONE portfolio, equity $${U(eq)}, notional $${U(N)} = ${fmtX(lev)}; the LP ${short(LP)} holds [${legsStr(w, l.p)}], equity $${U(lpEq)} = ${fmtX(lpLev)}`);
    { const vi = nm.ammVault.vault, PVP = new PublicKey(vi.program), vState = new PublicKey(vi.state), v = parsePvVault((await acct(conn, vState))!), rcA = await conn.getAccountInfo(new PublicKey(vi.receipt), "confirmed");
      if (!rcA) ck.ok(!asFunded, `the LP vault ${vi.state}: our receipt ${vi.receipt} is closed (all our shares were withdrawn since); totalShares ${v.totalShares}`);
      else { const rc = parsePvReceipt(Buffer.from(rcA.data));
      const mb = vaultMaxBurn(v, { capital: l.p.capital, totalLockedMm: l.p.totalLockedMm, totalIm: l.p.totalIm }, rc.shares);
      ck.ok(PVP.toBase58() === nm.programs.percolator_vault.id && l.p.owner.equals(deriveVaultAuthority(PVP, vState)[0]) && v.vaultPortfolio.equals(LP) && v.lockupSlots === VAULT_LOCKUP && v.depositCap === 0n && rcA!.owner.equals(PVP) && rc.owner.equals(O) && rc.vault.equals(vState) && (asFunded ? rc.shares + DEAD_PV_SHARES === v.totalShares : rc.shares + DEAD_PV_SHARES <= v.totalShares) && !!vi.probe,
        `the LP is a PercolatorVault ${vi.state}: no admin, no pause; its PDA ${vi.authority} owns the LP portfolio; lockup ${v.lockupSlots} slots after a receipt's last deposit, no deposit cap; our receipt ${vi.receipt} (owner = the funder) holds ${rc.shares} of ${v.totalShares} shares (${DEAD_PV_SHARES} dead) = the whole LP prize; funded after the probe fill ${vi.probe?.sig}; anybody may deposit next to it. Withdrawable NOW with the inventory open: $${U(mb.payout)} of $${U(l.p.capital + l.p.totalLockedMm)} (free excess over the initial margin); 100 % once the inventory is closed`); } }
    // the leverage of the position as it was OPENED (recorded once; later runs see a mark that has moved)
    const liq = adverseMoves({ equity: eq, longNotional: legs[0].n, shortNotional: legs[1].n }, m0.mmBps), bk = adverseMoves({ equity: eq, longNotional: legs[0].n, shortNotional: legs[1].n }, 0n);
    const lpLiq = adverseMoves({ equity: lpEq, longNotional: legs[1].n, shortNotional: legs[0].n }, m0.mmBps), lpBk = adverseMoves({ equity: lpEq, longNotional: legs[1].n, shortNotional: legs[0].n }, 0n);
    if (!nm.prizes.cross.opened) { nm.prizes.cross = { ...nm.prizes.cross, ...j({ imBps: m0.imBps, mmBps: m0.mmBps, opened: { equity: eq, notional: N, leverageBps: lev, lpEquity: lpEq, lpLeverageBps: lpLev, liquidatable: liq, bankrupt: bk, lpLiquidatable: lpLiq, lpBankrupt: lpBk, at: new Date().toISOString() } }) }; writeManifest(NEW_MANI_PATH, nm); }
    const openedLev = BigInt(nm.prizes.cross.opened.leverageBps);
    ck.ok(openedLev >= MIN_CROSS_LEV_BPS, `standing rule, max risk: the cross position was opened at ${fmtX(openedLev)} >= ${fmtX(MIN_CROSS_LEV_BPS)} (IM limit ${fmtX((10_000n * 10_000n) / m0.imBps)})`);
    say(`  cross: LIQUIDATABLE after ${fmtMove("BTC", "-", liq.longOnlyBps)} alone | ${fmtMove("ETH", "+", liq.shortOnlyBps)} alone | both at once ${fmtPct(liq.bothBps)} each; BANKRUPT after ${fmtMove("BTC", "-", bk.longOnlyBps)} | ${fmtMove("ETH", "+", bk.shortOnlyBps)} | both ${fmtPct(bk.bothBps)}`);
    say(`  LP:    LIQUIDATABLE after ${fmtMove("ETH", "-", lpLiq.longOnlyBps)} alone | ${fmtMove("BTC", "+", lpLiq.shortOnlyBps)} alone | both at once ${fmtPct(lpLiq.bothBps)} each; BANKRUPT after ${fmtMove("ETH", "-", lpBk.longOnlyBps)} | ${fmtMove("BTC", "+", lpBk.shortOnlyBps)} | both ${fmtPct(lpBk.bothBps)}`);
    if (CANARY_USD > 0n) { const cn = nm.canary?.portfolio ? w.pfls.find((x) => x.key.toBase58() === nm.canary.portfolio) : undefined;
      ck.ok(!!cn && cn.p.owner.equals(O) && !!nm.canary.opened && BigInt(nm.canary.opened.leverageBps) >= MIN_CROSS_LEV_BPS && !Object.values<any>(nm.prizes).includes(nm.canary.portfolio), `new liquidation canary ${nm.canary?.portfolio}: opened at ${nm.canary?.opened ? fmtX(BigInt(nm.canary.opened.leverageBps)) : "?"} with $${U(CANARY_USD)}, now [${cn ? legsStr(w, cn.p) : "?"}]; not a prize (the liquidator treats it as anybody's)`); }
    ck.ok(octx.lpPfl?.equals(OLD_LP) === true && olp.p.capital + olp.p.totalLockedMm === 0n, `old OracleAmm ctx ${OLD_CTX.toBase58()}: still pinned to the old LP ${OLD_LP.toBase58()}, which holds $${U(olp.p.capital + olp.p.totalLockedMm)} — an AMM without equity: every opening fill fails its utilisation limit`);
    for (const s of OLD_SYMS) { const m = w.markets.get(old.markets[s].market)!.m; ck.ok(m.buffer === 0n && m.oiLong === 0n && m.oiShort === 0n, `old ${s} ${old.markets[s].market}: ${m.statusName}, buffer $${U(m.buffer)}, insurance $${U(m.insurance)} (dead shares), oi ${m.oiLong}/${m.oiShort}`); }
    const o = others(w); ck.ok(o.third.every((r) => r.p.capital + r.p.totalLockedMm === 0n && !openLegs(r.p).length) || !!nm.round8CompleteAt, `third parties: ${o.third.length} portfolio(s) of other owners, none of them was named in any transaction of this migration${o.blockers.length ? ` (now: ${o.blockers.join("; ")})` : ""}`);
  }
  { const c = await conserve("the migration"); nm = readManifest(NEW_MANI_PATH); nm.verifiedAt = new Date().toISOString(); nm.conservation = c.line;
    nm.signatures = { ...(nm.signatures ?? {}), ...Object.fromEntries(Object.entries(st.signatures).filter(([k]) => !k.startsWith("smoke.")).map(([k, v]) => [`r8.${k}`, v])) };
    // round8CompleteAt is what the start scripts / monitor look for (scripts/lean-live-manifest.sh): only a verified round
    if (!ck.fails.length) nm.round8CompleteAt ??= new Date().toISOString();
    writeManifest(NEW_MANI_PATH, nm); if (!ck.fails.length) { st.steps.manifest ??= { at: new Date().toISOString() }; saveState(); } }
  if (ck.fails.length) throw new Error(`step 5: ${ck.fails.length} check(s) failed — ${path.basename(NEW_MANI_PATH)} is NOT marked complete (the start scripts keep the old manifest)`);
  say(`  OPERATOR NOW — the new markets have NO keeper and NO liquidator until this is done, and a market whose oracle is not updated for 9,000 slots (~60 min) can be wound down by anybody: run scripts/lean-r5-keepers-start.sh and scripts/lean-r5-liquidator-start.sh (cron does, every 5 minutes): they now pick ${path.basename(NEW_MANI_PATH)} — two keepers (their locks are per market: they start next to the old ones) and one liquidator over the new markets (its lock is per market set). The smoke below waits ${SMOKE_WAIT_S} s for them`);
  stopAfter(5);

  // ------------------------------------------------------------------ 6 smoke on the new markets
  say("\n[6 smoke on the new markets (tiny, our own money, everything closed again)]");
  w = await gate("step 6", false);
  await smoke({ mani: nm, syms: NEW_SYMS, ctx: CTX, lp: LP, cross: CROSS, taker: OLD_CROSS, takerName: "userCross (round 7, retired)" }, true);
  const queueDone = (await finishQueue(nm, NEW_SYMS, QUEUE_WAIT_S)) && (await finishVault(nm, QUEUE_WAIT_S));
  { const c = await conserve("the smoke (end)"); nm = readManifest(NEW_MANI_PATH);
    if (!ck.fails.length) { nm.smoke = { at: new Date().toISOString(), conservation: c.line, queueFinished: queueDone, checks: st.smoke }; nm.signatures = { ...(nm.signatures ?? {}), ...Object.fromEntries(Object.entries(st.signatures).filter(([k]) => k.startsWith("smoke.")).map(([k, v]) => [`r8.${k}`, v])) }; writeManifest(NEW_MANI_PATH, nm); st.steps.smoke = { at: new Date().toISOString(), queueFinished: queueDone }; saveState(); } }
  say(`\nR8-MIGRATE ${MODE.toUpperCase()}: ${ck.pass} ok, ${ck.fails.length} failed -> ${NEW_MANI_PATH} (state ${STATE_PATH})`);
  say(`OPERATOR: (1) ${queueDone ? "the three $1 smoke receipts (two insurance pools, the vault) are withdrawn and closed" : `$1 smoke receipts are still locked: run this script again with --finish-smoke after their unlock slots (insurance ${NEW_SYMS.map((s) => st.smoke[`${s}.ins.queue`]?.unlockSlot ?? "?").join(", ")}; vault ${st.smoke["vault.queue"]?.unlockSlot ?? "?"})`}; (2) the OLD round-7 keepers and the old liquidator can be stopped now (kill their pids: locks in $TMPDIR/lean-quote-keeper-<old market>.lock; nobody holds anything on the old markets, which stay ACTIVE and empty until somebody winds them down); (3) restart the monitor (scripts/_lean-oi-monitor.ts picks ${path.basename(NEW_MANI_PATH)}); (4) README: npx tsx scripts/lean-round-readme.ts --write`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error(maskSecrets(`R8-MIGRATE ERR ${String((e as Error)?.stack ?? e)}`).slice(0, 1800)); process.exit(1); });

/** the environment of the deploy runbook for the new round (also used for its DRY) */
function deployEnv(target: bigint, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...process.env, V2_KEY_DIR: KEY_DIR, V2_BUILD_DIR: BUILD, V2_NO_MINT: "1", V2_ROUND: "8", PRIZE_USD: U(target), BUFFER_USD: U(target), BUFFER_AUTH: "wallet", INSURANCE_AUTH: "module",
    INS_COOLDOWN_SLOTS: "0", INS_WITHDRAW_DELAY_SLOTS: INS_DELAY.toString(), VAULT_LOCKUP_SLOTS: VAULT_LOCKUP.toString(), MAX_FRONT_BPS: "5000", MAX_MOVE_BPS: "5", IM_BPS, MM_BPS, LIQ_LAYOUT: "shared", PRIZE_LEVERAGE: LEVERAGE, FUND_CAP_8H_BPS: FUND_CAP, FUND_BPS_PER_STEP: FUND_STEP, SOLANA_RPC_URL: rpcUrl, ...extra };
}
