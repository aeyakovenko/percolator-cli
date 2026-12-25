import { test } from "node:test";
import assert from "node:assert/strict";
import { held, towards } from "../../src/next/positions.js";
import { COIN, LONG, SHORT, USD, key, known, leg, market, portfolio } from "./world.js";

const a = market(), b = market({ marketId: 2n, oiShort: 50n * COIN });
const A = key(1).toBase58(), B = key(2).toBase58();
const p = portfolio(20, 0n, [leg(a, LONG, 10n), leg(b, SHORT, 10n)]).value;
const orders = (x: bigint, y: bigint, largest = 100n * COIN) => towards(p, known(a, b), new Map([[A, x], [B, y]]), largest, 100n)
  .map((o) => [o.marketId, o.takerBuys, o.maxQty, o.limit, o.onlyReduce]);

test("what is held is signed, and a cut side holds fewer contracts than units", () => {
  assert.deepEqual([held(p, known(a, b), A), held(p, known(a, b), B), held(p, known(a, b), key(3).toBase58())], [10n * COIN, -5n * COIN, 0n]);
});

test("orders go towards the target, in pieces, and only an order to zero is bound to reduce", () => {
  assert.deepEqual(orders(10n * COIN, -5n * COIN), []);
  assert.deepEqual(orders(12n * COIN, -9n * COIN),
    [[1n, true, 2n * COIN, 101n * USD, false], [2n, false, 4n * COIN, 99n * USD, false]]);
  assert.deepEqual(orders(0n, 0n, 3n * COIN), [[1n, false, 3n * COIN, 99n * USD, true], [2n, true, 3n * COIN, 101n * USD, true]]);
  assert.deepEqual(orders(-1n * COIN, -5n * COIN), [[1n, false, 11n * COIN, 99n * USD, false]]);
  assert.throws(() => towards(p, known(a, b), new Map([[key(3).toBase58(), 1n]]), 1n, 1n));
});
