/** ROUND 15 -> ROUND 16: move the live bounty onto the build abi.ts pins (LEAN_REV / LEAN_CODE: percolator-lean 85709e4).
 *  The program SOURCE is round 15's (a653dcf) plus ONE vault change, percolator-lean #194 (14c4c52; 85709e4 adds the #198
 *  proof rows only): PercolatorVault Op 9 SettleMaturedWithdrawVault — PERMISSIONLESS settlement of a MATURED queued vault
 *  withdrawal (the whole request, after lockup + withdrawUnlockSlot), paid only to the request owner's own USDC token
 *  account, payout <= min(live, exitCapPayout). A departed LP's dust request can therefore no longer pin op 8
 *  CancelVaultAmmExit (which still needs totalPendingShares == 0: #189 unchanged). Built strict-certified (--certify-strict)
 *  at 85709e4; the ELFs are frozen read-only in /home/ubuntu/build-tree/frozen-85709e4 (the default R16_BUILD_DIR).
 *  percolator (core), oracle_adapter, reward_module, insurance_module and oracle_amm_matcher are BYTE-IDENTICAL to round
 *  15's ELFs; only percolator_vault differs (69,120 B, abffc019…). ABI / account layouts / every other error code are unchanged.
 *  Round 15's six programs are IMMUTABLE (upgrade authority burned 2026-12-16): nothing is upgraded in place. Round 16 runs
 *  on SIX NEW PROGRAM IDS (core, oracle_adapter, insurance_module, reward_module, oracle_amm_matcher, percolator_vault —
 *  governance / incentives stay devnet-only; the five unchanged ELFs are deployed again on new ids so they bind to the
 *  new core of their own) and a NEW Dex. The round-15 programs keep working after the migration: the exits of anybody
 *  who is still there (none, the preflight STOPS otherwise) stay open, only the keepers move.
 *  The close-out of round 15 (steps 0, 2, 3) is the code the round-15 migration proved on a burned round-15 deployment
 *  (lean-devnet/r15-rehearsal-a653dcf, R15_EXIT_PROOF): user-signed / permissionless instructions only (no admin key
 *  exists); the round-15 pool Withdraw carries minPayout = the prediction; the vault exit runs with the LP flat and is
 *  our own signed WithdrawVault (op 3). The ROUND-15 VAULT HAS NO OP 9 (a5dd64b bytes: 123): this script never sends op 7,
 *  op 8 or op 9 to the round-15 vault — one queued vault share of anybody keeps its op 8 refused (515) forever (#194 on
 *  the old bytes) and therefore cannot block this wind-down; the preflight reports the round-15 vault's
 *  totalPendingShares split into ours and FOREIGN and the ctx's exit state, and a foreign queued share is a STOP like
 *  any foreign share (only its owner can clear it on the old bytes).
 *  Smoke: round 15's unchanged (the op 8 row is unchanged: op 8 still 515 while anything is queued) plus TWO #194 rows on
 *  the NEW vault, simulate-only: op 9 on the smoke's queued $1 receipt before its unlock is refused (501 / 514), and op 9
 *  on that matured receipt (no owner signature) simulates OK — the smoke then withdraws the receipt with the owner's op 3
 *  as before. The #194 scenarios themselves (the dust repro, the refusals, the payout cap, the #189 bundle with op 9, the
 *  keeper earns nothing; the round-15 bytes as control) are proven on the devnet rehearsal
 *  (lean-devnet/r16-rehearsal-85709e4, op9.ts).
 *
 *    npx tsx scripts/lean-mainnet-r16-migrate.ts                DRY (default): the MAINNET plan against the live state
 *                                                               (lean-mainnet-v12.json). Reads and simulates only.
 *    R16_MANIFEST=<devnet mirror> R16_NEW_MANIFEST=<out> R16_KEY_DIR=<new keys> npx tsx scripts/lean-mainnet-r16-migrate.ts --devnet
 *    CONFIRM_MAINNET=yes npx tsx scripts/lean-mainnet-r16-migrate.ts --live                MAINNET
 *    --until=N        stop (exit 0) after step N (0..6)
 *    --finish-smoke   only the end of step 6: withdraw the $1 smoke receipts once their requests have matured, close them
 *  Exit codes: 0 done / stopped by --until; 1 a check failed or an error; 75 step 3 is WAITING for a withdraw queue.
 *
 *  Steps (recorded in the state file; every step also looks at the chain and skips what is done: a stopped run is
 *  resumed by running it again). V == SPL == C + I + R + F + B is checked after every step on the round-15 Dex, and on
 *  the new Dex once it exists. Signs with the funder key only, for portfolios / receipts that are the funder's; never
 *  names anybody else's portfolio (the round-15 LP belongs to our vault's PDA: named, never signed for).
 *    0 preflight   the round-15 programs (code == what lean-mainnet-v12.json records, authority burned), the six NEW
 *                  program key files / local ELFs (== abi.ts pins) / on-chain state, EVERY account of the round-15
 *                  insurance_module / percolator_vault / oracle_amm_matcher classified, every portfolio on the round-15
 *                  Dex, the money, the plan (incl. the deploy runbook's own DRY), SOL (six deploys), the waits,
 *                  simulations. A THIRD PARTY with funds on anything this migration winds down = STOP, nothing sent.
 *    1 deploy      the six NEW programs from the pinned ELFs (solana program deploy, a persisted --buffer key per program
 *                  so an interrupted deploy resumes): upgrade authority = the funder (KEPT, never burned here), on-chain
 *                  sha256 == abi.ts LEAN_CODE, no leftover buffer. Needs SOL only: a failure leaves round 15 untouched.
 *    2 close       a taker under its initial margin is topped up from the WALLET first (else 107), then the canary and
 *                  the cross are closed reduce-only (mode 1) against the round-15 ctx in maxFillQty slices (own Pyth
 *                  crank when the mark is older than 25 slots), pending gains realised with RefreshLeg (takers first, then
 *                  the LP): the LP ends flat with zero posPnl. NOTHING is queued before this point.
 *    3 queue+out   the takers' collateral; then IN ONE GO RequestWithdrawVault of our vault shares and RequestWithdraw on
 *                  our four pool receipts; wait (R16_QUEUE_WAIT_S, else exit 75); WithdrawVault (== pvQueuedPayout) and the
 *                  four Withdraws (== insQueuedWithdrawPayout), CloseReceipt. A request whose live value grew above its
 *                  cap by more than dust is cancelled and queued again instead of being paid short.
 *    4 new round   TARGET = floor((recovered - smoke reserve - canary - new liquidator portfolio) / 10) to the cent, FIXED
 *                  in the state file. scripts/lean-v2-deploy.ts on the NEW program ids (step 1) with a NEW Dex,
 *                  V2_ROUND=16: BTC + ETH, IM 500 / MM 250, maxMove 5, funding cap 5 bps / 8 h step 1, maxFrontBps 5000,
 *                  insurance AND buffer module pools (withdraw delay), $TARGET on each of the four receipts, a NEW vault
 *                  (lockup + delay) as the LP of a NEW ctx (cooldown), probe fill, the LP money on the live mark with
 *                  spotAlign, cross at the IM limit inside the AMM's entry cap (cross + LP = 6 x TARGET), the shared
 *                  liquidator takeover portfolio; then scripts/lean-canary.ts.
 *    5 manifest    R16_NEW_MANIFEST (lean-mainnet-v13.json): round 16, round 15 under `retiredMarkets` / `previous`,
 *                  round16CompleteAt once every check passed.
 *    6 smoke       tiny, our own money, a fresh smoke taker on the new Dex: an OracleAmm fill opened and closed on both
 *                  markets; the taker as a cross (long BTC + short ETH) withdraws part of its collateral with both legs
 *                  open (SENT once; the wallet gets exactly the amount), then closed; RefreshLeg of both cross legs in one tx; the funder's core op 25 / op 9 refused 102; per pool
 *                  of BOTH kinds $1 on a fresh receipt with minShares (510 for one more), the queue codes (511 / 513 /
 *                  514), a ONE-TX deposit -> request -> withdraw refused (513); after the delay Withdraw + CloseReceipt;
 *                  vault: a deposit without the same-slot crank refused (106 / 122), $1 on the live mark with spotAlign,
 *                  the one-tx deposit -> withdraw refused (501 / 512), withdraw early refused, RequestWithdrawVault,
 *                  totalPendingShares invariant, the AMM-exit gate simulated (512 / 517 / 608), after delay + lockup
 *                  WithdrawVault (live mark + spotAlign); the entry cap (609 / 602); an opening fill against the OLD ctx
 *                  refused; FLASH-STYLE one-tx checks: deposit -> open -> close -> withdraw of the borrowed amount SENT on
 *                  the smoke taker, and deposit -> Liquidate mode 1 of the (healthy) canary -> withdraw SIMULATED (116
 *                  positionHealthy: the route and the accounts are right; the positive path on these ELFs is
 *                  lean-devnet/r16-rehearsal-85709e4/flash); #194: op 9 (permissionless, no owner signature) on the
 *                  smoke's queued vault receipt simulates 501 / 514 before its unlock and OK once matured (simulate
 *                  only; the receipt is withdrawn by its owner's op 3); keepers + liquidator seen on the new manifest; funding.
 *  NOT done here: no keeper, liquidator or monitor is stopped or started (the DRY prints the operator steps).
 *
 *  Third-party rule. STOP (nothing sent) on: a receipt with shares of another owner in one of the four round-15 pools
 *  (R16_ACCEPT_THIRD_POOL_RECEIPTS=yes goes on: the module is immutable and the receipt keeps working, but the market
 *  loses its keepers), shares of another owner in the round-15 vault, a leg on any portfolio that is not ours on the
 *  round-15 Dex (the liquidator's takeover portfolio included), an account of the three programs this script does not
 *  understand. NOT a stop: collateral without a leg (its owner withdraws it whenever: the core is untouched).
 *  R16_EXIT_PROOF=yes (devnet, or mainnet to end round 16): steps 0, 2, 3 on a ROUND-16 manifest (after its upgrade keys were burned): the
 *  burn-verifiable proof that every round-16 fund type of ours exits with user signatures only.
 *
 *  Env: R16_MANIFEST, R16_NEW_MANIFEST, R16_KEY_DIR (NEW program keys; never the round-15 key dir), R16_STATE, R16_BUILD_DIR,
 *  R16_IM_BPS (500), R16_MM_BPS (250), R16_LEVERAGE (max), R16_INS_COOLDOWN_SLOTS (0), R16_INS_DELAY_SLOTS (2800),
 *  R16_BUF_DELAY_SLOTS (2800), R16_VAULT_LOCKUP_SLOTS (2800), R16_VAULT_DELAY_SLOTS (2800), R16_AMM_COOLDOWN_SLOTS (2800) —
 *  the last five are refused at 0 in every mode — R16_SMOKE_USD (15), R16_CANARY_USD (10), R16_LIQ_USD (80),
 *  R16_SMOKE_WAIT_S (420), R16_QUEUE_WAIT_S (1500), R16_LIQ_HEALTH, R16_ACCEPT_THIRD_POOL_RECEIPTS, R16_TOPUP_CUSHION_BPS (300),
 *  R16_CAP_DUST (1000 atoms), R16_CU_PRICE (micro-lamports for the program deploys), TARGET_USD, FUND_CAP_8H_BPS,
 *  FUND_BPS_PER_STEP, SOLANA_CLI, SOLANA_RPC_URL, LIQUIDATOR_KEYPAIR. No secret is printed. */
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  LEAN_CODE, LEAN_PROGRAMS, LEAN_REV, assertCluster, maskSecrets, manifestAbi, TRADE_MODE, SIDE, STATUS, MARKET_SIZE, ADAPTER_CFG_SIZE, REWARD_CFG_SIZE_PINNED, PORTFOLIO_SIZE, ORACLE_AMM_CTX_SIZE,
  INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, MAGIC_INS_POOL, MAGIC_INS_RECEIPT, DEAD_INS_SHARES, INS_POOL_MIN_RENT_LAMPORTS,
  refreshLeg, clearDeadLeg, appendLegMarkets, withLegRefresh, initDex, withdrawCollateral, depositCollateral, withdrawBuffer, withdrawInsurance, snapshotDex, deriveDexVault, deriveOracleAuth, deriveRewAuth, initPortfolio, liquidate,
  deriveInsPool, insWithdraw, insDeposit, insRequestWithdraw, insCloseReceipt, parseInsPool, parseModuleInsReceipt, insShareValue, insDepositMint, insPoolView, insQueuedWithdrawProblem, insQueuedWithdrawPayout, insWithdrawPayout,
  PV_VAULT_SIZE, PV_RECEIPT_SIZE, DEAD_PV_SHARES, deriveVaultAuthority, pvDeposit, pvWithdraw, pvRequestWithdraw, parsePvVault, parsePvReceipt, pvWithdrawProblem, pvWithdrawPayout, pvQueuedPayout, vaultMaxBurn, pvDepositMint,
  pvLiveMarkIxs, pvAmmExitGate, pvRequestVaultAmmExit, pvCancelVaultAmmExit, pvSettleMaturedWithdraw, pvSettlePayout, pvSettleProblem,
  parseMarket, parsePortfolio, parseOracleAmmCtx, parseAdapterConfig, oracleAmmTradeFresh, marketState, portfolioState, unsettledPnl, notionalAtMark, oracleFundingNetE6, adverseMoves, fmtX, fmtPct, fmtMove,
  type ClusterName, type VaultAccounts, type Portfolio, type Market, type MktState, type LeanProgram, type InsPoolKind,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, sendNoPreflight, acct, readManifest, writeManifest, keypairFile, Checks, conservation, programCodeHash, parseUsd, sleep, errName, customCode, pythCranker, simulate as simulateOnce } from "./_lean-lib.js";
import { insCancelWithdraw, pvCancelWithdraw, MAGIC_PVREC, MAGIC_PVAULT, AmmOff, AMM_ENTRY_IM_DIV } from "../src/lean/index.js";
const simulate: typeof simulateOnce = async (...a) => { let r = await simulateOnce(...a); for (let i = 0; i < 4 && /BlockhashNotFound/.test(r.name); i++) { await sleep(800); r = await simulateOnce(...a); } return r; };

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const LIVE = argv.includes("--live"), DEVNET = argv.includes("--devnet"), FINISH = argv.includes("--finish-smoke");
/** --multileg-only (--devnet only): the smoke's funding (a), multi-leg withdraw (b3) and defund (h) on R16_MANIFEST's own
 *  deployment (any devnet bed of the pinned ELFs with a cross-amm layout), nothing else; R16_KEY_DIR / R16_STATE fresh */
