/** Offline tests of the liquidator / refresher keeper's planning (src/lean/liquidator.ts) on hand-built states:
 *  takeover slices, the unload to the OracleAmm, the keeper's own capital, the own-winner refresh policy, the
 *  re-planning after a liquidation. The settlement / liquidation arithmetic itself is pinned on the live mainnet state
 *  by live-golden.test.ts. */
import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { ADL_ONE, K_ZERO, K_SCALE, SIDE, STATUS, MAGIC, PORTFOLIO_SIZE, PflOff, LegOff } from "../../src/lean/constants.js";
import { marginWithAdlFloor, deriveAdl } from "../../src/lean/core-math.js";
import {
  unsettledPnl, legNotional, simSettleLeg, simLiquidate, simLiquidationBundle,
  evaluateLeg, evaluatePortfolio, decideLiquidation, planTick, portfolioLegFilters, portfolioDexFilters,
  cloneMkt, clonePfl, DEFAULT_LIQUIDATOR_POLICY, simTakeoverCredit, planTakeoverSlice, planUnload, sliceReachBps,
  type MktState, type PflState, type LegState, type LiquidatorPolicy, type LegEval,
} from "../../src/lean/liquidator.js";

const E6 = 1_000_000n;
const $ = (n: number) => BigInt(Math.round(n * 1e6));
const key = () => Keypair.generate().publicKey.toBase58();
const SLOT = 1_000_000n;
const K5 = K_SCALE;
const R5_QTY = 13_884_000n;   // 13.884 units at $100 = $1,388.40 notional = 2 x $694.20

/** $100 market, im 10% / mm 6% / liqFee 0.5% / maxMove 1%, K at K_ZERO, 1.0 vs 1.0 open, insurance $50, no buffer. */
function mkt(o: Partial<MktState> = {}): MktState {
  return {
    key: key(), marketId: 1n, status: STATUS.ACTIVE, markPrice: 100n * E6, lastOracleSlot: SLOT - 10n, maxStaleness: 9000n,
    imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, maxMoveBps: 100n, minMm: 0n, maxFrontBps: 2500n,
    realizedPool: 0n, insurance: $(50), insFronted: 0n, totalPosPnl: 0n,
    oiLong: E6, oiShort: E6, rawBasisLong: E6, rawBasisShort: E6, adlLong: ADL_ONE, adlShort: ADL_ONE, kLong: K_ZERO, kShort: K_ZERO,
    activeLegs: 2n, buffer: 0n, cumFronted: 0n, cumRepaid: 0n, cumBadDebtPaid: 0n, ...o,
  };
}
/** Move the mark by `d` quote atoms per 1.0 (positive = up), like UpdateOracle on a market with adl = ONE. */
function move(m: MktState, d: bigint): MktState { m.markPrice += d; m.kLong += d * K5; m.kShort -= d * K5; return m; }
/** The live layout: IM 2000 / MM 1000 / liqFee 50 / maxMove 5, minMm $1, insurance and buffer $694.20; a 2x short of a
 *  $694.20 portfolio opened at $100. */
function r5mkt(o: Partial<MktState> = {}): MktState {
  return mkt({ imBps: 2000n, mmBps: 1000n, liqFeeBps: 50n, maxMoveBps: 5n, minMm: E6, maxFrontBps: 5000n, insurance: $(694.2), buffer: $(694.2),
    oiLong: R5_QTY, oiShort: R5_QTY, rawBasisLong: R5_QTY, rawBasisShort: R5_QTY, ...o });
}
const marginWithFloor = (eff: bigint, mark: bigint, bps: bigint, floor: bigint) => marginWithAdlFloor(eff, 1n, 1n, mark, bps, floor);   // an unreduced side
function leg(m: MktState, side: number, raw = E6, o: Partial<LegState> = {}): LegState {
  const mm = marginWithFloor(raw, m.markPrice, m.mmBps, m.minMm), im = marginWithFloor(raw, m.markPrice, m.imBps, m.minMm);
  return { index: 0, side, market: m.key, marketId: m.marketId, rawBasis: raw, entryK: side === SIDE.LONG ? m.kLong : m.kShort, posPnl: 0n, cachedMm: mm, cachedIm: im, lastRefreshSlot: SLOT - 100n, lockedMm: mm, bankruptMark: 0, ...o };
}
/** A portfolio that deposited `deposit`: the legs' lockedMm comes out of it, the rest is free capital. */
function pfl(deposit: bigint, legs: LegState[]): PflState {
  legs.forEach((l, i) => { l.index = i; });
  const locked = legs.reduce((a, l) => a + l.lockedMm, 0n);
  return { key: key(), owner: key(), dex: "dex", capital: deposit - locked, totalLockedMm: locked, totalMm: legs.reduce((a, l) => a + l.cachedMm, 0n), totalIm: legs.reduce((a, l) => a + l.cachedIm, 0n), legs };
}
const mapOf = (...ms: MktState[]) => new Map(ms.map((m) => [m.key, m]));
const POL: LiquidatorPolicy = { ...DEFAULT_LIQUIDATOR_POLICY, exclude: new Set() };
/** mark += bps of the CURRENT mark (K moves by the price delta x K_SCALE) */
function r5move(m: MktState, bps: number): MktState { const d = (m.markPrice * BigInt(Math.round(bps * 100))) / 1_000_000n; m.markPrice += d; m.kLong += d * K5; m.kShort -= d * K5; return m; }
const r5victim = (m: MktState) => pfl($(694.2), [leg(m, SIDE.SHORT, R5_QTY)]);
const liqPf = (usd: number) => pfl($(usd), []);
const SL = { slice: true, safetyBps: 100n };

test("discovery filters: portfolio magic + leg-slot market key at 144 + slot x 104 + 16; dex fallback at 24", () => {
  const market = Keypair.generate().publicKey, dex = Keypair.generate().publicKey;
  const f = portfolioLegFilters(market, 3);
  assert.deepEqual(f[0], { dataSize: PORTFOLIO_SIZE });
  assert.equal((f[2] as { memcmp: { offset: number; bytes: string } }).memcmp.offset, PflOff.headerSize + 3 * PflOff.legStride + LegOff.market);
  assert.equal((f[2] as { memcmp: { offset: number; bytes: string } }).memcmp.bytes, market.toBase58());
  assert.equal((f[1] as { memcmp: { offset: number } }).memcmp.offset, 0);
  assert.throws(() => portfolioLegFilters(market, 8), RangeError);
  assert.equal((portfolioDexFilters(dex)[2] as { memcmp: { offset: number } }).memcmp.offset, PflOff.dex);
  void MAGIC; void PublicKey;
});

test("slice sizing: $278 cannot take the 2x short whole ($379 IM at +36.5%) but takes the largest slice that fits; the victim is healthy afterwards", () => {
  const m = r5mkt(), v = r5victim(m);
  r5move(m, 3650);                                                            // liquidatable from +36.36%
  const e = evaluateLeg(v, 0, mapOf(m), SLOT);
  assert.equal(e.takeoverOnly, true); assert.equal(e.liq.ok, true); assert.equal(e.liq.settle.shortfall, 0n);
  const im = marginWithFloor(R5_QTY, m.markPrice, 2000n, E6);
  assert.ok(im > $(378) && im < $(380), `whole-leg IM ${im}`);
  const off = planTakeoverSlice(v, 0, mapOf(m), liqPf(278), SLOT, { slice: false, safetyBps: 100n });
  assert.deepEqual([off.feasible, off.reason], [false, "slices-off"]);
  const p = planTakeoverSlice(v, 0, mapOf(m), liqPf(278), SLOT, SL);
  assert.deepEqual([p.feasible, p.reason, p.full], [true, "slice", false]);
  assert.equal(p.reqQty, p.rawClose); assert.equal(p.qMax, p.rawClose);
  // the slice's IM is the most that fits 99% of $278, and a little more does not fit
  const imOf = (q: bigint) => marginWithFloor(q, m.markPrice, 2000n, E6);
  assert.ok(imOf(p.rawClose) <= ($(278) * 99n) / 100n && imOf(p.rawClose + 1_000n) > ($(278) * 99n) / 100n);
  assert.equal((p.rawClose * 100n) / R5_QTY, 72n, `slice ${p.rawClose} of ${R5_QTY}`);
  assert.ok(p.qMin < p.qMax && p.qMin > 0n);
  // both sides of the instruction
  assert.equal(p.sim.liq.ok, true); assert.equal(p.sim.liq.remRaw, R5_QTY - p.rawClose);
  assert.equal(p.credit.ok, true); assert.ok(p.credit.equity >= p.credit.totalIm);
  assert.equal(p.liqAfter.legs[0].side, SIDE.SHORT); assert.equal(p.liqAfter.legs[0].rawBasis, p.rawClose);
  assert.equal(p.liqAfter.capital + p.liqAfter.totalLockedMm, $(278));       // a takeover brings no equity: the fee goes to the token account
  // fee: on the CLOSED notional only. FLAT, the full liqFeeBps of it
  const maxFee = (p.sim.liq.notional * 50n) / 10_000n;
  assert.equal(p.sim.liq.liqFee, maxFee); assert.ok(maxFee > $(6.8) && maxFee < $(6.9));   // 72.7% of a $1,893 notional: $6.88
  // #107: the remainder is at or above MM -> a second slice in the same state is refused (positionHealthy)
  const m2 = p.sim.markets.get(m.key)!;
  const again = evaluateLeg(p.sim.portfolio, 0, mapOf(m2), SLOT);
  assert.equal(again.liq.err, "positionHealthy");
  assert.equal(planTakeoverSlice(p.sim.portfolio, 0, mapOf(m2), liqPf(278), SLOT, SL).reason, "not-liquidatable");
  // enough capital: the whole leg, reqQty 0
  const whole = planTakeoverSlice(v, 0, mapOf(m), liqPf(400), SLOT, SL);
  assert.deepEqual([whole.feasible, whole.reason, whole.reqQty, whole.rawClose, whole.full], [true, "full", 0n, R5_QTY, true]);
});

