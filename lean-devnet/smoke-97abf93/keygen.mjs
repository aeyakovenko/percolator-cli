// DEVNET ONLY. keygen.mjs <dir> <name...>: write mode-600 keypair files (never overwrites), print PUBKEYS only.
import { Keypair } from "@solana/web3.js"; import fs from "fs";
const K = process.argv[2];
for (const n of process.argv.slice(3)) {
  const f = `${K}/${n}.json`;
  if (fs.existsSync(f)) { console.log(`${n} exists ${Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(f, "utf8")))).publicKey.toBase58()}`); continue; }
  const k = Keypair.generate(); fs.writeFileSync(f, JSON.stringify(Array.from(k.secretKey)), { mode: 0o600 }); console.log(`${n} ${k.publicKey.toBase58()}`);
}
