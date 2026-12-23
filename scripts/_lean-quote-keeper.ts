/** Price-watching oracle QUOTE KEEPER (long-running), one process per market. It polls the price off-chain every ~2 s
 *  and pushes the market's oracle only when needed:
 *    - |price - mark| >= THRESHOLD_BPS (capped steps, back to back for big moves), or
 *    - liveness: oracle age >= HEARTBEAT_FRACTION x maxStaleness (so the market never goes stale while we are healthy), or
 *    - FEED-AGE (ORACLE_SOURCE=pyth): the on-chain Pyth price account is about to become too old for the OracleAmm.
 *  Logic lives in src/lean/{quote-trigger,spot-source,quote-keeper,pyth-keeper}.ts; this file is config, lock, signals.
 *
 *  Usage:  npx tsx scripts/_lean-quote-keeper.ts [--dry | --live] [--spot-file <json>]      (default --dry: no transactions)
 *          npx tsx scripts/_lean-quote-keeper.ts --health     exit 0 ok / 1 age > 0.8 x maxStaleness / 2 oracle stale / 3 keeper blind (RPC down) or not reporting
 *  Started by scripts/lean-r5-keepers-start.sh (cron) through scripts/lean-quote-keeper-run.sh.
 *  ONE INSTANCE PER MARKET: LEAN_SYMBOL (default BTC) selects manifest.markets[SYMBOL] and the matching Coinbase /
 *  Kraken pair; lock + health files are per market, so a BTC and an ETH keeper run side by side.
 *  Env:    LEAN_SYMBOL (default BTC), LEAN_MANIFEST (default: the live round's manifest of this checkout)
 *          ORACLE_KEYPAIR (default ~/.config/solana/lean-mainnet-r4-oracle.json), FUNDER_KEYPAIR (default ~/.config/solana/id.json)
 *          FEE_PAYER=oracle  -> the ORACLE_KEYPAIR key pays the fees (fund it first; below FEE_PAYER_MIN_SOL, default
 *                              0.03, the keeper falls back to the funder with an ALARM). With ORACLE_SOURCE=pyth it pays
 *                              the Pyth post + crank (2 txs x 1 signature) and fronts the scratch account's rent
 *                              (~0.01 SOL, returned by the same push).
 *          LEAN_RPC_URL (default mainnet Helius, key read from ~/.helius; never printed)
 *          THRESHOLD_BPS=10 POLL_MS=2000 MIN_INTERVAL_MS=10000 MAX_PUSHES_PER_HOUR=120 HEARTBEAT_FRACTION=0.4 STATS_MS=300000
 *          AGREE_BPS=30 SINGLE_SOURCE_MAX_GAP_BPS=30 JUMP_BPS=50 MAX_MARK_GAP_BPS=1500 HOLD_DRIFT_BPS=100 MAX_HOLD_MS=600000
 *          HALF_SPREAD_BPS (optional: warns when the threshold is above 0.75 x the AMM half-spread)
 *          LOCK_FILE, HEALTH_FILE (default $TMPDIR/lean-quote-keeper-<market>.{lock,health.json})
 *  ORACLE_SOURCE=pyth (what the live markets need: their oracle authority is the adapter PDA): the price is the REAL
 *          Pyth price (Hermes; key from PYTH_KEY_FILE, default ~/.pyth, sent as a Bearer header and never printed),
 *          used only while Coinbase/Kraken agree with it within PYTH_DISAGREE_BPS (default 50) — otherwise the keeper
 *          REFUSES to post or crank and logs an ALARM. A push is [post the Hermes update on-chain with FULL
 *          verification into our persistent Pyth price-feed account, oracle_adapter Crank] = 2 transactions (1 when
 *          the on-chain feed is still fresh), as long as the market's on-chain oracleAuth is the adapter PDA from
 *          manifest pythOracle.markets[SYMBOL]. The adapter computes the funding itself (inside the market's cap).
 *          PYTH_REUSE_BPS=2 PYTH_MAX_UPDATE_AGE_MS=8000 HERMES_URL PYTH_SEED_TAG (scratch-account tag: two keeper sets
 *          that share a fee payer and a feed must differ)
 *          PYTH_PREFLIGHT_WAIT_MS=2000: the pusher preflights every transaction itself with minContextSlot = the slot of its
 *          own last confirmed transaction (an RPC node that has not seen tx 1 yet must not simulate tx 2: Pyth receiver
 *          6013 WrongVaaOwner / 6002 InvalidPriceUpdate, see src/lean/pyth-keeper.ts); after this long without a node at
 *          that slot the transaction is sent without preflight. PYTH_FULL_LOGS=1 logs the COMPLETE simulation logs of a
 *          failed preflight (the ERROR line keeps the first 240 characters).
 *          FEED_MAX_AGE_S=30 FEED_AGE_LEAD_S=10: the FEED-AGE trigger. The Pyth price-feed account is also what the
 *          OracleAmm reads, and the matcher rejects every fill (300) once it is older than the ctx's maxFeedAge. In a flat
 *          market no gap push posts, so the keeper posts (forced post + crank, 2 transactions) as soon as the account is
 *          FEED_MAX_AGE_S - FEED_AGE_LEAD_S seconds old — regardless of THRESHOLD_BPS, MIN_INTERVAL_MS and the hourly
 *          brake. With the budget governor these posts are reserved like the liveness pushes and are sent while the move
 *          pushes are already off; they stop (ALARM) only when the bucket is EMPTY. FEED_MAX_AGE_S=0 turns it off.
 *  ORACLE_SOURCE unset / "exchanges": a market whose oracle authority is an operator key — Coinbase + Kraken spot,
 *          cross-checked, pushed with UpdateOracle signed by ORACLE_KEYPAIR.
 *  BUDGET_SOL_PER_DAY=<sol> turns on the BUDGET GOVERNOR (src/lean/spend-budget.ts): ONE hard budget per rolling 24 h
 *          shared by every keeper using the same BUDGET_DIR (default ~/.cache/lean-keeper-budget/<program id>), measured
 *          from the transactions' actual fees. When spend runs ahead THRESHOLD_BPS is multiplied by up to
 *          BUDGET_MAX_MULT (default 4); with the budget exhausted only liveness pushes and feed-age posts are sent.
 *          BUDGET_BURST_FRAC=0.15, SOL_USD=71 (display only).
 *  PUSH_ON_DEMAND=1 (src/lean/price-demand.ts): push only for liveness (use HEARTBEAT_FRACTION=0.5 for two pushes per
 *          maxStaleness) and while the liquidator says that a liquidation needs this market's price. Traders who need a
 *          fresh price put the Pyth post + adapter Crank in front of their own trade. Without a word from the
 *          liquidator for 60 s the keeper pushes as without this mode. The mark is far from the price on purpose here, so
 *          the "price too far from the mark" check is off (MAX_MARK_GAP_BPS 1000000); it would stop the liveness pushes too. DEMAND_DIR: where the two processes meet.
 *          DEMAND_MAX_GAP_BPS=200: push anyway once the mark is further than this from the price, until half of it is left (0 = off).
 *  --spot-file: TEST HOOK. Replaces the real exchange sources with a JSON file {"coinbase": 59500.1, "kraken": null, ...}
 *          re-read every poll. Refused with --live unless the RPC is devnet. */
