/**
 * percolator-lean 42efdfa ("Typed-DSL Core", Percolator/Core/*.lean) — the core arithmetic that differs from the
 * 08abab6 / 8dc1bbe core (Percolator/Program.lean), as pure functions. No layout, opcode, account list, instruction
 * data, error number or PDA seed changes (lean-devnet/42efdfa/README.md); what changes is how a leg on an ADL-REDUCED
 * side (oi < rawBasis) is measured, how UpdateOracle pays the two sides, and what a deep ADL does:
 *
 *   D1  margin quantity  08abab6: floor(rawB * adl / 1e9) with the STORED adl = floor(1e9 * oi / raw) (two floors: at
 *                        adl = 1 the quantity is understated by up to 50 %, upstream #42).
 *                        42efdfa: effQtyCeil = ceil(rawB * oi / raw) (rawB when oi >= raw or raw == 0 -> 0), and the
 *                        margin of a leg on a reduced side carries adlDustMargin = ceil(eff / 2e6) on top.
 *       remainder gates  (Trade / bilateral reduce / Liquidate partial) use legCloseCap = floor(rawB * oi / raw) > 0
 *                        instead of floor(rawB * adl / 1e9) > 0; Liquidate's partial also needs remCap > 0 (7f402de).
 *   D2  winner credit    08abab6: kWin += floor(adlWin * dK / 1e9).  42efdfa: kWin += floor(oiWin * dK / rawWin)
 *                        (dK when rawWin == 0 or oiWin >= rawWin). The loser side is unchanged: ceil(oiLose * dK / rawLose).
 *       one side payment per UpdateOracle: price move and funding are NETTED into one applySidePay (08abab6: two — the
 *                        loser's ceil ran twice, and opposite directions paid both ways; upstream #45).
 *   D3  ADL_MIN          a mode-0 liquidation on an ACTIVE market that would leave a side with 0 < adl' < 1e6 (a wipe
 *                        deeper than 99.9 %) puts the market into WINDDOWN and closes ONLY the bankrupt leg
 *                        (08abab6: snapped BOTH sides' OI to 0 when adl' == 0, upstream #46; ADL'd on otherwise).
 *
 * On a side that was never ADL-reduced (oi == rawBasis, adl == 1e9) every function here equals its 08abab6 counterpart.
 */
export const ADL_MIN = 1_000_000n;
const ADL_ONE = 1_000_000_000n, POS_SCALE = 1_000_000n, BPS_DEN = 10_000n;
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** Which core arithmetic a market's program runs. "adlFloor" = 08abab6 / 8dc1bbe and earlier, "exactCeil" = 42efdfa. */
export type CoreMath = "adlFloor" | "exactCeil";

/** 42efdfa Kernels.effQtyCeil: ceil(rawB * oi / raw); rawB when oi >= raw; 0 when raw == 0. */
export function effQtyCeil(rawB: bigint, oi: bigint, raw: bigint): bigint {
  if (raw === 0n) return 0n;
  return oi >= raw ? rawB : ceilDiv(rawB * oi, raw);
}
/** 42efdfa Kernels.legCloseCapExact: floor(rawB * oi / raw); rawB when oi >= raw; 0 when raw == 0. */
export function legCloseCapExact(rawB: bigint, oi: bigint, raw: bigint): bigint {
  if (raw === 0n) return 0n;
  return oi >= raw ? rawB : (rawB * oi) / raw;
}
/** 08abab6 legEffectiveQty: floor(rawB * adl / 1e9) with the adl the market STORES. */
export const effQtyAdlFloor = (rawB: bigint, adl: bigint): bigint => (rawB * adl) / ADL_ONE;
/** 42efdfa Kernels.adlDustMargin: 0 on an unreduced side, ceil(eff / 2e6) on an ADL-reduced one. */
export function adlDustMargin(eff: bigint, oi: bigint, raw: bigint): bigint {
  return raw === 0n || oi >= raw || eff === 0n ? 0n : (eff - 1n) / 2_000_000n + 1n;
}
/** computeMarginReq (both revisions): ceil(ceil(eff * mark / 1e6) * bps / 1e4). */
export const marginReq = (eff: bigint, mark: bigint, bps: bigint): bigint => (eff === 0n ? 0n : ceilDiv(ceilDiv(eff * mark, POS_SCALE) * bps, BPS_DEN));
/** 42efdfa Kernels.computeMarginWithAdlFloor. */
export function marginWithAdlFloor(eff: bigint, oi: bigint, raw: bigint, mark: bigint, bps: bigint, floor: bigint): bigint {
  if (eff === 0n) return 0n;
  const r = marginReq(eff, mark, bps) + adlDustMargin(eff, oi, raw);
  return r < floor ? floor : r;
}

