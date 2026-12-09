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
 *          FEE_PAYER=oracle  -> the oracle key pays its own fee: 1 signature = 5000 lamports/push instead of 2 = 10000 (fund it first;
 *                              below FEE_PAYER_MIN_SOL, default 0.03, the keeper falls back to the funder with an ALARM). With
 *                              ORACLE_SOURCE=pyth it also pays the Pyth post + crank (2 txs x 1 signature) and fronts the scratch
 *                              account's rent (~0.01 SOL, returned by the same push).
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
 *          PYTH_PREFLIGHT_WAIT_MS=2000: the pusher preflights every transaction itself with minContextSlot = the slot of its
 *          own last confirmed transaction (an RPC node that has not seen tx 1 yet must not simulate tx 2: Pyth receiver
 *          6013 WrongVaaOwner / 6002 InvalidPriceUpdate, see src/lean/pyth-keeper.ts); after this long without a node at
 *          that slot the transaction is sent without preflight. PYTH_FULL_LOGS=1 logs the COMPLETE simulation logs of a
 *          failed preflight (the ERROR line keeps the first 240 characters).
 *          FEED_MAX_AGE_S=30 FEED_AGE_LEAD_S=10: the FEED-AGE trigger. The Pyth price-feed account is also what a Pyth-fed
 *          OracleAmm reads, and the matcher rejects every fill (300) once it is older than the ctx's maxFeedAge. In a flat
 *          market no gap push posts, so the keeper posts (forced post + crank, 2 transactions) as soon as the account is
 *          FEED_MAX_AGE_S - FEED_AGE_LEAD_S seconds old — regardless of THRESHOLD_BPS, MIN_INTERVAL_MS and the hourly
 *          brake. With the budget governor these posts are reserved like the liveness pushes and are sent while the move
 *          pushes are already off; they stop (ALARM) only when the bucket is EMPTY. FEED_MAX_AGE_S=0 turns it off.
 *  FEED_STREAM=1 (needs ORACLE_SOURCE=pyth): the AMM feed's FAST PATH. The price comes from the Hermes STREAM
 *          (src/lean/pyth-stream.ts, ~1 update/s, sub-second) instead of the REST poll, and every streamed price that passes
 *          the cross-check (|pyth - Coinbase/Kraken| <= FEED_DISAGREE_BPS, default = PYTH_DISAGREE_BPS; exchange readings at
 *          most 10 s old; a jump > JUMP_BPS needs a second tick) is evaluated AT ONCE against the last written feed: a write
 *          goes out with no RPC read in front of it (cached mark / slot / blockhash, no preflight). The poll loop stays as
 *          it is and is the FALLBACK: when the stream is silent the REST endpoint feeds the same decisions at POLL_MS.
 *          A streamed price that FAILS the cross-check (or is an unconfirmed jump) is not dropped: the feed is written with
 *          that price AND a confidence band as wide as the disagreement (FEED_GUARD=0 turns this off). The vault adds the
 *          band to both sides of its reference, so the quote covers both candidate prices instead of staying stale at
 *          the old one for an informed taker; the first confirmed price removes the band.
 *  FEED_BOOK_VOL=1: every MOVE write also books the move into the vault's realized-vol state (a permissionless OracleAmm
 *          op 2 quote in the same transaction, no extra fee): the vol pad a taker pays is then the Hawkes sum of the last
 *          ewmaDecaySlots' moves instead of the whole feed drift since the last fill. See FeedWriterOptions.book.
 *  BUDGET_SOL_PER_DAY=<sol> turns on the BUDGET GOVERNOR (src/lean/spend-budget.ts): ONE hard budget per rolling 24 h
 *          shared by every keeper using the same BUDGET_DIR (default ~/.cache/lean-keeper-budget/<program id>), covering
 *          feed writes, heartbeats and mark pushes, measured from the transactions' actual fees. When spend runs ahead
 *          the move triggers (FEED_MOVE_BPS and THRESHOLD_BPS) are multiplied by up to BUDGET_MAX_MULT (default 4); with
 *          the budget exhausted only heartbeats / liveness pushes are sent (the feed is never left to expire).
 *          BUDGET_BURST_FRAC=0.15, SOL_USD=71 (display only), SAFE_FEED_MOVE_BPS (ALARM above it; default net floor - 1).
 *  --spot-file: TEST HOOK. Replaces the real sources with a JSON file {"coinbase": 59500.1, "kraken": null, ...} re-read
 *          every poll. Refused with --live unless the RPC is devnet.
 *  --tick-file: TEST HOOK (devnet only with --live). Replays a recording of scripts/_r4-amm-tick-record.ts in real time
 *          (scripts/_r4-replay-lib.ts; env REPLAY_T0, REPLAY_FROM_MS, REPLAY_JUMPS): the Pyth stream ticks drive the fast
 *          path, the recorded Coinbase/Kraken REST readings the cross-check. Needs ORACLE_SOURCE=pyth and a market whose
 *          oracleAuth is still the operator key (a replayed tick cannot be posted on-chain). */
