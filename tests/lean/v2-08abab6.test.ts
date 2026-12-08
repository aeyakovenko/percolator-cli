/** percolator-lean 08abab6 (= 06b4f17 + upstream #25 / #30): the three rules that differ between the two v2 revisions
 *  this client runs against, and the pins of both builds. Pure: no RPC. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  LEAN_ABI, V2_CODE, V2_CODE_BY_REV, V2_REV_CAPS, V2_REV_LATEST, manifestV2Rev, v2RevOfCode, oracleFundingCapE6, oracleFundingNetE6, packFundingCapV2,
  adapterCrankStep, projectOracleK, clearDeadLeg, oracleAmmInit, parseOracleAmmCtx, oracleAmmQuote, OracleAmmQuoteError, ORACLE_AMM_CODE, FEED_TYPE, IX, K_ZERO, ADL_ONE, TRADE_MODE, MAGIC,
  decodeBountySnapshot,
} from "../../src/lean/index.js";

const K = () => Keypair.generate().publicKey;

test("revisions: one layout table, two ELF sets; manifest commit and code hash select the revision", () => {
  assert.equal(V2_REV_LATEST, "08abab6"); assert.equal(V2_CODE, V2_CODE_BY_REV["08abab6"]);
  // upstream PROOFS.md ELF table @ 08abab6 (our build with lean-svm 0bf0352 equals it)
  assert.deepEqual(V2_CODE_BY_REV["08abab6"], {
    percolator: { len: 97_416, sha256: "b5c6ff8bd87d29e3cb9e96205111a5640760aa0d5afeb3c98cb89f48dc7ad14f" },
    oracle_adapter: { len: 20_368, sha256: "2f060ed911f41335a72591ab2e8aaad83202739fa59a0310ebe4b27b2221a9ef" },
    reward_module: { len: 23_560, sha256: "7f067ab8dfc04e8c7bd3ccbcdf996bd19b493b300cbb8f1298986a60755a279c" },
    insurance_module: { len: 15_824, sha256: "f9114dfcbe44acd451ae105ea9688d7fdd0b53f0252109cd6cff110d6a8071c2" },
    oracle_amm_matcher: { len: 25_656, sha256: "1fb047e96e73f109af8399765e236987af47b9cdaa87098f3764fde1aa56f02f" },
  });
  // the live round-5 (06b4f17) pins are untouched; reward / insurance are the same ELF in both
  assert.equal(V2_CODE_BY_REV["06b4f17"].percolator.sha256, "8526e42287f30d959d2fddbf64063954d096ba31ea37677427aa35f73291dafc");
  for (const p of ["reward_module", "insurance_module"] as const) assert.deepEqual(V2_CODE_BY_REV["06b4f17"][p], V2_CODE_BY_REV["08abab6"][p]);
  assert.deepEqual(ORACLE_AMM_CODE["08abab6"], V2_CODE_BY_REV["08abab6"].oracle_amm_matcher);
  assert.deepEqual(ORACLE_AMM_CODE["1ec11db"], V2_CODE_BY_REV["06b4f17"].oracle_amm_matcher);
  assert.equal(manifestV2Rev({ abi: "v2", commit: "08abab6" }), "08abab6");
  for (const c of ["06b4f17", "dcf6996", undefined]) assert.equal(manifestV2Rev({ abi: "v2", commit: c }), "06b4f17");
  assert.throws(() => manifestV2Rev({}), /not a v2 manifest/);
  assert.equal(v2RevOfCode("percolator", V2_CODE_BY_REV["06b4f17"].percolator.sha256), "06b4f17");
  assert.equal(v2RevOfCode("oracle_adapter", V2_CODE_BY_REV["08abab6"].oracle_adapter.sha256), "08abab6");
  assert.equal(v2RevOfCode("oracle_adapter", "00"), null);
  const core = (r: "06b4f17" | "08abab6") => { const { adapterFunding, op13Fresh, ammLpPin } = V2_REV_CAPS[r]; return { adapterFunding, op13Fresh, ammLpPin }; };
  assert.deepEqual([core("06b4f17"), core("08abab6")], [{ adapterFunding: "inverted", op13Fresh: false, ammLpPin: false }, { adapterFunding: "capped", op13Fresh: true, ammLpPin: true }]);
  assert.equal(LEAN_ABI.v2.amm.lpPfl, 80); assert.equal(LEAN_ABI.r4.amm.lpPfl, undefined);
});

test("adapterCrankStep 08abab6: funding only on a market with a cap, min(step bound, cap rate x dt, clamp budget), sign = the crank's direction", () => {
  const M = 47_651_463_530n, cap5 = packFundingCapV2(5);
  const s = (o: Partial<Parameters<typeof adapterCrankStep>[0]>) => adapterCrankStep({ mark: M, feedPrice: M + 1_000_000n, maxMoveBps: 5n, landingSlot: 150n, lastOracleSlot: 100n, isEmpty: false, rev: "08abab6", fundingCfg: cap5, fundBps: 1n, ...o });
  // cap rate: floor(M * 5 * 100 * 50 / (1e6 * 72000))
  const byRate = (M * 500n * 50n) / 72_000_000_000n;
  let r = s({});
  assert.deepEqual([r.price, r.fundSign, r.fundE6], [M + 1_000_000n, 1, byRate]);                    // feed above the mark: the SHORTS pay
  r = s({ feedPrice: M - 1_000_000n }); assert.deepEqual([r.fundSign, r.fundE6], [0, byRate]);       // feed below: the LONGS pay
  assert.equal(s({ fundingCfg: 0n }).fundE6, 0n);                                                    // no cap -> no funding, whatever the adapter carries
  assert.equal(s({ fundBps: 0n }).fundE6, 0n);
  assert.equal(s({ feedPrice: M }).fundE6, 0n);                                                      // mark == feed
  assert.equal(s({ isEmpty: true }).fundE6, 0n);
  assert.deepEqual([s({ feedPrice: M * 2n }).fundE6, s({ feedPrice: M * 2n }).fundSign], [0n, 0]);   // the step used the whole clamp: nothing left, sign 0
  // the per-crank bound binds only past 72000 / cap slots: dt 20000 at cap 5 -> rate term 1.39 bps > 1 bps
  const far = s({ maxMoveBps: 100n, landingSlot: 20_100n });
  assert.equal(far.fundE6, M / 10_000n);
  // the clamp budget binds: step = maxAllowed - 3
  const maxAllowed = (M * 5n) / 10_000n, tight = s({ feedPrice: M + maxAllowed - 3n, landingSlot: 2_000n });
  assert.equal(tight.fundE6, 3n);
  // == the core's own cap in every one of these cases (the 08abab6 crank can no longer fail 104 on the funding)
  const mk = { markPrice: M, maxMoveBps: 5n, fundingCfg: cap5, lastOracleSlot: 100n, oiLong: 1n, oiShort: 1n, rawBasisLong: 1n, rawBasisShort: 1n };
  for (const [feed, land] of [[M + 1_000_000n, 150n], [M - 77n, 101n], [M + maxAllowed - 3n, 2_000n], [M + 5n, 900_000n]] as const) {
    const x = s({ feedPrice: feed, landingSlot: land, fundBps: 10_000n });
    assert.equal(x.fundE6, oracleFundingCapE6(mk, x.price, land), `feed ${feed} slot ${land}`);
  }
  // dt == 1: the half step halves the budget too
  const half = s({ landingSlot: 101n, feedPrice: M + 10n }); assert.equal(half.maxAllowed, (M * 2n) / 10_000n); assert.equal(half.fundE6, (M * 500n) / 72_000_000_000n);
});

test("adapterCrankStep 06b4f17 (rev absent): unchanged — the old rule, no cap term", () => {
  const M = 60_000_000_000n;
  const old = adapterCrankStep({ mark: M, feedPrice: M + 1_000n, maxMoveBps: 100n, landingSlot: 110n, lastOracleSlot: 100n, isEmpty: false, fundBps: 1n });
  assert.deepEqual([old.fundSign, old.fundE6], [1, M / 10_000n]);
  assert.equal(adapterCrankStep({ mark: M, feedPrice: M + 1_000n, maxMoveBps: 100n, landingSlot: 110n, lastOracleSlot: 100n, isEmpty: false }).fundE6, 0n);
  assert.equal(adapterCrankStep({ mark: M, feedPrice: M + 1_000n, maxMoveBps: 100n, landingSlot: 110n, lastOracleSlot: 100n, isEmpty: false, rev: "06b4f17", fundBps: 0n }).fundE6, 0n);
});

test("projectOracleK with funding = two side payments; oracleFundingNetE6 reads the net funding back from K", () => {
  const init = 50_000_000_000n, ks = LEAN_ABI.v2.kScale;
  let m: any = { abi: "v2", markPrice: init, kLong: K_ZERO, kShort: K_ZERO, adlLong: ADL_ONE, adlShort: ADL_ONE, oiLong: 1000n, oiShort: 1000n, rawBasisLong: 1000n, rawBasisShort: 1000n };
  const step = (price: bigint, f?: { sign: 0 | 1; e6: bigint }) => { const k = projectOracleK(m, price, f); m = { ...m, markPrice: price, kLong: k.kLong, kShort: k.kShort }; };
  step(init + 500n, { sign: 1, e6: 7n });             // up 500, shorts pay 7
  assert.equal(m.kLong - K_ZERO, 507n * ks); assert.equal(K_ZERO - m.kShort, 507n * ks);
  assert.equal(oracleFundingNetE6(m, init), 7n);
  step(init + 100n, { sign: 0, e6: 20n });            // down 400, longs pay 20
  assert.equal(oracleFundingNetE6(m, init), -13n);
  step(init + 100n);                                  // no move, no funding
  assert.equal(oracleFundingNetE6(m, init), -13n);
  assert.deepEqual(projectOracleK(m, init + 100n, { sign: 1, e6: 0n }), { kLong: m.kLong, kShort: m.kShort, abi: "v2" });
  // the price-only projection is what it was
  const p = projectOracleK({ ...m, kLong: K_ZERO, kShort: K_ZERO }, m.markPrice + 9n);
  assert.equal(p.kLong - K_ZERO, 9n * ks);
  // an ADL haircut breaks the identity: reported as null, never as a number
  assert.equal(oracleFundingNetE6({ ...m, adlLong: ADL_ONE - 1n }, init), null);
  assert.equal(oracleFundingNetE6({ ...m, kShort: m.kShort - 1n }, init), null);
  assert.throws(() => projectOracleK(m, m.markPrice, { sign: 2 as any, e6: 1n }), /funding.sign/);
});

test("clearDeadLeg: otherMarkets trail the three accounts read-only, de-duplicated (08abab6 Op 13 freshness; ignored by 06b4f17)", () => {
  const p = K(), dex = K(), market = K(), portfolio = K(), m2 = K(), m3 = K();
  const short = clearDeadLeg(p, { dex, market, portfolio });
  assert.equal(short.keys.length, 3); assert.deepEqual([...short.data], [IX.ClearDeadLeg]);
  const long = clearDeadLeg(p, { dex, market, portfolio, otherMarkets: [m2, market, m3, m2] });
  assert.deepEqual(long.keys.map((k) => [k.pubkey.toBase58(), k.isWritable, k.isSigner]), [[dex.toBase58(), true, false], [market.toBase58(), true, false], [portfolio.toBase58(), true, false], [m2.toBase58(), false, false], [m3.toBase58(), false, false]]);
  assert.deepEqual([...long.data], [IX.ClearDeadLeg]);
});

const AMM_PARAMS = { baseSpreadBps: 3n, reduceSpreadBps: 3n, maxSkewBps: 1n, impactBps: 2n, confMultBps: 10_000n, maxUtilBps: 20_000n, crossBetaBps: 1, toxicFlowMaxBps: 3, basisSurchargeBps: 2500, quadImpactBps: 0, volMultBps: 5000, ewmaDecaySlots: 150 };
test("oracleAmmInit: account 1 is the LP portfolio when given (08abab6 pin), the unused payer otherwise (06b4f17: byte-identical to before)", () => {
  const amm = K(), ctx = K(), owner = K(), perc = K(), lp = K();
  const markets = [{ marketId: 3n, feed: K(), feedType: FEED_TYPE.PYTH_V2, feedId: Buffer.alloc(32, 7), corrGroup: 1, market: K(), adapterCfg: K(), maxInvQty: 10n, maxFillQty: 5n, maxFeedAge: 300n, maxConfBps: 50n }];
  const old = oracleAmmInit(amm, { ctx, owner, percolator: perc, ...AMM_PARAMS, paused: false, markets });
  const pin = oracleAmmInit(amm, { ctx, owner, percolator: perc, lpPortfolio: lp, ...AMM_PARAMS, paused: false, markets });
  assert.equal(old.keys[1].pubkey.toBase58(), owner.toBase58()); assert.equal(pin.keys[1].pubkey.toBase58(), lp.toBase58());
  assert.deepEqual([pin.keys[1].isSigner, pin.keys[1].isWritable], [false, false]);
  assert.deepEqual(pin.data, old.data); assert.equal(pin.keys.length, old.keys.length);
  assert.deepEqual(pin.keys.map((k) => k.pubkey.toBase58()).filter((_, i) => i !== 1), old.keys.map((k) => k.pubkey.toBase58()).filter((_, i) => i !== 1));
  assert.throws(() => oracleAmmInit(amm, { ctx, owner, percolator: perc, lpPortfolio: ctx, ...AMM_PARAMS, paused: false, markets }), /distinct|same/i);
});

/** a minimal 1,712 B v2 ctx with one slot */
function ctxBytes(lpPfl: PublicKey | null): Buffer {
  const O = LEAN_ABI.v2.amm, b = Buffer.alloc(LEAN_ABI.v2.sizes.oracleAmmCtx);
  b.writeUInt32LE(MAGIC.MRET, 0);
  if (lpPfl) lpPfl.toBuffer().copy(b, O.lpPfl!);
  K().toBuffer().copy(b, O.dex!);
  b.writeBigUInt64LE(3n, O.baseSpreadBps); b.writeBigUInt64LE(3n, O.reduceSpreadBps); b.writeBigUInt64LE(1n, O.maxSkewBps);
  b.writeUInt8(1, O.allowedCount); b.writeBigUInt64LE(3n, O.allowedMarkets);
  b.writeBigUInt64LE(2n, O.impactBps); b.writeBigUInt64LE(10_000n, O.confMultBps); b.writeBigUInt64LE(20_000n, O.maxUtilBps);
  K().toBuffer().copy(b, O.percolatorProg);
  const s = O.slotsBase;   // AmmSlotOff: feedType 0, flags 1, corrGroup 2, maxInvQty 8, maxFillQty 16, maxFeedAge 24, maxConfBps 32
  b.writeUInt8(1, s); b.writeBigUInt64LE(1_000_000n, s + 8); b.writeBigUInt64LE(100_000n, s + 16); b.writeBigUInt64LE(300n, s + 24); b.writeBigUInt64LE(50n, s + 32);
  return b;
}
test("OracleAmm ctx: lpPfl @80 parsed (null on a 06b4f17 ctx); the quote model refuses another portfolio (605) and, as 08abab6, an unpinned ctx", () => {
  const lp = K(), other = K();
  const pinned = parseOracleAmmCtx(ctxBytes(lp)), bare = parseOracleAmmCtx(ctxBytes(null));
  assert.equal(pinned.lpPfl!.toBase58(), lp.toBase58()); assert.equal(bare.lpPfl, null); assert.equal(pinned.layout, "1ec11db");
  const lpState = { capital: 1_000_000_000n, totalLockedMm: 0n, legs: [] };
  const q = { marketId: 3n, mode: TRADE_MODE.OPEN, takerIsLong: true, maxQty: 1_000n, markPrice: 50_000_000_000n, maxMoveBps: 1000n, feed: { price: 50_000_000_000n, conf: 10_000_000n }, slot: 10n } as any;
  const ok = oracleAmmQuote(pinned, lpState, { ...q, lpPortfolio: lp });
  assert.ok(ok.fillQty > 0n);
  assert.deepEqual(oracleAmmQuote(pinned, lpState, q), ok);                                   // no address given: the pin is not checked (as before)
  assert.deepEqual(oracleAmmQuote(bare, lpState, { ...q, lpPortfolio: other }), ok);          // 06b4f17 ctx + 06b4f17 matcher: no pin, same quote
  const code = (f: () => unknown) => { try { f(); } catch (e) { assert.ok(e instanceof OracleAmmQuoteError); return (e as OracleAmmQuoteError).code; } return null; };
  assert.equal(code(() => oracleAmmQuote(pinned, lpState, { ...q, lpPortfolio: other })), 605);
  assert.equal(code(() => oracleAmmQuote(bare, lpState, { ...q, rev: "08abab6" })), 605);    // the live ctx after an in-place matcher upgrade
  assert.equal(code(() => oracleAmmQuote(bare, lpState, { ...q, lpPortfolio: lp, rev: "08abab6" })), 605);
});

