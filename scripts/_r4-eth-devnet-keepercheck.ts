/** DEVNET check after running the quote keeper (`LEAN_SYMBOL=<sym> … _lean-quote-keeper.ts --live`) on the rehearsal
 *  state: the latest transaction that wrote the market's AMM feed must be a keeper push that carries UpdateOracle AND
 *  the feed write in the SAME transaction, the feed must sit inside the band around the mark, and the compute it used
 *  must be well inside the keeper's budget. Env via scripts/lean-r4-eth-devnet-run.sh; LEAN_SYMBOL (default BTC). */
import { PublicKey } from "@solana/web3.js";
import { parseMarket, oracleAmmFeedBandBps, PUSH_CU_LIMIT, EXTRA_IX_CU_LIMIT, BPS_DEN, IX } from "../src/lean/index.js";
import { makeConn, readManifest, acct, U, Checks, mask } from "./_r4-eth-lib.js";

const conn = makeConn(process.env.SOLANA_RPC_URL!);
const m = readManifest(process.env.LEAN_MANIFEST!);
const sym = (process.env.LEAN_SYMBOL ?? "BTC").toUpperCase();
const e = m.markets[sym];
const ck = new Checks();
(async () => {
  const feed = new PublicKey(e.ammFeed.account), mkt = new PublicKey(e.market), P = new PublicKey(m.percolator), FEEDP = new PublicKey(e.ammFeed.program);
  const sigs = await conn.getSignaturesForAddress(feed, { limit: 5 }, "confirmed");
  const tx = await conn.getTransaction(sigs[0].signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  const keys = tx!.transaction.message.getAccountKeys().staticAccountKeys;
  const ixs = tx!.transaction.message.compiledInstructions.map((i) => ({ prog: keys[i.programIdIndex], data: Buffer.from(i.data) }));
  const upd = ixs.findIndex((i) => i.prog.equals(P) && i.data[0] === IX.UpdateOracle), fw = ixs.findIndex((i) => i.prog.equals(FEEDP));
  const cu = tx!.meta!.computeUnitsConsumed ?? 0, limitIx = ixs.find((i) => i.prog.toBase58().startsWith("ComputeBudget"));
  const limit = limitIx ? limitIx.data.readUInt32LE(1) : 0;
  ck.ok(!tx!.meta!.err && upd >= 0 && fw > upd, `${sym}: latest feed write ${sigs[0].signature.slice(0, 16)}… is ONE transaction with UpdateOracle (ix ${upd}) + feed write (ix ${fw}), ${tx!.transaction.signatures.length} signature(s)`);
  ck.ok(limit >= PUSH_CU_LIMIT + EXTRA_IX_CU_LIMIT && cu * 2 < limit, `${sym}: push used ${cu} CU of its ${limit} CU limit (keeper budget ${PUSH_CU_LIMIT} + ${EXTRA_IX_CU_LIMIT} per extra ix)`);
  const mk = parseMarket((await acct(conn, mkt))!), fb = (await acct(conn, feed))!;
  const fp = fb.readBigUInt64LE(8), gap = fp > mk.markPrice ? fp - mk.markPrice : mk.markPrice - fp;
  const band = oracleAmmFeedBandBps(mk.maxMoveBps, BigInt(m.ammVault.minHalfSpreadBps));
  ck.ok(gap * BPS_DEN <= mk.markPrice * band, `${sym}: feed $${U(fp)} is within ${band} bps of the mark $${U(mk.markPrice)} (gap ${(Number(gap) / Number(mk.markPrice) * 1e4).toFixed(2)} bps); feed publishSlot ${fb.readBigUInt64LE(24)}, oracle slot ${mk.lastOracleSlot}`);
  ck.ok(fb.readBigUInt64LE(24) <= mk.lastOracleSlot && mk.lastOracleSlot - fb.readBigUInt64LE(24) < 150n, `${sym}: feed and mark were written together (feed publishSlot just before the oracle slot)`);
  console.log(`KEEPER CHECK ${sym}: ${ck.pass} ok, ${ck.fails.length} failed`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((err) => { console.error("ERR", mask(String(err)).slice(0, 300)); process.exit(1); });
