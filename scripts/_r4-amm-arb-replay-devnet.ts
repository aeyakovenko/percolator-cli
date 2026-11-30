/** DEVNET ONLY: latency-ARBITRAGE REPLAY against the OracleAmm vault with the REAL keeper in the loop.
 *
 *  A recording of real ticks (scripts/_r4-amm-tick-record.ts) is replayed in real time by two processes that share
 *  REPLAY_T0 (scripts/_r4-replay-lib.ts):
 *    - the keeper under test (scripts/_lean-quote-keeper.ts --tick-file ...) sees the Pyth STREAM ticks and the exchange
 *      REST readings exactly as late as they were recorded, and writes the feed / mark with its real code and real
 *      transaction latency;
 *    - THIS script is the informed taker: it sees the Coinbase WEBSOCKET mid (plus the injected fat-tail jumps the
 *      instant they happen), reads the vault's state at `processed` every ARB_POLL_MS, prices both sides with the client
 *      replica of the on-chain quote, and takes a max-size fill whenever
 *            (truth - ask) or (bid - truth)  >  taker trade fee + MIN_PROFIT_BPS        (it exits elsewhere at truth).
 *  Scored per fill against the truth at the moment the fill LANDED and 5 s later:
 *     LP gross   = (exec - truth) x qty for a taker buy, (truth - exec) x qty for a taker sell
 *     LP net     = LP gross - the trade fee the LP pays on a fill that increases its inventory
 *  and for the whole run: the LP's on-chain value change after the mark is brought to the final truth (inventory valued
 *  at truth = the LP could hedge elsewhere), plus how long the taker found nothing to do.
 *  phases:  setup    raise the per-market caps x CAP_MULT (UpdateOracleAmm with the slot form, spread params re-sent
 *                    unchanged) and top the LP up to LP_TARGET_USD (the scaled-up mainnet vault), fund the taker
 *           flatten  bring the LP's inventory on SYMBOL back to 0 (not scored)
 *           run      the replay (DURATION_SEC)
 *  Env via scripts/lean-r4-eth-devnet-run.sh; SYMBOL (BTC), TICK_FILE, REPLAY_T0 / REPLAY_FROM_MS / REPLAY_JUMPS,
 *  DURATION_SEC (480), MIN_PROFIT_BPS (0.5), ARB_POLL_MS (150), CAP_MULT (10), LP_TARGET_USD (841), TAG. */
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddress } from "@solana/spl-token";
import * as fs from "fs";
import {
  GENESIS, PORTFOLIO_SIZE, TRADE_MODE, POS_SCALE, initPortfolio, depositCollateral, customFeedWrite, updateOracle, refreshLeg, realizeFlatLegs, oracleAmmTradeFresh, oracleAmmUpdate,
  parseOracleAmmCtx, parsePortfolio, parseMarket, oracleAmmQuote, oracleAmmSlotFor, oracleAmmMinHalfSpreadBps, readOracleFeed, openLegs, type VaultAccounts, type OracleAmmParams,
} from "../src/lean/index.js";
import { HOME, U, mask, loadKp, makeConn, sendTx, newAccountIx, acct, waitFor, readManifest, deriveDexVault, legOf, pflValue, sleep, conservation } from "./_r4-eth-lib.js";
import { Replay } from "./_r4-replay-lib.js";

const phase = process.argv[2];
const OUT = process.env.OUT_DIR!;
const conn = makeConn(process.env.SOLANA_RPC_URL!);
const m = readManifest(process.env.LEAN_MANIFEST!);
const funder = loadKp(`${HOME}/.config/solana/id.json`), oracle = loadKp(process.env.ORACLE_KEYPAIR!);
const SYM = process.env.SYMBOL ?? "BTC";
const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex), MINT = new PublicKey(m.usdc);
const CTX = new PublicKey(m.ammVault.ctx), AMM = new PublicKey(m.ammVault.matcherProgram), LP = new PublicKey(m.ammVault.lpPortfolio), FEEDP = new PublicKey(m.feedProgram);
const MKT = new PublicKey(m.markets[SYM].market), FEED = new PublicKey(m.markets[SYM].ammFeed.account), ID = BigInt(m.markets[SYM].marketId);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const send = (ixs: any[], s: Keypair[] = []) => sendTx(conn, funder, ixs, s);
const sgn = (x: number) => `${x >= 0 ? "+" : "-"}$${Math.abs(x).toFixed(6)}`;

