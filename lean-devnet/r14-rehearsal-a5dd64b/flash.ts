/** DEVNET ONLY (copied from lean-devnet/flash-liq-bc2a0c6/flash.ts for the round-14 rehearsal (via r13-rehearsal-1fe22d9/flash.ts): the frozen a5dd64b ELFs). Flash-loan liquidation test: a keeper with ZERO standing USDC liquidates a
 *  solvent under-margined leg (Liquidate mode 1, takeover) with BORROWED funds inside ONE transaction:
 *    [CU limit] borrow (funder -> keeper ATA, stands in for a flash lender's "borrow" ix) | DepositCollateral (keeper pfl) |
 *    mock-Pyth write + adapter Crank (the oracle push) | Liquidate mode 1 (victim -> keeper pfl, fee -> keeper ATA) |
 *    RefreshLeg of the AMM LP's legs + TradeWithMatcher CLOSE against the OracleAmm (vault LP) | WithdrawCollateral (all
 *    capital) | repay (keeper ATA -> funder, the lender's "repay" ix)
 *  Run through lean-devnet/r14-rehearsal-a5dd64b/fl.sh run lean-devnet/r14-rehearsal-a5dd64b/flash.ts <cmd> (RPC masked).
 *    keeper-setup                      new keeper key (SOL for fees only), its empty ATA and its empty portfolio
 *    alt-setup                         address lookup table of the bed's static accounts + every watched portfolio
 *    info <victim>                     victim leg evaluation, keeper / AMM state, entry-cap room
 *    flash <victim> <borrowUsd> [send] [nopush] [legacy]   build, measure, simulate per step, (send)
 *    loop <victim> <borrowUsd>         (a) repeated partial takeovers (b) split vs full fee (c) 2nd oracle update same slot
 *    safety                            one-tx deposit -> withdraw on the insurance pool, buffer pool, PercolatorVault
 *    pause | resume                    the price driver (targets.json pause flag) */
import { AddressLookupTableAccount, AddressLookupTableProgram, ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as fs from "fs";
import {
  PORTFOLIO_SIZE, SIDE, appendLegMarkets, TRADE_MODE, adapterCrank, depositCollateral, evaluateLeg, initPortfolio, leanErrorName, liquidate, marketState, oracleAmmTradeFresh, parseMarket, parseOracleAmmCtx, parsePvReceipt,
  parsePortfolio, portfolioState, refreshLeg, withdrawCollateral, writeSecretFile, ammEntryCapMaxFill, ammEntryFillIm, PYTH_FEED_IDS,
  insDeposit, insWithdraw, insRequestWithdraw, parseInsPool, MODULE_INS_RECEIPT_SIZE, pvDeposit, pvWithdraw, pvRequestWithdraw, pvLiveMarkIxs, parsePvVault, PV_RECEIPT_SIZE,
} from "../../src/lean/index.js";
import { U, acct, loadKp, parseUsd, sleep } from "../../scripts/_lean-lib.js";
import { clusterClock, mockPythWrite, MOCK_PYTH } from "../../scripts/_r9-liq9-mock.js";
import { ADP, AMM, CFG, CTX, DEX, FEED, KEY_DIR, LP, MANI_PATH, MINT, MK, O, OUT, P, SCRATCH, SYMS, TARGETS_PATH, V, conn, devnet, fTok, funder, mani, say, symOf, watched } from "../../scripts/_r9-liq9-lib.js";

const mulDiv = (a: bigint, b: bigint, d: bigint) => (a * b) / d;
const ST_PATH = `${OUT}/flash-state.json`;
const st: any = fs.existsSync(ST_PATH) ? JSON.parse(fs.readFileSync(ST_PATH, "utf8")) : {};
const save = () => fs.writeFileSync(ST_PATH, JSON.stringify(st, null, 1) + "\n");
const KEEPER_PATH = `${KEY_DIR}/flash-keeper.json`;
const keeper = (): Keypair => loadKp(KEEPER_PATH);
const kTok = () => getAssociatedTokenAddressSync(MINT, keeper().publicKey, false, TOKEN_PROG);
let TOKEN_PROG = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const tokAmt = (b: Buffer | null) => (b && b.length >= 72 ? b.readBigUInt64LE(64) : 0n);
const sideName = (s: number) => (s === SIDE.LONG ? "long" : s === SIDE.SHORT ? "short" : "flat");
const errOf = (err: any): { idx: number | null; code: number | null; text: string } => {
  if (!err) return { idx: null, code: null, text: "OK" };
  const ie = err.InstructionError;
  if (ie && typeof ie[1] === "object" && "Custom" in ie[1]) return { idx: ie[0], code: ie[1].Custom, text: `ix#${ie[0]} custom ${ie[1].Custom} ${leanErrorName(ie[1].Custom)}` };
  if (ie) return { idx: ie[0], code: null, text: `ix#${ie[0]} ${JSON.stringify(ie[1])}` };
  return { idx: null, code: null, text: JSON.stringify(err) };
};

async function initTokenProg() {
  const mi = await conn.getAccountInfo(MINT, "confirmed");
  if (mi) TOKEN_PROG = mi.owner;
}
async function alts(): Promise<AddressLookupTableAccount[]> {
  if (!st.alt) return [];
  const r = await conn.getAddressLookupTable(new PublicKey(st.alt));
  return r.value ? [r.value] : [];
}
/** sizes of the same instruction list as a legacy transaction and as v0 with the lookup table */
function sizes(ixs: TransactionInstruction[], payer: PublicKey, bh: string, lut: AddressLookupTableAccount[]) {
  const t = new Transaction({ feePayer: payer, recentBlockhash: bh }).add(...ixs);
  const msg = t.compileMessage();
  const nSig = msg.header.numRequiredSignatures;
  const legacyMsgLen = msg.serialize().length;
  const legacy = legacyMsgLen + 1 + 64 * nSig;
  const keys = msg.accountKeys.length;
  let v0: number | null = null, v0Static: number | null = null, v0Lookup: number | null = null;
  try {
    const m0 = new TransactionMessage({ payerKey: payer, recentBlockhash: bh, instructions: ixs }).compileToV0Message(lut);
    v0 = m0.serialize().length + 1 + 64 * m0.header.numRequiredSignatures;
    v0Static = m0.staticAccountKeys.length; v0Lookup = m0.addressTableLookups.reduce((a, l) => a + l.writableIndexes.length + l.readonlyIndexes.length, 0);
  } catch (e) { v0 = null; }
  return { legacy, keys, nSig, v0, v0Static, v0Lookup, ixCount: ixs.length };
}
function v0tx(ixs: TransactionInstruction[], payer: PublicKey, bh: string, lut: AddressLookupTableAccount[]) {
  return new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: bh, instructions: ixs }).compileToV0Message(lut));
}
async function simV0(ixs: TransactionInstruction[], payer: PublicKey, watch: PublicKey[] = []) {
  const lut = await alts(), bh = (await conn.getLatestBlockhash("confirmed")).blockhash;
  const tx = v0tx(ixs, payer, bh, lut);
  const r = await conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: watch.length ? { encoding: "base64", addresses: watch.map((k) => k.toBase58()) } : undefined } as any);
  const v: any = r.value;
  const accs: (Buffer | null)[] = (v.accounts ?? []).map((a: any) => (a ? Buffer.from(a.data[0], "base64") : null));
  return { err: v.err, e: errOf(v.err), cu: v.unitsConsumed ?? 0, logs: (v.logs ?? []) as string[], accs };
}
async function setPause(p: boolean) {
  let t: any = {}; try { t = JSON.parse(fs.readFileSync(TARGETS_PATH, "utf8")); } catch { /* none */ }
  t.pause = p; fs.writeFileSync(TARGETS_PATH, JSON.stringify(t) + "\n");
  say(`driver ${p ? "PAUSED" : "resumed"} (${TARGETS_PATH})`);
}
async function waitNewSlotAfterOracle(sym: string) {
  const m = parseMarket((await acct(conn, MK(sym)))!);
  for (let k = 0; k < 60; k++) { const s = BigInt(await conn.getSlot("confirmed")); if (s > m.lastOracleSlot + 1n) return; await sleep(400); }
}

