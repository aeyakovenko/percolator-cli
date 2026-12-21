/** DEVNET ONLY. Delta run on fresh program ids (new2 / ctl2), for two w4 vectors that did not reach their branch:
 *    T   Op 0 wrong token / system program, single fault: w4 Z9 / Z10 swapped System and Token into each other's slot, so slots 4
 *        and 5 held the SAME key and both cores stopped at 109. Here each slot gets a third program (Memo, Token-2022) or a
 *        non-executable key, one fault at a time, then the same fresh dex accepts.
 *    H   Op 4 at dt = 1 (half clamp): a baseline update, then (after a short delay, without waiting for its confirmation) an update
 *        at mark + half-clamp (+ 1). Every attempt is classified by the dt it LANDED at (B's slot - the baseline's slot): dt 1 is
 *        the branch under test (exact half -> OK, half + 1 -> 104), dt 0 -> 126, dt >= 2 -> OK. Capped at 24 attempts per kind.
 *    Accepts carry a normalized account sha (keys masked) so new vs ctl compares the bytes, not just the outcome. */
import { Keypair, PublicKey, SystemProgram, LAMPORTS_PER_SOL, Transaction, ComputeBudgetProgram } from "@solana/web3.js";
import { createMint, createAccount, mintTo, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import * as crypto from "crypto";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { LABEL, P, funder, O, conn, E6, rowsFor, sendTx, acct, sleep, outcome, name, m, raw, createIx } from "./_h.js";

const { row, info, notRun, attempt, say, st } = rowsFor("delta");
const SYS = SystemProgram.programId, MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex").slice(0, 16);
(async () => {
  await L.assertCluster(conn, "devnet");
  say(`DELTA ${LABEL}: core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const fTok = await createAccount(conn, funder, mint, O, Keypair.generate(), { commitment: "confirmed" });
  await mintTo(conn, funder, mint, fTok, funder, 10_000n * E6, [], { commitment: "confirmed" });
  const admin = Keypair.generate(), orc = Keypair.generate();
  await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: admin.publicKey, lamports: 20_000_000 })]);
  // ---------------------------------------------------------------- T: Op 0 token / system program, single fault
  const dk = Keypair.generate(), D = dk.publicKey; await sendTx(conn, funder, [await createIx(dk, L.DEX_SIZE)], [dk]);
  const [vault, bump] = L.deriveDexVault(P, D);
  const op0 = (tp: PublicKey, sp: PublicKey) => { const d = Buffer.alloc(12); d.writeUInt8(0, 0); d.writeUInt8(bump, 1); d.writeUInt8(6, 2); d.writeUInt8(0, 3); d.writeBigUInt64LE(2_039_280n, 4);
    return raw([m(D, true), m(admin.publicKey, true, true), m(mint, false), m(vault, true), m(tp, false), m(sp, false)], d); };
  const rnd = Keypair.generate().publicKey;
  await attempt("T1.tp-memo", "Op 0 token program = Memo (system program correct)", "*", [op0(MEMO, SYS)], [admin]);
  await attempt("T2.tp-t22-classic", "Op 0 token program = Token-2022 with a CLASSIC mint", "*", [op0(TOKEN_2022_PROGRAM_ID, SYS)], [admin]);
  await attempt("T3.tp-random", "Op 0 token program = a non-executable random key", "*", [op0(rnd, SYS)], [admin]);
  await attempt("T4.sp-memo", "Op 0 system program = Memo (token program correct)", "*", [op0(TOKEN_PROGRAM_ID, MEMO)], [admin]);
  await attempt("T5.sp-t22", "Op 0 system program = Token-2022", "*", [op0(TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID)], [admin]);
  await attempt("T6.sp-random", "Op 0 system program = a non-executable random key", "*", [op0(TOKEN_PROGRAM_ID, rnd)], [admin]);
  await attempt("T7.both-memo-sys", "MULTI-FAULT: token program = Memo AND system program = Token", "*", [op0(MEMO, TOKEN_PROGRAM_ID)], [admin]);
  await attempt("T8.accept", "Op 0 on the same dex, all valid", "OK", [op0(TOKEN_PROGRAM_ID, SYS)], [admin]);
  { const b = Buffer.from((await acct(conn, D))!); b.fill(0, 5, 6); b.fill(0, 8, 72); info("T8.norm", `dex bytes (bump / mint / vault masked) sha ${sha(b)}`); }
  // ---------------------------------------------------------------- H: Op 4 at dt = 1
  const V: L.VaultAccounts = { dex: D, mint, vault };
  const mk = Keypair.generate(), MK = mk.publicKey;
  await sendTx(conn, funder, [await createIx(mk, L.MARKET_SIZE), L.createMarket(P, { dex: D, market: MK, mint, oracleAuth: orc.publicKey,
    params: { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 0n, maxMoveBps: 40n, maxOi: 1_000_000n * E6, maxStaleness: 3000n, minMm: E6 } })], [mk]);
  const us = [Keypair.generate(), Keypair.generate()], pf: PublicKey[] = [];
  for (const u of us) { const k = Keypair.generate(); await sendTx(conn, funder, [await createIx(k, L.PORTFOLIO_SIZE), L.initPortfolio(P, { dex: D, portfolio: k.publicKey, owner: u.publicKey }), L.depositCollateral(P, V, { portfolio: k.publicKey, depositor: O, sourceToken: fTok, amount: 200n * E6 })], [k, u]); pf.push(k.publicKey); }
  await sendTx(conn, funder, [L.trade(P, { dex: D, market: MK, longPortfolio: pf[0], longOwner: us[0].publicKey, shortPortfolio: pf[1], shortOwner: us[1].publicKey, mode: 0, qty: 2n * E6 })], us);
  const mkt = async () => L.parseMarket((await acct(conn, MK))!);
  async function signed(ixs: any[], signers: Keypair[], bh: string) { const tx = new Transaction({ feePayer: O, recentBlockhash: bh }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), ...ixs); tx.sign(funder, ...signers); return tx.serialize(); }
  async function landed(sig: string) { for (let i = 0; i < 40; i++) { const t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null); if (t?.meta) return { slot: BigInt(t.slot), err: t.meta.err ? JSON.stringify(t.meta.err) : null }; await sleep(500); } return null; }
  const got: Record<string, Record<string, number>> = { exact: {}, plus1: {} };
  let hit = { exact: false, plus1: false };
  for (let i = 0; i < 48 && !(hit.exact && hit.plus1); i++) {
    const kind: "exact" | "plus1" = !hit.exact && (hit.plus1 || i % 2 === 0) ? "exact" : "plus1";
    const m0 = await mkt();
    const bh = (await conn.getLatestBlockhash("confirmed")).blockhash;
    const a = await signed([L.updateOracle(P, { market: MK, oracleAuth: orc.publicKey, price: m0.markPrice - 1n - BigInt(i) })], [orc], bh);
    const sa = await conn.sendRawTransaction(a, { skipPreflight: true, maxRetries: 3 });
    await sleep(330 + (i % 4) * 40);
    const base = m0.markPrice - 1n - BigInt(i), half = (base * (m0.maxMoveBps >> 1n)) / 10_000n, px = base + half + (kind === "plus1" ? 1n : 0n);
    const b = await signed([L.updateOracle(P, { market: MK, oracleAuth: orc.publicKey, price: px })], [orc], bh);
    const sb = await conn.sendRawTransaction(b, { skipPreflight: true, maxRetries: 3 });
    const la = await landed(sa), lb = await landed(sb);
    if (!la || !lb || la.err) { info(`H.${i}`, `round ${i} ${kind}: baseline ${la ? (la.err ?? "OK") : "not found"}; skipped`); continue; }
    const dt = lb.slot - la.slot, tag = outcome(lb.err).tag, key = dt >= 2n ? "dt2+" : `dt${dt}`;
    got[kind][`${key}:${tag}`] = (got[kind][`${key}:${tag}`] ?? 0) + 1;
    if (dt === 1n) { hit[kind] = true;
      row(`H.${kind}.dt1`, kind === "exact" ? tag === "OK" : tag === "Custom:104", `Op 4 at dt 1: mark + half clamp${kind === "plus1" ? " + 1" : ""} (half = ${half})`, kind === "exact" ? "OK" : "Custom:104 oracleClamp", `${name(tag)} (round ${i})`, sb, { tag });
      if (kind === "exact" && tag === "OK") { const b2 = Buffer.from((await acct(conn, MK))!); b2.fill(0, 16, 80); b2.fill(0, 88, 96); info("H.exact.norm", `market bytes after the dt-1 update (keys / slot masked) sha ${sha(b2)}`); } }
    await sleep(900);
  }
  info("H.tally", `landed outcomes by dt: exact ${JSON.stringify(got.exact)}; plus1 ${JSON.stringify(got.plus1)}`);
  if (!hit.exact) notRun("H.exact.dt1", "no exact-half update landed at dt 1 within the attempt cap");
  if (!hit.plus1) notRun("H.plus1.dt1", "no half + 1 update landed at dt 1 within the attempt cap");
  fs.writeFileSync(`${process.env.SMOKE_OUT}/bed-delta-${LABEL}.json`, JSON.stringify({ core: P.toBase58(), dex: D.toBase58(), market: MK.toBase58() }, null, 1) + "\n");
  say(`DONE ${LABEL}: ${st.pass} pass, ${st.fail} fail, ${st.notrun} not run; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(st.fail ? 1 : 0);
})().catch((e) => { console.error(`FATAL ${L.maskSecrets(String(e?.stack ?? e))}`); process.exit(2); });
