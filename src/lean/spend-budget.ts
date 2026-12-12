/**
 * BUDGET GOVERNOR for the keepers' on-chain spend: one hard budget (lamports per rolling 24 h) shared by every keeper
 * process (BTC + ETH), covering EVERY transaction they send — AMM feed writes (move + heartbeat) and mark pushes
 * (Pyth post + adapter crank).
 *
 * Shared state, race-free without a lock: each keeper owns ONE file `<dir>/spend-<id>.json` (rewritten by atomic
 * rename) holding its own per-minute spend for the last 48 h; a reader sums all the files of the directory. So two
 * processes never read-modify-write the same file, a restart keeps the history, and a keeper that is down simply stops
 * adding to its file.
 *
 * Token bucket (replayed deterministically from the merged per-minute history, so every process computes the same
 * level):   capacity C = burstFrac x B,  refill rate r = (B - C) / day,  every lamport spent removes one token.
 *   => spend over ANY 24 h window <= C + r x 24 h = B   (as long as the bucket is not driven negative by MANDATORY
 *      writes: heartbeats and mark pushes are never refused — the feed is never allowed to expire to save money).
 * The bucket level L = tokens / C drives a trigger MULTIPLIER m >= 1 applied to the move triggers (AMM feed move bps and
 * mark threshold bps):
 *      L >= levelHi (0.6)  ->  m = 1                      (spend is on or under schedule: tightest quotes)
 *      L <= levelLo (0.1)  ->  m = maxMult                (spend ran ahead: fewer, larger moves)
 *      in between          ->  m = maxMult ^ ((levelHi - L) / (levelHi - levelLo))        (geometric)
 *      tokens < reserve    ->  EXHAUSTED: no move writes at all, only heartbeats (reserve = the mandatory spend of the
 *                              next `reserveMinutes`, so the liveness writes stay inside the budget)
 * Since the write rate of a random walk falls like 1 / trigger^2, the level settles where the rate equals the refill.
 *
 * Fees are MEASURED: a transaction is charged its estimate (5,000 lamports x signatures) when it is sent and the charge
 * is replaced by `meta.fee` from getTransaction once it is confirmed (FeeSettler); a transaction that never landed is
 * refunded. The stats line reports the 24 h spend, the last-hour rate projected to a day, and both in USD.
 */
import * as fs from "fs";
import * as path from "path";
import type { Connection } from "@solana/web3.js";

/** the base fee of one transaction signature */
export const LAMPORTS_PER_SIGNATURE = 5_000;

export const DEFAULT_BUDGET_SOL_PER_DAY = 0.14;
export const DEFAULT_BURST_FRAC = 0.15;
export const MINUTE_MS = 60_000, DAY_MS = 86_400_000;
const KEEP_MINUTES = 48 * 60;

export interface BudgetConfig {
  /** hard budget, lamports per rolling 24 h, across ALL keepers sharing `dir` */
  budgetLamports: number;
  /** bucket capacity as a fraction of the budget (default 0.15 = 3.6 h of budget) */
  burstFrac: number;
  levelHi: number; levelLo: number;
  /** largest trigger multiplier (default 4) */
  maxMult: number;
  /** minutes of mandatory spend kept in reserve before move writes are refused (default 30) */
  reserveMinutes: number;
}
export const DEFAULT_BUDGET_CONFIG: BudgetConfig = { budgetLamports: Math.round(DEFAULT_BUDGET_SOL_PER_DAY * 1e9), burstFrac: DEFAULT_BURST_FRAC, levelHi: 0.6, levelLo: 0.1, maxMult: 4, reserveMinutes: 30 };

