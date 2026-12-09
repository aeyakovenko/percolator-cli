/** Offline tests for the liquidator / refresher keeper math and selection (src/lean/liquidator.ts) against the program
 *  semantics of percolator-lean e3e534d (Program.lean: settleAndRefreshLeg :662-691, realizeWinnerPnl :535-580,
 *  handleLiquidate :1793-1990), plus a replay of the real devnet transactions recorded by scripts/_lean-liquidator-devnet.ts
 *  (tests/lean/fixtures/liquidator-devnet.json: account bytes before / after every keeper transaction). */
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import { ADL_ONE, K_ZERO, SIDE, STATUS, MAGIC, PORTFOLIO_SIZE, MARKET_SIZE, PflOff, LegOff, MktOff } from "../../src/lean/constants.js";
import {
  marginWithFloor, deriveAdl, proportionalOiForRaw, unsettledPnl, legNotional, simSettleLeg, simSyncLegMargins, simLiquidate, simLiquidationBundle, probeWouldPass,
  evaluateLeg, evaluatePortfolio, decideLiquidation, planTick, isNearBankrupt, marketNeedsRepay, marketState, portfolioState, portfolioLegFilters, portfolioDexFilters,
  cloneMkt, clonePfl, DEFAULT_LIQUIDATOR_POLICY, MKT_DEFICIT_MODE_OFF, LEG_BANKRUPT_MARK_OFF,
  type MktState, type PflState, type LegState, type LiquidatorPolicy, type LegEval,
} from "../../src/lean/liquidator.js";

const E6 = 1_000_000n;
const $ = (n: number) => BigInt(Math.round(n * 1e6));
const key = () => Keypair.generate().publicKey.toBase58();
const SLOT = 1_000_000n;

/** $100 market, im 10% / mm 6% / liqFee 0.5% / maxMove 1%, K at K_ZERO, 1.0 vs 1.0 open, insurance $50. */
function mkt(o: Partial<MktState> = {}): MktState {
  return {
    key: key(), marketId: 1n, status: STATUS.ACTIVE, markPrice: 100n * E6, lastOracleSlot: SLOT - 10n, maxStaleness: 9000n, lastRampSlot: 0n,
    imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, maxMoveBps: 100n, minMm: 0n, maxFrontBps: 2500n,
    realizedPool: 0n, insurance: $(50), insFronted: 0n, totalPosPnl: 0n,
    oiLong: E6, oiShort: E6, rawBasisLong: E6, rawBasisShort: E6, adlLong: ADL_ONE, adlShort: ADL_ONE, kLong: K_ZERO, kShort: K_ZERO, deficitMode: 0, ...o,
  };
}
/** Move the mark by `d` quote atoms per 1.0 (positive = up), like UpdateOracle on a market with adl = ONE. */
function move(m: MktState, d: bigint): MktState { m.markPrice += d; m.kLong += d; m.kShort -= d; return m; }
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

// ---------------------------------------------------------------- kernels
test("kernels: margin (double ceil + floor), adl, proportional OI, unsettled PnL rounding", () => {
  assert.equal(marginWithFloor(E6, 100n * E6, 600n, 0n), $(6));
  assert.equal(marginWithFloor(1n, 1_646_790_000n, 600n, 0n), 99n);          // ceil(ceil(1646.79) * 6%) = ceil(1647 * 0.06)
  assert.equal(marginWithFloor(1n, 100n * E6, 600n, 5_000n), 5_000n);         // minMm floor
  assert.equal(marginWithFloor(0n, 100n * E6, 600n, 5_000n), 0n);             // no position, no floor
  assert.equal(deriveAdl(5n, 0n), ADL_ONE); assert.equal(deriveAdl(7n, 5n), ADL_ONE); assert.equal(deriveAdl(99_999n, 100_000n), 999_990_000n);
  assert.equal(proportionalOiForRaw(10n, 100n, 100n), 10n); assert.equal(proportionalOiForRaw(1n, 3n, 10n), 1n); assert.equal(proportionalOiForRaw(5n, 0n, 10n), 0n);
  const m = mkt();
  const long = leg(m, SIDE.LONG, 3n), short = leg(m, SIDE.SHORT, 3n);
  move(m, 500_000n);                                                          // +$0.5: 3 units gain 1.5 atoms
  assert.equal(unsettledPnl(m, long), 1n);                                    // gain floors
  assert.equal(unsettledPnl(m, short), -2n);                                  // loss ceils
  assert.equal(legNotional(m, long), 302n);                                   // ceil(3 * 100.5)
});

