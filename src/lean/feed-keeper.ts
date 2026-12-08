/**
 * FEED-ONLY writes for the OracleAmm vault's Custom FEED accounts (the "feed keeper" half of the quote keeper).
 *
 * The oracle push (UpdateOracle) keeps its own economics — 10 bps gap or a staleness heartbeat — and always rewrites
 * the feed in the same transaction. Between pushes the AMM still needs a FRESH feed (a ctx with a tight maxFeedAge
 * fails closed with feedStale 300 once the feed is older than that), and it should track spot more finely than the
 * mark does. So, with NO fixed-interval writes:
 *   - MOVE:      write when |target - feedPrice| >= moveBps of the feed price (default 3 bps);
 *   - HEARTBEAT: write when the feed's age reaches heartbeatFraction x maxFeedAge (default 70%), so a flat market
 *                does not let the feed expire;
 *   - never write without a trusted target (no spot and no hold): the feed then EXPIRES and the AMM fails closed.
 * `target` = clampFeedToMark(spot, mark): the worst-of-two reference and the minimum half-spread band are preserved.
 * A feed-only transaction is ONE instruction of the feed program signed by the oracle key (which may pay its own fee:
 * 1 signature = 5,000 lamports per write).
 */
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { customFeedWrite, oracleAmmQuoteIx, refreshLeg } from "./instructions.js";
import { clampFeedToMark } from "./parsers.js";
import { FeedOff, MAGIC, TRADE_MODE } from "./constants.js";
import { errText, maskSecrets } from "./mask.js";

export const DEFAULT_FEED_MOVE_BPS = 3;
export const DEFAULT_FEED_HEARTBEAT_FRACTION = 0.7;
/** compute budget of a feed-only write (the feed program's write measured ~500 CU on devnet) */
export const FEED_WRITE_CU_LIMIT = 20_000;
export const LAMPORTS_PER_SIGNATURE = 5_000;
/** a guard write (conf > 0) is re-asserted by the fast path after GUARD_REFRESH_MS and protected from the slow path for GUARD_HOLD_MS */
export const GUARD_REFRESH_MS = 8_000, GUARD_HOLD_MS = 15_000;
/** extra compute budget when the write also books the move with an OracleAmm op 2 quote */
export const FEED_BOOK_CU_LIMIT = 60_000;
/** extra compute budget when the booking also carries the LP's RefreshLeg (e3e534d matcher, see FeedWriterOptions.book.refreshLp) */
export const FEED_BOOK_REFRESH_CU_LIMIT = 60_000;
/** Brake: at most this many MOVE-triggered writes per rolling hour (heartbeats are never braked — they are what keeps the
 *  AMM open). Without it a choppy market could cost one write per poll (43,200/day at a 2 s poll). 900/h caps a market at
 *  21,600 move writes/day = 0.108 SOL/day with the oracle key paying. */
export const DEFAULT_FEED_MAX_MOVES_PER_HOUR = 900;

export type FeedWriteReason = "move" | "heartbeat";
export interface FeedDecision {
  write: boolean; reason: FeedWriteReason | "fresh" | "no-target"; gapBps: number; heartbeatAtSlots: bigint;
  /** the feed's age has reached the heartbeat point — true also when `reason` is "move" (both are due at once): the
   *  LIVENESS write is then owed whatever becomes of the move (see FeedWriter.gate) */
  heartbeatDue: boolean;
}

/** Pure decision: should the feed be rewritten now? `target` = the (already clamped) price that would be written, or null. */
export function decideFeedWrite(i: {
  target: bigint | null; feedPrice: bigint; feedAgeSlots: bigint; maxFeedAge: bigint; moveBps?: number; heartbeatFraction?: number;
}): FeedDecision {
  const moveBps = i.moveBps ?? DEFAULT_FEED_MOVE_BPS, hb = i.heartbeatFraction ?? DEFAULT_FEED_HEARTBEAT_FRACTION;
  if (!(moveBps > 0) || !(hb > 0 && hb < 1)) throw new RangeError("decideFeedWrite: moveBps must be > 0 and heartbeatFraction in (0, 1)");
  // floor (not ceil): never LATER than the configured fraction; at least 1 slot
  const hbAt = BigInt(Math.max(1, Math.floor(Number(i.maxFeedAge) * hb)));
  const heartbeatDue = i.feedAgeSlots >= hbAt;
  if (i.target === null) return { write: false, reason: "no-target", gapBps: NaN, heartbeatAtSlots: hbAt, heartbeatDue };
  const gap = i.target > i.feedPrice ? i.target - i.feedPrice : i.feedPrice - i.target;
  const gapBps = i.feedPrice > 0n ? Number((gap * 1_000_000n) / i.feedPrice) / 100 : Infinity;
  // integer comparison (no float edge): gap / feed >= moveBps / 1e4
  if (i.feedPrice === 0n || gap * 1_000_000n >= i.feedPrice * BigInt(Math.round(moveBps * 100))) return { write: true, reason: "move", gapBps, heartbeatAtSlots: hbAt, heartbeatDue };
  if (heartbeatDue) return { write: true, reason: "heartbeat", gapBps, heartbeatAtSlots: hbAt, heartbeatDue };
  return { write: false, reason: "fresh", gapBps, heartbeatAtSlots: hbAt, heartbeatDue };
}

