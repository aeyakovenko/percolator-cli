/** OFFLINE model of the liquidator's slice loop (no RPC, no key): the round-5 2x SHORT prize position walked through an
 *  adverse run of the mark, on the keeper's own exact simulation (src/lean/liquidator.ts planTakeoverSlice — the same
 *  code path the keeper uses to size a slice). For each takeover capital it prints
 *    slice    what one Liquidate takes at the liquidation point (% of the position)
 *    reach    how far past the liquidation point the mark may be when the keeper acts (bps; beyond it no slice of this
 *             capital restores the victim, Program.lean:1916-1923), and the slots the mark needs for that at top speed
 *    run      the mark runs at SPEED bps per slot, the keeper completes one cycle (takeover + unload) every CYCLE slots:
 *             slices taken, units handed to the AMM, where it ends (victim healthy / AMM cap reached / lost the race)
 *  Env: PRIZE_USD=694.20 LEVERAGE=2 MARK=100 IM_BPS=2000 MM_BPS=1000 LIQ_FEE_BPS=50 MAX_MOVE_BPS=5 SAFETY_BPS=100
 *       CAPITALS=19,38,57,76,139,278  CYCLES=13,25,50 (slots)  SPEEDS=2.5,1,0.25 (bps per slot)  RUN_TO_PCT=55
 *       AMM_CAP_PCT=50 (the AMM's inventory cap in % of the position; 0 = no cap)
 *  npx tsx scripts/_lean-takeover-model.ts */
import { ADL_ONE, K_ZERO, SIDE, STATUS } from "../src/lean/constants.js";
import { marginWithFloor, evaluateLeg, planTakeoverSlice, sliceReachBps, slotsToMoveBps, legNotional, type MktState, type PflState, type LegState } from "../src/lean/liquidator.js";

const env = (k: string, d: string) => process.env[k] ?? d;
const usd = (s: string) => BigInt(Math.round(Number(s) * 1e6));
const U = (x: bigint) => (Number(x) / 1e6).toFixed(2);
const PRIZE = usd(env("PRIZE_USD", "694.20")), LEV = BigInt(env("LEVERAGE", "2")), MARK0 = usd(env("MARK", "100"));
const IM = BigInt(env("IM_BPS", "2000")), MM = BigInt(env("MM_BPS", "1000")), FEE = BigInt(env("LIQ_FEE_BPS", "50")), MOVE = BigInt(env("MAX_MOVE_BPS", "5")), SAFETY = BigInt(env("SAFETY_BPS", "100"));
const CAPS = env("CAPITALS", "19,38,57,76,139,278").split(",").map(usd), CYCLES = env("CYCLES", "13,25,50").split(",").map(Number), SPEEDS = env("SPEEDS", "2.5,1,0.25").split(",").map(Number);
const RUN_TO = Number(env("RUN_TO_PCT", "55")), CAP_PCT = Number(env("AMM_CAP_PCT", "50"));
const QTY = (PRIZE * LEV * 1_000_000n) / MARK0, KS = 10_000n;

function fresh(): { m: MktState; v: PflState } {
  const m: MktState = { abi: "v2", key: "M", marketId: 1n, status: STATUS.ACTIVE, markPrice: MARK0, lastOracleSlot: 0n, maxStaleness: 1_000_000_000n, lastRampSlot: 0n, imBps: IM, mmBps: MM, liqFeeBps: FEE, maxMoveBps: MOVE, minMm: 1_000_000n, maxFrontBps: 5000n,
    realizedPool: 0n, insurance: PRIZE, insFronted: 0n, totalPosPnl: 0n, oiLong: QTY, oiShort: QTY, rawBasisLong: QTY, rawBasisShort: QTY, adlLong: ADL_ONE, adlShort: ADL_ONE, kLong: K_ZERO, kShort: K_ZERO, deficitMode: 0,
    windDownSlot: 0n, exitWindow: 10n, activeLegs: 2n, buffer: PRIZE, cumFronted: 0n, cumRepaid: 0n, cumBadDebtPaid: 0n };
  const mm = marginWithFloor(QTY, MARK0, MM, m.minMm), im = marginWithFloor(QTY, MARK0, IM, m.minMm);
  const leg: LegState = { index: 0, side: SIDE.SHORT, market: "M", marketId: 1n, rawBasis: QTY, entryK: m.kShort, posPnl: 0n, cachedMm: mm, cachedIm: im, lastRefreshSlot: 0n, lockedMm: mm, bankruptMark: 0 };
  return { m, v: { key: "V", owner: "o", dex: "d", capital: PRIZE - mm, totalLockedMm: mm, totalMm: mm, totalIm: im, legs: [leg] } };
}
const liq = (c: bigint): PflState => ({ key: "L", owner: "l", dex: "d", capital: c, totalLockedMm: 0n, totalMm: 0n, totalIm: 0n, legs: [] });
/** move the mark by `bpsE2` hundredths of a bp of the current mark (K moves with it) */
function move(m: MktState, bpsE2: bigint) { const d = (m.markPrice * bpsE2) / 1_000_000n; m.markPrice += d; m.kLong += d * KS; m.kShort -= d * KS; }
const mapOf = (m: MktState) => new Map([[m.key, m]]);

