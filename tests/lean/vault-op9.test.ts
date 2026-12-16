/**
 * PercolatorVault op 9 SettleMaturedWithdrawVault (percolator-lean 85709e4, #194; round 16's vault): the builder's
 * account list (== op 3's, the owner NOT a signer, data [9]), the payout model and the gate order of
 * handleSettleMaturedWithdrawVault (Percolator/PercolatorVault.lean @85709e4).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { pvSettleMaturedWithdraw, pvSettlePayout, pvSettleProblem, pvWithdraw, pvQueuedPayout, deriveVaultAuthority, PV_IX, TOKEN_PROGRAM_ID } from "../../src/lean/index.js";

const K = (i: number) => new PublicKey(Buffer.alloc(32, i + 1));
const flags = (ix: { keys: { isWritable: boolean; isSigner: boolean }[] }) => ix.keys.map((k) => `${k.isWritable ? "w" : "r"}${k.isSigner ? "s" : ""}`).join(" ");

test("op 9 builder: op 3's accounts with the owner writable but NOT a signer, data [9], trailing markets + spotAlign", () => {
  const PV = K(50), P = K(100), V = { dex: K(1), mint: K(2), vault: K(3) }, vault = K(40), [auth] = deriveVaultAuthority(PV, vault);
  const mv = { vault, receipt: K(45), owner: K(11), vaultPortfolio: K(41), percolatorProgram: P, openLegMarkets: [K(5), K(6)] };
  const x = pvSettleMaturedWithdraw(PV, V, { ...mv, destToken: K(12) }), w3 = pvWithdraw(PV, V, { ...mv, destToken: K(12), burnShares: 7n });
  assert.equal(PV_IX.SettleMaturedWithdrawVault, 9);
  assert.deepEqual([...x.data], [9], "1-byte data: the burn is the receipt's whole request, not the caller's choice");
  assert.ok(x.programId.equals(PV));
  assert.deepEqual(x.keys.map((k) => k.pubkey.toBase58()), w3.keys.map((k) => k.pubkey.toBase58()), "same accounts, same order as op 3");
  assert.equal(flags(x), "w w w w w w r r w r r r r", "vault, receipt, owner (no signature), destToken, dex, vaultPortfolio, authority, mint, dexVault, tokenProgram, percolator, markets");
  assert.ok(x.keys.every((k) => !k.isSigner), "op 9 carries no account signature (a keeper pays the fee)");
  assert.deepEqual([x.keys[2].pubkey.toBase58(), x.keys[3].pubkey.toBase58(), x.keys[6].pubkey.toBase58(), x.keys[9].pubkey.toBase58()], [K(11).toBase58(), K(12).toBase58(), auth.toBase58(), TOKEN_PROGRAM_ID.toBase58()]);
  const al = pvSettleMaturedWithdraw(PV, V, { ...mv, destToken: K(12), spotAlign: { ammCtx: K(60), feeds: [K(61), K(62)] } });
  assert.deepEqual(al.keys.slice(11).map((k) => k.pubkey.toBase58()), [K(5), K(6), K(60), K(61), K(62)].map((k) => k.toBase58()), "n = 11 + 2k + 1 (markets, ctx, feeds)");
  assert.equal(pvSettleMaturedWithdraw(PV, V, { ...mv, openLegMarkets: [], destToken: K(12) }).keys.length, 11, "a flat vault: exactly 11 accounts");
  assert.throws(() => pvSettleMaturedWithdraw(PV, V, { ...mv, destToken: K(12), spotAlign: { ammCtx: K(60), feeds: [K(61)] } }), RangeError);
  assert.throws(() => pvSettleMaturedWithdraw(PV, V, { ...mv, destToken: K(11) }), /distinct/, "destToken != owner wallet");
  assert.throws(() => pvSettleMaturedWithdraw(PV, { ...V, tokenProgram: K(70) }, { ...mv, destToken: K(12) }), /classic SPL Token/);
});

test("op 9 payout: min(live, exitCapPayout) for the whole request, whatever withdrawDelaySlots is", () => {
  const f = { capital: 900_000_000n, totalLockedMm: 100_000_000n };              // NAV $1,000
  const v = { totalShares: 1_000_000_000n };
  // live 250,000,000 (a quarter); cap above -> live binds; cap below -> cap binds
  assert.equal(pvSettlePayout(v, { pendingWithdrawShares: 250_000_000n, exitCapPayout: 260_000_000n }, f), 250_000_000n);
  assert.equal(pvSettlePayout(v, { pendingWithdrawShares: 250_000_000n, exitCapPayout: 240_000_000n }, f), 240_000_000n);
  assert.equal(pvSettlePayout(v, { pendingWithdrawShares: 0n, exitCapPayout: 0n }, f), 0n, "nothing queued: nothing paid (512)");
  // == op 3 burning the same queued shares in a vault WITH a delay; op 3 with delay 0 pays live, op 9 still caps
  const rc = { pendingWithdrawShares: 250_000_000n, exitCapPayout: 240_000_000n };
  assert.equal(pvSettlePayout(v, rc, f), pvQueuedPayout({ ...v, withdrawDelaySlots: 300n }, rc, 250_000_000n, f));
  assert.equal(pvQueuedPayout({ ...v, withdrawDelaySlots: 0n }, rc, 250_000_000n, f), 250_000_000n);
  // one dust share: floor(NAV / totalShares)
  assert.equal(pvSettlePayout(v, { pendingWithdrawShares: 1n, exitCapPayout: 1n }, f), 1n);
  assert.equal(pvSettlePayout(v, { pendingWithdrawShares: 1n, exitCapPayout: 0n }, f), 0n);
});

test("op 9 gate order: owner 111, destination 505 / 111 / 112, lockup 501, 512, 514, share bounds 108", () => {
  const bob = K(11), keeper = K(20), mint = K(2), other = K(9);
  const v = { totalShares: 10_000_000n, lockupSlots: 100n };
  const rc = { owner: bob, shares: 1_000_000n, lastDepositSlot: 1_000n, pendingWithdrawShares: 1n, withdrawUnlockSlot: 1_300n };
  const ok: { owner: PublicKey; dest: { owner: PublicKey; mint: PublicKey; initialized: boolean } | null; quoteMint: PublicKey } = { owner: bob, dest: { owner: bob, mint, initialized: true }, quoteMint: mint };
  const code = (a: typeof ok, slot: number, r = rc, f?: { totalIm: bigint }) => pvSettleProblem(v, r, a, slot, f)?.code ?? null;
  assert.equal(code(ok, 1_300), null, "matured: passes");
  assert.equal(code({ ...ok, owner: keeper }, 1_300), 111, "the owner account must be the receipt owner");
  assert.equal(code({ ...ok, dest: { owner: keeper, mint, initialized: true } }, 1_300), 111, "paid to the keeper: refused");
  assert.equal(code({ ...ok, dest: { owner: bob, mint: other, initialized: true } }, 1_300), 112, "another mint");
  assert.equal(code({ ...ok, dest: null }, 1_300), 505);
  assert.equal(code({ ...ok, dest: { owner: keeper, mint, initialized: true } }, 1_050), 111, "the destination is checked BEFORE the slot gates");
  assert.equal(code(ok, 1_050), 501, "lockup first");
  assert.equal(code(ok, 1_000, { ...rc, lastDepositSlot: 1_000n }, { totalIm: 1n }), 501);
  assert.equal(code(ok, 1_200), 514, "after the lockup, before the request's unlock");
  assert.equal(code(ok, 1_200, { ...rc, pendingWithdrawShares: 0n, withdrawUnlockSlot: 0n }), 512, "no request (512 is checked before the timer)");
  assert.equal(code(ok, 1_300, { ...rc, pendingWithdrawShares: 9_999_500n, shares: 9_999_500n }), 108, "the dead shares stay");
});