const MULTILEG = argv.includes("--multileg-only");
const LAST = 6;
const UNTIL = Number(argv.find((a) => a.startsWith("--until="))?.slice(8) ?? String(LAST));
for (const a of argv) if (!["--live", "--devnet", "--finish-smoke", "--multileg-only"].includes(a) && !a.startsWith("--until=")) throw new Error(`unknown argument ${a}`);
if (!Number.isInteger(UNTIL) || UNTIL < 0 || UNTIL > LAST) throw new Error(`--until must be 0..${LAST}`);
if (LIVE && DEVNET) throw new Error("pass either --devnet or --live");
const MODE: "dry" | "devnet" | "live" = LIVE ? "live" : DEVNET ? "devnet" : "dry";
const EXEC = MODE !== "dry";
if (FINISH && !EXEC) throw new Error("--finish-smoke needs --devnet or --live");
if (MULTILEG && !DEVNET) throw new Error("--multileg-only is a --devnet check");
const CLUSTER: ClusterName = DEVNET ? "devnet" : "mainnet";
if (LIVE && process.env.CONFIRM_MAINNET !== "yes") throw new Error("--live sends MAINNET transactions: set CONFIRM_MAINNET=yes");
/** the burn-verifiable exit proof: the close-out of THIS script run on a round-16 manifest (devnet only, steps 0-3) */
const EXIT_PROOF = process.env.R16_EXIT_PROOF === "yes";
if (EXIT_PROOF && UNTIL > 3) throw new Error("R16_EXIT_PROOF=yes is steps 0-3 only (--until=3 or less)");
if (EXIT_PROOF && !DEVNET && (!process.env.R16_MANIFEST || !process.env.R16_STATE)) throw new Error("R16_EXIT_PROOF=yes on mainnet closes round 16: it needs R16_MANIFEST (lean-mainnet-v13.json) and R16_STATE (a file of its own)");
if (DEVNET && (!process.env.R16_MANIFEST || !process.env.R16_KEY_DIR || !process.env.R16_NEW_MANIFEST)) throw new Error("--devnet needs R16_MANIFEST (the mirror's manifest), R16_KEY_DIR (the NEW program keys) and R16_NEW_MANIFEST");
const MANI_PATH = path.resolve(process.env.R16_MANIFEST ?? `${REPO}/lean-mainnet-v12.json`);
const NEW_MANI_PATH = path.resolve(process.env.R16_NEW_MANIFEST ?? `${REPO}/lean-mainnet-v13.json`);
const KEY_DIR = process.env.R16_KEY_DIR ?? `${HOME}/.config/solana/lean-v2-${LEAN_REV}`;
const STATE_PATH = process.env.R16_STATE ?? NEW_MANI_PATH.replace(/\.json$/, ".migrate-state.json");
if (NEW_MANI_PATH === MANI_PATH) throw new Error("R16_NEW_MANIFEST must not be the round-15 manifest (it is never rewritten)");
const BUILD = process.env.R16_BUILD_DIR ?? process.env.V2_BUILD_DIR ?? `/home/ubuntu/build-tree/frozen-${LEAN_REV}`;
const SOLANA_CLI = process.env.SOLANA_CLI ?? `${HOME}/.local/agave-latest/bin/solana`;
const rpcUrl = process.env.SOLANA_RPC_URL ?? `https://${CLUSTER}.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = makeConn(rpcUrl);
const FUNDER_KEY = `${HOME}/.config/solana/id.json`;
const funder = loadKp(FUNDER_KEY), O = funder.publicKey;
const IM_BPS = process.env.R16_IM_BPS ?? "500", MM_BPS = process.env.R16_MM_BPS ?? "250", LEVERAGE = process.env.R16_LEVERAGE ?? "max";
const FUND_CAP = process.env.FUND_CAP_8H_BPS ?? "5", FUND_STEP = process.env.FUND_BPS_PER_STEP ?? "1";
const INS_COOLDOWN = BigInt(process.env.R16_INS_COOLDOWN_SLOTS ?? "0");
const INS_DELAY = BigInt(process.env.R16_INS_DELAY_SLOTS ?? "2800"), BUF_DELAY = BigInt(process.env.R16_BUF_DELAY_SLOTS ?? "2800");
const VAULT_LOCKUP = BigInt(process.env.R16_VAULT_LOCKUP_SLOTS ?? "2800"), VAULT_DELAY = BigInt(process.env.R16_VAULT_DELAY_SLOTS ?? "2800"), AMM_COOLDOWN = BigInt(process.env.R16_AMM_COOLDOWN_SLOTS ?? "2800");
// a pool / vault without a delay lets one transaction deposit, act and withdraw again (the flash-loan gate F2): never zero
for (const [n, v] of [["R16_INS_DELAY_SLOTS", INS_DELAY], ["R16_BUF_DELAY_SLOTS", BUF_DELAY], ["R16_VAULT_LOCKUP_SLOTS", VAULT_LOCKUP], ["R16_VAULT_DELAY_SLOTS", VAULT_DELAY], ["R16_AMM_COOLDOWN_SLOTS", AMM_COOLDOWN]] as const)
  if (v <= 0n) throw new Error(`${n} must be > 0 in every mode (a zero delay allows an atomic deposit -> withdraw round trip)`);
const SMOKE_USD = parseUsd(process.env.R16_SMOKE_USD ?? "15"), CANARY_USD = parseUsd(process.env.R16_CANARY_USD ?? "10"), LIQ_USD = parseUsd(process.env.R16_LIQ_USD ?? "80");
const RESERVE = SMOKE_USD + CANARY_USD + LIQ_USD;
const SMOKE_WAIT_S = Number(process.env.R16_SMOKE_WAIT_S ?? "420"), QUEUE_WAIT_S = Number(process.env.R16_QUEUE_WAIT_S ?? "1500");
const TOPUP_CUSHION_BPS = BigInt(process.env.R16_TOPUP_CUSHION_BPS ?? "300");
const CAP_DUST = BigInt(process.env.R16_CAP_DUST ?? "1000");
const ACCEPT_THIRD_POOL = process.env.R16_ACCEPT_THIRD_POOL_RECEIPTS === "yes";
const MIN_CROSS_LEV_BPS = 180_000n;
const MIN_CANARY_LEV_BPS = BigInt(Math.round(Number(process.env.R16_MIN_CANARY_LEV ?? "18") * 10_000));
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const NEW_SYMS = ["BTC", "ETH"] as const;
const POOL_KINDS: readonly InsPoolKind[] = [0, 1];
const kindName = (k: InsPoolKind) => (k === 1 ? "buffer" : "insurance");
/** the codes a live-mark vault transaction is simply sent again on: a keeper cranked the same slot (126), the mark not
 *  updated in the slot (106 / 122), the mark mid-ramp != the feed (509 spotDiverged), the feed stale / wide (300 / 301) */
const LIVE_RETRY = new Set([126, 106, 122, 509, 300, 301]);

const ck = new Checks();
const say = (l: string) => console.log(maskSecrets(l));
const short = (k: PublicKey | string) => `${String(k).slice(0, 8)}…`;
const sol = (lamports: number | bigint) => (Number(lamports) / 1e9).toFixed(5);
const old = readManifest(MANI_PATH);
if (manifestAbi(old) !== "v2") throw new Error(`${MANI_PATH} is not a v2 manifest`);
if ((String(old.cluster ?? "mainnet").startsWith("devnet") ? "devnet" : "mainnet") !== CLUSTER) throw new Error(`${MANI_PATH} is a ${old.cluster} manifest, this run is ${CLUSTER}`);
const OLD_ROUND = EXIT_PROOF ? 16 : MULTILEG ? Number(old.round) : 15;
if (old.prizes?.layout !== "cross-amm" || !old.prizes?.userCross || !old.ammVault?.vault?.state || Number(old.round) !== OLD_ROUND || !Object.values<any>(old.markets ?? {}).every((e) => e.insPool && e.bufPool)) throw new Error(`${MANI_PATH} is not a round-${OLD_ROUND} manifest (cross-amm, a PercolatorVault LP, insurance and buffer pools)`);
const st: any = EXEC && fs.existsSync(STATE_PATH) ? JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) : { steps: {}, signatures: {}, smoke: {} };
st.smoke ??= {}; st.queue ??= {}; st.steps.deployed ??= {};
const saveState = () => { if (EXEC) { fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true }); const t = `${STATE_PATH}.tmp-${process.pid}`; fs.writeFileSync(t, JSON.stringify(st, null, 2) + "\n"); fs.renameSync(t, STATE_PATH); } };

// ------------------------------------------------------------------ the two rounds' program ids
/** the program ids + Dex + mint of a manifest: round 15 and round 16 live on DIFFERENT ids and Dexes */
interface Net { P: PublicKey; ADP: PublicKey; RM: PublicKey; INSM: PublicKey; AMM: PublicKey; PV: PublicKey; DEX: PublicKey; MINT: PublicKey; VA: VaultAccounts }
const netOf = (m: any): Net => { const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex), MINT = new PublicKey(m.usdc);
  return { P, ADP: new PublicKey(m.oracleAdapter), RM: new PublicKey(m.rewardModule), INSM: new PublicKey(m.insuranceModule), AMM: new PublicKey(m.oracleAmmMatcher), PV: new PublicKey(m.percolatorVault), DEX, MINT, VA: { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] } }; };
const OLDN = netOf(old);
const { P, ADP, INSM, AMM, PV, DEX, MINT, VA } = OLDN;   // the ROUND-15 deployment (steps 0-3 work only on it)
const OLD_PROG: Record<LeanProgram, PublicKey> = Object.fromEntries(LEAN_PROGRAMS.map((p) => [p, new PublicKey(old.programs[p].id)])) as any;
/** the round-15 build of each program = what the round-15 manifest records (verified against the chain in step 0) */
const OLD_CODE: Record<LeanProgram, { len: number; sha256: string }> = Object.fromEntries(LEAN_PROGRAMS.map((p) => [p, { len: Number(old.programs[p].len), sha256: String(old.programs[p].sha256) }])) as any;
const newKeyFile = (p: LeanProgram) => `${KEY_DIR}/${p}-keypair.json`;   // the name lean-v2-deploy.ts reads
const bufferKeyFile = (p: LeanProgram) => `${KEY_DIR}/r16-${p}-deploy-buffer.json`;
const elfOf = (p: LeanProgram) => `${BUILD}/${p}.so`;
const fTok = getAssociatedTokenAddressSync(MINT, O);
const OLD_LP = new PublicKey(old.ammVault.vault.portfolio), OLD_CTX = new PublicKey(old.ammVault.ctx), OLD_CROSS = new PublicKey(old.prizes.userCross);
const OLD_VAULT = new PublicKey(old.ammVault.vault.state), OLD_VAULT_AUTH = deriveVaultAuthority(PV, OLD_VAULT)[0];
const OLD_CANARY = old.canary?.portfolio && !old.canary.closedAt ? new PublicKey(old.canary.portfolio) : null;
const OLD_SYMS = Object.keys(old.markets) as string[];
const oldKey = (s: string) => new PublicKey(old.markets[s].market);
const symOf = new Map<string, string>(OLD_SYMS.map((s) => [old.markets[s].market as string, `old ${s}`]));
const OLD_POOLS = new Map<string, { s: string; kind: InsPoolKind; market: PublicKey; cooldown: bigint; delay: bigint }>(OLD_SYMS.flatMap((s) => { const e = old.markets[s];
  return [[e.insPool as string, { s, kind: 0 as InsPoolKind, market: oldKey(s), cooldown: BigInt(e.insCooldownSlots ?? "0"), delay: BigInt(e.insWithdrawDelaySlots ?? "0") }], [e.bufPool as string, { s, kind: 1 as InsPoolKind, market: oldKey(s), cooldown: BigInt(e.bufCooldownSlots ?? "0"), delay: BigInt(e.bufWithdrawDelaySlots ?? "0") }]] as [string, { s: string; kind: InsPoolKind; market: PublicKey; cooldown: bigint; delay: bigint }][]; }));
/** every portfolio of the ROUND-15 Dex this script may name (all the funder's, except the LP: our vault's PDA's) */
const OURS = new Map<string, string>([[OLD_CROSS.toBase58(), "userCross"], [OLD_LP.toBase58(), "ammLp"], ...(OLD_CANARY ? [[OLD_CANARY.toBase58(), "canary"] as [string, string]] : [])]);
const VAULT_LP = new Map<string, string>([[OLD_LP.toBase58(), OLD_VAULT_AUTH.toBase58()]]);
const OLD_TAKERS = [...(OLD_CANARY ? [OLD_CANARY] : []), OLD_CROSS];
const LIQ = new Set<string>(Object.values<string>(old.liquidator?.portfolios ?? {}));
const tokenBal = (k: PublicKey) => conn.getTokenAccountBalance(k).then((b) => BigInt(b.value.amount)).catch(() => 0n);
const j = (x: any) => JSON.parse(JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
/** portfolios of the NEW Dex this script may name (the new cross, LP via the new vault, canary, smoke taker) */
const OURS_NEW = new Set<string>();
function adoptNew() {
  if (!fs.existsSync(NEW_MANI_PATH)) return null;
  const nm = readManifest(NEW_MANI_PATH);
  for (const k of [nm.prizes?.userCross, nm.prizes?.ammLp, nm.canary?.portfolio, nm.smoke?.taker, st.smokeTaker]) if (typeof k === "string") OURS_NEW.add(k);
  return nm;
}
if (EXEC) adoptNew();

let foreignPfls = new Set<string>();
/** the ONLY way this script sends: genesis hash before every signature, and no account of a portfolio that is not ours */
async function send(label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 600_000): Promise<string> {
  if (!EXEC) throw new Error("send() in a DRY run");
  await assertCluster(conn, CLUSTER);
  for (const ix of ixs) for (const k of ix.keys) if (foreignPfls.has(k.pubkey.toBase58()) && !OURS_NEW.has(k.pubkey.toBase58())) throw new Error(`REFUSING: the transaction names ${k.pubkey.toBase58()}, a portfolio that is not ours`);
  const s = await sendTx(conn, funder, ixs, signers, cu);
  st.signatures[label] = s; saveState();
  say(`    tx ${label}: ${s}`);
  await sleep(600);
  return s;
}

// ------------------------------------------------------------------ fills against the round-15 ctx
async function oldCtxFill(taker: PublicKey, market: PublicKey, mode: number, takerIsLong: boolean, qty: bigint, limitPrice?: bigint) {
  const m = parseMarket((await acct(conn, market))!), cb = (await acct(conn, OLD_CTX))!;
  if (cb.length !== ORACLE_AMM_CTX_SIZE) throw new Error(`the round-${OLD_ROUND} ctx ${OLD_CTX.toBase58()} is ${cb.length} B, not ${ORACLE_AMM_CTX_SIZE} B`);
  const slot = parseOracleAmmCtx(cb).slots.find((x) => x.marketId === m.marketId);
  if (!slot) throw new Error(`market id ${m.marketId} is not in the round-${OLD_ROUND} ctx`);
  const q = qty > slot.maxFillQty ? slot.maxFillQty : qty;
  const ixs = await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: taker, taker: O, lpPortfolio: OLD_LP, matcherProgram: AMM, matcherCtx: OLD_CTX, leg: { market, mode, takerIsLong, maxQty: q, limitPrice: limitPrice ?? (takerIsLong ? 1n : m.markPrice * 2n) } });
  return { ixs, q, maxFill: slot.maxFillQty };
}
const closeIxs = (taker: PublicKey, market: PublicKey, takerIsLong: boolean, qty: bigint) => oldCtxFill(taker, market, TRADE_MODE.CLOSE, takerIsLong, qty);

// ------------------------------------------------------------------ the round-15 Dex: markets and portfolios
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
/** V == SPL == C + I + R + F + B on the round-15 Dex, and on the new one once it exists */
const conserve = async (what: string) => {
  const c = await conservation(conn, P, DEX); ck.ok(c.ok, `conservation after ${what}: round-${OLD_ROUND} Dex V == SPL == C + I + R + F + B ${c.line}`);
  const nm = fs.existsSync(NEW_MANI_PATH) ? readManifest(NEW_MANI_PATH) : null;
  if (nm?.dex && nm.percolator && (await conn.getAccountInfo(new PublicKey(nm.dex), "confirmed"))) { const c2 = await conservation(conn, new PublicKey(nm.percolator), new PublicKey(nm.dex)); ck.ok(c2.ok, `conservation after ${what}: round-16 Dex V == SPL == C + I + R + F + B ${c2.line}`); }
  return c;
};
const stopAfter = (n: number) => { if (EXEC && UNTIL === n) { say(`\nR16-MIGRATE ${MODE.toUpperCase()}${EXIT_PROOF ? " EXIT-PROOF" : ""}: stopped after step ${n} (--until=${n}): ${ck.pass} ok, ${ck.fails.length} failed (state ${STATE_PATH})`); process.exit(ck.fails.length ? 1 : 0); } };
async function slotMs(): Promise<number> {
  const ps = await conn.getRecentPerformanceSamples(30).catch(() => []);
  const slots = ps.reduce((a, x) => a + x.numSlots, 0), secs = ps.reduce((a, x) => a + x.samplePeriodSecs, 0);
  return slots > 0 ? (secs * 1000) / slots : 400;
}
async function waitSlot(target: bigint, waitS: number, what: string): Promise<boolean> {
  const t0 = Date.now(); let slot = BigInt(await conn.getSlot("confirmed"));
  if (slot < target) say(`    ${what}: unlock slot ${target}, now ${slot}: ${target - slot} slots = ~${Math.round((Number(target - slot) * (await slotMs())) / 1000)} s; waiting up to ${waitS} s`);
  while (slot < target && (Date.now() - t0) / 1000 < waitS) { await sleep(Math.min(15_000, Math.max(1_000, Number(target - slot) * 300))); slot = BigInt(await conn.getSlot("confirmed")); }
  return slot >= target;
}

// ------------------------------------------------------------------ every account of the three round-15 programs with state
interface InsPoolRow { key: PublicKey; size: number; kind: number; cooldown: bigint; delay: bigint; totalShares: bigint; market: PublicKey; dex: PublicKey; ours: boolean }
interface InsRcRow { key: PublicKey; size: number; lamports: number; shares: bigint; pool: PublicKey; owner: PublicKey; ours: boolean; pending: bigint; unlock: bigint; cap: bigint }
interface PvRcRow { key: PublicKey; lamports: number; vault: PublicKey; owner: PublicKey; ours: boolean; shares: bigint; lastDeposit: bigint; pending: bigint; unlock: bigint; cap: bigint }
interface PvVaultRow { key: PublicKey; size: number; dex: PublicKey; portfolio: PublicKey; authority: PublicKey; lockup: bigint; delay: bigint; totalShares: bigint; totalPending: bigint; receipts: PvRcRow[]; ctx: PublicKey | null; ctxSize: number }
interface CtxRow { key: PublicKey; size: number; lp: PublicKey | null; cls: "ours" | "dead" | "third" | "unknown"; lpRow?: PRow }
interface Scan { pools: InsPoolRow[]; receipts: InsRcRow[]; vaults: PvVaultRow[]; pvReceipts: PvRcRow[]; ctxs: CtxRow[]; unknown: string[]; zeroed: number; closed: number; oldLayouts: number }
const pkAt = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
const MAGIC = { MRET: 0x5445524d, DEAD: 0x44414544 };
async function scan(w: World): Promise<Scan> {
  const [ia, va, ma] = await Promise.all([INSM, PV, AMM].map((id) => conn.getProgramAccounts(id, { commitment: "confirmed" })));
  const s: Scan = { pools: [], receipts: [], vaults: [], pvReceipts: [], ctxs: [], unknown: [], zeroed: 0, closed: 0, oldLayouts: 0 };
  const other = (prog: string, k: PublicKey, b: Buffer, magic: number) => { if (magic === MAGIC.DEAD) s.closed++; else if (b.every((x) => x === 0)) s.zeroed++; else s.unknown.push(`${prog} ${k.toBase58()} (${b.length} B, magic 0x${magic.toString(16)})`); };
  for (const { pubkey, account } of ia) {
    const b = Buffer.from(account.data), magic = b.length >= 4 ? b.readUInt32LE(0) : 0;
    if (magic === MAGIC_INS_POOL && b.length === INS_POOL_SIZE) { const p = parseInsPool(b); s.pools.push({ key: pubkey, size: b.length, kind: p.poolKind, cooldown: p.cooldownSlots, delay: p.withdrawDelaySlots, totalShares: p.totalShares, market: p.market, dex: p.dex, ours: OLD_POOLS.has(pubkey.toBase58()) }); }
    else if (magic === MAGIC_INS_RECEIPT && b.length === MODULE_INS_RECEIPT_SIZE) { const r = parseModuleInsReceipt(b); s.receipts.push({ key: pubkey, size: b.length, lamports: account.lamports, shares: r.shares, pool: r.pool, owner: r.owner, ours: r.owner.equals(O), pending: r.pendingWithdrawShares, unlock: r.withdrawUnlockSlot, cap: r.exitCapPayout }); }
    else if (magic === MAGIC_INS_POOL || magic === MAGIC_INS_RECEIPT) s.oldLayouts++;
    else other("insurance_module", pubkey, b, magic);
  }
  for (const { pubkey, account } of va) {
    const b = Buffer.from(account.data), magic = b.length >= 4 ? b.readUInt32LE(0) : 0;
    if (magic === MAGIC_PVREC && b.length === PV_RECEIPT_SIZE) { const r = parsePvReceipt(b); s.pvReceipts.push({ key: pubkey, lamports: account.lamports, vault: r.vault, owner: r.owner, ours: r.owner.equals(O), shares: r.shares, lastDeposit: r.lastDepositSlot, pending: r.pendingWithdrawShares, unlock: r.withdrawUnlockSlot, cap: r.exitCapPayout }); }
    else if (magic === MAGIC_PVAULT && b.length === PV_VAULT_SIZE) { const v = parsePvVault(b); s.vaults.push({ key: pubkey, size: b.length, dex: v.dex, portfolio: v.vaultPortfolio, authority: deriveVaultAuthority(PV, pubkey)[0], lockup: v.lockupSlots, delay: v.withdrawDelaySlots, totalShares: v.totalShares, totalPending: v.totalPendingShares, receipts: [], ctx: null, ctxSize: 0 }); }
    else if (magic === MAGIC_PVAULT || magic === MAGIC_PVREC) s.oldLayouts++;   // 264 / 296 B vaults, 88 B receipts of rounds <= 10: refused by this program
    else other("percolator_vault", pubkey, b, magic);
  }
  const ctxSize = new Map<string, number>();
  for (const { pubkey, account } of ma) {
    const b = Buffer.from(account.data), magic = b.length >= 4 ? b.readUInt32LE(0) : 0;
    if (magic !== MAGIC.MRET || ![1712, 1792, ORACLE_AMM_CTX_SIZE].includes(b.length)) { other("oracle_amm_matcher", pubkey, b, magic); continue; }
    ctxSize.set(pubkey.toBase58(), b.length);
    if (b.length !== ORACLE_AMM_CTX_SIZE) { s.oldLayouts++; continue; }
    const lpK = pkAt(b, AmmOff.lpPfl), lp = lpK.equals(PublicKey.default) ? null : lpK, lpRow = lp ? w.pfls.find((x) => x.key.equals(lp)) : undefined;
    s.ctxs.push({ key: pubkey, size: b.length, lp, cls: !lp ? "dead" : !lpRow ? "unknown" : "third", lpRow });
  }
  for (const v of s.vaults) {
    v.receipts = s.pvReceipts.filter((r) => r.vault.equals(v.key));
    const lp = w.pfls.find((x) => x.key.equals(v.portfolio)), c = lp && !lp.p.matcherCtx.equals(PublicKey.default) ? lp.p.matcherCtx : null;
    v.ctx = c; v.ctxSize = c ? ctxSize.get(c.toBase58()) ?? 0 : 0;
  }
  // receipts of the frozen 296 B round-10 vault (and older) belong to vaults this program refuses: counted, not stops
  for (const r of s.pvReceipts) if (!s.vaults.some((v) => v.key.equals(r.vault))) { if (r.shares === 0n || r.ours) s.oldLayouts++; else s.unknown.push(`percolator_vault receipt ${r.key.toBase58()} (${r.shares} shares of owner ${r.owner.toBase58()}) of a vault ${r.vault.toBase58()} this program does not own in the ${PV_VAULT_SIZE} B layout`); }
  for (const c of s.ctxs) if (c.lpRow) { const v = s.vaults.find((x) => x.authority.equals(c.lpRow!.p.owner));
    c.cls = c.lpRow.p.owner.equals(O) ? "ours" : v ? (v.receipts.every((r) => r.ours || r.shares === 0n) ? "ours" : "third") : "third"; }
  return s;
}
interface Blocker { third: boolean; text: string }
/** what stands between the round-15 state and "everything of ours is out". `third` = not ours to remove: STOP */
function blockers(s: Scan, w: World): Blocker[] {
  const out: Blocker[] = [], B = (third: boolean, text: string) => out.push({ third, text });
  for (const u of s.unknown) B(true, `an account this script does not understand: ${u}`);
  for (const r of s.receipts.filter((x) => OLD_POOLS.has(x.pool.toBase58()))) { const p = OLD_POOLS.get(r.pool.toBase58())!;
    if (r.ours) B(false, `our receipt ${r.key.toBase58()} on the round-${OLD_ROUND} ${p.s} ${kindName(p.kind)} pool (${r.shares} shares${r.pending > 0n ? `, ${r.pending} queued until slot ${r.unlock}` : ""}) is not closed yet`);
    else if (r.shares > 0n && !ACCEPT_THIRD_POOL) B(true, `THIRD-PARTY receipt ${r.key.toBase58()} (owner ${r.owner.toBase58()}, ${r.shares} shares${r.pending > 0n ? `, ${r.pending} queued until slot ${r.unlock}` : ""}) in the round-${OLD_ROUND} ${p.s} ${kindName(p.kind)} pool ${short(r.pool)}: this migration retires that market (no keepers afterwards) — its owner must leave first (R16_ACCEPT_THIRD_POOL_RECEIPTS=yes goes on without it: the immutable module keeps paying it)`); }
  // the round-15 vault: its LP loses keepers and the AMM loses its quotes' purpose — nobody else may hold shares
  const ov = s.vaults.find((v) => v.key.equals(OLD_VAULT));
  if (!ov) B(true, `the round-${OLD_ROUND} vault ${OLD_VAULT.toBase58()} is not a ${PV_VAULT_SIZE} B account of percolator_vault ${PV.toBase58()}`);
  else {
    for (const r of ov.receipts.filter((x) => x.shares > 0n)) B(!r.ours, `${r.ours ? "our" : "THIRD-PARTY"} vault receipt ${r.key.toBase58()} (owner ${r.owner.toBase58()}, ${r.shares} shares of ${short(ov.key)}${r.pending > 0n ? `, ${r.pending} queued until slot ${r.unlock}` : ""})${r.ours ? " is not withdrawn yet" : ": its owner must leave the round-15 vault first (the vault keeps working, but its LP loses the keepers and the prize flow)"}`);
    // percolator-lean #194 on the round-15 vault (a5dd64b bytes: NO op 9, fixed only in round 16's vault): ONE queued share
    // of anybody keeps op 8 refused (515) and, once an exit is armed and unlocked, the AMM reduce-only; on these bytes only
    // its owner can clear it (op 6 / op 3). This wind-down never sends op 7 / op 8 / op 9,
    // so a foreign queued share cannot block it — but it is a foreign share all the same: named here, STOP
    for (const r of ov.receipts.filter((x) => !x.ours && x.pending > 0n)) B(true, `FOREIGN PENDING vault share (#194): receipt ${r.key.toBase58()} (owner ${r.owner.toBase58()}) has ${r.pending} share(s) queued until slot ${r.unlock} in the round-${OLD_ROUND} vault — op 8 CancelVaultAmmExit is refused (515) until its owner withdraws or cancels; this migration does not use op 8 (${OLD_ROUND <= 15 ? `and the round-${OLD_ROUND} vault has no op 9: nobody but its owner can settle it` : `nor op 9`}), but the owner must leave first`);
    const onRc = ov.receipts.reduce((a, r) => a + r.shares, 0n), pendRc = ov.receipts.reduce((a, r) => a + r.pending, 0n);
    if (ov.totalPending !== pendRc) B(true, `vault ${ov.key.toBase58()}: totalPendingShares ${ov.totalPending} != ${pendRc} queued on its receipts — queued shares this scan cannot attribute`);
    if (ov.totalShares !== onRc + DEAD_PV_SHARES) B(true, `vault ${ov.key.toBase58()}: totalShares ${ov.totalShares} != ${onRc} on receipts + ${DEAD_PV_SHARES} dead — shares this scan cannot attribute`);
  }
  for (const v of s.vaults.filter((x) => !x.key.equals(OLD_VAULT))) for (const r of v.receipts.filter((x) => x.shares > 0n && !x.ours)) B(true, `THIRD-PARTY receipt ${r.key.toBase58()} (${r.shares} shares) in another ${PV_VAULT_SIZE} B vault ${v.key.toBase58()} of the round-${OLD_ROUND} vault program: not ours to judge — look before going on`);
  for (const r of w.pfls) {
    if (!openLegs(r.p).length) continue;
    if (r.ours) B(false, `our ${r.name} ${r.key.toBase58()} still holds [${legsStr(w, r.p)}]`);
    else if (r.name === "liquidator") B(true, `the liquidator's takeover portfolio ${r.key.toBase58()} holds [${legsStr(w, r.p)}] (it unloads to the AMM by itself: wait for it, or close it with the liquidator key)`);
    else B(true, `THIRD PARTY ${r.key.toBase58()} (owner ${r.p.owner.toBase58()}) holds [${legsStr(w, r.p)}] with $${U(r.p.capital + r.p.totalLockedMm)} of collateral: its position would lose the keepers and the liquidator`);
  }
  for (const [k, n] of OURS) { const r = w.pfls.find((x) => x.key.toBase58() === k); if (!r) B(true, `${n} ${k} is not on the Dex`); else if (r.p.owner.toBase58() !== (VAULT_LP.get(k) ?? O.toBase58())) B(true, `${n} ${k} is owned by ${r.p.owner.toBase58()}, not by ${VAULT_LP.has(k) ? "our vault's PDA" : "the funder"}`); }
  return out;
}
async function gate(step: string, strict = true): Promise<{ w: World; s: Scan; all: Blocker[] }> {
  const w = await world(), s = await scan(w), all = blockers(s, w), third = all.filter((b) => b.third);
  ck.ok(third.length === 0 || !strict, `gate before ${step}: ${OURS.size} portfolios are ours (the LP via our vault); ${w.pfls.filter((r) => !r.ours).length} other portfolio(s) on the round-${OLD_ROUND} Dex are never named${third.length ? ` — ${strict ? "REFUSING" : "NOTE"}: ${third.map((b) => b.text).join("; ")}` : "; nobody else holds a pool receipt, a vault share or a position that this migration would abandon"}`);
  if (third.length && strict) throw new Error(`gate before ${step} failed — STOP: nothing was sent in this step. ${third.map((b) => b.text).join("; ")}`);
  return { w, s, all };
}

// ------------------------------------------------------------------ oracle freshness (per manifest: its OWN adapter and core)
function crankerOf(mani: any, s: string, tag: string) {
  const e = mani.pythOracle?.markets?.[s];
  if (!e) return null;
  const n = netOf(mani);
  return pythCranker(conn, funder, { adapter: n.ADP, adapterCfg: new PublicKey(mani.markets[s].adapterCfg), percolator: n.P, market: new PublicKey(mani.markets[s].market), feedId: e.feedId, symbol: mani.markets[s].spotSymbol ?? s, shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: tag, log: () => undefined });
}
async function freshen(mani: any, s: string, force = false, maxAge = 150n) {
  const m = parseMarket((await acct(conn, new PublicKey(mani.markets[s].market)))!), age = BigInt(await conn.getSlot("confirmed")) - m.lastOracleSlot;
  if (!force && age <= maxAge) return;
  const c = crankerOf(mani, s, "r16m"); if (!c) { say(`    ${s}: oracle age ${age} slots and no Pyth entry in the manifest — not cranking`); return; }
  await assertCluster(conn, CLUSTER);
  const r = await c.crank(); say(`    ${s}: own Pyth crank (oracle age was ${age} slots): mark $${U(r.market.markPrice)}`);
}
/** a reducing AMM fill makes the payer of the spread pass the full IM test (107): top a taker up to IM + cushion from
 *  the WALLET first (round 15's buffer is a pool, not a wallet) — it comes back with the collateral in step 3 */
async function topUp(w: World, r: PRow, extraBps = 0n): Promise<{ need: bigint; wallet: bigint; ixs: TransactionInstruction[]; text: string } | null> {
  const legs = openLegs(r.p); if (!legs.length) return null;
  const mOf = (l: { market: PublicKey }) => w.markets.get(l.market.toBase58())!.m;
  const N = legs.reduce((a, l) => a + notionalAtMark(l.rawBasis, mOf(l).markPrice), 0n), imBps = legs.reduce((a, l) => (mOf(l).imBps > a ? mOf(l).imBps : a), 0n);
  let im = (N * imBps) / 10_000n; if (r.p.totalIm > im) im = r.p.totalIm;
  const eq = r.p.capital + r.p.totalLockedMm + (r.pend < 0n ? r.pend : 0n), want = (im * (10_000n + TOPUP_CUSHION_BPS + extraBps)) / 10_000n;
  if (eq >= want) return null;
  const need = ((want - eq) / 10_000n + 1n) * 10_000n, wallet = await tokenBal(fTok);
  return { need, wallet, ixs: [depositCollateral(P, VA, { portfolio: r.key, depositor: O, sourceToken: fTok, amount: need })],
    text: `${r.name} ${short(r.key)}: equity $${U(eq)} = ${(Number((eq * 1_000_000n) / (N || 1n)) / 10_000).toFixed(2)} % of its $${U(N)} notional is below its initial margin $${U(im)} + ${TOPUP_CUSHION_BPS + extraBps} bps cushion = $${U(want)} -> top-up DepositCollateral $${U(need)} from the wallet (it holds $${U(wallet)}${wallet < need ? ` — $${U(need - wallet)} SHORT: send at least that much USDC to the funder ${O.toBase58()} first` : ""}); it comes back with the collateral in step 3` };
}
function oldLegs(w: World) {
  return OLD_TAKERS.flatMap((k) => { const r = row(w, k); return openLegs(r.p).filter((l) => symOf.get(l.market.toBase58())?.startsWith("old ")).map((l) => ({ r, market: l.market, sym: symOf.get(l.market.toBase58())!.slice(4), takerIsLong: l.side === SIDE.LONG, qty: l.rawBasis })); });
}

// ------------------------------------------------------------------ the new programs (step 1)
type NewState = "absent" | "pin" | "other";
async function newProgState(p: LeanProgram): Promise<{ state: NewState; id: PublicKey | null; h: Awaited<ReturnType<typeof programCodeHash>> }> {
  if (!fs.existsSync(newKeyFile(p))) return { state: "absent", id: null, h: null };
  const id = loadKp(newKeyFile(p)).publicKey, h = await programCodeHash(conn, id, LEAN_CODE[p].len);
  if (!h) return { state: (await conn.getAccountInfo(id, "confirmed")) ? "other" : "absent", id, h };
  return { state: h.sha256 === LEAN_CODE[p].sha256 && h.restZero ? "pin" : "other", id, h };
}
/** the persisted deploy buffer, if one exists (an interrupted deploy): owned by the loader with the funder as authority */
async function leftoverBuffer(p: LeanProgram) {
  if (!fs.existsSync(bufferKeyFile(p))) return null;
  const k = loadKp(bufferKeyFile(p)).publicKey, a = await conn.getAccountInfo(k, "confirmed");
  return a ? { key: k, lamports: a.lamports, ours: a.owner.equals(LOADER) && Buffer.from(a.data).readUInt32LE(0) === 1 && a.data[4] === 1 && new PublicKey(Buffer.from(a.data).subarray(5, 37)).equals(O) } : null;
}

