/** DEVNET ONLY. percolator-lean #192 on DEPLOYED bytes (copied from lean-devnet/r15-rehearsal-a653dcf/dust192.ts; in the r16 rehearsal it is
 *  rerun on the burned ROUND-16 core, which is the round-15 core byte for byte: a653dcf, a79323f1…): the round-15 core and, as the CONTROL, the
 *  round-14 core (a5dd64b, f42021c4…, the mirror of mainnet). Written for this rehearsal from the issue text (no external
 *  code is run). Core + insurance module of the given manifest's PROGRAM IDS only: a FRESH Dex, a FRESH test mint (funder =
 *  mint authority) and ONE market whose oracle authority is a keypair of this script (UpdateOracle op directly, clamp-
 *  legal steps) — never the bounty's Dex, so no third-party gate of the migration ever sees these portfolios.
 *
 *  Story (the #192 shape): Alice short 80 / Bea short 20 against Lena; Lena hands all but 400 atoms of her long to Carol;
 *  Dan long 300 atoms vs Eve; Gina long 1000 atoms vs Eve2 (a "not dust" control); an outsider pair mL long / mS short
 *  40,000 units, mS thinned to IM + $1; the buffer funded; mark +6% in 20 bps oracle steps; ONE tx [Liquidate mS mode 0
 *  (bankrupt: buffer pays, the long side is ADL'd, the market stays ACTIVE), mA/mB open back to maxOi]. Then Lena's 400-raw
 *  and Dan's 300-raw longs have legCloseCap = floor(rawB * oi / raw) == 0.
 *    S   setup + ADL; state (status ACTIVE, oi == maxOi both sides, caps)
 *    D1  insurance pool (module, withdraw delay) with the dust present (adl != ADL_ONE): RequestWithdraw of half the
 *        funder's shares -> wait -> Withdraw (minPayout = the prediction) BEFORE any heal: the 2026-12-04 "118 pin"?
 *    A0  before the clear: Alice buys back from Lena -> 121; CLOSE mode 1 Lena / Alice -> 103; Dan cannot withdraw his
 *        locked minMm
 *    C   NEGATIVE controls, a STRANGER (fresh key, the only signer, owner of nothing) sends op 13 without preflight on:
 *        Gina's 1000-raw leg (cap >= 1), Carol's large long, Alice's short (unreduced side), mA's prize-scale long -> 118,
 *        nothing moves
 *    A   the stranger sends op 13 on Lena's dust leg (refreshed in a prior tx, so the clear's settle moves nothing):
 *        r15: LANDS — Lena capital += her lockedMm exactly, lockedMm 0, leg flat; side oi UNCHANGED; raw -= 400; adl
 *        re-derived; other side, insurance, buffer, dex totals, SPL vault, every other portfolio byte-identical; the
 *        stranger's SOL pays only the fee. r14: 118 (read back from chain)
 *    A2  the same for Dan (owner), then Dan withdraws EVERYTHING (r15) / cannot (r14)
 *    B   the counterparty: Alice buys back her whole short from Lena -> r15 LANDS (Alice flat; Lena takes the short as a
 *        hand-off, OI unchanged at maxOi); r14: 121
 *    D2  insurance heal -> withdraw -> close: (heal = the dust clears above on r15; nothing to heal on r14) RequestWithdraw
 *        of the rest -> wait -> Withdraw -> CloseReceipt
 *    V   V == SPL == C + I + R + F + B after every step
 *  Env: DUST_MANIFEST (a devnet manifest: percolator + insuranceModule ids), DUST_LABEL (mirror | new), DUST_KEYS,
 *  DUST_STATE, SOLANA_RPC_URL. Expectations switch on the on-chain core hash (a79323f1 = a653dcf, f42021c4 = a5dd64b). */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { createMint, getOrCreateAssociatedTokenAccount, mintTo, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import * as crypto from "crypto";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, sendNoPreflight, acct, readManifest, conservation, programCodeHash, sleep, simulate, writeManifest } from "../../scripts/_lean-lib.js";

