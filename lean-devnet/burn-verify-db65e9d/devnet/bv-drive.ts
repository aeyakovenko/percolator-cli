/** DEVNET ONLY. The PRICE DRIVER of the round-9 core-upgrade liquidation rehearsal: it stands in for the two Pyth quote
 *  keepers on mirror 3 (whose feeds are mock_pyth accounts: scripts/_r9-liq9-mock.ts). Long-running; lock file
 *  <R9_SCRATCH>/driver.lock holds its pid.
 *
 *  Every iteration: ONE read of markets / dex / vault / feeds / every watched portfolio (conservation V == SPL == C + I +
 *  R + F + B, every change of a leg / buffer / insFronted / counters / adl / status is logged), then ONE transaction
 *  [write BTC feed, adapter Crank BTC, write ETH feed, adapter Crank ETH]. The feed leads the mark by at most LEAD bps
 *  toward the goal (the mark follows under the core's own clamp, as it follows Pyth); at the goal the feeds are kept
 *  fresh every HOLD_MS.
 *  Control file <R9_SCRATCH>/targets.json (re-read every iteration; written by `_r9-liq9-bed.ts goto`):
 *     { "BTC": <pct from the initial price>, "ETH": <pct>, "ms": 450, "leadBps": 5, "pause": false, "label": "..." }
 *  `pause`: nothing is written or cranked (feeds and marks age). */
import { ComputeBudgetProgram, Transaction } from "@solana/web3.js";
import * as fs from "fs";
import { PYTH_FEED_IDS, SIDE, adapterCrank } from "../../../src/lean/index.js";
import { U, sleep, loadKp } from "../../../scripts/_lean-lib.js";
// burn-verify copy of scripts/_r9-liq9-drive.ts: the feed WRITE (mock_pyth = the Pyth-publisher stand-in, signed by the
// funder as the feed's writer) and the adapter CRANK (permissionless; paid + signed by the FRESH cranker key
// <R9_KEY_DIR>/bv-cranker.json) are TWO transactions, so no post-burn adapter / core transaction carries the funder's key.
const cranker = loadKp(`${process.env.R9_KEY_DIR}/bv-cranker.json`);
import { clusterClock, mockPythWrite } from "../../../scripts/_r9-liq9-mock.js";
import { ADP, CFG, FEED, MK, O, OUT, P, P0, SCRATCH, SYMS, TARGETS_PATH, conn, devnet, fmtPct, funder, marketLine, portfolioLine, say, snapshot, symOf, sideName, type Snap } from "../../../scripts/_r9-liq9-lib.js";

const LOCK = `${SCRATCH}/driver.lock`, STATS = `${OUT}/driver-stats.json`;
if (fs.existsSync(LOCK)) { const pid = Number(fs.readFileSync(LOCK, "utf8")); try { process.kill(pid, 0); console.error(`driver already runs (pid ${pid})`); process.exit(3); } catch { /* stale */ } }
fs.writeFileSync(LOCK, String(process.pid));
let stop = false;
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => { stop = true; });
const stats: any = fs.existsSync(STATS) ? JSON.parse(fs.readFileSync(STATS, "utf8")) : { iterations: 0, conservationOk: 0, conservationBad: 0, sent: 0, readErrors: 0 };
const targets = (): any => { try { return JSON.parse(fs.readFileSync(TARGETS_PATH, "utf8")); } catch { return {}; } };

