/** DEVNET ONLY. LIVENESS-GATE rehearsal (percolator-lean b0a15c8; scripts/_lg.sh): a copy of scripts/_ub-devnet.ts (the
 *  user-behaviors journey, third-party wallets) plus the phases that run OUR exit of every fund type after the upgrade
 *  authorities are burned: "us" = the deployer (funder key: cross prize, canary, vault receipt, insurance + buffer receipts),
 *  "liq" = the liquidator key (its takeover portfolio). Phases our-normal | our-enter | our-wd-exit (LG_ROUND = row prefix).
 *  Original header: "Normal user behaviors" journey on a FRESH devnet bed of percolator-lean 864fb73 (scripts/_ub-deploy.ts:
 *  round-11-shaped, mock-Pyth feeds through the oracle adapter, the production liquidator, the price driver).
 *  Six fresh user wallets act through the client builders exactly as a user would: every user signs (and, except where
 *  noted, pays for) its own transactions. The funder only mints test USDC and sends SOL to the five "inside" users;
 *  the OUTSIDER (olga) gets SOL from the devnet faucet and nothing from the funder but test USDC (the mint is ours).
 *
 *    _ub-devnet.ts <phase> [args]     phases: users | trader | outsider | lp | pools | reward | misuse | victim | winddown-open
 *                                     | winddown | final | inv | row <id> <text>
 *  Every step is a row in $UB_OUT/rows.jsonl: { id, user, what, ok, code, sig, before, after, inv } where inv is the
 *  invariant check made after the step from ONE getMultipleAccounts (one slot): V == SPL == C+I+R+F+B, Σ portfolio
 *  (capital + lockedMm) == C (checkDexInvariants), each pool's totalShares == Σ receipts + 1000 dead, the vault's
 *  totalShares == Σ receipts + 1000 dead and totalPendingShares == Σ queued, each reward quote vault's SPL ==
 *  activeQuote + rolloverQuote + pendingClaims. Refusals are SENT without preflight: the on-chain code is recorded.
 *  Resumable: a step whose id is already recorded ok in $UB_OUT/state.json is skipped.
 *  Env: R9_MANIFEST, R9_KEY_DIR, SOLANA_RPC_URL (via scripts/_ub.sh), UB_OUT. */
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import {
  NATIVE_MINT, createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction, getAssociatedTokenAddressSync, mintTo, getOrCreateAssociatedTokenAccount,
} from "@solana/spl-token";
import * as fs from "fs";
import {
  assertCluster, deriveDexVault, parseMarket, parsePortfolio, parseDex, parseAdapterConfig, parsePvVault, parsePvReceipt, parseInsPool, parseModuleInsReceipt, parseRewardCfg, parseEpochState,
  checkDexInvariants, withLegRefresh, legCloseCapExact, refreshLeg, refreshLegProbe, depositCollateral, withdrawCollateral, initPortfolio, closeAccount, oracleAmmTradeFresh, clearDeadLeg, startWindDown, resolveMarket, claimResolved,
  pvDeposit, pvWithdraw, pvRequestWithdraw, pvCancelWithdraw, pvRequestVaultAmmExit, pvCancelVaultAmmExit, pvLiveMarkIxs, pvQueuedPayout,
  insDeposit, insWithdraw, insRequestWithdraw, insCancelWithdraw, insCloseReceipt, insQueuedWithdrawPayout, deriveInsPool,
  rewardStartEpoch, rewardSubmitBid, rewardSettleEpoch, rewardClaimQuote,
  PORTFOLIO_SIZE, PV_RECEIPT_SIZE, MODULE_INS_RECEIPT_SIZE, INS_POOL_SIZE, PV_VAULT_SIZE, EPOCH_SIZE_V2, BIDDER_SIZE, REWARD_CFG_SIZE, SIDE, TRADE_MODE, POS_SCALE, DEAD_INS_SHARES, DEAD_PV_SHARES, MARKET_SIZE,
  maskSecrets, type Portfolio, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, sendNoPreflight, simulate, acct, readManifest, keypairFile, sleep, customCode, errName, legRaw } from "./_lean-lib.js";
import { pythCranker, mockFeedFor } from "./_r9-liq9-mock.js";