test("slice sizing: a slice exists only while the deficit is below what the free capital can cure (qMin <= qMax)", () => {
  const m = r5mkt(), v = r5victim(m);
  r5move(m, 3650);
  // $38 = ~10% of the whole-leg IM: a ~9.9% slice, enough right at the liquidation point
  const p = planTakeoverSlice(v, 0, mapOf(m), liqPf(38), SLOT, SL);
  assert.deepEqual([p.feasible, p.reason], [true, "slice"]);
  assert.equal((p.rawClose * 1000n) / R5_QTY, 99n);
  // closed form: $38 reaches ~85 bps past the liquidation point (deficit <= C x (MM - fee) / IM)
  const reach = sliceReachBps({ capital: $(38), notional: legNotional(m, v.legs[0]), imBps: 2000n, mmBps: 1000n, liqFeeBps: 50n, safetyBps: 100n });
  assert.ok(reach >= 84n && reach <= 87n, `reach ${reach}`);
  // +120 bps further: the deficit has outgrown it — out of reach until bankrupt, and the plan says so
  const mFar = cloneMkt(m); r5move(mFar, 120);
  const far = planTakeoverSlice(v, 0, mapOf(mFar), liqPf(38), SLOT, SL);
  assert.deepEqual([far.feasible, far.reason], [false, "deficit-too-large"]);
  assert.ok(far.qMin > far.qMax && far.qMax > 0n);
  assert.match(far.detail, /out of reach of this capital until the leg is bankrupt/);
  // the same state IS servable with the capital the closed form asks for (+6% for the safety margin and rounding)
  const need = (far.sim.liq.deficit * 2000n) / 950n;
  assert.equal(planTakeoverSlice(v, 0, mapOf(mFar), liqPf((Number(need) / 1e6) * 1.06), SLOT, SL).feasible, true);
  // +60 bps: still inside the reach
  const mNear = cloneMkt(m); r5move(mNear, 60);
  assert.equal(planTakeoverSlice(v, 0, mapOf(mNear), liqPf(38), SLOT, SL).feasible, true);
  // below the minMm floor of any leg ($1 IM): not a single unit
  assert.equal(planTakeoverSlice(v, 0, mapOf(m), liqPf(0.5), SLOT, SL).reason, "no-capital");
  // a bankrupt leg is not a takeover at all (mode 1 settles without allowBankrupt: 107)
  const mB = cloneMkt(m); r5move(mB, 1100);
  assert.equal(planTakeoverSlice(v, 0, mapOf(mB), liqPf(278), SLOT, SL).reason, "not-liquidatable");
  // minimum notional
  assert.equal(planTakeoverSlice(v, 0, mapOf(m), liqPf(38), SLOT, { ...SL, minNotional: $(500) }).reason, "dust");
});

test("slice sizing: the takeover portfolio's own leg (same side adds up, opposite side refuses, other markets must be loaded)", () => {
  const m = r5mkt(), v = r5victim(m);
  r5move(m, 3650);
  // it already holds a short on the market (a slice it could not unload): only the remaining equity is available
  const holding = pfl($(278), [leg(m, SIDE.SHORT, 5_000_000n)]);
  const p = planTakeoverSlice(v, 0, mapOf(m), holding, SLOT, SL), free = planTakeoverSlice(v, 0, mapOf(m), liqPf(278), SLOT, SL);
  assert.equal(p.feasible, true);
  assert.ok(free.rawClose - p.rawClose >= 4_990_000n && free.rawClose - p.rawClose <= 5_010_000n, `${free.rawClose} vs ${p.rawClose}`);
  assert.equal(p.liqAfter.legs[0].rawBasis, 5_000_000n + p.rawClose);
  // opposite side: the program refuses (121)
  const opp = planTakeoverSlice(v, 0, mapOf(m), pfl($(278), [leg(m, SIDE.LONG, 1_000_000n)]), SLOT, SL);
  assert.deepEqual([opp.feasible, opp.reason], [false, "liquidator-leg"]);
  // simTakeoverCredit directly: a losing leg on ANOTHER market is settled first and its loss comes out of the free capital
  const o = r5mkt({ marketId: 2n });
  const lp = pfl($(100), [leg(o, SIDE.LONG, 1_000_000n)]);
  r5move(o, -500);                                                            // -5% on 1.0 x $100: -$5
  const c = simTakeoverCredit(cloneMkt(m), clonePfl(lp), SIDE.SHORT, 1_000_000n, SLOT, mapOf(cloneMkt(o)));
  assert.equal(c.ok, true); assert.equal(c.equity, $(95));
  assert.equal(simTakeoverCredit(cloneMkt(m), clonePfl(lp), SIDE.SHORT, 1_000_000n, SLOT).err, "stalePortfolioLeg");
  assert.equal(simTakeoverCredit(cloneMkt(m), clonePfl(lp), SIDE.SHORT, R5_QTY, SLOT, mapOf(cloneMkt(o))).err, "insufficientMargin");
});

test("slice loop: with the slice unloaded every cycle, $38 walks the 2x short down as the mark runs on to +50% — no bad debt, buffer untouched", () => {
  const m = r5mkt();
  let v = r5victim(m);
  r5move(m, 3636);
  let slices = 0, steps = 0, fees = 0n;
  const first: bigint[] = [];
  while (m.markPrice < 150n * E6 && v.legs[0].side !== SIDE.FLAT) {
    r5move(m, 25); steps++;                                                   // 25 bps per keeper cycle
    const e = evaluateLeg(v, 0, mapOf(m), SLOT + BigInt(steps));
    if (!e.liq.liquidatable) continue;
    assert.equal(e.liq.settle.shortfall, 0n, `bad debt at step ${steps}`);
    const p = planTakeoverSlice(v, 0, mapOf(m), liqPf(38), SLOT + BigInt(steps), SL);   // flat again: the previous slice was unloaded
    assert.equal(p.feasible, true, `step ${steps}: ${p.reason} ${p.detail}`);
    slices++; fees += p.sim.liq.liqFee; if (first.length < 3) first.push(p.rawClose);
    v = p.sim.portfolio; Object.assign(m, p.sim.markets.get(m.key)!);
  }
  assert.equal(m.buffer, $(694.2)); assert.equal(m.cumBadDebtPaid, 0n);
  assert.ok(slices >= 5 && slices <= 60, `slices ${slices}`);
  assert.ok(first[0] > first[1] && first[1] > first[2], "the mark rises, so the same capital margins fewer units each time");
  assert.ok(fees > 0n);
  // at +50% an untouched 2x short is bankrupt; this one is solvent (flat, or a healthy remainder)
  const mU = r5mkt(), vU = r5victim(mU); r5move(mU, 5100);
  assert.ok(evaluateLeg(vU, 0, mapOf(mU), SLOT).liq.settle.badDebt > 0n, "untouched, the short has bad debt at +51%");
  if (v.legs[0].side !== SIDE.FLAT) assert.equal(evaluateLeg(v, 0, mapOf(m), SLOT + BigInt(steps)).liq.settle.shortfall, 0n);
  // WITHOUT the unload the same capital is used up by the first slice: the second one finds nothing free
  const m2 = r5mkt(), v2 = r5victim(m2); r5move(m2, 3650);
  const s1 = planTakeoverSlice(v2, 0, mapOf(m2), liqPf(38), SLOT, SL);
  const mk2 = s1.sim.markets.get(m2.key)!; r5move(mk2, 100);
  const s2 = planTakeoverSlice(s1.sim.portfolio, 0, mapOf(mk2), s1.liqAfter, SLOT + 1n, SL);
  assert.equal(s2.feasible, false); assert.ok(s2.reason === "no-capital" || s2.reason === "deficit-too-large", s2.reason);
});

test("unload plan: mode 1 against opposite AMM inventory first, mode 4 up to the inventory cap, fills capped, never a flip", () => {
  const base = { markPrice: 136n * E6, slippageBps: 100n, maxFills: 8, maxFillQty: 2_113n, maxInvQty: 14_790n };
  // flat AMM, we hold a short of 2,900: two mode-4 BUYS (2,113 + 787), limit above the mark
  let u = planUnload({ ...base, side: SIDE.SHORT, qty: 2_900n, lpSide: SIDE.FLAT, lpQty: 0n });
  assert.deepEqual(u.fills.map((f) => [f.mode, f.qty, f.takerIsLong]), [[4, 2_113n, true], [4, 787n, true]]);
  assert.equal(u.fills[0].limitPrice, 136n * E6 + (136n * E6) / 100n); assert.equal(u.left, 0n);
  // the AMM is LONG 3,000 (opposite to our short): mode-1 closes up to it (takerIsLong = the side we hold), then mode 4
  u = planUnload({ ...base, side: SIDE.SHORT, qty: 5_000n, lpSide: SIDE.LONG, lpQty: 3_000n });
  assert.deepEqual(u.fills.map((f) => [f.mode, f.qty, f.takerIsLong]), [[1, 2_113n, false], [1, 887n, false], [4, 2_000n, true]]);
  // the AMM is SHORT like us and near its cap: only the room that is left
  u = planUnload({ ...base, side: SIDE.SHORT, qty: 5_000n, lpSide: SIDE.SHORT, lpQty: 14_000n });
  assert.deepEqual(u.fills.map((f) => [f.mode, f.qty]), [[4, 790n]]); assert.equal(u.left, 4_210n); assert.match(u.note, /inventory cap \(14790\) is reached/);
  u = planUnload({ ...base, side: SIDE.SHORT, qty: 5_000n, lpSide: SIDE.SHORT, lpQty: 14_790n });
  assert.equal(u.fills.length, 0); assert.equal(u.left, 5_000n);
  // a long is SOLD: mode 1 with takerIsLong true, mode 4 with false; limit below the mark
  u = planUnload({ ...base, side: SIDE.LONG, qty: 3_000n, lpSide: SIDE.SHORT, lpQty: 1_000n });
  assert.deepEqual(u.fills.map((f) => [f.mode, f.qty, f.takerIsLong]), [[1, 1_000n, true], [4, 2_000n, false]]);
  assert.equal(u.fills[0].limitPrice, 136n * E6 - (136n * E6) / 100n);
  // per-tick cap
  u = planUnload({ ...base, side: SIDE.SHORT, qty: 14_000n, lpSide: SIDE.FLAT, lpQty: 0n, maxFills: 3 });
  assert.equal(u.fills.length, 3); assert.equal(u.left, 14_000n - 3n * 2_113n); assert.match(u.note, /next tick/);
  // the sum never exceeds what we hold
  assert.equal(planUnload({ ...base, side: SIDE.SHORT, qty: 100n, lpSide: SIDE.LONG, lpQty: 9_999n }).fills.reduce((a, f) => a + f.qty, 0n), 100n);
  assert.equal(planUnload({ ...base, side: SIDE.FLAT, qty: 100n, lpSide: SIDE.FLAT, lpQty: 0n }).fills.length, 0);
});

// ---------------------------------------------------------------- issue #132 (pre-launch audit of round 5)
import { ammUtilMaxInv, legClosableQty, replanAfterLiquidation } from "../../src/lean/liquidator.js";
import { BPS_DEN, POS_SCALE } from "../../src/lean/constants.js";

/** The largest partial quantity both sides of a Liquidate mode 1 accept, by trying every one (the planner's oracle). */
function bruteSlice(v: PflState, m: MktState, liq: PflState, safetyBps: bigint): bigint {
  const rawB = v.legs[0].rawBasis;
  for (let q = rawB - 1n; q >= 1n; q--) {
    const sim = simLiquidationBundle(v, 0, mapOf(m), SLOT, 1, q);
    if (!(sim.liq.ok && sim.liq.rawClose === q)) continue;
    const lq = clonePfl(liq), mk = sim.markets.get(m.key)!;
    const c = simTakeoverCredit(mk, lq, v.legs[0].side, q, SLOT, new Map([[m.key, mk]]));
    if (c.ok && (c.equity * (BPS_DEN - safetyBps)) / BPS_DEN >= c.totalIm) return q;
  }
  return 0n;
}
/** A victim whose only leg has `raw` units and exactly `avail` behind it (all of it locked, no free capital). */
const thinVictim = (m: MktState, raw: bigint, avail: bigint) => { const l = leg(m, SIDE.SHORT, raw); l.lockedMm = avail; return pfl(avail, [l]); };

