/** ROUND 10 -> ROUND 11: move the live bounty onto the build abi.ts pins (LEAN_REV / LEAN_CODE: percolator-lean f55ecf6).
 *  f55ecf6 changes ONLY the PercolatorVault: the vault account grows 296 -> 304 B (totalPendingShares u64 @296, the sum of
 *  every receipt's queued shares), DepositVault needs the LIVE MARK (an oracle update of every open-leg market in its own
 *  slot; RequestWithdrawVault too on an ACTIVE market), and the permissionless ops 7 RequestVaultAmmExit / 8
 *  CancelVaultAmmExit let the vault's PDA start / stop the ctx's exit cooldown behind a pending-share liquidity gate.
 *  percolator_vault is upgraded IN PLACE (same id); core, oracle_adapter, reward_module, insurance_module and
 *  oracle_amm_matcher are byte-identical to the live builds and are only verified. The upgraded vault refuses every
 *  296 B vault account (exact size check), so the round-10 vault must hold nothing but its dead shares first — and with
 *  it the LP portfolio it owns must be flat (its inventory would be frozen behind a vault nobody can withdraw from).
 *  Owner's standing rule for an ABI change: wind the round down completely and recreate it — so the round-10 markets with
 *  their insurance and buffer pools are left too, and the round comes back on NEW markets, pools, vault and ctx. The
 *  round-10 ctx (1,856 B, the layout the unchanged matcher still speaks) keeps quoting, but its LP is the frozen vault's
 *  portfolio with the dead shares' dust: the AMM's utilisation / entry caps (603 / 609) refuse every opening fill against it.
 *
 *    npx tsx scripts/lean-mainnet-r11-migrate.ts                DRY (default): the MAINNET plan against the live state
 *                                                               (lean-mainnet-v7.json). Reads and simulates only:
 *                                                               nothing is sent, no file is written.
 *    R11_MANIFEST=<devnet mirror> R11_NEW_MANIFEST=<out> R11_KEY_DIR=<its keys> npx tsx scripts/lean-mainnet-r11-migrate.ts --devnet
 *    CONFIRM_MAINNET=yes npx tsx scripts/lean-mainnet-r11-migrate.ts --live                MAINNET
 *    --until=N        stop (exit 0) after step N (0..6)
 *    --finish-smoke   only the end of step 6: withdraw the $1 smoke receipts (four pools, the vault) once their queued
 *                     requests have matured, close them (a plain re-run does the same)
 *  Exit codes: 0 done / stopped by --until; 1 a check failed or an error; 75 step 2 is WAITING for a withdraw queue
 *  (nothing is wrong: run it again after the slot it prints).
 *
 *  Steps (recorded in the state file; every step also looks at the chain and skips what is done: a stopped run is
 *  resumed by running it again). V == SPL == C + I + R + F + B is checked after every step. This script signs with the
 *  funder key only, for portfolios / receipts that are the funder's, and never names anybody else's portfolio (the LP
 *  portfolio belongs to our vault's PDA: it is named, never signed for).
 *    0 preflight   the six programs (unchanged ones: code == pin; the vault: code == the round-10 build the manifest
 *                  records, or already the pin; upgrade authority = the funder; code space / ExtendProgram need), EVERY
 *                  account of insurance_module / percolator_vault / oracle_amm_matcher classified (296 B vaults = the
 *                  layout the upgrade freezes), every portfolio on the Dex, the money, the plan (incl. the deploy
 *                  runbook's own DRY), the waits, simulations. A third party on something this migration abandons or the
 *                  upgrade freezes = STOP with nothing sent.
 *    1 close       a taker whose equity is below its initial margin is topped up with our own collateral first (else
 *                  every reducing AMM fill fails 107; from the WALLET only — the buffer is a pool), then the canary and
 *                  the cross are closed reduce-only against the round-10 ctx (maxFillQty slices, own Pyth cranks when
 *                  the mark is older than 25 slots), pending gains realised with RefreshLeg (takers first, then the LP):
 *                  the LP ends flat with zero posPnl, the markets with insFronted 0 (a front the close-out could not
 *                  repay is reported). NOTHING is queued before this point: a withdraw request snapshots its payout cap.
 *    2 queue+out   the takers' collateral; then IN ONE GO RequestWithdrawVault of all our vault shares and RequestWithdraw
 *                  on our four pool receipts (insurance + buffer, both markets) so the three delays overlap; wait
 *                  (R11_QUEUE_WAIT_S, else exit 75); WithdrawVault (paid == pvQueuedPayout == the live NAV share) and the
 *                  four Withdraws (paid == insQueuedWithdrawPayout), CloseReceipt of every funder receipt on the round-10
 *                  pools. A request whose live value has grown above its cap by more than dust is cancelled and queued
 *                  again instead of being paid short. (The 296 B vault is read raw here: the client speaks 304 B.)
 *    3 upgrade     only the programs whose pin differs from the round-10 build (percolator_vault): gate (every 296 B vault
 *                  holds only its dead shares, their LPs flat, nothing of a third party) -> ExtendProgram by max(10,240,
 *                  needed) when the code space is short -> write-buffer (key 0600 in the key dir; the "Buffer: <id>" line
 *                  of the CLI must name that key) -> buffer == the local pinned ELF -> gate AGAIN -> ONE Upgrade
 *                  transaction -> on-chain sha256 == abi.ts. ROLLBACK is possible only until step 4 deposits on the
 *                  304 B vault.
 *    4 new markets TARGET = floor((recovered - smoke reserve - canary) / 10) to the cent, FIXED in the state file.
 *                  scripts/lean-v2-deploy.ts on the same program ids and Dex, V2_ROUND=11: BTC + ETH, IM 500 / MM 250,
 *                  maxMove 5, funding cap 5 bps / 8 h step 1, maxFrontBps 5000, insurance AND buffer module pools with
 *                  withdraw delays, $TARGET on each of the four receipts, NOTHING queued; a NEW 304 B vault (lockup +
 *                  withdraw delay) as the LP of a NEW 1,856 B ctx (cooldown), probe fill, the LP money deposited on the
 *                  LIVE MARK (adapter cranks in the deposit's transaction), cross at the IM limit inside the AMM's entry
 *                  cap (cross + LP = 6 x TARGET); then scripts/lean-canary.ts.
 *    5 manifest    R11_NEW_MANIFEST (lean-mainnet-v8.json): round 11, the round-10 markets under `retiredMarkets`,
 *                  round11CompleteAt once every check passed; the standing rule on the new state.
 *    6 smoke       tiny, our own money: an OracleAmm fill opened and closed on both markets; an opening fill beyond the
 *                  room the ctx leaves refused (609 / 602); RefreshLeg of both cross legs in one transaction; per pool of
 *                  BOTH kinds $1 on a fresh signed receipt with minShares, the queue codes, after the delay Withdraw +
 *                  CloseReceipt; the funder's core op 25 / op 9 refused 102; vault: a DepositVault WITHOUT the oracle
 *                  update in its slot refused (106 / 122: the live-mark fix; --devnet SENDS it and reads the code back),
 *                  $1 on the live mark onto a fresh receipt, withdraw inside the lockup / without a request refused,
 *                  RequestWithdrawVault (live mark), totalPendingShares == the receipts' queued shares, the AMM-exit gate
 *                  SIMULATED only (nothing pending 512, our $1 queued = dust 517, cancel not blocked by the dust: the
 *                  vault passes, the matcher answers 608 — a real exit is never started on the prize ctx; the positive
 *                  path is the devnet proof scripts/_r11-vault-proof-devnet.ts), early withdraw refused, after delay +
 *                  lockup WithdrawVault; an opening fill against the OLD ctx refused (609: its LP is dust) and an op on the
 *                  OLD 296 B vault refused by the upgraded program; keepers and liquidator seen on the new manifest; funding.
 *  NOT done here: no keeper, liquidator or monitor is stopped or started. The round-10 keepers + liquidator keep running
 *  through steps 1-2 and must be stopped BEFORE step 3; the DRY prints the numbered operator steps.
 *
 *  Third-party rule. STOP (nothing sent) on: a receipt with shares of another owner in one of the round-10 pools we
 *  leave (R11_ACCEPT_THIRD_POOL_RECEIPTS=yes accepts those: the insurance module does not change, such a receipt keeps
 *  working on the retired market — but that market loses its keepers), shares of another owner in ANY 296 B vault (the
 *  upgrade freezes it), a 296 B vault whose LP holds inventory or cannot be read, a leg on any portfolio that is not ours
 *  on a market that is not one of the new round's (the liquidator's takeover portfolio included), an account of the
 *  three programs this script does not understand. NOT a stop: collateral without a leg on somebody's portfolio; a ctx
 *  whose LP is a wallet's portfolio (the matcher does not change).
 *
 *  Env: R11_MANIFEST, R11_NEW_MANIFEST, R11_KEY_DIR, R11_STATE, R11_IM_BPS (500), R11_MM_BPS (250), R11_LEVERAGE (max),
 *  R11_INS_DELAY_SLOTS (2800), R11_BUF_DELAY_SLOTS (2800), R11_VAULT_LOCKUP_SLOTS (2800), R11_VAULT_DELAY_SLOTS (2800),
 *  R11_AMM_COOLDOWN_SLOTS (2800), R11_SMOKE_USD (15), R11_CANARY_USD (10), R11_SMOKE_WAIT_S (420), R11_QUEUE_WAIT_S (1500),
 *  R11_LIQ_HEALTH, R11_ACCEPT_THIRD_POOL_RECEIPTS, R11_TOPUP_CUSHION_BPS (300), R11_CAP_DUST (1000 atoms), TARGET_USD,
 *  FUND_CAP_8H_BPS, FUND_BPS_PER_STEP, V2_BUILD_DIR, SOLANA_CLI, SOLANA_RPC_URL; --devnet only: V2_TEST_ABORT_AFTER (the
 *  runbook's resume hook), R11_MIN_CANARY_LEV (18). No secret is printed. */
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
  pvLiveMarkIxs, pvAmmExitGate, pvRequestVaultAmmExit, pvCancelVaultAmmExit, type PvVault,
  parseMarket, parsePortfolio, parseOracleAmmCtx, parseAdapterConfig, oracleAmmTradeFresh, marketState, portfolioState, unsettledPnl, notionalAtMark, oracleFundingNetE6, adverseMoves, fmtX, fmtPct, fmtMove,
  type ClusterName, type VaultAccounts, type Portfolio, type Market, type MktState, type LeanProgram, type InsPoolKind,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, sendNoPreflight, acct, readManifest, writeManifest, keypairFile, Checks, conservation, programCodeHash, parseUsd, sleep, errName, customCode, pythCranker, simulate as simulateOnce } from "./_lean-lib.js";