/** Replay a price series through the decision rule: how many feed writes would it cost? (slotMs = 400 on mainnet) */
export function simulateFeedWrites(series: { tMs: number; price: number }[], o: { maxFeedAge: number; moveBps?: number; heartbeatFraction?: number; slotMs?: number }) {
  const slotMs = o.slotMs ?? 400;
  let feed = 0n, at = 0, moves = 0, heartbeats = 0;
  for (const p of series) {
    const target = BigInt(Math.round(p.price * 1e6));
    const age = feed === 0n ? 0n : BigInt(Math.floor((p.tMs - at) / slotMs));
    const d = decideFeedWrite({ target, feedPrice: feed, feedAgeSlots: age, maxFeedAge: BigInt(o.maxFeedAge), moveBps: o.moveBps, heartbeatFraction: o.heartbeatFraction });
    if (d.write) { if (d.reason === "move") moves++; else heartbeats++; feed = target; at = p.tMs; }
  }
  const spanMs = series.length > 1 ? series[series.length - 1].tMs - series[0].tMs : 0;
  const perDay = (n: number) => (spanMs > 0 ? (n * 86_400_000) / spanMs : 0);
  return { moves, heartbeats, writes: moves + heartbeats, movesPerDay: perDay(moves), heartbeatsPerDay: perDay(heartbeats), writesPerDay: perDay(moves + heartbeats) };
}
/** Writes per day of a perfectly flat market: one heartbeat every floor(maxFeedAge x fraction) slots (+ the write's own latency). */
export const flatMarketWritesPerDay = (maxFeedAge: number, heartbeatFraction = DEFAULT_FEED_HEARTBEAT_FRACTION, slotMs = 400) =>
  86_400_000 / (Math.max(1, Math.floor(maxFeedAge * heartbeatFraction)) * slotMs);

export interface FeedWriterOptions {
  conn: Connection;
  feedProgram: PublicKey; feed: PublicKey;
  /** the feed's write authority (= the oracle key) */
  authority: Keypair;
  /** fee payer; pass the authority itself to pay ONE signature (5,000 lamports) per write instead of two */
  payer: Keypair;
  /** the ctx's (immutable) maxFeedAge for this market, in slots */
  maxFeedAge: bigint;
  /** the AMM's minimum half-spread (bps) — bounds how far from the mark the feed may be written (clampFeedToMark) */
  floorBps: bigint;
  moveBps?: number; heartbeatFraction?: number;
  /** brake on MOVE writes per rolling hour (default DEFAULT_FEED_MAX_MOVES_PER_HOUR) */
  maxMovesPerHour?: number;
  live: boolean;
  log?: (line: string) => void;
  now?: () => number;
  confirmTimeoutMs?: number;
  /** BUDGET GOVERNOR hook: the multiplier (>= 1) applied to `moveBps` right now, and whether move writes are off
   *  altogether (budget exhausted: heartbeats only). Called on every decision; must be cheap and must not throw. */
  governor?: () => { multiplier: number; exhausted: boolean };
  /** called once per transaction SENT (before it confirms): `lamports` = 5,000 x signatures (the settler replaces it by the measured fee) */
  onSent?: (i: { sig: string; reason: FeedWriteReason; lamports: number; atMs: number }) => void;
  /** ALARM when the effective move trigger exceeds this (bps): above it a quote can be stale by more than the vault's edge */
  safeMoveBps?: number;
  /** fast path: assumed slot time for the slot estimate between market reads (default 450 ms: a slight UNDER-estimate of the
   *  slot, so the publishSlot written is never in the future = never rejected as stale) */
  slotMs?: number;
  /** fast path: refuse to decide on a mark / slot observation older than this (default 10,000 ms) */
  maxStateAgeMs?: number;
  /** fast path: watch the feed account over the RPC websocket at `processed` so a write is seen the moment it lands
   *  (default true in live mode; the signature-status poll remains the fallback) */
  watchFeed?: boolean;
  /**
   * BOOK the feed move into the vault's realized-vol state in the SAME transaction as the write: a permissionless
   * OracleAmm op 2 quote (no extra signature = no extra fee) appended after the feed write. Without it the vault's vol
   * pad for the next taker is volMult x |feed now - feed at the last fill| — the whole drift since anybody last traded;
   * with it the pad is the Hawkes sum of the moves of the last ewmaDecaySlots only (what the program's design intends:
   * OracleAmmMatcher.lean "Adaptive EV+ EWMA Update #2" stores the state whenever feedP != prevP).
   * A transaction whose quote instruction fails is resent at once WITHOUT it (the feed must never miss a write because
   * of the booking), the quote side flips, and after `3` failures in a row booking pauses for 10 minutes.
   */
  book?: { matcherProgram: PublicKey; ctx: PublicKey; lpPortfolio: PublicKey; marketId: bigint;
    /** e3e534d OracleAmmMatcher: a quote on a market where the LP HOLDS INVENTORY is rejected (606 stalePortfolio) unless
     *  the LP's leg was refreshed in the same slot or nothing moved (mark == feed == last booked feed) — never true for a
     *  move write. With this set, the booking is [RefreshLeg(dex, market, lpPortfolio), quote] whenever the LP has an open
     *  leg on the market (tell the writer with setLpLeg; RefreshLeg on a market without a leg fails legNotFound, and a
     *  flat LP needs no refresh). RefreshLeg is permissionless and adds no signature, but write-locks dex + market + LP. */
    refreshLp?: { percolator: PublicKey; dex: PublicKey; market: PublicKey } };
}
export interface FeedTickInfo {
  /** Market.markPrice / maxMoveBps as just read; `spot` = trusted off-chain spot (or null), `hold` = liveness hold target (or null) */
  mark: bigint; maxMoveBps: bigint; spot: bigint | null; hold: bigint | null; slot: bigint;
  /** true when this tick's oracle push already rewrote the feed (same transaction) */
  pushed: boolean;
}
const pct = (xs: number[], p: number) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

