/** percolator-lean 42efdfa next to 08abab6 / 8dc1bbe: the Typed-DSL core (Percolator/Core/*.lean) with the fixes of
 *  upstream #42 / #45 / #46. No layout / opcode / error / seed change; what changes is the arithmetic on an ADL-reduced
 *  side (Core/Kernels.lean effQtyCeil :238, legCloseCap :246, adlDustMargin :270, computeMarginWithAdlFloor :284;
 *  Core/SimpleOps.lean winnerGainK :148, the net side payment of handleUpdateOracle; Core/TradeAndLiqOps.lean the
 *  ADL_MIN wind-down :346-360 and the remCap gate :271-275). Devnet: lean-devnet/42efdfa/README.md. */
import test from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import {
  V2_CODE, V2_CODE_BY_REV, V2_REVS, V2_REV_CAPS, V2_REV_LATEST, V2_PROGRAMS, manifestV2Rev, v2RevOfCode, insModuleRevOfCode, K_ZERO, ADL_ONE, SIDE, STATUS,
  ADL_MIN, effQtyCeil, legCloseCapExact, effQtyAdlFloor, adlDustMargin, marginReq, marginWithAdlFloor, legEffQtyBy, legMarginBy, legRemainderCapBy, winnerGainK, loserLossK, netOraclePay,
  projectOracleK42, projectOracleK, liquidationHitsAdlMin, deriveAdl64, insModuleWithdrawReadyAt, parseModuleInsReceipt, MODULE_INS_RECEIPT_SIZE, MAGIC_INS_RECEIPT,
  legEffQty, simSyncLegMargins, simLiquidate, type MktState, type PflState, type LegState,
} from "../../src/lean/index.js";

test("revision table: 42efdfa has five NEW ELFs; the default revision and every older pin stay as they are", () => {
  assert.deepEqual([...V2_REVS], ["06b4f17", "08abab6", "8dc1bbe", "42efdfa", "55c7815", "c1edaff", "2e5f160", "cac0572"]);
  assert.equal(V2_REV_LATEST, "08abab6"); assert.equal(V2_CODE, V2_CODE_BY_REV["08abab6"]);
  // /home/ubuntu/build-tree/42efdfa/f9d2737 (b81cc58 builds the same five)
  assert.deepEqual(V2_CODE_BY_REV["42efdfa"], {
    percolator: { len: 86_872, sha256: "60758b03a94858d2444a11398bc04cf3a28d28c70c9e012432a76d1baccf526e" },
    oracle_adapter: { len: 22_224, sha256: "2b94c0adf61de778e4ed596f401df5a9d114329bdf39da2dac293a87ae32d5a0" },
    reward_module: { len: 24_024, sha256: "8d12d590bf36f14d6a8b237fe518b302ed14199ab65ff421b0f5ea3f63659d93" },
    insurance_module: { len: 16_264, sha256: "59514756634c1b57434ef37ad046a23384f8551620fab38274538d8ebc533667" },
    oracle_amm_matcher: { len: 25_752, sha256: "f0c785d27c8a18936d78c70b46f6acc90d49224d470035cc08e03ba0aef8ca18" },
  });
  for (const p of V2_PROGRAMS) { assert.notEqual(V2_CODE_BY_REV["42efdfa"][p].sha256, V2_CODE_BY_REV["8dc1bbe"][p].sha256, p); assert.equal(v2RevOfCode(p, V2_CODE_BY_REV["42efdfa"][p].sha256), "42efdfa"); }
  // the live pins did not move
  assert.equal(V2_CODE_BY_REV["8dc1bbe"].percolator.sha256, "b5c6ff8bd87d29e3cb9e96205111a5640760aa0d5afeb3c98cb89f48dc7ad14f");
  assert.equal(V2_CODE_BY_REV["8dc1bbe"].insurance_module.sha256, "013d3dac31acab3f83adebb193c05a2058e91ec89b1feccf7f848de933e0ff2c");
  assert.equal(v2RevOfCode("percolator", V2_CODE_BY_REV["8dc1bbe"].percolator.sha256), "08abab6");
  assert.equal(manifestV2Rev({ abi: "v2", commit: "42efdfa" }), "42efdfa"); assert.equal(manifestV2Rev({ abi: "v2", commit: "b81cc58" }), "42efdfa"); assert.equal(manifestV2Rev({ abi: "v2", commit: "8dc1bbe" }), "8dc1bbe");
  // the 42efdfa module keeps the 8dc1bbe pool rules
  assert.equal(insModuleRevOfCode(V2_CODE_BY_REV["42efdfa"].insurance_module.sha256), "8dc1bbe");
});

