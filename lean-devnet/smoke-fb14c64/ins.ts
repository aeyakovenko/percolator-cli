/** DEVNET ONLY. smoke-fb14c64 group B: InsuranceModule Op 2 Withdraw by instruction LENGTH (#266, REVIEW-e7cbed2 (2)).
 *  NEW = insurance f452cbdc on core 69f85b93; CONTROL = insurance c4d66534 on core d43c661b (run.sh SMOKE_INS / SMOKE_CORE).
 *  Bed = code-risks-85709e4/lead3.ts on fresh keys: one market whose insuranceAuth = the module pool PDA (cooldown 0, delay 0),
 *  alice deposits $10. Every vector burns the SAME small fixed share count (shares / 20) so all OK vectors of either side fit;
 *  the 'min = payout' value is recomputed from chain (floor(burn * I / totalShares)) right before each tx.
 *  Data: [2, burn u64] then a tail. 8 B = op + 7 burn bytes. 10 / 16 B = burn + 1 / 7 tail bytes (00 or FF).
 *  17 B = burn + min u64. 18 B = 17 B + one 00 byte (the lead3 W2 repro). 25 / 32 B = 17 B + 8 / 15 bytes of 0xAB.
 *  Expect (REVIEW-e7cbed2): ctl reads min only at exactly 17 B (10..16 and >= 18 B pay with floor 0 = #266); new rejects 10..16 B
 *  with InvalidInstructionData and enforces min (515) at every length >= 17; 9 B OK on both; 8 B InvalidInstructionData on both.
 *  Every row: pool / receipt / market / dex bytes + vault / alice token balances before and after. Reject -> nothing moved.
 *  OK -> alice +payout, vault -payout, market insurance -payout, receipt and pool shares -burn (exact).
 *  End: withdraw the rest (9 B) and CloseReceipt (rent back). Env as run.sh (SMOKE_INS, SMOKE_ISHA, SMOKE_ILEN). */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { createMint, createAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { insInitPool, insDeposit, insWithdraw, insCloseReceipt, deriveInsPool, insWithdrawPayout, InsPoolOff, InsRecOff, MODULE_INS_RECEIPT_SIZE } from "../../src/lean/insurance-module.js";
import { LABEL, P, funder, O, conn, E6, isNew, rowsFor, sendTx, acct, diff, bal } from "./_h.js";

const INSM = new PublicKey(process.env.SMOKE_INS!);
const { row, info, attempt, say, st } = rowsFor("ins");
const IID = "InvalidInstructionData";

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`INS ${LABEL}: core ${P.toBase58()} ins ${INSM.toBase58()} (local ELF ${process.env.SMOKE_ILEN} B sha ${process.env.SMOKE_ISHA?.slice(0, 16)}) funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  { const pi = await conn.getAccountInfo(INSM, "confirmed"); const pd = new PublicKey(pi!.data.subarray(4, 36)); const d = (await conn.getAccountInfo(pd, "confirmed"))!.data;
    const elf = d.subarray(45, 45 + Number(process.env.SMOKE_ILEN)); const h = (await import("crypto")).createHash("sha256").update(elf).digest("hex");
    row("I0.code", h === process.env.SMOKE_ISHA, "on-chain insurance programdata == the local ELF", process.env.SMOKE_ISHA!.slice(0, 16), h.slice(0, 16)); }
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const alice = Keypair.generate(), orc = Keypair.generate(), bufK = Keypair.generate();
  await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: alice.publicKey, lamports: 20_000_000 })]);
  const aTok = await createAccount(conn, funder, mint, alice.publicKey, Keypair.generate(), { commitment: "confirmed" });
  await mintTo(conn, funder, mint, aTok, funder, 100n * E6, [], { commitment: "confirmed" });
  const dk = Keypair.generate();
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: dk.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }),
    L.initDex(P, { dex: dk.publicKey, admin: O, mint, decimals: 6 })], [dk]);
  const DEX = dk.publicKey, VA: L.VaultAccounts = { dex: DEX, mint, vault: L.deriveDexVault(P, DEX)[0] };
  const mk = Keypair.generate(), MK = mk.publicKey, [POOL] = deriveInsPool(INSM, MK, 0n, 0n, 0);
  const params: L.MarketParams = { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 0n, maxMoveBps: 30n, maxOi: 1_000_000n * E6, maxStaleness: 150n, minMm: E6,
    insuranceAuth: POOL, bufferAuth: bufK.publicKey, maxFrontBps: 5000n };
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: MK, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
    L.createMarket(P, { dex: DEX, market: MK, mint, oracleAuth: orc.publicKey, params })], [mk]);
  info("B.pool", `init pool ${POOL.toBase58()}: ${await sendTx(conn, funder, [insInitPool(INSM, { payer: O, market: MK, dex: DEX, quoteMint: mint, percolatorProgram: P, cooldownSlots: 0n })])}`);
  const base = { market: MK, owner: alice.publicKey, percolatorProgram: P, poolCooldownSlots: 0n };
  const rk = Keypair.generate(), RC = rk.publicKey;
  info("B.deposit", `alice deposits $10: ${await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: RC, lamports: await conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM }),
    insDeposit(INSM, VA, { ...base, receipt: RC, sourceToken: aTok, amount: 10n * E6, receiptSigner: true })], [rk, alice])}`);
  fs.writeFileSync(`${process.env.SMOKE_OUT}/bed-ins-${LABEL}.json`, JSON.stringify({ core: INSM.toBase58(), alt: P.toBase58(), dex: DEX.toBase58(), market: MK.toBase58(), pool: POOL.toBase58(), receipt: RC.toBase58() }, null, 1) + "\n");

  const shares0 = (await acct(conn, RC))!.readBigUInt64LE(InsRecOff.shares), BURN = shares0 / 20n;
  info("B.shares", `receipt shares ${shares0}; fixed burn per vector ${BURN}`);
  const snap = async () => ({ pool: (await acct(conn, POOL))!, rec: (await acct(conn, RC))!, mkt: (await acct(conn, MK))!, dex: (await acct(conn, DEX))!, vault: await bal(VA.vault), alice: await bal(aTok) });
  const predict = (s: Awaited<ReturnType<typeof snap>>) => insWithdrawPayout(BURN, L.parseMarket(s.mkt).insurance, s.pool.readBigUInt64LE(InsPoolOff.totalShares));
  const tmpl = insWithdraw(INSM, VA, { ...base, receipt: RC, destToken: aTok, burnShares: BURN });   // 9 B; we rebuild the data per vector
  const le8 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v, 0); return b; };
  const head = () => Buffer.concat([Buffer.from([2]), le8(BURN)]);
  type V = { id: string; what: string; data: (pay: bigint) => Buffer; expect: { new: string; ctl: string } };
  const HUGE = 1n << 63n;
  const min17 = (pay: bigint, mode: "huge" | "p1" | "met") => (mode === "huge" ? HUGE : mode === "p1" ? pay + 1n : pay);
  const V: V[] = [
    { id: "L8", what: "8 B: [2] + 7 bytes of burn (truncated)", data: () => head().subarray(0, 8), expect: { new: IID, ctl: IID } },
    { id: "L9", what: "9 B: [2, burn] (no minPayout)", data: () => head(), expect: { new: "OK", ctl: "OK" } },
    { id: "L10.00", what: "10 B: burn + 1 byte 00", data: () => Buffer.concat([head(), Buffer.alloc(1, 0)]), expect: { new: IID, ctl: "OK" } },
    { id: "L16.00", what: "16 B: burn + 7 bytes 00", data: () => Buffer.concat([head(), Buffer.alloc(7, 0)]), expect: { new: IID, ctl: "OK" } },
    { id: "L16.FF", what: "16 B: burn + 7 bytes FF", data: () => Buffer.concat([head(), Buffer.alloc(7, 0xff)]), expect: { new: IID, ctl: "OK" } },
  ];
  for (const [len, tail] of [[17, Buffer.alloc(0)], [18, Buffer.alloc(1, 0)], [25, Buffer.alloc(8, 0xab)], [32, Buffer.alloc(15, 0xab)]] as const)
    for (const mode of ["huge", "p1", "met"] as const) {
      const bug = len !== 17 && mode !== "met";
      V.push({ id: `L${len}.${mode === "huge" ? "min2^63" : mode === "p1" ? "minPay+1" : "minPay"}`, what: `${len} B: burn + minPayout ${mode === "huge" ? "2^63" : mode === "p1" ? "payout + 1 (not met)" : "= payout (met)"}${len > 17 ? ` + ${tail.length} tail bytes ${tail[0] === 0 ? "00" : "AB"}` : ""}`,
        data: (pay) => Buffer.concat([head(), le8(min17(pay, mode)), tail]), expect: mode === "met" ? { new: "OK", ctl: "OK" } : { new: "Custom:515", ctl: bug ? "OK" : "Custom:515" } });
    }
  for (const v of V) {
    const s0 = await snap(), pay = predict(s0), d = v.data(pay);
    if (d.length !== Number(v.id.slice(1).split(".")[0])) throw new Error(`${v.id}: built ${d.length} B`);
    const ix = new TransactionInstruction({ programId: INSM, keys: tmpl.keys, data: d });
    const r = await attempt(v.id, `${v.what} [payout now ${pay}]`, v.expect, [ix], [alice]);
    const s1 = await snap();
    const moved = { pool: diff(s0.pool, s1.pool), rec: diff(s0.rec, s1.rec), mkt: diff(s0.mkt, s1.mkt), dex: diff(s0.dex, s1.dex), vault: s1.vault - s0.vault, alice: s1.alice - s0.alice };
    const mv = `pool ${moved.pool} rec ${moved.rec} mkt ${moved.mkt} dex ${moved.dex} vault ${moved.vault} alice ${moved.alice}`;
    if (r.tag === "OK") {
      const ok = s1.alice - s0.alice === pay && s0.vault - s1.vault === pay && L.parseMarket(s0.mkt).insurance - L.parseMarket(s1.mkt).insurance === pay
        && s0.rec.readBigUInt64LE(InsRecOff.shares) - s1.rec.readBigUInt64LE(InsRecOff.shares) === BURN && s0.pool.readBigUInt64LE(InsPoolOff.totalShares) - s1.pool.readBigUInt64LE(InsPoolOff.totalShares) === BURN;
      const minRead = d.length >= 17 ? d.readBigUInt64LE(9) : 0n;
      row(`${v.id}.paid`, ok, `paid exactly the prediction; minPayout field ${d.length >= 17 ? minRead : "(none)"} ${d.length >= 17 && pay < minRead ? "> payout: FLOOR IGNORED (#266)" : ""}`, `alice +${pay}, shares -${BURN}`, mv, undefined, { paid: (s1.alice - s0.alice).toString(), floorIgnored: d.length >= 17 && pay < minRead });
    } else {
      const still = moved.pool === "none" && moved.rec === "none" && moved.mkt === "none" && moved.dex === "none" && moved.vault === 0n && moved.alice === 0n;
      row(`${v.id}.frame`, still, "rejected: no write (pool / receipt / market / dex bytes, vault, alice)", "nothing moved", mv);
    }
  }
  // wind down the receipt: withdraw the rest (9 B, no floor) and close it (rent back to alice -> swept to the funder)
  { const left = (await acct(conn, RC))!.readBigUInt64LE(InsRecOff.shares);
    if (left > 0n) info("Z.withdraw-rest", `withdraw ${left} shares: ${await sendTx(conn, funder, [insWithdraw(INSM, VA, { ...base, receipt: RC, destToken: aTok, burnShares: left })], [alice])}`);
    info("Z.close-receipt", `CloseReceipt: ${await sendTx(conn, funder, [insCloseReceipt(INSM, { receipt: RC, owner: alice.publicKey })], [alice])}`);
    const lam = await conn.getBalance(alice.publicKey, "confirmed");
    if (lam > 0) info("Z.sweep-alice", `alice ${lam} lamports -> funder: ${await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: alice.publicKey, toPubkey: O, lamports: lam })], [alice])}`);
    const m = L.parseMarket((await acct(conn, MK))!);
    info("Z.stranded", `left on chain: market insurance ${m.insurance} (the pool's dead shares), pool ${POOL.toBase58().slice(0, 8)} / market / dex rent (Op 19 needs empty buckets)`); }
  say(`DONE ${LABEL}: ${st.pass} pass, ${st.fail} fail; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(st.fail ? 1 : 0);
})().catch((e) => { console.error(`FATAL ${L.maskSecrets(String(e?.stack ?? e))}`); process.exit(2); });