/**
 * Stateful feed writer. Two entry points share ONE in-flight lock, one trigger and one cost ledger:
 *   afterTick(i)   SLOW path, once per keeper tick (after the oracle decision): reads the feed account, decides, writes
 *                  and waits for `confirmed`. Always on; it is also the fallback when the price stream is down.
 *   onPrice(p)     FAST path, called for every streamed (already cross-checked) price: decides from CACHED state (mark,
 *                  slot estimate, last written feed, recent blockhash) with no RPC read in front of the send, sends without
 *                  preflight, and releases the lock as soon as the write is visible at `processed`.
 * Never throws.
 */
export class FeedWriter {
  readonly stats = { writes: 0, byReason: { move: 0, heartbeat: 0 } as Record<FeedWriteReason, number>, failures: 0, consecutiveFailures: 0, lamports: 0, startedMs: 0, skippedNoTarget: 0, braked: 0, maxAgeSeen: 0n, lastAge: 0n, lastWriteMs: 0,
    fastWrites: 0, slowWrites: 0, budgetSkips: 0, fastSkippedState: 0, maxMoveBpsUsed: 0, safeAlarms: 0, guardWrites: 0 };
  /** fast-path latency samples (ms): price receipt -> transaction sent, -> visible at `processed` */
  readonly latency = { toSend: [] as number[], toLand: [] as number[] };
  private moveTimes: number[] = [];
  private braking = false;
  /** true while the feed (as last observed) is older than the ctx's maxFeedAge = the AMM is closed for this market */
  get feedStale(): boolean { return this.stats.lastAge > this.o.maxFeedAge; }
  private readonly log: (l: string) => void;
  private readonly now: () => number;
  private nonce = 0;
  private noTargetLogged = false;
  private busy = false;
  private queued: { price: bigint; recvMs: number } | null = null;
  /** last known market state (from the keeper tick) and feed state (from a read or our own write) */
  private mkt: { mark: bigint; maxMoveBps: bigint; slot: bigint; atMs: number } | null = null;
  private feedState: { price: bigint; pubSlot: bigint; seq: number; wroteMs: number; conf?: bigint } | null = null;
  private seq = 0;
  private bh: { hash: string; atMs: number } | null = null;
  private bhLoading: Promise<void> | null = null;
  private lastSafeAlarmMs = 0;
  private budgetOff = false;
  /** newest feed content pushed by the account subscription (processed commitment) */
  private seen: { price: bigint; pubSlot: bigint; atMs: number } | null = null;
  private bookBuy = true; private bookFails = 0; private bookOffUntil = 0;
  readonly bookStats = { booked: 0, failed: 0 };
  private lpLeg = false;
  /** e3e534d booking: does the LP currently hold an open leg on this market? (the keeper refreshes this every tick) */
  setLpLeg(open: boolean) { this.lpLeg = open; }
  private bookOn(): boolean { return !!this.o.book && this.now() >= this.bookOffUntil; }
  private bookFailed(why: string) {
    this.bookStats.failed++; this.bookBuy = !this.bookBuy;
    if (++this.bookFails >= 3) { this.bookFails = 0; this.bookOffUntil = this.now() + 600_000; this.log(`ALARM feed: the vol-booking quote failed 3 times in a row (${why.slice(0, 100)}): booking paused for 10 min, feed writes continue`); }
  }
  private watching = false;
  constructor(private readonly o: FeedWriterOptions) {
    // every line goes through the shared mask: RPC errors embed the keyed endpoint URL, HTTP errors a Bearer token
    const sink = o.log ?? (() => undefined);
    this.log = (l) => sink(maskSecrets(l));
    this.now = o.now ?? Date.now;
    this.stats.startedMs = this.now();
  }
  private get sigs() { return this.o.payer.publicKey.equals(this.o.authority.publicKey) ? 1 : 2; }
  /** lamports / day at the observed write rate, and the split by reason */
  costLine(): string {
    const s = this.stats, days = Math.max(1e-9, (this.now() - s.startedMs) / 86_400_000);
    const l = this.latency;
    return `feed writes ${s.writes} (move ${s.byReason.move}, heartbeat ${s.byReason.heartbeat}, failed ${s.failures}) = ${(s.writes / days).toFixed(0)}/day, ` +
      `${(s.lamports / days / 1e9).toFixed(5)} SOL/day at ${LAMPORTS_PER_SIGNATURE * this.sigs} lamports/write; max feed age seen ${s.maxAgeSeen}/${this.o.maxFeedAge} slots` +
      (s.fastWrites ? `; fast path ${s.fastWrites} writes (slow ${s.slowWrites}), price->sent p50 ${pct(l.toSend, 0.5)} p90 ${pct(l.toSend, 0.9)} ms, price->landed p50 ${pct(l.toLand, 0.5)} p90 ${pct(l.toLand, 0.9)} max ${pct(l.toLand, 1)} ms` : "") +
      (s.guardWrites ? `; GUARD writes ${s.guardWrites}` : "") +
      (this.o.book ? `; vol booked with ${this.bookStats.booked} writes (${this.bookStats.failed} booking failures)` : "") +
      (this.o.governor ? `; move trigger now ${this.trigger().moveBps.toFixed(2)} bps (max used ${s.maxMoveBpsUsed.toFixed(2)}), budget skips ${s.budgetSkips}` : "");
  }
  /** the effective MOVE trigger (bps) after the budget governor, and whether move writes are off */
  trigger(): { moveBps: number; exhausted: boolean } {
    const base = this.o.moveBps ?? DEFAULT_FEED_MOVE_BPS;
    let g = { multiplier: 1, exhausted: false };
    try { if (this.o.governor) g = this.o.governor(); } catch { /* a broken governor must never stop the feed */ }
    const moveBps = base * (Number.isFinite(g.multiplier) && g.multiplier >= 1 ? g.multiplier : 1);
    return { moveBps, exhausted: !!g.exhausted };
  }
  /** the mark push of this tick carried a feed write of `price` (same transaction): keep the cache in step */
  notePushedFeed(price: bigint, slot: bigint) { this.feedState = { price, pubSlot: slot, seq: ++this.seq, wroteMs: this.now() }; this.stats.lastAge = 0n; }

