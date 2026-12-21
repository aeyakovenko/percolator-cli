/** DEVNET ONLY. Op 12 on the SHORT side (liq.ts / liq2.ts / keeper.ts only ever liquidated LONG legs). Same vectors on de9dd95 and
 *  on the ee27982 control, compared row by row. Mark moves UP (+6%) so the shorts lose.
 *    healthy short -> 116 (both modes); solvent under-MM short: mode 0 -> 103, mode 1 takeover (fee exact) -> OK, the taker gets SHORT;
 *    #107 partial on a 10-unit short: too small -> 103, remainder healthy -> OK; a taker holding a LONG -> 121 (side gate);
 *    bankrupt short: mode 1 -> !OK, mode 0 -> OK (buffer / adl long side), legacy 1-byte -> OK; bad debt > buffer -> WINDDOWN;
 *    KEEPER planner (src/lean/liquidator.ts) on short victims with the keeper key as payer / liqOwner / ATA owner: mode 1 takeover
 *    and mode 0 bankruptcy built by the keeper's liquidationIxs lines, prediction checked.
 *  Env as liq.ts. */
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, LAMPORTS_PER_SOL, type AccountMeta } from "@solana/web3.js";
import { createMint, createAccount, mintTo, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { loadKp, makeConn, sendTx, sendNoPreflight, acct, conservation, sleep, U } from "../../scripts/_lean-lib.js";
import type { PflState, MktState, LegEval } from "../../src/lean/index.js";

const LABEL = process.env.SMOKE_LABEL!, P = new PublicKey(process.env.SMOKE_CORE!), FUNDER = process.env.SMOKE_FUNDER!, OUT = process.env.SMOKE_OUT!;
if (/\/\.config\/solana\/id\.json$/.test(FUNDER)) throw new Error("id.json not used by this smoke");
const funder = loadKp(FUNDER), O = funder.publicKey, conn = makeConn(process.env.SOLANA_RPC_URL!);
const E6 = 1_000_000n, MINTED = 200_000n * E6, STALE = 60n;
const ROWS = `${OUT}/rows-short-${LABEL}.json`, rows: any[] = [];
const save = () => fs.writeFileSync(ROWS, JSON.stringify(rows, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n");
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${L.maskSecrets(l)}`);
let pass = 0, fail = 0;
function row(id: string, ok: boolean, what: string, expect: string, actual: string, sig?: string, extra?: any) {
  ok ? pass++ : fail++; rows.push({ id, ok, what, expect, actual, sig: sig ?? null, ...(extra ?? {}) }); save();
  say(`${ok ? "PASS" : "FAIL"} ${id}: ${what} | expect ${expect} | actual ${actual}${sig ? ` | ${sig}` : ""}`);
}
const info = (id: string, what: string) => { rows.push({ id, ok: null, what, actual: what }); save(); say(`info ${id}: ${what}`); };
function outcome(err: string | null): { tag: string; ix: number | null } {
  if (!err) return { tag: "OK", ix: null };
  const ie = JSON.parse(err)?.InstructionError; if (!ie) return { tag: err, ix: null };
  const v = ie[1]; return { tag: typeof v === "string" ? v : "Custom" in v ? `Custom:${v.Custom}` : JSON.stringify(v), ix: ie[0] };
}
const name = (t: string) => (t === "!OK" ? "(any failure; compared new vs ctl)" : t === "*" ? "(any; compared new vs ctl)" : t.startsWith("Custom:") ? `${t} ${L.leanErrorName(Number(t.slice(7)))}` : t);
async function attempt(id: string, what: string, expect: string | string[], ixs: TransactionInstruction[], signers: Keypair[] = [], watch: PublicKey[] = [], payer: Keypair = funder) {
  await L.assertCluster(conn, "devnet");
  const before = await Promise.all(watch.map((k) => acct(conn, k)));
  const r = await sendNoPreflight(conn, payer, ixs, signers, 800_000);
  const o = outcome(r.err), exp = Array.isArray(expect) ? expect : [expect];
  const okv = exp.includes(o.tag) || exp.includes("*") || (exp.includes("!OK") && o.tag !== "OK");
  row(id, okv, what, exp.map(name).join(" | "), `${name(o.tag)}${o.ix !== null ? ` (ix#${o.ix})` : ""}`, r.sig, { tag: o.tag });
  if (o.tag !== "OK" && watch.length) {
    const after = await Promise.all(watch.map((k) => acct(conn, k)));
    if (!before.every((b, i) => (b === null && after[i] === null) || (!!b && !!after[i] && b.equals(after[i]!)))) row(`${id}.frame`, false, "rejected but watched bytes moved", "unchanged", "CHANGED");
  }
  if (o.tag === "OK" && !exp.includes("OK") && !exp.includes("*")) row(`${id}.NEW-ACCEPTANCE`, false, "a reject vector was ACCEPTED", "rejected", "OK");
  return { ...r, tag: o.tag };
}
const m = (k: PublicKey, w: boolean, s = false): AccountMeta => ({ pubkey: k, isWritable: w, isSigner: s });
const balOf = async (k: PublicKey) => BigInt((await conn.getTokenAccountBalance(k, "confirmed").catch(() => ({ value: { amount: "0" } }))).value.amount);

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`SHORT ${LABEL}: core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const liqK = Keypair.generate(), K = Keypair.generate(), insK = Keypair.generate(), bufK = Keypair.generate(), orc = Keypair.generate();
  await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: liqK.publicKey, lamports: 20_000_000 }), SystemProgram.transfer({ fromPubkey: O, toPubkey: K.publicKey, lamports: 40_000_000 })]);
  const tok = (owner: PublicKey) => createAccount(conn, funder, mint, owner, Keypair.generate(), { commitment: "confirmed" });
  const fTok = await tok(O), liqTok = await tok(liqK.publicKey);
  await mintTo(conn, funder, mint, fTok, funder, MINTED, [], { commitment: "confirmed" });
  const dexK = Keypair.generate(), DEX = dexK.publicKey;
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: DEX, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }), L.initDex(P, { dex: DEX, admin: O, mint, decimals: 6 })], [dexK]);
  const VAULT = L.deriveDexVault(P, DEX)[0], V: L.VaultAccounts = { dex: DEX, mint, vault: VAULT };
  const newMarket = async () => { const k = Keypair.generate();
    const params: L.MarketParams = { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 0n, maxMoveBps: 40n, maxOi: 1_000_000n * E6, maxStaleness: STALE, minMm: E6, insuranceAuth: insK.publicKey, bufferAuth: bufK.publicKey, maxFrontBps: 5000n };
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
      L.createMarket(P, { dex: DEX, market: k.publicKey, mint, oracleAuth: orc.publicKey, params })], [k]); return k.publicKey; };
  const MK = await newMarket(), MKW = await newMarket();
  await sendTx(conn, funder, [L.depositInsurance(P, V, { market: MK, depositor: O, sourceToken: fTok, amount: 50n * E6 }), L.depositBuffer(P, V, { market: MK, depositor: O, sourceToken: fTok, amount: 50n * E6 }), L.depositBuffer(P, V, { market: MKW, depositor: O, sourceToken: fTok, amount: 1n * E6 })]);
  const users: Record<string, Keypair> = {}, pfls: Record<string, PublicKey> = {};
  async function pfl(nm: string, dep: bigint, ownerKp?: Keypair) { const kp = ownerKp ?? Keypair.generate(); users[nm] = kp; const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
      L.initPortfolio(P, { dex: DEX, portfolio: k.publicKey, owner: kp.publicKey }), ...(dep > 0n ? [L.depositCollateral(P, V, { portfolio: k.publicKey, depositor: O, sourceToken: fTok, amount: dep })] : [])], [k, kp]);
    pfls[nm] = k.publicKey; return k.publicKey; }
  const mkt = async (k = MK) => L.parseMarket((await acct(conn, k))!);
  const P_ = async (k: PublicKey) => L.parsePortfolio((await acct(conn, k))!);
  const leg = (p: L.Portfolio, mk: PublicKey) => p.legs.find((l) => l.market.equals(mk) && l.side !== L.SIDE.FLAT);
  async function oracle(px?: bigint, k = MK) {
    for (let i = 0; i < 20; i++) { const p = px ?? (await mkt(k)).markPrice; const r = await sendNoPreflight(conn, funder, [L.updateOracle(P, { market: k, oracleAuth: orc.publicKey, price: p })], [orc]);
      if (r.ok) return; const t = outcome(r.err).tag; if (t !== "Custom:104" && t !== "Custom:126") throw new Error(`updateOracle ${name(t)}`); await sleep(450); }
    throw new Error("updateOracle never landed");
  }
  async function pump(k: PublicKey, bps: bigint) { let px = (await mkt(k)).markPrice; const target = (100n * E6 * (10000n + bps)) / 10000n;
    while (px < target) { px = px + (px * 39n) / 10000n; if (px > target) px = target; await oracle(px, k); } }
  const open = async (id: string, longNm: string, shortNm: string, qty: bigint, k = MK) => { await oracle(undefined, k);
    return attempt(id, `OPEN ${U(qty)} ${longNm} long / ${shortNm} short on ${k.equals(MK) ? "MK" : "MKW"}`, "OK", (await L.withLegRefresh(conn, [L.trade(P, { dex: DEX, market: k, longPortfolio: pfls[longNm], longOwner: users[longNm].publicKey, shortPortfolio: pfls[shortNm], shortOwner: users[shortNm].publicKey, mode: 0, qty })], { percolator: P })).instructions, [users[longNm], users[shortNm]]); };
  const rawLiq = (keys: AccountMeta[], data: number[]) => new TransactionInstruction({ programId: P, keys, data: Buffer.from(data) });
  const liqKeys = (victim: PublicKey, liqPflKey?: PublicKey, mk = MK) => {
    const k = [m(DEX, true), m(mk, true), m(victim, true), m(liqTok, true), m(mint, false), m(VAULT, true), m(TOKEN_PROGRAM_ID, false)];
    if (liqPflKey) k.push(m(liqPflKey, true), m(liqK.publicKey, false, true));
    return k;
  };
  const data10 = (mode: number, reqQty = 0n) => { const d = Buffer.alloc(10); d.writeUInt8(12, 0); d.writeUInt8(mode, 1); d.writeBigUInt64LE(reqQty, 2); return [...d]; };
  const ata = getAssociatedTokenAddressSync(mint, K.publicKey, false, TOKEN_PROGRAM_ID);
  async function books(id: string) {
    const c = await conservation(conn, P, DEX); let ok = c.ok && c.spl === c.V;
    let tot = 0n; for (const k of [fTok, liqTok, ata, VAULT]) tot += await balOf(k); ok &&= tot === MINTED;
    let sum = 0n; for (const k of Object.values(pfls)) { const b = await acct(conn, k); if (b && b.readUInt32LE(0) === L.MAGIC.PORTFOLIO) { const p = L.parsePortfolio(b); sum += p.capital + p.totalLockedMm; } }
    const dx = L.parseDex((await acct(conn, DEX))!); ok &&= dx.totalCapital === sum;
    row(`${id}.V`, ok, "Dex V == SPL == C+I+R+Rew+B; tokens == minted; Dex.totalCapital == sum(capital + lockedMm)", "all equal", `${c.line.replace(/@slot \d+ /, "")}; tokens ${U(tot)}; C ${U(dx.totalCapital)} vs pfls ${U(sum)}`);
  }
  // ---------------------------------------------------------------- bed: all victims SHORT 2 units at $100 (Sbig 10)
  const Q = 2n * E6;
  await pfl("cp", 20_000n * E6); await pfl("cpW", 20_000n * E6);
  for (const [nm, dep] of [["Sh", 30n], ["Ss1", 15n], ["Ss2", 15n], ["Ss3", 15n], ["Sbk", 10n], ["Sbk2", 10n], ["Sbk3", 10n]] as const) { await pfl(nm, dep * E6); await open(`S0.open-${nm}`, "cp", nm, Q); }
  await pfl("Sbig", 80n * E6); await open("S0.open-Sbig", "cp", "Sbig", 10n * E6);
  await pfl("SbW", 10n * E6); await open("S0.open-SbW", "cpW", "SbW", Q, MKW);
  await pfl("Tprobe", 1000n * E6, liqK); await pfl("Tlong", 1000n * E6, liqK); await pfl("cpS", 20_000n * E6); await open("S0.open-Tlong", "Tlong", "cpS", Q);
  const TK = await pfl("TK", 1000n * E6, K);
  await sendTx(conn, K, [createAssociatedTokenAccountIdempotentInstruction(K.publicKey, ata, K.publicKey, mint, TOKEN_PROGRAM_ID)], [], 60_000);
  const bed = { core: P.toBase58(), dex: DEX.toBase58(), MK: MK.toBase58(), MKW: MKW.toBase58(), liqOwner: liqK.publicKey.toBase58(), keeper: K.publicKey.toBase58(), pfls: Object.fromEntries(Object.entries(pfls).map(([k, v]) => [k, v.toBase58()])) };
  fs.writeFileSync(`${OUT}/bed-short-${LABEL}.json`, JSON.stringify(bed, null, 1) + "\n"); say(`bed ${JSON.stringify(bed)}`);
  await books("S0");
  await pump(MK, 600n); await pump(MKW, 600n);
  info("S1.mark", `MK ${U((await mkt()).markPrice)} MKW ${U((await mkt(MKW)).markPrice)} (+6%)`);
  // ---------------------------------------------------------------- raw vectors
  await oracle();
  for (const md of [0, 1] as const) await attempt(`H${md}.healthy-short`, `mode ${md} on a HEALTHY short (Sh, $30)`, "Custom:116", [rawLiq(liqKeys(pfls.Sh, md ? pfls.Tprobe : undefined), data10(md))], md ? [liqK] : [], [pfls.Sh, MK, DEX]);
  await oracle();
  await attempt("M0.solvent-short-mode0", "mode 0 on a SOLVENT under-MM short (Ss1)", "Custom:103", [rawLiq(liqKeys(pfls.Ss1), data10(0))], [], [pfls.Ss1, MK, DEX]);
  await oracle();
  await attempt("T0.taker-long-side-gate", "mode 1 takeover of the short Ss1 into Tlong, which holds a LONG on MK", "Custom:121", [rawLiq(liqKeys(pfls.Ss1, pfls.Tlong), data10(1))], [liqK], [pfls.Ss1, pfls.Tlong, MK, DEX]);
  { await oracle(); const t0 = await balOf(liqTok), mk0 = await mkt();
    await attempt("T1.takeover-short", "mode 1 takeover of the short Ss1 into Tprobe (fee payer == liqOwner)", "OK", [rawLiq(liqKeys(pfls.Ss1, pfls.Tprobe), data10(1))], [], [], liqK);
    const t1 = await balOf(liqTok), v1 = await P_(pfls.Ss1), tp = await P_(pfls.Tprobe), mk1 = await mkt();
    const expFee = (((Q * mk0.markPrice + E6 - 1n) / E6) * 25n) / 10000n;
    row("T1.effect", t1 - t0 === expFee && !leg(v1, MK) && leg(tp, MK)?.side === L.SIDE.SHORT && mk1.oiShort === mk0.oiShort, "fee = floor(ceil(2 x mark) x 25 bps); victim flat; taker SHORT; OI unchanged", `fee ${U(expFee)}`, `fee ${U(t1 - t0)}; victim ${leg(v1, MK) ? "open" : "gone"}; taker ${leg(tp, MK)?.sideName}; oi short ${U(mk0.oiShort)} -> ${U(mk1.oiShort)}`); }
  await oracle();
  await attempt("T2.partial-too-small", "mode 1 slice reqQty 2 of Sbig's 10 short (remainder under MM: #107)", "Custom:103", [rawLiq(liqKeys(pfls.Sbig, pfls.Tprobe), data10(1, 2n * E6))], [liqK], [pfls.Sbig, MK, DEX]);
  await oracle();
  { await attempt("T3.partial-ok", "mode 1 slice reqQty 7 of Sbig's 10 short (remainder 3 healthy)", "OK", [rawLiq(liqKeys(pfls.Sbig, pfls.Tprobe), data10(1, 7n * E6))], [liqK]);
    info("T3.effect", `Sbig raw ${leg(await P_(pfls.Sbig), MK)?.rawBasis ?? 0}`); }
  await oracle();
  await attempt("B0.bankrupt-short-mode1", "mode 1 takeover of the BANKRUPT short Sbk", "!OK", [rawLiq(liqKeys(pfls.Sbk, pfls.Tprobe), data10(1))], [liqK], [pfls.Sbk, MK, DEX]);
  const snap = async (k = MK) => { const x = await mkt(k); return `status ${x.status} buf ${U(x.buffer)} ins ${U(x.insurance)} oi ${U(x.oiLong)}/${U(x.oiShort)} raw ${x.rawBasisLong}/${x.rawBasisShort} adl ${x.adlLong}/${x.adlShort}`; };
  await oracle();
  { const s0 = await snap(); await attempt("B1.bankrupt-short-mode0", "mode 0 on the bankrupt short Sbk", "OK", [rawLiq(liqKeys(pfls.Sbk), data10(0))]); info("B1.effect", `${s0} -> ${await snap()}`); }
  await oracle();
  { const s0 = await snap(); await attempt("B2.bankrupt-short-legacy", "LEGACY 1-byte [12] on the bankrupt short Sbk2", "*", [rawLiq(liqKeys(pfls.Sbk2), [12])]); info("B2.effect", `${s0} -> ${await snap()}`); }
  await oracle(undefined, MKW);
  { const s0 = await snap(MKW); await attempt("W1.short-empties-buffer", "mode 0 on the bankrupt short SbW (bad debt ~$2 > MKW buffer $1)", "OK", [rawLiq(liqKeys(pfls.SbW, undefined, MKW), data10(0))]);
    const x = await mkt(MKW); info("W1.effect", `${s0} -> ${await snap(MKW)}`);
    row("W1.winddown", x.status === L.STATUS.WINDDOWN && x.buffer === 0n, "buffer emptied, market WINDDOWN", "status 1, buffer 0", `status ${x.status}, buffer ${U(x.buffer)}`); }
  await books("R");
  // ---------------------------------------------------------------- the keeper's planner on the remaining short victims (Ss2, Ss3, Sbk3)
  const dex = DEX;
  for (let t = 1; t <= 3; t++) {
    await oracle();
    const slot = BigInt(await conn.getSlot("confirmed")), cur = slot + 1n;
    const mks = new Map<string, MktState>([[MK.toBase58(), L.marketState(MK, (await acct(conn, MK))!)]]);
    const victims: PflState[] = []; for (const nm of ["Ss2", "Ss3", "Sbk3", "Sh", "cp"]) victims.push(L.portfolioState(pfls[nm], (await acct(conn, pfls[nm]))!));
    let tk = L.portfolioState(TK, (await acct(conn, TK))!);
    const evals: LegEval[] = []; for (const p of victims) evals.push(...L.evaluatePortfolio(p, mks, cur, new Set([MK.toBase58()])));
    const plan = L.planTick(evals, mks, { ...L.DEFAULT_LIQUIDATOR_POLICY, takeover: true, exclude: new Set([TK.toBase58()]), firewallBps: 2500n, refreshMinLoss: 250_000n, repayMinLoss: 10_000n });
    const pn = (k: string) => Object.entries(pfls).find(([, v]) => v.toBase58() === k)![0];
    info(`K.t${t}.plan`, `liquidations [${plan.liquidations.map((x) => `${pn(x.eval.portfolio)}:mode${x.decision.mode}:${x.decision.reason}`).join(" ")}]`);
    if (!plan.liquidations.length) break;
    for (const x of plan.liquidations) {
      const e = x.eval, mode = x.decision.mode;
      let reqQty = 0n, pl = e.liq;
      if (mode === 1) { const sp = L.planTakeoverSlice(victims.find((p) => p.key === e.portfolio)!, e.legIndex, mks, tk, cur, { slice: true, safetyBps: 100n }); if (!sp.feasible) { info(`K.t${t}.unserved-${pn(e.portfolio)}`, `${sp.reason}`); continue; } reqQty = sp.reqQty; pl = sp.sim.liq; }
      // the keeper's liquidationIxs lines
      const ixs: TransactionInstruction[] = [], trailing: PublicKey[] = [];
      for (const s of e.siblings) { const a = { dex, market: new PublicKey(s.market), portfolio: new PublicKey(e.portfolio) }; ixs.push(s.kind === "probe" ? L.refreshLegProbe(P, a) : L.refreshLeg(P, a)); trailing.push(a.market); }
      if (mode === 1) for (const l of tk.legs) { if (l.side === L.SIDE.FLAT || l.market === e.market) continue; ixs.push(L.refreshLeg(P, { dex, market: new PublicKey(l.market), portfolio: TK })); trailing.push(new PublicKey(l.market)); }
      ixs.push(L.appendLegMarkets(L.liquidate(P, V, { market: new PublicKey(e.market), portfolio: new PublicKey(e.portfolio), liquidatorToken: ata, mode, reqQty, ...(mode === 1 ? { liqPortfolio: TK, liqOwner: K.publicKey } : {}) }), trailing));
      const tx = new Transaction({ feePayer: K.publicKey, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 + t }), ...ixs);
      const sim = await conn.simulateTransaction(tx);
      const id = `K.t${t}.liq-mode${mode}-${pn(e.portfolio)}`;
      if (sim.value.err) { row(id, false, `KEEPER-PLANNED mode ${mode} [${x.decision.reason}] SHORT of ${pn(e.portfolio)} [keeper simulation]`, "OK", JSON.stringify(sim.value.err), undefined, { tag: JSON.stringify(sim.value.err) }); continue; }
      const t0 = await balOf(ata), m0 = mks.get(e.market)!;
      const sig = await sendTx(conn, K, ixs, [], 400_000 + t);
      row(id, true, `KEEPER-PLANNED mode ${mode} [${x.decision.reason}] SHORT ${e.rawBasis} of ${pn(e.portfolio)} (payer = liqOwner = ATA owner)${reqQty ? ` SLICE ${reqQty}` : ""}`, "OK", "OK", sig, { tag: "OK" });
      const fee = (await balOf(ata)) - t0, va = await acct(conn, new PublicKey(e.portfolio)), ma = await acct(conn, MK);
      const closed = e.rawBasis - (L.portfolioState(e.portfolio, va!).legs.find((l) => l.index === e.legIndex && l.side !== L.SIDE.FLAT)?.rawBasis ?? 0n);
      const bufPaid = (L.marketState(MK, ma!).cumBadDebtPaid - m0.cumBadDebtPaid) & ((1n << 64n) - 1n);
      info(`${id}.prediction`, `on-chain rawClose ${closed} fee ${U(fee)} bufferPaid ${U(bufPaid)} | predicted ${pl.rawClose} / ${U(pl.liqFee)} / ${U(pl.settle.bufferPaid)} | ${closed === pl.rawClose && fee === pl.liqFee && bufPaid === pl.settle.bufferPaid ? "prediction MATCH" : "prediction differs"}`);
      if (mode === 1) tk = L.portfolioState(TK, (await acct(conn, TK))!);
    }
  }
  await books("K");
  for (const kp of [K, liqK]) { const lam = await conn.getBalance(kp.publicKey, "confirmed"); if (lam > 10_000) await sendTx(conn, kp, [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: O, lamports: lam - 5_000 })], [], 10_000); }
  say(`DONE ${LABEL}: ${pass} pass, ${fail} fail; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { say(`ABORT ${LABEL}: ${L.maskSecrets(String(e?.stack ?? e))}`); save(); process.exit(2); });
