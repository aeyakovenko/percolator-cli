/**
 * ORACLE_SOURCE=pyth for the quote keeper: the mark is driven by REAL Pyth prices through the oracle_adapter.
 *
 *   pythCheckedSource   a SpotSource whose price IS the Pyth price (Hermes latest), accepted only when Coinbase/Kraken
 *                       agree with it within `maxDisagreeBps` (default 50), it is fresh, and its confidence is inside the
 *                       adapter's bound. Anything else = no reading (logged loudly) -> the keeper neither posts nor cranks.
 *   PythAdapterPusher   one lazy push = [post that exact Hermes update on-chain (FULL verification), adapter Crank,
 *                       extra instructions (the AMM Custom feed write)], packed into as few transactions as fit:
 *                         tx 1: createAccountWithSeed + init_encoded_vaa + write_encoded_vaa + verify_encoded_vaa_v1
 *                         tx 2: update_price_feed + close_encoded_vaa + adapter Crank + extras        (crank LAST)
 *                       When the on-chain price-feed account is already as new as (or within `reuseBps` of) the update
 *                       and still inside the adapter's maxFeedAge, the post is skipped: ONE transaction (crank + extras).
 *
 * Cost: 5,000 lamports per signature, no priority fee, the scratch encoded-VAA account's rent is returned by the close
 * in tx 2. A stranded scratch account (tx 2 failed) is closed by the next push or by sweep().
 * The scratch address is public (payer + seed): if a third party sends lamports to it, the next post takes the account
 * over ([top-up transfer] + System AllocateWithSeed instead of createAccountWithSeed) and the close returns those
 * lamports to the payer too. See PythScratchState in pyth.ts.
 *
 * READ-YOUR-WRITES (the 2026-12-09 mainnet failures): tx 2 only works on a bank that contains tx 1. The RPC endpoint is a
 * pool of nodes: the node that answers getSignatureStatuses ("tx 1 confirmed in slot S") is not always the node that
 * preflights tx 2 a few ms later, and a node still before slot S simulates tx 2 without tx 1 -> the Pyth receiver's
 * WrongVaaOwner 6013 (0x177d: no scratch account yet) or, when an older stranded scratch is being replaced,
 * InvalidPriceUpdate 6002 (0x1772: the new merkle proof against the OLD VAA). The transaction was never broadcast, the
 * verified scratch stayed behind and the price account aged. So the pusher does its own preflight: simulateTransaction
 * with minContextSlot = the highest slot one of its own transactions was confirmed in, or the context slot of the
 * blockhash it signed with when that is higher (the node answers -32016 "Minimum
 * context slot has not been reached" instead of simulating on an old bank; retried for `preflightWaitMs`, then the
 * transaction is sent WITHOUT preflight: the leader always has tx 1), then sendRawTransaction with skipPreflight. A
 * program error of that simulation is real and is thrown with nothing sent. The account read of a push uses the same
 * minContextSlot, so a push never plans on a state older than its own last transaction.
 */
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { FEED_TYPE } from "./constants.js";
import { ADAPTER_CFG_SIZE } from "./constants.js";
import { adapterCrank, deriveOracleAuth } from "./instructions.js";
import { parseAdapterConfig, type AdapterConfig, type Market } from "./parsers.js";
import {
  adapterCrankStep, adapterPythReject, classifyPythScratch, derivePythPriceFeedAccount, encodedVaaAddress, fetchHermesLatest, maskPythSecrets, parsePriceUpdateV2, planPythPost,
  wormholeCloseEncodedVaa, ENCODED_VAA_HEADER, DEFAULT_PYTH_SHARD_ID, DEFAULT_PYTH_TREASURY_ID, PYTH_POST_CU, PYTH_RECEIVER_PROGRAM_ID,
  type HermesOptions, type PythAccumulatorUpdate, type PythFeedUpdate, type PriceUpdateV2, type PythScratchState,
} from "./pyth.js";
import type { SourceReading, SpotSource } from "./spot-source.js";

export const DEFAULT_PYTH_DISAGREE_BPS = 50;
/** a Hermes update older than this (publish_time vs wall clock) is not used */
export const DEFAULT_PYTH_MAX_PUBLISH_AGE_SEC = 15;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** JSON-RPC -32016: the node's bank at the requested commitment is older than `minContextSlot` (web3.js keeps only the text) */
export const isMinContextSlotError = (e: unknown): boolean => /minimum context slot/i.test(String((e as Error)?.message ?? e)) || (e as { code?: number } | null)?.code === -32016;
/** A preflight (simulateTransaction) that failed IN A PROGRAM: nothing was sent. `logs` = the complete simulation logs. */
export class PythPreflightError extends Error {
  constructor(readonly err: unknown, readonly logs: string[]) {
    const custom = /"Custom":(\d+)/.exec(JSON.stringify(err))?.[1];
    super(`Simulation failed: ${JSON.stringify(err)}${custom ? ` (custom program error: 0x${Number(custom).toString(16)})` : ""}; logs: ${JSON.stringify(logs.filter((l) => !/ComputeBudget1{31}/.test(l)).slice(-8))}`);
    this.name = "PythPreflightError";
  }
}
/** Bound an RPC call: keeper ticks are sequential, so one hung request must never outlast the staleness window. */
function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  const timer = new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(`${what} timed out after ${ms} ms`)), ms); });
  return Promise.race([p, timer]).finally(() => clearTimeout(t));
}
const usd = (n: bigint) => (Number(n) / 1e6).toFixed(2);

