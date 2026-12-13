/** DEVNET ONLY. The mainnet branch of step 4 (InitDex allowFreeze 1 + InitReward with a collateral mint that HAS a freeze
 *  authority, like mainnet USDC — d381ea9 requireCollateralMint) rehearsed on the pinned d8dee78 ELFs: creates a classic
 *  SPL-Token test mint (6 decimals, mint AND freeze authority = the funder) and seeds a manifest naming it, for
 *  `V2_ALLOW_FREEZE=1 V2_STOP_AFTER=markets scripts/lean-v2-deploy.ts --devnet`.  Env: SOLANA_RPC_URL, SEED_MANIFEST. */
import { createMint } from "@solana/spl-token";
import * as fs from "fs";
import { assertCluster, maskSecrets } from "../../src/lean/index.js";
import { HOME, loadKp, makeConn } from "../../scripts/_lean-lib.js";

(async () => {
  const conn = makeConn(process.env.SOLANA_RPC_URL!), funder = loadKp(`${HOME}/.config/solana/id.json`), out = process.env.SEED_MANIFEST!;
  await assertCluster(conn, "devnet");
  if (fs.existsSync(out)) { console.log(`${out} exists`); process.exit(0); }
  const mint = await createMint(conn, funder, funder.publicKey, funder.publicKey, 6);
  const info = await conn.getAccountInfo(mint, "confirmed"), d = Buffer.from(info!.data);
  fs.writeFileSync(out, JSON.stringify({ signatures: {}, usdc: mint.toBase58(), cluster: "devnet", prizes: {}, note: "freeze-authority mint bed (mainnet InitDex / InitReward branch)" }, null, 2) + "\n");
  console.log(maskSecrets(`test mint ${mint.toBase58()}: owner ${info!.owner.toBase58()}, ${d.length} B, decimals ${d[44]}, freeze authority option ${d.readUInt32LE(46)} = ${d.readUInt32LE(46) ? "SET (the funder), like mainnet USDC" : "none"}; seeded ${out}`));
  process.exit(0);
})().catch((e) => { console.error(maskSecrets(String(e))); process.exit(1); });
