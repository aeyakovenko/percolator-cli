/** Round 5: re-create the round-4 bounty markets with INSURANCE AT RISK (I_m fronting on) and migrate the prizes.
 *
 *  Why new markets: insurance is only ever drawn by FRONTING (Program.lean realizeWinnerPnl): when a winner leg settles
 *  while realizedPool < totalPosPnl, I_m fronts the gap iff maxFrontBps > 0. maxFrontBps is set ONLY at CreateMarket and
 *  markets are adminless from birth; the live BTC / ETH markets have maxFrontBps = 0, so their insurance can never be
 *  lost. CreateMarket is permissionless, so the same DEX gets two NEW markets with maxFrontBps = maxInsDrawBps = 10000.
 *
 *  DRY by default: reads, simulates (sigVerify off) and prints the plan; sends nothing, writes no keypair, no manifest.
 *    --devnet   send on devnet   (genesis-hash asserted; the old manifest must be stamped devnet)
 *    --live     send on MAINNET  (needs CONFIRM_MAINNET=yes; genesis-hash asserted; the old manifest must not be a devnet one)
 *    --only=create|migrate|fund|verify   one phase (default: all four, in this order)
 *  Idempotent: every account's keypair is persisted (0600) BEFORE the transaction that creates it and every step first
 *  checks the chain, so an interrupted run is simply started again.
 *
 *  Phases
 *   a create   per market (BTC, ETH): ONE transaction [createAccount(market), CreateMarket, createAccount(adapter cfg),
 *              InitAdapter] — oracleAuth = PDA(oracle_adapter, cfg) from birth, cfg pinned to the SAME Pyth PriceUpdateV2
 *              account + feed id + maxFeedAge + maxConf as the old market's adapter. On e3e534d market, adapter cfg and
 *              AMM ctx are ADMINLESS FROM BIRTH (Market@80, AdapterCfg@8, OracleAmmCtx@144 stay zero): the "burn the
 *              adapter admin / AMM owner" steps of older runbooks do not exist any more (ops return 102) — verified, not sent.
 *              Then a first adapter crank (an empty market snaps to the Pyth price: proves the oracle wiring), the reward
 *              cfg when rewardBps > 0, a NEW ownerless Pyth-fed OracleAmm ctx with the old ctx's frozen params and caps
 *              bound to a NEW LP portfolio, and a NEW userCross portfolio.
 *              FEES / FUNDING — NOT IDENTICAL, BY NECESSITY: e3e534d's checkFundingCfg budgets only the fee slice that is
 *              NOT routed to rewards, so the live combination (tradeFee 2 bps, rewardBps 10000, funding 100/500/100/1440)
 *              is REJECTED (103) for a new market; the live markets predate the guard. Decision (2026-12-04): the r5
 *              markets are created with fundingCfg = 0 (built-in funding OFF), tradeFeeBps unchanged (2) and
 *              rewardBps 5000: half of every trade fee goes to the market's own reward cfg (a NEW RewardCfg per market
 *              mirroring the old one's target mint / burn mode / epoch params), the other half to that market's
 *              INSURANCE (with funding off the non-reward fee slice is credited to I_m, not Dex.totalSurplus).
 *              Overrides: R5_REWARD_BPS (0 = all fees to insurance, no reward cfg), R5_TRADE_FEE_BPS, R5_FUNDING=keep
 *              (copy the old fundingCfg; then the guard must hold), R5_FUNDING_DECAY_SLOTS. The choice is immutable.
 *   b migrate  per OLD market, in this order (mainnet forensics 2026-12-04, the dust-ADL insurance pin):
 *                1 HEAL   adl back to ADL_ONE with our own legs: qty-1 `Trade mode=1` closes between the friendly long
 *                         and short portfolio (each burns ceil(raw/oi) = 2 raw for 1 OI on the haircut side); when no
 *                         friendly leg exists on the healthy side, ONE small open between two friendly portfolios first.
 *                         The count comes from src/lean/adl-heal.ts (a step simulator of the program's rounding).
 *                2 WithdrawInsurance of our receipt — in the SAME transaction as the last heal closes (nobody can re-pin in between)
 *                3 close what is left between our own portfolios (never before 1+2: closing the friendly leg first makes the pin unhealable)
 *              then withdraw the old userCross / LP collateral down to RESIDUAL_IM_MULT x initial margin of the legs that
 *              face THIRD PARTIES and cannot be closed bilaterally (and OLD_LP_KEEP_USD in the old LP so the old vault
 *              keeps quoting an exit). Re-run `--only=migrate` later to sweep what third parties have released.
 *   c fund     5 x TARGET: insurance receipts on both new markets, the vault portfolio (re-used: DEX-level, no legs),
 *              the new userCross and the new LP, userCross legs vs the new LP as in manifest.userCrossPosition (bilateral
 *              opens at mark), then exact top-ups.
 *   d verify   on-chain params (maxFrontBps, zero admin bytes, oracleAuth = adapter PDA, ctx ownerless + bound),
 *              dead admin ops (102), V == SPL == C+I+R+S+Rew, prizes == targets.
 *  The NEW manifest is written to R5_MANIFEST (default lean-mainnet-r5.json next to the old one, r4 schema so keepers
 *  switch with LEAN_MANIFEST alone); the old manifest is only ever READ.
 *  AFTER it on mainnet: point the Pyth keepers / monitor at the new manifest (the new markets go stale after 9000 slots
 *  without a crank and can then be wound down by anyone), update the README prize table.
 *
 *  Env: SOLANA_RPC_URL, LEAN_MANIFEST (lean-mainnet-r4.json), R5_MANIFEST, FUNDER_KEYPAIR (~/.config/solana/id.json),
 *       TARGET_USD (manifest topup.perTarget), MAX_FRONT_BPS (10000), MAX_INS_DRAW_BPS (10000), R5_TRADE_FEE_BPS,
 *       R5_REWARD_BPS (5000), R5_FUNDING (off | keep; default off), R5_FUNDING_DECAY_SLOTS, R5_LEGS ("BTC:3000,ETH:-100000"),
 *       RESIDUAL_IM_MULT (3), OLD_LP_KEEP_USD (25), HEAL_CLOSES_PER_TX (20), DRIFT_BPS (100), CONFIRM_MAINNET=yes. */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as fs from "fs";
import * as path from "path";
import {
  assertDevnet, assertMainnet, clusterOfGenesis, manifestCluster, MARKET_SIZE, ADAPTER_CFG_SIZE, REWARD_CFG_SIZE, ORACLE_AMM_CTX_SIZE, PORTFOLIO_SIZE, INS_RECEIPT_SIZE,
  SIDE, TRADE_MODE, BPS_DEN, ADL_ONE, accountKind, openLegs, parseDex, parseMarket, parsePortfolio, parseInsReceipt, parseAdapterConfig, parseOracleAmmCtx, parseRewardCfg, parsePriceUpdateV2,
  initPortfolio, depositCollateral, withdrawCollateral, depositInsurance, withdrawInsurance, refreshLeg, trade, setPortfolioMatcher, adapterCrank, rotateOracleAuth, burnMarketAdmin,
  oracleAmmUpdate, oracleAmmBurnOwner, withLegRefresh, realizeFlatLegs, insWithdrawReadyAt, packFundingCfg, oracleAmmMinHalfSpreadBps, planAdlHeal, maxBilateralClose, applyClose,
  type Market, type Portfolio, type VaultAccounts, type OracleAmmParams, type HealPlan,
} from "../src/lean/index.js";
import { HOME, U, mask, parseUsd, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, Checks, conservation, pflValue, insValue, deriveDexVault, sleep, errName } from "./_r4-eth-lib.js";
import {
  key32, adlState, healthy, legRaw, hasLeg, keypairFile, cloneMarketParams, SAME_PARAM_KEYS, marketWithPythAdapterIxs, rewardTokenAccountIxs, rewardCfgIxs, ownerlessPythAmmCtxIxs,
  rewAuthOf, oracleAuthOf, simulate, txBytes, pythCranker, TOKEN_ACCOUNT_SIZE, type AmmSlotSpec,
} from "./_r5-lib.js";

const argv = process.argv.slice(2);
const DEVNET = argv.includes("--devnet"), LIVE = argv.includes("--live"), SEND = DEVNET || LIVE;
const ONLY = argv.find((a) => a.startsWith("--only="))?.slice(7);
const PHASES = ["create", "migrate", "fund", "verify"] as const;
if (DEVNET && LIVE) throw new Error("--devnet and --live are mutually exclusive");
if (ONLY && !(PHASES as readonly string[]).includes(ONLY)) throw new Error(`--only must be one of ${PHASES.join(" | ")}`);
const env = (k: string, d: string) => (process.env[k] === undefined || process.env[k] === "" ? d : process.env[k]!);
if (!process.env.SOLANA_RPC_URL) throw new Error("set SOLANA_RPC_URL");
const conn = makeConn(process.env.SOLANA_RPC_URL);
const OLD_PATH = env("LEAN_MANIFEST", "lean-mainnet-r4.json");
const NEW_PATH = env("R5_MANIFEST", path.basename(OLD_PATH) === "lean-mainnet-r4.json" ? path.join(path.dirname(OLD_PATH), "lean-mainnet-r5.json") : path.join(path.dirname(OLD_PATH), "manifest-r5.json"));
if (path.resolve(NEW_PATH) === path.resolve(OLD_PATH) || /lean-mainnet-r[0-4]?\.json$/.test(path.basename(NEW_PATH)) || path.basename(NEW_PATH) === "lean-mainnet.json") throw new Error(`R5_MANIFEST ${NEW_PATH} would overwrite an existing round's manifest`);
const OLD = readManifest(OLD_PATH);
const funder = loadKp(env("FUNDER_KEYPAIR", `${HOME}/.config/solana/id.json`)), O = funder.publicKey;
const P = new PublicKey(OLD.percolator), DEX = new PublicKey(OLD.dex), ADP = new PublicKey(OLD.oracleAdapter), RM = new PublicKey(OLD.rewardModule), MINT = new PublicKey(OLD.usdc);
const AMM = new PublicKey(OLD.ammVault.matcherProgram);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const SYMS = Object.keys(OLD.pythOracle?.markets ?? {}).filter((s) => OLD.markets?.[s]);
const TARGET = parseUsd(env("TARGET_USD", String(OLD.topup?.perTarget ?? "1388.40")));
const MAX_FRONT = BigInt(env("MAX_FRONT_BPS", "10000")), MAX_INS_DRAW = BigInt(env("MAX_INS_DRAW_BPS", "10000"));
const RESIDUAL_IM_MULT = BigInt(env("RESIDUAL_IM_MULT", "3")), OLD_LP_KEEP = parseUsd(env("OLD_LP_KEEP_USD", "25"));
const HEAL_PER_TX = Number(env("HEAL_CLOSES_PER_TX", "20")), DRIFT_BPS = BigInt(env("DRIFT_BPS", "100"));
const WANT_LEGS: Record<string, bigint> = process.env.R5_LEGS
  ? Object.fromEntries(process.env.R5_LEGS.split(",").map((x) => { const [s, q] = x.split(":"); return [s.trim().toUpperCase(), BigInt(q)]; }))
  : Object.fromEntries(Object.entries(OLD.userCrossPosition?.legs ?? {}).map(([s, q]) => [s, BigInt(q as string)]));
