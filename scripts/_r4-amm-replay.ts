/** OFFLINE replay of a tick recording (scripts/_r4-amm-tick-record.ts) through the tight keeper's POLICY: no chain access.
 *
 *  For each (FEED move trigger f, MARK threshold T) it replays the recorded Pyth stream ticks with the measured
 *  transaction latencies and reports, per market and in total:
 *    - feed writes / day (move + heartbeat), mark pushes / day, SOL / day and $ / day
 *        feed write = 1 signature (oracle key pays) = 5,000 lamports; mark push = Pyth post + adapter crank = 2 txs x 1
 *        signature = 10,000 lamports (the push carries a feed write);
 *    - the quote's distance from the TRUTH (Coinbase websocket mid in Pyth terms, see _r4-replay-lib.ts), sampled every
 *      100 ms: mean (max(mark, feed) - truth) and (truth - min(mark, feed)) = what the worst-of-two reference adds to
 *      each side's half-spread, and the tail of |feed - truth|;
 *    - per candidate LP net floor F (params base = reduce = F + LEAN, fee-on-top): how often and for how long the truth
 *      was beyond the quote by more than the taker's fee, i.e. a latency arbitrageur had a profitable fill
 *      (episodes / day, mean excess bps) with the LP flat and the adaptive pads at zero (worst case).
 *  Model: feed write decided on a Pyth tick, visible FEED_LAND_MS later (default 450 = measured p90 on devnet); mark
 *  decided on the POLL_MS grid (2000) with MIN_INTERVAL_MS (5000; gaps >= 2T are never delayed), visible MARK_LAND_MS
 *  later (1800: two transactions); feed heartbeat at 70% of 150 slots.
 *  Usage: npx tsx scripts/_r4-amm-replay.ts <ticks.jsonl>    Env: FEED_TRIGGERS="1,1.5,2,3" MARK_THRESHOLDS="3,5,10"
 *         FLOORS="3,4,6,8" LEAN=1 FEE_BPS=2 SOL_USD=71 FEED_LAND_MS MARK_LAND_MS */
import { loadTicks, Replay } from "./_r4-replay-lib.js";

const file = process.argv[2];
if (!file) throw new Error("usage: _r4-amm-replay.ts <ticks.jsonl>");
const nums = (k: string, d: string) => (process.env[k] ?? d).split(",").map(Number);
const FS = nums("FEED_TRIGGERS", "1,1.5,2,3"), TS = nums("MARK_THRESHOLDS", "3,5,10"), FLOORS = nums("FLOORS", "3,4,6,8");
const LEAN = Number(process.env.LEAN ?? 1), FEE = Number(process.env.FEE_BPS ?? 2), SOL_USD = Number(process.env.SOL_USD ?? 71);
const FEED_LAND = Number(process.env.FEED_LAND_MS ?? 450), MARK_LAND = Number(process.env.MARK_LAND_MS ?? 1800);
const POLL = 2000, MIN_INT = 5000, HB_MS = Math.floor(150 * 0.7) * 400;
const bps = (a: number, b: number) => ((a - b) / b) * 1e4;

interface Res { writes: number; moves: number; hb: number; pushes: number; days: number; askGap: number; bidGap: number; n: number; p99: number; max: number; epi: Record<number, { n: number; excess: number; ms: number }> }
function simulate(sym: string, f: number, T: number): Res {
  const r = new Replay(loadTicks(file, sym), { t0Wall: 0 });
  const py = r.by.get("pyth") ?? [];
  if (py.length < 10) throw new Error(`no pyth ticks for ${sym}`);
  const t0 = py[0].t + 5_000, t1 = py[py.length - 1].t;
  // pending on-chain effects, applied in time order
  let feed = py[0].p, mark = py[0].p, feedAt = t0;
  const pend: { at: number; feed?: number; mark?: number }[] = [];
  let feedBusyUntil = 0, lastPush = -1e12, nextPoll = t0, moves = 0, hb = 0, pushes = 0, pi = 0;
  let askGap = 0, bidGap = 0, n = 0;
  const gaps: number[] = [];
  const epi: Res["epi"] = {}; const open: Record<number, { ms: number; max: number } | null> = {};
  for (const F of FLOORS) { epi[F] = { n: 0, excess: 0, ms: 0 }; open[F] = null; }
  // our own view of what we last wrote (the keeper's cache)
  let myFeed = feed, myFeedAt = t0;
  for (let t = t0; t <= t1; t += 100) {
    while (pend.length && pend[0].at <= t) { const e = pend.shift()!; if (e.feed !== undefined) { feed = e.feed; feedAt = e.at; } if (e.mark !== undefined) mark = e.mark; }
    // pyth ticks received up to t: the fast path
    while (pi < py.length && py[pi].t <= t) {
      const k = py[pi++];
      if (k.t < feedBusyUntil) continue;
      const g = Math.abs(bps(k.p, myFeed));
      const move = g >= f, beat = k.t - myFeedAt >= HB_MS;
      if (move || beat) { if (move) moves++; else hb++; pend.push({ at: k.t + FEED_LAND, feed: k.p }); pend.sort((a, b) => a.at - b.at); feedBusyUntil = k.t + FEED_LAND; myFeed = k.p; myFeedAt = k.t; }
    }
    if (t >= nextPoll) {
      nextPoll += POLL;
      const k = r.at("pyth", t);
      if (k) {
        const g = Math.abs(bps(k.p, mark));
        if (g >= T && (t - lastPush >= MIN_INT || g >= 2 * T)) { pushes++; lastPush = t; pend.push({ at: t + MARK_LAND, feed: k.p, mark: k.p }); pend.sort((a, b) => a.at - b.at); myFeed = k.p; myFeedAt = t; }
      }
    }
    const cb = r.at("cbws", t);
    if (!cb) continue;
    const truth = cb.p * r.basis(t);
    const hi = Math.max(mark, feed), lo = Math.min(mark, feed);
    askGap += bps(hi, truth); bidGap += bps(truth, lo); n++;
    gaps.push(Math.abs(bps(feed, truth)));
    for (const F of FLOORS) {
      // taker pays the quoted edge (base + fee on top) and its own trade fee; the LP is flat, pads are zero
      const need = F + LEAN + FEE + FEE;
      const ex = Math.max(bps(truth, hi) - need, bps(lo, truth) - need);
      if (ex > 0) { const o = (open[F] ??= { ms: 0, max: 0 }); o.ms += 100; if (ex > o.max) o.max = ex; }
      else if (open[F]) { epi[F].n++; epi[F].excess += open[F]!.max; epi[F].ms += open[F]!.ms; open[F] = null; }
    }
  }
  gaps.sort((a, b) => a - b);
  return { writes: moves + hb, moves, hb, pushes, days: (t1 - t0) / 86_400_000, askGap, bidGap, n, p99: gaps[Math.floor(gaps.length * 0.99)] ?? 0, max: gaps[gaps.length - 1] ?? 0, epi };
}

