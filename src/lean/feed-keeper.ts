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
import { customFeedWrite } from "./instructions.js";
import { clampFeedToMark } from "./parsers.js";
import { FeedOff, MAGIC } from "./constants.js";

export const DEFAULT_FEED_MOVE_BPS = 3;
export const DEFAULT_FEED_HEARTBEAT_FRACTION = 0.7;
/** compute budget of a feed-only write (the feed program's write measured ~500 CU on devnet) */
export const FEED_WRITE_CU_LIMIT = 20_000;
export const LAMPORTS_PER_SIGNATURE = 5_000;
/** Brake: at most this many MOVE-triggered writes per rolling hour (heartbeats are never braked — they are what keeps the
 *  AMM open). Without it a choppy market could cost one write per poll (43,200/day at a 2 s poll). 900/h caps a market at
 *  21,600 move writes/day = 0.108 SOL/day with the oracle key paying. */
export const DEFAULT_FEED_MAX_MOVES_PER_HOUR = 900;

export type FeedWriteReason = "move" | "heartbeat";
export interface FeedDecision { write: boolean; reason: FeedWriteReason | "fresh" | "no-target"; gapBps: number; heartbeatAtSlots: bigint }

/** Pure decision: should the feed be rewritten now? `target` = the (already clamped) price that would be written, or null. */
export function decideFeedWrite(i: {
  target: bigint | null; feedPrice: bigint; feedAgeSlots: bigint; maxFeedAge: bigint; moveBps?: number; heartbeatFraction?: number;
}): FeedDecision {
  const moveBps = i.moveBps ?? DEFAULT_FEED_MOVE_BPS, hb = i.heartbeatFraction ?? DEFAULT_FEED_HEARTBEAT_FRACTION;
  if (!(moveBps > 0) || !(hb > 0 && hb < 1)) throw new RangeError("decideFeedWrite: moveBps must be > 0 and heartbeatFraction in (0, 1)");
  // floor (not ceil): never LATER than the configured fraction; at least 1 slot
  const hbAt = BigInt(Math.max(1, Math.floor(Number(i.maxFeedAge) * hb)));
  if (i.target === null) return { write: false, reason: "no-target", gapBps: NaN, heartbeatAtSlots: hbAt };
  const gap = i.target > i.feedPrice ? i.target - i.feedPrice : i.feedPrice - i.target;
  const gapBps = i.feedPrice > 0n ? Number((gap * 1_000_000n) / i.feedPrice) / 100 : Infinity;
  // integer comparison (no float edge): gap / feed >= moveBps / 1e4
  if (i.feedPrice === 0n || gap * 1_000_000n >= i.feedPrice * BigInt(Math.round(moveBps * 100))) return { write: true, reason: "move", gapBps, heartbeatAtSlots: hbAt };
  if (i.feedAgeSlots >= hbAt) return { write: true, reason: "heartbeat", gapBps, heartbeatAtSlots: hbAt };
  return { write: false, reason: "fresh", gapBps, heartbeatAtSlots: hbAt };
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
}
export interface FeedTickInfo {
  /** Market.markPrice / maxMoveBps as just read; `spot` = trusted off-chain spot (or null), `hold` = liveness hold target (or null) */
  mark: bigint; maxMoveBps: bigint; spot: bigint | null; hold: bigint | null; slot: bigint;
  /** true when this tick's oracle push already rewrote the feed (same transaction) */
  pushed: boolean;
}

