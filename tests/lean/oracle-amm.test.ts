/**
 * Pure tests (no network) for the OracleAmmMatcher client: builders, ctx parser, feed reader and the off-chain quote
 * replica. Layouts and formulas were derived clean-room from percolator-lean @ 3faf5b3 (Percolator/OracleAmmMatcher.lean,
 * Percolator/OracleAdapter.lean) and are proven against the deployed program by scripts/lean-mainnet-r4-eth.ts on devnet
 * (its smoke asserts on-chain quote == oracleAmmQuote()).
 *
 *   npx -y tsx --test tests/lean/oracle-amm.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  oracleAmmInit, oracleAmmUpdate, oracleAmmBurnOwner, oracleAmmQuoteIx, customFeedWrite, type OracleAmmParams, type OracleAmmMarketSpec,
} from "../../src/lean/instructions.js";
import {
  parseOracleAmmCtx, oracleAmmQuote, oracleAmmSlotFor, readOracleFeed, OracleAmmQuoteError, accountKind, setOracleAmmRev, getOracleAmmRev, oracleAmmRevIsE3, type OracleAmmCtx, type Leg,
} from "../../src/lean/parsers.js";
import { ORACLE_AMM_CODE } from "../../src/lean/constants.js";
import {
  ORACLE_AMM_CTX_SIZE, ORACLE_AMM_CTX_SIZE_V1, ORACLE_AMM_IX, AmmOff, AmmOffV1, AmmSlotOff, MAGIC, FEED_TYPE, TRADE_MODE, SIDE, LEAN_ERRORS, PROP_CTX_SIZE, PythOff, ChainlinkOff,
} from "../../src/lean/constants.js";

// The formula tests below pin the b8208ca matcher rules (3/4-blend vol, a write on every quote in a new slot); the
// b8cca72 ("Hawkes") rules are tested at the end of the file with an explicit `rev`.
setOracleAmmRev("b8208ca");
const pk = () => Keypair.generate().publicKey;
const AMM = pk(), CTX = pk(), OWNER = pk(), FEED_B = pk(), FEED_E = pk(), FEED_PROG = pk(), PERC = pk(), MKT_B = pk(), MKT_E = pk();
const E6 = 1_000_000n;
const base: OracleAmmParams = { baseSpreadBps: 20n, reduceSpreadBps: 10n, maxSkewBps: 10n, impactBps: 5n, confMultBps: 10_000n, maxUtilBps: 20_000n };
const mkts: OracleAmmMarketSpec[] = [
  { marketId: 1n, feed: FEED_B, feedType: FEED_TYPE.CUSTOM, corrGroup: 1, maxInvQty: 1_000n, maxFillQty: 300n, maxFeedAge: 9_000n, maxConfBps: 100n },
  { marketId: 6n, feed: FEED_E, feedType: FEED_TYPE.CUSTOM, corrGroup: 1, maxInvQty: 50_000n, maxFillQty: 7_000n, maxFeedAge: 9_000n, maxConfBps: 100n },
];
const throwsCode = (fn: () => unknown, code: number) => assert.throws(fn, (e: unknown) => e instanceof OracleAmmQuoteError && e.code === code, `expected OracleAmmQuoteError(${code})`);

/** Build the ctx bytes the program would hold after InitOracleAmm with this instruction (mirrors handleInitOracleAmm). */
function ctxFromInit(p: Partial<OracleAmmParams> = {}, markets = mkts, layout: "b8208ca" | "3faf5b3" = "b8208ca", fees: number[] = [2, 2]): Buffer {
  const ixn = oracleAmmInit(AMM, { ctx: CTX, owner: OWNER, ...base, ...p, markets });
  const v2 = layout === "b8208ca", slotsBase = v2 ? AmmOff.slotsBase : AmmOffV1.slotsBase, stride = v2 ? AmmOff.slotStride : AmmOffV1.slotStride;
  const d = ixn.data, b = Buffer.alloc(v2 ? ORACLE_AMM_CTX_SIZE : ORACLE_AMM_CTX_SIZE_V1);
  if (v2) PERC.toBuffer().copy(b, AmmOff.percolatorProg);
  b.writeUInt32LE(MAGIC.MRET, 0);
  OWNER.toBuffer().copy(b, AmmOff.owner);
  d.copy(b, AmmOff.baseSpreadBps, 4, 28);                    // base, reduce, skew (3 x u64)
  b.writeUInt8(d[1], AmmOff.paused); b.writeUInt8(d[2], AmmOff.allowedCount);
  d.copy(b, AmmOff.crossBetaBps, 52, 58);                    // crossBeta, toxicFlowMax, basisSurcharge (3 x u16)
  d.copy(b, AmmOff.impactBps, 28, 52);                       // impact, confMult, maxUtil (3 x u64)
  d.copy(b, AmmOff.quadImpactBps, 58, 64);                   // quadImpact, volMult, ewmaDecaySlots (3 x u16)
  markets.forEach((m, i) => {
    const o = 64 + 80 * i, s = slotsBase + i * stride;
    if (v2) b.writeUInt16LE(fees[i] ?? 0, s + AmmSlotOff.tradeFeeBps);
    d.copy(b, AmmOff.allowedMarkets + 8 * i, o + 8, o + 16);
    b.writeUInt8(d[o], s + AmmSlotOff.feedType); b.writeUInt8(d[o + 1] & 1, s + AmmSlotOff.flags); b.writeUInt8(d[o + 2], s + AmmSlotOff.corrGroup);
    d.copy(b, s + AmmSlotOff.maxInvQty, o + 16, o + 48);     // maxInv, maxFill, maxFeedAge, maxConfBps
    m.feed.toBuffer().copy(b, s + AmmSlotOff.feedAccount); FEED_PROG.toBuffer().copy(b, s + AmmSlotOff.feedOwner);
    if (d[o + 1] & 1) d.copy(b, s + AmmSlotOff.feedId, o + 48, o + 80);
    b.writeUInt32LE(1_000_000, s + AmmSlotOff.flowEwmaBiased);
  });
  return b;
}
/** 3faf5b3-layout ctx (the formula tests below pin that build's rules); ctxOf2 = b8208ca layout (fee-on-top, authenticated flow). */
const ctxOf = (p: Partial<OracleAmmParams> = {}, tweak: (c: OracleAmmCtx) => void = () => {}) => { const c = parseOracleAmmCtx(ctxFromInit(p, mkts, "3faf5b3")); tweak(c); return c; };
const ctxOf2 = (p: Partial<OracleAmmParams> = {}, tweak: (c: OracleAmmCtx) => void = () => {}, fees = [2, 2]) => { const c = parseOracleAmmCtx(ctxFromInit(p, mkts, "b8208ca", fees)); tweak(c); return c; };
const leg = (marketId: bigint, side: number, rawBasis: bigint, lockedMm = 0n): Leg => ({ index: 0, side, sideName: side === 1 ? "long" : side === 2 ? "short" : "flat", marketId, market: PublicKey.default, rawBasis, entryK: 0n, posPnl: 0n, cachedMm: 0n, cachedIm: 0n, lastRefreshSlot: 0n, lockedMm });
const lp = (legs: Leg[] = [], capital = 100n * E6) => ({ capital, totalLockedMm: 0n, legs });
const P = 60_000n * E6;
const q = (o: Partial<Parameters<typeof oracleAmmQuote>[2]> = {}) => ({ mode: TRADE_MODE.NETTED, takerIsLong: true, marketId: 1n, maxQty: 100n, markPrice: P, maxMoveBps: 100n, feed: { price: P, conf: 0n }, ...o });

test("oracleAmmInit: 64 B header + 80 B per market, exact offsets and account metas", () => {
  const ixn = oracleAmmInit(AMM, { ctx: CTX, owner: OWNER, ...base, paused: true, crossBetaBps: 7, toxicFlowMaxBps: 21, basisSurchargeBps: 10_000, quadImpactBps: 22, volMultBps: 9_000, ewmaDecaySlots: 150,
    markets: [{ ...mkts[0], feedId: Buffer.alloc(32, 0xab), feedType: FEED_TYPE.PYTH_V2 }, mkts[1]] });
  const d = ixn.data;
  assert.equal(d.length, 64 + 160);
  assert.deepEqual([d[0], d[1], d[2], d[3]], [ORACLE_AMM_IX.Init, 1, 2, 0]);
  assert.deepEqual([4, 12, 20, 28, 36, 44].map((o) => d.readBigUInt64LE(o)), [20n, 10n, 10n, 5n, 10_000n, 20_000n]);
  assert.deepEqual([52, 54, 56, 58, 60, 62].map((o) => d.readUInt16LE(o)), [7, 21, 10_000, 22, 9_000, 150]);
  assert.deepEqual([d[64], d[65], d[66]], [FEED_TYPE.PYTH_V2, 1, 1]);
  assert.deepEqual([72, 80, 88, 96, 104].map((o) => d.readBigUInt64LE(o)), [1n, 1_000n, 300n, 9_000n, 100n]);
  assert.ok(d.subarray(112, 144).every((x) => x === 0xab));
  assert.deepEqual([d[144], d[145], d[146]], [FEED_TYPE.CUSTOM, 0, 1]);
  assert.equal(d.readBigUInt64LE(152), 6n);
  assert.ok(d.subarray(192, 224).every((x) => x === 0));
  assert.deepEqual(ixn.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]),
    [[CTX.toBase58(), false, true], [OWNER.toBase58(), true, false], [FEED_B.toBase58(), false, false], [FEED_E.toBase58(), false, false]]);
  assert.ok(ixn.programId.equals(AMM));
});