// ---------------------------------------------------------------- settlement
test("loser refresh: posPnl, then free capital, then ONLY this leg's lockedMm; repays insFronted before realizedPool and stamps the ramp", () => {
  const m = mkt({ insFronted: $(0.3), insurance: $(49.7) });
  const l = leg(m, SIDE.SHORT, E6, { posPnl: $(0.1) }); m.totalPosPnl = $(0.1);
  const p = pfl($(10), [l]);                                                  // free 4, locked 6
  move(m, $(5));                                                              // loss $5
  const r = simSettleLeg(m, p, l, SLOT, false);
  assert.equal(r.ok, true); assert.equal(r.loss, $(5)); assert.equal(r.badDebt, 0n);
  assert.equal(l.posPnl, 0n); assert.equal(m.totalPosPnl, 0n);                // 0.1 burned first
  assert.equal(r.repaid, $(0.3)); assert.equal(m.insFronted, 0n); assert.equal(m.insurance, $(50));
  assert.equal(m.realizedPool, $(4.9 - 0.3));                                 // the rest of the 4.9 paid from capital goes to R
  assert.equal(r.rampStamped, true); assert.equal(m.lastRampSlot, SLOT);
  // capital + lock = 10 - 4.9 = 5.1; new MM at $105 = 6.3 -> everything is locked, free capital 0
  assert.equal(l.cachedMm, $(6.3)); assert.equal(p.capital + l.lockedMm, $(5.1)); assert.equal(p.capital, 0n); assert.equal(l.entryK, m.kShort); assert.equal(l.lastRefreshSlot, SLOT);
});
test("loser refresh with no front outstanding: pays realizedPool, no ramp stamp", () => {
  const m = mkt(); const l = leg(m, SIDE.SHORT); const p = pfl($(20), [l]);
  move(m, $(1));
  const r = simSettleLeg(m, p, l, SLOT, false);
  assert.equal(r.repaid, 0n); assert.equal(m.realizedPool, $(1)); assert.equal(r.rampStamped, false); assert.equal(m.lastRampSlot, 0n);
});
test("bankrupt loser: RefreshLeg reverts (state untouched); Liquidate's settle writes the front off, then latches deficitMode for the rest", () => {
  const m = mkt({ insFronted: $(1), insurance: $(49) }); const l = leg(m, SIDE.SHORT); const p = pfl($(10), [l]);
  move(m, $(12));
  const m0 = cloneMkt(m), p0 = clonePfl(p);
  const refused = simSettleLeg(m, p, l, SLOT, false);
  assert.equal(refused.ok, false); assert.equal(refused.badDebt, $(2));
  assert.deepEqual(m, m0); assert.deepEqual(p, p0);                           // nothing moved
  assert.equal(probeWouldPass(m, p, l), true);
  const r = simSettleLeg(m, p, l, SLOT, true);
  assert.equal(r.badDebt, $(2)); assert.equal(r.writtenOff, $(1)); assert.equal(r.shortfall, $(1)); assert.equal(m.deficitMode, 1);
  assert.equal(m.insFronted, 0n); assert.equal(m.insurance, $(49));          // the $1 front is gone for good; the $10 paid goes to R (front already cleared)
  assert.equal(m.realizedPool, $(10)); assert.equal(p.capital, 0n); assert.equal(l.lockedMm, 0n); assert.equal(m.lastRampSlot, SLOT);
});
test("bad debt fully covered by the front: program shortfall is 0, insurance takes the whole loss", () => {
  const m = mkt({ insFronted: $(12), insurance: $(38) }); const l = leg(m, SIDE.SHORT); const p = pfl($(10.58), [l]);
  move(m, $(12));
  const r = simSettleLeg(m, p, l, SLOT, true);
  assert.equal(r.badDebt, $(1.42)); assert.equal(r.writtenOff, $(1.42)); assert.equal(r.shortfall, 0n); assert.equal(m.deficitMode, 0);
  assert.equal(r.repaid, $(10.58)); assert.equal(m.insFronted, 0n); assert.equal(m.insurance, $(48.58));
});
test("winner refresh: paid from realizedPool when R >= P; FRONTED from insurance (capped by maxFrontBps) when R < P; never while ramping / adl != ONE / maxFrontBps 0", () => {
  const base = () => { const m = mkt(); const l = leg(m, SIDE.LONG); const p = pfl($(10), [l]); move(m, $(2)); return { m, l, p }; };
  { const { m, l, p } = base(); m.realizedPool = $(2);
    const r = simSettleLeg(m, p, l, SLOT, false);
    assert.equal(r.gain, $(2)); assert.equal(r.fronted, 0n); assert.equal(m.realizedPool, 0n); assert.equal(l.posPnl, 0n); assert.equal(p.capital + l.lockedMm, $(12)); }
  { const { m, l, p } = base();
    const r = simSettleLeg(m, p, l, SLOT, false);
    assert.equal(r.fronted, $(2)); assert.equal(m.insFronted, $(2)); assert.equal(m.insurance, $(48)); assert.equal(m.totalPosPnl, 0n); assert.equal(p.capital + l.lockedMm, $(12)); }
  { const { m, l, p } = base(); m.realizedPool = $(0.5);                      // R first, insurance for the rest
    const r = simSettleLeg(m, p, l, SLOT, false);
    assert.equal(r.fronted, $(1.5)); assert.equal(m.realizedPool, 0n); }
  { const { m, l, p } = base(); m.insurance = $(4);                           // cap 25% of 4 = 1 < 2: nothing is fronted
    const r = simSettleLeg(m, p, l, SLOT, false);
    assert.equal(r.fronted, 0n); assert.equal(l.posPnl, $(2)); assert.equal(m.totalPosPnl, $(2)); assert.equal(m.insurance, $(4)); }
  for (const tweak of [(m: MktState) => { m.lastRampSlot = SLOT - 150n; }, (m: MktState) => { m.adlShort = ADL_ONE - 1n; }, (m: MktState) => { m.maxFrontBps = 0n; }, (m: MktState) => { m.status = STATUS.WINDDOWN; }]) {
    const { m, l, p } = base(); tweak(m);
    const r = simSettleLeg(m, p, l, SLOT, false);
    assert.equal(r.fronted, 0n); assert.equal(l.posPnl, $(2));
  }
  { const { m, l, p } = base(); m.lastRampSlot = SLOT - 151n;                 // cooldown over
    assert.equal(simSettleLeg(m, p, l, SLOT, false).fronted, $(2)); }
  { const { m, l, p } = base(); m.deficitMode = 1; m.realizedPool = $(5);     // deficit escrow while any raw basis is open
    assert.equal(simSettleLeg(m, p, l, SLOT, false).realized, 0n); assert.equal(l.posPnl, $(2)); }
});
test("syncLegMargins: lock tops up from free capital, releases the excess, never creates capital", () => {
  const m = mkt(); const l = leg(m, SIDE.LONG, E6, { lockedMm: $(2) }); const p: PflState = { key: "p", owner: "o", dex: "d", capital: $(1), totalLockedMm: $(2), totalMm: $(6), totalIm: $(10), legs: [l] };
  simSyncLegMargins(m, p, l, SLOT);
  assert.equal(l.lockedMm, $(3)); assert.equal(p.capital, 0n); assert.equal(p.totalLockedMm, $(3));
  l.rawBasis = E6 / 2n; simSyncLegMargins(m, p, l, SLOT);
  assert.equal(l.lockedMm, $(3)); assert.equal(l.cachedMm, $(3)); l.rawBasis = E6 / 4n; simSyncLegMargins(m, p, l, SLOT);
  assert.equal(l.lockedMm, $(1.5)); assert.equal(p.capital, $(1.5)); assert.equal(p.totalMm, $(1.5));
});

