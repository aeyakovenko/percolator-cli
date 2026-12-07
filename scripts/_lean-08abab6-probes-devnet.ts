/** DEVNET ONLY. percolator-lean 08abab6: the three changes against 06b4f17, each on a deployment made by
 *  scripts/lean-v2-deploy.ts --devnet (V2_MANIFEST), with conservation after every step.
 *    --only funding   Pyth-fed BTC / ETH with a funding cap: CRANKS real Pyth cranks per market; every crank's K change is
 *                     split into price move and funding and compared with the client kernel (adapterCrankStep rev
 *                     08abab6 == the core cap); the long and the short prize portfolio are refreshed before and after:
 *                     what moved between them beyond the price move is the funding.
 *    --only steer     the crank is permissionless: crank ONLY while the feed is above the mark for STEER_SEC seconds and
 *                     measure how much of the cap rate the longs collected.
 *    --only pin       OracleAmm LP pin (#30): another portfolio binds itself to our ctx and asks for a fill (605 on
 *                     08abab6; simulated — on a 06b4f17 deployment the same instruction is accepted), InitOracleAmm with
 *                     a zero LP key (103), a direct OracleAmmQuote for the wrong / the right portfolio.
 *    --only op13      Op 13 freshness (#25.2): a two-leg portfolio that is bankrupt on a wound-down market while its other
 *                     leg has an unsettled gain. Short form (3 accounts) -> 122; RefreshLeg of the other leg + its market
 *                     trailing -> OK. Then the production liquidator finishes the wind-down (OUT/op13-liquidator.json is
 *                     its manifest: run scripts/_lean-liquidator.ts --live --once WINDDOWN_CLOSE=on on it, then
 *                     --only op13 again for the read-back).
 *  Env: V2_MANIFEST, V2_KEY_DIR (the deployment's key dir: liquidator.json), OUT (default <manifest dir>/proof), CRANKS (12),
 *  STEER_SEC (150). No secret is printed. */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as fs from "fs";
import * as path from "path";
import {
  LEAN_ABI, V2_REV_CAPS, assertDevnet, maskSecrets, manifestAbi, PORTFOLIO_SIZE, TRADE_MODE, SIDE, STATUS, POS_SCALE, FEED_TYPE, oracleFundingCapE6, oracleFundingNetE6, adapterCrankStep,
  createMarketV2, initPortfolio, depositCollateral, depositBuffer, trade, withLegRefresh, refreshLeg, updateOracle, startWindDown, clearDeadLeg, setPortfolioMatcher, oracleAmmInit, oracleAmmQuoteIx,
  oracleAmmTradeFresh, deriveDexVault, parseMarket, parsePortfolio, parseAdapterConfig, parseOracleAmmCtx, parsePriceUpdateV2, matcherBandBps, type VaultAccounts, type MarketParamsV2, type Market,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, sleep, conservation, Checks, detectV2Rev } from "./_r4-eth-lib.js";
import { pythCranker, simulate } from "./_r5-lib.js";

const MANI_PATH = process.env.V2_MANIFEST!;
const mani = readManifest(MANI_PATH);
if (manifestAbi(mani) !== "v2" || !String(mani.cluster).startsWith("devnet")) throw new Error(`${MANI_PATH} is not a devnet v2 manifest`);
const OUT_DIR = process.env.OUT ?? `${path.dirname(MANI_PATH)}/proof`;
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : "";
// one state file per section: sections run side by side must not overwrite each other
const STATE = `${OUT_DIR}/probes-08abab6${only ? `-${only}` : ""}${process.env.PROBE_TAG ? `-${process.env.PROBE_TAG}` : ""}.json`;
const st: any = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : {};
const save = () => { fs.mkdirSync(OUT_DIR, { recursive: true }); fs.writeFileSync(STATE, JSON.stringify(st, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n"); };
const conn = makeConn(process.env.SOLANA_RPC_URL ?? `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`);
const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const V2 = LEAN_ABI.v2, KS = V2.kScale;
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), AMM = new PublicKey(mani.oracleAmmMatcher), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const ck = new Checks();
const say = (l: string) => console.log(maskSecrets(l));
const send = async (ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 800_000) => { await assertDevnet(conn); const s = await sendTx(conn, funder, ixs, signers, cu); await sleep(500); return s; };
const market = async (k: PublicKey) => parseMarket((await acct(conn, k))!);
const pflOf = async (k: PublicKey) => parsePortfolio((await acct(conn, k))!);
const rentOf = (n: number) => conn.getMinimumBalanceForRentExemption(n);
const conserve = async (what: string) => { const c = await conservation(conn, P, DEX); ck.ok(c.ok, `conservation after ${what}: ${c.line}`); };
const SYMS = ["BTC", "ETH"] as const;
const cranker = (s: string) => pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(mani.markets[s].adapterCfg), percolator: P, market: new PublicKey(mani.markets[s].market), feedId: mani.pythOracle.markets[s].feedId, symbol: s,
  shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "p8", log: () => undefined });