// ------------------------------------------------------------------ setup
async function keeperSetup() {
  await devnet(); await initTokenProg();
  if (!fs.existsSync(KEEPER_PATH)) { const kp = Keypair.generate(); writeSecretFile(KEEPER_PATH, JSON.stringify(Array.from(kp.secretKey))); }
  const k = keeper();
  if (!st.keeperPfl) { const kp = Keypair.generate(); writeSecretFile(`${KEY_DIR}/flash-keeper-pfl.json`, JSON.stringify(Array.from(kp.secretKey))); st.keeperPfl = kp.publicKey.toBase58(); save(); }
  const pflKp = loadKp(`${KEY_DIR}/flash-keeper-pfl.json`), pfl = pflKp.publicKey;
  const ixs: TransactionInstruction[] = [];
  const sol = await conn.getBalance(k.publicKey, "confirmed");
  if (sol < 100_000_000) ixs.push(SystemProgram.transfer({ fromPubkey: O, toPubkey: k.publicKey, lamports: 200_000_000 }));
  ixs.push(createAssociatedTokenAccountIdempotentInstruction(O, kTok(), k.publicKey, MINT, TOKEN_PROG));
  const signers: Keypair[] = [funder];
  if (!(await conn.getAccountInfo(pfl, "confirmed"))) {
    ixs.push(SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: pfl, lamports: await conn.getMinimumBalanceForRentExemption(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
      initPortfolio(P, { dex: DEX, portfolio: pfl, owner: k.publicKey }));
    signers.push(pflKp, k);
  }
  const tx = new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(...ixs);
  tx.sign(...signers);
  const sig = await conn.sendRawTransaction(tx.serialize()); await conn.confirmTransaction(sig, "confirmed");
  say(`SETUP keeper ${k.publicKey.toBase58()} (SOL for fees: ${(await conn.getBalance(k.publicKey, "confirmed")) / 1e9}), ATA ${kTok().toBase58()} (USDC ${U(tokAmt(await acct(conn, kTok())))}), portfolio ${pfl.toBase58()} (rent paid by the funder) | ${sig}`);
  const p = parsePortfolio((await acct(conn, pfl))!);
  say(`  keeper portfolio: owner ${p.owner.toBase58()} capital $${U(p.capital)} legs ${p.legs.length} | token program ${TOKEN_PROG.toBase58()}`);
}
async function altSetup() {
  await devnet(); await initTokenProg();
  const k = keeper(), slot = (await conn.getSlot("confirmed")) - 20;
  const addrs: PublicKey[] = [P, ADP, AMM, MOCK_PYTH, TOKEN_PROG, DEX, MINT, V.vault, CTX(), LP(), new PublicKey(st.keeperPfl), kTok(), fTok, ComputeBudgetProgram.programId,
    ...SYMS.flatMap((s) => [MK(s), CFG(s), FEED(s)]), ...Object.values(watched()).map((x) => new PublicKey(x))];
  const uniq = [...new Map(addrs.map((a) => [a.toBase58(), a])).values()];
  let alt = st.alt ? new PublicKey(st.alt) : null;
  const ixs: TransactionInstruction[] = [];
  if (!alt) { const [ci, a] = AddressLookupTableProgram.createLookupTable({ authority: O, payer: O, recentSlot: slot }); ixs.push(ci); alt = a; }
  const have = st.alt ? ((await conn.getAddressLookupTable(alt)).value?.state.addresses ?? []).map((x) => x.toBase58()) : [];
  const add = uniq.filter((a) => !have.includes(a.toBase58()));
  for (let i = 0; i < add.length || (i === 0 && ixs.length); i += 20) {
    const chunk = add.slice(i, i + 20);
    const batch = i === 0 ? [...ixs] : [];
    if (chunk.length) batch.push(AddressLookupTableProgram.extendLookupTable({ lookupTable: alt, authority: O, payer: O, addresses: chunk }));
    if (!batch.length) break;
    const tx = new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(...batch);
    tx.sign(funder);
    const sig = await conn.sendRawTransaction(tx.serialize()); await conn.confirmTransaction(sig, "confirmed");
    say(`SETUP ALT ${alt.toBase58()} +${chunk.length} addresses | ${sig}`);
  }
  st.alt = alt.toBase58(); save();
  await sleep(2000);
  say(`ALT ${alt.toBase58()} holds ${(await conn.getAddressLookupTable(alt)).value?.state.addresses.length} addresses (keeper ${k.publicKey.toBase58()} is a signer and stays static)`);
}

// ------------------------------------------------------------------ state
async function snap(victimKey: PublicKey) {
  const keys = [victimKey, new PublicKey(st.keeperPfl), LP(), ...SYMS.map((s) => MK(s)), CTX(), kTok(), fTok];
  const infos = await conn.getMultipleAccountsInfo(keys, "confirmed");
  const slot = BigInt(await conn.getSlot("confirmed"));
  const b = (i: number) => Buffer.from(infos[i]!.data);
  const markets = new Map(SYMS.map((s, i) => [MK(s).toBase58(), marketState(MK(s), b(3 + i))]));
  const mk = Object.fromEntries(SYMS.map((s, i) => [s, parseMarket(b(3 + i))]));
  return { slot, victim: parsePortfolio(b(0)), victimSt: portfolioState(victimKey, b(0)), kp: parsePortfolio(b(1)), lp: parsePortfolio(b(2)), lpSt: portfolioState(LP(), b(2)), markets, mk,
    ctx: parseOracleAmmCtx(b(3 + SYMS.length)), kTok: tokAmt(b(4 + SYMS.length)), fTok: tokAmt(b(5 + SYMS.length)) };
}
function capRoom(s: Awaited<ReturnType<typeof snap>>, sym: string) {
  const m = s.mk[sym], slotCfg = s.ctx.slots.find((x: any) => x.marketId === m.marketId)!;
  const lpEq = s.lp.capital + s.lp.totalLockedMm;
  const c = { lpEquity: lpEq, lpTotalIm: s.lp.totalIm, imBps: BigInt(slotCfg.imBps), minMm: BigInt(slotCfg.minMm), refPrice: m.markPrice };
  return { c, slotCfg, room: lpEq / 10n - s.lp.totalIm, maxFill: ammEntryCapMaxFill(c) };
}
async function info(name: string) {
  await devnet(); await initTokenProg();
  const vk = new PublicKey(watched()[name]), s = await snap(vk);
  const leg = s.victimSt.legs.find((l) => l.side !== SIDE.FLAT)!;
  const sym = symOf(leg.market);
  const e = evaluateLeg(s.victimSt, leg.index, s.markets, s.slot + 1n);
  say(`INFO ${name} ${vk.toBase58()} @slot ${s.slot}: ${sym} ${sideName(leg.side)} ${leg.rawBasis} | mark $${U(s.mk[sym].markPrice)} | capital $${U(s.victim.capital)} locked $${U(s.victim.totalLockedMm)} | eq $${U(e.liq.eq)} vs MM $${U(e.liq.mm)} | liquidatable ${e.liq.liquidatable} shortfall(badDebt) $${U(e.liq.settle.badDebt)} takeoverOnly ${e.takeoverOnly} | liqFee (sim) $${U(e.liq.liqFee)} notional $${U(e.notional)}`);
  const lpLeg = s.lp.legs.find((l) => l.market.equals(MK(sym)));
  const r = capRoom(s, sym);
  say(`  AMM LP ${sym} ${lpLeg ? `${lpLeg.sideName} ${lpLeg.rawBasis}` : "flat"} | LP equity $${U(r.c.lpEquity)} totalIm $${U(s.lp.totalIm)} -> entry-cap room (equity/10 - totalIm) $${U(r.room)} = max inventory-increasing fill ${r.maxFill} | slot maxFillQty ${r.slotCfg.maxFillQty} maxInvQty ${r.slotCfg.maxInvQty} imBps ${r.slotCfg.imBps} minMm ${r.slotCfg.minMm}`);
  say(`  keeper ${keeper().publicKey.toBase58()} ATA $${U(s.kTok)} | keeper portfolio capital $${U(s.kp.capital)} legs ${s.kp.legs.length} | funder ATA $${U(s.fTok)}`);
  return { s, leg, sym, e };
}

// ------------------------------------------------------------------ the flash transaction
interface FlashOpts { borrow: bigint; withdraw: bigint | null; repay: boolean; push: boolean; reqQtys?: bigint[]; extraCrank?: boolean; close?: boolean }
async function flashIxs(vk: PublicKey, o: FlashOpts) {
  const k = keeper(), kp = new PublicKey(st.keeperPfl);
  const vp = parsePortfolio((await acct(conn, vk))!), leg = vp.legs.find((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n)!;
  const sym = symOf(leg.market.toBase58()), m = parseMarket((await acct(conn, MK(sym)))!);
  const steps: { name: string; ixs: TransactionInstruction[] }[] = [];
  steps.push({ name: "cu-limit", ixs: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 })] });
  steps.push({ name: "1 borrow (funder -> keeper ATA)", ixs: [createTransferCheckedInstruction(fTok, MINT, kTok(), O, o.borrow, 6, [], TOKEN_PROG)] });
  steps.push({ name: "2 DepositCollateral (keeper portfolio)", ixs: [depositCollateral(P, V, { portfolio: kp, depositor: k.publicKey, sourceToken: kTok(), amount: o.borrow })] });
  if (o.push) {
    const c = await clusterClock(conn);
    const w = () => mockPythWrite({ feed: FEED(sym), authority: O, feedId: PYTH_FEED_IDS[sym], priceE6: m.markPrice, publishTime: c.unixTs, postedSlot: c.slot });
    const crank = () => adapterCrank(ADP, { cfg: CFG(sym), market: MK(sym), feed: FEED(sym), percolator: P });
    steps.push({ name: `3 oracle push: mock-Pyth write ${sym} $${U(m.markPrice)} + adapter Crank`, ixs: [w(), crank()] });
    if (o.extraCrank) steps.push({ name: "3b SECOND oracle update in the same slot (write + Crank)", ixs: [w(), crank()] });
  }
  const qs = o.reqQtys ?? [0n];
  qs.forEach((q, i) => steps.push({ name: `4${qs.length > 1 ? String.fromCharCode(97 + i) : ""} Liquidate mode 1 (takeover${q ? ` reqQty ${q}` : " whole leg"}) ${sym} ${sideName(leg.side)} ${leg.rawBasis}`,
    ixs: [liquidate(P, V, { market: MK(sym), portfolio: vk, liquidatorToken: kTok(), mode: 1, reqQty: q, liqPortfolio: kp, liqOwner: k.publicKey })] }));
  const closeQty = qs.reduce((a, q) => a + (q === 0n ? leg.rawBasis : q), 0n);
  if (o.close !== false) {
    const weLong = leg.side === SIDE.LONG, slip = (m.markPrice * 100n) / 10_000n;
    // the production keeper's rule (src/lean/liquidator.ts planUnload): mode 1 CLOSE (both sides reduce) against OPPOSITE
    // AMM inventory, else mode 4 NETTED (the AMM takes our side: an inventory-INCREASING fill, entry cap 609 / util 603 / 602)
    const lpLeg = parsePortfolio((await acct(conn, LP()))!).legs.find((l) => l.market.equals(MK(sym)) && l.rawBasis > 0n);
    const q = closeQty > leg.rawBasis ? leg.rawBasis : closeQty;
    const reducing = !!lpLeg && lpLeg.side !== leg.side && lpLeg.rawBasis >= q;
    const tr = await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: kp, taker: k.publicKey, lpPortfolio: LP(), matcherProgram: AMM, matcherCtx: CTX(),
      leg: { market: MK(sym), mode: reducing ? TRADE_MODE.CLOSE : TRADE_MODE.NETTED, takerIsLong: reducing ? weLong : !weLong, maxQty: q, limitPrice: weLong ? m.markPrice - slip : m.markPrice + slip } });
    steps.push({ name: `5 close vs OracleAmm: ${tr.length - 1} RefreshLeg (LP legs) + TradeWithMatcher ${reducing ? "mode 1 CLOSE (AMM inventory reduces)" : "mode 4 NETTED (AMM inventory INCREASES)"} ${weLong ? "sell" : "buy"} ${q}`, ixs: tr });
  }
  if (o.withdraw !== null) steps.push({ name: `6 WithdrawCollateral $${U(o.withdraw)}`, ixs: [withdrawCollateral(P, V, { portfolio: kp, owner: k.publicKey, destToken: kTok(), amount: o.withdraw })] });
  if (o.repay) steps.push({ name: `7 repay $${U(o.borrow)} (keeper ATA -> funder)`, ixs: [createTransferCheckedInstruction(kTok(), MINT, fTok, k.publicKey, o.borrow, 6, [], TOKEN_PROG)] });
  return { steps, ixs: steps.flatMap((x) => x.ixs), sym, leg, m };
}
const watchKeys = (vk: PublicKey) => [kTok(), fTok, new PublicKey(st.keeperPfl), vk, LP()];
function describe(accs: (Buffer | null)[]) {
  const kp = accs[2] ? parsePortfolio(accs[2]) : null, vp = accs[3] ? parsePortfolio(accs[3]) : null, lp = accs[4] ? parsePortfolio(accs[4]) : null;
  const legs = (p: any) => p.legs.filter((l: any) => l.rawBasis > 0n).map((l: any) => `${symOf(l.market.toBase58())} ${l.sideName} ${l.rawBasis}`).join(",") || "flat";
  return { kTok: tokAmt(accs[0]), fTok: tokAmt(accs[1]), kCap: kp?.capital ?? 0n, kIm: kp?.totalIm ?? 0n, kLegs: kp ? legs(kp) : "?", vCap: vp?.capital ?? 0n, vLegs: vp ? legs(vp) : "?", lpLegs: lp ? legs(lp) : "?", lpCap: lp?.capital ?? 0n, lpIm: lp?.totalIm ?? 0n };
}
async function flash(name: string, borrowS: string, flags: string[]) {
  await devnet(); await initTokenProg();
  const vk = new PublicKey(watched()[name]), borrow = parseUsd(borrowS), push = !flags.includes("nopush"), send = flags.includes("send");
  const reqF = flags.find((f) => f.startsWith("req=")), reqQtys = reqF ? [BigInt(reqF.slice(4))] : undefined;
  const k = keeper(), lut = await alts();
  const pre = await snap(vk);
  say(`FLASH ${name} ${vk.toBase58()} borrow $${U(borrow)} push ${push} @slot ${pre.slot} | keeper ATA $${U(pre.kTok)}, keeper pfl capital $${U(pre.kp.capital)} legs ${pre.kp.legs.length}`);
  if (push) await waitNewSlotAfterOracle(symOf(pre.victim.legs.find((l) => l.rawBasis > 0n)!.market.toBase58()));
  // pass 1: everything up to the close, to read the keeper portfolio's capital after the close
  const p1 = await flashIxs(vk, { borrow, withdraw: null, repay: false, push, reqQtys });
  const s1 = await simV0(p1.ixs, k.publicKey, watchKeys(vk));
  if (s1.err) {
    say(`PASS-1 (through the close) FAILS: ${s1.e.text} at step ${stepOf(p1.steps, s1.e.idx)}`); for (const l of s1.logs.slice(-25)) say(`   ${l}`);
    if (flags.includes("evidence")) { const fx = await flashIxs(vk, { borrow, withdraw: borrow, repay: true, push, reqQtys }); await sendFail(`full flash tx, withdraw = borrow`, fx.ixs); }
    return { ok: false, e: s1.e, steps: p1.steps, logs: s1.logs };
  }
  const d1 = describe(s1.accs);
  say(`PASS-1 OK ${s1.cu} CU: keeper capital after the close $${U(d1.kCap)} (totalIm $${U(d1.kIm)}, legs ${d1.kLegs}), keeper ATA $${U(d1.kTok)} (= the liquidation fee)`);
  const withdraw = d1.kCap;
  const full = await flashIxs(vk, { borrow, withdraw, repay: true, push, reqQtys });
  const bh = (await conn.getLatestBlockhash("confirmed")).blockhash;
  const sz = sizes(full.ixs, k.publicKey, bh, lut);
  const szNoPush = push ? sizes((await flashIxs(vk, { borrow, withdraw, repay: true, push: false, reqQtys })).ixs, k.publicKey, bh, lut) : null;
  say(`SIZE: ${sz.ixCount} instructions, ${sz.keys} unique accounts, ${sz.nSig} signers | legacy ${sz.legacy} B ${sz.legacy <= 1232 ? "<=" : ">"} 1232 | v0 + ALT ${sz.v0} B (${sz.v0Static} static keys + ${sz.v0Lookup} from the table)${szNoPush ? ` | without the oracle push: legacy ${szNoPush.legacy} B, v0 + ALT ${szNoPush.v0} B, ${szNoPush.keys} accounts` : ""}`);
  // per-step prefix simulations (account deltas per step)
  say(`PER-STEP (prefix simulations, same instruction list):`);
  let prev = describe(await (async () => { const a = await conn.getMultipleAccountsInfo(watchKeys(vk), "confirmed"); return a.map((x) => (x ? Buffer.from(x.data) : null)); })());
  say(`   start           keeper ATA $${U(prev.kTok)} | funder ATA $${U(prev.fTok)} | keeper pfl capital $${U(prev.kCap)} IM $${U(prev.kIm)} [${prev.kLegs}] | victim capital $${U(prev.vCap)} [${prev.vLegs}] | LP capital $${U(prev.lpCap)} IM $${U(prev.lpIm)} [${prev.lpLegs}]`);
  const rows: any[] = [];
  for (let i = 1; i < full.steps.length; i++) {
    const ixs = full.steps.slice(0, i + 1).flatMap((x) => x.ixs);
    const r = await simV0(ixs, k.publicKey, watchKeys(vk));
    if (r.err) { say(`   ${full.steps[i].name}: FAILS ${r.e.text}`); rows.push({ step: full.steps[i].name, err: r.e.text }); break; }
    const d = describe(r.accs);
    say(`   ${full.steps[i].name}: keeper ATA ${dlt(d.kTok, prev.kTok)} -> $${U(d.kTok)} | funder ATA ${dlt(d.fTok, prev.fTok)} | keeper capital ${dlt(d.kCap, prev.kCap)} -> $${U(d.kCap)} IM $${U(d.kIm)} [${d.kLegs}] | victim capital ${dlt(d.vCap, prev.vCap)} [${d.vLegs}] | LP capital ${dlt(d.lpCap, prev.lpCap)} IM $${U(d.lpIm)} [${d.lpLegs}] | ${r.cu} CU cumulative`);
    rows.push({ step: full.steps[i].name, ...Object.fromEntries(Object.entries(d).map(([a, b]) => [a, String(b)])), cu: r.cu });
    prev = d;
  }
  const sFull = await simV0(full.ixs, k.publicKey, watchKeys(vk));
  say(`FULL simulation: ${sFull.e.text}, ${sFull.cu} CU`);
  if (sFull.err) { for (const l of sFull.logs.slice(-30)) say(`   ${l}`); }
  if (!send) return { ok: !sFull.err, e: sFull.e, steps: full.steps, logs: sFull.logs, sz };
  // send (v0 + ALT when the legacy form does not fit)
  const useLegacy = flags.includes("legacy") || (sz.legacy <= 1232 && !lut.length);
  for (let attempt = 0; attempt < 3; attempt++) {
    const bh2 = (await conn.getLatestBlockhash("confirmed")).blockhash;
    let raw: Uint8Array;
    if (useLegacy) { const t = new Transaction({ feePayer: k.publicKey, recentBlockhash: bh2 }).add(...full.ixs); t.sign(k, funder); raw = t.serialize(); }
    else { const t = v0tx(full.ixs, k.publicKey, bh2, sz.legacy <= 1232 && !flags.includes("alt") ? [] : lut); t.sign([k, funder]); raw = t.serialize(); }
    let sig: string;
    try { sig = await conn.sendRawTransaction(raw, { skipPreflight: false, preflightCommitment: "confirmed" }); }
    catch (e: any) { say(`SEND refused in preflight: ${String(e.message).slice(0, 300)}`); const lg = (e.logs ?? []) as string[]; for (const l of lg.slice(-20)) say(`   ${l}`); if (/custom program error: 0x6c/.test(String(e.message))) { say("insufficientFunds on the withdraw (capital moved): re-simulating"); return flash(name, borrowS, flags); } return { ok: false }; }
    await conn.confirmTransaction(sig, "confirmed");
    const tx = await getTxRetry(sig);
    say(`SENT ${sig}: ${tx?.meta?.err ? "FAILED " + errOf(tx.meta.err).text : "SUCCESS"} | slot ${tx?.slot} | ${tx?.meta?.computeUnitsConsumed} CU of 1,400,000 | fee ${tx?.meta?.fee} lamports | wire size ${raw.length} B (${useLegacy ? "legacy" : "v0" + (tx?.transaction.message.addressTableLookups?.length ? " + ALT" : "")}) | ${tx?.transaction.message.staticAccountKeys.length} static keys + ${(tx?.meta?.loadedAddresses?.writable.length ?? 0) + (tx?.meta?.loadedAddresses?.readonly.length ?? 0)} loaded`);
    say(`LOGS:`); for (const l of tx?.meta?.logMessages ?? []) say(`   ${l}`);
    const post = await snap(vk);
    const kNet = post.kTok - pre.kTok;
    say(`RESULT keeper ATA $${U(pre.kTok)} -> $${U(post.kTok)} (net ${dlt(post.kTok, pre.kTok)}) | keeper portfolio capital $${U(pre.kp.capital)} -> $${U(post.kp.capital)}, legs ${post.kp.legs.filter((l) => l.rawBasis > 0n).length} | funder ATA ${dlt(post.fTok, pre.fTok)} | victim legs ${post.victim.legs.filter((l) => l.rawBasis > 0n).length} capital $${U(pre.victim.capital)} -> $${U(post.victim.capital)} | keeper net ${kNet >= 0n ? ">= 0 OK" : "< 0 !!"}`);
    st.runs = [...(st.runs ?? []), { name, sig, at: new Date().toISOString(), kNet: String(kNet), cu: tx?.meta?.computeUnitsConsumed, size: raw.length, rows }]; save();
    return { ok: !tx?.meta?.err, sig };
  }
}

