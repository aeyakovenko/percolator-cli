/**
 * What a keeper does on a visit, decided from the accounts alone: refresh everybody who is not up to date, close what
 * is broke, take over what is at risk. No network and no keys here.
 *
 * It copies little of Core's arithmetic. A refresh settles a whole portfolio, so whether a position can be taken over is
 * read from the portfolio after its refresh, with the numbers that Core compares. How much is taken Core decides itself:
 * never more than needed. Pages: `Positions.UpToDate`, `Portfolio`, `Takeover.CanBeTaken`.
 */
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import * as core from "./core.js";
import type { Leg, Market, Portfolio } from "./records.js";
import { U64_MAX } from "./wire.js";

export interface At<T> { key: PublicKey; value: T }
export type Markets = ReadonlyMap<string, Market>;

const ACTIVE = 0;
const FLAT = 0, LONG = 1;
const COIN = 1_000_000n, BPS = 10_000n;
const divUp = (a: bigint, d: bigint) => (a + d - 1n) / d;
const max = (a: bigint, b: bigint) => (a > b ? a : b);
const min = (a: bigint, b: bigint) => (a < b ? a : b);

export function marketOf(markets: Markets, l: Leg): Market {
  const m = markets.get(l.market.toBase58());
  if (!m) throw new Error(`market ${l.market.toBase58()} was not read`);
  return m;
}
export const isYoung = (m: Market, slot: bigint) => m.markPrice !== 0n && slot <= m.lastOracleSlot + m.maxStaleness;

// ---- is a portfolio up to date? ----

/** `Positions.index` */
const indexOf = (l: Leg, m: Market) => (l.side === LONG ? m.kLong : m.kShort);

/** `Accounts.marginNeeded` */
export function marginNeeded(l: Leg, m: Market, bps: bigint): bigint {
  if (l.rawBasis === 0n) return 0n;
  const [all, units] = l.side === LONG ? [m.oiLong, m.rawBasisLong] : [m.oiShort, m.rawBasisShort];
  const isCut = units > all;
  const contracts = isCut ? divUp(l.rawBasis * all, units) : l.rawBasis;
  const cushion = isCut ? divUp(contracts, 2_000_000n) : 0n;
  return max(divUp(divUp(contracts * m.markPrice, COIN) * bps, BPS) + cushion, m.minMm);
}

/** `Positions.payable`: what a refresh pays now of a gain that is booked. */
export function payable(m: Market, gain: bigint): bigint {
  if (m.status !== ACTIVE) return 0n;
  const mayLend = (min(m.insurance + m.insFronted, U64_MAX) * BigInt(m.maxFrontBps)) / BPS;
  const funds = m.realizedPool + min(m.insurance, max(mayLend - m.insFronted, 0n));
  return m.totalPosPnl <= funds ? gain : max(m.realizedPool - (m.totalPosPnl - gain), 0n);
}

/**
 * `Positions.UpToDate`: a refresh now would change nothing. With `ours`, nothing in these markets: whoever signs the
 * prices of another market could otherwise make us refresh, and pay for it, as often as they like.
 */
export function isUpToDate(p: Portfolio, markets: Markets, ours?: ReadonlySet<string>): boolean {
  return p.legs.every((l) => {
    if (ours && !ours.has(l.market.toBase58())) return true;
    const m = marketOf(markets, l);
    const isSettled = l.side === FLAT || (l.entryK === indexOf(l, m) &&
      l.cachedMm === marginNeeded(l, m, m.mmBps) && l.cachedIm === marginNeeded(l, m, m.imBps));
    return isSettled && payable(m, l.posPnl) === 0n && l.lockedMm <= l.cachedMm &&
      (p.capital === 0n || l.lockedMm === l.cachedMm);
  });
}

/** What the positions won or lost since they were settled, about: only the order of the refreshes depends on it. */
const unsettled = (p: Portfolio, markets: Markets) => p.legs.reduce((sum, l) => {
  const m = marketOf(markets, l);
  return l.side === FLAT ? sum : sum + (l.rawBasis * (indexOf(l, m) - l.entryK)) / (COIN * BPS);
}, 0n);

/**
 * Everybody to refresh, the largest losers first: what they pay is what the winners are paid from. A winner can still
 * miss money that a later loser pays, so a visit asks again with the new accounts until nobody is left.
 */