test("oracleAmmInit / Update guards mirror the on-chain invalidParams checks", () => {
  const mk = (p: Partial<OracleAmmParams>, m = mkts) => () => oracleAmmInit(AMM, { ctx: CTX, owner: OWNER, ...base, ...p, markets: m });
  assert.throws(mk({ reduceSpreadBps: 21n }), /reduceSpreadBps/);
  assert.throws(mk({ maxSkewBps: 31n }), /maxSkewBps \+ crossBetaBps/);
  assert.throws(mk({ maxSkewBps: 25n, crossBetaBps: 6 }), /maxSkewBps \+ crossBetaBps/);     // 25 + 6 > 30
  assert.throws(mk({ crossBetaBps: 21 }), /crossBetaBps \(21\) must be <= baseSpreadBps/);
  assert.throws(mk({ confMultBps: 50_001n }), /confMultBps/);
  assert.throws(mk({ maxUtilBps: 50_001n }), /maxUtilBps/);
  assert.throws(mk({ toxicFlowMaxBps: 10_001 }), /toxicFlowMaxBps/);
  assert.throws(mk({ volMultBps: 50_001 }), /volMultBps/);
  assert.throws(mk({ ewmaDecaySlots: 65_536 }), /ewmaDecaySlots/);
  assert.throws(mk({}, []), /1\.\.8 markets/);
  assert.throws(mk({}, [mkts[0], { ...mkts[1], marketId: 1n }]), /duplicate market id/);
  assert.throws(mk({}, [mkts[0], { ...mkts[1], feed: FEED_B }]), /distinct/);
  assert.throws(mk({}, [{ ...mkts[0], maxFillQty: 0n }]), /maxInvQty and maxFillQty/);
  assert.throws(mk({}, [{ ...mkts[0], maxFeedAge: 0n }]), /maxFeedAge/);
  assert.throws(mk({}, [{ ...mkts[0], feedType: 4 }]), /feedType/);
  assert.throws(mk({}, [{ ...mkts[0], corrGroup: 256 }]), /corrGroup/);
  assert.doesNotThrow(mk({ maxSkewBps: 20n, crossBetaBps: 10 }));                           // 20 + 10 == 30
});

test("oracleAmmUpdate: 64 B global form, 80 B with a slot; burn = [3]; raw quote ix = [ctx(W), feed, lpPortfolio]", () => {
  const u = oracleAmmUpdate(AMM, { ctx: CTX, owner: OWNER, ...base, paused: true });
  assert.equal(u.data.length, 64);
  assert.deepEqual([u.data[0], u.data[1], u.data[2], u.data[3]], [ORACLE_AMM_IX.Update, 1, 0, 0]);
  const s = oracleAmmUpdate(AMM, { ctx: CTX, owner: OWNER, ...base, slot: { index: 1, maxInvQty: 77n, maxFillQty: 9n } });
  assert.equal(s.data.length, 80);
  assert.deepEqual([s.data[2], s.data[3], s.data.readBigUInt64LE(64), s.data.readBigUInt64LE(72)], [1, 1, 77n, 9n]);
  assert.throws(() => oracleAmmUpdate(AMM, { ctx: CTX, owner: OWNER, ...base, slot: { index: 8, maxInvQty: 1n, maxFillQty: 1n } }), /slot.index/);
  assert.deepEqual([...oracleAmmBurnOwner(AMM, { ctx: CTX, owner: OWNER }).data], [ORACLE_AMM_IX.BurnOwner]);
  const lpP = pk();
  const qi = oracleAmmQuoteIx(AMM, { ctx: CTX, feed: FEED_B, lpPortfolio: lpP, seq: 5n, offer: { mode: 4, takerIsLong: true, marketId: 1n, maxQty: 10n, markPrice: P, maxMoveBps: 100n } });
  assert.equal(qi.data.length, 80);
  assert.deepEqual([qi.data[0], qi.data[1], qi.data.readBigUInt64LE(24), qi.data.readBigUInt64LE(40), qi.data.readBigUInt64LE(64)], [ORACLE_AMM_IX.Quote, 1, 5n, 1n, P]);
  assert.deepEqual(qi.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), [[CTX.toBase58(), false, true], [FEED_B.toBase58(), false, false], [lpP.toBase58(), false, false]]);
});

test("customFeedWrite: 32 B FEED payload, [feed(W), authority(S)]", () => {
  const f = customFeedWrite(FEED_PROG, { feed: FEED_B, authority: OWNER, price: 1_650n * E6, conf: 7n, publishSlot: 123n });
  assert.equal(f.data.length, 32);
  assert.deepEqual([f.data.readUInt32LE(0), f.data.readBigUInt64LE(8), f.data.readBigUInt64LE(16), f.data.readBigUInt64LE(24)], [MAGIC.FEED, 1_650n * E6, 7n, 123n]);
  assert.deepEqual(f.keys.map((k) => [k.isSigner, k.isWritable]), [[false, true], [true, false]]);
  assert.throws(() => customFeedWrite(FEED_PROG, { feed: FEED_B, authority: OWNER, price: 0n, publishSlot: 1n }), /price/);
});

test("parseOracleAmmCtx: size-split from the PropAMM ctx, all fields, burned owner, slot lookup", () => {
  const b = ctxFromInit({ crossBetaBps: 10, toxicFlowMaxBps: 20, basisSurchargeBps: 10_000, quadImpactBps: 20, volMultBps: 10_000, ewmaDecaySlots: 150 });
  assert.equal(accountKind(b), "oracleAmmCtx");
  const prop = Buffer.alloc(PROP_CTX_SIZE); prop.writeUInt32LE(MAGIC.MRET, 0);
  assert.equal(accountKind(prop), "propAmmCtx");
  const c = parseOracleAmmCtx(b);
  assert.ok(c.owner!.equals(OWNER));
  assert.deepEqual([c.baseSpreadBps, c.reduceSpreadBps, c.maxSkewBps, c.impactBps, c.confMultBps, c.maxUtilBps], [20n, 10n, 10n, 5n, 10_000n, 20_000n]);
  assert.deepEqual([c.crossBetaBps, c.toxicFlowMaxBps, c.basisSurchargeBps, c.quadImpactBps, c.volMultBps, c.ewmaDecaySlots], [10n, 20n, 10_000n, 20n, 10_000n, 150n]);
  assert.deepEqual(c.allowedMarkets, [1n, 6n]);
  assert.deepEqual([c.slots[1].maxInvQty, c.slots[1].maxFillQty, c.slots[1].maxFeedAge, c.slots[1].maxConfBps, c.slots[1].corrGroup, c.slots[1].flowEwmaBiased], [50_000n, 7_000n, 9_000n, 100n, 1, 1_000_000n]);
  assert.ok(c.slots[1].feedAccount.equals(FEED_E) && c.slots[0].feedOwner.equals(FEED_PROG));
  assert.ok(oracleAmmSlotFor(c, 6n)!.feedAccount.equals(FEED_E));
  assert.equal(oracleAmmSlotFor(c, 2n), undefined);
  b.fill(0, AmmOff.owner, AmmOff.owner + 32);
  assert.equal(parseOracleAmmCtx(b).owner, null);
  assert.throws(() => parseOracleAmmCtx(b.subarray(0, 1392)), /bad size/);       // the 8dc071b layout is not accepted
  // layout split by size: 1,744 B = b8208ca (pinned percolator program, per-slot fee), 1,584 B = 3faf5b3
  assert.deepEqual([c.layout, c.percolatorProgram!.toBase58(), c.slots[0].tradeFeeBps, c.slots[1].lastAmmSide], ["b8208ca", PERC.toBase58(), 2n, 0]);
  const v1 = parseOracleAmmCtx(ctxFromInit({ crossBetaBps: 10 }, mkts, "3faf5b3"));
  assert.deepEqual([v1.layout, v1.percolatorProgram, v1.slots[0].tradeFeeBps, v1.slots[1].maxInvQty, v1.slots[1].corrGroup, v1.crossBetaBps], ["3faf5b3", null, 0n, 50_000n, 1, 10n]);
  assert.ok(v1.slots[1].feedAccount.equals(FEED_E));
  assert.equal(accountKind(ctxFromInit({}, mkts, "3faf5b3")), "oracleAmmCtx");
});

test("quote: flat LP, mark == feed — base spread + linear impact on both sides", () => {
  const c = ctxOf();
  const buy = oracleAmmQuote(c, lp(), q());
  assert.deepEqual([buy.isBuy, buy.isReducing, buy.fillQty, buy.edgeBps, buy.execPrice], [true, false, 100n, 20n, P + (P * 20n) / 10_000n]);   // impact floor(100*5/1000) = 0
  const sell = oracleAmmQuote(c, lp(), q({ takerIsLong: false, maxQty: 900n }));
  assert.deepEqual([sell.fillQty, sell.edgeBps, sell.execPrice], [300n, 21n, P - (P * 21n) / 10_000n]);                                         // clamped to maxFill; impact floor(300*5/1000) = 1
  const close = oracleAmmQuote(c, lp(), q({ mode: TRADE_MODE.CLOSE, takerIsLong: true }));                                                       // CLOSE of a taker long = taker SELLS
  assert.equal(close.isBuy, false);
});

