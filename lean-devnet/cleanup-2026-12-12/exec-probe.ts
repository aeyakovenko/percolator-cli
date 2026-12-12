// Read-only liveness probe: simulate a 1-byte unknown opcode (0xff) against a program with no accounts and print the
// logs — the program must be invoked and consume compute (its own refusal), proving it still loads and executes.
import { Connection, PublicKey, Keypair, Transaction, TransactionInstruction } from "@solana/web3.js";
import { readFileSync } from "fs"; import { homedir } from "os";
const c = new Connection(`https://mainnet.helius-rpc.com/?api-key=${readFileSync(homedir()+"/.helius","utf8").trim()}`, "confirmed");
const f = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(homedir()+"/.config/solana/id.json","utf8"))));
(async () => { for (const id of process.argv.slice(2)) {
  const tx = new Transaction().add(new TransactionInstruction({ programId: new PublicKey(id), data: Buffer.from([0xff]), keys: [] }));
  tx.feePayer = f.publicKey; tx.recentBlockhash = (await c.getLatestBlockhash()).blockhash;
  const s = await c.simulateTransaction(tx, [f]); console.log(`PROBE ${id} err=${JSON.stringify(s.value.err)} units=${s.value.unitsConsumed}`); (s.value.logs ?? []).forEach((l) => console.log("   " + l)); }
  process.exit(0); })();
