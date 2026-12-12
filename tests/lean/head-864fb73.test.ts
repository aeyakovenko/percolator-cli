/** Client support for percolator-lean 864fb73 (upstream head, 2026-12-12) next to the frozen mainnet build: 112 B reward
 *  epochs (b8886ec, +claimedBids) parse beside the 104 B ones, and an open-vault DepositVault (#95-C, 9b5196f) carries
 *  the bound ctx + one live feed per trailing market only when asked (the f55ecf6 vault would read them as markets). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { pvDeposit, parseEpochState, EPOCH_SIZE, EPOCH_SIZE_V2, EpochOff, MAGIC_EPOCH } from "../../src/lean/index.js";

const K = (i: number) => new PublicKey(Buffer.alloc(32, i + 1));
const V = { dex: K(1), mint: K(2), vault: K(3) };
const base = { vault: K(10), receipt: K(11), owner: K(12), vaultPortfolio: K(13), percolatorProgram: K(14), sourceToken: K(15), amount: 5_000_000n };

test("pvDeposit: spotAlign appends ctx + feeds after the markets (n = 11 + 2k); absent = the f55ecf6 layout", () => {
  const plain = pvDeposit(K(20), V, { ...base, openLegMarkets: [K(30), K(31)] });
  assert.equal(plain.keys.length, 12);
  const al = pvDeposit(K(20), V, { ...base, openLegMarkets: [K(30), K(31)], spotAlign: { ammCtx: K(40), feeds: [K(50), K(51)] } });
  assert.equal(al.keys.length, 15);
  assert.deepEqual(al.keys.slice(10).map((k) => k.pubkey.toBase58()), [K(30), K(31), K(40), K(50), K(51)].map((k) => k.toBase58()));
  assert.ok(al.keys.slice(10).every((k) => !k.isWritable && !k.isSigner));
  assert.throws(() => pvDeposit(K(20), V, { ...base, openLegMarkets: [K(30)], spotAlign: { ammCtx: K(40), feeds: [] } }), RangeError);
  assert.throws(() => pvDeposit(K(20), V, { ...base, spotAlign: { ammCtx: K(40), feeds: [] } }), RangeError);
});

test("EpochState: 104 B (frozen mainnet) and 112 B (b8886ec+) both parse; claimedBids only on 112 B", () => {
  for (const size of [EPOCH_SIZE, EPOCH_SIZE_V2]) {
    const b = Buffer.alloc(size);
    b.writeUInt32LE(MAGIC_EPOCH, 0); b.writeBigUInt64LE(7n, EpochOff.claimedQuote);
    if (size === EPOCH_SIZE_V2) b.writeBigUInt64LE(9n, EpochOff.claimedBids);
    const e = parseEpochState(b);
    assert.equal(e.claimedQuote, 7n);
    assert.equal(e.claimedBids, size === EPOCH_SIZE_V2 ? 9n : null);
  }
  assert.throws(() => parseEpochState(Buffer.alloc(108)));
});
