/**
 * The keeper of the next round: one process that gives prices, refreshes everybody, closes what is broke, takes over
 * what is at risk and sells that to the PropAMM. Without `--live` it only simulates.
 *
 *   npx tsx scripts/next-keeper.ts <deployment.json> [--live] [--once]
 *
 * Environment: RPC_URL; KEEPER_KEY, the file of the key that pays and owns the taking portfolios; PYTH_KEY_FILE
 * (default ~/.pyth); TICK_MS (default 2000); MIN_SOL (default 0.05), below which it only takes over.
 *
 * Deployment: { cluster, core, oracleAdapter, dex, mint, vault, markets: [{ symbol, market, adapter, feedId }],
 * takers: [portfolio], maker: portfolio of the PropAMM }. The maker has to belong to another key: Core refuses a trade
 * with oneself.
 */
import { Connection, Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { assertCluster, manifestCluster } from "../src/lean/cluster.js";
import { errText, maskSecrets } from "../src/lean/mask.js";
import { classifyPythScratch, derivePythPriceFeedAccount, encodedVaaAddress, parsePriceUpdateV2 } from "../src/lean/pyth.js";
import { legacyTxSize, pythCheckedSource, pythPostGroups, type PythCheckedSource } from "../src/lean/pyth-keeper.js";
import { coinbaseSource, krakenSource } from "../src/lean/spot-source.js";
import * as adapter from "../src/next/adapter.js";
import { attempt, findAll, readAll, type Outcome, type Seen } from "../src/next/chain.js";
import type { DexKeys } from "../src/next/core.js";
import * as keeper from "../src/next/keeper.js";
import { POLICY, gapBps, wanted } from "../src/next/prices.js";
import { readAdapter, type Adapter } from "../src/next/records.js";

const file = process.argv[2];
if (!file || file.startsWith("--")) throw new Error("usage: next-keeper.ts <deployment.json> [--live] [--once]");
const LIVE = process.argv.includes("--live"), ONCE = process.argv.includes("--once");
const env = (name: string, otherwise?: string): string => {
  const v = process.env[name] || otherwise;
  if (v === undefined) throw new Error(`${name} is not set`);
  return v;
};
const HOME = os.homedir();
const TICK_MS = Number(env("TICK_MS", "2000")), MIN_LAMPORTS = Number(env("MIN_SOL", "0.05")) * 1e9;
const FIND_EVERY_MS = 30_000, SAY_EVERY_MS = 300_000;
/** A refresh can pay a winner from what a loser paid just before, so one round is seldom enough. */
const ROUNDS = 4;
const MAX_TX_BYTES = 1232;
/** How far from the mark a position is sold at worst. */
const SELL_WORST_BPS = 100n;

const log = (l: string) => console.log(`${new Date().toISOString()} ${maskSecrets(l)}`);
const short = (k: PublicKey | string) => k.toString().slice(0, 6);
const say = (o: Outcome) => (o.kind === "sent" ? o.signature : o.kind === "refused" ? `REFUSED ${o.text}` : "would work (dry run)");

const plan = JSON.parse(fs.readFileSync(file, "utf8"));
const pub = (v: string) => new PublicKey(v);
const d: DexKeys = { program: pub(plan.core), dex: pub(plan.dex), mint: pub(plan.mint), vault: pub(plan.vault) };
const oracle = pub(plan.oracleAdapter);
const takers = new Set<string>(plan.takers), maker = pub(plan.maker);
const conn = new Connection(env("RPC_URL"), "confirmed");
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(env("KEEPER_KEY"), "utf8"))));

function pythKey(): string | undefined {
  try {
    return fs.readFileSync(env("PYTH_KEY_FILE", path.join(HOME, ".pyth")), "utf8").trim() || undefined;
  } catch {
    log("WARNING: no Pyth key file, so the public endpoint is asked");
    return undefined;
  }
}

/** One market that this keeper gives prices to. */
interface Priced { symbol: string; market: PublicKey; adapter: PublicKey; settings: Adapter; feed: PublicKey; feedId: Buffer; source: PythCheckedSource }

