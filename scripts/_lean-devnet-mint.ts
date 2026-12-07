/** DEVNET ONLY. Mint test USDC of a devnet v2 manifest's quote mint to the funder (the mint authority of every mint that
 *  scripts/lean-v2-deploy.ts --devnet creates):  V2_MANIFEST=<manifest> npx tsx scripts/_lean-devnet-mint.ts [usd=100000] */
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import { assertDevnet, maskSecrets } from "../src/lean/index.js";
import { HOME, loadKp, makeConn, readManifest } from "./_r4-eth-lib.js";

(async () => {
  const mani = readManifest(process.env.V2_MANIFEST!);
  if (!String(mani.cluster).startsWith("devnet")) throw new Error("not a devnet manifest");
  const conn = makeConn(process.env.SOLANA_RPC_URL ?? `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`);
  await assertDevnet(conn);
  const funder = loadKp(`${HOME}/.config/solana/id.json`), mint = new PublicKey(mani.usdc), usd = BigInt(process.argv[2] ?? "100000");
  const sig = await mintTo(conn, funder, mint, getAssociatedTokenAddressSync(mint, funder.publicKey), funder, usd * 1_000_000n);
  console.log(`minted $${usd} of ${mint.toBase58()} to the funder: ${sig}`);
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.message ?? e)).slice(0, 400)); process.exit(1); });