import { insCancelWithdraw, pvCancelWithdraw, MAGIC_PVREC, MAGIC_PVAULT, AmmOff, AMM_ENTRY_IM_DIV } from "../src/lean/index.js";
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
if (DEVNET && (!process.env.R11_MANIFEST || !process.env.R11_KEY_DIR || !process.env.R11_NEW_MANIFEST)) throw new Error("--devnet needs R11_MANIFEST (the mirror's manifest), R11_KEY_DIR (its key directory) and R11_NEW_MANIFEST");
const MANI_PATH = path.resolve(process.env.R11_MANIFEST ?? `${REPO}/lean-mainnet-v7.json`);
const NEW_MANI_PATH = path.resolve(process.env.R11_NEW_MANIFEST ?? `${REPO}/lean-mainnet-v8.json`);
const KEY_DIR = process.env.R11_KEY_DIR ?? `${HOME}/.config/solana/lean-v2`;
const STATE_PATH = process.env.R11_STATE ?? NEW_MANI_PATH.replace(/\.json$/, ".migrate-state.json");
if (NEW_MANI_PATH === MANI_PATH) throw new Error("R11_NEW_MANIFEST must not be the round-10 manifest (it is never rewritten)");
const BUILD = process.env.V2_BUILD_DIR ?? `/home/ubuntu/build-tree/${LEAN_REV}/percolator-lean/build`;
const LEAN_REV_OLD = "e9d9b6f";
const SOLANA_CLI = process.env.SOLANA_CLI ?? `${HOME}/.local/agave-latest/bin/solana`;
const rpcUrl = process.env.SOLANA_RPC_URL ?? `https://${CLUSTER}.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = makeConn(rpcUrl);
const FUNDER_KEY = `${HOME}/.config/solana/id.json`;
const funder = loadKp(FUNDER_KEY), O = funder.publicKey;
const IM_BPS = process.env.R11_IM_BPS ?? "500", MM_BPS = process.env.R11_MM_BPS ?? "250", LEVERAGE = process.env.R11_LEVERAGE ?? "max";
const FUND_CAP = process.env.FUND_CAP_8H_BPS ?? "5", FUND_STEP = process.env.FUND_BPS_PER_STEP ?? "1";
const INS_DELAY = BigInt(process.env.R11_INS_DELAY_SLOTS ?? "2800"), BUF_DELAY = BigInt(process.env.R11_BUF_DELAY_SLOTS ?? "2800");
const VAULT_LOCKUP = BigInt(process.env.R11_VAULT_LOCKUP_SLOTS ?? "2800"), VAULT_DELAY = BigInt(process.env.R11_VAULT_DELAY_SLOTS ?? "2800"), AMM_COOLDOWN = BigInt(process.env.R11_AMM_COOLDOWN_SLOTS ?? "2800");
const SMOKE_USD = parseUsd(process.env.R11_SMOKE_USD ?? "15"), CANARY_USD = parseUsd(process.env.R11_CANARY_USD ?? "10"), RESERVE = SMOKE_USD + CANARY_USD;
const SMOKE_WAIT_S = Number(process.env.R11_SMOKE_WAIT_S ?? "420"), QUEUE_WAIT_S = Number(process.env.R11_QUEUE_WAIT_S ?? "1500");
/** step 1 tops a taker's collateral up to its initial margin + this cushion before it is closed (see topUp) */
const TOPUP_CUSHION_BPS = BigInt(process.env.R11_TOPUP_CUSHION_BPS ?? "300");
/** a queued request is paid as it is while the live value of its shares exceeds its cap by at most this (atoms) */
const CAP_DUST = BigInt(process.env.R11_CAP_DUST ?? "1000");
const ACCEPT_THIRD_POOL = process.env.R11_ACCEPT_THIRD_POOL_RECEIPTS === "yes";
if ((process.env.V2_TEST_ABORT_AFTER || process.env.R11_MIN_CANARY_LEV) && !DEVNET) throw new Error("V2_TEST_ABORT_AFTER and R11_MIN_CANARY_LEV are --devnet rehearsal knobs");
/** the standing rule's floor on the cross position, as opened (bps of its equity) */
const MIN_CROSS_LEV_BPS = 180_000n;
const MIN_CANARY_LEV_BPS = BigInt(Math.round(Number(process.env.R11_MIN_CANARY_LEV ?? "18") * 10_000));
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const NEW_SYMS = ["BTC", "ETH"] as const;
const POOL_KINDS: readonly InsPoolKind[] = [0, 1];
const kindName = (k: InsPoolKind) => (k === 1 ? "buffer" : "insurance");

// ------------------------------------------------------------------ THE ONLY LEGACY IN THIS FILE
/** The PercolatorVault account of rounds 9 / 10 (9db4c10 / efb6525 builds): 296 B, the offsets of the 304 B f55ecf6
 *  layout without its tail (totalPendingShares @296). The client parses 304 B only; the round-10 vault is read HERE by
 *  zero-padding it (its totalPendingShares reads 0: the old build kept no such sum). Everything else of round 10 (168 B
 *  pools, 136 B pool receipts, the 1,856 B ctx, 152 B vault receipts) has the layout the client speaks. */
const OLD = {
  vault: 296, ctxR9: 1792, ctxR8: 1712,
  magic: { MRET: 0x5445524d, DEAD: 0x44414544 },
} as const;
function parseOldVault(b: Buffer): PvVault {
  if (b.length !== OLD.vault) throw new Error(`a round-10 vault is ${OLD.vault} B, not ${b.length} B`);
  return parsePvVault(Buffer.concat([b, Buffer.alloc(PV_VAULT_SIZE - OLD.vault)]));
}
/** a vault account of either layout (the new round's 304 B, the round-10 296 B) */
const parseAnyVault = (b: Buffer): PvVault => (b.length === OLD.vault ? parseOldVault(b) : parsePvVault(b));

const ck = new Checks();
const say = (l: string) => console.log(maskSecrets(l));
const short = (k: PublicKey | string) => `${String(k).slice(0, 8)}…`;
const sol = (lamports: number | bigint) => (Number(lamports) / 1e9).toFixed(5);
const old = readManifest(MANI_PATH);
if (manifestAbi(old) !== "v2") throw new Error(`${MANI_PATH} is not a v2 manifest`);
if ((String(old.cluster ?? "mainnet").startsWith("devnet") ? "devnet" : "mainnet") !== CLUSTER) throw new Error(`${MANI_PATH} is a ${old.cluster} manifest, this run is ${CLUSTER}`);
if (old.prizes?.layout !== "cross-amm" || !old.prizes?.userCross || !old.ammVault?.vault?.state || Number(old.round) !== 10 || !Object.values<any>(old.markets ?? {}).every((e) => e.insPool && e.bufPool)) throw new Error(`${MANI_PATH} is not a round-10 manifest (cross-amm, a PercolatorVault LP, insurance and buffer pools)`);
const st: any = EXEC && fs.existsSync(STATE_PATH) ? JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) : { steps: {}, signatures: {}, smoke: {} };
st.smoke ??= {}; st.queue ??= {}; st.steps.upgraded ??= {};
const saveState = () => { if (EXEC) { fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true }); const t = `${STATE_PATH}.tmp-${process.pid}`; fs.writeFileSync(t, JSON.stringify(st, null, 2) + "\n"); fs.renameSync(t, STATE_PATH); } };

const P = new PublicKey(old.percolator), ADP = new PublicKey(old.oracleAdapter), RM = new PublicKey(old.rewardModule), INSM = new PublicKey(old.insuranceModule), DEX = new PublicKey(old.dex), MINT = new PublicKey(old.usdc);
const AMM = new PublicKey(old.oracleAmmMatcher), PV = new PublicKey(old.percolatorVault);
const PROG_ID: Record<LeanProgram, PublicKey> = Object.fromEntries(LEAN_PROGRAMS.map((p) => [p, new PublicKey(old.programs[p].id)])) as any;
/** the round-10 build of each program = what the round-10 manifest records (mainnet: lean-mainnet-v7.json is kept equal to
 *  the chain by every in-place upgrade since); step 0 verifies it against the chain. No hash is hard-coded here. */
const OLD_CODE: Record<LeanProgram, { len: number; sha256: string }> = Object.fromEntries(LEAN_PROGRAMS.map((p) => [p, { len: Number(old.programs[p].len), sha256: String(old.programs[p].sha256) }])) as any;
/** the programs step 3 upgrades: those whose pin differs from the round-10 build (f55ecf6: percolator_vault only) */
const UPGRADES: readonly LeanProgram[] = (["percolator", "oracle_adapter", "reward_module", "insurance_module", "percolator_vault", "oracle_amm_matcher"] as const).filter((p) => OLD_CODE[p].sha256 !== LEAN_CODE[p].sha256 || OLD_CODE[p].len !== LEAN_CODE[p].len);
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const OLD_LP = new PublicKey(old.ammVault.vault.portfolio), OLD_CTX = new PublicKey(old.ammVault.ctx), OLD_CROSS = new PublicKey(old.prizes.userCross);
const OLD_VAULT = new PublicKey(old.ammVault.vault.state), OLD_VAULT_AUTH = deriveVaultAuthority(PV, OLD_VAULT)[0];
const OLD_CANARY = old.canary?.portfolio && !old.canary.closedAt ? new PublicKey(old.canary.portfolio) : null;
const OLD_SYMS = Object.keys(old.markets) as string[];
const oldKey = (s: string) => new PublicKey(old.markets[s].market);
const symOf = new Map<string, string>(OLD_SYMS.map((s) => [old.markets[s].market as string, `old ${s}`]));
/** the four round-10 pools we leave: address -> what it is */
const OLD_POOLS = new Map<string, { s: string; kind: InsPoolKind; market: PublicKey; cooldown: bigint; delay: bigint }>(OLD_SYMS.flatMap((s) => { const e = old.markets[s];
  return [[e.insPool as string, { s, kind: 0 as InsPoolKind, market: oldKey(s), cooldown: BigInt(e.insCooldownSlots ?? "0"), delay: BigInt(e.insWithdrawDelaySlots ?? "0") }], [e.bufPool as string, { s, kind: 1 as InsPoolKind, market: oldKey(s), cooldown: BigInt(e.bufCooldownSlots ?? "0"), delay: BigInt(e.bufWithdrawDelaySlots ?? "0") }]] as [string, { s: string; kind: InsPoolKind; market: PublicKey; cooldown: bigint; delay: bigint }][]; }));
/** every portfolio this script may name. All are owned by the funder — except the LP portfolios, which belong to a
 *  vault PDA (VAULT_LP: portfolio -> the owner it must have); those are named in fills / RefreshLeg, never signed for. */
const OURS = new Map<string, string>([[OLD_CROSS.toBase58(), "userCross"], [OLD_LP.toBase58(), "ammLp"], ...(OLD_CANARY ? [[OLD_CANARY.toBase58(), "canary"] as [string, string]] : [])]);
const VAULT_LP = new Map<string, string>([[OLD_LP.toBase58(), OLD_VAULT_AUTH.toBase58()]]);
/** the positions step 1 closes against the LP (the canary first: the small one proves the route) */
const OLD_TAKERS = [...(OLD_CANARY ? [OLD_CANARY] : []), OLD_CROSS];
const LIQ = new Set<string>(Object.values<string>(old.liquidator?.portfolios ?? {}));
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

// ------------------------------------------------------------------ fills against the round-10 ctx (the layout the client speaks)
/** the per-market slots of the round-10 ctx (what a fill needs: the fill cap, the inventory cap) */
const ctxSlots = (d: Buffer) => parseOracleAmmCtx(d).slots;
/** a fill against the OLD ctx: oracleAmmTradeFresh (the RefreshLegs of both portfolios directly before the trade, the
 *  feed account from the ctx), cut to the slot's maxFillQty */
async function oldCtxFill(taker: PublicKey, market: PublicKey, mode: number, takerIsLong: boolean, qty: bigint, limitPrice?: bigint) {
  const m = parseMarket((await acct(conn, market))!), cb = (await acct(conn, OLD_CTX))!;
  if (cb.length !== ORACLE_AMM_CTX_SIZE) throw new Error(`the round-10 ctx ${OLD_CTX.toBase58()} is ${cb.length} B, not ${ORACLE_AMM_CTX_SIZE} B`);
  const slot = ctxSlots(cb).find((x) => x.marketId === m.marketId);
  if (!slot) throw new Error(`market id ${m.marketId} is not in the round-10 ctx`);
  const q = qty > slot.maxFillQty ? slot.maxFillQty : qty;
  const ixs = await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: taker, taker: O, lpPortfolio: OLD_LP, matcherProgram: AMM, matcherCtx: OLD_CTX, leg: { market, mode, takerIsLong, maxQty: q, limitPrice: limitPrice ?? (takerIsLong ? 1n : m.markPrice * 2n) } });
  return { ixs, q, maxFill: slot.maxFillQty };
}
/** a reduce-only fill (mode 1) of `qty` of a taker's leg against the round-10 ctx */
const closeIxs = (taker: PublicKey, market: PublicKey, takerIsLong: boolean, qty: bigint) => oldCtxFill(taker, market, TRADE_MODE.CLOSE, takerIsLong, qty);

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
const stopAfter = (n: number) => { if (EXEC && UNTIL === n) { say(`\nR11-MIGRATE ${MODE.toUpperCase()}: stopped after step ${n} (--until=${n}): ${ck.pass} ok, ${ck.fails.length} failed (state ${STATE_PATH})`); process.exit(ck.fails.length ? 1 : 0); } };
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

// ------------------------------------------------------------------ every account of the three programs with state
interface InsPoolRow { key: PublicKey; size: number; kind: number; cooldown: bigint; delay: bigint; totalShares: bigint; market: PublicKey; dex: PublicKey; ours: boolean }
interface InsRcRow { key: PublicKey; size: number; lamports: number; shares: bigint; pool: PublicKey; owner: PublicKey; ours: boolean; pending: bigint; unlock: bigint; cap: bigint }
interface PvRcRow { key: PublicKey; lamports: number; vault: PublicKey; owner: PublicKey; ours: boolean; shares: bigint; lastDeposit: bigint; pending: bigint; unlock: bigint; cap: bigint }
interface PvVaultRow { key: PublicKey; size: number; dex: PublicKey; portfolio: PublicKey; authority: PublicKey; lockup: bigint; delay: bigint; totalShares: bigint; totalPending: bigint; receipts: PvRcRow[]; ctx: PublicKey | null; ctxSize: number; legacy: boolean }
interface CtxRow { key: PublicKey; size: number; lp: PublicKey | null; cls: "ours" | "dead" | "third" | "unknown"; lpRow?: PRow }
interface Scan { pools: InsPoolRow[]; receipts: InsRcRow[]; vaults: PvVaultRow[]; pvReceipts: PvRcRow[]; ctxs: CtxRow[]; unknown: string[]; zeroed: number; closed: number; oldLayouts: number }
const pkAt = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
async function scan(w: World): Promise<Scan> {
  const [ia, va, ma] = await Promise.all([INSM, PV, AMM].map((id) => conn.getProgramAccounts(id, { commitment: "confirmed" })));
  const s: Scan = { pools: [], receipts: [], vaults: [], pvReceipts: [], ctxs: [], unknown: [], zeroed: 0, closed: 0, oldLayouts: 0 };
  const other = (prog: string, k: PublicKey, b: Buffer, magic: number) => { if (magic === OLD.magic.DEAD) s.closed++; else if (b.every((x) => x === 0)) s.zeroed++; else s.unknown.push(`${prog} ${k.toBase58()} (${b.length} B, magic 0x${magic.toString(16)})`); };
  for (const { pubkey, account } of ia) {
    const b = Buffer.from(account.data), magic = b.length >= 4 ? b.readUInt32LE(0) : 0;
    if (magic === MAGIC_INS_POOL && b.length === INS_POOL_SIZE) { const p = parseInsPool(b); s.pools.push({ key: pubkey, size: b.length, kind: p.poolKind, cooldown: p.cooldownSlots, delay: p.withdrawDelaySlots, totalShares: p.totalShares, market: p.market, dex: p.dex, ours: OLD_POOLS.has(pubkey.toBase58()) }); }
    else if (magic === MAGIC_INS_RECEIPT && b.length === MODULE_INS_RECEIPT_SIZE) { const r = parseModuleInsReceipt(b); s.receipts.push({ key: pubkey, size: b.length, lamports: account.lamports, shares: r.shares, pool: r.pool, owner: r.owner, ours: r.owner.equals(O), pending: r.pendingWithdrawShares, unlock: r.withdrawUnlockSlot, cap: r.exitCapPayout }); }
    else if (magic === MAGIC_INS_POOL || magic === MAGIC_INS_RECEIPT) s.oldLayouts++;   // pools / receipts of rounds <= 8: refused by the module since rounds 8 / 9, nothing to do
    else other("insurance_module", pubkey, b, magic);
  }
  for (const { pubkey, account } of va) {
    const b = Buffer.from(account.data), magic = b.length >= 4 ? b.readUInt32LE(0) : 0;
    if (magic === MAGIC_PVREC && b.length === PV_RECEIPT_SIZE) { const r = parsePvReceipt(b); s.pvReceipts.push({ key: pubkey, lamports: account.lamports, vault: r.vault, owner: r.owner, ours: r.owner.equals(O), shares: r.shares, lastDeposit: r.lastDepositSlot, pending: r.pendingWithdrawShares, unlock: r.withdrawUnlockSlot, cap: r.exitCapPayout }); }
    // 304 B = the pinned layout; 296 B = rounds 9 / 10 (LEGACY: the upgrade freezes it — the pinned build refuses its size)
    else if (magic === MAGIC_PVAULT && (b.length === PV_VAULT_SIZE || b.length === OLD.vault)) { const v = parseAnyVault(b); s.vaults.push({ key: pubkey, size: b.length, dex: v.dex, portfolio: v.vaultPortfolio, authority: deriveVaultAuthority(PV, pubkey)[0], lockup: v.lockupSlots, delay: v.withdrawDelaySlots, totalShares: v.totalShares, totalPending: v.totalPendingShares, receipts: [], ctx: null, ctxSize: 0, legacy: b.length === OLD.vault }); }
    else if (magic === MAGIC_PVAULT || magic === MAGIC_PVREC) s.oldLayouts++;           // 264 B vaults / 88 B receipts of round 8
    else other("percolator_vault", pubkey, b, magic);
  }
  const ctxSize = new Map<string, number>();
  for (const { pubkey, account } of ma) {
    const b = Buffer.from(account.data), magic = b.length >= 4 ? b.readUInt32LE(0) : 0;
    if (magic !== OLD.magic.MRET || ![OLD.ctxR8, OLD.ctxR9, ORACLE_AMM_CTX_SIZE].includes(b.length)) { other("oracle_amm_matcher", pubkey, b, magic); continue; }
    ctxSize.set(pubkey.toBase58(), b.length);
    if (b.length !== ORACLE_AMM_CTX_SIZE) { s.oldLayouts++; continue; }                   // 1,712 / 1,792 B ctxs of rounds 8 / 9: refused by the matcher since rounds 9 / 10
    const lpK = pkAt(b, AmmOff.lpPfl), lp = lpK.equals(PublicKey.default) ? null : lpK, lpRow = lp ? w.pfls.find((x) => x.key.equals(lp)) : undefined;
    s.ctxs.push({ key: pubkey, size: b.length, lp, cls: !lp ? "dead" : !lpRow ? "unknown" : "third", lpRow });
  }
  for (const v of s.vaults) {
    v.receipts = s.pvReceipts.filter((r) => r.vault.equals(v.key));
    const lp = w.pfls.find((x) => x.key.equals(v.portfolio)), c = lp && !lp.p.matcherCtx.equals(PublicKey.default) ? lp.p.matcherCtx : null;
    v.ctx = c; v.ctxSize = c ? ctxSize.get(c.toBase58()) ?? 0 : 0;
  }
  for (const r of s.pvReceipts) if (!s.vaults.some((v) => v.key.equals(r.vault))) s.unknown.push(`percolator_vault receipt ${r.key.toBase58()} of a vault ${r.vault.toBase58()} this program does not own in the pinned layout`);
  for (const c of s.ctxs) if (c.lpRow) { const v = s.vaults.find((x) => x.authority.equals(c.lpRow!.p.owner));
    c.cls = c.lpRow.p.owner.equals(O) ? "ours" : v ? (v.receipts.every((r) => r.ours) ? "ours" : "third") : "third"; }
  return s;
}
interface Blocker { third: boolean; text: string }
/** What stands between the round-10 state and the upgrade. `third` = it is not ours to remove: STOP before anything is
 *  sent. The others are ours and are removed by steps 1-2. */
function blockers(s: Scan, w: World): Blocker[] {
  const out: Blocker[] = [], B = (third: boolean, text: string) => out.push({ third, text });
  for (const u of s.unknown) B(true, `an account this script does not understand: ${u}`);
  // the round-10 pools we leave (their program does not change: a receipt keeps working — on a market without keepers)
  for (const r of s.receipts.filter((x) => OLD_POOLS.has(x.pool.toBase58()))) { const p = OLD_POOLS.get(r.pool.toBase58())!;
    if (r.ours) B(false, `our receipt ${r.key.toBase58()} on the round-10 ${p.s} ${kindName(p.kind)} pool (${r.shares} shares${r.pending > 0n ? `, ${r.pending} queued until slot ${r.unlock}` : ""}) is not closed yet`);
    else if (r.shares > 0n && !ACCEPT_THIRD_POOL) B(true, `THIRD-PARTY receipt ${r.key.toBase58()} (owner ${r.owner.toBase58()}, ${r.shares} shares${r.pending > 0n ? `, ${r.pending} queued until slot ${r.unlock}` : ""}) in the round-10 ${p.s} ${kindName(p.kind)} pool ${short(r.pool)}: this migration retires that market (no keepers afterwards) — its owner must leave first (R11_ACCEPT_THIRD_POOL_RECEIPTS=yes goes on without it: the receipt keeps working)`); }
  // EVERY 296 B vault (ours of round 10 or anybody's): the upgraded program refuses the account — whatever is in it then
  // stays there for good (only the dead shares may be left), and so does the inventory of the LP portfolio it owns
  for (const v of s.vaults.filter((x) => x.legacy)) {
    for (const r of v.receipts.filter((x) => x.shares > 0n)) B(!r.ours, `${r.ours ? "our" : "THIRD-PARTY"} vault receipt ${r.key.toBase58()} (owner ${r.owner.toBase58()}, ${r.shares} shares of the ${OLD.vault} B vault ${short(v.key)}${r.pending > 0n ? `, ${r.pending} queued until slot ${r.unlock}` : ""})${r.ours ? " is not withdrawn yet" : ": the upgraded vault program refuses a 296 B vault — those shares would be frozen; its owner must leave first"}`);
    const onRc = v.receipts.reduce((a, r) => a + r.shares, 0n);
    if (v.totalShares !== onRc + DEAD_PV_SHARES && v.totalShares > DEAD_PV_SHARES) B(true, `${OLD.vault} B vault ${v.key.toBase58()}: totalShares ${v.totalShares} != ${onRc} on receipts + ${DEAD_PV_SHARES} dead — shares this scan cannot attribute`);
    const lp = w.pfls.find((x) => x.key.equals(v.portfolio));
    if (!lp && v.totalShares > DEAD_PV_SHARES) B(true, `${OLD.vault} B vault ${v.key.toBase58()}: its portfolio ${v.portfolio.toBase58()} is not on this Dex: its inventory cannot be read`);
    else if (lp && openLegs(lp.p).length) B(!v.receipts.every((r) => r.ours || r.shares === 0n), `the LP ${v.portfolio.toBase58()} of the ${OLD.vault} B vault ${short(v.key)} still holds [${legsStr(w, lp.p)}] — after the upgrade that vault can never be withdrawn from (its ctx${v.ctx ? ` ${short(v.ctx)}` : ""} keeps quoting reduces only for whoever trades)`);
  }
  for (const r of w.pfls) {
    // only a leg on a market that is NOT one of the new round's counts: the new markets (and whoever trades them on a resumed run) are not touched by the close-out or frozen by anything
    if (!openLegs(r.p).some((l) => { const n = symOf.get(l.market.toBase58()); return n === undefined || n.startsWith("old "); })) continue;
    if (r.ours) { if (!OURS.get(r.key.toBase58())!.startsWith("new ")) B(false, `our ${r.name} ${r.key.toBase58()} still holds [${legsStr(w, r.p)}]`); }
    else if (r.name === "liquidator") B(true, `the liquidator's takeover portfolio ${r.key.toBase58()} holds [${legsStr(w, r.p)}] (it unloads to the AMM by itself: wait for it, or close it with the liquidator key)`);
    else B(true, `THIRD PARTY ${r.key.toBase58()} (owner ${r.p.owner.toBase58()}) holds [${legsStr(w, r.p)}] with $${U(r.p.capital + r.p.totalLockedMm)} of collateral`);
  }
  for (const [k, n] of OURS) { const r = w.pfls.find((x) => x.key.toBase58() === k); if (!r) { if (!n.startsWith("new ")) B(true, `${n} ${k} is not on the Dex`); } else if (r.p.owner.toBase58() !== (VAULT_LP.get(k) ?? O.toBase58())) B(true, `${n} ${k} is owned by ${r.p.owner.toBase58()}, not by ${VAULT_LP.has(k) ? "our vault's PDA" : "the funder"}`); }
  if (!s.vaults.some((v) => v.key.equals(OLD_VAULT) && v.legacy)) B(true, `the round-10 vault ${OLD_VAULT.toBase58()} is not a ${OLD.vault} B account of percolator_vault`);
  return out;
}
/** THIRD-PARTY GATE (before every step that moves something): REFUSES when somebody else is in the way */
async function gate(step: string, strict = true): Promise<{ w: World; s: Scan; all: Blocker[] }> {
  const w = await world(), s = await scan(w), all = blockers(s, w), third = all.filter((b) => b.third);
  ck.ok(third.length === 0 || !strict, `gate before ${step}: ${OURS.size} portfolios are ours (the LP via our vault); ${w.pfls.filter((r) => !r.ours).length} other portfolio(s) on the Dex are never named${third.length ? ` — ${strict ? "REFUSING" : "NOTE"}: ${third.map((b) => b.text).join("; ")}` : "; nobody else holds a pool receipt, a vault share or a position that this migration would abandon or freeze"}`);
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
  const c = crankerOf(mani, s, "r11m"); if (!c) { say(`    ${s}: oracle age ${age} slots and no Pyth entry in the manifest — not cranking`); return; }
  await assertCluster(conn, CLUSTER);
  const r = await c.crank(); say(`    ${s}: own Pyth crank (oracle age was ${age} slots): mark $${U(r.market.markPrice)}`);
}
/** WHY A TOP-UP. A reduce-only fill (TradeWithMatcher mode 1) at a price that is not exactly the mark makes the side
 *  that PAYS the spread pass the full initial-margin test afterwards (core tradeCore: requirePortfolioIm, capital +
 *  locked margin >= totalIm, error 107). A taker closing into the AMM always pays the spread — so a position whose
 *  equity has sunk below its initial margin (still above maintenance) can NOT be reduced through the AMM in
 *  maxFillQty slices at all (found on mainnet before the round-10 migration). The cure is our own collateral: deposit
 *  the gap to the initial margin (+ R11_TOPUP_CUSHION_BPS, 300 = 3 % of it) before closing; it comes back with the
 *  rest in step 2. Round 10 has NO wallet-owned buffer to borrow from (bufferAuth is a pool): the money must be in the
 *  funder's wallet — when it is not, this is a STOP that says how much to send there. */
