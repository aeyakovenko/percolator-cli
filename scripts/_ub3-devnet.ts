/** DEVNET ONLY. de29e0e re-run (lean-devnet/user-behaviors-de29e0e/ub.sh, fresh d8dee78 bed; new phases ub3-* at the end). Before: bec5e1c re-run (lean-devnet/user-behaviors-bec5e1c/ub.sh) on the bc2a0c6 flash-liq bed; phases appended at the
 *  end (ub2-*). Original header: "Normal user behaviors" journey on a FRESH devnet bed of percolator-lean 864fb73 (scripts/_ub-deploy.ts:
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
  checkDexInvariants, withLegRefresh, liquidate, appendLegMarkets, legCloseCapExact, refreshLeg, refreshLegProbe, depositCollateral, withdrawCollateral, initPortfolio, closeAccount, oracleAmmTradeFresh, clearDeadLeg, startWindDown, resolveMarket, claimResolved,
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
const SYMS = ["BTC", "ETH"] as const; type Sym = (typeof SYMS)[number];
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
const NAMES = ["tom", "olga", "vic", "lena", "ben", "wes", "tara", "lars", "ines", "bea", "rob", "kim", "axel", "vera", "vlad", "lara", "lou", "liv", "ivy", "bo", "ria", "bart", "bob"] as const; type Name = (typeof NAMES)[number];
const user = (n: Name) => keypairFile(`${KEY_DIR}/ub3-${n}.json`, true).kp;
const tokOf = (k: PublicKey) => getAssociatedTokenAddressSync(MINT, k);
const accKey = (name: string): Keypair => { const p = `${KEY_DIR}/ub3-acc-${name}.json`; return keypairFile(p, true).kp; };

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
  // ub3: with many portfolios the counterparty refreshes overflow the 1,232 B legacy tx; UB_VAULT_OTHERS=0 leaves them out
  // (the vault needs only ITS legs fresh: the others only realise counterparty PnL into the market pools)
  if (process.env.UB_VAULT_OTHERS === "0") { if (others.length) say(`  vault refresh: ${others.length} counterparty refreshes left out (UB_VAULT_OTHERS=0)`); others.length = 0; }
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
async function vaultWithdrawIxs(n: Name, receipt: PublicKey, burn: bigint) {
  // bc2a0c6+ (#113, 9d47475): WithdrawVault checks live spot alignment on ACTIVE markets -> live mark + ctx/feeds trailing
  const syms = await vaultLegSyms(), active = (await Promise.all(syms.map(mkt))).some((m) => m.status === 0);
  const lm = active ? await liveMark(syms) : [], { ixs, legs } = await vaultRefreshIxs();
  const spotAlign = legs.length ? { ammCtx: CTX, feeds: legs.map((m) => FEED(symOfMarket(m))) } : undefined;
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
  const n: Name = (process.env.UB_REWARD_USER as Name) ?? "ben", kp = user(n), cfgK = new PublicKey(mani.markets[s].rewardCfg), cfg = parseRewardCfg((await acct(conn, cfgK))!), m = await mkt(s);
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
  const wdUser: Name = "kim";   // permissionless steps signed by a user (kim, the keeper, pays)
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
        { const mm = await mkt(s); say(`  ${s} after clear: insFronted ${U(mm.insFronted)} insurance ${U(mm.insurance)} buffer ${U(mm.buffer)} realizedPool ${U((mm as any).realizedPool ?? 0n)} totalPosPnl ${U((mm as any).totalPosPnl ?? 0n)} cumBadDebtPaid ${U((mm as any).cumBadDebtPaid ?? 0n)} oi L ${mm.oiLong} S ${mm.oiShort}`); }
      }
    }
    for (const s of SYMS) { const m = await mkt(s); if (m.status === 1) { say(`${s} BEFORE resolve: ${J(mktLine(m))} realizedPool ${U((m as any).realizedPool ?? 0n)} totalPosPnl ${U((m as any).totalPosPnl ?? 0n)}`); await attempt(`WD4.${ps}.resolve-${s}`, wdUser, `ResolveMarket ${s} (before: insFronted ${U(m.insFronted)}, realizedPool ${U((m as any).realizedPool ?? 0n)}, totalPosPnl ${U((m as any).totalPosPnl ?? 0n)}, oi L ${m.oiLong} S ${m.oiShort})`, "lands when OI / raw / activeLegs are 0", async () => [resolveMarket(P, { dex: DEX, market: MK(s) })]); const m2 = await mkt(s); say(`${s} AFTER resolve: ${J(mktLine(m2))} resolvedNum ${(m2 as any).resolvedNum ?? "?"} resolvedDen ${(m2 as any).resolvedDen ?? "?"}`); } }
    return;
  }
  if (sub === "claim") {
    for (const { k, p } of await allPortfolios()) for (const l of p.legs) {
      const s = symOfMarket(l.market); if (!s) continue;
      const m0 = await mkt(s), cap0 = (await pfl(k)).capital, pp = BigInt((l as any).posPnl ?? 0n);
      const predPay = m0.resolvedDen > 0n ? (pp * m0.resolvedNum) / m0.resolvedDen : 0n;
      await attempt(`WD5.${ps}.claim.${s}.${k.toBase58().slice(0, 6)}`, wdUser, `ClaimResolved ${s} for ${k.toBase58().slice(0, 8)} (posPnl ${U(pp)}; resolvedNum/Den ${m0.resolvedNum}/${m0.resolvedDen}; predicted floor(posPnl*num/den) = ${U(predPay)})`, "lands", async () => [claimResolved(P, { dex: DEX, market: l.market, portfolio: k })]);
      say(`  claim ${s} ${k.toBase58().slice(0, 8)}: capital ${U(cap0)} -> ${U((await pfl(k)).capital)} (credited ${U((await pfl(k)).capital - cap0)}, posPnl ${U(pp)}, predicted ${U(predPay)})`);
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


// ===================================================================== ub2 (bec5e1c) phases
const U2: Name[] = ["tara", "lars", "ines", "bea", "rob", "kim", "axel", "vera", "vlad"];
async function users2() {
  for (const n of U2) {
    const k = user(n).publicKey, b = await bal(n);
    if (b.sol < LAMPORTS_PER_SOL / 5) await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: k, lamports: LAMPORTS_PER_SOL * 2 / 5 })]);
    const ata = await getOrCreateAssociatedTokenAccount(conn, funder, MINT, k);
    if (ata.amount < 500_000_000n) await mintTo(conn, funder, MINT, ata.address, funder, 1_000_000_000n);
    const a = await bal(n); say(`user ${n} ${k.toBase58()} SOL ${Number(a.sol) / 1e9} USDC ${U(a.usdc)}`);
    (st.users ??= {})[n] = k.toBase58(); save();
  }
}
const poolKeyOf = (s: Sym, kind: 0 | 1) => new PublicKey(kind === 0 ? INS(s) : BUF(s));
const cashOf = (m: ReturnType<typeof parseMarket>, kind: 0 | 1) => (kind === 0 ? m.insurance : m.buffer);
const navOf = (m: ReturnType<typeof parseMarket>, kind: 0 | 1) => (kind === 0 ? m.insurance + m.insFronted : m.buffer);
const rcOf = async (rc: PublicKey) => parseModuleInsReceipt((await acct(conn, rc))!);
const poolNow = async (s: Sym, kind: 0 | 1) => parseInsPool((await acct(conn, poolKeyOf(s, kind)))!);
/** pool Deposit onto a fresh receipt (or a top-up), predicted mint = floor(amount * S / NAV) (NAV = I + F | B) */
async function poolDep(tag: string, n: Name, s: Sym, kind: 0 | 1, usd: bigint, fresh = true) {
  const kp = user(n), rcKp = accKey(`${n}-${tag}`), rc = rcKp.publicKey; st.acc[`${n}-${tag}`] = rc.toBase58(); save();
  const m = await mkt(s), pool = await poolNow(s, kind), pred = (usd * pool.totalShares) / navOf(m, kind);
  await step(`${tag}.deposit`, n, `${kind ? "BUFFER" : "INSURANCE"} ${s} Deposit $${U(usd)} (NAV ${kind ? "B" : "I+F"} = ${U(navOf(m, kind))}: I ${U(m.insurance)} F ${U(m.insFronted)} B ${U(m.buffer)}; S ${pool.totalShares}; predicted mint ${pred})`, async () => [
    ...(fresh ? [SystemProgram.createAccount({ fromPubkey: kp.publicKey, newAccountPubkey: rc, lamports: await conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM })] : []),
    insDeposit(INSM, VA, { ...(await insMove(s, kind, n, rc)), sourceToken: tokOf(kp.publicKey), amount: usd, minShares: 1n, receiptSigner: fresh }),
  ], fresh ? [rcKp] : [], { note: async () => ({ predMint: pred, rc: await rcOf(rc), mkt: mktLine(await mkt(s)) }) });
  return rc;
}
async function poolReq(tag: string, n: Name, s: Sym, kind: 0 | 1, rc: PublicKey, shares?: bigint) {
  const r = await rcOf(rc), sh = shares ?? r.shares, m = await mkt(s), pool = await poolNow(s, kind), predCap = (sh * navOf(m, kind)) / pool.totalShares;
  await step(`${tag}.request`, n, `RequestWithdraw ${sh} shares (predicted exitCap floor(sh*${kind ? "B" : "(I+F)"}/S) = ${U(predCap)})`, async () => [insRequestWithdraw(INSM, { ...(await insMove(s, kind, n, rc)), shares: sh })], [], { note: async () => ({ predCap, rc: await rcOf(rc) }) });
}
/** pool Withdraw of the receipt's whole queue; minPayout: undefined = 9-byte legacy form; 'cap' = the receipt's exitCap;
 *  'pred' / 'pred+1' = the predicted payout min(floor(burn*cash/S), floor(burn*cap/pending)) (+1) */
