/** The settings of a round, and what they have to meet before anything is created: most of them are for ever. */
import type { Terms } from "./core.js";
import { spreadCoversTheFee, type Quoting } from "./prop-amm.js";

export interface Settings {
  terms: Omit<Terms, "rewardRecipient" | "insuranceAuth" | "bufferAuth" | "rentTo" | "fundingCfg" | "maxOi"> & { fundCapBps: number; fundFadeSlots: number };
  pools: { insurance: Waits; buffer: Waits };
  feed: { maxFeedAge: bigint; maxConfBps: bigint };
  reward: { epochSlots: bigint; minBatch: bigint; rate: bigint; lowestRate: bigint };
  amm: Quoting;
}
/**
 * How many dollars may be open on each side of a market, for ever. A position that is too large for the keeper to take over
 * runs until it is broke, and the buffer pays the last step. Somebody who holds both sides gains that step, so without a
 * limit a pair with a million dollars open can take the buffer. With this one the buffer lost nothing in our tests, also
 * with a keeper with 440 dollars that comes only every tenth price.
 */
export const MOST_OPEN = 25_000n;
/** The limit in contracts, 10^6 for one coin, at a price in 10^-6 dollars. */
export const maxOiAt = (price: bigint) => (MOST_OPEN * 10n ** 12n) / price;

export interface Waits { cooldown: bigint; delay: bigint }

const divUp = (a: bigint, d: bigint) => (a + d - 1n) / d;
/** `CreateMarket.CoversFiveMoves` */
export function coversFiveMoves(step: bigint, fee: bigint, margin: bigint): boolean {
  const swing = 5n * step + divUp(12n * step ** 2n, 10_000n);
  return swing + fee + divUp(fee * swing, 10_000n) <= margin;
}

/** What is wrong with the settings. Some of it no program refuses: those lines are what we want of a round. */
export function faults({ terms: t, pools, feed, reward: r, amm }: Settings): string[] {
  const out: string[] = [];
  const need = (ok: boolean, what: string) => { if (!ok) out.push(what); };
  need(coversFiveMoves(t.maxMoveBps, t.liqFeeBps, t.mmBps), "the maintenance margin does not cover five price moves and the fee");
  need(t.mmBps + t.maxMoveBps <= t.imBps && t.imBps <= 10_000n, "the initial margin does not cover one move more");
  need(t.maxMoveBps >= 1n && t.maxMoveBps <= 1_500n, "maxMoveBps is not 1 to 1500");
  need(t.maxStaleness >= 1n && t.minMm > 0n, "maxStaleness or minMm is 0");
  need(t.tradeFeeBps <= 1_000n && t.maxFrontBps <= 10_000n, "tradeFeeBps or maxFrontBps is too large");
  need(t.fundCapBps >= 1 && t.fundCapBps <= 1_000, "no funding, or a cap above 10%");
  need(t.fundFadeSlots >= 1 && t.fundFadeSlots < 57_600, "the funding premium never fades");
  // rule of thumb of `CreateMarket`: else moving the premium by trading with oneself pays
  const pull = Math.min(t.fundCapBps, Number(t.maxMoveBps)) * t.fundFadeSlots;
  need(pull <= 144_000 * Number(t.tradeFeeBps), "the funding pays for moving the premium by trading with oneself");
  need(spreadCoversTheFee(amm, t), "the AMM's spread does not cover twice the trading fee");
  need(!amm.paused && amm.maxFillQty > 0n && amm.maxFillQty * amm.impactBps + amm.halfSpreadBps < 1n << 64n, "the AMM cannot quote");
  need(amm.maxAge >= 1n && amm.maxAge <= 60n && amm.maxConfBps >= 1n && amm.maxConfBps <= 10_000n, "the AMM takes no real price, or an old one");
  for (const [kind, w] of Object.entries(pools))
    need(w.delay >= 1n && w.delay <= 1_512_000n && w.cooldown <= 1_512_000n, `the ${kind} pool has no waiting time, or one above 7 days`);
  need(feed.maxFeedAge >= 1n && feed.maxConfBps >= 1n && feed.maxConfBps <= 10_000n, "the feed's limits take no price");
  need(r.epochSlots >= 32n && r.epochSlots <= 216_000n, "an epoch is not 32 to 216000 slots");
  need(r.minBatch >= 1n && r.minBatch <= 4_611_686_018_427n, "minBatch is not 1 to 2^62 / 10^6");
  need(r.lowestRate >= 1n && r.lowestRate <= r.rate && r.rate <= 1_000_000_000_000n, "the lowest rate is not from 1 to the starting rate");
  return out;
}
