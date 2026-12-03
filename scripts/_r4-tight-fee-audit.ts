/** READ-ONLY audit of what the keepers' fee payer ACTUALLY paid: every transaction the oracle key signed as fee payer
 *  since SINCE (unix seconds) is read back from the chain (getSignaturesForAddress + getTransaction) and its meta.fee
 *  summed, split by what the transaction did (AMM feed write / Pyth post / adapter crank, failed or not). Compared with
 *  the keepers' shared budget ledger (BUDGET_DIR/spend-*.json) for the same period, and projected to a day.
 *  Env via scripts/lean-r4-eth-devnet-run.sh (or SOLANA_RPC_URL + LEAN_MANIFEST + ORACLE_PUBKEY for a read-only mainnet
 *  check); SINCE (required), UNTIL (default now), BUDGET_DIR (default $OUT_DIR/budget-soak), SOL_USD (71). */
import { errText } from "../src/lean/mask.js";
import { PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { mask, makeConn, readManifest, loadKp, sleep } from "./_r4-eth-lib.js";

const conn = makeConn(process.env.SOLANA_RPC_URL!);
const m = readManifest(process.env.LEAN_MANIFEST!);
const payer = process.env.ORACLE_PUBKEY ? new PublicKey(process.env.ORACLE_PUBKEY) : loadKp(process.env.ORACLE_KEYPAIR!).publicKey;
const SINCE = Number(process.env.SINCE), UNTIL = Number(process.env.UNTIL ?? Math.floor(Date.now() / 1000));
const SOL_USD = Number(process.env.SOL_USD ?? 71);
const FEEDP = String(m.feedProgram), ADAPTER = String(m.oracleAdapter);
(async () => {
  if (!Number.isFinite(SINCE)) throw new Error("set SINCE (unix seconds)");
  const sigs: { signature: string; blockTime: number; err: unknown }[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await conn.getSignaturesForAddress(payer, { before, limit: 1000 }, "confirmed");
    if (!page.length) break;
    for (const s of page) if ((s.blockTime ?? 0) >= SINCE && (s.blockTime ?? 0) <= UNTIL) sigs.push({ signature: s.signature, blockTime: s.blockTime ?? 0, err: s.err });
    before = page[page.length - 1].signature;
    if ((page[page.length - 1].blockTime ?? 0) < SINCE) break;
  }
  const by: Record<string, { n: number; fee: number; failed: number }> = {};
  let total = 0, n = 0, notPayer = 0, missing = 0;
  const queue = [...sigs];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (;;) {
      const s = queue.pop();
      if (!s) return;
      let tx = null;
      for (let i = 0; i < 4 && !tx; i++) { tx = await conn.getTransaction(s.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null); if (!tx) await sleep(400); }
      if (!tx?.meta) { missing++; continue; }
      const keys = tx.transaction.message.getAccountKeys().staticAccountKeys.map((k) => k.toBase58());
      if (keys[0] !== payer.toBase58()) { notPayer++; continue; }
      const kind = keys.includes(ADAPTER) ? "mark push tx 2 (update_price_feed + adapter crank + feed write)" : keys.includes(FEEDP) ? "AMM feed write" : "mark push tx 1 (Pyth post: encoded VAA)";
      const b = (by[kind] ??= { n: 0, fee: 0, failed: 0 });
      b.n++; b.fee += tx.meta.fee; if (tx.meta.err) b.failed++;
      total += tx.meta.fee; n++;
    }
  }));
  const span = (UNTIL - SINCE) / 86_400;
  console.log(`fee payer ${payer.toBase58()}: ${n} transactions paid between ${new Date(SINCE * 1000).toISOString()} and ${new Date(UNTIL * 1000).toISOString()} (${((UNTIL - SINCE) / 60).toFixed(1)} min); ${notPayer} signed but not paid by it, ${missing} unreadable`);
  for (const [k, v] of Object.entries(by)) console.log(`  ${k}: ${v.n} txs (${v.failed} failed on-chain), ${v.fee} lamports (${Math.round(v.fee / v.n)}/tx) = ${(v.n / span).toFixed(0)} txs/day, ${(v.fee / span / 1e9).toFixed(5)} SOL/day`);
  console.log(`  MEASURED from meta.fee: ${total} lamports = ${(total / 1e9).toFixed(6)} SOL in ${((UNTIL - SINCE) / 60).toFixed(1)} min -> ${(total / span / 1e9).toFixed(5)} SOL/day = $${((total / span / 1e9) * SOL_USD).toFixed(2)}/day at $${SOL_USD}/SOL`);
  const dir = process.env.BUDGET_DIR ?? `${process.env.OUT_DIR}/budget-soak`;
  let ledger = 0;
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!/^spend-.*\.json$/.test(f)) continue;
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      let own = 0;
      for (const [k, v] of Object.entries(j.minutes as Record<string, number>)) if (Number(k) >= Math.floor(SINCE / 60) && Number(k) <= Math.floor(UNTIL / 60)) own += v;
      ledger += own;
      console.log(`  ledger ${f}: ${own} lamports, ${j.totals.txs} txs ${JSON.stringify(Object.fromEntries(Object.entries(j.totals.byKind as Record<string, { txs: number; lamports: number }>).map(([k, v]) => [k, `${v.txs}tx/${v.lamports}`])))}`);
    }
    console.log(`  keepers' shared ledger for the same period: ${ledger} lamports -> ${ledger === total ? "EXACTLY the on-chain fees" : `differs from the on-chain fees by ${ledger - total} lamports`}`);
  } catch (e) { console.log(`  (no ledger in ${dir}: ${errText(e).slice(0, 80)})`); }
  console.log(`  fee payer balance now ${((await conn.getBalance(payer, "confirmed")) / 1e9).toFixed(6)} SOL`);
})().catch((e) => { console.error("ERR", mask(String((e as Error)?.message ?? e)).slice(0, 400)); process.exit(1); });