async function poolWd(tag: string, n: Name, s: Sym, kind: 0 | 1, rc: PublicKey, min: undefined | "cap" | "pred" | "pred+1" | bigint, how: "step" | "attempt", expect = "lands") {
  const kp = user(n), r = await rcOf(rc), m = await mkt(s), pool = await poolNow(s, kind);
  const burn = r.pendingWithdrawShares > 0n ? r.pendingWithdrawShares : r.shares;
  const pred = insQueuedWithdrawPayout(pool, r, burn, cashOf(m, kind));
  const minPayout = min === undefined ? undefined : min === "cap" ? r.exitCapPayout : min === "pred" ? pred.payout : min === "pred+1" ? pred.payout + 1n : min;
  const what = `Withdraw ${burn} shares, ${minPayout === undefined ? "legacy 9-byte (no minPayout)" : `minPayout ${U(minPayout)} (${typeof min === "string" ? min : "explicit"})`} | predicted ${U(pred.payout)} (live floor(burn*${kind ? "B" : "I"}/S) ${U(pred.live)}, cap ${U(r.exitCapPayout)}) | ${kind ? "B" : "I"} ${U(cashOf(m, kind))} F ${U(m.insFronted)} S ${pool.totalShares}`;
  const build = async () => [insWithdraw(INSM, VA, { ...(await insMove(s, kind, n, rc)), destToken: tokOf(kp.publicKey), burnShares: burn, minPayout })];
  if (how === "step") return step(`${tag}`, n, what, build, [], { note: async () => ({ pred, minPayout, rcAfter: await rcOf(rc), mkt: mktLine(await mkt(s)) }) });
  return (await attempt(`${tag}`, n, what, expect, build)).ok;
}
async function poolClose(tag: string, n: Name, rc: PublicKey) { await step(`${tag}`, n, "CloseReceipt (rent back)", async () => [insCloseReceipt(INSM, { receipt: rc, owner: user(n).publicKey })]); }
/** a permissionless RefreshLeg of ONE leg of someone else's portfolio */
async function refreshOne(id: string, n: Name, k: PublicKey, s: Sym, why: string) {
  return step(id, n, `RefreshLeg ${s} leg of ${k.toBase58().slice(0, 8)} (permissionless; ${why})`, async () => [refreshLeg(P, { dex: DEX, market: MK(s), portfolio: k })], [], { note: async () => ({ pfl: summarizePfl(await pfl(k)), [s]: mktLine(await mkt(s)) }) });
}
const CROSS = () => new PublicKey(mani.prizes.userCross);

/** fronted ETH insurance (insFronted $52.25 left by the flash test): LPs enter / queue while fronted */
async function fp() {
  const ines = await poolDep("FI", "ines", "ETH", 0, 100_000_000n);
  await attempt("FI.withdraw-unrequested", "ines", "Withdraw without a request", "511", async () => [insWithdraw(INSM, VA, { ...(await insMove("ETH", 0, "ines", ines)), destToken: tokOf(user("ines").publicKey), burnShares: (await rcOf(ines)).shares })]);
  await poolReq("FI", "ines", "ETH", 0, ines);
  await poolDep("FA", "axel", "ETH", 0, 50_000_000n);                // JIT deposit while fronted, right before a repay
  const bea = await poolDep("FB", "bea", "ETH", 1, 50_000_000n);
  await poolReq("FB", "bea", "ETH", 1, bea);
  const inesB = await poolDep("FIB", "ines", "BTC", 0, 100_000_000n); // BTC insurance, for the front-creation test later
  await poolReq("FIB", "ines", "BTC", 0, inesB);
  const beaB = await poolDep("FBB", "bea", "BTC", 1, 30_000_000n);
  await poolReq("FBB", "bea", "BTC", 1, beaB);
}
async function fp2() {
  const ines = new PublicKey(st.acc["ines-FI"]), bea = new PublicKey(st.acc["bea-FB"]), axel = new PublicKey(st.acc["axel-FA"]);
  await waitSlot((await rcOf(ines)).withdrawUnlockSlot + 2n, "FI delay");
  await poolWd("FI.wd-min-cap", "ines", "ETH", 0, ines, "cap", "attempt", "515 minPayoutNotMet while fronted (live < cap)");
  await poolWd("FB.wd-min-pred+1", "bea", "ETH", 1, bea, "pred+1", "attempt", "515");
  await poolWd("FB.wd-min-pred", "bea", "ETH", 1, bea, "pred", "step");
  await poolClose("FB.close", "bea", bea);
  // the keeper repays the front: refresh the LOSER (the cross prize's short ETH leg)
  await refreshOne("FK.repay-refresh-loser", "kim", CROSS(), "ETH", "the loser that owes the ETH front");
  await poolWd("FI.wd-min-cap-2", "ines", "ETH", 0, ines, "cap", "step");
  await poolClose("FI.close", "ines", ines);
  await poolReq("FA", "axel", "ETH", 0, axel);
}
async function fp3() {
  const axel = new PublicKey(st.acc["axel-FA"]);
  await waitSlot((await rcOf(axel)).withdrawUnlockSlot + 2n, "FA delay");
  await poolWd("FA.wd-min-cap", "axel", "ETH", 0, axel, "cap", "step");
  await poolClose("FA.close", "axel", axel);
}

// ------------------------------------------------------------------ vault LP (lars)
async function vlt(args: string[]) {
  const sub = args[0], n: Name = "lars", rcKp = accKey("lars-pv"), rc = rcKp.publicKey; st.acc["lars-pv"] = rc.toBase58(); save();
  const vnote = async () => { const v = parsePvVault((await acct(conn, VAULT))!), lpP = await pfl(LP); return { totalShares: v.totalShares, pending: v.totalPendingShares, lpCapital: lpP.capital, lpLocked: lpP.totalLockedMm, lpIm: lpP.totalIm, rc: (await acct(conn, rc)) ? parsePvReceipt((await acct(conn, rc))!) : null }; };
  if (sub === "deposit") await step(`VL.${args[1]}.deposit`, n, `DepositVault $${args[2]} (${args[3] ?? ""})`, async () => vaultDepositIxs(n, rc, !(await acct(conn, rc)), BigInt(args[2]) * 1_000_000n, 1n), (await acct(conn, rc)) ? [] : [rcKp], { note: vnote });
  if (sub === "request") { const r = parsePvReceipt((await acct(conn, rc))!); await step(`VL.${args[1]}.request`, n, `RequestWithdrawVault ${r.shares} shares (all) with the vault's LP legs open`, async () => vaultRequestIxs(n, rc, r.shares), [], { note: vnote }); }
  if (sub === "withdraw") {
    const r = parsePvReceipt((await acct(conn, rc))!); await waitSlot(r.withdrawUnlockSlot + 2n, "vault delay");
    const v = parsePvVault((await acct(conn, VAULT))!), lpP = await pfl(LP), pred = pvQueuedPayout(v, r, r.pendingWithdrawShares, { capital: lpP.capital, totalLockedMm: lpP.totalLockedMm } as any);
    await step(`VL.${args[1]}.withdraw`, n, `WithdrawVault all ${r.pendingWithdrawShares} queued (predicted ${U(pred)}, exitCap ${U(r.exitCapPayout)})`, async () => vaultWithdrawIxs(n, rc, r.pendingWithdrawShares), [], { note: async () => ({ pred, ...(await vnote()) }) });
  }
  if (sub === "early") { const r = parsePvReceipt((await acct(conn, rc))!); await attempt(`VL.${args[1]}.withdraw-early`, n, "WithdrawVault before the delay / lockup", "501/514", async () => vaultWithdrawIxs(n, rc, r.pendingWithdrawShares || r.shares)); }
}


// ------------------------------------------------------------------ trader (tara), victims (vera, vlad), keeper (kim), attacker (axel)
const ACC = (a: string) => new PublicKey(st.acc[a]);
const watchBed = (name: string, k: PublicKey) => { const p = `${process.env.LIQ_OUT}/bed-state.json`, b = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : { portfolios: {}, signatures: [] }; (b.portfolios ??= {})[name] = k.toBase58(); fs.writeFileSync(p, JSON.stringify(b, null, 1) + "\n"); };
const pnote = (k: PublicKey) => async () => summarizePfl(await pfl(k));
async function legOf(k: PublicKey, s: Sym) { return openOf(await pfl(k)).find((l) => l.market.equals(MK(s))); }
async function traderOpen() {
  const n: Name = "tara";
  const a = await openPortfolio("TA.open", n, "tara-A", 200_000_000n); watchBed("taraA", a);
  await step("TA.long-BTC", n, "open LONG BTC ~$300 (NETTED; AMM inventory-increasing)", async () => fillIxs(n, a, "BTC", true, await qtyFor("BTC", 300_000_000n)), [], { note: pnote(a) });
  await step("TA.add-long-BTC", n, "add LONG BTC ~$150", async () => fillIxs(n, a, "BTC", true, await qtyFor("BTC", 150_000_000n)), [], { note: pnote(a) });
  await step("TA.partial-close-BTC", n, "partially close LONG BTC: sell 1/3 + 3 units (NETTED)", async () => { const l = (await legOf(a, "BTC"))!; return fillIxs(n, a, "BTC", false, l.rawBasis / 3n + 3n); }, [], { note: pnote(a) });
  await step("TA.short-ETH-cross", n, "open SHORT ETH ~$300 in the same portfolio (cross: long BTC + short ETH)", async () => fillIxs(n, a, "ETH", false, await qtyFor("ETH", 300_000_000n), TRADE_MODE.NETTED, [MK("BTC")]), [], { note: pnote(a) });
  await step("TA.add-short-ETH", n, "add SHORT ETH ~$100", async () => fillIxs(n, a, "ETH", false, await qtyFor("ETH", 100_000_000n), TRADE_MODE.NETTED, [MK("BTC")]), [], { note: pnote(a) });
  await attempt("TA.withdraw-too-much", n, "WithdrawCollateral of ALL capital with the cross open", "108 (IM)", async () => withdrawIxs(n, a));
  await step("TA.withdraw-5", n, "WithdrawCollateral $5 with the cross open", async () => withdrawIxs(n, a, 5_000_000n), [], { note: pnote(a) });
  // high leverage, single leg, AMM inventory-reducing: short BTC ~18x
  const b = await openPortfolio("TB.open", n, "tara-B", 12_000_000n); watchBed("taraB", b);
  await openTo("TB.short-BTC", n, b, "BTC", false, 216_000_000n);
}
async function victimsOpen() {
  const v = await openPortfolio("VE.open", "vera", "vera-pfl", 10_000_000n); watchBed("vera", v);
  await openTo("VE.short-BTC", "vera", v, "BTC", false, 190_000_000n);
  const w = await openPortfolio("VD.open", "vlad", "vlad-pfl", 20_000_000n); watchBed("vlad", w);
  await openTo("VD.short-BTC", "vlad", w, "BTC", false, 190_000_000n);
  await openTo("VD.long-ETH", "vlad", w, "ETH", true, 190_000_000n, [MK("BTC")]);
  const k = await openPortfolio("KI.open", "kim", "kim-pfl", 150_000_000n); watchBed("kim", k);
  const x = await openPortfolio("AX.open", "axel", "axel-pfl", 30_000_000n); watchBed("axel", x);
}
/** liquidation bundle as the production keeper builds it: sibling RefreshLegs (probe for a sibling that cannot pay
 *  alone), the takeover portfolio's other legs refreshed, then Liquidate with every refreshed market trailing */