// ---------------------------------------------------------------- liquidation
test("liquidate: healthy leg -> positionHealthy; stale oracle -> oracleStale; eq is capital + own lock + posPnl vs MM at the mark", () => {
  const m = mkt(); const l = leg(m, SIDE.SHORT); const p = pfl($(10.58), [l]);
  move(m, $(4));                                                              // eq 6.58 vs MM 6.24
  let r = simLiquidate(cloneMkt(m), clonePfl(p), { ...l }, SLOT);
  assert.equal(r.ok, false); assert.equal(r.err, "positionHealthy"); assert.equal(r.eq, $(6.58)); assert.equal(r.mm, $(6.24)); assert.equal(r.liquidatable, false);
  r = simLiquidate(cloneMkt(m), clonePfl(p), { ...l }, m.lastOracleSlot + 9001n);
  assert.equal(r.err, "oracleStale");
  assert.equal(simLiquidate({ ...m, status: STATUS.WINDDOWN }, clonePfl(p), { ...l }, SLOT).err, "invalidStatus");
});
test("liquidate fee = min(maxFee, max(deficit, maxFee / 4)) capped by capital + lock; bankrupt = maxFee capped by what is left (0)", () => {
  const run = (deposit: number, up: number) => { const m = mkt(); const l = leg(m, SIDE.SHORT); const p = pfl($(deposit), [l]); move(m, $(up)); const r = simLiquidate(m, p, l, SLOT); return { r, m, p, l }; };
  { const { r, p, l } = run(10.58, 4.6);                                      // eq 5.98, MM 6.276, deficit 0.296; maxFee 0.523 -> fee = deficit
    assert.equal(r.ok, true); assert.equal(r.deficit, $(0.296)); assert.equal(r.maxFee, $(0.523)); assert.equal(r.liqFee, $(0.296)); assert.equal(r.rawClose, E6);
    assert.equal(p.capital, $(5.98 - 0.296)); assert.equal(l.lockedMm, 0n); assert.equal(l.side, SIDE.FLAT); assert.equal(p.totalLockedMm, 0n); }
  { const { r } = run(10.58, 4.35);                                           // deficit 0.031 < floor 0.130437 (maxFee 0.52175 >> 2)
    assert.equal(r.deficit, $(0.031)); assert.equal(r.liqFee, 521_750n >> 2n); }
  { const { r } = run(10.58, 9);                                              // eq 1.58, deficit 4.96 > maxFee 0.545
    assert.equal(r.liqFee, $(0.545)); }
  { const { r } = run(10.58, 10.4);                                           // eq 0.18 < maxFee: capped by what the victim still has
    assert.equal(r.liqFee, $(0.18)); assert.equal(r.settle.badDebt, 0n); }
  { const { r, m } = run(10.58, 12);                                          // bankrupt, unfronted
    assert.equal(r.ok, true); assert.equal(r.settle.badDebt, $(1.42)); assert.equal(r.settle.shortfall, $(1.42)); assert.equal(r.liqFee, 0n); assert.equal(m.deficitMode, 1); assert.equal(r.eq, 0n); }
});
test("MODE 0 ALWAYS LEAVES adl != ADL_ONE on the opposite side (solvent or bankrupt, any size); mode 1 never touches oi / rawBasis / adl", () => {
  let seed = 12345; const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let i = 0; i < 300; i++) {
    const oi = BigInt(1 + rnd(5_000_000)), raw = BigInt(1 + rnd(Number(oi)));
    const m = mkt({ oiLong: oi, oiShort: oi, rawBasisLong: oi, rawBasisShort: oi });
    const side = rnd(2) ? SIDE.LONG : SIDE.SHORT;
    const l = leg(m, side, raw); const p = pfl(l.lockedMm + BigInt(rnd(1000)), [l]);
    move(m, side === SIDE.LONG ? -$(7 + rnd(8)) : $(7 + rnd(8)));             // 7..14 % against the leg: under-margined or bankrupt
    const m1 = cloneMkt(m), p1 = clonePfl(p);
    const r0 = simLiquidate(m, p, l, SLOT, { mode: 0 });
    assert.equal(r0.ok, true, `case ${i}`);
    const opp = side === SIDE.LONG ? r0.adlShortAfter : r0.adlLongAfter, own = side === SIDE.LONG ? r0.adlLongAfter : r0.adlShortAfter;
    assert.ok(opp < ADL_ONE, `case ${i}: opposite adl ${opp}`); assert.equal(own, ADL_ONE);
    assert.equal(m.oiLong, oi - raw); assert.equal(m.oiShort, oi - raw);
    const r1 = simLiquidate(m1, p1, p1.legs[0], SLOT, { mode: 1 });
    if (r1.settle.shortfall > 0n) { assert.equal(r1.ok, false); assert.equal(r1.err, "insufficientMargin"); }
    else { assert.equal(r1.ok, true); assert.equal(r1.adlLongAfter, ADL_ONE); assert.equal(r1.adlShortAfter, ADL_ONE); assert.equal(m1.oiLong, oi); assert.equal(m1.rawBasisShort, oi); assert.equal(r1.liqFee, r0.liqFee); }
  }
});
test("mainnet 2026-12-04 reproduction: 1-unit solvent dust leg liquidated in mode 0 -> rawBasis 99999/100000, adlShort 999990000", () => {
  const m = mkt({ markPrice: 1_646_790_000n, oiLong: 100_000n, oiShort: 100_000n, rawBasisLong: 100_000n, rawBasisShort: 100_000n, mmBps: 590n });
  const l = leg(m, SIDE.LONG, 1n); const p = pfl(96n, [l]);                 // eq 96 < MM 98 without any price move (bled by funding rounding)
  const r = simLiquidate(m, p, l, SLOT);
  assert.equal(r.ok, true); assert.equal(r.settle.shortfall, 0n);
  assert.deepEqual([m.oiLong, m.oiShort, m.rawBasisLong, m.rawBasisShort, m.adlLong, m.adlShort], [99_999n, 99_999n, 99_999n, 100_000n, ADL_ONE, 999_990_000n]);
});
test("partial liquidation (reqQty) must leave the rest margined (#107), a bankrupt leg is always closed in full", () => {
  const mk0 = () => { const m = mkt(); const l = leg(m, SIDE.SHORT); const p = pfl($(10.58), [l]); move(m, $(4.6)); return { m, l, p }; };
  { const { m, l, p } = mk0(); const r = simLiquidate(m, p, l, SLOT, { reqQty: E6 / 2n });
    assert.equal(r.ok, true); assert.equal(r.rawClose, E6 / 2n); assert.equal(l.rawBasis, E6 / 2n); assert.equal(l.side, SIDE.SHORT); assert.ok(p.capital + l.lockedMm >= l.cachedMm); }
  { const { m, l, p } = mk0(); assert.equal(simLiquidate(m, p, l, SLOT, { reqQty: 1n }).err, "invalidParams"); }   // 999999 left under-margined
  { const m = mkt(); const l = leg(m, SIDE.SHORT); const p = pfl($(10), [l]); move(m, $(12));
    assert.equal(simLiquidate(m, p, l, SLOT, { reqQty: 5n }).rawClose, E6); }
});

// ---------------------------------------------------------------- evaluation (multi-leg)
test("two-leg victim: the sibling's lockedMm is NOT counted, the sibling is refreshed first (winner credits the shared capital)", () => {
  const a = mkt({ marketId: 1n }), b = mkt({ marketId: 2n, realizedPool: $(50) });
  const la = leg(a, SIDE.SHORT), lb = leg(b, SIDE.LONG, E6 / 10n);            // A short 1.0 (lock 6), B long 0.1 (lock 0.6)
  const p = pfl($(11.278), [lb, la]);                                         // free 4.678
  move(a, $(4.7));
  let e = evaluateLeg(p, 1, mapOf(a, b), SLOT);
  assert.equal(e.liq.ok, true); assert.equal(e.liq.eq, $(4.678 + 6 - 4.7)); assert.equal(e.liq.mm, $(6.282));
  assert.deepEqual(e.siblings, [{ legIndex: 0, market: b.key, kind: "refresh" }]);
  assert.equal(e.refreshOk, true); assert.equal(e.pnl, -$(4.7));
  // the same victim with a WINNING sibling paid from B's pool: +$1 of shared capital makes the A leg healthy again
  move(b, $(10));                                                             // 0.1 long gains $1
  e = evaluateLeg(p, 1, mapOf(a, b), SLOT);
  assert.equal(e.liq.ok, false); assert.equal(e.liq.err, "positionHealthy");
  // B's new MM (0.66) takes 0.06 more of the free capital into B's own lock: eq = 4.678 + 1 - 0.06 + 6 - 4.7
  assert.equal(e.liq.eq, $(6.918));
  // and a sibling market that is not loaded blocks the bundle instead of silently mis-evaluating
  move(b, -$(10));
  e = evaluateLeg(p, 1, mapOf(a), SLOT);
  assert.match(e.blocked ?? "", /not loaded/);
  assert.equal(decideLiquidation(e, a, POL).action, "skip"); assert.equal(decideLiquidation(e, a, POL).reason, "blocked");
});
test("two bankrupt legs: the sibling is PROBED (RefreshLeg [10, 2]), last, and the bundle is not blocked", () => {
  const a = mkt({ marketId: 1n }), b = mkt({ marketId: 2n });
  const la = leg(a, SIDE.SHORT), lb = leg(b, SIDE.SHORT);
  const p = pfl($(12.5), [la, lb]);                                           // free 0.5
  move(a, $(12)); move(b, $(12));
  const e = evaluateLeg(p, 0, mapOf(a, b), SLOT);
  assert.deepEqual(e.siblings, [{ legIndex: 1, market: b.key, kind: "probe" }]);
  assert.equal(e.blocked, undefined); assert.equal(e.refreshOk, false);
  assert.equal(e.liq.ok, true); assert.equal(e.liq.settle.badDebt, $(12 - 6.5));
  const all = evaluatePortfolio(p, mapOf(a, b), SLOT);
  assert.equal(all.length, 2);
  const plan = planTick(all, mapOf(a, b), POL, SLOT);
  assert.equal(plan.liquidations.length, 1, "one liquidation per portfolio per tick");
  assert.equal(plan.atRisk, 2); assert.equal(plan.refreshes.length, 0);
  // post-state of the bundle: probed sibling untouched except for the mark, target flat
  const s = simLiquidationBundle(p, 0, mapOf(a, b), SLOT);
  assert.equal(s.portfolio.legs[1].bankruptMark, 1); assert.equal(s.portfolio.legs[1].entryK, lb.entryK); assert.equal(s.portfolio.legs[0].side, SIDE.FLAT);
});
test("evaluatePortfolio: only open legs on the target markets; inputs are never mutated", () => {
  const a = mkt({ marketId: 1n }), b = mkt({ marketId: 2n });
  const p = pfl($(30), [leg(a, SIDE.LONG), leg(b, SIDE.SHORT), leg(a, SIDE.FLAT, 0n, { market: key(), cachedMm: 0n, lockedMm: 0n })]);
  move(a, $(1));
  const a0 = cloneMkt(a), p0 = clonePfl(p);
  assert.equal(evaluatePortfolio(p, mapOf(a, b), SLOT).length, 2);
  assert.deepEqual(evaluatePortfolio(p, mapOf(a, b), SLOT, new Set([b.key])).map((e) => e.market), [b.key]);
  assert.deepEqual(a, a0); assert.deepEqual(p, p0);
});

