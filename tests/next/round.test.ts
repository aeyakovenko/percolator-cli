import { test } from "node:test";
import assert from "node:assert/strict";
import { coversFiveMoves, faults, maxOiAt, type Settings } from "../../src/next/round.js";

const good = (): Settings => ({
  terms: { imBps: 500n, mmBps: 250n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 5n, maxStaleness: 9_000n,
    minMm: 1_000_000n, maxFrontBps: 5_000n, fundCapBps: 5, fundFadeSlots: 18_000 },
  pools: { insurance: { cooldown: 2_800n, delay: 2_800n }, buffer: { cooldown: 0n, delay: 2_800n } },
  feed: { maxFeedAge: 60n, maxConfBps: 100n },
  reward: { epochSlots: 54_000n, minBatch: 1n, rate: 100n, lowestRate: 1n },
  amm: { paused: false, halfSpreadBps: 4n, impactBps: 2n, maxFillQty: 10n ** 8n, maxAge: 15n, maxConfBps: 50n, staleCentiBps: 50n },
});
type Change = (s: Settings) => void;

test("five moves and the fee fit into the margin, to the last basis point", () => {
  // five moves of 100 are 500 + 12, and the fee of 50 on that is 3 more
  assert.ok(coversFiveMoves(100n, 50n, 565n) && !coversFiveMoves(100n, 50n, 564n));
});

test("sound settings have no fault, and each wrong one has its own", () => {
  assert.deepEqual(faults(good()), []);
  const wrong: [Change, RegExp][] = [
    [(s) => { s.terms.maxMoveBps = 40n; }, /five price moves/],
    [(s) => { s.terms.imBps = 254n; }, /one move more/],
    [(s) => { s.terms.fundCapBps = 0; }, /no funding/],
    [(s) => { s.terms.fundFadeSlots = 0; }, /never fades/],
    [(s) => { s.terms.fundFadeSlots = 57_600; }, /never fades/],
    [(s) => { s.amm.halfSpreadBps = 3n; }, /twice the trading fee/],
    [(s) => { s.amm.maxAge = 61n; }, /no real price, or an old one/],
    [(s) => { s.pools.buffer.delay = 0n; }, /buffer pool/],
    [(s) => { s.reward.lowestRate = 101n; }, /lowest rate/],
    [(s) => { s.reward.epochSlots = 31n; }, /epoch/],
  ];
  for (const [change, says] of wrong) {
    const s = good();
    change(s);
    assert.match(faults(s).join("\n"), says);
  }
});

test("at most 25,000 dollars may be open on each side", () => {
  assert.equal(maxOiAt(100_000n * 1_000_000n), 250_000n); // a quarter of a coin of 100,000 dollars
  assert.equal(maxOiAt(2_500n * 1_000_000n), 10_000_000n);
});
