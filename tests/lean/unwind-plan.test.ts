/** Round-4 unwind planner (src/lean/unwind-plan.ts) against the mainnet state of 2026-12-06 (slot 478347072) and the
 *  e3e534d rules: StartWindDown needs age > maxStaleness, ForceClosePair is sized by floor(raw * adl / 1e9) (0 -> 1). */
import test from "node:test";
import assert from "node:assert/strict";
import {
  windDownTiming, slotsToSeconds, pendingLegPnl, notionalAtMark, planOwnCloses, residualKeep, withdrawable, forceClosePairE3, clearDeadLegE3,
  planWindDownE3, marketPhase, expectedPortfolioProceeds, receiptPayout, lpExitKeep,
} from "../../src/lean/unwind-plan.js";
import type { AdlMarketState } from "../../src/lean/adl-heal.js";

// mainnet BTC 2026-12-06: longs userCross 3000 + hunter 1; shorts LP 170 + hunters 2012 / 800 / 18 / 1
const BTC: AdlMarketState = { oiLong: 3001n, oiShort: 3001n, rawLong: 3001n, rawShort: 3001n };
const LONGS = [{ key: "userCross", raw: 3000n }, { key: "hunterL1", raw: 1n }];
const SHORTS = [{ key: "LP", raw: 170n }, { key: "hunterS2012", raw: 2012n }, { key: "hunterS800", raw: 800n }, { key: "hunterS18", raw: 18n }, { key: "hunterS1", raw: 1n }];
const CLOCK = { status: "Active", lastOracleSlot: 478_347_049n, maxStaleness: 9000n, exitWindow: 10n, windDownSlot: 0n };

test("StartWindDown opens at lastOracleSlot + maxStaleness + 1 (age > maxStaleness, strictly)", () => {
  const t = windDownTiming(CLOCK, 478_347_072n);
  assert.equal(t.age, 23n);
  assert.equal(t.startSlot, 478_356_050n);
  assert.equal(t.slotsToStart, 8978n);
  assert.equal(t.forceCloseSlot, 478_356_060n);
  assert.equal(t.slotsToForceClose, 8988n);
  assert.equal(t.estimated, true);
  // age == maxStaleness is still 105 oracleNotStale; one slot later it is accepted
  assert.equal(windDownTiming(CLOCK, 478_356_049n).slotsToStart, 1n);
  assert.equal(windDownTiming(CLOCK, 478_356_050n).slotsToStart, 0n);
  // already stale: the exit window counts from the slot StartWindDown can land in (now)
  const late = windDownTiming(CLOCK, 478_400_000n);
  assert.equal(late.slotsToStart, 0n);
  assert.equal(late.forceCloseSlot, 478_400_010n);
  assert.equal(slotsToSeconds(9001n, 400), 3600);
});

test("a market in WINDDOWN: ForceClosePair unlocks at windDownSlot + exitWindow, not estimated", () => {
  const wd = { ...CLOCK, status: "WindDown", windDownSlot: 478_356_055n };
  const t = windDownTiming(wd, 478_356_058n);
  assert.equal(t.slotsToStart, 0n);
  assert.equal(t.forceCloseSlot, 478_356_065n);
  assert.equal(t.slotsToForceClose, 7n);
  assert.equal(t.estimated, false);
  assert.equal(windDownTiming(wd, 478_356_065n).slotsToForceClose, 0n);
});

test("marketPhase is derived from chain state only", () => {
  const full = { ...CLOCK, oiLong: 3001n, oiShort: 3001n, rawBasisLong: 3001n, rawBasisShort: 3001n, activeLegs: 7n };
  assert.equal(marketPhase(full, 478_347_072n), "active-fresh");
  assert.equal(marketPhase(full, 478_356_050n), "active-stale");
  const wd = { ...full, status: "WindDown", windDownSlot: 478_356_055n };
  assert.equal(marketPhase(wd, 478_356_064n), "winddown-exit-window");
  assert.equal(marketPhase(wd, 478_356_065n), "winddown-open");
  assert.equal(marketPhase({ ...wd, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, activeLegs: 0n }, 478_356_056n), "winddown-empty"); // no exit window for ResolveMarket
  assert.equal(marketPhase({ ...wd, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, activeLegs: 1n }, 478_356_070n), "winddown-open");
  assert.equal(marketPhase({ ...wd, status: "Resolved" }, 1n), "resolved");
  assert.equal(marketPhase({ ...wd, status: "Tombstoned" }, 1n), "tombstoned");
});