async function newPortfolio(amount: bigint, owner: Keypair = funder): Promise<PublicKey> {
  const kp = Keypair.generate();
  await send([SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rentOf(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
    initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: owner.publicKey }), ...(amount > 0n ? [depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount })] : [])], owner === funder ? [kp] : [kp, owner]);
  return kp.publicKey;
}
const bps4 = (num: bigint, den: bigint) => (Number((num * 100_000_000n) / (den === 0n ? 1n : den)) / 10_000).toFixed(4);

// ============================================================ funding: every crank decomposed; long vs short
async function funding() {
  say(`\n[funding] cap and adapter step per market; ${process.env.CRANKS ?? "12"} real Pyth cranks each`);
  const rev = (await detectV2Rev(conn, "oracle_adapter", ADP, mani)).rev;
  for (const s of SYMS) {
    const M = new PublicKey(mani.markets[s].market), L = new PublicKey(mani.prizes[`${s.toLowerCase()}Long`]), S = new PublicKey(mani.prizes[`${s.toLowerCase()}Short`]);
    const a = parseAdapterConfig((await acct(conn, new PublicKey(mani.markets[s].adapterCfg)))!), init = BigInt(mani.markets[s].initPrice);
    const settle = async () => { await cranker(s).crank(); await send([refreshLeg(P, { dex: DEX, market: M, portfolio: S }), refreshLeg(P, { dex: DEX, market: M, portfolio: L })]).catch(async () => { await send([refreshLeg(P, { dex: DEX, market: M, portfolio: L }), refreshLeg(P, { dex: DEX, market: M, portfolio: S })]); }); };
    await settle();
    const eq = async (k: PublicKey) => { const p = await pflOf(k); return p.capital + p.totalLockedMm + p.legs.reduce((x, l) => x + l.posPnl, 0n); };
    const m00 = await market(M), eL0 = await eq(L), eS0 = await eq(S), f00 = oracleFundingNetE6(m00, init)!;
    const qty = (await pflOf(L)).legs.find((l) => l.market.equals(M))!.rawBasis;
    const rows: any[] = (st[`funding.${s}`] = []);
    let sumAbs = 0n, capSum = 0n, idleCap = 0n, n = 0, exact = 0, withF = 0, idle = 0;
    for (let i = 0; n < Number(process.env.CRANKS ?? "12") && i < 60; i++) {
      const m0 = await market(M);
      try { await cranker(s).crank(); } catch (e) { say(`  ${s} crank failed: ${String((e as Error).message).slice(0, 160)}`); ck.ok(false, `${s}: a crank failed`); await sleep(3000); continue; }
      const m1 = await market(M);
      const dMark = m1.markPrice - m0.markPrice, dKL = m1.kLong - m0.kLong, dKS = m1.kShort - m0.kShort;
      // the funding as the program applied it: what K moved beyond the price
      const fSigned = dKL / KS - dMark;                                   // > 0: the longs received it
      const pred = adapterCrankStep({ mark: m0.markPrice, feedPrice: m1.markPrice, maxMoveBps: m0.maxMoveBps, landingSlot: m1.lastOracleSlot, lastOracleSlot: m0.lastOracleSlot, isEmpty: false, rev, fundingCfg: m0.fundingCfg, fundBps: a.fundingBpsPerStep });
      const predSigned = pred.fundSign === 1 ? pred.fundE6 : -pred.fundE6;
      const cap = oracleFundingCapE6(m0, m1.markPrice, m1.lastOracleSlot);
      const ok = dKL === -dKS && dKL % KS === 0n && fSigned === predSigned && (fSigned < 0n ? -fSigned : fSigned) <= cap;
      n++; if (ok) exact++; if (fSigned !== 0n) withF++;
      sumAbs += fSigned < 0n ? -fSigned : fSigned; if (dMark !== 0n) capSum += cap; else { idle++; idleCap += cap; }
      rows.push({ slot: m1.lastOracleSlot, dt: m1.lastOracleSlot - m0.lastOracleSlot, mark0: m0.markPrice, dMark, dKLong: dKL, fundE6: fSigned, predicted: predSigned, coreCapE6: cap, ok }); save();
      say(`  ${s} crank ${n}: dt ${m1.lastOracleSlot - m0.lastOracleSlot} slots, mark ${m0.markPrice} ${dMark >= 0n ? "+" : ""}${dMark}; K long ${dKL >= 0n ? "+" : ""}${dKL} = (${dMark} price ${fSigned >= 0n ? "+" : ""}${fSigned} funding) x ${KS}; funding ${fSigned === 0n ? "0" : `${fSigned > 0n ? "shorts -> longs" : "longs -> shorts"} ${bps4(fSigned < 0n ? -fSigned : fSigned, m0.markPrice)} bps`} == kernel ${predSigned} (core cap ${cap}): ${ok}`);
      await sleep(Number(process.env.CRANK_GAP_MS ?? "6000"));
    }
    await settle();
    const m11 = await market(M), eL1 = await eq(L), eS1 = await eq(S), f11 = oracleFundingNetE6(m11, init)!;
    const dPrice = m11.markPrice - m00.markPrice, dF = f11 - f00;
    const wantL = (qty * (dPrice + dF)) / POS_SCALE, gotL = eL1 - eL0, gotS = eS1 - eS0;
    ck.ok(n > 0 && exact === n, `${s}: ${n} cranks landed, ${withF} carried funding; every K change == price move + funding with the funding == the client kernel and <= the core cap (${exact} of ${n})`);
    ck.ok(sumAbs === capSum, `${s}: every crank that MOVED the mark paid exactly the core's cap for it (sum |funding| ${sumAbs} == sum of those caps ${capSum} atoms per unit): with fundingBpsPerStep ${a.fundingBpsPerStep} the rate term binds. ${idle} crank(s) found feed == mark: no funding, and the ${idleCap} atoms per unit the cap would have allowed for their intervals are gone (every crank restarts the clock)`);
    const off = (x: bigint, y: bigint) => (x > y ? x - y : y - x);
    ck.ok(off(gotL, wantL) <= 2n && off(gotL, -gotS) <= 2n, `${s}: prize pair of ${qty} units over ${m11.lastOracleSlot - m00.lastOracleSlot} slots — mark ${dPrice >= 0n ? "+" : ""}${dPrice}, net funding ${dF >= 0n ? "+" : ""}${dF} atoms per unit (${dF >= 0n ? "to the longs" : "to the shorts"}); long equity ${gotL >= 0n ? "+" : "-"}$${U(gotL < 0n ? -gotL : gotL)}, short ${gotS >= 0n ? "+" : "-"}$${U(gotS < 0n ? -gotS : gotS)}; of that the FUNDING moved $${U(off((qty * dF) / POS_SCALE, 0n))} ${dF >= 0n ? "short -> long" : "long -> short"} (predicted long change $${U(off(wantL, 0n))}; zero-sum within 2 atoms)`);
    const capWindow = (m00.markPrice * BigInt(m00.funding!.maxFund8hBps) * 100n * (m11.lastOracleSlot - m00.lastOracleSlot)) / 72_000_000_000n;
    ck.ok(off(dF, 0n) <= capWindow + BigInt(n + 2), `${s}: |net funding| ${off(dF, 0n)} <= the cap for the window ${capWindow} atoms per unit (${m00.funding!.maxFund8hBps} bps / 8 h x ${m11.lastOracleSlot - m00.lastOracleSlot} slots) = ${bps4(off(dF, 0n), m00.markPrice)} of ${bps4(capWindow, m00.markPrice)} bps`);
    st[`funding.${s}.summary`] = { qty, slots: m11.lastOracleSlot - m00.lastOracleSlot, dMark: dPrice, netFundingE6: dF, longEquityChange: gotL, shortEquityChange: gotS, fundingUsd: (qty * dF) / POS_SCALE, capWindowE6: capWindow }; save();
    await conserve(`${s} funding cranks`);
  }
}