/** minute index -> lamports */
export type MinuteSpend = Record<string, number>;
export interface KeeperSpendFile {
  id: string; pid: number; updatedMs: number;
  /** this keeper's MANDATORY spend rate (heartbeats + mark pushes), lamports/day, for the reserve */
  mandatoryLamportsPerDay: number;
  minutes: MinuteSpend;
  /** totals since the file was created (diagnostics) */
  totals: { lamports: number; txs: number; byKind: Record<string, { lamports: number; txs: number }> };
}
export interface BudgetSnapshot {
  tokens: number; capacity: number; level: number; multiplier: number; exhausted: boolean;
  spent24h: number; spentLastHour: number; projectedPerDay: number; mandatoryPerDay: number; reserve: number; keepers: number;
}

/** Trigger multiplier for a bucket level (pure). */
export function multiplierForLevel(level: number, c: Pick<BudgetConfig, "levelHi" | "levelLo" | "maxMult">): number {
  if (!(c.maxMult >= 1) || !(c.levelHi > c.levelLo)) throw new RangeError("multiplierForLevel: need maxMult >= 1 and levelHi > levelLo");
  if (level >= c.levelHi) return 1;
  if (level <= c.levelLo) return c.maxMult;
  return Math.pow(c.maxMult, (c.levelHi - level) / (c.levelHi - c.levelLo));
}

/**
 * Replay the token bucket over the merged per-minute spend (pure). The bucket starts FULL at the oldest minute kept
 * (or 48 h ago); each minute adds the refill (capped at the capacity) and removes that minute's spend.
 */
export function bucketFromHistory(minutes: MinuteSpend, nowMs: number, c: BudgetConfig, mandatoryPerDay = 0): BudgetSnapshot {
  const capacity = c.budgetLamports * c.burstFrac;
  const perMinute = (c.budgetLamports - capacity) / (DAY_MS / MINUTE_MS);
  const nowMin = Math.floor(nowMs / MINUTE_MS);
  // A minute AHEAD of this reader's clock (a keeper whose clock runs fast, or a charge made just after `nowMs` was read)
  // is money that was already spent: it is folded into the current minute — counted now, never dropped.
  const byMin = new Map<number, number>();
  for (const [key, val] of Object.entries(minutes)) {
    const raw = Number(key), v = Number(val);
    if (!Number.isFinite(raw) || !Number.isFinite(v)) continue;
    const k = Math.min(Math.floor(raw), nowMin);
    if (k > nowMin - KEEP_MINUTES) byMin.set(k, (byMin.get(k) ?? 0) + v);
  }
  const keys = [...byMin.keys()].sort((a, b) => a - b);
  let tokens = capacity, spent24h = 0, spentLastHour = 0;
  if (keys.length) {
    let prev = keys[0];
    for (const k of keys) {
      tokens = Math.min(capacity, tokens + perMinute * (k - prev));
      prev = k;
      const v = byMin.get(k) ?? 0;
      tokens -= v;
      if (k > nowMin - 1440) spent24h += v;
      if (k > nowMin - 60) spentLastHour += v;
    }
    // refill up to "now" (fraction of the current minute included)
    tokens = Math.min(capacity, tokens + perMinute * (nowMs / MINUTE_MS - prev));
  }
  const level = capacity > 0 ? tokens / capacity : 0;
  const reserve = (mandatoryPerDay * c.reserveMinutes) / 1440;
  return { tokens, capacity, level, multiplier: multiplierForLevel(level, c), exhausted: tokens < reserve, spent24h, spentLastHour,
    // the last hour's rate — or, for a history shorter than an hour, the rate since it began
    projectedPerDay: (spentLastHour * 1440) / (keys.length ? Math.max(1, Math.min(60, nowMs / MINUTE_MS - keys[0])) : 60), mandatoryPerDay, reserve, keepers: 0 };
}

const fileOf = (dir: string, id: string) => path.join(dir, `spend-${id.replace(/[^A-Za-z0-9_-]/g, "_")}.json`);
function readSpendFile(p: string): KeeperSpendFile | null {
  try {
    const j = JSON.parse(fs.readFileSync(p, "utf8"));
    if (typeof j?.id !== "string" || typeof j?.minutes !== "object" || j.minutes === null) return null;
    return j as KeeperSpendFile;
  } catch { return null; }
}

