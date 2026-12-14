/** DEVNET helper for _ub4-govinc-devnet.ts evidence: print slot / err / key logs of the given signatures. */
import { Connection } from "@solana/web3.js";
const c = new Connection(process.env.SOLANA_RPC_URL!, "confirmed");
for (const s of process.argv.slice(2)) {
  const t = await c.getTransaction(s, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
  console.log(s.slice(0, 12), t?.slot, JSON.stringify(t?.meta?.err), (t?.meta?.logMessages ?? []).filter((l) => /consumed|failed|error/i.test(l)).join(" | ").slice(0, 400));
}