async function landedSlot(sig: string) { for (let i = 0; i < 40; i++) { const st = (await conn.getSignatureStatuses([sig])).value[0]; if (st?.slot) return BigInt(st.slot); await sleep(250); } return 0n; }
async function read(commitment: "processed" | "confirmed" = "confirmed") {
  const r = await conn.getMultipleAccountsInfoAndContext([CTX, LP, MKT, FEED], commitment);
  const ctx = parseOracleAmmCtx(Buffer.from(r.value[0]!.data)), lp = parsePortfolio(Buffer.from(r.value[1]!.data)), mk = parseMarket(Buffer.from(r.value[2]!.data));
  const slot = oracleAmmSlotFor(ctx, mk.marketId)!;
  const fb = Buffer.from(r.value[3]!.data), at = BigInt(r.context.slot);
  let feed: ReturnType<typeof readOracleFeed> | null = null;
  try { feed = readOracleFeed(slot.feedType, fb, slot.maxFeedAge, { slot: at }); } catch { feed = null; }
  return { ctx, lp, mk, slot, feed, at };
}
async function lpValue(): Promise<bigint> {
  for (let i = 0; i < 6; i++) {
    const p = parsePortfolio((await acct(conn, LP))!);
    const ixs = [...openLegs(p).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: LP })), ...(await realizeFlatLegs(conn, LP, { percolator: P }))];
    if (!ixs.length) return pflValue(p);
    const at = await landedSlot(await send(ixs));
    for (let k = 0; k < 20; k++) { const r = await conn.getAccountInfoAndContext(LP, "confirmed"); if (BigInt(r.context.slot) >= at) { const q = parsePortfolio(Buffer.from(r.value!.data)); if ((await realizeFlatLegs(conn, LP, { percolator: P })).length === 0) return pflValue(q); break; } await sleep(300); }
  }
  return pflValue(parsePortfolio((await acct(conn, LP))!));
}
async function taker(depositUsd: bigint) {
  const path = `${OUT}/arbr-taker-keypair.json`, pp = `${OUT}/arbr-taker-portfolio.txt`;
  if (!fs.existsSync(path)) fs.writeFileSync(path, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  const kp = loadKp(path), O = funder.publicKey, fTok = await getAssociatedTokenAddress(MINT, O);
  if (!fs.existsSync(pp)) {
    const a = await newAccountIx(conn, O, PORTFOLIO_SIZE, P);
    fs.writeFileSync(pp, a.kp.publicKey.toBase58());
    await send([a.ix, initPortfolio(P, { dex: DEX, portfolio: a.kp.publicKey, owner: kp.publicKey }), depositCollateral(P, V, { portfolio: a.kp.publicKey, depositor: O, sourceToken: fTok, amount: depositUsd * POS_SCALE })], [a.kp, kp]);
    await waitFor(conn, a.kp.publicKey, (b) => parsePortfolio(b).capital > 0n, "arb taker");
  }
  return { kp, TP: new PublicKey(fs.readFileSync(pp, "utf8").trim()) };
}
let lastSig = "";
async function trade(t: { kp: Keypair; TP: PublicKey }, buy: boolean, qty: bigint): Promise<bigint> {
  const ixs = await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: t.TP, taker: t.kp.publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MKT, mode: TRADE_MODE.NETTED, takerIsLong: buy, maxQty: qty } });
  lastSig = await send(ixs, [t.kp]);
  return landedSlot(lastSig);
}
/** the fill as the core logged it (trade event: tag 2, (marketId << 8 | mode), qty, execPrice, mark) — the ctx's quote slot
 *  cannot be used: the keeper's vol-booking quotes overwrite it */
