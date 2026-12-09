/**
 * Reward-module auction math + the pure decision logic of the REWARD-AUCTION BIDDER keeper
 * (scripts/_lean-reward-bidder.ts). No RPC, no clock, no secrets: state in, numbers / action out.
 * The instruction builders (rewardStartEpoch / rewardSubmitBid / rewardSettleEpoch / rewardClaimQuote), the account
 * parsers and the discovery scans already live in instructions.ts / parsers.ts / discover.ts.
 *
 * ON-CHAIN RULES mirrored here (Percolator/RewardModule.lean @ e3e534d — the CODE, not its stale header comment):
 *   StartEpoch : Q = rolloverQuote + market.rewardAccrued (>= minBatchQuote), Bvirt = min(2^62-1, ceil(Q * rate / 1e6)) >= 1
 *   SettleEpoch: quotePaid = floor(Q * B / (B + Bvirt)), rollover += Q - quotePaid, and the reserve rate is re-calibrated:
 *                  B >= Bvirt (and B > 0, Q > 0) -> rate := clamp(floor(B * 1e6 / Q), 1e3, 1e12)   (the CLEARED rate; no "/4")
 *                  0 < B < Bvirt                 -> rate unchanged
 *                  B == 0                        -> rate := max(1e3, rate / 2)
 *   ClaimQuote : payout_i = floor(Q * b_i / (B + Bvirt))
 *
 * ECONOMICS (value units: V = the pot's fair value in target atoms, L = every OTHER unit of liquidity an entrant is
 * priced against = bids already committed + Bvirt):
 *   - someone who adds `a` on top of L receives V * a / (a + L) for a cost of a. Profit is maximal at
 *         a* = sqrt(V * L) - L        (0 when L >= V)        profit* = (sqrt(V) - sqrt(L))^2
 *     so the share of the pot a best-responding entrant NETS is (1 - sqrt(L / V))^2: 96% at L = 0.0004 V (the
 *     uncalibrated reserve), 0.26% at L = 0.9 V.
 *   - the bidder therefore keeps  bids + Bvirt >= BID_FRACTION * V  (default 0.90). Every atom committed while the
 *     total is <= V earns V / total - 1 >= 0, so the bidder never pays more than the pot is worth at the price it used.
 *   - because a healthy epoch (B >= Bvirt) re-calibrates the reserve to the CLEARED rate, the epoch after a full-size
 *     bid opens with Bvirt ~= BID_FRACTION * V: the reserve then does the defending and the top-up is ~0. A bidder
 *     that ignored Bvirt and bid 0.9 V again would receive Q * 0.9 / 1.8 = half the pot for 0.9 V — a 40% loss. That is
 *     why the size is "top the TOTAL up to f * V" and not "bid f * V".
 */
import type { EpochState } from "./parsers.js";

/** Pyth SOL/USD price feed id (hex, no 0x) — verified against Hermes /v2/price_feeds (Crypto.SOL/USD). */
export const PYTH_SOL_USD_FEED_ID = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";

export const REWARD_MIN_RATE_E6 = 1_000n;
export const REWARD_MAX_RATE_E6 = 1_000_000_000_000n;
export const REWARD_MAX_VIRT_BIDS = (1n << 62n) - 1n;
export const REWARD_MIN_EPOCH_SLOTS = 32n;
const E6 = 1_000_000n;
/** rent-exempt minimum of an account with `space` data bytes (the cluster constant: 6960 lamports / byte incl. the 128 B header) */
const rentFor = (space: number) => (128 + space) * 6960;
/** EpochState (104 B) rent: paid by whoever starts the epoch and NEVER refunded (the program has no close for it). */
export const EPOCH_RENT_LAMPORTS = rentFor(104);
/** BidReceipt (120 B) rent: refunded to the bidder by ClaimQuote. */
export const BID_RECEIPT_RENT_LAMPORTS = rentFor(120);