test("55c7815 = 42efdfa with a new percolator and reward_module; the same-side guard closes the dust wipe 42efdfa still has", () => {
  assert.deepEqual(V2_CODE_BY_REV["55c7815"].percolator, { len: 86_944, sha256: "723105606b8e60285ef1186a20ac4f02583e14515cb58e329aac29d2a3bdc650" });
  assert.deepEqual(V2_CODE_BY_REV["55c7815"].reward_module, { len: 24_040, sha256: "f30c0f6695b210072bee05fcb94ff51664050398f6318da6f2df913c403e9608" });
  for (const p of ["oracle_adapter", "insurance_module", "oracle_amm_matcher"] as const) assert.deepEqual(V2_CODE_BY_REV["55c7815"][p], V2_CODE_BY_REV["42efdfa"][p], p);
  assert.equal(v2RevOfCode("percolator", V2_CODE_BY_REV["55c7815"].percolator.sha256), "55c7815"); assert.equal(v2RevOfCode("oracle_adapter", V2_CODE_BY_REV["55c7815"].oracle_adapter.sha256), "42efdfa");
  assert.equal(manifestV2Rev({ abi: "v2", commit: "55c7815" }), "55c7815"); assert.equal(manifestV2Rev({ abi: "v2", commit: "84f5c80" }), "55c7815");
  const { liqSameSideGuard: g, ...rest } = V2_REV_CAPS["55c7815"], { liqSameSideGuard: g0, ...rest0 } = V2_REV_CAPS["42efdfa"];
  assert.deepEqual(rest, rest0); assert.deepEqual([g, g0], [true, false]);
  // c1edaff = 55c7815 with a new oracle_amm_matcher only
  for (const p of ["percolator", "oracle_adapter", "reward_module", "insurance_module"] as const) assert.deepEqual(V2_CODE_BY_REV["c1edaff"][p], V2_CODE_BY_REV["55c7815"][p], p);
  assert.deepEqual(V2_CODE_BY_REV["c1edaff"].oracle_amm_matcher, { len: 25_912, sha256: "f162e6926b2292fb54dfb71eb0fefe31c7d2f413ff7f4d74b4ab65ad7ab3156f" });
  const { ammAdlNoSkew: s1, ...c1 } = V2_REV_CAPS["c1edaff"], { ammAdlNoSkew: s0, ...c0 } = V2_REV_CAPS["55c7815"];
  assert.deepEqual(c1, c0); assert.deepEqual([s1, s0], [true, false]);
  assert.equal(manifestV2Rev({ abi: "v2", commit: "c1edaff" }), "c1edaff"); assert.equal(v2RevOfCode("oracle_amm_matcher", V2_CODE_BY_REV["c1edaff"].oracle_amm_matcher.sha256), "c1edaff"); assert.equal(v2RevOfCode("percolator", V2_CODE_BY_REV["c1edaff"].percolator.sha256), "55c7815");
  // lean-devnet/42efdfa issue scenario g3: short side oi 1 / raw 1000 after a 1000 : 1 ADL; a 1-raw short goes bankrupt
  const m = { oiLong: 1n, oiShort: 1n, rawBasisLong: 1n, rawBasisShort: 1000n };
  assert.equal(liquidationHitsAdlMin(m, "short", 1n), false);         // 42efdfa: no wind-down -> both sides' OI go to 0
  assert.equal(liquidationHitsAdlMin(m, "short", 1n, true), true);    // 55c7815: WINDDOWN, only the bankrupt leg closes
  assert.equal(liquidationHitsAdlMin(m, "short", 1000n, true), false);   // the whole side closes: nothing left to protect
  // an unreduced side never reaches eff == minOi with a remainder: the live markets are untouched by the guard
  assert.equal(liquidationHitsAdlMin({ oiLong: 71_483n, oiShort: 71_483n, rawBasisLong: 71_483n, rawBasisShort: 71_483n }, "long", 69_455n, true), false);
  for (const guard of [false, true]) {
    const mk = mkt({ oiLong: 1n, rawBasisLong: 1n, oiShort: 1n, rawBasisShort: 1000n, adlShort: 1_000_000n, coreMath: "exactCeil", ...(guard ? { liqSameSideGuard: true } : {}), kShort: K_ZERO - 20_000_000_000n });
    const l = leg({ side: SIDE.SHORT, rawBasis: 1n, cachedMm: 2n, cachedIm: 2n });
    const p: PflState = { key: "P", owner: "O", dex: "D", capital: 0n, totalLockedMm: 0n, totalMm: 2n, totalIm: 2n, legs: [l] };
    const r = simLiquidate(mk, p, l, 11n, { mode: 0 });
    assert.equal(r.ok, true, String(r.err)); assert.ok(r.settle.shortfall > 0n);
    if (guard) assert.deepEqual([mk.status, mk.oiLong, mk.oiShort, mk.rawBasisShort], [STATUS.WINDDOWN, 1n, 1n, 999n]);
    else assert.deepEqual([mk.status, mk.oiLong, mk.oiShort, mk.rawBasisShort], [STATUS.ACTIVE, 0n, 0n, 999n]);
  }
});

