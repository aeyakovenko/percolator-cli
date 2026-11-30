/** READ-ONLY: what does the round-4 OracleAmm vault quote RIGHT NOW, and why? (any cluster; sends nothing)
 *  Per market: mark, feed (age), the vault's stored vol state (feed price at the last state write, drift since, Hawkes vol),
 *  and the client-replica quote for a taker BUY and SELL of the per-fill cap, decomposed (base, skew, impact, quad, vol,
 *  toxic, basis, fee) with the resulting distance of ask / bid from the feed in bps.
 *  Usage: SOLANA_RPC_URL=... [LEAN_MANIFEST=lean-mainnet-r4.json] npx tsx scripts/_r4-amm-quote-now.ts */
import { PublicKey } from "@solana/web3.js";
import { TRADE_MODE, parseOracleAmmCtx, parsePortfolio, parseMarket, oracleAmmQuote, oracleAmmSlotFor, oracleAmmMinHalfSpreadBps, readOracleFeed } from "../src/lean/index.js";
import { mask, makeConn, readManifest, legOf, pflValue, U } from "./_r4-eth-lib.js";

const conn = makeConn(process.env.SOLANA_RPC_URL!);
const m = readManifest(process.env.LEAN_MANIFEST ?? "lean-mainnet-r4.json");
(async () => {
  const CTX = new PublicKey(m.ammVault.ctx), LP = new PublicKey(m.ammVault.lpPortfolio);
  const list: { symbol: string; market: string; feedAccount: string }[] = m.ammVault.markets ?? Object.entries(m.markets).map(([symbol, v]: any) => ({ symbol, market: v.market, feedAccount: v.ammFeed.account }));
  const keys = [CTX, LP, ...list.flatMap((x) => [new PublicKey(x.market), new PublicKey(x.feedAccount ?? m.markets[x.symbol].ammFeed.account)])];
  const r = await conn.getMultipleAccountsInfoAndContext(keys, "confirmed");
  const at = BigInt(r.context.slot);
  const ctx = parseOracleAmmCtx(Buffer.from(r.value[0]!.data)), lp = parsePortfolio(Buffer.from(r.value[1]!.data));
  console.log(`ctx ${CTX.toBase58()} @slot ${at}: base ${ctx.baseSpreadBps} reduce ${ctx.reduceSpreadBps} maxSkew ${ctx.maxSkewBps} crossBeta ${ctx.crossBetaBps} | impact ${ctx.impactBps} quad ${ctx.quadImpactBps} toxicFlowMax ${ctx.toxicFlowMaxBps} volMult ${ctx.volMultBps} ewmaDecay ${ctx.ewmaDecaySlots} => LP net floor ${oracleAmmMinHalfSpreadBps(ctx, { net: true })} bps; LP value $${U(pflValue(lp))}`);
  list.forEach((x, i) => {
    const mk = parseMarket(Buffer.from(r.value[2 + 2 * i]!.data)), fb = Buffer.from(r.value[3 + 2 * i]!.data);
    const slot = oracleAmmSlotFor(ctx, mk.marketId)!;
    const pub = fb.readBigUInt64LE(24), feedPx = fb.readBigUInt64LE(8);
    const drift = slot.lastFeedPrice > 0n ? (Math.abs(Number(feedPx - slot.lastFeedPrice)) / Number(slot.lastFeedPrice)) * 1e4 : 0;
    console.log(`${x.symbol} (market id ${mk.marketId}): mark $${U(mk.markPrice)} feed $${U(feedPx)} (age ${at - pub}/${slot.maxFeedAge} slots, feed-mark ${((Number(feedPx - mk.markPrice) / Number(mk.markPrice)) * 1e4).toFixed(2)} bps) | caps maxInv ${slot.maxInvQty} maxFill ${slot.maxFillQty} fee ${slot.tradeFeeBps} bps | LP inventory ${legOf(lp, mk.marketId)}`);
    console.log(`   vol state: feed at the last state write $${U(slot.lastFeedPrice)} (${at - slot.lastQuoteSlot} slots ago) -> UNBOOKED drift ${drift.toFixed(2)} bps; stored Hawkes vol ${slot.volEwmaBps} bps (decays over ${ctx.ewmaDecaySlots} slots)`);
    let feed; try { feed = readOracleFeed(slot.feedType, fb, slot.maxFeedAge, { slot: at }); } catch (e) { console.log(`   NO QUOTE: ${String((e as Error).message).slice(0, 100)}`); return; }
    for (const buy of [true, false]) {
      try {
        const q = oracleAmmQuote(ctx, lp, { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: mk.marketId, maxQty: slot.maxFillQty, markPrice: mk.markPrice, maxMoveBps: mk.maxMoveBps, feed, slot: at + 1n });
        const d = ((Number(q.execPrice) - Number(feedPx)) / Number(feedPx)) * 1e4 * (buy ? 1 : -1);
        console.log(`   taker ${buy ? "BUY " : "SELL"} ${q.fillQty}: $${U(q.execPrice)} = ${d.toFixed(2)} bps ${buy ? "above" : "below"} the feed; edge ${q.edgeBps} bps [${Object.entries(q.parts).filter(([, v]) => v > 0n).map(([n, v]) => `${n} ${v}`).join("+") || (q.isReducing ? "reducing fill" : "0")}]${q.isReducing ? " (reduces LP inventory)" : ""}`);
      } catch (e) { console.log(`   taker ${buy ? "BUY " : "SELL"}: no quote (${String((e as Error).message).slice(0, 80)})`); }
    }
  });
})().catch((e) => { console.error("ERR", mask(String((e as Error)?.message ?? e)).slice(0, 400)); process.exit(1); });