// ---------------------------------------------------------------- exact on-chain integer math
/** Bvirt = min(2^62-1, ceil(Q * rate / 1e6)) (computeVirtBidsU64). */
export function rewardVirtBids(pot: bigint, reserveRateE6: bigint): bigint {
  if (pot < 0n || reserveRateE6 < 0n) throw new RangeError("rewardVirtBids: negative input");
  const v = (pot * reserveRateE6 + E6 - 1n) / E6;
  return v > REWARD_MAX_VIRT_BIDS ? REWARD_MAX_VIRT_BIDS : v;
}
/** 2e5f160 (V2_REV_CAPS.rewardVirtBidsReject): StartEpoch fails with 100 invalidParams for this pot and rate — the
 *  exact virtual reserve ceil(pot * rate / 1e6) is above 2^62 - 1. Earlier modules store the saturated value instead
 *  (rewardVirtBids). At the maximum rate 1e12 that takes a pot above 4,611,686,018,427 quote atoms. */
export function rewardVirtBidsRejected(pot: bigint, reserveRateE6: bigint): boolean {
  if (pot < 0n || reserveRateE6 < 0n) throw new RangeError("rewardVirtBidsRejected: negative input");
  return (pot * reserveRateE6 + E6 - 1n) / E6 > REWARD_MAX_VIRT_BIDS;
}
/** quotePaid = floor(Q * B / (B + Bvirt)); 0 for an empty epoch. */
export function rewardQuotePaid(pot: bigint, totalBids: bigint, virtBids: bigint): bigint {
  return totalBids > 0n ? (pot * totalBids) / (totalBids + virtBids) : 0n;
}
/** payout of one receipt = floor(Q * b / (B + Bvirt)). */
export function rewardPayout(pot: bigint, bid: bigint, totalBids: bigint, virtBids: bigint): bigint {
  return bid > 0n && totalBids > 0n ? (pot * bid) / (totalBids + virtBids) : 0n;
}
/** The reserve rate SettleEpoch stores for the next epoch (nextReserveRateU64).
 *  `abi` "r4" (default; e3e534d ... ba9b7d8 reward module): healthy (B >= Bvirt) -> the cleared rate, any other
 *    non-zero bid total -> unchanged, B == 0 -> halved.
 *  `abi` "v2" (1ec11db RewardModule.lean:520-535): healthy -> the cleared rate but at most 2 x the previous rate
 *    (MAX_RATE when prev >= MAX_RATE / 2); B >= ceil(Bvirt / 4) -> unchanged; an empty OR dust epoch
 *    (B < ceil(Bvirt / 4)) -> halved. So one bidder can no longer freeze the decay with a 1-atom bid, and a large
 *    bid can no longer ratchet the reserve to the cap in one epoch. */
export function rewardNextReserveRate(prevRateE6: bigint, pot: bigint, totalBids: bigint, virtBids: bigint, abi: "r4" | "v2" = "r4"): bigint {
  const clamp = (x: bigint) => (x < REWARD_MIN_RATE_E6 ? REWARD_MIN_RATE_E6 : x > REWARD_MAX_RATE_E6 ? REWARD_MAX_RATE_E6 : x);
  const half = prevRateE6 >> 1n, halved = half < REWARD_MIN_RATE_E6 ? REWARD_MIN_RATE_E6 : half;
  if (abi === "v2") {
    const upCap = prevRateE6 >= REWARD_MAX_RATE_E6 >> 1n ? REWARD_MAX_RATE_E6 : prevRateE6 << 1n;
    if (totalBids >= virtBids && totalBids > 0n && pot > 0n) {
      if (totalBids / pot >= E6) return upCap;
      const cleared = (totalBids * E6) / pot, r1 = cleared < REWARD_MIN_RATE_E6 ? REWARD_MIN_RATE_E6 : cleared;
      return r1 > upCap ? upCap : r1;
    }
    return totalBids > 0n && totalBids >= (virtBids + 3n) >> 2n ? clamp(prevRateE6) : halved;
  }
  if (totalBids >= virtBids && totalBids > 0n && pot > 0n) return clamp((totalBids * E6) / pot);
  if (totalBids > 0n) return clamp(prevRateE6);
  return halved;
}

