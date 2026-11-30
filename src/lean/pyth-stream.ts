/**
 * Hermes STREAMING price source (server-sent events): the sub-second Pyth feed behind the OracleAmm feed fast path.
 *
 *   GET <hermes>/v2/updates/price/stream?ids[]=0x..&encoding=base64&parsed=false     (Bearer key, never logged)
 *   each `data:` line = { binary: { data: [<base64 PNAU accumulator update>] } }  — the SAME bytes /latest returns, so a
 *   stream tick can be posted on-chain (full verification) exactly like a REST answer.
 *
 * HermesStream keeps the newest tick per feed and calls `onTick` for every update. It never throws into the caller:
 *   - reconnects with exponential backoff (250 ms .. 5 s) when the connection drops or ends (Hermes closes streams
 *     after 24 h),
 *   - a WATCHDOG aborts and reconnects a connection that is silent for `silenceMs` (default 5 s; Hermes sends ~1/s),
 *   - `fresh(feedId, maxAgeMs)` is null as soon as the newest tick is older than maxAgeMs (by RECEIPT time), so a
 *     consumer falls back to the REST endpoint (streamOrRestLatest) instead of using a stale price.
 * `TickSource` is the small interface the keeper consumes; the devnet replay hook implements it from a recorded file.
 */
import { HERMES_URL, maskPythSecrets, parsePythAccumulatorUpdate, fetchHermesLatest, type HermesOptions, type PythAccumulatorUpdate, type PythFeedUpdate } from "./pyth.js";

export interface PythTick {
  /** lower-case hex feed id (no 0x) */
  feedId: string;
  priceE6: bigint; confE6: bigint;
  /** Pyth publish_time (unix seconds) */
  publishTime: number;
  /** wall-clock receipt (ms) */
  recvMs: number;
  /** the full update the tick came from (null for replayed ticks: cannot be posted on-chain) */
  update: PythAccumulatorUpdate | null; binary: Buffer | null;
  feed: PythFeedUpdate | null;
}
export interface TickSourceStats { messages: number; ticks: number; connects: number; drops: number; parseErrors: number; lastRecvMs: number; maxGapMs: number }
export interface TickSource {
  /** newest tick of the feed, or null when there is none younger than maxAgeMs (receipt age) */
  fresh(feedId: string, maxAgeMs: number, nowMs?: number): PythTick | null;
  onTick(cb: (t: PythTick) => void): void;
  readonly stats: TickSourceStats;
}
const hex = (id: string | Buffer) => (Buffer.isBuffer(id) ? id.toString("hex") : id.replace(/^0x/, "").toLowerCase());

/** Split an SSE byte stream into the payloads of its `data:` lines. Pure; `carry` = the unterminated tail. */
export function sseDataLines(carry: string, chunk: string): { lines: string[]; carry: string } {
  const text = carry + chunk;
  const parts = text.split(/\r?\n/);
  const rest = parts.pop() ?? "";
  const lines: string[] = [];
  for (const l of parts) if (l.startsWith("data:")) lines.push(l.slice(5).trimStart());
  return { lines, carry: rest };
}
/** Decode one stream payload into ticks (one per PriceFeedMessage with an adapter-usable price). Throws on a malformed payload. */
export function parseStreamPayload(payload: string, recvMs: number): PythTick[] {
  const j = JSON.parse(payload);
  const data = j?.binary?.data;
  if (!Array.isArray(data) || data.length < 1 || typeof data[0] !== "string") throw new Error("hermes stream: unexpected payload shape");
  const out: PythTick[] = [];
  for (const b64 of data) {
    const binary = Buffer.from(b64, "base64");
    const update = parsePythAccumulatorUpdate(binary);
    for (const u of update.updates) {
      if (u.priceE6 === null || u.confE6 === null) continue;
      out.push({ feedId: u.feedId.toString("hex"), priceE6: u.priceE6, confE6: u.confE6, publishTime: Number(u.publishTime), recvMs, update, binary, feed: u });
    }
  }
  return out;
}

export interface HermesStreamOptions {
  feedIds: (string | Buffer)[];
  url?: string; apiKey?: string;
  /** reconnect when no message arrived for this long (default 5000 ms) */
  silenceMs?: number;
  log?: (line: string) => void; now?: () => number; fetchFn?: typeof fetch;
}
export class HermesStream implements TickSource {
  readonly stats: TickSourceStats = { messages: 0, ticks: 0, connects: 0, drops: 0, parseErrors: 0, lastRecvMs: 0, maxGapMs: 0 };
  private readonly ids: string[];
  private readonly latest = new Map<string, PythTick>();
  private readonly cbs: ((t: PythTick) => void)[] = [];
  private readonly log: (l: string) => void;
  private readonly now: () => number;
  private stopped = true;
  private ac: AbortController | null = null;
  private lastErr = { msg: "", atMs: 0 };
  constructor(private readonly o: HermesStreamOptions) {
    this.ids = o.feedIds.map(hex);
    this.log = (l) => (o.log ?? (() => undefined))(maskPythSecrets(l));
    this.now = o.now ?? Date.now;
  }
  onTick(cb: (t: PythTick) => void) { this.cbs.push(cb); }
  fresh(feedId: string, maxAgeMs: number, nowMs = this.now()): PythTick | null {
    const t = this.latest.get(hex(feedId));
    return t && nowMs - t.recvMs <= maxAgeMs ? t : null;
  }
  /** true while the newest message is younger than maxAgeMs */
  alive(maxAgeMs: number, nowMs = this.now()): boolean { return this.stats.lastRecvMs > 0 && nowMs - this.stats.lastRecvMs <= maxAgeMs; }
  start(): void { if (!this.stopped) return; this.stopped = false; void this.loop(); }
  stop(): void { this.stopped = true; this.ac?.abort(); }

