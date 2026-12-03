// Proof (G6): a feed write that is due as a HEARTBEAT is refused while the budget governor is
// exhausted, because decideFeedWrite reports the single reason "move" whenever the price also
// moved (move is tested before heartbeat, src/lean/feed-keeper.ts:50-51) and FeedWriter.gate
// brakes "move" writes when the budget is exhausted (:207-211). The gate's own contract is that
// "heartbeats continue" and heartbeats are "what keeps the AMM open" (:30-32) — but an aged feed
// whose price moved is classified as a move, so the liveness write is refused with it and the
// feed can expire (AMM fails closed) until the budget refills.
//
//   marked (green while the flaw is open):
//     corepack pnpm exec tsx --test tests/security/feed-heartbeat-budget.security.test.ts
//   bare (fails on its assertion until the fix):
//     LYBER_RAW=1 corepack pnpm exec tsx --test tests/security/feed-heartbeat-budget.security.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { FeedWriter } from "../../src/lean/feed-keeper.js";
import { MAGIC } from "../../src/lean/constants.js";

const proof = (title: string, body: (t: any) => Promise<void> | void) =>
  test(title, async (t) => {
    const outcome = await Promise.resolve().then(() => body(t)).then(() => "passed", (error: unknown) => error);
    if (outcome !== "passed" && (process.env.LYBER_RAW || !(outcome instanceof assert.AssertionError))) throw outcome;
    if (process.env.LYBER_RAW) return;
    assert.notEqual(outcome, "passed", `${title}: the flaw is fixed. Replace proof( with test( and keep it.`);
  });

const E6 = 1_000_000n, P = 60_000n * E6;

/** A FEED account whose publish slot is 200 slots behind the read slot (maxFeedAge 150). */
function agedFeedConn() {
  const data = Buffer.alloc(64);
  data.writeUInt32LE(MAGIC.FEED, 0);
  data.writeBigUInt64LE(P, 8);          // feed price = mark
  data.writeBigUInt64LE(800n, 24);      // publishSlot
  return {
    getAccountInfoAndContext: async () => ({ context: { slot: 1_000 }, value: { data } }),
    sendRawTransaction: async () => "sig",
  } as any;
}
function writer(conn: any, exhausted: boolean) {
  const k = Keypair.generate();
  return new FeedWriter({
    conn, feedProgram: Keypair.generate().publicKey, feed: Keypair.generate().publicKey,
    authority: k, payer: k, maxFeedAge: 150n, floorBps: 20n, live: false,
    governor: () => ({ multiplier: 1, exhausted }), log: () => undefined,
  });
}
const tick = { mark: P, maxMoveBps: 100n, spot: P + (P * 5n) / 10_000n, hold: null, slot: 1_000n, pushed: false };

proof("security: a heartbeat-due feed write is not refused while the move budget is exhausted", async () => {
  const w = writer(agedFeedConn(), true);
  const d = await w.afterTick(tick);
  assert.ok(d !== null, "the tick must reach a feed decision");
  // the feed is 200 slots old: past heartbeatAtSlots (105) and past maxFeedAge (150) — a liveness write is due
  assert.equal(d.heartbeatAtSlots, 105n);
  assert.equal(d.gapBps, 5, "the price also moved 5 bps, so decideFeedWrite labels the write 'move'");
  // G6: liveness writes are never refused. Today the exhausted budget brakes this heartbeat-due write
  // because its single reason is "move".
  assert.equal(d.write, true, "a heartbeat-due feed write must not be refused by the move budget");
});

test("control: the same aged, moved feed writes when the budget is not exhausted", async () => {
  const w = writer(agedFeedConn(), false);
  const d = await w.afterTick(tick);
  assert.ok(d !== null);
  assert.equal(d.write, true);
});