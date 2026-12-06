/**
 * PURE planning logic of the round-4 unwind on percolator-lean e3e534d (scripts/lean-mainnet-r4-unwind.ts).
 * No RPC, no keys: every function maps chain state (already parsed) to a plan, so it is unit-tested
 * (tests/lean/unwind-plan.test.ts). Source lines refer to `git show e3e534d:Percolator/Program.lean`.
 *
 * The rules mirrored here:
 *   StartWindDown   (2035-2050)  any signer, market ACTIVE, `curSlot - lastOracleSlot > maxStaleness` (105 otherwise).
 *                                There is NO market-admin bypass at e3e534d.
 *   ForceClosePair  (2052-2138)  NO signer. Market WINDDOWN and `curSlot >= windDownSlot + exitWindow` (117 otherwise).
 *                                q = min(effL, effS, oiLong, oiShort), eff = floor(raw * adlSide / 1e9), an effective 0
 *                                counts as 1; raw burned = proportionalRawRed(q, ...). Both legs are settled first
 *                                (bad debt is written off, never rejected).
 *   ClearDeadLeg    (1989-2033)  NO signer. ACTIVE or WINDDOWN, only a leg on a side whose oi is 0.
 *   ResolveMarket   (2140-2160)  NO signer. WINDDOWN and oi = rawBasis = activeLegs = 0. No exit-window check.
 *   ClaimResolved   (2162-2195)  NO signer. RESOLVED, a FLAT leg: pays floor(posPnl * resolvedNum / resolvedDen).
 *   WithdrawCollateral (1121-1164) owner signs; only OPEN legs are checked for freshness, never the market status:
 *                                a flat portfolio withdraws its capital whatever state its former markets are in.
 */
import { ADL_ONE, POS_SCALE } from "./constants.js";
import { deriveAdl, proportionalRawRed, maxBilateralClose, applyClose, type AdlMarketState } from "./adl-heal.js";

const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const BPS = 10_000n;

// ------------------------------------------------------------------ staleness timing
export interface WindDownClock { status: "Active" | "WindDown" | "Resolved" | "Tombstoned" | string; lastOracleSlot: bigint; maxStaleness: bigint; exitWindow: bigint; windDownSlot: bigint }
export interface WindDownTiming {
  /** first slot at which StartWindDown is accepted (age > maxStaleness  <=>  slot >= lastOracleSlot + maxStaleness + 1) */
  startSlot: bigint;
  /** slots still to wait for StartWindDown, PROVIDED nobody updates the oracle meanwhile (0 = allowed now / already done) */
  slotsToStart: bigint;
  /** first slot at which ForceClosePair is accepted: windDownSlot + exitWindow (estimated from startSlot while ACTIVE) */
  forceCloseSlot: bigint;
  slotsToForceClose: bigint;
  /** current oracle age in slots */
  age: bigint;
  estimated: boolean;
}
/** When the permissionless wind-down opens. Every UpdateOracle (any adapter crank) moves `lastOracleSlot` and restarts the wait. */
export function windDownTiming(m: WindDownClock, curSlot: bigint): WindDownTiming {
  const age = curSlot >= m.lastOracleSlot ? curSlot - m.lastOracleSlot : 0n;
  if (m.status !== "Active") {
    const fc = m.windDownSlot + m.exitWindow;
    return { startSlot: m.windDownSlot, slotsToStart: 0n, forceCloseSlot: fc, slotsToForceClose: fc > curSlot ? fc - curSlot : 0n, age, estimated: false };
  }
  const startSlot = m.lastOracleSlot + m.maxStaleness + 1n;
  const slotsToStart = startSlot > curSlot ? startSlot - curSlot : 0n;
  // StartWindDown lands at max(startSlot, curSlot) at the earliest
  const fc = max(startSlot, curSlot) + m.exitWindow;
  return { startSlot, slotsToStart, forceCloseSlot: fc, slotsToForceClose: fc - curSlot, age, estimated: true };
}
export const slotsToSeconds = (slots: bigint, msPerSlot: number) => Math.round((Number(slots) * msPerSlot) / 1000);

// ------------------------------------------------------------------ pending (unsettled) leg PnL
/** What settleAndRefreshLeg would book for an open leg right now: gain = floor(raw * (k - entryK) / 1e6) (credited to
 *  posPnl, paid from the market's realizedPool), loss = ceil(raw * (entryK - k) / 1e6) (debited from capital). */