// ============================================================ steer: crank only while the feed is above the mark
async function steer() {
  const s = "ETH", M = new PublicKey(mani.markets[s].market), init = BigInt(mani.markets[s].initPrice), FEED = new PublicKey(mani.pythOracle.markets[s].priceFeedAccount);
  const secs = Number(process.env.STEER_SEC ?? "150"), forLongs = (process.env.STEER_SIDE ?? "long") !== "short";
  say(`\n[steer] ${s}: for ${secs} s a crank is sent ONLY while the Pyth price is ${forLongs ? "above" : "below"} the mark (what a holder of the ${forLongs ? "long" : "short"} side would do); nobody else cranks this market meanwhile`);
  const cr = cranker(s);
  await cr.crank();
  const m0 = await market(M), f0 = oracleFundingNetE6(m0, init)!, t0 = Date.now();
  let sent = 0, wrongSide = 0, noPrice = 0;
  while (Date.now() - t0 < secs * 1000) {
    const m = await market(M), px = (await cr.read())?.priceE6 ?? null;
    if (px === null) noPrice++;
    else if (forLongs ? px > m.markPrice : px < m.markPrice) { try { await cr.crank(); sent++; } catch { /* a race: try again */ } } else wrongSide++;
    await sleep(1500);
  }
  const m1 = await market(M), f1 = oracleFundingNetE6(m1, init)!, slots = m1.lastOracleSlot - m0.lastOracleSlot, now = BigInt(await conn.getSlot("confirmed"));
  const capOf = (n: bigint) => (m0.markPrice * BigInt(m0.funding!.maxFund8hBps) * 100n * n) / 72_000_000_000n;
  const cap = capOf(slots), got = forLongs ? f1 - f0 : f0 - f1;
  const onFeed = parsePriceUpdateV2((await acct(conn, FEED))!).priceE6;
  ck.ok(sent > 0 && got >= 0n, `${s}: ${sent} cranks sent, ${wrongSide} polls skipped with the feed on the other side of the mark, ${noPrice} without a price; up to its last crank (${slots} slots) the ${forLongs ? "LONGS" : "SHORTS"} received ${got} atoms per unit of the ${cap} the cap allows = ${cap > 0n ? (Number((got * 10_000n) / cap) / 100).toFixed(1) : "?"}% of the cap rate, and NOTHING went the other way (${bps4(got < 0n ? -got : got, m0.markPrice)} bps of the mark; mark ${m0.markPrice} -> ${m1.markPrice}, feed now ${onFeed}). The ${now - m1.lastOracleSlot} slots since are still unclaimed: the next crank decides who gets them`);
  st.steer = { symbol: s, side: forLongs ? "long" : "short", seconds: secs, cranks: sent, wrongSide, noPrice, slots, netToSideE6: got, capE6: cap, share: cap > 0n ? Number((got * 10_000n) / cap) / 10_000 : null, unclaimedSlots: now - m1.lastOracleSlot }; save();
  await conserve("the one-sided cranks");
}

