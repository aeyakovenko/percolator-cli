// creates the program / buffer / payer keypairs (0600), prints public keys only
import { Keypair } from "@solana/web3.js"; import fs from "fs";
const k = `${process.env.HOME}/.config/solana/lean-0406e88-smoke-devnet`; fs.mkdirSync(k, { recursive: true, mode: 0o700 });
for (const n of ["inc-new", "inc-ctl", "buf-inc-new", "buf-inc-ctl", "funder-ctl"]) { const f = `${k}/${n}.json`;
  if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600, flag: "wx" });
  console.log(n, Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(f, "utf8")))).publicKey.toBase58()); }
