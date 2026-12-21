/** DEVNET ONLY. smoke-97abf93: A/B of upstream's #265 fix (Core Op 12 Mode 1 gated on PORTFOLIO health) — REVIEW-97abf93 §3.
 *  ctl = frozen-fb14c64 (69f85b93, per-leg gate `capital + lock_j + posPnl_j < mm_j`), new = frozen-97abf93 (a162bb5c, `portEq < totMm`
 *  when shortfall == 0; credit = posPnl iff the leg's market is ACTIVE and oracle age <= maxStaleness).
 *  Vectors (one bed each, own markets + counterparties, one Dex per side):
 *    V1  lead5 #265 repro at 91 (P+ inflated by an attacker winner refresh, ME gain pending)  : Mode 1 OK / 116; Mode 0 103 / 116
 *    V4  R1: from the V1 state MB, ME -> 89.5, MB per-leg bankrupt                           : new Mode 1 107, Mode 0 OK (write-off measured)
 *    V2  genuinely unhealthy ($10, 1 MB2 long + 1 ME2 short at 91, MB2 -> 85)                 : OK / OK
 *    V3  healthy-leg takeover once the portfolio is unhealthy (ME3 -> 106.5)                   : MB3 116 / OK, ME3 OK / OK
 *    R2  stale / WINDDOWN hedge credits 0 (Op 14 by a stranger; third-party Mode 0 buffer flip) : fresh sim OK / 116, then OK / OK
 *    V5f flat posPnl > 0 leg, its market omitted                                               : OK / 122 (then passed: 125 / 116)
 *    V6  8 legs: victim 7 profitable (markets last), liquidator 8 legs on 7 other markets       : 16 x Op 10 + Mode 1 OK / OK; Mode 0 OK / OK
 *  Every signer key that teardown needs is persisted (mode 600, by pubkey) under V_KEYS BEFORE its account is created; pubkeys only in
 *  OUT/bed-v265-<label>.json. Env: SMOKE_LABEL, SMOKE_CORE, SMOKE_FUNDER, SMOKE_OUT, SOLANA_RPC_URL (devnet), V_KEYS, V_ONLY (opt). */
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { createAccount, createMint, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { LABEL, P, funder, O, conn, E6, isNew, rowsFor, outcome, name, txCu, acct, sleep, sendTx } from "./_h.js";
import { U } from "../../scripts/_lean-lib.js";

const KEYS = process.env.V_KEYS!; if (!KEYS) throw new Error("V_KEYS required");
fs.mkdirSync(KEYS, { recursive: true, mode: 0o700 });
const ONLY = (process.env.V_ONLY ?? "V1,V2,V3,R2,V5F,V6").split(",");
const { row, info, say, st, rows } = rowsFor(process.env.V_SET ?? "v265");
const STALE = 150n;
type Exp = string | { new: string; ctl: string };
const pick = (e: Exp) => (typeof e === "string" ? e : isNew ? e.new : e.ctl);

// ---------------------------------------------------------------- keystore + registry (pubkeys only)
function kp(): Keypair { const k = Keypair.generate(); fs.writeFileSync(`${KEYS}/${k.publicKey.toBase58()}.json`, JSON.stringify(Array.from(k.secretKey)), { mode: 0o600 }); return k; }
const REG = `${process.env.SMOKE_OUT}/bed-v265-${LABEL}.json`;
const prev = process.env.V_REUSE === "1" && fs.existsSync(REG) ? JSON.parse(fs.readFileSync(REG, "utf8")) : null;
const reg: any = prev ?? { label: LABEL, core: P.toBase58(), markets: {}, pfls: {}, toks: {} };
const loadK = (pk: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`${KEYS}/${pk}.json`, "utf8"))));
const saveReg = () => fs.writeFileSync(REG, JSON.stringify(reg, null, 1) + "\n");