const OLD_MKT = (s: string) => new PublicKey(OLD.markets[s].market), OLD_CFG = (s: string) => new PublicKey(OLD.pythOracle.markets[s].adapterCfg);
const OLD_RECEIPT = (s: string) => new PublicKey(OLD.markets[s].insReceipt ?? OLD.insReceipt), OLD_REWARD_CFG = (s: string) => new PublicKey(OLD.markets[s].rewardCfg ?? OLD.rewardCfg);
const OLD_UC = new PublicKey(OLD.prizes.userCross), OLD_LP = new PublicKey(OLD.ammVault.lpPortfolio), VAULT_PFL = new PublicKey(OLD.prizes.vaultPortfolio), OLD_CTX = new PublicKey(OLD.ammVault.ctx);

const ck = new Checks();
const sigs: Record<string, string> = {};
let txCount = 0, armed = false, cluster = "unknown";
/** The NEW manifest (in memory; written only when sending). */
const N: any = fs.existsSync(NEW_PATH) ? readManifest(NEW_PATH) : { round: 5, markets: {}, pythOracle: { markets: {} }, prizes: {}, migration: {}, signatures: {} };
const save = () => { if (!SEND) return; N.signatures = { ...(N.signatures ?? {}), ...sigs }; writeManifest(NEW_PATH, N); };
/** THE ONLY SIGNING PATH: refuses unless the cluster was asserted for the chosen mode. */
async function send(label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 400_000): Promise<string> {
  if (!SEND || !armed) throw new Error(`refusing to send "${label}": DRY run or cluster not asserted`);
  const sig = await sendTx(conn, funder, ixs, signers, cu);
  txCount++; sigs[label] = sig; console.log(`    tx ${label}: ${sig}`);
  return sig;
}
/** keypair of a NEW account, persisted 0600 next to the new manifest before anything is sent (in-memory only in a DRY run) */
const K = (name: string) => keypairFile(`${NEW_PATH}.${name}-keypair.json`, SEND).kp;
const market = async (k: PublicKey): Promise<Market> => parseMarket((await acct(conn, k))!);
const portfolio = async (k: PublicKey): Promise<Portfolio> => parsePortfolio((await acct(conn, k))!);
const kind = async (k: PublicKey) => { const b = await acct(conn, k); return b ? accountKind(b) : null; };
const want = (p: string) => !ONLY || ONLY === p;
const legsStr = (p: Portfolio) => openLegs(p).map((l) => `${l.sideName} ${l.rawBasis}@id${l.marketId}`).join(", ") || "flat";
const big = (_: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);
async function waitUntil(what: string, f: () => Promise<boolean>, tries = 40) { for (let i = 0; i < tries; i++) { if (await f()) return; await sleep(600); } throw new Error(`timed out waiting for ${what}`); }
async function walletUsdc(): Promise<bigint> { const b = await acct(conn, fTok); return b ? b.readBigUInt64LE(64) : 0n; }

/** Everything a keeper / monitor needs that does not depend on the new accounts: written BEFORE the first transaction, so
 *  that the r5 manifest is usable (LEAN_MANIFEST) even if a later phase stops. */
function stampStatic() {
  Object.assign(N, { commit: OLD.commit, round: 5, ...(OLD.cluster ? { cluster: OLD.cluster } : {}), ...(OLD.network ? { network: OLD.network } : {}), percolator: OLD.percolator, rewardModule: OLD.rewardModule,
    oracleAdapter: OLD.oracleAdapter, usdc: OLD.usdc, dex: OLD.dex, feeVault: OLD.feeVault, oracleAmmMatcher: OLD.oracleAmmMatcher ?? OLD.ammVault.matcherProgram, ownersKey: OLD.ownersKey,
    previous: { manifest: path.basename(OLD_PATH), markets: Object.fromEntries(SYMS.map((s) => [s, OLD.markets[s].market])), ammCtx: OLD.ammVault.ctx, userCross: OLD.prizes.userCross, lpPortfolio: OLD.ammVault.lpPortfolio, insReceipts: Object.fromEntries(SYMS.map((s) => [s, OLD_RECEIPT(s).toBase58()])) } });
  N.pythOracle = { ...Object.fromEntries(Object.entries(OLD.pythOracle).filter(([k]) => k !== "markets")), markets: N.pythOracle?.markets ?? {} };
  if (OLD.noAdmin?.programs) N.programs = OLD.noAdmin.programs;
  N.prizes = { ...(N.prizes ?? {}), vaultPortfolio: VAULT_PFL.toBase58() };
}
/** r4-schema aliases of the first market (BTC) at top level: what the single-market keepers read. */
function stampTopLevel() {
  const e = N.markets?.[SYMS[0]];
  if (!e?.market) return;
  Object.assign(N, { market: e.market, oracleAuth: e.oracleAuth, ...(e.insReceipt ? { insReceipt: e.insReceipt } : {}),
    ...Object.fromEntries(["rewardCfg", "rewAuth", "quoteVault", "targetEscrow", "burnSink"].filter((k) => e[k]).map((k) => [k, e[k]])) });
}
/** USDC the whole run still has to deposit vs what the wallet holds + what phase b returns (conservative: today's
 *  initial margin x RESIDUAL_IM_MULT stays behind; the legs left after the closes need less). */
async function usdcBudget(): Promise<{ need: bigint; wallet: bigint; back: bigint; short: bigint }> {
  const val = async (k?: string) => { if (!k) return 0n; const b = await acct(conn, new PublicKey(k)); return b && accountKind(b) === "portfolio" ? pflValue(parsePortfolio(b)) : 0n; };
  let need = 0n;
  for (const s of SYMS) { const r = N.markets?.[s]?.insReceipt, rb = r ? await acct(conn, new PublicKey(r)) : null; const v = rb && N.markets[s].market ? insValue(parseInsReceipt(rb).shares, await market(new PublicKey(N.markets[s].market))) : 0n; need += v >= TARGET ? 0n : TARGET - v; }
  for (const v of [await val(VAULT_PFL.toBase58()), await val(N.prizes?.userCross), await val(N.ammVault?.lpPortfolio)]) need += v >= TARGET ? 0n : TARGET - v;
  let back = 0n;
  for (const s of SYMS) { const rb = await acct(conn, OLD_RECEIPT(s)); if (rb) back += insValue(parseInsReceipt(rb).shares, await market(OLD_MKT(s))); }
  for (const [key, floor] of [[OLD_UC, 0n], [OLD_LP, OLD_LP_KEEP]] as [PublicKey, bigint][]) { const p = await portfolio(key); const tot = p.capital + p.totalLockedMm, im = RESIDUAL_IM_MULT * p.totalIm, keep = im > floor ? im : floor; back += tot > keep ? tot - keep : 0n; }
  const wallet = await walletUsdc(), have = wallet + back;
  return { need, wallet, back, short: have >= need ? 0n : need - have };
}

// ====================================================================== fee / funding choice (immutable at birth)
function newFeeParams(old: Market): { tradeFeeBps: bigint; rewardBps: bigint; fundingCfg: bigint; why: string | null } {
  const tradeFeeBps = BigInt(env("R5_TRADE_FEE_BPS", old.tradeFeeBps.toString())), rewardBps = BigInt(env("R5_REWARD_BPS", "5000"));
  const mode = env("R5_FUNDING", "off");
  if (mode !== "off" && mode !== "keep") throw new Error("R5_FUNDING must be off or keep");
  let fundingCfg = mode === "off" ? 0n : old.fundingCfg;
  if (mode === "keep" && process.env.R5_FUNDING_DECAY_SLOTS && old.funding) fundingCfg = packFundingCfg({ ...old.funding, decaySlots: Number(process.env.R5_FUNDING_DECAY_SLOTS) });
  // Program.lean checkFundingCfg (e3e534d): irrecFee = tradeFee - floor(tradeFee * rewardBps / 1e4) must be > 0 and
  // max(maxFund8hBps, maxMoveBps) * decaySlots <= irrecFee * 72000
  let why: string | null = null;
  if (fundingCfg !== 0n) {
    const cap = (fundingCfg >> 32n) & 0xffffn, decay = (fundingCfg >> 48n) & 0xffffn;
    const irrec = tradeFeeBps - (tradeFeeBps * rewardBps) / BPS_DEN, worst = (cap > old.maxMoveBps ? cap : old.maxMoveBps) * decay;
    if (irrec <= 0n || worst > irrec * 72_000n) why = `checkFundingCfg: irrecoverable fee ${irrec} bps (tradeFee ${tradeFeeBps} - reward share) x 72000 = ${irrec * 72_000n} < max(maxFund8h ${cap}, maxMove ${old.maxMoveBps}) x decaySlots ${decay} = ${worst}`;
  }
  return { tradeFeeBps, rewardBps, fundingCfg, why };
}
const liveCombinationRejected = (old: Market) => { if (old.fundingCfg === 0n) return false; const cap = (old.fundingCfg >> 32n) & 0xffffn, decay = (old.fundingCfg >> 48n) & 0xffffn, irrec = old.tradeFeeBps - (old.tradeFeeBps * old.rewardBps) / BPS_DEN; return irrec <= 0n || (cap > old.maxMoveBps ? cap : old.maxMoveBps) * decay > irrec * 72_000n; };

