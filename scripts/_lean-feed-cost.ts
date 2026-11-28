/** Estimate the feed-only keeper's writes/day and lamports/day (no network): replays the recorded 25 h BTC 1-minute
 *  series (tests/lean/fixtures/btc-usd-1m-25h.json) through the move / heartbeat rule, next to the flat-market bound.
 *    npx tsx scripts/_lean-feed-cost.ts [maxFeedAge=150] [moveBps=3] [heartbeatFraction=0.7] */
import * as fs from "fs";
import { simulateFeedWrites, flatMarketWritesPerDay, LAMPORTS_PER_SIGNATURE } from "../src/lean/feed-keeper.js";

const maxFeedAge = Number(process.argv[2] ?? 150), moveBps = Number(process.argv[3] ?? 3), hb = Number(process.argv[4] ?? 0.7);
const fx = JSON.parse(fs.readFileSync(new URL("../tests/lean/fixtures/btc-usd-1m-25h.json", import.meta.url), "utf8"));
const series = (fx.candles as [number, number][]).map(([t, p]) => ({ tMs: t * 1000, price: p })).sort((a, b) => a.tMs - b.tMs);
const sol = (writes: number, sigs: number) => ((writes * sigs * LAMPORTS_PER_SIGNATURE) / 1e9).toFixed(4);
const flat = flatMarketWritesPerDay(maxFeedAge, hb);
const movesOnly = simulateFeedWrites(series, { maxFeedAge: 10_000_000, moveBps, heartbeatFraction: hb });   // heartbeat effectively off: pure >= moveBps moves (1-min resolution)
const replay = simulateFeedWrites(series, { maxFeedAge, moveBps, heartbeatFraction: hb });
console.log(`maxFeedAge ${maxFeedAge} slots, move >= ${moveBps} bps, heartbeat at ${hb * 100}% (= every ${Math.floor(maxFeedAge * hb)} slots ~ ${(Math.floor(maxFeedAge * hb) * 0.4).toFixed(0)} s when flat)`);
console.log(`FLAT market   : ${flat.toFixed(0)} writes/day/market (all heartbeats) = ${sol(flat, 1)} SOL/day (oracle key pays, 1 sig) | ${sol(flat, 2)} SOL/day (separate fee payer, 2 sigs)`);
console.log(`MOVING market : recorded 25 h BTC, 1-minute closes: ${movesOnly.movesPerDay.toFixed(0)} moves/day of >= ${moveBps} bps between consecutive minutes (a LOWER bound: intra-minute moves are not in the data)`);
console.log(`                replay at 1-minute resolution: ${replay.writesPerDay.toFixed(0)} writes/day (${replay.movesPerDay.toFixed(0)} move + ${replay.heartbeatsPerDay.toFixed(0)} heartbeat)`);
const upper = flat + movesOnly.movesPerDay;
console.log(`                bound: a move write also resets the heartbeat clock, so the rate lies between the flat rate ${flat.toFixed(0)} and flat + moves = ${upper.toFixed(0)} writes/day/market = ${sol(flat, 1)}..${sol(upper, 1)} SOL/day (1 sig) | ${sol(flat, 2)}..${sol(upper, 2)} SOL/day (2 sigs)`);
console.log(`two markets (BTC + ETH): x2. Oracle pushes (10 bps / staleness heartbeat) are separate and unchanged; each also rewrites the feed.`);
