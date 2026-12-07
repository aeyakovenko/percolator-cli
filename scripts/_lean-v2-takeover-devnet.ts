/** DEVNET ONLY. Proof bed for the liquidator's PARTIAL ("slow") takeovers on a v2 deployment made by
 *  scripts/lean-v2-deploy.ts --devnet: a market at the ROUND-5 parameters (IM 2000 / MM 1000 / liqFee 50 / maxMove 5,
 *  minMm $1, maxFrontBps 5000, buffer = one prize target, bufferAuth zero) whose price WE drive.
 *
 *  WHY NOT A PLAIN OPERATOR-ORACLE MARKET: an OracleAmm slot can only be created for a market whose oracleAuth is an
 *  oracle_adapter PDA (OracleAmmMatcher.lean initAmmMarketsLoop :682-693 pins the slot's feed to the adapter cfg), and
 *  the unload path of the takeover needs that AMM. So the market is fed by the adapter from a CUSTOM feed account
 *  (lean-devnet/mock-feed, written by the funder key): each step writes the feed and cranks the adapter in ONE
 *  transaction — the mark follows the feed under the program's own clamp (5 bps per update, 2 at dt == 1), exactly as it
 *  follows Pyth on mainnet, and the AMM reads the same feed account (banded mode-4 fills work while the lag is small).
 *
 *    setup   feed account, market + adapter (one transaction), insurance + buffer (PRIZE each), a tight OracleAmm ctx
 *            (the deployment's AMM parameters; maxInvQty = AMM_CAP_PCT % of the prize position, maxFillQty = maxInv / 7)
 *            with its LP, the long / short prize portfolios (PRIZE each) opened against each other at 2x, and ONE shared
 *            takeover portfolio of the liquidator key holding LIQ_PCT % of the short's whole-leg takeover IM.
 *            Writes <OUT>/takeover-<TAG>.json and the liquidator's manifest <OUT>/manifest-takeover-<TAG>.json.
 *    drive   PHASES, comma separated:  to:<pct>@<ms>      walk the feed up, one [feed write + crank] every <ms>, until
 *                                                         the mark is <pct> % above the entry price
 *                                      lag:<bps>:<sec>@<ms>  the same walk for <sec> seconds with the feed held <bps>
 *                                                         AHEAD of the mark (a mark that lags its feed)
 *                                      hold:<sec>         keep the feed fresh at the mark
 *            Every iteration reads market / feed / dex / vault / the four portfolios in ONE call, checks conservation
 *            V == SPL == C + I + R + S + Rew + B and records one row; it logs every change of the victim's, the takeover
 *            portfolio's and the AMM's leg, of the buffer and of cumBadDebtPaid, and how long the victim stayed below MM.
 *    report  the end state.
 *    setup-pair  THE LAUNCH LAYOUT: TWO such markets (TAG at the deployment's BTC price, PAIR_TAG at its ETH price), each
 *            with its own feed, insurance, buffer and 2x prize long / short, on ONE OracleAmm ctx with ONE LP
 *            (2 x PRIZE) and ONE shared takeover portfolio of LIQ_USD (default 80). The ctx's utilisation limit is
 *            then split over two markets and both shorts draw on the same takeover capital. Writes a state file per
 *            tag (drive / report run per tag, concurrently) and ONE liquidator manifest
 *            <OUT>/manifest-takeover-<TAG>+<PAIR_TAG>.json.
 *  The liquidator itself is the production keeper (scripts/_lean-liquidator.ts --live) started next to it by
 *  scripts/lean-v2-takeover-devnet.sh. Env: V2_MANIFEST, V2_DEVNET_KEY_DIR, OUT, TAG (A), PRIZE_USD (694.20),
 *  AMM_CAP_PCT (50 = the mainnet formula PRIZE / mark), LP_USD (the LP's capital; default 2 x cap notional), LIQ_PCT (10), LEAD_BPS (5), CONF_BPS (4). No secret is printed. */
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as fs from "fs";
import * as path from "path";
import {
  LEAN_ABI, LEAN_DEVNET, CUSTOM_FEED_ACCOUNT_SIZE, FEED_TYPE, PORTFOLIO_SIZE, POS_SCALE, SIDE, assertDevnet, maskSecrets, manifestAbi,
  createMarketV2, marketParamsV2Problem, adapterInit, adapterCrank, customFeedWrite, initPortfolio, depositCollateral, depositInsuranceV2, depositBuffer, oracleAmmInit, setPortfolioMatcher, trade, withLegRefresh,
  deriveDexVault, deriveOracleAuth, parseDex, parseMarket, marketState, portfolioState, evaluatePortfolio, marginWithFloor, type MarketParamsV2, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, parseUsd, sleep } from "./_r4-eth-lib.js";

