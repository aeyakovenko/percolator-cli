/**
 * Brings our traders to the positions that the deployment names, against the PropAMM, or with `--flat` to none.
 *
 *   npx tsx scripts/next-trade.ts <deployment.json> [--flat] [--live]
 *
 * Environment: RPC_URL; PYTH_KEY_FILE (default ~/.pyth); TRADER_KEY, the file of the key that owns the traders' portfolios
 * and pays. Without `--live` the
 * first trade of each is simulated. It can be started again at any time.
 */
import { Connection, Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import * as fs from "fs";
import { assertCluster, manifestCluster } from "../src/lean/cluster.js";
import { errText, maskSecrets } from "../src/lean/mask.js";
import { attempt, findAll, readAll } from "../src/next/chain.js";
import * as core from "../src/next/core.js";
import { feedsOf } from "../src/next/feed.js";
import { towards } from "../src/next/positions.js";
import { isRecord, PROP_AMM_SIZE, readPropAmm } from "../src/next/records.js";

const file = process.argv[2];
if (!file || file.startsWith("--")) throw new Error("usage: next-trade.ts <deployment.json> [--flat] [--live]");
const LIVE = process.argv.includes("--live"), FLAT = process.argv.includes("--flat");
const env = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
};
/** Every fill is at most the AMM's limit, so many can be needed; this many without an end is a mistake. */
const MOST_TRADES = 200, WORST_BPS = 250n;
const log = (l: string) => console.log(`${new Date().toISOString()} ${maskSecrets(l)}`);
const pub = (v: string) => new PublicKey(v);
const plan = JSON.parse(fs.readFileSync(file, "utf8"));
const d: core.DexKeys = { program: pub(plan.core), dex: pub(plan.dex), mint: pub(plan.mint), vault: pub(plan.vault) };
const conn = new Connection(env("RPC_URL"), "confirmed");
const me = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(env("TRADER_KEY"), "utf8"))));
const marketOf = new Map<string, string>(plan.markets.map((m: { symbol: string; market: string }) => [m.symbol, m.market]));

async function main() {
  await assertCluster(conn, manifestCluster(plan) ?? "mainnet");
  const keys = await findAll(conn, d.program, d.dex), makerKey = pub(plan.maker);
  let ours = 0;
  const send = async (what: string, steps: TransactionInstruction[]) => {
    const o = await attempt(conn, me, steps, { live: LIVE, minContextSlot: ours });
    if (o.kind === "sent") ours = Math.max(ours, o.slot); else if (o.kind === "refused") log(`${what}: ${o.text}`);
    return o;
  };
  const prices = feedsOf({ conn, payer: me, oracle: pub(plan.oracleAdapter), live: LIVE, send, log });
  const feeds = await prices.open(plan.markets);
  for (const t of plan.traders as { portfolio: string; positions: Record<string, string> }[]) {
    const wanted = new Map(Object.entries(t.positions).map(([symbol, q]) => {
      const market = marketOf.get(symbol);
      if (!market) throw new Error(`the deployment has no market ${symbol}`);
      return [market, FLAT ? 0n : BigInt(q)] as const;
    }));
    for (let n = 0; ; n++) {
      if (n === MOST_TRADES) throw new Error(`${t.portfolio}: not there after ${n} trades`);
      const seen = await readAll(conn, d.program, keys, ours || undefined);
      const find = (k: PublicKey) => {
        const p = seen.portfolios.find((x) => x.key.equals(k));
        if (!p) throw new Error(`there is no portfolio ${k.toBase58()}`);
        return p;
      };
      const taker = find(pub(t.portfolio)), maker = find(makerKey);
      if (!taker.value.owner.equals(me.publicKey)) throw new Error(`${t.portfolio} is not a portfolio of this key`);
      const context = await conn.getAccountInfo(maker.value.matcherCtx);
      if (!context || !isRecord(context.data, PROP_AMM_SIZE, "MRET")) throw new Error("the maker names no PropAMM");
      const amm = readPropAmm(context.data);
      const orders = towards(taker.value, seen.markets, wanted, amm.maxFillQty, WORST_BPS);
      if (orders.length === 0) { log(`${t.portfolio}: there, after ${n} trades`); break; }
      const real = await prices.show(feeds, orders.map((x) => x.market),
        { program: context.owner, context: maker.value.matcherCtx, maxAge: amm.maxAge });
      if (!real) { log(`${t.portfolio}: no good price to show${LIVE ? ", again" : " in a dry run"}`); if (LIVE) continue; break; }
      const o = await attempt(conn, me, [...real, core.refresh(d, taker.key, taker.value), core.refresh(d, maker.key, maker.value),
        core.tradeWithMatcher(d, { takerKey: taker.key, taker: taker.value, makerKey, maker: maker.value,
          matcherProgram: context.owner, orders })], { live: LIVE, minContextSlot: ours });
      if (o.kind === "refused") throw new Error(`${t.portfolio}: ${o.text}`);
      log(`${t.portfolio}: ${orders.map((x) => `${x.takerBuys ? "buys" : "sells"} ${x.maxQty} of market ${x.marketId}`).join(", ")}: ${
        o.kind === "sent" ? o.signature : "would work (dry run)"}`);
      if (o.kind !== "sent") break;
      ours = Math.max(ours, o.slot);
    }
  }
}
main().then(() => process.exit(0)).catch((e) => { log(`FAILED: ${errText(e)}`); process.exit(1); });