// ------------------------------------------------------------------ the smoke (step 6) on the NEW round
const mKof = (mani: any, s: string) => new PublicKey(mani.markets[s].market);
function poolOf(mani: any, s: string, kind: InsPoolKind) {
  const e = mani.markets[s], n = netOf(mani), market = new PublicKey(e.market), cooldown = BigInt((kind === 1 ? e.bufCooldownSlots : e.insCooldownSlots) ?? "0"), delay = BigInt((kind === 1 ? e.bufWithdrawDelaySlots : e.insWithdrawDelaySlots) ?? "0");
  return { tag: `${s}.${kindName(kind)}`, market, pool: new PublicKey(kind === 1 ? e.bufPool : e.insPool), ours: new PublicKey(kind === 1 ? e.bufReceipt : e.insReceipt), base: { market, owner: O, percolatorProgram: n.P, poolCooldownSlots: cooldown, poolWithdrawDelaySlots: delay, poolKind: kind } };
}
const allPools = (mani: any, syms: readonly string[]) => syms.flatMap((s) => POOL_KINDS.map((k) => ({ s, k, ...poolOf(mani, s, k) })));
async function finishQueue(mani: any, syms: readonly string[], waitS: number): Promise<boolean> {
  const n = netOf(mani); let all = true;
  for (const pl of allPools(mani, syms)) {
    const q = st.smoke[`${pl.tag}.queue`]; if (!q) { all = false; ck.ok(false, `smoke ${pl.tag} queue: no request recorded (step 6 has not reached it)`); continue; }
    if (st.smoke[pl.tag]) { ck.ok(true, `smoke ${pl.tag} queue: $1 in, queued, out after the delay and the receipt closed (${st.smoke[pl.tag].sigDeposit} / ${q.sigRequest} / ${st.smoke[pl.tag].sigWithdraw}), paid $${U(BigInt(st.smoke[pl.tag].back))}`); continue; }
    const rcKey = new PublicKey(q.receipt), unlock = BigInt(q.unlockSlot);
    if (!(await waitSlot(unlock, waitS, `${pl.tag} smoke receipt`))) { all = false; ck.note(`smoke ${pl.tag} queue: receipt ${q.receipt} is still locked until slot ${unlock}: run this script again with --finish-smoke after that slot`); continue; }
    const rb = await acct(conn, rcKey), rc = rb ? parseModuleInsReceipt(rb) : null, before = await tokenBal(fTok), slot = BigInt(await conn.getSlot("confirmed"));
    let pred: bigint | null = null, sigW: string | null = st.signatures[`smoke.${pl.tag}.withdraw`] ?? null;
    if (rc && rc.shares > 0n) {
      const pool = parseInsPool((await acct(conn, pl.pool))!), m = parseMarket((await acct(conn, pl.market))!), view = insPoolView(pl.k, { insurance: m.insurance, insFronted: m.insFronted, buffer: m.buffer ?? 0n });
      pred = insQueuedWithdrawPayout(pool, rc, rc.shares, view.insurance).payout;
      // the new module's optional minPayout guard (515) set to the prediction: paid at least what the client expects
      sigW = await send(`smoke.${pl.tag}.withdraw`, [insWithdraw(n.INSM, n.VA, { ...pl.base, receipt: rcKey, destToken: fTok, burnShares: rc.shares, minPayout: pred })]);
    }
    const got = (await tokenBal(fTok)) - before;
    const sigC = rb ? await send(`smoke.${pl.tag}.close-receipt`, [insCloseReceipt(n.INSM, { receipt: rcKey, owner: O })]) : st.signatures[`smoke.${pl.tag}.close-receipt`] ?? null;
    st.smoke[pl.tag] = j({ at: new Date().toISOString(), receipt: q.receipt, sigDeposit: q.sigDeposit, sigRequest: q.sigRequest, sigWithdraw: sigW, sigClose: sigC, shares: q.shares, unlockSlot: q.unlockSlot, withdrawnAtSlot: slot, back: got, predicted: pred }); saveState();
    await conserve(`the smoke's ${pl.tag} queued withdrawal`);
    ck.ok((pred === null || (got === pred && got >= 999_000n && got <= 1_000_000n)) && (await acct(conn, rcKey)) === null, `smoke ${pl.tag} queue: after the delay (unlock slot ${unlock}, now ${slot}) Withdraw (minPayout = the prediction) of the ${q.shares} queued shares paid $${U(got)}${pred !== null ? ` == insQueuedWithdrawPayout $${U(pred)}` : ""} (${sigW}); CloseReceipt (${sigC}) returned the receipt's rent`);
  }
  return all;
}
/** the instructions a NEW-vault op needs in its transaction: (live) the same-slot adapter crank of every open-leg market
 *  first, RefreshLeg of the counterparties then of the LP; `spotAlign` (ctx + the ctx-pinned feed per open-leg market,
 *  in the order of openLegMarkets) for the round-15 / round-16 vault when the LP holds inventory */