const MANI_PATH = process.env.V2_MANIFEST!, KEY_DIR = process.env.V2_DEVNET_KEY_DIR!, OUT = process.env.OUT!, TAG = process.env.TAG ?? "A";
const mani = readManifest(MANI_PATH);
if (manifestAbi(mani) !== "v2" || !String(mani.cluster).startsWith("devnet")) throw new Error(`${MANI_PATH} is not a devnet v2 manifest`);
const PRIZE = parseUsd(process.env.PRIZE_USD ?? "694.20"), CAP_PCT = BigInt(process.env.AMM_CAP_PCT ?? "50"), LIQ_PCT = BigInt(process.env.LIQ_PCT ?? "10");
const LEAD = BigInt(process.env.LEAD_BPS ?? "5"), CONF = BigInt(process.env.CONF_BPS ?? "4");
const ST_PATH = `${OUT}/takeover-${TAG}.json`, LM_PATH = `${OUT}/manifest-takeover-${TAG}.json`;
fs.mkdirSync(OUT, { recursive: true });
const st: any = fs.existsSync(ST_PATH) ? JSON.parse(fs.readFileSync(ST_PATH, "utf8")) : { tag: TAG };
const save = () => fs.writeFileSync(ST_PATH, JSON.stringify(st, null, 1) + "\n");
const conn = makeConn(process.env.SOLANA_RPC_URL ?? `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`);
const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey, liqKey = loadKp(`${KEY_DIR}/liquidator.json`);
const V2 = LEAN_ABI.v2, MOCK = LEAN_DEVNET.mockFeed;
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), AMM = new PublicKey(mani.oracleAmmMatcher), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const VAULT = deriveDexVault(P, DEX)[0], V: VaultAccounts = { dex: DEX, mint: MINT, vault: VAULT };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${maskSecrets(l)}`);
const rentOf = (n: number) => conn.getMinimumBalanceForRentExemption(n);
const send = async (label: string, ixs: TransactionInstruction[], signers: Keypair[] = []) => { await assertDevnet(conn); const s = await sendTx(conn, funder, ixs, signers, 800_000); (st.signatures ??= {})[label] = s; save(); await sleep(900); return s; };
const pct = (mark: bigint, p0: bigint) => Number(((mark - p0) * 1_000_000n) / p0) / 10_000;
async function newPortfolio(label: string, owner: Keypair, amount: bigint): Promise<string> {
  if (st[label]) return st[label];
  const kp = Keypair.generate();
  await send(`pfl.${label}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rentOf(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
    initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: owner.publicKey }), depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount })], [kp, owner]);
  st[label] = kp.publicKey.toBase58(); save();
  return st[label];
}