test("rules: only 42efdfa has the exact-ceil core, the net oracle payment, the ADL_MIN wind-down and the module changes", () => {
  const c = V2_REV_CAPS["42efdfa"];
  assert.deepEqual([c.coreMath, c.oracleNetPay, c.adlMinWindDown, c.adapterHybrid328, c.insReceiptSlot, c.rewardInitStrict], ["exactCeil", true, true, true, true, true]);
  assert.deepEqual([c.adapterFunding, c.op13Fresh, c.ammLpPin, c.insPoolSeedsCooldown, c.insReceiptSigner, c.insLateDepositGuard], ["capped", true, true, true, true, true]);
  for (const r of ["06b4f17", "08abab6", "8dc1bbe"] as const) { const o = V2_REV_CAPS[r]; assert.deepEqual([o.coreMath, o.oracleNetPay, o.adlMinWindDown, o.adapterHybrid328, o.insReceiptSlot, o.rewardInitStrict], ["adlFloor", false, false, false, false, false], r); }
});

test("D1: on an unreduced side both formulas agree; on a reduced side 08abab6 floors twice (#42) and 42efdfa takes the exact ceiling + a dust margin", () => {
  // unreduced (the live round-7 markets: oi == raw, adl == 1e9)
  const u = { oi: 71_483n, raw: 71_483n, adl: ADL_ONE };
  for (const rawB of [1n, 2_028n, 69_455n, 71_483n]) {
    assert.equal(legEffQtyBy("adlFloor", rawB, u), rawB); assert.equal(legEffQtyBy("exactCeil", rawB, u), rawB);
    for (const bps of [250n, 500n]) assert.equal(legMarginBy("adlFloor", rawB, u, 48_538_030_065n, bps, 1_000_000n), legMarginBy("exactCeil", rawB, u, 48_538_030_065n, bps, 1_000_000n));
    assert.equal(legRemainderCapBy("adlFloor", rawB, u), legRemainderCapBy("exactCeil", rawB, u));
  }
  assert.equal(adlDustMargin(69_455n, 71_483n, 71_483n), 0n);
  // #42's state: oiS 10,000 / rawS 5,000,000,010,000 -> stored adl 1 (true 1.999999996)
  const oi = 10_000n + 10_000_000n, rawAdd = (10_000_000n * 5_000_000_010_000n) / 10_000n, raw = 5_000_000_010_000n + rawAdd;
  const s = { oi, raw, adl: deriveAdl64(oi, raw) };
  assert.equal(s.adl, 1n);
  assert.equal(legEffQtyBy("adlFloor", rawAdd, s), 5_000_000n);        // half of what was opened
  assert.equal(legEffQtyBy("exactCeil", rawAdd, s), 10_000_000n);      // what was opened
  const imOld = legMarginBy("adlFloor", rawAdd, s, 1_000_000_000n, 1500n, 1n), imNew = legMarginBy("exactCeil", rawAdd, s, 1_000_000_000n, 1500n, 1n);
  assert.equal(imOld, 750_000_000n); assert.equal(imNew, 1_500_000_000n + adlDustMargin(10_000_000n, oi, raw)); assert.equal(adlDustMargin(10_000_000n, oi, raw), 5n);
  // primitives
  assert.equal(effQtyCeil(7n, 1n, 3n), 3n); assert.equal(legCloseCapExact(7n, 1n, 3n), 2n); assert.equal(effQtyCeil(7n, 0n, 0n), 0n); assert.equal(effQtyCeil(7n, 5n, 3n), 7n); assert.equal(legCloseCapExact(1n, 1n, 3n), 0n);
  assert.equal(effQtyAdlFloor(7n, 333_333_333n), 2n);
  assert.equal(adlDustMargin(1n, 1n, 2n), 1n); assert.equal(adlDustMargin(2_000_000n, 1n, 2n), 1n); assert.equal(adlDustMargin(2_000_001n, 1n, 2n), 2n); assert.equal(adlDustMargin(0n, 1n, 2n), 0n);
  assert.equal(marginWithAdlFloor(0n, 1n, 2n, 1n, 1n, 9n), 0n); assert.equal(marginWithAdlFloor(1n, 1n, 2n, 1_000_000n, 10_000n, 9n), 9n); assert.equal(marginReq(1_000_000n, 2_000_000n, 500n), 100_000n);
  // a 1-raw dust leg on a reduced side: margin counts it (ceil 1) but it is not closeable through Trade (floor 0)
  assert.equal(legEffQtyBy("exactCeil", 1n, { oi: 1n, raw: 3n, adl: 333_333_333n }), 1n); assert.equal(legRemainderCapBy("exactCeil", 1n, { oi: 1n, raw: 3n, adl: 333_333_333n }), 0n);
});

