/** READ ONLY (mainnet by default; `--devnet` reads devnet): what an in-place upgrade of the insurance module to
 *  percolator-lean 9f41737 would meet on a round: the module's code space, its pools (byte 5 = the new poolKind) and
 *  every receipt by size and owner. Sends nothing.   npx tsx scripts/_r9-mainnet-read.ts [manifest] [--devnet] */
import { PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import { makeConn, readManifest, programCodeHash, U } from "./_lean-lib.js";
import { parseMarket, maskSecrets } from "../src/lean/index.js";
const args = process.argv.slice(2), DEVNET = args.includes("--devnet");
const m = readManifest(args.find((a) => !a.startsWith("--")) ?? "lean-mainnet-v5.json");
const conn = makeConn(`https://${DEVNET ? "devnet" : "mainnet"}.helius-rpc.com/?api-key=${fs.readFileSync(`${process.env.HOME}/.helius`, "utf8").trim()}`);
(async () => {
  for (const p of Object.keys(m.programs)) {
    const h = await programCodeHash(conn, new PublicKey(m.programs[p].id), m.programs[p].len);
    console.log(`${p} ${m.programs[p].id}: sha256 ${h?.sha256} (${m.programs[p].len} B) code space ${h?.codeLen} B, authority ${h?.authority}`);
  }
  const INSM = new PublicKey(m.insuranceModule);
  const slot = await conn.getSlot("confirmed");
  const all = await conn.getProgramAccounts(INSM, { commitment: "confirmed" });
  const bySize: Record<number, number> = {};
  for (const a of all) bySize[a.account.data.length] = (bySize[a.account.data.length] ?? 0) + 1;
  console.log(`slot ${slot}; accounts of the insurance module by size: ${JSON.stringify(bySize)}`);
  const pools = all.filter((a) => a.account.data.length === 160 && a.account.data.readUInt32LE(0) === 0x50534e49);
  for (const { pubkey: pool, account } of pools) {
    const p = account.data, market = new PublicKey(p.subarray(88, 120));
    const sym = Object.keys(m.markets).find((s) => m.markets[s].market === market.toBase58()) ?? "(not in the manifest)";
    const mi = await conn.getAccountInfo(market);
    const mk = mi ? parseMarket(Buffer.from(mi.data)) : null;
    console.log(`${sym} pool ${pool.toBase58()}: ${p.length} B, bytes 5..7 = [${[...p.subarray(5, 8)]}] (byte 5 = poolKind under 9f41737), totalShares ${p.readBigUInt64LE(16)}, cooldown ${p.readBigUInt64LE(8)}, delay ${p.readBigUInt64LE(152)}; market ${market.toBase58()}${mk ? ` status ${mk.status} I $${U(mk.insurance)} F $${U(mk.insFronted)} B $${U(mk.buffer)}` : " (gone)"}`);
    for (const a of all) {
      const d = a.account.data;
      if (d.length === 160 || d.length < 80 || d.readUInt32LE(0) !== 0x52534e49 || !new PublicKey(d.subarray(16, 48)).equals(pool)) continue;
      const owner = new PublicKey(d.subarray(48, 80)).toBase58();
      console.log(`   receipt ${a.pubkey.toBase58()} ${d.length} B owner ${owner}${owner === (m.funder ?? m.upgradeAuthority) ? " (funder)" : " (THIRD PARTY)"} shares ${d.readBigUInt64LE(8)}${d.length >= 104 ? ` pending ${d.readBigUInt64LE(88)} unlock ${d.readBigUInt64LE(96)}` : ""}`);
    }
  }
  for (const a of all) { const d = a.account.data, mg = d.length >= 4 ? d.readUInt32LE(0) : 0; if (mg !== 0x50534e49 && mg !== 0x52534e49) console.log(`   other account ${a.pubkey.toBase58()} ${d.length} B magic 0x${mg.toString(16)}`); }
})().catch((e) => { console.error(maskSecrets(String(e?.stack ?? e))); process.exit(1); });
