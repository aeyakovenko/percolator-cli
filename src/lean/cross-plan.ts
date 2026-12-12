/**
 * PURE sizes of the "one cross-margined prize against the OracleAmm" layout (scripts/lean-canary.ts and
 * the PRIZE_LAYOUT=cross default of scripts/lean-v2-deploy.ts): no RPC, no keys. Unit-tested in
 * tests/lean/cross-plan.test.ts.
 *
 * The layout: ONE user portfolio holds a long on one market and a short on the other, both opened against the
 * OracleAmm, so the AMM's LP portfolio carries the opposite inventory on both markets. What limits the size, in the
 * order the chain checks it:
 *   - the taker's own initial margin: notional <= equity x 1e4 / imBps;
 *   - the matcher's per-market inventory cap `maxInvQty` (602) — a parameter of the ctx, frozen (no owner);
 *   - the matcher's utilisation cap (603): ceil(inv x price / 1e6) <= floor(floor(lpEquity x maxUtilBps / 1e4) / n);
 *   - the matcher's ENTRY cap (609, 9db4c10): the LP's initial margin over ALL its legs, after the fill, within a
 *     tenth of its equity: sum(notional) x imBps / 1e4 <= lpEquity / 10 (at IM 500: all inventory <= 2 x equity).
 */
import { AMM_ENTRY_IM_DIV } from "./constants.js";
const BPS = 10_000n;
const POS = 1_000_000n;
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
/** notional of `raw` units at `mark` (ceil), quote atoms */
export const notionalAtMark = (raw: bigint, mark: bigint) => ceilDiv(raw * mark, POS);

export type CrossLimit = "target" | "maxInvQty" | "utilization" | "lpMargin" | "ownMargin";
export interface CrossLegInput {
  symbol: string;
  /** true = the cross portfolio BUYS this market (the LP ends short) */
  takerIsLong: boolean;
  /** Market.markPrice (E6) */
  mark: bigint;
  /** the ctx slot's caps (position units) */
  maxInvQty: bigint; maxFillQty: bigint;
  /** the LP's inventory on this market NOW, as the matcher counts it: units on the side this leg's fills ADD to
   *  (a cross that buys adds to an LP short). Includes what the cross itself already opened (a resumed run). */
  lpInvSameSide: bigint;
  /** units the cross portfolio already holds on this leg's side (a resumed run) */
  held: bigint;
  /** Market.minMm: the core and the matcher charge a non-flat leg max(ceil(notional x imBps / 1e4), minMm) of
   *  initial margin (#143). Optional for old callers (0 = linear only). */
  minMm?: bigint;
}
export interface CrossPlanInput {
  /** the cross portfolio's collateral (capital + locked margin), micro-USD */
  equity: bigint;
  /** wanted total notional / equity, in bps (40000 = 4x) */
  leverageBps: bigint;
  imBps: bigint;
  /** share of the taker's / the LP's initial-margin limit that may be used, in bps (default 9500: the mark moves
   *  between the plan and the fill, and a portfolio born AT its limit can do nothing afterwards) */
  marginUseBps?: bigint;
  legs: readonly CrossLegInput[];
  lp: { equity: bigint; maxUtilBps: bigint; allowedCount: bigint;
    /** initial margin the LP already carries for legs that are NOT the opposite of this cross (third-party inventory) */
    otherIm?: bigint };
}
export interface CrossLegPlan {
  symbol: string; takerIsLong: boolean;
  /** units the leg ends at (held + toOpen) and what is still to open */
  qty: bigint; toOpen: bigint;
  /** ceil(qty x mark / 1e6) */
  notional: bigint;
  /** fills of at most maxFillQty that open `toOpen` */
  fills: bigint;
  /** what stopped the leg below the target ("target" = nothing did) */
  limit: CrossLimit;
  /** the largest quantity each limit alone allows */
  caps: { target: bigint; maxInvQty: bigint; utilization: bigint | null };
}
export interface CrossPlan {
  legs: CrossLegPlan[];
  notional: bigint;
  /** achieved total notional / equity, bps */
  leverageBps: bigint;
  /** the LP's leverage after it: (its opposite legs' notional) / its equity, bps */
  lpLeverageBps: bigint;
  /** the leverage asked for, after the taker's own initial-margin limit */
  askedBps: bigint;
  notes: string[];
}