// ---------------------------------------------------------------- pure cross-check
export interface PythCrossCheck { ok: boolean; reason: string; maxDevBps: number; used: string[] }
/**
 * Is a Pyth price acceptable? `exchanges` = name -> independent spot (USD) or null (down).
 *   - at least `minExchanges` (default 1) exchange readings, each within `maxDisagreeBps` of the Pyth price;
 *   - publish_time not older than `maxPublishAgeSec` and not more than 30 s in the future;
 *   - confidence <= maxConfBps of the price (the adapter would fail the crank with feedWideConf otherwise).
 */
export function pythCrossCheck(i: {
  priceE6: bigint | null; confE6: bigint | null; publishTime: bigint; nowMs: number; exchanges: Record<string, number | null>;
  maxDisagreeBps?: number; maxPublishAgeSec?: number; maxConfBps?: bigint; minExchanges?: number;
}): PythCrossCheck {
  const maxDis = i.maxDisagreeBps ?? DEFAULT_PYTH_DISAGREE_BPS, maxAge = i.maxPublishAgeSec ?? DEFAULT_PYTH_MAX_PUBLISH_AGE_SEC;
  const bad = (reason: string, maxDevBps = NaN, used: string[] = []): PythCrossCheck => ({ ok: false, reason, maxDevBps, used });
  if (i.priceE6 === null || i.confE6 === null || i.priceE6 <= 0n) return bad("pyth price is not usable by the adapter (non-positive / out of range / exponent)");
  const age = Math.floor(i.nowMs / 1000) - Number(i.publishTime);
  if (age > maxAge) return bad(`pyth update is ${age}s old > ${maxAge}s`);
  if (age < -30) return bad(`pyth publish_time is ${-age}s in the future`);
  if (i.maxConfBps !== undefined && i.confE6 * 10_000n > i.priceE6 * i.maxConfBps) return bad(`pyth confidence ${(Number(i.confE6 * 1_000_000n / i.priceE6) / 100).toFixed(1)} bps > adapter bound ${i.maxConfBps} bps`);
  const p = Number(i.priceE6) / 1e6;
  const used: string[] = [];
  let maxDev = 0;
  for (const [name, x] of Object.entries(i.exchanges)) {
    if (x === null || !Number.isFinite(x) || x <= 0) continue;
    const dev = (Math.abs(p - x) / x) * 1e4;
    used.push(name);
    if (dev > maxDev) maxDev = dev;
    if (dev > maxDis) return bad(`pyth ${p} and ${name} ${x} DISAGREE by ${dev.toFixed(1)} bps > ${maxDis}`, dev, used);
  }
  if (used.length < (i.minExchanges ?? 1)) return bad(`only ${used.length} exchange reading(s) to cross-check against (need ${i.minExchanges ?? 1})`, maxDev, used);
  return { ok: true, reason: "", maxDevBps: maxDev, used };
}

/** Venue timestamps older than this drop the reading from the cross-check (same bound as the spot aggregator). */
export const DEFAULT_EXCHANGE_MAX_VENUE_AGE_MS = 60_000;
/**
 * An exchange reading usable for the Pyth cross-check, or null: fetched within 10 s AND, when the venue reports
 * a timestamp, that timestamp is at most `maxVenueAgeMs` old. A frozen venue (2026-12-19: the Coinbase Exchange
 * BTC-USD ticker stuck at a 16:04Z trade for over an hour) must not veto a Pyth price the other venues agree with.
 */
export function freshExchangePrice(r: SourceReading | null, nowMs: number, maxVenueAgeMs = DEFAULT_EXCHANGE_MAX_VENUE_AGE_MS): number | null {
  if (!r || nowMs - r.fetchedMs > 10_000) return null;
  if (r.tsMs !== null && (!Number.isFinite(r.tsMs) || nowMs - r.tsMs > maxVenueAgeMs)) return null;
  return r.price;
}

