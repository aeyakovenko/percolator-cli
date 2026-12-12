import { Connection, PublicKey, Keypair, Transaction, TransactionInstruction, SYSVAR_RENT_PUBKEY, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { readFileSync } from "fs"; import { homedir } from "os";
const [cl, prog, buf] = process.argv.slice(2);
const c = new Connection(`https://${cl}.helius-rpc.com/?api-key=${readFileSync(homedir()+"/.helius","utf8").trim()}`);
const f = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(homedir()+"/.config/solana/id.json","utf8"))));
const L = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"); const p = new PublicKey(prog);
const [pd] = PublicKey.findProgramAddressSync([p.toBuffer()], L);
(async () => { const tx = new Transaction().add(new TransactionInstruction({ programId: L, data: Buffer.from([3,0,0,0]), keys: [
 { pubkey: pd, isSigner: false, isWritable: true }, { pubkey: p, isSigner: false, isWritable: true }, { pubkey: new PublicKey(buf), isSigner: false, isWritable: true },
 { pubkey: f.publicKey, isSigner: false, isWritable: true }, { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false }, { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
 { pubkey: f.publicKey, isSigner: true, isWritable: false }] }));
 tx.feePayer = f.publicKey; tx.recentBlockhash = (await c.getLatestBlockhash()).blockhash;
 const s = await c.simulateTransaction(tx, [f]); console.log(JSON.stringify(s.value.err)); console.log((s.value.logs ?? []).join("\n")); process.exit(0); })();
