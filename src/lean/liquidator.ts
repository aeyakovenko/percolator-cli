/**
 * LIQUIDATOR + REFRESHER keeper — the pure part: an exact port of the program's settlement / liquidation arithmetic on
 * parsed account state, the per-leg health evaluation, the liquidation policy and the per-tick selection. No RPC, no
 * signing (scripts/_lean-liquidator.ts does the I/O). Everything here is unit-tested (tests/lean/liquidator.test.ts),
 * including a replay of real devnet transactions (tests/lean/fixtures/liquidator-devnet.json).
 *
 * Source: percolator-lean e3e534d (core binary identical at 217e27a), Percolator/Program.lean:
 *   settleAndRefreshLeg :662-691   settleFirewallLoss :625-651   writeOffShortfall :593-602   creditMarketFromLoser :489-501
 *   realizeWinnerPnl :535-580      realizeFrontedPnl :502-520    syncLegMargins :446-483      handleLiquidate :1793-1990
 *   handleRefreshLeg :1310-1375 (optFlag 2 = bankrupt probe)     verifyLegFreshAgainstMkt :236-262
 *
 * WHY THIS KEEPER EXISTS (markets with maxFrontBps > 0): a winner's RefreshLeg is paid from the market's realizedPool R_m
 * and, when R_m < totalPosPnl, FRONTED from the market's insurance (insFronted grows). The front is repaid when the
 * losers settle (creditMarketFromLoser repays insFronted first). A loser that goes bankrupt before it settles makes the
 * program write the fronted amount off against insurance (writeOffShortfall). Defences, both permissionless:
 *   1. RefreshLeg the LOSING legs so the front is repaid while the loser can still pay;
 *   2. Liquidate a leg as soon as equity < maintenance margin, i.e. before its loss exceeds what it can pay.
 *
 * WHAT A LEG'S EQUITY IS (handleLiquidate :1841-1868): after settling the leg at the live K,
 *     eq = portfolio.capital (shared free capital) + leg.lockedMm + leg.posPnl      liquidatable iff shortfall > 0 || eq < cachedMm
 * Other legs' lockedMm is NOT counted (per-leg firewall). Every OTHER open leg of the victim must be refreshed in the same
 * slot (or carry a live bankrupt probe), and those refreshes move the shared capital first — so the evaluation simulates
 * the siblings in the order the transaction will run them, then the target.
 *
 * MODE 0 ALWAYS BREAKS ADL (Tier 3, :1949-1978): it removes the closed quantity from BOTH sides' open interest but the
 * raw basis only from the victim's side, so the OPPOSITE side is left with oi < rawBasis, i.e. adl < ADL_ONE — for every
 * mode-0 close, solvent or not (unit-tested). While adl != ADL_ONE the market's insurance cannot be withdrawn
 * (WithdrawInsurance 118) and no winner is fronted. Mode 1 (takeover into the liquidator's own portfolio) keeps oi,
 * rawBasis and adl bit-for-bit but needs shortfall == 0 and enough capital in the liquidator's portfolio (IM of the
 * position). Hence the policy: bankrupt legs -> mode 0 (the only way); solvent legs -> mode 1 when a liquidator
 * portfolio is configured, else mode 0 subject to `solventPolicy` and the dust threshold (see `decideLiquidation`).
 */
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { ADL_ONE, BPS_DEN, POS_SCALE, SIDE, STATUS, MktOff, PflOff, LegOff, MAX_LEGS, MAGIC, PORTFOLIO_SIZE } from "./constants.js";
import { ADL_MIN, effQtyCeil, legCloseCapExact, marginWithAdlFloor, type CoreMath } from "./core-42efdfa.js";
import { parseMarket, parsePortfolio } from "./parsers.js";
import { RAMP_FRONT_COOLDOWN } from "./oracle-clamp.js";
import { deriveAdl } from "./adl-heal.js";
import { LEAN_ABI, kScaleOf, wrapAdd64, type LeanAbi } from "./abi.js";

export const U64_MAX = (1n << 64n) - 1n;
/** Byte offsets the shared parsers do not expose (Layout.lean:137, :203). */
export const MKT_DEFICIT_MODE_OFF = 5;
export const LEG_BANKRUPT_MARK_OFF = 2;

// ---------------------------------------------------------------- state
export interface MktState {
  /** core ABI of the market (absent = "r4"). Drives S1(a): on an ABI with caps.mode0NeedsShortfall (v2) Liquidate mode 0
   *  fails 103 on a solvent leg. The WINNER side of fronting is not keyed on the ABI (maxFrontBps / insFronted below,
   *  same realizeWinnerPnl on r4 and v2 @ 1ec11db); the LOSER side is (caps.frontLoss): r4 writes an unpaid front off
   *  in the bankrupt settlement and stamps the ramp on every repay, v2 @ 1ec11db does neither (see simSettleLeg). */
  abi?: LeanAbi;
  /** the arithmetic of the core that owns the market (absent = "adlFloor": every core up to 08abab6 / 8dc1bbe).
   *  "exactCeil" = percolator-lean 42efdfa (core-42efdfa.ts): margins from ceil(rawB * oi / raw) + the ADL dust margin,
   *  the partial-liquidation remainder gated on floor(rawB * oi / raw) > 0, and a mode-0 close that would leave a side
   *  under adl 1e6 winds the market down instead of ADL-ing it. Identical on a side that was never ADL-reduced. */
  coreMath?: CoreMath;
  /** 55c7815 (V2_REV_CAPS.liqSameSideGuard): a mode-0 close that takes the whole remaining OI while its own side keeps
   *  other legs winds the market down instead of zeroing both sides' OI. Absent = false. */
  liqSameSideGuard?: boolean;
  key: string; marketId: bigint; status: number;
  markPrice: bigint; lastOracleSlot: bigint; maxStaleness: bigint; lastRampSlot: bigint;
  imBps: bigint; mmBps: bigint; liqFeeBps: bigint; maxMoveBps: bigint; minMm: bigint; maxFrontBps: bigint;
  realizedPool: bigint; insurance: bigint; insFronted: bigint; totalPosPnl: bigint;
  oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint;
  adlLong: bigint; adlShort: bigint; kLong: bigint; kShort: bigint; deficitMode: number;
  /** wind-down bookkeeping (optional: only the wind-down simulation / planner read them; absent = 0) */
  windDownSlot?: bigint; exitWindow?: bigint; activeLegs?: bigint;
  /** v2 @ a603814 only (caps.badDebt "buffer"; absent = 0): the market's bad-debt buffer and its three WRAPPING flow
   *  counters (cumFronted / cumRepaid / cumBadDebtPaid, mod 2^64) */
  buffer?: bigint; cumFronted?: bigint; cumRepaid?: bigint; cumBadDebtPaid?: bigint;
}
export interface LegState {
  index: number; side: number; market: string; marketId: bigint;
  rawBasis: bigint; entryK: bigint; posPnl: bigint; cachedMm: bigint; cachedIm: bigint; lastRefreshSlot: bigint; lockedMm: bigint;
  bankruptMark: number;
}
export interface PflState {
  key: string; owner: string; dex: string;
  capital: bigint; totalLockedMm: bigint; totalMm: bigint; totalIm: bigint;
  legs: LegState[];
}

export function marketState(key: PublicKey | string, b: Buffer, coreMath?: CoreMath, liqSameSideGuard?: boolean): MktState {
  const m = parseMarket(b);
  return {
    abi: m.abi, ...(coreMath === undefined ? {} : { coreMath }), ...(liqSameSideGuard ? { liqSameSideGuard } : {}),
    key: typeof key === "string" ? key : key.toBase58(), marketId: m.marketId, status: m.status,
    markPrice: m.markPrice, lastOracleSlot: m.lastOracleSlot, maxStaleness: m.maxStaleness, lastRampSlot: m.lastRampSlot,
    imBps: m.imBps, mmBps: m.mmBps, liqFeeBps: m.liqFeeBps, maxMoveBps: m.maxMoveBps, minMm: m.minMm, maxFrontBps: m.maxFrontBps,
    realizedPool: m.realizedPool, insurance: m.insurance, insFronted: m.insFronted, totalPosPnl: m.totalPosPnl,
    oiLong: m.oiLong, oiShort: m.oiShort, rawBasisLong: m.rawBasisLong, rawBasisShort: m.rawBasisShort,
    adlLong: m.adlLong, adlShort: m.adlShort, kLong: m.kLong, kShort: m.kShort, deficitMode: m.deficitMode,
    // v2 only: the r4 MktState is frozen by the golden fixture (tests/lean/fixtures/r4-golden.json)
    ...(m.abi === "v2" ? { windDownSlot: m.windDownSlot, exitWindow: m.exitWindow, activeLegs: m.activeLegs,
      buffer: m.buffer ?? 0n, cumFronted: m.cumFronted ?? 0n, cumRepaid: m.cumRepaid ?? 0n, cumBadDebtPaid: m.cumBadDebtPaid ?? 0n } : {}),
  };
}
export function portfolioState(key: PublicKey | string, b: Buffer): PflState {
  const p = parsePortfolio(b);
  return {
    key: typeof key === "string" ? key : key.toBase58(), owner: p.owner.toBase58(), dex: p.dex.toBase58(),
    capital: p.capital, totalLockedMm: p.totalLockedMm, totalMm: p.totalMm, totalIm: p.totalIm,
    legs: p.legs.map((l) => ({
      index: l.index, side: l.side, market: l.market.toBase58(), marketId: l.marketId, rawBasis: l.rawBasis, entryK: l.entryK,
      posPnl: l.posPnl, cachedMm: l.cachedMm, cachedIm: l.cachedIm, lastRefreshSlot: l.lastRefreshSlot, lockedMm: l.lockedMm,
      bankruptMark: b.readUInt8(PflOff.headerSize + l.index * PflOff.legStride + LEG_BANKRUPT_MARK_OFF),
    })),
  };
}
export const cloneMkt = (m: MktState): MktState => ({ ...m });
export const clonePfl = (p: PflState): PflState => ({ ...p, legs: p.legs.map((l) => ({ ...l })) });
/** Legs the program's freshness loop covers (active, side != FLAT) — checkAllLegsFreshLoop :316-333. */
export const openLegStates = (p: PflState) => p.legs.filter((l) => l.side !== SIDE.FLAT);

const magicBytes = () => { const b = Buffer.alloc(4); b.writeUInt32LE(MAGIC.PORTFOLIO, 0); return bs58.encode(b); };
/** getProgramAccounts filters for "a Portfolio whose leg slot `slot` is on `market`" (leg market key at header + slot x stride + 16). */
export function portfolioLegFilters(market: PublicKey, slot: number) {
  if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_LEGS) throw new RangeError(`portfolioLegFilters: slot ${slot} out of range`);
  return [
    { dataSize: PORTFOLIO_SIZE },
    { memcmp: { offset: PflOff.magic, bytes: magicBytes() } },
    { memcmp: { offset: PflOff.headerSize + slot * PflOff.legStride + LegOff.market, bytes: market.toBase58() } },
  ];
}
/** getProgramAccounts filters for "every Portfolio of this DEX" (the fallback scan). */
export function portfolioDexFilters(dex: PublicKey) {
  return [{ dataSize: PORTFOLIO_SIZE }, { memcmp: { offset: PflOff.magic, bytes: magicBytes() } }, { memcmp: { offset: PflOff.dex, bytes: dex.toBase58() } }];
}

// ---------------------------------------------------------------- arithmetic (program kernels)
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);
const mulDiv = (a: bigint, b: bigint, d: bigint) => (a * b) / d;
const mulDivCeil = (a: bigint, b: bigint, d: bigint) => (a * b + d - 1n) / d;
const sat = (x: bigint) => (x > U64_MAX ? U64_MAX : x);
/** computeMarginWithFloor :223-226 */
export function marginWithFloor(effQty: bigint, mark: bigint, bps: bigint, floor: bigint): bigint {
  if (effQty === 0n) return 0n;
  const r = mulDivCeil(mulDivCeil(effQty, mark, POS_SCALE), bps, BPS_DEN);
  return r < floor ? floor : r;
}
/** deriveAdlU64 :397-399 */
export { deriveAdl } from "./adl-heal.js"; // single source (identical to Program.lean deriveAdlU64)
/** proportionalOiForRawU64 :426-432 */
export function proportionalOiForRaw(rawClose: bigint, oiSide: bigint, rawSide: bigint): bigint {
  if (oiSide === 0n || rawSide === 0n) return 0n;
  if (oiSide === rawSide) return min(rawClose, oiSide);
  const c = mulDivCeil(rawClose, oiSide, rawSide);
  return min(c === 0n ? 1n : c, oiSide);
}
const kOf = (m: MktState, side: number) => (side === SIDE.LONG ? m.kLong : m.kShort);
const adlOf = (m: MktState, side: number) => (side === SIDE.LONG ? m.adlLong : m.adlShort);
/** Effective (post-ADL) quantity of a leg: legEffectiveQty :434-439 */
const oiOf = (m: MktState, side: number) => (side === SIDE.LONG ? m.oiLong : m.oiShort);
const rawOf = (m: MktState, side: number) => (side === SIDE.LONG ? m.rawBasisLong : m.rawBasisShort);
const exact = (m: MktState) => m.coreMath === "exactCeil";
/** effective quantity of `rawB` on `side` as the market's core measures it (08abab6: floor(rawB * adl / 1e9); 42efdfa: effQtyCeil) */
const effOfRaw = (m: MktState, side: number, rawB: bigint) => (exact(m) ? effQtyCeil(rawB, oiOf(m, side), rawOf(m, side)) : mulDiv(rawB, adlOf(m, side), ADL_ONE));
/** maintenance / initial margin of an effective quantity on `side` (42efdfa adds the ADL dust margin on a reduced side) */
const marginOfEff = (m: MktState, side: number, eff: bigint, bps: bigint) => (exact(m) ? marginWithAdlFloor(eff, oiOf(m, side), rawOf(m, side), m.markPrice, bps, m.minMm) : marginWithFloor(eff, m.markPrice, bps, m.minMm));
/** Effective (post-ADL) quantity of a leg: legEffectiveQty :434-439 (42efdfa: Kernels.sideEffQty) */
export const legEffQty = (m: MktState, l: Pick<LegState, "side" | "rawBasis">) => (l.side === SIDE.FLAT || l.rawBasis === 0n ? 0n : effOfRaw(m, l.side, l.rawBasis));
/** Notional of a leg at the mark, quote atoms (ceil, as the liquidation fee base). */
export const legNotional = (m: MktState, l: Pick<LegState, "side" | "rawBasis">) => mulDivCeil(legEffQty(m, l), m.markPrice, POS_SCALE);
/** Unsettled PnL of a leg at the market's current K: > 0 gain (floor), < 0 loss (ceil) — settleAndRefreshLeg :670-677. */
export function unsettledPnl(m: MktState, l: Pick<LegState, "side" | "rawBasis" | "entryK">): bigint {
  if (l.side === SIDE.FLAT || l.rawBasis === 0n) return 0n;
  const k = kOf(m, l.side);
  const d = POS_SCALE * kScaleOf(m.abi);   // d6d9c11: K carries K_SCALE extra digits
  if (k > l.entryK) return sat(mulDiv(l.rawBasis, k - l.entryK, d));
  if (l.entryK > k) return -sat(mulDivCeil(l.rawBasis, l.entryK - k, d));
  return 0n;
}