async function getTxRetry(sig: string) {
  for (let i = 0; i < 30; i++) { const tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }); if (tx) return tx; await sleep(1000); }
  return null;
}
async function showTx(sig: string) {
  await devnet();
  const tx = await getTxRetry(sig);
  if (!tx) { say(`no transaction ${sig}`); return; }
  const m = tx.transaction.message, keys = [...m.staticAccountKeys, ...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
  const raw = (await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }))!;
  say(`TX ${sig}: ${tx.meta?.err ? "FAILED " + errOf(tx.meta.err).text : "SUCCESS"} | slot ${tx.slot} | version ${tx.version} | ${tx.meta?.computeUnitsConsumed} CU of 1,400,000 limit | fee ${tx.meta?.fee} lamports | ${m.header.numRequiredSignatures} signatures | ${m.staticAccountKeys.length} static account keys + ${keys.length - m.staticAccountKeys.length} loaded from ALTs | ${m.compiledInstructions.length} top-level instructions`);
  void raw;
  say(`ACCOUNTS:`); keys.forEach((k, i) => say(`   [${i}] ${k.toBase58()}`));
  say(`TOKEN BALANCES (pre -> post):`);
  for (const pre of tx.meta?.preTokenBalances ?? []) { const post = tx.meta?.postTokenBalances?.find((x) => x.accountIndex === pre.accountIndex); say(`   ${keys[pre.accountIndex].toBase58()} owner ${pre.owner}: ${pre.uiTokenAmount.uiAmountString} -> ${post?.uiTokenAmount.uiAmountString}`); }
  const ptx: any = await conn.getParsedTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  say(`TOKEN TRANSFERS per top-level instruction (top-level + inner, jsonParsed):`);
  (ptx?.transaction.message.instructions ?? []).forEach((ix: any, i: number) => {
    const inner = (ptx.meta.innerInstructions ?? []).find((x: any) => x.index === i)?.instructions ?? [];
    const tr = [ix, ...inner].filter((x: any) => x.parsed && /transfer/.test(x.parsed.type)).map((x: any) => `${x.parsed.info.source.slice(0, 6)}->${x.parsed.info.destination.slice(0, 6)} ${x.parsed.info.tokenAmount?.uiAmountString ?? x.parsed.info.amount}`);
    say(`   ix#${i} ${ix.programId.toBase58().slice(0, 8)}${ix.parsed ? " " + ix.parsed.type : ""}: ${tr.join(", ") || "-"}`);
  });
  say(`LOGS:`); for (const l of tx.meta?.logMessages ?? []) say(`   ${l}`);
}