const mani = readManifest(process.env.DUST_MANIFEST!), LABEL = process.env.DUST_LABEL ?? "?", KEYS = process.env.DUST_KEYS!, STATE = process.env.DUST_STATE!;
if (!String(mani.cluster).startsWith("devnet")) throw new Error("devnet manifests only");
const conn = makeConn(process.env.SOLANA_RPC_URL!), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const P = new PublicKey(mani.percolator), INSM = new PublicKey(mani.insuranceModule);
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${L.maskSecrets(l)}`);
const st: any = { label: LABEL, manifest: process.env.DUST_MANIFEST, rows: {}, sigs: {} };
const save = () => { fs.mkdirSync(KEYS, { recursive: true }); fs.writeFileSync(STATE, JSON.stringify(st, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n"); };
let pass = 0, fail = 0;
const row = (id: string, ok: boolean, text: string) => { ok ? pass++ : fail++; st.rows[id] = { ok, text }; save(); say(`${ok ? "PASS" : "FAIL"} ${id}: ${text}`); };
const info = (id: string, text: string) => { st.rows[id] = { ok: null, text }; save(); say(`info ${id}: ${text}`); };
const E6 = 1_000_000n, MAXOI = 50_000n * E6, M = 40_000n * E6, DELAY = 20n;
const R15_SHA = "a79323f143268571169ff496118d9e8149e0eb942297a40779e5280d0d947e26", R14_SHA = "f42021c413162f962fd0ceacae23ec896f4015c9d5ca2a0d28739383f7d7e0b0";
const capOf = (rawB: bigint, oi: bigint, raw: bigint) => (raw === 0n ? 0n : oi >= raw ? rawB : (rawB * oi) / raw);
const h = (b: Buffer | null) => (b ? crypto.createHash("sha256").update(b).digest("hex").slice(0, 16) : "none");

(async () => {
  await L.assertCluster(conn, "devnet");
  const code = await programCodeHash(conn, P, Number(mani.programs.percolator.len));
  const isR15 = code?.sha256 === R15_SHA, isR14 = code?.sha256 === R14_SHA;
  say(`#192 DUST CHECK (${LABEL}) on devnet: core ${P.toBase58()} code sha256 ${code?.sha256} (${isR15 ? "a653dcf = ROUNDS 15 + 16" : isR14 ? "a5dd64b = ROUND 14 (control)" : "UNKNOWN"}), upgrade authority ${code?.authority ?? "NONE (burned)"}; insurance module ${INSM.toBase58()}`);
  row("C0.code", (isR15 || isR14) && !!code?.restZero, `core code == ${isR15 ? "the a653dcf pin a79323f1" : isR14 ? "the round-14 (a5dd64b) bytes f42021c4" : "NEITHER pin"}; rest of the program account zero`);
  if (!isR15 && !isR14) process.exit(1);
  const ih = await programCodeHash(conn, INSM, Number(mani.programs.insurance_module.len));
  row("C0.ins", ih?.sha256 === L.LEAN_CODE.insurance_module.sha256, `insurance module code sha256 ${ih?.sha256.slice(0, 16)}… == pin 6602dad3 (same bytes in rounds 13-16)`);

  // ---------------------------------------------------------------- the bed: mint, Dex, market + insurance pool
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const fTok = (await getOrCreateAssociatedTokenAccount(conn, funder, mint, O, false, "confirmed")).address;
  await mintTo(conn, funder, mint, fTok, funder, 5_000_000n * E6, [], { commitment: "confirmed" });
  const dexKp = Keypair.generate(), DEX = dexKp.publicKey, VA: L.VaultAccounts = { dex: DEX, mint, vault: L.deriveDexVault(P, DEX)[0] };
  st.sigs.dex = await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: DEX, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }), L.initDex(P, { dex: DEX, admin: O, mint, decimals: 6 })], [dexKp]);
  const oracle = Keypair.generate(), mkKp = Keypair.generate(), MK = mkKp.publicKey;
  const [insPool] = L.deriveInsPool(INSM, MK, 0n, DELAY, 0);
  const params: L.MarketParams = { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 0n, maxMoveBps: 20n, maxOi: MAXOI, maxStaleness: 9000n, minMm: E6, insuranceAuth: insPool };
  const pb = L.marketParamsProblem(params); if (pb) throw new Error(`market params: ${pb}`);
  st.sigs.market = await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: MK, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
    L.createMarket(P, { dex: DEX, market: MK, mint, oracleAuth: oracle.publicKey, params }),
    L.insInitPool(INSM, { payer: O, market: MK, dex: DEX, quoteMint: mint, percolatorProgram: P, cooldownSlots: 0n, withdrawDelaySlots: DELAY })], [mkKp], 600_000);
  st.bed = { dex: DEX.toBase58(), mint: mint.toBase58(), market: MK.toBase58(), insPool: insPool.toBase58(), oracle: oracle.publicKey.toBase58() }; save();
  say(`bed: Dex ${DEX.toBase58()} (test mint ${mint.toBase58()}), market ${MK.toBase58()} (oracle auth = a keypair of this script, maxOi ${MAXOI}, IM 500 / MM 250, maxMove 20 bps, minMm $1, insuranceAuth = module pool ${insPool.toBase58()} delay ${DELAY})`);
  const insArgs = { market: MK, owner: O, percolatorProgram: P, poolCooldownSlots: 0n, poolWithdrawDelaySlots: DELAY, poolKind: 0 as const };
  const rcKp = Keypair.generate(), RC = rcKp.publicKey;
  st.sigs.insDeposit = await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: RC, lamports: await conn.getMinimumBalanceForRentExemption(L.MODULE_INS_RECEIPT_SIZE), space: L.MODULE_INS_RECEIPT_SIZE, programId: INSM }),
    L.insDeposit(INSM, VA, { ...insArgs, receipt: RC, sourceToken: fTok, amount: 1_000n * E6, receiptSigner: true })], [rcKp], 600_000);
  const BUF = 45_000n * E6;
  st.sigs.buffer = await sendTx(conn, funder, [L.depositBuffer(P, VA, { market: MK, depositor: O, sourceToken: fTok, amount: BUF })]);
  const cons = async (what: string) => { const c = await conservation(conn, P, DEX); row(`V.${what}`, c.ok, `V == SPL == C + I + R + F + B after ${what}: ${c.line}`); };
  await cons("setup");

  type User = { name: string; kp: Keypair; pfl: PublicKey; tok: PublicKey };
  const users: User[] = [];
  const mkUser = async (name: string, usd: bigint): Promise<User> => {
    const kp = Keypair.generate(), pk = Keypair.generate(), tok = getAssociatedTokenAddressSync(mint, kp.publicKey);
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: pk.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
      L.initPortfolio(P, { dex: DEX, portfolio: pk.publicKey, owner: kp.publicKey }), createAssociatedTokenAccountIdempotentInstruction(O, tok, kp.publicKey, mint),
      L.depositCollateral(P, VA, { portfolio: pk.publicKey, depositor: O, sourceToken: fTok, amount: usd * E6 })], [pk, kp]);
    const u = { name, kp, pfl: pk.publicKey, tok }; users.push(u); return u;
  };
  const pf = async (u: User) => L.parsePortfolio((await acct(conn, u.pfl))!);
  const mkt = async () => L.parseMarket((await acct(conn, MK))!);
  const legOf = async (u: User) => (await pf(u)).legs.find((l) => l.side !== 0 && l.rawBasis > 0n);
  const capU = async (u: User) => { const l = await legOf(u); if (!l) return 0n; const m = await mkt(), lg = l.side === L.SIDE.LONG; return capOf(l.rawBasis, lg ? m.oiLong : m.oiShort, lg ? m.rawBasisLong : m.rawBasisShort); };
  const legStr = async (u: User) => { const l = await legOf(u); return l ? `${l.sideName} raw ${l.rawBasis} cap ${await capU(u)}` : "flat"; };
  const rf = (u: User) => L.refreshLeg(P, { dex: DEX, market: MK, portfolio: u.pfl });
  const tr = (long: User, short: User, qty: bigint, mode: number) => L.trade(P, { dex: DEX, market: MK, longPortfolio: long.pfl, longOwner: long.kp.publicKey, shortPortfolio: short.pfl, shortOwner: short.kp.publicKey, mode, qty });
  const buy = (buyer: User, seller: User, qty: bigint) => tr(buyer, seller, qty, L.TRADE_MODE.NETTED);
  const wd = (u: User, amount: bigint) => [rf(u), L.appendLegMarkets(L.withdrawCollateral(P, VA, { portfolio: u.pfl, owner: u.kp.publicKey, destToken: u.tok, amount }), [MK])];
  const go = async (id: string, ixs: TransactionInstruction[], signers: Keypair[], payer = funder) => { const r = await sendNoPreflight(conn, payer, ixs, signers, 1_400_000); st.sigs[id] = r.sig; save(); return r; };

  // ---------------------------------------------------------------- S: the honest book, the outsider, the ADL
  const lena = await mkUser("Lena", 10_000n), alice = await mkUser("Alice", 10_000n), carol = await mkUser("Carol", 10_000n), bea = await mkUser("Bea", 10_000n);
  const dan = await mkUser("Dan", 100n), eve = await mkUser("Eve", 100n), gina = await mkUser("Gina", 100n), eve2 = await mkUser("Eve2", 100n);
  await sendTx(conn, funder, [tr(lena, alice, 80n * E6, L.TRADE_MODE.OPEN), tr(lena, bea, 20n * E6, L.TRADE_MODE.OPEN)], [lena.kp, alice.kp, bea.kp], 600_000);
  await sendTx(conn, funder, [buy(carol, lena, 100n * E6 - 400n)], [carol.kp, lena.kp], 600_000);
  await sendTx(conn, funder, [tr(dan, eve, 300n, L.TRADE_MODE.OPEN), tr(gina, eve2, 1000n, L.TRADE_MODE.OPEN)], [dan.kp, eve.kp, gina.kp, eve2.kp], 600_000);
  info("S1.book", `Lena ${await legStr(lena)}; Alice ${await legStr(alice)}; Bea ${await legStr(bea)}; Carol ${await legStr(carol)}; Dan ${await legStr(dan)}; Gina ${await legStr(gina)}`);
  const mL = await mkUser("mL", 1_000_000n), mS = await mkUser("mS", 300_000n), mA = await mkUser("mA", 1_000_000n), mB = await mkUser("mB", 1_000_000n);
  await sendTx(conn, funder, [tr(mL, mS, M, L.TRADE_MODE.OPEN)], [mL.kp, mS.kp], 600_000);
  { const f = await pf(mS); let a = f.capital + f.totalLockedMm - f.totalIm - E6; if (a > f.capital) a = f.capital; if (a > 0n) await sendTx(conn, funder, wd(mS, a), [mS.kp], 600_000); info("S2.thin", `outsider pair ${U(M)} units (mL long / mS short); mS withdrew $${U(a)} down to IM + $1`); }
  // +6% in clamp-legal steps (maxMove 20 bps per update, one update per slot)
  const target = (100n * E6 * 106n) / 100n; let pushes = 0;
  for (let i = 0; i < 400; i++) {
    const m = await mkt(); if (m.markPrice >= target) break;
    let next = (m.markPrice * 10_019n) / 10_000n; if (next > target) next = target;
    const r = await sendNoPreflight(conn, funder, [L.updateOracle(P, { market: MK, oracleAuth: oracle.publicKey, price: next })], [oracle]);
    if (r.ok) pushes++; else if (r.code !== 104 && r.code !== 126) throw new Error(`updateOracle failed ${r.code} ${r.err}`); else await sleep(300);
  }
  info("S3.oracle", `mark $100 -> $${U((await mkt()).markPrice)} in ${pushes} clamp-legal oracle updates`);
  const fresh = async () => { const m = await mkt(); for (let i = 0; i < 6; i++) { const r = await sendNoPreflight(conn, funder, [L.updateOracle(P, { market: MK, oracleAuth: oracle.publicKey, price: m.markPrice })], [oracle]); if (r.ok) return; await sleep(400); } };
  const liqTok = fTok, m1 = await mkt(), pump = MAXOI - (m1.oiLong - M);
  const at = await go("S4.liq-refill", [L.liquidate(P, VA, { market: MK, portfolio: mS.pfl, liquidatorToken: liqTok, mode: 0 }), tr(mA, mB, pump, L.TRADE_MODE.OPEN)], [mA.kp, mB.kp]);
  info("S4.liq+refill", `ONE tx [Liquidate mS mode 0 (bankrupt: buffer pays, ADL of the long side), mA/mB OPEN ${U(pump)} back to maxOi]: ${at.ok ? "landed" : `failed ${at.code}`} ${at.sig}`);
  if (!at.ok) { await sendTx(conn, funder, [L.liquidate(P, VA, { market: MK, portfolio: mS.pfl, liquidatorToken: liqTok, mode: 0 })], [], 600_000); await fresh(); const mm = await mkt(); await sendTx(conn, funder, [tr(mA, mB, MAXOI - mm.oiLong, L.TRADE_MODE.OPEN)], [mA.kp, mB.kp], 600_000); }
  await fresh();
  const m2 = await mkt(), lenaCap = await capU(lena), danCap = await capU(dan), aliceCap = await capU(alice), ginaCap = await capU(gina);
  row("S5.adl-state", m2.status === L.STATUS.ACTIVE && m2.oiLong === MAXOI && m2.oiShort === MAXOI && lenaCap === 0n && danCap === 0n && !!(await legOf(lena)) && !!(await legOf(dan)) && aliceCap > 0n && ginaCap >= 1n && m2.adlLong !== L.ADL_ONE,
    `status ${m2.statusName}; oiLong ${m2.oiLong} oiShort ${m2.oiShort} (maxOi ${MAXOI}); rawLong ${m2.rawBasisLong} adlLong ${m2.adlLong} (ratio ${(Number(m2.oiLong) / Number(m2.rawBasisLong)).toPrecision(6)}); Lena ${await legStr(lena)}; Dan ${await legStr(dan)}; Gina ${await legStr(gina)}; Alice ${await legStr(alice)}; Carol ${await legStr(carol)}; insurance $${U(m2.insurance)} insFronted $${U(m2.insFronted)} buffer $${U(m2.buffer)} (cumBadDebtPaid $${U(m2.cumBadDebtPaid)})`);
  await cons("the ADL");

  // ---------------------------------------------------------------- D1: insurance exit with the dust present, BEFORE any heal
  const poolNow = async () => L.parseInsPool((await acct(conn, insPool))!), rcNow = async () => L.parseModuleInsReceipt((await acct(conn, RC))!);
  const insExit = async (id: string, shares: bigint, close: boolean) => {
    const r0 = await go(`${id}.request`, [L.insRequestWithdraw(INSM, { ...insArgs, receipt: RC, shares })], []);
    if (!r0.ok) { row(id, false, `RequestWithdraw ${shares} shares failed ${r0.code} (${r0.sig})`); return; }
    const rc = await rcNow(); while (BigInt(await conn.getSlot("confirmed")) < rc.withdrawUnlockSlot) await sleep(1000);
    const m = await mkt(), pool = await poolNow(), pred = L.insQueuedWithdrawPayout(pool, rc, shares, m.insurance).payout, t0 = BigInt((await conn.getTokenAccountBalance(fTok)).value.amount);
    const ixs = [L.insWithdraw(INSM, VA, { ...insArgs, receipt: RC, destToken: fTok, burnShares: shares, minPayout: pred }), ...(close ? [L.insCloseReceipt(INSM, { receipt: RC, owner: O })] : [])];
    const r = await go(`${id}.withdraw`, ixs, []), t1 = BigInt((await conn.getTokenAccountBalance(fTok)).value.amount);
    const mm = await mkt();
    row(id, r.ok && t1 - t0 === pred && (!close || !(await acct(conn, RC))), `market adlLong ${mm.adlLong}${mm.adlLong !== L.ADL_ONE ? " (!= ADL_ONE: ADL haircut on the side)" : ""}, Lena ${await legStr(lena)}, Dan ${await legStr(dan)}: RequestWithdraw ${shares} shares (${r0.sig.slice(0, 12)}…) -> after the ${DELAY}-slot delay Withdraw${close ? " + CloseReceipt" : ""} ${r.ok ? `LANDED ${r.sig}: paid $${U(t1 - t0)} == prediction $${U(pred)}` : `FAILED ${r.code} (${r.sig})`}${close ? `; receipt ${(await acct(conn, RC)) ? "still open" : "closed (rent back)"}` : ""}`);
  };
  { const rc = await rcNow(); await insExit("D1.insurance-withdraw-with-dust-before-heal", rc.shares / 2n, false); }
  await cons("D1");

  // ---------------------------------------------------------------- A0: the lock, before the clear
  const sim = async (ixs: TransactionInstruction[]) => simulate(conn, O, ixs);
  { const r1 = await sim([rf(alice), rf(lena), buy(alice, lena, aliceCap)]), r2 = await sim([rf(alice), rf(lena), tr(lena, alice, 1n, L.TRADE_MODE.CLOSE)]);
    row("A0.lock", r1.code === 121 && r2.code === 103, `before any clear: Alice buys back her whole short (${aliceCap}) from Lena (NETTED) simulates ${r1.name}; CLOSE mode 1 Lena / Alice 1 atom simulates ${r2.name} (Lena's cap is 0)`); }

  // ---------------------------------------------------------------- C: negative controls by a stranger
  const stranger = Keypair.generate();
  await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: stranger.publicKey, lamports: 20_000_000 })]);
  say(`stranger ${stranger.publicKey.toBase58()}: a fresh key, owner of nothing, 0.02 SOL for fees; it is the ONLY signer (and fee payer) of every op 13 below`);
  const clr = (u: User) => L.clearDeadLeg(P, { dex: DEX, market: MK, portfolio: u.pfl });
  for (const [id, u] of [["C1.gina-1000-raw", gina], ["C2.carol-large-long", carol], ["C3.alice-short-unreduced-side", alice], ["C4.mA-prize-scale-long", mA]] as const) {
    const before = { p: h(await acct(conn, u.pfl)), m: h(await acct(conn, MK)) }, cap = await capU(u), ls = await legStr(u);
    const r = await go(id, [clr(u)], [], stranger);
    const after = { p: h(await acct(conn, u.pfl)), m: h(await acct(conn, MK)) };
    row(id, !r.ok && r.code === 118 && cap >= 1n && before.p === after.p && before.m === after.m, `stranger op 13 on ${u.name}'s ${ls} (cap ${cap} >= 1, side oi > 0): sent without preflight -> ${r.ok ? "LANDED" : `failed ${r.code}${r.code === 118 ? " nonzeroOi" : ""}`} (${r.sig}); portfolio + market unchanged`);
  }

  // ---------------------------------------------------------------- A: the dust clear by the stranger
  const snapAll = async () => { const out: Record<string, string> = {}; for (const u of users) out[u.name] = h(await acct(conn, u.pfl)); return out; };
  const dexState = async () => L.parseDex((await acct(conn, DEX))!), splVault = async () => BigInt((await conn.getTokenAccountBalance(VA.vault)).value.amount);
  const clearDust = async (id: string, u: User) => {
    await sendTx(conn, funder, [rf(u)]);   // the clear settles first: refreshed in its own tx so the settle moves nothing
    const p0 = await pf(u), l0 = (await legOf(u))!, m0 = await mkt(), d0 = await dexState(), v0 = await splVault(), others0 = await snapAll(), sol0 = await conn.getBalance(stranger.publicKey, "confirmed"), cap0 = await capU(u);
    const r = await go(id, [clr(u)], [], stranger);
    const p1 = await pf(u), m1 = await mkt(), d1 = await dexState(), v1 = await splVault(), others1 = await snapAll(), sol1 = await conn.getBalance(stranger.publicKey, "confirmed");
    const othersSame = users.filter((x) => x !== u).every((x) => others0[x.name] === others1[x.name]);
    if (isR15) {
      const ok = r.ok && p1.capital === p0.capital + l0.lockedMm && p1.totalLockedMm === p0.totalLockedMm - l0.lockedMm && !p1.legs.some((l) => l.side !== 0 && l.rawBasis > 0n)
        && m1.oiLong === m0.oiLong && m1.oiShort === m0.oiShort && m1.rawBasisLong === m0.rawBasisLong - l0.rawBasis && m1.rawBasisShort === m0.rawBasisShort && m1.adlLong === L.deriveAdl(m0.oiLong, m0.rawBasisLong - l0.rawBasis) && m1.adlShort === m0.adlShort
        && m1.insurance === m0.insurance && m1.buffer === m0.buffer && m1.realizedPool === m0.realizedPool && m1.activeLegs === m0.activeLegs - 1n
        && d1.vaultBalance === d0.vaultBalance && d1.totalCapital === d0.totalCapital && d1.totalInsurance === d0.totalInsurance && d1.totalBuffer === d0.totalBuffer && v1 === v0 && othersSame && sol0 - sol1 <= 10_000;
      row(id, ok, `stranger op 13 on ${u.name}'s DUST ${l0.sideName} raw ${l0.rawBasis} (cap ${cap0}) -> ${r.ok ? `LANDED ${r.sig}` : `FAILED ${r.code} (${r.sig})`}: ${u.name} capital $${U(p0.capital)} -> $${U(p1.capital)} (+ its lockedMm $${U(l0.lockedMm)}), lockedMm $${U(p0.totalLockedMm)} -> $${U(p1.totalLockedMm)}, leg ${p1.legs.some((l) => l.side !== 0 && l.rawBasis > 0n) ? "STILL OPEN" : "flat"}; oiLong ${m0.oiLong} -> ${m1.oiLong} (kept), oiShort ${m0.oiShort} -> ${m1.oiShort}; rawLong ${m0.rawBasisLong} -> ${m1.rawBasisLong} (-${m0.rawBasisLong - m1.rawBasisLong}); adlLong ${m0.adlLong} -> ${m1.adlLong}; insurance / buffer / realizedPool unchanged ${m1.insurance === m0.insurance && m1.buffer === m0.buffer && m1.realizedPool === m0.realizedPool}; activeLegs ${m0.activeLegs} -> ${m1.activeLegs}; Dex V / C / I / B and the SPL vault unchanged ${d1.vaultBalance === d0.vaultBalance && d1.totalCapital === d0.totalCapital && v1 === v0}; every other portfolio byte-identical ${othersSame}; the stranger paid ${sol0 - sol1} lamports (fee only)`);
    } else {
      const same = h(await acct(conn, u.pfl)) === others0[u.name] && m1.rawBasisLong === m0.rawBasisLong && othersSame;
      row(id, !r.ok && r.code === 118 && same, `CONTROL (round-14 core): stranger op 13 on ${u.name}'s DUST ${l0.sideName} raw ${l0.rawBasis} (cap ${cap0}) sent without preflight -> ${r.ok ? `LANDED ${r.sig}` : `failed ${r.code}${r.code === 118 ? " nonzeroOi" : ""} (${r.sig})`}: the side has oi ${m0.oiLong} > 0, the dust stays; nothing moved ${same}`);
    }
  };
  await clearDust("A1.clear-lena-dust", lena);
  await cons("A1");
  await clearDust("A2.clear-dan-dust", dan);
  await cons("A2");
  // Dan (the owner of a dust leg) takes his money home
  { const p = await pf(dan), all = p.capital, tok0 = BigInt((await conn.getTokenAccountBalance(dan.tok)).value.amount);
    const r = await go("A3.dan-withdraws-all", [...((await legOf(dan)) ? [rf(dan)] : []), L.appendLegMarkets(L.withdrawCollateral(P, VA, { portfolio: dan.pfl, owner: dan.kp.publicKey, destToken: dan.tok, amount: p.capital + p.totalLockedMm }), [MK])], [dan.kp]);
    const p1 = await pf(dan), tok1 = BigInt((await conn.getTokenAccountBalance(dan.tok)).value.amount);
    if (isR15) row("A3.dan-withdraws-all", r.ok && p1.capital === 0n && p1.totalLockedMm === 0n && tok1 - tok0 === all, `Dan withdraws EVERYTHING ($${U(all)}) after the clear: ${r.ok ? `LANDED ${r.sig}` : `FAILED ${r.code}`}; portfolio capital $${U(p1.capital)} lockedMm $${U(p1.totalLockedMm)}`);
    else row("A3.dan-withdraws-all", !r.ok && p1.totalLockedMm >= E6, `CONTROL: Dan withdrawing capital + locked ($${U(p.capital + p.totalLockedMm)}) fails ${r.code} (${r.sig}): his minMm $${U(p1.totalLockedMm)} stays locked by the dust leg`); }

  // ---------------------------------------------------------------- B: the counterparty exits
  { const cap = await capU(alice), m0 = await mkt();
    // RefreshLeg only where a leg exists (a flat portfolio answers 125 legNotFound)
    const r = await go("B1.alice-buys-back-from-lena", [rf(alice), ...((await legOf(lena)) ? [rf(lena)] : []), buy(alice, lena, cap)], [alice.kp, lena.kp]);
    const m1 = await mkt();
    if (isR15) row("B1.alice-exits", r.ok && !(await legOf(alice)) && m1.oiShort === m0.oiShort && m1.oiLong === m0.oiLong, `the counterparty: Alice buys back her whole short (${cap}) from Lena (NETTED; Lena flat after the clear -> hand-off, OI unchanged ${m0.oiShort} -> ${m1.oiShort} at maxOi): ${r.ok ? `LANDED ${r.sig}` : `FAILED ${r.code}`}; Alice ${await legStr(alice)}, Lena ${await legStr(lena)}`);
    else row("B1.alice-exits", !r.ok && r.code === 121, `CONTROL: Alice buys back her whole short (${cap}) from Lena (her counterparty, still a dust long): fails ${r.code} (${r.sig})`); }
  await cons("B1");

  // ---------------------------------------------------------------- D2: insurance heal -> withdraw -> close
  { const rc = await rcNow(); await insExit("D2.insurance-heal-withdraw-close", rc.shares, true); }
  await cons("D2");
  const mEnd = await mkt();
  info("END", `market ${mEnd.statusName}: oiLong ${mEnd.oiLong} oiShort ${mEnd.oiShort} rawLong ${mEnd.rawBasisLong} rawShort ${mEnd.rawBasisShort} adlLong ${mEnd.adlLong} activeLegs ${mEnd.activeLegs} insurance $${U(mEnd.insurance)} buffer $${U(mEnd.buffer)}`);
  say(`#192 DUST CHECK (${LABEL}, ${isR15 ? "a653dcf" : "a5dd64b control"}): ${pass} PASS, ${fail} FAIL (state ${STATE})`);
  void writeManifest;
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(L.maskSecrets(`DUST ERR ${String((e as Error)?.stack ?? e)}`).slice(0, 3000)); process.exit(2); });
