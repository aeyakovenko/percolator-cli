/** ROUND 5 -> ROUND 6: take our money out of the four round-5 markets, wind them down, upgrade the insurance module IN
 *  PLACE to percolator-lean 8dc1bbe, and put the prizes on two NEW markets on the same Dex.
 *
 *    npx tsx scripts/lean-mainnet-r6-migrate.ts                 DRY (default): the MAINNET plan against the live state
 *                                                               (lean-mainnet-v2-funded.json). Reads and simulates only:
 *                                                               nothing is sent, no file is written, no key is persisted.
 *    R6_MANIFEST=<mirror.funded.json> R6_KEY_DIR=<its keys> npx tsx scripts/lean-mainnet-r6-migrate.ts --devnet [--wait]
 *                                                               the same steps EXECUTED on a devnet mirror
 *                                                               (scripts/lean-r6-devnet.sh)
 *    CONFIRM_MAINNET=yes npx tsx scripts/lean-mainnet-r6-migrate.ts --live [--wait]      MAINNET
 *    --wait        step 3: poll until the oracles are stale instead of printing the remaining wait and stopping
 *    --until=N     stop (exit 0) after step N (0..6)
 *
 *  WHY the old markets must die first. The 8dc1bbe module signs a Withdraw with ["ins_pool", market, cooldown, bump];
 *  the four live pools were created by 08abab6 as ["ins_pool", market]. After the upgrade no old pool can pay anybody,
 *  while a Deposit into one still lands as long as its market is ACTIVE (lean-devnet/8dc1bbe/README.md, proved on
 *  devnet). 8dc1bbe refuses a Deposit on any non-ACTIVE market. So: our receipts out, all four markets out of ACTIVE,
 *  no share but the dead ones left in any old pool — and only then the upgrade. The old markets have no admin: the only
 *  way out of ACTIVE is a stale oracle (9,000 slots without an update) -> StartWindDown (anyone).
 *
 *  Steps (recorded in the state file; every step also looks at the chain and skips what is done, so a stopped run is
 *  resumed by running it again). V == SPL == C + I + R + F + B is checked after every step:
 *    0 preflight   the 8dc1bbe build; the five programs on chain (code hash, upgrade authority, key files); every market
 *                  and pool of the Dex; a FULL scan of the module's receipts (ours only?); every portfolio (ours / third
 *                  party, legs, collateral); the keepers (lock files, pause file); the money; SOL.
 *    1 insurance   withdraw our receipts (cooldown 0)
 *    2 close       our prize pairs bilaterally (Pyth crank + Trade mode 1), settle pending gains, empty every flat
 *                  portfolio of ours (the AMM LP included; an LP that still holds inventory keeps max(110 % of its
 *                  notional, 3 x IM) until the wind-down has closed it)
 *    3 wind-down   REFUSES while a keeper of an old market runs (it names the pid and the pause file). Then: wait until
 *                  every old market's oracle is stale (any crank by anybody restarts that market's wait: its fee payer
 *                  is named), StartWindDown for all of them in ONE transaction, Op 13 per open leg (third parties'
 *                  included: permissionless, at the frozen mark, the long form with the sibling legs refreshed),
 *                  ResolveMarket, ClaimResolved for every pending gain (ours and third parties': it pays into THEIR
 *                  portfolio), then everything of ours out. The running liquidator (WINDDOWN_CLOSE=on) may do any of
 *                  this first: whatever is already done counts as done. Third-party portfolios are never signed for;
 *                  their WithdrawCollateral is simulated with THEIR owner at the end.
 *    4 upgrade     insurance_module only (core / adapter / reward module / matcher are byte-identical in 8dc1bbe).
 *                  GATE immediately before: no old market ACTIVE, no receipt of anybody with shares, every old pool at
 *                  its 1,000 dead shares. ExtendProgram (+10,240 B: the loader's minimum; the ELF is 432 B larger),
 *                  deploy, on-chain sha256 == the pinned 8dc1bbe ELF. Scan again: a share that slipped in between the
 *                  gate and the upgrade STOPS the run before any new pool exists (the way out is a rollback to the
 *                  08abab6 ELF, printed). Seal: a Deposit into each old pool must now fail 101.
 *    5 new markets TARGET = floor(recovered / 10) to the cent (recovered = the funder's USDC now - before step 1: no
 *                  USDC of the wallet's own is used). scripts/lean-v2-deploy.ts steps 3..7 with V2_REV=8dc1bbe on the
 *                  same program ids / Dex / portfolios: BTC + ETH, funding cap 5 bps / 8 h + adapter fundingBpsPerStep
 *                  1, maxFrontBps 5000, maxMove 5, IM 2000 / MM 1000, liqFee 50, 3-seed pool created in the
 *                  CreateMarket transaction (cooldown 0), the receipt signs its first deposit, bufferAuth = THE FUNDER
 *                  (owner decision 2026-12-08: the buffer stays withdrawable by us, op 25), a new OracleAmm ctx pinned
 *                  to the LP portfolio, prize pairs at 2x.
 *    6 manifest    R6_NEW_MANIFEST (lean-mainnet-v3.json): round 6, the two new markets under `markets`, the four old
 *                  ones under `resolvedMarkets` (no keeper / liquidator / monitor reads them). Verification incl. an
 *                  op-25 WithdrawBuffer simulated OK for the funder and 102 for anybody else.
 *  NOT done here: no keeper, liquidator or monitor is stopped or started (the commands are printed).
 *
 *  Env: R6_MANIFEST, R6_KEY_DIR, R6_NEW_MANIFEST, R6_STATE, R6_KEEPERS_PAUSE (~/.lean-r5-keepers.pause),
 *  R6_LIQUIDATOR_PAUSE (~/.lean-r5-liquidator.pause), R6_LOCK_DIR ($TMPDIR), TARGET_USD (override), FUND_CAP_8H_BPS,
 *  FUND_BPS_PER_STEP, V2_BUILD_DIR, SOLANA_CLI, SOLANA_RPC_URL. No secret is printed: keypairs are only loaded, RPC keys
 *  are masked. */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction, NATIVE_MINT } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  LEAN_ABI, V2_CODE_BY_REV, V2_PROGRAMS, type V2Program, assertCluster, maskSecrets, manifestAbi, PORTFOLIO_SIZE, REWARD_CFG_SIZE, TRADE_MODE, SIDE, STATUS, POS_SCALE,
  trade, withLegRefresh, refreshLeg, refreshLegProbe, withdrawCollateral, depositCollateral, withdrawBuffer, snapshotDex, deriveDexVault, deriveInsPool, insWithdraw, insDeposit, parseInsPool,
  insModuleWithdrawReadyAt, insShareValue, discoverModuleInsReceipts, MODULE_INS_RECEIPT_SIZE, INS_POOL_MIN_RENT_LAMPORTS, DEAD_INS_SHARES, parseMarket, parsePortfolio, parseAdapterConfig, parseOracleAmmCtx, parseDex,
  startWindDown, clearDeadLeg, resolveMarket, claimResolved, marketState, portfolioState, planWindDown, simWindDownCloseBundle, planResolvedClaims, windDownTiming, slotsToSeconds, notionalAtMark, withdrawable, unsettledPnl,
  upgradeGate, sealBroken, r6Target, keeperGate, lpKeepWhileOpen, potNextStep, potPlan, potAnswer,
  rewardStartEpoch, rewardSubmitBid, rewardSettleEpoch, rewardClaimQuote, parseRewardCfg, parseEpochState, discoverBidReceipts, EPOCH_SIZE, BIDDER_SIZE, EPOCH_RENT_LAMPORTS, BID_RECEIPT_RENT_LAMPORTS,
  rewardPayout, quoteValueInTarget, targetValueUsd, fetchHermesLatest, PYTH_SOL_USD_FEED_ID,
  type ClusterName, type VaultAccounts, type Portfolio, type Market, type MktState, type PflState, type OldPoolView, type ReceiptView,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, Checks, conservation, programCodeHash, parseUsd, sleep, detectV2Rev, errName } from "./_r4-eth-lib.js";