let prev: Snap | null = null, lastLabel = "";
function events(s: Snap): string[] {
  const ev: string[] = [];
  if (!prev) return ev;
  for (const x of SYMS) {
    const a = prev.mk[x], b = s.mk[x];
    if (a.statusName !== b.statusName) ev.push(`${x} MARKET status ${a.statusName} -> ${b.statusName}`);
    if (a.buffer !== b.buffer || a.cumBadDebtPaid !== b.cumBadDebtPaid) ev.push(`${x} BUFFER $${U(a.buffer)} -> $${U(b.buffer)} (cumBadDebtPaid $${U(a.cumBadDebtPaid)} -> $${U(b.cumBadDebtPaid)})`);
    if (a.insFronted !== b.insFronted || a.cumFronted !== b.cumFronted || a.cumRepaid !== b.cumRepaid) ev.push(`${x} insFronted $${U(a.insFronted)} -> $${U(b.insFronted)} (cumFronted $${U(a.cumFronted)} -> $${U(b.cumFronted)}, cumRepaid $${U(a.cumRepaid)} -> $${U(b.cumRepaid)}; insFronted + cumRepaid ${b.insFronted + b.cumRepaid === b.cumFronted ? "==" : "!="} cumFronted; insurance $${U(a.insurance)} -> $${U(b.insurance)})`);
    if (a.adlLong !== b.adlLong || a.adlShort !== b.adlShort) ev.push(`${x} ADL long ${a.adlLong} -> ${b.adlLong}, short ${a.adlShort} -> ${b.adlShort} (oi L ${b.oiLong} S ${b.oiShort}; raw L ${b.rawBasisLong} S ${b.rawBasisShort})`);
  }
  for (const n of Object.keys(s.pf)) {
    const a = prev.pf[n], b = s.pf[n];
    if (!a || !b) { if (!!a !== !!b) ev.push(`portfolio ${n} ${b ? "appeared" : "is gone"}`); continue; }
    const legKey = (p: typeof a) => p.st.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n).map((l) => `${symOf(l.market)} ${sideName(l.side)} ${l.rawBasis}`).join(", ") || "flat";
    if (legKey(a) !== legKey(b)) ev.push(`${n} legs [${legKey(a)}] -> [${legKey(b)}] (capital $${U(a.st.capital)} -> $${U(b.st.capital)}, lockedMm $${U(a.st.totalLockedMm)} -> $${U(b.st.totalLockedMm)})`);
    for (const e of b.ev) {
      const pe = a.ev.find((y) => y.legIndex === e.legIndex && y.market === e.market);
      const tag = (y: typeof e | undefined) => (!y ? "-" : y.liq.liquidatable ? (y.liq.settle.badDebt > 0n ? "BANKRUPT" : "LIQUIDATABLE") : "healthy");
      if (tag(pe) !== tag(e)) ev.push(`${n} ${symOf(e.market)} ${sideName(e.side)} leg is ${tag(e)} (was ${tag(pe)}): after the siblings' refresh eq $${U(e.liq.eq)} vs MM $${U(e.liq.mm)}, unsettled $${U(e.pnl)}${e.liq.settle.badDebt > 0n ? `, bad debt $${U(e.liq.settle.badDebt)}` : ""}`);
    }
  }
  return ev;
}
const at = (s: Snap) => `BTC ${fmtPct(s.pct.BTC)} ETH ${fmtPct(s.pct.ETH)} slot ${s.slot}`;

