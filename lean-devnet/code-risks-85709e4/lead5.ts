/** DEVNET ONLY. CODE-RISKS-85709e4 lead 5: Op 12 health is PER LEG (`freeCap + legLock + leg.posPnl < leg.cachedMm`),
 *  so a sibling leg's UNREALIZED posPnl does not count. Frozen 85709e4 core on a fresh id (deploy.sh).
 *  Bed: two markets MB / ME (custom oracle, $100, IM 500 / MM 250 / liqFee 50 bps like r16, maxFrontBps 5000, ME insurance $50).
 *  Victims V (attack) and V2 (control): IDENTICAL cross portfolios, $25, long MB 2 + short ME 2 vs cp.
 *  Attacker: self-trade pair AL long ME 3 / AS short ME 3. Liquidator T.  Both marks -9% (oracle steps, nobody refreshes).
 *    A  (attack)  refresh AS only (winner: totalPosPnl up, realizedPool not)  ->  V's ME gain cannot realize (R + availIns <
 *                 totalPosPnl)  ->  read V: portfolio equity incl. ME posPnl >= totalMm (healthy), MB per-leg equity < MB MM
 *                 ->  keeper-shaped mode 1 takeover of V's MB leg  =>  OK expected (fee to T's token).
 *    B  (control) refresh the losers cp/ME and AL  ->  R covers totalPosPnl  ->  V2's ME gain realizes into capital
 *                 ->  the same takeover of V2's MB leg  =>  116 positionHealthy expected.
 *  Env: CR_CORE, CR_FUNDER, CR_OUT, SOLANA_RPC_URL. */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { createMint, createAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { loadKp, makeConn, sendTx, sendNoPreflight, acct, sleep, U } from "../../scripts/_lean-lib.js";

const P = new PublicKey(process.env.CR_CORE!), funder = loadKp(process.env.CR_FUNDER!), O = funder.publicKey, OUT = process.env.CR_OUT!;
const conn = makeConn(process.env.SOLANA_RPC_URL!);
const E6 = 1_000_000n, MINTED = 100_000n * E6, STALE = 150n;
const rows: any[] = []; const save = () => fs.writeFileSync(`${OUT}/rows-lead5.json`, JSON.stringify(rows, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n");
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${L.maskSecrets(l)}`);
let pass = 0, fail = 0;
function row(id: string, ok: boolean, what: string, expect: string, actual: string, sig?: string) { ok ? pass++ : fail++; rows.push({ id, ok, what, expect, actual, sig: sig ?? null }); save(); say(`${ok ? "PASS" : "FAIL"} ${id}: ${what} | expect ${expect} | actual ${actual}${sig ? ` | ${sig}` : ""}`); }
const info = (id: string, what: string) => { rows.push({ id, ok: null, what }); save(); say(`info ${id}: ${what}`); };
function tagOf(err: string | null) { if (!err) return "OK"; const ie = JSON.parse(err)?.InstructionError; if (!ie) return err; const v = ie[1]; return (typeof v === "string" ? v : "Custom" in v ? `Custom:${v.Custom}` : JSON.stringify(v)) + ` (ix#${ie[0]})`; }
async function attempt(id: string, what: string, expect: string, ixs: TransactionInstruction[], signers: Keypair[] = []) {
  await L.assertCluster(conn, "devnet");
  const r = await sendNoPreflight(conn, funder, ixs, signers, 800_000); const t = tagOf(r.err);
  row(id, t.startsWith(expect), what, expect, t, r.sig); return { ...r, tag: t };
}

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`LEAD5 core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const liqK = Keypair.generate(), insK = Keypair.generate(), bufK = Keypair.generate(), orc = Keypair.generate();
  const tok = (owner: PublicKey) => createAccount(conn, funder, mint, owner, Keypair.generate(), { commitment: "confirmed" });
  const fTok = await tok(O), liqTok = await tok(liqK.publicKey);
  await mintTo(conn, funder, mint, fTok, funder, MINTED, [], { commitment: "confirmed" });
  const dk = Keypair.generate();
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: dk.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }),
    L.initDex(P, { dex: dk.publicKey, admin: O, mint, decimals: 6 })], [dk]);
  const DEX = dk.publicKey, VA: L.VaultAccounts = { dex: DEX, mint, vault: L.deriveDexVault(P, DEX)[0] };
  const newMarket = async () => { const k = Keypair.generate();
    const params: L.MarketParams = { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 50n, tradeFeeBps: 0n, maxMoveBps: 30n, maxOi: 1_000_000n * E6, maxStaleness: STALE, minMm: E6,
      insuranceAuth: insK.publicKey, bufferAuth: bufK.publicKey, maxFrontBps: 5000n };
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
      L.createMarket(P, { dex: DEX, market: k.publicKey, mint, oracleAuth: orc.publicKey, params })], [k]); return k.publicKey; };
  const MB = await newMarket(), ME = await newMarket();
  await sendTx(conn, funder, [L.depositInsurance(P, VA, { market: ME, depositor: O, sourceToken: fTok, amount: 50n * E6 }), L.depositBuffer(P, VA, { market: ME, depositor: O, sourceToken: fTok, amount: 50n * E6 }),
    L.depositInsurance(P, VA, { market: MB, depositor: O, sourceToken: fTok, amount: 50n * E6 }), L.depositBuffer(P, VA, { market: MB, depositor: O, sourceToken: fTok, amount: 50n * E6 })]);
  const users: Record<string, Keypair> = {}, pf: Record<string, PublicKey> = {};
  async function pfl(nm: string, dep: bigint, kp = Keypair.generate()) { users[nm] = kp; const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
      L.initPortfolio(P, { dex: DEX, portfolio: k.publicKey, owner: kp.publicKey }), L.depositCollateral(P, VA, { portfolio: k.publicKey, depositor: O, sourceToken: fTok, amount: dep })], [k, kp]); pf[nm] = k.publicKey; }
  const mkt = async (k: PublicKey) => L.parseMarket((await acct(conn, k))!);
  const PF = async (nm: string) => L.parsePortfolio((await acct(conn, pf[nm]))!);
  const leg = (p: L.Portfolio, mk: PublicKey) => p.legs.find((l) => l.market.equals(mk) && l.side !== L.SIDE.FLAT);
  async function oracle(k: PublicKey, px?: bigint) {
    for (let i = 0; i < 25; i++) { const p = px ?? (await mkt(k)).markPrice; const r = await sendNoPreflight(conn, funder, [L.updateOracle(P, { market: k, oracleAuth: orc.publicKey, price: p })], [orc]);
      if (r.ok) return; const t = tagOf(r.err); if (!/Custom:(104|126)/.test(t)) throw new Error(`updateOracle ${t}`); await sleep(450); }
    throw new Error("updateOracle never landed"); }
  async function drop(k: PublicKey, bps: bigint) { let px = (await mkt(k)).markPrice; const target = (100n * E6 * (10000n - bps)) / 10000n;
    while (px > target) { px = px - (px * 29n) / 10000n; if (px < target) px = target; await oracle(k, px); } }
  const open = async (id: string, longNm: string, shortNm: string, qty: bigint, k: PublicKey) => { await oracle(k);
    return attempt(id, `open ${U(qty)} ${longNm} long / ${shortNm} short on ${k.equals(MB) ? "MB" : "ME"}`, "OK", (await L.withLegRefresh(conn, [L.trade(P, { dex: DEX, market: k, longPortfolio: pf[longNm], longOwner: users[longNm].publicKey, shortPortfolio: pf[shortNm], shortOwner: users[shortNm].publicKey, mode: 0, qty })], { percolator: P })).instructions, [users[longNm], users[shortNm]]); };
  const takeover = (victim: string) => {
    const liq = L.liquidate(P, VA, { market: MB, portfolio: pf[victim], liquidatorToken: liqTok, mode: 1, reqQty: 0n, liqPortfolio: pf.T, liqOwner: liqK.publicKey });
    return [L.refreshLeg(P, { dex: DEX, market: ME, portfolio: pf[victim] }), L.appendLegMarkets(liq, [ME])]; };
  const health = (p: L.Portfolio) => { const pnl = p.legs.reduce((a, l) => a + l.posPnl, 0n), eq = p.capital + p.totalLockedMm + pnl, lb = leg(p, MB)!, le = leg(p, ME)!;
    return { eq, pnl, legEq: p.capital + lb.lockedMm + lb.posPnl, mmB: lb.cachedMm, s: `capital ${U(p.capital)} locked ${U(p.totalLockedMm)} MB{lock ${U(lb.lockedMm)} posPnl ${U(lb.posPnl)} mm ${U(lb.cachedMm)}} ME{lock ${U(le.lockedMm)} posPnl ${U(le.posPnl)} mm ${U(le.cachedMm)}} totalMm ${U(p.totalMm)} totalIm ${U(p.totalIm)}` }; };
  const mline = async (k: PublicKey) => { const x = await mkt(k); return `R ${U(x.realizedPool)} P+ ${U(x.totalPosPnl)} I ${U(x.insurance)} F ${U(x.insFronted)} mark ${U(x.markPrice)}`; };

  await pfl("cp", 20_000n * E6); await pfl("V", 25n * E6); await pfl("V2", 25n * E6); await pfl("AL", 30n * E6); await pfl("AS", 30n * E6); await pfl("T", 200n * E6, liqK);
  const Q = 2n * E6;
  for (const v of ["V", "V2"]) { await open(`O.${v}-MB`, v, "cp", Q, MB); await open(`O.${v}-ME`, "cp", v, Q, ME); }
  await open("O.attacker-pair-ME", "AL", "AS", 3n * E6, ME);
  fs.writeFileSync(`${OUT}/bed-lead5.json`, JSON.stringify({ core: P.toBase58(), dex: DEX.toBase58(), MB: MB.toBase58(), ME: ME.toBase58(), pfls: Object.fromEntries(Object.entries(pf).map(([k, v]) => [k, v.toBase58()])) }, null, 1) + "\n");
  info("O.V", health(await PF("V")).s);
  await drop(MB, 900n); await drop(ME, 900n);
  info("D.marks", `MB ${await mline(MB)} | ME ${await mline(ME)}`);

  // ---------------- A: attack on V
  await oracle(MB); await oracle(ME);
  await attempt("A1.refresh-attacker-winner", "RefreshLeg AS (ME short, winner) only; AL / cp losers left unrefreshed", "OK", [L.refreshLeg(P, { dex: DEX, market: ME, portfolio: pf.AS })]);
  info("A1.ME", `ME ${await mline(ME)}; AS posPnl ${U(leg(await PF("AS"), ME)!.posPnl)} (pending: R + min((I+F)/2 - F, I) < P+)`);
  await attempt("A2.refresh-V", "RefreshLeg V's ME then MB (state read only)", "OK", [L.refreshLeg(P, { dex: DEX, market: ME, portfolio: pf.V }), L.refreshLeg(P, { dex: DEX, market: MB, portfolio: pf.V })]);
  { const h = health(await PF("V"));
    row("A2.state", h.eq >= (await PF("V")).totalMm && h.legEq < h.mmB && h.pnl > 0n, "V: portfolio equity (capital + locked + sum posPnl) >= totalMm, but MB per-leg equity (capital + MB lock + MB posPnl) < MB MM; ME gain unrealized",
      "eq >= totalMm, legEq < mmB, posPnl > 0", `eq ${U(h.eq)} (sum posPnl ${U(h.pnl)}) | MB legEq ${U(h.legEq)} vs mm ${U(h.mmB)} | ${h.s}`); }
  await oracle(MB); await oracle(ME);
  { const t0 = BigInt((await conn.getTokenAccountBalance(liqTok)).value.amount);
    const r = await attempt("A3.takeover", "keeper-shaped mode 1 takeover of V's MB leg (ME sibling refreshed + trailing) into T", "OK", takeover("V"), [liqK]);
    const t1 = BigInt((await conn.getTokenAccountBalance(liqTok)).value.amount), v = await PF("V");
    info("A3.effect", `fee to liquidator ${U(t1 - t0)}; V after: MB leg ${leg(v, MB) ? "OPEN" : "gone"}, ME ${leg(v, ME)?.sideName} posPnl ${U(leg(v, ME)?.posPnl ?? 0n)}, capital ${U(v.capital)} locked ${U(v.totalLockedMm)}; T MB ${leg(await PF("T"), MB)?.sideName ?? "none"}; ${r.tag}`); }

  // ---------------- B: control on V2 (same prices)
  await oracle(MB); await oracle(ME);
  await attempt("B1.refresh-losers", "RefreshLeg the ME losers: cp (long ME) and AL", "OK", [L.refreshLeg(P, { dex: DEX, market: ME, portfolio: pf.cp }), L.refreshLeg(P, { dex: DEX, market: ME, portfolio: pf.AL })]);
  info("B1.ME", `ME ${await mline(ME)}`);
  await attempt("B2.refresh-V2", "RefreshLeg V2's ME then MB (state read only)", "OK", [L.refreshLeg(P, { dex: DEX, market: ME, portfolio: pf.V2 }), L.refreshLeg(P, { dex: DEX, market: MB, portfolio: pf.V2 })]);
  { const h = health(await PF("V2")); row("B2.state", h.legEq >= h.mmB && leg(await PF("V2"), ME)!.posPnl === 0n, "V2: ME gain realized into capital; MB per-leg equity >= MB MM", "legEq >= mmB, ME posPnl 0", `eq ${U(h.eq)} | MB legEq ${U(h.legEq)} vs mm ${U(h.mmB)} | ${h.s}`); }
  await oracle(MB); await oracle(ME);
  await attempt("B3.takeover", "the same takeover of V2's MB leg", "Custom:116", takeover("V2"), [liqK]);
  say(`DONE pass ${pass} fail ${fail}`);
})().catch((e) => { console.error(L.maskSecrets(String(e?.stack ?? e))); process.exit(1); });
