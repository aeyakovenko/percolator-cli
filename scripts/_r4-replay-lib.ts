/** TEST HOOK (devnet / offline only): replay a tick recording made by scripts/_r4-amm-tick-record.ts in real time.
 *
 *  A recording is JSON lines { t (receipt ms), src: pyth | cbws | cb | kr, sym, p, ts?, conf? }. `Replay` maps wall-clock
 *  time to recorded time ( rec(now) = fromMs + (now - t0Wall) ) so that SEVERAL processes started with the same
 *  REPLAY_T0 / REPLAY_FROM_MS see the same instant of the recording:
 *    - the keeper under test gets the Pyth stream ticks (TickSource) and the Coinbase / Kraken REST readings (SpotSource)
 *      with exactly the cadence and lag they were recorded with;
 *    - the informed taker gets the Coinbase WEBSOCKET mid (`value("cbws")`), i.e. it sees the venue first.
 *  REPLAY_JUMPS="<sec>:<bps>,..." adds fat-tail jumps: from <sec> seconds into the replay every source is shifted by
 *  <bps> (cumulative), each source from ITS OWN lag on: cbws at once, the Pyth stream REPLAY_PYTH_LAG_MS later
 *  (default 700 ms: the measured Hermes-behind-Coinbase lag), the REST tickers at their next poll after
 *  REPLAY_REST_LAG_MS (default 300 ms).
 *  Env (all processes of one test must agree): REPLAY_T0 (wall ms, default now), REPLAY_FROM_MS (recorded ms to start
 *  at; default the first tick), REPLAY_JUMPS, REPLAY_PYTH_LAG_MS, REPLAY_REST_LAG_MS. */
import * as fs from "fs";
import type { PythTick, TickSource, TickSourceStats, SpotSource, SourceReading } from "../src/lean/index.js";

export interface RecTick { t: number; src: string; sym: string; p: number; ts?: number | null; conf?: number }
export function loadTicks(file: string, sym?: string): RecTick[] {
  const out: RecTick[] = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line) continue;
    try { const j = JSON.parse(line) as RecTick; if (typeof j.t === "number" && typeof j.p === "number" && (!sym || j.sym === sym)) out.push(j); } catch { /* truncated last line */ }
  }
  return out.sort((a, b) => a.t - b.t);
}
export interface ReplayJump { atSec: number; bps: number }
export const parseJumps = (s: string | undefined): ReplayJump[] => (s ?? "").split(",").map((x) => x.trim()).filter(Boolean).map((x) => { const [a, b] = x.split(":"); return { atSec: Number(a), bps: Number(b) }; }).filter((j) => Number.isFinite(j.atSec) && Number.isFinite(j.bps));

