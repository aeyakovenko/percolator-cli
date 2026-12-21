/** DEVNET ONLY. percolator-lean 68dc15a: Core Op 7 WithdrawCollateral ported onto the VerifiedCpiHandler2 DSL
 *  (Impl/Withdraw.lean). The SAME vectors run on the new core and on the CONTROL (a8aa05c core f0449db0…, hand-written Op 7).
 *    F  flat portfolio: partial (exact books), to a third party's token account, full; rejects (zero, short data, unsigned,
 *       stranger, an SPL delegate of the owner, over capital, wrong vault / another Dex's vault PDA, wrong mint, destination
 *       of another mint, System / Token-2022 program on a classic Dex, read-only dex / pfl / dest / vault, dest == vault,
 *       another Dex's portfolio, a Market as portfolio) -- each reject also checked to leave the Dex + portfolio bytes unchanged
 *    O  open leg: no refresh / no trailing market (freshness), partial with refresh (exact books), the IM boundary at the
 *       CURRENT mark (after an oracle move): max+1 rejected, max-1 ok, +2 rejected, +1 ok (exactly at IM), +1 rejected;
 *       stale oracle; WINDDOWN with the leg open; after ClearDeadLeg / Resolve / Claim: full withdraw
 *    T  Token-2022 Dex: deposit then withdraw through the T22 program; classic program named on it
 *    V  after every block: every Dex V == SPL == C+I+R+Rew+B, all token accounts of the mint sum to minted
 *  Env as smoke.ts (SMOKE_LABEL, SMOKE_CORE, SMOKE_FUNDER, SMOKE_OUT, SOLANA_RPC_URL). */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, LAMPORTS_PER_SOL, type AccountMeta } from "@solana/web3.js";