// ---------------------------------------------------------------- source
export interface PythCheckedReading {
  update: PythAccumulatorUpdate; feed: PythFeedUpdate; priceE6: bigint; confE6: bigint; fetchedMs: number; check: PythCrossCheck;
}
export interface PythCheckedSource extends SpotSource {
  /** the cross-checked update behind the most recent successful read (null after a failed read) */
  latest(): PythCheckedReading | null;
  readonly stats: { reads: number; ok: number; rejected: number; hermesErrors: number; maxDevBps: number };
}
export function pythCheckedSource(o: {
  feedId: string | Buffer; hermes?: HermesOptions; exchanges: SpotSource[];
  maxDisagreeBps?: number; maxPublishAgeSec?: number; maxConfBps?: bigint; minExchanges?: number;
  /** at most one Hermes fetch per this many ms (default 1000) */
  minFetchMs?: number; log?: (line: string) => void;
  /** test hook */
  fetchLatest?: typeof fetchHermesLatest;
}): PythCheckedSource {
  const log = (l: string) => (o.log ?? (() => undefined))(maskPythSecrets(l));
  const fid = Buffer.isBuffer(o.feedId) ? o.feedId : Buffer.from(o.feedId.replace(/^0x/, ""), "hex");
  const fetchLatest = o.fetchLatest ?? fetchHermesLatest;
  let latest: PythCheckedReading | null = null, lastNote = "", lastNoteMs = 0, lastFetchMs = 0;
  const stats = { reads: 0, ok: 0, rejected: 0, hermesErrors: 0, maxDevBps: 0 };
  // one line when a failure KIND starts, then at most one every 30 s (the text carries live prices, so it changes every poll)
  const note = (nowMs: number, kind: string, n: string) => { if (kind !== lastNote || nowMs - lastNoteMs >= 30_000) { lastNote = kind; lastNoteMs = nowMs; log(n); } };
  return {
    name: "pyth",
    stats,
    latest: () => latest,
    async read(nowMs: number): Promise<SourceReading | null> {
      if (latest !== null && nowMs - lastFetchMs < (o.minFetchMs ?? 1_000)) return { price: Number(latest.priceE6) / 1e6, tsMs: Number(latest.feed.publishTime) * 1000, fetchedMs: latest.fetchedMs };
      lastFetchMs = nowMs;
      stats.reads++;
      const [h, ...ex] = await Promise.all([
        fetchLatest([fid], o.hermes).catch((e) => new Error(maskPythSecrets((e as Error)?.message ?? e))),
        ...o.exchanges.map((x) => x.read(nowMs).catch(() => null)),
      ]);
      if (h instanceof Error) { stats.hermesErrors++; latest = null; note(nowMs, "hermes", `WARNING pyth source: ${h.message.slice(0, 160)}`); return null; }
      const feed = h.update.updates.find((u) => u.feedId.equals(fid))!;
      const exchanges: Record<string, number | null> = {};
      o.exchanges.forEach((x, i) => { exchanges[x.name] = freshExchangePrice(ex[i] as SourceReading | null, nowMs); });
      const check = pythCrossCheck({ priceE6: feed.priceE6, confE6: feed.confE6, publishTime: feed.publishTime, nowMs, exchanges,
        maxDisagreeBps: o.maxDisagreeBps, maxPublishAgeSec: o.maxPublishAgeSec, maxConfBps: o.maxConfBps, minExchanges: o.minExchanges });
      if (check.maxDevBps > stats.maxDevBps) stats.maxDevBps = check.maxDevBps;
      if (!check.ok) {
        stats.rejected++; latest = null;
        note(nowMs, "check", `ALARM PYTH CROSS-CHECK FAILED: ${check.reason} -> REFUSING to post or crank (the oracle goes stale and the AMM fails closed if this persists)`);
        return null;
      }
      if (lastNote) { log(`pyth source OK again (cross-checked against ${check.used.join("+")}, max deviation ${check.maxDevBps.toFixed(1)} bps)`); lastNote = ""; }
      stats.ok++;
      latest = { update: h.update, feed, priceE6: feed.priceE6!, confE6: feed.confE6!, fetchedMs: h.fetchedMs, check };
      return { price: Number(latest.priceE6) / 1e6, tsMs: Number(feed.publishTime) * 1000, fetchedMs: h.fetchedMs };
    },
  };
}

// ---------------------------------------------------------------- transaction packing
const MAX_TX_BYTES = 1232;
/** Serialized size of a legacy transaction holding `ixs` (+ the compute-budget limit AND price instructions — room for an
 *  optional priority fee is always reserved, so enabling one can never overflow a packed transaction), or Infinity. */
export function legacyTxSize(payer: PublicKey, ixs: TransactionInstruction[]): number {
  try {
    const tx = new Transaction({ feePayer: payer, recentBlockhash: "11111111111111111111111111111111" })
      .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), ...ixs);
    const msg = tx.compileMessage();
    return 1 + 64 * msg.header.numRequiredSignatures + msg.serialize().length;
  } catch { return Infinity; }
}
/** Greedy in-order packing: as few transactions as fit, never reordering (so the crank stays last). Throws if one instruction alone is too big. */
export function packInOrder(payer: PublicKey, ixs: TransactionInstruction[], maxBytes = MAX_TX_BYTES): TransactionInstruction[][] {
  const out: TransactionInstruction[][] = [];
  let cur: TransactionInstruction[] = [];
  for (const ix of ixs) {
    if (legacyTxSize(payer, [...cur, ix]) <= maxBytes) { cur.push(ix); continue; }
    if (cur.length === 0) throw new Error("packInOrder: a single instruction does not fit one transaction");
    out.push(cur); cur = [ix];
    if (legacyTxSize(payer, cur) > maxBytes) throw new Error("packInOrder: a single instruction does not fit one transaction");
  }
  if (cur.length) out.push(cur);
  return out;
}

