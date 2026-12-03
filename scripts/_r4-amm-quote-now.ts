/** READ-ONLY: what does the round-4 OracleAmm vault quote RIGHT NOW, and why? (any cluster; sends nothing)
 *  Per market: mark, the feed PINNED in the ctx slot (Custom feed: age in slots; Pyth PriceUpdateV2: price ± conf, age in s), the vault's stored vol state (feed price at the last state write, drift since, Hawkes vol),
 *  and the client-replica quote for a taker BUY and SELL of the per-fill cap, decomposed (base, skew, impact, quad, vol,
 *  toxic, basis, fee) with the resulting distance of ask / bid from the feed in bps.
 *  Usage: SOLANA_RPC_URL=... [LEAN_MANIFEST=lean-mainnet-r4.json] npx tsx scripts/_r4-amm-quote-now.ts */
import { errText } from "../src/lean/mask.js";
import { PublicKey } from "@solana/web3.js";
import { TRADE_MODE, parseOracleAmmCtx, parsePortfolio, parseMarket, oracleAmmQuote, oracleAmmSlotFor, oracleAmmMinHalfSpreadBps, readOracleFeed, FEED_TYPE, PythOff } from "../src/lean/index.js";
import { mask, makeConn, readManifest, legOf, pflValue, U, detectOracleAmmRev } from "./_r4-eth-lib.js";

