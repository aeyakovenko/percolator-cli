/** DEVNET in-place upgrade proof for percolator-lean 9431d62 (tradeCore: the SPREAD PAYER of a mode 1 / 2 / 3 trade
 *  must satisfy requirePortfolioIm afterwards, instead of only "all legs fresh + maintenance margin locked").
 *  Everything here is derived from Program.lean (tradeCore / applyExecSpread / requirePortfolioIm); no external report read.
 *
 *  The hole on <= 911a5fb: a bilateral mode-1 close may use ANY execPrice (unclamped); the spread
 *  qty * |execPrice - mark| is moved between the two portfolios' free collateral. The payer only had to keep its
 *  per-leg maintenance margin locked, so two colluding portfolios could move collateral OUT of a position down to
 *  maintenance margin — the state WithdrawCollateral refuses (107). Modes 2 / 3 (hand-off, spread clamped to maxMove)
 *  allowed a below-IM seller to keep paying spread.
 *
 *    before  (old core) builds the cases with REAL transactions and records simulations of the same instructions:
 *            pair 1: A1 long / B1 short, A1 drained below IM (above MM) by a mode-1 close at an off-mark price [SENT]
 *            pair 2: A2 / B2 — the same drain, only SIMULATED (replayed after the upgrade against the same state)
 *            pair 4: B4 short drained below IM by a mode-1 close above the mark [SENT] (for the mode-3 case)
 *            pair 5: A5 long drained to just above MM [SENT] (the "one AMM fill is not enough" case)
 *            mode 2 / mode 3 partial hand-offs by the below-IM A1 / B4 paying the clamped spread [SIMULATED]
 *    after   (new core) replays every simulation, then walks the exits of the below-IM portfolios:
 *            bilateral mode 1 at the mark / favourable spread / paying spread (partial, large, full), TradeWithMatcher
 *            against the OracleAmm (NETTED + CLOSE; too-small, large-enough, full), deposit-then-reduce; A1 really leaves
 *            through the AMM and withdraws everything; A5 tops up, reduces and leaves; B4 closes at the mark.
 *  Env via scripts/lean-r4-eth-devnet-run.sh (mainnet-shaped mirror). State: $OUT_DIR/im126.json. */
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as fs from "fs";
import {
  PORTFOLIO_SIZE, POS_SCALE, TRADE_MODE, SIDE, initPortfolio, depositCollateral, withdrawCollateral, trade, closeAccount, customFeedWrite, withLegRefresh, realizeFlatLegs,
  oracleAmmTradeFresh, tradeWithMatcher, parseOracleAmmCtx, oracleAmmSlotFor, deriveDexVault, openLegs, type VaultAccounts,
} from "../src/lean/index.js";
import { conn, funder, guard, PROG, send, sim, newAcc, namedKp, kpFile, OUT_DIR, snapshot, sleep, U, mkt, pfl, acct, ok, note, fails, notes, pass, mask, tokBal, CU, type SimResult } from "./_lean-upgrade-lib.js";

const PHASE = process.argv[2] ?? "";
const m = JSON.parse(fs.readFileSync(process.env.LEAN_MANIFEST ?? `${OUT_DIR}/manifest.json`, "utf8"));
const P = PROG.percolator, O = funder.publicKey;
if (m.percolator !== P.toBase58()) throw new Error("manifest is not this mirror");
const DEX = new PublicKey(m.dex), MINT = new PublicKey(m.usdc), MKT = new PublicKey(m.markets.ETH.market), FEED = new PublicKey(m.markets.ETH.ammFeed.account), FEEDP = new PublicKey(m.feedProgram);
const AMM = new PublicKey(m.ammVault.matcherProgram), CTX = new PublicKey(m.ammVault.ctx), LP = new PublicKey(m.ammVault.lpPortfolio);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const FTOK = getAssociatedTokenAddressSync(MINT, O);
const oracle = kpFile(`${OUT_DIR}/oracle-keypair.json`);
const STATE = `${OUT_DIR}/im126.json`;
const st: any = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { pf: {}, sims: {} };
const save = () => fs.writeFileSync(STATE, JSON.stringify(st, null, 1) + "\n");
const opts = { percolator: P, matcher: AMM };
const fresh = async (ixs: TransactionInstruction[]) => [CU(), ...(await withLegRefresh(conn, ixs, opts)).instructions];
/** simulate without the ComputeBudget instructions (the lib's sim() adds its own; a duplicate is rejected) */
const simx = (ixs: TransactionInstruction[]) => sim(ixs.filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId)));
const QTY = 20_000n;                                    // 0.02 ETH per test position (two of them fit the vault's inventory cap)

