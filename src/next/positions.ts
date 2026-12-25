/** The orders that bring a portfolio to the positions that are wanted, against a matcher. No network and no keys here. */
import { PublicKey } from "@solana/web3.js";
import type { MatcherOrder } from "./core.js";
import { contractsOf, marketOf, type Markets } from "./keeper.js";
import type { Portfolio } from "./records.js";

const LONG = 1, BPS = 10_000n;
const size = (q: bigint) => (q < 0n ? -q : q);

/** Contracts held, negative for a short. */
export function held(p: Portfolio, markets: Markets, market: string): bigint {
  const l = p.legs.find((x) => x.market.toBase58() === market);
  if (!l || l.side === 0) return 0n;
  const n = contractsOf(l, marketOf(markets, l));
  return l.side === LONG ? n : -n;
}

/**
 * The next order for each market that is not where it should be, all for one trade, each at most `largest` contracts and
 * no worse than `worstBps` from the mark. An order towards zero can only reduce.
 */
export function towards(p: Portfolio, markets: Markets, wanted: ReadonlyMap<string, bigint>, largest: bigint,
  worstBps: bigint): MatcherOrder[] {
  return [...wanted].flatMap(([k, target]) => {
    const m = markets.get(k);
    if (!m) throw new Error(`market ${k} was not read`);
    const now = held(p, markets, k), missing = target - now;
    if (missing === 0n) return [];
    const takerBuys = missing > 0n, off = (m.markPrice * worstBps) / BPS;
    const limit = takerBuys ? m.markPrice + off : m.markPrice - off > 1n ? m.markPrice - off : 1n;
    const maxQty = size(missing) < largest ? size(missing) : largest;
    return [{ market: new PublicKey(k), marketId: m.marketId, takerBuys, maxQty, limit, onlyReduce: target === 0n }];
  });
}
