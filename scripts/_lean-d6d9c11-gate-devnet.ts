/** DEVNET ONLY. "issue #20" gate (written for d6d9c11, extended for dcf6996: the matcher band is the opening cap and
 *  the taker's reduce-only close, mode 1, has no band — probed as "exit" columns: the case's counterparty portfolio,
 *  SHORT 1,000 against the "inv" LP, buys to close with a limit price (a) from the inv LP, which reduces its long, and
 *  (b) from the flat tight LP, which absorbs it; (c) the same without a limit price, which the core clamps): which band bounds a fill, per fill path, at a given maxMoveBps and mark-vs-feed lag.
 *
 *  For every CASE "<maxMove>:<lagBps>" (lag > 0 = the mark starts BELOW the on-chain Pyth BTC price) a Pyth-adapter
 *  market is created at feed x (1 - lag), with three OracleAmm ctxs on it:
 *    tight  the round-5 "tight" profile, flat LP           -> taker buy / sell are both inventory-INCREASING quotes
 *    min    the tightest profile the matcher accepts (base 1, no pads), flat LP
 *    inv    the tight profile, LP LONG (bilateral open)     -> taker buy is a REDUCING fill, taker sell an increasing one
 *  Nothing is cranked on these markets, so each mark stays where it was created; the shared on-chain price account is
 *  refreshed once (a crank of the deployment's own BTC market) right before the probes and READ at probe time, so the
 *  lag in every row is the one the matcher saw. Probes are simulations through the deployed TradeWithMatcher (sends
 *  nothing). The CORE band is probed on the same markets with bilateral opens at mark + floor(mark x cap / 1e4) and one
 *  atom beyond, cap = openSpreadCapBps (min(8 x maxMove, im - mm)).
 *  CATCHUP=<n>: instead, each case's OWN adapter is cranked up to n times (the mark walks to the feed one clamped step per
 *  crank; the "inv" LP's position is the open interest that makes the clamp apply) and the probes run after every
 *  crank, until the lag is below 0.5 bps twice.
 *  Output: <manifest dir>/proof/gate-<TAG>.json. No secret is printed. */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  LEAN_ABI, assertDevnet, maskSecrets, manifestAbi, PORTFOLIO_SIZE, TRADE_MODE, FEED_TYPE, openSpreadCapBps, matcherBandBps,
  createMarketV2, marketParamsV2Problem, initPortfolio, depositCollateral, trade, withLegRefresh, oracleAmmTradeFresh, oracleAmmInit, setPortfolioMatcher, adapterInit,
  deriveDexVault, deriveOracleAuth, parseMarket, parsePriceUpdateV2, type VaultAccounts, type MarketParamsV2,
} from "../src/lean/index.js";
import { HOME, loadKp, makeConn, sendTx, acct, readManifest, sleep } from "./_r4-eth-lib.js";
import { pythCranker, simulate } from "./_r5-lib.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MANI_PATH = process.env.V2_MANIFEST ?? `${REPO}/lean-devnet/dcf6996/manifest-v2-devnet.json`;
const TAG = process.env.TAG ?? "gate";
const CASES = (process.env.CASES ?? "4:0,5:0,6:0,8:0,10:0,12:0,16:0,20:0").split(",").map((c) => { const [mv, lag] = c.split(":"); return { maxMove: BigInt(mv), lag: Number(lag ?? "0") }; });
const IM = BigInt(process.env.IM_BPS ?? "2000"), MM = BigInt(process.env.MM_BPS ?? "1000");
const mani = readManifest(MANI_PATH);
if (manifestAbi(mani) !== "v2" || !String(mani.cluster).startsWith("devnet")) throw new Error(`${MANI_PATH} is not a devnet v2 manifest`);
const OUT = `${path.dirname(MANI_PATH)}/proof/gate-${TAG}.json`;
const st: any = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : { im: Number(IM), mm: Number(MM), cases: {} };
const save = () => fs.writeFileSync(OUT, JSON.stringify(st, null, 1) + "\n");
const rpcUrl = process.env.SOLANA_RPC_URL ?? `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = makeConn(rpcUrl);
const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const V2 = LEAN_ABI.v2;
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), AMM = new PublicKey(mani.oracleAmmMatcher), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const say = (l: string) => console.log(maskSecrets(l));
const send = async (ixs: TransactionInstruction[], signers: Keypair[] = []) => { await assertDevnet(conn); const s = await sendTx(conn, funder, ixs, signers, 800_000); await sleep(600); return s; };
const market = async (k: PublicKey) => parseMarket((await acct(conn, k))!);
const rentOf = (n: number) => conn.getMinimumBalanceForRentExemption(n);
async function newPortfolio(amount: bigint) {
  const kp = Keypair.generate();
  await send([SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rentOf(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
    initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: O }), depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount })], [kp]);
  return kp.publicKey;
}
const R4P = { baseSpreadBps: 5n, reduceSpreadBps: 5n, maxSkewBps: 1n, impactBps: 5n, confMultBps: 10_000n, maxUtilBps: 20_000n, crossBetaBps: 1, toxicFlowMaxBps: 20, basisSurchargeBps: 10_000, quadImpactBps: 20, volMultBps: 5000, ewmaDecaySlots: 150 };
const TIGHT = { ...R4P, baseSpreadBps: 3n, reduceSpreadBps: 3n, impactBps: 2n, toxicFlowMaxBps: 3, basisSurchargeBps: 2500, quadImpactBps: 0 };
/** the tightest ctx OracleAmmMatcher Init accepts (:769-776): base 1, reduce 1, no skew / impact / pads; confMult cannot go below 100% */
const MIN = { baseSpreadBps: 1n, reduceSpreadBps: 1n, maxSkewBps: 0n, impactBps: 0n, confMultBps: 10_000n, maxUtilBps: 20_000n, crossBetaBps: 0, toxicFlowMaxBps: 0, basisSurchargeBps: 0, quadImpactBps: 0, volMultBps: 0, ewmaDecaySlots: 150 };
const PROFILES = { tight: TIGHT, min: MIN, inv: TIGHT } as const;

(async () => {
  await assertDevnet(conn);
  const py = mani.pythOracle.markets.BTC, feed = new PublicKey(py.priceFeedAccount), feedId: string = py.feedId;
  const base = pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(mani.markets.BTC.adapterCfg), percolator: P, market: new PublicKey(mani.markets.BTC.market), feedId, symbol: "BTC", shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "v2s", log: () => undefined });
  const feedNow = async () => { const u = parsePriceUpdateV2((await acct(conn, feed))!); return { price: u.priceE6!, conf: u.confE6!, publishTime: u.publishTime }; };
  say(`d6d9c11 gate on devnet — program ${P.toBase58()} — IM ${IM} / MM ${MM}; cases ${CASES.map((c) => `${c.maxMove}:${c.lag}`).join(" ")}`);
  if (!st.taker) { st.taker = (await newPortfolio(200_000_000n)).toBase58(); save(); }
  const TAKER = new PublicKey(st.taker);
  // ---- setup
  await base.crank();
  for (const c of CASES) {
    const id = `${c.maxMove}:${c.lag}`, e: any = (st.cases[id] ??= {});
    if (!e.market) {
      const f = await feedNow();
      const params: MarketParamsV2 = { initPrice: (f.price * BigInt(100_000 - Math.round(c.lag * 10))) / 100_000n, imBps: IM, mmBps: MM, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: c.maxMove, maxOi: 1_000_000_000_000n, exitWindow: 10n, maxStaleness: 9000n, minMm: 1_000_000n, rewardRecipient: O, maxFrontBps: 5000n };
      const prob = marketParamsV2Problem(params); if (prob) { e.rejected = prob; save(); say(`  ${id}: CreateMarket params rejected client-side: ${prob}`); continue; }
      const mKp = Keypair.generate(), aKp = Keypair.generate(), [oracleAuth] = deriveOracleAuth(ADP, aKp.publicKey);
      await send([
        SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mKp.publicKey, lamports: await rentOf(V2.sizes.market), space: V2.sizes.market, programId: P }),
        createMarketV2(P, { dex: DEX, market: mKp.publicKey, mint: MINT, oracleAuth, creator: O, params }),
        SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: aKp.publicKey, lamports: await rentOf(V2.sizes.adapterCfg), space: V2.sizes.adapterCfg, programId: ADP }),
        adapterInit(ADP, { cfg: aKp.publicKey, admin: O, percolator: P, market: mKp.publicKey, feed, feedType: FEED_TYPE.PYTH_V2, maxFeedAge: 60n, maxConfBps: 50n, fundingBpsPerStep: 0n, feedId: Buffer.from(feedId, "hex"), cfgSigns: true })], [mKp, aKp]);
      e.market = mKp.publicKey.toBase58(); e.adapterCfg = aKp.publicKey.toBase58(); save();
    }
    if (e.rejected) continue;
    const M = new PublicKey(e.market), CFG = new PublicKey(e.adapterCfg), m0 = await market(M);
    e.ctx ??= {};
    for (const [name, params] of Object.entries(PROFILES)) {
      if (e.ctx[name]) continue;
      const lp = await newPortfolio(40_000_000n), ctxKp = Keypair.generate();
      await send([SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: ctxKp.publicKey, lamports: await rentOf(V2.sizes.oracleAmmCtx), space: V2.sizes.oracleAmmCtx, programId: AMM }),
        oracleAmmInit(AMM, { ctx: ctxKp.publicKey, owner: O, percolator: P, ...params, paused: false, markets: [{ marketId: m0.marketId, feed, feedType: FEED_TYPE.PYTH_V2, feedId: Buffer.from(feedId, "hex"), corrGroup: 1, market: M, adapterCfg: CFG, maxInvQty: 13_700n, maxFillQty: 2_000n, maxFeedAge: 300n, maxConfBps: 50n }] }),
        setPortfolioMatcher(P, { portfolio: lp, owner: O, matcherCtx: ctxKp.publicKey })], [ctxKp]);
      e.ctx[name] = { ctx: ctxKp.publicKey.toBase58(), lp: lp.toBase58() }; save();
    }
    if (!e.inventory) {
      // one counterparty portfolio per case: a portfolio holds at most 8 legs (124 beyond)
      if (!e.cp) { e.cp = (await newPortfolio(60_000_000n)).toBase58(); save(); }
      const LP = new PublicKey(e.ctx.inv.lp), CP = new PublicKey(e.cp);
      await send((await withLegRefresh(conn, [trade(P, { dex: DEX, market: M, longPortfolio: LP, longOwner: O, shortPortfolio: CP, shortOwner: O, mode: TRADE_MODE.OPEN as any, qty: 1_000n })], { percolator: P })).instructions);
      e.inventory = "inv LP long 1000 (bilateral, at the mark)"; save();
    }
    say(`  ${id}: market ${e.market} ready (mark $${(Number(m0.markPrice) / 1e6).toFixed(2)})`);
  }
  // ---- probes: refresh the shared price account once, then read it with every row
  const ROUNDS = Number(process.env.ROUNDS ?? "2");
  const CATCHUP = Number(process.env.CATCHUP ?? "0");
  for (let round = 0; round < ROUNDS; round++) {
    if (!CATCHUP) await base.crank();
    for (const c of CASES) for (let step = 0, near = 0; step < (CATCHUP || 1) && near < 2; step++) {
      const id = `${c.maxMove}:${c.lag}`, e = st.cases[id]; if (!e?.market || e.rejected) continue;
      const M = new PublicKey(e.market);
      if (CATCHUP) await pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(e.adapterCfg), percolator: P, market: M, feedId, symbol: "BTC", shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "v2s", log: () => undefined }).crank();
      const m = await market(M), f = await feedNow();
      const quote = async (name: string, takerIsLong: boolean, exit?: { limitPrice: bigint }) => {
        // exit: the counterparty (short 1,000) closes 500 in mode 1 (takerIsLong false = it holds the short and buys)
        const leg = exit ? { market: M, mode: TRADE_MODE.CLOSE, takerIsLong: false, maxQty: 500n, ...(exit.limitPrice > 0n ? { limitPrice: exit.limitPrice } : {}) } : { market: M, mode: TRADE_MODE.NETTED, takerIsLong, maxQty: 500n };
        try { const r = await simulate(conn, O, await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: exit ? new PublicKey(e.cp ?? st.cp) : TAKER, taker: O, lpPortfolio: new PublicKey(e.ctx[name].lp), matcherProgram: AMM, matcherCtx: new PublicKey(e.ctx[name].ctx), leg: leg as any }));
          return r.ok ? "OK" : r.code !== null ? String(r.code) : r.name.slice(0, 60); } catch (err) { return `ERR ${String((err as Error).message).slice(0, 60)}`; }
      };
      const cap = openSpreadCapBps("v2", m), slip = (m.markPrice * cap) / 10_000n, CP = new PublicKey(e.cp ?? st.cp);
      const bil = async (exec: bigint) => { const r = await simulate(conn, O, (await withLegRefresh(conn, [trade(P, { dex: DEX, market: M, longPortfolio: TAKER, longOwner: O, shortPortfolio: CP, shortOwner: O, mode: TRADE_MODE.OPEN as any, qty: 500n, execPrice: exec })], { percolator: P })).instructions); return r.ok ? "OK" : r.code !== null ? String(r.code) : r.name.slice(0, 60); };
      const row = { round, mark: m.markPrice.toString(), feed: f.price.toString(), confBps: Number((f.conf * 1_000_000n) / f.price) / 100, lagBps: Number(((f.price - m.markPrice) * 1_000_000n) / m.markPrice) / 100,
        tightBuy: await quote("tight", true), tightSell: await quote("tight", false), minBuy: await quote("min", true), minSell: await quote("min", false),
        invReduceBuy: await quote("inv", true), invIncreaseSell: await quote("inv", false),
        exitVsInv: await quote("inv", false, { limitPrice: f.price * 2n }), exitVsFlat: await quote("tight", false, { limitPrice: f.price * 2n }), exitNoLimit: await quote("inv", false, { limitPrice: 0n }),
        matcherBandBps: Number(matcherBandBps("v2", m)),
        coreCapBps: Number(cap), bilateralAtCapUp: await bil(m.markPrice + slip), bilateralOverCapUp: await bil(m.markPrice + slip + 1n), bilateralAtCapDown: await bil(m.markPrice - slip), bilateralOverCapDown: await bil(m.markPrice - slip - 1n),
        feedAfter: (await feedNow()).price.toString() };
      (e.rows ??= []).push(row); save();
      if (Math.abs(row.lagBps) < 0.5) near++;
      say(`  ${id.padEnd(7)} lag ${row.lagBps.toFixed(2).padStart(7)} bps conf ${row.confBps.toFixed(2)} | AMM band ${row.matcherBandBps} bps: tight buy ${row.tightBuy} sell ${row.tightSell} | min buy ${row.minBuy} sell ${row.minSell} | LP-long: mode-4 REDUCING buy ${row.invReduceBuy}, increasing sell ${row.invIncreaseSell} | mode-1 EXIT with a limit: vs the reducing LP ${row.exitVsInv}, vs a flat LP ${row.exitVsFlat}; without a limit ${row.exitNoLimit} | core cap ${row.coreCapBps} bps: bilateral open at cap ${row.bilateralAtCapUp}/${row.bilateralAtCapDown}, 1 atom over ${row.bilateralOverCapUp}/${row.bilateralOverCapDown}${row.feedAfter !== row.feed ? " (feed account changed during the row)" : ""}`);
    }
  }
  say("GATE done");
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.message ?? e)).slice(0, 900)); process.exit(1); });
