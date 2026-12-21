/** DEVNET ONLY. Delta run for smoke-a989425: the Op 23 HEADER single-fault matrix (what the DSL port moved: withPrefixWithDup +
 *  the hand-unrolled entry + checkOwnedMagic / requireWritable / dex / owner checks) and the CPI REQUEST bytes, new vs control.
 *  Scripted matcher (hostile_matcher.so with ECHO, b1d19381) on manual-oracle markets; every reject has a hard-coded code and a
 *  valid reply staged, so a header that wrongly passes would FILL (and be flagged NEW-ACCEPTANCE).
 *    R  signer / stranger / read-only x5 / other-Dex x3 / per slot (dex, takerPfl, lpPfl, market): System-owned, wrong kind,
 *       oversize zeroed program-owned, undersize / k = 2 with 7 accounts, k = 2 with a 20-byte ix / dup trailing
 *    E  ECHO: the request core serializes (n accounts + bytes; slot zeroed) on a fresh market k = 1, k = 2 + extra, a stale market
 *       (reduce lands; open fails 106 after the CPI), a same-slot oracle, wind-down: flags bit 0 / bit 2 must match the control
 *  Env as amm.ts (aux.json: hostile = the ECHO build). */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, LAMPORTS_PER_SOL, type AccountMeta } from "@solana/web3.js";