  private slotEstimate(nowMs: number): bigint | null {
    const m = this.mkt;
    if (!m || nowMs - m.atMs > (this.o.maxStateAgeMs ?? 10_000)) return null;
    // extrapolate slowly and stay 2 slots behind: a publishSlot in the future reads as STALE, one a few slots old costs nothing
    const est = m.slot + BigInt(Math.floor((nowMs - m.atMs) / (this.o.slotMs ?? 450)));
    return est > m.slot + 2n ? est - 2n : m.slot;
  }
  /**
   * Apply the trigger, the budget and the brake to a raw decision. Returns the reason to write, or null.
   * The MOVE budget and the brake only ever refuse the MOVE: when the heartbeat is due as well (d.heartbeatDue — a gap
   * that stays open while moves are off would otherwise label every decision "move" until the feed expired), the write
   * goes out as a HEARTBEAT: counted, charged and logged as one, and it does not use up a move slot.
   */
  private gate(d: FeedDecision, nowMs: number, t: { moveBps: number; exhausted: boolean }): FeedWriteReason | null {
    if (!d.write) return null;
    const reason = d.reason as FeedWriteReason;
    if (reason === "move") {
      if (t.exhausted) {
        this.stats.budgetSkips++;
        if (!this.budgetOff) { this.budgetOff = true; this.log(`ALARM feed: budget exhausted -> MOVE writes are OFF (gap ${d.gapBps.toFixed(2)} bps not written); heartbeats continue, the quote may be stale`); }
        return d.heartbeatDue ? "heartbeat" : null;
      }
      if (this.budgetOff) { this.budgetOff = false; this.log("feed: budget is back, move writes resume"); }
      const cap = this.o.maxMovesPerHour ?? DEFAULT_FEED_MAX_MOVES_PER_HOUR;
      while (this.moveTimes.length && nowMs - this.moveTimes[0] >= 3_600_000) this.moveTimes.shift();
      if (this.moveTimes.length >= cap) {
        this.stats.braked++;
        if (!this.braking) { this.braking = true; this.log(`ALARM feed BRAKE: ${this.moveTimes.length} move writes in the last hour >= ${cap}; only heartbeat writes until the window clears`); }
        return d.heartbeatDue ? "heartbeat" : null;
      }
      if (this.braking) { this.braking = false; this.log("feed brake released"); }
      this.moveTimes.push(nowMs);
      if (t.moveBps > this.stats.maxMoveBpsUsed) this.stats.maxMoveBpsUsed = t.moveBps;
      const safe = this.o.safeMoveBps;
      if (safe !== undefined && t.moveBps > safe && nowMs - this.lastSafeAlarmMs >= 60_000) {
        this.lastSafeAlarmMs = nowMs; this.stats.safeAlarms++;
        this.log(`ALARM feed: the budget governor raised the move trigger to ${t.moveBps.toFixed(2)} bps > the safe bound ${safe} bps for the vault's floor: quotes can be stale by more than the edge (raise the budget or the floor)`);
      }
    }
    return reason;
  }

