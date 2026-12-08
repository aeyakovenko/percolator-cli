/**
 * Pure tests for the feed-only keeper mode (src/lean/feed-keeper.ts): the move / heartbeat decision rule, the replay
 * on a recorded 25 h BTC series (writes per day in a moving market), the flat-market bound, and the FeedWriter's
 * tick behaviour against a fake connection (dry mode — nothing is ever sent).
 *
 *   npx -y tsx --test tests/lean/feed-keeper.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import { Keypair, Transaction } from "@solana/web3.js";
import {
  decideFeedWrite, simulateFeedWrites, flatMarketWritesPerDay, FeedWriter, DEFAULT_FEED_MOVE_BPS, DEFAULT_FEED_HEARTBEAT_FRACTION, LAMPORTS_PER_SIGNATURE,
} from "../../src/lean/feed-keeper.js";
import { MAGIC } from "../../src/lean/constants.js";

const E6 = 1_000_000n, P = 60_000n * E6;
const d = (o: Partial<Parameters<typeof decideFeedWrite>[0]>) => decideFeedWrite({ target: P, feedPrice: P, feedAgeSlots: 0n, maxFeedAge: 150n, ...o });

test("defaults: 3 bps move trigger, heartbeat at 70% of maxFeedAge", () => {
  assert.equal(DEFAULT_FEED_MOVE_BPS, 3);
  assert.equal(DEFAULT_FEED_HEARTBEAT_FRACTION, 0.7);
  assert.equal(d({}).heartbeatAtSlots, 105n);
});

test("move trigger: fires at exactly moveBps from the FEED price, either direction; never on a smaller move", () => {
  const gap3 = (P * 3n) / 10_000n;
  assert.deepEqual([d({ target: P + gap3 }).write, d({ target: P + gap3 }).reason], [true, "move"]);
  assert.deepEqual([d({ target: P - gap3 }).write, d({ target: P - gap3 }).reason], [true, "move"]);
  assert.deepEqual([d({ target: P + gap3 - 1n }).write, d({ target: P + gap3 - 1n }).reason], [false, "fresh"]);
  assert.equal(d({ target: P + gap3 }).gapBps, 3);
  assert.equal(d({ target: P + (P * 10n) / 10_000n, moveBps: 10 }).write, true);
  assert.equal(d({ target: P + (P * 9n) / 10_000n, moveBps: 10 }).write, false);
  assert.equal(d({ target: P + (P * 5n) / 100_000n, moveBps: 0.5 }).write, true);            // sub-bps thresholds are exact too
  assert.equal(d({ feedPrice: 0n }).reason, "move");                                         // a never-written feed is written at once
});

test("heartbeat: only when the feed's age reaches the fraction of maxFeedAge — a flat market never expires, and is not spammed", () => {
  assert.deepEqual([d({ feedAgeSlots: 104n }).write, d({ feedAgeSlots: 104n }).reason], [false, "fresh"]);
  assert.deepEqual([d({ feedAgeSlots: 105n }).write, d({ feedAgeSlots: 105n }).reason], [true, "heartbeat"]);
  assert.equal(d({ feedAgeSlots: 6_299n, maxFeedAge: 9_000n }).write, false);
  assert.equal(d({ feedAgeSlots: 6_300n, maxFeedAge: 9_000n }).write, true);
  assert.equal(d({ feedAgeSlots: 35n, maxFeedAge: 50n }).reason, "heartbeat");
  assert.equal(d({ feedAgeSlots: 1n, maxFeedAge: 1n }).reason, "heartbeat");                   // floor(0.7) clamps to 1 slot
  assert.equal(d({ feedAgeSlots: 100n, heartbeatFraction: 0.5 }).write, true);
  assert.throws(() => d({ heartbeatFraction: 1 }), /heartbeatFraction/);
  assert.throws(() => d({ moveBps: 0 }), /moveBps/);
});

test("no trusted target: NEVER write, however old the feed is (the feed expires and the AMM fails closed)", () => {
  for (const age of [0n, 105n, 149n, 10_000n]) assert.deepEqual([d({ target: null, feedAgeSlots: age }).write, d({ target: null, feedAgeSlots: age }).reason], [false, "no-target"]);
});

test("flat market: one heartbeat per 105 slots = ~2,057 writes/day at maxFeedAge 150 (~0.0103 SOL/day with the oracle key paying)", () => {
  assert.equal(Math.round(flatMarketWritesPerDay(150)), 2057);
  assert.equal(Math.round(flatMarketWritesPerDay(50)), 6171);
  assert.equal(Math.round(flatMarketWritesPerDay(9_000)), 34);
  assert.ok(Math.abs(flatMarketWritesPerDay(150) * LAMPORTS_PER_SIGNATURE / 1e9 - 0.010286) < 1e-5);
  // replaying a constant series gives the same rate and zero move writes
  const flat = Array.from({ length: 43_200 }, (_, i) => ({ tMs: i * 2_000, price: 60_000 }));      // 24 h of 2 s ticks
  const r = simulateFeedWrites(flat, { maxFeedAge: 150 });
  assert.equal(r.moves, 1);                                                                        // the very first write of an empty feed
  assert.ok(Math.abs(r.writesPerDay - 2057) < 25, `flat replay ${r.writesPerDay}`);                // 2 s polling quantises 42 s to 42 s
});

test("recorded 25 h BTC series (1-minute closes): move-triggered writes dominate less than the heartbeat at 3 bps", () => {
  const fx = JSON.parse(fs.readFileSync(new URL("./fixtures/btc-usd-1m-25h.json", import.meta.url), "utf8"));
  const series = (fx.candles as [number, number][]).map(([t, p]) => ({ tMs: t * 1000, price: p })).sort((a, b) => a.tMs - b.tMs);
  const r150 = simulateFeedWrites(series, { maxFeedAge: 150 });
  // 1-minute samples: every sample is >= 105 slots (42 s) after the previous write, so EVERY minute writes (move or heartbeat):
  // the minute series bounds the rate from below at 1,440/day; the true rate lies between that and flat-rate + intra-minute moves.
  assert.ok(r150.writesPerDay > 1_400 && r150.writesPerDay <= 1_441, `150: ${JSON.stringify(r150)}`);
  assert.ok(r150.moves > 0 && r150.heartbeats > 0);
  // with a long maxFeedAge the heartbeat disappears and only real >= 3 bps moves write
  const r9000 = simulateFeedWrites(series, { maxFeedAge: 9_000 });
  assert.equal(r9000.moves + r9000.heartbeats, r9000.writes);
  assert.ok(r9000.writesPerDay < r150.writesPerDay && r9000.movesPerDay > 100, `9000: ${JSON.stringify(r9000)}`);
  const r10 = simulateFeedWrites(series, { maxFeedAge: 9_000, moveBps: 10 });
  assert.ok(r10.movesPerDay < r9000.movesPerDay);
});

// ---------------------------------------------------------------- FeedWriter against a fake connection (dry: nothing sent)
function fakeConn(feedPrice: bigint, publishSlot: bigint, slotNow: number) {
  const data = Buffer.alloc(64);
  data.writeUInt32LE(MAGIC.FEED, 0); data.writeBigUInt64LE(feedPrice, 8); data.writeBigUInt64LE(publishSlot, 24);
  let sent = 0;
  return {
    conn: { getAccountInfoAndContext: async () => ({ context: { slot: slotNow }, value: { data } }), sendRawTransaction: async () => { sent++; return "sig"; } } as any,
    sent: () => sent,
  };
}
const mkWriter = (conn: any, logs: string[], o: Partial<ConstructorParameters<typeof FeedWriter>[0]> = {}) => {
  const k = Keypair.generate();
  return new FeedWriter({ conn, feedProgram: Keypair.generate().publicKey, feed: Keypair.generate().publicKey, authority: k, payer: k, maxFeedAge: 150n, floorBps: 20n, live: false, log: (l) => logs.push(l), ...o });
};
const tick = (o: Partial<Parameters<FeedWriter["afterTick"]>[0]> = {}) => ({ mark: P, maxMoveBps: 100n, spot: P, hold: null, slot: 1_000n, pushed: false, ...o });

test("FeedWriter: skips after an oracle push, writes on move / heartbeat, clamps the target into the band around the mark", async () => {
  const logs: string[] = [];
  const fresh = fakeConn(P, 990n, 1_000);
  const w = mkWriter(fresh.conn, logs);
  assert.equal(await w.afterTick(tick({ pushed: true })), null);                                   // the push tx already wrote the feed
  assert.equal((await w.afterTick(tick()))!.reason, "fresh");
  assert.equal((await w.afterTick(tick({ spot: P + (P * 3n) / 10_000n })))!.reason, "move");
  assert.equal(w.stats.byReason.move, 1);
  // spot 200 bps above the mark: the WRITTEN target is clamped to mark + 78 bps (maxMove 100 - floor 20 - 2)
  await w.afterTick(tick({ spot: P + (P * 200n) / 10_000n }));
  assert.match(logs[logs.length - 1], /DRY feed move: 60000\.00->60468\.00 gap 78\.00 bps/);
  // heartbeat when old, with an unchanged price
  const old = fakeConn(P, 890n, 1_000);
  const w2 = mkWriter(old.conn, logs);
  assert.equal((await w2.afterTick(tick()))!.reason, "heartbeat");
  assert.equal(w2.stats.maxAgeSeen, 110n);
  // hold target keeps the feed alive when spot is briefly unavailable; nothing at all -> no write, one warning
  assert.equal((await w2.afterTick(tick({ spot: null, hold: P })))!.reason, "heartbeat");
  const before = logs.length;
  assert.equal((await w2.afterTick(tick({ spot: null, hold: null })))!.reason, "no-target");
  assert.equal((await w2.afterTick(tick({ spot: null, hold: null })))!.reason, "no-target");
  assert.equal(logs.slice(before).filter((l) => /NOT writing the AMM feed/.test(l)).length, 1);
  assert.equal(old.sent() + fresh.sent(), 0);                                                      // dry mode never sends
  assert.match(w2.costLine(), /feed writes 2 \(move 0, heartbeat 2, failed 0\)/);
});

test("FeedWriter never throws: a broken RPC or a non-FEED account is logged and skipped", async () => {
  const logs: string[] = [];
  const bad = mkWriter({ getAccountInfoAndContext: async () => { throw new Error("rpc down api-key=SECRET"); } } as any, logs);
  assert.equal(await bad.afterTick(tick()), null);
  assert.ok(logs.some((l) => /ERROR feed tick/.test(l)) && !logs.some((l) => /SECRET/.test(l)));
  const notFeed = mkWriter({ getAccountInfoAndContext: async () => ({ context: { slot: 1 }, value: { data: Buffer.alloc(64) } }) } as any, logs);
  assert.equal(await notFeed.afterTick(tick()), null);
  assert.ok(logs.some((l) => /not a FEED/.test(l)));
});

test("FeedWriter brake: MOVE writes are capped per rolling hour, heartbeats are never braked, stale feed is visible for health", async () => {
  const logs: string[] = [];
  let nowMs = 1_000_000;
  const moving = fakeConn(P, 995n, 1_000);                       // fresh feed, every tick's spot is 5 bps away -> a move each time
  const w = mkWriter(moving.conn, logs, { maxMovesPerHour: 3, now: () => nowMs });
  const far = tick({ spot: P + (P * 5n) / 10_000n });
  for (let i = 0; i < 3; i++) { assert.equal((await w.afterTick(far))!.write, true); nowMs += 2_000; }
  const braked = await w.afterTick(far);
  assert.deepEqual([braked!.write, braked!.reason], [false, "move"]);
  assert.equal(w.stats.braked, 1);
  assert.equal(logs.filter((l) => /ALARM feed BRAKE/.test(l)).length, 1);
  await w.afterTick(far);
  assert.equal(logs.filter((l) => /ALARM feed BRAKE/.test(l)).length, 1);        // logged once
  nowMs += 3_600_000;                                            // the window clears
  assert.equal((await w.afterTick(far))!.write, true);
  assert.ok(logs.some((l) => /feed brake released/.test(l)));
  // heartbeat while the move budget is zero: an old feed is still rewritten
  const old = fakeConn(P, 800n, 1_000);
  const w2 = mkWriter(old.conn, logs, { maxMovesPerHour: 0, now: () => nowMs });
  assert.equal(w2.feedStale, false);
  const hb = await w2.afterTick(tick());
  assert.deepEqual([hb!.write, hb!.reason], [true, "heartbeat"]);
  assert.equal(w2.stats.lastAge, 200n);
  assert.equal(w2.feedStale, true);                              // age 200 > maxFeedAge 150 (dry mode: nothing was actually written)
});

// ---------------------------------------------------------------- liveness: the MOVE budget never blocks a due heartbeat
const GAP5 = P + (P * 5n) / 10_000n;                             // 5 bps away from the feed: a MOVE at the 3 bps trigger
const OFF = () => ({ multiplier: 1, exhausted: true });          // budget governor: move writes are off

test("decideFeedWrite: heartbeatDue is reported whatever the reason — a move and a heartbeat can be due at once", () => {
  assert.deepEqual([d({ feedAgeSlots: 104n }).heartbeatDue, d({ feedAgeSlots: 105n }).heartbeatDue], [false, true]);
  const both = d({ target: GAP5, feedAgeSlots: 110n });
  assert.deepEqual([both.write, both.reason, both.heartbeatDue], [true, "move", true]);
  const moveOnly = d({ target: GAP5, feedAgeSlots: 10n });
  assert.deepEqual([moveOnly.reason, moveOnly.heartbeatDue], ["move", false]);
  assert.equal(d({ target: null, feedAgeSlots: 500n }).heartbeatDue, true);   // still never written without a target
  assert.equal(d({ target: null, feedAgeSlots: 500n }).write, false);
});

test("FeedWriter: budget exhausted + a price gap + heartbeat due -> the write goes out AS A HEARTBEAT (slow path)", async () => {
  const logs: string[] = [];
  // feed 110 slots old (heartbeat at 105) and the spot is 5 bps away: the raw decision is "move"
  const old = fakeConn(P, 890n, 1_000);
  const w = mkWriter(old.conn, logs, { governor: OFF });
  const r = await w.afterTick(tick({ spot: GAP5 }));
  assert.deepEqual([r!.write, r!.reason, r!.heartbeatDue], [true, "heartbeat", true]);
  assert.deepEqual(w.stats.byReason, { move: 0, heartbeat: 1 });
  assert.equal(w.stats.budgetSkips, 1);                          // the MOVE was refused...
  assert.ok(logs.some((l) => /budget exhausted -> MOVE writes are OFF/.test(l)));
  assert.match(logs[logs.length - 1], /DRY feed heartbeat: 60000\.00->60030\.00 gap 5\.00 bps age 110\/150/);   // ...the liveness write was not
  // it keeps firing for as long as the gap stays open and the budget stays off (it used to starve until the feed expired)
  for (let i = 0; i < 5; i++) assert.equal((await w.afterTick(tick({ spot: GAP5 })))!.reason, "heartbeat");
  assert.equal(w.stats.byReason.heartbeat, 6);
  assert.equal(logs.filter((l) => /MOVE writes are OFF/.test(l)).length, 1);
  // a FRESH feed with the same gap: the move stays refused — the budget still does its job
  const fresh = fakeConn(P, 990n, 1_000);
  const w2 = mkWriter(fresh.conn, logs, { governor: OFF });
  const r2 = await w2.afterTick(tick({ spot: GAP5 }));
  assert.deepEqual([r2!.write, r2!.reason, r2!.heartbeatDue], [false, "move", false]);
  assert.deepEqual(w2.stats.byReason, { move: 0, heartbeat: 0 });
  // one slot short of the heartbeat point: refused; at the point: written
  const w3 = mkWriter(fakeConn(P, 896n, 1_000).conn, logs, { governor: OFF });
  assert.equal((await w3.afterTick(tick({ spot: GAP5 })))!.write, false);
  const w4 = mkWriter(fakeConn(P, 895n, 1_000).conn, logs, { governor: OFF });
  assert.deepEqual([(await w4.afterTick(tick({ spot: GAP5 })))!.write, w4.stats.byReason.heartbeat], [true, 1]);
});

test("FeedWriter: the per-hour move BRAKE does not block a due heartbeat either, and a heartbeat uses no move slot", async () => {
  const logs: string[] = [];
  let nowMs = 1_000_000;
  const w = mkWriter(fakeConn(P, 890n, 1_000).conn, logs, { maxMovesPerHour: 1, now: () => nowMs });
  assert.equal((await w.afterTick(tick({ spot: GAP5 })))!.reason, "move");          // the one allowed move
  nowMs += 2_000;
  const r = await w.afterTick(tick({ spot: GAP5 }));                                // braked, feed still old (dry mode writes nothing)
  assert.deepEqual([r!.write, r!.reason], [true, "heartbeat"]);
  assert.deepEqual(w.stats.byReason, { move: 1, heartbeat: 1 });
  assert.equal(w.stats.braked, 1);
  nowMs += 3_600_000;                                                               // the window clears: exactly one move slot again
  assert.equal((await w.afterTick(tick({ spot: GAP5 })))!.reason, "move");
  assert.equal((await w.afterTick(tick({ spot: GAP5 })))!.reason, "heartbeat");
});

test("FeedWriter fast path: an exhausted budget refuses the move while the feed is fresh, and writes the heartbeat once it is due", async () => {
  const logs: string[] = [];
  let nowMs = 5_000_000;
  const w = mkWriter(fakeConn(P, 995n, 1_000).conn, logs, { governor: OFF, now: () => nowMs, slotMs: 10 });
  assert.equal((await w.afterTick(tick()))!.reason, "fresh");                       // caches the mark, the slot and the feed
  const early = await w.onPrice({ price: GAP5, recvMs: nowMs });                    // feed ~5 slots old
  assert.deepEqual([early!.write, early!.reason], [false, "move"]);
  nowMs += 2_000;                                                                   // ~200 slots later at 10 ms / slot
  const late = await w.onPrice({ price: GAP5, recvMs: nowMs });
  assert.deepEqual([late!.write, late!.reason, late!.heartbeatDue], [true, "heartbeat", true]);
  assert.deepEqual(w.stats.byReason, { move: 0, heartbeat: 1 });
  assert.equal(w.stats.fastWrites, 1);
  assert.match(logs[logs.length - 1], /DRY feed heartbeat \(fast\)/);
});

test("FeedWriter live: the downgraded write is SENT and charged as a heartbeat (mandatory spend), without the vol-booking quote", async () => {
  const logs: string[] = [], sent: Transaction[] = [], charged: string[] = [];
  const data = Buffer.alloc(64);
  data.writeUInt32LE(MAGIC.FEED, 0); data.writeBigUInt64LE(P, 8); data.writeBigUInt64LE(890n, 24);
  const conn = {
    getAccountInfoAndContext: async () => ({ context: { slot: 1_000 }, value: { data } }),
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }),
    sendRawTransaction: async (raw: Buffer) => { sent.push(Transaction.from(raw)); return `sig${sent.length}`; },
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "confirmed", err: null }] }),
  } as any;
  const k = () => Keypair.generate().publicKey;
  const w = mkWriter(conn, logs, { live: true, governor: OFF, onSent: (i) => charged.push(`${i.reason}:${i.lamports}`),
    book: { matcherProgram: k(), ctx: k(), lpPortfolio: k(), marketId: 0n } });
  const r = await w.afterTick(tick({ spot: GAP5 }));
  assert.deepEqual([r!.write, r!.reason], [true, "heartbeat"]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].instructions.length, 2, "compute budget + feed write only: a heartbeat is never booked");
  assert.deepEqual(charged, [`heartbeat:${LAMPORTS_PER_SIGNATURE}`]);
  assert.deepEqual(w.stats.byReason, { move: 0, heartbeat: 1 });
  assert.equal(w.stats.lamports, LAMPORTS_PER_SIGNATURE);
  assert.ok(logs.some((l) => /^feed heartbeat: 60000\.00->60030\.00/.test(l)));
});

test("FeedWriter logs go through the shared mask: no RPC api key and no Bearer token in any line", async () => {
  const logs: string[] = [];
  const boom = () => { throw new Error("401 from https://rpc.example/?api-key=SECRETKEY (Authorization: Bearer SECRETTOKEN.abc)"); };
  const w = mkWriter({ getAccountInfoAndContext: async () => boom() } as any, logs);
  assert.equal(await w.afterTick(tick()), null);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^ERROR feed tick: 401 from https:\/\/rpc\.example\/\?api-key=\*\*\* \(Authorization: Bearer \*\*\*\)$/);
  // live write failure (slow path): the send error is masked too
  const data = Buffer.alloc(64);
  data.writeUInt32LE(MAGIC.FEED, 0); data.writeBigUInt64LE(P, 8); data.writeBigUInt64LE(890n, 24);
  const w2 = mkWriter({ getAccountInfoAndContext: async () => ({ context: { slot: 1_000 }, value: { data } }), getLatestBlockhash: async () => boom() } as any, logs, { live: true });
  await w2.afterTick(tick());
  assert.equal(w2.stats.failures, 1);
  assert.ok(logs.some((l) => /ERROR feed write failed/.test(l)));
  assert.ok(!logs.some((l) => /SECRETKEY|SECRETTOKEN/.test(l)), logs.join("\n"));
});

test("FeedWriter live: a confirmed GUARD write keeps its band and hold time when afterTick reads it back (no conf-0 overwrite)", async () => {
  const logs: string[] = [];
  const feedProgram = Keypair.generate().publicKey;
  const acct = Buffer.alloc(64);
  acct.writeUInt32LE(MAGIC.FEED, 0); acct.writeBigUInt64LE(P, 8); acct.writeBigUInt64LE(995n, 24);
  let nowMs = 5_000_000, slotNow = 1_000, sends = 0;
  const conn = {
    getAccountInfoAndContext: async () => ({ context: { slot: slotNow }, value: { data: Buffer.from(acct) } }),
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }),
    // the chain applies the feed write: its 32-byte instruction data is the account's first 32 bytes
    sendRawTransaction: async (raw: Buffer) => {
      sends++;
      const ixFeed = Transaction.from(raw).instructions.find((x) => x.programId.equals(feedProgram))!;
      ixFeed.data.copy(acct, 0, 0, 32);
      return `sig${sends}`;
    },
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "confirmed", err: null }] }),
  } as any;
  const w = mkWriter(conn, logs, { live: true, feedProgram, now: () => nowMs, slotMs: 450 });
  await w.afterTick(tick({ slot: BigInt(slotNow) }));                 // seeds market + feed state, nothing to write
  assert.equal(sends, 0);
  const band = 400_000n;
  const g = await w.onPrice({ price: P + (P * 5n) / 10_000n, recvMs: nowMs, conf: band });
  assert.equal(g?.write, true);
  assert.equal(sends, 1);
  assert.equal(acct.readBigUInt64LE(16), band);                       // the guard is on chain with its band
  nowMs += 1_000; slotNow += 2;                                       // well inside GUARD_HOLD_MS
  const d = await w.afterTick(tick({ spot: P, slot: BigInt(slotNow) }));
  assert.equal(d?.write ?? false, false, "the slow path must not overwrite a fresh guard");
  assert.equal(sends, 1);
  assert.equal(acct.readBigUInt64LE(16), band, "the band is still on chain");
  // the same guard again 1 s later is throttled (GUARD_REFRESH_MS), because the write time survived the read-back
  nowMs += 1_000;
  const again = await w.onPrice({ price: P + (P * 5n) / 10_000n, recvMs: nowMs, conf: band });
  assert.equal(again?.write ?? false, false);
  assert.equal(sends, 1);
});