export interface SpendLedgerOptions {
  /** directory shared by every keeper that draws on the same budget */
  dir: string;
  /** this keeper's id (e.g. the market symbol): one file per id */
  id: string;
  config?: Partial<BudgetConfig>;
  /** this keeper's mandatory spend (heartbeats + mark pushes), lamports/day */
  mandatoryLamportsPerDay?: number;
  now?: () => number; log?: (l: string) => void;
  /** how long another keeper's file may be cached (default 1500 ms) */
  peerCacheMs?: number;
  /** dry run: account in memory only, never touch the shared directory */
  memoryOnly?: boolean;
}
/** One keeper's view of the shared budget: charges its own spend, reads everybody's. Never throws. */
export class SpendLedger {
  readonly cfg: BudgetConfig;
  private readonly now: () => number;
  private readonly log: (l: string) => void;
  private readonly file: string;
  private mine: KeeperSpendFile;
  private dirty = false; private lastWriteMs = 0;
  private peers: { atMs: number; files: KeeperSpendFile[] } = { atMs: 0, files: [] };
  private lastState = "";
  private latched = false;
  constructor(private readonly o: SpendLedgerOptions) {
    this.cfg = { ...DEFAULT_BUDGET_CONFIG, ...(o.config ?? {}) };
    if (!(this.cfg.budgetLamports > 0) || !(this.cfg.burstFrac > 0 && this.cfg.burstFrac < 1)) throw new RangeError("SpendLedger: budgetLamports must be > 0 and burstFrac in (0, 1)");
    this.now = o.now ?? Date.now;
    this.log = o.log ?? (() => undefined);
    this.file = fileOf(o.dir, o.id);
    if (!o.memoryOnly) fs.mkdirSync(o.dir, { recursive: true });
    const prev = o.memoryOnly ? null : readSpendFile(this.file);
    this.mine = prev && prev.id === o.id ? prev : { id: o.id, pid: process.pid, updatedMs: this.now(), mandatoryLamportsPerDay: 0, minutes: {}, totals: { lamports: 0, txs: 0, byKind: {} } };
    this.mine.pid = process.pid;
    this.mine.mandatoryLamportsPerDay = o.mandatoryLamportsPerDay ?? this.mine.mandatoryLamportsPerDay ?? 0;
    if (!this.mine.totals) this.mine.totals = { lamports: 0, txs: 0, byKind: {} };
    this.dirty = true;
    this.flush(true);
  }
  setMandatory(lamportsPerDay: number) { if (lamportsPerDay !== this.mine.mandatoryLamportsPerDay) { this.mine.mandatoryLamportsPerDay = lamportsPerDay; this.dirty = true; } }