  private note(msg: string) {
    const n = this.now();
    if (msg !== this.lastErr.msg || n - this.lastErr.atMs >= 30_000) { this.lastErr = { msg, atMs: n }; this.log(`WARNING hermes stream: ${msg.slice(0, 160)} (reconnecting; the keeper falls back to REST meanwhile)`); }
  }
  private async loop(): Promise<void> {
    let backoff = 250;
    while (!this.stopped) {
      const t0 = this.now();
      try { await this.connectOnce(); if (!this.stopped) this.note("stream ended"); } catch (e) { if (!this.stopped) this.note(String((e as Error)?.message ?? e)); }
      if (this.stopped) break;
      this.stats.drops++;
      // a connection that lived for a while resets the backoff
      backoff = this.now() - t0 > 30_000 ? 250 : Math.min(5_000, backoff * 2);
      await new Promise((r) => setTimeout(r, backoff));
    }
  }
  private async connectOnce(): Promise<void> {
    const q = this.ids.map((i) => `ids[]=0x${i}`).join("&");
    const ac = new AbortController();
    this.ac = ac;
    const silence = this.o.silenceMs ?? 5_000;
    let lastMs = this.now();
    const dog = setInterval(() => { if (this.now() - lastMs > silence) ac.abort(new Error(`silent for ${this.now() - lastMs} ms`)); }, Math.max(250, Math.floor(silence / 4)));
    try {
      const res = await (this.o.fetchFn ?? fetch)(`${this.o.url ?? HERMES_URL}/v2/updates/price/stream?${q}&encoding=base64&parsed=false`, {
        headers: { Accept: "text/event-stream", ...(this.o.apiKey ? { Authorization: `Bearer ${this.o.apiKey}` } : {}) }, signal: ac.signal,
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      this.stats.connects++;
      if (this.stats.connects > 1) this.log("hermes stream reconnected");
      const dec = new TextDecoder();
      let carry = "";
      for await (const chunk of res.body as any as AsyncIterable<Uint8Array>) {
        const r = sseDataLines(carry, dec.decode(chunk, { stream: true }));
        carry = r.carry;
        for (const line of r.lines) {
          const n = this.now();
          lastMs = n;
          try {
            const ticks = parseStreamPayload(line, n);
            this.stats.messages++;
            if (this.stats.lastRecvMs > 0 && n - this.stats.lastRecvMs > this.stats.maxGapMs) this.stats.maxGapMs = n - this.stats.lastRecvMs;
            this.stats.lastRecvMs = n;
            for (const t of ticks) {
              if (!this.ids.includes(t.feedId)) continue;
              const prev = this.latest.get(t.feedId);
              if (prev && prev.publishTime > t.publishTime) continue;   // never go back in time
              this.latest.set(t.feedId, t);
              this.stats.ticks++;
              for (const cb of this.cbs) { try { cb(t); } catch { /* consumer errors never kill the stream */ } }
            }
          } catch (e) { this.stats.parseErrors++; this.note(`bad payload: ${String((e as Error)?.message ?? e)}`); }
        }
      }
    } catch (e) {
      if (ac.signal.aborted && ac.signal.reason instanceof Error) throw ac.signal.reason;
      throw e;
    } finally { clearInterval(dog); this.ac = null; }
  }
}

/**
 * A drop-in for fetchHermesLatest (pythCheckedSource `fetchLatest`): the stream's newest tick while it is fresh, the REST
 * endpoint otherwise. `stats` counts which path served each call.
 */
export function streamOrRestLatest(stream: TickSource, o: { maxStreamAgeMs?: number; now?: () => number; rest?: typeof fetchHermesLatest } = {}) {
  const stats = { stream: 0, rest: 0 };
  const fn = async (feedIds: (string | Buffer)[], h: HermesOptions = {}) => {
    const now = (o.now ?? Date.now)();
    if (feedIds.length === 1) {
      const t = stream.fresh(hex(feedIds[0]), o.maxStreamAgeMs ?? 3_000, now);
      if (t && t.update && t.binary) { stats.stream++; return { binary: t.binary, update: t.update, fetchedMs: t.recvMs }; }
    }
    stats.rest++;
    return (o.rest ?? fetchHermesLatest)(feedIds, h);
  };
  return Object.assign(fn, { stats });
}
