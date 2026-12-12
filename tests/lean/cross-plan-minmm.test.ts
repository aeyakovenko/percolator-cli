// Issue #143: planCross must charge each non-flat leg max(linear IM, minMm), as the core and the matcher's
// entry cap do, so a recommended cross can actually be filled (no 609 on the second leg).
import { test } from "node:test";
import assert from "node:assert/strict";
import { planCross } from "../../src/lean/cross-plan.js";
import { ammEntryCapProblem, ammEntryFillIm } from "../../src/lean/liquidator.js";

const U = 1_000_000n, IM = 500n, MIN_MM = 1n * U;
const leg = (symbol: string, mark: bigint, takerIsLong: boolean) =>
  ({ symbol, takerIsLong, mark, maxInvQty: 1n << 60n, maxFillQty: 1n << 60n, lpInvSameSide: 0n, held: 0n, minMm: MIN_MM });

/** fill the plan's legs one after the other, as the matcher would see them; returns the first refusal */
function replay(plan: ReturnType<typeof planCross>, lpEquity: bigint, marks: bigint[]) {
  let lpTotalIm = 0n;
  for (const [k, l] of plan.legs.entries()) {
    if (l.toOpen === 0n) continue;
    const c = { lpEquity, lpTotalIm, imBps: IM, minMm: MIN_MM, refPrice: marks[k] };
    const bad = ammEntryCapProblem(c, l.toOpen);
    if (bad) return { leg: l.symbol, ...bad };
    lpTotalIm += ammEntryFillIm(c, l.toOpen);
  }
  return null;
}

test("#143: with a tight LP and a $1 minMm the plan never recommends a cross whose second leg fails 609", () => {
  const marks = [50_000n * U, 2_000n * U];
  const plan = planCross({ equity: 10n * U, leverageBps: 10_000n, imBps: IM, lp: { equity: 15n * U, maxUtilBps: 0n, allowedCount: 2n },
    legs: [leg("BTC", marks[0], true), leg("ETH", marks[1], false)] });
  assert.equal(replay(plan, 15n * U, marks), null, JSON.stringify(plan.legs.map((l) => [l.symbol, l.toOpen.toString()])));
  // $15 LP -> entry room $1.50: two legs at >= $1 each can't both open, so the plan opens nothing and says why
  assert.equal(plan.notional, 0n);
  assert.ok(plan.notes.some((n) => /entry cap/.test(n)));
});

test("#143: with room for both floors the plan still opens both legs and every fill passes", () => {
  const marks = [50_000n * U, 2_000n * U];
  const plan = planCross({ equity: 100n * U, leverageBps: 40_000n, imBps: IM, lp: { equity: 400n * U, maxUtilBps: 0n, allowedCount: 2n },
    legs: [leg("BTC", marks[0], true), leg("ETH", marks[1], false)] });
  assert.ok(plan.legs.every((l) => l.toOpen > 0n));
  assert.equal(replay(plan, 400n * U, marks), null);
});

test("#143: without minMm (old callers) the plan is unchanged", () => {
  const marks = [50_000n * U, 2_000n * U];
  const legs = [leg("BTC", marks[0], true), leg("ETH", marks[1], false)];
  const a = planCross({ equity: 100n * U, leverageBps: 40_000n, imBps: IM, lp: { equity: 400n * U, maxUtilBps: 0n, allowedCount: 2n }, legs: legs.map(({ minMm, ...l }) => l) });
  const b = planCross({ equity: 100n * U, leverageBps: 40_000n, imBps: IM, lp: { equity: 400n * U, maxUtilBps: 0n, allowedCount: 2n }, legs: legs.map((l) => ({ ...l, minMm: 0n })) });
  assert.deepEqual(a.legs.map((l) => l.qty), b.legs.map((l) => l.qty));
});
