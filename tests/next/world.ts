/** Markets and settled portfolios for the tests of the keeper. */
import { PublicKey } from "@solana/web3.js";
import * as keeper from "../../src/next/keeper.js";
import * as rec from "../../src/next/records.js";

export const key = (n: number) => new PublicKey(Buffer.alloc(32, n));
export const USD = 1_000_000n, COIN = 1_000_000n, K0 = 1n << 62n;
export const LONG = 1, SHORT = 2;

/** 5% and 2.5% margin at $100 a coin, 100 coins on each side, no cut. */
export const market = (over: Partial<rec.Market> = {}): rec.Market => ({
  ...rec.readMarket(Buffer.concat([Buffer.from("MKTP"), Buffer.alloc(rec.MARKET_SIZE - 4)])),
  marketId: 1n, imBps: 500n, mmBps: 250n, liqFeeBps: 50n, minMm: USD, maxStaleness: 100n, markPrice: 100n * USD,
  kLong: K0, kShort: K0, oiLong: 100n * COIN, oiShort: 100n * COIN, rawBasisLong: 100n * COIN,
  rawBasisShort: 100n * COIN, ...over,
});
/** A settled position of `coins` at that price, with a full lock. */
export function leg(m: rec.Market, side: number, coins: bigint, over: Partial<rec.Leg> = {}): rec.Leg {
  const l: rec.Leg = {
    place: 0, active: 1, side, reserved: 0, reserved2: 0, marketId: m.marketId, market: key(Number(m.marketId)),
    rawBasis: coins * COIN, entryK: side === LONG ? m.kLong : m.kShort, posPnl: 0n, cachedMm: 0n, cachedIm: 0n, lockedMm: 0n,
  };
  l.cachedMm = keeper.marginNeeded(l, m, m.mmBps);
  l.cachedIm = keeper.marginNeeded(l, m, m.imBps);
  return { ...l, lockedMm: l.cachedMm, ...over };
}
export function portfolio(n: number, capital: bigint, legs: rec.Leg[]): keeper.At<rec.Portfolio> {
  const sum = (f: (l: rec.Leg) => bigint) => legs.reduce((s, l) => s + f(l), 0n);
  return { key: key(n), value: {
    reserved: 0, dex: key(90), owner: key(n + 1), matcherCtx: PublicKey.default, capital,
    totalLockedMm: sum((l) => l.lockedMm), totalMm: sum((l) => l.cachedMm), totalIm: sum((l) => l.cachedIm), legs,
  } };
}
export const known = (...ms: rec.Market[]) => new Map(ms.map((m) => [key(Number(m.marketId)).toBase58(), m]));