import { errText } from "../src/lean/mask.js";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  QuoteKeeper, maskSecrets, coinbaseSource, krakenSource, backoffSource, assertDevnet, spotSanityBand, SPOT_PAIRS,
  DEFAULT_KEEPER_CONFIG, DEFAULT_SPOT_GUARD, DEFAULT_FEED_MAX_AGE_S, DEFAULT_FEED_AGE_LEAD_S, type SpotSource,
  pythCheckedSource, PythAdapterPusher, DEFAULT_PYTH_DISAGREE_BPS, DEFAULT_PYTH_SHARD_ID, type PythCheckedSource,
  SpendLedger, FeeSettler, DEFAULT_BUDGET_CONFIG, LAMPORTS_PER_SIGNATURE, parseMarket, MARKET_SIZE,
  assertCluster, manifestCluster, assertManifestAbi, demandDir, readDemand, writePrice,
} from "../src/lean/index.js";
import { detectLeanCode, liveManifestPath } from "./_lean-lib.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const HOME = process.env.HOME ?? os.homedir();
const argv = process.argv.slice(2);
const flag = (f: string) => argv.includes(f);
const argOf = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const ts = () => new Date().toISOString();
const log = (l: string) => console.log(`${ts()} ${maskSecrets(l)}`);
function envNum(name: string, def: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return def;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < min || v > max) throw new Error(`${name} must be a number in [${min}, ${max}], got "${raw}"`);
  return v;
}
const loadKp = (p: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p, "utf8"))));

