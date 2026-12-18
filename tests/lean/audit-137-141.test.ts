/** Regression tests of the external audit issues #137-#141 (each reproduced here first, then fixed). */
import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram, type Connection } from "@solana/web3.js";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { sendTx } from "../../scripts/_lean-lib.js";
import { QuoteKeeper } from "../../src/lean/quote-keeper.js";
import { SpendLedger, FeeSettler, DEFAULT_BUDGET_CONFIG } from "../../src/lean/spend-budget.js";

// ---------------------------------------------------------------- #137 sendTx after blockhash expiry
/** A Connection stub: blockhash valid until height 100, the chain is already at 106; `statuses` is consumed one per
 *  getSignatureStatuses call (the last one repeats). Counts the transactions built (sendRawTransaction with preflight). */
function expiredConn(statuses: (string | null)[]) {
  let n = 0, built = 0;
  const conn = {
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 100 }),
    sendRawTransaction: async (_raw: Buffer, o: { skipPreflight?: boolean }) => { if (!o.skipPreflight) built++; return "mock-signature"; },
    getBlockHeight: async () => 106,
    getSignatureStatuses: async () => {
      const s = statuses[Math.min(n++, statuses.length - 1)];
      return { value: [s === null ? null : { slot: 1, confirmations: null, err: null, confirmationStatus: s }] };
    },
  } as unknown as Connection;
  return { conn, built: () => built, lookups: () => n };
}
const PAYER = Keypair.generate();
const ix = SystemProgram.transfer({ fromPubkey: PAYER.publicKey, toPubkey: PublicKey.default, lamports: 1 });

test("#137 sendTx: a signature that is only 'processed' after its blockhash expired is NOT returned as landed", async () => {
  // the issue's sequence: processed on the 4 polls and on the history lookup, confirmed only on the 6th lookup
  const c = expiredConn(["processed", "processed", "processed", "processed", "processed", "confirmed"]);
  const sig = await sendTx(c.conn, PAYER, [ix], [], 400_000, { pollMs: 1 });
  assert.equal(sig, "mock-signature");
  assert.ok(c.lookups() >= 6, `returned only once the status was confirmed (${c.lookups()} lookups)`);
  assert.equal(c.built(), 1, "no second transaction");
});

test("#137 sendTx: still 'processed' for good -> an UNCONFIRMED error naming the signature, never a retry with a new transaction", async () => {
  const c = expiredConn(["processed"]);
  await assert.rejects(sendTx(c.conn, PAYER, [ix], [], 400_000, { pollMs: 1, expiredProcessedChecks: 3 }), /UNCONFIRMED: mock-signature/);
  assert.equal(c.built(), 1, "an unknown outcome must not build a second transaction");
});

test("#137 sendTx: a signature the history does not know after expiry still takes the rebuild path (dropped = safe to resend)", async () => {
  const c = expiredConn([null]);
  await assert.rejects(sendTx(c.conn, PAYER, [ix], [], 400_000, { pollMs: 1, backoffMs: 1 }), /block height exceeded/);
  assert.equal(c.built(), 4, "the 4 attempts each build a fresh transaction");
});

test("#145 sendTx: a signature seen earlier ('processed') that the history lookup later does not find -> UNCONFIRMED, no second transaction", async () => {
  // polls 1-4 and the first history lookup (call 5) say processed; the second history lookup (call 10) says null
  const seq: (string | null)[] = ["processed", "processed", "processed", "processed", "processed", "processed", "processed", "processed", "processed", null, "confirmed"];
  const c = expiredConn(seq);
  await assert.rejects(sendTx(c.conn, PAYER, [ix], [], 400_000, { pollMs: 1, backoffMs: 1, expiredProcessedChecks: 5 }), /UNCONFIRMED: mock-signature/);
  assert.equal(c.built(), 1, "seen-then-missing must not build a second transaction");
});

test("#145 sendTx: seen only by the history lookup, then missing -> UNCONFIRMED, one transaction", async () => {
  const seq: (string | null)[] = [null, null, null, null, "processed", null, null, null, null, null];
  const c = expiredConn(seq);
  await assert.rejects(sendTx(c.conn, PAYER, [ix], [], 400_000, { pollMs: 1, backoffMs: 1, expiredProcessedChecks: 5 }), /UNCONFIRMED: mock-signature/);
  assert.equal(c.built(), 1);
});

