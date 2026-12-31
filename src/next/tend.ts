/** What a keeper does with everybody's portfolios, beside giving prices. Anybody can do all of it. */
import type { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { errText } from "../lean/mask.js";
import type { Outcome, Seen } from "./chain.js";
import type { DexKeys } from "./core.js";
import * as keeper from "./keeper.js";

/** A refresh can pay a winner from what a loser paid just before, so one round is seldom enough. */
const ROUNDS = 4;
/** How far from the mark a position is sold at worst: as far as Core takes a price. The PropAMM sells at the real one. */
const SELL_WORST_BPS = 250n;
const short = (k: PublicKey | string) => k.toString().slice(0, 6);

/**
 * `ours` are the markets that we look after. Anybody can open one in the same DEX and sign its prices, so in any other market
 * nothing is taken over: its price can take the money of whoever does.
 * `takers` are the portfolios of the key `self` that take positions over; `maker` is the one that buys them.
 */
export function tending({ conn, d, live, self, ours, takers, maker, show, send, log }: {
  conn: Connection; d: DexKeys; live: boolean; self: PublicKey; ours: ReadonlySet<string>; takers: ReadonlySet<string>; maker: PublicKey;
  /** The steps that show the maker's matcher the real price of a market, or null if there is none. */
  show: (market: PublicKey, matcher: { program: PublicKey; context: PublicKey }) => Promise<TransactionInstruction[] | null>;
  send: (what: string, steps: TransactionInstruction[]) => Promise<Outcome>; log: (line: string) => void;
}) {
  /** Refreshes everybody who is not up to date in our markets, which settles all their positions. Who cannot be refreshed is broke, and is closed. */
  async function visitAll(seen: Seen, read: () => Promise<Seen>): Promise<Seen> {
    for (let round = 0; round < ROUNDS; round++) {
      const left = keeper.toRefresh(seen.portfolios, seen.markets, ours);
      if (left.length === 0) return seen;
      for (const p of left) {
        const { refresh, closeBroke } = keeper.visit(d, p);
        try {
          const o = await send(`refresh ${short(p.key)}`, [refresh]);
          if (o.kind === "refused") await send(`close the broke positions of ${short(p.key)}`, [closeBroke]);
        } catch (e) { log(`WARNING: ${short(p.key)} was not visited: ${errText(e)}`); } // the others still are
      }
      if (!live) return seen;
      seen = await read();
    }
    return seen;
  }

  /** Closes the positions that are worth nothing, which frees their margin. True if something was sent. */
  async function clearDead(seen: Seen): Promise<boolean> {
    let sent = false;
    for (const p of seen.portfolios) {
      // one position for each visit: clearing it changes the list that the next refresh has to name
      const l = keeper.deadLegs(p.value, seen.markets).find((x) => ours.has(x.market.toBase58()));
      if (!l) continue;
      try {
        const o = await send(`clear the dead position of ${short(p.key)} in ${short(l.market)}`,
          keeper.clearSteps(d, p, l.market));
        sent ||= o.kind === "sent";
      } catch (e) { log(`WARNING: ${short(p.key)}'s dead position was not cleared: ${errText(e)}`); }
    }
    return sent;
  }

  /** True if something was sent, so the accounts have changed. */
  async function takeOver(seen: Seen): Promise<boolean> {
    let sent = false;
    const own = seen.portfolios.filter((p) => takers.has(p.key.toBase58()));
    for (const loser of seen.portfolios) {
      if (takers.has(loser.key.toBase58())) continue;
      // one position for each visit: afterwards the rest may be fine
      const l = keeper.takeable(loser.value, seen.markets, seen.slot).find((x) => ours.has(x.market.toBase58()));
      if (!l) continue;
      const found = keeper.takerFor(own, l, keeper.marketOf(seen.markets, l));
      if (!found) { log(`ALARM: nobody of ours can take ${short(loser.key)}'s position in ${short(l.market)}`); continue; }
      try {
        for (const contracts of keeper.portions(found.contracts, l, keeper.marketOf(seen.markets, l))) {
          const o = await send(`take over from ${short(loser.key)} in ${short(l.market)}`,
            keeper.takeoverSteps(d, { market: l.market, loser, taker: found.taker, contracts }));
          sent ||= o.kind === "sent";
          if (o.kind !== "refused") break;
        }
      } catch (e) { log(`WARNING: takeover from ${short(loser.key)} failed: ${errText(e)}`); }
    }
    return sent;
  }

  /** The program that quotes for the maker: the owner of the account that its portfolio names. */
  async function matcherOf(seen: Seen): Promise<PublicKey> {
    const p = seen.portfolios.find((x) => x.key.equals(maker));
    if (!p) throw new Error(`the maker ${maker.toBase58()} is not a portfolio of this DEX`);
    if (p.value.owner.equals(self)) throw new Error("the maker belongs to this key, so nothing could be sold to it");
    const context = await conn.getAccountInfo(p.value.matcherCtx);
    if (!context) throw new Error("the maker names no matcher");
    return context.owner;
  }

  /** Sells what the taking portfolios hold. The next visit sells what is left. */
  async function sellOff(seen: Seen): Promise<void> {
    const holding = seen.portfolios.filter((p) => takers.has(p.key.toBase58()))
      .map((seller) => ({ seller, sales: keeper.sales(seller.value, seen.markets, seen.slot, SELL_WORST_BPS) }))
      .filter((x) => x.sales.length > 0);
    if (holding.length === 0) return;
    const matcherProgram = await matcherOf(seen), buyer = seen.portfolios.find((p) => p.key.equals(maker))!;
    for (const { seller, sales } of holding) for (const sale of sales) {
      try {
        for (const qty of keeper.smaller(sale.maxQty)) {
          const real = await show(sale.market, { program: matcherProgram, context: buyer.value.matcherCtx });
          if (!real) { log(`WARNING: no real price of ${short(sale.market)}, so nothing is sold there`); break; }
          const o = await send(`sell ${qty} of ${short(seller.key)}'s position in ${short(sale.market)}`,
            [...real, ...keeper.saleSteps(d, { seller, maker: buyer, matcherProgram, sale, qty })]);
          if (o.kind !== "refused") break;
        }
      } catch (e) { log(`WARNING: ${short(seller.key)} did not sell in ${short(sale.market)}: ${errText(e)}`); }
    }
  }

  return { visitAll, clearDead, takeOver, matcherOf, sellOff };
}