/** setup-pair: see the header. Everything is resumable (each created account is recorded before the next step). */
async function setupPair() {
  await assertDevnet(conn);
  const TAG2 = process.env.PAIR_TAG; if (!TAG2 || TAG2 === TAG) throw new Error("setup-pair needs PAIR_TAG (a second tag)");
  const ST2 = `${OUT}/takeover-${TAG2}.json`, st2: any = fs.existsSync(ST2) ? JSON.parse(fs.readFileSync(ST2, "utf8")) : { tag: TAG2 };
  const saveAll = () => { save(); fs.writeFileSync(ST2, JSON.stringify(st2, null, 1) + "\n"); };
  const liqUsd = parseUsd(process.env.LIQ_USD ?? "80");
  const legs: { s: any; sym: "BTC" | "ETH" }[] = [{ s: st, sym: "BTC" }, { s: st2, sym: "ETH" }];
  const sendS = async (s: any, label: string, ixs: TransactionInstruction[], signers: Keypair[] = []) => { await assertDevnet(conn); const sig = await sendTx(conn, funder, ixs, signers, 800_000); (s.signatures ??= {})[label] = sig; saveAll(); await sleep(900); return sig; };
  const pflS = async (s: any, label: string, owner: Keypair, amount: bigint): Promise<string> => {
    if (s[label]) return s[label];
    const kp = Keypair.generate();
    await sendS(s, `pfl.${label}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rentOf(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
      initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: owner.publicKey }), depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount })], [kp, owner]);
    s[label] = kp.publicKey.toBase58(); saveAll();
    return s[label];
  };
  for (const { s, sym } of legs) {
    if (!s.p0) { s.p0 = parseMarket((await acct(conn, new PublicKey(mani.markets[sym].market)))!).markPrice.toString(); saveAll(); }
    const P0 = BigInt(s.p0);
    if (!s.feed) {
      const kp = Keypair.generate();
      await sendS(s, "feed.create", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rentOf(CUSTOM_FEED_ACCOUNT_SIZE), space: CUSTOM_FEED_ACCOUNT_SIZE, programId: MOCK }),
        customFeedWrite(MOCK, { feed: kp.publicKey, authority: O, price: P0, conf: (P0 * CONF) / 10_000n, publishSlot: BigInt(await conn.getSlot("confirmed")) })], [kp]);
      s.feed = kp.publicKey.toBase58(); saveAll();
    }
    if (!s.market) {
      const params: MarketParamsV2 = { initPrice: P0, imBps: 2000n, mmBps: 1000n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 5n, maxOi: 1_000_000n * POS_SCALE, maxStaleness: 9000n, minMm: 1_000_000n,
        rewardRecipient: O, fundingCfg: BigInt(mani.fundingCfg?.packed ?? 0), maxFrontBps: 5000n, insuranceAuth: O, bufferAuth: undefined };
      const prob = marketParamsV2Problem(params); if (prob) throw new Error(prob);
      const mKp = Keypair.generate(), aKp = Keypair.generate(), [oracleAuth] = deriveOracleAuth(ADP, aKp.publicKey);
      await sendS(s, "market.create", [
        SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mKp.publicKey, lamports: await rentOf(V2.sizes.market), space: V2.sizes.market, programId: P }),
        createMarketV2(P, { dex: DEX, market: mKp.publicKey, mint: MINT, oracleAuth, params }),
        SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: aKp.publicKey, lamports: await rentOf(V2.sizes.adapterCfg), space: V2.sizes.adapterCfg, programId: ADP }),
        adapterInit(ADP, { cfg: aKp.publicKey, admin: O, percolator: P, market: mKp.publicKey, feed: new PublicKey(s.feed), feedType: FEED_TYPE.CUSTOM, maxFeedAge: 150n, maxConfBps: 50n, fundingBpsPerStep: 0n, cfgSigns: true })], [mKp, aKp]);
      s.market = mKp.publicKey.toBase58(); s.adapterCfg = aKp.publicKey.toBase58(); saveAll();
    }
    if (!s.funded) {
      await sendS(s, "market.insurance+buffer", [depositInsuranceV2(P, V, { market: new PublicKey(s.market), depositor: O, sourceToken: fTok, amount: PRIZE }), depositBuffer(P, V, { market: new PublicKey(s.market), depositor: O, sourceToken: fTok, amount: PRIZE })]);
      s.funded = true; saveAll();
    }
  }
  // ONE LP with both markets' AMM targets, ONE ctx with two slots (caps by the mainnet formula: PRIZE / mark per market)
  const lp = await pflS(st, "ammLp", funder, 2n * PRIZE); st2.ammLp = lp;
  const slots = await Promise.all(legs.map(async ({ s }) => { const P0 = BigInt(s.p0), QTY = (2n * PRIZE * POS_SCALE) / P0, maxInv = (QTY * CAP_PCT) / 100n; const m = parseMarket((await acct(conn, new PublicKey(s.market)))!);
    return { s, QTY, maxInv, maxFill: maxInv / 7n, marketId: m.marketId }; }));
  if (!st.ctx) {
    const a = mani.ammVault, ctxKp = Keypair.generate();
    const params = { baseSpreadBps: BigInt(a.baseSpreadBps), reduceSpreadBps: BigInt(a.reduceSpreadBps), maxSkewBps: BigInt(a.maxSkewBps), impactBps: BigInt(a.impactBps), confMultBps: BigInt(a.confMultBps), maxUtilBps: BigInt(a.maxUtilBps),
      crossBetaBps: Number(a.crossBetaBps), toxicFlowMaxBps: Number(a.toxicFlowMaxBps), basisSurchargeBps: Number(a.basisSurchargeBps), quadImpactBps: Number(a.quadImpactBps), volMultBps: Number(a.volMultBps), ewmaDecaySlots: Number(a.ewmaDecaySlots) };
    await sendS(st, "amm.ctx", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: ctxKp.publicKey, lamports: await rentOf(V2.sizes.oracleAmmCtx), space: V2.sizes.oracleAmmCtx, programId: AMM }),
      oracleAmmInit(AMM, { ctx: ctxKp.publicKey, owner: O, percolator: P, ...params, paused: false,
        markets: slots.map((x) => ({ marketId: x.marketId, feed: new PublicKey(x.s.feed), feedType: FEED_TYPE.CUSTOM, corrGroup: 1, market: new PublicKey(x.s.market), adapterCfg: new PublicKey(x.s.adapterCfg), maxInvQty: x.maxInv, maxFillQty: x.maxFill, maxFeedAge: 300n, maxConfBps: 50n })) }),
      setPortfolioMatcher(P, { portfolio: new PublicKey(lp), owner: O, matcherCtx: ctxKp.publicKey })], [ctxKp]);
    st.ctx = ctxKp.publicKey.toBase58(); saveAll();
  }
  st2.ctx = st.ctx;
  for (const x of slots) x.s.amm = { profile: mani.ammVault.profile, maxInvQty: x.maxInv.toString(), maxFillQty: x.maxFill.toString(), capPctOfPosition: Number(CAP_PCT), lpCapital: U(2n * PRIZE), sharedCtxMarkets: 2 };
  saveAll();
  for (const { s } of legs) {
    const P0 = BigInt(s.p0), QTY = (2n * PRIZE * POS_SCALE) / P0, M = new PublicKey(s.market), FEED = new PublicKey(s.feed), CFG = new PublicKey(s.adapterCfg);
    const long = await pflS(s, "prizeLong", funder, PRIZE), short = await pflS(s, "prizeShort", funder, PRIZE);
    if (!s.opened) {
      await sendS(s, "feed.crank0", [customFeedWrite(MOCK, { feed: FEED, authority: O, price: P0, conf: (P0 * CONF) / 10_000n, publishSlot: BigInt(await conn.getSlot("confirmed")) }), adapterCrank(ADP, { cfg: CFG, market: M, feed: FEED, percolator: P })]);
      await sendS(s, "prize.open", (await withLegRefresh(conn, [trade(P, { dex: DEX, market: M, longPortfolio: new PublicKey(long), longOwner: O, shortPortfolio: new PublicKey(short), shortOwner: O, mode: 0, qty: QTY })], { percolator: P })).instructions);
      s.opened = { qty: QTY.toString(), leverage: 2 }; saveAll();
    }
  }
  const shared = await pflS(st, "takeover", liqKey, liqUsd); st2.takeover = shared;
  for (const { s } of legs) { const P0 = BigInt(s.p0), QTY = (2n * PRIZE * POS_SCALE) / P0, liqMark = (P0 * 15_000n) / 11_000n, imWhole = marginWithFloor(QTY, liqMark, 2000n, 1_000_000n);
    s.sizing = { entry: U(P0), qty: QTY.toString(), notionalAtEntry: U((QTY * P0) / POS_SCALE), liquidatableAtPct: 36.36, wholeLegTakeoverIm: U(imWhole), takeoverCapital: U(liqUsd), takeoverCapitalPctOfIm: Number((liqUsd * 100n) / imWhole), sharedWith: s === st ? TAG2 : TAG }; }
  saveAll();
  const LM2 = `${OUT}/manifest-takeover-${TAG}+${TAG2}.json`;
  writeManifest(LM2, { abi: "v2", commit: mani.commit, cluster: mani.cluster, network: mani.network, percolator: mani.percolator, dex: mani.dex, usdc: mani.usdc, oracleAdapter: mani.oracleAdapter, oracleAmmMatcher: mani.oracleAmmMatcher,
    markets: Object.fromEntries(legs.map(({ s }, i) => [`TK${i === 0 ? TAG : TAG2}`, { market: s.market, adapterCfg: s.adapterCfg, feed: s.feed, amm: { ctx: st.ctx, lpPortfolio: lp, matcherProgram: mani.oracleAmmMatcher } }])),
    prizes: { ammLp: lp, long: st.prizeLong, short: st.prizeShort, long2: st2.prizeLong, short2: st2.prizeShort }, liquidator: { owner: liqKey.publicKey.toBase58(), portfolios: { shared } } });
  say(`setup-pair ${TAG}+${TAG2}: markets ${st.market} ($${U(BigInt(st.p0))}, ${st.opened.qty} units) and ${st2.market} ($${U(BigInt(st2.p0))}, ${st2.opened.qty} units), each with insurance $${U(PRIZE)}, buffer $${U(PRIZE)} and 2x prize long / short of $${U(PRIZE)}; ` +
    `ONE OracleAmm ctx ${st.ctx} (maxInv ${slots.map((x) => x.maxInv).join(" / ")}, maxFill ${slots.map((x) => x.maxFill).join(" / ")}) with ONE LP ${lp} $${U(2n * PRIZE)}; ONE shared takeover portfolio ${shared} $${U(liqUsd)}; liquidator manifest ${LM2}`);
}

async function setup() {
  await assertDevnet(conn);
  if (!st.p0) { st.p0 = parseMarket((await acct(conn, new PublicKey(mani.markets.BTC.market)))!).markPrice.toString(); save(); }   // a BTC-sized price: the same unit granularity as mainnet
  const P0 = BigInt(st.p0), QTY = (2n * PRIZE * POS_SCALE) / P0;
  if (!st.feed) {
    const kp = Keypair.generate();
    await send("feed.create", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rentOf(CUSTOM_FEED_ACCOUNT_SIZE), space: CUSTOM_FEED_ACCOUNT_SIZE, programId: MOCK }),
      customFeedWrite(MOCK, { feed: kp.publicKey, authority: O, price: P0, conf: (P0 * CONF) / 10_000n, publishSlot: BigInt(await conn.getSlot("confirmed")) })], [kp]);
    st.feed = kp.publicKey.toBase58(); save();
  }
  const FEED = new PublicKey(st.feed);
  if (!st.market) {
    const params: MarketParamsV2 = { initPrice: P0, imBps: 2000n, mmBps: 1000n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 5n, maxOi: 1_000_000n * POS_SCALE, exitWindow: 10n, maxStaleness: 9000n, minMm: 1_000_000n,
      rewardRecipient: O, fundingCfg: BigInt(mani.fundingCfg?.packed ?? 0), maxFrontBps: 5000n, insuranceAuth: O, bufferAuth: undefined };
    const prob = marketParamsV2Problem(params); if (prob) throw new Error(prob);
    const mKp = Keypair.generate(), aKp = Keypair.generate(), [oracleAuth] = deriveOracleAuth(ADP, aKp.publicKey);
    await send("market.create", [
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mKp.publicKey, lamports: await rentOf(V2.sizes.market), space: V2.sizes.market, programId: P }),
      createMarketV2(P, { dex: DEX, market: mKp.publicKey, mint: MINT, oracleAuth, creator: O, params }),
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: aKp.publicKey, lamports: await rentOf(V2.sizes.adapterCfg), space: V2.sizes.adapterCfg, programId: ADP }),
      adapterInit(ADP, { cfg: aKp.publicKey, admin: O, percolator: P, market: mKp.publicKey, feed: FEED, feedType: FEED_TYPE.CUSTOM, maxFeedAge: 150n, maxConfBps: 50n, fundingBpsPerStep: 0n, cfgSigns: true })], [mKp, aKp]);
    st.market = mKp.publicKey.toBase58(); st.adapterCfg = aKp.publicKey.toBase58(); save();
  }
  const M = new PublicKey(st.market), CFG = new PublicKey(st.adapterCfg);
  if (!st.funded) {
    await send("market.insurance+buffer", [depositInsuranceV2(P, V, { market: M, depositor: O, sourceToken: fTok, amount: PRIZE }), depositBuffer(P, V, { market: M, depositor: O, sourceToken: fTok, amount: PRIZE })]);
    st.funded = true; save();
  }
  const m0 = parseMarket((await acct(conn, M))!);
  // LP_USD: a smaller LP than the cap's own notional, so that the ctx's utilisation limit (maxUtilBps of the LP's equity)
  // binds BEFORE maxInvQty — the situation of a shared mainnet LP (issue #132.1)
  const maxInv = (QTY * CAP_PCT) / 100n, maxFill = maxInv / 7n, lpCap = process.env.LP_USD ? parseUsd(process.env.LP_USD) : (PRIZE * CAP_PCT) / 50n;
  const lp = await newPortfolio("ammLp", funder, lpCap);
  if (!st.ctx) {
    const a = mani.ammVault, ctxKp = Keypair.generate();
    const params = { baseSpreadBps: BigInt(a.baseSpreadBps), reduceSpreadBps: BigInt(a.reduceSpreadBps), maxSkewBps: BigInt(a.maxSkewBps), impactBps: BigInt(a.impactBps), confMultBps: BigInt(a.confMultBps), maxUtilBps: BigInt(a.maxUtilBps),
      crossBetaBps: Number(a.crossBetaBps), toxicFlowMaxBps: Number(a.toxicFlowMaxBps), basisSurchargeBps: Number(a.basisSurchargeBps), quadImpactBps: Number(a.quadImpactBps), volMultBps: Number(a.volMultBps), ewmaDecaySlots: Number(a.ewmaDecaySlots) };
    await send("amm.ctx", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: ctxKp.publicKey, lamports: await rentOf(V2.sizes.oracleAmmCtx), space: V2.sizes.oracleAmmCtx, programId: AMM }),
      oracleAmmInit(AMM, { ctx: ctxKp.publicKey, owner: O, percolator: P, ...params, paused: false,
        markets: [{ marketId: m0.marketId, feed: FEED, feedType: FEED_TYPE.CUSTOM, corrGroup: 1, market: M, adapterCfg: CFG, maxInvQty: maxInv, maxFillQty: maxFill, maxFeedAge: 300n, maxConfBps: 50n }] }),
      setPortfolioMatcher(P, { portfolio: new PublicKey(lp), owner: O, matcherCtx: ctxKp.publicKey })], [ctxKp]);
    st.ctx = ctxKp.publicKey.toBase58(); st.amm = { profile: a.profile, maxInvQty: maxInv.toString(), maxFillQty: maxFill.toString(), capPctOfPosition: Number(CAP_PCT), lpCapital: U(lpCap) }; save();
  }
  const long = await newPortfolio("prizeLong", funder, PRIZE), short = await newPortfolio("prizeShort", funder, PRIZE);
  if (!st.opened) {
    await send("feed.crank0", [customFeedWrite(MOCK, { feed: FEED, authority: O, price: P0, conf: (P0 * CONF) / 10_000n, publishSlot: BigInt(await conn.getSlot("confirmed")) }), adapterCrank(ADP, { cfg: CFG, market: M, feed: FEED, percolator: P })]);
    await send("prize.open", (await withLegRefresh(conn, [trade(P, { dex: DEX, market: M, longPortfolio: new PublicKey(long), longOwner: O, shortPortfolio: new PublicKey(short), shortOwner: O, mode: 0, qty: QTY })], { percolator: P })).instructions);
    st.opened = { qty: QTY.toString(), leverage: 2 }; save();
  }
  // the short is liquidatable after a rise x = (1/2 - mm) / (1 + mm) = 36.36%; the whole-leg takeover IM there:
  const liqMark = (P0 * 15_000n) / 11_000n, imWhole = marginWithFloor(QTY, liqMark, 2000n, 1_000_000n);
  const liqCap = (imWhole * LIQ_PCT) / 100n;
  const shared = await newPortfolio("takeover", liqKey, liqCap);
  st.sizing = { entry: U(P0), qty: QTY.toString(), notionalAtEntry: U((QTY * P0) / POS_SCALE), liquidatableAtPct: 36.36, wholeLegTakeoverIm: U(imWhole), takeoverCapital: U(liqCap), takeoverCapitalPctOfIm: Number(LIQ_PCT) }; save();
  writeManifest(LM_PATH, { abi: "v2", commit: mani.commit, cluster: mani.cluster, network: mani.network, percolator: mani.percolator, dex: mani.dex, usdc: mani.usdc, oracleAdapter: mani.oracleAdapter, oracleAmmMatcher: mani.oracleAmmMatcher,
    markets: { [`TK${TAG}`]: { market: st.market, adapterCfg: st.adapterCfg, feed: st.feed, amm: { ctx: st.ctx, lpPortfolio: lp, matcherProgram: mani.oracleAmmMatcher } } },
    prizes: { ammLp: lp, long, short }, liquidator: { owner: liqKey.publicKey.toBase58(), portfolios: { shared } } });
  say(`setup ${TAG}: market ${st.market} (feed ${st.feed}, adapter cfg ${st.adapterCfg}) at $${U(P0)}; 2x prize positions ${QTY} units (notional $${U((QTY * P0) / POS_SCALE)}), long ${long} / short ${short}; ` +
    `OracleAmm ctx ${st.ctx} maxInv ${maxInv} (${CAP_PCT}% of the position) maxFill ${maxFill}, LP ${lp} $${U(lpCap)}; shared takeover portfolio ${shared} $${U(liqCap)} = ${LIQ_PCT}% of the short's whole-leg takeover IM $${U(imWhole)} (at +36.36%); liquidator manifest ${LM_PATH}`);
}

interface Snap { slot: bigint; mark: bigint; feed: bigint; row: any; consOk: boolean; consLine: string }
async function drive() {
  await assertDevnet(conn);
  const M = new PublicKey(st.market), FEED = new PublicKey(st.feed), CFG = new PublicKey(st.adapterCfg), P0 = BigInt(st.p0), QTY = BigInt(st.opened.qty);
  const keys = [M, FEED, DEX, VAULT, new PublicKey(st.prizeShort), new PublicKey(st.prizeLong), new PublicKey(st.takeover), new PublicKey(st.ammLp)];
  const rows: any[] = (st.rowsFile && fs.existsSync(st.rowsFile)) ? JSON.parse(fs.readFileSync(st.rowsFile, "utf8")) : [];
  st.rowsFile = `${OUT}/takeover-${TAG}-rows.json`; save();
  const stats = (st.drive ??= { iterations: 0, conservationOk: 0, conservationBad: 0, sent: 0, episodes: [] as any[], events: [] as string[] });
  let prev: any = null, under: { sinceMs: number; sinceSlot: bigint; sincePct: number } | null = null;
  let bh = { hash: "", atMs: 0 }, nonce = 0;
  async function read(): Promise<Snap> {
    const r = await conn.getMultipleAccountsInfoAndContext(keys, "confirmed");
    const b = r.value.map((a) => Buffer.from(a!.data)), slot = BigInt(r.context.slot);
    const mk = parseMarket(b[0]), ms = marketState(M, b[0]), d = parseDex(b[2]), spl = b[3].readBigUInt64LE(64);
    const sum = d.totalCapital + d.totalInsurance + d.totalResidual + d.totalSurplus + d.totalRewards + (d.totalBuffer ?? 0n);
    const consOk = d.vaultBalance === spl && spl === sum;
    const mkts = new Map([[ms.key, ms]]);
    const leg = (i: number) => { const p = portfolioState(keys[i], b[i]); const l = p.legs.find((x) => x.market === ms.key && x.side !== SIDE.FLAT); const e = l ? evaluatePortfolio(p, mkts, slot + 1n)[0] : null; return { p, l, e }; };
    const v = leg(4), lg = leg(5), tk = leg(6), lp = leg(7);
    const row = { t: Date.now(), slot: Number(slot), mark: mk.markPrice.toString(), feed: b[1].readBigUInt64LE(8).toString(), pct: pct(mk.markPrice, P0),
      vRaw: (v.l?.rawBasis ?? 0n).toString(), vEq: (v.e?.liq.eq ?? v.p.capital).toString(), vMm: (v.e?.liq.mm ?? 0n).toString(), vLiq: !!v.e?.liq.liquidatable, vBad: (v.e?.liq.settle.badDebt ?? 0n).toString(),
      longRaw: (lg.l?.rawBasis ?? 0n).toString(), tkRaw: (tk.l?.rawBasis ?? 0n).toString(), tkEq: (tk.p.capital + tk.p.totalLockedMm).toString(), tkLiq: !!tk.e?.liq.liquidatable,
      ammSide: lp.l?.side ?? 0, ammRaw: (lp.l?.rawBasis ?? 0n).toString(), ammEq: (lp.p.capital + lp.p.totalLockedMm).toString(),
      buffer: (mk.buffer ?? 0n).toString(), cumBad: (mk.cumBadDebtPaid ?? 0n).toString(), insurance: mk.insurance.toString(), insFronted: mk.insFronted.toString(), status: mk.statusName };
    return { slot, mark: mk.markPrice, feed: BigInt(row.feed), row, consOk,
      consLine: `V=$${U(d.vaultBalance)} SPL=$${U(spl)} C=$${U(d.totalCapital)} I=$${U(d.totalInsurance)} R=$${U(d.totalResidual)} S=$${U(d.totalSurplus)} Rew=$${U(d.totalRewards)} B=$${U(d.totalBuffer ?? 0n)}` };
  }
  function note(s: Snap) {
    const r = s.row; rows.push(r); stats.iterations++;
    if (s.consOk) stats.conservationOk++; else { stats.conservationBad++; say(`CONSERVATION DEVIATION @slot ${s.slot}: ${s.consLine}`); }
    const ev: string[] = [];
    if (prev) {
      if (r.vRaw !== prev.vRaw) ev.push(`VICTIM short ${prev.vRaw} -> ${r.vRaw} (${(Number((BigInt(prev.vRaw) - BigInt(r.vRaw)) * 10_000n / QTY) / 100).toFixed(2)}% of the position taken; ${(Number(BigInt(r.vRaw) * 10_000n / QTY) / 100).toFixed(1)}% left; eq $${U(BigInt(r.vEq))} vs MM $${U(BigInt(r.vMm))})`);
      if (r.tkRaw !== prev.tkRaw) ev.push(`TAKEOVER portfolio leg ${prev.tkRaw} -> ${r.tkRaw} (equity $${U(BigInt(r.tkEq))})`);
      if (r.ammRaw !== prev.ammRaw || r.ammSide !== prev.ammSide) ev.push(`AMM leg ${prev.ammSide === 2 ? "short" : prev.ammSide === 1 ? "long" : "flat"} ${prev.ammRaw} -> ${r.ammSide === 2 ? "short" : r.ammSide === 1 ? "long" : "flat"} ${r.ammRaw} (LP equity $${U(BigInt(r.ammEq))})`);
      if (r.buffer !== prev.buffer || r.cumBad !== prev.cumBad) ev.push(`BUFFER $${U(BigInt(prev.buffer))} -> $${U(BigInt(r.buffer))}, cumBadDebtPaid ${prev.cumBad} -> ${r.cumBad}`);
      if (r.status !== prev.status) ev.push(`MARKET status ${prev.status} -> ${r.status}`);
    }
    if (r.vLiq && !under) { under = { sinceMs: r.t, sinceSlot: s.slot, sincePct: r.pct }; ev.push(`victim BELOW MM (eq $${U(BigInt(r.vEq))} < MM $${U(BigInt(r.vMm))})`); }
    if (!r.vLiq && under) {
      const ep = { fromPct: under.sincePct, toPct: r.pct, slots: Number(s.slot - under.sinceSlot), seconds: (r.t - under.sinceMs) / 1000, movedBps: Math.round((r.pct - under.sincePct) * 100 * 100 / (100 + under.sincePct)) };
      stats.episodes.push(ep); under = null;
      ev.push(`victim back ABOVE MM after ${ep.slots} slots / ${ep.seconds.toFixed(1)} s (the mark moved ${ep.movedBps} bps meanwhile; eq $${U(BigInt(r.vEq))} vs MM $${U(BigInt(r.vMm))})`);
    }
    for (const e of ev) { const line = `+${r.pct.toFixed(2)}% mark $${U(s.mark)} slot ${s.slot}: ${e}`; stats.events.push(line); say(line); }
    prev = r;
    if (stats.iterations % 25 === 0) { fs.writeFileSync(st.rowsFile, JSON.stringify(rows) + "\n"); save();
      say(`+${r.pct.toFixed(2)}% mark $${U(s.mark)} (feed lead ${(Number((s.feed - s.mark) * 1_000_000n / s.mark) / 100).toFixed(1)} bps) | victim ${r.vRaw} eq $${U(BigInt(r.vEq))} / MM $${U(BigInt(r.vMm))}${r.vLiq ? " UNDER" : ""} | takeover ${r.tkRaw} eq $${U(BigInt(r.tkEq))} | AMM ${r.ammRaw} | buffer $${U(BigInt(r.buffer))} | conservation ${stats.conservationOk} ok / ${stats.conservationBad} bad`); }
  }
  async function push(s: Snap, target: bigint) {
    if (Date.now() - bh.atMs > 15_000) bh = { hash: (await conn.getLatestBlockhash("confirmed")).blockhash, atMs: Date.now() };
    nonce = (nonce + 1) % 1000;
    const tx = new Transaction({ feePayer: O, recentBlockhash: bh.hash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 + nonce }),
      customFeedWrite(MOCK, { feed: FEED, authority: O, price: target, conf: (target * CONF) / 10_000n, publishSlot: s.slot }), adapterCrank(ADP, { cfg: CFG, market: M, feed: FEED, percolator: P }));
    tx.sign(funder);
    await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 0 }).catch(() => undefined);
    stats.sent++;
  }
  for (const ph of (process.env.PHASES ?? "hold:10").split(",").map((x) => x.trim()).filter(Boolean)) {
    const [head, msS] = ph.split("@"), parts = head.split(":"), ms = Number(msS ?? "1000");
    const t0 = Date.now();
    let s = await read(); note(s);
    const startPct = s.row.pct, startSlot = s.slot;
    say(`PHASE ${ph} from +${startPct.toFixed(2)}%`);
    const goal = parts[0] === "to" ? (P0 * BigInt(Math.round((100 + Number(parts[1])) * 10_000))) / 1_000_000n : 0n;
    const lagBps = parts[0] === "lag" ? BigInt(parts[1]) : LEAD, secs = parts[0] === "lag" ? Number(parts[2]) : parts[0] === "hold" ? Number(parts[1]) : Infinity;
    for (;;) {
      const it = Date.now();
      if (parts[0] === "to" && s.mark >= goal) break;
      if (Date.now() - t0 >= secs * 1000) break;
      if (s.row.status !== "Active") { say(`market is ${s.row.status}: stopping the drive`); break; }
      let target = parts[0] === "hold" ? s.mark : s.mark + (s.mark * lagBps) / 10_000n;
      if (parts[0] === "to" && target > goal) target = goal;
      await assertDevnet(conn);
      await push(s, target);
      await sleep(Math.max(50, (parts[0] === "hold" ? 4000 : ms) - (Date.now() - it)));
      s = await read(); note(s);
    }
    const el = (Date.now() - t0) / 1000, slots = Number(s.slot - startSlot), moved = (s.row.pct - startPct) * 100 * 100 / (100 + startPct);
    const line = `PHASE ${ph} done: +${startPct.toFixed(2)}% -> +${s.row.pct.toFixed(2)}% in ${el.toFixed(0)} s / ${slots} slots = ${(moved / Math.max(1, slots)).toFixed(2)} bps per slot (${(moved / Math.max(1, el)).toFixed(2)} bps/s, ${(moved / 100 / Math.max(1, el) * 60).toFixed(2)}% per minute)`;
    stats.events.push(line); say(line);
    (st.phases ??= []).push({ phase: ph, fromPct: startPct, toPct: s.row.pct, seconds: el, slots, bpsPerSlot: moved / Math.max(1, slots) });
  }
  fs.writeFileSync(st.rowsFile, JSON.stringify(rows) + "\n"); save();
}

