/** Permissionless LIQUIDATOR + REFRESHER keeper (long-running). For every market of a manifest it
 *    (a) liquidates legs whose equity is below maintenance margin — bankrupt legs first, then largest deficit first:
 *        a BANKRUPT leg in mode 0 (the fee goes to the liquidator's USDC ATA, the market's buffer pays the bad debt), a
 *        SOLVENT leg in mode 1 (takeover into the takeover portfolio, adl untouched — the only liquidation it has);
 *    (b) refreshes LOSING legs (RefreshLeg is permissionless) whose unsettled loss is >= REFRESH_MIN_LOSS_USD, or whose
 *        market has insFronted > 0 / realizedPool < totalPosPnl (so fronted insurance is repaid while the loser can pay),
 *        oldest refresh first;
 *    (c) never refreshes a winner on its own (a winner refresh is what FRONTS insurance); winners are only refreshed as
 *        the sibling legs of a liquidation victim, which the program requires — EXCEPT the winning legs of OUR OWN
 *        portfolios (OWN_PORTFOLIOS; default: every prize / LP portfolio of the manifest), so that their gains reach the
 *        portfolio's shared capital: (i) whenever the RefreshLeg pays the gain from the market's realizedPool alone
 *        (nothing fronted), and (ii) whatever it fronts, when another leg of the
 *        same portfolio is within REFRESH_OWN_NEAR_MM_BPS of its maintenance margin (the gain is what keeps our cross
 *        position from being liquidated; as urgent as a firewall refresh); in both cases only a gain of at least
 *        REFRESH_OWN_MIN_GAIN_USD. Third-party winners: never.
 *  The arithmetic, the policy and the selection are in src/lean/liquidator.ts (exact port of the program; unit-tested).
 *  This file is config, discovery, simulate-then-send, budget, lock, health.
 *
 *  Usage:  npx tsx scripts/_lean-liquidator.ts [--dry | --live] [--once]        (default --dry: NOTHING is sent)
 *          npx tsx scripts/_lean-liquidator.ts --health    exit 0 ok / 1 degraded (low SOL, low takeover capital, blocked or
 *                                                          unserved at-risk legs)
 *                                                          / 2 ticks failing (RPC) / 3 not reporting
 *  --once  one tick, then exit (exit code 0; 4 if a transaction it wanted to send failed).
 *
 *  ONE PROCESS FOR ALL MARKETS of the manifest (LEAN_SYMBOLS=BTC,ETH restricts it). Manifest = LEAN_MANIFEST (default
 *  the live round's manifest in the repo). The cluster the manifest claims (network/cluster stamp, mainnet when absent) is
 *  asserted by GENESIS HASH before anything is signed.
 *
 *  Keys: LIQUIDATOR_KEYPAIR (default ~/.config/solana/lean-mainnet-liquidator.json) pays the fees and receives the
 *  liquidation fee in its USDC ATA (created idempotently on first --live start). Missing key + --live = instructions on
 *  how to create it, exit 2. --dry works without the key (plans are printed, not simulated).
 *
 *  Env (all optional):
 *    LEAN_RPC_URL                 default: Helius for the manifest's cluster (key from ~/.helius, never printed)
 *    LIQ_PORTFOLIO                a Portfolio OWNED BY the liquidator key with free capital: solvent legs are TAKEN OVER
 *                                 (mode 1; needs capital >= the position's initial margin, else falls back to mode 0)
 *    LIQ_PORTFOLIO_LONG / LIQ_PORTFOLIO_SHORT   per-side takeover portfolios (also read from the manifest's
 *                                 `liquidator.portfolios.{long,short}` when no LIQ_PORTFOLIO* env is set). Mode 1 needs
 *                                 the liquidator's leg on the market to be flat or on the VICTIM'S side, so one
 *                                 portfolio cannot serve both sides: keep one that only takes longs and one that only
 *                                 takes shorts, and net them afterwards.
 *    TAKEOVER_SLICE=on|off        (default on) PARTIAL takeovers. When the whole leg's initial margin does not fit a
 *                                 takeover portfolio, the keeper takes the LARGEST slice that fits (Liquidate mode 1 with
 *                                 reqQty) — provided that slice brings the victim's remainder back to maintenance margin,
 *                                 which the program requires of every partial close (#107, Program.lean:1916-1923). The
 *                                 victim is healthy after each slice; the next slice follows when the mark has moved
 *                                 further against it. A leg whose deficit has outgrown what the free capital can cure
 *                                 (about capital x (MM - liqFee) / IM) is out of reach until it is bankrupt: ALARM.
 *    TAKEOVER_SAFETY_BPS=100      share of a takeover portfolio's equity left unused when sizing (the mark moves between
 *                                 the read and the landing slot)
 *    TAKEOVER_WHEN_STUCK=stop|continue   (default stop) a takeover portfolio that holds a slice it could not unload on
 *                                 a market takes no further slice on that market until the unload works again
 *    One portfolio (LIQ_PORTFOLIO, or the manifest's `liquidator.portfolios.shared`) can serve BOTH sides as long as it
 *    is unloaded between takeovers: its leg on a market must be flat or on the victim's side.
 *    UNLOAD=on|off                (default on when the manifest names an OracleAmm: `markets.{SYM}.amm` or `ammVault`
 *                                 with ctx / lpPortfolio / matcherProgram) every tick, each position a takeover portfolio
 *                                 holds is handed to the AMM: mode-1 closes (no band, sent with a limit)
 *                                 against inventory the AMM holds on the other side, the rest as mode-4 fills (inside the
 *                                 matcher band: rejected 604 while the mark lags the feed) of at most the ctx's maxFillQty
 *                                 until the AMM's maxInvQty is reached. A fill that fails in simulation is not sent: the
 *                                 slice is KEPT (ALARM with the reason and the kept leg's own margin), retried next tick.
 *    UNLOAD_SLIPPAGE_BPS=100      limit price of every unload fill: mark +- this
 *    UNLOAD_UTIL_MARGIN_BPS=30    a fill that grows the AMM's inventory is sized to its utilisation limit (maxUtilBps of
 *                                 the LP's equity per market, error 603) less this share; a fill the simulation still
 *                                 rejects with 602 / 603 is halved (up to 4 times) instead of being given up
 *    UNLOAD_MAX_FILLS=8           fills per portfolio leg per tick (one transaction each)   UNLOAD_CU_LIMIT=800000
 *  THE KEEPER'S OWN CAPITAL (only with a takeover portfolio; without one nothing below applies except
 *  the SOL floor at MIN_SOL). Liquidate pays the liquidation fee (mode 0 and mode 1) to the liquidator's USDC
 *  ATA, while every unload costs the takeover portfolio its slippage: on every tick that sent no liquidation and no
 *  unload, the keeper puts the fees back and checks what it has left (src/lean/liquidator.ts planCapital):
 *    RECYCLE=on|off               (default on) DepositCollateral of the fee ATA's balance into the takeover portfolio
 *                                 (the one with the least free capital when there are per-side ones; only a portfolio
 *                                 of this dex owned by the liquidator key). Also while a slice is held: the deposit
 *                                 needs no leg refresh and adds to the held leg's margin.
 *    RECYCLE_KEEP_USD=0           what stays in the fee ATA      RECYCLE_MIN_USD=0.05  smallest deposit worth a transaction
 *    TAKEOVER_MIN_USD=30          ALARM (health degraded) while a takeover portfolio's FREE capital — equity (capital +
 *                                 locked margin) less the initial margin of what it holds, i.e. what the next slice is
 *                                 sized from — is below this. A slice that is unloaded in its own tick never shows; a
 *                                 slice that is STUCK does (next to its HOLDING alarm). 0 = off
 *    LIQ_SOL_MIN=0.05             ALARM (health degraded) while the liquidator key holds less SOL (MIN_SOL, when set,
 *                                 is the default; without a takeover portfolio the default stays MIN_SOL's 0.02)
 *    TOPUP_FROM_FUNDER=off|on     (default OFF) on: when free capital (after the recycle) is below TAKEOVER_MIN_USD,
 *                                 DepositCollateral from the FUNDER's USDC ATA (FUNDER_KEYPAIR, default
 *                                 ~/.config/solana/id.json — read only when this is on; it co-signs, the liquidator
 *                                 key pays the fee) until the portfolio's EQUITY (not its free capital: a stuck
 *                                 slice must not pull money past the target) is TOPUP_TARGET_USD=80, leaving FUNDER_KEEP_USD=0 there, at
 *                                 most TOPUP_MAX_USD_PER_DAY=50 per 24 h (kept in BUDGET_DIR/topup-<id>.json across
 *                                 restarts). The cap is the point: unload slippage is a loss somebody can provoke
 *                                 again and again, and an uncapped top-up would pass it on to the funder. A top-up
 *                                 that cannot be made is its own ALARM. Leave it off unless the funder's balance is
 *                                 money you would put into the takeover portfolio anyway.
 *  ABI: the manifest's `abi` tag and the on-chain Dex size are checked at start. Mode 0 only exists for BANKRUPT legs: a
 *  solvent under-margined leg can ONLY be taken over (no dust skip). Without a usable takeover portfolio such a leg
 *  is reported as ALARM and the health goes degraded.
 *    NEAR_BANKRUPT_STEPS=2        near-bankrupt = equity within this many max oracle moves of zero
 *    REFRESH_MIN_LOSS_USD=0.25    refresh a loser whose unsettled loss is at least this
 *    FIREWALL_REFRESH_BPS=2500    v2 (d6d9c11 "Change 4", the keeper hypothesis): refresh a loser, whatever its size, once
 *                                 its unsettled loss has consumed this share of the leg's OWN cushion posPnl + lockedMm
 *                                 (most consumed first, ahead of every other refresh, and NOT held back by the
 *                                 liquidation reserve of the refresh budget). Past 100% the owner can strip the shared
 *                                 free capital through another market and default: this market's buffer then pays.
 *                                 0 = off
 *    REPAY_MIN_LOSS_USD=0.01      ... or at least this when its market needs a repay (insFronted > 0 / R < P)
 *    POLL_MS=5000  MIN_INTERVAL_MS=2000 (between two sending ticks)  DISCOVER_MS=60000  DISCOVERY=legs|dex
 *    MAX_LIQ_PER_TICK=4  MAX_REFRESH_PER_TICK=12  REFRESH_BATCH=4 (RefreshLeg per transaction)
 *    BUDGET_SOL_PER_DAY=0.1       hard budget for REFRESHES (token bucket, src/lean/spend-budget.ts) in its OWN directory
 *                                 BUDGET_DIR (default ~/.cache/lean-liquidator-budget/<program>): never shared with the
 *                                 quote keepers. LIQ_RESERVE_FRAC=0.5 of the bucket is reserved for liquidations;
 *                                 liquidations that are bankrupt or fee-positive may overdraw up to LIQ_HARD_CAP_MULT=3
 *                                 x the budget per 24 h (an attacker cannot make us idle by burning the refresh budget).
 *    WINDDOWN_CLOSE=off|on        v2 only (single-leg wind-down, since d5d3ee7). A manifest market in WINDDOWN is always reported
 *                                 (ALARM + what is left to do). With `on` the keeper also FINISHES it once the exit window
 *                                 is over, all permissionless: op 13 ClearDeadLeg on every open leg (bankrupt legs first,
 *                                 then losers, then winners; at a603814 the order changes no payout: every winner
 *                                 is escrowed until the market is flat), RefreshLeg on flat legs with pending PnL,
 *                                 then ResolveMarket.
 *    DEAD LEGS (6addc73)          a leg whose side has NO open interest on an ACTIVE market (what a covered mode-0
 *                                 liquidation of the whole other side leaves behind): Liquidate fails 115 in both modes,
 *                                 a trade cannot reduce it (close cap 0), nobody can OPEN on that side while it is there
 *                                 (115), its K is frozen. The keeper sends op 13 ClearDeadLeg for
 *                                 EVERY such leg of anybody, as soon as it is seen (ALARM DEAD LEG; src/lean/liquidator.ts
 *                                 planDeadLegs) — except a clear that would make insurance FRONT a gain (held, ALARM).
 *                                 Simulated first, one attempt per leg per tick with the usual backoff, at most
 *                                 MAX_WINDDOWN_PER_TICK per tick, budgeted like a liquidation without a fee (inside the
 *                                 bucket; a BANKRUPT one may overdraw up to LIQ_HARD_CAP_MULT x the budget).
 *    BUFFER_MIN_USD=0             v2 @ a603814: ALARM while a manifest market is ACTIVE and its bad-debt buffer is <= this
 *                                 (default: an EMPTY buffer — the next bankruptcy then winds the market down in the
 *                                 liquidation itself). A mode-0 liquidation whose bad debt would empty the buffer is
 *                                 still sent (anyone can send it; waiting only grows the bad debt) and logged as such.
 *                                 MAX_WINDDOWN_PER_TICK=8 instructions (one per transaction).
 *    MIN_SOL=0.02 (low-balance ALARM; see LIQ_SOL_MIN)  PRIORITY_MICROLAMPORTS=0  CU_LIMIT=400000  SOL_USD=71 (display / profitability)
 *    EXCLUDE_PORTFOLIOS=a,b       never touched
 *    OWN_PORTFOLIOS=a,b | off     our own portfolios whose WINNING legs are refreshed (default: the manifest's prize
 *                                 and LP portfolios); REFRESH_OWN_NEAR_MM_BPS=3000 (a sibling leg's equity within 30 %
 *                                 above its maintenance margin: refresh the winner even if insurance fronts the gain),
 *                                 REFRESH_OWN_MIN_GAIN_USD=0.25 (smallest backed gain worth a refresh)
 *    STATS_MS=60000  LOCK_FILE  HEALTH_FILE */
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  maskSecrets, errText, assertCluster, manifestCluster, parseDex, deriveDexVault, refreshLeg, refreshLegProbe, liquidate, depositCollateral, planCapital, topupRoom, appendLegMarkets, clearDeadLeg, resolveMarket,
  planWindDown, planDeadLegs, simWindDownCloseLeg, simWindDownCloseBundle, cloneMkt, clonePfl, planResolvedClaims, resolveRatio, claimResolved, parseMarket,
  leanErrorName, SpendLedger, LAMPORTS_PER_SIGNATURE, MAX_LEGS, SIDE, STATUS, MAGIC, PORTFOLIO_SIZE, assertManifestAbi,
  marketState, portfolioState, evaluatePortfolio, planTick, decideLiquidation, portfolioLegFilters, portfolioDexFilters, DEFAULT_LIQUIDATOR_POLICY,
  planTakeoverSlice, planUnload, legClosableQty, unloadOwnQty, unloadFillsPerTick, replanAfterLiquidation, simSettleLeg, readOracleFeed, oracleAmmTradeFresh, parseOracleAmmCtx,
  priceDemand, readPrice, writeDemand, demandDir,
  type MktState, type PflState, type LegEval, type LiquidatorPolicy, type PlannedLiquidation, type PlannedRefresh, type VaultAccounts, type ClusterName, type TakeoverSlicePlan, type CapitalRow,
} from "../src/lean/index.js";
import { sendTx, customCode, detectLeanCode, liveManifestPath } from "./_lean-lib.js";
import { MARKET_SIZE } from "../src/lean/index.js";