test("D2 + #45: the winner's credit mirrors the loser's debit, and an update is ONE net payment", () => {
  assert.equal(winnerGainK(5n, 5n, 1000n), 1000n); assert.equal(winnerGainK(1n, 3n, 1000n), 333n); assert.equal(winnerGainK(0n, 0n, 7n), 7n);
  assert.equal(loserLossK(1n, 3n, 1000n), 334n); assert.equal(loserLossK(1n, 0n, 9n), 9n);
  assert.deepEqual(netOraclePay(100n, 110n, 0, 0n), { winLong: true, delta: 10n });
  assert.deepEqual(netOraclePay(100n, 110n, 1, 3n), { winLong: true, delta: 13n });      // shorts pay funding too
  assert.deepEqual(netOraclePay(100n, 110n, 0, 3n), { winLong: true, delta: 7n });       // longs pay funding: netted
  assert.deepEqual(netOraclePay(100n, 101n, 0, 3n), { winLong: false, delta: 2n });      // funding larger than the move
  assert.deepEqual(netOraclePay(110n, 100n, 0, 3n), { winLong: false, delta: 13n });
  assert.deepEqual(netOraclePay(110n, 100n, 1, 3n), { winLong: false, delta: 7n });
  assert.deepEqual(netOraclePay(110n, 109n, 1, 3n), { winLong: true, delta: 2n });
  assert.deepEqual(netOraclePay(100n, 100n, 1, 3n), { winLong: true, delta: 3n }); assert.deepEqual(netOraclePay(100n, 100n, 0, 0n), { winLong: false, delta: 0n });
  // unreduced market: 42efdfa == 08abab6 whatever the directions
  const m = { abi: "v2" as const, markPrice: 100_000_000n, kLong: K_ZERO, kShort: K_ZERO, adlLong: ADL_ONE, adlShort: ADL_ONE, oiLong: 5n, oiShort: 5n, rawBasisLong: 5n, rawBasisShort: 5n };
  assert.deepEqual(projectOracleK(m, 100_000_090n, undefined, "exactCeil"), projectOracleK(m, 100_000_090n));
  assert.deepEqual(projectOracleK(m, 100_000_090n, { sign: 1, e6: 4n }, "exactCeil"), projectOracleK(m, 100_000_090n, { sign: 1, e6: 4n }));
  assert.deepEqual(projectOracleK(m, 100_000_090n, { sign: 0, e6: 4n }, "exactCeil"), projectOracleK(m, 100_000_090n, { sign: 0, e6: 4n }));
  // #45's state (short side oi 1 / raw 1e9, adl 1), fundE6 1 with the shorts paying, K_SCALE 1e4
  const r = { ...m, markPrice: 833_747n, oiLong: 1n, rawBasisLong: 1n, oiShort: 1n, rawBasisShort: 1_000_000_000n, adlShort: 1n };
  const k42 = projectOracleK42(r, r.markPrice, 10_000n, { sign: 1, e6: 1n }), k08 = projectOracleK(r, r.markPrice, { sign: 1, e6: 1n });
  // the loser's debit is the same ceiling in both: ceil(1 * 10000 / 1e9) = 1 whole k-unit where 0.00001 is owed (the 100,000x of #45)
  assert.equal(K_ZERO - k42.kShort, 1n); assert.equal(K_ZERO - k08.kShort, 1n); assert.equal(k42.kLong - K_ZERO, 10_000n);
  // -> what 42efdfa removes is the STATE (D3, next test), not the ceiling
  // opposite directions on a reduced side: 08abab6 pays both ways (two side payments), 42efdfa nets them to one
  const red = { ...m, oiShort: 1_000n, rawBasisShort: 3_000n, adlShort: 333_333_333n, oiLong: 1_000n, rawBasisLong: 1_000n };
  const a = projectOracleK(red, red.markPrice + 2n, { sign: 0, e6: 1n }), b = projectOracleK(red, red.markPrice + 2n, { sign: 0, e6: 1n }, "exactCeil");
  assert.equal(K_ZERO - a.kShort, 6_667n - 3_333n); assert.equal(a.kLong - K_ZERO, 20_000n - 10_000n);   // 08abab6: the short pays ceil(2e4 / 3), then gets floor(adl * 1e4 / 1e9)
  assert.equal(K_ZERO - b.kShort, 3_334n); assert.equal(b.kLong - K_ZERO, 10_000n);                      // 42efdfa: net +1 -> one ceiling
});

