/** DEVNET ONLY proof for the pre-funded encoded-VAA scratch address (liveness DoS) fix (classifyPythScratch / planPythPost).
 *  Uses the real devnet Wormhole + Pyth receiver, a fresh random seed, and a proof price-feed shard (default 9).
 *    control  on a pre-funded address the OLD plan (createAccountWithSeed) is rejected (simulated, nothing lands)
 *    1  pre-fund BELOW rent -> classified "prefunded" -> top-up + AllocateWithSeed post lands; scratch closed;
 *       price feed updated; the payer got the third party's lamports back with the rent
 *    2  pre-fund ABOVE rent -> no top-up transfer, same result
 *  Usage: SOLANA_RPC_URL=<devnet> npx tsx scripts/_lean-pyth-prefund-devnet.ts */
import { Connection, Keypair, SystemProgram, Transaction, ComputeBudgetProgram } from "@solana/web3.js";
import * as crypto from "crypto";
import * as fs from "fs";
import {
  PYTH_FEED_IDS, ENCODED_VAA_HEADER, assertDevnet, classifyPythScratch, derivePythPriceFeedAccount, encodedVaaAddress, fetchHermesLatest,
  parsePriceUpdateV2, pythPostGroups, maskPythSecrets, type PythScratchState,
} from "../src/lean/index.js";
import { HOME, loadKp, sendTx, sleep, mask } from "./_r4-eth-lib.js";

const conn = new Connection(process.env.SOLANA_RPC_URL!, "confirmed");
const payer = loadKp(process.env.PAYER ?? `${HOME}/.config/solana/id.json`);
const third = Keypair.generate(); // the "attacker" that pre-funds our scratch address
const SHARD = Number(process.env.PROOF_SHARD ?? 9);
const BTC = PYTH_FEED_IDS.BTC;
const hermes = { apiKey: fs.readFileSync(`${HOME}/.pyth`, "utf8").replace(/\s/g, ""), timeoutMs: 8_000 };
let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) pass++; else fail++; console.log(`  ${c ? "PASS" : "FAIL"} ${m}`); };

async function round(label: string, prefund: number, control: boolean) {
  console.log(`\n== ${label}: pre-fund ${prefund} lamports`);
  const seed = `pf-${crypto.randomBytes(6).toString("hex")}`;
  const scratch = await encodedVaaAddress(payer.publicKey, seed);
  await sendTx(conn, payer, [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: third.publicKey, lamports: prefund + 1_000_000 })]);
  await sendTx(conn, third, [SystemProgram.transfer({ fromPubkey: third.publicKey, toPubkey: scratch, lamports: prefund })]);
  const st: PythScratchState = classifyPythScratch(await conn.getAccountInfo(scratch, "confirmed"));
  ok(st.kind === "prefunded" && st.lamports === prefund, `third party pre-funded ${scratch.toBase58()}: classified ${JSON.stringify(st)}`);

  const { update } = await fetchHermesLatest([BTC], hermes);
  const feed = update.updates.find((u) => u.feedId.toString("hex") === BTC)!;
  const rent = await conn.getMinimumBalanceForRentExemption(ENCODED_VAA_HEADER + update.vaa.length);

  if (control) {
    const old = await pythPostGroups({ payer: payer.publicKey, update, feeds: [BTC], shardId: SHARD, seed, scratchState: { kind: "empty" }, rentLamports: rent });
    const { blockhash } = await conn.getLatestBlockhash("confirmed");
    const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...old.groups[0]);
    tx.sign(payer);
    const sim = await conn.simulateTransaction(tx);
    const logs = (sim.value.logs ?? []).join("\n");
    ok(!!sim.value.err && /already in use/i.test(logs), `control: the OLD createAccountWithSeed plan on the pre-funded address fails (${JSON.stringify(sim.value.err)}${/already in use/i.test(logs) ? ", 'already in use'" : ""})`);
  }

  const g = await pythPostGroups({ payer: payer.publicKey, update, feeds: [BTC], shardId: SHARD, seed, scratchState: st, rentLamports: rent });
  const hasTransfer = g.groups.flat().some((ix) => ix.programId.equals(SystemProgram.programId) && ix.data.readUInt32LE(0) === 2);
  ok(hasTransfer === prefund < rent, `top-up transfer ${hasTransfer ? "present" : "absent"} (rent ${rent}, pre-funded ${prefund})`);
  const feedAcct = derivePythPriceFeedAccount(SHARD, BTC);
  const b0 = await conn.getBalance(payer.publicKey, "confirmed"), f0 = await conn.getBalance(feedAcct, "confirmed");
  let fees = 0;
  for (const grp of g.groups) {
    const sig = await sendTx(conn, payer, grp, [], g.computeUnits);
    for (let i = 0; i < 20; i++) {
      const t = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }).catch(() => null);
      if (t?.meta) { fees += t.meta.fee; break; }
      await sleep(500);
    }
    console.log(`    sent ${sig.slice(0, 16)}… (${grp.length} ixs)`);
  }
  const after = await conn.getAccountInfo(scratch, "confirmed");
  ok(after === null, `scratch account closed after the post (${after ? `still there, owner ${after.owner.toBase58()}` : "gone"})`);
  const pf = parsePriceUpdateV2(Buffer.from((await conn.getAccountInfo(derivePythPriceFeedAccount(SHARD, BTC), "confirmed"))!.data));
  ok(pf.publishTime >= feed.publishTime, `shard-${SHARD} BTC price feed updated: publishTime ${pf.publishTime} >= ${feed.publishTime}, price $${(Number(pf.priceE6) / 1e6).toFixed(2)}`);
  // the price-feed account's first creation (rent) is paid by the payer once per shard/feed: not part of the scratch accounting
  const net = (await conn.getBalance(payer.publicKey, "confirmed")) - b0, feedRent = (await conn.getBalance(feedAcct, "confirmed")) - f0;
  console.log(`    payer net ${net} lamports, tx fees ${fees}, price-feed account rent ${feedRent}`);
  ok(net + fees + feedRent === prefund, `payer recovered exactly the third party's ${prefund} lamports (net + fees + feedRent = ${net + fees + feedRent})`);
}

(async () => {
  await assertDevnet(conn);
  console.log(`pre-funded scratch proof on devnet: payer ${payer.publicKey.toBase58()} shard ${SHARD}`);
  await round("1 below-rent", 1_000_000, true);
  await round("2 above-rent", 3_000_000, false);
  console.log(`\nPREFUND PROOF: ${pass} pass / ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("ERR", maskPythSecrets(mask(String((e as Error)?.stack ?? e))).slice(0, 800)); process.exit(1); });