import { createMint, createAccount, mintTo, approve, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../../src/lean/index.js";
import { loadKp, makeConn, sendTx, sendNoPreflight, acct, conservation, sleep, U } from "../../../scripts/_lean-lib.js";

const LABEL = process.env.SMOKE_LABEL!, P = new PublicKey(process.env.SMOKE_CORE!), FUNDER = process.env.SMOKE_FUNDER!, OUT = process.env.SMOKE_OUT!;
const funder = loadKp(FUNDER), O = funder.publicKey, conn = makeConn(process.env.SOLANA_RPC_URL!);
const E6 = 1_000_000n, MINTED = 10_000n * E6, STALE = 30n;
const ROWS = `${OUT}/rows-wd-${LABEL}.json`, rows: any[] = [];
const save = () => fs.writeFileSync(ROWS, JSON.stringify(rows, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n");
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${L.maskSecrets(l)}`);
let pass = 0, fail = 0;
function row(id: string, ok: boolean, what: string, expect: string, actual: string, sig?: string, extra?: any) {
  ok ? pass++ : fail++; rows.push({ id, ok, what, expect, actual, sig: sig ?? null, ...(extra ?? {}) }); save();
  say(`${ok ? "PASS" : "FAIL"} ${id}: ${what} | expect ${expect} | actual ${actual}${sig ? ` | ${sig}` : ""}`);
}
const info = (id: string, what: string) => { rows.push({ id, ok: null, what }); save(); say(`info ${id}: ${what}`); };
function outcome(err: string | null): { tag: string; ix: number | null } {
  if (!err) return { tag: "OK", ix: null };
  const ie = JSON.parse(err)?.InstructionError; if (!ie) return { tag: err, ix: null };
  const v = ie[1]; return { tag: typeof v === "string" ? v : "Custom" in v ? `Custom:${v.Custom}` : JSON.stringify(v), ix: ie[0] };
}
const name = (t: string) => (t === "!OK" ? "(any failure; compared new vs ctl)" : t.startsWith("Custom:") ? `${t} ${L.leanErrorName(Number(t.slice(7)))}` : t);
async function attempt(id: string, what: string, expect: string | string[], ixs: TransactionInstruction[], signers: Keypair[] = []) {
  await L.assertCluster(conn, "devnet");
  const r = await sendNoPreflight(conn, funder, ixs, signers, 400_000);
  const o = outcome(r.err), exp = Array.isArray(expect) ? expect : [expect];
  row(id, exp.includes(o.tag) || (exp.includes("!OK") && o.tag !== "OK"), what, exp.map(name).join(" | "), `${name(o.tag)}${o.ix !== null ? ` (ix#${o.ix})` : ""}`, r.sig, { tag: o.tag });
  return { ...r, tag: o.tag };
}
const m = (k: PublicKey, w: boolean, s = false): AccountMeta => ({ pubkey: k, isWritable: w, isSigner: s });
const amt = (a: bigint, len = 9) => { const d = Buffer.alloc(len); d.writeUInt8(7, 0); if (len >= 9) d.writeBigUInt64LE(a, 1); return d; };
const wd = (keys: AccountMeta[], data: Buffer) => new TransactionInstruction({ programId: P, keys, data });
const words = (a: Buffer, b: Buffer) => { const s = new Set<number>(); for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) s.add(i - (i % 8)); return [...s].sort((x, y) => x - y); };
const balOf = async (k: PublicKey) => BigInt((await conn.getTokenAccountBalance(k, "confirmed").catch(() => ({ value: { amount: "0" } }))).value.amount);

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`WITHDRAW ${LABEL}: core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  // ------------------------------------------------------------------ bed
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const mint2 = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const alice = Keypair.generate(), bob = Keypair.generate(), stranger = Keypair.generate(), dele = Keypair.generate();
  const tok = (mk: PublicKey, owner: PublicKey, tp = TOKEN_PROGRAM_ID) => createAccount(conn, funder, mk, owner, Keypair.generate(), { commitment: "confirmed" }, tp);
  const fTok = await tok(mint, O), fTok2 = await tok(mint, O), aTok = await tok(mint, alice.publicKey), bTok = await tok(mint, bob.publicKey), sTok = await tok(mint, stranger.publicKey), aTokM2 = await tok(mint2, alice.publicKey);
  await mintTo(conn, funder, mint, fTok, funder, MINTED, [], { commitment: "confirmed" });
  await approve(conn, funder, aTok, dele.publicKey, alice, 1n, [], { commitment: "confirmed" });   // dele = an SPL delegate of alice's token account
  const newDex = async (mk: PublicKey, tp = TOKEN_PROGRAM_ID, rent?: bigint) => { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }),
      L.initDex(P, { dex: k.publicKey, admin: O, mint: mk, decimals: 6, tokenProgram: tp, ...(rent ? { rentLamports: rent } : {}) })], [k]); return k.publicKey; };
  const orc = Keypair.generate();
  const newMarket = async (dex: PublicKey, mk: PublicKey) => { const k = Keypair.generate();
    const params: L.MarketParams = { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 0n, maxMoveBps: 20n, maxOi: 1_000_000n * E6, maxStaleness: STALE, minMm: E6 };
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
      L.createMarket(P, { dex, market: k.publicKey, mint: mk, oracleAuth: orc.publicKey, params })], [k]); return k.publicKey; };
  const newPfl = async (dex: PublicKey, owner: Keypair, vault: PublicKey, mk: PublicKey, src: PublicKey, dep: bigint, tp = TOKEN_PROGRAM_ID) => { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
      L.initPortfolio(P, { dex, portfolio: k.publicKey, owner: owner.publicKey }), ...(dep > 0n ? [L.depositCollateral(P, { dex, mint: mk, vault, tokenProgram: tp }, { portfolio: k.publicKey, depositor: O, sourceToken: src, amount: dep })] : [])], [k, owner]); return k.publicKey; };
  const DEX = await newDex(mint), VAULT = L.deriveDexVault(P, DEX)[0], VA: L.VaultAccounts = { dex: DEX, mint, vault: VAULT };
  const DEX2 = await newDex(mint), VAULT2 = L.deriveDexVault(P, DEX2)[0];
  const MK = await newMarket(DEX, mint);
  const F = await newPfl(DEX, alice, VAULT, mint, fTok, 100n * E6), A = await newPfl(DEX, alice, VAULT, mint, fTok, 1000n * E6), B = await newPfl(DEX, bob, VAULT, mint, fTok, 1000n * E6);
  const F2 = await newPfl(DEX2, alice, VAULT2, mint, fTok, 10n * E6);
  const bed = { core: P.toBase58(), mint: mint.toBase58(), dex: DEX.toBase58(), vault: VAULT.toBase58(), dex2: DEX2.toBase58(), market: MK.toBase58(), oracle: orc.publicKey.toBase58(), alice: alice.publicKey.toBase58(), flatPfl: F.toBase58(), alicePfl: A.toBase58(), bobPfl: B.toBase58(), dex2Pfl: F2.toBase58(), stranger: stranger.publicKey.toBase58(), delegate: dele.publicKey.toBase58() };
  fs.writeFileSync(`${OUT}/bed-wd-${LABEL}.json`, JSON.stringify(bed, null, 1) + "\n"); say(`bed ${JSON.stringify(bed)}`);
  const toks = [fTok, fTok2, aTok, bTok, sTok, VAULT, VAULT2];
  const dexes = [DEX, DEX2];
  async function books(id: string) {
    let ok = true; const parts: string[] = [];
    for (const d of dexes) { const c = await conservation(conn, P, d); ok &&= c.ok && c.spl === c.V; parts.push(c.line.replace(/@slot \d+ /, "")); }
    let tot = 0n; for (const k of toks) tot += await balOf(k); ok &&= tot === MINTED;
    row(`${id}.V`, ok, "every Dex V == SPL == C+I+R+Rew+B; all token accounts of the mint sum to minted", "all equal", `${parts.join(" || ")}; tokens ${U(tot)}`);
  }
  const mkt = async () => L.parseMarket((await acct(conn, MK))!);
  async function oracle(px?: bigint) {
    for (let i = 0; i < 12; i++) { const p = px ?? (await mkt()).markPrice; const r = await sendNoPreflight(conn, funder, [L.updateOracle(P, { market: MK, oracleAuth: orc.publicKey, price: p })], [orc]);
      if (r.ok) return; const t = outcome(r.err).tag; if (t !== "Custom:104" && t !== "Custom:126") throw new Error(`updateOracle ${name(t)}`); await sleep(500); }
    throw new Error("updateOracle never landed");
  }
  const K = (pfl: PublicKey, o: Partial<Record<"dex" | "pfl" | "owner" | "dest" | "mint" | "vault" | "tp", AccountMeta>> = {}, owner = alice.publicKey) => [
    o.dex ?? m(DEX, true), o.pfl ?? m(pfl, true), o.owner ?? m(owner, false, true), o.dest ?? m(aTok, true), o.mint ?? m(mint, false), o.vault ?? m(VAULT, true), o.tp ?? m(TOKEN_PROGRAM_ID, false)];
  /** a successful withdraw with exact books: pfl capital, Dex totalCapital + vaultBalance -amount, ONLY those words; vault -amount, dest +amount */
  async function okWd(id: string, what: string, pfl: PublicKey, amount: bigint, dest: PublicKey, owner: Keypair, trail: PublicKey[] = [], pre: TransactionInstruction[] = []) {
    const d0 = (await acct(conn, DEX))!, p0 = (await acct(conn, pfl))!, v0 = await balOf(VAULT), t0 = await balOf(dest);
    const keys = [...K(pfl, { dest: m(dest, true), owner: m(owner.publicKey, false, true) }), ...trail.map((k) => m(k, false))];
    const r = await attempt(id, what, "OK", [...pre, wd(keys, amt(amount))], [owner]);
    const d1 = (await acct(conn, DEX))!, p1 = (await acct(conn, pfl))!, v1 = await balOf(VAULT), t1 = await balOf(dest);
    const dw = words(d0, d1), pw = words(p0, p1);
    // with a refresh in the same tx the portfolio's leg / margin words may move too: check capital exactly, list the rest
    const capD = p0.readBigUInt64LE(L.PflOff.capital) - p1.readBigUInt64LE(L.PflOff.capital);
    const ok = r.tag === "OK" && d0.readBigUInt64LE(L.DexOff.vaultBalance) - d1.readBigUInt64LE(L.DexOff.vaultBalance) === amount && d0.readBigUInt64LE(L.DexOff.totalCapital) - d1.readBigUInt64LE(L.DexOff.totalCapital) === amount
      && JSON.stringify(dw) === JSON.stringify([L.DexOff.vaultBalance, L.DexOff.totalCapital]) && (pre.length ? true : JSON.stringify(pw) === JSON.stringify([L.PflOff.capital])) && capD === amount && v0 - v1 === amount && t1 - t0 === amount;
    row(`${id}.books`, ok, `exact books: capital, Dex.totalCapital, Dex.vaultBalance -${U(amount)}; Dex words [88,96] only${pre.length ? "" : ", portfolio word [88] only"}; vault -amount, destination +amount`, `-${U(amount)}`,
      `capital -${U(capD)}; dex words [${dw}] pfl words [${pw}]; vault -${U(v0 - v1)} dest +${U(t1 - t0)}`);
    return r;
  }
  const rej = async (id: string, what: string, expect: string | string[], keys: AccountMeta[], data: Buffer, signers: Keypair[], pfl: PublicKey, pre: TransactionInstruction[] = []) => {
    const d0 = (await acct(conn, DEX))!, p0 = (await acct(conn, pfl))!;
    const r = await attempt(id, what, expect, [...pre, wd(keys, data)], signers);
    const d1 = (await acct(conn, DEX))!, p1 = (await acct(conn, pfl))!;
    if (r.tag !== "OK" && !(d0.equals(d1) && p0.equals(p1))) row(`${id}.frame`, false, "rejected but Dex / portfolio bytes moved", "unchanged", "CHANGED");
    if (r.tag === "OK") row(`${id}.NEW-ACCEPTANCE`, false, "a reject vector was ACCEPTED", "rejected", "OK");
    return r;
  };
  await books("S");

  // ------------------------------------------------------------------ F flat portfolio
  await okWd("F1.partial", "flat portfolio: owner withdraws $30 of $100", F, 30n * E6, aTok, alice);
  await rej("F2.zero", "amount 0", "Custom:103", K(F), amt(0n), [alice], F);
  await rej("F3.short", "data = [7] only", "InvalidInstructionData", K(F), amt(0n, 1), [alice], F);
  await rej("F3b.short8", "data 8 bytes", "InvalidInstructionData", K(F), amt(0n, 8), [alice], F);
  await rej("F4.unsigned", "owner present but not signing", "MissingRequiredSignature", K(F, { owner: m(alice.publicKey, false, false) }), amt(E6), [], F);
  await rej("F5.stranger", "a stranger signs as owner (dest = the stranger's account)", "Custom:111", K(F, { owner: m(stranger.publicKey, false, true), dest: m(sTok, true) }, stranger.publicKey), amt(E6), [stranger], F);
  await rej("F6.spl-delegate", "an SPL delegate of the owner's token account signs as owner", "Custom:111", K(F, { owner: m(dele.publicKey, false, true) }), amt(E6), [dele], F);
  await rej("F7.over-capital", "amount = capital + 1 ($70.000001)", "Custom:108", K(F), amt(70n * E6 + 1n), [alice], F);
  await rej("F8.wrong-vault", "vault = another token account of the mint", "Custom:113", K(F, { vault: m(fTok2, true) }), amt(E6), [alice], F);
  await rej("F9.other-dex-vault", "vault = another Dex's vault PDA (a wrong PDA authority)", "Custom:113", K(F, { vault: m(VAULT2, true) }), amt(E6), [alice], F);
  await rej("F10.wrong-mint", "mint = another mint", "Custom:112", K(F, { mint: m(mint2, false) }), amt(E6), [alice], F);
  await rej("F11.dest-other-mint", "destination = a token account of another mint (core does not check it; the transfer must refuse)", "!OK", K(F, { dest: m(aTokM2, true) }), amt(E6), [alice], F);
  await rej("F12.tp-system", "token program = System", "Custom:120", K(F, { tp: m(SystemProgram.programId, false) }), amt(E6), [alice], F);
  await rej("F13.tp-t22", "token program = Token-2022 on a classic Dex", "Custom:120", K(F, { tp: m(TOKEN_2022_PROGRAM_ID, false) }), amt(E6), [alice], F);
  await rej("F14.ro-dex", "Dex read-only", "InvalidAccountData", K(F, { dex: m(DEX, false) }), amt(E6), [alice], F);
  await rej("F15.ro-pfl", "portfolio read-only", "InvalidAccountData", K(F, { pfl: m(F, false) }), amt(E6), [alice], F);
  await rej("F16.ro-dest", "destination read-only", "!OK", K(F, { dest: m(aTok, false) }), amt(E6), [alice], F);
  await rej("F17.ro-vault", "vault read-only", "!OK", K(F, { vault: m(VAULT, false) }), amt(E6), [alice], F);
  await rej("F18.dest-is-vault", "destination == vault", "Custom:109", K(F, { dest: m(VAULT, true) }), amt(E6), [alice], F);
  await rej("F19.other-dex-pfl", "portfolio of another Dex", "Custom:127", K(F2), amt(E6), [alice], F2);
  await rej("F20.market-as-pfl", "a Market as the portfolio", "InvalidAccountData", K(MK), amt(E6), [alice], MK);
  await rej("F21.dex-is-pfl", "portfolio == dex", "Custom:109", K(DEX, { pfl: m(DEX, true) }), amt(E6), [alice], DEX);
  await rej("F22.mint-is-vault", "mint == vault", "Custom:109", K(F, { mint: m(VAULT, false) }), amt(E6), [alice], F);
  await okWd("F23.third-party-dest", "owner withdraws $5 to a THIRD party's token account (destination is the owner's choice)", F, 5n * E6, sTok, alice);
  await okWd("F24.full", "owner withdraws the rest ($65): capital 0", F, 65n * E6, aTok, alice);
  await rej("F25.after-full", "$0.000001 from the emptied portfolio", "Custom:108", K(F), amt(1n), [alice], F);
  await books("F");

  // ------------------------------------------------------------------ O open legs
  await oracle(100n * E6);
  const tr = await attempt("O0.trade", "Trade OPEN 5 units alice long / bob short at $100", "OK", [L.trade(P, { dex: DEX, market: MK, longPortfolio: A, longOwner: alice.publicKey, shortPortfolio: B, shortOwner: bob.publicKey, mode: L.TRADE_MODE.OPEN, qty: 5n * E6 })], [alice, bob]);
  await rej("O1.no-refresh", "withdraw $1 with an open leg: no refresh, no trailing market", "Custom:122", K(A), amt(E6), [alice], A);
  await rej("O2.trail-no-refresh", "withdraw $1: trailing market but no RefreshLeg", "!OK", [...K(A), m(MK, false)], amt(E6), [alice], A);
  await rej("O2b.refresh-no-trail", "withdraw $1: RefreshLeg but no trailing market", "!OK", K(A), amt(E6), [alice], A, [L.refreshLeg(P, { dex: DEX, market: MK, portfolio: A })]);
  await oracle();
  await okWd("O3.partial", "withdraw $100 with an open leg (RefreshLeg + trailing market)", A, 100n * E6, aTok, alice, [MK], [L.refreshLeg(P, { dex: DEX, market: MK, portfolio: A })]);
  await books("O3");
  // IM boundary at the CURRENT mark: move the mark, refresh, read the exact headroom, then probe it inside fresh txs
  for (const px of [100_150_000n, 100_300_000n]) await oracle(px);
  await oracle();
  await sendTx(conn, funder, [L.refreshLeg(P, { dex: DEX, market: MK, portfolio: A })]);
  const pa = L.parsePortfolio((await acct(conn, A))!), MAX = pa.capital + pa.totalLockedMm - pa.totalIm;
  info("O4.headroom", `mark ${U((await mkt()).markPrice)}: capital ${U(pa.capital)} + lockedMm ${U(pa.totalLockedMm)} - totalIm ${U(pa.totalIm)} = max withdraw ${U(MAX)}`);
  const ref = () => [L.refreshLeg(P, { dex: DEX, market: MK, portfolio: A })];
  const KA = [...K(A), m(MK, false)];
  await oracle();
  await rej("O5.im-max+1", `withdraw max+1 = ${U(MAX + 1n)}`, "Custom:107", KA, amt(MAX + 1n), [alice], A, ref());
  await oracle();
  await okWd("O6.im-max-1", `withdraw max-1 = ${U(MAX - 1n)}`, A, MAX - 1n, aTok, alice, [MK], ref());
  await oracle();
  await rej("O7.im-plus2", "then $0.000002 (= 1 over IM)", "Custom:107", KA, amt(2n), [alice], A, ref());
  await oracle();
  await okWd("O8.im-exact", "then $0.000001 (lands EXACTLY on IM)", A, 1n, aTok, alice, [MK], ref());
  { const p = L.parsePortfolio((await acct(conn, A))!); row("O8.at-im", p.capital + p.totalLockedMm === p.totalIm, "capital + lockedMm == totalIm exactly", "equal", `${U(p.capital)} + ${U(p.totalLockedMm)} vs ${U(p.totalIm)}`); }
  await oracle();
  await rej("O9.im-plus1", "then $0.000001 more", "Custom:107", KA, amt(1n), [alice], A, ref());
  await books("O9");
  // stale oracle
  let mm = await mkt();
  while (BigInt(await conn.getSlot("confirmed")) - mm.lastOracleSlot <= STALE + 2n) await sleep(1000);
  await rej("O10.stale", `withdraw $1 with the oracle stale (age > ${STALE}) + RefreshLeg + trailing market`, "!OK", KA, amt(E6), [alice], A, ref());
  // bob (short, large headroom) under the SAME stale oracle: does Op 7 itself gate on oracle age? (outcome compared new vs ctl)
  await attempt("O10c.stale-headroom", `bob withdraws $1 with the oracle stale, RefreshLeg + trailing market (headroom large)`, ["OK", "!OK"], [L.refreshLeg(P, { dex: DEX, market: MK, portfolio: B }), wd([...K(B, { owner: m(bob.publicKey, false, true), dest: m(bTok, true) }, bob.publicKey), m(MK, false)], amt(E6))], [bob]);
  // WINDDOWN with the leg open
  await attempt("O11.winddown", "StartWindDown (stale)", "OK", [L.startWindDown(P, { market: MK })]);
  await rej("O12.winddown-open", "withdraw $1 in WINDDOWN with the leg still open (+ RefreshLeg + trailing market)", "!OK", KA, amt(E6), [alice], A, ref());
  await rej("O12b.winddown-open-norefresh", "withdraw $1 in WINDDOWN, leg open, no refresh", "!OK", KA, amt(E6), [alice], A);
  await attempt("O12c.winddown-open-headroom", "bob withdraws $1 in WINDDOWN, leg open, RefreshLeg + trailing market (headroom large)", ["OK", "!OK"], [L.refreshLeg(P, { dex: DEX, market: MK, portfolio: B }), wd([...K(B, { owner: m(bob.publicKey, false, true), dest: m(bTok, true) }, bob.publicKey), m(MK, false)], amt(E6))], [bob]);
  for (const [nm, k] of [["alice", A], ["bob", B]] as const) await attempt(`O13.clear-${nm}`, `ClearDeadLeg ${nm}`, "OK", [L.clearDeadLeg(P, { dex: DEX, market: MK, portfolio: k })]);
  { const p = L.parsePortfolio((await acct(conn, B))!);
    await okWd("O14.winddown-flat", `bob (now flat, market WINDDOWN) withdraws $10 of ${U(p.capital)}`, B, 10n * E6, bTok, bob); }
  await attempt("O15.resolve", "ResolveMarket", "OK", [L.resolveMarket(P, { dex: DEX, market: MK })]);
  await attempt("O16.claim", "ClaimResolved alice", ["OK", "Custom:125"], [L.claimResolved(P, { dex: DEX, market: MK, portfolio: A })]);
  for (const [nm, kp, k, t] of [["alice", alice, A, aTok], ["bob", bob, B, bTok]] as const) {
    const cap = L.parsePortfolio((await acct(conn, k))!).capital;
    await okWd(`O17.full-${nm}`, `${nm} withdraws everything ($${U(cap)}) after resolve`, k, cap, t, kp);
  }
  await books("O17");

  // ------------------------------------------------------------------ T Token-2022 Dex
  try {
    const t22 = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" }, TOKEN_2022_PROGRAM_ID);
    const tSrc = await tok(t22, O, TOKEN_2022_PROGRAM_ID), tDst = await tok(t22, alice.publicKey, TOKEN_2022_PROGRAM_ID);
    await mintTo(conn, funder, t22, tSrc, funder, 50n * E6, [], { commitment: "confirmed" }, TOKEN_2022_PROGRAM_ID);
    const TD = await newDex(t22, TOKEN_2022_PROGRAM_ID, 2_100_000n), TV = L.deriveDexVault(P, TD)[0];
    const TP = await newPfl(TD, alice, TV, t22, tSrc, 5n * E6, TOKEN_2022_PROGRAM_ID);
    const tk = (tp: PublicKey) => [m(TD, true), m(TP, true), m(alice.publicKey, false, true), m(tDst, true), m(t22, false), m(TV, true), m(tp, false)];
    await attempt("T1.withdraw", "Token-2022 Dex: withdraw $2 of $5 through the T22 program", "OK", [wd(tk(TOKEN_2022_PROGRAM_ID), amt(2n * E6))], [alice]);
    await rej("T2.classic-tp", "Token-2022 Dex: classic token program named", "Custom:120", tk(TOKEN_PROGRAM_ID), amt(E6), [alice], TP);
    const c = await conservation(conn, P, TD);
    row("T3.V", c.ok && c.spl === c.V && c.V === 3n * E6 && (await balOf(tDst)) === 2n * E6, "T22 Dex V == SPL == C == 3, alice's T22 account +2", "3 / 2", `${c.line.replace(/@slot \d+ /, "")}; dest ${U(await balOf(tDst))}`);
  } catch (e) { row("T.setup", false, "Token-2022 bed", "built", String((e as Error).message).slice(0, 200)); }

  say(`DONE ${LABEL}: ${pass} pass, ${fail} fail; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { say(`ABORT ${LABEL}: ${L.maskSecrets(String(e?.stack ?? e))}`); save(); process.exit(2); });