export interface SideView { oi: bigint; raw: bigint; adl: bigint }
/** Effective quantity of a leg with `rawB` on a side, as `math` measures it (FLAT / rawB 0 -> 0). */
export function legEffQtyBy(math: CoreMath, rawB: bigint, s: SideView): bigint {
  if (rawB === 0n) return 0n;
  return math === "exactCeil" ? effQtyCeil(rawB, s.oi, s.raw) : effQtyAdlFloor(rawB, s.adl);
}
/** What a Trade / reduce / partial Liquidate needs to be > 0 for the raw basis it LEAVES on a leg, as `math` gates it. */
export function legRemainderCapBy(math: CoreMath, rawB: bigint, s: SideView): bigint {
  if (rawB === 0n) return 0n;
  return math === "exactCeil" ? legCloseCapExact(rawB, s.oi, s.raw) : effQtyAdlFloor(rawB, s.adl);
}
/** syncLegMargins' requirement (MM with mmBps, IM with imBps) of an OPEN leg as `math` computes it, incl. the
 *  active-leg minMm floor both revisions apply (an open leg never carries less than minMm). */
export function legMarginBy(math: CoreMath, rawB: bigint, s: SideView, mark: bigint, bps: bigint, minMm: bigint): bigint {
  if (rawB === 0n) return 0n;
  const eff = legEffQtyBy(math, rawB, s);
  let r: bigint;
  if (math === "exactCeil") r = marginWithAdlFloor(eff, s.oi, s.raw, mark, bps, minMm);
  else { r = eff === 0n ? 0n : marginReq(eff, mark, bps); if (eff !== 0n && r < minMm) r = minMm; }
  return r < minMm ? minMm : r;
}

/** 42efdfa SimpleOps.winnerGainK. */
export function winnerGainK(oiW: bigint, rW: bigint, deltaK: bigint): bigint {
  return rW === 0n || oiW >= rW ? deltaK : (oiW * deltaK) / rW;
}
/** The loser's K debit of one side payment (both revisions): ceil(oiL * dK / rL), dK when rL == 0. */
export const loserLossK = (oiL: bigint, rL: bigint, deltaK: bigint): bigint => (rL === 0n ? deltaK : ceilDiv(oiL * deltaK, rL));

/**
 * 42efdfa handleUpdateOracle: the ONE net side payment of an update — (longs win?, quote atoms per unit).
 * `diff` = |newPrice - oldPrice|, `up` = newPrice > oldPrice, `flat` = equal; fundSign 1 = the shorts pay (longs win).
 * delta 0 = no payment at all.
 */
export function netOraclePay(oldPrice: bigint, newPrice: bigint, fundSign: 0 | 1, fundE6: bigint): { winLong: boolean; delta: bigint } {
  const diff = newPrice >= oldPrice ? newPrice - oldPrice : oldPrice - newPrice;
  if (newPrice > oldPrice) {
    if (fundE6 === 0n) return { winLong: true, delta: diff };
    if (fundSign !== 0) return { winLong: true, delta: diff + fundE6 };
    return diff >= fundE6 ? { winLong: true, delta: diff - fundE6 } : { winLong: false, delta: fundE6 - diff };
  }
  if (oldPrice > newPrice) {
    if (fundE6 === 0n) return { winLong: false, delta: diff };
    if (fundSign === 0) return { winLong: false, delta: diff + fundE6 };
    return diff >= fundE6 ? { winLong: false, delta: diff - fundE6 } : { winLong: true, delta: fundE6 - diff };
  }
  return { winLong: fundSign !== 0, delta: fundE6 };
}

