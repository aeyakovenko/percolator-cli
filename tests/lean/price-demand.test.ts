/** Offline tests of push-on-demand (src/lean/price-demand.ts and the keeper's `demand` hook). */
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { ADL_ONE, K_ZERO, SIDE, STATUS, MAGIC, MARKET_SIZE, MktOff } from "../../src/lean/constants.js";
import { marginWithAdlFloor } from "../../src/lean/core-math.js";
import { evaluatePortfolio, type MktState, type PflState, type LegState } from "../../src/lean/liquidator.js";
import { priceDemand, marketAtPrice, writePrice, readPrice, writeDemand, readDemand } from "../../src/lean/price-demand.js";
import { adapterCrankStep } from "../../src/lean/pyth.js";
import { QuoteKeeper } from "../../src/lean/quote-keeper.js";

const E6 = 1_000_000n, SLOT = 1_000_000n, key = () => Keypair.generate().publicKey.toBase58();
const QTY = 10n * E6;   // 10 units at $100 = $1000
function mkt(o: Partial<MktState> = {}): MktState {
  return { key: key(), marketId: 1n, status: STATUS.ACTIVE, markPrice: 100n * E6, lastOracleSlot: SLOT - 10n, maxStaleness: 9000n,
    imBps: 500n, mmBps: 250n, liqFeeBps: 50n, maxMoveBps: 5n, minMm: 0n, maxFrontBps: 5000n, realizedPool: 0n, insurance: 500n * E6, insFronted: 0n, totalPosPnl: 0n,
    oiLong: QTY, oiShort: QTY, rawBasisLong: QTY, rawBasisShort: QTY, adlLong: ADL_ONE, adlShort: ADL_ONE, kLong: K_ZERO, kShort: K_ZERO,
    activeLegs: 2n, buffer: 0n, cumFronted: 0n, cumRepaid: 0n, cumBadDebtPaid: 0n, ...o };
}
function pfl(deposit: bigint, ls: [MktState, number][]): PflState {
  const legs = ls.map(([m, side], index): LegState => {
    const mm = marginWithAdlFloor(QTY, 1n, 1n, m.markPrice, m.mmBps, 0n), im = marginWithAdlFloor(QTY, 1n, 1n, m.markPrice, m.imBps, 0n);
    return { index, side, market: m.key, marketId: m.marketId, rawBasis: QTY, entryK: side === SIDE.LONG ? m.kLong : m.kShort, posPnl: 0n, cachedMm: mm, cachedIm: im, lastRefreshSlot: SLOT - 100n, lockedMm: mm, bankruptMark: 0 };
  });
  const sum = (f: (l: LegState) => bigint) => legs.reduce((a, l) => a + f(l), 0n);
  return { key: key(), owner: key(), dex: "dex", capital: deposit - sum((l) => l.lockedMm), totalLockedMm: sum((l) => l.lockedMm), totalMm: sum((l) => l.cachedMm), totalIm: sum((l) => l.cachedIm), legs };
}
const mapOf = (...ms: MktState[]) => new Map(ms.map((m) => [m.key, m]));
const at = (...x: [MktState, number][]) => new Map(x.map(([m, usd]) => [m.key, BigInt(Math.round(usd * 1e6))]));

test("priceDemand: a $100 deposit on $1000 long needs the price only when the REAL price brings it near its margin", () => {
  const m = mkt(), p = pfl(100n * E6, [[m, SIDE.LONG]]);   // mm $25: liquidatable at about $92.3
  const need = (usd: number) => priceDemand([p], mapOf(m), at([m, usd]), SLOT).get(m.key)?.why ?? null;
  for (const usd of [100, 99, 97, 110, 130]) assert.equal(need(usd), null, `${usd}`);
  assert.match(need(93)!, /near its margin/);
  assert.match(need(91)!, /under its margin/);
  assert.match(need(50)!, /under its margin/);
  // at the unmoved mark nothing is wrong, which is why the liquidator alone would not see it
  assert.equal(evaluatePortfolio(p, mapOf(m), SLOT)[0].liq.liquidatable, false);
});

