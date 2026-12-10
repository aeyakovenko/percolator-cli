/** ROUND 8 -> ROUND 9: move the live bounty onto the build abi.ts pins (LEAN_REV / LEAN_CODE: percolator-lean 27bc839),
 *  upgrading ALL SIX programs IN PLACE (same ids): percolator, oracle_adapter, reward_module (no layout / opcode
 *  change: safe under live accounts, possibly upgraded by the operator beforehand — then skipped here),
 *  insurance_module (receipts 104 -> 136 B; insurance AND buffer pools),
 *  percolator_vault (vault 264 -> 296 B, receipts 88 -> 152 B, a withdraw queue) and oracle_amm_matcher (ctx 1,712 ->
 *  1,792 B, an exit cooldown). The new builds answer InvalidAccountData to EVERY op on an old-layout account (104 B
 *  insurance receipt incl. Cancel / Withdraw / Close, 264 / 88 B vault accounts, any quote against a 1,712 B ctx, also
 *  reduce-only: lean-devnet/9f41737/logs, lean-devnet/f09ce3f/logs). So everything of ours leaves the round-8 accounts
 *  FIRST, while the old code is live, and comes back on NEW markets, pools, vault and ctx. The round-8 insurance pools (160 B) are frozen as well (the new
 *  module serves pools of INS_POOL_SIZE only): what stays in them — their 1,000 dead shares — is unreachable for good.
 *
 *    npx tsx scripts/lean-mainnet-r9-migrate.ts                 DRY (default): the MAINNET plan against the live state
 *                                                               (lean-mainnet-v5.json). Reads and simulates only:
 *                                                               nothing is sent, no file is written.
 *    R9_MANIFEST=<devnet mirror> R9_NEW_MANIFEST=<out> R9_KEY_DIR=<its keys> npx tsx scripts/lean-mainnet-r9-migrate.ts --devnet
 *    CONFIRM_MAINNET=yes npx tsx scripts/lean-mainnet-r9-migrate.ts --live                 MAINNET
 *    --until=N        stop (exit 0) after step N (0..6)
 *    --finish-smoke   only the end of step 6: withdraw the $1 smoke receipts (four pools, the vault) once their queued
 *                     requests have matured, close them (a plain re-run does the same)
 *  Exit codes: 0 done / stopped by --until; 1 a check failed or an error; 75 step 2 is WAITING for the insurance queue
 *  (nothing is wrong: run it again after the slot it prints).
 *
 *  Steps (recorded in the state file; every step also looks at the chain and skips what is done: a stopped run is
 *  resumed by running it again). V == SPL == C + I + R + F + B is checked after every step. This script signs with the
 *  funder key only, for portfolios / receipts / buffers that are the funder's, and never names anybody else's portfolio
 *  (the old LP portfolio belongs to our vault's PDA: it is named, never signed for).
 *    0 preflight   the six programs (code == the round-8 pin or already the new pin, upgrade authority = the funder,
 *                  code space / ExtendProgram need), EVERY account owned by insurance_module / percolator_vault /
 *                  oracle_amm_matcher classified (ours / dead / THIRD PARTY), every portfolio on the Dex, the money,
 *                  the plan (incl. the deploy runbook's own DRY), the waits, simulations. A third party on an account
 *                  the upgrade would freeze = STOP with nothing sent.
 *    1 queue+close FIRST RequestWithdraw of all shares on EVERY 104 B insurance receipt of the funder (the pools' withdraw
 *                  delay then runs while we unwind; the receipts stay exposed and the insurance keeps backing the
 *                  positions meanwhile), then — a taker whose equity is below its initial margin is topped up with our
 *                  own collateral first, else every reducing AMM fill fails 107 (see topUp) — the canary and the cross are
 *                  closed reduce-only against the vault's ctx
 *                  (maxFillQty slices, own Pyth cranks whenever the mark is older than 25 slots), pending gains realised with
 *                  RefreshLeg (takers first, then the LP): the LP ends flat with zero posPnl. REFUSED while a third
 *                  party or the liquidator's takeover portfolio holds a leg.
 *    2 withdraw    ONE WithdrawVault of all our vault shares (the 88 B receipt closes itself), the cross / canary
 *                  collateral, both buffers (core op 25, bufferAuth = the funder), then — after the unlock slot (waits
 *                  R9_QUEUE_WAIT_S, else exit 75) — Withdraw of our insurance receipts and CloseReceipt of EVERY 104 B
 *                  receipt of the funder (they can never be closed after the upgrade).
 *    3 upgrade     per program percolator, oracle_adapter, reward_module, insurance_module, percolator_vault, oracle_amm_matcher (skipped when the
 *                  on-chain hash is already the new pin): gate (no old-layout receipt / vault share / ctx inventory of
 *                  ANYBODY, nothing of a third party) -> ExtendProgram when the code space is too small -> write-buffer
 *                  (buffer key 0600 in the key dir) -> buffer == the local pinned ELF -> gate AGAIN -> ONE Upgrade
 *                  transaction -> on-chain sha256 == abi.ts LEAN_CODE, rest zero, no leftover buffer.
 *                  ROLLBACK is possible only until step 4 deposits on new-layout accounts (a one-way door after that).
 *    4 new markets TARGET = floor((recovered - smoke reserve - canary) / 10) to the cent, FIXED in the state file (a
 *                  resumed run never recomputes it). scripts/lean-v2-deploy.ts on the same program ids and Dex,
 *                  V2_ROUND=9: BTC + ETH, IM 500 / MM 250, maxMove 5, funding cap 5 bps / 8 h step 1, maxFrontBps 5000,
 *                  insurance pools AND buffer pools (BUFFER_AUTH=module: Market.bufferAuth = the module's buffer-pool
 *                  PDA) with withdraw delays, $TARGET on each of the four 136 B receipts, NOTHING queued; a NEW 296 B
 *                  vault (lockup + withdraw delay) as the LP of a NEW 1,792 B ctx (cooldown; inert for a vault-owned
 *                  LP), probe fill before funding, cross at the IM limit (cross + LP = 6 x TARGET); then
 *                  scripts/lean-canary.ts.
 *    5 manifest    R9_NEW_MANIFEST (lean-mainnet-v6.json): round 9, the round-8 markets under `retiredMarkets`.
 *                  Verification incl. the standing rule on the new state — which CHANGES: bufferAuth is now the
 *                  module's buffer-pool PDA (our buffer = shares on our receipt, out through the queue), no longer the
 *                  funder wallet; the recovery levers are the upgrade authority and our receipts.
 *    6 smoke       tiny, our own money: an OracleAmm fill opened and closed on both markets; RefreshLeg of both cross
 *                  legs in one transaction; per pool of BOTH kinds $1 on a fresh signed 136 B receipt with minShares
 *                  (+1 -> 510), Withdraw without a request 511, RequestWithdraw, early Withdraw 513, second request
 *                  514, after the delay Withdraw (paid == the client's insQueuedWithdrawPayout) + CloseReceipt; a 104 B
 *                  receipt refused; the funder's core op 25 / op 9 refused 102; vault: $1 on a fresh 152 B receipt,
 *                  WithdrawVault inside the lockup / without a request refused, RequestWithdrawVault, early withdraw
 *                  refused, after delay + lockup WithdrawVault; keepers and liquidator seen on the new manifest;
 *                  funding moving. --finish-smoke for the queued parts.
 *  NOT done here: no keeper, liquidator or monitor is stopped or started (the commands are printed). The OLD keepers and
 *  liquidator (round-8 client) keep running through steps 1-2 and must be stopped BEFORE step 3 (after the upgrades they
 *  cannot read the new accounts; this checkout cannot read the old ones). The DRY prints the numbered operator steps.
 *
 *  Third-party rule. STOP (nothing sent) on: a 104 B insurance receipt or an 88 B vault receipt of another owner, shares
 *  of another owner in a 264 B vault, a 1,712 B ctx whose LP holds inventory or cannot be read, a leg on any portfolio
 *  that is not ours (the liquidator's takeover portfolio included), an account of the three programs this script does
 *  not understand. NOT a stop: collateral without a leg on somebody's portfolio (the core is not upgraded: its owner
 *  withdraws it whenever he likes). An EMPTY 104 B receipt of a third party (no money, its rent would be frozen) is a
 *  STOP unless R9_ACCEPT_EMPTY_THIRD_RECEIPTS=yes.
 *
 *  Env: R9_MANIFEST, R9_NEW_MANIFEST, R9_KEY_DIR, R9_STATE, R9_IM_BPS (500), R9_MM_BPS (250), R9_LEVERAGE (max),
 *  R9_INS_DELAY_SLOTS (2800), R9_BUF_DELAY_SLOTS (2800), R9_VAULT_LOCKUP_SLOTS (2800), R9_VAULT_DELAY_SLOTS (2800),
 *  R9_AMM_COOLDOWN_SLOTS (2800), R9_SMOKE_USD (15), R9_CANARY_USD (10), R9_SMOKE_WAIT_S (420), R9_QUEUE_WAIT_S (1500),
 *  R9_LIQ_HEALTH, R9_ACCEPT_EMPTY_THIRD_RECEIPTS, R9_TOPUP_CUSHION_BPS (300),  TARGET_USD, FUND_CAP_8H_BPS, FUND_BPS_PER_STEP, V2_BUILD_DIR,
 *  SOLANA_CLI, SOLANA_RPC_URL; --devnet only: V2_TEST_ABORT_AFTER (the runbook's resume hook), R9_MIN_CANARY_LEV
 *  (18: the canary's leverage floor, for a mirror whose ctx has no room for a full-leverage canary), R9_TEST_WALLET_FREE_USD
 *  (pretend the wallet holds only this much when a top-up is sized: forces the buffer-first path). No secret is printed. */