async function topUp(w: World, r: PRow, extraBps = 0n): Promise<{ need: bigint; wallet: bigint; ixs: TransactionInstruction[]; text: string } | null> {
  const legs = openLegs(r.p); if (!legs.length) return null;
  const mOf = (l: { market: PublicKey }) => w.markets.get(l.market.toBase58())!.m;
  const N = legs.reduce((a, l) => a + notionalAtMark(l.rawBasis, mOf(l).markPrice), 0n), imBps = legs.reduce((a, l) => (mOf(l).imBps > a ? mOf(l).imBps : a), 0n);
  let im = (N * imBps) / 10_000n; if (r.p.totalIm > im) im = r.p.totalIm;
  const eq = r.p.capital + r.p.totalLockedMm + (r.pend < 0n ? r.pend : 0n), want = (im * (10_000n + TOPUP_CUSHION_BPS + extraBps)) / 10_000n;
  if (eq >= want) return null;
  const need = ((want - eq) / 10_000n + 1n) * 10_000n, wallet = await tokenBal(fTok);
  return { need, wallet, ixs: [depositCollateral(P, VA, { portfolio: r.key, depositor: O, sourceToken: fTok, amount: need })],
    text: `${r.name} ${short(r.key)}: equity $${U(eq)} = ${(Number((eq * 1_000_000n) / (N || 1n)) / 10_000).toFixed(2)} % of its $${U(N)} notional is below its initial margin $${U(im)} + ${TOPUP_CUSHION_BPS + extraBps} bps cushion = $${U(want)} (under the initial margin itself a reducing AMM fill that does not bring the margin below the equity fails 107) -> top-up DepositCollateral $${U(need)} from the wallet (it holds $${U(wallet)}${wallet < need ? ` — $${U(need - wallet)} SHORT: send at least that much USDC to the funder ${O.toBase58()} first` : ""}); it comes back with the collateral in step 2` };
}
/** our open legs on the old markets, taker by taker */
function oldLegs(w: World) {
  return OLD_TAKERS.flatMap((k) => { const r = row(w, k); return openLegs(r.p).filter((l) => symOf.get(l.market.toBase58())?.startsWith("old ")).map((l) => ({ r, market: l.market, sym: symOf.get(l.market.toBase58())!.slice(4), takerIsLong: l.side === SIDE.LONG, qty: l.rawBasis })); });
}

// ------------------------------------------------------------------ the in-place upgrades (step 3)
const bufferKeyFile = (p: LeanProgram) => `${KEY_DIR}/r11-${p}-upgrade-buffer.json`;
const elfOf = (p: LeanProgram) => `${BUILD}/${p}.so`;
const programDataOf = (p: LeanProgram) => PublicKey.findProgramAddressSync([PROG_ID[p].toBuffer()], LOADER)[0];
/** which build a program runs: "new" = the pin of abi.ts, "old" = the round-10 build the manifest records (the rest of
 *  the code space zero in both) */
async function codeState(p: LeanProgram): Promise<"old" | "new" | "unknown"> {
  const hn = await programCodeHash(conn, PROG_ID[p], LEAN_CODE[p].len); if (hn && hn.sha256 === LEAN_CODE[p].sha256 && hn.restZero) return "new";
  const ho = await programCodeHash(conn, PROG_ID[p], OLD_CODE[p].len); return ho && ho.sha256 === OLD_CODE[p].sha256 && ho.restZero ? "old" : "unknown";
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
 *  gain), then of the vault's own legs — what DepositVault / RequestWithdrawVault / WithdrawVault need in the same
 *  transaction. `live`: f55ecf6's LIVE MARK first — a Pyth push of every market the vault holds a leg on (the persistent
 *  feed account fresh), then the adapter Crank of each AT THE HEAD of the returned instructions (DepositVault, and
 *  RequestWithdrawVault on an ACTIVE market, need the oracle updated in their own slot: 106 / 122 otherwise). */
async function vaultRefresh(mani: any, live = false) {
  const vi = mani.ammVault.vault, pf = new PublicKey(vi.portfolio), ixs: TransactionInstruction[] = [];
  const legsOf = async (k: PublicKey) => { const b = await acct(conn, k); return b ? openLegs(parsePortfolio(b)).map((l) => l.market) : []; };
  const markets = await legsOf(pf), syms = Object.keys(mani.markets).filter((s) => markets.some((m) => m.toBase58() === mani.markets[s].market));
  if (live) {
    let last = 0n;
    for (const s of syms) { const c = crankerOf(mani, s, "r11m"); if (c) { await assertCluster(conn, CLUSTER); const r = await c.crank(); if (r.market.lastOracleSlot > last) last = r.market.lastOracleSlot; } }
    // past the slot of our own pushes: a preflight on the bank of that slot would see oracleSameSlot (126)
    for (let i = 0; i < 40 && BigInt(await conn.getSlot("confirmed")) <= last; i++) await sleep(250);
    const lm = await Promise.all(syms.map(async (s) => { const cfg = new PublicKey(mani.markets[s].adapterCfg), a = parseAdapterConfig((await acct(conn, cfg))!); return { market: new PublicKey(mani.markets[s].market), adapterCfg: cfg, feed: a.feed, quoteFeed: a.quoteFeed }; }));
    ixs.push(...pvLiveMarkIxs(ADP, P, lm));
  }
  for (const k of [mani.prizes?.userCross, mani.canary?.portfolio].filter((x) => typeof x === "string")) for (const m of await legsOf(new PublicKey(k))) ixs.push(refreshLeg(P, { dex: DEX, market: m, portfolio: new PublicKey(k) }));
  for (const m of markets) ixs.push(refreshLeg(P, { dex: DEX, market: m, portfolio: pf }));
  return { ixs, markets, base: { vault: new PublicKey(vi.state), owner: O, vaultPortfolio: pf, percolatorProgram: P, openLegMarkets: markets }, program: new PublicKey(vi.program) };
}
/** send a live-mark vault transaction (built fresh each try by `build`): a keeper's crank in the very slot it lands in
 *  makes the core refuse ours (126 oracleSameSlot) — the transaction is built and sent again */