/**
 * The transactions (instruction groups, in order) that post `update` with FULL verification into the persistent
 * price-feed account(s) of `feeds` and then run `tail` (crank LAST). `scratchState` (classifyPythScratch of the scratch
 * account as just read) reclaims a stranded scratch account or takes over a pre-funded one; `closeFirst: true` is the
 * old spelling of { kind: "stranded" }.
 */
export async function pythPostGroups(a: {
  payer: PublicKey; update: PythAccumulatorUpdate; feeds: (string | Buffer)[]; shardId?: number; treasuryId?: number; seed?: string;
  closeFirst?: boolean; scratchState?: PythScratchState; tail?: TransactionInstruction[]; rentLamports?: number;
}): Promise<{ groups: TransactionInstruction[][]; computeUnits: number; encodedVaa: PublicKey; rentLamports: number }> {
  const plan = await planPythPost({ payer: a.payer, update: a.update, feeds: a.feeds, shardId: a.shardId, treasuryId: a.treasuryId, seed: a.seed, closeFirst: a.closeFirst, scratchState: a.scratchState, rentLamports: a.rentLamports });
  const tail = a.tail ?? [];
  return { groups: packInOrder(a.payer, [...plan.open, ...plan.verifyAndUpdate, plan.close, ...tail]), computeUnits: plan.computeUnits + 60_000 * tail.length,
    encodedVaa: plan.encodedVaa, rentLamports: plan.rentLamports };
}