test("priceDemand never misses a liquidation: whatever is liquidatable at the real price is asked for", () => {
  let hits = 0;
  for (const side of [SIDE.LONG, SIDE.SHORT]) for (let usd = 80; usd <= 120; usd += 0.5) {
    const m = mkt(), p = pfl(60n * E6, [[m, side]]), pr = at([m, usd]);
    const liq = evaluatePortfolio(p, mapOf(marketAtPrice(m, pr.get(m.key)!, SLOT)), SLOT)[0].liq.liquidatable;
    if (liq) { hits++; assert.ok(priceDemand([p], mapOf(m), pr, SLOT).has(m.key), `side ${side} $${usd}`); }
  }
  assert.ok(hits > 20, `${hits}`);
});

test("priceDemand: a cross portfolio needs BOTH its markets; liquidatable at a wrong mark needs the price too", () => {
  const a = mkt(), b = mkt({ marketId: 2n }), p = pfl(150n * E6, [[a, SIDE.LONG], [b, SIDE.SHORT]]);
  assert.equal(priceDemand([p], mapOf(a, b), at([a, 100], [b, 100]), SLOT).size, 0);
  assert.deepEqual([...priceDemand([p], mapOf(a, b), at([a, 80], [b, 100]), SLOT).keys()].sort(), [a.key, b.key].sort());
  const q = pfl(100n * E6, [[a, SIDE.LONG]]), low = marketAtPrice(a, 85n * E6, SLOT);   // the mark says $85, the real price is $100
  assert.match(priceDemand([q], mapOf(low), at([low, 100]), SLOT).get(a.key)!.why, /at the current mark/);
});

test("priceDemand: our market without a price is pushed; a foreign market cannot make us push; closed and empty ones are quiet", () => {
  const a = mkt(), x = mkt({ marketId: 9n }), t = { targets: new Set([a.key]) };
  const p = pfl(100n * E6, [[a, SIDE.LONG]]), foreign = pfl(30n * E6, [[x, SIDE.LONG]]);
  assert.match(priceDemand([p], mapOf(a), new Map(), SLOT, t).get(a.key)!.why, /no price/);
  assert.equal(priceDemand([foreign], mapOf(a, x), at([a, 100]), SLOT, t).size, 0);
  assert.equal(priceDemand([p], mapOf({ ...a, status: STATUS.WINDDOWN }), new Map(), SLOT, t).size, 0);
  assert.equal(priceDemand([pfl(100n * E6, [])], mapOf(a), new Map(), SLOT, t).size, 0);
  // a position we took over and still hold needs the price until it is unloaded
  assert.match(priceDemand([], mapOf(a), at([a, 100]), SLOT, t, [p]).get(a.key)!.why, /taken-over/);
});

test("the files: a missing, old, broken or future one means push / no price", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "demand-")), m = "M", t = 1_800_000_000_000;
  assert.equal(readDemand(dir, m, t).want, true); assert.equal(readPrice(dir, m, t), null);
  writeDemand(dir, m, { want: false, why: "", urgent: false }, t); writePrice(dir, m, 123n, t);
  assert.equal(readDemand(dir, m, t + 60_000).want, false); assert.equal(readPrice(dir, m, t + 30_000), 123n);
  assert.equal(readDemand(dir, m, t + 60_001).want, true); assert.equal(readPrice(dir, m, t + 30_001), null);
  assert.equal(readDemand(dir, m, t - 6_000).want, true); assert.equal(readPrice(dir, m, t - 6_000), null);
  for (const f of fs.readdirSync(dir)) fs.writeFileSync(path.join(dir, f), "{");
  assert.equal(readDemand(dir, m, t).want, true); assert.equal(readPrice(dir, m, t), null);
});

