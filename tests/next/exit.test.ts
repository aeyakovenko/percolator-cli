import { test } from "node:test";
import assert from "node:assert/strict";
import { isFlat, receiptStep } from "../../src/next/exit.js";
import * as rec from "../../src/next/records.js";
import { LONG, key, leg, market, portfolio } from "./world.js";

const blank = (magic: string, size: number) => Buffer.concat([Buffer.from(magic), Buffer.alloc(size - 4)]);
const receipt = (over: Partial<rec.Receipt>): rec.Receipt => ({ ...rec.readReceipt(blank("INSR", rec.RECEIPT_SIZE)), owner: key(9), ...over });
const pool = (poolKind: number): rec.Pool => ({ ...rec.readPool(blank("INSP", rec.sizeOf(rec.POOL))), poolKind, totalShares: 1_000n });
const waiting = { shares: 500n, pendingWithdrawShares: 500n, withdrawUnlockSlot: 10n };

test("shares are requested, waited for, withdrawn, and then the receipt is closed", () => {
  const m = market({ insurance: 4_000n, buffer: 2_000n });
  assert.deepEqual(receiptStep(receipt({ shares: 500n }), pool(0), m, 0n), { do: "request", shares: 500n });
  assert.equal(receiptStep(receipt(waiting), pool(0), m, 9n).do, "wait");
  assert.deepEqual(receiptStep(receipt(waiting), pool(0), m, 10n), { do: "withdraw", shares: 500n, leastPaid: 1_980n });
  assert.deepEqual(receiptStep(receipt(waiting), pool(1), m, 10n), { do: "withdraw", shares: 500n, leastPaid: 990n });
  assert.deepEqual(receiptStep(receipt({}), pool(0), m, 10n), { do: "close" });
});

test("nobody leaves a loan or worthless shares behind without a word", () => {
  const lent = market({ insurance: 4_000n, buffer: 2_000n, insFronted: 1n });
  assert.equal(receiptStep(receipt(waiting), pool(0), lent, 10n).do, "wait");
  assert.equal(receiptStep(receipt(waiting), pool(1), lent, 10n).do, "withdraw"); // a buffer lends nothing
  assert.equal(receiptStep(receipt(waiting), pool(1), market(), 10n).do, "wait");
});

test("a closed position with an unpaid gain still keeps a portfolio open", () => {
  assert.ok(isFlat(portfolio(1, 5n, []).value));
  assert.ok(!isFlat(portfolio(1, 5n, [leg(market(), LONG, 1n)]).value) && !isFlat(portfolio(1, 5n, [leg(market(), 0, 0n, { posPnl: 1n })]).value));
});

test("money that comes in after the request does not raise what is asked for, and one unit can be taken", () => {
  const slow = (over: Partial<rec.Pool> = {}): rec.Pool => ({ ...pool(1), withdrawDelaySlots: 5n, ...over });
  const step = (buffer: bigint, exitCapPayout: bigint, p = slow()) =>
    receiptStep(receipt({ ...waiting, exitCapPayout }), p, market({ buffer }), 10n);
  assert.deepEqual(step(3_000n, 1_000n), { do: "withdraw", shares: 500n, leastPaid: 990n });
  assert.deepEqual(step(1_000n, 1_000n), { do: "withdraw", shares: 500n, leastPaid: 495n }); // a loss since then
  assert.deepEqual(step(2n, 1n), { do: "withdraw", shares: 500n, leastPaid: 1n });
  assert.equal(step(2_000n, 0n).do, "wait");
  // without a waiting time there was no request that could fix a limit
  assert.deepEqual(step(2_000n, 0n, slow({ withdrawDelaySlots: 0n })), { do: "withdraw", shares: 500n, leastPaid: 990n });
});