// ---------------------------------------------------------------- policy
function victim(deposit: number, up: number, raw = E6, mo: Partial<MktState> = {}): { e: LegEval; m: MktState; p: PflState } {
  const m = mkt(mo); const l = leg(m, SIDE.SHORT, raw); const p = pfl($(deposit), [l]); move(m, $(up));
  return { e: evaluateLeg(p, 0, mapOf(m), SLOT), m, p };
}
test("policy: default liquidates under-margined legs above the dust threshold in mode 0; bankrupt always; healthy never", () => {
  let v = victim(10.58, 4.6);
  let d = decideLiquidation(v.e, v.m, POL);
  assert.deepEqual([d.action, d.mode, d.reason, d.bankrupt, d.nearBankrupt, d.dust], ["liquidate", 0, "under-margined", false, false, false]);
  assert.equal(v.e.breaksAdl, true);
  v = victim(10.58, 12);
  d = decideLiquidation(v.e, v.m, { ...POL, solventPolicy: "never", takeover: true });
  assert.deepEqual([d.action, d.mode, d.reason], ["liquidate", 0, "bankrupt"]);                 // bankrupt: mode 0 whatever the config
  v = victim(10.58, 2);
  assert.equal(decideLiquidation(v.e, v.m, POL).action, "none");
});
test("policy: solvent DUST is skipped; near-bankrupt dust and bankrupt dust are liquidated", () => {
  // 100 units = $0.01 notional; deposit 1098 atoms; +5% -> eq 598 < MM 630: solvent dust
  let v = victim(0.001098, 5, 100n);
  assert.equal(v.e.liq.eq, 598n); assert.equal(v.e.liq.mm, 630n); assert.equal(v.e.notional, 10_500n);
  let d = decideLiquidation(v.e, v.m, POL);
  assert.deepEqual([d.action, d.reason, d.dust, d.nearBankrupt], ["skip", "dust", true, false]);
  assert.equal(decideLiquidation(v.e, v.m, { ...POL, takeover: true }).action, "skip");          // dust is not taken over either
  assert.equal(decideLiquidation(v.e, v.m, { ...POL, dustNotional: 10_000n }).action, "liquidate");
  v = victim(0.001098, 9, 100n);                                              // eq 198 <= 2 x 1% x 10900 = 218
  d = decideLiquidation(v.e, v.m, POL);
  assert.deepEqual([d.action, d.reason, d.nearBankrupt], ["liquidate", "near-bankrupt", true]);
  assert.equal(isNearBankrupt(v.e, v.m, 1n), false);
  v = victim(0.001098, 12, 100n);
  assert.deepEqual([decideLiquidation(v.e, v.m, POL).action, decideLiquidation(v.e, v.m, POL).reason], ["liquidate", "bankrupt"]);
});
test("policy: SOLVENT_POLICY near-bankrupt / never hold a solvent mode-0 close back only on a market with insurance; takeover (mode 1) is always allowed", () => {
  const v = victim(10.58, 4.6);
  for (const sp of ["near-bankrupt", "never"] as const) {
    const d = decideLiquidation(v.e, v.m, { ...POL, solventPolicy: sp });
    assert.deepEqual([d.action, d.reason], ["skip", "policy"]);
    assert.match(d.detail, /adl/);
    assert.deepEqual([decideLiquidation(v.e, v.m, { ...POL, solventPolicy: sp, takeover: true }).action, decideLiquidation(v.e, v.m, { ...POL, solventPolicy: sp, takeover: true }).mode], ["liquidate", 1]);
    assert.equal(decideLiquidation(v.e, { ...v.m, insurance: 0n, insFronted: 0n }, { ...POL, solventPolicy: sp }).action, "liquidate");
  }
  const n = victim(10.58, 9);                                                 // eq 1.58 <= 2 x 1.09: near-bankrupt
  assert.deepEqual([decideLiquidation(n.e, n.m, { ...POL, solventPolicy: "near-bankrupt" }).action, decideLiquidation(n.e, n.m, { ...POL, solventPolicy: "near-bankrupt" }).reason], ["liquidate", "near-bankrupt"]);
  // "never" means never: a near-bankrupt SOLVENT leg is still held back in mode 0 (but taken over when mode 1 is available)
  assert.deepEqual([decideLiquidation(n.e, n.m, { ...POL, solventPolicy: "never" }).action, decideLiquidation(n.e, n.m, { ...POL, solventPolicy: "never" }).reason], ["skip", "policy"]);
  assert.deepEqual([decideLiquidation(n.e, n.m, { ...POL, solventPolicy: "never", takeover: true }).action, decideLiquidation(n.e, n.m, { ...POL, solventPolicy: "never", takeover: true }).mode], ["liquidate", 1]);
  assert.equal(decideLiquidation(n.e, { ...n.m, insurance: 0n, insFronted: 0n }, { ...POL, solventPolicy: "never" }).action, "liquidate");
  assert.equal(decideLiquidation(v.e, v.m, { ...POL, exclude: new Set([v.p.key]) }).reason, "excluded");
});
test("policy guard looks at the POST-state: a market that is ALREADY off ADL_ONE (mainnet r4 today) is still guarded", () => {
  // ETH r4 shape: oi 99999/99999, rawBasis 99999/100000, adlShort 999990000; the only long is under-margined
  const m = mkt({ oiLong: 99_999n, oiShort: 99_999n, rawBasisLong: 99_999n, rawBasisShort: 100_000n, adlShort: 999_990_000n, markPrice: 1_600n * E6 });
  const l = leg(m, SIDE.LONG, 99_999n); const p = pfl($(16.2), [l]);          // notional $159.9984, MM $9.599904
  move(m, -$(75));                                                            // -4.7%: loss 7.499925 -> eq 8.700075 < MM 9.149909
  const e = evaluateLeg(p, 0, mapOf(m), SLOT);
  assert.equal(e.liq.ok, true); assert.equal(e.liq.settle.badDebt, 0n); assert.equal(e.liq.eq, 8_700_075n); assert.equal(e.liq.mm, 9_149_909n);
  assert.deepEqual([e.liq.adlLongAfter, e.liq.adlShortAfter], [ADL_ONE, 0n]); // the whole short side is deleveraged: oi 0 vs rawBasis 100000
  assert.equal(e.breaksAdl, true);                                            // although adlLong was and stays ADL_ONE and adlShort was already off
  for (const sp of ["near-bankrupt", "never"] as const) assert.deepEqual([decideLiquidation(e, m, { ...POL, solventPolicy: sp }).action, decideLiquidation(e, m, { ...POL, solventPolicy: sp }).reason], ["skip", "policy"]);
  assert.equal(decideLiquidation(e, m, POL).action, "liquidate");
  assert.equal(decideLiquidation(e, m, { ...POL, solventPolicy: "never", takeover: true }).mode, 1);
});
test("haircut side (adl 0.5): effective quantity, loss per raw unit, margin, and the proportional (unequal) OI branch of mode 0", () => {
  // long side: oi 2.0 for rawBasis 4.0 (adl 0.5); short side 2.0 / 2.0. A long leg of raw 2.0 is 1.0 effective.
  const m = mkt({ oiLong: 2n * E6, oiShort: 2n * E6, rawBasisLong: 4n * E6, rawBasisShort: 2n * E6, adlLong: ADL_ONE / 2n });
  const l = leg(m, SIDE.LONG, 2n * E6, { cachedMm: $(6), cachedIm: $(10), lockedMm: $(6) });
  const p = pfl($(10.88), [l]);
  assert.equal(legNotional(m, l), $(100));
  // a $5.6 drop: the losing haircut side pays ceil(oi * diff / rawBasis) = 2.8 per raw unit -> 5.6 on raw 2.0
  m.markPrice -= $(5.6); m.kLong -= $(2.8); m.kShort += $(5.6);
  assert.equal(unsettledPnl(m, l), -$(5.6));
  const r = simLiquidate(m, p, l, SLOT);
  assert.equal(r.ok, true); assert.equal(r.eq, $(5.28)); assert.equal(r.mm, $(5.664)); assert.equal(r.notional, $(94.4)); assert.equal(r.liqFee, $(0.384));
  // raw 2.0 closed = ceil(2.0 * 2.0 / 4.0) = 1.0 of open interest, off BOTH sides
  assert.deepEqual([m.oiLong, m.oiShort, m.rawBasisLong, m.rawBasisShort, r.adlLongAfter, r.adlShortAfter], [E6, E6, 2n * E6, 2n * E6, ADL_ONE / 2n, ADL_ONE / 2n]);
});
test("policy: a bankrupt leg on a market whose oracle is stale is reported (skip: oracle-stale), not dropped", () => {
  const m = mkt(); const l = leg(m, SIDE.SHORT); const p = pfl($(10), [l]); move(m, $(12)); m.lastOracleSlot = SLOT - 9001n;
  const e = evaluateLeg(p, 0, mapOf(m), SLOT);
  const d = decideLiquidation(e, m, POL);
  assert.deepEqual([d.action, d.reason], ["skip", "oracle-stale"]);
  assert.equal(planTick([e], mapOf(m), POL, SLOT).atRisk, 1);
});