async function liqIxs(keeperN: Name, victim: PublicKey, s: Sym, mode: 0 | 1, reqQty = 0n, takeover?: PublicKey, probeSiblings = false) {
  const p = await pfl(victim), ixs: TransactionInstruction[] = [], trailing: PublicKey[] = [];
  for (const l of openOf(p)) {
    if (l.market.equals(MK(s))) continue;
    const a = { dex: DEX, market: l.market, portfolio: victim };
    let ix = refreshLeg(P, a);
    if (probeSiblings || !(await simulate(conn, O, [ix])).ok) ix = refreshLegProbe(P, a);
    ixs.push(ix); trailing.push(l.market);
  }
  if (mode === 1 && takeover) for (const l of openOf(await pfl(takeover))) { if (l.market.equals(MK(s))) continue; ixs.push(refreshLeg(P, { dex: DEX, market: l.market, portfolio: takeover })); trailing.push(l.market); }
  const kp = user(keeperN);
  ixs.push(appendLegMarkets(liquidate(P, VA, { market: MK(s), portfolio: victim, liquidatorToken: tokOf(kp.publicKey), mode, reqQty, ...(mode === 1 ? { liqPortfolio: takeover!, liqOwner: kp.publicKey } : {}) }), trailing));
  return ixs;
}
async function liqAttempt(id: string, keeperN: Name, victim: PublicKey, s: Sym, mode: 0 | 1, expect: string, reqQty = 0n, takeover?: PublicKey) {
  const before = summarizePfl(await pfl(victim));
  const r = await attempt(id, keeperN, `Liquidate mode ${mode}${reqQty ? ` reqQty ${reqQty}` : ""} ${s} leg of ${victim.toBase58().slice(0, 8)} (victim before: capital ${U(before.capital)} lockedMm ${U(before.lockedMm)} legs ${before.legs.filter((l) => l.raw > 0n).map((l) => `${l.m}:${l.side}:${l.raw}`).join(",")})${takeover ? ` into ${takeover.toBase58().slice(0, 8)}` : ""}`, expect, async () => liqIxs(keeperN, victim, s, mode, reqQty, takeover));
  if (r.ok) say(`  victim after: ${J(summarizePfl(await pfl(victim)))}`);
  return r;
}


