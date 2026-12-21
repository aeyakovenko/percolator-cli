/** DEVNET ONLY. percolator-lean a8aa05c: Core Ops 6 DepositCollateral, 8 DepositInsurance, 24 DepositBuffer now compile
 *  from the VerifiedCpiHandler2 DSL (Impl/Cash.lean). The SAME vectors run on the new core and on the CONTROL core
 *  (61e4f58, 5fcad54f…, hand-written VaultOps handlers). Per op:
 *    success by the token-account OWNER and by a DELEGATE inside its allowance, with exact books: the state bucket word,
 *      the Dex bucket word and Dex.vaultBalance each + amount, NOTHING else in the Dex / state account bytes, source
 *      token -amount, SPL vault +amount, delegate allowance -amount
 *    rejects: zero amount, short data, unsigned depositor, delegate over its allowance, source balance short, wrong vault,
 *      wrong mint, wrong token program (System / Token-2022 id on a classic Dex), read-only dex / state / src / vault,
 *      src == vault, wrong state kind, state of another Dex, and (8 / 24) RESOLVED market; WINDDOWN accepted
 *    a Token-2022 Dex (if InitDex takes a T22 mint): deposits through the T22 program
 *    V after every step: Dex V == SPL == C+I+R+Rew+B, sum of every token account of the mint == minted
 *  Env as smoke.ts (SMOKE_LABEL, SMOKE_CORE, SMOKE_FUNDER, SMOKE_OUT, SOLANA_RPC_URL). */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, LAMPORTS_PER_SOL, type AccountMeta } from "@solana/web3.js";
