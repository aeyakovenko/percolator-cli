/** REWARD-AUCTION BIDDER (long-running, permissionless keeper). Keeps every reward-module auction of the manifest
 *  competitive, so that a wash trader cannot buy its own trade fees back for ~2% of their value.
 *
 *  WHY. Each market routes rewardBps of its trade fees to Market.rewardAccrued; the market's RewardCfg auctions that pot in
 *  epochs: StartEpoch pulls the pot Q, bidders commit the target token (wSOL, burnMode 1 = dead sink), SettleEpoch clears
 *  everybody at one xy=k price — quotePaid = floor(Q*B/(B+Bvirt)), payout_i = floor(Q*b_i/(B+Bvirt)) — and ClaimQuote pays.
 *  With nobody else bidding, Bvirt (the virtual reserve) is all a bidder is priced against, and an uncalibrated reserve
 *  is ~0.1% of the pot's value: mainnet epochs cleared ~$1.08 of USDC for ~$0.01 of wSOL (2026-12-04).
 *
 *  ECONOMICS (V = the pot's fair value in wSOL atoms at Pyth SOL/USD; L = bids already in + Bvirt):
 *   - an entrant adding `a` on top of L gets V*a/(a+L) for a. Best response a* = sqrt(V*L) - L, profit (sqrt(V)-sqrt(L))^2,
 *     i.e. it NETS (1 - sqrt(L/V))^2 of the pot:   L = 0.001 V -> 94%     L = 0.45 V -> 10.8%     L = 0.90 V -> 0.26%.
 *   - OUR RULE: keep  bids + Bvirt >= BID_FRACTION * V  (default 0.90):  topUp = max(0, f*V - Bvirt - totalBids).
 *       uncontested, Bvirt ~ 0 : we bid 0.9 V, receive ~V                      -> PnL ~ +10% of the pot (+11% on the bid)
 *       contested AFTER us     : rival best response a* = 0.0487 V, gets 5.1% of the pot for it -> rival nets 0.26%;
 *                                we receive 94.9% for 0.9 V                     -> PnL ~ +4.9% of the pot
 *       rival got in FIRST     : it keeps a/f for a (we only fill the rest up to f*V): at most (1-f) = 10% by paying
 *                                0.9 V itself. CONTEST_FRACTION=c > f makes us still add our f*V - Bvirt on top while
 *                                the total stays <= c*V, capping a first mover at (1-c) and our margin at >= 1/c - 1.
 *     Every atom we commit while total <= V earns V/total - 1 >= 0: we never pay more than the pot is worth at the price
 *     we used. What can still lose money: SOL/USD moving against us inside the epoch (32 slots ~ 13 s on mainnet), a
 *     stale price (we refuse to bid without a fresh Hermes price), or a rival who overbids past V after us (it loses
 *     more than we do; our exposure per epoch is capped by MAX_BID_USD).
 *   - NOT "bid 0.9 V every epoch": a healthy epoch (B >= Bvirt) re-calibrates the reserve to the CLEARED rate
 *     (RewardModule.lean nextReserveRateU64: rate := B*1e6/Q; B == 0 halves it; 0 < B < Bvirt leaves it), so the epoch
 *     after our full-size bid opens with Bvirt ~ 0.9 V. The reserve then defends by itself and our top-up is ~0;
 *     bidding 0.9 V again would buy half the pot for 0.9 V (-40%). tests/lean/reward-bidder.test.ts simulates both.
 *   - STARTING epochs costs the EpochState rent (0.00161 SOL, never refunded) + fee. START_MODE=profit (default) starts
 *     one only when (1/f - 1) * ourBid covers that; an epoch somebody ELSE starts is always defended (that is the attack
 *     path: fees stay un-auctioned in the market until someone pays to start). Against a calibrated reserve there is
 *     nothing to earn, so in profit mode the pot simply waits (un-recoverable by anyone) until an empty epoch halves the
 *     reserve or SOL/USD moves. START_MODE=always starts whenever the pot is >= minBatchQuote — it re-starts the
 *     rolled-over pot every epoch and burns the rent each time until the budget governor stops it: only for testing.
 *   - DEVNET PROOF (lean-devnet/reward-bidder-proof/): uncontested +9.9% of the pot; rival best response after us nets
 *     0.26%; an attacker-started 32-slot epoch is defended 5 slots in (attacker 0.9% of the pot instead of 99%).
 *
 *  EACH TICK (TICK_MS, default 2 s; one getMultipleAccounts for all cfgs), per reward cfg:
 *    no active epoch (cfg.activeQuote == 0): pot = market.rewardAccrued + cfg.rolloverQuote >= minBatchQuote and worth it
 *        -> ONE transaction [create EpochState + StartEpoch + wrap + create BidReceipt + SubmitBid]
 *    active epoch, slot < endSlot: top the total up as above (wrap SOL -> wSOL in the same tx; MAX_BID_USD and inventory
 *        cap it; our bid is always re-read from our on-chain receipt — bids are irrevocable)
 *    slot >= endSlot: SettleEpoch (permissionless), then ClaimQuote for our receipt. Old unclaimed receipts of ours are
 *        swept at start and every SWEEP_MINUTES.
 *  Nothing is swapped: USDC proceeds pile up in the bidder's ATA and wSOL/SOL drains; the heartbeat reports the
 *  inventory and ALARMs when it no longer covers the next expected bids.
 *
 *  Usage:  npx tsx scripts/_lean-reward-bidder.ts [--live] [--once]      default DRY: reads + "would ..." lines, NO transaction
 *          npx tsx scripts/_lean-reward-bidder.ts --health               exit 0 ok / 1 degraded / 2 failing / 3 not reporting
 *  Env:    LEAN_RPC_URL | SOLANA_RPC_URL (required; the api key is masked in every log line)
 *          LEAN_MANIFEST (default lean-mainnet-r4.json) — every {market, rewardCfg} it lists (top level + markets.*);
 *            REWARD_SYMBOLS=BTC,ETH restricts. The RPC's genesis hash must match the manifest's cluster (stamped
 *            `cluster`/`network`: devnet...; no stamp = mainnet) or nothing is signed.
 *          BIDDER_KEYPAIR (default ~/.config/solana/lean-mainnet-bidder.json). Never created here: see the message
 *            printed when it is missing.
 *          BID_FRACTION (0.90)  CONTEST_FRACTION (= BID_FRACTION)  MAX_BID_USD (25, per epoch)  MIN_TOPUP_USD (0.02: a smaller top-up earns less than its fees)
 *          START_MODE profit|always|never (profit)  MIN_START_NET_USD (0)  MIN_BID_SLOTS (2)
 *          SOL_RESERVE (0.03 SOL kept un-wrapped for fees/rent)  PRIORITY_MICROLAMPORTS (0)
 *          BUDGET_SOL_PER_DAY (0.05: fees + epoch rent; own ledger in BUDGET_DIR, not the quote keepers')
 *          PYTH_KEY_FILE (~/.pyth, Bearer only)  HERMES_URL  PRICE_MAX_AGE_S (30)  PRICE_MAX_CONF_BPS (100)
 *            SOL_PRICE_USD (fixed price: tests only)
 *          TICK_MS (2000)  HEARTBEAT_MS (300000)  SWEEP_MINUTES (10)  RUN_SECONDS (0 = forever)
 *          LOCK_FILE, HEALTH_FILE, STATE_FILE (default ~/.cache/lean-reward-bidder/<cluster>-<bidder8>.{lock,health.json,stats.json}) */