/** Size the cross portfolio's legs: an equal notional per leg, each cut to what the AMM and both margins allow. */
export function planCross(i: CrossPlanInput): CrossPlan {
  if (i.equity <= 0n || i.legs.length === 0 || i.imBps <= 0n) throw new RangeError("planCross: equity, legs and imBps must be positive");
  const use = i.marginUseBps ?? 9_500n, notes: string[] = [];
  const ownMax = (BPS * BPS * use) / (i.imBps * BPS);                 // leverage bps at `use` of the IM limit
  let asked = i.leverageBps, ownLimited = false;
  if (asked > ownMax) { asked = ownMax; ownLimited = true; notes.push(`the portfolio's own initial margin (${i.imBps} bps) allows ${fmtX(ownMax)} at ${use / 100n}% of its limit: the ${fmtX(i.leverageBps)} asked for is cut to that`); }
  const n = BigInt(i.legs.length), perLeg = (i.equity * asked) / BPS / n;
  const utilNot = i.lp.maxUtilBps > 0n && i.lp.allowedCount > 0n ? (i.lp.equity * i.lp.maxUtilBps) / BPS / i.lp.allowedCount : null;
  let legs: CrossLegPlan[] = i.legs.map((l) => {
    if (l.mark <= 0n || l.maxFillQty <= 0n) throw new RangeError(`planCross: ${l.symbol} needs a mark and a maxFillQty`);
    const target = (perLeg * POS) / l.mark;
    // the LP's inventory that is NOT this cross's (somebody else's fills) uses the cap too
    const foreign = l.lpInvSameSide > l.held ? l.lpInvSameSide - l.held : 0n;
    const invCap = l.maxInvQty > foreign ? l.maxInvQty - foreign : 0n;
    const utilInv = utilNot === null ? null : (utilNot * POS) / l.mark;
    const utilCap = utilInv === null ? null : utilInv > foreign ? utilInv - foreign : 0n;
    let qty = target, limit: CrossLimit = ownLimited ? "ownMargin" : "target";
    if (invCap < qty) { qty = invCap; limit = "maxInvQty"; }
    if (utilCap !== null && utilCap < qty) { qty = utilCap; limit = "utilization"; }
    if (qty < l.held) qty = l.held;                                  // never plans a reduction: what is open stays
    return mkLeg(l, qty, limit, { target, maxInvQty: invCap, utilization: utilCap });
  });
  // the LP's own initial margin over all its legs (the opposite of ours + whatever else it carries)
  // 9db4c10: the matcher admits an inventory-increasing fill only while the LP's TOTAL initial margin stays within a
  // tenth of its equity (609), ten times tighter than the LP portfolio's own initial-margin limit
  const lpRoom = ((i.lp.equity / AMM_ENTRY_IM_DIV) * use) / BPS - (i.lp.otherIm ?? 0n);
  // #143: a non-flat leg's initial margin is max(linear, minMm), as the core and the matcher's entry cap charge it
  const legIm = (notional: bigint, k: number) => {
    if (notional === 0n) return 0n;
    const lin = ceilDiv(notional * i.imBps, BPS), floor = i.legs[k].minMm ?? 0n;
    return lin > floor ? lin : floor;
  };
  const imOf = (ls: CrossLegPlan[]) => ls.reduce((a, l, k) => a + legIm(l.notional, k), 0n);
  // #144: the matcher charges max(fill IM, minMm) on EVERY inventory-increasing fill on top of what the leg already
  // carries, so a leg opened in several fills needs up to one extra minMm of headroom at its last fill
  const lpImOf = (ls: CrossLegPlan[]) => imOf(ls) + ls.reduce((a, l, k) => { const f = l.fills > 1n ? (i.legs[k].minMm ?? 0n) : 0n; return f > a ? f : a; }, 0n);
  // #139.2: both limits are on the SUM of the legs' initial margin, and a held leg (a resumed, uneven cross) is
  // never reduced: its margin is committed first and only what is left goes to the legs still to open. fit() cuts
  // the plan to the highest common notional LEVEL L (each leg at clamp(L, held, planned)) whose total IM fits `room`
  // (exact, on the rounded per-leg sums; equal targets give the old proportional cut).
  const fit = (ls: CrossLegPlan[], room: bigint, limit: CrossLimit, cost: (ls: CrossLegPlan[]) => bigint = imOf): CrossLegPlan[] => {
    const at = (lvl: bigint) => ls.map((l, k) => { const src = i.legs[k]; let q = (lvl * POS) / src.mark; if (q > l.qty) q = l.qty; if (q < src.held) q = src.held; return q === l.qty ? l : mkLeg(src, q, limit, l.caps); });
    let lo = 0n, hi = ls.reduce((a, l) => (l.notional > a ? l.notional : a), 0n);
    while (lo < hi) { const mid = (lo + hi + 1n) / 2n; if (cost(at(mid)) <= room) lo = mid; else hi = mid - 1n; }
    const out = at(lo);
    // #143: a cross is all its legs or none. When the best level rounds one leg to 0 while another opens, every
    // level at which both are non-zero costs more margin (monotone in the level) and does not fit either.
    if (out.some((l) => l.qty === 0n) && out.some((l) => l.qty > 0n)) {
      notes.push(`the ${limit === "lpMargin" ? "AMM's entry cap" : "portfolio's own margin"} leaves room for only some of the legs (each non-flat leg costs at least its minMm): nothing more is opened`);
      return out.map((l, k) => (i.legs[k].held === l.qty ? l : mkLeg(i.legs[k], i.legs[k].held, limit, l.caps)));
    }
    return out;
  };
  const ownRoom = (i.equity * use) / BPS;
  if (imOf(legs) > ownRoom) {
    legs = fit(legs, ownRoom, "ownMargin");
    notes.push(`the portfolio's own initial margin (${i.imBps} bps, at ${use / 100n}% of its limit) with what it already holds leaves $${usd(legs.reduce((a, l) => a + l.notional, 0n))} of notional`);
  }
  if (lpImOf(legs) > (lpRoom > 0n ? lpRoom : 0n)) {
    const maxNot = lpRoom > 0n ? (lpRoom * BPS) / i.imBps : 0n;
    legs = fit(legs, lpRoom > 0n ? lpRoom : 0n, "lpMargin", lpImOf);
    notes.push(`the AMM's entry cap (the LP's initial margin, ${i.imBps} bps of everything it carries, within a tenth of its equity $${usd(i.lp.equity)}) allows $${usd(maxNot)} of opposite notional at ${use / 100n}% of that cap`);
  }
  const held = i.legs.reduce((a, l, k) => a + legIm(notionalAtMark(l.held, l.mark), k), 0n);
  if (held > ownRoom || held > (lpRoom > 0n ? lpRoom : 0n)) notes.push("what the cross already holds is over a margin limit by itself: nothing more is opened");
  const notional = legs.reduce((a, l) => a + l.notional, 0n);
  return { legs, notional, leverageBps: (notional * BPS) / i.equity, lpLeverageBps: i.lp.equity > 0n ? (notional * BPS) / i.lp.equity : 0n, askedBps: asked, notes };
}
function mkLeg(l: CrossLegInput, qty: bigint, limit: CrossLimit, caps: CrossLegPlan["caps"]): CrossLegPlan {
  let toOpen = qty > l.held ? qty - l.held : 0n;
  // a last fill of less than 1 % of maxFillQty is not worth a transaction (and a dust fill can round to nothing)
  if (toOpen > l.maxFillQty && toOpen % l.maxFillQty < l.maxFillQty / 100n) { toOpen -= toOpen % l.maxFillQty; qty = l.held + toOpen; }
  return { symbol: l.symbol, takerIsLong: l.takerIsLong, qty, toOpen, notional: ceilDiv(qty * l.mark, POS), fills: toOpen === 0n ? 0n : ceilDiv(toOpen, l.maxFillQty), limit, caps };
}
const usd = (x: bigint) => `${x / POS}.${(x % POS).toString().padStart(6, "0").slice(0, 2)}`;
export const fmtX = (bps: bigint) => `${bps / BPS}.${((bps % BPS) / 100n).toString().padStart(2, "0")}x`;