test("quote: worst-of-two reference + confidence pad, 604 when the feed leaves the mark's maxMove band, 301 wide conf", () => {
  const c = ctxOf({ impactBps: 0n });
  const feedHi = { price: P + 300n * E6, conf: 0n };
  assert.equal(oracleAmmQuote(c, lp(), q({ feed: feedHi })).refPrice, P + 300n * E6);                        // buy from max(mark, feed)
  assert.equal(oracleAmmQuote(c, lp(), q({ feed: feedHi, takerIsLong: false })).refPrice, P);                // sell to min(mark, feed)
  const padded = oracleAmmQuote(c, lp(), q({ feed: { price: P, conf: 3n * E6 } }));
  assert.equal(padded.refPrice, P + 3n * E6);                                                                // confMult 1.0x
  throwsCode(() => oracleAmmQuote(c, lp(), q({ feed: { price: P + 700n * E6, conf: 0n } })), 604);           // feed > mark * 1.01
  throwsCode(() => oracleAmmQuote(c, lp(), q({ takerIsLong: false, feed: { price: P - 700n * E6, conf: 0n } })), 604);
  assert.equal(oracleAmmQuote(c, lp(), q({ takerIsLong: false, feed: { price: P + 700n * E6, conf: 0n } })).refPrice, P);   // the bid side is still safe
  throwsCode(() => oracleAmmQuote(c, lp(), q({ feed: { price: P, conf: 601n * E6 } })), 301);               // conf > 1% of price
  // the ask is capped at the band edge instead of exceeding it
  const wide = oracleAmmQuote(ctxOf({ baseSpreadBps: 200n, impactBps: 0n }), lp(), q());
  assert.equal(wide.execPrice, P + P / 100n);
});

test("quote: reducing fills are always-on, capped at the inventory, priced off reduceSpread - skew", () => {
  const c = ctxOf({}, (x) => { x.paused = true; });
  const long500 = lp([leg(1n, SIDE.LONG, 500n)]);
  const r = oracleAmmQuote(c, long500, q({ maxQty: 800n, isRamping: true }));          // taker buys from a LONG AMM: reducing, works paused + ramping
  assert.deepEqual([r.isReducing, r.fillQty, r.skewBps, r.execPrice], [true, 300n, 5n, P + (P * 5n) / 10_000n]);   // reduce 10 - skew 5
  assert.equal(oracleAmmQuote(c, lp([leg(1n, SIDE.LONG, 100n)]), q({ maxQty: 300n })).fillQty, 100n);              // never flips the AMM
  const atMax = oracleAmmQuote(ctxOf({ maxSkewBps: 20n }), lp([leg(1n, SIDE.SHORT, 1_000n)]), q({ takerIsLong: false }));
  assert.deepEqual([atMax.isReducing, atMax.skewBps, atMax.execPrice], [true, 20n, P + (P * 10n) / 10_000n]);      // skew 20 > reduce 10: 10 bps REBATE to the seller
  throwsCode(() => oracleAmmQuote(c, long500, q({ takerIsLong: false })), 600);                                   // increasing while paused
  throwsCode(() => oracleAmmQuote(ctxOf(), long500, q({ takerIsLong: false, isRamping: true })), 600);
  // stale-mark guard on a reducing ask: feed far above the band
  throwsCode(() => oracleAmmQuote(c, long500, q({ feed: { price: P + 700n * E6, conf: 0n } })), 604);
});

test("quote: allowlist 601, inventory cap 602, split utilization cap 603", () => {
  const c = ctxOf();
  throwsCode(() => oracleAmmQuote(c, lp(), q({ marketId: 2n })), 601);
  throwsCode(() => oracleAmmQuote(c, lp([leg(1n, SIDE.SHORT, 950n)]), q()), 602);                 // 950 + 100 > 1000
  // equity $10 x 2.0 / 2 markets = $10 per market; 0.0003 BTC @ 60000 = $18
  throwsCode(() => oracleAmmQuote(c, lp([], 10n * E6), q({ maxQty: 300n })), 603);
  assert.equal(oracleAmmQuote(c, lp([], 10n * E6), q({ maxQty: 166n })).fillQty, 166n);            // $9.96 <= $10
  throwsCode(() => oracleAmmQuote(c, lp([], 10n * E6), q({ maxQty: 167n })), 603);                 // $10.02
  assert.equal(oracleAmmQuote(ctxOf({ maxUtilBps: 0n }), lp([], 1n), q({ maxQty: 300n })).fillQty, 300n);   // 0 = cap off
  throwsCode(() => oracleAmmQuote(c, lp(), q({ maxQty: 0n })), 103);
  throwsCode(() => oracleAmmQuote(c, lp(), q({ mode: 2 })), 103);
});

test("quote EV+: quadratic impact, basis surcharge, cross-beta hedge discount / amplify surcharge", () => {
  const quad = oracleAmmQuote(ctxOf({ quadImpactBps: 20, impactBps: 0n }), lp([leg(1n, SIDE.SHORT, 900n)], 10_000n * E6), q());
  assert.deepEqual([quad.parts.quad, quad.parts.skew, quad.edgeBps], [20n, 9n, 49n]);              // postInv == maxInv -> full 20; skew floor(900*10/1000)
  const half = oracleAmmQuote(ctxOf({ quadImpactBps: 20, impactBps: 0n }), lp([leg(1n, SIDE.SHORT, 400n)], 10_000n * E6), q());
  assert.equal(half.parts.quad, 5n);                                                              // (0.5)^2 * 20
  const basis = oracleAmmQuote(ctxOf({ basisSurchargeBps: 10_000, impactBps: 0n }), lp(), q({ feed: { price: P + 60n * E6, conf: 0n } }));
  assert.equal(basis.parts.basis, 9n);                                                            // floor(60 / 60060 * 1e4) = 9 bps x 1.0
  // LP is LONG ETH with lockedMm = 5% of equity -> full crossBeta
  const lpEthLong = lp([leg(6n, SIDE.LONG, 10_000n, 5n * E6)]);
  const x = ctxOf({ crossBetaBps: 10, impactBps: 0n });
  assert.equal(oracleAmmQuote(x, lpEthLong, q()).parts.base, 10n);                                // taker buys BTC -> AMM short BTC hedges long ETH: -10
  assert.equal(oracleAmmQuote(x, lpEthLong, q({ takerIsLong: false })).parts.base, 30n);          // AMM long BTC amplifies: +10
  assert.equal(oracleAmmQuote(x, lp([leg(6n, SIDE.LONG, 10_000n, 1n * E6)]), q()).parts.base, 18n);   // 1/5 of full scale -> 2 bps
  const noGroup = parseOracleAmmCtx(ctxFromInit({ crossBetaBps: 10, impactBps: 0n }, [{ ...mkts[0], corrGroup: 0 }, mkts[1]], "3faf5b3"));
  assert.equal(oracleAmmQuote(noGroup, lpEthLong, q()).parts.base, 20n);                          // corrGroup 0 = independent
});

test("quote EV+: toxic-flow and realized-vol EWMAs decay per slot and are written back", () => {
  const c = ctxOf({ toxicFlowMaxBps: 20, volMultBps: 10_000, ewmaDecaySlots: 100, impactBps: 0n }, (x) => {
    Object.assign(x.slots[0], { flowEwmaBiased: 1_500_000n, lastQuoteSlot: 1_000n, lastFeedPrice: P, volEwmaBps: 8n });
  });
  const now = oracleAmmQuote(c, lp(), q({ slot: 1_000n }));
  assert.deepEqual([now.parts.toxic, now.parts.vol], [10n, 6n]);                 // flow +0.5 -> 10 of 20 bps; vol = max(0, (8*3+0)>>2) = 6
  assert.equal(oracleAmmQuote(c, lp(), q({ slot: 1_000n, takerIsLong: false })).parts.toxic, 0n);   // only the hit side pays
  const half = oracleAmmQuote(c, lp(), q({ slot: 1_050n }));
  assert.deepEqual([half.parts.toxic, half.parts.vol], [5n, 3n]);                // half decayed: flow +0.25, vol (4*3)>>2
  const gone = oracleAmmQuote(c, lp(), q({ slot: 1_100n }));
  assert.deepEqual([gone.parts.toxic, gone.parts.vol], [0n, 0n]);
  assert.deepEqual(oracleAmmQuote(c, lp(), q()).parts, now.parts);               // no slot = no decay (widest)
  // a feed jump since the last quote is taken at once (jump-take-max), capped by toxicFlowMax
  const jump = oracleAmmQuote(c, lp(), q({ slot: 1_100n, markPrice: P + 90n * E6, feed: { price: P + 90n * E6, conf: 0n } }));
  assert.equal(jump.parts.vol, 15n);                                             // 90 / 60000 = 15 bps
  const big = oracleAmmQuote(c, lp(), q({ slot: 1_100n, markPrice: P + 300n * E6, feed: { price: P + 300n * E6, conf: 0n } }));
  assert.equal(big.parts.vol, 20n);                                              // 50 bps capped at toxicFlowMax
  // state written back: flow += fill / maxInv (100 / 1000 = 0.1), feed + slot recorded
  assert.deepEqual(now.next, { lastFeedPrice: P, lastQuoteSlot: 1_000n, volEwmaBps: 6n, flowEwmaBiased: 1_600_000n, lastAmmInv: 0n, lastAmmSide: 0 });
  assert.equal(oracleAmmQuote(c, lp(), q({ slot: 1_100n, takerIsLong: false, maxQty: 300n })).next.flowEwmaBiased, 700_000n);
  // ewmaDecaySlots == 0: stateless, nothing written
  const off = ctxOf({ toxicFlowMaxBps: 20, volMultBps: 10_000, impactBps: 0n }, (x) => { Object.assign(x.slots[0], { flowEwmaBiased: 1_900_000n, lastFeedPrice: P / 2n }); });
  const o = oracleAmmQuote(off, lp(), q({ slot: 5n }));
  assert.deepEqual([o.parts.toxic, o.parts.vol, o.next.flowEwmaBiased, o.next.lastQuoteSlot], [0n, 0n, 1_900_000n, 0n]);
});