import { Keypair, PublicKey, SystemProgram, SYSVAR_CLOCK_PUBKEY, SYSVAR_RENT_PUBKEY, TransactionInstruction, type AccountMeta } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  LEAN_CODE, LEAN_PROGRAMS, LEAN_REV, assertCluster, maskSecrets, manifestAbi, TRADE_MODE, SIDE, STATUS, MARKET_SIZE, ADAPTER_CFG_SIZE, REWARD_CFG_SIZE, PORTFOLIO_SIZE, ORACLE_AMM_CTX_SIZE,
  INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, MAGIC_INS_POOL, MAGIC_INS_RECEIPT, DEAD_INS_SHARES, INS_POOL_MIN_RENT_LAMPORTS,
  tradeWithMatcher, withLegRefresh, refreshLeg, withdrawCollateral, depositCollateral, withdrawBuffer, withdrawInsurance, snapshotDex, deriveDexVault, deriveOracleAuth, deriveRewAuth,
  deriveInsPool, insWithdraw, insDeposit, insRequestWithdraw, insCloseReceipt, parseInsPool, parseModuleInsReceipt, insShareValue, insDepositMint, insPoolView, insQueuedWithdrawProblem, insQueuedWithdrawPayout, insWithdrawPayout,
  PV_VAULT_SIZE, PV_RECEIPT_SIZE, DEAD_PV_SHARES, deriveVaultAuthority, pvDeposit, pvWithdraw, pvRequestWithdraw, parsePvVault, parsePvReceipt, pvWithdrawProblem, pvWithdrawPayout, pvQueuedPayout, vaultMaxBurn,
  parseMarket, parsePortfolio, parseOracleAmmCtx, parseAdapterConfig, oracleAmmTradeFresh, marketState, portfolioState, unsettledPnl, notionalAtMark, oracleFundingNetE6, adverseMoves, fmtX, fmtPct, fmtMove,
  type ClusterName, type VaultAccounts, type Portfolio, type Market, type MktState, type LeanProgram, type InsPoolKind,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, keypairFile, Checks, conservation, programCodeHash, parseUsd, sleep, errName, customCode, pythCranker, simulate as simulateOnce } from "./_lean-lib.js";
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
if (DEVNET && (!process.env.R9_MANIFEST || !process.env.R9_KEY_DIR || !process.env.R9_NEW_MANIFEST)) throw new Error("--devnet needs R9_MANIFEST (the mirror's manifest), R9_KEY_DIR (its key directory) and R9_NEW_MANIFEST");
const MANI_PATH = path.resolve(process.env.R9_MANIFEST ?? `${REPO}/lean-mainnet-v5.json`);
const NEW_MANI_PATH = path.resolve(process.env.R9_NEW_MANIFEST ?? `${REPO}/lean-mainnet-v6.json`);
const KEY_DIR = process.env.R9_KEY_DIR ?? `${HOME}/.config/solana/lean-v2`;
const STATE_PATH = process.env.R9_STATE ?? NEW_MANI_PATH.replace(/\.json$/, ".migrate-state.json");
if (NEW_MANI_PATH === MANI_PATH) throw new Error("R9_NEW_MANIFEST must not be the round-8 manifest (it is never rewritten)");
const BUILD = process.env.V2_BUILD_DIR ?? `/home/ubuntu/build-tree/${LEAN_REV}/percolator-lean/build`;
const SOLANA_CLI = process.env.SOLANA_CLI ?? `${HOME}/.local/agave-latest/bin/solana`;
const rpcUrl = process.env.SOLANA_RPC_URL ?? `https://${CLUSTER}.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = makeConn(rpcUrl);
const FUNDER_KEY = `${HOME}/.config/solana/id.json`;
const funder = loadKp(FUNDER_KEY), O = funder.publicKey;
const IM_BPS = process.env.R9_IM_BPS ?? "500", MM_BPS = process.env.R9_MM_BPS ?? "250", LEVERAGE = process.env.R9_LEVERAGE ?? "max";
const FUND_CAP = process.env.FUND_CAP_8H_BPS ?? "5", FUND_STEP = process.env.FUND_BPS_PER_STEP ?? "1";
const INS_DELAY = BigInt(process.env.R9_INS_DELAY_SLOTS ?? "2800"), BUF_DELAY = BigInt(process.env.R9_BUF_DELAY_SLOTS ?? "2800");
const VAULT_LOCKUP = BigInt(process.env.R9_VAULT_LOCKUP_SLOTS ?? "2800"), VAULT_DELAY = BigInt(process.env.R9_VAULT_DELAY_SLOTS ?? "2800"), AMM_COOLDOWN = BigInt(process.env.R9_AMM_COOLDOWN_SLOTS ?? "2800");
const SMOKE_USD = parseUsd(process.env.R9_SMOKE_USD ?? "15"), CANARY_USD = parseUsd(process.env.R9_CANARY_USD ?? "10"), RESERVE = SMOKE_USD + CANARY_USD;
const SMOKE_WAIT_S = Number(process.env.R9_SMOKE_WAIT_S ?? "420"), QUEUE_WAIT_S = Number(process.env.R9_QUEUE_WAIT_S ?? "1500");
/** step 1 tops a taker's collateral up to its initial margin + this cushion before it is closed (see topUp) */
const TOPUP_CUSHION_BPS = BigInt(process.env.R9_TOPUP_CUSHION_BPS ?? "300");
if (process.env.R9_TEST_WALLET_FREE_USD && !DEVNET) throw new Error("R9_TEST_WALLET_FREE_USD is a --devnet rehearsal knob");
const ACCEPT_EMPTY_THIRD = process.env.R9_ACCEPT_EMPTY_THIRD_RECEIPTS === "yes";
if ((process.env.V2_TEST_ABORT_AFTER || process.env.R9_MIN_CANARY_LEV) && !DEVNET) throw new Error("V2_TEST_ABORT_AFTER and R9_MIN_CANARY_LEV are --devnet rehearsal knobs");
/** the standing rule's floor on the cross position, as opened (bps of its equity) */
const MIN_CROSS_LEV_BPS = 180_000n;
/** the same floor for the canary (R9_MIN_CANARY_LEV, --devnet only: a rehearsal whose ctx has no room for a $10 canary lowers it) */
const MIN_CANARY_LEV_BPS = BigInt(Math.round(Number(process.env.R9_MIN_CANARY_LEV ?? "18") * 10_000));
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const NEW_SYMS = ["BTC", "ETH"] as const;
const POOL_KINDS: readonly InsPoolKind[] = [0, 1];
const kindName = (k: InsPoolKind) => (k === 1 ? "buffer" : "insurance");

// ------------------------------------------------------------------ THE ONLY LEGACY IN THIS FILE
/** Round 8 = percolator-lean 2bb0aa2: the ELFs this migration replaces and the account layouts it winds down. The
 *  client (src/lean) speaks f09ce3f only, so the round-8 close-out is built HERE from raw offsets and instruction
 *  bytes (reference: the 911f3c5 client, scripts/_r9-inplace-devnet.ts, scripts/_r9-vault-mainnet-scan.ts). */
const OLD = {
  rev: "2bb0aa2",
  code: {
    percolator: { len: 86_944, sha256: "723105606b8e60285ef1186a20ac4f02583e14515cb58e329aac29d2a3bdc650" },
    oracle_adapter: { len: 22_240, sha256: "7efbdbb49b3b5ab191c7b6021468124e26656bd371c91d76ca7211981b93fdbf" },
    reward_module: { len: 25_320, sha256: "2adc384279c38235ad9b309cb73f709711f5f49ff4406c8f3e9b432a715828dd" },
    insurance_module: { len: 19_120, sha256: "0eb4e2422a8e90fa056d8fa65466776aeac2dd150bd9ea051fcfc5972e2c97a3" },
    oracle_amm_matcher: { len: 25_912, sha256: "f162e6926b2292fb54dfb71eb0fefe31c7d2f413ff7f4d74b4ab65ad7ab3156f" },
    percolator_vault: { len: 31_248, sha256: "2aa0f108032003e0f72e390d2b701c7db80e59bc3af6765d20d1fe2c966ebdcb" },
  } as Partial<Record<LeanProgram, { len: number; sha256: string }>>,
  insReceipt: 104, insReceiptR7: 88, insPoolR7: 152, insPool160: 160, pvVault: 264, pvReceipt: 88, ctx: 1712,
  /** offsets shared by both layouts of each account (the new ones only append) */
  insRec: { shares: 8, pool: 16, owner: 48, pending: 88, unlock: 96 }, insPool: { kind: 5, cooldown: 8, totalShares: 16, dex: 56, market: 88, delay: 152 },
  pv: { dex: 40, portfolio: 72, lockup: 136, totalShares: 152 }, pvRec: { vault: 8, owner: 40, shares: 72, lastDeposit: 80 },
  amm: { lpPfl: 80, dex: 112, allowedCount: 169, allowedMarkets: 176, slotsBase: 304, slotsBaseNew: 384, slotStride: 176, slotMaxInv: 8, slotMaxFill: 16, slotFeed: 40 },
  magic: { PVLT: 0x544c5650, PVLR: 0x524c5650, MRET: 0x5445524d, DEAD: 0x44414544 },
} as const;
/** the programs step 3 upgrades, in this order. percolator, oracle_adapter and reward_module change no layout and no
 *  opcode (safe under live round-8 accounts: the operator may have upgraded them before this migration — a program
 *  whose on-chain hash already is the pin is skipped, and the close-out of steps 1-2 runs under either build of them);
 *  insurance_module, percolator_vault and oracle_amm_matcher change layouts and need their old accounts empty. */
/** Builds BETWEEN round 8 and the pin that the three layout-neutral programs may already run (an operator upgraded
 *  them in place ahead of the migration, or the pin moved after that): accepted as "to be upgraded" exactly like the
 *  round-8 build. NEVER for insurance_module / percolator_vault / oracle_amm_matcher: their intermediate builds have
 *  other account layouts, so anything but the round-8 ELF or the pin is a STOP. */
const PRIOR: Partial<Record<LeanProgram, { rev: string; len: number; sha256: string }[]>> = {
  // 6addc73 = what the operator put on MAINNET for these three on 2026-12-10 (lean-mainnet-v5.json records it)
  percolator: [{ rev: "6addc73", len: 90_472, sha256: "7f1b1f4f6802c1ba6d056935a8c213ff12205bc3798cffe70da1195d3a114f00" }, { rev: "27bc839", len: 87_552, sha256: "1bf384fd0f1d045b9d1d6664c795b4bc481a8061eace8e49f8f83cd0f64566e7" }],
  oracle_adapter: [{ rev: "6addc73 (= efb6525)", len: 23_848, sha256: "61f1be99c27af91f249da9035303fa71283805b82b0b80534d9f8ac846367b18" }],
  reward_module: [{ rev: "6addc73 (= efb6525)", len: 27_112, sha256: "c6350f5297b41392e34fef6752b56f9632d033acddaaf440357a312766ebde89" }, { rev: "96d7760", len: 26_096, sha256: "a97a8d6716261026131b7a86ccd99ec4a970b7ab8bbb148f0f9612f544cce9a6" }],
};
/** the not-yet-pinned build each program was last seen running (set by codeState) */
const CUR = new Map<LeanProgram, { rev: string; len: number; sha256: string }>();
const UPGRADES: readonly LeanProgram[] = ["percolator", "oracle_adapter", "reward_module", "insurance_module", "percolator_vault", "oracle_amm_matcher"];

const ck = new Checks();
const say = (l: string) => console.log(maskSecrets(l));
const short = (k: PublicKey | string) => `${String(k).slice(0, 8)}…`;
const sol = (lamports: number | bigint) => (Number(lamports) / 1e9).toFixed(5);
const old = readManifest(MANI_PATH);
if (manifestAbi(old) !== "v2") throw new Error(`${MANI_PATH} is not a v2 manifest`);
if ((String(old.cluster ?? "mainnet").startsWith("devnet") ? "devnet" : "mainnet") !== CLUSTER) throw new Error(`${MANI_PATH} is a ${old.cluster} manifest, this run is ${CLUSTER}`);
if (old.prizes?.layout !== "cross-amm" || !old.prizes?.userCross || !old.ammVault?.vault?.state || Number(old.round) !== 8) throw new Error(`${MANI_PATH} is not a round-8 manifest (cross-amm with a PercolatorVault LP)`);
const st: any = EXEC && fs.existsSync(STATE_PATH) ? JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) : { steps: {}, signatures: {}, smoke: {} };
st.smoke ??= {}; st.queue ??= {}; st.steps.upgraded ??= {};
const saveState = () => { if (EXEC) { fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true }); const t = `${STATE_PATH}.tmp-${process.pid}`; fs.writeFileSync(t, JSON.stringify(st, null, 2) + "\n"); fs.renameSync(t, STATE_PATH); } };

const P = new PublicKey(old.percolator), ADP = new PublicKey(old.oracleAdapter), RM = new PublicKey(old.rewardModule), INSM = new PublicKey(old.insuranceModule), DEX = new PublicKey(old.dex), MINT = new PublicKey(old.usdc);
const AMM = new PublicKey(old.oracleAmmMatcher), PV = new PublicKey(old.percolatorVault);
const PROG_ID: Record<LeanProgram, PublicKey> = Object.fromEntries(LEAN_PROGRAMS.map((p) => [p, new PublicKey(old.programs[p].id)])) as any;
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const OLD_LP = new PublicKey(old.ammVault.vault.portfolio), OLD_CTX = new PublicKey(old.ammVault.ctx), OLD_CROSS = new PublicKey(old.prizes.userCross);
const OLD_VAULT = new PublicKey(old.ammVault.vault.state), OLD_VAULT_AUTH = deriveVaultAuthority(PV, OLD_VAULT)[0];
const OLD_CANARY = old.canary?.portfolio ? new PublicKey(old.canary.portfolio) : null;
const OLD_SYMS = Object.keys(old.markets) as string[];
const oldKey = (s: string) => new PublicKey(old.markets[s].market);
const symOf = new Map<string, string>(OLD_SYMS.map((s) => [old.markets[s].market as string, `old ${s}`]));
/** every portfolio this script may name. All are owned by the funder — except the LP portfolios, which belong to a
 *  vault PDA (VAULT_LP: portfolio -> the owner it must have); those are named in fills / RefreshLeg, never signed for. */
const OURS = new Map<string, string>([[OLD_CROSS.toBase58(), "userCross"], [OLD_LP.toBase58(), "ammLp"], ...(OLD_CANARY ? [[OLD_CANARY.toBase58(), "canary"] as [string, string]] : [])]);
const VAULT_LP = new Map<string, string>([[OLD_LP.toBase58(), OLD_VAULT_AUTH.toBase58()]]);
/** the positions step 1 closes against the LP (the canary first: the small one proves the route) */
const OLD_TAKERS = [...(OLD_CANARY ? [OLD_CANARY] : []), OLD_CROSS];
const LIQ = new Set<string>(Object.values<string>(old.liquidator?.portfolios ?? {}));
const LIQ_OWNER: string | undefined = old.liquidator?.owner;
const tokenBal = (k: PublicKey) => conn.getTokenAccountBalance(k).then((b) => BigInt(b.value.amount)).catch(() => 0n);
const j = (x: any) => JSON.parse(JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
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

// ------------------------------------------------------------------ raw builders of the 2bb0aa2 ops (legacy)
const wA = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const rA = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });
const opU64 = (op: number, ...v: bigint[]) => { const b = Buffer.alloc(1 + 8 * v.length); b.writeUInt8(op, 0); v.forEach((x, i) => b.writeBigUInt64LE(x, 1 + 8 * i)); return b; };
const legacy = {
  /** insurance_module Withdraw (op 2) on a 104 B receipt: pool, receipt, owner(S), dex, market, destToken, mint, dexVault, token program, percolator */
  insWithdraw: (pool: PublicKey, market: PublicKey, receipt: PublicKey, burn: bigint) => new TransactionInstruction({ programId: INSM, data: opU64(2, burn),
    keys: [wA(pool), wA(receipt), rA(O, true), wA(DEX), wA(market), wA(fTok), rA(MINT), wA(VA.vault), rA(TOKEN_PROGRAM_ID), rA(P)] }),
  /** RequestWithdraw (op 4) in the 4-account form [pool, receipt, owner(S), market]: accepted by 2bb0aa2 AND by 9f41737 */
  insRequest: (pool: PublicKey, market: PublicKey, receipt: PublicKey, shares: bigint) => new TransactionInstruction({ programId: INSM, data: opU64(4, shares), keys: [rA(pool), wA(receipt), rA(O, true), rA(market)] }),
  insCancel: (receipt: PublicKey) => new TransactionInstruction({ programId: INSM, data: Buffer.from([5]), keys: [wA(receipt), rA(O, true)] }),
  insClose: (receipt: PublicKey) => new TransactionInstruction({ programId: INSM, data: Buffer.from([3]), keys: [wA(receipt), wA(O, true)] }),
  /** percolator_vault WithdrawVault (op 3) on a 264 B vault / 88 B receipt (+ the markets of the LP's open legs) */
  pvWithdraw: (vault: PublicKey, receipt: PublicKey, lp: PublicKey, burn: bigint, openLegMarkets: PublicKey[] = []) => new TransactionInstruction({ programId: PV, data: opU64(3, burn),
    keys: [wA(vault), wA(receipt), wA(O, true), wA(fTok), wA(DEX), wA(lp), rA(deriveVaultAuthority(PV, vault)[0]), rA(MINT), wA(VA.vault), rA(TOKEN_PROGRAM_ID), rA(P), ...openLegMarkets.map((m) => rA(m))] }),
};
/** the per-market slots of a ctx of either layout (what a fill needs: the feed account, the fill cap) */
function ctxSlots(d: Buffer) {
  const base = d.length === OLD.ctx ? OLD.amm.slotsBase : OLD.amm.slotsBaseNew, n = Math.min(d.readUInt8(OLD.amm.allowedCount), 8);
  return Array.from({ length: n }, (_, i) => { const s = base + i * OLD.amm.slotStride; return { marketId: d.readBigUInt64LE(OLD.amm.allowedMarkets + 8 * i), maxInvQty: d.readBigUInt64LE(s + OLD.amm.slotMaxInv), maxFillQty: d.readBigUInt64LE(s + OLD.amm.slotMaxFill), feed: new PublicKey(d.subarray(s + OLD.amm.slotFeed, s + OLD.amm.slotFeed + 32)) }; });
}
/** a reduce-only OracleAmm fill (TradeWithMatcher mode 1) of `qty` of a taker's leg against the OLD ctx: the core
 *  instruction is unchanged, only the ctx is read raw (the client's oracleAmmTradeFresh refuses a 1,712 B ctx) */
async function closeIxs(taker: PublicKey, market: PublicKey, takerIsLong: boolean, qty: bigint) {
  const m = parseMarket((await acct(conn, market))!), slot = ctxSlots((await acct(conn, OLD_CTX))!).find((x) => x.marketId === m.marketId);
  if (!slot) throw new Error(`market id ${m.marketId} is not in the old ctx`);
  const q = qty > slot.maxFillQty ? slot.maxFillQty : qty;
  const base = tradeWithMatcher(P, { dex: DEX, takerPortfolio: taker, taker: O, lpPortfolio: OLD_LP, matcherProgram: AMM, matcherCtx: OLD_CTX, extraAccounts: [slot.feed], legs: [{ market, mode: TRADE_MODE.CLOSE, takerIsLong, maxQty: q, limitPrice: takerIsLong ? 1n : m.markPrice * 2n }] });
  return { ixs: (await withLegRefresh(conn, [base], { percolator: P })).instructions, q };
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
    pfls.push({ key: x.address, p, name: OURS.get(k) ?? (LIQ.has(k) ? "liquidator" : p.owner.equals(O) ? "of the funder, not in the manifest (never named)" : "third party"), ours: OURS.has(k), pend });
  });
  foreignPfls = new Set(pfls.filter((r) => !r.ours).map((r) => r.key.toBase58()));
  return { slot, markets, mk, pfls };
}
const row = (w: World, k: PublicKey) => { const r = w.pfls.find((x) => x.key.equals(k)); if (!r) throw new Error(`portfolio ${k.toBase58()} not found on the Dex`); return r; };
const equityOf = (r: PRow) => r.p.capital + r.p.totalLockedMm + r.p.legs.reduce((a, l) => a + l.posPnl, 0n) + r.pend;
const legsStr = (w: World, p: Portfolio) => openLegs(p).map((l) => `${l.side === SIDE.LONG ? "LONG" : "SHORT"} ${l.rawBasis} ${w.markets.get(l.market.toBase58())?.sym ?? l.marketId}`).join(" + ") || "flat";
const legQty = (p: Portfolio, market: PublicKey, side: number) => p.legs.find((l) => l.market.equals(market) && l.side === side && l.rawBasis > 0n)?.rawBasis ?? 0n;
const conserve = async (what: string) => { const c = await conservation(conn, P, DEX); ck.ok(c.ok, `conservation after ${what}: V == SPL == C + I + R + F + B ${c.line}`); return c; };
const stopAfter = (n: number) => { if (EXEC && UNTIL === n) { say(`\nR9-MIGRATE ${MODE.toUpperCase()}: stopped after step ${n} (--until=${n}): ${ck.pass} ok, ${ck.fails.length} failed (state ${STATE_PATH})`); process.exit(ck.fails.length ? 1 : 0); } };
async function slotMs(): Promise<number> {
  const ps = await conn.getRecentPerformanceSamples(30).catch(() => []);
  const slots = ps.reduce((a, x) => a + x.numSlots, 0), secs = ps.reduce((a, x) => a + x.samplePeriodSecs, 0);
  return slots > 0 ? (secs * 1000) / slots : 400;
}
/** wait for `target` (a slot) up to `waitS` seconds; true when it has passed */
async function waitSlot(target: bigint, waitS: number, what: string): Promise<boolean> {
  const t0 = Date.now(); let slot = BigInt(await conn.getSlot("confirmed"));
  if (slot < target) say(`    ${what}: unlock slot ${target}, now ${slot}: ${target - slot} slots = ~${Math.round((Number(target - slot) * (await slotMs())) / 1000)} s; waiting up to ${waitS} s`);
  while (slot < target && (Date.now() - t0) / 1000 < waitS) { await sleep(Math.min(15_000, Math.max(1_000, Number(target - slot) * 300))); slot = BigInt(await conn.getSlot("confirmed")); }
  return slot >= target;
}

// ------------------------------------------------------------------ every account of the three programs with layouts (any size)
interface InsPoolRow { key: PublicKey; size: number; kind: number; cooldown: bigint; delay: bigint; totalShares: bigint; market: PublicKey; dex: PublicKey }
interface InsRcRow { key: PublicKey; size: number; lamports: number; shares: bigint; pool: PublicKey; owner: PublicKey; ours: boolean; pending: bigint; unlock: bigint }
interface PvRcRow { key: PublicKey; size: number; lamports: number; vault: PublicKey; owner: PublicKey; ours: boolean; shares: bigint; lastDeposit: bigint }
interface PvVaultRow { key: PublicKey; size: number; dex: PublicKey; portfolio: PublicKey; authority: PublicKey; lockup: bigint; totalShares: bigint; receipts: PvRcRow[]; cls: "ours" | "dead" | "third" }
interface CtxRow { key: PublicKey; size: number; lp: PublicKey | null; dex: PublicKey; slots: ReturnType<typeof ctxSlots>; cls: "ours" | "dead" | "third" | "unknown"; lpRow?: PRow }
interface Scan { pools: InsPoolRow[]; receipts: InsRcRow[]; vaults: PvVaultRow[]; pvReceipts: PvRcRow[]; ctxs: CtxRow[]; unknown: string[]; zeroed: number; closed: number }
const pkAt = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
async function scan(w: World): Promise<Scan> {
  const [ia, va, ma] = await Promise.all([INSM, PV, AMM].map((id) => conn.getProgramAccounts(id, { commitment: "confirmed" })));
  const s: Scan = { pools: [], receipts: [], vaults: [], pvReceipts: [], ctxs: [], unknown: [], zeroed: 0, closed: 0 };
  const other = (prog: string, k: PublicKey, b: Buffer, magic: number) => { if (magic === OLD.magic.DEAD) s.closed++; else if (b.every((x) => x === 0)) s.zeroed++; else s.unknown.push(`${prog} ${k.toBase58()} (${b.length} B, magic 0x${magic.toString(16)})`); };
  for (const { pubkey, account } of ia) {
    const b = Buffer.from(account.data), magic = b.length >= 4 ? b.readUInt32LE(0) : 0, R = OLD.insRec, L = OLD.insPool;
    if (magic === MAGIC_INS_POOL && (b.length === OLD.insPoolR7 || b.length === OLD.insPool160 || b.length === INS_POOL_SIZE))
      s.pools.push({ key: pubkey, size: b.length, kind: b.readUInt8(L.kind), cooldown: b.readBigUInt64LE(L.cooldown), totalShares: b.readBigUInt64LE(L.totalShares), dex: pkAt(b, L.dex), market: pkAt(b, L.market), delay: b.length >= OLD.insPool160 ? b.readBigUInt64LE(L.delay) : 0n });
    else if (magic === MAGIC_INS_RECEIPT && [OLD.insReceiptR7, OLD.insReceipt, MODULE_INS_RECEIPT_SIZE].includes(b.length as any))
      s.receipts.push({ key: pubkey, size: b.length, lamports: account.lamports, shares: b.readBigUInt64LE(R.shares), pool: pkAt(b, R.pool), owner: pkAt(b, R.owner), ours: pkAt(b, R.owner).equals(O), pending: b.length >= OLD.insReceipt ? b.readBigUInt64LE(R.pending) : 0n, unlock: b.length >= OLD.insReceipt ? b.readBigUInt64LE(R.unlock) : 0n });
    else other("insurance_module", pubkey, b, magic);
  }
  for (const { pubkey, account } of va) {
    const b = Buffer.from(account.data), magic = b.length >= 4 ? b.readUInt32LE(0) : 0;
    if (magic === OLD.magic.PVLR && (b.length === OLD.pvReceipt || b.length === PV_RECEIPT_SIZE))
      s.pvReceipts.push({ key: pubkey, size: b.length, lamports: account.lamports, vault: pkAt(b, OLD.pvRec.vault), owner: pkAt(b, OLD.pvRec.owner), ours: pkAt(b, OLD.pvRec.owner).equals(O), shares: b.readBigUInt64LE(OLD.pvRec.shares), lastDeposit: b.readBigUInt64LE(OLD.pvRec.lastDeposit) });
    else if (magic === OLD.magic.PVLT && (b.length === OLD.pvVault || b.length === PV_VAULT_SIZE))
      s.vaults.push({ key: pubkey, size: b.length, dex: pkAt(b, OLD.pv.dex), portfolio: pkAt(b, OLD.pv.portfolio), authority: deriveVaultAuthority(PV, pubkey)[0], lockup: b.readBigUInt64LE(OLD.pv.lockup), totalShares: b.readBigUInt64LE(OLD.pv.totalShares), receipts: [], cls: "third" });
    else other("percolator_vault", pubkey, b, magic);
  }
  for (const v of s.vaults) {
    v.receipts = s.pvReceipts.filter((r) => r.vault.equals(v.key));
    const mine = v.receipts.filter((r) => r.ours).reduce((a, r) => a + r.shares, 0n), foreign = v.receipts.some((r) => !r.ours);
    // ours = every share above the 1,000 dead ones is on a receipt of the funder; dead = only the dead shares are left
    v.cls = !v.receipts.length && v.totalShares <= DEAD_PV_SHARES ? "dead" : !foreign && v.totalShares === mine + DEAD_PV_SHARES ? "ours" : "third";
  }
  for (const r of s.pvReceipts) if (!s.vaults.some((v) => v.key.equals(r.vault))) s.unknown.push(`percolator_vault receipt ${r.key.toBase58()} of a vault ${r.vault.toBase58()} this program does not own`);
  for (const { pubkey, account } of ma) {
    const b = Buffer.from(account.data), magic = b.length >= 4 ? b.readUInt32LE(0) : 0;
    if (magic !== OLD.magic.MRET || (b.length !== OLD.ctx && b.length !== ORACLE_AMM_CTX_SIZE)) { other("oracle_amm_matcher", pubkey, b, magic); continue; }
    const lpK = pkAt(b, OLD.amm.lpPfl), lp = lpK.equals(PublicKey.default) ? null : lpK, lpRow = lp ? w.pfls.find((x) => x.key.equals(lp)) : undefined;
    const vault = lpRow ? s.vaults.find((v) => v.authority.equals(lpRow.p.owner)) : undefined;
    // dead = pinned to nothing (never quotes); unknown = pinned to something that is not a portfolio of this Dex
    const cls: CtxRow["cls"] = !lp ? "dead" : !lpRow ? "unknown" : lpRow.p.owner.equals(O) ? "ours" : vault ? vault.cls : "third";
    s.ctxs.push({ key: pubkey, size: b.length, lp, dex: pkAt(b, OLD.amm.dex), slots: ctxSlots(b), cls, lpRow });
  }
  return s;
}
interface Blocker { third: boolean; text: string }
/** What an in-place upgrade to f09ce3f would freeze, and who else is in the way of the close-out. `third` = it is not
 *  ours to remove: STOP before anything is sent. The others are ours and are removed by steps 1-2. */
function blockers(s: Scan, w: World): Blocker[] {
  const out: Blocker[] = [], B = (third: boolean, text: string) => out.push({ third, text });
  for (const u of s.unknown) B(true, `an account this script does not understand: ${u}`);
  for (const r of s.receipts.filter((x) => x.size === OLD.insReceipt)) {
    if (r.ours) B(false, `our 104 B insurance receipt ${r.key.toBase58()} (${r.shares} shares, pool ${short(r.pool)}) is not closed yet`);
    else if (r.shares > 0n || !ACCEPT_EMPTY_THIRD) B(true, `THIRD-PARTY 104 B insurance receipt ${r.key.toBase58()} (owner ${r.owner.toBase58()}, ${r.shares} shares${r.pending > 0n ? `, ${r.pending} queued until slot ${r.unlock}` : ""}, pool ${short(r.pool)}): the upgrade would freeze it${r.shares === 0n ? " (EMPTY: only its rent; R9_ACCEPT_EMPTY_THIRD_RECEIPTS=yes accepts that)" : ""}`);
  }
  // a pool of the round-8 size (or any size below the pinned one) is refused by the new module: no Deposit, Withdraw
  // or RequestWithdraw ever again, and the pool PDA is the only authority over its market's insurance / buffer. So
  // nobody may have shares in one (above its 1,000 dead ones). The 152 B pools of rounds <= 7 were frozen in round 8.
  if (INS_POOL_SIZE > OLD.insPool160) for (const p of s.pools.filter((x) => x.size === OLD.insPool160 && x.totalShares > DEAD_INS_SHARES)) {
    const rs = s.receipts.filter((r) => r.pool.equals(p.key)), mine = rs.filter((r) => r.ours).reduce((a, r) => a + r.shares, 0n), allOurs = rs.every((r) => r.ours) && mine + DEAD_INS_SHARES === p.totalShares;
    B(!allOurs, `${allOurs ? "our" : "THIRD-PARTY (or unaccounted)"} shares in the 160 B pool ${p.key.toBase58()} (market ${short(p.market)}): totalShares ${p.totalShares}, ${mine} on receipts of the funder, ${DEAD_INS_SHARES} dead — the upgraded module refuses this pool: they must leave first`);
  }
  for (const r of s.pvReceipts.filter((x) => x.size === OLD.pvReceipt)) B(!r.ours, `${r.ours ? "our" : "THIRD-PARTY"} 88 B vault receipt ${r.key.toBase58()} (owner ${r.owner.toBase58()}, ${r.shares} shares of vault ${short(r.vault)})${r.ours ? " is not withdrawn yet" : ": the upgrade would freeze it"}`);
  for (const v of s.vaults.filter((x) => x.size === OLD.pvVault && x.totalShares > DEAD_PV_SHARES)) B(v.cls !== "ours", `${v.cls === "ours" ? "our" : "a THIRD-PARTY (or shared)"} 264 B vault ${v.key.toBase58()} still has ${v.totalShares - DEAD_PV_SHARES} shares out above the 1,000 dead ones`);
  for (const c of s.ctxs.filter((x) => x.size === OLD.ctx)) {
    if (c.cls === "unknown") B(true, `1,712 B ctx ${c.key.toBase58()} is pinned to ${c.lp!.toBase58()}, which is not a portfolio of this Dex: its inventory cannot be read`);
    else if (c.lpRow && openLegs(c.lpRow.p).length) B(c.cls !== "ours", `1,712 B ctx ${c.key.toBase58()} (${c.cls}): its LP ${c.lp!.toBase58()} still holds [${legsStr(w, c.lpRow.p)}] — under f09ce3f no fill against it could ever reduce that`);
  }
  for (const r of w.pfls) {
    // only a leg on a market that is NOT one of the new round's counts: the new markets (and whoever trades them on a resumed run) are not touched by the close-out or frozen by anything
    if (!openLegs(r.p).some((l) => { const n = symOf.get(l.market.toBase58()); return n === undefined || n.startsWith("old "); })) continue;
    if (r.ours) { if (!OURS.get(r.key.toBase58())!.startsWith("new ")) B(false, `our ${r.name} ${r.key.toBase58()} still holds [${legsStr(w, r.p)}]`); }
    else if (r.name === "liquidator") B(true, `the liquidator's takeover portfolio ${r.key.toBase58()} holds [${legsStr(w, r.p)}] (it unloads to the AMM by itself: wait for it, or close it with the liquidator key)`);
    else B(true, `THIRD PARTY ${r.key.toBase58()} (owner ${r.p.owner.toBase58()}) holds [${legsStr(w, r.p)}] with $${U(r.p.capital + r.p.totalLockedMm)} of collateral`);
  }
  for (const [k, n] of OURS) { const r = w.pfls.find((x) => x.key.toBase58() === k); if (!r) { if (!n.startsWith("new ")) B(true, `${n} ${k} is not on the Dex`); } else if (r.p.owner.toBase58() !== (VAULT_LP.get(k) ?? O.toBase58())) B(true, `${n} ${k} is owned by ${r.p.owner.toBase58()}, not by ${VAULT_LP.has(k) ? "our vault's PDA" : "the funder"}`); }
  const ov = s.vaults.find((v) => v.key.equals(OLD_VAULT));
  if (!ov) B(true, `the round-8 vault ${OLD_VAULT.toBase58()} is not an account of percolator_vault`);
  else if (ov.cls === "third") B(true, `the round-8 vault ${OLD_VAULT.toBase58()} holds shares that are not on a receipt of the funder (totalShares ${ov.totalShares}, ours ${ov.receipts.filter((r) => r.ours).reduce((a, r) => a + r.shares, 0n)}): somebody else is an LP in it`);
  return out;
}
/** THIRD-PARTY GATE (before every step that moves something): REFUSES when somebody else is in the way */
async function gate(step: string, strict = true): Promise<{ w: World; s: Scan; all: Blocker[] }> {
  const w = await world(), s = await scan(w), all = blockers(s, w), third = all.filter((b) => b.third);
  ck.ok(third.length === 0 || !strict, `gate before ${step}: ${OURS.size} portfolios are ours (the LP via our vault); ${w.pfls.filter((r) => !r.ours).length} other portfolio(s) on the Dex are never named${third.length ? ` — ${strict ? "REFUSING" : "NOTE"}: ${third.map((b) => b.text).join("; ")}` : "; nobody else holds a leg, a share or a receipt that the upgrade would freeze"}`);
  if (third.length && strict) throw new Error(`gate before ${step} failed — STOP: nothing was sent in this step. ${third.map((b) => b.text).join("; ")}`);
  return { w, s, all };
}