// ====================================================================== a. create
async function create() {
  console.log("\n[a create: markets with fronting + Pyth adapters + ownerless AMM ctx + new portfolios]");
  const dex = parseDex((await acct(conn, DEX))!);
  ck.ok(dex.quoteMint.equals(MINT), `DEX ${DEX.toBase58()}: quote mint ${MINT.toBase58()}, createFee $${U(dex.createFee)} per market, next market id ${dex.nextMarketId}`);
  const rentOf = async (n: number) => conn.getMinimumBalanceForRentExemption(n);
  let rent = 0;
  for (const s of SYMS) {
    const old = await market(OLD_MKT(s)), oldCfg = parseAdapterConfig((await acct(conn, OLD_CFG(s)))!);
    const fee = newFeeParams(old);
    const mKp = K(`${s}-market`), aKp = K(`${s}-adapter-cfg`);
    const useReward = fee.rewardBps > 0n, rKp = useReward ? K(`${s}-reward-cfg`) : null;
    const rewAuth = rKp ? rewAuthOf(RM, rKp.publicKey) : undefined;
    const MKT = mKp.publicKey, CFG = aKp.publicKey, pda = oracleAuthOf(ADP, CFG);
    // initial price: the Pyth price account the adapter will read (the first crank of an EMPTY market snaps to it anyway)
    let initPrice = old.markPrice;
    try { const pu = parsePriceUpdateV2((await acct(conn, oldCfg.feed))!); if (pu.priceE6 && pu.priceE6 > 0n) initPrice = pu.priceE6; } catch { /* keep the old mark */ }
    const e: any = (N.markets[s] ??= {});
    if (liveCombinationRejected(old)) ck.note(`${s}: the live market's own fee/funding combination (tradeFee ${old.tradeFeeBps}, rewardBps ${old.rewardBps}, funding ${JSON.stringify(old.funding)}) is REJECTED by e3e534d for a NEW market (grandfathered) — using tradeFee ${fee.tradeFeeBps}, rewardBps ${fee.rewardBps}, fundingCfg ${fee.fundingCfg}${fee.fundingCfg === 0n ? ` (built-in funding OFF; ${Number(fee.rewardBps) / 100}% of the fee -> the market's reward cfg, the rest -> its insurance)` : ""}`);
    if (fee.why) { ck.ok(false, `${s}: the chosen fee/funding combination would be rejected (103) — ${fee.why}`); continue; }
    const params = cloneMarketParams({ ...old, tradeFeeBps: fee.tradeFeeBps, rewardBps: fee.rewardBps, fundingCfg: fee.fundingCfg } as Market, { initPrice, maxFrontBps: MAX_FRONT, maxInsDrawBps: MAX_INS_DRAW, rewardRecipient: rewAuth });
    const exists = (await kind(MKT)) === "market";
    if (!exists) {
      const ixs = await marketWithPythAdapterIxs(conn, { percolator: P, adapter: ADP, dex: DEX, mint: MINT, creator: O, creatorToken: fTok, feeVault: dex.feeVault, market: MKT, adapterCfg: CFG, params,
        feed: oldCfg.feed, feedId: oldCfg.feedId, maxFeedAge: oldCfg.maxFeedAge, maxConfBps: oldCfg.maxConfBps });
      const bytes = txBytes(O, ixs, 3), sim = await simulate(conn, O, ixs);
      rent += (await rentOf(MARKET_SIZE)) + (await rentOf(ADAPTER_CFG_SIZE));
      console.log(`  ${s}: CreateMarket(maxFrontBps ${MAX_FRONT}, maxInsDrawBps ${MAX_INS_DRAW}, init $${U(initPrice)}, im ${old.imBps} mm ${old.mmBps} liqFee ${old.liqFeeBps} tradeFee ${fee.tradeFeeBps} maxMove ${old.maxMoveBps} maxStaleness ${old.maxStaleness} exitWindow ${old.exitWindow} maxOi ${old.maxOi} minMm ${old.minMm} fundingCfg ${fee.fundingCfg} rewardBps ${fee.rewardBps})`);
      console.log(`      + InitAdapter(Pyth ${oldCfg.feed.toBase58()}, feed id ${oldCfg.feedId.toString("hex").slice(0, 16)}…, maxFeedAge ${oldCfg.maxFeedAge} s, maxConf ${oldCfg.maxConfBps} bps); oracleAuth = adapter PDA ${SEND ? pda.toBase58() : "(of the cfg key generated at send time)"}`);
      if (!ck.ok(sim.ok && bytes <= 1232, `${s}: [createAccount, CreateMarket, createAccount, InitAdapter] simulates ${sim.name} against the deployed program (${sim.cu} CU, ${bytes} B)`)) continue;
      if (!SEND) { console.log(`  -> TODO ${s}: send it (one transaction), first adapter crank${useReward ? ", reward cfg" : ""}`); continue; }
      Object.assign(e, { market: MKT.toBase58(), adapterCfg: CFG.toBase58(), oracleAuth: pda.toBase58(), ...(rKp ? { rewardCfg: rKp.publicKey.toBase58(), rewAuth: rewAuth!.toBase58() } : {}) }); save();
      await send(`create.${s}.market+adapter`, ixs, [mKp, aKp]);
      await waitUntil(`${s} market`, async () => (await kind(MKT)) === "market" && (await kind(CFG)) === "adapterCfg");
    } else console.log(`  ${s}: market ${MKT.toBase58()} already exists`);
    const mb = (await acct(conn, MKT))!, m = parseMarket(mb), cb = (await acct(conn, CFG))!, c = parseAdapterConfig(cb);
    Object.assign(e, { market: MKT.toBase58(), marketId: m.marketId.toString(), adapterCfg: CFG.toBase58(), oracleAuth: pda.toBase58(), maxMoveBps: Number(m.maxMoveBps), tradeFeeBps: Number(m.tradeFeeBps), rewardBps: Number(m.rewardBps),
      maxFrontBps: Number(m.maxFrontBps), maxInsDrawBps: Number(m.maxInsDrawBps), initPrice: e.initPrice ?? m.markPrice.toString(), createdAt: e.createdAt ?? new Date().toISOString(), replaces: OLD_MKT(s).toBase58() });
    N.pythOracle.markets[s] = { ...(N.pythOracle.markets[s] ?? {}), feedId: c.feedId.toString("hex"), priceFeedAccount: c.feed.toBase58(), adapterCfg: CFG.toBase58(), oracleAuthPda: pda.toBase58(), maxFeedAgeSec: Number(c.maxFeedAge), maxConfBps: Number(c.maxConfBps),
      createdAt: N.pythOracle.markets[s]?.createdAt ?? new Date().toISOString(), rotatedAt: N.pythOracle.markets[s]?.rotatedAt ?? new Date().toISOString(), note: "oracleAuth = the adapter PDA from birth (no operator key ever)" };
    stampTopLevel(); save();
    ck.ok(m.maxFrontBps === MAX_FRONT && m.maxInsDrawBps === MAX_INS_DRAW && m.oracleAuth.equals(pda) && key32(mb, 80) === "ZERO" && key32(cb, 8) === "ZERO" && c.market.equals(MKT) && c.feed.equals(oldCfg.feed) && c.feedId.equals(oldCfg.feedId),
      `${s} market ${MKT.toBase58()} (id ${m.marketId}): maxFrontBps ${m.maxFrontBps}, maxInsDrawBps ${m.maxInsDrawBps}, oracleAuth = adapter PDA, market + adapter admin bytes ZERO, adapter pinned to the old market's Pyth account + feed id`);
    // first crank: an empty market snaps to the Pyth price (permissionless; proves the adapter PDA drives this market)
    if (m.oiLong === 0n && m.rawBasisLong === 0n && m.lastOracleSlot <= BigInt(e.createdSlot ?? m.lastOracleSlot)) {
      e.createdSlot ??= m.lastOracleSlot.toString();
      const bare = [adapterCrank(ADP, { cfg: CFG, market: MKT, feed: c.feed, percolator: P })];
      const sim = await simulate(conn, O, bare);
      try {
        if (sim.ok) await send(`create.${s}.first-crank`, bare);
        else if (DEVNET) { console.log(`    bare adapter crank simulates ${sim.name} (the Pyth account is stale: no keeper here) -> posting a fresh Pyth update first`);
          const r = await pythCranker(conn, funder, { adapter: ADP, adapterCfg: CFG, percolator: P, market: MKT, feedId: c.feedId.toString("hex"), symbol: s, shardId: OLD.pythOracle.shardId, treasuryId: OLD.pythOracle.treasuryId, seedTag: "r5m" }).crank();
          txCount++; if (r.sig) sigs[`create.${s}.first-crank`] = r.sig; }
        else ck.note(`${s}: the first adapter crank simulates ${sim.name} — the Pyth account is not fresh right now; the keepers' first crank will snap the mark`);
        const m2 = await market(MKT);
        if (m2.lastOracleSlot > m.lastOracleSlot) { ck.ok(true, `${s}: first Pyth adapter crank accepted — mark $${U(m.markPrice)} -> $${U(m2.markPrice)} (empty market snaps to the feed)`); e.firstCrankAt = new Date().toISOString(); }
      } catch (err) { ck.note(`${s}: first adapter crank failed (${errName(err)}) — not fatal, the keepers crank it`); }
      save();
    }
    // reward module wiring (only when rewardBps > 0): same target mint / burn mode / epoch params as the old market's cfg
    if (useReward && rKp) {
      const RC = rKp.publicKey;
      if ((await kind(RC)) !== "rewardCfg") {
        const like = parseRewardCfg((await acct(conn, OLD_REWARD_CFG(s)))!);
        const names = like.burnMode === 1 ? ["quoteVault", "targetEscrow", "burnSink"] : ["quoteVault", "targetEscrow"];
        const tk = Object.fromEntries(names.map((n) => [n, K(`${s}-reward-${n}`)]));
        const missing: string[] = []; for (const n of names) if (!(await acct(conn, tk[n].publicKey))) missing.push(n);
        if (missing.length) await send(`create.${s}.reward-token-accounts`, await rewardTokenAccountIxs(conn, O, rewAuth!, missing.map((n) => ({ key: tk[n].publicKey, mint: n === "quoteVault" ? MINT : like.targetMint }))), missing.map((n) => tk[n]));
        await send(`create.${s}.reward-cfg`, await rewardCfgIxs(conn, { rewardModule: RM, percolator: P, dex: DEX, market: MKT, quoteMint: MINT, payer: O, cfg: RC, quoteVault: tk.quoteVault.publicKey, targetEscrow: tk.targetEscrow.publicKey, burnSink: tk.burnSink?.publicKey, like }), [rKp]);
        await waitUntil(`${s} reward cfg`, async () => (await kind(RC)) === "rewardCfg");
        Object.assign(e, { rewardCfg: RC.toBase58(), rewAuth: rewAuth!.toBase58(), ...Object.fromEntries(names.map((n) => [n, tk[n].publicKey.toBase58()])) }); save();
      }
      stampTopLevel(); save();
      const rc = parseRewardCfg((await acct(conn, RC))!);
      ck.ok(rc.market.equals(MKT) && m.rewardRecipient.equals(rewAuth!), `${s}: reward cfg ${RC.toBase58()} bound to the new market, Market.rewardRecipient = PDA(rewm, cfg)`);
    }
  }
  // ---- ownerless Pyth-fed AMM ctx with the OLD ctx's frozen params + caps, a NEW LP bound to it, a NEW userCross
  const oc = parseOracleAmmCtx((await acct(conn, OLD_CTX))!);
  const oldIds = Object.fromEntries(await Promise.all(SYMS.map(async (s) => [s, (await market(OLD_MKT(s))).marketId] as const)));
  const ctxKp = K("amm-ctx"), lpKp = K("lp"), ucKp = K("user-cross"), CTX = ctxKp.publicKey, LP = lpKp.publicKey, UC = ucKp.publicKey;
  const params = { baseSpreadBps: oc.baseSpreadBps, reduceSpreadBps: oc.reduceSpreadBps, maxSkewBps: oc.maxSkewBps, impactBps: oc.impactBps, confMultBps: oc.confMultBps, maxUtilBps: oc.maxUtilBps,
    crossBetaBps: Number(oc.crossBetaBps), toxicFlowMaxBps: Number(oc.toxicFlowMaxBps), basisSurchargeBps: Number(oc.basisSurchargeBps), quadImpactBps: Number(oc.quadImpactBps), volMultBps: Number(oc.volMultBps), ewmaDecaySlots: Number(oc.ewmaDecaySlots) } as unknown as OracleAmmParams;
  const floor = oracleAmmMinHalfSpreadBps({ baseSpreadBps: oc.baseSpreadBps, reduceSpreadBps: oc.reduceSpreadBps, maxSkewBps: oc.maxSkewBps, crossBetaBps: oc.crossBetaBps } as any);
  console.log(`  AMM ctx: base ${oc.baseSpreadBps} reduce ${oc.reduceSpreadBps} maxSkew ${oc.maxSkewBps} crossBeta ${oc.crossBetaBps} volMult ${oc.volMultBps} impact ${oc.impactBps} quad ${oc.quadImpactBps} toxicFlowMax ${oc.toxicFlowMaxBps} basisSurcharge ${oc.basisSurchargeBps} ewmaDecaySlots ${oc.ewmaDecaySlots} confMult ${oc.confMultBps} maxUtil ${oc.maxUtilBps} (floor ${floor} bps) — copied from ${OLD_CTX.toBase58()}, frozen at birth`);
  for (const sl of oc.slots) { const s = SYMS.find((x) => oldIds[x] === sl.marketId); console.log(`    ${s ?? `id ${sl.marketId}`}: caps maxInv ${sl.maxInvQty} / maxFill ${sl.maxFillQty}, maxFeedAge ${sl.maxFeedAge} s, maxConf ${sl.maxConfBps} bps, corrGroup ${sl.corrGroup}`); }
  rent += (await rentOf(ORACLE_AMM_CTX_SIZE)) + 2 * (await rentOf(PORTFOLIO_SIZE)) + 2 * (await rentOf(INS_RECEIPT_SIZE));
  if (BigInt(env("R5_REWARD_BPS", "5000")) > 0n) rent += 2 * ((await rentOf(REWARD_CFG_SIZE)) + 3 * (await rentOf(TOKEN_ACCOUNT_SIZE)));
  console.log(`  rent for every new account (2 markets, 2 adapter cfgs, ctx, 2 portfolios, 2 insurance receipts${BigInt(env("R5_REWARD_BPS", "5000")) > 0n ? ", 2 reward cfgs + 6 token accounts" : ""}): ${(rent ? rent : 0) / LAMPORTS_PER_SOL} SOL${rent ? "" : " (all exist)"}; wallet ${((await conn.getBalance(O)) / LAMPORTS_PER_SOL).toFixed(4)} SOL`);
  const ready = SYMS.every((s) => N.markets[s]?.marketId);
  if (!ready) { console.log("  -> TODO after the markets exist: [createAccount(ctx), InitOracleAmm (ctx signs, ownerless), createAccount(LP), InitPortfolio, SetPortfolioMatcher(LP -> ctx)] and [createAccount(userCross), InitPortfolio]"); return; }
  if ((await kind(CTX)) !== "oracleAmmCtx" || (await kind(LP)) !== "portfolio") {
    const slots: AmmSlotSpec[] = [];
    for (const sl of oc.slots) {
      const s = SYMS.find((x) => oldIds[x] === sl.marketId);
      if (!s) throw new Error(`old AMM ctx slot for market id ${sl.marketId} is not one of ${SYMS.join(", ")}`);
      const c = parseAdapterConfig((await acct(conn, new PublicKey(N.markets[s].adapterCfg)))!);
      slots.push({ symbol: s, marketId: BigInt(N.markets[s].marketId), market: new PublicKey(N.markets[s].market), adapterCfg: new PublicKey(N.markets[s].adapterCfg), feed: c.feed, feedId: c.feedId, corrGroup: sl.corrGroup,
        maxInvQty: sl.maxInvQty, maxFillQty: sl.maxFillQty, maxFeedAge: sl.maxFeedAge, maxConfBps: sl.maxConfBps });
    }
    const ixs: TransactionInstruction[] = [], signers: Keypair[] = [];
    if ((await kind(CTX)) !== "oracleAmmCtx") { ixs.push(...await ownerlessPythAmmCtxIxs(conn, { matcher: AMM, percolator: P, payer: O, ctx: CTX, params, slots })); signers.push(ctxKp); }
    if ((await kind(LP)) !== "portfolio") { ixs.push(SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: LP, lamports: await rentOf(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }), initPortfolio(P, { dex: DEX, portfolio: LP, owner: O })); signers.push(lpKp); }
    ixs.push(setPortfolioMatcher(P, { portfolio: LP, owner: O, matcherCtx: CTX }));
    const sim = await simulate(conn, O, ixs);
    if (!ck.ok(sim.ok, `[create ctx, InitOracleAmm, create LP, InitPortfolio, SetPortfolioMatcher] simulates ${sim.name} (${sim.cu} CU, ${txBytes(O, ixs, 1 + signers.length)} B)`)) return;
    if (!SEND) { console.log("  -> TODO send it"); return; }
    N.ammVault = { ...(N.ammVault ?? {}), ctx: CTX.toBase58(), lpPortfolio: LP.toBase58() }; save();
    await send("create.amm-ctx+lp", ixs, signers);
    await waitUntil("AMM ctx + LP", async () => (await kind(CTX)) === "oracleAmmCtx" && (await kind(LP)) === "portfolio" && (await portfolio(LP)).matcherCtx.equals(CTX));
  }
  if ((await kind(UC)) !== "portfolio") {
    const ixs = [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: UC, lamports: await rentOf(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }), initPortfolio(P, { dex: DEX, portfolio: UC, owner: O })];
    if (!SEND) { console.log("  -> TODO create the new userCross portfolio"); return; }
    await send("create.user-cross", ixs, [ucKp]);
    await waitUntil("userCross", async () => (await kind(UC)) === "portfolio");
  }
  const nb = (await acct(conn, CTX))!, nc = parseOracleAmmCtx(nb), lp = await portfolio(LP);
  const sameParams = (["baseSpreadBps", "reduceSpreadBps", "maxSkewBps", "impactBps", "confMultBps", "maxUtilBps", "crossBetaBps", "toxicFlowMaxBps", "basisSurchargeBps", "quadImpactBps", "volMultBps", "ewmaDecaySlots"] as const).every((k) => nc[k] === oc[k]);
  ck.ok(key32(nb, 144) === "ZERO" && nc.owner === null && !nc.paused && sameParams && nc.slots.every((sl) => sl.feedType === 1 && sl.pinFeedId) && lp.matcherCtx.equals(CTX) && lp.owner.equals(O),
    `AMM ctx ${CTX.toBase58()}: ownerless from birth (bytes 144..176 ZERO), params == ${OLD_CTX.toBase58().slice(0, 8)}…, every slot reads its market's Pyth account; LP ${LP.toBase58()} bound`);
  for (const sl of nc.slots) { const o = oc.slots.find((x) => SYMS.find((s) => oldIds[s] === x.marketId) === SYMS.find((s) => N.markets[s].marketId === sl.marketId.toString()));
    ck.ok(!!o && o.maxInvQty === sl.maxInvQty && o.maxFillQty === sl.maxFillQty && o.maxFeedAge === sl.maxFeedAge && o.maxConfBps === sl.maxConfBps && o.feedAccount.equals(sl.feedAccount), `AMM slot id ${sl.marketId}: caps ${sl.maxInvQty} / ${sl.maxFillQty}, maxFeedAge ${sl.maxFeedAge} s, maxConf ${sl.maxConfBps} bps, feed ${sl.feedAccount.toBase58()} == the old slot`); }
  N.ammVault = { kind: "OracleAmm", layout: "b8208ca", matcherProgram: AMM.toBase58(), ctx: CTX.toBase58(), lpPortfolio: LP.toBase58(), ownerKey: null,
    baseSpreadBps: Number(nc.baseSpreadBps), reduceSpreadBps: Number(nc.reduceSpreadBps), maxSkewBps: Number(nc.maxSkewBps), impactBps: Number(nc.impactBps), confMultBps: Number(nc.confMultBps), maxUtilBps: Number(nc.maxUtilBps),
    crossBetaBps: Number(nc.crossBetaBps), toxicFlowMaxBps: Number(nc.toxicFlowMaxBps), basisSurchargeBps: Number(nc.basisSurchargeBps), quadImpactBps: Number(nc.quadImpactBps), volMultBps: Number(nc.volMultBps), ewmaDecaySlots: Number(nc.ewmaDecaySlots),
    halfSpreadBps: Number(nc.baseSpreadBps), minHalfSpreadBps: Number(floor), feeOnTop: true, feedBandFloorBps: OLD.ammVault.feedBandFloorBps, allowedMarketIds: nc.slots.map((x) => x.marketId.toString()),
    markets: nc.slots.map((sl) => { const s = SYMS.find((x) => N.markets[x].marketId === sl.marketId.toString())!; return { symbol: s, marketId: sl.marketId.toString(), market: N.markets[s].market, feedType: 1, feedAccount: sl.feedAccount.toBase58(), feedProgram: sl.feedOwner.toBase58(),
      corrGroup: sl.corrGroup, tradeFeeBps: Number(sl.tradeFeeBps), maxInvQty: sl.maxInvQty.toString(), maxFillQty: sl.maxFillQty.toString(), maxFeedAge: sl.maxFeedAge.toString(), maxFeedAgeUnit: "seconds", maxConfBps: sl.maxConfBps.toString() }; }),
    oracleAmm: true, createdAt: N.ammVault?.createdAt ?? new Date().toISOString(), previousCtx: OLD_CTX.toBase58(), matcherRev: OLD.ammVault.matcherRev, feed: "pyth", matcherSha256: OLD.ammVault.matcherSha256 };
  N.prizes = { ...(N.prizes ?? {}), userCross: UC.toBase58(), userLong: UC.toBase58(), ammLp: LP.toBase58(), vaultPortfolio: VAULT_PFL.toBase58() };
  save();
}

