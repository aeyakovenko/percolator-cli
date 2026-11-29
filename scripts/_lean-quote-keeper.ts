/** Price-watching oracle QUOTE KEEPER (long-running). Polls spot off-chain every ~2 s (Coinbase Exchange +
 *  Kraken, cross-checked) and pushes the operator oracle (UpdateOracle) only when needed:
 *    - |spot - mark| >= THRESHOLD_BPS (snap to spot; ramp-free capped steps, back to back for big moves), or
 *    - liveness: oracle age >= HEARTBEAT_FRACTION x maxStaleness (so the AMM never goes stale while we are healthy).
 *  Logic lives in src/lean/{quote-trigger,spot-source,quote-keeper}.ts; this file is config, lock, signals.
 *
 *  Usage:  npx tsx scripts/_lean-quote-keeper.ts [--dry | --live] [--spot-file <json>]      (default --dry: no transactions)
 *          npx tsx scripts/_lean-quote-keeper.ts --health     exit 0 ok / 1 age > 0.8 x maxStaleness / 2 oracle stale / 3 keeper blind (RPC down) or not reporting
 *  ONE INSTANCE PER MARKET: LEAN_SYMBOL (default BTC = manifest.market, unchanged) selects manifest.markets[SYMBOL]
 *  (e.g. LEAN_SYMBOL=ETH) and the matching Coinbase/Kraken pair; lock + health files are per market, so a BTC and an
 *  ETH keeper run side by side. When the market entry has a Custom `ammFeed` (OracleAmm vault), every push also writes
 *  that feed in the SAME transaction (price = the trusted spot, signer = the same oracle key): no separate feed keeper.
 *  FEED-ONLY writes between pushes (on by default when the market has a Custom ammFeed; FEED_ONLY=0 turns them off):
 *  the feed is rewritten — feed-program transaction only, NO UpdateOracle — when the clamped spot is >= FEED_MOVE_BPS
 *  (default 3) from the feed price, or when the feed's age reaches FEED_HEARTBEAT_FRACTION (default 0.7) of the ctx's
 *  maxFeedAge for this market (manifest ammVault.markets[].maxFeedAge; FEED_MAX_AGE overrides). No fixed-interval
 *  writes. Move writes are braked at FEED_MAX_MOVES_PER_HOUR (default 900; heartbeats are never braked). The feed is
 *  written inside mark +/- (maxMove - FEED_BAND_FLOOR_BPS - 2) bps (manifest ammVault.feedBandFloorBps ?? minHalfSpreadBps).
 *  --health also reports the feed: code >= 1 while the feed is older than maxFeedAge (AMM closed) or 3+ writes failed in a row. Without a trusted spot nothing is written: the feed expires and the AMM fails closed. The heartbeat line
 *  reports writes/day and lamports/day.
 *  Env:    LEAN_SYMBOL (default BTC), LEAN_MANIFEST (default ~/percolator-cli/lean-mainnet-r4.json: fields market, percolator, oracleAuth, markets)
 *          ORACLE_KEYPAIR (default ~/.config/solana/lean-mainnet-r4-oracle.json), FUNDER_KEYPAIR (default ~/.config/solana/id.json)
 *          FEE_PAYER=oracle  -> the oracle key pays its own fee: 1 signature = 5000 lamports/push instead of 2 = 10000 (fund it first)
 *          LEAN_RPC_URL (default mainnet Helius, key read from ~/.helius; never printed)
 *          THRESHOLD_BPS=10 POLL_MS=2000 MIN_INTERVAL_MS=10000 MAX_PUSHES_PER_HOUR=120 HEARTBEAT_FRACTION=0.4 STATS_MS=300000
 *          AGREE_BPS=30 SINGLE_SOURCE_MAX_GAP_BPS=30 JUMP_BPS=50 MAX_MARK_GAP_BPS=1500 HOLD_DRIFT_BPS=100 MAX_HOLD_MS=600000
 *          HALF_SPREAD_BPS (optional: warns when the threshold is above 0.75 x the AMM half-spread)
 *          LOCK_FILE, HEALTH_FILE (default $TMPDIR/lean-quote-keeper-<market>.{lock,health.json})
 *  ORACLE_SOURCE=pyth (default unset = Coinbase+Kraken spot pushed with the operator key, unchanged): the price is the
 *          REAL Pyth price (Hermes; key from PYTH_KEY_FILE, default ~/.pyth, sent as a Bearer header and never printed),
 *          used only while Coinbase/Kraken agree with it within PYTH_DISAGREE_BPS (default 50) — otherwise the keeper
 *          REFUSES to post or crank and logs an ALARM. Same lazy policy (THRESHOLD_BPS move vs the mark / heartbeat at
 *          HEARTBEAT_FRACTION of maxStaleness). A push is [post the Hermes update on-chain with FULL verification into our
 *          persistent Pyth price-feed account, oracle_adapter Crank, AMM Custom feed write] = 2 transactions (1 when the
 *          on-chain feed is still fresh), as long as the market's on-chain oracleAuth is the adapter PDA from manifest
 *          pythOracle.markets[SYMBOL] (written by scripts/lean-mainnet-r4-pyth.ts). While oracleAuth is still the operator
 *          key (before the rotation / after a rollback) the same Pyth-sourced price is pushed with UpdateOracle: the keeper
 *          follows the rotation without a restart. The AMM Custom feed writes continue either way (signed by ORACLE_KEYPAIR).
 *          PYTH_REUSE_BPS=2 PYTH_MAX_UPDATE_AGE_MS=8000 HERMES_URL
 *  --spot-file: TEST HOOK. Replaces the real sources with a JSON file {"coinbase": 59500.1, "kraken": null, ...} re-read
 *          every poll. Refused with --live unless the RPC is devnet. */
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  QuoteKeeper, FeedWriter, DEFAULT_FEED_MOVE_BPS, DEFAULT_FEED_HEARTBEAT_FRACTION, DEFAULT_FEED_MAX_MOVES_PER_HOUR, maskSecrets, clampFeedToMark, coinbaseSource, krakenSource, backoffSource, assertDevnet, customFeedWrite, spotSanityBand, SPOT_PAIRS,
  DEFAULT_KEEPER_CONFIG, DEFAULT_SPOT_GUARD, type SpotSource,
  pythCheckedSource, PythAdapterPusher, DEFAULT_PYTH_DISAGREE_BPS, DEFAULT_PYTH_SHARD_ID, type PythCheckedSource,
} from "../src/lean/index.js";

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
  const maniPath = process.env.LEAN_MANIFEST ?? `${HOME}/percolator-cli/lean-mainnet-r4.json`;
  const mani = JSON.parse(fs.readFileSync(maniPath, "utf8"));
  const symbol = (process.env.LEAN_SYMBOL ?? "BTC").toUpperCase();
  if (!SPOT_PAIRS[symbol]) throw new Error(`LEAN_SYMBOL=${symbol} is not supported (${Object.keys(SPOT_PAIRS).join(", ")})`);
  const entry = mani.markets?.[symbol] ?? (symbol === "BTC" ? { market: mani.market } : null);
  if (!entry?.market) throw new Error(`manifest ${maniPath} has no market for LEAN_SYMBOL=${symbol}`);
  const market = new PublicKey(entry.market);
  const oracleAuth: string | undefined = entry.oracleAuth ?? mani.oracleAuth;
  const feed = entry.ammFeed?.kind === "custom" ? { account: new PublicKey(entry.ammFeed.account), program: new PublicKey(entry.ammFeed.program) } : null;
  const programId = new PublicKey(mani.percolator);
  // the feed is confined to mark +/- (maxMove - this - 2) bps; with a fee-on-top ctx the manifest carries floor + fee (feedBandFloorBps)
  // FEED_BAND_FLOOR_BPS overrides (e.g. to pre-arm a keeper before a migration that changes it); AMM_MIN_HALF_SPREAD_BPS is the legacy name
  const ammFloorBps = BigInt(process.env.FEED_BAND_FLOOR_BPS ?? mani.ammVault?.feedBandFloorBps ?? process.env.AMM_MIN_HALF_SPREAD_BPS ?? mani.ammVault?.minHalfSpreadBps ?? 20);
  const feedMaxMoveBps = BigInt(entry.maxMoveBps ?? mani.maxMoveBps ?? 100);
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

  const oraclePath = process.env.ORACLE_KEYPAIR ?? `${HOME}/.config/solana/lean-mainnet-r4-oracle.json`;
  const funderPath = process.env.FUNDER_KEYPAIR ?? `${HOME}/.config/solana/id.json`;
  let oracle: Keypair | null = null, funder: Keypair | null = null;
  if (live) { oracle = loadKp(oraclePath); funder = process.env.FEE_PAYER === "oracle" ? oracle : loadKp(funderPath); }
  else { try { oracle = loadKp(oraclePath); } catch { /* dry run works without the key */ } }
  if (oracle && oracleAuth && oracle.publicKey.toBase58() !== oracleAuth) {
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
    guard: {
      agreeBps: envNum("AGREE_BPS", DEFAULT_SPOT_GUARD.agreeBps, 1, 1_000),
      singleSourceMaxGapBps: envNum("SINGLE_SOURCE_MAX_GAP_BPS", DEFAULT_SPOT_GUARD.singleSourceMaxGapBps, 0, 1_000),
      jumpBps: envNum("JUMP_BPS", DEFAULT_SPOT_GUARD.jumpBps, 1, 10_000),
      maxMarkGapBps: envNum("MAX_MARK_GAP_BPS", DEFAULT_SPOT_GUARD.maxMarkGapBps, 1, 10_000),
      holdDriftBps: envNum("HOLD_DRIFT_BPS", DEFAULT_SPOT_GUARD.holdDriftBps, 0, 10_000),
      maxHoldMs: envNum("MAX_HOLD_MS", DEFAULT_SPOT_GUARD.maxHoldMs, 0, 86_400_000),
      ...(symbol === "BTC" ? {} : spotSanityBand(symbol)),   // per-symbol plausibility band (BTC keeps its historical defaults)
    },
  };
  // ---- ORACLE_SOURCE=pyth: real Pyth price through the oracle_adapter (see header)
  const oracleSource = (process.env.ORACLE_SOURCE ?? "").toLowerCase();
  if (oracleSource !== "" && oracleSource !== "exchanges" && oracleSource !== "pyth") throw new Error(`ORACLE_SOURCE must be unset, "exchanges" or "pyth", got "${process.env.ORACLE_SOURCE}"`);
  const usePyth = oracleSource === "pyth";
  const pythEntry = mani.pythOracle?.markets?.[symbol];
  if (!usePyth && pythEntry?.rotatedAt && !pythEntry?.rolledBackAt) log(`WARNING the manifest says ${symbol}'s oracleAuth was rotated to the Pyth adapter PDA ${pythEntry.oracleAuthPda}: this keeper (ORACLE_SOURCE unset) cannot push — start it with ORACLE_SOURCE=pyth`);
  let pusher: PythAdapterPusher | null = null;
  if (usePyth) {
    if (!pythEntry?.adapterCfg || !pythEntry?.feedId || !mani.oracleAdapter) throw new Error(`ORACLE_SOURCE=pyth: manifest ${maniPath} has no pythOracle.markets.${symbol} (run scripts/lean-mainnet-r4-pyth.ts first)`);
    pusher = new PythAdapterPusher({ conn, payer: funder, adapterProgram: new PublicKey(mani.oracleAdapter), adapterCfg: new PublicKey(pythEntry.adapterCfg), percolator: programId, market,
      feedId: String(pythEntry.feedId), shardId: Number(mani.pythOracle.shardId ?? DEFAULT_PYTH_SHARD_ID), treasuryId: mani.pythOracle.treasuryId === undefined ? undefined : Number(mani.pythOracle.treasuryId),
      source: { latest: () => pythSrc?.latest() ?? null }, reuseBps: envNum("PYTH_REUSE_BPS", 2, 0, 100), maxUpdateAgeMs: envNum("PYTH_MAX_UPDATE_AGE_MS", 8_000, 500, 60_000),
      confirmTimeoutMs: Math.max(12_000, cfg.confirmTimeoutMs), rpcTimeoutMs: cfg.rpcTimeoutMs, log });
    const ac = await pusher.init();
    if (pythEntry.oracleAuthPda && pythEntry.oracleAuthPda !== pusher.authority.toBase58()) throw new Error(`manifest pythOracle.markets.${symbol}.oracleAuthPda ${pythEntry.oracleAuthPda} != derived ${pusher.authority.toBase58()}`);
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
    sources = [coinbaseSource({ onError, minFetchMs, symbol }), krakenSource({ onError, minFetchMs, symbol })];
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
  const extraInstructions = feed && oracle
    ? (p: { price: bigint; spot: bigint; slot: bigint }) => [customFeedWrite(feed.program, { feed: feed.account, authority: oracle!.publicKey,
        price: clampFeedToMark(p.spot, p.price, feedMaxMoveBps, ammFloorBps), publishSlot: p.slot })]   // spot, kept inside the band around the PUSHED mark that preserves the AMM's minimum half-spread
    : undefined;
  // FEED-ONLY writer (move / heartbeat triggered) for the AMM feed between oracle pushes
  let feedWriter: FeedWriter | null = null;
  if (feed && oracle && process.env.FEED_ONLY !== "0") {
    const slotCfg = (mani.ammVault?.markets ?? []).find((x: any) => x.symbol === symbol || x.market === entry.market);
    const maxFeedAge = process.env.FEED_MAX_AGE ? BigInt(process.env.FEED_MAX_AGE) : slotCfg?.maxFeedAge !== undefined ? BigInt(slotCfg.maxFeedAge) : null;
    if (maxFeedAge === null) log("WARNING feed-only writes are OFF: the manifest has no ammVault.markets[].maxFeedAge for this market (set FEED_MAX_AGE)");
    else {
      feedWriter = new FeedWriter({ conn, feedProgram: feed.program, feed: feed.account, authority: oracle, payer: funder ?? oracle, maxFeedAge, floorBps: ammFloorBps, live,
        moveBps: envNum("FEED_MOVE_BPS", DEFAULT_FEED_MOVE_BPS, 0.01, 1_000), heartbeatFraction: envNum("FEED_HEARTBEAT_FRACTION", DEFAULT_FEED_HEARTBEAT_FRACTION, 0.05, 0.95),
        maxMovesPerHour: envNum("FEED_MAX_MOVES_PER_HOUR", DEFAULT_FEED_MAX_MOVES_PER_HOUR, 1, 100_000), log });
      log(`feed-only writes ON: move >= ${envNum("FEED_MOVE_BPS", DEFAULT_FEED_MOVE_BPS, 0.01, 1_000)} bps, heartbeat at ${Math.round(envNum("FEED_HEARTBEAT_FRACTION", DEFAULT_FEED_HEARTBEAT_FRACTION, 0.05, 0.95) * 100)}% of maxFeedAge ${maxFeedAge} slots`);
    }
  }
  let lastFeedStats = Date.now();
  const afterTick = feedWriter ? async (i: any) => {
    await feedWriter!.afterTick(i);
    if (Date.now() - lastFeedStats >= cfg.statsMs) { lastFeedStats = Date.now(); log(`heartbeat: ${feedWriter!.costLine()}`); if (pusher) log(`heartbeat: ${pusher.costLine()}; pyth source ${JSON.stringify(pythSrc?.stats)}`); }
  } : undefined;
  if (pusher && live) await pusher.sweep().catch((e) => log(`WARNING could not sweep the Pyth scratch account: ${String((e as Error)?.message ?? e).slice(0, 160)}`));
  const keeper = new QuoteKeeper({ conn, programId, market, oracle, funder, sources, extraInstructions, afterTick, adapter: pusher ?? undefined, config: cfg, log });
  const ac = new AbortController();
  let lastHealthWrite = 0, lastCode = -1;
  const writeHealth = (force = false) => {
    const h0 = keeper.health(), now = Date.now();
    // AMM liveness now also depends on the feed writer: surface a stale feed / failing writes as a degraded health code
    const feedBad = !!feedWriter && live && (feedWriter.feedStale || feedWriter.stats.consecutiveFailures >= 3);
    const h = { ...h0, code: feedBad && h0.code < 1 ? 1 : h0.code, ...(feedWriter ? { feed: { stale: feedWriter.feedStale, lastAgeSlots: Number(feedWriter.stats.lastAge), writes: feedWriter.stats.writes, failures: feedWriter.stats.failures, consecutiveFailures: feedWriter.stats.consecutiveFailures, braked: feedWriter.stats.braked } } : {}) };
    if (!force && h.code === lastCode && now - lastHealthWrite < 10_000) return;
    lastCode = h.code; lastHealthWrite = now;
    try {
      fs.writeFileSync(`${healthFile}.tmp`, JSON.stringify({ ...h, pid: process.pid, updatedMs: now, live, pushesTotal: keeper.stats.pushesTotal, maxAgeFraction: keeper.stats.maxAgeFraction }));
      fs.renameSync(`${healthFile}.tmp`, healthFile);
    } catch (e) { log(`WARNING cannot write health file: ${String(e).slice(0, 100)}`); }
  };
  let stopping = false;
  const stop = (sig: string) => { if (stopping) return; stopping = true; log(`${sig} received: shutting down`); ac.abort(); };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("exit", release);

  log(`symbol ${symbol} market ${market.toBase58()}${feed ? ` +AMM feed ${feed.account.toBase58()} (written with every push)` : ""}`);
  log(`manifest ${maniPath} program ${programId.toBase58()} oracle ${oracle ? oracle.publicKey.toBase58() : `${oracleAuth ?? "?"} (key not loaded)`} lock ${lockFile} health ${healthFile}`);
  try {
    await keeper.run(ac.signal, () => writeHealth());
  } finally {
    if (feedWriter) log(`final: ${feedWriter.costLine()}`);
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