async function axelMisc() {
  const n: Name = "axel";
  const d = await openPortfolio("AD.open", n, "axel-dust", 5_000_000n);
  await attempt("AD.dust-long", n, "open LONG BTC of 1 unit (dust; AMM inventory-increasing)", "lands or min-size refusal", async () => fillIxs(n, d, "BTC", true, 1n));
  await attempt("AD.dust-short", n, "open SHORT BTC of 1 unit (dust; AMM inventory-reducing)", "lands or min-size refusal", async () => fillIxs(n, d, "BTC", false, 1n));
  say(`axel-dust: ${J(summarizePfl(await pfl(d)))}`);
  await closeAll("AD.close", n, d);
  await withdrawAllAndClose("AD.exit", n, d);
  // reopen the SAME account address after CloseAccount
  const kp = user(n), acc = accKey("axel-dust");
  await step("AD.reopen", n, `re-create the SAME portfolio address ${acc.publicKey.toBase58().slice(0, 8)} after CloseAccount + InitPortfolio + DepositCollateral $3`, async () => [
    SystemProgram.createAccount({ fromPubkey: kp.publicKey, newAccountPubkey: acc.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
    initPortfolio(P, { dex: DEX, portfolio: acc.publicKey, owner: kp.publicKey }),
    depositCollateral(P, VA, { portfolio: acc.publicKey, depositor: kp.publicKey, sourceToken: tokOf(kp.publicKey), amount: 3_000_000n }),
  ], [acc], { note: pnote(acc.publicKey) });
  await withdrawAllAndClose("AD.exit2", n, acc.publicKey);
}


async function exits1() {
  // vera: flat after the takeover; withdraw what is left and close
  await withdrawAllAndClose("VE.exit", "vera", ACC("vera-pfl"));
  // taraB: the remainder of the partially taken-over leg (healthy again) -> close, withdraw all, close
  const b = ACC("tara-B");
  say(`taraB: ${J(summarizePfl(await pfl(b)))}`);
  await closeAll("TB.close", "tara", b);
  await withdrawAllAndClose("TB.exit", "tara", b);
  // kim: unload the taken-over vera leg against the AMM
  const k = ACC("kim-pfl");
  say(`kim: ${J(summarizePfl(await pfl(k)))}`);
  await closeAll("KI.unload", "kim", k);
  say(`kim after unload: ${J(summarizePfl(await pfl(k)))}`);
  // VB (flash test victim, bankrupt-liquidated): capital 0, flat -> nothing to withdraw (its keys are the bed's)
}


async function bf() {
  const inesB = ACC("ines-FIB"), beaB = ACC("bea-FBB");
  say(`BTC ${J(mktLine(await mkt("BTC")))}`);
  await poolWd("FIB.wd-min-cap", "ines", "BTC", 0, inesB, "cap", "attempt", "515 while BTC insurance is fronted");
  await poolWd("FBB.wd-min-pred+1", "bea", "BTC", 1, beaB, "pred+1", "attempt", "515 (buffer kind)");
  await poolWd("FBB.wd-min-cap", "bea", "BTC", 1, beaB, "cap", "attempt", "515 if the buffer paid bad debt after the request");
  await poolWd("FBB.wd-min-pred", "bea", "BTC", 1, beaB, "pred", "step");
  await poolClose("FBB.close", "bea", beaB);
  // who owes the BTC front: the unrefreshed BTC shorts (vlad). The keeper refreshes them.
  await refreshOne("FK2.repay-refresh-vlad-BTC", "kim", ACC("vlad-pfl"), "BTC", "a BTC loser; repays the BTC front");
  say(`BTC after: ${J(mktLine(await mkt("BTC")))}`);
  await poolWd("FIB.wd-min-cap-2", "ines", "BTC", 0, inesB, "cap", "attempt", "lands if the front is repaid, else 515");
  if (await acct(conn, inesB) && (await rcOf(inesB)).shares === 0n) await poolClose("FIB.close", "ines", inesB);
}


async function vladExit(args: string[]) {
  const w = ACC("vlad-pfl"), tag = args[0] ?? "VD.exit";
  say(`vlad: ${J(summarizePfl(await pfl(w)))}`);
  const l = await legOf(w, "ETH");
  if (l) {
    await attempt(`${tag}.partial-close-ETH-maxfill`, "vlad", `reduce LONG ETH by maxFillQty 99523 of ${l.rawBasis} (NETTED sell; portfolio between MM and IM)`, "lands, or 107 if a partial off-mark close must leave IM", async () => fillIxs("vlad", w, "ETH", false, 99_523n));
    await attempt(`${tag}.partial-close-ETH-small`, "vlad", `reduce LONG ETH by 10000 of ${l.rawBasis} (NETTED sell)`, "lands or 107", async () => fillIxs("vlad", w, "ETH", false, 10_000n));
    await attempt(`${tag}.close-ETH-mode1`, "vlad", `reduce-only mode-1 CLOSE 99523 (takerIsLong = held side)`, "121 (the LP is long ETH too: not bilateral) or lands", async () => fillIxs("vlad", w, "ETH", true, 99_523n, TRADE_MODE.CLOSE));
  }
}


/** tara closes her winning cross (BTC long is ADL'd: mode-1 CLOSE of the exact close cap; ETH short: NETTED) and
 *  withdraws principal + realised PnL */
async function taraClose() {
  const a = ACC("tara-A"), n: Name = "tara";
  const p0 = await pfl(a); say(`taraA before: ${J(summarizePfl(p0))}`);
  for (let i = 0; i < 4; i++) {
    const l = await legOf(a, "BTC"); if (!l) break;
    const m = await mkt("BTC"), cap = legCloseCapExact(l.rawBasis, m.oiLong, (m as any).rawBasisLong);
    const q = cap > 2985n ? 2985n : cap;
    if (q <= 0n) break;
    const ok = await step(`TA.close-BTC.${i}`, n, `close LONG BTC: reduce-only mode-1 CLOSE ${q} (close cap ${cap} of raw ${l.rawBasis})`, async () => fillIxs(n, a, "BTC", true, q, TRADE_MODE.CLOSE, [MK("ETH")]), [], { note: pnote(a) });
    if (!ok) break;
  }
  await closeAll("TA.close", n, a);
  await withdrawAllAndClose("TA.exit", n, a);
}


/** rob trades BTC round trips (opening fills pay the 2 bps fee into the BTC reward pot) until the pot reaches minBatch */
async function robChurn(args: string[]) {
  const n: Name = "rob", k = await openPortfolio("RB.open", n, "rob-pfl", 100_000_000n); watchBed("rob", k);
  for (let r = 0; r < Number(args[0] ?? "3"); r++) {
    const m0 = await mkt("BTC"); say(`BTC rewardAccrued ${U(m0.rewardAccrued)}`);
    if (m0.rewardAccrued >= 1_050_000n) break;
    await openTo(`RB.${r}.short-BTC`, n, k, "BTC", false, 600_000_000n);
    await closeAll(`RB.${r}.close`, n, k);
  }
  say(`BTC rewardAccrued ${U((await mkt("BTC")).rewardAccrued)}; rob ${J(summarizePfl(await pfl(k)))}`);
}


/** BTC long legs under the long-side ADL: reduce-only mode-1 CLOSE of the exact close cap, per fill <= maxFillQty */
async function closeLongCap(idp: string, n: Name, k: PublicKey) {
  for (let i = 0; i < 8; i++) {
    const l = await legOf(k, "BTC"); if (!l) return;
    const m = await mkt("BTC"), cap = legCloseCapExact(l.rawBasis, m.oiLong, (m as any).rawBasisLong);
    const q = cap > 2985n ? 2985n : cap;
    if (q <= 0n) { say(`${idp}: close cap 0 for raw ${l.rawBasis}`); return; }
    if (!(await step(`${idp}.${i}`, n, `close LONG BTC: mode-1 CLOSE ${q} (close cap ${cap} of raw ${l.rawBasis})`, async () => fillIxs(n, k, "BTC", true, q, TRADE_MODE.CLOSE), [], { note: pnote(k) }))) return;
  }
}
async function robChurn2(args: string[]) {
  const n: Name = "rob", k = ACC("rob-pfl");
  for (let r = 0; r < Number(args[0] ?? "3"); r++) {
    const m0 = await mkt("BTC"); say(`BTC rewardAccrued ${U(m0.rewardAccrued)}`);
    if (m0.rewardAccrued >= 1_050_000n) break;
    await openTo(`RL.${r}.long-BTC`, n, k, "BTC", true, 400_000_000n);
    await closeLongCap(`RL.${r}.close`, n, k);
  }
  say(`BTC rewardAccrued ${U((await mkt("BTC")).rewardAccrued)}; rob ${J(summarizePfl(await pfl(k)))}`);
}


/** state held into the stale wind-down: queued vault / insurance / buffer receipts, a winner and a loser */
async function wdSetup() {
  // vault receipt queued and held
  const n: Name = "lars", rcKp = accKey("lars-pv2"), rc = rcKp.publicKey; st.acc["lars-pv2"] = rc.toBase58(); save();
  await step("WV.deposit", n, "DepositVault $50 on a 2nd receipt (held into the wind-down)", async () => vaultDepositIxs(n, rc, true, 50_000_000n, 1n), [rcKp]);
  { const r = parsePvReceipt((await acct(conn, rc))!); await step("WV.request", n, `RequestWithdrawVault all ${r.shares} (held into the wind-down)`, async () => vaultRequestIxs(n, rc, r.shares), [], { note: async () => parsePvReceipt((await acct(conn, rc))!) }); }
  // ETH insurance + buffer receipts, queued, held
  const wi = await poolDep("WI", "ines", "ETH", 0, 40_000_000n); await poolReq("WI", "ines", "ETH", 0, wi);
  const wb = await poolDep("WB", "bea", "ETH", 1, 20_000_000n); await poolReq("WB", "bea", "ETH", 1, wb);
  // winners into the wind-down: tara short ETH, axel long BTC
  const t = await openPortfolio("TW.open", "tara", "tara-W", 40_000_000n); watchBed("taraW", t);
  await openTo("TW.short-ETH", "tara", t, "ETH", false, 90_000_000n);
  const x = ACC("axel-pfl");
  await openTo("AXW.long-BTC", "axel", x, "BTC", true, 150_000_000n);
}


async function xfront() {
  await refreshOne("XF.refresh-winner-taraW-ETH", "axel", ACC("tara-W"), "ETH", "hostile order: a WINNER before the losers -> fronted from ETH insurance");
  await refreshOne("XF.refresh-winner-cross-ETH", "axel", CROSS(), "ETH", "hostile order: the prize's winning short ETH before the losers");
  say(`ETH ${J(mktLine(await mkt("ETH")))}`);
}


async function wiFronted() {
  const wi = ACC("ines-WI");
  await waitSlot((await rcOf(wi)).withdrawUnlockSlot + 2n, "WI delay");
  say(`ETH ${J(mktLine(await mkt("ETH")))}`);
  await poolWd("WI.wd-min-cap-fronted", "ines", "ETH", 0, wi, "cap", "attempt", "515 (ETH insurance fronted $41.51 by axel's winner refreshes)");
  const wb = ACC("bea-WB");
  await poolWd("WB.wd-min-cap", "bea", "ETH", 1, wb, "cap", "attempt", "lands (buffer not charged yet: vlad's bankrupt leg is unliquidated)");
}


async function wdExit() {
  for (const [n, acc] of [["vlad", "vlad-pfl"], ["tara", "tara-W"], ["axel", "axel-pfl"], ["kim", "kim-pfl"], ["rob", "rob-pfl"]] as const) {
    if (!st.acc[acc]) continue;
    const k = new PublicKey(st.acc[acc]); const a = await acct(conn, k); if (!a || a.readUInt32LE(0) === 0) continue;
    say(`${n} ${acc}: ${J(summarizePfl(await pfl(k)))}`);
    await withdrawAllAndClose(`WX.${n}`, n, k);
  }
  // vault receipt held through the wind-down (lax rule on a resolved market)
  const rc = ACC("lars-pv2");
  if (await acct(conn, rc)) {
    const r = parsePvReceipt((await acct(conn, rc))!), v = parsePvVault((await acct(conn, VAULT))!), lpP = await pfl(LP), pred = pvQueuedPayout(v, r, r.pendingWithdrawShares, { capital: lpP.capital, totalLockedMm: lpP.totalLockedMm } as any);
    await step("WX.lars-vault-withdraw", "lars", `WithdrawVault all ${r.pendingWithdrawShares} after resolve (predicted ${U(pred)}, exitCap ${U(r.exitCapPayout)})`, async () => vaultWithdrawIxs("lars", rc, r.pendingWithdrawShares), [], { note: async () => ({ pred }) });
  }
  // insurance receipt held through the wind-down (ETH insurance was fronted at the stop)
  const wi = ACC("ines-WI");
  if (await acct(conn, wi) && (await rcOf(wi)).shares > 0n) {
    say(`ETH ${J(mktLine(await mkt("ETH")))}`);
    await poolWd("WX.ines-wd-min-cap", "ines", "ETH", 0, wi, "cap", "attempt", "lands if the front was repaid / not written off");
    if ((await rcOf(wi)).shares > 0n) await poolWd("WX.ines-wd-min-pred", "ines", "ETH", 0, wi, "pred", "step");
    await poolClose("WX.ines-close", "ines", wi);
  }
  const wb = ACC("bea-WB");
  if (await acct(conn, wb) && (await rcOf(wb)).shares === 0n) await poolClose("WX.bea-close", "bea", wb);
}


async function wiCancel() {
  const wi = ACC("ines-WI"), kp = user("ines");
  await step("WI.cancel", "ines", "CancelWithdraw (queued receipt; e.g. to re-queue later at a higher NAV)", async () => [insCancelWithdraw(INSM, { receipt: wi, owner: kp.publicKey })], [], { note: async () => rcOf(wi) });
  await attempt("WI.cancel-twice", "ines", "CancelWithdraw again with nothing queued", "lands (idempotent) or 511", async () => [insCancelWithdraw(INSM, { receipt: wi, owner: kp.publicKey })]);
  await attempt("WI.request-twice-guard", "bea", "bea RequestWithdraw on ines's receipt (not the owner)", "owner mismatch", async () => [insRequestWithdraw(INSM, { ...(await insMove("ETH", 0, "bea", wi)), shares: 1000n })]);
  await poolReq("WI2", "ines", "ETH", 0, wi);
}


async function wiHalf() {
  const wi = ACC("ines-WI"), kp = user("ines");
  await waitSlot((await rcOf(wi)).withdrawUnlockSlot + 2n, "WI2 delay");
  const r = await rcOf(wi), m = await mkt("ETH"), pool = await poolNow("ETH", 0), burn = r.pendingWithdrawShares / 2n;
  const pred = insQueuedWithdrawPayout(pool, r, burn, m.insurance), capPart = (burn * r.exitCapPayout) / r.pendingWithdrawShares;
  await step("WI2.wd-half-fronted", "ines", `Withdraw HALF (${burn} shares) while ETH insurance is fronted ${U(m.insFronted)}: minPayout = predicted ${U(pred.payout)} (cap share ${U(capPart)}; forfeit ${U(capPart - pred.payout)}) | I ${U(m.insurance)} F ${U(m.insFronted)} S ${pool.totalShares}`,
    async () => [insWithdraw(INSM, VA, { ...(await insMove("ETH", 0, "ines", wi)), destToken: tokOf(kp.publicKey), burnShares: burn, minPayout: pred.payout })], [],
    { note: async () => ({ pred, capPart, forfeit: capPart - pred.payout, rcAfter: await rcOf(wi), mkt: mktLine(await mkt("ETH")) }) });
}


/** axel (permissionless) clears WINNING legs first on the wound-down markets: taraW's ETH short, his own BTC long */
async function wdWinnersFirst() {
  for (const [acc, sym] of [["tara-W", "ETH"], ["axel-pfl", "BTC"]] as const) {
    const k = ACC(acc), l = await legOf(k, sym as Sym); if (!l) continue;
    const others = (await pfl(k)).legs.filter((x) => !x.market.equals(MK(sym as Sym))).map((x) => x.market);
    await attempt(`WD2b.winner-first.${acc}.${sym}`, "axel", `ClearDeadLeg of the WINNING ${sym} leg of ${acc} before any loser (hostile / careless order)`, "lands", async () => [clearDeadLeg(P, { dex: DEX, market: MK(sym as Sym), portfolio: k, otherMarkets: others })]);
    const mm = await mkt(sym as Sym); say(`  ${sym} after winner clear: ${J(mktLine(mm))} realizedPool ${U((mm as any).realizedPool ?? 0n)} totalPosPnl ${U((mm as any).totalPosPnl ?? 0n)} | ${acc} ${J(summarizePfl(await pfl(k)))}`);
  }
}

// ===================================================================== ub3 (de29e0e) phases
const U3: Name[] = ["tara", "lara", "lou", "liv", "ivy", "bo", "rob", "ria", "kim", "axel", "vlad", "vera", "bart", "bob", "wes"];
async function users3() {
  for (const n of U3) {
    const k = user(n).publicKey, b = await bal(n);
    if (b.sol < LAMPORTS_PER_SOL / 5) await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: k, lamports: LAMPORTS_PER_SOL * 2 / 5 })]);
    const ata = await getOrCreateAssociatedTokenAccount(conn, funder, MINT, k);
    if (ata.amount < 500_000_000n && !st.minted?.[n]) { await mintTo(conn, funder, MINT, ata.address, funder, 1_000_000_000n); (st.minted ??= {})[n] = true; save(); }
    const a = await bal(n); say(`user ${n} ${k.toBase58()} SOL ${Number(a.sol) / 1e9} USDC ${U(a.usdc)}`);
    (st.users ??= {})[n] = k.toBase58(); save();
  }
}