// ---------------------------------------------------------------- settlement (mutating simulation)
export interface SettleResult {
  /** false = RefreshLeg would REVERT with insufficientMargin 107 (bad debt and allowBankrupt = false); state is then untouched */
  ok: boolean;
  gain: bigint; loss: bigint;
  /** uncollectible part of the loss BEFORE the fronted write-off (loss - posPnl - capital - lockedMm, floored at 0) */
  badDebt: bigint;
  /** part of badDebt written off against insFronted (= insurance that is gone for good). ALWAYS 0 on v2 @ 1ec11db: the
   *  unpaid front stays in insFronted there (see `frontUnpaid`). */
  writtenOff: bigint;
  /** what the program returns as `shortfall` (r4: badDebt - writtenOff; v2: badDebt): bad debt -> ADL / deficitMode */
  shortfall: bigint;
  /** insFronted repaid into insurance by this settlement */
  repaid: bigint;
  /** newly fronted from insurance to this (winning) leg */
  fronted: bigint;
  /** paid into capital from realizedPool / insurance */
  realized: bigint;
  /** the settlement stamped lastRampSlot (r4: repay or bankruptcy; v2 @ 1ec11db: bankruptcy only) */
  rampStamped: boolean;
  /** v2 @ a603814 only (undefined on r4): what the market's buffer paid of `badDebt` (min(badDebt, buffer)); it repays
   *  insFronted first, the rest goes to R_m. `shortfall` stays the GROSS bad debt (what the program returns / logs). */
  bufferPaid?: bigint;
  /** v2 @ a603814 only: this settlement left the buffer at 0 on an ACTIVE market, which put the market into WINDDOWN
   *  (status and windDownSlot are already updated on the simulated market) */
  windDownTriggered?: boolean;
  /** insFronted still outstanding after a BANKRUPT settlement (0 otherwise). On v2 @ 1ec11db this is the insurance the
   *  market's insurance is out of until later losers repay it or the market is resolved (then it is gone for good). At
   *  1ec11db it no longer blocks anything: the rest of the insurance stays withdrawable. On r4 the same loss is `writtenOff`. */
  frontUnpaid: bigint;
}

/** syncLegMargins :446-483 (cachedMm/Im at the mark, lockedMm rebalanced against the shared free capital). */
export function simSyncLegMargins(m: MktState, p: PflState, leg: LegState, curSlot: bigint): void {
  const eff = legEffQty(m, leg);
  // v2 @ 1ec11db (caps.activeLegMinMargin, syncLegMargins :464-467): an open leg (side != FLAT, rawBasis > 0) carries at
  // least minMm of MM and IM even when its effective quantity floors to 0 (r4: 0 there)
  const floorActive = LEAN_ABI[m.abi ?? "r4"].caps.activeLegMinMargin && leg.side !== SIDE.FLAT && leg.rawBasis > 0n;
  const fl = (x: bigint) => (floorActive && x < m.minMm ? m.minMm : x);
  const newMm = fl(marginOfEff(m, leg.side, eff, m.mmBps));
  const newIm = fl(marginOfEff(m, leg.side, eff, m.imBps));
  p.totalMm = (p.totalMm >= leg.cachedMm ? p.totalMm - leg.cachedMm : 0n) + newMm;
  p.totalIm = (p.totalIm >= leg.cachedIm ? p.totalIm - leg.cachedIm : 0n) + newIm;
  leg.cachedMm = newMm; leg.cachedIm = newIm; leg.lastRefreshSlot = curSlot; leg.bankruptMark = 0;
  if (leg.lockedMm > newMm) {
    const rel = leg.lockedMm - newMm;
    leg.lockedMm = newMm; p.totalLockedMm -= rel; p.capital += rel;
  } else if (newMm > leg.lockedMm) {
    const topUp = min(newMm - leg.lockedMm, p.capital);
    if (topUp > 0n) { p.capital -= topUp; p.totalLockedMm += topUp; leg.lockedMm += topUp; }
  }
}

/** realizeWinnerPnl :535-580 with forceHaircut = false. Returns the posPnl left on the leg; `out` collects what moved. */
function simRealizeWinner(m: MktState, p: PflState, posPnl: bigint, curSlot: bigint, out: { fronted: bigint; realized: bigint }): bigint {
  if (posPnl === 0n) return 0n;
  const haircut = (x: bigint) => (m.totalPosPnl === 0n || x === 0n || m.realizedPool === 0n ? 0n : mulDiv(x, min(m.realizedPool, m.totalPosPnl), m.totalPosPnl));
  const buf = LEAN_ABI[m.abi ?? "r4"].caps.badDebt === "buffer";
  // 06b4f17 realizeWinnerPnl :583-584 (caps.windDownPayout "claim"): off an ACTIVE market NOTHING is paid here, whatever
  // is open — the gain stays pending until ResolveMarket + ClaimResolved (simClaimResolved)
  if (LEAN_ABI[m.abi ?? "r4"].caps.windDownPayout === "claim" && m.status !== STATUS.ACTIVE) return posPnl;
  // a603814 realizeWinnerPnl :564-575: the escrow is keyed on status != ACTIVE (every wind-down), not on deficitMode
  if (buf ? m.status !== STATUS.ACTIVE : m.deficitMode !== 0) {
    if (m.rawBasisLong > 0n || m.rawBasisShort > 0n) return posPnl;
    const pay = haircut(posPnl);
    if (pay > 0n) { m.realizedPool -= pay; p.capital += pay; out.realized += pay; }
    m.totalPosPnl -= posPnl;
    if (!buf && m.totalPosPnl === 0n) m.deficitMode = 0;
    return 0n;
  }
  if (m.realizedPool >= m.totalPosPnl && m.totalPosPnl > 0n) {
    const pay = haircut(posPnl);
    if (pay > 0n) { m.realizedPool -= pay; p.capital += pay; out.realized += pay; }
    m.totalPosPnl -= posPnl;
    return 0n;
  }
  const notRamping = m.lastRampSlot === 0n || curSlot < m.lastRampSlot || curSlot - m.lastRampSlot > RAMP_FRONT_COOLDOWN;
  // a603814 :585-599: no ramp cooldown and no ADL gate (the market is ACTIVE here: the escrow branch took every other status)
  if (m.maxFrontBps > 0n && m.totalPosPnl > 0n && (buf || (notRamping && m.status === STATUS.ACTIVE && m.adlLong === ADL_ONE && m.adlShort === ADL_ONE))) {
    const nav = m.insurance + m.insFronted;
    const capIns = m.maxFrontBps === BPS_DEN ? nav : mulDiv(nav, m.maxFrontBps, BPS_DEN);
    const availIns = capIns > m.insFronted ? min(capIns - m.insFronted, m.insurance) : 0n;
    if (m.realizedPool + availIns >= m.totalPosPnl && posPnl <= m.totalPosPnl) {
      const fromR = min(posPnl, m.realizedPool), fromIns = posPnl - fromR;
      m.realizedPool -= fromR;
      if (fromIns > 0n) { m.insurance -= fromIns; m.insFronted += fromIns; out.fronted += fromIns; if (buf) m.cumFronted = wrapAdd64(m.cumFronted ?? 0n, fromIns); }
      p.capital += posPnl; out.realized += posPnl;
      m.totalPosPnl -= posPnl;
      return 0n;
    }
  }
  return posPnl;
}

/**
 * settleAndRefreshLeg :662-691 on (market, portfolio, leg) — MUTATES all three unless it returns ok = false.
 * `allowBankrupt = false` is RefreshLeg / Trade (bad debt reverts), `true` is Liquidate.
 */
export function simSettleLeg(m: MktState, p: PflState, leg: LegState, curSlot: bigint, allowBankrupt: boolean): SettleResult {
  const r: SettleResult = { ok: true, gain: 0n, loss: 0n, badDebt: 0n, writtenOff: 0n, shortfall: 0n, repaid: 0n, fronted: 0n, realized: 0n, rampStamped: false, frontUnpaid: 0n };
  const r4Loss = LEAN_ABI[m.abi ?? "r4"].caps.frontLoss === "atBankruptcy";
  const buf = LEAN_ABI[m.abi ?? "r4"].caps.badDebt === "buffer";
  let posPnl = leg.posPnl;
  if (leg.side !== SIDE.FLAT && leg.rawBasis > 0n) {
    const k = kOf(m, leg.side);
    if (k > leg.entryK) {
      const rawGain = sat(mulDiv(leg.rawBasis, k - leg.entryK, POS_SCALE * kScaleOf(m.abi)));
      const gain = min(rawGain, min(U64_MAX - posPnl, U64_MAX - m.totalPosPnl));          // satAddGain :609-613
      m.totalPosPnl += gain; posPnl += gain; r.gain = gain;
    } else if (leg.entryK > k) {
      const loss = sat(mulDivCeil(leg.rawBasis, leg.entryK - k, POS_SCALE * kScaleOf(m.abi)));
      r.loss = loss;
      const burned = min(loss, posPnl);
      const rem1 = loss - burned;
      const freeDeb = min(rem1, p.capital);
      const rem2 = rem1 - freeDeb;
      const lockDeb = min(rem2, leg.lockedMm);
      const badDebt = rem2 - lockDeb;
      if (badDebt > 0n && !allowBankrupt) return { ...r, ok: false, badDebt };               // writeOffShortfall :595 -> 107
      const prevFronted = m.insFronted;
      posPnl -= burned; m.totalPosPnl -= burned;
      p.capital -= freeDeb;
      leg.lockedMm -= lockDeb; p.totalLockedMm -= lockDeb;
      // r4 (e3e534d writeOffShortfall): the bad debt is first written off against insFronted. v2 @ 1ec11db (writeOffShortfall :602-606): no
      // write-off, the whole bad debt is the shortfall and latches deficitMode.
      const wo = r4Loss ? min(badDebt, m.insFronted) : 0n;
      m.insFronted -= wo;
      const sf = badDebt - wo;
      if (sf > 0n && !buf) m.deficitMode = 1;
      // a603814 writeOffShortfall :613-623: the market's buffer pays min(sf, buffer), credited like a loser's payment
      // (BEFORE the loser's own capDeb, same creditMarketFromLoser: insFronted first, then R_m)
      const bufPaid = buf ? min(sf, m.buffer ?? 0n) : 0n;
      if (buf) { r.bufferPaid = bufPaid; r.windDownTriggered = false; }
      if (bufPaid > 0n) { m.buffer = (m.buffer ?? 0n) - bufPaid; m.cumBadDebtPaid = wrapAdd64(m.cumBadDebtPaid ?? 0n, bufPaid); }
      const capDeb = freeDeb + lockDeb + bufPaid;                                            // creditMarketFromLoser :515-526
      const repay = min(capDeb, m.insFronted);
      m.insFronted -= repay; m.insurance += repay; m.realizedPool += capDeb - repay;
      if (buf && repay > 0n) m.cumRepaid = wrapAdd64(m.cumRepaid ?? 0n, repay);
      r.badDebt = badDebt; r.writtenOff = wo; r.shortfall = sf; r.repaid = repay;
      if (badDebt > 0n) r.frontUnpaid = m.insFronted;
      if (buf) {
        // settleAndRefreshLeg :697-703: a bad-debt charge that leaves the buffer at 0 on an ACTIVE market (ALSO an exact
        // cover, ALSO a market without a buffer) winds it down in this instruction — before the winner branch below
        if (sf > 0n && m.status === STATUS.ACTIVE && (m.buffer ?? 0n) === 0n) {
          m.status = STATUS.WINDDOWN; r.windDownTriggered = true;
          // 06b4f17 :706-709 stores the status only: Market.windDownSlot is a dead field there (caps.exitWindow false, #133.4)
          if (LEAN_ABI[m.abi ?? "r4"].caps.exitWindow) m.windDownSlot = curSlot;
        }
      }
      // ramp stamp: r4 on a bankruptcy or any settlement that lowered insFronted; none on v2 @ a603814 (no lastRampSlot)
      else if (sf > 0n || (r4Loss && m.insFronted < prevFronted)) { m.lastRampSlot = curSlot; r.rampStamped = true; }
    }
    leg.entryK = k;
  }
  leg.posPnl = simRealizeWinner(m, p, posPnl, curSlot, r);
  simSyncLegMargins(m, p, leg, curSlot);
  return r;
}

/** RefreshLeg optFlag 2 (:1352-1367): would the bankrupt probe pass against the current state? (no balances move) */
export function probeWouldPass(m: MktState, p: PflState, leg: LegState): boolean {
  if (leg.side === SIDE.FLAT || leg.rawBasis === 0n) return false;
  const k = kOf(m, leg.side);
  if (!(leg.entryK > k)) return false;
  return sat(mulDivCeil(leg.rawBasis, leg.entryK - k, POS_SCALE * kScaleOf(m.abi))) > leg.posPnl + p.capital + leg.lockedMm;
}

// ---------------------------------------------------------------- liquidation (mutating simulation)
export interface LiqSim {
  /** the instruction would succeed */
  ok: boolean;
  /** program error it would fail with (name from LEAN_ERRORS) */
  err?: "invalidStatus" | "oracleStale" | "invalidSide" | "positionHealthy" | "invalidParams" | "insufficientMargin" | "adlHaircutActive";
  settle: SettleResult;
  /** equity / maintenance margin of the leg right after the settle (what :1868 compares) */
  eq: bigint; mm: bigint; deficit: bigint;
  /** eq < mm || shortfall > 0 */
  liquidatable: boolean;
  rawClose: bigint; remRaw: bigint; notional: bigint; maxFee: bigint; liqFee: bigint;
  /** market adl after the instruction (mode 1 leaves them unchanged) */
  adlLongAfter: bigint; adlShortAfter: bigint;
  /** v2 S1(a): the failure is "mode 0 on a SOLVENT liquidatable leg" (invalidParams 103) — the leg can only be taken over (mode 1) */
  mode0Solvent?: boolean;
}
/** S1(a) applies to this market: Liquidate mode 0 needs shortfall > 0. */
export const mode0NeedsShortfall = (m: Pick<MktState, "abi">): boolean => LEAN_ABI[m.abi ?? "r4"].caps.mode0NeedsShortfall;

/**
 * handleLiquidate :1793-1990 for the VICTIM side (the takeover liquidator's own portfolio in mode 1 is not modelled —
 * the script checks its capital separately and always simulates the transaction on the RPC before sending).
 * The victim's other legs must already have been simulated (`evaluateLeg` does that). MUTATES m / p / leg.
 */