test("bounty monitor: a v2 market with a funding cap shows cap and net funding; without a cap the line is unchanged", () => {
  const prog = K(), O = LEAN_ABI.v2.mkt, size = LEAN_ABI.v2.sizes.market, init = 50_000_000_000n, ks = LEAN_ABI.v2.kScale;
  const mk = (cfg: bigint, mark: bigint, fund: bigint) => {
    const b = Buffer.alloc(size); b.writeUInt32LE(MAGIC.MARKET, 0);
    b.writeBigUInt64LE(mark, O.markPrice); b.writeBigUInt64LE(cfg, O.fundingCfg);
    b.writeBigUInt64LE(ADL_ONE, O.adlLong); b.writeBigUInt64LE(ADL_ONE, O.adlShort);
    const d = (mark - init + fund) * ks; b.writeBigUInt64LE(K_ZERO + d, O.kLong); b.writeBigUInt64LE(K_ZERO - d, O.kShort);
    b.writeBigUInt64LE(5n, O.buffer!);
    return { owner: prog, data: b, lamports: 1 } as any;
  };
  const line = (cfg: bigint, fund: bigint, spec: object = { initPrice: init }) =>
    decodeBountySnapshot(prog, [{ symbol: "BTC", marketSize: size, ...spec }], [], [mk(cfg, init + 5_000_000n, fund)]);
  const off = line(0n, 0n), on = line(packFundingCapV2(5), 2_500_050n), neg = line(packFundingCapV2(5), -5_000_100n), noInit = line(packFundingCapV2(5), 7n, {});
  assert.ok(!off.line.includes("fund=")); assert.equal(off.markets[0].funding, undefined);
  assert.ok(on.line.includes(" fund=cap5bps/8h net=+0.4999bps(longs)"), on.line);       // 2.50005 / 50005 = 0.49996 bps
  assert.deepEqual(on.markets[0].funding, { capBps: 5, netLongE6: 2_500_050n });
  assert.ok(neg.line.includes(" net=-0.9999bps(shorts)"), neg.line);
  assert.ok(noInit.line.includes(" fund=cap5bps/8h net=?"));
  assert.equal(on.key, off.key);                                                        // shown, never keyed: a crank is not news
  assert.equal(on.line.replace(/ fund=\S+ net=\S+/, ""), off.line);
});