// ============================================================ pin: #30
async function pin() {
  const rev = (await detectV2Rev(conn, "oracle_amm_matcher", AMM, mani)).rev, pinned = V2_REV_CAPS[rev].ammLpPin;
  const CTX = new PublicKey(mani.ammVault.ctx), LP = new PublicKey(mani.prizes.ammLp), ctx = parseOracleAmmCtx((await acct(conn, CTX))!);
  say(`\n[pin] matcher ${AMM.toBase58()} = ${rev}; ctx ${CTX.toBase58()} LP pin @80 = ${ctx.lpPfl?.toBase58() ?? "ZERO"}; our LP ${LP.toBase58()}`);
  ck.ok(pinned ? ctx.lpPfl?.equals(LP) === true : ctx.lpPfl === null, pinned ? "the ctx is pinned to our LP portfolio" : "06b4f17 ctx: no pin");
  const s = "BTC", M = new PublicKey(mani.markets[s].market), m = await market(M), slot = ctx.slots.find((x) => x.marketId === m.marketId)!;
  // the hijacker: its own portfolio (its own capital), bound to OUR ctx with Op 22 — nothing in the core stops that
  st.pin ??= {};
  if (!st.pin.hijacker) { st.pin.hijacker = (await newPortfolio(50_000_000n)).toBase58(); save(); }
  if (!st.pin.taker) { st.pin.taker = (await newPortfolio(50_000_000n)).toBase58(); save(); }
  const H = new PublicKey(st.pin.hijacker), T = new PublicKey(st.pin.taker);
  if (!(await pflOf(H)).matcherCtx.equals(CTX)) await send([setPortfolioMatcher(P, { portfolio: H, owner: O, matcherCtx: CTX })]);
  ck.ok((await pflOf(H)).matcherCtx.equals(CTX), `a foreign portfolio ${H.toBase58()} bound itself to our ctx (SetPortfolioMatcher, Op 22: accepted by the core on every revision)`);
  await cranker(s).crank();
  const leg = { market: M, mode: TRADE_MODE.NETTED, takerIsLong: true, maxQty: slot.maxFillQty / 4n };
  const hij = await simulate(conn, O, await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: T, taker: O, lpPortfolio: H, matcherProgram: AMM, matcherCtx: CTX, leg: leg as any }));
  ck.ok(pinned ? hij.code === 605 : hij.ok, `TradeWithMatcher against the FOREIGN portfolio through our ctx simulates ${hij.name}${pinned ? " (605 badPortfolio: the ctx quotes for its pinned LP only)" : " — ACCEPTED on 06b4f17: the foreign portfolio is quoted with our ctx's parameters and moves its adaptive state (upstream #30)"}`);
  const mine = await simulate(conn, O, await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: T, taker: O, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: leg as any }));
  ck.ok(mine.ok, `the same fill against OUR LP portfolio simulates ${mine.name} (${mine.cu} CU)`);
  // a direct OracleAmmQuote (matcher op 2)
  const offer = { marketId: m.marketId, maxQty: 1_000n, markPrice: m.markPrice, maxMoveBps: matcherBandBps("v2", m), mode: TRADE_MODE.OPEN, takerIsLong: true, isRamping: 0 } as any;
  const dq = async (lp: PublicKey) => simulate(conn, O, [refreshLeg(P, { dex: DEX, market: M, portfolio: T }).programId.equals(P) ? oracleAmmQuoteIx(AMM, { ctx: CTX, feed: slot.feedAccount, lpPortfolio: lp, offer, seq: ctx.seq + 1n }) : (null as any)]);
  const dH = await dq(H), dL = await dq(LP);
  ck.ok(pinned ? dH.code === 605 && dL.ok : dH.ok && dL.ok, `direct OracleAmmQuote: for the foreign portfolio ${dH.name}, for our LP ${dL.name}`);
  // InitOracleAmm with a zero LP key
  if (pinned) {
    const kp = Keypair.generate(), e = mani.markets[s];
    const params = { baseSpreadBps: ctx.baseSpreadBps, reduceSpreadBps: ctx.reduceSpreadBps, maxSkewBps: ctx.maxSkewBps, impactBps: ctx.impactBps, confMultBps: ctx.confMultBps, maxUtilBps: ctx.maxUtilBps, crossBetaBps: Number(ctx.crossBetaBps), toxicFlowMaxBps: Number(ctx.toxicFlowMaxBps), basisSurchargeBps: Number(ctx.basisSurchargeBps), quadImpactBps: Number(ctx.quadImpactBps), volMultBps: Number(ctx.volMultBps), ewmaDecaySlots: Number(ctx.ewmaDecaySlots) };
    const mk = (lp: PublicKey) => [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: 13_000_000, space: V2.sizes.oracleAmmCtx, programId: AMM }),
      oracleAmmInit(AMM, { ctx: kp.publicKey, owner: O, percolator: P, lpPortfolio: lp, ...params, paused: false, markets: [{ marketId: m.marketId, feed: slot.feedAccount, feedType: FEED_TYPE.PYTH_V2, feedId: slot.feedId, corrGroup: 1, market: M, adapterCfg: new PublicKey(e.adapterCfg), maxInvQty: slot.maxInvQty, maxFillQty: slot.maxFillQty, maxFeedAge: slot.maxFeedAge, maxConfBps: slot.maxConfBps }] })];
    const z = await simulate(conn, O, mk(PublicKey.default)), g = await simulate(conn, O, mk(H));
    ck.ok(z.code === 103 && g.ok, `InitOracleAmm with a ZERO LP key simulates ${z.name} (103), with a real key ${g.name}`);
  }
  // a real fill + mode-1 close through the pinned ctx by a third portfolio
  if (!st.pin.fill) {
    const sig = await send(await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: T, taker: O, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: leg as any }));
    const lpLeg = (await pflOf(LP)).legs.find((l) => l.marketId === m.marketId);
    ck.ok(!!lpLeg && lpLeg.rawBasis > 0n, `REAL fill: a third portfolio bought ${leg.maxQty} ${s} units from the AMM (${sig.slice(0, 16)}…); LP leg ${lpLeg?.sideName} ${lpLeg?.rawBasis}`);
    await conserve("the AMM open");
    await cranker(s).crank();
    const sig2 = await send(await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: T, taker: O, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: M, mode: TRADE_MODE.CLOSE, takerIsLong: true, maxQty: leg.maxQty, limitPrice: 1n } as any }));
    const lp2 = (await pflOf(LP)).legs.find((l) => l.marketId === m.marketId && l.rawBasis > 0n);
    ck.ok(!lp2, `REAL mode-1 close of it (${sig2.slice(0, 16)}…): the AMM is flat on ${s} again`);
    st.pin.fill = { open: sig, close: sig2 }; save();
    await conserve("the AMM close");
  }
  st.pin.result = { rev, hijackTrade: hij.name, hijackQuote: dH.name, ownQuote: dL.name }; save();
}