async function pricedMarkets(): Promise<Priced[]> {
  const apiKey = pythKey();
  return Promise.all(plan.markets.map(async (m: { symbol: string; market: string; adapter: string; feedId: string }) => {
    const feedId = Buffer.from(m.feedId.replace(/^0x/, ""), "hex");
    const feed = derivePythPriceFeedAccount(0, feedId);
    const account = await conn.getAccountInfo(pub(m.adapter));
    if (!account?.owner.equals(oracle)) throw new Error(`${m.symbol}: no adapter at ${m.adapter}`);
    const settings = readAdapter(account.data);
    const fits = settings.feedType === adapter.FEED.pyth && settings.feedAccount.equals(feed) &&
      settings.market.equals(pub(m.market)) && settings.feedId.toBuffer().equals(feedId) && settings.flags === 0;
    if (!fits) throw new Error(`${m.symbol}: the adapter is not this market's plain Pyth adapter`);
    const venues = [coinbaseSource({ symbol: m.symbol }), krakenSource({ symbol: m.symbol })];
    const source = pythCheckedSource({ feedId, hermes: { apiKey }, exchanges: venues, maxConfBps: settings.maxConfBps, log });
    return { symbol: m.symbol, market: pub(m.market), adapter: pub(m.adapter), settings, feed, feedId, source };
  }));
}

/** The slot of our last transaction: nothing older is read. */
let ours = 0;
async function send(what: string, steps: TransactionInstruction[]): Promise<Outcome> {
  const o = await attempt(conn, payer, steps, { live: LIVE, minContextSlot: ours });
  if (o.kind === "sent") ours = Math.max(ours, o.slot);
  log(`${what}: ${say(o)}`);
  return o;
}

/** One step of the mark towards the feed. The feed's account is written only if what it says is old or far off. */
async function givePrice(p: Priced, why: string): Promise<void> {
  const reading = p.source.latest();
  if (!reading) return;
  const seed = `nk-${p.feedId.toString("hex").slice(0, 12)}`;
  const scratch = await encodedVaaAddress(payer.publicKey, seed);
  const [stored, left] = await conn.getMultipleAccountsInfo([p.feed, scratch], { commitment: "confirmed", minContextSlot: ours });
  const step = [adapter.record(oracle, p.adapter, p.feed, adapter.FEED.pyth), adapter.crank(oracle, d.program, p.adapter, p.market)];
  const now = stored ? parsePriceUpdateV2(stored.data) : null;
  const age = now ? BigInt(Math.floor(Date.now() / 1000)) - now.publishTime : 0n;
  const isGood = now?.priceE6 != null && age * 2n <= p.settings.maxFeedAge &&
    (now.priceE6 > reading.priceE6 ? now.priceE6 - reading.priceE6 : reading.priceE6 - now.priceE6) * 5_000n <= reading.priceE6;
  if (!isGood) {
    const { groups } = await pythPostGroups({ payer: payer.publicKey, update: reading.update, feeds: [p.feedId], seed,
      scratchState: classifyPythScratch(left) });
    // record and crank go into one transaction, the last one if they fit
    const last = groups[groups.length - 1];
    if (legacyTxSize(payer.publicKey, [...last, ...step]) <= MAX_TX_BYTES) last.push(...step); else groups.push(step);
    if (!LIVE && groups.length > 1) { // the later ones need the first ones on chain
      log(`${p.symbol} price (${why}): ${groups.length} transactions, not simulated in a dry run`);
      return;
    }
    for (const [i, g] of groups.entries()) {
      const o = await send(`${p.symbol} price ${i + 1}/${groups.length} (${why})`, g);
      if (o.kind === "refused") return;
    }
    return;
  }
  await send(`${p.symbol} price (${why})`, step);
}

/** Refreshes everybody who is not up to date. Who cannot be refreshed is broke, and is closed. */
async function visitAll(seen: Seen, read: () => Promise<Seen>): Promise<Seen> {
  for (let round = 0; round < ROUNDS; round++) {
    const left = keeper.toRefresh(seen.portfolios, seen.markets);
    if (left.length === 0) return seen;
    for (const p of left) {
      const { refresh, closeBroke } = keeper.visit(d, p);
      try {
        const o = await send(`refresh ${short(p.key)}`, [refresh]);
        if (o.kind === "refused") await send(`close the broke positions of ${short(p.key)}`, [closeBroke]);
      } catch (e) { log(`WARNING: ${short(p.key)} was not visited: ${errText(e)}`); } // the others still are
    }
    if (!LIVE) return seen;
    seen = await read();
  }
  return seen;
}

async function takeOver(seen: Seen): Promise<void> {
  const own = seen.portfolios.filter((p) => takers.has(p.key.toBase58()));
  for (const loser of seen.portfolios) {
    if (takers.has(loser.key.toBase58())) continue;
    // one position for each visit: afterwards the rest may be fine
    const [l] = keeper.takeable(loser.value, seen.markets, seen.slot);
    if (!l) continue;
    const found = keeper.takerFor(own, l, keeper.marketOf(seen.markets, l));
    if (!found) { log(`ALARM: nobody of ours can take ${short(loser.key)}'s position in ${short(l.market)}`); continue; }
    try {
      await send(`take over from ${short(loser.key)} in ${short(l.market)}`,
        keeper.takeoverSteps(d, { market: l.market, loser, taker: found.taker, contracts: found.contracts }));
    } catch (e) { log(`WARNING: takeover from ${short(loser.key)} failed: ${errText(e)}`); }
  }
}