async function vaultRefresh(mani: any, live = false) {
  const n = netOf(mani), vi = mani.ammVault.vault, pf = new PublicKey(vi.portfolio), ixs: TransactionInstruction[] = [], ctxK = new PublicKey(mani.ammVault.ctx);
  const legsOf = async (k: PublicKey) => { const b = await acct(conn, k); return b ? openLegs(parsePortfolio(b)).map((l) => l.market) : []; };
  const markets = await legsOf(pf), syms = Object.keys(mani.markets).filter((s) => markets.some((m) => m.toBase58() === mani.markets[s].market));
  if (live) {
    let last = 0n;
    for (const s of syms) { const c = crankerOf(mani, s, "r16m"); if (c) { await assertCluster(conn, CLUSTER); const r = await c.crank(); if (r.market.lastOracleSlot > last) last = r.market.lastOracleSlot; } }
    for (let i = 0; i < 40 && BigInt(await conn.getSlot("confirmed")) <= last; i++) await sleep(250);
    const lm = await Promise.all(syms.map(async (s) => { const cfg = new PublicKey(mani.markets[s].adapterCfg), a = parseAdapterConfig((await acct(conn, cfg))!); return { market: new PublicKey(mani.markets[s].market), adapterCfg: cfg, feed: a.feed, quoteFeed: a.quoteFeed }; }));
    ixs.push(...pvLiveMarkIxs(n.ADP, n.P, lm));
  }
  for (const k of [mani.prizes?.userCross, mani.canary?.portfolio].filter((x) => typeof x === "string")) for (const m of await legsOf(new PublicKey(k))) ixs.push(refreshLeg(n.P, { dex: n.DEX, market: m, portfolio: new PublicKey(k) }));
  for (const m of markets) ixs.push(refreshLeg(n.P, { dex: n.DEX, market: m, portfolio: pf }));
  let spotAlign: { ammCtx: PublicKey; feeds: PublicKey[] } | undefined;
  if (markets.length) {
    const ctx = parseOracleAmmCtx((await acct(conn, ctxK))!), feeds: PublicKey[] = [];
    for (const m of markets) { const id = parseMarket((await acct(conn, m))!).marketId, sl = ctx.slots.find((x) => x.marketId === id); if (!sl) throw new Error(`market ${m.toBase58()} is not in the ctx`); feeds.push(sl.feedAccount); }
    spotAlign = { ammCtx: ctxK, feeds };
  }
  return { ixs, markets, spotAlign, base: { vault: new PublicKey(vi.state), owner: O, vaultPortfolio: pf, percolatorProgram: n.P, openLegMarkets: markets }, program: new PublicKey(vi.program), n };
}
async function sendLive(label: string, build: () => Promise<TransactionInstruction[]>, signers: Keypair[] = []): Promise<string> {
  for (let i = 0; ; i++) {
    try { return await send(label, await build(), signers, 1_000_000); }
    catch (e) { const c = customCode(e); if (i >= 7 || (!(c !== null && LIVE_RETRY.has(c)) && !/BlockhashNotFound|block height exceeded/i.test(String(e)))) throw e; say(`    ${label}: refused ${c ?? errName(e)} (a keeper's crank in the same slot / the mark mid-ramp) — again with a fresh crank`); await sleep(1500); }
  }
}
/** simulate a live-mark vault transaction: retried while the refusal is only the live-mark race */
async function simLive(build: () => Promise<TransactionInstruction[]>) {
  let r = await simulate(conn, O, await build());
  for (let i = 0; i < 4 && !r.ok && r.code !== null && LIVE_RETRY.has(r.code); i++) { await sleep(1500); r = await simulate(conn, O, await build()); }
  return r;
}
async function pendingInvariant(n: Net, vault: PublicKey, what: string) {
  const v = parsePvVault((await acct(conn, vault))!), rs = await conn.getProgramAccounts(n.PV, { commitment: "confirmed", filters: [{ dataSize: PV_RECEIPT_SIZE }, { memcmp: { offset: 8, bytes: vault.toBase58() } }] });
  const sum = rs.reduce((a, x) => { const b = Buffer.from(x.account.data); return b.readUInt32LE(0) === MAGIC_PVREC ? a + parsePvReceipt(b).pendingWithdrawShares : a; }, 0n);
  ck.ok(v.totalPendingShares === sum, `vault ${short(vault)} after ${what}: totalPendingShares ${v.totalPendingShares} == the sum of the queued shares of its ${rs.length} receipt(s) (${sum})`);
  return v;
}
async function finishVault(mani: any, waitS: number): Promise<boolean> {
  const q = st.smoke["vault.queue"]; if (!mani.ammVault?.vault) return true;
  if (!q) { ck.ok(false, "smoke vault: no deposit recorded (step 6 has not reached it)"); return false; }
  if (st.smoke.vault) { ck.ok(true, `smoke vault: $1 in, locked + queued, out and the receipt closed (${q.sigDeposit} / ${q.sigRequest ?? "-"} / ${st.smoke.vault.sigWithdraw}), paid $${U(BigInt(st.smoke.vault.back))}`); return true; }
  const unlock = BigInt(q.unlockSlot), rcKey = new PublicKey(q.receipt);
  if (!(await waitSlot(unlock, waitS, "vault smoke receipt"))) { ck.note(`smoke vault: receipt ${q.receipt} is still locked until slot ${unlock}: run this script again with --finish-smoke after that slot`); return false; }
  const rb = await acct(conn, rcKey), live = !!rb && rb.readUInt32LE(0) === MAGIC_PVREC, before = await tokenBal(fTok), slot = BigInt(await conn.getSlot("confirmed"));
  let sigW: string | null = st.signatures["smoke.vault.withdraw"] ?? null, pred: bigint | null = null;
  if (live) { const rc = parsePvReceipt(rb!), v0 = parsePvVault((await acct(conn, new PublicKey(mani.ammVault.vault.state)))!), lp0 = parsePortfolio((await acct(conn, new PublicKey(mani.ammVault.vault.portfolio)))!);
    pred = pvQueuedPayout(v0, rc, rc.shares, lp0);
    // #194 (85709e4, round 16's vault only): op 9 SettleMaturedWithdrawVault of the MATURED receipt — no owner signature,
    // paid to the owner's own ATA — SIMULATED only (it is permissionless; the owner's op 3 below takes the receipt out)
    if (!sigW && !st.smoke["vault.op9-matured"]) {
      const s9 = await simLive(async () => { const vr = await vaultRefresh(mani, true); return [...vr.ixs, pvSettleMaturedWithdraw(vr.program, vr.n.VA, { ...vr.base, receipt: rcKey, destToken: fTok, spotAlign: vr.spotAlign })]; });
      const p9 = pvSettlePayout(v0, rc, lp0);
      st.smoke["vault.op9-matured"] = j({ at: new Date().toISOString(), sim: s9.name, code: s9.code, predicted: p9 }); saveState();
      ck.ok(s9.ok && p9 === pred, `smoke vault #194: op 9 SettleMaturedWithdrawVault of the MATURED receipt ${q.receipt} (${rc.pendingWithdrawShares} queued shares; the owner account NOT a signer, paid to the owner's own ATA) simulates ${s9.ok ? "OK" : s9.name}; pvSettlePayout $${U(p9)} == pvQueuedPayout $${U(pred)} (min(live, exitCapPayout)) — simulate only, the owner's op 3 withdraws it`);
    }
    // an OPEN vault on an ACTIVE market: WithdrawVault needs mark == feed (b0a15c8) -> the same-slot crank + spotAlign
    sigW = await sendLive("smoke.vault.withdraw", async () => { const vr = await vaultRefresh(mani, true); return [...vr.ixs, pvWithdraw(vr.program, vr.n.VA, { ...vr.base, receipt: rcKey, destToken: fTok, burnShares: rc.shares, spotAlign: vr.spotAlign })]; });
    await pendingInvariant(netOf(mani), new PublicKey(mani.ammVault.vault.state), "the smoke's WithdrawVault"); }
  const got = (await tokenBal(fTok)) - before, after = await acct(conn, rcKey), closed = !after || after.readUInt32LE(0) !== MAGIC_PVREC;
  st.smoke.vault = j({ at: new Date().toISOString(), receipt: q.receipt, sigDeposit: q.sigDeposit, sigRequest: q.sigRequest ?? null, sigWithdraw: sigW, shares: q.shares, unlockSlot: q.unlockSlot, withdrawnAtSlot: slot, back: got, predicted: pred }); saveState();
  await conserve("the smoke's vault withdrawal");
  ck.ok((!live || (got >= 980_000n && got <= 1_020_000n)) && closed, `smoke vault: after lockup + delay (unlock slot ${unlock}, now ${slot}) WithdrawVault of all ${q.shares} shares on the live mark with spotAlign (ctx + feeds) paid $${U(got)}${pred !== null ? ` (pvQueuedPayout read before the crank: $${U(pred)})` : ""} (${sigW}); the full burn closed the receipt and returned its rent`);
  return true;
}
interface SmokeBed { mani: any; syms: readonly string[]; ctx: PublicKey; lp: PublicKey; cross: PublicKey; taker: PublicKey; takerName: string }
async function smoke(bed: SmokeBed, only: "multileg" | null = null): Promise<void> {
  const n = netOf(bed.mani), mK = (s: string) => mKof(bed.mani, s);
  const ctx = parseOracleAmmCtx((await acct(conn, bed.ctx))!);
  const fill = async (s: string, takerIsLong: boolean, qty: bigint, mode: number = TRADE_MODE.NETTED) => {
    const m = parseMarket((await acct(conn, mK(s)))!), limitPrice = takerIsLong ? m.markPrice + (m.markPrice * 50n) / 10_000n : m.markPrice - (m.markPrice * 50n) / 10_000n;
    return oracleAmmTradeFresh(conn, n.P, { dex: n.DEX, takerPortfolio: bed.taker, taker: O, lpPortfolio: bed.lp, matcherProgram: n.AMM, matcherCtx: bed.ctx, leg: { market: mK(s), mode, takerIsLong, maxQty: qty, limitPrice } });
  };
  const done = (k: string) => !!st.smoke[k];
  const mark = (k: string, v: any) => { st.smoke[k] = j({ at: new Date().toISOString(), ...v }); saveState(); };
  const TAKER_USD = SMOKE_USD - 5_500_000n;   // $5.50 stays in the wallet for the five $1 round trips (four pools, the vault)
  if (TAKER_USD < 2_000_000n) throw new Error("R16_SMOKE_USD must be at least 7.5");
  // (a) the smoke taker: a fresh portfolio of the funder on the NEW Dex, funded from the smoke reserve
  if (!done("funded")) {
    const pb = await acct(conn, bed.taker), p = pb ? parsePortfolio(pb) : null;
    if (p && openLegs(p).length) throw new Error(`the smoke taker ${bed.takerName} holds a position: not a state the smoke expects`);
    const ixs: TransactionInstruction[] = [];
    if (!pb) { const kp = keypairFile(`${KEY_DIR}/r16-smoke-taker.json`, true).kp; ixs.push(SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: n.P }), initPortfolio(n.P, { dex: n.DEX, portfolio: kp.publicKey, owner: O })); }
    const cap = p?.capital ?? 0n;
    if (cap < TAKER_USD) ixs.push(depositCollateral(n.P, n.VA, { portfolio: bed.taker, depositor: O, sourceToken: fTok, amount: TAKER_USD - cap }));
    const sig = ixs.length ? await send("smoke.fund-taker", ixs, pb ? [] : [keypairFile(`${KEY_DIR}/r16-smoke-taker.json`, true).kp]) : null;
    mark("funded", { sig, taker: bed.taker.toBase58(), usd: U(TAKER_USD) });
  }
  // (b) an OracleAmm fill opened and closed on each market, on top of the cross inventory
  if (only !== "multileg") for (const [i, s] of bed.syms.entries()) {
    const m = parseMarket((await acct(conn, mK(s)))!), slot = ctx.slots.find((x) => x.marketId === m.marketId)!, takerIsLong = i === 0;
    const invNow = legQty(parsePortfolio((await acct(conn, bed.lp))!), mK(s), takerIsLong ? SIDE.SHORT : SIDE.LONG), roomQ = slot.maxInvQty > invNow ? (slot.maxInvQty - invNow) / 2n : 0n, q20 = (20_000_000n * 1_000_000n) / m.markPrice;
    const qty = done(`${s}.open`) || q20 <= roomQ ? q20 : roomQ;
    if (notionalAtMark(qty, m.markPrice) < 500_000n) throw new Error(`smoke ${s}: the ctx has room for only ${roomQ * 2n} more units (inventory ${invNow} of ${slot.maxInvQty}): no fill to make`);
    if (!done(`${s}.open`)) { await freshen(bed.mani, s); const sig = await send(`smoke.${s}.amm-open`, await fill(s, takerIsLong, qty), [], 900_000); mark(`${s}.open`, { sig, qty }); await conserve(`the smoke's ${s} AMM open`); }
    const held = legQty(parsePortfolio((await acct(conn, bed.taker))!), mK(s), takerIsLong ? SIDE.LONG : SIDE.SHORT), inv1 = legQty(parsePortfolio((await acct(conn, bed.lp))!), mK(s), takerIsLong ? SIDE.SHORT : SIDE.LONG);
    if (!done(`${s}.close`)) {
      ck.ok(held > 0n, `smoke ${s}: ${bed.takerName} ${takerIsLong ? "bought" : "sold"} ${held} units from the new OracleAmm (${st.smoke[`${s}.open`]?.sig}); the LP's inventory is ${inv1} of maxInvQty ${slot.maxInvQty}`);
      if (held > 0n) { await freshen(bed.mani, s); const sig = await send(`smoke.${s}.amm-close`, await fill(s, !takerIsLong, held), [], 900_000); mark(`${s}.close`, { sig, qty: held }); await conserve(`the smoke's ${s} AMM close`); }
    }
    const p1 = parsePortfolio((await acct(conn, bed.taker))!);
    ck.ok(legQty(p1, mK(s), SIDE.LONG) === 0n && legQty(p1, mK(s), SIDE.SHORT) === 0n, `smoke ${s}: closed again (netted fill, mode 4) (${st.smoke[`${s}.close`]?.sig}): ${bed.takerName} is flat on ${s}`);
  }
  // (b3) MULTI-LEG WithdrawCollateral (round 13 addition): the smoke taker as a cross — long BTC + short ETH, both legs
  // OPEN — withdraws $1 of its collateral (RefreshLeg of both legs + their markets trailing, the client's withLegRefresh:
  // SENT ONCE, its signature recorded before anything else is checked); the wallet delta is the exact check (the in-tx
  // refreshes settle PnL / funding into capital, so the capital drop is $1 +- that). A refusal probe (capital + locked MM
  // + 1 atom) is only NOTED: a pending gain settled in the same tx moves the limit. The cross is closed whenever the
  // taker still holds a leg after this block, whatever the check said (a leftover leg would block the flash trade: 602).
  if (!done("cross.withdraw")) {
    const [sL, sS] = bed.syms, legsNow = async () => { const p = parsePortfolio((await acct(conn, bed.taker))!); return { p, l: legQty(p, mK(sL), SIDE.LONG), s: legQty(p, mK(sS), SIDE.SHORT) }; };
    if (!done("cross.open")) {
      for (const [s, long] of [[sL, true], [sS, false]] as const) {
        if (st.smoke[`cross.open.${s}`]) continue;
        const m = parseMarket((await acct(conn, mK(s)))!), q = (15_000_000n * 1_000_000n) / m.markPrice;
        await freshen(bed.mani, s, false, 25n);
        const sig = await send(`smoke.cross.open.${s}`, await fill(s, long, q), [], 900_000); st.smoke[`cross.open.${s}`] = j({ sig, qty: q }); saveState();
      }
      mark("cross.open", { sigs: [st.smoke[`cross.open.${sL}`]?.sig, st.smoke[`cross.open.${sS}`]?.sig] }); await conserve("the smoke's two-leg cross open");
    }
    const W = 1_000_000n, wIxs = async (amount: bigint) => (await withLegRefresh(conn, [withdrawCollateral(n.P, n.VA, { portfolio: bed.taker, owner: O, destToken: fTok, amount })], { percolator: n.P })).instructions;
    let sent = st.smoke["cross.withdraw.sent"];
    if (!sent) {
      const x0 = await legsNow();
      if (x0.l > 0n && x0.s > 0n) {
        await freshen(bed.mani, sL, false, 25n); await freshen(bed.mani, sS, false, 25n);
        const probe = x0.p.capital + x0.p.totalLockedMm + 1n, over = await simulate(conn, O, await wIxs(probe)), ixs = await wIxs(W), sim = await simulate(conn, O, ixs);
        const bytes = new Transaction({ feePayer: O, recentBlockhash: PublicKey.default.toBase58() }).add(...ixs).compileMessage().serialize().length + 1 + 64;
        ck.note(`smoke MULTI-LEG probe: WithdrawCollateral of capital + locked MM + 1 atom ($${U(probe)}) with both legs open simulates ${over.name} (expected a refusal unless a pending gain settles in the same tx)`);
        if (!sim.ok) ck.ok(false, `smoke MULTI-LEG WithdrawCollateral $${U(W)} with both legs open simulates ${sim.name} — NOT sent`);
        else if (!st.signatures["smoke.cross.withdraw"]) {
          const w0 = await tokenBal(fTok), sig = await send("smoke.cross.withdraw", ixs), got = (await tokenBal(fTok)) - w0, x1 = await legsNow();
          sent = st.smoke["cross.withdraw.sent"] = j({ sig, got, amount: W, cu: sim.cu, bytes, ixs: ixs.length, probeCode: over.code, probeName: over.name, capBefore: x0.p.capital, capAfter: x1.p.capital, legsBefore: { [sL]: x0.l, [sS]: x0.s }, legsAfter: { [sL]: x1.l, [sS]: x1.s } }); saveState();
          await conserve("the smoke's multi-leg WithdrawCollateral");
        } else ck.note(`smoke MULTI-LEG: a withdraw was sent before (${st.signatures["smoke.cross.withdraw"]}) but its result was not recorded — not sent again`);
      } else ck.ok(false, `smoke MULTI-LEG: ${bed.takerName} does not hold both legs (LONG ${x0.l} ${sL}, SHORT ${x0.s} ${sS}) — nothing withdrawn`);
    }
    if (sent) {
      const pass = BigInt(sent.got) === W && sent.legsBefore[sL] === sent.legsAfter[sL] && sent.legsBefore[sS] === sent.legsAfter[sS] && BigInt(sent.legsBefore[sL]) > 0n && BigInt(sent.legsBefore[sS]) > 0n;
      if (pass) mark("cross.withdraw", sent);
      ck.ok(pass, `smoke MULTI-LEG WithdrawCollateral: ${bed.takerName} holding LONG ${sent.legsBefore[sL]} ${sL} + SHORT ${sent.legsBefore[sS]} ${sS} withdrew $${U(W)} with the legs refreshed + both markets trailing (${sent.ixs} ixs, ${sent.bytes} B legacy, ~${sent.cu} CU) SENT ${sent.sig}: the wallet got $${U(BigInt(sent.got))}, both legs still open (capital $${U(BigInt(sent.capBefore))} -> $${U(BigInt(sent.capAfter))}: the in-tx refreshes settled the rest)`);
    }
  }
  if (!done("cross.close")) {
    const [sL, sS] = bed.syms, p = parsePortfolio((await acct(conn, bed.taker))!);
    if (done("cross.open") || openLegs(p).length) {
      for (const [s, long] of [[sL, true], [sS, false]] as const) { const held = legQty(p, mK(s), long ? SIDE.LONG : SIDE.SHORT);
        if (held > 0n) { await freshen(bed.mani, s, false, 25n); const sig = await send(`smoke.cross.close.${s}`, await fill(s, !long, held), [], 900_000); st.smoke[`cross.close.${s}`] = j({ sig, qty: held }); saveState(); } }
      const p1 = parsePortfolio((await acct(conn, bed.taker))!);
      const flat = !openLegs(p1).length;
      if (flat) mark("cross.close", { sigs: [st.smoke[`cross.close.${sL}`]?.sig, st.smoke[`cross.close.${sS}`]?.sig] });
      ck.ok(flat, `smoke MULTI-LEG: the two-leg cross of ${bed.takerName} closed again (netted fills ${st.smoke[`cross.close.${sL}`]?.sig} / ${st.smoke[`cross.close.${sS}`]?.sig}): flat, capital $${U(p1.capital)}`);
      await conserve("the smoke's two-leg cross close");
    }
  }
  // --multileg-only (devnet): the smoke's (a) + (b3) + (h) exactly as step 6 runs them, nothing else
  if (only === "multileg") {
  // (h) the taker's collateral back to the wallet
  if (!done("defunded")) {
    const p = parsePortfolio((await acct(conn, bed.taker))!);
    if (openLegs(p).length) ck.ok(false, `smoke: ${bed.takerName} still holds [${openLegs(p).map((l) => `${l.sideName} ${l.rawBasis}`).join(", ")}]: its collateral stays until it is closed (run again)`);
    else { const sig = p.capital > 0n ? await send("smoke.defund-taker", [withdrawCollateral(n.P, n.VA, { portfolio: bed.taker, owner: O, destToken: fTok, amount: p.capital })]) : null; mark("defunded", { sig, back: p.capital });
      ck.ok(true, `smoke: ${bed.takerName} emptied again ($${U(p.capital)} back to the wallet${sig ? `, ${sig}` : ""}); the fills cost $${U(TAKER_USD - p.capital)} of spread and fees`); await conserve("the smoke's fills"); }
  }
    return;
  }
  // (b2) FLASH-STYLE: one transaction that borrows capital into a portfolio, trades through the AMM and gives the
  // borrowed amount back (portfolio collateral has no lockup BY DESIGN: liquidation keepers need atomic capital)
  if (!done("flash.trade")) {
    const s = bed.syms[0], m = parseMarket((await acct(conn, mK(s)))!), q = (10_000_000n * 1_000_000n) / m.markPrice, BORROW = 2_000_000n;
    await freshen(bed.mani, s, false, 25n);
    const build = async () => [depositCollateral(n.P, n.VA, { portfolio: bed.taker, depositor: O, sourceToken: fTok, amount: BORROW }), ...(await fill(s, true, q)), ...(await fill(s, false, q)), withdrawCollateral(n.P, n.VA, { portfolio: bed.taker, owner: O, destToken: fTok, amount: BORROW })];
    const sim = await simulate(conn, O, await build());
    if (!sim.ok) ck.ok(false, `smoke FLASH trade: deposit $${U(BORROW)} -> open ${q} ${s} -> close ${q} (netted) -> withdraw $${U(BORROW)} in ONE transaction simulates ${sim.name} (${sim.cu} CU)`);
    else { const w0 = await tokenBal(fTok), sig = await send("smoke.flash-trade", await build(), [], 1_000_000), p1 = parsePortfolio((await acct(conn, bed.taker))!);
      mark("flash.trade", { sig, qty: q, borrow: BORROW, walletDelta: (await tokenBal(fTok)) - w0, cu: sim.cu });
      ck.ok(legQty(p1, mK(s), SIDE.LONG) === 0n && legQty(p1, mK(s), SIDE.SHORT) === 0n, `smoke FLASH trade: deposit $${U(BORROW)} -> open ${q} ${s} vs the AMM -> close it (netted fill) -> WithdrawCollateral of the $${U(BORROW)} borrowed, ONE transaction (${sig}, ~${sim.cu} CU): the borrowed amount came back, the spread came out of the taker's own capital; flat again`);
      await conserve("the smoke's flash-style trade"); }
  }
  if (!done("flash.liq")) {
    const cn = bed.mani.canary?.portfolio ? new PublicKey(bed.mani.canary.portfolio) : null, cp = cn ? parsePortfolio((await acct(conn, cn))!) : null, leg = cp ? openLegs(cp)[0] : undefined;
    if (!cn || !leg) ck.note("smoke FLASH liquidation route: no open canary leg to aim at — not simulated");
    else {
      const BORROW = 2_000_000n, ixs = [depositCollateral(n.P, n.VA, { portfolio: bed.taker, depositor: O, sourceToken: fTok, amount: BORROW }), ...openLegs(cp!).map((l) => refreshLeg(n.P, { dex: n.DEX, market: l.market, portfolio: cn })),
        appendLegMarkets(liquidate(n.P, n.VA, { market: leg.market, portfolio: cn, liquidatorToken: fTok, mode: 1, reqQty: leg.rawBasis / 4n || 1n, liqPortfolio: bed.taker, liqOwner: O }), openLegs(cp!).filter((l) => !l.market.equals(leg.market)).map((l) => l.market)), withdrawCollateral(n.P, n.VA, { portfolio: bed.taker, owner: O, destToken: fTok, amount: BORROW })];
      const r = await simulate(conn, O, ixs);
      if (r.code === 116) mark("flash.liq", { sim: r.name, code: r.code, cu: r.cu });
      ck.ok(r.code === 116, `smoke FLASH liquidation route: deposit $${U(BORROW)} -> RefreshLeg of the canary's legs -> Liquidate mode 1 (its other leg's market trailing, as the production liquidator) (takeover of ${leg.rawBasis / 4n || 1n} of the canary's ${leg.sideName} ${leg.rawBasis}) -> withdraw $${U(BORROW)} in ONE transaction SIMULATES ${r.name} (116 positionHealthy expected: the canary is healthy at launch — the instruction route and its accounts are accepted up to the health test; the positive zero-capital path on these ELFs is lean-devnet/r16-rehearsal-85709e4/flash (REPORT.txt))`);
    }
  }
  // (b4) #192 (a653dcf, unchanged in 85709e4): op 13 ClearDeadLeg on an ACTIVE market clears ONLY a cap-0 dust leg (or a leg of a side with no
  // oi). The prize-shaped legs (the cross, the canary) have a close cap > 0: op 13 on each simulates 118 nonzeroOi. The
  // instruction names no owner and takes no signer (permissionless): the dust-clear itself is on the devnet rehearsal
  // (lean-devnet/r16-rehearsal-85709e4, dust192.ts)
  if (!done("op13.nondust")) {
    const rows: string[] = []; let all = true;
    for (const [name, pk] of [["cross", bed.cross], ["canary", bed.mani.canary?.portfolio ? new PublicKey(bed.mani.canary.portfolio) : null]] as const) {
      if (!pk) continue;
      const p = parsePortfolio((await acct(conn, pk))!), legs = openLegs(p);
      for (const l of legs) {
        const m = parseMarket((await acct(conn, l.market))!), long = l.side === SIDE.LONG, oi = long ? m.oiLong : m.oiShort, raw = long ? m.rawBasisLong : m.rawBasisShort;
        const cap = raw === 0n ? 0n : oi >= raw ? l.rawBasis : (l.rawBasis * oi) / raw;
        const r = await simulate(conn, O, [clearDeadLeg(n.P, { dex: n.DEX, market: l.market, portfolio: pk, otherMarkets: legs.filter((x) => !x.market.equals(l.market)).map((x) => x.market) })]);
        all &&= r.code === 118 && cap > 0n; rows.push(`${name} ${l.sideName} ${l.rawBasis} (cap ${cap}, side oi ${oi} / raw ${raw}): ${r.name}`);
      }
    }
    if (all && rows.length) mark("op13.nondust", { rows });
    ck.ok(all && rows.length > 0, `smoke #192: op 13 ClearDeadLeg (permissionless, no owner signature) of every prize-shaped leg simulates 118 nonzeroOi — a leg with a close cap > 0 on a side with oi is never cleared: ${rows.join("; ")}`);
  }
  // (c) RefreshLeg of both cross legs in one transaction (permissionless)
  { const cp = parsePortfolio((await acct(conn, bed.cross))!), ixs = openLegs(cp).map((l) => refreshLeg(n.P, { dex: n.DEX, market: l.market, portfolio: bed.cross }));
    if (done("cross.refresh")) ck.ok(true, `smoke: cross legs refreshed in one transaction (${st.smoke["cross.refresh"].sig})`);
    else if (!ixs.length) ck.ok(false, `smoke: ${short(bed.cross)} holds no leg to refresh`);
    else {
      const sig = await send("smoke.cross-refresh", ixs); const after = parsePortfolio((await acct(conn, bed.cross))!), slotNow = BigInt(await conn.getSlot("confirmed"));
      mark("cross.refresh", { sig }); await conserve("the smoke's cross refresh");
      ck.ok(openLegs(after).every((l) => slotNow - l.lastRefreshSlot < 150n), `smoke: both cross legs refreshed in ONE transaction (${sig}): [${openLegs(after).map((l) => `${l.sideName} ${l.rawBasis} refreshed at slot ${l.lastRefreshSlot}`).join(", ")}]`);
    } }
  // (d) the funder has no direct lever on a market's buffer or insurance: core op 25 / op 9 signed by the funder -> 102
  for (const s of bed.syms) {
    const mk = mK(s), m = parseMarket((await acct(conn, mk))!);
    const b25 = await simulate(conn, O, [withdrawBuffer(n.P, n.VA, { market: mk, bufferAuth: O, destToken: fTok, amount: 1_000_000n })]), i9 = await simulate(conn, O, [withdrawInsurance(n.P, n.VA, { market: mk, insuranceAuth: O, destToken: fTok, amount: 1_000_000n })]);
    ck.ok(b25.code === 102 && i9.code === 102 && !m.bufferAuth?.equals(O), `smoke ${s}: buffer $${U(m.buffer ?? 0n)} / insurance $${U(m.insurance)}: the funder's core op 25 WithdrawBuffer of $1 simulates ${b25.name}, core op 9 WithdrawInsurance ${i9.name} (both authorities are the module's pool PDAs)`);
  }
  // (e) per pool of BOTH kinds: $1 on a fresh signed receipt with minShares, the queue codes, the one-tx round trip
  for (const pl of allPools(bed.mani, bed.syms)) {
    if (done(`${pl.tag}.queue`) || done(pl.tag)) continue;
    const view = async () => { const m = parseMarket((await acct(conn, pl.market))!); return insPoolView(pl.k, { insurance: m.insurance, insFronted: m.insFronted, buffer: m.buffer ?? 0n }); };
    const pool = parseInsPool((await acct(conn, pl.pool))!), rent = await conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE), AMT = 1_000_000n;
    const mkAcc = (k: PublicKey) => SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k, lamports: rent, space: MODULE_INS_RECEIPT_SIZE, programId: n.INSM });
    const mint = insDepositMint(pool.totalShares, await view(), AMT); if (!mint.ok) throw new Error(`${pl.tag}: a $1 deposit would fail ${mint.code} (${mint.why})`);
    let rcKey: PublicKey, sigD: string;
    if (st.smoke[`${pl.tag}.receipt`]) { rcKey = new PublicKey(st.smoke[`${pl.tag}.receipt`].receipt); sigD = st.smoke[`${pl.tag}.receipt`].sigDeposit; }
    else {
      const rk = Keypair.generate(); rcKey = rk.publicKey;
      const tooMany = await simulate(conn, O, [mkAcc(rcKey), insDeposit(n.INSM, n.VA, { ...pl.base, receipt: rcKey, sourceToken: fTok, amount: AMT, minShares: mint.minted + 1n, receiptSigner: true })]);
      ck.ok(tooMany.code === 510, `smoke ${pl.tag}: Deposit $1 with minShares ${mint.minted + 1n} (one more than the ${mint.minted} it mints) simulates ${tooMany.name}`);
      // F2: ONE transaction deposit -> RequestWithdraw -> Withdraw is refused by the withdraw delay (513)
      const rt = await simulate(conn, O, [mkAcc(rcKey), insDeposit(n.INSM, n.VA, { ...pl.base, receipt: rcKey, sourceToken: fTok, amount: AMT, minShares: mint.minted, receiptSigner: true }), insRequestWithdraw(n.INSM, { ...pl.base, receipt: rcKey, shares: mint.minted }), insWithdraw(n.INSM, n.VA, { ...pl.base, receipt: rcKey, destToken: fTok, burnShares: mint.minted })]);
      ck.ok(rt.code === 513, `smoke ${pl.tag} F2: ONE transaction Deposit $1 -> RequestWithdraw -> Withdraw simulates ${rt.name} (513 withdrawTimerActive: the ${pool.withdrawDelaySlots}-slot delay blocks an atomic round trip)`);
      sigD = await send(`smoke.${pl.tag}.deposit`, [mkAcc(rcKey), insDeposit(n.INSM, n.VA, { ...pl.base, receipt: rcKey, sourceToken: fTok, amount: AMT, minShares: mint.minted, receiptSigner: true })], [rk]);
      mark(`${pl.tag}.receipt`, { receipt: rcKey.toBase58(), sigDeposit: sigD, minShares: mint.minted }); await conserve(`the smoke's ${pl.tag} deposit`);
    }
    const ra = await conn.getAccountInfo(rcKey, "confirmed"), rc = parseModuleInsReceipt(Buffer.from(ra!.data));
    ck.ok(ra!.data.length === MODULE_INS_RECEIPT_SIZE && pool.poolKind === pl.k && rc.owner.equals(O) && rc.pool.equals(pl.pool) && rc.shares >= mint.minted && rc.pendingWithdrawShares === 0n, `smoke ${pl.tag}: $1 into the ${kindName(pl.k).toUpperCase()} pool ${short(pl.pool)} (${INS_POOL_SIZE} B, kind ${pool.poolKind}, cooldown ${pool.cooldownSlots}, withdraw delay ${pool.withdrawDelaySlots}) on the fresh SIGNED receipt ${rcKey.toBase58()} with minShares ${mint.minted} (${sigD}) = ${rc.shares} shares`);
    const wd = (burn: bigint) => [insWithdraw(n.INSM, n.VA, { ...pl.base, receipt: rcKey, destToken: fTok, burnShares: burn })];
    const noReq = await simulate(conn, O, wd(rc.shares));
    ck.ok(noReq.code === 511 && insQueuedWithdrawProblem(pool, rc, rc.shares, 0)?.code === 511, `smoke ${pl.tag} queue: Withdraw without a request simulates ${noReq.name}`);
    const sigR = await send(`smoke.${pl.tag}.request-withdraw`, [insRequestWithdraw(n.INSM, { ...pl.base, receipt: rcKey, shares: rc.shares })]);
    const rc2 = parseModuleInsReceipt((await acct(conn, rcKey))!), slotNow = BigInt(await conn.getSlot("confirmed")), ms = await slotMs();
    mark(`${pl.tag}.queue`, { receipt: rcKey.toBase58(), sigDeposit: sigD, sigRequest: sigR, shares: rc.shares, unlockSlot: rc2.withdrawUnlockSlot, exitCapPayout: rc2.exitCapPayout, requestedNearSlot: slotNow, slotMs: Math.round(ms) });
    ck.ok(rc2.pendingWithdrawShares === rc.shares && rc2.withdrawUnlockSlot > slotNow - 100n + pool.withdrawDelaySlots, `smoke ${pl.tag} queue: RequestWithdraw of all ${rc.shares} shares (${sigR}): exit cap $${U(rc2.exitCapPayout)}, unlock slot ${rc2.withdrawUnlockSlot} (now ${slotNow}; ~${Math.round((Number(pool.withdrawDelaySlots) * ms) / 1000)} s)`);
    const early = await simulate(conn, O, wd(rc.shares)), again = await simulate(conn, O, [insRequestWithdraw(n.INSM, { ...pl.base, receipt: rcKey, shares: 1n })]);
    ck.ok(early.code === 513 && again.code === 514, `smoke ${pl.tag} queue: Withdraw before the unlock slot simulates ${early.name}; a second RequestWithdraw simulates ${again.name}`);
  }
  // (e2) the LP vault (since bc2a0c6: an OPEN vault prices a deposit only on the same-slot mark AND mark == feed, with spotAlign)
  if (bed.mani.ammVault?.vault && !done("vault.queue") && !done("vault")) {
    const vi = bed.mani.ammVault.vault, rent = await conn.getMinimumBalanceForRentExemption(PV_RECEIPT_SIZE);
    const vKey = new PublicKey(vi.state), ctxK = new PublicKey(bed.mani.ammVault.ctx);
    const depIxs = async (k: PublicKey, live: boolean, extra: (vr: Awaited<ReturnType<typeof vaultRefresh>>) => TransactionInstruction[] = () => []) => { const vr = await vaultRefresh(bed.mani, live);
      return [...vr.ixs, SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k, lamports: rent, space: PV_RECEIPT_SIZE, programId: vr.program }), pvDeposit(vr.program, vr.n.VA, { ...vr.base, receipt: k, sourceToken: fTok, amount: 1_000_000n, receiptSigner: true, spotAlign: vr.spotAlign }), ...extra(vr)]; };
    if (!done("vault.stale")) {
      let sim: Awaited<ReturnType<typeof simulate>> | null = null, sent: { sig: string | null; code: number | null } = { sig: null, code: null }, slot0 = 0n, tries = 0;
      for (; tries < 5; tries++) {
        const tk = Keypair.generate(); slot0 = BigInt(await conn.getSlot("confirmed"));
        const ixs = await depIxs(tk.publicKey, false);
        sim = await simulate(conn, O, ixs); sent = { sig: null, code: null };
        if (sim.ok) { say(`    stale-mark deposit simulated OK at slot ~${slot0} (a keeper tick in that slot) — again`); await sleep(1500); continue; }
        if (!DEVNET) break;
        await assertCluster(conn, CLUSTER);
        const r = await sendNoPreflight(conn, funder, ixs, [tk], 900_000); sent = { sig: r.sig, code: r.ok ? null : r.code }; st.signatures["smoke.vault.stale-deposit"] = r.sig; saveState();
        if (!r.ok) break;
        await conserve("a stale-mark deposit that LANDED (a keeper cranked in its slot)"); say(`    the stale-mark deposit LANDED (${r.sig}): a keeper tick shared its slot — again`);
      }
      const pass = !!sim && !sim.ok && (sim.code === 106 || sim.code === 122) && (!DEVNET || sent.code === sim.code);
      if (pass) mark("vault.stale", { sim: sim!.name, simCode: sim!.code, sentSig: sent.sig, sentCode: sent.code, slot: slot0, tries: tries + 1 });
      ck.ok(pass, `smoke vault LIVE MARK: DepositVault $1 with spotAlign but no oracle update in its slot simulates ${sim?.name}${DEVNET ? `; SENT without preflight it failed on chain with ${sent.code ?? "?"}${sent.sig ? ` (${sent.sig})` : ""}` : ""} (106 / 122 expected)`);
    }
    if (!done("vault.roundtrip")) {
      // F2: ONE transaction live-mark deposit -> WithdrawVault of the shares it mints: refused by the lockup (501) or
      // the queue (512) — whichever the program checks first
      const v0 = parsePvVault((await acct(conn, vKey))!), lp0 = parsePortfolio((await acct(conn, new PublicKey(vi.portfolio)))!), est = pvDepositMint(v0, { capital: lp0.capital, totalLockedMm: lp0.totalLockedMm, totalIm: lp0.totalIm, posPnlSum: lp0.legs.reduce((a, l) => a + l.posPnl, 0n) }, 1_000_000n);
      const burn = est.ok ? (est.minted * 99n) / 100n || 1n : 1n, tk = Keypair.generate();
      const r = await simLive(() => depIxs(tk.publicKey, true, (vr) => [pvWithdraw(vr.program, vr.n.VA, { ...vr.base, receipt: tk.publicKey, destToken: fTok, burnShares: burn, spotAlign: vr.spotAlign })]));
      mark("vault.roundtrip", { sim: r.name, code: r.code });
      ck.ok(r.code === 501 || r.code === 512, `smoke vault F2: ONE transaction live-mark DepositVault $1 -> WithdrawVault of ${burn} shares simulates ${r.name} (501 lockupActive / 512 withdrawNotRequested: the lockup of ${v0.lockupSlots} slots and the ${v0.withdrawDelaySlots}-slot queue block an atomic round trip)`);
    }
    if (!done("vault.deposit")) {
      const k = Keypair.generate();
      const sigD = await sendLive("smoke.vault.deposit", () => depIxs(k.publicKey, true), [k]);
      mark("vault.deposit", { receipt: k.publicKey.toBase58(), sigDeposit: sigD });
      await conserve("the smoke's vault deposit");
    }
    const rcKey = new PublicKey(st.smoke["vault.deposit"].receipt), sigD = st.smoke["vault.deposit"].sigDeposit;
    const ra = await conn.getAccountInfo(rcKey, "confirmed"), rc = parsePvReceipt(Buffer.from(ra!.data)), v = await pendingInvariant(n, vKey, "the smoke's live-mark deposit"), ms = await slotMs();
    const wd = (shares: bigint) => simLive(async () => { const x = await vaultRefresh(bed.mani, true); return [...x.ixs, pvWithdraw(x.program, x.n.VA, { ...x.base, receipt: rcKey, destToken: fTok, burnShares: shares, spotAlign: x.spotAlign })]; });
    const s0 = BigInt(await conn.getSlot("confirmed")), want0 = pvWithdrawProblem(v, rc, rc.shares, s0)?.code ?? null, first = await wd(rc.shares);
    ck.ok(ra!.data.length === PV_RECEIPT_SIZE && rc.owner.equals(O) && rc.shares > 0n && want0 !== null && first.code === want0, `smoke vault: $1 into the NEW PercolatorVault ${vi.state} on the LIVE MARK with spotAlign (adapter cranks + RefreshLegs + DepositVault + ctx + feeds in one transaction) on the fresh receipt ${rcKey.toBase58()} (${sigD}) = ${rc.shares} of ${v.totalShares} shares; WithdrawVault right away (live mark) simulates ${first.name} (the client expects ${want0}: 501 lockup of ${v.lockupSlots} slots, 512 without a request)`);
    const exitArgs = { vault: vKey, vaultPortfolio: new PublicKey(vi.portfolio), matcherProgram: n.AMM, matcherCtx: ctxK };
    const gate0 = pvAmmExitGate(v, parsePortfolio((await acct(conn, exitArgs.vaultPortfolio))!)), x0 = await simulate(conn, O, [pvRequestVaultAmmExit(n.PV, exitArgs)]);
    ck.ok(v.totalPendingShares > 0n || (gate0.requestCode === 512 && x0.code === 512), `smoke vault AMM exit (op 7), nothing queued: simulates ${x0.name} (the client's gate: ${gate0.requestCode}; ${gate0.why})`);
    let sigR: string | null = null, unlock = rc.lastDepositSlot + v.lockupSlots;
    sigR = st.signatures["smoke.vault.request-withdraw"] ?? await sendLive("smoke.vault.request-withdraw", async () => { const x = await vaultRefresh(bed.mani, true); return [...x.ixs, pvRequestWithdraw(x.program, { ...x.base, receipt: rcKey, shares: rc.shares })]; });
    const rc2 = parsePvReceipt((await acct(conn, rcKey))!), v2 = await pendingInvariant(n, vKey, "the smoke's RequestWithdrawVault"), s1 = BigInt(await conn.getSlot("confirmed")), want1 = pvWithdrawProblem(v2, rc2, rc2.shares, s1)?.code ?? null, early = await wd(rc2.shares);
    if (rc2.withdrawUnlockSlot > unlock) unlock = rc2.withdrawUnlockSlot;
    ck.ok(rc2.pendingWithdrawShares === rc.shares && want1 !== null && early.code === want1, `smoke vault queue: RequestWithdrawVault of all ${rc.shares} shares on the LIVE MARK (${sigR}): exit cap $${U(rc2.exitCapPayout)}, request unlock slot ${rc2.withdrawUnlockSlot} (delay ${v.withdrawDelaySlots} = ~${Math.round((Number(v.withdrawDelaySlots) * ms) / 1000)} s), lockup until ${rc.lastDepositSlot + v.lockupSlots}; WithdrawVault now simulates ${early.name} (the client expects ${want1}: 501 lockup / 514 the request's timer)`);
    const g1 = pvAmmExitGate(v2, parsePortfolio((await acct(conn, exitArgs.vaultPortfolio))!)), x1 = await simulate(conn, O, [pvRequestVaultAmmExit(n.PV, exitArgs)]), c1 = await simulate(conn, O, [pvCancelVaultAmmExit(n.PV, exitArgs)]);
    const ctxNow = parseOracleAmmCtx((await acct(conn, ctxK))!);
    // since a5dd64b (#181 + #189; rounds 14-16 vault bytes, unchanged by 85709e4): op 8 is refused by the VAULT while anything is queued (round 13's vault let the dust through to the matcher: 608)
    mark("vault.op8-dust", { op7: x1.code, op8: c1.code, pending: g1.pending, exitRequestSlot: ctxNow.exitRequestSlot });
    ck.ok(g1.requestCode === 517 && x1.code === 517 && g1.cancelCode === 515 && c1.code === 515, `smoke vault AMM exit with a dust request queued (${g1.pending} pending shares; ctx exitRequestSlot ${ctxNow.exitRequestSlot}): op 7 simulates ${x1.name} (client ${g1.requestCode}); op 8 simulates ${c1.name} (client ${g1.cancelCode}: refused by the vault while shares are queued — #189, unchanged since round 14 (85709e4 keeps it); round 13's vault answered 608 from the matcher here)`);
    // #194 (85709e4): op 9 SettleMaturedWithdrawVault (permissionless, no owner signature) of the receipt BEFORE its unlock
    // is refused by the slot gates (501 lockup / 514 the request's timer) — simulate only, nothing of anybody else's is touched
    { const s9n = BigInt(await conn.getSlot("confirmed")), want9 = pvSettleProblem(v2, rc2, { owner: O, dest: { owner: O, mint: n.MINT, initialized: true }, quoteMint: n.MINT }, s9n)?.code ?? null;
      const s9 = await simLive(async () => { const x = await vaultRefresh(bed.mani, true); return [...x.ixs, pvSettleMaturedWithdraw(x.program, x.n.VA, { ...x.base, receipt: rcKey, destToken: fTok, spotAlign: x.spotAlign })]; });
      mark("vault.op9-early", { sim: s9.name, code: s9.code, want: want9 });
      ck.ok(!s9.ok && (s9.code === 501 || s9.code === 514) && s9.code === want9, `smoke vault #194: op 9 SettleMaturedWithdrawVault (no owner signature) of the queued receipt before its unlock (slot ~${s9n}; lockup until ${rc.lastDepositSlot + v.lockupSlots}, request unlock ${rc2.withdrawUnlockSlot}) simulates ${s9.name} (the client expects ${want9}: 501 lockup / 514 the request's timer)`); }
    mark("vault.queue", { receipt: rcKey.toBase58(), sigDeposit: sigD, sigRequest: sigR, shares: rc.shares, unlockSlot: unlock, slotMs: Math.round(ms) });
  }
  // (e3) the room the ctx leaves on top of the cross + canary inventory: an opening fill of maxFillQty that does not fit
  for (const [i, s] of bed.syms.entries()) {
    const m = parseMarket((await acct(conn, mK(s)))!), slot = ctx.slots.find((x) => x.marketId === m.marketId)!, takerIsLong = i === 0;
    const lpP = parsePortfolio((await acct(conn, bed.lp))!), inv = legQty(lpP, mK(s), takerIsLong ? SIDE.SHORT : SIDE.LONG), eqLp = lpP.capital + lpP.totalLockedMm, capIm = eqLp / AMM_ENTRY_IM_DIV;
    const invRoom = slot.maxInvQty > inv ? slot.maxInvQty - inv : 0n, capRoom = capIm > lpP.totalIm ? ((((capIm - lpP.totalIm) * 10_000n) / m.imBps) * 1_000_000n) / m.markPrice : 0n, room = invRoom < capRoom ? invRoom : capRoom;
    const txt = `the LP's initial margin $${U(lpP.totalIm)} of the $${U(capIm)} the entry cap allows leaves room for ${capRoom} more ${s} units; the slot's inventory ${inv} of maxInvQty ${slot.maxInvQty} leaves ${invRoom}`;
    if (slot.maxFillQty <= room) { ck.note(`smoke ${s} entry cap: ${txt} — a fill of maxFillQty ${slot.maxFillQty} FITS: no refusal to show on this side`); continue; }
    await freshen(bed.mani, s);
    const r = await simulate(conn, O, await fill(s, takerIsLong, slot.maxFillQty));
    ck.ok(!r.ok && (r.code === 609 || r.code === 602), `smoke ${s} entry cap: ${txt}; an opening ${takerIsLong ? "buy" : "sell"} of maxFillQty ${slot.maxFillQty} simulates ${r.name} (609 entry cap / 602 inventory cap)`);
  }
  // the round-15 ctx still quotes (immutable matcher) but its LP holds the dead shares' dust: an opening fill is refused
  if (!EXIT_PROOF) { const s = OLD_SYMS[0], mo = parseMarket((await acct(conn, oldKey(s)))!), f = await oldCtxFill(OLD_CROSS, oldKey(s), TRADE_MODE.NETTED, true, 100n, mo.markPrice * 2n), r = await simulate(conn, O, f.ixs);
    ck.ok(!r.ok, `smoke: an opening fill of 100 units against the OLD ctx ${short(OLD_CTX)} of the round-15 ${s} market (taker: the emptied round-15 cross) simulates ${r.name.slice(0, 90)}${r.code === 609 || r.code === 603 || r.code === 602 ? " (the OracleAmm itself: its LP holds only the dead shares' dust)" : " (refused before the matcher)"}: nobody can open against the round-15 LP any more`); }
  // (f) both keepers and the liquidator seen on the new manifest; (g) funding moving
  const ident = crypto.createHash("sha256").update([n.P.toBase58(), n.DEX.toBase58(), ...bed.syms.map((s) => bed.mani.markets[s].market).sort()].join("|")).digest("hex").slice(0, 16);
  const healthPath = process.env.R16_LIQ_HEALTH ?? path.join(os.tmpdir(), `lean-liquidator-${ident}.health.json`);
  const feePayerOf = async (market: PublicKey, k = 6): Promise<string[]> => {
    const out: string[] = [];
    for (const sg of await conn.getSignaturesForAddress(market, { limit: k }, "confirmed").catch(() => [])) { const tx = await conn.getTransaction(sg.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null); const kk = tx?.transaction.message.getAccountKeys().get(0)?.toBase58(); if (kk) out.push(kk); }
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
    if (!liqSeen) try { const h = JSON.parse(fs.readFileSync(healthPath, "utf8")); if (h.live && Date.now() - Number(h.updatedMs) < 60_000 && String(h.cluster).startsWith(CLUSTER === "devnet" ? "devnet" : "mainnet")) liqSeen = `health file ${healthPath}: live, pid ${h.pid}, code ${h.code}, ${h.ticks} ticks, updated ${Math.round((Date.now() - Number(h.updatedMs)) / 1000)} s ago`; } catch { /* not there yet */ }
    if (seen.size === bed.syms.length && liqSeen && i >= 8) break;
    if ((Date.now() - t0) / 1000 > SMOKE_WAIT_S) break;
    if (i % 10 === 0) say(`    waiting for the keepers / liquidator on ${path.basename(NEW_MANI_PATH)} (${Math.round((Date.now() - t0) / 1000)} of ${SMOKE_WAIT_S} s; keepers seen: ${[...seen.keys()].join(", ") || "none"}; liquidator: ${liqSeen ? "yes" : "no"}) …`);
    await sleep(5000);
  }
  for (const s of bed.syms) ck.ok(seen.has(s), `smoke ${s} keeper: ${seen.get(s) ?? `NOT SEEN within ${SMOKE_WAIT_S} s — start it (scripts/lean-r5-keepers-start.sh picks ${path.basename(NEW_MANI_PATH)}) and run this script again: it resumes here`}`);
  ck.ok(!!liqSeen, `smoke liquidator: ${liqSeen || `NOT SEEN (${healthPath} missing, stale or not live) — start it (scripts/lean-r5-liquidator-start.sh) and run this script again`}`);
  for (const s of bed.syms) {
    const m = parseMarket((await acct(conn, mK(s)))!), f0 = first.get(s)!.fund, f1 = bed.mani.markets[s].initPrice ? oracleFundingNetE6(m, BigInt(bed.mani.markets[s].initPrice)) : null;
    ck.ok(f1 !== null, `smoke ${s} funding: cap ${m.maxFund8hBps} bps / 8 h; net funding since birth ${f1 === null ? "n/a" : `${f1} micro-USD per unit`}${f0 !== null && f1 !== null && f0 !== f1 ? `, moved by ${f1 - f0} during the smoke` : ""}`);
  }
  // (h) the taker's collateral back to the wallet
  if (!done("defunded")) {
    const p = parsePortfolio((await acct(conn, bed.taker))!);
    if (openLegs(p).length) ck.ok(false, `smoke: ${bed.takerName} still holds [${openLegs(p).map((l) => `${l.sideName} ${l.rawBasis}`).join(", ")}]: its collateral stays until it is closed (run again)`);
    else { const sig = p.capital > 0n ? await send("smoke.defund-taker", [withdrawCollateral(n.P, n.VA, { portfolio: bed.taker, owner: O, destToken: fTok, amount: p.capital })]) : null; mark("defunded", { sig, back: p.capital });
      ck.ok(true, `smoke: ${bed.takerName} emptied again ($${U(p.capital)} back to the wallet${sig ? `, ${sig}` : ""}); the fills cost $${U(TAKER_USD - p.capital)} of spread and fees`); await conserve("the smoke's fills"); }
  }
}