import { errText } from "../src/lean/mask.js";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  QuoteKeeper, FeedWriter, DEFAULT_FEED_MOVE_BPS, DEFAULT_FEED_HEARTBEAT_FRACTION, DEFAULT_FEED_MAX_MOVES_PER_HOUR, maskSecrets, clampFeedToMark, coinbaseSource, krakenSource, backoffSource, assertDevnet, customFeedWrite, spotSanityBand, SPOT_PAIRS,
  DEFAULT_KEEPER_CONFIG, DEFAULT_SPOT_GUARD, DEFAULT_FEED_MAX_AGE_S, DEFAULT_FEED_AGE_LEAD_S, type SpotSource,
  pythCheckedSource, PythAdapterPusher, DEFAULT_PYTH_DISAGREE_BPS, DEFAULT_PYTH_SHARD_ID, type PythCheckedSource,
  HermesStream, streamOrRestLatest, pythCrossCheck, SpendLedger, FeeSettler, DEFAULT_BUDGET_CONFIG, flatMarketWritesPerDay, LAMPORTS_PER_SIGNATURE, parseMarket,
  type TickSource, type PythTick, type SourceReading, parsePortfolio, openLegs, oracleAmmRevIsE3,
  assertCluster, manifestCluster, assertManifestAbi, manifestAbi, abiOfSize,
} from "../src/lean/index.js";
import { Replay } from "./_r4-replay-lib.js";
import { detectOracleAmmRev, detectV2Rev } from "./_r4-eth-lib.js";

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
  const entry = mani.markets?.[symbol] ?? (symbol === "BTC" ? { market: mani.market } : null);
  // a market key that is not itself an asset (BTC0 = the legacy BTC market of a migrated round-5 manifest) names its
  // asset in markets[KEY].spotSymbol: the exchange pair and the sanity band are the asset's, everything else is per key
  const spotSymbol = String(entry?.spotSymbol ?? symbol).toUpperCase();
  if (!SPOT_PAIRS[spotSymbol]) throw new Error(`LEAN_SYMBOL=${symbol} is not supported (${Object.keys(SPOT_PAIRS).join(", ")}; or a manifest market with spotSymbol)`);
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
    if (abiOfSize("market", mInfo.data.length) !== manifestAbi(mani)) throw new Error(`manifest says abi "${manifestAbi(mani)}" but its ${symbol} market account is ${mInfo.data.length} B (${abiOfSize("market", mInfo.data.length) ?? "no known ABI"})`);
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
      maxMarkGapBps: envNum("MAX_MARK_GAP_BPS", DEFAULT_SPOT_GUARD.maxMarkGapBps, 1, 10_000),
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
    if (!pythEntry?.adapterCfg || !pythEntry?.feedId || !mani.oracleAdapter) throw new Error(`ORACLE_SOURCE=pyth: manifest ${maniPath} has no pythOracle.markets.${symbol} (run scripts/lean-mainnet-r4-pyth.ts first)`);
    // v2: which adapter revision is deployed decides only the PREDICTED funding of a crank (08abab6 pays funding on a
    // market with a cap; the adapter computes it itself). By code hash, so an in-place upgrade needs no manifest edit.
    const adapterRev = manifestAbi(mani) === "v2" ? await detectV2Rev(conn, "oracle_adapter", new PublicKey(mani.oracleAdapter), mani) : null;
    if (adapterRev) log(`oracle adapter revision: ${adapterRev.rev} (${adapterRev.source === "code" ? "on-chain code hash" : `manifest commit ${mani.commit ?? "?"}: the deployed code matches no pinned build`})`);
    pusher = new PythAdapterPusher({ conn, payer: funder, adapterProgram: new PublicKey(mani.oracleAdapter), adapterCfg: new PublicKey(pythEntry.adapterCfg), percolator: programId, market,
      ...(adapterRev ? { rev: adapterRev.rev } : {}),
      // two keeper sets that share a fee payer AND a Pyth feed (the legacy and the funded market of one asset after
      // scripts/lean-mainnet-r5-migrate.ts) must not share the encoded-VAA scratch account: PYTH_SEED_TAG (default "pv")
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
  const spotFile = argOf("--spot-file"), tickFile = argOf("--tick-file");
  let replay: Replay | null = null;
  if (tickFile) {
    if (live) await assertDevnet(conn); // replayed prices may only ever sign on devnet
    if (!usePyth) throw new Error("--tick-file needs ORACLE_SOURCE=pyth");
    replay = Replay.fromEnv(tickFile, symbol);
    log(`WARNING TEST HOOK: prices are REPLAYED from ${tickFile} (recorded ${new Date(replay.rec()).toISOString()} onwards${replay.jumps.length ? `, jumps ${replay.jumps.map((j) => `${j.atSec}s:${j.bps}bps`).join(" ")}` : ""}), NOT live`);
    sources = [replay.restSource("coinbase", "cb"), replay.restSource("kraken", "kr")];
  } else if (spotFile) {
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

  // remember each exchange's newest reading: the fast path cross-checks streamed prices against them without a fetch
  const lastEx: Record<string, SourceReading | null> = {};
  sources = sources.map((x) => ({ name: x.name, read: async (n: number) => { const r = await x.read(n); lastEx[x.name] = r; return r; } }));
  let tickSrc: TickSource | null = null, hermesStream: HermesStream | null = null, replayPyth: (TickSource & { stop(): void }) | null = null;
  let streamLatest: ReturnType<typeof streamOrRestLatest> | null = null;
  if (usePyth) {
    let key: string | undefined;
    try { key = fs.readFileSync(process.env.PYTH_KEY_FILE ?? `${HOME}/.pyth`, "utf8").replace(/\s/g, "") || undefined; } catch { key = undefined; }
    if (!key) log("WARNING no Pyth key file (PYTH_KEY_FILE, default ~/.pyth): using the public Hermes endpoint without a key");
    const fid = String(pythEntry.feedId).replace(/^0x/, "").toLowerCase();
    let fetchLatest: Parameters<typeof pythCheckedSource>[0]["fetchLatest"];
    if (replay) {
      tickSrc = replayPyth = replay.pythSource(fid);
      // a replayed tick as a (non-postable) Hermes answer: enough for the operator-key push path and the feed
      fetchLatest = async () => {
        const t = tickSrc!.fresh(fid, 5_000);
        if (!t) throw new Error("hermes: no replayed tick in the last 5 s");
        const feedId = Buffer.from(fid, "hex");
        return { binary: Buffer.alloc(0), fetchedMs: t.recvMs, update: { vaa: Buffer.alloc(0), guardianSetIndex: 0, numSignatures: 0,
          updates: [{ feedId, message: Buffer.alloc(0), proof: [], price: t.priceE6, conf: t.confE6, expo: -6, publishTime: BigInt(t.publishTime), prevPublishTime: BigInt(t.publishTime - 1), priceE6: t.priceE6, confE6: t.confE6 }] } };
      };
    } else if (process.env.FEED_STREAM === "1") {
      hermesStream = new HermesStream({ feedIds: [fid], apiKey: key, url: process.env.HERMES_URL, silenceMs: envNum("STREAM_SILENCE_MS", 5_000, 1_000, 60_000), log });
      hermesStream.start();
      tickSrc = hermesStream;
      fetchLatest = streamLatest = streamOrRestLatest(hermesStream, { maxStreamAgeMs: envNum("STREAM_MAX_AGE_MS", 3_000, 500, 30_000) });
      log("FEED_STREAM=1: Hermes price stream is the primary source (REST fallback when it is silent)");
    }
    pythSrc = pythCheckedSource({ feedId: String(pythEntry.feedId), hermes: { apiKey: key, url: process.env.HERMES_URL, timeoutMs: cfg.rpcTimeoutMs }, exchanges: sources, fetchLatest,
      maxDisagreeBps: envNum("PYTH_DISAGREE_BPS", DEFAULT_PYTH_DISAGREE_BPS, 1, 1_000), maxConfBps: pusher!.cfg!.maxConfBps, minFetchMs: Math.min(1_000, cfg.pollMs), log });
    sources = [pythSrc];
  }

  const release = acquireLock(lockFile);
  let pushedFeed: { price: bigint; slot: bigint } | null = null;
  const extraInstructions = feed && oracle
    ? (p: { price: bigint; spot: bigint; slot: bigint }) => {
        pushedFeed = { price: clampFeedToMark(p.spot, p.price, feedMaxMoveBps, ammFloorBps), slot: p.slot };   // spot, kept inside the band around the PUSHED mark that preserves the AMM's minimum half-spread
        return [customFeedWrite(feed.program, { feed: feed.account, authority: oracle!.publicKey, price: pushedFeed.price, publishSlot: p.slot })];
      }
    : undefined;
  // FEED-ONLY writer (move / heartbeat triggered) for the AMM feed between oracle pushes
  let feedWriter: FeedWriter | null = null;
  let bookRefresh = false, lpPfl: PublicKey | null = null, bookMarketId = 0n, lpLegReadMs = 0;
  /** e3e534d booking: keep the writer's view of "the LP holds a leg on this market" fresh (one account read, at most every 4 s) */
  const readLpLeg = async () => {
    if (!feedWriter || !lpPfl || Date.now() - lpLegReadMs < 4_000) return;
    lpLegReadMs = Date.now();
    try { const i = await conn.getAccountInfo(lpPfl, "confirmed"); if (i) feedWriter.setLpLeg(openLegs(parsePortfolio(Buffer.from(i.data))).some((l) => l.marketId === bookMarketId)); } catch { /* keep the last view */ }
  };
  if (feed && oracle && process.env.FEED_ONLY !== "0") {
    const slotCfg = (mani.ammVault?.markets ?? []).find((x: any) => x.symbol === symbol || x.market === entry.market);
    const maxFeedAge = process.env.FEED_MAX_AGE ? BigInt(process.env.FEED_MAX_AGE) : slotCfg?.maxFeedAge !== undefined ? BigInt(slotCfg.maxFeedAge) : null;
    if (maxFeedAge === null) log("WARNING feed-only writes are OFF: the manifest has no ammVault.markets[].maxFeedAge for this market (set FEED_MAX_AGE)");
    else {
      // e3e534d matcher: the booking quote needs the LP's leg refreshed in the same slot (606 otherwise). auto = by code hash.
      const wantBook = process.env.FEED_BOOK_VOL === "1" && mani.ammVault?.ctx && (slotCfg?.marketId ?? entry.marketId) !== undefined;
      if (wantBook) {
        const fr = process.env.FEED_BOOK_REFRESH;
        bookRefresh = fr === "1" ? true : fr === "0" ? false
          : oracleAmmRevIsE3((await detectOracleAmmRev(conn, new PublicKey(mani.ammVault.matcherProgram)).catch(() => ({ rev: null }))).rev);
        if (bookRefresh) { lpPfl = new PublicKey(mani.ammVault.lpPortfolio); bookMarketId = BigInt(slotCfg?.marketId ?? entry.marketId); }
      }
      feedWriter = new FeedWriter({ conn, feedProgram: feed.program, feed: feed.account, authority: oracle, payer: funder ?? oracle, maxFeedAge, floorBps: ammFloorBps, live,
        moveBps: envNum("FEED_MOVE_BPS", DEFAULT_FEED_MOVE_BPS, 0.01, 1_000), heartbeatFraction: envNum("FEED_HEARTBEAT_FRACTION", DEFAULT_FEED_HEARTBEAT_FRACTION, 0.05, 0.95),
        // with the budget governor the spend is capped by the budget, not by a per-hour count
        maxMovesPerHour: envNum("FEED_MAX_MOVES_PER_HOUR", ledger ? 100_000 : DEFAULT_FEED_MAX_MOVES_PER_HOUR, 1, 100_000), log,
        book: process.env.FEED_BOOK_VOL === "1" && mani.ammVault?.ctx && (slotCfg?.marketId ?? entry.marketId) !== undefined
          ? { matcherProgram: new PublicKey(mani.ammVault.matcherProgram), ctx: new PublicKey(mani.ammVault.ctx), lpPortfolio: new PublicKey(mani.ammVault.lpPortfolio), marketId: BigInt(slotCfg?.marketId ?? entry.marketId),
              refreshLp: bookRefresh ? { percolator: programId, dex: new PublicKey(mani.dex), market } : undefined } : undefined,
        governor, onSent: (t) => spent(`feed-${t.reason}`, t.sig, t.lamports / LAMPORTS_PER_SIGNATURE, t.atMs),
        safeMoveBps: process.env.SAFE_FEED_MOVE_BPS ? envNum("SAFE_FEED_MOVE_BPS", 0, 0.01, 1_000) : mani.ammVault?.minHalfSpreadBps !== undefined ? Math.max(envNum("FEED_MOVE_BPS", DEFAULT_FEED_MOVE_BPS, 0.01, 1_000), Number(mani.ammVault.minHalfSpreadBps) - 1) : undefined });
      log(`feed-only writes ON: move >= ${envNum("FEED_MOVE_BPS", DEFAULT_FEED_MOVE_BPS, 0.01, 1_000)} bps, heartbeat at ${Math.round(envNum("FEED_HEARTBEAT_FRACTION", DEFAULT_FEED_HEARTBEAT_FRACTION, 0.05, 0.95) * 100)}% of maxFeedAge ${maxFeedAge} slots, fee payer ${funder && oracle && funder.publicKey.equals(oracle.publicKey) ? "= the oracle key (1 signature / write)" : "= the funder (2 signatures / write)"}`);
      if (process.env.FEED_BOOK_VOL === "1") log(mani.ammVault?.ctx && (slotCfg?.marketId ?? entry.marketId) !== undefined
        ? `vol booking ON: every move write carries an OracleAmm quote (ctx ${mani.ammVault.ctx}, market id ${slotCfg?.marketId ?? entry.marketId}, LP ${mani.ammVault.lpPortfolio})`
        : "WARNING FEED_BOOK_VOL=1 but the manifest has no ammVault ctx / market id for this market: vol booking is OFF");
      if (bookRefresh) { await readLpLeg(); log("vol booking: e3e534d matcher — the booking carries RefreshLeg for the LP's leg whenever the LP holds inventory on this market (606 stalePortfolio otherwise)"); }
      if (ledger) {
        // MANDATORY spend of this keeper (reserved before any move write): feed heartbeats of a flat market + mark liveness pushes
        const hb = flatMarketWritesPerDay(Number(maxFeedAge), envNum("FEED_HEARTBEAT_FRACTION", DEFAULT_FEED_HEARTBEAT_FRACTION, 0.05, 0.95)) * LAMPORTS_PER_SIGNATURE * (funder && oracle && !funder.publicKey.equals(oracle.publicKey) ? 2 : 1);
        let liveness = 0;
        try { const mk = parseMarket(Buffer.from((await conn.getAccountInfo(market, "confirmed"))!.data)); liveness = (86_400_000 / (Math.max(1, Number(mk.maxStaleness) * cfg.heartbeatFraction) * 400)) * 3 * LAMPORTS_PER_SIGNATURE; } catch { /* reserve the heartbeats only */ }
        ledger.setMandatory(Math.round(hb + liveness));
        log(`budget governor ON: ${ledger.line(solUsd)}; mandatory (heartbeats + liveness) ${((hb + liveness) / 1e9).toFixed(5)} SOL/day for this keeper`);
      }
    }
  }
  if (ledger && !feedWriter) {
    // Pyth-only mode (no Custom AMM feed): reserve the liveness pushes before any move push, as the feed path does
    let liveness = 0;
    try { const mk = parseMarket(Buffer.from((await conn.getAccountInfo(market, "confirmed"))!.data)); liveness = (86_400_000 / (Math.max(1, Number(mk.maxStaleness) * cfg.heartbeatFraction) * 400)) * 3 * LAMPORTS_PER_SIGNATURE; } catch { /* no reserve if the market cannot be read */ }
    // FEED-AGE posts of a flat market are reserved too (one post = 2 transactions, 1 signature each when the payer is the only signer)
    const agePerDay = usePyth && cfg.feedMaxAgeS > 0 ? (86_400 / Math.max(1, cfg.feedMaxAgeS - cfg.feedAgeLeadS)) * 2 * (LAMPORTS_PER_SIGNATURE + Math.ceil(envNum("PRIORITY_MICROLAMPORTS", 0, 0, 2_000_000) * 0.2)) : 0;
    ledger.setMandatory(Math.round(liveness + agePerDay));
    log(`budget governor ON (Pyth-only, no Custom feed): ${ledger.line(solUsd)}; mandatory (liveness pushes ${(liveness / 1e9).toFixed(5)} + feed-age posts of a flat market ${(agePerDay / 1e9).toFixed(5)}) ${((liveness + agePerDay) / 1e9).toFixed(5)} SOL/day for this keeper`);
  }
  // ---- FAST PATH: every streamed Pyth price is cross-checked against the exchanges' newest readings and evaluated at once
  const fastStats = { ticks: 0, rejected: 0, jumpHeld: 0 };
  if (tickSrc && feedWriter && pusher) {
    const fw = feedWriter, maxConfBps = pusher.cfg!.maxConfBps;
    const disagree = envNum("FEED_DISAGREE_BPS", envNum("PYTH_DISAGREE_BPS", DEFAULT_PYTH_DISAGREE_BPS, 1, 1_000), 1, 1_000);
    let fastLast: number | null = null, fastPending: number | null = null, lastRejectLog = 0;
    const guardOn = process.env.FEED_GUARD !== "0";
    const bpsOf = (a: number, b: number) => (Math.abs(a - b) / b) * 1e4;
    tickSrc.onTick((t: PythTick) => {
      fastStats.ticks++;
      const now = Date.now();
      const exchanges: Record<string, number | null> = {};
      for (const [n, r] of Object.entries(lastEx)) exchanges[n] = r && now - r.fetchedMs <= 10_000 ? r.price : null;
      const check = pythCrossCheck({ priceE6: t.priceE6, confE6: t.confE6, publishTime: BigInt(t.publishTime), nowMs: now, exchanges, maxDisagreeBps: disagree, maxConfBps });
      const p = Number(t.priceE6) / 1e6;
      /** GUARD write: the price cannot be confirmed -> feed = this price WITH a confidence band of `devBps` (the vault
       *  widens both sides by it), instead of leaving the old price on-chain for an informed taker to pick off */
      const guardWrite = (devBps: number) => { if (guardOn) void fw.onPrice({ price: t.priceE6, recvMs: t.recvMs, conf: BigInt(Math.ceil((p * devBps / 1e4) * 1e6)) }); };
      if (!check.ok) {
        fastStats.rejected++;
        if (now - lastRejectLog >= 30_000) { lastRejectLog = now; log(`ALARM feed fast path: streamed price NOT CONFIRMED (${check.reason}); ${fastStats.rejected}/${fastStats.ticks} ticks so far`); }
        // only a DISAGREEMENT is guarded (both prices are known); a stale / unusable Pyth update or no exchange at all is not written
        if (/DISAGREE/.test(check.reason) && Number.isFinite(check.maxDevBps)) guardWrite(check.maxDevBps);
        return;
      }
      if (fastLast !== null && bpsOf(p, fastLast) > cfg.guard.jumpBps) {
        // same rule as the SpotGuard: a jump needs a second tick that agrees with it
        if (fastPending === null || bpsOf(p, fastPending) > cfg.guard.agreeBps) { fastPending = p; fastStats.jumpHeld++; guardWrite(bpsOf(p, fastLast)); return; }
      }
      fastPending = null; fastLast = p;
      void fw.onPrice({ price: t.priceE6, recvMs: t.recvMs });
    });
    setInterval(() => fw.warm(), 10_000).unref();
    fw.warm();
    log(`feed FAST PATH ON: streamed prices are written on a >= ${envNum("FEED_MOVE_BPS", DEFAULT_FEED_MOVE_BPS, 0.01, 1_000)} bps move without waiting for the poll (cross-check <= ${disagree} bps vs the exchanges)`);
  }
  let lastFeedStats = Date.now();
  const extraStats = () => {
    if (live && funder) void conn.getBalance(funder.publicKey, "confirmed").then((bal) => {
      const perDay = ledger ? ledger.cfg.budgetLamports : 0.14e9, days = bal / perDay;
      log(`${days < 2 ? "ALARM " : ""}heartbeat: fee payer ${funder!.publicKey.toBase58().slice(0, 8)}… balance ${(bal / 1e9).toFixed(5)} SOL = ${days.toFixed(1)} days of the ${(perDay / 1e9).toFixed(2)} SOL/day budget${days < 2 ? " — TOP IT UP (writes fail and the AMM closes when it runs dry)" : ""}`);
    }).catch(() => undefined);
    if (ledger) log(`heartbeat: ${ledger.line(solUsd)}${settler ? `; ${settler.line()}` : ""}`);
    if (tickSrc) log(`heartbeat: price stream ${JSON.stringify(tickSrc.stats)}${streamLatest ? ` served stream ${streamLatest.stats.stream} / REST fallback ${streamLatest.stats.rest}` : ""}; fast path ${JSON.stringify(fastStats)}`);
  };
  const afterTick = feedWriter ? async (i: any) => {
    if (i.pushed && pushedFeed) feedWriter!.notePushedFeed(pushedFeed.price, pushedFeed.slot);
    if (bookRefresh) await readLpLeg();
    await feedWriter!.afterTick(i);
    if (Date.now() - lastFeedStats >= cfg.statsMs) { lastFeedStats = Date.now(); log(`heartbeat: ${feedWriter!.costLine()}`); if (pusher) log(`heartbeat: ${pusher.costLine()}; pyth source ${JSON.stringify(pythSrc?.stats)}`); extraStats(); ledger?.flush(true); }
  } : async (_i: any) => {
    // Pyth-only mode: the same periodic stats, fee-payer low-SOL ALARM and ledger flush, without the feed writer
    if (Date.now() - lastFeedStats >= cfg.statsMs) { lastFeedStats = Date.now(); if (pusher) log(`heartbeat: ${pusher.costLine()}; pyth source ${JSON.stringify(pythSrc?.stats)}`); extraStats(); ledger?.flush(true); }
  };
  if (pusher && live) await pusher.sweep().catch((e) => log(`WARNING could not sweep the Pyth scratch account: ${errText(e).slice(0, 160)}`));
  const keeper = new QuoteKeeper({ conn, programId, market, oracle, funder, sources, extraInstructions, afterTick, adapter: pusher ?? undefined, config: cfg, log,
    governor, onTx: (t) => spent("mark-oracle", t.sig, t.signatures, t.atMs) });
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
    } catch (e) { log(`WARNING cannot write health file: ${maskSecrets(e).slice(0, 100)}`); }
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
    hermesStream?.stop(); replayPyth?.stop();
    if (feedWriter) log(`final: ${feedWriter.costLine()}`);
    if (settler) await settler.drain(envNum("SETTLE_DRAIN_MS", 20_000, 0, 600_000)).catch(() => undefined);
    if (ledger) { ledger.flush(true); log(`final: ${ledger.line(solUsd)}${settler ? `; ${settler.line()}` : ""}`); }
    if (tickSrc) log(`final: price stream ${JSON.stringify(tickSrc.stats)}${streamLatest ? ` served stream ${streamLatest.stats.stream} / REST fallback ${streamLatest.stats.rest}` : ""}; fast path ${JSON.stringify(fastStats)}`);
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