export function pendingLegPnl(raw: bigint, entryK: bigint, kSide: bigint): bigint {
  if (raw === 0n || kSide === entryK) return 0n;
  return kSide > entryK ? (raw * (kSide - entryK)) / POS_SCALE : -ceilDiv(raw * (entryK - kSide), POS_SCALE);
}
/** ceil(raw * mark / 1e6): the notional of `raw` position units in micro-USD. */
export const notionalAtMark = (raw: bigint, mark: bigint) => ceilDiv(raw * mark, POS_SCALE);

// ------------------------------------------------------------------ our own bilateral closes (Trade mode 1)
export interface PlanLeg { key: string; raw: bigint }
export interface OwnClose { long: string; short: string; qty: bigint }
/** Closes between OUR long legs and OUR short legs of one market (both owners sign): largest legs first, each
 *  `Trade mode=1` sized by the program's close caps. Returns what stays open afterwards — legs that face third parties. */
export function planOwnCloses(m0: AdlMarketState, ourLongs: PlanLeg[], ourShorts: PlanLeg[]): { closes: OwnClose[]; m: AdlMarketState; longs: PlanLeg[]; shorts: PlanLeg[] } {
  let m = { ...m0 };
  const L = ourLongs.map((x) => ({ ...x })).sort((a, b) => (b.raw > a.raw ? 1 : b.raw < a.raw ? -1 : 0));
  const S = ourShorts.map((x) => ({ ...x })).sort((a, b) => (b.raw > a.raw ? 1 : b.raw < a.raw ? -1 : 0));
  const closes: OwnClose[] = [];
  for (let guard = 0; guard < 64; guard++) {
    const l = L.find((x) => x.raw > 0n), s = S.find((x) => x.raw > 0n);
    if (!l || !s) break;
    const q = maxBilateralClose(m, { longRaw: l.raw, shortRaw: s.raw });
    if (q <= 0n) break;
    const r = applyClose(m, { longRaw: l.raw, shortRaw: s.raw }, q);
    if (!r) break;
    closes.push({ long: l.key, short: s.key, qty: q });
    m = r.m; l.raw = r.legs.longRaw; s.raw = r.legs.shortRaw;
  }
  return { closes, m, longs: L.filter((x) => x.raw > 0n), shorts: S.filter((x) => x.raw > 0n) };
}

// ------------------------------------------------------------------ collateral kept behind legs that face third parties
export interface ResidualLeg { side: "long" | "short"; raw: bigint }
/** Collateral to LEAVE in one of our portfolios while it still holds legs whose counterparties are third parties:
 *  max(imMult x totalIm, notionalBps of the legs' notional at the mark, floor). With notionalBps >= 10000 a LONG can
 *  never go bankrupt (its loss is bounded by its notional), so the hunters' winnings stay fully backed whatever the
 *  price does before the wind-down; a SHORT is covered up to a +notionalBps/100 % move. A flat portfolio keeps `floor`. */
export function residualKeep(a: { legs: ResidualLeg[]; mark: (leg: ResidualLeg) => bigint; totalIm: bigint; imMult: bigint; notionalBps: bigint; floor?: bigint }): bigint {
  const floor = a.floor ?? 0n;
  const open = a.legs.filter((l) => l.raw > 0n);
  if (!open.length) return floor;
  const notional = open.reduce((s, l) => s + notionalAtMark(l.raw, a.mark(l)), 0n);
  return max(max(a.imMult * a.totalIm, ceilDiv(notional * a.notionalBps, BPS)), floor);
}
/** Equity an OracleAmm LP must keep so that the vault can still TAKE OVER `thirdPartyNotional` of third-party open
 *  interest (a hunter closing through the matcher hands its position to the LP): the matcher rejects a fill with 603
 *  when ceil(postInv * price / 1e6) > equity * maxUtilBps / 1e4 / nMarkets (parsers.ts oracleAmmQuote), so
 *  equity >= notional * nMarkets * 1e4 / maxUtilBps, times `bufferBps` for price drift. maxUtilBps 0 = no cap (0). */