export function toRefresh(portfolios: At<Portfolio>[], markets: Markets, ours?: ReadonlySet<string>): At<Portfolio>[] {
  return portfolios.filter((p) => !isUpToDate(p.value, markets, ours))
    .map((p) => ({ p, result: unsettled(p.value, markets) }))
    .sort((a, b) => (a.result < b.result ? -1 : a.result > b.result ? 1 : 0))
    .map(({ p }) => p);
}

/**
 * The two calls of a visit to one portfolio. The refresh is refused if a position is broke, and then the second one closes
 * all that are broke (`Portfolio.OneOfThemWorks`). So the caller simulates the first, and the second only if it is refused.
 */
export const visit = (d: core.DexKeys, p: At<Portfolio>) => ({
  refresh: core.refresh(d, p.key, p.value),
  closeBroke: core.closeBroke(d, p.key, p.value),
});

// ---- who can be taken over? ----

/** `Takeover.CanBeTaken`, for a portfolio that is up to date. The positions that lack most of their margin come first. */
export function takeable(p: Portfolio, markets: Markets, slot: bigint): Leg[] {
  const counts = (l: Leg) => {
    const m = marketOf(markets, l);
    return m.status === ACTIVE && isYoung(m, slot);
  };
  const gains = p.legs.reduce((sum, l) => (counts(l) ? sum + l.posPnl : sum), 0n);
  const isShort = p.capital + p.totalLockedMm + gains < p.totalMm;
  const lacks = (l: Leg) => l.cachedMm - l.lockedMm;
  return p.legs
    .filter((l) => l.side !== FLAT && counts(l) && contractsOf(l, marketOf(markets, l)) > 0n && l.lockedMm < l.cachedMm &&
      (isShort || p.capital + l.lockedMm + l.posPnl < (l.cachedMm * 3n) / 5n))
    // lacks / margin, without a division
    .sort((a, b) => {
      const [x, y] = [lacks(a) * b.cachedMm, lacks(b) * a.cachedMm];
      return x > y ? -1 : x < y ? 1 : 0;
    });
}

/** Money that `p` can put into new positions: what its initial margins leave. Unpaid gains are not counted. */
export const spare = (p: Portfolio) => max(p.capital + p.totalLockedMm - p.totalIm, 0n);

/** About how many contracts this money carries at the market's initial margin. Asking for more than needed is fine. */
export function affordable(money: bigint, m: Market): bigint {
  if (m.markPrice === 0n || money <= m.minMm) return 0n;
  return (money * BPS * COIN) / (m.imBps * m.markPrice);
}

/**
 * Which of the keeper's portfolios takes this position: one that has a free place, or is flat or on the same side in
 * this market, and of those the one that can carry most. None if they are all on the other side or have no money.
 */
export function takerFor(takers: At<Portfolio>[], l: Leg, m: Market): { taker: At<Portfolio>; contracts: bigint } | null {
  const fitting = takers.filter(({ value }) => {
    const own = value.legs.find((x) => x.market.equals(l.market));
    return own ? own.side === FLAT || own.side === l.side : value.legs.length < 8;
  }).map((taker) => ({ taker, contracts: affordable(spare(taker.value), m) }))
    .filter((t) => t.contracts > 0n)
    .sort((a, b) => (a.contracts > b.contracts ? -1 : a.contracts < b.contracts ? 1 : 0));
  return fitting[0] ?? null;
}

/** `Takeover.smallestPiece`: less than this is not handed over in part, and twice this has to stay. Null: only all of it. */
function smallestPiece(m: Market, isCut: boolean): bigint | null {
  if (m.mmBps <= m.liqFeeBps) return null;
  const worth = (money: bigint) => divUp(money * COIN, m.markPrice);
  const rounding = isCut ? 6n + 2n * (m.markPrice / COIN) : 6n;
  return max(worth(divUp(m.minMm * BPS, m.mmBps)), worth(divUp(rounding * BPS, m.mmBps - m.liqFeeBps)));
}

/**
 * The amounts to ask for in turn, while they are refused: all of it, which also works if the fee pays for what the taker
 * lacks; the `contracts` that its money carries; and that without what the roundings and a cut side cost (its cushion,
 * and one contract, which the units handed over can be worth more), and with a rest that is large enough. The last one is
 * at least the smallest piece: with the fee, a little too little money can carry that.
 */