import { errText, maskSecrets } from "../src/lean/mask.js";
import { assertCluster, manifestCluster } from "../src/lean/cluster.js";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction, NATIVE_MINT, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import bs58 from "bs58";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import {
  rewardStartEpoch, rewardSubmitBid, rewardSettleEpoch, rewardClaimQuote, deriveDexVault, deriveRewAuth, parseRewardCfg, parseEpochState, parseBidReceipt,
  discoverBidReceipts, EPOCH_SIZE, BIDDER_SIZE, LEAN_ABI, abiOfSize, fetchHermesLatest, SpendLedger, FeeSettler, leanErrorName,
  type RewardCfg, type EpochState,
} from "../src/lean/index.js";
import {
  planBidderTick, rewardPayout, rewardVirtBids, quoteValueInTarget, targetValueUsd, attackerBestResponse, rewardTargetsOfManifest,
  PYTH_SOL_USD_FEED_ID, EPOCH_RENT_LAMPORTS, BID_RECEIPT_RENT_LAMPORTS, type BidderPolicy, type StartMode, type TickAction,
} from "../src/lean/reward-module.js";

// ---------------------------------------------------------------- config
const argv = process.argv.slice(2);
const flag = (f: string) => argv.includes(f);
const LIVE = flag("--live"), ONCE = flag("--once");
const HOME = process.env.HOME ?? "";
const log = (l: string) => console.log(`${new Date().toISOString()} [reward-bidder] ${maskSecrets(l)}`);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
function envNum(name: string, def: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return def;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < min || v > max) throw new Error(`${name} must be a number in [${min}, ${max}], got "${raw}"`);
  return v;
}
const SOLf = (lamports: number | bigint) => (Number(lamports) / 1e9).toFixed(6);
const LAMPORTS_PER_SIGNATURE = 5_000;

const BID_FRACTION = envNum("BID_FRACTION", 0.9, 0.01, 0.999);
const POLICY: BidderPolicy = {
  bidFraction: BID_FRACTION,
  contestFraction: envNum("CONTEST_FRACTION", BID_FRACTION, BID_FRACTION, 1),
  maxBidUsd: envNum("MAX_BID_USD", 25, 0, 1e6),
  minBidSlots: envNum("MIN_BID_SLOTS", 2, 0, 1000),
  minTopUpUsd: envNum("MIN_TOPUP_USD", 0.02, 0, 1e6),
  startMode: (process.env.START_MODE ?? "profit") as StartMode,
  minStartNetUsd: envNum("MIN_START_NET_USD", 0, -1e6, 1e6),
  startCostUsd: 0, // per tick: (epoch rent + fee) at the current SOL price
};
if (!["profit", "always", "never"].includes(POLICY.startMode)) throw new Error(`START_MODE must be profit|always|never, got "${POLICY.startMode}"`);
const SOL_RESERVE = BigInt(Math.round(envNum("SOL_RESERVE", 0.03, 0, 1000) * 1e9));
const PRIORITY = Math.round(envNum("PRIORITY_MICROLAMPORTS", 0, 0, 5_000_000));
const TICK_MS = envNum("TICK_MS", 2000, 200, 600_000);
const HEARTBEAT_MS = envNum("HEARTBEAT_MS", 300_000, 1000, 86_400_000);
const SWEEP_MS = envNum("SWEEP_MINUTES", 10, 0.1, 1440) * 60_000;
const RUN_MS = envNum("RUN_SECONDS", 0, 0, 1e9) * 1000;
const PRICE_MAX_AGE_S = envNum("PRICE_MAX_AGE_S", 30, 1, 3600);
const PRICE_MAX_CONF_BPS = envNum("PRICE_MAX_CONF_BPS", 100, 1, 10_000);
const BUDGET_LAMPORTS = Math.round(envNum("BUDGET_SOL_PER_DAY", 0.05, 0.0001, 100) * 1e9);
const CU_LIMIT = { start: 400_000, bid: 200_000, settle: 200_000, claim: 200_000 };

// ---------------------------------------------------------------- errors
/** A transaction that DEFINITELY failed (preflight or on-chain): it did not and will not take effect. */
class TxFailed extends Error { constructor(public code: number | null, msg: string) { super(msg); } }
/** Blockhash expired without the transaction landing. */
class TxExpired extends Error {}
function customCode(x: unknown): number | null {
  const s = typeof x === "string" ? x : `${JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v))} ${String((x as Error)?.message ?? "")} ${((x as any)?.logs ?? []).join(" ")}`;
  let r = /"Custom":\s*(\d+)/.exec(s); if (r) return Number(r[1]);
  r = /custom program error: 0x([0-9a-fA-F]+)/.exec(s); if (r) return parseInt(r[1], 16);
  return null;
}
const codeName = (c: number | null) => (c === null ? "?" : `${c} ${leanErrorName(c) ?? ""}`.trim());

