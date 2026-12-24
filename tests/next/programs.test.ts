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

test("wrapped SOL is burned through a new account of the incinerator, closed in the same transaction", () => {
  const k = { program: key(20), config: key(21), market: key(7), quoteVault: key(22), targetMint: NATIVE_MINT, escrow: key(24) };
  const a = { epoch: key(25), payer: key(8), burnTo: key(26), rent: 2_039_280 };
  const [create, owner, settle, close] = reward.settleInSol(k, a);
  assert.deepEqual(signers(create), [0, 1]);
  // the token program's InitializeAccount3 names the owner in its data
  assert.equal(owner.data[0], 18);
  assert.ok(owner.data.subarray(1).equals(reward.INCINERATOR.toBuffer()));
  assert.deepEqual([settle.data[0], settle.keys.length, settle.keys[4].pubkey.equals(a.burnTo), settle.keys[4].isWritable],
    [3, 6, true, true]);
  assert.equal(close.data[0], 9);
  assert.ok(close.keys[0].pubkey.equals(a.burnTo) && close.keys[1].pubkey.equals(reward.INCINERATOR));
  assert.throws(() => reward.settleInSol({ ...k, targetMint: key(23) }, a));
  assert.ok(reward.settleEpoch(k, a.epoch).keys[4].pubkey.equals(NATIVE_MINT));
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

test("a PropAMM names its markets, and its spread has to be twice the fee", () => {
  const q = { paused: false, halfSpreadBps: 4n, impactBps: 2n, maxFillQty: 10n };
  const ix = amm.initPropAmm(key(40), key(41), key(8), q, [1n, 2n]);
  assert.deepEqual([ix.data.length, ix.data[2], ix.data.readBigUInt64LE(36), ix.data.readBigUInt64LE(44)], [92, 2, 2n, 0n]);
  assert.equal(amm.updatePropAmm(key(40), key(41), key(8), q).data.length, 28);
  assert.throws(() => amm.initPropAmm(key(40), key(41), key(8), q, []));
  const market = { tradeFeeBps: 2n, mmBps: 250n, imBps: 500n };
  assert.ok(amm.spreadCoversTheFee(q, market));
  assert.ok(!amm.spreadCoversTheFee({ ...q, halfSpreadBps: 3n }, market));
});