// ---------------------------------------------------------------- valuation
/** Fair value of `quoteAtoms` of a USD-pegged quote token, in target atoms, at `targetUsd` per whole target token (floor). */
export function quoteValueInTarget(quoteAtoms: bigint, quoteDecimals: number, targetDecimals: number, targetUsd: number): bigint {
  if (!(targetUsd > 0) || !Number.isFinite(targetUsd)) throw new RangeError(`quoteValueInTarget: bad price ${targetUsd}`);
  return BigInt(Math.floor((Number(quoteAtoms) / 10 ** quoteDecimals / targetUsd) * 10 ** targetDecimals));
}
/** USD value of `targetAtoms`. */
export const targetValueUsd = (targetAtoms: bigint, targetDecimals: number, targetUsd: number): number => (Number(targetAtoms) / 10 ** targetDecimals) * targetUsd;
/** `usd` in target atoms (floor). */
export const usdInTarget = (usd: number, targetDecimals: number, targetUsd: number): bigint => BigInt(Math.max(0, Math.floor((usd / targetUsd) * 10 ** targetDecimals)));

const mulFrac = (x: bigint, f: number): bigint => {
  if (!(f >= 0) || !Number.isFinite(f)) throw new RangeError(`bad fraction ${f}`);
  return (x * BigInt(Math.round(f * 1_000_000))) / E6;
};
const max0 = (x: bigint) => (x > 0n ? x : 0n);
const minB = (a: bigint, b: bigint) => (a < b ? a : b);

// ---------------------------------------------------------------- bid sizing
export interface BidSizingInput {
  /** V: fair value of the epoch pot in target atoms (quoteValueInTarget(Q, ...)) */
  fairValue: bigint;
  /** Bvirt of the epoch */
  virtBids: bigint;
  /** B: every bid committed so far, INCLUDING ours */
  totalBids: bigint;
  /** our receipt's amount as read from chain (never from memory: bids are irrevocable) */
  ourBid: bigint;
  /** f: keep bids + Bvirt >= f * V (0 < f < 1) */
  bidFraction: number;
  /**
   * c >= f (default = f): how far the total may be pushed when OTHER bidders got in first. With c = f the rule is
   * "top the total up to f * V": a rival who commits `a` before us keeps a / f for it (at most (1 - f) V by taking the
   * whole slot). With c > f we still add our own f * V - Bvirt on top of rivals as long as the total stays <= c * V,
   * which caps a first-mover's net at (1 - c) V and our own margin at >= 1 / c - 1.
   */
  contestFraction?: number;
  /** hard cap on OUR total bid in this epoch (MAX_BID_USD converted) */
  maxBid: bigint;
  /** target atoms we can commit right now (token balance + wrappable SOL) */
  inventory: bigint;
  /** top-ups below this are not sent (a transaction fee for nothing) */
  minTopUp?: bigint;
}
export interface BidSizing {
  /** our bid after the top-up */
  target: bigint;
  /** what to send now (0 = nothing to do) */
  topUp: bigint;
  /** what we would have sent with unlimited inventory and no MAX_BID cap */
  wanted: bigint;
  limitedBy: "none" | "maxBid" | "inventory" | "dust";
}
export function sizeBid(i: BidSizingInput): BidSizing {
  const f = i.bidFraction, c = i.contestFraction ?? f;
  if (!(f > 0 && f < 1)) throw new RangeError(`sizeBid: bidFraction ${f} must be in (0, 1)`);
  if (!(c >= f && c <= 1)) throw new RangeError(`sizeBid: contestFraction ${c} must be in [bidFraction, 1]`);
  if (i.ourBid > i.totalBids) throw new RangeError("sizeBid: ourBid > totalBids");
  const others = i.totalBids - i.ourBid;
  // our bid: f*V - Bvirt on its own, never pushing (Bvirt + everybody's bids) past c*V
  const own = mulFrac(i.fairValue, f) - i.virtBids;
  const room = mulFrac(i.fairValue, c) - i.virtBids - others;
  const desired = max0(minB(own, room));
  const wanted = max0(desired - i.ourBid);
  let topUp = wanted, limitedBy: BidSizing["limitedBy"] = "none";
  const capRoom = max0(i.maxBid - i.ourBid);
  if (topUp > capRoom) { topUp = capRoom; limitedBy = "maxBid"; }
  if (topUp > i.inventory) { topUp = max0(i.inventory); limitedBy = "inventory"; }
  if (topUp > 0n && topUp < (i.minTopUp ?? 1n)) { topUp = 0n; if (limitedBy === "none") limitedBy = "dust"; }
  return { target: i.ourBid + topUp, topUp, wanted, limitedBy };
}