test("readOracleFeed: Custom FEED freshness window, magic, range", () => {
  const feed = (price: bigint, slot: bigint, magic: number = MAGIC.FEED) => { const b = Buffer.alloc(64); b.writeUInt32LE(magic, 0); b.writeBigUInt64LE(price, 8); b.writeBigUInt64LE(5n, 16); b.writeBigUInt64LE(slot, 24); return b; };
  assert.deepEqual(readOracleFeed(FEED_TYPE.CUSTOM, feed(P, 100n), 50n, { slot: 150n }), { price: P, conf: 5n });
  throwsCode(() => readOracleFeed(FEED_TYPE.CUSTOM, feed(P, 100n), 50n, { slot: 151n }), 300);
  throwsCode(() => readOracleFeed(FEED_TYPE.CUSTOM, feed(P, 200n), 50n, { slot: 150n }), 300);          // published "in the future"
  throwsCode(() => readOracleFeed(FEED_TYPE.CUSTOM, feed(P, 100n, MAGIC.MARKET), 50n, { slot: 150n }), 100);
  throwsCode(() => readOracleFeed(FEED_TYPE.CUSTOM, feed(0n, 100n), 50n, { slot: 150n }), 103);
  throwsCode(() => readOracleFeed(FEED_TYPE.CUSTOM, Buffer.alloc(16), 50n, { slot: 150n }), 304);
});

test("readOracleFeed: Pyth PriceUpdateV2 (seconds, exponent scaling, feed-id pin) and Chainlink OCR2 (slots, decimals)", () => {
  const fid = Buffer.alloc(32, 7);
  const pyth = (price: bigint, expo: number, pubTime: bigint, ver = 1) => {
    const b = Buffer.alloc(134);
    b.writeBigUInt64LE(0xcdf47e9d6323f122n, 0); b.writeUInt8(ver, PythOff.verLevel); fid.copy(b, PythOff.feedId);
    b.writeBigInt64LE(price, PythOff.price); b.writeBigUInt64LE(2_000n, PythOff.conf); b.writeInt32LE(expo, PythOff.expo);
    b.writeBigInt64LE(pubTime, PythOff.publishTime); b.writeBigUInt64LE(90n, PythOff.postedSlot);
    return b;
  };
  const clock = { slot: 100n, unixTs: 1_000n };
  assert.deepEqual(readOracleFeed(FEED_TYPE.PYTH_V2, pyth(164_732_100_000n, -8, 990n), 60n, clock, { feedId: fid }), { price: 1_647_321_000n, conf: 20n });
  assert.deepEqual(readOracleFeed(FEED_TYPE.PYTH_V2, pyth(1_647n, 0, 990n), 60n, clock).price, 1_647n * E6);
  throwsCode(() => readOracleFeed(FEED_TYPE.PYTH_V2, pyth(1n, -8, 939n), 60n, clock), 300);                       // 61 s old
  throwsCode(() => readOracleFeed(FEED_TYPE.PYTH_V2, pyth(1n, -8, 990n), 60n, { slot: 80n, unixTs: 1_000n }), 300); // posted after "now"
  throwsCode(() => readOracleFeed(FEED_TYPE.PYTH_V2, pyth(100n, -8, 990n), 60n, clock, { feedId: Buffer.alloc(32, 8) }), 305);
  throwsCode(() => readOracleFeed(FEED_TYPE.PYTH_V2, pyth(100n, -8, 990n, 0), 60n, clock), 304);                  // not fully verified
  throwsCode(() => readOracleFeed(FEED_TYPE.PYTH_V2, pyth(-5n, -8, 990n), 60n, clock), 304);
  const cl = (answer: bigint, slot: bigint, decimals = 8) => {
    const b = Buffer.alloc(248);
    b.writeUInt8(2, ChainlinkOff.version); b.writeUInt8(decimals, ChainlinkOff.decimals); b.writeUInt32LE(9, ChainlinkOff.latestRoundId);
    b.writeUInt32LE(1, ChainlinkOff.liveLength); b.writeUInt32LE(0, ChainlinkOff.liveCursor);
    b.writeBigUInt64LE(slot, 200); b.writeBigUInt64LE(answer, 216);
    return b;
  };
  assert.deepEqual(readOracleFeed(FEED_TYPE.CHAINLINK, cl(5_921_506_009_304n, 95n), 10n, { slot: 100n }), { price: 59_215_060_093n, conf: 0n });
  throwsCode(() => readOracleFeed(FEED_TYPE.CHAINLINK, cl(1n, 80n), 10n, { slot: 100n }), 300);
  throwsCode(() => readOracleFeed(FEED_TYPE.CHAINLINK, cl(0n, 95n), 10n, { slot: 100n }), 304);
  assert.throws(() => readOracleFeed(FEED_TYPE.SWITCHBOARD, Buffer.alloc(8), 1n, { slot: 1n }), /not decoded/);
});

test("OracleAmm error names 600..605", () => {
  assert.deepEqual([600, 601, 602, 603, 604, 605].map((c) => LEAN_ERRORS[c]),
    ["oracleAmm.paused", "oracleAmm.marketMismatch", "oracleAmm.invCapExceeded", "oracleAmm.utilCapExceeded", "oracleAmm.oracleDiverged", "oracleAmm.badPortfolio"]);
});

test("minimum half-spread: structural floor, feed band, feed clamp; a quote sweep never goes below the floor", async () => {
  const { oracleAmmMinHalfSpreadBps, oracleAmmFeedBandBps, clampFeedToMark } = await import("../../src/lean/parsers.js");
  assert.equal(oracleAmmMinHalfSpreadBps({ baseSpreadBps: 25n, reduceSpreadBps: 25n, maxSkewBps: 5n, crossBetaBps: 5n }), 20n);
  assert.equal(oracleAmmMinHalfSpreadBps({ baseSpreadBps: 20n, reduceSpreadBps: 10n, maxSkewBps: 10n, crossBetaBps: 10 }), 0n);      // the pre-floor plan could quote at 0
  assert.equal(oracleAmmMinHalfSpreadBps({ baseSpreadBps: 15n, reduceSpreadBps: 3n, maxSkewBps: 18n }), -15n);                       // upstream t34 params: a 15 bps REBATE
  assert.equal(oracleAmmFeedBandBps(100n, 20n), 78n);
  assert.equal(oracleAmmFeedBandBps(20n, 20n), 0n);
  assert.equal(clampFeedToMark(P + 10n * E6, P, 100n, 20n), P + 10n * E6);                    // inside the band: untouched
  assert.equal(clampFeedToMark(P + 900n * E6, P, 100n, 20n), P + (P * 78n) / 10_000n);        // 150 bps above: stops at +78
  assert.equal(clampFeedToMark(P - 900n * E6, P, 100n, 20n), P - (P * 78n) / 10_000n);
  assert.equal(clampFeedToMark(P + 1n, P, 20n, 20n), P);                                      // no room: feed = mark

  const F = 20n;
  const c = ctxOf({ baseSpreadBps: 25n, reduceSpreadBps: 25n, maxSkewBps: 5n, crossBetaBps: 5, toxicFlowMaxBps: 20, basisSurchargeBps: 10_000, quadImpactBps: 20, volMultBps: 10_000, ewmaDecaySlots: 150 });
  let n = 0, min = Infinity;
  for (const invStep of [-10n, -5n, -1n, 0n, 1n, 5n, 10n]) for (const eth of [-1n, 0n, 1n]) for (const off of [-78n, 0n, 78n]) for (const buy of [true, false]) for (const qty of [1n, 300n]) {
    const inv = 100n * invStep;
    const legs = [leg(1n, inv > 0n ? SIDE.LONG : inv < 0n ? SIDE.SHORT : SIDE.FLAT, inv < 0n ? -inv : inv), ...(eth ? [leg(6n, eth > 0n ? SIDE.LONG : SIDE.SHORT, 10_000n, 5_000n * E6)] : [])];
    let r;
    try { r = oracleAmmQuote(c, lp(legs, 100_000n * E6), q({ takerIsLong: buy, maxQty: qty, feed: { price: P + (P * off) / 10_000n, conf: 0n } })); } catch { continue; }
    n++;
    const d = (r.refPrice * F) / 10_000n;
    assert.ok(buy ? r.execPrice >= r.refPrice + d : r.execPrice <= r.refPrice - d, `inv ${inv} eth ${eth} feed ${off} ${buy ? "ask" : "bid"} qty ${qty}: exec ${r.execPrice} vs ref ${r.refPrice}`);
    min = Math.min(min, Number(buy ? r.execPrice - r.refPrice : r.refPrice - r.execPrice) / Number(r.refPrice) * 1e4);
  }
  assert.ok(n > 150 && min >= 20 - 1e-6, `${n} quotes, tightest ${min} bps`);
  // without the feed clamp the price cap DOES eat the edge: feed 90 bps above the mark leaves only ~10 bps over the feed
  const capped = oracleAmmQuote(c, lp([], 100_000n * E6), q({ feed: { price: P + (P * 90n) / 10_000n, conf: 0n } }));
  assert.equal(capped.execPrice, P + P / 100n);
  assert.ok(capped.execPrice < capped.refPrice + (capped.refPrice * F) / 10_000n);
});