async function fillOf(sig: string): Promise<{ qty: bigint; exec: bigint } | null> {
  for (let i = 0; i < 12; i++) {
    const tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
    for (const l of tx?.meta?.logMessages ?? []) {
      const mm = /^Program log: 0x2, (0x[0-9a-f]+), (0x[0-9a-f]+), (0x[0-9a-f]+), (0x[0-9a-f]+)$/.exec(l);
      if (mm && BigInt(mm[1]) >> 8n === ID) return { qty: BigInt(mm[2]), exec: BigInt(mm[3]) };
    }
    if (tx) return null;
    await sleep(400);
  }
  return null;
}
async function setFresh(px: bigint, withMark: boolean) {
  const slot = BigInt(await conn.getSlot("confirmed"));
  const ixs = [...(withMark ? [updateOracle(P, { market: MKT, oracleAuth: oracle.publicKey, price: px })] : []), customFeedWrite(FEEDP, { feed: FEED, authority: oracle.publicKey, price: px, publishSlot: slot })];
  await landedSlot(await send(ixs, [oracle]));
}
async function flatten(t: { kp: Keypair; TP: PublicKey }) {
  for (let i = 0; i < 80; i++) {
    const s = await read();
    const inv = legOf(s.lp, ID);
    if (inv === 0n) return;
    if (!s.feed) await setFresh(s.mk.markPrice, false);
    const q = inv < 0n ? -inv : inv;
    // the LP is long -> a taker BUY reduces it; the LP is short -> a taker SELL
    try { await trade(t, inv > 0n, q < s.slot.maxFillQty ? q : s.slot.maxFillQty); } catch (e) { console.log(`  flatten retry: ${mask(String((e as Error)?.message ?? e)).slice(0, 120)}`); await sleep(1500); }
    await sleep(600);
  }
  throw new Error("could not flatten the LP");
}