// ---------------------------------------------------------------- economics (floats, value units = target atoms)
export interface BestResponse {
  /** a* = sqrt(V * L) - L, floored at 0 */
  bid: number;
  /** value received: V * a / (a + L) */
  payout: number;
  /** payout - bid = (sqrt(V) - sqrt(L))^2 */
  profit: number;
  /** payout / V: the gross share of the pot the entrant walks away with */
  grossFraction: number;
  /** profit / V: the share of the pot (= of the wash trader's own fees) actually RECOVERED net of the burn */
  recoveredFraction: number;
}
/** Best response of an entrant facing `others` = (all bids already in + Bvirt) for a pot worth `fairValue` (same units). */
export function attackerBestResponse(fairValue: number, others: number): BestResponse {
  if (!(fairValue > 0) || !(others >= 0)) throw new RangeError("attackerBestResponse: need fairValue > 0 and others >= 0");
  const bid = Math.max(0, Math.sqrt(fairValue * others) - others);
  const payout = bid > 0 ? (fairValue * bid) / (bid + others) : 0;
  return { bid, payout, profit: payout - bid, grossFraction: payout / fairValue, recoveredFraction: (payout - bid) / fairValue };
}
/** Net value (target-atom units) of holding `bid` in an epoch that clears with `totalBids` (incl. ours) against `virtBids`. */
export function bidPnl(fairValue: number, bid: number, totalBids: number, virtBids: number): number {
  return bid > 0 ? (fairValue * bid) / (totalBids + virtBids) - bid : 0;
}

// ---------------------------------------------------------------- tick planner
export type StartMode = "profit" | "always" | "never";
export interface BidderPolicy {
  bidFraction: number; contestFraction?: number;
  /** MAX_BID_USD: cap on our bid per epoch */
  maxBidUsd: number;
  /** do not send a bid with fewer slots than this left in the window */
  minBidSlots: number;
  /** top-ups worth less than this are not sent */
  minTopUpUsd: number;
  startMode: StartMode;
  /** "profit" mode: start only when (expected auction profit - start cost) >= this */
  minStartNetUsd: number;
  /** what a StartEpoch costs us in USD (EpochState rent, never refunded, + fees) */
  startCostUsd: number;
}
export interface TickState {
  slot: bigint;
  cfg: { activeQuote: bigint; rolloverQuote: bigint; minBatchQuote: bigint; reserveRateE6: bigint; quoteDecimals: number; targetDecimals: number };
  /** Market.rewardAccrued */
  rewardAccrued: bigint;
  /** the cfg's active epoch (only meaningful while cfg.activeQuote > 0 — activeEpochAcc is never cleared) */
  epoch: Pick<EpochState, "settled" | "quotePot" | "virtBids" | "totalBids" | "endSlot"> | null;
  /** our receipt's amount in the active epoch (0 = none) */
  ourBid: bigint;
  /** USD per whole target token; null = no trustworthy price (never bid blind: a wrong LOW price is an overbid) */
  targetUsd: number | null;
  inventory: bigint;
  /** budget governor says stop discretionary spending */
  budgetExhausted?: boolean;
}
export type TickAction =
  | { kind: "wait"; why: string; sizing?: BidSizing }
  | { kind: "settle" }
  | { kind: "bid"; amount: bigint; sizing: BidSizing; fairValue: bigint }
  | { kind: "start"; pot: bigint; virtBids: bigint; bid: bigint; sizing: BidSizing; fairValue: bigint; expectedNetUsd: number };

