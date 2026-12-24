import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { PublicKey } from "@solana/web3.js";
import * as core from "../../src/next/core.js";
import * as rec from "../../src/next/records.js";

const key = (n: number) => new PublicKey(Buffer.alloc(32, n));
const d: core.DexKeys = { program: key(1), dex: key(2), mint: key(3), vault: key(4) };
const [m1, m2, m3] = [1, 2, 3].map((n) => ({ market: key(100 - n), marketId: BigInt(n) }));

function portfolio(owner: number, places: Record<number, core.MarketRef>): rec.Portfolio {
  const data = Buffer.alloc(rec.PORTFOLIO_SIZE);
  data.write("PFLO", 0, "latin1");
  key(owner).toBuffer().copy(data, rec.PORTFOLIO.owner[1]);
  key(50).toBuffer().copy(data, rec.PORTFOLIO.matcherCtx[1]);
  for (const [place, m] of Object.entries(places)) {
    const at = rec.sizeOf(rec.PORTFOLIO) + Number(place) * rec.LEG_SIZE;
    data.writeUInt8(1, at);
    data.writeBigUInt64LE(m.marketId, at + rec.LEG.marketId[1]);
    m.market.toBuffer().copy(data, at + rec.LEG.market[1]);
  }
  return rec.readPortfolio(data);
}
const passed = (ix: { keys: { pubkey: PublicKey }[] }, fixed: number) =>
  ix.keys.slice(fixed).map((k) => k.pubkey.toBase58());
const names = (...ms: core.MarketRef[]) => ms.map((m) => m.market.toBase58());

test("a portfolio is read with the places of its positions", () => {
  const p = portfolio(9, { 0: m3, 5: m1 });
  assert.deepEqual(p.legs.map((l) => [l.place, l.marketId]), [[0, 3n], [5, 1n]]);
  assert.ok(p.owner.equals(key(9)));
  assert.throws(() => rec.readMarket(Buffer.alloc(rec.MARKET_SIZE)));
  assert.throws(() => rec.readPortfolio(Buffer.alloc(rec.PORTFOLIO_SIZE + 1)));
});

test("a refresh passes all markets in ascending number, not in the order of the places", () => {
  assert.deepEqual(passed(core.refresh(d, key(8), portfolio(9, { 0: m3, 1: m1, 2: m2 })), 2), names(m1, m2, m3));
});

test("a takeover asks in one market and passes the markets of both, each once", () => {
  const ix = core.takeover(d, {
    market: m2.market, loserKey: key(8), loser: portfolio(9, { 0: m2, 1: m1 }),
    takerKey: key(7), taker: portfolio(6, { 0: m3, 1: m1 }),
  });
  assert.deepEqual(passed(ix, 4), names(m1, m2, m3));
  assert.equal(ix.data.length, 25);
  assert.deepEqual([1, 9, 17].map((at) => ix.data.readBigUInt64LE(at)), [0n, core.U64_MAX, 0n]);
  assert.ok(ix.keys[3].pubkey.equals(key(6)) && ix.keys[3].isSigner);
  assert.throws(() => core.takeover(d, {
    market: m3.market, loserKey: key(8), loser: portfolio(9, { 0: m2 }), takerKey: key(7), taker: portfolio(6, {}),
  }));
});

test("a trade has one line for each passed market, and an empty one where nothing is traded", () => {
  const ix = core.trade(d, {
    buyerKey: key(8), buyer: portfolio(9, { 0: m3 }), sellerKey: key(7), seller: portfolio(6, {}),
    orders: [{ ...m1, qty: 5n, price: 7n, sellerOnlyReduces: true }],
  });
  assert.deepEqual(passed(ix, 5), names(m1, m3));
  assert.equal(ix.data.length, 37);
  assert.deepEqual([...ix.data.subarray(0, 3)], [11, 0, 1]);
  assert.deepEqual([ix.data.readBigUInt64LE(3), ix.data.readBigUInt64LE(11)], [5n, 7n]);
  assert.ok(ix.data.subarray(19).every((b) => b === 0));
});

test("a trade with a matcher uses the maker's own matcher and needs a limit", () => {
  const order = { ...m1, takerBuys: true, maxQty: 5n, limit: 7n };
  const a = { takerKey: key(8), taker: portfolio(9, {}), makerKey: key(7), maker: portfolio(6, {}), matcherProgram: key(5) };
  const ix = core.tradeWithMatcher(d, { ...a, orders: [order] });
  assert.ok(ix.keys[5].pubkey.equals(key(50)) && ix.keys[5].isWritable);
  assert.deepEqual([...ix.data.subarray(0, 3)], [23, 0, 1]);
  assert.throws(() => core.tradeWithMatcher(d, { ...a, orders: [{ ...order, limit: 0n }] }));
  assert.throws(() => core.tradeWithMatcher(d, { ...a, orders: [order, order] }));
});

test("the terms of a market have 209 bytes, the keys last", () => {
  const ix = core.createMarket(d, key(8), key(9), {
    imBps: 1n, mmBps: 2n, liqFeeBps: 3n, tradeFeeBps: 4n, maxMoveBps: 5n, maxOi: 6n, maxStaleness: 7n, minMm: 8n,
    fundingCfg: 9n, maxFrontBps: 10n, rewardRecipient: key(11), insuranceAuth: key(12), bufferAuth: key(13), rentTo: key(14),
  });
  assert.equal(ix.data.length, 209);
  for (let i = 0; i < 10; i++) assert.equal(ix.data.readBigUInt64LE(1 + 8 * i), BigInt(i + 1));
  assert.ok(ix.data.subarray(177).equals(key(14).toBuffer()));
});

// LEAN_REPO=<clone> LEAN_REV=<commit>: the tables are the ones of the programs.
const { LEAN_REPO, LEAN_REV } = process.env;
test("the records are the ones in Records.lean", { skip: !LEAN_REPO || !LEAN_REV }, () => {
  const text = execFileSync("git", ["-C", LEAN_REPO!, "show", `${LEAN_REV}:Percolator/Records.lean`], { encoding: "utf8" });
  const tables = { Dex: rec.DEX, Market: rec.MARKET, Portfolio: rec.PORTFOLIO, Leg: rec.LEG };
  for (const [name, table] of Object.entries(tables)) {
    const body = text.split(`svm_struct ${name} `)[1].split("\n\n")[0];
    const fields = [...body.matchAll(/\| (\w+)\s*: (\w+)\s*@ (\d+)/g)].map((f) => [f[1], [f[2], Number(f[3])]]);
    assert.deepEqual(Object.entries(table), fields, name);
  }
});
