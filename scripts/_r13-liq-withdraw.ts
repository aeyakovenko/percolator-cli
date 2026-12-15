// One-off (2026-12-15, r13 -> r14): withdraw the round-13 liquidator takeover portfolio's collateral with the LIQUIDATOR key.
import { Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import * as fs from "fs"; import * as os from "os";
import { withdrawCollateral, deriveDexVault } from "../src/lean/instructions.js";
const M = JSON.parse(fs.readFileSync("lean-mainnet-v10.json", "utf8"));
const rpc = `https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(os.homedir() + "/.helius", "utf8").trim()}`;
const conn = new Connection(rpc, "confirmed");
const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(os.homedir() + "/.config/solana/lean-mainnet-liquidator.json", "utf8"))));
const P = new PublicKey(M.programs.percolator.id);
const dex = new PublicKey(typeof M.dex === "string" ? M.dex : M.dex.address ?? M.dex.key);
const mint = new PublicKey(typeof M.usdc === "string" ? M.usdc : (M.usdc?.mint ?? "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"));
const pfl = new PublicKey(process.argv[2]); const amount = BigInt(process.argv[3]);
const vault = deriveDexVault(P, dex)[0];
const dest = getAssociatedTokenAddressSync(mint, kp.publicKey);
const tx = new Transaction().add(createAssociatedTokenAccountIdempotentInstruction(kp.publicKey, dest, kp.publicKey, mint),
  withdrawCollateral(P, { dex, mint, vault: vault as PublicKey }, { portfolio: pfl, owner: kp.publicKey, destToken: dest, amount }));
console.log(`withdraw ${amount} from ${pfl.toBase58()} (owner ${kp.publicKey.toBase58()}) prog ${P.toBase58()} dex ${dex.toBase58()}`);
if (process.argv[4] !== "--send") { const s = await conn.simulateTransaction(tx, [kp]); console.log("SIM", s.value.err ?? "ok", (s.value.logs ?? []).slice(-3)); }
else console.log("sig", await sendAndConfirmTransaction(conn, tx, [kp]));
