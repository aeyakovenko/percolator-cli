/**
 * Budget governor accounting (src/lean/spend-budget.ts) when the keepers' clocks disagree: a minute stamped AHEAD of the
 * reader's clock is spend that already happened — it must be counted (folded into the current minute), never dropped.
 * Pure + a temp directory; no RPC.
 *
 *   npx -y tsx --test tests/lean/spend-budget.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { bucketFromHistory, SpendLedger, DEFAULT_BUDGET_CONFIG, MINUTE_MS, type BudgetConfig, type KeeperSpendFile } from "../../src/lean/spend-budget.js";

const CFG: BudgetConfig = { ...DEFAULT_BUDGET_CONFIG, budgetLamports: 140_000_000, burstFrac: 0.15 };
const CAP = CFG.budgetLamports * CFG.burstFrac;                 // 21,000,000
const NOW_MIN = 30_000_000, NOW = NOW_MIN * MINUTE_MS + 20_000; // 20 s into the minute

test("bucketFromHistory: spend stamped in the future is counted now (tokens, 24 h, last hour), exactly as if stamped this minute", () => {
  const ahead = bucketFromHistory({ [NOW_MIN + 7]: 5_000_000 }, NOW, CFG);
  const nowish = bucketFromHistory({ [NOW_MIN]: 5_000_000 }, NOW, CFG);
  assert.equal(ahead.spent24h, 5_000_000);
  assert.equal(ahead.spentLastHour, 5_000_000);
  assert.ok(ahead.tokens < CAP - 4_900_000, `tokens ${ahead.tokens} must reflect the spend`);
  assert.deepEqual(ahead, nowish);
  // nothing spent: full bucket (the control)
  assert.equal(bucketFromHistory({}, NOW, CFG).tokens, CAP);
});

test("bucketFromHistory: several future minutes and the current minute add up (none overwrites another); far-future keys too", () => {
  const s = bucketFromHistory({ [NOW_MIN - 10]: 1_000_000, [NOW_MIN]: 2_000_000, [NOW_MIN + 1]: 3_000_000, [NOW_MIN + 90]: 4_000_000, [NOW_MIN + 5_000]: 500_000 }, NOW, CFG);
  assert.equal(s.spent24h, 10_500_000);
  assert.equal(s.spentLastHour, 10_500_000);
  const same = bucketFromHistory({ [NOW_MIN - 10]: 1_000_000, [NOW_MIN]: 9_500_000 }, NOW, CFG);
  assert.ok(Math.abs(s.tokens - same.tokens) < 1e-6);
  assert.ok(Number.isFinite(s.projectedPerDay) && s.projectedPerDay > 0);
});

test("bucketFromHistory: a future-stamped overspend exhausts the budget instead of hiding from it", () => {
  const hidden = bucketFromHistory({ [NOW_MIN + 3]: CAP + 1_000_000 }, NOW, CFG, 20_000_000);
  assert.equal(hidden.exhausted, true);
  assert.ok(hidden.tokens < 0);
  assert.equal(hidden.multiplier, CFG.maxMult);
});

test("bucketFromHistory: the past is unchanged — minutes older than 48 h are still dropped, junk keys / values ignored", () => {
  const s = bucketFromHistory({ [NOW_MIN - 48 * 60]: 9_000_000, [NOW_MIN - 1500]: 2_000, [NOW_MIN - 30]: 3_000, nope: 7, [NOW_MIN - 5]: NaN }, NOW, CFG);
  assert.equal(s.spent24h, 3_000);          // only the minute inside 24 h
  assert.equal(s.spentLastHour, 3_000);
  assert.equal(s.tokens, CAP);              // tiny spends, long refilled; the 9,000,000 at exactly -48 h is out of the window
});

const peerFile = (dir: string, f: KeeperSpendFile) => fs.writeFileSync(path.join(dir, `spend-${f.id}.json`), JSON.stringify(f));

test("SpendLedger: a peer keeper whose clock runs ahead is NOT dropped from the shared budget", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spend-budget-"));
  try {
    const logs: string[] = [];
    // ETH keeper: clock 12 minutes fast — every one of its last 10 minutes lies in the BTC keeper's future
    const skew = 12;
    const minutes: Record<string, number> = {};
    for (let i = 0; i < 10; i++) minutes[String(NOW_MIN + skew - i)] = 2_500_000;   // 25,000,000 lamports > the bucket capacity
    peerFile(dir, { id: "ETH", pid: 1, updatedMs: NOW + skew * MINUTE_MS, mandatoryLamportsPerDay: 10_000_000, minutes, totals: { lamports: 25_000_000, txs: 5_000, byKind: {} } });
    const btc = new SpendLedger({ dir, id: "BTC", config: CFG, mandatoryLamportsPerDay: 10_000_000, now: () => NOW, log: (l) => logs.push(l), peerCacheMs: 0 });
    const s = btc.snapshot();
    assert.equal(s.keepers, 2);
    assert.equal(s.spent24h, 25_000_000);
    assert.equal(s.spentLastHour, 25_000_000);
    assert.equal(s.exhausted, true, "the shared bucket is overdrawn by the peer's spend");
    assert.ok(logs.some((l) => /ALARM BUDGET EXHAUSTED: 0\.02500 SOL spent/.test(l)), logs.join("\n"));
    // this keeper's own charge stamped ahead of its clock (e.g. after the clock stepped back) counts too
    btc.charge("feed-move", 5_000, 1, NOW + 5 * MINUTE_MS);
    assert.equal(btc.snapshot().spent24h, 25_005_000);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("SpendLedger: with the clocks in step the same spend gives the same picture (nothing is counted twice)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spend-budget-"));
  try {
    const minutes: Record<string, number> = {};
    for (let i = 0; i < 10; i++) minutes[String(NOW_MIN - i)] = 1_000_000;
    peerFile(dir, { id: "ETH", pid: 1, updatedMs: NOW, mandatoryLamportsPerDay: 0, minutes, totals: { lamports: 10_000_000, txs: 2_000, byKind: {} } });
    const btc = new SpendLedger({ dir, id: "BTC", config: CFG, now: () => NOW, peerCacheMs: 0 });
    btc.charge("feed-move", 1_000_000, 200);
    const s = btc.snapshot();
    assert.equal(s.spent24h, 11_000_000);
    assert.equal(s.exhausted, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