(async () => {
  say(`R16-MIGRATE ${MODE.toUpperCase()}${EXIT_PROOF ? " EXIT-PROOF (burn-verifiable close-out of a round-16 manifest)" : ""}${FINISH ? " (--finish-smoke)" : ""} on ${CLUSTER}: ${path.relative(REPO, MANI_PATH)} (round ${old.round}) -> ${path.relative(REPO, NEW_MANI_PATH)}, state ${EXEC ? path.relative(REPO, STATE_PATH) : "(none: DRY)"}; NEW program ids from ${BUILD} (the ${LEAN_REV} pins), new keys ${KEY_DIR}; new pools: insurance cooldown ${INS_COOLDOWN} + delay ${INS_DELAY} / buffer delay ${BUF_DELAY} slots; new vault: lockup ${VAULT_LOCKUP} + delay ${VAULT_DELAY}; ctx cooldown ${AMM_COOLDOWN}`);
  await assertCluster(conn, CLUSTER);
  if (MULTILEG) {
    for (const p of LEAN_PROGRAMS) { const h = await programCodeHash(conn, OLD_PROG[p], LEAN_CODE[p].len); ck.ok(!!h && h.sha256 === LEAN_CODE[p].sha256 && h.restZero, `multileg bed ${p} ${OLD_PROG[p].toBase58()}: code == abi.ts pin ${LEAN_CODE[p].sha256.slice(0, 16)}…`); }
    if (ck.fails.length) throw new Error("the bed does not run the pinned ELFs: STOP");
    fs.mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
    const takerKey = st.smokeTaker ?? keypairFile(`${KEY_DIR}/r16-smoke-taker.json`, true).kp.publicKey.toBase58(); st.smokeTaker = takerKey; saveState();
    await smoke({ mani: old, syms: NEW_SYMS, ctx: OLD_CTX, lp: OLD_LP, cross: OLD_CROSS, taker: new PublicKey(takerKey), takerName: "smoke taker" }, "multileg");
    const tp = parsePortfolio((await acct(conn, new PublicKey(takerKey)))!), sends = Object.keys(st.signatures).filter((k) => k === "smoke.cross.withdraw").length;
    ck.ok(!openLegs(tp).length && tp.capital === 0n, `multileg: the smoke taker ${takerKey} ends flat with capital $${U(tp.capital)}; multi-leg withdraw signatures recorded: ${sends} (${st.signatures["smoke.cross.withdraw"] ?? "-"})`);
    await conserve("--multileg-only");
    say(`\nR16-MIGRATE DEVNET --multileg-only: ${ck.pass} ok, ${ck.fails.length} failed (state ${STATE_PATH})`);
    process.exit(ck.fails.length ? 1 : 0);
  }
  if (FINISH) {
    const nm = adoptNew(); if (!nm) throw new Error(`${NEW_MANI_PATH} does not exist`);
    const all = (await finishQueue(nm, NEW_SYMS, QUEUE_WAIT_S)) && (await finishVault(nm, QUEUE_WAIT_S));
    const c = await conserve("--finish-smoke");
    if (all && !ck.fails.length) { const m2 = readManifest(NEW_MANI_PATH); m2.smoke = { ...(m2.smoke ?? {}), queueFinishedAt: new Date().toISOString(), queueFinished: true, conservation: c.line, checks: st.smoke }; m2.signatures = { ...(m2.signatures ?? {}), ...Object.fromEntries(Object.entries(st.signatures).filter(([k]) => k.startsWith("smoke.")).map(([k, v]) => [`r16.${k}`, v])) }; writeManifest(NEW_MANI_PATH, m2); st.steps.queueFinished = { at: new Date().toISOString() }; saveState(); }
    say(`\nR16-MIGRATE ${MODE.toUpperCase()} --finish-smoke: ${ck.pass} ok, ${ck.fails.length} failed${all ? "" : " — a request is still locked: run it again later"}`);
    process.exit(ck.fails.length ? 1 : 0);
  }

  // ------------------------------------------------------------------ 0 preflight
  say("\n[0 preflight]");
  if (!EXIT_PROOF) say(`  OPERATOR: the round-15 keepers and liquidator keep running through steps 1-3 (oracle fresh, the open cross protected; this script also cranks Pyth itself when a mark is older than 25 slots). Stop them AFTER step 3 and BEFORE step 4 (pause files first: cron restarts them). The numbered steps are printed at the end of the DRY.`);
  say(`\n[0a the round-${OLD_ROUND} programs (immutable: code == ${path.basename(MANI_PATH)}, upgrade authority burned)]`);
  for (const p of LEAN_PROGRAMS) {
    const id = OLD_PROG[p], h = await programCodeHash(conn, id, OLD_CODE[p].len);
    if (!h) throw new Error(`${p} ${id.toBase58()} is not an upgradeable program`);
    const codeOk = h.sha256 === OLD_CODE[p].sha256 && h.restZero;
    ck.ok(codeOk && (h.authority === null || (DEVNET && h.authority === O.toBase58())), `round-${OLD_ROUND} ${p} ${id.toBase58()}: code sha256 ${h.sha256.slice(0, 16)}… ${codeOk ? "==" : "!="} the ${path.basename(MANI_PATH)} record (${OLD_CODE[p].len} B), upgrade authority ${h.authority === null ? "NONE (burned): nothing is upgraded, the exits below run on this code" : `${h.authority}${h.authority === O.toBase58() ? " (the funder: a devnet mirror that was not burned)" : " — UNEXPECTED"}`}`);
  }
  const solNeed = { programs: 0, maxBuf: 0, leftover: 0 };
  const newState = {} as Record<LeanProgram, NewState>;
  if (!EXIT_PROOF) {
    say(`\n[0b the six NEW programs (${LEAN_REV}; key dir ${KEY_DIR}; ELFs ${BUILD})]`);
    if ([`${HOME}/.config/solana/lean-v2`, `${HOME}/.config/solana/lean-v2-d8dee78`, `${HOME}/.config/solana/lean-v2-1fe22d9`, `${HOME}/.config/solana/lean-v2-a5dd64b`, `${HOME}/.config/solana/lean-v2-a653dcf`].some((d) => path.resolve(KEY_DIR) === path.resolve(d))) throw new Error("R16_KEY_DIR must not be the round-11 / round-12 / round-14 / round-15 key dir (their program keys are the burned ids)");
    for (const p of LEAN_PROGRAMS) {
      const f = elfOf(p), sz = fs.existsSync(f) ? fs.statSync(f).size : -1, sha = sz >= 0 ? crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex") : "";
      const ns = await newProgState(p); newState[p] = ns.state;
      const progRent = (await conn.getMinimumBalanceForRentExemption(36)) + (await conn.getMinimumBalanceForRentExemption(45 + LEAN_CODE[p].len)), bufRent = await conn.getMinimumBalanceForRentExemption(37 + LEAN_CODE[p].len);
      if (ns.state !== "pin") { solNeed.programs += progRent; if (bufRent > solNeed.maxBuf) solNeed.maxBuf = bufRent; }
      const lb = await leftoverBuffer(p); if (lb) solNeed.leftover += lb.lamports;
      const reused = ns.id ? Object.values(OLD_PROG).some((x) => x.equals(ns.id!)) : false;
      ck.ok(sz === LEAN_CODE[p].len && sha === LEAN_CODE[p].sha256 && ns.state !== "other" && !reused && (ns.state !== "pin" || ns.h?.authority === O.toBase58()),
        `${p}: LOCAL ELF ${sz} B sha256 ${sha.slice(0, 16)}… ${sz === LEAN_CODE[p].len && sha === LEAN_CODE[p].sha256 ? "==" : "!="} abi.ts PIN ${LEAN_CODE[p].len} B ${LEAN_CODE[p].sha256.slice(0, 16)}…; NEW id ${ns.id?.toBase58() ?? "(key generated in step 1)"} ${ns.state === "pin" ? `ALREADY DEPLOYED == the pin, authority ${ns.h?.authority}` : ns.state === "absent" ? `to deploy in step 1: ${sol(progRent)} SOL of rent kept + a transient ${sol(bufRent)} SOL buffer (refunded)` : "holds OTHER code — STOP"}${reused ? " — REUSES a round-15 id: STOP" : ""}${lb ? `; a deploy buffer of an interrupted run exists (${sol(lb.lamports)} SOL${lb.ours ? ", resumed by step 1" : ", NOT ours"})` : ""}`);
    }
  }
  let { w, s: sc, all: blk } = await gate("the preflight", false);
  const done4 = !!st.steps.newMarkets;
  say(`\n[0c the round-${OLD_ROUND} markets]`);
  for (const s of OLD_SYMS) {
    const x = w.markets.get(old.markets[s].market); if (!x) throw new Error(`old ${s} market ${old.markets[s].market} not found on the Dex`);
    const m = x.m, e = old.markets[s];
    const oracleOk = m.oracleAuth.equals(deriveOracleAuth(ADP, new PublicKey(e.adapterCfg))[0]), insOk = m.insuranceAuth?.toBase58() === e.insPool, bufOk = m.bufferAuth?.toBase58() === e.bufPool, rewOk = m.rewardRecipient.equals(deriveRewAuth(OLDN.RM, new PublicKey(e.rewardCfg))[0]);
    ck.ok(oracleOk && insOk && bufOk && rewOk, `old ${s} ${x.key.toBase58()} (id ${m.marketId}): ${m.statusName}, mark $${U(m.markPrice)}, oracle age ${w.slot - m.lastOracleSlot} slots, oi ${m.oiLong}/${m.oiShort}, IM ${m.imBps} / MM ${m.mmBps}; insurance $${U(m.insurance)} (fronted $${U(m.insFronted)}), buffer $${U(m.buffer ?? 0n)}, reward pot $${U(m.rewardAccrued)}; all four authorities program-derived`);
    if (!st.steps.closed) ck.ok(m.status === STATUS.ACTIVE, `old ${s}: ACTIVE (the close-out needs live markets)`);
  }
  say(`\n[0d every account of insurance_module ${INSM.toBase58()}, percolator_vault ${PV.toBase58()}, oracle_amm_matcher ${AMM.toBase58()}]`);
  const viewOfPool = (pk: string) => { const i = OLD_POOLS.get(pk), mk = i ? w.markets.get(i.market.toBase58()) : undefined; return i && mk ? { i, view: insPoolView(i.kind, { insurance: mk.m.insurance, insFronted: mk.m.insFronted, buffer: mk.m.buffer ?? 0n }) } : null; };
  let poolCash = 0n, receiptRent = 0n;
  for (const p of sc.pools.filter((x) => x.ours)) {
    const i = OLD_POOLS.get(p.key.toBase58())!, rs = sc.receipts.filter((r) => r.pool.equals(p.key)), sum = rs.reduce((a, r) => a + r.shares, 0n), v = viewOfPool(p.key.toBase58());
    say(`  round-${OLD_ROUND} ${i.s} ${kindName(i.kind)} pool ${p.key.toBase58()} (${p.size} B, kind ${p.kind}, cooldown ${p.cooldown}, withdraw delay ${p.delay}): cash $${U(v?.view.insurance ?? 0n)}${i.kind === 0 ? ` + fronted $${U(v?.view.insFronted ?? 0n)}` : ""}; totalShares ${p.totalShares} = receipts ${sum} + ${p.totalShares - sum} dead`);
    for (const r of rs) { const val = v ? insShareValue(r.shares, p.totalShares, v.view).cash : 0n; if (r.ours) { poolCash += val; receiptRent += BigInt(r.lamports); }
      say(`    ${r.ours ? "ours       " : "THIRD PARTY"} receipt ${r.key.toBase58()} owner ${r.owner.toBase58()}: ${r.shares} shares = $${U(val)} cash${r.pending > 0n ? `, ${r.pending} queued until slot ${r.unlock}${w.slot >= r.unlock ? " (MATURED)" : ""}, exit cap $${U(r.cap)}` : ", nothing queued"}`); }
  }
  ck.ok(sc.pools.filter((x) => x.ours).length === OLD_POOLS.size, `the ${OLD_POOLS.size} round-${OLD_ROUND} pools of the manifest are accounts of the insurance module (${sc.pools.length} pool(s) and ${sc.receipts.length} receipt(s) of that layout in all; the others belong to retired rounds: not touched)`);
  for (const v of sc.vaults) {
    const lp = w.pfls.find((x) => x.key.equals(v.portfolio));
    say(`  vault ${v.key.toBase58()}${v.key.equals(OLD_VAULT) ? ` (the round-${OLD_ROUND} LP vault)` : ""}: ${v.size} B, bound to ctx ${v.ctx ? `${short(v.ctx)} (${v.ctxSize} B)` : "none"}, totalShares ${v.totalShares}, totalPendingShares ${v.totalPending} (${v.receipts.length} receipt(s)), lockup ${v.lockup}, withdraw delay ${v.delay}, portfolio ${v.portfolio.toBase58()} ${lp ? `NAV $${U(lp.p.capital + lp.p.totalLockedMm)} [${legsStr(w, lp.p)}]` : "(not on this Dex)"}`);
    for (const r of v.receipts) say(`    ${r.ours ? "ours       " : "THIRD PARTY"} vault receipt ${r.key.toBase58()} owner ${r.owner.toBase58()}: ${r.shares} shares, last deposit slot ${r.lastDeposit} (lockup until ${r.lastDeposit + v.lockup}${w.slot >= r.lastDeposit + v.lockup ? ": passed" : ""})${r.pending > 0n ? `, ${r.pending} queued until slot ${r.unlock}, exit cap $${U(r.cap)}` : ", nothing queued"}`);
  }
  { const ov = sc.vaults.find((x) => x.key.equals(OLD_VAULT));
    if (ov) {
      const ourP = ov.receipts.filter((r) => r.ours).reduce((a, r) => a + r.pending, 0n), forP = ov.receipts.filter((r) => !r.ours).reduce((a, r) => a + r.pending, 0n);
      const cb = await acct(conn, OLD_CTX), cx = cb ? parseOracleAmmCtx(cb) : null;
      const exitState = !cx ? "ctx NOT READABLE" : cx.exitRequestSlot === 0n ? "no AMM exit armed (exitRequestSlot 0)" : `AMM exit ARMED: exitRequestSlot ${cx.exitRequestSlot}, exitUnlockSlot ${cx.exitUnlockSlot}${w.slot >= cx.exitUnlockSlot ? " (PASSED: the AMM quotes reduce-only)" : ""}`;
      ck.ok(forP === 0n && ov.totalPending === ourP + forP, `#194 round-${OLD_ROUND} vault ${short(ov.key)}: totalPendingShares ${ov.totalPending} = ours ${ourP} + FOREIGN ${forP} (${ov.receipts.filter((r) => !r.ours && r.shares > 0n).length} foreign receipt(s) with shares); ${exitState}. The wind-down never sends op 7 / op 8 / op 9 (WithdrawVault of our shares with the LP flat; ${OLD_ROUND <= 15 ? `the round-${OLD_ROUND} vault has no op 9: only a share's owner can clear it` : `the round-${OLD_ROUND} vault has op 9, never sent here`}), so a queued share cannot block it; a FOREIGN queued share is still a third party = STOP`);
    }
  }
  for (const c of sc.ctxs) say(`  ${c.cls === "ours" ? "ours       " : c.cls === "dead" ? "dead       " : c.cls === "third" ? "THIRD PARTY" : "UNKNOWN    "} ctx ${c.key.toBase58()} ${c.size} B: LP ${c.lp ? `${c.lp.toBase58()} ${c.lpRow ? `(owner ${short(c.lpRow.p.owner)}, equity $${U(c.lpRow.p.capital + c.lpRow.p.totalLockedMm)}, [${legsStr(w, c.lpRow.p)}])` : "(NOT a portfolio of this Dex)"}` : "none"}${c.key.equals(OLD_CTX) ? `  <- the round-${OLD_ROUND} ctx` : ""}`);
  ck.ok(sc.unknown.length === 0, `the three programs own: ${sc.pools.length} pool(s), ${sc.receipts.length} pool receipt(s), ${sc.vaults.length} ${PV_VAULT_SIZE} B vault(s), ${sc.pvReceipts.length} vault receipt(s), ${sc.ctxs.length} ctx(s) of ${ORACLE_AMM_CTX_SIZE} B; ${sc.oldLayouts} account(s) of older layouts / frozen vaults (nothing to do), ${sc.zeroed} never-used zeroed, ${sc.closed} closed${sc.unknown.length ? `, and UNKNOWN: ${sc.unknown.join(", ")}` : ""}`);
  say(`\n[0e who is on the round-${OLD_ROUND} Dex]`);
  const notes: string[] = [];
  for (const r of w.pfls) {
    const eq = r.p.capital + r.p.totalLockedMm;
    if (!r.ours && eq === 0n && !openLegs(r.p).length) continue;
    say(`  ${r.ours ? "ours       " : r.name === "liquidator" ? "liquidator " : r.p.owner.equals(O) ? "funder      " : "THIRD PARTY"} ${r.key.toBase58()} ${r.name} (owner ${short(r.p.owner)}): capital $${U(r.p.capital)} + locked $${U(r.p.totalLockedMm)}; ${legsStr(w, r.p)}${r.pend !== 0n ? `, unsettled $${U(r.pend)}` : ""}`);
    if (!r.ours && r.name !== "liquidator" && !openLegs(r.p).length) notes.push(`${r.key.toBase58()} (owner ${r.p.owner.toBase58()}) $${U(eq)}`);
  }
  if (notes.length) ck.note(`collateral WITHOUT a leg on ${notes.length} portfolio(s) that are not in the manifest — not a stop: the core program and the Dex are not touched, their owners withdraw whenever they like, this script never names them: ${notes.join("; ")}`);
  const liqRows = w.pfls.filter((r) => r.name === "liquidator");
  for (const r of liqRows) ck.note(`OPERATOR ITEM: the round-${OLD_ROUND} liquidator takeover portfolio ${r.key.toBase58()} (owner ${r.p.owner.toBase58()}) holds $${U(r.p.capital + r.p.totalLockedMm)} [${legsStr(w, r.p)}] — ours, but the LIQUIDATOR key's (this script signs with the funder only): withdraw it with that key once the round-${OLD_ROUND} liquidator is stopped; the new Dex gets a new takeover portfolio of $${U(LIQ_USD)} in step 4 (inside the reserve)`);
  const third = blk.filter((b) => b.third), mineLeft = blk.filter((b) => !b.third);
  ck.ok(third.length === 0, `THIRD-PARTY GATE: ${third.length ? `STOP, nothing is sent — ${third.map((b) => b.text).join("; ")}` : `nobody else holds a receipt in the four round-${OLD_ROUND} pools, a share of the round-${OLD_ROUND} vault, or a leg on the round-${OLD_ROUND} Dex (${w.pfls.filter((r) => !r.ours).length} other portfolio(s), ${liqRows.length} of them the liquidator's)`}`);
  say(`  still to do (ours, steps 2-3): ${mineLeft.length ? mineLeft.map((b) => b.text).join("; ") : "nothing"}`);
  const funderUsdc = await tokenBal(fTok), funderSol = await conn.getBalance(O);
  const funder0 = st.funderUsdc0 !== undefined ? BigInt(st.funderUsdc0) : funderUsdc;

  say("\n[0f the money, the waits and the plan]");
  const legs0 = oldLegs(w), lp0 = row(w, OLD_LP), ov = sc.vaults.find((v) => v.key.equals(OLD_VAULT)), ourVaultRc = (ov?.receipts ?? []).filter((r) => r.ours);
  for (const l of legs0) say(`  to close: ${l.r.name} ${l.takerIsLong ? "LONG" : "SHORT"} ${l.qty} ${l.sym} (~$${U(notionalAtMark(l.qty, w.markets.get(l.market.toBase58())!.m.markPrice))})`);
  const lpMatch = OLD_SYMS.every((s) => { const mk = oldKey(s), net = (side: number) => legs0.filter((l) => l.market.equals(mk) && l.takerIsLong === (side === SIDE.LONG)).reduce((a, l) => a + l.qty, 0n); return legQty(lp0.p, mk, SIDE.SHORT) === net(SIDE.LONG) && legQty(lp0.p, mk, SIDE.LONG) === net(SIDE.SHORT); });
  ck.ok(lpMatch || !!st.steps.closed, `the round-${OLD_ROUND} LP ${OLD_LP.toBase58()} (our vault's) [${legsStr(w, lp0.p)}] holds exactly the other side of our ${OLD_TAKERS.length} position(s): closing them leaves it flat${lpMatch ? "" : " — NOT SO: somebody else trades against the LP (see 0e)"}`);
  const takersEq = OLD_TAKERS.reduce((a, k) => a + equityOf(row(w, k)), 0n), lpEq = equityOf(lp0);
  const vaultShares = ourVaultRc.reduce((a, r) => a + r.shares, 0n), vaultValue = ov && ov.totalShares > 0n ? (vaultShares * lpEq) / ov.totalShares : 0n;
  const closeFees = legs0.reduce((a, l) => { const m = w.markets.get(l.market.toBase58())!.m; return a + (2n * notionalAtMark(l.qty, m.markPrice) * m.tradeFeeBps) / 10_000n; }, 0n);
  const estRecovered = funderUsdc - funder0 + (st.steps.withdrawn ? 0n : poolCash + takersEq + vaultValue - closeFees);
  const targetOf = (recovered: bigint) => (recovered > RESERVE ? ((recovered - RESERVE) / 10n / 10_000n) * 10_000n : 0n);
  const estTarget = st.steps.target ? BigInt(st.steps.target.target) : process.env.TARGET_USD ? parseUsd(process.env.TARGET_USD) : targetOf(estRecovered);
  const ourPoolRc = sc.receipts.filter((r) => r.ours && OLD_POOLS.has(r.pool.toBase58()));
  say(`  comes back: ${ourPoolRc.filter((r) => r.shares > 0n).length} pool receipt(s) (insurance + buffer) $${U(poolCash)} (cash value) + cross${OLD_CANARY ? " + canary" : ""} $${U(takersEq)} + our vault shares $${U(vaultValue)} (${vaultShares} of ${ov?.totalShares ?? 0n}, LP equity $${U(lpEq)}) - closing fees ~$${U(closeFees)}${funderUsdc !== funder0 ? ` + already in the wallet $${U(funderUsdc - funder0)}` : ""} = ~$${U(estRecovered)}; plus ${sol(receiptRent + ourVaultRc.reduce((a, r) => a + BigInt(r.lamports), 0n))} SOL of receipt rent`);
  say(`  left behind: the 1,000 dead shares of each of the four round-${OLD_ROUND} pools and of the round-${OLD_ROUND} vault (~$0.005), the old markets' reward pots ($${U(OLD_SYMS.reduce((a, s) => a + w.markets.get(old.markets[s].market)!.m.rewardAccrued, 0n))}), the rent of the old pools / vault / ctx / markets / programs (immutable: no close)`);
  say(`  NEW per-target size: floor(($${U(estRecovered)} - $${U(SMOKE_USD)} smoke reserve - $${U(CANARY_USD)} new canary - $${U(LIQ_USD)} new liquidator takeover portfolio) / 10) to the cent = $${U(estTarget)} x 10 = $${U(10n * estTarget)}: insurance receipts x 2, buffer receipts x 2, cross portfolio + vault LP = 6 targets; the funder's own $${U(funder0)} USDC is not used${st.steps.target ? " — FIXED in the state file" : process.env.TARGET_USD ? `; TARGET_USD=${process.env.TARGET_USD} overrides` : ". An estimate until step 3 has everything back; step 4 fixes it in the state file"}`);
  say(`  TARGET's anchor: BASELINE = the funder's USDC at the first passing preflight of the executing run (${st.funderUsdc0 !== undefined ? `fixed: $${U(funder0)}` : `now $${U(funderUsdc)}`}); RECOVERED = the wallet after step 3 - BASELINE. The wallet must neither receive nor send USDC from elsewhere until step 4 prints TARGET`);
  const ms0 = await slotMs();
  const oldDelay = [...[...OLD_POOLS.values()].map((p) => p.delay), ov?.delay ?? 0n].reduce((a, x) => (x > a ? x : a), 0n);
  say(`  WAITS at ${ms0.toFixed(0)} ms / slot: (1) the round-${OLD_ROUND} withdraw queues (requested together in step 3): ${oldDelay} slots = ~${((Number(oldDelay) * ms0) / 60_000).toFixed(1)} min; (2) the old vault's lockup ${ov?.lockup ?? 0n} slots after our last deposit: ${ourVaultRc.some((r) => w.slot < r.lastDeposit + (ov?.lockup ?? 0n)) ? "NOT yet passed" : "passed"}; (3) six program deploys (~${LEAN_PROGRAMS.reduce((a, p) => a + Math.ceil(LEAN_CODE[p].len / 1000), 0)} write transactions); (4) step 6: the $1 receipts wait ${INS_DELAY > BUF_DELAY ? INS_DELAY : BUF_DELAY} slots (pools) and ${VAULT_LOCKUP > VAULT_DELAY ? VAULT_LOCKUP : VAULT_DELAY} slots (vault), then --finish-smoke`);
  if (!EXIT_PROOF) {
    const rents = await Promise.all([MARKET_SIZE, ADAPTER_CFG_SIZE, REWARD_CFG_SIZE_PINNED, 165, MODULE_INS_RECEIPT_SIZE, ORACLE_AMM_CTX_SIZE, PORTFOLIO_SIZE, PV_VAULT_SIZE, PV_RECEIPT_SIZE, 136].map((n) => conn.getMinimumBalanceForRentExemption(n)));
    const perMarket = rents[0] + rents[1] + rents[2] + 3 * rents[3] + 2 * rents[4] + 2 * Number(INS_POOL_MIN_RENT_LAMPORTS), newRent = 2 * perMarket + rents[5] + 4 * rents[6] + rents[7] + rents[3] + rents[8] + rents[9] + rents[3], smokeRent = 4 * rents[4] + rents[8] + rents[6];
    const spend = solNeed.programs + (done4 ? 0 : newRent) + 60_000_000, peak = spend + solNeed.maxBuf + (done4 ? 0 : smokeRent);
    st.solPlan = { programs: solNeed.programs, maxBuf: solNeed.maxBuf, newRent, smokeRent };
    ck.ok(funderSol > peak, `SOL: the funder holds ${sol(funderSol)}. SIX DEPLOYS: ${sol(solNeed.programs)} SOL of program + ProgramData rent KEPT (${LEAN_PROGRAMS.filter((p) => newState[p] !== "pin").length} still to deploy, ${LEAN_PROGRAMS.reduce((a, p) => a + (newState[p] !== "pin" ? LEAN_CODE[p].len : 0), 0)} B of code) + a transient write buffer of at most ${sol(solNeed.maxBuf)} SOL (one at a time, refunded by its deploy) + ~0.06 of fees${solNeed.leftover ? ` (+ ${sol(solNeed.leftover)} SOL already sitting in interrupted buffers)` : ""}; new accounts ${sol(done4 ? 0 : newRent)} (Dex + its vault, 2 markets with adapter cfg / reward cfg / 3 token accounts / 2 pools / 2 receipts, ctx, vault state + portfolio + fee account + receipt, cross / canary / liquidator / smoke portfolios); smoke receipts ${sol(smokeRent)} (returned) => ~${sol(spend)} SOL spent or locked, ~${sol(peak)} SOL at the peak; ${sol(receiptRent)} comes back from the old pool receipts`);
  }
  if (!done4 && !EXIT_PROOF) {
    say("\n[0g the deploy runbook's own DRY with the environment of step 4 (it plans NEW program ids and a NEW Dex — exactly what step 1 + 4 do; its USDC totals use PRIZE_USD = the estimated TARGET)]");
    const tmpKeys = fs.mkdtempSync(path.join(os.tmpdir(), "r16-dry-keys-"));
    const r = spawnSync("npx", ["tsx", `${REPO}/scripts/lean-v2-deploy.ts`], { encoding: "utf8", env: { ...deployEnv(estTarget > 0n ? estTarget : 1_000_000n), V2_KEY_DIR: tmpKeys, V2_MANIFEST: path.join(tmpKeys, "dry.json"), V2_REF_MANIFEST: DEVNET ? `${REPO}/lean-mainnet-v12.json` : MANI_PATH, ...(DEVNET ? { SOLANA_RPC_URL: `https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}` } : {}) }, maxBuffer: 1 << 26, cwd: REPO });
    fs.rmSync(tmpKeys, { recursive: true, force: true });
    const lines = `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter((l) => l.trim() && !/npm warn/.test(l));
    for (const l of lines.filter((l) => /^\s*FAIL|PLAN (deploy|cross|OracleAmm|PercolatorVault|portfolio (ammLp|userCross)|BTC: CreateMarket|BTC insurance|BTC buffer)|NOTE (CROSS|censorship|AMM entry cap)|V2-DEPLOY|ERR|bands at|market-birth/.test(l))) say(`  | ${l.slice(0, 1500)}`);
    ck.ok(r.status === 0, `lean-v2-deploy.ts DRY (${LEAN_REV}; V2_ROUND=16 IM_BPS=${IM_BPS} MM_BPS=${MM_BPS} PRIZE_LEVERAGE=${LEVERAGE} INSURANCE_AUTH=module INS_COOLDOWN_SLOTS=${INS_COOLDOWN} INS_WITHDRAW_DELAY_SLOTS=${INS_DELAY} BUFFER_AUTH=module BUFFER_WITHDRAW_DELAY_SLOTS=${BUF_DELAY} VAULT_LOCKUP_SLOTS=${VAULT_LOCKUP} VAULT_WITHDRAW_DELAY_SLOTS=${VAULT_DELAY} AMM_COOLDOWN_SLOTS=${AMM_COOLDOWN} PRIZE_USD=BUFFER_USD=${U(estTarget)} LIQ_USD=${U(LIQ_USD)}${DEVNET ? "; its DRY always reads mainnet" : ""}) exited ${r.status}`);
    const lv = /against the OracleAmm = (\d+)\.(\d\d)x/.exec(lines.find((l) => /PLAN cross portfolio/.test(l)) ?? "");
    const planLev = lv ? BigInt(lv[1]) * 10_000n + BigInt(lv[2]) * 100n : null;
    ck.ok(planLev !== null && planLev >= MIN_CROSS_LEV_BPS, `standing rule, max risk: the planned cross position is ${planLev === null ? "UNREADABLE" : fmtX(planLev)} >= ${fmtX(MIN_CROSS_LEV_BPS)} inside the AMM's entry cap (single cross long BTC + short ETH vs the AMM; canary $${U(CANARY_USD)}; funding on; maxFrontBps 5000; reward auctions; liquidator)`);
  }
  say(`\n[0h simulations on the present state]`);
  const tops: string[] = []; let topNeed = 0n;
  if (legs0.length && !st.steps.closed) {
    for (const s of OLD_SYMS) { const m = parseMarket((await acct(conn, oldKey(s)))!), age = BigInt(await conn.getSlot("confirmed")) - m.lastOracleSlot; if (age > 150n) say(`  (old ${s}: oracle age ${age} slots — ${EXEC ? "step 2 cranks it" : "the DRY sends nothing, a close simulation may answer 106 / 300"})`); }
    const tmap = new Map<string, Awaited<ReturnType<typeof topUp>>>();
    for (const k of OLD_TAKERS) { const t = await topUp(w, row(w, k)); tmap.set(k.toBase58(), t); if (t) { tops.push(`${row(w, k).name} $${U(t.need)}`); topNeed += t.need; ck.ok(t.wallet >= topNeed, `step 2 will top up first — ${t.text}`); } }
    for (const l of legs0) { const c = await closeIxs(l.r.key, l.market, l.takerIsLong, l.qty), t = tmap.get(l.r.key.toBase58()), bare = t ? await simulate(conn, O, c.ixs) : null;
      if (t && t.wallet < t.need) { ck.note(`close ${l.r.name} ${l.takerIsLong ? "LONG" : "SHORT"} ${c.q} ${l.sym}: WITHOUT the top-up it simulates ${bare!.name}; WITH it: not simulated — the wallet cannot fund the $${U(t.need)} yet`); continue; }
      const r = await simulate(conn, O, [...(t ? t.ixs : []), ...c.ixs]);
      ck.ok(r.ok || r.code === 106 || r.code === 300, `${t ? `[after the top-up of $${U(t.need)} in the same simulated transaction; WITHOUT it: ${bare!.name}] ` : ""}close ${l.r.name} ${l.takerIsLong ? "LONG" : "SHORT"} ${c.q}${c.q < l.qty ? ` (a maxFillQty slice of ${l.qty}: ${Math.ceil(Number(l.qty) / Number(c.q))} fills)` : ""} ${l.sym} reduce-only (mode 1) against the round-${OLD_ROUND} ctx simulates ${r.name} (${r.cu} CU)${r.ok ? "" : " — a stale oracle / Pyth feed only: step 2 cranks before every fill"}`); }
  }
  for (const r of ourPoolRc.filter((x) => x.shares > 0n && x.pending === 0n)) { const i = OLD_POOLS.get(r.pool.toBase58())!;
    const sim = await simulate(conn, O, [insRequestWithdraw(INSM, { market: i.market, receipt: r.key, owner: O, poolCooldownSlots: i.cooldown, poolWithdrawDelaySlots: i.delay, poolKind: i.kind, shares: r.shares })]);
    ck.ok(sim.ok, `our ${i.s} ${kindName(i.kind)} receipt ${r.key.toBase58()} (${r.shares} shares): RequestWithdraw of all simulates ${sim.name} (${sim.cu} CU) — sent only in step 3, after the close-out (the request snapshots the payout cap)`); }
  for (const r of ourVaultRc.filter((x) => x.shares > 0n && x.pending === 0n)) {
    // the round-15 (a5dd64b vault bytes, no op 9) vault: RequestWithdrawVault on an ACTIVE market needs the live mark — simulated without
    // it here (a 106 / 122 is the expected answer of a sim without the crank); step 3 sends it with the LP flat (no legs)
    const rf = [...OLD_TAKERS.flatMap((k) => openLegs(row(w, k).p).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: k }))), ...openLegs(lp0.p).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: OLD_LP }))];
    const sim = await simulate(conn, O, [...rf, pvRequestWithdraw(PV, { vault: OLD_VAULT, receipt: r.key, owner: O, vaultPortfolio: OLD_LP, percolatorProgram: P, openLegMarkets: openLegs(lp0.p).map((l) => l.market), shares: r.shares })]);
    ck.ok(sim.ok || sim.code === 106 || sim.code === 122 || sim.code === 300, `our vault receipt ${r.key.toBase58()} (${r.shares} shares): RequestWithdrawVault of all simulates ${sim.name} — sent only in step 3 with the LP FLAT and settled (queued now, with inventory open, it would cap the payout at today's NAV)`); }
  await conserve("the preflight (nothing sent)");
  if (!EXEC) {
    ck.note(`not simulated: everything on the NEW programs (they do not exist yet) — proven on the devnet rehearsal lean-devnet/r16-rehearsal-85709e4/ (REPORT.txt), incl. the burn of the new programs' keys and the exit of every round-16 fund type`);
    say("\n[PLAN]");
    say(`  1 deploy: six NEW program ids (${LEAN_PROGRAMS.map((p) => `${p} ${LEAN_CODE[p].len} B ${LEAN_CODE[p].sha256.slice(0, 12)}…`).join("; ")}) — upgrade authority = the funder, KEPT (never burned by this script)`);
    say(`  2 close: ${tops.length ? `top-up ${tops.join(", ")}; ` : ""}${legs0.map((l) => `${l.r.name} ${l.takerIsLong ? "LONG" : "SHORT"} ${l.qty} ${l.sym}`).join(", ") || "nothing open"} reduce-only against the round-${OLD_ROUND} ctx; gains realised; the LP ends flat`);
    say(`  3 queue + out: the cross${OLD_CANARY ? " and canary" : ""} collateral; RequestWithdrawVault of ${vaultShares} shares ~$${U(vaultValue)} + RequestWithdraw on ${ourPoolRc.filter((x) => x.shares > 0n).length} pool receipt(s) $${U(poolCash)}; ${oldDelay} slots; WithdrawVault + Withdraws; CloseReceipt x ${ourPoolRc.length} -> ${fTok.toBase58()}`);
    say(`  4 TARGET ~$${U(estTarget)}: lean-v2-deploy.ts on the NEW ids with a NEW Dex, V2_ROUND=16 (parameters: see [ROUND-16 PARAMETERS]); then a NEW canary of $${U(CANARY_USD)}`);
    say(`  5 ${path.basename(NEW_MANI_PATH)} (round 16; the round-${OLD_ROUND} markets under retiredMarkets, left ACTIVE and empty). OPERATOR then: keepers + liquidator + monitor on the new manifest`);
    say(`  6 smoke on the new markets with $${U(SMOKE_USD)} of the recovered money (returned at the end; $4 waits in the four pools' queues and $1 in the vault's)`);
    say("\n[ROUND-16 PARAMETERS]  (round 15's unless noted)");
    for (const l of [
      `programs     six NEW ids, ${LEAN_REV} strict-certified ELFs (frozen; abi.ts LEAN_CODE; five byte-identical to round 15's, the vault = round 15's source + #194: op 9 SettleMaturedWithdrawVault, a permissionless settle of a matured queued withdrawal paid to its owner), upgrade authority = funder ${O.toBase58()} KEPT (disclosed recovery lever); governance / incentives NOT deployed`,
      `Dex          NEW, adminless, collateral = classic SPL-Token USDC ${MINT.toBase58()} (allowFreeze 1)`,
      `markets      BTC + ETH, IM ${IM_BPS} / MM ${MM_BPS} bps (max 20x), liqFee 50 bps, tradeFee 2 bps (100 % to the reward pot), maxMove 5 bps, maxStaleness 9000, minMm $1, funding cap ${FUND_CAP} bps / 8 h + adapter fundingBpsPerStep ${FUND_STEP}, maxFrontBps 5000, oracleAuth = the Pyth adapter PDA (maxFeedAge 60 s, maxConf 50 bps), rewardRecipient = the reward-module PDA (auctions on)`,
      `insurance    module pool per market (insuranceAuth = its PDA): cooldown ${INS_COOLDOWN} slots (as round 15; the round trip is blocked by the delay) + withdraw delay ${INS_DELAY} slots; our receipt $TARGET`,
      `buffer       module BUFFER pool per market (bufferAuth = its PDA, keep-buffer-auth rule): cooldown ${INS_COOLDOWN} + withdraw delay ${BUF_DELAY} slots; our receipt $TARGET`,
      `vault + ctx  NEW PercolatorVault (lockup ${VAULT_LOCKUP} slots, withdraw delay ${VAULT_DELAY} slots, no deposit cap, minDeposit $1) as the LP of a NEW ownerless OracleAmm ctx (profile tight, maxUtil 20000, exit cooldown ${AMM_COOLDOWN} slots, maxFeedAge 300 s); probe $20`,
      `prize        TARGET = floor((recovered - $${U(SMOKE_USD)} smoke - $${U(CANARY_USD)} canary - $${U(LIQ_USD)} liquidator) / 10) ~ $${U(estTarget)}; 4 receipts x TARGET, cross + LP = 6 x TARGET`,
      `cross        ONE portfolio long BTC + short ETH vs the AMM at PRIZE_LEVERAGE=${LEVERAGE} (95 % of the IM limit, >= 18x) inside the AMM entry cap`,
      `canary       $${U(CANARY_USD)} cross at the IM limit (~20x), meant to be liquidated`,
      `liquidator   shared takeover portfolio $${U(LIQ_USD)} on the new Dex (liquidator key), own-winner refresh`,
    ]) say(`  ${l}`);
    { // the operator's run sheet
      const cmd = (until: string) => `CONFIRM_MAINNET=yes npx tsx scripts/lean-mainnet-r16-migrate.ts --live${until}`, qMin = ((Number(oldDelay) * ms0) / 60_000).toFixed(0), sMin = ((Number([INS_DELAY, BUF_DELAY, VAULT_LOCKUP, VAULT_DELAY].reduce((a, x) => (x > a ? x : a), 0n)) * ms0) / 60_000).toFixed(0);
      const oldIdent = crypto.createHash("sha256").update([P.toBase58(), DEX.toBase58(), ...OLD_SYMS.map((s) => old.markets[s].market as string).sort()].join("|")).digest("hex").slice(0, 16);
      const S = [
        "\n[OPERATOR STEPS — mainnet round 15 -> round 16]",
        `Two checkouts: A = the one whose cron runs the ROUND-15 keepers + liquidator (master today); B = the round-16 branch (this script, abi.ts pins ${LEAN_REV}). Every command runs in B unless it says A. Keep the funder wallet QUIET (no USDC in or out from elsewhere) from step 1's command until step 4 prints TARGET.`,
        ` 0  PREPARE.  ls ${BUILD}/*.so && sha256sum ${BUILD}/*.so  &&  npx tsx scripts/lean-mainnet-r16-migrate.ts   -> must end "R16-MIGRATE DRY: N ok, 0 failed".`,
        ` 1  DEPLOY + CLOSE + QUEUE + WITHDRAW.  ${cmd(" --until=3")}`,
        `      Step 1: six deploys (~${sol(solNeed.programs)} SOL kept, peak +${sol(solNeed.maxBuf)}); key files ${KEY_DIR}/<program>-keypair.json (BACK THEM UP: they are the round-16 program ids). Step 2: the close-out (own Pyth cranks). Step 3: requests, a wait of ${oldDelay} slots = ~${qMin} min, then the withdrawals. EXIT 75 = WAITING: run the same command again after the slot it printed.`,
        `      RESIDUAL RISK during step 3's wait: the round-15 ctx stays open to anybody; a stranger's opening fill gives the flat LP inventory again -> step 3 STOPS until it is closed (never forced).`,
        ` 2  STOP THE ROUND-15 KEEPERS + LIQUIDATOR in A (pause files first, cron restarts them):  touch ~/.lean-r5-keepers.pause ~/.lean-r5-liquidator.pause`,
        ...OLD_SYMS.map((s) => `      kill "$(awk '{print $1; exit}' \${TMPDIR:-/tmp}/lean-quote-keeper-${old.markets[s].market}.lock)"      # round-15 ${s} keeper`),
        `      kill "$(awk '{print $1; exit}' \${TMPDIR:-/tmp}/lean-liquidator-${oldIdent}.lock)"      # round-15 liquidator (or the LOCK_FILE of ~/.lean-r5-liquidator.env)`,
        `      then withdraw the round-15 takeover portfolio's collateral with the LIQUIDATOR key (see the OPERATOR ITEM note above).`,
        ` 3  NEW ROUND + CANARY + MANIFEST (~5 min).  ${cmd(" --until=5")}   (prints TARGET, fixes it in the state file, writes ${path.basename(NEW_MANI_PATH)}, round16CompleteAt only when every check passed)`,
        ` 4  START THE NEW KEEPERS + LIQUIDATOR AT ONCE (B): scripts/lean-live-manifest.sh must print ${path.basename(NEW_MANI_PATH)}; R5_KEEPERS_PAUSE=/nonexistent scripts/lean-r5-keepers-start.sh ; R5_LIQUIDATOR_PAUSE=/nonexistent scripts/lean-r5-liquidator-start.sh`,
        ` 5  SMOKE (~${sMin}-${Number(sMin) + 5} min).  ${cmd("")}    then, if it says so,  ${cmd(" --finish-smoke")}`,
        ` 6  POST-RUN: npx tsx scripts/_lean-oi-monitor.ts --once; README round block; commit ${path.basename(NEW_MANI_PATH)} + state files; merge B; switch A (git pull, rm the pause files).`,
        " ON A STOP: nothing was sent in that step; a THIRD PARTY is never worked around — wait for it to leave; every step resumes from the state file (never delete it).",
      ];
      for (const l of S) say(l);
    }
    say(`\nR16-MIGRATE DRY: ${ck.pass} ok, ${ck.fails.length} failed — nothing was sent, no file was written`);
    process.exit(ck.fails.length ? 1 : 0);
  }
  if (ck.fails.length) throw new Error(`preflight failed (${ck.fails.length}): nothing was sent`);
  if (st.funderUsdc0 === undefined) { st.funderUsdc0 = funderUsdc.toString(); st.startedAt = new Date().toISOString(); saveState(); }
  stopAfter(0);

  // ------------------------------------------------------------------ 1 the six new programs
  say(`\n[1 deploy the six NEW programs (${LEAN_REV} pins) — upgrade authority = the funder, kept]`);
  if (EXIT_PROOF) say("  (exit proof: no deploy)");
  else {
    fs.mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
    for (const p of LEAN_PROGRAMS) {
      const kp = keypairFile(newKeyFile(p), true).kp, want = LEAN_CODE[p];
      if (Object.values(OLD_PROG).some((x) => x.equals(kp.publicKey))) throw new Error(`${p}: the key file names a round-15 program id: STOP`);
      let ns = await newProgState(p);
      if (ns.state === "other") throw new Error(`${p} ${kp.publicKey.toBase58()} holds code that is not the pin: STOP`);
      if (ns.state === "absent") {
        const f = elfOf(p), sha = crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
        if (sha !== want.sha256 || fs.statSync(f).size !== want.len) throw new Error(`${p}: the local ELF ${f} is not the pin: STOP`);
        keypairFile(bufferKeyFile(p), true);
        await assertCluster(conn, CLUSTER);
        say(`  ${p}: deploying ${want.len} B -> NEW id ${kp.publicKey.toBase58()} (buffer key ${path.basename(bufferKeyFile(p))}; a re-run resumes it) …`);
        const args = ["program", "deploy", f, "--program-id", newKeyFile(p), "--buffer", bufferKeyFile(p), "--upgrade-authority", FUNDER_KEY, "-u", rpcUrl, "-k", FUNDER_KEY, ...(process.env.R16_CU_PRICE ? ["--with-compute-unit-price", process.env.R16_CU_PRICE] : [])];
        const r = spawnSync(SOLANA_CLI, args, { encoding: "utf8", maxBuffer: 1 << 24 });
        const lines = `${r.stdout ?? ""}\n${r.stderr ?? ""}`.split("\n").filter((l) => /^(Program Id|Signature|Error|error)/.test(l));
        for (const l of lines) say(`    ${l}`);
        const sig = lines.map((l) => /^Signature: (\S+)/.exec(l)?.[1]).find(Boolean);
        if (sig) { st.signatures[`deploy.${p}`] = sig; saveState(); }
        for (let i = 0; i < 20 && (ns = await newProgState(p)).state !== "pin"; i++) await sleep(1500);
        if (ns.state !== "pin") throw new Error(`${p}: the deploy did not produce the pinned program (exit ${r.status}): run again (the buffer ${path.basename(bufferKeyFile(p))} is resumed)`);
      }
      const h = ns.h!, lb = await leftoverBuffer(p);
      st.steps.deployed[p] = { ...(st.steps.deployed[p] ?? {}), id: kp.publicKey.toBase58(), sha256: h.sha256, len: want.len, codeLen: h.codeLen, at: st.steps.deployed[p]?.at ?? new Date().toISOString() }; saveState();
      ck.ok(h.sha256 === want.sha256 && h.restZero && h.authority === O.toBase58() && !lb, `${p} NEW id ${kp.publicKey.toBase58()}: on-chain code sha256 ${h.sha256} == abi.ts LEAN_CODE (${want.len} B in ${h.codeLen} B of code space, the rest zero), upgrade authority = the funder (kept), no leftover buffer${st.signatures[`deploy.${p}`] ? ` (${st.signatures[`deploy.${p}`]})` : ""}`);
    }
    if (ck.fails.length) throw new Error("the new programs are not verified: STOP");
    // BEFORE anything of round 15 is touched: the NEW core must accept InitDex with the real collateral mint (d381ea9
    // requireCollateralMint: owner == the token program, 82 B, decimals 6, freeze authority only with allowFreeze 1)
    { const NP = loadKp(newKeyFile("percolator")).publicKey, dk = Keypair.generate(), allowFreeze: 0 | 1 = DEVNET ? (Number(process.env.V2_ALLOW_FREEZE ?? "0") as 0 | 1) : 1;
      const r = await simulate(conn, O, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: dk.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(136), space: 136, programId: NP }), initDex(NP, { dex: dk.publicKey, admin: O, mint: MINT, decimals: 6, allowFreeze })]);
      ck.ok(r.ok, `the NEW core ${NP.toBase58()} accepts InitDex with the collateral mint ${MINT.toBase58()} (classic SPL Token, allowFreeze ${allowFreeze}): simulates ${r.name} (${r.cu} CU) — a refusal here stops BEFORE the close-out`);
      if (!r.ok) throw new Error("the new core refuses InitDex with the collateral mint: STOP before anything of round 15 is touched"); }
  }
  stopAfter(1);

  // ------------------------------------------------------------------ 2 close our positions against the LP; settle everything
  say(`\n[2 top-up where needed, close the canary and the cross against the round-${OLD_ROUND} ctx, realise the gains: LP flat, no pending gain]`);
  if (st.steps.closed) say("  already done (state file)");
  else {
    ({ w, s: sc } = await gate("step 2"));
    { let all = 0n; const texts: string[] = []; for (const k of OLD_TAKERS) { const t = await topUp(w, row(w, k)); if (t) { all += t.need; texts.push(t.text); } }
      const have = await tokenBal(fTok); if (all > have) throw new Error(`the top-ups step 2 needs come to $${U(all)}, the funder's wallet holds $${U(have)}: $${U(all - have)} SHORT — send at least that much USDC to ${O.toBase58()} and run again. STOP: nothing was sent. [${texts.join(" | ")}]`); }
    for (const k of OLD_TAKERS) { const t = await topUp(w, row(w, k)); if (!t) continue;
      if (t.wallet < t.need) throw new Error(`${t.text} — STOP: nothing was sent`);
      const sig = await send(`topup.${row(w, k).name}`, t.ixs); st.topups = [...(st.topups ?? []), j({ portfolio: k.toBase58(), usd: t.need, sig })]; saveState();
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
        if (customCode(e) === 107) {
          const w2 = await world(), t = await topUp(w2, row(w2, l.r.key), BigInt(fails) * 200n);
          if (t && t.wallet >= t.need) { const sig = await send(`topup.${l.r.name}.${fails}`, t.ixs); st.topups = [...(st.topups ?? []), j({ portfolio: l.r.key.toBase58(), usd: t.need, sig })]; saveState(); say(`    ${t.text} (${sig})`); }
          else if (t) throw new Error(`${t.text} — STOP`);
        }
        await freshen(old, l.sym, true).catch((x) => say(`    (crank ${l.sym}: ${errName(x)})`)); await sleep(1500);
      }
    }
    for (const k of [...OLD_TAKERS, OLD_LP]) for (let i = 0; i < 4; i++) {
      const pend = parsePortfolio((await acct(conn, k))!).legs.filter((l) => l.side === SIDE.FLAT && l.posPnl > 0n); if (!pend.length) break;
      await send(`realize.${OURS.get(k.toBase58())}.${i}`, pend.map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: k })));
    }
    w = await world();
    const left = [...OLD_TAKERS, OLD_LP].map((k) => row(w, k)).filter((r) => openLegs(r.p).length || r.p.legs.some((l) => l.posPnl > 0n));
    ck.ok(left.length === 0, `the canary and the cross are closed, the vault's LP is flat with zero pending gain${left.length ? ` — NOT: ${left.map((r) => `${r.name} [${legsStr(w, r.p)}] posPnl ${r.p.legs.reduce((a, l) => a + l.posPnl, 0n)}`).join(", ")}` : `: ${[...OLD_TAKERS, OLD_LP].map((k) => `${row(w, k).name} $${U(row(w, k).p.capital)}`).join(", ")}`}`);
    if (left.length) throw new Error("step 2 did not leave our portfolios flat: STOP (nothing is queued or withdrawn while a position is open)");
    for (const s of OLD_SYMS) { const m = w.markets.get(old.markets[s].market)!.m;
      if (m.insFronted > 0n) ck.note(`old ${s}: insFronted $${U(m.insFronted)} with no open interest of ours left to repay it`);
      else ck.ok(true, `old ${s}: insFronted $0, insurance $${U(m.insurance)}, buffer $${U(m.buffer ?? 0n)}, oi ${m.oiLong}/${m.oiShort}: nothing pending — a withdraw request now snapshots the full value`); }
    st.steps.closed = { at: new Date().toISOString(), route: "amm" }; saveState();
  }
  await conserve("closing our positions");
  stopAfter(2);

  // ------------------------------------------------------------------ 3 queue everything together, wait, withdraw
  say("\n[3 the takers' collateral; RequestWithdrawVault + RequestWithdraw on our four pool receipts TOGETHER; after the delay WithdrawVault, the four Withdraws, CloseReceipt]");
  if (st.steps.withdrawn) say("  already done (state file)");
  else {
    ({ w, s: sc } = await gate("step 3"));
    for (const k of OLD_TAKERS) {
      const r = row(w, k);
      if (openLegs(r.p).length) throw new Error(`${r.name} ${k.toBase58()} holds [${legsStr(w, r.p)}]: STOP`);
      if (r.p.capital === 0n) continue;
      await send(`withdraw.${r.name}`, [withdrawCollateral(P, VA, { portfolio: r.key, owner: O, destToken: fTok, amount: r.p.capital })]); say(`  ${r.name} ${short(k)}: $${U(r.p.capital)} out`);
    }
    const poolRc = async (rk: PublicKey) => { const rb = await acct(conn, rk); if (!rb) return null; const rc = parseModuleInsReceipt(rb), i = OLD_POOLS.get(rc.pool.toBase58())!, pool = parseInsPool((await acct(conn, rc.pool))!), m = parseMarket((await acct(conn, i.market))!);
      const view = insPoolView(i.kind, { insurance: m.insurance, insFronted: m.insFronted, buffer: m.buffer ?? 0n }), q = insQueuedWithdrawPayout(pool, rc, rc.shares, view.insurance);
      return { rk, rc, i, pool, m, q, live: insWithdrawPayout(rc.shares, view.insurance, pool.totalShares), base: { market: i.market, owner: O, percolatorProgram: P, poolCooldownSlots: i.cooldown, poolWithdrawDelaySlots: i.delay, poolKind: i.kind }, tag: `${i.s}.${kindName(i.kind)}.${rk.toBase58().slice(0, 6)}` }; };
    const vaultRc = async (rk: PublicKey) => { const rb = await acct(conn, rk); if (!rb || rb.readUInt32LE(0) !== MAGIC_PVREC) return null; const rc = parsePvReceipt(rb), v = parsePvVault((await acct(conn, OLD_VAULT))!), lp = parsePortfolio((await acct(conn, OLD_LP))!);
      return { rk, rc, v, lp, live: pvWithdrawPayout(rc.shares, v.totalShares, lp), capped: pvQueuedPayout(v, rc, rc.shares, lp), ready: rc.lastDepositSlot + v.lockupSlots > rc.withdrawUnlockSlot ? rc.lastDepositSlot + v.lockupSlots : rc.withdrawUnlockSlot, base: { vault: OLD_VAULT, owner: O, vaultPortfolio: OLD_LP, percolatorProgram: P, openLegMarkets: [] as PublicKey[] } }; };
    const lpFlat = async () => { const lp = parsePortfolio((await acct(conn, OLD_LP))!); return !openLegs(lp).length && !lp.legs.some((l) => l.posPnl > 0n); };
    const myPool = sc.receipts.filter((r) => r.ours && OLD_POOLS.has(r.pool.toBase58())).map((r) => r.key), myVault = sc.pvReceipts.filter((r) => r.ours && r.vault.equals(OLD_VAULT)).map((r) => r.key);
    let target = 0n;
    for (const rk of myVault) { const x = await vaultRc(rk); if (!x || x.rc.shares === 0n) continue;
      if (!(await lpFlat())) throw new Error(`the round-${OLD_ROUND} LP ${OLD_LP.toBase58()} is not flat and settled any more (somebody opened against it): no vault request is made with inventory open; STOP`);
      const stale = x.rc.pendingWithdrawShares > 0n && (x.rc.pendingWithdrawShares !== x.rc.shares || x.live - x.capped > CAP_DUST);
      if (x.v.withdrawDelaySlots > 0n && (x.rc.pendingWithdrawShares === 0n || stale)) {
        const sig = await send(`vault.request.${rk.toBase58().slice(0, 6)}${stale ? ".again" : ""}`, [...(stale ? [pvCancelWithdraw(PV, { vault: OLD_VAULT, receipt: rk, owner: O })] : []), pvRequestWithdraw(PV, { ...x.base, receipt: rk, shares: x.rc.shares })]);
        const y = (await vaultRc(rk))!;
        ck.ok(y.rc.pendingWithdrawShares === x.rc.shares && y.live - y.capped <= CAP_DUST, `vault receipt ${rk.toBase58()}: ${stale ? "CancelWithdrawVault + " : ""}RequestWithdrawVault of all ${x.rc.shares} shares with the LP flat (${sig}): exit cap $${U(y.rc.exitCapPayout)} == the live NAV share $${U(y.live)}, unlock slot ${y.rc.withdrawUnlockSlot} (delay ${x.v.withdrawDelaySlots}), lockup until ${x.rc.lastDepositSlot + x.v.lockupSlots}`);
      } else say(`  vault receipt ${rk.toBase58()}: ${x.rc.pendingWithdrawShares} shares queued already (cap $${U(x.rc.exitCapPayout)}, live $${U(x.live)}), unlock slot ${x.rc.withdrawUnlockSlot}`);
      const y = (await vaultRc(rk))!; if (y.ready > target) target = y.ready; }
    for (const rk of myPool) { const x = await poolRc(rk); if (!x || x.rc.shares === 0n) continue;
      const stale = x.rc.pendingWithdrawShares > 0n && (x.rc.pendingWithdrawShares !== x.rc.shares || x.live - x.q.payout > CAP_DUST);
      if (x.i.delay > 0n && (x.rc.pendingWithdrawShares === 0n || stale)) {
        const sig = await send(`pool.request.${x.tag}${stale ? ".again" : ""}`, [...(stale ? [insCancelWithdraw(INSM, { receipt: rk, owner: O })] : []), insRequestWithdraw(INSM, { ...x.base, receipt: rk, shares: x.rc.shares })]);
        const y = (await poolRc(rk))!;
        ck.ok(y.rc.pendingWithdrawShares === x.rc.shares && y.live - y.q.payout <= CAP_DUST, `${x.i.s} ${kindName(x.i.kind)} receipt ${rk.toBase58()}: ${stale ? "CancelWithdraw + " : ""}RequestWithdraw of all ${x.rc.shares} shares (${sig}): exit cap $${U(y.rc.exitCapPayout)} == the live cash value $${U(y.live)}, unlock slot ${y.rc.withdrawUnlockSlot} (delay ${x.i.delay})`);
      } else say(`  ${x.i.s} ${kindName(x.i.kind)} receipt ${rk.toBase58()}: ${x.rc.pendingWithdrawShares} shares queued already (cap $${U(x.rc.exitCapPayout)}, live $${U(x.live)}), unlock slot ${x.rc.withdrawUnlockSlot}`);
      const y = (await poolRc(rk))!; if (y.rc.withdrawUnlockSlot > target) target = y.rc.withdrawUnlockSlot; }
    await conserve("the collateral withdrawals and the withdraw requests");
    if (!(await waitSlot(target, QUEUE_WAIT_S, `the round-${OLD_ROUND} withdraw queues (vault + four pools)`))) { say(`\nR16-MIGRATE ${MODE.toUpperCase()}: WAITING in step 3 — the requests mature at slot ${target} (now ${await conn.getSlot("confirmed")}). Run this script again after that slot (state ${STATE_PATH}); exit 75`); process.exit(75); }
    let again = 0n;
    for (const rk of myVault) { const x = await vaultRc(rk); if (!x || x.rc.shares === 0n) continue;
      if (openLegs(x.lp).length) throw new Error(`the round-${OLD_ROUND} LP ${OLD_LP.toBase58()} holds inventory again: somebody opened against it during the wait — wait for it to close, then run again; STOP`);
      if (x.live - x.capped > CAP_DUST) { const sig = await send(`vault.request.${rk.toBase58().slice(0, 6)}.recap`, [pvCancelWithdraw(PV, { vault: OLD_VAULT, receipt: rk, owner: O }), pvRequestWithdraw(PV, { ...x.base, receipt: rk, shares: x.rc.shares })]); const y = (await vaultRc(rk))!; if (y.ready > again) again = y.ready;
        ck.note(`vault receipt ${rk.toBase58()}: the live value $${U(x.live)} had grown above the request's cap $${U(x.capped)} — NOT withdrawn short: cancelled and queued again (${sig})`); continue; }
      // the LP is FLAT: the vault takes no trailing markets and no spotAlign (both builds: a flat vault reads n - 11 markets = 0)
      const before = await tokenBal(fTok), sig = await send(`vault.withdraw-all.${rk.toBase58().slice(0, 6)}`, [pvWithdraw(PV, VA, { ...x.base, receipt: rk, destToken: fTok, burnShares: x.rc.shares })], [], 900_000);
      const got = (await tokenBal(fTok)) - before, after = await acct(conn, rk), v2 = parsePvVault((await acct(conn, OLD_VAULT))!), lp2 = parsePortfolio((await acct(conn, OLD_LP))!);
      ck.ok(got === x.capped && x.live - got <= CAP_DUST && (!after || after.readUInt32LE(0) !== MAGIC_PVREC), `vault ${OLD_VAULT.toBase58()}: WithdrawVault of ALL ${x.rc.shares} shares paid $${U(got)} == pvQueuedPayout $${U(x.capped)} == the live NAV share $${U(x.live)} (${sig}); the receipt is closed (rent back); the vault keeps $${U(lp2.capital + lp2.totalLockedMm)} for its ${v2.totalShares} remaining shares (${DEAD_PV_SHARES} dead)`); }
    for (const rk of myPool) { const x = await poolRc(rk); if (!x || x.rc.shares === 0n) continue;
      if (x.live - x.q.payout > CAP_DUST) { const sig = await send(`pool.request.${x.tag}.recap`, [insCancelWithdraw(INSM, { receipt: rk, owner: O }), insRequestWithdraw(INSM, { ...x.base, receipt: rk, shares: x.rc.shares })]); const y = (await poolRc(rk))!; if (y.rc.withdrawUnlockSlot > again) again = y.rc.withdrawUnlockSlot;
        ck.note(`${x.i.s} ${kindName(x.i.kind)} receipt ${rk.toBase58()}: the live value $${U(x.live)} had grown above the request's cap $${U(x.q.payout)} — NOT withdrawn short: cancelled and queued again (${sig})`); continue; }
      // the round-15 module (insurance_module bytes since d2f1f65, source 7477034+) takes the optional minPayout guard (515): set to the prediction
      const before = await tokenBal(fTok), sig = await send(`pool.withdraw.${x.tag}`, [insWithdraw(INSM, VA, { ...x.base, receipt: rk, destToken: fTok, burnShares: x.rc.shares, minPayout: x.q.payout })]);
      const got = (await tokenBal(fTok)) - before, m2 = parseMarket((await acct(conn, x.i.market))!);
      ck.ok(got > 0n && got === x.q.payout, `${x.i.s} ${kindName(x.i.kind)}: receipt ${rk.toBase58()}: ${x.rc.shares} shares -> $${U(got)} == insQueuedWithdrawPayout $${U(x.q.payout)} (live $${U(x.live)}) (${sig}); the market keeps ${x.i.kind === 0 ? `insurance $${U(m2.insurance)}` : `buffer $${U(m2.buffer ?? 0n)}`} (the dead shares)`); }
    if (again > 0n) { say(`\nR16-MIGRATE ${MODE.toUpperCase()}: WAITING in step 3 — a request was queued again; it matures at slot ${again}. Run this script again after that slot; exit 75`); process.exit(75); }
    const sol0 = await conn.getBalance(O); let nClosed = 0;
    { const empties: PublicKey[] = []; for (const rk of myPool) { const x = await poolRc(rk); if (x && x.rc.shares === 0n) empties.push(rk); else if (x) throw new Error(`receipt ${rk.toBase58()} still holds shares: STOP`); }
      for (let i = 0; i < empties.length; i += 8) await send(`close-receipts.${i}`, empties.slice(i, i + 8).map((rk) => insCloseReceipt(INSM, { receipt: rk, owner: O }))); nClosed = empties.length; }
    ck.ok(true, `CloseReceipt x ${nClosed}: every receipt of the funder on the four round-${OLD_ROUND} pools is closed (${sol((await conn.getBalance(O)) - sol0)} SOL net of fees back)`);
    w = await world(); sc = await scan(w);
    const stillOurs = blockers(sc, w).filter((b) => !b.third);
    ck.ok(stillOurs.length === 0, `nothing of ours is left in the round-${OLD_ROUND} pools, vault or markets${stillOurs.length ? ` — NOT: ${stillOurs.map((b) => b.text).join("; ")}` : ""}; the wallet holds $${U(await tokenBal(fTok))} (was $${U(funder0)})`);
    if (ck.fails.length) throw new Error("step 3 is not complete: STOP");
    st.steps.withdrawn = { at: new Date().toISOString(), funderUsdc: (await tokenBal(fTok)).toString() }; saveState();
  }
  await conserve("the withdrawals");
  if (EXIT_PROOF) {
    const recovered = BigInt(st.steps.withdrawn.funderUsdc) - funder0;
    say(`\nR16-MIGRATE ${MODE.toUpperCase()} EXIT-PROOF: ${ck.pass} ok, ${ck.fails.length} failed — with every upgrade key of the round-16 programs burned, the cross${OLD_CANARY ? ", the canary" : ""}, the four pool receipts and the vault LP shares of the funder all came back through user-signed / permissionless instructions: $${U(recovered)} recovered`);
    process.exit(ck.fails.length ? 1 : 0);
  }
  stopAfter(3);

  // ------------------------------------------------------------------ 4 the new round
  say(`\n[4 new round: TARGET, the deploy runbook (${LEAN_REV}) on the NEW program ids with a NEW Dex, the new canary]`);
  let TARGET: bigint;
  if (st.steps.target) { TARGET = BigInt(st.steps.target.target); say(`  TARGET $${U(TARGET)} — FIXED in the state file at ${st.steps.target.at} from $${U(BigInt(st.steps.target.recovered))} recovered`); }
  else {
    const now = await tokenBal(fTok), recovered = now - funder0;
    TARGET = process.env.TARGET_USD ? parseUsd(process.env.TARGET_USD) : targetOf(recovered);
    ck.ok(TARGET > 0n && 10n * TARGET + RESERVE <= now, `recovered: funder USDC $${U(now)} - $${U(funder0)} before step 1 = $${U(recovered)}; smoke $${U(SMOKE_USD)} + canary $${U(CANARY_USD)} + liquidator $${U(LIQ_USD)} -> TARGET $${U(TARGET)} x 10 = $${U(10n * TARGET)}${process.env.TARGET_USD ? " (TARGET_USD override)" : `; $${U(recovered - RESERVE - 10n * TARGET)} of rounding + the reserve stay in the wallet`}`);
    if (ck.fails.length) throw new Error("no TARGET: stopping");
    st.steps.target = { target: TARGET.toString(), recovered: recovered.toString(), funderUsdc0: funder0.toString(), smokeReserve: SMOKE_USD.toString(), canary: CANARY_USD.toString(), liquidator: LIQ_USD.toString(), at: new Date().toISOString() }; saveState();
  }
  if (!fs.existsSync(NEW_MANI_PATH)) {
    const seed: any = { signatures: {}, usdc: old.usdc, cluster: old.cluster, prizes: {},
      migratedFrom: { manifest: path.basename(MANI_PATH), round: old.round, commit: old.commit, at: new Date().toISOString(), how: `round-15 cross position and canary closed reduce-only against the vault's ctx, the LP's gains realised, then our vault shares and our four pool receipts queued together and withdrawn after the delay, receipts closed — all on the immutable round-15 programs (upgrade keys burned 2026-12-16). Round 16 on SIX NEW program ids (${LEAN_REV}), a NEW Dex, NEW markets / pools / vault / ctx / cross / canary / liquidator takeover portfolio` } };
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
    for (const p of LEAN_PROGRAMS) if ((await newProgState(p)).state !== "pin") throw new Error(`${p} is not deployed on its new id: STOP before the new round`);
    await assertCluster(conn, CLUSTER);
    child(`deploy runbook (${LEAN_REV}) on the NEW program ids, NEW Dex`, "lean-v2-deploy.ts", deployEnv(TARGET, { V2_MANIFEST: NEW_MANI_PATH, V2_REF_MANIFEST: MANI_PATH }));
    st.steps.newMarkets = { at: new Date().toISOString() }; saveState();
  }
  let nm = adoptNew()!;
  const NEWN = netOf(nm);
  for (const p of LEAN_PROGRAMS) if (nm.programs[p].id !== loadKp(newKeyFile(p)).publicKey.toBase58()) throw new Error(`${path.basename(NEW_MANI_PATH)} records ${p} ${nm.programs[p].id}, not the step-1 id: STOP`);
  for (const s of NEW_SYMS) { const mk = new PublicKey(nm.markets[s].market), m = parseMarket((await acct(conn, mk))!), bp = deriveInsPool(NEWN.INSM, mk, INS_COOLDOWN, BUF_DELAY, 1)[0]; if (!m.bufferAuth?.equals(bp)) throw new Error(`new market ${s} was created with bufferAuth ${m.bufferAuth?.toBase58() ?? "zero"}, not its buffer-pool PDA ${bp.toBase58()}: STOP`); }
  await conserve("the new round");
  if (!st.steps.canary) {
    if (CANARY_USD > 0n) { await assertCluster(conn, CLUSTER); child(`the new liquidation canary ($${U(CANARY_USD)})`, "lean-canary.ts", { ...process.env, CANARY_MANIFEST: NEW_MANI_PATH, CANARY_KEY_DIR: KEY_DIR, CANARY_USD: U(CANARY_USD), CANARY_KEEP_USD: "0", SOLANA_RPC_URL: rpcUrl }); }
    st.steps.canary = { at: new Date().toISOString(), usd: CANARY_USD.toString() }; saveState();
    nm = adoptNew()!;
    await conserve("the new canary");
  }
  stopAfter(4);

  // ------------------------------------------------------------------ 5 manifest + verification
  say("\n[5 new manifest (round 16); verification; the standing rule]");
  ({ w, s: sc } = await gate("step 5", false));
  const asFunded = !st.steps.manifest;
  const nw = await (async () => { const snap = await snapshotDex(conn, NEWN.P, NEWN.DEX); const rows = new Map<string, Portfolio>(); for (const x of snap.portfolios) { const b = await acct(conn, x.address); if (b) rows.set(x.address.toBase58(), parsePortfolio(b)); } return rows; })();
  const CROSS = new PublicKey(nm.prizes.userCross), LP = new PublicKey(nm.prizes.ammLp), CTX = new PublicKey(nm.ammVault.ctx);
  const RULE = "admin free but reversible, and max risk positions: no admin key over market rules or users' funds (oracleAuth / insuranceAuth / bufferAuth / rewardRecipient are program-derived addresses, the OracleAmm ctx is ownerless, its LP is an adminless PercolatorVault; insurance LP, buffer LP and vault LP are permissionless). Our recovery levers, disclosed and kept: (1) the program upgrade authority of the six NEW round-16 programs (the funder; not burned), (2) our own receipts (insurance pools, buffer pools, the LP vault), each behind its withdraw delay like anybody's. Round 16 moves the round onto percolator-lean 85709e4 (round 15's bytes + the #194 vault op 9) on new program ids: round 15's programs are immutable";
  nm.round = 16;
  nm.retiredMarkets ??= Object.fromEntries(OLD_SYMS.map((s) => { const m = w.markets.get(old.markets[s].market)!.m; return [s, { ...old.markets[s], percolator: old.percolator, dex: old.dex, status: m.statusName, retiredAt: new Date().toISOString(), insuranceLeft: m.insurance.toString(), bufferLeft: (m.buffer ?? 0n).toString(), oi: `${m.oiLong}/${m.oiShort}`,
    note: "round-15 market on the IMMUTABLE round-15 programs (upgrade keys burned): our cross position and canary closed; our vault shares and our insurance and buffer receipts withdrawn through their queues by the round-16 migration. Its pools, vault and ctx keep working (dead shares only); no keepers any more: without an oracle update for 9,000 slots anybody may StartWindDown it (nothing of ours is in it)." }]; }));
  nm.previous ??= { manifest: path.basename(MANI_PATH), round: old.round, programs: Object.fromEntries(LEAN_PROGRAMS.map((p) => [p, old.programs[p].id])), dex: old.dex, ammCtx: old.ammVault?.ctx ?? null, ammLp: old.prizes?.ammLp ?? null, vault: old.ammVault?.vault?.state ?? null, target: old.topup?.perTarget ?? null, liquidatorPortfolio: old.liquidator?.portfolios?.shared ?? null };
  nm.prizes.retired ??= { userCrossRound15: OLD_CROSS.toBase58(), ammLpRound15: OLD_LP.toBase58(), ...(OLD_CANARY ? { canaryRound15: OLD_CANARY.toBase58() } : {}) };
  nm.buffer = { authMode: "module", delaySlots: BUF_DELAY.toString(), note: `Market.bufferAuth of the round-16 markets is the insurance module's BUFFER pool PDA (kind 1, seed "buf_pool"): the buffer is LP shares, ours on markets.<sym>.bufReceipt, out only through RequestWithdraw + ${BUF_DELAY} slots + Withdraw. The funder's core op 25 is refused (102).` };
  nm.topup = { perTarget: U(TARGET), targets: 10, totalUsd: U(10n * TARGET), layout: `cross portfolio $${U(BigInt(nm.prizes.cross?.collateral ?? 0))} + vault LP = 6 targets; insurance receipts x 2; buffer receipts x 2` };
  nm.standingRule = RULE;
  nm.parameters = j({ imBps: IM_BPS, mmBps: MM_BPS, maxMoveBps: 5, maxFrontBps: 5000, fundCap8hBps: FUND_CAP, fundBpsPerStep: FUND_STEP, insCooldownSlots: INS_COOLDOWN, insWithdrawDelaySlots: INS_DELAY, bufWithdrawDelaySlots: BUF_DELAY, vaultLockupSlots: VAULT_LOCKUP, vaultWithdrawDelaySlots: VAULT_DELAY, ammCooldownSlots: AMM_COOLDOWN, smokeUsd: SMOKE_USD, canaryUsd: CANARY_USD, liquidatorUsd: LIQ_USD });
  writeManifest(NEW_MANI_PATH, nm);
  for (const p of LEAN_PROGRAMS) { const h = (await programCodeHash(conn, new PublicKey(nm.programs[p].id), LEAN_CODE[p].len))!; ck.ok(h.sha256 === LEAN_CODE[p].sha256 && h.restZero && h.authority === O.toBase58() && nm.programs[p].id !== old.programs[p].id, `${p} ${nm.programs[p].id}: a NEW program id (round 15: ${old.programs[p].id}), code == the pinned ${LEAN_REV} ELF, upgrade authority = the funder (kept, disclosed)`); }
  for (const s of NEW_SYMS) {
    const e = nm.markets[s], mk = new PublicKey(e.market), m = parseMarket((await acct(conn, mk))!), a = parseAdapterConfig((await acct(conn, new PublicKey(e.adapterCfg)))!);
    ck.ok(m.status === STATUS.ACTIVE && Number(m.maxFund8hBps) === Number(FUND_CAP) && a.fundingBpsPerStep === BigInt(FUND_STEP) && m.maxFrontBps === 5000n && m.maxMoveBps === 5n && m.imBps === BigInt(IM_BPS) && m.mmBps === BigInt(MM_BPS) && m.liqFeeBps === 50n && (!asFunded || m.oiLong > 0n) && m.oiLong === m.oiShort,
      `new ${s} ${e.market} (id ${m.marketId}): ACTIVE, IM ${m.imBps} / MM ${m.mmBps}, liqFee ${m.liqFeeBps}, maxMove ${m.maxMoveBps}, funding cap ${m.maxFund8hBps} bps / 8 h + fundingBpsPerStep ${a.fundingBpsPerStep}, maxFrontBps ${m.maxFrontBps}, oi ${m.oiLong}/${m.oiShort}, mark $${U(m.markPrice)}`);
    const pools = POOL_KINDS.map((k) => ({ k, addr: deriveInsPool(NEWN.INSM, mk, INS_COOLDOWN, k === 1 ? BUF_DELAY : INS_DELAY, k)[0], ...poolOf(nm, s, k) }));
    ck.ok(m.oracleAuth.equals(deriveOracleAuth(NEWN.ADP, new PublicKey(e.adapterCfg))[0]) && m.insuranceAuth?.equals(pools[0].addr) === true && m.bufferAuth?.equals(pools[1].addr) === true && m.rewardRecipient.equals(deriveRewAuth(NEWN.RM, new PublicKey(e.rewardCfg))[0]) && e.rewardCfgInitialized === true && pools.every((x) => x.pool.equals(x.addr)),
      `new ${s} standing rule: oracleAuth = its Pyth adapter PDA, insuranceAuth = its insurance-pool PDA ${short(pools[0].addr)}, bufferAuth = its BUFFER-pool PDA ${short(pools[1].addr)}, rewardRecipient = its reward-module PDA (auctions on) — no key of anybody`);
    for (const x of pools) {
      const pa = await conn.getAccountInfo(x.pool, "confirmed"), pl = pa ? parseInsPool(Buffer.from(pa.data)) : null, rb = await acct(conn, x.ours), rc = rb && rb.length === MODULE_INS_RECEIPT_SIZE ? parseModuleInsReceipt(rb) : null, cash = x.k === 1 ? m.buffer ?? 0n : m.insurance, nav = x.k === 1 ? cash : cash + m.insFronted;
      ck.ok(!!pa && !!pl && !!rc && pa.owner.equals(NEWN.INSM) && pa.data.length === INS_POOL_SIZE && pl.poolKind === x.k && pl.withdrawDelaySlots === (x.k === 1 ? BUF_DELAY : INS_DELAY) && pl.withdrawDelaySlots > 0n && rc.owner.equals(O) && rc.pool.equals(x.pool) && (!asFunded || (nav >= TARGET && m.cumBadDebtPaid === 0n && rc.shares === TARGET - DEAD_INS_SHARES && rc.pendingWithdrawShares === 0n)),
        `new ${s} ${kindName(x.k)}: $${U(cash)}${x.k === 0 ? ` + fronted $${U(m.insFronted)}` : ""} in the kind-${x.k} pool ${x.pool.toBase58()} (cooldown ${pl?.cooldownSlots}, withdraw delay ${pl?.withdrawDelaySlots} slots: NOT zero); our receipt ${x.ours.toBase58()} holds ${rc?.shares} shares${asFunded ? ` == TARGET - ${DEAD_INS_SHARES} dead` : ""}, ${rc?.pendingWithdrawShares === 0n ? "NOTHING queued" : `${rc?.pendingWithdrawShares} queued`}`);
    }
    const b25 = await simulate(conn, O, [withdrawBuffer(NEWN.P, NEWN.VA, { market: mk, bufferAuth: O, destToken: fTok, amount: 1_000_000n })]), i9 = await simulate(conn, O, [withdrawInsurance(NEWN.P, NEWN.VA, { market: mk, insuranceAuth: O, destToken: fTok, amount: 1_000_000n })]);
    ck.ok(b25.code === 102 && i9.code === 102, `new ${s}: the funder's core op 25 WithdrawBuffer simulates ${b25.name}, core op 9 WithdrawInsurance ${i9.name}: no wallet has a direct lever on either`);
  }
  { const nctxB = (await acct(conn, CTX))!, nctx = parseOracleAmmCtx(nctxB), c = nw.get(CROSS.toBase58())!, l = nw.get(LP.toBase58())!;
    const ms = new Map<string, Market>(); for (const s of NEW_SYMS) ms.set(s, parseMarket((await acct(conn, mKof(nm, s)))!));
    const legs = NEW_SYMS.map((s, i) => { const mk = mKof(nm, s), q = legQty(c, mk, i === 0 ? SIDE.LONG : SIDE.SHORT), lq = legQty(l, mk, i === 0 ? SIDE.SHORT : SIDE.LONG); return { s, q, lq, n: notionalAtMark(q, ms.get(s)!.markPrice) }; });
    const N = legs.reduce((a, x) => a + x.n, 0n), eq = c.capital + c.totalLockedMm, lpEqN = l.capital + l.totalLockedMm, lev = eq > 0n ? (N * 10_000n) / eq : 0n, lpLev = lpEqN > 0n ? (N * 10_000n) / lpEqN : 0n;
    ck.ok(nctxB.length === ORACLE_AMM_CTX_SIZE && nctx.lpPfl?.equals(LP) === true && l.matcherCtx.equals(CTX) && nctx.slots.length === 2 && c.owner.equals(O) && nctx.cooldownSlots === AMM_COOLDOWN && nctx.cooldownSlots > 0n, `new OracleAmm ctx ${CTX.toBase58()} (${nctxB.length} B): ownerless, pinned to the NEW LP portfolio ${LP.toBase58()}, market ids ${nctx.allowedMarkets.join(", ")}, maxUtil ${nctx.maxUtilBps} bps, caps ${nctx.slots.map((x) => `${x.maxInvQty}/${x.maxFillQty}`).join(", ")}, exit cooldown ${nctx.cooldownSlots} slots (NOT zero)`);
    ck.ok((!asFunded || legs.every((x) => x.q > 0n && x.lq >= x.q)) && c.matcherCtx.equals(PublicKey.default), `CROSS portfolio ${CROSS.toBase58()}: [${legs.map((x, i) => `${i === 0 ? "LONG" : "SHORT"} ${x.q} ${x.s}`).join(" + ")}] in ONE portfolio, collateral $${U(eq)}, notional $${U(N)} = ${fmtX(lev)}; the LP ${short(LP)} holds the other side, equity $${U(lpEqN)} = ${fmtX(lpLev)}`);
    { const vi = nm.ammVault.vault, PVP = new PublicKey(vi.program), vState = new PublicKey(vi.state), vB = (await acct(conn, vState))!, v = parsePvVault(vB), rcA = await conn.getAccountInfo(new PublicKey(vi.receipt), "confirmed");
      if (!rcA || Buffer.from(rcA.data).readUInt32LE(0) !== MAGIC_PVREC) ck.ok(!asFunded, `the LP vault ${vi.state}: our receipt ${vi.receipt} is closed; totalShares ${v.totalShares}`);
      else { const rc = parsePvReceipt(Buffer.from(rcA.data));
      const mb = vaultMaxBurn(v, { capital: l.capital, totalLockedMm: l.totalLockedMm, totalIm: l.totalIm }, rc);
      ck.ok(PVP.equals(NEWN.PV) && vB.length === PV_VAULT_SIZE && (!asFunded || v.totalPendingShares === 0n) && l.owner.equals(deriveVaultAuthority(PVP, vState)[0]) && v.vaultPortfolio.equals(LP) && v.lockupSlots === VAULT_LOCKUP && v.withdrawDelaySlots === VAULT_DELAY && v.lockupSlots > 0n && v.withdrawDelaySlots > 0n && v.depositCap === 0n && rcA.owner.equals(PVP) && rc.owner.equals(O) && rc.vault.equals(vState) && (asFunded ? rc.shares + DEAD_PV_SHARES === v.totalShares && rc.pendingWithdrawShares === 0n : rc.shares + DEAD_PV_SHARES <= v.totalShares) && !!vi.probe,
        `the LP is a NEW PercolatorVault ${vi.state} (${vB.length} B): no admin; its PDA owns the LP; lockup ${v.lockupSlots} + withdraw delay ${v.withdrawDelaySlots} slots (NOT zero), no deposit cap; our receipt ${vi.receipt} holds ${rc.shares} of ${v.totalShares} shares (${DEAD_PV_SHARES} dead), ${rc.pendingWithdrawShares === 0n ? "NOTHING queued" : `${rc.pendingWithdrawShares} queued`}; with the inventory open at most $${U(mb.freeExcess)} of the $${U(l.capital + l.totalLockedMm)} NAV could leave (free excess over the initial margin)`); } }
    const m0 = ms.get("BTC")!;
    const liq = adverseMoves({ equity: eq, longNotional: legs[0].n, shortNotional: legs[1].n }, m0.mmBps), bk = adverseMoves({ equity: eq, longNotional: legs[0].n, shortNotional: legs[1].n }, 0n);
    if (!nm.prizes.cross.opened) { nm.prizes.cross = { ...nm.prizes.cross, ...j({ imBps: m0.imBps, mmBps: m0.mmBps, opened: { equity: eq, notional: N, leverageBps: lev, lpEquity: lpEqN, lpLeverageBps: lpLev, liquidatable: liq, bankrupt: bk, at: new Date().toISOString() } }) }; writeManifest(NEW_MANI_PATH, nm); }
    const openedLev = BigInt(nm.prizes.cross.opened.leverageBps);
    ck.ok(openedLev >= MIN_CROSS_LEV_BPS, `standing rule, max risk: the cross position was opened at ${fmtX(openedLev)} >= ${fmtX(MIN_CROSS_LEV_BPS)} (IM limit ${fmtX((10_000n * 10_000n) / m0.imBps)})`);
    say(`  cross: LIQUIDATABLE after ${fmtMove("BTC", "-", liq.longOnlyBps)} alone | ${fmtMove("ETH", "+", liq.shortOnlyBps)} alone | both at once ${fmtPct(liq.bothBps)} each; BANKRUPT after ${fmtMove("BTC", "-", bk.longOnlyBps)} | ${fmtMove("ETH", "+", bk.shortOnlyBps)} | both ${fmtPct(bk.bothBps)}`);
    if (CANARY_USD > 0n) { const cn = nm.canary?.portfolio ? nw.get(nm.canary.portfolio) : undefined;
      ck.ok(!!cn && cn.owner.equals(O) && !!nm.canary.opened && BigInt(nm.canary.opened.leverageBps) >= MIN_CANARY_LEV_BPS, `new liquidation canary ${nm.canary?.portfolio}: opened at ${nm.canary?.opened ? fmtX(BigInt(nm.canary.opened.leverageBps)) : "?"} with $${U(CANARY_USD)}; not a prize`); }
    { const liqP = nm.liquidator?.portfolios?.shared ? nw.get(nm.liquidator.portfolios.shared) : undefined;
      ck.ok(!!liqP && liqP.capital >= LIQ_USD - 1n, `new liquidator takeover portfolio ${nm.liquidator?.portfolios?.shared} (owner ${nm.liquidator?.owner}): $${U(liqP?.capital ?? 0n)} on the new Dex`); }
    const octx = sc.ctxs.find((x) => x.key.equals(OLD_CTX)), ovault = sc.vaults.find((x) => x.key.equals(OLD_VAULT)), olp = row(w, OLD_LP);
    ck.ok(!!octx && octx.lp?.equals(OLD_LP) === true && !openLegs(olp.p).length && !!ovault && ovault.totalShares <= DEAD_PV_SHARES && ovault.receipts.every((r) => !r.ours || r.shares === 0n), `round-15 leftovers: ctx ${OLD_CTX.toBase58()} pinned to the old LP ${OLD_LP.toBase58()} [flat], which holds $${U(olp.p.capital + olp.p.totalLockedMm)} for the ${ovault?.totalShares} remaining (dead) shares of the old vault ${OLD_VAULT.toBase58()}`);
    for (const s of OLD_SYMS) { const m = w.markets.get(old.markets[s].market)!.m; ck.ok(m.oiLong === 0n && m.oiShort === 0n, `old ${s} ${old.markets[s].market}: ${m.statusName}, insurance $${U(m.insurance)} and buffer $${U(m.buffer ?? 0n)} (the pools' dead shares), oi ${m.oiLong}/${m.oiShort}`); }
    const left = blockers(sc, w);
    ck.ok(left.length === 0 || !asFunded, `nothing of ours or of anybody sits on what this migration retired${left.length ? ` — ${left.map((b) => b.text).join("; ")}` : ""}; third-party portfolios were never named in any transaction of this migration`);
  }
  { const c = await conserve("the migration"); nm = readManifest(NEW_MANI_PATH); nm.verifiedAt = new Date().toISOString(); nm.conservation = c.line;
    nm.signatures = { ...(nm.signatures ?? {}), ...Object.fromEntries(Object.entries(st.signatures).filter(([k]) => !k.startsWith("smoke.")).map(([k, v]) => [`r16.${k}`, v])) };
    if (!ck.fails.length) nm.round16CompleteAt ??= new Date().toISOString();
    writeManifest(NEW_MANI_PATH, nm); if (!ck.fails.length) { st.steps.manifest ??= { at: new Date().toISOString() }; saveState(); } }
  if (ck.fails.length) throw new Error(`step 5: ${ck.fails.length} check(s) failed — ${path.basename(NEW_MANI_PATH)} is NOT marked complete`);
  say(`  OPERATOR NOW — the new markets have NO keeper and NO liquidator until this is done: scripts/lean-r5-keepers-start.sh and scripts/lean-r5-liquidator-start.sh pick ${path.basename(NEW_MANI_PATH)} (round16CompleteAt). The smoke below waits ${SMOKE_WAIT_S} s for them`);
  stopAfter(5);

  // ------------------------------------------------------------------ 6 smoke on the new round
  say("\n[6 smoke on the new round (tiny, our own money, everything closed again)]");
  await gate("step 6", false);
  const takerKey = nm.smoke?.taker ?? st.smokeTaker ?? keypairFile(`${KEY_DIR}/r16-smoke-taker.json`, true).kp.publicKey.toBase58();
  st.smokeTaker = takerKey; saveState(); OURS_NEW.add(takerKey);
  { const m2 = readManifest(NEW_MANI_PATH); m2.smoke = { ...(m2.smoke ?? {}), taker: takerKey }; writeManifest(NEW_MANI_PATH, m2); nm = adoptNew()!; }
  await smoke({ mani: nm, syms: NEW_SYMS, ctx: CTX, lp: LP, cross: CROSS, taker: new PublicKey(takerKey), takerName: "smoke taker" });
  const queueDone = (await finishQueue(nm, NEW_SYMS, QUEUE_WAIT_S)) && (await finishVault(nm, QUEUE_WAIT_S));
  { const c = await conserve("the smoke (end)"); nm = readManifest(NEW_MANI_PATH);
    if (!ck.fails.length) { nm.smoke = { ...(nm.smoke ?? {}), at: new Date().toISOString(), conservation: c.line, queueFinished: queueDone, checks: st.smoke }; nm.signatures = { ...(nm.signatures ?? {}), ...Object.fromEntries(Object.entries(st.signatures).filter(([k]) => k.startsWith("smoke.")).map(([k, v]) => [`r16.${k}`, v])) }; writeManifest(NEW_MANI_PATH, nm); st.steps.smoke = { at: new Date().toISOString(), queueFinished: queueDone }; saveState(); } }
  say(`\nR16-MIGRATE ${MODE.toUpperCase()}: ${ck.pass} ok, ${ck.fails.length} failed -> ${NEW_MANI_PATH} (state ${STATE_PATH}); TARGET $${U(TARGET)}`);
  say(`OPERATOR: (1) ${queueDone ? "the five $1 smoke receipts are withdrawn and closed" : "$1 smoke receipts are still locked: run again with --finish-smoke after their unlock slots"}; (2) restart the monitor on ${path.basename(NEW_MANI_PATH)}; (3) the round-15 markets stay ACTIVE and empty on their immutable programs; (4) the README of the round`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error(maskSecrets(`R16-MIGRATE ERR ${String((e as Error)?.stack ?? e)}`).slice(0, 2400)); process.exit(1); });