// ============================================================ op13: #25.2
const OP: MarketParamsV2 = { initPrice: 100_000_000n, imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n, maxOi: 1_000_000_000_000n, maxStaleness: 9000n, minMm: 1_000_000n, rewardRecipient: O };
async function newMarket(params: MarketParamsV2): Promise<PublicKey> {
  const mKp = Keypair.generate();
  await send([SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mKp.publicKey, lamports: await rentOf(V2.sizes.market), space: V2.sizes.market, programId: P }), createMarketV2(P, { dex: DEX, market: mKp.publicKey, mint: MINT, oracleAuth: O, params })], [mKp]);
  return mKp.publicKey;
}
/** walk an operator-oracle mark to `target` in clamped steps (1% per update, sent >= 2 slots apart) */
async function walk(M: PublicKey, target: bigint) {
  for (let i = 0; i < 80; i++) {
    const m = await market(M);
    if (m.markPrice === target) return;
    const slot = BigInt(await conn.getSlot("confirmed"));
    if (slot <= m.lastOracleSlot + 1n) { await sleep(500); continue; }
    const step = (m.markPrice * m.maxMoveBps) / 10_000n, d = target > m.markPrice ? target - m.markPrice : m.markPrice - target, mv = d < step ? d : step;
    try { await send([updateOracle(P, { market: M, oracleAuth: O, price: target > m.markPrice ? m.markPrice + mv : m.markPrice - mv })]); } catch { await sleep(600); }
  }
  throw new Error("walk: the mark did not reach the target");
}
async function op13() {
  const rev = (await detectV2Rev(conn, "percolator", P, mani)).rev, fresh = V2_REV_CAPS[rev].op13Fresh;
  say(`\n[op13] core ${P.toBase58()} = ${rev}: a bankrupt wind-down close of a two-leg portfolio`);
  const d = (st.op13 ??= {});
  if (!d.X) { d.X = (await newMarket({ ...OP, maxStaleness: 40n, bufferAuth: O })).toBase58(); save(); }
  if (!d.Y) { d.Y = (await newMarket(OP)).toBase58(); save(); }
  const X = new PublicKey(d.X), Y = new PublicKey(d.Y);
  if (!d.buffer) { await send([depositBuffer(P, V, { market: X, depositor: O, sourceToken: fTok, amount: 10_000_000n })]); d.buffer = true; save(); }
  if (!d.victim) { d.victim = (await newPortfolio(12_000_000n)).toBase58(); save(); }
  if (!d.counter) { d.counter = (await newPortfolio(300_000_000n)).toBase58(); save(); }
  const VIC = new PublicKey(d.victim), CP = new PublicKey(d.counter);
  if (!d.opened) {
    await send([updateOracle(P, { market: X, oracleAuth: O, price: OP.initPrice }), updateOracle(P, { market: Y, oracleAuth: O, price: OP.initPrice })]);
    await send((await withLegRefresh(conn, [trade(P, { dex: DEX, market: X, longPortfolio: VIC, longOwner: O, shortPortfolio: CP, shortOwner: O, mode: TRADE_MODE.OPEN as any, qty: 1_000_000n })], { percolator: P })).instructions);
    await send([updateOracle(P, { market: Y, oracleAuth: O, price: OP.initPrice }), ...(await withLegRefresh(conn, [trade(P, { dex: DEX, market: Y, longPortfolio: VIC, longOwner: O, shortPortfolio: CP, shortOwner: O, mode: TRADE_MODE.OPEN as any, qty: 100_000n })], { percolator: P })).instructions]);
    d.opened = true; save();
    await conserve("opening X (1.0 unit, $100) and Y (0.1 unit, $10): the victim long both, $12 of collateral");
  }
  if (!d.driven) {
    await walk(Y, 104_000_000n);          // the victim's Y leg: +$0.40, unsettled
    await walk(X, 84_000_000n);           // its X leg: -$16.00 against $12 of collateral — bankrupt on X
    d.driven = true; save();
    await conserve("the price walk (Y +4%, X -16%; nothing refreshed, nothing liquidated)");
  }
  let mx = await market(X);
  if (mx.status === STATUS.ACTIVE) {
    for (;;) { const slot = BigInt(await conn.getSlot("confirmed")); if (slot > mx.lastOracleSlot + mx.maxStaleness) break; await sleep(2000); }
    await send([startWindDown(P, { market: X }, "v2")]);
    mx = await market(X);
  }
  ck.ok(mx.status === STATUS.WINDDOWN, `X ${X.toBase58()} is in WINDDOWN (stale oracle, StartWindDown by anyone), mark frozen at $${U(mx.markPrice)}, buffer $${U(mx.buffer ?? 0n)}; Y ${Y.toBase58()} ACTIVE at $${U((await market(Y)).markPrice)}`);
  const v0 = await pflOf(VIC), lx = v0.legs.find((l) => l.market.equals(X) && l.rawBasis > 0n), ly = v0.legs.find((l) => l.market.equals(Y) && l.rawBasis > 0n);
  if (lx && ly) {
    const loss = (lx.rawBasis * (lx.entryK - mx.kLong)) / (POS_SCALE * KS), my = await market(Y), gain = (ly.rawBasis * (my.kLong - ly.entryK)) / (POS_SCALE * KS);
    say(`  victim ${VIC.toBase58()}: capital $${U(v0.capital)} + locked $${U(v0.totalLockedMm)}; X leg LONG ${lx.rawBasis} unsettled -$${U(loss)} (cannot pay: bankrupt), Y leg LONG ${ly.rawBasis} unsettled +$${U(gain)}, last refreshed at slot ${ly.lastRefreshSlot}`);
    const shortForm = await simulate(conn, O, [clearDeadLeg(P, { dex: DEX, market: X, portfolio: VIC })]);
    ck.ok(fresh ? shortForm.code === 122 : shortForm.ok, `Op 13 SHORT form (dex, market, portfolio) on the bankrupt X leg simulates ${shortForm.name}${fresh ? " — 122 stalePortfolioLeg: the Y leg was not refreshed in this slot" : " — ACCEPTED on 06b4f17: the X loss is written off while the Y gain stays unsettled"}`);
    const noTrail = await simulate(conn, O, [refreshLeg(P, { dex: DEX, market: Y, portfolio: CP }), refreshLeg(P, { dex: DEX, market: Y, portfolio: VIC }), clearDeadLeg(P, { dex: DEX, market: X, portfolio: VIC })]);
    ck.ok(fresh ? noTrail.code === 122 : noTrail.ok, `Y leg refreshed in the same transaction but Y NOT among the trailing accounts: ${noTrail.name}${fresh ? " (122: the leg's market must be passed)" : ""}`);
    const longForm = await simulate(conn, O, [refreshLeg(P, { dex: DEX, market: Y, portfolio: CP }), refreshLeg(P, { dex: DEX, market: Y, portfolio: VIC }), clearDeadLeg(P, { dex: DEX, market: X, portfolio: VIC, otherMarkets: [Y] })]);
    ck.ok(longForm.ok, `LONG form (RefreshLeg of the Y leg, then Op 13 with Y trailing) simulates ${longForm.name} (${longForm.cu} CU)`);
    const solvent = await simulate(conn, O, [clearDeadLeg(P, { dex: DEX, market: X, portfolio: CP })]);
    ck.ok(solvent.ok, `Op 13 SHORT form on the SOLVENT counter-leg (a winner, with its own Y leg unrefreshed) simulates ${solvent.name}: the freshness rule applies to a close with a shortfall only`);
    d.sims = { rev, shortForm: shortForm.name, refreshedButNotTrailing: noTrail.name, longForm: longForm.name, solventShortForm: solvent.name }; save();
    // the liquidator's manifest: this deployment with X / Y as its markets
    const lm = { ...mani, markets: { XW: { market: X.toBase58() }, YW: { market: Y.toBase58() } }, market: X.toBase58() };
    delete (lm as any).ammVault; delete (lm as any).pythOracle;
    fs.writeFileSync(`${OUT_DIR}/op13-liquidator.json`, JSON.stringify(lm, null, 1) + "\n");
    say(`  liquidator manifest written: ${OUT_DIR}/op13-liquidator.json — now run the production keeper on it (--live --once, WINDDOWN_CLOSE=on), then this section again`);
    d.before = { victimCapital: v0.capital, buffer: mx.buffer ?? 0n, xLoss: loss, yGain: gain }; save();
  } else {
    // read-back after the keeper ran
    const v1 = await pflOf(VIC), c1 = await pflOf(CP), my = await market(Y);
    ck.ok(!v1.legs.some((l) => l.market.equals(X) && l.rawBasis > 0n) && !c1.legs.some((l) => l.market.equals(X) && l.rawBasis > 0n), `read-back: both X legs are closed; X status ${mx.statusName}, oi ${mx.oiLong}/${mx.oiShort}, buffer $${U(mx.buffer ?? 0n)} (was $${U(BigInt(d.before?.buffer ?? 0))}), cumBadDebtPaid $${U(mx.cumBadDebtPaid ?? 0n)}`);
    const bad = BigInt(d.before?.xLoss ?? 0) - BigInt(d.before?.yGain ?? 0) - BigInt(d.before?.victimCapital ?? 0);
    say(`  victim now: capital $${U(v1.capital)} + locked $${U(v1.totalLockedMm)}, legs ${v1.legs.filter((l) => l.rawBasis > 0n).map((l) => `${l.market.equals(Y) ? "Y" : "X"} ${l.sideName} ${l.rawBasis}`).join(", ") || "none"}; Y oi ${my.oiLong}/${my.oiShort}. Expected bad debt with the Y gain settled FIRST: X loss $${U(BigInt(d.before?.xLoss ?? 0))} - Y gain $${U(BigInt(d.before?.yGain ?? 0))} - collateral $${U(BigInt(d.before?.victimCapital ?? 0) )} ~ $${U(bad > 0n ? bad : 0n)} (less the Y leg's margin release)`);
    d.after = { xStatus: mx.statusName, buffer: mx.buffer ?? 0n, cumBadDebtPaid: mx.cumBadDebtPaid ?? 0n, victimCapital: v1.capital }; save();
  }
  await conserve("the op13 section");
}

(async () => {
  await assertDevnet(conn);
  say(`08abab6 probes on ${MANI_PATH} (manifest commit ${mani.commit}) — program ${P.toBase58()}`);
  if (!only || only === "pin") await pin();
  if (!only || only === "funding") await funding();
  if (only === "steer") await steer();
  if (!only || only === "op13") await op13();
  say(`\nPROBES${only ? ` (${only})` : ""}: ${ck.pass} ok, ${ck.fails.length} failed`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1200)); process.exit(1); });