import { pythCranker, simulate as simulateOnce } from "./_r5-lib.js";
/** a simulation whose blockhash the RPC node does not know yet says nothing about the program: ask again */
const simulate: typeof simulateOnce = async (...a) => { let r = await simulateOnce(...a); for (let i = 0; i < 4 && /BlockhashNotFound/.test(r.name); i++) { await new Promise((res) => setTimeout(res, 800)); r = await simulateOnce(...a); } return r; };

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const LIVE = argv.includes("--live"), DEVNET = argv.includes("--devnet"), WAIT = argv.includes("--wait"), NO_POTS = argv.includes("--no-pots"), POTS_ONLY = argv.includes("--pots-only");
const UNTIL = Number(argv.find((a) => a.startsWith("--until="))?.slice(8) ?? "6");
for (const a of argv) if (!["--live", "--devnet", "--wait", "--no-pots", "--pots-only"].includes(a) && !a.startsWith("--until=")) throw new Error(`unknown argument ${a}`);
if (!Number.isInteger(UNTIL) || UNTIL < 0 || UNTIL > 6) throw new Error("--until must be 0..6");
if (LIVE && DEVNET) throw new Error("pass either --devnet or --live");
const MODE: "dry" | "devnet" | "live" = LIVE ? "live" : DEVNET ? "devnet" : "dry";
const EXEC = MODE !== "dry";
const CLUSTER: ClusterName = DEVNET ? "devnet" : "mainnet";
if (LIVE && process.env.CONFIRM_MAINNET !== "yes") throw new Error("--live sends MAINNET transactions: set CONFIRM_MAINNET=yes");
if (DEVNET && (!process.env.R6_MANIFEST || !process.env.R6_KEY_DIR || !process.env.R6_NEW_MANIFEST)) throw new Error("--devnet needs R6_MANIFEST (the mirror's manifest), R6_KEY_DIR (its key directory) and R6_NEW_MANIFEST");
const MANI_PATH = process.env.R6_MANIFEST ?? `${REPO}/lean-mainnet-v2-funded.json`;
const KEY_DIR = process.env.R6_KEY_DIR ?? `${HOME}/.config/solana/lean-v2`;
const NEW_MANI_PATH = process.env.R6_NEW_MANIFEST ?? `${REPO}/lean-mainnet-v3.json`;
const STATE_PATH = process.env.R6_STATE ?? NEW_MANI_PATH.replace(/\.json$/, ".migrate-state.json");
if (path.resolve(NEW_MANI_PATH) === path.resolve(MANI_PATH)) throw new Error("R6_NEW_MANIFEST must not be the round-5 manifest (it is never rewritten)");
const BUILD = process.env.V2_BUILD_DIR ?? "/home/ubuntu/build-tree/8dc1bbe/0bf0352/percolator-lean/build";
const BUILD_OLD = "/home/ubuntu/build-tree/08abab6/0bf0352/percolator-lean/build";
const SOLANA_CLI = process.env.SOLANA_CLI ?? `${HOME}/.local/agave-latest/bin/solana`;
const FUNDER_KEY = `${HOME}/.config/solana/id.json`;
const KEEPERS_PAUSE = process.env.R6_KEEPERS_PAUSE ?? `${HOME}/.lean-r5-keepers.pause`;
const LIQ_PAUSE = process.env.R6_LIQUIDATOR_PAUSE ?? `${HOME}/.lean-r5-liquidator.pause`;
const LOCK_DIR = process.env.R6_LOCK_DIR ?? os.tmpdir();
const rpcUrl = process.env.SOLANA_RPC_URL ?? `https://${CLUSTER}.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = makeConn(rpcUrl);
const funder = loadKp(FUNDER_KEY), O = funder.publicKey;
const FUND_CAP = process.env.FUND_CAP_8H_BPS ?? "5", FUND_STEP = process.env.FUND_BPS_PER_STEP ?? "1";
const NEW = V2_CODE_BY_REV["8dc1bbe"], OLD = V2_CODE_BY_REV["08abab6"];
const V2 = LEAN_ABI.v2;
/** the loader refuses an ExtendProgram of less than 10,240 bytes (unless it reaches the maximum size) */
const MIN_EXTEND = 10_240;
const NEW_SYMS = ["BTC", "ETH"] as const;

const ck = new Checks();
const say = (l: string) => console.log(maskSecrets(l));
const sol = (lamports: number | bigint) => (Number(lamports) / 1e9).toFixed(5);
const sha256File = (p: string) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const rent = (n: number) => conn.getMinimumBalanceForRentExemption(n);
const short = (k: PublicKey | string) => `${String(k).slice(0, 8)}…`;
const fmtDur = (sec: number) => (sec >= 3600 ? `${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min` : sec >= 60 ? `${Math.floor(sec / 60)} min ${sec % 60} s` : `${sec} s`);
const old = readManifest(MANI_PATH);
if (manifestAbi(old) !== "v2") throw new Error(`${MANI_PATH} is not a v2 manifest`);
if ((String(old.cluster ?? "mainnet").startsWith("devnet") ? "devnet" : "mainnet") !== CLUSTER) throw new Error(`${MANI_PATH} is a ${old.cluster} manifest, this run is ${CLUSTER}`);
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
const P = new PublicKey(old.percolator), ADP = new PublicKey(old.oracleAdapter), INSM = new PublicKey(old.insuranceModule), DEX = new PublicKey(old.dex);
const MINT = new PublicKey(old.usdc);
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const LP = new PublicKey(old.prizes.ammLp);
const PRIZE_NAMES = ["btcLong", "btcShort", "ethLong", "ethShort"] as const;
const LIQ_OWNER: string | undefined = old.liquidator?.owner;
/** keys that are OURS: the funder (signs here) and the liquidator key (its takeover portfolio is left exactly as it is) */
const OURS = new Set<string>([O.toBase58(), ...(LIQ_OWNER ? [LIQ_OWNER] : [])]);
const OLD_SYMS = Object.keys(old.markets) as string[];
const oldKey = (s: string) => new PublicKey(old.markets[s].market);
const symOf = new Map<string, string>(OLD_SYMS.map((s) => [old.markets[s].market, s]));
const names = new Map<string, string>();
for (const n of PRIZE_NAMES) names.set(old.prizes[n], n);
names.set(old.prizes.ammLp, "ammLp");
for (const [k, v] of Object.entries<string>(old.liquidator?.portfolios ?? {})) names.set(v, `liquidator.${k}`);
const tokenBal = (k: PublicKey) => conn.getTokenAccountBalance(k).then((b) => BigInt(b.value.amount)).catch(() => 0n);
const openLegsOf = (p: Portfolio) => p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
const conserve = async (what: string) => { const c = await conservation(conn, P, DEX); ck.ok(c.ok, `conservation after ${what}: V == SPL == C + I + R + F + B ${c.line}`); return c; };
const stopAfter = (n: number) => { if (EXEC && UNTIL === n) { say(`\nR6-MIGRATE ${MODE.toUpperCase()}: stopped after step ${n} (--until=${n}): ${ck.pass} ok, ${ck.fails.length} failed (state ${STATE_PATH})`); process.exit(ck.fails.length ? 1 : 0); } };
async function msPerSlot(): Promise<number> {
  try { const xs = await conn.getRecentPerformanceSamples(30); const sl = xs.reduce((a, x) => a + x.numSlots, 0), sec = xs.reduce((a, x) => a + x.samplePeriodSecs, 0); return sl > 0 ? (sec * 1000) / sl : 400; } catch { return 400; }
}
async function getMany(keys: PublicKey[]) { const out: (Buffer | null)[] = []; for (let i = 0; i < keys.length; i += 90) out.push(...(await conn.getMultipleAccountsInfo(keys.slice(i, i + 90), "confirmed")).map((a) => (a ? Buffer.from(a.data) : null))); return out; }

interface PRow { key: PublicKey; p: Portfolio; raw: Buffer; ours: boolean; signable: boolean; name: string }
interface World { slot: bigint; markets: Map<string, { key: PublicKey; m: Market; raw: Buffer; sym: string }>; pfls: PRow[]; mkState: Map<string, MktState>; pflState: PflState[]; unknownMarkets: string[] }
/** every market and portfolio of the Dex, parsed AND raw (the wind-down planner works on the raw layouts) */
async function world(): Promise<World> {
  const snap = await snapshotDex(conn, P, DEX), slot = BigInt(await conn.getSlot("confirmed"));
  const mKeys = snap.markets.map((m) => m.address), pKeys = snap.portfolios.map((p) => p.address);
  const raws = await getMany([...mKeys, ...pKeys]);
  const markets: World["markets"] = new Map(), mkState = new Map<string, MktState>(), unknownMarkets: string[] = [];
  mKeys.forEach((k, i) => { const b = raws[i]!; const s = symOf.get(k.toBase58()); if (!s) unknownMarkets.push(k.toBase58()); markets.set(k.toBase58(), { key: k, m: parseMarket(b), raw: b, sym: s ?? short(k) }); mkState.set(k.toBase58(), marketState(k, b)); });
  const pfls: PRow[] = [], pflState: PflState[] = [];
  pKeys.forEach((k, i) => { const b = raws[mKeys.length + i]; if (!b) return; const p = parsePortfolio(b), o = p.owner.toBase58(); pfls.push({ key: k, p, raw: b, ours: OURS.has(o), signable: p.owner.equals(O), name: names.get(k.toBase58()) ?? (OURS.has(o) ? "(ours, unnamed)" : "third party") }); pflState.push(portfolioState(k, b)); });
  return { slot, markets, pfls, mkState, pflState, unknownMarkets };
}
/** unsettled PnL of a portfolio's open legs at the present K of their markets (the liquidator's settlement model) */
const pendingOf = (w: World, key: PublicKey) => (w.pflState.find((x) => x.key === key.toBase58())?.legs ?? []).filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n).reduce((a, l) => { const m = w.mkState.get(l.market); return m ? a + unsettledPnl(m, l) : a; }, 0n);
const legsStr = (w: World, p: Portfolio) => openLegsOf(p).map((l) => `${l.side === SIDE.LONG ? "LONG" : "SHORT"} ${l.rawBasis}@${w.markets.get(l.market.toBase58())?.sym ?? l.marketId}`).join(", ") || "flat";

interface PoolRow { sym: string; market: PublicKey; pool: PublicKey; totalShares: bigint; cooldown: bigint; twoSeed: boolean }
async function pools(w: World): Promise<{ rows: PoolRow[]; views: OldPoolView[]; receipts: (ReceiptView & { key: PublicKey; ours: boolean; sym: string })[] }> {
  const rows: PoolRow[] = [], views: OldPoolView[] = [];
  for (const s of OLD_SYMS) {
    const mk = w.markets.get(old.markets[s].market); if (!mk) throw new Error(`${s}: market ${old.markets[s].market} not found on the Dex`);
    const pool = mk.m.insuranceAuth; if (!pool) throw new Error(`${s}: the market has no insuranceAuth`);
    const pb = await acct(conn, pool); if (!pb) throw new Error(`${s}: pool ${pool.toBase58()} not found`);
    const pl = parseInsPool(pb);
    rows.push({ sym: s, market: mk.key, pool, totalShares: pl.totalShares, cooldown: pl.cooldownSlots, twoSeed: deriveInsPool(INSM, mk.key)[0].equals(pool) });
    views.push({ symbol: s, marketStatus: mk.m.status, poolTotalShares: pl.totalShares, insFronted: mk.m.insFronted });
  }
  const poolSym = new Map(rows.map((r) => [r.pool.toBase58(), r.sym]));
  const receipts = (await discoverModuleInsReceipts(conn, INSM)).map((r) => ({ key: r.address, address: r.address.toBase58(), pool: r.data.pool.toBase58(), owner: r.data.owner.toBase58(), shares: r.data.shares, ours: OURS.has(r.data.owner.toBase58()), sym: poolSym.get(r.data.pool.toBase58()) ?? "?" }))
    // receipts of the OLD pools only: a round-6 (3-seed) pool of a resumed run is payable and none of this script's business
    .filter((r) => poolSym.has(r.pool));
  return { rows, views, receipts };
}

function keepersNow() {
  const pidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } };
  const rows = OLD_SYMS.map((s) => {
    const market = old.markets[s].market, f = path.join(LOCK_DIR, `lean-quote-keeper-${market}.lock`);
    let pid: number | null = null;
    if (fs.existsSync(f)) { const n = Number(fs.readFileSync(f, "utf8").trim().split(/\s+/)[0]); pid = Number.isInteger(n) && n > 0 ? n : null; }
    return { symbol: s, market, lockPid: pid, lockAlive: pid !== null && pidAlive(pid) };
  });
  return { rows, pause: fs.existsSync(KEEPERS_PAUSE), problems: keeperGate(rows, KEEPERS_PAUSE, fs.existsSync(KEEPERS_PAUSE), LOCK_DIR) };
}
/** fee payer of the newest transaction that touched `market` (the crank that moved lastOracleSlot) */
async function lastToucher(market: PublicKey): Promise<string> {
  try {
    const sigs = await conn.getSignaturesForAddress(market, { limit: 1 }, "confirmed");
    if (!sigs.length) return "unknown";
    const tx = await conn.getTransaction(sigs[0].signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    const k = tx?.transaction.message.getAccountKeys().get(0)?.toBase58() ?? "unknown";
    return `${k}${k === O.toBase58() ? " (OUR funder key: this script's own crank, or a process of ours)" : OURS.has(k) ? " (OUR liquidator key)" : " (NOT the funder / liquidator key: a keeper fee payer of ours, or a third party)"} in ${sigs[0].signature}`;
  } catch { return "unknown"; }
}

// ------------------------------------------------------------------ 3b the old markets' reward pots
/** A RESOLVED market's buffer (bufferAuth zero) is swept into its reward pot; the reward module auctions the pot for
 *  wSOL that is burned: payout = Q x b / (B + Bvirt), Bvirt = ceil(Q x reserveRate / 1e6). An epoch nobody bids in
 *  halves the rate (floor 1e3) and rolls the pot over. So: empty epochs until one more would cost more than it gains,
 *  then the bid that maximises (USDC back - wSOL burned): b* = sqrt(V x L) - L, V = the pot in lamports at Pyth
 *  SOL/USD, L = Bvirt + everybody else's bids. b* + L <= V: we never pay more than the pot is worth. Anybody may bid
 *  in any epoch — also in the ones we start "empty": every epoch is watched and answered with the same b*.
 *  Resumable from chain state alone (cfg.activeEpochAcc, our BidReceipts). The bidder is the funder key. */
const RM = new PublicKey(old.rewardModule);
const WSOL_ATA = getAssociatedTokenAddressSync(NATIVE_MINT, O);
/** step 3b never takes the funder below this (steps 4-5 need ~0.25 SOL: extend rent, a transient deploy buffer, new accounts) … */
const POTS_SOL_FLOOR = BigInt(Math.round(Number(process.env.R6_POTS_SOL_FLOOR ?? "1") * 1e9));
/** … and never burns more wSOL than this in one run, however contested the auctions get (uncontested: ~0.33 SOL for all four pots) */
const POTS_MAX_BURN = BigInt(Math.round(Number(process.env.R6_POTS_MAX_SOL ?? "5") * 1e9));
let potsBurned = 0n;
/** may `amount` lamports be bid now? (the wallet's floor and the run's burn cap) */
async function potBudget(amount: bigint): Promise<string | null> {
  if (potsBurned + amount > POTS_MAX_BURN) return `the run's burn cap R6_POTS_MAX_SOL ${(Number(POTS_MAX_BURN) / 1e9).toFixed(2)} SOL (burned so far ${(Number(potsBurned) / 1e9).toFixed(4)})`;
  const bal = BigInt(await conn.getBalance(O));
  if (bal < amount + POTS_SOL_FLOOR + 10_000_000n) return `the funder's SOL floor R6_POTS_SOL_FLOOR ${(Number(POTS_SOL_FLOOR) / 1e9).toFixed(2)} (balance ${(Number(bal) / 1e9).toFixed(4)})`;
  return null;
}
const EPOCH_COST = BigInt(EPOCH_RENT_LAMPORTS) + 20_000n;   // the EpochState rent (never refunded) + the start / settle / claim fees
async function solUsd(): Promise<number> {
  if (process.env.SOL_PRICE_USD && DEVNET) return Number(process.env.SOL_PRICE_USD);   // a fixed price is a devnet test aid: never on mainnet
  let key: string | undefined;
  try { key = fs.readFileSync(process.env.PYTH_KEY_FILE ?? `${HOME}/.pyth`, "utf8").replace(/\s/g, "") || undefined; } catch { key = undefined; }
  const { update } = await fetchHermesLatest([PYTH_SOL_USD_FEED_ID], { apiKey: key, timeoutMs: 5_000 });
  const u = update.updates[0];
  if (u.priceE6 === null || u.priceE6 <= 0n || Date.now() / 1000 - Number(u.publishTime) > 60) throw new Error("no fresh Pyth SOL/USD price: not bidding");
  const usd = Number(u.priceE6) / 1e6;
  if (!(usd >= 1 && usd <= 100_000)) throw new Error(`SOL/USD ${usd} outside the sanity band`);
  return usd;
}
interface PotResult { sym: string; pot0: bigint; recovered: bigint; burned: bigint; epochs: number; rivalBids: bigint; left: bigint; rate: bigint }
async function sweepPot(s: string): Promise<PotResult> {
  const e = old.markets[s], cfgPk = new PublicKey(e.rewardCfg), market = new PublicKey(e.market);
  const res: PotResult = { sym: s, pot0: 0n, recovered: 0n, burned: 0n, epochs: 0, rivalBids: 0n, left: 0n, rate: 0n };
  const readCfg = async () => parseRewardCfg((await acct(conn, cfgPk))!);
  const bidIxs = (cfg: ReturnType<typeof parseRewardCfg>, epochAcc: PublicKey, amount: bigint, rk: Keypair) => [
    createAssociatedTokenAccountIdempotentInstruction(O, WSOL_ATA, O, NATIVE_MINT), SystemProgram.transfer({ fromPubkey: O, toPubkey: WSOL_ATA, lamports: amount }), createSyncNativeInstruction(WSOL_ATA),
    SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rk.publicKey, lamports: BID_RECEIPT_RENT_LAMPORTS, space: BIDDER_SIZE, programId: RM }),
    rewardSubmitBid(RM, { cfg: cfgPk, epochAcc, bidReceipt: rk.publicKey, bidder: O, bidderTargetTok: WSOL_ATA, targetEscrow: cfg.targetEscrow, targetMint: cfg.targetMint, amount, targetTokProg: cfg.targetTokProg })];
  /** watch an active epoch to its end (answering other people's bids), settle it, claim what is ours */
  const ourReceipts = async (epochAcc: PublicKey, atLeast: bigint) => {
    // the receipt scan is an index query: it can lag the transaction that created the receipt
    for (let i = 0; ; i++) { const rs = await discoverBidReceipts(conn, RM, { bidder: O, epochAcc }); if (rs.reduce((a, r) => a + r.data.amount, 0n) >= atLeast || i >= 12) return rs; await sleep(1500); }
  };
  /** `sent`: what THIS run just bid into the epoch (known from its own transaction); undefined on a resumed epoch (then scanned) */
  const runEpoch = async (epochAcc: PublicKey, sent?: bigint) => {
    let ours = sent ?? (await ourReceipts(epochAcc, 1n)).reduce((a, r) => a + r.data.amount, 0n), seenRivals = -1n;
    for (;;) {
      const ep = parseEpochState((await acct(conn, epochAcc))!), slot = BigInt(await conn.getSlot("confirmed"));
      if (ep.settled || slot >= ep.endSlot) break;
      const rivals = ep.totalBids - ours;
      if (rivals > 0n && rivals !== seenRivals && ep.endSlot - slot >= 3n) {
        seenRivals = rivals;
        const cfgNow = await readCfg();
        // answer only when that nets more than letting the epoch settle and sweeping the rollover (src/lean/r6-plan.ts potAnswer)
        const a = potAnswer({ quotePot: ep.quotePot, virtBids: ep.virtBids, ours, rivals, rateE6: cfgNow.reserveRateE6, minBatchQuote: cfgNow.minBatchQuote, targetUsd: await solUsd(), epochCost: EPOCH_COST });
        const no = a.add >= 10_000n ? await potBudget(a.add) : null;
        if (a.add < 10_000n || no) say(`    ${s} epoch ${ep.epochId}: SOMEBODY ELSE bid ${rivals} lamports (Bvirt ${ep.virtBids}, ours ${ours}) — NOT answered: ${no ?? a.why}`);
        else {
          const rk = Keypair.generate();
          try {
            await send(`${s}.pot.answer.${ep.epochId}.${ours}`, bidIxs(cfgNow, epochAcc, a.add, rk), [rk]); ours += a.add; res.burned += a.add; potsBurned += a.add;
            say(`    ${s} epoch ${ep.epochId}: SOMEBODY ELSE bid ${rivals} lamports — answered with +${a.add} (ours ${ours}; b* against Bvirt ${ep.virtBids} + theirs; ${a.why})`);
          } catch (err) { say(`    ${s} epoch ${ep.epochId}: the answering bid failed (${errName(err)})`); }
        }
      }
      await sleep(1500);
    }
    let cfg = await readCfg(), ep = parseEpochState((await acct(conn, epochAcc))!);
    if (!ep.settled) {
      try { await send(`${s}.pot.settle.${ep.epochId}`, [rewardSettleEpoch(RM, { cfg: cfgPk, epochAcc, targetEscrow: cfg.targetEscrow, targetMint: cfg.targetMint, burnSink: cfg.burnSinkTok, burnMode: cfg.burnMode as 0 | 1, targetTokProg: cfg.targetTokProg })]); }
      catch (err) { say(`    ${s} epoch ${ep.epochId}: SettleEpoch failed (${errName(err)}) — somebody else may have settled it`); await sleep(1500); }
      ep = parseEpochState((await acct(conn, epochAcc))!); cfg = await readCfg();
    }
    if (!ep.settled) throw new Error(`${s}: epoch ${epochAcc.toBase58()} is over but not settled`);
    const rivals = ep.totalBids - ours;
    if (rivals > 0n) res.rivalBids += rivals;
    let got = 0n;
    const mine = await ourReceipts(epochAcc, ours);
    if (mine.reduce((a, r) => a + r.data.amount, 0n) < ours) say(`    ${s} epoch ${ep.epochId}: the receipt scan shows less than the ${ours} lamports we bid — the final pass claims what is missing`);
    for (const r of mine) {
      await send(`${s}.pot.claim.${ep.epochId}.${r.address.toBase58().slice(0, 6)}`, [rewardClaimQuote(RM, { cfg: cfgPk, epochAcc, bidReceipt: r.address, bidder: O, quoteVault: cfg.quoteVault, bidderQuoteTok: fTok, quoteMint: cfg.quoteMint })]);
      got += rewardPayout(ep.quotePot, r.data.amount, ep.totalBids, ep.virtBids);
    }
    res.recovered += got;
    say(`  ${s} epoch ${ep.epochId}: pot $${U(ep.quotePot)}, Bvirt ${ep.virtBids}, bids ${ep.totalBids} lamports (ours ${ours}${rivals > 0n ? `, OTHERS ${rivals}: they take $${U(rewardPayout(ep.quotePot, rivals, ep.totalBids, ep.virtBids))}` : ""}) -> paid $${U(ep.quotePaid)}, to us $${U(got)}; rolls over $${U(ep.quotePot - ep.quotePaid)}; reserve rate now ${cfg.reserveRateE6}`);
  };
  for (let guard = 0; guard < 80; guard++) {
    const cfg = await readCfg(), m = parseMarket((await acct(conn, market))!);
    res.rate = cfg.reserveRateE6;
    if (cfg.activeQuote > 0n && cfg.activeEpochAcc) { await runEpoch(cfg.activeEpochAcc); continue; }
    const pot = cfg.rolloverQuote + m.rewardAccrued;
    if (guard === 0) res.pot0 = pot;
    res.left = pot;
    const px = await solUsd(), step = potNextStep({ pot, rateE6: cfg.reserveRateE6, minBatchQuote: cfg.minBatchQuote, targetUsd: px, epochCost: EPOCH_COST });
    if (step.action === "stop") { say(`  ${s}: pot $${U(pot)} at reserve rate ${cfg.reserveRateE6}: STOP — ${step.why}`); break; }
    { const no = await potBudget(step.action === "bid" ? step.bid : 0n); if (no) { say(`  ${s}: pot $${U(pot)} at reserve rate ${cfg.reserveRateE6}: STOP — ${no}; the pot stays where it is (--pots-only later)`); break; } }
    const epochKp = Keypair.generate(), rk = Keypair.generate();
    const ixs: TransactionInstruction[] = [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: epochKp.publicKey, lamports: EPOCH_RENT_LAMPORTS, space: EPOCH_SIZE, programId: RM }),
      rewardStartEpoch(RM, { cfg: cfgPk, epochAcc: epochKp.publicKey, dex: DEX, market, quoteMint: cfg.quoteMint, dexVault: VA.vault, quoteVault: cfg.quoteVault, percolator: P })];
    // the bid goes in WITH the start: nobody sees this epoch without it
    if (step.action === "bid") ixs.push(...bidIxs(cfg, epochKp.publicKey, step.bid, rk));
    say(`  ${s}: pot $${U(pot)} (worth ${(Number(quoteValueInTarget(pot, 6, 9, px)) / 1e9).toFixed(5)} SOL at $${px.toFixed(2)}), reserve rate ${cfg.reserveRateE6} -> ${step.action === "bid" ? `BID ${step.bid} lamports ($${targetValueUsd(step.bid, 9, px).toFixed(4)}) against Bvirt ${step.virtBids}: expects $${U(step.payout)}` : `EMPTY epoch (${step.why})`}`);
    await send(`${s}.pot.${step.action}.${guard}`, ixs, step.action === "bid" ? [epochKp, rk] : [epochKp], 400_000);
    res.epochs++; if (step.action === "bid") { res.burned += step.bid; potsBurned += step.bid; }
    await runEpoch(epochKp.publicKey, step.action === "bid" ? step.bid : 0n);
  }
  return res;
}
async function sweepPots(): Promise<void> {
  say("\n[3b the old markets' reward pots: empty epochs down the reserve rate, then the max-net bid]");
  const px = await solUsd(), sol0 = await conn.getBalance(O);
  for (const s of OLD_SYMS) { const m = parseMarket((await acct(conn, oldKey(s)))!); if (m.status !== STATUS.RESOLVED) throw new Error(`${s} is ${m.statusName}: its buffer is not in the reward pot yet`); }
  const out = await Promise.all(OLD_SYMS.map((s) => sweepPot(s).catch((e) => { say(`  ${s}: pot sweep stopped (${maskSecrets(String((e as Error)?.message ?? e)).slice(0, 300)}) — run again to resume`); return null; })));
  let rec = 0n, burn = 0n, ep = 0;
  for (const r of out) {
    if (!r) { ck.ok(false, "a pot sweep did not finish"); continue; }
    const rentL = BigInt(r.epochs) * EPOCH_COST, net = Number(r.recovered) / 1e6 - targetValueUsd(r.burned + rentL, 9, px);
    rec += r.recovered; burn += r.burned; ep += r.epochs;
    ck.ok(true, `${r.sym} pot $${U(r.pot0)}: recovered $${U(r.recovered)} (${r.pot0 > 0n ? (Number((r.recovered * 10_000n) / r.pot0) / 100).toFixed(2) : "0"}%), burned ${(Number(r.burned) / 1e9).toFixed(6)} wSOL ($${targetValueUsd(r.burned, 9, px).toFixed(2)}), ${r.epochs} epoch(s) = ${(Number(rentL) / 1e9).toFixed(5)} SOL of rent + fees ($${targetValueUsd(rentL, 9, px).toFixed(2)}), NET $${net.toFixed(2)}; left in the pot $${U(r.left)} (reserve rate ${r.rate})${r.rivalBids > 0n ? `; OTHER bidders put in ${r.rivalBids} lamports` : ""}`);
    const prev = st.pots?.[r.sym];
    st.pots = { ...(st.pots ?? {}), [r.sym]: { pot0: (prev?.pot0 ?? r.pot0).toString(), recovered: (BigInt(prev?.recovered ?? 0) + r.recovered).toString(), burned: (BigInt(prev?.burned ?? 0) + r.burned).toString(), epochs: (prev?.epochs ?? 0) + r.epochs, left: r.left.toString(), solUsd: px, at: new Date().toISOString() } }; saveState();
  }
  // final pass: every BidReceipt of ours on the old markets' reward cfgs must be claimed before step 5 fixes TARGET
  const cfgSet = new Map(OLD_SYMS.map((s) => [old.markets[s].rewardCfg as string, s]));
  let unclaimed = 0;
  for (let pass = 0; pass < 3; pass++) {
    unclaimed = 0;
    for (const r of await discoverBidReceipts(conn, RM, { bidder: O })) {
      const s = cfgSet.get(r.data.cfg.toBase58()); if (!s || r.data.amount === 0n) continue;
      const ep = parseEpochState((await acct(conn, r.data.epochAcc))!), cfg = parseRewardCfg((await acct(conn, r.data.cfg))!);
      if (!ep.settled) { unclaimed++; continue; }
      try { await send(`${s}.pot.claim-late.${r.address.toBase58().slice(0, 6)}`, [rewardClaimQuote(RM, { cfg: r.data.cfg, epochAcc: r.data.epochAcc, bidReceipt: r.address, bidder: O, quoteVault: cfg.quoteVault, bidderQuoteTok: fTok, quoteMint: cfg.quoteMint })]); const pay = rewardPayout(ep.quotePot, r.data.amount, ep.totalBids, ep.virtBids); rec += pay; say(`  ${s}: late claim of receipt ${r.address.toBase58()}: $${U(pay)}`); }
      catch (e) { unclaimed++; say(`  ${s}: claim of ${r.address.toBase58()} failed (${errName(e)})`); }
    }
    if (!unclaimed) break; await sleep(3000);
  }
  ck.ok(unclaimed === 0, `every bid receipt of ours on the old reward cfgs is claimed (${unclaimed} left)`);
  const sol1 = await conn.getBalance(O);
  say(`  pots in total: recovered $${U(rec)} for ${(Number(burn) / 1e9).toFixed(6)} wSOL burned ($${targetValueUsd(burn, 9, px).toFixed(2)}) and ${ep} epochs; the funder's SOL went ${sol(sol0)} -> ${sol(sol1)} (SOL/USD $${px.toFixed(2)})`);
  await conserve("the reward-pot auctions");
}