const HOME = process.env.HOME ?? os.homedir();
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const flag = (f: string) => argv.includes(f);
const ts = () => new Date().toISOString();
const log = (l: string) => console.log(`${ts()} ${maskSecrets(l)}`);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
function envNum(name: string, def: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return def;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < min || v > max) throw new Error(`${name} must be a number in [${min}, ${max}], got "${raw}"`);
  return v;
}
const usdToAtoms = (usd: number) => BigInt(Math.round(usd * 1e6));
const U = (x: bigint) => `${x < 0n ? "-" : ""}${(x < 0n ? -x : x) / 1_000_000n}.${((x < 0n ? -x : x) % 1_000_000n).toString().padStart(6, "0")}`;
const short = (k: string) => `${k.slice(0, 6)}…`;
const sideName = (s: number) => (s === SIDE.LONG ? "long" : s === SIDE.SHORT ? "short" : "flat");

// ---------------------------------------------------------------- single-instance lock (O_EXCL + stale-pid detection)
function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
  try { return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("lean-liquidator"); } catch { return true; }
}
function acquireLock(file: string): () => void {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
      fs.writeSync(fd, `${process.pid}\n`);
      fs.closeSync(fd);
      return () => { try { if (fs.readFileSync(file, "utf8").trim() === String(process.pid)) fs.unlinkSync(file); } catch { /* already gone */ } };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let holder = NaN;
      try { holder = Number(fs.readFileSync(file, "utf8").trim()); } catch { continue; }
      if (pidAlive(holder)) throw new Error(`another liquidator is running (pid ${holder}, lock ${file})`);
      log(`removing stale lock ${file} (pid ${holder} is gone)`);
      try { fs.unlinkSync(file); } catch { /* raced with another starter: the O_EXCL retry decides */ }
    }
  }
  throw new Error(`could not acquire lock ${file}`);
}