const MANI = process.env.R9_MANIFEST!, KEY_DIR = process.env.R9_KEY_DIR!, OUT = process.env.UB_OUT!;
if (!MANI || !KEY_DIR || !OUT) throw new Error("R9_MANIFEST / R9_KEY_DIR / UB_OUT not set (use scripts/_ub.sh)");
const mani = readManifest(MANI);
if (!String(mani.cluster).startsWith("devnet")) throw new Error(`${MANI} is not a devnet manifest`);
const conn = makeConn(process.env.SOLANA_RPC_URL!), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc), AMM = new PublicKey(mani.oracleAmmMatcher);
const RM = new PublicKey(mani.rewardModule), INSM = new PublicKey(mani.insuranceModule);
const vi = mani.ammVault.vault, PV = new PublicKey(vi.program), VAULT = new PublicKey(vi.state), LP = new PublicKey(vi.portfolio), CTX = new PublicKey(mani.ammVault.ctx);
const DEXV = deriveDexVault(P, DEX)[0], VA: VaultAccounts = { dex: DEX, mint: MINT, vault: DEXV };
const SYMS = ["BTC", "ETH"] as const;
const LG_ROUND = process.env.LG_ROUND ?? "n";   // row-id prefix of our exit phases (normal pass "n", wind-down pass "w") type Sym = (typeof SYMS)[number];
const MK = (s: string) => new PublicKey(mani.markets[s].market), CFG = (s: string) => new PublicKey(mani.markets[s].adapterCfg), FEED = (s: string) => mockFeedFor(s);
const INS = (s: string) => mani.markets[s].insuranceAuth, BUF = (s: string) => mani.markets[s].bufferAuth;   // module mode: the pool PDAs
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${maskSecrets(l)}`);
const J = (x: any) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v));

// ------------------------------------------------------------------ state + rows
fs.mkdirSync(OUT, { recursive: true });
const STATE = `${OUT}/state.json`, ROWS = `${OUT}/rows.jsonl`;
const st: any = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { done: {}, acc: {} };
const save = () => { fs.writeFileSync(`${STATE}.tmp`, J(st) + "\n"); fs.renameSync(`${STATE}.tmp`, STATE); };
const RETRY = process.env.UB_RETRY ? new RegExp(process.env.UB_RETRY) : null;
const done = (id: string) => st.done[id] !== undefined && !(RETRY && RETRY.test(id) && !st.done[id].ok);
function row(r: any) { fs.appendFileSync(ROWS, J({ at: new Date().toISOString(), ...r }) + "\n"); st.done[r.id] = { ok: r.ok, code: r.code ?? null, sig: r.sig ?? null }; save(); }

// ------------------------------------------------------------------ users
const NAMES = ["tom", "olga", "vic", "lena", "ben", "wes"] as const; type Name = (typeof NAMES)[number] | "us" | "liq";
const user = (n: Name) => n === "us" ? funder : n === "liq" ? loadKp(`${KEY_DIR}/liquidator.json`) : keypairFile(`${KEY_DIR}/ub-${n}.json`, true).kp;
const tokOf = (k: PublicKey) => getAssociatedTokenAddressSync(MINT, k);
const accKey = (name: string): Keypair => { const p = `${KEY_DIR}/ub-acc-${name}.json`; return keypairFile(p, true).kp; };

// ------------------------------------------------------------------ invariants (one slot)
async function gpaKeys(program: PublicKey, size: number): Promise<PublicKey[]> {
  const r = await conn.getProgramAccounts(program, { commitment: "confirmed", dataSlice: { offset: 0, length: 0 }, filters: [{ dataSize: size }] });
  return r.map((x) => x.pubkey);
}
async function inv(): Promise<{ ok: boolean; slot: number; line: string; problems: string[] }> {
  const [mkts, pfls, pools, insRc, pvRc, rcfgs] = await Promise.all([gpaKeys(P, MARKET_SIZE), gpaKeys(P, PORTFOLIO_SIZE), gpaKeys(INSM, INS_POOL_SIZE), gpaKeys(INSM, MODULE_INS_RECEIPT_SIZE), gpaKeys(PV, PV_RECEIPT_SIZE), gpaKeys(RM, REWARD_CFG_SIZE)]);
  const rcfgData = await conn.getMultipleAccountsInfo(rcfgs, "confirmed");
  const qvs = rcfgData.map((a) => (a && a.data.readUInt32LE(0) !== 0 ? parseRewardCfg(Buffer.from(a.data)).quoteVault : null)).filter((x): x is PublicKey => !!x);
  const keys = [DEX, DEXV, VAULT, ...mkts, ...pfls, ...pools, ...insRc, ...pvRc, ...rcfgs, ...qvs];
  if (keys.length > 100) throw new Error(`inv: ${keys.length} accounts > 100 (split the read)`);
  const r = await conn.getMultipleAccountsInfoAndContext(keys, "confirmed"), slot = r.context.slot, b = r.value.map((a) => (a ? Buffer.from(a.data) : null));
  let i = 0; const take = (n: number) => { const s = b.slice(i, i + n); i += n; return s; };
  const [dexB, dexVB, vaultB] = take(3), mB = take(mkts.length), pB = take(pfls.length), poolB = take(pools.length), irB = take(insRc.length), prB = take(pvRc.length), rcB = take(rcfgs.length), qvB = take(qvs.length);
  const problems: string[] = [];
  const dex = parseDex(dexB!), spl = dexVB!.readBigUInt64LE(64);
  const safe = <T>(f: (b: Buffer) => T) => (x: Buffer | null): T[] => { if (!x) return []; try { return [f(x)]; } catch { return []; } };
  const markets = mB.flatMap(safe(parseMarket));
  const portfolios = pB.flatMap(safe(parsePortfolio)).filter((p) => p.dex.equals(DEX));
  const rep = checkDexInvariants(dex, spl, markets.filter((m) => m.dex.equals(DEX)), portfolios);
  problems.push(...rep.problems);
  // pools
  const live = (x: Buffer | null) => x && x.readUInt32LE(0) !== 0 && x.readUInt32LE(0) !== 0x44414544;
  const recs = irB.filter(live).map((x) => { try { return parseModuleInsReceipt(x!); } catch { return null; } }).filter((x) => !!x) as ReturnType<typeof parseModuleInsReceipt>[];
  pools.forEach((k, j) => {
    const x = poolB[j]; if (!live(x)) return;
    const pool = parseInsPool(x!), sum = recs.filter((rc) => rc.pool.equals(k)).reduce((a, rc) => a + rc.shares, 0n);
    if (pool.totalShares !== 0n && pool.totalShares !== sum + DEAD_INS_SHARES) problems.push(`pool ${k.toBase58().slice(0, 6)} totalShares ${pool.totalShares} != Σ receipts ${sum} + ${DEAD_INS_SHARES}`);
    for (const rc of recs.filter((rc) => rc.pool.equals(k))) if (rc.pendingWithdrawShares > rc.shares) problems.push(`ins receipt pending ${rc.pendingWithdrawShares} > shares ${rc.shares}`);
  });
  // vault
  const v = parsePvVault(vaultB!), pvr = prB.filter(live).map((x) => { try { return parsePvReceipt(x!); } catch { return null; } }).filter((x) => !!x && x.vault.equals(VAULT)) as ReturnType<typeof parsePvReceipt>[];
  const vs = pvr.reduce((a, rc) => a + rc.shares, 0n), vq = pvr.reduce((a, rc) => a + rc.pendingWithdrawShares, 0n);
  if (v.totalShares !== 0n && v.totalShares !== vs + DEAD_PV_SHARES) problems.push(`vault totalShares ${v.totalShares} != Σ receipts ${vs} + ${DEAD_PV_SHARES}`);
  if (v.totalPendingShares !== vq) problems.push(`vault totalPendingShares ${v.totalPendingShares} != Σ queued ${vq}`);
  // reward
  let qi = 0; const rewLines: string[] = [];
  rcfgs.forEach((k, j) => {
    const x = rcB[j]; if (!x || x.readUInt32LE(0) === 0) return;
    const c = parseRewardCfg(x), q = qvB[qi++]!.readBigUInt64LE(64), want = c.activeQuote + c.rolloverQuote + c.pendingClaims;
    rewLines.push(`rew ${k.toBase58().slice(0, 4)} qv=${U(q)} act+roll+pend=${U(want)}`);
    if (q !== want) problems.push(`reward ${k.toBase58().slice(0, 6)}: quoteVault SPL ${q} != active ${c.activeQuote} + rollover ${c.rolloverQuote} + pendingClaims ${c.pendingClaims}`);
  });
  const line = `@${slot} V=${U(dex.vaultBalance)} SPL=${U(spl)} C=${U(dex.totalCapital)} I=${U(dex.totalInsurance)} R=${U(dex.totalResidual)} F=${U(dex.totalRewards)} B=${U(dex.totalBuffer)} | ${portfolios.length} pfl, ${recs.length} ins rc, vault ${pvr.length} rc shares ${v.totalShares} pend ${v.totalPendingShares} | ${rewLines.join("; ")}`;
  return { ok: problems.length === 0, slot, line, problems };
}

// ------------------------------------------------------------------ balances
async function bal(n: Name) {
  const k = user(n).publicKey, [a, t] = await conn.getMultipleAccountsInfo([k, tokOf(k)], "confirmed");
  return { sol: BigInt(a?.lamports ?? 0), usdc: t ? Buffer.from(t.data).readBigUInt64LE(64) : 0n };
}

// ------------------------------------------------------------------ send helpers
type Build = () => Promise<TransactionInstruction[]>;
/** a step the user expects to land: built fresh on every attempt (live-mark retries on 126/106/122) */
async function step(id: string, n: Name, what: string, build: Build, extra: Keypair[] = [], o: { payer?: Keypair; cu?: number; note?: (r: any) => Promise<any> } = {}): Promise<boolean> {
  if (done(id)) { say(`skip ${id} (recorded)`); return st.done[id].ok; }
  await assertCluster(conn, "devnet");
  const kp = user(n), before = await bal(n);
  let sig: string | null = null, code: number | null = null, err: string | null = null;
  for (let i = 0; ; i++) {
    try { sig = await sendTx(conn, o.payer ?? kp, await build(), [kp, ...extra].filter((k, j, a) => a.findIndex((x) => x.publicKey.equals(k.publicKey)) === j && !(o.payer ?? kp).publicKey.equals(k.publicKey)), o.cu ?? 1_000_000); break; }
    catch (e) { code = customCode(e); err = errName(e); if (i < 4 && (code === 126 || code === 106 || code === 122 || /Blockhash|block height|429|timed out/i.test(String(e)))) { await sleep(1500); continue; } break; }
  }
  const after = await bal(n), iv = await inv(), extraInfo = o.note ? await o.note({ sig }) : undefined;
  const ok = sig !== null;
  row({ id, user: n, what, ok, sig, code: ok ? null : code, err: ok ? null : err, before, after, dUsdc: after.usdc - before.usdc, dSol: after.sol - before.sol, inv: iv.line, invOk: iv.ok, invProblems: iv.problems, info: extraInfo });
  say(`${ok ? "OK  " : "FAIL"} ${id} [${n}] ${what} ${ok ? sig : `-> ${err}`} | dUSDC ${U(after.usdc - before.usdc)} | inv ${iv.ok ? "ok" : "BAD " + iv.problems.join("; ")}`);
  return ok;
}
/** a step the user might get wrong: SENT without preflight, the on-chain result recorded (expected code noted) */
async function attempt(id: string, n: Name, what: string, expect: string, build: Build, extra: Keypair[] = [], payer?: Keypair) {
  if (done(id)) { say(`skip ${id} (recorded)`); return st.done[id]; }
  await assertCluster(conn, "devnet");
  const kp = user(n), before = await bal(n);
  const r = await sendNoPreflight(conn, payer ?? kp, await build(), [kp, ...extra].filter((k) => !(payer ?? kp).publicKey.equals(k.publicKey)), 1_000_000);
  const after = await bal(n), iv = await inv();
  row({ id, user: n, what, expect, ok: r.ok, landed: r.ok, sig: r.sig, code: r.code, err: r.err, before, after, dUsdc: after.usdc - before.usdc, dSol: after.sol - before.sol, inv: iv.line, invOk: iv.ok, invProblems: iv.problems });
  say(`${r.ok ? "LANDED " : "REFUSED"} ${id} [${n}] ${what} (expect ${expect}) code=${r.code ?? r.err} ${r.sig} | dUSDC ${U(after.usdc - before.usdc)} | inv ${iv.ok ? "ok" : "BAD " + iv.problems.join("; ")}`);
  return r;
}

// ------------------------------------------------------------------ chain helpers
const openOf = (p: Portfolio) => p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
const pfl = async (k: PublicKey) => parsePortfolio((await acct(conn, k))!);
const mkt = async (s: string) => parseMarket((await acct(conn, MK(s)))!);
const symOfMarket = (m: PublicKey) => SYMS.find((s) => MK(s).equals(m))!;
const crankers = new Map<string, ReturnType<typeof pythCranker>>();
const cranker = (s: string) => { let c = crankers.get(s); if (!c) { c = pythCranker(conn, funder, { adapter: ADP, adapterCfg: CFG(s), percolator: P, market: MK(s), feedId: mani.markets[s].feedId ?? mani.pythOracle?.markets?.[s]?.feedId, symbol: s, log: () => undefined }); crankers.set(s, c); } return c; };
/** the user's own oracle update (adapter Crank of the mock feed's current price) for the vault's live-mark rules */
async function liveMark(syms: Sym[]): Promise<TransactionInstruction[]> {
  let last = 0n;
  for (const s of syms) { const r = await cranker(s).crank(); if (r.market.lastOracleSlot > last) last = r.market.lastOracleSlot; }
  for (let k = 0; k < 40 && BigInt(await conn.getSlot("confirmed")) <= last; k++) await sleep(250);
  return pvLiveMarkIxs(ADP, P, syms.map((s) => ({ market: MK(s), adapterCfg: CFG(s), feed: FEED(s) })));
}
/** RefreshLeg of every open leg of every non-vault portfolio, then of the vault's legs (the vault's NAV rules) */
async function vaultRefreshIxs(): Promise<{ ixs: TransactionInstruction[]; legs: PublicKey[] }> {
  const keys = await gpaKeys(P, PORTFOLIO_SIZE), infos = await conn.getMultipleAccountsInfo(keys, "confirmed"), ixs: TransactionInstruction[] = [], others: TransactionInstruction[] = [], skipped: string[] = [];
  let legs: PublicKey[] = [];
  keys.forEach((k, j) => {
    const x = infos[j]; if (!x || x.data.readUInt32LE(0) === 0) return;
    let p: Portfolio; try { p = parsePortfolio(Buffer.from(x.data)); } catch { return; }
    if (!p.dex.equals(DEX)) return;
    if (k.equals(LP)) { legs = openOf(p).map((l) => l.market); return; }
    for (const l of openOf(p)) others.push(refreshLeg(P, { dex: DEX, market: l.market, portfolio: k }));
  });
  // a counterparty's RefreshLeg that would fail on its own (e.g. 107 on a bankrupt, unliquidated leg) is left out: the
  // vault needs only ITS legs fresh; the others only realise PnL into it
  for (const ix of others) { const r = await simulate(conn, O, [ix]); if (r.ok) ixs.push(ix); else skipped.push(`${ix.keys[2].pubkey.toBase58().slice(0, 6)}:${r.code ?? r.name}`); }
  if (skipped.length) say(`  vault refresh: skipped counterparty refreshes that fail alone: ${skipped.join(", ")}`);
  for (const m of legs) ixs.push(refreshLeg(P, { dex: DEX, market: m, portfolio: LP }));
  return { ixs, legs };
}
const vaultLegSyms = async () => openOf(await pfl(LP)).map((l) => symOfMarket(l.market));
async function vaultDepositIxs(n: Name, receipt: PublicKey, fresh: boolean, amount: bigint, minSharesOut?: bigint): Promise<TransactionInstruction[]> {
  const syms = await vaultLegSyms(), lm = await liveMark(syms), { ixs, legs } = await vaultRefreshIxs(), kp = user(n);
  const pre = fresh ? [SystemProgram.createAccount({ fromPubkey: kp.publicKey, newAccountPubkey: receipt, lamports: await conn.getMinimumBalanceForRentExemption(PV_RECEIPT_SIZE), space: PV_RECEIPT_SIZE, programId: PV })] : [];
  const spotAlign = legs.length ? { ammCtx: CTX, feeds: legs.map((m) => FEED(symOfMarket(m))) } : undefined;
  return [...lm, ...ixs, ...pre, pvDeposit(PV, VA, { vault: VAULT, receipt, owner: kp.publicKey, vaultPortfolio: LP, percolatorProgram: P, sourceToken: tokOf(kp.publicKey), amount, receiptSigner: fresh, openLegMarkets: legs, spotAlign, minSharesOut })];
}
async function vaultRequestIxs(n: Name, receipt: PublicKey, shares: bigint) {
  const syms = await vaultLegSyms(), active = (await Promise.all(syms.map(mkt))).some((m) => m.status === 0);
  const lm = active ? await liveMark(syms) : [], { ixs, legs } = await vaultRefreshIxs();
  return [...lm, ...ixs, pvRequestWithdraw(PV, { vault: VAULT, receipt, owner: user(n).publicKey, vaultPortfolio: LP, percolatorProgram: P, shares, openLegMarkets: legs })];
}
/** b0a15c8 (#113): an open vault's WithdrawVault carries ctx + one feed per leg market; each ACTIVE market's mark must
 *  equal its feed (the user's own adapter cranks first); wind-down / resolved markets are skipped by the program */
async function vaultWithdrawIxs(n: Name, receipt: PublicKey, burn: bigint) {
  const syms = await vaultLegSyms(), active = syms.length ? (await Promise.all(syms.map(mkt))).some((m) => m.status === 0) : false;
  const lm = active ? await liveMark(syms.filter((s) => true)) : [];
  const { ixs, legs } = await vaultRefreshIxs(), lpP = await pfl(LP);
  const spotAlign = legs.length && lpP.totalIm > 0n ? { ammCtx: CTX, feeds: legs.map((m) => FEED(symOfMarket(m))) } : undefined;
  return [...lm, ...ixs, pvWithdraw(PV, VA, { vault: VAULT, receipt, owner: user(n).publicKey, vaultPortfolio: LP, percolatorProgram: P, destToken: tokOf(user(n).publicKey), burnShares: burn, openLegMarkets: legs, spotAlign })];
}
const exitArgs = async (n: Name) => { const { ixs, legs } = await vaultRefreshIxs(); return { ixs, a: { vault: VAULT, vaultPortfolio: LP, percolatorProgram: P, matcherProgram: AMM, matcherCtx: CTX, openLegMarkets: legs } as any }; };

const poolArgs = (s: Sym, kind: 0 | 1) => { const pk = new PublicKey(kind === 0 ? INS(s) : BUF(s)); return { pk }; };
let poolCache: Record<string, ReturnType<typeof parseInsPool>> = {};
async function poolOf(s: Sym, kind: 0 | 1) { const k = `${s}${kind}`; if (!poolCache[k]) { const { pk } = poolArgs(s, kind); poolCache[k] = parseInsPool((await acct(conn, pk))!); } return poolCache[k]; }
async function insMove(s: Sym, kind: 0 | 1, n: Name, receipt: PublicKey) {
  const pool = await poolOf(s, kind);
  return { market: MK(s), receipt, owner: user(n).publicKey, percolatorProgram: P, poolCooldownSlots: pool.cooldownSlots, poolWithdrawDelaySlots: pool.withdrawDelaySlots, poolKind: kind } as const;
}
async function waitSlot(target: bigint, why: string) {
  for (;;) { const s = BigInt(await conn.getSlot("confirmed")); if (s >= target) return; say(`  waiting for slot ${target} (${why}; now ${s}, ${target - s} to go)`); await sleep(Math.min(30_000, Number(target - s) * 400 + 500)); }
}
/** a fill against the vault's OracleAmm of `qty` units (signed by the taker), oracle cranked first (by the funder:
 *  the price driver runs anyway; a user would crank too) */
async function fillIxs(n: Name, portfolio: PublicKey, s: Sym, takerIsLong: boolean, qty: bigint, mode: number = TRADE_MODE.NETTED, otherLegMarkets?: PublicKey[]) {
  const buys = mode === TRADE_MODE.CLOSE ? !takerIsLong : takerIsLong;   // CLOSE: takerIsLong = the HELD side (instructions.ts MatcherLeg)
  const m = await mkt(s), limit = buys ? m.markPrice + (m.markPrice * 50n) / 10_000n : m.markPrice - (m.markPrice * 50n) / 10_000n;
  return oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: portfolio, taker: user(n).publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MK(s), mode, takerIsLong, maxQty: qty, limitPrice: limit }, otherLegMarkets });
}
const qtyFor = async (s: Sym, usd: bigint) => (usd * POS_SCALE) / (await mkt(s)).markPrice;
async function openTo(idp: string, n: Name, k: PublicKey, s: Sym, isLong: boolean, usd: bigint, others: PublicKey[] = []) {
  const want = await qtyFor(s, usd);
  for (let i = 0; i < 12; i++) {
    const have = openOf(await pfl(k)).find((l) => l.market.equals(MK(s)))?.rawBasis ?? 0n;
    if (have * 100n >= want * 97n) return;
    const ok = await step(`${idp}.${i}`, n, `${isLong ? "LONG" : "SHORT"} ${s} fill ${i} toward ${want} units ($${U(usd)}); held ${have}`, async () => fillIxs(n, k, s, isLong, want - have, TRADE_MODE.NETTED, others), [], { note: async () => summarizePfl(await pfl(k)) });
    if (!ok) return;
  }
}
async function refreshAllIxs(k: PublicKey) { return openOf(await pfl(k)).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: k })); }
/** WithdrawCollateral with every open leg refreshed in the same transaction and its market trailing (withLegRefresh) */
async function withdrawIxs(n: Name, k: PublicKey, amount?: bigint) { const kp = user(n); return (await withLegRefresh(conn, [withdrawCollateral(P, VA, { portfolio: k, owner: kp.publicKey, destToken: tokOf(kp.publicKey), amount: amount ?? (await pfl(k)).capital })], { percolator: P })).instructions; }

// ------------------------------------------------------------------ phases
async function users() {
  for (const n of NAMES) {
    const k = user(n).publicKey, b = await bal(n);
    if (n === "olga") {
      if (b.sol < LAMPORTS_PER_SOL / 2) {
        // the outsider's SOL comes from the devnet faucet, never from the funder
        for (let i = 0; i < 6; i++) {
          try { const sig = await conn.requestAirdrop(k, LAMPORTS_PER_SOL); await conn.confirmTransaction(sig, "confirmed"); say(`olga: faucet airdrop 1 SOL ${sig}`); st.olgaAirdrop = sig; save(); break; }
          catch (e) { say(`olga: faucet refused (${errName(e)}); retry`); await sleep(15_000); }
        }
      }
    } else if (b.sol < LAMPORTS_PER_SOL / 2) {
      await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: k, lamports: LAMPORTS_PER_SOL })]);
    }
    const ata = await getOrCreateAssociatedTokenAccount(conn, funder, MINT, k);
    if (ata.amount < 1_000_000_000n) await mintTo(conn, funder, MINT, ata.address, funder, 2_000_000_000n);
    const a = await bal(n); say(`user ${n} ${k.toBase58()} SOL ${Number(a.sol) / 1e9} USDC ${U(a.usdc)}`);
    (st.users ??= {})[n] = k.toBase58(); save();
  }
}

/** a new portfolio (create account + InitPortfolio + deposit), paid and signed by the user */
async function openPortfolio(id: string, n: Name, accName: string, usd: bigint) {
  const kp = user(n), acc = accKey(accName);
  st.acc[accName] = acc.publicKey.toBase58(); save();
  await step(id, n, `create portfolio ${acc.publicKey.toBase58()} + InitPortfolio + DepositCollateral $${U(usd)}`, async () => [
    SystemProgram.createAccount({ fromPubkey: kp.publicKey, newAccountPubkey: acc.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
    initPortfolio(P, { dex: DEX, portfolio: acc.publicKey, owner: kp.publicKey }),
    depositCollateral(P, VA, { portfolio: acc.publicKey, depositor: kp.publicKey, sourceToken: tokOf(kp.publicKey), amount: usd }),
  ], [acc]);
  return acc.publicKey;
}
/** close every open leg of a portfolio against the AMM (reduce-only fills, repeated until flat) */
async function closeAll(idp: string, n: Name, k: PublicKey, reduceOnly = false) {
  for (let r = 0; r < 14; r++) {
    const legs = openOf(await pfl(k));
    if (!legs.length) return true;
    for (const l of legs) {
      const s = symOfMarket(l.market), isLong = l.side === SIDE.LONG, others = legs.filter((x) => !x.market.equals(l.market)).map((x) => x.market);
      await step(`${idp}.close.${s}.${r}`, n, `close ${isLong ? "LONG" : "SHORT"} ${s} ${l.rawBasis} units (${reduceOnly ? "reduce-only mode CLOSE, takerIsLong = held side" : "NETTED fill of exactly the held size"})`, async () => reduceOnly ? fillIxs(n, k, s, isLong, l.rawBasis, TRADE_MODE.CLOSE, others) : fillIxs(n, k, s, !isLong, l.rawBasis, TRADE_MODE.NETTED, others), [], { note: async () => summarizePfl(await pfl(k)) });
    }
  }
  return openOf(await pfl(k)).length === 0;
}
async function withdrawAllAndClose(idp: string, n: Name, k: PublicKey) {
  const p = await pfl(k), kp = user(n);
  if ((await pfl(k)).legs.length) await step(`${idp}.refresh`, n, "RefreshLeg of every slot (realise the flat legs' PnL)", async () => (await pfl(k)).legs.map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: k })), [], { note: async () => summarizePfl(await pfl(k)) });
  const p2 = await pfl(k);
  await step(`${idp}.withdraw-all`, n, `WithdrawCollateral of ALL capital $${U(p2.capital)}`, async () => withdrawIxs(n, k),
    [], { note: async () => ({ capitalBefore: p2.capital.toString(), pflAfter: summarizePfl(await pfl(k)) }) });
  await step(`${idp}.close-account`, n, "CloseAccount (portfolio rent back to the owner)", async () => [closeAccount(P, { account: k, authority: kp.publicKey, destination: kp.publicKey })]);
  void p;
}
function summarizePfl(p: Portfolio) { return { capital: p.capital, im: p.totalIm, lockedMm: p.totalLockedMm, legs: p.legs.map((l) => ({ m: symOfMarket(l.market), side: l.side, raw: l.rawBasis, posPnl: (l as any).posPnl })) }; }

/** run 1 (tag "T") hit the AMM's inventory cap (602: the deploy sized maxInv to the max-risk cross, so the LP has only
 *  ~$95 of headroom for MORE short BTC / long ETH); run 2 (tag "T2") trades the inventory-REDUCING directions. */
async function trader(args: string[] = []) {
  const v = args[0] ?? "T2", n: Name = "tom", k = await openPortfolio(`${v}.1.open-portfolio`, n, `tom-pfl-${v}`, 150_000_000n);
  const note = async () => summarizePfl(await pfl(k));
  await step(`${v}.2.short-BTC`, n, "open SHORT BTC ~$600 notional vs AMM (NETTED fill)", async () => fillIxs(n, k, "BTC", false, await qtyFor("BTC", 600_000_000n)), [], { note });
  await step(`${v}.3.add-short-BTC`, n, "add SHORT BTC ~$300", async () => fillIxs(n, k, "BTC", false, await qtyFor("BTC", 300_000_000n)), [], { note });
  await step(`${v}.4.reduce-odd`, n, "reduce SHORT BTC by an odd size (1,234 units = ~$0.62, BUY, mode CLOSE)", async () => fillIxs(n, k, "BTC", true, 1_234n, TRADE_MODE.CLOSE), [], { note });
  await step(`${v}.4b.reduce-odd-netted`, n, "reduce SHORT BTC by an odd size (1,234 units, BUY, NETTED)", async () => fillIxs(n, k, "BTC", true, 1_234n, TRADE_MODE.NETTED), [], { note });
  await step(`${v}.5.long-ETH-cross`, n, "open LONG ETH ~$700 in the SAME portfolio (cross-margined two legs)", async () => fillIxs(n, k, "ETH", true, await qtyFor("ETH", 700_000_000n), TRADE_MODE.NETTED, [MK("BTC")]), [], { note });
  await attempt(`${v}.6.withdraw-too-much`, n, "WithdrawCollateral of ALL capital while the two legs are open", "108 (IM)", async () => withdrawIxs(n, k));
  await step(`${v}.7.partial-withdraw`, n, "WithdrawCollateral $5 with the two legs open (stays above IM)", async () => withdrawIxs(n, k, 5_000_000n), [], { note });
  await step(`${v}.8b.reduce-ETH-third-netted`, n, "reduce LONG ETH by 1/3 + 7 units (odd size, SELL, NETTED)", async () => { const l = openOf(await pfl(k)).find((x) => x.market.equals(MK("ETH"))); if (!l) throw new Error("no ETH leg"); return fillIxs(n, k, "ETH", false, l.rawBasis / 3n + 7n, TRADE_MODE.NETTED, [MK("BTC")]); }, [], { note });
  await step(`${v}.8.reduce-ETH-third`, n, "reduce LONG ETH by 1/3 + 7 units (odd size, SELL, mode CLOSE)", async () => { const l = openOf(await pfl(k)).find((x) => x.market.equals(MK("ETH"))); if (!l) throw new Error("no ETH leg"); return fillIxs(n, k, "ETH", false, l.rawBasis / 3n + 7n, TRADE_MODE.CLOSE, [MK("BTC")]); }, [], { note });
  await attempt(`${v}.9.close-overfill`, n, "CLOSE fill of 2x the BTC leg's size (more than held)", "capped to the held size or refused", async () => { const l = openOf(await pfl(k)).find((x) => x.market.equals(MK("BTC"))); return fillIxs(n, k, "BTC", true, (l?.rawBasis ?? 1n) * 2n, TRADE_MODE.CLOSE, [MK("ETH")]); });
  await attempt(`${v}.9b.reduce-only-overfill`, n, "CLOSE (reduce-only) of 2x the ETH leg's size with the leg in the LP's REDUCING direction", "capped or refused", async () => { const l = openOf(await pfl(k)).find((x) => x.market.equals(MK("ETH"))); return fillIxs(n, k, "ETH", false, (l?.rawBasis ?? 1n) * 2n, TRADE_MODE.CLOSE, [MK("BTC")]); });
  await closeAll(`${v}.10`, n, k);
  await withdrawAllAndClose(`${v}.11`, n, k);
}
async function outsider() {
  const n: Name = "olga", kp = user(n);
  const k = await openPortfolio("O1.open-portfolio", n, "olga-pfl", 60_000_000n);
  await step("O2.short-BTC", n, "open SHORT BTC ~$400 (inventory-reducing for the AMM; own fees, own signature only)", async () => fillIxs(n, k, "BTC", false, await qtyFor("BTC", 400_000_000n)), [], { note: async () => summarizePfl(await pfl(k)) });
  await closeAll("O3", n, k, true);   // the outsider first tries REDUCE-ONLY fills (mode 1): 121 while the LP is not reducing too (bilateral close)
  await closeAll("O3n", n, k);         // then NETTED
  await withdrawAllAndClose("O4", n, k);
  // outsider in the ETH insurance pool (deposit -> request -> withdraw -> close) is in pools()
  void kp;
}

async function lp() {
  const n: Name = "lena", kp = user(n), rc = accKey("lena-pvrc").publicKey, rcKp = accKey("lena-pvrc");
  st.acc["lena-pvrc"] = rc.toBase58(); save();
  const v0 = parsePvVault((await acct(conn, VAULT))!);
  await step("L1.vault-deposit", n, "DepositVault $300 onto a fresh receipt (live mark: own adapter cranks + RefreshLegs + #95-C ctx/feeds)", async () => vaultDepositIxs(n, rc, true, 300_000_000n), [rcKp], { note: async () => ({ rc: parsePvReceipt((await acct(conn, rc))!), totalSharesBefore: v0.totalShares }) });
  await step("L2.vault-topup", n, "DepositVault top-up $50 (same receipt, minSharesOut 1)", async () => vaultDepositIxs(n, rc, false, 50_000_000n, 1n), [], { note: async () => parsePvReceipt((await acct(conn, rc))!) });
  await attempt("L3.vault-dust", n, "DepositVault of 1 atom", "103 (mints 0 shares) or lands with 0..1 share", async () => vaultDepositIxs(n, rc, false, 1n));
  let r = parsePvReceipt((await acct(conn, rc))!);
  await step("L4.vault-request-half", n, `RequestWithdrawVault half (${r.shares / 2n} shares)`, async () => vaultRequestIxs(n, rc, r.shares / 2n), [], { note: async () => parsePvReceipt((await acct(conn, rc))!) });
  await attempt("L5.vault-request-twice", n, "RequestWithdrawVault again while one is queued", "515 withdrawAlreadyPending", async () => vaultRequestIxs(n, rc, 1000n));
  await step("L6.vault-cancel", n, "CancelWithdrawVault", async () => [pvCancelWithdraw(PV, { vault: VAULT, receipt: rc, owner: kp.publicKey })]);
  await attempt("L7.vault-cancel-twice", n, "CancelWithdrawVault with nothing queued", "512 withdrawNotRequested", async () => [pvCancelWithdraw(PV, { vault: VAULT, receipt: rc, owner: kp.publicKey })]);
  r = parsePvReceipt((await acct(conn, rc))!);
  await step("L8.vault-request-all", n, `RequestWithdrawVault ALL ${r.shares} shares`, async () => vaultRequestIxs(n, rc, r.shares), [], { note: async () => parsePvReceipt((await acct(conn, rc))!) });
  await attempt("L9.vault-withdraw-early", n, "WithdrawVault before the delay", "514 withdrawTimerActive (or lockup 513/505)", async () => vaultWithdrawIxs(n, rc, parsePvReceipt((await acct(conn, rc))!).pendingWithdrawShares));
  { const { ixs, a } = await exitArgs(n); await attempt("L10.amm-exit-request", n, "RequestVaultAmmExit (op 7, permissionless) with lena queued", "lands if the queue is a real cash shortfall, else 517", async () => [...ixs, pvRequestVaultAmmExit(PV, a)]); }
  { const { ixs, a } = await exitArgs(n); await attempt("L11.amm-exit-cancel", n, "CancelVaultAmmExit (op 8)", "515 while the shortfall lasts / 608 none pending / lands", async () => [...ixs, pvCancelVaultAmmExit(PV, a)]); }
  r = parsePvReceipt((await acct(conn, rc))!);
  await waitSlot(r.withdrawUnlockSlot + 2n, "vault withdraw delay");
  const v = parsePvVault((await acct(conn, VAULT))!), lpP = await pfl(LP);
  const predicted = pvQueuedPayout(v, r, r.pendingWithdrawShares, { capital: lpP.capital, totalLockedMm: lpP.totalLockedMm } as any);
  const ok = await step("L12.vault-withdraw", n, `WithdrawVault all ${r.pendingWithdrawShares} queued shares (predicted payout ${U(predicted)}; exitCap ${U(r.exitCapPayout)})`, async () => vaultWithdrawIxs(n, rc, r.pendingWithdrawShares), [], { note: async () => ({ predicted, exitCap: r.exitCapPayout, receiptAfter: (await acct(conn, rc)) ? "exists" : "closed" }) });
  if (ok) await attempt("L13.vault-double-withdraw", n, "WithdrawVault again on the same (burned/closed) receipt", "refused (receipt gone / 512)", async () => vaultWithdrawIxs(n, rc, 1000n));
}

async function poolCycle(tag: string, n: Name, s: Sym, kind: 0 | 1, usd: bigint, opts: { holdOpen?: boolean } = {}) {
  const kp = user(n), rcKp = accKey(`${n}-${tag}`), rc = rcKp.publicKey; st.acc[`${n}-${tag}`] = rc.toBase58(); save();
  const pool = await poolOf(s, kind), poolKey = poolArgs(s, kind).pk;
  await step(`${tag}.deposit`, n, `${kind ? "BUFFER" : "INSURANCE"} ${s} pool Deposit $${U(usd)} onto a fresh receipt (minShares set)`, async () => [
    SystemProgram.createAccount({ fromPubkey: kp.publicKey, newAccountPubkey: rc, lamports: await conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM }),
    insDeposit(INSM, VA, { ...(await insMove(s, kind, n, rc)), sourceToken: tokOf(kp.publicKey), amount: usd, minShares: 1n, receiptSigner: true }),
  ], [rcKp], { note: async () => ({ rc: parseModuleInsReceipt((await acct(conn, rc))!), pool: parseInsPool((await acct(conn, poolKey))!) }) });
  let r = parseModuleInsReceipt((await acct(conn, rc))!);
  await attempt(`${tag}.withdraw-unrequested`, n, "Withdraw without a request", "511 withdrawNotRequested", async () => [insWithdraw(INSM, VA, { ...(await insMove(s, kind, n, rc)), destToken: tokOf(kp.publicKey), burnShares: r.shares })]);
  await step(`${tag}.request-half`, n, `RequestWithdraw half (${r.shares / 2n})`, async () => [insRequestWithdraw(INSM, { ...(await insMove(s, kind, n, rc)), shares: r.shares / 2n })], [], { note: async () => parseModuleInsReceipt((await acct(conn, rc))!) });
  await step(`${tag}.cancel`, n, "CancelWithdraw", async () => [insCancelWithdraw(INSM, { receipt: rc, owner: kp.publicKey })]);
  await attempt(`${tag}.cancel-twice`, n, "CancelWithdraw again (nothing queued)", "511", async () => [insCancelWithdraw(INSM, { receipt: rc, owner: kp.publicKey })]);
  r = parseModuleInsReceipt((await acct(conn, rc))!);
  await step(`${tag}.request-all`, n, `RequestWithdraw ALL ${r.shares}`, async () => [insRequestWithdraw(INSM, { ...(await insMove(s, kind, n, rc)), shares: r.shares })], [], { note: async () => parseModuleInsReceipt((await acct(conn, rc))!) });
  r = parseModuleInsReceipt((await acct(conn, rc))!);
  await attempt(`${tag}.withdraw-early`, n, "Withdraw before the delay", "513 withdrawTimerActive", async () => [insWithdraw(INSM, VA, { ...(await insMove(s, kind, n, rc)), destToken: tokOf(kp.publicKey), burnShares: r.pendingWithdrawShares })]);
  if (opts.holdOpen) return rc;
  await poolFinish(tag, n, s, kind, rc);
  return rc;
}
async function poolFinish(tag: string, n: Name, s: Sym, kind: 0 | 1, rc: PublicKey) {
  const kp = user(n), poolKey = poolArgs(s, kind).pk;
  let r = parseModuleInsReceipt((await acct(conn, rc))!);
  await waitSlot(r.withdrawUnlockSlot + 2n, `${tag} pool withdraw delay`);
  const m = await mkt(s), pool = parseInsPool((await acct(conn, poolKey))!), cash = kind === 0 ? m.insurance : m.buffer;
  const pred = insQueuedWithdrawPayout(pool, r, r.pendingWithdrawShares, cash);
  await step(`${tag}.withdraw`, n, `Withdraw all ${r.pendingWithdrawShares} queued shares (predicted ${U(pred.payout)}: live ${U(pred.live)}, cap ${U(r.exitCapPayout)}; market ${kind ? "buffer" : "insurance"} ${U(cash)}, insFronted ${U(m.insFronted)})`,
    async () => [insWithdraw(INSM, VA, { ...(await insMove(s, kind, n, rc)), destToken: tokOf(kp.publicKey), burnShares: r.pendingWithdrawShares })], [], { note: async () => ({ pred, rcAfter: parseModuleInsReceipt((await acct(conn, rc))!) }) });
  await attempt(`${tag}.double-withdraw`, n, "Withdraw again with nothing queued", "511", async () => [insWithdraw(INSM, VA, { ...(await insMove(s, kind, n, rc)), destToken: tokOf(kp.publicKey), burnShares: 1n })]);
  await step(`${tag}.close-receipt`, n, "CloseReceipt (rent back)", async () => [insCloseReceipt(INSM, { receipt: rc, owner: kp.publicKey })]);
}
async function pools() {
  await poolCycle("PI", "lena", "BTC", 0, 100_000_000n);
  await poolCycle("PB", "lena", "BTC", 1, 80_000_000n);
  await poolCycle("PO", "olga", "ETH", 0, 40_000_000n);
}

async function misuse() {
  const tom = user("tom"), lena = user("lena");
  // another user's accounts
  const ok = await openPortfolio("M1.open", "tom", "tom-pfl2", 20_000_000n), olgaRc = accKey("olga-M2").publicKey, olgaRcKp = accKey("olga-M2"); st.acc["olga-M2"] = olgaRc.toBase58(); save();
  await attempt("M2.withdraw-others-portfolio", "lena", "lena WithdrawCollateral from tom's portfolio (lena signs as 'owner')", "owner mismatch", async () => [withdrawCollateral(P, VA, { portfolio: ok, owner: lena.publicKey, destToken: tokOf(lena.publicKey), amount: 1_000_000n })]);
  await step("M3.olga-ins-deposit", "olga", "olga deposits $10 into the ETH insurance pool (receipt to be attacked)", async () => [
    SystemProgram.createAccount({ fromPubkey: user("olga").publicKey, newAccountPubkey: olgaRc, lamports: await conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM }),
    insDeposit(INSM, VA, { ...(await insMove("ETH", 0, "olga", olgaRc)), sourceToken: tokOf(user("olga").publicKey), amount: 10_000_000n, receiptSigner: true })], [olgaRcKp]);
  await attempt("M4.request-others-receipt", "lena", "lena RequestWithdraw on olga's receipt", "owner mismatch", async () => [insRequestWithdraw(INSM, { ...(await insMove("ETH", 0, "lena", olgaRc)), shares: 1000n })]);
  await attempt("M5.wrong-pool", "olga", "olga RequestWithdraw her ETH-pool receipt through the BTC pool", "pool mismatch", async () => [insRequestWithdraw(INSM, { ...(await insMove("BTC", 0, "olga", olgaRc)), shares: 1000n })]);
  await attempt("M6.cancel-others", "lena", "lena CancelWithdraw on olga's receipt", "owner mismatch", async () => [insCancelWithdraw(INSM, { receipt: olgaRc, owner: lena.publicKey })]);
  await attempt("M7.close-nonempty-receipt", "olga", "olga CloseReceipt while it holds shares", "509", async () => [insCloseReceipt(INSM, { receipt: olgaRc, owner: user("olga").publicKey })]);
  await attempt("M8.dust-ins-deposit", "olga", "olga Deposit 1 atom to her receipt", "lands (0 or 1 share) or 103", async () => [insDeposit(INSM, VA, { ...(await insMove("ETH", 0, "olga", olgaRc)), sourceToken: tokOf(user("olga").publicKey), amount: 1n })]);
  await attempt("M9.trade-others-portfolio", "lena", "lena trades on tom's portfolio (signs as taker)", "owner mismatch", async () => fillIxs("lena", ok, "BTC", true, 1000n));
  await attempt("M10.close-nonempty-portfolio", "tom", "CloseAccount of a portfolio with capital", "119", async () => [closeAccount(P, { account: ok, authority: tom.publicKey, destination: tom.publicKey })]);
  await attempt("M11.withdraw-more-than-capital", "tom", "WithdrawCollateral capital + 1", "insufficient", async () => [withdrawCollateral(P, VA, { portfolio: ok, owner: tom.publicKey, destToken: tokOf(tom.publicKey), amount: (await pfl(ok)).capital + 1n })]);
  await attempt("M12.tiny-trade", "tom", "open LONG BTC of 1 unit (dust size)", "lands or min-size refusal", async () => fillIxs("tom", ok, "BTC", true, 1n));
  await closeAll("M13", "tom", ok);
  await withdrawAllAndClose("M14", "tom", ok);
  // olga's attacked receipt: request -> delay -> withdraw -> close
  const r = parseModuleInsReceipt((await acct(conn, olgaRc))!);
  await step("M15.olga-request", "olga", `RequestWithdraw all ${r.shares}`, async () => [insRequestWithdraw(INSM, { ...(await insMove("ETH", 0, "olga", olgaRc)), shares: r.shares })]);
  await poolFinish("M16", "olga", "ETH", 0, olgaRc);
}

// ------------------------------------------------------------------ reward
async function rewardPhase(s: Sym, tag: string, bid: bigint) {
  const n: Name = "ben", kp = user(n), cfgK = new PublicKey(mani.markets[s].rewardCfg), cfg = parseRewardCfg((await acct(conn, cfgK))!), m = await mkt(s);
  say(`reward ${s}: rewardAccrued ${U(m.rewardAccrued)} rollover ${U(cfg.rolloverQuote)} minBatch ${U(cfg.minBatchQuote)} status ${m.status} activeEpoch ${cfg.activeEpochAcc?.toBase58() ?? "none"}`);
  const epKp = accKey(`${tag}-epoch`), ep = epKp.publicKey; st.acc[`${tag}-epoch`] = ep.toBase58(); save();
  const ok = await step(`${tag}.start-epoch`, n, `StartEpoch ${s} (fresh ${EPOCH_SIZE_V2} B EpochState; pot = rollover ${U(cfg.rolloverQuote)} + accrued ${U(m.rewardAccrued)}; market status ${m.status})`, async () => [
    SystemProgram.createAccount({ fromPubkey: kp.publicKey, newAccountPubkey: ep, lamports: await conn.getMinimumBalanceForRentExemption(EPOCH_SIZE_V2), space: EPOCH_SIZE_V2, programId: RM }),
    rewardStartEpoch(RM, { cfg: cfgK, epochAcc: ep, dex: DEX, market: MK(s), quoteMint: MINT, dexVault: DEXV, quoteVault: cfg.quoteVault, percolator: P })], [epKp], { note: async () => (await acct(conn, ep)) ? parseEpochState((await acct(conn, ep))!) : null });
  if (!ok) return;
  const e0 = parseEpochState((await acct(conn, ep))!);
  const wsol = getAssociatedTokenAddressSync(NATIVE_MINT, kp.publicKey), bidKp = accKey(`${tag}-bid`), bidRc = bidKp.publicKey; st.acc[`${tag}-bid`] = bidRc.toBase58(); save();
  if (bid > 0n) {
    await step(`${tag}.bid`, n, `SubmitBid ${bid} lamports of wSOL (fresh bid receipt)`, async () => [
      createAssociatedTokenAccountIdempotentInstruction(kp.publicKey, wsol, kp.publicKey, NATIVE_MINT),
      SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: wsol, lamports: bid }), createSyncNativeInstruction(wsol),
      SystemProgram.createAccount({ fromPubkey: kp.publicKey, newAccountPubkey: bidRc, lamports: await conn.getMinimumBalanceForRentExemption(BIDDER_SIZE), space: BIDDER_SIZE, programId: RM }),
      rewardSubmitBid(RM, { cfg: cfgK, epochAcc: ep, bidReceipt: bidRc, bidder: kp.publicKey, bidderTargetTok: wsol, targetEscrow: cfg.targetEscrow, targetMint: cfg.targetMint, amount: bid })], [bidKp]);
    await attempt(`${tag}.claim-early`, n, "ClaimQuote before the epoch is settled", "refused (not settled)", async () => [rewardClaimQuote(RM, { cfg: cfgK, epochAcc: ep, bidReceipt: bidRc, bidder: kp.publicKey, quoteVault: cfg.quoteVault, bidderQuoteTok: tokOf(kp.publicKey), quoteMint: MINT })]);
  }
  await attempt(`${tag}.settle-early`, n, "SettleEpoch before endSlot", "refused (epoch open)", async () => [rewardSettleEpoch(RM, { cfg: cfgK, epochAcc: ep, targetEscrow: cfg.targetEscrow, targetMint: cfg.targetMint, burnSink: cfg.burnMode === 1 ? cfg.burnSinkTok : undefined, burnMode: cfg.burnMode as 0 | 1 })]);
  await waitSlot(e0.endSlot + 1n, `${tag} epoch end`);
  await step(`${tag}.settle`, n, "SettleEpoch (permissionless)", async () => [rewardSettleEpoch(RM, { cfg: cfgK, epochAcc: ep, targetEscrow: cfg.targetEscrow, targetMint: cfg.targetMint, burnSink: cfg.burnMode === 1 ? cfg.burnSinkTok : undefined, burnMode: cfg.burnMode as 0 | 1 })], [], { note: async () => ({ epoch: parseEpochState((await acct(conn, ep))!), cfg: parseRewardCfg((await acct(conn, cfgK))!) }) });
  if (bid > 0n) {
    const e1 = parseEpochState((await acct(conn, ep))!);
    const pred = e1.totalBids + e1.virtBids > 0n ? (e1.quotePot * bid) / (e1.totalBids + e1.virtBids) : 0n;
    await step(`${tag}.claim`, n, `ClaimQuote (predicted floor(Q*b/(B+Bvirt)) = ${U(pred)}; Q ${U(e1.quotePot)} B ${e1.totalBids} Bvirt ${e1.virtBids})`, async () => [rewardClaimQuote(RM, { cfg: cfgK, epochAcc: ep, bidReceipt: bidRc, bidder: kp.publicKey, quoteVault: cfg.quoteVault, bidderQuoteTok: tokOf(kp.publicKey), quoteMint: MINT })], [], { note: async () => ({ pred, epoch: parseEpochState((await acct(conn, ep))!), cfg: parseRewardCfg((await acct(conn, cfgK))!) }) });
    await attempt(`${tag}.claim-twice`, n, "ClaimQuote again on the closed receipt", "refused", async () => [rewardClaimQuote(RM, { cfg: cfgK, epochAcc: ep, bidReceipt: bidRc, bidder: kp.publicKey, quoteVault: cfg.quoteVault, bidderQuoteTok: tokOf(kp.publicKey), quoteMint: MINT })]);
  }
}
async function reward(args: string[]) {
  const s = (args[0] ?? "BTC") as Sym, tag = args[1] ?? `R-${s}`, bid = BigInt(args[2] ?? "10000000");
  await rewardPhase(s, tag, bid);
}

// ------------------------------------------------------------------ liquidation victim
async function victim(args: string[]) {
  const sub = args[0];
  if (sub === "open") {
    // a two-leg CROSS at ~18x in the AMM's inventory-reducing directions: SHORT BTC + LONG ETH, $360 each on $40
    const k = await openPortfolio("V1.open-portfolio", "vic", "vic-pfl", 40_000_000n);
    await openTo("V2.short-BTC", "vic", k, "BTC", false, 360_000_000n);
    await openTo("V3.long-ETH", "vic", k, "ETH", true, 360_000_000n, [MK("BTC")]);
    const bs = st.bedPortfolios ??= {}; bs.vic = k.toBase58(); save();
    return;
  }
  if (sub === "after") {
    const k = new PublicKey(st.acc["vic-pfl"]), p = await pfl(k);
    say(`vic after: ${J(summarizePfl(p))}`);
    if (openOf(p).length) await closeAll("V5", "vic", k);
    if (openOf(await pfl(k)).length && (await pfl(k)).capital === 0n) {
      // the closing fill's fee + spread come out of FREE capital only (107 with capital 0): top up $1, then close
      await step("V5b.topup", "vic", "DepositCollateral $1 (free capital for the closing fill's fee + spread)", async () => [depositCollateral(P, VA, { portfolio: k, depositor: user("vic").publicKey, sourceToken: tokOf(user("vic").publicKey), amount: 1_000_000n })], [], { note: async () => summarizePfl(await pfl(k)) });
      await closeAll("V5c", "vic", k);
    }
    {
      // a partial hand-off (the AMM fills <= maxFillQty per fill) by a seller that pays spread must leave the seller at
      // full IM (Kernels.lean tradeCore mode 2/3): below IM only a FULL close passes, and the leg is larger than one
      // fill -> top up to IM, close in fills, withdraw everything
      const q = await pfl(k);
      if (openOf(q).length && q.totalIm > q.capital + q.totalLockedMm) {
        const need = q.totalIm - q.capital - q.totalLockedMm + 1_000_000n;
        await step("V5d.topup-to-im", "vic", `DepositCollateral $${U(need)} (IM ${U(q.totalIm)} > capital ${U(q.capital)} + lockedMm ${U(q.totalLockedMm)}: a partial close must leave IM)`, async () => [depositCollateral(P, VA, { portfolio: k, depositor: user("vic").publicKey, sourceToken: tokOf(user("vic").publicKey), amount: need })], [], { note: async () => summarizePfl(await pfl(k)) });
        await closeAll("V5e", "vic", k);
      }
    }
    await withdrawAllAndClose("V6", "vic", k);
  }
}
/** a permissionless RefreshLeg of every open leg of a portfolio, signed and paid by a user (what any keeper does) */
async function refreshPfl(args: string[]) {
  const id = args[0], n = args[1] as Name, k = new PublicKey(args[2]);
  await step(id, n, `RefreshLeg of every open leg of ${k.toBase58().slice(0, 8)} (permissionless; ${args.slice(3).join(" ")})`, async () => refreshAllIxs(k), [], { note: async () => ({ pfl: summarizePfl(await pfl(k)), BTC: mktLine(await mkt("BTC")), ETH: mktLine(await mkt("ETH")) }) });
}
const mktLine = (m: ReturnType<typeof parseMarket>) => ({ mark: m.markPrice, status: m.status, insurance: m.insurance, insFronted: m.insFronted, buffer: m.buffer, oiL: m.oiLong, oiS: m.oiShort, rewardAccrued: m.rewardAccrued });
// ------------------------------------------------------------------ wind-down
async function winddownOpen() {
  // wes: a two-leg cross at ~19x, SHORT BTC + LONG ETH, $380 each on $40 (goes bankrupt on BTC before the outage)
  const k = await openPortfolio("W1.open-portfolio", "wes", "wes-pfl", 40_000_000n);
  await openTo("W2.short-BTC", "wes", k, "BTC", false, 380_000_000n);
  await openTo("W3.long-ETH", "wes", k, "ETH", true, 380_000_000n, [MK("BTC")]);
  // tom: a trader on the WINNING side (LONG BTC) who stays open into the wind-down
  const t = await openPortfolio("W4.tom-open", "tom", "tom-wd", 60_000_000n);
  await openTo("W5.tom-long-BTC", "tom", t, "BTC", true, 300_000_000n);
}
async function allPortfolios(): Promise<{ k: PublicKey; p: Portfolio }[]> {
  const keys = await gpaKeys(P, PORTFOLIO_SIZE), infos = await conn.getMultipleAccountsInfo(keys, "confirmed"), out: { k: PublicKey; p: Portfolio }[] = [];
  keys.forEach((k, j) => { const x = infos[j]; if (!x || x.data.readUInt32LE(0) === 0) return; try { const p = parsePortfolio(Buffer.from(x.data)); if (p.dex.equals(DEX)) out.push({ k, p }); } catch { /* closed */ } });
  return out;
}
async function winddown(args: string[]) {
  const sub = args[0], ps = args[1] ?? "p1";
  const wdUser: Name = "wes";   // permissionless steps signed by a user (wes pays)
  if (sub === "start") {
    for (const s of SYMS) {
      const m = await mkt(s);
      if (m.status !== 0) { say(`${s} status ${m.status} (not ACTIVE)`); continue; }
      await attempt(`WD1.${ps}.start-${s}`, wdUser, `StartWindDown ${s} (oracle age ${BigInt(await conn.getSlot("confirmed")) - m.lastOracleSlot} slots, maxStaleness ${m.maxStaleness})`, "lands once age > maxStaleness, else 105", async () => [startWindDown(P, { market: MK(s) })]);
    }
    return;
  }
  if (sub === "drain") {
    // permissionless: probe-bankrupt refresh of every leg, then ClearDeadLeg of every leg, then Resolve (wes signs + pays)
    for (let round = 0; round < 4; round++) {
      const all = await allPortfolios();
      const open = all.flatMap(({ k, p }) => p.legs.filter((l) => SYMS.some((s) => MK(s).equals(l.market))).map((l) => ({ k, l, p })));
      if (!open.length) break;
      for (const { k, l, p } of open) {
        const s = symOfMarket(l.market), m = await mkt(s);
        if (m.status === 0 || m.status === 2) continue;
        if (l.side !== SIDE.FLAT && l.rawBasis > 0n) await attempt(`WD2.${ps}.probe.${round}.${s}.${k.toBase58().slice(0, 6)}`, wdUser, `RefreshLeg probeBankrupt (optFlag 2) ${s} leg of ${k.toBase58().slice(0, 8)}`, "lands", async () => [refreshLegProbe(P, { dex: DEX, market: l.market, portfolio: k })]);
        const others = p.legs.filter((x) => !x.market.equals(l.market)).map((x) => x.market);
        await attempt(`WD3.${ps}.clear.${round}.${s}.${k.toBase58().slice(0, 6)}`, wdUser, `ClearDeadLeg ${s} leg of ${k.toBase58().slice(0, 8)} (side ${l.side} raw ${l.rawBasis})`, "lands", async () => [clearDeadLeg(P, { dex: DEX, market: l.market, portfolio: k, otherMarkets: others })]);
      }
    }
    for (const s of SYMS) { const m = await mkt(s); if (m.status === 1) await attempt(`WD4.${ps}.resolve-${s}`, wdUser, `ResolveMarket ${s}`, "lands when OI / raw / activeLegs are 0", async () => [resolveMarket(P, { dex: DEX, market: MK(s) })]); }
    return;
  }
  if (sub === "claim") {
    for (const { k, p } of await allPortfolios()) for (const l of p.legs) {
      const s = symOfMarket(l.market); if (!s) continue;
      await attempt(`WD5.${ps}.claim.${s}.${k.toBase58().slice(0, 6)}`, wdUser, `ClaimResolved ${s} for ${k.toBase58().slice(0, 8)} (posPnl ${(l as any).posPnl})`, "lands", async () => [claimResolved(P, { dex: DEX, market: l.market, portfolio: k })]);
    }
    return;
  }
  if (sub === "exit") {
    for (const [n, acc] of [["wes", "wes-pfl"], ["tom", "tom-wd"]] as const) {
      if (!st.acc[acc]) continue;
      const k = new PublicKey(st.acc[acc]); if (!(await acct(conn, k)) || (await acct(conn, k))!.readUInt32LE(0) === 0) continue;
      say(`${n} ${acc}: ${J(summarizePfl(await pfl(k)))}`);
      await withdrawAllAndClose(`WD6.${n}`, n, k);
    }
  }
}
async function final(args: string[]) {
  const iv = await inv();
  say(`INV ${iv.ok ? "OK" : "BAD"} ${iv.line}`); for (const p of iv.problems) say(`  ${p}`);
  if (args[0] === "row") row({ id: args[1], user: "-", what: args.slice(2).join(" "), ok: iv.ok, inv: iv.line, invOk: iv.ok, invProblems: iv.problems });
}


// ------------------------------------------------------------------ OUR exit (liveness gate)
const ourRc = (s: Sym, kind: 0 | 1): PublicKey | null => { const k = st.ourRc?.[`${s}${kind}`] ?? (LG_ROUND === "n" ? (kind === 0 ? mani.markets[s].insReceipt : mani.markets[s].bufReceipt) : null); return k ? new PublicKey(k) : null; };
const ourVaultRc = (): PublicKey => new PublicKey(LG_ROUND === "n" ? mani.ammVault.vault.receipt : st.ourVaultRc);
const ourPortfolios = (): { name: string; n: Name; k: PublicKey }[] => {
  const out: { name: string; n: Name; k: PublicKey }[] = [];
  const cross = LG_ROUND === "n" ? mani.prizes?.userCross : st.ourCross; if (cross) out.push({ name: "cross", n: "us", k: new PublicKey(cross) });
  const can = LG_ROUND === "n" ? (st.ourCanaryN ?? mani.canary?.portfolio) : st.ourCanary; if (can) out.push({ name: "canary", n: "us", k: new PublicKey(can) });
  const lq = mani.liquidator?.portfolios?.shared; if (lq && LG_ROUND === "n") out.push({ name: "liq", n: "liq", k: new PublicKey(lq) });
  return out;
};
const alive = async (k: PublicKey) => { const b = await acct(conn, k); return !!b && b.readUInt32LE(0) !== 0 && b.readUInt32LE(0) !== 0x44414544; };
async function ourPoolRequest(tag: string, s: Sym, kind: 0 | 1, rc: PublicKey) {
  if (!(await alive(rc))) { say(`${tag}: receipt ${rc.toBase58()} gone`); return; }
  const r = parseModuleInsReceipt((await acct(conn, rc))!);
  if (r.pendingWithdrawShares > 0n) { say(`${tag}: already queued ${r.pendingWithdrawShares}`); return; }
  await step(`${tag}.request-all`, "us", `OUR ${kind ? "BUFFER" : "INSURANCE"} ${s} receipt ${rc.toBase58().slice(0, 8)}: RequestWithdraw ALL ${r.shares} shares (owner-signed; market status ${(await mkt(s)).status})`, async () => [insRequestWithdraw(INSM, { ...(await insMove(s, kind, "us", rc)), shares: r.shares })], [], { note: async () => parseModuleInsReceipt((await acct(conn, rc))!) });
}
async function ourPortfolioExit(tag: string, n: Name, k: PublicKey) {
  if (!(await alive(k))) { say(`${tag}: portfolio ${k.toBase58()} gone`); return; }
  say(`${tag} before: ${J(summarizePfl(await pfl(k)))}`);
  const activeOpen = (await Promise.all(openOf(await pfl(k)).map(async (l) => (await mkt(symOfMarket(l.market))).status === 0))).some((x) => x);
  if (activeOpen) await closeAll(`${tag}`, n, k, true);   // reduce-only (mode CLOSE) against OUR vault-owned OracleAmm
  if (openOf(await pfl(k)).length && activeOpen) { say(`${tag}: reduce-only left legs open; NETTED`); await closeAll(`${tag}n`, n, k); }
  await withdrawAllAndClose(`${tag}`, n, k);
}
async function ourVaultExit(tag: string) {
  const rc = ourVaultRc(); if (!(await alive(rc))) { say(`${tag}: vault receipt gone`); return; }
  let r = parsePvReceipt((await acct(conn, rc))!);
  if (r.pendingWithdrawShares === 0n) await step(`${tag}.request-all`, "us", `OUR vault receipt: RequestWithdrawVault ALL ${r.shares} shares (owner-signed; LP legs ${J(summarizePfl(await pfl(LP)).legs)})`, async () => vaultRequestIxs("us", rc, r.shares), [], { note: async () => parsePvReceipt((await acct(conn, rc))!) });
  r = parsePvReceipt((await acct(conn, rc))!);
  if (r.pendingWithdrawShares === 0n) return;
  await waitSlot(r.withdrawUnlockSlot + 2n, "our vault withdraw delay");
  for (let i = 0; i < 8; i++) {
    if (!(await alive(rc))) return;
    r = parsePvReceipt((await acct(conn, rc))!); if (r.pendingWithdrawShares === 0n) return;
    const v = parsePvVault((await acct(conn, VAULT))!), lpP = await pfl(LP);
    const pred = pvQueuedPayout(v, r, r.pendingWithdrawShares, { capital: lpP.capital, totalLockedMm: lpP.totalLockedMm } as any);
    const ok = await step(`${tag}.withdraw.${i}`, "us", `OUR WithdrawVault all ${r.pendingWithdrawShares} queued shares (predicted ${U(pred)}, exitCap ${U(r.exitCapPayout)}; LP capital ${U(lpP.capital)} im ${U(lpP.totalIm)} open legs ${openOf(lpP).length})`, async () => vaultWithdrawIxs("us", rc, r.pendingWithdrawShares), [], { note: async () => ({ pred, exitCap: r.exitCapPayout, receiptAfter: (await alive(rc)) ? parsePvReceipt((await acct(conn, rc))!) : "closed" }) });
    if (ok) return;
    // refused (IM gate / cash): the permissionless AMM exit (op 7) puts our OracleAmm in reduce-only mode
    { const { ixs, a } = await exitArgs("us"); await attempt(`${tag}.amm-exit.${i}`, "us", "RequestVaultAmmExit (op 7, permissionless) while our queue is short of cash", "lands or 607 (already)", async () => [...ixs, pvRequestVaultAmmExit(PV, a)]); }
    await sleep(60_000);
  }
}
async function ourAll(only?: string) {
  if (!only || only === "pools-request") for (const s of SYMS) for (const kind of [0, 1] as const) { const rc = ourRc(s, kind); if (rc) await ourPoolRequest(`${LG_ROUND}P.${s}${kind}`, s, kind, rc); }
  if (!only || only === "portfolios") for (const p of ourPortfolios()) await ourPortfolioExit(`${LG_ROUND}X.${p.name}`, p.n, p.k);
  if (!only || only === "vault") await ourVaultExit(`${LG_ROUND}V`);
  if (!only || only === "pools-finish") for (const s of SYMS) for (const kind of [0, 1] as const) { const rc = ourRc(s, kind); if (rc && (await alive(rc))) await poolFinish(`${LG_ROUND}P.${s}${kind}`, "us", s, kind, rc); }
}
const ourPhases: Record<string, (a: string[]) => Promise<void>> = {
  // normal path (live oracle) and, with LG_ROUND=w after the wind-down drain/claim, the resolved-market path
  "our-exit": async (a) => ourAll(a[0]),
  // the takeover portfolio again with the production liquidator STOPPED (it had recycled its fee ATA back into the portfolio)
  "liq-final": async () => { const k = new PublicKey(mani.liquidator.portfolios.shared); say(J(summarizePfl(await pfl(k)))); await withdrawAllAndClose("fX.liq", "liq", k); },
  "our-reopen-btc": async () => { const k = new PublicKey(st.ourCross); await openTo("wE.cross.reopen-long-BTC", "us", k, "BTC", true, 400_000_000n, [MK("ETH")]); say(J(summarizePfl(await pfl(k)))); },
  // dead feed, markets still ACTIVE (before StartWindDown): what OUR owner-signed exits get (sent WITHOUT preflight, code recorded)
  "dead-active-probe": async (a) => {
    const tag = a[0] ?? "DA";
    const rc = ourVaultRc(), r = parsePvReceipt((await acct(conn, rc))!);
    await attempt(`${tag}.vault-request`, "us", "RequestWithdrawVault ALL with the feed dead and the markets ACTIVE (no crank possible)", "refused (stale leg / feedStale): a wait until StartWindDown", async () => { const { ixs, legs } = await vaultRefreshIxs(); return [...ixs, pvRequestWithdraw(PV, { vault: VAULT, receipt: rc, owner: O, vaultPortfolio: LP, percolatorProgram: P, shares: r.shares, openLegMarkets: legs })]; });
    const k = new PublicKey(st.ourCross), p = await pfl(k);
    await attempt(`${tag}.cross-withdraw-1`, "us", "WithdrawCollateral $1 from OUR open cross, feed dead, markets ACTIVE", "refused 122 stalePortfolioLeg", async () => withdrawIxs("us", k, 1_000_000n));
    await attempt(`${tag}.cross-close-BTC`, "us", "reduce-only close of OUR BTC leg against OUR AMM on the stale mark", "refused (AMM paused / stale)", async () => { const l = openOf(p).find((x) => x.market.equals(MK("BTC")))!; return fillIxs("us", k, "BTC", true, l.rawBasis, TRADE_MODE.CLOSE, [MK("ETH")]); });
    for (const s of SYMS) await attempt(`${tag}.start-${s}`, "wes", `StartWindDown ${s} (oracle age ${BigInt(await conn.getSlot("confirmed")) - (await mkt(s)).lastOracleSlot} slots)`, "105 oracleNotStale until maxStaleness", async () => [startWindDown(P, { market: MK(s) })]);
  },
  // the $10 liquidation canary of the normal pass (round-11 layout: a small long BTC / short ETH cross of ours vs the AMM;
  // scripts/lean-canary.ts cranks real Pyth, which this mock-feed bed cannot take, so it is opened with the journey builders)
  "our-canary": async () => {
    const c = await openPortfolio("nE.canary.open", "us", "us-ncanary", 10_000_000n); st.ourCanaryN = c.toBase58(); save();
    await openTo("nE.canary.long-BTC", "us", c, "BTC", true, 90_000_000n);
    await openTo("nE.canary.short-ETH", "us", c, "ETH", false, 90_000_000n, [MK("BTC")]);
  },
  // re-entry for the wind-down pass: OUR new vault receipt, insurance + buffer receipts on both markets, a new cross (long BTC / short ETH) + canary
  "our-enter": async (a) => {
    const usd = BigInt(a[0] ?? "100") * 1_000_000n;
    st.ourRc ??= {};
    for (const s of SYMS) for (const kind of [0, 1] as const) {
      const key = `us-w${s}${kind}`, rcKp = accKey(key), rc = rcKp.publicKey; st.acc[key] = rc.toBase58(); st.ourRc[`${s}${kind}`] = rc.toBase58(); save();
      await step(`wE.pool.${s}${kind}`, "us", `OUR ${kind ? "BUFFER" : "INSURANCE"} ${s} Deposit $${U(usd / 4n)} onto a fresh receipt`, async () => [
        SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rc, lamports: await conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM }),
        insDeposit(INSM, VA, { ...(await insMove(s, kind, "us", rc)), sourceToken: tokOf(O), amount: usd / 4n, minShares: 1n, receiptSigner: true }),
      ], [rcKp]);
    }
    { const rcKp = accKey("us-wvault"), rc = rcKp.publicKey; st.acc["us-wvault"] = rc.toBase58(); st.ourVaultRc = rc.toBase58(); save();
      await step("wE.vault", "us", `OUR DepositVault $${U(usd)} onto a fresh receipt`, async () => vaultDepositIxs("us", rc, true, usd), [rcKp]); }
    const k = await openPortfolio("wE.cross.open", "us", "us-wcross", usd / 2n); st.ourCross = k.toBase58(); save();
    await openTo("wE.cross.long-BTC", "us", k, "BTC", true, usd * 4n);
    await openTo("wE.cross.short-ETH", "us", k, "ETH", false, usd * 4n, [MK("BTC")]);
    const c = await openPortfolio("wE.canary.open", "us", "us-wcanary", 10_000_000n); st.ourCanary = c.toBase58(); save();
    await openTo("wE.canary.long-BTC", "us", c, "BTC", true, 90_000_000n);
    await openTo("wE.canary.short-ETH", "us", c, "ETH", false, 90_000_000n, [MK("BTC")]);
  },
};

const [phase, ...rest] = process.argv.slice(2);
const PH: Record<string, (a: string[]) => Promise<void>> = {
  users: () => users(), trader: (a) => trader(a), refresh: refreshPfl,
  markets: async () => { for (const x of SYMS) say(`${x} ${J(mktLine(await mkt(x)))}`); }, outsider: () => outsider(), lp: () => lp(), pools: () => pools(), misuse: () => misuse(), reward, victim,
  "winddown-open": () => winddownOpen(), winddown, inv: final,
  // tom-wd holds LONG BTC against the LP's SHORT: a reduce-only mode-1 CLOSE (takerIsLong = held side) of half of it
  "reduce-only": async () => {
    const k = new PublicKey(st.acc["tom-wd"]), l = openOf(await pfl(k)).find((x) => x.market.equals(MK("BTC")))!;
    await step("RO1.tom-close-half", "tom", `reduce-only mode-1 CLOSE of half of tom's LONG BTC (${l.rawBasis / 2n} of ${l.rawBasis}; the LP is short: bilateral reduction)`, async () => fillIxs("tom", k, "BTC", true, l.rawBasis / 2n, TRADE_MODE.CLOSE), [], { note: async () => summarizePfl(await pfl(k)) });
    // ben: a small LONG BTC, then a mode-1 CLOSE of TWICE the held size (expect: filled to the held size, flat)
    const b = await openPortfolio("RO2.ben-open", "ben", "ben-RO2", 20_000_000n);
    await step("RO3.ben-long", "ben", "open LONG BTC 1,000 units (~$56)", async () => fillIxs("ben", b, "BTC", true, 1_000n), [], { note: async () => summarizePfl(await pfl(b)) });
    await attempt("RO4.ben-close-2x", "ben", "reduce-only mode-1 CLOSE of 2,000 units with 1,000 held", "fills the held 1,000 (never flips)", async () => fillIxs("ben", b, "BTC", true, 2_000n, TRADE_MODE.CLOSE));
    say(`ben after RO4: ${J(summarizePfl(await pfl(b)))}`);
    await closeAll("RO5", "ben", b);
    await step("RO5b.ben-close-effective", "ben", "reduce-only mode-1 CLOSE of the 1,000 units bought (the leg's rawBasis 1,610 is ADL-inflated; NETTED reducing fills are refused 600 while BTC's ADL is active)", async () => fillIxs("ben", b, "BTC", true, 1_000n, TRADE_MODE.CLOSE), [], { note: async () => summarizePfl(await pfl(b)) });
    await withdrawAllAndClose("RO6", "ben", b);
  },
  // the AMM exit LANDING: the funder's LP receipt queued in full is a real cash shortfall -> op 7 (signed by lena) lands;
  // the funder cancels -> op 8 (lena) lands. The funder's own steps are recorded as operator rows.
  // ben's ADL-inflated BTC leg: mode-1 CLOSE of exactly the core's close cap floor(raw * oiLong / rawBasisLong)
  "ben-adl-close": async () => {
    const b = new PublicKey(st.acc["ben-RO2"]);
    for (const [i, adj] of [[0, 0n], [1, -1n], [2, -2n]] as const) {
      const l = openOf(await pfl(b)).find((x) => x.market.equals(MK("BTC")));
      if (!l) break;
      const m = await mkt("BTC"), cap = legCloseCapExact(l.rawBasis, m.oiLong, (m as any).rawBasisLong) + adj;
      await attempt(`RO7.${i}.ben-close-cap`, "ben", `reduce-only mode-1 CLOSE of the close cap ${cap} (raw ${l.rawBasis}, oiLong ${m.oiLong}, rawBasisLong ${(m as any).rawBasisLong})`, "lands", async () => fillIxs("ben", b, "BTC", true, cap, TRADE_MODE.CLOSE));
    }
    say(`ben: ${J(summarizePfl(await pfl(b)))}`);
  },
  "amm-exit-land": async () => {
    const rc = new PublicKey(mani.ammVault.vault.receipt);
    const fr = parsePvReceipt((await acct(conn, rc))!);
    if (!done("AX1.funder-request")) {
      const syms = await vaultLegSyms(), lm = await liveMark(syms), { ixs, legs } = await vaultRefreshIxs();
      const sig = await sendTx(conn, funder, [...lm, ...ixs, pvRequestWithdraw(PV, { vault: VAULT, receipt: rc, owner: O, vaultPortfolio: LP, percolatorProgram: P, shares: fr.shares, openLegMarkets: legs })], [], 1_000_000);
      const iv = await inv(); row({ id: "AX1.funder-request", user: "funder", what: `the funder (deployer) queues ALL ${fr.shares} shares of its LP receipt (RequestWithdrawVault)`, ok: true, sig, inv: iv.line, invOk: iv.ok, invProblems: iv.problems, note: true });
      say(`AX1 ${sig}`);
    }
    { const { ixs, a } = await exitArgs("lena"); await attempt("AX2.amm-exit-request", "lena", "RequestVaultAmmExit (op 7) by lena while the funder's full queue is a real cash shortfall", "lands", async () => [...ixs, pvRequestVaultAmmExit(PV, a)]); }
    { const { ixs, a } = await exitArgs("lena"); await attempt("AX3.amm-exit-cancel-early", "lena", "CancelVaultAmmExit (op 8) while the shortfall lasts", "515", async () => [...ixs, pvCancelVaultAmmExit(PV, a)]); }
    { const { ixs, a } = await exitArgs("lena"); await attempt("AX4.amm-exit-request-twice", "lena", "RequestVaultAmmExit again", "607 (already requested)", async () => [...ixs, pvRequestVaultAmmExit(PV, a)]); }
    if (!done("AX5.funder-cancel")) {
      const sig = await sendTx(conn, funder, [pvCancelWithdraw(PV, { vault: VAULT, receipt: rc, owner: O })]);
      const iv = await inv(); row({ id: "AX5.funder-cancel", user: "funder", what: "the funder cancels its queued request (CancelWithdrawVault)", ok: true, sig, inv: iv.line, invOk: iv.ok, invProblems: iv.problems, note: true });
    }
    { const { ixs, a } = await exitArgs("lena"); await attempt("AX6.amm-exit-cancel", "lena", "CancelVaultAmmExit (op 8) once the shortfall is gone", "lands", async () => [...ixs, pvCancelVaultAmmExit(PV, a)]); }
  },
  // ben trades a round trip on ETH (fees fund the ETH reward pot past minBatchQuote), then leaves flat
  churn: async (a) => {
    const k = await openPortfolio(`${a[0]}.open`, "ben", `ben-${a[0]}`, 80_000_000n);
    await openTo(`${a[0]}.long-ETH`, "ben", k, "ETH", true, BigInt(a[1] ?? "900") * 1_000_000n);
    await closeAll(`${a[0]}.close`, "ben", k);
    await withdrawAllAndClose(`${a[0]}.exit`, "ben", k);
  },
  // wes adds a LONG BTC leg to the cross (BTC is under ADL: the AMM refuses NETTED inventory-REDUCING fills, 600)
  "wes-btc": async () => { const k = new PublicKey(st.acc["wes-pfl"]); await openTo("W2b.long-BTC", "wes", k, "BTC", true, 300_000_000n, [MK("ETH")]); },
  "pool-hold": async (a) => { await poolCycle(a[0], a[1] as Name, a[2] as Sym, Number(a[3]) as 0 | 1, BigInt(a[4]), { holdOpen: true }); },
  "pool-finish": async (a) => { await poolFinish(a[0], a[1] as Name, a[2] as Sym, Number(a[3]) as 0 | 1, new PublicKey(st.acc[`${a[1]}-${a[0]}`])); },
  "lp-hold": async (a) => {   // a vault receipt held through the liquidation / wind-down
    const n: Name = "lena", rcKp = accKey(`lena-${a[0]}`), rc = rcKp.publicKey; st.acc[`lena-${a[0]}`] = rc.toBase58(); save();
    if (a[1] === "deposit") await step(`${a[0]}.deposit`, n, `DepositVault $${a[2]} (held into the stress phases)`, async () => vaultDepositIxs(n, rc, true, BigInt(a[2]) * 1_000_000n), [rcKp]);
    if (a[1] === "request") { const r = parsePvReceipt((await acct(conn, rc))!); await step(`${a[0]}.request`, n, `RequestWithdrawVault all ${r.shares}`, async () => vaultRequestIxs(n, rc, r.shares), [], { note: async () => parsePvReceipt((await acct(conn, rc))!) }); }
    if (a[1] === "withdraw") {
      const r = parsePvReceipt((await acct(conn, rc))!); await waitSlot(r.withdrawUnlockSlot + 2n, "vault delay");
      const v = parsePvVault((await acct(conn, VAULT))!), lpP = await pfl(LP), pred = pvQueuedPayout(v, r, r.pendingWithdrawShares, { capital: lpP.capital, totalLockedMm: lpP.totalLockedMm } as any);
      await step(`${a[0]}.withdraw`, n, `WithdrawVault all ${r.pendingWithdrawShares} (predicted ${U(pred)}, cap ${U(r.exitCapPayout)})`, async () => vaultWithdrawIxs(n, rc, r.pendingWithdrawShares), [], { note: async () => ({ pred }) });
    }
    if (a[1] === "amm-exit") { const { ixs, a: x } = await exitArgs(n); await attempt(`${a[0]}.amm-exit-${a[2] ?? "req"}`, n, `${a[2] === "cancel" ? "CancelVaultAmmExit" : "RequestVaultAmmExit"} (permissionless)`, "see code", async () => [...ixs, a[2] === "cancel" ? pvCancelVaultAmmExit(PV, x) : pvRequestVaultAmmExit(PV, x)]); }
  },
  ...ourPhases,
  row: async (a) => { const iv = await inv(); row({ id: a[0], user: "-", what: a.slice(1).join(" "), ok: true, note: true, inv: iv.line, invOk: iv.ok, invProblems: iv.problems }); },
};
if (!PH[phase]) { console.error(`usage: _ub-devnet.ts ${Object.keys(PH).join(" | ")}`); process.exit(64); }
PH[phase](rest).then(() => process.exit(0), (e) => { console.error(maskSecrets(String(e?.stack ?? e))); process.exit(1); });