import { createMint, createAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { loadKp, makeConn, sendTx, sendNoPreflight, acct, conservation, sleep, U } from "../../scripts/_lean-lib.js";

const LABEL = process.env.SMOKE_LABEL!, P = new PublicKey(process.env.SMOKE_CORE!), FUNDER = process.env.SMOKE_FUNDER!, OUT = process.env.SMOKE_OUT!;
if (/\/\.config\/solana\/id\.json$/.test(FUNDER)) throw new Error("id.json not used by this smoke");
const AUX = JSON.parse(fs.readFileSync(`${OUT}/aux.json`, "utf8")), HOST = new PublicKey(AUX.hostile2);
const funder = loadKp(FUNDER), O = funder.publicKey, conn = makeConn(process.env.SOLANA_RPC_URL!);
const E6 = 1_000_000n, MINTED = 100_000n * E6, MRET = 0x5445524d;
const ROWS = `${OUT}/rows-hdr-${LABEL}.json`, rows: any[] = [];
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
  let j: any; try { j = JSON.parse(err); } catch { return { tag: err.slice(0, 80), ix: null }; }
  const ie = j?.InstructionError; if (!ie) return { tag: err.slice(0, 80), ix: null };
  const v = ie[1]; return { tag: typeof v === "string" ? v : "Custom" in v ? `Custom:${v.Custom}` : JSON.stringify(v), ix: ie[0] };
}
const name = (t: string) => (t.startsWith("Custom:") ? `${t} ${L.leanErrorName(Number(t.slice(7)))}` : t);
const m = (k: PublicKey, w: boolean, s = false): AccountMeta => ({ pubkey: k, isWritable: w, isSigner: s });
const balOf = async (k: PublicKey) => BigInt((await conn.getTokenAccountBalance(k, "confirmed").catch(() => ({ value: { amount: "0" } }))).value.amount);

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`HDR ${LABEL}: core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL); hostile(echo) ${HOST.toBase58()}`);
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const fTok = await createAccount(conn, funder, mint, O, Keypair.generate(), { commitment: "confirmed" });
  await mintTo(conn, funder, mint, fTok, funder, MINTED, [], { commitment: "confirmed" });
  const newDex = async () => { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }), L.initDex(P, { dex: k.publicKey, admin: O, mint, decimals: 6 })], [k]); return k.publicKey; };
  const DEX = await newDex(), DEX2 = await newDex();
  const VA: L.VaultAccounts = { dex: DEX, mint, vault: L.deriveDexVault(P, DEX)[0] }, VA2: L.VaultAccounts = { dex: DEX2, mint, vault: L.deriveDexVault(P, DEX2)[0] };
  const orc = Keypair.generate(), rewK = Keypair.generate();
  const newMarket = async (dex: PublicKey, stale: bigint) => { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
      L.createMarket(P, { dex, market: k.publicKey, mint, oracleAuth: orc.publicKey, params: { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 2n, maxMoveBps: 40n, maxOi: 1_000_000n * E6, maxStaleness: stale, minMm: E6, rewardRecipient: rewK.publicKey } })], [k]); return k.publicKey; };
  const MKB = await newMarket(DEX, 150n), MKC = await newMarket(DEX, 150n), MKS = await newMarket(DEX, 30n), MKX = await newMarket(DEX2, 150n);
  const users: Record<string, Keypair> = {}, pfls: Record<string, PublicKey> = {};
  async function pfl(nm: string, dep: bigint, dex = DEX, va = VA, ownerKp?: Keypair) { const kp = ownerKp ?? Keypair.generate(); users[nm] = kp; const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
      L.initPortfolio(P, { dex, portfolio: k.publicKey, owner: kp.publicKey }), L.depositCollateral(P, va, { portfolio: k.publicKey, depositor: O, sourceToken: fTok, amount: dep })], [k, kp]);
    pfls[nm] = k.publicKey; return k.publicKey; }
  const HCTX = Keypair.generate(), HC = HCTX.publicKey;
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: HC, lamports: await conn.getMinimumBalanceForRentExemption(512), space: 512, programId: HOST })], [HCTX]);
  const bind = (nm: string) => sendTx(conn, funder, [L.setPortfolioMatcher(P, { portfolio: pfls[nm], owner: users[nm].publicKey, matcherCtx: HC })], [users[nm]]);
  await pfl("HT", 5_000n * E6); await pfl("HLP", 5_000n * E6); await bind("HLP");
  await pfl("XT", 1_000n * E6, DEX2, VA2, users.HT);              // the taker's owner, on DEX2
  await pfl("XL", 1_000n * E6, DEX2, VA2); await bind("XL");     // a bound LP on DEX2
  const zeroed = async (size: number) => { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(size), space: size, programId: P })], [k]); return k.publicKey; };
  const Z = { dexBig: await zeroed(L.DEX_SIZE + 8), dexSmall: await zeroed(L.DEX_SIZE - 8), pflBig: await zeroed(L.PORTFOLIO_SIZE + 8), pflSmall: await zeroed(L.PORTFOLIO_SIZE - 8), mktBig: await zeroed(L.MARKET_SIZE + 8), mktSmall: await zeroed(L.MARKET_SIZE - 8) };
  const SYS = Keypair.generate().publicKey;   // never created: System-owned, empty
  const stranger = Keypair.generate();
  const bed = { core: P.toBase58(), dex: DEX.toBase58(), dex2: DEX2.toBase58(), MKB: MKB.toBase58(), MKC: MKC.toBase58(), MKS: MKS.toBase58(), MKX: MKX.toBase58(), hctx: HC.toBase58(), pfls: Object.fromEntries(Object.entries(pfls).map(([k, v]) => [k, v.toBase58()])) };
  fs.writeFileSync(`${OUT}/bed-hdr-${LABEL}.json`, JSON.stringify(bed, null, 1) + "\n"); say(`bed ${JSON.stringify(bed)}`);

  async function books(id: string) {
    let ok = true; const parts: string[] = [];
    for (const d of [DEX, DEX2]) { const c = await conservation(conn, P, d); ok &&= c.ok && c.spl === c.V; parts.push(c.line.replace(/@slot \d+ /, "")); }
    const tot = (await balOf(fTok)) + (await balOf(VA.vault)) + (await balOf(VA2.vault)); ok &&= tot === MINTED;
    let sum = 0n; for (const k of Object.values(pfls)) { const p = L.parsePortfolio((await acct(conn, k))!); if (p.dex.equals(DEX)) sum += p.capital + p.totalLockedMm; }
    const dx = L.parseDex((await acct(conn, DEX))!); ok &&= dx.totalCapital === sum;
    row(`${id}.V`, ok, "every Dex V == SPL == C+I+R+Rew+B; tokens == minted; Dex.totalCapital == sum(capital + lockedMm)", "all equal", `${parts.join(" || ")}; tokens ${U(tot)}; C ${U(dx.totalCapital)} vs pfls ${U(sum)}`);
  }
  async function oracle(k: PublicKey, px = 100n * E6) {
    for (let i = 0; i < 20; i++) { const r = await sendNoPreflight(conn, funder, [L.updateOracle(P, { market: k, oracleAuth: orc.publicKey, price: px })], [orc]);
      if (r.ok) return; const t = outcome(r.err).tag; if (t !== "Custom:104" && t !== "Custom:126") throw new Error(`updateOracle ${name(t)}`); await sleep(450); }
    throw new Error("updateOracle never landed");
  }
  async function hpoke(beh: number, quotes: [bigint, bigint][]) {
    const b = Buffer.alloc(154); b.writeUInt32LE(MRET, 0); quotes.forEach(([p, f], j) => { b.writeBigUInt64LE(p, 16 + 16 * j); b.writeBigUInt64LE(f, 24 + 16 * j); });
    b[144] = beh; b.writeUInt16LE(10_000, 148);
    await sendTx(conn, funder, [new TransactionInstruction({ programId: HOST, keys: [m(HC, true), m(O, false, true)], data: Buffer.concat([Buffer.from([0xa0, 0, 1]), b]) })]);
  }
  type Leg = { mode: number; long: boolean; maxQty: bigint; limit?: bigint };
  const twmData = (legs: Leg[], len?: number) => { const d = Buffer.alloc(len ?? 2 + 18 * legs.length); d[0] = 23; d[1] = legs.length;
    legs.forEach((l, i) => { const o = 2 + 18 * i; if (o + 18 > d.length) return; d[o] = l.mode; d[o + 1] = l.long ? 1 : 0; d.writeBigUInt64LE(l.maxQty, o + 2); d.writeBigUInt64LE(l.limit ?? 0n, o + 10); }); return d; };
  type Slots = { dex: AccountMeta; tp: AccountMeta; to: AccountMeta; lp: AccountMeta; prog: AccountMeta; ctx: AccountMeta; mkts: AccountMeta[]; extras: AccountMeta[] };
  const base = (): Slots => ({ dex: m(DEX, true), tp: m(pfls.HT, true), to: m(users.HT.publicKey, false, true), lp: m(pfls.HLP, true), prog: m(HOST, false), ctx: m(HC, true), mkts: [m(MKB, true)], extras: [] });
  const keysOf = (s: Slots) => [s.dex, s.tp, s.to, s.lp, s.prog, s.ctx, ...s.mkts, ...s.extras];
  const tix = (keys: AccountMeta[], d: Buffer) => new TransactionInstruction({ programId: P, keys, data: d });
  const one = E6, buy: Leg = { mode: 0, long: true, maxQty: one };
  async function attempt(id: string, what: string, expect: string, ixs: TransactionInstruction[], signers: Keypair[], watch: PublicKey[] = []) {
    const before = await Promise.all(watch.map((k) => acct(conn, k)));
    const r = await sendNoPreflight(conn, funder, ixs, signers, 600_000);
    const o = outcome(r.err);
    row(id, o.tag === expect, what, name(expect), `${name(o.tag)}${o.ix !== null ? ` (ix#${o.ix} of ${ixs.length})` : ""}`, r.sig, { tag: o.tag });
    if (o.tag !== "OK" && watch.length) { const after = await Promise.all(watch.map((k) => acct(conn, k)));
      if (!before.every((b, i) => (b === null && after[i] === null) || (!!b && !!after[i] && b.equals(after[i]!)))) row(`${id}.frame`, false, "rejected but watched bytes moved", "unchanged", "CHANGED"); }
    if (o.tag === "OK" && expect !== "OK") row(`${id}.NEW-ACCEPTANCE`, false, "a reject vector was ACCEPTED", "rejected", "OK");
    return { ...r, tag: o.tag };
  }
  await books("S");

  // ================================================================ R: header single faults (valid reply staged: a pass would fill)
  await oracle(MKB); await oracle(MKC); await oracle(MKX); await hpoke(0, [[100n * E6, one], [100n * E6, one]]);
  const W = [pfls.HT, pfls.HLP, MKB, DEX, HC];
  const R = async (id: string, what: string, expect: string, mod: (s: Slots) => void, signers: Keypair[] = [users.HT], legs: Leg[] = [buy], len?: number) => {
    const s = base(); mod(s); return attempt(id, what, expect, [tix(keysOf(s), twmData(legs, len))], signers, W); };
  await R("R0.control", "control: the valid shape fills (scripted reply (mark, 1))", "OK", () => {});
  await oracle(MKB);
  await R("R1.taker-unsigned", "taker owner present but not signing", "MissingRequiredSignature", (s) => { s.to = m(users.HT.publicKey, false, false); }, []);
  await R("R2.stranger-taker", "a stranger signs as the taker owner", "Custom:111", (s) => { s.to = m(stranger.publicKey, false, true); }, [stranger]);
  for (const [k, f] of [["dex", (s: Slots) => { s.dex = m(DEX, false); }], ["takerPfl", (s: Slots) => { s.tp = m(pfls.HT, false); }], ["lpPfl", (s: Slots) => { s.lp = m(pfls.HLP, false); }],
    ["ctx", (s: Slots) => { s.ctx = m(HC, false); }], ["market", (s: Slots) => { s.mkts = [m(MKB, false)]; }]] as const)
    await R(`R3.ro-${k}`, `${k} read-only`, "InvalidAccountData", f);
  await R("R4.taker-other-dex", "takerPfl = the taker owner's portfolio on DEX2", "Custom:127", (s) => { s.tp = m(pfls.XT, true); });
  await R("R4.lp-other-dex", "lpPfl = a bound LP on DEX2", "Custom:127", (s) => { s.lp = m(pfls.XL, true); });
  await R("R4.market-other-dex", "market of DEX2", "Custom:127", (s) => { s.mkts = [m(MKX, true)]; });
  const slotCases: [string, (s: Slots, k: PublicKey) => void, PublicKey, PublicKey, PublicKey][] = [
    ["dex", (s, k) => { s.dex = m(k, true); }, MKC, Z.dexBig, Z.dexSmall],
    ["takerPfl", (s, k) => { s.tp = m(k, true); }, MKC, Z.pflBig, Z.pflSmall],
    ["lpPfl", (s, k) => { s.lp = m(k, true); }, MKC, Z.pflBig, Z.pflSmall],
    ["market", (s, k) => { s.mkts = [m(k, true)]; }, pfls.XT, Z.mktBig, Z.mktSmall]];
  for (const [nm, set, wrongKind, big, small] of slotCases) {
    await R(`R5.${nm}-system`, `${nm} = a System-owned empty account`, "IllegalOwner", (s) => set(s, SYS));
    await R(`R5.${nm}-wrong-kind`, `${nm} = ${nm === "market" ? "a Portfolio" : "a Market"} (owned, wrong size / magic)`, "InvalidAccountData", (s) => set(s, wrongKind));
    await R(`R5.${nm}-oversize`, `${nm} = a zeroed program-owned account, size + 8`, "InvalidAccountData", (s) => set(s, big));
    await R(`R5.${nm}-undersize`, `${nm} = a zeroed program-owned account, size - 8`, "InvalidAccountData", (s) => set(s, small));
  }
  await R("R6.k2-7acc", "k = 2 with only 7 accounts (one market)", "NotEnoughAccountKeys", () => {}, [users.HT], [buy, buy]);
  await R("R6.k2-ix20", "k = 2 with 8 accounts and a 20-byte ix", "InvalidInstructionData", (s) => { s.mkts = [m(MKB, true), m(MKC, true)]; }, [users.HT], [buy, buy], 20);
  await R("R7.extra-eq-takerPfl", "extraAcc == takerPfl", "Custom:109", (s) => { s.extras = [m(pfls.HT, false)]; });
  await R("R7.extra-eq-lpPfl", "extraAcc == lpPfl", "Custom:109", (s) => { s.extras = [m(pfls.HLP, false)]; });
  await R("R7.market-eq-dex", "market == dex", "Custom:109", (s) => { s.mkts = [m(DEX, true)]; });
  await R("R7.market-eq-ctx", "market == matcherCtx", "Custom:109", (s) => { s.mkts = [m(HC, true)]; });
  await R("R8.lp-eq-owner", "lpPfl == the taker owner key (prefix dup)", "Custom:109", (s) => { s.lp = m(users.HT.publicKey, true); });
  await books("R");

  // ================================================================ E: what core sends the matcher (ECHO)
  async function echo(id: string, what: string, expect: string, ixs: TransactionInstruction[], signers: Keypair[]) {
    const r = await attempt(id, what, expect, ixs, signers);
    let t: any = null; for (let i = 0; i < 10 && !t; i++) { t = await conn.getTransaction(r.sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }).catch(() => null); if (!t) await sleep(800); }
    const line = (t?.meta?.logMessages ?? []).find((l: string) => l.startsWith("Program data: "));
    if (!line) { info(`${id}.req`, "no echo (matcher not reached)"); return; }
    const [a, b] = line.slice(14).split(" ").map((x: string) => Buffer.from(x, "base64"));
    const req = Buffer.from(b); req.fill(0, 16, 24);   // curSlot differs between runs
    const k = req[1], legs = [...Array(k).keys()].map((j) => { const o = 32 + 48 * j; return `mode ${req[o]} long ${req[o + 1]} flags ${req[o + 2]} mid ${req.readBigUInt64LE(o + 8)} maxQty ${req.readBigUInt64LE(o + 16)} limit ${req.readBigUInt64LE(o + 24)} mark ${req.readBigUInt64LE(o + 32)} band ${req.readBigUInt64LE(o + 40)}`; });
    info(`${id}.req`, `cpi accounts ${a[0]}; len ${req.length}; tag ${req[0]} k ${k} lpCapital ${req.readBigUInt64LE(8)} seq ${req.readBigUInt64LE(24)}; ${legs.join(" | ")}; hex ${req.toString("hex")}`);
  }
  await oracle(MKB); await oracle(MKC); await hpoke(8, [[100n * E6, one], [100n * E6, one]]);
  await echo("E1.k1", "ECHO k = 1 open on MKB, limit 100.5 (1-account CPI)", "OK", [tix(keysOf(base()), twmData([{ ...buy, limit: 100_500_000n }]))], [users.HT]);
  await oracle(MKB); await oracle(MKC);
  { const s = base(); s.mkts = [m(MKB, true), m(MKC, true)]; s.extras = [m(SYS, false)];
    await echo("E2.k2-extra", "ECHO k = 2 (mode 4 buy MKB, mode 0 sell MKC) with an extraAcc (3-account CPI)", "OK", [tix(keysOf(s), twmData([{ mode: 4, long: true, maxQty: 2n * one }, { mode: 0, long: false, maxQty: one }]))], [users.HT]); }
  // same-slot oracle: UpdateOracle and the TWM in one tx -> flags bit 2 (HT / HLP other legs refreshed in the same tx)
  { const s = base(); s.mkts = [m(MKS, true)];
    const ixs = [L.updateOracle(P, { market: MKS, oracleAuth: orc.publicKey, price: 100n * E6 }), tix(keysOf(s), twmData([{ mode: 0, long: true, maxQty: 2n * one }]))];
    const full = (await L.withLegRefresh(conn, ixs, { percolator: P })).instructions;
    await echo("E3.same-slot-oracle", "ECHO open 2 on MKS with UpdateOracle in the same tx (flags bit 2)", "OK", full, [users.HT, orc]); }
  { const ms = L.parseMarket((await acct(conn, MKS))!);
    while (BigInt(await conn.getSlot("confirmed")) - ms.lastOracleSlot <= 30n + 3n) await sleep(1000);
    const s = base(); s.mkts = [m(MKS, true)];
    const red = (await L.withLegRefresh(conn, [tix(keysOf(s), twmData([{ mode: 1, long: true, maxQty: one }]))], { percolator: P })).instructions;
    await echo("E4.stale-reduce", "ECHO mode 1 reduce on MKS with its oracle stale (flags bit 0; lands)", "OK", red, [users.HT]);
    const opn = (await L.withLegRefresh(conn, [tix(keysOf(s), twmData([buy]))], { percolator: P })).instructions;
    await echo("E5.stale-open", "ECHO mode 0 open on stale MKS: the CPI runs, then the kernel rejects (106)", "Custom:106", opn, [users.HT]);
    await attempt("E6.winddown", "StartWindDown MKS", "OK", [L.startWindDown(P, { market: MKS })], []);
    const red2 = (await L.withLegRefresh(conn, [tix(keysOf(s), twmData([{ mode: 1, long: true, maxQty: one }]))], { percolator: P })).instructions;
    await echo("E7.wd-reduce", "ECHO mode 1 reduce on MKS in WINDDOWN (flags bit 0)", "OK", red2, [users.HT]); }
  await books("E");

  say(`DONE ${LABEL}: ${pass} pass, ${fail} fail; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { say(`ABORT ${LABEL}: ${L.maskSecrets(String(e?.stack ?? e))}`); save(); process.exit(2); });