  async afterTick(i: FeedTickInfo): Promise<FeedDecision | null> {
    try {
      this.mkt = { mark: i.mark, maxMoveBps: i.maxMoveBps, slot: i.slot, atMs: this.now() };
      if (i.pushed) return null;                               // the oracle push carried the feed write
      const seq0 = this.seq;
      const acc = await this.o.conn.getAccountInfoAndContext(this.o.feed, "confirmed");
      if (!acc.value || acc.value.data.length < 32 || Buffer.from(acc.value.data).readUInt32LE(0) !== MAGIC.FEED) { this.log(`ERROR feed account ${this.o.feed.toBase58()} missing / not a FEED`); return null; }
      const b = Buffer.from(acc.value.data);
      let feedPrice = b.readBigUInt64LE(FeedOff.price), pub = b.readBigUInt64LE(FeedOff.publishSlot);
      const feedConf = b.readBigUInt64LE(FeedOff.conf);
      const slot = BigInt(acc.context.slot);
      // Our own newer write wins over the read: one that happened while we were reading, one that is visible at `processed`
      // but not yet at `confirmed` (trusted for 10 s; after that the chain is right and the write was lost), or a dry-run shadow.
      const fs0 = this.feedState;
      if (fs0 && (this.seq !== seq0 || (fs0.pubSlot > pub && (!this.o.live || this.now() - fs0.wroteMs < 10_000)))) { feedPrice = fs0.price; pub = fs0.pubSlot; }
      else if (fs0 && fs0.pubSlot === pub && fs0.price === feedPrice && (fs0.conf ?? 0n) === feedConf) {
        // the confirmed read IS our own last write: keep its write time and confidence band, or a just-confirmed GUARD
        // would lose its GUARD_HOLD_MS protection and its GUARD_REFRESH_MS throttle
      } else this.feedState = { price: feedPrice, pubSlot: pub, seq: this.seq, wroteMs: 0, ...(feedConf > 0n ? { conf: feedConf } : {}) };
      if (slot > this.mkt.slot) this.mkt = { ...this.mkt, slot, atMs: this.now() };
      const age = slot > pub ? slot - pub : 0n;
      if (age > this.stats.maxAgeSeen) this.stats.maxAgeSeen = age;
      this.stats.lastAge = age;
      const raw = i.spot ?? i.hold;
      const target = raw === null ? null : clampFeedToMark(raw, i.mark, i.maxMoveBps, this.o.floorBps);
      const t = this.trigger();
      let d = decideFeedWrite({ target, feedPrice, feedAgeSlots: age, maxFeedAge: this.o.maxFeedAge, moveBps: t.moveBps, heartbeatFraction: this.o.heartbeatFraction });
      if (d.reason === "no-target") {
        this.stats.skippedNoTarget++;
        if (!this.noTargetLogged) { this.noTargetLogged = true; this.log(`WARNING feed: no trusted spot and no hold -> NOT writing the AMM feed (age ${age}/${this.o.maxFeedAge}); it will expire and the AMM fails closed`); }
        return d;
      }
      if (this.noTargetLogged) { this.noTargetLogged = false; this.log("feed: spot is back, feed writes resume"); }
      if (!d.write) return d;
      if (this.busy) return { ...d, write: false };            // a fast-path write is in flight: it carries a newer price
      // an active GUARD (feed written with a confidence band while Pyth and the exchanges disagree) is owned by the fast
      // path: a hold / REST price written here with conf 0 would take the protection away
      if (this.feedState?.conf && this.now() - this.feedState.wroteMs < GUARD_HOLD_MS) return { ...d, write: false };
      const nowMs = this.now();
      const reason = this.gate(d, nowMs, t);
      if (reason === null) return { ...d, write: false };
      d = { ...d, reason };                                    // a refused move whose heartbeat is due goes out as the heartbeat
      if (!this.o.live) { this.bump(reason, 0); this.log(`DRY feed ${reason}: ${fmt(feedPrice)}->${fmt(target!)} gap ${d.gapBps.toFixed(2)} bps age ${age}/${this.o.maxFeedAge}`); return d; }
      this.busy = true;
      try {
        const sig = await this.send(target!, slot, reason);
        this.bump(reason, this.sigs * LAMPORTS_PER_SIGNATURE);
        this.stats.slowWrites++;
        this.stats.consecutiveFailures = 0; this.stats.lastWriteMs = this.now(); this.stats.lastAge = 0n;
        this.feedState = { price: target!, pubSlot: slot, seq: ++this.seq, wroteMs: this.now() };
        this.log(`feed ${reason}: ${fmt(feedPrice)}->${fmt(target!)} gap ${d.gapBps.toFixed(2)} bps age ${age}/${this.o.maxFeedAge} ${sig.slice(0, 12)}…`);
      } catch (e) {
        this.stats.failures++; this.stats.consecutiveFailures++;
        this.log(`ERROR feed write failed: ${errText(e).slice(0, 160)}`);
      } finally { this.busy = false; this.drainQueued(); }
      return d;
    } catch (e) {
      this.log(`ERROR feed tick: ${errText(e).slice(0, 160)}`);
      return null;
    }
  }