// ---------------------------------------------------------------- selection
test("planTick liquidations: bankrupt first, then largest deficit; capped per tick; the rest reported as deferred", () => {
  const m = mkt({ oiLong: 10n * E6, oiShort: 10n * E6, rawBasisLong: 10n * E6, rawBasisShort: 10n * E6 });
  const mkV = (deposit: number) => { const l = leg({ ...m, kShort: K_ZERO, markPrice: 100n * E6 } as MktState, SIDE.SHORT); return pfl($(deposit), [l]); };
  const small = mkV(10.58), big = mkV(10.2), bust = mkV(4), fine = mkV(40);
  move(m, $(4.6));                                                            // deficits: small 0.296, big 0.676, bust: bankrupt? 4 - 4.6 < 0 -> bad debt 0.6
  const evals = [small, big, bust, fine].flatMap((p) => evaluatePortfolio(p, mapOf(m), SLOT));
  const plan = planTick(evals, mapOf(m), POL, SLOT);
  assert.deepEqual(plan.liquidations.map((x) => x.eval.portfolio), [bust.key, big.key, small.key]);
  assert.equal(plan.liquidations[0].decision.reason, "bankrupt"); assert.equal(plan.atRisk, 3); assert.equal(plan.legs, 4);
  const capped = planTick(evals, mapOf(m), { ...POL, maxLiquidationsPerTick: 1 }, SLOT);
  assert.deepEqual(capped.liquidations.map((x) => x.eval.portfolio), [bust.key]);
  assert.deepEqual(capped.skipped.map((x) => x.decision.reason), ["per-tick cap", "per-tick cap"]);
});
test("planTick refreshes: losers only, never winners, loss threshold, oldest first, per-tick cap", () => {
  const m = mkt({ oiLong: 10n * E6, oiShort: 10n * E6, rawBasisLong: 10n * E6, rawBasisShort: 10n * E6, realizedPool: $(100), totalPosPnl: 0n });
  const win = pfl($(50), [leg(m, SIDE.LONG, 3n * E6)]);
  const l1 = pfl($(50), [leg(m, SIDE.SHORT, E6, { lastRefreshSlot: 500n })]);
  const l2 = pfl($(50), [leg(m, SIDE.SHORT, E6, { lastRefreshSlot: 100n })]);
  const tiny = pfl($(50), [leg(m, SIDE.SHORT, E6 / 10n, { lastRefreshSlot: 1n })]);   // loss 0.04 < 0.25
  move(m, $(0.4));
  const evals = [win, l1, l2, tiny].flatMap((p) => evaluatePortfolio(p, mapOf(m), SLOT));
  let plan = planTick(evals, mapOf(m), POL, SLOT);
  assert.deepEqual(plan.refreshes.map((r) => [r.eval.portfolio, r.trigger, r.loss]), [[l2.key, "loss", $(0.4)], [l1.key, "loss", $(0.4)]]);
  assert.equal(plan.liquidations.length, 0); assert.deepEqual(plan.repayMarkets, []);
  plan = planTick(evals, mapOf(m), { ...POL, maxRefreshesPerTick: 1 }, SLOT);
  assert.deepEqual(plan.refreshes.map((r) => r.eval.portfolio), [l2.key]);
  plan = planTick(evals, mapOf(m), { ...POL, exclude: new Set([l2.key]) }, SLOT);
  assert.deepEqual(plan.refreshes.map((r) => r.eval.portfolio), [l1.key]);
});
test("planTick repay trigger: insFronted > 0 lowers the threshold, stops once the front is covered, then cools down", () => {
  const m = mkt({ oiLong: 10n * E6, oiShort: 10n * E6, rawBasisLong: 10n * E6, rawBasisShort: 10n * E6 });
  const ls = [300n, 100n, 200n].map((s) => pfl($(50), [leg(m, SIDE.SHORT, E6, { lastRefreshSlot: s })]));
  const dust = pfl($(1), [leg(m, SIDE.SHORT, 100n, { lastRefreshSlot: 1n })]);
  move(m, $(0.1));                                                            // each 1.0 short lost $0.10 (< 0.25), the dust 10 atoms
  m.insFronted = $(0.15); m.insurance = $(49.85);
  assert.equal(marketNeedsRepay(m), true);
  const evals = [...ls, dust].flatMap((p) => evaluatePortfolio(p, mapOf(m), SLOT));
  let plan = planTick(evals, mapOf(m), POL, SLOT);
  assert.deepEqual(plan.refreshes.map((r) => [r.eval.portfolio, r.trigger]), [[ls[1].key, "repay"], [ls[2].key, "repay"]]);   // 0.10 + 0.10 covers 0.15: the third waits
  assert.deepEqual(plan.repayMarkets, [m.key]);
  assert.equal(plan.refreshes[0].eval.refresh.repaid, $(0.1));
  // cooldown: nothing for repayCooldownSlots after the burst, then again
  plan = planTick(evals, mapOf(m), POL, SLOT + 10n, new Map([[m.key, SLOT]]));
  assert.equal(plan.refreshes.length, 0); assert.deepEqual(plan.coolingDown, [m.key]);
  plan = planTick(evals, mapOf(m), POL, SLOT + 750n, new Map([[m.key, SLOT]]));
  assert.equal(plan.refreshes.length, 2);
  // v2 @ 1ec11db: a repay does not stamp the ramp there (caps.frontLoss "atResolve") -> no cooldown, the losers go out at once
  const mv: MktState = { ...m, abi: "v2", kLong: K_ZERO + (m.kLong - K_ZERO) * 10_000n, kShort: K_ZERO - (K_ZERO - m.kShort) * 10_000n };   // d6d9c11: the same price move is 10,000x in K
  plan = planTick([...ls, dust].flatMap((p) => evaluatePortfolio(p, mapOf(mv), SLOT)), mapOf(mv), POL, SLOT + 10n, new Map([[mv.key, SLOT]]));
  assert.equal(plan.refreshes.length, 2); assert.deepEqual(plan.coolingDown, []); assert.equal(plan.refreshes[0].eval.refresh.rampStamped, false);
  // realizedPool < totalPosPnl without a front: repay trigger, but no ramp stamp -> not a "repay market", no cooldown
  m.insFronted = 0n; m.insurance = $(50); m.totalPosPnl = $(0.3);
  const ev2 = [...ls, dust].flatMap((p) => evaluatePortfolio(p, mapOf(m), SLOT));
  plan = planTick(ev2, mapOf(m), POL, SLOT + 10n, new Map([[m.key, SLOT]]));
  assert.equal(plan.refreshes.length, 3); assert.deepEqual(plan.repayMarkets, []);
  // nothing fronted, pool funded: 0.10 losses are below the plain threshold
  m.totalPosPnl = 0n;
  assert.equal(planTick([...ls, dust].flatMap((p) => evaluatePortfolio(p, mapOf(m), SLOT)), mapOf(m), POL, SLOT).refreshes.length, 0);
});
test("planTick: a leg being liquidated (or any leg of that portfolio) and a leg whose refresh would revert are never in the refresh list", () => {
  const m = mkt({ oiLong: 10n * E6, oiShort: 10n * E6, rawBasisLong: 10n * E6, rawBasisShort: 10n * E6 });
  const under = pfl($(10.58), [leg(m, SIDE.SHORT)]), bust = pfl($(4), [leg(m, SIDE.SHORT)]), okp = pfl($(50), [leg(m, SIDE.SHORT)]);
  move(m, $(4.6));
  const evals = [under, bust, okp].flatMap((p) => evaluatePortfolio(p, mapOf(m), SLOT));
  const plan = planTick(evals, mapOf(m), { ...POL, solventPolicy: "never" }, SLOT);
  assert.deepEqual(plan.liquidations.map((x) => x.eval.portfolio), [bust.key]);
  // `under` is skipped by policy but still a solvent loser: it IS refreshed (settling its loss is exactly what protects the pool)
  assert.deepEqual(plan.refreshes.map((r) => r.eval.portfolio).sort(), [under.key, okp.key].sort());
  assert.deepEqual(plan.skipped.map((x) => x.decision.reason), ["policy"]);
});

