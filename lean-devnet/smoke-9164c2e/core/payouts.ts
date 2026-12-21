/** DEVNET ONLY. percolator-lean 8745a04 / 6319cf4 (in 9164c2e): Core Ops 9 WithdrawInsurance, 25 WithdrawBuffer, 21 ClaimReward
 *  on the shared DSL payoutHandler (Impl/VaultPayoutsDsl.lean). The SAME vectors run on the new core and on the CONTROL (91efa2f
 *  core 7175df5d, hand-written handlers). The market's insuranceAuth / bufferAuth / rewardRecipient are WALLET keys of this script
 *  so each op is called directly (tradeFeeBps 10 + a trade fills the reward pot).
 *    per op: success (partial, to a third party), exact books (market bucket word, Dex bucket + vaultBalance words only;
 *      vault -amt, dest +amt); rejects: unsigned auth, wrong signer, zero-auth market, zero amount (9 / 25) / zero = all (21),
 *      over the bucket, wrong vault / another Dex's vault PDA, wrong mint, dest of another mint, System / Token-2022 program on a
 *      classic Dex, read-only dex / mkt / dest / vault, dest == vault, mkt == dex, another Dex's market, a Portfolio as market,
 *      short data; the double fault wrong-signer + wrong-mint (Op 21: ctl checks custody first -> 112, new checks auth first -> 102)
 *    status: each op in WINDDOWN and in RESOLVED (neither the old nor the new code has a status gate: outcome compared)
 *    T22: a Token-2022 Dex, Op 9 through the T22 program, classic program named on it
 *    V after every block: every Dex V == SPL == C+I+R+Rew+B, all token accounts of the mint sum to minted
 *  Env as smoke.ts (SMOKE_LABEL, SMOKE_CORE, SMOKE_FUNDER, SMOKE_OUT, SOLANA_RPC_URL). */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, LAMPORTS_PER_SOL, type AccountMeta } from "@solana/web3.js";