/** STANDING RULE (owner, 2026-12-08): Market.bufferAuth of every round-6 market is the funder key and stays a key we
 *  hold — so the buffers can be withdrawn at the next migration. bufferAuth is frozen at CreateMarket (no instruction
 *  changes it), so the only place it can go wrong is the creation: checked on chain right after it and on every run. */
async function assertBufferAuth(when: string): Promise<void> {
  if (!fs.existsSync(NEW_MANI_PATH)) return;
  const nm = readManifest(NEW_MANI_PATH);
  for (const [s, e] of Object.entries<any>(nm.markets ?? {})) {
    const b = e?.market ? await acct(conn, new PublicKey(e.market)) : null; if (!b) continue;
    const m = parseMarket(b);
    ck.ok(m.bufferAuth?.equals(O) === true && funder.publicKey.equals(O), `bufferAuth ${when}: new ${s} ${e.market} bufferAuth = ${m.bufferAuth?.toBase58() ?? "ZERO"} ${m.bufferAuth?.equals(O) ? `== the funder (the key in ${FUNDER_KEY}, loaded by this run): the buffer stays withdrawable by us` : "!= the funder — THIS BUFFER IS NOT OURS TO WITHDRAW"}`);
    if (!m.bufferAuth?.equals(O)) throw new Error(`new market ${s} ${e.market} was created with bufferAuth ${m.bufferAuth?.toBase58() ?? "zero"}: STOP — do not fund it further`);
  }
}