// ------------------------------------------------------------------ oracle freshness
function crankerOf(mani: any, s: string, tag: string) {
  const e = mani.pythOracle?.markets?.[s];
  if (!e) return null;
  return pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(mani.markets[s].adapterCfg), percolator: P, market: new PublicKey(mani.markets[s].market), feedId: e.feedId, symbol: mani.markets[s].spotSymbol ?? s, shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: tag, log: () => undefined });
}
/** a Pyth push of our own when nobody else keeps the market fresh (during the close-out the old keepers are stopped) */
async function freshen(mani: any, s: string, force = false, maxAge = 150n) {
  const m = parseMarket((await acct(conn, new PublicKey(mani.markets[s].market)))!), age = BigInt(await conn.getSlot("confirmed")) - m.lastOracleSlot;
  if (!force && age <= maxAge) return;
  const c = crankerOf(mani, s, "r9m"); if (!c) { say(`    ${s}: oracle age ${age} slots and no Pyth entry in the manifest — not cranking`); return; }
  await assertCluster(conn, CLUSTER);
  const r = await c.crank(); say(`    ${s}: own Pyth crank (oracle age was ${age} slots): mark $${U(r.market.markPrice)}`);
}
/** WHY A TOP-UP. A reduce-only fill (TradeWithMatcher mode 1) at a price that is not exactly the mark makes the side
 *  that PAYS the spread pass the full initial-margin test afterwards (core tradeCore: requirePortfolioIm, capital +
 *  locked margin >= totalIm, error 107). A taker closing into the AMM always pays the spread — so a position whose
 *  equity has sunk below its initial margin (still above maintenance: nobody can liquidate it) can NOT be reduced
 *  through the AMM in maxFillQty slices at all (mainnet 2026-12-10: the cross at 4.39 % of notional, every slice 107:
 *  lean-devnet/747e2c9/proof/mainnet-close-slices-sim.txt). The cure is our own collateral: deposit the gap to the
 *  initial margin (+ R9_TOPUP_CUSHION_BPS, 300 = 3 % of it) before closing; it comes back with the rest in step 2. When
 *  the wallet does not hold that much, the missing part is taken from a round-8 buffer first (core op 25, the funder is
 *  bufferAuth, no delay) in the same transaction — step 2 withdraws the rest of that buffer anyway. */
async function topUp(w: World, r: PRow, extraBps = 0n): Promise<{ need: bigint; fromBuffer: bigint; ixs: TransactionInstruction[]; text: string } | null> {
  const legs = openLegs(r.p); if (!legs.length) return null;
  const mOf = (l: { market: PublicKey }) => w.markets.get(l.market.toBase58())!.m;
  const N = legs.reduce((a, l) => a + notionalAtMark(l.rawBasis, mOf(l).markPrice), 0n), imBps = legs.reduce((a, l) => (mOf(l).imBps > a ? mOf(l).imBps : a), 0n);
  let im = (N * imBps) / 10_000n; if (r.p.totalIm > im) im = r.p.totalIm;
  const eq = r.p.capital + r.p.totalLockedMm + (r.pend < 0n ? r.pend : 0n), want = (im * (10_000n + TOPUP_CUSHION_BPS + extraBps)) / 10_000n;
  if (eq >= want) return null;
  const need = ((want - eq) / 10_000n + 1n) * 10_000n;
  const wallet = DEVNET && process.env.R9_TEST_WALLET_FREE_USD !== undefined ? parseUsd(process.env.R9_TEST_WALLET_FREE_USD) : await tokenBal(fTok);
  const ixs: TransactionInstruction[] = []; let fromBuffer = 0n, bufSym = "";
  if (wallet < need) {
    fromBuffer = need - wallet;
    const best = OLD_SYMS.map((s) => ({ s, b: w.markets.get(old.markets[s].market)!.m })).filter((x) => x.b.bufferAuth?.equals(O)).sort((a, b) => ((b.b.buffer ?? 0n) > (a.b.buffer ?? 0n) ? 1 : -1))[0];
    if (!best || (best.b.buffer ?? 0n) < fromBuffer) throw new Error(`${r.name} needs a top-up of $${U(need)} to be closable, the wallet holds $${U(wallet)} and no round-8 buffer of ours holds the missing $${U(fromBuffer)}: fund the wallet — STOP`);
    bufSym = best.s; ixs.push(withdrawBuffer(P, VA, { market: oldKey(best.s), bufferAuth: O, destToken: fTok, amount: fromBuffer }));
  }
  ixs.push(depositCollateral(P, VA, { portfolio: r.key, depositor: O, sourceToken: fTok, amount: need }));
  return { need, fromBuffer, ixs, text: `${r.name} ${short(r.key)}: equity $${U(eq)} = ${(Number((eq * 1_000_000n) / (N || 1n)) / 10_000).toFixed(2)} % of its $${U(N)} notional is BELOW the initial margin $${U(im)} (+ ${TOPUP_CUSHION_BPS + extraBps} bps cushion = $${U(want)}): a reduce-only AMM fill would fail 107 -> top-up DepositCollateral $${U(need)}${fromBuffer > 0n ? ` ($${U(fromBuffer)} of it taken from the old ${bufSym} buffer first, core op 25; the wallet holds $${U(wallet)})` : ` from the wallet ($${U(wallet)})`}; it comes back with the collateral in step 2` };
}
/** our open legs on the old markets, taker by taker */
function oldLegs(w: World) {
  return OLD_TAKERS.flatMap((k) => { const r = row(w, k); return openLegs(r.p).filter((l) => symOf.get(l.market.toBase58())?.startsWith("old ")).map((l) => ({ r, market: l.market, sym: symOf.get(l.market.toBase58())!.slice(4), takerIsLong: l.side === SIDE.LONG, qty: l.rawBasis })); });
}

// ------------------------------------------------------------------ the in-place upgrades (step 3)
const bufferKeyFile = (p: LeanProgram) => `${KEY_DIR}/r9-${p}-upgrade-buffer.json`;
const elfOf = (p: LeanProgram) => `${BUILD}/${p}.so`;
const programDataOf = (p: LeanProgram) => PublicKey.findProgramAddressSync([PROG_ID[p].toBuffer()], LOADER)[0];
/** which build a program runs: "new" = the f09ce3f pin, "old" = the round-8 pin (rest of the code space zero in both) */
async function codeState(p: LeanProgram): Promise<"old" | "new" | "unknown"> {
  const hn = await programCodeHash(conn, PROG_ID[p], LEAN_CODE[p].len); if (hn && hn.sha256 === LEAN_CODE[p].sha256 && hn.restZero) return "new";
  for (const o of [...(OLD.code[p] ? [{ rev: OLD.rev as string, ...OLD.code[p]! }] : []), ...(PRIOR[p] ?? [])]) {
    const ho = await programCodeHash(conn, PROG_ID[p], o.len);
    if (ho && ho.sha256 === o.sha256 && ho.restZero) { CUR.set(p, o); return "old"; }
  }
  return "unknown";
}
/** the buffer account as it is: complete (the pinned ELF, zero padding) and owned by the funder as buffer authority? */
async function bufferState(p: LeanProgram, buffer: PublicKey) {
  const a = await conn.getAccountInfo(buffer, "confirmed"), want = LEAN_CODE[p];
  if (!a) return { exists: false, ok: false, why: "no buffer account" };
  const d = Buffer.from(a.data), code = d.subarray(37);
  const ok = a.owner.equals(LOADER) && d.readUInt32LE(0) === 1 && d[4] === 1 && new PublicKey(d.subarray(5, 37)).equals(O) && code.length >= want.len
    && crypto.createHash("sha256").update(code.subarray(0, want.len)).digest("hex") === want.sha256 && code.subarray(want.len).every((x) => x === 0);
  return { exists: true, ok, why: ok ? "" : "the buffer is not the complete pinned ELF with the funder as its authority", lamports: a.lamports };
}
/** ExtendProgram need: agave 4.x takes >= 10,240 additional bytes per call */
const extendBy = (codeLen: number, p: LeanProgram) => (LEAN_CODE[p].len > codeLen ? Math.max(10_240, LEAN_CODE[p].len - codeLen) : 0);

// ------------------------------------------------------------------ the smoke (step 6)
interface SmokeBed { mani: any; syms: readonly string[]; ctx: PublicKey; lp: PublicKey; cross: PublicKey; taker: PublicKey; takerName: string }
const mKof = (mani: any, s: string) => new PublicKey(mani.markets[s].market);
/** one pool of a new market: kind 0 = insurance, 1 = buffer */
function poolOf(mani: any, s: string, kind: InsPoolKind) {
  const e = mani.markets[s], market = new PublicKey(e.market), cooldown = BigInt((kind === 1 ? e.bufCooldownSlots : e.insCooldownSlots) ?? "0"), delay = BigInt((kind === 1 ? e.bufWithdrawDelaySlots : e.insWithdrawDelaySlots) ?? "0");
  return { tag: `${s}.${kindName(kind)}`, market, pool: new PublicKey(kind === 1 ? e.bufPool : e.insPool), ours: new PublicKey(kind === 1 ? e.bufReceipt : e.insReceipt), base: { market, owner: O, percolatorProgram: P, poolCooldownSlots: cooldown, poolWithdrawDelaySlots: delay, poolKind: kind } };
}
const allPools = (mani: any, syms: readonly string[]) => syms.flatMap((s) => POOL_KINDS.map((k) => ({ s, k, ...poolOf(mani, s, k) })));
/** the end of the queue tests: Withdraw of the queued shares once their unlock slot has passed (paid == the client's
 *  prediction), then CloseReceipt */
async function finishQueue(mani: any, syms: readonly string[], waitS: number): Promise<boolean> {
  let all = true;
  for (const pl of allPools(mani, syms)) {
    const q = st.smoke[`${pl.tag}.queue`]; if (!q) { all = false; ck.ok(false, `smoke ${pl.tag} queue: no request recorded (step 6 has not reached it)`); continue; }
    if (st.smoke[pl.tag]) { ck.ok(true, `smoke ${pl.tag} queue: $1 in, queued, out after the delay and the receipt closed (${st.smoke[pl.tag].sigDeposit} / ${q.sigRequest} / ${st.smoke[pl.tag].sigWithdraw}), paid $${U(BigInt(st.smoke[pl.tag].back))}`); continue; }
    const rcKey = new PublicKey(q.receipt), unlock = BigInt(q.unlockSlot);
    if (!(await waitSlot(unlock, waitS, `${pl.tag} smoke receipt`))) { all = false; ck.note(`smoke ${pl.tag} queue: receipt ${q.receipt} is still locked until slot ${unlock}: its $1 stays queued — run this script again with --finish-smoke after that slot`); continue; }
    const rb = await acct(conn, rcKey), rc = rb ? parseModuleInsReceipt(rb) : null, before = await tokenBal(fTok), slot = BigInt(await conn.getSlot("confirmed"));
    let pred: bigint | null = null, sigW: string | null = st.signatures[`smoke.${pl.tag}.withdraw`] ?? null;
    if (rc && rc.shares > 0n) {
      const pool = parseInsPool((await acct(conn, pl.pool))!), m = parseMarket((await acct(conn, pl.market))!), view = insPoolView(pl.k, { insurance: m.insurance, insFronted: m.insFronted, buffer: m.buffer ?? 0n });
      pred = insQueuedWithdrawPayout(pool, rc, rc.shares, view.insurance).payout;
      sigW = await send(`smoke.${pl.tag}.withdraw`, [insWithdraw(INSM, VA, { ...pl.base, receipt: rcKey, destToken: fTok, burnShares: rc.shares })]);
    }
    const got = (await tokenBal(fTok)) - before;
    const sigC = rb ? await send(`smoke.${pl.tag}.close-receipt`, [insCloseReceipt(INSM, { receipt: rcKey, owner: O })]) : st.signatures[`smoke.${pl.tag}.close-receipt`] ?? null;
    st.smoke[pl.tag] = j({ at: new Date().toISOString(), receipt: q.receipt, sigDeposit: q.sigDeposit, sigRequest: q.sigRequest, sigWithdraw: sigW, sigClose: sigC, shares: q.shares, unlockSlot: q.unlockSlot, withdrawnAtSlot: slot, back: got, predicted: pred }); saveState();
    await conserve(`the smoke's ${pl.tag} queued withdrawal`);
    // the prediction is read one slot before the Withdraw lands: a bad-debt charge in between could lower the payout
    ck.ok((pred === null || (got === pred && got >= 999_000n && got <= 1_000_000n)) && (await acct(conn, rcKey)) === null, `smoke ${pl.tag} queue: after the delay (unlock slot ${unlock}, now ${slot}) Withdraw of the ${q.shares} queued shares paid $${U(got)}${pred !== null ? ` == insQueuedWithdrawPayout $${U(pred)}` : ""} (${sigW}); CloseReceipt (${sigC}) returned the receipt's rent`);
  }
  return all;
}
/** RefreshLeg of every open leg of the vault's counterparties (losers first: their payment is what backs the vault's
 *  gain), then of the vault's own legs — what DepositVault / RequestWithdrawVault / WithdrawVault need in the same transaction */