/** SETUP for the entry-cap case: the FUNDER's own vault LP receipt withdraws ~<usd> (RequestWithdrawVault, wait the
 *  queue, WithdrawVault) so that the LP's equity / 10 comes close to its totalIm */
async function vaultTrim(usdS: string, phase: string) {
  await devnet(); await initTokenProg();
  const PV = new PublicKey(mani.percolatorVault), vault = new PublicKey(mani.ammVault.vault.state), rc = new PublicKey(mani.ammVault.vault.receipt);
  const lp = parsePortfolio((await acct(conn, LP()))!), legs = lp.legs.filter((l) => l.rawBasis > 0n).map((l) => l.market), syms = legs.map((m) => symOf(m.toBase58()));
  const vs = parsePvVault((await acct(conn, vault))!);
  const c = await clusterClock(conn), marks = await Promise.all(syms.map(async (x) => parseMarket((await acct(conn, MK(x)))!).markPrice));
  const live = [...syms.map((x, i) => mockPythWrite({ feed: FEED(x), authority: O, feedId: PYTH_FEED_IDS[x], priceE6: marks[i], publishTime: c.unixTs, postedSlot: c.slot })),
    ...pvLiveMarkIxs(ADP, P, syms.map((x) => ({ market: MK(x), adapterCfg: CFG(x), feed: FEED(x) }))), ...legs.map((m) => refreshLeg(P, { dex: DEX, market: m, portfolio: LP() }))];
  const mv = { vault, receipt: rc, owner: O, vaultPortfolio: LP(), percolatorProgram: P, openLegMarkets: legs } as any;
  const eq = lp.capital + lp.totalLockedMm;
  let ixs: TransactionInstruction[];
  if (phase === "request") {
    const shares = (parseUsd(usdS) * vs.totalShares) / eq;
    ixs = [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...live, pvRequestWithdraw(PV, { ...mv, shares })];
    say(`SETUP vault-trim request ${shares} shares (~$${usdS} at equity $${U(eq)} / ${vs.totalShares} shares)`);
  } else {
    const r = parsePvReceipt((await acct(conn, rc))!);
    const now = BigInt(await conn.getSlot("confirmed"));
    if (now < r.withdrawUnlockSlot) { say(`queued ${r.pendingWithdrawShares} shares unlock at slot ${r.withdrawUnlockSlot} (now ${now})`); return; }
    ixs = [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...live, pvWithdraw(PV, V, { ...mv, destToken: fTok, burnShares: r.pendingWithdrawShares, spotAlign: { ammCtx: CTX(), feeds: syms.map((x) => FEED(x)) } })];
    say(`SETUP vault-trim withdraw ${r.pendingWithdrawShares} queued shares (exit cap $${U(r.exitCapPayout)})`);
  }
  const tx = new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(...ixs);
  tx.sign(funder);
  const sig = await conn.sendRawTransaction(tx.serialize()); await conn.confirmTransaction(sig, "confirmed");
  const r2 = parsePvReceipt((await acct(conn, rc))!), lp2 = parsePortfolio((await acct(conn, LP()))!);
  say(`  ${sig} | receipt shares ${r2.shares} queued ${r2.pendingWithdrawShares} unlock ${r2.withdrawUnlockSlot} | LP capital $${U(lp2.capital)} + locked $${U(lp2.totalLockedMm)}, totalIm $${U(lp2.totalIm)} -> entry-cap room $${U((lp2.capital + lp2.totalLockedMm) / 10n - lp2.totalIm)}`);
}

