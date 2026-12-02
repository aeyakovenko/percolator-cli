/**
 * Pure tests (no network) for the client changes that came with percolator-lean e3e534d ("zero admin keys"). No account
 * layout changed; what moved is WHO must sign the Init / SubmitBid instructions and which values are accepted.
 * Verified against the deployed e3e534d binaries on devnet by scripts/lean-upgrade-e3e534d-devnet.sh.
 *   npx -y tsx --test tests/lean/e3e534d.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { adapterInit, rewardInit, rewardSubmitBid, liquidate, sweepSurplus, type VaultAccounts } from "../../src/lean/instructions.js";
import { LEAN_SOURCE_COMMIT, LEAN_SOURCE_TIP, FEED_TYPE, ORACLE_AMM_CODE } from "../../src/lean/constants.js";

const pk = () => Keypair.generate().publicKey;

test("pin: LEAN_SOURCE_COMMIT and the e3e534d OracleAmmMatcher ELF", () => {
  assert.equal(LEAN_SOURCE_COMMIT, "e3e534d");
  assert.equal(LEAN_SOURCE_TIP, "c63ba59");                   // same five shared ELFs (byte-identical builds)
  assert.deepEqual(ORACLE_AMM_CODE.e3e534d, { len: 23_696, sha256: "acd044049f510320cf76ddc85710e2fc0c08cf4bcf9e7e9bbd88086551a0c689" });
});

test("SubmitBid: the bid receipt signs by default (e3e534d requires it for a fresh receipt); opt out for a top-up", () => {
  const a = { cfg: pk(), epochAcc: pk(), bidReceipt: pk(), bidder: pk(), bidderTargetTok: pk(), targetEscrow: pk(), targetMint: pk(), amount: 10n };
  const ix = rewardSubmitBid(pk(), a);
  assert.deepEqual([ix.keys[2].pubkey.toBase58(), ix.keys[2].isSigner, ix.keys[2].isWritable], [a.bidReceipt.toBase58(), true, true]);
  assert.equal(ix.keys[3].isSigner, true);                                              // the bidder still signs
  assert.equal(rewardSubmitBid(pk(), { ...a, receiptSigns: false }).keys[2].isSigner, false);
  assert.ok(ix.data.equals(rewardSubmitBid(pk(), { ...a, receiptSigns: false }).data)); // instruction data unchanged
});

test("InitAdapter / InitReward: cfgSigns moves the signature from the market admin to the cfg account (same accounts, same data)", () => {
  const b = { cfg: pk(), admin: pk(), percolator: pk(), market: pk(), feed: pk(), feedType: FEED_TYPE.PYTH_V2, maxFeedAge: 60n, maxConfBps: 50n, fundingBpsPerStep: 0n };
  const o = pk(), old = adapterInit(o, b), neu = adapterInit(o, { ...b, cfgSigns: true });
  assert.deepEqual(old.keys.slice(0, 2).map((k) => k.isSigner), [false, true]);
  assert.deepEqual(neu.keys.slice(0, 2).map((k) => k.isSigner), [true, false]);
  assert.deepEqual(neu.keys.map((k) => k.pubkey.toBase58()), old.keys.map((k) => k.pubkey.toBase58()));
  assert.ok(neu.data.equals(old.data));
  const r = { cfg: pk(), mktAdmin: pk(), percolator: pk(), dex: pk(), market: pk(), quoteMint: pk(), quoteVault: pk(), targetMint: pk(), targetEscrow: pk(), burnMode: 0 as const, epochSlots: 100n, minBatchQuote: 1n, reserveRateE6: 1n };
  const rm = pk(), ro = rewardInit(rm, r), rn = rewardInit(rm, { ...r, cfgSigns: true });
  assert.deepEqual(ro.keys.slice(0, 2).map((k) => k.isSigner), [false, true]);
  assert.deepEqual(rn.keys.slice(0, 2).map((k) => k.isSigner), [true, false]);
  assert.ok(rn.data.equals(ro.data));
});

test("Liquidate: only mode 0 / 1 are built (e3e534d rejects anything else with 103); SweepSurplus takes any signer", () => {
  const v: VaultAccounts = { dex: pk(), mint: pk(), vault: pk() };
  const a = { market: pk(), portfolio: pk(), liquidatorToken: pk() };
  assert.doesNotThrow(() => liquidate(pk(), v, a));
  assert.doesNotThrow(() => liquidate(pk(), v, { ...a, mode: 1, liqPortfolio: pk(), liqOwner: pk() }));
  assert.throws(() => liquidate(pk(), v, { ...a, mode: 2 }), /mode must be 0/);
  const anyone = pk(), s = sweepSurplus(pk(), v, { admin: anyone, feeVault: pk() });
  assert.deepEqual([s.keys[1].pubkey.toBase58(), s.keys[1].isSigner], [anyone.toBase58(), true]);
});
