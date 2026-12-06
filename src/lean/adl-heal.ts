/**
 * Dust-ADL "insurance pin" heal planner (percolator-lean e3e534d core; mainnet forensics 2026-12-04).
 *
 * A solvent `Liquidate mode=0` reduces `oiLong` and `oiShort` by the closed quantity but `rawBasis` only on the
 * liquidated side, so the OTHER side is left with `oi < rawBasis`, i.e. `adl = oi * 1e9 / rawBasis < ADL_ONE`
 * (Program.lean `deriveAdlU64`). `WithdrawInsurance` on a non-empty market then fails 118 and `I_m` fronting is paused.
 * There is no admin escape; the ratio only returns to 1 through the CEIL rounding of bilateral closes:
 *   - a `Trade mode=1` close of `qty` burns `min(max(1, ceil(qty * rawSide / oiSide)), rawLeg)` raw of each leg
 *     (`proportionalRawRedU64`) — on a haircut side a qty-1 close burns 2 raw for 1 OI while raw/oi < 2;
 *   - a `Trade mode=0` open of `qty` mints `max(qty, ceil(qty * rawSide / oiSide))` raw (`postAdlRawAddU64`) — ONE
 *     open of any small qty adds a single unit of excess, which is what makes "open q, then q qty-1 closes" a net heal
 *     when no friendly leg exists on the healthy side.
 * Everything here is pure bigint arithmetic mirroring the program line by line, so the plan can be unit-tested and the
 * operator can see the exact number of closes before anything is signed.
 *
 * r4 (e3e534d) ONLY. v2 @ 1ec11db rounds the other way (caps.adlRounding "floor"): see postAdlRawAddV2 / legCloseCapV2 /
 * applyCloseV2 at the end of this file. The heal-by-ceil trick does not exist there: a v2 open mints
 * floor(qty * raw / oi) (never dilutes), and a haircut side is only left through closes of whole legs (cap closes burn
 * the leg's entire rawBasis) or ClearDeadLeg.
 * v2 @ d5d3ee7 wind-down: op 15 is gone, op 13 closes one leg at a time (windDownCloseLegV2 / windDownPlanV2 below).
 */
import { ADL_ONE } from "./constants.js";

