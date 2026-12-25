/** The oracle adapter: it takes a market's price from one feed. Pages: `Percolator/Oracles/Audit/Adapter*`. */
import { PublicKey } from "@solana/web3.js";
import { addressOf, call, read, signs, u64, u8, write } from "./wire.js";

export const FEED = { custom: 0, pyth: 1, chainlink: 2, switchboard: 3 } as const;
/** The flag of an adapter that takes only the one feed it names. With no other flag it has one source and no second rule. */
export const ONE_FEED = 2;

/** The market names this address as its `oracleAuth`, so the adapter's key is chosen before the market is made. */
export const authorityOf = (program: PublicKey, adapter: PublicKey) =>
  addressOf(program, Buffer.from("orac"), adapter.toBuffer());

/** One Pyth feed, no average. The feed's id is pinned, because its account can be rewritten to hold another feed. */
export function initPyth(program: PublicKey, core: PublicKey, a: {
  adapter: PublicKey; market: PublicKey; feed: PublicKey; feedId: Buffer; maxFeedAge: bigint; maxConfBps: bigint;
}) {
  if (a.feedId.length !== 32 || a.feedId.every((b) => b === 0)) throw new Error("initPyth: the feed id has 32 bytes, not all 0");
  const noQuoteFeed = Buffer.alloc(32), noAverage = Buffer.alloc(17);
  return call(program,
    [signs(write(a.adapter)), read(authorityOf(program, a.adapter)), read(core), read(a.market), read(a.feed)],
    u8(0), u8(0), u8(FEED.pyth), u8(0), u64(a.maxFeedAge), u64(a.maxConfBps), a.feedId, noQuoteFeed, noAverage);
}

/** Notes what the feed says. The crank needs it in the same slot, so both go into one transaction. */
export const record = (program: PublicKey, adapter: PublicKey, feed: PublicKey, kind: number) =>
  call(program, [write(adapter), read(feed)], u8(2), u8(kind));

/** Gives the recorded price to the market. Anybody may do it. */
export const crank = (program: PublicKey, core: PublicKey, adapter: PublicKey, market: PublicKey) =>
  call(program, [read(adapter), write(market), read(authorityOf(program, adapter)), read(core)], u8(1));