// ------------------------------------------------------------------ vault LPs racing (lara, lou, liv)
const pvRc = async (rc: PublicKey) => parsePvReceipt((await acct(conn, rc))!);
const vNote = (rc: PublicKey) => async () => { const v = parsePvVault((await acct(conn, VAULT))!), lpP = await pfl(LP); return { totalShares: v.totalShares, pending: v.totalPendingShares, lpCapital: lpP.capital, lpLocked: lpP.totalLockedMm, rc: (await acct(conn, rc)) ? await pvRc(rc) : null }; };
const vKey = (n: Name, tag: string) => { const kp = accKey(`${n}-${tag}`); st.acc[`${n}-${tag}`] = kp.publicKey.toBase58(); save(); return kp; };
async function vDep(id: string, n: Name, tag: string, usd: bigint) {
  const kp = vKey(n, tag), rc = kp.publicKey, fresh = !(await acct(conn, rc));
  const v = parsePvVault((await acct(conn, VAULT))!), lpP = await pfl(LP);
  return step(id, n, `DepositVault $${U(usd)} on ${fresh ? "a fresh" : "its"} receipt ${tag} (before: totalShares ${v.totalShares}, LP capital ${U(lpP.capital)} lockedMm ${U(lpP.totalLockedMm)})`, async () => vaultDepositIxs(n, rc, !(await acct(conn, rc)), usd, 1n), fresh ? [kp] : [], { note: vNote(rc) });
}
async function vReq(id: string, n: Name, tag: string, shares?: bigint) {
  const rc = ACC(`${n}-${tag}`), r = await pvRc(rc), sh = shares ?? r.shares;
  return step(id, n, `RequestWithdrawVault ${sh} of ${r.shares} shares (receipt ${tag})`, async () => vaultRequestIxs(n, rc, sh), [], { note: vNote(rc) });
}
async function vCancel(id: string, n: Name, tag: string) {
  const rc = ACC(`${n}-${tag}`), r = await pvRc(rc);
  return step(id, n, `CancelWithdrawVault (queued ${r.pendingWithdrawShares}, exitCap ${U(r.exitCapPayout)}) on receipt ${tag}`, async () => [pvCancelWithdraw(PV, { vault: VAULT, receipt: rc, owner: user(n).publicKey })], [], { note: vNote(rc) });
}
async function vWd(id: string, n: Name, tag: string, how: "step" | "attempt" = "step", expect = "lands") {
  const rc = ACC(`${n}-${tag}`), r = await pvRc(rc);
  await waitSlot((r.withdrawUnlockSlot > r.lastDepositSlot + 150n ? r.withdrawUnlockSlot : r.lastDepositSlot + 150n) + 2n, `vault delay/lockup ${tag}`);
  const v = parsePvVault((await acct(conn, VAULT))!), lpP = await pfl(LP), burn = r.pendingWithdrawShares > 0n ? r.pendingWithdrawShares : r.shares;
  const pred = pvQueuedPayout(v, r, burn, { capital: lpP.capital, totalLockedMm: lpP.totalLockedMm } as any);
  const what = `WithdrawVault ${burn} queued shares of receipt ${tag} (predicted from pre-tx state min(live floor(burn*(capital+lockedMm)/S), cap) = ${U(pred)}; exitCap ${U(r.exitCapPayout)}; LP capital ${U(lpP.capital)} lockedMm ${U(lpP.totalLockedMm)} S ${v.totalShares})`;
  if (how === "attempt") return (await attempt(id, n, what, expect, async () => vaultWithdrawIxs(n, rc, burn))).ok;
  return step(id, n, what, async () => vaultWithdrawIxs(n, rc, burn), [], { note: async () => ({ pred, exitCap: r.exitCapPayout, ...(await vNote(rc)()) }) });
}
async function vClose(id: string, n: Name, tag: string) {
  const rc = ACC(`${n}-${tag}`);
  if (!(await acct(conn, rc))) return;
  const r = await pvRc(rc); if (r.shares !== 0n) { say(`${tag}: ${r.shares} shares left, not closing`); return; }
}
async function vrace(args: string[]) {
  const sub = args[0];
  if (sub === "a") {
    await vDep("VR.lara.dep1", "lara", "pv1", 100_000_000n);
    await vDep("VR.lou.dep1", "lou", "pv1", 60_000_000n);
    await vDep("VR.liv.dep1", "liv", "pv1", 80_000_000n);
    await vReq("VR.lara.req1", "lara", "pv1");
    await vDep("VR.lou.dep2-while-lara-queued", "lou", "pv1", 40_000_000n);
    const lv = await pvRc(ACC("liv-pv1"));
    await vReq("VR.liv.req-half", "liv", "pv1", lv.shares / 2n);
    await vCancel("VR.lara.cancel", "lara", "pv1");
    await attempt("VR.lara.cancel-twice", "lara", "CancelWithdrawVault again with nothing queued", "refused or idempotent", async () => [pvCancelWithdraw(PV, { vault: VAULT, receipt: ACC("lara-pv1"), owner: user("lara").publicKey })]);
    await vReq("VR.lara.req2-requeue", "lara", "pv1");
    await attempt("VR.liv.req-again-while-queued", "liv", "RequestWithdrawVault of the other half while half is queued", "refused (pending != 0)", async () => vaultRequestIxs("liv", ACC("liv-pv1"), (await pvRc(ACC("liv-pv1"))).shares - (await pvRc(ACC("liv-pv1"))).pendingWithdrawShares));
    return;
  }
  if (sub === "b") {
    await vWd("VR.liv.wd-half", "liv", "pv1");
    await vDep("VR.liv.dep2-after-wd", "liv", "pv1", 20_000_000n);
    await vWd("VR.lara.wd", "lara", "pv1");
    await vReq("VR.liv.req-rest", "liv", "pv1");
    await vReq("VR.lou.req-all-held", "lou", "pv1");   // held into the wind-down / resolve
    return;
  }
  if (sub === "c") { await vWd("VR.liv.wd-rest", "liv", "pv1"); return; }
  if (sub === "d") { await vWd("VR.lou.wd-after-resolve", "lou", "pv1"); return; }
}

// ------------------------------------------------------------------ pools: cancel -> requeue (#142), buffer mint (F5), receipt held through resolve
async function poolCancel(id: string, n: Name, rc: PublicKey) {
  const r0 = await rcOf(rc);
  return step(id, n, `CancelWithdraw (queued ${r0.pendingWithdrawShares}, exitCap ${U(r0.exitCapPayout)})`, async () => [insCancelWithdraw(INSM, { receipt: rc, owner: user(n).publicKey })], [], { note: async () => rcOf(rc) });
}
async function pools3(args: string[]) {
  const sub = args[0];
  if (sub === "a") {
    const iv = await poolDep("IV", "ivy", "ETH", 0, 60_000_000n);
    await poolReq("IV", "ivy", "ETH", 0, iv);
    await poolCancel("IV.cancel", "ivy", iv);
    await poolReq("IV.requeue", "ivy", "ETH", 0, iv);
    const bo = await poolDep("BO", "bo", "BTC", 1, 30_000_000n);   // kind 1 mint exactness (F5 / 44d53e8)
    await poolDep("BO2", "bo", "ETH", 1, 7_000_000n);
    await poolReq("BO", "bo", "BTC", 1, bo);
    await poolCancel("BO.cancel", "bo", bo);
    await poolReq("BO.requeue", "bo", "BTC", 1, bo);
    const ih = await poolDep("IH", "ivy", "ETH", 0, 40_000_000n);   // held through the wind-down + resolve (insFronted write-off)
    void ih;
    const ib = await poolDep("IB", "ivy", "BTC", 0, 30_000_000n);   // held through the BTC haircut resolve
    void ib;
    return;
  }
  if (sub === "b") {
    const iv = ACC("ivy-IV"), bo = ACC("bo-BO");
    await waitSlot((await rcOf(iv)).withdrawUnlockSlot + 2n, "IV delay");
    await poolWd("IV.wd", "ivy", "ETH", 0, iv, "pred", "step");
    await poolClose("IV.close", "ivy", iv);
    await waitSlot((await rcOf(bo)).withdrawUnlockSlot + 2n, "BO delay");
    await poolWd("BO.wd", "bo", "BTC", 1, bo, "pred", "step");
    await poolClose("BO.close", "bo", bo);
    return;
  }
  if (sub === "held") {   // after resolve: the receipts held through
    for (const [tag, s] of [["IH", "ETH"], ["IB", "BTC"], ["BO2", "ETH"]] as const) {
      const n: Name = tag === "BO2" ? "bo" : "ivy", kind = tag === "BO2" ? 1 : 0, rc = ACC(`${n}-${tag}`);
      if (!(await acct(conn, rc))) continue;
      const r = await rcOf(rc);
      if (r.shares === 0n) { await poolClose(`${tag}.close`, n, rc); continue; }
      if (r.pendingWithdrawShares === 0n) await poolReq(`${tag}.post`, n, s as Sym, kind as 0 | 1, rc);
      await waitSlot((await rcOf(rc)).withdrawUnlockSlot + 2n, `${tag} delay`);
      await poolWd(`${tag}.wd`, n, s as Sym, kind as 0 | 1, rc, "pred", "step");
      await poolClose(`${tag}.close`, n, rc);
    }
  }
}