// ---------------------------------------------------------------- send with metrics (no preflight; read the outcome back)
async function sendM(ixs: TransactionInstruction[], signers: Keypair[] = [], o: { cu?: number | null; payer?: Keypair } = {}) {
  await L.assertCluster(conn, "devnet");
  const payer = o.payer ?? funder;
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash });
  if (o.cu !== null) tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: o.cu ?? 1_400_000 }));
  tx.add(...ixs);
  const uniq = new Map<string, Keypair>([[payer.publicKey.toBase58(), payer]]); for (const s of signers) uniq.set(s.publicKey.toBase58(), s);
  tx.sign(...uniq.values());
  const raw = tx.serialize(), bytes = raw.length, nKeys = tx.compileMessage().accountKeys.length;
  const sig = await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 });
  for (let i = 0; ; i++) {
    await sleep(500);
    const s = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: i > 8 }).catch(() => null))?.value[0];
    if (s && (s.err || s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return { sig, ok: !s.err, err: s.err ? JSON.stringify(s.err) : null, bytes, nKeys };
    if (i % 4 === 3) {
      if ((await conn.getBlockHeight("confirmed").catch(() => 0)) > lastValidBlockHeight + 5) throw new Error(`sendM: ${sig} expired without landing`);
      await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => undefined);
    }
  }
}
async function must(what: string, ixs: TransactionInstruction[], signers: Keypair[] = []) {
  const r = await sendM(ixs, signers); if (!r.ok) throw new Error(`${what}: ${name(outcome(r.err).tag)} ${r.sig}`); return r.sig;
}
/** core CU of the LAST depth-1 core invocation in the tx (= the Op 12 when it is the last ix) */
async function coreCu(sig: string) {
  const t = await txCu(sig); if (!t) return { cu: null as number | null, tx: null as number | null, logs: [] as string[] };
  const c = t.progs.filter((x) => x.prog === P.toBase58() && x.depth === 1); return { cu: c.length ? c[c.length - 1].consumed : null, tx: t.tx, logs: t.logs };
}
async function attempt(id: string, what: string, exp: Exp, ixs: TransactionInstruction[], signers: Keypair[] = [], o: { cu?: number | null; payer?: Keypair; extra?: any } = {}) {
  const r = await sendM(ixs, signers, o); const oc = outcome(r.err), c = await coreCu(r.sig), e = pick(exp);
  const op12 = ixs[ixs.length - 1];
  row(id, oc.tag === e, what, name(e) + (typeof exp === "string" ? "" : ` (${LABEL}; new ${exp.new} / ctl ${exp.ctl})`), `${name(oc.tag)}${oc.ix !== null ? ` (ix#${oc.ix})` : ""}`, r.sig,
    { tag: oc.tag, cu: c.cu, txCu: c.tx, bytes: r.bytes, nKeys: r.nKeys, lastIxAccts: op12.keys.length, nIx: ixs.length, ...(o.extra ?? {}) });
  return { ...r, tag: oc.tag, cu: c.cu };
}
/** simulateTransaction (sigVerify on, nothing lands): the outcome the deployed program gives right now; no state change */
async function simProbe(id: string, what: string, exp: Exp, ixs: TransactionInstruction[], signers: Keypair[] = [], extra: any = {}) {
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: O, recentBlockhash: blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs);
  const uniq = new Map<string, Keypair>([[O.toBase58(), funder]]); for (const s of signers) uniq.set(s.publicKey.toBase58(), s);
  tx.sign(...uniq.values());
  const v = (await conn.simulateTransaction(tx)).value; const err = v.err ? JSON.stringify(v.err) : null, oc = outcome(err), e = pick(exp);
  const cus = (v.logs ?? []).map((l) => /^Program (\S+) consumed (\d+) of/.exec(l)).filter((m) => m && m[1] === P.toBase58()).map((m) => Number(m![2]));
  row(id, oc.tag === e, `[SIMULATED, nothing landed] ${what}`, name(e) + (typeof exp === "string" ? "" : ` (${LABEL}; new ${exp.new} / ctl ${exp.ctl})`), `${name(oc.tag)}${oc.ix !== null ? ` (ix#${oc.ix})` : ""}`, undefined,
    { tag: oc.tag, sim: true, cu: cus.length ? cus[cus.length - 1] : null, txCu: v.unitsConsumed ?? null, ...extra });
  return { tag: oc.tag };
}

// ---------------------------------------------------------------- bed: one mint / Dex per side
let mint: PublicKey, DEX: PublicKey, VA: L.VaultAccounts, fTok: PublicKey;
const orc = prev ? loadK(prev.orc) : kp(), insK = prev ? loadK(prev.ins) : kp(), bufK = prev ? loadK(prev.buf) : kp(), stranger = prev ? loadK(prev.stranger) : kp();
const mkt = async (k: PublicKey) => L.parseMarket((await acct(conn, k))!);
const PF = async (k: PublicKey) => L.parsePortfolio((await acct(conn, k))!);
const dexS = async () => L.parseDex((await acct(conn, DEX))!);
const MK: Record<string, PublicKey> = {}, PFL: Record<string, PublicKey> = {}, OWN: Record<string, Keypair> = {};
const mname = (k: PublicKey) => Object.entries(MK).find(([, v]) => v.equals(k))?.[0] ?? k.toBase58().slice(0, 6);
async function newMarket(nm: string, o: { px?: bigint; ins?: bigint; buf?: bigint; front?: bigint } = {}) {
  const k = Keypair.generate();
  const params: L.MarketParams = { initPrice: o.px ?? 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 50n, tradeFeeBps: 0n, maxMoveBps: 30n, maxOi: 1_000_000n * E6,
    maxStaleness: STALE, minMm: E6, insuranceAuth: insK.publicKey, bufferAuth: bufK.publicKey, maxFrontBps: o.front ?? 5000n };
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
    L.createMarket(P, { dex: DEX, market: k.publicKey, mint, oracleAuth: orc.publicKey, params })], [k]);
  MK[nm] = k.publicKey; reg.markets[nm] = { key: k.publicKey.toBase58(), ins: insK.publicKey.toBase58(), buf: bufK.publicKey.toBase58(), orc: orc.publicKey.toBase58() }; saveReg();
  const dep: TransactionInstruction[] = [];
  if ((o.ins ?? 0n) > 0n) dep.push(L.depositInsurance(P, VA, { market: k.publicKey, depositor: O, sourceToken: fTok, amount: o.ins! }));
  if ((o.buf ?? 0n) > 0n) dep.push(L.depositBuffer(P, VA, { market: k.publicKey, depositor: O, sourceToken: fTok, amount: o.buf! }));
  if (dep.length) await sendTx(conn, funder, dep);
  return k.publicKey;
}
async function pfl(nm: string, dep: bigint) {
  const owner = kp(), k = Keypair.generate(); OWN[nm] = owner;
  reg.pfls[nm] = { key: k.publicKey.toBase58(), owner: owner.publicKey.toBase58() }; saveReg();
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
    L.initPortfolio(P, { dex: DEX, portfolio: k.publicKey, owner: owner.publicKey }),
    ...(dep > 0n ? [L.depositCollateral(P, VA, { portfolio: k.publicKey, depositor: O, sourceToken: fTok, amount: dep })] : [])], [k, owner]);
  PFL[nm] = k.publicKey; return k.publicKey;
}
async function tok(nm: string, owner: Keypair) {
  const k = await createAccount(conn, funder, mint, owner.publicKey, Keypair.generate(), { commitment: "confirmed" });
  reg.toks[nm] = { key: k.toBase58(), owner: owner.publicKey.toBase58() }; saveReg(); return k;
}
const legOf = (p: L.Portfolio, mk: PublicKey) => p.legs.find((l) => l.market.equals(mk) && l.side !== L.SIDE.FLAT);
const slotNow = async () => BigInt(await conn.getSlot("confirmed"));

