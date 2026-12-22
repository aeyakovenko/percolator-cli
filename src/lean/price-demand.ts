/** PRICE DEMAND: the oracle keepers push the price only to keep the market open (liveness) and while a LIQUIDATION needs it.
 *
 *  An oracle push moves the mark by at most maxMoveBps, however long the last push is ago, and the program judges a
 *  portfolio at the mark. So with few pushes the mark is far from the real price, and somebody has to notice that a
 *  portfolio is under its maintenance margin at the REAL price. That is `priceDemand`, run by the liquidator, which reads
 *  every portfolio anyway:
 *    keeper  -> price-<market>.json    the trusted price it sees (every tick)
 *    liquidator -> demand-<market>.json   whether this market has to be pushed, and why (every tick)
 *  FAIL-SAFE: with a missing or old file the answer is "push": the keeper then works as it did without this mode. */
import * as fs from "fs";
import * as path from "path";
import { SIDE, STATUS } from "./constants.js";
import { projectOracleK } from "./core-math.js";
import { evaluatePortfolio, openLegStates, legNotional, type MktState, type PflState } from "./liquidator.js";

export interface PriceDemandOpts {
  /** start this early: the portfolio is within `leadBps` of its notional of its maintenance margin at the real price ... */
  leadBps?: bigint;
  /** ... plus this share (percent) of the distance between mark and price, because the mark needs time to get there */
  gapSharePct?: bigint;
  /** the markets we push. A missing price of one of these means "push"; any other market counts at its own mark, so that
   *  nobody can make us push for a market that is not ours. Default: every market. */
  targets?: ReadonlySet<string>;
}
export const DEFAULT_DEMAND_LEAD_BPS = 25n;
export const DEFAULT_DEMAND_GAP_SHARE_PCT = 25n;
/** a file older than this is not trusted (the other process is gone or stuck) */
export const DEMAND_MAX_AGE_MS = 60_000;
export const PRICE_MAX_AGE_MS = 30_000;

/** The market as it is once its mark has reached `price` (no funding), with a fresh oracle. */
export function marketAtPrice(m: MktState, price: bigint, curSlot: bigint): MktState {
  return { ...m, ...projectOracleK(m, price), markPrice: price, lastOracleSlot: curSlot > 0n ? curSlot - 1n : 0n };
}

const ACTIVE = STATUS.ACTIVE;
/**
 * The markets whose price has to be pushed, with the reason. Pure.
 * A portfolio needs the price of ALL its markets when it is at or near its maintenance margin at the real prices, or is
 * liquidatable at the current marks (then the marks must be right before somebody acts on them).
 * `prices`: the real price per market. `holding`: our own takeover portfolios; an open leg there is still to be unloaded,
 * and the AMM takes it only at a fresh price.
 */