// ---------------------------------------------------------------- single-instance lock (O_EXCL + stale-pid detection)
function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
  try { return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("reward-bidder"); } catch { return true; }
}
function acquireLock(file: string): () => void {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
      fs.writeSync(fd, `${process.pid}\n`); fs.closeSync(fd);
      return () => { try { if (fs.readFileSync(file, "utf8").trim() === String(process.pid)) fs.unlinkSync(file); } catch { /* gone */ } };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let holder = NaN;
      try { holder = Number(fs.readFileSync(file, "utf8").trim()); } catch { continue; }
      if (pidAlive(holder)) throw new Error(`another reward bidder is running (pid ${holder}, lock ${file})`);
      log(`removing stale lock ${file} (pid ${holder} is gone)`);
      try { fs.unlinkSync(file); } catch { /* raced: the O_EXCL retry decides */ }
    }
  }
  throw new Error(`could not acquire lock ${file}`);
}
function writeJsonAtomic(file: string, o: unknown) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(o, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
  fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------- stats (persisted in live mode; totals since the file was created)
interface Stats {
  since: string; epochsStarted: number; epochsSettled: number; bids: number; bidAtoms: string; claims: number;
  usdPaid: number; usdReceived: number; feeLamports: number; rentLamports: number; txFailed: number; txExpired: number;
}
const newStats = (): Stats => ({ since: new Date().toISOString(), epochsStarted: 0, epochsSettled: 0, bids: 0, bidAtoms: "0", claims: 0, usdPaid: 0, usdReceived: 0, feeLamports: 0, rentLamports: 0, txFailed: 0, txExpired: 0 });

interface Target {
  sym: string; cfgPk: PublicKey; market: PublicKey; cfg0: RewardCfg; rewAuth: PublicKey; dexVault: PublicKey; quoteAta: PublicKey;
  lastWhy: string; lastDry: string;
}
interface PendingClaim { t: Target; receipt: PublicKey; epochAcc: PublicKey; amount: bigint }

async function main() {
  const maniPath = process.env.LEAN_MANIFEST ?? "lean-mainnet-r4.json";
  const mani = JSON.parse(fs.readFileSync(maniPath, "utf8"));
  const cluster = manifestCluster(mani) ?? "mainnet";
  const bidderPath = process.env.BIDDER_KEYPAIR ?? `${HOME}/.config/solana/lean-mainnet-bidder.json`;
  const cacheDir = process.env.BIDDER_CACHE_DIR ?? `${HOME}/.cache/lean-reward-bidder`;

  // ---- bidder key (never created or printed here)
  let bidder: Keypair | null = null;
  if (fs.existsSync(bidderPath)) bidder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(bidderPath, "utf8"))));
  else {
    log(`bidder keypair ${bidderPath} does not exist. Create and fund it yourself (this tool never creates keys):`);
    log(`    solana-keygen new --no-bip39-passphrase -o ${bidderPath} && chmod 600 ${bidderPath}`);
    log(`    then send it SOL (${cluster}): ~0.1 SOL for fees/rent + the wSOL inventory (it wraps its own SOL; ~1 SOL covers $60 of bids)`);
    if (LIVE) { log("ERR --live needs the bidder keypair"); process.exit(2); }
    log("DRY: continuing read-only with a placeholder bidder (inventory assumed unlimited)");
  }
  const haveKey = bidder !== null;
  const me = bidder?.publicKey ?? Keypair.generate().publicKey;
  const base = `${cacheDir}/${cluster}-${me.toBase58().slice(0, 8)}`;
  const lockFile = process.env.LOCK_FILE ?? `${base}.lock`, healthFile = process.env.HEALTH_FILE ?? `${base}.health.json`, stateFile = process.env.STATE_FILE ?? `${base}.stats.json`;

  if (flag("--health")) {
    let code = 3, note = "no health file";
    try {
      const h = JSON.parse(fs.readFileSync(healthFile, "utf8"));
      const ageMs = Date.now() - Number(h.updatedMs);
      if (ageMs <= Math.max(30_000, 10 * TICK_MS)) { code = Number(h.code) || 0; note = JSON.stringify(h); } else note = `health file is ${Math.round(ageMs / 1000)}s old (daemon not running?)`;
    } catch { /* code 3 */ }
    console.log(`health ${code}: ${note}`);
    process.exit(code);
  }

  const rpcUrl = process.env.LEAN_RPC_URL ?? process.env.SOLANA_RPC_URL;
  if (!rpcUrl) throw new Error("set LEAN_RPC_URL (or SOLANA_RPC_URL)");
  const conn = new Connection(rpcUrl, { commitment: "confirmed", disableRetryOnRateLimit: true });
  // the RPC must be the manifest's cluster — checked by genesis hash BEFORE anything is signed (and before DRY reads lie)
  await assertCluster(conn, cluster);

  const RM = new PublicKey(mani.rewardModule), P = new PublicKey(mani.percolator), DEX = new PublicKey(mani.dex);
  const wanted = rewardTargetsOfManifest(mani, process.env.REWARD_SYMBOLS?.split(",").map((s) => s.trim()).filter(Boolean));
  if (!wanted.length) throw new Error(`manifest ${maniPath} lists no {market, rewardCfg}`);

  // ---- static per-cfg context, verified against the chain (a manifest typo must not make us bid into a foreign cfg)
  const targets: Target[] = [];
  {
    const infos = await conn.getMultipleAccountsInfo(wanted.map((w) => new PublicKey(w.rewardCfg)));
    wanted.forEach((w, i) => {
      const a = infos[i], cfgPk = new PublicKey(w.rewardCfg), market = new PublicKey(w.market);
      const skip = (why: string) => log(`ALARM ${w.symbol}: reward cfg ${w.rewardCfg} skipped: ${why}`);
      if (!a || !a.owner.equals(RM)) return skip("missing or not owned by the manifest's reward module");
      let c: RewardCfg;
      try { c = parseRewardCfg(Buffer.from(a.data)); } catch (e) { return skip(errText(e)); }
      if (!c.market.equals(market) || !c.dex.equals(DEX) || !c.percolator.equals(P)) return skip("cfg is bound to a different market / dex / program than the manifest says");
      if (mani.usdc && !c.quoteMint.equals(new PublicKey(mani.usdc))) return skip("quote mint is not the manifest's usdc");
      if (!c.targetMint.equals(NATIVE_MINT) || !c.targetTokProg.equals(TOKEN_PROGRAM_ID)) return skip("target is not wSOL (only wSOL targets are supported: bids are priced with SOL/USD and wrapped from SOL)");
      targets.push({ sym: w.symbol, cfgPk, market, cfg0: c, rewAuth: deriveRewAuth(RM, cfgPk)[0], dexVault: deriveDexVault(P, DEX)[0], quoteAta: getAssociatedTokenAddressSync(c.quoteMint, me), lastWhy: "", lastDry: "" });
    });
  }
  if (!targets.length) throw new Error("no usable reward cfg");
  const wsolAta = getAssociatedTokenAddressSync(NATIVE_MINT, me);
  const quoteAtas = [...new Map(targets.map((t) => [t.quoteAta.toBase58(), t])).values()].map((t) => ({ ata: t.quoteAta, mint: t.cfg0.quoteMint }));

  if (LIVE) fs.mkdirSync(cacheDir, { recursive: true });
  const release = LIVE ? acquireLock(lockFile) : () => undefined;
  let stats = newStats();
  if (LIVE) { try { stats = { ...stats, ...JSON.parse(fs.readFileSync(stateFile, "utf8")) }; } catch { /* first run */ } }
  const saveStats = () => { if (LIVE) { try { writeJsonAtomic(stateFile, stats); } catch (e) { log(`WARNING cannot write ${stateFile}: ${errText(e).slice(0, 100)}`); } } };

  const ledger = new SpendLedger({ dir: process.env.BUDGET_DIR ?? `${cacheDir}/budget-${cluster}-${RM.toBase58().slice(0, 8)}`, id: `reward-bidder-${me.toBase58().slice(0, 8)}`, memoryOnly: !LIVE, log,
    config: { budgetLamports: BUDGET_LAMPORTS, burstFrac: 0.3 } });
  const settler = LIVE ? new FeeSettler({ conn, ledger }) : null;
  /** tokens left in the budget bucket cover `lamports` */
  const canAfford = (lamports: number) => ledger.snapshot().tokens >= lamports;

  // ---- deterministic per-epoch receipt keypairs: after a crash the receipt of an epoch is found again without a scan.
  // (k = 0..3: an address somebody pre-funded cannot be created; the next one is used.)
  const receiptKp = (epochAcc: PublicKey, k: number) => Keypair.fromSeed(crypto.createHmac("sha256", bidder ? bidder.secretKey.subarray(0, 32) : me.toBuffer()).update(`lean-reward-bidder:receipt:${k}:`).update(epochAcc.toBuffer()).digest());
  const RECEIPT_SLOTS = 4;

  // ---- SOL/USD (Pyth Hermes; the key is only ever a Bearer header). null = do not bid.
  let pythKey: string | undefined;
  try { pythKey = fs.readFileSync(process.env.PYTH_KEY_FILE ?? `${HOME}/.pyth`, "utf8").replace(/\s/g, "") || undefined; } catch { pythKey = undefined; }
  if (!pythKey && !process.env.SOL_PRICE_USD) log("WARNING no Pyth key file (PYTH_KEY_FILE, default ~/.pyth): using the public Hermes endpoint without a key");
  let price: { usd: number; atMs: number; publishTime: number } | null = null, priceErr = "", lastPriceErrLog = 0;
  async function solUsd(maxCacheMs: number, needed: boolean): Promise<number | null> {
    if (process.env.SOL_PRICE_USD) { const x = Number(process.env.SOL_PRICE_USD); if (!(x >= 1 && x <= 100_000)) throw new Error("SOL_PRICE_USD out of range"); return x; }
    const now = Date.now();
    if (!price || now - price.atMs > maxCacheMs) {
      try {
        const { update } = await fetchHermesLatest([PYTH_SOL_USD_FEED_ID], { apiKey: pythKey, url: process.env.HERMES_URL, timeoutMs: 3_000 });
        const u = update.updates[0];
        if (u.priceE6 === null || u.confE6 === null || u.priceE6 <= 0n) throw new Error("unusable price");
        const usd = Number(u.priceE6) / 1e6, confBps = (Number(u.confE6) / Number(u.priceE6)) * 1e4;
        if (!(usd >= 1 && usd <= 100_000)) throw new Error(`price $${usd} outside the sanity band`);
        if (confBps > PRICE_MAX_CONF_BPS) throw new Error(`confidence ${confBps.toFixed(0)} bps > ${PRICE_MAX_CONF_BPS}`);
        price = { usd, atMs: now, publishTime: Number(u.publishTime) }; priceErr = "";
      } catch (e) { priceErr = errText(e).slice(0, 160); }
    }
    const ageS = price ? Date.now() / 1000 - price.publishTime : Infinity;
    if (!price || ageS > PRICE_MAX_AGE_S) {
      if (needed && Date.now() - lastPriceErrLog > 30_000) { lastPriceErrLog = Date.now(); log(`ALARM no fresh SOL/USD (${priceErr || `publish time ${Math.round(ageS)}s old`}): not bidding / not starting`); }
      return null;
    }
    return price.usd;
  }

  // ---- transactions
  let sendFailStreak = 0;
  async function sendTx(what: string, kind: string, ixs: TransactionInstruction[], signers: Keypair[], cu: number): Promise<string> {
    if (!LIVE || !bidder) throw new Error("BUG: sendTx in dry-run");
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
    const pre = [ComputeBudgetProgram.setComputeUnitLimit({ units: cu })];
    if (PRIORITY > 0) pre.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY }));
    const tx = new Transaction({ feePayer: bidder.publicKey, blockhash, lastValidBlockHeight }).add(...pre, ...ixs);
    tx.sign(bidder, ...signers);
    const raw = tx.serialize(), sig = bs58.encode(tx.signature!);
    const estimate = (1 + signers.length) * LAMPORTS_PER_SIGNATURE + Math.ceil((PRIORITY * cu) / 1e6), atMs = Date.now();
    ledger.charge(kind, estimate, 1, atMs);
    ledger.flush(true);   // the charge must survive a kill -9 right after the send
    const refund = () => ledger.charge(kind, -estimate, -1, atMs);
    let lastSend = 0, first = true;
    for (;;) {
      if (Date.now() - lastSend > 2_000) {
        lastSend = Date.now();
        try { await conn.sendRawTransaction(raw, { skipPreflight: !first, preflightCommitment: "confirmed", maxRetries: 0 }); } catch (e) {
          const s = errText(e);
          if (first && /simulation failed|custom program error|InstructionError|insufficient|already in use/i.test(s) && !/already been processed|AlreadyProcessed|Blockhash not found/i.test(s)) {
            refund(); stats.txFailed++; sendFailStreak++;
            throw new TxFailed(customCode(e), `${what}: preflight failed: ${s.slice(0, 300)}`);
          } // else transport error / already processed: keep polling
        }
        first = false;
      }
      // The transaction may still land: the ONLY ways out of this loop are confirmed / failed / expired. A read error
      // (429, timeout) is retried here — leaving early would let the next tick send a second, irrevocable, top-up.
      let st, height: number | null = null;
      try {
        st = (await conn.getSignatureStatuses([sig])).value[0];
        if (!st) height = await conn.getBlockHeight("confirmed");
      } catch { await sleep(800); continue; }
      if (st) {
        if (st.err) { settler?.add(sig, kind, estimate, atMs); stats.txFailed++; sendFailStreak++; stats.feeLamports += estimate; throw new TxFailed(customCode(st.err), `${what}: tx ${sig} failed on-chain: ${JSON.stringify(st.err)}`); }
        if (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized") { settler?.add(sig, kind, estimate, atMs); stats.feeLamports += estimate; sendFailStreak = 0; return sig; }
      } else if (height !== null && height > lastValidBlockHeight) {
        let fin;
        try { fin = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: true })).value[0]; } catch { await sleep(800); continue; }
        if (fin && !fin.err) { settler?.add(sig, kind, estimate, atMs); stats.feeLamports += estimate; sendFailStreak = 0; return sig; }
        if (fin?.err) { settler?.add(sig, kind, estimate, atMs); stats.txFailed++; stats.feeLamports += estimate; throw new TxFailed(customCode(fin.err), `${what}: tx ${sig} failed on-chain: ${JSON.stringify(fin.err)}`); }
        refund(); stats.txExpired++; sendFailStreak++;
        throw new TxExpired(`${what}: blockhash expired without landing`);
      }
      await sleep(400);
    }
  }
  /** wrap instructions so that the wSOL ATA holds at least `need` */
  const wrapIxs = (need: bigint, ataExists: boolean, ataBal: bigint): TransactionInstruction[] => {
    const ixs: TransactionInstruction[] = [];
    if (!ataExists) ixs.push(createAssociatedTokenAccountIdempotentInstruction(me, wsolAta, me, NATIVE_MINT));
    if (ataBal < need) ixs.push(SystemProgram.transfer({ fromPubkey: me, toPubkey: wsolAta, lamports: need - ataBal }), createSyncNativeInstruction(wsolAta));
    return ixs;
  };

  // ---- claims
  const pending = new Map<string, PendingClaim>();
  let lastSweepMs = 0;
  async function sweep() {
    lastSweepMs = Date.now();
    if (!haveKey) return;
    try {
      const rows = await discoverBidReceipts(conn, RM, { bidder: me });
      for (const r of rows) {
        const t = targets.find((x) => x.cfgPk.equals(r.data.cfg));
        if (t && !pending.has(r.address.toBase58())) pending.set(r.address.toBase58(), { t, receipt: r.address, epochAcc: r.data.epochAcc, amount: r.data.amount });
      }
      if (rows.length) log(`sweep: ${rows.length} live bid receipt(s) of ours on chain, ${pending.size} tracked for claiming`);
    } catch (e) { log(`WARNING receipt sweep failed: ${errText(e).slice(0, 140)}`); }
  }

  /** DRY "would ..." lines are printed when they change, not every tick */
  const dry = (t: Target, line: string) => { if (line !== t.lastDry) { t.lastDry = line; log(line); } };

  // ---- one tick
  let health = { code: 0, note: "starting" }, lastInvAlarmMs = 0, nativeBal = 0n, wsolBal = 0n, quoteBal = 0n, lastUsd: number | null = null, ticks = 0, tickErrors = 0;
  async function tick() {
    ticks++;
    // read 1: bidder, wSOL ATA, quote ATAs, every cfg + market — one call, one slot
    const keys1 = [me, wsolAta, ...quoteAtas.map((q) => q.ata), ...targets.flatMap((t) => [t.cfgPk, t.market])];
    const r1 = await conn.getMultipleAccountsInfoAndContext(keys1, "confirmed");
    let slot = BigInt(r1.context.slot);
    const a1 = r1.value;
    nativeBal = BigInt(a1[0]?.lamports ?? 0);
    const ataExists = !!a1[1] && a1[1].data.length >= 72;
    wsolBal = ataExists ? Buffer.from(a1[1]!.data).readBigUInt64LE(64) : 0n;
    const quoteAtaExists = new Map<string, boolean>();
    quoteBal = 0n;
    quoteAtas.forEach((q, i) => { const a = a1[2 + i]; const ok = !!a && a.data.length >= 72; quoteAtaExists.set(q.ata.toBase58(), ok); if (ok) quoteBal += Buffer.from(a!.data).readBigUInt64LE(64); });
    const off = 2 + quoteAtas.length;
    const views = targets.map((t, i) => {
      const c = a1[off + 2 * i], m = a1[off + 2 * i + 1];
      const mAbi = m ? abiOfSize("market", m.data.length) : null;   // r4 (416 B) or v2 (360 B): rewardAccrued sits at a different offset
      if (!c || !m || !mAbi) return null;
      return { t, cfg: parseRewardCfg(Buffer.from(c.data)), rewardAccrued: Buffer.from(m.data).readBigUInt64LE(LEAN_ABI[mAbi].mkt.rewardAccrued) };
    });
    // read 2 (only when needed): active epochs + our receipt candidates, and the epochs of pending claims
    const actives = views.filter((v): v is NonNullable<typeof v> => !!v && v.cfg.activeQuote > 0n && !!v.cfg.activeEpochAcc);
    const claimEpochs = [...new Set([...pending.values()].map((p) => p.epochAcc.toBase58()))].map((s) => new PublicKey(s));
    const keys2 = [...actives.flatMap((v) => [v.cfg.activeEpochAcc!, ...Array.from({ length: RECEIPT_SLOTS }, (_, k) => receiptKp(v.cfg.activeEpochAcc!, k).publicKey)]), ...claimEpochs];
    const epochOf = new Map<string, EpochState>();
    const receiptOf = new Map<string, { kp: Keypair; amount: bigint; exists: boolean }>();
    if (keys2.length) {
      const r2 = await conn.getMultipleAccountsInfoAndContext(keys2, "confirmed");
      if (BigInt(r2.context.slot) > slot) slot = BigInt(r2.context.slot);
      const tryEpoch = (pk: PublicKey, a: (typeof r2.value)[number]) => { if (a && a.owner.equals(RM) && a.data.length === EPOCH_SIZE) { try { epochOf.set(pk.toBase58(), parseEpochState(Buffer.from(a.data))); } catch { /* not initialised */ } } };
      actives.forEach((v, i) => {
        const o = i * (1 + RECEIPT_SLOTS), ep = v.cfg.activeEpochAcc!;
        tryEpoch(ep, r2.value[o]);
        let fresh: Keypair | null = null;
        for (let k = 0; k < RECEIPT_SLOTS; k++) {
          const a = r2.value[o + 1 + k], kp = receiptKp(ep, k);
          if (a && a.owner.equals(RM) && a.data.length === BIDDER_SIZE) {
            try {
              const rc = parseBidReceipt(Buffer.from(a.data));
              if (rc.cfg.equals(v.t.cfgPk) && rc.epochAcc.equals(ep) && rc.bidder.equals(me)) { receiptOf.set(ep.toBase58(), { kp, amount: rc.amount, exists: true }); return; }
            } catch { /* claimed ("DEAD") or foreign: try the next slot */ }
          } else if (!a && !fresh) fresh = kp;
        }
        if (fresh) receiptOf.set(ep.toBase58(), { kp: fresh, amount: 0n, exists: false });
      });
      claimEpochs.forEach((pk, i) => tryEpoch(pk, r2.value[actives.length * (1 + RECEIPT_SLOTS) + i]));
    }

    const needPrice = views.some((v) => v && (v.cfg.activeQuote > 0n || v.cfg.rolloverQuote + v.rewardAccrued >= v.cfg.minBatchQuote));
    // idle: a slow refresh for the heartbeat only (a price older than PRICE_MAX_AGE_S is never used: it is re-fetched the moment it is needed)
    const usd = await solUsd(needPrice ? 5_000 : 60_000, needPrice);
    lastUsd = usd ?? lastUsd;
    // wSOL we can commit: the ATA balance + SOL above the reserve. Without a key (DRY) inventory is assumed unlimited.
    const inventory = () => (haveKey ? wsolBal + (nativeBal > SOL_RESERVE ? nativeBal - SOL_RESERVE : 0n) : 1n << 60n);
    const startLamports = EPOCH_RENT_LAMPORTS + 3 * LAMPORTS_PER_SIGNATURE;
    const policy: BidderPolicy = { ...POLICY, startCostUsd: usd === null ? 0 : (startLamports / 1e9) * usd };
    const snap = ledger.snapshot();
    const hardStop = snap.tokens < -BUDGET_LAMPORTS;   // spent a whole extra day's budget: stop everything but claims
    let degraded = usd === null && needPrice ? "no SOL/USD price" : "", expectedNeed = 0n;

    for (const v of views) {
      if (!v) continue;
      const { t, cfg } = v;
      const ep = cfg.activeQuote > 0n && cfg.activeEpochAcc ? cfg.activeEpochAcc : null;
      const epoch = ep ? epochOf.get(ep.toBase58()) ?? null : null;
      const rec = ep ? receiptOf.get(ep.toBase58()) : undefined;
      const act: TickAction = planBidderTick({
        slot, cfg: { ...cfg, quoteDecimals: cfg.quoteDecimals, targetDecimals: cfg.targetDecimals }, rewardAccrued: v.rewardAccrued, epoch,
        ourBid: rec?.amount ?? 0n, targetUsd: usd, inventory: inventory(), budgetExhausted: !canAfford(startLamports),
      }, policy);
      // inventory needed to defend this cfg's next pot at full size (alarm only)
      if (usd !== null) {
        const pot = epoch ? epoch.quotePot : cfg.rolloverQuote + v.rewardAccrued > cfg.minBatchQuote ? cfg.rolloverQuote + v.rewardAccrued : cfg.minBatchQuote;
        const vb = epoch ? epoch.virtBids : rewardVirtBids(pot, cfg.reserveRateE6);
        const fv = quoteValueInTarget(pot, cfg.quoteDecimals, cfg.targetDecimals, usd);
        const want = (fv * BigInt(Math.round(BID_FRACTION * 1e6))) / 1_000_000n - vb - (epoch ? epoch.totalBids : 0n);
        if (want > 0n) expectedNeed += want;
      }
      const tag = `${t.sym}${epoch && ep ? ` epoch ${epoch.epochId}` : ""}`;
      const describe = act.kind === "wait" ? `wait: ${act.why}` : act.kind;
      if (describe !== t.lastWhy) {
        t.lastWhy = describe;
        const potNow = epoch ? epoch.quotePot : cfg.rolloverQuote + v.rewardAccrued;
        log(`${tag}: ${describe} | pot $${(Number(potNow) / 10 ** cfg.quoteDecimals).toFixed(6)}${epoch ? ` Bvirt ${epoch.virtBids} bids ${epoch.totalBids} (ours ${rec?.amount ?? 0n}) slot ${slot}/${epoch.endSlot}` : ` (accrued ${v.rewardAccrued} + rollover ${cfg.rolloverQuote}, minBatch ${cfg.minBatchQuote}) rate ${cfg.reserveRateE6}`}${usd !== null ? ` SOL $${usd.toFixed(3)}` : ""}`);
      }
      const lim = act.kind === "settle" ? undefined : act.sizing?.limitedBy;
      if (lim === "inventory" || lim === "maxBid") degraded ||= `${t.sym}: bid limited by ${lim} (pot under-defended)`;
      if (act.kind === "wait") continue;
      if (hardStop) { degraded = "budget hard stop"; continue; }
      const px = usd as number; // start / bid are never planned without a price
      try {
        if (act.kind === "settle") {
          // somebody has to settle; we do it when we hold a receipt or can afford the fee
          if (!rec?.exists && !canAfford(LAMPORTS_PER_SIGNATURE)) continue;
          const ix = rewardSettleEpoch(RM, { cfg: t.cfgPk, epochAcc: ep!, targetEscrow: cfg.targetEscrow, targetMint: cfg.targetMint, burnSink: cfg.burnSinkTok, burnMode: cfg.burnMode as 0 | 1, targetTokProg: cfg.targetTokProg });
          if (!LIVE) { dry(t, `${tag}: DRY would SettleEpoch (bids ${epoch!.totalBids}, Bvirt ${epoch!.virtBids})`); continue; }
          const sig = await sendTx(`${tag} SettleEpoch`, "settle", [ix], [], CU_LIMIT.settle);
          stats.epochsSettled++;
          log(`${tag}: SettleEpoch ${sig}`);
          if (rec?.exists) pending.set(rec.kp.publicKey.toBase58(), { t, receipt: rec.kp.publicKey, epochAcc: ep!, amount: rec.amount });
        } else if (act.kind === "bid") {
          const r = rec ?? null;
          if (!r) { log(`ALARM ${tag}: no usable receipt address (all ${RECEIPT_SLOTS} candidates occupied): cannot bid`); degraded ||= "no receipt address"; continue; }
          const rival = attackerBestResponse(Number(act.fairValue), Number(epoch!.totalBids + act.amount + epoch!.virtBids));
          const what = `bid ${act.amount} lamports ($${targetValueUsd(act.amount, cfg.targetDecimals, px).toFixed(4)}) -> ours ${act.sizing.target}, total ${epoch!.totalBids + act.amount} + Bvirt ${epoch!.virtBids} = ${(Number(epoch!.totalBids + act.amount + epoch!.virtBids) / Number(act.fairValue) * 100).toFixed(1)}% of fair value ${act.fairValue}${act.sizing.limitedBy !== "none" ? ` [limited by ${act.sizing.limitedBy}, wanted ${act.sizing.wanted}]` : ""}; a rival's best response now nets ${(rival.recoveredFraction * 100).toFixed(2)}% of the pot`;
          if (!LIVE) { dry(t, `${tag}: DRY would SubmitBid ${what}`); continue; }
          const ixs = [...wrapIxs(act.amount, ataExists, wsolBal)];
          if (!r.exists) ixs.push(SystemProgram.createAccount({ fromPubkey: me, newAccountPubkey: r.kp.publicKey, lamports: BID_RECEIPT_RENT_LAMPORTS, space: BIDDER_SIZE, programId: RM }));
          ixs.push(rewardSubmitBid(RM, { cfg: t.cfgPk, epochAcc: ep!, bidReceipt: r.kp.publicKey, bidder: me, bidderTargetTok: wsolAta, targetEscrow: cfg.targetEscrow, targetMint: cfg.targetMint, amount: act.amount, targetTokProg: cfg.targetTokProg, receiptSigns: !r.exists }));
          const sig = await sendTx(`${tag} SubmitBid`, "bid", ixs, r.exists ? [] : [r.kp], CU_LIMIT.bid);
          stats.bids++; stats.bidAtoms = (BigInt(stats.bidAtoms) + act.amount).toString(); stats.usdPaid += targetValueUsd(act.amount, cfg.targetDecimals, px);
          pending.set(r.kp.publicKey.toBase58(), { t, receipt: r.kp.publicKey, epochAcc: ep!, amount: act.sizing.target });
          log(`${tag}: SubmitBid ${sig} — ${what}`);
        } else if (act.kind === "start") {
          const what = `pot $${(Number(act.pot) / 10 ** cfg.quoteDecimals).toFixed(6)} Bvirt ${act.virtBids}${act.bid > 0n ? ` + bid ${act.bid} lamports ($${targetValueUsd(act.bid, cfg.targetDecimals, px).toFixed(4)}, total ${(Number(act.bid + act.virtBids) / Number(act.fairValue) * 100).toFixed(1)}% of fair value ${act.fairValue})` : " (no bid needed: reserve already at target)"}; expected net $${act.expectedNetUsd.toFixed(4)} after $${policy.startCostUsd.toFixed(4)} start cost`;
          if (!LIVE) { dry(t, `${tag}: DRY would StartEpoch ${what}`); continue; }
          const epochKp = Keypair.generate();
          const ixs: TransactionInstruction[] = [
            SystemProgram.createAccount({ fromPubkey: me, newAccountPubkey: epochKp.publicKey, lamports: EPOCH_RENT_LAMPORTS, space: EPOCH_SIZE, programId: RM }),
            rewardStartEpoch(RM, { cfg: t.cfgPk, epochAcc: epochKp.publicKey, dex: DEX, market: t.market, quoteMint: cfg.quoteMint, dexVault: t.dexVault, quoteVault: cfg.quoteVault, percolator: P }),
          ];
          const signers = [epochKp];
          let rk: Keypair | null = null;
          if (act.bid > 0n) {
            rk = receiptKp(epochKp.publicKey, 0);
            ixs.push(...wrapIxs(act.bid, ataExists, wsolBal),
              SystemProgram.createAccount({ fromPubkey: me, newAccountPubkey: rk.publicKey, lamports: BID_RECEIPT_RENT_LAMPORTS, space: BIDDER_SIZE, programId: RM }),
              rewardSubmitBid(RM, { cfg: t.cfgPk, epochAcc: epochKp.publicKey, bidReceipt: rk.publicKey, bidder: me, bidderTargetTok: wsolAta, targetEscrow: cfg.targetEscrow, targetMint: cfg.targetMint, amount: act.bid, targetTokProg: cfg.targetTokProg }));
            signers.push(rk);
          }
          const sig = await sendTx(`${tag} StartEpoch`, "start", ixs, signers, CU_LIMIT.start);
          ledger.charge("epoch-rent", EPOCH_RENT_LAMPORTS, 0);
          stats.epochsStarted++; stats.rentLamports += EPOCH_RENT_LAMPORTS;
          if (rk) {
            stats.bids++; stats.bidAtoms = (BigInt(stats.bidAtoms) + act.bid).toString(); stats.usdPaid += targetValueUsd(act.bid, cfg.targetDecimals, px);
            pending.set(rk.publicKey.toBase58(), { t, receipt: rk.publicKey, epochAcc: epochKp.publicKey, amount: act.bid });
          }
          log(`${tag}: StartEpoch ${sig} — ${what} (epoch ${epochKp.publicKey.toBase58()})`);
        }
        // balances moved: the next cfg of this tick must not plan on stale inventory
        if (act.kind !== "settle") { const b = await conn.getMultipleAccountsInfo([me, wsolAta], "confirmed"); nativeBal = BigInt(b[0]?.lamports ?? 0); wsolBal = b[1] && b[1].data.length >= 72 ? Buffer.from(b[1].data).readBigUInt64LE(64) : 0n; }
        t.lastWhy = "";
      } catch (e) {
        t.lastWhy = "";
        if (e instanceof TxFailed) log(`${tag}: ${act.kind} failed (${codeName(e.code)}): ${e.message.slice(0, 260)}`);
        else if (e instanceof TxExpired) log(`${tag}: ${e.message}`);
        else throw e;
      } finally { saveStats(); }
    }

    // ---- claims: every tracked receipt whose epoch is settled
    for (const [key, pc] of [...pending]) {
      const e = epochOf.get(pc.epochAcc.toBase58());
      if (!e || !e.settled) continue;   // not settled yet (or read next tick)
      const cfg = pc.t.cfg0;
      const payout = rewardPayout(e.quotePot, pc.amount, e.totalBids, e.virtBids);
      const tag = `${pc.t.sym} epoch ${e.epochId}`;
      if (!LIVE) { log(`${tag}: DRY would ClaimQuote receipt ${key} (bid ${pc.amount} -> $${(Number(payout) / 10 ** cfg.quoteDecimals).toFixed(6)})`); pending.delete(key); continue; }
      try {
        const ixs: TransactionInstruction[] = [];
        if (!quoteAtaExists.get(pc.t.quoteAta.toBase58())) ixs.push(createAssociatedTokenAccountIdempotentInstruction(me, pc.t.quoteAta, me, cfg.quoteMint));
        ixs.push(rewardClaimQuote(RM, { cfg: pc.t.cfgPk, epochAcc: pc.epochAcc, bidReceipt: pc.receipt, bidder: me, quoteVault: cfg.quoteVault, bidderQuoteTok: pc.t.quoteAta, quoteMint: cfg.quoteMint }));
        // the receipt amount on chain is the truth: re-read it right before claiming (a top-up may have landed late)
        const ra = await conn.getAccountInfo(pc.receipt, "confirmed");
        let amt = pc.amount;
        try { if (ra) amt = parseBidReceipt(Buffer.from(ra.data)).amount; else { pending.delete(key); continue; } } catch { pending.delete(key); continue; }
        const pay = rewardPayout(e.quotePot, amt, e.totalBids, e.virtBids);
        const sig = await sendTx(`${tag} ClaimQuote`, "claim", ixs, [], CU_LIMIT.claim);
        pending.delete(key);
        stats.claims++; stats.usdReceived += Number(pay) / 10 ** cfg.quoteDecimals;
        const paidUsd = lastUsd !== null ? targetValueUsd(amt, cfg.targetDecimals, lastUsd) : NaN;
        log(`${tag}: ClaimQuote ${sig} — bid ${amt} lamports (~$${paidUsd.toFixed(4)}) of ${e.totalBids} + Bvirt ${e.virtBids} -> received $${(Number(pay) / 10 ** cfg.quoteDecimals).toFixed(6)} of the $${(Number(e.quotePot) / 10 ** cfg.quoteDecimals).toFixed(6)} pot (${(Number(pay) / Number(e.quotePot) * 100).toFixed(2)}%), PnL ~$${(Number(pay) / 10 ** cfg.quoteDecimals - paidUsd).toFixed(4)}`);
      } catch (e2) {
        if (e2 instanceof TxFailed) { log(`${tag}: ClaimQuote failed (${codeName(e2.code)}): ${e2.message.slice(0, 200)}`); if (e2.code !== null) pending.delete(key); }
        else if (e2 instanceof TxExpired) log(`${tag}: ${e2.message}`);
        else throw e2;
      } finally { saveStats(); }
    }

    // ---- inventory alarm + health
    if (haveKey && expectedNeed > inventory()) {
      degraded ||= "inventory below the next expected bids";
      if (Date.now() - lastInvAlarmMs > 600_000) { lastInvAlarmMs = Date.now(); log(`ALARM inventory ${SOLf(inventory())} SOL (wSOL ${SOLf(wsolBal)} + SOL ${SOLf(nativeBal)} - reserve ${SOLf(SOL_RESERVE)}) < next expected bids ${SOLf(expectedNeed)} SOL: top the bidder up (${me.toBase58()})`); }
    }
    if (!canAfford(startLamports)) degraded ||= "budget: no epoch starts";
    health = sendFailStreak >= 3 ? { code: 2, note: `${sendFailStreak} transactions failed in a row` } : degraded ? { code: 1, note: degraded } : { code: 0, note: "ok" };
  }

  function heartbeat() {
    const s = stats, usd = lastUsd ?? 0;
    const solSpent = s.feeLamports + s.rentLamports;
    const net = s.usdReceived - s.usdPaid - (solSpent / 1e9) * usd;
    log(`heartbeat${LIVE ? "" : " [DRY]"}: since ${s.since}: epochs started ${s.epochsStarted} settled ${s.epochsSettled}, bids ${s.bids} (${SOLf(BigInt(s.bidAtoms))} wSOL, $${s.usdPaid.toFixed(4)} paid), claims ${s.claims} ($${s.usdReceived.toFixed(4)} received), ` +
      `SOL spent ${SOLf(solSpent)} (fees ${SOLf(s.feeLamports)} + epoch rent ${SOLf(s.rentLamports)}), net PnL $${net.toFixed(4)}; tx failed ${s.txFailed} expired ${s.txExpired}; ` +
      `inventory: SOL ${SOLf(nativeBal)} wSOL ${SOLf(wsolBal)} quote ${(Number(quoteBal) / 1e6).toFixed(6)}; pending claims ${pending.size}; health ${health.code} (${health.note}); ticks ${ticks} errors ${tickErrors}`);
    log(`heartbeat: ${ledger.line(usd)}${settler ? `; ${settler.line()}` : ""}`);
  }
  function writeHealth() {
    if (!LIVE && !process.env.HEALTH_FILE) return;
    try { writeJsonAtomic(healthFile, { ...health, pid: process.pid, updatedMs: Date.now(), live: LIVE, bidder: me.toBase58(), cfgs: targets.map((t) => t.sym), solLamports: nativeBal, wsolLamports: wsolBal, quoteAtoms: quoteBal, pendingClaims: pending.size, stats }); }
    catch (e) { log(`WARNING cannot write health file: ${errText(e).slice(0, 100)}`); }
  }

  log(`${LIVE ? "LIVE" : "DRY (no transactions)"} on ${cluster}: manifest ${maniPath}, reward module ${RM.toBase58()}, bidder ${me.toBase58()}${haveKey ? "" : " (placeholder)"}, cfgs ${targets.map((t) => `${t.sym}=${t.cfgPk.toBase58()} (epoch ${t.cfg0.epochSlots} slots, minBatch ${t.cfg0.minBatchQuote})`).join(", ")}`);
  log(`policy: total >= ${BID_FRACTION} x fair value (contest ${POLICY.contestFraction}), max bid $${POLICY.maxBidUsd}/epoch, start ${POLICY.startMode} (min net $${POLICY.minStartNetUsd}), budget ${SOLf(BUDGET_LAMPORTS)} SOL/day, SOL reserve ${SOLf(SOL_RESERVE)}, tick ${TICK_MS} ms; lock ${LIVE ? lockFile : "-"} health ${healthFile} stats ${stateFile}`);

  let stop = false;
  const onSig = (s: string) => { if (!stop) { stop = true; log(`${s}: stopping after the current tick`); } };
  process.on("SIGINT", () => onSig("SIGINT")); process.on("SIGTERM", () => onSig("SIGTERM"));
  const t0 = Date.now();
  let lastBeat = Date.now(), lastErrLog = 0;
  try {
    await sweep();
    while (!stop) {
      const tickStart = Date.now();
      try { await tick(); } catch (e) {
        tickErrors++;
        if (Date.now() - lastErrLog > 10_000) { lastErrLog = Date.now(); log(`WARNING tick failed: ${errText(e).slice(0, 300)}`); }
        health = { code: tickErrors > 5 && health.code < 2 ? 1 : health.code, note: `tick error: ${errText(e).slice(0, 80)}` };
      }
      writeHealth();
      if (Date.now() - lastSweepMs > SWEEP_MS) await sweep();
      if (Date.now() - lastBeat > HEARTBEAT_MS) { lastBeat = Date.now(); heartbeat(); }
      if (ONCE || (RUN_MS > 0 && Date.now() - t0 > RUN_MS)) break;
      const left = TICK_MS - (Date.now() - tickStart);
      for (let w = 0; w < left && !stop; w += 100) await sleep(Math.min(100, left - w));
    }
  } finally {
    heartbeat();
    if (settler) await settler.drain(20_000).catch(() => undefined);
    ledger.flush(true); saveStats();
    release();
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(`${new Date().toISOString()} [reward-bidder] ERR ${errText(e).slice(0, 600)}`); process.exit(1); });