(async () => {
  if ((await conn.getGenesisHash()) !== GENESIS.devnet) throw new Error("refusing: not devnet");
  const c0 = parseOracleAmmCtx((await acct(conn, CTX))!);
  if (phase === "setup") {
    const mult = BigInt(process.env.CAP_MULT ?? "10"), target = BigInt(Math.round(Number(process.env.LP_TARGET_USD ?? "841") * 1e6));
    const params = { baseSpreadBps: c0.baseSpreadBps, reduceSpreadBps: c0.reduceSpreadBps, maxSkewBps: c0.maxSkewBps, impactBps: c0.impactBps, confMultBps: c0.confMultBps, maxUtilBps: c0.maxUtilBps, crossBetaBps: Number(c0.crossBetaBps),
      toxicFlowMaxBps: Number(c0.toxicFlowMaxBps), basisSurchargeBps: Number(c0.basisSurchargeBps), quadImpactBps: Number(c0.quadImpactBps), volMultBps: Number(c0.volMultBps), ewmaDecaySlots: Number(c0.ewmaDecaySlots), paused: c0.paused } as OracleAmmParams;
    const base = JSON.parse(fs.existsSync(`${OUT}/arbr-base-caps.json`) ? fs.readFileSync(`${OUT}/arbr-base-caps.json`, "utf8") : "null") ?? c0.slots.slice(0, c0.allowedCount).map((s) => ({ inv: s.maxInvQty.toString(), fill: s.maxFillQty.toString() }));
    fs.writeFileSync(`${OUT}/arbr-base-caps.json`, JSON.stringify(base));
    for (let i = 0; i < c0.allowedCount; i++) {
      const inv = BigInt(base[i].inv) * mult, fill = BigInt(base[i].fill) * mult;
      if (c0.slots[i].maxInvQty !== inv || c0.slots[i].maxFillQty !== fill) await send([oracleAmmUpdate(AMM, { ctx: CTX, owner: funder.publicKey, ...params, slot: { index: i, maxInvQty: inv, maxFillQty: fill } })]);
    }
    const v = await lpValue();
    if (v < target) { const fTok = await getAssociatedTokenAddress(MINT, funder.publicKey); await send([depositCollateral(P, V, { portfolio: LP, depositor: funder.publicKey, sourceToken: fTok, amount: target - v })]); }
    await taker(BigInt(process.env.TAKER_USD ?? "600"));
    await sleep(1500);
    const c1 = parseOracleAmmCtx((await acct(conn, CTX))!);
    console.log(`setup: caps x${mult} -> ${c1.slots.slice(0, c1.allowedCount).map((s) => `market ${s.marketId}: maxInv ${s.maxInvQty} maxFill ${s.maxFillQty}`).join("; ")}; spread params unchanged (base ${c1.baseSpreadBps} reduce ${c1.reduceSpreadBps} maxSkew ${c1.maxSkewBps} crossBeta ${c1.crossBetaBps}); LP value $${U(await lpValue())}`);
    return;
  }
  const t = await taker(BigInt(process.env.TAKER_USD ?? "600"));
  if (phase === "flatten") { await flatten(t); console.log(`flatten ${SYM}: LP inventory 0`); return; }
  if (phase !== "run") throw new Error("phase: setup | flatten | run");

  const replay = Replay.fromEnv(process.env.TICK_FILE!, SYM);
  const DUR = Number(process.env.DURATION_SEC ?? 480) * 1000, MINP = Number(process.env.MIN_PROFIT_BPS ?? 0.5), POLL = Number(process.env.ARB_POLL_MS ?? 150);
  const net = oracleAmmMinHalfSpreadBps(c0, { net: true });
  const feeBps = Number((await read()).mk.tradeFeeBps);
  console.log(`arb replay on ${SYM}: params base ${c0.baseSpreadBps} reduce ${c0.reduceSpreadBps} maxSkew ${c0.maxSkewBps} crossBeta ${c0.crossBetaBps} => LP net floor ${net} bps, trade fee ${feeBps} bps; ${DUR / 1000}s of the recording from ${new Date(replay.rec()).toISOString()}${replay.jumps.length ? `, jumps ${replay.jumps.map((j) => `${j.atSec}s:${j.bps}bps`).join(" ")}` : ""}; taker needs > fee + ${MINP} bps`);
  { const inv = legOf(parsePortfolio((await acct(conn, LP))!), ID); if (inv !== 0n) throw new Error(`LP holds ${inv} on ${SYM}: run the flatten phase first`); }
  const v0 = await lpValue();
  interface FillRec { atMs: number; buy: boolean; qty: bigint; exec: bigint; truthSend: number; truthLand: number; truth5: number | null; edge: bigint; parts: string; reducing: boolean; landMs: number; feedGapBps: number; markGapBps: number }
  const fills: FillRec[] = [];
  const hs = { n: 0, sumAsk: 0, sumBid: 0, sumFeedGap: 0, maxFeedGap: 0, noQuote: 0, over: [0, 0, 0, 0] as number[], sumVol: 0, sumMarkFeed: 0 };   // quoted half-spreads vs truth, sampled every poll
  let errors = 0;
  const tEnd = replay.t0Wall + DUR;
  while (Date.now() < replay.t0Wall) await sleep(50);
  while (Date.now() < tEnd && !replay.done()) {
    const loop0 = Date.now();
    try {
      const s = await read("processed");
      const truth = replay.truth();
      if (truth === null) { await sleep(POLL); continue; }
      if (!s.feed) { hs.noQuote++; await sleep(POLL); continue; }
      const tE6 = truth * 1e6;
      const q = (buy: boolean) => { try { return oracleAmmQuote(s.ctx, s.lp, { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: ID, maxQty: s.slot.maxFillQty, markPrice: s.mk.markPrice, maxMoveBps: s.mk.maxMoveBps, feed: s.feed!, slot: s.at + 1n }); } catch { return null; } };
      const ask = q(true), bid = q(false);
      const feedGap = (Math.abs(Number(s.feed.price) - tE6) / tE6) * 1e4, markGap = (Math.abs(Number(s.mk.markPrice) - tE6) / tE6) * 1e4;
      hs.n++; hs.sumFeedGap += feedGap; if (feedGap > hs.maxFeedGap) hs.maxFeedGap = feedGap;
      [2, 4, 6, 8].forEach((x, i) => { if (feedGap > x) hs.over[i]++; });
      if (ask) { hs.sumAsk += ((Number(ask.execPrice) - tE6) / tE6) * 1e4; hs.sumVol += Number(ask.parts.vol); }
      hs.sumMarkFeed += (Math.abs(Number(s.mk.markPrice) - Number(s.feed.price)) / tE6) * 1e4;
      if (bid) hs.sumBid += ((tE6 - Number(bid.execPrice)) / tE6) * 1e4;
      const pBuy = ask ? ((tE6 - Number(ask.execPrice)) / tE6) * 1e4 - feeBps : -Infinity;
      const pSell = bid ? ((Number(bid.execPrice) - tE6) / tE6) * 1e4 - feeBps : -Infinity;
      const best = pBuy >= pSell ? { buy: true, p: pBuy, quote: ask } : { buy: false, p: pSell, quote: bid };
      if (best.quote && best.p > MINP) {
        const sendMs = Date.now();
        const before = legOf(s.lp, ID);
        const at = await trade(t, best.buy, s.slot.maxFillQty);
        const landMs = Date.now();
        let post = await read("confirmed");
        for (let i = 0; i < 20 && (post.at < at || legOf(post.lp, ID) === before); i++) { await sleep(200); post = await read("confirmed"); }
        const lq = (await fillOf(lastSig)) ?? { qty: post.ctx.lastQuote.fillQty, exec: post.ctx.lastQuote.execPrice };
        const truthLand = replay.truth(landMs) ?? truth;
        const pred = oracleAmmQuote(s.ctx, s.lp, { mode: TRADE_MODE.NETTED, takerIsLong: best.buy, marketId: ID, maxQty: s.slot.maxFillQty, markPrice: s.mk.markPrice, maxMoveBps: s.mk.maxMoveBps, feed: s.feed, slot: at });
        const rec: FillRec = { atMs: sendMs, buy: best.buy, qty: lq.qty, exec: lq.exec, truthSend: truth, truthLand, truth5: null, edge: pred.edgeBps, reducing: pred.isReducing, landMs: landMs - sendMs, feedGapBps: feedGap, markGapBps: markGap,
          parts: Object.entries(pred.parts).filter(([, v]) => v > 0n).map(([n, v]) => `${n} ${v}`).join("+") || (pred.isReducing ? "reduce" : "0") };
        fills.push(rec);
        setTimeout(() => { rec.truth5 = replay.truth(); }, 5_000);
        console.log(`  FILL t+${((sendMs - replay.t0Wall) / 1000).toFixed(1)}s ${best.buy ? "BUY " : "SELL"} ${rec.qty} @ $${U(rec.exec)} truth $${truth.toFixed(2)} expected profit ${best.p.toFixed(1)} bps [${rec.parts}] feed gap ${feedGap.toFixed(1)} mark gap ${markGap.toFixed(1)} bps, landed +${rec.landMs} ms`);
      }
    } catch (e) { errors++; if (errors <= 5) console.log(`  note: ${mask(String((e as Error)?.message ?? e)).replace(/\s+/g, " ").slice(0, 140)}`); }
    const left = POLL - (Date.now() - loop0);
    if (left > 0) await sleep(left);
  }
  await sleep(5_500);
  // ---- score
  const finalTruth = replay.truth() ?? 0;
  const fE6 = BigInt(Math.round(finalTruth * 1e6));
  // bring the mark (stepwise: it is clamped per push) and the feed to the final truth, then value the LP there
  for (let i = 0; i < 12; i++) {
    const s = await read();
    if (s.mk.markPrice === fE6) break;
    const cap = (s.mk.markPrice * (s.mk.maxMoveBps / 2n - 1n)) / 10_000n;
    const d = fE6 > s.mk.markPrice ? fE6 - s.mk.markPrice : s.mk.markPrice - fE6;
    const step = d > cap ? cap : d;
    try { await setFresh(fE6 > s.mk.markPrice ? s.mk.markPrice + step : s.mk.markPrice - step, true); } catch { await sleep(800); }
    await sleep(900);
  }
  const v1 = await lpValue();
  const inv1 = legOf(parsePortfolio((await acct(conn, LP))!), ID);
  let gross = 0, grossLand = 0, gross5 = 0, lpFees = 0, notional = 0, arb = 0, missed = 0;
  for (const f of fills) {
    const qty = Number(f.qty) / Number(POS_SCALE), ex = Number(f.exec) / 1e6;
    const side = f.buy ? 1 : -1;                         // taker buy = LP sells
    // LIMIT-ORDER scoring: a fill whose price moved against the taker before it landed (the keeper's write won the race) would
    // not have executed for a taker using a limit at its break-even; it is counted as a miss, not as LP profit
    if ((side * (f.truthSend - ex)) / f.truthSend * 1e4 - feeBps < MINP) { missed++; continue; }
    notional += qty * ex;
    gross += side * (ex - f.truthSend) * qty; grossLand += side * (ex - f.truthLand) * qty; gross5 += side * (ex - (f.truth5 ?? f.truthLand)) * qty;
    if (!f.reducing) lpFees += (qty * ex * feeBps) / 1e4;
    arb += side * (f.truthSend - ex) * qty - (qty * ex * feeBps) / 1e4;
  }
  const bpsOf = (x: number) => (notional > 0 ? ((x / notional) * 1e4).toFixed(1) : "0.0");
  const mins = DUR / 60_000;
  console.log(`\nSUMMARY ${SYM} net floor ${net} bps (base ${c0.baseSpreadBps} reduce ${c0.reduceSpreadBps} maxSkew ${c0.maxSkewBps} crossBeta ${c0.crossBetaBps}), ${mins.toFixed(1)} min replay${replay.jumps.length ? ` with jumps ${replay.jumps.map((j) => j.bps).join("/")} bps` : " (organic ticks only)"}:`);
  console.log(`  quote vs truth (sampled ${hs.n}x at processed): mean ask - truth ${(hs.sumAsk / Math.max(1, hs.n)).toFixed(2)} bps, mean truth - bid ${(hs.sumBid / Math.max(1, hs.n)).toFixed(2)} bps; feed - truth gap mean ${(hs.sumFeedGap / Math.max(1, hs.n)).toFixed(2)} max ${hs.maxFeedGap.toFixed(1)} bps; share of samples with gap > 2/4/6/8 bps: ${hs.over.map((x) => ((x / Math.max(1, hs.n)) * 100).toFixed(2) + "%").join(" / ")}; mean vol pad ${(hs.sumVol / Math.max(1, hs.n)).toFixed(2)} bps, mean |mark - feed| ${(hs.sumMarkFeed / Math.max(1, hs.n)).toFixed(2)} bps; feed stale (no quote) ${hs.noQuote} samples`);
  console.log(`  taker attempts ${fills.length}, of which ${missed} lost the race to the keeper's write (excluded: a limit order would not have filled)`);
  console.log(`  arb fills ${fills.length - missed} (${fills.filter((f) => f.reducing).length} inventory-reducing), notional $${notional.toFixed(2)}, taker profit after its fee ${sgn(arb)}`);
  console.log(`  LP per-fill markout: vs truth at decision ${sgn(gross - lpFees)} (${bpsOf(gross - lpFees)} bps), at landing ${sgn(grossLand - lpFees)} (${bpsOf(grossLand - lpFees)} bps), 5 s later ${sgn(gross5 - lpFees)} (${bpsOf(gross5 - lpFees)} bps)   [net of the $${lpFees.toFixed(6)} open fees the LP pays]`);
  console.log(`  LP on-chain value $${U(v0)} -> $${U(v1)} = ${sgn(Number(v1 - v0) / 1e6)} with the mark at the final truth $${finalTruth.toFixed(2)} (ending inventory ${inv1}); per day at this rate ${sgn((Number(v1 - v0) / 1e6) * (1440 / mins))}`);
  const c = await conservation(conn, P, DEX);
  console.log(`  conservation ${c.ok ? "OK" : "BROKEN"} (${c.line}); loop errors ${errors}`);
  console.log(`RESULT floor=${net} fills=${fills.length - missed} missed=${missed} notional=${notional.toFixed(2)} lp_markout_land=${(grossLand - lpFees).toFixed(6)} lp_onchain=${(Number(v1 - v0) / 1e6).toFixed(6)} arb_profit=${arb.toFixed(6)} mean_half_spread=${(((hs.sumAsk + hs.sumBid) / 2) / Math.max(1, hs.n)).toFixed(2)} mean_vol_pad=${(hs.sumVol / Math.max(1, hs.n)).toFixed(2)} max_feed_gap=${hs.maxFeedGap.toFixed(1)}`);
  await flatten(t).catch((e) => console.log(`  (flatten after the run failed: ${mask(String((e as Error)?.message ?? e)).slice(0, 100)})`));
  process.exit(c.ok ? 0 : 1);
})().catch((e) => { console.error("ERR", mask(String((e as Error)?.stack ?? e)).slice(0, 1200)); process.exit(1); });