// ================================================================= b8208ca (1,744 B ctx): fee-on-top + authenticated flow
test("b8208ca oracleAmmInit: accounts = ctx, owner, percolator, then (feed, market) pairs; same data layout", () => {
  const m2 = [{ ...mkts[0], market: MKT_B }, { ...mkts[1], market: MKT_E }];
  const ixn = oracleAmmInit(AMM, { ctx: CTX, owner: OWNER, percolator: PERC, ...base, markets: m2 });
  assert.equal(ixn.data.length, 64 + 160);
  assert.deepEqual(ixn.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), [
    [CTX.toBase58(), false, true], [OWNER.toBase58(), true, false], [PERC.toBase58(), false, false],
    [FEED_B.toBase58(), false, false], [MKT_B.toBase58(), false, false], [FEED_E.toBase58(), false, false], [MKT_E.toBase58(), false, false]]);
  assert.ok(ixn.data.equals(oracleAmmInit(AMM, { ctx: CTX, owner: OWNER, ...base, markets: mkts }).data));          // identical bytes to the 3faf5b3 form
  assert.throws(() => oracleAmmInit(AMM, { ctx: CTX, owner: OWNER, percolator: PERC, ...base, markets: mkts }), /market \(the Market account\) is required/);
  assert.throws(() => oracleAmmInit(AMM, { ctx: CTX, owner: OWNER, ...base, markets: m2 }), /without percolator/);
  assert.throws(() => oracleAmmInit(AMM, { ctx: CTX, owner: OWNER, percolator: AMM, ...base, markets: m2 }), /must not be the matcher program/);
  assert.throws(() => oracleAmmInit(AMM, { ctx: CTX, owner: OWNER, percolator: PERC, ...base, markets: [m2[0], { ...m2[1], market: MKT_B }] }), /distinct/);
});

test("b8208ca quote: the market's tradeFeeBps is added on top of inventory-INCREASING fills only", () => {
  const c2 = ctxOf2({ impactBps: 0n }, undefined, [2, 7]), c1 = ctxOf({ impactBps: 0n });
  const inc2 = oracleAmmQuote(c2, lp(), q()), inc1 = oracleAmmQuote(c1, lp(), q());
  assert.deepEqual([inc1.edgeBps, inc1.parts.fee, inc2.edgeBps, inc2.parts.fee], [20n, 0n, 22n, 2n]);
  assert.equal(inc2.execPrice, P + (P * 22n) / 10_000n);
  assert.equal(oracleAmmQuote(c2, lp(), q({ takerIsLong: false })).execPrice, P - (P * 22n) / 10_000n);
  const eth = oracleAmmQuote(c2, lp(), q({ marketId: 6n, maxQty: 1_000n, markPrice: 1_650n * E6, feed: { price: 1_650n * E6, conf: 0n } }));
  assert.deepEqual([eth.parts.fee, eth.edgeBps], [7n, 27n]);                                                  // per-market fee
  const long500 = lp([leg(1n, SIDE.LONG, 500n)]);
  const red2 = oracleAmmQuote(c2, long500, q()), red1 = oracleAmmQuote(c1, long500, q());
  assert.deepEqual([red2.isReducing, red2.parts.fee, red2.execPrice], [true, 0n, red1.execPrice]);            // reducing fills: no fee term
});

test("b8208ca quote: toxic flow moves ONLY by the LP's real inventory change — a direct quote cannot spoof it", () => {
  const mk2 = (tw: Partial<OracleAmmCtx["slots"][0]>) => ctxOf2({ toxicFlowMaxBps: 20, volMultBps: 0, ewmaDecaySlots: 100, impactBps: 0n }, (x) => { Object.assign(x.slots[0], { lastQuoteSlot: 1_000n, lastFeedPrice: P, ...tw }); });
  // (a) no inventory change since the last write: quoting (any size, any side) leaves the flow where it was
  const flat = mk2({ flowEwmaBiased: 1_000_000n, lastAmmInv: 0n, lastAmmSide: SIDE.FLAT });
  const spoof = oracleAmmQuote(flat, lp(), q({ slot: 1_000n, maxQty: 300n, takerIsLong: false }));
  assert.equal(spoof.parts.toxic, 0n);
  assert.deepEqual(spoof.next, { lastFeedPrice: P, lastQuoteSlot: 1_000n, volEwmaBps: 0n, flowEwmaBiased: 1_000_000n, lastAmmInv: 0n, lastAmmSide: SIDE.FLAT });   // same slot + same inventory: nothing is written
  assert.equal(oracleAmmQuote(flat, lp(), q({ slot: 1_001n, maxQty: 300n, takerIsLong: false })).next.flowEwmaBiased, 1_000_000n);   // next slot: written, still neutral
  // (b) the LP went from flat to SHORT 100 (a taker bought 100): the NEXT quote sees +0.1 of buy flow -> buys pay 2 bps toxic, sells 0
  const afterBuy = oracleAmmQuote(flat, lp([leg(1n, SIDE.SHORT, 100n)]), q({ slot: 1_000n }));
  assert.deepEqual([afterBuy.parts.toxic, afterBuy.next.flowEwmaBiased, afterBuy.next.lastAmmInv, afterBuy.next.lastAmmSide], [2n, 1_100_000n, 100n, SIDE.SHORT]);
  assert.equal(oracleAmmQuote(flat, lp([leg(1n, SIDE.SHORT, 100n)]), q({ slot: 1_000n, takerIsLong: false })).parts.toxic, 0n);
  // (c) transitions: long 300 -> long 100 = takers bought 200; short 100 -> long 200 = takers sold 300; long 50 -> flat = bought 50
  const f = (prevSide: number, prevInv: bigint, legs: Leg[]) => oracleAmmQuote(mk2({ flowEwmaBiased: 1_000_000n, lastAmmInv: prevInv, lastAmmSide: prevSide }), lp(legs), q({ slot: 1_000n, maxQty: 1n })).next.flowEwmaBiased;
  assert.equal(f(SIDE.LONG, 300n, [leg(1n, SIDE.LONG, 100n)]), 1_200_000n);
  assert.equal(f(SIDE.SHORT, 100n, [leg(1n, SIDE.LONG, 200n)]), 700_000n);
  assert.equal(f(SIDE.LONG, 50n, []), 1_050_000n);
  assert.equal(f(SIDE.SHORT, 50n, []), 1_000_000n - 50_000n);
  assert.equal(f(SIDE.FLAT, 0n, [leg(1n, SIDE.LONG, 1_000n)]), 0n);                          // a full-size sell: clamped at 0
  // (d) a fresh ctx bound to an LP that already holds inventory counts that inventory as flow once (first quote)
  const fresh = ctxOf2({ toxicFlowMaxBps: 20, ewmaDecaySlots: 100, impactBps: 0n });
  const first = oracleAmmQuote(fresh, lp([leg(1n, SIDE.SHORT, 500n)]), q({ slot: 77n }));
  assert.deepEqual([first.parts.toxic, first.next.lastAmmInv, first.next.lastQuoteSlot], [10n, 500n, 77n]);
  // (e) on the 3faf5b3 layout the same direct quote DID move the flow (the spoofable behaviour)
  const old = ctxOf({ toxicFlowMaxBps: 20, ewmaDecaySlots: 100, impactBps: 0n }, (x) => { Object.assign(x.slots[0], { lastQuoteSlot: 1_000n, lastFeedPrice: P }); });
  assert.equal(oracleAmmQuote(old, lp(), q({ slot: 1_000n, maxQty: 300n, takerIsLong: false })).next.flowEwmaBiased, 700_000n);
});

test("b8208ca minimum half-spread: gross (taker-facing, incl. fee-on-top) vs net (LP's edge after paying the fee)", async () => {
  const { oracleAmmMinHalfSpreadBps } = await import("../../src/lean/parsers.js");
  const c2 = ctxOf2({ baseSpreadBps: 25n, reduceSpreadBps: 25n, maxSkewBps: 5n, crossBetaBps: 5 });
  assert.equal(oracleAmmMinHalfSpreadBps(c2), 20n);                    // min(25 - 5 + 2, 25 - 5): the reducing side binds
  assert.equal(oracleAmmMinHalfSpreadBps(c2, { net: true }), 20n);
  const tight = ctxOf2({ baseSpreadBps: 23n, reduceSpreadBps: 23n, maxSkewBps: 3n, crossBetaBps: 5 });
  assert.equal(oracleAmmMinHalfSpreadBps(tight), 20n);                 // min(23 - 5 + 2, 23 - 3) = 20 quoted …
  assert.equal(oracleAmmMinHalfSpreadBps(tight, { net: true }), 18n);  // … but only 18 after the LP pays the 2 bps open fee
  assert.equal(oracleAmmMinHalfSpreadBps(ctxOf({ baseSpreadBps: 23n, reduceSpreadBps: 23n, maxSkewBps: 3n, crossBetaBps: 5 })), 18n);   // 3faf5b3: no fee term
});

