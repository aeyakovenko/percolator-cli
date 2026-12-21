/** DEVNET ONLY. smoke-fb14c64 (copied from smoke-b524fb4): Ops 5 / 16 / 19 on NEW (fb14c64 core 69f85b93, #35 silent Op 19,
 *  REVIEW-ae2be8a §1) and CONTROL (e9019d9 core d43c661b). Both cores are post-4289bb8, so EVERY outcome is expected identical
 *  (the b524fb4 wrong-kind flip WK is now Custom:100 on both); multi-fault rows are "*" (compared new vs ctl). The Op 19 close
 *  log `0x0 x5` is expected on ctl only (cu.mjs). Block X adds the REVIEW-ae2be8a vectors: C4m (a 464 B market close + re-fund
 *  -> tombstone; Op 2 / Op 19 on it), dest = the Dex, a read-only dest, and reuse of a reaped key.
 *    P   Op 5: accept + exact bytes; initialized / 975 / 977 B / read-only / foreign owner / unsigned / dup / 2 accounts; wrong-kind dex
 *    R   Op 16: rejects; the totPnl != 0 resolve (num / den / status / insFronted, dex bytes unchanged)
 *    S   Op 16 totPnl == 0 sweep: {insAuth, rewardRecipient, bufferAuth} x {0,1}^3 = 8 markets, each with insurance > 0, buffer > 0
 *        and realizedPool > 0 (floor / ceil settlement dust of an odd fill), asserted on chain before the resolve
 *    C   Op 19: dest != owner, dest == authority (dup), stranger closes a drained resolved market, close + re-fund in one tx
 *        (tombstone; Op 5 / Op 19 on it), rent-short re-fund, rejects (119 x4, 111, 101, 109, IAD), multi-fault
 *    V   conservation after every block */