/** the environment of the deploy runbook for the new round (also used for its DRY) */
function deployEnv(target: bigint, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...process.env, V2_KEY_DIR: KEY_DIR, V2_BUILD_DIR: BUILD, V2_NO_MINT: "1", V2_ROUND: "16", PRIZE_USD: U(target), BUFFER_USD: U(target), INSURANCE_AUTH: "module", INS_COOLDOWN_SLOTS: INS_COOLDOWN.toString(), INS_WITHDRAW_DELAY_SLOTS: INS_DELAY.toString(),
    BUFFER_AUTH: "module", BUFFER_WITHDRAW_DELAY_SLOTS: BUF_DELAY.toString(), VAULT_LOCKUP_SLOTS: VAULT_LOCKUP.toString(), VAULT_WITHDRAW_DELAY_SLOTS: VAULT_DELAY.toString(), AMM_COOLDOWN_SLOTS: AMM_COOLDOWN.toString(),
    VAULT_PROBE_USD: process.env.VAULT_PROBE_USD ?? "20", MAX_FRONT_BPS: "5000", MAX_MOVE_BPS: "5", IM_BPS, MM_BPS, LIQ_LAYOUT: "shared", LIQ_USD: U(LIQ_USD), PRIZE_LEVERAGE: LEVERAGE, FUND_CAP_8H_BPS: FUND_CAP, FUND_BPS_PER_STEP: FUND_STEP, SOLANA_RPC_URL: rpcUrl, ...extra };
}
