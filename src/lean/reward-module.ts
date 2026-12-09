/**
 * Reward-module auction math: the exact integer rules of StartEpoch / SettleEpoch / ClaimQuote. No RPC, no clock.
 * The instruction builders (rewardStartEpoch / rewardSubmitBid / rewardSettleEpoch / rewardClaimQuote), the account
 * parsers and the discovery scans live in instructions.ts / parsers.ts / discover.ts.
 *
 *   StartEpoch : Q = rolloverQuote + market.rewardAccrued (>= minBatchQuote), Bvirt = ceil(Q * rate / 1e6) >= 1;
 *                rejected (103) when Bvirt would exceed 2^62 - 1
 *   SettleEpoch: quotePaid = floor(Q * B / (B + Bvirt)), rollover += Q - quotePaid, and the reserve rate is
 *                re-calibrated (rewardNextReserveRate)
 *   ClaimQuote : payout_i = floor(Q * b_i / (B + Bvirt))
 *
 * ECONOMICS (V = the pot's fair value in target atoms, L = every OTHER unit of liquidity an entrant is priced against
 * = bids already committed + Bvirt): someone who adds `a` on top of L receives V * a / (a + L) for a cost of a. Profit
 * is maximal at a* = sqrt(V * L) - L (0 when L >= V), profit* = (sqrt(V) - sqrt(L))^2.
 */
export const REWARD_MIN_RATE_E6 = 1_000n;
export const REWARD_MAX_RATE_E6 = 1_000_000_000_000n;
export const REWARD_MAX_VIRT_BIDS = (1n << 62n) - 1n;
const E6 = 1_000_000n;

/** Bvirt = min(2^62-1, ceil(Q * rate / 1e6)) (computeVirtBidsU64). */
export function rewardVirtBids(pot: bigint, reserveRateE6: bigint): bigint {
  if (pot < 0n || reserveRateE6 < 0n) throw new RangeError("rewardVirtBids: negative input");
  const v = (pot * reserveRateE6 + E6 - 1n) / E6;
  return v > REWARD_MAX_VIRT_BIDS ? REWARD_MAX_VIRT_BIDS : v;
}
/** StartEpoch fails with 103 invalidParams for this pot and rate — the exact virtual reserve ceil(pot * rate / 1e6)
 *  is above 2^62 - 1. At the maximum rate 1e12 that takes a pot above 4,611,686,018,427 quote atoms. */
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
/** The reserve rate SettleEpoch stores for the next epoch (nextReserveRateU64): healthy (B >= Bvirt) -> the cleared
 *  rate but at most 2 x the previous rate (MAX_RATE when prev >= MAX_RATE / 2); B >= ceil(Bvirt / 4) -> unchanged; an
 *  empty OR dust epoch (B < ceil(Bvirt / 4)) -> halved. So one bidder cannot freeze the decay with a 1-atom bid, and a
 *  large bid cannot ratchet the reserve to the cap in one epoch. */
export function rewardNextReserveRate(prevRateE6: bigint, pot: bigint, totalBids: bigint, virtBids: bigint): bigint {
  const clamp = (x: bigint) => (x < REWARD_MIN_RATE_E6 ? REWARD_MIN_RATE_E6 : x > REWARD_MAX_RATE_E6 ? REWARD_MAX_RATE_E6 : x);
  const half = prevRateE6 >> 1n, halved = half < REWARD_MIN_RATE_E6 ? REWARD_MIN_RATE_E6 : half;
  const upCap = prevRateE6 >= REWARD_MAX_RATE_E6 >> 1n ? REWARD_MAX_RATE_E6 : prevRateE6 << 1n;
  if (totalBids >= virtBids && totalBids > 0n && pot > 0n) {
    if (totalBids / pot >= E6) return upCap;
    const cleared = (totalBids * E6) / pot, r1 = cleared < REWARD_MIN_RATE_E6 ? REWARD_MIN_RATE_E6 : cleared;
    return r1 > upCap ? upCap : r1;
  }
  return totalBids > 0n && totalBids >= (virtBids + 3n) >> 2n ? clamp(prevRateE6) : halved;
}