// ---------------------------------------------------------------- pusher
export interface PythPushResult {
  sig: string | null; slot: number | null;
  /** predicted mark after the crank (exact unless somebody else moved the mark in between) */
  price: bigint; feedPrice: bigint;
  /** the crank was clamped short of the feed price: crank again (no re-post needed while the feed is fresh) */
  capped: boolean;
  posted: boolean; txs: number; signatures: number; dry: boolean;
  /** predicted funding of the crank (adapterCrankStep): 0 unless the market has a funding cap and the adapter a
   *  fundingBpsPerStep. fundSign 0 = longs pay, 1 = shorts pay; fundE6 = quote atoms per unit. */
  fundSign: 0 | 1; fundE6: bigint;
}
export interface PythAdapterPusherOptions {
  conn: Connection;
  /** fee payer AND write authority of the scratch encoded-VAA account */
  payer: Keypair | null;
  adapterProgram: PublicKey; adapterCfg: PublicKey; percolator: PublicKey; market: PublicKey;
  feedId: string | Buffer; shardId?: number; treasuryId?: number;
  source: Pick<PythCheckedSource, "latest">;
  /** do not post an update fetched longer ago than this (default 8000 ms) */
  maxUpdateAgeMs?: number;
  /** skip the post when the on-chain feed is within this many bps of the update and still fresh (default 2) */
  reuseBps?: number;
  /** seconds of maxFeedAge that must remain for a crank-only push (default 15) */
  reuseMarginSec?: number;
  confirmTimeoutMs?: number; rpcTimeoutMs?: number;
  /** how long a read / preflight waits for an RPC node that has reached the slot of the pusher's own last confirmed
   *  transaction (minContextSlot) before it falls back: plain read / send without preflight (default 2000 ms) */
  preflightWaitMs?: number;
  /** log the COMPLETE simulation logs of a failed preflight (the thrown message carries only the last lines) */
  fullLogs?: boolean;
  /** optional priority fee (micro-lamports per CU) added to every keeper transaction; 0/undefined = none */
  priorityMicroLamports?: number;
  /** prefix of the scratch-account seed: two processes sharing a payer (keeper + backup crank) must use different tags (default "pv") */
  seedTag?: string;
  log?: (line: string) => void; now?: () => number;
  /** called once per transaction SENT (budget accounting: the settler replaces 5,000 x signatures by the measured fee) */
  onTx?: (i: { sig: string; signatures: number; atMs: number }) => void;
}
export class PythAdapterPusher {
  readonly authority: PublicKey;
  readonly feedAccount: PublicKey;
  readonly feedId: Buffer;
  readonly stats = { pushes: 0, posts: 0, crankOnly: 0, txs: 0, signatures: 0, failures: 0, strandedClosed: 0, prefundedAdopted: 0,
    /** -32016 answers waited out (a node behind our own last transaction) / sends without preflight after `preflightWaitMs` */
    behindRetries: 0, preflightSkipped: 0, startedMs: 0 };
  cfg: AdapterConfig | null = null;
  private readonly o: PythAdapterPusherOptions;
  private readonly log: (l: string) => void;
  private readonly now: () => number;
  private nonce = Math.floor(Math.random() * 1000);
  /** highest slot one of OUR transactions was confirmed in: no read and no preflight may run on an older bank */
  private minSlot = 0;
  /** Run `f` (an RPC call that carries minContextSlot = `floor`); a -32016 answer is retried every 120 ms for
   *  `preflightWaitMs`. Returns { behind: true } when no node reached the slot in time; any other error is thrown. */
  private async atMinSlot<T>(floor: number, f: (ctx: { minContextSlot?: number }) => Promise<T>): Promise<{ v: T; behind: false } | { behind: true }> {
    const wait = this.o.preflightWaitMs ?? 2_000, t0 = this.now(), maxTries = Math.ceil(wait / 120) + 1, ctx = floor > 0 ? { minContextSlot: floor } : {};
    for (let i = 0; ; i++) {
      try { return { v: await f(ctx), behind: false }; }
      catch (e) {
        if (!isMinContextSlotError(e)) throw e;
        if (floor <= 0 || this.now() - t0 >= wait || i + 1 >= maxTries) return { behind: true };
        this.stats.behindRetries++;
        await sleep(120);
      }
    }
  }
  /** getMultipleAccountsInfo on a bank that contains our own last transaction (falls back to a plain read, loudly) */
  private async readAccounts(keys: PublicKey[]) {
    const r = await this.atMinSlot(this.minSlot, (ctx) => withTimeout(this.o.conn.getMultipleAccountsInfo(keys, { commitment: "confirmed", ...ctx }), this.rt, "getMultipleAccountsInfo"));
    if (!r.behind) return r.v;
    this.log(`note: no RPC node reached slot ${this.minSlot} (our last transaction) within ${this.o.preflightWaitMs ?? 2_000} ms: reading without minContextSlot`);
    return withTimeout(this.o.conn.getMultipleAccountsInfo(keys, "confirmed"), this.rt, "getMultipleAccountsInfo");
  }
  /** Our own preflight of a SIGNED transaction (see READ-YOUR-WRITES in the header). Throws PythPreflightError on a
   *  program error; returns false when no node reached `floor` in time (the caller sends without preflight).
   *  `floor` = max(slot of our last confirmed transaction, context slot of the node that served the blockhash): a node
   *  before the latter does not know the blockhash yet and would answer BlockhashNotFound for a good transaction.
   *  `dependent` = a later transaction of a push whose earlier ones are confirmed: not sending it strands the scratch
   *  account and leaves the price account old, so an RPC failure of the simulation itself (timeout, 5xx) does not stop
   *  it either. For the first transaction such a failure is thrown: nothing is on chain yet. */
  private async preflight(raw: Buffer | Uint8Array, floor: number, dependent = false): Promise<boolean> {
    const vt = VersionedTransaction.deserialize(raw);
    let r: Awaited<ReturnType<typeof this.atMinSlot<Awaited<ReturnType<Connection["simulateTransaction"]>>>>>;
    try { r = await this.atMinSlot(floor, (ctx) => withTimeout(this.o.conn.simulateTransaction(vt, { commitment: "confirmed", sigVerify: true, ...ctx }), this.rt, "simulateTransaction")); }
    catch (e) {
      if (!dependent) throw e;
      this.stats.preflightSkipped++;
      this.log(`note: the preflight of a follow-up transaction could not run (${String((e as Error)?.message ?? e).slice(0, 120)}): sending without preflight`);
      return false;
    }
    if (r.behind) {
      this.stats.preflightSkipped++;
      this.log(`note: no RPC node reached slot ${floor} (our last transaction ${this.minSlot || "none"} / the blockhash) within ${this.o.preflightWaitMs ?? 2_000} ms: sending without preflight`);
      return false;
    }
    if (r.v.value.err) {
      const logs = r.v.value.logs ?? [];
      if (this.o.fullLogs) this.log(`preflight failed at slot ${r.v.context.slot} (minContextSlot ${floor}, our last transaction ${this.minSlot || "none"}): ${JSON.stringify(r.v.value.err)}; full simulation logs:\n${logs.join("\n")}`);
      throw new PythPreflightError(r.v.value.err, logs);
    }
    return true;
  }
  private get rt() { return this.o.rpcTimeoutMs ?? 4_000; }
  private rent = new Map<number, number>();
  private async rentFor(space: number): Promise<number> {
    let v = this.rent.get(space);
    if (v === undefined) { v = await withTimeout(this.o.conn.getMinimumBalanceForRentExemption(space), this.rt, "getMinimumBalanceForRentExemption"); this.rent.set(space, v); }
    return v;
  }
  constructor(o: PythAdapterPusherOptions) {
    this.o = o;
    this.feedId = Buffer.isBuffer(o.feedId) ? o.feedId : Buffer.from(o.feedId.replace(/^0x/, ""), "hex");
    this.authority = deriveOracleAuth(o.adapterProgram, o.adapterCfg)[0];
    this.feedAccount = derivePythPriceFeedAccount(o.shardId ?? DEFAULT_PYTH_SHARD_ID, this.feedId);
    this.log = (l) => (o.log ?? (() => undefined))(maskPythSecrets(l));
    this.now = o.now ?? Date.now;
    this.stats.startedMs = this.now();
  }
  private seed() { return `${this.o.seedTag ?? "pv"}-${this.feedId.toString("hex").slice(0, 12)}`; }
  private async scratch() { return encodedVaaAddress(this.o.payer!.publicKey, this.seed()); }

