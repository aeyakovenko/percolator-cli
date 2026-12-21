/** DEVNET ONLY. percolator-lean 44bccfd..2b8dbc6 (in the tested head): Core Op 12 Liquidate on the #128 DSL (Impl/LiquidateDsl.lean).
 *  The SAME vectors run on the new core and on the CONTROL (ee27982 core 5aa8bb9c, hand-written handleLiquidate).
 *  Every successful liquidation is sent in the SHAPE OUR MAINNET KEEPER SENDS (scripts/_lean-liquidator.ts liquidationIxs):
 *  [RefreshLeg / probe of the victim's sibling legs] + liquidate(P, V, {market, portfolio, liquidatorToken, mode, reqQty[, liqPortfolio,
 *  liqOwner]}) with explicit mode + reqQty (10-byte data) and appendLegMarkets(trailing sibling markets); plus one legacy 1-byte [12].
 *    A (MK, -4.9%): healthy (116 both modes); solvent under-MM: mode 0 -> 103, mode 1 takeover OK (fee = notional x 25 bps exactly to the
 *      liquidator token); fee cap (fee == availCap); taker IM -1 -> 107 / exact -> OK (measured on a probe takeover); partial (#107):
 *      remainder kept healthy -> OK, too-small partial -> 103; rejects: mode 2, unsigned / stranger liqOwner, liqPfl == victim, mode 1 with
 *      7 accounts, liqTok == vault, dex == mkt, pfl == mkt, wrong vault / mint / token program, read-only x3, another Dex's victim, no leg;
 *      stale oracle (106); WINDDOWN (101)
 *    B (MK2, -6%): mode 1 on a bankrupt leg, mode 0 bankrupt (keeper shape) + legacy 1-byte form: buckets (insurance / buffer / adl / oi /
 *      realized / insFronted / status) before -> after, winner refresh (fronting, maxFrontBps 5000); multi-leg victim: mode 0 without the
 *      sibling refresh (122) vs keeper shape with sibling RefreshLeg + trailing market (OK)
 *    V after every block: Dex V == SPL == C+I+R+Rew+B, tokens == minted, Dex.totalCapital == sum(capital + lockedMm)
 *  Env as smoke.ts (SMOKE_LABEL, SMOKE_CORE, SMOKE_FUNDER, SMOKE_OUT, SOLANA_RPC_URL). */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, LAMPORTS_PER_SOL, type AccountMeta } from "@solana/web3.js";
