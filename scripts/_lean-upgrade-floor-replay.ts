/** READ-ONLY (devnet mirror): replay of the one failing sample of the lean-r4-eth floor test
 *  ("ETH inv -43200 feed +78bps ask qty 1: -9.92 bps") with the client replica of the OracleAmm quote, to tell apart
 *    (a) the matcher really quoting below the floor at feed = mark + 78 bps, from
 *    (b) the simulation having run against the PREVIOUS feed write (feed = mark) while the test's reference used the new one.
 *  Takes the live ctx + LP of the mirror, sets the LP's ETH leg to SHORT 43200 (the inventory of the failing sample) and
 *  prints the ask/bid for qty 1 with feed = mark and feed = mark + 78 bps, each relative to both references.
 *    OUT_DIR=<3faf5b3-layout mirror> scripts/lean-r4-eth-devnet-run.sh scripts/_lean-upgrade-floor-replay.ts */
import { errText, maskSecrets } from "../src/lean/mask.js";
import { PublicKey } from "@solana/web3.js";
import { TRADE_MODE, SIDE, parseOracleAmmCtx, parsePortfolio, parseMarket, oracleAmmQuote, oracleAmmSlotFor } from "../src/lean/index.js";
import { makeConn, readManifest, acct } from "./_r4-eth-lib.js";

const conn = makeConn(process.env.SOLANA_RPC_URL!);
const m = readManifest(process.env.LEAN_MANIFEST!);
(async () => {
  const ctx = parseOracleAmmCtx((await acct(conn, new PublicKey(m.ammVault.ctx)))!);
  const lp0 = parsePortfolio((await acct(conn, new PublicKey(m.ammVault.lpPortfolio)))!);
  const mk = parseMarket((await acct(conn, new PublicKey(m.markets.ETH.market)))!);
  const slot = oracleAmmSlotFor(ctx, mk.marketId)!;
  const INV = 43_200n;
  const legs = lp0.legs.filter((l) => l.marketId !== mk.marketId).concat([{ ...(lp0.legs[0] ?? ({} as any)), index: 7, side: SIDE.SHORT, sideName: "short", marketId: mk.marketId, market: new PublicKey(m.markets.ETH.market),
    rawBasis: INV, entryK: 0n, posPnl: 0n, cachedMm: 0n, cachedIm: 0n, lastRefreshSlot: 0n, lockedMm: (INV * mk.markPrice / 1_000_000n) * mk.mmBps / 10_000n }]);
  const lp = { ...lp0, legs };
  const mark = mk.markPrice, feedHi = mark + (mark * 78n) / 10_000n;
  const bps = (a: bigint, ref: bigint) => ((Number(a - ref) / Number(ref)) * 1e4).toFixed(2);
  console.log(`ctx layout ${ctx.layout}; ETH mark ${mark}; LP ETH leg forced to SHORT ${INV} (maxInv ${slot.maxInvQty}); toxic/vol EWMA state = the mirror's current one (not the original run's)`);
  for (const [name, feedPx] of [["feed = mark (the PREVIOUS feed write)", mark], ["feed = mark + 78 bps (the feed the test had just written)", feedHi]] as const) {
    for (const buy of [true, false]) {
      try {
        const q = oracleAmmQuote(ctx, lp, { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: mk.marketId, maxQty: 1n, markPrice: mark, maxMoveBps: mk.maxMoveBps, feed: { price: feedPx, conf: 0n }, slot: slot.lastQuoteSlot + 5n });
        const refTest = buy ? feedHi : mark;                      // the reference the floor test used (feed read = +78 bps)
        const refTrue = buy ? (mark > feedPx ? mark : feedPx) : (mark < feedPx ? mark : feedPx);
        console.log(`  ${name}: ${buy ? "ask" : "bid"} qty 1 -> exec ${q.execPrice} = ${bps(q.execPrice, mark)} bps vs mark; half-spread vs its OWN ref ${buy ? bps(q.execPrice, refTrue) : bps(refTrue, q.execPrice)} bps; vs the TEST's ref (${buy ? "mark + 78 bps" : "mark"}) ${buy ? bps(q.execPrice, refTest) : bps(refTest, q.execPrice)} bps`);
      } catch (e) { console.log(`  ${name}: ${buy ? "ask" : "bid"} qty 1 -> refused (${errText(e).slice(0, 80)})`); }
    }
  }
  process.exit(0);
})().catch((e) => { console.error("ERR", maskSecrets(e).slice(0, 400)); process.exit(1); });