/** The program that quotes for the maker: the owner of the account that its portfolio names. */
async function matcherOf(seen: Seen): Promise<PublicKey> {
  const p = seen.portfolios.find((x) => x.key.equals(maker));
  if (!p) throw new Error(`the maker ${maker.toBase58()} is not a portfolio of this DEX`);
  if (p.value.owner.equals(payer.publicKey)) throw new Error("the maker belongs to this key, so nothing could be sold to it");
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
        const o = await send(`sell ${qty} of ${short(seller.key)}'s position in ${short(sale.market)}`,
          keeper.saleSteps(d, { seller, maker: buyer, matcherProgram, sale, qty }));
        if (o.kind !== "refused") break;
      }
    } catch (e) { log(`WARNING: ${short(seller.key)} did not sell in ${short(sale.market)}: ${errText(e)}`); }
  }
}

async function main() {
  await assertCluster(conn, manifestCluster(plan) ?? "mainnet");
  const priced = await pricedMarkets();
  log(`${LIVE ? "LIVE" : "dry run"}: ${priced.map((p) => p.symbol).join(", ")}, ${takers.size} taking portfolio(s), key ${short(payer.publicKey)}`);
  const following = new Set<string>();
  let keys: PublicKey[] = [], foundAt = 0, saidAt = 0, failures = 0;
  const read = () => readAll(conn, d.program, keys, ours || undefined);
  keys = await findAll(conn, d.program, d.dex);
  await matcherOf(await read()); // wrong settings end it here, not when something has to be sold

  const visit = async () => {
    if (Date.now() - foundAt > FIND_EVERY_MS) { keys = await findAll(conn, d.program, d.dex); foundAt = Date.now(); }
    const now = Date.now();
    let [seen, lamports] = await Promise.all([read(), conn.getBalance(payer.publicKey), ...priced.map((p) => p.source.read(now))]) as [Seen, number];
    for (const t of takers) {
      const mine = seen.portfolios.find((p) => p.key.toBase58() === t);
      if (!mine?.value.owner.equals(payer.publicKey)) throw new Error(`${t} is not a portfolio of this key`);
    }
    const prices = new Map(priced.flatMap((p) => {
      const r = p.source.latest();
      return r ? [[p.market.toBase58(), r.priceE6] as const] : [];
    }));
    for (const [k, price] of prices) {
      const gap = gapBps(seen.markets.get(k)!, price);
      if (gap >= POLICY.farBps) following.add(k); else if (gap <= POLICY.nearBps) following.delete(k);
    }
    const wants = wanted(seen.portfolios, seen.markets, prices, seen.slot, following);
    if (now - saidAt > SAY_EVERY_MS) {
      saidAt = now;
      const states = priced.map((p) => {
        const m = seen.markets.get(p.market.toBase58())!, price = prices.get(p.market.toBase58());
        return `${p.symbol} age ${seen.slot - m.lastOracleSlot}/${m.maxStaleness} gap ${price ? gapBps(m, price) : "?"} bps`;
      });
      log(`alive: ${states.join(", ")}, ${seen.portfolios.length} portfolios, ${(lamports / 1e9).toFixed(4)} SOL`);
    }
    if (lamports >= MIN_LAMPORTS) {
      for (const p of priced) {
        const why = wants.get(p.market.toBase58());
        if (why) await givePrice(p, why).catch((e) => log(`WARNING: ${p.symbol} got no price: ${errText(e)}`));
      }
      seen = await visitAll(wants.size && LIVE ? await read() : seen, read);
    } else log(`ALARM: only ${(lamports / 1e9).toFixed(4)} SOL left: takeovers only`);
    await takeOver(seen);
    await sellOff(LIVE ? await read() : seen);
  };

  for (;;) {
    const start = Date.now();
    try { await visit(); failures = 0; } catch (e) {
      if (ONCE) throw e;
      log(`${++failures >= 5 ? "ALARM" : "WARNING"}: visit failed (${failures} in a row): ${errText(e)}`);
    }
    if (ONCE) return;
    await new Promise((r) => setTimeout(r, Math.max(200, TICK_MS - (Date.now() - start))));
  }
}
main().catch((e) => { log(`FAILED: ${errText(e)}`); process.exit(1); });