// ---------------------------------------------------------------- oracle
async function oracle(k: PublicKey, px?: bigint) {
  for (let i = 0; i < 40; i++) {
    const p = px ?? (await mkt(k)).markPrice;
    const r = await sendM([L.updateOracle(P, { market: k, oracleAuth: orc.publicKey, price: p })], [orc], { cu: 50_000 });
    if (r.ok) return; const t = outcome(r.err).tag; if (!/Custom:(104|126)/.test(t)) throw new Error(`updateOracle ${mname(k)} ${name(t)}`); await sleep(450);
  }
  throw new Error(`updateOracle ${mname(k)} never landed`);
}
const touch = async (...ks: PublicKey[]) => { await Promise.all(ks.map((k) => oracle(k))); };
async function moveTo(k: PublicKey, target: bigint) {
  let px = (await mkt(k)).markPrice;
  while (px !== target) { const step = (px * 29n) / 10000n; px = target < px ? (px - step < target ? target : px - step) : (px + step > target ? target : px + step); await oracle(k, px); }
}
const moveAll = (pairs: [PublicKey, bigint][]) => Promise.all(pairs.map(([k, t]) => moveTo(k, t)));

// ---------------------------------------------------------------- trades / refresh / liquidation builders
async function open(id: string, longNm: string, shortNm: string, qty: bigint, k: PublicKey) {
  await oracle(k);
  const ixs = (await L.withLegRefresh(conn, [L.trade(P, { dex: DEX, market: k, longPortfolio: PFL[longNm], longOwner: OWN[longNm].publicKey, shortPortfolio: PFL[shortNm], shortOwner: OWN[shortNm].publicKey, mode: 0, qty })], { percolator: P })).instructions;
  const r = await sendM(ixs, [OWN[longNm], OWN[shortNm]]);
  if (!r.ok) throw new Error(`open ${id}: ${name(outcome(r.err).tag)} ${r.sig}`);
}
const rl = (k: PublicKey, nm: string) => L.refreshLeg(P, { dex: DEX, market: k, portfolio: PFL[nm] });
const uniqK = (ks: PublicKey[]) => { const s = new Set<string>(); return ks.filter((k) => { const b = k.toBase58(); if (s.has(b)) return false; s.add(b); return true; }); };
/** [RefreshLeg every OTHER open leg of victim (and liquidator)] + Op 12 with trailing = liquidator's other markets, then the victim's other
 *  open-leg markets, then its flat posPnl > 0 markets (minus `omit`). `refreshTarget` also refreshes the target leg first (V6 only). */
async function liqTx(victim: string, k: PublicKey, mode: 0 | 1, liq?: { nm: string; tok: PublicKey }, o: { omit?: PublicKey[]; refreshTarget?: boolean; liqTok?: PublicKey } = {}) {
  const v = await PF(PFL[victim]);
  const vOther = v.legs.filter((l) => l.side !== L.SIDE.FLAT && !l.market.equals(k)).map((l) => l.market);
  const vFlat = v.legs.filter((l) => l.side === L.SIDE.FLAT && l.posPnl > 0n).map((l) => l.market).filter((m) => !(o.omit ?? []).some((x) => x.equals(m)));
  const ixs: TransactionInstruction[] = [];
  if (o.refreshTarget) ixs.push(rl(k, victim));
  for (const m of vOther) ixs.push(rl(m, victim));
  let lOther: PublicKey[] = [];
  if (mode === 1 && liq) {
    const t = await PF(PFL[liq.nm]);
    if (o.refreshTarget && legOf(t, k)) ixs.push(rl(k, liq.nm));
    lOther = t.legs.filter((l) => l.side !== L.SIDE.FLAT && !l.market.equals(k)).map((l) => l.market);
    for (const m of lOther) ixs.push(rl(m, liq.nm));
  }
  const op = L.liquidate(P, VA, { market: k, portfolio: PFL[victim], liquidatorToken: liq?.tok ?? o.liqTok!, mode, reqQty: 0n, ...(mode === 1 ? { liqPortfolio: PFL[liq!.nm], liqOwner: OWN[liq!.nm].publicKey } : {}) });
  ixs.push(L.appendLegMarkets(op, uniqK([...lOther, ...vOther, ...vFlat])));
  return { ixs, signers: mode === 1 ? [OWN[liq!.nm]] : [] };
}

// ---------------------------------------------------------------- state readers
async function gates(victim: string, k: PublicKey) {
  const p = await PF(PFL[victim]), slot = await slotNow(), t = legOf(p, k);
  const ms = new Map<string, L.Market>(); for (const l of p.legs) ms.set(l.market.toBase58(), await mkt(l.market));
  let portEq = p.capital, totMm = 0n; const parts: string[] = [];
  for (const l of p.legs) {
    const m = ms.get(l.market.toBase58())!, age = slot - m.lastOracleSlot, cred = m.status === L.STATUS.ACTIVE && age <= m.maxStaleness ? l.posPnl : 0n;
    if (l.side !== L.SIDE.FLAT) { totMm += l.cachedMm; portEq += l.lockedMm + cred; }
    else if (l.posPnl > 0n) portEq += cred;
    parts.push(`${mname(l.market)}{${l.sideName} lock ${U(l.lockedMm)} posPnl ${U(l.posPnl)} credited ${U(cred)} mm ${U(l.cachedMm)} ${m.statusName} age ${age}}`);
  }
  const legEq = t ? p.capital + t.lockedMm + t.posPnl : null;
  const ctl = t ? (legEq! < t.cachedMm ? "OK" : "Custom:116") : "Custom:125", nw = t ? (portEq < totMm ? "OK" : "Custom:116") : "Custom:125";
  return { legEq, mm: t?.cachedMm ?? null, portEq, totMm, ctl, nw, pred: isNew ? nw : ctl,
    s: `capital ${U(p.capital)}; target ${mname(k)} legEq ${legEq === null ? "-" : U(legEq)} vs mm ${t ? U(t.cachedMm) : "-"} (ctl gate -> ${ctl}); portEq ${U(portEq)} vs totMm ${U(totMm)} (new gate -> ${nw}); ${parts.join(" ")}` };
}
async function mline(k: PublicKey) { const x = await mkt(k);
  return `${mname(k)} ${x.statusName} mark ${U(x.markPrice)} R ${U(x.realizedPool)} P+ ${U(x.totalPosPnl)} I ${U(x.insurance)} F ${U(x.insFronted)} B ${U(x.buffer)} oi ${U(x.oiLong)}/${U(x.oiShort)} raw ${U(x.rawBasisLong)}/${U(x.rawBasisShort)} adl ${x.adlLong}/${x.adlShort} badDebtPaid ${U(x.cumBadDebtPaid)}`; }
