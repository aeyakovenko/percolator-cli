/** DEVNET ONLY test tool: strand the quote keeper's Pyth scratch account on purpose — send ONLY transaction 1 of a
 *  post (createAccountWithSeed + init + write + verify_encoded_vaa_v1) with the keeper's own seed ("pv-<feedId12>") and
 *  payer, exactly what a push whose second transaction failed leaves behind. The next keeper push must close it first
 *  (same transaction as the new create), and a keeper start must sweep it.
 *  Usage: OUT_DIR=<mirror> LEAN_SYMBOL=BTC scripts/lean-r4-eth-devnet-run.sh scripts/_lean-pyth-strand.ts [--status] */
import { PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import { PYTH_FEED_IDS, ENCODED_VAA_HEADER, assertDevnet, encodedVaaAddress, fetchHermesLatest, pythPostGroups, maskPythSecrets } from "../src/lean/index.js";
import { HOME, loadKp, makeConn, sendTx } from "./_r4-eth-lib.js";

(async () => {
  if (!process.env.SOLANA_RPC_URL) throw new Error("set SOLANA_RPC_URL (use scripts/lean-r4-eth-devnet-run.sh)");
  const conn = makeConn(process.env.SOLANA_RPC_URL);
  await assertDevnet(conn);
  const sym = (process.env.LEAN_SYMBOL ?? "BTC").toUpperCase(), feedId = PYTH_FEED_IDS[sym];
  const funder = loadKp(process.env.FUNDER_KEYPAIR ?? `${HOME}/.config/solana/id.json`);
  const seed = `${process.env.SEED_TAG ?? "pv"}-${feedId.slice(0, 12)}`;
  const scratch: PublicKey = await encodedVaaAddress(funder.publicKey, seed);
  const info = await conn.getAccountInfo(scratch, "confirmed");
  if (process.argv.includes("--status") || info) { console.log(`${sym} scratch ${scratch.toBase58()} (seed ${seed}): ${info ? `EXISTS, ${info.lamports} lamports, ${info.data.length} B, owner ${info.owner.toBase58()}` : "absent"}`); process.exit(0); }
  const { update } = await fetchHermesLatest([feedId], { apiKey: fs.readFileSync(`${HOME}/.pyth`, "utf8").replace(/\s/g, ""), timeoutMs: 8_000 });
  const g = await pythPostGroups({ payer: funder.publicKey, update, feeds: [feedId], shardId: 9, seed, rentLamports: await conn.getMinimumBalanceForRentExemption(ENCODED_VAA_HEADER + update.vaa.length) });
  const sig = await sendTx(conn, funder, g.groups[0], [], g.computeUnits);
  const after = await conn.getAccountInfo(scratch, "confirmed");
  console.log(`${sym} STRANDED scratch ${scratch.toBase58()} (seed ${seed}): tx 1 only ${sig.slice(0, 16)}…, ${after?.lamports} lamports locked until it is closed`);
  process.exit(0);
})().catch((e) => { console.error("ERR", maskPythSecrets(String((e as Error)?.message ?? e)).slice(0, 400)); process.exit(1); });