/** SIZE ONLY (nothing simulated or sent): the same flash list against a TWO-LEG cross victim (the bed's cross prize,
 *  long BTC + short ETH; liquidating its BTC leg): the sibling's RefreshLeg goes before the Liquidate and the sibling's
 *  Market trails it; variants with / without an oracle push of the target market and of the sibling market */
async function sizeCross() {
  await devnet(); await initTokenProg();
  const vk = new PublicKey(watched().cross), k = keeper(), lut = await alts(), bh = (await conn.getLatestBlockhash("confirmed")).blockhash;
  const vp = parsePortfolio((await acct(conn, vk))!), legs = vp.legs.filter((l) => l.rawBasis > 0n);
  const tgt = legs[0], sib = legs[1], tSym = symOf(tgt.market.toBase58()), sSym = symOf(sib.market.toBase58());
  const c = await clusterClock(conn);
  const push = async (x: string) => { const m = parseMarket((await acct(conn, MK(x)))!); return [mockPythWrite({ feed: FEED(x), authority: O, feedId: PYTH_FEED_IDS[x], priceE6: m.markPrice, publishTime: c.unixTs, postedSlot: c.slot }), adapterCrank(ADP, { cfg: CFG(x), market: MK(x), feed: FEED(x), percolator: P })]; };
  for (const [label, pT, pS] of [["no push", false, false], ["push target only", true, false], ["push target + sibling", true, true]] as const) {
    const f = await flashIxs(vk, { borrow: 50_000_000n, withdraw: 50_000_000n, repay: true, push: false });
    const ixs: TransactionInstruction[] = [];
    for (const st0 of f.steps) {
      if (st0.name.startsWith("4")) {
        if (pT) ixs.push(...await push(tSym));
        if (pS) ixs.push(...await push(sSym));
        ixs.push(refreshLeg(P, { dex: DEX, market: sib.market, portfolio: vk }));
        ixs.push(appendLegMarkets(st0.ixs[0], [sib.market]));
      } else ixs.push(...st0.ixs);
    }
    const sz = sizes(ixs, k.publicKey, bh, lut);
    say(`SIZE two-leg cross victim (${tSym} leg taken, ${sSym} sibling refreshed + trailing), ${label}: ${sz.ixCount} ix, ${sz.keys} accounts | legacy ${sz.legacy} B ${sz.legacy <= 1232 ? "fits" : "DOES NOT FIT"} (1232) | v0 + ALT ${sz.v0} B`);
  }
}
const dlt = (a: bigint, b: bigint) => `${a - b >= 0n ? "+" : "-"}$${U(a - b >= 0n ? a - b : b - a)}`;
function stepOf(steps: { name: string; ixs: TransactionInstruction[] }[], idx: number | null) {
  if (idx === null) return "?";
  let n = 0; for (const s of steps) { if (idx < n + s.ixs.length) return `"${s.name}" (ix#${idx})`; n += s.ixs.length; }
  return `ix#${idx}`;
}