export class Replay {
  readonly by = new Map<string, RecTick[]>();
  readonly fromMs: number; readonly t0Wall: number; readonly endMs: number;
  readonly jumps: ReplayJump[]; readonly pythLagMs: number; readonly restLagMs: number;
  constructor(ticks: RecTick[], o: { t0Wall?: number; fromMs?: number; jumps?: ReplayJump[]; pythLagMs?: number; restLagMs?: number } = {}) {
    if (!ticks.length) throw new Error("Replay: empty recording");
    for (const t of ticks) { let a = this.by.get(t.src); if (!a) this.by.set(t.src, (a = [])); a.push(t); }
    this.fromMs = o.fromMs ?? ticks[0].t;
    this.endMs = ticks[ticks.length - 1].t;
    this.t0Wall = o.t0Wall ?? Date.now();
    this.jumps = o.jumps ?? [];
    this.pythLagMs = o.pythLagMs ?? 700; this.restLagMs = o.restLagMs ?? 300;
  }
  static fromEnv(file: string, sym: string): Replay {
    const e = process.env;
    return new Replay(loadTicks(file, sym), { t0Wall: e.REPLAY_T0 ? Number(e.REPLAY_T0) : undefined, fromMs: e.REPLAY_FROM_MS ? Number(e.REPLAY_FROM_MS) : undefined, jumps: parseJumps(e.REPLAY_JUMPS),
      pythLagMs: e.REPLAY_PYTH_LAG_MS ? Number(e.REPLAY_PYTH_LAG_MS) : undefined, restLagMs: e.REPLAY_REST_LAG_MS ? Number(e.REPLAY_REST_LAG_MS) : undefined });
  }
  /** recorded time that corresponds to wall-clock `now` */
  rec(now = Date.now()): number { return this.fromMs + (now - this.t0Wall); }
  wall(recMs: number): number { return this.t0Wall + (recMs - this.fromMs); }
  private lagOf(src: string) { return src === "pyth" ? this.pythLagMs : src === "cbws" ? 0 : this.restLagMs; }
  /** multiplicative shift of the injected jumps for a tick of `src` recorded at `recMs` */
  shift(src: string, recMs: number): number {
    let f = 1;
    for (const j of this.jumps) if (recMs >= this.fromMs + j.atSec * 1000 + this.lagOf(src)) f *= 1 + j.bps / 1e4;
    return f;
  }
  /** newest tick of `src` at recorded time `recMs` (jumps applied), or null */
  at(src: string, recMs: number): RecTick | null {
    const a = this.by.get(src);
    if (!a || !a.length || a[0].t > recMs) return null;
    let lo = 0, hi = a.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (a[mid].t <= recMs) lo = mid; else hi = mid - 1; }
    const k = a[lo];
    return { ...k, p: k.p * this.shift(src, k.t) };
  }
  value(src: string, now = Date.now()): number | null { return this.at(src, this.rec(now))?.p ?? null; }
  /** Pyth-over-Coinbase BASIS at recorded time `recMs`: an EMA (60 s) of pyth / cbws(300 ms earlier), from PAST ticks only.
   *  Pyth's aggregate sits a persistent few bps away from any single venue (recorded: BTC +3.6 bps, sd 0.5); that is not
   *  latency and no taker can capture it against a Pyth-marked vault, so the truth is expressed in Pyth terms. */
  private basisAt: { t: number; b: number }[] | null = null;
  basis(recMs: number): number {
    if (!this.basisAt) {
      this.basisAt = [];
      const py = this.by.get("pyth") ?? [], cb = this.by.get("cbws") ?? [];
      let j = 0, ema: number | null = null, last = 0;
      for (const k of py) {
        while (j + 1 < cb.length && cb[j + 1].t <= k.t - 300) j++;
        if (!cb.length || cb[j].t > k.t - 300) continue;
        const r: number = k.p / cb[j].p; const alpha: number = ema === null ? 1 : 1 - Math.exp(-(k.t - last) / 60_000);
        ema = ema === null ? r : ema + alpha * (r - ema); last = k.t;
        this.basisAt.push({ t: k.t, b: ema });
      }
    }
    const a = this.basisAt;
    if (!a.length || a[0].t > recMs) return a.length ? a[0].b : 1;
    let lo = 0, hi = a.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (a[mid].t <= recMs) lo = mid; else hi = mid - 1; }
    return a[lo].b;
  }
  /** the TRUE price an informed taker sees: the Coinbase websocket mid (in Pyth terms: x the trailing basis) with an
   *  injected jump applied the instant it happens */
  truth(now = Date.now()): number | null {
    const recMs = this.rec(now), k = this.at("cbws", recMs);
    if (!k) return null;
    return (k.p / this.shift("cbws", k.t)) * this.shift("cbws", recMs) * this.basis(recMs);
  }
  done(now = Date.now()): boolean { return this.rec(now) > this.endMs; }

  /** the recorded Pyth stream as a TickSource (timers fire each tick at its replayed receipt time) */
  pythSource(feedId: string): TickSource & { stop(): void } {
    const stats: TickSourceStats = { messages: 0, ticks: 0, connects: 1, drops: 0, parseErrors: 0, lastRecvMs: 0, maxGapMs: 0 };
    const cbs: ((t: PythTick) => void)[] = [];
    const a = this.by.get("pyth") ?? [];
    let latest: PythTick | null = null, stopped = false, i = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const start = this.rec();
    while (i < a.length && a[i].t < start) i++;
    const fire = () => {
      if (stopped) return;
      const now = Date.now();
      while (i < a.length && this.wall(a[i].t) <= now) {
        const k = a[i++];
        const p = k.p * this.shift("pyth", k.t);
        const tick: PythTick = { feedId, priceE6: BigInt(Math.round(p * 1e6)), confE6: BigInt(Math.round((k.conf ?? 0) * 1e6)), publishTime: Math.floor(now / 1000), recvMs: now, update: null, binary: null, feed: null };
        if (stats.lastRecvMs > 0 && now - stats.lastRecvMs > stats.maxGapMs) stats.maxGapMs = now - stats.lastRecvMs;
        stats.lastRecvMs = now; stats.messages++; stats.ticks++;
        latest = tick;
        for (const cb of cbs) { try { cb(tick); } catch { /* */ } }
      }
      if (i < a.length) timer = setTimeout(fire, Math.max(1, this.wall(a[i].t) - Date.now()));
    };
    timer = setTimeout(fire, 1);
    return { stats, onTick: (cb) => { cbs.push(cb); }, fresh: (_f, maxAgeMs, nowMs = Date.now()) => (latest && nowMs - latest.recvMs <= maxAgeMs ? latest : null), stop: () => { stopped = true; if (timer) clearTimeout(timer); } };
  }
  /** a recorded REST ticker (src cb / kr) as a SpotSource named like the live one */
  restSource(name: string, src: string): SpotSource {
    return { name, read: async (nowMs: number): Promise<SourceReading | null> => {
      const k = this.at(src, this.rec(nowMs));
      if (!k || this.rec(nowMs) - k.t > 10_000) return null;
      return { price: k.p, tsMs: null, fetchedMs: this.wall(k.t) };
    } };
  }
}