// ---------------------------------------------------------------- #138.2 a market read that returns nothing usable is BLIND
test("#138.2 QuoteKeeper: a missing or unparseable Market account raises BLIND (code 3) like a dead RPC", async () => {
  for (const value of [null, { data: Buffer.alloc(1), owner: PublicKey.default }]) {
    let now = 1_000_000;
    const conn = { getAccountInfoAndContext: async () => ({ context: { slot: 1 }, value }) } as unknown as Connection;
    const lines: string[] = [];
    const k = new QuoteKeeper({ conn, programId: PublicKey.default, market: PublicKey.default, oracle: null, funder: null, sources: [], now: () => now, log: (l) => lines.push(l), config: { live: false, blindMs: 1_000 } });
    for (let i = 0; i < 4; i++) { now += 5_000; assert.equal((await k.tick()).kind, "error"); }
    assert.deepEqual([k.health().code, k.health().worst], [3, 3], `value ${value === null ? "null" : "garbage"}: ${lines.join(" | ")}`);
    assert.ok(lines.some((l) => /ALARM BLIND/.test(l)));
  }
});

// ---------------------------------------------------------------- #138.3 FeeSettler and failed lookups
test("#138.3 FeeSettler: a lookup that keeps FAILING (429 / timeout) keeps the estimate charged; only a clean 'not found' refunds", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fee-settler-"));
  try {
    let now = 1_800_000_000_000;
    for (const mode of ["throws", "null", "found"] as const) {
      const ledger = new SpendLedger({ dir, id: `K-${mode}`, config: DEFAULT_BUDGET_CONFIG, now: () => now, peerCacheMs: 0 });
      let calls = 0;
      const conn = { getTransaction: async () => { calls++; if (mode === "throws") throw new Error("HTTP 429"); return mode === "null" ? null : { meta: { fee: 5_000 } }; } } as unknown as Connection;
      const f = new FeeSettler({ conn, ledger, now: () => now, retryMs: 0 });
      ledger.charge("mark-pyth", 5_000, 1, now);
      f.add("sig", "mark-pyth", 5_000, now);
      now += 2_000;
      await f.pump();
      assert.equal(f.stats.pending, 0);
      const spent = ledger.snapshot().spent24h;
      if (mode === "throws") { assert.equal(calls, 6); assert.deepEqual([spent, f.stats.notLanded, f.stats.unresolved], [5_000, 0, 1]); }
      if (mode === "null") assert.deepEqual([spent, f.stats.notLanded, f.stats.unresolved], [0, 1, 0]);
      if (mode === "found") assert.deepEqual([spent, f.stats.settled], [5_000, 1]);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- issue #140.3
import { pvWithdrawReadySlot as readySlot, pvWithdrawProblem as withdrawProblem } from "../../src/lean/index.js";
test("#140.3 pvWithdrawReadySlot: no lockup, no delay and a vault WITH a position -> ready one slot after the deposit, like pvWithdrawProblem", () => {
  const v = { totalShares: 10_000_000n, lockupSlots: 0n, withdrawDelaySlots: 0n };
  const rc = { shares: 1_000_000n, lastDepositSlot: 100n, pendingWithdrawShares: 0n, withdrawUnlockSlot: 0n };
  for (const totalIm of [0n, 5n]) {
    const f = { totalIm }, ready = readySlot(v, rc, f)!;
    assert.equal(withdrawProblem(v, rc, 1n, ready, f), null, `totalIm ${totalIm}: ready at ${ready}`);
    if (ready > 0n) assert.notEqual(withdrawProblem(v, rc, 1n, ready - 1n, f), null, `totalIm ${totalIm}: not before ${ready}`);
  }
  assert.deepEqual([readySlot(v, rc, { totalIm: 5n }), readySlot(v, rc, { totalIm: 0n }), readySlot(v, rc)], [101n, 100n, 100n]);
  // a lockup already ends after the deposit slot: unchanged
  assert.equal(readySlot({ ...v, lockupSlots: 10n }, rc, { totalIm: 5n }), 110n);
});