// ------------------------------------------------------------------ positions
async function open3() {
  const t = await openPortfolio("TA3.open", "tara", "tara-X", 100_000_000n); watchBed("tara", t);
  await openTo("TA3.long-BTC", "tara", t, "BTC", true, 400_000_000n);
  await openTo("TA3.short-ETH", "tara", t, "ETH", false, 300_000_000n, [MK("BTC")]);
  const v = await openPortfolio("VD3.open", "vlad", "vlad-X", 20_000_000n); watchBed("vlad", v);
  await openTo("VD3.short-BTC", "vlad", v, "BTC", false, 190_000_000n);
  await openTo("VD3.long-ETH", "vlad", v, "ETH", true, 190_000_000n, [MK("BTC")]);
  const e = await openPortfolio("VE3.open", "vera", "vera-X", 10_000_000n); watchBed("vera", e);
  await openTo("VE3.short-BTC", "vera", e, "BTC", false, 190_000_000n);
  const k = await openPortfolio("KI3.open", "kim", "kim-X", 150_000_000n); watchBed("kim", k);
  const x = await openPortfolio("AX3.open", "axel", "axel-X", 30_000_000n); watchBed("axel", x);
  await openTo("AX3.short-ETH", "axel", x, "ETH", false, 100_000_000n);
  const b = await openPortfolio("BA3.open", "bart", "bart-X", 8_000_000n); watchBed("bart", b);
  await openTo("BA3.short-BTC", "bart", b, "BTC", false, 150_000_000n);
}
async function openBig() {   // the two terminal bankruptcies (shortfall > the market's buffer)
  const o = await openPortfolio("BB3.open", "bob", "bob-X", 48_000_000n); watchBed("bob", o);
  await openTo("BB3.long-ETH", "bob", o, "ETH", true, 900_000_000n);
  const w = await openPortfolio("WS3.open", "wes", "wes-X", 48_000_000n); watchBed("wes", w);
  await openTo("WS3.short-BTC", "wes", w, "BTC", false, 900_000_000n);
}

// ------------------------------------------------------------------ rewards: 2 bidders, terminal dust
async function reward2(args: string[]) {
  const s = (args[0] ?? "BTC") as Sym, tag = args[1] ?? `R3-${s}`, bids: [Name, bigint][] = ([["rob", BigInt(args[2] ?? "7000001")], ["ria", BigInt(args[3] ?? "3000002")]] as [Name, bigint][]).filter(([, b]) => b > 0n);
  const starter = bids[0][0], kp0 = user(starter), cfgK = new PublicKey(mani.markets[s].rewardCfg), cfg = parseRewardCfg((await acct(conn, cfgK))!), m = await mkt(s);
  say(`reward ${s}: rewardAccrued ${U(m.rewardAccrued)} rollover ${U(cfg.rolloverQuote)} pending ${U(cfg.pendingClaims)} minBatch ${U(cfg.minBatchQuote)} status ${m.status}`);
  const epKp = accKey(`${tag}-epoch`), ep = epKp.publicKey; st.acc[`${tag}-epoch`] = ep.toBase58(); save();
  const ok = await step(`${tag}.start-epoch`, starter, `StartEpoch ${s} (pot = rollover ${U(cfg.rolloverQuote)} + accrued ${U(m.rewardAccrued)}; minBatch ${U(cfg.minBatchQuote)}; market status ${m.status})`, async () => [
    SystemProgram.createAccount({ fromPubkey: kp0.publicKey, newAccountPubkey: ep, lamports: await conn.getMinimumBalanceForRentExemption(EPOCH_SIZE_V2), space: EPOCH_SIZE_V2, programId: RM }),
    rewardStartEpoch(RM, { cfg: cfgK, epochAcc: ep, dex: DEX, market: MK(s), quoteMint: MINT, dexVault: DEXV, quoteVault: cfg.quoteVault, percolator: P })], [epKp], { note: async () => ({ epoch: (await acct(conn, ep)) ? parseEpochState((await acct(conn, ep))!) : null, cfg: parseRewardCfg((await acct(conn, cfgK))!) }) });
  if (!ok) return;
  const e0 = parseEpochState((await acct(conn, ep))!);
  for (const [n, bid] of bids) {
    const kp = user(n), wsol = getAssociatedTokenAddressSync(NATIVE_MINT, kp.publicKey), bidKp = accKey(`${tag}-bid-${n}`), bidRc = bidKp.publicKey; st.acc[`${tag}-bid-${n}`] = bidRc.toBase58(); save();
    await step(`${tag}.bid.${n}`, n, `SubmitBid ${bid} lamports of wSOL`, async () => [
      createAssociatedTokenAccountIdempotentInstruction(kp.publicKey, wsol, kp.publicKey, NATIVE_MINT),
      SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: wsol, lamports: bid }), createSyncNativeInstruction(wsol),
      SystemProgram.createAccount({ fromPubkey: kp.publicKey, newAccountPubkey: bidRc, lamports: await conn.getMinimumBalanceForRentExemption(BIDDER_SIZE), space: BIDDER_SIZE, programId: RM }),
      rewardSubmitBid(RM, { cfg: cfgK, epochAcc: ep, bidReceipt: bidRc, bidder: kp.publicKey, bidderTargetTok: wsol, targetEscrow: cfg.targetEscrow, targetMint: cfg.targetMint, amount: bid })], [bidKp]);
  }
  await waitSlot(e0.endSlot + 1n, `${tag} epoch end`);
  await step(`${tag}.settle`, starter, "SettleEpoch (permissionless)", async () => [rewardSettleEpoch(RM, { cfg: cfgK, epochAcc: ep, targetEscrow: cfg.targetEscrow, targetMint: cfg.targetMint, burnSink: cfg.burnMode === 1 ? cfg.burnSinkTok : undefined, burnMode: cfg.burnMode as 0 | 1 })], [], { note: async () => ({ epoch: parseEpochState((await acct(conn, ep))!), cfg: parseRewardCfg((await acct(conn, cfgK))!) }) });
  for (const [n, bid] of bids) {
    const e1 = parseEpochState((await acct(conn, ep))!), bidRc = ACC(`${tag}-bid-${n}`);
    const pred = e1.totalBids + e1.virtBids > 0n ? (e1.quotePot * bid) / (e1.totalBids + e1.virtBids) : 0n;
    await step(`${tag}.claim.${n}`, n, `ClaimQuote (predicted floor(Q*b/(B+Bvirt)) = ${U(pred)}; Q ${e1.quotePot} B ${e1.totalBids} Bvirt ${e1.virtBids} quotePaid ${e1.quotePaid} claimedQuote ${e1.claimedQuote})`, async () => [rewardClaimQuote(RM, { cfg: cfgK, epochAcc: ep, bidReceipt: bidRc, bidder: user(n).publicKey, quoteVault: cfg.quoteVault, bidderQuoteTok: tokOf(user(n).publicKey), quoteMint: MINT })], [], { note: async () => ({ pred, epoch: parseEpochState((await acct(conn, ep))!), cfg: parseRewardCfg((await acct(conn, cfgK))!) }) });
  }
  const e2 = parseEpochState((await acct(conn, ep))!), c2 = parseRewardCfg((await acct(conn, cfgK))!);
  say(`${tag} after claims: Q ${e2.quotePot} quotePaid ${e2.quotePaid} claimedQuote ${e2.claimedQuote} claimedBids ${e2.claimedBids} | cfg active ${c2.activeQuote} rollover ${c2.rolloverQuote} pending ${c2.pendingClaims}`);
}

