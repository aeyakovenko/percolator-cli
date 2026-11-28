/** Sample live spot at the quote keeper's poll rate and replay it through the feed-only write rule: a MEASURED
 *  writes/day figure for a moving market (no chain access, no keys; public exchange endpoints only).
 *    npx tsx scripts/_lean-feed-sample.ts <BTC|ETH> [minutes=12] [pollMs=2000] [maxFeedAge=150] [moveBps=3] [out.json]
 *  Uses the same sources as the keeper (Coinbase Exchange ticker mid + Kraken ticker mid, averaged when both answer). */
import * as fs from "fs";
import { coinbaseSource, krakenSource } from "../src/lean/spot-source.js";
import { simulateFeedWrites, flatMarketWritesPerDay, LAMPORTS_PER_SIGNATURE } from "../src/lean/feed-keeper.js";

const symbol = (process.argv[2] ?? "BTC").toUpperCase(), minutes = Number(process.argv[3] ?? 12), pollMs = Number(process.argv[4] ?? 2000);
const maxFeedAge = Number(process.argv[5] ?? 150), moveBps = Number(process.argv[6] ?? 3), out = process.argv[7];
const cb = coinbaseSource({ symbol, minFetchMs: 0 }), kr = krakenSource({ symbol, minFetchMs: 0 });
(async () => {
  const series: { tMs: number; price: number }[] = [];
  const end = Date.now() + minutes * 60_000;
  while (Date.now() < end) {
    const t = Date.now();
    const [a, b] = await Promise.all([cb.read(t), kr.read(t)]);
    const ps = [a?.price, b?.price].filter((x): x is number => typeof x === "number");
    if (ps.length) series.push({ tMs: t, price: ps.reduce((x, y) => x + y, 0) / ps.length });
    await new Promise((r) => setTimeout(r, Math.max(0, pollMs - (Date.now() - t))));
  }
  if (out) fs.writeFileSync(out, JSON.stringify({ symbol, pollMs, series }));
  const r = simulateFeedWrites(series, { maxFeedAge, moveBps });
  const lo = Math.min(...series.map((s) => s.price)), hi = Math.max(...series.map((s) => s.price));
  const sol = (w: number, sigs: number) => ((w * sigs * LAMPORTS_PER_SIGNATURE) / 1e9).toFixed(4);
  console.log(`${symbol}: ${series.length} samples over ${minutes} min at ${pollMs} ms, range ${((hi - lo) / lo * 1e4).toFixed(1)} bps`);
  console.log(`  maxFeedAge ${maxFeedAge}, move >= ${moveBps} bps: ${r.writes} writes (${r.moves} move + ${r.heartbeats} heartbeat) = ${r.writesPerDay.toFixed(0)} writes/day (${r.movesPerDay.toFixed(0)} move + ${r.heartbeatsPerDay.toFixed(0)} heartbeat)`);
  console.log(`  = ${sol(r.writesPerDay, 1)} SOL/day (oracle key pays, 1 sig) | ${sol(r.writesPerDay, 2)} SOL/day (2 sigs); flat-market floor ${flatMarketWritesPerDay(maxFeedAge).toFixed(0)}/day; hard ceiling = 1 write per poll = ${(86_400_000 / pollMs).toFixed(0)}/day`);
})();