async function conservation(tag: string) { const s = await snapshot(P, DEX, V.vault); ok(s.conserved && s.inv.ok, `${tag}: conservation @slot ${s.slot} V=$${U(s.dex.vaultBalance)} C=$${U(s.dex.totalCapital)} ${s.inv.problems.join("; ")}`); }
async function mkPf(name: string, usd6: bigint) {
  if (st.pf[name]) return new PublicKey(st.pf[name]);
  const owner = namedKp(`im126-${name}`); const k = await newAcc(PORTFOLIO_SIZE, P);
  await send([initPortfolio(P, { dex: DEX, portfolio: k, owner: owner.publicKey })], [owner]);
  if (usd6 > 0n) await send([depositCollateral(P, V, { portfolio: k, depositor: O, sourceToken: FTOK, amount: usd6 })]);
  st.pf[name] = k.toBase58(); save();
  return k;
}
const own = (name: string) => namedKp(`im126-${name}`);
const pk = (name: string) => new PublicKey(st.pf[name]);
/** margin picture of a portfolio: total collateral (free + locked), IM, MM */
async function margin(name: string) {
  const p = await pfl(pk(name));
  const cap = p.capital + p.totalLockedMm;
  return { p, cap, im: p.totalIm, mm: p.totalMm, line: `${name}: collateral $${U(cap)} (free $${U(p.capital)}), IM $${U(p.totalIm)}, MM $${U(p.totalMm)} => ${p.totalIm === 0n ? "flat" : cap >= p.totalIm ? "AT/ABOVE IM" : cap >= p.totalMm ? `BELOW IM, above MM (${(Number(cap) / Number(p.totalIm) * 100).toFixed(0)}% of IM)` : "BELOW MM"}; legs ${p.legs.map((l) => `${l.sideName} ${l.rawBasis}`).join(",") || "-"}` };
}
/** bilateral Trade between a long and a short portfolio of this test */
const tr = (L: string, S: string, mode: number, qty: bigint, execPrice?: bigint) => trade(P, { dex: DEX, market: MKT, longPortfolio: pk(L), longOwner: own(L).publicKey, shortPortfolio: pk(S), shortOwner: own(S).publicKey, mode, qty, execPrice });
async function open(L: string, S: string, lUsd: bigint, sUsd: bigint) {
  await mkPf(L, lUsd); await mkPf(S, sUsd);
  if (openLegs(await pfl(pk(L))).length === 0) await send(await fresh([tr(L, S, TRADE_MODE.OPEN, QTY)]), [own(L), own(S)]);
}
/** the mode-1 close (qty = 10% of the position) whose spread leaves the payer at `frac` of the way from MM to IM */
async function drainIx(L: string, S: string, payer: "long" | "short", frac: number) {
  const a = await mkt(MKT); const q = QTY / 10n;
  const who = payer === "long" ? L : S;
  const p = await pfl(pk(who));
  const cap = p.capital + p.totalLockedMm;
  const im1 = (p.totalIm * 9n) / 10n, mm1 = (p.totalMm * 9n) / 10n;        // after closing 10%
  const target = mm1 + ((im1 - mm1) * BigInt(Math.round(frac * 100))) / 100n;
  const spread = cap - target;
  const diff = (spread * POS_SCALE) / q;
  // long SELLS in a mode-1 close: execPrice < mark => the long pays; execPrice > mark => the short pays
  const exec = payer === "long" ? a.markPrice - diff : a.markPrice + diff;
  return { ix: tr(L, S, TRADE_MODE.CLOSE, q, exec), spread, exec, mark: a.markPrice, target };
}
const rec = (key: string, r: SimResult) => { st.sims[key] = r.name; save(); return r; };
const keepFeedFresh = async () => {
  const r = await conn.getAccountInfoAndContext(FEED, "confirmed");
  const b = Buffer.from(r.value!.data);
  const maxAge = oracleAmmSlotFor(parseOracleAmmCtx(await acct(CTX)), (await mkt(MKT)).marketId)!.maxFeedAge;
  if ((BigInt(r.context.slot) - b.readBigUInt64LE(24)) * 3n >= maxAge) await send([customFeedWrite(FEEDP, { feed: FEED, authority: oracle.publicKey, price: b.readBigUInt64LE(8), publishSlot: BigInt(r.context.slot) })], [oracle]);
};
/** TradeWithMatcher of a test portfolio against the OracleAmm vault */
const twm = async (name: string, mode: number, takerIsLong: boolean, qty: bigint) => {
  await keepFeedFresh();
  return [CU(), ...(await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: pk(name), taker: own(name).publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MKT, mode, takerIsLong, maxQty: qty } }))];
};
void tradeWithMatcher;