async function main() {
  const maniPath = path.resolve(process.env.LEAN_MANIFEST ?? liveManifestPath(REPO));
  const mani = JSON.parse(fs.readFileSync(maniPath, "utf8"));
  const cluster: ClusterName = manifestCluster(mani) ?? "mainnet";
  if (!mani.percolator || !mani.dex) throw new Error(`manifest ${maniPath} needs "percolator" and "dex"`);
  const P = new PublicKey(mani.percolator), dex = new PublicKey(mani.dex);
  const want = (process.env.LEAN_SYMBOLS ?? "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  const mkts: { symbol: string; key: PublicKey }[] = [];
  for (const [sym, v] of Object.entries<any>(mani.markets ?? {})) if (v?.market) mkts.push({ symbol: sym.toUpperCase(), key: new PublicKey(v.market) });
  if (mani.market && !mkts.some((m) => m.key.toBase58() === mani.market)) mkts.push({ symbol: mkts.length ? "MAIN" : "BTC", key: new PublicKey(mani.market) });
  const targets = want.length ? mkts.filter((m) => want.includes(m.symbol)) : mkts;
  if (!targets.length) throw new Error(`manifest ${maniPath} has no market${want.length ? ` for LEAN_SYMBOLS=${want.join(",")}` : ""}`);
  const targetSet = new Set(targets.map((m) => m.key.toBase58()));
  const demandPath = process.env.DEMAND_DIR ?? demandDir(HOME, P.toBase58());   // where the keepers read whether to push
  const symOf = new Map(mkts.map((m) => [m.key.toBase58(), m.symbol]));
  const sym = (k: string) => symOf.get(k) ?? short(k);

  // identity = program + dex + markets (NOT the manifest bytes: other tools rewrite fields of the manifest)
  const ident = crypto.createHash("sha256").update([P.toBase58(), dex.toBase58(), ...[...targetSet].sort()].join("|")).digest("hex").slice(0, 16);
  const base = path.join(os.tmpdir(), `lean-liquidator-${ident}`);
  const lockFile = process.env.LOCK_FILE ?? `${base}.lock`;
  const healthFile = process.env.HEALTH_FILE ?? `${base}.health.json`;
  const pollMs = envNum("POLL_MS", 5_000, 500, 600_000);

  if (flag("--health")) {
    let code = 3, note = "no health file";
    try {
      const h = JSON.parse(fs.readFileSync(healthFile, "utf8"));
      const ageMs = Date.now() - Number(h.updatedMs);
      if (ageMs <= Math.max(60_000, 4 * pollMs)) { code = Number(h.code) || 0; note = JSON.stringify(h); } else note = `health file is ${Math.round(ageMs / 1000)}s old (daemon not running?)`;
    } catch { /* missing/corrupt -> 3 */ }
    console.log(`health ${code}: ${maskSecrets(note)}`);
    process.exit(code);
  }

  const live = flag("--live"), once = flag("--once");
  if (live && flag("--dry")) throw new Error("pass either --dry or --live");
  const rpc = process.env.LEAN_RPC_URL ?? `https://${cluster === "mainnet" ? "mainnet" : cluster}.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
  const conn = new Connection(rpc, "confirmed");
  await assertCluster(conn, cluster);   // also in --dry: a manifest must never be evaluated against the wrong cluster
  // which core build is deployed (by its code hash). Read once at start: after an in-place upgrade of the core restart
  // this keeper — and check that its arithmetic (src/lean/core-math.ts, liquidator.ts) still is the program's.
  { const d = await detectLeanCode(conn, "percolator", P); log(`${d.pinned ? "" : "ALARM "}core ${P.toBase58()}: ${d.label}`); }

  // ---- keys
  const keyPath = process.env.LIQUIDATOR_KEYPAIR ?? `${HOME}/.config/solana/lean-mainnet-liquidator.json`;
  let payer: Keypair | null = null;
  if (fs.existsSync(keyPath)) payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(keyPath, "utf8"))));
  else if (live) {
    console.error([
      `LIQUIDATOR_KEYPAIR ${keyPath} does not exist. This keeper never creates or funds keys itself. To set it up:`,
      `  solana-keygen new --no-bip39-passphrase -o ${keyPath} && chmod 600 ${keyPath}`,
      `  solana transfer --allow-unfunded-recipient $(solana-keygen pubkey ${keyPath}) 0.3     # ${cluster}: ~2 days of budget + ATA rent + alarm floor`,
      `Then start again with --live (the USDC ATA for the liquidation fees is created on the first start).`,
    ].join("\n"));
    process.exit(2);
  }

  // ---- config
  const policy: LiquidatorPolicy = {
    ...DEFAULT_LIQUIDATOR_POLICY,
    nearBankruptSteps: BigInt(envNum("NEAR_BANKRUPT_STEPS", 2, 0, 1000)),
    takeover: false,
    refreshMinLoss: usdToAtoms(envNum("REFRESH_MIN_LOSS_USD", 0.25, 0.000001, 1e9)),
    firewallBps: BigInt(envNum("FIREWALL_REFRESH_BPS", 2500, 0, 10_000)),
    repayMinLoss: usdToAtoms(envNum("REPAY_MIN_LOSS_USD", 0.01, 0.000001, 1e9)),
    maxLiquidationsPerTick: envNum("MAX_LIQ_PER_TICK", 4, 0, 100),
    maxRefreshesPerTick: envNum("MAX_REFRESH_PER_TICK", 12, 0, 500),
    exclude: new Set((process.env.EXCLUDE_PORTFOLIOS ?? "").split(",").map((s) => s.trim()).filter(Boolean)),
    ownNearMmBps: BigInt(envNum("REFRESH_OWN_NEAR_MM_BPS", 3000, 0, 1_000_000)),
    ownMinGain: usdToAtoms(envNum("REFRESH_OWN_MIN_GAIN_USD", 0.25, 0.000001, 1e9)),
  };
  // OUR OWN portfolios (winners among them are refreshed, see LiquidatorPolicy.ownPortfolios): OWN_PORTFOLIOS=a,b |
  // off; default = every prize / LP portfolio the manifest names (the takeover portfolios are on the exclude list)
  { const v = (process.env.OWN_PORTFOLIOS ?? "").trim(), pz = mani.prizes ?? {};
    const isKey = (x: unknown): x is string => typeof x === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
    const fromMani = [...Object.values(pz), pz.cross?.portfolio, mani.ammVault?.lpPortfolio].filter(isKey).filter((k) => !Object.values<any>(mani.markets ?? {}).some((m) => m?.market === k) && k !== mani.market);
    policy.ownPortfolios = new Set(v.toLowerCase() === "off" ? [] : v ? v.split(",").map((s) => s.trim()).filter(Boolean) : fromMani); }
  // takeover portfolios: env first (LIQ_PORTFOLIO = the legacy single one), else the manifest's per-side pair
  const liqEnv = [process.env.LIQ_PORTFOLIO, process.env.LIQ_PORTFOLIO_LONG, process.env.LIQ_PORTFOLIO_SHORT].filter((x): x is string => !!x);
  const liqMani = [mani.liquidator?.portfolios?.shared, mani.liquidator?.portfolios?.long, mani.liquidator?.portfolios?.short].filter((x): x is string => typeof x === "string" && x.length > 0);
  const liqPortfolios = [...new Set(liqEnv.length ? liqEnv : liqMani)].map((k) => new PublicKey(k));
  if (liqPortfolios.length) { policy.takeover = true; for (const k of liqPortfolios) (policy.exclude as Set<string>).add(k.toBase58()); }
  const onOff = (name: string, def: "on" | "off") => { const v = (process.env[name] ?? def).toLowerCase(); if (v !== "on" && v !== "off") throw new Error(`${name} must be on | off, got "${v}"`); return v === "on"; };
  const sliceOn = onOff("TAKEOVER_SLICE", "on");
  const safetyBps = BigInt(envNum("TAKEOVER_SAFETY_BPS", 100, 0, 5_000));
  const whenStuck = (process.env.TAKEOVER_WHEN_STUCK ?? "stop").toLowerCase();
  if (whenStuck !== "stop" && whenStuck !== "continue") throw new Error(`TAKEOVER_WHEN_STUCK must be stop | continue, got "${whenStuck}"`);
  // the OracleAmm a taken-over position is unloaded to, per market: markets.{SYM}.amm, else the deployment's ammVault
  const ammOf = new Map<string, { ctx: PublicKey; lp: PublicKey; matcher: PublicKey }>();
  for (const [, v] of Object.entries<any>(mani.markets ?? {})) {
    const a = v?.amm ?? mani.ammVault, lp = a?.lpPortfolio ?? mani.prizes?.ammLp, mp = a?.matcherProgram ?? mani.oracleAmmMatcher;
    const listed = v?.amm ? true : (mani.ammVault?.markets ?? []).some((x: any) => x.market === v?.market);
    if (v?.market && a?.ctx && lp && mp && listed) ammOf.set(v.market, { ctx: new PublicKey(a.ctx), lp: new PublicKey(lp), matcher: new PublicKey(mp) });
  }
  const unloadOn = onOff("UNLOAD", ammOf.size ? "on" : "off") && ammOf.size > 0;
  const unloadSlippageBps = BigInt(envNum("UNLOAD_SLIPPAGE_BPS", 100, 1, 5_000));
  const unloadMaxFills = envNum("UNLOAD_MAX_FILLS", 8, 1, 64);
  const unloadUtilMarginBps = BigInt(envNum("UNLOAD_UTIL_MARGIN_BPS", 30, 0, 2_000));   // share of the LP's equity kept clear of the AMM's utilisation limit (the mark moves before the fill lands)
  const unloadCu = envNum("UNLOAD_CU_LIMIT", 800_000, 100_000, 1_400_000);
  const minIntervalMs = envNum("MIN_INTERVAL_MS", 2_000, 0, 3_600_000);
  const discoverMs = envNum("DISCOVER_MS", 60_000, 1_000, 86_400_000);
  const discovery = (process.env.DISCOVERY ?? "legs").toLowerCase();
  if (discovery !== "legs" && discovery !== "dex") throw new Error(`DISCOVERY must be legs | dex, got "${discovery}"`);
  const statsMs = envNum("STATS_MS", 60_000, 1_000, 86_400_000);
  const refreshBatch = envNum("REFRESH_BATCH", 4, 1, 8);
  const windDownClose = (process.env.WINDDOWN_CLOSE ?? "off").toLowerCase();
  if (windDownClose !== "off" && windDownClose !== "on") throw new Error(`WINDDOWN_CLOSE must be off | on, got "${windDownClose}"`);
  const maxWindDown = envNum("MAX_WINDDOWN_PER_TICK", 8, 1, 64);
  const bufferMin = BigInt(Math.round(envNum("BUFFER_MIN_USD", 0, 0, 1e9) * 1e6));
  const minSol = envNum("MIN_SOL", 0.02, 0, 1_000);
  // the keeper's own capital (src/lean/liquidator.ts planCapital). Without a takeover portfolio only the SOL
  // floor exists (MIN_SOL).
  const liqSolMin = envNum("LIQ_SOL_MIN", (process.env.MIN_SOL ?? "") !== "" || !liqPortfolios.length ? minSol : 0.05, 0, 1_000);
  const recycleOn = onOff("RECYCLE", "on") && liqPortfolios.length > 0;
  const recycleKeep = usdToAtoms(envNum("RECYCLE_KEEP_USD", 0, 0, 1e9)), recycleMin = usdToAtoms(envNum("RECYCLE_MIN_USD", 0.05, 0.000001, 1e9));
  const takeoverMin = usdToAtoms(envNum("TAKEOVER_MIN_USD", 30, 0, 1e9));
  const topupOn = onOff("TOPUP_FROM_FUNDER", "off") && liqPortfolios.length > 0;
  const topupTarget = usdToAtoms(envNum("TOPUP_TARGET_USD", 80, 0, 1e9)), topupMaxDay = usdToAtoms(envNum("TOPUP_MAX_USD_PER_DAY", 50, 0, 1e9)), funderKeep = usdToAtoms(envNum("FUNDER_KEEP_USD", 0, 0, 1e9));
  let funder: Keypair | null = null;
  if (topupOn) {   // the funder key is read ONLY when the operator switched the top-up on
    const fp = process.env.FUNDER_KEYPAIR ?? `${HOME}/.config/solana/id.json`;
    if (!fs.existsSync(fp)) throw new Error(`TOPUP_FROM_FUNDER=on but FUNDER_KEYPAIR ${fp} does not exist`);
    funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(fp, "utf8"))));
  }
  const solUsd = envNum("SOL_USD", 71, 0.01, 1e6);
  const cuLimit = envNum("CU_LIMIT", 400_000, 50_000, 1_400_000);
  const prio = envNum("PRIORITY_MICROLAMPORTS", 0, 0, 10_000_000);
  const txCost = LAMPORTS_PER_SIGNATURE + Math.ceil((prio * cuLimit) / 1e6);
  const budgetLamports = Math.round(envNum("BUDGET_SOL_PER_DAY", 0.1, 0.000001, 1_000) * 1e9);
  const reserveFrac = envNum("LIQ_RESERVE_FRAC", 0.5, 0, 0.95);
  const hardCapMult = envNum("LIQ_HARD_CAP_MULT", 3, 1, 100);
  const budgetDir = process.env.BUDGET_DIR ?? `${HOME}/.cache/lean-liquidator-budget/${P.toBase58()}`;
  const ledger = new SpendLedger({ dir: budgetDir, id: `liquidator-${ident}`, memoryOnly: !live,
    config: { budgetLamports, burstFrac: envNum("BUDGET_BURST_FRAC", 0.15, 0.01, 0.9) } });

  // ---- chain constants
  const dexInfo = await conn.getAccountInfo(dex, "confirmed");
  if (!dexInfo || !dexInfo.owner.equals(P)) throw new Error(`dex ${dex.toBase58()} is not an account of program ${P.toBase58()} on ${cluster}`);
  assertManifestAbi(mani, dexInfo.data.length);   // a manifest must never be run against another ABI's accounts
  const dexState = parseDex(Buffer.from(dexInfo.data));
  if (mani.usdc && dexState.quoteMint.toBase58() !== mani.usdc) throw new Error(`manifest usdc ${mani.usdc} != the dex's quote mint ${dexState.quoteMint.toBase58()}`);
  const mintInfo = await conn.getAccountInfo(dexState.quoteMint, "confirmed");
  if (!mintInfo) throw new Error(`quote mint ${dexState.quoteMint.toBase58()} not found`);
  const V: VaultAccounts = { dex, mint: dexState.quoteMint, vault: deriveDexVault(P, dex)[0], tokenProgram: mintInfo.owner };
  // the liquidator key: the loaded keypair, else (a --dry without the key) the owner the manifest names — read-only use
  const ownerPk = payer ? payer.publicKey : typeof mani.liquidator?.owner === "string" && mani.liquidator.owner ? new PublicKey(mani.liquidator.owner) : null;
  const ata = ownerPk ? getAssociatedTokenAddressSync(dexState.quoteMint, ownerPk, false, mintInfo.owner) : null;
  const funderAta = funder ? getAssociatedTokenAddressSync(dexState.quoteMint, funder.publicKey, false, mintInfo.owner) : null;
  // read with every snapshot (same RPC call as the portfolios): fee token account, the key's SOL, the funder's token account
  const capKeys: PublicKey[] = [];
  const iAta = ata ? capKeys.push(ata) - 1 : -1, iOwner = ownerPk ? capKeys.push(ownerPk) - 1 : -1, iFunder = funderAta ? capKeys.push(funderAta) - 1 : -1;
  // top-ups of the last 24 h (TOPUP_MAX_USD_PER_DAY survives a restart: cron restarts this process)
  const topupFile = path.join(budgetDir, `topup-${ident}.json`);
  let topups: { ms: number; amount: bigint }[] = [];
  if (topupOn && live) try { topups = (JSON.parse(fs.readFileSync(topupFile, "utf8")) as { ms: number; amount: string }[]).map((x) => ({ ms: Number(x.ms), amount: BigInt(x.amount) })); } catch { /* none yet */ }
  const ataIx = payer && ata ? createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, ata, payer.publicKey, dexState.quoteMint, mintInfo.owner) : null;
  let ataExists = ata ? (await conn.getAccountInfo(ata, "confirmed")) !== null : false;

  const release = once && !live ? () => undefined : acquireLock(lockFile);
  let stopping = false;
  const stop = (why: string) => { if (!stopping) { stopping = true; log(`stopping (${why})`); } };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("exit", release);

  log(`liquidator ${live ? "LIVE" : "DRY (nothing is sent)"} on ${cluster}: program ${P.toBase58()} dex ${dex.toBase58()} markets ${targets.map((m) => `${m.symbol}=${m.key.toBase58()}`).join(" ")}`);
  log(`manifest ${maniPath} | fee payer ${payer ? payer.publicKey.toBase58() : `(no key at ${keyPath}: plans are printed, not simulated)`} | fee ATA ${ata ? `${ata.toBase58()}${ataExists ? "" : " (missing)"}` : "-"} | lock ${lockFile} health ${healthFile}`);
  log(`policy: nearBankruptSteps=${policy.nearBankruptSteps} mode=${liqPortfolios.length ? `1 (takeover into ${liqPortfolios.map((k) => k.toBase58()).join(" / ")}) for solvent legs, 0 for bankrupt` : "0 for BANKRUPT legs only — NO takeover portfolio: solvent under-margined legs CANNOT be liquidated"} ` +
    `own winners refreshed for ${policy.ownPortfolios?.size ?? 0} portfolio(s) (backed gain>=$${U(policy.ownMinGain ?? 0n)}; fronted when a sibling leg is within ${policy.ownNearMmBps} bps of MM) | ` +
    `refresh loss>=$${U(policy.refreshMinLoss)} firewall>=${policy.firewallBps ?? 0n} bps of posPnl+lockedMm repay loss>=$${U(policy.repayMinLoss)} | budget ${(budgetLamports / 1e9).toFixed(5)} SOL/day (reserve ${reserveFrac} for liquidations, hard cap x${hardCapMult})`);
  if (liqPortfolios.length) log(`capital: liquidation fees ${recycleOn ? `are RECYCLED from the fee ATA into the takeover portfolio (above RECYCLE_KEEP_USD $${U(recycleKeep)}, from $${U(recycleMin)} on)` : "are NOT recycled (RECYCLE=off)"} | ALARM when a takeover portfolio's free capital < $${U(takeoverMin)} (TAKEOVER_MIN_USD) or the key's SOL < ${liqSolMin} (LIQ_SOL_MIN) | ` +
    `top-up from the funder ${topupOn ? `ON: ${funder!.publicKey.toBase58()} (ATA ${funderAta!.toBase58()}) refills to $${U(topupTarget)}, at most $${U(topupMaxDay)} per 24 h ($${U(topupRoom(topupMaxDay, topups, Date.now()))} left), keeping $${U(funderKeep)} there` : "OFF (TOPUP_FROM_FUNDER)"}`);
  if (liqPortfolios.length) log(`takeover: slices ${sliceOn ? `ON (largest that fits, safety ${safetyBps} bps; ${whenStuck === "stop" ? "no further slice on a market while one is stuck" : "keeps taking while a slice is stuck"})` : "OFF (whole legs only)"} | unload ${unloadOn ? `ON through the OracleAmm of ${[...ammOf.keys()].map((k) => sym(k)).join("/")} (limit mark +- ${unloadSlippageBps} bps, <= ${unloadMaxFills} fills per leg per tick)` : "OFF (taken-over positions are kept)"}`);
  if (live && payer && ata && ataIx && !ataExists) {
    await assertCluster(conn, cluster);
    const sig = await sendTx(conn, payer, [ataIx], [], 60_000);
    ataExists = true;
    ledger.charge("ata", LAMPORTS_PER_SIGNATURE, 1);
    log(`created the liquidator's USDC ATA ${ata.toBase58()} (${sig})`);
  }

  // ---- state
  const known = new Map<string, PublicKey>();
  let lastDiscoverMs = 0, lastSendMs = 0, lastStatsMs = Date.now(), lastBalance: number | null = null;
  const backoff = new Map<string, { fails: number; untilMs: number; why: string }>();
  const said = new Map<string, { line: string; atMs: number }>();
  /** Log `line` unless the same `sig` (default: the line itself) was already logged for `key` in the last `everyMs`. */
  const sayOnce = (key: string, line: string, everyMs = 600_000, sig: string = line) => {
    const p = said.get(key), now = Date.now();
    if (p && p.line === sig && now - p.atMs < everyMs) return;
    said.set(key, { line: sig, atMs: now }); log(line);
  };
  const stats = { ticks: 0, tickErrors: 0, consecutiveErrors: 0, portfolios: 0, legs: 0, atRisk: 0, skipped: 0, liquidations: 0, liqFailed: 0, refreshTxs: 0, refreshLegs: 0, refreshFailed: 0,
    feesEarned: 0n, repaid: 0n, lamports: 0, deferredBudget: 0, wantedFailed: 0, windDown: 0, deadCleared: 0, slices: 0, unloadFills: 0, unloadQty: 0n, unloadFailed: 0, held: 0, unserved: 0, recycleTxs: 0, recycled: 0n, topupTxs: 0, toppedUp: 0n };
  /** the last capital evaluation (doCapital): what the health file reports */
  const capState: { alarms: string[]; rows: CapitalRow[]; feeBalance: bigint | null } = { alarms: [], rows: [], feeBalance: null };
  /** no capital evaluation before this slot / time: the balances of a snapshot may predate a deposit that just landed */
  let capHoldSlot = 0n, capHoldMs = 0;
  /** takeover portfolio:market -> why its last unload did not complete (cleared when the leg is gone) */
  const stuck = new Map<string, string>();
  /** equity (capital + locked margin) of each takeover portfolio when first seen: the cost of the takeovers shows here */
  const liqEquity0 = new Map<string, bigint>();
  let tookOver = false, txNonce = 0;
  const isBlocked = (k: string) => { const b = backoff.get(k); return b !== undefined && b.untilMs > Date.now(); };
  /** `baseMs` / `capMs`: a takeover is retried quickly (the state it was planned on moves every slot and the slice
   *  loop has only a few seconds per slice); everything else keeps the slow 15 s .. 10 min backoff. */
  const fail = (k: string, why: string, baseMs = 15_000, capMs = 600_000) => {
    const b = backoff.get(k) ?? { fails: 0, untilMs: 0, why };
    b.fails++; b.why = why; b.untilMs = Date.now() + Math.min(capMs, baseMs * 2 ** (b.fails - 1));
    backoff.set(k, b);
  };

  async function discover(): Promise<void> {
    const found = new Map<string, PublicKey>();
    const add = (rows: readonly { pubkey: PublicKey }[]) => { for (const r of rows) found.set(r.pubkey.toBase58(), r.pubkey); };
    const slim = { commitment: "confirmed" as const, dataSlice: { offset: 0, length: 0 } };
    let how = discovery;
    if (discovery === "legs") {
      try {
        const jobs: Promise<void>[] = [];
        for (const t of targets) for (let s = 0; s < MAX_LEGS; s++) jobs.push(conn.getProgramAccounts(P, { ...slim, filters: portfolioLegFilters(t.key, s) }).then(add));
        await Promise.all(jobs);
      } catch (e) { how = "dex"; found.clear(); log(`WARNING discovery by leg market failed (${errText(e).slice(0, 120)}): falling back to scanning every portfolio of the dex`); }
    }
    if (how === "dex") add(await conn.getProgramAccounts(P, { ...slim, filters: portfolioDexFilters(dex) }));
    const before = known.size;
    for (const [k, v] of found) known.set(k, v);
    for (const k of [...known.keys()]) if (!found.has(k)) known.delete(k);
    lastDiscoverMs = Date.now();
    if (known.size !== before) log(`discovery (${how}): ${known.size} portfolio(s) with a leg slot on ${targets.map((t) => t.symbol).join("/")}`);
  }
  async function getMany(keys: PublicKey[]) {
    const out: ({ data: Buffer; owner: PublicKey; lamports: number } | null)[] = [];
    for (let i = 0; i < keys.length; i += 100) {
      const part = await conn.getMultipleAccountsInfo(keys.slice(i, i + 100), "confirmed");
      for (const a of part) out.push(a ? { data: Buffer.from(a.data), owner: a.owner, lamports: a.lamports } : null);
    }
    return out;
  }
  const isPfl = (a: { data: Buffer; owner: PublicKey } | null) => !!a && a.owner.equals(P) && a.data.length === PORTFOLIO_SIZE && a.data.readUInt32LE(0) === MAGIC.PORTFOLIO;
  const isMkt = (a: { data: Buffer; owner: PublicKey } | null) => !!a && a.owner.equals(P) && a.data.length === MARKET_SIZE && a.data.readUInt32LE(0) === MAGIC.MARKET;

  /** feeBalance / funderBalance: null = no such token account of the quote mint; solLamports: null = no liquidator key known */
  interface Snapshot { slot: bigint; pfls: PflState[]; markets: Map<string, MktState>; liqPfls: PflState[]; feeBalance: bigint | null; solLamports: bigint | null; funderBalance: bigint | null }
  /** amount of an SPL token account (Token and Token-2022 share the layout: mint 0..32, owner 32..64, amount u64 at 64) */
  const tokenAmount = (a: { data: Buffer; owner: PublicKey } | null | undefined): bigint | null =>
    a && a.owner.equals(mintInfo.owner) && a.data.length >= 72 && a.data.subarray(0, 32).equals(dexState.quoteMint.toBuffer()) ? a.data.readBigUInt64LE(64) : null;
  async function snapshot(): Promise<Snapshot> {
    if (Date.now() - lastDiscoverMs >= discoverMs) await discover();
    const slot = BigInt(await conn.getSlot("confirmed"));
    const keys = [...known.values()];
    const accts = await getMany([...keys, ...liqPortfolios, ...capKeys]);
    const cap = (i: number) => (i < 0 ? null : accts[keys.length + liqPortfolios.length + i]);
    const pfls: PflState[] = [];
    keys.forEach((k, i) => { const a = accts[i]; if (isPfl(a)) { const p = portfolioState(k, a!.data); if (p.dex === dex.toBase58()) pfls.push(p); } });
    const liqPfls: PflState[] = [];
    liqPortfolios.forEach((k, i) => { const la = accts[keys.length + i]; if (isPfl(la)) liqPfls.push(portfolioState(k, la!.data)); });
    // every market any open leg references (markets are permissionless on the dex: siblings may be off-manifest)
    const mkeys = new Map<string, PublicKey>(targets.map((t) => [t.key.toBase58(), t.key]));
    for (const p of [...pfls, ...liqPfls]) for (const l of p.legs) if (l.side !== SIDE.FLAT && !mkeys.has(l.market)) mkeys.set(l.market, new PublicKey(l.market));
    const mlist = [...mkeys.values()];
    const maccts = await getMany(mlist);
    const markets = new Map<string, MktState>();
    mlist.forEach((k, i) => { if (isMkt(maccts[i])) markets.set(k.toBase58(), marketState(k, maccts[i]!.data)); });
    for (const t of targets) if (!markets.has(t.key.toBase58())) throw new Error(`market ${t.symbol} ${t.key.toBase58()} is not a Market account of the program`);
    return { slot, pfls, markets, liqPfls, feeBalance: tokenAmount(cap(iAta)), solLamports: iOwner < 0 ? null : BigInt(cap(iOwner)?.lamports ?? 0), funderBalance: tokenAmount(cap(iFunder)) };
  }

  const header = (): TransactionInstruction[] => (prio > 0 ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: prio })] : []);
  /** RPC simulation of exactly what would be sent (no signature needed). null = ok, else the program error. */
  async function simulate(ixs: TransactionInstruction[], cu = cuLimit): Promise<{ err: string | null; logs: string[] }> {
    if (!payer) return { err: null, logs: [] };
    const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash })
      .add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu + (txNonce = (txNonce + 1) % 1000) }), ...ixs);   // the nonce keeps two identical instruction lists on one blockhash apart ("AlreadyProcessed")
    const r = await conn.simulateTransaction(tx);
    if (!r.value.err) return { err: null, logs: r.value.logs ?? [] };
    const c = customCode(new Error(JSON.stringify(r.value.err)));
    return { err: c === null ? JSON.stringify(r.value.err) : `${c} ${leanErrorName(c)} ${JSON.stringify(r.value.err)}`, logs: r.value.logs ?? [] };
  }
  /** Send + confirm + measure. Returns the logs and the measured fee. Charges the ledger. */
  async function send(kind: string, ixs: TransactionInstruction[], cu = cuLimit, signers: Keypair[] = []): Promise<{ sig: string; logs: string[]; fee: number; tokenDelta: (acct: PublicKey) => bigint | null }> {
    if (!payer) throw new Error("no fee payer key");
    await assertCluster(conn, cluster);                       // before EVERY signature
    const atMs = Date.now();
    let sig: string;
    try { sig = await sendTx(conn, payer, ixs, signers, cu + (txNonce = (txNonce + 1) % 1000)); }
    catch (e) {
      if (/transaction failed/.test(errText(e))) { ledger.charge(`${kind}-failed`, txCost, 1, atMs); stats.lamports += txCost; }   // it landed and paid the fee
      throw e;
    }
    // MIN_INTERVAL_MS spaces the liquidation / refresh ticks; the keeper's own deposits must never hold one back
    // (anyone can make it recycle by sending a few cents to its fee token account)
    if (kind !== "recycle" && kind !== "topup") lastSendMs = Date.now();
    let fee = txCost, logs: string[] = [];
    // token-account balance changes of the landed transaction (the core emits no event: a liquidation's fee is read here)
    const deltas = new Map<string, bigint>();
    let haveMeta = false;
    for (let i = 0; i < 8; i++) {
      const t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
      if (t?.meta) {
        fee = t.meta.fee; logs = t.meta.logMessages ?? [];
        try {   // the transaction has LANDED: a metadata shape this code does not expect must never turn it into a "failed" send
          const keys = t.transaction.message.getAccountKeys({ accountKeysFromLookups: t.meta.loadedAddresses }).keySegments().flat();
          const amt = (rows: typeof t.meta.preTokenBalances) => new Map((rows ?? []).map((r) => [keys[r.accountIndex]?.toBase58() ?? "", BigInt(r.uiTokenAmount.amount)]));
          const pre = amt(t.meta.preTokenBalances), post = amt(t.meta.postTokenBalances);
          for (const k of new Set([...pre.keys(), ...post.keys()])) deltas.set(k, (post.get(k) ?? 0n) - (pre.get(k) ?? 0n));
          haveMeta = true;
        } catch { deltas.clear(); }
        break;
      }
      await sleep(500);
    }
    ledger.charge(kind, fee, 1, atMs);
    stats.lamports += fee;
    return { sig, logs, fee, tokenDelta: (acct) => (haveMeta ? deltas.get(acct.toBase58()) ?? 0n : null) };
  }

  /** Budget gates. Refreshes stay inside the bucket minus the liquidation reserve; liquidations may overdraw (see header). */
  const refreshAllowed = (txs: number) => { const s = ledger.snapshot(); return s.tokens - txs * txCost >= reserveFrac * s.capacity; };
  const liquidationAllowed = (x: PlannedLiquidation) => {
    const s = ledger.snapshot();
    if (s.spent24h + txCost > hardCapMult * budgetLamports) return false;
    const feeUsd = Number(x.eval.liq.liqFee) / 1e6, costUsd = (txCost / 1e9) * solUsd;
    return s.tokens >= txCost || x.decision.bankrupt || feeUsd >= costUsd;
  };

  function liquidationIxs(e: LegEval, mode: 0 | 1, liqPfl: PflState | null, reqQty: bigint = 0n): TransactionInstruction[] {
    const market = new PublicKey(e.market), portfolio = new PublicKey(e.portfolio);
    const ixs: TransactionInstruction[] = [];
    const trailing: PublicKey[] = [];
    for (const s of e.siblings) {
      const a = { dex, market: new PublicKey(s.market), portfolio };
      ixs.push(s.kind === "probe" ? refreshLegProbe(P, a) : refreshLeg(P, a));
      trailing.push(a.market);
    }
    if (mode === 1 && liqPfl) {
      for (const l of liqPfl.legs) {
        if (l.side === SIDE.FLAT || l.market === e.market) continue;
        ixs.push(refreshLeg(P, { dex, market: new PublicKey(l.market), portfolio: new PublicKey(liqPfl.key) }));
        trailing.push(new PublicKey(l.market));
      }
    }
    const liq = liquidate(P, V, { market, portfolio, liquidatorToken: ata!, mode, reqQty, ...(mode === 1 ? { liqPortfolio: new PublicKey(liqPfl!.key), liqOwner: payer!.publicKey } : {}) });
    ixs.push(appendLegMarkets(liq, trailing));
    return ixs;
  }
  /** The configured takeover portfolio that can take the most of this leg in one Liquidate (the whole leg, else the
   *  largest slice — src/lean/liquidator.ts planTakeoverSlice), or why none can. */
  function pickTakeover(e: LegEval, snap: Snapshot): { pfl: PflState | null; plan: TakeoverSlicePlan | null; problem: string | null } {
    const liqPfls = snap.liqPfls;
    if (!liqPfls.length) return { pfl: null, plan: null, problem: liqPortfolios.length ? "no configured takeover portfolio is a Portfolio of this dex" : "no takeover portfolio is configured" };
    const victim = snap.pfls.find((p) => p.key === e.portfolio);
    if (!victim) return { pfl: null, plan: null, problem: "the victim portfolio is not in this tick's snapshot" };
    const probs: string[] = [];
    let best: { pfl: PflState; plan: TakeoverSlicePlan } | null = null;
    for (const p of liqPfls) {
      if (!payer || p.owner !== payer.publicKey.toBase58()) { probs.push(`${short(p.key)}: not owned by the liquidator key`); continue; }
      const st = stuck.get(`${p.key}:${e.market}`);
      if (st && whenStuck === "stop") { probs.push(`${short(p.key)}: holds a slice on ${sym(e.market)} it could not unload (${st}) — TAKEOVER_WHEN_STUCK=stop`); continue; }
      const plan = planTakeoverSlice(victim, e.legIndex, snap.markets, p, snap.slot + 1n, { slice: sliceOn, safetyBps });
      if (!plan.feasible) { probs.push(`${short(p.key)}: ${plan.reason} — ${plan.detail}`); continue; }
      if (!best || plan.rawClose > best.plan.rawClose) best = { pfl: p, plan };
    }
    return best ? { ...best, problem: null } : { pfl: null, plan: null, problem: probs.join("; ") };
  }

  /** ClearDeadLeg earns no fee: the gate of a liquidation that is not fee-positive (inside the bucket; a bankrupt one
   *  may overdraw), never past the 24 h hard cap. */
  const deadClearAllowed = (bankrupt: boolean) => { const s = ledger.snapshot(); return s.spent24h + txCost <= hardCapMult * budgetLamports && (s.tokens >= txCost || bankrupt); };
  /** Dead legs on the manifest's ACTIVE markets (planDeadLegs; the takeover portfolios' own included: nothing else can
   *  ever move such a leg): ALARM, then op 13 ClearDeadLeg — the wind-down close's instruction, in its short form unless
   *  the close leaves a shortfall (then the portfolio's other legs are refreshed first, their markets trailing).
   *  Returns true when it sent. */
  async function doDeadLegs(snap0: Snapshot): Promise<boolean> {
    const dead = (s: Snapshot) => planDeadLegs([...s.pfls, ...s.liqPfls], s.markets, s.slot + 1n, new Set(s.liqPfls.map((p) => p.key))).filter((d) => targetSet.has(d.market));
    if (!dead(snap0).length) return false;
    const snap = await snapshot();   // this tick's refreshes may have settled these legs since snap0
    let sent = 0;
    for (const d of dead(snap)) {
      if (stopping) break;
      const key = `dead:${d.portfolio}:${d.legIndex}`, m = snap.markets.get(d.market)!, pk = new PublicKey(d.portfolio), market = new PublicKey(d.market);
      const what = `${sym(d.market)} ${sideName(d.side)} ${d.rawBasis} of ${d.portfolio} (${d.dust ? `OUR OWN rest without a share of its side's open interest (close cap 0): no trade can close it, and it blocks a takeover of the other side here` : `its side has oi 0 of raw ${d.side === SIDE.LONG ? m.rawBasisLong : m.rawBasisShort} on an ACTIVE market: Liquidate fails 115, its close cap is 0 and nobody can open on that side (115)`}; unsettled PnL ${d.pnl < 0n ? "-" : ""}$${U(d.pnl < 0n ? -d.pnl : d.pnl)})`;
      sayOnce(key, `ALARM DEAD LEG ${what}: ${d.action === "clear" ? `op 13 ClearDeadLeg [${d.reason}]` : `NOT cleared [${d.reason}]`} — ${d.detail}`, 300_000, `${d.action}:${d.reason}`);
      if (d.action !== "clear" || sent >= maxWindDown || isBlocked(key)) continue;
      if (!deadClearAllowed(d.bankrupt)) { stats.deferredBudget++; sayOnce(`${key}:budget`, `ALARM budget: ClearDeadLeg of ${what} DEFERRED (the bucket is empty and the leg is not bankrupt, or the 24 h spend would exceed ${hardCapMult} x budget) — ${ledger.line(solUsd)}`, 60_000); continue; }
      const pre = d.siblings.map((x) => (x.kind === "probe" ? refreshLegProbe : refreshLeg)(P, { dex, market: new PublicKey(x.market), portfolio: pk }));
      const ixs = [...header(), ...pre, clearDeadLeg(P, { dex, market, portfolio: pk, otherMarkets: d.siblings.map((x) => new PublicKey(x.market)) })];
      const predicted = `predicted: side raw -${d.rawBasis}, bad debt $${U(d.close.settle.shortfall)} (buffer pays $${U(d.close.settle.bufferPaid)}${d.close.settle.windDownTriggered ? " -> EMPTY: WINDDOWN" : ""}), realized $${U(d.close.settle.realized)}, fronted $${U(d.close.settle.fronted)}${pre.length ? `; ${pre.length} other leg(s) refreshed first` : ""}`;
      if (!payer) { log(`DRY would CLEAR DEAD LEG ${what} | ${predicted} (not simulated: no key)`); continue; }
      const sim = await simulate(ixs);
      if (sim.err) { fail(key, sim.err.slice(0, 120)); stats.wantedFailed++; log(`FAILED (simulation) CLEAR DEAD LEG ${what}: ${sim.err.slice(0, 200)}`); continue; }
      if (!live) { log(`DRY would CLEAR DEAD LEG ${what} | ${predicted} (simulation OK)`); continue; }
      try {
        const r = await send("cleardead", ixs);
        sent++; stats.deadCleared++;
        log(`CLEARED DEAD LEG ${what} [${d.reason}] | ${predicted} | tx fee ${r.fee} lamports | ${r.sig}`);
      } catch (err) { fail(key, errText(err).slice(0, 120)); stats.wantedFailed++; log(`FAILED CLEAR DEAD LEG ${what}: ${errText(err).slice(0, 300)}`); }
    }
    if (sent) lastDiscoverMs = 0;   // a leg slot was freed: look again
    return sent > 0;
  }

  /** Could `doLiquidation` send this one now? The same three gates, without their messages. */
  const canServe = (x: PlannedLiquidation, snap: Snapshot) => !isBlocked(`liq:${x.eval.portfolio}:${x.eval.legIndex}`) && liquidationAllowed(x)
    && (x.decision.mode === 0 || pickTakeover(x.eval, snap).problem === null);
  /** Returns the mode that LANDED (0 / 1), or null when nothing was sent. `reportOnly`: only say why it cannot be served. */
  async function doLiquidation(x: PlannedLiquidation, snap: Snapshot, reportOnly = false): Promise<0 | 1 | null> {
    const e = x.eval, m = snap.markets.get(e.market)!;
    const key = `liq:${e.portfolio}:${e.legIndex}`;
    const what = `${sym(e.market)} ${sideName(e.side)} ${e.rawBasis} of ${e.portfolio} (notional $${U(e.notional)}, eq $${U(e.liq.eq)} vs MM $${U(e.liq.mm)}, deficit $${U(e.liq.deficit)}, bad debt $${U(e.liq.settle.badDebt)})`;
    if (isBlocked(key)) { sayOnce(key, `BLOCKED liquidation of ${what}: backing off after ${backoff.get(key)!.fails} failure(s): ${backoff.get(key)!.why}`); return null; }
    if (!liquidationAllowed(x)) { stats.deferredBudget++; sayOnce(`${key}:budget`, `ALARM budget: liquidation of ${what} DEFERRED (24 h spend would exceed ${hardCapMult} x budget, or not fee-positive with an empty bucket)`); return null; }
    let mode = x.decision.mode, note = "";
    let liqPfl: PflState | null = null, slice: TakeoverSlicePlan | null = null;
    if (mode === 1) {
      const pick = pickTakeover(e, snap);
      liqPfl = pick.pfl; slice = pick.plan;
      if (pick.problem) {   // there is no mode 0 for a solvent leg — this needs an operator (fund / net the takeover portfolios)
        const prob = pick.problem;
        stats.unserved++;   // no backoff: nothing was sent, planning is free, and the answer changes as soon as an unload frees the capital
        sayOnce(key, `ALARM UNSERVED at-risk leg ${what}: takeover impossible (${prob}) and there is no mode-0 liquidation of a solvent leg — it will run on to bankruptcy (mode 0 then: the market's buffer pays the bad debt)`, 120_000, prob.replace(/\d+/g, "#"));
        return null;
      }
    }
    if (reportOnly) return null;
    // the market's buffer pays min(shortfall, buffer); a charge that empties it ENDS the market in this instruction
    const bufNote = ` bufferPaid $${U(e.liq.settle.bufferPaid)}${e.liq.settle.windDownTriggered ? " -> buffer EMPTY: this liquidation puts the market into WINDDOWN" : ""}`;
    // a slice is a different instruction than the whole-leg evaluation of this tick: its own prediction
    const pl = mode === 1 && slice ? slice.sim.liq : e.liq;
    const reqQty = mode === 1 && slice ? slice.reqQty : 0n;
    const sliceNote = mode === 1 && slice ? (slice.full ? " [whole leg]" : ` [SLICE ${slice.rawClose} of ${e.rawBasis} = ${(Number(slice.rawClose * 10_000n / e.rawBasis) / 100).toFixed(2)}% into ${short(liqPfl!.key)}: ${slice.rawClose < slice.qMax ? `its equity $${U(liqPfl!.capital + liqPfl!.totalLockedMm)} could margin ${slice.qMax}, but the victim's remainder is only at MM for ${slice.qMin}..${slice.qTop} (minMm floor)` : `the most its equity $${U(liqPfl!.capital + liqPfl!.totalLockedMm)} can margin; the victim is back at MM from ${slice.qMin} on`}]`) : "";
    const predicted = `predicted rawClose ${pl.rawClose} liqFee $${U(pl.liqFee)} shortfall $${U(pl.settle.shortfall)} repaid $${U(pl.settle.repaid)}${bufNote}${mode === 0 ? ` adl -> ${e.liq.adlLongAfter}/${e.liq.adlShortAfter}` : " adl unchanged"}${sliceNote}`;
    const sibs = e.siblings.length ? `siblings ${e.siblings.map((s) => `${s.kind}:${sym(s.market)}`).join(",")}; ` : "";
    const plan = `LIQUIDATE mode ${mode} [${x.decision.reason}] ${what}; ${sibs}${predicted}${note}`;
    if (!payer || !ata) { log(`DRY would ${plan} (not simulated: no key)`); return null; }
    let ixs = [...header(), ...(ataExists || !ataIx ? [] : [ataIx]), ...liquidationIxs(e, mode, liqPfl, reqQty)];
    let sim = await simulate(ixs);
    if (sim.err) { if (mode === 1) fail(key, sim.err.slice(0, 120), 1_000, 8_000); else fail(key, sim.err.slice(0, 120)); stats.liqFailed++; stats.wantedFailed++; log(`FAILED (simulation) ${plan}: ${sim.err.slice(0, 200)} | ${sim.logs.slice(-3).join(" | ").slice(0, 300)}`); return null; }
    if (!live) { log(`DRY would ${plan} (simulation OK, mode ${mode})`); return null; }
    try {
      const r = await send("liquidate", ixs);
      const pm = pl;
      // the core logs no events: the fee is the liquidator token account's balance change in this transaction, the
      // closed quantity the victim leg's rawBasis read back (confirmed; a later change of the leg would show as
      // "differs"), the buffer charge cumBadDebtPaid.
      const td = r.tokenDelta(ata);
      const fee = td ?? pm.liqFee;
      let closed: bigint | null = null, bufPaid: bigint | null = null;
      try {
        const [va, ma] = await getMany([new PublicKey(e.portfolio), new PublicKey(e.market)]);
        if (isPfl(va)) closed = e.rawBasis - (portfolioState(e.portfolio, va!.data).legs.find((l) => l.index === e.legIndex && l.market === e.market && l.side !== SIDE.FLAT)?.rawBasis ?? 0n);
        if (isMkt(ma)) bufPaid = (marketState(e.market, ma!.data).cumBadDebtPaid - m.cumBadDebtPaid) & ((1n << 64n) - 1n);
      } catch { /* the liquidation landed; only the comparison is lost */ }
      const match = td !== null && closed !== null && closed === pm.rawClose && fee === pm.liqFee && (bufPaid === null || bufPaid === pm.settle.bufferPaid);
      const onChain = `on-chain (state read back) rawClose ${closed ?? "?"} liqFee $${td === null ? "?" : U(fee)} to the liquidator token account, buffer paid $${bufPaid === null ? "?" : U(bufPaid)}`;
      stats.liquidations++; stats.feesEarned += fee; backoff.delete(key);
      if (mode === 1) {
        tookOver = true; if (slice && !slice.full) stats.slices++;
        // a second victim planned in this tick must see what is LEFT of the takeover portfolio, not the snapshot
        if (slice && liqPfl) { const i = snap.liqPfls.findIndex((p) => p.key === liqPfl!.key); if (i >= 0) snap.liqPfls[i] = { ...slice.liqAfter, key: liqPfl.key, owner: liqPfl.owner, dex: liqPfl.dex }; }
      }
      log(`LIQUIDATED mode ${mode} [${x.decision.reason}] ${what}; ${sibs}${onChain} | ${predicted} | ${match ? "prediction MATCH" : "prediction differs (state moved between read and landing)"} | tx fee ${r.fee} lamports | ${r.sig}`);
      return mode;
    } catch (err) { if (mode === 1) fail(key, errText(err).slice(0, 120), 1_000, 8_000); else fail(key, errText(err).slice(0, 120)); stats.liqFailed++; stats.wantedFailed++; log(`FAILED ${plan}: ${errText(err).slice(0, 300)}`); }
    return null;
  }
  /** After a mode-0 liquidation landed on `mk`: re-read that Market (the liquidation changed its oi / rawBasis / adl /
   *  buffer / status) and re-plan what this tick still wants to liquidate there (src/lean/liquidator.ts
   *  replanAfterLiquidation). Without it a second victim on the same market is planned — a slice is SIZED — on the
   *  market as it was before the bankruptcy; the simulation then rejects it and the leg waits out a backoff. */
  async function replanRest(rest: PlannedLiquidation[], mk: string, snap: Snapshot): Promise<PlannedLiquidation[]> {
    if (!rest.some((y) => y.eval.market === mk || y.eval.siblings.some((sb) => sb.market === mk))) return rest;
    let fresh: MktState | null = null;
    for (let i = 0; i < 6 && !fresh; i++) {   // the RPC must have seen the liquidation: its slot is past the snapshot's
      const r = await conn.getAccountInfoAndContext(new PublicKey(mk), "confirmed").catch(() => null);
      if (r?.value && BigInt(r.context.slot) > snap.slot && isMkt({ data: Buffer.from(r.value.data), owner: r.value.owner })) { fresh = marketState(new PublicKey(mk), Buffer.from(r.value.data)); snap.slot = BigInt(r.context.slot); }
      else await sleep(400);
    }
    if (!fresh) { log(`WARNING could not re-read ${sym(mk)} after the mode-0 liquidation: its other liquidations wait for the next tick`); return rest.filter((y) => y.eval.market !== mk && !y.eval.siblings.some((sb) => sb.market === mk)); }
    snap.markets.set(mk, fresh);
    const { keep, dropped } = replanAfterLiquidation(rest, mk, snap.markets, snap.pfls, policy, snap.slot + 1n);
    for (const d of dropped) log(`REPLAN after the mode-0 liquidation on ${sym(mk)}: ${sideName(d.eval.side)} ${d.eval.rawBasis} of ${d.eval.portfolio} is not liquidated in this tick (${d.decision.reason}${d.decision.detail ? `: ${d.decision.detail}` : ""})`);
    return keep;
  }

  async function doRefreshes(list: PlannedRefresh[], snap: Snapshot): Promise<void> {
    const byMkt = new Map<string, PlannedRefresh[]>();
    for (const r of list) { if (isBlocked(`ref:${r.eval.portfolio}:${r.eval.legIndex}`)) continue; (byMkt.get(r.eval.market) ?? byMkt.set(r.eval.market, []).get(r.eval.market)!).push(r); }
    for (const [mk, rs] of byMkt) {
      const m = snap.markets.get(mk)!;
      const fronted = m.insFronted > 0n;
      for (let i = 0; i < rs.length; i += refreshBatch) {
        let batch = rs.slice(i, i + refreshBatch);
        const desc = (b: PlannedRefresh[]) => `${sym(mk)} ${b.map((r) => `${short(r.eval.portfolio)} ${sideName(r.eval.side)} loss $${U(r.loss)} [${r.trigger}] last refreshed ${snap.slot - r.eval.lastRefreshSlot} slots ago${r.gain !== undefined ? ` — OUR OWN winner: gain $${U(r.gain)} to its capital${r.fronted ? `, $${U(r.fronted)} of it FRONTED by insurance (a sibling leg is near maintenance)` : " from the realized pool (nothing fronted)"}` : ""}`).join("; ")}${fronted ? ` | market insFronted $${U(m.insFronted)}` : ""}`;
        const firewall = batch.some((r) => r.trigger === "firewall" || r.trigger === "own-near-mm");   // Change 4 refreshes (and a gain that keeps OUR OWN portfolio above maintenance) are as urgent as a liquidation: only the hard budget stops them
        if (!firewall && !refreshAllowed(1)) { stats.deferredBudget += batch.length; sayOnce(`budget:${mk}`, `budget: REFRESH DEFERRED (${batch.length} leg(s) on ${sym(mk)}): the refresh budget is used up (bucket below the ${reserveFrac} liquidation reserve) — ${ledger.line(solUsd)}`, 60_000); break; }   // this market only: urgent legs come first within a market, the next one may have some (#154)
        const build = (b: PlannedRefresh[]) => [...header(), ...b.map((r) => refreshLeg(P, { dex, market: new PublicKey(mk), portfolio: new PublicKey(r.eval.portfolio) }))];
        if (!payer) { log(`DRY would REFRESH ${desc(batch)} (not simulated: no key)`); continue; }
        let sim = await simulate(build(batch));
        if (sim.err && batch.length > 1) {   // one bad leg must not hold the others back: singles
          const good: PlannedRefresh[] = [];
          for (const r of batch) { const s1 = await simulate(build([r])); if (s1.err) { fail(`ref:${r.eval.portfolio}:${r.eval.legIndex}`, s1.err.slice(0, 120)); stats.refreshFailed++; log(`FAILED (simulation) REFRESH ${desc([r])}: ${s1.err.slice(0, 160)}`); } else good.push(r); }
          batch = good; if (!batch.length) continue;
          sim = await simulate(build(batch));
        }
        if (sim.err) { for (const r of batch) fail(`ref:${r.eval.portfolio}:${r.eval.legIndex}`, sim.err.slice(0, 120)); stats.refreshFailed += batch.length; stats.wantedFailed++; log(`FAILED (simulation) REFRESH ${desc(batch)}: ${sim.err.slice(0, 200)}`); continue; }
        if (!live) { log(`DRY would REFRESH ${desc(batch)} (simulation OK)`); continue; }
        try {
          const r = await send("refresh", build(batch));
          stats.refreshTxs++; stats.refreshLegs += batch.length;
          const repaid = batch.reduce((a, b) => a + b.eval.refresh.repaid, 0n);
          stats.repaid += repaid;
          for (const b of batch) backoff.delete(`ref:${b.eval.portfolio}:${b.eval.legIndex}`);
          log(`REFRESHED ${desc(batch)} | settled loss $${U(batch.reduce((a, b) => a + b.loss, 0n))}, insFronted repaid (predicted) $${U(repaid)} | tx fee ${r.fee} lamports | ${r.sig}`);
        } catch (err) { for (const b of batch) fail(`ref:${b.eval.portfolio}:${b.eval.legIndex}`, errText(err).slice(0, 120)); stats.refreshFailed += batch.length; stats.wantedFailed++; log(`FAILED REFRESH ${desc(batch)}: ${errText(err).slice(0, 300)}`); }
      }
    }
  }

  /** v2: report (always) and, with WINDDOWN_CLOSE=on, finish a manifest market's wind-down. Returns true when it sent. */
  async function doWindDown(snap0: Snapshot): Promise<boolean> {
    let snap = snap0, sentAny = false, budget = maxWindDown;
    for (const t of targets) {
      const mk = t.key.toBase58();
      for (let round = 0; round < 4 && !stopping; round++) {
        const m = snap.markets.get(mk)!;
        const cur = snap.slot + 1n;
        if (m.status === STATUS.ACTIVE && m.buffer <= bufferMin)
          sayOnce(`buffer:${t.symbol}`, `ALARM ${t.symbol} is ACTIVE with a bad-debt buffer of $${U(m.buffer)}${m.buffer === 0n ? " (EMPTY)" : ` (<= BUFFER_MIN_USD $${U(bufferMin)})`}: a bankruptcy whose bad debt reaches the buffer puts the market into WINDDOWN in the liquidation itself; the market then stops for good (anyone can refill it: op 24 DepositBuffer)`, 300_000, `${m.buffer}`);
        if (m.status === STATUS.RESOLVED) {
          // a wound-down market's pending gains are paid ONLY by ClaimResolved (permissionless); the last claim also
          // runs the resolve sweep. Report the open claims; with WINDDOWN_CLOSE=on send them.
          const claims = planResolvedClaims(m, { resolvedNum: 0n, resolvedDen: 0n }, snap.pfls);
          if (!claims.length) break;
          const ma = (await getMany([t.key]))[0];
          if (!isMkt(ma)) break;
          const pm = parseMarket(ma!.data), todo = planResolvedClaims(m, pm, snap.pfls);
          sayOnce(`claims:${t.symbol}`, `${t.symbol} is RESOLVED at ${pm.resolvedNum} / ${pm.resolvedDen}: ${todo.length} leg slot(s) to claim, pending PnL $${U(todo.reduce((a, c) => a + c.posPnl, 0n))} -> pays $${U(todo.reduce((a, c) => a + c.pay, 0n))}${windDownClose === "on" ? "" : " — WINDDOWN_CLOSE=on lets this keeper send ClaimResolved (anyone can)"}`, 300_000, `${todo.length}`);
          if (windDownClose !== "on" || budget <= 0) break;
          let claimed = false;
          for (const c of todo) {
            if (budget <= 0 || stopping) break;
            const key = `claim:${t.symbol}:${c.portfolio}`, what = `CLAIM ${t.symbol} pending PnL $${U(c.posPnl)} of ${c.portfolio}`, predicted = `predicted: paid $${U(c.pay)} (resolved ratio ${pm.resolvedNum} / ${pm.resolvedDen}), slot freed`;
            if (isBlocked(key)) continue;
            const cix = claimResolved(P, { dex, market: t.key, portfolio: new PublicKey(c.portfolio) });
            if (!payer) { log(`DRY would WIND-DOWN ${what} | ${predicted} (not simulated: no key)`); continue; }
            const sim = await simulate([...header(), cix]);
            if (sim.err) { fail(key, sim.err.slice(0, 120)); stats.wantedFailed++; log(`FAILED (simulation) WIND-DOWN ${what}: ${sim.err.slice(0, 200)}`); continue; }
            if (!live) { log(`DRY would WIND-DOWN ${what} | ${predicted} (simulation OK)`); continue; }
            try {
              const r = await send("winddown", [...header(), cix]);
              budget--; sentAny = true; claimed = true; stats.windDown++;
              log(`WIND-DOWN ${what} | ${predicted} | tx fee ${r.fee} lamports | ${r.sig}`);
            } catch (err) { fail(key, errText(err).slice(0, 120)); stats.wantedFailed++; log(`FAILED WIND-DOWN ${what}: ${errText(err).slice(0, 300)}`); }
          }
          if (!claimed) break;
          lastDiscoverMs = 0; await sleep(1500); snap = await snapshot();
          continue;
        }
        if (m.status !== STATUS.WINDDOWN) break;
        const plan = planWindDown(m, snap.pfls);
        sayOnce(`wd:${t.symbol}`, `ALARM ${t.symbol} is in WINDDOWN (mark frozen at $${U(m.markPrice)}, buffer $${U(m.buffer)}, oi ${m.oiLong}/${m.oiShort} raw ${m.rawBasisLong}/${m.rawBasisShort}): ${plan.detail}${windDownClose === "on" ? "" : " — WINDDOWN_CLOSE=on lets this keeper send it"}`, 120_000, `${plan.phase}:${plan.closes.length}:${plan.realizes.length}`);
        if (windDownClose !== "on" || plan.phase === "incomplete" || budget <= 0) break;
        const market = new PublicKey(mk);
        type Job = { what: string; ixs: TransactionInstruction[]; predicted: string };
        const jobs: Job[] = [];
        if (plan.phase === "close") {
          const sm = cloneMkt(m), pmap = new Map(snap.pfls.map((p) => [p.key, clonePfl(p)]));
          for (const c of plan.closes) {
            const sp = pmap.get(c.portfolio)!, leg = sp.legs.find((l) => l.index === c.legIndex)!;
            const eq0 = sp.capital + sp.totalLockedMm;
            // a close that leaves a shortfall needs the portfolio's OTHER open legs refreshed in the
            // same transaction and their markets trailing the Op 13 (122 otherwise). The long form is sent whenever
            // there are such legs and they can be refreshed.
            const srcP = snap.pfls.find((p) => p.key === c.portfolio)!;
            const others = srcP.legs.filter((l) => l.index !== c.legIndex && l.side !== SIDE.FLAT && l.rawBasis > 0n);
            let pre: TransactionInstruction[] = [], trailing: PublicKey[] = [], form = "";
            let bundle: ReturnType<typeof simWindDownCloseBundle> | null = null;
            if (others.length) {
              const b = simWindDownCloseBundle(srcP, c.legIndex, snap.markets, cur);
              if (!b.blocked) {
                bundle = b;
                const pk = new PublicKey(c.portfolio);
                pre = b.siblings.map((s) => (s.kind === "probe" ? refreshLegProbe : refreshLeg)(P, { dex, market: new PublicKey(s.market), portfolio: pk }));
                trailing = b.siblings.map((s) => new PublicKey(s.market));
                form = `; with ${b.siblings.length} other leg(s) refreshed first${b.siblings.some((s) => s.kind === "probe") ? " (bankrupt probe)" : ""}${b.needsSiblings ? " — required: the close leaves a shortfall" : ""}`;
              } else form = `; other legs NOT refreshed (${b.blocked})${b.needsSiblings ? " — the close leaves a shortfall and will fail 122" : ""}`;
            }
            // the shared clones follow the tick's closes (side totals); with other legs refreshed first the numbers of
            // THIS close come from the bundle simulation (the siblings' settlements change what the portfolio can pay)
            const r0 = simWindDownCloseLeg(sm, sp, leg, cur), r = bundle ? bundle.close : r0;
            if (bundle) { sp.capital = bundle.portfolio.capital; sp.totalLockedMm = bundle.portfolio.totalLockedMm; }
            jobs.push({ what: `CLOSE ${t.symbol} ${sideName(c.side)} ${c.rawBasis} of ${c.portfolio} (unsettled PnL ${c.pnl < 0n ? "-" : ""}$${U(c.pnl < 0n ? -c.pnl : c.pnl)}${c.badDebt > 0n ? `, BANKRUPT by $${U(c.badDebt)}${bundle && bundle.close.settle.shortfall !== c.badDebt ? ` alone, $${U(bundle.close.settle.shortfall)} after its other legs are settled` : ""}` : ""}${form})`,
              ixs: [...pre, clearDeadLeg(P, { dex, market, portfolio: new PublicKey(c.portfolio), otherMarkets: trailing })],
              predicted: r.ok ? `predicted: side oi -${r.oiClosed} -> oi ${sm.oiLong}/${sm.oiShort} raw ${sm.rawBasisLong}/${sm.rawBasisShort}, portfolio equity $${U(eq0)} -> $${U(sp.capital + sp.totalLockedMm)}, bad debt $${U(r.settle.shortfall)} (buffer pays $${U(r.settle.bufferPaid)}), pending PnL $${U(leg.posPnl)}` : `predicted FAILURE ${r.err}` });
          }
        } else { const rr = resolveRatio(m); jobs.push({ what: `RESOLVE ${t.symbol}`, ixs: [resolveMarket(P, { dex, market })], predicted: `predicted: status RESOLVED, unpaid front $${U(m.insFronted)} written off, pending PnL $${U(m.totalPosPnl)} claimable at ${rr.resolvedNum} / ${rr.resolvedDen} (${plan.realizes.length} known slot(s): ClaimResolved follows)` }); }
        let progressed = false;
        for (const j of jobs) {
          if (budget <= 0 || stopping) break;
          const key = `wd:${j.what}`;
          if (isBlocked(key)) continue;
          if (!payer) { log(`DRY would WIND-DOWN ${j.what} | ${j.predicted} (not simulated: no key)`); continue; }
          const sim = await simulate([...header(), ...j.ixs]);
          if (sim.err) { fail(key, sim.err.slice(0, 120)); stats.wantedFailed++; log(`FAILED (simulation) WIND-DOWN ${j.what}: ${sim.err.slice(0, 200)}`); continue; }
          if (!live) { log(`DRY would WIND-DOWN ${j.what} | ${j.predicted} (simulation OK)`); continue; }
          try {
            const r = await send("winddown", [...header(), ...j.ixs]);
            budget--; sentAny = true; progressed = true; stats.windDown++;
            log(`WIND-DOWN ${j.what} | ${j.predicted} | tx fee ${r.fee} lamports | ${r.sig}`);
          } catch (err) { fail(key, errText(err).slice(0, 120)); stats.wantedFailed++; log(`FAILED WIND-DOWN ${j.what}: ${errText(err).slice(0, 300)}`); }
        }
        if (!progressed) break;
        lastDiscoverMs = 0;            // a leg slot is freed by its close: look again
        await sleep(1500);             // let the RPC's account index catch up with what was just confirmed
        snap = await snapshot();
      }
    }
    return sentAny;
  }

  /** What the takeover portfolios hold: report it (they are on the exclude list, so nothing else looks at them) and,
   *  with UNLOAD=on, hand it to the market's OracleAmm. Returns true when it sent something. */
  async function doUnload(snap: Snapshot): Promise<boolean> {
    let sent = false, held = 0;
    for (const lp0 of snap.liqPfls) {
      const eq = lp0.capital + lp0.totalLockedMm;
      if (!liqEquity0.has(lp0.key)) liqEquity0.set(lp0.key, eq);
      const evals = evaluatePortfolio(lp0, snap.markets, snap.slot + 1n);
      for (const leg of lp0.legs) {
        const sk = `${lp0.key}:${leg.market}`;
        if (leg.side === SIDE.FLAT || leg.rawBasis === 0n) { stuck.delete(sk); continue; }
        const m = snap.markets.get(leg.market);
        if (!m) continue;
        held++;
        const ev = evals.find((x) => x.legIndex === leg.index);
        const own = ev ? `eq $${U(ev.liq.eq)} vs MM $${U(ev.liq.mm)}${ev.liq.liquidatable ? " — BELOW maintenance margin: anybody can take it over, and past its margin the market's buffer pays" : ""}` : "";
        const what = `${sym(leg.market)} ${sideName(leg.side)} ${leg.rawBasis} in takeover portfolio ${short(lp0.key)} (notional $${U(ev?.notional ?? 0n)}, unsettled PnL $${U(ev?.pnl ?? 0n)}, ${own}; portfolio equity $${U(eq)}, $${U(liqEquity0.get(lp0.key)!)} at start)`;
        if (ev?.liq.liquidatable) sayOnce(`heldrisk:${sk}`, `ALARM the takeover portfolio's own leg is at risk: ${what}`, 60_000, "risk");
        const amm = ammOf.get(leg.market);
        if (!unloadOn || !amm) { sayOnce(`held:${sk}`, `HOLDING ${what}: ${unloadOn ? "no OracleAmm is configured for this market" : "UNLOAD=off"}`, 300_000, `${leg.rawBasis}`); continue; }
        if (m.status !== STATUS.ACTIVE) { stuck.set(sk, "market not ACTIVE"); sayOnce(`held:${sk}`, `ALARM HOLDING ${what}: the market is not ACTIVE, nothing can be traded`, 300_000, `${leg.rawBasis}`); continue; }
        if (!payer) { log(`DRY would UNLOAD ${what} (not simulated: no key)`); continue; }
        const [cInfo, lInfo] = await conn.getMultipleAccountsInfo([amm.ctx, amm.lp], "confirmed");
        if (!cInfo || !lInfo) { stuck.set(sk, "ctx / LP not found"); sayOnce(`held:${sk}`, `ALARM HOLDING ${what}: the OracleAmm ctx or its LP portfolio does not exist`, 300_000); continue; }
        const ammCtx = parseOracleAmmCtx(Buffer.from(cInfo.data));
        const slotCfg = ammCtx.slots.find((x) => x.marketId === m.marketId);
        if (!slotCfg) { stuck.set(sk, "market not in the ctx"); sayOnce(`held:${sk}`, `ALARM HOLDING ${what}: the market is not in the OracleAmm ctx's allowlist`, 300_000); continue; }
        const lpS = portfolioState(amm.lp, Buffer.from(lInfo.data)), lpLeg = lpS.legs.find((l) => l.marketId === m.marketId && l.side !== SIDE.FLAT);
        // The matcher's two limits on a fill that grows its inventory (OracleAmmMatcher.lean :950-960): maxInvQty (602) and
        // the market's share of the LP's equity (603). It REJECTS a fill over either one, so the fill is cut to the room.
        // Its inputs, as it will see them: inventory = the LP leg's rawBasis, equity = capital + totalLockedMm after the
        // RefreshLeg that precedes the trade, price = max(mark, feed).
        const cur = snap.slot + 1n;
        const lpC = clonePfl(lpS);
        for (const l of lpC.legs) { const om = l.side === SIDE.FLAT ? undefined : snap.markets.get(l.market); if (om) simSettleLeg(cloneMkt(om), lpC, l, cur, false); }
        let feedP = 0n;
        try {
          const fInfo = await conn.getAccountInfo(slotCfg.feedAccount, "confirmed");
          if (fInfo) feedP = readOracleFeed(slotCfg.feedType, Buffer.from(fInfo.data), slotCfg.maxFeedAge, { slot: cur, unixTs: BigInt(Math.floor(Date.now() / 1000)) }, slotCfg.pinFeedId ? { feedId: slotCfg.feedId } : undefined).price;
        } catch { /* a stale or unreadable feed: the simulation below names it (300 / 304) */ }
        const refPrice = feedP > m.markPrice ? feedP : m.markPrice;
        const lpEq = lpC.capital + lpC.totalLockedMm;
        const util = { lpEquity: (lpEq * (10_000n - unloadUtilMarginBps)) / 10_000n, maxUtilBps: ammCtx.maxUtilBps, allowedCount: ammCtx.allowedCount, refPrice };
        // #133.1: the leg's on-chain close cap on v2 (not the effective quantity through the stored adl factor), and one
        // fill per tick on a side with an ADL haircut (the cap left after a fill is not cap - fill there)
        const ownQty = unloadOwnQty(m, leg), fillsMax = unloadFillsPerTick(m, leg.side, lpLeg?.side ?? SIDE.FLAT, unloadMaxFills);
        const plan = planUnload({ side: leg.side, qty: ownQty, lpSide: lpLeg?.side ?? SIDE.FLAT, lpQty: lpLeg ? legClosableQty(m, lpLeg) : 0n, lpRawQty: lpLeg?.rawBasis ?? 0n,
          maxFillQty: slotCfg.maxFillQty, maxInvQty: slotCfg.maxInvQty, markPrice: m.markPrice, slippageBps: unloadSlippageBps, maxFills: fillsMax, util,
          // 9db4c10: an inventory-INCREASING unload also has to fit the matcher's entry cap (609); same equity margin as `util`
          imCap: { lpEquity: util.lpEquity, lpTotalIm: lpC.totalIm, imBps: slotCfg.imBps, minMm: slotCfg.minMm, refPrice } });
        const limits = `cap ${slotCfg.maxInvQty}, utilisation limit ${plan.invLimit < slotCfg.maxInvQty ? plan.invLimit : "above the cap"} (${ammCtx.maxUtilBps} bps of LP equity $${U(lpEq)} over ${ammCtx.allowedCount} market(s) at $${U(refPrice)})`;
        let done = 0n, why = plan.fills.length ? "" : plan.note;
        const others = lp0.legs.filter((l) => l.side !== SIDE.FLAT && l.market !== leg.market).map((l) => new PublicKey(l.market));
        for (const f of plan.fills) {
          if (stopping) break;
          let q = f.qty, cut = false;
          const descOf = (n: bigint) => `mode ${f.mode} ${f.takerIsLong === (f.mode === 1) ? "sell" : "buy"} ${n} of ${sym(leg.market)} (limit $${U(f.limitPrice)}, mark $${U(m.markPrice)}; AMM ${lpLeg ? `${sideName(lpLeg.side)} ${lpLeg.rawBasis}` : "flat"} at the start, ${limits}, fill cap ${slotCfg.maxFillQty})`;
          let ixs: TransactionInstruction[] = [], sim: { err: string | null; logs: string[] } = { err: null, logs: [] }, buildErr = "";
          for (let tries = 0; ; tries++) {
            try {
              ixs = [...header(), ...await oracleAmmTradeFresh(conn, P, { dex, takerPortfolio: new PublicKey(lp0.key), taker: payer.publicKey, lpPortfolio: amm.lp, matcherProgram: amm.matcher, matcherCtx: amm.ctx,
                leg: { market: new PublicKey(leg.market), mode: f.mode, takerIsLong: f.takerIsLong, maxQty: q, limitPrice: f.limitPrice }, otherLegMarkets: others })];
            } catch (err) { buildErr = errText(err).slice(0, 120); break; }
            sim = await simulate(ixs, unloadCu);
            const c = sim.err ? customCode(new Error(sim.err)) : null;
            // the limit moved between the read and this simulation (the mark, the LP's equity): a smaller fill still fits
            if ((c === 602 || c === 603 || c === 609) && f.mode === 4 && tries < 4 && q > 1n) {
              log(`UNLOAD ${descOf(q)} is over the AMM's ${c === 603 ? "utilisation limit (603)" : "inventory cap (602)"} at the state it would land on: trying ${q / 2n}`);
              q /= 2n; cut = true; continue;
            }
            break;
          }
          if (buildErr) { why = buildErr; break; }
          const desc = descOf(q);
          if (sim.err) {
            const c = customCode(new Error(sim.err));
            why = c === 604 ? "604: outside the matcher band (the mark lags the feed)" : c === 300 ? "300: the AMM's price account is older than its maxFeedAge" : c === 130 ? "130: the fill price is beyond the limit"
              : c === 603 ? "603: the AMM's utilisation limit (its share of the LP's equity) is reached" : c === 602 ? "602: the AMM's inventory cap is reached" : c === 600 ? "600: the AMM is paused (or holds opposite inventory on a market with an ADL haircut)"
              : c === 125 || c === 121 ? `${c}: no opposite AMM inventory to close against` : sim.err.slice(0, 100);
            log(`UNLOAD not possible now: ${desc}: ${sim.err.slice(0, 160)}`);
            break;
          }
          if (!live) { log(`DRY would UNLOAD ${desc} (simulation OK)`); done += q; if (cut) break; continue; }
          try {
            const r = await send("unload", ixs, unloadCu);
            sent = true; done += q; stats.unloadFills++; stats.unloadQty += q;
            log(`UNLOADED ${desc}${cut ? ` [fill cut from ${f.qty} to the AMM's limit]` : ""} | tx fee ${r.fee} lamports | ${r.sig}`);
          } catch (err) { why = errText(err).slice(0, 120); stats.unloadFailed++; log(`FAILED UNLOAD ${desc}: ${errText(err).slice(0, 240)}`); break; }
          if (cut) { why = "the AMM's limit was reached at the landing state (the fill was cut)"; break; }   // the later fills were planned on the room that is gone
        }
        const rest = ownQty - done;
        if (rest <= 0n) { stuck.delete(sk); continue; }
        const reason = why || plan.note;
        if (plan.left === rest && plan.fills.length >= fillsMax && !why) { stuck.delete(sk); continue; }   // only the per-tick cap: goes on next tick
        stuck.set(sk, reason.slice(0, 80));
        sayOnce(`held:${sk}`, `ALARM HOLDING ${rest} of ${what}: ${reason}${whenStuck === "stop" ? " — no further slice on this market into this portfolio until it is unloaded" : ""}`, 120_000, reason.replace(/\d+/g, "#"));
      }
    }
    stats.held = held;
    return sent;
  }

  /** The keeper's own capital, on a tick that sent no liquidation and no unload (the balances are then at rest and the
   *  slice loop is not held up): ALARMs (low free takeover capital, low SOL, an unusable takeover portfolio), the
   *  liquidation fees back from the fee token account into the takeover portfolio, and — TOPUP_FROM_FUNDER only — a
   *  refill from the funder. The plan is src/lean/liquidator.ts planCapital. */
  async function doCapital(snap: Snapshot): Promise<void> {
    if (snap.slot <= capHoldSlot || Date.now() < capHoldMs) return;
    const plan = planCapital(
      { owner: ownerPk ? ownerPk.toBase58() : null, dex: dex.toBase58(), feeBalance: snap.feeBalance, solLamports: live || liqPortfolios.length ? snap.solLamports : null,
        configured: liqPortfolios.map((k) => k.toBase58()), portfolios: snap.liqPfls, funderBalance: snap.funderBalance },
      { recycleKeep, recycleMin, takeoverMin, solMin: BigInt(Math.round(liqSolMin * 1e9)), recycle: recycleOn, topup: topupOn ? { target: topupTarget, funderKeep, room: topupRoom(topupMaxDay, topups, Date.now()) } : null });
    capState.alarms = plan.alarms.map((x) => x.kind); capState.rows = plan.rows; capState.feeBalance = snap.feeBalance;
    const title = { sol: "LOW SOL", capital: "LOW TAKEOVER CAPITAL", portfolio: "TAKEOVER PORTFOLIO UNUSABLE", funder: "TOP-UP IMPOSSIBLE" } as const;
    for (const x of plan.alarms) sayOnce(`cap:${x.kind}:${x.portfolio ?? ""}`, `ALARM ${title[x.kind]}: ${x.detail}`, 300_000, x.detail.replace(/\d+/g, "#"));
    const jobs: { kind: "recycle" | "topup"; portfolio: string; amount: bigint }[] = [];
    if (plan.recycle) jobs.push({ kind: "recycle", ...plan.recycle });
    if (plan.topup) jobs.push({ kind: "topup", ...plan.topup });
    for (const j of jobs) {
      if (stopping) break;
      const src = j.kind === "recycle" ? ata : funderAta, srcBal = j.kind === "recycle" ? snap.feeBalance : snap.funderBalance, signer = j.kind === "recycle" ? payer : funder;
      const row = plan.rows.find((r) => r.portfolio === j.portfolio)!, before = snap.liqPfls.find((p) => p.key === j.portfolio)!;
      const what = j.kind === "recycle"
        ? `RECYCLE $${U(j.amount)} of liquidation fees from the liquidator's token account ${src} (balance $${U(srcBal ?? 0n)}, RECYCLE_KEEP_USD $${U(recycleKeep)}) into takeover portfolio ${j.portfolio} (capital $${U(before.capital)}, free $${U(row.free)}, ${row.held} held leg(s))`
        : `TOP UP takeover portfolio ${j.portfolio} (free capital $${U(row.free)} < TAKEOVER_MIN_USD $${U(takeoverMin)}) with $${U(j.amount)} from the funder's token account ${src} (balance $${U(srcBal ?? 0n)}; target $${U(topupTarget)}, $${U(topupRoom(topupMaxDay, topups, Date.now()))} left of today's cap)`;
      if (isBlocked(j.kind)) { sayOnce(j.kind, `BLOCKED ${what}: backing off after ${backoff.get(j.kind)!.fails} failure(s): ${backoff.get(j.kind)!.why}`); continue; }
      if (!payer || !signer || !src) { sayOnce(`${j.kind}:dry`, `DRY would ${what} (not simulated: no key)`, 60_000, `${j.amount}`); continue; }
      const ixs = [...header(), depositCollateral(P, V, { portfolio: new PublicKey(j.portfolio), depositor: signer.publicKey, sourceToken: src, amount: j.amount })];
      const sim = await simulate(ixs);
      if (sim.err) { fail(j.kind, sim.err.slice(0, 120)); stats.wantedFailed++; log(`FAILED (simulation) ${what}: ${sim.err.slice(0, 200)} | ${sim.logs.slice(-3).join(" | ").slice(0, 300)}`); continue; }
      if (!live) { sayOnce(`${j.kind}:dry`, `DRY would ${what} (simulation OK)`, 60_000, `${j.amount}`); continue; }
      try {
        const r = await send(j.kind, ixs, cuLimit, j.kind === "topup" ? [funder!] : []);
        backoff.delete(j.kind);
        if (j.kind === "recycle") { stats.recycleTxs++; stats.recycled += j.amount; }
        else {
          stats.topupTxs++; stats.toppedUp += j.amount;
          topups = [...topups.filter((x) => x.ms > Date.now() - 86_400_000), { ms: Date.now(), amount: j.amount }];
          try { fs.mkdirSync(budgetDir, { recursive: true }); fs.writeFileSync(topupFile, JSON.stringify(topups.map((x) => ({ ms: x.ms, amount: x.amount.toString() })))); }
          catch (err) { log(`WARNING could not write ${topupFile} (${errText(err).slice(0, 100)}): the 24 h top-up cap is in memory only`); }
        }
        // read back what the deposit did (the transaction's own token delta, the portfolio and the token account as they are now)
        let after = "";
        try {
          const [pa, ta] = await getMany([new PublicKey(j.portfolio), src]);
          const p2 = isPfl(pa) ? portfolioState(j.portfolio, pa!.data) : null, t2 = tokenAmount(ta);
          after = ` | token account $${U(srcBal ?? 0n)} -> $${t2 === null ? "?" : U(t2)}, takeover portfolio capital $${U(before.capital)} -> $${p2 ? U(p2.capital) : "?"} (equity $${U(before.capital + before.totalLockedMm)} -> $${p2 ? U(p2.capital + p2.totalLockedMm) : "?"})`;
        } catch { /* the deposit landed; only the read-back is lost */ }
        const td = r.tokenDelta(src);
        log(`${j.kind === "recycle" ? "RECYCLED" : "TOPPED UP"}: ${what} | on-chain token delta ${td === null ? "?" : `${td < 0n ? "-" : ""}$${U(td < 0n ? -td : td)}`}${after} | tx fee ${r.fee} lamports | ${r.sig}`);
        capHoldSlot = BigInt(await conn.getSlot("confirmed").catch(() => Number(snap.slot))); capHoldMs = Date.now() + 1_500;
      } catch (err) { fail(j.kind, errText(err).slice(0, 120)); stats.wantedFailed++; log(`FAILED ${what}: ${errText(err).slice(0, 300)}`); }
    }
  }

  function writeHealth(code: number, extra: Record<string, unknown>) {
    try {
      const tmp = `${healthFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ updatedMs: Date.now(), code, pid: process.pid, live, cluster, ...extra }));
      fs.renameSync(tmp, healthFile);
    } catch { /* never let the health file kill the keeper */ }
  }
  function statsLine(): string {
    const blocked = [...backoff.values()].filter((b) => b.untilMs > Date.now()).length;
    return `stats: ${stats.ticks} ticks (${stats.tickErrors} failed) | portfolios scanned ${stats.portfolios} (${stats.legs} open legs) | at-risk ${stats.atRisk} (skipped by policy ${stats.skipped}, blocked ${blocked}) | ` +
      `refreshes ${stats.refreshLegs} legs in ${stats.refreshTxs} txs (${stats.refreshFailed} failed, insFronted repaid $${U(stats.repaid)}) | liquidations ${stats.liquidations} (${stats.liqFailed} failed) | slices ${stats.slices} (at-risk legs out of reach right now: ${stats.unserved}), unload fills ${stats.unloadFills} (${stats.unloadQty} units, ${stats.unloadFailed} failed), held legs ${stats.held}${liqPortfolios.length ? ` | takeover capital ${capState.rows.map((r) => `${short(r.portfolio)} free $${U(r.free)} of equity $${U(r.equity)}`).join(", ") || "?"}, fee ATA $${capState.feeBalance === null ? "?" : U(capState.feeBalance)}, recycled $${U(stats.recycled)} in ${stats.recycleTxs} txs${topupOn ? `, topped up $${U(stats.toppedUp)} in ${stats.topupTxs} txs` : ""}` : ""} | wind-down txs ${stats.windDown}, dead legs cleared ${stats.deadCleared} | fees earned $${U(stats.feesEarned)} | ` +
      `SOL spent ${(stats.lamports / 1e9).toFixed(6)}${lastBalance === null ? "" : ` (balance ${(lastBalance / 1e9).toFixed(5)})`} | deferred by budget ${stats.deferredBudget} | ${ledger.line(solUsd)}`;
  }

  async function tick(): Promise<void> {
    const snap = await snapshot();
    const curSlot = snap.slot + 1n;   // the transaction lands in a later slot than the one we read
    const evals: LegEval[] = [];
    for (const p of snap.pfls) evals.push(...evaluatePortfolio(p, snap.markets, curSlot, targetSet));
    // which markets need a price push for a liquidation (the keepers with PUSH_ON_DEMAND=1 read it; no file = they push)
    if (live) try {
      const now = Date.now(), prices = new Map<string, bigint>();
      for (const k of targetSet) { const p = readPrice(demandPath, k, now); if (p !== null) prices.set(k, p); }
      const need = priceDemand(snap.pfls, snap.markets, prices, curSlot, { targets: targetSet }, snap.liqPfls);
      for (const k of targetSet) writeDemand(demandPath, k, { want: need.has(k), why: need.get(k)?.why ?? "", urgent: need.get(k)?.urgent ?? false }, now);
    } catch (e) { sayOnce("demand", `WARNING cannot work out the price demand (the keepers push as usual): ${errText(e).slice(0, 160)}`); }
    const plan = planTick(evals, snap.markets, policy, (x) => canServe(x, snap), (e) => !isBlocked(`ref:${e.portfolio}:${e.legIndex}`));
    stats.portfolios = snap.pfls.length; stats.legs = plan.legs; stats.atRisk = plan.atRisk; stats.skipped = plan.skipped.length; stats.unserved = 0;
    for (const t of targets) {
      const m = snap.markets.get(t.key.toBase58())!;
      const age = snap.slot > m.lastOracleSlot ? snap.slot - m.lastOracleSlot : 0n;
      if (m.status === STATUS.ACTIVE && age > m.maxStaleness) sayOnce(`stale:${t.symbol}`, `ALARM ${t.symbol} oracle is STALE (${age} > ${m.maxStaleness} slots): Liquidate is impossible on it until the oracle is pushed (RefreshLeg still works)`, 120_000);
      if (m.insFronted > 0n) sayOnce(`fronted:${t.symbol}`, `${t.symbol}: insFronted $${U(m.insFronted)} of insurance $${U(m.insurance + m.insFronted)} is fronted to winners (realizedPool $${U(m.realizedPool)}, totalPosPnl $${U(m.totalPosPnl)})`, 300_000, "fronted");
    }
    for (const s of plan.skipped) {
      const e = s.eval;
      sayOnce(`skip:${e.portfolio}:${e.legIndex}`, `SKIP [${s.decision.reason}] ${sym(e.market)} ${sideName(e.side)} ${e.rawBasis} of ${e.portfolio} (notional $${U(e.notional)}, eq $${U(e.liq.eq)} vs MM $${U(e.liq.mm)}): ${s.decision.detail}`, 600_000, s.decision.reason);
    }
    const wantSend = plan.liquidations.length + plan.refreshes.length > 0;
    if (wantSend && live && Date.now() - lastSendMs < minIntervalMs) { await doWindDown(snap); return; }
    // MIN_INTERVAL between two sending ticks (the wind-down report is not held back)
    tookOver = false;
    // a "stuck" mark must not outlive its leg (it may have left some other way: taken over by somebody, closed by hand)
    for (const k of [...stuck.keys()]) { const [pk, mk] = k.split(":"); const lp = snap.liqPfls.find((p) => p.key === pk); if (!lp || !lp.legs.some((l) => l.market === mk && l.side !== SIDE.FLAT && l.rawBasis > 0n)) stuck.delete(k); }
    let todo = plan.liquidations.slice(), liqLanded = false, unloadSent = false;
    while (todo.length && !stopping) {
      const x = todo.shift()!;
      const landed = await doLiquidation(x, snap);
      if (landed !== null) liqLanded = true;
      if (landed === 0 && todo.length) todo = await replanRest(todo, x.eval.market, snap);
    }
    for (const x of plan.unserved) await doLiquidation(x, snap, true);   // ALARM + health 1, never a send
    if (!stopping && plan.refreshes.length) await doRefreshes(plan.refreshes, snap);
    // unload in the SAME tick as the takeover (the capital is free again for the next slice); otherwise retry what is held
    if (!stopping && (tookOver || snap.liqPfls.some((p) => p.legs.some((l) => l.side !== SIDE.FLAT)))) {
      let s2 = snap;
      if (tookOver) { await sleep(1200); s2 = await snapshot(); }
      unloadSent = await doUnload(s2);
    } else for (const p of snap.liqPfls) if (!liqEquity0.has(p.key)) liqEquity0.set(p.key, p.capital + p.totalLockedMm);
    if (snap.solLamports !== null) lastBalance = Number(snap.solLamports);
    // fees back into the takeover portfolio + the capital alarms — on a tick that moved nothing (a landed slice is
    // recycled by the NEXT quiet tick; a victim that stays unserved does not hold this back: nothing landed)
    if (!stopping && !liqLanded && !unloadSent) await doCapital(snap);
    if (!stopping) await doDeadLegs(snap);
    if (!stopping) await doWindDown(snap);
  }

  try {
    for (;;) {
      const t0 = Date.now();
      try {
        await tick();
        stats.ticks++; stats.consecutiveErrors = 0;
      } catch (e) {
        stats.ticks++; stats.tickErrors++; stats.consecutiveErrors++;
        log(`WARNING tick failed (${stats.consecutiveErrors} in a row): ${errText(e).slice(0, 240)}`);
        if (once) throw e;
      }
      const blocked = [...backoff.values()].filter((b) => b.untilMs > Date.now()).length;
      if (payer && (Date.now() - lastStatsMs >= statsMs || once || lastBalance === null)) lastBalance = await conn.getBalance(payer.publicKey, "confirmed").catch(() => lastBalance);
      const code = stats.consecutiveErrors >= 3 ? 2 : capState.alarms.length > 0 || blocked > 0 || stats.unserved > 0 || stats.deferredBudget > 0 && stats.atRisk > 0 ? 1 : 0;
      writeHealth(code, { ticks: stats.ticks, portfolios: stats.portfolios, legs: stats.legs, atRisk: stats.atRisk, blocked, liquidations: stats.liquidations, refreshLegs: stats.refreshLegs,
        feesEarned: stats.feesEarned.toString(), lamportsSpent: stats.lamports, balanceLamports: lastBalance, consecutiveErrors: stats.consecutiveErrors,
        // the keeper's own capital (quote atoms as strings): `alarms` non-empty = degraded (sol / capital / portfolio / funder)
        capital: { alarms: capState.alarms, solMinLamports: Math.round(liqSolMin * 1e9), feeToken: capState.feeBalance === null ? null : capState.feeBalance.toString(), takeoverMin: takeoverMin.toString(),
          takeover: capState.rows.map((r) => ({ portfolio: r.portfolio, equity: r.equity.toString(), free: r.free.toString(), held: r.held, usable: r.usable })), recycled: stats.recycled.toString(), toppedUp: stats.toppedUp.toString() } });
      if (Date.now() - lastStatsMs >= statsMs || once) {
        lastStatsMs = Date.now();
        log(statsLine());
      }
      if (once || stopping) break;
      await sleep(Math.max(250, pollMs - (Date.now() - t0)));
      if (stopping) break;
    }
  } finally {
    ledger.flush(true);
    release();
  }
  if (once && stats.wantedFailed > 0) process.exit(4);
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((e) => { console.error(`${ts()} FATAL ${errText(e).slice(0, 600)}`); process.exit(1); });