(async () => {
  await devnet();
  say(`driver pid ${process.pid}: markets BTC ${MK("BTC").toBase58()} / ETH ${MK("ETH").toBase58()}, feeds ${FEED("BTC").toBase58()} / ${FEED("ETH").toBase58()} (mock_pyth), control ${TARGETS_PATH}`);
  let bh = { hash: "", atMs: 0 }, nonce = 0, lastSendMs = 0, lastSummaryMs = 0;
  while (!stop) {
    const it = Date.now(), t = targets(), ms = Number(t.ms ?? 450), lead = BigInt(t.leadBps ?? 5), holdMs = Number(t.holdMs ?? 2500);
    let s: Snap;
    try { s = await snapshot(); } catch (e) { stats.readErrors++; say(`read failed: ${String((e as Error).message).slice(0, 160)}`); await sleep(1000); continue; }
    stats.iterations++;
    if (s.cons.ok) stats.conservationOk++; else { stats.conservationBad++; say(`CONSERVATION DEVIATION @slot ${s.slot}: ${s.cons.line}`); }
    if ((t.label ?? "") !== lastLabel) { lastLabel = t.label ?? ""; say(`TARGET ${JSON.stringify(t)} at ${at(s)}`); }
    for (const e of events(s)) say(`${at(s)}: ${e} | conservation ${s.cons.ok ? "OK" : "DEVIATION"}`);
    prev = s;
    if (Date.now() - lastSummaryMs > 30_000) {
      lastSummaryMs = Date.now();
      say(`${at(s)} | feeds $${U(s.feed.BTC)} / $${U(s.feed.ETH)} | ${Object.keys(s.pf).map((n) => { const p = s.pf[n]; return p ? `${n} $${U(p.st.capital + p.st.totalLockedMm)} [${p.st.legs.filter((l) => l.rawBasis > 0n && l.side !== SIDE.FLAT).map((l) => `${symOf(l.market)} ${sideName(l.side)} ${l.rawBasis}`).join(", ")}]` : `${n} -`; }).join(" | ")} | buffers $${U(s.mk.BTC.buffer)} / $${U(s.mk.ETH.buffer)} insFronted $${U(s.mk.BTC.insFronted)} / $${U(s.mk.ETH.insFronted)} | conservation ${stats.conservationOk} ok / ${stats.conservationBad} bad | ${s.cons.line}`);
      fs.writeFileSync(STATS, JSON.stringify({ ...stats, at: new Date().toISOString(), slot: Number(s.slot) }, null, 1) + "\n");
    }
    if (t.pause) { await sleep(1000); continue; }
    const goal: Record<string, bigint> = {}, next: Record<string, bigint> = {};
    let moving = false;
    for (const x of SYMS) {
      goal[x] = t[x] === undefined ? s.mk[x].markPrice : (P0(x) * BigInt(Math.round((100 + Number(t[x])) * 10_000))) / 1_000_000n;
      const m = s.mk[x].markPrice, step = (m * lead) / 10_000n;
      next[x] = goal[x] === m ? m : goal[x] > m ? (m + step > goal[x] ? goal[x] : m + step) : (m - step < goal[x] ? goal[x] : m - step);
      if (goal[x] !== m) moving = true;
    }
    if (s.mk.BTC.statusName !== "Active" && s.mk.ETH.statusName !== "Active") { await sleep(3000); continue; }
    if (moving || Date.now() - lastSendMs >= holdMs) {
      try {
        if (Date.now() - bh.atMs > 15_000) bh = { hash: (await conn.getLatestBlockhash("confirmed")).blockhash, atMs: Date.now() };
        const c = await clusterClock(conn);
        nonce = (nonce + 1) % 1000;
        const feedTx = new Transaction({ feePayer: O, recentBlockhash: bh.hash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 20_000 + nonce }));
        const crankTx = new Transaction({ feePayer: cranker.publicKey, recentBlockhash: bh.hash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 + nonce }));
        let n = 0;
        for (const x of SYMS) {
          if (s.mk[x].statusName !== "Active" || (t.skip ?? []).includes(x)) continue;
          n++;
          feedTx.add(mockPythWrite({ feed: FEED(x), authority: O, feedId: PYTH_FEED_IDS[x], priceE6: next[x], publishTime: c.unixTs, postedSlot: c.slot }));
          crankTx.add(adapterCrank(ADP, { cfg: CFG(x), market: MK(x), feed: FEED(x), percolator: P }));
        }
        if (n > 0) {
          feedTx.sign(funder); crankTx.sign(cranker);
          await conn.sendRawTransaction(feedTx.serialize(), { skipPreflight: true, maxRetries: 0 });
          await sleep(900);
          await conn.sendRawTransaction(crankTx.serialize(), { skipPreflight: true, maxRetries: 0 });
        }
        stats.sent++; lastSendMs = Date.now();
      } catch (e) { say(`push failed: ${String((e as Error).message).slice(0, 160)}`); }
    }
    await sleep(Math.max(50, (moving ? ms : 600) - (Date.now() - it)));
  }
  if (prev) { say(`driver stopping at ${at(prev)}: ${stats.iterations} snapshots, conservation ${stats.conservationOk} ok / ${stats.conservationBad} bad, ${stats.sent} pushes`); for (const x of SYMS) say(`  ${marketLine(x, prev.mk[x], prev.pct[x])}`); for (const n of Object.keys(prev.pf)) say(`  ${portfolioLine(n, prev.pf[n])}`); }
  fs.writeFileSync(STATS, JSON.stringify({ ...stats, at: new Date().toISOString() }, null, 1) + "\n");
  try { fs.unlinkSync(LOCK); } catch { /* gone */ }
  process.exit(0);
})().catch((e) => { console.error("ERR", String((e as Error)?.stack ?? e).slice(0, 900)); try { fs.unlinkSync(LOCK); } catch { /* gone */ } process.exit(1); });