// ---------------------------------------------------------------- single-instance lock (O_EXCL + stale-pid detection)
function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
  // pid exists; guard against pid reuse where /proc is available: the holder must look like a keeper process
  try { return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("quote-keeper"); } catch { return true; }
}
export function acquireLock(file: string): () => void {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
      fs.writeSync(fd, `${process.pid}\n`);
      fs.closeSync(fd);
      return () => { try { if (fs.readFileSync(file, "utf8").trim() === String(process.pid)) fs.unlinkSync(file); } catch { /* already gone */ } };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let holder = NaN;
      try { holder = Number(fs.readFileSync(file, "utf8").trim()); } catch { continue; } // vanished between open and read: retry
      if (pidAlive(holder)) throw new Error(`another quote keeper is running (pid ${holder}, lock ${file})`);
      log(`removing stale lock ${file} (pid ${holder} is gone)`);
      try { fs.unlinkSync(file); } catch { /* raced with another starter: the O_EXCL retry decides */ }
    }
  }
  throw new Error(`could not acquire lock ${file}`);
}

async function main() {
  const maniPath = process.env.LEAN_MANIFEST ?? liveManifestPath(REPO);
  const mani = JSON.parse(fs.readFileSync(maniPath, "utf8"));
  const symbol = (process.env.LEAN_SYMBOL ?? "BTC").toUpperCase();
  const entry = mani.markets?.[symbol] ?? null;
  // a market key that is not itself an asset names its
  // asset in markets[KEY].spotSymbol: the exchange pair and the sanity band are the asset's, everything else is per key
  const spotSymbol = String(entry?.spotSymbol ?? symbol).toUpperCase();
  if (!SPOT_PAIRS[spotSymbol]) throw new Error(`LEAN_SYMBOL=${symbol} is not supported (${Object.keys(SPOT_PAIRS).join(", ")}; or a manifest market with spotSymbol)`);
  if (!entry?.market) throw new Error(`manifest ${maniPath} has no market for LEAN_SYMBOL=${symbol}`);
  const market = new PublicKey(entry.market);
  const oracleAuth: string | undefined = entry.oracleAuth ?? mani.oracleAuth;
  const programId = new PublicKey(mani.percolator);
  const base = path.join(os.tmpdir(), `lean-quote-keeper-${market.toBase58()}`);
  const lockFile = process.env.LOCK_FILE ?? `${base}.lock`;
  const healthFile = process.env.HEALTH_FILE ?? `${base}.health.json`;

  if (flag("--health")) {
    let code = 3, note = "no health file";
    try {
      const h = JSON.parse(fs.readFileSync(healthFile, "utf8"));
      const ageMs = Date.now() - Number(h.updatedMs);
      if (ageMs <= 30_000) { code = Number(h.code) || 0; note = JSON.stringify(h); } else note = `health file is ${Math.round(ageMs / 1000)}s old (daemon not running?)`;
    } catch { /* missing/corrupt -> 3 */ }
    console.log(`health ${code}: ${note}`);
    process.exit(code);
  }

  const live = flag("--live");
  if (live && flag("--dry")) throw new Error("pass either --dry or --live");
  const rpc = process.env.LEAN_RPC_URL ?? `https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
  const conn = new Connection(rpc, "confirmed");
  // A manifest must never be run against the other cluster or the other ABI's accounts (as in _lean-liquidator.ts):
  // checked by genesis hash and account size before any key is loaded, in --dry too. A manifest without a cluster
  // stamp is a mainnet one (every devnet manifest is stamped by its setup script).
  const cluster = manifestCluster(mani) ?? "mainnet";
  await assertCluster(conn, cluster);
  {
    const keys = [market, ...(mani.dex ? [new PublicKey(mani.dex)] : [])];
    const [mInfo, dInfo] = await conn.getMultipleAccountsInfo(keys, "confirmed");
    if (!mInfo) throw new Error(`market ${market.toBase58()} (${symbol}) does not exist on ${cluster}`);
    if (!mInfo.owner.equals(programId)) throw new Error(`market ${market.toBase58()} is owned by ${mInfo.owner.toBase58()}, not by the manifest's percolator ${programId.toBase58()}`);
    if (mInfo.data.length !== MARKET_SIZE) throw new Error(`the ${symbol} market account is ${mInfo.data.length} B, not ${MARKET_SIZE} B: not a market of the ABI this client speaks`);
    if (mani.dex) { if (!dInfo) throw new Error(`dex ${mani.dex} does not exist on ${cluster}`); assertManifestAbi(mani, dInfo.data.length); }
  }

  const oraclePath = process.env.ORACLE_KEYPAIR ?? `${HOME}/.config/solana/lean-mainnet-r4-oracle.json`;
  const funderPath = process.env.FUNDER_KEYPAIR ?? `${HOME}/.config/solana/id.json`;
  let oracle: Keypair | null = null, funder: Keypair | null = null;
  if (live) {
    oracle = loadKp(oraclePath);
    funder = process.env.FEE_PAYER === "oracle" ? oracle : loadKp(funderPath);
    if (process.env.FEE_PAYER === "oracle") {
      // an unfunded oracle key would fail every write (the AMM would close): fall back to the funder, loudly
      const min = envNum("FEE_PAYER_MIN_SOL", 0.03, 0, 1_000);
      const bal = await conn.getBalance(oracle.publicKey, "confirmed").catch(() => null);
      if (bal === null || bal < min * 1e9) {
        log(`ALARM FEE_PAYER=oracle but the oracle key ${oracle.publicKey.toBase58()} holds ${bal === null ? "?" : (bal / 1e9).toFixed(5)} SOL < ${min}: falling back to the FUNDER as fee payer (2 signatures per feed write). Fund the oracle key and restart.`);
        funder = loadKp(funderPath);
      } else log(`fee payer = the oracle key ${oracle.publicKey.toBase58()} (${(bal / 1e9).toFixed(5)} SOL)`);
    }
  }
  else { try { oracle = loadKp(oraclePath); } catch { /* dry run works without the key */ } }
  // A deployment whose markets are Pyth-fed FROM BIRTH (v2 runbook) records the adapter PDA as oracleAuth: there is no operator
  // oracle key at all, ORACLE_KEYPAIR is then only an (optional) fee payer and cannot be compared with it.
  const bornPyth = !!oracleAuth && oracleAuth === mani.pythOracle?.markets?.[symbol]?.oracleAuthPda;
  if (oracle && oracleAuth && !bornPyth && oracle.publicKey.toBase58() !== oracleAuth) {
    throw new Error(`ORACLE_KEYPAIR pubkey ${oracle.publicKey.toBase58()} != manifest oracleAuth ${oracleAuth}`);
  }

  const cfg = {
    live,
    thresholdBps: envNum("THRESHOLD_BPS", DEFAULT_KEEPER_CONFIG.thresholdBps, 0.01, 2_000),
    pollMs: envNum("POLL_MS", DEFAULT_KEEPER_CONFIG.pollMs, 200, 60_000),
    fastPollMs: envNum("FAST_POLL_MS", DEFAULT_KEEPER_CONFIG.fastPollMs, 100, 5_000),
    minIntervalMs: envNum("MIN_INTERVAL_MS", DEFAULT_KEEPER_CONFIG.minIntervalMs, 0, 3_600_000),
    maxPushesPerHour: envNum("MAX_PUSHES_PER_HOUR", DEFAULT_KEEPER_CONFIG.maxPushesPerHour, 1, 9_000),
    heartbeatFraction: envNum("HEARTBEAT_FRACTION", DEFAULT_KEEPER_CONFIG.heartbeatFraction, 0.01, 0.79),
    statsMs: envNum("STATS_MS", DEFAULT_KEEPER_CONFIG.statsMs, 1_000, 86_400_000),
    confirmTimeoutMs: envNum("CONFIRM_TIMEOUT_MS", DEFAULT_KEEPER_CONFIG.confirmTimeoutMs, 1_000, 60_000),
    rpcTimeoutMs: envNum("RPC_TIMEOUT_MS", DEFAULT_KEEPER_CONFIG.rpcTimeoutMs, 500, 30_000),
    feedMaxAgeS: envNum("FEED_MAX_AGE_S", DEFAULT_FEED_MAX_AGE_S, 0, 300),
    feedAgeLeadS: envNum("FEED_AGE_LEAD_S", DEFAULT_FEED_AGE_LEAD_S, 0, 120),
    guard: {
      agreeBps: envNum("AGREE_BPS", DEFAULT_SPOT_GUARD.agreeBps, 1, 1_000),
      singleSourceMaxGapBps: envNum("SINGLE_SOURCE_MAX_GAP_BPS", DEFAULT_SPOT_GUARD.singleSourceMaxGapBps, 0, 1_000),
      jumpBps: envNum("JUMP_BPS", DEFAULT_SPOT_GUARD.jumpBps, 1, 10_000),
      maxMarkGapBps: envNum("MAX_MARK_GAP_BPS", process.env.PUSH_ON_DEMAND === "1" ? 1_000_000 : DEFAULT_SPOT_GUARD.maxMarkGapBps, 1, 1_000_000),
      holdDriftBps: envNum("HOLD_DRIFT_BPS", DEFAULT_SPOT_GUARD.holdDriftBps, 0, 10_000),
      maxHoldMs: envNum("MAX_HOLD_MS", DEFAULT_SPOT_GUARD.maxHoldMs, 0, 86_400_000),
      ...(spotSymbol === "BTC" ? {} : spotSanityBand(spotSymbol)),   // per-symbol plausibility band (BTC keeps its historical defaults)
    },
  };
  // ---- BUDGET GOVERNOR (opt-in): one hard lamport budget per rolling 24 h shared by all keepers of this deployment
  const solUsd = envNum("SOL_USD", 71, 0.01, 1e6);
  let ledger: SpendLedger | null = null, settler: FeeSettler | null = null;
  if (process.env.BUDGET_SOL_PER_DAY) {
    ledger = new SpendLedger({ dir: process.env.BUDGET_DIR ?? `${HOME}/.cache/lean-keeper-budget/${programId.toBase58()}`, id: symbol, memoryOnly: !live, log,
      config: { budgetLamports: Math.round(envNum("BUDGET_SOL_PER_DAY", 0.14, 0.0001, 1_000) * 1e9), burstFrac: envNum("BUDGET_BURST_FRAC", DEFAULT_BUDGET_CONFIG.burstFrac, 0.01, 0.9), maxMult: envNum("BUDGET_MAX_MULT", DEFAULT_BUDGET_CONFIG.maxMult, 1, 100) } });
    if (live) settler = new FeeSettler({ conn, ledger });
  }
  // hardStop = the bucket is EMPTY (the 24 h budget itself is used up, not just the move share): the feed-age pushes stop too
  const governor = ledger ? () => { const b = ledger!.snapshot(); return { multiplier: b.multiplier, exhausted: b.exhausted, hardStop: b.tokens <= 0 }; } : undefined;
  /** charge one SENT transaction (estimate now, measured fee once it is confirmed) */
  const spent = (kind: string, sig: string, signatures: number, atMs: number) => {
    if (!ledger) return;
    ledger.charge(kind, signatures * LAMPORTS_PER_SIGNATURE, 1, atMs);
    settler?.add(sig, kind, signatures * LAMPORTS_PER_SIGNATURE, atMs);
  };
  // ---- ORACLE_SOURCE=pyth: real Pyth price through the oracle_adapter (see header)
  const oracleSource = (process.env.ORACLE_SOURCE ?? "").toLowerCase();
  if (oracleSource !== "" && oracleSource !== "exchanges" && oracleSource !== "pyth") throw new Error(`ORACLE_SOURCE must be unset, "exchanges" or "pyth", got "${process.env.ORACLE_SOURCE}"`);
  const usePyth = oracleSource === "pyth";
  const pythEntry = mani.pythOracle?.markets?.[symbol];
  if (!usePyth && pythEntry?.rotatedAt && !pythEntry?.rolledBackAt) log(`WARNING the manifest says ${symbol}'s oracleAuth was rotated to the Pyth adapter PDA ${pythEntry.oracleAuthPda}: this keeper (ORACLE_SOURCE unset) cannot push — start it with ORACLE_SOURCE=pyth`);
  let pusher: PythAdapterPusher | null = null;
  if (usePyth) {
    if (!pythEntry?.adapterCfg || !pythEntry?.feedId || !mani.oracleAdapter) throw new Error(`ORACLE_SOURCE=pyth: manifest ${maniPath} has no pythOracle.markets.${symbol} (the deploy runbook scripts/lean-v2-deploy.ts writes it)`);
    // which adapter build is deployed (by code hash; an in-place upgrade needs no manifest edit): only the PREDICTED
    // funding of a crank depends on the code — the adapter computes the funding itself
    log(`oracle adapter: ${(await detectLeanCode(conn, "oracle_adapter", new PublicKey(mani.oracleAdapter))).label}`);
    pusher = new PythAdapterPusher({ conn, payer: funder, adapterProgram: new PublicKey(mani.oracleAdapter), adapterCfg: new PublicKey(pythEntry.adapterCfg), percolator: programId, market,
      // two keeper sets that share a fee payer AND a Pyth feed (two markets of one asset) must not share the
      // encoded-VAA scratch account: PYTH_SEED_TAG (default "pv")
      ...(process.env.PYTH_SEED_TAG ? { seedTag: process.env.PYTH_SEED_TAG } : {}),
      feedId: String(pythEntry.feedId), shardId: Number(mani.pythOracle.shardId ?? DEFAULT_PYTH_SHARD_ID), treasuryId: mani.pythOracle.treasuryId === undefined ? undefined : Number(mani.pythOracle.treasuryId),
      source: { latest: () => pythSrc?.latest() ?? null }, reuseBps: envNum("PYTH_REUSE_BPS", 2, 0, 100), maxUpdateAgeMs: envNum("PYTH_MAX_UPDATE_AGE_MS", 8_000, 500, 60_000),
      confirmTimeoutMs: Math.max(12_000, cfg.confirmTimeoutMs), rpcTimeoutMs: cfg.rpcTimeoutMs, log,
      priorityMicroLamports: envNum("PRIORITY_MICROLAMPORTS", 0, 0, 2_000_000),
      preflightWaitMs: envNum("PYTH_PREFLIGHT_WAIT_MS", 2_000, 0, 10_000), fullLogs: process.env.PYTH_FULL_LOGS === "1",
      onTx: (t) => spent("mark-pyth", t.sig, t.signatures, t.atMs) });
    const ac = await pusher.init();
    if (pythEntry.oracleAuthPda && pythEntry.oracleAuthPda !== pusher.authority.toBase58()) throw new Error(`manifest pythOracle.markets.${symbol}.oracleAuthPda ${pythEntry.oracleAuthPda} != derived ${pusher.authority.toBase58()}`);
    log(cfg.feedMaxAgeS > 0 ? `FEED-AGE trigger ON: a Pyth update is posted once the price account is ${Math.max(1, cfg.feedMaxAgeS - cfg.feedAgeLeadS)}s old (FEED_MAX_AGE_S ${cfg.feedMaxAgeS} - FEED_AGE_LEAD_S ${cfg.feedAgeLeadS}), whatever the mark gap; stopped only by an EMPTY spend budget` : "FEED-AGE trigger OFF (FEED_MAX_AGE_S=0): in a flat market the price account ages until the next gap push");
    log(`ORACLE_SOURCE=pyth: feed ${String(pythEntry.feedId).slice(0, 12)}… price-feed account ${pusher.feedAccount.toBase58()} adapter cfg ${pythEntry.adapterCfg} (maxFeedAge ${ac.maxFeedAge}s, maxConf ${ac.maxConfBps} bps) PDA ${pusher.authority.toBase58()}`);
    // the cross-check against the exchanges happens INSIDE the pyth source, so the guard's single-source gap rule is lifted
    cfg.guard.singleSourceMaxGapBps = cfg.guard.maxMarkGapBps;
  }
  let pythSrc: PythCheckedSource | null = null;

  const half = process.env.HALF_SPREAD_BPS ? envNum("HALF_SPREAD_BPS", 0, 0.01, 10_000) : null;
  if (half !== null && cfg.thresholdBps > 0.75 * half) log(`WARNING THRESHOLD_BPS ${cfg.thresholdBps} > 0.75 x half-spread ${half}: stale-quote arbitrage becomes likely; use ${(0.5 * half).toFixed(1)}-${(0.75 * half).toFixed(1)} bps`);

  const onError = (name: string, err: string, retryInMs: number) => log(`WARNING source ${name} failed: ${err} (retry in ${Math.round(retryInMs / 1000)}s)`);
  let sources: SpotSource[];
  const spotFile = argOf("--spot-file");
  if (spotFile) {
    if (live) await assertDevnet(conn); // scripted prices may only ever sign on devnet
    log(`WARNING TEST HOOK: spot prices come from ${spotFile}, NOT from the exchanges`);
    const read = (name: string) => backoffSource(name, async () => {
      const p = JSON.parse(fs.readFileSync(spotFile, "utf8"))[name];
      if (typeof p !== "number") throw new Error("down (scripted)");
      return { price: p, tsMs: Date.now(), fetchedMs: Date.now() };
    }, { baseMs: 500, maxMs: 500, onError });
    sources = [read("coinbase"), read("kraken")];
  } else {
    const minFetchMs = Math.min(1_000, cfg.pollMs);
    sources = [coinbaseSource({ onError, minFetchMs, symbol: spotSymbol }), krakenSource({ onError, minFetchMs, symbol: spotSymbol })];
  }

  if (usePyth) {
    let key: string | undefined;
    try { key = fs.readFileSync(process.env.PYTH_KEY_FILE ?? `${HOME}/.pyth`, "utf8").replace(/\s/g, "") || undefined; } catch { key = undefined; }
    if (!key) log("WARNING no Pyth key file (PYTH_KEY_FILE, default ~/.pyth): using the public Hermes endpoint without a key");
    pythSrc = pythCheckedSource({ feedId: String(pythEntry.feedId), hermes: { apiKey: key, url: process.env.HERMES_URL, timeoutMs: cfg.rpcTimeoutMs }, exchanges: sources,
      maxDisagreeBps: envNum("PYTH_DISAGREE_BPS", DEFAULT_PYTH_DISAGREE_BPS, 1, 1_000), maxConfBps: pusher!.cfg!.maxConfBps, minFetchMs: Math.min(1_000, cfg.pollMs), log });
    sources = [pythSrc];
  }

  const release = acquireLock(lockFile);
  if (ledger) {
    // reserve the liveness pushes before any move push
    let liveness = 0;
    try { const mk = parseMarket(Buffer.from((await conn.getAccountInfo(market, "confirmed"))!.data)); liveness = (86_400_000 / (Math.max(1, Number(mk.maxStaleness) * cfg.heartbeatFraction) * 400)) * 3 * LAMPORTS_PER_SIGNATURE; } catch { /* no reserve if the market cannot be read */ }
    // FEED-AGE posts of a flat market are reserved too (one post = 2 transactions, 1 signature each when the payer is the only signer)
    const agePerDay = usePyth && cfg.feedMaxAgeS > 0 ? (86_400 / Math.max(1, cfg.feedMaxAgeS - cfg.feedAgeLeadS)) * 2 * (LAMPORTS_PER_SIGNATURE + Math.ceil(envNum("PRIORITY_MICROLAMPORTS", 0, 0, 2_000_000) * 0.2)) : 0;
    ledger.setMandatory(Math.round(liveness + agePerDay));
    log(`budget governor ON (Pyth-only, no Custom feed): ${ledger.line(solUsd)}; mandatory (liveness pushes ${(liveness / 1e9).toFixed(5)} + feed-age posts of a flat market ${(agePerDay / 1e9).toFixed(5)}) ${((liveness + agePerDay) / 1e9).toFixed(5)} SOL/day for this keeper`);
  }
  let lastFeedStats = Date.now();
  const extraStats = () => {
    if (live && funder) void conn.getBalance(funder.publicKey, "confirmed").then((bal) => {
      const perDay = ledger ? ledger.cfg.budgetLamports : 0.14e9, days = bal / perDay;
      log(`${days < 2 ? "ALARM " : ""}heartbeat: fee payer ${funder!.publicKey.toBase58().slice(0, 8)}… balance ${(bal / 1e9).toFixed(5)} SOL = ${days.toFixed(1)} days of the ${(perDay / 1e9).toFixed(2)} SOL/day budget${days < 2 ? " — TOP IT UP (writes fail and the AMM closes when it runs dry)" : ""}`);
    }).catch(() => undefined);
    if (ledger) log(`heartbeat: ${ledger.line(solUsd)}${settler ? `; ${settler.line()}` : ""}`);
  };
  const afterTick = async (_i: any) => {
    // periodic stats, fee-payer low-SOL ALARM and ledger flush
    if (Date.now() - lastFeedStats >= cfg.statsMs) { lastFeedStats = Date.now(); if (pusher) log(`heartbeat: ${pusher.costLine()}; pyth source ${JSON.stringify(pythSrc?.stats)}`); extraStats(); ledger?.flush(true); }
  };
  if (pusher && live) await pusher.sweep().catch((e) => log(`WARNING could not sweep the Pyth scratch account: ${errText(e).slice(0, 160)}`));
  if (process.env.PUSH_ON_DEMAND === "1" && !usePyth) throw new Error("PUSH_ON_DEMAND=1 needs ORACLE_SOURCE=pyth (its price is cross-checked with the exchanges, not with the mark)");
  // PUSH_ON_DEMAND=1: liveness pushes only, and full pushing while the liquidator asks for this market's price
  const onDemand = process.env.PUSH_ON_DEMAND === "1" ? (() => {
    const dir = process.env.DEMAND_DIR ?? demandDir(HOME, programId.toBase58()), mk = market.toBase58();
    const demandMaxGapBps = envNum("DEMAND_MAX_GAP_BPS", 200, 0, 10_000);
    log(`PUSH_ON_DEMAND: liveness pushes only (oracle age ${(cfg.heartbeatFraction * 100).toFixed(0)}% of maxStaleness) and pushes while a liquidation needs the price or the mark is more than ${demandMaxGapBps || "(off)"} bps away; files in ${dir}`);
    return { demandMaxGapBps, demand: () => readDemand(dir, mk, Date.now()), onSpot: (p: bigint, ms: number) => { if (live) writePrice(dir, mk, p, ms); } };
  })() : {};
  const keeper = new QuoteKeeper({ conn, programId, market, oracle, funder, sources, afterTick, adapter: pusher ?? undefined, config: cfg, log,
    governor, ...onDemand, onTx: (t) => spent("mark-oracle", t.sig, t.signatures, t.atMs) });
  const ac = new AbortController();
  let lastHealthWrite = 0, lastCode = -1;
  const writeHealth = (force = false) => {
    const h = keeper.health(), now = Date.now();
    if (!force && h.code === lastCode && now - lastHealthWrite < 10_000) return;
    lastCode = h.code; lastHealthWrite = now;
    try {
      fs.writeFileSync(`${healthFile}.tmp`, JSON.stringify({ ...h, pid: process.pid, updatedMs: now, live, pushesTotal: keeper.stats.pushesTotal, maxAgeFraction: keeper.stats.maxAgeFraction }));
      fs.renameSync(`${healthFile}.tmp`, healthFile);
    } catch (e) { log(`WARNING cannot write health file: ${maskSecrets(e).slice(0, 100)}`); }
  };
  let stopping = false;
  const stop = (sig: string) => { if (stopping) return; stopping = true; log(`${sig} received: shutting down`); ac.abort(); };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("exit", release);

  log(`symbol ${symbol} market ${market.toBase58()}`);
  log(`manifest ${maniPath} program ${programId.toBase58()} oracle ${oracle ? oracle.publicKey.toBase58() : `${oracleAuth ?? "?"} (key not loaded)`} lock ${lockFile} health ${healthFile}`);
  try {
    await keeper.run(ac.signal, () => writeHealth());
  } finally {
    if (settler) await settler.drain(envNum("SETTLE_DRAIN_MS", 20_000, 0, 600_000)).catch(() => undefined);
    if (ledger) { ledger.flush(true); log(`final: ${ledger.line(solUsd)}${settler ? `; ${settler.line()}` : ""}`); }
    if (pusher) {
      log(`final: ${pusher.costLine()}; pyth source ${JSON.stringify(pythSrc?.stats)}`);
      if (live) await pusher.sweep().catch(() => undefined);
    }
    writeHealth(true);
    release();
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("_lean-quote-keeper.ts")) {
  main().then(() => process.exit(0), (e) => { console.error(`${ts()} FATAL ${maskSecrets(String((e as Error)?.message ?? e)).slice(0, 300)}`); process.exit(1); });
}