  /** Charge `lamports` (may be negative: a settlement correction / refund) to the minute of `atMs`. `txs` = transactions it stands for. */
  charge(kind: string, lamports: number, txs = 1, atMs = this.now()): void {
    if (!Number.isFinite(lamports) || lamports === 0 && txs === 0) return;
    const k = String(Math.floor(atMs / MINUTE_MS));
    this.mine.minutes[k] = Math.max(0, (this.mine.minutes[k] ?? 0) + lamports);
    const t = this.mine.totals;
    t.lamports += lamports; t.txs += txs;
    const b = (t.byKind[kind] ??= { lamports: 0, txs: 0 });
    b.lamports += lamports; b.txs += txs;
    this.dirty = true;
    this.flush(false);
  }
  /** Persist (atomic rename); at most once a second unless forced. */
  flush(force: boolean): void {
    if (this.o.memoryOnly || !this.dirty) return;
    const n = this.now();
    if (!force && n - this.lastWriteMs < 1_000) return;
    const cut = Math.floor(n / MINUTE_MS) - KEEP_MINUTES;
    for (const k of Object.keys(this.mine.minutes)) if (Number(k) <= cut) delete this.mine.minutes[k];
    this.mine.updatedMs = n;
    try {
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.mine));
      fs.renameSync(tmp, this.file);
      this.dirty = false; this.lastWriteMs = n;
    } catch (e) { this.log(`WARNING budget: cannot write ${this.file}: ${String((e as Error)?.message ?? e).slice(0, 100)}`); }
  }
  private peerFiles(): KeeperSpendFile[] {
    if (this.o.memoryOnly) return [];
    const n = this.now();
    if (n - this.peers.atMs < (this.o.peerCacheMs ?? 1_500)) return this.peers.files;
    const files: KeeperSpendFile[] = [];
    try {
      for (const f of fs.readdirSync(this.o.dir)) {
        if (!/^spend-.*\.json$/.test(f) || path.join(this.o.dir, f) === this.file) continue;
        const j = readSpendFile(path.join(this.o.dir, f));
        if (j) files.push(j);
      }
    } catch { /* unreadable directory = no peers */ }
    this.peers = { atMs: n, files };
    return files;
  }
  /** The shared budget as seen now (own spend from memory, the other keepers' from their files). */
  snapshot(): BudgetSnapshot {
    const n = this.now();
    const merged: MinuteSpend = { ...this.mine.minutes };
    const peers = this.peerFiles();
    let mandatory = this.mine.mandatoryLamportsPerDay;
    for (const p of peers) {
      for (const [k, v] of Object.entries(p.minutes)) merged[k] = (merged[k] ?? 0) + (Number(v) || 0);
      // a keeper that stopped reporting (10 min) no longer needs a reserve
      if (n - p.updatedMs < 10 * MINUTE_MS) mandatory += Number(p.mandatoryLamportsPerDay) || 0;
    }
    const s = bucketFromHistory(merged, n, this.cfg, mandatory);
    s.keepers = 1 + peers.length;
    // hysteresis: once exhausted, stay exhausted until the bucket holds 1.5 x the reserve (no flapping at the boundary)
    if (s.exhausted) this.latched = true; else if (this.latched) { if (s.tokens >= 1.5 * s.reserve) this.latched = false; else s.exhausted = true; }
    const state = s.exhausted ? "exhausted" : s.multiplier > 1.001 ? "raised" : "ok";
    if (state !== this.lastState) {
      if (state === "exhausted") this.log(`ALARM BUDGET EXHAUSTED: ${(s.spent24h / 1e9).toFixed(5)} SOL spent in the last 24 h against ${(this.cfg.budgetLamports / 1e9).toFixed(5)}; ONLY heartbeat writes until the bucket refills (quotes may be stale by more than the trigger)`);
      else if (state === "raised") this.log(`budget: spend is ahead of schedule (bucket ${(s.level * 100).toFixed(0)}%): move triggers x${s.multiplier.toFixed(2)}`);
      else if (this.lastState) this.log(`budget: back on schedule (bucket ${(s.level * 100).toFixed(0)}%): move triggers x1`);
      this.lastState = state;
    }
    return s;
  }
  get totals() { return this.mine.totals; }
  /** One line for the stats log. `solUsd` only converts for display. */
  line(solUsd: number): string {
    const s = this.snapshot(), B = this.cfg.budgetLamports;
    const sol = (x: number) => (x / 1e9).toFixed(5);
    const t = this.mine.totals;
    return `budget ${sol(B)} SOL/day ($${((B / 1e9) * solUsd).toFixed(2)}) shared by ${s.keepers} keeper(s): spent 24h ${sol(s.spent24h)} SOL, last hour ${sol(s.spentLastHour)} -> projected ${sol(s.projectedPerDay)} SOL/day ` +
      `($${((s.projectedPerDay / 1e9) * solUsd).toFixed(2)}/day at $${solUsd}/SOL), bucket ${(s.level * 100).toFixed(0)}% trigger x${s.multiplier.toFixed(2)}${s.exhausted ? " EXHAUSTED" : ""}; ` +
      `this keeper: ${t.txs} txs ${sol(t.lamports)} SOL ${JSON.stringify(Object.fromEntries(Object.entries(t.byKind).map(([k, v]) => [k, `${v.txs}tx/${v.lamports}`])))}`;
  }
}

