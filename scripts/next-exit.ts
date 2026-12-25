/**
 * Takes our money out of a round. Each run does what can be done now and says what has to wait; run it again until it says
 * that everything is out. Positions are closed before, with `next-trade.ts --flat`.
 *
 *   npx tsx scripts/next-exit.ts <deployment.json> [--live]
 *
 * It leaves the maker's portfolio alone while that has a position: somebody else may be on the other side of it.
 * Environment: RPC_URL; KEYS, the directory that `next-setup.ts` filled; PAYER_KEY.
 */
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { assertCluster, manifestCluster } from "../src/lean/cluster.js";
import { errText, maskSecrets } from "../src/lean/mask.js";
import { attempt, caughtUp, findAll, readAll } from "../src/next/chain.js";
import * as core from "../src/next/core.js";
import { isFlat, receiptStep } from "../src/next/exit.js";
import * as insurance from "../src/next/insurance.js";
import * as rec from "../src/next/records.js";

const file = process.argv[2];
if (!file || file.startsWith("--")) throw new Error("usage: next-exit.ts <deployment.json> [--live]");
const LIVE = process.argv.includes("--live");
const env = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
};
const log = (l: string) => console.log(`${new Date().toISOString()} ${maskSecrets(l)}`);
const pub = (v: string) => new PublicKey(v);
const plan = JSON.parse(fs.readFileSync(file, "utf8"));
const d: core.DexKeys = { program: pub(plan.core), dex: pub(plan.dex), mint: pub(plan.mint), vault: pub(plan.vault) };
const conn = new Connection(env("RPC_URL"), "confirmed");
const fromFile = (f: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(f, "utf8"))));
const key = (name: string) => fromFile(path.join(env("KEYS"), `${name}.json`));
const payer = fromFile(env("PAYER_KEY")), me = payer.publicKey;
const tokens = getAssociatedTokenAddressSync(d.mint, me);

let ours = 0, waiting = 0;
async function send(what: string, steps: TransactionInstruction[], signers: Keypair[] = []): Promise<void> {
  const o = await attempt(conn, payer, steps, { live: LIVE, signers, minContextSlot: ours });
  if (o.kind === "sent") ours = Math.max(ours, o.slot);
  if (o.kind !== "sent") waiting++;
  log(`${what}: ${o.kind === "sent" ? o.signature : o.kind === "refused" ? `REFUSED ${o.text}` : "would work (dry run)"}`);
}
const wait = (what: string, why: string) => { waiting++; log(`${what}: waits: ${why}`); };

async function portfolios(): Promise<void> {
  const owners = new Map(["maker-owner", "trader-owner", "keeper"].map((n) => { const k = key(n); return [k.publicKey.toBase58(), k] as const; }));
  const seen = await readAll(conn, d.program, await findAll(conn, d.program, d.dex));
  const mine = seen.portfolios.filter((p) => owners.has(p.value.owner.toBase58()));
  const others = seen.portfolios.length - mine.length;
  if (others > 0) log(`${others} portfolio(s) of other people are in this DEX`);
  for (const p of mine) {
    const owner = owners.get(p.value.owner.toBase58())!, name = p.key.toBase58();
    if (!isFlat(p.value)) { wait(name, `${p.value.legs.length} position(s) are left`); continue; }
    const pay = p.value.capital === 0n ? [] : [core.withdrawCollateral(d, p.key, p.value, tokens, p.value.capital)];
    await send(`${name}: ${p.value.capital} out and closed`, [createAssociatedTokenAccountIdempotentInstruction(me, tokens, me, d.mint),
      ...pay, core.closePortfolio(d.program, p.key, p.value.owner)], [owner]);
  }
}

/** Each step of a receipt can be followed by the next one at once, so it goes on until there is something to wait for. */
async function receipt(m: { symbol: string; market: string }, kind: insurance.PoolKind, poolKey: PublicKey): Promise<void> {
  const at = key(`${m.symbol}.${kind}-receipt`).publicKey, name = `${m.symbol} ${kind} shares`;
  const p: insurance.PoolKeys = { program: pub(plan.insurance), kind, pool: poolKey, market: pub(m.market) };
  for (;;) {
    const { context, value: [r, pool, market] } = await caughtUp(() => conn.getMultipleAccountsInfoAndContext([at, p.pool, p.market],
      { commitment: "confirmed", minContextSlot: ours }));
    if (!r) return; // closed
    if (!pool || !market) throw new Error(`${name}: the pool or the market is not there`);
    const step = receiptStep(rec.readReceipt(r.data), rec.readPool(pool.data), rec.readMarket(market.data), BigInt(context.slot));
    const before = ours;
    switch (step.do) {
      case "wait": return wait(name, step.why);
      case "request": await send(`${name}: ${step.shares} requested`, [insurance.requestWithdraw(p, at, me, step.shares)]); break;
      case "withdraw": await send(`${name}: ${step.shares} out`, [insurance.withdraw(p, d, { ...step, receipt: at, owner: me, tokens })]); break;
      case "close": await send(`${name}: closed`, [insurance.closeReceipt(p.program, at, me)]); break;
    }
    if (ours === before) return; // refused, or a dry run
  }
}

async function main() {
  await assertCluster(conn, manifestCluster(plan) ?? "mainnet");
  await portfolios();
  for (const m of plan.markets) {
    await receipt(m, "insurance", pub(m.insurancePool));
    await receipt(m, "buffer", pub(m.bufferPool));
  }
  log(waiting === 0 ? "everything is out" : `${waiting} thing(s) are left: run it again`);
}
main().then(() => process.exit(0)).catch((e) => { log(`FAILED: ${errText(e)}`); process.exit(1); });