// ====================================================================== b. migrate
interface Friendly { name: string; key: PublicKey; p: Portfolio }
async function friendlies(): Promise<Friendly[]> {
  const out: Friendly[] = [];
  for (const [name, key] of [["userCross", OLD_UC], ["LP", OLD_LP], ["vault", VAULT_PFL]] as [string, PublicKey][]) { const p = await portfolio(key); if (p.owner.equals(O)) out.push({ name, key, p }); }
  return out;
}
/** Who holds our long and our short in `mid`; a missing side falls back to a friendly portfolio with no leg there (LP, vault, userCross). */
function pickSides(fr: Friendly[], mid: bigint): { long: Friendly | null; short: Friendly | null; longRaw: bigint; shortRaw: bigint } {
  const best = (side: number) => fr.map((f) => ({ f, raw: legRaw(f.p, mid, side) })).filter((x) => x.raw > 0n).sort((a, b) => (b.raw > a.raw ? 1 : -1))[0];
  const L = best(SIDE.LONG), S = best(SIDE.SHORT);
  const helper = (not: Friendly | undefined) => ["LP", "vault", "userCross"].map((n) => fr.find((f) => f.name === n)).find((f) => f && f !== not && !hasLeg(f.p, mid)) ?? null;
  return { long: L?.f ?? helper(S?.f), short: S?.f ?? helper(L?.f), longRaw: L?.raw ?? 0n, shortRaw: S?.raw ?? 0n };
}
const tradeIx = (mkt: PublicKey, long: PublicKey, short: PublicKey, mode: number, qty: bigint) => trade(P, { dex: DEX, market: mkt, longPortfolio: long, longOwner: O, shortPortfolio: short, shortOwner: O, mode, qty });

