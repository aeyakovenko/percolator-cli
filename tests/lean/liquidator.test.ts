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
