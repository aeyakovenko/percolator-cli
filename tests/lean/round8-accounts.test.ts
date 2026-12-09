/**
 * The two programs that are new in round 8, on REAL accounts: the insurance module of percolator-lean 1bcb95f
 * (160 B pool with a withdraw delay, 104 B receipt) and the PercolatorVault that is the OracleAmm's LP — as the devnet
 * rehearsal of the round-8 migration left them (fixtures/devnet-r8-accounts.json, lean-devnet/r8/README.md), plus
 * the vault's builders and share math.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { PublicKey } from "@solana/web3.js";
import {
  parseMarket, parsePortfolio, parseOracleAmmCtx, parseInsPool, parseModuleInsReceipt, deriveInsPool, insQueuedWithdrawProblem, decodeBountySnapshot, INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, DEAD_INS_SHARES,
  parsePvVault, parsePvReceipt, deriveVaultAuthority, pvInitVault, pvSetVaultMatcher, pvDeposit, pvWithdraw, pvDepositMint, pvWithdrawPayout, pvFreeExcess, vaultMaxBurn, pvWithdrawProblem, setVaultMatcherProblems, vaultFeeTokProblems,
  PV_VAULT_SIZE, PV_RECEIPT_SIZE, DEAD_PV_SHARES, MAX_PV_LOCKUP_SLOTS, LEAN_CODE,
} from "../../src/lean/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fx = JSON.parse(fs.readFileSync(path.join(HERE, "fixtures/devnet-r8-accounts.json"), "utf8"));
const acc = (n: string) => Buffer.from(fx.accounts[n].data, "base64"), key = (n: string) => new PublicKey(fx.keys[n]), id = (n: string) => new PublicKey(fx.ids[n]);
const K = (i: number) => new PublicKey(Buffer.alloc(32, i + 1));

test("insurance module 1bcb95f on chain: 160 B pool at the 5-seed address, 104 B receipt, the queue, the monitor", () => {
  const pool = parseInsPool(acc("btcPool")), rc = parseModuleInsReceipt(acc("btcReceipt")), m = parseMarket(acc("btcMarket")), delay = BigInt(fx.ids.insWithdrawDelaySlots);
  assert.deepEqual([acc("btcPool").length, acc("btcReceipt").length, fx.accounts.btcPool.owner], [INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, fx.ids.insuranceModule]);
  assert.ok(delay > 0n && pool.withdrawDelaySlots === delay && pool.cooldownSlots === 0n && pool.market.equals(key("btcMarket")));
  assert.ok(deriveInsPool(id("insuranceModule"), key("btcMarket"), 0n, delay)[0].equals(key("btcPool")), "the pool is the 5-seed PDA of its market, cooldown and delay");
  assert.ok(!deriveInsPool(id("insuranceModule"), key("btcMarket"), 0n)[0].equals(key("btcPool")), "not the delay-0 address");
  assert.ok(m.insuranceAuth!.equals(key("btcPool")) && m.bufferAuth!.equals(id("funder")));
  assert.ok(rc.owner.equals(id("funder")) && rc.pool.equals(key("btcPool")) && rc.shares + DEAD_INS_SHARES <= pool.totalShares && rc.pendingWithdrawShares === 0n && rc.withdrawUnlockSlot === 0n, "our prize receipt has nothing queued");
  assert.equal(insQueuedWithdrawProblem(pool, rc, rc.shares, fx.slot)?.code, 511, "a Withdraw of the prize receipt needs a RequestWithdraw first");
  const raw = (n: string) => ({ owner: new PublicKey(fx.accounts[n].owner), data: acc(n) });
  const s = decodeBountySnapshot(id("percolator"), [{ symbol: "BTC", key: key("btcMarket"), insuranceAuth: key("btcPool"), bufferAuth: id("funder") }], [], [raw("btcMarket"), raw("btcPool"), raw("btcReceipt")],
    { insPools: [{ symbol: "BTC", program: id("insuranceModule"), pool: key("btcPool"), market: key("btcMarket"), cooldownSlots: 0n, withdrawDelaySlots: delay, owner: id("funder") }] });
  assert.deepEqual(s.problems, []);
  assert.match(s.line, / \| insLp=BTC:\$[0-9.]+ \(\d+\/\d+ shares\)$/);
  const wrong = decodeBountySnapshot(id("percolator"), [{ symbol: "BTC", key: key("btcMarket") }], [], [raw("btcMarket"), raw("btcPool"), raw("btcReceipt")], { insPools: [{ symbol: "BTC", program: id("insuranceModule"), pool: key("btcPool"), withdrawDelaySlots: 0n }] });
  assert.match(wrong.line, /ALERT=BTC insPool: withdrawDelaySlots \d+ != expected 0/);
});

test("PercolatorVault on chain: the vault's PDA owns the LP portfolio the ctx is pinned to; our receipt; what can leave", () => {
  const v = parsePvVault(acc("vault")), rc = parsePvReceipt(acc("vaultReceipt")), lp = parsePortfolio(acc("vaultPortfolio")), ctx = parseOracleAmmCtx(acc("ctx")), PV = id("percolatorVault");
  assert.deepEqual([acc("vault").length, acc("vaultReceipt").length, fx.accounts.vault.owner, fx.accounts.vaultReceipt.owner, fx.accounts.vaultPortfolio.owner], [PV_VAULT_SIZE, PV_RECEIPT_SIZE, fx.ids.percolatorVault, fx.ids.percolatorVault, fx.ids.percolator]);
  const [auth, bump] = deriveVaultAuthority(PV, key("vault"));
  assert.ok(auth.toBase58() === fx.ids.vaultAuthority && v.pdaBump === bump && lp.owner.equals(auth), "the LP portfolio's owner is the vault's PDA: no wallet can sign for it");
  assert.ok(v.vaultPortfolio.equals(key("vaultPortfolio")) && v.percolatorProgram.equals(id("percolator")) && v.lockupSlots === BigInt(fx.ids.vaultLockupSlots) && v.depositCap === 0n);
  assert.ok(lp.matcherCtx.equals(key("ctx")) && ctx.lpPfl!.equals(key("vaultPortfolio")), "bound both ways");
  assert.deepEqual(setVaultMatcherProblems(ctx, key("vaultPortfolio"), false), []);
  assert.equal(setVaultMatcherProblems(ctx, K(9), false).length, 1, "a ctx pinned to another portfolio must never be bound (the program does not check it)");
  assert.ok(rc.owner.equals(id("funder")) && rc.vault.equals(key("vault")) && rc.shares + DEAD_PV_SHARES <= v.totalShares);
  // with the cross position open against it, not everything can leave: the inventory's initial margin stays
  const open = lp.legs.filter((l) => l.rawBasis > 0n).length, nav = lp.capital + lp.totalLockedMm, mb = vaultMaxBurn(v, lp, rc.shares);
  assert.ok(open === 2 && lp.totalIm > 0n && pvFreeExcess(lp) === (lp.capital < nav - lp.totalIm ? lp.capital : nav - lp.totalIm));
  assert.ok(mb.burn < rc.shares && mb.payout <= mb.freeExcess && pvWithdrawPayout(mb.burn + 1n, v.totalShares, lp) > mb.freeExcess, "vaultMaxBurn is the largest burn the core lets through");
  assert.ok(mb.payout * 100n > nav * 85n, "most of the vault is withdrawable even with the inventory open");
  assert.equal(pvWithdrawProblem(v, rc, 1n, rc.lastDepositSlot + v.lockupSlots - 1n)?.code, 501);
  assert.equal(pvWithdrawProblem(v, rc, 1n, rc.lastDepositSlot + v.lockupSlots), null);
});

test("PercolatorVault builders and share math", () => {
  const PV = K(50), P = K(100), V = { dex: K(1), mint: K(2), vault: K(3) }, vault = K(40), [auth, bump] = deriveVaultAuthority(PV, vault);
  const init = pvInitVault(PV, { vault, payer: K(4), dex: K(1), vaultPortfolio: K(41), vaultFeeTok: K(42), percolatorProgram: P, matcherProgram: K(43), lockupSlots: 1500n, depositCap: 0n, minDeposit: 1_000_000n, allowedMarketIds: [9n, 10n] });
  assert.deepEqual([init.data.length, init.data[0], init.data[1], init.data[2], init.data.readBigUInt64LE(4), init.data.readBigUInt64LE(20), init.data.readBigUInt64LE(28), init.data.readBigUInt64LE(36)], [44, 0, bump, 2, 1500n, 1_000_000n, 9n, 10n]);
  assert.ok(init.keys.length === 8 && init.keys[0].isSigner && init.keys[4].pubkey.equals(auth) && !init.keys[4].isSigner);
  assert.throws(() => pvInitVault(PV, { vault, payer: K(4), dex: K(1), vaultPortfolio: K(41), vaultFeeTok: K(42), percolatorProgram: P, matcherProgram: K(43), lockupSlots: MAX_PV_LOCKUP_SLOTS + 1n, depositCap: 0n, minDeposit: 1_000_000n, allowedMarketIds: [9n] }), RangeError);
  const bind = pvSetVaultMatcher(PV, { vault, payer: K(4), vaultPortfolio: K(41), percolatorProgram: P, matcherCtx: K(44) });
  assert.deepEqual([Buffer.from(bind.data).toString("hex"), bind.keys.length, bind.keys[0].isSigner, bind.keys[5].pubkey.toBase58()], ["01", 6, true, K(44).toBase58()]);
  const mv = { vault, receipt: K(45), owner: K(11), vaultPortfolio: K(41), percolatorProgram: P, openLegMarkets: [K(5), K(6)] };
  const dep = pvDeposit(PV, V, { ...mv, sourceToken: K(12), amount: 7n, receiptSigner: true }), wd = pvWithdraw(PV, V, { ...mv, destToken: K(12), burnShares: 7n });
  assert.deepEqual([dep.data[0], dep.data.readBigUInt64LE(1), dep.keys.length, dep.keys[1].isSigner, dep.keys[2].isSigner, dep.keys[11].isWritable], [2, 7n, 12, true, true, false]);
  assert.deepEqual([wd.data[0], wd.data.readBigUInt64LE(1), wd.keys.length, wd.keys[2].isSigner, wd.keys[6].pubkey.toBase58()], [3, 7n, 13, true, auth.toBase58()]);
  // first deposit: the dead shares; later deposits at NAV = capital + locked margin, never while a gain is unrealised
  const f0 = { capital: 0n, totalLockedMm: 0n, totalIm: 0n, posPnlSum: 0n }, v0 = { totalShares: 0n, depositCap: 0n, minDeposit: 1_000_000n };
  assert.deepEqual(pvDepositMint(v0, f0, 10_000_000n), { ok: true, minted: 10_000_000n - DEAD_PV_SHARES, newTotalShares: 10_000_000n, nav: 0n });
  assert.equal((pvDepositMint(v0, f0, 999_999n) as { code: number }).code, 103);
  const f1 = { capital: 900n, totalLockedMm: 300n, totalIm: 400n, posPnlSum: 0n }, v1 = { totalShares: 2_400n, depositCap: 0n, minDeposit: 1_000_000n };
  assert.equal((pvDepositMint(v1, f1, 600n) as { minted: bigint }).minted, 1_200n);
  assert.equal((pvDepositMint(v1, { ...f1, posPnlSum: 5n }, 600n) as { code: number }).code, 119);
  assert.equal(pvWithdrawPayout(1_200n, 2_400n, f1), 600n);
  assert.equal(pvFreeExcess(f1), 800n);   // min(capital 900, 900 + 300 - 400)
  assert.deepEqual(vaultMaxBurn(v1, f1, 2_400n), { burn: 1_400n, payout: 700n, freeExcess: 800n });   // also totalShares - burn >= the 1,000 dead shares
  // the fee token account: the fields InitVault does not check
  const tok = Buffer.alloc(165); K(2).toBuffer().copy(tok, 0); auth.toBuffer().copy(tok, 32); tok[108] = 1;
  assert.deepEqual(vaultFeeTokProblems(tok, { mint: K(2), authority: auth }), []);
  const closable = Buffer.from(tok); closable.writeUInt32LE(1, 129); K(7).toBuffer().copy(closable, 133);
  assert.equal(vaultFeeTokProblems(closable, { mint: K(2), authority: auth }).length, 1);
  assert.equal(LEAN_CODE.percolator_vault.len, 31_248);
});
