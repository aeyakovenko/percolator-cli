/** DEVNET ONLY test tool for the 2026-12-09 mainnet Pyth-post failures (see READ-YOUR-WRITES in src/lean/pyth-keeper.ts).
 *
 *  A post is 2 transactions: tx 1 [create + init + write + verify_encoded_vaa_v1], tx 2 [update_price_feed + close].
 *  The keeper used to send tx 2 with the RPC's own preflight as soon as getSignatureStatuses reported tx 1 confirmed:
 *  a pool node that had not processed tx 1's slot yet simulated tx 2 without tx 1.
 *
 *   part A  the two error codes with their COMPLETE logs, deterministically (simulation only):
 *             tx 2 against NO scratch account            -> receiver 6013 WrongVaaOwner       (0x177d)
 *             tx 2 of update B against the scratch of A  -> receiver 6002 InvalidPriceUpdate  (0x1772)
 *   part B  the race, ROUNDS times with real transactions: after tx 1 is reported confirmed in slot S
 *             old   simulateTransaction(tx 2)                     = what the RPC preflight did
 *             new   simulateTransaction(tx 2, minContextSlot = S), -32016 retried every 120 ms
 *           then tx 2 is sent without preflight and must confirm (the scratch rent comes back).
 *
 *  Own scratch seed ("race-<feed12>") and shard (PYTH_SHARD, default 9: the devnet test shard), nothing of a keeper is
 *  touched. Usage: OUT_DIR=<any dir> ROUNDS=20 scripts/lean-r4-eth-devnet-run.sh scripts/_lean-pyth-race-devnet.ts */
import { ComputeBudgetProgram, Transaction, VersionedTransaction, type Connection, type Keypair, type TransactionInstruction } from "@solana/web3.js";
import * as fs from "fs";
import { PYTH_FEED_IDS, ENCODED_VAA_HEADER, assertDevnet, classifyPythScratch, encodedVaaAddress, fetchHermesLatest, pythPostGroups, wormholeCloseEncodedVaa, maskPythSecrets } from "../src/lean/index.js";
import { isMinContextSlotError } from "../src/lean/pyth-keeper.js";
import { HOME, loadKp, makeConn } from "./_r4-eth-lib.js";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let nonce = Math.floor(Math.random() * 1000);
async function build(conn: Connection, payer: Keypair, ixs: TransactionInstruction[], cu: number): Promise<Buffer> {
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  nonce = (nonce + 1) % 1000;
  const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu + nonce }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 2000 }), ...ixs);
  tx.sign(payer);
  return tx.serialize();
}
/** send without preflight, poll like the keeper (300 ms): the slot the transaction was confirmed in */
async function sendAndConfirm(conn: Connection, raw: Buffer): Promise<number> {
  const sig = await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }), t0 = Date.now();
  let last = Date.now();
  while (Date.now() - t0 < 30_000) {
    await sleep(300);
    const st = (await conn.getSignatureStatuses([sig]).catch(() => null))?.value[0];
    if (st?.err) throw new Error(`transaction failed on chain: ${JSON.stringify(st.err)} (${sig.slice(0, 12)}…)`);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return st.slot;
    if (Date.now() - last > 2_000) { last = Date.now(); await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => undefined); }
  }
  throw new Error(`transaction ${sig.slice(0, 12)}… not confirmed`);
}
const simulate = (conn: Connection, raw: Buffer, minContextSlot?: number) =>
  conn.simulateTransaction(VersionedTransaction.deserialize(raw), { commitment: "confirmed", sigVerify: true, ...(minContextSlot ? { minContextSlot } : {}) });

