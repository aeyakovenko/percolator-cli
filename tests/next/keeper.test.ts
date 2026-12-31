import { test } from "node:test";
import assert from "node:assert/strict";
import * as keeper from "../../src/next/keeper.js";
import * as rec from "../../src/next/records.js";
import type { Seen } from "../../src/next/chain.js";
import { tending } from "../../src/next/tend.js";
import { COIN, K0, LONG, SHORT, USD, key, known, leg, market, portfolio } from "./world.js";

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

test("a takeover asks for all, then for what the money carries, then for less that leaves enough (#167)", () => {
  const all = (1n << 64n) - 1n;
  // margins 10% and 5%, fee 1%, minimum $1: a piece is worth $20 at least, which is 0.2 coins at $100
  const m = market({ imBps: 1000n, mmBps: 500n, liqFeeBps: 100n });
  const x = leg(m, LONG, 10n);
  assert.deepEqual(keeper.portions(9_800_000n, x, m), [all, 9_800_000n, 9_600_000n]);
  assert.deepEqual(keeper.portions(5_000_000n, x, m), [all, 5_000_000n, 4_999_999n]);
  // money for more than there is: the second amount would be the first again
  assert.deepEqual(keeper.portions(20_000_000n, x, m), [all, 9_600_000n]);
  // too small to be split
  assert.deepEqual(keeper.portions(100_000n, { ...x, rawBasis: 500_000n }, m), [all, 100_000n]);
  // a cut side: the money has to pay for the cushion too
  const cut = market({ imBps: 1000n, mmBps: 500n, liqFeeBps: 100n, oiLong: 5n * COIN, rawBasisLong: 10n * COIN });
  assert.deepEqual(keeper.portions(4_000_000n, leg(cut, LONG, 10n), cut), [all, 4_000_000n, 3_999_998n]);
  // the money carries a little less than the smallest piece, and with the fee it can carry that (#168)
  assert.deepEqual(keeper.portions(199_000n, x, m), [all, 199_000n, 200_000n]);
  assert.deepEqual(keeper.portions(50_000n, { ...x, rawBasis: 600_000n }, m).at(-1), 200_000n);
  // where the fee eats the margin nothing is handed over in part
  assert.deepEqual(keeper.portions(5_000_000n, x, market({ mmBps: 50n })), [all]);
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

test("what was taken over is sold: longs under the mark, shorts over it, a cut side by its contracts", () => {
  const a = market(), b = market({ marketId: 2n, oiShort: 50n * COIN }), flat = market({ marketId: 3n });
  const p = portfolio(20, 0n, [leg(a, LONG, 10n), leg(b, SHORT, 10n), leg(flat, 0, 0n, { posPnl: USD })]).value;
  const got = (slot: bigint, ...ms: rec.Market[]) => keeper.sales(p, known(...ms), slot, 100n)
    .map((x) => [x.marketId, x.takerBuys, x.maxQty, x.limit]);
  assert.deepEqual(got(0n, a, b, flat), [[1n, false, 10n * COIN, 99n * USD], [2n, true, 5n * COIN, 101n * USD]]);
  assert.deepEqual(got(101n, a, b, flat), []); // the price is old
  assert.deepEqual(got(0n, { ...a, status: 1 }, b, flat).map((x) => x[0]), [2n]);
});

test("a sale refreshes both, only reduces, and gets smaller down to one unit", () => {
  const m = market(), d = { program: key(80), dex: key(90), mint: key(81), vault: key(82) };
  const seller = portfolio(20, 0n, [leg(m, LONG, 10n)]), maker = portfolio(30, USD, []);
  const [sale] = keeper.sales(seller.value, known(m), 0n, 100n);
  const steps = keeper.saleSteps(d, { seller, maker, matcherProgram: key(70), sale, qty: 7n });
  assert.deepEqual(steps.map((s) => s.data[0]), [10, 10, 23]);
  assert.deepEqual([...steps[2].data.subarray(1, 3)], [1, 0]); // only reduce, the taker sells
  assert.equal(steps[2].data.readBigUInt64LE(3), 7n);
  assert.ok(steps[2].keys[1].pubkey.equals(seller.key) && steps[2].keys[3].pubkey.equals(maker.key));
  assert.deepEqual([keeper.smaller(100n), keeper.smaller(3n)], [[100n, 25n, 6n], [3n]]);
});

test("a position worth no contract is cleared after a refresh, and nobody is asked to take it over", () => {
  const dead = market({ oiLong: 0n }), alive = market({ marketId: 2n });
  const p = portfolio(10, 0n, [leg(dead, LONG, 10n, { cachedMm: USD }), leg(alive, LONG, 10n, { lockedMm: 20n * USD })]);
  assert.deepEqual(keeper.deadLegs(p.value, known(dead, alive)).map((l) => l.marketId), [1n]);
  assert.deepEqual(keeper.takeable(p.value, known(dead, alive), 0n).map((l) => l.marketId), [2n]);
  // in a market that winds down it is not the keeper's to close
  assert.deepEqual(keeper.deadLegs(p.value, known({ ...dead, status: 1 }, alive)), []);
  const d = { program: key(80), dex: key(90), mint: key(81), vault: key(82) };
  const steps = keeper.clearSteps(d, p, key(1));
  assert.deepEqual(steps.map((s) => s.data[0]), [10, 13]);
  assert.deepEqual(steps[1].keys.map((k) => [k.pubkey.toBase58(), k.isWritable, k.isSigner]),
    [[key(1).toBase58(), true, false], [p.key.toBase58(), true, false]]);
});

test("with our markets named, a price in another one refreshes nobody, and one in ours still does", () => {
  const [a, b] = [market(), market({ marketId: 2n })], moved = { kLong: K0 + 1n };
  const both = [portfolio(10, 0n, [leg(a, LONG, 10n), leg(b, LONG, 10n)])], ours = new Set([key(1).toBase58()]);
  const theirsMoved = known(a, market({ marketId: 2n, ...moved }));
  assert.deepEqual([keeper.toRefresh(both, theirsMoved).length, keeper.toRefresh(both, theirsMoved, ours).length], [1, 0]);
  assert.equal(keeper.toRefresh(both, known(market(moved), b), ours).length, 1);
});

test("a refused takeover is asked again for another amount, and one that is sent is not (#167)", async () => {
  const m = market({ imBps: 1000n, mmBps: 500n, liqFeeBps: 100n });
  const loser = portfolio(10, 0n, [leg(m, LONG, 10n, { lockedMm: 10n * USD })]), taker = portfolio(20, 98n * USD, []);
  const seen = { portfolios: [loser, taker], markets: known(m), slot: 0n } as unknown as Seen;
  const run = async (works: (asked: bigint) => boolean) => {
    const asked: bigint[] = [];
    const { takeOver } = tending({ conn: null as never, d: { program: key(80), dex: key(90), mint: key(81), vault: key(82) },
      live: true, self: key(21), ours: new Set([key(1).toBase58()]), takers: new Set([taker.key.toBase58()]), maker: key(70),
      show: async () => null, log: () => {},
      send: async (_what, steps) => {
        asked.push(steps[2].data.readBigUInt64LE(1));
        return works(asked.at(-1)!) ? { kind: "sent", signature: "", slot: 1 } : { kind: "refused", refused: 103, text: "" };
      } });
    return { sent: await takeOver(seen), asked };
  };
  const all = (1n << 64n) - 1n;
  assert.deepEqual(await run((q) => q <= 9_600_000n), { sent: true, asked: [all, 9_800_000n, 9_600_000n] });
  assert.deepEqual(await run(() => true), { sent: true, asked: [all] });
  assert.deepEqual(await run(() => false), { sent: false, asked: [all, 9_800_000n, 9_600_000n] });
});
