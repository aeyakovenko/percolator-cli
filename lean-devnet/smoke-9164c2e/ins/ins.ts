/** DEVNET ONLY. Combined smoke 9164c2e, part 3: InsuranceModule 41b111c/9164c2e (c4d66534, the #252 gate: a kind-0
 *  Deposit rejects 119 while Market.insFronted > 0) = module B, against the 6077f2b module (d7bb33e1) = control A.
 *  BOTH modules sit on ONE instance of the NEW core (9164c2e 72d6df20); each has its own markets (the pool PDA and so the
 *  market's insuranceAuth / bufferAuth derive from the module id). Every step runs on A and then on B with the same
 *  amounts / prices (one oracle keypair, one Dex), so I / F / S match until D3 (asserted).
 *    markets per side: M (main: kind-0 pool cd 0 / delay 0, kind-1 pool cd 0 / delay 0, maxFrontBps 5000),
 *                      Q (queue: kind-0 pool cd 0 / delay 20, kind-1 pool cd 10 / delay 0, maxFrontBps 5000, maxStaleness 40),
 *                      R (recreated at the same address for the marketId check; maxStaleness 10)
 *  Vectors D1-D10 + W1 W2 W3 R1 C1 U1 of proof-ledger/REVIEW-41b111c.md §1. Rows -> rows-ins.json (A and B per row id).
 *  Env: INS_CORE, INS_A, INS_B (program ids), INS_FUNDER, INS_OUT, SOLANA_RPC_URL (devnet). */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, LAMPORTS_PER_SOL, type AccountMeta } from "@solana/web3.js";