  private drainQueued() {
    const q = this.queued;
    this.queued = null;
    if (q && this.now() - q.recvMs <= 3_000) void this.onPrice(q);
  }
  private async blockhash(nowMs: number): Promise<string> {
    const load = () => (this.bhLoading ??= this.o.conn.getLatestBlockhash("confirmed").then((r) => { this.bh = { hash: r.blockhash, atMs: this.now() }; }).finally(() => { this.bhLoading = null; }));
    if (!this.bh || nowMs - this.bh.atMs > 45_000) await load();           // none / too old to trust: wait for a new one
    else if (nowMs - this.bh.atMs > 15_000) void load().catch(() => undefined); // refresh in the background, use the cached one now
    return this.bh!.hash;
  }
  /** keep the fast path's blockhash warm (call from a timer or from the keeper tick) */
  warm(): void { void this.blockhash(this.now()).catch(() => undefined); this.watch(); }
  private watch(): void {
    if (this.watching || !this.o.live || this.o.watchFeed === false) return;
    this.watching = true;
    try {
      this.o.conn.onAccountChange(this.o.feed, (a) => {
        try {
          const b = Buffer.from(a.data);
          if (b.length >= 32 && b.readUInt32LE(0) === MAGIC.FEED) this.seen = { price: b.readBigUInt64LE(FeedOff.price), pubSlot: b.readBigUInt64LE(FeedOff.publishSlot), atMs: this.now() };
        } catch { /* ignore */ }
      }, "processed");
    } catch { this.watching = false; }
  }

