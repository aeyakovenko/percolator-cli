/** DEVNET ONLY. percolator-lean ee27982: Core Op 10 RefreshLeg and Op 11 Trade on the #128 DSL (Impl/TradeDsl.lean). The SAME
 *  vectors run on the new core and on the CONTROL (9164c2e core 72d6df20, hand-written handlers; Kernels.tradeCore /
 *  settleAndRefreshLeg unchanged).
 *    Op 11 modes 0 (open / increase), 1 (reduce), 2 (hand-off long -> long), 3 (hand-off short -> short), 4 (netted) with exact
 *      OI / side / raw / fee / reward-pot effects; execPrice inside the band (spread paid) and outside (130), > MAX_PRICE (103);
 *      IM boundary +-1 for BOTH parties (exact deposit = totalIm + fee measured on a probe pair at the same mark); rejects: pflL
 *      == pflS, stranger signer, missing signature, qty 0, wrong side, no leg, unknown mode, short data, read-only x4, another
 *      Dex's portfolio, a Market as portfolio, an oversize zeroed program-owned portfolio (predicted DSL reorder: IAD -> 100);
 *      stale oracle on open (106) vs reduce / hand-off in WINDDOWN (OK)
 *    Op 10 refresh with nonzero PnL (settles at the new K), probeBankrupt (optFlag 2) on a healthy leg (116) and on a bankrupt leg
 *      (stamps bankruptMark), the bankrupt refresh (optFlag 0: settlement, buffer pays), optFlag 1 / 3 (103), no leg (125),
 *      read-only x3, another Dex's portfolio, oversize zeroed program-owned account (predicted IAD -> 100), RESOLVED (101)
 *    V after every block: every Dex V == SPL == C+I+R+Rew+B, all token accounts of the mint sum to minted
 *  Env as smoke.ts (SMOKE_LABEL, SMOKE_CORE, SMOKE_FUNDER, SMOKE_OUT, SOLANA_RPC_URL). */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, LAMPORTS_PER_SOL, type AccountMeta } from "@solana/web3.js";