import { createMint, createAccount, mintTo, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../../src/lean/index.js";
import { loadKp, makeConn, sendTx, sendNoPreflight, acct, conservation, sleep, U } from "../../../scripts/_lean-lib.js";

const P = new PublicKey(process.env.INS_CORE!), MOD = { A: new PublicKey(process.env.INS_A!), B: new PublicKey(process.env.INS_B!) };
const FUNDER = process.env.INS_FUNDER!, OUT = process.env.INS_OUT!;
if (/\/\.config\/solana\/id\.json$/.test(FUNDER)) throw new Error("refusing id.json");
const funder = loadKp(FUNDER), O = funder.publicKey, conn = makeConn(process.env.SOLANA_RPC_URL!);
const E6 = 1_000_000n, MINTED = 1_000_000n * E6;
type Side = "A" | "B";
const SIDES: Side[] = ["A", "B"];
const rows: any[] = [];
const save = () => fs.writeFileSync(`${OUT}/rows-ins.json`, JSON.stringify(rows, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n");
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${L.maskSecrets(l)}`);
let pass = 0, fail = 0;
function row(id: string, side: Side | "AB", ok: boolean, what: string, expect: string, actual: string, sig?: string, extra?: any) {
  ok ? pass++ : fail++; rows.push({ id, side, ok, what, expect, actual, sig: sig ?? null, ...(extra ?? {}) }); save();
  say(`${ok ? "PASS" : "FAIL"} ${id} [${side}]: ${what} | expect ${expect} | actual ${actual}${sig ? ` | ${sig}` : ""}`);
}
function outcome(err: string | null): { tag: string; ix: number | null } {
  if (!err) return { tag: "OK", ix: null };
  const ie = JSON.parse(err)?.InstructionError; if (!ie) return { tag: err, ix: null };
  const v = ie[1]; return { tag: typeof v === "string" ? v : "Custom" in v ? `Custom:${v.Custom}` : JSON.stringify(v), ix: ie[0] };
}
const name = (t: string) => (t === "!OK" ? "(any failure)" : t.startsWith("Custom:") ? `${t} ${L.leanErrorName(Number(t.slice(7))) ?? ""}`.trim() : t);
const balOf = async (k: PublicKey) => BigInt((await conn.getTokenAccountBalance(k, "confirmed").catch(() => ({ value: { amount: "0" } }))).value.amount);
const snap = async (keys: PublicKey[]) => Promise.all(keys.map(async (k) => (await acct(conn, k)) ?? Buffer.alloc(0)));
const sameSnap = (a: Buffer[], b: Buffer[]) => a.every((x, i) => x.equals(b[i]));
const waitSlot = async (s: bigint) => { for (;;) { const c = BigInt(await conn.getSlot("confirmed")); if (c >= s) return c; await sleep(800); } };
/** send WITHOUT preflight; expect a tag or a list; watch = accounts that must stay byte-identical on a reject */
async function att(id: string, side: Side, what: string, expect: string | string[], ixs: TransactionInstruction[], signers: Keypair[], watch: PublicKey[] = []) {
  await L.assertCluster(conn, "devnet");
  const before = await snap(watch);
  const r = await sendNoPreflight(conn, funder, ixs, signers, 600_000);
  const o = outcome(r.err), exp = Array.isArray(expect) ? expect : [expect];
  const after = await snap(watch), unchanged = sameSnap(before, after);
  const ok = (exp.includes(o.tag) || (exp.includes("!OK") && o.tag !== "OK")) && (o.tag === "OK" || unchanged);
  row(id, side, ok, what, exp.map(name).join(" | "), `${name(o.tag)}${o.ix !== null ? ` (ix#${o.ix})` : ""}${o.tag !== "OK" ? (unchanged ? "; watched bytes unchanged" : "; WATCHED BYTES CHANGED") : ""}`, r.sig, { tag: o.tag, unchanged });
  return { ...r, tag: o.tag };
}

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`INS smoke: core ${P.toBase58()} A ${MOD.A.toBase58()} B ${MOD.B.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  // ------------------------------------------------------------------ shared bed
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const tok = (owner: PublicKey) => createAccount(conn, funder, mint, owner, Keypair.generate(), { commitment: "confirmed" });
  const fTok = await tok(O);
  await mintTo(conn, funder, mint, fTok, funder, MINTED, [], { commitment: "confirmed" });
  const dk = Keypair.generate(), DEX = dk.publicKey, VAULT = L.deriveDexVault(P, DEX)[0], VA: L.VaultAccounts = { dex: DEX, mint, vault: VAULT };
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: DEX, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }), L.initDex(P, { dex: DEX, admin: O, mint, decimals: 6 })], [dk]);
  const orc = Keypair.generate(), stranger = Keypair.generate();
  const sTok = await tok(stranger.publicKey);
  // ------------------------------------------------------------------ per side
  interface PoolCfg { kind: 0 | 1; cd: bigint; delay: bigint }
  interface Mk { key: PublicKey; kp: Keypair; ins: PoolCfg; buf: PoolCfg; insPool: PublicKey; bufPool: PublicKey; stale: bigint }
  interface S { mod: PublicKey; owner: Keypair; oTok: PublicKey; M: Mk; Q: Mk; R?: Mk; alice: Record<string, PublicKey>; bob: Record<string, PublicKey>; aliceK: Keypair; bobK: Keypair; rec: Record<string, PublicKey> }
  const side: Record<Side, S> = {} as any;
  const mkMarket = async (mod: PublicKey, ins: PoolCfg, buf: PoolCfg, stale: bigint, kp = Keypair.generate(), front = 5000n): Promise<Mk> => {
    const key = kp.publicKey;
    const [insPool] = L.deriveInsPool(mod, key, ins.cd, ins.delay, 0), [bufPool] = L.deriveInsPool(mod, key, buf.cd, buf.delay, 1);
    const params: L.MarketParams = { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 0n, maxMoveBps: 20n, maxOi: 1_000_000n * E6, maxStaleness: stale, minMm: E6, maxFrontBps: front, insuranceAuth: insPool, bufferAuth: bufPool };
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: key, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
      L.createMarket(P, { dex: DEX, market: key, mint, oracleAuth: orc.publicKey, params }),
      L.insInitPool(mod, { payer: O, market: key, dex: DEX, quoteMint: mint, percolatorProgram: P, cooldownSlots: ins.cd, withdrawDelaySlots: ins.delay, poolKind: 0 }),
      L.insInitPool(mod, { payer: O, market: key, dex: DEX, quoteMint: mint, percolatorProgram: P, cooldownSlots: buf.cd, withdrawDelaySlots: buf.delay, poolKind: 1 })], [kp], 600_000);
    return { key, kp, ins, buf, insPool, bufPool, stale };
  };
  const newPfl = async (owner: Keypair, dep: bigint) => { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
      L.initPortfolio(P, { dex: DEX, portfolio: k.publicKey, owner: owner.publicKey }), L.depositCollateral(P, VA, { portfolio: k.publicKey, depositor: O, sourceToken: fTok, amount: dep })], [k, owner]); return k.publicKey; };
  for (const s of SIDES) {
    const owner = Keypair.generate(), oTok = await tok(owner.publicKey);
    const M = await mkMarket(MOD[s], { kind: 0, cd: 0n, delay: 0n }, { kind: 1, cd: 0n, delay: 0n }, 300n);
    const Q = await mkMarket(MOD[s], { kind: 0, cd: 0n, delay: 20n }, { kind: 1, cd: 10n, delay: 0n }, 40n);
    const aliceK = Keypair.generate(), bobK = Keypair.generate();
    side[s] = { mod: MOD[s], owner, oTok, M, Q, alice: { M: await newPfl(aliceK, 1000n * E6), Q: await newPfl(aliceK, 1000n * E6) }, bob: { M: await newPfl(bobK, 1000n * E6), Q: await newPfl(bobK, 1000n * E6) }, aliceK, bobK, rec: {} };
  }
  // owners' token accounts: move $5000 to each owner (the source of their module deposits)
  for (const s of SIDES) await sendTx(conn, funder, [ (await import("@solana/spl-token")).createTransferInstruction(fTok, side[s].oTok, O, 5000n * E6) ]);
  const bed = Object.fromEntries(SIDES.map((s) => [s, { module: side[s].mod.toBase58(), owner: side[s].owner.publicKey.toBase58(), M: side[s].M.key.toBase58(), M_insPool: side[s].M.insPool.toBase58(), M_bufPool: side[s].M.bufPool.toBase58(), Q: side[s].Q.key.toBase58(), Q_insPool: side[s].Q.insPool.toBase58(), Q_bufPool: side[s].Q.bufPool.toBase58() }]));
  fs.writeFileSync(`${OUT}/bed-ins.json`, JSON.stringify({ core: P.toBase58(), dex: DEX.toBase58(), mint: mint.toBase58(), oracle: orc.publicKey.toBase58(), stranger: stranger.publicKey.toBase58(), ...bed }, null, 1) + "\n");
  say(`bed ${JSON.stringify(bed)}`);

  // ------------------------------------------------------------------ helpers
  const mkt = async (k: PublicKey) => L.parseMarket((await acct(conn, k))!);
  const pool = async (k: PublicKey) => L.parseInsPool((await acct(conn, k))!);
  const rec = async (k: PublicKey) => { const b = await acct(conn, k); return b && b.readUInt32LE(0) === L.MAGIC_INS_RECEIPT ? L.parseModuleInsReceipt(b) : null; };
  const base = (s: Side, m: Mk, kind: 0 | 1, owner = side[s].owner.publicKey) => ({ market: m.key, owner, percolatorProgram: P, poolCooldownSlots: kind === 0 ? m.ins.cd : m.buf.cd, poolWithdrawDelaySlots: kind === 0 ? m.ins.delay : m.buf.delay, poolKind: kind });
  const freshRec = async (s: Side) => { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.MODULE_INS_RECEIPT_SIZE), space: L.MODULE_INS_RECEIPT_SIZE, programId: side[s].mod })], [k]); return k; };
  /** a deposit ix (raw-capable: amount may be 0, keys may be patched) */
  const depIx = (s: Side, m: Mk, kind: 0 | 1, receipt: PublicKey, amount: bigint, o: { receiptSigner?: boolean; minShares?: bigint; owner?: PublicKey; src?: PublicKey; patch?: (k: AccountMeta[]) => AccountMeta[]; market?: PublicKey } = {}) => {
    const ix = L.insDeposit(side[s].mod, VA, { ...base(s, m, kind, o.owner), receipt, sourceToken: o.src ?? side[s].oTok, amount: amount === 0n ? 1n : amount, minShares: o.minShares, receiptSigner: o.receiptSigner });
    if (amount === 0n) ix.data.writeBigUInt64LE(0n, 1);
    if (o.market) ix.keys[4] = { ...ix.keys[4], pubkey: o.market };
    if (o.patch) ix.keys = o.patch(ix.keys.map((x) => ({ ...x })));
    return ix;
  };
  const wdIx = (s: Side, m: Mk, kind: 0 | 1, receipt: PublicKey, burn: bigint, o: { minPayout?: bigint; owner?: PublicKey; dest?: PublicKey } = {}) =>
    L.insWithdraw(side[s].mod, VA, { ...base(s, m, kind, o.owner), receipt, destToken: o.dest ?? side[s].oTok, burnShares: burn, minPayout: o.minPayout });
  async function view(s: Side, m: Mk, kind: 0 | 1) { const mm = await mkt(m.key), p = await pool(kind === 0 ? m.insPool : m.bufPool); const I = kind === 0 ? mm.insurance : mm.buffer, F = kind === 0 ? mm.insFronted : 0n; return { I, F, S: p.totalShares, mm, p }; }
  const watchOf = (s: Side, m: Mk, kind: 0 | 1, extra: PublicKey[] = []) => [kind === 0 ? m.insPool : m.bufPool, m.key, DEX, VAULT, side[s].oTok, ...extra];
  async function okDep(id: string, s: Side, what: string, m: Mk, kind: 0 | 1, receipt: Keypair | PublicKey, amount: bigint, o: { fresh?: boolean; minShares?: bigint } = {}) {
    const rk = receipt instanceof Keypair ? receipt.publicKey : receipt;
    const v0 = await view(s, m, kind), r0 = await rec(rk), t0 = await balOf(side[s].oTok), vb0 = await balOf(VAULT);
    const pred = L.insDepositMint(v0.S, { insurance: v0.I, insFronted: v0.F }, amount);
    const r = await att(id, s, what, "OK", [depIx(s, m, kind, rk, amount, { receiptSigner: o.fresh, minShares: o.minShares })], [side[s].owner, ...(receipt instanceof Keypair && o.fresh ? [receipt] : [])]);
    if (r.tag !== "OK") return r;
    const v1 = await view(s, m, kind), r1 = await rec(rk), minted = (r1?.shares ?? 0n) - (r0?.shares ?? 0n);
    const good = pred.ok && minted === pred.minted && v1.S === pred.newTotalShares && v1.I - v0.I === amount && v1.F === v0.F && t0 - (await balOf(side[s].oTok)) === amount && (await balOf(VAULT)) - vb0 === amount;
    row(`${id}.books`, s, good, "minted / totalShares as predicted (insDepositMint at NAV I+F), I +amount, F unchanged, owner token -amount, vault +amount",
      pred.ok ? `minted ${pred.minted}, S ${pred.newTotalShares}` : `pred ${pred.code}`, `minted ${minted}, S ${v0.S} -> ${v1.S}, I ${v0.I} -> ${v1.I}, F ${v0.F} -> ${v1.F}`, undefined, { minted, I0: v0.I, F0: v0.F, S0: v0.S });
    return r;
  }
  async function okWd(id: string, s: Side, what: string, m: Mk, kind: 0 | 1, receipt: PublicKey, burn: bigint, expectPayout?: bigint) {
    const v0 = await view(s, m, kind), r0 = (await rec(receipt))!, t0 = await balOf(side[s].oTok);
    const pred = expectPayout ?? L.insWithdrawPayout(burn, v0.I, v0.S);
    const r = await att(id, s, what, "OK", [wdIx(s, m, kind, receipt, burn)], [side[s].owner]);
    if (r.tag !== "OK") return r;
    const v1 = await view(s, m, kind), r1 = await rec(receipt), paid = (await balOf(side[s].oTok)) - t0;
    const good = paid === pred && v0.I - v1.I === paid && v1.F === v0.F && v0.S - v1.S === burn && (r0.shares - (r1?.shares ?? 0n)) === burn;
    row(`${id}.books`, s, good, "payout exact, I -payout, F unchanged, S -burn, receipt shares -burn", `payout ${pred}`, `payout ${paid}, I ${v0.I} -> ${v1.I}, F ${v0.F} -> ${v1.F}, S ${v0.S} -> ${v1.S}`, undefined, { paid });
    return r;
  }
  async function oracle(m: Mk, px?: bigint) {
    for (let i = 0; i < 14; i++) { const p = px ?? (await mkt(m.key)).markPrice; const r = await sendNoPreflight(conn, funder, [L.updateOracle(P, { market: m.key, oracleAuth: orc.publicKey, price: p })], [orc]);
      if (r.ok) return; const t = outcome(r.err).tag; if (t !== "Custom:104" && t !== "Custom:126") throw new Error(`updateOracle ${name(t)}`); await sleep(450); }
    throw new Error("updateOracle never landed");
  }
  /** fronting: alice long / bob short 10 units at 100, mark +0.20 (2 steps), RefreshLeg alice: posPnl 2.000000 realised from insurance */
  async function front(s: Side, mk: "M" | "Q") {
    const m = side[s][mk], a = side[s].alice[mk], b = side[s].bob[mk];
    await oracle(m, 100n * E6);
    await sendTx(conn, funder, [L.trade(P, { dex: DEX, market: m.key, longPortfolio: a, longOwner: side[s].aliceK.publicKey, shortPortfolio: b, shortOwner: side[s].bobK.publicKey, mode: L.TRADE_MODE.OPEN, qty: 10n * E6 })], [side[s].aliceK, side[s].bobK]);
    for (const px of [100_100_000n, 100_200_000n]) await oracle(m, px);
    const v0 = await view(s, m, 0);
    const sig = await sendTx(conn, funder, [L.refreshLeg(P, { dex: DEX, market: m.key, portfolio: a })]);
    const v1 = await view(s, m, 0);
    row(`FRONT.${mk}`, s, v1.F > 0n && v0.I - v1.I === v1.F - v0.F, `RefreshLeg of the winner (alice long, mark 100.20) fronts from insurance`, "F > 0, I -F", `I ${v0.I} -> ${v1.I}, F ${v0.F} -> ${v1.F}, S ${v1.S}, cumFronted ${v1.mm.cumFronted}`, sig);
  }
  const books = async (id: string) => { const c = await conservation(conn, P, DEX); row(`${id}.V`, "AB", c.ok && c.spl === c.V, "Dex V == SPL == C+I+R+Rew+B", "equal", c.line.replace(/@slot \d+ /, "")); };
  await books("S");

  // ================================================================== F = 0 phase (identical expected)
  for (const s of SIDES) { const { M } = side[s];
    await sendTx(conn, funder, [L.depositInsurance(P, VA, { market: M.key, depositor: O, sourceToken: fTok, amount: 500_000n })]);   // donated I before the first deposit
  }
  for (const s of SIDES) { const { M } = side[s]; const r1 = await freshRec(s); side[s].rec.first = r1.publicKey;
    await att("D2.first-1000", s, "first deposit 1000 atoms (I = 0.5 donated before)", "Custom:103", [depIx(s, M, 0, r1.publicKey, 1000n, { receiptSigner: true })], [side[s].owner, r1], watchOf(s, M, 0, [r1.publicKey]));
    await okDep("D2.first-1001", s, "first deposit 1001 atoms -> minted 1, total = I + 1001", M, 0, r1, 1001n, { fresh: true });
    const v = await view(s, M, 0); row("D2.total", s, v.S === 500_000n + 1001n, "totalShares == donated I + 1001", `${500_000n + 1001n}`, `${v.S}`);
  }
  for (const s of SIDES) { const { M } = side[s]; const r2 = await freshRec(s); side[s].rec.lp = r2.publicKey;
    await okDep("D1.later", s, "kind 0, F = 0: LP deposits $100 to a fresh receipt (minted = floor(a*S/I))", M, 0, r2, 100n * E6, { fresh: true });
  }
  for (const s of SIDES) { const { M } = side[s]; const v = await view(s, M, 0); const p = L.insDepositMint(v.S, { insurance: v.I, insFronted: v.F }, E6); const want = p.ok ? p.minted : 0n;
    await att("D8.minShares+1", s, `17-byte minShares = predicted+1 (${want + 1n})`, "Custom:510", [depIx(s, M, 0, side[s].rec.lp, E6, { minShares: want + 1n })], [side[s].owner], watchOf(s, M, 0, [side[s].rec.lp]));
    await okDep("D8.minShares=", s, `17-byte minShares = predicted (${want})`, M, 0, side[s].rec.lp, E6, { minShares: want });
  }
  // Q market: first + LP deposits while F = 0 (for R1 / W3 later)
  for (const s of SIDES) { const { Q } = side[s];
    const q1 = await freshRec(s); side[s].rec.qfirst = q1.publicKey; await okDep("Q.first", s, "Q ins pool first deposit 1001", Q, 0, q1, 1001n, { fresh: true });
    const q2 = await freshRec(s); side[s].rec.qlp = q2.publicKey; await okDep("Q.lp", s, "Q ins pool LP $100", Q, 0, q2, 100n * E6, { fresh: true });
    const qb = await freshRec(s); side[s].rec.qbuf = qb.publicKey; await okDep("Q.buf", s, "Q buffer pool (cooldown 10) LP $10", Q, 1, qb, 10n * E6, { fresh: true });
  }
  await books("F0");

  // ================================================================== fronting (same sequence on both)
  for (const s of SIDES) await front(s, "M");
  { const a = await view("A", side.A.M, 0), b = await view("B", side.B.M, 0);
    row("EQ.before-D3", "AB", a.I === b.I && a.F === b.F && a.S === b.S && a.F > 0n, "I, F, S equal on A and B with F > 0 (before D5 / D6 / D7 / W1 / D3)", "equal, F > 0", `A I ${a.I} F ${a.F} S ${a.S} | B I ${b.I} F ${b.F} S ${b.S}; cap = floor((I+F)*5000/1e4) = ${((a.I + a.F) * 5000n) / 10_000n}`); }

  // ---- D5 (multi-fault with F > 0): B reports 119 first
  for (const s of SIDES) { const { M } = side[s];
    const fr = await freshRec(s);
    await att("D5.fresh-unsigned", s, "F > 0: fresh receipt NOT signing", s === "A" ? "MissingRequiredSignature" : "Custom:119", [depIx(s, M, 0, fr.publicKey, E6, { receiptSigner: false })], [side[s].owner], watchOf(s, M, 0, [fr.publicKey]));
    await att("D5.foreign-receipt", s, "F > 0: the LP's receipt deposited by a stranger (owner mismatch)", ["!OK"], [depIx(s, M, 0, side[s].rec.lp, E6, { owner: stranger.publicKey, src: sTok })], [stranger], watchOf(s, M, 0, [side[s].rec.lp]));
    await att("D5.minShares-high", s, "F > 0: minShares far above the mint", s === "A" ? "Custom:510" : "Custom:119", [depIx(s, M, 0, side[s].rec.lp, E6, { minShares: 10n ** 15n })], [side[s].owner], watchOf(s, M, 0, [side[s].rec.lp]));
  }
  // ---- D6 (F > 0, faults checked BEFORE the gate): same code on A and B
  for (const s of SIDES) { const { M, Q } = side[s];
    await att("D6.unsigned-owner", s, "F > 0: owner not signing", "MissingRequiredSignature", [depIx(s, M, 0, side[s].rec.lp, E6, { patch: (k) => { k[2].isSigner = false; return k; } })], [], watchOf(s, M, 0, [side[s].rec.lp]));
    await att("D6.amount-0", s, "F > 0: amount 0", "Custom:103", [depIx(s, M, 0, side[s].rec.lp, 0n)], [side[s].owner], watchOf(s, M, 0, [side[s].rec.lp]));
    await att("D6.other-market", s, "F > 0: the Q market in the M pool's market slot", "!OK", [depIx(s, M, 0, side[s].rec.lp, E6, { market: Q.key })], [side[s].owner], watchOf(s, M, 0, [side[s].rec.lp]));
  }
  // ---- D7 kind 1 with F > 0: OK on both
  for (const s of SIDES) { const { M } = side[s]; const kb = await freshRec(s); side[s].rec.buf = kb.publicKey;
    await okDep("D7.buffer-first", s, "F > 0: kind-1 (buffer) first deposit $5", M, 1, kb, 5n * E6, { fresh: true });
    await okDep("D7.buffer-more", s, "F > 0: kind-1 top-up $1", M, 1, kb.publicKey, E6);
  }
  // ---- W1 withdraw with F > 0 (delay 0): floor(b*I/S), F unchanged
  for (const s of SIDES) { const { M } = side[s]; const r = (await rec(side[s].rec.lp))!;
    await okWd("W1.withdraw-F>0", s, "F > 0: burn 10% of the LP's shares (cash only)", M, 0, side[s].rec.lp, r.shares / 10n);
  }
  { const a = await view("A", side.A.M, 0), b = await view("B", side.B.M, 0);
    row("EQ.at-D3", "AB", a.I === b.I && a.F === b.F && a.S === b.S, "I, F, S still equal right before D3", "equal", `A I ${a.I} F ${a.F} S ${a.S} | B I ${b.I} F ${b.F} S ${b.S}`); }
  // ---- D3 (DIFFER): kind 0, 0 < F <= cap
  for (const s of SIDES) { const { M } = side[s]; const v = await view(s, M, 0); const cap = ((v.I + v.F) * 5000n) / 10_000n;
    if (s === "A") await okDep("D3.deposit-F<=cap", s, `kind 0 with 0 < F (${v.F}) <= cap (${cap}): LP $10`, M, 0, side[s].rec.lp, 10n * E6);
    else await att("D3.deposit-F<=cap", s, `kind 0 with 0 < F (${v.F}) <= cap (${cap}): LP $10`, "Custom:119", [depIx(s, M, 0, side[s].rec.lp, 10n * E6)], [side[s].owner], watchOf(s, M, 0, [side[s].rec.lp]));
  }
  // ---- D4 (DIFFER): withdraw I until F*1e4 > (I+F)*5000, then deposit
  for (const s of SIDES) { const { M } = side[s];
    for (let i = 0; i < 4; i++) { const v = await view(s, M, 0); if (v.F * 10_000n > (v.I + v.F) * 5000n) break;
      const r = (await rec(side[s].rec.lp))!; if (r.shares === 0n) break;
      await okWd(`D4.drain.${i}`, s, "withdraw the LP's shares until F > cap", M, 0, side[s].rec.lp, r.shares);
    }
    const v = await view(s, M, 0); const cap = ((v.I + v.F) * 5000n) / 10_000n;
    row("D4.state", s, v.F > cap, "F > cap reached", "F > cap", `I ${v.I} F ${v.F} cap ${cap} S ${v.S}`);
    await att("D4.deposit-F>cap", s, `kind 0 with F (${v.F}) > cap (${cap}): $1 to the owner's existing (first) receipt`, s === "A" ? "Custom:103" : "Custom:119", [depIx(s, M, 0, side[s].rec.first, E6)], [side[s].owner], watchOf(s, M, 0, [side[s].rec.first]));
  }
  // ---- W2 full burn then Close -> rent to the owner (the LP receipt is empty after D4's drain)
  for (const s of SIDES) { const r = await rec(side[s].rec.lp); const rentL = (await conn.getAccountInfo(side[s].rec.lp, "confirmed"))!.lamports, l0 = await conn.getBalance(side[s].owner.publicKey, "confirmed");
    const x = await att("W2.close", s, `CloseReceipt of the emptied LP receipt (shares ${r?.shares})`, "OK", [L.insCloseReceipt(side[s].mod, { receipt: side[s].rec.lp, owner: side[s].owner.publicKey })], [side[s].owner]);
    const ai = await conn.getAccountInfo(side[s].rec.lp, "confirmed");
    row("W2.rent", s, x.tag === "OK" && (await conn.getBalance(side[s].owner.publicKey, "confirmed")) - l0 === rentL && !ai, "receipt rent -> owner, receipt gone", `+${rentL}`, `+${(await conn.getBalance(side[s].owner.publicKey, "confirmed")) - l0}, ${ai ? "still there" : "gone"}`);
  }
  // ---- D10 (+ D9): the loser repays -> F = 0 (cumFronted > 0) -> kind-0 deposits reopen on B
  for (const s of SIDES) { const { M } = side[s];
    await oracle(M);
    const sig = await sendTx(conn, funder, [L.refreshLeg(P, { dex: DEX, market: M.key, portfolio: side[s].bob.M })]);
    const v = await view(s, M, 0);
    row("D10.repaid", s, v.F === 0n && v.mm.cumFronted > 0n && v.mm.cumRepaid > 0n, "RefreshLeg of the loser repays the front", "F 0, cumFronted > 0", `I ${v.I} F ${v.F} cumFronted ${v.mm.cumFronted} cumRepaid ${v.mm.cumRepaid}`, sig);
    const nr = await freshRec(s); side[s].rec.after = nr.publicKey;
    await okDep("D10.deposit-reopened", s, "kind 0 after the repay (F 0, cumFronted > 0 = D9 shape): fresh receipt $2", M, 0, nr, 2n * E6, { fresh: true });
    await okDep("D9.topup", s, "kind 0 top-up $1 with insFronted 0 and cumFronted > 0", M, 0, nr.publicKey, E6);
  }
  await books("D");

  // ================================================================== Q: R1 (queue) with F > 0, W3, C1, D6 status
  for (const s of SIDES) await front(s, "Q");
  for (const s of SIDES) { const { Q } = side[s]; const r = (await rec(side[s].rec.qlp))!;
    const v = await view(s, Q, 0); const capPred = L.insRequestExitCap(r.shares, v.S, { insurance: v.I, insFronted: v.F });
    await att("R1.request", s, "RequestWithdraw all of the Q LP receipt with F > 0", "OK", [L.insRequestWithdraw(side[s].mod, { ...base(s, Q, 0), receipt: side[s].rec.qlp, shares: r.shares })], [side[s].owner]);
    const r1 = (await rec(side[s].rec.qlp))!;
    row("R1.request.cap", s, r1.exitCapPayout === capPred && r1.pendingWithdrawShares === r.shares && capPred > L.insWithdrawPayout(r.shares, v.I, v.S), "exitCap = floor(shares*(I+F)/S) (includes F), pending = shares", `cap ${capPred}`, `cap ${r1.exitCapPayout} pending ${r1.pendingWithdrawShares} unlock ${r1.withdrawUnlockSlot}`);
    await att("R1.request-again", s, "a second RequestWithdraw while pending", "Custom:514", [L.insRequestWithdraw(side[s].mod, { ...base(s, Q, 0), receipt: side[s].rec.qlp, shares: 1n })], [side[s].owner], [side[s].rec.qlp]);
    await att("R1.withdraw-early", s, "Withdraw before the unlock slot", "Custom:513", [wdIx(s, Q, 0, side[s].rec.qlp, r.shares)], [side[s].owner], watchOf(s, Q, 0, [side[s].rec.qlp]));
  }
  for (const s of SIDES) { const r = (await rec(side[s].rec.qlp))!; await waitSlot(r.withdrawUnlockSlot + 1n); }
  for (const s of SIDES) { const { Q } = side[s]; const r = (await rec(side[s].rec.qlp))!; const v = await view(s, Q, 0);
    const half = r.pendingWithdrawShares / 2n, live = L.insWithdrawPayout(half, v.I, v.S), capd = (half * r.exitCapPayout) / r.pendingWithdrawShares;
    await okWd("R1.withdraw-matured", s, "Withdraw half after the unlock: min(live cash, cap share)", Q, 0, side[s].rec.qlp, half, live < capd ? live : capd);
  }
  for (const s of SIDES) { const { Q } = side[s];
    const x = await att("R1.cancel", s, "CancelWithdraw", "OK", [L.insCancelWithdraw(side[s].mod, { receipt: side[s].rec.qlp, owner: side[s].owner.publicKey })], [side[s].owner]);
    const r = (await rec(side[s].rec.qlp))!, slot = (await conn.getTransaction(x.sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }))?.slot;
    row("R1.cancel.state", s, r.pendingWithdrawShares === 0n && r.exitCapPayout === 0n && BigInt(slot ?? -1) === r.startSlot, "queue zeroed, startSlot = the cancel slot", `pending 0 cap 0 startSlot ${slot}`, `pending ${r.pendingWithdrawShares} cap ${r.exitCapPayout} startSlot ${r.startSlot}`);
    await att("R1.withdraw-after-cancel", s, "Withdraw after Cancel", "Custom:511", [wdIx(s, Q, 0, side[s].rec.qlp, 1n)], [side[s].owner], watchOf(s, Q, 0, [side[s].rec.qlp]));
  }
  // ---- W3 cooldown / minPayout / burn > shares / wrong owner
  for (const s of SIDES) { const { Q, M } = side[s];
    await okDep("W3.buf-deposit", s, "Q buffer pool (cooldown 10): top-up $1 (restarts the cooldown)", Q, 1, side[s].rec.qbuf, E6);
    const rb = (await rec(side[s].rec.qbuf))!;
    await att("W3.cooldown", s, "Q buffer pool: Withdraw right after the deposit (cooldown 10)", "Custom:505", [wdIx(s, Q, 1, side[s].rec.qbuf, rb.shares / 2n)], [side[s].owner], watchOf(s, Q, 1, [side[s].rec.qbuf]));
    const ra = (await rec(side[s].rec.after))!; const v = await view(s, M, 0); const pay = L.insWithdrawPayout(ra.shares / 2n, v.I, v.S);
    await att("W3.minPayout", s, `M ins pool: Withdraw with minPayout = payout+1 (${pay + 1n})`, "Custom:515", [wdIx(s, M, 0, side[s].rec.after, ra.shares / 2n, { minPayout: pay + 1n })], [side[s].owner], watchOf(s, M, 0, [side[s].rec.after]));
    await att("W3.burn>shares", s, "M ins pool: burn shares + 1", "!OK", [wdIx(s, M, 0, side[s].rec.after, ra.shares + 1n)], [side[s].owner], watchOf(s, M, 0, [side[s].rec.after]));
    await att("W3.wrong-owner", s, "M ins pool: a stranger withdraws from the receipt", "!OK", [wdIx(s, M, 0, side[s].rec.after, 1n, { owner: stranger.publicKey, dest: sTok })], [stranger], watchOf(s, M, 0, [side[s].rec.after]));
  }
  // ---- C1 Close with shares > 0 / unsigned
  for (const s of SIDES) {
    await att("C1.close-shares>0", s, "CloseReceipt with shares > 0", "Custom:509", [L.insCloseReceipt(side[s].mod, { receipt: side[s].rec.after, owner: side[s].owner.publicKey })], [side[s].owner], [side[s].rec.after]);
    const ix = L.insCloseReceipt(side[s].mod, { receipt: side[s].rec.after, owner: side[s].owner.publicKey }); ix.keys[1] = { ...ix.keys[1], isSigner: false };
    await att("C1.close-unsigned", s, "CloseReceipt with the owner not signing", "MissingRequiredSignature", [ix], [], [side[s].rec.after]);
  }
  // ---- U1 unknown op / empty data
  for (const s of SIDES) {
    await att("U1.op6", s, "module op 6", "!OK", [new TransactionInstruction({ programId: side[s].mod, keys: [], data: Buffer.from([6]) })], []);
    await att("U1.empty", s, "module empty data", "!OK", [new TransactionInstruction({ programId: side[s].mod, keys: [], data: Buffer.alloc(0) })], []);
  }
  // ---- D6 status: wind the Q market down (F > 0 still outstanding), deposit kind 0 -> 101 on both (status before the gate)
  { let mq = await mkt(side.B.Q.key); const last = [await mkt(side.A.Q.key), mq].reduce((x, y) => (x.lastOracleSlot > y.lastOracleSlot ? x : y)).lastOracleSlot;
    await waitSlot(last + side.A.Q.stale + 2n);
    for (const s of SIDES) { const { Q } = side[s];
      await att("D6.winddown", s, "StartWindDown of Q (stale)", "OK", [L.startWindDown(P, { market: Q.key })], []);
      const v = await view(s, Q, 0);
      await att("D6.status", s, `kind 0 deposit on the WINDDOWN Q market (F ${v.F} > 0)`, "Custom:101", [depIx(s, Q, 0, side[s].rec.qlp, E6)], [side[s].owner], watchOf(s, Q, 0, [side[s].rec.qlp]));
    } }
  // ---- D6 marketId: close an empty market and recreate it at the same address (new marketId) -> 110
  for (const s of SIDES) {
    const kp = Keypair.generate();
    const R = await mkMarket(side[s].mod, { kind: 0, cd: 0n, delay: 0n }, { kind: 1, cd: 0n, delay: 0n }, 10n, kp, 0n);
    const m0 = await mkt(R.key); await waitSlot(m0.lastOracleSlot + 13n);
    await sendTx(conn, funder, [L.startWindDown(P, { market: R.key })]); await sendTx(conn, funder, [L.resolveMarket(P, { dex: DEX, market: R.key })]);
    await sendTx(conn, funder, [L.closeAccount(P, { account: R.key, authority: O, destination: O })]);
    const params: L.MarketParams = { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 0n, maxMoveBps: 20n, maxOi: 1_000_000n * E6, maxStaleness: 10n, minMm: E6, insuranceAuth: R.insPool, bufferAuth: R.bufPool };
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: R.key, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }), L.createMarket(P, { dex: DEX, market: R.key, mint, oracleAuth: orc.publicKey, params })], [kp]);
    const m1 = await mkt(R.key), p = await pool(R.insPool);
    const fr = await freshRec(s);
    await att("D6.marketId", s, `deposit via the pool bound to marketId ${p.marketId}; the market at that address was re-created as id ${m1.marketId}`, "Custom:110", [depIx(s, R, 0, fr.publicKey, 2000n, { receiptSigner: true })], [side[s].owner, fr], watchOf(s, R, 0, [fr.publicKey]));
  }
  await books("END");
  say(`DONE: ${pass} pass, ${fail} fail; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { say(`ABORT: ${L.maskSecrets(String(e?.stack ?? e))}`); save(); process.exit(2); });
