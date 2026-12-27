/**
 * When a keeper gives a market its next price. Each one costs a fee and moves the mark by `maxMoveBps` at most, so there
 * are few: to keep the price from getting old, to follow a real move, and when somebody is short of margin at the real
 * price, because Core judges everybody at the mark. No network and no keys here.
 */
import { marginNeeded, marketOf, takeable, type At, type Markets } from "./keeper.js";
import type { Leg, Market, Portfolio } from "./records.js";

export interface Policy {
  /** A price is due at this share of `maxStaleness`, in percent. 45 gives two chances before it is too old. */
  duePct: bigint;
  /** Start to follow the feed when it is this far from the mark, and stop when it is as near as `nearBps`. */
  farBps: bigint; nearBps: bigint;
  /** Somebody counts as short this early: with less than this share of their position above the margin ... */
  leadBps: bigint;
  /** ... plus this share, in percent, of the way that the mark still has to go. */
  leadGapPct: bigint;
}
export const POLICY: Policy = { duePct: 45n, farBps: 200n, nearBps: 100n, leadBps: 25n, leadGapPct: 25n };

const ACTIVE = 0, FLAT = 0, LONG = 1;
const COIN = 1_000_000n, BPS = 10_000n;
const abs = (a: bigint) => (a < 0n ? -a : a);

export const gapBps = (m: Market, price: bigint) => (m.markPrice === 0n ? 0n : (abs(price - m.markPrice) * BPS) / m.markPrice);
const isEmpty = (m: Market) => m.oiLong + m.oiShort + m.rawBasisLong + m.rawBasisShort === 0n;

/** The market once its mark is at `price`, without funding: `Price.kLong`, `Price.kShort`, about. */
export function atPrice(m: Market, price: bigint): Market {
  const move = (price - m.markPrice) * BPS;
  const share = (oi: bigint, units: bigint) => (units === 0n ? move : (move * oi) / units);
  return { ...m, markPrice: price, kLong: m.kLong + share(m.oiLong, m.rawBasisLong),
    kShort: m.kShort - share(m.oiShort, m.rawBasisShort) };
}

/** What the position won or lost since it was settled. */
const unsettled = (l: Leg, m: Market) => (l.side === FLAT ? 0n :
  (l.rawBasis * ((l.side === LONG ? m.kLong : m.kShort) - l.entryK)) / (COIN * BPS));

/** Is `p` short of margin, or nearly, at the real prices? A market without a price counts at its mark. */
export function isNearlyShort(p: Portfolio, markets: Markets, prices: ReadonlyMap<string, bigint>, policy = POLICY): boolean {
  let money = p.capital + p.totalLockedMm, needed = 0n;
  for (const l of p.legs) {
    const now = marketOf(markets, l);
    if (now.status !== ACTIVE || now.markPrice === 0n) continue;
    const price = prices.get(l.market.toBase58()) ?? now.markPrice;
    const then = atPrice(now, price);
    const own = l.posPnl + unsettled(l, then);
    const margin = marginNeeded(l, then, then.mmBps);
    money += own;
    needed += margin + (l.rawBasis * price * (policy.leadBps + (gapBps(now, price) * policy.leadGapPct) / 100n)) / (COIN * BPS);
    // one position can be taken over alone, however much the others won
    if (margin > 0n && p.capital + l.lockedMm + own < (margin * 3n) / 5n) return true;
  }
  return needed > 0n && money < needed;
}

/**
 * Could a price of ours change what happens to `p`? Only if one of its positions in a market with a price can be taken
 * over now, or its own lock does not cover it at the real price. Otherwise the loss is in a market of somebody else, who
 * could keep `p` short there for ever and have us pay for a price on every visit.
 */
function isOursAtRisk(p: Portfolio, markets: Markets, prices: ReadonlyMap<string, bigint>, slot: bigint): boolean {
  if (takeable(p, markets, slot).some((l) => prices.has(l.market.toBase58()))) return true;
  return p.legs.some((l) => {
    const price = prices.get(l.market.toBase58()), now = marketOf(markets, l);
    if (price === undefined || now.status !== ACTIVE || now.markPrice === 0n) return false;
    const then = atPrice(now, price);
    return l.lockedMm + l.posPnl + unsettled(l, then) < marginNeeded(l, then, then.mmBps);
  });
}

export type Why = "first price" | "due" | "far" | "somebody is short";

/** The markets that want a price now, and why. `following` are those that were far away and are not near yet. */
export function wanted(portfolios: At<Portfolio>[], markets: Markets, prices: ReadonlyMap<string, bigint>, slot: bigint,
  following: ReadonlySet<string>, policy = POLICY): Map<string, Why> {
  const short = new Set(portfolios
    .filter(({ value }) => isOursAtRisk(value, markets, prices, slot) &&
      (isNearlyShort(value, markets, prices, policy) || takeable(value, markets, slot).length > 0))
    .flatMap(({ value }) => value.legs.map((l) => l.market.toBase58())));
  const out = new Map<string, Why>();
  for (const [key, m] of markets) {
    const price = prices.get(key);
    if (m.status !== ACTIVE || price === undefined || slot <= m.lastOracleSlot) continue;
    const gap = gapBps(m, price);
    // at the price already: another update would only make the price younger
    if (m.markPrice === 0n) out.set(key, "first price");
    else if (short.has(key) && gap > 0n) out.set(key, "somebody is short");
    else if (!isEmpty(m) && (gap >= policy.farBps || (following.has(key) && gap > policy.nearBps))) out.set(key, "far");
    else if ((slot - m.lastOracleSlot) * 100n >= m.maxStaleness * policy.duePct) out.set(key, "due");
  }
  return out;
}
