/** DEVNET ONLY. smoke-fb14c64 group C add-on (REVIEW-ae2be8a §1 (b), the #34 iff's NV case): Core Ops 9 WithdrawInsurance /
 *  25 WithdrawBuffer / 21 ClaimReward on a Token-2022 Dex, paying into 170 B Token-2022 ATAs (ImmutableOwner, read back from chain).
 *  Bed = payouts.ts's T22 bed + the t22.ts (smoke-e9019d9) ATA creation: a base Token-2022 mint (82 B, no extensions), market with
 *  wallet auths (insK / bufK / rewK), tradeFeeBps 10, insurance + buffer deposits, one fee trade to fill the reward pot.
 *  Per op: OK + exact books (market bucket word, Dex bucket + vaultBalance words only; vault -amt, dest +amt); a third party's
 *  170 B ATA; an ATA of ANOTHER Token-2022 mint (must refuse, compared). Conservation at the end. Same vectors on new and ctl. */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, LAMPORTS_PER_SOL, type AccountMeta } from "@solana/web3.js";
import { createMint, createAccount, mintTo, TOKEN_2022_PROGRAM_ID as T22, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { conservation, U } from "../../scripts/_lean-lib.js";
import { LABEL, P, funder, O, conn, E6, rowsFor, sendTx, sendNoPreflight, acct, sleep, outcome, name, m, bal } from "./_h.js";

const { row, info, attempt, say, st } = rowsFor("t22p");
const STALE = 30n;
const words = (a: Buffer, b: Buffer) => { const s = new Set<number>(); for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) s.add(i - (i % 8)); return [...s].sort((x, y) => x - y); };

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`T22P ${LABEL}: core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  const t22 = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" }, T22);
  const t22b = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" }, T22);
  const insK = Keypair.generate(), bufK = Keypair.generate(), rewK = Keypair.generate(), third = Keypair.generate(), alice = Keypair.generate(), bob = Keypair.generate(), orc = Keypair.generate();
  const tSrc = await createAccount(conn, funder, t22, O, Keypair.generate(), { commitment: "confirmed" }, T22);
  await mintTo(conn, funder, t22, tSrc, funder, 1000n * E6, [], { commitment: "confirmed" }, T22);
  const ata = (mk: PublicKey, owner: PublicKey) => getAssociatedTokenAddressSync(mk, owner, false, T22);
  const insA = ata(t22, insK.publicKey), bufA = ata(t22, bufK.publicKey), rewA = ata(t22, rewK.publicKey), thirdA = ata(t22, third.publicKey), otherA = ata(t22b, insK.publicKey);
  await sendTx(conn, funder, [insA, bufA, rewA, thirdA].map((a, i) => createAssociatedTokenAccountIdempotentInstruction(O, a, [insK, bufK, rewK, third][i].publicKey, t22, T22))
    .concat([createAssociatedTokenAccountIdempotentInstruction(O, otherA, insK.publicKey, t22b, T22)]));
  for (const [nm, a] of [["ins", insA], ["buf", bufA], ["rew", rewA], ["third", thirdA], ["otherMint", otherA]] as const) {
    const b = (await acct(conn, a))!; row(`A.${nm}`, b.length === 170 && b[108] === 1 && b[165] === 2, `${nm} ATA is a 170 B Token-2022 account (type byte 2 = Account, state 1)`, "170 B", `${b.length} B type ${b[165]} state ${b[108]}`);
  }
  const dk = Keypair.generate();
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: dk.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }),
    L.initDex(P, { dex: dk.publicKey, admin: O, mint: t22, decimals: 6, tokenProgram: T22, rentLamports: 2_100_000n })], [dk]);
  const DEX = dk.publicKey, VAULT = L.deriveDexVault(P, DEX)[0], VA: L.VaultAccounts = { dex: DEX, mint: t22, vault: VAULT, tokenProgram: T22 };
  const mk = Keypair.generate(), MK = mk.publicKey;
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: MK, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
    L.createMarket(P, { dex: DEX, market: MK, mint: t22, oracleAuth: orc.publicKey, params: { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 10n, maxMoveBps: 20n, maxOi: 1_000_000n * E6, maxStaleness: STALE, minMm: E6,
      insuranceAuth: insK.publicKey, bufferAuth: bufK.publicKey, rewardRecipient: rewK.publicKey } })], [mk]);
  const pfl = async (owner: Keypair) => { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
      L.initPortfolio(P, { dex: DEX, portfolio: k.publicKey, owner: owner.publicKey }), L.depositCollateral(P, VA, { portfolio: k.publicKey, depositor: O, sourceToken: tSrc, amount: 300n * E6 })], [k, owner]); return k.publicKey; };
  const A = await pfl(alice), B = await pfl(bob);
  await sendTx(conn, funder, [L.depositInsurance(P, VA, { market: MK, depositor: O, sourceToken: tSrc, amount: 20n * E6 }), L.depositBuffer(P, VA, { market: MK, depositor: O, sourceToken: tSrc, amount: 20n * E6 })]);
  for (let i = 0; i < 12; i++) { const r = await sendNoPreflight(conn, funder, [L.updateOracle(P, { market: MK, oracleAuth: orc.publicKey, price: 100n * E6 })], [orc]); if (r.ok) break;
    const t = outcome(r.err).tag; if (t !== "Custom:104" && t !== "Custom:126") throw new Error(`updateOracle ${name(t)}`); await sleep(500); }
  await attempt("S.trade", "Trade OPEN 50 units alice long / bob short at $100 on the T22 Dex (fee 10 bps -> reward pot)", "OK", [L.trade(P, { dex: DEX, market: MK, longPortfolio: A, longOwner: alice.publicKey, shortPortfolio: B, shortOwner: bob.publicKey, mode: L.TRADE_MODE.OPEN, qty: 50n * E6 })], [alice, bob]);
  const mkt = async () => L.parseMarket((await acct(conn, MK))!);
  { const mm = await mkt(); info("S.market", `insurance ${U(mm.insurance)} buffer ${U(mm.buffer)} rewardAccrued ${U(mm.rewardAccrued)}`); }
  fs.writeFileSync(`${process.env.SMOKE_OUT}/bed-t22p-${LABEL}.json`, JSON.stringify({ core: P.toBase58(), mint: t22.toBase58(), dex: DEX.toBase58(), market: MK.toBase58() }, null, 1) + "\n");

  const OPS = [
    { op: 9, nm: "WithdrawInsurance", auth: insK, dest: insA, bucket: L.MktOff.insurance, dexBucket: L.DexOff.totalInsurance },
    { op: 25, nm: "WithdrawBuffer", auth: bufK, dest: bufA, bucket: L.MktOff.buffer, dexBucket: L.DexOff.totalBuffer },
    { op: 21, nm: "ClaimReward", auth: rewK, dest: rewA, bucket: L.MktOff.rewardAccrued, dexBucket: L.DexOff.totalRewards },
  ];
  const keysOf = (X: typeof OPS[0], dest: PublicKey): AccountMeta[] => {
    const dex = m(DEX, true), mt = m(MK, true), au = m(X.auth.publicKey, false, true), de = m(dest, true), mi = m(t22, false), va = m(VAULT, true), tp = m(T22, false);
    return X.op === 21 ? [dex, mt, au, mi, va, de, tp] : [dex, mt, au, de, mi, va, tp];
  };
  const data = (op: number, a: bigint) => { const d = Buffer.alloc(9); d.writeUInt8(op, 0); d.writeBigUInt64LE(a, 1); return d; };
  for (const X of OPS) {
    const pot = (await mkt()).rewardAccrued, unit = X.op === 21 ? pot / 4n : 2n * E6;
    for (const [s, dest] of [["own", X.dest], ["third", thirdA]] as const) {
      const d0 = (await acct(conn, DEX))!, s0 = (await acct(conn, MK))!, v0 = await bal(VAULT), t0 = await bal(dest);
      const r = await attempt(`T${X.op}.${s}-ata170`, `${X.nm} ${U(unit)} to ${s === "own" ? "its own" : "a third party's"} 170 B T22 ATA`, "OK", [new TransactionInstruction({ programId: P, keys: keysOf(X, dest), data: data(X.op, unit) })], [X.auth]);
      const d1 = (await acct(conn, DEX))!, s1 = (await acct(conn, MK))!, v1 = await bal(VAULT), t1 = await bal(dest), dw = words(d0, d1), sw = words(s0, s1);
      const ok = r.tag === "OK" && s0.readBigUInt64LE(X.bucket) - s1.readBigUInt64LE(X.bucket) === unit && d0.readBigUInt64LE(X.dexBucket) - d1.readBigUInt64LE(X.dexBucket) === unit
        && d0.readBigUInt64LE(L.DexOff.vaultBalance) - d1.readBigUInt64LE(L.DexOff.vaultBalance) === unit
        && JSON.stringify(dw) === JSON.stringify([L.DexOff.vaultBalance, X.dexBucket].sort((a, b) => a - b)) && JSON.stringify(sw) === JSON.stringify([X.bucket]) && v0 - v1 === unit && t1 - t0 === unit;
      row(`T${X.op}.${s}.books`, ok, `exact books: market bucket @${X.bucket}, Dex bucket @${X.dexBucket} + vaultBalance -${U(unit)}, no other word; vault -amt, dest +amt`, `-${U(unit)}`,
        `dex words [${dw}] mkt words [${sw}]; vault -${U(v0 - v1)} dest +${U(t1 - t0)}`);
    }
    { const d0 = (await acct(conn, DEX))!, s0 = (await acct(conn, MK))!;
      const r = await attempt(`T${X.op}.other-mint-ata`, `${X.nm} to a 170 B ATA of ANOTHER Token-2022 mint`, "!OK", [new TransactionInstruction({ programId: P, keys: keysOf(X, otherA), data: data(X.op, E6 / 100n) })], [X.auth]);
      const d1 = (await acct(conn, DEX))!, s1 = (await acct(conn, MK))!;
      row(`T${X.op}.other-mint.frame`, r.tag !== "OK" && d0.equals(d1) && s0.equals(s1), "rejected, Dex / market bytes unchanged", "unchanged", `${d0.equals(d1) && s0.equals(s1) ? "unchanged" : "CHANGED"}`); }
  }
  const c = await conservation(conn, P, DEX);
  row("T.V", c.ok && c.spl === c.V, "T22 Dex V == SPL == C+I+R+Rew+B", "equal", c.line.replace(/@slot \d+ /, ""));
  say(`DONE ${LABEL}: ${st.pass} pass, ${st.fail} fail; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(st.fail ? 1 : 0);
})().catch((e) => { console.error(`FATAL ${L.maskSecrets(String(e?.stack ?? e))}`); process.exit(2); });
