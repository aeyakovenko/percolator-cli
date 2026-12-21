/** DEVNET ONLY. Op 12 Liquidate on the #128 DSL (de9dd95, Impl/LiquidateDsl.lean) vs the CONTROL (ee27982 hand-written handleLiquidate):
 *  the vectors liq.ts does not have. Same vectors on both cores, outcome compared row by row.
 *    X  mode 0 reject matrix on a BANKRUPT victim (read-only x3, wrong vault / mint / token program, every constructible alias of the
 *       7-account prefix, other Dex, no leg), then the owner / size / magic class in the dex / mkt / pfl slots (oversize zeroed, undersize,
 *       System-owned, a Portfolio as market, a Market as portfolio) and in the mode-1 liqPfl slot, plus the liqPfl / liqOwner dups;
 *    P  alias POSITIVE controls (must land on both): fee payer == liqOwner, liqTok owned by the victim's owner, liqTok = the funder's token
 *       account, self-takeover (liqOwner == victim owner), trailing market repeated, trailing == the primary market, mode 0 with 9 accounts
 *       (liqPfl / liqOwner then count as trailing), multi-leg without the sibling (122) vs with it;
 *    W  a mode-0 bankruptcy whose bad debt exceeds the market's buffer: the buffer empties and the market enters WINDDOWN in the
 *       instruction; then mode 0 / mode 1 there -> 101; stale oracle (106) in mode 0;
 *    V  after every block: Dex V == SPL == C+I+R+Rew+B, tokens == minted, Dex.totalCapital == sum(capital + lockedMm).
 *  Env as liq.ts (SMOKE_LABEL, SMOKE_CORE, SMOKE_FUNDER, SMOKE_OUT, SOLANA_RPC_URL). */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, LAMPORTS_PER_SOL, type AccountMeta } from "@solana/web3.js";
