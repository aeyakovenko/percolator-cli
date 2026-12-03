// Proof: a keeper whose clock runs ahead records its spend in minute keys every other keeper's
// governor silently drops, so the shared rolling-24 h budget (G6: spend capped across ALL keepers
// sharing the budget dir) is under-counted and the hard cap is passed.
//
//   marked (green while the flaw is open):
//     corepack pnpm exec tsx --test tests/security/spend-budget-clock-skew.security.test.ts
//   bare (fails on its assertion until the fix):
//     LYBER_RAW=1 corepack pnpm exec tsx --test tests/security/spend-budget-clock-skew.security.test.ts
//
// SpendLedger.snapshot() merges every peer's spend file verbatim (spend-budget.ts:203) and
// bucketFromHistory() keeps only minute keys k <= nowMin (spend-budget.ts:81). A peer whose host
// clock is ahead writes its real, already-paid spend under future minute keys, so every keeper on
// a correct clock drops it from both the 24 h total and the token-bucket replay: the governor
// reports a healthy bucket, move writes keep going, and the deployment blows past the operator's
// hard daily budget while the skewed keeper alone still self-limits.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { SpendLedger, MINUTE_MS } from "../../src/lean/spend-budget.js";

const proof = (title: string, body: (t: any) => Promise<void> | void) =>
  test(title, async (t) => {
    const outcome = await Promise.resolve().then(() => body(t)).then(() => "passed", (error: unknown) => error);
    if (outcome !== "passed" && (process.env.LYBER_RAW || !(outcome instanceof assert.AssertionError))) throw outcome;
    if (process.env.LYBER_RAW) return;
    assert.notEqual(outcome, "passed", `${title}: the flaw is fixed. Replace proof( with test( and keep it.`);
  });

const CFG = { budgetLamports: 1_000_000, burstFrac: 0.2 };
const SKEW_MS = 10 * MINUTE_MS;
const CHARGE = 950_000; // 95% of the 0.001 SOL/day budget of this toy config

proof("security: a keeper whose clock runs ahead still counts against every other keeper's shared 24 h budget", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "budget-skew-proof-"));
  try {
    const now = 30_000_000 * MINUTE_MS;
    // the skewed keeper: its clock is 10 minutes ahead, so its charges land in future minute keys
    const skewed = new SpendLedger({ dir, id: "A", config: CFG, mandatoryLamportsPerDay: 100_000, now: () => now + SKEW_MS, log: () => undefined, peerCacheMs: 0 });
    // the honest keeper drawing on the same shared budget directory
    const honest = new SpendLedger({ dir, id: "B", config: CFG, mandatoryLamportsPerDay: 100_000, now: () => now, log: () => undefined, peerCacheMs: 0 });

    skewed.charge("feed-move", CHARGE, 100); skewed.flush(true);

    const s = honest.snapshot();
    assert.equal(s.keepers, 2, "control: the skewed keeper's spend file IS read (the failure is the dropped minutes, not a missing peer)");
    assert.ok(
      s.spent24h >= CHARGE,
      `the skewed keeper's real spend must count against the shared budget; the honest keeper's rolling 24 h view shows only ${s.spent24h} of ${CHARGE} lamports`,
    );
    assert.ok(s.exhausted, "spend this close to the daily budget must exhaust the shared bucket (only liveness writes may remain)");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("control: with agreeing clocks the same charge is visible to every keeper (the shared-budget contract holds)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "budget-skew-control-"));
  try {
    const now = 30_000_000 * MINUTE_MS;
    const a = new SpendLedger({ dir, id: "A", config: CFG, mandatoryLamportsPerDay: 100_000, now: () => now, log: () => undefined, peerCacheMs: 0 });
    const b = new SpendLedger({ dir, id: "B", config: CFG, mandatoryLamportsPerDay: 100_000, now: () => now, log: () => undefined, peerCacheMs: 0 });
    a.charge("feed-move", CHARGE, 100); a.flush(true);
    const s = b.snapshot();
    assert.equal(s.spent24h, CHARGE, "the charge must be visible to the peer keeper");
    assert.ok(s.exhausted, "the shared bucket must be exhausted at this spend level");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