test("pendingLegPnl: gains floor, losses ceil (the live userCross long and the 2012 short)", () => {
  // userCross long 3000: kLong 4611686004703135048, entryK 4611686003668149012
  assert.equal(pendingLegPnl(3000n, 4_611_686_003_668_149_012n, 4_611_686_004_703_135_048n), 3_104_958n);
  // hunter short 2012: kShort 4611686032070175403, entryK 4611686033455834833 -> loss, rounded up
  assert.equal(pendingLegPnl(2012n, 4_611_686_033_455_834_833n, 4_611_686_032_070_175_403n), -2_787_947n);
  assert.equal(pendingLegPnl(0n, 5n, 9n), 0n);
  assert.equal(pendingLegPnl(7n, 9n, 9n), 0n);
  assert.equal(pendingLegPnl(1n, 10n, 9n), -1n); // ceil(1 * 1 / 1e6)
  assert.equal(pendingLegPnl(1n, 9n, 10n), 0n);  // floor
  assert.equal(notionalAtMark(2830n, 46_244_991_255n), 130_873_326n);
});

test("own closes: only the LP's 170 short can be closed against userCross; 2830 of the long faces hunters", () => {
  const r = planOwnCloses(BTC, [{ key: "userCross", raw: 3000n }], [{ key: "LP", raw: 170n }]);
  assert.deepEqual(r.closes, [{ long: "userCross", short: "LP", qty: 170n }]);
  assert.deepEqual(r.m, { oiLong: 2831n, oiShort: 2831n, rawLong: 2831n, rawShort: 2831n });
  assert.deepEqual(r.longs, [{ key: "userCross", raw: 2830n }]);
  assert.deepEqual(r.shorts, []);
  // nothing to close when we hold one side only, or nothing at all
  assert.deepEqual(planOwnCloses(BTC, [{ key: "userCross", raw: 3000n }], []).closes, []);
  assert.deepEqual(planOwnCloses({ oiLong: 0n, oiShort: 0n, rawLong: 0n, rawShort: 0n }, [], []).closes, []);
  // several portfolios on both sides: largest first, everything that can net out does
  const multi = planOwnCloses({ oiLong: 100n, oiShort: 100n, rawLong: 100n, rawShort: 100n }, [{ key: "a", raw: 30n }, { key: "b", raw: 50n }], [{ key: "c", raw: 60n }, { key: "d", raw: 10n }]);
  assert.deepEqual(multi.closes, [{ long: "b", short: "c", qty: 50n }, { long: "a", short: "c", qty: 10n }, { long: "a", short: "d", qty: 10n }]);
  assert.deepEqual(multi.longs, [{ key: "a", raw: 10n }]);
  assert.deepEqual(multi.shorts, []);
});

test("residualKeep / withdrawable: a long that faces third parties keeps >= its notional (it can never go bankrupt)", () => {
  const mark = () => 46_244_991_255n;
  const keep = residualKeep({ legs: [{ side: "long", raw: 2830n }], mark, totalIm: 13_087_333n, imMult: 3n, notionalBps: 11_000n });
  assert.equal(keep, 143_960_659n);                       // ceil(130.873326 * 1.1) > 3 x IM (39.26)
  assert.ok(keep >= notionalAtMark(2830n, mark()));
  assert.equal(residualKeep({ legs: [{ side: "long", raw: 2830n }], mark, totalIm: 60_000_000n, imMult: 3n, notionalBps: 11_000n }), 180_000_000n); // IM multiple wins
  assert.equal(residualKeep({ legs: [], mark, totalIm: 0n, imMult: 3n, notionalBps: 11_000n }), 0n);
  assert.equal(residualKeep({ legs: [{ side: "short", raw: 0n }], mark, totalIm: 0n, imMult: 3n, notionalBps: 11_000n, floor: 25_000_000n }), 25_000_000n);
  // only FREE capital leaves; lockedMm stays with the leg
  assert.equal(withdrawable(1_348_979_365n, 8_130_574n, 143_960_659n), 1_213_149_280n);
  assert.equal(withdrawable(100n, 50n, 60n), 90n);
  assert.equal(withdrawable(100n, 50n, 20n), 100n);       // capped at free capital
  assert.equal(withdrawable(100n, 50n, 150n), 0n);
  assert.equal(withdrawable(100n, 50n, 999n), 0n);
});