// ---------------------------------------------------------------- discovery filters + raw parsing
test("discovery filters: portfolio magic + leg-slot market key at 144 + slot x 104 + 16; dex fallback at 24", () => {
  const mk = Keypair.generate().publicKey, dx = Keypair.generate().publicKey;
  const f = portfolioLegFilters(mk, 3) as any[];
  assert.deepEqual(f[0], { dataSize: 976 });
  assert.equal(f[1].memcmp.offset, 0); assert.equal(f[2].memcmp.offset, 144 + 3 * 104 + 16); assert.equal(f[2].memcmp.bytes, mk.toBase58());
  assert.equal((portfolioDexFilters(dx) as any[])[2].memcmp.offset, 24);
  assert.throws(() => portfolioLegFilters(mk, 8), RangeError);
  // the magic filter matches a real portfolio buffer's first 4 bytes
  const b = Buffer.alloc(PORTFOLIO_SIZE); b.writeUInt32LE(MAGIC.PORTFOLIO, 0);
  const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n; for (const c of f[1].memcmp.bytes as string) n = n * 58n + BigInt(B58.indexOf(c));
  assert.equal(n, BigInt(b.readUInt32BE(0)));
});
test("marketState / portfolioState read deficitMode (Market byte 5) and bankruptMark (leg byte 2)", () => {
  const mb = Buffer.alloc(MARKET_SIZE); mb.writeUInt32LE(MAGIC.MARKET, 0); mb.writeUInt8(1, MKT_DEFICIT_MODE_OFF); mb.writeUInt16LE(2500, MktOff.maxFrontBps);
  mb.writeBigUInt64LE(77n, MktOff.insFronted);
  const ms = marketState(Keypair.generate().publicKey, mb);
  assert.equal(ms.deficitMode, 1); assert.equal(ms.maxFrontBps, 2500n); assert.equal(ms.insFronted, 77n);
  const pb = Buffer.alloc(PORTFOLIO_SIZE); pb.writeUInt32LE(MAGIC.PORTFOLIO, 0);
  const o = PflOff.headerSize + 2 * PflOff.legStride;
  pb.writeUInt8(1, o + LegOff.active); pb.writeUInt8(SIDE.SHORT, o + LegOff.side); pb.writeUInt8(1, o + LEG_BANKRUPT_MARK_OFF); pb.writeBigUInt64LE(5n, o + LegOff.rawBasis);
  const mkKey = Keypair.generate().publicKey; mkKey.toBuffer().copy(pb, o + LegOff.market);
  const ps = portfolioState(Keypair.generate().publicKey, pb);
  assert.equal(ps.legs.length, 1); assert.deepEqual([ps.legs[0].index, ps.legs[0].bankruptMark, ps.legs[0].market, ps.legs[0].rawBasis], [2, 1, mkKey.toBase58(), 5n]);
});

// ---------------------------------------------------------------- replay of real devnet transactions
const FIX = new URL("./fixtures/liquidator-devnet.json", import.meta.url);
const fixture: { cases: any[]; core: string; program: string } | null = fs.existsSync(FIX) ? JSON.parse(fs.readFileSync(FIX, "utf8")) : null;
const MKT_FIELDS = ["markPrice", "lastRampSlot", "realizedPool", "insurance", "insFronted", "totalPosPnl", "oiLong", "oiShort", "rawBasisLong", "rawBasisShort", "adlLong", "adlShort", "kLong", "kShort", "deficitMode"] as const;
const pick = (m: MktState) => Object.fromEntries(MKT_FIELDS.map((f) => [f, m[f]]));
const pflView = (p: PflState) => ({ capital: p.capital, totalLockedMm: p.totalLockedMm, totalMm: p.totalMm, totalIm: p.totalIm,
  legs: p.legs.map((l) => ({ index: l.index, side: l.side, rawBasis: l.rawBasis, entryK: l.entryK, posPnl: l.posPnl, cachedMm: l.cachedMm, cachedIm: l.cachedIm, lastRefreshSlot: l.lastRefreshSlot, lockedMm: l.lockedMm, bankruptMark: l.bankruptMark })) });
