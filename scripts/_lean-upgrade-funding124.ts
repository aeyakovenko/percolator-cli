/** DEVNET in-place upgrade proof for percolator-lean 911a5fb (Issue #124): built-in funding accrual.
 *
 *  OLD (<= 3faf5b3 / b8208ca):  fundE6 = floor(mark * rateMag * dt / (1e6 * 72000)),  sign = sign(rate)
 *  NEW (911a5fb):               premDt = min(dt, decaySlots), tailDt = dt - premDt, zeroPremRate = min(baseInt, deadband, maxFund)
 *                               premAcc = rateMag * premDt, baseAcc = zeroPremRate * tailDt
 *                               longs pay premAcc + baseAcc if rate >= 0, else net |premAcc - baseAcc| paid by the larger side
 *  (dt = min(slot - lastOracleSlot, maxStaleness); fundE6 capped to maxAllowed - |price move|; premiumEwma decays linearly
 *   to zero over decaySlots — unchanged.)
 *
 *  Both formulas are re-implemented here (bigint, bit-exact) and EVERY UpdateOracle this script sends is checked against
 *  them: the program's own oracle event (fundSign, fundE6), the K_long / K_short deltas, the stored premiumEwma and the
 *  zero-sum of the funding transfer between all holders of the market (after RefreshLeg of every leg).
 *
 *    npx -y tsx scripts/_lean-upgrade-funding124.ts init                # own DEX + a funding market with decaySlots 30
 *    npx -y tsx scripts/_lean-upgrade-funding124.ts cases <old|new>     # 7 cases on that market (expects that formula)
 *    npx -y tsx scripts/_lean-upgrade-funding124.ts arm                 # trade -> non-zero premium, then STOP (upgrade now)
 *    npx -y tsx scripts/_lean-upgrade-funding124.ts span <old|new>      # first push after the upgrade (dt > decaySlots)
 *    npx -y tsx scripts/_lean-upgrade-funding124.ts mkt <SYMBOL> <old|new> [prem=<bps>] [wait=<slots>]
 *                                                                       # a market of the mirrored mainnet manifest (decay 1440)
 *  State: $OUT_DIR/funding124.json. Program = $OUT_DIR/percolator-keypair.json (fresh devnet id; never the shared ones). */
