import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import * as keeper from "../../src/next/keeper.js";
import * as rec from "../../src/next/records.js";

const key = (n: number) => new PublicKey(Buffer.alloc(32, n));
const USD = 1_000_000n, COIN = 1_000_000n, K0 = 1n << 62n;
const LONG = 1, SHORT = 2;

/** 5% and 2.5% margin at $100 a coin, 100 coins on each side, no cut. */
const market = (over: Partial<rec.Market> = {}): rec.Market => ({
  ...rec.readMarket(Buffer.concat([Buffer.from("MKTP"), Buffer.alloc(rec.MARKET_SIZE - 4)])),
  marketId: 1n, imBps: 500n, mmBps: 250n, liqFeeBps: 50n, minMm: USD, maxStaleness: 100n, markPrice: 100n * USD,
  kLong: K0, kShort: K0, oiLong: 100n * COIN, oiShort: 100n * COIN, rawBasisLong: 100n * COIN,
  rawBasisShort: 100n * COIN, ...over,
});
/** A settled position of `coins` at that price, with a full lock. */
function leg(m: rec.Market, side: number, coins: bigint, over: Partial<rec.Leg> = {}): rec.Leg {
  const l: rec.Leg = {
    place: 0, active: 1, side, reserved: 0, reserved2: 0, marketId: m.marketId, market: key(Number(m.marketId)),
    rawBasis: coins * COIN, entryK: side === LONG ? m.kLong : m.kShort, posPnl: 0n, cachedMm: 0n, cachedIm: 0n, lockedMm: 0n,
  };
  l.cachedMm = keeper.marginNeeded(l, m, m.mmBps);
  l.cachedIm = keeper.marginNeeded(l, m, m.imBps);
  return { ...l, lockedMm: l.cachedMm, ...over };
}
function portfolio(n: number, capital: bigint, legs: rec.Leg[]): keeper.At<rec.Portfolio> {
  const sum = (f: (l: rec.Leg) => bigint) => legs.reduce((s, l) => s + f(l), 0n);
  return { key: key(n), value: {
    reserved: 0, dex: key(90), owner: key(n + 1), matcherCtx: PublicKey.default, capital,
    totalLockedMm: sum((l) => l.lockedMm), totalMm: sum((l) => l.cachedMm), totalIm: sum((l) => l.cachedIm), legs,
  } };
}
const known = (...ms: rec.Market[]) => new Map(ms.map((m) => [key(Number(m.marketId)).toBase58(), m]));

test("margins: 2.5% of the value, the market's minimum, and a cushion on a side that was cut", () => {
  const m = market();
  assert.equal(leg(m, LONG, 10n).cachedMm, 25n * USD);
  assert.equal(keeper.marginNeeded({ ...leg(m, LONG, 1n), rawBasis: 10n }, m, m.mmBps), USD);
  const cut = market({ oiLong: 50n * COIN });
  assert.equal(leg(cut, LONG, 10n).cachedMm, 12_500_000n + 3n);
  assert.equal(leg(cut, SHORT, 10n).cachedMm, 25n * USD);
});

test("a portfolio is up to date until the price moves, money can fill a lock or a gain can be paid", () => {
  const m = market();
  const says = (p: keeper.At<rec.Portfolio>, now = m) => keeper.isUpToDate(p.value, known(now));
  assert.ok(says(portfolio(10, 0n, [leg(m, LONG, 10n)])));
  assert.ok(says(portfolio(10, 0n, [])));
  assert.ok(!says(portfolio(10, 0n, [leg(m, LONG, 10n)]), market({ kLong: K0 + 1n })));
  const short = leg(m, LONG, 10n, { lockedMm: USD });
  assert.ok(says(portfolio(10, 0n, [short])) && !says(portfolio(10, 1n, [short])));
  const owed = [leg(m, LONG, 10n, { posPnl: 5n * USD })];
  assert.ok(says(portfolio(10, 0n, owed), market({ totalPosPnl: 5n * USD })));
  assert.ok(!says(portfolio(10, 0n, owed), market({ totalPosPnl: 5n * USD, realizedPool: 1n })));
});