const bal = async (k: PublicKey) => BigInt((await conn.getTokenAccountBalance(k, "confirmed")).value.amount);
async function predictShortfall(victim: string, k: PublicKey) {
  const p = await PF(PFL[victim]), t = legOf(p, k)!, m = await mkt(k);
  const kSide = t.side === L.SIDE.LONG ? m.kLong : m.kShort;
  const den = 1_000_000n * 10_000n, loss = t.entryK > kSide ? (t.rawBasis * (t.entryK - kSide) + den - 1n) / den : 0n;
  const avail = t.posPnl + p.capital + t.lockedMm; return { loss, avail, sf: loss > avail ? loss - avail : 0n };
}

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`V265 ${LABEL} core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / 1e9} SOL) vectors ${ONLY.join(",")}`);
  if (prev) { mint = new PublicKey(prev.mint); fTok = new PublicKey(prev.fTok); DEX = new PublicKey(prev.dex); VA = { dex: DEX, mint, vault: L.deriveDexVault(P, DEX)[0] }; say(`reusing Dex ${DEX.toBase58()} from ${REG}`); }
  else {
  mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  fTok = await createAccount(conn, funder, mint, O, Keypair.generate(), { commitment: "confirmed" });
  await mintTo(conn, funder, mint, fTok, funder, 10_000_000n * E6, [], { commitment: "confirmed" });
  const dk = Keypair.generate();
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: dk.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }),
    L.initDex(P, { dex: dk.publicKey, admin: O, mint, decimals: 6 })], [dk]);
  DEX = dk.publicKey; VA = { dex: DEX, mint, vault: L.deriveDexVault(P, DEX)[0] };
  Object.assign(reg, { dex: DEX.toBase58(), mint: mint.toBase58(), vault: VA.vault.toBase58(), fTok: fTok.toBase58(), orc: orc.publicKey.toBase58(), ins: insK.publicKey.toBase58(), buf: bufK.publicKey.toBase58(), stranger: stranger.publicKey.toBase58() }); saveReg();
  await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: stranger.publicKey, lamports: 20_000_000 })]);
  }

  // ================================================================ V1 + V4 (lead5 bed)
  if (ONLY.includes("V1")) {
    const MB = await newMarket("MB", { ins: 50n * E6, buf: 50n * E6 }), ME = await newMarket("ME", { ins: 50n * E6, buf: 50n * E6 });
    const liqK = kp(); await pfl("cp", 20_000n * E6); await pfl("V", 25n * E6); await pfl("Vt", 25n * E6); await pfl("AL", 30n * E6); await pfl("AS", 30n * E6);
    OWN.T = liqK; { const k = Keypair.generate(); reg.pfls.T = { key: k.publicKey.toBase58(), owner: liqK.publicKey.toBase58() }; saveReg();
      await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
        L.initPortfolio(P, { dex: DEX, portfolio: k.publicKey, owner: liqK.publicKey }), L.depositCollateral(P, VA, { portfolio: k.publicKey, depositor: O, sourceToken: fTok, amount: 200n * E6 })], [k, liqK]); PFL.T = k.publicKey; }
    const liqTok = await tok("T", liqK);
    const Q = 2n * E6;
    for (const v of ["V", "Vt"]) { await open(`O.${v}-MB`, v, "cp", Q, MB); await open(`O.${v}-ME`, "cp", v, Q, ME); }
    await open("O.attacker-pair-ME", "AL", "AS", 3n * E6, ME);
    info("V1.open", `V / Vt: $25, long 2 MB + short 2 ME at 100 vs cp; attacker AL long 3 / AS short 3 ME; MB/ME I 50 B 50 maxFront 5000`);
    await moveAll([[MB, 91n * E6], [ME, 91n * E6]]);
    info("V1.marks", `${await mline(MB)} | ${await mline(ME)}`);
    await touch(MB, ME);
    await must("A1 refresh AS", [L.refreshLeg(P, { dex: DEX, market: ME, portfolio: PFL.AS })]);
    await must("A2 refresh V/Vt", [rl(ME, "V"), rl(MB, "V"), rl(ME, "Vt"), rl(MB, "Vt")]);
    info("V1.ME", `${await mline(ME)} (AS winner refreshed only: R 0 < P+, ME gains pending)`);
    { const g = await gates("V", MB); row("V1.state", g.legEq! < g.mm! && g.portEq >= g.totMm, "V at 91: MB per-leg equity < MB MM, portfolio equity (ME gain credited) >= totMm", "legEq < mm, portEq >= totMm", g.s); }
    await touch(MB, ME);
    { const g = await gates("V", MB); const t = await liqTx("V", MB, 0, undefined, { liqTok });
      await attempt("V1.mode0", "Op 12 Mode 0 on V's MB at 91 (shortfall 0): ctl per-leg gate passes then 103; new portfolio gate 116", { ctl: "Custom:103", new: "Custom:116" }, t.ixs, t.signers, { extra: { pred: g.pred } }); }
    await touch(MB, ME);
    { const g = await gates("V", MB), t0 = await bal(liqTok); const t = await liqTx("V", MB, 1, { nm: "T", tok: liqTok });
      await attempt("V1.takeover", "#265 repro: keeper-shaped Mode 1 takeover of V's MB leg at 91 (ME refreshed + trailing)", { ctl: "OK", new: "Custom:116" }, t.ixs, t.signers, { extra: { pred: g.pred, portEq: g.portEq, totMm: g.totMm, legEq: g.legEq, mm: g.mm } });
      const v = await PF(PFL.V); info("V1.effect", `fee to T ${U((await bal(liqTok)) - t0)}; V capital ${U(v.capital)} locked ${U(v.totalLockedMm)} MB ${legOf(v, MB) ? "OPEN" : "gone"} ME posPnl ${U(legOf(v, ME)?.posPnl ?? 0n)}; T MB ${legOf(await PF(PFL.T), MB)?.sideName ?? "none"}`); }

    // ---------------- V4 (R1): MB, ME -> 89.5
    await moveAll([[MB, 89_500_000n], [ME, 89_500_000n]]);
    await touch(MB, ME);
    await must("V4 refresh hedges", [rl(ME, "V"), rl(ME, "Vt")]);
    info("V4.marks", `${await mline(MB)} | ${await mline(ME)}`);
    for (const v of ["V", "Vt"]) {
      const p = await PF(PFL[v]);
      if (!legOf(p, MB)) { info(`V4.${v}.state`, `${v} has no MB leg (taken over at 91 on ${LABEL})`); continue; }
      const g = await gates(v, MB), s = await predictShortfall(v, MB);
      row(`V4.${v}.state`, s.sf > 0n, `${v} at 89.5: MB per-leg bankrupt (loss > posPnl + capital + MB lock) while the portfolio still carries the ME lock + pending gain`, "shortfall > 0",
        `MB loss ${U(s.loss)} vs avail ${U(s.avail)} -> predicted shortfall ${U(s.sf)}; ${g.s}`);
    }
    await touch(MB, ME);
    { const t = await liqTx("V", MB, 1, { nm: "T", tok: liqTok });
      await attempt("V4.mode1", "Mode 1 on V's MB at 89.5 (per-leg bankrupt: settle with allowBankrupt=false)", { ctl: "Custom:125", new: "Custom:107" }, t.ixs, t.signers); }
    for (const v of ["V", "Vt"]) {
      await touch(MB, ME);
      const p0 = await PF(PFL[v]), m0 = await mkt(MB), d0 = await dexS(), t0 = await bal(liqTok), s = legOf(p0, MB) ? await predictShortfall(v, MB) : null;
      const t = await liqTx(v, MB, 0, undefined, { liqTok });
      const r = await attempt(`V4.${v}.mode0`, `Op 12 Mode 0 on ${v}'s MB at 89.5 ([RefreshLeg ME, Op 12 MB + trailing ME]; never RefreshLeg MB: 107)`,
        v === "V" ? { ctl: "Custom:125", new: "OK" } : "OK", t.ixs, t.signers, { extra: { predSf: s?.sf ?? null } });
      if (r.tag === "OK") {
        const p1 = await PF(PFL[v]), m1 = await mkt(MB), d1 = await dexS(), me = legOf(p1, ME)!;
        const bufD = m0.buffer - m1.buffer, insD = m1.insurance - m0.insurance, rD = m1.realizedPool - m0.realizedPool;
        const meas = { shortfallPred: s!.sf, bufferCharge: bufD, insuranceDelta: insD, rDelta: rD, fee: (await bal(liqTok)) - t0, capital0: p0.capital, capital1: p1.capital,
          mbLock0: legOf(p0, MB)!.lockedMm, meLock: me.lockedMm, mePosPnl: me.posPnl, oiL: [m0.oiLong, m1.oiLong], oiS: [m0.oiShort, m1.oiShort], adlS: [m0.adlShort, m1.adlShort],
          status: m1.statusName, cumBadDebt: m1.cumBadDebtPaid - m0.cumBadDebtPaid, dexBuf: d0.totalBuffer - d1.totalBuffer };
        row(`V4.${v}.measure`, bufD === s!.sf && m1.status === L.STATUS.ACTIVE && meas.fee === 0n && !legOf(p1, MB),
          `R1 write-off: MB buffer charged the whole shortfall, Mode 0 fee 0 (availCap 0), MB leg gone, ${v} keeps the ME lock and its pending gain`, `buffer -= predicted shortfall ${U(s!.sf)}, fee 0`,
          `shortfall (buffer charge = cumBadDebtPaid delta) ${U(bufD)} (badDebtPaid +${U(meas.cumBadDebt)}, Dex totalBuffer -${U(meas.dexBuf)}); insurance delta ${U(insD)}; MB R +${U(rD)}; fee ${U(meas.fee)}; ` +
          `MB oiLong ${U(m0.oiLong)}->${U(m1.oiLong)} oiShort ${U(m0.oiShort)}->${U(m1.oiShort)} adlShort ${m0.adlShort}->${m1.adlShort} (cp's short ADL'd); ${v} capital ${U(p0.capital)}->${U(p1.capital)}, ` +
          `retained ME lock ${U(me.lockedMm)} + pending ME gain ${U(me.posPnl)} = book ${U(p1.capital + me.lockedMm + me.posPnl)}; MB ${m1.statusName}`, r.sig, { meas });
      }
    }
    // realize: AL (bankrupt ME long) Mode 0, cp's ME loss refreshed -> R_ME covers P+ -> V / Vt gains realize into capital
    await touch(MB, ME);
    await attempt("V4.realize.AL-mode0", "Mode 0 on the attacker's bankrupt ME long (AL loss 31.5 > 30): funds R_ME", "OK", (await liqTx("AL", ME, 0, undefined, { liqTok })).ixs);
    await touch(MB, ME);
    await must("V4 refresh cp", [rl(ME, "cp"), rl(MB, "cp")]);
    info("V4.realize.ME", await mline(ME));
    for (const v of ["V", "Vt"]) {
      const p0 = await PF(PFL[v]); await touch(ME);
      const r = await attempt(`V4.${v}.realize`, `RefreshLeg ${v}'s ME once R_ME >= P+: the pending gain realizes into capital`, "OK", [rl(ME, v)]);
      const p1 = await PF(PFL[v]), me = legOf(p1, ME)!;
      const free = p1.capital + p1.totalLockedMm > p1.totalIm ? p1.capital + p1.totalLockedMm - p1.totalIm : 0n, amt = free < p1.capital ? free : p1.capital;
      info(`V4.${v}.realized`, `capital ${U(p0.capital)} -> ${U(p1.capital)} (ME posPnl ${U(legOf(p0, ME)!.posPnl)} -> ${U(me.posPnl)}), ME lock ${U(me.lockedMm)}, totalIm ${U(p1.totalIm)}: withdrawable now ${U(amt)}`, r.sig);
      if (amt > 0n) { await touch(ME); const t0 = await bal(fTok);
        const w = await attempt(`V4.${v}.withdraw`, `${v}'s owner withdraws ${U(amt)} (capital above IM) after the socialized MB write-off`, "OK",
          (await L.withLegRefresh(conn, [L.withdrawCollateral(P, VA, { portfolio: PFL[v], owner: OWN[v].publicKey, destToken: fTok, amount: amt })], { percolator: P })).instructions, [OWN[v]]);
        if (w.tag === "OK") info(`V4.${v}.withdrawn`, `token +${U((await bal(fTok)) - t0)} to the funder's sink; ${v} keeps ME short 2 (lock ${U(legOf(await PF(PFL[v]), ME)!.lockedMm)})`); }
    }
  }

  // ================================================================ V2 (genuinely unhealthy)
  if (ONLY.includes("V2")) {
    const MB2 = await newMarket("MB2", { px: 91n * E6, ins: 50n * E6, buf: 50n * E6 }), ME2 = await newMarket("ME2", { px: 91n * E6, ins: 50n * E6, buf: 50n * E6 });
    await pfl("cp2", 5_000n * E6); await pfl("V2", 10n * E6); await pfl("T2", 200n * E6); const t2 = await tok("T2", OWN.T2);
    await open("O.V2-MB2", "V2", "cp2", E6, MB2); await open("O.V2-ME2", "cp2", "V2", E6, ME2);
    await moveTo(MB2, 85n * E6); await touch(MB2, ME2);
    await must("V2 refresh", [rl(ME2, "V2"), rl(MB2, "V2")]);
    const g = await gates("V2", MB2);
    row("V2.state", g.legEq! < g.mm! && g.portEq < g.totMm, "V2: $10, 1 MB2 long + 1 ME2 short at 91, MB2 -> 85: per-leg AND portfolio unhealthy (review: legEq 1.725 < 2.125, portEq 4.00 < 4.40)", "both < MM", g.s);
    await touch(MB2, ME2);
    const t = await liqTx("V2", MB2, 1, { nm: "T2", tok: t2 });
    await attempt("V2.takeover", "Mode 1 takeover of V2's MB2 leg", "OK", t.ixs, t.signers, { extra: { pred: g.pred } });
  }

  // ================================================================ V3 (healthy-leg takeover once the portfolio is unhealthy)
  if (ONLY.includes("V3")) {
    const MB3 = await newMarket("MB3", { ins: 50n * E6, buf: 50n * E6 }), ME3 = await newMarket("ME3", { ins: 50n * E6, buf: 50n * E6 });
    await pfl("cp3", 5_000n * E6); await pfl("V3a", 20n * E6); await pfl("V3b", 20n * E6); await pfl("T3", 300n * E6); const t3 = await tok("T3", OWN.T3);
    for (const v of ["V3a", "V3b"]) { await open(`O.${v}-MB3`, v, "cp3", 2n * E6, MB3); await open(`O.${v}-ME3`, "cp3", v, 2n * E6, ME3); }
    await moveTo(ME3, 106_500_000n); await touch(MB3, ME3);
    await must("V3 refresh", [rl(MB3, "V3a"), rl(ME3, "V3a"), rl(MB3, "V3b"), rl(ME3, "V3b")]);
    for (const [v, k, nm, exp] of [["V3a", MB3, "MB3 (per-leg healthy: legEq 5 = mm 5)", { ctl: "Custom:116", new: "OK" }], ["V3b", ME3, "ME3 (per-leg unhealthy)", "OK"]] as const) {
      const g = await gates(v, k);
      row(`${v}.state`, g.portEq < g.totMm, `${v}: $20, 2 MB3 long + 2 ME3 short at 100, ME3 -> 106.5 (review: cap 0, locks 5 / 2, portEq 7 < 10.325)`, "portEq < totMm", g.s);
      await touch(MB3, ME3); const t0 = await bal(t3);
      const t = await liqTx(v, k, 1, { nm: "T3", tok: t3 });
      const r = await attempt(`${v}.takeover`, `Mode 1 takeover of ${v}'s ${nm}`, exp as Exp, t.ixs, t.signers, { extra: { pred: g.pred } });
      if (r.tag === "OK") info(`${v}.effect`, `fee ${U((await bal(t3)) - t0)}; ${(await gates(v, k === MB3 ? ME3 : MB3)).s}`);
    }
  }

  // ================================================================ R2 + V5 (stale / WINDDOWN hedge credits 0)
  if (ONLY.includes("R2")) {
    const MB5 = await newMarket("MB5", { ins: 50n * E6, buf: 50n * E6 });
    const MJ = await newMarket("MJ", { front: 0n }), MW = await newMarket("MW", { front: 0n }); // I 0, B 0, maxFront 0: hedge gains stay pending
    await pfl("cp5", 20_000n * E6); await pfl("cpJ", 20_000n * E6); await pfl("X", 11n * E6);
    for (const v of ["R2s", "R2w", "R2x"]) await pfl(v, 25n * E6);
    await pfl("T5", 300n * E6); const t5 = await tok("T5", OWN.T5);
    for (const v of ["R2s", "R2w", "R2x"]) await open(`O.${v}-MB5`, v, "cp5", 2n * E6, MB5);
    for (const v of ["R2s", "R2w"]) await open(`O.${v}-MJ`, "cpJ", v, 2n * E6, MJ);
    await open("O.R2x-MW", "X", "R2x", 2n * E6, MW);
    info("R2.open", "R2s / R2w: $25 long 2 MB5 + short 2 MJ (vs cpJ); R2x: $25 long 2 MB5 + short 2 MW vs X ($11 long 2 MW, the thin loser). MJ / MW: I 0, B 0, maxFront 0");
    await moveAll([[MB5, 91n * E6], [MJ, 91n * E6], [MW, 91n * E6]]);
    await touch(MB5, MJ, MW);
    await must("R2 refresh hedges", [rl(MJ, "R2s"), rl(MB5, "R2s"), rl(MJ, "R2w"), rl(MB5, "R2w"), rl(MW, "R2x"), rl(MB5, "R2x")]);
    info("R2.marks", `${await mline(MB5)} | ${await mline(MJ)} | ${await mline(MW)}`);
    for (const v of ["R2s", "R2x"]) {
      await touch(MB5, MJ, MW); const g = await gates(v, MB5); const t = await liqTx(v, MB5, 1, { nm: "T5", tok: t5 });
      await simProbe(`${v}.fresh`, `Mode 1 on ${v}'s MB5 while its hedge market is ACTIVE + fresh (credited): ${g.s}`, { ctl: "OK", new: "Custom:116" }, t.ixs, t.signers, { pred: g.pred });
    }
    // third-party flip: X's MW leg is bankrupt; Mode 0 on it charges MW's empty buffer -> MW WINDDOWN with a FRESH oracle
    await touch(MB5, MW);
    { const s = await predictShortfall("X", MW);
      const r = await attempt("R2x.flip", `third party: Mode 0 on X's bankrupt MW long (predicted shortfall ${U(s.sf)}, MW buffer 0) flips MW to WINDDOWN`, "OK", (await liqTx("X", MW, 0, undefined, { liqTok: t5 })).ixs);
      const m = await mkt(MW); row("R2x.flip.status", m.status === L.STATUS.WINDDOWN, "MW status after the Mode 0 shortfall on an empty buffer", "WindDown", `${await mline(MW)}; oracle age ${(await slotNow()) - m.lastOracleSlot} (<= ${m.maxStaleness}: fresh)`, r.sig); }
    await touch(MB5);
    { const g = await gates("R2x", MB5); const t = await liqTx("R2x", MB5, 1, { nm: "T5", tok: t5 });
      row("R2x.credit", g.portEq < g.totMm, "R2x: MW is WINDDOWN (oracle still fresh) -> the MW gain credits 0 on new", "portEq < totMm", g.s);
      await attempt("R2x.takeover", "Mode 1 on R2x's MB5 after the third-party MW flip (RefreshLeg on the WINDDOWN MW + trailing)", "OK", t.ixs, t.signers, { extra: { pred: g.pred } }); }
    // stale MJ: keep MB5 fresh, let MJ age past maxStaleness (150 slots)
    for (let i = 0; i < 60; i++) { const m = await mkt(MJ), s = await slotNow(); if (s - m.lastOracleSlot > m.maxStaleness + 2n) break; await touch(MB5); await sleep(8000); }
    await touch(MB5);
    { await must("R2s refresh stale MJ", [rl(MJ, "R2s")]); const g = await gates("R2s", MB5); const t = await liqTx("R2s", MB5, 1, { nm: "T5", tok: t5 });
      row("R2s.credit", g.portEq < g.totMm, "R2s: MJ ACTIVE but stale (age > maxStaleness) -> the MJ gain credits 0 on new", "portEq < totMm", g.s);
      await attempt("R2s.takeover", "V5/R2: Mode 1 on R2s's MB5 with the MJ hedge stale (RefreshLeg on stale MJ + trailing)", "OK", t.ixs, t.signers, { extra: { pred: g.pred } }); }
    await attempt("MJ.op14", "Op 14 StartWindDown on the stale MJ, signed and paid by a stranger", "OK", [L.startWindDown(P, { market: MJ })], [], { payer: stranger, cu: 50_000 });
    await touch(MB5);
    { await must("R2w refresh WINDDOWN MJ", [rl(MJ, "R2w")]); const g = await gates("R2w", MB5); const t = await liqTx("R2w", MB5, 1, { nm: "T5", tok: t5 });
      row("R2w.credit", g.portEq < g.totMm, "R2w: MJ WINDDOWN (Op 14) -> credit 0 on new", "portEq < totMm", g.s);
      await attempt("R2w.takeover", "V5/R2: Mode 1 on R2w's MB5 after Op 14 on MJ", "OK", t.ixs, t.signers, { extra: { pred: g.pred } }); }
  }

  // ================================================================ V5f (flat posPnl > 0 leg, its market omitted)
  if (ONLY.includes("V5F")) {
    const MBF = await newMarket("MBF", { ins: 50n * E6, buf: 50n * E6 }), MF = await newMarket("MF", { front: 0n });
    await pfl("cpB", 5_000n * E6); await pfl("cpF", 5_000n * E6); await pfl("V5f", 25n * E6); await pfl("ALf", 30n * E6); await pfl("ASf", 30n * E6); await pfl("TF", 200n * E6);
    const tf = await tok("TF", OWN.TF);
    await open("O.V5f-MBF", "V5f", "cpB", 2n * E6, MBF); await open("O.V5f-MF", "cpF", "V5f", 2n * E6, MF); await open("O.attacker-MF", "ALf", "ASf", 3n * E6, MF);
    await moveAll([[MBF, 91n * E6], [MF, 91n * E6]]); await touch(MBF, MF);
    await must("V5f AS winner", [rl(MF, "ASf")]);
    await must("V5f refresh", [rl(MF, "V5f"), rl(MBF, "V5f")]);
    await touch(MBF, MF);
    { const ixs = (await L.withLegRefresh(conn, [L.trade(P, { dex: DEX, market: MF, longPortfolio: PFL.cpF, longOwner: OWN.cpF.publicKey, shortPortfolio: PFL.V5f, shortOwner: OWN.V5f.publicKey, mode: 1, qty: 2n * E6 })], { percolator: P })).instructions;
      await attempt("V5f.close-MF", "bilateral CLOSE of V5f's MF short vs cpF (R_MF < P+ via the attacker winner: the gain stays pending on the FLAT leg)", "OK", ixs, [OWN.cpF, OWN.V5f]); }
    await moveTo(MBF, 88n * E6); await touch(MBF, MF);
    await must("V5f refresh MBF", [rl(MBF, "V5f")]);
    { const p = await PF(PFL.V5f), f = p.legs.find((l) => l.market.equals(MF));
      row("V5f.state", !!f && f.side === L.SIDE.FLAT && f.posPnl > 0n, "V5f's MF leg is FLAT, active, posPnl > 0 (pending)", "flat, posPnl > 0", `${(await gates("V5f", MBF)).s}`); }
    await touch(MBF, MF);
    { const g = await gates("V5f", MBF); const t = await liqTx("V5f", MBF, 1, { nm: "TF", tok: tf }, { omit: [MF] });
      await attempt("V5f.omit", "Mode 1 on V5f's MBF WITHOUT the flat leg's MF market trailing (the CLI withLegRefresh shape)", { ctl: "OK", new: "Custom:122" }, t.ixs, t.signers, { extra: { pred: g.pred } }); }
    await touch(MBF, MF);
    { const g = await gates("V5f", MBF); const t = await liqTx("V5f", MBF, 1, { nm: "TF", tok: tf });
      await attempt("V5f.pass", "Mode 1 on V5f's MBF WITH MF trailing (flat gain credited: portEq >= totMm on new)", { ctl: "Custom:125", new: "Custom:116" }, t.ixs, t.signers, { extra: { pred: g.pred } }); }
  }

  // ================================================================ V6 (max legs)
  if (ONLY.includes("V6")) {
    const M: PublicKey[] = [], N: PublicKey[] = [];
    M.push(await newMarket("M0", { ins: 50n * E6, buf: 50n * E6 }));
    for (let i = 1; i <= 7; i++) M.push(await newMarket(`M${i}`, { front: 0n }));
    for (let i = 1; i <= 7; i++) N.push(await newMarket(`N${i}`, { ins: 10n * E6, buf: 10n * E6 }));
    await pfl("cp6", 50_000n * E6); await pfl("cp6t", 50_000n * E6); await pfl("V6a", 56n * E6); await pfl("V6b", 65_500_000n); await pfl("T6", 200n * E6);
    const t6 = await tok("T6", OWN.T6);
    await open("O.V6a-M0", "V6a", "cp6", 4n * E6, M[0]); await open("O.V6b-M0", "V6b", "cp6", 6n * E6, M[0]);
    for (let i = 1; i <= 7; i++) { await open(`O.V6a-M${i}`, "cp6", "V6a", E6, M[i]); await open(`O.V6b-M${i}`, "cp6", "V6b", E6, M[i]); }
    await open("O.T6-M0", "T6", "cp6t", E6, M[0]);
    for (let i = 0; i < 7; i++) await open(`O.T6-N${i + 1}`, "T6", "cp6t", E6, N[i]);
    for (const v of ["V6a", "V6b", "T6"]) info(`V6.${v}.legs`, `${v}: ${(await PF(PFL[v])).legs.map((l) => `${mname(l.market)}:${l.sideName}`).join(" ")}`);
    await moveTo(M[0], 91n * E6);
    await moveAll(M.slice(1).map((k) => [k, 99_500_000n] as [PublicKey, bigint]));
    await touch(...M);
    await must("V6a refresh M1..M7 + M0", [...M.slice(1).map((k) => rl(k, "V6a")), rl(M[0], "V6a")]);
    await must("V6b refresh M1..M7", M.slice(1).map((k) => rl(k, "V6b")));
    { const g = await gates("V6a", M[0]); const pend = (await PF(PFL.V6a)).legs.filter((l) => l.posPnl > 0n).length;
      row("V6a.state", g.portEq < g.totMm && g.legEq! < g.mm! && pend === 7, "V6a: 8 legs, 7 tiny pending gains (credited, so resolveLegMkt runs 7x), still unhealthy on both gates", "7 pending, both gates < MM", g.s);
      const s = await predictShortfall("V6b", M[0]); info("V6b.state", `M0 loss ${U(s.loss)} vs avail ${U(s.avail)} -> predicted shortfall ${U(s.sf)}; ${(await gates("V6b", M[1])).s}`); }
    await touch(...M);
    { const g = await gates("V6a", M[0]); const t = await liqTx("V6a", M[0], 1, { nm: "T6", tok: t6 }, { refreshTarget: true });
      const nRef = t.ixs.length - 1, op = t.ixs[t.ixs.length - 1];
      await attempt("V6a.takeover", `max legs: ${nRef} x Op 10 + Op 12 Mode 1 (${op.keys.length} accounts: 9 + ${op.keys.length - 9} trailing, liquidator's N1..N7 first, victim's profit markets M1..M7 last) in ONE tx, no CU ix`, "OK",
        t.ixs, t.signers, { cu: null, extra: { pred: g.pred, nRefresh: nRef } }); }
    await touch(M[0]);
    { const s = await predictShortfall("V6b", M[0]); const t = await liqTx("V6b", M[0], 0, undefined, { liqTok: t6 });
      await attempt("V6b.mode0", `max legs Mode 0: ${t.ixs.length - 1} x Op 10 + Op 12 Mode 0 on V6b's bankrupt M0 (${t.ixs[t.ixs.length - 1].keys.length} accounts), predicted shortfall ${U(s.sf)}`, "OK", t.ixs, t.signers, { extra: { predSf: s.sf } }); }
  }

  say(`DONE ${LABEL} pass ${st.pass} fail ${st.fail} rows ${rows.length}`);
  process.exit(0);
})().catch((e) => { console.error(L.maskSecrets(String(e?.stack ?? e))); say(`ABORT ${LABEL} pass ${st.pass} fail ${st.fail}`); process.exit(1); });
