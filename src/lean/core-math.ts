/**
 * The core's arithmetic on an ADL-reduced side (oi < rawBasis), as pure functions (Percolator/Core/*.lean of the
 * deployed build; evidence: lean-devnet/42efdfa/README.md). On a side that was never ADL-reduced (oi == rawBasis)
 * every quantity here is the plain one.
 *
 *   margin quantity  effQtyCeil = ceil(rawB * oi / raw); the margin of a leg on a reduced side carries
 *                    adlDustMargin = ceil(eff / 2e6) on top.
 *   remainder gates  (Trade / bilateral reduce / Liquidate partial) need legCloseCapExact = floor(rawB * oi / raw) > 0
 *                    for the raw basis they leave on a leg.
 *   oracle update    ONE side payment per UpdateOracle: price move and funding are netted (netOraclePay); the winner
 *                    side gains floor(oiWin * dK / rawWin), the loser side pays ceil(oiLose * dK / rawLose).
 *   ADL_MIN          a mode-0 liquidation on an ACTIVE market that would leave a side with 0 < adl' < 1e6 puts the
 *                    market into WINDDOWN and closes ONLY the bankrupt leg; so does one that takes the whole remaining
 *                    OI while its own side keeps other legs (liquidator.ts simLiquidate).
 */
import { ADL_ONE, POS_SCALE, BPS_DEN, K_SCALE, MAX_PRICE } from "./constants.js";

export const ADL_MIN = 1_000_000n;
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** deriveAdlU64: the adl a side with (oi, raw) carries. */
export const deriveAdl = (oi: bigint, raw: bigint): bigint => (raw === 0n || oi >= raw ? ADL_ONE : (ADL_ONE * oi) / raw);
/** ceil(rawB * oi / raw); rawB when oi >= raw; 0 when raw == 0. */
export function effQtyCeil(rawB: bigint, oi: bigint, raw: bigint): bigint {
  if (raw === 0n) return 0n;
  return oi >= raw ? rawB : ceilDiv(rawB * oi, raw);
}
/** floor(rawB * oi / raw); rawB when oi >= raw; 0 when raw == 0. */
export function legCloseCapExact(rawB: bigint, oi: bigint, raw: bigint): bigint {
  if (raw === 0n) return 0n;
  return oi >= raw ? rawB : (rawB * oi) / raw;
}
/** 0 on an unreduced side, ceil(eff / 2e6) on an ADL-reduced one. */
export function adlDustMargin(eff: bigint, oi: bigint, raw: bigint): bigint {
  return raw === 0n || oi >= raw || eff === 0n ? 0n : (eff - 1n) / 2_000_000n + 1n;
}
/** computeMarginReq: ceil(ceil(eff * mark / 1e6) * bps / 1e4). */
export const marginReq = (eff: bigint, mark: bigint, bps: bigint): bigint => (eff === 0n ? 0n : ceilDiv(ceilDiv(eff * mark, POS_SCALE) * bps, BPS_DEN));
/** computeMarginWithAdlFloor: 0 at eff 0, else max(marginReq + adlDustMargin, floor). */
export function marginWithAdlFloor(eff: bigint, oi: bigint, raw: bigint, mark: bigint, bps: bigint, floor: bigint): bigint {
  if (eff === 0n) return 0n;
  const r = marginReq(eff, mark, bps) + adlDustMargin(eff, oi, raw);
  return r < floor ? floor : r;
}

/** The winner side's K credit of one side payment: floor(oiW * dK / rW), dK on an unreduced side. */
export function winnerGainK(oiW: bigint, rW: bigint, deltaK: bigint): bigint {
  return rW === 0n || oiW >= rW ? deltaK : (oiW * deltaK) / rW;
}
/** The loser side's K debit of one side payment: ceil(oiL * dK / rL), dK when rL == 0. */
export const loserLossK = (oiL: bigint, rL: bigint, deltaK: bigint): bigint => (rL === 0n ? deltaK : ceilDiv(oiL * deltaK, rL));

/**
 * UpdateOracle: the ONE net side payment of an update — (longs win?, quote atoms per unit). fundSign 1 = the shorts
 * pay (longs win). delta 0 = no payment at all.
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

export interface OracleKInput { markPrice: bigint; kLong: bigint; kShort: bigint; oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint }
/**
 * K of both sides after UpdateOracle(newPrice, funding.sign, funding.e6). Pass adapterCrankStep's (fundSign, fundE6)
 * to project an adapter crank on a market with a funding cap. The clamp is NOT modelled.
 */
export function projectOracleK(m: OracleKInput, newPrice: bigint, funding?: { sign: 0 | 1; e6: bigint }): { kLong: bigint; kShort: bigint } {
  if (newPrice <= 0n || newPrice > MAX_PRICE) throw new RangeError(`projectOracleK: newPrice ${newPrice} out of range`);
  if (funding && funding.e6 > 0n && funding.sign !== 0 && funding.sign !== 1) throw new RangeError(`projectOracleK: funding.sign must be 0 or 1`);
  const { winLong, delta } = netOraclePay(m.markPrice, newPrice, funding?.sign ?? 0, funding?.e6 ?? 0n);
  if (delta === 0n) return { kLong: m.kLong, kShort: m.kShort };
  const dk = delta * K_SCALE;
  return winLong
    ? { kLong: m.kLong + winnerGainK(m.oiLong, m.rawBasisLong, dk), kShort: m.kShort - loserLossK(m.oiShort, m.rawBasisShort, dk) }
    : { kLong: m.kLong - loserLossK(m.oiLong, m.rawBasisLong, dk), kShort: m.kShort + winnerGainK(m.oiShort, m.rawBasisShort, dk) };
}