(async () => {
  if (!process.env.SOLANA_RPC_URL) throw new Error("set SOLANA_RPC_URL (use scripts/lean-r4-eth-devnet-run.sh)");
  const conn = makeConn(process.env.SOLANA_RPC_URL);
  await assertDevnet(conn);
  const sym = (process.env.LEAN_SYMBOL ?? "BTC").toUpperCase(), feedId = PYTH_FEED_IDS[sym], shardId = Number(process.env.PYTH_SHARD ?? 9), rounds = Number(process.env.ROUNDS ?? 20);
  const payer = loadKp(process.env.FUNDER_KEYPAIR ?? `${HOME}/.config/solana/id.json`);
  const seed = `race-${feedId.slice(0, 12)}`, scratch = await encodedVaaAddress(payer.publicKey, seed);
  const apiKey = (() => { try { return fs.readFileSync(`${HOME}/.pyth`, "utf8").replace(/\s/g, "") || undefined; } catch { return undefined; } })();
  const hermes = () => fetchHermesLatest([feedId], { apiKey, timeoutMs: 8_000 });
  const plan = async (update: Awaited<ReturnType<typeof hermes>>["update"], stranded: boolean) =>
    pythPostGroups({ payer: payer.publicKey, update, feeds: [feedId], shardId, seed, scratchState: { kind: stranded ? "stranded" : "empty" }, rentLamports: await conn.getMinimumBalanceForRentExemption(ENCODED_VAA_HEADER + update.vaa.length) });
  const close = async () => { await sendAndConfirm(conn, await build(conn, payer, [wormholeCloseEncodedVaa({ writeAuthority: payer.publicKey, encodedVaa: scratch })], 30_000)); };
  if (classifyPythScratch(await conn.getAccountInfo(scratch, "confirmed")).kind === "stranded") { await close(); console.log("closed a scratch account left by an earlier run"); await sleep(2_000); }
  const bal0 = await conn.getBalance(payer.publicKey, "confirmed");
  console.log(`payer ${payer.publicKey.toBase58()} scratch ${scratch.toBase58()} (seed ${seed}) shard ${shardId} feed ${sym}`);

  // ---- part A
  const a = await hermes(), ga = await plan(a.update, false);
  if (ga.groups.length !== 2) throw new Error(`expected 2 transactions, got ${ga.groups.length}`);
  const show = (title: string, r: Awaited<ReturnType<typeof simulate>>) => console.log(`\n=== ${title}: ${JSON.stringify(r.value.err)} (simulated at slot ${r.context.slot})\n${(r.value.logs ?? []).join("\n")}`);
  show("A1 tx 2 without tx 1 (no scratch account)", await simulate(conn, await build(conn, payer, ga.groups[1], ga.computeUnits)));
  const sA = await sendAndConfirm(conn, await build(conn, payer, ga.groups[0], ga.computeUnits));
  let b = await hermes();
  for (let i = 0; i < 20 && b.update.updates[0].publishTime <= a.update.updates[0].publishTime; i++) { await sleep(700); b = await hermes(); }
  const gb = await plan(b.update, true);
  show(`A2 tx 2 of a NEWER update (publish +${b.update.updates[0].publishTime - a.update.updates[0].publishTime}s) against the verified scratch of the older one (slot ${sA})`, await simulate(conn, await build(conn, payer, gb.groups[1], gb.computeUnits), sA));
  await close();

  // ---- part B
  const tally = { rounds: 0, oldFail: 0, oldCodes: {} as Record<string, number>, newFail: 0, newBehind: 0, newRoundsWaited: 0, newWaitMsMax: 0, tx2Landed: 0 };
  for (let i = 0; i < rounds; i++) {
    await sleep(1_500);
    const h = await hermes(), g = await plan(h.update, false);
    const s1 = await sendAndConfirm(conn, await build(conn, payer, g.groups[0], g.computeUnits));
    const raw2 = await build(conn, payer, g.groups[1], g.computeUnits);
    // old and new at the same instant, right after "confirmed" (the keeper's timing: one getLatestBlockhash in between)
    const t0 = Date.now();
    const [old, neu] = await Promise.all([
      simulate(conn, raw2),
      (async () => { let behind = 0; for (;;) { try { return { r: await simulate(conn, raw2, s1), behind, ms: Date.now() - t0 }; } catch (e) { if (!isMinContextSlotError(e) || Date.now() - t0 > 5_000) throw e; behind++; await sleep(120); } } })(),
    ]);
    tally.rounds++;
    if (old.value.err) { tally.oldFail++; const k = JSON.stringify(old.value.err); tally.oldCodes[k] = (tally.oldCodes[k] ?? 0) + 1; }
    if (neu.r.value.err) tally.newFail++;
    if (neu.behind) { tally.newRoundsWaited++; tally.newBehind += neu.behind; tally.newWaitMsMax = Math.max(tally.newWaitMsMax, neu.ms); }
    const s2 = await sendAndConfirm(conn, raw2); tally.tx2Landed++;
    console.log(`round ${i + 1}: tx 1 slot ${s1}; old preflight ${old.value.err ? `FAILED ${JSON.stringify(old.value.err)} at slot ${old.context.slot} (${s1 - old.context.slot} behind tx 1)` : `ok at slot ${old.context.slot}`}; ` +
      `new preflight ${neu.r.value.err ? `FAILED ${JSON.stringify(neu.r.value.err)}` : "ok"} at slot ${neu.r.context.slot} after ${neu.behind} x -32016 (${neu.ms} ms); tx 2 confirmed in slot ${s2}`);
  }
  await sleep(2_000);
  const left = classifyPythScratch(await conn.getAccountInfo(scratch, "confirmed")).kind;
  console.log(`\nRESULT ${JSON.stringify(tally)}; scratch after the run: ${left}; payer spent ${(bal0 - (await conn.getBalance(payer.publicKey, "confirmed"))) / 1e9} SOL`);
  process.exit(tally.newFail === 0 && tally.tx2Landed === rounds && left === "empty" ? 0 : 1);
})().catch((e) => { console.error("ERR", maskPythSecrets(String((e as Error)?.message ?? e)).slice(0, 600)); process.exit(1); });