import { createMint, createAccount, mintTo, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { loadKp, makeConn, sendTx, sendNoPreflight, acct, conservation, sleep, U } from "../../scripts/_lean-lib.js";

const LABEL = process.env.SMOKE_LABEL!, P = new PublicKey(process.env.SMOKE_CORE!), FUNDER = process.env.SMOKE_FUNDER!, OUT = process.env.SMOKE_OUT!;
if (/\/\.config\/solana\/id\.json$/.test(FUNDER)) throw new Error("id.json not used by this smoke");
const funder = loadKp(FUNDER), O = funder.publicKey, conn = makeConn(process.env.SOLANA_RPC_URL!);
const E6 = 1_000_000n, MINTED = 200_000n * E6, STALE = 30n;
const ROWS = `${OUT}/rows-liq-${LABEL}.json`, rows: any[] = [];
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
async function attempt(id: string, what: string, expect: string | string[], ixs: TransactionInstruction[], signers: Keypair[] = [], watch: PublicKey[] = []) {
  await L.assertCluster(conn, "devnet");
  const before = await Promise.all(watch.map((k) => acct(conn, k)));
  const r = await sendNoPreflight(conn, funder, ixs, signers, 800_000);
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
  say(`LIQ ${LABEL}: core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const mint2 = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const liqK = Keypair.generate(), stranger = Keypair.generate(), insK = Keypair.generate(), bufK = Keypair.generate();
  const tok = (mk: PublicKey, owner: PublicKey) => createAccount(conn, funder, mk, owner, Keypair.generate(), { commitment: "confirmed" });
  const fTok = await tok(mint, O), fTok2 = await tok(mint, O), liqTok = await tok(mint, liqK.publicKey), liqTokM2 = await tok(mint2, liqK.publicKey);
  await mintTo(conn, funder, mint, fTok, funder, MINTED, [], { commitment: "confirmed" });
  const newDex = async () => { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }),
      L.initDex(P, { dex: k.publicKey, admin: O, mint, decimals: 6 })], [k]); return k.publicKey; };
  const orc = Keypair.generate();
  const newMarket = async (dex: PublicKey) => { const k = Keypair.generate();
    const params: L.MarketParams = { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 0n, maxMoveBps: 40n, maxOi: 1_000_000n * E6, maxStaleness: STALE, minMm: E6,
      insuranceAuth: insK.publicKey, bufferAuth: bufK.publicKey, maxFrontBps: 5000n };
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
      L.createMarket(P, { dex, market: k.publicKey, mint, oracleAuth: orc.publicKey, params })], [k]); return k.publicKey; };
  const DEX = await newDex(), VAULT = L.deriveDexVault(P, DEX)[0], VA: L.VaultAccounts = { dex: DEX, mint, vault: VAULT };
  const DEX2 = await newDex(), VAULT2 = L.deriveDexVault(P, DEX2)[0], VA2: L.VaultAccounts = { dex: DEX2, mint, vault: VAULT2 };
  const MK = await newMarket(DEX), MK2 = await newMarket(DEX), MKX = await newMarket(DEX2);
  const users: Record<string, Keypair> = {}; const pfls: Record<string, PublicKey> = {}; const pflDex: Record<string, PublicKey> = {};
  async function pfl(nm: string, dep: bigint, ownerKp?: Keypair, dex = DEX, va = VA) { const kp = ownerKp ?? Keypair.generate(); users[nm] = kp; const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
      L.initPortfolio(P, { dex, portfolio: k.publicKey, owner: kp.publicKey }), ...(dep > 0n ? [L.depositCollateral(P, va, { portfolio: k.publicKey, depositor: O, sourceToken: fTok, amount: dep })] : [])], [k, kp]);
    pfls[nm] = k.publicKey; pflDex[nm] = dex; return k.publicKey; }
  await sendTx(conn, funder, [L.depositInsurance(P, VA, { market: MK2, depositor: O, sourceToken: fTok, amount: 50n * E6 }), L.depositBuffer(P, VA, { market: MK2, depositor: O, sourceToken: fTok, amount: 50n * E6 })]);
  await pfl("cp", 20_000n * E6); await pfl("cp2", 20_000n * E6);
  const mkt = async (k = MK) => L.parseMarket((await acct(conn, k))!);
  const P_ = async (k: PublicKey) => L.parsePortfolio((await acct(conn, k))!);
  const leg = (p: L.Portfolio, mk: PublicKey) => p.legs.find((l) => l.market.equals(mk) && l.side !== L.SIDE.FLAT);
  async function oracle(px?: bigint, k = MK) {
    for (let i = 0; i < 20; i++) { const p = px ?? (await mkt(k)).markPrice; const r = await sendNoPreflight(conn, funder, [L.updateOracle(P, { market: k, oracleAuth: orc.publicKey, price: p })], [orc]);
      if (r.ok) return; const t = outcome(r.err).tag; if (t !== "Custom:104" && t !== "Custom:126") throw new Error(`updateOracle ${name(t)}`); await sleep(450); }
    throw new Error("updateOracle never landed");
  }
  async function drop(k: PublicKey, bps: bigint) { let px = (await mkt(k)).markPrice; const target = (100n * E6 * (10000n - bps)) / 10000n;
    while (px > target) { px = px - (px * 39n) / 10000n; if (px < target) px = target; await oracle(px, k); } }
  const open = async (id: string, longNm: string, shortNm: string, qty: bigint, k = MK) => { await oracle(undefined, k);
    return attempt(id, `OPEN ${U(qty)} ${longNm} long / ${shortNm} short on ${k.equals(MK) ? "MK" : "MK2"} (other legs refreshed + trailing)`, "OK", (await L.withLegRefresh(conn, [L.trade(P, { dex: DEX, market: k, longPortfolio: pfls[longNm], longOwner: users[longNm].publicKey, shortPortfolio: pfls[shortNm], shortOwner: users[shortNm].publicKey, mode: 0, qty })], { percolator: P })).instructions, [users[longNm], users[shortNm]]); };
  // keeper-shaped liquidation (scripts/_lean-liquidator.ts liquidationIxs)
  function keeperIxs(victim: PublicKey, market: PublicKey, mode: 0 | 1, reqQty: bigint, siblings: { market: PublicKey; probe: boolean }[], liqPfl?: { key: PublicKey; otherMarkets: PublicKey[] }, dex = DEX, va = VA) {
    const ixs: TransactionInstruction[] = [], trailing: PublicKey[] = [];
    for (const s of siblings) { const a = { dex, market: s.market, portfolio: victim }; ixs.push(s.probe ? L.refreshLegProbe(P, a) : L.refreshLeg(P, a)); trailing.push(s.market); }
    if (mode === 1 && liqPfl) for (const om of liqPfl.otherMarkets) { ixs.push(L.refreshLeg(P, { dex, market: om, portfolio: liqPfl.key })); trailing.push(om); }
    const liq = L.liquidate(P, va, { market, portfolio: victim, liquidatorToken: liqTok, mode, reqQty, ...(mode === 1 ? { liqPortfolio: liqPfl!.key, liqOwner: liqK.publicKey } : {}) });
    ixs.push(L.appendLegMarkets(liq, trailing));
    return ixs;
  }
  const rawLiq = (keys: AccountMeta[], data: number[]) => new TransactionInstruction({ programId: P, keys, data: Buffer.from(data) });
  const liqKeys = (victim: PublicKey, o: Partial<Record<"dex" | "mkt" | "pfl" | "tok" | "mint" | "vault" | "tp" | "lp" | "lo", AccountMeta | null>> = {}, liqPflKey?: PublicKey, mk = MK) => {
    const k = [o.dex ?? m(DEX, true), o.mkt ?? m(mk, true), o.pfl ?? m(victim, true), o.tok ?? m(liqTok, true), o.mint ?? m(mint, false), o.vault ?? m(VAULT, true), o.tp ?? m(TOKEN_PROGRAM_ID, false)];
    if (liqPflKey) { k.push(o.lp === undefined ? m(liqPflKey, true) : o.lp!); if (o.lo !== null) k.push(o.lo ?? m(liqK.publicKey, false, true)); }
    return k;
  };
  const mode1Data = (reqQty = 0n, mode = 1) => { const d = Buffer.alloc(10); d.writeUInt8(12, 0); d.writeUInt8(mode, 1); d.writeBigUInt64LE(reqQty, 2); return [...d]; };
  async function books(id: string) {
    let ok = true; const parts: string[] = [];
    for (const d of [DEX, DEX2]) { const c = await conservation(conn, P, d); ok &&= c.ok && c.spl === c.V; parts.push(c.line.replace(/@slot \d+ /, "")); }
    let tot = 0n; for (const k of [fTok, fTok2, liqTok, VAULT, VAULT2]) tot += await balOf(k); ok &&= tot === MINTED;
    let sum = 0n; for (const [nm, k] of Object.entries(pfls)) { if (!pflDex[nm].equals(DEX)) continue; const b = await acct(conn, k); if (b && b.readUInt32LE(0) === L.MAGIC.PORTFOLIO) { const p = L.parsePortfolio(b); sum += p.capital + p.totalLockedMm; } }
    const dx = L.parseDex((await acct(conn, DEX))!); ok &&= dx.totalCapital === sum;
    row(`${id}.V`, ok, "every Dex V == SPL == C+I+R+Rew+B; tokens == minted; Dex.totalCapital == sum(capital + lockedMm)", "all equal", `${parts.join(" || ")}; tokens ${U(tot)}; C ${U(dx.totalCapital)} vs pfls ${U(sum)}`);
  }

  // ------------------------------------------------------------------ A: MK victims, all long 2 units at $100
  const Q = 2n * E6;
  for (const [nm, dep] of [["Vh", 30n], ["Va", 12n], ["Vb", 12n], ["Vc", 12n], ["Vd", 12n], ["Ve", 12n], ["Vcap", 10n]] as const) { await pfl(nm, dep * E6); await open(`A0.open-${nm}`, nm, "cp", Q); }
  await pfl("Vbig", 60n * E6); await open("A0.open-Vbig", "Vbig", "cp", 10n * E6);
  await pfl("Vml", 20n * E6); await open("A0.open-Vml-MK", "Vml", "cp", Q); await open("A0.open-Vml-MK2", "Vml", "cp2", Q, MK2);
  await pfl("Vbk", 10n * E6); await open("A0.open-Vbk", "Vbk", "cp2", Q, MK2);
  await pfl("Vbk2", 10n * E6); await open("A0.open-Vbk2", "Vbk2", "cp2", Q, MK2);
  await pfl("Tprobe", 1000n * E6, liqK); await pfl("flat", 50n * E6);
  await pfl("Vx", 12n * E6, undefined, DEX2, VA2);
  const bed = { core: P.toBase58(), dex: DEX.toBase58(), dex2: DEX2.toBase58(), market: MK.toBase58(), market2: MK2.toBase58(), liqOwner: liqK.publicKey.toBase58(), liqTok: liqTok.toBase58(), pfls: Object.fromEntries(Object.entries(pfls).map(([k, v]) => [k, v.toBase58()])) };
  fs.writeFileSync(`${OUT}/bed-liq-${LABEL}.json`, JSON.stringify(bed, null, 1) + "\n"); say(`bed ${JSON.stringify(bed)}`);
  await books("A0");
  await drop(MK, 490n);
  info("A1.mark", `MK mark ${U((await mkt()).markPrice)} (-4.9%)`);
  // healthy
  await oracle();
  for (const md of [0, 1] as const) await attempt(`A2.healthy-mode${md}`, `mode ${md} on a HEALTHY portfolio (Vh, $30)`, "Custom:116", keeperIxs(pfls.Vh, MK, md, 0n, [], md === 1 ? { key: pfls.Tprobe, otherMarkets: [] } : undefined), md === 1 ? [liqK] : [], [pfls.Vh, MK, DEX]);
  // solvent under-MM: mode 0 rejected by the mode gate; takeover (keeper shape) with exact fee
  await oracle();
  await attempt("A3.solvent-mode0", "mode 0 on a SOLVENT under-MM victim (Va)", "Custom:103", keeperIxs(pfls.Va, MK, 0, 0n, []), [], [pfls.Va, MK, DEX]);
  { await oracle(); const t0 = await balOf(liqTok), v0 = await P_(pfls.Va), mk0 = await mkt();
    await attempt("A4.takeover", "KEEPER SHAPE mode 1 reqQty 0 takeover of Va into Tprobe (liqOwner signs)", "OK", keeperIxs(pfls.Va, MK, 1, 0n, [], { key: pfls.Tprobe, otherMarkets: [] }), [liqK]);
    const t1 = await balOf(liqTok), v1 = await P_(pfls.Va), tp = await P_(pfls.Tprobe), mk1 = await mkt();
    const notional = (Q * mk0.markPrice + E6 - 1n) / E6, expFee = (notional * 25n) / 10000n;
    row("A4.effect", t1 - t0 === expFee && !leg(v1, MK) && leg(tp, MK)?.side === L.SIDE.LONG && mk1.oiLong === mk0.oiLong, "fee = floor(ceil(2 x mark) x 25 bps) to the liquidator token; victim flat; taker LONG; OI unchanged",
      `fee ${U(expFee)}`, `fee ${U(t1 - t0)}; victim leg ${leg(v1, MK) ? "open" : "gone"}; taker ${leg(tp, MK)?.sideName} raw ${leg(tp, MK)?.rawBasis}; oi ${U(mk0.oiLong)} -> ${U(mk1.oiLong)}; victim cap+locked ${U(v0.capital + v0.totalLockedMm)} -> ${U(v1.capital + v1.totalLockedMm)}`); }
  // taker IM +-1
  { const tp = await P_(pfls.Tprobe), need = tp.totalIm; info("A5.need", `taker IM after taking 2 units: totalIm ${U(need)}`);
    await pfl("Tm1", need - 1n, liqK); await pfl("Tex", need, liqK);
    await oracle();
    await attempt("A5.taker-minus1", `takeover of Vb into a taker holding totalIm - 1 (${U(need - 1n)})`, "Custom:107", keeperIxs(pfls.Vb, MK, 1, 0n, [], { key: pfls.Tm1, otherMarkets: [] }), [liqK], [pfls.Vb, pfls.Tm1, MK, DEX]);
    await oracle();
    await attempt("A6.taker-exact", `takeover of Vc into a taker holding exactly totalIm (${U(need)})`, "OK", keeperIxs(pfls.Vc, MK, 1, 0n, [], { key: pfls.Tex, otherMarkets: [] }), [liqK]);
    const te = await P_(pfls.Tex); row("A6.at-im", te.capital + te.totalLockedMm === te.totalIm, "taker lands exactly at IM", "equal", `${U(te.capital)} + ${U(te.totalLockedMm)} vs ${U(te.totalIm)}`); }
  // fee cap
  { await oracle(); const t0 = await balOf(liqTok), v0 = await P_(pfls.Vcap);
    await attempt("A7.fee-cap", "takeover of Vcap ($10: availCap below the 25 bps fee)", "OK", keeperIxs(pfls.Vcap, MK, 1, 0n, [], { key: pfls.Tprobe, otherMarkets: [] }), [liqK]);
    const t1 = await balOf(liqTok), v1 = await P_(pfls.Vcap);
    info("A7.effect", `fee ${U(t1 - t0)}; Vcap capital+locked before ${U(v0.capital + v0.totalLockedMm)} (pre-settle) -> after ${U(v1.capital + v1.totalLockedMm)}`);
    row("A7.capped", v1.capital + v1.totalLockedMm === 0n && t1 - t0 < (((Q * (await mkt()).markPrice + E6 - 1n) / E6) * 25n) / 10000n, "fee == the victim's whole remaining capital (< the uncapped 25 bps fee)", "victim 0, fee < uncapped", `victim ${U(v1.capital + v1.totalLockedMm)}, fee ${U(t1 - t0)}`); }
  // partial #107
  await oracle();
  await attempt("A8.partial-too-small", "KEEPER SHAPE slice reqQty 2 of Vbig's 10 (remainder 8 would stay under MM: #107)", "Custom:103", keeperIxs(pfls.Vbig, MK, 1, 2n * E6, [], { key: pfls.Tprobe, otherMarkets: [MK] }), [liqK], [pfls.Vbig, MK, DEX]);
  await oracle();
  { const v0 = await P_(pfls.Vbig);
    await attempt("A9.partial-ok", "KEEPER SHAPE slice reqQty 7 of Vbig's 10 (remainder 3 healthy) into Tprobe (taker's own MK leg refreshed + trailing)", "OK", keeperIxs(pfls.Vbig, MK, 1, 7n * E6, [], { key: pfls.Tprobe, otherMarkets: [MK] }), [liqK]);
    const v1 = await P_(pfls.Vbig); info("A9.effect", `Vbig raw ${leg(v0, MK)?.rawBasis} -> ${leg(v1, MK)?.rawBasis}; cap+locked ${U(v0.capital + v0.totalLockedMm)} -> ${U(v1.capital + v1.totalLockedMm)}`); }
  // rejects on Vd (solvent under-MM)
  const W = [pfls.Vd, pfls.Tprobe, MK, DEX];
  const rj = async (id: string, what: string, expect: string | string[], keys: AccountMeta[], data: number[], signers: Keypair[]) => { await oracle(); return attempt(id, what, expect, [rawLiq(keys, data)], signers, W); };
  await rj("R1.mode2", "mode 2", "Custom:103", liqKeys(pfls.Vd, {}, pfls.Tprobe), mode1Data(0n, 2), [liqK]);
  await rj("R2.liqowner-unsigned", "mode 1: liqOwner present but not signing", "MissingRequiredSignature", liqKeys(pfls.Vd, { lo: m(liqK.publicKey, false, false) }, pfls.Tprobe), mode1Data(), []);
  await rj("R3.liqowner-stranger", "mode 1: a stranger signs as liqOwner", "Custom:111", liqKeys(pfls.Vd, { lo: m(stranger.publicKey, false, true) }, pfls.Tprobe), mode1Data(), [stranger]);
  await rj("R4.liqpfl-is-victim", "mode 1: liqPortfolio == the victim", "Custom:109", liqKeys(pfls.Vd, { lp: m(pfls.Vd, true) }, pfls.Vd), mode1Data(), [liqK]);
  await rj("R5.mode1-7accts", "mode 1 with only the 7 base accounts", "NotEnoughAccountKeys", liqKeys(pfls.Vd), mode1Data(), []);
  await rj("R6.tok-is-vault", "liquidator token == vault", "Custom:109", liqKeys(pfls.Vd, { tok: m(VAULT, true) }, pfls.Tprobe), mode1Data(), [liqK]);
  await rj("R7.dex-is-mkt", "market == dex", "Custom:109", liqKeys(pfls.Vd, { mkt: m(DEX, true) }, pfls.Tprobe), mode1Data(), [liqK]);
  await rj("R8.pfl-is-mkt", "victim == market", "Custom:109", liqKeys(pfls.Vd, { pfl: m(MK, true) }, pfls.Tprobe), mode1Data(), [liqK]);
  await rj("R9.wrong-vault", "vault = another token account", "Custom:113", liqKeys(pfls.Vd, { vault: m(fTok2, true) }, pfls.Tprobe), mode1Data(), [liqK]);
  await rj("R10.wrong-mint", "mint = another mint", "Custom:112", liqKeys(pfls.Vd, { mint: m(mint2, false), tok: m(liqTokM2, true) }, pfls.Tprobe), mode1Data(), [liqK]);
  await rj("R11.tp-system", "token program = System", "Custom:120", liqKeys(pfls.Vd, { tp: m(SystemProgram.programId, false) }, pfls.Tprobe), mode1Data(), [liqK]);
  for (const [k, o] of [["dex", { dex: m(DEX, false) }], ["mkt", { mkt: m(MK, false) }], ["pfl", { pfl: m(pfls.Vd, false) }]] as const)
    await rj(`R12.ro-${k}`, `${k} read-only`, "InvalidAccountData", liqKeys(pfls.Vd, o as any, pfls.Tprobe), mode1Data(), [liqK]);
  await rj("R13.other-dex-victim", "victim portfolio of another Dex", "Custom:127", liqKeys(pfls.Vx, {}, pfls.Tprobe), mode1Data(), [liqK]);
  await rj("R14.no-leg", "a flat portfolio", "Custom:125", liqKeys(pfls.flat, {}, pfls.Tprobe), mode1Data(), [liqK]);
  await books("A");
  // stale oracle, then WINDDOWN
  let mm = await mkt();
  while (BigInt(await conn.getSlot("confirmed")) - mm.lastOracleSlot <= STALE + 2n) await sleep(1000);
  await attempt("A10.stale", `takeover of Vd with the oracle stale (age > ${STALE})`, "Custom:106", keeperIxs(pfls.Vd, MK, 1, 0n, [], { key: pfls.Tprobe, otherMarkets: [MK] }), [liqK], W);

  // ------------------------------------------------------------------ B: MK2 bankrupt, ADL / buffer / insurance, fronting; multi-leg
  await drop(MK2, 600n);
  info("B0.mark", `MK2 mark ${U((await mkt(MK2)).markPrice)} (-6%)`);
  const snapM = async () => { const x = await mkt(MK2); return `ins ${U(x.insurance)} fronted ${U(x.insFronted)} buf ${U(x.buffer)} realized ${U(x.realizedPool)} oi ${U(x.oiLong)}/${U(x.oiShort)} raw ${x.rawBasisLong}/${x.rawBasisShort} adl ${x.adlLong}/${x.adlShort} status ${x.status} totalPosPnl ${x.totalPosPnl}`; };
  await oracle(undefined, MK2);
  await attempt("B1.bankrupt-mode1", "mode 1 takeover of a BANKRUPT leg (Vbk)", "!OK", keeperIxs(pfls.Vbk, MK2, 1, 0n, [], { key: pfls.Tprobe, otherMarkets: [MK] }), [liqK], [pfls.Vbk, MK2, DEX]);
  await oracle(undefined, MK2);
  { const s0 = await snapM(), t0 = await balOf(liqTok);
    await attempt("B2.bankrupt-mode0", "KEEPER SHAPE mode 0 reqQty 0 on the bankrupt Vbk", "OK", keeperIxs(pfls.Vbk, MK2, 0, 0n, []));
    info("B2.effect", `MK2 before: ${s0} || after: ${await snapM()} || fee ${U((await balOf(liqTok)) - t0)}; Vbk leg ${leg(await P_(pfls.Vbk), MK2) ? "open" : "gone"}`); }
  await oracle(undefined, MK2);
  { const s0 = await snapM();
    await attempt("B3.bankrupt-legacy", "LEGACY 1-byte [12] (mode 0, reqQty 0) on the bankrupt Vbk2", "*", [rawLiq(liqKeys(pfls.Vbk2, {}, undefined, MK2), [12])]);
    info("B3.effect", `MK2 before: ${s0} || after: ${await snapM()}`); }
  await oracle(undefined, MK2);
  { const s0 = await snapM(), c0 = await P_(pfls.cp2);
    await attempt("B4.winner-refresh", "RefreshLeg of the winner (cp2 short on MK2): fronting from insurance (maxFrontBps 5000)", "*", [L.refreshLeg(P, { dex: DEX, market: MK2, portfolio: pfls.cp2 })]);
    const c1 = await P_(pfls.cp2); info("B4.effect", `MK2 before: ${s0} || after: ${await snapM()}; cp2 MK2 posPnl ${leg(c0, MK2)?.posPnl} -> ${leg(c1, MK2)?.posPnl}, capital ${U(c0.capital)} -> ${U(c1.capital)}`); }
  // multi-leg victim: Vml long on MK (-4.9%, stale MK) and MK2 (-6%)
  await oracle(undefined, MK); await oracle(undefined, MK2);
  await attempt("B5.multileg-no-sibling", "mode 0 on Vml's MK2 leg WITHOUT refreshing its MK leg / trailing MK", "!OK", keeperIxs(pfls.Vml, MK2, 0, 0n, []), [], [pfls.Vml, MK2, MK, DEX]);
  await oracle(undefined, MK); await oracle(undefined, MK2);
  { const s0 = await snapM(), v0 = await P_(pfls.Vml);
    await attempt("B6.multileg-keeper", "KEEPER SHAPE mode 0 on Vml's MK2 leg with sibling RefreshLeg(MK) + trailing MK", "*", keeperIxs(pfls.Vml, MK2, 0, 0n, [{ market: MK, probe: false }]));
    const v1 = await P_(pfls.Vml); info("B6.effect", `MK2 before: ${s0} || after: ${await snapM()}; Vml legs ${v0.legs.filter((l) => l.side !== 0).length} -> ${v1.legs.filter((l) => l.side !== 0).length}, cap+locked ${U(v0.capital + v0.totalLockedMm)} -> ${U(v1.capital + v1.totalLockedMm)}`); }
  await books("B");
  // WINDDOWN
  mm = await mkt();
  while (BigInt(await conn.getSlot("confirmed")) - mm.lastOracleSlot <= STALE + 2n) await sleep(1000);
  await attempt("W1.winddown", "StartWindDown MK", "OK", [L.startWindDown(P, { market: MK })]);
  await attempt("W2.liq-in-winddown", "takeover of Ve on a WINDDOWN market", "Custom:101", keeperIxs(pfls.Ve, MK, 1, 0n, [], { key: pfls.Tprobe, otherMarkets: [] }), [liqK], [pfls.Ve, MK, DEX]);
  await attempt("W3.liq0-in-winddown", "mode 0 on Ve in WINDDOWN", "Custom:101", keeperIxs(pfls.Ve, MK, 0, 0n, []), [], [pfls.Ve, MK, DEX]);
  await books("W");
  say(`DONE ${LABEL}: ${pass} pass, ${fail} fail; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { say(`ABORT ${LABEL}: ${L.maskSecrets(String(e?.stack ?? e))}`); save(); process.exit(2); });
