/**
 * Reads a round and says whether its money adds up, and how its portfolios stand. It sends nothing.
 *
 *   npx tsx scripts/next-check.ts <deployment.json>
 *
 * Environment: RPC_URL.
 */
import { Connection, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import { errText, maskSecrets } from "../src/lean/mask.js";
import { findAll, readAll } from "../src/next/chain.js";
import { contractsOf } from "../src/next/keeper.js";

const plan = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const pub = (v: string) => new PublicKey(v);
const conn = new Connection(process.env.RPC_URL ?? "", "confirmed");
const usd = (v: bigint) => "$" + (Number(v) / 1e6).toFixed(2);

const names = new Map<string, string>([[plan.maker, "maker"], [plan.takers[0], "keeper"]]);
const symbols = new Map<string, string>();
for (const m of plan.markets) symbols.set(m.market, m.symbol);

async function main() {
  const program = pub(plan.core);
  const keys = await findAll(conn, program, pub(plan.dex));
  const [seen, vault] = await Promise.all([
    readAll(conn, program, keys), conn.getTokenAccountBalance(pub(plan.vault), "confirmed")]);
  let sum = 0n;
  for (const [key, m] of seen.markets) {
    sum += m.insurance + m.buffer + m.realizedPool + m.rewardAccrued;
    console.log([symbols.get(key) ?? key, "status " + m.status, "price " + usd(m.markPrice), "insurance " + usd(m.insurance),
      "buffer " + usd(m.buffer), "for winners " + usd(m.realizedPool), "fees " + usd(m.rewardAccrued)].join(", "));
  }
  for (const { key, value: p } of seen.portfolios) {
    const money = p.capital + p.totalLockedMm;
    sum += money;
    let size = 0n;
    for (const leg of p.legs) {
      const m = seen.markets.get(leg.market.toBase58());
      if (m) size += contractsOf(leg, m) * m.markPrice / 1_000_000n;
    }
    console.log([names.get(key.toBase58()) ?? "portfolio", key.toBase58(), "money " + usd(money), "positions " + usd(size),
      "needs " + usd(p.totalMm)].join(", "));
  }
  const held = BigInt(vault.value.amount);
  console.log("vault " + usd(held) + ", accounts " + usd(sum) + ": " + (held === sum ? "it adds up" : "OFF BY " + (held - sum)));
}

main().then(() => process.exit(0)).catch((e) => { console.log("FAILED: " + maskSecrets(errText(e))); process.exit(1); });