export function simLiquidate(m: MktState, p: PflState, leg: LegState, curSlot: bigint, opts: { mode?: 0 | 1; reqQty?: bigint } = {}): LiqSim {
  const mode = opts.mode ?? 0, reqQty = opts.reqQty ?? 0n;
  const zero: SettleResult = { ok: true, gain: 0n, loss: 0n, badDebt: 0n, writtenOff: 0n, shortfall: 0n, repaid: 0n, fronted: 0n, realized: 0n, rampStamped: false, frontUnpaid: 0n };
  const fail = (err: LiqSim["err"], partial: Partial<LiqSim> = {}): LiqSim => ({
    ok: false, err, settle: zero, eq: 0n, mm: 0n, deficit: 0n, liquidatable: false, rawClose: 0n, remRaw: leg.rawBasis, notional: 0n, maxFee: 0n, liqFee: 0n,
    adlLongAfter: m.adlLong, adlShortAfter: m.adlShort, ...partial,
  });
  if (m.status !== STATUS.ACTIVE) return fail("invalidStatus");
  if ((curSlot >= m.lastOracleSlot ? curSlot - m.lastOracleSlot : 0n) > m.maxStaleness) return fail("oracleStale");
  if (leg.side === SIDE.FLAT || leg.rawBasis === 0n) return fail("invalidSide");
  const side = leg.side, rawB = leg.rawBasis;

  // a603814 handleLiquidate :1846: mode 1 settles with allowBankrupt = false — a bankrupt leg fails 107 there before
  // anything moves (r4 settles it and fails 107 at the takeover check: the same error, the same rollback)
  const bufAbi = LEAN_ABI[m.abi ?? "r4"].caps.badDebt === "buffer";
  const settle = simSettleLeg(m, p, leg, curSlot, !(bufAbi && mode === 1));
  if (!settle.ok) return fail("insufficientMargin", { settle });
  const shortfall = settle.shortfall;
  const freeCap = p.capital, legLock = leg.lockedMm, legMm = leg.cachedMm, posPnl = leg.posPnl;
  const rawClose = shortfall > 0n || (freeCap === 0n && legLock === 0n) || reqQty === 0n || reqQty >= rawB ? rawB : reqQty;
  const remRaw = rawB - rawClose;
  const availCap = freeCap + legLock;
  const eq = availCap + posPnl;
  const liquidatable = shortfall > 0n || eq < legMm;
  const deficit = legMm > eq ? legMm - eq : 0n;
  const closeEff = effOfRaw(m, side, rawClose);
  const notional = mulDivCeil(closeEff, m.markPrice, POS_SCALE);
  const maxFee = mulDiv(notional, m.liqFeeBps, BPS_DEN);
  const base = { settle, eq, mm: legMm, deficit, liquidatable, rawClose, remRaw, notional, maxFee };
  if (!liquidatable) return fail("positionHealthy", base);
  if (mode === 0 && shortfall === 0n && mode0NeedsShortfall(m)) return fail("invalidParams", { ...base, mode0Solvent: true });   // v2 handleLiquidate: require (mode == 1 || shortfall > 0)
  // r4 / v2 up to dcf6996: deficit-scaled with a quarter floor; 06b4f17 (:1739-1746, caps.liqFee "flat"): maxFee
  const feeFloor = maxFee >> 2n;
  const targetFee = shortfall > 0n || LEAN_ABI[m.abi ?? "r4"].caps.liqFee === "flat" ? maxFee : min(max(deficit, feeFloor), maxFee);
  const liqFee = min(targetFee, availCap);

  if (remRaw > 0n) {                                                                          // #107 partial-liquidation solvency
    const remEff = effOfRaw(m, side, remRaw);
    const remMm = marginOfEff(m, side, remEff, m.mmBps);
    // 42efdfa (7f402de): the remainder must also be closeable through Trade — floor(remRaw * oi / raw) > 0
    const remCapOk = !exact(m) || legCloseCapExact(remRaw, oiOf(m, side), rawOf(m, side)) > 0n;
    const postAvail = availCap - liqFee;
    if (!(remCapOk && remEff > 0n && postAvail > 0n && postAvail + posPnl >= remMm && remMm >= m.minMm)) return fail("invalidParams", { ...base, liqFee });
  }
  if (liqFee > 0n) {
    const feeFree = min(liqFee, freeCap), feeLock = liqFee - feeFree;
    p.capital -= feeFree;
    if (feeLock > 0n) { leg.lockedMm -= feeLock; p.totalLockedMm -= feeLock; }
  }
  if (mode === 1) {
    if (shortfall !== 0n) return fail("insufficientMargin", { ...base, liqFee });
    if ((side === SIDE.LONG ? m.oiLong : m.oiShort) === 0n) return fail("adlHaircutActive", { ...base, liqFee });
  } else if (bufAbi && (m.status as number) === STATUS.WINDDOWN) {
    // a603814 :1957-1963: the settle emptied the buffer and wound the market down — the bankrupt leg is closed like an
    // Op 13 wind-down close (closeSingleLegSide, no exit-window wait): its side loses floor(rawLeg * oi / rawSide) of
    // oi (all of it when the leg is the whole side); the OTHER side keeps its oi and adl (no ADL)
    const long = side === SIDE.LONG, oi = long ? m.oiLong : m.oiShort, raw = long ? m.rawBasisLong : m.rawBasisShort;
    if (rawClose > raw) return fail("invalidParams", { ...base, liqFee });
    const oiRed = oi === 0n || raw === 0n ? 0n : rawClose === raw ? oi : mulDiv(rawClose, oi, raw);
    if (long) { m.oiLong = oi - oiRed; m.rawBasisLong = raw - rawClose; m.adlLong = deriveAdl(m.oiLong, m.rawBasisLong); }
    else { m.oiShort = oi - oiRed; m.rawBasisShort = raw - rawClose; m.adlShort = deriveAdl(m.oiShort, m.rawBasisShort); }
  } else {
    const minOi = min(m.oiLong, m.oiShort);
    const oiSide = side === SIDE.LONG ? m.oiLong : m.oiShort, rawSide = side === SIDE.LONG ? m.rawBasisLong : m.rawBasisShort;
    let eff = min(proportionalOiForRaw(rawClose, oiSide, rawSide), minOi);
    const rL = m.rawBasisLong - (side === SIDE.LONG ? rawClose : 0n), rS = m.rawBasisShort - (side === SIDE.SHORT ? rawClose : 0n);
    if (rL < 0n || rS < 0n) return fail("invalidParams", { ...base, liqFee });
    let adlMinWindDown = !!m.liqSameSideGuard && eff === minOi && (side === SIDE.LONG ? rL : rS) > 0n;   // 55c7815
    if (eff < minOi) {
      const remOi = minOi - eff;
      if (exact(m)) {
        // 42efdfa D3 (TradeAndLiqOps :346-360): a wipe that would leave a side under ADL_MIN winds the market down and
        // closes ONLY the bankrupt leg (closeSingleLegSide) — nobody else's OI moves
        adlMinWindDown = (rL > 0n && deriveAdl(remOi, rL) < ADL_MIN) || (rS > 0n && deriveAdl(remOi, rS) < ADL_MIN);
      } else if ((rL > 0n && deriveAdl(remOi, rL) === 0n) || (rS > 0n && deriveAdl(remOi, rS) === 0n)) eff = minOi;
    }
    if (adlMinWindDown) {
      m.status = STATUS.WINDDOWN;
      const long = side === SIDE.LONG, oi = long ? m.oiLong : m.oiShort, raw = long ? m.rawBasisLong : m.rawBasisShort;
      const oiRed = oi === 0n || raw === 0n ? 0n : rawClose === raw ? oi : mulDiv(rawClose, oi, raw);
      if (long) { m.oiLong = oi - oiRed; m.rawBasisLong = raw - rawClose; m.adlLong = deriveAdl(m.oiLong, m.rawBasisLong); }
      else { m.oiShort = oi - oiRed; m.rawBasisShort = raw - rawClose; m.adlShort = deriveAdl(m.oiShort, m.rawBasisShort); }
    } else {
      const oiL = m.oiLong - eff, oiS = m.oiShort - eff;
      if (!(oiL <= rL && oiS <= rS)) return fail("invalidParams", { ...base, liqFee });
      m.oiLong = oiL; m.oiShort = oiS; m.rawBasisLong = rL; m.rawBasisShort = rS;
      m.adlLong = deriveAdl(oiL, rL); m.adlShort = deriveAdl(oiS, rS);
      if (!bufAbi && rL === 0n && rS === 0n && m.totalPosPnl === 0n) m.deficitMode = 0;
    }
  }
  leg.rawBasis = remRaw;
  if (remRaw === 0n) { leg.side = SIDE.FLAT; if (m.activeLegs !== undefined && m.activeLegs > 0n) m.activeLegs -= 1n; }   // debitLegRaw
  simSyncLegMargins(m, p, leg, curSlot);
  return { ok: true, ...base, liqFee, adlLongAfter: m.adlLong, adlShortAfter: m.adlShort };
}

// ---------------------------------------------------------------- per-leg evaluation
export interface SiblingStep { legIndex: number; market: string; kind: "refresh" | "probe" }
export interface LegEval {
  portfolio: string; owner: string; legIndex: number; market: string; marketId: bigint; side: number; rawBasis: bigint;
  /** notional at the mark, quote atoms */
  notional: bigint;
  /** unsettled PnL at the current K (>0 gain, <0 loss) */
  pnl: bigint;
  lastRefreshSlot: bigint;
  /** a plain RefreshLeg of THIS leg alone would succeed (false = bankrupt on its own: only Liquidate can settle it) */
  refreshOk: boolean;
  /** what that RefreshLeg would do (repaid / fronted / ...) when refreshOk */
  refresh: SettleResult;
  /** RefreshLeg / probe steps for the victim's other open legs, in transaction order (winners, neutral, losers, probes) */
  siblings: SiblingStep[];
  /** why a Liquidate bundle cannot be built (a sibling's market is unknown, ...) */
  blocked?: string;
  /** mode-0 liquidation of this leg after the sibling steps */
  liq: LiqSim;
  /** a mode-0 close would LEAVE adlLong or adlShort != ADL_ONE (true as well when the market is already off ADL_ONE) */
  breaksAdl: boolean;
  /** v2 S1(a): the leg is solvent and liquidatable, so mode 0 is rejected by the program (103): `liq` is the MODE-1
   *  (takeover) simulation and there is NO mode-0 fallback */
  takeoverOnly?: boolean;
  /** v2 only (caps.badDebt "buffer"; absent on r4): the leg's OWN cushion posPnl + lockedMm before any refresh. An
   *  unsettled loss above it is paid from the portfolio's shared free capital — or, once another market has taken
   *  that capital first, by this market's buffer (d6d9c11 "Change 4", upstream boring_50 / 51). See keeperRefreshDue. */
  firewall?: bigint;
  /** the leg right after a STAND-ALONE RefreshLeg (no sibling is touched): eq = shared free capital + its lockedMm +
   *  its posPnl, mm = its MM at the mark — what a Liquidate compares when no sibling has a gain to bring. eq 0 when the
   *  leg cannot be refreshed alone (bankrupt on its own). Used by the own-portfolio winner refresh (planTick). */
  alone?: { eq: bigint; mm: bigint };
}
/**
 * d6d9c11 "Change 4" keeper duty. The program settles a leg's loss against (1) its posPnl, (2) the portfolio's SHARED
 * free capital, (3) the leg's own lockedMm; what is left is bad debt, paid by THIS market's buffer. Free capital can be
 * taken by another market first (an owner who runs that market's oracle does it at will), so the only cushion a market
 * can count on is posPnl + lockedMm of the leg itself. While the unsettled loss is below that cushion a RefreshLeg
 * books it against the free capital (when there is any) and re-locks MM at the new mark: the door is closed again.
 * Returns the fraction of the cushion already consumed, in bps (0 for a winner / flat leg; 10_000+ = the cushion is
 * gone: a default now charges the buffer unless free capital still covers it).
 */
export function firewallUsedBps(e: Pick<LegEval, "pnl" | "firewall">): bigint {
  if (e.pnl >= 0n || e.firewall === undefined) return 0n;
  if (e.firewall === 0n) return 1_000_000n;
  const u = (-e.pnl * 10_000n) / e.firewall;
  return u > 1_000_000n ? 1_000_000n : u;
}
/** Slots the mark needs, at its top speed (maxMove >> 1 every slot, or maxMove every second slot, whichever is faster),
 *  to move `bps` against a position: the keeper's window for a cushion of `bps` of notional. */
export function slotsToMoveBps(bps: bigint, maxMoveBps: bigint): bigint {
  if (maxMoveBps <= 0n) return 0n;
  const half = maxMoveBps > 1n ? maxMoveBps >> 1n : maxMoveBps;
  const everySlot = (bps + half - 1n) / half, everyOther = 2n * ((bps + maxMoveBps - 1n) / maxMoveBps) - 1n;
  return everySlot < everyOther ? everySlot : everyOther;
}

export interface BundleSim {
  /** the victim portfolio and every touched market AFTER the bundle (clones; the inputs are not modified) */
  portfolio: PflState; markets: Map<string, MktState>;
  siblings: SiblingStep[]; blocked?: string; liq: LiqSim; breaksAdl: boolean; adlBefore: [bigint, bigint];
}
/**
 * The whole Liquidate transaction on clones: RefreshLeg of the victim's other open legs (winners, neutral, losers — a
 * loser that cannot pay is PROBED instead, last), then Liquidate(target, mode). Returns the post-state.
 */