test("devnet replay: the simulation reproduces the on-chain post-state of every keeper transaction bit for bit", { skip: fixture ? false : "no fixture recorded" }, () => {
  assert.ok(fixture!.cases.length >= 9, "fixture holds the refresh, mode-0 (solvent, bankrupt-fronted, bankrupt two-leg, bankrupt + probe), mode-1 and haircut-side cases");
  const preAdl = (c: any) => { const m = marketState(new PublicKey(c.pre.market.key), Buffer.from(c.pre.market.data, "base64")); return m.adlLong !== ADL_ONE || m.adlShort !== ADL_ONE; };
  assert.ok(fixture!.cases.some((c) => c.kind === "liquidate" && preAdl(c)) && fixture!.cases.some((c) => c.kind === "refresh" && preAdl(c)), "pre-states with adl != ADL_ONE are covered (liquidation and refresh)");
  assert.ok(fixture!.cases.some((c) => c.kind === "refresh") && fixture!.cases.some((c) => c.mode === 1) && fixture!.cases.some((c) => /probe/.test(c.name)));
  for (const c of fixture!.cases) {
    const buf = (x: { data: string }) => Buffer.from(x.data, "base64");
    const slot = BigInt(c.slot);
    const preM = marketState(new PublicKey(c.pre.market.key), buf(c.pre.market)), preP = portfolioState(new PublicKey(c.pre.portfolio.key), buf(c.pre.portfolio));
    const postM = marketState(new PublicKey(c.post.market.key), buf(c.post.market)), postP = portfolioState(new PublicKey(c.post.portfolio.key), buf(c.post.portfolio));
    const markets = new Map([[preM.key, preM]]);
    if (c.pre.sibling) markets.set(c.pre.sibling.key, marketState(new PublicKey(c.pre.sibling.key), buf(c.pre.sibling)));
    if (c.kind === "refresh") {
      const m = cloneMkt(preM), p = clonePfl(preP);
      const r = simSettleLeg(m, p, p.legs.find((l) => l.index === c.legIndex)!, slot, false);
      assert.equal(r.ok, true, c.name);
      assert.deepEqual(pick(m), pick(postM), `${c.name}: market`);
      assert.deepEqual(pflView(p), pflView(postP), `${c.name}: portfolio`);
      // and the keeper's own evaluation of that leg predicted exactly this settlement
      const e = evaluateLeg(preP, c.legIndex, markets, slot);
      assert.equal(e.refresh.repaid, preM.insFronted - postM.insFronted, `${c.name}: repaid`);
      continue;
    }
    const s = simLiquidationBundle(preP, c.legIndex, markets, slot, c.mode);
    assert.equal(s.liq.ok, true, c.name); assert.equal(s.blocked, undefined, c.name);
    assert.deepEqual({ rawClose: s.liq.rawClose.toString(), liqFee: s.liq.liqFee.toString(), shortfall: s.liq.settle.shortfall.toString() }, c.event, `${c.name}: liquidate event`);
    assert.deepEqual(pick(s.markets.get(preM.key)!), pick(postM), `${c.name}: market`);
    // a flat leg freed by freeLegIfEmpty disappears from the account: compare the legs that are still there
    const sim = pflView(s.portfolio), real = pflView(postP);
    sim.legs = sim.legs.filter((l) => real.legs.some((r) => r.index === l.index));
    assert.deepEqual(sim, real, `${c.name}: portfolio`);
    if (c.pre.sibling) assert.deepEqual(pick(s.markets.get(c.pre.sibling.key)!), pick(marketState(new PublicKey(c.post.sibling.key), buf(c.post.sibling))), `${c.name}: sibling market`);
  }
});

// ---------------------------------------------------------------- partial ("slow") takeovers: slices + unload (dcf6996)
// Round-5 layout: IM 2000 / MM 1000 / liqFee 50 / maxMove 5, minMm $1; a 2x short of a $694.20 portfolio opened at $100.
import { simTakeoverCredit, planTakeoverSlice, planUnload, sliceReachBps } from "../../src/lean/liquidator.js";
const K5 = 10_000n;   // K_SCALE of v2 @ d6d9c11+
const R5_QTY = 13_884_000n;   // 13.884 units at $100 = $1,388.40 notional = 2 x $694.20
function r5mkt(o: Partial<MktState> = {}): MktState {
  return mkt({ abi: "v2", imBps: 2000n, mmBps: 1000n, liqFeeBps: 50n, maxMoveBps: 5n, minMm: E6, maxFrontBps: 5000n, insurance: $(694.2), buffer: $(694.2), cumFronted: 0n, cumRepaid: 0n, cumBadDebtPaid: 0n,
    oiLong: R5_QTY, oiShort: R5_QTY, rawBasisLong: R5_QTY, rawBasisShort: R5_QTY, activeLegs: 2n, windDownSlot: 0n, exitWindow: 10n, ...o });
}
/** mark += bps of the CURRENT mark (v2: K moves by the price delta x K_SCALE) */
function r5move(m: MktState, bps: number): MktState { const d = (m.markPrice * BigInt(Math.round(bps * 100))) / 1_000_000n; m.markPrice += d; m.kLong += d * K5; m.kShort -= d * K5; return m; }
const r5victim = (m: MktState) => pfl($(694.2), [leg(m, SIDE.SHORT, R5_QTY)]);
const liqPf = (usd: number) => pfl($(usd), []);
const SL = { slice: true, safetyBps: 100n };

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
  // fee: on the CLOSED notional only. 06b4f17: FLAT, the full liqFeeBps of it (dcf6996: between a quarter and all of it)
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
  const plan = planTick(evals, mapOf(m, other), POL, SLOT);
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
const m133 = (oi: bigint, raw: bigint, abi: "v2" | "r4" = "v2") => r5mkt({ abi, oiLong: oi, rawBasisLong: raw, adlLong: c133.adl(oi, raw), oiShort: oi, rawBasisShort: oi });