import { Keypair, PublicKey, SystemProgram, LAMPORTS_PER_SOL, TransactionInstruction } from "@solana/web3.js";
import { createMint, createAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import { createHash } from "crypto";
import * as L from "../../src/lean/index.js";
import { conservation } from "../../scripts/_lean-lib.js";
import { LABEL, P, funder, O, conn, AUX, E6, rowsFor, sendTx, sendNoPreflight, acct, sleep, outcome, name, m, raw, diff, mkAcct, createIx } from "./_h.js";

const FEEDPROG = new PublicKey(AUX.feedProgram);
const { row, info, notRun, attempt, say, st } = rowsFor("simple");
const STALE = 20n, IAD = "InvalidAccountData";
const WK = "Custom:100";   // #20: larger wrong-kind account (both cores are post-b524fb4)

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`SIMPLE ${LABEL}: core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const fTok = await createAccount(conn, funder, mint, O, Keypair.generate(), { commitment: "confirmed" });
  await mintTo(conn, funder, mint, fTok, funder, 100_000n * E6, [], { commitment: "confirmed" });
  const newDex = async () => { const k = Keypair.generate();
    await sendTx(conn, funder, [await createIx(k, L.DEX_SIZE), L.initDex(P, { dex: k.publicKey, admin: O, mint, decimals: 6 })], [k]); return k.publicKey; };
  const DEX = await newDex(), DEX2 = await newDex();
  const V: L.VaultAccounts = { dex: DEX, mint, vault: L.deriveDexVault(P, DEX)[0] };
  const orc = Keypair.generate(), insK = Keypair.generate(), rewK = Keypair.generate(), bufK = Keypair.generate(), stranger = Keypair.generate();
  await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: stranger.publicKey, lamports: 30_000_000 })]);
  const base = (): L.MarketParams => ({ initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 0n, maxMoveBps: 40n, maxOi: 1_000_000n * E6, maxStaleness: STALE, minMm: E6 });
  async function newMarket(extra: Partial<L.MarketParams> = {}, dex = DEX) { const k = Keypair.generate();
    await sendTx(conn, funder, [await createIx(k, L.MARKET_SIZE), L.createMarket(P, { dex, market: k.publicKey, mint, oracleAuth: orc.publicKey, params: { ...base(), ...extra } })], [k]); return k.publicKey; }
  const users: Record<string, Keypair> = {}, pfls: Record<string, PublicKey> = {};
  async function pfl(nm: string, dep: bigint, dex = DEX) { const kp = Keypair.generate(), k = Keypair.generate(); users[nm] = kp;
    await sendTx(conn, funder, [await createIx(k, L.PORTFOLIO_SIZE), L.initPortfolio(P, { dex, portfolio: k.publicKey, owner: kp.publicKey }),
      ...(dep > 0n ? [L.depositCollateral(P, V, { portfolio: k.publicKey, depositor: O, sourceToken: fTok, amount: dep })] : [])], [k, kp]); pfls[nm] = k.publicKey; return k.publicKey; }
  const mkt = async (k: PublicKey) => L.parseMarket((await acct(conn, k))!);
  const PF = async (k: PublicKey) => L.parsePortfolio((await acct(conn, k))!);
  async function oracle(px: bigint, k: PublicKey) {
    for (let i = 0; i < 25; i++) { const r = await sendNoPreflight(conn, funder, [L.updateOracle(P, { market: k, oracleAuth: orc.publicKey, price: px })], [orc]);
      if (r.ok) return; const t = outcome(r.err).tag; if (t !== "Custom:104" && t !== "Custom:126") throw new Error(`updateOracle ${name(t)}`); await sleep(450); }
    throw new Error("updateOracle never landed");
  }
  async function trade(longNm: string, shortNm: string, qty: bigint, k: PublicKey, mode = 0) {
    await oracle((await mkt(k)).markPrice, k);
    const ixs = (await L.withLegRefresh(conn, [L.trade(P, { dex: DEX, market: k, longPortfolio: pfls[longNm], longOwner: users[longNm].publicKey, shortPortfolio: pfls[shortNm], shortOwner: users[shortNm].publicKey, mode, qty })], { percolator: P })).instructions;
    const r = await sendNoPreflight(conn, funder, ixs, [users[longNm], users[shortNm]], 800_000);
    if (!r.ok) throw new Error(`trade ${longNm}/${shortNm} mode ${mode}: ${name(outcome(r.err).tag)}`);
  }
  async function windDown(k: PublicKey) {
    for (let i = 0; i < 60; i++) { const r = await sendNoPreflight(conn, funder, [L.startWindDown(P, { market: k })]); if (r.ok) return; const t = outcome(r.err).tag; if (t !== "Custom:105") throw new Error(`op14 ${name(t)}`); await sleep(1500); }
    throw new Error("op14 never landed");
  }
  async function books(id: string) { const c = await conservation(conn, P, DEX); row(`${id}.V`, c.ok, "conservation V == SPL == C+I+R+Rew+B (DEX)", "ok", c.line.replace(/@slot \d+ /, "")); }
  const op5 = (dex: PublicKey, p: PublicKey, owner: PublicKey, oSigns = true, pW = true) => raw([m(dex, true), m(p, pW), m(owner, false, oSigns)], [5]);
  const op16 = (dex: PublicKey, mk: PublicKey, dW = true, mW = true) => raw([m(dex, dW), m(mk, mW)], [16]);
  const op19 = (acc: PublicKey, auth: PublicKey, dest: PublicKey, aW = true, dW = true) => raw([m(acc, aW), m(auth, false, true), m(dest, dW)], [19]);

  // ================================================================ P: Op 5
  const ow = Keypair.generate();
  const P1k = Keypair.generate(); await sendTx(conn, funder, [await createIx(P1k, L.PORTFOLIO_SIZE)], [P1k]); const P1 = P1k.publicKey;
  const b0 = await acct(conn, P1);
  await attempt("P1.accept", "Op 5 on a fresh 976 B zero program-owned account", "OK", [op5(DEX, P1, ow.publicKey)], [ow]);
  { const b = (await acct(conn, P1))!; const exp = Buffer.alloc(L.PORTFOLIO_SIZE); exp.writeUInt32LE(L.MAGIC.PORTFOLIO, 0); DEX.toBuffer().copy(exp, 24); ow.publicKey.toBuffer().copy(exp, 56);
    row("P1.bytes", b.equals(exp), "data == {u64 magic PFLO @0 (legCount 0), dex @24, owner @56}, every other byte 0", "exact", `${b.equals(exp) ? "exact" : `diff vs expected ${diff(exp, b)}`}; changed vs zero ${diff(b0, b)}`); }
  await attempt("P2.initialized", "Op 5 on the now-initialized portfolio", "AccountAlreadyInitialized", [op5(DEX, P1, ow.publicKey)], [ow]);
  for (const [id, sz] of [["P3.975", 975], ["P4.977", 977]] as const) { const k = await mkAcct(sz); await attempt(id, `Op 5 on a zero program-owned ${sz} B account`, IAD, [op5(DEX, k, ow.publicKey)], [ow]); }
  const Pz = await mkAcct(L.PORTFOLIO_SIZE), Pz2 = await mkAcct(L.PORTFOLIO_SIZE);
  await attempt("P5.readonly", "Op 5 with the portfolio READ-ONLY", IAD, [op5(DEX, Pz, ow.publicKey, true, false)], [ow]);
  { const k = await mkAcct(L.PORTFOLIO_SIZE, FEEDPROG); await attempt("P6.foreign-owner", "Op 5 on a 976 B zero account owned by another program", "IllegalOwner", [op5(DEX, k, ow.publicKey)], [ow]); }
  await attempt("P7.unsigned", "Op 5 with the owner NOT signing", "MissingRequiredSignature", [op5(DEX, Pz, ow.publicKey, false)], []);
  await attempt("P8.dup", "Op 5 with portfolio == dex", "Custom:109", [op5(DEX, DEX, ow.publicKey)], [ow]);
  await attempt("P9.two-accounts", "Op 5 with 2 accounts (no owner)", "NotEnoughAccountKeys", [raw([m(DEX, true), m(Pz, true)], [5])]);
  const MKw = await newMarket();
  await attempt("P10.market-as-dex", "Op 5 with a Market (464 B, MKTP) as the dex", WK, [op5(MKw, Pz, ow.publicKey)], [ow]);
  await attempt("P11.pfl-as-dex", "Op 5 with an initialized Portfolio (976 B) as the dex", WK, [op5(P1, Pz, ow.publicKey)], [ow]);
  { const k = await mkAcct(L.DEX_SIZE); await attempt("P12.zero-dex", "Op 5 with a zero program-owned 136 B dex (exact size, wrong magic)", "Custom:100", [op5(k, Pz, ow.publicKey)], [ow]); }
  { const k = await mkAcct(100); await attempt("P13.small-dex", "Op 5 with a zero program-owned 100 B dex (undersize)", IAD, [op5(k, Pz, ow.publicKey)], [ow]); }
  { const k = await mkAcct(L.DEX_SIZE, FEEDPROG); await attempt("P14.foreign-dex", "Op 5 with a 136 B dex owned by another program", "IllegalOwner", [op5(k, Pz, ow.publicKey)], [ow]); }
  await attempt("P15.multi", "MULTI-FAULT: unsigned owner + a Market as the dex", "*", [op5(MKw, Pz, ow.publicKey, false)], []);
  await attempt("P16.multi2", "MULTI-FAULT: unsigned owner + read-only portfolio", "*", [op5(DEX, Pz, ow.publicKey, false, false)], []);
  await attempt("P17.dex2", "Op 5 into the second Dex (control accept)", "OK", [op5(DEX2, Pz2, ow.publicKey)], [ow]);
  await books("P");

  // ================================================================ R: Op 16 rejects + the totPnl != 0 resolve
  const M3 = await newMarket({ insuranceAuth: insK.publicKey });
  await sendTx(conn, funder, [L.depositInsurance(P, V, { market: M3, depositor: O, sourceToken: fTok, amount: 5n * E6 })]);
  await pfl("A", 100n * E6); await pfl("B", 100n * E6);
  await trade("A", "B", 2n * E6, M3);
  await sleep(1200); await oracle(100_300_000n, M3);
  await attempt("R1.active", "Op 16 on an ACTIVE market", "Custom:101", [op16(DEX, M3)]);
  await windDown(M3);
  await attempt("R2.oi-open", "Op 16 in WINDDOWN with OI / raw / active legs open", "Custom:118", [op16(DEX, M3)]);
  await attempt("R3.clear-B", "ClearDeadLeg B (the loser, short)", "OK", [L.clearDeadLeg(P, { dex: DEX, market: M3, portfolio: pfls.B })]);
  { const mm = await mkt(M3); info("R3.state", `after B's clear: oi ${mm.oiLong}/${mm.oiShort} raw ${mm.rawBasisLong}/${mm.rawBasisShort} activeLegs ${mm.activeLegs} R ${mm.realizedPool} totPnl ${mm.totalPosPnl}`); }
  await attempt("R4.one-side", "Op 16 with only the short side cleared (long OI / raw / leg open)", "Custom:118", [op16(DEX, M3)]);
  await attempt("R5.clear-A", "ClearDeadLeg A (the winner, long)", "OK", [L.clearDeadLeg(P, { dex: DEX, market: M3, portfolio: pfls.A })]);
  await attempt("R6.foreign-dex", "Op 16 with another Dex", "Custom:127", [op16(DEX2, M3)]);
  await attempt("R7.ro-dex", "Op 16 with the dex READ-ONLY", IAD, [op16(DEX, M3, false, true)]);
  await attempt("R8.ro-mkt", "Op 16 with the market READ-ONLY", IAD, [op16(DEX, M3, true, false)]);
  await attempt("R9.mkt-as-dex", "Op 16 with a Market (464 B) as the dex", WK, [op16(MKw, M3)]);
  await attempt("R10.pfl-as-dex", "Op 16 with a Portfolio (976 B) as the dex", WK, [op16(pfls.A, M3)]);
  await attempt("R11.pfl-as-mkt", "Op 16 with a Portfolio (976 B) as the market", WK, [op16(DEX, pfls.A)]);
  await attempt("R12.dex-as-mkt", "Op 16 with the Dex (136 B, undersize) as the market", IAD, [op16(DEX, DEX2)]);
  await attempt("R13.dup", "Op 16 with dex == market", "Custom:109", [op16(DEX, DEX)]);
  await attempt("R14.one-account", "Op 16 with 1 account", "NotEnoughAccountKeys", [raw([m(DEX, true)], [16])]);
  await attempt("R15.multi", "MULTI-FAULT: read-only dex + a Portfolio as the market", "*", [op16(DEX, pfls.A, false, true)]);
  { const m0 = await mkt(M3), d0 = (await acct(conn, DEX))!, mb0 = (await acct(conn, M3))!;
    const pre = m0.totalPosPnl > 0n && m0.oiLong === 0n && m0.oiShort === 0n && m0.activeLegs === 0n;
    row("R16.pre", pre, "precondition: totPnl > 0, OI / active legs 0", "totPnl > 0", `totPnl ${m0.totalPosPnl} R ${m0.realizedPool} I ${m0.insurance} oi ${m0.oiLong}/${m0.oiShort} legs ${m0.activeLegs}`);
    await attempt("R16.resolve", "Op 16 resolve with totPnl != 0 (stranger pays)", "OK", [op16(DEX, M3)], [], stranger);
    const m1 = await mkt(M3), d1 = (await acct(conn, DEX))!, mb1 = (await acct(conn, M3))!;
    const num = m0.realizedPool < m0.totalPosPnl ? m0.realizedPool : m0.totalPosPnl;
    const ok = m1.resolvedNum === num && m1.resolvedDen === m0.totalPosPnl && m1.status === 2 && m1.insFronted === 0n && d0.equals(d1) && m1.insurance === m0.insurance && m1.realizedPool === m0.realizedPool;
    row("R16.effect", ok, "num = min(R, totPnl), den = totPnl, RESOLVED, insFronted 0; buckets and the dex bytes unchanged", `num ${num} den ${m0.totalPosPnl}`, `num ${m1.resolvedNum} den ${m1.resolvedDen} status ${m1.status} insFronted ${m1.insFronted}; market bytes changed ${diff(mb0, mb1)}; dex ${diff(d0, d1)}`); }
  await attempt("R17.again", "Op 16 on a RESOLVED market", "Custom:101", [op16(DEX, M3)]);
  await books("R");

  // ================================================================ S: the totPnl == 0 sweep, 8 authority combos
  const combos: { id: string; ins: boolean; rew: boolean; buf: boolean; mk?: PublicKey; l?: string; s?: string }[] = [];
  for (const ins of [true, false]) for (const rew of [true, false]) for (const buf of [true, false]) combos.push({ id: `S.${ins ? "I" : "i"}${rew ? "W" : "w"}${buf ? "B" : "b"}`, ins, rew, buf });
  const QO = 1_234_567n, PX1 = 100_333_333n;
  for (const c of combos) {
    c.mk = await newMarket({ ...(c.ins ? { insuranceAuth: insK.publicKey } : {}), ...(c.rew ? { rewardRecipient: rewK.publicKey } : {}), ...(c.buf ? { bufferAuth: bufK.publicKey } : {}) });
    await sendTx(conn, funder, [L.depositInsurance(P, V, { market: c.mk, depositor: O, sourceToken: fTok, amount: 3n * E6 }), L.depositBuffer(P, V, { market: c.mk, depositor: O, sourceToken: fTok, amount: 2n * E6 })]);
    c.l = `${c.id}L`; c.s = `${c.id}S`; await pfl(c.l, 50n * E6); await pfl(c.s, 50n * E6);
    await trade(c.l, c.s, QO, c.mk);
  }
  await sleep(1500);
  for (const c of combos) {
    await oracle(PX1, c.mk!);
    // the loser settles first (R += ceil), then the winner is paid 1:1 from R (floor): the difference stays in R
    const r = await sendNoPreflight(conn, funder, [L.refreshLeg(P, { dex: DEX, market: c.mk!, portfolio: pfls[c.s!] }), L.refreshLeg(P, { dex: DEX, market: c.mk!, portfolio: pfls[c.l!] })]);
    if (!r.ok) throw new Error(`refresh ${c.id} ${name(outcome(r.err).tag)}`);
    await trade(c.l!, c.s!, QO, c.mk!, 1);   // close (mode 1: the long holder sells, the short holder buys back)
  }
  for (const c of combos) await windDown(c.mk!);
  for (const c of combos) {
    const m0 = await mkt(c.mk!), d0 = L.parseDex((await acct(conn, DEX))!);
    const pre = m0.totalPosPnl === 0n && m0.realizedPool > 0n && m0.insurance > 0n && m0.buffer > 0n && m0.oiLong === 0n && m0.oiShort === 0n && m0.activeLegs === 0n && m0.status === 1;
    row(`${c.id}.pre`, pre, `precondition (${c.ins ? "insAuth" : "no insAuth"}, ${c.rew ? "rewRec" : "no rewRec"}, ${c.buf ? "bufAuth" : "no bufAuth"}): WINDDOWN, totPnl 0, R > 0, I > 0, B > 0, OI / legs 0`,
      "R>0 I>0 B>0 totPnl 0", `R ${m0.realizedPool} I ${m0.insurance} B ${m0.buffer} totPnl ${m0.totalPosPnl} Rew ${m0.rewardAccrued} oi ${m0.oiLong}/${m0.oiShort} legs ${m0.activeLegs} status ${m0.status}`);
    await attempt(`${c.id}.resolve`, `Op 16 sweep resolve (${c.id})`, "OK", [op16(DEX, c.mk!)], [], stranger);
    const m1 = await mkt(c.mk!), d1 = L.parseDex((await acct(conn, DEX))!);
    // REVIEW-4289bb8 §1 sweep arms: dust -> I if insAuth or no rewRec, else -> Rew; orphan I -> Rew iff !insAuth && rewRec;
    // orphan B (no bufAuth) -> Rew if rewRec, else -> I if insAuth, else stays
    let R = m0.realizedPool, I = m0.insurance, B = m0.buffer, W = m0.rewardAccrued;
    if (c.ins || !c.rew) I += R; else W += R; R = 0n;
    if (!c.ins && c.rew) { W += I; I = 0n; }
    if (!c.buf) { if (c.rew) { W += B; B = 0n; } else if (c.ins) { I += B; B = 0n; } }
    const ok = m1.realizedPool === R && m1.insurance === I && m1.buffer === B && m1.rewardAccrued === W && m1.status === 2 && m1.resolvedNum === 0n && m1.resolvedDen === 0n
      && d1.totalResidual - d0.totalResidual === R - m0.realizedPool && d1.totalInsurance - d0.totalInsurance === I - m0.insurance && d1.totalBuffer - d0.totalBuffer === B - m0.buffer && d1.totalRewards - d0.totalRewards === W - m0.rewardAccrued;
    row(`${c.id}.effect`, ok, "buckets after the sweep == the REVIEW arm table (market + Dex totals)", `R ${R} I ${I} B ${B} Rew ${W}`, `R ${m1.realizedPool} I ${m1.insurance} B ${m1.buffer} Rew ${m1.rewardAccrued} num/den ${m1.resolvedNum}/${m1.resolvedDen} status ${m1.status}; dex dR ${d1.totalResidual - d0.totalResidual} dI ${d1.totalInsurance - d0.totalInsurance} dB ${d1.totalBuffer - d0.totalBuffer} dW ${d1.totalRewards - d0.totalRewards}`);
  }
  await books("S");

  // ================================================================ C: Op 19
  const bal = (k: PublicKey) => conn.getBalance(k, "confirmed");
  // (6) dest != owner: P1 (initialized, empty) -> funder
  { const lam = await bal(P1), d0 = await bal(stranger.publicKey);
    await attempt("C1.dest-other", "Op 19 of an empty portfolio by its owner, rent -> a third account (dest != owner)", "OK", [op19(P1, ow.publicKey, stranger.publicKey)], [ow]);
    const gone = (await conn.getAccountInfo(P1, "confirmed")) === null, d1 = await bal(stranger.publicKey);
    row("C1.effect", gone && d1 - d0 === lam, "account reaped; dest +all its lamports", `+${lam}`, `reaped ${gone}; dest +${d1 - d0}`); }
  // (7) dest == authority (dup)
  { const k = Keypair.generate(), o2 = Keypair.generate(); await sendTx(conn, funder, [await createIx(k, L.PORTFOLIO_SIZE), op5(DEX, k.publicKey, o2.publicKey)], [k, o2]);
    await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: o2.publicKey, lamports: 1_000_000 })]);
    const lam = await bal(k.publicKey), d0 = await bal(o2.publicKey);
    await attempt("C2.dest-auth", "Op 19 with dest == authority (the owner; dup slot)", "OK", [raw([m(k.publicKey, true), m(o2.publicKey, true, true), m(o2.publicKey, true)], [19])], [o2]);
    const d1 = await bal(o2.publicKey); row("C2.effect", d1 - d0 === lam, "owner +all the portfolio lamports", `+${lam}`, `+${d1 - d0}`); }
  // (8) a stranger closes a drained RESOLVED market and takes its rent
  const ME = await newMarket(); await windDown(ME);
  await attempt("C3.pre-resolve", "Op 16 of an empty market", "OK", [op16(DEX, ME)]);
  { const lam = await bal(ME), d0 = await bal(stranger.publicKey);
    await attempt("C3.stranger-market", "Op 19 of the drained RESOLVED market by a STRANGER, rent -> the stranger", "OK", [op19(ME, stranger.publicKey, stranger.publicKey)], [stranger], stranger);
    const d1 = await bal(stranger.publicKey), fee = 5000; row("C3.effect", d1 - d0 === lam - fee, "stranger +market rent (- its own 5,000 fee)", `+${lam - fee}`, `+${d1 - d0}`); }
  // (9) close + re-fund in one tx: the tombstone stays
  const rent976 = await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE);
  info("C4.rent", `rent-exempt minimum for 976 B on this cluster: ${rent976} lamports`);
  { const k = Keypair.generate(), o3 = Keypair.generate(); await sendTx(conn, funder, [await createIx(k, L.PORTFOLIO_SIZE), op5(DEX, k.publicKey, o3.publicKey)], [k, o3]);
    await attempt("C4.close-refund-short", `close + re-fund ${rent976 - 1} lamports (1 under rent) in one tx`, "*", [op19(k.publicKey, o3.publicKey, O), SystemProgram.transfer({ fromPubkey: O, toPubkey: k.publicKey, lamports: rent976 - 1 })], [o3]);
    await attempt("C4.close-refund", `close + re-fund ${rent976} lamports in one tx`, "OK", [op19(k.publicKey, o3.publicKey, O), SystemProgram.transfer({ fromPubkey: O, toPubkey: k.publicKey, lamports: rent976 })], [o3]);
    const a = await conn.getAccountInfo(k.publicKey, "confirmed"); const b = a ? Buffer.from(a.data) : null;
    const tomb = !!a && a.owner.equals(P) && b!.length === L.PORTFOLIO_SIZE && b!.readUInt32LE(0) === L.MAGIC_CLOSED && b!.subarray(4).every((x) => x === 0);
    row("C4.tombstone", tomb, "account alive, program-owned, 976 B, MAGIC_CLOSED @0, every other byte 0", "tombstone", a ? `owner ${a.owner.equals(P) ? "core" : a.owner.toBase58().slice(0, 6)} len ${b!.length} magic 0x${b!.readUInt32LE(0).toString(16)} restZero ${b!.subarray(4).every((x) => x === 0)} lamports ${a.lamports} sha ${createHash("sha256").update(b!).digest("hex").slice(0, 16)}` : "reaped");
    await attempt("C4.op5-on-tomb", "Op 5 on the tombstone", "AccountAlreadyInitialized", [op5(DEX, k.publicKey, o3.publicKey)], [o3]);
    await attempt("C4.op19-on-tomb", "Op 19 on the tombstone", "Custom:100", [op19(k.publicKey, o3.publicKey, O)], [o3]); }
  // (10) rejects
  const PC = await pfl("Ccap", 5n * E6);
  await attempt("C5.capital", "Op 19 of a portfolio with capital", "Custom:119", [op19(PC, users.Ccap.publicKey, O)], [users.Ccap]);
  { const MO = await newMarket(); await pfl("Copen", 50n * E6); await pfl("Ccp", 50n * E6); await trade("Copen", "Ccp", E6, MO);
    // withdraw what is free so capital is not the only reason
    const p = await PF(pfls.Copen); info("C6.state", `Copen capital ${p.capital} lockedMm ${p.totalLockedMm} legs ${p.legs.length}`);
    await attempt("C6.open-leg", "Op 19 of a portfolio with an open leg (lockedMm > 0, side != flat)", "Custom:119", [op19(pfls.Copen, users.Copen.publicKey, O)], [users.Copen]);
    await attempt("C7.stranger-pfl", "Op 19 of an EMPTY portfolio signed by a stranger", "Custom:111", [op19(Pz2, stranger.publicKey, stranger.publicKey)], [stranger], stranger);
    await attempt("C8.active-market", "Op 19 of an ACTIVE market", "Custom:101", [op19(MO, stranger.publicKey, stranger.publicKey)], [stranger], stranger); }
  { const withIns = combos.find((c) => c.ins)!.mk!; const mm = await mkt(withIns);
    await attempt("C9.bucket", `Op 19 of a RESOLVED market with a bucket left (I ${mm.insurance} B ${mm.buffer} Rew ${mm.rewardAccrued})`, "Custom:119", [op19(withIns, stranger.publicKey, stranger.publicKey)], [stranger], stranger); }
  await attempt("C10.acc-eq-dest", "Op 19 with acc == dest", "Custom:109", [op19(Pz2, ow.publicKey, Pz2)], [ow]);
  await attempt("C11.dex", "Op 19 of the Dex (136 B)", IAD, [op19(DEX2, O, O)], []);
  { const k = await mkAcct(L.PORTFOLIO_SIZE, FEEDPROG);
    await attempt("C12.foreign", "Op 19 of a 976 B account owned by another program", "IllegalOwner", [op19(k, O, stranger.publicKey)], []);
    await attempt("C13.multi", "MULTI-FAULT: read-only dest + an account owned by another program", "*", [op19(k, O, stranger.publicKey, true, false)], []); }
  await attempt("C14.ro-acc", "Op 19 with the account READ-ONLY", IAD, [op19(Pz2, ow.publicKey, O, false, true)], [ow]);
  await attempt("C15.two-accounts", "Op 19 with 2 accounts", "NotEnoughAccountKeys", [raw([m(Pz2, true), m(ow.publicKey, false, true)], [19])], [ow]);
  await attempt("C16.unsigned", "Op 19 with the authority NOT signing", "MissingRequiredSignature", [raw([m(Pz2, true), m(ow.publicKey, false, false), m(O, true)], [19])]);
  // the zero-dest portfolio of the second Dex, closed by its owner (control accept, also used for CU)
  await attempt("C17.close-dex2-pfl", "Op 19 of the second Dex's empty portfolio by its owner", "OK", [op19(Pz2, ow.publicKey, ow.publicKey)], [ow]);

  // ================================================================ X: REVIEW-ae2be8a §1 (a) additions
  const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex").slice(0, 16);
  const rent464 = await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE);
  info("X.rent", `rent-exempt minimum for 464 B: ${rent464} lamports`);
  // X1 = C4m: a drained RESOLVED 464 B market, close + re-fund in one tx -> tombstone; then Op 2 / Op 19 on it
  { const mk = Keypair.generate();
    await sendTx(conn, funder, [await createIx(mk, L.MARKET_SIZE), L.createMarket(P, { dex: DEX, market: mk.publicKey, mint, oracleAuth: orc.publicKey, params: base() })], [mk]);
    const MT = mk.publicKey; await windDown(MT);
    await attempt("X1.resolve", "Op 16 of the empty market", "OK", [op16(DEX, MT)]);
    await attempt("X1.close-refund-short", `market close + re-fund ${rent464 - 1} lamports (1 under rent) in one tx`, "*", [op19(MT, stranger.publicKey, O), SystemProgram.transfer({ fromPubkey: O, toPubkey: MT, lamports: rent464 - 1 })], [stranger]);
    const d0 = await bal(O);
    await attempt("X1.close-refund", `market close (dest = funder) + re-fund ${rent464} lamports in one tx`, "OK", [op19(MT, stranger.publicKey, O), SystemProgram.transfer({ fromPubkey: O, toPubkey: MT, lamports: rent464 })], [stranger]);
    const a = await conn.getAccountInfo(MT, "confirmed"); const b = a ? Buffer.from(a.data) : null;
    const tomb = !!a && a.owner.equals(P) && b!.length === L.MARKET_SIZE && b!.readUInt32LE(0) === L.MAGIC_CLOSED && b!.subarray(4).every((x) => x === 0) && a.lamports === rent464;
    row("X1.tombstone", tomb, "market alive, program-owned, 464 B, MAGIC_CLOSED @0, every other byte 0, lamports = the re-fund", "tombstone",
      a ? `owner ${a.owner.equals(P) ? "core" : a.owner.toBase58().slice(0, 6)} len ${b!.length} magic 0x${b!.readUInt32LE(0).toString(16)} restZero ${b!.subarray(4).every((x) => x === 0)} lamports ${a.lamports} sha ${sha(b!)}; funder net ${(await bal(O)) - d0} (fee 10000 incl.)` : "reaped");
    await attempt("X1.op2-on-tomb", "Op 2 CreateMarket on the market tombstone", "!OK", [L.createMarket(P, { dex: DEX, market: MT, mint, oracleAuth: orc.publicKey, params: base() })]);
    await attempt("X1.op19-on-tomb", "Op 19 on the market tombstone", "!OK", [op19(MT, stranger.publicKey, stranger.publicKey)], [stranger], stranger);
    info("X1.stranded", `market tombstone ${MT.toBase58()} keeps ${a?.lamports} lamports (not reclaimable: Op 19 refuses it)`); }
  // X2: dest = the Dex (program-owned, writable)
  { const k = Keypair.generate(), o4 = Keypair.generate(); await sendTx(conn, funder, [await createIx(k, L.PORTFOLIO_SIZE), op5(DEX, k.publicKey, o4.publicKey)], [k, o4]);
    const lam = await bal(k.publicKey), dl0 = await bal(DEX), dd0 = (await acct(conn, DEX))!;
    await attempt("X2.dest-dex", "Op 19 of an empty portfolio with dest = the Dex (program-owned, writable)", "*", [op19(k.publicKey, o4.publicKey, DEX)], [o4]);
    const dl1 = await bal(DEX), dd1 = (await acct(conn, DEX))!, gone = (await conn.getAccountInfo(k.publicKey, "confirmed")) === null;
    row("X2.effect", true, "outcome recorded (compared new vs ctl): Dex lamports delta, Dex data, portfolio reaped", "(compare)", `dex +${dl1 - dl0} (pfl rent ${lam}) data ${diff(dd0, dd1)} reaped ${gone}`); }
  // X3: read-only dest (a key that is not the fee payer and not writable elsewhere in the tx)
  { const k = Keypair.generate(), o5 = Keypair.generate(), dst = Keypair.generate();
    await sendTx(conn, funder, [await createIx(k, L.PORTFOLIO_SIZE), op5(DEX, k.publicKey, o5.publicKey), SystemProgram.transfer({ fromPubkey: O, toPubkey: dst.publicKey, lamports: 1_000_000 })], [k, o5]);
    const p0 = (await acct(conn, k.publicKey))!, l0 = await bal(k.publicKey);
    await attempt("X3.ro-dest", "Op 19 with dest READ-ONLY (a third wallet, not payer, not writable elsewhere)", IAD, [op19(k.publicKey, o5.publicKey, dst.publicKey, true, false)], [o5]);
    const p1 = (await acct(conn, k.publicKey))!, l1 = await bal(k.publicKey);
    row("X3.frame", p0.equals(p1) && l0 === l1, "rejected: portfolio bytes and lamports unchanged", "unchanged", `bytes ${diff(p0, p1)} lamports ${l1 - l0}`);
    await attempt("X3.reclaim", "Op 19 of the same portfolio, dest writable (reclaim)", "OK", [op19(k.publicKey, o5.publicKey, O)], [o5]); }
  // X4: reuse of a reaped key. P1 (C1) and ME (C3) were closed plainly in earlier txs.
  { const a = await conn.getAccountInfo(P1, "confirmed");
    row("X4.reaped-pfl", a === null, "C1's portfolio key after the plain close: reaped (System, 0 B, 0 lamports)", "reaped", a ? `alive owner ${a.owner.toBase58().slice(0, 6)} len ${a.data.length} lamports ${a.lamports}` : "reaped");
    const am = await conn.getAccountInfo(ME, "confirmed");
    row("X4.reaped-mkt", am === null, "C3's market key after the plain close: reaped", "reaped", am ? `alive len ${am.data.length}` : "reaped");
    await attempt("X4.op5-reaped", "Op 5 on the reaped portfolio key (not re-created)", "!OK", [op5(DEX, P1, ow.publicKey)], [ow]);
    await attempt("X4.op19-reaped", "Op 19 on the reaped portfolio key", "!OK", [op19(P1, ow.publicKey, O)], [ow]);
    await attempt("X4.op2-reaped-mkt", "Op 2 CreateMarket on the reaped market key (not re-created)", "!OK", [L.createMarket(P, { dex: DEX, market: ME, mint, oracleAuth: orc.publicKey, params: base() })]);
    // the one deliberate exception to the fresh-keys rule: re-create the reaped portfolio key and init it again (devnet only)
    await attempt("X4.recreate", "re-create the reaped key (976 B, program-owned) + Op 5 in one tx (deliberate reuse)", "*", [await createIx(P1k, L.PORTFOLIO_SIZE), op5(DEX, P1, ow.publicKey)], [P1k, ow]);
    const b = await conn.getAccountInfo(P1, "confirmed");
    row("X4.recreate.bytes", true, "outcome recorded (compared new vs ctl)", "(compare)", b ? `owner ${b.owner.equals(P) ? "core" : "other"} len ${b.data.length} sha ${sha(Buffer.from(b.data))}` : "none");
    if (b) await attempt("X4.reclaim", "Op 19 of the re-created portfolio (reclaim)", "OK", [op19(P1, ow.publicKey, O)], [ow]); }
  await books("C");
  fs.writeFileSync(`${process.env.SMOKE_OUT}/bed-simple-${LABEL}.json`, JSON.stringify({ core: P.toBase58(), dex: DEX.toBase58(), dex2: DEX2.toBase58() }, null, 1) + "\n");
  say(`DONE ${LABEL}: ${st.pass} pass, ${st.fail} fail; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(st.fail ? 1 : 0);
})().catch((e) => { console.error(`FATAL ${L.maskSecrets(String(e?.stack ?? e))}`); process.exit(2); });