async function report() {
  const M = new PublicKey(st.market), P0 = BigInt(st.p0), QTY = BigInt(st.opened.qty);
  const slot = BigInt(await conn.getSlot("confirmed"));
  const mk = parseMarket((await acct(conn, M))!), ms = marketState(M, (await acct(conn, M))!), mkts = new Map([[ms.key, ms]]);
  const d = parseDex((await acct(conn, DEX))!), spl = (await acct(conn, VAULT))!.readBigUInt64LE(64);
  const sum = d.totalCapital + d.totalInsurance + d.totalResidual + d.totalSurplus + d.totalRewards + (d.totalBuffer ?? 0n);
  console.log(`REPORT ${TAG} @slot ${slot}: market ${st.market} ${mk.statusName}, mark $${U(mk.markPrice)} = +${pct(mk.markPrice, P0).toFixed(2)}% from the entry $${U(P0)}`);
  for (const [name, key] of [["victim (2x short prize)", st.prizeShort], ["long prize", st.prizeLong], ["takeover portfolio", st.takeover], ["AMM LP", st.ammLp]] as const) {
    // a shared portfolio (setup-pair) holds legs on both markets: report THIS market's leg
    const p = portfolioState(key, (await acct(conn, new PublicKey(key)))!), l = p.legs.find((x) => x.market === ms.key && x.side !== SIDE.FLAT), e = evaluatePortfolio(p, mkts, slot + 1n).find((x) => x.legIndex === l?.index)!;
    console.log(`  ${name.padEnd(24)} ${key}: ${l ? `${l.side === SIDE.LONG ? "long" : "short"} ${l.rawBasis} (${(Number((l.rawBasis * 10_000n) / QTY) / 100).toFixed(1)}% of the prize position), eq $${U(e.liq.eq)} vs MM $${U(e.liq.mm)} — ${e.liq.settle.badDebt > 0n ? `BANKRUPT by $${U(e.liq.settle.badDebt)}` : e.liq.liquidatable ? "BELOW maintenance margin" : "healthy"}, unsettled PnL $${U(e.pnl)}` : "FLAT on this market"}${p.legs.some((x) => x.side !== SIDE.FLAT && x.market !== ms.key) ? " [shared portfolio: it also holds a leg on the other market; eq / MM are this leg with the shared capital]" : ""}; capital + locked margin $${U(p.capital + p.totalLockedMm)}`);
  }
  const ata = getAssociatedTokenAddressSync(MINT, liqKey.publicKey), fee = await conn.getTokenAccountBalance(ata).then((b) => BigInt(b.value.amount)).catch(() => 0n);
  console.log(`  liquidation fees in the liquidator's token account: $${U(fee)} (both runs of this deployment share the key)`);
  console.log(`  market: buffer $${U(mk.buffer ?? 0n)} (deposited $${U(PRIZE)}), cumBadDebtPaid ${mk.cumBadDebtPaid ?? 0n}, insurance $${U(mk.insurance)} + fronted $${U(mk.insFronted)}, oi ${mk.oiLong}/${mk.oiShort}, adl ${mk.adlLong}/${mk.adlShort}`);
  console.log(`  conservation now: V=$${U(d.vaultBalance)} SPL=$${U(spl)} sum=$${U(sum)} -> ${d.vaultBalance === spl && spl === sum ? "OK" : "DEVIATION"}; during the drive: ${st.drive?.conservationOk ?? 0} reads OK, ${st.drive?.conservationBad ?? 0} deviations (${st.drive?.iterations ?? 0} iterations, ${st.drive?.sent ?? 0} feed+crank transactions sent)`);
  const ep = st.drive?.episodes ?? [];
  if (ep.length) console.log(`  the victim was below MM ${ep.length} time(s): cured after median ${[...ep].map((x: any) => x.slots).sort((a: number, b: number) => a - b)[Math.floor(ep.length / 2)]} slots, max ${Math.max(...ep.map((x: any) => x.slots))} slots (${Math.max(...ep.map((x: any) => x.seconds)).toFixed(1)} s); the mark moved at most ${Math.max(...ep.map((x: any) => x.movedBps))} bps during one episode`);
}

(async () => {
  const cmd = process.argv[2];
  if (cmd === "setup") await setup(); else if (cmd === "setup-pair") await setupPair(); else if (cmd === "drive") await drive(); else if (cmd === "report") await report(); else throw new Error("usage: _lean-v2-takeover-devnet.ts setup | setup-pair | drive | report");
  process.exit(0);
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 900)); process.exit(1); });
