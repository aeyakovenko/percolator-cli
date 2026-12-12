// BPFLoaderUpgradeable SetAuthority(programdata, current=funder signer, new=incinerator) for SBPF V0 programs that the
// loader refuses to finalize. usage: tsx set-authority-incinerator.ts <programId> [--live]
import { Connection, PublicKey, Keypair, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";
import { readFileSync } from "fs"; import { homedir } from "os";
const c = new Connection(`https://mainnet.helius-rpc.com/?api-key=${readFileSync(homedir()+"/.helius","utf8").trim()}`, "confirmed");
const f = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(homedir()+"/.config/solana/id.json","utf8"))));
const L = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"); const INC = new PublicKey("1nc1nerator11111111111111111111111111111111");
const p = new PublicKey(process.argv[2]); const [pd] = PublicKey.findProgramAddressSync([p.toBuffer()], L);
(async () => {
  const tx = new Transaction().add(new TransactionInstruction({ programId: L, data: Buffer.from([4, 0, 0, 0]), keys: [
    { pubkey: pd, isSigner: false, isWritable: true }, { pubkey: f.publicKey, isSigner: true, isWritable: false }, { pubkey: INC, isSigner: false, isWritable: false }] }));
  tx.feePayer = f.publicKey; tx.recentBlockhash = (await c.getLatestBlockhash()).blockhash;
  const s = await c.simulateTransaction(tx, [f]); console.log(`SIM ${p.toBase58()} err=${JSON.stringify(s.value.err)}`); (s.value.logs ?? []).forEach((l) => console.log("   " + l));
  if (process.argv.includes("--live") && !s.value.err) console.log(`TX ${await sendAndConfirmTransaction(c, tx, [f], { commitment: "confirmed" })}`);
  process.exit(0);
})().catch((e) => { console.error(String(e).replace(/api-key=[^&\s"]*/g, "api-key=***")); process.exit(1); });
