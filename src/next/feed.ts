/**
 * The Pyth prices of a round's markets: is what stands in the feed's account good enough, and if not, the transactions that
 * bring a new one. The keeper gives them to the markets, and everybody who trades with the PropAMM shows them to it.
 */
import { Keypair, PublicKey, type Connection, type TransactionInstruction } from "@solana/web3.js";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { classifyPythScratch, derivePythPriceFeedAccount, encodedVaaAddress, parsePriceUpdateV2, type PythAccumulatorUpdate,
  type PythScratchState } from "../lean/pyth.js";
import { legacyTxSize, pythCheckedSource, pythPostGroups, type PythCheckedSource } from "../lean/pyth-keeper.js";
import { coinbaseSource, krakenSource } from "../lean/spot-source.js";
import * as adapter from "./adapter.js";
import type { Outcome } from "./chain.js";
import { note } from "./prop-amm.js";
import { readAdapter } from "./records.js";

const MAX_TX_BYTES = 1232;

/** Pyth has many accounts for each feed. This is the public one, which others write too; ours have to be the same. */
const SHARD = 0;
export const feedAccount = (feedId: Buffer) => derivePythPriceFeedAccount(SHARD, feedId);
/** The transactions that write an update into that account. */
export const postSteps = async (payer: PublicKey, feedId: Buffer, update: PythAccumulatorUpdate, seed: string, left?: PythScratchState) =>
  (await pythPostGroups({ payer, update, feeds: [feedId], shardId: SHARD, seed, scratchState: left })).groups;

/**
 * What the adapter asks of an update besides its age (`AdapterCrankPlan`): fully verified, and a confidence within its
 * bound. It passes over anything else without an error, so a transaction built on it would do nothing.
 */
export const usable = (u: { full: boolean; priceE6: bigint | null; confE6: bigint | null }, maxConfBps: bigint) =>
  u.full && u.priceE6 !== null && u.confE6 !== null && u.confE6 <= (u.priceE6 * maxConfBps) / 10_000n;

export interface Feed { symbol: string; market: PublicKey; adapter: PublicKey; feed: PublicKey; feedId: Buffer; maxFeedAge: bigint; maxConfBps: bigint; source: PythCheckedSource }
/** What a deployment says about a market. Its place in the list is its place in the PropAMM's. */
export interface MarketPlan { symbol: string; market: string; adapter: string; feedId: string }

/** The file PYTH_KEY_FILE, or ~/.pyth. */
function pythKey(log: (line: string) => void): string | undefined {
  try {
    return fs.readFileSync(process.env.PYTH_KEY_FILE || path.join(os.homedir(), ".pyth"), "utf8").trim() || undefined;
  } catch {
    log("WARNING: no Pyth key file, so the public endpoint is asked");
    return undefined;
  }
}

export function feedsOf({ conn, payer, oracle, live, send, log }: {
  conn: Connection; payer: Keypair; oracle: PublicKey; live: boolean;
  send: (what: string, steps: TransactionInstruction[]) => Promise<Outcome>; log: (line: string) => void;
}) {
  const apiKey = pythKey(log);
  /** The feeds of the markets, in their order. Another kind of adapter than ours is refused. */
  const open = (markets: MarketPlan[]): Promise<Feed[]> => Promise.all(markets.map(async (m) => {
    const feedId = Buffer.from(m.feedId.replace(/^0x/, ""), "hex"), feed = feedAccount(feedId);
    const market = new PublicKey(m.market), at = new PublicKey(m.adapter), account = await conn.getAccountInfo(at);
    if (!account?.owner.equals(oracle)) throw new Error(`${m.symbol}: no adapter at ${m.adapter}`);
    const a = readAdapter(account.data);
    const fits = a.feedType === adapter.FEED.pyth && a.feedAccount.equals(feed) && a.market.equals(market) &&
      a.feedId.toBuffer().equals(feedId) && a.flags === adapter.ONE_FEED;
    if (!fits) throw new Error(`${m.symbol}: the adapter is not this market's plain Pyth adapter`);
    const venues = [coinbaseSource({ symbol: m.symbol }), krakenSource({ symbol: m.symbol })];
    const source = pythCheckedSource({ feedId, hermes: { apiKey }, exchanges: venues, maxConfBps: a.maxConfBps, log });
    return { symbol: m.symbol, market, adapter: at, feed, feedId, maxFeedAge: a.maxFeedAge, maxConfBps: a.maxConfBps, source };
  }));

  const record = (f: Feed) => adapter.record(oracle, f.adapter, f.feed, adapter.FEED.pyth);

  /**
   * Sends `last` when the feed's account is good: at most half of `maxAge` seconds old and within 2 bps of the newest
   * price. Before that it is written, if needed, and `last` goes into the same transaction if it fits. False: not done.
   */
  async function withGoodFeed(f: Feed, maxAge: bigint, what: string, last: TransactionInstruction[]): Promise<boolean> {
    const reading = f.source.latest();
    if (!reading) return false;
    const seed = `nk-${f.feedId.toString("hex").slice(0, 12)}`;
    const [stored, left] = await conn.getMultipleAccountsInfo([f.feed, await encodedVaaAddress(payer.publicKey, seed)], "confirmed");
    const now = stored ? parsePriceUpdateV2(stored.data) : null;
    const age = now ? BigInt(Math.floor(Date.now() / 1000)) - now.publishTime : 0n;
    const far = now?.priceE6 != null ? now.priceE6 - reading.priceE6 : null;
    if (now && usable(now, f.maxConfBps) && far !== null && age * 2n <= maxAge && (far < 0n ? -far : far) * 5_000n <= reading.priceE6)
      return last.length === 0 || (await send(what, last)).kind !== "refused";
    const groups = await postSteps(payer.publicKey, f.feedId, reading.update, seed, classifyPythScratch(left));
    const end = groups[groups.length - 1];
    if (legacyTxSize(payer.publicKey, [...end, ...last]) <= MAX_TX_BYTES) end.push(...last); else groups.push(last);
    if (!live && groups.length > 1) { // the later ones need the first ones on chain
      log(`${what}: ${groups.length} transactions, not simulated in a dry run`);
      return false;
    }
    for (const [i, g] of groups.entries())
      if ((await send(`${what} ${i + 1}/${groups.length}`, g)).kind === "refused") return false;
    return true;
  }

  /**
   * Shows the PropAMM the real price of these markets: the feeds are made good, and the returned steps go into the
   * transaction of the trade, before it. `feeds` is the whole list, as the PropAMM has it. Null: there is no good price.
   */
  async function show(feeds: Feed[], markets: PublicKey[], amm: { program: PublicKey; context: PublicKey; maxAge: bigint }) {
    const steps: TransactionInstruction[] = [];
    for (const [place, f] of feeds.entries()) {
      if (!markets.some((m) => m.equals(f.market))) continue;
      await f.source.read(Date.now());
      if (!(await withGoodFeed(f, amm.maxAge, `${f.symbol} price for a trade`, []))) return null;
      steps.push(record(f), note(amm.program, amm.context, f.adapter, place));
    }
    return steps;
  }

  return { open, record, withGoodFeed, show };
}