test("#132.2 slice window: the minMm floor makes the victim's side a WINDOW [qMin, qTop], not 'from qMin on' — the issue's $11 leg", () => {
  // round-5 margins, minMm $1: a short of $11.00 notional (MM $1.10) with $1.04 behind it, takeover equity $2.10
  const m = r5mkt(), raw = 110_000n, v = thinVictim(m, raw, $(1.04));
  const at = (q: bigint) => simLiquidationBundle(v, 0, mapOf(m), SLOT, 1, q).liq;
  assert.deepEqual([at(0n).liquidatable, at(0n).deficit, at(0n).settle.shortfall], [true, $(0.06), 0n]);
  // 50% passes: fee $0.0275 (the deficit is above maxFee), $1.0125 left >= the $1.00 floor of the $5.50 remainder
  assert.deepEqual([at(55_000n).ok, at(55_000n).liqFee], [true, 27_500n]);
  // but the two quantities the planner used to look at both fail #107: the fee on the larger close eats the floor
  assert.deepEqual([at(raw - 1n).ok, at(raw - 1n).err], [false, "invalidParams"]);
  const p = planTakeoverSlice(v, 0, mapOf(m), liqPf(2.1), SLOT, SL);
  assert.equal(at(p.qMax).ok, false, "the capital bound itself is past the window");
  assert.ok(p.qMax > 100_000n && p.qMax < 105_000n, `qMax ${p.qMax} is about 95%`);
  assert.deepEqual([p.feasible, p.reason, p.full], [true, "slice", false]);
  assert.equal(p.reqQty, p.qTop); assert.ok(p.qTop < p.qMax && p.qMin <= 55_000n && p.qTop >= 55_000n, `window ${p.qMin}..${p.qTop}`);
  // the window is exact: its ends pass, one unit outside fails; the chosen quantity is the largest that passes both sides
  assert.deepEqual([at(p.qMin).ok, at(p.qTop).ok, at(p.qTop + 1n).ok, p.qMin > 1n ? at(p.qMin - 1n).ok : false], [true, true, false, false]);
  assert.equal(p.reqQty, bruteSlice(v, m, liqPf(2.1), 100n));
  assert.match(p.detail, /minMm floor/);
  // $40.00 closed of... the remainder after the planned slice is healthy and the takeover portfolio holds initial margin
  assert.equal(p.sim.liq.ok, true); assert.ok(p.credit.equity >= p.credit.totalIm);
  // capital that ends INSIDE the window: the slice is the capital bound, as before
  const mid = planTakeoverSlice(v, 0, mapOf(m), liqPf(1.05), SLOT, SL);
  assert.deepEqual([mid.feasible, mid.reqQty, mid.qTop, mid.qMin], [true, mid.qMax, p.qTop, p.qMin]); assert.ok(mid.qMax < p.qTop);
});

test("#132.2 slice window: the planner's quantity == the largest quantity that passes both sides, tried one by one (small legs around the floor)", () => {
  // mark $10,000: 1,100 units = $11.00, 2,500 units = $25.00 — every partial quantity is tried
  let slices = 0, belowCapital = 0, refused = 0;
  for (const [raw, avail] of [[1_100n, 1.04], [1_100n, 1.09], [1_100n, 1.0], [1_100n, 0.9], [2_500n, 2.3], [2_500n, 1.6], [2_500n, 1.02], [900n, 0.89], [4_000n, 3.7], [1_050n, 1.02], [1_200n, 1.05], [1_300n, 1.06], [1_150n, 1.03]] as [bigint, number][]) {
    for (const cap of [0.6, 1.2, 2.1, 3.5, 4.6, 7.5]) {
      const m = r5mkt({ markPrice: 10_000n * E6 }), v = thinVictim(m, raw, $(avail)), lq = liqPf(cap);
      const p = planTakeoverSlice(v, 0, mapOf(m), lq, SLOT, SL);
      if (p.reason === "full" || p.reason === "not-liquidatable") continue;
      const best = bruteSlice(v, m, lq, 100n);
      assert.equal(p.feasible ? p.reqQty : 0n, best, `raw ${raw} avail ${avail} capital ${cap}: planner ${p.reason} ${p.reqQty} (window ${p.qMin}..${p.qTop}, qMax ${p.qMax}) vs ${best}`);
      if (p.feasible) { slices++; if (p.reqQty < p.qMax) belowCapital++; } else refused++;
    }
  }
  assert.ok(slices >= 5 && belowCapital >= 2 && refused >= 2, `slices ${slices}, of them below the capital bound ${belowCapital}, refused ${refused}`);
});

test("#132.2 slice window: at the round-5 prize scale nothing changes (the floor is far away: qTop = rawBasis - 1, the slice is the capital bound)", () => {
  const m = r5mkt(), v = r5victim(m);
  r5move(m, 3650);
  for (const usd of [38, 80, 278]) {
    const p = planTakeoverSlice(v, 0, mapOf(m), liqPf(usd), SLOT, SL);
    assert.deepEqual([p.feasible, p.reason, p.reqQty, p.qTop], [true, "slice", p.qMax, R5_QTY - 1n], `$${usd}`);
    assert.doesNotMatch(p.detail, /minMm floor/);
  }
});

test("#132.1 unload: the AMM's utilisation limit (603) as an inventory — exact against the on-chain inequality", () => {
  // OracleAmmMatcher.lean :954-960: ceil(postInv * ref / 1e6) <= floor(floor(equity * maxUtil / 1e4) / n)
  const onChainOk = (postInv: bigint, eq: bigint, util: bigint, n: bigint, ref: bigint) => (postInv * ref + POS_SCALE - 1n) / POS_SCALE <= ((eq * util) / BPS_DEN) / n;
  for (const eq of [$(694.2), $(1388.4), $(623.48), 1n, 0n, 999_999n])
    for (const util of [1n, 5_000n, 10_000n, 20_000n])
      for (const n of [1n, 2n, 3n])
        for (const ref of [47_400n * E6, 136n * E6, 99_999_999n, 1n]) {
          const lim = ammUtilMaxInv({ lpEquity: eq, maxUtilBps: util, allowedCount: n, refPrice: ref })!;
          assert.equal(onChainOk(lim, eq, util, n, ref), true, `at the limit ${lim}: eq ${eq} util ${util} n ${n} ref ${ref}`);
          assert.equal(onChainOk(lim + 1n, eq, util, n, ref), false, `one past the limit ${lim}`);
        }
  assert.equal(ammUtilMaxInv({ lpEquity: $(694.2), maxUtilBps: 0n, allowedCount: 2, refPrice: E6 }), null);   // 0 = the ctx has no limit
});