/**
 * Replace the estimated charge of a sent transaction by its MEASURED fee (getTransaction meta.fee), off the hot path.
 * A transaction that the RPC answered "not found" for (getTransaction = null) on its last try is treated as never
 * landed and refunded. A lookup that FAILED (timeout, 429, 5xx) proves nothing (#138.3): when the last try failed the
 * estimate stays charged and the transaction is counted as `unresolved`.
 */
export class FeeSettler {
  readonly stats = { settled: 0, notLanded: 0, unresolved: 0, estimated: 0, actual: 0, pending: 0 };
  private queue: { sig: string; kind: string; estimate: number; atMs: number; tries: number; nextMs: number }[] = [];
  private running = false;
  constructor(private readonly o: { conn: Connection; ledger: SpendLedger; now?: () => number; maxTries?: number; retryMs?: number; rpcTimeoutMs?: number }) {}
  /** `estimate` lamports were already charged to the ledger for `sig` at `atMs`. */
  add(sig: string, kind: string, estimate: number, atMs: number): void {
    this.queue.push({ sig, kind, estimate, atMs, tries: 0, nextMs: (this.o.now ?? Date.now)() + 1_500 });
    this.stats.pending = this.queue.length;
    void this.pump();
  }
  /** Settle everything that is due; resolves when the queue is empty or nothing is due yet. */
  async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const now = this.o.now ?? Date.now;
      for (;;) {
        const i = this.queue.findIndex((q) => q.nextMs <= now());
        if (i < 0) break;
        const q = this.queue[i];
        let fee: number | null = null, failed = false;
        try {
          const tx = await Promise.race([
            this.o.conn.getTransaction(q.sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }),
            new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), this.o.rpcTimeoutMs ?? 4_000)),
          ]);
          if (tx?.meta) fee = tx.meta.fee;
        } catch { failed = true; /* retry */ }
        if (fee !== null) {
          this.queue.splice(i, 1);
          this.stats.settled++; this.stats.estimated += q.estimate; this.stats.actual += fee;
          if (fee !== q.estimate) this.o.ledger.charge(q.kind, fee - q.estimate, 0, q.atMs);
        } else if (++q.tries >= (this.o.maxTries ?? 6)) {
          this.queue.splice(i, 1);
          if (failed) this.stats.unresolved++;                      // outcome unknown: keep the estimate charged
          else {
            this.stats.notLanded++;
            this.o.ledger.charge(q.kind, -q.estimate, -1, q.atMs);   // never landed: nothing was paid
          }
        } else q.nextMs = now() + (this.o.retryMs ?? 5_000);
        this.stats.pending = this.queue.length;
      }
    } finally {
      this.running = false;
      if (this.queue.length) setTimeout(() => void this.pump(), 1_000).unref?.();
    }
  }
  /** wait (bounded) until every queued transaction is settled — used at shutdown and by tests */
  async drain(timeoutMs = 60_000): Promise<void> {
    const t0 = Date.now();
    while (this.queue.length && Date.now() - t0 < timeoutMs) { await this.pump(); if (this.queue.length) await new Promise((r) => setTimeout(r, 500)); }
  }
  line(): string {
    const s = this.stats;
    return `fees measured from ${s.settled} landed txs: ${s.actual} lamports actual vs ${s.estimated} estimated; ${s.notLanded} never landed (refunded), ${s.unresolved} unresolved (lookup failed: estimate kept), ${s.pending} pending`;
  }
}
