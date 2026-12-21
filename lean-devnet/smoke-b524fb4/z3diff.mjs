// DEVNET ONLY. Byte diff of the Op 0 KYC Dex (Z3) between the new and ctl runs: node z3diff.mjs <D>
import fs from "fs"; import { Connection, PublicKey } from "@solana/web3.js";
const D = process.argv[2];
const conn = new Connection(`https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(process.env.HOME + "/.helius", "utf8").trim()}`, "confirmed");
if ((await conn.getGenesisHash()) !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") throw new Error("not devnet");
const dexOf = async (label) => { const r = JSON.parse(fs.readFileSync(`${D}/rows-w4-${label}.json`)).find((x) => x.id === "Z3.kyc"); const t = await conn.getTransaction(r.sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
  const msg = t.transaction.message, ks = msg.staticAccountKeys, ci = msg.compiledInstructions.find((c) => c.data[0] === 0 && c.data.length === 12); return ks[ci.accountKeyIndexes[0]]; };
for (const l of ["new", "ctl"]) { const k = await dexOf(l); const b = (await conn.getAccountInfo(k)).data; console.log(l, k.toBase58().slice(0, 8), "bytes 0..8", b.subarray(0, 8).toString("hex"), "72..136", b.subarray(72).toString("hex")); }
