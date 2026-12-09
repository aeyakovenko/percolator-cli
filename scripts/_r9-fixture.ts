/** DEVNET, read only: tests/lean/fixtures/devnet-r9-accounts.json — one market of the round-9 devnet deployment with
 *  its insurance pool and its buffer pool (9f41737 module) and our two 136 B receipts, read at one slot.
 *    R9_MANIFEST=<round-9 devnet manifest> SOLANA_RPC_URL=… npx tsx scripts/_r9-fixture.ts [SYMBOL] */
import { PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { makeConn, readManifest } from "./_lean-lib.js";
const mani = readManifest(process.env.R9_MANIFEST!), sym = process.argv[2] ?? "ETH", e = mani.markets[sym];
if (!String(mani.cluster).startsWith("devnet")) throw new Error("devnet manifests only");
const conn = makeConn(process.env.SOLANA_RPC_URL!);
const keys: Record<string, string> = { market: e.market, pool: e.insPool, receipt: e.insReceipt, bufPool: e.bufPool, bufReceipt: e.bufReceipt };
(async () => {
  const names = Object.keys(keys), res = await conn.getMultipleAccountsInfoAndContext(names.map((n) => new PublicKey(keys[n])), "confirmed");
  const accounts: Record<string, { owner: string; data: string }> = {};
  names.forEach((n, i) => { const a = res.value[i]; if (!a) throw new Error(`${n} ${keys[n]} not found`); accounts[n] = { owner: a.owner.toBase58(), data: Buffer.from(a.data).toString("base64") }; });
  const out = { note: `devnet rehearsal of round 9 (lean-devnet/f09ce3f): the ${sym} market, its insurance pool and its BUFFER pool of the 9f41737 insurance module and the funder's two receipts, read at one slot`,
    slot: res.context.slot, symbol: sym, ids: { percolator: mani.percolator, insuranceModule: mani.insuranceModule, funder: mani.upgradeAuthority, insWithdrawDelaySlots: e.insWithdrawDelaySlots, bufWithdrawDelaySlots: e.bufWithdrawDelaySlots }, keys, accounts };
  const f = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../tests/lean/fixtures/devnet-r9-accounts.json");
  fs.writeFileSync(f, JSON.stringify(out, null, 1) + "\n"); console.log(`${f}: slot ${out.slot}, ${names.map((n) => `${n} ${Buffer.from(accounts[n].data, "base64").length} B`).join(", ")}`);
})().catch((err) => { console.error(String(err?.message ?? err).replace(/api-key=[^ &"]+/g, "api-key=***")); process.exit(1); });