export function priceDemand(pfls: readonly PflState[], markets: ReadonlyMap<string, MktState>, prices: ReadonlyMap<string, bigint>, curSlot: bigint, o: PriceDemandOpts = {}, holding: readonly PflState[] = []): Map<string, { why: string; urgent: boolean }> {
  const lead = o.leadBps ?? DEFAULT_DEMAND_LEAD_BPS, share = o.gapSharePct ?? DEFAULT_DEMAND_GAP_SHARE_PCT;
  const real = new Map<string, MktState>(), now = new Map<string, MktState>();
  for (const [k, m] of markets) {
    const p = m.status === ACTIVE ? prices.get(k) : undefined;
    now.set(k, m.status === ACTIVE ? { ...m, lastOracleSlot: curSlot > 0n ? curSlot - 1n : 0n } : m);
    real.set(k, p === undefined ? now.get(k)! : marketAtPrice(m, p, curSlot));
  }
  const out = new Map<string, { why: string; urgent: boolean }>();
  const add = (k: string, why: string, urgent: boolean) => { if (!out.has(k) || (urgent && !out.get(k)!.urgent)) out.set(k, { why, urgent }); };
  for (const p of pfls) {
    const legs = openLegStates(p).filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n && markets.get(l.market)?.status === ACTIVE);
    if (!legs.length) continue;
    const who = p.key.slice(0, 6);
    let why: string | null = null, urgent = true;
    if (legs.some((l) => !prices.has(l.market) && (!o.targets || o.targets.has(l.market)))) { why = `${who}: no price for one of its markets`; urgent = false; }
    if (!why) {
      // room that has to be left at the real price
      let room = 0n;
      for (const l of legs) {
        const m = markets.get(l.market)!, r = real.get(l.market)!;
        const d = r.markPrice > m.markPrice ? r.markPrice - m.markPrice : m.markPrice - r.markPrice;
        const gapBps = m.markPrice > 0n ? (d * 10_000n) / m.markPrice : 0n;
        room += (legNotional(r, l) * (lead + (gapBps * share) / 100n)) / 10_000n;
      }
      for (const e of evaluatePortfolio(p, real, curSlot)) {
        if (markets.get(e.market)?.status !== ACTIVE) continue;
        if (e.liq.err === "adlHaircutActive") continue;   // a dead leg: no liquidation exists for it, whatever the price
        if (e.blocked) { why = `${who}: cannot be judged (${e.blocked})`; urgent = false; continue; }
        if (e.liq.liquidatable) { why = `${who}: under its margin at the real price`; urgent = true; break; }
        if (e.liq.eq < e.liq.mm + room) { why = `${who}: near its margin at the real price`; urgent = true; break; }
      }
    }
    if (!why && evaluatePortfolio(p, now, curSlot).some((e) => markets.get(e.market)?.status === ACTIVE && e.liq.liquidatable)) why = `${who}: liquidatable at the current mark`;
    if (why) for (const l of legs) add(l.market, why, urgent);
  }
  for (const p of holding) for (const l of openLegStates(p)) if (l.rawBasis > 0n) add(l.market, `${p.key.slice(0, 6)}: a taken-over position is still held`, true);
  if (o.targets) for (const k of [...out.keys()]) if (!o.targets.has(k)) out.delete(k);
  return out;
}

// ---------------------------------------------------------------- the two files
export const demandDir = (home: string, program: string) => path.join(home, ".cache", "lean-price-demand", program);
const priceFile = (dir: string, market: string) => path.join(dir, `price-${market}.json`);
const demandFile = (dir: string, market: string) => path.join(dir, `demand-${market}.json`);
function put(file: string, v: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(v)); fs.renameSync(`${file}.${process.pid}.tmp`, file);
}
const get = (file: string): any => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const fresh = (ms: unknown, nowMs: number, maxAge: number) => typeof ms === "number" && nowMs - ms <= maxAge && ms - nowMs <= 5_000;

export const writePrice = (dir: string, market: string, priceE6: bigint, nowMs: number) => put(priceFile(dir, market), { priceE6: priceE6.toString(), ms: nowMs });
export function readPrice(dir: string, market: string, nowMs: number, maxAgeMs = PRICE_MAX_AGE_MS): bigint | null {
  const j = get(priceFile(dir, market));
  if (!j || !fresh(j.ms, nowMs, maxAgeMs) || typeof j.priceE6 !== "string" || !/^[1-9][0-9]*$/.test(j.priceE6)) return null;
  return BigInt(j.priceE6);
}
/** `urgent`: a liquidation is the reason (the hourly brake must not hold it back); false for the fail-safe reasons */
export interface Demand { want: boolean; why: string; urgent: boolean }
export const writeDemand = (dir: string, market: string, d: Demand, nowMs: number) => put(demandFile(dir, market), { ...d, ms: nowMs });
export function readDemand(dir: string, market: string, nowMs: number, maxAgeMs = DEMAND_MAX_AGE_MS): Demand {
  const j = get(demandFile(dir, market));
  if (!j || typeof j.want !== "boolean") return { want: true, why: "no word from the liquidator", urgent: false };
  if (!fresh(j.ms, nowMs, maxAgeMs)) return { want: true, why: `the liquidator is silent for ${Math.round((nowMs - Number(j.ms)) / 1000)}s`, urgent: false };
  return { want: j.want, why: String(j.why ?? ""), urgent: j.urgent === true };
}