async function migrate() {
  console.log("\n[b migrate: heal the dust-ADL pin -> WithdrawInsurance -> close our own legs -> withdraw]");
  const rec: any = (N.migration ??= {});
  rec.startedAt ??= new Date().toISOString();
  for (const s of SYMS) {
    const MKT = OLD_MKT(s), RCPT = OLD_RECEIPT(s);
    const m = await market(MKT), mid = m.marketId, fr = await friendlies();
    const rb = await acct(conn, RCPT), shares = rb ? parseInsReceipt(rb).shares : 0n;
    const sides = pickSides(fr, mid);
    console.log(`  ${s} old market ${MKT.toBase58()} (id ${mid}): oi ${m.oiLong}/${m.oiShort} rawBasis ${m.rawBasisLong}/${m.rawBasisShort} adl ${m.adlLong}/${m.adlShort}, insurance $${U(m.insurance)} (ours ${shares} of ${m.totalInsShares} shares = $${U(insValue(shares, m))}), insFronted ${m.insFronted}`);
    console.log(`      our legs: ${fr.map((f) => `${f.name} ${openLegs(f.p).filter((l) => l.marketId === mid).map((l) => `${l.sideName} ${l.rawBasis}`).join("") || "-"}`).join(" | ")}; heal pair: long ${sides.long?.name ?? "none"} (raw ${sides.longRaw}) / short ${sides.short?.name ?? "none"} (raw ${sides.shortRaw})`);
    const plan: HealPlan = planAdlHeal(adlState(m), { longRaw: sides.longRaw, shortRaw: sides.shortRaw }, { allowOpen: m.statusName === "Active" });
    const empty = m.oiLong === 0n && m.oiShort === 0n && m.rawBasisLong === 0n && m.rawBasisShort === 0n;
    // ---- 1 + 2: heal, then WithdrawInsurance in the same transaction as the last heal closes
    if (shares > 0n || plan.haircutSide !== "none") {
      if (plan.haircutSide !== "none") {
        if (!ck.ok(plan.healable && !!sides.long && !!sides.short, `${s}: dust-ADL pin on the ${plan.haircutSide} side is healable with our own legs — ${plan.reason} (-> oi ${plan.after.oiLong}/${plan.after.oiShort} rawBasis ${plan.after.rawLong}/${plan.after.rawShort})`)) {
          ck.note(`${s}: insurance stays pinned (WithdrawInsurance = 118) until the residue holder closes; nothing is closed here — closing our legs first would only make it worse`);
          continue;
        }
      } else console.log(`      adl is ADL_ONE on both sides: no heal needed`);
      const healIxs = plan.steps.map((st) => tradeIx(MKT, sides.long!.key, sides.short!.key, st.kind === "open" ? TRADE_MODE.OPEN : TRADE_MODE.CLOSE, st.qty));
      const wd = shares > 0n ? [withdrawInsurance(P, V, { market: MKT, receipt: RCPT, lp: O, destToken: fTok, burnShares: shares })] : [];
      if (shares > 0n && m.insFronted > 0n) ck.note(`${s}: insFronted ${m.insFronted} > 0 — WithdrawInsurance fails 118 until every loser has repaid (refresh the losing legs)`);
      if (shares > 0n) {
        const pinned = await simulate(conn, O, wd);
        console.log(`      WithdrawInsurance alone, right now: ${pinned.name}${pinned.code === 118 ? (plan.haircutSide !== "none" ? "  <- the pin" : "  <- cooldown / fronted") : ""}`);
        const rdy = insWithdrawReadyAt(parseInsReceipt(rb!), await conn.getSlot("confirmed"));
        if (!empty && !rdy.ready) { if (SEND) { console.log(`      waiting ${rdy.slotsLeft} slots for the 160-slot deposit cooldown`); await sleep(Number(rdy.slotsLeft) * 420 + 2000); } else ck.note(`${s}: our receipt is inside the 160-slot deposit cooldown (${rdy.slotsLeft} slots left)`); }
      }
      // chunks: all but the last carry only heal steps; the last = remaining heal steps + WithdrawInsurance (atomic)
      const chunks: TransactionInstruction[][] = [];
      for (let i = 0; i < healIxs.length; i += HEAL_PER_TX) chunks.push(healIxs.slice(i, i + HEAL_PER_TX));
      if (!chunks.length) chunks.push([]);
      chunks[chunks.length - 1].push(...wd);
      if (chunks.length > 1) ck.note(`${s}: ${plan.closes} heal closes need ${chunks.length} transactions; only the LAST one is atomic with WithdrawInsurance`);
      const wrap = async (ixs: TransactionInstruction[]) => (await withLegRefresh(conn, ixs, { percolator: P, matcher: AMM })).instructions;
      if (!SEND) {
        const first = await wrap(chunks[0]);
        const sim = await simulate(conn, O, first);
        ck.ok(sim.ok, `${s}: [${plan.steps.filter((x) => x.kind === "open").map((x) => `open ${x.qty}`).concat(plan.closes ? [`${Math.min(plan.closes, HEAL_PER_TX)} x close 1`] : []).join(", ") || "no heal"}${chunks.length === 1 && wd.length ? `, WithdrawInsurance(${shares} shares = $${U(insValue(shares, m))})` : ""}] simulates ${sim.name} against the live state (${sim.cu} CU, ${txBytes(O, first, 1)} B)`);
        // full sequence incl. the close of what is left between our portfolios, as ONE simulated transaction (when it fits)
        if (chunks.length === 1 && sides.long && sides.short) {
          const q = maxBilateralClose(plan.after, plan.legsAfter);
          if (q > 0n) {
            const all = await wrap([...chunks[0], tradeIx(MKT, sides.long.key, sides.short.key, TRADE_MODE.CLOSE, q)]);
            const sim2 = txBytes(O, all, 1) <= 1232 ? await simulate(conn, O, all) : null;
            if (sim2) ck.ok(sim2.ok, `${s}: the whole sequence [heal, WithdrawInsurance, close ${q} ${sides.long.name}/${sides.short.name}] simulates ${sim2.name} (${sim2.cu} CU)`);
            const wrong = await wrap([tradeIx(MKT, sides.long.key, sides.short.key, TRADE_MODE.CLOSE, maxBilateralClose(adlState(m), { longRaw: sides.longRaw, shortRaw: sides.shortRaw })), ...wd]);
            if (plan.haircutSide !== "none" && wd.length && sides.longRaw > 0n && sides.shortRaw > 0n) { const bad = await simulate(conn, O, wrong); console.log(`      (the WRONG order — close our legs first, then WithdrawInsurance — simulates ${bad.name})`); }
            const after = applyClose(plan.after, plan.legsAfter, q)!;
            console.log(`      then: close ${q} between ${sides.long.name} and ${sides.short.name} -> market oi ${after.m.oiLong}/${after.m.oiShort}; left facing third parties: long raw ${after.legs.longRaw}, short raw ${after.legs.shortRaw}`);
          }
        }
        console.log(`  -> TODO ${s}: ${chunks.length} transaction(s) for heal + WithdrawInsurance, then the bilateral close`);
        continue;
      }
      for (let i = 0; i < chunks.length; i++) {
        if (!chunks[i].length) continue;
        const last = i === chunks.length - 1;
        await send(`migrate.${s}.${last ? (wd.length ? "heal+withdraw-insurance" : "heal") : `heal-${i + 1}`}`, await wrap(chunks[i]), [], 1_400_000);
      }
      await waitUntil(`${s} heal`, async () => { const x = await market(MKT); const r2 = await acct(conn, RCPT); return healthy(x) && (!r2 || parseInsReceipt(r2).shares === 0n); });
      const m2 = await market(MKT);
      ck.ok(healthy(m2) && m2.oiLong === plan.after.oiLong && m2.rawBasisLong === plan.after.rawLong && m2.rawBasisShort === plan.after.rawShort, `${s}: healed — oi ${m2.oiLong}/${m2.oiShort} rawBasis ${m2.rawBasisLong}/${m2.rawBasisShort} adl ${m2.adlLong}/${m2.adlShort} == the plan (${plan.openQty ? `open ${plan.openQty}, ` : ""}${plan.closes} closes)`);
      if (shares > 0n) ck.ok(m2.insurance === m.insurance - insValue(shares, m), `${s}: WithdrawInsurance paid $${U(insValue(shares, m))} for ${shares} shares (market insurance $${U(m.insurance)} -> $${U(m2.insurance)}), receipt empty`);
      rec[s] = { ...(rec[s] ?? {}), healedAt: new Date().toISOString(), heal: { haircutSide: plan.haircutSide, openQty: plan.openQty.toString(), closes: plan.closes, long: sides.long?.key.toBase58(), short: sides.short?.key.toBase58() }, insuranceWithdrawnMicro: insValue(shares, m).toString() }; save();
    } else console.log(`      no receipt shares and adl healthy: nothing to heal / withdraw`);
    // ---- 3: close whatever is left between OUR portfolios (any friendly long vs any friendly short)
    if (!SEND) continue;
    for (let round = 0; round < 4; round++) {
      const f2 = await friendlies(), mk2 = await market(MKT), sd = pickSides(f2, mid);
      if (sd.longRaw === 0n || sd.shortRaw === 0n || !sd.long || !sd.short) break;
      if (!healthy(mk2) && parseInsReceipt((await acct(conn, RCPT))!).shares > 0n) break;   // never close our legs while our insurance is still pinned
      const q = maxBilateralClose(adlState(mk2), { longRaw: sd.longRaw, shortRaw: sd.shortRaw });
      if (q === 0n) break;
      await send(`migrate.${s}.close-${sd.long.name}-${sd.short.name}`, (await withLegRefresh(conn, [tradeIx(MKT, sd.long.key, sd.short.key, TRADE_MODE.CLOSE, q)], { percolator: P, matcher: AMM })).instructions);
      await waitUntil(`${s} close`, async () => (await market(MKT)).oiLong === mk2.oiLong - q);
      ck.ok(true, `${s}: closed ${q} between ${sd.long.name} and ${sd.short.name} (market oi ${mk2.oiLong} -> ${mk2.oiLong - q})`);
      rec[s] = { ...(rec[s] ?? {}), closed: [...(rec[s]?.closed ?? []), { qty: q.toString(), long: sd.long.key.toBase58(), short: sd.short.key.toBase58() }] }; save();
    }
    const f3 = await friendlies(), m3 = await market(MKT);
    const left = f3.flatMap((f) => openLegs(f.p).filter((l) => l.marketId === mid).map((l) => `${f.name} ${l.sideName} ${l.rawBasis}`));
    if (left.length) ck.note(`${s}: legs that face THIRD PARTIES stay open (no bilateral close possible): ${left.join(", ")} — market oi ${m3.oiLong}/${m3.oiShort}, activeLegs ${m3.activeLegs}`);
    rec[s] = { ...(rec[s] ?? {}), residualLegs: left }; save();
  }
  // ---- withdraw the old userCross / LP collateral (keep RESIDUAL_IM_MULT x IM on legs facing third parties)
  let withdrawnTotal = 0n;
  for (const [name, key, floor] of [["userCross", OLD_UC, 0n], ["LP", OLD_LP, OLD_LP_KEEP]] as [string, PublicKey, bigint][]) {
    let p = await portfolio(key);
    if (SEND) {
      const pre = [...openLegs(p).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: key })), ...(await realizeFlatLegs(conn, key, { percolator: P }))];
      if (pre.length) { const slot0 = await conn.getSlot("confirmed"); await send(`migrate.refresh-${name}`, pre); await waitUntil(`${name} refresh`, async () => openLegs(await portfolio(key)).every((l) => Number(l.lastRefreshSlot) >= slot0), 20).catch(() => undefined); p = await portfolio(key); }
    }
    const total = p.capital + p.totalLockedMm, imKeep = RESIDUAL_IM_MULT * p.totalIm, keep = imKeep > floor ? imKeep : floor;
    const amount = total > keep ? (total - keep < p.capital ? total - keep : p.capital) : 0n;
    const pending = p.legs.reduce((a, l) => a + l.posPnl, 0n);
    console.log(`  old ${name} ${key.toBase58()}: capital $${U(p.capital)} + locked $${U(p.totalLockedMm)}${pending ? ` + pending posPnl $${U(pending)}` : ""}, legs [${legsStr(p)}], IM $${U(p.totalIm)} -> keep $${U(keep)} (${RESIDUAL_IM_MULT} x IM${floor ? `, floor $${U(floor)}` : ""}), withdraw $${U(amount)}`);
    if (amount === 0n) continue;
    const ixs = (await withLegRefresh(conn, [withdrawCollateral(P, V, { portfolio: key, owner: O, destToken: fTok, amount })], { percolator: P, matcher: AMM })).instructions;
    if (!SEND) { const sim = await simulate(conn, O, ixs); ck.ok(sim.ok, `old ${name}: WithdrawCollateral($${U(amount)}) simulates ${sim.name} against the CURRENT state (before the closes; --live recomputes it after them)`); continue; }
    await send(`migrate.withdraw-${name}`, ixs);
    await waitUntil(`${name} withdraw`, async () => (await portfolio(key)).capital === p.capital - amount);
    ck.ok(true, `old ${name}: withdrew $${U(amount)}; left $${U(total - amount)} backing [${legsStr(p)}]`);
    withdrawnTotal += amount;
    rec.withdrawn = { ...(rec.withdrawn ?? {}), [name]: (BigInt(rec.withdrawn?.[name] ?? "0") + amount).toString() }; save();
  }
  if (SEND) { rec.completedAt = new Date().toISOString(); rec.note = "re-run --only=migrate to sweep legs / collateral that third parties have released since"; save(); console.log(`  withdrawn from the old portfolios in this run: $${U(withdrawnTotal)}`); }
}