// ============================================================================================ BEFORE (old core)
async function before() {
  const a = await mkt(MKT);
  const N = (QTY * a.markPrice) / POS_SCALE, IM = N / 10n;
  console.log(`  ETH mark $${U(a.markPrice)}; test position ${QTY} = $${U(N)} notional, IM $${U(IM)}, MM $${U((N * 6n) / 100n)}`);
  const thin = IM + 400_000n, fat = 40n * POS_SCALE;
  // pair 1: A1 (thin long) / B1 — the drain is SENT
  await open("A1", "B1", thin, fat);
  console.log(`  ${(await margin("A1")).line}`);
  const d1 = await drainIx("A1", "B1", "long", 0.5);
  const w1 = await simx(await fresh([withdrawCollateral(P, V, { portfolio: pk("A1"), owner: own("A1").publicKey, destToken: FTOK, amount: d1.spread })]));
  ok(w1.code === 107, `WithdrawCollateral of $${U(d1.spread)} from A1 is rejected — ${w1.name} (it would leave A1 below initial margin)`);
  const s1 = rec("drain-A1", await simx(await fresh([d1.ix])));
  ok(s1.ok, `OLD core: mode-1 close of ${QTY / 10n} at execPrice $${U(d1.exec)} (mark $${U(d1.mark)}) moves the SAME $${U(d1.spread)} from A1 to B1 — simulation ${s1.name}`);
  const b0 = (await pfl(pk("B1"))).capital;
  await send(await fresh([d1.ix]), [own("A1"), own("B1")]);
  const m1 = await margin("A1");
  ok(m1.cap < m1.im && m1.cap >= m1.mm && (await pfl(pk("B1"))).capital > b0, `SENT on the old core: ${m1.line}; B1 received the collateral`);
  // pair 2: the same drain, only simulated (replayed after the upgrade)
  await open("A2", "B2", thin, fat);
  const d2 = await drainIx("A2", "B2", "long", 0.5);
  st.replay = { ...(st.replay ?? {}), A2: { exec: d2.exec.toString() } }; save();
  ok(rec("drain-A2", await simx(await fresh([d2.ix]))).ok, `OLD core: the same drain on the untouched pair A2/B2 simulates ok (replayed after the upgrade)`);
  // pair 4: B4 (thin SHORT) drained by a close ABOVE the mark (the buyer = short pays)
  await open("A4", "B4", fat, thin);
  const d4 = await drainIx("A4", "B4", "short", 0.5);
  await send(await fresh([d4.ix]), [own("A4"), own("B4")]);
  const m4 = await margin("B4");
  ok(m4.cap < m4.im && m4.cap >= m4.mm, `SENT on the old core (short side): ${m4.line}`);
  // pair 5: A5 drained to just above maintenance margin
  await open("A5", "B5", thin, fat);
  const d5 = await drainIx("A5", "B5", "long", 0.08);
  await send(await fresh([d5.ix]), [own("A5"), own("B5")]);
  const m5 = await margin("A5");
  ok(m5.cap < m5.im && m5.cap >= m5.mm, `SENT on the old core: ${m5.line}`);
  // modes 2 / 3: a BELOW-IM seller hands off part of its position and pays the (clamped, <= maxMove) spread
  await mkPf("C", fat); await mkPf("D", fat);
  const aa = await mkt(MKT);
  const off = aa.markPrice / 125n;                                                       // 0.8% (inside the 1% clamp)
  const q = QTY / 20n;
  const h2 = trade(P, { dex: DEX, market: MKT, longPortfolio: pk("A1"), longOwner: own("A1").publicKey, shortPortfolio: pk("C"), shortOwner: own("C").publicKey, mode: 2, qty: q, execPrice: aa.markPrice - off });
  const h3 = trade(P, { dex: DEX, market: MKT, longPortfolio: pk("B4"), longOwner: own("B4").publicKey, shortPortfolio: pk("D"), shortOwner: own("D").publicKey, mode: 3, qty: q, execPrice: aa.markPrice + off });
  ok(rec("handoff2-A1", await simx(await fresh([h2]))).ok, `OLD core: mode 2 (long hand-off) of ${q} by the below-IM A1 at 0.8% under the mark (seller pays the spread) simulates ${st.sims["handoff2-A1"]}`);
  ok(rec("handoff3-B4", await simx(await fresh([h3]))).ok, `OLD core: mode 3 (short hand-off) of ${q} by the below-IM B4 at 0.8% over the mark (seller pays the spread) simulates ${st.sims["handoff3-B4"]}`);
  // a small AMM reduce by the below-IM A1 (the taker pays the vault's spread)
  rec("twm-small-A1", await simx(await twm("A1", TRADE_MODE.NETTED, false, 600n)));
  rec("twm-small-A5", await simx(await twm("A5", TRADE_MODE.NETTED, false, 600n)));
  rec("twm-maxfill-A5", await simx(await twm("A5", TRADE_MODE.NETTED, false, 5_000n)));
  console.log(`  OLD core, TradeWithMatcher reduces by below-IM takers (taker pays the spread): A1 sells 600 -> ${st.sims["twm-small-A1"]}; A5 sells 600 -> ${st.sims["twm-small-A5"]}; A5 sells 5000 -> ${st.sims["twm-maxfill-A5"]}`);
  await conservation("im126 before");
}

