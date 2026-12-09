/** Create a keypair file (0600) unless it exists; print ONLY the public key. Used for the upgrade buffer accounts of the
 *  reward-module rehearsal (a buffer keypair file makes `solana program write-buffer --buffer <file>` resumable). */
import { Keypair } from "@solana/web3.js";
import * as fs from "fs";
import { writeSecretFile } from "../src/lean/index.js";

const p = process.argv[2];
if (!p) throw new Error("usage: _r9-reward-keygen.ts <keypair file>");
if (!fs.existsSync(p)) writeSecretFile(p, JSON.stringify(Array.from(Keypair.generate().secretKey)));
console.log(Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p, "utf8")))).publicKey.toBase58());