export interface AdlMarketState { oiLong: bigint; oiShort: bigint; rawLong: bigint; rawShort: bigint }
/** Raw basis the friendly (operator-owned) portfolios hold on each side of the market. */
export interface FriendlyLegs { longRaw: bigint; shortRaw: bigint }
export type HealStep = { kind: "open"; qty: bigint } | { kind: "close"; qty: bigint };
export interface HealPlan {
  /** false = no sequence of friendly opens / qty-1 closes found (integer ratio, or not enough friendly raw). */
  healable: boolean;
  reason: string;
  /** "none" when the market is already at ADL_ONE on both sides. */
  haircutSide: "long" | "short" | "both" | "none";
  /** one optional open (between the friendly long and the friendly short portfolio) followed by qty-1 closes */
  steps: HealStep[];
  openQty: bigint;
  closes: number;
  after: AdlMarketState;
  legsAfter: FriendlyLegs;
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const min = (a: bigint, b: bigint) => (a < b ? a : b);

/** Program.lean deriveAdlU64. */
export function deriveAdl(oi: bigint, raw: bigint): bigint {
  if (raw === 0n || oi >= raw) return ADL_ONE;
  return (ADL_ONE * oi) / raw;
}
/** Program.lean proportionalRawRedU64: raw burned from a leg when it closes `qty` effective OI. */
export function proportionalRawRed(qty: bigint, rawLeg: bigint, rawSide: bigint, oiSide: bigint): bigint {
  if (oiSide === 0n || rawSide === 0n) return rawLeg;
  if (oiSide === rawSide) return min(qty, rawLeg);
  const c = ceilDiv(qty * rawSide, oiSide);
  return min(c === 0n ? 1n : c, rawLeg);
}
/** Program.lean postAdlRawAddU64: raw minted when opening `qty`; null = the program rejects (side 100% wiped out, 115). */
export function postAdlRawAdd(qty: bigint, oiSide: bigint, rawSide: bigint): bigint | null {
  if (rawSide === 0n) return qty;
  if (oiSide === 0n) return null;
  if (oiSide === rawSide) return qty;
  const r = ceilDiv(qty * rawSide, oiSide);
  return r < qty ? qty : r;
}
/** Program.lean legCloseCapU64 / the capL, capS of a mode-1 close: the effective quantity that zeroes the leg. */
export function legCloseCap(rawLeg: bigint, oiSide: bigint, rawSide: bigint): bigint {
  if (rawLeg === 0n || oiSide === 0n || rawSide === 0n) return 0n;
  if (oiSide === rawSide) return min(rawLeg, oiSide);
  return min(ceilDiv(rawLeg * oiSide, rawSide), oiSide);
}
export const isHealed = (m: AdlMarketState) => deriveAdl(m.oiLong, m.rawLong) === ADL_ONE && deriveAdl(m.oiShort, m.rawShort) === ADL_ONE;

/** Apply a bilateral `Trade mode=1` close of `qty` between the friendly long and short legs; null = the program rejects it (103). */
export function applyClose(m: AdlMarketState, legs: FriendlyLegs, qty: bigint): { m: AdlMarketState; legs: FriendlyLegs } | null {
  if (qty <= 0n || qty > m.oiLong || qty > m.oiShort || legs.longRaw <= 0n || legs.shortRaw <= 0n || m.rawLong <= 0n || m.rawShort <= 0n) return null;
  if (qty > legCloseCap(legs.longRaw, m.oiLong, m.rawLong) || qty > legCloseCap(legs.shortRaw, m.oiShort, m.rawShort)) return null;
  const redL = proportionalRawRed(qty, legs.longRaw, m.rawLong, m.oiLong), redS = proportionalRawRed(qty, legs.shortRaw, m.rawShort, m.oiShort);
  if (redL <= 0n || redS <= 0n || legs.longRaw < redL || legs.shortRaw < redS || m.rawLong < redL || m.rawShort < redS) return null;
  const n = { oiLong: m.oiLong - qty, oiShort: m.oiShort - qty, rawLong: m.rawLong - redL, rawShort: m.rawShort - redS };
  if (n.oiLong > n.rawLong || n.oiShort > n.rawShort) return null;
  return { m: n, legs: { longRaw: legs.longRaw - redL, shortRaw: legs.shortRaw - redS } };
}
/** Apply a bilateral `Trade mode=0` open of `qty` (friendly long portfolio buys from friendly short portfolio); null = rejected. */
export function applyOpen(m: AdlMarketState, legs: FriendlyLegs, qty: bigint): { m: AdlMarketState; legs: FriendlyLegs } | null {
  if (qty <= 0n) return null;
  const addL = postAdlRawAdd(qty, m.oiLong, m.rawLong), addS = postAdlRawAdd(qty, m.oiShort, m.rawShort);
  if (addL === null || addS === null) return null;
  const n = { oiLong: m.oiLong + qty, oiShort: m.oiShort + qty, rawLong: m.rawLong + addL, rawShort: m.rawShort + addS };
  if (n.oiLong > n.rawLong || n.oiShort > n.rawShort) return null;
  return { m: n, legs: { longRaw: legs.longRaw + addL, shortRaw: legs.shortRaw + addS } };
}

function closesUntilHealed(m0: AdlMarketState, legs0: FriendlyLegs, maxCloses: number): { n: number; m: AdlMarketState; legs: FriendlyLegs } | null {
  let m = m0, legs = legs0;
  for (let n = 0; n <= maxCloses; n++) {
    if (isHealed(m)) return { n, m, legs };
    const r = applyClose(m, legs, 1n);
    if (!r) return null;
    m = r.m; legs = r.legs;
  }
  return null;
}

/**
 * Plan the cheapest heal with the friendly legs: qty-1 closes only when both friendly legs exist, otherwise ONE open of
 * the smallest quantity (1..maxOpenQty) between two friendly portfolios followed by qty-1 closes.
 * `allowOpen = false` restricts the plan to closes (what a market in deficit mode / WindDown allows).
 */
export function planAdlHeal(m: AdlMarketState, legs: FriendlyLegs, o: { maxCloses?: number; maxOpenQty?: number; allowOpen?: boolean } = {}): HealPlan {
  const maxCloses = o.maxCloses ?? 2_000, maxOpen = o.maxOpenQty ?? 64;
  const aL = deriveAdl(m.oiLong, m.rawLong), aS = deriveAdl(m.oiShort, m.rawShort);
  const haircutSide = aL !== ADL_ONE && aS !== ADL_ONE ? "both" : aL !== ADL_ONE ? "long" : aS !== ADL_ONE ? "short" : "none";
  const done = (healable: boolean, reason: string, steps: HealStep[], openQty: bigint, closes: number, after: AdlMarketState, legsAfter: FriendlyLegs): HealPlan =>
    ({ healable, reason, haircutSide, steps, openQty, closes, after, legsAfter });
  if (haircutSide === "none") return done(true, "already at ADL_ONE", [], 0n, 0, m, legs);
  const direct = closesUntilHealed(m, legs, maxCloses);
  if (direct) return done(true, `${direct.n} qty-1 close(s) between the friendly legs`, Array.from({ length: direct.n }, () => ({ kind: "close" as const, qty: 1n })), 0n, direct.n, direct.m, direct.legs);
  if (o.allowOpen !== false) {
    for (let q = 1n; q <= BigInt(maxOpen); q++) {
      const opened = applyOpen(m, legs, q);
      if (!opened) break;
      const c = closesUntilHealed(opened.m, opened.legs, maxCloses);
      if (c) return done(true, `open ${q} between two friendly portfolios, then ${c.n} qty-1 close(s)`,
        [{ kind: "open", qty: q }, ...Array.from({ length: c.n }, () => ({ kind: "close" as const, qty: 1n }))], q, c.n, c.m, c.legs);
    }
  }
  const side = haircutSide === "long" ? { oi: m.oiLong, raw: m.rawLong } : { oi: m.oiShort, raw: m.rawShort };
  const integer = haircutSide !== "both" && side.oi > 0n && side.raw % side.oi === 0n;
  return done(false, integer
    ? `raw/oi is the exact integer ${side.raw / side.oi} on the ${haircutSide} side: ceil rounding gains nothing, only the holder of the residue can heal`
    : `the friendly legs (long raw ${legs.longRaw}, short raw ${legs.shortRaw}) cannot bring oi back to rawBasis`, [], 0n, 0, m, legs);
}

/** Largest bilateral mode-1 close between a friendly long leg and a friendly short leg in the market's CURRENT state. */
export function maxBilateralClose(m: AdlMarketState, legs: FriendlyLegs): bigint {
  return min(legCloseCap(legs.longRaw, m.oiLong, m.rawLong), legCloseCap(legs.shortRaw, m.oiShort, m.rawShort));
}

// ---------------------------------------------------------------- v2 @ 1ec11db kernels (caps.adlRounding "floor")
/** Program.lean postAdlRawAddU64 @ 1ec11db: floor(qty * raw / oi), at least qty; null = rejected (side wiped out: 115,
 *  or oi > raw: 103). */
export function postAdlRawAddV2(qty: bigint, oiSide: bigint, rawSide: bigint): bigint | null {
  if (rawSide === 0n) return qty;
  if (oiSide === 0n) return null;
  if (oiSide === rawSide) return qty;
  if (oiSide > rawSide) return null;
  const r = (qty * rawSide) / oiSide;
  return r < qty ? qty : r;
}
/** Program.lean legCloseCapU64 @ 1ec11db (and capL / capS / capSell of tradeCore): min(oi, floor(rawLeg * oi / raw)). */
export function legCloseCapV2(rawLeg: bigint, oiSide: bigint, rawSide: bigint): bigint {
  if (rawLeg === 0n || oiSide === 0n || rawSide === 0n) return 0n;
  if (oiSide === rawSide) return min(rawLeg, oiSide);
  return min((rawLeg * oiSide) / rawSide, oiSide);
}
/** A bilateral `Trade mode=1` close of `qty` at 1ec11db (tradeCore :1425-1475): closing exactly a leg's cap burns its
 *  WHOLE rawBasis; a leg left open must keep effective quantity > 0. null = the program rejects it (103). */
export function applyCloseV2(m: AdlMarketState, legs: FriendlyLegs, qty: bigint): { m: AdlMarketState; legs: FriendlyLegs } | null {
  if (qty <= 0n || qty > m.oiLong || qty > m.oiShort || legs.longRaw <= 0n || legs.shortRaw <= 0n || m.rawLong <= 0n || m.rawShort <= 0n) return null;
  const capL = legCloseCapV2(legs.longRaw, m.oiLong, m.rawLong), capS = legCloseCapV2(legs.shortRaw, m.oiShort, m.rawShort);
  if (qty > capL || qty > capS) return null;
  const redL = qty === capL ? legs.longRaw : proportionalRawRed(qty, legs.longRaw, m.rawLong, m.oiLong);
  const redS = qty === capS ? legs.shortRaw : proportionalRawRed(qty, legs.shortRaw, m.rawShort, m.oiShort);
  if (redL <= 0n || redS <= 0n || legs.longRaw < redL || legs.shortRaw < redS || m.rawLong < redL || m.rawShort < redS) return null;
  const n = { oiLong: m.oiLong - qty, oiShort: m.oiShort - qty, rawLong: m.rawLong - redL, rawShort: m.rawShort - redS };
  if (n.oiLong > n.rawLong || n.oiShort > n.rawShort) return null;
  const left = { longRaw: legs.longRaw - redL, shortRaw: legs.shortRaw - redS };
  if (left.longRaw > 0n && (left.longRaw * deriveAdl(n.oiLong, n.rawLong)) / ADL_ONE === 0n) return null;
  if (left.shortRaw > 0n && (left.shortRaw * deriveAdl(n.oiShort, n.rawShort)) / ADL_ONE === 0n) return null;
  return { m: n, legs: left };
}

// ---------------------------------------------------------------- v2 @ d5d3ee7 wind-down kernels (caps.windDown "singleLeg")
/** Program.lean closeSingleLegSide @ d5d3ee7 (:1899-1916), WINDDOWN branch, for a SETTLED open leg of `rawLeg` on `side`:
 *  the side loses floor(rawLeg * oi / rawSide) of open interest — ALL of it when the leg holds the whole side (rawLeg ==
 *  rawSide) — and rawLeg of raw basis. The other side is not touched: oiLong != oiShort until the last leg is closed.
 *  null = the program fails (rawLeg 0 -> invalidSide in the handler; rawLeg > rawSide -> the checked subtraction). */
export function windDownCloseLegV2(m: AdlMarketState, side: "long" | "short", rawLeg: bigint): AdlMarketState | null {
  const oi = side === "long" ? m.oiLong : m.oiShort, raw = side === "long" ? m.rawLong : m.rawShort;
  if (rawLeg <= 0n || rawLeg > raw) return null;
  const oiRed = oi === 0n || raw === 0n ? 0n : rawLeg === raw ? oi : (rawLeg * oi) / raw;
  if (oiRed > oi) return null;
  return side === "long" ? { ...m, oiLong: oi - oiRed, rawLong: raw - rawLeg } : { ...m, oiShort: oi - oiRed, rawShort: raw - rawLeg };
}
/** Program.lean handleClearDeadLeg @ d5d3ee7 (:1918-1959), the side update only (the leg's PnL is settled before it):
 *  ACTIVE (`windDown` false): allowed only when the side's oi is 0 (else 118 nonzeroOi), burns the leg's raw basis.
 *  WINDDOWN: after windDownSlot + exitWindow (117 before — the caller checks the slot) ANY open leg: windDownCloseLegV2.
 *  null = rejected. */
export function clearDeadLegV2(m: AdlMarketState, side: "long" | "short", rawLeg: bigint, windDown: boolean): AdlMarketState | null {
  if (windDown) return windDownCloseLegV2(m, side, rawLeg);
  const oi = side === "long" ? m.oiLong : m.oiShort, raw = side === "long" ? m.rawLong : m.rawShort;
  if (rawLeg <= 0n || rawLeg > raw || oi !== 0n) return null;
  return side === "long" ? { ...m, rawLong: raw - rawLeg } : { ...m, rawShort: raw - rawLeg };
}
export type WindDownStep = { op: "clearDeadLeg"; side: "long" | "short"; leg: number; raw: bigint; oiClosed: bigint };
export type WindDownOrder = "longsFirst" | "shortsFirst" | ["long" | "short", number][];
/** The permissionless sequence that empties a WINDDOWN market past its exit window at d5d3ee7: one Op 13 per open leg.
 *  `longs` / `shorts` are the legs' rawBasis. `order` picks the legs ("longsFirst" default, "shortsFirst", or an explicit
 *  list of [side, index]); every order takes the same number of steps (the open legs). `done` = oi 0/0 and rawBasis 0/0
 *  (ResolveMarket then needs only activeLegs == 0). `done` is false when the legs do not add up to the side's raw basis:
 *  only the leg holding the whole remaining side snaps oi to 0, so a side whose legs sum to LESS than its rawBasis keeps
 *  raw basis (and possibly oi) that no instruction can remove. */
export function windDownPlanV2(m0: AdlMarketState, longs: bigint[], shorts: bigint[], order: WindDownOrder = "longsFirst"):
  { done: boolean; steps: WindDownStep[]; m: AdlMarketState; longs: bigint[]; shorts: bigint[] } {
  let m = { ...m0 }; const L = [...longs], S = [...shorts], steps: WindDownStep[] = [];
  const all = (side: "long" | "short", arr: bigint[]) => arr.map((_, i) => [side, i] as ["long" | "short", number]);
  const seq = order === "longsFirst" ? [...all("long", L), ...all("short", S)] : order === "shortsFirst" ? [...all("short", S), ...all("long", L)] : order;
  for (const [side, i] of seq) {
    const arr = side === "long" ? L : S;
    if (!(arr[i] > 0n)) continue;
    const n = windDownCloseLegV2(m, side, arr[i]);
    if (!n) break;
    steps.push({ op: "clearDeadLeg", side, leg: i, raw: arr[i], oiClosed: side === "long" ? m.oiLong - n.oiLong : m.oiShort - n.oiShort });
    m = n; arr[i] = 0n;
  }
  return { done: m.oiLong === 0n && m.oiShort === 0n && m.rawLong === 0n && m.rawShort === 0n, steps, m, longs: L, shorts: S };
}

// ---------------------------------------------------------------- HISTORY: a29033c / 1ec11db wind-down kernels
// Neither commit was deployed to mainnet and op 15 does not exist at d5d3ee7. Kept so the a29033c devnet evidence
// (lean-devnet/a29033c/) and the regression pre-states stay reproducible; nothing live calls them.
/** Program.lean handleForceClosePair @ a29033c (:2004-2022) on two SETTLED legs: q = min(capL, capS) with the side-total
 *  caps, each leg closed at its cap burns its whole rawBasis (sideCapAndRedU64), then bilateralReduceCore WITHOUT the
 *  "residual effective quantity > 0" rule. `error` 118 = side oi 0 (or rawBasis 0, not reachable for an open leg),
 *  103 = q == 0 (a cap-0 leg: ClearDeadLeg it) or an arithmetic guard — the same numbers as at 1ec11db. */
export function forceClosePairA29033c(m: AdlMarketState, legs: FriendlyLegs): { q: bigint; m: AdlMarketState; legs: FriendlyLegs } | { error: 103 | 118 } {
  if (legs.longRaw <= 0n || legs.shortRaw <= 0n || m.rawLong <= 0n || m.rawShort <= 0n || m.oiLong <= 0n || m.oiShort <= 0n) return { error: 118 };
  const capL = legCloseCapV2(legs.longRaw, m.oiLong, m.rawLong), capS = legCloseCapV2(legs.shortRaw, m.oiShort, m.rawShort);
  const q = min(capL, capS);
  if (q <= 0n) return { error: 103 };
  const redL = q === capL ? legs.longRaw : proportionalRawRed(q, legs.longRaw, m.rawLong, m.oiLong);
  const redS = q === capS ? legs.shortRaw : proportionalRawRed(q, legs.shortRaw, m.rawShort, m.oiShort);
  if (redL <= 0n || redS <= 0n || legs.longRaw < redL || legs.shortRaw < redS || m.rawLong < redL || m.rawShort < redS) return { error: 103 };
  const n = { oiLong: m.oiLong - q, oiShort: m.oiShort - q, rawLong: m.rawLong - redL, rawShort: m.rawShort - redS };
  if (n.oiLong > n.rawLong || n.oiShort > n.rawShort) return { error: 103 };
  return { q, m: n, legs: { longRaw: legs.longRaw - redL, shortRaw: legs.shortRaw - redS } };
}
/** Program.lean handleClearDeadLeg @ a29033c (:1920-1941) for a settled leg of `rawLeg` on `side`: allowed when the side's
 *  oi is 0, or — in WINDDOWN only — when the leg's close cap is 0 and oi <= rawSide - rawLeg. null = 118 nonzeroOi. */
export function clearDeadLegA29033c(m: AdlMarketState, side: "long" | "short", rawLeg: bigint, windDown: boolean): AdlMarketState | null {
  const oi = side === "long" ? m.oiLong : m.oiShort, raw = side === "long" ? m.rawLong : m.rawShort;
  if (rawLeg <= 0n || rawLeg > raw) return null;
  const cap = oi === 0n || raw === 0n ? 0n : oi === raw ? min(rawLeg, oi) : (rawLeg * oi) / raw; // not capped at oi there (same answer to "cap == 0")
  if (!(oi === 0n || (windDown && cap === 0n && oi <= raw - rawLeg))) return null;
  return side === "long" ? { ...m, rawLong: raw - rawLeg } : { ...m, rawShort: raw - rawLeg };
}
export type WindDownStepA29033c = { op: "clearDeadLeg"; side: "long" | "short"; leg: number; raw: bigint } | { op: "forceClosePair"; long: number; short: number; q: bigint };
/** The permissionless sequence that empties a WINDDOWN market past its exit window (a29033c): sweep every cap-0 leg with
 *  ClearDeadLeg, otherwise ForceClosePair the first open long / short pair. `done` = oi 0/0 and rawBasis 0/0 (ResolveMarket
 *  then passes). `longs` / `shorts` are the legs' rawBasis; the result's arrays are what is left of each. */
export function windDownPlanA29033c(m0: AdlMarketState, longs: bigint[], shorts: bigint[]): { done: boolean; steps: WindDownStepA29033c[]; m: AdlMarketState; longs: bigint[]; shorts: bigint[] } {
  let m = { ...m0 }; const L = [...longs], S = [...shorts], steps: WindDownStepA29033c[] = [];
  for (let guard = 0; guard < 10_000; guard++) {
    let moved = false;
    for (const [side, arr] of [["long", L], ["short", S]] as const) for (let i = 0; i < arr.length; i++) {
      if (arr[i] <= 0n) continue;
      const oi = side === "long" ? m.oiLong : m.oiShort, raw = side === "long" ? m.rawLong : m.rawShort;
      if (oi > 0n && legCloseCapV2(arr[i], oi, raw) > 0n) continue;
      const n = clearDeadLegA29033c(m, side, arr[i], true);
      if (n) { steps.push({ op: "clearDeadLeg", side, leg: i, raw: arr[i] }); m = n; arr[i] = 0n; moved = true; }
    }
    const li = L.findIndex((r) => r > 0n), si = S.findIndex((r) => r > 0n);
    if (li >= 0 && si >= 0) {
      const r = forceClosePairA29033c(m, { longRaw: L[li], shortRaw: S[si] });
      if (!("error" in r)) { steps.push({ op: "forceClosePair", long: li, short: si, q: r.q }); m = r.m; L[li] = r.legs.longRaw; S[si] = r.legs.shortRaw; moved = true; }
    }
    if (!moved) break;
  }
  return { done: m.oiLong === 0n && m.oiShort === 0n && m.rawLong === 0n && m.rawShort === 0n, steps, m, longs: L, shorts: S };
}
/** 1ec11db's ForceClosePair (Program.lean:1996-2046 there), kept ONLY to show what the S10 fix changed: both legs were
 *  sized by floor(rawLeg * adl / 1e9) with the STORED adl (itself floor(oi * 1e9 / raw)), no whole-leg burn. `stuck` =
 *  open interest is left and neither another ForceClosePair (needs both effective quantities > 0) nor ClearDeadLeg
 *  (needs effective 0 and oi <= rawSide - rawLeg) nor ResolveMarket (needs oi 0) is accepted. */
export function forceClosePair1ec11db(m: AdlMarketState, longRaw: bigint, shortRaw: bigint): { q: bigint; m: AdlMarketState; longRaw: bigint; shortRaw: bigint; longEff: bigint; shortEff: bigint; stuck: boolean } {
  const eff = (raw: bigint, oi: bigint, side: bigint) => (raw * deriveAdl(oi, side)) / ADL_ONE;
  const q = min(min(eff(longRaw, m.oiLong, m.rawLong), eff(shortRaw, m.oiShort, m.rawShort)), min(m.oiLong, m.oiShort));
  if (q <= 0n) return { q: 0n, m, longRaw, shortRaw, longEff: eff(longRaw, m.oiLong, m.rawLong), shortEff: eff(shortRaw, m.oiShort, m.rawShort), stuck: m.oiLong > 0n };
  const redL = proportionalRawRed(q, longRaw, m.rawLong, m.oiLong), redS = proportionalRawRed(q, shortRaw, m.rawShort, m.oiShort);
  const n = { oiLong: m.oiLong - q, oiShort: m.oiShort - q, rawLong: m.rawLong - redL, rawShort: m.rawShort - redS };
  const l = longRaw - redL, sh = shortRaw - redS, eL = eff(l, n.oiLong, n.rawLong), eS = eff(sh, n.oiShort, n.rawShort);
  const clr = (raw: bigint, e: bigint, oi: bigint, side: bigint) => raw > 0n && (oi === 0n || (e === 0n && oi <= side - raw));
  const stuck = (n.oiLong > 0n || n.oiShort > 0n) && !(eL > 0n && eS > 0n) && !clr(l, eL, n.oiLong, n.rawLong) && !clr(sh, eS, n.oiShort, n.rawShort);
  return { q, m: n, longRaw: l, shortRaw: sh, longEff: eL, shortEff: eS, stuck };
}