test("#133.1 unload sizing on a v2 haircut side: the leg's close cap flattens it (mode 1 and the mode-4 hand-off); the effective quantity through the adl factor is refused with 103 or plans nothing; r4 unchanged", () => {
  // the issue's example: the only long leg (raw 300) of a side at oi 100 / raw 300
  const m = m133(100n, 300n), l = { side: SIDE.LONG, rawBasis: 300n };
  assert.deepEqual([legEffQty(m, l), legClosableQty(m, l), unloadOwnQty(m, l)], [99n, 100n, 100n]);
  assert.equal(c133.mode1(100n, 300n, 300n, 99n), 103); assert.equal(c133.handOff(100n, 300n, 300n, 99n), 103);     // what the keeper sent before
  assert.equal(c133.mode1(100n, 300n, 300n, 100n), 0n); assert.deepEqual(c133.mode4(100n, 300n, 300n, 100n), { rest: 0n, opened: 0n });
  // a leg whose effective quantity is 0 while one unit can be closed: nothing was planned (and nothing reported) before
  const dust = { side: SIDE.LONG, rawBasis: 3n }, md = m133(1n, 3n);
  assert.deepEqual([legEffQty(md, dust), unloadOwnQty(md, dust)], [0n, 1n]);
  const base = { side: SIDE.LONG, lpSide: SIDE.FLAT, lpQty: 0n, maxFillQty: 1_000n, maxInvQty: 1_000n, markPrice: 100n * E6, slippageBps: 100n, maxFills: 8 };
  assert.deepEqual(planUnload({ ...base, qty: legEffQty(md, dust) }).fills, []);
  assert.deepEqual(planUnload({ ...base, qty: unloadOwnQty(md, dust) }).fills.map((f) => [f.mode, f.qty]), [[4, 1n]]);
  assert.deepEqual(c133.mode4(1n, 3n, 3n, 1n), { rest: 0n, opened: 0n });
  // r4 (and a market without an abi tag) keeps the effective quantity and every planned fill; no haircut: nothing changes on v2 either
  assert.equal(unloadOwnQty(m133(100n, 300n, "r4"), l), 99n); assert.equal(unloadOwnQty({ ...m, abi: undefined }, l), 99n);
  assert.equal(unloadFillsPerTick(m133(100n, 300n, "r4"), SIDE.LONG, SIDE.FLAT, 8), 8);
  const flat = r5mkt(), fl = { side: SIDE.SHORT, rawBasis: 12_345n };
  assert.deepEqual([unloadOwnQty(flat, fl), legEffQty(flat, fl), unloadFillsPerTick(flat, SIDE.SHORT, SIDE.LONG, 8), sideHasHaircut(flat, SIDE.SHORT)], [12_345n, 12_345n, 8, false]);
  // one fill per tick when OUR side has a haircut, or the LP's side when it holds the opposite leg (a mode-1 close burns its raw basis too)
  assert.deepEqual([unloadFillsPerTick(m, SIDE.LONG, SIDE.FLAT, 8), unloadFillsPerTick(m, SIDE.LONG, SIDE.SHORT, 8), unloadFillsPerTick(m, SIDE.SHORT, SIDE.FLAT, 8), unloadFillsPerTick(m, SIDE.SHORT, SIDE.SHORT, 8), unloadFillsPerTick(m, SIDE.SHORT, SIDE.LONG, 8)], [1, 1, 8, 8, 1]);

  // every haircut side up to raw 40, every leg on it: against the port of the program
  let effRefused = 0, effNothing = 0, staleFlips = 0, cases = 0;
  for (let raw = 2n; raw <= 40n; raw++) for (let oi = 1n; oi < raw; oi++) for (let rLeg = 1n; rLeg <= raw; rLeg++) {
    const mk = m133(oi, raw), lg = { side: SIDE.LONG, rawBasis: rLeg }, cap = c133.cap(oi, raw, rLeg), own = unloadOwnQty(mk, lg), eff = legEffQty(mk, lg);
    assert.equal(own, cap); assert.ok(eff <= cap);
    if (cap === 0n) continue;                                  // a leg without a share of the open interest: nothing to trade (ClearDeadLeg territory)
    cases++;
    // the keeper's fill of the whole leg: accepted, the leg is flat, nothing is opened on the other side
    assert.deepEqual(c133.mode4(oi, raw, rLeg, own), { rest: 0n, opened: 0n }, `mode 4 ${oi}/${raw} leg ${rLeg}`);
    assert.equal(c133.mode1(oi, raw, rLeg, own), 0n, `mode 1 ${oi}/${raw} leg ${rLeg}`);
    // the old size
    if (eff === 0n) effNothing++;
    else if (eff < cap && c133.handOff(oi, raw, rLeg, eff) === 103) effRefused++;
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
  assert.ok(cases > 5_000 && effRefused > 0 && effNothing > 0 && staleFlips > 0, `cases ${cases} refused ${effRefused} nothing ${effNothing} stale flips ${staleFlips}`);
});

test("#133.4 simSettleLeg: a bankruptcy that winds a v2 market down sets the status only — Market.windDownSlot is not written at 06b4f17", () => {
  const m = r5mkt({ buffer: 0n, windDownSlot: 0n, exitWindow: 0n }), p = r5victim(m), l = p.legs[0];
  r5move(m, 6_000);                                            // +60%: the short loses more than its deposit
  const r = simSettleLeg(m, p, l, 777n, true);
  assert.ok(r.shortfall > 0n); assert.equal(r.windDownTriggered, true);
  assert.deepEqual([m.status, m.windDownSlot], [STATUS.WINDDOWN, 0n]);
});

// ---------------------------------------------------------------- the keeper's own capital: fee recycling, alarms, top-up
import { planCapital, topupRoom, takeoverFreeCapital, type CapitalPolicy, type CapitalInput } from "../../src/lean/liquidator.js";
const CAP_OWNER = key(), CAP_DEX = key();
const capPol = (o: Partial<CapitalPolicy> = {}): CapitalPolicy => ({ recycleKeep: 0n, recycleMin: $(0.05), takeoverMin: $(30), solMin: 50_000_000n, recycle: true, topup: null, ...o });
/** a takeover portfolio of the liquidator key on the keeper's dex */
const capPf = (usd: number, legs: LegState[] = [], o: Partial<PflState> = {}): PflState => ({ ...pfl($(usd), legs), owner: CAP_OWNER, dex: CAP_DEX, ...o });
const capIn = (pfs: PflState[], o: Partial<CapitalInput> = {}): CapitalInput =>
  ({ owner: CAP_OWNER, dex: CAP_DEX, feeBalance: 0n, solLamports: 300_000_000n, configured: pfs.map((p) => p.key), portfolios: pfs, funderBalance: null, ...o });

test("capital: round 4 (no takeover portfolio) — no recycle, no top-up, no capital alarm; only the SOL floor", () => {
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
  assert.deepEqual(planTick(evals, mapOf(b), POL, SLOT).refreshes, []);        // rule (c): no winner on its own
  const plan = planTick(evals, mapOf(b), { ...POL, ownPortfolios: new Set([ours.key]) }, SLOT);
  assert.deepEqual(plan.refreshes.map((r) => [r.eval.portfolio, r.trigger, r.gain, r.fronted, r.loss]), [[ours.key, "own-backed", $(1), 0n, 0n]]);
  // below the minimum gain: not worth a transaction; excluded portfolios stay untouched
  assert.deepEqual(planTick(evals, mapOf(b), { ...POL, ownPortfolios: new Set([ours.key]), ownMinGain: $(2) }, SLOT).refreshes, []);
  assert.deepEqual(planTick(evals, mapOf(b), { ...POL, ownPortfolios: new Set([ours.key]), exclude: new Set([ours.key]) }, SLOT).refreshes, []);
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
  assert.deepEqual(planTick(evals, mapOf(a, b), own, SLOT).refreshes, []);       // healthy sibling: do not front
  move(a, $(4));                                                                  // the A short loses $4: eq 6.678 vs MM 6.24 (x 1.3 = 8.112)
  evals = [p, other].flatMap((q) => evaluatePortfolio(q, mapOf(a, b), SLOT));
  assert.deepEqual(evals.find((e) => e.portfolio === p.key && e.market === a.key)!.alone, { eq: $(6.678), mm: $(6.24) });
  const plan = planTick(evals, mapOf(a, b), own, SLOT);
  assert.deepEqual(plan.refreshes.map((r) => [r.eval.portfolio, r.eval.market, r.trigger]), [[p.key, b.key, "own-near-mm"], [p.key, a.key, "loss"], [other.key, a.key, "loss"]]);
  assert.equal(plan.refreshes[0].fronted, $(1)); assert.equal(plan.liquidations.length, 0);
  // not held back by the per-tick cap, and a narrower band moves the trigger
  assert.equal(planTick(evals, mapOf(a, b), { ...own, maxRefreshesPerTick: 0 }, SLOT).refreshes[0]?.trigger, "own-near-mm");
  assert.equal(planTick(evals, mapOf(a, b), { ...own, ownNearMmBps: 500n }, SLOT).refreshes.some((r) => r.trigger === "own-near-mm"), false);
  // a gain below the minimum is not worth the (budget-exempt) transaction, however close the sibling is
  assert.equal(planTick(evals, mapOf(a, b), { ...own, ownMinGain: $(2) }, SLOT).refreshes.some((r) => r.trigger === "own-near-mm"), false);
  // without the policy the same state leaves the winner alone (the existing behaviour)
  assert.deepEqual(planTick(evals, mapOf(a, b), POL, SLOT).refreshes.map((r) => r.trigger), ["loss", "loss"]);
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
  assert.equal(planTick([e], mapOf(a, b), { ...POL, takeover: true }, SLOT).liquidations.length, 0);
});
