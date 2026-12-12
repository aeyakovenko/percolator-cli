/** DEVNET ONLY. After the burn: send the BPF upgradeable loader's SetAuthority (instruction 4) for each of the 6 programs'
 *  ProgramData, signed by the FORMER upgrade authority (the funder), with skipPreflight so it lands on chain — and record
 *  that the loader REJECTS it (the CLI refuses client-side, so this is the on-chain proof). Nothing can succeed: the
 *  ProgramData's authority option is None. */
import { PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { HOME, loadKp, readManifest, sleep } from "../../../scripts/_lean-lib.js";
import { conn, say, MANI_PATH } from "../../../scripts/_r9-liq9-lib.js";
import * as L from "../../../src/lean/index.js";

const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const m = readManifest(MANI_PATH), funder = loadKp(`${HOME}/.config/solana/id.json`);
(async () => {
  await L.assertCluster(conn, "devnet");
  for (const [name, id] of [["percolator", m.percolator], ["oracle_adapter", m.oracleAdapter], ["reward_module", m.rewardModule], ["insurance_module", m.insuranceModule], ["oracle_amm_matcher", m.oracleAmmMatcher], ["percolator_vault", m.percolatorVault]] as const) {
    const [pd] = PublicKey.findProgramAddressSync([new PublicKey(id).toBuffer()], LOADER);
    const data = Buffer.alloc(4); data.writeUInt32LE(4, 0);   // UpgradeableLoaderInstruction::SetAuthority
    const ix = new TransactionInstruction({ programId: LOADER, keys: [{ pubkey: pd, isSigner: false, isWritable: true }, { pubkey: funder.publicKey, isSigner: true, isWritable: false }, { pubkey: funder.publicKey, isSigner: false, isWritable: false }], data });
    const tx = new Transaction({ feePayer: funder.publicKey, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ix);
    tx.sign(funder);
    const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true });
    let r = null; for (let i = 0; i < 30 && !r; i++) { await sleep(1500); r = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }); }
    say(`${name} ${id}: ProgramData ${pd.toBase58()} SetAuthority(funder -> funder) signed by the former authority: ${r ? (r.meta?.err ? `REJECTED on chain ${JSON.stringify(r.meta.err)} | ${(r.meta.logMessages ?? []).filter((l) => /Immutable|immutable|authority|failed/i.test(l)).join(" / ")}` : "SUCCEEDED (!!)") : "not found"} | ${sig}`);
  }
  process.exit(0);
})().catch((e) => { console.error("ERR", L.maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1200)); process.exit(1); });