test("lpExitKeep: the LP equity under which the OracleAmm rejects a hunter's exit with 603 (util cap = equity * maxUtil / n)", () => {
  // live ctx: maxUtilBps 20000 over 2 markets -> cap == equity. 2831 third-party shorts at $46,081.71 = $130.457332
  const notional = notionalAtMark(2831n, 46_081_713_524n);
  assert.equal(notional, 130_457_331n);
  assert.equal(lpExitKeep(notional, 2n, 20_000n), 130_457_331n);
  assert.equal(lpExitKeep(notional, 2n, 20_000n, 11_000n), 143_503_065n);
  assert.equal(lpExitKeep(notional, 1n, 20_000n), 65_228_666n);   // one market: twice the room
  assert.equal(lpExitKeep(notional, 2n, 5_000n), 521_829_324n);
  assert.equal(lpExitKeep(0n, 2n, 20_000n), 0n);
  assert.equal(lpExitKeep(notional, 2n, 0n), 0n);                 // no utilisation cap configured
});

test("forceClosePairE3 at ADL_ONE closes min(longRaw, shortRaw); errors mirror the program", () => {
  const r = forceClosePairE3(BTC, 3000n, 2012n);
  assert.ok(!("error" in r));
  if (!("error" in r)) {
    assert.equal(r.q, 2012n);
    assert.deepEqual(r.m, { oiLong: 989n, oiShort: 989n, rawLong: 989n, rawShort: 989n });
    assert.equal(r.longRaw, 988n);
    assert.equal(r.shortRaw, 0n);
  }
  assert.deepEqual(forceClosePairE3(BTC, 0n, 5n), { error: 103 });
  assert.deepEqual(forceClosePairE3({ oiLong: 0n, oiShort: 0n, rawLong: 4n, rawShort: 4n }, 4n, 4n), { error: 118 });
});

test("forceClosePairE3 under an ADL haircut: effective quantity floors, an effective 0 counts as 1", () => {
  // shorts haircut: oi 3001 of raw 3019 (adl 994037760). A 1-raw short has effective floor(0.994) = 0 -> 1.
  const m: AdlMarketState = { oiLong: 3001n, oiShort: 3001n, rawLong: 3001n, rawShort: 3019n };
  const r = forceClosePairE3(m, 3000n, 1n);
  assert.ok(!("error" in r));
  if (!("error" in r)) { assert.equal(r.q, 1n); assert.equal(r.shortRaw, 0n); assert.equal(r.m.rawShort, 3018n); assert.equal(r.m.oiShort, 3000n); }
  const big = forceClosePairE3(m, 3000n, 2200n);
  assert.ok(!("error" in big));
  if (!("error" in big)) { assert.equal(big.q, 2186n); assert.equal(big.shortRaw, 0n); } // floor(2200 * .99403776) = 2186, burns ceil(2186 * 3019 / 3001) = 2200
});

test("clearDeadLegE3 only clears a leg on a side with no open interest", () => {
  assert.equal(clearDeadLegE3(BTC, "long", 1n), null);
  assert.deepEqual(clearDeadLegE3({ oiLong: 0n, oiShort: 0n, rawLong: 0n, rawShort: 3n }, "short", 3n), { oiLong: 0n, oiShort: 0n, rawLong: 0n, rawShort: 0n });
  assert.equal(clearDeadLegE3({ oiLong: 0n, oiShort: 0n, rawLong: 0n, rawShort: 3n }, "short", 0n), null);
});