export function planBidderTick(s: TickState, p: BidderPolicy): TickAction {
  const { cfg } = s;
  const size = (pot: bigint, virtBids: bigint, totalBids: bigint, ourBid: bigint) => {
    const px = s.targetUsd as number;
    const fairValue = quoteValueInTarget(pot, cfg.quoteDecimals, cfg.targetDecimals, px);
    const sizing = sizeBid({
      fairValue, virtBids, totalBids, ourBid, bidFraction: p.bidFraction, contestFraction: p.contestFraction,
      maxBid: usdInTarget(p.maxBidUsd, cfg.targetDecimals, px), inventory: s.inventory,
      minTopUp: usdInTarget(p.minTopUpUsd, cfg.targetDecimals, px) || 1n,
    });
    return { fairValue, sizing };
  };
  if (cfg.activeQuote > 0n) {
    const e = s.epoch;
    if (!e) return { kind: "wait", why: "active epoch account not readable" };
    if (e.settled) return { kind: "wait", why: "active epoch already settled (stale read)" };
    if (s.slot >= e.endSlot) return { kind: "settle" };
    if (s.targetUsd === null) return { kind: "wait", why: "no trusted target price: not bidding" };
    const { fairValue, sizing } = size(e.quotePot, e.virtBids, e.totalBids, s.ourBid);
    if (sizing.topUp === 0n) return { kind: "wait", why: sizing.wanted === 0n ? "total already at target" : `top-up limited by ${sizing.limitedBy}`, sizing };
    if (e.endSlot - s.slot < BigInt(p.minBidSlots)) return { kind: "wait", why: `window closing (${e.endSlot - s.slot} slots left)`, sizing };
    return { kind: "bid", amount: sizing.topUp, sizing, fairValue };
  }
  const pot = cfg.rolloverQuote + s.rewardAccrued;
  if (pot < cfg.minBatchQuote || pot === 0n) return { kind: "wait", why: "pot below minBatchQuote" };
  if (p.startMode === "never") return { kind: "wait", why: "startMode=never" };
  if (s.budgetExhausted) return { kind: "wait", why: "budget exhausted: not starting epochs" };
  if (s.targetUsd === null) return { kind: "wait", why: "no trusted target price: not starting" };
  const virtBids = rewardVirtBids(pot, cfg.reserveRateE6);
  const { fairValue, sizing } = size(pot, virtBids, 0n, 0n);
  const b = Number(sizing.topUp);
  const profitAtoms = bidPnl(Number(fairValue), b, b, Number(virtBids));
  const expectedNetUsd = targetValueUsd(BigInt(Math.floor(profitAtoms)), cfg.targetDecimals, s.targetUsd) - p.startCostUsd;
  if (p.startMode === "profit" && !(sizing.topUp > 0n && expectedNetUsd >= p.minStartNetUsd)) {
    return { kind: "wait", why: `start not worth it (expected net $${expectedNetUsd.toFixed(4)} < $${p.minStartNetUsd})`, sizing };
  }
  return { kind: "start", pot, virtBids, bid: sizing.topUp, sizing, fairValue, expectedNetUsd };
}

// ---------------------------------------------------------------- manifest
export interface RewardTarget { symbol: string; market: string; rewardCfg: string }
/**
 * Every {market, rewardCfg} of a manifest: the top-level pair (round-4 BTC) plus each `markets[SYMBOL]` entry that has
 * a rewardCfg (round 4 ETH, round 5 = one per market). De-duplicated by cfg; `only` filters by symbol.
 */
export function rewardTargetsOfManifest(m: any, only?: string[]): RewardTarget[] {
  const out: RewardTarget[] = [];
  const add = (symbol: string, market: unknown, rewardCfg: unknown) => {
    if (typeof market !== "string" || typeof rewardCfg !== "string" || !market || !rewardCfg) return;
    if (!out.some((t) => t.rewardCfg === rewardCfg)) out.push({ symbol, market, rewardCfg });
  };
  for (const [sym, e] of Object.entries((m?.markets ?? {}) as Record<string, any>)) add(sym.toUpperCase(), e?.market, e?.rewardCfg);
  if (m?.market && m?.rewardCfg) {
    const sym = Object.entries((m?.markets ?? {}) as Record<string, any>).find(([, e]) => e?.market === m.market)?.[0] ?? "BTC";
    add(sym.toUpperCase(), m.market, m.rewardCfg);
  }
  const want = only?.map((s) => s.toUpperCase());
  return want?.length ? out.filter((t) => want.includes(t.symbol)) : out;
}