test("keeper with a demand hook: two liveness pushes per window when idle, unbraked pushing on demand, a broken hook pushes", async () => {
  const w = { slot: 10_000, now: 1_800_000_000_000, mark: 60_000_000_000n, last: 10_000n, px: 60_000 };
  let need: () => { want: boolean; why: string; urgent?: boolean } = () => ({ want: false, why: "" });
  const seen: bigint[] = [], lines: string[] = [];
  const conn = { getAccountInfoAndContext: async () => {
    const b = Buffer.alloc(MARKET_SIZE);
    b.writeUInt32LE(MAGIC.MARKET, 0); PublicKey.default.toBuffer().copy(b, MktOff.oracleAuth);
    b.writeBigUInt64LE(w.mark, MktOff.markPrice); b.writeBigUInt64LE(w.last, MktOff.lastOracleSlot);
    b.writeBigUInt64LE(9_000n, MktOff.maxStaleness); b.writeBigUInt64LE(5n, MktOff.maxMoveBps);
    return { context: { slot: w.slot }, value: { data: b } };
  } } as unknown as Connection;
  const src = { name: "pyth", read: async (now: number) => ({ price: w.px, tsMs: now, fetchedMs: now }) };
  const k = new QuoteKeeper({ conn, programId: PublicKey.default, market: PublicKey.default, oracle: null, funder: null, sources: [src], now: () => w.now, log: (l) => lines.push(l),
    demand: () => need(), onSpot: (p) => { seen.push(p); },
    config: { live: false, minIntervalMs: 0, maxPushesPerHour: 3, heartbeatFraction: 0.5, guard: { singleSourceMaxGapBps: 1_000_000, maxMarkGapBps: 1_000_000 } as any } });
  const step = async (slots: number) => {
    w.slot += slots; w.now += slots * 400;
    const r = await k.tick();
    if (r.kind === "push") { w.mark = r.event!.price; w.last = BigInt(w.slot); }
    return r;
  };
  w.px = 60_600;                                                     // +1 %: 20 capped pushes away
  let n = 0;
  for (let i = 0; i < 180; i++) if ((await step(100)).kind === "push") n++;   // two windows of 9000 slots
  assert.ok(n >= 3 && n <= 4, `${n} pushes in two windows`);
  assert.deepEqual(Object.keys(k.stats.byReason).filter((r) => !r.startsWith("liveness")), []);
  assert.equal(seen.length, 180); assert.equal(seen[0], 60_600_000_000n);
  need = () => ({ want: true, why: "test", urgent: true });
  const m0 = w.mark;
  for (let i = 0; i < 10; i++) assert.equal((await step(5)).kind, "push", "not held by the brake of 3 per hour");
  assert.ok(w.mark > m0);
  assert.ok(lines.some((l) => /price pushes ON: test/.test(l)) && !lines.some((l) => /ALARM BRAKE/.test(l)));
  need = () => ({ want: false, why: "" });
  assert.equal((await step(5)).kind, "skip"); assert.equal((await step(5)).kind, "skip");
  need = () => { throw new Error("x"); };                           // fail-safe: pushes as without the mode, brake included
  assert.equal((await step(5)).reason, "brake");
  w.slot += 9_000; w.now += 3_600_000; w.last = BigInt(w.slot);
  assert.equal((await step(5)).kind, "push");
  // 40 % away from the mark: the market must still be kept open
  need = () => ({ want: false, why: "" }); w.px = 84_000;
  await step(1);                                                     // a jump is believed from the second reading on
  const r = await step(4_600);
  assert.deepEqual([r.kind, r.reason], ["push", "liveness"]);
});