test("D3: a mode-0 close that would leave a side under adl 1e6 winds the market down under 42efdfa (the states of #42 / #45 / #46 are unreachable)", () => {
  assert.equal(ADL_MIN, 1_000_000n);
  // #45 / c2: Alice 999,999,999 + Carol 1 long vs 1,000,000,000 short
  assert.equal(liquidationHitsAdlMin({ oiLong: 1_000_000_000n, oiShort: 1_000_000_000n, rawBasisLong: 1_000_000_000n, rawBasisShort: 1_000_000_000n }, "long", 999_999_999n), true);
  // 1000 : 1 stays ACTIVE (adl' = 1,000,000 is not below the floor)
  assert.equal(liquidationHitsAdlMin({ oiLong: 1_000_000_001n, oiShort: 1_000_000_001n, rawBasisLong: 1_000_000_001n, rawBasisShort: 1_000_000_001n }, "long", 999_000_000n), false);
  assert.equal(liquidationHitsAdlMin({ oiLong: 1_000_000_000n, oiShort: 1_000_000_000n, rawBasisLong: 1_000_000_000n, rawBasisShort: 1_000_000_000n }, "long", 999_000_001n), true);
  // the whole side closes: OI goes to 0 on both sides, no remainder to protect
  assert.equal(liquidationHitsAdlMin({ oiLong: 5n, oiShort: 5n, rawBasisLong: 5n, rawBasisShort: 5n }, "long", 5n), false);
  // the live round-7 BTC market: the cross (69,455 of 71,483 long) bankrupt leaves the canary's 2,028 = 2.8 % -> ADL as today
  assert.equal(liquidationHitsAdlMin({ oiLong: 71_483n, oiShort: 71_483n, rawBasisLong: 71_483n, rawBasisShort: 71_483n }, "long", 69_455n), false);
});

