// DEVNET ONLY fixture (user-behaviors audit of percolator-lean 864fb73): scripts/_r11-liq-deploy.ts (lean-v2-deploy.ts with the mock-Pyth feed
// account and cranker substituted) with (1) the code pins read from UB_PINS (a JSON {rev, code: {program: {len, sha256, since}}} of the
// build under test; abi.ts LEAN_CODE stays the frozen mainnet pins) and (2) the #95-C open-vault deposit accounts (ctx + live feeds). Marked _ub.
/** percolator-lean DEPLOY RUNBOOK for the build this client speaks (abi.ts LEAN_REV / LEAN_CODE): a complete
 *  deployment on NEW program ids, next to the untouched live round (the live manifest is only READ, as the
 *  reference of the reward and fee parameters). With V2_KEY_DIR / V2_MANIFEST naming an EXISTING deployment (its
 *  program key files, a manifest that records its `dex`) the same steps add new markets to it: that is how the round
 *  migrations (scripts/lean-mainnet-r8-migrate.ts) use it. An in-place upgrade is a different procedure (solana program deploy
 *  onto the existing ids, after a devnet rehearsal: lean-devnet/{2e5f160,cac0572}/README.md).
 *
 *    npx tsx scripts/lean-v2-deploy.ts                 DRY (default): the MAINNET plan. Reads mainnet (the live round's
 *                                                      parameters, balances, rent), validates every parameter
 *                                                      client-side, prints the SOL / USDC needs. Sends nothing,
 *                                                      writes no file, persists no key.
 *    npx tsx scripts/lean-v2-deploy.ts --devnet        executes the same steps on DEVNET (genesis-hash asserted): keys in
 *                                                      ~/.config/solana/lean-<rev>-devnet/, a test USDC mint, manifest
 *                                                      lean-devnet/<rev>/manifest-v2-devnet.json
 *    CONFIRM_MAINNET=yes npx tsx scripts/lean-v2-deploy.ts --live     MAINNET (assertMainnet before every signature):
 *                                                      keys in ~/.config/solana/lean-v2-<rev>/, manifest
 *                                                      lean-mainnet-v2-<rev>.json
 *
 *  Steps (each one is skipped when the manifest already records it: a stopped run is resumed by running it again):
 *    1 programs       percolator, oracle_adapter, reward_module, insurance_module, oracle_amm_matcher -> NEW ids (fresh
 *                     program keypairs, 0600), upgrade authority = the funder (~/.config/solana/id.json); on-chain sha256
 *                     == the pinned build
 *    2 DEX            InitDex (136 B, adminless, no fee vault / create fee)
 *    3 markets        BTC, ETH: CreateMarket (464 B, 187 B data: maxFrontBps + insuranceAuth + bufferAuth) with
 *                     oracleAuth = the Pyth adapter PDA FROM BIRTH + InitAdapter (312 B) (+ InsuranceModule InitPool in
 *                     module mode) in ONE transaction; OUR insurance deposit in the next (module mode: a module receipt
 *                     + Deposit = LP shares; wallet / none: core op 8, no receipt) TOGETHER WITH the market's bad-debt
 *                     buffer (op 24 DepositBuffer, BUFFER_USD); reward token accounts; InitReward; first real-Pyth
 *                     crank. Resume: the reward-cfg key (the market's immutable rewardRecipient derives from it) is
 *                     persisted 0600 BEFORE CreateMarket is sent
 *    4 AMM            ownerless Pyth-fed OracleAmm ctx (1,856 B) pinned to the portfolio of a NEW PercolatorVault
 *                     (adminless share vault; its PDA owns the LP portfolio): tx 1 the ctx, pinned to the address the
 *                     vault's portfolio will have; tx 2 the vault state + its portfolio + its fee token account +
 *                     InitVault + SetVaultMatcher (REFUSED client-side unless the ctx on chain is pinned to exactly that
 *                     portfolio — the bind is one-shot; since f09ce3f the program rejects it too, 504). Then a first deposit of
 *                     VAULT_PROBE_USD and ONE tiny fill of the cross portfolio against the vault — the proof that the
 *                     bind quotes — BEFORE the LP money goes in (DepositVault onto our receipt = our vault shares).
 *                     VAULT_LOCKUP_SLOTS (REQUIRED for --live): a receipt can withdraw that many slots after its last
 *                     deposit. Withdrawals are pro rata at NAV and must leave the open inventory's initial margin.
 *                     VAULT_WITHDRAW_DELAY_SLOTS (REQUIRED for --live; 0 = none): > 0 turns the vault's withdraw queue
 *                     on — RequestWithdrawVault, that many slots, then WithdrawVault, paid at most the queued shares'
 *                     NAV at the request (request AFTER the inventory is unwound). AMM_COOLDOWN_SLOTS (REQUIRED for
 *                     --live; 0 = none): the ctx's exit cooldown — started for the vault's LP by anybody through
 *                     the vault's op 7 while its queued withdrawals are short of cash (f55ecf6), then reducing fills only.
 *    5 prizes         ONE cross-margined user portfolio, long BTC + short ETH opened AGAINST THE OracleAmm at
 *                     PRIZE_LEVERAGE (default "max"), so the LP carries the opposite inventory; the ctx's caps are
 *                     sized for it (see CROSS below). The two insurance prizes are deposited in step 3.
 *    6 liquidator     takeover portfolios owned by the liquidator key (LIQ_LAYOUT=shared: ONE small portfolio for both
 *                     sides, used in slices — the mainnet default; LIQ_LAYOUT=sides: one per side): a SOLVENT
 *                     under-margined leg can only be liquidated by a mode-1 takeover
 *    7 verify         every account re-read and checked, V == SPL == C + I + R + F + B
 *
 *  Parameters (IM_BPS 2000 / MM_BPS 1000 / liqFee 50 / tradeFee 2 / MAX_MOVE_BPS 5, maxStaleness 9000, maxOi 1e12):
 *    minMm       1_000_000 ($1; the program requires > 0)
 *    fees        100% of every trade fee -> the market's reward pot F (claimable only by its immutable rewardRecipient
 *                = the reward-module auth PDA). Insurance I receives NO trade fee.
 *    fronting    MAX_FRONT_BPS (default 5000; 0..10000, 0 = none): a winner refreshed before the market's losers is paid
 *                from the market's insurance, up to that share of (insurance + insFronted) outstanding; losers repay it
 *                ahead of R_m; a front whose loser goes bankrupt first stays in insFronted until later losers repay it
 *                or the market is resolved — then it is lost.
 *    insurance   Market.insuranceAuth (frozen at birth) is the only key that can withdraw insurance (core op 9: any
 *                amount <= I_m, no gate). INSURANCE_AUTH selects it:
 *                  module (DEFAULT)  the InsuranceModule pool PDA ["ins_pool", market, cooldown]. Insurance is LP
 *                                    shares: our prize is a module receipt of the funder (withdrawable after the
 *                                    pool's cooldown: cash only, floor(shares * I / totalShares)); anybody else can
 *                                    deposit next to it. 1000 dead shares of the first deposit are locked for good.
 *                                    INS_COOLDOWN_SLOTS (0..1,512,000; default 0 in DRY / --devnet, REQUIRED for
 *                                    --live) is part of the pool's address. INS_WITHDRAW_DELAY_SLOTS (same range and
 *                                    rule; > 0 is a further seed of the address): a Withdraw then needs a
 *                                    RequestWithdraw that is at least that many slots old. A matured request never
 *                                    expires, so the delay binds only LPs who did not queue in advance.
 *                  wallet            the funder key: an operator key over that prize.
 *                  none              zero key: donate-only market; a RESOLVED market's insurance goes to its reward pot.
 *    buffer      every market has a bad-debt buffer B_m. A bankruptcy's shortfall is paid from it (insFronted is
 *                repaid first, then the pot); a charge that leaves it at 0 — ALWAYS, on a market without a buffer —
 *                puts the market into WINDDOWN in the liquidation itself. BUFFER_USD per market (default 5 on devnet,
 *                PRIZE in the mainnet DRY; REQUIRED for --live, 0 = no buffer). Market.bufferAuth = the funder key
 *                (BUFFER_AUTH=wallet, the standing rule: a buffer with a zero bufferAuth cannot be withdrawn before
 *                the next migration); REQUIRED explicitly for --live.
 *    funding     FUND_CAP_8H_BPS (default 5; 0 = off) is Market.fundingCfg's cap, frozen at birth; FUND_BPS_PER_STEP
 *                (default 1) is the adapter's fundingBpsPerStep, frozen at InitAdapter. The market's ORACLE AUTHORITY —
 *                the Pyth adapter PDA — passes (fundSign, fundE6) with each price update: on every crank that moves
 *                the mark by less than the clamp fundE6 = min(mark x FUND_BPS_PER_STEP / 1e4, mark x cap x dt / 72000,
 *                clamp budget left), paid BY the longs when the mark was above the feed, BY the shorts when below.
 *                The crank is permissionless, so whoever holds one side can crank only when the feed is on its side
 *                of the mark and collect up to the cap rate from the other side: that is why the cap is small.
 *    CROSS       the cross portfolio and the LP share SIX targets (6 x PRIZE). PRIZE_LEVERAGE = total notional / the
 *                cross portfolio's collateral: a number, or "max" (default) = 95 % of the initial-margin limit.
 *                THE LIMIT THAT DECIDES THE SPLIT: InitOracleAmm accepts maxUtilBps 1..20000 only, and every
 *                inventory-increasing fill needs notional <= lpEquity x maxUtil / nMarkets — the LP never carries more
 *                than 2 x its equity, so cross notional <= 2 x LP equity whatever IM is. Hence the cross collateral is
 *                CROSS_USD=<usd> | CROSS_TARGETS=<n> | default AUTO = the largest collateral (in quarter targets, at
 *                most 2 targets) that still reaches the leverage asked for at 95 % of that limit; the LP gets the rest
 *                of the six targets. The ctx's caps: maxInvQty = 110 % of a cross leg, maxFillQty = maxInvQty / 7,
 *                maxUtilBps 20000.
 *  Env: PRIZE_USD (694.20 mainnet / 20 devnet), LIQ_USD per takeover portfolio (80 / 20), LIQ_LAYOUT=sides|shared,
 *  AMM_MAX_FEED_AGE (seconds, default 300: the OracleAmm ctx's maxFeedAge; the adapter keeps 60), AMM_PROFILE=tight|narrow,
 *  FUND_CAP_8H_BPS, FUND_BPS_PER_STEP, MAX_FRONT_BPS, INSURANCE_AUTH, INS_COOLDOWN_SLOTS, INS_WITHDRAW_DELAY_SLOTS, BUFFER_USD, BUFFER_AUTH,
 *  V2_BUILD_DIR, V2_KEY_DIR, V2_MANIFEST, V2_REF_MANIFEST, V2_ROUND, V2_STOP_AFTER=markets.
 *  No secret is printed: keypairs are only loaded / written 0600 (writeSecretFile), RPC keys are masked. */
import { Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createInitializeAccount3Instruction, createMint, getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  LEAN_REV, LEAN_CODE, DEX_SIZE, MARKET_SIZE, ADAPTER_CFG_SIZE, ORACLE_AMM_CTX_SIZE, openSpreadCapBps, matcherBandBps, slotsToMoveBps, assertCluster, maskSecrets, writeSecretFile, PORTFOLIO_SIZE, REWARD_CFG_SIZE, FEED_TYPE, PYTH_FEED_IDS, DEFAULT_PYTH_SHARD_ID, POS_SCALE,
  initDex, createMarket, marketParamsProblem, adapterInit, rewardInit, oracleAmmInit, initPortfolio, depositCollateral, depositInsurance, depositBuffer, setPortfolioMatcher, deriveInsPool, insInitPool, insDeposit, parseInsPool, parseModuleInsReceipt, INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, INS_MAX_COOLDOWN_SLOTS, INS_MAX_WITHDRAW_DELAY_SLOTS, INS_POOL_MIN_RENT_LAMPORTS, DEAD_INS_SHARES,
  deriveOracleAuth, deriveRewAuth, deriveDexVault, derivePythPriceFeedAccount, packFundingCap, parseDex, parseMarket, parsePortfolio, parseRewardCfg, parseOracleAmmCtx, parseAdapterConfig,
  oracleAmmMinHalfSpreadBps, type MarketParams, type VaultAccounts, type ClusterName, refreshLeg,
  AMM_ENTRY_IM_DIV, PV_VAULT_SIZE, PV_RECEIPT_SIZE, MAX_PV_LOCKUP_SLOTS, MAX_PV_WITHDRAW_DELAY_SLOTS, MAX_AMM_COOLDOWN_SLOTS, deriveVaultAuthority, pvInitVault, pvSetVaultMatcher, pvDeposit, parsePvVault, parsePvReceipt, vaultFeeTokProblems, setVaultMatcherProblems, DEAD_PV_SHARES, pvDepositWithSubmit, incReader, pvLiveMarkIxs,
  planCross, adverseMoves, fmtX, fmtPct, fmtMove, oracleAmmTradeFresh, TRADE_MODE, SIDE, type CrossPlan,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, Checks, conservation, programCodeHash, parseUsd, sleep, legRaw, liveManifestPath, customCode, errName } from "./_lean-lib.js";
import { pythCranker, mockFeedFor } from "./_r9-liq9-mock.js";   // _r11-liq: the ONLY change besides the feed account below

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const LIVE = argv.includes("--live"), DEVNET = argv.includes("--devnet");
if (LIVE && DEVNET) throw new Error("pass either --devnet or --live");
const MODE: "dry" | "devnet" | "live" = LIVE ? "live" : DEVNET ? "devnet" : "dry";
const EXEC = MODE !== "dry";
const CLUSTER: ClusterName = DEVNET ? "devnet" : "mainnet";
if (LIVE && process.env.CONFIRM_MAINNET !== "yes") throw new Error("--live sends MAINNET transactions: set CONFIRM_MAINNET=yes");
/** the build this runbook deploys: the five ELFs of the live round (abi.ts) */
// _ub: the pins of the build under test (never the mainnet pins of abi.ts)
const UBP = JSON.parse(fs.readFileSync(process.env.UB_PINS ?? (() => { throw new Error("UB_PINS (pins json of the build under test) is required"); })(), "utf8"));
if (!DEVNET) throw new Error("_ub-deploy is devnet only: run with --devnet");
const REV: string = UBP.rev, V2_CODE: typeof LEAN_CODE = UBP.code;
// ELF-only build of the commit with its pinned lean-svm (/home/ubuntu/build-tree/<rev>/elf-only.sh)
const BUILD = process.env.V2_BUILD_DIR ?? `/home/ubuntu/build-tree/${REV}/percolator-lean/build`;
// ONE key directory and ONE manifest per deployment; V2_KEY_DIR / V2_MANIFEST name them explicitly.
const KEY_DIR = process.env.V2_KEY_DIR ?? (DEVNET ? (process.env.V2_DEVNET_KEY_DIR ?? `${HOME}/.config/solana/lean-${REV}-devnet`) : `${HOME}/.config/solana/lean-v2-${REV}`);
/** V2_STOP_AFTER=markets: stop (exit 0) once step 3 is complete — the markets, their insurance / buffers / reward cfgs
 *  and first cranks exist, nothing of steps 4..7 was touched. Run again without it to continue. */
const STOP_AFTER = process.env.V2_STOP_AFTER ?? "";
if (STOP_AFTER !== "" && STOP_AFTER !== "markets") throw new Error("V2_STOP_AFTER must be markets");
const MANI_PATH = process.env.V2_MANIFEST ?? (DEVNET ? `${REPO}/lean-devnet/${REV}/manifest-v2-devnet.json` : `${REPO}/lean-mainnet-v2-${REV}.json`);
/** the LIVE round (READ ONLY, mainnet plans): its reward cfgs give the reward parameters of the new markets, its
 *  markets are the reference of the fee / OI / staleness parameters */
