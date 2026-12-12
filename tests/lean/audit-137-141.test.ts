/** Regression tests of the external audit issues #137-#141 (each reproduced here first, then fixed). */
import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram, type Connection } from "@solana/web3.js";
import { sendTx } from "../../scripts/_lean-lib.js";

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
  await assert.rejects(sendTx(c.conn, PAYER, [ix], [], 400_000, { pollMs: 1 }), /block height exceeded/);
  assert.equal(c.built(), 4, "the 4 attempts each build a fresh transaction");
});