import { createMint, createAccount, mintTo, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { loadKp, makeConn, sendTx, sendNoPreflight, acct, conservation, sleep, U } from "../../scripts/_lean-lib.js";

const LABEL = process.env.SMOKE_LABEL!, P = new PublicKey(process.env.SMOKE_CORE!), FUNDER = process.env.SMOKE_FUNDER!, OUT = process.env.SMOKE_OUT!;
if (/\/\.config\/solana\/id\.json$/.test(FUNDER)) throw new Error("id.json not used by this smoke");
const funder = loadKp(FUNDER), O = funder.publicKey, conn = makeConn(process.env.SOLANA_RPC_URL!);
const E6 = 1_000_000n, MINTED = 100_000n * E6, STALE = 30n;
const ROWS = `${OUT}/rows-tr-${LABEL}.json`, rows: any[] = [];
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
  const r = await sendNoPreflight(conn, funder, ixs, signers, 600_000);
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
  say(`TRADE ${LABEL}: core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const fTok = await createAccount(conn, funder, mint, O, Keypair.generate(), { commitment: "confirmed" });
  await mintTo(conn, funder, mint, fTok, funder, MINTED, [], { commitment: "confirmed" });
  const newDex = async () => { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }),
      L.initDex(P, { dex: k.publicKey, admin: O, mint, decimals: 6 })], [k]); return k.publicKey; };
  const orc = Keypair.generate(), rewK = Keypair.generate();
  const newMarket = async (dex: PublicKey, maxMove: bigint, fee: bigint) => { const k = Keypair.generate();
    const params: L.MarketParams = { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: fee, maxMoveBps: maxMove, maxOi: 1_000_000n * E6, maxStaleness: STALE, minMm: E6, ...(fee > 0n ? { rewardRecipient: rewK.publicKey } : {}) };
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
      L.createMarket(P, { dex, market: k.publicKey, mint, oracleAuth: orc.publicKey, params })], [k]); return k.publicKey; };
  const DEX = await newDex(), VAULT = L.deriveDexVault(P, DEX)[0], VA: L.VaultAccounts = { dex: DEX, mint, vault: VAULT };
  const DEX2 = await newDex(), VAULT2 = L.deriveDexVault(P, DEX2)[0], VA2: L.VaultAccounts = { dex: DEX2, mint, vault: VAULT2 };
  const MK = await newMarket(DEX, 20n, 10n), MKB = await newMarket(DEX, 40n, 0n);
  const users: Record<string, Keypair> = {}; const pfls: Record<string, PublicKey> = {};
  async function pfl(nm: string, dep: bigint, dex = DEX, va = VA) { const kp = users[nm] ?? Keypair.generate(); users[nm] = kp; const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
      L.initPortfolio(P, { dex, portfolio: k.publicKey, owner: kp.publicKey }), ...(dep > 0n ? [L.depositCollateral(P, va, { portfolio: k.publicKey, depositor: O, sourceToken: fTok, amount: dep })] : [])], [k, kp]);
    pfls[nm] = k.publicKey; return k.publicKey; }
  for (const nm of ["alice", "bob", "carol", "dave", "eve"]) await pfl(nm, 1000n * E6);
  const X2 = await (async () => { const kp = users.alice; const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
      L.initPortfolio(P, { dex: DEX2, portfolio: k.publicKey, owner: kp.publicKey }), L.depositCollateral(P, VA2, { portfolio: k.publicKey, depositor: O, sourceToken: fTok, amount: 100n * E6 })], [k, kp]); return k.publicKey; })();
  const BIG = await (async () => { const k = Keypair.generate(); await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE + 8), space: L.PORTFOLIO_SIZE + 8, programId: P })], [k]); return k.publicKey; })();
  await sendTx(conn, funder, [L.depositBuffer(P, VA, { market: MKB, depositor: O, sourceToken: fTok, amount: 200n * E6 })]);
  const stranger = Keypair.generate();
  const bed = { core: P.toBase58(), mint: mint.toBase58(), dex: DEX.toBase58(), dex2: DEX2.toBase58(), market: MK.toBase58(), marketB: MKB.toBase58(), pfls: Object.fromEntries(Object.entries(pfls).map(([k, v]) => [k, v.toBase58()])), dex2Pfl: X2.toBase58(), bigZero: BIG.toBase58() };
  fs.writeFileSync(`${OUT}/bed-tr-${LABEL}.json`, JSON.stringify(bed, null, 1) + "\n"); say(`bed ${JSON.stringify(bed)}`);
  async function books(id: string) {
    let ok = true; const parts: string[] = [];
    for (const d of [DEX, DEX2]) { const c = await conservation(conn, P, d); ok &&= c.ok && c.spl === c.V; parts.push(c.line.replace(/@slot \d+ /, "")); }
    let tot = 0n; for (const k of [fTok, VAULT, VAULT2]) tot += await balOf(k); ok &&= tot === MINTED;
    // Dex.totalCapital == sum of (capital + lockedMm) of every portfolio on DEX
    let sum = 0n; for (const k of Object.values(pfls)) { const b = await acct(conn, k); if (b && b.readUInt32LE(0) === L.MAGIC.PORTFOLIO) { const p = L.parsePortfolio(b); if (p.dex.equals(DEX)) sum += p.capital + p.totalLockedMm; } }
    const dx = L.parseDex((await acct(conn, DEX))!); ok &&= dx.totalCapital === sum;
    row(`${id}.V`, ok, "every Dex V == SPL == C+I+R+Rew+B; tokens == minted; Dex.totalCapital == sum(capital + lockedMm)", "all equal", `${parts.join(" || ")}; tokens ${U(tot)}; C ${U(dx.totalCapital)} vs pfls ${U(sum)}`);
  }
  const mkt = async (k = MK) => L.parseMarket((await acct(conn, k))!);
  const P_ = async (k: PublicKey) => L.parsePortfolio((await acct(conn, k))!);
  const leg = (p: L.Portfolio, mk: PublicKey) => p.legs.find((l) => l.market.equals(mk));
  async function oracle(px?: bigint, k = MK) {
    for (let i = 0; i < 20; i++) { const p = px ?? (await mkt(k)).markPrice; const r = await sendNoPreflight(conn, funder, [L.updateOracle(P, { market: k, oracleAuth: orc.publicKey, price: p })], [orc]);
      if (r.ok) return; const t = outcome(r.err).tag; if (t !== "Custom:104" && t !== "Custom:126") throw new Error(`updateOracle ${name(t)}`); await sleep(450); }
    throw new Error("updateOracle never landed");
  }
  const tradeData = (mode: number, qty: bigint, px?: bigint, len = 18) => { const d = Buffer.alloc(len); d.writeUInt8(11, 0); if (len >= 2) d.writeUInt8(mode, 1); if (len >= 10) d.writeBigUInt64LE(qty, 2); if (len >= 18) d.writeBigUInt64LE(px ?? 0n, 10); return d; };
  const TK = (pL: PublicKey, oL: PublicKey, pS: PublicKey, oS: PublicKey, o: Partial<Record<"dex" | "mkt" | "pL" | "oL" | "pS" | "oS", AccountMeta>> = {}, mk = MK) =>
    [o.dex ?? m(DEX, true), o.mkt ?? m(mk, true), o.pL ?? m(pL, true), o.oL ?? m(oL, false, true), o.pS ?? m(pS, true), o.oS ?? m(oS, false, true)];
  const tix = (keys: AccountMeta[], d: Buffer) => new TransactionInstruction({ programId: P, keys, data: d });
  const tr = (a: string, b: string, mode: number, qty: bigint, px?: bigint, mk = MK) => tix(TK(pfls[a], users[a].publicKey, pfls[b], users[b].publicKey, {}, mk), tradeData(mode, qty, px));
  const sg = (...n: string[]) => n.map((x) => users[x]);
  const snap = async (...n: string[]): Promise<Record<string, L.Portfolio>> => { const o: Record<string, L.Portfolio> = {}; for (const x of n) o[x] = await P_(pfls[x]); return o; };
  await books("S");

  // ------------------------------------------------------------------ Op 11 successes, all modes
  await oracle(100n * E6);
  { const m0 = await mkt(), s0 = await snap("alice", "bob");
    await attempt("T1.mode0-open", "mode 0 OPEN 10 units alice long / bob short at mark", "OK", [tr("alice", "bob", 0, 10n * E6)], sg("alice", "bob"));
    const m1 = await mkt(), s1 = await snap("alice", "bob");
    const feeA = (s0.alice.capital + s0.alice.totalLockedMm) - (s1.alice.capital + s1.alice.totalLockedMm), feeB = (s0.bob.capital + s0.bob.totalLockedMm) - (s1.bob.capital + s1.bob.totalLockedMm);
    row("T1.effect", m1.oiLong - m0.oiLong === 10n * E6 && m1.oiShort - m0.oiShort === 10n * E6 && leg(s1.alice, MK)?.side === L.SIDE.LONG && leg(s1.bob, MK)?.side === L.SIDE.SHORT && feeA === E6 && feeB === E6 && m1.rewardAccrued - m0.rewardAccrued === 2n * E6,
      "OI +10/+10, alice LONG / bob SHORT, fee 10 bps of $1000 = $1 each, reward pot +$2", "+10 / +10, 1 / 1, +2", `oi +${U(m1.oiLong - m0.oiLong)}/+${U(m1.oiShort - m0.oiShort)} sides ${leg(s1.alice, MK)?.sideName}/${leg(s1.bob, MK)?.sideName} fee ${U(feeA)}/${U(feeB)} pot +${U(m1.rewardAccrued - m0.rewardAccrued)}`); }
  await attempt("T2.mode0-increase", "mode 0 increase +5", "OK", [tr("alice", "bob", 0, 5n * E6)], sg("alice", "bob"));
  { const mk0 = await mkt(), s0 = await snap("alice", "bob"), px = mk0.markPrice + mk0.markPrice / 1000n;   // +10 bps inside the 20 bps band
    await attempt("T3.exec-in-band", `mode 0 +1 at execPrice ${U(px)} (+10 bps, inside the band): the long pays the spread`, "OK", [tr("alice", "bob", 0, E6, px)], sg("alice", "bob"));
    const s1 = await snap("alice", "bob");
    info("T3.effect", `alice capital+locked ${U(s0.alice.capital + s0.alice.totalLockedMm)} -> ${U(s1.alice.capital + s1.alice.totalLockedMm)}, bob ${U(s0.bob.capital + s0.bob.totalLockedMm)} -> ${U(s1.bob.capital + s1.bob.totalLockedMm)}`); }
  { const mk0 = await mkt(), px = mk0.markPrice + (mk0.markPrice * 300n) / 10000n;
    await attempt("T4.exec-out-of-band", `mode 0 +1 at execPrice ${U(px)} (+300 bps, outside the IM - MM = 250 bps band)`, "Custom:130", [tr("alice", "bob", 0, E6, px)], sg("alice", "bob"), [pfls.alice, pfls.bob, MK]); }
  await attempt("T5.exec-over-max", "execPrice > MAX_PRICE", "Custom:103", [tr("alice", "bob", 0, E6, (1n << 63n))], sg("alice", "bob"), [pfls.alice, pfls.bob, MK]);
  await oracle();
  await attempt("T6.mode1-reduce", "mode 1 CLOSE 3 units (alice sells long, bob buys back short)", "OK", [tr("alice", "bob", 1, 3n * E6)], sg("alice", "bob"));
  await oracle();
  { const s0 = await snap("alice", "carol"), m0 = await mkt();
    await attempt("T7.mode2-handoff-long", "mode 2 hand-off: alice (seller, LONG) -> carol (buyer) 2 units", "OK", [tr("alice", "carol", 2, 2n * E6)], sg("alice", "carol"));
    const s1 = await snap("alice", "carol"), m1 = await mkt();
    row("T7.effect", m1.oiLong === m0.oiLong && m1.oiShort === m0.oiShort && leg(s1.carol, MK)?.side === L.SIDE.LONG && (leg(s0.alice, MK)!.rawBasis - leg(s1.alice, MK)!.rawBasis) === leg(s1.carol, MK)!.rawBasis,
      "OI unchanged, carol LONG, alice's raw basis moved to carol", "oi =, carol long", `oi ${U(m0.oiLong)}->${U(m1.oiLong)}, carol ${leg(s1.carol, MK)?.sideName} raw ${leg(s1.carol, MK)?.rawBasis}, alice raw ${leg(s0.alice, MK)?.rawBasis}->${leg(s1.alice, MK)?.rawBasis}; buyer fee ${U((s0.carol.capital + s0.carol.totalLockedMm) - (s1.carol.capital + s1.carol.totalLockedMm))}`); }
  await oracle();
  { const s0 = await snap("bob", "dave"), m0 = await mkt();
    await attempt("T8.mode3-handoff-short", "mode 3 hand-off: bob (seller, SHORT) -> dave (buyer) 2 units", "OK", [tr("bob", "dave", 3, 2n * E6)], sg("bob", "dave"));
    const s1 = await snap("bob", "dave"), m1 = await mkt();
    row("T8.effect", m1.oiShort === m0.oiShort && leg(s1.dave, MK)?.side === L.SIDE.SHORT && (leg(s0.bob, MK)!.rawBasis - leg(s1.bob, MK)!.rawBasis) === leg(s1.dave, MK)!.rawBasis,
      "OI unchanged, dave SHORT, bob's raw basis moved to dave", "oi =, dave short", `oi ${U(m0.oiShort)}->${U(m1.oiShort)}, dave ${leg(s1.dave, MK)?.sideName} raw ${leg(s1.dave, MK)?.rawBasis}; buyer fee ${U((s0.dave.capital + s0.dave.totalLockedMm) - (s1.dave.capital + s1.dave.totalLockedMm))}`); }
  await oracle();
  await attempt("T9.mode4-netted", "mode 4 NETTED: eve buys 1 from bob (eve flat -> long, bob reduces short)", "OK", [tr("eve", "bob", 4, E6)], sg("eve", "bob"));
  await books("T");

  // ------------------------------------------------------------------ Op 11 rejects
  const W = [pfls.alice, pfls.bob, MK, DEX];
  await oracle();
  await attempt("R1.pflL-eq-pflS", "pflL == pflS (alice both sides, alice signs both)", "Custom:109", [tix(TK(pfls.alice, users.alice.publicKey, pfls.alice, users.alice.publicKey), tradeData(0, E6))], sg("alice"), W);
  await attempt("R2.stranger-ownerL", "a stranger signs as ownerL", "Custom:111", [tix(TK(pfls.alice, stranger.publicKey, pfls.bob, users.bob.publicKey), tradeData(0, E6))], [stranger, users.bob], W);
  await attempt("R3.ownerS-unsigned", "ownerS present but not signing", "MissingRequiredSignature", [tix(TK(pfls.alice, users.alice.publicKey, pfls.bob, users.bob.publicKey, { oS: m(users.bob.publicKey, false, false) }), tradeData(0, E6))], sg("alice"), W);
  await attempt("R4.qty0", "qty 0", "Custom:103", [tr("alice", "bob", 0, 0n)], sg("alice", "bob"), W);
  await oracle();
  await attempt("R5.wrong-side", "mode 0 with bob (SHORT) as the long side", "Custom:121", [tr("bob", "alice", 0, E6)], sg("alice", "bob"), W);
  await attempt("R6.mode1-no-leg", "mode 1 between alice and a fresh flat portfolio (no leg)", "Custom:125", [tix(TK(pfls.alice, users.alice.publicKey, (await pfl("frank", 100n * E6)), users.frank.publicKey), tradeData(1, E6))], sg("alice", "frank"), W);
  await attempt("R7.mode5", "unknown mode 5", "!OK", [tr("alice", "bob", 5, E6)], sg("alice", "bob"), W);
  await attempt("R8.short-data", "data 9 bytes (no full qty)", "InvalidInstructionData", [tix(TK(pfls.alice, users.alice.publicKey, pfls.bob, users.bob.publicKey), tradeData(0, E6, 0n, 9))], sg("alice", "bob"), W);
  await oracle();
  for (const [k, o] of [["dex", { dex: m(DEX, false) }], ["mkt", { mkt: m(MK, false) }], ["pflL", { pL: m(pfls.alice, false) }], ["pflS", { pS: m(pfls.bob, false) }]] as const)
    await attempt(`R9.ro-${k}`, `${k} read-only`, "InvalidAccountData", [tix(TK(pfls.alice, users.alice.publicKey, pfls.bob, users.bob.publicKey, o as any), tradeData(0, E6))], sg("alice", "bob"), W);
  await attempt("R10.other-dex-pfl", "pflL = alice's portfolio on another Dex", "Custom:127", [tix(TK(X2, users.alice.publicKey, pfls.bob, users.bob.publicKey), tradeData(0, E6))], sg("alice", "bob"), W);
  await attempt("R11.market-as-pfl", "pflS = a Market", "InvalidAccountData", [tix(TK(pfls.alice, users.alice.publicKey, MKB, users.bob.publicKey), tradeData(0, E6))], sg("alice", "bob"), W);
  await attempt("R12.oversize-pfl", "pflS = a zeroed program-owned 984 B account (oversize; predicted reorder IAD -> 100)", ["InvalidAccountData", "Custom:100"], [tix(TK(pfls.alice, users.alice.publicKey, BIG, users.bob.publicKey), tradeData(0, E6))], sg("alice", "bob"), W);
  await attempt("R13.dex-is-mkt", "market == dex", "Custom:109", [tix(TK(pfls.alice, users.alice.publicKey, pfls.bob, users.bob.publicKey, { mkt: m(DEX, true) }), tradeData(0, E6))], sg("alice", "bob"), W);
  // pending vectors (lead 2026-12-21): ownerS == ownerL across two portfolios (dupOf 3), and header rejects WITH trailing accounts
  { users.alice2 = users.alice; const a2 = await pfl("alice2", 500n * E6); await oracle();
    await attempt("R14.same-owner-both", "mode 0 OPEN 1: alice long (pfl A) / alice short (pfl alice2): ownerS == ownerL (dup of slot 3 allowed)", "OK", [tix(TK(pfls.alice, users.alice.publicKey, a2, users.alice.publicKey), tradeData(0, E6))], sg("alice"));
    await oracle();
    await attempt("R15.ownerS-dup-pflS", "ownerS meta == pflS (a duplicate of a slot other than ownerL)", "!OK", [tix(TK(pfls.alice, users.alice.publicKey, pfls.bob, users.bob.publicKey, { oS: m(pfls.bob, true) }), tradeData(0, E6))], sg("alice"), W); }
  const TR = [m(MKB, false)];
  await oracle();
  await attempt("R16.trail-pflL-eq-pflS", "pflL == pflS, WITH a trailing market", "Custom:109", [tix([...TK(pfls.alice, users.alice.publicKey, pfls.alice, users.alice.publicKey), ...TR], tradeData(0, E6))], sg("alice"), W);
  await attempt("R17.trail-stranger", "stranger ownerL, WITH a trailing market", "Custom:111", [tix([...TK(pfls.alice, stranger.publicKey, pfls.bob, users.bob.publicKey), ...TR], tradeData(0, E6))], [stranger, users.bob], W);
  await attempt("R18.trail-unsigned", "ownerS not signing, WITH a trailing market", "MissingRequiredSignature", [tix([...TK(pfls.alice, users.alice.publicKey, pfls.bob, users.bob.publicKey, { oS: m(users.bob.publicKey, false, false) }), ...TR], tradeData(0, E6))], sg("alice"), W);
  await attempt("R19.trail-ro-pflL", "pflL read-only, WITH a trailing market", "InvalidAccountData", [tix([...TK(pfls.alice, users.alice.publicKey, pfls.bob, users.bob.publicKey, { pL: m(pfls.alice, false) }), ...TR], tradeData(0, E6))], sg("alice", "bob"), W);
  await attempt("R20.trail-short-data", "9-byte data, WITH a trailing market", "InvalidInstructionData", [tix([...TK(pfls.alice, users.alice.publicKey, pfls.bob, users.bob.publicKey), ...TR], tradeData(0, E6, 0n, 9))], sg("alice", "bob"), W);
  await attempt("R21.trail-other-dex", "pflL on another Dex, WITH a trailing market", "Custom:127", [tix([...TK(X2, users.alice.publicKey, pfls.bob, users.bob.publicKey), ...TR], tradeData(0, E6))], sg("alice", "bob"), W);
  await attempt("R22.trail-oversize", "oversize zeroed pflS, WITH a trailing market", ["InvalidAccountData", "Custom:100"], [tix([...TK(pfls.alice, users.alice.publicKey, BIG, users.bob.publicKey), ...TR], tradeData(0, E6))], sg("alice", "bob"), W);
  await attempt("R23.trail-qty0", "qty 0, WITH a trailing market", "Custom:103", [tix([...TK(pfls.alice, users.alice.publicKey, pfls.bob, users.bob.publicKey), ...TR], tradeData(0, 0n))], sg("alice", "bob"), W);
  await books("R");

  // ------------------------------------------------------------------ IM boundary +-1 for both parties (mode 0, 2 units, at the same mark)
  await oracle();
  const Q = 2n * E6;
  await pfl("pL", 1000n * E6); await pfl("pS", 1000n * E6);
  const p0 = await snap("pL", "pS");
  await attempt("IM0.probe", "probe pair: mode 0 OPEN 2 units at mark", "OK", [tr("pL", "pS", 0, Q)], sg("pL", "pS"));
  const p1 = await snap("pL", "pS");
  const feeL = (p0.pL.capital + p0.pL.totalLockedMm) - (p1.pL.capital + p1.pL.totalLockedMm), feeS = (p0.pS.capital + p0.pS.totalLockedMm) - (p1.pS.capital + p1.pS.totalLockedMm);
  const needL = p1.pL.totalIm + feeL, needS = p1.pS.totalIm + feeS;
  info("IM0.need", `after 2 units at ${U((await mkt()).markPrice)}: long totalIm ${U(p1.pL.totalIm)} + fee ${U(feeL)} = ${U(needL)}; short totalIm ${U(p1.pS.totalIm)} + fee ${U(feeS)} = ${U(needS)}`);
  for (const [side, need] of [["L", needL], ["S", needS]] as const) for (const d of [-1n, 0n]) {
    const a = `b${side}${d === 0n ? "ok" : "m1"}`, b = `b${side}${d === 0n ? "ok" : "m1"}cp`;
    await pfl(a, need + d); await pfl(b, 1000n * E6);
    await oracle();
    const [lN, sN] = side === "L" ? [a, b] : [b, a];
    await attempt(`IM.${side}${d === 0n ? "-exact" : "-minus1"}`, `the ${side === "L" ? "LONG" : "SHORT"} party deposits ${d === 0n ? "exactly" : "1 atom less than"} totalIm + fee (${U(need + d)})`, d === 0n ? "OK" : "Custom:107", [tr(lN, sN, 0, Q)], sg(lN, sN), [pfls[lN], pfls[sN], MK]);
    if (d === 0n) { const p = await P_(pfls[a]); row(`IM.${side}-at-im`, p.capital + p.totalLockedMm === p.totalIm, "capital + lockedMm == totalIm exactly after the trade", "equal", `${U(p.capital)} + ${U(p.totalLockedMm)} vs ${U(p.totalIm)}`); }
  }
  await books("IM");

  // ------------------------------------------------------------------ Op 10 refresh with PnL; bankrupt + probe on MKB
  await oracle((await mkt()).markPrice + (await mkt()).markPrice / 1000n);
  { const s0 = await P_(pfls.alice), l0 = leg(s0, MK)!;
    await attempt("F1.refresh-pnl", "RefreshLeg alice after +10 bps (permissionless, funder pays)", "OK", [L.refreshLeg(P, { dex: DEX, market: MK, portfolio: pfls.alice })]);
    const s1 = await P_(pfls.alice), l1 = leg(s1, MK)!;
    info("F1.effect", `alice leg posPnl ${l0.posPnl} -> ${l1.posPnl}, entryK ${l0.entryK} -> ${l1.entryK}, lockedMm ${l0.lockedMm} -> ${l1.lockedMm}, capital ${U(s0.capital)} -> ${U(s1.capital)}`); }
  await attempt("F2.probe-healthy", "RefreshLeg optFlag 2 (probeBankrupt) on a HEALTHY leg", "Custom:116", [L.refreshLegProbe(P, { dex: DEX, market: MK, portfolio: pfls.alice })], [], [pfls.alice, MK, DEX]);
  for (const f of [1, 3]) await attempt(`F3.optflag${f}`, `RefreshLeg optFlag ${f}`, "Custom:103", [new TransactionInstruction({ programId: P, keys: [m(DEX, true), m(MK, true), m(pfls.alice, true)], data: Buffer.from([10, f]) })], [], [pfls.alice, MK, DEX]);
  await attempt("F4.no-leg", "RefreshLeg on a portfolio without a leg in the market", "Custom:125", [L.refreshLeg(P, { dex: DEX, market: MK, portfolio: pfls.frank })], [], [pfls.frank, MK]);
  for (const [k, keys] of [["dex", [m(DEX, false), m(MK, true), m(pfls.alice, true)]], ["mkt", [m(DEX, true), m(MK, false), m(pfls.alice, true)]], ["pfl", [m(DEX, true), m(MK, true), m(pfls.alice, false)]]] as const)
    await attempt(`F5.ro-${k}`, `RefreshLeg with ${k} read-only`, "InvalidAccountData", [new TransactionInstruction({ programId: P, keys: keys as any, data: Buffer.from([10, 0]) })], [], [pfls.alice, MK, DEX]);
  await attempt("F5t.ro-pfl-trailing", "RefreshLeg pfl read-only WITH an extra trailing account", "InvalidAccountData", [new TransactionInstruction({ programId: P, keys: [m(DEX, true), m(MK, true), m(pfls.alice, false), m(MKB, false)], data: Buffer.from([10, 0]) })], [], [pfls.alice, MK, DEX]);
  await attempt("F5u.trailing-ok", "RefreshLeg alice WITH an extra trailing account (ignored)", "OK", [new TransactionInstruction({ programId: P, keys: [m(DEX, true), m(MK, true), m(pfls.alice, true), m(MKB, false)], data: Buffer.from([10, 0]) })]);
  await attempt("F6.other-dex-pfl", "RefreshLeg on another Dex's portfolio", "Custom:127", [L.refreshLeg(P, { dex: DEX, market: MK, portfolio: X2 })], [], [X2, MK]);
  await attempt("F7.oversize", "RefreshLeg with a zeroed program-owned 984 B account as portfolio (predicted reorder IAD -> 100)", ["InvalidAccountData", "Custom:100"], [L.refreshLeg(P, { dex: DEX, market: MK, portfolio: BIG })], [], [BIG, MK]);
  await attempt("F8.mkt-is-dex", "RefreshLeg with market == dex", "Custom:109", [new TransactionInstruction({ programId: P, keys: [m(DEX, true), m(DEX, true), m(pfls.alice, true)], data: Buffer.from([10, 0]) })], [], [pfls.alice, DEX]);
  // bankrupt victim on MKB (maxMove 40 bps, fee 0, buffer $200): victim long at exactly IM, then -6%
  await oracle(100n * E6, MKB);
  await pfl("vpL", 1000n * E6); await pfl("vpS", 1000n * E6);
  await attempt("B0.probe-pair", "MKB probe pair: OPEN 2 units", "OK", [tr("vpL", "vpS", 0, Q, undefined, MKB)], sg("vpL", "vpS"));
  const needV = (await P_(pfls.vpL)).totalIm;
  await pfl("victim", needV); await pfl("vcp", 5000n * E6);
  await oracle(undefined, MKB);
  await attempt("B1.victim-open", `victim LONG 2 units on MKB with exactly totalIm (${U(needV)})`, "OK", [tr("victim", "vcp", 0, Q, undefined, MKB)], sg("victim", "vcp"));
  let px = (await mkt(MKB)).markPrice; const target = (px * 9400n) / 10000n;
  while (px > target) { px = px - (px * 39n) / 10000n; if (px < target) px = target; await oracle(px, MKB); }
  info("B2.mark", `MKB mark ${U((await mkt(MKB)).markPrice)} (-6%)`);
  await attempt("B3.probe-bankrupt", "probeBankrupt (optFlag 2) on the bankrupt victim leg: stamps bankruptMark, no Dex / market mutation", "OK", [L.refreshLegProbe(P, { dex: DEX, market: MKB, portfolio: pfls.victim })]);
  { const lv = leg(await P_(pfls.victim), MKB); info("B3.effect", `victim leg after probe: side ${lv?.sideName} raw ${lv?.rawBasis} posPnl ${lv?.posPnl} lockedMm ${lv?.lockedMm} lastRefresh ${lv?.lastRefreshSlot}`); }
  { const m0 = await mkt(MKB), v0 = await P_(pfls.victim), dx0 = L.parseDex((await acct(conn, DEX))!);
    await attempt("B4.bankrupt-refresh", "RefreshLeg optFlag 0 on the bankrupt victim (Op 10 settles with allowBankrupt = false: a bankrupt leg is for Liquidate / ClearDeadLeg)", "Custom:107", [L.refreshLeg(P, { dex: DEX, market: MKB, portfolio: pfls.victim })]);
    const m1 = await mkt(MKB), v1 = await P_(pfls.victim), dx1 = L.parseDex((await acct(conn, DEX))!), lv = leg(v1, MKB);
    info("B4.effect", `victim capital ${U(v0.capital)} -> ${U(v1.capital)}, lockedMm ${U(v0.totalLockedMm)} -> ${U(v1.totalLockedMm)}, leg ${lv ? `${lv.sideName} raw ${lv.rawBasis} posPnl ${lv.posPnl}` : "freed"}; MKB buffer ${U(m0.buffer)} -> ${U(m1.buffer)}, insurance ${U(m0.insurance)} -> ${U(m1.insurance)}, realized ${U(m0.realizedPool)} -> ${U(m1.realizedPool)}, status ${m0.status} -> ${m1.status}, oi ${U(m1.oiLong)}/${U(m1.oiShort)}, adl ${m1.adlLong}/${m1.adlShort}; Dex B ${U(dx0.totalBuffer)} -> ${U(dx1.totalBuffer)} R ${U(dx0.totalResidual)} -> ${U(dx1.totalResidual)}`); }
  await books("B");

  // ------------------------------------------------------------------ stale oracle on open vs reduce / hand-off in WINDDOWN; RESOLVED refresh
  let mm = await mkt();
  while (BigInt(await conn.getSlot("confirmed")) - mm.lastOracleSlot <= STALE + 2n) await sleep(1000);
  await attempt("W1.stale-open", `mode 0 +1 with the oracle stale (age > ${STALE})`, "Custom:106", [tr("alice", "bob", 0, E6)], sg("alice", "bob"), W);
  await attempt("W2.stale-reduce", "mode 1 reduce 1 with the oracle stale (allowed by design)", "OK", [tr("alice", "bob", 1, E6)], sg("alice", "bob"));
  await attempt("W3.winddown", "StartWindDown MK", "OK", [L.startWindDown(P, { market: MK })]);
  await attempt("W4.wd-open", "mode 0 in WINDDOWN", "!OK", [tr("alice", "bob", 0, E6)], sg("alice", "bob"), W);
  await attempt("W5.wd-reduce", "mode 1 reduce 1 in WINDDOWN", "OK", [tr("alice", "bob", 1, E6)], sg("alice", "bob"));
  await attempt("W6.wd-handoff-long", "mode 2 hand-off alice -> carol 1 in WINDDOWN", "OK", [tr("alice", "carol", 2, E6)], sg("alice", "carol"));
  await attempt("W7.wd-handoff-short", "mode 3 hand-off bob -> dave 1 in WINDDOWN", "OK", [tr("bob", "dave", 3, E6)], sg("bob", "dave"));
  await attempt("W8.wd-refresh", "RefreshLeg alice in WINDDOWN", "OK", [L.refreshLeg(P, { dex: DEX, market: MK, portfolio: pfls.alice })]);
  for (const nm of ["alice", "alice2", "bob", "carol", "dave", "eve", "pL", "pS", "bLok", "bLokcp", "bSok", "bSokcp"]) { const p = await P_(pfls[nm]); if (leg(p, MK)) await attempt(`W9.clear-${nm}`, `ClearDeadLeg ${nm}`, "OK", [L.clearDeadLeg(P, { dex: DEX, market: MK, portfolio: pfls[nm], otherMarkets: [] })]); }
  await attempt("W10.resolve", "ResolveMarket MK", "OK", [L.resolveMarket(P, { dex: DEX, market: MK })]);
  await attempt("W11.resolved-refresh", "RefreshLeg on a RESOLVED market (alice has no open leg left; status is checked first)", ["Custom:101", "Custom:125"], [L.refreshLeg(P, { dex: DEX, market: MK, portfolio: pfls.alice })], [], [pfls.alice, MK]);
  await attempt("W12.resolved-trade", "mode 1 on a RESOLVED market", "!OK", [tr("alice", "bob", 1, E6)], sg("alice", "bob"), W);
  await books("W");

  say(`DONE ${LABEL}: ${pass} pass, ${fail} fail; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { say(`ABORT ${LABEL}: ${L.maskSecrets(String(e?.stack ?? e))}`); save(); process.exit(2); });