// ============================================================================================ AFTER (new core)
async function after() {
  const a = await mkt(MKT);
  for (const n of ["A1", "B4", "A5"]) console.log(`  pre-existing: ${(await margin(n)).line}`);
  // ---- (1) the hole is closed
  const exec2 = BigInt(st.replay.A2.exec);
  const r2 = await simx(await fresh([tr("A2", "B2", TRADE_MODE.CLOSE, QTY / 10n, exec2)]));
  ok(st.sims["drain-A2"] === "ok" && r2.code === 107, `mode 1: the collateral-moving close on A2/B2 — OLD core ${st.sims["drain-A2"]}, NEW core ${r2.name}`);
  const off = a.markPrice / 125n, q = QTY / 20n;
  const h2 = trade(P, { dex: DEX, market: MKT, longPortfolio: pk("A1"), longOwner: own("A1").publicKey, shortPortfolio: pk("C"), shortOwner: own("C").publicKey, mode: 2, qty: q, execPrice: a.markPrice - off });
  const h3 = trade(P, { dex: DEX, market: MKT, longPortfolio: pk("B4"), longOwner: own("B4").publicKey, shortPortfolio: pk("D"), shortOwner: own("D").publicKey, mode: 3, qty: q, execPrice: a.markPrice + off });
  const r22 = await simx(await fresh([h2])), r23 = await simx(await fresh([h3]));
  ok(st.sims["handoff2-A1"] === "ok" && r22.code === 107, `mode 2: partial long hand-off by the below-IM A1 paying the spread — OLD core ${st.sims["handoff2-A1"]}, NEW core ${r22.name}`);
  ok(st.sims["handoff3-B4"] === "ok" && r23.code === 107, `mode 3: partial short hand-off by the below-IM B4 paying the spread — OLD core ${st.sims["handoff3-B4"]}, NEW core ${r23.name}`);
  // hand-offs at the mark / with the BUYER paying still work for the below-IM seller
  const h2m = trade(P, { dex: DEX, market: MKT, longPortfolio: pk("A1"), longOwner: own("A1").publicKey, shortPortfolio: pk("C"), shortOwner: own("C").publicKey, mode: 2, qty: q });
  const h2f = trade(P, { dex: DEX, market: MKT, longPortfolio: pk("A1"), longOwner: own("A1").publicKey, shortPortfolio: pk("C"), shortOwner: own("C").publicKey, mode: 2, qty: q, execPrice: a.markPrice + off });
  const h2full = trade(P, { dex: DEX, market: MKT, longPortfolio: pk("A1"), longOwner: own("A1").publicKey, shortPortfolio: pk("C"), shortOwner: own("C").publicKey, mode: 2, qty: (await pfl(pk("A1"))).legs[0].rawBasis, execPrice: a.markPrice - off });
  const [x1, x2, x3] = [await simx(await fresh([h2m])), await simx(await fresh([h2f])), await simx(await fresh([h2full]))];
  ok(x1.ok && x2.ok && x3.ok, `mode 2 by the below-IM A1 still works at the mark (${x1.name}), with the buyer paying (${x2.name}) and as a FULL hand-off paying the spread (${x3.name}: nothing left to margin)`);

  // ---- (2) exits of a portfolio that is ALREADY below IM (above MM)
  console.log("  -- bilateral mode 1 (A1 long vs B1 short) --");
  const legA1 = (await pfl(pk("A1"))).legs[0].rawBasis;
  const c = async (label: string, ix: TransactionInstruction[], want: "ok" | 107) => {
    const r = await simx(await fresh(ix));
    ok(want === "ok" ? r.ok : r.code === want, `${label}: ${r.name}${want === "ok" ? "" : " (insufficientMargin)"}`);
    return r;
  };
  await c("close 5% at the mark (execPrice omitted)", [tr("A1", "B1", TRADE_MODE.CLOSE, QTY / 20n)], "ok");
  await c("close 5% at execPrice == mark", [tr("A1", "B1", TRADE_MODE.CLOSE, QTY / 20n, a.markPrice)], "ok");
  await c("close 5% with a FAVOURABLE spread (A1 sells 1% above the mark, the well-margined B1 pays)", [tr("A1", "B1", TRADE_MODE.CLOSE, QTY / 20n, a.markPrice + a.markPrice / 100n)], "ok");
  await c("close 5% PAYING a 0.25% spread (still below IM afterwards)", [tr("A1", "B1", TRADE_MODE.CLOSE, QTY / 20n, a.markPrice - a.markPrice / 400n)], 107);
  await c("close 60% PAYING a 0.25% spread (the reduce itself brings A1 back to IM)", [tr("A1", "B1", TRADE_MODE.CLOSE, (legA1 * 6n) / 10n, a.markPrice - a.markPrice / 400n)], "ok");
  await c("close 100% PAYING a 0.25% spread (nothing left to margin)", [tr("A1", "B1", TRADE_MODE.CLOSE, legA1, a.markPrice - a.markPrice / 400n)], "ok");
  await c("deposit $2 then close 5% PAYING a 0.25% spread (one transaction)", [depositCollateral(P, V, { portfolio: pk("A1"), depositor: O, sourceToken: FTOK, amount: 2n * POS_SCALE }), tr("A1", "B1", TRADE_MODE.CLOSE, QTY / 20n, a.markPrice - a.markPrice / 400n)], "ok");
  // a REAL partial close at the mark by the below-IM A1
  await send(await fresh([tr("A1", "B1", TRADE_MODE.CLOSE, QTY / 20n)]), [own("A1"), own("B1")]);
  ok((await pfl(pk("A1"))).legs[0].rawBasis === legA1 - QTY / 20n, `SENT: the below-IM A1 reduced ${QTY / 20n} at the mark (${(await margin("A1")).line})`);

  console.log("  -- TradeWithMatcher against the OracleAmm vault (the taker pays the vault's spread) --");
  const amm = async (label: string, name: string, mode: number, qty: bigint, want: "ok" | 107, old?: string) => {
    const r = await simx(await twm(name, mode, false, qty));
    ok(want === "ok" ? r.ok : r.code === want, `${label}: NEW core ${r.name}${old ? ` (OLD core ${old})` : ""}`);
    return r;
  };
  await amm("A1 (below IM) NETTED sell 600 (2%: still below IM afterwards)", "A1", TRADE_MODE.NETTED, 600n, 107, st.sims["twm-small-A1"]);
  {
    // TradeWithMatcher mode CLOSE is a pure mode-1 reduce: it needs the vault to hold the OPPOSITE inventory. Here the vault
    // is flat / on the same side, so CLOSE is 125 legNotFound on EVERY core version (use NETTED); the mode-1 path against
    // a vault that does hold opposite inventory is exercised in the `after2` phase.
    const r = await simx(await twm("A1", TRADE_MODE.CLOSE, false, 600n));
    ok(r.code === 125, `A1 CLOSE 600 while the vault holds no opposite inventory: ${r.name} (pre-existing rule, unrelated to this change)`);
  }
  await amm("A1 (below IM) NETTED sell max fill 7200 (the reduce brings it back to IM)", "A1", TRADE_MODE.NETTED, 7_200n, "ok");
  await amm("A5 (just above MM) NETTED sell 600", "A5", TRADE_MODE.NETTED, 600n, 107, st.sims["twm-small-A5"]);
  const a5max = await amm("A5 (just above MM) NETTED sell 5000 (a 28% reduce is NOT enough to reach IM)", "A5", TRADE_MODE.NETTED, 5_000n, 107, st.sims["twm-maxfill-A5"]);
  void a5max;
  // A5's ways out without a counterparty signature: top up, then reduce through the AMM
  const m5 = await margin("A5");
  const topUp = m5.im - m5.cap + 200_000n;
  const r5 = await simx([CU(), depositCollateral(P, V, { portfolio: pk("A5"), depositor: O, sourceToken: FTOK, amount: topUp }), ...(await twm("A5", TRADE_MODE.NETTED, false, 600n)).slice(1)]);
  ok(r5.ok, `A5: deposit $${U(topUp)} (back to IM) + NETTED sell 600 in one transaction: ${r5.name}`);

  // ---- REAL exits
  // A1 leaves entirely through the AMM (max-fill reduces, each one leaves it at/above IM), withdraws everything, closes the account
  for (let i = 0; i < 8 && openLegs(await pfl(pk("A1"))).length; i++) {
    const left = (await pfl(pk("A1"))).legs[0].rawBasis;
    await send(await twm("A1", TRADE_MODE.NETTED, false, left < 7_200n ? left : 7_200n), [own("A1")]);
    await sleep(1200);
  }
  ok(openLegs(await pfl(pk("A1"))).length === 0, "SENT: the pre-upgrade below-IM A1 closed its whole position through the OracleAmm vault (max-fill NETTED sells)");
  // A5: top up + reduce through the AMM until flat
  await send([depositCollateral(P, V, { portfolio: pk("A5"), depositor: O, sourceToken: FTOK, amount: topUp })]);
  for (let i = 0; i < 8 && openLegs(await pfl(pk("A5"))).length; i++) {
    const left = (await pfl(pk("A5"))).legs[0].rawBasis;
    await send(await twm("A5", TRADE_MODE.NETTED, false, left < 7_200n ? left : 7_200n), [own("A5")]);
    await sleep(1200);
  }
  ok(openLegs(await pfl(pk("A5"))).length === 0, `SENT: A5 (just above MM) topped up $${U(topUp)} and closed its whole position through the OracleAmm vault`);
  // B4 (below-IM short) closes at the mark with its counterparty; the counterparties of the AMM exits close against the LP-held remainder at the mark
  await send(await fresh([tr("A4", "B4", TRADE_MODE.CLOSE, (await pfl(pk("B4"))).legs[0].rawBasis)]), [own("A4"), own("B4")]);
  ok(openLegs(await pfl(pk("B4"))).length === 0, "SENT: the below-IM short B4 closed its whole position bilaterally at the mark");
  await send(await fresh([tr("A2", "B2", TRADE_MODE.CLOSE, QTY)]), [own("A2"), own("B2")]);
  // every test portfolio that is flat now: withdraw ALL and close
  let out = 0n;
  for (const n of Object.keys(st.pf)) {
    const k = pk(n);
    for (let i = 0; i < 3; i++) { const rf = await realizeFlatLegs(conn, k, opts); if (!rf.length) break; await send(rf); }
    const p = await pfl(k);
    if (openLegs(p).length) { note(`${n} still holds ${p.legs.map((l) => `${l.sideName} ${l.rawBasis}`).join(",")} (counterparty of an AMM exit: closed by the mainnet-shape unwind)`); continue; }
    const b0 = await tokBal(FTOK);
    if (p.capital > 0n) await send(await fresh([withdrawCollateral(P, V, { portfolio: k, owner: own(n).publicKey, destToken: FTOK, amount: p.capital })]), [own(n)]);
    const got = (await tokBal(FTOK)) - b0; out += got;
    const q2 = await pfl(k);
    if (q2.legCount === 0 && q2.capital === 0n) { await send([closeAccount(P, { account: k, authority: own(n).publicKey, destination: O })], [own(n)]); ok(got === p.capital, `${n}: withdrew ALL $${U(got)} and closed the account`); }
    else ok(false, `${n}: not closable (capital $${U(q2.capital)}, legs ${q2.legCount})`);
  }
  await conservation("im126 after");
}