async function sendLive(label: string, build: () => Promise<TransactionInstruction[]>, signers: Keypair[] = []): Promise<string> {
  for (let i = 0; ; i++) {
    try { return await send(label, await build(), signers, 1_000_000); }
    catch (e) { const c = customCode(e); if (i >= 5 || (c !== 126 && c !== 106 && c !== 122 && !/BlockhashNotFound|block height exceeded/i.test(String(e)))) throw e; say(`    ${label}: ${c === 126 ? "a keeper cranked the same slot (126)" : `refused ${c ?? errName(e)}`} — again with a fresh crank`); await sleep(1200); }
  }
}
/** totalPendingShares of a 304 B vault == the sum of its receipts' queued shares (f55ecf6's invariant), from a scan */
async function pendingInvariant(vault: PublicKey, what: string) {
  const v = parsePvVault((await acct(conn, vault))!), rs = await conn.getProgramAccounts(PV, { commitment: "confirmed", filters: [{ dataSize: PV_RECEIPT_SIZE }, { memcmp: { offset: 8, bytes: vault.toBase58() } }] });
  const sum = rs.reduce((a, x) => { const b = Buffer.from(x.account.data); return b.readUInt32LE(0) === MAGIC_PVREC ? a + parsePvReceipt(b).pendingWithdrawShares : a; }, 0n);
  ck.ok(v.totalPendingShares === sum, `vault ${short(vault)} after ${what}: totalPendingShares ${v.totalPendingShares} == the sum of the queued shares of its ${rs.length} receipt(s) (${sum})`);
  return v;
}
/** the end of the vault test: WithdrawVault of the $1 receipt's queued shares once lockup and request have matured */
async function finishVault(mani: any, waitS: number): Promise<boolean> {
  const q = st.smoke["vault.queue"]; if (!mani.ammVault?.vault) return true;
  if (!q) { ck.ok(false, "smoke vault: no deposit recorded (step 6 has not reached it)"); return false; }
  if (st.smoke.vault) { ck.ok(true, `smoke vault: $1 in, locked + queued, out and the receipt closed (${q.sigDeposit} / ${q.sigRequest ?? "-"} / ${st.smoke.vault.sigWithdraw}), paid $${U(BigInt(st.smoke.vault.back))}`); return true; }
  const unlock = BigInt(q.unlockSlot), rcKey = new PublicKey(q.receipt);
  if (!(await waitSlot(unlock, waitS, "vault smoke receipt"))) { ck.note(`smoke vault: receipt ${q.receipt} is still locked until slot ${unlock}: its $1 stays in the vault — run this script again with --finish-smoke after that slot`); return false; }
  const rb = await acct(conn, rcKey), live = !!rb && rb.readUInt32LE(0) === MAGIC_PVREC, before = await tokenBal(fTok), slot = BigInt(await conn.getSlot("confirmed"));
  let sigW: string | null = st.signatures["smoke.vault.withdraw"] ?? null, pred: bigint | null = null;
  if (live) { const rc = parsePvReceipt(rb!), vr = await vaultRefresh(mani), v = parsePvVault((await acct(conn, vr.base.vault))!), lp = parsePortfolio((await acct(conn, vr.base.vaultPortfolio))!);
    pred = pvQueuedPayout(v, rc, rc.shares, lp);
    sigW = await send("smoke.vault.withdraw", [...vr.ixs, pvWithdraw(vr.program, VA, { ...vr.base, receipt: rcKey, destToken: fTok, burnShares: rc.shares })], [], 900_000);
    await pendingInvariant(vr.base.vault, "the smoke's WithdrawVault"); }
  const got = (await tokenBal(fTok)) - before, after = await acct(conn, rcKey), closed = !after || after.readUInt32LE(0) !== MAGIC_PVREC;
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
  if (TAKER_USD < 2_000_000n) throw new Error("R11_SMOKE_USD must be at least 7.5");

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
  // (e2) the LP vault: the LIVE MARK fix first (a deposit without the oracle update in its slot is refused), then $1 on
  // the live mark onto a fresh 152 B receipt of ours; lockup, request, the request's timer, the AMM-exit gate
  if (bed.mani.ammVault?.vault && !done("vault.queue") && !done("vault")) {
    const vi = bed.mani.ammVault.vault, rk = st.smoke["vault.rk"] ? null : Keypair.generate(), rent = await conn.getMinimumBalanceForRentExemption(PV_RECEIPT_SIZE);
    const vKey = new PublicKey(vi.state), ctxK = new PublicKey(bed.mani.ammVault.ctx);
    if (!done("vault.stale")) {
      // RefreshLegs only, no oracle update in the transaction: the f55ecf6 vault refuses to price a deposit on that mark.
      // A keeper tick in the very slot the simulation (or the devnet send) runs in makes it pass legitimately: up to 5
      // tries; recorded in the state file only when it was refused (a FAIL is checked again by the next run)
      let sim: Awaited<ReturnType<typeof simulate>> | null = null, sent: { sig: string | null; code: number | null } = { sig: null, code: null }, slot0 = 0n, tries = 0;
      for (; tries < 5; tries++) {
        const vr = await vaultRefresh(bed.mani), tk = Keypair.generate(); slot0 = BigInt(await conn.getSlot("confirmed"));
        const ixs = [...vr.ixs, SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: tk.publicKey, lamports: rent, space: PV_RECEIPT_SIZE, programId: vr.program }), pvDeposit(vr.program, VA, { ...vr.base, receipt: tk.publicKey, sourceToken: fTok, amount: 1_000_000n, receiptSigner: true })];
        sim = await simulate(conn, O, ixs); sent = { sig: null, code: null };
        if (sim.ok) { say(`    stale-mark deposit simulated OK at slot ~${slot0} (a keeper tick in that slot) — again`); await sleep(1500); continue; }
        if (!DEVNET) break;
        // --devnet: SENT without preflight, the on-chain error read back
        await assertCluster(conn, CLUSTER);
        const r = await sendNoPreflight(conn, funder, ixs, [tk], 900_000); sent = { sig: r.sig, code: r.ok ? null : r.code }; st.signatures["smoke.vault.stale-deposit"] = r.sig; saveState();
        if (!r.ok) break;
        await conserve("a stale-mark deposit that LANDED (a keeper cranked in its slot)"); say(`    the stale-mark deposit LANDED (${r.sig}): a keeper tick shared its slot — again`);
      }
      const pass = !!sim && !sim.ok && (sim.code === 106 || sim.code === 122) && (!DEVNET || sent.code === sim.code);
      if (pass) mark("vault.stale", { sim: sim!.name, simCode: sim!.code, sentSig: sent.sig, sentCode: sent.code, slot: slot0, tries: tries + 1 });
      ck.ok(pass, `smoke vault LIVE MARK: DepositVault $1 with only RefreshLegs before it (the mark of the last keeper tick, no oracle update in its slot) simulates ${sim?.name}${DEVNET ? `; SENT without preflight it failed on chain with ${sent.code ?? "?"}${sent.sig ? ` (${sent.sig})` : ""}` : ""} — the 106 / 122 of f55ecf6 (round 10 accepted such a deposit: bug check C1)`);
    }
    if (!done("vault.deposit")) {
      const k = rk ?? Keypair.generate();
      const sigD = await sendLive("smoke.vault.deposit", async () => { const vr = await vaultRefresh(bed.mani, true); return [...vr.ixs, SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: rent, space: PV_RECEIPT_SIZE, programId: vr.program }),
        pvDeposit(vr.program, VA, { ...vr.base, receipt: k.publicKey, sourceToken: fTok, amount: 1_000_000n, receiptSigner: true })]; }, [k]);
      mark("vault.deposit", { receipt: k.publicKey.toBase58(), sigDeposit: sigD });
      await conserve("the smoke's vault deposit");
    }
    const rcKey = new PublicKey(st.smoke["vault.deposit"].receipt), sigD = st.smoke["vault.deposit"].sigDeposit;
    const ra = await conn.getAccountInfo(rcKey, "confirmed"), rc = parsePvReceipt(Buffer.from(ra!.data)), v = await pendingInvariant(vKey, "the smoke's live-mark deposit"), ms = await slotMs();
    const wd = async (shares: bigint) => { const x = await vaultRefresh(bed.mani); return simulate(conn, O, [...x.ixs, pvWithdraw(x.program, VA, { ...x.base, receipt: rcKey, destToken: fTok, burnShares: shares })]); };
    const s0 = BigInt(await conn.getSlot("confirmed")), want0 = pvWithdrawProblem(v, rc, rc.shares, s0)?.code ?? null, first = await wd(rc.shares);
    ck.ok(ra!.data.length === PV_RECEIPT_SIZE && rc.owner.equals(O) && rc.shares > 0n && want0 !== null && first.code === want0, `smoke vault: $1 into the PercolatorVault ${vi.state} (${PV_VAULT_SIZE} B) on the LIVE MARK (adapter cranks + RefreshLegs + DepositVault in one transaction) on the fresh ${PV_RECEIPT_SIZE} B receipt ${rcKey.toBase58()} of the funder (${sigD}) = ${rc.shares} of ${v.totalShares} shares; WithdrawVault right away simulates ${first.name} (the client expects ${want0}: 501 inside the lockup of ${v.lockupSlots} slots, 512 without a request)`);
    // the AMM-exit gate, nothing queued anywhere: op 7 refused 512 (simulated only — never a real exit on the prize ctx)
    const exitArgs = { vault: vKey, vaultPortfolio: new PublicKey(vi.portfolio), matcherProgram: AMM, matcherCtx: ctxK };
    const gate0 = pvAmmExitGate(v, parsePortfolio((await acct(conn, exitArgs.vaultPortfolio))!)), x0 = await simulate(conn, O, [pvRequestVaultAmmExit(PV, exitArgs)]);
    ck.ok(v.totalPendingShares > 0n || (gate0.requestCode === 512 && x0.code === 512), `smoke vault AMM exit (op 7), nothing queued: simulates ${x0.name} (the client's gate: ${gate0.requestCode}; ${gate0.why})`);
    let sigR: string | null = null, unlock = rc.lastDepositSlot + v.lockupSlots;
    if (v.withdrawDelaySlots > 0n) {
      sigR = st.signatures["smoke.vault.request-withdraw"] ?? await sendLive("smoke.vault.request-withdraw", async () => { const x = await vaultRefresh(bed.mani, true); return [...x.ixs, pvRequestWithdraw(x.program, { ...x.base, receipt: rcKey, shares: rc.shares })]; });
      const rc2 = parsePvReceipt((await acct(conn, rcKey))!), v2 = await pendingInvariant(vKey, "the smoke's RequestWithdrawVault"), s1 = BigInt(await conn.getSlot("confirmed")), want1 = pvWithdrawProblem(v2, rc2, rc2.shares, s1)?.code ?? null, early = await wd(rc2.shares);
      if (rc2.withdrawUnlockSlot > unlock) unlock = rc2.withdrawUnlockSlot;
      ck.ok(rc2.pendingWithdrawShares === rc.shares && want1 !== null && early.code === want1, `smoke vault queue: RequestWithdrawVault of all ${rc.shares} shares on the LIVE MARK (${sigR}): pending ${rc2.pendingWithdrawShares}, exit cap $${U(rc2.exitCapPayout)}, request unlock slot ${rc2.withdrawUnlockSlot} (delay ${v.withdrawDelaySlots} = ~${Math.round((Number(v.withdrawDelaySlots) * ms) / 1000)} s), lockup until ${rc.lastDepositSlot + v.lockupSlots}; WithdrawVault now simulates ${early.name} (the client expects ${want1}: 501 lockup / 514 the request's timer)`);
      // the AMM-exit gate with our $1 queued (dust next to the LP money): op 7 refused 517 (no shortfall), op 8 not
      // blocked by the dust (the vault passes; the matcher answers 608: no exit pending) — simulated only
      const g1 = pvAmmExitGate(v2, parsePortfolio((await acct(conn, exitArgs.vaultPortfolio))!)), x1 = await simulate(conn, O, [pvRequestVaultAmmExit(PV, exitArgs)]), c1 = await simulate(conn, O, [pvCancelVaultAmmExit(PV, exitArgs)]);
      const ctxNow = parseOracleAmmCtx((await acct(conn, ctxK))!);
      ck.ok(g1.requestCode === 517 && x1.code === 517 && g1.cancelCodePre181 === null && c1.code === (ctxNow.exitRequestSlot === 0n ? 608 : c1.code) && c1.code !== 515, `smoke vault AMM exit with a dust request queued (${g1.pending} pending shares, ${g1.why}): op 7 RequestVaultAmmExit simulates ${x1.name} (a dust request cannot start an exit; client ${g1.requestCode}); op 8 CancelVaultAmmExit simulates ${c1.name} (the vault's gate passes — client ${g1.cancelCode ?? "pass"} — and the matcher answers 608 exitNotPending: the dust cannot keep an exit alive)`);
    }
    mark("vault.queue", { receipt: rcKey.toBase58(), sigDeposit: sigD, sigRequest: sigR, shares: rc.shares, unlockSlot: unlock, slotMs: Math.round(ms) });
  }
  // (e3) the room the ctx leaves on top of the cross + canary inventory: an opening fill of maxFillQty that does not fit
  // is refused — by the vault-era ENTRY CAP (609: the LP's initial margin within a tenth of its equity) or by the slot's
  // inventory cap (602), whichever is tighter here
  for (const [i, s] of bed.syms.entries()) {
    const m = parseMarket((await acct(conn, mK(s)))!), slot = ctx.slots.find((x) => x.marketId === m.marketId)!, takerIsLong = i === 0;
    const lpP = parsePortfolio((await acct(conn, bed.lp))!), inv = legQty(lpP, mK(s), takerIsLong ? SIDE.SHORT : SIDE.LONG), eqLp = lpP.capital + lpP.totalLockedMm, capIm = eqLp / AMM_ENTRY_IM_DIV;
    const invRoom = slot.maxInvQty > inv ? slot.maxInvQty - inv : 0n, capRoom = capIm > lpP.totalIm ? ((((capIm - lpP.totalIm) * 10_000n) / m.imBps) * 1_000_000n) / m.markPrice : 0n, room = invRoom < capRoom ? invRoom : capRoom;
    const txt = `the LP's initial margin $${U(lpP.totalIm)} of the $${U(capIm)} the entry cap allows (equity $${U(eqLp)} / ${AMM_ENTRY_IM_DIV}) leaves room for ${capRoom} more ${s} units; the slot's inventory ${inv} of maxInvQty ${slot.maxInvQty} leaves ${invRoom}`;
    if (slot.maxFillQty <= room) { ck.note(`smoke ${s} entry cap: ${txt} — a fill of maxFillQty ${slot.maxFillQty} FITS: no refusal to show on this side`); continue; }
    await freshen(bed.mani, s);
    const r = await simulate(conn, O, await fill(s, takerIsLong, slot.maxFillQty));
    ck.ok(!r.ok && (r.code === 609 || r.code === 602), `smoke ${s} entry cap: ${txt}; an opening ${takerIsLong ? "buy" : "sell"} of maxFillQty ${slot.maxFillQty} (more than the room of ${room}) simulates ${r.name} (${capRoom <= invRoom ? "the ENTRY CAP binds first: 609 expected" : "the slot's inventory cap binds first: 602 expected; the entry cap would refuse 609 beyond its own room"}); the $20-or-less fills above were inside both and were accepted`);
  }
  // the round-10 ctx still quotes (the matcher did not change) but its LP is the dust of the frozen 296 B vault: the
  // entry cap refuses an opening fill; and the upgraded vault program refuses the 296 B vault account itself
  { const s = OLD_SYMS[0], mo = parseMarket((await acct(conn, oldKey(s)))!), f = await oldCtxFill(bed.taker, oldKey(s), TRADE_MODE.NETTED, true, 100n, mo.markPrice * 2n), r = await simulate(conn, O, f.ixs);
    ck.ok(!r.ok, `smoke: an opening fill of 100 units against the OLD ${ORACLE_AMM_CTX_SIZE} B ctx ${short(OLD_CTX)} of the round-10 ${s} market simulates ${r.name.slice(0, 90)}${r.code === 609 || r.code === 603 || r.code === 602 ? ` (the OracleAmm itself: ${r.code === 603 ? "utilisation cap" : r.code === 609 ? "entry cap" : "inventory cap"} — its LP holds only the dead shares' dust)` : " (refused before the matcher: the retired market's oracle is stale)"}: nobody can open against the round-10 LP any more`);
    const ov = await simulate(conn, O, [pvRequestVaultAmmExit(PV, { vault: OLD_VAULT, vaultPortfolio: OLD_LP, matcherProgram: AMM, matcherCtx: OLD_CTX })]);
    ck.ok(!ov.ok && /InvalidAccountData|invalid account data/i.test(ov.name + ov.logs.join(" ")), `smoke: op 7 on the OLD ${OLD.vault} B vault ${short(OLD_VAULT)} simulates ${ov.name.slice(0, 90)}: the upgraded vault program refuses the round-10 account (exact size)`); }
  // (f) both keepers and the liquidator seen on the new manifest; (g) funding moving
  const ident = crypto.createHash("sha256").update([P.toBase58(), DEX.toBase58(), ...bed.syms.map((s) => bed.mani.markets[s].market).sort()].join("|")).digest("hex").slice(0, 16);
  const healthPath = process.env.R11_LIQ_HEALTH ?? path.join(os.tmpdir(), `lean-liquidator-${ident}.health.json`);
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
  say(`R11-MIGRATE ${MODE.toUpperCase()}${FINISH ? " (--finish-smoke)" : ""} on ${CLUSTER}: ${path.relative(REPO, MANI_PATH)} (round ${old.round}) -> ${path.relative(REPO, NEW_MANI_PATH)}, state ${EXEC ? path.relative(REPO, STATE_PATH) : "(none: DRY)"}; ${UPGRADES.join(", ")} -> the ${LEAN_REV} pins in place (the other programs are unchanged); new pools: insurance delay ${INS_DELAY} / buffer delay ${BUF_DELAY} slots; new vault: lockup ${VAULT_LOCKUP} + delay ${VAULT_DELAY}; ctx cooldown ${AMM_COOLDOWN}`);
  await assertCluster(conn, CLUSTER);
  if (FINISH) {
    const nm = adoptNew(); if (!nm) throw new Error(`${NEW_MANI_PATH} does not exist`);
    const all = (await finishQueue(nm, NEW_SYMS, QUEUE_WAIT_S)) && (await finishVault(nm, QUEUE_WAIT_S));
    const c = await conserve("--finish-smoke");
    if (all && !ck.fails.length) { const m2 = readManifest(NEW_MANI_PATH); m2.smoke = { ...(m2.smoke ?? {}), queueFinishedAt: new Date().toISOString(), queueFinished: true, conservation: c.line, checks: st.smoke }; m2.signatures = { ...(m2.signatures ?? {}), ...Object.fromEntries(Object.entries(st.signatures).filter(([k]) => k.startsWith("smoke.")).map(([k, v]) => [`r11.${k}`, v])) }; writeManifest(NEW_MANI_PATH, m2); st.steps.queueFinished = { at: new Date().toISOString() }; saveState(); }
    say(`\nR11-MIGRATE ${MODE.toUpperCase()} --finish-smoke: ${ck.pass} ok, ${ck.fails.length} failed${all ? "" : " — a request is still locked: run it again later"}`);
    process.exit(ck.fails.length ? 1 : 0);
  }


  // ------------------------------------------------------------------ 0 preflight
  say("\n[0 preflight]");
  say(`  OPERATOR: the round-10 keepers and liquidator (round-10 client) keep running through steps 1-2 — they keep the oracle fresh and protect the open cross; this script also cranks Pyth itself when a mark is older than 25 slots. Stop them AFTER step 2 and BEFORE step 3 (pause files first: cron restarts them). The numbered steps are printed at the end of the DRY.`);
  const codes = {} as Record<LeanProgram, "old" | "new" | "unknown">;
  const solNeed = { buffers: 0, extend: 0, maxBuf: 0 }, codeSpace = new Map<LeanProgram, number>();
  for (const p of LEAN_PROGRAMS) {
    const id = PROG_ID[p], kf = `${KEY_DIR}/${p}-keypair.json`, upg = UPGRADES.includes(p), state = (codes[p] = await codeState(p)), want = state === "old" ? OLD_CODE[p] : LEAN_CODE[p];
    const h = await programCodeHash(conn, id, want.len); if (!h) throw new Error(`${p} ${id.toBase58()} is not an upgradeable program`);
    codeSpace.set(p, h.codeLen);
    ck.ok((state === "new" || (upg && state === "old")) && h.authority === O.toBase58() && fs.existsSync(kf) && loadKp(kf).publicKey.equals(id),
      `${p} ${id.toBase58()}: ${upg ? "CHANGES in round 11" : "unchanged in round 11"}; deployed code ${state === "new" ? `== the pin${upg ? " (ALREADY UPGRADED)" : ""}` : state === "old" ? `== the round-10 build ${path.basename(MANI_PATH)} records${upg ? " (to be upgraded in step 3)" : " — BUT the pin differs"}` : `UNKNOWN (${h.sha256.slice(0, 16)}…): neither the pin nor the round-10 build`}, upgrade authority ${h.authority === O.toBase58() ? "= the funder (kept, disclosed: our recovery lever)" : `${h.authority ?? "NONE"} != funder`}; code space ${h.codeLen} B; key file ${fs.existsSync(kf) ? "present" : `${kf} MISSING`}`);
    const f = elfOf(p), sz = fs.existsSync(f) ? fs.statSync(f).size : -1, sha = sz >= 0 ? crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex") : "", add = state === "old" ? extendBy(h.codeLen, p) : 0;
    const bufRent = await conn.getMinimumBalanceForRentExemption(37 + LEAN_CODE[p].len), extRent = add ? (await conn.getMinimumBalanceForRentExemption(45 + h.codeLen + add)) - (await conn.getMinimumBalanceForRentExemption(45 + h.codeLen)) : 0;
    if (upg && state === "old") { solNeed.buffers += bufRent; solNeed.extend += extRent; if (bufRent > solNeed.maxBuf) solNeed.maxBuf = bufRent; }
    ck.ok(sz === LEAN_CODE[p].len && sha === LEAN_CODE[p].sha256, `  ${p}: LOCAL ELF ${f} ${sz} B sha256 ${sha} ${sz === LEAN_CODE[p].len && sha === LEAN_CODE[p].sha256 ? "==" : "!="} abi.ts PIN ${LEAN_CODE[p].len} B ${LEAN_CODE[p].sha256}; ON CHAIN ${want.len} B ${h.sha256}${state === "new" ? " == the pin: nothing to do" : state === "old" ? ` = the round-10 build: differs from the pin, to be upgraded in step 3; ${add ? `code space ${h.codeLen} B < ${LEAN_CODE[p].len} B: ExtendProgram by ${add} B first (${sol(extRent)} SOL of rent, kept)` : `fits the ${h.codeLen} B of code space (no ExtendProgram)`}; transient upgrade buffer ${sol(bufRent)} SOL (refunded by the upgrade)` : " UNKNOWN BUILD"}`);
  }
  ck.ok(UPGRADES.length === 1 && UPGRADES[0] === "percolator_vault", `programs whose pin differs from the round-10 build: ${UPGRADES.join(", ") || "none"} (expected: percolator_vault only — anything else is not a migration this script was written for)`);
  // not strict yet: the preflight REPORTS who is there; then it stops before anything is sent
  let { w, s: sc, all: blk } = await gate("the preflight", false);
  const done4 = !!st.steps.newMarkets;
  say("\n[0a the round-10 markets]");
  for (const s of OLD_SYMS) {
    const x = w.markets.get(old.markets[s].market); if (!x) throw new Error(`old ${s} market ${old.markets[s].market} not found on the Dex`);
    const m = x.m, e = old.markets[s];
    const oracleOk = m.oracleAuth.equals(deriveOracleAuth(ADP, new PublicKey(e.adapterCfg))[0]), insOk = m.insuranceAuth?.toBase58() === e.insPool, bufOk = m.bufferAuth?.toBase58() === e.bufPool, rewOk = m.rewardRecipient.equals(deriveRewAuth(RM, new PublicKey(e.rewardCfg))[0]);
    ck.ok(oracleOk && insOk && bufOk && rewOk, `old ${s} ${x.key.toBase58()} (id ${m.marketId}): ${m.statusName}, mark $${U(m.markPrice)}, oracle age ${w.slot - m.lastOracleSlot} slots, oi ${m.oiLong}/${m.oiShort}, IM ${m.imBps} / MM ${m.mmBps}; insurance $${U(m.insurance)} (fronted $${U(m.insFronted)}), buffer $${U(m.buffer ?? 0n)}, reward pot $${U(m.rewardAccrued)}. Authorities: oracleAuth ${oracleOk ? "= its adapter PDA" : "NOT its adapter PDA"}, insuranceAuth ${insOk ? "= its insurance pool" : "NOT the manifest's pool"}, bufferAuth ${bufOk ? "= its buffer pool" : "NOT the manifest's pool"}, rewardRecipient ${rewOk ? "= its reward-module PDA" : "NOT its reward PDA"}`);
    if (!st.steps.closed) ck.ok(m.status === STATUS.ACTIVE, `old ${s}: ACTIVE (the close-out needs live markets)`);
  }
  say(`\n[0b every account of insurance_module ${INSM.toBase58()}, percolator_vault ${PV.toBase58()}, oracle_amm_matcher ${AMM.toBase58()}]`);
  const viewOfPool = (pk: string) => { const i = OLD_POOLS.get(pk), mk = i ? w.markets.get(i.market.toBase58()) : undefined; return i && mk ? { i, view: insPoolView(i.kind, { insurance: mk.m.insurance, insFronted: mk.m.insFronted, buffer: mk.m.buffer ?? 0n }) } : null; };
  let poolCash = 0n, receiptRent = 0n;
  for (const p of sc.pools.filter((x) => x.ours)) {
    const i = OLD_POOLS.get(p.key.toBase58())!, rs = sc.receipts.filter((r) => r.pool.equals(p.key)), sum = rs.reduce((a, r) => a + r.shares, 0n), v = viewOfPool(p.key.toBase58());
    say(`  round-10 ${i.s} ${kindName(i.kind)} pool ${p.key.toBase58()} (${p.size} B, kind ${p.kind}, withdraw delay ${p.delay}): cash $${U(v?.view.insurance ?? 0n)}${i.kind === 0 ? ` + fronted $${U(v?.view.insFronted ?? 0n)}` : ""}; totalShares ${p.totalShares} = receipts ${sum} + ${p.totalShares - sum} dead`);
    for (const r of rs) { const val = v ? insShareValue(r.shares, p.totalShares, v.view).cash : 0n; if (r.ours) { poolCash += val; receiptRent += BigInt(r.lamports); }
      say(`    ${r.ours ? "ours       " : "THIRD PARTY"} receipt ${r.key.toBase58()} owner ${r.owner.toBase58()}: ${r.shares} shares = $${U(val)} cash${r.pending > 0n ? `, ${r.pending} queued until slot ${r.unlock}${w.slot >= r.unlock ? " (MATURED)" : ""}, exit cap $${U(r.cap)}` : ", nothing queued"}`); }
  }
  ck.ok(sc.pools.filter((x) => x.ours).length === OLD_POOLS.size, `the ${OLD_POOLS.size} round-10 pools of the manifest are accounts of the insurance module in the pinned layout (${sc.pools.length} pool(s) and ${sc.receipts.length} receipt(s) of that layout in all, ${sc.pools.length - sc.pools.filter((x) => x.ours).length} of them not of this round: not touched)`);
  for (const v of sc.vaults) {
    const lp = w.pfls.find((x) => x.key.equals(v.portfolio));
    say(`  vault ${v.key.toBase58()}${v.key.equals(OLD_VAULT) ? " (the round-10 LP vault)" : ""}: ${v.size} B${v.legacy ? " (ROUND-10 LAYOUT: frozen by the upgrade)" : ""}, bound to ctx ${v.ctx ? `${short(v.ctx)} (${v.ctxSize} B)` : "none"}, totalShares ${v.totalShares}${v.legacy ? "" : `, totalPendingShares ${v.totalPending}`} (${v.receipts.length} receipt(s)), lockup ${v.lockup}, withdraw delay ${v.delay}, portfolio ${v.portfolio.toBase58()} ${lp ? `NAV $${U(lp.p.capital + lp.p.totalLockedMm)} [${legsStr(w, lp.p)}]` : "(not on this Dex)"}`);
    for (const r of v.receipts) say(`    ${r.ours ? "ours       " : "THIRD PARTY"} vault receipt ${r.key.toBase58()} owner ${r.owner.toBase58()}: ${r.shares} shares, last deposit slot ${r.lastDeposit} (lockup until ${r.lastDeposit + v.lockup}${w.slot >= r.lastDeposit + v.lockup ? ": passed" : ""})${r.pending > 0n ? `, ${r.pending} queued until slot ${r.unlock}, exit cap $${U(r.cap)}` : ", nothing queued"}`);
  }
  for (const c of sc.ctxs) say(`  ${c.cls === "ours" ? "ours       " : c.cls === "dead" ? "dead       " : c.cls === "third" ? "THIRD PARTY" : "UNKNOWN    "} ctx ${c.key.toBase58()} ${c.size} B: LP ${c.lp ? `${c.lp.toBase58()} ${c.lpRow ? `(owner ${short(c.lpRow.p.owner)}, equity $${U(c.lpRow.p.capital + c.lpRow.p.totalLockedMm)}, [${legsStr(w, c.lpRow.p)}])` : "(NOT a portfolio of this Dex)"}` : "none (pinned to the zero key: never quotes)"}${c.key.equals(OLD_CTX) ? "  <- the round-10 ctx (the matcher does not change: it keeps quoting; its LP is the round-10 vault's)" : ""}`);
  ck.ok(sc.unknown.length === 0, `the three programs own, in the layouts of rounds 9 / 10: ${sc.pools.length} pool(s), ${sc.receipts.length} pool receipt(s), ${sc.vaults.length} vault(s) (${sc.vaults.filter((v) => v.legacy).length} of ${OLD.vault} B = frozen by the upgrade, ${sc.vaults.filter((v) => !v.legacy).length} of ${PV_VAULT_SIZE} B), ${sc.pvReceipts.length} vault receipt(s), ${sc.ctxs.length} ctx(s) of ${ORACLE_AMM_CTX_SIZE} B; ${sc.oldLayouts} account(s) of rounds <= 8 (refused by the deployed code already: nothing to do), ${sc.zeroed} never-used zeroed, ${sc.closed} closed${sc.unknown.length ? `, and UNKNOWN: ${sc.unknown.join(", ")}` : ""}`);
  say("\n[0c who is on the Dex]");
  const notes: string[] = [];
  for (const r of w.pfls) {
    const eq = r.p.capital + r.p.totalLockedMm;
    if (!r.ours && eq === 0n && !openLegs(r.p).length) continue;
    say(`  ${r.ours ? "ours       " : r.name === "liquidator" ? "liquidator " : r.p.owner.equals(O) ? "funder      " : "THIRD PARTY"} ${r.key.toBase58()} ${r.name} (owner ${short(r.p.owner)}): capital $${U(r.p.capital)} + locked $${U(r.p.totalLockedMm)}; ${legsStr(w, r.p)}${r.pend !== 0n ? `, unsettled $${U(r.pend)}` : ""}`);
    if (!r.ours && r.name !== "liquidator" && !openLegs(r.p).length) notes.push(`${r.key.toBase58()} (owner ${r.p.owner.toBase58()}) $${U(eq)}`);
  }
  if (notes.length) ck.note(`collateral WITHOUT a leg on ${notes.length} portfolio(s) that are not in the manifest — not a stop: the core program and the Dex are not touched, their owners withdraw whenever they like, this script never names them: ${notes.join("; ")}`);
  const third = blk.filter((b) => b.third), mineLeft = blk.filter((b) => !b.third);
  ck.ok(third.length === 0, `THIRD-PARTY GATE: ${third.length ? `STOP, nothing is sent — ${third.map((b) => b.text).join("; ")}` : `nobody else holds a receipt in the four round-10 pools, a share of a ${OLD.vault} B vault, inventory on the LP of one or a leg on a round-10 market (${w.pfls.filter((r) => !r.ours).length} other portfolio(s), ${w.pfls.filter((r) => r.name === "liquidator").length} of them the liquidator's)`}`);
  say(`  still to do before the upgrade (ours, steps 1-2): ${mineLeft.length ? mineLeft.map((b) => b.text).join("; ") : "nothing"}`);
  const funderUsdc = await tokenBal(fTok), funderSol = await conn.getBalance(O);
  const funder0 = st.funderUsdc0 !== undefined ? BigInt(st.funderUsdc0) : funderUsdc;

  say("\n[0d the money, the waits and the plan]");
  const legs0 = oldLegs(w), lp0 = row(w, OLD_LP), ov = sc.vaults.find((v) => v.key.equals(OLD_VAULT)), ourVaultRc = (ov?.receipts ?? []).filter((r) => r.ours);
  for (const l of legs0) say(`  to close: ${l.r.name} ${l.takerIsLong ? "LONG" : "SHORT"} ${l.qty} ${l.sym} (~$${U(notionalAtMark(l.qty, w.markets.get(l.market.toBase58())!.m.markPrice))})`);
  // the LP must hold exactly the other side of our takers: then closing them leaves it flat
  const lpMatch = OLD_SYMS.every((s) => { const mk = oldKey(s), net = (side: number) => legs0.filter((l) => l.market.equals(mk) && l.takerIsLong === (side === SIDE.LONG)).reduce((a, l) => a + l.qty, 0n); return legQty(lp0.p, mk, SIDE.SHORT) === net(SIDE.LONG) && legQty(lp0.p, mk, SIDE.LONG) === net(SIDE.SHORT); });
  ck.ok(lpMatch || !!st.steps.closed, `the round-10 LP ${OLD_LP.toBase58()} (our vault's) [${legsStr(w, lp0.p)}] holds exactly the other side of our ${OLD_TAKERS.length} position(s): closing them leaves it flat${lpMatch ? "" : " — NOT SO: somebody else trades against the LP (see 0c)"}`);
  const takersEq = OLD_TAKERS.reduce((a, k) => a + equityOf(row(w, k)), 0n), lpEq = equityOf(lp0);
  const vaultShares = ourVaultRc.reduce((a, r) => a + r.shares, 0n), vaultValue = ov && ov.totalShares > 0n ? (vaultShares * lpEq) / ov.totalShares : 0n;
  const closeFees = legs0.reduce((a, l) => { const m = w.markets.get(l.market.toBase58())!.m; return a + (2n * notionalAtMark(l.qty, m.markPrice) * m.tradeFeeBps) / 10_000n; }, 0n);
  const estRecovered = funderUsdc - funder0 + (st.steps.withdrawn ? 0n : poolCash + takersEq + vaultValue - closeFees);
  const targetOf = (recovered: bigint) => (recovered > RESERVE ? ((recovered - RESERVE) / 10n / 10_000n) * 10_000n : 0n);
  // a resumed run keeps the target FIXED (the money is in the new markets by then, not in the wallet)
  const estTarget = st.steps.target ? BigInt(st.steps.target.target) : process.env.TARGET_USD ? parseUsd(process.env.TARGET_USD) : targetOf(estRecovered);
  const ourPoolRc = sc.receipts.filter((r) => r.ours && OLD_POOLS.has(r.pool.toBase58()));
  say(`  comes back: ${ourPoolRc.filter((r) => r.shares > 0n).length} pool receipt(s) (insurance + buffer) $${U(poolCash)} (cash value; a fronted part is not paid) + cross${OLD_CANARY ? " + canary" : ""} $${U(takersEq)} + our vault shares $${U(vaultValue)} (${vaultShares} of ${ov?.totalShares ?? 0n}, LP equity $${U(lpEq)}) - closing fees ~$${U(closeFees)} (2 bps per side, to the old markets' reward pots)${funderUsdc !== funder0 ? ` + already in the wallet $${U(funderUsdc - funder0)}` : ""} = ~$${U(estRecovered)}; plus ${sol(receiptRent + ourVaultRc.reduce((a, r) => a + BigInt(r.lamports), 0n))} SOL of receipt rent`);
  say(`  left behind: the 1,000 dead shares of each of the four round-10 pools and of the round-10 vault (~$0.005), the old markets' reward pots ($${U(OLD_SYMS.reduce((a, s) => a + w.markets.get(old.markets[s].market)!.m.rewardAccrued, 0n))}: trade fees, the reward module's), the rent of the old pools / vault / ctx / markets (none of them has a close instruction)`);
  say(`  NEW per-target size: floor(($${U(estRecovered)} - $${U(SMOKE_USD)} smoke reserve - $${U(CANARY_USD)} new canary) / 10) to the cent = $${U(estTarget)} x 10 = $${U(10n * estTarget)}: insurance receipts x 2, buffer receipts x 2, cross portfolio + vault LP = 6 targets ($${U(6n * estTarget)}); the funder's own $${U(funder0)} USDC is not used${st.steps.target ? " — FIXED in the state file" : process.env.TARGET_USD ? `; TARGET_USD=${process.env.TARGET_USD} overrides` : ". An estimate until step 2 has everything back; step 4 fixes it in the state file"}`);
  say(`  TARGET's anchor: BASELINE = the funder's USDC at the first passing preflight of the executing run (${st.funderUsdc0 !== undefined ? `fixed in the state file: $${U(funder0)}` : `the wallet now: $${U(funderUsdc)}; a --live run stores it as funderUsdc0 in the state file before anything is sent`}). RECOVERED = the wallet after step 2 - BASELINE: whatever the funder holds before the run (incl. USDC sent there for the top-ups) is NOT recovered money and never enters TARGET; the top-ups leave the wallet in step 1 and come back with the collateral in step 2 (net 0). Expected: RECOVERED ~$${U(st.steps.withdrawn ? funderUsdc - funder0 : estRecovered)} -> TARGET $${U(estTarget)}. Between the first --live preflight and step 4's TARGET line the wallet must neither receive nor send USDC from anywhere else: every such dollar would move TARGET by ten cents`);
  const ms0 = await slotMs();
  const oldDelay = [...[...OLD_POOLS.values()].map((p) => p.delay), ov?.delay ?? 0n].reduce((a, x) => (x > a ? x : a), 0n);
  say(`  WAITS at ${ms0.toFixed(0)} ms / slot: (1) the round-10 withdraw queues (four pools and the vault, requested together in step 2 AFTER the close-out): ${oldDelay} slots = ~${((Number(oldDelay) * ms0) / 60_000).toFixed(1)} min (step 2 waits R11_QUEUE_WAIT_S=${QUEUE_WAIT_S} s, else exit 75 and a re-run); (2) the old vault's lockup ${ov?.lockup ?? 0n} slots after our last deposit: ${ourVaultRc.some((r) => w.slot < r.lastDeposit + (ov?.lockup ?? 0n)) ? "NOT yet passed" : "passed"}; (3) the ELF buffers of step 3: ~${UPGRADES.filter((p) => codes[p] === "old").reduce((a, p) => a + Math.ceil(LEAN_CODE[p].len / 1000), 0)} write transactions in all; (4) step 6: the smoke's $1 receipts wait ${INS_DELAY > BUF_DELAY ? INS_DELAY : BUF_DELAY} slots (pools) and ${VAULT_LOCKUP > VAULT_DELAY ? VAULT_LOCKUP : VAULT_DELAY} slots (vault) = ~${((Number([INS_DELAY, BUF_DELAY, VAULT_LOCKUP, VAULT_DELAY].reduce((a, x) => (x > a ? x : a), 0n)) * ms0) / 60_000).toFixed(1)} min, then --finish-smoke`);
  { const rents = await Promise.all([MARKET_SIZE, ADAPTER_CFG_SIZE, REWARD_CFG_SIZE, 165, MODULE_INS_RECEIPT_SIZE, ORACLE_AMM_CTX_SIZE, PORTFOLIO_SIZE, PV_VAULT_SIZE, PV_RECEIPT_SIZE].map((n) => conn.getMinimumBalanceForRentExemption(n)));
    const perMarket = rents[0] + rents[1] + rents[2] + 3 * rents[3] + 2 * rents[4] + 2 * Number(INS_POOL_MIN_RENT_LAMPORTS), newRent = 2 * perMarket + rents[5] + 3 * rents[6] + rents[7] + rents[3] + rents[8], smokeRent = 4 * rents[4] + rents[8];
    const peak = (done4 ? 0 : newRent + smokeRent) + solNeed.extend + solNeed.maxBuf + 50_000_000;
    ck.ok(funderSol > peak, `SOL: the funder holds ${sol(funderSol)}. Needs: ExtendProgram ${sol(solNeed.extend)} (kept) + the ${UPGRADES.filter((p) => codes[p] === "old").length} transient upgrade buffer(s) ${sol(solNeed.buffers)} in all (one at a time, each refunded by its upgrade: ${sol(solNeed.maxBuf)} at the peak) + ${sol(done4 ? 0 : newRent)} of rent for the new accounts (2 markets with adapter cfg, reward cfg, 3 token accounts, 2 pools, 2 receipts; the ctx; the vault state, its portfolio, its fee token account, our receipt; cross and canary portfolios) + ${sol(done4 ? 0 : smokeRent)} for the 5 smoke receipts (returned) + ~0.05 of fees => ~${sol(solNeed.extend + (done4 ? 0 : newRent) + 50_000_000)} SOL spent or locked, ~${sol(peak)} SOL needed at the peak; ${sol(receiptRent)} comes back from the old pool receipts`); }
  let planLev: bigint | null = null;
  if (!done4) {
    say("\n[0e the deploy runbook's own DRY with the environment of step 4 (in ITS dry mode it plans new program ids: ignore its SOL / USDC totals — step 4 runs it on the existing ids and Dex)]");
    const r = spawnSync("npx", ["tsx", `${REPO}/scripts/lean-v2-deploy.ts`], { encoding: "utf8", env: { ...deployEnv(estTarget), V2_REF_MANIFEST: DEVNET ? `${REPO}/lean-mainnet-v7.json` : MANI_PATH, V2_TEST_ABORT_AFTER: "", ...(DEVNET ? { SOLANA_RPC_URL: `https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`, V2_KEY_DIR: `${HOME}/.config/solana/lean-v2` } : {}) }, maxBuffer: 1 << 26, cwd: REPO });
    const lines = `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter((l) => l.trim() && !/npm warn/.test(l));
    for (const l of lines.filter((l) => /^\s*FAIL|PLAN (cross|OracleAmm|PercolatorVault|portfolio (ammLp|userCross)|BTC: CreateMarket|BTC insurance|BTC buffer)|NOTE (CROSS|censorship|AMM entry cap)|V2-DEPLOY|ERR|bands at|market-birth/.test(l))) say(`  | ${l.slice(0, 1500)}`);
    ck.ok(r.status === 0, `lean-v2-deploy.ts DRY (${LEAN_REV}; V2_ROUND=11 IM_BPS=${IM_BPS} MM_BPS=${MM_BPS} PRIZE_LEVERAGE=${LEVERAGE} INSURANCE_AUTH=module INS_WITHDRAW_DELAY_SLOTS=${INS_DELAY} BUFFER_AUTH=module BUFFER_WITHDRAW_DELAY_SLOTS=${BUF_DELAY} VAULT_LOCKUP_SLOTS=${VAULT_LOCKUP} VAULT_WITHDRAW_DELAY_SLOTS=${VAULT_DELAY} AMM_COOLDOWN_SLOTS=${AMM_COOLDOWN} PRIZE_USD=BUFFER_USD=${U(estTarget)}${DEVNET ? "; its DRY always reads mainnet" : ""}) exited ${r.status}`);
    const lv = /against the OracleAmm = (\d+)\.(\d\d)x/.exec(lines.find((l) => /PLAN cross portfolio/.test(l)) ?? "");
    planLev = lv ? BigInt(lv[1]) * 10_000n + BigInt(lv[2]) * 100n : null;
    ck.ok(planLev !== null && planLev >= MIN_CROSS_LEV_BPS, `standing rule, max risk: the planned cross position is ${planLev === null ? "UNREADABLE" : fmtX(planLev)} >= ${fmtX(MIN_CROSS_LEV_BPS)} inside the AMM's entry cap (LP initial margin <= equity / ${AMM_ENTRY_IM_DIV}; single cross vs the AMM; canary $${U(CANARY_USD)}; funding on; maxFrontBps 5000; reward auctions; liquidator with own-winner refresh)`);
  }
  say("\n[0f simulations on the present state (the round-10 vault is read raw; its sims only while it still runs the round-10 build)]");
  const tops: string[] = []; let topNeed = 0n;
  if (legs0.length && !st.steps.closed && codes.percolator_vault === "old") {
    for (const s of OLD_SYMS) await freshenSim(s);
    const tmap = new Map<string, Awaited<ReturnType<typeof topUp>>>();
    for (const k of OLD_TAKERS) { const t = await topUp(w, row(w, k)); tmap.set(k.toBase58(), t); if (t) { tops.push(`${row(w, k).name} $${U(t.need)}`); topNeed += t.need; ck.ok(t.wallet >= topNeed, `step 1 will top up first — ${t.text}${t.wallet >= topNeed ? ` [all top-ups so far $${U(topNeed)}: the wallet covers them with $${U(t.wallet - topNeed)} to spare — if the market widens the gap beyond that before step 1, step 1 STOPS with the missing amount before anything is sent]` : ""}${t.wallet >= t.need && t.wallet < topNeed ? ` — but the top-ups before this one use $${U(topNeed - t.need)} of that wallet: $${U(topNeed - t.wallet)} SHORT in all` : ""}`); } }
    for (const l of legs0) { const c = await closeIxs(l.r.key, l.market, l.takerIsLong, l.qty), t = tmap.get(l.r.key.toBase58()), bare = t ? await simulate(conn, O, c.ixs) : null;
      if (t && t.wallet < t.need) { ck.note(`close ${l.r.name} ${l.takerIsLong ? "LONG" : "SHORT"} ${c.q} ${l.sym}: WITHOUT the top-up it simulates ${bare!.name}; WITH it: not simulated — the wallet cannot fund the $${U(t.need)} yet (the failed check above)`); continue; }
      const r = await simulate(conn, O, [...(t ? t.ixs : []), ...c.ixs]);
      ck.ok(r.ok || r.code === 106 || r.code === 300, `${t ? `[after the top-up of $${U(t.need)} in the same simulated transaction; WITHOUT it: ${bare!.name}] ` : ""}close ${l.r.name} ${l.takerIsLong ? "LONG" : "SHORT"} ${c.q}${c.q < l.qty ? ` (a maxFillQty slice of ${l.qty}: ${Math.ceil(Number(l.qty) / Number(c.q))} fills)` : ""} ${l.sym} reduce-only against the round-10 ctx simulates ${r.name} (${r.cu} CU)${r.ok ? "" : r.code === 106 || r.code === 300 ? " — a stale oracle / Pyth feed only: step 1 cranks before every fill" : ""}`); }
  }
  for (const r of ourPoolRc.filter((x) => x.shares > 0n && x.pending === 0n)) { const i = OLD_POOLS.get(r.pool.toBase58())!;
    const sim = await simulate(conn, O, [insRequestWithdraw(INSM, { market: i.market, receipt: r.key, owner: O, poolCooldownSlots: i.cooldown, poolWithdrawDelaySlots: i.delay, poolKind: i.kind, shares: r.shares })]);
    ck.ok(sim.ok, `our ${i.s} ${kindName(i.kind)} receipt ${r.key.toBase58()} (${r.shares} shares): RequestWithdraw of all simulates ${sim.name} (${sim.cu} CU) — sent only in step 2, after the close-out (the request snapshots the payout cap)`); }
  for (const r of ourVaultRc.filter((x) => x.shares > 0n && x.pending === 0n && codes.percolator_vault === "old")) {
    const rf = [...OLD_TAKERS.flatMap((k) => openLegs(row(w, k).p).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: k }))), ...openLegs(lp0.p).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: OLD_LP }))];
    const sim = await simulate(conn, O, [...rf, pvRequestWithdraw(PV, { vault: OLD_VAULT, receipt: r.key, owner: O, vaultPortfolio: OLD_LP, percolatorProgram: P, openLegMarkets: openLegs(lp0.p).map((l) => l.market), shares: r.shares })]);
    ck.ok(sim.ok || sim.code === 106 || sim.code === 122 || sim.code === 300, `our vault receipt ${r.key.toBase58()} (${r.shares} shares): RequestWithdrawVault of all simulates ${sim.name} — sent only in step 2 with the LP FLAT and settled (queued now, with inventory open, it would cap the payout at today's NAV and strand the close-out's gains with the dead shares)`); }
  await conserve("the preflight (nothing sent)");
  if (!EXEC) {
    ck.note(`not simulated: everything on the NEW 304 B vault (the live-mark deposit, totalPendingShares, the AMM-exit ops 7 / 8) needs the upgraded program — proven on the devnet rehearsal (lean-devnet/${LEAN_REV}/r11/*.txt, lean-devnet/${LEAN_REV}/proof/)`);
    say("\n[PLAN]");
    say(`  1 close: ${tops.length ? `top-up ${tops.join(", ")}; ` : ""}${legs0.map((l) => `${l.r.name} ${l.takerIsLong ? "LONG" : "SHORT"} ${l.qty} ${l.sym}`).join(", ") || "nothing open"} reduce-only against the round-10 ctx; gains realised; the LP ends flat`);
    say(`  2 queue + out: the cross${OLD_CANARY ? " and canary" : ""} collateral; RequestWithdrawVault of ${vaultShares} shares ~$${U(vaultValue)} + RequestWithdraw on ${ourPoolRc.filter((x) => x.shares > 0n).length} pool receipt(s) $${U(poolCash)}; ${oldDelay} slots; WithdrawVault + ${ourPoolRc.filter((x) => x.shares > 0n).length} Withdraws; CloseReceipt x ${ourPoolRc.length} (${sol(receiptRent)} SOL) -> ${fTok.toBase58()}`);
    say(`  3 upgrade in place, gate before and after every buffer: ${UPGRADES.map((p) => `${p} ${codes[p] === "new" ? "(already done)" : `${LEAN_CODE[p].len} B sha256 ${LEAN_CODE[p].sha256.slice(0, 12)}…`}`).join("; ")}. ROLLBACK (only before step 4's first deposit): write-buffer + upgrade of the round-10 ELFs onto the same ids`);
    say(`  4 TARGET ~$${U(estTarget)}: lean-v2-deploy.ts on the same program ids / Dex, V2_ROUND=11: NEW BTC + ETH markets IM ${IM_BPS} / MM ${MM_BPS}, funding cap ${FUND_CAP} bps / 8 h + step ${FUND_STEP}, maxFrontBps 5000, maxMove 5, insurance pools (delay ${INS_DELAY}) and buffer pools (delay ${BUF_DELAY}) with $TARGET on each of the four receipts, a NEW ${PV_VAULT_SIZE} B vault (lockup ${VAULT_LOCKUP}, delay ${VAULT_DELAY}) as the LP of a NEW ${ORACLE_AMM_CTX_SIZE} B ctx (cooldown ${AMM_COOLDOWN}), probe fill, the LP money deposited on the LIVE MARK, cross as planned in 0e; then a NEW canary of $${U(CANARY_USD)}`);
    say(`  5 ${path.basename(NEW_MANI_PATH)} (round 11; the round-10 markets under retiredMarkets, left ACTIVE and empty). OPERATOR then: keepers + liquidator + monitor on the new manifest`);
    say(`  6 smoke on the new markets with $${U(SMOKE_USD)} of the recovered money (returned to the wallet at the end; $4 of it waits in the four pools' queues and $1 in the vault's)`);
    { // the operator's run sheet, with the numbers of THIS state
      const tmp = "${TMPDIR:-/tmp}", oldIdent = crypto.createHash("sha256").update([P.toBase58(), DEX.toBase58(), ...OLD_SYMS.map((s) => old.markets[s].market as string).sort()].join("|")).digest("hex").slice(0, 16);
      const octxB = await acct(conn, OLD_CTX), slotsO = octxB && octxB.length === ORACLE_AMM_CTX_SIZE ? ctxSlots(octxB) : [], fillsN = legs0.reduce((a, l) => { const mx = slotsO.find((x) => x.marketId === w.markets.get(l.market.toBase58())!.m.marketId)?.maxFillQty ?? l.qty; return a + Math.ceil(Number(l.qty) / Number(mx)); }, 0);
      const invCap = slotsO.map((x) => { const mk = [...w.markets.values()].find((v) => v.m.marketId === x.marketId); return mk ? `${mk.sym.replace("old ", "")} ${x.maxInvQty} units (~$${U(notionalAtMark(x.maxInvQty, mk.m.markPrice))})` : ""; }).filter(Boolean).join(", ");
      const todo = UPGRADES.filter((p) => codes[p] === "old"), nBuf = todo.reduce((a, p) => a + Math.ceil(LEAN_CODE[p].len / 1000), 0), qMin = ((Number(oldDelay) * ms0) / 60_000).toFixed(0), sMin = ((Number([INS_DELAY, BUF_DELAY, VAULT_LOCKUP, VAULT_DELAY].reduce((a, x) => (x > a ? x : a), 0n)) * ms0) / 60_000).toFixed(0);
      const cmd = (until: string) => `CONFIRM_MAINNET=yes npx tsx scripts/lean-mainnet-r11-migrate.ts --live${until}`;
      const S = [
        "[OPERATOR STEPS — mainnet round 10 -> round 11]",
        "Two checkouts. A = the checkout whose cron starts the ROUND-10 keepers + liquidator (the round-10 client, master before this branch; leave its code alone until step 9). B = a checkout of the round-11 branch (this script, abi.ts pins " + LEAN_REV + "). EVERY command below runs in B unless it says A. This script reads the round-10 vault (296 B) raw: the operator needs NO round-10 client for the migration itself — A only matters as the home of the running round-10 keepers.",
        "The round-10 keepers + liquidator KEEP RUNNING through steps 1-2 (oracle fresh, the open cross protected; rehearsed on devnet with them running). They are stopped after step 2 and before step 3: the round-10 markets are retired (no keeper afterwards), and the round-10 client must never deposit into the new 304 B vault (it speaks 296 B and knows no live-mark rule).",
        `Keep the funder wallet ${O.toBase58()} QUIET — no USDC in, no USDC out, from anywhere else — from the first --live preflight (step 1's command) until step 4 has printed TARGET: TARGET = (funder USDC after step 2 - BASELINE - reserve) / 10, BASELINE = the wallet at that first passing preflight, both fixed once in the state file; USDC that is in the wallet before (the top-up money) is not counted as recovered (the liquidator's TOPUP_FROM_FUNDER must be off: check  grep -c '^TOPUP_FROM_FUNDER=on' ~/.lean-r5-liquidator.env  prints 0).${tops.length ? ` TOP-UP NEEDED TODAY: ${tops.join(", ")} = $${U(topNeed)} of our own collateral before the close; the wallet holds $${U(funderUsdc)}${funderUsdc < topNeed ? ` — SEND AT LEAST $${U(topNeed - funderUsdc)} MORE USDC TO THE FUNDER BEFORE STEP 1 (better twice that: the gap moves with the market), then run the DRY again` : " (enough)"}. Why: (a position below its initial margin cannot be reduced through the AMM: 107). It comes from the funder's wallet (round 10 has no wallet-owned buffer: the buffer is a pool): the wallet must hold it BEFORE step 1 — the DRY's "step 1 will top up first" lines say whether it does; if not, send the missing USDC to the funder first (that changes the baseline before step 1, not TARGET).` : ""}`,
        "",
        ` 0  PREPARE (no transaction).  ls ${BUILD}/*.so  &&  npm run -s typecheck:scripts  &&  npx tsx scripts/lean-mainnet-r11-migrate.ts        -> must end "R11-MIGRATE DRY: N ok, 0 failed". Read the per-program LOCAL ELF / PIN / ON CHAIN lines, the THIRD-PARTY GATE line and the SOL line (the funder needs ~${sol(solNeed.extend + solNeed.maxBuf + 100_000_000)} SOL free: ${sol(solNeed.extend)} ExtendProgram kept, ${sol(solNeed.maxBuf)} for the largest transient buffer, ~0.04 of new rent, ~0.05 of fees).`,
        ` 1  CLOSE, then QUEUE + WITHDRAW.  ${cmd(" --until=2")}`,
        `      Step 1: ${tops.length ? "the top-up, " : ""}~${fillsN} closing fills with own Pyth cranks (~3-5 min), RefreshLeg of the takers then the LP: the LP is flat with no pending gain, insFronted 0. Step 2: the collateral out, then RequestWithdrawVault + RequestWithdraw on the four pool receipts in one go, and a wait of ${oldDelay} slots = ~${qMin} min (R11_QUEUE_WAIT_S=${QUEUE_WAIT_S} s) before the five withdrawals.`,
        `      The closes are reduce-only fills (TradeWithMatcher mode 1) and nothing else: on a market with an ADL haircut a netted fill (mode 4) is refused 600 while a mode-1 close goes through — a manual close, should one ever be needed, must use mode 1 too. The vault rule, for this and every later migration: LP flat + gains realised FIRST, then RequestWithdrawVault; a request whose shares' live value has grown above its cap is cancelled and queued again, never paid short.`,
        `      EXIT 75 = "WAITING": nothing is wrong, a queue has not matured (or a request was cancelled and queued again because its shares' live value had grown above its cap). Run the SAME command again after the slot it printed. EXIT 0 = "stopped after step 2": everything of ours is out and our pool receipts are closed.`,
        `      RESIDUAL RISK while the flat, funded LP waits out the vault's delay (~${qMin} min): the round-10 ctx cannot be paused (its LP is the vault's PDA) and stays open to anybody who cranks the oracle and posts the Pyth update himself; a stranger's opening fill gives the LP inventory again (bounded by the ctx: maxInvQty ${invCap || "?"}, and 2x the LP's equity). Nothing is lost by that — the LP earns the spread — but (a) our WithdrawVault of ALL shares is then refused (the vault keeps 5x the initial margin of open inventory) and step 2 STOPS, (b) the upgrade gate of step 3 stays shut while a stranger's position is open on a round-10 market. Mitigation: run steps 1-2 back to back at a quiet hour; on that STOP wait for the stranger to close (the round-10 keepers + liquidator are still running; nothing of ours is at risk except the LP's inventory PnL) and run the same command again. This script never forces a third party out.`,
        ` 2  STOP THE ROUND-10 KEEPERS + LIQUIDATOR (cron would restart them: pause first).`,
        `      touch ~/.lean-r5-keepers.pause ~/.lean-r5-liquidator.pause`,
        ...OLD_SYMS.map((s) => `      kill "$(awk '{print $1; exit}' ${tmp}/lean-quote-keeper-${old.markets[s].market}.lock)"      # round-10 ${s} keeper`),
        `      kill "$(awk '{print $1; exit}' ${tmp}/lean-liquidator-${oldIdent}.lock)"      # round-10 liquidator (or the LOCK_FILE of ~/.lean-r5-liquidator.env)`,
        "      (the lock files live in the TMPDIR of the process that started the keepers — cron's; if your shell has another TMPDIR, look in cron's, usually /tmp)",
        "      Check: pgrep -af '_lean-quote-keeper|_lean-liquidator' prints nothing.",
        ` 3  UPGRADE (${todo.length} program(s): ${todo.join(", ") || "none"}; ~${nBuf} buffer-write transactions, ~3-6 min).  ${cmd(" --until=3")}`,
        `      Per program: gate, ${todo.filter((p) => LEAN_CODE[p].len > (codeSpace.get(p) ?? 0)).join(", ") || "no program"} needs ExtendProgram first, write-buffer, buffer == pinned ELF, gate again, ONE Upgrade transaction, on-chain sha256 == abi.ts. core / oracle_adapter / reward_module / insurance_module / oracle_amm_matcher are only verified (== pin). A re-run skips what is done (write-buffer resumes). The CLI's "Buffer: <id>" line must name the key file r11-percolator_vault-upgrade-buffer.json in the key dir (a mismatch STOPs).`,
        `      ROLLBACK BOUNDARIES: before step 3 NO code has changed (steps 1-2 only moved our own money home: to undo, re-open the round with the round-10 client). After step 3 and BEFORE step 4 creates the 304 B vault a rollback = upgrading the round-10 vault ELF (/home/ubuntu/build-tree/${LEAN_REV_OLD}/percolator-lean/build/percolator_vault.so, sha256 ${OLD_CODE.percolator_vault.sha256.slice(0, 12)}…) back onto the same id. From then on it is a ONE-WAY DOOR: a rollback would freeze the new vault and its LP.`,
        ` 4  NEW MARKETS + CANARY + MANIFEST (~5 min).  ${cmd(" --until=5")}`,
        `      Prints TARGET (expected ~$${U(estTarget)}) and fixes it in the state file; creates the markets, pools, vault, ctx, cross, canary; writes ${path.basename(NEW_MANI_PATH)} and marks it round11CompleteAt only when every check of step 5 passed. Interrupted? Run the same command again: TARGET is not recomputed, landed deposits are found on chain and not repeated.`,
        ` 5  START THE NEW KEEPERS + LIQUIDATOR AT ONCE (a market without an oracle update for 9,000 slots = ~${((9000 * ms0) / 60_000).toFixed(0)} min can be wound down by anybody).`,
        `      R5_KEEPERS_PAUSE=/nonexistent scripts/lean-r5-keepers-start.sh        # B: picks ${path.basename(NEW_MANI_PATH)} (scripts/lean-live-manifest.sh: round11CompleteAt), PYTH_SEED_TAG=r11`,
        `      R5_LIQUIDATOR_PAUSE=/nonexistent scripts/lean-r5-liquidator-start.sh  # B: the production liquidator of this branch`,
        "      (the pause files stay: they keep A's cron from starting round-10 processes; the settings files ~/.lean-r5-keepers.env / ~/.lean-r5-liquidator.env are the same; start them with the TMPDIR cron uses)",
        "      Check: scripts/lean-r5-liquidator-start.sh --health  -> exit 0;  tail ~/lean-r5-keeper-btc.out ~/lean-r5-keeper-eth.out ~/lean-r5-liquidator.out",
        ` 6  SMOKE (~${sMin}-${Number(sMin) + 5} min incl. the $1 receipts' queues).  ${cmd("")}`,
        `      If it ends with "$1 smoke receipts are still locked": ${cmd(" --finish-smoke")}   after the slots it printed.`,
        " 7  POST-RUN CHECKS.  npx tsx scripts/_lean-oi-monitor.ts --once   (one line per market + cross + canary on the new manifest; V == SPL)",
        `      npx tsx scripts/lean-round-readme.ts --write      (README round block + trust note from ${path.basename(NEW_MANI_PATH)})`,
        `      ${cmd("")}   is idempotent: a plain re-run must print 0 failed and send nothing.`,
        ` 8  COMMIT in B: ${path.basename(NEW_MANI_PATH)}, ${path.basename(STATE_PATH)}, ${path.basename(NEW_MANI_PATH).replace(/\.json$/, ".canary-state.json")}, README.md; merge the round-11 branch to master (abi.ts pins ${LEAN_REV} == on chain == ${path.basename(NEW_MANI_PATH)} programs.*).`,
        " 9  SWITCH A: git pull in A (round-11 code + the v8 manifest), then  rm ~/.lean-r5-keepers.pause ~/.lean-r5-liquidator.pause  — cron's start scripts are idempotent (per-market lock files): they find the processes of step 5 running and restart them from A when they die.",
        "",
        "ON A STOP (\"gate … failed — STOP\" / \"preflight failed\" / exit 1): nothing was sent in that step. Read the line: a THIRD PARTY (somebody's receipt in a round-10 pool, a share of a 296 B vault, a position on a round-10 market, a leg on the liquidator's takeover portfolio) is never worked around — wait for it to leave or contact its owner; then run the same command again. A failed check after transactions = stop and read; every step is resumable from the state file, never delete it.",
      ];
      for (const l of S) say(l);
    }
    say(`\nR11-MIGRATE DRY: ${ck.pass} ok, ${ck.fails.length} failed — nothing was sent, no file was written`);
    process.exit(ck.fails.length ? 1 : 0);
  }
  if (ck.fails.length) throw new Error(`preflight failed (${ck.fails.length}): nothing was sent`);
  // the baseline of "recovered" is taken once, when a preflight first passes (nothing has been sent before this line)
  if (st.funderUsdc0 === undefined) { st.funderUsdc0 = funderUsdc.toString(); st.startedAt = new Date().toISOString(); saveState(); }
  stopAfter(0);

  // ------------------------------------------------------------------ 1 close our positions against the LP; settle everything
  say("\n[1 top-up where needed, close the canary and the cross against the round-10 ctx, realise the gains: LP flat, no pending gain, no front]");
  if (st.steps.closed) say("  already done (state file)");
  else {
    ({ w, s: sc } = await gate("step 1"));
    if ((await codeState("oracle_amm_matcher")) !== "new" || (await codeState("percolator_vault")) !== "old") throw new Error("step 1 needs oracle_amm_matcher on its (unchanged) pin and percolator_vault on the round-10 build: STOP");
    { let all = 0n; const texts: string[] = []; for (const k of OLD_TAKERS) { const t = await topUp(w, row(w, k)); if (t) { all += t.need; texts.push(t.text); } }
      const have = await tokenBal(fTok); if (all > have) throw new Error(`the top-ups step 1 needs come to $${U(all)}, the funder's wallet holds $${U(have)}: $${U(all - have)} SHORT — send at least that much USDC to ${O.toBase58()} and run again. STOP: nothing was sent. [${texts.join(" | ")}]`); }
    for (const k of OLD_TAKERS) { const t = await topUp(w, row(w, k)); if (!t) continue;
      if (t.wallet < t.need) throw new Error(`${t.text} — STOP: nothing was sent`);
      const sig = await send(`topup.${row(w, k).name}`, t.ixs); st.topups = [...(st.topups ?? []), j({ portfolio: k.toBase58(), usd: t.need, sig })]; saveState();
      ck.ok(true, `${t.text} (${sig})`); w = await world(); }
    // the close-out: the canary, then the cross, one maxFillQty slice per fill, our own Pyth crank when the mark is old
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
          const w2 = await world(), t = await topUp(w2, row(w2, l.r.key), BigInt(fails) * 200n);
          if (t && t.wallet >= t.need) { const sig = await send(`topup.${l.r.name}.${fails}`, t.ixs); st.topups = [...(st.topups ?? []), j({ portfolio: l.r.key.toBase58(), usd: t.need, sig })]; saveState(); say(`    ${t.text} (${sig})`); }
          else if (t) throw new Error(`${t.text} — STOP`);
        }
        await freshen(old, l.sym, true).catch((x) => say(`    (crank ${l.sym}: ${errName(x)})`)); await sleep(1500);
      }
    }
    // gains left pending on flat slots are realised by a RefreshLeg: the takers first (a loser's payment is what
    // backs the LP's gain), then the LP — a vault request made before this would cap the payout below it
    for (const k of [...OLD_TAKERS, OLD_LP]) for (let i = 0; i < 4; i++) {
      const pend = parsePortfolio((await acct(conn, k))!).legs.filter((l) => l.side === SIDE.FLAT && l.posPnl > 0n); if (!pend.length) break;
      await send(`realize.${OURS.get(k.toBase58())}.${i}`, pend.map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: k })));
    }
    w = await world();
    const left = [...OLD_TAKERS, OLD_LP].map((k) => row(w, k)).filter((r) => openLegs(r.p).length || r.p.legs.some((l) => l.posPnl > 0n));
    ck.ok(left.length === 0, `the canary and the cross are closed, the vault's LP is flat with zero pending gain${left.length ? ` — NOT: ${left.map((r) => `${r.name} [${legsStr(w, r.p)}] posPnl ${r.p.legs.reduce((a, l) => a + l.posPnl, 0n)}`).join(", ")}` : `: ${[...OLD_TAKERS, OLD_LP].map((k) => `${row(w, k).name} $${U(row(w, k).p.capital)}`).join(", ")}`}`);
    if (left.length) throw new Error("step 1 did not leave our portfolios flat: STOP (nothing is queued or withdrawn while a position is open)");
    for (const s of OLD_SYMS) { const m = w.markets.get(old.markets[s].market)!.m;
      if (m.insFronted > 0n) ck.note(`old ${s}: insFronted $${U(m.insFronted)} with no open interest of ours left to repay it${m.oiLong + m.oiShort > 0n ? " (somebody else's position may still repay it)" : ": that front is lost to the insurance LPs (a receipt's cash value excludes it)"}`);
      else ck.ok(true, `old ${s}: insFronted $0, insurance $${U(m.insurance)}, buffer $${U(m.buffer ?? 0n)}, oi ${m.oiLong}/${m.oiShort}: nothing pending — a withdraw request now snapshots the full value`); }
    st.steps.closed = { at: new Date().toISOString(), route: "amm" }; saveState();
  }
  await conserve("closing our positions");
  stopAfter(1);

  // ------------------------------------------------------------------ 2 queue everything together, wait, withdraw
  say("\n[2 the takers' collateral; RequestWithdrawVault + RequestWithdraw on our four pool receipts TOGETHER; after the delay WithdrawVault, the four Withdraws, CloseReceipt]");
  if (st.steps.withdrawn) say("  already done (state file)");
  else {
    ({ w, s: sc } = await gate("step 2"));
    if ((await codeState("percolator_vault")) !== "old") throw new Error("percolator_vault is not on the round-10 build: step 2 withdraws through it — STOP");
    for (const k of OLD_TAKERS) {
      const r = row(w, k);
      if (openLegs(r.p).length) throw new Error(`${r.name} ${k.toBase58()} holds [${legsStr(w, r.p)}]: STOP`);
      if (r.p.capital === 0n) continue;
      await send(`withdraw.${r.name}`, [withdrawCollateral(P, VA, { portfolio: r.key, owner: O, destToken: fTok, amount: r.p.capital })]); say(`  ${r.name} ${short(k)}: $${U(r.p.capital)} out`);
    }
    // ---- the state of one of our pool receipts / vault receipts, read fresh
    const poolRc = async (rk: PublicKey) => { const rb = await acct(conn, rk); if (!rb) return null; const rc = parseModuleInsReceipt(rb), i = OLD_POOLS.get(rc.pool.toBase58())!, pool = parseInsPool((await acct(conn, rc.pool))!), m = parseMarket((await acct(conn, i.market))!);
      const view = insPoolView(i.kind, { insurance: m.insurance, insFronted: m.insFronted, buffer: m.buffer ?? 0n }), q = insQueuedWithdrawPayout(pool, rc, rc.shares, view.insurance);
      return { rk, rc, i, pool, m, q, live: insWithdrawPayout(rc.shares, view.insurance, pool.totalShares), base: { market: i.market, owner: O, percolatorProgram: P, poolCooldownSlots: i.cooldown, poolWithdrawDelaySlots: i.delay, poolKind: i.kind }, tag: `${i.s}.${kindName(i.kind)}.${rk.toBase58().slice(0, 6)}` }; };
    const vaultRc = async (rk: PublicKey) => { const rb = await acct(conn, rk); if (!rb || rb.readUInt32LE(0) !== MAGIC_PVREC) return null; const rc = parsePvReceipt(rb), v = parseOldVault((await acct(conn, OLD_VAULT))!), lp = parsePortfolio((await acct(conn, OLD_LP))!);
      return { rk, rc, v, lp, live: pvWithdrawPayout(rc.shares, v.totalShares, lp), capped: pvQueuedPayout(v, rc, rc.shares, lp), ready: rc.lastDepositSlot + v.lockupSlots > rc.withdrawUnlockSlot ? rc.lastDepositSlot + v.lockupSlots : rc.withdrawUnlockSlot, base: { vault: OLD_VAULT, owner: O, vaultPortfolio: OLD_LP, percolatorProgram: P, openLegMarkets: [] as PublicKey[] } }; };
    const lpFlat = async () => { const lp = parsePortfolio((await acct(conn, OLD_LP))!); return !openLegs(lp).length && !lp.legs.some((l) => l.posPnl > 0n); };
    const myPool = sc.receipts.filter((r) => r.ours && OLD_POOLS.has(r.pool.toBase58())).map((r) => r.key), myVault = sc.pvReceipts.filter((r) => r.ours && r.vault.equals(OLD_VAULT)).map((r) => r.key);
    // ---- (a) queue: vault and pools in one go, so the delays overlap. A request that is there already is kept unless
    //      its shares' live value has grown above its cap (then: cancel + request again in one transaction)
    let target = 0n;
    for (const rk of myVault) { const x = await vaultRc(rk); if (!x || x.rc.shares === 0n) continue;
      if (!(await lpFlat())) throw new Error(`the round-10 LP ${OLD_LP.toBase58()} is not flat and settled any more (somebody opened against it): no vault request is made with inventory open — see the operator steps (RESIDUAL RISK); STOP`);
      const stale = x.rc.pendingWithdrawShares > 0n && (x.rc.pendingWithdrawShares !== x.rc.shares || x.live - x.capped > CAP_DUST);
      if (x.v.withdrawDelaySlots > 0n && (x.rc.pendingWithdrawShares === 0n || stale)) {
        const sig = await send(`vault.request.${rk.toBase58().slice(0, 6)}${stale ? ".again" : ""}`, [...(stale ? [pvCancelWithdraw(PV, { vault: OLD_VAULT, receipt: rk, owner: O })] : []), pvRequestWithdraw(PV, { ...x.base, receipt: rk, shares: x.rc.shares })]);
        const y = (await vaultRc(rk))!;
        ck.ok(y.rc.pendingWithdrawShares === x.rc.shares && y.live - y.capped <= CAP_DUST, `vault receipt ${rk.toBase58()}: ${stale ? "CancelWithdrawVault + " : ""}RequestWithdrawVault of all ${x.rc.shares} shares with the LP flat and settled (${sig}): exit cap $${U(y.rc.exitCapPayout)} == the live NAV share $${U(y.live)}, unlock slot ${y.rc.withdrawUnlockSlot} (delay ${x.v.withdrawDelaySlots}), lockup until ${x.rc.lastDepositSlot + x.v.lockupSlots}`);
      } else say(`  vault receipt ${rk.toBase58()}: ${x.rc.pendingWithdrawShares} shares queued already (cap $${U(x.rc.exitCapPayout)}, live $${U(x.live)}), unlock slot ${x.rc.withdrawUnlockSlot}`);
      const y = (await vaultRc(rk))!; if (y.ready > target) target = y.ready; }
    for (const rk of myPool) { const x = await poolRc(rk); if (!x || x.rc.shares === 0n) continue;
      const stale = x.rc.pendingWithdrawShares > 0n && (x.rc.pendingWithdrawShares !== x.rc.shares || x.live - x.q.payout > CAP_DUST);
      if (x.i.delay > 0n && (x.rc.pendingWithdrawShares === 0n || stale)) {
        const sig = await send(`pool.request.${x.tag}${stale ? ".again" : ""}`, [...(stale ? [insCancelWithdraw(INSM, { receipt: rk, owner: O })] : []), insRequestWithdraw(INSM, { ...x.base, receipt: rk, shares: x.rc.shares })]);
        const y = (await poolRc(rk))!;
        ck.ok(y.rc.pendingWithdrawShares === x.rc.shares && y.live - y.q.payout <= CAP_DUST, `${x.i.s} ${kindName(x.i.kind)} receipt ${rk.toBase58()}: ${stale ? "CancelWithdraw + " : ""}RequestWithdraw of all ${x.rc.shares} shares (${sig}): exit cap $${U(y.rc.exitCapPayout)} == the live cash value $${U(y.live)}${x.i.kind === 0 && y.m.insFronted > 0n ? ` (fronted $${U(y.m.insFronted)} is not in it)` : ""}, unlock slot ${y.rc.withdrawUnlockSlot} (delay ${x.i.delay})`);
      } else say(`  ${x.i.s} ${kindName(x.i.kind)} receipt ${rk.toBase58()}: ${x.rc.pendingWithdrawShares} shares queued already (cap $${U(x.rc.exitCapPayout)}, live $${U(x.live)}), unlock slot ${x.rc.withdrawUnlockSlot}`);
      const y = (await poolRc(rk))!; if (y.rc.withdrawUnlockSlot > target) target = y.rc.withdrawUnlockSlot; }
    await conserve("the collateral withdrawals and the withdraw requests");
    // ---- (b) the wait
    if (!(await waitSlot(target, QUEUE_WAIT_S, "the round-10 withdraw queues (vault + four pools)"))) { say(`\nR11-MIGRATE ${MODE.toUpperCase()}: WAITING in step 2 — the requests mature at slot ${target} (now ${await conn.getSlot("confirmed")}). Our shares stay exposed until then. Run this script again after that slot (state ${STATE_PATH}); exit 75`); process.exit(75); }
    // ---- (c) out: each withdrawal is paid exactly what the client predicts; a request whose cap fell behind is queued again
    let again = 0n;
    for (const rk of myVault) { const x = await vaultRc(rk); if (!x || x.rc.shares === 0n) continue;
      if (openLegs(x.lp).length) throw new Error(`the round-10 LP ${OLD_LP.toBase58()} holds inventory again [${openLegs(x.lp).map((l) => `${l.sideName} ${l.rawBasis}`).join(", ")}]: somebody opened against it during the wait. WithdrawVault of all our shares would be refused (5x the initial margin of open inventory stays) and the upgrade gate is shut while that position is open — wait for it to close, then run again (operator steps: RESIDUAL RISK); STOP`);
      if (x.live - x.capped > CAP_DUST) { const sig = await send(`vault.request.${rk.toBase58().slice(0, 6)}.recap`, [pvCancelWithdraw(PV, { vault: OLD_VAULT, receipt: rk, owner: O }), pvRequestWithdraw(PV, { ...x.base, receipt: rk, shares: x.rc.shares })]); const y = (await vaultRc(rk))!; if (y.ready > again) again = y.ready;
        ck.note(`vault receipt ${rk.toBase58()}: the live value $${U(x.live)} had grown above the request's cap $${U(x.capped)} by more than dust — NOT withdrawn short: cancelled and queued again (${sig}), unlock slot ${y.rc.withdrawUnlockSlot}`); continue; }
      const before = await tokenBal(fTok), sig = await send(`vault.withdraw-all.${rk.toBase58().slice(0, 6)}`, [pvWithdraw(PV, VA, { ...x.base, receipt: rk, destToken: fTok, burnShares: x.rc.shares })], [], 900_000);
      const got = (await tokenBal(fTok)) - before, after = await acct(conn, rk), v2 = parseOldVault((await acct(conn, OLD_VAULT))!), lp2 = parsePortfolio((await acct(conn, OLD_LP))!);
      ck.ok(got === x.capped && x.live - got <= CAP_DUST && (!after || after.readUInt32LE(0) !== MAGIC_PVREC), `vault ${OLD_VAULT.toBase58()}: WithdrawVault of ALL ${x.rc.shares} shares paid $${U(got)} == pvQueuedPayout $${U(x.capped)} == the live NAV share $${U(x.live)}${x.live !== got ? ` (- $${U(x.live - got)} of dust)` : ""} (${sig}); the receipt ${rk.toBase58()} is closed (rent back); the vault keeps $${U(lp2.capital + lp2.totalLockedMm)} for its ${v2.totalShares} remaining shares (${DEAD_PV_SHARES} of them dead)`); }
    for (const rk of myPool) { const x = await poolRc(rk); if (!x || x.rc.shares === 0n) continue;
      if (x.live - x.q.payout > CAP_DUST) { const sig = await send(`pool.request.${x.tag}.recap`, [insCancelWithdraw(INSM, { receipt: rk, owner: O }), insRequestWithdraw(INSM, { ...x.base, receipt: rk, shares: x.rc.shares })]); const y = (await poolRc(rk))!; if (y.rc.withdrawUnlockSlot > again) again = y.rc.withdrawUnlockSlot;
        ck.note(`${x.i.s} ${kindName(x.i.kind)} receipt ${rk.toBase58()}: the live value $${U(x.live)} had grown above the request's cap $${U(x.q.payout)} by more than dust — NOT withdrawn short: cancelled and queued again (${sig}), unlock slot ${y.rc.withdrawUnlockSlot}`); continue; }
      const before = await tokenBal(fTok), sig = await send(`pool.withdraw.${x.tag}`, [insWithdraw(INSM, VA, { ...x.base, receipt: rk, destToken: fTok, burnShares: x.rc.shares })]);
      const got = (await tokenBal(fTok)) - before, m2 = parseMarket((await acct(conn, x.i.market))!);
      ck.ok(got > 0n && got === x.q.payout, `${x.i.s} ${kindName(x.i.kind)}: receipt ${rk.toBase58()}: ${x.rc.shares} shares -> $${U(got)} == insQueuedWithdrawPayout $${U(x.q.payout)} (live $${U(x.live)}) (${sig})${x.i.kind === 0 && x.m.insFronted > 0n ? `; NOTE $${U(x.m.insFronted)} of the insurance was fronted and is not paid to a leaving receipt` : ""}; the market keeps ${x.i.kind === 0 ? `insurance $${U(m2.insurance)}` : `buffer $${U(m2.buffer ?? 0n)}`} (the dead shares)`); }
    if (again > 0n) { say(`\nR11-MIGRATE ${MODE.toUpperCase()}: WAITING in step 2 — a request was queued again; it matures at slot ${again}. Run this script again after that slot (state ${STATE_PATH}); exit 75`); process.exit(75); }
    // ---- (d) every receipt of ours on the four pools is closed (rent back)
    const sol0 = await conn.getBalance(O); let nClosed = 0;
    { const empties: PublicKey[] = []; for (const rk of myPool) { const x = await poolRc(rk); if (x && x.rc.shares === 0n) empties.push(rk); else if (x) throw new Error(`receipt ${rk.toBase58()} still holds shares: STOP`); }
      for (let i = 0; i < empties.length; i += 8) await send(`close-receipts.${i}`, empties.slice(i, i + 8).map((rk) => insCloseReceipt(INSM, { receipt: rk, owner: O }))); nClosed = empties.length; }
    ck.ok(true, `CloseReceipt x ${nClosed}: every receipt of the funder on the four round-10 pools is closed (${sol((await conn.getBalance(O)) - sol0)} SOL net of fees back)`);
    w = await world(); sc = await scan(w);
    const stillOurs = blockers(sc, w).filter((b) => !b.third);
    ck.ok(stillOurs.length === 0, `nothing of ours is left in the round-10 pools, vault or markets${stillOurs.length ? ` — NOT: ${stillOurs.map((b) => b.text).join("; ")}` : ""}; the wallet holds $${U(await tokenBal(fTok))} (was $${U(funder0)})`);
    if (ck.fails.length) throw new Error("step 2 is not complete: STOP");
    st.steps.withdrawn = { at: new Date().toISOString(), funderUsdc: (await tokenBal(fTok)).toString() }; saveState();
  }
  await conserve("the withdrawals");
  stopAfter(2);

  // ------------------------------------------------------------------ 3 the in-place upgrades
  say(`\n[3 upgrade in place to the ${LEAN_REV} pins: ${UPGRADES.join(", ")} (the other programs are unchanged)]`);
  const upgradeGate = async (when: string) => {
    const g = await gate(when), bad = g.all.map((b) => b.text);
    for (const s of OLD_SYMS) { const m = g.w.markets.get(old.markets[s].market)!.m; if (m.oiLong !== 0n || m.oiShort !== 0n) bad.push(`old ${s} still has open interest ${m.oiLong}/${m.oiShort}`); }
    const oldV = g.s.vaults.filter((v) => v.legacy);
    for (const v of oldV) if (v.totalShares > DEAD_PV_SHARES) bad.push(`${OLD.vault} B vault ${v.key.toBase58()} holds ${v.totalShares} shares, more than its ${DEAD_PV_SHARES} dead ones`);
    ck.ok(bad.length === 0, `gate right before ${when}: the ${oldV.length} ${OLD.vault} B vault(s) the upgrade freezes hold only dead shares [${oldV.map((v) => v.totalShares).join(", ")}] and their LPs are flat, no receipt of ours is left on the four round-10 pools, the old markets have no open interest, nothing of a third party${bad.length ? ` — STOP: ${bad.join("; ")}` : ""}`);
    if (bad.length) throw new Error(`gate before ${when} failed — STOP before the upgrade: ${bad.join("; ")}`);
  };
  for (const p of LEAN_PROGRAMS.filter((x) => !UPGRADES.includes(x))) { const h = (await programCodeHash(conn, PROG_ID[p], LEAN_CODE[p].len))!; ck.ok(h.sha256 === LEAN_CODE[p].sha256 && h.restZero, `${p} ${PROG_ID[p].toBase58()}: unchanged in round 11, on-chain code == abi.ts LEAN_CODE: not touched`); }
  for (const p of UPGRADES) {
    const id = PROG_ID[p], want = LEAN_CODE[p], cs = await codeState(p);
    if (cs === "new") say(`  ${p}: already the ${LEAN_REV} ELF (on-chain code hash)`);
    else {
      if (cs !== "old") throw new Error(`the deployed ${p} is neither the round-10 build nor the pinned one: STOP`);
      await upgradeGate(`${p}: writing the buffer`);
      const h0 = (await programCodeHash(conn, id, want.len))!, add = extendBy(h0.codeLen, p);
      if (add) {
        await assertCluster(conn, CLUSTER);
        say(`  ${p}: ExtendProgram by ${add} B (code space ${h0.codeLen} B < ${want.len} B) …`);
        const r = spawnSync(SOLANA_CLI, ["program", "extend", id.toBase58(), String(add), "-u", rpcUrl, "-k", FUNDER_KEY], { encoding: "utf8", maxBuffer: 1 << 24 });
        for (const l of `${r.stdout ?? ""}\n${r.stderr ?? ""}`.split("\n").filter((x) => /^(Extended|Error|error)/.test(x))) say(`    ${l}`);
        let h1 = h0; for (let i = 0; i < 20 && (h1 = (await programCodeHash(conn, id, OLD_CODE[p].len))!).codeLen < want.len; i++) await sleep(1500);
        ck.ok(h1.codeLen >= want.len && h1.sha256 === OLD_CODE[p].sha256 && h1.restZero, `${p}: code space ${h0.codeLen} -> ${h1.codeLen} B (>= ${want.len}); the code is still the round-10 build`);
        if (h1.codeLen < want.len) throw new Error(`${p}: ExtendProgram did not take effect: STOP (run again)`);
        st.steps.upgraded[p] = { ...(st.steps.upgraded[p] ?? {}), extendedBy: add }; saveState();
      }
      const buf = keypairFile(bufferKeyFile(p), true).kp, bufRent0 = await conn.getMinimumBalanceForRentExemption(37 + want.len);
      let bs = await bufferState(p, buf.publicKey);
      if (!bs.ok) {
        await assertCluster(conn, CLUSTER);
        say(`  ${p}: writing ${path.basename(elfOf(p))} (${want.len} B) to the buffer ${buf.publicKey.toBase58()} (rent ${sol(bufRent0)} SOL, refunded by the upgrade) …`);
        const r = spawnSync(SOLANA_CLI, ["program", "write-buffer", elfOf(p), "--buffer", bufferKeyFile(p), "--buffer-authority", FUNDER_KEY, "-u", rpcUrl, "-k", FUNDER_KEY], { encoding: "utf8", maxBuffer: 1 << 24 });
        const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
        for (const l of out.split("\n").filter((x) => /^(Buffer|Error|error)/.test(x))) say(`    ${l}`);
        // the CLI names the buffer it wrote: it must be the key of our key file (a mismatch = a stray buffer: STOP)
        const named = /^Buffer:\s*([1-9A-HJ-NP-Za-km-z]{32,44})\s*$/m.exec(out)?.[1];
        if (named && named !== buf.publicKey.toBase58()) throw new Error(`${p}: write-buffer reports Buffer: ${named}, not the key file's ${buf.publicKey.toBase58()}: STOP (close the stray buffer with  solana program close ${named}  and run again)`);
        if (!named) say(`    (write-buffer printed no "Buffer: <id>" line: ${r.status === 0 ? "exit 0" : `exit ${r.status}`}; the buffer account is checked on chain below)`);
        st.steps.upgraded[p] = { ...(st.steps.upgraded[p] ?? {}), bufferWritten: named ?? null }; saveState();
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
      st.steps.upgraded[p] = { ...(st.steps.upgraded[p] ?? {}), at: new Date().toISOString(), sig, from: OLD_CODE[p].sha256, to: want.sha256, buffer: buf.publicKey.toBase58() }; saveState();
    }
    const h = (await programCodeHash(conn, id, want.len))!, bufKf = bufferKeyFile(p), leftover = fs.existsSync(bufKf) ? await conn.getAccountInfo(loadKp(bufKf).publicKey, "confirmed") : null;
    ck.ok(h.sha256 === want.sha256 && h.restZero && h.authority === O.toBase58() && !leftover, `${p} ${id.toBase58()}: on-chain code sha256 ${h.sha256} == abi.ts LEAN_CODE (${want.len} B in ${h.codeLen} B of code space, the rest zero), upgrade authority = the funder, no leftover buffer${st.steps.upgraded[p]?.sig ? ` (${st.steps.upgraded[p].sig})` : ""}`);
    if (ck.fails.length) throw new Error(`the upgrade of ${p} is not verified: STOP`);
  }
  say(`  ROLLBACK is possible ONLY until step 4 creates the ${PV_VAULT_SIZE} B vault (the round-10 ELF of ${UPGRADES.join(" and ")} onto the same id; afterwards a rollback would freeze the new vault and its LP): step 4 is a ONE-WAY DOOR`);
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
      migratedFrom: { manifest: path.basename(MANI_PATH), round: old.round, commit: old.commit, at: new Date().toISOString(), how: `round-10 cross position and canary closed against the vault's ctx, the LP's gains realised, then our vault shares and our four pool receipts (insurance + buffer) queued together and withdrawn after the delay, receipts closed; ${UPGRADES.join(", ")} upgraded IN PLACE to ${LEAN_REV} (${UPGRADES.map((p) => st.steps.upgraded[p]?.sig ?? "earlier").join(", ")}; the 296 B round-10 vault is refused by it from then on), the other five programs unchanged; same program ids, same Dex, same takeover portfolio; NEW markets, NEW insurance and buffer pools, NEW ${PV_VAULT_SIZE} B vault, NEW ${ORACLE_AMM_CTX_SIZE} B OracleAmm ctx, NEW cross and canary portfolios` } };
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
  say("\n[5 new manifest (round 11); verification; the standing rule]");
  ({ w, s: sc } = await gate("step 5", false));
  // FIRST run of this step: the state is exactly as funded and is checked exactly. A RESUMED run (the manifest step is
  // recorded) meets a live round — fronted insurance, a buffer that paid a bankruptcy, other LPs in the vault and the
  // pools, a liquidated canary, a cross that moved — and checks only what cannot change.
  const asFunded = !st.steps.manifest;
  const CROSS = new PublicKey(nm.prizes.userCross), LP = new PublicKey(nm.prizes.ammLp), CTX = new PublicKey(nm.ammVault.ctx);
  const RULE = "admin free but reversible, and max risk positions: no admin key over market rules or users' funds (oracleAuth / insuranceAuth / bufferAuth / rewardRecipient are program-derived addresses, the OracleAmm ctx is ownerless, its LP is an adminless PercolatorVault; insurance LP, buffer LP and vault LP are permissionless). Our recovery levers, disclosed and kept: (1) the program upgrade authority (six programs), (2) our own receipts (insurance pools, buffer pools, the LP vault), each behind its withdraw delay like anybody's. Round 11 changes no rule: it replaces the PercolatorVault code (f55ecf6: a 304 B vault, deposits on the live mark, a permissionless AMM exit / cancel for the vault's LP gated on the queued shares' cash shortfall) and recreates the round on new markets";
  nm.round = 11;
  nm.retiredMarkets ??= Object.fromEntries(OLD_SYMS.map((s) => { const m = w.markets.get(old.markets[s].market)!.m; return [s, { ...old.markets[s], status: m.statusName, retiredAt: new Date().toISOString(), insuranceLeft: m.insurance.toString(), bufferLeft: (m.buffer ?? 0n).toString(), oi: `${m.oiLong}/${m.oiShort}`,
    note: `round-10 market: our cross position and canary closed; our vault shares and our insurance and buffer receipts withdrawn through their queues by the round-11 migration. Its insurance and buffer pools keep working (the insurance module did not change) and hold their dead shares only; its ctx (1,856 B, the unchanged matcher) still quotes but its LP is the 296 B round-10 vault — refused by the upgraded vault program, holding its dead shares' dust — so the AMM's entry cap (609) refuses every opening fill. Left ACTIVE; without an oracle update for 9,000 slots anybody may StartWindDown it (nothing of ours is in it).` }]; }));
  nm.previous ??= { manifest: path.basename(MANI_PATH), round: old.round, ammCtx: old.ammVault?.ctx ?? null, ammLp: old.prizes?.ammLp ?? null, vault: old.ammVault?.vault?.state ?? null, target: old.topup?.perTarget ?? null };
  nm.prizes.retired ??= { userCrossRound10: OLD_CROSS.toBase58(), ammLpRound10: OLD_LP.toBase58(), ...(OLD_CANARY ? { canaryRound10: OLD_CANARY.toBase58() } : {}) };
  nm.prizes.retiredNote ??= "round-10 portfolios, emptied by the round-11 migration (accounts still exist; the LP belongs to the old vault's PDA and holds its dead shares' dust): not prizes any more";
  nm.buffer = { authMode: "module", delaySlots: BUF_DELAY.toString(), note: `Market.bufferAuth of the round-11 markets is the insurance module's BUFFER pool PDA (kind 1, seed "buf_pool"), not a wallet: the buffer is LP shares. Ours are on the receipts markets.<sym>.bufReceipt and leave only through RequestWithdraw + ${BUF_DELAY} slots + Withdraw (paid at most the shares' value when queued). The funder's core op 25 is refused (102). The buffer still pays bad debt while it is there; anybody may deposit next to us.` };
  nm.topup = { perTarget: U(TARGET), targets: 10, totalUsd: U(10n * TARGET), layout: `cross portfolio $${U(BigInt(nm.prizes.cross?.collateral ?? 0))} + vault LP = 6 targets; insurance receipts x 2; buffer receipts x 2` };
  nm.standingRule = RULE;
  nm.standingRuleNote = "Unchanged from rounds 9 / 10: bufferAuth = the module's buffer-pool PDA (our buffer = shares on our receipt, out through the queue); the recovery levers are the upgrade authority and our receipts.";
  writeManifest(NEW_MANI_PATH, nm);
  for (const p of LEAN_PROGRAMS) { const h = (await programCodeHash(conn, new PublicKey(nm.programs[p].id), LEAN_CODE[p].len))!; ck.ok(h.sha256 === LEAN_CODE[p].sha256 && h.restZero && h.authority === O.toBase58() && nm.programs[p].id === old.programs[p].id, `${p} ${nm.programs[p].id}: the same program id as round 10, code == the pinned ${LEAN_REV} ELF${UPGRADES.includes(p) ? " (upgraded in place)" : ""}, upgrade authority = the funder (kept, disclosed)`); }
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
    ck.ok(nctxB.length === ORACLE_AMM_CTX_SIZE && nctx.lpPfl?.equals(LP) === true && l.p.matcherCtx.equals(CTX) && nctx.slots.length === 2 && !CTX.equals(OLD_CTX) && !LP.equals(OLD_LP) && c.p.owner.equals(O) && nctx.cooldownSlots === AMM_COOLDOWN, `new OracleAmm ctx ${CTX.toBase58()} (${nctxB.length} B): ownerless, pinned to the NEW LP portfolio ${LP.toBase58()} (bound to it), market ids ${nctx.allowedMarkets.join(", ")}, maxUtil ${nctx.maxUtilBps} bps, caps ${nctx.slots.map((x) => `${x.maxInvQty}/${x.maxFillQty}`).join(", ")}, exit cooldown ${nctx.cooldownSlots} slots (startable by anybody through the vault's op 7 only while the vault's queued withdrawals are short of cash; exitRequestSlot ${nctx.exitRequestSlot})`);
    ck.ok((!asFunded || legs.every((x) => x.q > 0n && x.lq >= x.q)) && c.p.matcherCtx.equals(PublicKey.default), `CROSS portfolio ${CROSS.toBase58()}: [${legsStr(w, c.p)}] in ONE portfolio, equity $${U(eq)}, notional $${U(N)} = ${fmtX(lev)}; the LP ${short(LP)} holds [${legsStr(w, l.p)}], equity $${U(lpEqN)} = ${fmtX(lpLev)}`);
    { const vi = nm.ammVault.vault, PVP = new PublicKey(vi.program), vState = new PublicKey(vi.state), vB = (await acct(conn, vState))!, v = parsePvVault(vB), rcA = await conn.getAccountInfo(new PublicKey(vi.receipt), "confirmed");
      if (!rcA || Buffer.from(rcA.data).readUInt32LE(0) !== MAGIC_PVREC) ck.ok(!asFunded, `the LP vault ${vi.state}: our receipt ${vi.receipt} is closed (all our shares were withdrawn since); totalShares ${v.totalShares}`);
      else { const rc = parsePvReceipt(Buffer.from(rcA.data));
      const mb = vaultMaxBurn(v, { capital: l.p.capital, totalLockedMm: l.p.totalLockedMm, totalIm: l.p.totalIm }, rc);
      ck.ok(PVP.equals(PV) && vB.length === PV_VAULT_SIZE && (!asFunded || v.totalPendingShares === 0n) && rcA.data.length === PV_RECEIPT_SIZE && l.p.owner.equals(deriveVaultAuthority(PVP, vState)[0]) && v.vaultPortfolio.equals(LP) && v.lockupSlots === VAULT_LOCKUP && v.withdrawDelaySlots === VAULT_DELAY && v.depositCap === 0n && rcA.owner.equals(PVP) && rc.owner.equals(O) && rc.vault.equals(vState) && (asFunded ? rc.shares + DEAD_PV_SHARES === v.totalShares && rc.pendingWithdrawShares === 0n : rc.shares + DEAD_PV_SHARES <= v.totalShares) && !!vi.probe && !vState.equals(OLD_VAULT),
        `the LP is a NEW PercolatorVault ${vi.state} (${vB.length} B, totalPendingShares ${v.totalPendingShares}): no admin, no pause; its PDA ${vi.authority} owns the LP portfolio; lockup ${v.lockupSlots} slots after a receipt's last deposit, withdraw delay ${v.withdrawDelaySlots} slots after RequestWithdrawVault, no deposit cap; our ${rcA.data.length} B receipt ${vi.receipt} (owner = the funder) holds ${rc.shares} of ${v.totalShares} shares (${DEAD_PV_SHARES} dead), ${rc.pendingWithdrawShares === 0n ? "NOTHING queued" : `${rc.pendingWithdrawShares} queued`}; funded after the probe fill ${vi.probe?.sig}; anybody may deposit next to it. With the inventory open at most $${U(mb.freeExcess)} of the $${U(l.p.capital + l.p.totalLockedMm)} NAV could leave (free excess over the initial margin), and only through the queue; request AFTER the inventory is closed (the request snapshots the payout cap)`); } }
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
    ck.ok(!!octx && octx.size === ORACLE_AMM_CTX_SIZE && octx.lp?.equals(OLD_LP) === true && !openLegs(olp.p).length && !!ovault && ovault.legacy && ovault.totalShares <= DEAD_PV_SHARES && ovault.receipts.every((r) => !r.ours || r.shares === 0n), `round-10 leftovers: ctx ${OLD_CTX.toBase58()} (${octx?.size} B; the unchanged matcher still quotes it, but its LP is dust: opening fills fail the entry cap) pinned to the old LP ${OLD_LP.toBase58()} [flat], which holds $${U(olp.p.capital + olp.p.totalLockedMm)} for the ${ovault?.totalShares} remaining shares of the ${ovault?.size} B old vault ${OLD_VAULT.toBase58()} (${DEAD_PV_SHARES} dead; refused by the upgraded vault program)`);
    for (const s of OLD_SYMS) { const m = w.markets.get(old.markets[s].market)!.m; ck.ok(m.oiLong === 0n && m.oiShort === 0n, `old ${s} ${old.markets[s].market}: ${m.statusName}, insurance $${U(m.insurance)} and buffer $${U(m.buffer ?? 0n)} (the pools' dead shares${ACCEPT_THIRD_POOL ? " and whatever third parties left there" : ""}), oi ${m.oiLong}/${m.oiShort}`); }
    const left = blockers(sc, w);
    ck.ok(left.length === 0 || !asFunded, `nothing of ours or of anybody sits on what this migration abandoned or the upgrade froze${left.length ? ` — ${left.map((b) => b.text).join("; ")}` : ""}; third-party portfolios were never named in any transaction of this migration`);
  }
  { const c = await conserve("the migration"); nm = readManifest(NEW_MANI_PATH); nm.verifiedAt = new Date().toISOString(); nm.conservation = c.line;
    nm.signatures = { ...(nm.signatures ?? {}), ...Object.fromEntries(Object.entries(st.signatures).filter(([k]) => !k.startsWith("smoke.")).map(([k, v]) => [`r11.${k}`, v])) };
    // round11CompleteAt is what the start scripts / monitor look for (scripts/lean-live-manifest.sh): only a verified round
    if (!ck.fails.length) nm.round11CompleteAt ??= new Date().toISOString();
    writeManifest(NEW_MANI_PATH, nm); if (!ck.fails.length) { st.steps.manifest ??= { at: new Date().toISOString() }; saveState(); } }
  if (ck.fails.length) throw new Error(`step 5: ${ck.fails.length} check(s) failed — ${path.basename(NEW_MANI_PATH)} is NOT marked complete (the start scripts keep the old manifest)`);
  say(`  OPERATOR NOW — the new markets have NO keeper and NO liquidator until this is done, and a market whose oracle is not updated for 9,000 slots (~60 min) can be wound down by anybody: run scripts/lean-r5-keepers-start.sh and scripts/lean-r5-liquidator-start.sh (cron does, every 5 minutes): they now pick ${path.basename(NEW_MANI_PATH)} (scripts/lean-live-manifest.sh: round11CompleteAt) — two keepers and one liquidator over the new markets. The smoke below waits ${SMOKE_WAIT_S} s for them`);
  stopAfter(5);

  // ------------------------------------------------------------------ 6 smoke on the new markets
  say("\n[6 smoke on the new markets (tiny, our own money, everything closed again)]");
  await gate("step 6", false);
  await smoke({ mani: nm, syms: NEW_SYMS, ctx: CTX, lp: LP, cross: CROSS, taker: OLD_CROSS, takerName: "userCross (round 10, retired)" });
  const queueDone = (await finishQueue(nm, NEW_SYMS, QUEUE_WAIT_S)) && (await finishVault(nm, QUEUE_WAIT_S));
  { const c = await conserve("the smoke (end)"); nm = readManifest(NEW_MANI_PATH);
    if (!ck.fails.length) { nm.smoke = { at: new Date().toISOString(), conservation: c.line, queueFinished: queueDone, checks: st.smoke }; nm.signatures = { ...(nm.signatures ?? {}), ...Object.fromEntries(Object.entries(st.signatures).filter(([k]) => k.startsWith("smoke.")).map(([k, v]) => [`r11.${k}`, v])) }; writeManifest(NEW_MANI_PATH, nm); st.steps.smoke = { at: new Date().toISOString(), queueFinished: queueDone }; saveState(); } }
  say(`\nR11-MIGRATE ${MODE.toUpperCase()}: ${ck.pass} ok, ${ck.fails.length} failed -> ${NEW_MANI_PATH} (state ${STATE_PATH}); TARGET $${U(TARGET)}`);
  say(`OPERATOR: (1) ${queueDone ? "the five $1 smoke receipts (four pools, the vault) are withdrawn and closed" : `$1 smoke receipts are still locked: run this script again with --finish-smoke after their unlock slots (pools ${allPools(nm, NEW_SYMS).map((x) => st.smoke[`${x.tag}.queue`]?.unlockSlot ?? "?").join(", ")}; vault ${st.smoke["vault.queue"]?.unlockSlot ?? "?"})`}; (2) restart the monitor (scripts/_lean-oi-monitor.ts picks ${path.basename(NEW_MANI_PATH)}); (3) the round-10 markets stay ACTIVE and empty until somebody winds them down; (4) the README of the round`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error(maskSecrets(`R11-MIGRATE ERR ${String((e as Error)?.stack ?? e)}`).slice(0, 2400)); process.exit(1); });