export function lpExitKeep(thirdPartyNotional: bigint, nMarkets: bigint, maxUtilBps: bigint, bufferBps: bigint = BPS): bigint {
  if (thirdPartyNotional <= 0n || maxUtilBps <= 0n || nMarkets <= 0n) return 0n;
  return ceilDiv(ceilDiv(thirdPartyNotional * nMarkets * BPS, maxUtilBps) * bufferBps, BPS);
}
/** WithdrawCollateral amount that leaves `keep` behind: only free capital can leave (lockedMm stays with its leg). */
export function withdrawable(capital: bigint, lockedMm: bigint, keep: bigint): bigint {
  const total = capital + lockedMm;
  return total > keep ? min(total - keep, capital) : 0n;
}

// ------------------------------------------------------------------ wind-down exit (e3e534d ForceClosePair / ClearDeadLeg)
/** e3e534d ForceClosePair on (long leg, short leg). `error`: 103 invalidParams / 118 nonzeroOi as the program returns them. */
export function forceClosePairE3(m: AdlMarketState, longRaw: bigint, shortRaw: bigint): { q: bigint; m: AdlMarketState; longRaw: bigint; shortRaw: bigint } | { error: 103 | 118 } {
  if (longRaw <= 0n || shortRaw <= 0n) return { error: 103 };
  const eff = (raw: bigint, oi: bigint, side: bigint) => { const e = (raw * deriveAdl(oi, side)) / ADL_ONE; return e === 0n ? 1n : e; };
  const q = min(min(eff(longRaw, m.oiLong, m.rawLong), eff(shortRaw, m.oiShort, m.rawShort)), min(m.oiLong, m.oiShort));
  if (q <= 0n) return { error: 118 };
  const redL = proportionalRawRed(q, longRaw, m.rawLong, m.oiLong), redS = proportionalRawRed(q, shortRaw, m.rawShort, m.oiShort);
  if (!(redL > 0n && redS > 0n && longRaw >= redL && shortRaw >= redS && m.rawLong >= redL && m.rawShort >= redS)) return { error: 103 };
  const n = { oiLong: m.oiLong - q, oiShort: m.oiShort - q, rawLong: m.rawLong - redL, rawShort: m.rawShort - redS };
  if (!(n.oiLong <= n.rawLong && n.oiShort <= n.rawShort)) return { error: 103 };
  return { q, m: n, longRaw: longRaw - redL, shortRaw: shortRaw - redS };
}
/** e3e534d ClearDeadLeg: only on a side whose oi is 0 (118 otherwise). */
export function clearDeadLegE3(m: AdlMarketState, side: "long" | "short", rawLeg: bigint): AdlMarketState | null {
  if (rawLeg <= 0n) return null;
  if (side === "long") return m.oiLong === 0n && m.rawLong >= rawLeg ? { ...m, rawLong: m.rawLong - rawLeg } : null;
  return m.oiShort === 0n && m.rawShort >= rawLeg ? { ...m, rawShort: m.rawShort - rawLeg } : null;
}
export type WindDownStepE3 =
  | { op: "forceClosePair"; long: string; short: string; q: bigint }
  | { op: "clearDeadLeg"; side: "long" | "short"; portfolio: string; raw: bigint };
export interface WindDownPlanE3 {
  /** oi = rawBasis = 0 on both sides and every leg flat: ResolveMarket is accepted */
  done: boolean;
  /** open interest / raw basis is left and no permissionless instruction is accepted (a blocker: needs owner-signed closes) */
  stuck: boolean;
  steps: WindDownStepE3[];
  m: AdlMarketState;
  longs: PlanLeg[]; shorts: PlanLeg[];
}
/** The permissionless instruction sequence that empties a market in WINDDOWN after the exit window: ForceClosePair
 *  largest-long against largest-short until one side's oi is 0, then ClearDeadLeg for what is left. With adl at ADL_ONE
 *  on both sides (raw == oi) every pair closes min(longRaw, shortRaw) and the sequence always ends empty. */