export function simLiquidationBundle(pfl: PflState, legIndex: number, markets: ReadonlyMap<string, MktState>, curSlot: bigint, mode: 0 | 1 = 0, reqQty: bigint = 0n): BundleSim {
  const p = clonePfl(pfl);
  const mk = new Map<string, MktState>();
  const mktOf = (key: string) => { let x = mk.get(key); if (!x) { const s = markets.get(key); if (!s) return null; x = cloneMkt(s); mk.set(key, x); } return x; };
  const siblings: SiblingStep[] = [];
  let blocked: string | undefined;
  const sib = openLegStates(p).filter((l) => l.index !== legIndex);
  const rank = (l: LegState) => { const sm = markets.get(l.market); if (!sm) return 1; const u = unsettledPnl(sm, l); return u > 0n ? 0 : u < 0n ? 2 : 1; };
  const ordered = sib.map((l, i) => ({ l, i, r: rank(l) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.l);
  const deferred: LegState[] = [];
  for (const l of ordered) {
    const sm = mktOf(l.market);
    if (!sm) { blocked = `sibling leg ${l.index} is on a market that is not loaded (${l.market})`; continue; }
    if (sm.status !== STATUS.ACTIVE && sm.status !== STATUS.WINDDOWN) { blocked = `sibling leg ${l.index} is on a ${sm.status === STATUS.RESOLVED ? "resolved" : "tombstoned"} market: RefreshLeg is not possible`; continue; }
    const res = simSettleLeg(sm, p, l, curSlot, false);
    if (res.ok) siblings.push({ legIndex: l.index, market: l.market, kind: "refresh" }); else deferred.push(l);
  }
  const target = p.legs.find((l) => l.index === legIndex);
  if (!target) throw new Error(`simLiquidationBundle: no leg slot ${legIndex}`);
  const tm = mktOf(target.market);
  if (!tm) throw new Error(`simLiquidationBundle: market ${target.market} not loaded`);
  for (const l of deferred) {
    const sm = mktOf(l.market)!;
    if (probeWouldPass(sm, p, l)) { siblings.push({ legIndex: l.index, market: l.market, kind: "probe" }); l.lastRefreshSlot = curSlot; l.bankruptMark = 1; }
    else {
      const res = simSettleLeg(sm, p, l, curSlot, false);   // an earlier sibling's gain made it payable after all
      if (res.ok) siblings.push({ legIndex: l.index, market: l.market, kind: "refresh" });
      else blocked = `sibling leg ${l.index} can be neither refreshed nor probed`;
    }
  }
  const adlBefore = [tm.adlLong, tm.adlShort];
  // the probed siblings are re-verified by Liquidate right AFTER it settled the target (:1841, then :1871): a target
  // whose settlement adds capital can un-bankrupt them. Check that on a scratch copy of the pre-liquidation state.
  const probes = siblings.filter((s) => s.kind === "probe");
  if (probes.length && !blocked) {
    const sp = clonePfl(p), stm = cloneMkt(tm);
    const st = sp.legs.find((l) => l.index === legIndex)!;
    if (st.side !== SIDE.FLAT && st.rawBasis > 0n) simSettleLeg(stm, sp, st, curSlot, true);
    for (const s of probes) {
      const l = sp.legs.find((x) => x.index === s.legIndex)!;
      const sm = l.market === target.market ? stm : mktOf(l.market)!;
      if (!probeWouldPass(sm, sp, l)) blocked = `sibling leg ${l.index} stops being bankrupt once the target is settled (its probe would fail the live check)`;
    }
  }
  const liq = simLiquidate(tm, p, target, curSlot, { mode, reqQty });
  // POST-state test, whatever the adl was before: a market that is already off ADL_ONE (r4 mainnet since the 2026-12-03
  // dust liquidations) must not slip through the guard — a further mode-0 close moves it further from healing.
  const breaksAdl = liq.ok && (liq.adlLongAfter !== ADL_ONE || liq.adlShortAfter !== ADL_ONE);
  return { portfolio: p, markets: mk, siblings, blocked, liq, breaksAdl, adlBefore: [adlBefore[0], adlBefore[1]] };
}

/**
 * Evaluate one open leg of `pfl` as a liquidation target and as a refresh candidate. Pure: works on clones.
 * `markets` must hold every market the portfolio has an open leg on (a missing sibling market sets `blocked`).
 */
export function evaluateLeg(pfl: PflState, legIndex: number, markets: ReadonlyMap<string, MktState>, curSlot: bigint): LegEval {
  const src = pfl.legs.find((l) => l.index === legIndex);
  if (!src) throw new Error(`evaluateLeg: no leg slot ${legIndex}`);
  const m0 = markets.get(src.market);
  if (!m0) throw new Error(`evaluateLeg: market ${src.market} not loaded`);

  // (1) stand-alone RefreshLeg
  const rm = cloneMkt(m0), rp = clonePfl(pfl);
  const rl = rp.legs.find((l) => l.index === legIndex)!;
  const refresh = simSettleLeg(rm, rp, rl, curSlot, false);
  const alone = refresh.ok ? { eq: rp.capital + rl.lockedMm + rl.posPnl, mm: rl.cachedMm } : { eq: 0n, mm: src.cachedMm };

  // (2) Liquidate bundle: siblings first (winners, neutral, losers; bankrupt losers are probed last), then the target.
  //     v2 S1(a): mode 0 is only possible on a bankrupt leg — a solvent liquidatable leg is evaluated as the mode-1
  //     takeover it has to be (victim side; the liquidator's portfolio is checked by the caller).
  let sim = simLiquidationBundle(pfl, legIndex, markets, curSlot, 0);
  let takeoverOnly = false;
  if (!sim.liq.ok && sim.liq.mode0Solvent) { sim = simLiquidationBundle(pfl, legIndex, markets, curSlot, 1); takeoverOnly = true; }
  const { siblings, blocked, liq, breaksAdl } = sim;
  return {
    portfolio: pfl.key, owner: pfl.owner, legIndex, market: src.market, marketId: src.marketId, side: src.side, rawBasis: src.rawBasis,
    notional: legNotional(m0, src), pnl: unsettledPnl(m0, src), lastRefreshSlot: src.lastRefreshSlot,
    refreshOk: refresh.ok, refresh, siblings, blocked, liq, breaksAdl, takeoverOnly, alone,
    ...(LEAN_ABI[m0.abi ?? "r4"].caps.badDebt === "buffer" ? { firewall: src.posPnl + src.lockedMm } : {}),
  };
}

/** Every open leg of `pfl` that is on one of `targetMarkets` (all open legs when omitted). */
export function evaluatePortfolio(pfl: PflState, markets: ReadonlyMap<string, MktState>, curSlot: bigint, targetMarkets?: ReadonlySet<string>): LegEval[] {
  const out: LegEval[] = [];
  for (const l of pfl.legs) {
    if (l.side === SIDE.FLAT || l.rawBasis === 0n) continue;
    if (targetMarkets && !targetMarkets.has(l.market)) continue;
    if (!markets.has(l.market)) continue;
    out.push(evaluateLeg(pfl, l.index, markets, curSlot));
  }
  return out;
}

// ---------------------------------------------------------------- v2 wind-down (op 13 single-leg close, since d5d3ee7)
export interface WindDownCloseSim {
  ok: boolean;
  /** program error when !ok: 101 invalidStatus (market RESOLVED / TOMBSTONED), 117 exitWindowActive, 121 invalidSide
   *  (no open leg), 118 nonzeroOi (ACTIVE market and the side still has open interest), 103 an arithmetic guard */
  err?: "invalidStatus" | "exitWindowActive" | "invalidSide" | "nonzeroOi" | "invalidParams";
  settle: SettleResult;
  /** open interest the leg's side lost */
  oiClosed: bigint;
}
/**
 * handleClearDeadLeg @ d5d3ee7 (Program.lean:1918-1959) on (market, portfolio, leg) — MUTATES all three when ok.
 * v2 only (caps.windDown "singleLeg"). The leg is settled with allowBankrupt = TRUE (a loss beyond the portfolio's free
 * capital + this leg's locked margin is paid by the market's buffer as far as it reaches, the rest is written off — no
 * Liquidate, no fee; on an ACTIVE market a charge that empties the buffer winds the market down, a603814), then
 *   ACTIVE:   side oi must be 0 (118); rawBasis -= rawLeg
 *   WINDDOWN: slot >= windDownSlot + exitWindow (117) up to dcf6996 — 06b4f17 has no exit window (both fields read 0,
 *             so the same test passes at once); oi -= floor(rawLeg * oi / rawSide) (all of it on the side's last
 *             leg); rawBasis -= rawLeg
 * the leg becomes FLAT (its margins are released by syncLegMargins; an unpaid posPnl stays on the slot), activeLegs - 1,
 * No sibling leg is read or refreshed. In WINDDOWN no winner is paid by its own close: every gain stays pending on the
 * flat slot — up to dcf6996 until both raw bases are 0 (then RefreshLeg pays floor(p * min(R, P+) / P+)); at 06b4f17
 * until ResolveMarket, then ClaimResolved pays floor(p * resolvedNum / resolvedDen) (simClaimResolved).
 */
export function simWindDownCloseLeg(m: MktState, p: PflState, leg: LegState, curSlot: bigint): WindDownCloseSim {
  const zero: SettleResult = { ok: true, gain: 0n, loss: 0n, badDebt: 0n, writtenOff: 0n, shortfall: 0n, repaid: 0n, fronted: 0n, realized: 0n, rampStamped: false, frontUnpaid: 0n };
  const fail = (err: WindDownCloseSim["err"]): WindDownCloseSim => ({ ok: false, err, settle: zero, oiClosed: 0n });
  if (LEAN_ABI[m.abi ?? "r4"].caps.windDown !== "singleLeg") throw new Error("simWindDownCloseLeg: the single-leg wind-down close exists on v2 @ d5d3ee7 only");
  if (m.status !== STATUS.ACTIVE && m.status !== STATUS.WINDDOWN) return fail("invalidStatus");
  const wd = m.status === STATUS.WINDDOWN;
  if (wd && curSlot < (m.windDownSlot ?? 0n) + (m.exitWindow ?? 0n)) return fail("exitWindowActive");
  if (leg.side === SIDE.FLAT || leg.rawBasis === 0n) return fail("invalidSide");
  const long = leg.side === SIDE.LONG, oi = long ? m.oiLong : m.oiShort, raw = long ? m.rawBasisLong : m.rawBasisShort, rawB = leg.rawBasis;
  if (!wd && oi !== 0n) return fail("nonzeroOi");          // checked after the settle on chain; the settle is rolled back with it
  if (rawB > raw) return fail("invalidParams");
  const settle = simSettleLeg(m, p, leg, curSlot, true);
  const oiRed = !wd || oi === 0n || raw === 0n ? 0n : rawB === raw ? oi : mulDiv(rawB, oi, raw);
  if (long) { m.oiLong = oi - oiRed; m.rawBasisLong = raw - rawB; m.adlLong = deriveAdl(m.oiLong, m.rawBasisLong); }
  else { m.oiShort = oi - oiRed; m.rawBasisShort = raw - rawB; m.adlShort = deriveAdl(m.oiShort, m.rawBasisShort); }
  leg.side = SIDE.FLAT; leg.rawBasis = 0n;
  if (m.activeLegs !== undefined && m.activeLegs > 0n) m.activeLegs -= 1n;
  simSyncLegMargins(m, p, leg, curSlot);
  return { ok: true, settle, oiClosed: oiRed };
}

export interface WindDownCloseBundleSim {
  /** RefreshLeg (or the bankrupt probe) of the portfolio's OTHER open legs, in sending order, before the Op 13 */
  siblings: SiblingStep[];
  /** why the siblings cannot all be refreshed / probed (the close is then only valid without a shortfall) */
  blocked?: string;
  close: WindDownCloseSim;
  /** 08abab6 (#25.2): the close leaves a shortfall, so the program checks the siblings — without them in the same
   *  transaction and their markets trailing the Op 13 it fails 122 */
  needsSiblings: boolean;
}
/**
 * The whole wind-down close transaction of ONE leg on clones — the form that is valid on 08abab6 AND on 06b4f17:
 * RefreshLeg of the portfolio's other open legs (winners, neutral, losers; a loser that cannot pay is PROBED, last),
 * then Op 13 with those legs' markets as trailing accounts (instructions.ts clearDeadLeg `otherMarkets`).
 * 08abab6 handleClearDeadLeg :1875-1887 checks the siblings (checkAllLegsFreshLoop) only when the target's settlement
 * left a shortfall; settling the siblings first is the order the fix enforces (a bankrupt portfolio can no longer
 * leave a winning sibling unsettled while its losing leg is written off). MUTATES nothing: `pfl` / `markets` are cloned.
 */
export function simWindDownCloseBundle(pfl: PflState, legIndex: number, markets: ReadonlyMap<string, MktState>, curSlot: bigint): WindDownCloseBundleSim & { portfolio: PflState; market: MktState } {
  const p = clonePfl(pfl);
  const mk = new Map<string, MktState>();
  const mktOf = (key: string) => { let x = mk.get(key); if (!x) { const s = markets.get(key); if (!s) return null; x = cloneMkt(s); mk.set(key, x); } return x; };
  const target = p.legs.find((l) => l.index === legIndex);
  if (!target) throw new Error(`simWindDownCloseBundle: no leg slot ${legIndex}`);
  const tm = mktOf(target.market);
  if (!tm) throw new Error(`simWindDownCloseBundle: market ${target.market} not loaded`);
  const siblings: SiblingStep[] = [];
  let blocked: string | undefined;
  const sib = openLegStates(p).filter((l) => l.index !== legIndex);
  const rank = (l: LegState) => { const sm = markets.get(l.market); if (!sm) return 1; const u = unsettledPnl(sm, l); return u > 0n ? 0 : u < 0n ? 2 : 1; };
  const ordered = sib.map((l, i) => ({ l, i, r: rank(l) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.l);
  const deferred: LegState[] = [];
  for (const l of ordered) {
    const sm = mktOf(l.market);
    if (!sm) { blocked = `sibling leg ${l.index} is on a market that is not loaded (${l.market})`; continue; }
    if (sm.status !== STATUS.ACTIVE && sm.status !== STATUS.WINDDOWN) { blocked = `sibling leg ${l.index} is on a ${sm.status === STATUS.RESOLVED ? "resolved" : "tombstoned"} market: RefreshLeg is not possible`; continue; }
    const res = simSettleLeg(sm, p, l, curSlot, false);
    if (res.ok) siblings.push({ legIndex: l.index, market: l.market, kind: "refresh" }); else deferred.push(l);
  }
  for (const l of deferred) {
    const sm = mktOf(l.market)!;
    if (probeWouldPass(sm, p, l)) { siblings.push({ legIndex: l.index, market: l.market, kind: "probe" }); l.lastRefreshSlot = curSlot; l.bankruptMark = 1; }
    else {
      const res = simSettleLeg(sm, p, l, curSlot, false);
      if (res.ok) siblings.push({ legIndex: l.index, market: l.market, kind: "refresh" });
      else blocked = `sibling leg ${l.index} can be neither refreshed nor probed`;
    }
  }
  const close = simWindDownCloseLeg(tm, p, target, curSlot);
  const needsSiblings = close.ok && close.settle.shortfall > 0n && sib.length > 0;
  // a probed sibling is re-verified AFTER the target's settlement (bankrupt close: the target adds nothing, but check)
  if (needsSiblings && !blocked) for (const s of siblings.filter((x) => x.kind === "probe")) {
    const l = p.legs.find((x) => x.index === s.legIndex)!;
    if (!probeWouldPass(mktOf(l.market)!, p, l)) blocked = `sibling leg ${l.index} stops being bankrupt once the target is settled (its probe would fail the live check)`;
  }
  return { portfolio: p, market: tm, siblings, blocked, close, needsSiblings };
}

export interface WindDownClose { portfolio: string; legIndex: number; side: number; rawBasis: bigint; /** unsettled PnL at the frozen K (< 0 = loss) */ pnl: bigint; /** the close writes bad debt off */ badDebt: bigint }
export interface WindDownPlan {
  market: string;
  /** first slot at which op 13 closes a leg (windDownSlot + exitWindow) */
  unlockSlot: bigint;
  /** "realize" exists only where RefreshLeg pays a wound-down market's gains (caps.windDownPayout "refresh": v2 up to
   *  dcf6996). At 06b4f17 the plan goes close -> resolve; the pending gains are `realizes` and are paid AFTER the
   *  resolve by ClaimResolved (planResolvedClaims). "exitWindow" cannot occur at 06b4f17 (unlockSlot is 0). */
  phase: "exitWindow" | "close" | "realize" | "resolve" | "incomplete";
  /** every open leg of the given portfolios, in sending order: bankrupt legs first, then losers (largest loss first),
   *  then winners. At a603814 the order does not change any payout (winners are escrowed in every wind-down until
   *  the market is flat); it is kept so that the bad debt is known first. */
  closes: WindDownClose[];
  /** FLAT leg slots still holding posPnl (paid by a permissionless RefreshLeg once no raw basis is open) */
  realizes: { portfolio: string; legIndex: number; posPnl: bigint }[];
  /** sum of the known open legs' rawBasis == the market's rawBasis on both sides. false = a leg is missing from the
   *  portfolio set (re-discover), or the chain has raw basis no leg holds — then the last close cannot snap oi to 0 */
  sideSumOk: boolean;
  detail: string;
}
/**
 * What is left to do on a v2 @ d5d3ee7 market in WINDDOWN, from the portfolios that hold a leg slot on it. Pure.
 * Everything in the plan is permissionless: Op 13 per open leg (`closes`), RefreshLeg per flat leg with pending PnL
 * (`realizes`), then ResolveMarket (`phase` "resolve": oi, rawBasis and activeLegs all 0 and nothing left to realize).
 */
export function planWindDown(m: MktState, pfls: readonly PflState[], curSlot: bigint): WindDownPlan {
  if (LEAN_ABI[m.abi ?? "r4"].caps.windDown !== "singleLeg") throw new Error("planWindDown: v2 @ d5d3ee7 markets only (r4 winds down with ForceClosePair)");
  if (m.status !== STATUS.WINDDOWN) throw new Error(`planWindDown: market ${m.key} is not in WINDDOWN`);
  const unlockSlot = (m.windDownSlot ?? 0n) + (m.exitWindow ?? 0n);
  const closes: WindDownClose[] = [], realizes: WindDownPlan["realizes"] = [];
  let sumL = 0n, sumS = 0n;
  for (const p of pfls) for (const l of p.legs) {
    if (l.market !== m.key) continue;
    if (l.side !== SIDE.FLAT && l.rawBasis > 0n) {
      if (l.side === SIDE.LONG) sumL += l.rawBasis; else sumS += l.rawBasis;
      const pnl = unsettledPnl(m, l);
      const canPay = l.posPnl + p.capital + l.lockedMm;
      closes.push({ portfolio: p.key, legIndex: l.index, side: l.side, rawBasis: l.rawBasis, pnl, badDebt: pnl < 0n && -pnl > canPay ? -pnl - canPay : 0n });
    } else if (l.posPnl > 0n) realizes.push({ portfolio: p.key, legIndex: l.index, posPnl: l.posPnl });
  }
  closes.sort((a, b) => (a.badDebt !== b.badDebt ? (b.badDebt > a.badDebt ? 1 : -1) : a.pnl < b.pnl ? -1 : a.pnl > b.pnl ? 1 : 0));
  const sideSumOk = sumL === m.rawBasisLong && sumS === m.rawBasisShort;
  const empty = m.oiLong === 0n && m.oiShort === 0n && m.rawBasisLong === 0n && m.rawBasisShort === 0n;
  const viaClaim = LEAN_ABI[m.abi ?? "r4"].caps.windDownPayout === "claim";
  const phase: WindDownPlan["phase"] = curSlot < unlockSlot ? "exitWindow" : closes.length ? "close" : !empty || (m.activeLegs ?? 0n) !== 0n ? "incomplete" : realizes.length && !viaClaim ? "realize" : "resolve";
  const detail = phase === "exitWindow" ? `exit window: op 13 unlocks at slot ${unlockSlot} (in ${unlockSlot - curSlot} slots); ${closes.length} open leg(s)`
    : phase === "close" ? `${closes.length} open leg(s) to close with op 13${closes.some((c) => c.badDebt > 0n) ? ` (${closes.filter((c) => c.badDebt > 0n).length} bankrupt: bad debt ${closes.reduce((a, c) => a + c.badDebt, 0n)} atoms will be written off)` : ""}${sideSumOk ? "" : " — WARNING the known legs do not add up to the market's raw basis"}`
    : phase === "incomplete" ? `no known open leg, but the market still has oi ${m.oiLong}/${m.oiShort} raw ${m.rawBasisLong}/${m.rawBasisShort} activeLegs ${m.activeLegs ?? 0n}: a leg is missing from the scan`
    : phase === "realize" ? `${realizes.length} flat leg(s) with pending PnL to realize (RefreshLeg), then ResolveMarket`
    : realizes.length ? `empty: ResolveMarket, then ClaimResolved for ${realizes.length} flat leg(s) with pending PnL $-atoms ${realizes.reduce((a, r) => a + r.posPnl, 0n)} (paid at min(R_m ${m.realizedPool}, P+ ${m.totalPosPnl}) / P+)`
    : "empty: ResolveMarket";
  return { market: m.key, unlockSlot, phase, closes, realizes, sideSumOk, detail };
}

export interface ResolvedClaim { portfolio: string; legIndex: number; posPnl: bigint; /** floor(posPnl * resolvedNum / resolvedDen) */ pay: bigint }
/**
 * ClaimResolved (op 17; 06b4f17 Program.lean:1922-1955) for every leg slot the given portfolios still hold on a RESOLVED
 * market: FLAT slots with pending PnL only (an open leg cannot exist on a resolved market; a flat slot without PnL and
 * without locked margin is freed by the program itself). Pure. The LAST claim of a market (totalPosPnl -> 0) runs the
 * resolve sweep (dust, orphan insurance / buffer), which is what a later CloseAccount of the market waits for.
 * `resolvedNum` / `resolvedDen` are Market.resolvedNum / resolvedDen (frozen by ResolveMarket: min(R_m, P+) / P+).
 */
export function planResolvedClaims(m: Pick<MktState, "key" | "status">, resolved: { resolvedNum: bigint; resolvedDen: bigint }, pfls: readonly PflState[]): ResolvedClaim[] {
  if (m.status !== STATUS.RESOLVED) throw new Error(`planResolvedClaims: market ${m.key} is not RESOLVED`);
  const out: ResolvedClaim[] = [];
  for (const p of pfls) for (const l of p.legs) {
    if (l.market !== m.key || l.side !== SIDE.FLAT || l.rawBasis !== 0n || l.posPnl === 0n) continue;
    out.push({ portfolio: p.key, legIndex: l.index, posPnl: l.posPnl, pay: resolved.resolvedDen === 0n || l.posPnl === 0n ? 0n : mulDiv(l.posPnl, resolved.resolvedNum, resolved.resolvedDen) });
  }
  return out.sort((a, b) => (a.posPnl === b.posPnl ? 0 : a.posPnl > b.posPnl ? -1 : 1));
}
/**
 * ResolveMarket (op 16) + ClaimResolved (op 17) for every flat slot the given portfolios hold on `m` — the payout of a
 * wound-down market at 06b4f17 (caps.windDownPayout "claim"). MUTATES m and the portfolios. `m` must be WINDDOWN and
 * empty (oi, raw basis, active legs 0). Each claim pays floor(posPnl * min(R, P+) / P+) at the ratio fixed by the
 * resolve (the order of the claims does not matter). Returns what each portfolio was paid and `dust`: what the last
 * claim's sweep moves out of R_m (to the market's insurance when it has an insuranceAuth, else to its reward pot when
 * it has a rewardRecipient, else to insurance) — 0 while a claim of some OTHER portfolio is still open.
 */
export function simResolveAndClaim(m: MktState, pfls: readonly PflState[]): { resolvedNum: bigint; resolvedDen: bigint; frontWrittenOff: bigint; paid: Map<string, bigint>; dust: bigint } {
  if (m.status !== STATUS.WINDDOWN) throw new Error(`simResolveAndClaim: market ${m.key} is not in WINDDOWN`);
  if (m.oiLong !== 0n || m.oiShort !== 0n || m.rawBasisLong !== 0n || m.rawBasisShort !== 0n || (m.activeLegs ?? 0n) !== 0n) throw new Error(`simResolveAndClaim: market ${m.key} is not empty (ResolveMarket would fail 118)`);
  const rr = resolveRatio(m), frontWrittenOff = m.insFronted, paid = new Map<string, bigint>();
  m.status = STATUS.RESOLVED; m.insFronted = 0n;
  for (const p of pfls) for (const l of p.legs) {
    if (l.market !== m.key || l.side !== SIDE.FLAT || l.rawBasis !== 0n) continue;
    const pay = rr.resolvedDen === 0n || l.posPnl === 0n ? 0n : mulDiv(l.posPnl, rr.resolvedNum, rr.resolvedDen);
    m.realizedPool -= pay; p.capital += pay; m.totalPosPnl -= l.posPnl; l.posPnl = 0n;
    paid.set(p.key, (paid.get(p.key) ?? 0n) + pay);
  }
  let dust = 0n;
  if (m.totalPosPnl === 0n) { dust = m.realizedPool; m.realizedPool = 0n; }
  return { ...rr, frontWrittenOff, paid, dust };
}
/** ResolveMarket's ratio from a WINDDOWN market that is ready to resolve (:1912-1919): resolvedNum = min(R_m, P+),
 *  resolvedDen = P+; insFronted is zeroed (06b4f17, issue #24: always; before: only with P+ == 0). */
export const resolveRatio = (m: Pick<MktState, "realizedPool" | "totalPosPnl">): { resolvedNum: bigint; resolvedDen: bigint } =>
  ({ resolvedNum: m.realizedPool < m.totalPosPnl ? m.realizedPool : m.totalPosPnl, resolvedDen: m.totalPosPnl });

// ---------------------------------------------------------------- policy
export type SolventPolicy = "above-dust" | "near-bankrupt" | "never";
export interface LiquidatorPolicy {
  /**
   * What to do with a SOLVENT under-margined leg (eq < MM, no bad debt) when only mode 0 is available on a market that
   * holds insurance (mode 0 leaves adl != ADL_ONE there: insurance withdrawals pinned, fronting off):
   *   "above-dust"    liquidate when the notional is >= dustNotional, or when near-bankrupt whatever the size
   *                   (DEFAULT — protects against bankruptcy first)
   *   "near-bankrupt" wait until the remaining equity is within `nearBankruptSteps` max oracle steps of zero
   *   "never"         never close a solvent leg in mode 0 there, not even a near-bankrupt one: bankrupt legs only
   * Bankrupt legs (bad debt > 0) are ALWAYS liquidated (mode 0): nothing else can settle them and the debt only grows.
   * With `takeover` (mode 1 leaves adl alone) the policy does not apply; on a market without insurance it does not either.
   */
  solventPolicy: SolventPolicy;
  /** legs with a notional below this (quote atoms) are dust: never liquidated while solvent and not near-bankrupt */
  dustNotional: bigint;
  /** near-bankrupt: eq <= nearBankruptSteps x maxMoveBps x notional (the oracle can take that much in so many updates) */
  nearBankruptSteps: bigint;
  /** a liquidator portfolio is configured: solvent legs are taken over (mode 1, adl untouched) */
  takeover: boolean;
  /** plain refresh trigger: unsettled loss >= this (quote atoms) */
  refreshMinLoss: bigint;
  /** v2 only, d6d9c11 "Change 4": refresh a loser as soon as its unsettled loss has consumed this many bps of the leg's
   *  own cushion posPnl + lockedMm (firewallUsedBps), whatever its dollar size; these go out FIRST, most consumed
   *  first. 0 / absent = off. */
  firewallBps?: bigint;
  /** repay trigger (market has insFronted > 0 or realizedPool < totalPosPnl): unsettled loss >= this (must exceed the tx cost) */
  repayMinLoss: bigint;
  /** r4 only: a refresh that repays insFronted stamps lastRampSlot (AMM inventory-increasing fills pause 150 slots): on
   *  such a market all selected losers go out in ONE burst, then nothing for this many slots. Not applied to v2 @ 1ec11db
   *  markets (a repay does not stamp the ramp there). */
  repayCooldownSlots: bigint;
  maxLiquidationsPerTick: number;
  maxRefreshesPerTick: number;
  /** portfolios never touched (base58) */
  exclude: ReadonlySet<string>;
  /**
   * OUR OWN portfolios (base58; absent / empty = off). Rule (c) — "never refresh a winner on its own: a winner refresh
   * is what fronts insurance" — stays for everybody else. A WINNING leg of one of these is refreshed, so that its
   * gain reaches the portfolio's shared capital (where it backs the portfolio's other legs):
   *   "own-backed"   whenever the RefreshLeg pays the gain from the market's realizedPool alone (the simulation fronts
   *                  nothing) and realizes at least `ownMinGain`;
   *   "own-near-mm"  whatever it fronts (and realizing at least `ownMinGain`), when another leg of the SAME portfolio is within `ownNearMmBps` of its
   *                  maintenance margin (stand-alone eq < mm x (1 + ownNearMmBps / 1e4)): the gain is what keeps that
   *                  leg from being liquidated. These go out first and are not held back by maxRefreshesPerTick.
   */
  ownPortfolios?: ReadonlySet<string>;
  /** default 3000 */
  ownNearMmBps?: bigint;
  /** smallest realized gain worth an own-winner refresh, backed or near-mm (default: refreshMinLoss) */
  ownMinGain?: bigint;
}
export const DEFAULT_LIQUIDATOR_POLICY: LiquidatorPolicy = {
  solventPolicy: "above-dust", dustNotional: 1_000_000n, nearBankruptSteps: 2n, takeover: false,
  refreshMinLoss: 250_000n, repayMinLoss: 10_000n, repayCooldownSlots: 750n,
  maxLiquidationsPerTick: 4, maxRefreshesPerTick: 12, exclude: new Set(),
};

export interface LiqDecision {
  action: "liquidate" | "skip" | "none";
  mode: 0 | 1;
  /** bankrupt | near-bankrupt | under-margined | dust | policy | blocked | oracle-stale | healthy */
  reason: string;
  detail: string;
  bankrupt: boolean; nearBankrupt: boolean; dust: boolean;
}
/** Remaining equity within `steps` maximum oracle moves on the leg's notional. */
export const isNearBankrupt = (e: Pick<LegEval, "liq" | "notional">, m: Pick<MktState, "maxMoveBps">, steps: bigint) =>
  e.liq.eq <= mulDiv(e.notional * steps, m.maxMoveBps, BPS_DEN);

export function decideLiquidation(e: LegEval, m: MktState, pol: LiquidatorPolicy): LiqDecision {
  const bankrupt = e.liq.settle.badDebt > 0n || e.liq.settle.shortfall > 0n;
  const nearBankrupt = e.liq.liquidatable && isNearBankrupt(e, m, pol.nearBankruptSteps);
  const dust = e.notional < pol.dustNotional;
  const d = (action: LiqDecision["action"], mode: 0 | 1, reason: string, detail: string): LiqDecision => ({ action, mode, reason, detail, bankrupt, nearBankrupt, dust });
  if (!e.liq.ok) {
    if (e.liq.err === "positionHealthy") return d("none", 0, "healthy", "");
    if (e.liq.err === "oracleStale" && !e.refreshOk) return d("skip", 0, "oracle-stale", "leg is BANKRUPT at the current K but the market's oracle is stale: Liquidate is impossible until it is pushed");
    return d("none", 0, e.liq.err ?? "n/a", "");
  }
  if (pol.exclude.has(e.portfolio)) return d("skip", 0, "excluded", "portfolio is in the exclude list");
  if (e.blocked) return d("skip", 0, "blocked", e.blocked);
  if (bankrupt) return d("liquidate", 0, "bankrupt", `bad debt ${e.liq.settle.badDebt} (written off against insFronted ${e.liq.settle.writtenOff}, ADL shortfall ${e.liq.settle.shortfall}${e.liq.settle.frontUnpaid > 0n ? `, insFronted left unpaid ${e.liq.settle.frontUnpaid}` : ""})`);
  if (e.takeoverOnly) {
    // v2 S1(a): a solvent under-margined leg can ONLY be taken over. No dust skip: with minMm > 0 a dust leg still
    // carries >= minMm of margin (the takeover is paid), and a skipped dust leg is exactly what bleeds on into a real
    // bankruptcy -> mode-0 ADL -> insurance withdrawals pinned (118). No solventPolicy either: mode 1 leaves adl alone.
    const why = `eq ${e.liq.eq} < MM ${e.liq.mm}: takeover (mode 1 is the only liquidation of a solvent leg on this ABI; adl untouched)`;
    if (!pol.takeover) return d("skip", 1, "no-takeover", `${why} — but NO liquidator portfolio is configured: the leg cannot be liquidated until it is bankrupt (then mode-0 ADL pins insurance withdrawals)`);
    return d("liquidate", 1, nearBankrupt ? "near-bankrupt" : "under-margined", why);
  }
  const mode: 0 | 1 = pol.takeover ? 1 : 0;
  const near = `eq ${e.liq.eq} is within ${pol.nearBankruptSteps} max oracle steps of zero`;
  const dusty = `notional ${e.notional} < dust threshold ${pol.dustNotional} and the leg is solvent (eq ${e.liq.eq} < MM ${e.liq.mm})`;
  if (mode === 1) {
    if (nearBankrupt) return d("liquidate", 1, "near-bankrupt", `${near}: takeover (adl untouched)`);
    if (dust) return d("skip", 1, "dust", dusty);
    return d("liquidate", 1, "under-margined", `eq ${e.liq.eq} < MM ${e.liq.mm}: takeover (adl untouched)`);
  }
  const guarded = m.insurance + m.insFronted > 0n && e.breaksAdl;
  const held = (): LiqDecision => d("skip", 0, "policy", `solvent (eq ${e.liq.eq} < MM ${e.liq.mm}); a mode-0 close would leave adl ${e.liq.adlLongAfter}/${e.liq.adlShortAfter} on a market with insurance and solventPolicy=${pol.solventPolicy}`);
  if (nearBankrupt) return guarded && pol.solventPolicy === "never" ? held() : d("liquidate", 0, "near-bankrupt", near);
  if (dust) return d("skip", 0, "dust", dusty);
  if (guarded && pol.solventPolicy !== "above-dust") return held();
  return d("liquidate", 0, "under-margined", `eq ${e.liq.eq} < MM ${e.liq.mm}${e.breaksAdl ? ` (mode 0: adl -> ${e.liq.adlLongAfter}/${e.liq.adlShortAfter})` : ""}`);
}

// ---------------------------------------------------------------- per-tick selection
export interface PlannedLiquidation { eval: LegEval; decision: LiqDecision; /** sort key: deficit + bad debt */ urgency: bigint }
export interface PlannedRefresh { eval: LegEval; trigger: "loss" | "repay" | "firewall" | "own-backed" | "own-near-mm"; loss: bigint;
  /** own-portfolio winner refreshes only: what the RefreshLeg pays into the portfolio's capital, and how much of it is fronted by insurance */
  gain?: bigint; fronted?: bigint }
export interface TickPlan {
  /** largest deficit first; bankrupt legs lead */
  liquidations: PlannedLiquidation[];
  /** oldest lastRefreshSlot first; grouped by market by the sender */
  refreshes: PlannedRefresh[];
  skipped: PlannedLiquidation[];
  /** legs with eq < MM or bad debt (whatever the decision) */
  atRisk: number;
  /** markets whose refresh burst this tick repays insFronted (the caller records the slot for the cooldown) */
  repayMarkets: string[];
  /** markets that need a repay but are inside the cooldown */
  coolingDown: string[];
  legs: number;
}
export function marketNeedsRepay(m: Pick<MktState, "insFronted" | "realizedPool" | "totalPosPnl">): boolean {
  return m.insFronted > 0n || m.realizedPool < m.totalPosPnl;
}

/**
 * One tick's work from the evaluated legs.
 *  (a) liquidations: every leg `decideLiquidation` says to liquidate, bankrupt first, then largest deficit first;
 *  (b) refreshes: LOSING legs only (never a winner, never a leg being liquidated, never a leg whose refresh would
 *      revert), oldest refresh first, when
 *        - the unsettled loss >= refreshMinLoss, or
 *        - the market needs a repay (insFronted > 0 || realizedPool < totalPosPnl) and the loss >= repayMinLoss; for
 *          this trigger selection stops once the selected losses cover insFronted + (totalPosPnl - realizedPool);
 *      a market with insFronted > 0 gets ONE burst and then `repayCooldownSlots` of silence (`lastRepaySlot`).
 */
export function planTick(
  evals: readonly LegEval[], markets: ReadonlyMap<string, MktState>, pol: LiquidatorPolicy, curSlot: bigint,
  lastRepaySlot: ReadonlyMap<string, bigint> = new Map(),
): TickPlan {
  const liquidations: PlannedLiquidation[] = [], skipped: PlannedLiquidation[] = [];
  let atRisk = 0;
  for (const e of evals) {
    const m = markets.get(e.market);
    if (!m) continue;
    const decision = decideLiquidation(e, m, pol);
    if (e.liq.liquidatable || decision.reason === "oracle-stale") atRisk++;
    const item = { eval: e, decision, urgency: e.liq.deficit + e.liq.settle.badDebt };
    if (decision.action === "liquidate") liquidations.push(item);
    else if (decision.action === "skip") skipped.push(item);
  }
  liquidations.sort((a, b) => Number(b.decision.bankrupt) - Number(a.decision.bankrupt) || (b.urgency > a.urgency ? 1 : b.urgency < a.urgency ? -1 : 0));
  // one liquidation per portfolio per tick: the first one changes the shared capital the others were evaluated against
  const seenPfl = new Set<string>(), liqNow: PlannedLiquidation[] = [], deferredLiq: PlannedLiquidation[] = [];
  for (const x of liquidations) {
    if (liqNow.length < Math.max(0, pol.maxLiquidationsPerTick) && !seenPfl.has(x.eval.portfolio)) { seenPfl.add(x.eval.portfolio); liqNow.push(x); }
    else deferredLiq.push(x);
  }
  const liqKeys = new Set(liqNow.map((x) => `${x.eval.portfolio}:${x.eval.legIndex}`));
  // a portfolio with a liquidation this tick is left alone by the refresher (its siblings are refreshed by the bundle)
  const liqPfls = new Set(liqNow.map((x) => x.eval.portfolio));

  const refreshable = (k: string) => { const st = markets.get(k)?.status; return st === STATUS.ACTIVE || st === STATUS.WINDDOWN; };   // handleRefreshLeg :1328
  const cand = evals.filter((e) => e.pnl < 0n && e.refreshOk && refreshable(e.market) && !liqKeys.has(`${e.portfolio}:${e.legIndex}`) && !liqPfls.has(e.portfolio) && !pol.exclude.has(e.portfolio))
    .slice().sort((a, b) => (a.lastRefreshSlot < b.lastRefreshSlot ? -1 : a.lastRefreshSlot > b.lastRefreshSlot ? 1 : 0));
  const refreshes: PlannedRefresh[] = [];
  // d6d9c11 "Change 4": legs whose own cushion is being eaten go first (most consumed first), ahead of the age order
  const fwBps = pol.firewallBps ?? 0n, fwKeys = new Set<string>();
  if (fwBps > 0n) {
    const due = cand.map((e) => ({ e, used: firewallUsedBps(e) })).filter((x) => x.used >= fwBps).sort((a, b) => (b.used > a.used ? 1 : b.used < a.used ? -1 : 0));
    for (const { e } of due) {
      if (refreshes.length >= pol.maxRefreshesPerTick) break;
      refreshes.push({ eval: e, trigger: "firewall", loss: -e.pnl }); fwKeys.add(`${e.portfolio}:${e.legIndex}`);
    }
  }
  const need = new Map<string, bigint>(), repayMarkets = new Set<string>(), coolingDown = new Set<string>();
  for (const [k, m] of markets) need.set(k, m.insFronted + (m.totalPosPnl > m.realizedPool ? m.totalPosPnl - m.realizedPool : 0n));
  for (const e of cand) {
    if (refreshes.length >= pol.maxRefreshesPerTick) break;
    if (fwKeys.has(`${e.portfolio}:${e.legIndex}`)) continue;
    const m = markets.get(e.market)!;
    const loss = -e.pnl;
    const fronted = m.insFronted > 0n;
    // the cooldown exists because an r4 repay stamps lastRampSlot; a v2 @ 1ec11db repay does not (caps.frontLoss), so
    // there every loser of a fronted market is refreshed as soon as it qualifies
    if (fronted && LEAN_ABI[m.abi ?? "r4"].caps.frontLoss === "atBankruptcy") {
      const last = lastRepaySlot.get(e.market);
      if (last !== undefined && curSlot >= last && curSlot - last < pol.repayCooldownSlots) { if (loss >= pol.repayMinLoss) coolingDown.add(e.market); continue; }
    }
    let trigger: PlannedRefresh["trigger"] | null = null;
    if (marketNeedsRepay(m) && loss >= pol.repayMinLoss && (need.get(e.market) ?? 0n) > 0n) trigger = "repay";
    else if (loss >= pol.refreshMinLoss) trigger = "loss";
    if (!trigger) continue;
    refreshes.push({ eval: e, trigger, loss });
    need.set(e.market, max(0n, (need.get(e.market) ?? 0n) - loss));
    if (fronted) repayMarkets.add(e.market);
  }
  // OUR OWN winners (policy.ownPortfolios): the only winners ever refreshed on their own
  const own = pol.ownPortfolios;
  if (own && own.size) {
    const nearBps = pol.ownNearMmBps ?? 3_000n, minGain = pol.ownMinGain ?? pol.refreshMinLoss;
    const winners = evals.filter((e) => own.has(e.portfolio) && e.pnl >= 0n && e.refreshOk && e.refresh.realized > 0n && refreshable(e.market) && !liqPfls.has(e.portfolio) && !pol.exclude.has(e.portfolio));
    const siblingNearMm = (e: LegEval) => evals.some((s) => s.portfolio === e.portfolio && s.legIndex !== e.legIndex && s.alone !== undefined && s.alone.eq < s.alone.mm + mulDiv(s.alone.mm, nearBps, BPS_DEN));
    const urgent: PlannedRefresh[] = [];
    for (const e of winners) {
      const item = { eval: e, loss: 0n, gain: e.refresh.realized, fronted: e.refresh.fronted };
      // a gain below the minimum rescues nothing: without it a portfolio left AT maintenance by a takeover slice would
      // get a (budget-exempt) refresh every tick
      if (e.refresh.realized >= minGain && siblingNearMm(e)) urgent.push({ ...item, trigger: "own-near-mm" });
      else if (e.refresh.fronted === 0n && e.refresh.realized >= minGain && refreshes.length < pol.maxRefreshesPerTick) refreshes.push({ ...item, trigger: "own-backed" });
    }
    refreshes.unshift(...urgent);
  }
  return { liquidations: liqNow, refreshes, skipped: [...skipped, ...deferredLiq.map((x) => ({ ...x, decision: { ...x.decision, action: "skip" as const, reason: "per-tick cap", detail: "deferred to the next tick" } }))],
    atRisk, repayMarkets: [...repayMarkets], coolingDown: [...coolingDown].filter((k) => !repayMarkets.has(k)), legs: evals.length };
}

/**
 * A liquidation that LANDED on `market` changed that Market (mode 0: oi, rawBasis, the opposite side's adl factor, the
 * buffer, possibly the status), so what this tick still plans there was evaluated on a state that no longer exists.
 * Re-evaluates the remaining liquidations that touch `market` (their own leg or a sibling refreshed by their bundle) on
 * `markets` — the caller has re-read that Market — and keeps the ones still due, with the fresh evaluation and decision.
 * The others are returned in `dropped` (healthy now, the market stopped, the policy says no). Order is kept. Pure.
 */
export function replanAfterLiquidation(
  rest: readonly PlannedLiquidation[], market: string, markets: ReadonlyMap<string, MktState>, pfls: readonly PflState[], pol: LiquidatorPolicy, curSlot: bigint,
): { keep: PlannedLiquidation[]; dropped: PlannedLiquidation[] } {
  const keep: PlannedLiquidation[] = [], dropped: PlannedLiquidation[] = [];
  for (const x of rest) {
    const e = x.eval;
    if (e.market !== market && !e.siblings.some((sb) => sb.market === market)) { keep.push(x); continue; }
    const p = pfls.find((q) => q.key === e.portfolio), m = markets.get(e.market);
    const ne = p && m ? evaluatePortfolio(p, markets, curSlot).find((v) => v.legIndex === e.legIndex && v.market === e.market) : undefined;
    if (!ne || !m) { dropped.push({ ...x, decision: { ...x.decision, action: "skip", reason: "replanned", detail: "the leg is no longer in the snapshot" } }); continue; }
    const decision = decideLiquidation(ne, m, pol);
    const item = { eval: ne, decision, urgency: ne.liq.deficit + ne.liq.settle.badDebt };
    if (decision.action === "liquidate") keep.push(item); else dropped.push(item);
  }
  return { keep, dropped };
}

// ---------------------------------------------------------------- mode-1 takeover: the liquidator's side, slices, unload
// Source: percolator-lean dcf6996, Percolator/Program.lean handleLiquidate :1820-2012.
//   :1867       rawClose = reqQty unless shortfall > 0, (freeCap == 0 && legLock == 0), reqQty == 0 or reqQty >= rawB
//   :1895       the WHOLE leg must be liquidatable (eq < cachedMm) — also for a partial close
//   :1900-1912  the fee is computed on the CLOSED notional: min(max(deficit, maxFee / 4), maxFee), maxFee = liqFeeBps of it,
//               paid from the victim to the liquidator's TOKEN account (not into the takeover portfolio)
//   :1916-1923  #107: a partial close must leave the remainder AT OR ABOVE maintenance margin after the fee
//               (postAvail > 0, postAvail + posPnl >= remMm >= minMm), else 103. So every accepted slice makes the victim
//               healthy again: a second slice is only possible after the mark has moved further against it (116 before).
//   :1964-1970  the liquidator's portfolio: its leg on the market must be FLAT or on the victim's side (121), it is
//               settled (allowBankrupt = false), credited rawClose AT THE CURRENT K (no discount, no equity comes with the
//               position), then requirePortfolioIm (:374-377): every open leg refreshed in this slot and fully locked,
//               capital + totalLockedMm >= totalIm.
// Hence the two bounds of a slice: qMin from #107 (it grows with the victim's deficit) and qMax from the liquidator's
// free capital. A slice exists while qMin <= qMax.
export interface TakeoverCreditSim {
  ok: boolean;
  err?: "invalidSide" | "portfolioFull" | "insufficientMargin" | "stalePortfolioLeg";
  /** leg slot of the takeover portfolio that received the position (-1: none) */
  legIndex: number;
  /** capital + totalLockedMm and totalIm of the takeover portfolio after the credit (what requirePortfolioIm compares) */
  equity: bigint; totalIm: bigint;
}
/**
 * The liquidator's half of Liquidate mode 1 (:1964-1970) on (market AFTER the victim's settlement, takeover portfolio) —
 * MUTATES both. The takeover portfolio's legs on OTHER markets are settled first when their market is in `others` (the
 * transaction carries a RefreshLeg for each of them); a leg whose market is not given fails stalePortfolioLeg.
 */
export function simTakeoverCredit(m: MktState, liq: PflState, side: number, rawAdd: bigint, curSlot: bigint, others: ReadonlyMap<string, MktState> = new Map()): TakeoverCreditSim {
  const out = (err: TakeoverCreditSim["err"] | null, legIndex: number): TakeoverCreditSim => ({ ok: err === null, ...(err ? { err } : {}), legIndex, equity: liq.capital + liq.totalLockedMm, totalIm: liq.totalIm });
  for (const l of liq.legs) {
    if (l.side === SIDE.FLAT || l.market === m.key) continue;
    const om = others.get(l.market);
    if (!om) return out("stalePortfolioLeg", l.index);
    if (!simSettleLeg(om, liq, l, curSlot, false).ok) return out("insufficientMargin", l.index);
  }
  let leg = liq.legs.find((l) => l.marketId === m.marketId);
  if (!leg) {
    if (liq.legs.length >= MAX_LEGS) return out("portfolioFull", -1);
    let idx = 0; while (liq.legs.some((l) => l.index === idx)) idx++;
    leg = { index: idx, side: SIDE.FLAT, market: m.key, marketId: m.marketId, rawBasis: 0n, entryK: 0n, posPnl: 0n, cachedMm: 0n, cachedIm: 0n, lastRefreshSlot: 0n, lockedMm: 0n, bankruptMark: 0 };
    liq.legs.push(leg);
  }
  if (leg.side !== SIDE.FLAT && leg.side !== side) return out("invalidSide", leg.index);
  if (!simSettleLeg(m, liq, leg, curSlot, false).ok) return out("insufficientMargin", leg.index);
  if (leg.side === SIDE.FLAT) { leg.side = side; leg.entryK = kOf(m, side); if (m.activeLegs !== undefined) m.activeLegs += 1n; }   // creditLegRaw :1408-1418
  leg.rawBasis += rawAdd;
  simSyncLegMargins(m, liq, leg, curSlot);
  for (const l of liq.legs) if (l.side !== SIDE.FLAT && (l.bankruptMark !== 0 || l.lockedMm < l.cachedMm)) return out("insufficientMargin", l.index);
  return out(liq.capital + liq.totalLockedMm >= liq.totalIm ? null : "insufficientMargin", leg.index);
}

export interface TakeoverSliceOpts {
  /** false = whole legs only (the behaviour before slices) */
  slice: boolean;
  /** share of the takeover portfolio's equity that is NOT used (bps): the mark moves between the read and the landing
   *  slot, and the position's initial margin moves with it */
  safetyBps: bigint;
  /** a slice below this notional (quote atoms) is not worth a transaction */
  minNotional?: bigint;
}
export interface TakeoverSlicePlan {
  /** a Liquidate mode 1 with `reqQty` passes on both sides */
  feasible: boolean;
  /** what to put into the instruction (0 = the whole leg) and what the program will close */
  reqQty: bigint; rawClose: bigint; full: boolean;
  /** largest raw quantity whose initial margin the takeover portfolio can lock (after the safety margin); 0 = none */
  qMax: bigint;
  /** smallest raw quantity that leaves the victim's remainder at maintenance margin (#107); rawBasis = only the whole leg */
  qMin: bigint;
  /** largest PARTIAL quantity the victim's side accepts (#107): below rawBasis - 1 when the fee on a larger close would
   *  leave a small remainder under its minMm floor; 0 = no partial quantity passes (rawBasis for a whole-leg plan) */
  qTop: bigint;
  reason: "full" | "slice" | "not-liquidatable" | "slices-off" | "no-capital" | "deficit-too-large" | "dust" | "blocked" | "liquidator-leg";
  detail: string;
  /** the transaction on clones at the chosen quantity (at reqQty 0 when not feasible) */
  sim: BundleSim; credit: TakeoverCreditSim;
  /** the takeover portfolio after the transaction */
  liqAfter: PflState;
}
/**
 * How much of a solvent under-margined leg one takeover portfolio can take in ONE Liquidate mode 1, on the exact
 * simulation of both sides: the whole leg when its initial margin fits, else (opts.slice) the LARGEST quantity that fits
 * — provided that quantity is enough to bring the victim's remainder back to maintenance margin (#107). Pure.
 */
export function planTakeoverSlice(victim: PflState, legIndex: number, markets: ReadonlyMap<string, MktState>, liqPfl: PflState, curSlot: bigint, opts: TakeoverSliceOpts): TakeoverSlicePlan {
  const src = victim.legs.find((l) => l.index === legIndex);
  if (!src) throw new Error(`planTakeoverSlice: no leg slot ${legIndex}`);
  const rawB = src.rawBasis, side = src.side;
  const safety = opts.safetyBps < 0n ? 0n : opts.safetyBps > 9_999n ? 9_999n : opts.safetyBps;
  const attempt = (q: bigint) => {
    const sim = simLiquidationBundle(victim, legIndex, markets, curSlot, 1, q);
    const liq = clonePfl(liqPfl);
    const mk = new Map<string, MktState>();
    for (const [k, v] of markets) mk.set(k, sim.markets.get(k) ?? cloneMkt(v));
    const credit = simTakeoverCredit(mk.get(src.market)!, liq, side, q === 0n || q >= rawB ? rawB : q, curSlot, mk);
    const fits = credit.ok && mulDiv(credit.equity, BPS_DEN - safety, BPS_DEN) >= credit.totalIm;
    return { sim, credit, liq, fits };
  };
  const done = (a: ReturnType<typeof attempt>, feasible: boolean, reqQty: bigint, qMax: bigint, qMin: bigint, reason: TakeoverSlicePlan["reason"], detail: string, qTop: bigint = feasible && reqQty === 0n ? rawB : 0n): TakeoverSlicePlan =>
    ({ feasible, reqQty, rawClose: feasible ? a.sim.liq.rawClose : 0n, full: feasible && a.sim.liq.rawClose === rawB, qMax, qMin, qTop, reason, detail, sim: a.sim, credit: a.credit, liqAfter: a.liq });
  const whole = attempt(0n);
  if (whole.sim.blocked) return done(whole, false, 0n, 0n, rawB, "blocked", whole.sim.blocked);
  if (!whole.sim.liq.ok) return done(whole, false, 0n, 0n, rawB, "not-liquidatable", `Liquidate mode 1 would fail: ${whole.sim.liq.err}`);
  if (whole.credit.err === "invalidSide" || whole.credit.err === "portfolioFull" || whole.credit.err === "stalePortfolioLeg")
    return done(whole, false, 0n, 0n, rawB, "liquidator-leg", whole.credit.err === "invalidSide" ? "the takeover portfolio holds the opposite side on this market" : whole.credit.err === "portfolioFull" ? "the takeover portfolio has no free leg slot" : "a leg of the takeover portfolio is on a market that is not loaded");
  if (whole.fits) return done(whole, true, 0n, rawB, rawB, "full", `the whole leg: total initial margin ${whole.credit.totalIm} <= equity ${whole.credit.equity} (safety ${safety} bps)`);
  const short = `the takeover portfolio's equity ${whole.credit.equity} < total initial margin ${whole.credit.totalIm} with the whole leg`;
  if (!opts.slice) return done(whole, false, 0n, 0n, rawB, "slices-off", `${short}, and slices are off`);
  if (rawB < 2n) return done(whole, false, 0n, 0n, rawB, "no-capital", short);
  // qMax: the largest quantity the takeover portfolio can margin (monotone: more quantity, more initial margin)
  let lo = 0n, hi = rawB - 1n;
  while (lo < hi) { const mid = (lo + hi + 1n) / 2n; if (attempt(mid).fits) lo = mid; else hi = mid - 1n; }
  const qMax = lo;
  // The victim's side (#107): a partial close q passes while  postAvail(q) + posPnl >= remMm(q).  The fee grows with q
  // and remMm falls with it only until the remainder's maintenance margin reaches the minMm floor (qPeak); from there on
  // remMm is constant and only the fee grows. So the accepted quantities are ONE window [qMin, qTop] around qPeak, not
  // "everything from qMin on" (issue #132.2): a slice larger than qTop fails although a smaller one passes.
  const okMemo = new Map<bigint, boolean>();
  const victimOk = (q: bigint) => { let r = okMemo.get(q); if (r === undefined) { const a = attempt(q); r = a.sim.liq.ok && a.sim.liq.rawClose === q; okMemo.set(q, r); } return r; };
  const mV = markets.get(src.market)!;
  const floored = (q: bigint) => marginOfEff(mV, side, effOfRaw(mV, side, rawB - q), mV.mmBps) <= mV.minMm;
  let qPeak = rawB - 1n;
  if (floored(qPeak)) { let a = 1n, b = rawB - 1n; while (a < b) { const mid = (a + b) / 2n; if (floored(mid)) b = mid; else a = mid + 1n; } qPeak = a; }
  // an accepted quantity to search from: the peak (rounding can move it by a unit), else the capital bound itself
  const anchor = [qPeak, qPeak - 1n, qPeak + 1n, qMax].find((q) => q >= 1n && q <= rawB - 1n && victimOk(q));
  let qMin = rawB, qTop = 0n;
  if (anchor !== undefined) {
    let a = 1n, b = anchor; while (a < b) { const mid = (a + b) / 2n; if (victimOk(mid)) b = mid; else a = mid + 1n; } qMin = a;
    a = anchor; b = rawB - 1n; while (a < b) { const mid = (a + b + 1n) / 2n; if (victimOk(mid)) a = mid; else b = mid - 1n; } qTop = a;
  }
  if (qMax === 0n) return done(whole, false, 0n, 0n, qMin, "no-capital", `the takeover portfolio cannot margin a single unit (equity ${liqPfl.capital + liqPfl.totalLockedMm} against total initial margin ${liqPfl.totalIm}; the market's minMm is the floor of any leg's initial margin)`);
  const q = qMax < qTop ? qMax : qTop;
  const at = attempt(q > 0n ? q : qMax);
  if (!(q >= qMin && at.sim.liq.ok && at.sim.liq.rawClose === q && at.fits))
    return done(whole, false, 0n, qMax, qMin, "deficit-too-large", `the takeover portfolio can margin at most ${qMax} of ${rawB}, but the remainder is only back at maintenance margin from ${qMin === rawB ? "the whole leg" : qMin} on (deficit ${whole.sim.liq.deficit}): out of reach of this capital until the leg is bankrupt`, qTop);
  if (opts.minNotional !== undefined && at.sim.liq.notional < opts.minNotional)
    return done(whole, false, 0n, qMax, qMin, "dust", `the largest slice (${q}, notional ${at.sim.liq.notional}) is below the minimum ${opts.minNotional}`, qTop);
  return done(at, true, q, qMax, qMin, "slice", `slice ${q} of ${rawB} (the victim's remainder is at maintenance margin for ${qMin}..${qTop}${q < qMax ? `; the capital would margin ${qMax}, but past ${qTop} the fee on the larger close leaves the small remainder below its minMm floor` : ""}); total initial margin ${at.credit.totalIm} <= equity ${at.credit.equity} (safety ${safety} bps)`, qTop);
}

export interface UnloadFill {
  /** TradeWithMatcher mode: 1 = reduce-only close against inventory the AMM holds on the other side (dcf6996: no band,
   *  always sent with a limit price), 4 = netted fill (the AMM takes the position: inside the matcher band only) */
  mode: 1 | 4;
  qty: bigint;
  /** MatcherLeg.takerIsLong for that mode (mode 1: the side we HOLD; mode 4: the direction we trade) */
  takerIsLong: boolean;
  /** worst acceptable price (E6) */
  limitPrice: bigint;
}
export interface UnloadPlan {
  fills: UnloadFill[];
  /** quantity no fill covers (the AMM's inventory cap is reached, or maxFills) */
  left: bigint;
  /** why something is left ("" when nothing is) */
  note: string;
  /** which of the AMM's two limits on inventory-increasing fills is the smaller one here: its per-market inventory cap
   *  (maxInvQty, 602) or its per-market share of the LP's equity (maxUtilBps, 603); "" when nothing was limited */
  cappedBy: "" | "inventory" | "utilisation";
  /** the largest inventory (matcher units = rawBasis) the AMM may hold on this market under both limits */
  invLimit: bigint;
}
/** The OracleAmm's utilisation limit on one market as an inventory (OracleAmmMatcher.lean :954-960 @ dcf6996): an
 *  inventory-increasing fill needs  ceil(postInv x max(mark, feed) / 1e6) <= floor(floor(equity x maxUtilBps / 1e4) / n),
 *  which is  postInv <= floor(that x 1e6 / max(mark, feed)).  null = the ctx has no utilisation limit (maxUtilBps 0). */
export function ammUtilMaxInv(u: { lpEquity: bigint; maxUtilBps: bigint; allowedCount: number | bigint; refPrice: bigint }): bigint | null {
  if (u.maxUtilBps <= 0n) return null;
  const n = BigInt(u.allowedCount);
  if (n <= 0n || u.refPrice <= 0n) return 0n;
  return mulDiv(mulDiv(u.lpEquity, u.maxUtilBps, BPS_DEN) / n, POS_SCALE, u.refPrice);
}
/** What a mode-1 (reduce-only) trade can close of a leg, in effective units: sideCapAndRedU64 :1432-1437 — the leg's
 *  share of the side's open interest, floor(rawBasis x oi / rawBasisSide) (= rawBasis while the side has no ADL
 *  haircut). Closing exactly this much flattens the leg. legEffQty goes through the stored adl factor instead and can be
 *  one unit lower on a haircut side. */
export function legClosableQty(m: Pick<MktState, "oiLong" | "oiShort" | "rawBasisLong" | "rawBasisShort">, l: Pick<LegState, "side" | "rawBasis">): bigint {
  if (l.side === SIDE.FLAT || l.rawBasis === 0n) return 0n;
  const oi = l.side === SIDE.LONG ? m.oiLong : m.oiShort, rawSide = l.side === SIDE.LONG ? m.rawBasisLong : m.rawBasisShort;
  if (rawSide === 0n) return 0n;
  return min(oi === rawSide ? l.rawBasis : mulDiv(l.rawBasis, oi, rawSide), oi);
}
/** What the keeper asks an OracleAmm to take of a leg it holds (#133.1). v2: the on-chain close cap (legClosableQty) —
 *  a fill of exactly the cap snaps the raw reduction to the whole leg (sideCapAndRedU64 :1276-1286 @ 06b4f17). The
 *  effective quantity through the stored adl factor (legEffQty) can be one unit lower on a side with an ADL haircut:
 *  the fill then leaves raw basis whose effective size is 0, which mode 1 (:1308-1314) and the hand-off (:1478-1481)
 *  both refuse with 103 — and a leg of effective size 0 with a cap of 1 would never be unloaded at all.
 *  r4 is unchanged (the effective quantity, as before). */
export function unloadOwnQty(m: MktState, l: Pick<LegState, "side" | "rawBasis">): bigint {
  return (m.abi ?? "r4") === "v2" ? legClosableQty(m, l) : legEffQty(m, l);
}
/** A side whose open interest is below its raw basis (an ADL haircut): closes burn raw basis with rounding. */
export const sideHasHaircut = (m: Pick<MktState, "oiLong" | "oiShort" | "rawBasisLong" | "rawBasisShort">, side: number) =>
  side === SIDE.LONG ? m.oiLong !== m.rawBasisLong : side === SIDE.SHORT ? m.oiShort !== m.rawBasisShort : false;
/** Fills of one unload plan the keeper may send before it reads the state again (#133.1). A plan is sized on ONE
 *  snapshot. On a v2 side with an ADL haircut each fill burns ceil(q x rawSide / oi) raw basis, so the close cap left
 *  after a fill of q can be cap - q - 1: a second mode-4 fill sized cap - q would hand off cap - q - 1 and OPEN the
 *  last unit on the other side (tradeNettedCore :1556-1576 — the simulation passes). One fill per tick there: the
 *  next tick plans the rest on the state the fill left. Without a haircut the cap is the raw basis and fills add up. */
export function unloadFillsPerTick(m: MktState, side: number, lpSide: number, maxFills: number): number {
  if ((m.abi ?? "r4") !== "v2") return maxFills;
  const lpOpposite = lpSide !== SIDE.FLAT && lpSide !== side;
  return sideHasHaircut(m, side) || (lpOpposite && sideHasHaircut(m, lpSide)) ? 1 : maxFills;
}
/**
 * Fills that hand a taken-over position to an OracleAmm LP, in sending order. Pure; quantities are EFFECTIVE units.
 *   1. while the LP holds inventory on the OTHER side (we are short, it is long): mode-1 closes of at most maxFillQty,
 *      up to that inventory — the unbanded path of dcf6996 (the core answers 125 / 121 against a flat / same-side LP);
 *   2. the rest as mode-4 fills of at most maxFillQty until the LP's inventory on OUR side reaches the smaller of
 *      maxInvQty (602) and — when `util` is given — the ctx's utilisation limit (603, ammUtilMaxInv): the matcher does
 *      not clamp an oversized fill, it rejects it, so the fill is cut to the room here. These fills are banded: the
 *      matcher rejects them (604) while |feed - mark| + conf + edge exceeds min(8 x maxMove, IM - MM).
 * No fill is larger than what we hold (a mode-4 fill beyond it would flip the position).
 * `lpQty` is what a mode-1 trade can close of the LP's leg (legClosableQty); `lpRawQty` (default lpQty) is the leg's
 * rawBasis, which is what the matcher counts as its inventory — the two differ on a side with an ADL haircut.
 */
export function planUnload(a: {
  side: number; qty: bigint; lpSide: number; lpQty: bigint; maxFillQty: bigint; maxInvQty: bigint; markPrice: bigint;
  /** limit = mark +- this (bps) */
  slippageBps: bigint; maxFills: number;
  lpRawQty?: bigint;
  /** the ctx's utilisation limit: the LP's equity (capital + totalLockedMm after its legs are settled), the ctx's
   *  maxUtilBps and allowedCount, and max(mark, feed price). Omitted = only maxInvQty limits (as before). */
  util?: { lpEquity: bigint; maxUtilBps: bigint; allowedCount: number | bigint; refPrice: bigint };
}): UnloadPlan {
  const fills: UnloadFill[] = [];
  const utilInv = a.util ? ammUtilMaxInv(a.util) : null;
  const invLimit = utilInv !== null && utilInv < a.maxInvQty ? utilInv : a.maxInvQty;
  const byUtil = utilInv !== null && utilInv < a.maxInvQty;
  if (a.side === SIDE.FLAT || a.qty <= 0n) return { fills, left: 0n, note: "", cappedBy: "", invLimit };
  const weAreLong = a.side === SIDE.LONG;
  const d = mulDiv(a.markPrice, a.slippageBps, BPS_DEN);
  const limitPrice = weAreLong ? max(1n, a.markPrice - d) : a.markPrice + d;     // we sell when long, buy when short
  const cap = a.maxFillQty > 0n ? a.maxFillQty : a.qty;
  let left = a.qty;
  const opposite = a.lpSide !== SIDE.FLAT && a.lpSide !== a.side && a.lpQty > 0n;
  let reducible = opposite ? a.lpQty : 0n;
  while (left > 0n && reducible > 0n && fills.length < a.maxFills) {
    const q = min(min(left, reducible), cap);
    fills.push({ mode: 1, qty: q, takerIsLong: weAreLong, limitPrice });
    left -= q; reducible -= q;
  }
  // after the reducing part the LP is flat (or it was flat / on our side from the start): it now takes OUR side
  let room = reducible > 0n ? 0n : invLimit - (!opposite && a.lpSide === a.side ? a.lpRawQty ?? a.lpQty : 0n);
  if (room < 0n) room = 0n;
  while (left > 0n && room > 0n && fills.length < a.maxFills) {
    const q = min(min(left, room), cap);
    fills.push({ mode: 4, qty: q, takerIsLong: !weAreLong, limitPrice });
    left -= q; room -= q;
  }
  const perTick = left > 0n && fills.length >= a.maxFills;
  const note = left === 0n ? "" : perTick ? `${left} left for the next tick (at most ${a.maxFills} fills per tick)`
    : byUtil ? `${left} cannot be unloaded: the AMM's utilisation limit is reached (inventory at most ${invLimit} = ${a.util!.maxUtilBps} bps of the LP's equity ${a.util!.lpEquity} over ${a.util!.allowedCount} market(s) at ${a.util!.refPrice}; its inventory cap is ${a.maxInvQty})`
    : `${left} cannot be unloaded: the AMM's inventory cap (${a.maxInvQty}) is reached`;
  return { fills, left, note, cappedBy: left === 0n || perTick ? "" : byUtil ? "utilisation" : "inventory", invLimit };
}

/**
 * Closed-form bound behind the slice loop (for sizing capital; the keeper itself uses the exact simulation). For a leg
 * of notional N with maintenance margin mm, initial margin im and liquidation fee f (bps):
 *   - a takeover portfolio with free equity C margins a slice of notional  S = C x 10^4 / im;
 *   - a slice of notional S cures a deficit of at most  S x (mm - f) / 10^4  (the fee can reach f of S);
 *   - so the leg is servable while  deficit <= C x (mm - f) / im, and the deficit grows by (1 + mm / 10^4) x N per unit
 *     of adverse move (a short; a long: 1 - mm / 10^4, which is the easier side).
 * Returns the move (bps of the mark, floor) the mark may run past the liquidation point — between two keeper cycles, or
 * while the capital is tied up — before the leg is out of reach until it is bankrupt.
 */
export function sliceReachBps(a: { capital: bigint; notional: bigint; imBps: bigint; mmBps: bigint; liqFeeBps: bigint; safetyBps?: bigint }): bigint {
  if (a.notional <= 0n || a.imBps <= 0n || a.mmBps <= a.liqFeeBps) return 0n;
  const c = mulDiv(a.capital, BPS_DEN - (a.safetyBps ?? 0n), BPS_DEN);
  const cure = mulDiv(c, a.mmBps - a.liqFeeBps, a.imBps);
  return mulDiv(cure * BPS_DEN, BPS_DEN, a.notional * (BPS_DEN + a.mmBps));
}

// ---------------------------------------------------------------- the keeper's own capital: fee recycling, alarms, top-up
// Liquidate pays the liquidation fee (mode 0 and mode 1) to the LIQUIDATOR'S TOKEN ACCOUNT, while every unload of a
// taken-over slice costs the TAKEOVER PORTFOLIO its slippage: left alone, the portfolio that sizes the slices shrinks
// and the fees pile up beside it. planCapital is the keeper's answer, pure: what to deposit back (DepositCollateral is
// permissionless and needs no leg refresh), what to alarm on, and — only when the operator switched it on — what to
// pull from a funder wallet. A deployment without a takeover portfolio (round 4) gets no action and no capital alarm.
export interface CapitalPolicy {
  /** quote atoms left in the liquidator's fee token account (RECYCLE_KEEP_USD) */
  recycleKeep: bigint;
  /** smallest deposit worth a transaction: anyone can send dust to the token account (RECYCLE_MIN_USD) */
  recycleMin: bigint;
  /** ALARM floor of a takeover portfolio's FREE capital (TAKEOVER_MIN_USD) */
  takeoverMin: bigint;
  /** ALARM floor of the liquidator key's SOL, lamports (LIQ_SOL_MIN) */
  solMin: bigint;
  /** false = never plan a recycle (RECYCLE=off, or a tick that must not spend time on it): the alarms still count */
  recycle: boolean;
  /** TOPUP_FROM_FUNDER: when the neediest portfolio's free capital is below `takeoverMin`, bring its EQUITY up to
   *  `target` from the funder (equity, not free capital: with a slice stuck the free capital stays low whatever is
   *  deposited, and the top-up would go on to the daily cap), leaving `funderKeep` in the funder's token account and
   *  never more than `room` (what is left of the per-24 h cap). null = off (the default) */
  topup: { target: bigint; funderKeep: bigint; room: bigint } | null;
}
export interface CapitalInput {
  /** the liquidator key (owner of the fee token account and of the takeover portfolios); null = unknown */
  owner: string | null;
  dex: string;
  /** balance of the liquidator's fee token account; null = the account does not exist / was not read */
  feeBalance: bigint | null;
  /** lamports of the liquidator key; null = not read */
  solLamports: bigint | null;
  /** the configured takeover portfolios (keys) and those of them found on chain as Portfolio accounts */
  configured: readonly string[];
  portfolios: readonly PflState[];
  /** balance of the funder's token account; null = not read (top-up off) or missing */
  funderBalance: bigint | null;
}
export interface CapitalRow {
  portfolio: string;
  /** capital + totalLockedMm: what requirePortfolioIm compares with totalIm */
  equity: bigint;
  /** equity - totalIm (>= 0): the initial margin of the NEXT slice has to fit into this — what planTakeoverSlice sizes from */
  free: bigint;
  /** open legs (slices not unloaded yet) */
  held: number;
  /** a portfolio of this dex owned by the liquidator key (only such a one is funded or counted on) */
  usable: boolean;
}
export interface CapitalAlarm { kind: "capital" | "sol" | "portfolio" | "funder"; portfolio?: string; detail: string }
export interface CapitalPlan {
  rows: CapitalRow[];
  /** DepositCollateral from the liquidator's fee token account */
  recycle: { portfolio: string; amount: bigint } | null;
  /** DepositCollateral from the funder's token account (TOPUP_FROM_FUNDER only) */
  topup: { portfolio: string; amount: bigint } | null;
  alarms: CapitalAlarm[];
}
/** Free takeover capital: the room for the next slice's initial margin (equity - totalIm, floored at 0). Flat = capital. */
export const takeoverFreeCapital = (p: Pick<PflState, "capital" | "totalLockedMm" | "totalIm">): bigint => max(0n, p.capital + p.totalLockedMm - p.totalIm);
const usd6 = (x: bigint) => `$${x / 1_000_000n}.${(x % 1_000_000n).toString().padStart(6, "0")}`;
export function planCapital(a: CapitalInput, pol: CapitalPolicy): CapitalPlan {
  const alarms: CapitalAlarm[] = [];
  if (a.solLamports !== null && a.solLamports < pol.solMin)
    alarms.push({ kind: "sol", detail: `the liquidator key holds ${(Number(a.solLamports) / 1e9).toFixed(5)} SOL < ${(Number(pol.solMin) / 1e9).toFixed(5)} (LIQ_SOL_MIN): top it up or it stops being able to liquidate` });
  const rows: CapitalRow[] = [];
  for (const k of a.configured) {
    const p = a.portfolios.find((x) => x.key === k);
    if (!p) { alarms.push({ kind: "portfolio", portfolio: k, detail: `the configured takeover portfolio ${k} is not a Portfolio account of the program` }); continue; }
    const usable = p.dex === a.dex && (a.owner === null || p.owner === a.owner);
    rows.push({ portfolio: k, equity: p.capital + p.totalLockedMm, free: takeoverFreeCapital(p), held: p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n).length, usable });
    if (!usable) alarms.push({ kind: "portfolio", portfolio: k, detail: `the configured takeover portfolio ${k} is ${p.dex !== a.dex ? "on another dex" : `owned by ${p.owner}, not by the liquidator key`}: it cannot take over and is not funded` });
  }
  // the neediest usable portfolio (least free capital; the first one configured on a tie) receives the money
  const usable = rows.filter((r) => r.usable);
  const needy = usable.reduce<CapitalRow | null>((b, r) => (b === null || r.free < b.free ? r : b), null);
  let recycle: CapitalPlan["recycle"] = null, topup: CapitalPlan["topup"] = null;
  if (needy && pol.recycle && a.owner !== null && a.feeBalance !== null) {
    const amount = a.feeBalance - pol.recycleKeep;
    if (amount > 0n && amount >= pol.recycleMin) recycle = { portfolio: needy.portfolio, amount };
  }
  const incoming = (r: CapitalRow) => (recycle && recycle.portfolio === r.portfolio ? recycle.amount : 0n);
  if (needy && pol.topup && needy.free + incoming(needy) < pol.takeoverMin) {
    const want = pol.topup.target - needy.equity - incoming(needy);
    const have = a.funderBalance === null ? 0n : max(0n, a.funderBalance - pol.topup.funderKeep);
    const room = max(0n, pol.topup.room);
    const amount = min(min(want, have), room);
    if (amount > 0n && amount >= pol.recycleMin) topup = { portfolio: needy.portfolio, amount };
    else alarms.push({ kind: "funder", portfolio: needy.portfolio, detail: `TOPUP_FROM_FUNDER cannot refill the takeover portfolio ${needy.portfolio}: ${want <= 0n ? `its equity ${usd6(needy.equity + incoming(needy))} is already at TOPUP_TARGET_USD ${usd6(pol.topup.target)} (the capital is tied up in a held slice)`
      : a.funderBalance === null ? "the funder's token account was not found"
      : have <= room ? `the funder's token account holds ${usd6(a.funderBalance)} (FUNDER_KEEP_USD ${usd6(pol.topup.funderKeep)} stays there)`
      : `the 24 h cap is used up (${usd6(room)} left of TOPUP_MAX_USD_PER_DAY)`}` });
  }
  // the alarm counts what this very plan deposits from the fee account (a fee waiting one tick for its recycle is not
  // a shortage); a top-up is NOT counted: capital that had to be pulled from the funder is worth the operator's look
  for (const r of usable) {
    const after = r.free + incoming(r);
    if (after >= pol.takeoverMin) continue;
    const tp = topup && topup.portfolio === r.portfolio ? topup.amount : 0n;
    alarms.push({ kind: "capital", portfolio: r.portfolio, detail: `takeover portfolio ${r.portfolio} has ${usd6(after)} of free capital (equity ${usd6(r.equity)} less the initial margin of ${r.held} held leg(s)${incoming(r) > 0n ? `, plus ${usd6(incoming(r))} of fees being recycled` : ""}) < TAKEOVER_MIN_USD ${usd6(pol.takeoverMin)}: ` +
      `${r.held > 0 ? "it holds a slice (the unload frees its margin); beyond that, " : ""}${tp > 0n ? `TOPUP_FROM_FUNDER deposits ${usd6(tp)} from the funder` : "deposit USDC into it (DepositCollateral is open to anyone) — the slices it can take shrink with it and a victim's deficit outgrows them sooner"}` });
  }
  return { rows, recycle, topup, alarms };
}

/** TOPUP_MAX_USD_PER_DAY: what is left of the cap, given the top-ups sent ({ ms, amount }) in the 24 h before `nowMs`. */
export function topupRoom(maxPerDay: bigint, sent: readonly { ms: number; amount: bigint }[], nowMs: number): bigint {
  const used = sent.reduce((s, x) => (x.ms > nowMs - 86_400_000 && x.ms <= nowMs ? s + x.amount : s), 0n);
  return max(0n, maxPerDay - used);
}