const all = loadTicks(file);
const mins = (all[all.length - 1].t - all[0].t) / 60_000;
console.log(`recording ${file.split("/").pop()}: ${mins.toFixed(1)} min, ${new Date(all[0].t).toISOString()} .. ${new Date(all[all.length - 1].t).toISOString()}; feed write lands +${FEED_LAND} ms, mark push +${MARK_LAND} ms`);
for (const sym of ["BTC", "ETH"]) {
  const r = new Replay(loadTicks(file, sym), { t0Wall: 0 });
  const py = r.by.get("pyth")!, cb = r.by.get("cbws")!;
  const b = r.basis(py[py.length - 1].t);
  // realized move of the truth over the keeper's blind window (stream lag + landing ~ 1 s) and 2 s
  const mv = (w: number) => { const xs: number[] = []; for (let t = cb[0].t + 60_000; t + w < cb[cb.length - 1].t; t += 250) xs.push(Math.abs(bps(r.at("cbws", t + w)!.p, r.at("cbws", t)!.p))); xs.sort((a, c) => a - c); return xs; };
  const m1 = mv(1000), m2 = mv(2000);
  const q = (xs: number[], p: number) => xs[Math.min(xs.length - 1, Math.floor(xs.length * p))].toFixed(2);
  console.log(`${sym}: ${py.length} pyth ticks (${(py.length / mins / 60).toFixed(2)}/s), ${cb.length} coinbase ws ticks; pyth-over-coinbase basis now ${((b - 1) * 1e4).toFixed(2)} bps; |move| of the truth over 1 s: p50 ${q(m1, 0.5)} p90 ${q(m1, 0.9)} p99 ${q(m1, 0.99)} p99.9 ${q(m1, 0.999)} max ${q(m1, 1)} bps; over 2 s: p99 ${q(m2, 0.99)} p99.9 ${q(m2, 0.999)} max ${q(m2, 1)} bps`);
}
console.log(`\n feed  mark | BTC writes/day (move+hb) pushes/day | ETH writes/day (move+hb) pushes/day | SOL/day  $/day | ref-vs-truth adds (BTC ask/bid, ETH ask/bid) bps | |feed-truth| p99/max BTC, ETH`);
const rows: { f: number; T: number; sol: number }[] = [];
for (const f of FS) for (const T of TS) {
  const R = { BTC: simulate("BTC", f, T), ETH: simulate("ETH", f, T) };
  let lam = 0;
  const cell = (x: Res) => { lam += (x.writes * 5_000 + x.pushes * 10_000) / x.days; return `${(x.writes / x.days).toFixed(0).padStart(6)} (${(x.moves / x.days).toFixed(0)}+${(x.hb / x.days).toFixed(0)}) ${(x.pushes / x.days).toFixed(0).padStart(5)}`; };
  const a = cell(R.BTC), b = cell(R.ETH), sol = lam / 1e9;
  rows.push({ f, T, sol });
  const g = (x: Res) => `${(x.askGap / x.n).toFixed(2)}/${(x.bidGap / x.n).toFixed(2)}`;
  console.log(` ${String(f).padStart(4)} ${String(T).padStart(5)} | ${a} | ${b} | ${sol.toFixed(4)} ${(sol * SOL_USD).toFixed(2).padStart(6)}${sol > 0.14 ? "*" : " "} | ${g(R.BTC)}  ${g(R.ETH)} | ${R.BTC.p99.toFixed(1)}/${R.BTC.max.toFixed(1)}, ${R.ETH.p99.toFixed(1)}/${R.ETH.max.toFixed(1)}`);
  if (f === Number(process.env.DETAIL_F ?? 2) && T === Number(process.env.DETAIL_T ?? 5)) {
    for (const F of FLOORS) console.log(`        floor ${F} bps (taker needs truth beyond the reference by > ${F + LEAN + 2 * FEE} bps): ` + (["BTC", "ETH"] as const).map((s) => { const e = R[s].epi[F]; return `${s} ${e.n} episodes in ${(R[s].days * 1440).toFixed(0)} min = ${(e.n / R[s].days).toFixed(0)}/day, mean excess ${(e.n ? e.excess / e.n : 0).toFixed(1)} bps, open ${(e.n ? e.ms / e.n : 0).toFixed(0)} ms`; }).join("; "));
  }
}
console.log(`(* = over 0.14 SOL/day at the trigger as configured: the budget governor would raise the triggers. Rates are this recording's, extrapolated to a day.)`);