test("a liquidation 3 % away is reached with a push on every tick under the production settings (10 s interval, brake 120)", async () => {
  const pda = Keypair.generate().publicKey, w = { slot: 10_000, now: 1_800_000_000_000, mark: 60_000_000_000n, last: 9_990n };
  const conn = { getAccountInfoAndContext: async () => {
    const b = Buffer.alloc(MARKET_SIZE);
    b.writeUInt32LE(MAGIC.MARKET, 0); pda.toBuffer().copy(b, MktOff.oracleAuth);
    b.writeBigUInt64LE(w.mark, MktOff.markPrice); b.writeBigUInt64LE(BigInt(w.last), MktOff.lastOracleSlot);
    b.writeBigUInt64LE(9_000n, MktOff.maxStaleness); b.writeBigUInt64LE(5n, MktOff.maxMoveBps);
    return { context: { slot: w.slot }, value: { data: b } };
  } } as unknown as Connection;
  const spot = 58_200_000_000n;
  const k = new QuoteKeeper({ conn, programId: PublicKey.default, market: PublicKey.default, oracle: null, funder: null, now: () => w.now, log: () => undefined,
    sources: [{ name: "pyth", read: async (now: number) => ({ price: 58_200, tsMs: now, fetchedMs: now }) }],
    demand: () => ({ want: true, why: "test", urgent: true }),
    adapter: { authority: pda, push: async (a) => {
      const s = adapterCrankStep({ mark: a.m.markPrice, feedPrice: spot, maxMoveBps: a.m.maxMoveBps, landingSlot: a.slot, lastOracleSlot: a.m.lastOracleSlot, isEmpty: false });
      return { sig: null, slot: null, price: s.price, capped: s.price !== spot, posted: false, txs: 1 };
    } },
    config: { live: false, heartbeatFraction: 0.5, guard: { singleSourceMaxGapBps: 1_000_000, maxMarkGapBps: 1_000_000 } as any } });
  let ticks = 0, pushes = 0;
  while (w.mark - spot > 60_000_000n && ticks < 200) {   // to within 10 bps
    w.slot += 5; w.now += 2_000; ticks++;
    const r = await k.tick();
    if (r.kind === "push") { pushes++; w.mark = r.event!.price; w.last = w.slot; }
  }
  assert.equal(pushes, ticks); assert.ok(pushes >= 55 && pushes <= 65, `${pushes}`);
});

test("keeper on demand with a gap limit: quiet below 200 bps, catches up from 200 to 100, then quiet again; a liquidation still rules", async () => {
  const w = { slot: 10_000, now: 1_800_000_000_000, mark: 60_000_000_000n, last: 10_000n, px: 61_140 };   // 190 bps
  let need = { want: false, why: "", urgent: false };
  const lines: string[] = [];
  const conn = { getAccountInfoAndContext: async () => {
    const b = Buffer.alloc(MARKET_SIZE);
    b.writeUInt32LE(MAGIC.MARKET, 0); PublicKey.default.toBuffer().copy(b, MktOff.oracleAuth);
    b.writeBigUInt64LE(w.mark, MktOff.markPrice); b.writeBigUInt64LE(w.last, MktOff.lastOracleSlot);
    b.writeBigUInt64LE(9_000n, MktOff.maxStaleness); b.writeBigUInt64LE(5n, MktOff.maxMoveBps);
    return { context: { slot: w.slot }, value: { data: b } };
  } } as unknown as Connection;
  const k = new QuoteKeeper({ conn, programId: PublicKey.default, market: PublicKey.default, oracle: null, funder: null, now: () => w.now, log: (l) => lines.push(l),
    sources: [{ name: "pyth", read: async (now: number) => ({ price: w.px, tsMs: now, fetchedMs: now }) }],
    demand: () => need, demandMaxGapBps: 200,
    config: { live: false, minIntervalMs: 0, heartbeatFraction: 0.5, guard: { singleSourceMaxGapBps: 1_000_000, maxMarkGapBps: 1_000_000 } as any } });
  const run = async (ticks: number) => {
    let n = 0;
    for (let i = 0; i < ticks; i++) {
      w.slot += 5; w.now += 2_000;
      const r = await k.tick();
      if (r.kind === "push") { n++; w.mark = r.event!.price; w.last = BigInt(w.slot); }
    }
    return n;
  };
  const gap = () => Math.abs(w.px * 1e6 - Number(w.mark)) / Number(w.mark) * 1e4;
  assert.equal(await run(30), 0, "190 bps: nothing");
  w.px = 61_260;                                                     // 210 bps
  const n = await run(100);
  assert.ok(n >= 40 && n <= 48, `${n} pushes`);   // the operator path moves 2.5 bps per push (the adapter: 5)
  assert.ok(gap() <= 100 && gap() > 90, `${gap()} bps left`);
  assert.ok(lines.some((l) => /price pushes ON: the mark is 210 bps/.test(l)) && /price pushes OFF/.test(lines.at(-1)!));
  w.px = Number(w.mark) / 1e6 * 0.979;                               // the other direction
  assert.ok(await run(100) >= 20); assert.ok(gap() <= 100);
  need = { want: true, why: "test", urgent: true };                  // a liquidation: all the way, whatever the limit
  await run(100); assert.ok(gap() <= 10, `${gap()}`);
});