export interface SpreadPosition {
  /** capital + locked margin + settled and unsettled PnL, micro-USD */
  equity: bigint;
  /** notional of the long leg(s) and of the short leg(s) at the present mark */
  longNotional: bigint; shortNotional: bigint;
}
export interface AdverseMoves {
  /** the long market alone FALLS by this many bps (null: even a fall to zero does not get there) */
  longOnlyBps: bigint | null;
  /** the short market alone RISES by this many bps (null: no short leg) */
  shortOnlyBps: bigint | null;
  /** both at once: the long market falls AND the short market rises by this many bps each (null: unreachable below a
   *  100 % fall of the long market) */
  bothBps: bigint | null;
}
/** How far the marks must move against a long/short portfolio until its equity is `marginBps` of its notional
 *  (marginBps = mmBps: liquidatable; 0: bankrupt). Equity after a fall x of the long market and a rise y of the short
 *  one is E - L x - S y; the notional then is L (1 - x) + S (1 + y). A move of BOTH markets in the same direction
 *  cancels to the difference of the two notionals: this is a spread position. Already there = 0. */
export function adverseMoves(p: SpreadPosition, marginBps: bigint): AdverseMoves {
  const L = p.longNotional, S = p.shortNotional;
  const num = p.equity * BPS - marginBps * (L + S);                   // (E - m (L + S)) in 1e-4 micro-USD
  const solve = (den: bigint, cap: boolean): bigint | null => {
    if (den <= 0n) return null;
    if (num <= 0n) return 0n;
    const x = ceilDiv(num * BPS, den);
    return cap && x > BPS ? null : x;
  };
  return {
    longOnlyBps: solve(L * (BPS - marginBps), true),
    shortOnlyBps: solve(S * (BPS + marginBps), false),
    bothBps: solve(L * (BPS - marginBps) + S * (BPS + marginBps), L > 0n),
  };
}
export const fmtPct = (bps: bigint | null) => (bps === null ? "never" : `${bps / 100n}.${(bps % 100n).toString().padStart(2, "0")}%`);
/** "BTC -12.50%" / "BTC never (not even at -100%)" */
export const fmtMove = (sym: string, sign: "+" | "-", bps: bigint | null) => (bps === null ? `${sym} never${sign === "-" ? " (not even at -100%)" : ""}` : `${sym} ${sign}${fmtPct(bps)}`);