  /**
   * FAST path: a new trusted price (already cross-checked by the caller) arrived at `recvMs`. Decides from cached state
   * and, when a write is due, sends it at once. Returns the decision, or null when it could not decide (no fresh market
   * state yet / a write is in flight — the newest price is then re-evaluated as soon as that write lands).
   */
  async onPrice(p: { price: bigint; recvMs: number; conf?: bigint }): Promise<FeedDecision | null> {
    try {
      if (this.busy) { this.queued = p; return null; }
      const nowMs = this.now();
      const m = this.mkt, f = this.feedState, slot = this.slotEstimate(nowMs);
      if (!m || !f || slot === null) { this.stats.fastSkippedState++; return null; }
      const age = slot > f.pubSlot ? slot - f.pubSlot : 0n;
      const target = clampFeedToMark(p.price, m.mark, m.maxMoveBps, this.o.floorBps);
      const t = this.trigger();
      let d = decideFeedWrite({ target, feedPrice: f.price, feedAgeSlots: age, maxFeedAge: this.o.maxFeedAge, moveBps: t.moveBps, heartbeatFraction: this.o.heartbeatFraction });
      // GUARD: `conf` > 0 = the caller could not confirm this price (Pyth and the exchanges disagree / an unconfirmed jump).
      // The feed is written WITH that confidence band — the vault adds it to both sides of its reference (confMult), so
      // the quote covers both candidate prices instead of staying stale at the old one. Written when the band or the
      // price changed materially, re-asserted every GUARD_REFRESH_MS, and CLEARED (conf 0) by the first confirmed price.
      const conf = p.conf ?? 0n, had = f.conf ?? 0n;
      let guard = false;
      if (conf > 0n) {
        const grew = conf * 4n > had * 5n, stale = nowMs - f.wroteMs >= GUARD_REFRESH_MS;
        guard = had === 0n || grew || d.write || stale;
        if (!guard) return { ...d, write: false };
      } else if (had > 0n) guard = true;                           // confirmed again: take the band off at once
      if (guard && !d.write) d = { ...d, write: true, reason: "move" };
      if (!d.write) return d;
      const reason = guard ? "move" as FeedWriteReason : this.gate(d, nowMs, t);   // a guard write is never refused by the budget or the brake
      if (reason === null) return { ...d, write: false };
      d = { ...d, reason };
      if (guard) { this.stats.guardWrites++; this.log(conf > 0n ? `ALARM feed GUARD: unconfirmed price ${fmt(target)} written with a +/-${fmt(conf)} confidence band (the quote widens by it on both sides)` : `feed guard cleared: price ${fmt(target)} is confirmed again, confidence band removed`); }
      if (!this.o.live) { this.bump(reason, 0); this.stats.fastWrites++; this.feedState = { price: target, pubSlot: slot, seq: ++this.seq, wroteMs: this.now(), conf }; this.log(`DRY feed ${reason} (fast): ${fmt(f.price)}->${fmt(target)} gap ${d.gapBps.toFixed(2)} bps age ~${age}/${this.o.maxFeedAge}`); return d; }
      this.busy = true;
      try {
        const r = await this.sendFast(target, slot, reason, true, conf);
        const landMs = this.now();
        this.bump(reason, this.sigs * LAMPORTS_PER_SIGNATURE);
        this.stats.fastWrites++;
        this.stats.consecutiveFailures = 0; this.stats.lastWriteMs = landMs; this.stats.lastAge = 0n;
        this.feedState = { price: target, pubSlot: slot, seq: ++this.seq, wroteMs: landMs, conf };
        this.latency.toSend.push(r.sentMs - p.recvMs); this.latency.toLand.push(landMs - p.recvMs);
        if (this.latency.toLand.length > 5_000) { this.latency.toSend.splice(0, 1_000); this.latency.toLand.splice(0, 1_000); }
        this.log(`feed ${reason} (fast): ${fmt(f.price)}->${fmt(target)} gap ${d.gapBps.toFixed(2)} bps age ~${age}/${this.o.maxFeedAge} trig ${t.moveBps.toFixed(2)} sent +${r.sentMs - p.recvMs} ms landed +${landMs - p.recvMs} ms ${r.sig.slice(0, 12)}…`);
      } catch (e) {
        this.stats.failures++; this.stats.consecutiveFailures++;
        this.log(`ERROR feed write (fast) failed: ${errText(e).slice(0, 160)}`);
      } finally { this.busy = false; this.drainQueued(); }
      return d;
    } catch (e) {
      this.log(`ERROR feed fast path: ${errText(e).slice(0, 160)}`);
      return null;
    }
  }