// ------------------------------------------------------------------ loop cases
async function sendFail(label: string, ixs: TransactionInstruction[]) {
  const k = keeper(), lut = await alts(), bh = (await conn.getLatestBlockhash("confirmed")).blockhash, t = v0tx(ixs, k.publicKey, bh, lut);
  t.sign([k, funder]);
  try {
    const sig = await conn.sendRawTransaction(t.serialize(), { skipPreflight: true });
    await conn.confirmTransaction(sig, "confirmed");
    const tx = await getTxRetry(sig);
    say(`   on-chain evidence (${label}): ${sig} -> ${!tx ? "NOT FOUND" : tx.meta?.err ? errOf(tx.meta.err).text : "SUCCESS (!)"}, ${tx?.meta?.computeUnitsConsumed} CU`);
    return sig;
  } catch (e: any) { say(`   send failed: ${String(e.message).slice(0, 200)}`); return null; }
}
async function loop(name: string, borrowS: string) {
  await devnet(); await initTokenProg();
  const vk = new PublicKey(watched()[name]), borrow = parseUsd(borrowS), k = keeper();
  const { leg, sym, e } = await info(name);
  const rawB = leg.rawBasis, base = tokAmt(await acct(conn, kTok()));
  say(`keeper ATA before the loop cases: $${U(base)} (left from earlier runs; every fee below is the ATA balance after the case minus this)`);
  await waitNewSlotAfterOracle(sym);
  const feeOf = async (reqQtys: bigint[], extra: Partial<FlashOpts> = {}) => {
    const f = await flashIxs(vk, { borrow, withdraw: null, repay: false, push: true, reqQtys, close: false, ...extra });
    const r = await simV0(f.ixs, k.publicKey, watchKeys(vk));
    const d = describe(r.accs); d.kTok -= base;
    return { r, d, f, at: stepOf(f.steps, r.e.idx) };
  };
  say(`LOOP (a): repeated mode-1 partial takeovers of the same leg in ONE transaction (rawBasis ${rawB}; sim liqFee of the whole leg $${U(e.liq.liqFee)})`);
  const out: any = { a: [], b: [], c: null };
  for (const pct of [1n, 5n, 10n, 25n, 40n, 50n, 60n, 75n, 90n]) {
    const q = (rawB * pct) / 100n;
    if (q <= 0n) continue;
    const one = await feeOf([q]);
    const two = await feeOf([q, q]);
    say(`   reqQty ${q} (${pct}%): ONE partial -> ${one.r.err ? `FAILS ${one.r.e.text} at ${one.at}` : `OK fee $${U(one.d.kTok)}, victim left [${one.d.vLegs}], keeper [${one.d.kLegs}]`} | TWO back to back -> ${two.r.err ? `FAILS ${two.r.e.text} at ${two.at}` : `OK (!) fee $${U(two.d.kTok)}`}`);
    out.a.push({ q: String(q), pct: String(pct), one: one.r.err ? one.r.e.text : `OK fee ${one.d.kTok}`, oneAt: one.at, two: two.r.err ? two.r.e.text : `OK fee ${two.d.kTok}`, twoAt: two.at });
  }
  // smallest single partial the program accepts (#107: the remainder must be healthy after the fee)
  let lo = 1n, hi = rawB - 1n;
  if (!(await feeOf([hi])).r.err) { while (lo < hi) { const mid = (lo + hi) / 2n; if ((await feeOf([mid])).r.err) lo = mid + 1n; else hi = mid; } }
  const qMin = lo, qm = await feeOf([qMin]), qm1 = await feeOf([qMin - 1n]), qm2 = await feeOf([qMin, 1n]), qmRest = await feeOf([qMin, 0n]);
  say(`   smallest accepted partial: reqQty ${qMin} of ${rawB} (${(Number(qMin) * 100 / Number(rawB)).toFixed(1)}%) fee $${U(qm.d.kTok)} | reqQty ${qMin - 1n}: ${qm1.r.e.text} | then reqQty 1 again: ${qm2.r.err ? qm2.r.e.text + " at " + qm2.at : "OK (!)"} | then the rest (reqQty 0): ${qmRest.r.err ? qmRest.r.e.text + " at " + qmRest.at : "OK (!)"}`);
  out.qMin = { qMin: String(qMin), fee: String(qm.d.kTok), below: qm1.r.e.text, again1: qm2.r.err ? qm2.r.e.text : "OK", rest: qmRest.r.err ? qmRest.r.e.text : "OK" };
  const firstOkPair = out.a.find((x: any) => x.one.startsWith("OK"));
  if (firstOkPair) { const q = BigInt(firstOkPair.q); await sendFail(`(a) two partials of ${q}`, (await flashIxs(vk, { borrow, withdraw: null, repay: false, push: true, reqQtys: [q, q], close: false })).ixs); }
  say(`LOOP (b): split the closed size into N pieces vs ONE full close (reqQty 0), fee to the keeper's ATA`);
  const fullR = await feeOf([0n]);
  say(`   full close (reqQty 0): ${fullR.r.err ? `FAILS ${fullR.r.e.text}` : `fee $${U(fullR.d.kTok)} (${fullR.d.kTok} micro-USDC)`}`);
  out.b.push({ n: 1, res: fullR.r.err ? fullR.r.e.text : String(fullR.d.kTok) });
  for (const n of [2n, 3n, 4n, 8n]) {
    const pieces = Array.from({ length: Number(n) }, (_, i) => (i < Number(n) - 1 ? rawB / n : rawB - (rawB / n) * (n - 1n)));
    const r = await feeOf(pieces);
    const firstPiece = await feeOf([pieces[0]]);
    say(`   N=${n} pieces ${pieces.join("+")}: ${r.r.err ? `FAILS ${r.r.e.text} at ${r.at}` : `OK fee $${U(r.d.kTok)}`} | the first piece alone: ${firstPiece.r.err ? `FAILS ${firstPiece.r.e.text}` : `fee $${U(firstPiece.d.kTok)} (${firstPiece.d.kTok}); pro-rata share of the full fee ${fullR.r.err ? "?" : (fullR.d.kTok * pieces[0]) / rawB}`}`);
    out.b.push({ n: String(n), pieces: pieces.map(String), res: r.r.err ? `${r.r.e.text} at ${r.at}` : String(r.d.kTok), first: firstPiece.r.err ? firstPiece.r.e.text : String(firstPiece.d.kTok) });
  }
  say(`LOOP (c): a SECOND oracle update (mock write + adapter Crank) in the same slot / transaction`);
  const c = await feeOf([0n], { extraCrank: true });
  say(`   [write, Crank, write, Crank, Liquidate]: ${c.r.err ? `FAILS ${c.r.e.text} at ${c.at}` : "OK (!)"}`);
  for (const l of c.r.logs.filter((x) => /Program log|failed|custom/i.test(x)).slice(-8)) say(`      ${l}`);
  out.c = c.r.err ? `${c.r.e.text} at ${c.at}` : "OK";
  await sendFail("(c) second oracle update", c.f.ixs);
  st.loop = { ...(st.loop ?? {}), [name]: out }; save();
}

