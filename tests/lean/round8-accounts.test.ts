/**
 * The module pools and the LP vault of round 9 on REAL devnet accounts: the insurance module of percolator-lean 6addc73
 * (a market with an insurance pool AND a buffer pool, 136 B receipts: fixtures/devnet-r9-accounts.json, lean-devnet/6addc73)
 * and the 9db4c10 PercolatorVault / 1,856 B OracleAmm ctx (fixtures/devnet-r10-vault-accounts.json, written by
 * scripts/_r10-vaultport-devnet.ts fixture), plus the vault's builders and share math and the matcher's entry cap.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { PublicKey } from "@solana/web3.js";
import {
  parseMarket, parsePortfolio, parseOracleAmmCtx, parseInsPool, parseModuleInsReceipt, deriveInsPool, insQueuedWithdrawProblem, insQueuedWithdrawPayout, insPoolView, insShareValue, decodeBountySnapshot, INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, DEAD_INS_SHARES,
  parsePvVault, parsePvReceipt, deriveVaultAuthority, pvInitVault, pvSetVaultMatcher, pvDeposit, pvWithdraw, pvRequestWithdraw, pvCancelWithdraw, pvDepositMint, pvWithdrawPayout, pvQueuedPayout, pvFreeExcess, vaultMaxBurn, pvWithdrawProblem,
  pvRequestProblem, pvWithdrawReadySlot, pvRequestVaultAmmExit, pvCancelVaultAmmExit, pvLiveMarkIxs, pvAmmExitGate, ammEntryCapProblem, ammEntryCapMaxFill, ammEntryFillIm, planUnload, SIDE, setVaultMatcherProblems, vaultFeeTokProblems, accountKind, oracleAmmRequestExit, oracleAmmCancelExit,
  PV_VAULT_SIZE, PV_RECEIPT_SIZE, PV_MATCHER_CTX_SIZE, ORACLE_AMM_CTX_SIZE, DEAD_PV_SHARES, MAX_PV_LOCKUP_SLOTS, MAX_PV_WITHDRAW_DELAY_SLOTS, PV_ERRORS,
} from "../../src/lean/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fx = JSON.parse(fs.readFileSync(path.join(HERE, "fixtures/devnet-r9-accounts.json"), "utf8"));
const acc = (n: string) => Buffer.from(fx.accounts[n].data, "base64"), key = (n: string) => new PublicKey(fx.keys[n]), id = (n: string) => new PublicKey(fx.ids[n]);
const K = (i: number) => new PublicKey(Buffer.alloc(32, i + 1));
// the f09ce3f PercolatorVault / OracleAmm ctx: their own devnet deployment (scripts/_r9-vault-newabi-devnet.ts)
const vx = JSON.parse(fs.readFileSync(path.join(HERE, "fixtures/devnet-r10-vault-accounts.json"), "utf8"));
const vacc = (n: string) => Buffer.from(vx.accounts[n].data, "base64"), vkey = (n: string) => new PublicKey(vx.keys[n]), vid = (n: string) => new PublicKey(vx.ids[n]);

test("insurance module 6addc73 on chain: a market's insurance pool AND buffer pool (168 B bound to the marketId, 5-seed addresses by kind), 136 B receipts, the queue, the monitor", () => {
  const m = parseMarket(acc("market")), IM = id("insuranceModule"), funder = id("funder");
  const raw = (n: string) => ({ owner: new PublicKey(fx.accounts[n].owner), data: acc(n) });
  for (const [kind, pn, rn, delay] of [[0, "pool", "receipt", BigInt(fx.ids.insWithdrawDelaySlots)], [1, "bufPool", "bufReceipt", BigInt(fx.ids.bufWithdrawDelaySlots)]] as const) {
    const pool = parseInsPool(acc(pn)), rc = parseModuleInsReceipt(acc(rn));
    assert.deepEqual([acc(pn).length, acc(rn).length, fx.accounts[pn].owner, fx.accounts[rn].owner, pool.poolKind], [INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, fx.ids.insuranceModule, fx.ids.insuranceModule, kind]);
    assert.ok(delay > 0n && pool.withdrawDelaySlots === delay && pool.cooldownSlots === 0n && pool.market.equals(key("market")));
    assert.ok(deriveInsPool(IM, key("market"), 0n, delay, kind)[0].equals(key(pn)), "the pool is the 5-seed PDA of its kind, market, cooldown and delay");
    assert.ok(!deriveInsPool(IM, key("market"), 0n, delay, kind === 0 ? 1 : 0)[0].equals(key(pn)) && !deriveInsPool(IM, key("market"), 0n, 0n, kind)[0].equals(key(pn)), "not the other kind's address, not the delay-0 address");
    assert.ok((kind === 0 ? m.insuranceAuth! : m.bufferAuth!).equals(key(pn)), "the market's authority of that bucket is the pool");
    assert.ok(rc.owner.equals(funder) && rc.pool.equals(key(pn)) && rc.shares + DEAD_INS_SHARES <= pool.totalShares && rc.pendingWithdrawShares === 0n && rc.withdrawUnlockSlot === 0n && rc.exitCapPayout === 0n && rc.withdrawRequestSlot === 0n, "our prize receipt has nothing queued");
    assert.ok(rc.startSlot > 0n && rc.startSlot === rc.lastDepositSlot && rc.minShares === rc.shares, "bookkeeping of a receipt that was funded once");
    assert.equal(insQueuedWithdrawProblem(pool, rc, rc.shares, fx.slot)?.code, 511, "a Withdraw of the prize receipt needs a RequestWithdraw first");
    // the value of our shares: of Market.insurance for kind 0, of Market.buffer for kind 1
    const view = insPoolView(kind, { insurance: m.insurance, insFronted: m.insFronted, buffer: m.buffer! }), v = insShareValue(rc.shares, pool.totalShares, view);
    assert.equal(view.insurance, kind === 0 ? m.insurance : m.buffer);
    assert.ok(v.cash > 0n && v.cash <= view.insurance && insQueuedWithdrawPayout(pool, rc, rc.shares, view.insurance).payout === v.cash, "nothing queued: the live value");
  }
  const spec = (pn: string, delay: string) => ({ symbol: fx.symbol, program: IM, pool: key(pn), market: key("market"), cooldownSlots: 0n, withdrawDelaySlots: BigInt(delay), owner: funder });
  const s = decodeBountySnapshot(id("percolator"), [{ symbol: fx.symbol, key: key("market"), insuranceAuth: key("pool"), bufferAuth: key("bufPool") }], [], [raw("market"), raw("pool"), raw("receipt"), raw("bufPool"), raw("bufReceipt")],
    { insPools: [spec("pool", fx.ids.insWithdrawDelaySlots), spec("bufPool", fx.ids.bufWithdrawDelaySlots)] });
  assert.deepEqual(s.problems, []);
  assert.match(s.line, new RegExp(` \\| insLp=${fx.symbol}:\\$[0-9.]+ \\(\\d+/\\d+ shares\\),${fx.symbol}\\.buf:\\$[0-9.]+ \\(\\d+/\\d+ shares\\)$`));
  const wrong = decodeBountySnapshot(id("percolator"), [{ symbol: fx.symbol, key: key("market") }], [], [raw("market"), raw("pool"), raw("receipt")], { insPools: [{ symbol: fx.symbol, program: IM, pool: key("pool"), withdrawDelaySlots: 0n }] });
  assert.match(wrong.line, /ALERT=\w+ insPool: withdrawDelaySlots \d+ != expected 0/);
  // a buffer pool handed in as the market's INSURANCE pool is caught by the pool's own kind byte
  const swapped = decodeBountySnapshot(id("percolator"), [{ symbol: fx.symbol, key: key("market") }], [], [raw("market"), raw("bufPool"), raw("receipt")], { insPools: [{ symbol: fx.symbol, program: IM, pool: key("bufPool") }] });
  assert.match(swapped.line, /insReceipt: receipt\.pool/);
});

test("PercolatorVault 9db4c10 on chain: 296 B vault with a withdraw delay, 152 B receipt with a queued request, the 1,856 B ctx; what can leave", () => {
  const v = parsePvVault(vacc("vault")), rc = parsePvReceipt(vacc("vaultReceipt")), lp = parsePortfolio(vacc("vaultPortfolio")), ctx = parseOracleAmmCtx(vacc("ctx")), PV = vid("percolatorVault");
  const delay = BigInt(vx.ids.vaultWithdrawDelaySlots), lockup = BigInt(vx.ids.vaultLockupSlots);
  assert.deepEqual([vacc("vault").length, vacc("vaultReceipt").length, vacc("ctx").length, vx.accounts.vault.owner, vx.accounts.vaultReceipt.owner, vx.accounts.vaultPortfolio.owner, vx.accounts.ctx.owner],
    [PV_VAULT_SIZE, PV_RECEIPT_SIZE, ORACLE_AMM_CTX_SIZE, vx.ids.percolatorVault, vx.ids.percolatorVault, vx.ids.percolator, vx.ids.oracleAmmMatcher]);
  assert.deepEqual([PV_VAULT_SIZE, PV_RECEIPT_SIZE, PV_MATCHER_CTX_SIZE], [296, 152, 1856]);
  const [auth, bump] = deriveVaultAuthority(PV, vkey("vault"));
  assert.ok(auth.toBase58() === vx.ids.vaultAuthority && v.pdaBump === bump && lp.owner.equals(auth), "the LP portfolio's owner is the vault's PDA: no wallet can sign for it");
  assert.ok(v.vaultPortfolio.equals(vkey("vaultPortfolio")) && v.percolatorProgram.equals(vid("percolator")) && v.matcherProgram.equals(vid("oracleAmmMatcher")) && v.lockupSlots === lockup && v.depositCap === 0n);
  assert.deepEqual([v.withdrawDelaySlots, v.totalDeposited, v.totalTakeoverFees, v.totalTakeoverCount], [delay, 21_000_000n, 0n, 0n], "the new tail of the vault: the delay and the counters ($20 + a $1 top-up deposited)");
  // the ctx: the cooldown block sits between percolatorProg and the market slots
  assert.ok(lp.matcherCtx.equals(vkey("ctx")) && ctx.lpPfl!.equals(vkey("vaultPortfolio")), "bound both ways");
  assert.deepEqual(setVaultMatcherProblems(ctx, vkey("vaultPortfolio"), false), []);
  assert.equal(setVaultMatcherProblems(ctx, K(9), false).length, 1);
  assert.equal(accountKind(vacc("ctx")), "oracleAmmCtx");
  const m = parseMarket(vacc("btcMarket"));
  assert.deepEqual([ctx.cooldownSlots, ctx.exitRequestSlot, ctx.exitUnlockSlot, ctx.totalFillCount], [BigInt(vx.ids.ammCooldownSlots), 0n, 0n, 0n], "no exit is pending (nobody can request one for a vault's ctx)");
  assert.ok(ctx.startSlot > 0n && ctx.lastRewardSlot === ctx.startSlot && ctx.minEquity === 20_000_000n, "minEquity: the LP's equity at the first quote");
  assert.deepEqual([ctx.percolatorProgram.toBase58(), ctx.slots.length, ctx.slots[0].marketId, ctx.slots[0].maxInvQty, ctx.slots[0].maxFillQty, ctx.slots[0].tradeFeeBps, ctx.slots[0].feedType, ctx.baseSpreadBps, ctx.ewmaDecaySlots],
    [vx.ids.percolator, 1, m.marketId, 200n, 50n, m.tradeFeeBps, 1, 3n, 150n], "the market slot is read at stride 184");
  // 9db4c10: the slot carries the market's imBps / minMm (copied at init) — what the entry cap charges a fill
  assert.deepEqual([ctx.slots[0].imBps, ctx.slots[0].minMm, ctx.slots[0].lastAmmInv, ctx.slots[0].feedAccount.toBase58().length > 30], [m.imBps, m.minMm, 0n, true]);
  { const cap = { lpEquity: lp.capital + lp.totalLockedMm, lpTotalIm: lp.totalIm, imBps: ctx.slots[0].imBps, minMm: ctx.slots[0].minMm, refPrice: m.markPrice };
    // $21 of equity: $2.10 may be carried, the 20-unit leg holds $1 (the minMm floor), $1.10 is left = one more floor
    assert.deepEqual([cap.lpTotalIm, cap.lpEquity / 10n >= 2_100_000n, ammEntryCapProblem(cap, 1n), ammEntryCapProblem({ ...cap, lpTotalIm: cap.lpTotalIm + 200_000n }, 1n)?.code], [1_000_000n, true, null, 609]);
    const mx = ammEntryCapMaxFill(cap)!; assert.ok(mx > 0n && ammEntryCapProblem(cap, mx) === null && ammEntryCapProblem(cap, mx + 1n + mx / 100_000n)?.code === 609 && ammEntryFillIm(cap, 1n) === cap.minMm); }
  // our receipt: half of the first deposit queued, then topped up (the queue stays, the lockup restarts)
  assert.ok(rc.owner.equals(vid("funder")) && rc.vault.equals(vkey("vault")) && rc.shares + DEAD_PV_SHARES <= v.totalShares);
  assert.deepEqual([rc.pendingWithdrawShares, rc.withdrawUnlockSlot - rc.withdrawRequestSlot, rc.minShares, rc.startSlot === rc.lastDepositSlot, rc.lastAccrualSlot === rc.lastDepositSlot, rc.lastDepositSlot > rc.withdrawRequestSlot],
    [9_999_500n, delay, 19_999_000n, true, true, true]);
  assert.ok(rc.exitCapPayout > 9_990_000n && rc.exitCapPayout < 10_010_000n && rc.cumShareSlots > (rc.minShares - rc.pendingWithdrawShares) * (rc.lastDepositSlot - rc.withdrawRequestSlot) && (rc.cumShareSlots - (rc.minShares - rc.pendingWithdrawShares) * (rc.lastDepositSlot - rc.withdrawRequestSlot)) % rc.minShares === 0n,
    "the cap is the queued shares' NAV at the request; queued shares stopped earning share-slots at the request");
  const lock = rc.lastDepositSlot + lockup, ready = pvWithdrawReadySlot(v, rc)!, q = rc.pendingWithdrawShares;
  assert.equal(ready, rc.withdrawUnlockSlot > lock ? rc.withdrawUnlockSlot : lock);
  assert.equal(pvWithdrawProblem(v, rc, q, lock - 1n)?.code, 501);
  assert.equal(pvWithdrawProblem(v, rc, q, lock)?.code, 514, "past the lockup, before the request's timer");
  assert.equal(pvWithdrawProblem(v, rc, q + 1n, ready)?.code, 513);
  assert.equal(pvWithdrawProblem(v, rc, q, ready), null);
  assert.equal(pvWithdrawProblem(v, { ...rc, pendingWithdrawShares: 0n }, q, ready)?.code, 512);
  assert.equal(pvWithdrawReadySlot(v, { ...rc, pendingWithdrawShares: 0n }), null);
  assert.equal(pvRequestProblem(v, rc, 1n)?.code, 515);
  assert.equal(pvRequestProblem(v, { ...rc, pendingWithdrawShares: 0n }, rc.shares), null);
  // what can leave: the queued shares, at no more than the request's snapshot; without the queue, all but the inventory's initial margin
  const open = lp.legs.filter((l) => l.rawBasis > 0n).length, nav = lp.capital + lp.totalLockedMm, mb = vaultMaxBurn(v, lp, rc), live = pvWithdrawPayout(q, v.totalShares, lp);
  assert.ok(open === 1 && lp.totalIm > 0n && pvFreeExcess(lp) === (lp.capital < nav - 5n * lp.totalIm ? lp.capital : nav - 5n * lp.totalIm), "5 x the inventory's initial margin stays (efb6525)");
  assert.deepEqual([mb.burn, mb.payout], [q, live < rc.exitCapPayout ? live : rc.exitCapPayout]);
  assert.equal(pvQueuedPayout(v, rc, q, lp), mb.payout);
  const noQueue = vaultMaxBurn({ ...v, withdrawDelaySlots: 0n }, lp, rc);
  assert.ok(noQueue.burn > q && noQueue.burn < rc.shares && noQueue.payout <= noQueue.freeExcess && pvWithdrawPayout(noQueue.burn + 1n, v.totalShares, lp) > noQueue.freeExcess, "without a delay: the largest burn that leaves 5 x the initial margin");
  // the 2bb0aa2 layouts are another ABI: rejected, never misread
  assert.throws(() => parsePvVault(vacc("vault").subarray(0, 264)), /bad size/);
  assert.throws(() => parsePvReceipt(vacc("vaultReceipt").subarray(0, 88)), /bad size/);
  assert.throws(() => parseOracleAmmCtx(vacc("ctx").subarray(0, 1792)), /size/, "a 1,792 B ctx (f09ce3f .. 747e2c9) is another ABI");
});

test("PercolatorVault / OracleAmm exit builders and the share math with a queue", () => {
  const PV = K(50), P = K(100), V = { dex: K(1), mint: K(2), vault: K(3) }, vault = K(40), [auth, bump] = deriveVaultAuthority(PV, vault);
  const iv = { vault, payer: K(4), dex: K(1), vaultPortfolio: K(41), vaultFeeTok: K(42), percolatorProgram: P, matcherProgram: K(43), lockupSlots: 1500n, depositCap: 0n, minDeposit: 1_000_000n, allowedMarketIds: [9n, 10n], withdrawDelaySlots: 2800n };
  const init = pvInitVault(PV, iv);
  assert.deepEqual([init.data.length, init.data[0], init.data[1], init.data[2], init.data.readBigUInt64LE(4), init.data.readBigUInt64LE(20), init.data.readBigUInt64LE(28), init.data.readBigUInt64LE(36), init.data.readBigUInt64LE(44)], [52, 0, bump, 2, 1500n, 1_000_000n, 9n, 10n, 2800n]);
  assert.ok(init.keys.length === 8 && init.keys[0].isSigner && init.keys[4].pubkey.equals(auth) && !init.keys[4].isSigner);
  assert.throws(() => pvInitVault(PV, { ...iv, lockupSlots: MAX_PV_LOCKUP_SLOTS + 1n, allowedMarketIds: [9n] }), RangeError);
  assert.throws(() => pvInitVault(PV, { ...iv, withdrawDelaySlots: MAX_PV_WITHDRAW_DELAY_SLOTS + 1n }), RangeError);
  const bind = pvSetVaultMatcher(PV, { vault, payer: K(4), vaultPortfolio: K(41), percolatorProgram: P, matcherCtx: K(44) });
  assert.deepEqual([Buffer.from(bind.data).toString("hex"), bind.keys.length, bind.keys[0].isSigner, bind.keys[5].pubkey.toBase58()], ["01", 6, true, K(44).toBase58()]);
  const mv = { vault, receipt: K(45), owner: K(11), vaultPortfolio: K(41), percolatorProgram: P, openLegMarkets: [K(5), K(6)] };
  const dep = pvDeposit(PV, V, { ...mv, sourceToken: K(12), amount: 7n, receiptSigner: true, minSharesOut: 6n }), wd = pvWithdraw(PV, V, { ...mv, destToken: K(12), burnShares: 7n });
  assert.deepEqual([dep.data.length, dep.data[0], dep.data.readBigUInt64LE(1), dep.data.readBigUInt64LE(9), dep.keys.length, dep.keys[1].isSigner, dep.keys[2].isSigner, dep.keys[11].isWritable], [17, 2, 7n, 6n, 12, true, true, false]);
  assert.equal(pvDeposit(PV, V, { ...mv, sourceToken: K(12), amount: 7n }).data.readBigUInt64LE(9), 0n, "no floor by default");
  assert.deepEqual([wd.data[0], wd.data.readBigUInt64LE(1), wd.keys.length, wd.keys[2].isSigner, wd.keys[6].pubkey.toBase58()], [3, 7n, 13, true, auth.toBase58()]);
  const req = pvRequestWithdraw(PV, { ...mv, shares: 5n }), can = pvCancelWithdraw(PV, { vault, receipt: K(45), owner: K(11) });
  assert.deepEqual([Buffer.from(req.data).toString("hex"), req.keys.map((k) => `${k.isWritable ? "w" : "r"}${k.isSigner ? "s" : ""}`).join(" "), req.keys[3].pubkey.toBase58(), req.keys[4].pubkey.toBase58()], ["050500000000000000", "w w rs r r r r", K(41).toBase58(), P.toBase58()], "f55ecf6: the vault is writable (totalPendingShares)");
  assert.deepEqual([Buffer.from(can.data).toString("hex"), can.keys.map((k) => `${k.isWritable ? "w" : "r"}${k.isSigner ? "s" : ""}`).join(" ")], ["06", "w w rs"]);
  // f55ecf6 ops 7 / 8: permissionless, the vault PDA (never a signer here) signs the matcher's op 3 / op 4 by CPI
  for (const [b, op] of [[pvRequestVaultAmmExit, 7], [pvCancelVaultAmmExit, 8]] as const) { const x = b(PV, { vault, vaultPortfolio: K(41), matcherProgram: K(43), matcherCtx: K(44) });
    assert.deepEqual([[...x.data], x.keys.map((k) => `${k.isWritable ? "w" : "r"}${k.isSigner ? "s" : ""}`).join(" "), x.keys[2].pubkey.toBase58(), x.keys[4].pubkey.toBase58()], [[op], "r r r r w", auth.toBase58(), K(44).toBase58()]); }
  assert.throws(() => pvRequestVaultAmmExit(PV, { vault, vaultPortfolio: K(41), matcherProgram: K(43), matcherCtx: K(43) }), /distinct/);
  assert.equal(PV_ERRORS[517], "insufficientLiquidity");
  // the live-mark cranks: one adapter Crank per market (deduplicated), in order, before the refreshes
  const lm = pvLiveMarkIxs(K(60), P, [{ market: K(5), adapterCfg: K(61), feed: K(62) }, { market: K(6), adapterCfg: K(63), feed: K(64) }, { market: K(5), adapterCfg: K(61), feed: K(62) }]);
  assert.deepEqual(lm.map((x) => [x.programId.toBase58(), x.keys[0].pubkey.toBase58(), x.keys[1].pubkey.toBase58(), x.keys[2].pubkey.toBase58(), x.keys.length]),
    [[K(60).toBase58(), K(61).toBase58(), K(5).toBase58(), K(62).toBase58(), 5], [K(60).toBase58(), K(63).toBase58(), K(6).toBase58(), K(64).toBase58(), 5]]);
  // the AMM-exit gate (handleRequestVaultAmmExit / handleCancelVaultAmmExit)
  const g = (P0: bigint, T: bigint, capital: bigint, locked: bigint, im: bigint) => pvAmmExitGate({ totalShares: T, totalPendingShares: P0 }, { capital, totalLockedMm: locked, totalIm: im });
  assert.deepEqual([g(0n, 1_000_000n, 900n, 100n, 50n).requestCode, g(0n, 1_000_000n, 900n, 100n, 50n).cancelCode], [512, null], "nothing queued: no exit to start, a cancel always passes");
  const dust = g(1n, 1_000_000n, 900_000n, 100_000n, 50_000n);
  assert.deepEqual([dust.shortfall, dust.requestCode, dust.cancelCode], [false, 517, null], "one dust share queued: no exit, and it cannot keep one alive");
  const all = g(999_000n, 1_000_000n, 900_000n, 100_000n, 50_000n);
  assert.deepEqual([all.pendVal, all.shortfall, all.requestCode, all.cancelCode], [999_000n, true, null, 515], "the whole vault queued: pendVal > free capital -> exit, no cancel");
  const im = g(400_000n, 1_000_000n, 900_000n, 100_000n, 130_000n);   // pendVal 400k <= capital; remEq 600k / 5 = 120k < 130k IM
  assert.deepEqual([im.pendVal, im.remEq, im.shortfall, im.requestCode, im.cancelCode], [400_000n, 600_000n, true, null, 515], "the IM leg of the gate");
  assert.equal(g(400_000n, 1_000_000n, 900_000n, 100_000n, 120_000n).shortfall, false, "exactly a fifth: no shortfall");
  assert.throws(() => pvRequestWithdraw(PV, { ...mv, shares: 0n }), RangeError);
  for (const [b, op] of [[oracleAmmRequestExit, 3], [oracleAmmCancelExit, 4]] as const) { const x = b(K(18), { ctx: K(17), lpPortfolio: K(13), lpOwner: K(11) });
    assert.deepEqual([[...x.data], x.keys.map((k) => `${k.isWritable ? "w" : "r"}${k.isSigner ? "s" : ""}`).join(" "), x.keys[2].pubkey.toBase58()], [[op], "w r rs", K(11).toBase58()]); }
  assert.deepEqual([PV_ERRORS[511], PV_ERRORS[512], PV_ERRORS[513], PV_ERRORS[514], PV_ERRORS[515], PV_ERRORS[516]], ["minSharesNotMet", "withdrawNotRequested", "withdrawExceedsRequest", "withdrawTimerActive", "withdrawAlreadyPending", "takeoverFeeShort"]);
  // first deposit: the dead shares; later deposits at NAV = capital + locked margin, never while a gain is unrealised
  const f0 = { capital: 0n, totalLockedMm: 0n, totalIm: 0n, posPnlSum: 0n }, v0 = { totalShares: 0n, depositCap: 0n, minDeposit: 1_000_000n };
  assert.deepEqual(pvDepositMint(v0, f0, 10_000_000n), { ok: true, minted: 10_000_000n - DEAD_PV_SHARES, newTotalShares: 10_000_000n, nav: 0n });
  assert.equal((pvDepositMint(v0, f0, 999_999n) as { code: number }).code, 103);
  const f1 = { capital: 900n, totalLockedMm: 300n, totalIm: 80n, posPnlSum: 0n }, v1 = { totalShares: 2_400n, depositCap: 0n, minDeposit: 1_000_000n, withdrawDelaySlots: 0n, lockupSlots: 5n };
  assert.equal((pvDepositMint(v1, f1, 600n) as { minted: bigint }).minted, 1_200n);
  assert.equal((pvDepositMint(v1, { ...f1, posPnlSum: 5n }, 600n) as { code: number }).code, 119);
  assert.equal(pvWithdrawPayout(1_200n, 2_400n, f1), 600n);
  assert.equal(pvFreeExcess(f1), 800n);   // min(capital 900, 900 + 300 - 5 x 80)
  assert.deepEqual([pvFreeExcess({ ...f1, totalIm: 240n }), pvFreeExcess({ ...f1, totalIm: 241n }), pvFreeExcess({ ...f1, totalIm: 0n })], [0n, 0n, 900n], "NAV <= 5 x IM: nothing can leave while the position is open");
  const r0 = { shares: 2_400n, pendingWithdrawShares: 0n, exitCapPayout: 0n, lastDepositSlot: 100n, withdrawUnlockSlot: 0n };
  assert.deepEqual(vaultMaxBurn(v1, f1, r0), { burn: 1_400n, payout: 700n, freeExcess: 800n });   // also totalShares - burn >= the 1,000 dead shares
  assert.equal(pvWithdrawProblem(v1, r0, 1_400n, 105n), null, "no delay: no request needed");
  // efb6525: no withdraw in the slot of the last deposit while a position is open, even without a lockup
  const v00 = { ...v1, lockupSlots: 0n };
  assert.deepEqual([pvWithdrawProblem(v00, r0, 1n, 100n, f1)?.code, pvWithdrawProblem(v00, r0, 1n, 101n, f1), pvWithdrawProblem(v00, r0, 1n, 100n, { totalIm: 0n }), pvWithdrawProblem(v00, r0, 1n, 100n)], [501, null, null, null]);
  // a vault with a withdraw delay: only queued shares leave, at most at the request's snapshot (here below the live NAV share)
  const vq = { ...v1, withdrawDelaySlots: 10n }, rq = { ...r0, shares: 1_400n, pendingWithdrawShares: 1_000n, exitCapPayout: 400n, withdrawUnlockSlot: 120n };
  assert.deepEqual([pvQueuedPayout(vq, rq, 1_000n, f1), pvQueuedPayout(vq, rq, 500n, f1), pvQueuedPayout(v1, rq, 1_000n, f1)], [400n, 200n, 500n]);
  assert.deepEqual(vaultMaxBurn(vq, f1, rq), { burn: 1_000n, payout: 400n, freeExcess: 800n });
  assert.deepEqual(vaultMaxBurn(vq, { ...f1, totalIm: 200n }, rq), { burn: 502n, payout: 200n, freeExcess: 200n }, "free excess 200: the cap (0.4 per share) lets 502 shares out where the live price (0.5) would let 401");
  assert.deepEqual(vaultMaxBurn(vq, f1, { ...rq, pendingWithdrawShares: 0n, exitCapPayout: 0n }), { burn: 0n, payout: 0n, freeExcess: 800n });
  assert.deepEqual([pvWithdrawProblem(vq, rq, 1_000n, 104n)?.code, pvWithdrawProblem(vq, rq, 1_000n, 119n)?.code, pvWithdrawProblem(vq, rq, 1_001n, 120n)?.code, pvWithdrawProblem(vq, rq, 1_000n, 120n), pvWithdrawProblem(vq, { ...rq, pendingWithdrawShares: 0n }, 1n, 120n)?.code],
    [501, 514, 513, null, 512]);
  assert.deepEqual([pvWithdrawReadySlot(vq, rq), pvWithdrawReadySlot(v1, rq), pvRequestProblem(vq, rq, 1n)?.code, pvRequestProblem(vq, { ...rq, pendingWithdrawShares: 0n }, 1_401n)?.code], [120n, 105n, 515, 108]);
  // the fee token account: what InitVault checks, and the two fields it does not
  const tok = Buffer.alloc(165); K(2).toBuffer().copy(tok, 0); auth.toBuffer().copy(tok, 32); tok[108] = 1;
  assert.deepEqual(vaultFeeTokProblems(tok, { mint: K(2), authority: auth }), []);
  const closable = Buffer.from(tok); closable.writeUInt32LE(1, 129); K(7).toBuffer().copy(closable, 133);
  assert.equal(vaultFeeTokProblems(closable, { mint: K(2), authority: auth }).length, 1);
});

test("OracleAmm entry cap (9db4c10): the fill's margin with the minMm floor, the largest fill, planUnload cut to it", () => {
  const E6 = 1_000_000n, c = { lpEquity: 3_795n * E6, lpTotalIm: 0n, imBps: 500n, minMm: E6, refPrice: 50_000n * E6 };
  // IM 500: all inventory <= 2 x the LP's equity ($7,590 = 151,800 units at $50,000)
  assert.equal(ammEntryCapMaxFill(c), 151_800n);
  assert.deepEqual([ammEntryFillIm(c, 151_800n), ammEntryFillIm(c, 1n), ammEntryCapProblem(c, 151_800n), ammEntryCapProblem(c, 151_801n)?.code], [379_500_000n, E6, null, 609]);
  // the round-10 layout: cross $6,555 + canary $198 of notional = $337.65 of the $379.50 the LP may carry; $837 of notional left
  const used = { ...c, lpTotalIm: 337_650_000n };
  assert.equal(ammEntryCapMaxFill(used), 16_740n);
  assert.equal(ammEntryCapMaxFill({ ...used, lpTotalIm: 379_000_000n }), 0n, "room below the minMm floor: nothing");
  assert.equal(ammEntryCapMaxFill({ ...c, imBps: 0n }), null);
  const base = { maxFillQty: 10_000n, maxInvQty: 1_000_000n, markPrice: 50_000n * E6, slippageBps: 100n, maxFills: 8 };
  // a long unloaded into an AMM that is SHORT reduces its inventory: never capped, whatever the room
  const red = planUnload({ ...base, side: SIDE.LONG, qty: 30_000n, lpSide: SIDE.SHORT, lpQty: 131_100n, imCap: { ...used, lpTotalIm: 379_500_000n } });
  assert.deepEqual([red.fills.map((f) => [f.mode, f.qty]), red.left, red.cappedBy], [[[1, 10_000n], [1, 10_000n], [1, 10_000n]], 0n, ""]);
  // a short unloaded into an AMM that is SHORT too adds to it: cut to the room, the rest waits
  const inc = planUnload({ ...base, side: SIDE.SHORT, qty: 30_000n, lpSide: SIDE.SHORT, lpQty: 131_100n, imCap: used });
  assert.deepEqual([inc.fills.map((f) => [f.mode, f.qty]), inc.left, inc.cappedBy], [[[4, 10_000n], [4, 6_740n]], 13_260n, "initialMargin"]);
  assert.match(inc.note, /entry cap/);
  assert.equal(planUnload({ ...base, side: SIDE.SHORT, qty: 30_000n, lpSide: SIDE.SHORT, lpQty: 131_100n }).left, 0n, "without imCap: as before");
});