  /** Load and validate the adapter cfg: it must be THIS market's PythV2 adapter pinned to our price-feed account + feed id. */
  async init(): Promise<AdapterConfig> {
    const { conn, adapterProgram, adapterCfg, percolator, market } = this.o;
    const a = await conn.getAccountInfo(adapterCfg, "confirmed");
    if (!a || !a.owner.equals(adapterProgram) || a.data.length !== ADAPTER_CFG_SIZE) throw new Error(`adapter cfg ${adapterCfg.toBase58()} is not an initialized config of ${adapterProgram.toBase58()}`);
    const c = parseAdapterConfig(Buffer.from(a.data));
    const [, bump] = deriveOracleAuth(adapterProgram, adapterCfg);
    const problems: string[] = [];
    if (c.feedType !== FEED_TYPE.PYTH_V2) problems.push(`feedType ${c.feedType} is not PythV2`);
    if (!c.market.equals(market)) problems.push("bound to another market");
    if (!c.percolator.equals(percolator)) problems.push("bound to another percolator program");
    if (!c.feed.equals(this.feedAccount)) problems.push(`pinned feed ${c.feed.toBase58()} != our price-feed account ${this.feedAccount.toBase58()}`);
    if (!c.feedOwner.equals(PYTH_RECEIVER_PROGRAM_ID)) problems.push(`pinned feed owner ${c.feedOwner.toBase58()} is not the Pyth receiver`);
    if ((c.flags & 2) === 0 || !c.feedId.equals(this.feedId)) problems.push("feed id is not pinned to our feed");
    if (c.hasQuote || c.ewmaAlphaBps !== 0n || c.hybridAfterHours) problems.push("composite / EWMA adapters are not supported by this keeper");
    if (c.pdaBump !== bump) problems.push(`stored PDA bump ${c.pdaBump} != canonical ${bump}`);
    if (problems.length) throw new Error(`adapter cfg ${adapterCfg.toBase58()}: ${problems.join("; ")}`);
    this.cfg = c;
    return c;
  }

