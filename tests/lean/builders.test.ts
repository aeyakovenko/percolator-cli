/**
 * Client-side guards of the instruction builders (they throw where the program would reject, or where the encoding
 * would be ambiguous), the core arithmetic on an ADL-reduced side, the event decoder and the invariant checker.
 * The exact bytes of every builder are pinned by live-golden.test.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { PublicKey } from "@solana/web3.js";
import {
  createMarket, marketParamsProblem, packFundingCap, fundingCfgProblem, liquidate, setPortfolioMatcher, tradeWithMatcher, oracleAmmInit, oracleAmmQuoteIx, adapterInit, rewardInit, rewardSettleEpoch,
  depositBuffer, withdrawInsurance, insInitPool, insDeposit, insWithdraw, insRequestWithdraw, insCancelWithdraw, insQueuedWithdrawProblem, insQueuedWithdrawPayout, insPoolView, parseInsPool, parseModuleInsReceipt, deriveInsPool, INS_MAX_COOLDOWN_SLOTS, INS_MAX_WITHDRAW_DELAY_SLOTS,
  INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, MAGIC_INS_POOL, MAGIC_INS_RECEIPT, LEAN_ERRORS, initDex, clearDeadLeg, IX, TRADE_MODE, type MarketParams, type OracleAmmMarketSpec,
  effQtyCeil, legCloseCapExact, adlDustMargin, marginWithAdlFloor, netOraclePay, projectOracleK, deriveAdl, K_ZERO, K_SCALE, ADL_ONE,
  decodeSolLog64, EVT_SETTLE_EPOCH, checkDexInvariants, parseDex, parseMarket, parsePortfolio, DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, wrapSub64,
} from "../../src/lean/index.js";

const K = (i: number) => new PublicKey(Buffer.alloc(32, i + 1));
const P = K(100), V = { dex: K(1), mint: K(2), vault: K(3) };
const params: MarketParams = { initPrice: 50_000_000_000n, imBps: 500n, mmBps: 250n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 5n, maxOi: 1_000_000_000_000n, maxStaleness: 9000n, minMm: 1_000_000n, rewardRecipient: K(7) };

test("CreateMarket: the program's 103 checks are refused client-side; the shortest form that carries every field is emitted", () => {
  const mk = (p: MarketParams) => createMarket(P, { dex: K(1), market: K(5), mint: K(2), oracleAuth: K(6), params: p });
  assert.equal(marketParamsProblem(params), null);
  assert.equal(mk(params).data.length, 113);
  assert.equal(mk({ ...params, fundingCfg: packFundingCap(5) }).data.length, 121);
  assert.equal(mk({ ...params, maxFrontBps: 5000n }).data.length, 123);
  assert.equal(mk({ ...params, insuranceAuth: K(8) }).data.length, 155);
  assert.equal(mk({ ...params, bufferAuth: K(9) }).data.length, 187);
  assert.equal(mk({ ...params, tradeFeeBps: 0n, rewardRecipient: undefined }).data.length, 81);
  assert.equal(mk(params).keys.length, 4);
  assert.ok(mk(params).keys.every((k) => !k.isSigner), "no signer is read");
  for (const bad of [{ minMm: 0n }, { rewardRecipient: undefined }, { maxStaleness: 9001n }, { mmBps: 500n }, { maxMoveBps: 1501n }, { maxFrontBps: 10_001n }, { tradeFeeBps: 1001n }, { fundingCfg: 1001n << 32n }, { mmBps: 20n, liqFeeBps: 10n }] as Partial<MarketParams>[])
    assert.throws(() => mk({ ...params, ...bad }), RangeError, JSON.stringify(bad, (_, v) => (typeof v === "bigint" ? `${v}` : v)));
  assert.throws(() => createMarket(P, { dex: K(1), market: K(1), mint: K(2), oracleAuth: K(6), params }), /distinct/);
  assert.equal(fundingCfgProblem({ fundingCfg: 0n }), null);
  assert.throws(() => packFundingCap(0), RangeError);
  assert.throws(() => initDex(P, { dex: K(1), admin: K(4), mint: K(2), decimals: 9 }), /6-decimal/);
});

test("Liquidate / matcher / buffer builders: modes, signers, aliasing", () => {
  assert.throws(() => liquidate(P, V, { market: K(5), portfolio: K(10), liquidatorToken: K(12), mode: 2 }), RangeError);
  assert.throws(() => liquidate(P, V, { market: K(5), portfolio: K(10), liquidatorToken: K(12), mode: 1 }), /liqPortfolio/);
  const t = liquidate(P, V, { market: K(5), portfolio: K(10), liquidatorToken: K(12), mode: 1, reqQty: 5n, liqPortfolio: K(13), liqOwner: K(14) });
  assert.equal(t.keys.length, 9); assert.ok(t.keys[8].isSigner);
  assert.throws(() => setPortfolioMatcher(P, { portfolio: K(10), owner: K(11), matcherCtx: PublicKey.default }), /zero key/);
  const leg = { market: K(5), mode: TRADE_MODE.NETTED, takerIsLong: true, maxQty: 1n };
  const base = { dex: K(1), takerPortfolio: K(10), taker: K(11), lpPortfolio: K(13), matcherProgram: K(18), matcherCtx: K(17) };
  assert.throws(() => tradeWithMatcher(P, { ...base, legs: [] }), RangeError);
  assert.throws(() => tradeWithMatcher(P, { ...base, legs: [{ ...leg, mode: 2 }] }), RangeError);
  assert.throws(() => tradeWithMatcher(P, { ...base, legs: [leg], extraAccounts: [K(5)] }), /distinct/);
  assert.throws(() => tradeWithMatcher(P, { ...base, matcherProgram: P, legs: [leg] }), /percolator program itself/);
  assert.throws(() => depositBuffer(P, V, { market: K(5), depositor: K(11), sourceToken: K(12), amount: 0n }), RangeError);
  assert.throws(() => withdrawInsurance(P, V, { market: K(5), insuranceAuth: K(5), destToken: K(12), amount: 1n }), /distinct/);
  const op13 = clearDeadLeg(P, { dex: K(1), market: K(5), portfolio: K(10), otherMarkets: [K(5), K(15), K(15), K(16)] });
  assert.deepEqual([...op13.data], [IX.ClearDeadLeg]);
  assert.deepEqual(op13.keys.slice(3).map((k) => [k.pubkey.toBase58(), k.isWritable]), [[K(15).toBase58(), false], [K(16).toBase58(), false]], "the long form: the other legs' markets, read-only, de-duplicated");
});

test("InitOracleAmm / InitAdapter / InitReward / InsuranceModule: the frozen-at-birth bounds", () => {
  const slot: OracleAmmMarketSpec = { marketId: 3n, feed: K(21), feedType: 1, feedId: Buffer.alloc(32, 9), market: K(5), adapterCfg: K(22), maxInvQty: 100n, maxFillQty: 10n, maxFeedAge: 300n, maxConfBps: 50n };
  const amm = { ctx: K(17), percolator: P, lpPortfolio: K(13), baseSpreadBps: 3n, reduceSpreadBps: 3n, maxSkewBps: 1n, impactBps: 2n, confMultBps: 10_000n, maxUtilBps: 20_000n };
  const ok = oracleAmmInit(K(18), { ...amm, markets: [slot] });
  assert.ok(ok.keys[0].isSigner && ok.keys[0].pubkey.equals(K(17)), "the ctx signs");
  assert.ok(ok.keys[1].pubkey.equals(K(13)) && ok.keys[2].pubkey.equals(P), "account 1 = the pinned LP portfolio, account 2 = the percolator program");
  assert.equal(ok.keys.length, 3 + 3); assert.equal(ok.data.length, 64 + 80 + 8); assert.equal(ok.data.readBigUInt64LE(64 + 80), 0n, "cooldownSlots defaults to 0");
  assert.equal(oracleAmmInit(K(18), { ...amm, cooldownSlots: 2_800n, markets: [slot] }).data.readBigUInt64LE(64 + 80), 2_800n);
  assert.throws(() => oracleAmmInit(K(18), { ...amm, cooldownSlots: 1_512_001n, markets: [slot] }), RangeError);
  for (const bad of [{ maxUtilBps: 20_001n }, { maxUtilBps: 0n }, { confMultBps: 9_999n }, { baseSpreadBps: 0n, reduceSpreadBps: 0n, maxSkewBps: 0n }, { reduceSpreadBps: 4n }, { maxSkewBps: 7n }])
    assert.throws(() => oracleAmmInit(K(18), { ...amm, ...bad, markets: [slot] }), RangeError, JSON.stringify(bad, (_, v) => (typeof v === "bigint" ? `${v}` : v)));
  assert.throws(() => oracleAmmInit(K(18), { ...amm, markets: [{ ...slot, maxFeedAge: 301n }] }), RangeError);
  assert.throws(() => oracleAmmInit(K(18), { ...amm, markets: [{ ...slot, maxConfBps: 501n }] }), RangeError);
  assert.throws(() => oracleAmmInit(K(18), { ...amm, markets: [slot, { ...slot, feed: K(23), market: K(15), adapterCfg: K(24) }] }), /duplicate market id/);
  assert.throws(() => oracleAmmQuoteIx(K(18), { ctx: K(17), feed: K(21), lpPortfolio: K(13), offer: { mode: 2, takerIsLong: true, marketId: 3n, maxQty: 1n, markPrice: 1n, maxMoveBps: 250n }, seq: 1n }), RangeError);
  const ad = { cfg: K(22), payer: K(4), percolator: P, market: K(5), feed: K(21), feedType: 1, maxConfBps: 50n, fundingBpsPerStep: 1n };
  assert.ok(adapterInit(K(25), { ...ad, maxFeedAge: 9000n }).keys[0].isSigner, "the cfg signs");
  assert.throws(() => adapterInit(K(25), { ...ad, maxFeedAge: 9001n }), RangeError);
  assert.throws(() => adapterInit(K(25), { ...ad, maxFeedAge: 60n, quoteFeedId: Buffer.alloc(32) }), /requires feedId/);
  const rw = { cfg: K(27), payer: K(4), percolator: P, dex: K(1), market: K(5), quoteMint: K(2), quoteVault: K(28), targetMint: K(29), targetEscrow: K(30), epochSlots: 32n, minBatchQuote: 1n, reserveRateE6: 1n };
  assert.ok(rewardInit(K(26), { ...rw, burnMode: 0 }).keys[0].isSigner, "the cfg signs");
  assert.throws(() => rewardInit(K(26), { ...rw, burnMode: 1 }), /burnSink/);
  assert.throws(() => rewardInit(K(26), { ...rw, burnMode: 1, burnSink: K(28) }), /distinct from quoteVault/);
  assert.throws(() => rewardInit(K(26), { ...rw, burnMode: 0, targetEscrow: K(28) }), /distinct/);
  assert.throws(() => rewardSettleEpoch(K(26), { cfg: K(27), epochAcc: K(32), targetEscrow: K(30), targetMint: K(29), burnMode: 1 }), /burnSink/);
  // the pool's address carries its cooldown: another cooldown is another pool
  assert.ok(!deriveInsPool(K(35), K(5), 0n)[0].equals(deriveInsPool(K(35), K(5), 160n)[0]));
  assert.throws(() => insInitPool(K(35), { payer: K(4), market: K(5), dex: K(1), quoteMint: K(2), percolatorProgram: P, cooldownSlots: INS_MAX_COOLDOWN_SLOTS + 1n }), RangeError);
  const dep = insDeposit(K(35), V, { market: K(5), receipt: K(36), owner: K(11), percolatorProgram: P, poolCooldownSlots: 160n, sourceToken: K(12), amount: 5n, receiptSigner: true });
  assert.ok(dep.keys[0].pubkey.equals(deriveInsPool(K(35), K(5), 160n)[0]) && dep.keys[1].isSigner && dep.keys[2].isSigner);
});

test("InsuranceModule at 6addc73: the kind and the withdraw delay in the address, minShares, the queue and its exit cap, 168 B / 136 B accounts only", () => {
  const M = K(35), mk = K(5), a = { market: mk, receipt: K(36), owner: K(11), percolatorProgram: P, poolCooldownSlots: 0n };
  // delay 0 keeps the 4-seed address of the older builds; a delay is a fifth seed
  const p0 = deriveInsPool(M, mk, 0n)[0], pd = deriveInsPool(M, mk, 0n, 1500n)[0];
  assert.ok(p0.equals(deriveInsPool(M, mk, 0n, 0n)[0]) && !p0.equals(pd) && !pd.equals(deriveInsPool(M, mk, 0n, 1501n)[0]) && !pd.equals(deriveInsPool(M, mk, 1500n)[0]));
  const init = { payer: K(4), market: mk, dex: K(1), quoteMint: K(2), percolatorProgram: P, cooldownSlots: 0n };
  assert.equal(insInitPool(M, init).data.length, 18);
  const i26 = insInitPool(M, { ...init, withdrawDelaySlots: 1500n });
  assert.ok(i26.data.length === 26 && i26.data.readBigUInt64LE(18) === 1500n && i26.keys[0].pubkey.equals(pd));
  assert.throws(() => insInitPool(M, { ...init, withdrawDelaySlots: INS_MAX_WITHDRAW_DELAY_SLOTS + 1n }), RangeError);
  // Deposit: 9 B, or 17 B with minShares; every pool-naming instruction follows the delay
  const d9 = insDeposit(M, V, { ...a, sourceToken: K(12), amount: 5n }), d17 = insDeposit(M, V, { ...a, poolWithdrawDelaySlots: 1500n, sourceToken: K(12), amount: 5n, minShares: 4n, receiptSigner: true });
  assert.ok(d9.data.length === 9 && d9.keys[0].pubkey.equals(p0) && d17.data.length === 17 && d17.data.readBigUInt64LE(9) === 4n && d17.keys[0].pubkey.equals(pd));
  assert.ok(insWithdraw(M, V, { ...a, poolWithdrawDelaySlots: 1500n, destToken: K(12), burnShares: 5n }).keys[0].pubkey.equals(pd));
  const rq = insRequestWithdraw(M, { ...a, poolWithdrawDelaySlots: 1500n, shares: 7n });
  assert.deepEqual([rq.data.length, rq.data[0], rq.data.readBigUInt64LE(1), rq.keys.length], [9, 4, 7n, 4]);
  assert.ok(rq.keys[0].pubkey.equals(pd) && !rq.keys[0].isWritable && rq.keys[1].isWritable && rq.keys[2].isSigner && rq.keys[3].pubkey.equals(mk) && !rq.keys[3].isWritable);
  // a BUFFER pool (kind 1): its own seed tag, a 27 B InitPool (the delay is written even when 0), every instruction follows the kind
  const pb = deriveInsPool(M, mk, 0n, 1500n, 1)[0], pb0 = deriveInsPool(M, mk, 0n, 0n, 1)[0];
  assert.ok(!pb.equals(pd) && !pb0.equals(p0) && !pb.equals(pb0));
  const i27 = insInitPool(M, { ...init, withdrawDelaySlots: 1500n, poolKind: 1 }), i27z = insInitPool(M, { ...init, poolKind: 1 });
  assert.deepEqual([i27.data.length, i27.data.readBigUInt64LE(18), i27.data[26], i27.keys[0].pubkey.equals(pb)], [27, 1500n, 1, true]);
  assert.deepEqual([i27z.data.length, i27z.data.readBigUInt64LE(18), i27z.data[26], i27z.keys[0].pubkey.equals(pb0)], [27, 0n, 1, true]);
  assert.ok(insDeposit(M, V, { ...a, poolWithdrawDelaySlots: 1500n, poolKind: 1, sourceToken: K(12), amount: 5n }).keys[0].pubkey.equals(pb));
  assert.ok(insWithdraw(M, V, { ...a, poolWithdrawDelaySlots: 1500n, poolKind: 1, destToken: K(12), burnShares: 5n }).keys[0].pubkey.equals(pb));
  assert.ok(insRequestWithdraw(M, { ...a, poolWithdrawDelaySlots: 1500n, poolKind: 1, shares: 7n }).keys[0].pubkey.equals(pb));
  // what a pool of each kind sees of its market: the buffer has no fronting
  const mv = { insurance: 70n, insFronted: 30n, buffer: 55n };
  assert.deepEqual([insPoolView(0, mv), insPoolView(1, mv)], [{ insurance: 70n, insFronted: 30n }, { insurance: 55n, insFronted: 0n }]);
  // the exit cap: a queued burn is paid min(live, burn * cap / pending); what the cap cuts off stays in the pool
  const pay = (cash: bigint, burn: bigint, delay = 1500n) => insQueuedWithdrawPayout({ withdrawDelaySlots: delay, totalShares: 1000n }, { pendingWithdrawShares: 100n, exitCapPayout: 100n }, burn, cash);
  assert.deepEqual([pay(1000n, 100n), pay(500n, 100n), pay(2000n, 100n), pay(2000n, 40n), pay(2000n, 100n, 0n)],
    [{ payout: 100n, live: 100n, left: 0n }, { payout: 50n, live: 50n, left: 0n }, { payout: 100n, live: 200n, left: 100n }, { payout: 40n, live: 80n, left: 40n }, { payout: 200n, live: 200n, left: 0n }]);
  assert.throws(() => insRequestWithdraw(M, { ...a, shares: 0n }), RangeError);
  const cn = insCancelWithdraw(M, { receipt: K(36), owner: K(11) });
  assert.deepEqual([Buffer.from(cn.data).toString("hex"), cn.keys.length, cn.keys[1].isSigner], ["05", 2, true]);
  // the queue check of Withdraw
  const q = (pending: bigint, unlock: bigint, burn: bigint, slot: bigint, delay = 1500n) => insQueuedWithdrawProblem({ withdrawDelaySlots: delay }, { pendingWithdrawShares: pending, withdrawUnlockSlot: unlock }, burn, slot)?.code ?? null;
  assert.deepEqual([q(0n, 0n, 1n, 9n), q(5n, 100n, 6n, 200n), q(5n, 100n, 5n, 99n), q(5n, 100n, 5n, 100n), q(0n, 0n, 1n, 9n, 0n)], [511, 512, 513, null, null]);
  assert.equal(LEAN_ERRORS[513], "ins.withdrawTimerActive");
  // accounts: 160 B pools (byte 5 = the kind) / 136 B receipts; the 104 B receipts of 1bcb95f .. 2bb0aa2 are refused
  const pool = Buffer.alloc(INS_POOL_SIZE); pool.writeUInt32LE(MAGIC_INS_POOL, 0); pool.writeBigUInt64LE(1500n, 152);
  const rc = Buffer.alloc(MODULE_INS_RECEIPT_SIZE); rc.writeUInt32LE(MAGIC_INS_RECEIPT, 0); rc.writeBigUInt64LE(9n, 8); rc.writeBigUInt64LE(4n, 88); rc.writeBigUInt64LE(77n, 96);
  rc.writeBigUInt64LE(60n, 104); rc.writeBigUInt64LE(61n, 112); rc.writeBigUInt64LE(62n, 120); rc.writeBigUInt64LE(8n, 128);
  assert.deepEqual([parseInsPool(pool).withdrawDelaySlots, parseInsPool(pool).poolKind, MODULE_INS_RECEIPT_SIZE], [1500n, 0, 136]);
  pool[5] = 1; assert.equal(parseInsPool(pool).poolKind, 1); pool[5] = 2; assert.throws(() => parseInsPool(pool), /poolKind/);
  const pr = parseModuleInsReceipt(rc);
  assert.deepEqual([pr.shares, pr.pendingWithdrawShares, pr.withdrawUnlockSlot, pr.startSlot, pr.withdrawRequestSlot, pr.exitCapPayout, pr.minShares], [9n, 4n, 77n, 60n, 61n, 62n, 8n]);
  assert.throws(() => parseInsPool(pool.subarray(0, 152)), /bad size/);
  assert.throws(() => parseModuleInsReceipt(rc.subarray(0, 104)), /bad size/);
});

test("core arithmetic on an ADL-reduced side: ceil quantity, dust margin, remainder gate, one net oracle payment", () => {
  assert.equal(effQtyCeil(10n, 100n, 100n), 10n); assert.equal(effQtyCeil(10n, 33n, 100n), 4n); assert.equal(effQtyCeil(10n, 0n, 0n), 0n);
  assert.equal(legCloseCapExact(10n, 33n, 100n), 3n); assert.equal(legCloseCapExact(1n, 33n, 100n), 0n, "a 1-unit remainder on a reduced side cannot be closed through Trade");
  assert.equal(adlDustMargin(5n, 100n, 100n), 0n); assert.equal(adlDustMargin(5n, 50n, 100n), 1n); assert.equal(adlDustMargin(4_000_001n, 50n, 100n), 3n);
  assert.equal(marginWithAdlFloor(0n, 50n, 100n, 1_000_000n, 250n, 7n), 0n);
  assert.equal(marginWithAdlFloor(1_000_000n, 100n, 100n, 50_000_000_000n, 250n, 7n), 1_250_000_000n);
  assert.equal(marginWithAdlFloor(1n, 50n, 100n, 1_000_000n, 250n, 7n), 7n, "the minMm floor");
  assert.equal(deriveAdl(50n, 100n), ADL_ONE / 2n); assert.equal(deriveAdl(0n, 0n), ADL_ONE);
  assert.deepEqual(netOraclePay(100n, 110n, 0, 3n), { winLong: true, delta: 7n }, "the longs pay funding against an up move");
  assert.deepEqual(netOraclePay(100n, 110n, 0, 30n), { winLong: false, delta: 20n });
  assert.deepEqual(netOraclePay(100n, 100n, 1, 5n), { winLong: true, delta: 5n });
  const m = { markPrice: 100n, kLong: K_ZERO, kShort: K_ZERO, oiLong: 50n, oiShort: 50n, rawBasisLong: 100n, rawBasisShort: 50n };
  assert.deepEqual(projectOracleK(m, 110n), { kLong: K_ZERO + (50n * 10n * K_SCALE) / 100n, kShort: K_ZERO - 10n * K_SCALE }, "the reduced winner side gains oi / raw of the move");
  assert.deepEqual(projectOracleK(m, 100n), { kLong: K_ZERO, kShort: K_ZERO });
  assert.throws(() => projectOracleK(m, 0n), RangeError);
});

test("events: the satellite modules' sol_log_64 lines are decoded per emitting program; the core emits none", () => {
  const RM = K(26).toBase58(), other = K(1).toBase58();
  const logs = [`Program ${other} invoke [1]`, "Program log: 0x2b, 0x1, 0x2, 0x3, 0x4", `Program ${RM} invoke [2]`, "Program log: 0x2b, 0x7, 0x64, 0xc8, 0xf4240", "Program log: not an event", `Program ${RM} success`, "Program log: 0x63, 0x1, 0x2, 0x3, 0x4", `Program ${other} success`];
  const all = decodeSolLog64(logs);
  assert.equal(all.length, 3);
  const mine = decodeSolLog64(logs, { program: RM });
  assert.equal(mine.length, 1);
  assert.equal(Number(mine[0].tag), EVT_SETTLE_EPOCH);
  assert.deepEqual(mine[0].fields, { epochId: 7n, quotePaid: 100n, totalBids: 200n, nextRateE6: 1_000_000n });
  assert.equal(all[2].name, null, "an unknown tag is kept raw");
  assert.deepEqual(decodeSolLog64(null), []);
});

test("checkDexInvariants on the live mainnet state: V = C + I + R + F + B and every per-market / per-portfolio sum", () => {
  const st = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/mainnet-r7-state.json"), "utf8"));
  const of = (size: number) => Object.values<{ owner: string; data: string }>(st.accounts).filter((a) => a.owner === st.ids.percolator).map((a) => Buffer.from(a.data, "base64")).filter((b) => b.length === size);
  const dex = parseDex(of(DEX_SIZE)[0]), markets = of(MARKET_SIZE).map(parseMarket), pfls = of(PORTFOLIO_SIZE).map(parsePortfolio);
  // the fixture holds the manifest's markets and portfolios, not every one of the DEX (earlier rounds' resolved markets keep dust): those two sums are bounds
  const r = checkDexInvariants(dex, dex.vaultBalance, markets, pfls);
  assert.deepEqual(r.problems.filter((p) => !p.startsWith("Σ(capital+lockedMm)") && !p.startsWith("Σinsurance")), []); assert.ok(markets.reduce((a, m) => a + m.insurance, 0n) <= dex.totalInsurance);
  assert.ok(pfls.reduce((a, p) => a + p.capital + p.totalLockedMm, 0n) <= dex.totalCapital);
  assert.equal(checkDexInvariants(dex, dex.vaultBalance + 1n, markets, pfls).ok, false);
  assert.equal(checkDexInvariants({ ...dex, totalBuffer: dex.totalBuffer + 1n }, dex.vaultBalance, markets, pfls).problems.some((p) => p.startsWith("C+I+R+F+B")), true);
  assert.equal(wrapSub64(5n, (1n << 64n) - 3n), 8n);
});