async function vaultRefresh(mani: any) {
  const vi = mani.ammVault.vault, pf = new PublicKey(vi.portfolio), ixs: TransactionInstruction[] = [];
  const legsOf = async (k: PublicKey) => { const b = await acct(conn, k); return b ? openLegs(parsePortfolio(b)).map((l) => l.market) : []; };
  for (const k of [mani.prizes?.userCross, mani.canary?.portfolio].filter((x) => typeof x === "string")) for (const m of await legsOf(new PublicKey(k))) ixs.push(refreshLeg(P, { dex: DEX, market: m, portfolio: new PublicKey(k) }));
  const markets = await legsOf(pf);
  for (const m of markets) ixs.push(refreshLeg(P, { dex: DEX, market: m, portfolio: pf }));
  return { ixs, markets, base: { vault: new PublicKey(vi.state), owner: O, vaultPortfolio: pf, percolatorProgram: P, openLegMarkets: markets }, program: new PublicKey(vi.program) };
}
/** the end of the vault test: WithdrawVault of the $1 receipt's queued shares once lockup and request have matured */
async function finishVault(mani: any, waitS: number): Promise<boolean> {
  const q = st.smoke["vault.queue"]; if (!mani.ammVault?.vault) return true;
  if (!q) { ck.ok(false, "smoke vault: no deposit recorded (step 6 has not reached it)"); return false; }
  if (st.smoke.vault) { ck.ok(true, `smoke vault: $1 in, locked + queued, out and the receipt closed (${q.sigDeposit} / ${q.sigRequest ?? "-"} / ${st.smoke.vault.sigWithdraw}), paid $${U(BigInt(st.smoke.vault.back))}`); return true; }
  const unlock = BigInt(q.unlockSlot), rcKey = new PublicKey(q.receipt);
  if (!(await waitSlot(unlock, waitS, "vault smoke receipt"))) { ck.note(`smoke vault: receipt ${q.receipt} is still locked until slot ${unlock}: its $1 stays in the vault — run this script again with --finish-smoke after that slot`); return false; }
  const rb = await acct(conn, rcKey), live = !!rb && rb.readUInt32LE(0) === OLD.magic.PVLR, before = await tokenBal(fTok), slot = BigInt(await conn.getSlot("confirmed"));
  let sigW: string | null = st.signatures["smoke.vault.withdraw"] ?? null, pred: bigint | null = null;
  if (live) { const rc = parsePvReceipt(rb!), vr = await vaultRefresh(mani), v = parsePvVault((await acct(conn, vr.base.vault))!), lp = parsePortfolio((await acct(conn, vr.base.vaultPortfolio))!);
    pred = pvQueuedPayout(v, rc, rc.shares, lp);
    sigW = await send("smoke.vault.withdraw", [...vr.ixs, pvWithdraw(vr.program, VA, { ...vr.base, receipt: rcKey, destToken: fTok, burnShares: rc.shares })], [], 900_000); }
  const got = (await tokenBal(fTok)) - before, after = await acct(conn, rcKey), closed = !after || after.readUInt32LE(0) !== OLD.magic.PVLR;
  st.smoke.vault = j({ at: new Date().toISOString(), receipt: q.receipt, sigDeposit: q.sigDeposit, sigRequest: q.sigRequest ?? null, sigWithdraw: sigW, shares: q.shares, unlockSlot: q.unlockSlot, withdrawnAtSlot: slot, back: got, predicted: pred }); saveState();
  await conserve("the smoke's vault withdrawal");
  ck.ok((!live || (got >= 980_000n && got <= 1_020_000n)) && closed, `smoke vault: after lockup + delay (unlock slot ${unlock}, now ${slot}) WithdrawVault of all ${q.shares} shares paid $${U(got)}${pred !== null ? ` (pvQueuedPayout read before the refresh: $${U(pred)})` : ""} (${sigW}); the full burn closed the receipt and returned its rent`);
  return true;
}
async function smoke(bed: SmokeBed): Promise<void> {
  const mK = (s: string) => mKof(bed.mani, s);
  const ctx = parseOracleAmmCtx((await acct(conn, bed.ctx))!);
  const fill = async (s: string, takerIsLong: boolean, qty: bigint) => {
    const m = parseMarket((await acct(conn, mK(s)))!), limitPrice = takerIsLong ? m.markPrice + (m.markPrice * 50n) / 10_000n : m.markPrice - (m.markPrice * 50n) / 10_000n;
    return oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: bed.taker, taker: O, lpPortfolio: bed.lp, matcherProgram: AMM, matcherCtx: bed.ctx, leg: { market: mK(s), mode: TRADE_MODE.NETTED, takerIsLong, maxQty: qty, limitPrice } });
  };
  const done = (k: string) => !!st.smoke[k];
  const mark = (k: string, v: any) => { st.smoke[k] = j({ at: new Date().toISOString(), ...v }); saveState(); };
  const TAKER_USD = SMOKE_USD - 5_500_000n;   // $5.50 stays in the wallet for the five $1 round trips (four pools, the vault)
  if (TAKER_USD < 2_000_000n) throw new Error("R9_SMOKE_USD must be at least 7.5");

  // (a) the taker's collateral: from the smoke reserve in the wallet
  if (!done("funded")) {
    const p = parsePortfolio((await acct(conn, bed.taker))!);
    if (openLegs(p).length) throw new Error(`the smoke taker ${bed.takerName} holds a position: not a state the smoke expects`);
    const sig = p.capital >= TAKER_USD ? null : await send("smoke.fund-taker", [depositCollateral(P, VA, { portfolio: bed.taker, depositor: O, sourceToken: fTok, amount: TAKER_USD - p.capital })]);
    mark("funded", { sig, taker: bed.taker.toBase58(), usd: U(TAKER_USD) });
  }
  // (b) an OracleAmm fill opened and closed on each market, on top of the cross inventory
  for (const [i, s] of bed.syms.entries()) {
    const m = parseMarket((await acct(conn, mK(s)))!), slot = ctx.slots.find((x) => x.marketId === m.marketId)!, takerIsLong = i === 0;
    // ~$20 of notional, or half of the room the ctx has left on top of the cross + canary inventory when that is less
    const invNow = legQty(parsePortfolio((await acct(conn, bed.lp))!), mK(s), takerIsLong ? SIDE.SHORT : SIDE.LONG), roomQ = slot.maxInvQty > invNow ? (slot.maxInvQty - invNow) / 2n : 0n, q20 = (20_000_000n * 1_000_000n) / m.markPrice;
    const qty = done(`${s}.open`) || q20 <= roomQ ? q20 : roomQ;
    if (notionalAtMark(qty, m.markPrice) < 500_000n) throw new Error(`smoke ${s}: the ctx has room for only ${roomQ * 2n} more units (inventory ${invNow} of ${slot.maxInvQty}): no fill to make`);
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
    else {
      const sig = await send("smoke.cross-refresh", ixs); const after = parsePortfolio((await acct(conn, bed.cross))!), slotNow = BigInt(await conn.getSlot("confirmed"));
      mark("cross.refresh", { sig }); await conserve("the smoke's cross refresh");
      ck.ok(openLegs(after).every((l) => slotNow - l.lastRefreshSlot < 150n), `smoke: both cross legs refreshed in ONE transaction (${sig}): [${openLegs(after).map((l) => `${l.sideName} ${l.rawBasis} refreshed at slot ${l.lastRefreshSlot}`).join(", ")}], capital $${U(after.capital)} + locked $${U(after.totalLockedMm)}`);
    } }
  // (d) the funder has NO direct lever on a market's buffer or insurance any more: core op 25 / op 9 signed by the funder -> 102
  for (const s of bed.syms) {
    const mk = mK(s), m = parseMarket((await acct(conn, mk))!);
    const b25 = await simulate(conn, O, [withdrawBuffer(P, VA, { market: mk, bufferAuth: O, destToken: fTok, amount: 1_000_000n })]), i9 = await simulate(conn, O, [withdrawInsurance(P, VA, { market: mk, insuranceAuth: O, destToken: fTok, amount: 1_000_000n })]);
    ck.ok(b25.code === 102 && i9.code === 102 && !m.bufferAuth?.equals(O), `smoke ${s}: buffer $${U(m.buffer ?? 0n)} / insurance $${U(m.insurance)}: the funder's core op 25 WithdrawBuffer of $1 simulates ${b25.name}, core op 9 WithdrawInsurance ${i9.name} (bufferAuth / insuranceAuth are the module's pool PDAs: our money leaves only through our receipts and the pools' queues)`);
  }
  // (e) per pool of BOTH kinds: $1 on a fresh signed 136 B receipt with minShares, then the whole queue
  for (const pl of allPools(bed.mani, bed.syms)) {
    if (done(`${pl.tag}.queue`) || done(pl.tag)) continue;
    const view = async () => { const m = parseMarket((await acct(conn, pl.market))!); return insPoolView(pl.k, { insurance: m.insurance, insFronted: m.insFronted, buffer: m.buffer ?? 0n }); };
    const pool = parseInsPool((await acct(conn, pl.pool))!), rent = await conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE), AMT = 1_000_000n;
    const mkAcc = (k: PublicKey, size = MODULE_INS_RECEIPT_SIZE, lamports = rent) => SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k, lamports, space: size, programId: INSM });
    const mint = insDepositMint(pool.totalShares, await view(), AMT); if (!mint.ok) throw new Error(`${pl.tag}: a $1 deposit would fail ${mint.code} (${mint.why})`);
    let rcKey: PublicKey, sigD: string;
    if (st.smoke[`${pl.tag}.receipt`]) { rcKey = new PublicKey(st.smoke[`${pl.tag}.receipt`].receipt); sigD = st.smoke[`${pl.tag}.receipt`].sigDeposit; }
    else {
      const rk = Keypair.generate(); rcKey = rk.publicKey;
      const small = await simulate(conn, O, [mkAcc(rcKey, OLD.insReceipt, await conn.getMinimumBalanceForRentExemption(OLD.insReceipt)), insDeposit(INSM, VA, { ...pl.base, receipt: rcKey, sourceToken: fTok, amount: AMT, receiptSigner: true })]);
      ck.ok(!small.ok && /InvalidAccountData|invalid account data/i.test(small.name + small.logs.join(" ")), `smoke ${pl.tag}: a $1 Deposit on a fresh ${OLD.insReceipt} B receipt (the round-8 size) simulates ${small.name.slice(0, 60)} (the module takes ${MODULE_INS_RECEIPT_SIZE} B receipts only)`);
      const tooMany = await simulate(conn, O, [mkAcc(rcKey), insDeposit(INSM, VA, { ...pl.base, receipt: rcKey, sourceToken: fTok, amount: AMT, minShares: mint.minted + 1n, receiptSigner: true })]);
      ck.ok(tooMany.code === 510, `smoke ${pl.tag}: Deposit $1 with minShares ${mint.minted + 1n} (one more than the ${mint.minted} it mints) simulates ${tooMany.name}`);
      sigD = await send(`smoke.${pl.tag}.deposit`, [mkAcc(rcKey), insDeposit(INSM, VA, { ...pl.base, receipt: rcKey, sourceToken: fTok, amount: AMT, minShares: mint.minted, receiptSigner: true })], [rk]);
      mark(`${pl.tag}.receipt`, { receipt: rcKey.toBase58(), sigDeposit: sigD, minShares: mint.minted }); await conserve(`the smoke's ${pl.tag} deposit`);
    }
    const ra = await conn.getAccountInfo(rcKey, "confirmed"), rc = parseModuleInsReceipt(Buffer.from(ra!.data));
    ck.ok(ra!.data.length === MODULE_INS_RECEIPT_SIZE && pool.poolKind === pl.k && rc.owner.equals(O) && rc.pool.equals(pl.pool) && rc.shares >= mint.minted && rc.pendingWithdrawShares === 0n, `smoke ${pl.tag}: $1 into the ${kindName(pl.k).toUpperCase()} pool ${short(pl.pool)} (${INS_POOL_SIZE} B, kind ${pool.poolKind}, withdraw delay ${pool.withdrawDelaySlots} slots) on the fresh SIGNED ${MODULE_INS_RECEIPT_SIZE} B receipt ${rcKey.toBase58()} with minShares ${mint.minted} (${sigD}) = ${rc.shares} shares, nothing queued`);
    const wd = (burn: bigint) => [insWithdraw(INSM, VA, { ...pl.base, receipt: rcKey, destToken: fTok, burnShares: burn })];
    if (pool.withdrawDelaySlots > 0n) {
      const noReq = await simulate(conn, O, wd(rc.shares));
      ck.ok(noReq.code === 511 && insQueuedWithdrawProblem(pool, rc, rc.shares, 0)?.code === 511, `smoke ${pl.tag} queue: Withdraw without a request simulates ${noReq.name}`);
    }
    const sigR = await send(`smoke.${pl.tag}.request-withdraw`, [insRequestWithdraw(INSM, { ...pl.base, receipt: rcKey, shares: rc.shares })]);
    const rc2 = parseModuleInsReceipt((await acct(conn, rcKey))!), slotNow = BigInt(await conn.getSlot("confirmed")), ms = await slotMs();
    mark(`${pl.tag}.queue`, { receipt: rcKey.toBase58(), sigDeposit: sigD, sigRequest: sigR, shares: rc.shares, unlockSlot: rc2.withdrawUnlockSlot, exitCapPayout: rc2.exitCapPayout, requestedNearSlot: slotNow, slotMs: Math.round(ms) });
    ck.ok(rc2.pendingWithdrawShares === rc.shares && rc2.shares === rc.shares && rc2.withdrawUnlockSlot > slotNow - 100n + pool.withdrawDelaySlots, `smoke ${pl.tag} queue: RequestWithdraw of all ${rc.shares} shares (${sigR}): pending ${rc2.pendingWithdrawShares}, shares not burned, exit cap $${U(rc2.exitCapPayout)}, unlock slot ${rc2.withdrawUnlockSlot} = the request's slot + ${pool.withdrawDelaySlots} (now ${slotNow}; ~${Math.round((Number(pool.withdrawDelaySlots) * ms) / 1000)} s at the observed ${ms.toFixed(0)} ms / slot)`);
    if (pool.withdrawDelaySlots > 0n) {
      const early = await simulate(conn, O, wd(rc.shares)), again = await simulate(conn, O, [insRequestWithdraw(INSM, { ...pl.base, receipt: rcKey, shares: 1n })]);
      ck.ok(early.code === 513 && again.code === 514, `smoke ${pl.tag} queue: Withdraw before the unlock slot simulates ${early.name}; a second RequestWithdraw simulates ${again.name}`);
    }
  }
  // the round-8 pools are shut for good: a signed $1 Deposit into an old 160 B pool is refused by the upgraded module
  if (INS_POOL_SIZE > OLD.insPool160) for (const s of OLD_SYMS.slice(0, 1)) {
    const e = old.markets[s], probe = Keypair.generate(), rent = await conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE), opool = new PublicKey(e.insPool), sz = (await acct(conn, opool))?.length ?? 0;
    const r = await simulate(conn, O, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: probe.publicKey, lamports: rent, space: MODULE_INS_RECEIPT_SIZE, programId: INSM }), insDeposit(INSM, VA, { market: oldKey(s), owner: O, percolatorProgram: P, poolCooldownSlots: BigInt(e.insCooldownSlots ?? "0"), poolWithdrawDelaySlots: BigInt(e.insWithdrawDelaySlots ?? "0"), receipt: probe.publicKey, sourceToken: fTok, amount: 1_000_000n, receiptSigner: true })]);
    ck.ok(sz === OLD.insPool160 && !r.ok && /InvalidAccountData|invalid account data/i.test(r.name + r.logs.join(" ")), `smoke: a signed $1 Deposit on a fresh ${MODULE_INS_RECEIPT_SIZE} B receipt into the OLD ${sz} B pool ${short(opool)} of the round-8 ${s} market simulates ${r.name.slice(0, 60)}: the old pools take nothing any more (only their dead shares are in them)`);
  }
  // (e2) the LP vault: $1 on a fresh 152 B receipt of ours; lockup, request, the request's timer
  if (bed.mani.ammVault?.vault && !done("vault.queue") && !done("vault")) {
    const vi = bed.mani.ammVault.vault, rk = Keypair.generate(), vr = await vaultRefresh(bed.mani), rent = await conn.getMinimumBalanceForRentExemption(PV_RECEIPT_SIZE);
    const sigD = await send("smoke.vault.deposit", [...vr.ixs, SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rk.publicKey, lamports: rent, space: PV_RECEIPT_SIZE, programId: vr.program }),
      pvDeposit(vr.program, VA, { ...vr.base, receipt: rk.publicKey, sourceToken: fTok, amount: 1_000_000n, receiptSigner: true })], [rk], 900_000);
    const ra = await conn.getAccountInfo(rk.publicKey, "confirmed"), rc = parsePvReceipt(Buffer.from(ra!.data)), v = parsePvVault((await acct(conn, vr.base.vault))!), ms = await slotMs();
    await conserve("the smoke's vault deposit");
    const wd = async (shares: bigint) => { const x = await vaultRefresh(bed.mani); return simulate(conn, O, [...x.ixs, pvWithdraw(x.program, VA, { ...x.base, receipt: rk.publicKey, destToken: fTok, burnShares: shares })]); };
    const s0 = BigInt(await conn.getSlot("confirmed")), want0 = pvWithdrawProblem(v, rc, rc.shares, s0)?.code ?? null, first = await wd(rc.shares);
    ck.ok(ra!.data.length === PV_RECEIPT_SIZE && rc.owner.equals(O) && rc.shares > 0n && want0 !== null && first.code === want0, `smoke vault: $1 into the PercolatorVault ${vi.state} (${PV_VAULT_SIZE} B) on the fresh ${PV_RECEIPT_SIZE} B receipt ${rk.publicKey.toBase58()} of the funder (${sigD}, ${vr.ixs.length} RefreshLeg first) = ${rc.shares} of ${v.totalShares} shares; WithdrawVault right away simulates ${first.name} (the client expects ${want0}: 501 inside the lockup of ${v.lockupSlots} slots, 512 without a request)`);
    let sigR: string | null = null, unlock = rc.lastDepositSlot + v.lockupSlots;
    if (v.withdrawDelaySlots > 0n) {
      const x = await vaultRefresh(bed.mani);
      sigR = await send("smoke.vault.request-withdraw", [...x.ixs, pvRequestWithdraw(x.program, { ...x.base, receipt: rk.publicKey, shares: rc.shares })], [], 900_000);
      const rc2 = parsePvReceipt((await acct(conn, rk.publicKey))!), s1 = BigInt(await conn.getSlot("confirmed")), want1 = pvWithdrawProblem(v, rc2, rc2.shares, s1)?.code ?? null, early = await wd(rc2.shares);
      if (rc2.withdrawUnlockSlot > unlock) unlock = rc2.withdrawUnlockSlot;
      ck.ok(rc2.pendingWithdrawShares === rc.shares && want1 !== null && early.code === want1, `smoke vault queue: RequestWithdrawVault of all ${rc.shares} shares (${sigR}): pending ${rc2.pendingWithdrawShares}, exit cap $${U(rc2.exitCapPayout)}, request unlock slot ${rc2.withdrawUnlockSlot} (delay ${v.withdrawDelaySlots} = ~${Math.round((Number(v.withdrawDelaySlots) * ms) / 1000)} s), lockup until ${rc.lastDepositSlot + v.lockupSlots}; WithdrawVault now simulates ${early.name} (the client expects ${want1}: 501 lockup / 514 the request's timer)`);
    }
    mark("vault.queue", { receipt: rk.publicKey.toBase58(), sigDeposit: sigD, sigRequest: sigR, shares: rc.shares, unlockSlot: unlock, slotMs: Math.round(ms) });
  }
  // (f) both keepers and the liquidator seen on the new manifest; (g) funding moving
  const ident = crypto.createHash("sha256").update([P.toBase58(), DEX.toBase58(), ...bed.syms.map((s) => bed.mani.markets[s].market).sort()].join("|")).digest("hex").slice(0, 16);
  const healthPath = process.env.R9_LIQ_HEALTH ?? path.join(os.tmpdir(), `lean-liquidator-${ident}.health.json`);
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
  say(`R9-MIGRATE ${MODE.toUpperCase()}${FINISH ? " (--finish-smoke)" : ""} on ${CLUSTER}: ${path.relative(REPO, MANI_PATH)} (round ${old.round}) -> ${path.relative(REPO, NEW_MANI_PATH)}, state ${EXEC ? path.relative(REPO, STATE_PATH) : "(none: DRY)"}; ${UPGRADES.join(", ")} -> the ${LEAN_REV} pins in place (from the round-8 ${OLD.rev} builds or a later in-place build: step 0 names each); new pools: insurance delay ${INS_DELAY} / buffer delay ${BUF_DELAY} slots; new vault: lockup ${VAULT_LOCKUP} + delay ${VAULT_DELAY}; ctx cooldown ${AMM_COOLDOWN}`);
  await assertCluster(conn, CLUSTER);
  if (FINISH) {
    const nm = adoptNew(); if (!nm) throw new Error(`${NEW_MANI_PATH} does not exist`);
    const all = (await finishQueue(nm, NEW_SYMS, QUEUE_WAIT_S)) && (await finishVault(nm, QUEUE_WAIT_S));
    const c = await conserve("--finish-smoke");
    if (all && !ck.fails.length) { const m2 = readManifest(NEW_MANI_PATH); m2.smoke = { ...(m2.smoke ?? {}), queueFinishedAt: new Date().toISOString(), queueFinished: true, conservation: c.line, checks: st.smoke }; m2.signatures = { ...(m2.signatures ?? {}), ...Object.fromEntries(Object.entries(st.signatures).filter(([k]) => k.startsWith("smoke.")).map(([k, v]) => [`r9.${k}`, v])) }; writeManifest(NEW_MANI_PATH, m2); st.steps.queueFinished = { at: new Date().toISOString() }; saveState(); }
    say(`\nR9-MIGRATE ${MODE.toUpperCase()} --finish-smoke: ${ck.pass} ok, ${ck.fails.length} failed${all ? "" : " — a request is still locked: run it again later"}`);
    process.exit(ck.fails.length ? 1 : 0);
  }

  // ------------------------------------------------------------------ 0 preflight
  say("\n[0 preflight]");
  say(`  OPERATOR: the round-8 keepers and liquidator (round-8 client) keep running through steps 1-2 — they keep the oracle fresh and protect the open cross; this script also cranks Pyth itself when a mark is older than 25 slots. Stop them AFTER step 2 and BEFORE step 3 (pause files first: cron restarts them). The numbered steps are printed at the end of the DRY.`);
  const codes = {} as Record<LeanProgram, "old" | "new" | "unknown">;
  const solNeed = { buffers: 0, extend: 0, maxBuf: 0 }, codeSpace = new Map<LeanProgram, number>();
  for (const p of LEAN_PROGRAMS) {
    const id = PROG_ID[p], kf = `${KEY_DIR}/${p}-keypair.json`, upg = UPGRADES.includes(p), state = (codes[p] = await codeState(p)), want = state === "old" ? CUR.get(p)! : LEAN_CODE[p];
    const h = await programCodeHash(conn, id, want.len); if (!h) throw new Error(`${p} ${id.toBase58()} is not an upgradeable program`);
    const pinOk = state !== "old" || CUR.get(p)!.rev !== OLD.rev || (old.programs[p].sha256 === OLD.code[p]!.sha256 && Number(old.programs[p].len) === OLD.code[p]!.len);
    ck.ok(state !== "unknown" && (upg || state === "new") && pinOk && h.authority === O.toBase58() && fs.existsSync(kf) && loadKp(kf).publicKey.equals(id),
      `${p} ${id.toBase58()}: deployed code ${state === "new" ? `== the pinned ${LEAN_REV} ELF${upg ? " (ALREADY UPGRADED)" : " (unchanged since round 8)"}` : state === "old" ? (CUR.get(p)!.rev === OLD.rev ? `== the ${OLD.rev} ELF of round 8 (${want.len} B, == the manifest's pin; to be upgraded in step 3)` : `== the ${CUR.get(p)!.rev} build (${want.len} B: upgraded in place since round 8, a layout-neutral program; to be upgraded to the pin in step 3)`) : `UNKNOWN (${h.sha256.slice(0, 16)}…)`}, upgrade authority ${h.authority === O.toBase58() ? "= the funder (kept, disclosed: our recovery lever)" : `${h.authority ?? "NONE"} != funder`}; code space ${h.codeLen} B; key file ${fs.existsSync(kf) ? "present" : `${kf} MISSING`}`);
    { const f = elfOf(p), sz = fs.existsSync(f) ? fs.statSync(f).size : -1, sha = sz >= 0 ? crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex") : "", add = extendBy(h.codeLen, p);
      const bufRent = await conn.getMinimumBalanceForRentExemption(37 + LEAN_CODE[p].len), extRent = add ? (await conn.getMinimumBalanceForRentExemption(45 + h.codeLen + add)) - (await conn.getMinimumBalanceForRentExemption(45 + h.codeLen)) : 0;
      codeSpace.set(p, h.codeLen);
      if (state === "old") { solNeed.buffers += bufRent; solNeed.extend += extRent; if (bufRent > solNeed.maxBuf) solNeed.maxBuf = bufRent; }
      const onchain = await programCodeHash(conn, id, LEAN_CODE[p].len);
      ck.ok(sz === LEAN_CODE[p].len && sha === LEAN_CODE[p].sha256, `  ${p}: LOCAL ELF ${f} ${sz} B sha256 ${sha} ${sz === LEAN_CODE[p].len && sha === LEAN_CODE[p].sha256 ? "==" : "!="} abi.ts PIN ${LEAN_CODE[p].len} B ${LEAN_CODE[p].sha256}; ON CHAIN ${state === "old" ? `${CUR.get(p)!.len} B ${CUR.get(p)!.sha256} = the ${CUR.get(p)!.rev} build${CUR.get(p)!.rev === OLD.rev ? " of round 8" : " (upgraded in place since round 8)"}: differs from the pin, to be upgraded in step 3` : `${LEAN_CODE[p].len} B ${onchain?.sha256 ?? "?"}${state === "new" ? " == the pin" : " UNKNOWN BUILD"}`}; ${state !== "old" ? "nothing to do" : add ? `code space ${h.codeLen} B < ${LEAN_CODE[p].len} B: ExtendProgram by ${add} B first (needed ${LEAN_CODE[p].len - h.codeLen}; the loader's minimum is 10,240): ${sol(extRent)} SOL of rent, kept` : `fits the ${h.codeLen} B of code space (no ExtendProgram)`}; transient upgrade buffer ${sol(bufRent)} SOL (refunded by the upgrade${state === "old" ? "" : "; not needed"})`);
    }
  }
  // not strict yet: the preflight REPORTS who is there; then it stops before anything is sent
  let { w, s: sc, all: blk } = await gate("the preflight", false);
  const done4 = !!st.steps.newMarkets;
  let buffers = 0n;
  say("\n[0a the round-8 markets]");
  for (const s of OLD_SYMS) {
    const x = w.markets.get(old.markets[s].market); if (!x) throw new Error(`old ${s} market ${old.markets[s].market} not found on the Dex`);
    const m = x.m, e = old.markets[s]; buffers += m.buffer ?? 0n;
    const oracleOk = m.oracleAuth.equals(deriveOracleAuth(ADP, new PublicKey(e.adapterCfg))[0]), insOk = m.insuranceAuth?.equals(deriveInsPool(INSM, x.key, BigInt(e.insCooldownSlots ?? "0"), BigInt(e.insWithdrawDelaySlots ?? "0"))[0]) === true, rewOk = m.rewardRecipient.equals(deriveRewAuth(RM, new PublicKey(e.rewardCfg))[0]);
    ck.ok(oracleOk && insOk && rewOk && (m.bufferAuth?.equals(O) === true || (m.buffer ?? 0n) === 0n), `old ${s} ${x.key.toBase58()} (id ${m.marketId}): ${m.statusName}, mark $${U(m.markPrice)}, oracle age ${w.slot - m.lastOracleSlot} slots, oi ${m.oiLong}/${m.oiShort}, IM ${m.imBps} / MM ${m.mmBps}; insurance $${U(m.insurance)} (fronted $${U(m.insFronted)}: normal, a receipt's cash value excludes it), buffer $${U(m.buffer ?? 0n)}, reward pot $${U(m.rewardAccrued)}. Authorities: oracleAuth ${oracleOk ? "= its adapter PDA" : "NOT its adapter PDA"}, insuranceAuth ${insOk ? "= its module pool PDA" : "NOT its module pool PDA"}, rewardRecipient ${rewOk ? "= its reward-module PDA" : "NOT its reward PDA"}, bufferAuth ${m.bufferAuth?.equals(O) ? "= the funder (op 25, no delay: ours to withdraw)" : m.bufferAuth?.toBase58() ?? "ZERO"}`);
    if (!st.steps.closed) ck.ok(m.status === STATUS.ACTIVE, `old ${s}: ACTIVE (the close-out needs live markets)`);
  }
  say(`\n[0b every account of insurance_module ${INSM.toBase58()}, percolator_vault ${PV.toBase58()}, oracle_amm_matcher ${AMM.toBase58()}]`);
  const mkOfPool = (p: InsPoolRow) => w.markets.get(p.market.toBase58());
  const poolViewOf = (p: InsPoolRow) => { const mk = mkOfPool(p); return mk ? insPoolView(p.kind === 1 ? 1 : 0, { insurance: mk.m.insurance, insFronted: mk.m.insFronted, buffer: mk.m.buffer ?? 0n }) : null; };
  let insCash = 0n, receiptRent = 0n;
  for (const p of sc.pools) {
    const mk = mkOfPool(p), rs = sc.receipts.filter((r) => r.pool.equals(p.key)), sum = rs.reduce((a, r) => a + r.shares, 0n);
    if (p.size === OLD.insPoolR7 && !rs.length) continue;   // round <= 7 pools: refused since round 8, nothing on them (counted below)
    say(`  pool ${p.key.toBase58()} ${p.size} B ${p.size >= OLD.insPool160 ? `${p.size < INS_POOL_SIZE ? "(round 8 size: FROZEN by the upgrade) " : ""}kind ${p.kind} (${kindName(p.kind === 1 ? 1 : 0)}), cooldown ${p.cooldown}, withdraw delay ${p.delay}` : "(round <= 7: refused since round 8)"}: market ${mk ? `${mk.sym} ${mk.m.statusName}, insurance $${U(mk.m.insurance)} + fronted $${U(mk.m.insFronted)}, buffer $${U(mk.m.buffer ?? 0n)}` : `${short(p.market)} (${p.dex.equals(DEX) ? "closed" : "another Dex"})`}; totalShares ${p.totalShares} = receipts ${sum} + ${p.totalShares - sum} dead`);
  }
  for (const r of sc.receipts) {
    const p = sc.pools.find((x) => x.key.equals(r.pool)), pv = p ? poolViewOf(p) : null, v = p && pv ? insShareValue(r.shares, p.totalShares, pv) : { cash: 0n };
    if (r.ours && r.size === OLD.insReceipt) { insCash += v.cash; receiptRent += BigInt(r.lamports); }
    say(`  ${r.ours ? "ours       " : "THIRD PARTY"} insurance receipt ${r.key.toBase58()} ${r.size} B owner ${r.owner.toBase58()} pool ${short(r.pool)}${p && mkOfPool(p) ? ` (${mkOfPool(p)!.sym})` : ""}: ${r.shares} shares = $${U(v.cash)} cash${r.pending > 0n ? `, ${r.pending} queued until slot ${r.unlock}${w.slot >= r.unlock ? " (MATURED)" : ""}` : r.size === OLD.insReceipt && r.shares > 0n ? ", nothing queued" : ""}${r.size === OLD.insReceiptR7 ? " (round <= 7 size: frozen since round 8)" : ""}`);
  }
  for (const v of sc.vaults) {
    const lp = w.pfls.find((x) => x.key.equals(v.portfolio));
    say(`  ${v.cls === "ours" ? "ours       " : v.cls === "dead" ? "dead       " : "THIRD PARTY"} vault ${v.key.toBase58()} ${v.size} B: totalShares ${v.totalShares} (${v.receipts.length} receipt(s)), lockup ${v.lockup}, portfolio ${v.portfolio.toBase58()} ${lp ? `NAV $${U(lp.p.capital + lp.p.totalLockedMm)} [${legsStr(w, lp.p)}]` : v.dex.equals(DEX) ? "(not found)" : "(another Dex)"}`);
    for (const r of v.receipts) say(`    ${r.ours ? "ours       " : "THIRD PARTY"} vault receipt ${r.key.toBase58()} ${r.size} B owner ${r.owner.toBase58()}: ${r.shares} shares, last deposit slot ${r.lastDeposit}${v.size === OLD.pvVault ? ` (withdrawable from slot ${r.lastDeposit + v.lockup}${w.slot >= r.lastDeposit + v.lockup ? ": NOW" : ""})` : ""}`);
  }
  for (const c of sc.ctxs) say(`  ${c.cls === "ours" ? "ours       " : c.cls === "dead" ? "dead       " : c.cls === "third" ? "THIRD PARTY" : "UNKNOWN    "} ctx ${c.key.toBase58()} ${c.size} B: LP ${c.lp ? `${c.lp.toBase58()} ${c.lpRow ? `(owner ${short(c.lpRow.p.owner)}, equity $${U(c.lpRow.p.capital + c.lpRow.p.totalLockedMm)}, [${legsStr(w, c.lpRow.p)}])` : "(NOT a portfolio of this Dex)"}` : "none (pinned to the zero key: never quotes)"}${c.key.equals(OLD_CTX) ? "  <- the round-8 ctx" : ""}`);
  const r7pools = sc.pools.filter((p) => p.size === OLD.insPoolR7).length, rc104 = sc.receipts.filter((r) => r.size === OLD.insReceipt);
  ck.ok(sc.unknown.length === 0, `the three programs own: ${sc.pools.length} insurance pool(s) (${r7pools} of ${OLD.insPoolR7} B from rounds <= 7, ${sc.pools.filter((p) => p.size === OLD.insPool160).length} of ${OLD.insPool160} B${INS_POOL_SIZE > OLD.insPool160 ? ` (round 8: frozen by the upgrade), ${sc.pools.filter((p) => p.size === INS_POOL_SIZE).length} of ${INS_POOL_SIZE} B` : ""}), ${sc.receipts.length} insurance receipt(s) (${rc104.length} of ${OLD.insReceipt} B, ${sc.receipts.filter((r) => r.size === MODULE_INS_RECEIPT_SIZE).length} of ${MODULE_INS_RECEIPT_SIZE} B, ${sc.receipts.filter((r) => r.size === OLD.insReceiptR7).length} of ${OLD.insReceiptR7} B), ${sc.vaults.length} vault(s), ${sc.pvReceipts.length} vault receipt(s), ${sc.ctxs.length} ctx(s) (${sc.ctxs.filter((c) => c.size === OLD.ctx).length} of ${OLD.ctx} B), ${sc.zeroed} never-used zeroed account(s), ${sc.closed} closed${sc.unknown.length ? `, and UNKNOWN: ${sc.unknown.join(", ")}` : ""}`);
  say("\n[0c who is on the Dex]");
  const notes: string[] = [];
  for (const r of w.pfls) {
    const eq = r.p.capital + r.p.totalLockedMm;
    if (!r.ours && eq === 0n && !openLegs(r.p).length) continue;
    say(`  ${r.ours ? "ours       " : r.name === "liquidator" ? "liquidator " : r.p.owner.equals(O) ? "funder      " : "THIRD PARTY"} ${r.key.toBase58()} ${r.name} (owner ${short(r.p.owner)}): capital $${U(r.p.capital)} + locked $${U(r.p.totalLockedMm)}; ${legsStr(w, r.p)}${r.pend !== 0n ? `, unsettled $${U(r.pend)}` : ""}`);
    if (!r.ours && r.name !== "liquidator" && !openLegs(r.p).length) notes.push(`${r.key.toBase58()} (owner ${r.p.owner.toBase58()}) $${U(eq)}`);
  }
  if (notes.length) ck.note(`collateral WITHOUT a leg on ${notes.length} third-party portfolio(s) — not a stop: the core program and the Dex are not touched, their owners withdraw whenever they like, this script never names them: ${notes.join("; ")}`);
  const third = blk.filter((b) => b.third), mineLeft = blk.filter((b) => !b.third);
  ck.ok(third.length === 0, `THIRD-PARTY GATE: ${third.length ? `STOP, nothing is sent — ${third.map((b) => b.text).join("; ")}` : `nobody else holds a 104 B insurance receipt, a share of a 264 B vault / an 88 B vault receipt, inventory on a 1,712 B ctx or a leg on this Dex (${w.pfls.filter((r) => !r.ours).length} other portfolio(s), ${w.pfls.filter((r) => r.name === "liquidator").length} of them the liquidator's)`}`);
  say(`  still to do before the upgrade (ours, steps 1-2): ${mineLeft.length ? mineLeft.map((b) => b.text).join("; ") : "nothing"}`);
  const funderUsdc = await tokenBal(fTok), funderSol = await conn.getBalance(O);
  const funder0 = st.funderUsdc0 !== undefined ? BigInt(st.funderUsdc0) : funderUsdc;

  say("\n[0d the money, the waits and the plan]");
  const legs0 = oldLegs(w), lp0 = row(w, OLD_LP), ov = sc.vaults.find((v) => v.key.equals(OLD_VAULT)), ourVaultRc = (ov?.receipts ?? []).filter((r) => r.ours && r.size === OLD.pvReceipt);
  for (const l of legs0) say(`  to close: ${l.r.name} ${l.takerIsLong ? "LONG" : "SHORT"} ${l.qty} ${l.sym} (~$${U(notionalAtMark(l.qty, w.markets.get(l.market.toBase58())!.m.markPrice))})`);
  // the LP must hold exactly the other side of our takers: then closing them leaves it flat
  const lpMatch = OLD_SYMS.every((s) => { const mk = oldKey(s), net = (side: number) => legs0.filter((l) => l.market.equals(mk) && l.takerIsLong === (side === SIDE.LONG)).reduce((a, l) => a + l.qty, 0n); return legQty(lp0.p, mk, SIDE.SHORT) === net(SIDE.LONG) && legQty(lp0.p, mk, SIDE.LONG) === net(SIDE.SHORT); });
  ck.ok(lpMatch || !!st.steps.closed, `the round-8 LP ${OLD_LP.toBase58()} (our vault's) [${legsStr(w, lp0.p)}] holds exactly the other side of our ${OLD_TAKERS.length} position(s): closing them leaves it flat${lpMatch ? "" : " — NOT SO: somebody else trades against the LP (see 0c)"}`);
  const takersEq = OLD_TAKERS.reduce((a, k) => a + equityOf(row(w, k)), 0n), lpEq = equityOf(lp0);
  const vaultShares = ourVaultRc.reduce((a, r) => a + r.shares, 0n), vaultValue = ov && ov.totalShares > 0n ? (vaultShares * lpEq) / ov.totalShares : 0n;
  const closeFees = legs0.reduce((a, l) => { const m = w.markets.get(l.market.toBase58())!.m; return a + (2n * notionalAtMark(l.qty, m.markPrice) * m.tradeFeeBps) / 10_000n; }, 0n);
  const estRecovered = funderUsdc - funder0 + (st.steps.withdrawn ? 0n : insCash + buffers + takersEq + vaultValue - closeFees);
  const targetOf = (recovered: bigint) => (recovered > RESERVE ? ((recovered - RESERVE) / 10n / 10_000n) * 10_000n : 0n);
  // a resumed run keeps the target FIXED (the money is in the new markets by then, not in the wallet)
  const estTarget = st.steps.target ? BigInt(st.steps.target.target) : process.env.TARGET_USD ? parseUsd(process.env.TARGET_USD) : targetOf(estRecovered);
  say(`  comes back: ${rc104.filter((r) => r.ours).length} insurance receipt(s) $${U(insCash)} (cash value; a fronted part is not paid) + buffers $${U(buffers)} + cross${OLD_CANARY ? " + canary" : ""} $${U(takersEq)} + our vault shares $${U(vaultValue)} (${vaultShares} of ${ov?.totalShares ?? 0n}, LP equity $${U(lpEq)}) - closing fees ~$${U(closeFees)} (2 bps per side, to the old markets' reward pots)${funderUsdc !== funder0 ? ` + already in the wallet $${U(funderUsdc - funder0)}` : ""} = ~$${U(estRecovered)}; plus ${sol(receiptRent + ourVaultRc.reduce((a, r) => a + BigInt(r.lamports), 0n))} SOL of receipt rent`);
  say(`  left behind: the 1,000 dead shares of each old pool and of the old vault (~$0.003), the old markets' reward pots ($${U(OLD_SYMS.reduce((a, s) => a + w.markets.get(old.markets[s].market)!.m.rewardAccrued, 0n))}: trade fees, the reward module's), the rent of the old pools / vault / ctx / markets (none of them has a close instruction)`);
  say(`  NEW per-target size: floor(($${U(estRecovered)} - $${U(SMOKE_USD)} smoke reserve - $${U(CANARY_USD)} new canary) / 10) to the cent = $${U(estTarget)} x 10 = $${U(10n * estTarget)}: insurance receipts x 2, buffer receipts x 2, cross portfolio + vault LP = 6 targets ($${U(6n * estTarget)}); the funder's own $${U(funder0)} USDC is not used${st.steps.target ? " — FIXED in the state file" : process.env.TARGET_USD ? `; TARGET_USD=${process.env.TARGET_USD} overrides` : ". An estimate until step 2 has everything back; step 4 fixes it in the state file"}`);
  const ms0 = await slotMs();
  { const oldDelays = sc.pools.filter((p) => rc104.some((r) => r.ours && r.shares > 0n && r.pool.equals(p.key))).map((p) => p.delay), maxDelay = oldDelays.reduce((a, x) => (x > a ? x : a), 0n);
    const vLock = ourVaultRc.map((r) => r.lastDeposit + (ov?.lockup ?? 0n)).reduce((a, x) => (x > a ? x : a), 0n);
    say(`  WAITS at ${ms0.toFixed(0)} ms / slot: (1) the round-8 insurance queue: ${maxDelay} slots = ~${((Number(maxDelay) * ms0) / 60_000).toFixed(1)} min after step 1's RequestWithdraw (it runs while the positions are closed; step 2 waits R9_QUEUE_WAIT_S=${QUEUE_WAIT_S} s for the rest, else exit 75 and a re-run); (2) the old vault's lockup ${ov?.lockup ?? 0n} slots after the last deposit: ${vLock && w.slot < vLock ? `until slot ${vLock} (${vLock - w.slot} to go)` : "passed"}; (3) the ELF buffers of step 3: ~${UPGRADES.filter((p) => codes[p] === "old").reduce((a, p) => a + Math.ceil(LEAN_CODE[p].len / 1000), 0)} write transactions in all; (4) step 6: the smoke's $1 receipts wait ${INS_DELAY > BUF_DELAY ? INS_DELAY : BUF_DELAY} slots (pools) and ${VAULT_LOCKUP > VAULT_DELAY ? VAULT_LOCKUP : VAULT_DELAY} slots (vault) = ~${((Number([INS_DELAY, BUF_DELAY, VAULT_LOCKUP, VAULT_DELAY].reduce((a, x) => (x > a ? x : a), 0n)) * ms0) / 60_000).toFixed(1)} min, then --finish-smoke`); }
  { const rents = await Promise.all([MARKET_SIZE, ADAPTER_CFG_SIZE, REWARD_CFG_SIZE, 165, MODULE_INS_RECEIPT_SIZE, ORACLE_AMM_CTX_SIZE, PORTFOLIO_SIZE, PV_VAULT_SIZE, PV_RECEIPT_SIZE].map((n) => conn.getMinimumBalanceForRentExemption(n)));
    const perMarket = rents[0] + rents[1] + rents[2] + 3 * rents[3] + 2 * rents[4] + 2 * Number(INS_POOL_MIN_RENT_LAMPORTS), newRent = 2 * perMarket + rents[5] + 3 * rents[6] + rents[7] + rents[3] + rents[8], smokeRent = 4 * rents[4] + rents[8];
    const maxBuf = Math.max(0, ...(await Promise.all(UPGRADES.filter((p) => codes[p] === "old").map((p) => conn.getMinimumBalanceForRentExemption(37 + LEAN_CODE[p].len))))), peak = (done4 ? 0 : newRent + smokeRent) + solNeed.extend + maxBuf + 50_000_000;
    ck.ok(funderSol > peak, `SOL: the funder holds ${sol(funderSol)}. Needs: ExtendProgram ${sol(solNeed.extend)} (kept) + the ${UPGRADES.filter((p) => codes[p] === "old").length} transient upgrade buffers ${sol(solNeed.buffers)} in all (one at a time, each refunded by its upgrade: ${sol(maxBuf)} at the peak) + ${sol(done4 ? 0 : newRent)} of rent for the new accounts (2 markets with adapter cfg, reward cfg, 3 token accounts, 2 pools, 2 receipts; the ctx; the vault state, its portfolio, its fee token account, our receipt; cross and canary portfolios) + ${sol(done4 ? 0 : smokeRent)} for the 5 smoke receipts (returned) + ~0.05 of fees => ~${sol(solNeed.extend + (done4 ? 0 : newRent) + 50_000_000)} SOL spent or locked, ~${sol(peak)} SOL needed at the peak; ${sol(receiptRent)} comes back from the old insurance receipts`); }
  let planLev: bigint | null = null;
  if (!done4) {
    say("\n[0e the deploy runbook's own DRY with the environment of step 4 (in ITS dry mode it plans new program ids: ignore its SOL / USDC totals — step 4 runs it on the existing ids and Dex)]");
    const r = spawnSync("npx", ["tsx", `${REPO}/scripts/lean-v2-deploy.ts`], { encoding: "utf8", env: { ...deployEnv(estTarget), V2_REF_MANIFEST: DEVNET ? `${REPO}/lean-mainnet-v5.json` : MANI_PATH, V2_TEST_ABORT_AFTER: "", ...(DEVNET ? { SOLANA_RPC_URL: `https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`, V2_KEY_DIR: `${HOME}/.config/solana/lean-v2` } : {}) }, maxBuffer: 1 << 26, cwd: REPO });
    const lines = `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter((l) => l.trim() && !/npm warn/.test(l));
    for (const l of lines.filter((l) => /^\s*FAIL|PLAN (cross|OracleAmm|PercolatorVault|portfolio (ammLp|userCross)|BTC: CreateMarket|BTC insurance|BTC buffer)|NOTE (CROSS|censorship)|V2-DEPLOY|ERR|bands at|market-birth/.test(l))) say(`  | ${l.slice(0, 1500)}`);
    ck.ok(r.status === 0, `lean-v2-deploy.ts DRY (${LEAN_REV}; V2_ROUND=9 IM_BPS=${IM_BPS} MM_BPS=${MM_BPS} PRIZE_LEVERAGE=${LEVERAGE} INSURANCE_AUTH=module INS_WITHDRAW_DELAY_SLOTS=${INS_DELAY} BUFFER_AUTH=module BUFFER_WITHDRAW_DELAY_SLOTS=${BUF_DELAY} VAULT_LOCKUP_SLOTS=${VAULT_LOCKUP} VAULT_WITHDRAW_DELAY_SLOTS=${VAULT_DELAY} AMM_COOLDOWN_SLOTS=${AMM_COOLDOWN} PRIZE_USD=BUFFER_USD=${U(estTarget)}${DEVNET ? "; its DRY always reads mainnet" : ""}) exited ${r.status}`);
    const lv = /against the OracleAmm = (\d+)\.(\d\d)x/.exec(lines.find((l) => /PLAN cross portfolio/.test(l)) ?? "");
    planLev = lv ? BigInt(lv[1]) * 10_000n + BigInt(lv[2]) * 100n : null;
    ck.ok(planLev !== null && planLev >= MIN_CROSS_LEV_BPS, `standing rule, max risk: the planned cross position is ${planLev === null ? "UNREADABLE" : fmtX(planLev)} >= ${fmtX(MIN_CROSS_LEV_BPS)} (single cross vs the AMM; LP inventory; canary $${U(CANARY_USD)}; funding on; maxFrontBps 5000; reward auctions; liquidator with own-winner refresh)`);
  }
  say("\n[0f simulations on the present state (raw round-8 instructions; each only while its program still runs the round-8 code)]");
  if (legs0.length && !st.steps.closed && codes.oracle_amm_matcher === "old") {
    for (const s of OLD_SYMS) await freshenSim(s);
    const tops = new Map<string, Awaited<ReturnType<typeof topUp>>>();
    for (const k of OLD_TAKERS) { const t = await topUp(w, row(w, k)); tops.set(k.toBase58(), t); if (t) ck.note(`step 1 will top up first — ${t.text}`); }
    for (const l of legs0) { const c = await closeIxs(l.r.key, l.market, l.takerIsLong, l.qty), t = tops.get(l.r.key.toBase58()), bare = t ? await simulate(conn, O, c.ixs) : null, r = await simulate(conn, O, [...(t?.ixs ?? []), ...c.ixs]);
      ck.ok(r.ok || r.code === 106 || r.code === 300, `${t ? `[after the top-up of $${U(t.need)} in the same simulated transaction; WITHOUT it: ${bare!.name}] ` : ""}close ${l.r.name} ${l.takerIsLong ? "LONG" : "SHORT"} ${c.q}${c.q < l.qty ? ` (a maxFillQty slice of ${l.qty}: ${Math.ceil(Number(l.qty) / Number(c.q))} fills)` : ""} ${l.sym} reduce-only against the round-8 ctx simulates ${r.name} (${r.cu} CU)${r.ok ? "" : " — a stale oracle / Pyth feed only: step 1 cranks before every fill"}`); }
  }
  if (codes.insurance_module === "old") {
    for (const r of rc104.filter((x) => x.ours && x.shares > 0n)) {
      const p = sc.pools.find((x) => x.key.equals(r.pool)); if (!p) { ck.ok(false, `our receipt ${r.key.toBase58()}: its pool ${r.pool.toBase58()} is not an account of the module`); continue; }
      const req = r.pending === 0n && p.delay > 0n ? await simulate(conn, O, [legacy.insRequest(p.key, p.market, r.key, r.shares)]) : null, wd = await simulate(conn, O, [legacy.insWithdraw(p.key, p.market, r.key, r.shares)]);
      const wantWd = p.delay === 0n || (r.pending >= r.shares && w.slot >= r.unlock) ? null : r.pending === 0n ? 511 : 513;
      ck.ok((!req || req.ok) && (wantWd === null ? wd.ok : wd.code === wantWd) && !!mkOfPool(p), `our 104 B receipt ${r.key.toBase58()} (${mkOfPool(p)?.sym ?? "?"}, ${r.shares} shares, pool delay ${p.delay}): ${req ? `RequestWithdraw of all (4 accounts) simulates ${req.name} (${req.cu} CU); ` : ""}Withdraw now simulates ${wd.name}${wantWd === null ? "" : ` (expected ${wantWd}: ${wantWd === 511 ? "nothing queued yet" : "the request has not matured"})`}`);
    }
    const empty = rc104.filter((x) => x.ours && x.shares === 0n);
    if (empty.length) { const sim = await simulate(conn, O, empty.slice(0, 8).map((r) => legacy.insClose(r.key))); ck.ok(sim.ok, `CloseReceipt x ${Math.min(8, empty.length)} (of the ${empty.length} EMPTY 104 B receipt(s) of ours) in one transaction simulates ${sim.name} (${sim.cu} CU)`); }
  } else if (rc104.some((r) => r.ours)) ck.ok(false, `insurance_module already runs ${LEAN_REV} but ${rc104.filter((r) => r.ours).length} 104 B receipt(s) of ours exist: they are FROZEN — roll the module back to ${OLD.rev} first`);
  if (codes.percolator_vault === "old") for (const r of ourVaultRc) {
    const sim = await simulate(conn, O, [...openLegs(lp0.p).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: OLD_LP })), legacy.pvWithdraw(OLD_VAULT, r.key, OLD_LP, r.shares, openLegs(lp0.p).map((l) => l.market))]), flat = !openLegs(lp0.p).length;
    /* with inventory open a burn that leaves the initial margin (a small receipt) is accepted, a larger one refused: both fine */ ck.ok(flat ? sim.ok : true, `our 88 B vault receipt ${r.key.toBase58()}: WithdrawVault of ALL ${r.shares} shares simulates ${sim.name}${flat ? "" : " — with the LP holding inventory only a burn that leaves its initial margin passes (108 otherwise): step 2 sends it once the LP is flat"}`);
  }
  for (const s of OLD_SYMS) {
    const m = w.markets.get(old.markets[s].market)!.m; if ((m.buffer ?? 0n) === 0n) continue;
    const sim = await simulate(conn, O, [withdrawBuffer(P, VA, { market: oldKey(s), bufferAuth: O, destToken: fTok, amount: m.buffer! })]);
    ck.ok(sim.ok, `old ${s}: core op 25 WithdrawBuffer of the whole $${U(m.buffer!)} by the funder simulates ${sim.name} (${sim.cu} CU)`);
  }
  await conserve("the preflight (nothing sent)");
  if (!EXEC) {
    ck.note(`not simulated: everything on the NEW layouts (136 B receipts on insurance / buffer pools, the 296 B vault's queue, the 1,792 B ctx) needs the upgraded programs — proven on the devnet rehearsal (lean-devnet/${LEAN_REV}/r9/*.txt)`);
    say("\n[PLAN]");
    say(`  1 queue + close: RequestWithdraw on ${rc104.filter((r) => r.ours && r.shares > 0n && r.pending === 0n).length} receipt(s); ${legs0.map((l) => `${l.r.name} ${l.takerIsLong ? "LONG" : "SHORT"} ${l.qty} ${l.sym}`).join(", ") || "nothing open"} reduce-only against the round-8 ctx; the LP ends flat`);
    say(`  2 withdraw: ONE WithdrawVault of ${vaultShares} shares ~$${U(vaultValue)}; the cross${OLD_CANARY ? " and canary" : ""} collateral; ${OLD_SYMS.length} buffers $${U(buffers)} (op 25); after the queue ${rc104.filter((x) => x.ours && x.shares > 0n).length} insurance receipt(s) $${U(insCash)}; CloseReceipt x ${rc104.filter((x) => x.ours).length} (${sol(receiptRent)} SOL) -> ${fTok.toBase58()}`);
    say(`  3 upgrade in place, gate before and after every buffer: ${UPGRADES.map((p) => `${p} ${codes[p] === "new" ? "(already done)" : `${LEAN_CODE[p].len} B sha256 ${LEAN_CODE[p].sha256.slice(0, 12)}…`}`).join("; ")}. ROLLBACK (only before step 4's first deposit): write-buffer + upgrade of the ${OLD.rev} ELFs onto the same ids`);
    say(`  4 TARGET ~$${U(estTarget)}: lean-v2-deploy.ts on the same program ids / Dex, V2_ROUND=9: NEW BTC + ETH markets IM ${IM_BPS} / MM ${MM_BPS}, funding cap ${FUND_CAP} bps / 8 h + step ${FUND_STEP}, maxFrontBps 5000, maxMove 5, insurance pools (delay ${INS_DELAY}) and buffer pools (delay ${BUF_DELAY}; bufferAuth = the pool PDA) with $TARGET on each of the four ${MODULE_INS_RECEIPT_SIZE} B receipts, a NEW ${PV_VAULT_SIZE} B vault (lockup ${VAULT_LOCKUP}, delay ${VAULT_DELAY}) as the LP of a NEW ${ORACLE_AMM_CTX_SIZE} B ctx (cooldown ${AMM_COOLDOWN}), probe fill, cross as planned in 0e; then a NEW canary of $${U(CANARY_USD)}`);
    say(`  5 ${path.basename(NEW_MANI_PATH)} (round 9; the round-8 markets under retiredMarkets, left ACTIVE and empty). OPERATOR then: keepers + liquidator + monitor on the new manifest`);
    say(`  6 smoke on the new markets with $${U(SMOKE_USD)} of the recovered money (returned to the wallet at the end; $4 of it waits in the four pools' queues and $1 in the vault's)`);
    { // the operator's run sheet, with the numbers of THIS state
      const octxB = await acct(conn, OLD_CTX), ctxSlotMax = new Map<string, bigint>();
      if (octxB) for (const sl of ctxSlots(octxB)) for (const [k, v] of w.markets) if (v.m.marketId === sl.marketId) ctxSlotMax.set(k, sl.maxFillQty);
      const topLines: string[] = []; for (const k of OLD_TAKERS) { const t = await topUp(w, row(w, k)); if (t) topLines.push(`${row(w, k).name} $${U(t.need)}${t.fromBuffer > 0n ? ` ($${U(t.fromBuffer)} from a buffer)` : " from the wallet"}`); }
      const tmp = "${TMPDIR:-/tmp}", oldIdent = crypto.createHash("sha256").update([P.toBase58(), DEX.toBase58(), ...OLD_SYMS.map((s) => old.markets[s].market as string).sort()].join("|")).digest("hex").slice(0, 16);
      const todo = UPGRADES.filter((p) => codes[p] === "old"), nBuf = todo.reduce((a, p) => a + Math.ceil(LEAN_CODE[p].len / 1000), 0), qMin = ((2800 * ms0) / 60_000).toFixed(0);
      const cmd = (until: string) => `CONFIRM_MAINNET=yes npx tsx scripts/lean-mainnet-r9-migrate.ts --live${until}`;
      const S = [
        "[OPERATOR STEPS — mainnet round 8 -> round 9]",
        "Two checkouts. A = the checkout whose cron starts the ROUND-8 keepers + liquidator (the round-8 client; leave its code alone until step 9). B = a checkout of the round-9 branch (this script, abi.ts pins " + LEAN_REV + "). EVERY command below runs in B unless it says A. This script carries its own raw round-8 instructions: the operator needs NO round-8 client for the migration itself — A only matters as the home of the running round-8 keepers.",
        "The round-8 keepers + liquidator KEEP RUNNING through steps 1-2 (they keep the oracle fresh and protect the open cross while it is closed; rehearsed twice on devnet with them running). They are stopped after step 2 and before step 3: after the upgrades the round-8 client cannot read the new accounts, and this checkout's client cannot read the old ones.",
        `Keep the funder wallet ${O.toBase58()} QUIET from step 1 until step 4 has printed TARGET: TARGET = (funder USDC after step 2 - funder USDC at the first passing preflight - reserve) / 10, fixed once in the state file. Nothing else may move the funder's USDC in between (the liquidator's TOPUP_FROM_FUNDER must be off: check  grep -c '^TOPUP_FROM_FUNDER=on' ~/.lean-r5-liquidator.env  prints 0). The top-up of step 1 may use the funder's whole USDC balance until step 2 returns it.`,
        "",
        ` 0  PREPARE (no transaction).  ls ${BUILD}/*.so  &&  npm run -s typecheck:scripts  &&  npx tsx scripts/lean-mainnet-r9-migrate.ts        -> must end "R9-MIGRATE DRY: N ok, 0 failed". Read the per-program LOCAL ELF / PIN / ON CHAIN lines, the THIRD-PARTY GATE line and the SOL line (the funder needs ~${sol(solNeed.extend + solNeed.maxBuf + 100_000_000)} SOL free: ${sol(solNeed.extend)} ExtendProgram kept, ${sol(solNeed.maxBuf)} for the largest transient buffer (each is refunded by its upgrade), ~0.04 of new rent, ~0.05 of fees).`,
        ` 1  QUEUE + CLOSE + WITHDRAW.  ${cmd(" --until=2")}`,
        `      RequestWithdraw on our insurance receipts; a TOP-UP of our own collateral for a position whose equity is below its initial margin — without it every reducing AMM fill fails 107 (today: ${topLines.join("; ") || "none needed"}); money the wallet lacks is taken from a round-8 buffer first (core op 25), and everything returns in this same step; ~${legs0.length ? legs0.reduce((a, l) => a + Math.ceil(Number(l.qty) / Number(ctxSlotMax.get(l.market.toBase58()) ?? l.qty)), 0) : 0} closing fills with own Pyth cranks (~3-5 min), ONE WithdrawVault, collateral, buffers; then it waits for the insurance queue (2,800 slots = ~${qMin} min from the RequestWithdraw; R9_QUEUE_WAIT_S=${QUEUE_WAIT_S} s).`,
        `      EXIT 75 = "WAITING": nothing is wrong, the queue has not matured. Run the SAME command again after the slot it printed. EXIT 0 = "stopped after step 2": everything of ours is out and every 104 B receipt is closed.`,
        "      Between step 1 and the end of step 2 our insurance receipts are still exposed and still back the positions being closed (intended).",
        ` 2  STOP THE ROUND-8 KEEPERS + LIQUIDATOR (cron would restart them: pause first).`,
        `      touch ~/.lean-r5-keepers.pause ~/.lean-r5-liquidator.pause`,
        ...OLD_SYMS.map((s) => `      kill "$(awk '{print $1; exit}' ${tmp}/lean-quote-keeper-${old.markets[s].market}.lock)"      # round-8 ${s} keeper`),
        `      kill "$(awk '{print $1; exit}' ${tmp}/lean-liquidator-${oldIdent}.lock)"      # round-8 liquidator (or the LOCK_FILE of ~/.lean-r5-liquidator.env)`,
        "      (the lock files live in the TMPDIR of the process that started the keepers — cron's; if your shell has another TMPDIR, look in cron's, usually /tmp)",
        "      Check: pgrep -af '_lean-quote-keeper|_lean-liquidator' prints nothing.",
        ` 3  UPGRADE (${todo.length} program(s): ${todo.join(", ") || "none"}; ~${nBuf} buffer-write transactions, ~5-10 min).  ${cmd(" --until=3")}`,
        `      Per program: gate, ${todo.filter((p) => { const h = codeSpace.get(p) ?? 0; return LEAN_CODE[p].len > h; }).join(", ") || "no program"} needs ExtendProgram first (10,240 B), write-buffer, buffer == pinned ELF, gate again, ONE Upgrade transaction, on-chain sha256 == abi.ts. A re-run skips what is done (write-buffer resumes).`,
        `      ROLLBACK BOUNDARIES: before step 3 NO code has changed (steps 1-2 only moved our own money home: to undo, re-open the round with the round-8 client). After step 3 and BEFORE step 4's first deposit a rollback = upgrading the ${OLD.rev} ELFs back onto the same ids (nothing is on a new layout yet). From step 4's first deposit on it is a ONE-WAY DOOR: a rollback would freeze every new receipt, the new vault and the new ctx.`,
        ` 4  NEW MARKETS + CANARY + MANIFEST (~5 min).  ${cmd(" --until=5")}`,
        `      Prints TARGET (expected ~$${U(estTarget)}) and fixes it in the state file; creates the markets, pools, vault, ctx, cross, canary; writes ${path.basename(NEW_MANI_PATH)} and marks it round9CompleteAt only when every check of step 5 passed. Interrupted? Run the same command again: TARGET is not recomputed, landed deposits are found on chain and not repeated.`,
        ` 5  START THE NEW KEEPERS + LIQUIDATOR AT ONCE (a market without an oracle update for 9,000 slots = ~${((9000 * ms0) / 60_000).toFixed(0)} min can be wound down by anybody).`,
        `      R5_KEEPERS_PAUSE=/nonexistent scripts/lean-r5-keepers-start.sh        # B: picks ${path.basename(NEW_MANI_PATH)} (scripts/lean-live-manifest.sh: round9CompleteAt), PYTH_SEED_TAG=r9`,
        `      R5_LIQUIDATOR_PAUSE=/nonexistent scripts/lean-r5-liquidator-start.sh  # B: the production liquidator of this branch`,
        "      (the pause files stay: they keep A's cron from starting round-8 processes; the settings files ~/.lean-r5-keepers.env / ~/.lean-r5-liquidator.env are the same)",
        "      Check: scripts/lean-r5-liquidator-start.sh --health  -> exit 0;  tail ~/lean-r5-keeper-btc.out ~/lean-r5-keeper-eth.out ~/lean-r5-liquidator.out",
        ` 6  SMOKE (~${qMin}-${Number(qMin) + 5} min incl. the $1 receipts' queues).  ${cmd("")}`,
        `      If it ends with "$1 smoke receipts are still locked": ${cmd(" --finish-smoke")}   after the slots it printed.`,
        " 7  POST-RUN CHECKS.  npx tsx scripts/_lean-oi-monitor.ts --once   (one line per market + cross + canary on the new manifest; V == SPL)",
        `      npx tsx scripts/lean-round-readme.ts --write      (README round block + trust note from ${path.basename(NEW_MANI_PATH)})`,
        `      npx tsx scripts/lean-mainnet-r9-migrate.ts --live is idempotent: a plain re-run must print 0 failed and send nothing.`,
        ` 8  COMMIT in B: ${path.basename(NEW_MANI_PATH)}, ${path.basename(STATE_PATH)}, ${path.basename(NEW_MANI_PATH).replace(/\.json$/, ".canary-state.json")}, README.md; merge the round-9 branch to master (abi.ts pins ${LEAN_REV} == on chain == ${path.basename(NEW_MANI_PATH)} programs.*).`,
        " 9  SWITCH A: git pull in A (round-9 code + the v6 manifest), then  rm ~/.lean-r5-keepers.pause ~/.lean-r5-liquidator.pause  — cron's start scripts are idempotent (per-market lock files): they find the processes of step 5 running (same lock files — start step 5 with the TMPDIR cron uses, i.e. unset TMPDIR if your shell sets one), and restart them from A when they die.",
        "",
        "ON A STOP (\"gate … failed — STOP\" / \"preflight failed\" / exit 1): nothing was sent in that step. Read the line: a THIRD PARTY (somebody's receipt, vault share or position on a round-8 account, or a leg on the liquidator's takeover portfolio) is never worked around — wait for it to leave or contact its owner; then run the same command again. A failed check after transactions = stop and read; every step is resumable from the state file, never delete it.",
      ];
      for (const l of S) say(l);
    }
    say(`\nR9-MIGRATE DRY: ${ck.pass} ok, ${ck.fails.length} failed — nothing was sent, no file was written`);
    process.exit(ck.fails.length ? 1 : 0);
  }
  if (ck.fails.length) throw new Error(`preflight failed (${ck.fails.length}): nothing was sent`);
  // the baseline of "recovered" is taken once, when a preflight first passes (nothing has been sent before this line)
  if (st.funderUsdc0 === undefined) { st.funderUsdc0 = funderUsdc.toString(); st.startedAt = new Date().toISOString(); saveState(); }
  stopAfter(0);

  // ------------------------------------------------------------------ 1 queue the insurance, close our positions against the LP
  say("\n[1 RequestWithdraw on every 104 B insurance receipt of ours, then close the canary and the cross against the round-8 ctx]");
  if (st.steps.closed) say("  already done (state file)");
  else {
    ({ w, s: sc } = await gate("step 1"));
    if ((await codeState("insurance_module")) !== "old" || (await codeState("oracle_amm_matcher")) !== "old" || (await codeState("percolator_vault")) !== "old") throw new Error("step 1 needs insurance_module, oracle_amm_matcher and percolator_vault on the round-8 code: STOP");
    // (a) the queue FIRST: its delay runs while we unwind. The receipts stay exposed (a bad debt during the close-out
    // still hits them) and the insurance keeps backing the positions until step 2 withdraws.
    for (const r of sc.receipts.filter((x) => x.ours && x.size === OLD.insReceipt && x.shares > 0n)) {
      const p = sc.pools.find((x) => x.key.equals(r.pool)); if (!p) throw new Error(`receipt ${r.key.toBase58()}: unknown pool`);
      if (p.delay === 0n) { say(`  receipt ${r.key.toBase58()}: its pool has no withdraw delay (no request needed)`); continue; }
      if (r.pending >= r.shares) { say(`  receipt ${r.key.toBase58()}: all ${r.shares} shares are queued already (unlock slot ${r.unlock})`); st.queue[r.key.toBase58()] ??= { unlockSlot: r.unlock.toString() }; saveState(); continue; }
      const sig = await send(`request-withdraw.${r.key.toBase58().slice(0, 8)}`, [...(r.pending > 0n ? [legacy.insCancel(r.key)] : []), legacy.insRequest(p.key, p.market, r.key, r.shares)]);
      const d = (await acct(conn, r.key))!, pend = d.readBigUInt64LE(OLD.insRec.pending), unlock = d.readBigUInt64LE(OLD.insRec.unlock);
      st.queue[r.key.toBase58()] = { unlockSlot: unlock.toString(), sig, shares: r.shares.toString() }; saveState();
      ck.ok(pend === r.shares && unlock > 0n, `${mkOfPool(p)?.sym ?? short(p.market)}: RequestWithdraw of all ${r.shares} shares of ${r.key.toBase58()} (${sig}): pending ${pend}, unlock slot ${unlock} (delay ${p.delay} = ~${((Number(p.delay) * ms0) / 60_000).toFixed(1)} min)`);
    }
    // (b) the close-out: the canary, then the cross, one maxFillQty slice per fill, our own Pyth crank before each
    w = await world();
    for (const k of OLD_TAKERS) { const t = await topUp(w, row(w, k)); if (!t) continue;
      const sig = await send(`topup.${row(w, k).name}`, t.ixs); st.topups = [...(st.topups ?? []), j({ portfolio: k.toBase58(), usd: t.need, fromBuffer: t.fromBuffer, sig })]; saveState();
      ck.ok(true, `${t.text} (${sig})`); w = await world(); }
    for (let i = 0, fails = 0; i < 120; i++) {
      w = await world();
      const l = oldLegs(w)[0]; if (!l) break;
      try { await freshen(old, l.sym, false, 25n);
        const c = await closeIxs(l.r.key, l.market, l.takerIsLong, l.qty);
        await send(`close.${l.r.name}.${l.sym}.${l.qty}`, c.ixs, [], 900_000);
      } catch (e) {
        say(`    ${l.r.name} ${l.sym} close refused (${errName(e)})`);
        if (++fails >= 30) throw e;
        if (customCode(e) === 107) {   // the mark moved against the position since the top-up: once more, with a wider cushion
          const t = await topUp(await world(), row(await world(), l.r.key), BigInt(fails) * 200n);
          if (t) { const sig = await send(`topup.${l.r.name}.${fails}`, t.ixs); st.topups = [...(st.topups ?? []), j({ portfolio: l.r.key.toBase58(), usd: t.need, fromBuffer: t.fromBuffer, sig })]; saveState(); say(`    ${t.text} (${sig})`); }
        }
        await freshen(old, l.sym, true).catch((x) => say(`    (crank ${l.sym}: ${errName(x)})`)); await sleep(1500);
      }
    }
    // (c) gains left pending on flat slots are realised by a RefreshLeg: the takers first (a loser's payment is what
    // backs the LP's gain), then the LP — a withdrawal forfeits what is not realised
    for (const k of [...OLD_TAKERS, OLD_LP]) for (let i = 0; i < 4; i++) {
      const pend = parsePortfolio((await acct(conn, k))!).legs.filter((l) => l.side === SIDE.FLAT && l.posPnl > 0n); if (!pend.length) break;
      await send(`realize.${OURS.get(k.toBase58())}.${i}`, pend.map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: k })));
    }
    w = await world();
    const left = [...OLD_TAKERS, OLD_LP].map((k) => row(w, k)).filter((r) => openLegs(r.p).length || r.p.legs.some((l) => l.posPnl > 0n));
    ck.ok(left.length === 0, `the canary and the cross are closed, the vault's LP is flat with zero pending gain${left.length ? ` — NOT: ${left.map((r) => `${r.name} [${legsStr(w, r.p)}] posPnl ${r.p.legs.reduce((a, l) => a + l.posPnl, 0n)}`).join(", ")}` : `: ${[...OLD_TAKERS, OLD_LP].map((k) => `${row(w, k).name} $${U(row(w, k).p.capital)}`).join(", ")}`}`);
    if (left.length) throw new Error("step 1 did not leave our portfolios flat: STOP (nothing is withdrawn while a position is open)");
    st.steps.closed = { at: new Date().toISOString(), route: "amm" }; saveState();
  }
  await conserve("closing our positions");
  stopAfter(1);

  // ------------------------------------------------------------------ 2 everything of ours out of the round-8 accounts
  say("\n[2 ONE WithdrawVault, the cross / canary collateral, both buffers, then (after the queue) the insurance receipts; CloseReceipt of every 104 B receipt of ours]");
  if (st.steps.withdrawn) say("  already done (state file)");
  else {
    ({ w, s: sc } = await gate("step 2"));
    // (a) the vault: all our shares in ONE WithdrawVault, right after the LP went flat (the 88 B receipt closes itself)
    for (const r of sc.pvReceipts.filter((x) => x.ours && x.size === OLD.pvReceipt)) {
      const v = sc.vaults.find((x) => x.key.equals(r.vault))!, lp = row(w, v.portfolio);
      if (openLegs(lp.p).length) throw new Error(`the LP ${v.portfolio.toBase58()} of vault ${v.key.toBase58()} is not flat: STOP`);
      if (!(await waitSlot(r.lastDeposit + v.lockup, QUEUE_WAIT_S, `vault receipt ${short(r.key)} lockup`))) { say(`\nR9-MIGRATE ${MODE.toUpperCase()}: WAITING in step 2 — the vault receipt is locked until slot ${r.lastDeposit + v.lockup}: run this script again after it (state ${STATE_PATH})`); process.exit(75); }
      const ts0 = (await acct(conn, v.key))!.readBigUInt64LE(OLD.pv.totalShares), lpNow = parsePortfolio((await acct(conn, v.portfolio))!), before = await tokenBal(fTok), want = pvWithdrawPayout(r.shares, ts0, lpNow);   // read now: an earlier receipt of ours may just have left
      const sig = await send(`vault.withdraw-all.${r.key.toBase58().slice(0, 8)}`, [legacy.pvWithdraw(v.key, r.key, v.portfolio, r.shares)], [], 900_000);
      const got = (await tokenBal(fTok)) - before, after = await acct(conn, r.key), vd = (await acct(conn, v.key))!, lpAfter = parsePortfolio((await acct(conn, v.portfolio))!);
      ck.ok(got === want && (!after || after.readUInt32LE(0) !== OLD.magic.PVLR) && vd.readBigUInt64LE(OLD.pv.totalShares) === ts0 - r.shares, `vault ${v.key.toBase58()}: ONE WithdrawVault of ALL ${r.shares} shares paid $${U(got)} == floor(shares x NAV / totalShares) $${U(want)} (${sig}); the 88 B receipt ${r.key.toBase58()} is closed (rent back); the vault keeps $${U(lpAfter.capital + lpAfter.totalLockedMm)} for its ${vd.readBigUInt64LE(OLD.pv.totalShares)} remaining shares (1,000 of them dead)`);
    }
    // (b) the takers' collateral
    w = await world();
    for (const k of OLD_TAKERS) {
      const r = row(w, k);
      if (openLegs(r.p).length) throw new Error(`${r.name} ${k.toBase58()} holds [${legsStr(w, r.p)}]: STOP`);
      if (r.p.capital === 0n) continue;
      await send(`withdraw.${r.name}`, [withdrawCollateral(P, VA, { portfolio: r.key, owner: O, destToken: fTok, amount: r.p.capital })]); say(`  ${r.name} ${short(k)}: $${U(r.p.capital)} out`);
    }
    // (c) the buffers (core op 25, bufferAuth = the funder, no delay)
    for (const s of OLD_SYMS) {
      const m = parseMarket((await acct(conn, oldKey(s)))!); if ((m.buffer ?? 0n) === 0n) { say(`  old ${s}: buffer already $0`); continue; }
      const before = await tokenBal(fTok);
      await send(`${s}.withdraw-buffer`, [withdrawBuffer(P, VA, { market: oldKey(s), bufferAuth: O, destToken: fTok, amount: m.buffer! })]);
      ck.ok((await tokenBal(fTok)) - before === m.buffer, `old ${s}: op 25 WithdrawBuffer $${U(m.buffer!)} -> the wallet; the market's buffer is $${U(parseMarket((await acct(conn, oldKey(s)))!).buffer ?? 0n)}`);
    }
    await conserve("the vault, collateral and buffer withdrawals");
    // (d) the insurance receipts, after the queue
    if ((await codeState("insurance_module")) !== "old") throw new Error("insurance_module is not on the round-8 code: the 104 B receipts cannot be withdrawn — STOP");
    sc = await scan(w);
    const mine = () => sc.receipts.filter((x) => x.ours && x.size === OLD.insReceipt);
    const notQueued = mine().filter((r) => r.shares > 0n && r.pending < r.shares && (sc.pools.find((p) => p.key.equals(r.pool))?.delay ?? 0n) > 0n);
    if (notQueued.length) throw new Error(`receipt(s) ${notQueued.map((r) => r.key.toBase58()).join(", ")} hold shares that are not queued: run step 1 again (delete steps.closed from the state file) — STOP`);
    const unlock = mine().filter((r) => r.shares > 0n).reduce((a, r) => (r.unlock > a ? r.unlock : a), 0n);
    if (!(await waitSlot(unlock, QUEUE_WAIT_S, "the round-8 insurance queue"))) { say(`\nR9-MIGRATE ${MODE.toUpperCase()}: WAITING in step 2 — the insurance requests mature at slot ${unlock} (now ${await conn.getSlot("confirmed")}). Everything else of step 2 is done; the receipts stay exposed until then. Run this script again after that slot (state ${STATE_PATH}); exit 75`); process.exit(75); }
    for (const r of mine().filter((x) => x.shares > 0n)) {
      const p = sc.pools.find((x) => x.key.equals(r.pool))!, sym = mkOfPool(p)?.sym ?? short(p.market), m0 = parseMarket((await acct(conn, p.market))!), ts = (await acct(conn, p.key))!.readBigUInt64LE(OLD.insPool.totalShares), want = insWithdrawPayout(r.shares, m0.insurance, ts), before = await tokenBal(fTok);
      const sig = await send(`withdraw-insurance.${r.key.toBase58().slice(0, 8)}`, [legacy.insWithdraw(p.key, p.market, r.key, r.shares)]);
      const got = (await tokenBal(fTok)) - before, m = parseMarket((await acct(conn, p.market))!);
      ck.ok(got > 0n && got === want, `${sym}: receipt ${r.key.toBase58()}: ${r.shares} shares -> $${U(got)} == floor(shares x I / totalShares) $${U(want)} at send time (${sig})${m0.insFronted > 0n ? `; NOTE $${U(m0.insFronted)} of the insurance was fronted and is not paid to a leaving receipt` : ""}; the market keeps insurance $${U(m.insurance)}`);
    }
    sc = await scan(w);
    if (mine().some((r) => r.shares > 0n)) throw new Error("a receipt of ours still holds shares: STOP");
    const sol0 = await conn.getBalance(O), n = mine().length;
    for (let i = 0; i < n; i += 8) await send(`close-receipts.${i}`, mine().slice(i, i + 8).map((r) => legacy.insClose(r.key)));
    sc = await scan(w);
    ck.ok(mine().length === 0, `CloseReceipt x ${n}: every ${OLD.insReceipt} B receipt of the funder is closed (${sol((await conn.getBalance(O)) - sol0)} SOL net of fees back)`);
    w = await world();
    const stillOurs = blockers(sc, w).filter((b) => !b.third);
    ck.ok(stillOurs.length === 0, `nothing of ours is left on a round-8 layout${stillOurs.length ? ` — NOT: ${stillOurs.map((b) => b.text).join("; ")}` : ""}; the wallet holds $${U(await tokenBal(fTok))} (was $${U(funder0)})`);
    if (ck.fails.length) throw new Error("step 2 is not complete: STOP");
    st.steps.withdrawn = { at: new Date().toISOString(), funderUsdc: (await tokenBal(fTok)).toString() }; saveState();
  }
  await conserve("the withdrawals");
  stopAfter(2);

  // ------------------------------------------------------------------ 3 the in-place upgrades
  say(`\n[3 upgrade in place ${OLD.rev} -> ${LEAN_REV}: ${UPGRADES.join(", ")}]`);
  const upgradeGate = async (when: string) => {
    const g = await gate(when), bad = g.all.map((b) => b.text);
    for (const s of OLD_SYMS) { const m = g.w.markets.get(old.markets[s].market)!.m; if (m.oiLong !== 0n || m.oiShort !== 0n) bad.push(`old ${s} still has open interest ${m.oiLong}/${m.oiShort}`); }
    const oldV = g.s.vaults.filter((v) => v.size === OLD.pvVault), oldC = g.s.ctxs.filter((c) => c.size === OLD.ctx);
    ck.ok(bad.length === 0, `gate right before ${when}: no ${OLD.insReceipt} B insurance receipt (${g.s.receipts.filter((r) => r.size === OLD.insReceipt).length}), no ${OLD.pvReceipt} B vault receipt (${g.s.pvReceipts.filter((r) => r.size === OLD.pvReceipt).length}), the ${g.s.pools.filter((p) => p.size === OLD.insPool160).length} ${OLD.insPool160} B pool(s) hold only dead shares [${g.s.pools.filter((p) => p.size === OLD.insPool160).map((p) => p.totalShares).join(", ")}]${INS_POOL_SIZE > OLD.insPool160 ? ` (frozen by the insurance_module upgrade: $${U(g.s.pools.filter((p) => p.size === OLD.insPool160).reduce((a, p) => { const v = g.w.markets.get(p.market.toBase58()); return a + (v ? v.m.insurance : 0n); }, 0n))} of dead-share insurance becomes unreachable for good)` : ""}, the ${oldV.length} ${OLD.pvVault} B vault(s) hold only dead shares [${oldV.map((v) => v.totalShares).join(", ")}], the LPs of the ${oldC.length} ${OLD.ctx} B ctx(s) are flat, the old markets have no open interest, nothing of a third party${bad.length ? ` — STOP: ${bad.join("; ")}` : ""}`);
    if (bad.length) throw new Error(`gate before ${when} failed — STOP before the upgrade: ${bad.join("; ")}`);
  };
  for (const p of UPGRADES) {
    const id = PROG_ID[p], want = LEAN_CODE[p], cs = await codeState(p);
    if (cs === "new") say(`  ${p}: already the ${LEAN_REV} ELF (on-chain code hash)`);
    else {
      if (cs !== "old") throw new Error(`the deployed ${p} is neither the round-8 ELF nor the pinned one: STOP`);
      await upgradeGate(`${p}: writing the buffer`);
      const h0 = (await programCodeHash(conn, id, want.len))!, add = extendBy(h0.codeLen, p);
      if (add) {
        await assertCluster(conn, CLUSTER);
        say(`  ${p}: ExtendProgram by ${add} B (code space ${h0.codeLen} B < ${want.len} B) …`);
        const r = spawnSync(SOLANA_CLI, ["program", "extend", id.toBase58(), String(add), "-u", rpcUrl, "-k", FUNDER_KEY], { encoding: "utf8", maxBuffer: 1 << 24 });
        for (const l of `${r.stdout ?? ""}\n${r.stderr ?? ""}`.split("\n").filter((x) => /^(Extended|Error|error)/.test(x))) say(`    ${l}`);
        let h1 = h0; for (let i = 0; i < 20 && (h1 = (await programCodeHash(conn, id, CUR.get(p)!.len))!).codeLen < want.len; i++) await sleep(1500);
        ck.ok(h1.codeLen >= want.len && h1.sha256 === CUR.get(p)!.sha256 && h1.restZero, `${p}: code space ${h0.codeLen} -> ${h1.codeLen} B (>= ${want.len}); the code is still the ${CUR.get(p)!.rev} ELF`);
        if (h1.codeLen < want.len) throw new Error(`${p}: ExtendProgram did not take effect: STOP (run again)`);
        st.steps.upgraded[p] = { ...(st.steps.upgraded[p] ?? {}), extendedBy: add }; saveState();
      }
      const buf = keypairFile(bufferKeyFile(p), true).kp, bufRent0 = await conn.getMinimumBalanceForRentExemption(37 + want.len);
      let bs = await bufferState(p, buf.publicKey);
      if (!bs.ok) {
        await assertCluster(conn, CLUSTER);
        say(`  ${p}: writing ${path.basename(elfOf(p))} (${want.len} B) to the buffer ${buf.publicKey.toBase58()} (rent ${sol(bufRent0)} SOL, refunded by the upgrade) …`);
        const r = spawnSync(SOLANA_CLI, ["program", "write-buffer", elfOf(p), "--buffer", bufferKeyFile(p), "--buffer-authority", FUNDER_KEY, "-u", rpcUrl, "-k", FUNDER_KEY], { encoding: "utf8", maxBuffer: 1 << 24 });
        for (const l of `${r.stdout ?? ""}\n${r.stderr ?? ""}`.split("\n").filter((x) => /^(Buffer|Error|error)/.test(x))) say(`    ${l}`);
        for (let i = 0; i < 20 && !(bs = await bufferState(p, buf.publicKey)).ok; i++) await sleep(1500);
        if (!bs.ok) throw new Error(`${p}: the buffer is not ready (${bs.why}): run again (write-buffer resumes)`);
      }
      ck.ok(bs.ok, `${p}: buffer ${buf.publicKey.toBase58()} == the complete pinned ELF (sha256 ${want.sha256.slice(0, 16)}… == the local file == abi.ts LEAN_CODE), buffer authority = the funder`);
      // the buffer took many transactions: look again, then ONE transaction swaps the code
      await upgradeGate(`${p}: the Upgrade transaction`);
      const up = new TransactionInstruction({ programId: LOADER, data: Buffer.from([3, 0, 0, 0]), keys: [
        { pubkey: programDataOf(p), isSigner: false, isWritable: true }, { pubkey: id, isSigner: false, isWritable: true }, { pubkey: buf.publicKey, isSigner: false, isWritable: true }, { pubkey: O, isSigner: false, isWritable: true },
        { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false }, { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false }, { pubkey: O, isSigner: true, isWritable: false }] });
      const sig = await send(`upgrade.${p}`, [up], [], 200_000);
      for (let i = 0; i < 20 && (await codeState(p)) !== "new"; i++) await sleep(1500);
      st.steps.upgraded[p] = { ...(st.steps.upgraded[p] ?? {}), at: new Date().toISOString(), sig, from: CUR.get(p)!.sha256, fromRev: CUR.get(p)!.rev, to: want.sha256, buffer: buf.publicKey.toBase58() }; saveState();
    }
    const h = (await programCodeHash(conn, id, want.len))!, bufKf = bufferKeyFile(p), leftover = fs.existsSync(bufKf) ? await conn.getAccountInfo(loadKp(bufKf).publicKey, "confirmed") : null;
    ck.ok(h.sha256 === want.sha256 && h.restZero && h.authority === O.toBase58() && !leftover, `${p} ${id.toBase58()}: on-chain code sha256 ${h.sha256} == abi.ts LEAN_CODE (${want.len} B in ${h.codeLen} B of code space, the rest zero), upgrade authority = the funder, no leftover buffer${st.steps.upgraded[p]?.sig ? ` (${st.steps.upgraded[p].sig})` : ""}`);
    if (ck.fails.length) throw new Error(`the upgrade of ${p} is not verified: STOP`);
  }
  say(`  ROLLBACK is possible ONLY until step 4 deposits on new-layout accounts (the ${OLD.rev} ELFs onto the same ids; afterwards a rollback would freeze every ${MODULE_INS_RECEIPT_SIZE} B insurance receipt, the ${PV_VAULT_SIZE} B vault and the ${ORACLE_AMM_CTX_SIZE} B ctx): step 4 is a ONE-WAY DOOR`);
  await conserve("the upgrades");
  stopAfter(3);

  // ------------------------------------------------------------------ 4 the new markets
  say(`\n[4 new markets: TARGET, the deploy runbook (${LEAN_REV}) on the same program ids / Dex, the new canary]`);
  let TARGET: bigint;
  if (st.steps.target) { TARGET = BigInt(st.steps.target.target); say(`  TARGET $${U(TARGET)} — FIXED in the state file at ${st.steps.target.at} from $${U(BigInt(st.steps.target.recovered))} recovered (never recomputed: the wallet now holds $${U(await tokenBal(fTok))})`); }
  else {
    const now = await tokenBal(fTok), recovered = now - funder0;
    TARGET = process.env.TARGET_USD ? parseUsd(process.env.TARGET_USD) : targetOf(recovered);
    ck.ok(TARGET > 0n && 10n * TARGET + RESERVE <= now, `recovered: funder USDC $${U(now)} - $${U(funder0)} before step 1 = $${U(recovered)}; smoke reserve $${U(SMOKE_USD)} + canary $${U(CANARY_USD)} -> TARGET $${U(TARGET)} x 10 = $${U(10n * TARGET)}${process.env.TARGET_USD ? " (TARGET_USD override)" : `; $${U(recovered - RESERVE - 10n * TARGET)} + the reserve stay in the wallet`}`);
    if (ck.fails.length) throw new Error("no TARGET: stopping");
    st.steps.target = { target: TARGET.toString(), recovered: recovered.toString(), funderUsdc0: funder0.toString(), smokeReserve: SMOKE_USD.toString(), canary: CANARY_USD.toString(), at: new Date().toISOString() }; saveState();
  }
  if (!fs.existsSync(NEW_MANI_PATH)) {
    const seed: any = { signatures: {}, usdc: old.usdc, dex: old.dex, cluster: old.cluster, prizes: {}, liquidator: old.liquidator,
      migratedFrom: { manifest: path.basename(MANI_PATH), round: old.round, commit: old.commit, at: new Date().toISOString(), how: `round-8 cross position and canary closed against the vault's ctx, our vault shares withdrawn in one WithdrawVault, insurance receipts withdrawn through the queue and closed, buffers / portfolios withdrawn; ${UPGRADES.join(", ")} upgraded IN PLACE ${OLD.rev} -> ${LEAN_REV} (${UPGRADES.map((p) => st.steps.upgraded[p]?.sig ?? "earlier").join(", ")}); same program ids, same Dex, same takeover portfolio; NEW markets, NEW insurance and buffer pools, NEW vault, NEW OracleAmm ctx, NEW cross and canary portfolios` } };
    fs.mkdirSync(path.dirname(NEW_MANI_PATH), { recursive: true }); writeManifest(NEW_MANI_PATH, seed);
    st.steps.seed = { at: new Date().toISOString() }; saveState();
  }
  const child = (label: string, script: string, env: NodeJS.ProcessEnv) => {
    const r = spawnSync("npx", ["tsx", `${REPO}/scripts/${script}`, DEVNET ? "--devnet" : "--live"], { encoding: "utf8", env, maxBuffer: 1 << 26, cwd: REPO });
    for (const l of `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n")) if (l.trim() && !/npm warn/.test(l)) say(`  | ${l}`);
    ck.ok(r.status === 0, `${label} exited ${r.status}`);
    if (r.status !== 0) throw new Error(`step 4 failed in ${script}: run again to resume (it skips what its manifest / state records; TARGET stays $${U(TARGET)})`);
  };
  if (!st.steps.newMarkets) {
    for (const p of UPGRADES) if ((await codeState(p)) !== "new") throw new Error(`${p} is not upgraded: STOP before the new markets`);
    await assertCluster(conn, CLUSTER);
    child(`deploy runbook (${LEAN_REV}) on the existing deployment`, "lean-v2-deploy.ts", deployEnv(TARGET, { V2_MANIFEST: NEW_MANI_PATH, V2_REF_MANIFEST: MANI_PATH }));
    st.steps.newMarkets = { at: new Date().toISOString() }; saveState();
  }
  let nm = adoptNew()!;
  for (const s of NEW_SYMS) { const mk = new PublicKey(nm.markets[s].market), m = parseMarket((await acct(conn, mk))!), bp = deriveInsPool(INSM, mk, 0n, BUF_DELAY, 1)[0]; if (!m.bufferAuth?.equals(bp)) throw new Error(`new market ${s} was created with bufferAuth ${m.bufferAuth?.toBase58() ?? "zero"}, not its buffer-pool PDA ${bp.toBase58()}: STOP`); }
  await conserve("the new markets");
  if (!st.steps.canary) {
    if (CANARY_USD > 0n) { await assertCluster(conn, CLUSTER); child(`the new liquidation canary ($${U(CANARY_USD)})`, "lean-canary.ts", { ...process.env, CANARY_MANIFEST: NEW_MANI_PATH, CANARY_KEY_DIR: KEY_DIR, CANARY_USD: U(CANARY_USD), CANARY_KEEP_USD: "0", SOLANA_RPC_URL: rpcUrl }); }
    st.steps.canary = { at: new Date().toISOString(), usd: CANARY_USD.toString() }; saveState();
    nm = adoptNew()!;
    await conserve("the new canary");
  }
  stopAfter(4);

  // ------------------------------------------------------------------ 5 manifest + verification
  say("\n[5 new manifest (round 9); verification; the standing rule]");
  ({ w, s: sc } = await gate("step 5", false));
  // FIRST run of this step: the state is exactly as funded and is checked exactly. A RESUMED run (the manifest step is
  // recorded) meets a live round — fronted insurance, a buffer that paid a bankruptcy, other LPs in the vault and the
  // pools, a liquidated canary, a cross that moved — and checks only what cannot change.
  const asFunded = !st.steps.manifest;
  const CROSS = new PublicKey(nm.prizes.userCross), LP = new PublicKey(nm.prizes.ammLp), CTX = new PublicKey(nm.ammVault.ctx);
  const RULE = "admin free but reversible, and max risk positions: no admin key over market rules or users' funds (oracleAuth / insuranceAuth / bufferAuth / rewardRecipient are program-derived addresses, the OracleAmm ctx is ownerless, its LP is an adminless PercolatorVault; insurance LP, buffer LP and vault LP are permissionless). CHANGED in round 9: Market.bufferAuth is no longer the funder wallet but the insurance module's BUFFER-pool PDA — our buffer is LP shares on our own receipt and leaves through the pool's withdraw queue like everybody's. Our recovery levers, disclosed and kept: (1) the program upgrade authority (six programs), (2) our own receipts (insurance pools, buffer pools, the LP vault), each behind its withdraw delay";
  nm.round = 9;
  nm.retiredMarkets ??= Object.fromEntries(OLD_SYMS.map((s) => { const m = w.markets.get(old.markets[s].market)!.m; return [s, { ...old.markets[s], status: m.statusName, retiredAt: new Date().toISOString(), insuranceLeft: m.insurance.toString(), bufferLeft: (m.buffer ?? 0n).toString(), oi: `${m.oiLong}/${m.oiShort}`,
    note: `round-8 market: our cross position and canary closed, our vault shares, insurance receipt (through its queue) and buffer (op 25) withdrawn by the round-9 migration. Its 160 B insurance pool is refused by the upgraded module (no Deposit / Withdraw / RequestWithdraw: the $0.001 of its 1,000 dead shares is unreachable for good); its ctx (1,712 B) and vault (264 B) are refused by the upgraded programs (the vault keeps its dead shares). Left ACTIVE; without an oracle update for 9,000 slots anybody may StartWindDown it (nothing of ours is in it).` }]; }));
  nm.previous ??= { manifest: path.basename(MANI_PATH), round: old.round, ammCtx: old.ammVault?.ctx ?? null, ammLp: old.prizes?.ammLp ?? null, vault: old.ammVault?.vault?.state ?? null, target: old.topup?.perTarget ?? null };
  nm.prizes.retired ??= { userCrossRound8: OLD_CROSS.toBase58(), ammLpRound8: OLD_LP.toBase58(), ...(OLD_CANARY ? { canaryRound8: OLD_CANARY.toBase58() } : {}) };
  nm.prizes.retiredNote ??= "round-8 portfolios, emptied by the round-9 migration (accounts still exist; the LP belongs to the old vault's PDA and holds its dead shares' dust): not prizes any more";
  nm.buffer = { authMode: "module", delaySlots: BUF_DELAY.toString(), note: `Market.bufferAuth of the round-9 markets is the insurance module's BUFFER pool PDA (kind 1, seed "buf_pool"), not a wallet: the buffer is LP shares. Ours are on the receipts markets.<sym>.bufReceipt and leave only through RequestWithdraw + ${BUF_DELAY} slots + Withdraw (paid at most the shares' value when queued). The funder's core op 25 is refused (102). The buffer still pays bad debt while it is there; anybody may deposit next to us.` };
  nm.topup = { perTarget: U(TARGET), targets: 10, totalUsd: U(10n * TARGET), layout: `cross portfolio $${U(BigInt(nm.prizes.cross?.collateral ?? 0))} + vault LP = 6 targets; insurance receipts x 2; buffer receipts x 2` };
  nm.standingRule = RULE;
  nm.standingRuleNote = "Round 9 changes the rule's second lever: bufferAuth = the module's buffer-pool PDA (our buffer = shares on our receipt, out through the queue), no longer the funder wallet. The recovery levers are the upgrade authority and our receipts.";
  writeManifest(NEW_MANI_PATH, nm);
  for (const p of LEAN_PROGRAMS) { const h = (await programCodeHash(conn, new PublicKey(nm.programs[p].id), LEAN_CODE[p].len))!; ck.ok(h.sha256 === LEAN_CODE[p].sha256 && h.restZero && h.authority === O.toBase58() && nm.programs[p].id === old.programs[p].id, `${p} ${nm.programs[p].id}: the same program id as round 8, code == the pinned ${LEAN_REV} ELF${UPGRADES.includes(p) ? " (upgraded in place)" : ""}, upgrade authority = the funder (kept, disclosed)`); }
  for (const s of NEW_SYMS) {
    const e = nm.markets[s], mk = new PublicKey(e.market), m = parseMarket((await acct(conn, mk))!), a = parseAdapterConfig((await acct(conn, new PublicKey(e.adapterCfg)))!);
    ck.ok(m.status === STATUS.ACTIVE && Number(m.maxFund8hBps) === Number(FUND_CAP) && a.fundingBpsPerStep === BigInt(FUND_STEP) && m.maxFrontBps === 5000n && m.maxMoveBps === 5n && m.imBps === BigInt(IM_BPS) && m.mmBps === BigInt(MM_BPS) && m.liqFeeBps === 50n && (!asFunded || m.oiLong > 0n) && m.oiLong === m.oiShort,
      `new ${s} ${e.market} (id ${m.marketId}): ACTIVE, IM ${m.imBps} / MM ${m.mmBps} (max ${Number(10_000n * 100n / m.imBps) / 100}x), liqFee ${m.liqFeeBps}, maxMove ${m.maxMoveBps}, funding cap ${m.maxFund8hBps} bps / 8 h + adapter fundingBpsPerStep ${a.fundingBpsPerStep}, maxFrontBps ${m.maxFrontBps}, oi ${m.oiLong}/${m.oiShort}, mark $${U(m.markPrice)}`);
    const pools = POOL_KINDS.map((k) => ({ k, addr: deriveInsPool(INSM, mk, 0n, k === 1 ? BUF_DELAY : INS_DELAY, k)[0], ...poolOf(nm, s, k) }));
    ck.ok(m.oracleAuth.equals(deriveOracleAuth(ADP, new PublicKey(e.adapterCfg))[0]) && m.insuranceAuth?.equals(pools[0].addr) === true && m.bufferAuth?.equals(pools[1].addr) === true && m.rewardRecipient.equals(deriveRewAuth(RM, new PublicKey(e.rewardCfg))[0]) && e.rewardCfgInitialized === true && pools.every((x) => x.pool.equals(x.addr)),
      `new ${s} standing rule: oracleAuth = its Pyth adapter PDA, insuranceAuth = its module insurance-pool PDA ${short(pools[0].addr)}, bufferAuth = its module BUFFER-pool PDA ${short(pools[1].addr)} (NOT the funder any more), rewardRecipient = its reward-module PDA (reward cfg initialized: auctions on) — no key of anybody`);
    for (const x of pools) {
      const pa = await conn.getAccountInfo(x.pool, "confirmed"), pl = pa ? parseInsPool(Buffer.from(pa.data)) : null, rb = await acct(conn, x.ours), rc = rb && rb.length === MODULE_INS_RECEIPT_SIZE ? parseModuleInsReceipt(rb) : null, cash = x.k === 1 ? m.buffer ?? 0n : m.insurance, nav = x.k === 1 ? cash : cash + m.insFronted;
      ck.ok(!!pa && !!pl && !!rc && pa.owner.equals(INSM) && pa.data.length === INS_POOL_SIZE && pl.poolKind === x.k && pl.cooldownSlots === 0n && pl.withdrawDelaySlots === (x.k === 1 ? BUF_DELAY : INS_DELAY) && rc.owner.equals(O) && rc.pool.equals(x.pool) && (!asFunded || (nav >= TARGET && m.cumBadDebtPaid === 0n && rc.shares === TARGET - DEAD_INS_SHARES && rc.pendingWithdrawShares === 0n)),
        `new ${s} ${kindName(x.k)}: $${U(cash)}${x.k === 0 ? ` + fronted $${U(m.insFronted)}` : ""} in the ${INS_POOL_SIZE} B kind-${x.k} pool ${x.pool.toBase58()} (cooldown 0, withdraw delay ${pl?.withdrawDelaySlots} slots); our ${MODULE_INS_RECEIPT_SIZE} B receipt ${x.ours.toBase58()} holds ${rc?.shares} shares${asFunded ? ` == TARGET - ${DEAD_INS_SHARES} dead` : ""}, ${rc?.pendingWithdrawShares === 0n ? "NOTHING queued" : `${rc?.pendingWithdrawShares} queued`}; anybody may deposit next to it`);
    }
    const b25 = await simulate(conn, O, [withdrawBuffer(P, VA, { market: mk, bufferAuth: O, destToken: fTok, amount: 1_000_000n })]), i9 = await simulate(conn, O, [withdrawInsurance(P, VA, { market: mk, insuranceAuth: O, destToken: fTok, amount: 1_000_000n })]);
    ck.ok(b25.code === 102 && i9.code === 102, `new ${s}: the funder's core op 25 WithdrawBuffer simulates ${b25.name}, core op 9 WithdrawInsurance ${i9.name}: no wallet has a direct lever on either`);
  }
  { const nctxB = (await acct(conn, CTX))!, nctx = parseOracleAmmCtx(nctxB), c = row(w, CROSS), l = row(w, LP), olp = row(w, OLD_LP);
    const m0 = w.markets.get(nm.markets.BTC.market)!.m, legs = NEW_SYMS.map((s, i) => { const mk = new PublicKey(nm.markets[s].market), q = legQty(c.p, mk, i === 0 ? SIDE.LONG : SIDE.SHORT), lq = legQty(l.p, mk, i === 0 ? SIDE.SHORT : SIDE.LONG); return { s, q, lq, n: notionalAtMark(q, w.markets.get(mk.toBase58())!.m.markPrice) }; });
    const N = legs.reduce((a, x) => a + x.n, 0n), eq = equityOf(c), lpEqN = equityOf(l), lev = eq > 0n ? (N * 10_000n) / eq : 0n, lpLev = lpEqN > 0n ? (N * 10_000n) / lpEqN : 0n;
    ck.ok(nctxB.length === ORACLE_AMM_CTX_SIZE && nctx.lpPfl?.equals(LP) === true && l.p.matcherCtx.equals(CTX) && nctx.slots.length === 2 && !CTX.equals(OLD_CTX) && !LP.equals(OLD_LP) && c.p.owner.equals(O) && nctx.cooldownSlots === AMM_COOLDOWN, `new OracleAmm ctx ${CTX.toBase58()} (${nctxB.length} B): ownerless, pinned to the NEW LP portfolio ${LP.toBase58()} (bound to it), market ids ${nctx.allowedMarkets.join(", ")}, maxUtil ${nctx.maxUtilBps} bps, caps ${nctx.slots.map((x) => `${x.maxInvQty}/${x.maxFillQty}`).join(", ")}, exit cooldown ${nctx.cooldownSlots} slots (inert: only the LP portfolio's owner could start it and that is the vault's PDA)`);
    ck.ok((!asFunded || legs.every((x) => x.q > 0n && x.lq >= x.q)) && c.p.matcherCtx.equals(PublicKey.default), `CROSS portfolio ${CROSS.toBase58()}: [${legsStr(w, c.p)}] in ONE portfolio, equity $${U(eq)}, notional $${U(N)} = ${fmtX(lev)}; the LP ${short(LP)} holds [${legsStr(w, l.p)}], equity $${U(lpEqN)} = ${fmtX(lpLev)}`);
    { const vi = nm.ammVault.vault, PVP = new PublicKey(vi.program), vState = new PublicKey(vi.state), vB = (await acct(conn, vState))!, v = parsePvVault(vB), rcA = await conn.getAccountInfo(new PublicKey(vi.receipt), "confirmed");
      if (!rcA || Buffer.from(rcA.data).readUInt32LE(0) !== OLD.magic.PVLR) ck.ok(!asFunded, `the LP vault ${vi.state}: our receipt ${vi.receipt} is closed (all our shares were withdrawn since); totalShares ${v.totalShares}`);
      else { const rc = parsePvReceipt(Buffer.from(rcA.data));
      const mb = vaultMaxBurn(v, { capital: l.p.capital, totalLockedMm: l.p.totalLockedMm, totalIm: l.p.totalIm }, rc);
      ck.ok(PVP.equals(PV) && vB.length === PV_VAULT_SIZE && rcA.data.length === PV_RECEIPT_SIZE && l.p.owner.equals(deriveVaultAuthority(PVP, vState)[0]) && v.vaultPortfolio.equals(LP) && v.lockupSlots === VAULT_LOCKUP && v.withdrawDelaySlots === VAULT_DELAY && v.depositCap === 0n && rcA.owner.equals(PVP) && rc.owner.equals(O) && rc.vault.equals(vState) && (asFunded ? rc.shares + DEAD_PV_SHARES === v.totalShares && rc.pendingWithdrawShares === 0n : rc.shares + DEAD_PV_SHARES <= v.totalShares) && !!vi.probe && !vState.equals(OLD_VAULT),
        `the LP is a NEW PercolatorVault ${vi.state} (${vB.length} B): no admin, no pause; its PDA ${vi.authority} owns the LP portfolio; lockup ${v.lockupSlots} slots after a receipt's last deposit, withdraw delay ${v.withdrawDelaySlots} slots after RequestWithdrawVault, no deposit cap; our ${rcA.data.length} B receipt ${vi.receipt} (owner = the funder) holds ${rc.shares} of ${v.totalShares} shares (${DEAD_PV_SHARES} dead), ${rc.pendingWithdrawShares === 0n ? "NOTHING queued" : `${rc.pendingWithdrawShares} queued`}; funded after the probe fill ${vi.probe?.sig}; anybody may deposit next to it. With the inventory open at most $${U(mb.freeExcess)} of the $${U(l.p.capital + l.p.totalLockedMm)} NAV could leave (free excess over the initial margin), and only through the queue; request AFTER the inventory is closed (the request snapshots the payout cap)`); } }
    // the leverage of the position as it was OPENED (recorded once; later runs see a mark that has moved)
    const liq = adverseMoves({ equity: eq, longNotional: legs[0].n, shortNotional: legs[1].n }, m0.mmBps), bk = adverseMoves({ equity: eq, longNotional: legs[0].n, shortNotional: legs[1].n }, 0n);
    const lpLiq = adverseMoves({ equity: lpEqN, longNotional: legs[1].n, shortNotional: legs[0].n }, m0.mmBps), lpBk = adverseMoves({ equity: lpEqN, longNotional: legs[1].n, shortNotional: legs[0].n }, 0n);
    if (!nm.prizes.cross.opened) { nm.prizes.cross = { ...nm.prizes.cross, ...j({ imBps: m0.imBps, mmBps: m0.mmBps, opened: { equity: eq, notional: N, leverageBps: lev, lpEquity: lpEqN, lpLeverageBps: lpLev, liquidatable: liq, bankrupt: bk, lpLiquidatable: lpLiq, lpBankrupt: lpBk, at: new Date().toISOString() } }) }; writeManifest(NEW_MANI_PATH, nm); }
    const openedLev = BigInt(nm.prizes.cross.opened.leverageBps);
    ck.ok(openedLev >= MIN_CROSS_LEV_BPS, `standing rule, max risk: the cross position was opened at ${fmtX(openedLev)} >= ${fmtX(MIN_CROSS_LEV_BPS)} (IM limit ${fmtX((10_000n * 10_000n) / m0.imBps)})`);
    say(`  cross: LIQUIDATABLE after ${fmtMove("BTC", "-", liq.longOnlyBps)} alone | ${fmtMove("ETH", "+", liq.shortOnlyBps)} alone | both at once ${fmtPct(liq.bothBps)} each; BANKRUPT after ${fmtMove("BTC", "-", bk.longOnlyBps)} | ${fmtMove("ETH", "+", bk.shortOnlyBps)} | both ${fmtPct(bk.bothBps)}`);
    say(`  LP:    LIQUIDATABLE after ${fmtMove("ETH", "-", lpLiq.longOnlyBps)} alone | ${fmtMove("BTC", "+", lpLiq.shortOnlyBps)} alone | both at once ${fmtPct(lpLiq.bothBps)} each; BANKRUPT after ${fmtMove("ETH", "-", lpBk.longOnlyBps)} | ${fmtMove("BTC", "+", lpBk.shortOnlyBps)} | both ${fmtPct(lpBk.bothBps)}`);
    if (CANARY_USD > 0n) { const cn = nm.canary?.portfolio ? w.pfls.find((x) => x.key.toBase58() === nm.canary.portfolio) : undefined;
      ck.ok(!!cn && cn.p.owner.equals(O) && !!nm.canary.opened && BigInt(nm.canary.opened.leverageBps) >= MIN_CANARY_LEV_BPS && !Object.values<any>(nm.prizes).includes(nm.canary.portfolio), `new liquidation canary ${nm.canary?.portfolio}: opened at ${nm.canary?.opened ? fmtX(BigInt(nm.canary.opened.leverageBps)) : "?"} with $${U(CANARY_USD)}, now [${cn ? legsStr(w, cn.p) : "?"}]; not a prize (the liquidator treats it as anybody's)`); }
    const octx = sc.ctxs.find((x) => x.key.equals(OLD_CTX)), ovault = sc.vaults.find((x) => x.key.equals(OLD_VAULT));
    ck.ok(!!octx && octx.size === OLD.ctx && octx.lp?.equals(OLD_LP) === true && !openLegs(olp.p).length && !!ovault && ovault.totalShares === DEAD_PV_SHARES, `round-8 leftovers: ctx ${OLD_CTX.toBase58()} (${octx?.size} B, refused by the upgraded matcher: no fill can ever happen against it) pinned to the old LP ${OLD_LP.toBase58()} [flat], which holds $${U(olp.p.capital + olp.p.totalLockedMm)} for the ${ovault?.totalShares} dead shares of the old vault ${OLD_VAULT.toBase58()}`);
    for (const s of OLD_SYMS) { const m = w.markets.get(old.markets[s].market)!.m; ck.ok((m.buffer ?? 0n) === 0n && m.oiLong === 0n && m.oiShort === 0n, `old ${s} ${old.markets[s].market}: ${m.statusName}, buffer $${U(m.buffer ?? 0n)}, insurance $${U(m.insurance)} (dead shares), oi ${m.oiLong}/${m.oiShort}`); }
    const left = blockers(sc, w).filter((b) => /104 B|88 B|264 B|1,712 B/.test(b.text));
    ck.ok(left.length === 0 || !asFunded, `nothing of anybody sits on a round-8 layout that the upgrade froze${left.length ? ` — ${left.map((b) => b.text).join("; ")}` : ""}; third-party portfolios were never named in any transaction of this migration`);
  }
  { const c = await conserve("the migration"); nm = readManifest(NEW_MANI_PATH); nm.verifiedAt = new Date().toISOString(); nm.conservation = c.line;
    nm.signatures = { ...(nm.signatures ?? {}), ...Object.fromEntries(Object.entries(st.signatures).filter(([k]) => !k.startsWith("smoke.")).map(([k, v]) => [`r9.${k}`, v])) };
    // round9CompleteAt is what the start scripts / monitor look for (scripts/lean-live-manifest.sh): only a verified round
    if (!ck.fails.length) nm.round9CompleteAt ??= new Date().toISOString();
    writeManifest(NEW_MANI_PATH, nm); if (!ck.fails.length) { st.steps.manifest ??= { at: new Date().toISOString() }; saveState(); } }
  if (ck.fails.length) throw new Error(`step 5: ${ck.fails.length} check(s) failed — ${path.basename(NEW_MANI_PATH)} is NOT marked complete (the start scripts keep the old manifest)`);
  say(`  OPERATOR NOW — the new markets have NO keeper and NO liquidator until this is done, and a market whose oracle is not updated for 9,000 slots (~60 min) can be wound down by anybody: run scripts/lean-r5-keepers-start.sh and scripts/lean-r5-liquidator-start.sh (cron does, every 5 minutes): they now pick ${path.basename(NEW_MANI_PATH)} (scripts/lean-live-manifest.sh: round9CompleteAt) — two keepers and one liquidator over the new markets. The smoke below waits ${SMOKE_WAIT_S} s for them`);
  stopAfter(5);

  // ------------------------------------------------------------------ 6 smoke on the new markets
  say("\n[6 smoke on the new markets (tiny, our own money, everything closed again)]");
  await gate("step 6", false);
  await smoke({ mani: nm, syms: NEW_SYMS, ctx: CTX, lp: LP, cross: CROSS, taker: OLD_CROSS, takerName: "userCross (round 8, retired)" });
  const queueDone = (await finishQueue(nm, NEW_SYMS, QUEUE_WAIT_S)) && (await finishVault(nm, QUEUE_WAIT_S));
  { const c = await conserve("the smoke (end)"); nm = readManifest(NEW_MANI_PATH);
    if (!ck.fails.length) { nm.smoke = { at: new Date().toISOString(), conservation: c.line, queueFinished: queueDone, checks: st.smoke }; nm.signatures = { ...(nm.signatures ?? {}), ...Object.fromEntries(Object.entries(st.signatures).filter(([k]) => k.startsWith("smoke.")).map(([k, v]) => [`r9.${k}`, v])) }; writeManifest(NEW_MANI_PATH, nm); st.steps.smoke = { at: new Date().toISOString(), queueFinished: queueDone }; saveState(); } }
  say(`\nR9-MIGRATE ${MODE.toUpperCase()}: ${ck.pass} ok, ${ck.fails.length} failed -> ${NEW_MANI_PATH} (state ${STATE_PATH}); TARGET $${U(TARGET)}`);
  say(`OPERATOR: (1) ${queueDone ? "the five $1 smoke receipts (four pools, the vault) are withdrawn and closed" : `$1 smoke receipts are still locked: run this script again with --finish-smoke after their unlock slots (pools ${allPools(nm, NEW_SYMS).map((x) => st.smoke[`${x.tag}.queue`]?.unlockSlot ?? "?").join(", ")}; vault ${st.smoke["vault.queue"]?.unlockSlot ?? "?"})`}; (2) restart the monitor (scripts/_lean-oi-monitor.ts picks ${path.basename(NEW_MANI_PATH)}); (3) the round-8 markets stay ACTIVE and empty until somebody winds them down; (4) the README of the round`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error(maskSecrets(`R9-MIGRATE ERR ${String((e as Error)?.stack ?? e)}`).slice(0, 2400)); process.exit(1); });

/** DRY helper: the simulation of a close needs a fresh mark; the DRY never cranks, it only says so */
async function freshenSim(s: string) {
  const m = parseMarket((await acct(conn, oldKey(s)))!), age = BigInt(await conn.getSlot("confirmed")) - m.lastOracleSlot;
  if (age > 150n) say(`  (old ${s}: oracle age ${age} slots — ${EXEC ? "step 1 cranks it" : "the DRY sends nothing, a close simulation may answer 106 / 300"})`);
}
/** the environment of the deploy runbook for the new round (also used for its DRY) */
function deployEnv(target: bigint, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...process.env, V2_KEY_DIR: KEY_DIR, V2_BUILD_DIR: BUILD, V2_NO_MINT: "1", V2_ROUND: "9", PRIZE_USD: U(target), BUFFER_USD: U(target), INSURANCE_AUTH: "module", INS_COOLDOWN_SLOTS: "0", INS_WITHDRAW_DELAY_SLOTS: INS_DELAY.toString(),
    BUFFER_AUTH: "module", BUFFER_WITHDRAW_DELAY_SLOTS: BUF_DELAY.toString(), VAULT_LOCKUP_SLOTS: VAULT_LOCKUP.toString(), VAULT_WITHDRAW_DELAY_SLOTS: VAULT_DELAY.toString(), AMM_COOLDOWN_SLOTS: AMM_COOLDOWN.toString(),
    MAX_FRONT_BPS: "5000", MAX_MOVE_BPS: "5", IM_BPS, MM_BPS, LIQ_LAYOUT: "shared", PRIZE_LEVERAGE: LEVERAGE, FUND_CAP_8H_BPS: FUND_CAP, FUND_BPS_PER_STEP: FUND_STEP, SOLANA_RPC_URL: rpcUrl, ...extra };
}
