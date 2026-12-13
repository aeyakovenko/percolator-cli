/** Client support for percolator-lean b0a15c8 (upstream head, 2026-12-12): an open-vault WithdrawVault (#113,
 *  status-aware live-spot alignment) carries the bound ctx + one feed per trailing market only when asked (the
 *  f55ecf6 / 864fb73 vaults would read them as markets). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { pvWithdraw } from "../../src/lean/index.js";

const K = (i: number) => new PublicKey(Buffer.alloc(32, i + 1));
const V = { dex: K(1), mint: K(2), vault: K(3) };
const base = { vault: K(10), receipt: K(11), owner: K(12), vaultPortfolio: K(13), percolatorProgram: K(14), destToken: K(15), burnShares: 5_000_000n };

test("pvWithdraw: spotAlign appends ctx + feeds after the markets (n = 12 + 2k incl. the owner slot); absent = the old layout", () => {
  const plain = pvWithdraw(K(20), V, { ...base, openLegMarkets: [K(30), K(31)] });
  assert.equal(plain.keys.length, 13);
  const al = pvWithdraw(K(20), V, { ...base, openLegMarkets: [K(30), K(31)], spotAlign: { ammCtx: K(40), feeds: [K(50), K(51)] } });
  assert.equal(al.keys.length, 16);
  assert.equal(al.keys.length, 12 + 2 * 2);
  assert.deepEqual(al.keys.slice(11).map((k) => k.pubkey.toBase58()), [K(30), K(31), K(40), K(50), K(51)].map((k) => k.toBase58()));
  assert.ok(al.keys.slice(11).every((k) => !k.isWritable && !k.isSigner));
  assert.throws(() => pvWithdraw(K(20), V, { ...base, openLegMarkets: [K(30)], spotAlign: { ammCtx: K(40), feeds: [] } }), RangeError);
  assert.throws(() => pvWithdraw(K(20), V, { ...base, spotAlign: { ammCtx: K(40), feeds: [] } }), RangeError);
});