// ---- the liquidation point
const base = fresh();
let step = 0n;
while (!evaluateLeg(base.v, 0, mapOf(base.m), ++step).liq.liquidatable) move(base.m, 100n);
const liqPct = Number(((base.m.markPrice - MARK0) * 1_000_000n) / MARK0) / 10_000, N = legNotional(base.m, base.v.legs[0]), imFull = marginWithFloor(QTY, base.m.markPrice, IM, 1_000_000n);
console.log(`${LEV}x short of a $${U(PRIZE)} portfolio (${QTY} units at $${U(MARK0)}), IM ${IM} / MM ${MM} / liqFee ${FEE} / maxMove ${MOVE} bps, safety ${SAFETY} bps`);
console.log(`liquidatable at +${liqPct.toFixed(2)}% (mark $${U(base.m.markPrice)}): notional $${U(N)}, whole-leg takeover IM $${U(imFull)}; untouched it has bad debt from +${(100 / Number(LEV)).toFixed(0)}% on; top mark speed ${Number(MOVE) / 2} bps per slot`);
console.log(`\ncapital   % of IM  slice at the liquidation point   reach past it          cure window at top speed`);
for (const c of CAPS) {
  const p = planTakeoverSlice(base.v, 0, mapOf(base.m), liq(c), step, { slice: true, safetyBps: SAFETY });
  const reach = sliceReachBps({ capital: c, notional: N, imBps: IM, mmBps: MM, liqFeeBps: FEE, safetyBps: SAFETY });
  console.log(`$${U(c).padStart(7)}  ${(Number((c * 10_000n) / imFull) / 100).toFixed(1).padStart(6)}%  ${p.feasible ? `${p.full ? "whole leg" : `${(Number((p.rawClose * 10_000n) / QTY) / 100).toFixed(2)}% (${p.rawClose} units)`}`.padEnd(30) : p.reason.padEnd(30)}  ${String(reach).padStart(5)} bps of the mark   ${slotsToMoveBps(reach, MOVE)} slots (~${(Number(slotsToMoveBps(reach, MOVE)) * 0.4).toFixed(0)} s)`);
}

// ---- runs
console.log(`\nRUN to +${RUN_TO}% from entry; AMM inventory cap ${CAP_PCT ? `${CAP_PCT}% of the position` : "none"}; the slice is unloaded within the cycle while the AMM has room, else it is kept`);
console.log(`capital   speed bps/slot  cycle slots  slices  to the AMM  kept   victim at the end                          first trouble`);
for (const c of CAPS) for (const sp of SPEEDS) for (const cyc of CYCLES) {
  const { m, v: v0 } = fresh();
  let v = v0, l = liq(c), slot = 1n, slices = 0, toAmm = 0n, trouble = "";
  const cap = CAP_PCT ? (QTY * BigInt(Math.round(CAP_PCT * 100))) / 10_000n : -1n;
  const perCycle = BigInt(Math.round(sp * cyc * 100));
  // start one cycle before the liquidation point
  move(m, BigInt(Math.round((liqPct - 0.5) * 10_000)));
  while (Number(((m.markPrice - MARK0) * 10_000n) / MARK0) / 100 < RUN_TO) {
    move(m, perCycle); slot += BigInt(cyc);
    if (v.legs[0].side === SIDE.FLAT) break;
    const e = evaluateLeg(v, 0, mapOf(m), slot);
    if (e.liq.settle.badDebt > 0n) { trouble ||= `BANKRUPT at +${(Number(((m.markPrice - MARK0) * 10_000n) / MARK0) / 100).toFixed(2)}% (bad debt $${U(e.liq.settle.badDebt)}: the buffer pays)`; break; }
    if (!e.liq.liquidatable) continue;
    const p = planTakeoverSlice(v, 0, mapOf(m), l, slot, { slice: true, safetyBps: SAFETY });
    if (!p.feasible) { trouble ||= `${p.reason} at +${(Number(((m.markPrice - MARK0) * 10_000n) / MARK0) / 100).toFixed(2)}%`; continue; }
    slices++; v = p.sim.portfolio; Object.assign(m, p.sim.markets.get("M")!);
    if (cap < 0n || toAmm + p.rawClose <= cap) { toAmm += p.rawClose; l = liq(c); }   // unloaded: flat again, same capital (costs ignored)
    else { l = p.liqAfter; trouble ||= `AMM cap reached at +${(Number(((m.markPrice - MARK0) * 10_000n) / MARK0) / 100).toFixed(2)}%: slice kept`; }
  }
  const leg = v.legs[0], e = leg.side === SIDE.FLAT ? null : evaluateLeg(v, 0, mapOf(m), slot);
  const end = !e ? "flat" : e.liq.settle.badDebt > 0n ? "BANKRUPT" : `${(Number((leg.rawBasis * 10_000n) / QTY) / 100).toFixed(1)}% left, eq $${U(e.liq.eq)} vs MM $${U(e.liq.mm)}${e.liq.liquidatable ? " (UNDER MM)" : ""}`;
  const kept = l.legs[0]?.rawBasis ?? 0n;
  console.log(`$${U(c).padStart(7)}  ${String(sp).padStart(6)}          ${String(cyc).padStart(4)}       ${String(slices).padStart(4)}   ${(Number((toAmm * 10_000n) / QTY) / 100).toFixed(1).padStart(5)}%     ${(Number((kept * 10_000n) / QTY) / 100).toFixed(1).padStart(4)}%  ${end.padEnd(42)} ${trouble || "-"}`);
}
