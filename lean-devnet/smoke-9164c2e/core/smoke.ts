/** DEVNET ONLY. Smoke of percolator-lean 61e4f58 (P36 H1: Core Op 14 StartWindDown + Op 22 SetPortfolioMatcher ported onto
 *  the VerifiedHandler DSL; percolator.so 5fcad54f…, strict-certified in /home/ubuntu/build-tree/bc2a0c6) against the
 *  round-16 core bytes (frozen-85709e4, a79323f1…) as the CONTROL. The SAME script runs on each core id:
 *    S1  fresh test mint / Dex / market (oracle authority = a keypair of this script, maxStaleness short) / 2 portfolios
 *    J   deposit -> oracle -> bilateral trade -> oracle moves -> withdraw
 *    M   Op 22 vectors (bind / rebind / clear by the owner, stranger, unsigned owner, read-only pfl, aliases, wrong
 *        accounts, oversized zero program-owned account, extra trailing account) with a byte-level frame diff, and a
 *        functional check that TradeWithMatcher reads the bound key (CPI reaches the matcher program only when bound)
 *    W   Op 14 vectors (fresh oracle, read-only, wrong account kinds, oversized zero account, no accounts) then the stale
 *        transition by a stranger (frame: exactly the status byte), second call, then ClearDeadLeg x2 -> Resolve ->
 *        ClaimResolved -> withdraw all -> CloseAccount portfolios -> CloseAccount market
 *    V   after every step: Dex V == SPL == C + I + R + Rew + B, Dex.totalCapital == sum of our portfolios' capital,
 *        and the token total (funder + alice + bob + Dex vault) == minted
 *  Env: SMOKE_LABEL (new | ctl), SMOKE_CORE (program id), SMOKE_SHA (expected code sha256), SMOKE_FUNDER (key file; never
 *  ~/.config/solana/id.json), SMOKE_OUT (dir), SOLANA_RPC_URL (devnet). */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, LAMPORTS_PER_SOL, type AccountMeta } from "@solana/web3.js";