export function planWindDownE3(m0: AdlMarketState, longs0: PlanLeg[], shorts0: PlanLeg[], maxSteps = 512): WindDownPlanE3 {
  let m = { ...m0 };
  const L = longs0.filter((x) => x.raw > 0n).map((x) => ({ ...x })), S = shorts0.filter((x) => x.raw > 0n).map((x) => ({ ...x }));
  const steps: WindDownStepE3[] = [];
  const biggest = (xs: PlanLeg[]) => xs.filter((x) => x.raw > 0n).sort((a, b) => (b.raw > a.raw ? 1 : b.raw < a.raw ? -1 : a.key < b.key ? -1 : 1))[0];
  let stuck = false;
  while (steps.length < maxSteps) {
    const l = biggest(L), s = biggest(S);
    if (!l && !s) break;
    if (l && s && m.oiLong > 0n && m.oiShort > 0n) {
      const r = forceClosePairE3(m, l.raw, s.raw);
      if ("error" in r) { stuck = true; break; }
      steps.push({ op: "forceClosePair", long: l.key, short: s.key, q: r.q });
      m = r.m; l.raw = r.longRaw; s.raw = r.shortRaw;
      continue;
    }
    // one side has no open interest (or no leg) left: its dead legs are cleared one by one
    const dead: ["long" | "short", PlanLeg] | null = l && m.oiLong === 0n ? ["long", l] : s && m.oiShort === 0n ? ["short", s] : null;
    if (!dead) { stuck = true; break; }
    const n = clearDeadLegE3(m, dead[0], dead[1].raw);
    if (!n) { stuck = true; break; }
    steps.push({ op: "clearDeadLeg", side: dead[0], portfolio: dead[1].key, raw: dead[1].raw });
    m = n; dead[1].raw = 0n;
  }
  const longs = L.filter((x) => x.raw > 0n), shorts = S.filter((x) => x.raw > 0n);
  const empty = m.oiLong === 0n && m.oiShort === 0n && m.rawLong === 0n && m.rawShort === 0n;
  const done = empty && !longs.length && !shorts.length;
  return { done, stuck: stuck || (!done && steps.length < maxSteps), steps, m, longs, shorts };
}

// ------------------------------------------------------------------ phase, derived from chain state only
export type UnwindMarketPhase =
  | "active-fresh"        // ACTIVE, oracle not stale: StartWindDown = 105
  | "active-stale"        // ACTIVE, age > maxStaleness: StartWindDown accepted from anyone
  | "winddown-exit-window" // WINDDOWN, ForceClosePair = 117 until windDownSlot + exitWindow
  | "winddown-open"       // WINDDOWN, exit window over, open interest / legs left: ForceClosePair / ClearDeadLeg
  | "winddown-empty"      // WINDDOWN, oi = raw = activeLegs = 0: ResolveMarket
  | "resolved"            // RESOLVED: ClaimResolved for flat legs with posPnl, capital withdrawable
  | "tombstoned";
export function marketPhase(m: WindDownClock & { oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint; activeLegs: bigint }, curSlot: bigint): UnwindMarketPhase {
  if (m.status === "Tombstoned") return "tombstoned";
  if (m.status === "Resolved") return "resolved";
  if (m.status === "Active") return windDownTiming(m, curSlot).slotsToStart === 0n ? "active-stale" : "active-fresh";
  const empty = m.oiLong === 0n && m.oiShort === 0n && m.rawBasisLong === 0n && m.rawBasisShort === 0n && m.activeLegs === 0n;
  if (empty) return "winddown-empty";
  return curSlot >= m.windDownSlot + m.exitWindow ? "winddown-open" : "winddown-exit-window";
}

// ------------------------------------------------------------------ expected proceeds
export interface OurPortfolioValue { capital: bigint; lockedMm: bigint; posPnl: bigint; pendingPnl: bigint }
/** capital + locked margin + realised-but-unpaid posPnl + unsettled PnL of open legs (a gain is paid out of the market's
 *  realizedPool, pro rata when the pool is short, so `gainHaircut` (num, den) scales the positive part). */
export function expectedPortfolioProceeds(p: OurPortfolioValue, gainHaircut: { num: bigint; den: bigint } = { num: 1n, den: 1n }): bigint {
  const cut = (x: bigint) => (gainHaircut.den === 0n ? 0n : (x * gainHaircut.num) / gainHaircut.den);
  const gains = cut(p.posPnl + (p.pendingPnl > 0n ? p.pendingPnl : 0n));
  const loss = p.pendingPnl < 0n ? -p.pendingPnl : 0n;
  const base = p.capital + p.lockedMm;
  return (base > loss ? base - loss : 0n) + gains;
}
/** The quote an insurance receipt's shares pay right now: floor(shares * insurance / totalInsShares). */
export const receiptPayout = (shares: bigint, insurance: bigint, totalShares: bigint) => (totalShares === 0n ? 0n : (shares * insurance) / totalShares);