import { createMint, createAccount, mintTo, approve, getAccount, getOrCreateAssociatedTokenAccount, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../../src/lean/index.js";
import { loadKp, makeConn, sendTx, sendNoPreflight, acct, conservation, sleep, U } from "../../../scripts/_lean-lib.js";

const LABEL = process.env.SMOKE_LABEL!, P = new PublicKey(process.env.SMOKE_CORE!), FUNDER = process.env.SMOKE_FUNDER!, OUT = process.env.SMOKE_OUT!;
if (/\/\.config\/solana\/id\.json$/.test(FUNDER) && process.env.SMOKE_ALLOW_IDJSON !== "1") throw new Error("id.json not enabled for this run");
const funder = loadKp(FUNDER), O = funder.publicKey, conn = makeConn(process.env.SOLANA_RPC_URL!);
const E6 = 1_000_000n, MINTED = 10_000n * E6;
const ROWS = `${OUT}/rows-dep-${LABEL}.json`, rows: any[] = [];
const save = () => fs.writeFileSync(ROWS, JSON.stringify(rows, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n");
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${L.maskSecrets(l)}`);
let pass = 0, fail = 0;
function row(id: string, ok: boolean, what: string, expect: string, actual: string, sig?: string, extra?: any) {
  ok ? pass++ : fail++; rows.push({ id, ok, what, expect, actual, sig: sig ?? null, ...(extra ?? {}) }); save();
  say(`${ok ? "PASS" : "FAIL"} ${id}: ${what} | expect ${expect} | actual ${actual}${sig ? ` | ${sig}` : ""}`);
}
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
const amt = (op: number, a: bigint, len = 9) => { const d = Buffer.alloc(len); d.writeUInt8(op, 0); if (len >= 9) d.writeBigUInt64LE(a, 1); return d; };
const dep = (op: number, keys: AccountMeta[], data: Buffer) => new TransactionInstruction({ programId: P, keys, data });
const changed = (a: Buffer, b: Buffer) => { const s = new Set<number>(); for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) s.add(i - (i % 8)); return [...s].sort((x, y) => x - y); };
const balOf = async (k: PublicKey) => BigInt((await conn.getTokenAccountBalance(k, "confirmed").catch(() => ({ value: { amount: "0" } }))).value.amount);

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`DEPOSITS ${LABEL}: core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  // ------------------------------------------------------------------ bed
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const mint2 = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const fTok = await createAccount(conn, funder, mint, O, Keypair.generate(), { commitment: "confirmed" });
  const fTok2 = await createAccount(conn, funder, mint, O, Keypair.generate(), { commitment: "confirmed" });      // a second account of the same mint
  const fTokM2 = await createAccount(conn, funder, mint2, O, Keypair.generate(), { commitment: "confirmed" });
  await mintTo(conn, funder, mint, fTok, funder, MINTED, [], { commitment: "confirmed" });
  const dele = Keypair.generate();
  const newDex = async (mintK: PublicKey, tp = TOKEN_PROGRAM_ID, rent?: bigint) => { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }),
      L.initDex(P, { dex: k.publicKey, admin: O, mint: mintK, decimals: 6, tokenProgram: tp, ...(rent ? { rentLamports: rent } : {}) })], [k]); return k.publicKey; };
  const newMarket = async (dex: PublicKey, mintK: PublicKey, stale = 9000n) => { const k = Keypair.generate(), orc = Keypair.generate();
    const params: L.MarketParams = { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 0n, maxMoveBps: 20n, maxOi: 1_000_000n * E6, maxStaleness: stale, minMm: E6 };
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
      L.createMarket(P, { dex, market: k.publicKey, mint: mintK, oracleAuth: orc.publicKey, params })], [k]); return k.publicKey; };
  const newPfl = async (dex: PublicKey, owner: Keypair) => { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
      L.initPortfolio(P, { dex, portfolio: k.publicKey, owner: owner.publicKey })], [k, owner]); return k.publicKey; };
  const DEX = await newDex(mint), VAULT = L.deriveDexVault(P, DEX)[0];
  const MK = await newMarket(DEX, mint), MKW = await newMarket(DEX, mint, 10n);
  const alice = Keypair.generate(), A = await newPfl(DEX, alice);
  const DEX2 = await newDex(mint), MK2 = await newMarket(DEX2, mint), A2 = await newPfl(DEX2, alice);
  await approve(conn, funder, fTok, dele.publicKey, O, 15n * E6, [], { commitment: "confirmed" });
  const bed = { core: P.toBase58(), mint: mint.toBase58(), mint2: mint2.toBase58(), dex: DEX.toBase58(), vault: VAULT.toBase58(), market: MK.toBase58(), marketWD: MKW.toBase58(), alicePfl: A.toBase58(), dex2: DEX2.toBase58(), market2: MK2.toBase58(), alicePfl2: A2.toBase58(), delegate: dele.publicKey.toBase58(), fTok: fTok.toBase58(), fTok2: fTok2.toBase58() };
  fs.writeFileSync(`${OUT}/bed-dep-${LABEL}.json`, JSON.stringify(bed, null, 1) + "\n");
  say(`bed ${JSON.stringify(bed)}`);
  const allToks = [fTok, fTok2, VAULT, L.deriveDexVault(P, DEX2)[0]];
  async function books(id: string) {
    let ok = true; const parts: string[] = [];
    for (const d of [DEX, DEX2]) { const c = await conservation(conn, P, d); ok &&= c.ok && c.spl === c.V; parts.push(c.line.replace(/@slot \d+ /, "")); }
    let tot = 0n; for (const k of allToks) tot += await balOf(k);
    ok &&= tot === MINTED;
    row(`${id}.V`, ok, "both Dexes V == SPL == C+I+R+Rew+B; all token accounts of the mint sum to minted", "all equal", `${parts.join(" || ")}; tokens ${U(tot)}`);
  }
  await books("S");

  // ------------------------------------------------------------------ per op
  const OPS = [
    { op: 6, nm: "DepositCollateral", state: A, stateOff: L.PflOff.capital, dexOff: L.DexOff.totalCapital, otherState: A2, wrongKind: MK },
    { op: 8, nm: "DepositInsurance", state: MK, stateOff: L.MktOff.insurance, dexOff: L.DexOff.totalInsurance, otherState: MK2, wrongKind: A },
    { op: 24, nm: "DepositBuffer", state: MK, stateOff: L.MktOff.buffer, dexOff: L.DexOff.totalBuffer, otherState: MK2, wrongKind: A },
  ];
  for (const X of OPS) {
    const k = (o: Partial<Record<"dex" | "state" | "auth" | "src" | "mint" | "vault" | "tp", AccountMeta>> = {}) => [
      o.dex ?? m(DEX, true), o.state ?? m(X.state, true), o.auth ?? m(O, false, true), o.src ?? m(fTok, true), o.mint ?? m(mint, false), o.vault ?? m(VAULT, true), o.tp ?? m(TOKEN_PROGRAM_ID, false)];
    const id = (s: string) => `D${X.op}.${s}`;
    // success: owner, then delegate, with exact books
    for (const [who, kp, amount] of [["owner", funder, 10n * E6], ["delegate", dele, 5n * E6]] as const) {
      const d0 = (await acct(conn, DEX))!, s0 = (await acct(conn, X.state))!, src0 = await balOf(fTok), v0 = await balOf(VAULT), al0 = (await getAccount(conn, fTok, "confirmed")).delegatedAmount;
      const r = await attempt(id(`ok-${who}`), `${X.nm} $${U(amount)} signed by the ${who === "owner" ? "token-account owner" : "delegate (allowance " + U(al0) + ")"}`, "OK",
        [dep(X.op, k({ auth: m(kp.publicKey, false, true) }), amt(X.op, amount))], who === "owner" ? [] : [dele]);
      const d1 = (await acct(conn, DEX))!, s1 = (await acct(conn, X.state))!, src1 = await balOf(fTok), v1 = await balOf(VAULT), al1 = (await getAccount(conn, fTok, "confirmed")).delegatedAmount;
      const dc = changed(d0, d1), sc = changed(s0, s1);
      const okBooks = r.tag === "OK" && d1.readBigUInt64LE(L.DexOff.vaultBalance) - d0.readBigUInt64LE(L.DexOff.vaultBalance) === amount && d1.readBigUInt64LE(X.dexOff) - d0.readBigUInt64LE(X.dexOff) === amount
        && s1.readBigUInt64LE(X.stateOff) - s0.readBigUInt64LE(X.stateOff) === amount
        && JSON.stringify(dc) === JSON.stringify([L.DexOff.vaultBalance, X.dexOff].sort((a, b) => a - b)) && JSON.stringify(sc) === JSON.stringify([X.stateOff])
        && src0 - src1 === amount && v1 - v0 === amount && (who === "owner" ? al1 === al0 : al0 - al1 === amount);
      row(id(`ok-${who}.books`), okBooks, "exact books: Dex.vaultBalance, Dex bucket, state bucket +amount; no other Dex/state word changes; src -amount, SPL vault +amount; allowance", `+${U(amount)}; dex words [${[L.DexOff.vaultBalance, X.dexOff].sort((a, b) => a - b)}], state word [${X.stateOff}]`,
        `dex words [${dc}] state words [${sc}]; src -${U(src0 - src1)} vault +${U(v1 - v0)} allowance ${U(al0)} -> ${U(al1)}`);
    }
    await books(id("ok"));
    const rej = async (s: string, what: string, expect: string | string[], keys: AccountMeta[], data: Buffer, signers: Keypair[] = []) => {
      const d0 = (await acct(conn, DEX))!, s0 = (await acct(conn, X.state))!;
      const r = await attempt(id(s), `${X.nm}: ${what}`, expect, [dep(X.op, keys, data)], signers);
      const d1 = (await acct(conn, DEX))!, s1 = (await acct(conn, X.state))!;
      if (r.tag !== "OK" && !(d0.equals(d1) && s0.equals(s1))) row(id(`${s}.frame`), false, "rejected but state moved", "unchanged", "CHANGED");
    };
    const T = (await getAccount(conn, fTok, "confirmed")).delegatedAmount;
    await rej("zero", "amount 0", "Custom:103", k(), amt(X.op, 0n));
    await rej("short1", "data = [op] only", "InvalidInstructionData", k(), amt(X.op, 0n, 1));
    await rej("short8", "data 8 bytes", "InvalidInstructionData", k(), amt(X.op, 0n, 8));
    await rej("unsigned", "depositor (token owner) present but not signing", "MissingRequiredSignature", k({ auth: m(dele.publicKey, false, false) }), amt(X.op, E6));
    await rej("delegate-over", `delegate over its remaining allowance (${U(T)} left, asks ${U(T + 1n)})`, "!OK", k({ auth: m(dele.publicKey, false, true) }), amt(X.op, T + 1n), [dele]);
    await rej("src-short", "amount above the source balance", "!OK", k(), amt(X.op, MINTED * 2n));
    await rej("wrong-vault", "vault = another token account of the mint", "Custom:113", k({ vault: m(fTok2, true) }), amt(X.op, E6));
    await rej("wrong-mint", "mint = another mint (source of that mint)", "Custom:112", k({ mint: m(mint2, false), src: m(fTokM2, true) }), amt(X.op, E6));
    await rej("wrong-mint-only", "mint = another mint, source of the right mint", "Custom:112", k({ mint: m(mint2, false) }), amt(X.op, E6));
    await rej("tp-system", "token program = System program", "Custom:120", k({ tp: m(SystemProgram.programId, false) }), amt(X.op, E6));
    await rej("tp-t22", "token program = Token-2022 on a classic-SPL Dex", "Custom:120", k({ tp: m(TOKEN_2022_PROGRAM_ID, false) }), amt(X.op, E6));
    await rej("ro-dex", "Dex read-only", "InvalidAccountData", k({ dex: m(DEX, false) }), amt(X.op, E6));
    await rej("ro-state", "state read-only", "InvalidAccountData", k({ state: m(X.state, false) }), amt(X.op, E6));
    await rej("ro-src", "source token read-only", "!OK", k({ src: m(fTok, false) }), amt(X.op, E6));
    await rej("ro-vault", "vault read-only", "!OK", k({ vault: m(VAULT, false) }), amt(X.op, E6));
    await rej("src-is-vault", "source == vault", "Custom:109", k({ src: m(VAULT, true) }), amt(X.op, E6));
    await rej("wrong-kind", `state = a ${X.op === 6 ? "Market" : "Portfolio"}`, "InvalidAccountData", k({ state: m(X.wrongKind, true) }), amt(X.op, E6));
    await rej("other-dex-state", "state belongs to another Dex", "Custom:127", k({ state: m(X.otherState, true) }), amt(X.op, E6));
    await rej("dex-is-state", "state == dex", "Custom:109", k({ state: m(DEX, true) }), amt(X.op, E6));
    await books(id("rej"));
  }

  // ------------------------------------------------------------------ status (8 / 24): WINDDOWN accepted, RESOLVED rejected
  { let mw = L.parseMarket((await acct(conn, MKW))!);
    while (BigInt(await conn.getSlot("confirmed")) - mw.lastOracleSlot <= 12n) await sleep(1000);
    await attempt("ST.winddown", "StartWindDown on the 10-slot-stale empty market", "OK", [L.startWindDown(P, { market: MKW })]);
    for (const op of [8, 24]) await attempt(`ST.${op}.winddown`, `op ${op} $1 on a WINDDOWN market`, "OK", [dep(op, [m(DEX, true), m(MKW, true), m(O, false, true), m(fTok, true), m(mint, false), m(VAULT, true), m(TOKEN_PROGRAM_ID, false)], amt(op, E6))]);
    await attempt("ST.resolve", "ResolveMarket (empty)", "OK", [L.resolveMarket(P, { dex: DEX, market: MKW })]);
    mw = L.parseMarket((await acct(conn, MKW))!);
    row("ST.state", mw.status === 2, "market RESOLVED", "2", `${mw.status} ins ${U(mw.insurance)} buf ${U(mw.buffer)} rewardAccrued ${U(mw.rewardAccrued)}`);
    for (const op of [8, 24]) await attempt(`ST.${op}.resolved`, `op ${op} $1 on a RESOLVED market`, "Custom:101", [dep(op, [m(DEX, true), m(MKW, true), m(O, false, true), m(fTok, true), m(mint, false), m(VAULT, true), m(TOKEN_PROGRAM_ID, false)], amt(op, E6))]);
    await attempt("ST.6.any-status", "op 6 has no market: $1 to alice", "OK", [dep(6, [m(DEX, true), m(A, true), m(O, false, true), m(fTok, true), m(mint, false), m(VAULT, true), m(TOKEN_PROGRAM_ID, false)], amt(6, E6))]);
    await books("ST"); }

  // ------------------------------------------------------------------ Token-2022 Dex
  try {
    const t22 = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" }, TOKEN_2022_PROGRAM_ID);
    const tTok = await createAccount(conn, funder, t22, O, Keypair.generate(), { commitment: "confirmed" }, TOKEN_2022_PROGRAM_ID);
    await mintTo(conn, funder, t22, tTok, funder, 100n * E6, [], { commitment: "confirmed" }, TOKEN_2022_PROGRAM_ID);
    const dk = Keypair.generate(), TD = dk.publicKey, TV = L.deriveDexVault(P, TD)[0];
    const r0 = await attempt("T22.initdex", "InitDex with a Token-2022 mint (no extensions)", ["OK", "!OK"], [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: TD, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }),
      L.initDex(P, { dex: TD, admin: O, mint: t22, decimals: 6, tokenProgram: TOKEN_2022_PROGRAM_ID, rentLamports: 2_100_000n })], [dk]);
    if (r0.tag === "OK") {
      const tp = await newPfl(TD, alice);
      const tk = (op: number, st: PublicKey, tpk = TOKEN_2022_PROGRAM_ID) => [m(TD, true), m(st, true), m(O, false, true), m(tTok, true), m(t22, false), m(TV, true), m(tpk, false)];
      await attempt("T22.6", "op 6 $3 through Token-2022 on the T22 Dex", "OK", [dep(6, tk(6, tp), amt(6, 3n * E6))]);
      await attempt("T22.6.classic-tp", "op 6 on the T22 Dex naming the classic token program", "!OK", [dep(6, tk(6, tp, TOKEN_PROGRAM_ID), amt(6, E6))]);
      const c = await conservation(conn, P, TD);
      row("T22.V", c.ok && c.spl === c.V && c.V === 3n * E6 && (await balOf(tTok)) === 97n * E6, "T22 Dex V == SPL == C, source -3", "V 3.000000, src 97.000000", `${c.line.replace(/@slot \d+ /, "")}; src ${U(await balOf(tTok))}`);
    }
  } catch (e) { row("T22.setup", false, "Token-2022 bed", "built", String((e as Error).message).slice(0, 200)); }

  say(`DONE ${LABEL}: ${pass} pass, ${fail} fail; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { say(`ABORT ${LABEL}: ${L.maskSecrets(String(e?.stack ?? e))}`); save(); process.exit(2); });
