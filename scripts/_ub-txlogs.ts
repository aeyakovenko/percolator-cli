/** DEVNET ONLY helper of the user-behaviors audit: print the program logs / return data of transactions (read only). */
import { Connection } from "@solana/web3.js";
import { maskSecrets } from "../src/lean/index.js";
const c = new Connection(process.env.SOLANA_RPC_URL!, "confirmed");
for (const sig of process.argv.slice(2)) {
  const t = await c.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
  console.log(sig.slice(0, 12), "err", JSON.stringify(t?.meta?.err), "cu", t?.meta?.computeUnitsConsumed);
  for (const l of t?.meta?.logMessages ?? []) if (/Program log|data:|return|failed/.test(l)) console.log("  ", maskSecrets(l).slice(0, 220));
}