import { createMint, createAccount, mintTo, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../../src/lean/index.js";
import { loadKp, makeConn, sendTx, sendNoPreflight, acct, conservation, sleep, U } from "../../../scripts/_lean-lib.js";

const LABEL = process.env.SMOKE_LABEL!, P = new PublicKey(process.env.SMOKE_CORE!), FUNDER = process.env.SMOKE_FUNDER!, OUT = process.env.SMOKE_OUT!;
if (/\/\.config\/solana\/id\.json$/.test(FUNDER)) throw new Error("id.json not used by this smoke");
const funder = loadKp(FUNDER), O = funder.publicKey, conn = makeConn(process.env.SOLANA_RPC_URL!);
const E6 = 1_000_000n, MINTED = 10_000n * E6, STALE = 30n;
const ROWS = `${OUT}/rows-pay-${LABEL}.json`, rows: any[] = [];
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
const name = (t: string) => (t === "!OK" ? "(any failure; compared new vs ctl)" : t === "*" ? "(any; compared new vs ctl)" : t.startsWith("Custom:") ? `${t} ${L.leanErrorName(Number(t.slice(7)))}` : t);
async function attempt(id: string, what: string, expect: string | string[], ixs: TransactionInstruction[], signers: Keypair[] = []) {
  await L.assertCluster(conn, "devnet");
  const r = await sendNoPreflight(conn, funder, ixs, signers, 400_000);
  const o = outcome(r.err), exp = Array.isArray(expect) ? expect : [expect];
  row(id, exp.includes(o.tag) || exp.includes("*") || (exp.includes("!OK") && o.tag !== "OK"), what, exp.map(name).join(" | "), `${name(o.tag)}${o.ix !== null ? ` (ix#${o.ix})` : ""}`, r.sig, { tag: o.tag });
  return { ...r, tag: o.tag };
}
const m = (k: PublicKey, w: boolean, s = false): AccountMeta => ({ pubkey: k, isWritable: w, isSigner: s });
const words = (a: Buffer, b: Buffer) => { const s = new Set<number>(); for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) s.add(i - (i % 8)); return [...s].sort((x, y) => x - y); };
const balOf = async (k: PublicKey) => BigInt((await conn.getTokenAccountBalance(k, "confirmed").catch(() => ({ value: { amount: "0" } }))).value.amount);

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`PAYOUTS ${LABEL}: core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  // ------------------------------------------------------------------ bed
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const mint2 = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const alice = Keypair.generate(), bob = Keypair.generate(), stranger = Keypair.generate(), insK = Keypair.generate(), bufK = Keypair.generate(), rewK = Keypair.generate();
  const tok = (mk: PublicKey, owner: PublicKey, tp = TOKEN_PROGRAM_ID) => createAccount(conn, funder, mk, owner, Keypair.generate(), { commitment: "confirmed" }, tp);
  const fTok = await tok(mint, O), fTok2 = await tok(mint, O), sTok = await tok(mint, stranger.publicKey), insTok = await tok(mint, insK.publicKey), bufTok = await tok(mint, bufK.publicKey), rewTok = await tok(mint, rewK.publicKey), m2Tok = await tok(mint2, O);
  await mintTo(conn, funder, mint, fTok, funder, MINTED, [], { commitment: "confirmed" });
  const newDex = async (mk: PublicKey, tp = TOKEN_PROGRAM_ID, rent?: bigint) => { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }),
      L.initDex(P, { dex: k.publicKey, admin: O, mint: mk, decimals: 6, tokenProgram: tp, ...(rent ? { rentLamports: rent } : {}) })], [k]); return k.publicKey; };
  const orc = Keypair.generate();
  const newMarket = async (dex: PublicKey, mk: PublicKey, auths: boolean, fee = 10n) => { const k = Keypair.generate();
    const params: L.MarketParams = { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: auths ? fee : 0n, maxMoveBps: 20n, maxOi: 1_000_000n * E6, maxStaleness: STALE, minMm: E6,
      ...(auths ? { insuranceAuth: insK.publicKey, bufferAuth: bufK.publicKey, rewardRecipient: rewK.publicKey } : {}) };
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
      L.createMarket(P, { dex, market: k.publicKey, mint: mk, oracleAuth: orc.publicKey, params })], [k]); return k.publicKey; };
  const newPfl = async (dex: PublicKey, owner: Keypair, va: L.VaultAccounts, src: PublicKey, dep: bigint) => { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
      L.initPortfolio(P, { dex, portfolio: k.publicKey, owner: owner.publicKey }), L.depositCollateral(P, va, { portfolio: k.publicKey, depositor: O, sourceToken: src, amount: dep })], [k, owner]); return k.publicKey; };
  const DEX = await newDex(mint), VAULT = L.deriveDexVault(P, DEX)[0], VA: L.VaultAccounts = { dex: DEX, mint, vault: VAULT };
  const DEX2 = await newDex(mint), VAULT2 = L.deriveDexVault(P, DEX2)[0], VA2: L.VaultAccounts = { dex: DEX2, mint, vault: VAULT2 };
  const MK = await newMarket(DEX, mint, true), MK0 = await newMarket(DEX, mint, false), MKX = await newMarket(DEX2, mint, true);
  const A = await newPfl(DEX, alice, VA, fTok, 2000n * E6), B = await newPfl(DEX, bob, VA, fTok, 2000n * E6);
  const dep = [L.depositInsurance(P, VA, { market: MK, depositor: O, sourceToken: fTok, amount: 100n * E6 }), L.depositBuffer(P, VA, { market: MK, depositor: O, sourceToken: fTok, amount: 100n * E6 }),
    L.depositInsurance(P, VA, { market: MK0, depositor: O, sourceToken: fTok, amount: 10n * E6 }), L.depositBuffer(P, VA, { market: MK0, depositor: O, sourceToken: fTok, amount: 10n * E6 }),
    L.depositInsurance(P, VA2, { market: MKX, depositor: O, sourceToken: fTok, amount: 10n * E6 }), L.depositBuffer(P, VA2, { market: MKX, depositor: O, sourceToken: fTok, amount: 10n * E6 })];
  await sendTx(conn, funder, dep);
  const mkt = async (k = MK) => L.parseMarket((await acct(conn, k))!);
  async function oracle(px?: bigint, k = MK) {
    for (let i = 0; i < 12; i++) { const p = px ?? (await mkt(k)).markPrice; const r = await sendNoPreflight(conn, funder, [L.updateOracle(P, { market: k, oracleAuth: orc.publicKey, price: p })], [orc]);
      if (r.ok) return; const t = outcome(r.err).tag; if (t !== "Custom:104" && t !== "Custom:126") throw new Error(`updateOracle ${name(t)}`); await sleep(500); }
    throw new Error("updateOracle never landed");
  }
  await oracle(100n * E6);
  await attempt("S1.trade", "Trade OPEN 50 units alice long / bob short at $100 (fee 10 bps -> reward pot)", "OK", [L.trade(P, { dex: DEX, market: MK, longPortfolio: A, longOwner: alice.publicKey, shortPortfolio: B, shortOwner: bob.publicKey, mode: L.TRADE_MODE.OPEN, qty: 50n * E6 })], [alice, bob]);
  { const mm = await mkt(); info("S1.market", `MK insurance ${U(mm.insurance)} buffer ${U(mm.buffer)} rewardAccrued ${U(mm.rewardAccrued)}; MK0 (zero auths) ins ${U((await mkt(MK0)).insurance)} buf ${U((await mkt(MK0)).buffer)}`); }
  const bed = { core: P.toBase58(), mint: mint.toBase58(), dex: DEX.toBase58(), dex2: DEX2.toBase58(), market: MK.toBase58(), marketZeroAuth: MK0.toBase58(), marketDex2: MKX.toBase58(), insAuth: insK.publicKey.toBase58(), bufAuth: bufK.publicKey.toBase58(), rewardRecipient: rewK.publicKey.toBase58(), alicePfl: A.toBase58(), bobPfl: B.toBase58(), stranger: stranger.publicKey.toBase58() };
  fs.writeFileSync(`${OUT}/bed-pay-${LABEL}.json`, JSON.stringify(bed, null, 1) + "\n"); say(`bed ${JSON.stringify(bed)}`);
  const toks = [fTok, fTok2, sTok, insTok, bufTok, rewTok, VAULT, VAULT2];
  async function books(id: string) {
    let ok = true; const parts: string[] = [];
    for (const d of [DEX, DEX2]) { const c = await conservation(conn, P, d); ok &&= c.ok && c.spl === c.V; parts.push(c.line.replace(/@slot \d+ /, "")); }
    let tot = 0n; for (const k of toks) tot += await balOf(k); ok &&= tot === MINTED;
    row(`${id}.V`, ok, "every Dex V == SPL == C+I+R+Rew+B; all token accounts of the mint sum to minted", "all equal", `${parts.join(" || ")}; tokens ${U(tot)}`);
  }
  await books("S");

  // ------------------------------------------------------------------ per op
  const OPS = [
    { op: 9, nm: "WithdrawInsurance", auth: insK, dest: insTok, bucket: L.MktOff.insurance, dexBucket: L.DexOff.totalInsurance, zeroAll: false },
    { op: 25, nm: "WithdrawBuffer", auth: bufK, dest: bufTok, bucket: L.MktOff.buffer, dexBucket: L.DexOff.totalBuffer, zeroAll: false },
    { op: 21, nm: "ClaimReward", auth: rewK, dest: rewTok, bucket: L.MktOff.rewardAccrued, dexBucket: L.DexOff.totalRewards, zeroAll: true },
  ];
  type Ov = Partial<Record<"dex" | "mkt" | "auth" | "dest" | "mint" | "vault" | "tp", AccountMeta>>;
  const keysOf = (X: typeof OPS[0], o: Ov = {}, mk = MK) => {
    const dex = o.dex ?? m(DEX, true), mt = o.mkt ?? m(mk, true), au = o.auth ?? m(X.auth.publicKey, false, true), de = o.dest ?? m(X.dest, true), mi = o.mint ?? m(mint, false), va = o.vault ?? m(VAULT, true), tp = o.tp ?? m(TOKEN_PROGRAM_ID, false);
    return X.op === 21 ? [dex, mt, au, mi, va, de, tp] : [dex, mt, au, de, mi, va, tp];   // Op 21: RewardTransferAccs order
  };
  const data = (op: number, a: bigint, len = 9) => { const d = Buffer.alloc(len); d.writeUInt8(op, 0); if (len >= 9) d.writeBigUInt64LE(a, 1); return d; };
  const ix = (keys: AccountMeta[], d: Buffer) => new TransactionInstruction({ programId: P, keys, data: d });
  for (const X of OPS) {
    const id = (s: string) => `P${X.op}.${s}`;
    async function okPay(s: string, what: string, amount: bigint, dest: PublicKey, reqAmt = amount, mk = MK) {
      const d0 = (await acct(conn, DEX))!, s0 = (await acct(conn, mk))!, v0 = await balOf(VAULT), t0 = await balOf(dest);
      const r = await attempt(id(s), `${X.nm}: ${what}`, "OK", [ix(keysOf(X, { dest: m(dest, true) }, mk), data(X.op, reqAmt))], [X.auth]);
      const d1 = (await acct(conn, DEX))!, s1 = (await acct(conn, mk))!, v1 = await balOf(VAULT), t1 = await balOf(dest);
      const dw = words(d0, d1), sw = words(s0, s1);
      const ok = r.tag === "OK" && s0.readBigUInt64LE(X.bucket) - s1.readBigUInt64LE(X.bucket) === amount && d0.readBigUInt64LE(X.dexBucket) - d1.readBigUInt64LE(X.dexBucket) === amount
        && d0.readBigUInt64LE(L.DexOff.vaultBalance) - d1.readBigUInt64LE(L.DexOff.vaultBalance) === amount
        && JSON.stringify(dw) === JSON.stringify([L.DexOff.vaultBalance, X.dexBucket].sort((a, b) => a - b)) && JSON.stringify(sw) === JSON.stringify([X.bucket]) && v0 - v1 === amount && t1 - t0 === amount;
      row(id(`${s}.books`), ok, `exact books: market bucket @${X.bucket}, Dex bucket @${X.dexBucket} + vaultBalance @88 -${U(amount)}, no other word; vault -amt, dest +amt`, `-${U(amount)}`,
        `dex words [${dw}] mkt words [${sw}]; bucket -${U(s0.readBigUInt64LE(X.bucket) - s1.readBigUInt64LE(X.bucket))} vault -${U(v0 - v1)} dest +${U(t1 - t0)}`);
    }
    const rej = async (s: string, what: string, expect: string | string[], keys: AccountMeta[], d: Buffer, signers: Keypair[], watch = MK) => {
      const d0 = (await acct(conn, DEX))!, s0 = (await acct(conn, watch))!;
      const r = await attempt(id(s), `${X.nm}: ${what}`, expect, [ix(keys, d)], signers);
      const d1 = (await acct(conn, DEX))!, s1 = (await acct(conn, watch))!;
      if (r.tag !== "OK" && !(d0.equals(d1) && s0.equals(s1))) row(id(`${s}.frame`), false, "rejected but Dex / market bytes moved", "unchanged", "CHANGED");
      if (r.tag === "OK" && !(Array.isArray(expect) ? expect : [expect]).includes("OK")) row(id(`${s}.NEW-ACCEPTANCE`), false, "a reject vector was ACCEPTED", "rejected", "OK");
      return r;
    };
    const unit = X.op === 21 ? E6 / 10n : 10n * E6;
    await okPay("ok-partial", `auth signs, ${U(unit)} to its own token account`, unit, X.dest);
    await okPay("ok-third-party", `auth signs, ${U(unit)} to a THIRD party's token account`, unit, sTok);
    const avail = () => mkt().then((mm) => (X.op === 9 ? mm.insurance : X.op === 25 ? mm.buffer : mm.rewardAccrued));
    await rej("unsigned", "auth key present but not signing", "MissingRequiredSignature", keysOf(X, { auth: m(X.auth.publicKey, false, false) }), data(X.op, E6), []);
    await rej("wrong-signer", "a stranger signs as auth", "Custom:102", keysOf(X, { auth: m(stranger.publicKey, false, true) }), data(X.op, E6), [stranger]);
    await rej("zero-auth-market", "market whose auth is the zero key (MK0), the real auth signs", "Custom:102", keysOf(X, {}, MK0), data(X.op, E6), [X.auth], MK0);
    if (!X.zeroAll) await rej("zero", "amount 0", "Custom:103", keysOf(X), data(X.op, 0n), [X.auth]);
    await rej("over", `amount = bucket + 1`, X.zeroAll ? "Custom:103" : "Custom:108", keysOf(X), data(X.op, (await avail()) + 1n), [X.auth]);
    await rej("short", "data = [op] only", "InvalidInstructionData", keysOf(X), data(X.op, 0n, 1), [X.auth]);
    await rej("wrong-vault", "vault = another token account of the mint", "Custom:113", keysOf(X, { vault: m(fTok2, true) }), data(X.op, E6), [X.auth]);
    await rej("other-dex-vault", "vault = another Dex's vault PDA", "Custom:113", keysOf(X, { vault: m(VAULT2, true) }), data(X.op, E6), [X.auth]);
    await rej("wrong-mint", "mint = another mint", "Custom:112", keysOf(X, { mint: m(mint2, false) }), data(X.op, E6), [X.auth]);
    await rej("dest-other-mint", "destination = a token account of another mint (core does not check it; the transfer must refuse)", "!OK", keysOf(X, { dest: m(m2Tok, true) }), data(X.op, E6), [X.auth]);
    await rej("tp-system", "token program = System", "Custom:120", keysOf(X, { tp: m(SystemProgram.programId, false) }), data(X.op, E6), [X.auth]);
    await rej("tp-t22", "token program = Token-2022 on a classic Dex", "Custom:120", keysOf(X, { tp: m(TOKEN_2022_PROGRAM_ID, false) }), data(X.op, E6), [X.auth]);
    await rej("ro-dex", "Dex read-only", "InvalidAccountData", keysOf(X, { dex: m(DEX, false) }), data(X.op, E6), [X.auth]);
    await rej("ro-mkt", "market read-only", "InvalidAccountData", keysOf(X, { mkt: m(MK, false) }), data(X.op, E6), [X.auth]);
    await rej("ro-dest", "destination read-only", "InvalidAccountData", keysOf(X, { dest: m(X.dest, false) }), data(X.op, E6), [X.auth]);
    await rej("ro-vault", "vault read-only", "InvalidAccountData", keysOf(X, { vault: m(VAULT, false) }), data(X.op, E6), [X.auth]);
    await rej("dest-is-vault", "destination == vault", "Custom:109", keysOf(X, { dest: m(VAULT, true) }), data(X.op, E6), [X.auth]);
    await rej("mkt-is-dex", "market == dex", "Custom:109", keysOf(X, { mkt: m(DEX, true) }), data(X.op, E6), [X.auth]);
    await rej("other-dex-mkt", "a market of another Dex (with this Dex)", "Custom:127", keysOf(X, {}, MKX), data(X.op, E6), [X.auth], MKX);
    await rej("pfl-as-mkt", "a Portfolio as the market", "InvalidAccountData", keysOf(X, { mkt: m(A, true) }), data(X.op, E6), [X.auth], A);
    await rej("MF.wrongsigner+wrongmint", "DOUBLE FAULT: stranger signs AND wrong mint (reordering probe: Op 21 ctl custody-first 112 / new auth-first 102)", X.op === 21 ? ["Custom:112", "Custom:102"] : "Custom:102",
      keysOf(X, { auth: m(stranger.publicKey, false, true), mint: m(mint2, false) }), data(X.op, E6), [stranger]);
    await rej("MF.wrongsigner+wrongvault", "DOUBLE FAULT: stranger signs AND wrong vault", X.op === 21 ? ["Custom:113", "Custom:102"] : "Custom:102",
      keysOf(X, { auth: m(stranger.publicKey, false, true), vault: m(fTok2, true) }), data(X.op, E6), [stranger]);
    if (X.zeroAll) {
      const all = await avail();
      await okPay("ok-zero-claims-all", `amount 0 = claim everything (${U(all)})`, all, X.dest, 0n);
      await rej("zero-empty", "amount 0 with an empty pot", "Custom:103", keysOf(X), data(X.op, 0n), [X.auth]);
    }
    await books(id("V"));
  }

  // ------------------------------------------------------------------ status: WINDDOWN, RESOLVED
  await oracle();
  await attempt("ST.refill-reward", "Trade CLOSE 20 units (more fees into the pot)", "OK", [L.trade(P, { dex: DEX, market: MK, longPortfolio: A, longOwner: alice.publicKey, shortPortfolio: B, shortOwner: bob.publicKey, mode: L.TRADE_MODE.CLOSE, qty: 20n * E6 })], [alice, bob]);
  let mm = await mkt();
  while (BigInt(await conn.getSlot("confirmed")) - mm.lastOracleSlot <= STALE + 2n) await sleep(1000);
  await attempt("ST.winddown", "StartWindDown", "OK", [L.startWindDown(P, { market: MK })]);
  for (const X of OPS) await attempt(`ST.${X.op}.winddown`, `${X.nm} ${U(E6 / 100n)} in WINDDOWN (no status gate in either code)`, "*", [ix(keysOf(X), data(X.op, E6 / 100n))], [X.auth]);
  for (const [nm, k] of [["alice", A], ["bob", B]] as const) await attempt(`ST.clear-${nm}`, `ClearDeadLeg ${nm}`, "OK", [L.clearDeadLeg(P, { dex: DEX, market: MK, portfolio: k })]);
  await attempt("ST.resolve", "ResolveMarket", "OK", [L.resolveMarket(P, { dex: DEX, market: MK })]);
  mm = await mkt(); info("ST.resolved", `MK RESOLVED: insurance ${U(mm.insurance)} buffer ${U(mm.buffer)} rewardAccrued ${U(mm.rewardAccrued)} insFronted ${U(mm.insFronted)}`);
  for (const X of OPS) await attempt(`ST.${X.op}.resolved`, `${X.nm} ${U(E6 / 100n)} on RESOLVED`, "*", [ix(keysOf(X), data(X.op, E6 / 100n))], [X.auth]);
  await books("ST");

  // ------------------------------------------------------------------ T22 Dex: Op 9 through Token-2022
  try {
    const t22 = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" }, TOKEN_2022_PROGRAM_ID);
    const tSrc = await tok(t22, O, TOKEN_2022_PROGRAM_ID), tDst = await tok(t22, insK.publicKey, TOKEN_2022_PROGRAM_ID);
    await mintTo(conn, funder, t22, tSrc, funder, 50n * E6, [], { commitment: "confirmed" }, TOKEN_2022_PROGRAM_ID);
    const TD = await newDex(t22, TOKEN_2022_PROGRAM_ID, 2_100_000n), TV = L.deriveDexVault(P, TD)[0], TVA: L.VaultAccounts = { dex: TD, mint: t22, vault: TV, tokenProgram: TOKEN_2022_PROGRAM_ID };
    const TM = await newMarket(TD, t22, true);
    await sendTx(conn, funder, [L.depositInsurance(P, TVA, { market: TM, depositor: O, sourceToken: tSrc, amount: 5n * E6 })]);
    const tk = (tp: PublicKey) => [m(TD, true), m(TM, true), m(insK.publicKey, false, true), m(tDst, true), m(t22, false), m(TV, true), m(tp, false)];
    await attempt("T1.op9", "Token-2022 Dex: WithdrawInsurance $2 of $5 through the T22 program", "OK", [ix(tk(TOKEN_2022_PROGRAM_ID), data(9, 2n * E6))], [insK]);
    await attempt("T2.classic-tp", "Token-2022 Dex: classic token program named", "Custom:120", [ix(tk(TOKEN_PROGRAM_ID), data(9, E6))], [insK]);
    const c = await conservation(conn, P, TD);
    row("T3.V", c.ok && c.spl === c.V && c.V === 3n * E6 && (await balOf(tDst)) === 2n * E6, "T22 Dex V == SPL == I == 3, insAuth's T22 account +2", "3 / 2", `${c.line.replace(/@slot \d+ /, "")}; dest ${U(await balOf(tDst))}`);
  } catch (e) { row("T.setup", false, "Token-2022 bed", "built", String((e as Error).message).slice(0, 200)); }

  say(`DONE ${LABEL}: ${pass} pass, ${fail} fail; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { say(`ABORT ${LABEL}: ${L.maskSecrets(String(e?.stack ?? e))}`); save(); process.exit(2); });