/** Stateful feed writer driven once per keeper tick (after the oracle decision). Never throws. */
export class FeedWriter {
  readonly stats = { writes: 0, byReason: { move: 0, heartbeat: 0 } as Record<FeedWriteReason, number>, failures: 0, consecutiveFailures: 0, lamports: 0, startedMs: 0, skippedNoTarget: 0, braked: 0, maxAgeSeen: 0n, lastAge: 0n, lastWriteMs: 0 };
  private moveTimes: number[] = [];
  private braking = false;
  /** true while the feed (as last observed) is older than the ctx's maxFeedAge = the AMM is closed for this market */
  get feedStale(): boolean { return this.stats.lastAge > this.o.maxFeedAge; }
  private readonly log: (l: string) => void;
  private readonly now: () => number;
  private nonce = 0;
  private noTargetLogged = false;
  constructor(private readonly o: FeedWriterOptions) {
    this.log = o.log ?? (() => undefined);
    this.now = o.now ?? Date.now;
    this.stats.startedMs = this.now();
  }
  /** lamports / day at the observed write rate, and the split by reason */
  costLine(): string {
    const s = this.stats, days = Math.max(1e-9, (this.now() - s.startedMs) / 86_400_000);
    return `feed writes ${s.writes} (move ${s.byReason.move}, heartbeat ${s.byReason.heartbeat}, failed ${s.failures}) = ${(s.writes / days).toFixed(0)}/day, ` +
      `${(s.lamports / days / 1e9).toFixed(5)} SOL/day at ${LAMPORTS_PER_SIGNATURE * (this.o.payer.publicKey.equals(this.o.authority.publicKey) ? 1 : 2)} lamports/write; max feed age seen ${s.maxAgeSeen}/${this.o.maxFeedAge} slots`;
  }
  async afterTick(i: FeedTickInfo): Promise<FeedDecision | null> {
    try {
      if (i.pushed) return null;                               // the oracle push carried the feed write
      const acc = await this.o.conn.getAccountInfoAndContext(this.o.feed, "confirmed");
      if (!acc.value || acc.value.data.length < 32 || Buffer.from(acc.value.data).readUInt32LE(0) !== MAGIC.FEED) { this.log(`ERROR feed account ${this.o.feed.toBase58()} missing / not a FEED`); return null; }
      const b = Buffer.from(acc.value.data);
      const feedPrice = b.readBigUInt64LE(FeedOff.price), pub = b.readBigUInt64LE(FeedOff.publishSlot);
      const slot = BigInt(acc.context.slot);
      const age = slot > pub ? slot - pub : 0n;
      if (age > this.stats.maxAgeSeen) this.stats.maxAgeSeen = age;
      this.stats.lastAge = age;
      const raw = i.spot ?? i.hold;
      const target = raw === null ? null : clampFeedToMark(raw, i.mark, i.maxMoveBps, this.o.floorBps);
      const d = decideFeedWrite({ target, feedPrice, feedAgeSlots: age, maxFeedAge: this.o.maxFeedAge, moveBps: this.o.moveBps, heartbeatFraction: this.o.heartbeatFraction });
      if (d.reason === "no-target") {
        this.stats.skippedNoTarget++;
        if (!this.noTargetLogged) { this.noTargetLogged = true; this.log(`WARNING feed: no trusted spot and no hold -> NOT writing the AMM feed (age ${age}/${this.o.maxFeedAge}); it will expire and the AMM fails closed`); }
        return d;
      }
      if (this.noTargetLogged) { this.noTargetLogged = false; this.log("feed: spot is back, feed writes resume"); }
      if (!d.write) return d;
      const reason = d.reason as FeedWriteReason;
      // brake: MOVE writes only (a heartbeat is always allowed; once the feed ages to the heartbeat point it is written anyway)
      const nowMs = this.now(), cap = this.o.maxMovesPerHour ?? DEFAULT_FEED_MAX_MOVES_PER_HOUR;
      while (this.moveTimes.length && nowMs - this.moveTimes[0] >= 3_600_000) this.moveTimes.shift();
      if (reason === "move" && this.moveTimes.length >= cap) {
        this.stats.braked++;
        if (!this.braking) { this.braking = true; this.log(`ALARM feed BRAKE: ${this.moveTimes.length} move writes in the last hour >= ${cap}; only heartbeat writes until the window clears`); }
        return { ...d, write: false };
      }
      if (this.braking && this.moveTimes.length < cap) { this.braking = false; this.log("feed brake released"); }
      if (reason === "move") this.moveTimes.push(nowMs);
      if (!this.o.live) { this.bump(reason, 0); this.log(`DRY feed ${reason}: ${fmt(feedPrice)}->${fmt(target!)} gap ${d.gapBps.toFixed(2)} bps age ${age}/${this.o.maxFeedAge}`); return d; }
      const sigs = this.o.payer.publicKey.equals(this.o.authority.publicKey) ? 1 : 2;
      try {
        const sig = await this.send(target!, slot);
        this.bump(reason, sigs * LAMPORTS_PER_SIGNATURE);
        this.stats.consecutiveFailures = 0; this.stats.lastWriteMs = this.now(); this.stats.lastAge = 0n;
        this.log(`feed ${reason}: ${fmt(feedPrice)}->${fmt(target!)} gap ${d.gapBps.toFixed(2)} bps age ${age}/${this.o.maxFeedAge} ${sig.slice(0, 12)}…`);
      } catch (e) {
        this.stats.failures++; this.stats.consecutiveFailures++;
        this.log(`ERROR feed write failed: ${String((e as Error)?.message ?? e).replace(/api-key=[^&\s"']+/g, "api-key=***").slice(0, 160)}`);
      }
      return d;
    } catch (e) {
      this.log(`ERROR feed tick: ${String((e as Error)?.message ?? e).replace(/api-key=[^&\s"']+/g, "api-key=***").slice(0, 160)}`);
      return null;
    }
  }
  private bump(reason: FeedWriteReason, lamports: number) { this.stats.writes++; this.stats.byReason[reason]++; this.stats.lamports += lamports; }
  private async send(price: bigint, publishSlot: bigint): Promise<string> {
    const { conn, payer, authority } = this.o;
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
    this.nonce = (this.nonce + 1) % 1_000;                       // two identical heartbeat writes must not be the same transaction
    const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash })
      .add(ComputeBudgetProgram.setComputeUnitLimit({ units: FEED_WRITE_CU_LIMIT + this.nonce }))
      .add(customFeedWrite(this.o.feedProgram, { feed: this.o.feed, authority: authority.publicKey, price, publishSlot }));
    if (payer.publicKey.equals(authority.publicKey)) tx.sign(authority); else tx.sign(payer, authority);
    const raw = tx.serialize();
    const sig = await conn.sendRawTransaction(raw, { preflightCommitment: "confirmed", maxRetries: 0 });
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