/** DRY helper: the simulation of a close needs a fresh mark; the DRY never cranks, it only says so */
async function freshenSim(s: string) {
  const m = parseMarket((await acct(conn, oldKey(s)))!), age = BigInt(await conn.getSlot("confirmed")) - m.lastOracleSlot;
  if (age > 150n) say(`  (old ${s}: oracle age ${age} slots — ${EXEC ? "step 1 cranks it" : "the DRY sends nothing, a close simulation may answer 106 / 300"})`);
}
/** the environment of the deploy runbook for the new round (also used for its DRY) */
function deployEnv(target: bigint, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...process.env, V2_KEY_DIR: KEY_DIR, V2_BUILD_DIR: BUILD, V2_NO_MINT: "1", V2_ROUND: "11", PRIZE_USD: U(target), BUFFER_USD: U(target), INSURANCE_AUTH: "module", INS_COOLDOWN_SLOTS: "0", INS_WITHDRAW_DELAY_SLOTS: INS_DELAY.toString(),
    BUFFER_AUTH: "module", BUFFER_WITHDRAW_DELAY_SLOTS: BUF_DELAY.toString(), VAULT_LOCKUP_SLOTS: VAULT_LOCKUP.toString(), VAULT_WITHDRAW_DELAY_SLOTS: VAULT_DELAY.toString(), AMM_COOLDOWN_SLOTS: AMM_COOLDOWN.toString(),
    VAULT_PROBE_USD: process.env.VAULT_PROBE_USD ?? "20", MAX_FRONT_BPS: "5000", MAX_MOVE_BPS: "5", IM_BPS, MM_BPS, LIQ_LAYOUT: "shared", PRIZE_LEVERAGE: LEVERAGE, FUND_CAP_8H_BPS: FUND_CAP, FUND_BPS_PER_STEP: FUND_STEP, SOLANA_RPC_URL: rpcUrl, ...extra };
}