// ================================================================ b8cca72: Hawkes time-decay vol, writes only on a real change
test("b8cca72: same ctx layout, revision selected by q.rev / setOracleAmmRev; code hashes pinned", () => {
  assert.deepEqual(ORACLE_AMM_CODE, {
    b8208ca: { len: 24_416, sha256: "b5c3b57a70890a511c06ac21286118ece6fc356efb20da0a38923413848fc80d" },
    b8cca72: { len: 24_392, sha256: "79726732fc255636fb5f525a13cb02589f88d25e3f7cdb4749f9935b6bf3d81f" },
    e3e534d: { len: 23_696, sha256: "acd044049f510320cf76ddc85710e2fc0c08cf4bcf9e7e9bbd88086551a0c689" },
    "217e27a": { len: 23_608, sha256: "a1e48a5bdc92563d36bd7312f4adabe5620b3341a70a3f753299fb6924a4c2f3" },
    "08abab6": { len: 25_656, sha256: "1fb047e96e73f109af8399765e236987af47b9cdaa87098f3764fde1aa56f02f" }, // 1ec11db quoting + the LP pin (#30), built with lean-svm 0bf0352
    "1ec11db": { len: 25_248, sha256: "943a6756eb1386f7f65536186e83856a0eb2b815dc1edb3e72e8cab5ccc571e1" }, // v2 ABI matcher as built at dcf6996 with lean-svm 2cf9ab1 (opening-cap band, unbanded mode-1 closes; 217e27a quoting; no ramp / ADL refusal of increasing fills)
  });
  assert.equal(getOracleAmmRev(), "b8208ca");                 // pinned at the top of this file
  assert.throws(() => setOracleAmmRev("nope" as any), RangeError);
  const c = ctxOf2({ toxicFlowMaxBps: 20, volMultBps: 10_000, ewmaDecaySlots: 150, impactBps: 0n }, (x) => { Object.assign(x.slots[0], { lastQuoteSlot: 1_000n, lastFeedPrice: P, volEwmaBps: 30n }); });
  // the SAME ctx + inputs give different vol under the two revisions; q.rev overrides the global default
  const old = oracleAmmQuote(c, lp(), q({ slot: 1_015n })), neu = oracleAmmQuote(c, lp(), q({ slot: 1_015n, rev: "b8cca72" }));
  assert.equal(old.parts.vol, 20n);                           // b8208ca: (30*135/150 = 27) * 3 >> 2 = 20
  assert.equal(neu.parts.vol, 20n);                           // b8cca72: 27, capped at toxicFlowMax 20
  assert.equal(oracleAmmQuote(c, lp(), q({ slot: 1_075n })).parts.vol, 11n);                  // 15 * 3 >> 2
  assert.equal(oracleAmmQuote(c, lp(), q({ slot: 1_075n, rev: "b8cca72" })).parts.vol, 15n);  // pure time decay: 30 * 75/150
  // a 3faf5b3-layout ctx is unaffected by the revision switch
  const v1 = ctxOf({ toxicFlowMaxBps: 20, volMultBps: 10_000, ewmaDecaySlots: 150, impactBps: 0n }, (x) => { Object.assign(x.slots[0], { lastQuoteSlot: 1_000n, lastFeedPrice: P, volEwmaBps: 30n }); });
  assert.deepEqual(oracleAmmQuote(v1, lp(), q({ slot: 1_075n, rev: "b8cca72" })).next, oracleAmmQuote(v1, lp(), q({ slot: 1_075n, rev: "b8208ca" })).next);
});

test("b8cca72: a quote that changes nothing writes NOTHING (direct-quote spam cannot strip the vol pad)", () => {
  const mk = (tw: Partial<OracleAmmCtx["slots"][0]> = {}) => ctxOf2({ toxicFlowMaxBps: 20, volMultBps: 10_000, ewmaDecaySlots: 150, impactBps: 0n }, (x) => { Object.assign(x.slots[0], { lastQuoteSlot: 1_000n, lastFeedPrice: P, volEwmaBps: 30n, flowEwmaBiased: 1_300_000n, ...tw }); });
  const R = { rev: "b8cca72" as const };
  // feed unchanged, inventory unchanged, 5 / 37 / 200 slots later: state untouched (lastQuoteSlot stays 1000), pad = time decay
  for (const [dt, vol] of [[5n, 29n], [37n, 22n], [75n, 15n], [200n, 0n]] as const) {
    const r = oracleAmmQuote(mk(), lp(), q({ slot: 1_000n + dt, ...R }));
    assert.deepEqual(r.next, { lastFeedPrice: P, lastQuoteSlot: 1_000n, volEwmaBps: 30n, flowEwmaBiased: 1_300_000n, lastAmmInv: 0n, lastAmmSide: SIDE.FLAT }, `dt ${dt}: no write`);
    assert.equal(r.parts.vol, vol > 20n ? 20n : vol, `dt ${dt}: pad = min(cap, 30 * (150 - dt) / 150)`);
  }
  // the b8208ca rule on the same state: every quote in a new slot rewrites it with the 3/4 blend => 8 quotes strip it
  let c = mk(), slot = 1_000n; const seq: bigint[] = [];
  for (let i = 0; i < 8; i++) { slot += 5n; const r = oracleAmmQuote(c, lp(), q({ slot, rev: "b8208ca" })); Object.assign(c.slots[0], r.next); seq.push(r.next.volEwmaBps); }
  assert.deepEqual(seq, [21n, 15n, 10n, 6n, 3n, 1n, 0n, 0n]);
  // b8cca72, same 8 quotes: nothing is ever written, the pad after 40 slots is still the time-decayed 22
  c = mk(); slot = 1_000n;
  for (let i = 0; i < 8; i++) { slot += 5n; const r = oracleAmmQuote(c, lp(), q({ slot, ...R })); Object.assign(c.slots[0], r.next); }
  assert.equal(c.slots[0].volEwmaBps, 30n);
  assert.equal(c.slots[0].lastQuoteSlot, 1_000n);
  assert.equal(oracleAmmQuote(c, lp(), q({ slot, ...R })).parts.vol, 20n);                   // 30 * 110/150 = 22 -> cap 20
});

test("b8cca72: writes on a feed move (jump ADDS to the decayed vol), on an authenticated fill, and on first use", () => {
  const mk = (tw: Partial<OracleAmmCtx["slots"][0]> = {}) => ctxOf2({ toxicFlowMaxBps: 20, volMultBps: 10_000, ewmaDecaySlots: 150, impactBps: 0n }, (x) => { Object.assign(x.slots[0], { lastQuoteSlot: 1_000n, lastFeedPrice: P, volEwmaBps: 30n, ...tw }); });
  const R = { rev: "b8cca72" as const };
  // feed moved +10 bps since the last write, 15 slots later: vol = 27 (decayed) + 10 (jump) = 37; state written at the quote slot
  const up = { price: P + (P * 10n) / 10_000n, conf: 0n };
  const j = oracleAmmQuote(mk(), lp(), q({ slot: 1_015n, feed: up, ...R }));
  assert.deepEqual(j.next, { lastFeedPrice: up.price, lastQuoteSlot: 1_015n, volEwmaBps: 37n, flowEwmaBiased: 1_000_000n, lastAmmInv: 0n, lastAmmSide: SIDE.FLAT });
  assert.equal(oracleAmmQuote(mk(), lp(), q({ slot: 1_015n, feed: up, rev: "b8208ca" })).next.volEwmaBps, 22n);     // old rule: max(10, (27*3 + 10) >> 2 = 22)
  // accumulation is capped at 10000 bps
  assert.equal(oracleAmmQuote(mk({ volEwmaBps: 9_990n }), lp(), q({ slot: 1_000n, feed: { price: P + P / 100n, conf: 0n }, ...R })).next.volEwmaBps, 10_000n);
  // an authenticated inventory change writes even with the feed unchanged: vol = pure decay, flow += step
  const f = oracleAmmQuote(mk({ flowEwmaBiased: 1_000_000n }), lp([leg(1n, SIDE.SHORT, 100n)]), q({ slot: 1_030n, ...R }));
  assert.deepEqual(f.next, { lastFeedPrice: P, lastQuoteSlot: 1_030n, volEwmaBps: 24n, flowEwmaBiased: 1_100_000n, lastAmmInv: 100n, lastAmmSide: SIDE.SHORT });
  // first use of a fresh ctx (lastQuoteSlot 0) writes
  const fresh = ctxOf2({ toxicFlowMaxBps: 20, volMultBps: 10_000, ewmaDecaySlots: 150, impactBps: 0n });
  assert.equal(oracleAmmQuote(fresh, lp(), q({ slot: 77n, ...R })).next.lastQuoteSlot, 77n);
  // splitting a quiet interval can never decay FASTER than one step (super-additive): two feed-move writes 20 + 20 slots apart
  // with a zero net jump keep at least the single-step value
  const a1 = oracleAmmQuote(mk(), lp(), q({ slot: 1_020n, feed: { price: P + 1n, conf: 0n }, ...R }));   // 1 micro-unit move: inst = 0 bps, forces a write
  const c2 = mk(); Object.assign(c2.slots[0], a1.next);
  const a2 = oracleAmmQuote(c2, lp(), q({ slot: 1_040n, feed: { price: P + 2n, conf: 0n }, ...R }));
  assert.ok(a2.next.volEwmaBps >= (30n * 110n) / 150n - 1n && a1.next.volEwmaBps === 26n && a2.next.volEwmaBps === 22n);
});