test("#132.1 unload: the mode-4 fills are cut to the utilisation limit when it is below maxInvQty (no 603), and the limit is named", () => {
  // the devnet finding: LP $694.20 shared by 2 markets at 100% -> $347.10 per market = 7,322 units at $47,400; maxInvQty 14,642
  const mark = 47_400n * E6;
  const base = { markPrice: mark, slippageBps: 100n, maxFills: 8, maxFillQty: 2_091n, maxInvQty: 14_642n, side: SIDE.SHORT };
  const util = { lpEquity: $(694.2), maxUtilBps: 10_000n, allowedCount: 2, refPrice: mark };
  const lim = ammUtilMaxInv(util)!;
  assert.equal(lim, 7_322n);
  // without the limit (the old plan): 2,091 + 809 against an AMM short 6,000 — the second fill ends at 8,900 > 7,322: 603
  const old = planUnload({ ...base, qty: 2_900n, lpSide: SIDE.SHORT, lpQty: 6_000n });
  assert.deepEqual([old.fills.map((f) => f.qty), old.cappedBy, old.invLimit], [[2_091n, 809n], "", 14_642n]);
  // with it: ONE fill of the room that is left (1,322), the rest reported against the utilisation limit
  let u = planUnload({ ...base, qty: 2_900n, lpSide: SIDE.SHORT, lpQty: 6_000n, util });
  assert.deepEqual([u.fills.map((f) => [f.mode, f.qty]), u.left, u.cappedBy, u.invLimit], [[[4, 1_322n]], 1_578n, "utilisation", 7_322n]);
  assert.match(u.note, /utilisation limit is reached \(inventory at most 7322 = 10000 bps of the LP's equity 694200000 over 2 market/);
  // the feed above the mark is the price the matcher uses: less room
  assert.equal(planUnload({ ...base, qty: 2_900n, lpSide: SIDE.SHORT, lpQty: 6_000n, util: { ...util, refPrice: mark + mark / 100n } }).fills[0].qty, 1_250n);
  // a flat AMM: fills up to the limit, never past it, every one <= maxFillQty
  u = planUnload({ ...base, qty: 9_000n, lpSide: SIDE.FLAT, lpQty: 0n, util });
  assert.deepEqual([u.fills.map((f) => f.qty), u.left], [[2_091n, 2_091n, 2_091n, 1_049n], 1_678n]);
  // at the limit already: nothing is sent (and nothing would be accepted)
  u = planUnload({ ...base, qty: 500n, lpSide: SIDE.SHORT, lpQty: 7_322n, util });
  assert.deepEqual([u.fills.length, u.left, u.cappedBy], [0, 500n, "utilisation"]);
  // the limit is above the inventory cap (a rich LP): the cap binds and is named as before
  u = planUnload({ ...base, qty: 5_000n, lpSide: SIDE.SHORT, lpQty: 14_000n, util: { ...util, lpEquity: $(5_000) } });
  assert.deepEqual([u.fills.map((f) => f.qty), u.cappedBy, u.invLimit], [[642n], "inventory", 14_642n]); assert.match(u.note, /inventory cap \(14642\) is reached/);
  // reducing fills (mode 1) are not limited by either: the AMM is long 3,000 and far over the utilisation limit of a poor LP
  u = planUnload({ ...base, qty: 2_500n, lpSide: SIDE.LONG, lpQty: 3_000n, util: { ...util, lpEquity: $(1) } });
  assert.deepEqual([u.fills.map((f) => [f.mode, f.qty]), u.left], [[[1, 2_091n], [1, 409n]], 0n]);
  // maxUtilBps 0 (no limit in the ctx) == no `util` at all
  assert.deepEqual(planUnload({ ...base, qty: 2_900n, lpSide: SIDE.SHORT, lpQty: 6_000n, util: { ...util, maxUtilBps: 0n } }).fills, old.fills);
});

test("#132.1 unload on a haircut side: the matcher's inventory is the LP leg's rawBasis, a mode-1 close can take floor(rawBasis x oi / rawSide)", () => {
  // the short side lost 30% of its open interest to an ADL: the LP's short leg of raw 10,000 is 7,000 effective
  const m = r5mkt({ oiShort: 7_000_001n, rawBasisShort: 10_000_000n, adlShort: deriveAdl(7_000_001n, 10_000_000n) });
  const lpLeg = { side: SIDE.SHORT, rawBasis: 10_000n };
  const eff = (lpLeg.rawBasis * m.adlShort) / ADL_ONE, closable = legClosableQty(m, lpLeg);
  assert.deepEqual([eff, closable], [7_000n, 7_000n]);
  // one unit apart when the adl factor's own floor bites (the case the issue names): the only short leg of a side at 2/3
  const third = r5mkt({ oiShort: 2_000_000n, rawBasisShort: 3_000_000n, adlShort: deriveAdl(2_000_000n, 3_000_000n) }), big = { side: SIDE.SHORT, rawBasis: 3_000_000n };
  assert.deepEqual([(big.rawBasis * third.adlShort) / ADL_ONE, legClosableQty(third, big)], [1_999_999n, 2_000_000n]);
  assert.equal(legClosableQty(r5mkt(), { side: SIDE.LONG, rawBasis: 123n }), 123n);        // no haircut: the leg itself
  assert.equal(legClosableQty(m, { side: SIDE.FLAT, rawBasis: 0n }), 0n);
  const base = { markPrice: 100n * E6, slippageBps: 100n, maxFills: 8, maxFillQty: 5_000n, maxInvQty: 12_000n };
  // we are SHORT like the LP: the room is maxInvQty - rawBasis = 2,000, not maxInvQty - effective = 5,000 (602)
  assert.deepEqual(planUnload({ ...base, side: SIDE.SHORT, qty: 4_000n, lpSide: SIDE.SHORT, lpQty: closable, lpRawQty: lpLeg.rawBasis }).fills.map((f) => f.qty), [2_000n]);
  assert.deepEqual(planUnload({ ...base, side: SIDE.SHORT, qty: 4_000n, lpSide: SIDE.SHORT, lpQty: eff }).fills.map((f) => f.qty), [4_000n]);   // what the keeper sent before
  // we are LONG against it: mode-1 closes up to the closable quantity (that flattens the LP), only then mode 4
  const u = planUnload({ ...base, side: SIDE.LONG, qty: 9_000n, lpSide: SIDE.SHORT, lpQty: closable, lpRawQty: lpLeg.rawBasis });
  assert.deepEqual(u.fills.map((f) => [f.mode, f.qty]), [[1, 5_000n], [1, 2_000n], [4, 2_000n]]);
});

test("#132.4 a mode-0 liquidation that landed changes the market: what the tick still plans there is re-evaluated on the re-read Market", () => {
  const m = r5mkt(), other = r5mkt({ marketId: 2n });
  const a = r5victim(m), b = r5victim(other);
  r5move(m, 3650); r5move(other, 3650);
  const evals = [...evaluatePortfolio(a, mapOf(m, other), SLOT), ...evaluatePortfolio(b, mapOf(m, other), SLOT)];
  const POL = { ...DEFAULT_LIQUIDATOR_POLICY, exclude: new Set<string>(), takeover: true };
  const plan = planTick(evals, mapOf(m, other), POL);
  assert.equal(plan.liquidations.length, 2);
  const onM = plan.liquidations.find((x) => x.eval.market === m.key)!, onOther = plan.liquidations.find((x) => x.eval.market === other.key)!;
  // the bankruptcy that landed halved the short side's open interest on m (ADL): the same leg is now half the size
  const m2 = cloneMkt(m); m2.oiShort /= 2n; m2.oiLong /= 2n; m2.adlShort = deriveAdl(m2.oiShort, m2.rawBasisShort);
  let r = replanAfterLiquidation(plan.liquidations, m.key, mapOf(m2, other), [a, b], POL, SLOT);
  assert.equal(r.keep.find((x) => x.eval.market === other.key), onOther, "a liquidation on another market is not touched");
  const re = [...r.keep, ...r.dropped].find((x) => x.eval.market === m.key)!;
  assert.notEqual(re, onM); assert.ok(re.eval.notional < onM.eval.notional, `notional ${onM.eval.notional} -> ${re.eval.notional}`);
  assert.equal(re.eval.liq.mm < onM.eval.liq.mm, true);
  // the liquidation emptied the buffer: the market is in WINDDOWN, nothing can be liquidated there any more
  const m3 = cloneMkt(m); m3.status = STATUS.WINDDOWN;
  r = replanAfterLiquidation(plan.liquidations, m.key, mapOf(m3, other), [a, b], POL, SLOT);
  assert.deepEqual([r.keep.length, r.dropped.length, r.dropped[0].eval.market, r.dropped[0].decision.action === "liquidate"], [1, 1, m.key, false]);
  // unchanged market: the same decision again; a portfolio that left the snapshot is dropped
  r = replanAfterLiquidation(plan.liquidations, m.key, mapOf(m, other), [a, b], POL, SLOT);
  assert.deepEqual([r.keep.length, r.dropped.length], [2, 0]);
  r = replanAfterLiquidation(plan.liquidations, m.key, mapOf(m, other), [b], POL, SLOT);
  assert.deepEqual([r.keep.length, r.dropped.map((x) => x.decision.reason)], [1, ["replanned"]]);
});

// ---------------------------------------------------------------- issue #133 (audit of the 06b4f17 port)
import { unloadOwnQty, unloadFillsPerTick, sideHasHaircut, legEffQty } from "../../src/lean/liquidator.js";

/** Program.lean @ 06b4f17, ported line by line for these tests only (NOT the client's own helpers):
 *  mulDiv64 floor / ceil, deriveAdlU64 :439-441, proportionalRawRedU64 :443-449, sideCapAndRedU64 :1276-1286. */
const c133 = {
  adl: (oi: bigint, raw: bigint) => (raw === 0n || oi >= raw ? ADL_ONE : (ADL_ONE * oi) / raw),
  cap: (oi: bigint, rMkt: bigint, rLeg: bigint) => { const q = oi === rMkt ? rLeg : (rLeg * oi) / rMkt; return q < oi ? q : oi; },
  /** raw reduction of a close of `qty`, or 103 */
  red(oi: bigint, rMkt: bigint, rLeg: bigint, qty: bigint): bigint | 103 {
    if (!(qty <= oi && rLeg > 0n && rMkt > 0n)) return 103;
    const cap = c133.cap(oi, rMkt, rLeg);
    if (qty > cap) return 103;
    let red0: bigint;
    if (oi === 0n || rMkt === 0n) red0 = rLeg;
    else if (oi === rMkt) red0 = qty < rLeg ? qty : rLeg;
    else { const ce = (qty * rMkt + oi - 1n) / oi, r1 = ce === 0n ? 1n : ce; red0 = r1 < rLeg ? r1 : rLeg; }
    const red = qty === cap ? rLeg : red0;
    return red > 0n && rLeg >= red && rMkt >= red ? red : 103;
  },
  /** tradeCore mode 2 / 3 (:1453-1481): the seller hands `qty` of its leg over; oi / rawBasis / adl of the side stay.
   *  Returns the seller's raw basis afterwards, or 103. */
  handOff(oi: bigint, rMkt: bigint, rSell: bigint, qty: bigint): bigint | 103 {
    if (!(oi > 0n && qty <= oi)) return 103;
    const red = c133.red(oi, rMkt, rSell, qty);
    if (red === 103) return 103;
    const rest = rSell - red;
    if (rest > 0n && (rest * c133.adl(oi, rMkt)) / ADL_ONE === 0n) return 103;
    return rest;
  },
  /** tradeNettedCore (:1538-1576) for a seller holding the leg against a buyer that is flat or on the same side: the
   *  hand-off takes min(qty, the seller's close cap), THE REST IS OPENED (mode 0) — the seller ends up on the other side. */
  mode4(oi: bigint, rMkt: bigint, rSell: bigint, qty: bigint): { rest: bigint; opened: bigint } | 103 {
    const cap = oi === 0n || rMkt === 0n ? 0n : c133.cap(oi, rMkt, rSell), ho = qty < cap ? qty : cap;
    const rest = ho > 0n ? c133.handOff(oi, rMkt, rSell, ho) : rSell;
    return rest === 103 ? 103 : { rest, opened: qty - ho };
  },
  /** tradeCore mode 1 (:1404-1432, bilateralReduceCore :1288-1321) for OUR leg on side (oi, rMkt) against a counter
   *  leg on a side without a haircut that is larger than the fill: our raw basis afterwards, or 103. */
  mode1(oi: bigint, rMkt: bigint, rLeg: bigint, qty: bigint): bigint | 103 {
    const red = c133.red(oi, rMkt, rLeg, qty);
    if (red === 103) return 103;
    const oi2 = oi - qty, rMkt2 = rMkt - red, rest = rLeg - red;
    if (oi2 > rMkt2) return 103;
    if (rest > 0n && (rest * c133.adl(oi2, rMkt2)) / ADL_ONE === 0n) return 103;
    return rest;
  },
};
/** a v2 market whose LONG side is (oi, raw) */
const m133 = (oi: bigint, raw: bigint) => r5mkt({ oiLong: oi, rawBasisLong: raw, adlLong: c133.adl(oi, raw), oiShort: oi, rawBasisShort: oi });

test("unload sizing on a haircut side: the leg's close cap flattens it (mode 1 and the mode-4 hand-off); the margin quantity (ceil) is never what is asked for", () => {
  // the issue's example: the only long leg (raw 300) of a side at oi 100 / raw 300
  const m = m133(100n, 300n), l = { side: SIDE.LONG, rawBasis: 300n };
  assert.deepEqual([legEffQty(m, l), legClosableQty(m, l), unloadOwnQty(m, l)], [100n, 100n, 100n]);
  assert.equal(c133.mode1(100n, 300n, 300n, 99n), 103); assert.equal(c133.handOff(100n, 300n, 300n, 99n), 103);     // one unit short of the cap leaves raw basis of size 0: refused
  assert.equal(c133.mode1(100n, 300n, 300n, 100n), 0n); assert.deepEqual(c133.mode4(100n, 300n, 300n, 100n), { rest: 0n, opened: 0n });
  // a dust leg: one unit can be closed
  const dust = { side: SIDE.LONG, rawBasis: 3n }, md = m133(1n, 3n);
  assert.deepEqual([legEffQty(md, dust), unloadOwnQty(md, dust)], [1n, 1n]);
  const base = { side: SIDE.LONG, lpSide: SIDE.FLAT, lpQty: 0n, maxFillQty: 1_000n, maxInvQty: 1_000n, markPrice: 100n * E6, slippageBps: 100n, maxFills: 8 };
  assert.deepEqual(planUnload({ ...base, qty: 0n }).fills, []);
  assert.deepEqual(planUnload({ ...base, qty: unloadOwnQty(md, dust) }).fills.map((f) => [f.mode, f.qty]), [[4, 1n]]);
  assert.deepEqual(c133.mode4(1n, 3n, 3n, 1n), { rest: 0n, opened: 0n });
  // no haircut: the cap is the raw basis and fills add up


  const flat = r5mkt(), fl = { side: SIDE.SHORT, rawBasis: 12_345n };
  assert.deepEqual([unloadOwnQty(flat, fl), legEffQty(flat, fl), unloadFillsPerTick(flat, SIDE.SHORT, SIDE.LONG, 8), sideHasHaircut(flat, SIDE.SHORT)], [12_345n, 12_345n, 8, false]);
  // one fill per tick when OUR side has a haircut, or the LP's side when it holds the opposite leg (a mode-1 close burns its raw basis too)
  assert.deepEqual([unloadFillsPerTick(m, SIDE.LONG, SIDE.FLAT, 8), unloadFillsPerTick(m, SIDE.LONG, SIDE.SHORT, 8), unloadFillsPerTick(m, SIDE.SHORT, SIDE.FLAT, 8), unloadFillsPerTick(m, SIDE.SHORT, SIDE.SHORT, 8), unloadFillsPerTick(m, SIDE.SHORT, SIDE.LONG, 8)], [1, 1, 8, 8, 1]);

  // every haircut side up to raw 40, every leg on it: against the port of the program
  let effRefused = 0, effNothing = 0, staleFlips = 0, cases = 0;
  for (let raw = 2n; raw <= 40n; raw++) for (let oi = 1n; oi < raw; oi++) for (let rLeg = 1n; rLeg <= raw; rLeg++) {
    const mk = m133(oi, raw), lg = { side: SIDE.LONG, rawBasis: rLeg }, cap = c133.cap(oi, raw, rLeg), own = unloadOwnQty(mk, lg), eff = legEffQty(mk, lg);
    assert.equal(own, cap); assert.ok(eff >= cap, "the margin quantity rounds up, the close cap down");
    if (cap === 0n) continue;                                  // a leg without a share of the open interest: nothing to trade (ClearDeadLeg territory)
    cases++;
    // the keeper's fill of the whole leg: accepted, the leg is flat, nothing is opened on the other side
    assert.deepEqual(c133.mode4(oi, raw, rLeg, own), { rest: 0n, opened: 0n }, `mode 4 ${oi}/${raw} leg ${rLeg}`);
    assert.equal(c133.mode1(oi, raw, rLeg, own), 0n, `mode 1 ${oi}/${raw} leg ${rLeg}`);
    // the margin quantity is NOT a fill size: where it exceeds the cap a fill of it would open the excess on the other side
    if (eff > cap) effNothing++;

    // why one fill per tick: a plan of two mode-4 fills sized on the first snapshot (q, then cap - q) — after the first the
    // cap left can be cap - q - 1, and the second then OPENS one unit on the other side
    for (let q = 1n; q < cap; q++) {
      const a = c133.handOff(oi, raw, rLeg, q);
      if (a === 103 || a === 0n) continue;
      const left = c133.cap(oi, raw, a);
      assert.ok(left === cap - q || left === cap - q - 1n, `cap after a fill ${oi}/${raw} leg ${rLeg} q ${q}: ${left}`);
      const b = c133.mode4(oi, raw, a, cap - q);
      if (b !== 103 && b.opened > 0n) staleFlips++;
      // the keeper: the next tick plans on the state the fill left — the whole remaining cap, never past it
      const again = unloadOwnQty(mk, { side: SIDE.LONG, rawBasis: a });
      assert.equal(again, left);
      if (left > 0n) assert.deepEqual(c133.mode4(oi, raw, a, again), { rest: 0n, opened: 0n });
    }
  }
  assert.ok(cases > 5_000 && effRefused === 0 && effNothing > 0 && staleFlips > 0, `cases ${cases} margin quantity above the cap ${effNothing} stale flips ${staleFlips}`);
});

test("simSettleLeg: a bankruptcy on an empty buffer winds the market down in the settlement itself", () => {
  const m = r5mkt({ buffer: 0n }), p = r5victim(m), l = p.legs[0];
  r5move(m, 6_000);                                            // +60%: the short loses more than its deposit
  const r = simSettleLeg(m, p, l, 777n, true);
  assert.ok(r.shortfall > 0n); assert.equal(r.windDownTriggered, true);
  assert.equal(m.status, STATUS.WINDDOWN);
});

// ---------------------------------------------------------------- the keeper's own capital: fee recycling, alarms, top-up
import { planCapital, topupRoom, takeoverFreeCapital, type CapitalPolicy, type CapitalInput } from "../../src/lean/liquidator.js";
const CAP_OWNER = key(), CAP_DEX = key();
const capPol = (o: Partial<CapitalPolicy> = {}): CapitalPolicy => ({ recycleKeep: 0n, recycleMin: $(0.05), takeoverMin: $(30), solMin: 50_000_000n, recycle: true, topup: null, ...o });
/** a takeover portfolio of the liquidator key on the keeper's dex */
const capPf = (usd: number, legs: LegState[] = [], o: Partial<PflState> = {}): PflState => ({ ...pfl($(usd), legs), owner: CAP_OWNER, dex: CAP_DEX, ...o });
const capIn = (pfs: PflState[], o: Partial<CapitalInput> = {}): CapitalInput =>
  ({ owner: CAP_OWNER, dex: CAP_DEX, feeBalance: 0n, solLamports: 300_000_000n, configured: pfs.map((p) => p.key), portfolios: pfs, funderBalance: null, ...o });

test("capital: no takeover portfolio — no recycle, no top-up, no capital alarm; only the SOL floor", () => {
  const fees = capIn([], { feeBalance: $(12.5) });
  assert.deepEqual(planCapital(fees, capPol()), { rows: [], recycle: null, topup: null, alarms: [] });
  // even with the top-up switched on there is nothing to fund
  assert.deepEqual(planCapital({ ...fees, funderBalance: $(500) }, capPol({ topup: { target: $(80), funderKeep: 0n, room: $(50) } })), { rows: [], recycle: null, topup: null, alarms: [] });
  const low = planCapital({ ...fees, solLamports: 19_999_999n }, capPol({ solMin: 20_000_000n }));
  assert.deepEqual(low.alarms.map((a) => a.kind), ["sol"]);
  assert.match(low.alarms[0].detail, /0\.02000 SOL < 0\.02000/);
  assert.deepEqual(planCapital({ ...fees, solLamports: 20_000_000n }, capPol({ solMin: 20_000_000n })).alarms, []);   // at the floor: no alarm
  assert.deepEqual(planCapital({ ...fees, solLamports: null }, capPol()).alarms, []);                                    // not read (a dry run without the key)
});

test("capital: the fee token account's balance above RECYCLE_KEEP_USD goes into the takeover portfolio", () => {
  const p = capPf(80);
  const r = planCapital(capIn([p], { feeBalance: $(1.97) }), capPol());
  assert.deepEqual(r.recycle, { portfolio: p.key, amount: $(1.97) });
  assert.deepEqual(r.alarms, []); assert.equal(r.topup, null);
  assert.deepEqual(r.rows, [{ portfolio: p.key, equity: $(80), free: $(80), held: 0, usable: true }]);
  // a reserve stays in the token account
  assert.deepEqual(planCapital(capIn([p], { feeBalance: $(1.97) }), capPol({ recycleKeep: $(1) })).recycle, { portfolio: p.key, amount: $(0.97) });
  assert.equal(planCapital(capIn([p], { feeBalance: $(1) }), capPol({ recycleKeep: $(1) })).recycle, null);
  assert.equal(planCapital(capIn([p], { feeBalance: $(0.5) }), capPol({ recycleKeep: $(1) })).recycle, null);
  // dust is not worth a transaction (anyone can send dust to the account), the minimum itself is
  assert.equal(planCapital(capIn([p], { feeBalance: $(0.049999) }), capPol()).recycle, null);
  assert.deepEqual(planCapital(capIn([p], { feeBalance: $(0.05) }), capPol()).recycle, { portfolio: p.key, amount: $(0.05) });
  // no token account, RECYCLE=off, or no known liquidator key: nothing is planned
  assert.equal(planCapital(capIn([p], { feeBalance: null }), capPol()).recycle, null);
  assert.equal(planCapital(capIn([p], { feeBalance: $(5) }), capPol({ recycle: false })).recycle, null);
  assert.equal(planCapital(capIn([p], { feeBalance: $(5), owner: null }), capPol()).recycle, null);
});

test("capital: free capital is equity less the held legs' initial margin; it is recycled into while a slice is held", () => {
  const m = r5mkt();
  const held = leg(m, SIDE.SHORT, 2_000_000n);                       // 2 units at $100: MM $20 locked, IM $40
  const p = capPf(70, [held]);
  assert.equal(p.capital, $(50)); assert.equal(p.totalLockedMm, $(20)); assert.equal(p.totalIm, $(40));
  assert.equal(takeoverFreeCapital(p), $(30));
  assert.equal(takeoverFreeCapital({ capital: $(5), totalLockedMm: $(20), totalIm: $(40) }), 0n);   // under water: 0, not negative
  const r = planCapital(capIn([p], { feeBalance: $(0.4) }), capPol());
  assert.deepEqual(r.rows, [{ portfolio: p.key, equity: $(70), free: $(30), held: 1, usable: true }]);
  assert.deepEqual(r.recycle, { portfolio: p.key, amount: $(0.4) });
  assert.deepEqual(r.alarms, []);
});

test("capital: ALARM when free takeover capital is below TAKEOVER_MIN_USD — a fee being recycled counts, a held slice is named", () => {
  const p = capPf(29.5);
  const low = planCapital(capIn([p]), capPol());
  assert.deepEqual(low.alarms.map((a) => [a.kind, a.portfolio]), [["capital", p.key]]);
  assert.match(low.alarms[0].detail, /\$29\.500000 of free capital .* < TAKEOVER_MIN_USD \$30\.000000/);
  assert.match(low.alarms[0].detail, /deposit USDC into it/);
  // the waiting fee lifts it over the floor: recycled, no alarm in between
  const cured = planCapital(capIn([p], { feeBalance: $(0.5) }), capPol());
  assert.deepEqual(cured.recycle, { portfolio: p.key, amount: $(0.5) }); assert.deepEqual(cured.alarms, []);
  // ... not enough of it: recycled AND alarmed, with the amount it will have
  const still = planCapital(capIn([p], { feeBalance: $(0.3) }), capPol());
  assert.deepEqual(still.recycle, { portfolio: p.key, amount: $(0.3) });
  assert.match(still.alarms[0].detail, /\$29\.800000 of free capital .*plus \$0\.300000 of fees being recycled/);
  // with RECYCLE=off the fee does not count
  assert.equal(planCapital(capIn([p], { feeBalance: $(0.5) }), capPol({ recycle: false })).alarms.length, 1);
  // exactly at the floor: no alarm; TAKEOVER_MIN_USD=0 never alarms
  assert.deepEqual(planCapital(capIn([capPf(30)]), capPol()).alarms, []);
  assert.deepEqual(planCapital(capIn([capPf(0)]), capPol({ takeoverMin: 0n })).alarms, []);
  // a held slice ties the capital up: the alarm says so
  const m = r5mkt(), holding = capPf(80, [leg(m, SIDE.SHORT, 3_000_000n)]);   // IM $60 of $80
  const h = planCapital(capIn([holding]), capPol());
  assert.equal(h.rows[0].free, $(20));
  assert.match(h.alarms[0].detail, /it holds a slice \(the unload frees its margin\)/);
  // low SOL and low capital are separate alarms
  assert.deepEqual(planCapital(capIn([p], { solLamports: 49_999_999n }), capPol()).alarms.map((a) => a.kind), ["sol", "capital"]);
});

test("capital: per-side portfolios — the fees go to the one with the least free capital, each has its own alarm", () => {
  const long = capPf(80), short = capPf(25);
  const r = planCapital(capIn([long, short], { feeBalance: $(2) }), capPol());
  assert.deepEqual(r.recycle, { portfolio: short.key, amount: $(2) });
  assert.deepEqual(r.alarms.map((a) => [a.kind, a.portfolio]), [["capital", short.key]]);
  assert.match(r.alarms[0].detail, /\$27\.000000 of free capital/);
  // a tie: the first one configured
  const a = capPf(80), b = capPf(80);
  assert.equal(planCapital(capIn([a, b], { feeBalance: $(2) }), capPol()).recycle!.portfolio, a.key);
});

test("capital: a takeover portfolio that is missing, on another dex or not the liquidator's is alarmed and never funded", () => {
  const good = capPf(80), foreign = capPf(10, [], { owner: key() }), otherDex = capPf(10, [], { dex: key() }), gone = key();
  const r = planCapital(capIn([foreign, otherDex, good], { feeBalance: $(3), configured: [foreign.key, otherDex.key, gone, good.key] }), capPol());
  assert.deepEqual(r.recycle, { portfolio: good.key, amount: $(3) });
  assert.deepEqual(r.alarms.map((x) => [x.kind, x.portfolio]), [["portfolio", foreign.key], ["portfolio", otherDex.key], ["portfolio", gone]]);
  assert.match(r.alarms[0].detail, /not by the liquidator key/); assert.match(r.alarms[1].detail, /on another dex/); assert.match(r.alarms[2].detail, /not a Portfolio account/);
  assert.deepEqual(r.rows.map((x) => x.usable), [false, false, true]);
  // only unusable ones: nothing is deposited anywhere, and no capital alarm about a portfolio that is not ours
  const none = planCapital(capIn([foreign], { feeBalance: $(3) }), capPol());
  assert.equal(none.recycle, null); assert.deepEqual(none.alarms.map((x) => x.kind), ["portfolio"]);
});

test("capital: TOPUP_FROM_FUNDER is off by default; on, it refills a low portfolio to the target within the funder's balance and the 24 h cap", () => {
  const p = capPf(12);
  const tp = (o: Partial<{ target: bigint; funderKeep: bigint; room: bigint }> = {}) => capPol({ topup: { target: $(80), funderKeep: 0n, room: $(100), ...o } });
  // off: alarm only, whatever the funder holds
  const off = planCapital(capIn([p], { funderBalance: $(500) }), capPol());
  assert.equal(off.topup, null); assert.deepEqual(off.alarms.map((a) => a.kind), ["capital"]);
  // on: to the target; the alarm still fires once (capital had to be pulled) and names the top-up
  const on = planCapital(capIn([p], { funderBalance: $(500) }), tp());
  assert.deepEqual(on.topup, { portfolio: p.key, amount: $(68) });
  assert.deepEqual(on.alarms.map((a) => a.kind), ["capital"]);
  assert.match(on.alarms[0].detail, /TOPUP_FROM_FUNDER deposits \$68\.000000 from the funder/);
  // the fee being recycled is counted first
  const both = planCapital(capIn([p], { funderBalance: $(500), feeBalance: $(3) }), tp());
  assert.deepEqual([both.recycle!.amount, both.topup!.amount], [$(3), $(65)]);
  // not below the floor: no top-up (the target is not chased while the capital is sufficient)
  assert.equal(planCapital(capIn([capPf(30)], { funderBalance: $(500) }), tp()).topup, null);
  assert.equal(planCapital(capIn([capPf(29)], { funderBalance: $(500), feeBalance: $(1) }), tp()).topup, null);
  // bounded by the funder's balance less FUNDER_KEEP_USD, and by what is left of the cap
  assert.equal(planCapital(capIn([p], { funderBalance: $(40) }), tp({ funderKeep: $(10) })).topup!.amount, $(30));
  assert.equal(planCapital(capIn([p], { funderBalance: $(500) }), tp({ room: $(20) })).topup!.amount, $(20));
  // nothing to give: a "funder" alarm next to the capital alarm, no top-up
  const broke = planCapital(capIn([p], { funderBalance: $(10) }), tp({ funderKeep: $(10) }));
  assert.equal(broke.topup, null); assert.deepEqual(broke.alarms.map((a) => a.kind), ["funder", "capital"]);
  assert.match(broke.alarms[0].detail, /the funder's token account holds \$10\.000000/);
  const capped = planCapital(capIn([p], { funderBalance: $(500) }), tp({ room: 0n }));
  assert.equal(capped.topup, null); assert.match(capped.alarms[0].detail, /the 24 h cap is used up/);
  assert.match(planCapital(capIn([p], { funderBalance: null }), tp()).alarms[0].detail, /token account was not found/);
  assert.match(planCapital(capIn([p], { funderBalance: $(500) }), tp({ target: $(10) })).alarms[0].detail, /its equity \$12\.000000 is already at TOPUP_TARGET_USD \$10\.000000/);
  // the target is an EQUITY target: a stuck slice (free $20 of equity $80) pulls nothing; one that also lost money is refilled by the loss only
  const m = r5mkt(), stuck = capPf(80, [leg(m, SIDE.SHORT, 3_000_000n)]), lost = capPf(72, [leg(m, SIDE.SHORT, 3_000_000n)]);
  const s1 = planCapital(capIn([stuck], { funderBalance: $(500) }), tp());
  assert.equal(s1.topup, null); assert.deepEqual(s1.alarms.map((a) => a.kind), ["funder", "capital"]);
  assert.deepEqual(planCapital(capIn([lost], { funderBalance: $(500) }), tp()).topup, { portfolio: lost.key, amount: $(8) });
});

test("capital: topupRoom counts only the top-ups of the last 24 h", () => {
  const now = 1_800_000_000_000, h = 3_600_000;
  assert.equal(topupRoom($(50), [], now), $(50));
  assert.equal(topupRoom($(50), [{ ms: now - 25 * h, amount: $(40) }, { ms: now - 23 * h, amount: $(20) }, { ms: now - h, amount: $(5) }], now), $(25));
  assert.equal(topupRoom($(50), [{ ms: now - h, amount: $(60) }], now), 0n);
  assert.equal(topupRoom($(50), [{ ms: now - 24 * h, amount: $(50) }], now), $(50));   // exactly 24 h old: out of the window
});

// ---------------------------------------------------------------- OUR OWN winners (policy.ownPortfolios)
test("own winners: a backed gain of OUR portfolio is refreshed (nothing fronted); a third party's winner never is", () => {
  const b = mkt({ marketId: 2n, realizedPool: $(50) });
  const ours = pfl($(20), [leg(b, SIDE.LONG, E6 / 10n)]), theirs = pfl($(20), [leg(b, SIDE.LONG, E6 / 10n)]);
  move(b, $(10));                                                             // each 0.1 long gains $1
  const evals = [ours, theirs].flatMap((p) => evaluatePortfolio(p, mapOf(b), SLOT));
  assert.deepEqual(planTick(evals, mapOf(b), POL).refreshes, []);        // rule (c): no winner on its own
  const plan = planTick(evals, mapOf(b), { ...POL, ownPortfolios: new Set([ours.key]) });
  assert.deepEqual(plan.refreshes.map((r) => [r.eval.portfolio, r.trigger, r.gain, r.fronted, r.loss]), [[ours.key, "own-backed", $(1), 0n, 0n]]);
  // below the minimum gain: not worth a transaction; excluded portfolios stay untouched
  assert.deepEqual(planTick(evals, mapOf(b), { ...POL, ownPortfolios: new Set([ours.key]), ownMinGain: $(2) }).refreshes, []);
  assert.deepEqual(planTick(evals, mapOf(b), { ...POL, ownPortfolios: new Set([ours.key]), exclude: new Set([ours.key]) }).refreshes, []);
});
test("own winners: an UNBACKED gain (insurance would front it) is refreshed only when a sibling leg of the same portfolio is near maintenance — then first", () => {
  const a = mkt({ marketId: 1n }), b = mkt({ marketId: 2n, realizedPool: 0n });  // B has nothing realized: a winner refresh fronts
  const p = pfl($(11.278), [leg(b, SIDE.LONG, E6 / 10n), leg(a, SIDE.SHORT)]);    // free 4.678; A short 1.0 (lock 6)
  const other = pfl($(50), [leg(a, SIDE.SHORT)]);                                 // a third-party loser on A
  move(b, $(10));                                                                 // our B long gains $1 (unbacked)
  const own = { ...POL, ownPortfolios: new Set([p.key]) };
  let evals = [p, other].flatMap((q) => evaluatePortfolio(q, mapOf(a, b), SLOT));
  const w = evals.find((e) => e.portfolio === p.key && e.market === b.key)!;
  assert.equal(w.refresh.fronted, $(1)); assert.equal(w.refresh.realized, $(1));
  // the A leg alone (no sibling touched): eq = free 4.678 + its lock 6 vs MM 6 — far above 1.3 x MM
  assert.deepEqual(evals.find((e) => e.portfolio === p.key && e.market === a.key)!.alone, { eq: $(10.678), mm: $(6) });
  assert.deepEqual(planTick(evals, mapOf(a, b), own).refreshes, []);       // healthy sibling: do not front
  move(a, $(4));                                                                  // the A short loses $4: eq 6.678 vs MM 6.24 (x 1.3 = 8.112)
  evals = [p, other].flatMap((q) => evaluatePortfolio(q, mapOf(a, b), SLOT));
  assert.deepEqual(evals.find((e) => e.portfolio === p.key && e.market === a.key)!.alone, { eq: $(6.678), mm: $(6.24) });
  const plan = planTick(evals, mapOf(a, b), own);
  assert.deepEqual(plan.refreshes.map((r) => [r.eval.portfolio, r.eval.market, r.trigger]), [[p.key, b.key, "own-near-mm"], [p.key, a.key, "loss"], [other.key, a.key, "loss"]]);
  assert.equal(plan.refreshes[0].fronted, $(1)); assert.equal(plan.liquidations.length, 0);
  // not held back by the per-tick cap, and a narrower band moves the trigger
  assert.equal(planTick(evals, mapOf(a, b), { ...own, maxRefreshesPerTick: 0 }).refreshes[0]?.trigger, "own-near-mm");
  assert.equal(planTick(evals, mapOf(a, b), { ...own, ownNearMmBps: 500n }).refreshes.some((r) => r.trigger === "own-near-mm"), false);
  // a gain below the minimum is not worth the (budget-exempt) transaction, however close the sibling is
  assert.equal(planTick(evals, mapOf(a, b), { ...own, ownMinGain: $(2) }).refreshes.some((r) => r.trigger === "own-near-mm"), false);
  // without the policy the same state leaves the winner alone (the existing behaviour)
  assert.deepEqual(planTick(evals, mapOf(a, b), POL).refreshes.map((r) => r.trigger), ["loss", "loss"]);
});
test("own winners: the sibling's gain is swept into the shared capital by the Liquidate bundle itself — a cross portfolio whose winner covers the loser is NOT liquidatable", () => {
  const a = mkt({ marketId: 1n }), b = mkt({ marketId: 2n, realizedPool: $(50) });
  const p = pfl($(13.2), [leg(b, SIDE.LONG), leg(a, SIDE.SHORT)]);               // free 1.2; both 1.0 (lock 6 each)
  move(a, $(5)); move(b, $(5));                                                   // both markets up 5 %: the short loses 5, the long gains 5
  const e = evaluateLeg(p, 1, mapOf(a, b), SLOT);
  // alone the A short is under water: 1.2 + 6 - 5 = 2.2 < MM 6.3 …
  assert.deepEqual(e.alone, { eq: $(2.2), mm: $(6.3) });
  // … but the bundle refreshes the B long first (its market trails the Liquidate): +5 of capital, 0.3 of it into B's
  // higher MM lock -> the A short has 1.2 + 5 - 0.3 - 5 + 6 = 6.9 >= MM 6.3: positionHealthy
  assert.deepEqual(e.siblings, [{ legIndex: 0, market: b.key, kind: "refresh" }]);
  assert.equal(e.liq.ok, false); assert.equal(e.liq.err, "positionHealthy");
  assert.equal(planTick([e], mapOf(a, b), { ...POL, takeover: true }).liquidations.length, 0);
});

// ---------------------------------------------------------------- dead legs on an ACTIVE market (6addc73: Liquidate 115 in both modes)
import { planDeadLegs, isDeadLeg, planWindDown } from "../../src/lean/liquidator.js";
/** market after a covered mode-0 liquidation of the WHOLE long side: oi 0 / 0, the shorts keep their rawBasis (adl 0) */
const deadMkt = (o: Partial<MktState> = {}) => mkt({ oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: E6, adlShort: 0n, activeLegs: 1n, buffer: $(50), ...o });
/** a short leg of `raw` with `usd` of PnL left unsettled from before its side died (< 0 = loss; exact for raw 1.0 / 0.5) */
const deadShort = (m: MktState, usd: number, raw = E6) => leg(m, SIDE.SHORT, raw, { entryK: m.kShort - (BigInt(Math.round(usd * 1e6)) * E6 / raw) * K5 });

test("dead leg: a bankrupt leg on a dead side of an ACTIVE market is NOT planned as a Liquidate (115 in both modes) — ClearDeadLeg is planned, the buffer pays", () => {
  const m = deadMkt(), p = pfl($(7), [deadShort(m, -20)]);
  assert.equal(isDeadLeg(m, p.legs[0]), true);
  for (const mode of [0, 1] as const) { const r = simLiquidate(cloneMkt(m), clonePfl(p), clonePfl(p).legs[0], SLOT, { mode }); assert.equal(r.ok, false); assert.equal(r.err, "adlHaircutActive"); }
  const evals = evaluatePortfolio(p, mapOf(m), SLOT), dec = decideLiquidation(evals[0], m, { ...POL, takeover: true });
  assert.deepEqual([dec.action, dec.reason], ["none", "dead-leg"]);
  const tick = planTick(evals, mapOf(m), { ...POL, takeover: true });
  assert.deepEqual([tick.liquidations.length, tick.skipped.length, tick.refreshes.length], [0, 0, 0]);   // bankrupt: not refreshable either
  const [d, ...rest] = planDeadLegs([p], mapOf(m), SLOT);
  assert.equal(rest.length, 0);
  assert.deepEqual([d.portfolio, d.legIndex, d.market, d.side, d.rawBasis, d.pnl, d.action, d.reason, d.bankrupt, d.siblings.length], [p.key, 0, m.key, SIDE.SHORT, E6, -$(20), "clear", "bankrupt", true, 0]);
  assert.deepEqual([d.close.settle.shortfall, d.close.settle.bufferPaid, d.close.settle.windDownTriggered, d.close.settle.fronted], [$(13), $(13), false, 0n]);
  // an EMPTY buffer: the clear is still planned (as a mode-0 liquidation would be) and says what it does to the market
  const e = planDeadLegs([p], mapOf(deadMkt({ key: m.key, buffer: 0n })), SLOT)[0];
  assert.deepEqual([e.action, e.reason, e.close.settle.windDownTriggered], ["clear", "bankrupt", true]);
  assert.equal(m.rawBasisShort, E6); assert.equal(p.legs[0].rawBasis, E6);   // pure: nothing was mutated
});
test("dead leg: the same leg on a LIVE side is liquidated as before and is no dead leg; in WINDDOWN the wind-down plan owns it", () => {
  const live = mkt({ buffer: $(50) }), p = pfl($(7), [deadShort(live, -20)]);
  assert.equal(isDeadLeg(live, p.legs[0]), false);
  const ev = evaluatePortfolio(p, mapOf(live), SLOT), dec = decideLiquidation(ev[0], live, { ...POL, takeover: true });
  assert.deepEqual([dec.action, dec.mode, dec.reason], ["liquidate", 0, "bankrupt"]);
  assert.equal(planTick(ev, mapOf(live), { ...POL, takeover: true }).liquidations.length, 1);
  assert.deepEqual(planDeadLegs([p], mapOf(live), SLOT), []);
  const wd = deadMkt({ status: STATUS.WINDDOWN }), q = pfl($(7), [deadShort(wd, -20)]);
  assert.equal(isDeadLeg(wd, q.legs[0]), false);
  assert.deepEqual(planDeadLegs([q], mapOf(wd), SLOT), []);
  const plan = planWindDown(wd, [q]);
  assert.deepEqual([plan.phase, plan.closes.length, plan.closes[0].badDebt], ["close", 1, $(13)]);
});
test("dead leg: anybody's solvent loser and settled leg are cleared; a winner whose gain insurance would FRONT is held until the pool backs it — our own portfolios too", () => {
  const m = deadMkt({ rawBasisShort: 2n * E6 });
  const loser = pfl($(30), [deadShort(m, -5)]), flat = pfl($(30), [deadShort(m, 0)]);
  const plan = planDeadLegs([flat, loser], mapOf(m), SLOT);
  assert.deepEqual(plan.map((d) => [d.portfolio, d.action, d.reason, d.bankrupt, d.close.settle.shortfall]), [[loser.key, "clear", "loser", false, 0n], [flat.key, "clear", "settled", false, 0n]]);
  // a winner: unbacked (realizedPool 0, insurance could front) -> held; backed by the pool -> cleared, nothing fronted
  const w = deadMkt(), winner = pfl($(30), [deadShort(w, 4)]);
  const held = planDeadLegs([winner], mapOf(w), SLOT)[0];
  assert.deepEqual([held.action, held.reason, held.siblings.length], ["hold", "would-front", 0]);
  assert.ok(held.close.settle.fronted > 0n);
  const backedM = deadMkt({ key: w.key, realizedPool: $(4) }), backed = planDeadLegs([winner], mapOf(backedM), SLOT)[0];
  assert.deepEqual([backed.action, backed.reason, backed.close.settle.fronted, backed.close.settle.realized], ["clear", "settled", 0n, $(4)]);
  // OUR OWN winner: the own-winner refresh (planTick) is what realizes a backed gain; the dead-leg plan has no own
  // exception (an unbacked own gain is held like anybody's — no sibling is near maintenance here)
  const ownPol = { ...POL, ownPortfolios: new Set([winner.key]) };
  assert.deepEqual(planTick(evaluatePortfolio(winner, mapOf(w), SLOT), mapOf(w), ownPol).refreshes, []);
  assert.deepEqual(planTick(evaluatePortfolio(winner, mapOf(backedM), SLOT), mapOf(backedM), ownPol).refreshes.map((r) => [r.trigger, r.gain, r.fronted]), [["own-backed", $(4), 0n]]);
});
test("dead leg: order (bankrupt, losers by loss, the rest) and the other legs of a bankrupt portfolio (refreshed first, only when the close leaves a shortfall)", () => {
  const m = deadMkt({ rawBasisShort: 3n * E6 }), other = mkt({ marketId: 2n });
  const sibling = () => leg(other, SIDE.LONG, E6 / 10n);
  const bankrupt = pfl($(7.6), [deadShort(m, -20), sibling()]), small = pfl($(30), [deadShort(m, -1)]), big = pfl($(30), [deadShort(m, -5), sibling()]);
  const plan = planDeadLegs([small, big, bankrupt], mapOf(m, other), SLOT);
  assert.deepEqual(plan.map((d) => [d.portfolio, d.reason]), [[bankrupt.key, "bankrupt"], [big.key, "loser"], [small.key, "loser"]]);
  // the bankrupt close is sent in the long form: its other leg refreshed first, that market trailing the op 13
  assert.deepEqual(plan[0].siblings, [{ legIndex: 1, market: other.key, kind: "refresh" }]);
  assert.ok(plan[0].close.settle.shortfall > 0n);
  // a solvent close does not need them (the program checks the siblings only after a shortfall): short form
  assert.deepEqual(plan[1].siblings, []);
  // a sibling on a market that is not loaded blocks a BANKRUPT clear (it would fail 122) — held, and said why
  const blocked = planDeadLegs([bankrupt], mapOf(m), SLOT)[0];
  assert.deepEqual([blocked.action, blocked.reason], ["hold", "siblings-blocked"]);
  assert.deepEqual(planDeadLegs([big], mapOf(m), SLOT).map((d) => [d.action, d.reason]), [["clear", "loser"]]);
  // the cross shape: bankrupt ALONE, but a winning sibling (backed by its market's pool) covers the loss. The op 13 must
  // still go out in the long form — alone it has a shortfall and the program would look for the sibling (122)
  const win = mkt({ marketId: 3n, realizedPool: $(30) }), cured = pfl($(7.6), [deadShort(m, -20), leg(win, SIDE.LONG, E6)]);
  move(win, $(30));                                                      // the 1.0 long sibling gains $30
  const c = planDeadLegs([cured], mapOf(m, win), SLOT)[0];
  assert.deepEqual([c.action, c.reason, c.bankrupt, c.close.settle.shortfall], ["clear", "loser", false, 0n]);
  assert.deepEqual(c.siblings, [{ legIndex: 1, market: win.key, kind: "refresh" }]);
});

// ---------------------------------------------------------------- issue #139.1: 1-atom dips of the victim's side
test("#139.1 slice sizing: a fee-rounding dip at the capital bound does not hide the slice one unit below it", () => {
  // the issue's numbers: $10 mark, IM 5% / MM 2.5% / fee 0.5%, minMm $1; a 41,000,001-unit leg with $6.25 locked
  const RAW = 41_000_001n;
  const mk = () => mkt({ markPrice: 10n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 50n, minMm: E6, oiLong: RAW, oiShort: RAW, rawBasisLong: RAW, rawBasisShort: RAW });
  const m = mk(), v = pfl(6_250_000n, [leg(m, SIDE.SHORT, RAW, { lockedMm: 6_250_000n })]);
  const at = (q: bigint) => simLiquidationBundle(v, 0, mapOf(m), SLOT, 1, q).liq;
  // the dip: 20,000,000 fails by one atom between two quantities that pass
  assert.deepEqual([at(20_000_001n).ok, at(20_000_000n).ok, at(19_999_999n).ok], [true, false, true]);
  const p = planTakeoverSlice(v, 0, mapOf(m), pfl(10_101_011n, []), SLOT, SL);
  assert.equal(p.qMax, 20_000_000n);
  assert.deepEqual([p.feasible, p.reason, p.reqQty], [true, "slice", 19_999_999n], p.detail);
  assert.ok(p.sim.liq.ok && p.credit.equity * 9_900n / 10_000n >= p.credit.totalIm);
  // a sweep of capitals around it: the planner's slice is the largest quantity at or below its capital bound that
  // both sides accept (checked one by one, 300 units down)
  let dips = 0;
  for (let cap = 10_090_000n; cap <= 10_110_000n; cap += 1_001n) {
    const lq = pfl(cap, []), pl = planTakeoverSlice(v, 0, mapOf(m), lq, SLOT, SL);
    let best = 0n;
    for (let q = pl.qMax; q > pl.qMax - 300n; q--) {
      const sim = simLiquidationBundle(v, 0, mapOf(m), SLOT, 1, q);
      if (!(sim.liq.ok && sim.liq.rawClose === q)) continue;
      const mk2 = sim.markets.get(m.key)!, c = simTakeoverCredit(mk2, clonePfl(lq), SIDE.SHORT, q, SLOT, new Map([[m.key, mk2]]));
      if (c.ok && (c.equity * 9_900n) / 10_000n >= c.totalIm) { best = q; break; }
    }
    if (best === 0n) continue;
    if (best < pl.qMax) dips++;
    assert.equal(pl.feasible ? pl.reqQty : 0n, best, `capital ${cap}: ${pl.reason} ${pl.reqQty} (qMax ${pl.qMax}) vs ${best}`);
  }
  assert.ok(dips >= 1, `the sweep crossed ${dips} dip(s)`);
});

import { simWindDownCloseLeg } from "../../src/lean/liquidator.js";
import { legCloseCapExact } from "../../src/lean/core-math.js";
test("op 13 on an ACTIVE market (a653dcf, #192): a cap-0 dust leg left by a partial ADL clears (oi kept, raw -= rawB, its locked MM back to capital); a cap >= 1 leg and the pre-#192 core refuse 118", () => {
  // after a partial ADL of the long side: oi 0.0025 units vs raw 1.0 (ratio 0.0025); a 300-atom long has cap floor(300 * 2500 / 1e6) = 0
  const OI = 2_500n, RAW = E6;
  const adlMkt = () => mkt({ oiLong: OI, rawBasisLong: RAW, adlLong: deriveAdl(OI, RAW), minMm: E6, buffer: $(50) });
  const m = adlMkt(), dust = leg(m, SIDE.LONG, 300n), p = pfl($(5), [dust]);
  assert.equal(legCloseCapExact(300n, OI, RAW), 0n);
  const lockedBefore = p.totalLockedMm, capBefore = p.capital;
  const r = simWindDownCloseLeg(m, p, p.legs[0], SLOT);
  assert.equal(r.ok, true, `dust clear: ${r.err}`);
  assert.deepEqual([m.oiLong, m.rawBasisLong, m.adlLong, m.oiShort, m.rawBasisShort], [OI, RAW - 300n, deriveAdl(OI, RAW - 300n), E6, E6], "oi kept, raw -= rawB, the other side untouched");
  assert.deepEqual([p.legs[0].side, p.legs[0].rawBasis, r.oiClosed], [SIDE.FLAT, 0n, 0n]);
  assert.equal(p.capital + p.totalLockedMm, capBefore + lockedBefore, "the owner's locked MM moves back to its capital, nothing else");
  assert.equal(p.totalLockedMm, 0n);
  // the round-14 core (pre192): oi != 0 -> 118
  const m14 = adlMkt(), p14 = pfl($(5), [leg(m14, SIDE.LONG, 300n)]);
  assert.deepEqual([simWindDownCloseLeg(m14, p14, p14.legs[0], SLOT, { pre192: true }).err, m14.rawBasisLong], ["nonzeroOi", RAW]);
  // negative controls on a653dcf: a 1000-raw leg (cap 2) and a large leg are refused 118, nothing moves
  for (const raw of [1_000n, 400_000n]) {
    const mc = adlMkt(), pc = pfl($(50), [leg(mc, SIDE.LONG, raw)]);
    assert.ok(legCloseCapExact(raw, OI, RAW) >= 1n);
    assert.deepEqual([simWindDownCloseLeg(mc, pc, pc.legs[0], SLOT).err, mc.rawBasisLong, pc.legs[0].rawBasis], ["nonzeroOi", RAW, raw]);
  }
  // an unreduced side (oi == raw: cap == rawB) is never dust
  const full = mkt(), pf = pfl($(5), [leg(full, SIDE.LONG, 1n)]);
  assert.equal(simWindDownCloseLeg(full, pf, pf.legs[0], SLOT).err, "nonzeroOi");
  // the keeper's dead-leg plan is unchanged: only legs of a side with oi == 0 are "dead"
  assert.equal(isDeadLeg(adlMkt(), dust), false);
});

// ---------------------------------------------------------------- issue #151
test("per-tick cap: legs the keeper cannot serve use no slot, so a smaller one it can serve is planned", () => {
  const m = mkt(), big = [1, 2, 3, 4].map((i) => pfl($(5), [leg(m, SIDE.LONG, E6, { entryK: m.kLong + BigInt(i) * E6 * K5 })])), small = pfl($(5), [leg(m, SIDE.LONG, E6)]);
  const evals = [...big, small].flatMap((p) => evaluatePortfolio(p, mapOf(m), SLOT));
  assert.equal(evals.filter((e) => e.liq.liquidatable).length, 5);
  const pol = { ...POL, takeover: true, maxLiquidationsPerTick: 4 }, keys = (xs: { eval: { portfolio: string } }[]) => xs.map((x) => x.eval.portfolio);
  const before = planTick(evals, mapOf(m), pol);
  assert.equal(before.liquidations.length, 4); assert.ok(!keys(before.liquidations).includes(small.key)); assert.equal(before.unserved.length, 0);
  const plan = planTick(evals, mapOf(m), pol, (x) => x.eval.portfolio === small.key);
  assert.deepEqual(keys(plan.liquidations), [small.key]);
  assert.deepEqual(new Set(keys(plan.unserved)), new Set(big.map((p) => p.key)));       // still reported, never dropped
  assert.equal(plan.skipped.filter((x) => x.decision.reason === "per-tick cap").length, 0);
  assert.equal(planTick(evals, mapOf(m), { ...pol, maxLiquidationsPerTick: 0 }, () => true).liquidations.length, 0);
});

// ---------------------------------------------------------------- issues #153, #154, #155
import { isDustLeg } from "../../src/lean/liquidator.js";
import { readFileSync } from "node:fs";
import ts from "typescript";
test("dust leg: a rest with close cap 0 is cleared in OUR portfolio only; one that can still be traded away is not", () => {
  const adl = (o: Partial<MktState> = {}) => mkt({ oiLong: 2_500n, oiShort: 2_500n, rawBasisLong: E6, rawBasisShort: 2_500n, adlLong: deriveAdl(2_500n, E6), ...o });
  const m = adl(), mk = (raw: bigint) => pfl($(5), [leg(m, SIDE.LONG, raw)]);
  const dust = mk(300n), tradable = mk(1_000n);
  assert.deepEqual([isDustLeg(m, dust.legs[0]), isDustLeg(m, tradable.legs[0]), isDeadLeg(m, dust.legs[0])], [true, false, false]);
  const plan = planDeadLegs([dust, tradable], mapOf(m), SLOT, new Set([dust.key, tradable.key]));
  assert.deepEqual(plan.map((d) => [d.portfolio, d.dust, d.action]), [[dust.key, true, "clear"]]);
  assert.deepEqual(planDeadLegs([dust], mapOf(m), SLOT, new Set([tradable.key])), []);   // a stranger's dust costs us no fee
  const wd = adl({ status: STATUS.WINDDOWN });
  assert.equal(isDustLeg(wd, leg(wd, SIDE.LONG, 300n)), false);                          // the wind-down plan owns it
  const dead = deadMkt(), p = pfl($(30), [deadShort(dead, 0)]);
  assert.deepEqual(planDeadLegs([p], mapOf(dead), SLOT, new Set([p.key])).map((d) => d.dust), [false]);
});
test("refresh cap: legs that are backing off use no slot, so a newer one is planned (losers, firewall legs and our own winners)", () => {
  const m = mkt(), loser = (i: number) => pfl($(50), [leg(m, SIDE.LONG, E6, { entryK: m.kLong + 2n * E6 * K5, lastRefreshSlot: SLOT - 1_000n + BigInt(i) })]);
  const old = [0, 1, 2].map(loser), alice = loser(500), evals = [...old, alice].flatMap((p) => evaluatePortfolio(p, mapOf(m), SLOT));
  const blocked = new Set(old.map((p) => p.key)), can = (e: { portfolio: string }) => !blocked.has(e.portfolio);
  for (const firewallBps of [0n, 1n]) {
    const pol = { ...POL, maxRefreshesPerTick: 3, refreshMinLoss: 1n, firewallBps };
    const keys = (c?: typeof can) => planTick(evals, mapOf(m), pol, () => true, c).refreshes.map((x) => x.eval.portfolio);
    assert.equal(keys().length, 3); assert.ok(!keys().includes(alice.key));
    assert.deepEqual(keys(can), [alice.key]);
  }
});
test("refresh budget: a used-up budget on one market does not stop the urgent refresh on the next one", async () => {
  const src = readFileSync(new URL("../../scripts/_lean-liquidator.ts", import.meta.url), "utf8");
  const a = src.indexOf("  async function doRefreshes("), b = src.indexOf("\n  }\n", a);
  assert.ok(a > 0 && b > a);
  const js = ts.transpile(src.slice(a, b + 4), { target: ts.ScriptTarget.ES2022 });
  const said: string[] = [], logs: string[] = [], none = () => "";
  const env: Record<string, unknown> = { isBlocked: () => false, refreshBatch: 1, sym: (k: string) => k, short: (k: string) => k, sideName: none, U: none, refreshAllowed: () => false,
    stats: { deferredBudget: 0 }, sayOnce: (k: string) => said.push(k), reserveFrac: 0.5, ledger: { line: none }, solUsd: 0, payer: null, log: (s: string) => logs.push(s) };
  const run = new Function(...Object.keys(env), `${js}; return doRefreshes;`)(...Object.values(env)) as (l: unknown[], s: unknown) => Promise<void>;
  const r = (market: string, portfolio: string, trigger: string) => ({ eval: { market, portfolio, legIndex: 0, side: SIDE.LONG, lastRefreshSlot: 0n }, trigger, loss: 1n });
  await run([r("BTC", "p1", "firewall"), r("BTC", "p2", "loss"), r("BTC", "p3", "loss"), r("ETH", "p4", "firewall")],
    { slot: 1n, markets: new Map([["BTC", { insFronted: 0n }], ["ETH", { insFronted: 0n }]]) });
  assert.deepEqual(logs.map((x) => x.match(/p\d/)![0]), ["p1", "p4"]);   // both urgent ones; the ordinary ones wait
  assert.deepEqual(said, ["budget:BTC"]);
});