  private bump(reason: FeedWriteReason, lamports: number) { this.stats.writes++; this.stats.byReason[reason]++; this.stats.lamports += lamports; }
  private build(price: bigint, publishSlot: bigint, blockhash: string, book = false, conf = 0n): Buffer {
    const { payer, authority } = this.o;
    this.nonce = (this.nonce + 1) % 1_000;                       // two identical heartbeat writes must not be the same transaction
    const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash })
      .add(ComputeBudgetProgram.setComputeUnitLimit({ units: FEED_WRITE_CU_LIMIT + (book ? FEED_BOOK_CU_LIMIT + (this.o.book?.refreshLp && this.lpLeg ? FEED_BOOK_REFRESH_CU_LIMIT : 0) : 0) + this.nonce }))
      .add(customFeedWrite(this.o.feedProgram, { feed: this.o.feed, authority: authority.publicKey, price, conf, publishSlot }));
    // the quote's mark is caller-supplied (a direct op 2 is unauthenticated and only its EWMA side effect matters): the
    // price just written, so the reference can never be outside the mark band
    if (book && this.o.book?.refreshLp && this.lpLeg) tx.add(refreshLeg(this.o.book.refreshLp.percolator, { dex: this.o.book.refreshLp.dex, market: this.o.book.refreshLp.market, portfolio: this.o.book.lpPortfolio }));
    if (book && this.o.book) tx.add(oracleAmmQuoteIx(this.o.book.matcherProgram, { ctx: this.o.book.ctx, feed: this.o.feed, lpPortfolio: this.o.book.lpPortfolio, seq: BigInt(this.nonce),
      offer: { mode: TRADE_MODE.NETTED, takerIsLong: this.bookBuy, marketId: this.o.book.marketId, maxQty: 1n, markPrice: price, maxMoveBps: this.mkt?.maxMoveBps ?? 100n } }));
    if (payer.publicKey.equals(authority.publicKey)) tx.sign(authority); else tx.sign(payer, authority);
    return tx.serialize();
  }
  /** fast send: cached blockhash, no preflight, done as soon as the transaction is visible at `processed` */
  private async sendFast(price: bigint, publishSlot: bigint, reason: FeedWriteReason, allowBook = true, conf = 0n): Promise<{ sig: string; sentMs: number }> {
    const { conn } = this.o;
    const book = reason === "move" && allowBook && conf === 0n && this.bookOn();   // a guarded feed may be unquotable (conf too wide): never book with it
    const raw = this.build(price, publishSlot, await this.blockhash(this.now()), book, conf);
    const sig = await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 });
    const sentMs = this.now();
    this.o.onSent?.({ sig, reason, lamports: this.sigs * LAMPORTS_PER_SIGNATURE, atMs: sentMs });
    const timeout = Math.min(this.o.confirmTimeoutMs ?? 15_000, 8_000);
    // iteration-counted (20 ms steps): independent of the injected clock
    for (let n = 1; n <= timeout / 20; n++) {
      await new Promise((r) => setTimeout(r, 20));
      // the account subscription shows exactly our write: landed
      if (this.seen && this.seen.price === price && this.seen.pubSlot === publishSlot && this.seen.atMs >= sentMs) { if (book) { this.bookStats.booked++; this.bookFails = 0; } return { sig, sentMs }; }
      if (n % 10 !== 0) continue;
      const st = (await conn.getSignatureStatuses([sig]).catch(() => null))?.value[0];
      if (st?.err && book) {
        // the booking quote failed and took the feed write with it: write the feed alone, now
        this.bookFailed(JSON.stringify(st.err));
        return this.sendFast(price, publishSlot, reason, false, conf);
      }
      if (st?.err) throw new Error(`transaction failed: ${JSON.stringify(st.err)}`);
      if (st) { if (book) { this.bookStats.booked++; this.bookFails = 0; } return { sig, sentMs }; }
      if (n % 60 === 0) await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => undefined);
    }
    this.bh = null;                                              // maybe the cached blockhash was the problem: fetch a new one next time
    throw new Error(`not visible within ${timeout} ms (${sig.slice(0, 12)}…)`);
  }
  private async send(price: bigint, publishSlot: bigint, reason: FeedWriteReason): Promise<string> {
    const { conn } = this.o;
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
    this.bh = { hash: blockhash, atMs: this.now() };
    let book = reason === "move" && this.bookOn();
    let raw = this.build(price, publishSlot, blockhash, book);
    let sig: string;
    try { sig = await conn.sendRawTransaction(raw, { preflightCommitment: "confirmed", maxRetries: 0 }); }
    catch (e) {
      if (!book) throw e;
      // preflight rejected the booking quote (nothing was sent, nothing paid): send the feed write alone
      this.bookFailed(errText(e)); book = false;
      raw = this.build(price, publishSlot, blockhash, false);
      sig = await conn.sendRawTransaction(raw, { preflightCommitment: "confirmed", maxRetries: 0 });
    }
    if (book) { this.bookStats.booked++; this.bookFails = 0; }
    this.o.onSent?.({ sig, reason, lamports: this.sigs * LAMPORTS_PER_SIGNATURE, atMs: this.now() });
    const t0 = this.now(), timeout = this.o.confirmTimeoutMs ?? 15_000;
    for (let n = 0; this.now() - t0 < timeout; n++) {
      await new Promise((r) => setTimeout(r, 300));
      const st = (await conn.getSignatureStatuses([sig]).catch(() => null))?.value[0];
      if (st?.err) throw new Error(`transaction failed: ${JSON.stringify(st.err)}`);
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return sig;
      if (n % 6 === 5) {
        if ((await conn.getBlockHeight("confirmed").catch(() => 0)) > lastValidBlockHeight) break;
        await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => undefined);
      }
    }
    throw new Error(`not confirmed within ${timeout} ms (${sig.slice(0, 12)}…)`);
  }
}
const fmt = (n: bigint) => (Number(n) / 1e6).toFixed(2);
