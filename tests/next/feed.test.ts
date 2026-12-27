import assert from "node:assert/strict";
import { test } from "node:test";
import { PublicKey } from "@solana/web3.js";
import { feedAccount, postSteps, usable } from "../../src/next/feed.js";

test("a price is written into the account that the adapters read, the public one of Pyth", async () => {
  const feedId = Buffer.from("e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", "hex");
  assert.equal(feedAccount(feedId).toBase58(), "4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo");
  const one = { feedId, message: Buffer.alloc(85), proof: [], price: 1n, conf: 0n, expo: -8, publishTime: 1n, prevPublishTime: 0n, priceE6: 1n, confE6: 0n };
  const groups = await postSteps(new PublicKey(Buffer.alloc(32, 9)), feedId, { vaa: Buffer.alloc(600), guardianSetIndex: 0, numSignatures: 3, updates: [one] }, "test");
  assert.ok(groups.flat().some((ix) => ix.keys.some((k) => k.isWritable && k.pubkey.equals(feedAccount(feedId)))));
});

test("a stored price is used again only if the adapter takes it", () => {
  const u = { full: true, priceE6: 1_000_000n, confE6: 10_000n };
  assert.ok(usable(u, 100n));
  assert.ok(!usable({ ...u, confE6: 10_001n }, 100n));
  assert.ok(!usable({ ...u, full: false }, 100n));
  assert.ok(!usable({ ...u, priceE6: null }, 100n));
});
