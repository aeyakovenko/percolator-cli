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
import { Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import * as fs from "fs";
import { assertCluster, manifestCluster } from "../src/lean/cluster.js";
import { errText, maskSecrets } from "../src/lean/mask.js";
import * as adapter from "../src/next/adapter.js";
import { attempt, connect, findAll, readAll, type Outcome, type Seen } from "../src/next/chain.js";
import type { DexKeys } from "../src/next/core.js";
import { feedsOf, type Feed } from "../src/next/feed.js";
import { POLICY, gapBps, wanted } from "../src/next/prices.js";
import { readPropAmm } from "../src/next/records.js";
import { tending } from "../src/next/tend.js";

const file = process.argv[2];
if (!file || file.startsWith("--")) throw new Error("usage: next-keeper.ts <deployment.json> [--live] [--once]");
const LIVE = process.argv.includes("--live"), ONCE = process.argv.includes("--once");
const env = (name: string, otherwise?: string): string => {
  const v = process.env[name] || otherwise;
  if (v === undefined) throw new Error(`${name} is not set`);
  return v;
};
const TICK_MS = Number(env("TICK_MS", "2000")), MIN_LAMPORTS = Number(env("MIN_SOL", "0.05")) * 1e9;
const FIND_EVERY_MS = 30_000, SAY_EVERY_MS = 300_000;

const log = (l: string) => console.log(`${new Date().toISOString()} ${maskSecrets(l)}`);
const short = (k: PublicKey | string) => k.toString().slice(0, 6);
const say = (o: Outcome) => (o.kind === "sent" ? o.signature : o.kind === "refused" ? `REFUSED ${o.text}` : "would work (dry run)");

const plan = JSON.parse(fs.readFileSync(file, "utf8"));
const pub = (v: string) => new PublicKey(v);
const d: DexKeys = { program: pub(plan.core), dex: pub(plan.dex), mint: pub(plan.mint), vault: pub(plan.vault) };
const oracle = pub(plan.oracleAdapter);
const takers = new Set<string>(plan.takers), maker = pub(plan.maker);
const conn = connect(env("RPC_URL"));
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(env("KEEPER_KEY"), "utf8"))));

/** The slot of our last transaction: nothing older is read. */
let ours = 0;
async function send(what: string, steps: TransactionInstruction[]): Promise<Outcome> {
  const o = await attempt(conn, payer, steps, { live: LIVE, minContextSlot: ours });
  if (o.kind === "sent") ours = Math.max(ours, o.slot);
  log(`${what}: ${say(o)}`);
  return o;
}

const feeds = feedsOf({ conn, payer, oracle, live: LIVE, send, log });
let priced: Feed[] = [];
/** One step of the mark towards the feed. */
const givePrice = (f: Feed, why: string) => feeds.withGoodFeed(f, f.maxFeedAge, `${f.symbol} price (${why})`,
  [feeds.record(f), adapter.crank(oracle, d.program, f.adapter, f.market)]);
async function show(market: PublicKey, amm: { program: PublicKey; context: PublicKey }) {
  const account = await conn.getAccountInfo(amm.context);
  if (!account) throw new Error("the maker names no matcher");
  return feeds.show(priced, [market], { ...amm, maxAge: readPropAmm(account.data).maxAge });
}

const { visitAll, clearDead, takeOver, matcherOf, sellOff } = tending({ conn, d, live: LIVE, self: payer.publicKey,
  ours: new Set(plan.markets.map((m: { market: string }) => m.market)), takers, maker, show, send, log });

async function main() {
  await assertCluster(conn, manifestCluster(plan) ?? "mainnet");
  priced = await feeds.open(plan.markets);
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
      if (await clearDead(seen) && LIVE) seen = await read();
    } else log(`ALARM: only ${(lamports / 1e9).toFixed(4)} SOL left: takeovers only`);
    const took = await takeOver(seen);
    await sellOff(took && LIVE ? await read() : seen);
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