const mkt = (over: Partial<MktState> = {}): MktState => ({ abi: "v2", key: "M", marketId: 1n, status: STATUS.ACTIVE, markPrice: 1_000_000n, lastOracleSlot: 10n, maxStaleness: 9000n, lastRampSlot: 0n, imBps: 1500n, mmBps: 1200n, liqFeeBps: 50n, maxMoveBps: 200n, minMm: 1n, maxFrontBps: 0n,
  realizedPool: 0n, insurance: 0n, insFronted: 0n, totalPosPnl: 0n, oiLong: 1_000_000_000n, oiShort: 1_000_000_000n, rawBasisLong: 1_000_000_000n, rawBasisShort: 1_000_000_000n, adlLong: ADL_ONE, adlShort: ADL_ONE, kLong: K_ZERO, kShort: K_ZERO, deficitMode: 0,
  windDownSlot: 0n, exitWindow: 0n, activeLegs: 3n, buffer: 1_000_000_000n, cumFronted: 0n, cumRepaid: 0n, cumBadDebtPaid: 0n, ...over });
const leg = (over: Partial<LegState> = {}): LegState => ({ index: 0, side: SIDE.LONG, market: "M", marketId: 1n, rawBasis: 999_999_999n, entryK: K_ZERO, posPnl: 0n, cachedMm: 0n, cachedIm: 0n, lastRefreshSlot: 0n, lockedMm: 0n, bankruptMark: 0, ...over });

test("liquidator simulation: the bankrupt whale ADLs the other side to adl 1 on 08abab6 and winds the market down on 42efdfa", () => {
  // the whale is long 999,999,999 at K_ZERO; the long K fell by 20 % of $1 -> loss ~$200 against $150 of collateral
  const fall = 200_000n * 10_000n;
  for (const coreMath of [undefined, "exactCeil"] as const) {
    const m = mkt({ kLong: K_ZERO - fall, kShort: K_ZERO + fall, markPrice: 800_000n, ...(coreMath ? { coreMath } : {}) });
    const l = leg({ lockedMm: 120_000_000n, cachedMm: 120_000_000n, cachedIm: 150_000_000n });
    const p: PflState = { key: "P", owner: "O", dex: "D", capital: 30_000_000n, totalLockedMm: 120_000_000n, totalMm: 120_000_000n, totalIm: 150_000_000n, legs: [l] };
    const r = simLiquidate(m, p, l, 11n, { mode: 0 });
    assert.equal(r.ok, true, String(r.err)); assert.ok(r.settle.shortfall > 0n);
    if (coreMath) { assert.equal(m.status, STATUS.WINDDOWN); assert.deepEqual([m.oiLong, m.rawBasisLong, m.oiShort, m.rawBasisShort, m.adlShort], [1n, 1n, 1_000_000_000n, 1_000_000_000n, ADL_ONE]); }
    else { assert.equal(m.status, STATUS.ACTIVE); assert.deepEqual([m.oiLong, m.rawBasisLong, m.oiShort, m.rawBasisShort, m.adlShort], [1n, 1n, 1n, 1_000_000_000n, 1n]); }
  }
});

test("liquidator simulation: margins and the effective quantity follow the core's arithmetic; identical while the side is unreduced", () => {
  const red = { oiShort: 10_010_000n, rawBasisShort: 5_005_000_010_010_000n, adlShort: 1n };
  const l = leg({ side: SIDE.SHORT, rawBasis: 5_000_000_010_000_000n });
  const old = mkt({ ...red, markPrice: 1_000_000_000n }), neu = mkt({ ...red, markPrice: 1_000_000_000n, coreMath: "exactCeil" });
  assert.equal(legEffQty(old, l), 5_000_000n); assert.equal(legEffQty(neu, l), 10_000_000n);
  const sync = (m: MktState) => { const x = { ...l }; const p: PflState = { key: "P", owner: "O", dex: "D", capital: 10_000_000_000n, totalLockedMm: 0n, totalMm: 0n, totalIm: 0n, legs: [x] }; simSyncLegMargins(m, p, x, 11n); return [x.cachedMm, x.cachedIm]; };
  assert.deepEqual(sync(old), [600_000_000n, 750_000_000n]); assert.deepEqual(sync(neu), [1_200_000_005n, 1_500_000_005n]);
  const u = leg({ rawBasis: 69_455n }), a = mkt({ markPrice: 48_538_030_065n, mmBps: 250n, imBps: 500n, minMm: 1_000_000n, oiLong: 71_483n, rawBasisLong: 71_483n }), b = { ...a, coreMath: "exactCeil" as const };
  assert.equal(legEffQty(a, u), legEffQty(b, u));
  const x1 = { ...u }, x2 = { ...u }, mk = (x: LegState): PflState => ({ key: "P", owner: "O", dex: "D", capital: 1_000_000_000n, totalLockedMm: 0n, totalMm: 0n, totalIm: 0n, legs: [x] });
  simSyncLegMargins(a, mk(x1), x1, 11n); simSyncLegMargins(b, mk(x2), x2, 11n);
  assert.deepEqual([x1.cachedMm, x1.cachedIm], [x2.cachedMm, x2.cachedIm]); assert.equal(x1.cachedMm, 84_280_222n);   // the live cross BTC leg at mark 48,538,030,065 (mainnet read of slot 479,379,259)
});