(async () => {
  await assertCluster(conn, CLUSTER);
  if (POTS_ONLY) { if (!EXEC) throw new Error("--pots-only needs --devnet or --live"); await sweepPots(); say(`\nR6-MIGRATE ${MODE.toUpperCase()} --pots-only: ${ck.pass} ok, ${ck.fails.length} failed`); process.exit(ck.fails.length ? 1 : 0); }
  say(`round 5 -> round 6 (8dc1bbe insurance module, new markets) — ${MODE === "dry" ? "DRY RUN (mainnet plan; nothing is sent, nothing is written)" : MODE === "devnet" ? "DEVNET (executing)" : "MAINNET LIVE"}`);
  say(`round-5 manifest ${MANI_PATH} (commit ${old.commit}) | new manifest ${NEW_MANI_PATH}${EXEC ? "" : " (not written in DRY)"} | keys ${KEY_DIR} | funder / upgrade authority ${O.toBase58()}`);
  if (EXEC && path.resolve(REPO) !== "/home/ubuntu/percolator-cli" && LIVE) say(`  WARNING: this checkout is ${REPO}. cron starts the keepers / liquidator from /home/ubuntu/percolator-cli: ${path.basename(NEW_MANI_PATH)} must end up THERE`);

  // ------------------------------------------------------------------ 0 preflight
  say("\n[0a local builds]");
  for (const p of V2_PROGRAMS) {
    const f = `${BUILD}/${p}.so`, size = fs.statSync(f).size;
    ck.ok(size === NEW[p].len && sha256File(f) === NEW[p].sha256, `${p}.so: ${size} B sha256 ${NEW[p].sha256.slice(0, 16)}… == the pinned 8dc1bbe build${NEW[p].sha256 === OLD[p].sha256 ? " (byte-identical to the 08abab6 ELF: not upgraded)" : ` (08abab6: ${OLD[p].len} B ${OLD[p].sha256.slice(0, 8)}…) — THE ONE PROGRAM THAT IS UPGRADED`}`);
  }
  { const f = `${BUILD_OLD}/insurance_module.so`; ck.ok(fs.existsSync(f) && sha256File(f) === OLD.insurance_module.sha256, `rollback ELF at hand: ${f} == the pinned 08abab6 insurance_module (${OLD.insurance_module.len} B)`); }
  if (ck.fails.length) throw new Error("the local builds are not the pinned ones");

  say("\n[0b programs on chain]");
  const progId = (p: V2Program) => new PublicKey(old.programs[p].id);
  let moduleDone = false, solExtend = 0, solBuffer = 0;
  for (const p of V2_PROGRAMS) {
    const id = progId(p), h = await programCodeHash(conn, id, NEW[p].len), d = await detectV2Rev(conn, p, id, old);
    if (!h) throw new Error(`${p} ${id.toBase58()} is not an upgradeable program`);
    const isNew = h.sha256 === NEW[p].sha256 && h.restZero, hOld = p === "insurance_module" ? await programCodeHash(conn, id, OLD[p].len) : null;
    const isOld = p === "insurance_module" ? !!hOld && hOld.sha256 === OLD[p].sha256 && hOld.restZero : isNew;
    if (p === "insurance_module") {
      moduleDone = isNew;
      const missing = Math.max(0, NEW[p].len - h.codeLen), extend = missing > 0 ? Math.max(missing, MIN_EXTEND) : 0;
      if (!isNew) { solExtend = extend * 6960; solBuffer = await rent(37 + NEW[p].len); }
      ck.ok((isNew || isOld) && h.authority === O.toBase58(), `${p} ${id.toBase58()}: deployed code = ${isNew ? "8dc1bbe (ALREADY upgraded)" : isOld ? "08abab6" : `UNKNOWN (${d.sha256?.slice(0, 16)}…)`}, upgrade authority ${h.authority ?? "NONE"}${h.authority === O.toBase58() ? " = funder" : " != funder"}; program data holds ${h.codeLen} B, the 8dc1bbe ELF is ${NEW[p].len} B${isNew ? "" : missing > 0 ? ` -> ${missing} B short: ExtendProgram by ${extend} B first (the loader's minimum is ${MIN_EXTEND} B)` : " (fits)"}`);
    } else ck.ok(isNew && h.authority === O.toBase58(), `${p} ${id.toBase58()}: deployed code ${isNew ? `= ${d.source === "code" ? d.rev : "08abab6"} == the 8dc1bbe ELF (untouched by this migration)` : `UNKNOWN (${d.sha256?.slice(0, 16)}…)`}, upgrade authority ${h.authority === O.toBase58() ? "= funder" : `${h.authority ?? "NONE"} != funder`}`);
    const kf = `${KEY_DIR}/${p}-keypair.json`;
    ck.ok(fs.existsSync(kf) && loadKp(kf).publicKey.equals(id), `${p}: ${kf} is the key of ${id.toBase58()} (the deploy runbook of step 5 finds the existing program, it does not deploy a new one)`);
  }

  say("\n[0c the old markets and their pools]");
  let w = await world();
  ck.ok(w.unknownMarkets.length === 0 || !!st.steps.newMarkets || fs.existsSync(NEW_MANI_PATH), `every market of Dex ${DEX.toBase58()} is in the round-5 manifest${w.unknownMarkets.length ? ` — NOT: ${w.unknownMarkets.join(", ")}${st.steps.newMarkets || fs.existsSync(NEW_MANI_PATH) ? " (the new round-6 markets of a resumed run)" : " — an unknown market on our Dex: refusing"}` : ` (${w.markets.size} markets, nextMarketId ${parseDex((await acct(conn, DEX))!).nextMarketId})`}`);
  let pl = await pools(w);
  let buffersLost = 0n;
  for (const r of pl.rows) {
    const mk = w.markets.get(r.market.toBase58())!, m = mk.m, t = windDownTiming({ ...m, status: m.statusName }, w.slot);
    buffersLost += m.status === STATUS.RESOLVED ? BigInt(old.markets[r.sym].bufferDeposited ?? 0) : m.buffer ?? 0n;
    ck.ok(r.twoSeed && m.marketAdmin === null && m.bufferAuth === null, `${r.sym} ${r.market.toBase58()} (id ${m.marketId}): ${m.statusName}, mark $${U(m.markPrice)}, oi ${m.oiLong}/${m.oiShort}, oracle age ${t.age} of maxStaleness ${m.maxStaleness} slots; insurance $${U(m.insurance)} (fronted $${U(m.insFronted)}), buffer $${U(m.buffer ?? 0n)} bufferAuth ${m.bufferAuth ? m.bufferAuth.toBase58() : "ZERO"}, reward pot $${U(m.rewardAccrued)}; pool ${r.pool.toBase58()} = ${r.twoSeed ? "2-seed PDA (08abab6): UNPAYABLE under 8dc1bbe" : "NOT the 2-seed PDA"}, cooldown ${r.cooldown}, totalShares ${r.totalShares}; no market admin`);
  }
  if (EXEC) await assertBufferAuth("(resumed run: markets of the new manifest)");
  say("\n[0d every receipt of the insurance module (full scan)]");
  let ourShares = 0n, insCash = 0n;
  for (const r of pl.receipts) {
    const row = pl.rows.find((x) => x.pool.toBase58() === r.pool), mk = row ? w.markets.get(row.market.toBase58())! : null;
    const v = row && mk ? insShareValue(r.shares, row.totalShares, mk.m) : { cash: 0n, fronted: 0n, nav: 0n };
    if (r.ours) { ourShares += r.shares; insCash += v.cash; }
    say(`  ${r.ours ? "ours       " : "THIRD PARTY"} receipt ${r.address} owner ${r.owner} pool ${short(r.pool)} (${r.sym}): ${r.shares} shares = $${U(v.cash)} cash`);
  }
  const foreign = pl.receipts.filter((r) => !r.ours && r.shares > 0n);
  ck.ok(foreign.length === 0, `third-party receipts with shares: ${foreign.length}${foreign.length ? ` — REFUSING: ${foreign.map((r) => `${r.address} (${r.shares} shares, owner ${r.owner})`).join(", ")} would be stranded by the upgrade. They must withdraw first; nothing here can do it for them` : ` (of ${pl.receipts.length} receipts of the module; ours hold ${ourShares} shares = $${U(insCash)})`}`);
  for (const r of pl.rows) {
    const mine = pl.receipts.filter((x) => x.ours && x.pool === r.pool.toBase58()).reduce((a, x) => a + x.shares, 0n);
    ck.ok(r.totalShares === mine + DEAD_INS_SHARES, `${r.sym} pool: totalShares ${r.totalShares} == our ${mine} + the ${DEAD_INS_SHARES} dead shares (nobody else is inside)`);
  }

  say("\n[0e who is on the Dex]");
  let thirdCollateral = 0n, thirdLegs = 0;
  for (const row of w.pfls) {
    const p = row.p, pend = pendingOf(w, row.key);
    if (!row.ours) { thirdCollateral += p.capital + p.totalLockedMm; thirdLegs += openLegsOf(p).length; }
    say(`  ${row.ours ? "ours       " : "THIRD PARTY"} ${row.key.toBase58()} ${row.name} owner ${p.owner.toBase58()}: capital $${U(p.capital)} + locked $${U(p.totalLockedMm)}; ${legsStr(w, p)}${pend !== 0n ? `, unsettled ${pend < 0n ? "-" : "+"}$${U(pend < 0n ? -pend : pend)}` : ""}`);
  }
  say(`  third parties: $${U(thirdCollateral)} of collateral in ${w.pfls.filter((r) => !r.ours && r.p.capital + r.p.totalLockedMm > 0n).length} portfolio(s), ${thirdLegs} open leg(s). None of it is signed for here: an open leg is closed by the wind-down (Op 13, permissionless, at the frozen mark), a gain is paid into its portfolio by ClaimResolved, and WithdrawCollateral stays the owner's alone`);
  for (const row of w.pfls.filter((r) => !r.ours && r.p.capital > 0n && openLegsOf(r.p).length === 0)) {
    const dest = getAssociatedTokenAddressSync(MINT, row.p.owner, true), ata = (await conn.getAccountInfo(dest, "confirmed")) ? [] : [createAssociatedTokenAccountIdempotentInstruction(O, dest, row.p.owner, MINT)];
    const r = await simulate(conn, O, [...ata, withdrawCollateral(P, VA, { portfolio: row.key, owner: row.p.owner, destToken: dest, amount: row.p.capital })]);
    ck.ok(r.ok, `third party ${short(row.key)} (flat): WithdrawCollateral of ALL its $${U(row.p.capital)} with ITS owner ${short(row.p.owner)} as the (unsigned) signer simulates ${r.name}`);
  }

  for (const row of w.pfls.filter((r) => !r.ours && openLegsOf(r.p).length > 0)) {
    const p = row.p, free = withdrawable(p.capital, p.totalLockedMm, p.totalIm), dest = getAssociatedTokenAddressSync(MINT, p.owner, true);
    if (free === 0n) { say(`  third party ${short(row.key)}: all of its $${U(p.capital + p.totalLockedMm)} is initial margin of [${legsStr(w, p)}] right now — free once the leg is closed (by its owner, or by the wind-down)`); continue; }
    const ata = (await conn.getAccountInfo(dest, "confirmed")) ? [] : [createAssociatedTokenAccountIdempotentInstruction(O, dest, p.owner, MINT)];
    const amt = free > 1_000_000n ? free - 1_000_000n : free;   // $1 under the margin line: the mark moves between the read and the simulation
    const r = await simulate(conn, O, [...ata, ...(await withLegRefresh(conn, [withdrawCollateral(P, VA, { portfolio: row.key, owner: p.owner, destToken: dest, amount: amt })], { percolator: P })).instructions]);
    ck.ok(r.ok || EXEC, `third party ${short(row.key)} (open [${legsStr(w, p)}]): WithdrawCollateral of $${U(amt)} of its collateral above the initial margin, with ITS owner as the (unsigned) signer, simulates ${r.name}; the rest ($${U(p.capital + p.totalLockedMm - amt)}) is margin until the leg is closed`);
  }

  say("\n[0f the keepers of the old markets (this machine)]");
  { const k = keepersNow();
    for (const r of k.rows) say(`  ${r.symbol} ${short(r.market)}: ${r.lockAlive ? `quote keeper RUNNING (pid ${r.lockPid})` : r.lockPid ? `stale lock (pid ${r.lockPid} is gone)` : "no keeper lock"}`);
    say(`  pause file ${KEEPERS_PAUSE}: ${k.pause ? "present (cron does not restart the keepers)" : "ABSENT (cron restarts them every 5 minutes)"}; liquidator pause file ${LIQ_PAUSE}: ${fs.existsSync(LIQ_PAUSE) ? "present" : "absent"}`);
    const bidDir = `${HOME}/.cache/lean-reward-bidder`, bidLocks = fs.existsSync(bidDir) ? fs.readdirSync(bidDir).filter((f) => f.startsWith(`${CLUSTER}-`) && f.endsWith(".lock")) : [];
    const bidAlive = bidLocks.filter((f) => { const pid = Number(fs.readFileSync(`${bidDir}/${f}`, "utf8").trim().split(/\s+/)[0]); try { return pid > 0 && (process.kill(pid, 0), true); } catch { return false; } });
    ck.ok(bidAlive.length === 0, `reward bidder (scripts/_lean-reward-bidder.ts) on ${CLUSTER}: ${bidAlive.length ? `RUNNING (${bidAlive.join(", ")} in ${bidDir}) — its defend rule would bid into the epochs step 3b leaves empty and take the pots to ITS key: stop it first` : "not running"}`);
    say(`  ${k.problems.length ? `step 3 will REFUSE until: ${k.problems.join(" | ")}` : "nothing local refreshes the old oracles"}`); }

  say("\n[0g the money]");
  const funderUsdc = await tokenBal(fTok), funderSol = await conn.getBalance(O);
  if (EXEC && st.funderUsdc0 === undefined) { st.funderUsdc0 = funderUsdc.toString(); st.startedAt = new Date().toISOString(); saveState(); }
  const funder0 = st.funderUsdc0 !== undefined ? BigInt(st.funderUsdc0) : funderUsdc;
  let inPortfolios = 0n, fees = 0n;
  for (const row of w.pfls.filter((r) => r.signable)) {
    inPortfolios += row.p.capital + row.p.totalLockedMm + row.p.legs.reduce((a, l) => a + l.posPnl, 0n) + pendingOf(w, row.key);
    for (const l of openLegsOf(row.p)) { const m = w.markets.get(l.market.toBase58())!.m; fees += (notionalAtMark(l.rawBasis, m.markPrice) * m.tradeFeeBps) / 10_000n; }
  }
  const recoveredSoFar = funderUsdc - funder0, estRecovered = recoveredSoFar + insCash + inPortfolios - fees, est = r6Target(estRecovered > 0n ? estRecovered : 0n);
  say(`  comes back: insurance receipts $${U(insCash)} + our portfolios $${U(inPortfolios)} (capital + locked margin + settled and unsettled PnL at the present mark) - closing fees ~$${U(fees)}${recoveredSoFar !== 0n ? ` + already in the wallet $${U(recoveredSoFar)}` : ""} = ~$${U(estRecovered)}`);
  say(`  NOT withdrawable: the old markets' buffers $${U(buffersLost)} (${pl.rows.map((r) => `${r.sym} $${U(w.markets.get(r.market.toBase58())!.m.buffer ?? 0n)}`).join(", ")}). bufferAuth is ZERO on all four: op 25 fails for everybody, and ResolveMarket moves what is left into the market's reward pot, which the reward module auctions for wSOL that is burned — step 3b bids for them (section 0i: what comes back, and what it costs). Also left behind: $0.001 of dead shares per pool`);
  say(`  the liquidator's takeover portfolio (owner ${LIQ_OWNER ?? "?"}) is not touched: the same portfolio serves the new markets`);
  say(`  NEW per-target size: floor($${U(estRecovered)} / 10) to the cent = $${U(est.target)} x 10 = $${U(est.used)} (per market: long, short, insurance receipt, buffer, half of the AMM LP); $${U(est.left)} stays in the wallet. The funder's own $${U(funder0)} USDC is NOT used${process.env.TARGET_USD ? `; TARGET_USD=${process.env.TARGET_USD} overrides` : ""}. An estimate until step 3 has closed everything: fixed in step 5 from what is actually back`);
  const newRent = 2 * ((await rent(V2.sizes.market)) + (await rent(V2.sizes.adapterCfg)) + (await rent(REWARD_CFG_SIZE)) + 3 * (await rent(165)) + Number(INS_POOL_MIN_RENT_LAMPORTS) + (await rent(MODULE_INS_RECEIPT_SIZE))) + (await rent(V2.sizes.oracleAmmCtx));
  const txFees = 0.02e9;
  ck.ok(funderSol > solExtend + solBuffer + newRent + txFees, `SOL: ExtendProgram rent ${sol(solExtend)} + new accounts ${sol(newRent)} (2 markets, adapters, pools, receipts, reward cfgs + token accounts, 1 ctx) + fees ~${sol(txFees)} = ${sol(solExtend + newRent + txFees)} spent; a transient deploy buffer of ${sol(solBuffer)} (refunded); funder holds ${sol(funderSol)}`);
  await conserve("the preflight (nothing sent)");

  say("\n[0h simulations on the present state]");
  for (const r of pl.receipts.filter((x) => x.ours && x.shares > 0n && x.owner === O.toBase58())) {
    const row = pl.rows.find((x) => x.pool.toBase58() === r.pool)!, mk = w.markets.get(row.market.toBase58())!, pb = parseInsPool((await acct(conn, row.pool))!);
    const rdy = insModuleWithdrawReadyAt(pb, { lastDepositBucket: (await discoverModuleInsReceipts(conn, INSM, { pool: row.pool, owner: O })).find((x) => x.address.equals(r.key))!.data.lastDepositBucket }, w.slot);
    const sim = await simulate(conn, O, [insWithdraw(INSM, VA, { market: row.market, receipt: r.key, owner: O, percolatorProgram: P, destToken: fTok, burnShares: r.shares })]);
    ck.ok(sim.ok && rdy.ready && mk.m.insFronted === 0n, `${row.sym}: InsuranceModule Withdraw of all ${r.shares} shares of ${r.address} simulates ${sim.name} (${sim.cu} CU); cooldown ${pb.cooldownSlots} ${rdy.ready ? "over" : `until slot ${rdy.readySlot}`}, fronted $${U(mk.m.insFronted)}`);
  }
  const ourPairs = (ww: World) => OLD_SYMS.map((s) => {
    const mk = oldKey(s), legs = (side: number) => ww.pfls.filter((r) => r.signable).flatMap((r) => openLegsOf(r.p).filter((l) => l.market.equals(mk) && l.side === side).map((l) => ({ row: r, raw: l.rawBasis }))).sort((a, b) => (b.raw > a.raw ? 1 : -1));
    const L = legs(SIDE.LONG), S = legs(SIDE.SHORT);
    return { sym: s, market: mk, L: L[0], S: S[0], qty: L[0] && S[0] ? (L[0].raw < S[0].raw ? L[0].raw : S[0].raw) : 0n };
  });
  for (const pr of ourPairs(w)) {
    if (pr.qty === 0n) continue;
    const ixs = (await withLegRefresh(conn, [trade(P, { dex: DEX, market: pr.market, longPortfolio: pr.L.row.key, longOwner: O, shortPortfolio: pr.S.row.key, shortOwner: O, mode: TRADE_MODE.CLOSE as any, qty: pr.qty })], { percolator: P })).instructions;
    const r = await simulate(conn, O, ixs);
    ck.ok(r.ok, `${pr.sym}: bilateral close of ${pr.qty} units between ${pr.L.row.name} and ${pr.S.row.name} (Trade mode 1) simulates ${r.name} (${r.cu} CU)`);
  }
  for (const s of OLD_SYMS) {
    const mk = w.markets.get(old.markets[s].market)!, t = windDownTiming({ ...mk.m, status: mk.m.statusName }, w.slot);
    if (mk.m.status !== STATUS.ACTIVE) { say(`  ${s}: already ${mk.m.statusName}`); continue; }
    const r = await simulate(conn, O, [startWindDown(P, { market: mk.key }, "v2")]);
    if (t.slotsToStart > 0n) ck.ok(r.code === 105, `${s}: StartWindDown now simulates ${r.name} — there is no admin bypass: the oracle must be older than ${mk.m.maxStaleness} slots first (${t.slotsToStart} to go if nobody cranks)`);
    else ck.ok(r.ok, `${s}: the oracle IS stale (age ${t.age}) — StartWindDown simulates ${r.name}`);
    const b = await simulate(conn, O, [withdrawBuffer(P, VA, { market: mk.key, bufferAuth: O, destToken: fTok, amount: 1_000_000n })]);
    ck.ok(!b.ok, `${s}: op 25 WithdrawBuffer of $1 by the funder simulates ${b.name} — the old buffer is nobody's to withdraw (bufferAuth zero)`);
  }

  say("\n[0i the reward pots the old buffers end in (uncontested plan; step 3b)]");
  let potWsol = 0n, potRent = 0n, potRec = 0n, potNetUsd = 0;
  { const px = await solUsd().catch(() => 0);
    if (!(px > 0)) ck.ok(false, "no fresh Pyth SOL/USD price: the reward-pot plan cannot be priced");
    else for (const s of OLD_SYMS) {
      const mk = w.markets.get(old.markets[s].market)!.m, cfg = parseRewardCfg((await acct(conn, new PublicKey(old.markets[s].rewardCfg)))!);
      const pot = cfg.rolloverQuote + mk.rewardAccrued + (mk.status === STATUS.RESOLVED ? 0n : mk.buffer ?? 0n);
      const p = potPlan({ pot, rateE6: cfg.reserveRateE6, minBatchQuote: cfg.minBatchQuote, targetUsd: px, epochCost: EPOCH_COST });
      const net = Number(p.recovered) / 1e6 - targetValueUsd(p.burned + p.rent, 9, px);
      potWsol += p.burned; potRent += p.rent; potRec += p.recovered; potNetUsd += net;
      ck.ok(p.sweeps.every((x) => x.bid + x.virtBids <= quoteValueInTarget(x.pot, 6, 9, px)), `${s} pot ${mk.status === STATUS.RESOLVED ? "" : "after ResolveMarket "}$${U(pot)} (reward cfg ${old.markets[s].rewardCfg}, reserve rate ${cfg.reserveRateE6}, epoch ${cfg.epochSlots} slots, min batch $${U(cfg.minBatchQuote)}): ${p.sweeps.map((x, i) => `sweep ${i + 1}: ${x.emptyEpochs} empty epoch(s) to rate ${x.rateAtBid}, bid ${(Number(x.bid) / 1e9).toFixed(6)} wSOL against Bvirt ${x.virtBids} -> $${U(x.payout)}`).join("; ") || "nothing worth an epoch"} | recovered $${U(p.recovered)} (${pot > 0n ? (Number((p.recovered * 10_000n) / pot) / 100).toFixed(2) : "0"}%), burned ${(Number(p.burned) / 1e9).toFixed(6)} wSOL ($${targetValueUsd(p.burned, 9, px).toFixed(2)}), ${p.epochs} epochs = ${(Number(p.rent) / 1e9).toFixed(5)} SOL rent + fees ($${targetValueUsd(p.rent, 9, px).toFixed(2)}), NET $${net.toFixed(2)}; left $${U(p.left)}; no bid + Bvirt exceeds the pot's value at $${px.toFixed(2)} / SOL`);
    }
    say(`  pots in total (UNCONTESTED): $${U(potRec)} back for ${(Number(potWsol) / 1e9).toFixed(6)} wSOL burned + ${(Number(potRent) / 1e9).toFixed(5)} SOL of epoch rent and fees = NET $${potNetUsd.toFixed(2)}. The funder needs ${(Number(potWsol + potRent) / 1e9).toFixed(4)} SOL for it (wrapped inside the bid transactions) and holds ${sol(funderSol)}. The USDC lands in the funder's token account before step 5 and is split with the rest: TARGET ~$${U(r6Target((estRecovered > 0n ? estRecovered : 0n) + potRec).target)} instead of ~$${U(est.target)}`);
    say(`  CONTESTED, worst case: step 3b burns at most R6_POTS_MAX_SOL = ${(Number(POTS_MAX_BURN) / 1e9).toFixed(2)} SOL in a run and never takes the funder below R6_POTS_SOL_FLOOR = ${(Number(POTS_SOL_FLOOR) / 1e9).toFixed(2)} SOL (steps 4-5 need ~0.25); every lamport of it is bid only while bid + Bvirt + the others' bids <= the pot's value at Pyth SOL/USD (${(Number(quoteValueInTarget(potRec, 6, 9, px)) / 1e9).toFixed(2)} SOL for all four pots at $${px.toFixed(2)}). A pot it could not finish inside the cap stays in its reward cfg: --pots-only later`);
    say(`  CONTESTED: every epoch is public for its 32 slots. Somebody who bids r lamports in the same epoch takes pot x r / (ours + r + Bvirt); the script answers a bid it sees with b* against Bvirt + r ONLY when that nets more than letting the epoch settle and sweeping the rollover (a dust bid at a high reserve rate is left alone: answering it would cost SOL worth a large part of the pot), and it cannot answer one that lands in the epoch's last slots. The empty epochs are the exposed ones (the pot is worth more to an entrant with every halving): see the devnet rehearsal`); }
  if (!EXEC) {
    const ms = await msPerSlot(), maxStale = [...w.markets.values()].reduce((a, x) => (x.m.maxStaleness > a ? x.m.maxStaleness : a), 0n);
    say("\n[0j the deploy runbook's own DRY with the environment of step 5 (its mainnet-only reads: the r4 reference markets, reward cfgs, AMM ctx)]");
    const env = { ...process.env, V2_REV: "8dc1bbe", V2_KEY_DIR: KEY_DIR, V2_BUILD_DIR: BUILD, V2_NO_MINT: "1", V2_ROUND: "6", PRIZE_USD: U(est.target), BUFFER_USD: U(est.target), BUFFER_AUTH: "wallet", INSURANCE_AUTH: "module",
      INS_COOLDOWN_SLOTS: "0", LIQ_LAYOUT: "shared", PRIZE_LAYOUT: "pairs", PRIZE_LEVERAGE: "2", AMM_CAPS: "prize", FUND_CAP_8H_BPS: FUND_CAP, FUND_BPS_PER_STEP: FUND_STEP, SOLANA_RPC_URL: rpcUrl };
    const r = spawnSync("npx", ["tsx", `${REPO}/scripts/lean-v2-deploy.ts`], { encoding: "utf8", env, maxBuffer: 1 << 26, cwd: REPO });
    const lines = `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter((l) => l.trim() && !/npm warn/.test(l));
    for (const l of lines.filter((l) => /^\s*(OK|FAIL)|PLAN (BTC|ETH)|V2-DEPLOY|ERR|BUFFER:/.test(l))) say(`  | ${l.slice(0, 420)}`);
    say(`  (in ITS dry mode the runbook plans new program ids and new portfolios — ignore its SOL / USDC totals: step 5 runs it on the existing ids, Dex and portfolios)`);
    ck.ok(r.status === 0, `lean-v2-deploy.ts DRY with V2_REV=8dc1bbe BUFFER_AUTH=wallet PRIZE_USD=${U(est.target)} exited ${r.status}`);
    say("\n[PLAN]");
    say(`  1 withdraw our ${pl.receipts.filter((x) => x.ours && x.shares > 0n).length} insurance receipt(s): $${U(insCash)} -> ${fTok.toBase58()}`);
    say(`  2 close our prize pairs bilaterally (${ourPairs(w).filter((x) => x.qty > 0n).map((x) => `${x.sym} ${x.qty}`).join(", ") || "none open"}), settle, and empty every flat portfolio of ours (AMM LP ${LP.toBase58()} included)`);
    say(`  3 OPERATOR FIRST: touch ${KEEPERS_PAUSE} ${LIQ_PAUSE} (the liquidator's too: cron must not start a second liquidator on the new manifest next to the running one — it may keep running through the wind-down); stop the quote keepers of the old markets (pids above). Then the wait: ${maxStale + 1n} slots after the LAST oracle update of each market = ~${fmtDur(slotsToSeconds(maxStale + 1n, ms))} at ${ms.toFixed(0)} ms/slot (step 2's own crank restarts it for the two markets it closes on). StartWindDown x ${OLD_SYMS.length} in one transaction, Op 13 per open leg (${thirdLegs} third-party leg(s) today), ResolveMarket x ${OLD_SYMS.length}, ClaimResolved, our collateral out`);
    say(`  3b the four reward pots (~$${U(potRec)} uncontested, for ${(Number(potWsol + potRent) / 1e9).toFixed(4)} SOL): empty epochs down the reserve rate, then the max-net bid, settle, claim (--no-pots skips it; --pots-only runs it later)`);
    say(`  4 gate (no ACTIVE old market, no foreign share), ExtendProgram ${progId("insurance_module").toBase58()} by ${MIN_EXTEND} B, deploy the 8dc1bbe insurance_module (${NEW.insurance_module.len} B, sha256 ${NEW.insurance_module.sha256}), scan again, seal check (Deposit into an old pool = 101)`);
    say(`  5 TARGET ~$${U(r6Target((estRecovered > 0n ? estRecovered : 0n) + potRec).target)} (with the pots; ~$${U(est.target)} without): 4 prize portfolios + LP 2 x TARGET, then lean-v2-deploy.ts (V2_REV=8dc1bbe): BTC + ETH with funding cap ${FUND_CAP} bps / 8 h + fundingBpsPerStep ${FUND_STEP}, maxFrontBps 5000, maxMove 5, IM 2000 / MM 1000, liqFee 50, insurance $TARGET in a 3-seed pool (cooldown 0), buffer $TARGET with bufferAuth = the funder ${O.toBase58()} (op 25: ours to withdraw), new pinned OracleAmm ctx, prize pairs at 2x`);
    say(`  6 ${path.basename(NEW_MANI_PATH)} (round 6; the old markets under resolvedMarkets). Then the OPERATOR, at once: kill the old liquidator, rm ${KEEPERS_PAUSE} ${LIQ_PAUSE} — cron starts the two new keepers and the liquidator from ${path.basename(NEW_MANI_PATH)}; monitor: LEAN_MANIFEST=${path.basename(NEW_MANI_PATH)}`);
    say(`\nR6-MIGRATE DRY: ${ck.pass} ok, ${ck.fails.length} failed — nothing was sent, no file was written`);
    process.exit(ck.fails.length ? 1 : 0);
  }
  if (ck.fails.length) throw new Error(`preflight failed (${ck.fails.length}): nothing was sent`);
  stopAfter(0);

  // ------------------------------------------------------------------ 1 our insurance receipts
  say("\n[1 withdraw our insurance receipts]");
  for (const r of pl.receipts.filter((x) => x.owner === O.toBase58() && x.shares > 0n)) {
    const row = pl.rows.find((x) => x.pool.toBase58() === r.pool);
    if (!row) { ck.ok(false, `our receipt ${r.address} is of a pool that is not one of the old markets' (${r.pool})`); continue; }
    if (moduleDone) throw new Error(`the module is ALREADY 8dc1bbe and our receipt ${r.address} still holds shares: it cannot be withdrawn under this code`);
    const before = await tokenBal(fTok);
    await send(`${row.sym}.withdraw-insurance`, [insWithdraw(INSM, VA, { market: row.market, receipt: r.key, owner: O, percolatorProgram: P, destToken: fTok, burnShares: r.shares })]);
    const got = (await tokenBal(fTok)) - before, m = parseMarket((await acct(conn, row.market))!);
    ck.ok(got > 0n, `${row.sym}: receipt ${r.address}: ${r.shares} shares -> $${U(got)}; the market keeps I $${U(m.insurance)} (the dead shares)`);
    st.steps[`insurance.${row.sym}`] = { at: new Date().toISOString(), receipt: r.address, shares: r.shares.toString(), cash: got.toString() }; saveState();
  }
  if (!pl.receipts.some((x) => x.owner === O.toBase58() && x.shares > 0n)) say("  nothing to withdraw (our receipts are empty)");
  await conserve("the insurance withdrawals");
  stopAfter(1);

  // ------------------------------------------------------------------ 2 close our pairs, empty our flat portfolios
  say("\n[2 close our prize pairs, settle, empty our flat portfolios]");
  for (const s of OLD_SYMS) {
    const mk = oldKey(s);
    for (let i = 0; i < 8; i++) {
      w = await world();
      const m = w.markets.get(mk.toBase58())!.m, pr = ourPairs(w).find((x) => x.sym === s)!;
      if (pr.qty === 0n) break;
      if (m.status !== STATUS.ACTIVE) { say(`  ${s}: ${m.statusName} — our legs are closed by the wind-down (step 3)`); break; }
      try {
        const e = old.pythOracle.markets[s];
        const cr = pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(old.markets[s].adapterCfg), percolator: P, market: mk, feedId: e.feedId, symbol: old.markets[s].spotSymbol ?? s.replace(/0$/, ""), shardId: old.pythOracle.shardId, treasuryId: old.pythOracle.treasuryId, seedTag: "r6m", log: () => undefined });
        await cr.crank();
        await send(`${s}.close-pair.${i}`, (await withLegRefresh(conn, [trade(P, { dex: DEX, market: mk, longPortfolio: pr.L.row.key, longOwner: O, shortPortfolio: pr.S.row.key, shortOwner: O, mode: TRADE_MODE.CLOSE as any, qty: pr.qty })], { percolator: P })).instructions);
      } catch (e) { if (i >= 7) throw e; say(`    retry ${s} close (${maskSecrets(String((e as Error).message)).slice(0, 160)})`); await sleep(1500); }
    }
    // a gain that was left pending on a flat slot is realized by a RefreshLeg while the market is ACTIVE
    w = await world();
    if (w.markets.get(mk.toBase58())!.m.status === STATUS.ACTIVE) for (const row of w.pfls.filter((r) => r.signable)) for (let i = 0; i < 4; i++) {
      const p = parsePortfolio((await acct(conn, row.key))!);
      if (!p.legs.some((l) => l.market.equals(mk) && l.side === SIDE.FLAT && l.posPnl > 0n)) break;
      await send(`${s}.realize.${row.key.toBase58().slice(0, 6)}.${i}`, [refreshLeg(P, { dex: DEX, market: mk, portfolio: row.key })]);
    }
    w = await world();
    const m = w.markets.get(mk.toBase58())!.m, left = w.pfls.filter((r) => r.signable).flatMap((r) => openLegsOf(r.p).filter((l) => l.market.equals(mk)).map((l) => `${r.name} ${l.side === SIDE.LONG ? "LONG" : "SHORT"} ${l.rawBasis}`));
    ck.ok(true, `${s}: our legs left open ${left.length ? `[${left.join(", ")}] — they face third parties and stay collateralised until the wind-down closes them` : "none"}; market oi ${m.oiLong}/${m.oiShort}, R_m $${U(m.realizedPool)}, P+ $${U(m.totalPosPnl)}`);
    st.steps[`close.${s}`] ??= { at: new Date().toISOString(), left }; saveState();
  }
  const emptyOurs = async (tag: string) => {
    w = await world();
    for (const row of w.pfls.filter((r) => r.signable)) {
      const p = row.p, open = openLegsOf(p);
      const notional = open.reduce((a, l) => a + notionalAtMark(l.rawBasis, w.markets.get(l.market.toBase58())!.m.markPrice), 0n);
      const keep = open.length ? (row.key.equals(LP) ? lpKeepWhileOpen(notional, p.totalIm) : p.capital + p.totalLockedMm) : 0n;
      const amount = withdrawable(p.capital, p.totalLockedMm, keep);
      if (amount === 0n) { if (open.length) say(`  ${row.name} ${short(row.key)}: holds [${legsStr(w, p)}] — keeps its $${U(p.capital + p.totalLockedMm)} until the wind-down`); continue; }
      const ixs = open.length ? (await withLegRefresh(conn, [withdrawCollateral(P, VA, { portfolio: row.key, owner: O, destToken: fTok, amount })], { percolator: P })).instructions : [withdrawCollateral(P, VA, { portfolio: row.key, owner: O, destToken: fTok, amount })];
      try { await send(`${tag}.withdraw.${row.name}`, ixs); say(`  ${row.name} ${short(row.key)}: $${U(amount)} out${open.length ? ` (keeps $${U(keep)} behind [${legsStr(w, p)}])` : ""}`); }
      catch (e) { if (!open.length) throw e; say(`  ${row.name} ${short(row.key)}: the partial withdrawal was refused (${errName(e)}): it keeps everything until the wind-down`); }
    }
  };
  // NEVER after step 5 has funded the new round: from then on our portfolios hold the NEW prizes
  if (st.steps.funded) say("  (resumed after step 5: our portfolios hold the round-6 prizes — nothing is withdrawn)");
  else { await emptyOurs("s2"); st.steps.emptied ??= { at: new Date().toISOString() }; saveState(); }
  await conserve("closing our pairs and emptying our flat portfolios");
  stopAfter(2);

  // ------------------------------------------------------------------ 3 stale oracle -> wind-down -> resolve
  say("\n[3 wind the four old markets down]");
  const thirdBefore = new Map<string, { eq: bigint; legs: string; pend: bigint }>();
  { w = await world(); for (const row of w.pfls.filter((r) => !r.ours)) thirdBefore.set(row.key.toBase58(), { eq: row.p.capital + row.p.totalLockedMm, legs: legsStr(w, row.p), pend: pendingOf(w, row.key) }); }
  st.thirdBefore ??= Object.fromEntries([...thirdBefore].map(([k, v]) => [k, { eq: v.eq.toString(), legs: v.legs, pend: v.pend.toString() }])); saveState();
  const lastSeen = new Map<string, bigint>();
  for (let iter = 0; ; iter++) {
    w = await world();
    const active = OLD_SYMS.map((s) => w.markets.get(old.markets[s].market)!).filter((x) => x.m.status === STATUS.ACTIVE);
    if (!active.length) break;
    const k = keepersNow(), ms = await msPerSlot();
    let worst = 0n;
    for (const x of active) {
      const t = windDownTiming({ ...x.m, status: x.m.statusName }, w.slot), prev = lastSeen.get(x.sym) ?? (st.lastOracle?.[x.sym] !== undefined ? BigInt(st.lastOracle[x.sym]) : undefined);
      if (prev !== undefined && x.m.lastOracleSlot > prev) say(`  ${x.sym}: the oracle was UPDATED at slot ${x.m.lastOracleSlot} (was ${prev}) — its wait starts again. Fee payer of the last transaction on the market: ${await lastToucher(x.key)}`);
      lastSeen.set(x.sym, x.m.lastOracleSlot);
      if (t.slotsToStart > worst) worst = t.slotsToStart;
      if (iter === 0 || t.slotsToStart === 0n) say(`  ${x.sym}: ACTIVE, oracle age ${t.age} / ${x.m.maxStaleness} slots; StartWindDown from slot ${t.startSlot}${t.slotsToStart > 0n ? ` (${t.slotsToStart} slots, ~${fmtDur(slotsToSeconds(t.slotsToStart, ms))})` : " — NOW"}`);
    }
    st.lastOracle = Object.fromEntries([...lastSeen].map(([s, v]) => [s, v.toString()])); saveState();
    if (worst > 0n) {
      if (k.problems.length) { for (const l of k.problems) say(`  REFUSING to wait: ${l}`); say(`\nR6-MIGRATE ${MODE.toUpperCase()}: STOPPED at step 3 — the oracle of an old market is still being refreshed from this machine. Steps 0-2 are done (state ${STATE_PATH}); stop the keepers as printed, then run again${WAIT ? "" : " (with --wait)"}.`); process.exit(3); }
      if (!WAIT) { say(`\nR6-MIGRATE ${MODE.toUpperCase()}: waiting for the oracles to go stale — ${worst} slots (~${fmtDur(slotsToSeconds(worst, ms))}) if nobody cranks. Nothing local refreshes them. Run again then, or pass --wait. (${ck.pass} ok, ${ck.fails.length} failed)`); process.exit(ck.fails.length ? 1 : 0); }
      if (iter % 10 === 0) say(`  waiting: ${worst} slots (~${fmtDur(slotsToSeconds(worst, ms))}) …`);
      await sleep(Math.min(30_000, Math.max(2_000, Number(worst) * ms)));
      continue;
    }
    // every ACTIVE old market is stale: all of them leave ACTIVE in ONE transaction
    try { await send(`start-wind-down.${iter}`, active.map((x) => startWindDown(P, { market: x.key }, "v2"))); }
    catch (e) { say(`    StartWindDown failed (${errName(e)}): looking again`); await sleep(1500); }
  }
  { w = await world(); for (const s of OLD_SYMS) { const m = w.markets.get(old.markets[s].market)!.m; ck.ok(m.status !== STATUS.ACTIVE, `${s}: ${m.statusName} (mark frozen at $${U(m.markPrice)}, oi ${m.oiLong}/${m.oiShort}, buffer $${U(m.buffer ?? 0n)})`); } }
  st.steps.windDown ??= { at: new Date().toISOString(), slot: Number(w.slot) }; saveState();
  await conserve("StartWindDown");

  // close every open leg, resolve, claim — from chain state; the liquidator may be doing the same
  let stalled = 0;
  for (let round = 0; round < 200; round++) {
    w = await world();
    let progressed = false, pending = 0;
    for (const s of OLD_SYMS) {
      const key = old.markets[s].market, mk = w.markets.get(key)!, ms = w.mkState.get(key)!;
      if (mk.m.status === STATUS.WINDDOWN) {
        pending++;
        const plan = planWindDown(ms, w.pflState, w.slot + 1n);
        if (plan.phase === "close") {
          const c = plan.closes[0], src = w.pflState.find((p) => p.key === c.portfolio)!, pk = new PublicKey(c.portfolio), who = w.pfls.find((r) => r.key.equals(pk))!;
          let pre: TransactionInstruction[] = [], trailing: PublicKey[] = [];
          if (src.legs.some((l) => l.index !== c.legIndex && l.side !== SIDE.FLAT && l.rawBasis > 0n)) {
            const b = simWindDownCloseBundle(src, c.legIndex, w.mkState, w.slot + 1n);
            if (!b.blocked) { pre = b.siblings.map((x) => (x.kind === "probe" ? refreshLegProbe : refreshLeg)(P, { dex: DEX, market: new PublicKey(x.market), portfolio: pk })); trailing = b.siblings.map((x) => new PublicKey(x.market)); }
          }
          try {
            await send(`${s}.op13.${c.portfolio.slice(0, 6)}.${round}`, [...pre, clearDeadLeg(P, { dex: DEX, market: mk.key, portfolio: pk, otherMarkets: trailing })]);
            say(`  ${s}: Op 13 closed ${c.side === SIDE.LONG ? "LONG" : "SHORT"} ${c.rawBasis} of ${who.ours ? who.name : "THIRD PARTY"} ${short(pk)} at the frozen mark (unsettled ${c.pnl < 0n ? "-" : "+"}$${U(c.pnl < 0n ? -c.pnl : c.pnl)}${c.badDebt > 0n ? `, bad debt $${U(c.badDebt)} -> the buffer` : ""}${pre.length ? `; ${pre.length} sibling leg(s) refreshed first` : ""})`);
            progressed = true;
          } catch (e) { say(`    ${s}: Op 13 on ${short(pk)} failed (${errName(e)}) — somebody else may have closed it: looking again`); }
        } else if (plan.phase === "resolve" || plan.phase === "realize") {
          try { await send(`${s}.resolve`, [resolveMarket(P, { dex: DEX, market: mk.key })]); say(`  ${s}: ResolveMarket (buffer $${U(mk.m.buffer ?? 0n)} -> its reward pot)`); progressed = true; }
          catch (e) { say(`    ${s}: ResolveMarket failed (${errName(e)}): looking again`); }
        } else say(`  ${s}: ${plan.detail}`);
      } else if (mk.m.status === STATUS.RESOLVED) {
        const claims = planResolvedClaims(ms, mk.m as any, w.pflState);
        if (!claims.length) continue;
        pending++;
        for (let i = 0; i < claims.length; i += 5) {
          const part = claims.slice(i, i + 5);
          try {
            await send(`${s}.claim.${round}.${i}`, part.map((c) => claimResolved(P, { dex: DEX, market: mk.key, portfolio: new PublicKey(c.portfolio) })));
            for (const c of part) { const who = w.pfls.find((r) => r.key.toBase58() === c.portfolio)!; say(`  ${s}: ClaimResolved paid $${U(c.pay)} (pending $${U(c.posPnl)}) INTO ${who.ours ? who.name : "THIRD PARTY"} ${short(c.portfolio)}`); }
            progressed = true;
          } catch (e) { say(`    ${s}: ClaimResolved failed (${errName(e)}): looking again`); }
        }
      } else if (mk.m.status === STATUS.ACTIVE) throw new Error(`${s} is ACTIVE again?`);
    }
    if (pending === 0) break;
    if (!progressed) { if (++stalled > 20) throw new Error("the wind-down makes no progress: stopping (run again to resume)"); await sleep(3000); } else { stalled = 0; await sleep(1200); }
  }
  w = await world();
  for (const s of OLD_SYMS) {
    const m = w.markets.get(old.markets[s].market)!.m;
    ck.ok(m.status === STATUS.RESOLVED && m.oiLong === 0n && m.oiShort === 0n && (m.buffer ?? 0n) === 0n, `${s} ${old.markets[s].market}: ${m.statusName}, oi ${m.oiLong}/${m.oiShort}, buffer $${U(m.buffer ?? 0n)}, insurance $${U(m.insurance)}, reward pot $${U(m.rewardAccrued)} (the buffer went there), R_m $${U(m.realizedPool)}, P+ $${U(m.totalPosPnl)}`);
  }
  if (ck.fails.length) throw new Error("the old markets are not all RESOLVED: stopping (run again to resume)");
  st.steps.resolved ??= { at: new Date().toISOString(), slot: Number(w.slot) }; saveState();
  await conserve("the wind-down");
  say("  third parties after the wind-down (nothing of theirs was signed for):");
  let thirdAfter = 0n;
  for (const row of w.pfls.filter((r) => !r.ours)) {
    const b = st.thirdBefore?.[row.key.toBase58()], p = row.p; thirdAfter += p.capital + p.totalLockedMm;
    if (p.capital + p.totalLockedMm === 0n && !b?.legs) continue;
    const exp = b ? BigInt(b.eq) + BigInt(b.pend) : null;
    say(`    ${row.key.toBase58()} owner ${p.owner.toBase58()}: $${U(p.capital)} free, ${openLegsOf(p).length} open legs${b ? ` (before: $${U(BigInt(b.eq))} with [${b.legs}], unsettled ${BigInt(b.pend) < 0n ? "-" : "+"}$${U(BigInt(b.pend) < 0n ? -BigInt(b.pend) : BigInt(b.pend))} at the then mark -> expected ~$${U(exp! > 0n ? exp! : 0n)})` : " (new since the start of step 3)"}`);
    if (st.steps.newMarkets && openLegsOf(p).length) continue;   // a resumed run after step 5: a position on a NEW market is not this step's business
    ck.ok(openLegsOf(p).length === 0 && p.totalLockedMm === 0n, `third party ${short(row.key)}: flat, no margin locked`);
    if (p.capital > 0n) {
      const dest = getAssociatedTokenAddressSync(MINT, p.owner, true), ata = (await conn.getAccountInfo(dest, "confirmed")) ? [] : [createAssociatedTokenAccountIdempotentInstruction(O, dest, p.owner, MINT)];
      const r = await simulate(conn, O, [...ata, withdrawCollateral(P, VA, { portfolio: row.key, owner: p.owner, destToken: dest, amount: p.capital })]);
      ck.ok(r.ok, `third party ${short(row.key)}: WithdrawCollateral of ALL its $${U(p.capital)} with ITS owner as the (unsigned) signer simulates ${r.name} on the RESOLVED markets`);
    }
  }
  if (st.steps.funded) say("  (resumed after step 5: our portfolios hold the round-6 prizes — nothing is withdrawn)");
  else {
    await emptyOurs("s3");
    w = await world();
    for (const row of w.pfls.filter((r) => r.signable)) ck.ok(row.p.capital === 0n && row.p.totalLockedMm === 0n && openLegsOf(row.p).length === 0, `${row.name} ${short(row.key)}: empty and flat`);
  }
  await conserve("taking our collateral out");
  if (NO_POTS) say("\n[3b reward pots: SKIPPED (--no-pots); later: --pots-only]"); else if (!st.steps.pots) { await sweepPots(); if (!ck.fails.length) { st.steps.pots = { at: new Date().toISOString() }; saveState(); } }
  if (ck.fails.length) throw new Error("step 3b did not finish: run again to resume (or --no-pots to go on without the pots)");
  stopAfter(3);

  // ------------------------------------------------------------------ 4 the insurance module, in place
  say("\n[4 upgrade insurance_module in place to 8dc1bbe]");
  const cli = (args: string[]) => {
    const r = spawnSync(SOLANA_CLI, [...args, "-u", rpcUrl, "-k", FUNDER_KEY], { encoding: "utf8", maxBuffer: 1 << 24 });
    // the CLI prints a recovery seed phrase for the intermediate buffer keypair: keep only the result lines
    return `${r.stdout ?? ""}\n${r.stderr ?? ""}`.split("\n").filter((l) => /^(Program Id|Signature|Error|error|Extended)/.test(l));
  };
  const INS_ID = progId("insurance_module"), oldPoolSet = new Set(pl.rows.map((r) => r.pool.toBase58()));
  let h = await programCodeHash(conn, INS_ID, NEW.insurance_module.len);
  if (h && h.sha256 === NEW.insurance_module.sha256 && h.restZero) { say(`  ${INS_ID.toBase58()}: already 8dc1bbe`); st.steps.upgrade ??= { at: new Date().toISOString(), note: "found upgraded" }; saveState(); }
  else {
    w = await world(); pl = await pools(w);
    const gate = upgradeGate(pl.views, pl.receipts, OURS);
    ck.ok(gate.ok, `GATE before the upgrade @slot ${w.slot}: ${OLD_SYMS.map((s) => `${s} ${w.markets.get(old.markets[s].market)!.m.statusName}`).join(", ")}; ${pl.receipts.length} receipts scanned, shares of ours ${gate.ourShares}, of others ${gate.foreignShares}; pools at ${pl.rows.map((r) => r.totalShares).join(" / ")} shares${gate.ok ? "" : ` — ${gate.problems.join(" | ")}`}`);
    if (!gate.ok) throw new Error("the upgrade would strand somebody: NOT upgrading. A third party that deposited into an old pool can withdraw under the present (08abab6) module at any time; run again once it has");
    await assertCluster(conn, CLUSTER);
    if (h!.codeLen < NEW.insurance_module.len) {
      const add = Math.max(NEW.insurance_module.len - h!.codeLen, MIN_EXTEND);
      say(`  ExtendProgram ${INS_ID.toBase58()} by ${add} B …`);
      for (const l of cli(["program", "extend", INS_ID.toBase58(), String(add)])) say(`    ${l}`);
      for (let i = 0; i < 20; i++) { h = await programCodeHash(conn, INS_ID, NEW.insurance_module.len); if (h && h.codeLen >= NEW.insurance_module.len) break; await sleep(1500); }
      if (!h || h.codeLen < NEW.insurance_module.len) throw new Error("the program data account was not extended");
      // the extend took seconds: the gate once more, immediately before the code changes
      w = await world(); pl = await pools(w);
      const g2 = upgradeGate(pl.views, pl.receipts, OURS);
      ck.ok(g2.ok, `GATE again after the extend @slot ${w.slot}: shares of others ${g2.foreignShares}${g2.ok ? "" : ` — ${g2.problems.join(" | ")}`}`);
      if (!g2.ok) throw new Error("somebody deposited into an old pool during the extend: NOT upgrading (the extend alone changes nothing)");
    }
    say(`  upgrading ${INS_ID.toBase58()} to the 8dc1bbe ELF (${NEW.insurance_module.len} B) …`);
    const lines = cli(["program", "deploy", `${BUILD}/insurance_module.so`, "--program-id", INS_ID.toBase58(), "--upgrade-authority", FUNDER_KEY]);
    for (const l of lines) say(`    ${l}`);
    const sig = lines.map((l) => /^Signature: (\S+)/.exec(l)?.[1]).find(Boolean);
    for (let i = 0; i < 30; i++) { h = await programCodeHash(conn, INS_ID, NEW.insurance_module.len); if (h && h.sha256 === NEW.insurance_module.sha256 && h.restZero) break; await sleep(1500); }
    ck.ok(!!h && h.sha256 === NEW.insurance_module.sha256 && h.restZero && h.authority === O.toBase58(), `insurance_module ${INS_ID.toBase58()}: on-chain code sha256 ${h?.sha256} == the pinned 8dc1bbe ELF (${NEW.insurance_module.len} B; program data holds ${h?.codeLen} B), upgrade authority = funder`);
    if (ck.fails.length) throw new Error("the upgrade failed: stopping (run again to resume)");
    st.steps.upgrade = { at: new Date().toISOString(), sig: sig ?? null, slot: await conn.getSlot("confirmed"), sha256: h!.sha256 }; saveState();
  }
  for (const p of V2_PROGRAMS) { const x = await programCodeHash(conn, progId(p), NEW[p].len); ck.ok(!!x && x.sha256 === NEW[p].sha256 && x.restZero, `${p} ${progId(p).toBase58()}: on-chain sha256 ${x?.sha256.slice(0, 16)}… == 8dc1bbe`); }
  // the seal: nobody got into an old pool between the gate and the upgrade, and nobody can any more
  w = await world(); pl = await pools(w);
  const broken = sealBroken(pl.views, pl.receipts, oldPoolSet);
  ck.ok(broken.length === 0, `scan after the upgrade @slot ${w.slot}: ${broken.length ? `SHARES INSIDE AN OLD POOL — ${broken.join(" | ")}. They cannot be withdrawn under 8dc1bbe. The way out, BEFORE any new market is created: roll the module back (${SOLANA_CLI} program deploy ${BUILD_OLD}/insurance_module.so --program-id ${INS_ID.toBase58()} --upgrade-authority ${FUNDER_KEY}), let the holder withdraw, run this script again` : `no share but the ${DEAD_INS_SHARES} dead ones in any old pool (${pl.receipts.length} receipts scanned)`}`);
  if (broken.length) throw new Error("the seal was beaten in the race: STOPPING before step 5 (see the rollback above)");
  for (const r of pl.rows) {
    const mine = pl.receipts.find((x) => x.owner === O.toBase58() && x.pool === r.pool.toBase58());
    if (!mine) { say(`  ${r.sym}: no receipt of ours to probe a deposit with`); continue; }
    const sim = await simulate(conn, O, [insDeposit(INSM, VA, { market: r.market, receipt: mine.key, owner: O, percolatorProgram: P, sourceToken: fTok, amount: 1_000_000n })]);
    ck.ok(sim.code === 101, `SEAL ${r.sym}: a Deposit of $1 into the old pool ${short(r.pool)} (market ${w.markets.get(r.market.toBase58())!.m.statusName}) simulates ${sim.name} under 8dc1bbe — nobody can put money where it cannot come out`);
  }
  if (ck.fails.length) throw new Error("the seal check failed: stopping before step 5");
  await conserve("the upgrade");
  stopAfter(4);

  // ------------------------------------------------------------------ 5 new markets on the same Dex
  say("\n[5 new markets: TARGET, the deploy runbook (V2_REV=8dc1bbe) on the same program ids / Dex / portfolios]");
  let TARGET: bigint;
  if (st.steps.target) { TARGET = BigInt(st.steps.target.target); say(`  TARGET $${U(TARGET)} (fixed earlier from $${U(BigInt(st.steps.target.recovered))} recovered)`); }
  else {
    const now = await tokenBal(fTok), recovered = now - funder0, auto = r6Target(recovered > 0n ? recovered : 0n);
    TARGET = process.env.TARGET_USD ? parseUsd(process.env.TARGET_USD) : auto.target;
    ck.ok(TARGET > 0n && 10n * TARGET <= now, `recovered: funder USDC $${U(now)} - $${U(funder0)} before step 1 = $${U(recovered)} -> TARGET $${U(TARGET)} x 10 = $${U(10n * TARGET)}${process.env.TARGET_USD ? " (TARGET_USD override)" : `; $${U(auto.left)} stays in the wallet`}`);
    if (ck.fails.length) throw new Error("no TARGET: stopping");
    st.steps.target = { target: TARGET.toString(), recovered: recovered.toString(), funderUsdc0: funder0.toString(), at: new Date().toISOString() }; saveState();
  }
  if (!st.steps.funded) {
    for (const [n, k, want] of [...PRIZE_NAMES.map((n) => [n, new PublicKey(old.prizes[n]), TARGET] as const), ["ammLp", LP, 2n * TARGET] as const]) {
      const p = parsePortfolio((await acct(conn, k))!);
      if (openLegsOf(p).length && p.capital < want) throw new Error(`${n} holds a position and less than its target: not a state this step expects`);
      if (p.capital < want) await send(`fund.${n}`, [depositCollateral(P, VA, { portfolio: k, depositor: O, sourceToken: fTok, amount: want - p.capital })]);
      else if (p.capital > want && !openLegsOf(p).length) await send(`trim.${n}`, [withdrawCollateral(P, VA, { portfolio: k, owner: O, destToken: fTok, amount: p.capital - want })]);
    }
    st.steps.funded = { at: new Date().toISOString() }; saveState();
  }
  if (!fs.existsSync(NEW_MANI_PATH)) {
    const seed: any = { signatures: {}, usdc: old.usdc, dex: old.dex, cluster: old.cluster,
      prizes: Object.fromEntries(["ammLp", ...PRIZE_NAMES].map((n) => [n, old.prizes[n]])), liquidator: old.liquidator,
      migratedFrom: { manifest: path.basename(MANI_PATH), commit: old.commit, at: new Date().toISOString(), how: "round-5 markets wound down and RESOLVED; insurance_module upgraded in place 08abab6 -> 8dc1bbe; same program ids, same Dex, same prize / LP / takeover portfolios" } };
    fs.mkdirSync(path.dirname(NEW_MANI_PATH), { recursive: true }); writeManifest(NEW_MANI_PATH, seed);
    st.steps.seed = { at: new Date().toISOString() }; saveState();
  }
  if (!st.steps.newMarkets) {
    const env = { ...process.env, V2_REV: "8dc1bbe", V2_MANIFEST: NEW_MANI_PATH, V2_KEY_DIR: KEY_DIR, V2_BUILD_DIR: BUILD, V2_NO_MINT: "1", V2_ROUND: "6", PRIZE_USD: U(TARGET), BUFFER_USD: U(TARGET), BUFFER_AUTH: "wallet", INSURANCE_AUTH: "module",
      INS_COOLDOWN_SLOTS: "0", MAX_FRONT_BPS: "5000", MAX_MOVE_BPS: "5", IM_BPS: "2000", MM_BPS: "1000", LIQ_LAYOUT: "shared", PRIZE_LAYOUT: "pairs", PRIZE_LEVERAGE: "2", AMM_CAPS: "prize", FUND_CAP_8H_BPS: FUND_CAP, FUND_BPS_PER_STEP: FUND_STEP, SOLANA_RPC_URL: rpcUrl };
    await assertCluster(conn, CLUSTER);
    const r = spawnSync("npx", ["tsx", `${REPO}/scripts/lean-v2-deploy.ts`, DEVNET ? "--devnet" : "--live"], { encoding: "utf8", env, maxBuffer: 1 << 26, cwd: REPO });
    for (const l of `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n")) if (l.trim() && !/npm warn/.test(l)) say(`  | ${l}`);
    ck.ok(r.status === 0, `deploy runbook (V2_REV=8dc1bbe) on the existing deployment exited ${r.status}`);
    if (r.status !== 0) throw new Error("step 5 failed: run again to resume (the runbook skips what its manifest records)");
    st.steps.newMarkets = { at: new Date().toISOString() }; saveState();
  }
  await assertBufferAuth("after the deploy runbook");
  await conserve("the new markets");
  stopAfter(5);

  // ------------------------------------------------------------------ 6 manifest + verification
  say("\n[6 new manifest (round 6); verification]");
  const nm = readManifest(NEW_MANI_PATH);
  w = await world(); pl = await pools(w);
  nm.round = 6;
  nm.resolvedMarkets ??= Object.fromEntries(OLD_SYMS.map((s) => { const m = w.markets.get(old.markets[s].market)!.m; return [s, { ...old.markets[s], status: m.statusName, resolvedAt: st.steps.resolved?.at ?? null, bufferLost: String(old.markets[s].bufferDeposited ?? "0"), rewardPot: m.rewardAccrued.toString(), insuranceLeft: m.insurance.toString(),
    note: "round-5 market, RESOLVED by the round-6 migration (stale oracle -> StartWindDown -> Op 13 -> ResolveMarket). Its buffer (bufferAuth zero) went to its reward pot. Its insurance pool is a 2-seed PDA the 8dc1bbe module cannot pay from: it holds the 1,000 dead shares only, and no Deposit lands on a RESOLVED market." }]; }));
  nm.previous ??= { manifest: path.basename(MANI_PATH), round: old.round ?? 5, ammCtx: old.ammVault?.ctx ?? null, buffersLostUsd: U(OLD_SYMS.reduce((a, s) => a + BigInt(old.markets[s].bufferDeposited ?? 0), 0n)), target: old.topup?.perTarget ?? null };
  nm.insuranceModuleUpgrade = { from: OLD.insurance_module.sha256, to: NEW.insurance_module.sha256, at: st.steps.upgrade?.at ?? null, sig: st.steps.upgrade?.sig ?? null, note: "in place, same program id; core / adapter / reward module / matcher are byte-identical in 8dc1bbe and were not touched" };
  nm.buffer = { authMode: "wallet", bufferAuth: O.toBase58(), note: "owner decision 2026-12-08: Market.bufferAuth of the round-6 markets is the funder key — it can withdraw a market's buffer at any time (core op 25). The buffer is OURS, not a locked prize; it still pays bad debt while it is there." };
  nm.topup = { perTarget: U(TARGET), targets: 10, totalUsd: U(10n * TARGET) };
  writeManifest(NEW_MANI_PATH, nm);
  let newBuffers = 0n;
  for (const s of NEW_SYMS) {
    const e = nm.markets[s], mk = new PublicKey(e.market), m = parseMarket((await acct(conn, mk))!), a = parseAdapterConfig((await acct(conn, new PublicKey(e.adapterCfg)))!);
    const pool3 = deriveInsPool(INSM, mk, 0n)[0], pool2 = deriveInsPool(INSM, mk)[0], pb = await acct(conn, pool3), rc = pl.receipts.length ? (await discoverModuleInsReceipts(conn, INSM, { pool: pool3 })) : [];
    newBuffers += m.buffer ?? 0n;
    ck.ok(m.status === STATUS.ACTIVE && Number(m.funding?.maxFund8hBps ?? -1) === Number(FUND_CAP) && a.fundingBpsPerStep === BigInt(FUND_STEP) && m.maxFrontBps === 5000n && m.maxMoveBps === 5n && m.imBps === 2000n && m.mmBps === 1000n && m.liqFeeBps === 50n && m.oiLong > 0n && m.oiLong === m.oiShort,
      `new ${s} ${e.market} (id ${m.marketId}): ACTIVE, funding cap ${m.funding?.maxFund8hBps} bps / 8 h + adapter fundingBpsPerStep ${a.fundingBpsPerStep}, maxFrontBps ${m.maxFrontBps}, maxMove ${m.maxMoveBps}, IM ${m.imBps} / MM ${m.mmBps}, liqFee ${m.liqFeeBps}, oi ${m.oiLong}/${m.oiShort}`);
    ck.ok(!!pb && m.insuranceAuth?.equals(pool3) === true && !pool3.equals(pool2) && (await acct(conn, pool2)) === null && parseInsPool(pb).cooldownSlots === 0n && m.insurance >= TARGET && rc.some((x) => x.data.owner.equals(O) && x.address.toBase58() === e.insReceipt && x.data.shares === TARGET - DEAD_INS_SHARES),
      `new ${s} insurance: $${U(m.insurance)} in the 3-seed pool ${pool3.toBase58()} (cooldown 0 in the seeds; nothing exists at the 2-seed address), our receipt ${e.insReceipt} holds ${TARGET - DEAD_INS_SHARES} shares; anybody may deposit next to it and withdraw`);
    const mine = await simulate(conn, O, [withdrawBuffer(P, VA, { market: mk, bufferAuth: O, destToken: fTok, amount: 1_000_000n })]);
    const stranger = Keypair.generate().publicKey, theirs = await simulate(conn, O, [withdrawBuffer(P, VA, { market: mk, bufferAuth: stranger, destToken: fTok, amount: 1_000_000n })]);
    ck.ok((m.buffer ?? 0n) === TARGET && m.bufferAuth?.equals(O) === true && mine.ok && theirs.code === 102, `new ${s} buffer: $${U(m.buffer ?? 0n)}, bufferAuth = the funder ${O.toBase58()}; op 25 WithdrawBuffer of $1 signed by the funder simulates ${mine.name}, by any other key ${theirs.name} (simulated only: nothing was withdrawn)`);
  }
  const nctx = parseOracleAmmCtx((await acct(conn, new PublicKey(nm.ammVault.ctx)))!), lp1 = parsePortfolio((await acct(conn, LP))!);
  ck.ok(nctx.lpPfl?.equals(LP) === true && lp1.matcherCtx.toBase58() === nm.ammVault.ctx && nctx.slots.length === 2 && nm.ammVault.ctx !== old.ammVault.ctx, `new OracleAmm ctx ${nm.ammVault.ctx}: pinned to the LP ${LP.toBase58()}, LP bound to it, market ids ${nctx.allowedMarkets.join(", ")}; LP capital $${U(lp1.capital)}`);
  const d = parseDex((await acct(conn, DEX))!);
  ck.ok(d.totalBuffer === newBuffers && newBuffers === 2n * TARGET, `Dex buffers: $${U(d.totalBuffer ?? 0n)} = the two new buffers (the old ones are in the old markets' reward pots)`);
  for (const s of OLD_SYMS) { const m = w.markets.get(old.markets[s].market)!.m; ck.ok(m.status === STATUS.RESOLVED, `old ${s} ${old.markets[s].market}: ${m.statusName}`); }
  let thirdEnd = 0n; for (const row of w.pfls.filter((r) => !r.ours)) thirdEnd += row.p.capital + row.p.totalLockedMm;
  ck.ok(thirdEnd >= thirdAfter, `third-party collateral on the Dex: $${U(thirdEnd)} (after the wind-down: $${U(thirdAfter)}) — untouched by steps 4-6`);
  const c = await conserve("the migration");
  const nm2 = readManifest(NEW_MANI_PATH); nm2.verifiedAt = new Date().toISOString(); nm2.conservation = c.line; nm2.round6CompleteAt = new Date().toISOString(); writeManifest(NEW_MANI_PATH, nm2);
  st.steps.done = { at: new Date().toISOString(), conservation: c.line }; saveState();
  say(`\nR6-MIGRATE ${MODE.toUpperCase()}: ${ck.pass} ok, ${ck.fails.length} failed -> ${NEW_MANI_PATH} (state ${STATE_PATH})`);
  say(`OPERATOR NOW — the new markets have NO keeper and NO liquidator until you do this, and a market whose oracle is not updated for 9,000 slots (~30 min) can be wound down by anybody: (1) kill the running liquidator (it serves ${path.basename(MANI_PATH)}; its lock is per market set, so it would NOT stop a second one from starting); (2) rm ${KEEPERS_PAUSE} ${LIQ_PAUSE} — scripts/lean-r5-keepers-start.sh and scripts/lean-r5-liquidator-start.sh (cron, every 5 minutes; or by hand) pick ${path.basename(NEW_MANI_PATH)}: keepers for the two new markets only, one liquidator over them; (3) monitor: LEAN_MANIFEST=${path.basename(NEW_MANI_PATH)}; (4) README: npx tsx scripts/lean-r6-readme.ts`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.message ?? e)).slice(0, 1200)); process.exit(1); });
