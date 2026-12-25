import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import * as adapter from "../../src/next/adapter.js";
import * as amm from "../../src/next/prop-amm.js";
import * as insurance from "../../src/next/insurance.js";
import { NATIVE_MINT } from "@solana/spl-token";
import * as reward from "../../src/next/reward.js";

const key = (n: number) => new PublicKey(Buffer.alloc(32, n));
const d = { program: key(1), dex: key(2), mint: key(3), vault: key(4) };
const signers = (ix: { keys: { isSigner: boolean }[] }) => ix.keys.flatMap((k, i) => (k.isSigner ? [i] : []));
const pool = (kind: insurance.PoolKind): insurance.PoolKeys => ({ program: key(5), kind, pool: key(6), market: key(7) });

test("the two pools of a market have different addresses, also for other waiting times", () => {
  const at = (kind: insurance.PoolKind, delay: bigint) => insurance.poolOf(key(5), kind, key(7), 0n, delay).toBase58();
  assert.equal(new Set([at("insurance", 0n), at("buffer", 0n), at("insurance", 1n)]).size, 3);
});

test("insurance and buffer have their own op to set up and to withdraw", () => {
  const ops = (kind: insurance.PoolKind) => [
    insurance.initPool(pool(kind), d, key(8), 0n, 1n),
    insurance.withdraw(pool(kind), d, { receipt: key(9), owner: key(8), tokens: key(10), shares: 1n, leastPaid: 1n }),
  ].map((ix) => [ix.data[0], ix.data.length, ix.keys.length]);
  assert.deepEqual(ops("insurance"), [[0, 17, 7], [2, 17, 10]]);
  assert.deepEqual(ops("buffer"), [[7, 17, 7], [8, 17, 10]]);
});

test("a receipt signs only its first deposit, a bid's receipt only its first bid", () => {
  for (const newReceipt of [true, false]) {
    const paid = insurance.deposit(pool("buffer"), d, {
      receipt: key(9), newReceipt, owner: key(8), tokens: key(10), amount: 5n, leastShares: 1n });
    assert.deepEqual(signers(paid), newReceipt ? [1, 2] : [2]);
    const k = { program: key(20), config: key(21), market: key(7), quoteVault: key(22), targetMint: key(23), escrow: key(24) };
    const bid = reward.submitBid(k, { epoch: key(25), receipt: key(9), newReceipt, bidder: key(8), tokens: key(10), amount: 5n });
    assert.deepEqual(signers(bid), newReceipt ? [2, 3] : [3]);
  }
});

test("bids are burned at their mint, and wrapped SOL at the incinerator", () => {
  const k = { program: key(20), config: key(21), market: key(7), quoteVault: key(22), targetMint: key(23), escrow: key(24) };
  const burnedAt = (targetMint: PublicKey) => reward.settleEpoch({ ...k, targetMint }, key(25)).keys[4];
  assert.ok(burnedAt(key(23)).pubkey.equals(key(23)) && burnedAt(key(23)).isWritable);
  assert.ok(burnedAt(NATIVE_MINT).pubkey.equals(reward.INCINERATOR) && burnedAt(NATIVE_MINT).isWritable);
});

test("a Pyth adapter has 101 bytes of data and refuses to be set up without a feed id", () => {
  const a = { adapter: key(30), market: key(7), feed: key(31), feedId: Buffer.alloc(32, 9), maxFeedAge: 60n, maxConfBps: 100n };
  const ix = adapter.initPyth(key(32), d.program, a);
  assert.equal(ix.data.length, 101);
  assert.deepEqual([...ix.data.subarray(0, 4)], [0, 0, 1, 0]);
  assert.deepEqual([ix.data.readBigUInt64LE(4), ix.data.readBigUInt64LE(12)], [60n, 100n]);
  assert.ok(ix.data.subarray(20, 52).equals(a.feedId) && ix.data.subarray(52).every((b) => b === 0));
  assert.throws(() => adapter.initPyth(key(32), d.program, { ...a, feedId: Buffer.alloc(32) }));
});

test("a PropAMM names its markets and their adapters, and its spread has to be twice the fee", () => {
  const q = { paused: false, halfSpreadBps: 4n, impactBps: 2n, maxFillQty: 10n, maxAge: 15n, maxConfBps: 50n, staleCentiBps: 60n };
  const init = (...ids: bigint[]) => amm.initPropAmm(key(40), key(41), key(8), q, key(42), ids.map((id) => ({ id, adapter: key(50 + Number(id)) })));
  const { data } = init(1n, 2n), at = (o: number) => data.readBigUInt64LE(o);
  assert.deepEqual([data.length, data[2], at(28), at(36), at(44), at(92), at(100), at(108)], [404, 2, 1n, 2n, 0n, 15n, 50n, 60n]);
  for (const [o, k] of [[116, key(42)], [148, key(51)], [180, key(52)]] as const) assert.ok(data.subarray(o, o + 32).equals(k.toBuffer()));
  assert.ok(data.subarray(212).every((b) => b === 0));
  assert.throws(() => init());
  assert.throws(() => init(1n, 1n));
  const update = amm.updatePropAmm(key(40), key(41), key(8), q).data;
  assert.deepEqual([update.length, update.readBigUInt64LE(28), update.readBigUInt64LE(36), update.readBigUInt64LE(44)], [52, 15n, 50n, 60n]);
  assert.deepEqual([...amm.note(key(40), key(41), key(51), 1).data], [3, 1]);
  const market = { tradeFeeBps: 2n, mmBps: 250n, imBps: 500n };
  assert.ok(amm.spreadCoversTheFee(q, market));
  assert.ok(!amm.spreadCoversTheFee({ ...q, halfSpreadBps: 3n }, market));
});