// ------------------------------------------------------------------ safety: one-tx deposit -> withdraw on the pools and the vault
async function safety() {
  await devnet(); await initTokenProg();
  const INSM = new PublicKey(mani.insuranceModule), PV = new PublicKey(mani.percolatorVault);
  const k = keeper(), amt = 5_000_000n;
  const fund = createTransferCheckedInstruction(fTok, MINT, kTok(), O, amt, 6, [], TOKEN_PROG);
  const res: any[] = [];
  for (const [kind, label] of [[0, "INSURANCE"], [1, "BUFFER"]] as const) {
    const s = "BTC", poolKey = new PublicKey(kind === 0 ? mani.markets[s].insPool : mani.markets[s].bufPool), pool = parseInsPool((await acct(conn, poolKey))!);
    const rc = Keypair.generate();
    const mv = { market: MK(s), receipt: rc.publicKey, owner: k.publicKey, percolatorProgram: P, poolCooldownSlots: pool.cooldownSlots, poolWithdrawDelaySlots: pool.withdrawDelaySlots, poolKind: kind } as const;
    const create = SystemProgram.createAccount({ fromPubkey: k.publicKey, newAccountPubkey: rc.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM });
    const dep = insDeposit(INSM, V, { ...mv, sourceToken: kTok(), amount: amt, minShares: 1n, receiptSigner: true });
    const shares = (amt * pool.totalShares) / 1n; // upper bound; the program burns what the receipt holds
    for (const [variant, tail] of [["deposit -> Withdraw", [insWithdraw(INSM, V, { ...mv, destToken: kTok(), burnShares: 1000n })]],
      ["deposit -> RequestWithdraw -> Withdraw", [insRequestWithdraw(INSM, { ...mv, shares: 1000n }), insWithdraw(INSM, V, { ...mv, destToken: kTok(), burnShares: 1000n })]]] as const) {
      const ixs = [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), fund, create, dep, ...tail];
      const r = await simSigned(ixs, [k, funder, rc]);
      const where = r.e.idx === null ? "" : ["cu", "fund", "create receipt", "Deposit", ...tail.map((t, i) => (tail.length === 2 && i === 0 ? "RequestWithdraw" : "Withdraw"))][r.e.idx];
      say(`SAFETY ${label} pool ${s} (cooldown ${pool.cooldownSlots}, withdrawDelay ${pool.withdrawDelaySlots} slots): ${variant} in one tx -> ${r.err ? `REFUSED ${r.e.text} at ${where}` : "SUCCEEDS (!)"} | ${r.logs.filter((l) => /Program log/.test(l)).slice(-3).join(" / ")}`);
      res.push({ what: `${label} ${variant}`, res: r.err ? `${r.e.text} at ${where}` : "OK", delay: String(pool.withdrawDelaySlots), cooldown: String(pool.cooldownSlots) });
      if (r.err && variant.includes("Request")) await sendSignedNoPreflight(`${label} ${variant}`, ixs, [k, funder, rc]);
    }
    void shares;
  }
  // PercolatorVault: live mark (adapter cranks of the vault's legs), LP leg refreshes, deposit onto a fresh receipt, request, withdraw
  const vault = new PublicKey(mani.ammVault.vault.state), vs = parsePvVault((await acct(conn, vault))!);
  const lp = parsePortfolio((await acct(conn, LP()))!), legs = lp.legs.filter((l) => l.rawBasis > 0n).map((l) => l.market);
  const syms = legs.map((m) => symOf(m.toBase58()));
  const c = await clusterClock(conn);
  const marks = await Promise.all(syms.map(async (s) => parseMarket((await acct(conn, MK(s)))!).markPrice));
  const writes = syms.map((s, i) => mockPythWrite({ feed: FEED(s), authority: O, feedId: PYTH_FEED_IDS[s], priceE6: marks[i], publishTime: c.unixTs, postedSlot: c.slot }));
  const lm = pvLiveMarkIxs(ADP, P, syms.map((s) => ({ market: MK(s), adapterCfg: CFG(s), feed: FEED(s) })));
  const refreshes = legs.map((m) => refreshLeg(P, { dex: DEX, market: m, portfolio: LP() }));
  const rc = Keypair.generate();
  const mv = { vault, receipt: rc.publicKey, owner: k.publicKey, vaultPortfolio: LP(), percolatorProgram: P, openLegMarkets: legs } as any;
  const spotAlign = legs.length ? { ammCtx: CTX(), feeds: syms.map((s) => FEED(s)) } : undefined;
  const create = SystemProgram.createAccount({ fromPubkey: k.publicKey, newAccountPubkey: rc.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(PV_RECEIPT_SIZE), space: PV_RECEIPT_SIZE, programId: PV });
  const dep = pvDeposit(PV, V, { ...mv, sourceToken: kTok(), amount: amt, receiptSigner: true, spotAlign });
  const est = mulDiv(amt, vs.totalShares, lp.capital + lp.totalLockedMm) / 2n;
  for (const [variant, tail] of [["DepositVault -> WithdrawVault", [pvWithdraw(PV, V, { ...mv, destToken: kTok(), burnShares: est, spotAlign })]],
    ["DepositVault -> RequestWithdrawVault -> WithdrawVault", [pvRequestWithdraw(PV, { ...mv, shares: est }), pvWithdraw(PV, V, { ...mv, destToken: kTok(), burnShares: est, spotAlign })]]] as const) {
    const ixs = [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), fund, ...writes, ...lm, ...refreshes, create, dep, ...tail];
    const r = await simSigned(ixs, [k, funder, rc]);
    const names = ["cu", "fund", ...writes.map(() => "mock write"), ...lm.map(() => "live mark"), ...refreshes.map(() => "RefreshLeg LP"), "create receipt", "DepositVault", ...(tail.length === 2 ? ["RequestWithdrawVault", "WithdrawVault"] : ["WithdrawVault"])];
    say(`SAFETY PercolatorVault (lockup ${vs.lockupSlots}, withdrawDelay ${vs.withdrawDelaySlots} slots): ${variant} in one tx (${r.size} B ${r.fmt}) -> ${r.err ? `REFUSED ${r.e.text} at ${names[r.e.idx ?? -1] ?? "?"}` : "SUCCEEDS (!)"} | ${r.logs.filter((l) => /Program log/.test(l)).slice(-3).join(" / ")}`);
    res.push({ what: `VAULT ${variant}`, res: r.err ? `${r.e.text} at ${names[r.e.idx ?? -1]}` : "OK", lockup: String(vs.lockupSlots), delay: String(vs.withdrawDelaySlots) });
    if (r.err && variant.includes("Request")) await sendSignedNoPreflight(`VAULT ${variant}`, ixs, [k, funder, rc]);
  }
  st.safety = res; save();
}
async function simSigned(ixs: TransactionInstruction[], signers: Keypair[]) {
  const k = keeper(), lut = await alts(), bh = (await conn.getLatestBlockhash("confirmed")).blockhash;
  const sz = sizes(ixs, k.publicKey, bh, lut);
  const t = v0tx(ixs, k.publicKey, bh, sz.legacy <= 1232 ? [] : lut);
  const r = await conn.simulateTransaction(t, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
  return { err: r.value.err, e: errOf(r.value.err), logs: r.value.logs ?? [], cu: r.value.unitsConsumed, size: sz.legacy <= 1232 ? sz.legacy : sz.v0, fmt: sz.legacy <= 1232 ? "v0 no ALT" : "v0 + ALT" };
}
async function sendSignedNoPreflight(label: string, ixs: TransactionInstruction[], signers: Keypair[]) {
  const k = keeper(), lut = await alts(), bh = (await conn.getLatestBlockhash("confirmed")).blockhash;
  const sz = sizes(ixs, k.publicKey, bh, lut);
  const t = v0tx(ixs, k.publicKey, bh, sz.legacy <= 1232 ? [] : lut); t.sign(signers);
  try {
    const sig = await conn.sendRawTransaction(t.serialize(), { skipPreflight: true }); await conn.confirmTransaction(sig, "confirmed");
    const tx = await getTxRetry(sig);
    say(`   on-chain evidence (${label}): ${sig} -> ${!tx ? "NOT FOUND" : tx.meta?.err ? errOf(tx.meta.err).text : "SUCCESS (!)"}`);
  } catch (e: any) { say(`   send failed: ${String(e.message).slice(0, 200)}`); }
}

(async () => {
  const [cmd, ...a] = process.argv.slice(2);
  if (cmd === "keeper-setup") await keeperSetup();
  else if (cmd === "alt-setup") await altSetup();
  else if (cmd === "info") await info(a[0]);
  else if (cmd === "flash") await flash(a[0], a[1], a.slice(2));
  else if (cmd === "loop") await loop(a[0], a[1]);
  else if (cmd === "safety") await safety();
  else if (cmd === "tx") await showTx(a[0]);
  else if (cmd === "size-cross") await sizeCross();
  else if (cmd === "vault-trim") await vaultTrim(a[0], a[1]);
  else if (cmd === "pause") await setPause(true);
  else if (cmd === "resume") await setPause(false);
  else throw new Error("usage: flash.ts keeper-setup | alt-setup | info <v> | flash <v> <usd> [send] [nopush] [legacy] | loop <v> <usd> | safety | pause | resume");
  void MANI_PATH; void SCRATCH; void ammEntryFillIm;
  process.exit(0);
})().catch((e) => { console.error(String(e?.stack ?? e).replace(/api-key=[^ &"]+/g, "api-key=***")); process.exit(1); });