// ====================================================================== c. fund
async function fund() {
  console.log(`\n[c fund: 5 x $${U(TARGET)} = $${U(TARGET * 5n)}]`);
  if (!SYMS.every((s) => N.markets[s]?.market) || !N.ammVault?.lpPortfolio || !N.prizes?.userCross) {
    const oldVault = pflValue(await portfolio(VAULT_PFL));
    const bud = await usdcBudget();
    console.log(`  -> TODO (the new accounts do not exist yet): DepositCollateral $${U(TARGET)} into the new userCross and the new LP, opens between them at mark (${Object.entries(WANT_LEGS).map(([s, q]) => `${s} ${q > 0n ? "long" : "short"} ${q < 0n ? -q : q}`).join(", ")}), THEN DepositInsurance $${U(TARGET)} x ${SYMS.length} (new receipts), exact top-ups; vault portfolio ${VAULT_PFL.toBase58()} re-used ($${U(oldVault)} now)`);
    console.log(`     USDC: deposits $${U(bud.need)}; the migration returns at least $${U(bud.back)} (old insurance + old userCross/LP minus ${RESIDUAL_IM_MULT} x TODAY's initial margin / the old-LP floor; the legs that remain after the closes need less); wallet now $${U(bud.wallet)}`);
    if (bud.short > 0n) ck.note(`USDC SHORTFALL: add up to $${U(bud.short)} USDC (+ ~2 bps opening fees) to the funder wallet — --live REFUSES to start without it (preflight, before anything is sent)`);
    return;
  }
  const UC = new PublicKey(N.prizes.userCross), LP = new PublicKey(N.ammVault.lpPortfolio);
  const MK = (s: string) => new PublicKey(N.markets[s].market);
  type T = { name: string; kind: "ins" | "pfl"; acct: PublicKey; sym?: string; kp?: Keypair };
  const targets: T[] = [...SYMS.map((s): T => ({ name: `${s.toLowerCase()}Insurance`, kind: "ins", sym: s, kp: K(`${s}-ins-receipt`), acct: K(`${s}-ins-receipt`).publicKey })),
    { name: "vaultPortfolio", kind: "pfl", acct: VAULT_PFL }, { name: "userCross", kind: "pfl", acct: UC }, { name: "ammLp", kind: "pfl", acct: LP }];
  const valueOf = async (t: T): Promise<bigint> => {
    if (t.kind === "pfl") return pflValue(await portfolio(t.acct));
    const rb = await acct(conn, t.acct); return rb ? insValue(parseInsReceipt(rb).shares, await market(MK(t.sym!))) : 0n;
  };
  const deposit = async (t: T, add: bigint, tag: string) => {
    if (t.kind === "pfl") return send(`fund.${t.name}.${tag}`, [depositCollateral(P, V, { portfolio: t.acct, depositor: O, sourceToken: fTok, amount: add })]);
    const fresh = !(await acct(conn, t.acct));
    const ixs = [...(fresh ? [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: t.acct, lamports: await conn.getMinimumBalanceForRentExemption(INS_RECEIPT_SIZE), space: INS_RECEIPT_SIZE, programId: P })] : []),
      depositInsurance(P, V, { market: MK(t.sym!), receipt: t.acct, lp: O, sourceToken: fTok, amount: add })];
    return send(`fund.${t.name}.${tag}`, ixs, fresh ? [t.kp!] : []);
  };
  const plan: { t: T; now: bigint; add: bigint }[] = [];
  for (const t of targets) { const now = await valueOf(t); plan.push({ t, now, add: now >= TARGET ? 0n : TARGET - now }); }
  const need = plan.reduce((a, x) => a + x.add, 0n), wallet = await walletUsdc();
  for (const x of plan) console.log(`  ${x.t.name.padEnd(15)} now $${U(x.now).padStart(13)} -> +$${U(x.add).padStart(13)}  (${x.t.acct.toBase58()})`);
  console.log(`  deposits $${U(need)}; wallet USDC $${U(wallet)} ${wallet >= need ? "OK" : "INSUFFICIENT"}`);
  if (wallet < need) { if (SEND) throw new Error(`wallet is short by $${U(need - wallet)} USDC`); ck.note(`wallet is short by $${U(need - wallet)} USDC — --live would refuse`); }
  if (!SEND) { console.log("  -> TODO deposits, opens, exact top-ups"); return; }
  // Order: portfolios -> opens -> insurance. With funding off the non-reward half of every trade fee is credited to the
  // market's insurance; depositing AFTER our own opens keeps the receipt at exactly TARGET at funding time (fees that
  // arrived before the first deposit become un-owned shares). From then on the insurance prize GROWS with trade fees.
  const depositAll = async (k: "pfl" | "ins") => { for (const x of plan) if (x.t.kind === k && x.add > 0n) { await deposit(x.t, x.add, "deposit"); await waitUntil(x.t.name, async () => (await valueOf(x.t)) >= x.now + x.add - 10n); } };
  await depositAll("pfl");
  const insAfterOpens = async () => { await depositAll("ins"); for (const s of SYMS) N.markets[s].insReceipt = K(`${s}-ins-receipt`).publicKey.toBase58(); stampTopLevel(); save(); };
  for (const s of SYMS) if (await acct(conn, K(`${s}-ins-receipt`).publicKey)) N.markets[s].insReceipt = K(`${s}-ins-receipt`).publicKey.toBase58();
  N.insReceipt = N.markets[SYMS[0]].insReceipt; save();
  // ---- userCross legs vs the new LP (bilateral opens at mark, like the current structure)
  for (const [s, q] of Object.entries(WANT_LEGS)) {
    if (!N.markets[s] || q === 0n) continue;
    const mid = BigInt(N.markets[s].marketId), side = q > 0n ? SIDE.LONG : SIDE.SHORT, abs = q > 0n ? q : -q;
    const uc = await portfolio(UC), have = legRaw(uc, mid, side);
    if (legRaw(uc, mid, side === SIDE.LONG ? SIDE.SHORT : SIDE.LONG) > 0n) { ck.ok(false, `${s}: the new userCross already holds the opposite side`); continue; }
    if (have >= abs) { console.log(`  ${s}: userCross already ${q > 0n ? "long" : "short"} ${have}`); continue; }
    const m = await market(MK(s)), slot = BigInt(await conn.getSlot("confirmed"));
    if (slot - m.lastOracleSlot > m.maxStaleness) { ck.ok(false, `${s}: the new market's oracle is stale (${slot - m.lastOracleSlot} slots) — crank it (keepers) and re-run --only=fund`); continue; }
    const ix = tradeIx(MK(s), q > 0n ? UC : LP, q > 0n ? LP : UC, TRADE_MODE.OPEN, abs - have);
    await send(`fund.open.${s}`, (await withLegRefresh(conn, [ix], { percolator: P, matcher: AMM })).instructions);
    await waitUntil(`${s} open`, async () => legRaw(await portfolio(UC), mid, side) === abs);
    ck.ok(true, `${s}: userCross ${q > 0n ? "long" : "short"} ${abs} vs the new LP at mark $${U(m.markPrice)}`);
  }
  await insAfterOpens();
  // ---- exact top-ups (values after a same-run refresh)
  for (const key of [UC, LP]) { const p = await portfolio(key); const ixs = [...openLegs(p).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: key })), ...(await realizeFlatLegs(conn, key, { percolator: P }))]; if (ixs.length) { const slot0 = await conn.getSlot("confirmed"); await send(`fund.refresh.${key.toBase58().slice(0, 6)}`, ixs); await waitUntil("refresh", async () => openLegs(await portfolio(key)).every((l) => Number(l.lastRefreshSlot) >= slot0), 20).catch(() => undefined); } }
  for (const t of targets) { const now = await valueOf(t); if (now < TARGET) { await deposit(t, TARGET - now, "top-up"); await waitUntil(t.name, async () => (await valueOf(t)) >= TARGET - 10n); } }
  const fin: bigint[] = []; for (const t of targets) fin.push(await valueOf(t));
  targets.forEach((t, i) => ck.ok(fin[i] >= TARGET - 10n && (t.name === "vaultPortfolio" || fin[i] <= TARGET + (TARGET * DRIFT_BPS) / BPS_DEN), `${t.name}: $${U(fin[i])} (target $${U(TARGET)}${t.kind === "ins" ? "; grows with the non-reward half of trade fees" : ""})`));
  N.prizes = { ...(N.prizes ?? {}), insurance: N.markets.BTC?.market ?? N.markets[SYMS[0]].market, ethInsurance: N.markets.ETH?.market, vaultPortfolio: VAULT_PFL.toBase58(), userLong: UC.toBase58(), userCross: UC.toBase58(), ammLp: LP.toBase58() };
  N.userCrossPosition = { portfolio: UC.toBase58(), against: "ammVault", lpPortfolio: LP.toBase58(), legs: Object.fromEntries(Object.entries(WANT_LEGS).map(([s, q]) => [s, q.toString()])), openedAt: new Date().toISOString() };
  N.topup = { at: new Date().toISOString().slice(0, 10), totalUsd: U(TARGET * 5n), perTarget: U(TARGET), script: "scripts/lean-mainnet-r5-fronting.ts", targets: Object.fromEntries(targets.map((t, i) => [t.name, { account: t.acct.toBase58(), valueMicro: fin[i].toString() }])) };
  save();
}