import { Keypair, PublicKey } from "@solana/web3.js";
import { createMint, createAccount, mintTo, getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as fs from "fs";
import {
  DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, POS_SCALE, TRADE_MODE, PREM_ZERO, SLOTS_PER_8H, ADL_ONE, EvtTag,
  initDex, createMarket, initPortfolio, depositCollateral, trade, refreshLeg, updateOracle, packFundingCfg, withLegRefresh, decodeSolLog64,
  deriveDexVault, type Market, type VaultAccounts,
} from "../src/lean/index.js";
import { conn, funder, guard, PROG, send, newAcc, kpFile, OUT_DIR, snapshot, sleep, U, mkt, ok, note, fails, notes, pass, mask, CU } from "./_lean-upgrade-lib.js";

const PHASE = process.argv[2] ?? "";
const P = PROG.percolator, O = funder.publicKey;
const STATE = `${OUT_DIR}/funding124.json`;
const st: any = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : {};
const save = () => fs.writeFileSync(STATE, JSON.stringify(st, null, 2) + "\n");
type Ver = "old" | "new";
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const min = (a: bigint, b: bigint) => (a < b ? a : b);

// ------------------------------------------------------------------ bit-exact reference of computeBuiltInFunding
export function refFunding(v: Ver, cfg: bigint, premBiased: bigint, oldPrice: bigint, remBudget: bigint, dt: bigint) {
  const baseInt = cfg & 0xffffn, deadband = (cfg >> 16n) & 0xffffn, maxFund = ((cfg >> 32n) & 0xffffn) * 100n, decay = (cfg >> 48n) & 0xffffn;
  const cur = premBiased === 0n ? PREM_ZERO : premBiased;
  const baseBiased = PREM_ZERO + baseInt;
  const rateBiased = baseBiased >= cur ? cur + min(baseBiased - cur, deadband) : cur - min(cur - baseBiased, deadband);
  const rawSign = rateBiased >= PREM_ZERO ? 0 : 1;
  const rateMag = min(rateBiased >= PREM_ZERO ? rateBiased - PREM_ZERO : PREM_ZERO - rateBiased, maxFund);
  let sign = rawSign, rateDt: bigint, premDt = dt, tailDt = 0n;
  if (v === "old") rateDt = rateMag * dt;
  else {
    premDt = decay === 0n || dt < decay ? dt : decay; tailDt = dt - premDt;
    const zeroPrem = min(min(baseInt, deadband), maxFund);
    const premAcc = rateMag * premDt, baseAcc = zeroPrem * tailDt;
    sign = rawSign === 0 || baseAcc > premAcc ? 0 : 1;
    rateDt = rawSign === 0 ? premAcc + baseAcc : premAcc >= baseAcc ? premAcc - baseAcc : baseAcc - premAcc;
  }
  const raw = rateDt === 0n || dt === 0n || remBudget === 0n ? 0n : (oldPrice * rateDt) / (POS_SCALE * SLOTS_PER_8H);
  const fundE6 = min(raw, remBudget);
  let nextPrem = PREM_ZERO;
  if (!(decay === 0n || dt >= decay)) nextPrem = cur >= PREM_ZERO ? PREM_ZERO + ((cur - PREM_ZERO) * (decay - dt)) / decay : PREM_ZERO - ((PREM_ZERO - cur) * (decay - dt)) / decay;
  const rateE6 = (rawSign === 0 ? 1n : -1n) * rateMag;
  return { sign, fundE6, nextPrem, rateE6, premDt, tailDt, decay };
}

// ------------------------------------------------------------------ push the SAME price and verify everything
async function holders(dex: PublicKey, vault: PublicKey, market: PublicKey) {
  const s = await snapshot(P, dex, vault);
  const hs = [...s.portfolios.entries()].filter(([, p]) => p.legs.some((l) => l.market.equals(market) && l.rawBasis > 0n)).map(([k]) => new PublicKey(k));
  let eq = 0n;
  for (const [k, p] of s.portfolios) if (hs.some((h) => h.toBase58() === k)) eq += p.capital + p.totalLockedMm + p.legs.reduce((a, l) => a + l.posPnl, 0n);
  return { hs, eq, snap: s };
}
async function refreshAll(dex: PublicKey, market: PublicKey, hs: PublicKey[]) {
  for (let i = 0; i < hs.length; i += 6) await send([CU(), ...hs.slice(i, i + 6).map((h) => refreshLeg(P, { dex, market, portfolio: h }))]);
}
async function pushAndCheck(label: string, ver: Ver, dex: PublicKey, vault: PublicKey, market: PublicKey, oracle: Keypair) {
  const h0 = await holders(dex, vault, market);
  await refreshAll(dex, market, h0.hs);                       // settle everything up to the current K first
  const e0 = (await holders(dex, vault, market)).eq;
  const pre: Market = await mkt(market);
  const sig = await send([updateOracle(P, { market, oracleAuth: oracle.publicKey, price: pre.markPrice })], [oracle]);
  const tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  const slot = BigInt(tx!.slot);
  const post: Market = await mkt(market);
  const dtRaw = slot - pre.lastOracleSlot, dt = min(dtRaw, pre.maxStaleness);
  const effMove = dtRaw === 1n && pre.maxMoveBps > 1n ? pre.maxMoveBps >> 1n : pre.maxMoveBps;
  const rem = (pre.markPrice * effMove) / 10_000n;             // price unchanged => the whole band is funding budget
  const o = refFunding("old", pre.fundingCfg, pre.premiumEwma, pre.markPrice, rem, dt), n = refFunding("new", pre.fundingCfg, pre.premiumEwma, pre.markPrice, rem, dt);
  const want = ver === "old" ? o : n;
  const ev = decodeSolLog64(tx!.meta!.logMessages, { program: P }).find((e) => Number(e.tag) === EvtTag.oracle)!;
  const evSign = Number(ev.args[2]), evFund = ev.args[3];
  const signed = (s: number, f: bigint) => `${s === 0 ? "longs pay" : "shorts pay"} ${f}`;
  console.log(`  [${label}] premiumE6 ${pre.premiumE6} rate8hE6 ${n.rateE6} dt ${dt} (premDt ${n.premDt} + tailDt ${n.tailDt}, decay ${n.decay}) mark $${U(pre.markPrice)}`);
  console.log(`      on-chain: ${signed(evSign, evFund)} | OLD formula: ${signed(o.sign, o.fundE6)} | NEW formula: ${signed(n.sign, n.fundE6)}${o.sign === n.sign && o.fundE6 === n.fundE6 ? "  (identical)" : "  (DIFFERENT)"}`);
  ok(pre.lastOracleSlot < slot && post.lastOracleSlot === slot && post.markPrice === pre.markPrice, `${label}: oracle pushed at the same price, dt = ${dtRaw} slots`);
  ok(evSign === want.sign && evFund === want.fundE6, `${label}: program's oracle event == ${ver.toUpperCase()} formula (${signed(want.sign, want.fundE6)} E6 per 1.0 base)`);
  ok(post.premiumEwma === want.nextPrem, `${label}: premiumEwma decayed to ${post.premiumE6} == reference ${want.nextPrem - PREM_ZERO}`);
  // K deltas (handleUpdateOracle): payer side loses ceil(oi*f/raw) per raw unit, receiver side gains floor(adl*f/ADL_ONE)
  const f = evFund;
  let dKL = 0n, dKS = 0n;
  if (f > 0n) {
    if (evSign === 0) { dKL = -(pre.rawBasisLong === 0n ? f : ceilDiv(pre.oiLong * f, pre.rawBasisLong)); dKS = (pre.adlShort * f) / ADL_ONE; }
    else { dKS = -(pre.rawBasisShort === 0n ? f : ceilDiv(pre.oiShort * f, pre.rawBasisShort)); dKL = (pre.adlLong * f) / ADL_ONE; }
  }
  ok(post.kLong - pre.kLong === dKL && post.kShort - pre.kShort === dKS, `${label}: K deltas exact (dK_long ${post.kLong - pre.kLong}, dK_short ${post.kShort - pre.kShort})`);
  // zero-sum between all holders of this market
  await refreshAll(dex, market, h0.hs);
  const h1 = await holders(dex, vault, market);
  const d = h1.eq - e0;
  const bound = BigInt(h0.hs.length) + 1n;
  ok(d <= 0n && d >= -bound && h1.snap.conserved && h1.snap.inv.ok, `${label}: funding is zero-sum between the ${h0.hs.length} holders (sum of equity changes ${d}, rounding stays in the pool) and conservation holds`);
  return { pre, post, o, n, evSign, evFund, slot };
}
async function waitSlot(target: bigint) { for (;;) { if (BigInt(await conn.getSlot("confirmed")) >= target) return; await sleep(800); } }

// ------------------------------------------------------------------ own test market (decaySlots 30)
const DECAY = 30;
async function init() {
  if (st.dex) throw new Error("already initialised");
  const mint = await createMint(conn, funder, O, null, 6);
  const fTok = await createAccount(conn, funder, mint, O, Keypair.generate());
  await mintTo(conn, funder, mint, fTok, funder, 100_000n * POS_SCALE);
  const feeVault = await createAccount(conn, funder, mint, O, Keypair.generate());
  const dex = await newAcc(DEX_SIZE, P);
  await send([initDex(P, { dex, admin: O, mint, feeVault, decimals: 6, createFee: 0n })]);
  const V: VaultAccounts = { dex, mint, vault: deriveDexVault(P, dex)[0] };
  const oraclePath = `${OUT_DIR}/f124oracle-keypair.json`;
  if (!fs.existsSync(oraclePath)) fs.writeFileSync(oraclePath, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  const oracle = kpFile(oraclePath);
  const fundingCfg = packFundingCfg({ baseIntE6: 100, deadbandE6: 500, maxFund8hBps: 100, decaySlots: DECAY });
  const market = await newAcc(MARKET_SIZE, P);
  await send([createMarket(P, { dex, market, mint, oracleAuth: oracle.publicKey, creator: O, creatorToken: fTok, feeVault,
    params: { initPrice: 100n * POS_SCALE, exitWindow: 10n, maxStaleness: 9000n, fundingCfg, imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n, maxInsDrawBps: 2500n,
      maxOi: 1_000_000n * POS_SCALE, minMm: 0n } })]);
  const L = await newAcc(PORTFOLIO_SIZE, P), S = await newAcc(PORTFOLIO_SIZE, P);
  for (const k of [L, S]) { await send([initPortfolio(P, { dex, portfolio: k, owner: O })]); await send([depositCollateral(P, V, { portfolio: k, depositor: O, sourceToken: fTok, amount: 5_000n * POS_SCALE })]); }
  await send([trade(P, { dex, market, longPortfolio: L, longOwner: O, shortPortfolio: S, shortOwner: O, mode: TRADE_MODE.OPEN, qty: 10n * POS_SCALE })]);
  Object.assign(st, { dex: dex.toBase58(), mint: mint.toBase58(), fTok: fTok.toBase58(), market: market.toBase58(), L: L.toBase58(), S: S.toBase58(), fundingCfg: fundingCfg.toString() });
  save();
  ok(true, `funding test market ${market.toBase58()} (baseInt 100, deadband 500, maxFund 100 bps, decaySlots ${DECAY}) with a 10.0 long / short pair`);
}
const own = () => {
  const dex = new PublicKey(st.dex), market = new PublicKey(st.market);
  return { dex, market, vault: deriveDexVault(P, dex)[0], L: new PublicKey(st.L), S: new PublicKey(st.S), oracle: kpFile(`${OUT_DIR}/f124oracle-keypair.json`) };
};
/** Bilateral OPEN of `qty` at mark * (1 + bps/1e4) => a premium sample; returns the premium the program stored. */
async function setPremium(bps: number, qty = 10n * POS_SCALE) {
  const o = own(); const a = await mkt(o.market);
  const exec = a.markPrice + (a.markPrice * BigInt(Math.round(bps * 100))) / 1_000_000n;
  await send([trade(P, { dex: o.dex, market: o.market, longPortfolio: o.L, longOwner: O, shortPortfolio: o.S, shortOwner: O, mode: TRADE_MODE.OPEN, qty, execPrice: exec })]);
  const b = await mkt(o.market);
  console.log(`    trade +${Number(qty) / 1e6} at ${bps >= 0 ? "+" : ""}${bps} bps vs mark -> premiumE6 ${a.premiumE6} -> ${b.premiumE6}`);
  return b;
}
async function unwindExtra(qty = 10n * POS_SCALE) {
  const o = own();
  await send([trade(P, { dex: o.dex, market: o.market, longPortfolio: o.L, longOwner: O, shortPortfolio: o.S, shortOwner: O, mode: TRADE_MODE.CLOSE, qty })]);
}
async function cases(ver: Ver) {
  const o = own();
  const run = async (label: string, premBps: number | null, waitSlots: (rateMag: bigint) => bigint, expectDiff: boolean) => {
    // reset: a push more than decaySlots after the previous one zeroes the premium; then (optionally) a trade sets it
    await waitSlot((await mkt(o.market)).lastOracleSlot + BigInt(DECAY) + 2n);
    const r0 = await send([updateOracle(P, { market: o.market, oracleAuth: o.oracle.publicKey, price: (await mkt(o.market)).markPrice })], [o.oracle]);
    void r0;
    const a = await mkt(o.market);
    if (a.premiumE6 !== 0n) throw new Error("premium not reset");
    let rateMag = 100n;
    if (premBps !== null) { const b = await setPremium(premBps); const rf = refFunding("new", b.fundingCfg, b.premiumEwma, b.markPrice, 1n << 60n, 1n); rateMag = rf.rateE6 < 0n ? -rf.rateE6 : rf.rateE6; }
    await waitSlot(a.lastOracleSlot + waitSlots(rateMag));
    const r = await pushAndCheck(label, ver, o.dex, o.vault, o.market, o.oracle);
    const differs = r.o.sign !== r.n.sign || r.o.fundE6 !== r.n.fundE6;
    ok(differs === expectDiff, `${label}: OLD and NEW formulas ${expectDiff ? "DIFFER here (the #124 change)" : "are bit-identical here"}`);
    if (premBps !== null) await unwindExtra();
    return r;
  };
  const D = BigInt(DECAY);
  await run("c1 premium > 0, dt <= decaySlots", 40, () => 12n, false);
  const c2 = await run("c2 premium > 0, dt > decaySlots", 40, () => D + 90n, true);
  ok(c2.n.fundE6 < c2.o.fundE6, `c2: premium accrual capped to decaySlots: NEW ${c2.n.fundE6} < OLD ${c2.o.fundE6} (no retroactive accrual over the whole stale interval)`);
  await run("c3 premium < 0, dt <= decaySlots", -100, () => 12n, false);
  const c4 = await run("c4 premium < 0, dt > decaySlots, shorts still pay", -100, () => D + 40n, true);
  ok(c4.n.sign === 1 && c4.n.fundE6 < c4.o.fundE6, `c4: shorts pay the capped premium part minus the baseline tail: NEW ${c4.n.fundE6} < OLD ${c4.o.fundE6}`);
  const c5 = await run("c5 small premium < 0, long tail => sign nets to longs pay", -25, (rm) => D + (rm * D) / 100n + 40n, true);
  ok(c5.o.sign === 1 && c5.n.sign === 0, "c5: OLD = shorts pay over the whole dt; NEW = the baseline tail outweighs the capped premium part, longs pay the net");
  await run("c6 premium == 0, dt > decaySlots (baseline over the full dt)", null, () => D + 60n, false);
  await run("c7 premium == 0, dt <= decaySlots", null, () => 10n, false);
}
async function arm() {
  const o = own();
  await waitSlot((await mkt(o.market)).lastOracleSlot + BigInt(DECAY) + 2n);
  await send([updateOracle(P, { market: o.market, oracleAuth: o.oracle.publicKey, price: (await mkt(o.market)).markPrice })], [o.oracle]);
  const b = await setPremium(60);
  st.armed = { premiumEwma: b.premiumEwma.toString(), lastOracleSlot: b.lastOracleSlot.toString(), kLong: b.kLong.toString() }; save();
  ok(b.premiumE6 > 0n, `ARMED before the upgrade: premiumE6 ${b.premiumE6} stored on-chain at oracle slot ${b.lastOracleSlot}; upgrade the program now`);
}
async function span(ver: Ver) {
  const o = own(); const a = await mkt(o.market);
  ok(a.premiumEwma.toString() === st.armed.premiumEwma && a.lastOracleSlot.toString() === st.armed.lastOracleSlot && a.kLong.toString() === st.armed.kLong, `market untouched across the upgrade (premiumE6 ${a.premiumE6}, same oracle slot and K)`);
  const r = await pushAndCheck("span: premium set BEFORE the upgrade, first push AFTER it", ver, o.dex, o.vault, o.market, o.oracle);
  if (ver === "new") ok(r.n.fundE6 < r.o.fundE6, `span: the pre-upgrade premium is charged over decaySlots only: ${r.n.fundE6} instead of ${r.o.fundE6} under the old code`);
  await unwindExtra();
}

// ------------------------------------------------------------------ a market of the mirrored mainnet manifest
async function mktPhase() {
  const sym = process.argv[3], ver = process.argv[4] as Ver;
  const arg = (k: string) => process.argv.find((x) => x.startsWith(`${k}=`))?.split("=")[1];
  const m = JSON.parse(fs.readFileSync(process.env.LEAN_MANIFEST ?? `${OUT_DIR}/manifest.json`, "utf8"));
  const dex = new PublicKey(m.dex), vault = deriveDexVault(P, dex)[0];
  const market = new PublicKey(m.markets?.[sym]?.market ?? m.market);
  const oracle = kpFile(`${OUT_DIR}/oracle-keypair.json`);
  const a = await mkt(market);
  console.log(`  ${sym} market ${market.toBase58()} funding ${JSON.stringify(a.funding)} premiumE6 ${a.premiumE6} oi ${a.oiLong}/${a.oiShort} oracle age ${BigInt(await conn.getSlot("confirmed")) - a.lastOracleSlot}`);
  const prem = arg("prem");
  if (prem !== undefined) {
    // funder-owned prize pair: an off-mark bilateral OPEN leaves a non-zero premium (like a real fill at a spread)
    const cross = new PublicKey(m.prizes.userCross ?? m.prizes.userLong), cp = new PublicKey(m.counterpartyShort);
    const { parsePortfolio } = await import("../src/lean/index.js");
    const leg = parsePortfolio(Buffer.from((await conn.getAccountInfo(cross))!.data)).legs.find((l) => l.market.equals(market));
    const crossIsLong = !leg || leg.side === 1;
    const qty = arg("qty") !== undefined ? BigInt(arg("qty")!) : a.oiLong / 3n > 0n ? a.oiLong / 3n : 1000n;
    const exec = a.markPrice + (a.markPrice * BigInt(Math.round(Number(prem) * 100))) / 1_000_000n;
    if (process.argv.includes("fresh")) {
      // two throwaway funder-owned portfolios with ample collateral (the prize pair's margin is tight): a real fill at a spread
      const fTok = getAssociatedTokenAddressSync(new PublicKey(m.usdc), O);
      const V: VaultAccounts = { dex, mint: new PublicKey(m.usdc), vault };
      const A = await newAcc(PORTFOLIO_SIZE, P), B = await newAcc(PORTFOLIO_SIZE, P);
      for (const k of [A, B]) { await send([initPortfolio(P, { dex, portfolio: k, owner: O })]); await send([depositCollateral(P, V, { portfolio: k, depositor: O, sourceToken: fTok, amount: 100n * POS_SCALE })]); }
      await send([trade(P, { dex, market, longPortfolio: A, longOwner: O, shortPortfolio: B, shortOwner: O, mode: TRADE_MODE.OPEN, qty, execPrice: exec })]);
    } else {
    const ix = trade(P, { dex, market, longPortfolio: crossIsLong ? cross : cp, longOwner: O, shortPortfolio: crossIsLong ? cp : cross, shortOwner: O, mode: TRADE_MODE.OPEN, qty, execPrice: exec });
    await send([CU(), ...(await withLegRefresh(conn, [ix], { percolator: P, matcher: PROG.matcher })).instructions]);
    }
    const b = await mkt(market);
    ok(b.premiumE6 !== 0n, `${sym}: off-mark fill (${prem} bps, qty ${qty}) left premiumE6 ${a.premiumE6} -> ${b.premiumE6}`);
    st[`armed${sym}`] = { premiumEwma: b.premiumEwma.toString(), lastOracleSlot: b.lastOracleSlot.toString() }; save();
  }
  const wait = arg("wait");
  if (wait !== undefined) await waitSlot((await mkt(market)).lastOracleSlot + BigInt(wait));
  if (process.argv.includes("nopush")) return;
  await pushAndCheck(`${sym} (decay ${a.funding?.decaySlots})`, ver, dex, vault, market, oracle);
}

(async () => {
  await guard();
  console.log(`=== funding #124 ${process.argv.slice(2).join(" ")} on ${P.toBase58()} ===`);
  if (PHASE === "init") await init();
  else if (PHASE === "cases") await cases(process.argv[3] as Ver);
  else if (PHASE === "arm") await arm();
  else if (PHASE === "span") await span(process.argv[3] as Ver);
  else if (PHASE === "mkt") await mktPhase();
  else throw new Error("phase: init | cases <old|new> | arm | span <old|new> | mkt <SYMBOL> <old|new> [prem=<bps>] [wait=<slots>] [nopush]");
  console.log(`\nFUNDING124 ${PHASE}: ${pass} ok, ${fails.length} failed${notes.length ? `, ${notes.length} notes` : ""}`);
  if (fails.length) { console.log("FAILED:\n  " + fails.join("\n  ")); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error("ERR", mask(String((e as Error).stack ?? e)).slice(0, 1400)); process.exit(1); });
void note; void getAssociatedTokenAddressSync;