test("insurance module: the 42efdfa receipt carries the exact deposit slot @80; an older receipt reads 0 there", () => {
  const b = Buffer.alloc(MODULE_INS_RECEIPT_SIZE); b.writeUInt32LE(MAGIC_INS_RECEIPT, 0); b.writeUInt32LE(29_950_686, 4); b.writeBigUInt64LE(693_419_000n, 8);
  new PublicKey(Buffer.alloc(32, 3)).toBuffer().copy(b, 16); new PublicKey(Buffer.alloc(32, 4)).toBuffer().copy(b, 48);
  const old = parseModuleInsReceipt(b);
  assert.equal(old.lastDepositSlot, 0n); assert.equal(old.shares, 693_419_000n);
  b.writeBigUInt64LE(479_210_987n, 80);
  const neu = parseModuleInsReceipt(b);
  assert.equal(neu.lastDepositSlot, 479_210_987n);
  const pool = { cooldownSlots: 160n };
  // 8dc1bbe rule: bucket << 4 (rounded DOWN to 16 slots); 42efdfa rule: the exact slot
  assert.equal(insModuleWithdrawReadyAt(pool, neu, 479_211_140n).ready, true); assert.equal(insModuleWithdrawReadyAt(pool, neu, 479_211_140n, true).ready, false);
  assert.equal(insModuleWithdrawReadyAt(pool, neu, 479_211_147n, true).ready, true);
  // a receipt written before the upgrade has no cooldown left under the 42efdfa module
  assert.equal(insModuleWithdrawReadyAt(pool, old, 479_210_990n, true).ready, true); assert.equal(insModuleWithdrawReadyAt(pool, old, 479_210_990n).ready, false);
  // cooldown 0 (every live pool): no difference
  assert.equal(insModuleWithdrawReadyAt({ cooldownSlots: 0n }, old, 1n, true).ready, true);
});