// ------------------------------------------------------------------ liquidations + exits
async function liq3(args: string[]) {
  const sub = args[0];
  const vl = ACC("vlad-X"), ve = ACC("vera-X"), ki = ACC("kim-X");
  if (sub === "cross") {   // 2-leg cross victim: both legs, takeover into kim (mode 1), BTC first then ETH
    await liqAttempt("LQ.vlad-BTC-mode1", "kim", vl, "BTC", 1, "lands (takeover)", 0n, ki);
    await liqAttempt("LQ.vlad-ETH-mode1", "kim", vl, "ETH", 1, "lands, or 103/1xx if healthy after the BTC takeover", 0n, ki);
    say(`vlad after: ${J(summarizePfl(await pfl(vl)))}`);
    return;
  }
  if (sub === "partial") {   // vera: partial takeover (half the leg)
    const l = (await legOf(ve, "BTC"))!;
    await liqAttempt("LQ.vera-BTC-mode1-half", "kim", ve, "BTC", 1, "lands (partial takeover)", l.rawBasis / 2n, ki);
    return;
  }
  if (sub === "bankrupt-small") {   // bart: bankrupt short BTC, shortfall < buffer: mode 0 -> ADL of the BTC longs
    await liqAttempt("LQ.bart-BTC-mode0", "kim", ACC("bart-X"), "BTC", 0, "lands (bankruptcy, buffer pays, longs ADL'd)");
    const m = await mkt("BTC"); say(`BTC after: oiLong ${m.oiLong} rawBasisLong ${(m as any).rawBasisLong} oiShort ${m.oiShort} rawBasisShort ${(m as any).rawBasisShort} buffer ${U(m.buffer)} insFronted ${U(m.insFronted)}`);
    return;
  }
  if (sub === "bankrupt-big") {
    const which = args[1] as "bob" | "wes", s: Sym = which === "bob" ? "ETH" : "BTC";
    const m0 = await mkt(s); say(`${s} before: ${J(mktLine(m0))} realizedPool ${U((m0 as any).realizedPool ?? 0n)} totalPosPnl ${U((m0 as any).totalPosPnl ?? 0n)}`);
    await liqAttempt(`LQ.${which}-${s}-mode0-big`, "kim", ACC(`${which}-X`), s, 0, "lands; shortfall > buffer -> WINDDOWN");
    const m = await mkt(s); say(`${s} after: ${J(mktLine(m))} realizedPool ${U((m as any).realizedPool ?? 0n)} totalPosPnl ${U((m as any).totalPosPnl ?? 0n)} cumBadDebtPaid ${U((m as any).cumBadDebtPaid ?? 0n)}`);
    return;
  }
}
async function exits3(args: string[]) {
  const sub = args[0];
  if (sub === "vlad") { const v = ACC("vlad-X"); say(`vlad: ${J(summarizePfl(await pfl(v)))}`); await closeAll("VD3.close", "vlad", v); await withdrawAllAndClose("VD3.exit", "vlad", v); return; }
  if (sub === "vera") {   // leftover of a partially liquidated user: close the rest, withdraw, close
    const e = ACC("vera-X"); say(`vera: ${J(summarizePfl(await pfl(e)))}`);
    await closeAll("VE3.close", "vera", e);
    await withdrawAllAndClose("VE3.exit", "vera", e);
    return;
  }
  if (sub === "kim-unload") { const k = ACC("kim-X"); say(`kim: ${J(summarizePfl(await pfl(k)))}`); await closeAll("KI3.unload", "kim", k); say(`kim after: ${J(summarizePfl(await pfl(k)))}`); return; }
  if (sub === "tara-adl") {   // close the LONG BTC after the long side was ADL'd (#140): mode-1 CLOSE at the close cap, ETH leg open (multi-leg)
    const a = ACC("tara-X"), n: Name = "tara";
    say(`tara before: ${J(summarizePfl(await pfl(a)))}`);
    for (let i = 0; i < 6; i++) {
      const l = await legOf(a, "BTC"); if (!l) break;
      const m = await mkt("BTC"), cap = legCloseCapExact(l.rawBasis, m.oiLong, (m as any).rawBasisLong);
      const q = cap > 2985n ? 2985n : cap; if (q <= 0n) break;
      const ok = await step(`TA3.close-long-BTC-adl.${i}`, n, `close LONG BTC after ADL: mode-1 CLOSE ${q} (close cap ${cap} = floor(raw ${l.rawBasis} * oiLong ${m.oiLong} / rawBasisLong ${(m as any).rawBasisLong}); ETH leg open; limit = mark - 50 bps)`, async () => fillIxs(n, a, "BTC", true, q, TRADE_MODE.CLOSE, [MK("ETH")]), [], { note: pnote(a) });
      if (!ok) break;
    }
    say(`tara after BTC close: ${J(summarizePfl(await pfl(a)))}`);
    await step("TA3.withdraw-profit", n, "WithdrawCollateral $40 with the ETH leg open (principal + realised BTC gain)", async () => withdrawIxs(n, a, 40_000_000n), [], { note: pnote(a) });
    return;
  }
  if (sub === "tara-final") { const a = ACC("tara-X"); await closeAll("TA3.close", "tara", a); await withdrawAllAndClose("TA3.exit", "tara", a); return; }
  if (sub === "all") {
    for (const [n, acc] of [["tara", "tara-X"], ["axel", "axel-X"], ["kim", "kim-X"], ["bob", "bob-X"], ["wes", "wes-X"], ["bart", "bart-X"], ["vera", "vera-X"], ["vlad", "vlad-X"]] as const) {
      if (!st.acc[acc]) continue;
      const k = new PublicKey(st.acc[acc]); const a = await acct(conn, k); if (!a || a.readUInt32LE(0) === 0) continue;
      say(`${n} ${acc}: ${J(summarizePfl(await pfl(k)))}`);
      const p = await pfl(k);
      if (p.capital === 0n && openOf(p).length === 0 && p.legs.every((l) => !((l as any).posPnl > 0n))) { await step(`WX3.${n}.close-account`, n, "CloseAccount (nothing to withdraw)", async () => [closeAccount(P, { account: k, authority: user(n).publicKey, destination: user(n).publicKey })]); continue; }
      await withdrawAllAndClose(`WX3.${n}`, n, k);
    }
  }
}
async function xfront3() {
  await refreshOne("XF3.refresh-winner-cross-ETH", "axel", CROSS(), "ETH", "a WINNER before the losers -> fronted from ETH insurance");
  await refreshOne("XF3.refresh-winner-axel-ETH", "axel", ACC("axel-X"), "ETH", "axel's own winner");
  if (await legOf(ACC("tara-X"), "ETH")) await refreshOne("XF3.refresh-winner-tara-ETH", "axel", ACC("tara-X"), "ETH", "tara's winning short ETH");
  say(`ETH ${J(mktLine(await mkt("ETH")))}`);
}