// ====================================================================== d. verify
async function verify() {
  console.log("\n[d verify]");
  if (!SYMS.every((s) => N.markets[s]?.market) || !N.ammVault?.ctx) { console.log("  the new deployment does not exist yet (DRY run before --live): nothing on-chain to verify"); const c = await conservation(conn, P, DEX); ck.ok(c.ok, `V == SPL == C+I+R+S+Rew (today) ${c.line}`); return; }
  const slot = BigInt(await conn.getSlot("confirmed"));
  const CTX = new PublicKey(N.ammVault.ctx), LP = new PublicKey(N.ammVault.lpPortfolio), UC = new PublicKey(N.prizes.userCross);
  for (const s of SYMS) {
    const MKT = new PublicKey(N.markets[s].market), CFG = new PublicKey(N.markets[s].adapterCfg);
    const mb = (await acct(conn, MKT))!, m = parseMarket(mb), cb = (await acct(conn, CFG))!, c = parseAdapterConfig(cb), old = await market(OLD_MKT(s)), oc = parseAdapterConfig((await acct(conn, OLD_CFG(s)))!);
    ck.ok(m.maxFrontBps === MAX_FRONT && m.maxInsDrawBps === MAX_INS_DRAW, `${s} ${MKT.toBase58()}: maxFrontBps ${m.maxFrontBps} (old market ${old.maxFrontBps}), maxInsDrawBps ${m.maxInsDrawBps} (old ${old.maxInsDrawBps}) — the whole insurance is frontable`);
    ck.ok(key32(mb, 80) === "ZERO" && m.marketAdmin === null && key32(cb, 8) === "ZERO", `${s}: market admin bytes@80 ZERO, adapter cfg admin bytes@8 ZERO`);
    ck.ok(m.oracleAuth.equals(oracleAuthOf(ADP, CFG)) && c.market.equals(MKT) && c.percolator.equals(P) && c.feedType === 1 && c.feed.equals(oc.feed) && c.feedId.equals(oc.feedId) && c.maxFeedAge === oc.maxFeedAge && c.maxConfBps === oc.maxConfBps && c.ewmaAlphaBps === 0n && !c.hybridAfterHours,
      `${s}: oracleAuth ${m.oracleAuth.toBase58()} == PDA(oracle_adapter, ${CFG.toBase58().slice(0, 8)}…); cfg -> Pyth ${c.feed.toBase58()} feed id pinned, maxFeedAge ${c.maxFeedAge} s, maxConf ${c.maxConfBps} bps, EWMA off`);
    const diff = SAME_PARAM_KEYS.filter((k) => m[k] !== old[k]);
    const allowed = ["tradeFeeBps", "rewardBps", "fundingCfg"];
    ck.ok(diff.every((k) => allowed.includes(k)), `${s}: risk params identical to the old market (exitWindow ${m.exitWindow}, maxStaleness ${m.maxStaleness}, im ${m.imBps}, mm ${m.mmBps}, liqFee ${m.liqFeeBps}, maxMove ${m.maxMoveBps}, maxOi ${m.maxOi}, minMm ${m.minMm})${diff.length ? `; differs by necessity/choice: ${diff.map((k) => `${k} ${old[k]} -> ${m[k]}`).join(", ")}` : `, tradeFee ${m.tradeFeeBps}, rewardBps ${m.rewardBps}, fundingCfg ${m.fundingCfg}`}`);
    ck.ok(m.statusName === "Active" && slot - m.lastOracleSlot <= m.maxStaleness && healthy(m) && m.insFronted === 0n, `${s}: Active, oracle age ${slot - m.lastOracleSlot}/${m.maxStaleness} slots, adl ${m.adlLong}/${m.adlShort}, insFronted ${m.insFronted}, insurance $${U(m.insurance)}, oi ${m.oiLong}/${m.oiShort}`);
    for (const [what, ix] of [["core UpdateMarketAuth (rotate oracleAuth)", rotateOracleAuth(P, { market: MKT, admin: O, newOracle: O })], ["core UpdateMarketAuth (admin)", burnMarketAdmin(P, { market: MKT, admin: O })],
      ["adapter BurnAdmin", new TransactionInstruction({ programId: ADP, keys: [{ pubkey: CFG, isSigner: false, isWritable: true }, { pubkey: O, isSigner: true, isWritable: false }], data: Buffer.from([4]) })]] as [string, TransactionInstruction][]) {
      const r = await simulate(conn, O, [ix]); ck.ok(r.code === 102, `${s}: ${what} simulates ${r.name} (dead: nobody can change the oracle / params)`);
    }
  }
  const nb = (await acct(conn, CTX))!, nc = parseOracleAmmCtx(nb), lp = await portfolio(LP), uc = await portfolio(UC);
  ck.ok(key32(nb, 144) === "ZERO" && nc.owner === null && !nc.paused && lp.matcherCtx.equals(CTX), `AMM ctx ${CTX.toBase58()}: owner bytes@144 ZERO, not paused, LP ${LP.toBase58()} bound; allowlist [${nc.allowedMarkets.join(", ")}]`);
  ck.ok(nc.allowedMarkets.map(String).sort().join() === SYMS.map((s) => N.markets[s].marketId).sort().join(), "AMM ctx allowlist == the two new market ids");
  const params = { paused: nc.paused, baseSpreadBps: nc.baseSpreadBps, reduceSpreadBps: nc.reduceSpreadBps, maxSkewBps: nc.maxSkewBps, impactBps: nc.impactBps, confMultBps: nc.confMultBps, maxUtilBps: nc.maxUtilBps,
    crossBetaBps: Number(nc.crossBetaBps), toxicFlowMaxBps: Number(nc.toxicFlowMaxBps), basisSurchargeBps: Number(nc.basisSurchargeBps), quadImpactBps: Number(nc.quadImpactBps), volMultBps: Number(nc.volMultBps), ewmaDecaySlots: Number(nc.ewmaDecaySlots) } as unknown as OracleAmmParams;
  for (const [what, ix] of [["OracleAmm UpdateOracleAmm (pause)", oracleAmmUpdate(AMM, { ctx: CTX, owner: O, ...params, paused: true })], ["OracleAmm BurnAmmOwner", oracleAmmBurnOwner(AMM, { ctx: CTX, owner: O })]] as [string, TransactionInstruction][]) {
    const r = await simulate(conn, O, [ix]); ck.ok(r.code === 102, `${what} simulates ${r.name}`);
  }
  // prizes
  const vals: Record<string, bigint> = {};
  for (const s of SYMS) { const rb = await acct(conn, new PublicKey(N.markets[s].insReceipt ?? PublicKey.default.toBase58())); const m = await market(new PublicKey(N.markets[s].market)); vals[`${s.toLowerCase()}Insurance`] = rb ? insValue(parseInsReceipt(rb).shares, m) : 0n; }
  vals.vaultPortfolio = pflValue(await portfolio(VAULT_PFL)); vals.userCross = pflValue(uc); vals.ammLp = pflValue(lp);
  const drift = (TARGET * DRIFT_BPS) / BPS_DEN;
  for (const [n, v] of Object.entries(vals)) { const legged = n === "userCross" || n === "ammLp"; const isIns = n.endsWith("Insurance");
    ck.ok(legged ? v >= TARGET - drift && v <= TARGET + drift : isIns ? v >= TARGET - 10n && v <= TARGET + drift : v >= TARGET - 10n, `prize ${n}: $${U(v)} ${legged ? `(target $${U(TARGET)} +- ${DRIFT_BPS} bps: open legs move with the mark)` : isIns ? `(target $${U(TARGET)}; never below, grows with the trade fees credited to insurance; a front in flight shows as insFronted)` : `>= target $${U(TARGET)}`}`); }
  console.log(`  prizes total $${U(Object.values(vals).reduce((a, b) => a + b, 0n))} (5 x $${U(TARGET)} = $${U(TARGET * 5n)})`);
  ck.ok(Object.entries(WANT_LEGS).every(([s, q]) => !N.markets[s] || legRaw(uc, BigInt(N.markets[s].marketId), q > 0n ? SIDE.LONG : SIDE.SHORT) === (q > 0n ? q : -q)) && openLegs(uc).every((l) => SYMS.some((s) => N.markets[s].marketId === l.marketId.toString())),
    `new userCross legs [${legsStr(uc)}] == ${JSON.stringify(WANT_LEGS, big)}, counterparty: new LP [${legsStr(lp)}]`);
  // what is left in the old markets
  for (const s of SYMS) { const m = await market(OLD_MKT(s)); const rb = await acct(conn, OLD_RECEIPT(s)); const sh = rb ? parseInsReceipt(rb).shares : 0n;
    ck.ok(sh === 0n, `old ${s} market: our insurance receipt holds ${sh} shares (market insurance left $${U(m.insurance)} belongs to third parties), oi ${m.oiLong}/${m.oiShort}, adl ${m.adlLong}/${m.adlShort}`); }
  for (const [name, key] of [["userCross", OLD_UC], ["LP", OLD_LP]] as [string, PublicKey][]) { const p = await portfolio(key); const v = pflValue(p); (openLegs(p).length || v > OLD_LP_KEEP ? ck.note.bind(ck) : console.log)(`  old ${name} ${key.toBase58()}: $${U(v)} left, legs [${legsStr(p)}]${openLegs(p).length ? " — facing third parties; re-run --only=migrate when they have closed" : ""}`); }
  const c = await conservation(conn, P, DEX);
  ck.ok(c.ok, `V == SPL == C+I+R+S+Rew ${c.line}`);
  if (SEND) {
    stampStatic(); stampTopLevel();
    Object.assign(N, {
      fundingCfg: (() => { const f = parseMarket(nbMarket!).funding; return f ? { ...f, packed: parseMarket(nbMarket!).fundingCfg.toString() } : null; })(),
      feeModel: { fundingCfg: parseMarket(nbMarket!).fundingCfg.toString(), tradeFeeBps: Number(parseMarket(nbMarket!).tradeFeeBps), rewardBps: Number(parseMarket(nbMarket!).rewardBps),
        note: "built-in funding OFF (fundingCfg 0): e3e534d rejects the r4 markets' grandfathered tradeFee 2 / rewardBps 10000 / funding-on combination for new markets (checkFundingCfg needs an irrecoverable fee slice). rewardBps of the trade fee -> the market's own reward cfg, the remainder -> that market's insurance" },
      fronting: { maxFrontBps: Number(MAX_FRONT), maxInsDrawBps: Number(MAX_INS_DRAW), note: "I_m fronts winners when realizedPool < totalPosPnl; fronted debt of a bankrupt loser is written off against insurance (Program.lean realizeWinnerPnl / writeOffShortfall)" },
      verifiedAt: new Date().toISOString(), conservation: c.line });
    save();
  }
}
let nbMarket: Buffer | null = null;