/** A below-IM SHORT against a vault that holds the OPPOSITE (long) inventory: TradeWithMatcher takes the bilateral
 *  mode-1 path (both reduce), in CLOSE and NETTED mode. The short is brought below IM the natural way: it keeps
 *  exactly IM and the oracle then moves 0.9% against it. */
async function after2() {
  const { updateOracle } = await import("../src/lean/index.js");
  const lpInv = (await pfl(LP)).legs.find((l) => l.market.equals(MKT));
  ok(!!lpInv && lpInv.side === SIDE.LONG && lpInv.rawBasis > 0n, `the vault holds LONG ${lpInv?.rawBasis} ETH (bought from A1 / A5): a short taker's reduce is a mode-1 trade against it`);
  // B5 withdraws down to IM + $0.02 (allowed), then the mark rises 0.9%
  const b = await margin("B5");
  const excess = b.cap - b.im - 20_000n;
  if (excess > 0n) await send(await fresh([withdrawCollateral(P, V, { portfolio: pk("B5"), owner: own("B5").publicKey, destToken: FTOK, amount: excess })]), [own("B5")]);
  const a = await mkt(MKT);
  const up = a.markPrice + (a.markPrice * 9n) / 1000n;
  await sleep(1500);
  await send([updateOracle(P, { market: MKT, oracleAuth: oracle.publicKey, price: up }), customFeedWrite(FEEDP, { feed: FEED, authority: oracle.publicKey, price: up, publishSlot: BigInt(await conn.getSlot("confirmed")) })], [oracle]);
  await send([(await import("../src/lean/index.js")).refreshLeg(P, { dex: DEX, market: MKT, portfolio: pk("B5") })]);
  const m5 = await margin("B5");
  ok(m5.cap < m5.im && m5.cap >= m5.mm, `after a +0.9% oracle move: ${m5.line}`);
  const t = async (label: string, mode: number, qty: bigint, want: "ok" | 107) => {
    // short holder reducing: CLOSE => takerIsLong false (it holds the short); NETTED => the taker BUYS
    await keepFeedFresh();
    const ixs = [CU(), ...(await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: pk("B5"), taker: own("B5").publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MKT, mode, takerIsLong: mode === TRADE_MODE.NETTED, maxQty: qty } }))];
    const r = await simx(ixs);
    ok(want === "ok" ? r.ok : r.code === want, `${label}: ${r.name}`);
    return ixs;
  };
  await t("B5 (below-IM short) CLOSE 600 against the vault's long (still below IM afterwards)", TRADE_MODE.CLOSE, 600n, 107);
  await t("B5 (below-IM short) NETTED buy 600", TRADE_MODE.NETTED, 600n, 107);
  await t("B5 (below-IM short) NETTED buy max fill 7200 (the reduce brings it back to IM)", TRADE_MODE.NETTED, 7_200n, "ok");
  // REAL: B5 leaves through the vault with CLOSE-mode max fills; B1 (well margined) with NETTED
  for (let i = 0; i < 8 && openLegs(await pfl(pk("B5"))).length; i++) {
    const left = (await pfl(pk("B5"))).legs[0].rawBasis;
    await send(await t(`B5 CLOSE ${left < 7_200n ? left : 7_200n}`, TRADE_MODE.CLOSE, left < 7_200n ? left : 7_200n, "ok"), [own("B5")]);
    await sleep(1200);
  }
  ok(openLegs(await pfl(pk("B5"))).length === 0, "SENT: the below-IM short B5 closed its whole position against the vault with CLOSE-mode max fills (mode-1 path)");
  for (let i = 0; i < 8 && openLegs(await pfl(pk("B1"))).length; i++) {
    const left = (await pfl(pk("B1"))).legs[0].rawBasis;
    await keepFeedFresh();
    await send([CU(), ...(await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: pk("B1"), taker: own("B1").publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MKT, mode: TRADE_MODE.NETTED, takerIsLong: true, maxQty: left < 7_200n ? left : 7_200n } }))], [own("B1")]);
    await sleep(1200);
  }
  ok(openLegs(await pfl(pk("B1"))).length === 0, "SENT: B1 closed its short against the vault (NETTED)");
  for (const n of ["B1", "B5"]) {
    const k = pk(n);
    for (let i = 0; i < 3; i++) { const rf = await realizeFlatLegs(conn, k, opts); if (!rf.length) break; await send(rf); }
    const p = await pfl(k); const b0 = await tokBal(FTOK);
    if (p.capital > 0n) await send(await fresh([withdrawCollateral(P, V, { portfolio: k, owner: own(n).publicKey, destToken: FTOK, amount: p.capital })]), [own(n)]);
    const got = (await tokBal(FTOK)) - b0;
    await send([closeAccount(P, { account: k, authority: own(n).publicKey, destination: O })], [own(n)]);
    ok(got === p.capital && (await conn.getAccountInfo(k, "confirmed")) === null, `${n}: withdrew ALL $${U(got)} and closed the account`);
  }
  const lp2 = (await pfl(LP)).legs.find((l) => l.market.equals(MKT));
  console.log(`  vault ETH inventory now ${lp2 ? (lp2.side === SIDE.LONG ? "+" : "-") + lp2.rawBasis : 0}`);
  await conservation("im126 after2");
}

(async () => {
  await guard();
  console.log(`=== im126 ${PHASE} on ${P.toBase58()} ===`);
  if (PHASE === "before") await before(); else if (PHASE === "after") await after(); else if (PHASE === "after2") await after2(); else throw new Error("phase: before | after | after2");
  console.log(`\nIM126 ${PHASE}: ${pass} ok, ${fails.length} failed${notes.length ? `, ${notes.length} notes` : ""}`);
  if (fails.length) { console.log("FAILED:\n  " + fails.join("\n  ")); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error("ERR", mask(String((e as Error).stack ?? e)).slice(0, 1500)); process.exit(1); });
void SIDE; void Keypair;