  private async sendTx(ixs: TransactionInstruction[], signers: Keypair[], cu: number, dependent = false): Promise<{ sig: string; slot: number }> {
    const { conn } = this.o, payer = this.o.payer!;
    const timeout = this.o.confirmTimeoutMs ?? 12_000, t0 = this.now(), rt = this.rt;
    const { context: bhCtx, value: { blockhash } } = await withTimeout(conn.getLatestBlockhashAndContext("confirmed"), rt, "getLatestBlockhash");
    this.nonce = (this.nonce + 1) % 1000;
    const prio = Math.max(0, Math.floor(this.o.priorityMicroLamports ?? 0));
    const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu + this.nonce }),
      ...(prio > 0 ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: prio })] : []), ...ixs);
    const need = new Set(tx.compileMessage().accountKeys.slice(0, tx.compileMessage().header.numRequiredSignatures).map((k) => k.toBase58()));
    const by = new Map<string, Keypair>([[payer.publicKey.toBase58(), payer], ...signers.map((s) => [s.publicKey.toBase58(), s] as [string, Keypair])]);
    const use = [...need].map((k) => { const s = by.get(k); if (!s) throw new Error(`missing signer ${k}`); return s; });
    tx.sign(...use);
    const raw = tx.serialize();
    await this.preflight(raw, Math.max(this.minSlot, bhCtx.slot), dependent);   // throws on a program error: nothing sent, nothing counted
    this.stats.txs++; this.stats.signatures += use.length;
    const sig = await withTimeout(conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }), rt, "sendTransaction");
    try { this.o.onTx?.({ sig, signatures: use.length, atMs: this.now() }); } catch { /* accounting never blocks a push */ }
    let lastResend = this.now();
    while (this.now() - t0 < timeout) {
      await sleep(300);
      const st = (await withTimeout(conn.getSignatureStatuses([sig]), rt, "getSignatureStatuses").catch(() => null))?.value[0];
      if (st?.err) throw new Error(`transaction failed: ${JSON.stringify(st.err)} (${sig.slice(0, 12)}…)`);
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) { this.minSlot = Math.max(this.minSlot, st.slot); return { sig, slot: st.slot }; }
      if (this.now() - lastResend > 2_000) { lastResend = this.now(); await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => undefined); }
    }
    throw new Error(`transaction ${sig.slice(0, 12)}… not confirmed within ${timeout} ms`);
  }

  /**
   * One lazy push. `m` / `slot` = the Market as just read. `extra(price)` = instructions appended AFTER the crank (the AMM
   * Custom feed write), given the predicted new mark. `dry` = decide and predict only.
   * Throws (and sends nothing) when there is no fresh cross-checked Pyth update: the keeper must not crank blind.
   */
  async push(a: { m: Market; slot: bigint; extra?: (price: bigint) => TransactionInstruction[]; extraSigners?: Keypair[]; dry?: boolean; forcePost?: boolean;
    /** a LIVENESS HOLD (the keeper has no trusted spot, e.g. a jump waiting for confirmation): the latest Hermes update
     *  is NOT posted (it may be exactly the unconfirmed price); the crank runs against the price already on chain,
     *  and only while that price is within `tolBps` of the hold target (issue #138.1). */
    hold?: { price: bigint; tolBps: bigint } }): Promise<PythPushResult> {
    const cfg = this.cfg ?? await this.init();
    const { conn, adapterProgram, adapterCfg, percolator, market } = this.o;
    const reading = this.o.source.latest();
    // a liveness hold posts nothing and cranks at the price already on chain, so it needs no Hermes update (#147)
    if (!a.hold && !reading) throw new Error("REFUSING to push: no cross-checked Pyth update (Hermes down or Pyth disagrees with the exchanges)");
    if (!a.hold && reading && this.now() - reading.fetchedMs > (this.o.maxUpdateAgeMs ?? 8_000)) throw new Error(`REFUSING to push: the Pyth update is ${this.now() - reading.fetchedMs} ms old`);

    // what is on-chain right now? (the persistent price-feed account, and a scratch account stranded by a failed push)
    const scratch = this.o.payer ? await this.scratch() : null;
    const infos = await this.readAccounts(scratch ? [this.feedAccount, scratch] : [this.feedAccount]);
    let onchain: PriceUpdateV2 | null = null;
    try { if (infos[0]) onchain = parsePriceUpdateV2(Buffer.from(infos[0].data)); } catch { onchain = null; }
    const nowSec = BigInt(Math.floor(this.now() / 1000)), margin = BigInt(this.o.reuseMarginSec ?? 15);
    const usable = onchain !== null && adapterPythReject(onchain, { unixTs: nowSec + margin, slot: a.slot, maxFeedAge: cfg.maxFeedAge, maxConfBps: cfg.maxConfBps, feedId: this.feedId }) === null;
    const near = usable && reading !== null && (() => { const d = onchain!.priceE6! > reading.priceE6 ? onchain!.priceE6! - reading.priceE6 : reading.priceE6 - onchain!.priceE6!; return d * 10_000n <= reading.priceE6 * BigInt(this.o.reuseBps ?? 2); })();
    const notNewer = onchain !== null && reading !== null && onchain.publishTime >= reading.feed.publishTime;   // update_price_feed would be a no-op / UpdatesNotMonotonic
    if (!a.hold && notNewer && !usable) throw new Error("REFUSING to push: the on-chain Pyth feed is newer than Hermes' answer but not usable by the adapter");
    // forcePost (the keeper's FEED-AGE trigger): post even though the on-chain price is still close enough for a crank —
    // the point is the account's publish time. Nothing to post when Hermes has nothing newer than the account.
    let post = a.forcePost ? !notNewer : !(near || notNewer);
    if (a.hold) {
      if (!usable) throw new Error("REFUSING the liveness hold: the on-chain Pyth feed is not usable by the adapter and the latest update is not a trusted spot (it is not posted)");
      const h = a.hold.price, op = onchain!.priceE6!, d = op > h ? op - h : h - op;
      if (d * 10_000n > h * a.hold.tolBps) throw new Error(`REFUSING the liveness hold: the on-chain Pyth price ${usd(op)} is more than ${a.hold.tolBps} bps from the hold target ${usd(h)}`);
      post = false;
    }
    const feedPrice = post ? reading!.priceE6 : onchain!.priceE6!;
    const isEmpty = a.m.oiLong === 0n && a.m.oiShort === 0n && a.m.rawBasisLong === 0n && a.m.rawBasisShort === 0n;
    // funding: the adapter pays it only on a market WITH a cap, clamped to the core's cap
    const step = adapterCrankStep({ mark: a.m.markPrice, feedPrice, maxMoveBps: a.m.maxMoveBps, landingSlot: a.slot + 2n, lastOracleSlot: a.m.lastOracleSlot, isEmpty,
      fundingCfg: a.m.fundingCfg ?? 0n, fundBps: this.cfg?.fundingBpsPerStep ?? 0n });
    const res: PythPushResult = { sig: null, slot: null, price: step.price, feedPrice, capped: step.price !== feedPrice, posted: post, txs: 0, signatures: 0, dry: !!a.dry, fundSign: step.fundSign, fundE6: step.fundE6 };
    if (a.dry) return res;
    if (!this.o.payer) throw new Error("PythAdapterPusher: live push needs the payer keypair");
    const payer = this.o.payer.publicKey;

    const tail = [adapterCrank(adapterProgram, { cfg: adapterCfg, market, feed: this.feedAccount, percolator }), ...(a.extra?.(step.price) ?? [])];
    // the scratch address is public: classify what is there instead of assuming "exists = our stranded encoded VAA"
    const st = classifyPythScratch(scratch ? infos[1] : null), stranded = st.kind === "stranded";
    if (st.kind === "foreign") {
      const what = `the encoded-VAA scratch account ${scratch!.toBase58()} is owned by ${st.owner.toBase58()} with ${st.dataLen} bytes of data (neither a Wormhole encoded VAA nor a plain pre-funded System account)`;
      if (post) throw new Error(`REFUSING to post: ${what}; use another seedTag`);
      this.log(`WARNING ${what}: the next post will be refused (crank-only pushes still work)`);
    }
    let groups: TransactionInstruction[][], cu = PYTH_POST_CU.adapterCrank + 40_000 * (tail.length - 1);
    if (post) {
      const g = await pythPostGroups({ payer, update: reading!.update, feeds: [this.feedId], shardId: this.o.shardId, treasuryId: this.o.treasuryId ?? DEFAULT_PYTH_TREASURY_ID, seed: this.seed(), scratchState: st, tail,
        rentLamports: await this.rentFor(ENCODED_VAA_HEADER + reading!.update.vaa.length) });
      groups = g.groups; cu += g.computeUnits;
    } else groups = packInOrder(payer, stranded ? [wormholeCloseEncodedVaa({ writeAuthority: payer, encodedVaa: scratch! }), ...tail] : tail);
    if (stranded) { this.stats.strandedClosed++; this.log(`closing the stranded encoded-VAA scratch account ${scratch!.toBase58()} (left by a failed push) in this push`); }
    if (post && st.kind === "prefunded") { this.stats.prefundedAdopted++; this.log(`the encoded-VAA scratch address ${scratch!.toBase58()} was pre-funded by a third party (${st.lamports} lamports, System-owned): taking it over with AllocateWithSeed instead of createAccountWithSeed in this push`); }
    const t0txs = this.stats.txs, t0sigs = this.stats.signatures;
    try {
      let last: { sig: string; slot: number } | null = null;
      for (const [i, group] of groups.entries()) last = await this.sendTx(group, a.extraSigners ?? [], cu, i > 0);
      this.stats.pushes++; if (post) this.stats.posts++; else this.stats.crankOnly++;
      return { ...res, sig: last!.sig, slot: last!.slot, txs: this.stats.txs - t0txs, signatures: this.stats.signatures - t0sigs };
    } catch (e) { this.stats.failures++; throw e; }
  }

  /** Publish time (unix s) of the on-chain price-feed account (the account the adapter and a Pyth-fed OracleAmm read);
   *  null when it does not exist or is not a PriceUpdateV2. One account read. */
  async feedPublishTime(): Promise<bigint | null> {
    const i = await withTimeout(this.o.conn.getAccountInfo(this.feedAccount, "confirmed"), this.rt, "getAccountInfo");
    if (!i) return null;
    try { return parsePriceUpdateV2(Buffer.from(i.data)).publishTime; } catch { return null; }
  }

  /** Close a scratch encoded-VAA account left behind by a failed push (returns its rent to the payer). An address that
   *  is merely pre-funded by a third party (System-owned) cannot be closed: it is left for the next post to take over. */
  async sweep(): Promise<boolean> {
    if (!this.o.payer) return false;
    const scratch = await this.scratch();
    const st = classifyPythScratch((await this.readAccounts([scratch]))[0]);
    if (st.kind === "empty") return false;
    if (st.kind === "prefunded") { this.log(`encoded-VAA scratch address ${scratch.toBase58()} is pre-funded by a third party (${st.lamports} lamports, System-owned): nothing to close, the next post takes it over`); return false; }
    if (st.kind === "foreign") { this.log(`WARNING encoded-VAA scratch account ${scratch.toBase58()} is owned by ${st.owner.toBase58()} with ${st.dataLen} bytes of data: not touching it`); return false; }
    await this.sendTx([wormholeCloseEncodedVaa({ writeAuthority: this.o.payer.publicKey, encodedVaa: scratch })], [], 30_000);
    this.stats.strandedClosed++;
    this.log(`closed stranded encoded-VAA scratch account ${scratch.toBase58()}`);
    return true;
  }

  costLine(): string {
    const s = this.stats, days = Math.max(1e-9, (this.now() - s.startedMs) / 86_400_000), lamports = s.signatures * 5_000;
    return `pyth pushes ${s.pushes} (posted ${s.posts}, crank-only ${s.crankOnly}, failed ${s.failures}${s.behindRetries || s.preflightSkipped ? `, RPC behind our last tx: ${s.behindRetries} retries / ${s.preflightSkipped} sent without preflight` : ""}) in ${s.txs} txs / ${s.signatures} signatures = ${lamports} lamports ` +
      `(${s.pushes ? Math.round(lamports / s.pushes) : 0}/push), ${(s.pushes / days).toFixed(0)} pushes/day = ${(lamports / days / 1e9).toFixed(5)} SOL/day at the observed rate`;
  }
}
/** `usd` formatter re-exported for scripts */
export const fmtUsdE6 = usd;