import { createMint, createAccount, mintTo, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { loadKp, makeConn, sendTx, sendNoPreflight, acct, conservation, sleep, U } from "../../scripts/_lean-lib.js";

const LABEL = process.env.SMOKE_LABEL!, P = new PublicKey(process.env.SMOKE_CORE!), FUNDER = process.env.SMOKE_FUNDER!, OUT = process.env.SMOKE_OUT!;
if (/\/\.config\/solana\/id\.json$/.test(FUNDER)) throw new Error("id.json not used by this smoke");
const funder = loadKp(FUNDER), O = funder.publicKey, conn = makeConn(process.env.SOLANA_RPC_URL!);
const E6 = 1_000_000n, MINTED = 200_000n * E6, STALE = 30n;
const ROWS = `${OUT}/rows-liq2-${LABEL}.json`, rows: any[] = [];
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
  say(`LIQ2 ${LABEL}: core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const mint2 = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const liqK = Keypair.generate(), stranger = Keypair.generate(), insK = Keypair.generate(), bufK = Keypair.generate();
  await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: liqK.publicKey, lamports: 30_000_000 })]);
  const tok = (mk: PublicKey, owner: PublicKey) => createAccount(conn, funder, mk, owner, Keypair.generate(), { commitment: "confirmed" });
  const fTok = await tok(mint, O), liqTok = await tok(mint, liqK.publicKey), liqTokM2 = await tok(mint2, liqK.publicKey);
  await mintTo(conn, funder, mint, fTok, funder, MINTED, [], { commitment: "confirmed" });
  const tokAccts: PublicKey[] = [fTok, liqTok];
  const newDex = async () => { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }),
      L.initDex(P, { dex: k.publicKey, admin: O, mint, decimals: 6 })], [k]); return k.publicKey; };
  const orc = Keypair.generate();
  const newMarket = async (dex: PublicKey, maxFrontBps = 5000n) => { const k = Keypair.generate();
    const params: L.MarketParams = { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 0n, maxMoveBps: 40n, maxOi: 1_000_000n * E6, maxStaleness: STALE, minMm: E6,
      insuranceAuth: insK.publicKey, bufferAuth: bufK.publicKey, maxFrontBps };
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
      L.createMarket(P, { dex, market: k.publicKey, mint, oracleAuth: orc.publicKey, params })], [k]); return k.publicKey; };
  const DEX = await newDex(), VAULT = L.deriveDexVault(P, DEX)[0], VA: L.VaultAccounts = { dex: DEX, mint, vault: VAULT };
  const DEX2 = await newDex(), VAULT2 = L.deriveDexVault(P, DEX2)[0], VA2: L.VaultAccounts = { dex: DEX2, mint, vault: VAULT2 };
  const MK = await newMarket(DEX), MK2 = await newMarket(DEX), MKW = await newMarket(DEX), MKX = await newMarket(DEX2);
  const users: Record<string, Keypair> = {}; const pfls: Record<string, PublicKey> = {}; const pflDex: Record<string, PublicKey> = {};
  async function pfl(nm: string, dep: bigint, ownerKp?: Keypair, dex = DEX, va = VA) { const kp = ownerKp ?? Keypair.generate(); users[nm] = kp; const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
      L.initPortfolio(P, { dex, portfolio: k.publicKey, owner: kp.publicKey }), ...(dep > 0n ? [L.depositCollateral(P, va, { portfolio: k.publicKey, depositor: O, sourceToken: fTok, amount: dep })] : [])], [k, kp]);
    pfls[nm] = k.publicKey; pflDex[nm] = dex; return k.publicKey; }
  await sendTx(conn, funder, [L.depositInsurance(P, VA, { market: MK, depositor: O, sourceToken: fTok, amount: 50n * E6 }), L.depositBuffer(P, VA, { market: MK, depositor: O, sourceToken: fTok, amount: 50n * E6 }),
    L.depositBuffer(P, VA, { market: MKW, depositor: O, sourceToken: fTok, amount: 1n * E6 })]);
  await pfl("cp", 20_000n * E6); await pfl("cp2", 20_000n * E6); await pfl("cpW", 20_000n * E6);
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
  const mkName = (k: PublicKey) => (k.equals(MK) ? "MK" : k.equals(MK2) ? "MK2" : k.equals(MKW) ? "MKW" : "MKX");
  const open = async (id: string, longNm: string, shortNm: string, qty: bigint, k = MK) => { await oracle(undefined, k);
    return attempt(id, `OPEN ${U(qty)} ${longNm} long / ${shortNm} short on ${mkName(k)} (other legs refreshed + trailing)`, "OK", (await L.withLegRefresh(conn, [L.trade(P, { dex: pflDex[longNm], market: k, longPortfolio: pfls[longNm], longOwner: users[longNm].publicKey, shortPortfolio: pfls[shortNm], shortOwner: users[shortNm].publicKey, mode: 0, qty })], { percolator: P })).instructions, [users[longNm], users[shortNm]]); };
  const rawLiq = (keys: AccountMeta[], data: number[]) => new TransactionInstruction({ programId: P, keys, data: Buffer.from(data) });
  type Slot = "dex" | "mkt" | "pfl" | "tok" | "mint" | "vault" | "tp" | "lp" | "lo";
  const liqKeys = (victim: PublicKey, o: Partial<Record<Slot, AccountMeta | null>> = {}, liqPflKey?: PublicKey, mk = MK, trailing: PublicKey[] = []) => {
    const k = [o.dex ?? m(DEX, true), o.mkt ?? m(mk, true), o.pfl ?? m(victim, true), o.tok ?? m(liqTok, true), o.mint ?? m(mint, false), o.vault ?? m(VAULT, true), o.tp ?? m(TOKEN_PROGRAM_ID, false)];
    if (liqPflKey) { k.push(o.lp === undefined ? m(liqPflKey, true) : o.lp!); if (o.lo !== null) k.push(o.lo ?? m(liqK.publicKey, false, true)); }
    for (const t of trailing) k.push(m(t, false));
    return k;
  };
  const data10 = (mode: number, reqQty = 0n) => { const d = Buffer.alloc(10); d.writeUInt8(12, 0); d.writeUInt8(mode, 1); d.writeBigUInt64LE(reqQty, 2); return [...d]; };
  async function books(id: string) {
    let ok = true; const parts: string[] = [];
    for (const d of [DEX, DEX2]) { const c = await conservation(conn, P, d); ok &&= c.ok && c.spl === c.V; parts.push(c.line.replace(/@slot \d+ /, "")); }
    let tot = 0n; for (const k of [...tokAccts, VAULT, VAULT2]) tot += await balOf(k); ok &&= tot === MINTED;
    let sum = 0n; for (const [nm, k] of Object.entries(pfls)) { if (!pflDex[nm].equals(DEX)) continue; const b = await acct(conn, k); if (b && b.readUInt32LE(0) === L.MAGIC.PORTFOLIO) { const p = L.parsePortfolio(b); sum += p.capital + p.totalLockedMm; } }
    const dx = L.parseDex((await acct(conn, DEX))!); ok &&= dx.totalCapital === sum;
    row(`${id}.V`, ok, "every Dex V == SPL == C+I+R+Rew+B; tokens == minted; Dex.totalCapital == sum(capital + lockedMm)", "all equal", `${parts.join(" || ")}; tokens ${U(tot)}; C ${U(dx.totalCapital)} vs pfls ${U(sum)}`);
  }
  // odd accounts for the owner / size / magic class
  const rawAcct = async (space: number, owner: PublicKey) => { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(space), space, programId: owner })], [k]); return k.publicKey; };
  const BIGP = await rawAcct(L.PORTFOLIO_SIZE + 8, P), SMALLP = await rawAcct(L.PORTFOLIO_SIZE - 8, P), SYSP = await rawAcct(L.PORTFOLIO_SIZE, SystemProgram.programId);
  const BIGD = await rawAcct(L.DEX_SIZE + 8, P), SYSD = await rawAcct(L.DEX_SIZE, SystemProgram.programId), BIGM = await rawAcct(L.MARKET_SIZE + 8, P);

  // ------------------------------------------------------------------ victims (all long 2 units at $100 unless noted)
  const Q = 2n * E6;
  const victimOwner = Keypair.generate();
  await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: victimOwner.publicKey, lamports: 5_000_000 })]);
  const voTok = await tok(mint, victimOwner.publicKey); tokAccts.push(voTok);
  for (const [nm, dep] of [["Vbk", 10n], ["Vbk9", 10n], ["Vs1", 15n], ["Vs2", 15n], ["Vs3", 15n], ["Vs4", 15n], ["Vs5", 15n]] as const) { await pfl(nm, dep * E6, nm === "Vs2" ? victimOwner : undefined); await open(`S0.open-${nm}`, nm, "cp", Q); }
  await pfl("Vself", 15n * E6, liqK); await open("S0.open-Vself", "Vself", "cp", Q);
  for (const nm of ["Vml1", "Vml2", "Vml3"]) { await pfl(nm, 21n * E6); await open(`S0.open-${nm}-MK`, nm, "cp", Q); await open(`S0.open-${nm}-MK2`, nm, "cp2", Q, MK2); }
  await pfl("VbkW", 10n * E6); await open("S0.open-VbkW", "VbkW", "cpW", Q, MKW);
  await pfl("Tprobe", 1000n * E6, liqK); await pfl("Tother", 1000n * E6, stranger); await pfl("flat", 50n * E6);
  await pfl("Vx", 12n * E6, undefined, DEX2, VA2); await pfl("TX", 1000n * E6, liqK, DEX2, VA2);
  const bed = { core: P.toBase58(), dex: DEX.toBase58(), dex2: DEX2.toBase58(), MK: MK.toBase58(), MK2: MK2.toBase58(), MKW: MKW.toBase58(), liqOwner: liqK.publicKey.toBase58(), pfls: Object.fromEntries(Object.entries(pfls).map(([k, v]) => [k, v.toBase58()])) };
  fs.writeFileSync(`${OUT}/bed-liq2-${LABEL}.json`, JSON.stringify(bed, null, 1) + "\n"); say(`bed ${JSON.stringify(bed)}`);
  await books("S0");
  await drop(MK, 600n); await drop(MKW, 600n);
  info("S1.mark", `MK mark ${U((await mkt()).markPrice)}, MKW mark ${U((await mkt(MKW)).markPrice)} (-6%)`);

  // ------------------------------------------------------------------ X: mode 0 reject matrix on the bankrupt Vbk
  const W0 = [pfls.Vbk, MK, DEX, VAULT];
  const rj = async (id: string, what: string, expect: string | string[], keys: AccountMeta[], data: number[], signers: Keypair[] = [], watch = W0) => { await oracle(); await oracle(undefined, MK2); return attempt(id, what, expect, [rawLiq(keys, data)], signers, watch); };
  const V = pfls.Vbk;
  await rj("X1.ro-dex", "mode 0: dex read-only", "InvalidAccountData", liqKeys(V, { dex: m(DEX, false) }), data10(0));
  await rj("X2.ro-mkt", "mode 0: market read-only", "InvalidAccountData", liqKeys(V, { mkt: m(MK, false) }), data10(0));
  await rj("X3.ro-pfl", "mode 0: victim read-only", "InvalidAccountData", liqKeys(V, { pfl: m(V, false) }), data10(0));
  await rj("X4.wrong-vault", "mode 0: vault = another token account", "Custom:113", liqKeys(V, { vault: m(voTok, true) }), data10(0));
  await rj("X5.wrong-mint", "mode 0: mint = another mint (liqTok of that mint)", "Custom:112", liqKeys(V, { mint: m(mint2, false), tok: m(liqTokM2, true) }), data10(0));
  await rj("X6.tp-system", "mode 0: token program = System", "Custom:120", liqKeys(V, { tp: m(SystemProgram.programId, false) }), data10(0));
  await rj("X7.other-dex-victim", "mode 0: victim of another Dex", "Custom:127", liqKeys(pfls.Vx), data10(0));
  await rj("X8.no-leg", "mode 0: a flat portfolio", "Custom:125", liqKeys(pfls.flat), data10(0), [], [pfls.flat, MK, DEX]);
  await rj("X9.wrong-market-leg", "mode 0: Vbk with MKW (no leg there)", "Custom:125", liqKeys(V, {}, undefined, MKW), data10(0), [], [V, MKW, DEX]);
  // aliases inside the 7-account prefix (every pair that can be built without breaking a single other check first)
  for (const [id, what, o] of [
    ["A1.dex-eq-mkt", "market == dex", { mkt: m(DEX, true) }], ["A2.dex-eq-pfl", "victim == dex", { pfl: m(DEX, true) }], ["A3.mkt-eq-pfl", "victim == market", { pfl: m(MK, true) }],
    ["A4.tok-eq-vault", "liqTok == vault", { tok: m(VAULT, true) }], ["A5.tok-eq-mint", "liqTok == mint", { tok: m(mint, true) }], ["A6.tok-eq-dex", "liqTok == dex", { tok: m(DEX, true) }],
    ["A7.tok-eq-pfl", "liqTok == victim", { tok: m(V, true) }], ["A8.mint-eq-vault", "mint == vault", { mint: m(VAULT, true) }], ["A9.vault-eq-tp", "vault == token program", { vault: m(TOKEN_PROGRAM_ID, false) }],
    ["A10.tok-eq-tp", "liqTok == token program", { tok: m(TOKEN_PROGRAM_ID, false) }], ["A11.tok-eq-mkt", "liqTok == market", { tok: m(MK, true) }], ["A12.mint-eq-dex", "mint == dex", { mint: m(DEX, true) }],
  ] as const) await rj(`X${id}`, `mode 0: ${what}`, "Custom:109", liqKeys(V, o as any), data10(0));
  // owner / size / magic class (the DSL Query: owner -> size == -> magic per account; the old checkOwnedMagic: owner -> size == -> magic)
  await rj("XO1.pfl-oversize", "mode 0: victim slot = oversize zeroed program-owned account", "InvalidAccountData", liqKeys(BIGP), data10(0), [], [BIGP, MK, DEX]);
  await rj("XO2.pfl-undersize", "mode 0: victim slot = undersize program-owned account", "InvalidAccountData", liqKeys(SMALLP), data10(0), [], [SMALLP, MK, DEX]);
  await rj("XO3.pfl-system", "mode 0: victim slot = System-owned account of portfolio size", "IllegalOwner", liqKeys(SYSP), data10(0), [], [SYSP, MK, DEX]);
  await rj("XO4.pfl-is-market", "mode 0: victim slot = another Market of the Dex (MKW)", "InvalidAccountData", liqKeys(MKW), data10(0), [], [MKW, MK, DEX]);
  await rj("XO5.mkt-is-pfl", "mode 0: market slot = a Portfolio (cp)", "InvalidAccountData", liqKeys(V, { mkt: m(pfls.cp, true) }), data10(0));
  await rj("XO6.mkt-oversize", "mode 0: market slot = oversize zeroed program-owned account", "InvalidAccountData", liqKeys(V, { mkt: m(BIGM, true) }), data10(0));
  await rj("XO7.dex-oversize", "mode 0: dex slot = oversize zeroed program-owned account", "InvalidAccountData", liqKeys(V, { dex: m(BIGD, true) }), data10(0));
  await rj("XO8.dex-system", "mode 0: dex slot = System-owned account of Dex size", "IllegalOwner", liqKeys(V, { dex: m(SYSD, true) }), data10(0));
  await rj("XO9.dex-is-dex2", "mode 0: dex slot = another Dex (DEX2)", "Custom:127", liqKeys(V, { dex: m(DEX2, true) }), data10(0));
  await rj("XO10.mode1-on-bankrupt", "mode 1 takeover of the BANKRUPT Vbk", "!OK", liqKeys(V, {}, pfls.Tprobe), data10(1), [liqK], [V, pfls.Tprobe, MK, DEX]);
  // mode 1 liqPfl / liqOwner slot class on the solvent Vs1
  const S = pfls.Vs1, WS = [S, pfls.Tprobe, MK, DEX];
  for (const [id, what, expect, lp, lo, sg] of [
    ["L1.lp-oversize", "liqPfl = oversize zeroed program-owned account", "InvalidAccountData", m(BIGP, true), undefined, [liqK]],
    ["L2.lp-undersize", "liqPfl = undersize program-owned account", "InvalidAccountData", m(SMALLP, true), undefined, [liqK]],
    ["L3.lp-system", "liqPfl = System-owned account of portfolio size", "IllegalOwner", m(SYSP, true), undefined, [liqK]],
    ["L4.lp-is-market", "liqPfl = another Market (MKW)", "InvalidAccountData", m(MKW, true), undefined, [liqK]],
    ["L5.lp-eq-dex", "liqPfl == dex (dup of slot 0)", "Custom:109", m(DEX, true), undefined, [liqK]],
    ["L6.lp-eq-mkt", "liqPfl == market (dup of slot 1)", "Custom:109", m(MK, true), undefined, [liqK]],
    ["L7.lp-eq-victim", "liqPfl == victim (dup of slot 2)", "Custom:109", m(S, true), undefined, [liqK]],
    ["L8.lp-eq-tok", "liqPfl == liqTok (dup of slot 3)", "Custom:109", m(liqTok, true), undefined, [liqK]],
    ["L9.lo-eq-lp", "liqOwner == liqPfl (dup of slot 7)", "Custom:109", undefined, m(pfls.Tprobe, true), []],
    ["L10.lo-eq-tok", "liqOwner == liqTok (dup of slot 3)", "Custom:109", undefined, m(liqTok, true), []],
    ["L11.lo-eq-victim", "liqOwner == victim (dup of slot 2)", "Custom:109", undefined, m(S, true), []],
    ["L12.lp-ro", "liqPfl read-only", "InvalidAccountData", m(pfls.Tprobe, false), undefined, [liqK]],
    ["L13.lp-other-dex", "liqPfl of another Dex (TX, owned by liqK)", "Custom:127", m(pfls.TX, true), undefined, [liqK]],
    ["L14.lp-stranger-owned", "liqPfl owned by a stranger, liqK signs", "Custom:111", m(pfls.Tother, true), undefined, [liqK]],
    ["L15.lo-unsigned", "liqOwner not signing", "MissingRequiredSignature", undefined, m(liqK.publicKey, false, false), []],
  ] as const) await rj(`X${id}`, `mode 1 on Vs1: ${what}`, expect, liqKeys(S, { lp: lp as any, lo: lo as any }, pfls.Tprobe), data10(1), sg as unknown as Keypair[], WS);
  await books("X");

  // ------------------------------------------------------------------ P: alias POSITIVE controls (valid liquidations)
  const fee = async (id: string, k: PublicKey, t0: bigint) => info(`${id}.fee`, `fee to ${k.toBase58().slice(0, 6)}…: ${U((await balOf(k)) - t0)}`);
  { await oracle(); const t0 = await balOf(liqTok);
    await attempt("P1.payer-is-liqowner", "mode 1 takeover of Vs1 into Tprobe, FEE PAYER == liqOwner (liqK pays and signs)", "OK", [rawLiq(liqKeys(S, {}, pfls.Tprobe), data10(1))], [], [], liqK); await fee("P1", liqTok, t0); }
  { await oracle(); const t0 = await balOf(voTok);
    await attempt("P2.tok-of-victim-owner", "mode 1 takeover of Vs2 with liqTok = a token account OWNED BY THE VICTIM'S OWNER", "OK", [rawLiq(liqKeys(pfls.Vs2, { tok: m(voTok, true) }, pfls.Tprobe), data10(1))], [liqK]); await fee("P2", voTok, t0); }
  { await oracle(); const t0 = await balOf(fTok);
    await attempt("P3.tok-is-funder", "mode 1 takeover of Vs3 with liqTok = the funder's token account (also the deposit source)", "OK", [rawLiq(liqKeys(pfls.Vs3, { tok: m(fTok, true) }, pfls.Tprobe), data10(1))], [liqK]); await fee("P3", fTok, t0); }
  { await oracle();
    await attempt("P4.self-takeover", "mode 1 SELF-takeover: Vself (owned by liqK) into Tprobe (owned by liqK), liqK pays", "OK", [rawLiq(liqKeys(pfls.Vself, {}, pfls.Tprobe), data10(1))], [], [], liqK); }
  // multi-leg: Vml* long MK (-6%) + MK2 (fresh): under MM overall, solvent
  const sib = (v: PublicKey) => L.refreshLeg(P, { dex: DEX, market: MK2, portfolio: v });
  await oracle(); await oracle(undefined, MK2);
  await attempt("P5.multileg-no-sibling", "mode 1 on Vml1's MK leg WITHOUT the MK2 sibling refresh / trailing", "Custom:122", [rawLiq(liqKeys(pfls.Vml1, {}, pfls.Tprobe), data10(1))], [liqK], [pfls.Vml1, MK, MK2, DEX]);
  await oracle(); await oracle(undefined, MK2);
  await attempt("P6.multileg-sibling-refreshed-no-trailing", "mode 1 on Vml1: sibling RefreshLeg(MK2) but MK2 NOT trailing", "!OK", [sib(pfls.Vml1), rawLiq(liqKeys(pfls.Vml1, {}, pfls.Tprobe), data10(1))], [liqK], [pfls.Vml1, MK, MK2, DEX]);
  await oracle(); await oracle(undefined, MK2);
  await attempt("P7.multileg-trailing-twice", "mode 1 on Vml1: sibling RefreshLeg(MK2) + trailing [MK2, MK2] (the trailing market REPEATED)", "*", [sib(pfls.Vml1), rawLiq(liqKeys(pfls.Vml1, {}, pfls.Tprobe, MK, [MK2, MK2]), data10(1))], [liqK]);
  await oracle(); await oracle(undefined, MK2);
  await attempt("P8.multileg-trailing-primary", "mode 1 on Vml2: sibling RefreshLeg(MK2) + trailing [MK, MK2] (the primary market repeated as trailing)", "*", [sib(pfls.Vml2), rawLiq(liqKeys(pfls.Vml2, {}, pfls.Tprobe, MK, [MK, MK2]), data10(1))], [liqK]);
  await oracle(); await oracle(undefined, MK2);
  await attempt("P9.multileg-keeper", "mode 1 on Vml3: sibling RefreshLeg(MK2) + trailing [MK2] (appendLegMarkets shape)", "OK", [sib(pfls.Vml3), L.appendLegMarkets(rawLiq(liqKeys(pfls.Vml3, {}, pfls.Tprobe), data10(1)), [MK2])], [liqK]);
  // mode 0 positives on the bankrupt victims
  await oracle();
  { const s0 = await mkt();
    await attempt("P10.mode0-9-accounts", "mode 0 on the bankrupt Vbk9 WITH liqPfl + liqOwner appended (they count as trailing in mode 0)", "*", [rawLiq(liqKeys(pfls.Vbk9, {}, pfls.Tprobe), data10(0))], [liqK]);
    const s1 = await mkt(); info("P10.effect", `MK buf ${U(s0.buffer)} -> ${U(s1.buffer)}, oi ${U(s0.oiLong)}/${U(s0.oiShort)} -> ${U(s1.oiLong)}/${U(s1.oiShort)}, adl ${s0.adlLong}/${s0.adlShort} -> ${s1.adlLong}/${s1.adlShort}, status ${s1.status}`); }
  await oracle();
  { const s0 = await mkt();
    await attempt("P11.mode0-bankrupt", "mode 0 reqQty 0 on the bankrupt Vbk (the reject-matrix victim), 10-byte data", "OK", [rawLiq(liqKeys(V), data10(0))]);
    const s1 = await mkt(); info("P11.effect", `MK buf ${U(s0.buffer)} -> ${U(s1.buffer)}, oi ${U(s0.oiLong)}/${U(s0.oiShort)} -> ${U(s1.oiLong)}/${U(s1.oiShort)}, adl ${s0.adlLong}/${s0.adlShort} -> ${s1.adlLong}/${s1.adlShort}, status ${s1.status}`); }
  await books("P");

  // ------------------------------------------------------------------ W: bad debt > buffer -> WINDDOWN in the instruction
  await oracle(undefined, MKW);
  { const s0 = await mkt(MKW);
    await attempt("W1.mode0-empties-buffer", "mode 0 on the bankrupt VbkW (bad debt ~$2 > MKW buffer $1)", "OK", [rawLiq(liqKeys(pfls.VbkW, {}, undefined, MKW), data10(0))]);
    const s1 = await mkt(MKW);
    info("W1.effect", `MKW status ${s0.status} -> ${s1.status}, buf ${U(s0.buffer)} -> ${U(s1.buffer)}, oi ${U(s0.oiLong)}/${U(s0.oiShort)} -> ${U(s1.oiLong)}/${U(s1.oiShort)}, raw ${s0.rawBasisLong}/${s0.rawBasisShort} -> ${s1.rawBasisLong}/${s1.rawBasisShort}`);
    row("W1.winddown", s1.status === L.STATUS.WINDDOWN && s1.buffer === 0n, "buffer emptied and the market is in WINDDOWN after the liquidation", "status 1, buffer 0", `status ${s1.status}, buffer ${U(s1.buffer)}`); }
  await attempt("W2.mode0-in-winddown", "mode 0 on cpW (short) in WINDDOWN", "Custom:101", [rawLiq(liqKeys(pfls.cpW, {}, undefined, MKW), data10(0))], [], [pfls.cpW, MKW, DEX]);
  await attempt("W3.mode1-in-winddown", "mode 1 on cpW in WINDDOWN", "Custom:101", [rawLiq(liqKeys(pfls.cpW, {}, pfls.Tprobe, MKW), data10(1))], [liqK], [pfls.cpW, MKW, DEX]);
  // stale oracle (mode 0 / mode 1) on MK
  { const mm = await mkt(); while (BigInt(await conn.getSlot("confirmed")) - mm.lastOracleSlot <= STALE + 2n) await sleep(1000); }
  await attempt("W4.stale-mode0", `mode 0 on Vs4 with the MK oracle stale (age > ${STALE})`, "Custom:106", [rawLiq(liqKeys(pfls.Vs4), data10(0))], [], [pfls.Vs4, MK, DEX]);
  await attempt("W5.stale-mode1", "mode 1 on Vs4 with the MK oracle stale", "Custom:106", [rawLiq(liqKeys(pfls.Vs4, {}, pfls.Tprobe), data10(1))], [liqK], [pfls.Vs4, MK, DEX]);
  await books("W");
  say(`DONE ${LABEL}: ${pass} pass, ${fail} fail; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { say(`ABORT ${LABEL}: ${L.maskSecrets(String(e?.stack ?? e))}`); save(); process.exit(2); });