export interface OracleKInput { markPrice: bigint; kLong: bigint; kShort: bigint; adlLong: bigint; adlShort: bigint; oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint }
/** K of both sides after a 42efdfa UpdateOracle(newPrice, fundSign, fundE6); `kScale` = K_SCALE of the ABI. The clamp is not modelled. */
export function projectOracleK42(m: OracleKInput, newPrice: bigint, kScale: bigint, funding?: { sign: 0 | 1; e6: bigint }): { kLong: bigint; kShort: bigint } {
  const { winLong, delta } = netOraclePay(m.markPrice, newPrice, funding?.sign ?? 0, funding?.e6 ?? 0n);
  if (delta === 0n) return { kLong: m.kLong, kShort: m.kShort };
  const dk = delta * kScale;
  return winLong
    ? { kLong: m.kLong + winnerGainK(m.oiLong, m.rawBasisLong, dk), kShort: m.kShort - loserLossK(m.oiShort, m.rawBasisShort, dk) }
    : { kLong: m.kLong - loserLossK(m.oiLong, m.rawBasisLong, dk), kShort: m.kShort + winnerGainK(m.oiShort, m.rawBasisShort, dk) };
}

/** deriveAdlU64 (both revisions). */
export const deriveAdl64 = (oi: bigint, raw: bigint): bigint => (raw === 0n || oi >= raw ? ADL_ONE : (ADL_ONE * oi) / raw);

/**
 * 42efdfa handleLiquidate, mode 0 on an ACTIVE market (D3): would closing `rawClose` of a bankrupt leg on `side` push
 * the market into WINDDOWN? True iff the proportional OI cut leaves OI on the book (eff < minOi) and a side that still
 * has raw basis would end with a derived adl below ADL_MIN. `sameSideGuard` (55c7815, V2_REV_CAPS.liqSameSideGuard):
 * also when the cut takes the whole remaining OI (eff == minOi) while other legs of the SAME side still hold raw basis
 * — 42efdfa zeroes both sides' OI there (every other leg dead), as 08abab6 does.
 */
export function liquidationHitsAdlMin(m: { oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint }, side: "long" | "short", rawClose: bigint, sameSideGuard = false): boolean {
  const oiSide = side === "long" ? m.oiLong : m.oiShort, rawSide = side === "long" ? m.rawBasisLong : m.rawBasisShort;
  const minOi = m.oiLong < m.oiShort ? m.oiLong : m.oiShort;
  // proportionalOiForRawU64: ceil(rawClose * oi / raw), at least 1, capped at oi (rawClose when the side is unreduced)
  let effProp: bigint;
  if (oiSide === 0n || rawSide === 0n) effProp = 0n;
  else if (oiSide === rawSide) effProp = rawClose < oiSide ? rawClose : oiSide;
  else { const c = ceilDiv(rawClose * oiSide, rawSide); effProp = (c === 0n ? 1n : c) < oiSide ? (c === 0n ? 1n : c) : oiSide; }
  const eff = effProp < minOi ? effProp : minOi;
  // 55c7815 (sameSideGuard): the cut takes ALL the remaining OI while the leg's own side keeps other raw basis -> WINDDOWN
  if (eff >= minOi) return sameSideGuard && rawSide - rawClose > 0n;
  const rL = m.rawBasisLong - (side === "long" ? rawClose : 0n), rS = m.rawBasisShort - (side === "short" ? rawClose : 0n);
  const remOi = minOi - eff;
  return (rL > 0n && deriveAdl64(remOi, rL) < ADL_MIN) || (rS > 0n && deriveAdl64(remOi, rS) < ADL_MIN);
}