test("a gain is paid in full, in part, or not at all", () => {
  const owes = (over: Partial<rec.Market>) => keeper.payable(market({ totalPosPnl: 10n, ...over }), 6n);
  assert.equal(owes({ realizedPool: 10n }), 6n);
  assert.equal(owes({ realizedPool: 9n }), 5n);
  assert.equal(owes({ realizedPool: 4n }), 0n);
  // insurance fills the gap only up to the market's limit, and only to pay everything
  assert.equal(owes({ realizedPool: 9n, insurance: 2n, maxFrontBps: 5000 }), 6n);
  assert.equal(owes({ realizedPool: 9n, insurance: 1n, maxFrontBps: 5000 }), 5n);
  assert.equal(owes({ realizedPool: 9n, insurance: 2n, insFronted: 2n, maxFrontBps: 5000 }), 5n);
  assert.equal(owes({ realizedPool: 10n, status: 1 }), 0n);
});

test("everybody is refreshed, the largest loser first, and who is up to date is left out", () => {
  const m = market(), now = market({ kLong: K0 - 5n * 10_000n * USD, kShort: K0 + 5n * 10_000n * USD });
  const all = [portfolio(10, 0n, [leg(m, SHORT, 9n)]), portfolio(20, 0n, [leg(m, LONG, 1n)]),
    portfolio(30, 0n, [leg(now, LONG, 5n)]), portfolio(40, 0n, [leg(m, LONG, 8n)])];
  assert.deepEqual(keeper.toRefresh(all, known(now)).map((p) => p.key.toBase58()), [40, 20, 10].map((n) => key(n).toBase58()));
});

test("who can be taken over: short of all margins together, or under three fifths of this one", () => {
  const a = market(), b = market({ marketId: 2n });
  const taken = (capital: bigint, legs: rec.Leg[], slot = 0n, now = known(a, b)) =>
    keeper.takeable(portfolio(10, capital, legs).value, now, slot).map((l) => l.marketId);
  const lock = (n: bigint) => leg(a, LONG, 10n, { lockedMm: n * USD }); // needs $25
  assert.deepEqual(taken(0n, [lock(25n)]), []);
  assert.deepEqual(taken(0n, [lock(24n)]), [1n]);
  // a gain elsewhere counts in full, but not below three fifths
  const gain = leg(b, SHORT, 10n, { posPnl: 100n * USD });
  assert.deepEqual(taken(0n, [lock(15n), gain]), []);
  assert.deepEqual(taken(0n, [lock(14n), gain]), [1n]);
  // only while the market of that gain has a young price, and nobody is taken at an old price
  assert.deepEqual(taken(0n, [lock(24n), gain], 50n, known(a, market({ marketId: 2n, maxStaleness: 49n }))), [1n]);
  assert.deepEqual(taken(0n, [lock(24n)], 101n), []);
  // the one that lacks most of its margin comes first
  assert.deepEqual(taken(0n, [lock(20n), leg(b, LONG, 1n, { lockedMm: USD })]), [2n, 1n]);
});

test("the taker is on the same side or empty there, and has money for the initial margin", () => {
  const m = market(), x = leg(m, LONG, 10n);
  const rich = portfolio(20, 100n * USD, []), poor = portfolio(30, 50n * USD, []);
  const opposite = portfolio(40, 1000n * USD, [leg(m, SHORT, 1n)]);
  const found = keeper.takerFor([poor, opposite, rich], x, m);
  assert.ok(found!.taker.key.equals(key(20)));
  assert.equal(found!.contracts, 20n * COIN); // $100 at 5% is $2,000, which is 20 coins
  assert.equal(keeper.takerFor([opposite, portfolio(50, 0n, [])], x, m), null);
  // a flat place that still holds an unpaid gain is no obstacle
  const flat = portfolio(60, 100n * USD, [leg(m, 0, 0n, { posPnl: USD })]);
  assert.ok(keeper.takerFor([flat], x, m)!.taker.key.equals(key(60)));
});

test("a visit is a refresh, or the call that closes what is broke", () => {
  const d = { program: key(80), dex: key(90), mint: key(81), vault: key(82) };
  const { refresh, closeBroke } = keeper.visit(d, portfolio(10, 0n, [leg(market(), LONG, 10n)]));
  assert.deepEqual([...refresh.data, ...closeBroke.data], [10, 12]);
  assert.deepEqual(refresh.keys, closeBroke.keys);
});

test("a takeover refreshes both before", () => {
  const m = market();
  const steps = keeper.takeoverSteps({ program: key(80), dex: key(90), mint: key(81), vault: key(82) }, {
    market: key(1), loser: portfolio(10, 0n, [leg(m, LONG, 10n)]), taker: portfolio(20, USD, []), contracts: 7n });
  assert.deepEqual(steps.map((s) => s.data[0]), [10, 10, 15]);
  assert.equal(steps[2].data.readBigUInt64LE(1), 7n);
});