import { createMint, getOrCreateAssociatedTokenAccount, mintTo, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../../src/lean/index.js";
import { loadKp, makeConn, sendTx, sendNoPreflight, acct, conservation, programCodeHash, sleep, U } from "../../../scripts/_lean-lib.js";

const LABEL = process.env.SMOKE_LABEL!, P = new PublicKey(process.env.SMOKE_CORE!), SHA = process.env.SMOKE_SHA!, FUNDER = process.env.SMOKE_FUNDER!, OUT = process.env.SMOKE_OUT!;
if (!LABEL || !SHA || !FUNDER || !OUT) throw new Error("SMOKE_LABEL / SMOKE_CORE / SMOKE_SHA / SMOKE_FUNDER / SMOKE_OUT required");
if (/\/\.config\/solana\/id\.json$/.test(FUNDER)) throw new Error("refusing ~/.config/solana/id.json (the mainnet funder)");
const funder = loadKp(FUNDER), O = funder.publicKey;
if (O.toBase58().startsWith("A3Mu2nQd")) throw new Error("refusing the mainnet funder key");
const conn = makeConn(process.env.SOLANA_RPC_URL!);
const MEMO1 = new PublicKey("Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo");
const E6 = 1_000_000n, MAX_STALE = 40n, MINTED = 10_000n * E6;
const ROWS = `${OUT}/rows-${LABEL}.json`;
const rows: any[] = [];
const save = () => fs.writeFileSync(ROWS, JSON.stringify(rows, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n");
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${L.maskSecrets(l)}`);
let pass = 0, fail = 0;
function row(id: string, ok: boolean, what: string, expect: string, actual: string, sig?: string, extra?: any) {
  ok ? pass++ : fail++; rows.push({ id, ok, what, expect, actual, sig: sig ?? null, ...(extra ?? {}) }); save();
  say(`${ok ? "PASS" : "FAIL"} ${id}: ${what} | expect ${expect} | actual ${actual}${sig ? ` | ${sig}` : ""}`);
}
function info(id: string, what: string, sig?: string) { rows.push({ id, ok: null, what, sig: sig ?? null }); save(); say(`info ${id}: ${what}${sig ? ` | ${sig}` : ""}`); }

/** InstructionError of instruction `ixIndex` (0 = ComputeBudget, 1 = the first of ours): "OK" | "Custom:<n>" | "<BuiltinName>" */
function outcome(err: string | null): { tag: string; ix: number | null } {
  if (!err) return { tag: "OK", ix: null };
  const e = JSON.parse(err); const ie = e?.InstructionError;
  if (!ie) return { tag: err, ix: null };
  const v = ie[1];
  return { tag: typeof v === "string" ? v : "Custom" in v ? `Custom:${v.Custom}` : JSON.stringify(v), ix: ie[0] };
}
const name = (t: string) => (t === "*" ? "(any; compared new vs ctl)" : t === "!OK" ? "(any failure; compared new vs ctl)" : t.startsWith("Custom:") ? `${t} ${L.leanErrorName(Number(t.slice(7)))}` : t);
async function logsOf(sig: string): Promise<string[]> {
  for (let i = 0; i < 20; i++) { const t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null); if (t?.meta) return t.meta.logMessages ?? []; await sleep(700); }
  return [];
}
/** send WITHOUT preflight; expect "OK" | "Custom:n" | builtin name | string[] (any of) */
async function attempt(id: string, what: string, expect: string | string[], ixs: TransactionInstruction[], signers: Keypair[] = [], payer: Keypair = funder, extra?: (r: { tag: string; sig: string }) => Promise<any>) {
  await L.assertCluster(conn, "devnet");
  const r = await sendNoPreflight(conn, payer, ixs, signers, 600_000);
  const o = outcome(r.err), exp = Array.isArray(expect) ? expect : [expect];
  const x = extra ? await extra({ tag: o.tag, sig: r.sig }) : undefined;
  const okv = exp.includes(o.tag) || exp.includes("*") || (exp.includes("!OK") && o.tag !== "OK");
  row(id, okv, what, exp.map(name).join(" | "), `${name(o.tag)}${o.ix !== null ? ` (ix#${o.ix})` : ""}`, r.sig, { tag: o.tag, ...(x ?? {}) });
  return { ...r, tag: o.tag };
}
const raw = (keys: AccountMeta[], data: number[]) => new TransactionInstruction({ programId: P, keys, data: Buffer.from(data) });
const m = (k: PublicKey, w: boolean, s = false): AccountMeta => ({ pubkey: k, isWritable: w, isSigner: s });
function diff(a: Buffer | null, b: Buffer | null): string {
  if (!a || !b) return `${a ? a.length : "none"} -> ${b ? b.length : "none"}`;
  if (a.length !== b.length) return `len ${a.length} -> ${b.length}`;
  const rs: [number, number][] = [];
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { const l = rs[rs.length - 1]; if (l && l[1] === i - 1) l[1] = i; else rs.push([i, i]); }
  return rs.length ? rs.map(([x, y]) => (x === y ? `${x}` : `${x}..${y}`)).join(",") : "none";
}
const same = (a: Buffer | null, b: Buffer | null) => !!a && !!b && a.equals(b);
const bal = async (k: PublicKey) => BigInt((await conn.getTokenAccountBalance(k, "confirmed").catch(() => ({ value: { amount: "0" } }))).value.amount);

(async () => {
  await L.assertCluster(conn, "devnet");
  fs.mkdirSync(OUT, { recursive: true });
  say(`SMOKE ${LABEL}: core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  const ph = await programCodeHash(conn, P, Number(process.env.SMOKE_LEN));
  row("S0.code", ph?.sha256 === SHA && !!ph?.restZero && ph?.authority === O.toBase58(), "on-chain code sha256 == the local ELF, rest zero, upgrade authority = the smoke funder", SHA.slice(0, 16), `${ph?.sha256?.slice(0, 16)} restZero=${ph?.restZero} auth=${ph?.authority}`);

  // ------------------------------------------------------------------ S1 bed
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const fTok = (await getOrCreateAssociatedTokenAccount(conn, funder, mint, O, false, "confirmed")).address;
  await mintTo(conn, funder, mint, fTok, funder, MINTED, [], { commitment: "confirmed" });
  const dexKp = Keypair.generate(), DEX = dexKp.publicKey, VA: L.VaultAccounts = { dex: DEX, mint, vault: L.deriveDexVault(P, DEX)[0] };
  const s1 = await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: DEX, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }), L.initDex(P, { dex: DEX, admin: O, mint, decimals: 6 })], [dexKp]);
  info("S1.dex", `InitDex ${DEX.toBase58()} (test mint ${mint.toBase58()}, ${U(MINTED)} minted to the funder)`, s1);
  const oracle = Keypair.generate(), mkKp = Keypair.generate(), MK = mkKp.publicKey;
  const params: L.MarketParams = { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 0n, maxMoveBps: 20n, maxOi: 1_000_000n * E6, maxStaleness: MAX_STALE, minMm: E6 };
  const s2 = await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: MK, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
    L.createMarket(P, { dex: DEX, market: MK, mint, oracleAuth: oracle.publicKey, params })], [mkKp]);
  info("S1.market", `CreateMarket ${MK.toBase58()} (oracleAuth keypair ${oracle.publicKey.toBase58()}, IM 500 / MM 250, maxMove 20, maxStaleness ${MAX_STALE} slots, fee 0, no insurance/buffer auth)`, s2);
  const alice = Keypair.generate(), bob = Keypair.generate(), stranger = Keypair.generate();
  const aPk = Keypair.generate(), bPk = Keypair.generate(), A = aPk.publicKey, B = bPk.publicKey;
  const aTok = getAssociatedTokenAddressSync(mint, alice.publicKey), bTok = getAssociatedTokenAddressSync(mint, bob.publicKey);
  for (const [nm, kp, pk, tok] of [["alice", alice, aPk, aTok], ["bob", bob, bPk, bTok]] as const) {
    const s = await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: pk.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
      L.initPortfolio(P, { dex: DEX, portfolio: pk.publicKey, owner: kp.publicKey }), createAssociatedTokenAccountIdempotentInstruction(O, tok, kp.publicKey, mint),
      L.depositCollateral(P, VA, { portfolio: pk.publicKey, depositor: O, sourceToken: fTok, amount: 1000n * E6 })], [pk, kp]);
    info(`S1.${nm}`, `InitPortfolio ${pk.publicKey.toBase58()} (owner ${kp.publicKey.toBase58()}) + DepositCollateral $1000`, s);
  }
  await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: stranger.publicKey, lamports: 20_000_000 })]);
  info("S1.stranger", `stranger ${stranger.publicKey.toBase58()} (owns nothing; 0.02 SOL for fees)`);
  // wrong-kind accounts: oversized zeroed program-owned (Market.size+8, Portfolio.size+8), exact-size zeroed portfolio-sized
  const mk = async (space: number, owner: PublicKey) => { const k = Keypair.generate(); await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(space), space, programId: owner })], [k]); return k.publicKey; };
  const BIG_MKT = await mk(L.MARKET_SIZE + 8, P), BIG_PFL = await mk(L.PORTFOLIO_SIZE + 8, P), ZERO_PFL = await mk(L.PORTFOLIO_SIZE, P);
  const MEMO_CTX = await mk(64, MEMO1), MEMO_CTX2 = await mk(64, MEMO1);
  info("S1.aux", `zeroed program-owned: ${BIG_MKT.toBase58()} (${L.MARKET_SIZE + 8} B), ${BIG_PFL.toBase58()} (${L.PORTFOLIO_SIZE + 8} B), ${ZERO_PFL.toBase58()} (${L.PORTFOLIO_SIZE} B); Memo-v1-owned 64 B ctx ${MEMO_CTX.toBase58()} / ${MEMO_CTX2.toBase58()}`);
  fs.writeFileSync(`${OUT}/bed-${LABEL}.json`, JSON.stringify({ core: P.toBase58(), dex: DEX.toBase58(), mint: mint.toBase58(), market: MK.toBase58(), oracle: oracle.publicKey.toBase58(), alice: { owner: alice.publicKey.toBase58(), portfolio: A.toBase58() }, bob: { owner: bob.publicKey.toBase58(), portfolio: B.toBase58() }, stranger: stranger.publicKey.toBase58(), aux: { BIG_MKT: BIG_MKT.toBase58(), BIG_PFL: BIG_PFL.toBase58(), ZERO_PFL: ZERO_PFL.toBase58(), MEMO_CTX: MEMO_CTX.toBase58(), MEMO_CTX2: MEMO_CTX2.toBase58() } }, null, 1) + "\n");

  const pfl = async (k: PublicKey) => L.parsePortfolio((await acct(conn, k))!);
  const mkt = async () => L.parseMarket((await acct(conn, MK))!);
  async function books(id: string) {
    const c = await conservation(conn, P, DEX);
    const caps: bigint[] = [];
    for (const k of [A, B]) { const b = await acct(conn, k); const p = b && b.readUInt32LE(0) === L.MAGIC.PORTFOLIO ? L.parsePortfolio(b) : null; caps.push(p ? p.capital + p.totalLockedMm : 0n); }
    const dex = L.parseDex((await acct(conn, DEX))!);
    const toks = [await bal(fTok), await bal(aTok), await bal(bTok), await bal(VA.vault)], tot = toks.reduce((x, y) => x + y, 0n);
    const ok = c.ok && c.spl === c.V && dex.totalCapital === caps[0] + caps[1] && tot === MINTED;
    row(`${id}.V`, ok, "V == SPL == C+I+R+Rew+B; Dex.totalCapital == alice + bob (capital + lockedMm); funder + alice + bob + vault tokens == minted", "all equal",
      `${c.line}; capital+lockedMm ${U(caps[0])} + ${U(caps[1])} vs C ${U(dex.totalCapital)}; tokens f ${U(toks[0])} a ${U(toks[1])} b ${U(toks[2])} vault ${U(toks[3])} = ${U(tot)}`);
  }
  async function fresh(price?: bigint) {
    for (let i = 0; i < 12; i++) {
      const cur = (await mkt()).markPrice, px = price ?? cur;
      const r = await sendNoPreflight(conn, funder, [L.updateOracle(P, { market: MK, oracleAuth: oracle.publicKey, price: px })], [oracle]);
      if (r.ok) return r.sig;
      const t = outcome(r.err).tag; if (t !== "Custom:104" && t !== "Custom:126") throw new Error(`updateOracle ${px}: ${name(t)} ${r.sig}`);
      await sleep(500);
    }
    throw new Error("updateOracle never landed");
  }
  await books("S1");

  // ------------------------------------------------------------------ J1-J2 oracle update + trade
  const so = await fresh(100_100_000n);
  row("J1.oracle", (await mkt()).markPrice === 100_100_000n, "UpdateOracle 100.00 -> 100.10 (oracle keypair)", "mark 100.100000", `mark ${U((await mkt()).markPrice)}`, so);
  await fresh();
  const QTY = 2n * E6;
  await attempt("J2.trade-open", "Trade OPEN 2 units: alice long / bob short at mark (both owners sign)", "OK",
    [L.trade(P, { dex: DEX, market: MK, longPortfolio: A, longOwner: alice.publicKey, shortPortfolio: B, shortOwner: bob.publicKey, mode: L.TRADE_MODE.OPEN, qty: QTY })], [alice, bob]);
  { const mm = await mkt(), a = await pfl(A), b = await pfl(B);
    const al = a.legs.find((l) => l.market.equals(MK)), bl = b.legs.find((l) => l.market.equals(MK));
    row("J2.state", mm.oiLong === QTY && mm.oiShort === QTY && al?.side === L.SIDE.LONG && bl?.side === L.SIDE.SHORT && mm.activeLegs === 2n, "OI 2/2, alice LONG, bob SHORT, activeLegs 2", "oi 2.000000/2.000000 long/short 2", `oi ${U(mm.oiLong)}/${U(mm.oiShort)} ${al?.sideName}/${bl?.sideName} ${mm.activeLegs}`); }
  await books("J2");
  await attempt("J2.trade-stranger", "Trade OPEN with a stranger signing as alice's owner (regression)", "Custom:111",
    [raw([m(DEX, true), m(MK, true), m(A, true), m(stranger.publicKey, false, true), m(B, true), m(bob.publicKey, false, true)], [11, 0, ...Buffer.from(new BigUint64Array([QTY]).buffer), 0, 0, 0, 0, 0, 0, 0, 0])], [stranger, bob]);

  // ------------------------------------------------------------------ M  Op 22 SetPortfolioMatcher
  const K1 = Keypair.generate().publicKey, K2 = Keypair.generate().publicKey, MCO = L.PflOff.matcherCtx;
  const op22 = async (id: string, what: string, expect: string | string[], keys: AccountMeta[], signers: Keypair[], pk: PublicKey, want?: Buffer | "same") => {
    const before = await acct(conn, pk);
    const r = await attempt(id, what, expect, [raw(keys, [22])], signers, funder);
    const after = await acct(conn, pk), d = diff(before, after);
    if (want === "same") row(`${id}.frame`, same(before, after), "portfolio bytes unchanged", "diff none", `diff ${d}`);
    else if (want) {
      const rest = (b: Buffer) => Buffer.concat([b.subarray(0, MCO), b.subarray(MCO + 32)]);
      const ok = !!after && after.subarray(MCO, MCO + 32).equals(want) && rest(before!).equals(rest(after));
      row(`${id}.frame`, ok, `matcherCtx (bytes ${MCO}..${MCO + 31}) == ${new PublicKey(want).toBase58().slice(0, 8)}…, every other byte unchanged`, "only matcherCtx", `diff ${d}; matcherCtx ${after ? new PublicKey(after.subarray(MCO, MCO + 32)).toBase58() : "?"}`);
    }
    return r;
  };
  const ZERO = Buffer.alloc(32);
  await op22("M1.bind", "Op 22 bind (owner signs, ctx K1) on alice's portfolio with an open leg", "OK", [m(A, true), m(alice.publicKey, false, true), m(K1, false)], [alice], A, K1.toBuffer());
  await op22("M2.rebind", "Op 22 rebind to K2 (owner)", "OK", [m(A, true), m(alice.publicKey, false, true), m(K2, false)], [alice], A, K2.toBuffer());
  await op22("M3.clear", "Op 22 clear (2 accounts, owner)", "OK", [m(A, true), m(alice.publicKey, false, true)], [alice], A, ZERO);
  await op22("M3b.clear-again", "Op 22 clear when already clear (idempotent)", "OK", [m(A, true), m(alice.publicKey, false, true)], [alice], A, ZERO);
  await op22("M4.bind-stranger", "Op 22 bind with a stranger signing as owner", "Custom:111", [m(A, true), m(stranger.publicKey, false, true), m(K1, false)], [stranger], A, "same");
  await op22("M5.clear-stranger", "Op 22 clear with a stranger signing as owner", "Custom:111", [m(A, true), m(stranger.publicKey, false, true)], [stranger], A, "same");
  await op22("M6.bind-owner-unsigned", "Op 22 bind: the owner key present but NOT signing (funder pays)", "MissingRequiredSignature", [m(A, true), m(alice.publicKey, false, false), m(K1, false)], [], A, "same");
  await op22("M6b.clear-owner-unsigned", "Op 22 clear: owner not signing", "MissingRequiredSignature", [m(A, true), m(alice.publicKey, false, false)], [], A, "same");
  await op22("M7.readonly-pfl", "Op 22 bind with the portfolio meta READ-ONLY (owner signs)", "InvalidAccountData", [m(A, false), m(alice.publicKey, false, true), m(K1, false)], [alice], A, "same");
  await op22("M8.readonly-and-unsigned", "Op 22 bind: read-only portfolio AND unsigned owner (check order)", ["MissingRequiredSignature", "InvalidAccountData"], [m(A, false), m(alice.publicKey, false, false), m(K1, false)], [], A, "same");
  await op22("M9.ctx-alias-pfl", "Op 22 bind with matcherCtx == the portfolio itself", "Custom:109", [m(A, true), m(alice.publicKey, false, true), m(A, true)], [alice], A, "same");
  await op22("M10.ctx-alias-owner", "Op 22 bind with matcherCtx == the owner key", "Custom:109", [m(A, true), m(alice.publicKey, false, true), m(alice.publicKey, false, true)], [alice], A, "same");
  await op22("M11.pfl-is-token-acct", "Op 22 with an SPL token account as the portfolio", "IllegalOwner", [m(fTok, true), m(O, false, true), m(K1, false)], [], fTok, "same");
  await op22("M12.pfl-is-market", "Op 22 with the Market (464 B, program-owned) as the portfolio", "InvalidAccountData", [m(MK, true), m(O, false, true), m(K1, false)], [], MK, "same");
  await op22("M13.pfl-zero-exact", "Op 22 with a zeroed program-owned 976 B account", "Custom:100", [m(ZERO_PFL, true), m(O, false, true), m(K1, false)], [], ZERO_PFL, "same");
  await op22("M14.pfl-zero-oversized", "Op 22 with a zeroed program-owned 984 B account (oversized)", ["InvalidAccountData", "Custom:100"], [m(BIG_PFL, true), m(O, false, true), m(K1, false)], [], BIG_PFL, "same");
  await op22("M15.one-account", "Op 22 with only the portfolio", "NotEnoughAccountKeys", [m(A, true)], [], A, "same");
  await op22("M16.extra-trailing", "Op 22 with 4 accounts [pfl, owner, K1, K2]: binds the 3rd", "OK", [m(A, true), m(alice.publicKey, false, true), m(K1, false), m(K2, false)], [alice], A, K1.toBuffer());
  await op22("M16b.clear", "Op 22 clear (owner)", "OK", [m(A, true), m(alice.publicKey, false, true)], [alice], A, ZERO);
  // functional: TradeWithMatcher reads the bound key (bob takes against alice as LP; matcher program = Memo v1)
  const twm = (ctx: PublicKey) => L.tradeWithMatcher(P, { dex: DEX, takerPortfolio: B, taker: bob.publicKey, lpPortfolio: A, matcherProgram: MEMO1, matcherCtx: ctx, legs: [{ market: MK, mode: L.TRADE_MODE.NETTED, takerIsLong: true, maxQty: E6 }] });
  const cpi = async (r: { sig: string }) => { const lg = await logsOf(r.sig); return { reachedMatcher: lg.some((l) => l.startsWith(`Program ${MEMO1.toBase58()} invoke`)), logTail: lg.slice(-4) }; };
  await fresh();
  const t0 = await attempt("M17.twm-unbound", "TradeWithMatcher against alice while UNBOUND", "Custom:131", [twm(MEMO_CTX)], [bob], funder, cpi);
  row("M17.cpi", rows[rows.length - 1].reachedMatcher === false, "the matcher program is NOT invoked", "no CPI", `reachedMatcher=${rows[rows.length - 1].reachedMatcher}`, t0.sig);
  await op22("M18.bind-memo-ctx", "Op 22 bind alice -> Memo-owned ctx", "OK", [m(A, true), m(alice.publicKey, false, true), m(MEMO_CTX, false)], [alice], A, MEMO_CTX.toBuffer());
  await fresh();
  const t1 = await attempt("M19.twm-wrong-ctx", "TradeWithMatcher with a DIFFERENT (unbound) Memo-owned ctx", "Custom:131", [twm(MEMO_CTX2)], [bob], funder, cpi);
  row("M19.cpi", rows[rows.length - 1].reachedMatcher === false, "the matcher program is NOT invoked", "no CPI", `reachedMatcher=${rows[rows.length - 1].reachedMatcher}`, t1.sig);
  const t2 = await attempt("M20.twm-bound-ctx", "TradeWithMatcher with the BOUND ctx: core passes its pin and CPIs the matcher (Memo cannot quote, so the trade still fails)", "*", [twm(MEMO_CTX)], [bob], funder, cpi);
  row("M20.cpi", rows[rows.length - 1].reachedMatcher === true, "the matcher program IS invoked (core read the bound key)", "CPI to Memo1", `reachedMatcher=${rows[rows.length - 1].reachedMatcher}; ${name(t2.tag)}; tail ${JSON.stringify(rows[rows.length - 1].logTail).slice(0, 400)}`, t2.sig);
  await op22("M21.clear", "Op 22 clear (owner)", "OK", [m(A, true), m(alice.publicKey, false, true)], [alice], A, ZERO);
  const t3 = await attempt("M22.twm-after-clear", "TradeWithMatcher with the formerly bound ctx after the clear", "Custom:131", [twm(MEMO_CTX)], [bob], funder, cpi);
  row("M22.cpi", rows[rows.length - 1].reachedMatcher === false, "the matcher program is NOT invoked", "no CPI", `reachedMatcher=${rows[rows.length - 1].reachedMatcher}`, t3.sig);
  await books("M");

  // ------------------------------------------------------------------ J3 oracle moves + withdraw
  for (const px of [100_250_000n, 100_400_000n, 100_550_000n]) await fresh(px);
  row("J3.oracle", (await mkt()).markPrice === 100_550_000n, "three clamp-legal oracle steps up (alice's long gains)", "mark 100.550000", `mark ${U((await mkt()).markPrice)}`);
  const a0 = await bal(aTok), v0 = await bal(VA.vault), c0 = (await pfl(A)).capital;
  await fresh();
  await attempt("J4.withdraw", "alice withdraws $100 (RefreshLeg of her open leg in the same tx)", "OK",
    (await L.withLegRefresh(conn, [L.withdrawCollateral(P, VA, { portfolio: A, owner: alice.publicKey, destToken: aTok, amount: 100n * E6 })], { percolator: P })).instructions, [alice]);
  { const a1 = await bal(aTok), v1 = await bal(VA.vault), c1 = (await pfl(A)).capital;
    row("J4.amounts", a1 - a0 === 100n * E6 && v0 - v1 === 100n * E6, "alice ATA +100, Dex vault -100 (capital delta shown; the refresh may settle pnl)", "+100 / -100", `ATA +${U(a1 - a0)} vault -${U(v0 - v1)} capital -${U(c0 - c1)} (capital ${U(c1)})`); }
  await books("J4");
  await fresh();
  await attempt("J4b.withdraw-stranger", "a stranger withdraws from alice's portfolio (regression)", "Custom:111",
    (await L.withLegRefresh(conn, [L.withdrawCollateral(P, VA, { portfolio: A, owner: stranger.publicKey, destToken: aTok, amount: E6 })], { percolator: P })).instructions, [stranger]);
  await fresh();
  await attempt("J4c.withdraw-all-open", "bob withdraws ALL capital with his short open (regression: margin)", "!OK",
    (await L.withLegRefresh(conn, [L.withdrawCollateral(P, VA, { portfolio: B, owner: bob.publicKey, destToken: bTok, amount: (await pfl(B)).capital })], { percolator: P })).instructions, [bob]);
  await attempt("J4d.withdraw-unrefreshed", "bob withdraws $1 WITHOUT the refresh / trailing market (regression: 122)", "Custom:122",
    [L.withdrawCollateral(P, VA, { portfolio: B, owner: bob.publicKey, destToken: bTok, amount: E6 })], [bob]);

  // ------------------------------------------------------------------ W  Op 14 StartWindDown
  const sw = (keys: AccountMeta[]) => raw(keys, [14]);
  const op14 = async (id: string, what: string, expect: string | string[], keys: AccountMeta[], watch: PublicKey, payer = stranger) => {
    const before = await acct(conn, watch); const r = await attempt(id, what, expect, [sw(keys)], [], payer); const after = await acct(conn, watch);
    if (r.tag !== "OK") row(`${id}.frame`, same(before, after), "account unchanged", "diff none", `diff ${diff(before, after)}`);
    return { r, before, after };
  };
  await fresh();
  await op14("W1.fresh", `Op 14 while the oracle is fresh (stranger pays; age <= ${MAX_STALE})`, "Custom:105", [m(MK, true)], MK);
  await op14("W2.readonly", "Op 14 with the market meta READ-ONLY", "InvalidAccountData", [m(MK, false)], MK);
  await op14("W3.portfolio-as-market", "Op 14 on a Portfolio (976 B, program-owned, PFLO magic)", ["InvalidAccountData", "Custom:100"], [m(A, true)], A);
  await op14("W4.dex-as-market", "Op 14 on the Dex (136 B, undersized)", "InvalidAccountData", [m(DEX, true)], DEX);
  await op14("W5.token-acct", "Op 14 on an SPL token account", "IllegalOwner", [m(fTok, true)], fTok);
  await op14("W6.zero-oversized", "Op 14 on a zeroed program-owned 472 B account (oversized)", ["InvalidAccountData", "Custom:100"], [m(BIG_MKT, true)], BIG_MKT);
  await op14("W7.no-accounts", "Op 14 with no accounts", "NotEnoughAccountKeys", [], MK);
  // wait for staleness, then the transition
  let mm = await mkt();
  say(`waiting for oracle age > ${MAX_STALE} (last ${mm.lastOracleSlot})`);
  while (BigInt(await conn.getSlot("confirmed")) - mm.lastOracleSlot <= MAX_STALE + 2n) await sleep(1500);
  const w8 = await op14("W8.start", `Op 14 by a STRANGER once age > ${MAX_STALE} (permissionless)`, "OK", [m(MK, true)], MK);
  { const st = w8.after ? L.parseMarket(w8.after).status : -1, d = diff(w8.before, w8.after);
    row("W8.frame", st === 1 && d === "4" && w8.after!.readUInt32LE(0) === L.MAGIC.MARKET, "status ACTIVE -> WINDDOWN; ONLY byte 4 changes; magic intact", "status 1, diff 4", `status ${st}, diff ${d}, magic 0x${w8.after?.readUInt32LE(0).toString(16)}`); }
  await op14("W9.again", "Op 14 a second time (WINDDOWN)", "Custom:101", [m(MK, true)], MK);
  await attempt("W10.oracle-in-winddown", "UpdateOracle in WINDDOWN (regression)", ["Custom:101"], [L.updateOracle(P, { market: MK, oracleAuth: oracle.publicKey, price: 100_550_000n })], [oracle]);
  await attempt("W11.open-in-winddown", "Trade OPEN in WINDDOWN (regression)", "!OK",
    [L.refreshLeg(P, { dex: DEX, market: MK, portfolio: A }), L.refreshLeg(P, { dex: DEX, market: MK, portfolio: B }), L.trade(P, { dex: DEX, market: MK, longPortfolio: A, longOwner: alice.publicKey, shortPortfolio: B, shortOwner: bob.publicKey, mode: L.TRADE_MODE.OPEN, qty: E6 })], [alice, bob]);
  await books("W");

  // ------------------------------------------------------------------ R  drain -> resolve -> claim -> withdraw -> close
  await attempt("R0.resolve-early", "ResolveMarket with OI open (regression)", "!OK", [L.resolveMarket(P, { dex: DEX, market: MK })], [], stranger);
  for (const [nm, k] of [["alice", A], ["bob", B]] as const) {
    await attempt(`R1.clear-${nm}`, `ClearDeadLeg of ${nm}'s leg by a stranger (WINDDOWN settles at the frozen mark)`, "OK", [L.clearDeadLeg(P, { dex: DEX, market: MK, portfolio: k })], [], stranger);
    const p = await pfl(k), l = p.legs.find((x) => x.market.equals(MK));
    info(`R1.${nm}.state`, `${nm}: capital ${U(p.capital)}, leg ${l ? `${l.sideName} raw ${l.rawBasis} posPnl ${l.posPnl} lockedMm ${l.lockedMm}` : "none"}`);
  }
  await books("R1");
  mm = await mkt();
  row("R1.market", mm.oiLong === 0n && mm.oiShort === 0n && mm.rawBasisLong === 0n && mm.rawBasisShort === 0n && mm.activeLegs === 0n, "OI, raw basis, activeLegs all 0", "0", `oi ${mm.oiLong}/${mm.oiShort} raw ${mm.rawBasisLong}/${mm.rawBasisShort} active ${mm.activeLegs}`);
  await attempt("R2.resolve", "ResolveMarket (stranger)", "OK", [L.resolveMarket(P, { dex: DEX, market: MK })], [], stranger);
  mm = await mkt();
  row("R2.state", mm.status === 2, "status RESOLVED", "2", `${mm.status} resolved ${mm.resolvedNum}/${mm.resolvedDen}`);
  await op14("R3.start-after-resolve", "Op 14 on a RESOLVED market", "Custom:101", [m(MK, true)], MK);
  await books("R2");
  for (const [nm, k] of [["alice", A], ["bob", B]] as const) {
    const p0 = await pfl(k), l0 = p0.legs.find((x) => x.market.equals(MK));
    const exp = l0 ? "OK" : "Custom:125";
    await attempt(`R4.claim-${nm}`, `ClaimResolved for ${nm} (stranger; leg ${l0 ? `posPnl ${l0.posPnl}` : "none"})`, exp, [L.claimResolved(P, { dex: DEX, market: MK, portfolio: k })], [], stranger);
    const p1 = await pfl(k);
    info(`R4.${nm}.state`, `${nm}: capital ${U(p0.capital)} -> ${U(p1.capital)}, legs ${p1.legs.length}`);
  }
  await books("R4");
  for (const [nm, kp, k, tok] of [["alice", alice, A, aTok], ["bob", bob, B, bTok]] as const) {
    const cap = (await pfl(k)).capital, t0 = await bal(tok);
    await attempt(`R5.close-nonempty-${nm}`, `CloseAccount of ${nm}'s portfolio with capital (regression)`, "Custom:119", [L.closeAccount(P, { account: k, authority: kp.publicKey, destination: kp.publicKey })], [kp]);
    await attempt(`R5.withdraw-${nm}`, `${nm} withdraws all capital $${U(cap)}`, "OK", [L.withdrawCollateral(P, VA, { portfolio: k, owner: kp.publicKey, destToken: tok, amount: cap })], [kp]);
    row(`R5.${nm}.amount`, (await bal(tok)) - t0 === cap && (await pfl(k)).capital === 0n, `${nm} ATA + capital, portfolio capital 0`, `+${U(cap)}`, `+${U((await bal(tok)) - t0)}`);
    await attempt(`R6.close-stranger-${nm}`, `CloseAccount of ${nm}'s empty portfolio signed by a stranger`, "Custom:111", [L.closeAccount(P, { account: k, authority: stranger.publicKey, destination: stranger.publicKey })], [stranger]);
    const lam0 = await conn.getBalance(kp.publicKey, "confirmed"), rent = (await conn.getAccountInfo(k, "confirmed"))!.lamports;
    await attempt(`R6.close-${nm}`, `CloseAccount of ${nm}'s empty portfolio (owner; rent to owner)`, "OK", [L.closeAccount(P, { account: k, authority: kp.publicKey, destination: kp.publicKey })], [kp]);
    const ai = await conn.getAccountInfo(k, "confirmed");
    row(`R6.${nm}.rent`, (await conn.getBalance(kp.publicKey, "confirmed")) - lam0 === rent && (!ai || ai.lamports === 0), `${nm}'s portfolio rent (${rent} lamports) -> owner; account gone`, `+${rent}`, `+${(await conn.getBalance(kp.publicKey, "confirmed")) - lam0}, account ${ai ? `${ai.lamports} lamports` : "deleted"}`);
  }
  await books("R6");
  { const dx = L.parseDex((await acct(conn, DEX))!), mk2 = await mkt();
    info("R7.pre", `Dex V ${U(dx.vaultBalance)} C ${U(dx.totalCapital)} I ${U(dx.totalInsurance)} R ${U(dx.totalResidual)} Rew ${U(dx.totalRewards)} B ${U(dx.totalBuffer)}; market ins ${U(mk2.insurance)} buf ${U(mk2.buffer)} rewardAccrued ${U(mk2.rewardAccrued)} realized ${U((mk2 as any).realizedPool ?? 0n)} totalPosPnl ${(mk2 as any).totalPosPnl ?? "?"}`); }
  const fl0 = await conn.getBalance(O, "confirmed"), mrent = (await conn.getAccountInfo(MK, "confirmed"))!.lamports;
  await attempt("R7.close-market", "CloseAccount of the drained RESOLVED market by a stranger (rent -> funder)", "OK", [L.closeAccount(P, { account: MK, authority: stranger.publicKey, destination: O })], [stranger], stranger);
  row("R7.rent", (await conn.getBalance(O, "confirmed")) - fl0 === mrent, "market rent -> destination (funder)", `+${mrent}`, `+${(await conn.getBalance(O, "confirmed")) - fl0}`);
  await books("R7");
  // return the stranger's SOL
  const sl = await conn.getBalance(stranger.publicKey, "confirmed");
  if (sl > 5000) await sendTx(conn, stranger, [SystemProgram.transfer({ fromPubkey: stranger.publicKey, toPubkey: O, lamports: sl - 5000 })]).catch(() => undefined);
  for (const kp of [alice, bob]) { const l = await conn.getBalance(kp.publicKey, "confirmed"); if (l > 5000) await sendTx(conn, kp, [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: O, lamports: l - 5000 })]).catch(() => undefined); }
  say(`DONE ${LABEL}: ${pass} pass, ${fail} fail; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { say(`ABORT ${LABEL}: ${L.maskSecrets(String(e?.stack ?? e))}`); save(); process.exit(2); });