// ================================================================ e3e534d: ceiling decay, LP-leg freshness (606), ownerless Init
test("e3e534d: vol / flow decay round UP — a value v survives a gap dt while v * dt < ewmaDecaySlots (b8cca72 floors)", () => {
  const mk = (tw: Partial<OracleAmmCtx["slots"][0]> = {}) => ctxOf2({ toxicFlowMaxBps: 20, volMultBps: 10_000, ewmaDecaySlots: 150, impactBps: 0n }, (x) => { Object.assign(x.slots[0], { lastQuoteSlot: 1_000n, lastFeedPrice: P, volEwmaBps: 5n, ...tw }); });
  const E = { rev: "e3e534d" as const }, B = { rev: "b8cca72" as const };
  // v = 5 bps, tau = 150: no decay at all for dt < 30 slots; ceil(5 * (150 - dt) / 150) afterwards
  for (const [dt, e3, old] of [[1n, 5n, 4n], [10n, 5n, 4n], [29n, 5n, 4n], [30n, 4n, 4n], [75n, 3n, 2n], [149n, 1n, 0n], [150n, 0n, 0n]] as const) {
    assert.equal(oracleAmmQuote(mk(), lp(), q({ slot: 1_000n + dt, ...E })).parts.vol, e3, `e3e534d dt ${dt}`);
    assert.equal(oracleAmmQuote(mk(), lp(), q({ slot: 1_000n + dt, ...B })).parts.vol, old, `b8cca72 dt ${dt}`);
  }
  // a keeper that books a tiny move every 10 slots: on b8cca72 the vol drains, on e3e534d it is PINNED (5 * 10 < 150)
  const run = (rev: "b8cca72" | "e3e534d") => { const c = mk(); let slot = 1_000n; for (let i = 1; i <= 12; i++) { slot += 10n; const r = oracleAmmQuote(c, lp(), q({ slot, feed: { price: P + BigInt(i), conf: 0n }, rev })); Object.assign(c.slots[0], r.next); } return c.slots[0].volEwmaBps; };
  assert.equal(run("b8cca72"), 0n);
  assert.equal(run("e3e534d"), 5n);
  // toxic-flow EWMA: same ceiling on the magnitude above / below neutral
  const f = oracleAmmQuote(mk({ flowEwmaBiased: 1_000_007n, volEwmaBps: 0n }), lp(), q({ slot: 1_010n, feed: { price: P + 1n, conf: 0n }, ...E }));
  assert.equal(f.next.flowEwmaBiased, 1_000_007n);          // ceil(7 * 140 / 150) = 7
  assert.equal(oracleAmmQuote(mk({ flowEwmaBiased: 1_000_007n, volEwmaBps: 0n }), lp(), q({ slot: 1_010n, feed: { price: P + 1n, conf: 0n }, ...B })).next.flowEwmaBiased, 1_000_006n);
});

test("e3e534d: 606 stalePortfolio — LP inventory on the market + leg not refreshed this slot + anything moved", () => {
  const mk = () => ctxOf2({ ewmaDecaySlots: 150 }, (x) => { Object.assign(x.slots[0], { lastQuoteSlot: 1_000n, lastFeedPrice: P, lastAmmInv: 100n, lastAmmSide: SIDE.SHORT }); });
  const inv = lp([leg(1n, SIDE.SHORT, 100n)]), E = { rev: "e3e534d" as const };
  const moved = { price: P + (P * 3n) / 10_000n, conf: 0n };
  assert.equal(LEAN_ERRORS[606], "oracleAmm.stalePortfolio");
  // a bare direct quote after a feed move (what the keepers' vol booking sends): rejected
  throwsCode(() => oracleAmmQuote(mk(), inv, q({ slot: 1_005n, feed: moved, lpLegFresh: false, ...E })), 606);
  // the mark moved but the feed did not: rejected too
  throwsCode(() => oracleAmmQuote(mk(), inv, q({ slot: 1_005n, markPrice: P + 1n, lpLegFresh: false, ...E })), 606);
  // calm (mark == feed == stored last feed price): no refresh needed
  assert.doesNotThrow(() => oracleAmmQuote(mk(), inv, q({ slot: 1_005n, lpLegFresh: false, ...E })));
  // refreshed in the same slot (the default: withLegRefresh / oracleAmmTradeFresh always carry the RefreshLeg): accepted
  assert.doesNotThrow(() => oracleAmmQuote(mk(), inv, q({ slot: 1_005n, feed: moved, ...E })));
  assert.doesNotThrow(() => oracleAmmQuote(mk(), inv, q({ slot: 1_005n, feed: moved, lpLegFresh: true, ...E })));
  // a flat LP is never stale; older revisions have no such rule
  assert.doesNotThrow(() => oracleAmmQuote(mk(), lp(), q({ slot: 1_005n, feed: moved, lpLegFresh: false, ...E })));
  assert.doesNotThrow(() => oracleAmmQuote(mk(), inv, q({ slot: 1_005n, feed: moved, lpLegFresh: false, rev: "b8cca72" })));
});

test("e3e534d InitOracleAmm: ctx signs, (feed, market, adapterCfg) triples, tighter bounds; the b8cca72 form is unchanged", () => {
  const ADP_B = pk(), ADP_E = pk();
  const m2 = mkts.map((m, i) => ({ ...m, market: i === 0 ? MKT_B : MKT_E, maxFeedAge: 150n }));
  const m3 = m2.map((m, i) => ({ ...m, adapterCfg: i === 0 ? ADP_B : ADP_E }));
  const old = oracleAmmInit(AMM, { ctx: CTX, owner: OWNER, percolator: PERC, ...base, markets: m2 });
  assert.deepEqual(old.keys.map((k) => [k.isSigner, k.isWritable]), [[false, true], [true, false], [false, false], [false, false], [false, false], [false, false], [false, false]]);
  const ixn = oracleAmmInit(AMM, { ctx: CTX, owner: OWNER, percolator: PERC, ...base, markets: m3 });
  assert.equal(ixn.keys.length, 3 + 3 * 2);
  assert.deepEqual([ixn.keys[0].isSigner, ixn.keys[0].isWritable], [true, true]);       // ctx(W, S)
  assert.equal(ixn.keys[1].isSigner, false);                                           // payer slot: not checked, not stored
  assert.deepEqual(ixn.keys.slice(3).map((k) => k.pubkey.toBase58()), [FEED_B, MKT_B, ADP_B, FEED_E, MKT_E, ADP_E].map((k) => k.toBase58()));
  assert.ok(ixn.data.equals(old.data));                                                // same instruction data
  assert.throws(() => oracleAmmInit(AMM, { ctx: CTX, owner: OWNER, percolator: PERC, ...base, markets: [m3[0], m2[1]] }), /every market or on none/);
  assert.throws(() => oracleAmmInit(AMM, { ctx: CTX, owner: OWNER, percolator: PERC, ...base, markets: m3.map((m) => ({ ...m, maxFeedAge: 301n })) }), /maxFeedAge <= 300/);
  assert.throws(() => oracleAmmInit(AMM, { ctx: CTX, owner: OWNER, percolator: PERC, ...base, markets: m3.map((m) => ({ ...m, maxConfBps: 501n })) }), /maxConfBps <= 500/);
  assert.throws(() => oracleAmmInit(AMM, { ctx: CTX, owner: OWNER, percolator: PERC, ...base, confMultBps: 9_999n, markets: m3 }), /confMultBps >= 10000/);
  assert.throws(() => oracleAmmInit(AMM, { ctx: CTX, owner: OWNER, percolator: PERC, ...base, maxUtilBps: 20_001n, markets: m3 }), /maxUtilBps in 1\.\.20000/);
});

// ================================================================ 217e27a: increasing quotes FAIL CLOSED instead of being clamped (upstream issue #14)
// OracleAmmMatcher.lean @217e27a :1031-1050. Only the inventory-increasing price changed; everything else is e3e534d.
const N = { rev: "217e27a" as const }, E3 = { rev: "e3e534d" as const };
/** flat LP, base 20 + fee-on-top 2 = 22 bps of edge on a 100-unit fill (impact floor(100 * 5 / 1000) = 0), no adaptive pads */
const c217 = (p: Partial<OracleAmmParams> = {}, fees = [2, 2]) => ctxOf2(p, () => {}, fees);

test("217e27a: revision is selectable; e3e534d rules (ceiling decay, 606) still apply to it", () => {
  assert.ok(oracleAmmRevIsE3("217e27a") && oracleAmmRevIsE3("e3e534d") && !oracleAmmRevIsE3("b8cca72") && !oracleAmmRevIsE3(null));
  const prev = getOracleAmmRev();
  setOracleAmmRev("217e27a"); assert.equal(getOracleAmmRev(), "217e27a"); setOracleAmmRev(prev);
  // ceiling decay: v = 5 survives 10 slots
  const mk = () => ctxOf2({ toxicFlowMaxBps: 20, volMultBps: 10_000, ewmaDecaySlots: 150, impactBps: 0n }, (x) => { Object.assign(x.slots[0], { lastQuoteSlot: 1_000n, lastFeedPrice: P, volEwmaBps: 5n }); });
  assert.equal(oracleAmmQuote(mk(), lp(), q({ slot: 1_010n, ...N })).parts.vol, 5n);
  // 606: LP inventory + leg not refreshed + feed moved
  const inv = lp([leg(1n, SIDE.SHORT, 100n)]);
  const st = ctxOf2({ ewmaDecaySlots: 150 }, (x) => { Object.assign(x.slots[0], { lastQuoteSlot: 1_000n, lastFeedPrice: P, lastAmmInv: 100n, lastAmmSide: SIDE.SHORT }); });
  throwsCode(() => oracleAmmQuote(st, inv, q({ slot: 1_005n, feed: { price: P + 1_000n, conf: 0n }, lpLegFresh: false, ...N })), 606);
});