const conn = makeConn(process.env.SOLANA_RPC_URL!);
const m = readManifest(process.env.LEAN_MANIFEST ?? "lean-mainnet-r4.json");
(async () => {
  const CTX = new PublicKey(m.ammVault.ctx), LP = new PublicKey(m.ammVault.lpPortfolio);
  const list: { symbol: string; market: string }[] = Object.entries(m.markets).map(([symbol, v]: any) => ({ symbol, market: v.market }));
  // The feed each market quotes from is the one PINNED in the ctx slot (Custom feed, or the Pyth PriceUpdateV2 account
  // for the ownerless Pyth-fed ctx) — never the manifest's (possibly retired) ammFeed.
  const pre = await conn.getMultipleAccountsInfo([CTX, ...list.map((x) => new PublicKey(x.market))], "confirmed");
  const ctx0 = parseOracleAmmCtx(Buffer.from(pre[0]!.data));
  const feedKeys = list.map((x, i) => oracleAmmSlotFor(ctx0, parseMarket(Buffer.from(pre[1 + i]!.data)).marketId)!.feedAccount);
  const keys = [CTX, LP, ...list.flatMap((x, i) => [new PublicKey(x.market), feedKeys[i]])];
  const r = await conn.getMultipleAccountsInfoAndContext(keys, "confirmed");
  const at = BigInt(r.context.slot);
  // predict with the revision actually deployed (by program code hash), not the library default
  const det = await detectOracleAmmRev(conn, new PublicKey(m.ammVault.matcherProgram)).catch(() => ({ rev: null as any }));
  const rev = det.rev ?? undefined;
  const unixTs = BigInt((await conn.getBlockTime(Number(at))) ?? Math.floor(Date.now() / 1000));
  const ctx = parseOracleAmmCtx(Buffer.from(r.value[0]!.data)), lp = parsePortfolio(Buffer.from(r.value[1]!.data));
  console.log(`ctx ${CTX.toBase58()} @slot ${at} (matcher rev ${rev ?? "UNKNOWN code hash"}): base ${ctx.baseSpreadBps} reduce ${ctx.reduceSpreadBps} maxSkew ${ctx.maxSkewBps} crossBeta ${ctx.crossBetaBps} | impact ${ctx.impactBps} quad ${ctx.quadImpactBps} toxicFlowMax ${ctx.toxicFlowMaxBps} volMult ${ctx.volMultBps} ewmaDecay ${ctx.ewmaDecaySlots} => LP net floor ${oracleAmmMinHalfSpreadBps(ctx, { net: true })} bps; LP value $${U(pflValue(lp))}`);
  list.forEach((x, i) => {
    const mk = parseMarket(Buffer.from(r.value[2 + 2 * i]!.data)), fb = Buffer.from(r.value[3 + 2 * i]!.data);
    const slot = oracleAmmSlotFor(ctx, mk.marketId)!;
    const pyth = slot.feedType === FEED_TYPE.PYTH_V2;
    // raw read (no freshness check) for display: price / conf in E6 and the age in the feed's own unit
    const raw = (() => {
      if (!pyth) return { px: fb.readBigUInt64LE(8), conf: 0n, age: `${at - fb.readBigUInt64LE(24)}/${slot.maxFeedAge} slots` };
      const o = PythOff;
      const e = fb.readInt32LE(o.expo), sc = (v: bigint) => e < 0 ? (-e >= 6 ? v / 10n ** BigInt(-e - 6) : v * 10n ** BigInt(6 + e)) : v * 10n ** BigInt(e + 6);
      return { px: sc(fb.readBigInt64LE(o.price)), conf: sc(fb.readBigUInt64LE(o.conf)), age: `${unixTs - fb.readBigInt64LE(o.publishTime)}/${slot.maxFeedAge} s` };
    })();
    const feedPx = raw.px;
    const drift = slot.lastFeedPrice > 0n ? (Math.abs(Number(feedPx - slot.lastFeedPrice)) / Number(slot.lastFeedPrice)) * 1e4 : 0;
    console.log(`${x.symbol} (market id ${mk.marketId}): mark $${U(mk.markPrice)} ${pyth ? "Pyth" : "feed"} $${U(feedPx)}${pyth ? ` ± $${U(raw.conf)} (${((Number(raw.conf) / Number(feedPx)) * 1e4).toFixed(1)} bps)` : ""} (age ${raw.age}, feed-mark ${((Number(feedPx - mk.markPrice) / Number(mk.markPrice)) * 1e4).toFixed(2)} bps) | caps maxInv ${slot.maxInvQty} maxFill ${slot.maxFillQty} fee ${slot.tradeFeeBps} bps | LP inventory ${legOf(lp, mk.marketId)}`);
    console.log(slot.lastQuoteSlot === 0n
      ? `   vol state: none yet (no fill or state write on this ctx slot); stored Hawkes vol ${slot.volEwmaBps} bps`
      : `   vol state: feed at the last state write $${U(slot.lastFeedPrice)} (${at - slot.lastQuoteSlot} slots ago) -> UNBOOKED drift ${drift.toFixed(2)} bps; stored Hawkes vol ${slot.volEwmaBps} bps (decays over ${ctx.ewmaDecaySlots} slots)`);
    let feed; try { feed = readOracleFeed(slot.feedType, fb, slot.maxFeedAge, { slot: at, unixTs }, pyth ? { feedId: slot.feedId } : undefined); } catch (e) { console.log(`   NO QUOTE: ${errText(e).slice(0, 100)}`); return; }
    for (const buy of [true, false]) {
      try {
        const q = oracleAmmQuote(ctx, lp, { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: mk.marketId, maxQty: slot.maxFillQty, markPrice: mk.markPrice, maxMoveBps: mk.maxMoveBps, feed, slot: at + 1n, rev });
        const d = ((Number(q.execPrice) - Number(feedPx)) / Number(feedPx)) * 1e4 * (buy ? 1 : -1);
        console.log(`   taker ${buy ? "BUY " : "SELL"} ${q.fillQty}: $${U(q.execPrice)} = ${d.toFixed(2)} bps ${buy ? "above" : "below"} the feed; edge ${q.edgeBps} bps [${Object.entries(q.parts).filter(([, v]) => v > 0n).map(([n, v]) => `${n} ${v}`).join("+") || (q.isReducing ? "reducing fill" : "0")}]${pyth ? ` + Pyth conf ${((Number(raw.conf) / Number(feedPx)) * 1e4).toFixed(1)} bps on the reference` : ""}${q.isReducing ? " (reduces LP inventory)" : ""}`);
      } catch (e) { console.log(`   taker ${buy ? "BUY " : "SELL"}: no quote (${errText(e).slice(0, 80)})`); }
    }
  });
})().catch((e) => { console.error("ERR", mask(String((e as Error)?.message ?? e)).slice(0, 400)); process.exit(1); });