// ===================================================================== ub4 (aef8ab0) phases
const U4: Name[] = ["ben", "lena", "ines"];
async function users4() {
  for (const n of U4) {
    const k = user(n).publicKey, b = await bal(n);
    if (b.sol < LAMPORTS_PER_SOL / 5) await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: k, lamports: LAMPORTS_PER_SOL * 2 / 5 })]);
    const ata = await getOrCreateAssociatedTokenAccount(conn, funder, MINT, k);
    if (ata.amount < 500_000_000n && !st.minted?.[n]) { await mintTo(conn, funder, MINT, ata.address, funder, 1_000_000_000n); (st.minted ??= {})[n] = true; save(); }
    const a = await bal(n); say(`user ${n} ${k.toBase58()} SOL ${Number(a.sol) / 1e9} USDC ${U(a.usdc)}`);
    (st.users ??= {})[n] = k.toBase58(); save();
  }
}
const ub4: Record<string, (a: string[]) => Promise<void>> = {
  // ---- ub5 (r13 / 005d718 gap hunt) generic phases
  // fins5 <req|wd> <sym>: the deployer's (funder's) own insurance receipt acts as an ordinary insurance LP (operator row)
  fins5: async (a) => {
    const s = a[1] as Sym, rc = new PublicKey(mani.markets[s].insuranceReceipt ?? mani.markets[s].insReceipt), pool = await poolOf(s, 0);
    const mv = { market: MK(s), receipt: rc, owner: O, percolatorProgram: P, poolCooldownSlots: pool.cooldownSlots, poolWithdrawDelaySlots: pool.withdrawDelaySlots, poolKind: 0 } as const;
    const r = await rcOf(rc), m = await mkt(s);
    if (a[0] === "req") { const sig = await sendTx(conn, funder, [insRequestWithdraw(INSM, { ...mv, shares: r.shares })]); const iv = await inv(); row({ id: `FI.${s}.request`, user: "funder", what: `funder's insurance receipt (an LP like any other) RequestWithdraw all ${r.shares} shares (I ${U(m.insurance)} F ${U(m.insFronted)})`, ok: true, sig, inv: iv.line, invOk: iv.ok, note: true }); say(`FI req ${sig}`); }
    else { await waitSlot(r.withdrawUnlockSlot + 2n, "funder ins delay"); const m2 = await mkt(s); const sig = await sendTx(conn, funder, [insWithdraw(INSM, VA, { ...mv, destToken: tokOf(O), burnShares: r.pendingWithdrawShares })]); const m3 = await mkt(s); const iv = await inv(); row({ id: `FI.${s}.withdraw`, user: "funder", what: `funder's insurance receipt Withdraw ${r.pendingWithdrawShares} shares: I ${U(m2.insurance)} -> ${U(m3.insurance)} F ${U(m3.insFronted)}`, ok: true, sig, inv: iv.line, invOk: iv.ok, note: true }); say(`FI wd ${sig} I ${U(m2.insurance)} -> ${U(m3.insurance)}`); }
  },
  vdep5: async (a) => { await vDep(a[0], a[1] as Name, a[2], BigInt(a[3]) * 1_000_000n); },
  vreq5: async (a) => { await vReq(a[0], a[1] as Name, a[2]); },
  vwd5: async (a) => { await vWd(a[0], a[1] as Name, a[2]); },
  // poolwd5 <tag> <name> <sym> <kind>: wait for the delay, Withdraw the queue (minPayout = predicted), no close
  poolwd5: async (a) => { const rc = ACC(`${a[1]}-${a[0]}`); await waitSlot((await rcOf(rc)).withdrawUnlockSlot + 2n, `${a[0]} delay`); await poolWd(`${a[0]}.wd`, a[1] as Name, a[2] as Sym, Number(a[3]) as 0 | 1, rc, "pred", "step"); },
  poolclose5: async (a) => { await poolClose(`${a[0]}.close`, a[1] as Name, ACC(`${a[1]}-${a[0]}`)); },
  pool5: async (a) => { const p0 = await poolNow(a[0] as Sym, Number(a[1]) as 0 | 1), m = await mkt(a[0] as Sym); say(`pool ${a[0]} kind ${a[1]}: totalShares ${p0.totalShares} | I ${U(m.insurance)} F ${U(m.insFronted)} B ${U(m.buffer)} status ${m.status}`); for (const x of a.slice(2)) { const r = await rcOf(ACC(x)); say(`  ${x}: shares ${r.shares} pending ${r.pendingWithdrawShares} exitCap ${U(r.exitCapPayout)} unlock ${r.withdrawUnlockSlot}`); } },
  // liq5 <id> <keeper> <accName> <sym> <mode 0|1> [reqQty]
  liq5: async (a) => { await liqAttempt(a[0], a[1] as Name, ACC(a[2]), a[3] as Sym, Number(a[4]) as 0 | 1, "lands", BigInt(a[5] ?? "0")); },
  // bal5 <names...>: wallet USDC
  bal5: async (a) => { for (const n of a) { const b = await bal(n as Name); say(`${n} USDC ${U(b.usdc)} SOL ${Number(b.sol) / 1e9}`); } },
  users4: () => users4(),
  // clear4 <id> <accName> <sym>: RefreshLeg of every sibling leg + ClearDeadLeg of <sym>, one tx (permissionless, kim pays)
  clear4: async (a) => {
    const k = ACC(a[1]), s = a[2] as Sym, p = await pfl(k), sib = openOf(p).filter((l) => !l.market.equals(MK(s)));
    const others = p.legs.filter((x) => !x.market.equals(MK(s))).map((x) => x.market);
    await attempt(a[0], "kim", `RefreshLeg of ${sib.length} sibling leg(s) + ClearDeadLeg ${s} of ${k.toBase58().slice(0, 8)} in one tx (pfl ${J(summarizePfl(p))})`, "lands", async () => [...sib.map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: k })), clearDeadLeg(P, { dex: DEX, market: MK(s), portfolio: k, otherMarkets: others })]);
    say(`after: ${J(summarizePfl(await pfl(k)))} | ${s} ${J(mktLine(await mkt(s)))}`);
  },
  resolve4: async (a) => { const s = a[1] as Sym, m = await mkt(s); await attempt(a[0], "kim", `ResolveMarket ${s} (before: ${J(mktLine(m))})`, "lands", async () => [resolveMarket(P, { dex: DEX, market: MK(s) })]); const m2 = await mkt(s); say(`${s} AFTER resolve: ${J(mktLine(m2))} resolvedNum ${(m2 as any).resolvedNum} resolvedDen ${(m2 as any).resolvedDen}`); },
  // claim4 <id> <accName> <sym>
  claim4: async (a) => { const k = ACC(a[1]), s = a[2] as Sym, m0 = await mkt(s), p0 = await pfl(k), l = p0.legs.find((x) => x.market.equals(MK(s)))!, pp = BigInt((l as any).posPnl ?? 0n), pred = m0.resolvedDen > 0n ? (pp * m0.resolvedNum) / m0.resolvedDen : 0n; await attempt(a[0], "kim", `ClaimResolved ${s} for ${k.toBase58().slice(0, 8)} (posPnl ${U(pp)}; num/den ${m0.resolvedNum}/${m0.resolvedDen}; predicted ${U(pred)}; pfl ${J(summarizePfl(p0))})`, "lands", async () => [claimResolved(P, { dex: DEX, market: MK(s), portfolio: k })]); say(`claim: capital ${U(p0.capital)} -> ${U((await pfl(k)).capital)} pred +${U(pred)} | ${J(summarizePfl(await pfl(k)))}`); },
  // open4 <idp> <name> <accName> <depositUsd> <sym> <long|short> <usd>
  open4: async (a) => {
    const n = a[1] as Name, acc = a[2];
    const k = st.acc[acc] ? ACC(acc) : await openPortfolio(`${a[0]}.open`, n, acc, BigInt(a[3]) * 1_000_000n);
    watchBed(n, k);
    const others = openOf(await pfl(k)).filter((l) => !l.market.equals(MK(a[4]))).map((l) => l.market);
    await openTo(`${a[0]}.${a[5]}-${a[4]}`, n, k, a[4] as Sym, a[5] === "long", BigInt(a[6]) * 1_000_000n, others);
    say(`${n}: ${J(summarizePfl(await pfl(k)))}`);
  },
  // fill4 <id> <name> <accName> <sym> <takerIsLong 1|0> <qty> <netted|close>  (one op-23 fill, LP leg noted before/after)
  fill4: async (a) => {
    const n = a[1] as Name, k = ACC(a[2]), s = a[3] as Sym, tl = a[4] === "1", q = BigInt(a[5]), mode = a[6] === "close" ? TRADE_MODE.CLOSE : TRADE_MODE.NETTED;
    const others = openOf(await pfl(k)).filter((l) => !l.market.equals(MK(s))).map((l) => l.market);
    const lpL = async () => { const l = openOf(await pfl(LP)).find((x) => x.market.equals(MK(s))); return l ? `${l.side === SIDE.LONG ? "L" : "S"} ${l.rawBasis}` : "flat"; };
    const before = await lpL(), m = await mkt(s);
    await attempt(a[0], n, `op-23 ${a[6]} fill: taker ${tl ? "BUYS" : "SELLS"} ${q} ${s} (taker legs ${J(summarizePfl(await pfl(k)).legs)}; LP ${s} leg before: ${before}; insFronted ${U(m.insFronted)} oiL ${m.oiLong} oiS ${m.oiShort})`, "lands", async () => fillIxs(n, k, s, tl, q, mode, others));
    say(`${a[0]} LP ${s}: ${before} -> ${await lpL()} | taker ${J(summarizePfl(await pfl(k)))} | ${s} ${J(mktLine(await mkt(s)))}`);
  },
  // wd4 <id> <name> <accName> <usd|all>
  wd4: async (a) => {
    const n = a[1] as Name, k = ACC(a[2]), p = await pfl(k), amt = a[3] === "all" ? p.capital : BigInt(a[3]) * 1_000_000n;
    await step(a[0], n, `WithdrawCollateral $${U(amt)} (capital ${U(p.capital)}; legs ${J(summarizePfl(p).legs)})`, async () => withdrawIxs(n, k, amt), [], { note: pnote(k) });
  },
  exit4: async (a) => { const n = a[1] as Name, k = ACC(a[2]); await closeAll(`${a[0]}`, n, k); await withdrawAllAndClose(`${a[0]}.exit`, n, k); },
  wdexit4: async (a) => { await withdrawAllAndClose(a[0], a[1] as Name, ACC(a[2])); },
  refresh4: async (a) => { await refreshOne(a[0], a[1] as Name, ACC(a[2]), a[3] as Sym, a.slice(4).join(" ")); },
  pfl4: async (a) => { for (const x of a) say(`${x}: ${J(summarizePfl(await pfl(x === "LP" ? LP : ACC(x))))}`); for (const s of SYMS) say(`${s} ${J(mktLine(await mkt(s)))}`); },
  pooldep4: async (a) => { await poolDep(a[0], a[1] as Name, a[2] as Sym, Number(a[3]) as 0 | 1, BigInt(a[4]) * 1_000_000n); },
  poolreq4: async (a) => { await poolReq(a[0], a[1] as Name, a[2] as Sym, Number(a[3]) as 0 | 1, ACC(`${a[1]}-${a[0]}`)); },
  poolwd4: async (a) => { const rc = ACC(`${a[1]}-${a[0]}`); await waitSlot((await rcOf(rc)).withdrawUnlockSlot + 2n, `${a[0]} delay`); await poolWd(`${a[0]}.wd`, a[1] as Name, a[2] as Sym, Number(a[3]) as 0 | 1, rc, "pred", "step"); await poolClose(`${a[0]}.close`, a[1] as Name, rc); },
};
const [phase, ...rest] = process.argv.slice(2);
const PH: Record<string, (a: string[]) => Promise<void>> = {
  ...ub4,
  users3: () => users3(), "pool-req3": async (a) => { await poolReq(a[0], a[1] as Name, a[2] as Sym, Number(a[3]) as 0 | 1, ACC(`${a[1]}-${a[0]}`)); }, "tara-netted": async () => { const a = ACC("tara-X"), l = (await legOf(a, "BTC"))!; const m = await mkt("BTC"); const cap = legCloseCapExact(l.rawBasis, m.oiLong, (m as any).rawBasisLong); await attempt("TA3.close-long-BTC-adl.netted", "tara", `close the ADL'd LONG BTC remainder by a NETTED sell of the close cap ${cap} (raw ${l.rawBasis}; LP has NO BTC leg)`, "600 (AMM refuses NETTED under ADL) or lands", async () => fillIxs("tara", a, "BTC", false, cap, TRADE_MODE.NETTED, [MK("ETH")])); await attempt("TA3.close-long-BTC-adl.mode1-cap", "tara", `mode-1 CLOSE of the close cap ${cap} again`, "125 (LP has no short BTC leg)", async () => fillIxs("tara", a, "BTC", true, cap, TRADE_MODE.CLOSE, [MK("ETH")])); }, churn3: async (a) => { const n = (a[1] ?? "rob") as Name, k = await openPortfolio(`${a[0]}.open`, n, `${n}-${a[0]}`, 60_000_000n); await openTo(`${a[0]}.short-BTC`, n, k, "BTC", false, BigInt(a[2] ?? "500") * 1_000_000n); await closeAll(`${a[0]}.close`, n, k); await withdrawAllAndClose(`${a[0]}.exit`, n, k); say(`BTC rewardAccrued ${U((await mkt("BTC")).rewardAccrued)}`); }, vrace: (a) => vrace(a), pools3: (a) => pools3(a), open3: () => open3(), "open-big": () => openBig(), reward2: (a) => reward2(a), liq3: (a) => liq3(a), exits3: (a) => exits3(a), xfront3: () => xfront3(),
  users: () => users(), trader: (a) => trader(a), refresh: refreshPfl,
  "trader-open": () => traderOpen(), "victims-open": () => victimsOpen(),
  liq: async (a) => { await liqAttempt(a[0], a[1] as Name, a[2].length > 30 ? new PublicKey(a[2]) : ACC(a[2]), a[3] as Sym, Number(a[4]) as 0 | 1, a[5] ?? "see code", BigInt(a[6] ?? "0"), a[7] ? ACC(a[7]) : undefined); },
  "wd-winners-first": () => wdWinnersFirst(), "wi-half": () => wiHalf(), "wi-cancel": () => wiCancel(), "wd-exit": () => wdExit(), "wi-fronted": () => wiFronted(), xfront: () => xfront(), "wd-setup": () => wdSetup(), "rob-churn": (a) => robChurn(a), "rob-churn2": (a) => robChurn2(a), "tara-close": () => taraClose(), "vlad-exit": (a) => vladExit(a), bf: () => bf(), exits1: () => exits1(), "axel-misc": () => axelMisc(), users2: () => users2(), fp: () => fp(), fp2: () => fp2(), fp3: () => fp3(), vlt: (a) => vlt(a),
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
  row: async (a) => { const iv = await inv(); row({ id: a[0], user: "-", what: a.slice(1).join(" "), ok: true, note: true, inv: iv.line, invOk: iv.ok, invProblems: iv.problems }); },
};
if (!PH[phase]) { console.error(`usage: _ub-devnet.ts ${Object.keys(PH).join(" | ")}`); process.exit(64); }
PH[phase](rest).then(() => process.exit(0), (e) => { console.error(maskSecrets(String(e?.stack ?? e))); process.exit(1); });