test("planWindDownE3: the live BTC leg set empties with permissionless ForceClosePair only", () => {
  const p = planWindDownE3(BTC, LONGS, SHORTS);
  assert.equal(p.done, true);
  assert.equal(p.stuck, false);
  assert.deepEqual(p.m, { oiLong: 0n, oiShort: 0n, rawLong: 0n, rawShort: 0n });
  assert.deepEqual(p.longs, []);
  assert.deepEqual(p.shorts, []);
  assert.ok(p.steps.every((s) => s.op === "forceClosePair"));
  assert.equal(p.steps.reduce((a, s) => a + (s.op === "forceClosePair" ? s.q : 0n), 0n), 3001n);
  assert.equal(p.steps.length, 5); // 7 legs, each instruction flattens at least one: 3000v2012, 988v800, 188v170, 18v18, 1v1
  assert.deepEqual(p.steps[0], { op: "forceClosePair", long: "userCross", short: "hunterS2012", q: 2012n });
});

test("planWindDownE3 after P1 (LP closed against userCross): 4 instructions, hunters only on the other side", () => {
  const after = planOwnCloses(BTC, [LONGS[0]], [SHORTS[0]]);
  const p = planWindDownE3(after.m, [...after.longs, LONGS[1]], SHORTS.slice(1));
  assert.equal(p.done, true);
  assert.equal(p.steps.length, 4);
  assert.equal(p.steps.reduce((a, s) => a + (s.op === "forceClosePair" ? s.q : 0n), 0n), 2831n);
});

test("planWindDownE3 under a dust-ADL haircut: ends empty, clearing the dead residue; an unknown leg set is flagged stuck", () => {
  const m: AdlMarketState = { oiLong: 3001n, oiShort: 3001n, rawLong: 3001n, rawShort: 3019n };
  const p = planWindDownE3(m, [{ key: "L", raw: 3001n }], [{ key: "S1", raw: 2200n }, { key: "S2", raw: 819n }]);
  assert.equal(p.done, true, JSON.stringify(p, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
  assert.equal(p.stuck, false);
  // raw basis that no listed leg holds cannot be removed: reported, never silently "done"
  const q = planWindDownE3(BTC, [{ key: "L", raw: 3000n }], [{ key: "S", raw: 3001n }]);
  assert.equal(q.done, false);
  assert.equal(q.stuck, true);
  // an empty market needs no step at all (ETH today)
  const e = planWindDownE3({ oiLong: 0n, oiShort: 0n, rawLong: 0n, rawShort: 0n }, [], []);
  assert.deepEqual([e.done, e.stuck, e.steps.length], [true, false, 0]);
});

test("expected proceeds and receipt payout", () => {
  assert.equal(receiptPayout(1_388_400_000n, 1_394_400_000n, 1_394_400_000n), 1_388_400_000n); // ours; the other 6,000,000 shares are a third party's
  assert.equal(receiptPayout(6_000_000n, 1_394_400_000n, 1_394_400_000n), 6_000_000n);
  assert.equal(receiptPayout(5n, 100n, 0n), 0n);
  assert.equal(expectedPortfolioProceeds({ capital: 1_348_979_365n, lockedMm: 8_130_574n, posPnl: 0n, pendingPnl: 3_104_958n }), 1_360_214_897n);
  assert.equal(expectedPortfolioProceeds({ capital: 100n, lockedMm: 50n, posPnl: 10n, pendingPnl: -30n }), 130n);
  assert.equal(expectedPortfolioProceeds({ capital: 100n, lockedMm: 50n, posPnl: 0n, pendingPnl: -500n }), 0n);
  assert.equal(expectedPortfolioProceeds({ capital: 100n, lockedMm: 0n, posPnl: 10n, pendingPnl: 30n }, { num: 1n, den: 2n }), 120n);
});