test("217e27a: the quote is IDENTICAL to e3e534d unless e3e534d clamped an increasing price onto the band edge (then: 604)", () => {
  const short = lp([leg(1n, SIDE.SHORT, 300n)]), long = lp([leg(1n, SIDE.LONG, 300n)]);
  const st = (side: number) => ctxOf2({ toxicFlowMaxBps: 20, volMultBps: 5_000, ewmaDecaySlots: 150, basisSurchargeBps: 10_000, quadImpactBps: 20, crossBetaBps: 1 }, (x) => { Object.assign(x.slots[0], { lastQuoteSlot: 1_000n, lastFeedPrice: P, volEwmaBps: 3n, lastAmmInv: side ? 300n : 0n, lastAmmSide: side }); });
  let n = 0, reducing = 0, rejected = 0;
  for (const bps of [-40n, -10n, -1n, 0n, 1n, 10n, 40n]) for (const conf of [0n, 30n * E6]) for (const buy of [true, false])
    for (const [pf, side] of [[lp(), SIDE.FLAT], [short, SIDE.SHORT], [long, SIDE.LONG]] as const) {
      const qq = { takerIsLong: buy, slot: 1_007n, feed: { price: P + (P * bps) / 10_000n, conf } };
      const a = oracleAmmQuote(st(side), pf, q({ ...qq, ...E3 }));
      n++; if (a.isReducing) reducing++;
      const hi = P + P / 100n, lo = P - P / 100n;                       // maxMove 100 bps
      if (!a.isReducing && (a.execPrice === hi || a.execPrice === lo)) {
        // basisSurcharge 10_000 doubles a 40 bps feed/mark gap: reference +/- edge leaves the band. e3e534d filled AT the band edge.
        throwsCode(() => oracleAmmQuote(st(side), pf, q({ ...qq, ...N })), 604); rejected++;
      } else assert.deepEqual(oracleAmmQuote(st(side), pf, q({ ...qq, ...N })), a, `feed ${bps} bps conf ${conf} ${buy ? "buy" : "sell"} side ${side}`);
    }
  assert.deepEqual([n, reducing], [84, 28]);
  assert.ok(rejected > 0 && rejected <= 16, `rejected ${rejected}`);   // only the +/-40 bps gaps on the lagging side
});

test("217e27a buy: ask > markHi is rejected (604), ask == markHi fills; e3e534d clamped the same quote to markHi", () => {
  // feed == mark: ref = P, ask = P * 1.0022. maxMove 22 bps -> markHi == ask exactly; 21 bps -> ask is 1 bp above the band
  const at = oracleAmmQuote(c217(), lp(), q({ maxMoveBps: 22n, ...N }));
  assert.equal(at.edgeBps, 22n);
  assert.equal(at.execPrice, P + (P * 22n) / 10_000n);
  assert.deepEqual(at, oracleAmmQuote(c217(), lp(), q({ maxMoveBps: 22n, ...E3 })));
  throwsCode(() => oracleAmmQuote(c217(), lp(), q({ maxMoveBps: 21n, ...N })), 604);
  const clamped = oracleAmmQuote(c217(), lp(), q({ maxMoveBps: 21n, ...E3 }));
  assert.equal(clamped.execPrice, P + (P * 21n) / 10_000n);                   // e3e534d: the LP sold at markHi, 1 bp of its edge stripped
  // the upstream test_29 shape (lag shield): mark $100, maxMove 100 bps (markHi $101), feed $100.60 +/- $0.10 -> ref $100.70 <= markHi < ask
  const lag = { markPrice: 100n * E6, maxMoveBps: 100n, feed: { price: 100_600_000n, conf: 100_000n } };
  assert.equal(oracleAmmQuote(c217({ baseSpreadBps: 30n }), lp(), q({ ...lag, ...E3 })).execPrice, 101n * E6);
  throwsCode(() => oracleAmmQuote(c217({ baseSpreadBps: 30n }), lp(), q({ ...lag, ...N })), 604);
  // a smaller gap stays inside the band and fills with the FULL edge: ref 100.30, ask = 100.30 * 1.0032 (floor)
  const ok = oracleAmmQuote(c217({ baseSpreadBps: 30n }), lp(), q({ ...lag, feed: { price: 100_200_000n, conf: 100_000n }, ...N }));
  assert.equal(ok.execPrice, 100_300_000n + (100_300_000n * 32n) / 10_000n);
  // ref itself above the band: 604 under both
  for (const r of [N, E3]) throwsCode(() => oracleAmmQuote(c217(), lp(), q({ feed: { price: P + (P * 101n) / 10_000n, conf: 0n }, ...r })), 604);
});

test("217e27a sell: bid < markLo is rejected (604), bid == markLo fills; e3e534d clamped the same quote to markLo", () => {
  const S = { takerIsLong: false };
  const at = oracleAmmQuote(c217(), lp(), q({ ...S, maxMoveBps: 22n, ...N }));
  assert.equal(at.execPrice, P - (P * 22n) / 10_000n);
  assert.deepEqual(at, oracleAmmQuote(c217(), lp(), q({ ...S, maxMoveBps: 22n, ...E3 })));
  throwsCode(() => oracleAmmQuote(c217(), lp(), q({ ...S, maxMoveBps: 21n, ...N })), 604);
  assert.equal(oracleAmmQuote(c217(), lp(), q({ ...S, maxMoveBps: 21n, ...E3 })).execPrice, P - (P * 21n) / 10_000n);   // e3e534d: the LP bought at markLo
  // upstream test_42 case 2 shape: mark $100, maxMove 75 (markLo $99.25), feed $99.40: ref 99.40 >= markLo, bid = 99.40 * (1 - 32 bps) < markLo
  const lag = { ...S, markPrice: 100n * E6, maxMoveBps: 75n, feed: { price: 99_400_000n, conf: 0n } };
  assert.equal(oracleAmmQuote(c217({ baseSpreadBps: 30n }), lp(), q({ ...lag, ...E3 })).execPrice, 99_250_000n);
  throwsCode(() => oracleAmmQuote(c217({ baseSpreadBps: 30n }), lp(), q({ ...lag, ...N })), 604);
  for (const r of [N, E3]) throwsCode(() => oracleAmmQuote(c217(), lp(), q({ ...S, feed: { price: P - (P * 101n) / 10_000n, conf: 0n }, ...r })), 604);
});

test("217e27a sell underflow guards: min(mark, feed) <= confPad and ref <= ref * edge / 1e4 are 604 (e3e534d floored the bid at 1 / markLo)", () => {
  const S = { takerIsLong: false };
  // edge = 10_000 bps (base 10_000, no fee): dlt == ref. maxMove 100 %: markLo = 1, so e3e534d let the bid sit at the floor of 1
  const wide = () => c217({ baseSpreadBps: 10_000n }, [0, 0]);
  assert.equal(oracleAmmQuote(wide(), lp(), q({ ...S, maxMoveBps: 10_000n, ...E3 })).execPrice, 1n);
  throwsCode(() => oracleAmmQuote(wide(), lp(), q({ ...S, maxMoveBps: 10_000n, ...N })), 604);
  // one bp less of edge: ref > dlt, bid = P / 10_000 >= markLo = 1 -> fills
  assert.equal(oracleAmmQuote(c217({ baseSpreadBps: 9_999n }, [0, 0]), lp(), q({ ...S, maxMoveBps: 10_000n, ...N })).execPrice, P - (P * 9_999n) / 10_000n);
  // confPad == min(mark, feed): conf = 1 % of the feed (maxConfBps 100), confMult 100x
  const pad = { ...S, maxMoveBps: 10_000n, feed: { price: P, conf: P / 100n } };
  const x100 = () => ctxOf2({}, (x) => { x.confMultBps = 1_000_000n; });
  assert.equal(oracleAmmQuote(x100(), lp(), q({ ...pad, ...E3 })).execPrice, 1n);
  throwsCode(() => oracleAmmQuote(x100(), lp(), q({ ...pad, ...N })), 604);
  // one micro-unit less of confidence: ref = lo - confPad = 100 micro-units; 22 bps of it floors to 0, bid = ref >= markLo = 1 -> fills
  const r = oracleAmmQuote(x100(), lp(), q({ ...pad, feed: { price: P, conf: P / 100n - 1n }, ...N }));
  assert.equal(r.execPrice, 100n);
});

test("217e27a: REDUCING quotes are untouched — still clamped on the far side of the band, 604 on the near side", () => {
  // LP short 300: a taker SELL reduces. Feed far BELOW the mark: raw bid < markLo -> 604 under both revisions
  const short = lp([leg(1n, SIDE.SHORT, 300n)]), S = { takerIsLong: false };
  for (const r of [N, E3]) throwsCode(() => oracleAmmQuote(c217(), short, q({ ...S, feed: { price: P - (P * 99n) / 10_000n, conf: 0n }, ...r })), 604);
  // LP long at maxInv: a taker BUY reduces; skew 10 >= reduce 2 -> rebate: ask = ref * (1 - 8 bps) < markLo (band 5 bps)
  // -> CLAMPED UP to markLo under both revisions (the clamp that favours the LP stays)
  const long = lp([leg(1n, SIDE.LONG, 1_000n)]);
  const a = oracleAmmQuote(c217({ reduceSpreadBps: 2n }), long, q({ maxMoveBps: 5n, ...E3 })), b = oracleAmmQuote(c217({ reduceSpreadBps: 2n }), long, q({ maxMoveBps: 5n, ...N }));
  assert.ok(a.isReducing && b.isReducing);
  assert.equal(b.execPrice, P - (P * 5n) / 10_000n);
  assert.deepEqual(b, a);
});

// #128: the predictor's default revision is the live mainnet matcher, and every known revision is selectable
import { getOracleAmmRev as _getRev, setOracleAmmRev as _setRev, ORACLE_AMM_REV_LATEST as _LATEST } from "../../src/lean/index.js";
test("#128 default OracleAmm revision = the live 217e27a; all known revisions accepted, unknown rejected", () => {
  assert.equal(_LATEST, "217e27a");
  const before = _getRev();
  for (const r of ["b8208ca", "b8cca72", "e3e534d", "217e27a"] as const) { _setRev(r); assert.equal(_getRev(), r); }
  assert.throws(() => _setRev("deadbee" as any), RangeError);
  _setRev(before);
});