const REF_PATH = process.env.V2_REF_MANIFEST ?? liveManifestPath(REPO);
if (path.resolve(MANI_PATH) === path.resolve(REF_PATH)) throw new Error("refusing: the manifest to write is the live reference manifest");
const LIVE_REF = readManifest(REF_PATH);
const SOLANA_CLI = process.env.SOLANA_CLI ?? `${HOME}/.local/agave-latest/bin/solana`;
const rpcUrl = process.env.SOLANA_RPC_URL ?? `https://${CLUSTER}.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = makeConn(rpcUrl);
const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
// $6,942 = 10 targets x $694.20: the cross portfolio and the OracleAmm LP (six targets together), and per market the
// insurance (our module LP shares) and the bad-debt buffer
const PRIZE = parseUsd(process.env.PRIZE_USD ?? (DEVNET ? "20" : "694.20"));
const LIQ = parseUsd(process.env.LIQ_USD ?? (DEVNET ? "20" : "80"));   // ONE shared takeover portfolio of ~$80
/** cap (bps per 8 h) on the funding the market's oracle authority may pass; 0 = fundingCfg 0, no funding ever (see the
 *  header) */
const FUND_CAP = Number(process.env.FUND_CAP_8H_BPS ?? "5");
if (!Number.isInteger(FUND_CAP) || FUND_CAP < 0 || FUND_CAP > 1000) throw new Error("FUND_CAP_8H_BPS must be 0..1000");
const FUNDING_CFG = FUND_CAP > 0 ? packFundingCap(FUND_CAP) : 0n;
/** the adapter's fundingBpsPerStep (bps of the mark per crank; frozen at InitAdapter): the funding of ONE crank is at most
 *  this, and at most the cap rate x the slots since the last update. 0 on a market without a cap. */
const FUND_STEP = FUND_CAP > 0 ? BigInt(process.env.FUND_BPS_PER_STEP ?? "1") : 0n;
if (FUND_STEP < 0n || FUND_STEP > 10_000n) throw new Error("FUND_BPS_PER_STEP must be 0..10000");
if (process.env.FUND_BPS_PER_STEP !== undefined && FUND_STEP === 0n && process.env.FUND_BPS_PER_STEP !== "0") throw new Error("FUND_BPS_PER_STEP needs FUND_CAP_8H_BPS > 0");
const FUNDING_TEXT = FUND_CAP === 0 ? "none (fundingCfg 0)"
  : FUND_STEP > 0n ? `ON: cap ${FUND_CAP} bps / 8 h (Market.fundingCfg), adapter fundingBpsPerStep ${FUND_STEP} — each crank that moves the mark inside the clamp pays min(mark x ${FUND_STEP} bps, cap rate x slots since the last update, clamp budget left) in the direction of its price step`
  : `a cap of ${FUND_CAP} bps / 8 h that nobody delivers (adapter fundingBpsPerStep 0)`;
const MAINNET_USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const SYMS = ["BTC", "ETH"] as const;
type Sym = (typeof SYMS)[number];
const PROGRAMS = ["percolator", "oracle_adapter", "reward_module", "insurance_module", "oracle_amm_matcher", "percolator_vault"] as const;
/** the AMM LP vault's lockup (slots after a receipt's last deposit; immutable) and the first deposit that proves the bind */
if (LIVE && process.env.VAULT_LOCKUP_SLOTS === undefined) throw new Error("--live needs an explicit VAULT_LOCKUP_SLOTS (0..216000; immutable per vault)");
const VAULT_LOCKUP = BigInt(process.env.VAULT_LOCKUP_SLOTS ?? "0");
if (VAULT_LOCKUP < 0n || VAULT_LOCKUP > MAX_PV_LOCKUP_SLOTS) throw new Error(`VAULT_LOCKUP_SLOTS must be in 0..${MAX_PV_LOCKUP_SLOTS}`);
/** the vault's withdraw queue (0 = off) and the ctx's exit cooldown (vault ops 7 / 8 start / stop it); both immutable */
for (const k of ["VAULT_WITHDRAW_DELAY_SLOTS", "AMM_COOLDOWN_SLOTS"]) if (LIVE && process.env[k] === undefined) throw new Error(`--live needs an explicit ${k} (0 = none; immutable)`);
const VAULT_WITHDRAW_DELAY = BigInt(process.env.VAULT_WITHDRAW_DELAY_SLOTS ?? "0"), AMM_COOLDOWN = BigInt(process.env.AMM_COOLDOWN_SLOTS ?? "0");
if (VAULT_WITHDRAW_DELAY < 0n || VAULT_WITHDRAW_DELAY > MAX_PV_WITHDRAW_DELAY_SLOTS) throw new Error(`VAULT_WITHDRAW_DELAY_SLOTS must be in 0..${MAX_PV_WITHDRAW_DELAY_SLOTS}`);
if (AMM_COOLDOWN < 0n || AMM_COOLDOWN > MAX_AMM_COOLDOWN_SLOTS) throw new Error(`AMM_COOLDOWN_SLOTS must be in 0..${MAX_AMM_COOLDOWN_SLOTS}`);
const VAULT_PROBE = parseUsd(process.env.VAULT_PROBE_USD ?? "10");
type Prog = (typeof PROGRAMS)[number];
const TOKEN_ACCOUNT_SIZE = 165;

// ---- market parameters (see the header)
const MIN_MM = 1_000_000n;
/** bounded insurance fronting cap of every market: 10000 = the program's maximum (all of a market's insurance frontable) */
const MAX_FRONT_BPS = BigInt(process.env.MAX_FRONT_BPS ?? "5000");   // at most HALF of a market's insurance outstanding as fronts
if (MAX_FRONT_BPS < 0n || MAX_FRONT_BPS > 10_000n) throw new Error("MAX_FRONT_BPS must be in 0..10000");
/** who may withdraw a market's insurance (Market.insuranceAuth, frozen at birth) — see the header */
const INS_AUTH_MODE = (process.env.INSURANCE_AUTH ?? "module").toLowerCase() as "wallet" | "module" | "none";
if (!["wallet", "module", "none"].includes(INS_AUTH_MODE)) throw new Error("INSURANCE_AUTH must be wallet, module or none");
// insuranceAuth is frozen at CreateMarket. module is the default in EVERY mode, --live included (the decided design: the
// prize is LP shares on our receipt, no operator key over the insurance); wallet / none must be asked for. The mode is
// printed in the plan and in the DRY totals before anything is sent.
/** module mode: the pool's immutable withdraw cooldown (slots after a receipt's last deposit), frozen by InitPool */
if (LIVE && INS_AUTH_MODE === "module" && process.env.INS_COOLDOWN_SLOTS === undefined) throw new Error("--live with INSURANCE_AUTH=module needs an explicit INS_COOLDOWN_SLOTS (0..1512000; immutable per pool)");
const INS_COOLDOWN = BigInt(process.env.INS_COOLDOWN_SLOTS ?? "0");
if (INS_COOLDOWN < 0n || INS_COOLDOWN > INS_MAX_COOLDOWN_SLOTS) throw new Error(`INS_COOLDOWN_SLOTS must be in 0..${INS_MAX_COOLDOWN_SLOTS}`);
/** module mode: the pool's immutable withdraw delay (slots between RequestWithdraw and the Withdraw it allows; 0 = no
 *  queue), frozen by InitPool and part of the pool's address */
if (LIVE && INS_AUTH_MODE === "module" && process.env.INS_WITHDRAW_DELAY_SLOTS === undefined) throw new Error("--live with INSURANCE_AUTH=module needs an explicit INS_WITHDRAW_DELAY_SLOTS (0..1512000; immutable per pool)");
const INS_DELAY = BigInt(process.env.INS_WITHDRAW_DELAY_SLOTS ?? "0");
if (INS_DELAY < 0n || INS_DELAY > INS_MAX_WITHDRAW_DELAY_SLOTS) throw new Error(`INS_WITHDRAW_DELAY_SLOTS must be in 0..${INS_MAX_WITHDRAW_DELAY_SLOTS}`);
/** a603814 bad-debt buffer (see the header): per-market amount and who may withdraw it (Market.bufferAuth, frozen at birth) */
if (LIVE && (process.env.BUFFER_USD === undefined || process.env.BUFFER_AUTH === undefined)) throw new Error("--live needs an explicit BUFFER_USD (per market; 0 = none) and BUFFER_AUTH (wallet | none): Market.bufferAuth is immutable and a market without a buffer is wound down by its first bankruptcy");
const BUFFER = process.env.BUFFER_USD !== undefined ? parseUsd(process.env.BUFFER_USD) : DEVNET ? parseUsd("5") : PRIZE;   // the buffer is one of the prize targets of its market
const BUF_AUTH_MODE = (process.env.BUFFER_AUTH ?? "wallet").toLowerCase() as "wallet" | "module" | "none";
if (!["wallet", "module", "none"].includes(BUF_AUTH_MODE)) throw new Error("BUFFER_AUTH must be wallet, module or none");
/** BUFFER_AUTH=module (9f41737): Market.bufferAuth = the InsuranceModule BUFFER pool PDA ["buf_pool", market, cooldown
 *  (, delay)]; the buffer is LP shares on a module receipt of the funder (ours to withdraw through the pool's queue,
 *  BUFFER_WITHDRAW_DELAY_SLOTS after a RequestWithdraw; anybody may deposit next to it). The buffer is funded ONLY
 *  through the module: a core op-24 deposit before the pool's first deposit would belong to the dead shares. */
if (LIVE && BUF_AUTH_MODE === "module" && process.env.BUFFER_WITHDRAW_DELAY_SLOTS === undefined) throw new Error("--live with BUFFER_AUTH=module needs an explicit BUFFER_WITHDRAW_DELAY_SLOTS (0..1512000; immutable per pool)");
const BUF_DELAY = BigInt(process.env.BUFFER_WITHDRAW_DELAY_SLOTS ?? "0");
if (BUF_DELAY < 0n || BUF_DELAY > INS_MAX_WITHDRAW_DELAY_SLOTS) throw new Error(`BUFFER_WITHDRAW_DELAY_SLOTS must be in 0..${INS_MAX_WITHDRAW_DELAY_SLOTS}`);
if (BUF_AUTH_MODE === "module" && BUFFER > 0n && BUFFER <= DEAD_INS_SHARES) throw new Error("BUFFER_AUTH=module: BUFFER_USD must be above the 1000 dead atoms (or 0)");
// STANDING RULE from round 6 on (owner, 2026-12-08): a market's bufferAuth is the funder key and stays a key we hold, so
// the buffer can be withdrawn before the next migration (round 5's zero bufferAuth sent $2,499.86 to the reward pots).
if (Number(process.env.V2_ROUND ?? "8") >= 6 && BUF_AUTH_MODE === "none") throw new Error("round 6 and later: BUFFER_AUTH must be wallet (Market.bufferAuth = the funder key) or module (the buffer pool PDA: our buffer is a module receipt), both immutable — a buffer with a zero bufferAuth cannot be withdrawn by anybody");
// Market parameters: liqFee 50 bps / maxMove 5 bps; IM / MM from IM_BPS / MM_BPS (default 2000 / 1000). The mark moves at
// most maxMove per update and maxMove >> 1 when updated in consecutive slots (Program.lean:1045-1049): at 5 that is 2.5
// bps per slot at best (a full step every second slot). A position sitting AT maintenance margin (equity 10% of
// notional) needs ~420 slots (~170 s) of unanswered maximum adverse moves before it has bad debt (devnet: 421 at
// maxMove 5, 211 at 10, 175 at 12, 103 at 20; MM 500 halves it).
// Opening band: the core accepts a clamped fill within IM - MM of the mark and hands the matchers the same band. The
// band does not depend on maxMove: at the default margins (1000 bps) the OracleAmm's 604
// is out of reach for any realistic mark lag, so maxMove is chosen on the censorship window and the keeper's push
// cost alone. A taker's reduce-only close through the OracleAmm (mode 1) has no band.
// MAX_MOVE_BPS overrides; a matcher band below 10 bps is refused (the Pyth conf pad alone is 4-7 bps).
const MAX_MOVE = BigInt(process.env.MAX_MOVE_BPS ?? "5");
const IM_BPS = BigInt(process.env.IM_BPS ?? "2000"), MM_BPS = BigInt(process.env.MM_BPS ?? "1000");
/** cross layout: the leverage asked for, bps of the cross portfolio's collateral ("max" = 95 % of the IM limit; 0 = none) */
const CROSS_LEV_MAX = (10_000n * 10_000n * 95n) / (IM_BPS * 100n);
const CROSS_LEV_BPS = (process.env.PRIZE_LEVERAGE ?? "max").toLowerCase() === "max" ? CROSS_LEV_MAX : BigInt(Math.round(Number(process.env.PRIZE_LEVERAGE) * 10_000));
if (!(CROSS_LEV_BPS >= 0n && CROSS_LEV_BPS <= (10_000n * 10_000n) / IM_BPS)) throw new Error(`PRIZE_LEVERAGE must be "max" or 0..${Number((10_000n * 10_000n) / IM_BPS) / 1e4} (IM ${IM_BPS} bps)`);
/** the matcher's utilisation ceiling (InitOracleAmm: maxUtilBps 1..20000) and the share of it the plan uses (the mark moves) */
const AMM_UTIL_MAX = 20_000n, AMM_UTIL_PLAN = 19_000n;
/** cross layout: the cross portfolio's collateral and the LP's (together six targets); see PRIZE_LAYOUT */
const CROSS_EQ = process.env.CROSS_USD ? parseUsd(process.env.CROSS_USD) : process.env.CROSS_TARGETS ? BigInt(Math.round(Number(process.env.CROSS_TARGETS) * 1e6)) * PRIZE / 1_000_000n
  : (() => { const q = PRIZE / 4n, auto = (6n * PRIZE * AMM_UTIL_PLAN) / ((CROSS_LEV_BPS > 0n ? CROSS_LEV_BPS : 1n) + AMM_UTIL_PLAN), r = (auto / q) * q; return r > 2n * PRIZE ? 2n * PRIZE : r < q ? q : r; })();
const LP_EQ = 6n * PRIZE - CROSS_EQ;
if (!(CROSS_EQ > 0n && CROSS_EQ < 6n * PRIZE)) throw new Error("the cross collateral (CROSS_USD / CROSS_TARGETS) must be above 0 and below 6 x PRIZE_USD");
/** what TradeWithMatcher hands the OracleAmm as its band for these markets (the opening cap: IM - MM) */
const AMM_BAND = matcherBandBps({ imBps: IM_BPS, mmBps: MM_BPS });
if (AMM_BAND < 10n && process.env.ALLOW_DEAD_AMM !== "yes") throw new Error(`matcher band ${AMM_BAND} bps (maxMove ${MAX_MOVE}, IM ${IM_BPS}, MM ${MM_BPS}): the OracleAmm rejects (604) every open outside mark +- band and the conf pad alone is 4-7 bps. Set ALLOW_DEAD_AMM=yes to deploy an AMM nobody can open against.`);
const BASE_PARAMS = { imBps: IM_BPS, mmBps: MM_BPS, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: MAX_MOVE, maxOi: 1_000_000n * POS_SCALE, maxStaleness: BigInt(process.env.MAX_STALENESS ?? "9000") };   // MAX_STALENESS: devnet audit beds only   // no exitWindow: 06b4f17 ignores it
const SAME_KEYS = ["liqFeeBps", "tradeFeeBps", "maxOi", "maxStaleness"] as const;
/** the parts of the ctx no profile changes (maxUtilBps is the matcher's ceiling; the cross layout needs it) */
const AMM_BASE = { maxUtilBps: 20_000n, volMultBps: 5000, ewmaDecaySlots: 150 };
// An inventory-INCREASING quote must land inside the matcher band (mark +- (IM - MM)) or it is REJECTED (matcher 604):
//   offset from the mark = lag (|feed - mark|) + conf x confMult + edge,
//   edge = base (+ crossBeta) + skew + impact + quad + vol (<= toxicFlowMax) + toxic (<= toxicFlowMax) + lag x basisSurcharge + fee
// "tight" (the live rounds) caps the edge at 15 bps:
//   base 3 + crossBeta 1 + skew 1 + impact 2 + quad 0 + vol <= 3 + toxic <= 3 + fee 2, lag surcharge 25%; the conf pad cannot be
//   reduced (the matcher requires confMultBps >= 10000): BTC / ETH Pyth conf is ~2-6 bps
const AMM_TIGHT = { ...AMM_BASE, baseSpreadBps: 3n, reduceSpreadBps: 3n, maxSkewBps: 1n, impactBps: 2n, confMultBps: 10_000n, crossBetaBps: 1, toxicFlowMaxBps: 3, basisSurchargeBps: 2500, quadImpactBps: 0 };
// "narrow" (default whenever the matcher band is below 16 bps): the band is so small that every bp of edge is a bp of tolerated mark lag.
//   base 2 + impact <= 1 + vol <= 1 + toxic <= 1 + fee 2 = 4 (quiet, small fill) .. 7 bps, lag surcharge 25%, no skew and
//   no cross-market term; a reducing fill costs 2 bps (= the fee the LP pays on it).
const AMM_NARROW = { ...AMM_BASE, baseSpreadBps: 2n, reduceSpreadBps: 2n, maxSkewBps: 0n, impactBps: 1n, confMultBps: 10_000n, crossBetaBps: 0, toxicFlowMaxBps: 1, basisSurchargeBps: 2500, quadImpactBps: 0 };
const AMM_PROFILE = (process.env.AMM_PROFILE ?? (AMM_BAND < 16n ? "narrow" : "tight")).toLowerCase();
if (!["narrow", "tight"].includes(AMM_PROFILE)) throw new Error("AMM_PROFILE must be narrow or tight");
const AMM_PARAMS = AMM_PROFILE === "narrow" ? AMM_NARROW : AMM_TIGHT;
/** worst-case inventory-increasing edge of the profile, bps (every pad at its cap, full inventory, fee on top; without the lag surcharge) */
const AMM_WORST_EDGE = AMM_PARAMS.baseSpreadBps + BigInt(AMM_PARAMS.crossBetaBps) + AMM_PARAMS.maxSkewBps + AMM_PARAMS.impactBps + BigInt(AMM_PARAMS.quadImpactBps) + 2n * BigInt(AMM_PARAMS.toxicFlowMaxBps) + 2n;
const AMM_REST_EDGE = AMM_PARAMS.baseSpreadBps + 2n;
const MAX_FEED_AGE = 60n, MAX_CONF_BPS = 50n;
/** the OracleAmm ctx's own maxFeedAge (seconds for a Pyth slot; frozen at ctx creation, the matcher allows 1..300): the AMM
 *  rejects EVERY fill, mode-1 exits included, with 300 while the Pyth price account is older. Round 5: the maximum — the
 *  keeper's feed-age trigger (FEED_MAX_AGE_S, default 30 s) keeps the account far younger, and anyone can post the update.
 *  The oracle ADAPTER keeps its own 60 s (MAX_FEED_AGE): that one bounds the price a crank may move the mark to. */
const AMM_MAX_FEED_AGE = BigInt(process.env.AMM_MAX_FEED_AGE ?? "300");
if (AMM_MAX_FEED_AGE < 1n || AMM_MAX_FEED_AGE > 300n) throw new Error("AMM_MAX_FEED_AGE must be in 1..300 (seconds)");
/** takeover portfolios of the liquidator key: "sides" = one per side with LIQ_USD each (the layout before slices);
 *  "shared" = ONE portfolio with LIQ_USD that serves both sides and both markets — the keeper takes legs over in slices
 *  sized to its free capital and unloads each slice to the OracleAmm (scripts/_lean-liquidator.ts TAKEOVER_SLICE / UNLOAD) */
const LIQ_LAYOUT = (process.env.LIQ_LAYOUT ?? (DEVNET ? "sides" : "shared")).toLowerCase();   // mainnet DRY / --live: shared; devnet: the two side portfolios
if (LIQ_LAYOUT !== "sides" && LIQ_LAYOUT !== "shared") throw new Error("LIQ_LAYOUT must be sides or shared");
const LIQ_SIDES = LIQ_LAYOUT === "shared" ? (["shared"] as const) : (["long", "short"] as const);
/** reward module: same target mint / burn mode / epoch params as the live round's cfgs (read on-chain on mainnet; these are the devnet values) */
const REWARD_DEVNET = { targetMint: new PublicKey("So11111111111111111111111111111111111111112"), burnMode: 1, epochSlots: 32n, minBatchQuote: 1_000_000n, reserveRateE6: 1_000_000n };

function marketParams(initPrice: bigint, rewardRecipient: PublicKey, insuranceAuth: PublicKey | undefined, bufferAuth: PublicKey | undefined): MarketParams {
  return { initPrice, ...BASE_PARAMS, minMm: MIN_MM, rewardRecipient, fundingCfg: FUNDING_CFG, maxFrontBps: MAX_FRONT_BPS, insuranceAuth, bufferAuth };
}

const ck = new Checks();
const say = (l: string) => console.log(maskSecrets(l));
const sol = (lamports: number | bigint) => (Number(lamports) / 1e9).toFixed(5);
let mani: any = EXEC && fs.existsSync(MANI_PATH) ? readManifest(MANI_PATH) : {};
const save = () => { if (EXEC) { fs.mkdirSync(path.dirname(MANI_PATH), { recursive: true }); writeManifest(MANI_PATH, mani); } };
const sigs = (): Record<string, string> => (mani.signatures ??= {});
async function send(label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 400_000): Promise<string> {
  if (!EXEC) throw new Error("send() in a DRY run");
  await assertCluster(conn, CLUSTER);                       // before EVERY signature
  const s = await sendTx(conn, funder, ixs, signers, cu);
  sigs()[label] = s; save();
  say(`    tx ${label}: ${s}`);
  // DEVNET rehearsal hook for the resume path: stop right after the named transaction landed
  if (DEVNET && process.env.V2_TEST_ABORT_AFTER === label) throw new Error(`V2_TEST_ABORT_AFTER=${label}: stopping here on purpose (run again to resume)`);
  return s;
}
/** A named keypair of the deployment: loaded from KEY_DIR, created 0600 there when executing; in a DRY run a throwaway
 *  in-memory key (NOT persisted: its address is a placeholder). */
function namedKey(name: string): Keypair {
  const p = `${KEY_DIR}/${name}.json`;
  if (fs.existsSync(p)) return loadKp(p);
  const kp = Keypair.generate();
  if (EXEC) { fs.mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 }); writeSecretFile(p, JSON.stringify(Array.from(kp.secretKey))); }
  return kp;
}
const rent = (n: number) => conn.getMinimumBalanceForRentExemption(n);
const sha256File = (p: string) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");

(async () => {
  await assertCluster(conn, CLUSTER);
  say(`percolator-lean v2 (${REV}) deploy — ${MODE === "dry" ? "DRY RUN (mainnet plan; nothing is sent, nothing is written)" : MODE === "devnet" ? "DEVNET (executing)" : "MAINNET LIVE"}`);
  say(`funder / upgrade authority ${O.toBase58()} | keys ${KEY_DIR} | manifest ${MANI_PATH}${EXEC ? "" : " (not written in DRY)"}`);
  const need = { solRent: 0, solRentPrograms: 0, usdc: 0n };

  // ------------------------------------------------------------------ 0 local build == pinned ELFs of the revision
  say("\n[0 local v2 build]");
  for (const p of PROGRAMS) {
    const f = `${BUILD}/${p}.so`, st = fs.statSync(f);
    ck.ok(st.size === V2_CODE[p].len && sha256File(f) === V2_CODE[p].sha256, `${p}.so: ${st.size} B sha256 ${V2_CODE[p].sha256.slice(0, 16)}… == the pinned ${REV} build (abi.ts LEAN_CODE)`);
  }
  if (ck.fails.length) throw new Error("the local build is not the pinned v2 build");

  // ------------------------------------------------------------------ reference: the live round (mainnet only, read only)
  let rewardLike: Record<Sym, { targetMint: PublicKey; burnMode: number; epochSlots: bigint; minBatchQuote: bigint; reserveRateE6: bigint }> = { BTC: REWARD_DEVNET, ETH: REWARD_DEVNET };
  if (!DEVNET) {
    say(`\n[reference: the live round-${LIVE_REF.round} markets (read only)]`);
    for (const s of SYMS) {
      const m = parseMarket((await acct(conn, new PublicKey(LIVE_REF.markets[s].market)))!);
      const diff = SAME_KEYS.filter((k) => m[k] !== BASE_PARAMS[k]);
      ck.ok(diff.length === 0, `${s} live market ${LIVE_REF.markets[s].market}: ${SAME_KEYS.join(", ")} identical to the plan${diff.length ? ` — DIFFERENT: ${diff.join(", ")}` : ""}`);
      ck.note(`${s}: the live market has IM ${m.imBps} / MM ${m.mmBps} / maxMove ${m.maxMoveBps} bps, minMm ${m.minMm}, funding cap ${m.maxFund8hBps} bps / 8 h, maxFrontBps ${m.maxFrontBps} -> plan: IM ${IM_BPS} / MM ${MM_BPS} / maxMove ${MAX_MOVE} bps, minMm ${MIN_MM}, funding ${FUNDING_TEXT}, maxFrontBps ${MAX_FRONT_BPS}`);
      const rc = parseRewardCfg((await acct(conn, new PublicKey(LIVE_REF.markets[s].rewardCfg)))!);
      rewardLike[s] = { targetMint: rc.targetMint, burnMode: rc.burnMode, epochSlots: rc.epochSlots, minBatchQuote: rc.minBatchQuote, reserveRateE6: rc.reserveRateE6 };
    }
    ck.note(`AMM profile "${AMM_PROFILE}" (base ${AMM_PARAMS.baseSpreadBps} / reduce ${AMM_PARAMS.reduceSpreadBps} / skew ${AMM_PARAMS.maxSkewBps} / impact ${AMM_PARAMS.impactBps} / quad ${AMM_PARAMS.quadImpactBps} / toxicFlowMax ${AMM_PARAMS.toxicFlowMaxBps} / basisSurcharge ${AMM_PARAMS.basisSurchargeBps} / confMult ${AMM_PARAMS.confMultBps} for maxMove ${MAX_MOVE}); the live ctx runs "${LIVE_REF.ammVault?.profile ?? "?"}"`);
  }

  // ------------------------------------------------------------------ client-side parameter validation (the program's own 103 checks)
  say("\n[parameters]");
  const probe = marketParams(1_000_000n, Keypair.generate().publicKey, O, BUF_AUTH_MODE === "none" ? undefined : O);
  const prob = marketParamsProblem(probe);
  ck.ok(prob === null, `CreateMarket params pass the v2 checks: IM ${probe.imBps} MM ${probe.mmBps} liqFee ${probe.liqFeeBps} tradeFee ${probe.tradeFeeBps} maxMove ${probe.maxMoveBps} bps, minMm ${probe.minMm}, 100% of the trade fee -> the reward pot (rewardRecipient set), funding ${FUNDING_TEXT}${prob ? ` — ${prob}` : ""}`);
  {
    const coreCap = openSpreadCapBps(probe), kMm = slotsToMoveBps(probe.mmBps, probe.maxMoveBps), k5 = slotsToMoveBps(5n * probe.maxMoveBps, probe.maxMoveBps);
    ck.ok(AMM_WORST_EDGE + 7n <= AMM_BAND, `bands at maxMove ${MAX_MOVE}: CORE opening band IM - MM = ${coreCap} bps (bilateral / limit fills, error 130 beyond); OracleAmm band = ${AMM_BAND} bps (what the core hands the matcher; 604 beyond for mode 0 / 4 fills; a taker's mode-1 close is unbanded). AMM profile "${AMM_PROFILE}": quote offset = mark lag + Pyth conf + edge, edge ${AMM_REST_EDGE} bps at rest .. ${AMM_WORST_EDGE} bps worst case -> with a conf of 5 bps opens tolerate a mark lag of ${AMM_BAND - 5n - AMM_REST_EDGE} bps at rest and ${AMM_BAND - 5n - AMM_WORST_EDGE} bps in the worst case (required: worst edge + 7 bps of conf inside the band)`);
    ck.note(`censorship / keeper windows at maxMove ${MAX_MOVE} (top mark speed ${MAX_MOVE > 1n ? MAX_MOVE >> 1n : MAX_MOVE} bps per slot): a leg AT maintenance margin (${probe.mmBps} bps of equity) needs >= ${kMm} slots (~${Math.round(Number(kMm) * 0.4)} s) of unanswered maximum adverse moves before bad debt; the program's creation rule guarantees only 5 moves (${k5} slots). The liquidator must RefreshLeg losing legs inside that window (FIREWALL_REFRESH_BPS, d6d9c11 "Change 4")`);
  }
  if (FUND_STEP > 0n) {
    // what the cap means in money, and what a crank-timing holder of one side could take (see the header)
    // cross layout: the cross portfolio and the LP hold the same notional on opposite sides (leverage x the cross collateral)
    const crossNotional = (CROSS_EQ * CROSS_LEV_BPS) / 10_000n;
    const capDayBps = FUND_CAP * 3, lpNotional = crossNotional, prizeNotional = crossNotional / 2n;
    ck.note(`funding: ${FUNDING_TEXT}. Cap in money: at most ${capDayBps} bps of notional per day between the sides — a leg of the cross position ($${U(prizeNotional)} notional per leg) moves at most $${U((prizeNotional * BigInt(capDayBps)) / 10_000n)} a day between OUR two portfolios; the OracleAmm LP with the cross position's opposite inventory (~$${U(lpNotional)} notional over both markets) pays or receives at most $${U((lpNotional * BigInt(capDayBps)) / 10_000n)} a day. The sign of each crank's funding is the direction of its price step, and the crank is permissionless: a holder of one side that cranks only when the feed is on its side of the mark collects up to that rate. Price move + funding of one update stay inside the maxMove clamp`);
    ck.ok(FUND_CAP <= 10 || process.env.ALLOW_HIGH_FUNDING === "yes", `funding cap ${FUND_CAP} bps / 8 h <= 10: steering the sign by crank timing against the OracleAmm LP at its caps yields at most $${U((lpNotional * BigInt(capDayBps)) / 10_000n)} a day${FUND_CAP > 10 ? " — ABOVE the cost of the cranks (a few $ a day): a paying drain of the LP; ALLOW_HIGH_FUNDING=yes overrides" : ""}`);
  } else ck.note(`funding: ${FUNDING_TEXT}. The oracle authority of these markets is the Pyth adapter PDA — the prize positions pay and receive NO funding`);
  ck.ok(marketParamsProblem({ ...probe, fundingCfg: 1001n << 32n }) !== null && marketParamsProblem({ ...probe, fundingCfg: 1000n << 32n }) === null, "a funding cap above 1000 bps / 8 h would be rejected (the only fundingCfg rule left)");
  ck.ok(marketParamsProblem({ ...probe, rewardRecipient: undefined }) !== null, "CreateMarket WITHOUT a rewardRecipient would be rejected (tradeFeeBps > 0): the reward cfg is wired at birth");
  if (ck.fails.length) throw new Error("parameter validation failed");

  // ------------------------------------------------------------------ 1 programs
  say("\n[1 programs -> NEW ids]");
  const ids = {} as Record<Prog, PublicKey>;
  for (const p of PROGRAMS) {
    const kp = namedKey(`${p}-keypair`), f = `${BUILD}/${p}.so`;
    ids[p] = kp.publicKey;
    const progRent = (await rent(36)) + (await rent(45 + V2_CODE[p].len));
    let h = EXEC ? await programCodeHash(conn, kp.publicKey, V2_CODE[p].len) : null;
    if (!EXEC) { need.solRentPrograms += progRent; say(`  PLAN deploy ${p}.so (${V2_CODE[p].len} B) to a NEW program id, upgrade authority ${O.toBase58()}: rent ${sol(progRent)} SOL (+ the same again for the transient buffer, refunded)`); continue; }
    if (!h) {
      await assertCluster(conn, CLUSTER);
      say(`  deploying ${p}.so -> ${kp.publicKey.toBase58()} …`);
      // the CLI prints a recovery seed phrase for the intermediate buffer keypair: keep only the result lines
      const r = spawnSync(SOLANA_CLI, ["program", "deploy", f, "--program-id", `${KEY_DIR}/${p}-keypair.json`, "-u", rpcUrl, "-k", `${HOME}/.config/solana/id.json`, "--upgrade-authority", `${HOME}/.config/solana/id.json`], { encoding: "utf8", maxBuffer: 1 << 24 });
      const lines = `${r.stdout ?? ""}\n${r.stderr ?? ""}`.split("\n").filter((l) => /^(Program Id|Signature|Error|error)/.test(l));
      for (const l of lines) say(`    ${l}`);
      const sig = lines.map((l) => /^Signature: (\S+)/.exec(l)?.[1]).find(Boolean);
      if (sig) { sigs()[`deploy.${p}`] = sig; save(); }
      for (let i = 0; i < 20 && !(h = await programCodeHash(conn, kp.publicKey, V2_CODE[p].len)); i++) await sleep(1500);
      if (!h) throw new Error(`deploy of ${p} did not produce a program account`);
    }
    ck.ok(h.sha256 === V2_CODE[p].sha256 && h.restZero && h.authority === O.toBase58(), `${p} ${kp.publicKey.toBase58()}: on-chain code sha256 ${h.sha256.slice(0, 16)}… == ${REV} build (${V2_CODE[p].len} B; program data holds ${h.codeLen} B of code space), upgrade authority = funder`);
    // the upgrade authority is KEPT (the funder key) on every program — recorded per program, read from chain
    (mani.programs ??= {})[p] = { id: kp.publicKey.toBase58(), sha256: h.sha256, len: V2_CODE[p].len, upgradeAuthority: h.authority };
  }
  if (EXEC) { mani.upgradeAuthority = O.toBase58(); mani.upgradeAuthorityNote = "KEPT on all five programs (round-5 decision): the one key that can replace program code. Every market / oracle / insurance / buffer / reward role is zero or a program-derived address."; save(); }
  ck.note(`TRUST: the program upgrade authority ${O.toBase58()} is KEPT on all ${PROGRAMS.length} programs (${PROGRAMS.join(", ")}) — one key that can replace program code. Check: \`solana program show <program id>\` (Authority = this key) and sha256 of the ProgramData code == the pinned ${REV} hashes (abi.ts LEAN_CODE). No other admin role exists: DEX adminless, market oracleAuth = adapter PDA, adapter cfg self-signed (no admin), insuranceAuth = module pool PDA, bufferAuth ${BUF_AUTH_MODE === "none" ? "zero" : "the funder wallet (BUFFER_AUTH=wallet!)"}, rewardRecipient = reward-module PDA, OracleAmm ctx ownerless`);
  if (ck.fails.length) throw new Error("program verification failed");
  const P = ids.percolator, ADP = ids.oracle_adapter, RM = ids.reward_module, AMM = ids.oracle_amm_matcher, INSM = ids.insurance_module, PV = ids.percolator_vault;
  // the pool PDA carries the cooldown and the withdraw delay in its seeds (the address CreateMarket pins decides both)
  const poolOf = (market: PublicKey): PublicKey => deriveInsPool(INSM, market, INS_COOLDOWN, INS_DELAY)[0];
  const bufPoolOf = (market: PublicKey): PublicKey => deriveInsPool(INSM, market, INS_COOLDOWN, BUF_DELAY, 1)[0];
  const insAuthFor = (market: PublicKey): PublicKey | undefined => INS_AUTH_MODE === "wallet" ? O : INS_AUTH_MODE === "module" ? poolOf(market) : undefined;
  Object.assign(mani, { abi: "v2", commit: REV, round: Number(process.env.V2_ROUND ?? "8"), cluster: CLUSTER, network: DEVNET ? `devnet (${REV})` : "mainnet-beta", percolator: P.toBase58(), oracleAdapter: ADP.toBase58(),
    rewardModule: RM.toBase58(), insuranceModule: INSM.toBase58(), oracleAmmMatcher: AMM.toBase58(), percolatorVault: PV.toBase58(), upgradeAuthority: O.toBase58(), ownersKey: "funder/id.json" });
  save();

  // ------------------------------------------------------------------ 2 quote mint + DEX
  say("\n[2 quote mint, DEX]");
  let mint: PublicKey;
  if (!DEVNET) mint = MAINNET_USDC;
  else if (mani.usdc) mint = new PublicKey(mani.usdc);
  else { await assertCluster(conn, "devnet"); mint = await createMint(conn, funder, O, null, 6); mani.usdc = mint.toBase58(); save(); say(`  devnet test USDC mint ${mint.toBase58()} (6 decimals, no freeze authority)`); }
  mani.usdc = mint.toBase58();
  const fTok = getAssociatedTokenAddressSync(mint, O);
  if (DEVNET) { await getOrCreateAssociatedTokenAccount(conn, funder, mint, O); const bal = await conn.getTokenAccountBalance(fTok).then((b) => BigInt(b.value.amount)).catch(() => 0n); if (bal < 10n * PRIZE && process.env.V2_NO_MINT !== "1") await mintTo(conn, funder, mint, fTok, funder, 100n * PRIZE + 10n * LIQ); }
  const vaultRent = await rent(TOKEN_ACCOUNT_SIZE);
  let DEX: PublicKey;
  if (mani.dex) DEX = new PublicKey(mani.dex);
  else {
    const kp = Keypair.generate(); DEX = kp.publicKey;
    const r = await rent(DEX_SIZE);
    need.solRent += r + vaultRent;
    const ixs = [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: DEX, lamports: r, space: DEX_SIZE, programId: P }),
      initDex(P, { dex: DEX, admin: O, mint, decimals: 6, allowFreeze: DEVNET ? 0 : 1 })];
    if (EXEC) { await send("initDex", ixs, [kp]); mani.dex = DEX.toBase58(); save(); }
    else say(`  PLAN InitDex: Dex ${DEX_SIZE} B (rent ${sol(r)} SOL) + vault PDA token account (rent ${sol(vaultRent)} SOL), quote mint ${mint.toBase58()} allowFreeze ${DEVNET ? 0 : 1}; data ${ixs[1].data.length} B, ${ixs[1].keys.length} accounts`);
  }
  const V: VaultAccounts = { dex: DEX, mint, vault: deriveDexVault(P, DEX)[0] };
  if (EXEC) { const d = parseDex((await acct(conn, DEX))!); ck.ok(d.quoteMint.equals(mint) && d.vault.equals(V.vault), `DEX ${DEX.toBase58()}: ${DEX_SIZE} B, adminless, quote mint ${mint.toBase58()}`); }

  // ------------------------------------------------------------------ 3 markets + Pyth adapters + reward cfgs
  say("\n[3 markets (oracleAuth = Pyth adapter PDA from birth) + reward cfgs]");
  mani.markets ??= {}; mani.pythOracle ??= { markets: {}, shardId: DEFAULT_PYTH_SHARD_ID, treasuryId: 7, maxFeedAgeSec: Number(MAX_FEED_AGE), maxConfBps: Number(MAX_CONF_BPS) };
  const mk = {} as Record<Sym, { market: PublicKey; marketId: bigint; adapterCfg: PublicKey; feed: PublicKey; feedId: string; price: bigint }>;
  for (const s of SYMS) {
    const feedId = PYTH_FEED_IDS[s], feed = mockFeedFor(s);   // _r11-liq: was derivePythPriceFeedAccount(DEFAULT_PYTH_SHARD_ID, feedId)
    let e = mani.markets[s];
    if (e?.market && e.rewardCfgInitialized && e.firstCrankAt) { mk[s] = { market: new PublicKey(e.market), marketId: BigInt(e.marketId), adapterCfg: new PublicKey(e.adapterCfg), feed, feedId, price: parseMarket((await acct(conn, new PublicKey(e.market)))!).markPrice }; continue; }
    // RESUME. A recorded market whose CreateMarket never landed is forgotten; one that exists is CONTINUED (never a second
    // market): its reward cfg key was persisted before CreateMarket was sent, the token accounts are recorded when created.
    if (EXEC && e?.market && !(await acct(conn, new PublicKey(e.market)))) { say(`  ${s}: the recorded market ${e.market} was never created (its transaction did not land): starting over`); delete mani.markets[s]; delete mani.pythOracle.markets[s]; save(); e = undefined; }
    const resume = EXEC && !!e?.market;
    const mKp = Keypair.generate(), aKp = Keypair.generate(), qv = Keypair.generate(), te = Keypair.generate(), bs = Keypair.generate();
    const mPub = resume ? new PublicKey(e.market) : mKp.publicKey, aPub = resume ? new PublicKey(e.adapterCfg) : aKp.publicKey;
    const rKeyName = resume ? String(e.rewardCfgKey) : `reward-cfg-${s}-${mKp.publicKey.toBase58().slice(0, 12)}`;
    if (resume && !fs.existsSync(`${KEY_DIR}/${rKeyName}.json`)) throw new Error(`${s}: market ${e.market} exists but its reward cfg key ${KEY_DIR}/${rKeyName}.json is missing — cannot finish this market`);
    const rKp = namedKey(rKeyName);
    const [oracleAuth] = deriveOracleAuth(ADP, aPub), [rewAuth] = deriveRewAuth(RM, rKp.publicKey);
    const cr = pythCranker(conn, funder, { adapter: ADP, adapterCfg: aPub, percolator: P, market: mPub, feedId, symbol: s, shardId: DEFAULT_PYTH_SHARD_ID, treasuryId: 7, seedTag: "v2d", log: (l) => say(`    ${l}`) });
    const rd = await cr.read();
    if (!rd) throw new Error(`${s}: no cross-checked Pyth price`);
    const insAuth = insAuthFor(mPub);
    const bufAuth = BUF_AUTH_MODE === "wallet" ? O : BUF_AUTH_MODE === "module" ? bufPoolOf(mPub) : undefined;
    const bufInit = BUF_AUTH_MODE === "module" ? [insInitPool(INSM, { payer: O, market: mKp.publicKey, dex: DEX, quoteMint: mint, percolatorProgram: P, cooldownSlots: INS_COOLDOWN, withdrawDelaySlots: BUF_DELAY, poolKind: 1 })] : [];
    const params = marketParams(rd.priceE6, rewAuth, insAuth, bufAuth), like = rewardLike[s];
    const rents = { market: await rent(MARKET_SIZE), cfg: await rent(ADAPTER_CFG_SIZE), rew: await rent(REWARD_CFG_SIZE), tok: vaultRent };
    need.solRent += rents.market + rents.cfg + rents.rew + 3 * rents.tok;
    const tx1 = [
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mKp.publicKey, lamports: rents.market, space: MARKET_SIZE, programId: P }),
      createMarket(P, { dex: DEX, market: mKp.publicKey, mint, oracleAuth, params }),
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: aKp.publicKey, lamports: rents.cfg, space: ADAPTER_CFG_SIZE, programId: ADP }),
      adapterInit(ADP, { cfg: aKp.publicKey, payer: O, percolator: P, market: mKp.publicKey, feed, feedType: FEED_TYPE.PYTH_V2, maxFeedAge: MAX_FEED_AGE, maxConfBps: MAX_CONF_BPS, fundingBpsPerStep: FUND_STEP, feedId: Buffer.from(feedId, "hex") }),
      // module mode: the pool PDA is created in the SAME transaction as its market, so nobody else can call the
      // permissionless InitPool first (it could not choose another cooldown / delay: both are in the pinned address)
      ...(INS_AUTH_MODE === "module" ? [insInitPool(INSM, { payer: O, market: mKp.publicKey, dex: DEX, quoteMint: mint, percolatorProgram: P, cooldownSlots: INS_COOLDOWN, withdrawDelaySlots: INS_DELAY })] : []),
    ];
    // BUFFER_AUTH=module: the buffer pool is created with the market too when the transaction has room for it; otherwise
    // in the next one (anybody may send InitPool, but the kind, cooldown and delay are in the address the market pins)
    const txSize = (ixs: TransactionInstruction[]) => new Transaction({ feePayer: O, recentBlockhash: "11111111111111111111111111111111" }).add(...ixs).serializeMessage().length + 1 + 64 * 3;
    const bufInitOwnTx = bufInit.length > 0 && txSize([...tx1, ...bufInit]) > 1232;
    if (!bufInitOwnTx) tx1.push(...bufInit);
    { // the whole birth must fit one transaction (1232 B)
      const size = txSize(tx1);
      if (size > 1232) throw new Error(`${s}: the market-birth transaction is ${size} B > 1232 B`);
      if (!EXEC) say(`  ${s}: market-birth transaction ${size} B (limit 1232)`);
    }
    if (INS_AUTH_MODE === "module") need.solRent += Number(INS_POOL_MIN_RENT_LAMPORTS) + (await rent(MODULE_INS_RECEIPT_SIZE));
    if (BUF_AUTH_MODE === "module") { need.solRent += Number(INS_POOL_MIN_RENT_LAMPORTS) + (BUFFER > 0n ? await rent(MODULE_INS_RECEIPT_SIZE) : 0); if (!EXEC) say(`  PLAN ${s}: InsuranceModule InitPool kind 1 (buffer pool, 27 B data, withdraw delay ${BUF_DELAY} slots) ${bufInitOwnTx ? "in its OWN transaction right after the market's" : "in the market-birth transaction"} — bufferAuth ${bufAuth!.toBase58()}; our buffer $${U(BUFFER)} goes in through the pool (a ${MODULE_INS_RECEIPT_SIZE} B module receipt of the funder), never with core op 24`); }
    const tokAccts = [{ key: qv.publicKey, mint }, { key: te.publicKey, mint: like.targetMint }, ...(like.burnMode === 1 ? [{ key: bs.publicKey, mint: like.targetMint }] : [])];
    const tx2 = tokAccts.flatMap((t) => [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: t.key, lamports: rents.tok, space: TOKEN_ACCOUNT_SIZE, programId: TOKEN_PROGRAM_ID }), createInitializeAccount3Instruction(t.key, t.mint, rewAuth)]);
    const tx3 = [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rKp.publicKey, lamports: rents.rew, space: REWARD_CFG_SIZE, programId: RM }),
      rewardInit(RM, { cfg: rKp.publicKey, payer: O, percolator: P, dex: DEX, market: mKp.publicKey, quoteMint: mint, quoteVault: qv.publicKey, targetMint: like.targetMint, targetEscrow: te.publicKey,
        burnSink: like.burnMode === 1 ? bs.publicKey : undefined, burnMode: like.burnMode as 0 | 1, epochSlots: like.epochSlots, minBatchQuote: like.minBatchQuote, reserveRateE6: like.reserveRateE6 })];
    if (!EXEC) {
      say(`  PLAN ${s}: CreateMarket (${tx1[1].data.length} B data, ${tx1[1].keys.length} accounts) + InitAdapter${INS_AUTH_MODE === "module" ? ` + InsuranceModule InitPool (${INS_DELAY > 0n ? 26 : 18} B data, 7 accounts, cooldown ${INS_COOLDOWN} slots, withdraw delay ${INS_DELAY} slots, ${INS_POOL_SIZE} B pool, rent ${sol(INS_POOL_MIN_RENT_LAMPORTS)} SOL)` : ""} in ONE tx — insuranceAuth ${insAuth ? `${insAuth.toBase58()} (${INS_AUTH_MODE})` : "ZERO (donate-only)"}; Market ${MARKET_SIZE} B (${sol(rents.market)} SOL), adapter cfg ${ADAPTER_CFG_SIZE} B (${sol(rents.cfg)} SOL), Pyth feed ${feed.toBase58()} (shard ${DEFAULT_PYTH_SHARD_ID}), initPrice = cross-checked Pyth at send time (now $${U(rd.priceE6)})`);
      say(`       reward cfg ${REWARD_CFG_SIZE} B (${sol(rents.rew)} SOL) + ${tokAccts.length} token accounts (${sol(tokAccts.length * rents.tok)} SOL): target mint ${like.targetMint.toBase58()}, burnMode ${like.burnMode}, epochSlots ${like.epochSlots}, minBatchQuote ${like.minBatchQuote}, reserveRateE6 ${like.reserveRateE6}; then the first real-Pyth crank`);
      mk[s] = { market: mKp.publicKey, marketId: BigInt(SYMS.indexOf(s) + 1), adapterCfg: aKp.publicKey, feed, feedId, price: rd.priceE6 };
      continue;
    }
    if (!resume) {
      // recorded (with the name of the persisted reward-cfg key) BEFORE the transaction is sent
      mani.markets[s] = e = { market: mKp.publicKey.toBase58(), adapterCfg: aKp.publicKey.toBase58(), oracleAuth: oracleAuth.toBase58(), rewardCfg: rKp.publicKey.toBase58(), rewAuth: rewAuth.toBase58(), rewardCfgKey: rKeyName, insuranceAuth: insAuth?.toBase58() ?? null, insuranceAuthMode: INS_AUTH_MODE, bufferAuth: bufAuth?.toBase58() ?? null, bufferAuthMode: BUF_AUTH_MODE,
        maxMoveBps: Number(params.maxMoveBps), tradeFeeBps: Number(params.tradeFeeBps), minMm: MIN_MM.toString(), initPrice: rd.priceE6.toString(), createdAt: new Date().toISOString() };
      mani.pythOracle.markets[s] = { feedId, priceFeedAccount: feed.toBase58(), adapterCfg: aKp.publicKey.toBase58(), oracleAuthPda: oracleAuth.toBase58(), maxFeedAgeSec: Number(MAX_FEED_AGE), maxConfBps: Number(MAX_CONF_BPS),
        createdAt: new Date().toISOString(), rotatedAt: new Date().toISOString(), note: "oracleAuth = the adapter PDA from birth (no operator key ever)" };
      save();
      await send(`${s}.market+adapter`, tx1, [mKp, aKp]);
    }
    if (BUF_AUTH_MODE === "module" && !(await acct(conn, bufPoolOf(mPub)))) await send(`${s}.buffer-pool`, [insInitPool(INSM, { payer: O, market: mPub, dex: DEX, quoteMint: mint, percolatorProgram: P, cooldownSlots: INS_COOLDOWN, withdrawDelaySlots: BUF_DELAY, poolKind: 1 })]);
    const m0 = parseMarket((await acct(conn, mPub))!);
    if ((m0.bufferAuth?.toBase58() ?? null) !== (e.bufferAuth ?? null)) throw new Error(`${s}: market ${mPub.toBase58()} bufferAuth ${m0.bufferAuth?.toBase58() ?? "zero"} != recorded ${e.bufferAuth}`);
    if ((m0.insuranceAuth?.toBase58() ?? null) !== (e.insuranceAuth ?? null)) throw new Error(`${s}: market ${mPub.toBase58()} insuranceAuth ${m0.insuranceAuth?.toBase58() ?? "zero"} != recorded ${e.insuranceAuth}`);
    if (!m0.rewardRecipient.equals(rewAuth) || !m0.oracleAuth.equals(oracleAuth)) throw new Error(`${s}: market ${mPub.toBase58()} does not carry the recorded reward recipient / oracle authority`);
    e.marketId = m0.marketId.toString(); save();
    if (INS_AUTH_MODE === "module") {
      const pool = poolOf(mPub), pb = await acct(conn, pool);
      if (!pb) throw new Error(`${s}: the InsuranceModule pool ${pool.toBase58()} was not created with the market`);
      const pl = parseInsPool(pb);
      if (!pl.market.equals(mPub) || !pl.dex.equals(DEX) || !pl.percolatorProgram.equals(P) || pl.cooldownSlots !== INS_COOLDOWN || pl.withdrawDelaySlots !== INS_DELAY) throw new Error(`${s}: pool ${pool.toBase58()} is not bound to this market / cooldown ${INS_COOLDOWN} / withdraw delay ${INS_DELAY}`);
      e.insPool = pool.toBase58(); e.insCooldownSlots = INS_COOLDOWN.toString(); e.insWithdrawDelaySlots = INS_DELAY.toString(); save();
    }
    if (BUF_AUTH_MODE === "module") {
      const pool = bufPoolOf(mPub), pl = parseInsPool((await acct(conn, pool))!);
      if (pl.poolKind !== 1 || !pl.market.equals(mPub) || !pl.dex.equals(DEX) || !pl.percolatorProgram.equals(P) || pl.cooldownSlots !== INS_COOLDOWN || pl.withdrawDelaySlots !== BUF_DELAY) throw new Error(`${s}: buffer pool ${pool.toBase58()} is not a kind-1 pool of this market / cooldown ${INS_COOLDOWN} / withdraw delay ${BUF_DELAY}`);
      e.bufPool = pool.toBase58(); e.bufCooldownSlots = INS_COOLDOWN.toString(); e.bufWithdrawDelaySlots = BUF_DELAY.toString(); save();
    }
    // RESUME (module mode): a run that died between the deposit transaction and its record finds the recorded receipt
    // funded on chain — the deposit landed, only the record is missing; depositing again would put a second PRIZE in
    // (found on the round-9 devnet rehearsal: lean-devnet/27bc839/logs/37-*, 41-*)
    if (!e.insuranceDepositedAt && INS_AUTH_MODE === "module" && e.insReceipt) {
      const had = await acct(conn, new PublicKey(e.insReceipt));
      if (had && had.length === MODULE_INS_RECEIPT_SIZE && parseModuleInsReceipt(had).shares > 0n) { e.insuranceDepositedAt = new Date().toISOString(); e.insuranceDeposited = PRIZE.toString(); e.bufferDeposited = BUFFER.toString(); save(); }
    }
    if (!e.insuranceDepositedAt) {
      const VA = { dex: DEX, mint, vault: deriveDexVault(P, DEX)[0] };
      // the market's bad-debt buffer goes in with the insurance, in the same transaction (op 24; nothing when BUFFER_USD is 0)
      // BUFFER_AUTH=module: NOT here — the buffer is deposited through its pool (below), never with core op 24
      const bufIx = BUFFER > 0n && BUF_AUTH_MODE !== "module" ? [depositBuffer(P, VA, { market: mPub, depositor: O, sourceToken: fTok, amount: BUFFER })] : [];
      if (INS_AUTH_MODE === "module") {   // our insurance prize = LP shares of the market's pool, held by a module receipt of the funder
        const rc = Keypair.generate();
        e.insReceipt = rc.publicKey.toBase58(); save();   // recorded before it is sent (a receipt key is only needed once, to create the account)
        await send(`${s}.insurance`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rc.publicKey, lamports: await rent(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM }),
          insDeposit(INSM, VA, { market: mPub, receipt: rc.publicKey, owner: O, percolatorProgram: P, sourceToken: fTok, amount: PRIZE,
            // a fresh receipt must sign its first deposit (rc signs this transaction for the createAccount anyway);
            // minShares: the pool is empty (created with the market), so exactly PRIZE - the dead shares are minted — a
            // deposit somebody slipped in before ours would change that and fails this one (510) instead of diluting it
            poolCooldownSlots: INS_COOLDOWN, poolWithdrawDelaySlots: INS_DELAY, minShares: PRIZE - DEAD_INS_SHARES, receiptSigner: true }), ...bufIx], [rc]);
      } else   // core op 8: no receipt, no shares — it belongs to whoever holds insuranceAuth
        await send(`${s}.insurance`, [depositInsurance(P, VA, { market: mPub, depositor: O, sourceToken: fTok, amount: PRIZE }), ...bufIx]);
      e.insuranceDepositedAt = new Date().toISOString(); e.insuranceDeposited = PRIZE.toString(); e.bufferDeposited = BUFFER.toString(); save();
    }
    if (BUF_AUTH_MODE === "module" && BUFFER > 0n && !e.bufferDepositedAt) {   // our buffer = LP shares of the market's BUFFER pool on a module receipt of the funder
      const VA = { dex: DEX, mint, vault: deriveDexVault(P, DEX)[0] };
      const pre = parseMarket((await acct(conn, mPub))!).buffer ?? 0n, had = e.bufReceipt ? await acct(conn, new PublicKey(e.bufReceipt)) : null;
      if (had && parseModuleInsReceipt(had).shares > 0n) { e.bufferDepositedAt = new Date().toISOString(); save(); }   // RESUME: the deposit landed, only the record is missing
      else {
        // an op-24 deposit somebody made before ours would go to the dead shares with our first deposit: the market's
        // buffer must be empty (minShares cannot see it: a first deposit always mints amount - 1000)
        if (pre !== 0n) throw new Error(`${s}: the market's buffer already holds $${U(pre)} before the pool's first deposit — it would be locked with the dead shares; not depositing`);
        const rc = Keypair.generate();
        e.bufReceipt = rc.publicKey.toBase58(); save();
        await send(`${s}.buffer`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rc.publicKey, lamports: await rent(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM }),
          insDeposit(INSM, VA, { market: mPub, receipt: rc.publicKey, owner: O, percolatorProgram: P, sourceToken: fTok, amount: BUFFER, poolCooldownSlots: INS_COOLDOWN, poolWithdrawDelaySlots: BUF_DELAY, poolKind: 1, minShares: BUFFER - DEAD_INS_SHARES, receiptSigner: true })], [rc]);
        e.bufferDepositedAt = new Date().toISOString(); save();
      }
    }
    if (!e.quoteVault) {
      await send(`${s}.reward-token-accounts`, tx2, [qv, te, ...(like.burnMode === 1 ? [bs] : [])]);
      Object.assign(e, { quoteVault: qv.publicKey.toBase58(), targetEscrow: te.publicKey.toBase58(), burnSink: like.burnMode === 1 ? bs.publicKey.toBase58() : undefined }); save();
    }
    if (!e.rewardCfgInitialized) {
      const tx3r = [tx3[0], rewardInit(RM, { cfg: rKp.publicKey, payer: O, percolator: P, dex: DEX, market: mPub, quoteMint: mint, quoteVault: new PublicKey(e.quoteVault), targetMint: like.targetMint, targetEscrow: new PublicKey(e.targetEscrow),
        burnSink: like.burnMode === 1 ? new PublicKey(e.burnSink) : undefined, burnMode: like.burnMode as 0 | 1, epochSlots: like.epochSlots, minBatchQuote: like.minBatchQuote, reserveRateE6: like.reserveRateE6 })];
      await send(`${s}.reward-cfg`, tx3r, [rKp]);
      e.rewardCfgInitialized = true; save();
    }
    const c1 = await cr.crank();
    if (c1.sig) { sigs()[`${s}.first-pyth-crank`] = c1.sig; }
    e.firstCrankAt = new Date().toISOString(); save();
    say(`    ${s} first real-Pyth crank: mark $${U(c1.market.markPrice)} (feed $${U(c1.feedPrice)})`);
    mk[s] = { market: mPub, marketId: m0.marketId, adapterCfg: aPub, feed, feedId, price: m0.markPrice };
  }
  if (EXEC) {
    Object.assign(mani, { market: mani.markets.BTC.market, oracleAuth: mani.markets.BTC.oracleAuth, rewardCfg: mani.markets.BTC.rewardCfg, rewAuth: mani.markets.BTC.rewAuth, quoteVault: mani.markets.BTC.quoteVault,
      targetEscrow: mani.markets.BTC.targetEscrow, burnSink: mani.markets.BTC.burnSink, fundingCfg: FUND_CAP > 0 ? { maxFund8hBps: FUND_CAP, packed: FUNDING_CFG.toString(), adapterFundingBpsPerStep: Number(FUND_STEP) } : null,
      feeModel: { tradeFeeTo: "rewardAccrued (100%, per market)", insuranceShare: 0, note: "v2 (1ec11db): no rewardBps, no DEX surplus bucket, V = C + I + R + F" },
      fronting: { maxFrontBps: Number(MAX_FRONT_BPS), note: "bounded insurance fronting; insFronted is zeroed only at resolve" },
      insurance: { authMode: INS_AUTH_MODE, ...(INS_AUTH_MODE === "module" ? { cooldownSlots: INS_COOLDOWN.toString(), withdrawDelaySlots: INS_DELAY.toString() } : {}),
        note: INS_AUTH_MODE === "module" ? `Market.insuranceAuth = the InsuranceModule pool PDA (160 B, 1bcb95f); insurance is LP shares (104 B module receipts); Withdraw pays cash only floor(shares * I / totalShares), also while insFronted > 0${INS_DELAY > 0n ? `, and only under a RequestWithdraw that is ${INS_DELAY} slots old (a matured request never expires)` : ""}`
          : "1ec11db: core op 9 WithdrawInsurance is signed by Market.insuranceAuth, amount <= I_m, no gate (also while insFronted > 0); no receipts" } });
    save();
  }

  // ------------------------------------------------------------------ helpers for portfolios / insurance
  const pflRent = await rent(PORTFOLIO_SIZE);
  async function portfolio(name: string, owner: Keypair, amount: bigint, record: (k: string) => void, existing?: string): Promise<PublicKey> {
    if (existing) return new PublicKey(existing);
    // RESUME: the address is written to the manifest (`pending`) BEFORE the transaction that creates and funds the
    // portfolio. A run that died between that transaction and its record finds the pending address on chain = it
    // landed: record it, never fund a second one (the account key is only needed once, to create the account). A
    // pending address that is NOT on chain = the transaction never landed: a new key.
    const pend: string | undefined = EXEC ? mani.pending?.[`pfl.${name}`] : undefined;
    if (pend && (await acct(conn, new PublicKey(pend)))) {
      say(`    portfolio ${name} ${pend}: created and funded by an earlier, interrupted run (found on chain): recorded, not funded again`);
      record(pend); delete mani.pending[`pfl.${name}`]; save();
      return new PublicKey(pend);
    }
    const kp = Keypair.generate();
    need.solRent += pflRent; need.usdc += amount;
    if (!EXEC) { say(`  PLAN portfolio ${name}: ${PORTFOLIO_SIZE} B (rent ${sol(pflRent)} SOL), owner ${owner.publicKey.toBase58()}, DepositCollateral $${U(amount)}`); return kp.publicKey; }
    (mani.pending ??= {})[`pfl.${name}`] = kp.publicKey.toBase58(); save();
    await send(`pfl.${name}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: pflRent, space: PORTFOLIO_SIZE, programId: P }),
      initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: owner.publicKey }), depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount })], [kp, owner]);
    record(kp.publicKey.toBase58()); delete mani.pending[`pfl.${name}`]; save();
    return kp.publicKey;
  }

  if (STOP_AFTER === "markets" && EXEC) { say(`\nV2-DEPLOY ${MODE.toUpperCase()}: stopped after step 3 (V2_STOP_AFTER=markets): ${ck.pass} ok, ${ck.fails.length} failed -> ${MANI_PATH}`); process.exit(ck.fails.length ? 1 : 0); }

  // ------------------------------------------------------------------ 4 AMM ctx + LP, 5 prizes
  say("\n[4 ownerless Pyth-fed OracleAmm ctx + LP | 5 prize portfolios and insurance]");
  mani.prizes ??= {};
  // ONE OracleAmm ctx serves both markets (the a603814 matcher is multi-market: one LP portfolio, per-market inventory caps,
  // utilization split equally over the allowed markets). The two AMM targets ($PRIZE per market) are therefore ONE
  // portfolio holding 2 x PRIZE. Caps: mainnet = each market's inventory is capped at a notional of ONE target
  // (maxInvQty = PRIZE / mark, maxFillQty = maxInvQty / 7); devnet keeps fixed caps.
  // CROSS layout: the caps follow the position instead. The cross legs are sized against the margins and 95 % of the
  // matcher's utilisation ceiling (5 % is left for the mark to move between here and the fills), then maxInvQty = 110 %
  // of a leg, maxFillQty = maxInvQty / 7, maxUtilBps = the ceiling (20000). 9db4c10 adds the matcher's ENTRY cap (609):
  // the LP's total initial margin within a tenth of its equity after every inventory-increasing fill — at IM 500 that
  // is all inventory <= 2 x the LP's equity, the same total as the utilisation ceiling; planCross sizes inside 95 % of it.
  const HUGE = 1n << 60n;
  const crossSize: CrossPlan | null = CROSS_LEV_BPS > 0n ? planCross({ equity: CROSS_EQ, leverageBps: CROSS_LEV_BPS, imBps: IM_BPS, lp: { equity: LP_EQ, maxUtilBps: AMM_UTIL_PLAN, allowedCount: 2n },
    legs: SYMS.map((s, i) => ({ symbol: s, takerIsLong: i === 0, mark: mk[s].price, maxInvQty: HUGE, maxFillQty: HUGE, lpInvSameSide: 0n, held: 0n })) }) : null;
  if (crossSize) { const im = (crossSize.notional * IM_BPS + 9_999n) / 10_000n, cap = LP_EQ / AMM_ENTRY_IM_DIV;
    ck.note(`AMM entry cap (609): the cross leaves the LP with ~$${U(im)} of initial margin against the $${U(cap)} it may carry when a fill adds inventory (a tenth of its $${U(LP_EQ)}) = ${cap > 0n ? (im * 100n) / cap : 0n} % used; $${U(cap > im ? ((cap - im) * 10_000n) / IM_BPS : 0n)} of notional is left for other takers (the canary). Fills that REDUCE its inventory — closes, the liquidator unloading a leg of this cross — are never capped`); }
  // the probe fill happens while the vault holds only VAULT_PROBE: its margin is charged at the minMm floor at least, and that
  // must fit a tenth of the probe deposit (entry cap, 609)
  if (VAULT_PROBE / AMM_ENTRY_IM_DIV < MIN_MM) throw new Error(`VAULT_PROBE_USD $${U(VAULT_PROBE)} is too small for the probe fill: the AMM's entry cap needs a tenth of it to cover the market's minMm $${U(MIN_MM)} (use at least $${U(MIN_MM * AMM_ENTRY_IM_DIV)})`);
  if (crossSize && crossSize.leverageBps * 100n < CROSS_LEV_BPS * 97n) ck.note(`CROSS LEVERAGE ${fmtX(crossSize.leverageBps)}, not the ${fmtX(CROSS_LEV_BPS)} asked for: limited by ${[...new Set(crossSize.legs.map((l) => l.limit))].join(" / ")} — the LP ($${U(LP_EQ)}) may carry at most ${Number(AMM_UTIL_MAX) / 1e4} x its equity (InitOracleAmm: maxUtilBps <= ${AMM_UTIL_MAX}). A smaller cross collateral (CROSS_USD; AUTO when neither CROSS_USD nor CROSS_TARGETS is set) reaches it`);
  const crossLeg = (s: Sym) => crossSize!.legs.find((l) => l.symbol === s)!;
  const crossUtil = crossSize ? AMM_UTIL_MAX : AMM_PARAMS.maxUtilBps;
  const AMM_PARAMS_EFF = { ...AMM_PARAMS, maxUtilBps: crossUtil };
  const capOf = (s: Sym) => (crossSize ? { maxInvQty: (crossLeg(s).qty * 110n) / 100n, maxFillQty: (crossLeg(s).qty * 110n) / 100n / 7n }
    : { maxInvQty: (PRIZE * POS_SCALE) / mk[s].price, maxFillQty: (PRIZE * POS_SCALE) / mk[s].price / 7n });
  // THE LP IS A PercolatorVault: its state, its portfolio and its fee token account are keypair accounts (the keys are
  // persisted 0600 BEFORE anything is sent, for the resume; once InitVault + SetVaultMatcher have landed none of them can
  // do anything any more: the portfolio's owner is the vault's PDA, the bind is one-shot)
  const ROUND = Number(process.env.V2_ROUND ?? "8");
  const vKp = namedKey(`r${ROUND}-amm-vault-state`), vPflKp = namedKey(`r${ROUND}-amm-vault-portfolio`), vFeeKp = namedKey(`r${ROUND}-amm-vault-feetok`);
  const lp = vPflKp.publicKey, [vAuth] = deriveVaultAuthority(PV, vKp.publicKey);
  need.solRent += pflRent + (await rent(PV_VAULT_SIZE)) + vaultRent + (await rent(PV_RECEIPT_SIZE)); need.usdc += LP_EQ;
  if (EXEC) { mani.prizes.ammLp = lp.toBase58(); save(); }
  else say(`  PLAN PercolatorVault (program ${PV.toBase58()}): state ${PV_VAULT_SIZE} B + its portfolio ${PORTFOLIO_SIZE} B (owner = the vault's PDA ["pvlt", vault]) + fee token account (SPL owner = that PDA, no close authority, no delegate) + InitVault (lockup ${VAULT_LOCKUP} slots, withdraw delay ${VAULT_WITHDRAW_DELAY} slots, no deposit cap, market ids of BTC / ETH) + SetVaultMatcher in ONE tx, AFTER the ctx exists and is read back pinned to that portfolio; first DepositVault $${U(VAULT_PROBE)} + one tiny fill of the cross against it, then DepositVault $${U(LP_EQ - VAULT_PROBE)}: our LP prize = our shares on ONE ${PV_RECEIPT_SIZE} B receipt of the funder; anybody may deposit next to it`);
  if (!mani.ammVault?.ctx) {
    const ctxKp = Keypair.generate(), ctxRent = await rent(ORACLE_AMM_CTX_SIZE);
    need.solRent += ctxRent;
    const ixs = [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: ctxKp.publicKey, lamports: ctxRent, space: ORACLE_AMM_CTX_SIZE, programId: AMM }),
      // account 1 of InitOracleAmm is the LP portfolio the ctx is pinned to
      oracleAmmInit(AMM, { ctx: ctxKp.publicKey, percolator: P, lpPortfolio: lp, ...AMM_PARAMS_EFF, paused: false, cooldownSlots: AMM_COOLDOWN,
        markets: SYMS.map((s) => ({ marketId: mk[s].marketId, feed: mk[s].feed, feedType: FEED_TYPE.PYTH_V2, feedId: Buffer.from(mk[s].feedId, "hex"), corrGroup: 1, market: mk[s].market, adapterCfg: mk[s].adapterCfg,
          maxInvQty: capOf(s).maxInvQty, maxFillQty: capOf(s).maxFillQty, maxFeedAge: AMM_MAX_FEED_AGE, maxConfBps: MAX_CONF_BPS })) })];
    if (!EXEC) say(`  PLAN OracleAmm ctx ${ORACLE_AMM_CTX_SIZE} B (rent ${sol(ctxRent)} SOL): ctx signs (ownerless from birth), slots BTC/ETH read the SAME Pyth accounts as the markets (maxFeedAge ${AMM_MAX_FEED_AGE} s: every fill is rejected 300 while the price account is older; the adapter's own limit stays ${MAX_FEED_AGE} s), AMM profile "${AMM_PROFILE}", caps ${SYMS.map((s) => `${s} maxInv ${capOf(s).maxInvQty} (~$${U((capOf(s).maxInvQty * mk[s].price) / POS_SCALE)}) / maxFill ${capOf(s).maxFillQty}`).join(", ")}; maxUtil ${AMM_PARAMS_EFF.maxUtilBps} bps; pinned to the vault's portfolio ($${U(LP_EQ)})`);
    else {
      await send("amm.ctx", ixs, [ctxKp]);
      const ctx = parseOracleAmmCtx((await acct(conn, ctxKp.publicKey))!);
      const floor = oracleAmmMinHalfSpreadBps({ baseSpreadBps: ctx.baseSpreadBps, reduceSpreadBps: ctx.reduceSpreadBps, maxSkewBps: ctx.maxSkewBps, crossBetaBps: ctx.crossBetaBps } as any);
      mani.ammVault = { kind: "OracleAmm", matcherProgram: AMM.toBase58(), ctx: ctxKp.publicKey.toBase58(), lpPortfolio: lp.toBase58(), ownerKey: null,
        ...Object.fromEntries(Object.entries(AMM_PARAMS_EFF).map(([k, v]) => [k, Number(v)])), halfSpreadBps: Number(ctx.baseSpreadBps), minHalfSpreadBps: Number(floor), feeOnTop: true, cooldownSlots: ctx.cooldownSlots.toString(),
        allowedMarketIds: SYMS.map((s) => mk[s].marketId.toString()),
        markets: SYMS.map((s) => ({ symbol: s, marketId: mk[s].marketId.toString(), market: mk[s].market.toBase58(), feedType: 1, feedAccount: mk[s].feed.toBase58(), feedProgram: ctx.slots.find((x) => x.marketId === mk[s].marketId)!.feedOwner.toBase58(),
          corrGroup: 1, tradeFeeBps: 2, maxInvQty: capOf(s).maxInvQty.toString(), maxFillQty: capOf(s).maxFillQty.toString(), maxFeedAge: AMM_MAX_FEED_AGE.toString(), maxFeedAgeUnit: "seconds", maxConfBps: MAX_CONF_BPS.toString() })),
        oracleAmm: true, profile: AMM_PROFILE, createdAt: new Date().toISOString(), matcherRev: V2_CODE.oracle_amm_matcher.since, pinnedLpPortfolio: ctx.lpPfl?.toBase58() ?? null, feed: "pyth", matcherSha256: V2_CODE.oracle_amm_matcher.sha256 };
      save();
    }
  }
  // the vault: created, initialised and bound in ONE transaction — and only against a ctx that is pinned to its portfolio
  const VAc = { dex: DEX, mint, vault: deriveDexVault(P, DEX)[0] };
  if (EXEC && !mani.ammVault.vault?.boundAt) {
    const ctxK = new PublicKey(mani.ammVault.ctx), ctx = parseOracleAmmCtx((await acct(conn, ctxK))!);
    const probs = setVaultMatcherProblems(ctx, lp, false);
    if (probs.length || !ctx.percolatorProgram.equals(P) || !ctx.dex.equals(DEX)) throw new Error(`REFUSING InitVault + SetVaultMatcher: ctx ${ctxK.toBase58()} is not a live ctx pinned to the vault's portfolio ${lp.toBase58()} (${probs.join("; ") || "program / dex mismatch"}) — the bind is one-shot`);
    if (!(await acct(conn, vKp.publicKey))) {
      await send("vault.init+bind", [
        SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: vKp.publicKey, lamports: await rent(PV_VAULT_SIZE), space: PV_VAULT_SIZE, programId: PV }),
        SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: lp, lamports: pflRent, space: PORTFOLIO_SIZE, programId: P }),
        SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: vFeeKp.publicKey, lamports: vaultRent, space: TOKEN_ACCOUNT_SIZE, programId: TOKEN_PROGRAM_ID }),
        createInitializeAccount3Instruction(vFeeKp.publicKey, mint, vAuth),
        pvInitVault(PV, { vault: vKp.publicKey, payer: O, dex: DEX, vaultPortfolio: lp, vaultFeeTok: vFeeKp.publicKey, percolatorProgram: P, matcherProgram: AMM, lockupSlots: VAULT_LOCKUP, depositCap: 0n, minDeposit: 1_000_000n, allowedMarketIds: SYMS.map((s) => mk[s].marketId), withdrawDelaySlots: VAULT_WITHDRAW_DELAY }),
        pvSetVaultMatcher(PV, { vault: vKp.publicKey, payer: O, vaultPortfolio: lp, percolatorProgram: P, matcherCtx: ctxK })], [vKp, vPflKp, vFeeKp], 600_000);
    }
    const v = parsePvVault((await acct(conn, vKp.publicKey))!), pf = parsePortfolio((await acct(conn, lp))!), feeProbs = vaultFeeTokProblems((await acct(conn, vFeeKp.publicKey))!, { mint, authority: vAuth });
    if (!pf.owner.equals(vAuth) || !pf.matcherCtx.equals(ctxK) || !v.vaultPortfolio.equals(lp) || feeProbs.length) throw new Error(`the vault is not bound as planned (portfolio owner ${pf.owner.toBase58()}, matcherCtx ${pf.matcherCtx.toBase58()}; ${feeProbs.join("; ")})`);
    mani.ammVault.vault = { program: PV.toBase58(), state: vKp.publicKey.toBase58(), authority: vAuth.toBase58(), portfolio: lp.toBase58(), feeTok: vFeeKp.publicKey.toBase58(), lockupSlots: VAULT_LOCKUP.toString(), withdrawDelaySlots: VAULT_WITHDRAW_DELAY.toString(), depositCap: "0", minDeposit: "1000000",
      allowedMarketIds: SYMS.map((s) => mk[s].marketId.toString()), boundAt: new Date().toISOString(), note: "PercolatorVault: no admin, no pause; the state / portfolio / fee-token keypairs have no power after this transaction" };
    mani.ammVault.lpPortfolio = lp.toBase58(); mani.ammVault.pinnedLpPortfolio = ctx.lpPfl!.toBase58(); save();
  }
  /** DepositVault onto OUR receipt: f55ecf6 LIVE MARK — the oracle of every market the vault holds a leg on updated in
   *  the deposit's own slot (adapter Crank on a feed we post fresh first), then every counterparty leg, then every open
   *  vault leg refreshed, all in the same transaction; resent when a keeper's crank took that slot (126) */
  const receiptOnChain = async () => !!mani.ammVault.vault.receipt && !!(await acct(conn, new PublicKey(mani.ammVault.vault.receipt)));
  const vaultDeposit = async (label: string, amount: bigint, others: PublicKey[]) => {
    // a recorded receipt that is not on chain = its transaction never landed (its key is gone): a new one
    const vault = new PublicKey(mani.ammVault.vault.state), fresh = !(await receiptOnChain());
    const rcKp = fresh ? Keypair.generate() : null, rc = fresh ? rcKp!.publicKey : new PublicKey(mani.ammVault.vault.receipt);
    const openOf = async (k: PublicKey) => { const b = await acct(conn, k); return b ? parsePortfolio(b).legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n).map((l) => l.market) : []; };
    const vLegs = await openOf(lp), legSyms = SYMS.filter((s) => vLegs.some((m) => m.equals(mk[s].market)));
    if (fresh) { mani.ammVault.vault.receipt = rc.toBase58(); save(); }
    // a top-up of a receipt that earns incentives goes AFTER a SubmitReceipt of the current epoch (incentives-module.ts);
    // manifests without an `incentives` entry (every round so far) get exactly the one DepositVault instruction
    const incBind = mani.incentives?.program && mani.incentives?.cfg ? { program: new PublicKey(mani.incentives.program), cfg: new PublicKey(mani.incentives.cfg) } : undefined;
    for (let i = 0; ; i++) {
      // the persistent Pyth account of every leg's market fresh (a push: posts when it is old), then ONE transaction
      let last = 0n;
      for (const s of legSyms) { const r = await pythCranker(conn, funder, { adapter: ADP, adapterCfg: mk[s].adapterCfg, percolator: P, market: mk[s].market, feedId: mk[s].feedId, symbol: s, shardId: DEFAULT_PYTH_SHARD_ID, treasuryId: 7, seedTag: "v2d", log: () => undefined }).crank(); if (r.market.lastOracleSlot > last) last = r.market.lastOracleSlot; }
      // past the slot of our own pushes: a preflight on the bank of that slot would see oracleSameSlot (126)
      for (let k = 0; k < 40 && BigInt(await conn.getSlot("confirmed")) <= last; k++) await sleep(250);
      const ixs: TransactionInstruction[] = pvLiveMarkIxs(ADP, P, legSyms.map((s) => ({ market: mk[s].market, adapterCfg: mk[s].adapterCfg, feed: mk[s].feed })));
      for (const o of others) for (const m of await openOf(o)) ixs.push(refreshLeg(P, { dex: DEX, market: m, portfolio: o }));
      for (const m of vLegs) ixs.push(refreshLeg(P, { dex: DEX, market: m, portfolio: lp }));
      if (fresh) ixs.push(SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rc, lamports: await rent(PV_RECEIPT_SIZE), space: PV_RECEIPT_SIZE, programId: PV }));
      // _ub (#95-C, 9b5196f+): an open vault's deposit also carries the bound ctx and each leg's ctx-pinned live feed
      const vMk = legSyms.map((sy) => mk[sy].market), spotAlign = vMk.length ? { ammCtx: new PublicKey(mani.ammVault.ctx), feeds: legSyms.map((sy) => mk[sy].feed) } : undefined;
      ixs.push(...(await pvDepositWithSubmit(incReader(conn), PV, VAc, { vault, receipt: rc, owner: O, vaultPortfolio: lp, percolatorProgram: P, sourceToken: fTok, amount, receiptSigner: fresh, openLegMarkets: vMk, spotAlign }, incBind)));
      try { await send(label, ixs, fresh ? [rcKp!] : [], 900_000); return; }
      catch (e) { const c = customCode(e); if (i >= 5 || (c !== 126 && c !== 106 && c !== 122 && !/BlockhashNotFound|block height exceeded/i.test(String(e)))) throw e;
        say(`    ${label}: ${c === 126 ? "a keeper cranked the same slot (126 oracleSameSlot)" : `refused ${c ?? errName(e)}`}: once more with a fresh crank`); await sleep(1200); }
    }
  };
  let crossPfl: PublicKey | null = null;
  {
    // ONE cross-margined user portfolio: long BTC + short ETH, opened against the OracleAmm (the LP takes the other side)
    crossPfl = await portfolio("userCross", funder, CROSS_EQ, (k) => { mani.prizes.layout = "cross-amm"; mani.prizes.userCross = k; }, mani.prizes.layout === "cross-amm" ? mani.prizes.userCross : undefined);
    // legacy names the monitors / smoke read
    if (EXEC) { Object.assign(mani.prizes, { layout: "cross-amm", userCross: crossPfl.toBase58(), userLong: crossPfl.toBase58(), vaultPortfolio: crossPfl.toBase58() }); save(); }
    // FIRST a small deposit and ONE tiny fill against the vault: the bind quotes (a ctx pinned elsewhere would fail 605
    // for ever) — only then the LP money
    if (EXEC && !mani.ammVault.vault.probe) {
      if (!(await receiptOnChain())) await vaultDeposit("vault.deposit-probe", VAULT_PROBE, []);
      const s = SYMS[0], m = parseMarket((await acct(conn, mk[s].market))!), q = (VAULT_PROBE * POS_SCALE) / 2n / m.markPrice;
      let sig = "";
      for (let i = 0; ; i++) {
        try {
          await pythCranker(conn, funder, { adapter: ADP, adapterCfg: mk[s].adapterCfg, percolator: P, market: mk[s].market, feedId: mk[s].feedId, symbol: s, shardId: DEFAULT_PYTH_SHARD_ID, treasuryId: 7, seedTag: "v2d", log: () => undefined }).crank();
          const m1 = parseMarket((await acct(conn, mk[s].market))!);
          sig = await send(`vault.probe-fill.${i}`, await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: crossPfl, taker: O, lpPortfolio: lp, matcherProgram: AMM, matcherCtx: new PublicKey(mani.ammVault.ctx), leg: { market: mk[s].market, mode: TRADE_MODE.NETTED, takerIsLong: true, maxQty: q, limitPrice: m1.markPrice + (m1.markPrice * 30n) / 10_000n } }), [], 900_000);
          break;
        } catch (e) { if (i >= 5) throw new Error(`the probe fill against the vault failed (${maskSecrets(String((e as Error).message)).slice(0, 200)}): the vault holds only the $${U(VAULT_PROBE)} probe deposit — NOT funding it`); await sleep(1500); }
      }
      const got = legRaw(parsePortfolio((await acct(conn, lp))!), mk[s].marketId, SIDE.SHORT);
      if (got === 0n) throw new Error("the probe fill left no inventory on the vault's portfolio: NOT funding it");
      mani.ammVault.vault.probe = { usd: U(VAULT_PROBE), sig, qty: got.toString(), at: new Date().toISOString() }; save();
      say(`    vault probe: $${U(VAULT_PROBE)} deposited, the cross bought ${got} ${s} units from the vault's ctx (${sig}): the bind quotes`);
    }
    if (EXEC && !mani.ammVault.vault.fundedAt) {
      const rcB = await acct(conn, new PublicKey(mani.ammVault.vault.receipt)), have = rcB ? parsePvReceipt(rcB).shares : 0n;
      // resume: the receipt holds more than the probe's shares = the main deposit has landed already
      if (have <= VAULT_PROBE) await vaultDeposit("vault.deposit", LP_EQ - VAULT_PROBE, [crossPfl]);
      const rc = parsePvReceipt((await acct(conn, new PublicKey(mani.ammVault.vault.receipt)))!), v = parsePvVault((await acct(conn, new PublicKey(mani.ammVault.vault.state)))!);
      Object.assign(mani.ammVault.vault, { deposited: LP_EQ.toString(), shares: rc.shares.toString(), totalShares: v.totalShares.toString(), fundedAt: new Date().toISOString() }); save();
      say(`    vault funded: $${U(LP_EQ)} in all on receipt ${mani.ammVault.vault.receipt} = ${rc.shares} of ${v.totalShares} shares (${DEAD_PV_SHARES} dead)`);
    }
    if (!crossSize) { if (!EXEC) say("  PLAN cross position: none (PRIZE_LEVERAGE=0)"); }
    else {
      const N = crossSize.notional, [la, lb] = crossSize.legs;
      const liq = adverseMoves({ equity: CROSS_EQ, longNotional: la.notional, shortNotional: lb.notional }, MM_BPS), bk = adverseMoves({ equity: CROSS_EQ, longNotional: la.notional, shortNotional: lb.notional }, 0n);
      const lpLiq = adverseMoves({ equity: LP_EQ, longNotional: lb.notional, shortNotional: la.notional }, MM_BPS), lpBk = adverseMoves({ equity: LP_EQ, longNotional: lb.notional, shortNotional: la.notional }, 0n);
      const txt = `cross portfolio $${U(CROSS_EQ)}: ${crossSize.legs.map((l) => `${l.takerIsLong ? "LONG" : "SHORT"} ${l.qty} ${l.symbol} = $${U(l.notional)} [${l.limit}]`).join(" + ")} against the OracleAmm = ${fmtX(crossSize.leverageBps)} (asked ${fmtX(CROSS_LEV_BPS)}; IM ${IM_BPS} / MM ${MM_BPS}); caps ${SYMS.map((s) => `${s} maxInv ${capOf(s).maxInvQty} / maxFill ${capOf(s).maxFillQty}`).join(", ")}, maxUtil ${crossUtil} bps. ` +
        `LIQUIDATABLE after ${fmtMove(la.symbol, "-", liq.longOnlyBps)} alone | ${fmtMove(lb.symbol, "+", liq.shortOnlyBps)} alone | both ${fmtPct(liq.bothBps)} each; BANKRUPT after ${fmtMove(la.symbol, "-", bk.longOnlyBps)} | ${fmtMove(lb.symbol, "+", bk.shortOnlyBps)} | both ${fmtPct(bk.bothBps)}. ` +
        `AMM LP $${U(LP_EQ)} short ${la.symbol} + long ${lb.symbol} at ${fmtX(crossSize.lpLeverageBps)}: liquidatable after ${fmtMove(lb.symbol, "-", lpLiq.longOnlyBps)} | ${fmtMove(la.symbol, "+", lpLiq.shortOnlyBps)} | both ${fmtPct(lpLiq.bothBps)}; bankrupt after ${fmtMove(lb.symbol, "-", lpBk.longOnlyBps)} | ${fmtMove(la.symbol, "+", lpBk.shortOnlyBps)} | both ${fmtPct(lpBk.bothBps)}`;
      for (const n of crossSize.notes) ck.note(n);
      if (!EXEC) say(`  PLAN ${txt}; opened in fills of <= maxFillQty (TradeWithMatcher mode 4, the two markets alternating); taker cost ~${AMM_REST_EDGE}..${AMM_WORST_EDGE} bps of $${U(N)}`);
      else if (!mani.prizes.cross) {
        const CTXK = new PublicKey(mani.ammVault.ctx), fills: Record<string, { sig: string; qty: string }[]> = (mani.prizes.crossFills ??= {});
        const held = async (l: { symbol: string; takerIsLong: boolean }) => legRaw(parsePortfolio((await acct(conn, crossPfl!))!), mk[l.symbol as Sym].marketId, l.takerIsLong ? SIDE.LONG : SIDE.SHORT);
        let stuck = 0;
        for (let round = 0; round < 80 && stuck < 10; round++) {
          let open = 0;
          for (const l of crossSize.legs) {
            const s = l.symbol as Sym, h = await held(l);
            if (h >= l.qty) continue;
            open++;
            const q = l.qty - h < capOf(s).maxFillQty ? l.qty - h : capOf(s).maxFillQty;
            try {
              if (stuck > 0 || round === 0) await pythCranker(conn, funder, { adapter: ADP, adapterCfg: mk[s].adapterCfg, percolator: P, market: mk[s].market, feedId: mk[s].feedId, symbol: s, shardId: DEFAULT_PYTH_SHARD_ID, treasuryId: 7, seedTag: "v2d", log: () => undefined }).crank();
              const m = parseMarket((await acct(conn, mk[s].market))!), limitPrice = l.takerIsLong ? m.markPrice + (m.markPrice * 30n) / 10_000n : m.markPrice - (m.markPrice * 30n) / 10_000n;
              const sig = await send(`${s}.open-cross.${h}`, await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: crossPfl!, taker: O, lpPortfolio: lp, matcherProgram: AMM, matcherCtx: CTXK, leg: { market: mk[s].market, mode: TRADE_MODE.NETTED, takerIsLong: l.takerIsLong, maxQty: q, limitPrice } }), [], 900_000);
              (fills[s] ??= []).push({ sig, qty: ((await held(l)) - h).toString() }); save(); stuck = 0;
            } catch (e) { stuck++; say(`    retry ${s} cross fill (${maskSecrets(String((e as Error).message)).slice(0, 120)})`); await sleep(1500); }
          }
          if (open === 0) break;
        }
        const now = await Promise.all(crossSize.legs.map(held));
        // The plan sits at 95 % of the initial-margin limit and every fill pays the AMM's spread out of the same
        // collateral: when the mark drifted during the fills the LAST ones can be refused for margin (107 / 126), and
        // a rerun would meet the same refusal. A position that is open to at least 80 % on both legs is therefore
        // ACCEPTED as it is (the manifest records the real quantities; nothing is left half-configured). Less than
        // that is a real failure (the AMM is paused, a feed is stale, ...): run again.
        if (!crossSize.legs.every((l, i) => now[i] >= l.qty)) {
            if (!crossSize.legs.every((l, i) => now[i] * 10n >= l.qty * 8n)) throw new Error(`the cross legs are open to ${crossSize.legs.map((l, i) => `${l.symbol} ${now[i]} of ${l.qty}`).join(", ")} only: run again (the open resumes from the chain)`);
            ck.note(`CROSS OPENED SHORT OF THE PLAN: ${crossSize.legs.map((l, i) => `${l.symbol} ${now[i]} of ${l.qty}`).join(", ")} — the last fill(s) were refused (the opening spread used the margin the plan had left); the position is accepted as it is`);
        }
        mani.prizes.cross = JSON.parse(JSON.stringify({ name: "userCross", portfolio: crossPfl.toBase58(), counterparty: "OracleAmm", lpPortfolio: lp.toBase58(), ctx: mani.ammVault.ctx, collateral: CROSS_EQ, notional: N, leverageBps: crossSize.leverageBps, lpLeverageBps: crossSize.lpLeverageBps,
          leverageAskedBps: CROSS_LEV_BPS, legs: Object.fromEntries(crossSize.legs.map((l, i) => [l.symbol, { side: l.takerIsLong ? "long" : "short", qty: now[i], plannedQty: l.qty, notional: (now[i] * mk[l.symbol as Sym].price + 999_999n) / 1_000_000n, mark: mk[l.symbol as Sym].price, limit: l.limit, fills: fills[l.symbol] ?? [] }])),
          liquidatable: liq, bankrupt: bk, lpLiquidatable: lpLiq, lpBankrupt: lpBk, at: new Date().toISOString() }, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
        delete mani.prizes.crossFills; save();
        say(`    ${txt}`);
      }
    }
  }
  if (!EXEC) for (const s of SYMS) {
    need.usdc += PRIZE + BUFFER;
    say(`  PLAN ${s} buffer: ${BUFFER > 0n ? `DepositBuffer $${U(BUFFER)} (op 24, 9 B data, 7 accounts) in the insurance transaction` : "NO buffer (BUFFER_USD=0): the first bankruptcy on this market, of any size, winds it down"}; bufferAuth ${BUF_AUTH_MODE === "module" ? `the module's buffer pool PDA (our buffer = shares on a module receipt; out through the pool's queue, ${BUF_DELAY} slots after RequestWithdraw; deposited through the pool, NOT op 24)` : BUF_AUTH_MODE === "wallet" ? `${O.toBase58()} (the funder: can withdraw it at any time, op 25)` : "ZERO (donate-only: it leaves only as bad-debt payments; swept to the reward pot at resolve)"}. A bankruptcy with bad debt >= the buffer ends the market (WINDDOWN in the liquidation itself)`);
    say(`  PLAN ${s} insurance: ${INS_AUTH_MODE === "module" ? `InsuranceModule Deposit $${U(PRIZE)} into the market's pool (a module receipt of the funder: ${PRIZE - DEAD_INS_SHARES} shares, ${DEAD_INS_SHARES} dead shares locked for good; Withdraw = cash only, after the ${INS_COOLDOWN}-slot cooldown${INS_DELAY > 0n ? ` and ${INS_DELAY} slots after a RequestWithdraw` : ""}; anybody may deposit next to it` : `core DepositInsurance $${U(PRIZE)} (no receipt account; withdrawable only by insuranceAuth [${INS_AUTH_MODE}], at any time, up to I_m`}; earns NO trade fees; FRONTABLE up to maxFrontBps ${MAX_FRONT_BPS} — lost when a fronted winner's loser goes bankrupt before repaying and the market resolves)`);
  }
  if (EXEC) { Object.assign(mani.prizes, { insurance: mani.markets.BTC.market, ethInsurance: mani.markets.ETH.market }); mani.topup = { perTarget: U(PRIZE), targets: 10, totalUsd: U(PRIZE * 8n + 2n * BUFFER) }; save(); }

  // ------------------------------------------------------------------ 6 liquidator takeover portfolios (one per side)
  say(`\n[6 liquidator: ${LIQ_LAYOUT === "shared" ? "ONE shared takeover portfolio, used in slices" : "one takeover portfolio per side"} (mode 1 is the ONLY liquidation of a solvent leg)]`);
  const liqKeyPath = process.env.LIQUIDATOR_KEYPAIR ?? (DEVNET ? `${KEY_DIR}/liquidator.json` : `${HOME}/.config/solana/lean-mainnet-liquidator.json`);
  const liqKey = fs.existsSync(liqKeyPath) ? loadKp(liqKeyPath) : DEVNET ? namedKey("liquidator") : null;
  if (!liqKey) ck.ok(false, `liquidator key ${liqKeyPath} is missing`);
  else {
    mani.liquidator ??= { owner: liqKey.publicKey.toBase58(), portfolios: {} };
    for (const side of LIQ_SIDES)
      await portfolio(`liquidator.${side}`, liqKey, LIQ, (k) => { mani.liquidator.portfolios[side] = k; }, mani.liquidator.portfolios[side]);
    if (!EXEC) {
      say(`  liquidator key ${liqKey.publicKey.toBase58()}: LIQUIDATOR_KEYPAIR=${liqKeyPath}; start scripts/_lean-liquidator.ts with LEAN_MANIFEST=<the v2 manifest> (it reads liquidator.portfolios.{shared,long,short}); layout ${LIQ_LAYOUT} = ${LIQ_SIDES.length} takeover portfolio(s) x $${U(LIQ)}`);
      const lb = await conn.getBalance(liqKey.publicKey);
      const maxNotional = (LIQ * 10_000n) / BASE_PARAMS.imBps;
      ck.note(`liquidator key holds ${sol(lb)} SOL${lb < 300_000_000 ? " — FUND IT (~0.3 SOL: fees, its USDC ATA, the alarm floor) before the v2 markets open: on v2 this keeper is the only defence against a solvent under-margined leg running into a bankruptcy / ADL / an unpaid insurance front" : ""}`);
      ck.note(`sizing: $${U(LIQ)} per takeover portfolio covers the initial margin of ~$${U(maxNotional)} of taken-over notional per side (IM ${BASE_PARAMS.imBps} bps); a larger leg is taken in slices (see above); taken-over inventory is unloaded to the OracleAmm by the keeper (UNLOAD=on) as far as the band and the AMM's inventory cap allow, the rest is kept and reported as ALARM`);
    }
    if (DEVNET && (await conn.getBalance(liqKey.publicKey)) < 50_000_000) await send("liquidator.fund-sol", [SystemProgram.transfer({ fromPubkey: O, toPubkey: liqKey.publicKey, lamports: 200_000_000 })]);
  }

  // ------------------------------------------------------------------ 7 verify / totals
  if (!EXEC) {
    const bal = await conn.getBalance(O), usdcBal = await conn.getTokenAccountBalance(fTok).then((b) => BigInt(b.value.amount)).catch(() => 0n);
    const fees = 0.02e9;   // a few dozen signatures + ~700 program-deploy write transactions (5000 lamports each)
    say("\n[DRY totals — mainnet]");
    say(`  SOL: program rent ${sol(need.solRentPrograms)} (kept while deployed) + transient deploy buffers up to ${sol(need.solRentPrograms)} (refunded) + account rent ${sol(need.solRent)} + fees ~${sol(fees)}`);
    say(`       => needs ~${sol(2 * need.solRentPrograms + need.solRent + fees)} SOL available, ~${sol(need.solRentPrograms + need.solRent + fees)} SOL spent/locked; funder holds ${sol(bal)} SOL`);
    say(`  USDC (insuranceAuth mode ${INS_AUTH_MODE}): 8 targets x $${U(PRIZE)} (cross portfolio $${U(CROSS_EQ)} + AMM LP $${U(LP_EQ)} = 6, insurance 2) = $${U(8n * PRIZE)} + ${LIQ_SIDES.length} liquidator takeover portfolio(s) x $${U(LIQ)} = $${U(BigInt(LIQ_SIDES.length) * LIQ)} + 2 market buffers x $${U(BUFFER)} = $${U(2n * BUFFER)} => $${U(need.usdc)}; funder holds $${U(usdcBal)}${usdcBal < need.usdc ? ` (SHORT by $${U(need.usdc - usdcBal)}: the round-4 prizes are still on the old DEX — fund from the wallet first or move prize by prize)` : ""}`);
    say(`  INSURANCE: mode ${INS_AUTH_MODE}. ${INS_AUTH_MODE === "wallet" ? `Market.insuranceAuth = the funder ${O.toBase58()}: that key can withdraw both insurance prizes at any time (core op 9, no gate); nobody else can.` : INS_AUTH_MODE === "none" ? "insuranceAuth zero: the insurance prizes can never be withdrawn by anybody (donations)." : `Market.insuranceAuth = the InsuranceModule pool PDA of each market (created in the market's own transaction, cooldown ${INS_COOLDOWN} slots, withdraw delay ${INS_DELAY} slots, immutable). The prizes are LP shares on receipts owned by the funder ${O.toBase58()}: the funder can withdraw them (cash only) after the cooldown${INS_DELAY > 0n ? ` and ${INS_DELAY} slots after a RequestWithdraw (queued, not burned, until then)` : ""}; no key can withdraw OTHER LPs' shares. insuranceAuth is frozen at CreateMarket.`}`);
    say(`  BUFFER: $${U(BUFFER)} per market, bufferAuth ${BUF_AUTH_MODE}. ${BUFFER === 0n ? "No buffer: ONE bankruptcy of any size ends that market." : `A bankruptcy whose bad debt is below $${U(BUFFER)} is paid by the buffer and the market lives on; bad debt >= the buffer (also exactly equal) ends the market.`} The buffer is paid out to the winners of the bankrupt position — whoever can make a position go bankrupt against an own counter-position collects up to the buffer.`);
    say(`  keepers after the deploy (all take LEAN_MANIFEST=<the manifest written here>): Pyth keepers (scripts/lean-r5-keepers-start.sh), liquidator (scripts/lean-r5-liquidator-start.sh), oi monitor (scripts/_lean-oi-monitor.ts)`);
    say(`\nV2-DEPLOY DRY: ${ck.pass} ok, ${ck.fails.length} failed — nothing was sent, no file was written`);
    process.exit(ck.fails.length ? 1 : 0);
  }
  say("\n[7 verify]");
  for (const s of SYMS) {
    const e = mani.markets[s], m = parseMarket((await acct(conn, new PublicKey(e.market)))!), a = parseAdapterConfig((await acct(conn, new PublicKey(e.adapterCfg)))!), rc = parseRewardCfg((await acct(conn, new PublicKey(e.rewardCfg)))!);
    ck.ok(m.oracleAuth.toBase58() === e.oracleAuth && m.oracleAuth.equals(deriveOracleAuth(ADP, new PublicKey(e.adapterCfg))[0]) && m.minMm === MIN_MM && m.rewardRecipient.toBase58() === e.rewAuth
      && m.fundingCfg === FUNDING_CFG && m.maxFrontBps === MAX_FRONT_BPS && m.insFronted === 0n && (m.insuranceAuth?.toBase58() ?? null) === (insAuthFor(new PublicKey(e.market))?.toBase58() ?? null) && SAME_KEYS.every((k) => m[k] === BASE_PARAMS[k]),
      `${s} market ${e.market} id ${m.marketId}: ${MARKET_SIZE} B, oracleAuth = Pyth adapter PDA, minMm ${m.minMm}, maxFrontBps ${m.maxFrontBps} (insFronted ${m.insFronted}), insuranceAuth ${m.insuranceAuth?.toBase58() ?? "zero"} [${INS_AUTH_MODE}], rewardRecipient = its reward-module auth PDA (100% of the fee), funding ${m.fundingCfg !== 0n ? `cap ${m.maxFund8hBps}bps/8h` : "off"}, mark $${U(m.markPrice)}`);
    ck.ok(a.market.toBase58() === e.market && a.percolator.equals(P) && a.feedType === FEED_TYPE.PYTH_V2 && a.feedId.toString("hex") === PYTH_FEED_IDS[s], `${s} adapter cfg ${e.adapterCfg}: 312 B, Pyth feed id pinned, bound to the market`);
    ck.ok(rc.market.toBase58() === e.market && rc.dex.equals(DEX) && rc.percolator.equals(P), `${s} reward cfg ${e.rewardCfg}: bound to the v2 market / dex / program`);
    ck.ok(m.insurance + m.insFronted >= PRIZE && m.cumBadDebtPaid === 0n, `${s} insurance $${U(m.insurance)} + fronted $${U(m.insFronted)} (no bad debt paid; no core shares; withdrawable by insuranceAuth only)`);
    ck.ok(m.buffer !== undefined && m.buffer >= BUFFER && (m.bufferAuth?.toBase58() ?? null) === (BUF_AUTH_MODE === "wallet" ? O.toBase58() : BUF_AUTH_MODE === "module" ? bufPoolOf(mk[s].market).toBase58() : null) && m.cumBadDebtPaid === 0n && m.cumRepaid <= m.cumFronted,
      `${s} buffer $${U(m.buffer ?? 0n)} (bufferAuth ${m.bufferAuth?.toBase58() ?? "zero"} [${BUF_AUTH_MODE}]; no bad debt paid; fronted $${U(m.cumFronted)} / repaid $${U(m.cumRepaid)}: fronting a backed gain once positions exist is the feature)`);
    if (INS_AUTH_MODE === "module") {
      const pool = poolOf(new PublicKey(e.market)), pa = await conn.getAccountInfo(pool, "confirmed"), pl = parseInsPool(Buffer.from(pa!.data)), rc = parseModuleInsReceipt((await acct(conn, new PublicKey(e.insReceipt)))!);
      ck.ok(pa!.owner.equals(INSM) && pa!.data.length === INS_POOL_SIZE && m.insuranceAuth?.equals(pool) === true && pl.market.toBase58() === e.market && pl.dex.equals(DEX) && pl.percolatorProgram.equals(P) && pl.quoteMint.equals(mint) && pl.cooldownSlots === INS_COOLDOWN && pl.withdrawDelaySlots === INS_DELAY
        && rc.pool.equals(pool) && rc.pendingWithdrawShares === 0n && rc.owner.equals(O) && rc.shares + DEAD_INS_SHARES <= pl.totalShares,
        `${s} InsuranceModule pool ${pool.toBase58()}: ${INS_POOL_SIZE} B owned by the module (${pa!.lamports} lamports), == Market.insuranceAuth, bound to the market / dex / program / mint, cooldown ${pl.cooldownSlots} slots, withdraw delay ${pl.withdrawDelaySlots} slots; totalShares ${pl.totalShares}, our ${MODULE_INS_RECEIPT_SIZE} B receipt ${e.insReceipt} holds ${rc.shares}, nothing queued (dead shares ${DEAD_INS_SHARES})`);
    }
  }
  const ctx = parseOracleAmmCtx((await acct(conn, new PublicKey(mani.ammVault.ctx)))!);
  ck.ok(ctx.percolatorProgram.equals(P) && ctx.dex.equals(DEX) && ctx.slots.length === 2 && ctx.slots.every((x) => x.feedType === 1 && x.tradeFeeBps === 2n)
    && (await acct(conn, lp).then((b) => parsePortfolio(b!).matcherCtx.toBase58())) === mani.ammVault.ctx, `OracleAmm ctx ${mani.ammVault.ctx}: ${ORACLE_AMM_CTX_SIZE} B, ownerless, Pyth-fed, pinned to the program and the Dex, the vault's portfolio bound`);
  ck.ok(ctx.lpPfl?.equals(lp) === true, `OracleAmm ctx: LP portfolio pinned at @80 = ${ctx.lpPfl?.toBase58() ?? "ZERO"} == our LP ${lp.toBase58()} (the matcher quotes for this portfolio only)`);
  for (const s of SYMS) {
    const e = mani.markets[s], m = parseMarket((await acct(conn, new PublicKey(e.market)))!), a = parseAdapterConfig((await acct(conn, new PublicKey(e.adapterCfg)))!);
    ck.ok(m.fundingCfg === FUNDING_CFG && a.fundingBpsPerStep === FUND_STEP, `${s} funding: Market.fundingCfg ${m.fundingCfg} (cap ${m.maxFund8hBps} bps / 8 h), adapter fundingBpsPerStep ${a.fundingBpsPerStep} — ${FUNDING_TEXT.split(":")[0]}`);
  }
  {
    // the cross and the LP are each other's counterparty: checked as a whole (both equities + the markets' pots), like a pair
    const c = parsePortfolio((await acct(conn, crossPfl))!), l = parsePortfolio((await acct(conn, lp))!);
    let pots = 0n; for (const s of SYMS) pots += parseMarket((await acct(conn, new PublicKey(mani.markets[s].market)))!).realizedPool;
    const sum = c.capital + c.totalLockedMm + l.capital + l.totalLockedMm + [...c.legs, ...l.legs].reduce((a, x) => a + x.posPnl, 0n);
    { const vi = mani.ammVault.vault, v = parsePvVault((await acct(conn, new PublicKey(vi.state)))!), rc = parsePvReceipt((await acct(conn, new PublicKey(vi.receipt)))!);
      ck.ok(l.owner.equals(vAuth) && v.vaultPortfolio.equals(lp) && v.percolatorProgram.equals(P) && v.dex.equals(DEX) && v.lockupSlots === VAULT_LOCKUP && v.withdrawDelaySlots === VAULT_WITHDRAW_DELAY && v.depositCap === 0n && rc.owner.equals(O) && rc.vault.equals(new PublicKey(vi.state)) && rc.shares + DEAD_PV_SHARES <= v.totalShares,
        `PercolatorVault ${vi.state}: adminless, its PDA ${vAuth.toBase58()} owns the LP portfolio ${lp.toBase58()}, lockup ${v.lockupSlots} slots, withdraw delay ${v.withdrawDelaySlots} slots, no deposit cap; totalShares ${v.totalShares}, our receipt ${vi.receipt} holds ${rc.shares} (dead shares ${DEAD_PV_SHARES})`); }
    ck.ok(c.owner.equals(O) && sum + pots >= 6n * PRIZE - (6n * PRIZE) / 100n, `prize cross ${crossPfl.toBase58()} $${U(c.capital + c.totalLockedMm)} [${c.legs.filter((x) => x.rawBasis > 0n).map((x) => `${x.sideName} ${x.rawBasis} m${x.marketId}`).join(", ") || "flat"}] + AMM LP ${lp.toBase58()} $${U(l.capital + l.totalLockedMm)} [${l.legs.filter((x) => x.rawBasis > 0n).map((x) => `${x.sideName} ${x.rawBasis} m${x.marketId}`).join(", ") || "flat"}] (+ the markets' pots $${U(pots)}) >= 6 x $${U(PRIZE)} less 1%`);
    if (crossSize) ck.ok(crossSize.legs.every((x) => c.legs.some((y) => y.marketId === mk[x.symbol as Sym].marketId && y.side === (x.takerIsLong ? SIDE.LONG : SIDE.SHORT) && y.rawBasis * 10n >= x.qty * 8n && l.legs.some((z) => z.marketId === y.marketId && z.side === (x.takerIsLong ? SIDE.SHORT : SIDE.LONG) && z.rawBasis >= y.rawBasis))),
      `cross layout: the cross portfolio holds ${crossSize.legs.map((x) => `${x.takerIsLong ? "long" : "short"} ${x.qty} ${x.symbol}`).join(" + ")} in ONE portfolio and the AMM LP the opposite inventory on both markets (${fmtX(crossSize.leverageBps)})`);
  }
  const c = await conservation(conn, P, DEX);
  ck.ok(c.ok, `V == SPL == C + I + R + F + B ${c.line}`);
  mani.verifiedAt = new Date().toISOString(); mani.conservation = c.line; save();
  say(`\nV2-DEPLOY ${MODE.toUpperCase()}: ${ck.pass} ok, ${ck.fails.length} failed -> ${MANI_PATH}`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.message ?? e)).slice(0, 700)); process.exit(1); });