export function portions(contracts: bigint, l: Leg, m: Market): bigint[] {
  const [all, units] = l.side === LONG ? [m.oiLong, m.rawBasisLong] : [m.oiShort, m.rawBasisShort];
  const held = contractsOf(l, m), isCut = units > all, smallest = smallestPiece(m, isCut);
  if (smallest === null) return [U64_MAX];
  const extra = 6n + (isCut ? divUp(contracts, 2_000_000n) : 0n);
  const carried = contracts - divUp(extra * BPS * COIN, m.imBps * m.markPrice) - (isCut ? 1n : 0n);
  const careful = max(min(carried, held - 2n * smallest), smallest);
  return [U64_MAX, ...(contracts < held ? [contracts] : []), ...(held >= 3n * smallest ? [careful] : [])];
}

/** Both have to be up to date in the same transaction, so both are refreshed in it. */
export function takeoverSteps(d: core.DexKeys, a: {
  market: PublicKey; loser: At<Portfolio>; taker: At<Portfolio>; contracts: bigint;
}): TransactionInstruction[] {
  return [
    core.refresh(d, a.loser.key, a.loser.value),
    core.refresh(d, a.taker.key, a.taker.value),
    core.takeover(d, { market: a.market, loserKey: a.loser.key, loser: a.loser.value, takerKey: a.taker.key,
      taker: a.taker.value, contracts: a.contracts }),
  ];
}

// ---- positions that are worth nothing any more ----

/**
 * `ClearPosition.OnlyDeadOrWindingDown`, the dead half: the legs of a cut side that are worth no contract. The portfolio
 * has to be refreshed first, in the same transaction.
 */
export function deadLegs(p: Portfolio, markets: Markets): Leg[] {
  return p.legs.filter((l) => {
    const m = marketOf(markets, l);
    return l.side !== FLAT && m.status === ACTIVE && contractsOf(l, m) === 0n;
  });
}

export const clearSteps = (d: core.DexKeys, p: At<Portfolio>, market: PublicKey): TransactionInstruction[] =>
  [core.refresh(d, p.key, p.value), core.clearPosition(d.program, market, p.key)];

// ---- selling what was taken over ----

/** `Positions.contracts`: fewer than the units on a side that was cut. */
export function contractsOf(l: Leg, m: Market): bigint {
  const [all, units] = l.side === LONG ? [m.oiLong, m.rawBasisLong] : [m.oiShort, m.rawBasisShort];
  return units <= all ? l.rawBasis : (l.rawBasis * all) / units;
}

export interface Sale { market: PublicKey; marketId: bigint; takerBuys: boolean; maxQty: bigint; limit: bigint }

/**
 * One order for each position that can be closed now: all of it, no worse than `worstBps` from the mark. The PropAMM
 * refuses an old price.
 */
export function sales(p: Portfolio, markets: Markets, slot: bigint, worstBps: bigint): Sale[] {
  return p.legs.flatMap((l) => {
    const m = marketOf(markets, l);
    const maxQty = l.side === FLAT ? 0n : contractsOf(l, m);
    if (maxQty === 0n || m.status !== ACTIVE || !isYoung(m, slot)) return [];
    const takerBuys = l.side !== LONG, off = (m.markPrice * worstBps) / BPS;
    const limit = takerBuys ? m.markPrice + off : max(m.markPrice - off, 1n);
    return [{ market: l.market, marketId: l.marketId, takerBuys, maxQty, limit }];
  });
}

/** The sizes to try: the maker may have no margin for all of it. */
export const smaller = (qty: bigint): bigint[] => [qty, qty / 4n, qty / 16n].filter((q) => q > 0n);

/** The seller can only reduce, so nothing is opened if somebody was faster. Both have to be up to date. */
export function saleSteps(d: core.DexKeys, a: {
  seller: At<Portfolio>; maker: At<Portfolio>; matcherProgram: PublicKey; sale: Sale; qty: bigint;
}): TransactionInstruction[] {
  return [
    core.refresh(d, a.seller.key, a.seller.value),
    core.refresh(d, a.maker.key, a.maker.value),
    core.tradeWithMatcher(d, { takerKey: a.seller.key, taker: a.seller.value, makerKey: a.maker.key, maker: a.maker.value,
      matcherProgram: a.matcherProgram, orders: [{ ...a.sale, maxQty: a.qty, onlyReduce: true }] }),
  ];
}