test("2e5f160 = c1edaff with a new oracle_adapter and reward_module only (F3 InitAdapter maxFeedAge cap, F7 StartEpoch rejects an over-range virtual reserve)", async () => {
  const { rewardVirtBids, rewardVirtBidsRejected, REWARD_MAX_VIRT_BIDS } = await import("../../src/lean/reward-module.js");
  for (const p of ["percolator", "insurance_module", "oracle_amm_matcher"] as const) assert.deepEqual(V2_CODE_BY_REV["2e5f160"][p], V2_CODE_BY_REV["c1edaff"][p], p);
  assert.deepEqual(V2_CODE_BY_REV["2e5f160"].oracle_adapter, { len: 22_240, sha256: "7efbdbb49b3b5ab191c7b6021468124e26656bd371c91d76ca7211981b93fdbf" });
  assert.deepEqual(V2_CODE_BY_REV["2e5f160"].reward_module, { len: 23_752, sha256: "c43da364ec6a78144d2327883983e2b5ab6a455e91036197d10ea6ac233dabfe" });
  const { adapterFeedAgeCap: a1, rewardVirtBidsReject: r1, ...n } = V2_REV_CAPS["2e5f160"], { adapterFeedAgeCap: a0, rewardVirtBidsReject: r0, ...o } = V2_REV_CAPS["c1edaff"];
  assert.deepEqual(n, o); assert.deepEqual([a0, r0, a1, r1], [false, false, true, true]);
  for (const r of V2_REVS) if (r !== "2e5f160" && r !== "cac0572") assert.deepEqual([V2_REV_CAPS[r].adapterFeedAgeCap, V2_REV_CAPS[r].rewardVirtBidsReject], [false, false], r);
  assert.equal(manifestV2Rev({ abi: "v2", commit: "2e5f160" }), "2e5f160"); assert.equal(manifestV2Rev({ abi: "v2", commit: "220c05d" }), "2e5f160");
  assert.equal(v2RevOfCode("oracle_adapter", V2_CODE_BY_REV["2e5f160"].oracle_adapter.sha256), "2e5f160");
  assert.equal(v2RevOfCode("reward_module", V2_CODE_BY_REV["2e5f160"].reward_module.sha256), "2e5f160");
  assert.equal(v2RevOfCode("percolator", V2_CODE_BY_REV["2e5f160"].percolator.sha256), "55c7815");   // shared ELFs resolve to the earliest revision
  assert.equal(v2RevOfCode("oracle_amm_matcher", V2_CODE_BY_REV["2e5f160"].oracle_amm_matcher.sha256), "c1edaff");
  assert.equal(V2_REV_LATEST, "08abab6"); assert.equal(V2_CODE, V2_CODE_BY_REV["08abab6"]);
  // F7: below the bound both modules store the same virtBids; above it the old one saturates and the new one rejects
  const MAX_RATE = 1_000_000_000_000n, edge = REWARD_MAX_VIRT_BIDS / 1_000_000n;   // the largest pot the maximum rate still accepts
  assert.equal(rewardVirtBidsRejected(1_356_676n, 1_000n), false); assert.equal(rewardVirtBids(1_356_676n, 1_000n), 1_357n);
  assert.equal(rewardVirtBidsRejected(edge, MAX_RATE), false); assert.equal(rewardVirtBids(edge, MAX_RATE), edge * 1_000_000n);
  assert.equal(rewardVirtBidsRejected(edge + 1n, MAX_RATE), true); assert.equal(rewardVirtBids(edge + 1n, MAX_RATE), REWARD_MAX_VIRT_BIDS);
  assert.equal(edge, 4_611_686_018_427n);
  assert.equal(rewardVirtBidsRejected((1n << 64n) - 1n, 1_000n), false);   // at the minimum rate no u64 pot is rejected
  assert.equal(rewardVirtBidsRejected((1n << 64n) - 1n, 249_999n), false); assert.equal(rewardVirtBidsRejected((1n << 64n) - 1n, 250_000n), true);   // 2^64 / 4 = 2^62
});

test("cac0572 = 2e5f160 with a new reward_module only (R6 F3: InitReward's Token-2022 TLV check; no other rule moves)", () => {
  for (const p of ["percolator", "oracle_adapter", "insurance_module", "oracle_amm_matcher"] as const) assert.deepEqual(V2_CODE_BY_REV["cac0572"][p], V2_CODE_BY_REV["2e5f160"][p], p);
  assert.deepEqual(V2_CODE_BY_REV["cac0572"].reward_module, { len: 25_320, sha256: "2adc384279c38235ad9b309cb73f709711f5f49ff4406c8f3e9b432a715828dd" });
  const { rewardInitTlvStrict: t1, ...n } = V2_REV_CAPS["cac0572"], { rewardInitTlvStrict: t0, ...o } = V2_REV_CAPS["2e5f160"];
  assert.deepEqual(n, o); assert.deepEqual([t0, t1], [false, true]);
  for (const r of V2_REVS) if (r !== "cac0572") assert.equal(V2_REV_CAPS[r].rewardInitTlvStrict, false, r);
  assert.equal(manifestV2Rev({ abi: "v2", commit: "cac0572" }), "cac0572");
  assert.equal(v2RevOfCode("reward_module", V2_CODE_BY_REV["cac0572"].reward_module.sha256), "cac0572");
  assert.equal(v2RevOfCode("oracle_adapter", V2_CODE_BY_REV["cac0572"].oracle_adapter.sha256), "2e5f160");
  assert.equal(V2_REV_LATEST, "08abab6");
});