(async () => {
  cluster = clusterOfGenesis(await conn.getGenesisHash());
  const claims = manifestCluster(OLD);
  if (DEVNET) { await assertDevnet(conn); if (claims !== "devnet") throw new Error(`--devnet needs an OLD manifest stamped devnet (${OLD_PATH} claims ${claims ?? "nothing = mainnet"})`); armed = true; }
  if (LIVE) { if (process.env.CONFIRM_MAINNET !== "yes") throw new Error("--live is MAINNET: refusing without CONFIRM_MAINNET=yes"); await assertMainnet(conn); if (claims !== null && claims !== "mainnet") throw new Error(`--live needs a mainnet manifest (${OLD_PATH} claims ${claims})`); armed = true; }
  if (!SEND && claims === "devnet" && cluster !== "devnet") throw new Error(`the manifest is a devnet one but the RPC is ${cluster}`);
  if (!SEND && claims !== "devnet" && cluster !== "mainnet") throw new Error(`the manifest is a mainnet one but the RPC is ${cluster}`);
  console.log(`${SEND ? (LIVE ? "LIVE (MAINNET)" : "DEVNET (sending)") : "DRY"} round-5 fronting re-creation on ${cluster}: old manifest ${OLD_PATH} (read-only) -> new manifest ${NEW_PATH}${SEND ? "" : " (not written in a DRY run)"}`);
  console.log(`  funder ${O.toBase58()}, DEX ${DEX.toBase58()}, markets ${SYMS.join(" + ")}, target 5 x $${U(TARGET)}, maxFrontBps ${MAX_FRONT}, maxInsDrawBps ${MAX_INS_DRAW}`);
  if (MAX_FRONT > MAX_INS_DRAW || MAX_INS_DRAW > 10_000n) throw new Error("need maxFrontBps <= maxInsDrawBps <= 10000");
  if (!ONLY || ONLY === "create" || ONLY === "fund") {
    const bud = await usdcBudget();
    console.log(`  USDC preflight: still to deposit $${U(bud.need)}, wallet $${U(bud.wallet)} + at least $${U(bud.back)} back from the old markets -> ${bud.short === 0n ? "OK" : `SHORT by up to $${U(bud.short)}`}`);
    if (SEND && bud.short > 0n) throw new Error(`USDC preflight: the funder wallet is short by up to $${U(bud.short)} for 5 x $${U(TARGET)} — refusing BEFORE anything is sent (top the wallet up, or lower RESIDUAL_IM_MULT / OLD_LP_KEEP_USD)`);
  }
  if (SEND) { stampStatic(); stampTopLevel(); save(); }
  if (want("create")) await create();
  if (want("migrate")) await migrate();
  if (want("fund")) await fund();
  if (want("verify")) { if (N.markets[SYMS[0]]?.market) nbMarket = await acct(conn, new PublicKey(N.markets[SYMS[0]].market)); await verify(); }
  save();
  console.log(`\nR5-FRONTING ${SEND ? (LIVE ? "LIVE" : "DEVNET") : "DRY"}: ${ck.pass} ok, ${ck.fails.length} failed, ${ck.notes.length} notes, ${txCount} transactions sent${SEND ? ` -> ${NEW_PATH}` : " (nothing sent, nothing written)"}`);
  for (const f of ck.fails) console.log(`  FAILED: ${f}`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error("ERR", mask(String((e as Error)?.message ?? e)).slice(0, 700)); process.exit(1); });
