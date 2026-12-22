/**
 * Pure tests for the Pyth -> oracle_adapter tooling (src/lean/pyth.ts, src/lean/pyth-keeper.ts) on REAL captured data
 * (tests/lean/fixtures/pyth-real.json: a Hermes response and two devnet PriceUpdateV2 accounts). No network.
 *
 *   npx -y tsx --test tests/lean/pyth.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemInstruction, SystemProgram, Transaction, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";
import {
  PYTH_FEED_IDS, PYTH_RECEIVER_PROGRAM_ID, PYTH_PUSH_ORACLE_PROGRAM_ID, PYTH_WORMHOLE_PROGRAM_ID, DEFAULT_PYTH_SHARD_ID,
  derivePythPriceFeedAccount, derivePythGuardianSet, derivePythConfig, derivePythTreasury, parsePythAccumulatorUpdate, pythScaleE6, trimVaaSignatures,
  planPythPost, pythUpdatePriceFeed, pythPostUpdateAtomic, parsePriceUpdateV2, adapterCrankStep, adapterPythReject, maskPythSecrets, encodedVaaAddress, classifyPythScratch, ENCODED_VAA_HEADER, type PythScratchState,
} from "../../src/lean/pyth.js";
import { freshExchangePrice, pythCrossCheck, pythCheckedSource, packInOrder, legacyTxSize, pythPostGroups, PythAdapterPusher, PythPreflightError, isMinContextSlotError } from "../../src/lean/pyth-keeper.js";
import { readOracleFeed } from "../../src/lean/parsers.js";
import { adapterCrank, adapterInit, deriveOracleAuth } from "../../src/lean/instructions.js";
import { ADAPTER_CFG_SIZE, FEED_TYPE, MAGIC, MARKET_SIZE, MktOff, AdapterOff } from "../../src/lean/constants.js";
import { QuoteKeeper, maskSecrets } from "../../src/lean/quote-keeper.js";
import type { SpotSource } from "../../src/lean/spot-source.js";

const FX = JSON.parse(fs.readFileSync(new URL("./fixtures/pyth-real.json", import.meta.url), "utf8"));
const BIN = Buffer.from(FX.hermesBinary, "base64"), FULL = Buffer.from(FX.full, "base64"), PARTIAL = Buffer.from(FX.partial, "base64");
const BTC = PYTH_FEED_IDS.BTC, ETH = PYTH_FEED_IDS.ETH;
const upd = parsePythAccumulatorUpdate(BIN);
const btcU = upd.updates.find((u) => u.feedId.toString("hex") === BTC)!, ethU = upd.updates.find((u) => u.feedId.toString("hex") === ETH)!;

test("PDAs: push-oracle price-feed accounts match Pyth's known shard-0 addresses; shard 7 is ours", () => {
  assert.equal(derivePythPriceFeedAccount(0, BTC).toBase58(), "4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo");
  assert.equal(derivePythPriceFeedAccount(0, ETH).toBase58(), "42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC");
  assert.equal(DEFAULT_PYTH_SHARD_ID, 7);
  assert.equal(derivePythPriceFeedAccount(7, "0x" + BTC).toBase58(), "GJ2bfPSgXcEBWMfuFXicboWqWf75Xy4dESX36ojBciNV");
  assert.equal(derivePythPriceFeedAccount(7, Buffer.from(ETH, "hex")).toBase58(), "6YhCw6hZwkQQ22MtYeXn7zLwGRKqM1AUCTLkSiMpuuA9");
  assert.throws(() => derivePythPriceFeedAccount(70_000, BTC), RangeError);
  assert.throws(() => derivePythPriceFeedAccount(7, "abcd"), /32 bytes/);
});

test("accumulator update: real Hermes blob parses to one 3-signature VAA + one merkle-proved message per feed", () => {
  assert.equal(upd.vaa.length, 292); assert.equal(upd.numSignatures, 3); assert.equal(upd.guardianSetIndex, 1);
  assert.equal(upd.updates.length, 2);
  for (const p of FX.hermesParsed) {
    const u = upd.updates.find((x) => x.feedId.toString("hex") === p.id)!;
    assert.equal(u.price, BigInt(p.price)); assert.equal(u.conf, BigInt(p.conf)); assert.equal(u.expo, p.expo);
    assert.equal(u.publishTime, BigInt(p.publishTime)); assert.equal(u.prevPublishTime, BigInt(p.prevPublishTime));
    assert.equal(u.message.length, 85); assert.equal(u.proof.length, 12); assert.ok(u.proof.every((n) => n.length === 20));
    assert.equal(u.priceE6, BigInt(p.price) / 100n, "expo -8 -> E6 by floor division, like the adapter");
    assert.equal(u.confE6, (BigInt(p.conf) + 99n) / 100n, "the confidence is rounded UP (efb6525)");
  }
  assert.throws(() => parsePythAccumulatorUpdate(Buffer.from("nope")), /PNAU/);
  assert.throws(() => parsePythAccumulatorUpdate(BIN.subarray(0, 400)), /truncated/);
  const t = trimVaaSignatures(upd.vaa, 2);
  assert.equal(t.length, 292 - 66); assert.equal(t[5], 2); assert.deepEqual(t.subarray(t.length - 20), upd.vaa.subarray(upd.vaa.length - 20));
  assert.throws(() => trimVaaSignatures(upd.vaa, 4));
});

test("pythScaleE6 mirrors the adapter's exponent handling", () => {
  assert.equal(pythScaleE6(5921330541414n, -8), 59213305414n);
  assert.equal(pythScaleE6(123n, -6), 123n); assert.equal(pythScaleE6(123n, -4), 12300n); assert.equal(pythScaleE6(7n, 0), 7_000_000n); assert.equal(pythScaleE6(7n, 6), 7_000_000_000_000n);
  assert.throws(() => pythScaleE6(1n, -19), RangeError); assert.throws(() => pythScaleE6(1n, 7), RangeError);
});

test("instruction builders: Anchor discriminators, account order and Borsh args of the deployed programs", async () => {
  const payer = Keypair.generate().publicKey;
  const plan = await planPythPost({ payer, update: upd, feeds: [BTC], rentLamports: 2_367_280 });
  const enc = await encodedVaaAddress(payer, "pyth-vaa");
  assert.ok(plan.encodedVaa.equals(enc) && plan.encodedVaa.equals(await PublicKey.createWithSeed(payer, "pyth-vaa", PYTH_WORMHOLE_PROGRAM_ID)));
  const [create, init, write] = plan.open, [verify, update] = plan.verifyAndUpdate;
  assert.ok(create.programId.equals(SystemProgram.programId));
  assert.equal(init.data.toString("hex"), "d1c1ad195bcab5da");
  assert.deepEqual(init.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), [[payer.toBase58(), true, false], [enc.toBase58(), false, true]]);
  assert.equal(write.data.subarray(0, 8).toString("hex"), "c7d06eb1964c762a");
  assert.equal(write.data.readUInt32LE(8), 0); assert.equal(write.data.readUInt32LE(12), 292); assert.deepEqual(write.data.subarray(16), upd.vaa);
  assert.equal(verify.data.toString("hex"), "6738b1e5f0674449");
  assert.ok(verify.keys[2].pubkey.equals(derivePythGuardianSet(1)) && !verify.keys[2].isWritable && verify.programId.equals(PYTH_WORMHOLE_PROGRAM_ID));
  assert.equal(plan.close.data.toString("hex"), "30ddaec6e7079826");
  assert.ok(plan.close.keys[0].isWritable && plan.close.keys[0].isSigner, "close returns the rent to the (writable) write authority");
  // update_price_feed(params { merkle { message, proof }, treasury_id }, shard_id u16, feed_id)
  assert.ok(update.programId.equals(PYTH_PUSH_ORACLE_PROGRAM_ID));
  assert.deepEqual(update.keys.map((k) => k.pubkey.toBase58()), [payer, PYTH_RECEIVER_PROGRAM_ID, enc, derivePythConfig(), derivePythTreasury(7), derivePythPriceFeedAccount(7, BTC), SystemProgram.programId].map((k) => k.toBase58()));
  assert.deepEqual(update.keys.map((k) => k.isWritable), [true, false, false, false, true, true, false]);
  const d = update.data;
  assert.equal(d.subarray(0, 8).toString("hex"), "1c095d965699bc73");
  assert.equal(d.readUInt32LE(8), 85); assert.deepEqual(d.subarray(12, 97), btcU.message);
  assert.equal(d.readUInt32LE(97), 12); assert.deepEqual(d.subarray(101, 121), btcU.proof[0]);
  assert.equal(d[341], 7, "treasury id"); assert.equal(d.readUInt16LE(342), 7, "shard id"); assert.equal(d.subarray(344).toString("hex"), BTC); assert.equal(d.length, 376);
  const u8 = pythUpdatePriceFeed({ payer, encodedVaa: enc, update: ethU, shardId: 8, treasuryId: 3 });
  assert.ok(u8.keys[5].pubkey.equals(derivePythPriceFeedAccount(8, ETH)) && u8.keys[4].pubkey.equals(derivePythTreasury(3)));
  const at = pythPostUpdateAtomic({ payer, priceUpdateAccount: enc, vaa: upd.vaa, update: btcU });
  assert.equal(at.data.subarray(0, 8).toString("hex"), "31ac54c0afb434ea"); assert.equal(at.data.readUInt32LE(8), 292); assert.equal(at.keys.length, 7);
  await assert.rejects(planPythPost({ payer, update: { ...upd, updates: [btcU] }, feeds: [ETH] }), /no feed/);
  // a stranded scratch account is closed first
  const again = await planPythPost({ payer, update: upd, feeds: [BTC], closeFirst: true });
  assert.equal(again.open[0].data.toString("hex"), "30ddaec6e7079826");
});

test("packing: one push = 2 transactions with the crank last (the full post does not fit one transaction)", async () => {
  const payer = Keypair.generate().publicKey, adapter = Keypair.generate().publicKey, cfg = Keypair.generate().publicKey, market = Keypair.generate().publicKey, perc = Keypair.generate().publicKey;
  const crank = adapterCrank(adapter, { cfg, market, feed: derivePythPriceFeedAccount(7, BTC), percolator: perc });
  const g = await pythPostGroups({ payer, update: upd, feeds: [BTC], tail: [crank] });
  assert.equal(g.groups.length, 2);
  assert.equal(g.groups[0].at(-1)!.data.toString("hex"), "6738b1e5f0674449", "tx 1 ends with verify_encoded_vaa_v1");
  assert.equal(g.groups[1][0].data.subarray(0, 8).toString("hex"), "1c095d965699bc73", "tx 2 starts with update_price_feed");
  assert.equal(g.groups[1].at(-1), crank, "the crank is the last instruction");
  for (const grp of g.groups) assert.ok(legacyTxSize(payer, grp) <= 1232, `tx size ${legacyTxSize(payer, grp)}`);
  assert.ok(legacyTxSize(payer, g.groups.flat()) > 1232, "everything in ONE legacy transaction would be too large");
  // two feeds from the same VAA: still in order, crank last, every transaction fits
  const g2 = await pythPostGroups({ payer, update: upd, feeds: [BTC, ETH], tail: [crank] });
  assert.ok(g2.groups.length >= 2 && g2.groups.every((grp) => legacyTxSize(payer, grp) <= 1232) && g2.groups.at(-1)!.at(-1) === crank);
  assert.deepEqual(packInOrder(payer, []), []);
});

test("PriceUpdateV2: Full (push oracle) and Partial (post_update_atomic) accounts decode; the adapter's verdict is predicted", () => {
  const f = parsePriceUpdateV2(FULL), p = parsePriceUpdateV2(PARTIAL);
  assert.equal(FULL.length, 134); assert.equal(FULL[40], 1); assert.equal(PARTIAL[40], 0);
  assert.ok(f.full && f.numSignatures === null && f.feedId.toString("hex") === BTC && f.expo === -8 && f.priceE6 === f.price / 100n);
  assert.ok(!p.full && p.numSignatures === 3 && p.feedId.toString("hex") === BTC && p.priceE6 !== null && p.priceE6 > 50_000_000_000n);
  // the existing off-chain replica of the adapter's feed reader agrees on the Full account, and rejects the Partial one
  const clock = { slot: f.postedSlot + 5n, unixTs: f.publishTime + 3n };
  const r = readOracleFeed(FEED_TYPE.PYTH_V2, FULL, 60n, clock, { feedId: Buffer.from(BTC, "hex") });
  assert.equal(r.price, f.priceE6); assert.equal(r.conf, f.confE6);
  assert.throws(() => readOracleFeed(FEED_TYPE.PYTH_V2, PARTIAL, 60n, { slot: p.postedSlot + 5n, unixTs: p.publishTime + 3n }), /fully verified/);
  const base = { ...clock, maxFeedAge: 60n, maxConfBps: 50n, feedId: Buffer.from(BTC, "hex") };
  assert.equal(adapterPythReject(f, base), null);
  assert.equal(adapterPythReject(f, { ...base, unixTs: f.publishTime + 60n }), null, "age == maxFeedAge is still fresh");
  assert.equal(adapterPythReject(f, { ...base, unixTs: f.publishTime + 61n }), 300);
  assert.equal(adapterPythReject(f, { ...base, unixTs: f.publishTime - 30n }), null, "publish_time up to 30 s ahead of the cluster clock is accepted");
  assert.equal(adapterPythReject(f, { ...base, unixTs: f.publishTime - 31n }), 300);
  assert.equal(adapterPythReject(f, { ...base, slot: f.postedSlot - 1n }), 300);
  assert.equal(adapterPythReject(f, { ...base, feedId: Buffer.from(ETH, "hex") }), 305);
  assert.equal(adapterPythReject(f, { ...base, maxConfBps: 0n }), 301);
  assert.equal(adapterPythReject(p, { ...base, slot: p.postedSlot + 5n, unixTs: p.publishTime + 3n }), 304, "Partial verification is never accepted");
  assert.throws(() => parsePriceUpdateV2(Buffer.alloc(134)), /not a PriceUpdateV2/);
});

test("adapterCrankStep mirrors OracleAdapter.computeCrankStep (clamp, dt==1 half step, empty snap, funding inside the budget)", () => {
  const M = 60_000_000_000n;
  const s = (o: Partial<Parameters<typeof adapterCrankStep>[0]>) => adapterCrankStep({ mark: M, feedPrice: M, maxMoveBps: 100n, landingSlot: 110n, lastOracleSlot: 100n, isEmpty: false, ...o });
  assert.deepEqual(s({ feedPrice: M + 60_000_000n }), { price: M + 60_000_000n, step: 60_000_000n, maxAllowed: 600_000_000n, fundSign: 0, fundE6: 0n });
  assert.equal(s({ feedPrice: M * 2n }).price, M + 600_000_000n, "up-move clamped to 100 bps");
  assert.equal(s({ feedPrice: M / 2n }).price, M - 600_000_000n, "down-move clamped to 100 bps");
  assert.equal(s({ feedPrice: M * 2n, landingSlot: 101n }).price, M + 300_000_000n, "exactly one slot after the last update: half step");
  assert.equal(s({ feedPrice: M * 2n, landingSlot: 102n }).price, M + 600_000_000n);
  assert.equal(s({ feedPrice: M * 2n, isEmpty: true }).price, M * 2n, "an empty market snaps");
  assert.equal(s({ feedPrice: M }).price, M, "heartbeat: same price");
  assert.deepEqual(s({ mark: 5n, feedPrice: 1n, maxMoveBps: 2500n }), { price: 4n, step: 1n, maxAllowed: 1n, fundSign: 0, fundE6: 0n });
  // adapter funding: only on a market with a cap (fundingCfg), clamped to the cap rate and to the remaining budget; sign = direction
  assert.equal(s({ feedPrice: M + 500_000_000n, fundBps: 50n }).fundE6, 0n, "no cap, no funding"); const f = s({ feedPrice: M + 500_000_000n, fundBps: 50n, fundingCfg: 1000n << 32n });
  assert.equal(f.fundSign, 1); assert.equal(f.fundE6, 833_333n, "capped by the cap rate: mark x 1000 bps x 10 slots / 72000"); assert.equal(s({ feedPrice: M + 599_999_999n, fundBps: 50n, fundingCfg: 1000n << 32n }).fundE6, 1n, "capped by maxAllowed - step");
  assert.equal(s({ feedPrice: M - 1n, fundBps: 5n, fundingCfg: 1000n << 32n }).fundSign, 0);
  // property (Formal Proof #1): |newP - oldP| + fundE6 <= floor(oldP * effMaxMove / 10000)
  let x = 123456789n;
  const rnd = (n: bigint) => { x = (x * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n); return x % n; };
  for (let i = 0; i < 2000; i++) {
    const mark = 1n + rnd(10n ** 12n), feedPrice = 1n + rnd(10n ** 12n), maxMoveBps = rnd(2501n), fundBps = rnd(200n), half = rnd(2n) === 0n;
    const r = adapterCrankStep({ mark, feedPrice, maxMoveBps, landingSlot: half ? 101n : 150n, lastOracleSlot: 100n, isEmpty: false, fundBps, fundingCfg: (1n + rnd(1000n)) << 32n });
    const eff = half && maxMoveBps > 1n ? maxMoveBps >> 1n : maxMoveBps, diff = r.price > mark ? r.price - mark : mark - r.price;
    assert.ok(diff + r.fundE6 <= (mark * eff) / 10_000n && r.price >= 1n);
    const dist = (a: bigint) => (a > feedPrice ? a - feedPrice : feedPrice - a);
    assert.ok(dist(r.price) <= dist(mark), "never moves away from the feed");
  }
});

test("pythCrossCheck: 50 bps agreement with the exchanges, freshness and the adapter's confidence bound", () => {
  const now = 1_800_000_000_000, base = { priceE6: 60_000_000_000n, confE6: 30_000_000n, publishTime: 1_800_000_000n - 2n, nowMs: now, exchanges: { coinbase: 60_010, kraken: 59_990 } as Record<string, number | null> };
  const ok = pythCrossCheck(base);
  assert.ok(ok.ok && ok.used.length === 2 && Math.abs(ok.maxDevBps - 1.667) < 0.01);
  assert.ok(pythCrossCheck({ ...base, exchanges: { coinbase: 60_000 / 1.005, kraken: 60_000 } }).ok, "exactly 50 bps is accepted");
  const dis = pythCrossCheck({ ...base, exchanges: { coinbase: 60_010, kraken: 59_690 } });
  assert.ok(!dis.ok && /DISAGREE by 51\.9 bps > 50/.test(dis.reason), dis.reason);
  assert.ok(pythCrossCheck({ ...base, exchanges: { coinbase: null, kraken: 59_990 } }).ok, "one exchange is enough by default");
  assert.ok(!pythCrossCheck({ ...base, exchanges: { coinbase: null, kraken: 59_990 }, minExchanges: 2 }).ok);
  assert.ok(!pythCrossCheck({ ...base, exchanges: { coinbase: null, kraken: null } }).ok, "no independent reading: refuse");
  assert.ok(/16s old/.test(pythCrossCheck({ ...base, publishTime: 1_800_000_000n - 16n }).reason));
  assert.ok(/in the future/.test(pythCrossCheck({ ...base, publishTime: 1_800_000_000n + 31n }).reason));
  assert.ok(pythCrossCheck({ ...base, maxConfBps: 5n }).ok, "conf 5.0 bps == bound");
  assert.ok(/confidence 5\.0 bps > adapter bound 4 bps/.test(pythCrossCheck({ ...base, maxConfBps: 4n }).reason));
  assert.ok(!pythCrossCheck({ ...base, priceE6: null }).ok);
});

test("pythCheckedSource: the reading IS the Pyth price; a disagreement / Hermes outage yields no reading and a loud log; secrets masked", async () => {
  const w = { cb: 59_200 as number | null, kr: 59_215 as number | null, fail: false, now: Number(btcU.publishTime) * 1000 + 1_500 };
  const ex = (n: "cb" | "kr", name: string): SpotSource => ({ name, read: async (t) => (w[n] === null ? null : { price: w[n] as number, tsMs: t, fetchedMs: t }) });
  const lines: string[] = [];
  const src = pythCheckedSource({ feedId: BTC, exchanges: [ex("cb", "coinbase"), ex("kr", "kraken")], maxConfBps: 50n, minFetchMs: 0, log: (l) => lines.push(l),
    fetchLatest: async () => { if (w.fail) throw new Error("fetch failed Authorization: Bearer SECRETPYTHKEY123 https://x/?api-key=HELIUSKEY"); return { binary: BIN, update: upd, fetchedMs: w.now }; } });
  const r = await src.read(w.now);
  assert.equal(r!.price, Number(btcU.priceE6) / 1e6); assert.equal(r!.tsMs, Number(btcU.publishTime) * 1000);
  assert.ok(src.latest()!.update === upd && src.latest()!.priceE6 === btcU.priceE6 && src.latest()!.check.used.length === 2);
  w.kr = 59_900;                                                       // Kraken 116 bps away
  assert.equal(await src.read(w.now + 100), null); assert.equal(src.latest(), null);
  assert.ok(lines.some((l) => /ALARM PYTH CROSS-CHECK FAILED: .*kraken 59900 DISAGREE by .* bps > 50 -> REFUSING to post or crank/.test(l)), lines.join("\n"));
  assert.equal(await src.read(w.now + 200), null);
  assert.equal(lines.filter((l) => /ALARM/.test(l)).length, 1, "the same alarm is not repeated every poll");
  w.kr = 59_215;
  assert.ok((await src.read(w.now + 300)) !== null); assert.ok(lines.some((l) => /pyth source OK again/.test(l)));
  w.fail = true;
  assert.equal(await src.read(w.now + 400), null); assert.equal(src.latest(), null);
  assert.ok(lines.some((l) => l.includes("Bearer ***") && l.includes("api-key=***")) && !lines.some((l) => /SECRETPYTHKEY123|HELIUSKEY/.test(l)), "keys must be masked");
  assert.equal(src.stats.hermesErrors, 1); assert.equal(src.stats.rejected, 2);
  assert.equal(maskPythSecrets("Authorization: Bearer abc.DEF-123_x/y+z= tail"), "Authorization: Bearer *** tail");
  assert.equal(maskSecrets("Bearer tok123 https://r/?api-key=k1"), "Bearer *** https://r/?api-key=***");
});

// ================================================================ pusher + keeper against a fake RPC (dry mode: nothing is sent)
function fakeMarket(o: { mark: bigint; lastOracleSlot: bigint; oracleAuth: PublicKey; oi?: bigint }): Buffer {
  const b = Buffer.alloc(MARKET_SIZE);
  b.writeUInt32LE(MAGIC.MARKET, 0);
  o.oracleAuth.toBuffer().copy(b, MktOff.oracleAuth);
  b.writeBigUInt64LE(o.mark, MktOff.markPrice); b.writeBigUInt64LE(o.lastOracleSlot, MktOff.lastOracleSlot);
  b.writeBigUInt64LE(9_000n, MktOff.maxStaleness); b.writeBigUInt64LE(100n, MktOff.maxMoveBps);
  b.writeBigUInt64LE(o.oi ?? 3_000n, MktOff.oiLong); b.writeBigUInt64LE(o.oi ?? 3_000n, MktOff.oiShort);
  return b;
}
function fakeCfg(adapter: PublicKey, cfgKey: PublicKey, market: PublicKey, perc: PublicKey, o: { feedId?: string; feed?: PublicKey; feedType?: number } = {}): Buffer {
  // exactly what InitAdapter writes for adapterInit(...) below
  const ix = adapterInit(adapter, { cfg: cfgKey, payer: PublicKey.default, percolator: perc, market, feed: o.feed ?? derivePythPriceFeedAccount(7, BTC), feedType: o.feedType ?? FEED_TYPE.PYTH_V2,
    maxFeedAge: 60n, maxConfBps: 50n, fundingBpsPerStep: 0n, feedId: Buffer.from(o.feedId ?? BTC, "hex") });
  const b = Buffer.alloc(ADAPTER_CFG_SIZE), A = AdapterOff;
  b.writeUInt32LE(MAGIC.ADAPTER, A.magic); b[A.pdaBump] = ix.data[1]; b[A.feedType] = ix.data[2]; b[A.flags] = 2;
  perc.toBuffer().copy(b, A.percProg); market.toBuffer().copy(b, A.market); ix.keys[4].pubkey.toBuffer().copy(b, A.feedAccount);
  b.writeBigUInt64LE(60n, A.maxFeedAge); b.writeBigUInt64LE(50n, A.maxConfBps); PYTH_RECEIVER_PROGRAM_ID.toBuffer().copy(b, A.feedOwner); ix.data.subarray(28, 60).copy(b, A.feedId);
  return b;
}

test("PythAdapterPusher (dry): validates the cfg, predicts the crank, reuses a fresh on-chain feed, refuses without a checked update", async () => {
  const adapter = Keypair.generate().publicKey, cfgKey = Keypair.generate().publicKey, market = Keypair.generate().publicKey, perc = Keypair.generate().publicKey;
  const nowMs = Number(btcU.publishTime) * 1000 + 2_000;
  const w = { cfg: fakeCfg(adapter, cfgKey, market, perc), feed: null as Buffer | null, reading: true };
  const conn = {
    getAccountInfo: async () => ({ owner: adapter, data: w.cfg }),
    getMultipleAccountsInfo: async () => [w.feed ? { data: w.feed, owner: PYTH_RECEIVER_PROGRAM_ID } : null],
  } as unknown as Connection;
  const reading = { update: upd, feed: btcU, priceE6: btcU.priceE6!, confE6: btcU.confE6!, fetchedMs: nowMs, check: { ok: true, reason: "", maxDevBps: 1, used: ["coinbase"] } };
  const mk = (o: Partial<{ adapterCfg: PublicKey }> = {}) => new PythAdapterPusher({ conn, payer: null, adapterProgram: adapter, adapterCfg: o.adapterCfg ?? cfgKey, percolator: perc, market, feedId: BTC,
    source: { latest: () => (w.reading ? reading : null) }, now: () => nowMs });
  const p = mk();
  assert.ok(p.authority.equals(deriveOracleAuth(adapter, cfgKey)[0]) && p.feedAccount.equals(derivePythPriceFeedAccount(7, BTC)));
  const c = await p.init();
  assert.equal(c.maxFeedAge, 60n);
  const { parseMarket } = await import("../../src/lean/parsers.js");
  const m = parseMarket(fakeMarket({ mark: btcU.priceE6! - 59_000_000n, lastOracleSlot: 100n, oracleAuth: p.authority }));
  // no on-chain feed yet: post + crank, mark lands exactly on the Pyth price (gap ~10 bps < 100)
  let r = await p.push({ m, slot: 200n, dry: true });
  assert.deepEqual([r.posted, r.price, r.capped, r.dry, r.sig], [true, btcU.priceE6, false, true, null]);
  // far mark: clamped, capped -> the keeper cranks again
  const far = parseMarket(fakeMarket({ mark: (btcU.priceE6! * 97n) / 100n, lastOracleSlot: 100n, oracleAuth: p.authority }));
  r = await p.push({ m: far, slot: 200n, dry: true });
  assert.equal(r.price, far.markPrice + (far.markPrice * 100n) / 10_000n); assert.equal(r.capped, true);
  // the on-chain account already holds this very update (publish_time not older): crank only
  const onchain = Buffer.from(FULL); onchain.writeBigInt64LE(btcU.price, 73); onchain.writeBigUInt64LE(btcU.conf, 81); onchain.writeBigInt64LE(btcU.publishTime, 93); onchain.writeBigUInt64LE(150n, 125);
  w.feed = onchain;
  r = await p.push({ m, slot: 200n, dry: true });
  assert.deepEqual([r.posted, r.price], [false, btcU.priceE6]);
  // an OLD on-chain update (stale for the adapter): post again
  const old = Buffer.from(onchain); old.writeBigInt64LE(btcU.publishTime - 100n, 93); w.feed = old;
  assert.equal((await p.push({ m, slot: 200n, dry: true })).posted, true);
  // no cross-checked update -> refuse (the keeper must never crank blind)
  w.reading = false;
  await assert.rejects(p.push({ m, slot: 200n, dry: true }), /REFUSING to push: no cross-checked Pyth update/);
  // #147: a LIVENESS HOLD posts nothing, so it works without any Hermes update, but only on a usable on-chain price near the target
  w.feed = onchain;
  const hold = { price: btcU.priceE6!, tolBps: 100n };
  r = await p.push({ m, slot: 200n, dry: true, hold });
  assert.deepEqual([r.posted, r.price, r.feedPrice], [false, btcU.priceE6, btcU.priceE6]);
  await assert.rejects(p.push({ m, slot: 200n, dry: true, hold: { price: (btcU.priceE6! * 11n) / 10n, tolBps: 100n } }), /REFUSING the liveness hold: .* more than 100 bps/);
  w.feed = old;
  await assert.rejects(p.push({ m, slot: 200n, dry: true, hold }), /REFUSING the liveness hold: .* not usable/);
  w.reading = true;
  await assert.rejects(new PythAdapterPusher({ conn, payer: null, adapterProgram: adapter, adapterCfg: cfgKey, percolator: perc, market, feedId: BTC, source: { latest: () => ({ ...reading, fetchedMs: nowMs - 9_000 }) }, now: () => nowMs }).push({ m, slot: 200n, dry: true }), /9000 ms old/);
  // a cfg pinned to the wrong feed id / another market / not PythV2 is rejected at init
  w.cfg = fakeCfg(adapter, cfgKey, market, perc, { feedId: ETH });
  await assert.rejects(mk().init(), /feed id is not pinned to our feed/);
  w.cfg = fakeCfg(adapter, cfgKey, Keypair.generate().publicKey, perc);
  await assert.rejects(mk().init(), /bound to another market/);
  w.cfg = fakeCfg(adapter, cfgKey, market, perc, { feedType: 0 });
  await assert.rejects(mk().init(), /not PythV2/);
});

test("QuoteKeeper with the adapter hook: follows the on-chain oracleAuth (operator key <-> adapter PDA) without a restart", async () => {
  const oracle = Keypair.generate(), pda = Keypair.generate().publicKey;
  const T0 = 1_800_000_000_000;
  const w = { slot: 10_000, now: T0, mark: 60_000_000_000n, lastOracleSlot: 9_990n, oracleAuth: oracle.publicKey, px: 60_000 as number | null };
  const lines: string[] = [], hookCalls: { dry: boolean; extra: number }[] = [];
  const conn = { getAccountInfoAndContext: async () => ({ context: { slot: w.slot }, value: { data: fakeMarket(w) } }) } as unknown as Connection;
  const src: SpotSource = { name: "pyth", read: async (now) => (w.px === null ? null : { price: w.px, tsMs: now, fetchedMs: now }) };
  const k = new QuoteKeeper({ conn, programId: PublicKey.default, market: PublicKey.default, oracle, funder: null, sources: [src], now: () => w.now, log: (l) => lines.push(l),
    extraInstructions: () => [SystemProgram.transfer({ fromPubkey: oracle.publicKey, toPubkey: pda, lamports: 1 })],
    adapter: { authority: pda, push: async (a) => {
      hookCalls.push({ dry: !!a.dry, extra: a.extra?.(1n).length ?? 0 });
      if (w.px === null) throw new Error("REFUSING to push: no cross-checked Pyth update");
      const feedPrice = BigInt(Math.round(w.px * 1e6));
      const s = adapterCrankStep({ mark: a.m.markPrice, feedPrice, maxMoveBps: a.m.maxMoveBps, landingSlot: a.slot + 2n, lastOracleSlot: a.m.lastOracleSlot, isEmpty: false });
      return { sig: null, slot: null, price: s.price, capped: s.price !== feedPrice, posted: true, txs: 0 };
    } },
    config: { live: false, minIntervalMs: 0, guard: { singleSourceMaxGapBps: 1_500 } } });
  const step = async (slots = 5) => { w.slot += slots; w.now += slots * 400; return k.tick(); };
  // operator key is the authority: legacy path (ramp-free step), hook untouched
  w.px = 60_150;
  let r = await step();
  assert.equal(r.kind, "push"); assert.equal(r.event!.price, 60_150_000_000n); assert.equal(hookCalls.length, 0);
  assert.ok(lines.some((l) => /not the adapter PDA\): pushes are operator UpdateOracle/.test(l)));
  // rotation: oracleAuth becomes the PDA -> the same trigger now goes through the hook; price = the adapter's own step
  w.oracleAuth = pda; w.mark = 60_150_000_000n; w.lastOracleSlot = BigInt(w.slot); w.px = 60_300;
  r = await step();
  assert.equal(r.kind, "push"); assert.equal(r.reason, "gap-urgent"); assert.equal(r.event!.price, 60_300_000_000n); assert.deepEqual(hookCalls, [{ dry: true, extra: 1 }]);
  assert.ok(lines.some((l) => /oracle authority is the adapter PDA .*: pushes are \[post Pyth update, adapter Crank\]/.test(l)));
  assert.ok(lines.some((l) => /via adapter: posted Pyth update \+ crank/.test(l)));
  // a 3% jump: the adapter takes the FULL 100 bps step (ramp), capped -> re-evaluate soon
  w.mark = 60_300_000_000n; w.lastOracleSlot = BigInt(w.slot); w.px = 60_300 * 1.004;
  await step(); await step();                                             // (jump confirmation by the guard)
  w.mark = 58_500_000_000n; w.lastOracleSlot = BigInt(w.slot);
  r = await step();
  assert.equal(r.kind, "push"); assert.equal(r.event!.price, 58_500_000_000n + 585_000_000n); assert.equal(r.soon, true); assert.equal(r.event!.stampsRamp, true);
  // Pyth unusable: no spot -> nothing; when liveness comes due the hook refuses and the keeper logs an ERROR (rate limited)
  w.px = null; w.mark = BigInt(Math.round(60_300 * 1.004 * 1e6)); w.lastOracleSlot = BigInt(w.slot);       // mark at the last good spot: the guard offers a liveness hold
  const calls0 = hookCalls.length;
  assert.equal((await step()).kind, "skip");
  w.lastOracleSlot = BigInt(w.slot) - 3_700n;                              // liveness comes due while the last good spot is still a valid hold
  r = await step();
  assert.equal(r.kind, "error"); assert.equal(r.reason, "send-failed"); assert.equal(hookCalls.length, calls0 + 1);
  await step(); await step();
  assert.equal(lines.filter((l) => /ERROR pyth push \(liveness-hold\) failed: REFUSING/.test(l)).length, 1);
  // rollback: oracleAuth is the operator key again -> legacy path resumes by itself
  w.oracleAuth = oracle.publicKey; w.px = 59_200; w.lastOracleSlot = BigInt(w.slot);
  await step(); const n = hookCalls.length;
  r = await step();
  assert.ok(lines.filter((l) => /pushes are operator UpdateOracle/.test(l)).length === 2 && hookCalls.length === n);
  // an unrelated authority is still an error
  w.oracleAuth = Keypair.generate().publicKey;
  assert.equal((await step()).reason, "wrong-oracle-key");
});

// ---------------------------------------------------------------- scratch-account pre-funding (liveness DoS)
// The scratch address = createWithSeed(payer, seed, wormhole) is public: anyone can send lamports to it. createAccountWithSeed
// then fails ("already in use") and close_encoded_vaa cannot close a System-owned account, so every post would fail forever.
const CLOSE_DISC = "30ddaec6e7079826", INIT_DISC = "d1c1ad195bcab5da";
const sysType = (ix: TransactionInstruction) => (ix.programId.equals(SystemProgram.programId) ? SystemInstruction.decodeInstructionType(ix) : null);
const isClose = (ix: TransactionInstruction) => ix.programId.equals(PYTH_WORMHOLE_PROGRAM_ID) && ix.data.toString("hex") === CLOSE_DISC;
const isInit = (ix: TransactionInstruction) => ix.programId.equals(PYTH_WORMHOLE_PROGRAM_ID) && ix.data.toString("hex") === INIT_DISC;

test("classifyPythScratch: empty / Wormhole-owned (stranded) / System-owned without data (pre-funded) / anything else (foreign)", () => {
  const other = Keypair.generate().publicKey;
  assert.deepEqual(classifyPythScratch(null), { kind: "empty" });
  assert.deepEqual(classifyPythScratch(undefined), { kind: "empty" });
  assert.deepEqual(classifyPythScratch({ owner: PYTH_WORMHOLE_PROGRAM_ID, lamports: 3_000_000, data: Buffer.alloc(338) }), { kind: "stranded" });
  assert.deepEqual(classifyPythScratch({ owner: SystemProgram.programId, lamports: 1, data: Buffer.alloc(0) }), { kind: "prefunded", lamports: 1 });
  assert.deepEqual(classifyPythScratch({ owner: SystemProgram.programId, lamports: 5, data: Buffer.alloc(80) }), { kind: "foreign", owner: SystemProgram.programId, dataLen: 80 });
  assert.deepEqual(classifyPythScratch({ owner: other, lamports: 5, data: Buffer.alloc(0) }), { kind: "foreign", owner: other, dataLen: 0 });
});

test("planPythPost on a pre-funded scratch address: [top-up transfer] + AllocateWithSeed(owner = wormhole), no create, no close; other states unchanged", async () => {
  const payer = Keypair.generate().publicKey, RENT = 2_367_280, space = ENCODED_VAA_HEADER + upd.vaa.length;
  const enc = await encodedVaaAddress(payer, "pv-test");
  const plan = (scratchState?: PythScratchState, closeFirst?: boolean) => planPythPost({ payer, update: upd, feeds: [BTC], seed: "pv-test", rentLamports: RENT, scratchState, closeFirst });
  // under-funded: transfer exactly the missing lamports, then allocate + assign
  const p1 = await plan({ kind: "prefunded", lamports: 890_880 });
  assert.deepEqual(p1.open.map(sysType).slice(0, 2), ["Transfer", "AllocateWithSeed"]);
  assert.ok(isInit(p1.open[2]), "init_encoded_vaa directly after the allocate");
  assert.ok(!p1.open.some(isClose) && !p1.open.some((ix) => sysType(ix) === "CreateWithSeed"));
  const t = SystemInstruction.decodeTransfer(p1.open[0]);
  assert.ok(t.fromPubkey.equals(payer) && t.toPubkey.equals(enc)); assert.equal(t.lamports, BigInt(RENT - 890_880));
  const al = SystemInstruction.decodeAllocateWithSeed(p1.open[1]);
  assert.ok(al.accountPubkey.equals(enc) && al.basePubkey.equals(payer) && al.programId.equals(PYTH_WORMHOLE_PROGRAM_ID));
  assert.equal(al.seed, "pv-test"); assert.equal(al.space, space);
  assert.deepEqual(p1.open[1].keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), [[enc.toBase58(), false, true], [payer.toBase58(), true, false]]);
  // the account the allocate makes is the one createAccountWithSeed would have made
  const c0 = SystemInstruction.decodeCreateWithSeed((await plan()).open[0]);
  assert.ok(c0.newAccountPubkey.equals(al.accountPubkey) && c0.programId.equals(al.programId) && c0.basePubkey.equals(al.basePubkey)); assert.equal(c0.space, al.space); assert.equal(c0.seed, al.seed);
  // 1 lamport short -> transfer 1; exactly rent / more than rent -> NO transfer
  assert.equal(SystemInstruction.decodeTransfer((await plan({ kind: "prefunded", lamports: RENT - 1 })).open[0]).lamports, 1n);
  for (const lamports of [RENT, RENT + 1, 10 * RENT]) {
    const p = await plan({ kind: "prefunded", lamports });
    assert.deepEqual(p.open.map(sysType).filter(Boolean), ["AllocateWithSeed"], `${lamports} lamports: allocate only`);
    assert.ok(isInit(p.open[1]) && !p.open.some(isClose));
  }
  // the rest of the plan is identical to the normal one
  const p0 = await plan();
  assert.deepEqual(p1.open.slice(2).map((ix) => ix.data.toString("hex")), p0.open.slice(1).map((ix) => ix.data.toString("hex")));
  assert.deepEqual(p1.verifyAndUpdate.map((ix) => ix.data.toString("hex")), p0.verifyAndUpdate.map((ix) => ix.data.toString("hex")));
  assert.equal(p1.close.data.toString("hex"), CLOSE_DISC);
  // empty (explicit or default): createAccountWithSeed first, exactly as before
  for (const p of [p0, await plan({ kind: "empty" })]) {
    assert.equal(sysType(p.open[0]), "CreateWithSeed"); assert.ok(isInit(p.open[1]) && !p.open.some(isClose));
    assert.equal(SystemInstruction.decodeCreateWithSeed(p.open[0]).lamports, RENT);
  }
  // stranded (Wormhole-owned; `closeFirst: true` is the old spelling): close, then create
  for (const p of [await plan({ kind: "stranded" }), await plan(undefined, true)]) {
    assert.ok(isClose(p.open[0])); assert.equal(sysType(p.open[1]), "CreateWithSeed"); assert.ok(isInit(p.open[2]));
    assert.ok(!p.open.some((ix) => ix !== p.open[1] && sysType(ix) !== null));
  }
  // anything else is never touched
  await assert.rejects(plan({ kind: "foreign", owner: Keypair.generate().publicKey, dataLen: 9 }), /REFUSING to use the scratch account/);
});

test("pre-funded packing: every transaction fits, the allocate shares a transaction with init_encoded_vaa (fixture VAA and a 13-signature mainnet-sized VAA)", async () => {
  const payer = Keypair.generate().publicKey, adapter = Keypair.generate().publicKey, cfg = Keypair.generate().publicKey, market = Keypair.generate().publicKey, perc = Keypair.generate().publicKey;
  const crank = adapterCrank(adapter, { cfg, market, feed: derivePythPriceFeedAccount(7, BTC), percolator: perc });
  const extra = new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [{ pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true }, { pubkey: payer, isSigner: true, isWritable: false }], data: Buffer.alloc(34) });
  const big = { ...upd, vaa: Buffer.concat([upd.vaa, Buffer.alloc(13 * 66 + 6 + 96 - upd.vaa.length)]), numSignatures: 13 };   // 13 guardian signatures
  const seed = `pv-${BTC.slice(0, 12)}`;
  for (const u of [upd, big]) for (const tail of [[crank], [crank, extra]]) {
    const base = await pythPostGroups({ payer, update: u, feeds: [BTC], seed, tail });
    for (const scratchState of [{ kind: "prefunded", lamports: 1 }, { kind: "prefunded", lamports: 1e10 }, { kind: "stranded" }] as PythScratchState[]) {
      const g = await pythPostGroups({ payer, update: u, feeds: [BTC], seed, tail, scratchState });
      const what = `${scratchState.kind} / VAA ${u.vaa.length} B / tail ${tail.length}`;
      for (const grp of g.groups) assert.ok(legacyTxSize(payer, grp) <= 1232, `${what}: tx size ${legacyTxSize(payer, grp)}`);
      const maker = g.groups.findIndex((grp) => grp.some((ix) => sysType(ix) === "AllocateWithSeed" || sysType(ix) === "CreateWithSeed"));
      assert.ok(maker >= 0 && g.groups[maker].some(isInit), `${what}: the account is created and initialized in ONE transaction`);
      assert.equal(g.groups.at(-1)!.at(-1), tail.at(-1), `${what}: the tail stays last`);
      assert.equal(g.groups.length, base.groups.length, `${what}: no extra transaction (${g.groups.length} vs ${base.groups.length})`);
      assert.equal(g.groups.flat().filter(isClose).length, scratchState.kind === "stranded" ? 2 : 1, what);
    }
  }
});

test("PythAdapterPusher (live, mocked RPC): a pre-funded scratch address is taken over, a stranded one closed first, sweep() never closes a System-owned account", async () => {
  const adapter = Keypair.generate().publicKey, cfgKey = Keypair.generate().publicKey, market = Keypair.generate().publicKey, perc = Keypair.generate().publicKey, payer = Keypair.generate();
  const nowMs0 = Number(btcU.publishTime) * 1000 + 2_000, RENT = 3_243_360;
  let t = nowMs0;
  type Info = { owner: PublicKey; lamports: number; data: Buffer } | null;
  const w = { feed: null as Buffer | null, scratch: null as Info, sent: [] as Transaction[], logs: [] as string[] };
  const scratch = await encodedVaaAddress(payer.publicKey, `pv-${BTC.slice(0, 12)}`);
  const conn = {
    getAccountInfo: async (k: PublicKey) => (k.equals(cfgKey) ? { owner: adapter, data: fakeCfg(adapter, cfgKey, market, perc) } : k.equals(scratch) ? w.scratch : null),
    getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map((k) => (k.equals(scratch) ? w.scratch : w.feed ? { data: w.feed, owner: PYTH_RECEIVER_PROGRAM_ID, lamports: 1 } : null)),
    getMinimumBalanceForRentExemption: async () => RENT,
    getLatestBlockhashAndContext: async () => ({ context: { slot: 200 }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 } }),
    simulateTransaction: async () => ({ context: { slot: 201 }, value: { err: null, logs: [] } }),
    sendRawTransaction: async (raw: Buffer) => { w.sent.push(Transaction.from(raw)); return `sig${w.sent.length}`.padEnd(20, "x"); },
    getSignatureStatuses: async () => ({ value: [{ err: null, confirmationStatus: "confirmed", slot: 201 }] }),
  } as unknown as Connection;
  const reading = () => ({ update: upd, feed: btcU, priceE6: btcU.priceE6!, confE6: btcU.confE6!, fetchedMs: t, check: { ok: true, reason: "", maxDevBps: 1, used: ["coinbase"] } });
  const p = new PythAdapterPusher({ conn, payer, adapterProgram: adapter, adapterCfg: cfgKey, percolator: perc, market, feedId: BTC, source: { latest: reading }, now: () => t, log: (l) => w.logs.push(l) });
  const { parseMarket } = await import("../../src/lean/parsers.js");
  const m = parseMarket(fakeMarket({ mark: btcU.priceE6! - 59_000_000n, lastOracleSlot: 100n, oracleAuth: p.authority }));
  const push = async () => { w.sent = []; w.logs = []; t = nowMs0; const r = await p.push({ m, slot: 200n }); return { r, ixs: w.sent.flatMap((tx) => tx.instructions) }; };
  const sys = (ixs: TransactionInstruction[]) => ixs.map(sysType).filter(Boolean);
  const closes = (ixs: TransactionInstruction[]) => ixs.filter(isClose).length;

  // (1) empty: unchanged (create with seed, one close at the end)
  let { r, ixs } = await push();
  assert.deepEqual([r.posted, r.txs, r.dry], [true, 2, false]);
  assert.deepEqual(sys(ixs), ["CreateWithSeed"]); assert.equal(closes(ixs), 1);
  assert.equal(SystemInstruction.decodeCreateWithSeed(ixs.find((ix) => sysType(ix) === "CreateWithSeed")!).lamports, RENT);

  // (2) pre-funded with less than the rent: transfer the difference + AllocateWithSeed, NO create, NO close-first
  w.scratch = { owner: SystemProgram.programId, lamports: 890_880, data: Buffer.alloc(0) };
  ({ r, ixs } = await push());
  assert.deepEqual([r.posted, r.txs], [true, 2]);
  assert.deepEqual(sys(ixs), ["Transfer", "AllocateWithSeed"]);
  const tr = SystemInstruction.decodeTransfer(ixs.find((ix) => sysType(ix) === "Transfer")!);
  assert.ok(tr.fromPubkey.equals(payer.publicKey) && tr.toPubkey.equals(scratch)); assert.equal(tr.lamports, BigInt(RENT - 890_880));
  const al = SystemInstruction.decodeAllocateWithSeed(ixs.find((ix) => sysType(ix) === "AllocateWithSeed")!);
  assert.ok(al.accountPubkey.equals(scratch) && al.basePubkey.equals(payer.publicKey) && al.programId.equals(PYTH_WORMHOLE_PROGRAM_ID));
  assert.equal(al.space, ENCODED_VAA_HEADER + upd.vaa.length); assert.equal(al.seed, `pv-${BTC.slice(0, 12)}`);
  assert.equal(closes(ixs), 1, "only the normal close at the end");
  const first = w.sent[0].instructions.filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId));
  assert.deepEqual(first.slice(0, 2).map(sysType), ["Transfer", "AllocateWithSeed"]); assert.ok(isInit(first[2]), "allocate and init in the same transaction");
  assert.ok(!w.sent[0].instructions.some(isClose), "nothing is closed before the allocate");
  assert.ok(w.sent.every((tx) => tx.signatures.length === 1 && tx.signatures[0].publicKey.equals(payer.publicKey)), "the payer is the only signer");
  assert.equal(p.stats.prefundedAdopted, 1); assert.equal(p.stats.strandedClosed, 0);
  assert.ok(w.logs.some((l) => /pre-funded by a third party/.test(l)) && !w.logs.some((l) => /closing the stranded/.test(l)));

  // (3) pre-funded with at least the rent: allocate only
  for (const lamports of [RENT, 5 * RENT]) {
    w.scratch = { owner: SystemProgram.programId, lamports, data: Buffer.alloc(0) };
    ({ r, ixs } = await push());
    assert.deepEqual(sys(ixs), ["AllocateWithSeed"]); assert.equal(closes(ixs), 1); assert.equal(r.txs, 2);
  }

  // (4) Wormhole-owned = genuinely stranded: close first, then create (unchanged)
  w.scratch = { owner: PYTH_WORMHOLE_PROGRAM_ID, lamports: RENT, data: Buffer.alloc(ENCODED_VAA_HEADER + upd.vaa.length) };
  ({ r, ixs } = await push());
  assert.deepEqual(sys(ixs), ["CreateWithSeed"]); assert.equal(closes(ixs), 2);
  const f4 = w.sent[0].instructions.filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId));
  assert.ok(isClose(f4[0])); assert.equal(sysType(f4[1]), "CreateWithSeed");
  assert.equal(p.stats.strandedClosed, 1); assert.ok(w.logs.some((l) => /closing the stranded/.test(l)));

  // (5) anything else: the post is refused with a clear error and nothing is sent
  w.scratch = { owner: SystemProgram.programId, lamports: RENT, data: Buffer.alloc(80) };
  w.sent = [];
  await assert.rejects(p.push({ m, slot: 200n }), /REFUSING to post: the encoded-VAA scratch account .* is owned by 1{32} with 80 bytes/);
  assert.equal(w.sent.length, 0);

  // (6) crank-only push (the on-chain feed already holds this update): a pre-funded address is left alone, a stranded one closed
  const onchain = Buffer.from(FULL); onchain.writeBigInt64LE(btcU.price, 73); onchain.writeBigUInt64LE(btcU.conf, 81); onchain.writeBigInt64LE(btcU.publishTime, 93); onchain.writeBigUInt64LE(150n, 125);
  w.feed = onchain;
  w.scratch = { owner: SystemProgram.programId, lamports: 890_880, data: Buffer.alloc(0) };
  ({ r, ixs } = await push());
  assert.deepEqual([r.posted, r.txs], [false, 1]); assert.deepEqual(sys(ixs), []); assert.equal(closes(ixs), 0);
  assert.equal(p.stats.prefundedAdopted, 3, "not counted when nothing was taken over");
  w.scratch = { owner: SystemProgram.programId, lamports: RENT, data: Buffer.alloc(80) };
  ({ r, ixs } = await push());
  assert.deepEqual([r.posted, r.txs, closes(ixs)], [false, 1, 0]); assert.ok(w.logs.some((l) => /WARNING .*the next post will be refused/.test(l)));
  w.scratch = { owner: PYTH_WORMHOLE_PROGRAM_ID, lamports: RENT, data: Buffer.alloc(ENCODED_VAA_HEADER + upd.vaa.length) };
  ({ r, ixs } = await push());
  assert.deepEqual([r.posted, r.txs, closes(ixs)], [false, 1, 1]); assert.ok(isClose(ixs.filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId))[0]));

  // (7) sweep(): closes only a Wormhole-owned account; a pre-funded / foreign / missing one sends nothing
  w.sent = [];
  assert.equal(await p.sweep(), true); assert.equal(w.sent.length, 1); assert.equal(closes(w.sent[0].instructions), 1);
  for (const s of [null, { owner: SystemProgram.programId, lamports: 890_880, data: Buffer.alloc(0) }, { owner: SystemProgram.programId, lamports: 5 * RENT, data: Buffer.alloc(0) }, { owner: Keypair.generate().publicKey, lamports: RENT, data: Buffer.alloc(8) }] as Info[]) {
    w.scratch = s; w.sent = []; w.logs = [];
    assert.equal(await p.sweep(), false); assert.equal(w.sent.length, 0);
    if (s) assert.equal(w.logs.length, 1);
  }
  assert.equal(p.stats.failures, 0);
});

test("PythAdapterPusher read-your-writes: tx 2 is preflighted at minContextSlot = tx 1's slot (a node behind is waited out, never simulated on), then sent without preflight; a program error is real and not retried", async () => {
  const adapter = Keypair.generate().publicKey, cfgKey = Keypair.generate().publicKey, market = Keypair.generate().publicKey, perc = Keypair.generate().publicKey, payer = Keypair.generate();
  const nowMs0 = Number(btcU.publishTime) * 1000 + 2_000, RENT = 3_243_360;
  type Info = { owner: PublicKey; lamports: number; data: Buffer } | null;
  const scratch = await encodedVaaAddress(payer.publicKey, `pv-${BTC.slice(0, 12)}`);
  const BEHIND = () => new Error("failed to simulate transaction: Minimum context slot has not been reached");
  const isUpd = (ix: TransactionInstruction) => ix.programId.equals(PYTH_PUSH_ORACLE_PROGRAM_ID);
  const w = {
    scratch: null as Info, slot: 500, bhAhead: 0, logs: [] as string[],
    sent: [] as { raw: Buffer; opts: any }[], sims: [] as { raw: Buffer; cfg: any }[], reads: [] as any[],
    /** what the "RPC pool" answers to the n-th simulation of a transaction that contains update_price_feed (tx 2) */
    sim2: (_n: number): "behind" | "ok" | "rpc-down" | { err: unknown; logs: string[] } => "ok",
    readBehind: 0,
  };
  let n2 = 0;
  const conn = {
    getAccountInfo: async (k: PublicKey) => (k.equals(cfgKey) ? { owner: adapter, data: fakeCfg(adapter, cfgKey, market, perc) } : null),
    getMultipleAccountsInfo: async (ks: PublicKey[], cfg: any) => {
      w.reads.push(cfg);
      if (typeof cfg === "object" && cfg.minContextSlot !== undefined && w.readBehind > 0) { w.readBehind--; throw Object.assign(new Error("Minimum context slot has not been reached"), { code: -32016 }); }
      return ks.map((k) => (k.equals(scratch) ? w.scratch : null));
    },
    getMinimumBalanceForRentExemption: async () => RENT,
    // the node that serves the blockhash is `bhAhead` slots past the last confirmation we saw
    getLatestBlockhashAndContext: async () => ({ context: { slot: w.slot + w.bhAhead }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 } }),
    simulateTransaction: async (vt: VersionedTransaction, cfg: any) => {
      const raw = Buffer.from(vt.serialize()); w.sims.push({ raw, cfg });
      if (Transaction.from(raw).instructions.some(isUpd)) {
        const a = w.sim2(n2++);
        if (a === "behind") throw BEHIND();
        if (a === "rpc-down") throw new Error("simulateTransaction timed out after 4000 ms");
        if (a !== "ok") return { context: { slot: w.slot }, value: a };
      }
      return { context: { slot: w.slot }, value: { err: null, logs: [] } };
    },
    sendRawTransaction: async (raw: Buffer, opts: any) => { w.sent.push({ raw: Buffer.from(raw), opts }); return `sig${w.sent.length}`.padEnd(20, "x"); },
    // every transaction is confirmed 3 slots after the previous one
    getSignatureStatuses: async () => ({ value: [{ err: null, confirmationStatus: "confirmed", slot: (w.slot += 3) }] }),
  } as unknown as Connection;
  const reading = () => ({ update: upd, feed: btcU, priceE6: btcU.priceE6!, confE6: btcU.confE6!, fetchedMs: nowMs0, check: { ok: true, reason: "", maxDevBps: 1, used: ["coinbase"] } });
  const mk = (o: { preflightWaitMs?: number; fullLogs?: boolean } = {}) => new PythAdapterPusher({ conn, payer, adapterProgram: adapter, adapterCfg: cfgKey, percolator: perc, market, feedId: BTC, source: { latest: reading }, now: () => nowMs0, log: (l) => w.logs.push(l), ...o });
  const { parseMarket } = await import("../../src/lean/parsers.js");
  const reset = () => { w.sent = []; w.sims = []; w.reads = []; w.logs = []; n2 = 0; w.scratch = null; };
  const hasUpd = (raw: Buffer) => Transaction.from(raw).instructions.some(isUpd);

  // (1) the pool is behind tx 1 for two answers: tx 2 is NOT simulated on the old bank (no 6013), the SAME signed
  //     transaction is preflighted again and sent once
  let p = mk();
  const m = parseMarket(fakeMarket({ mark: btcU.priceE6! - 59_000_000n, lastOracleSlot: 100n, oracleAuth: p.authority }));
  reset(); w.sim2 = (n) => (n < 2 ? "behind" : "ok");
  let r = await p.push({ m, slot: 200n });
  assert.deepEqual([r.posted, r.txs, r.signatures], [true, 2, 2]);
  assert.equal(w.sent.length, 2, "each transaction is broadcast once");
  assert.ok(w.sent.every((x) => x.opts.skipPreflight === true && x.opts.maxRetries === 0), "the RPC's own preflight (which ignores our slot) is off");
  assert.ok(!hasUpd(w.sent[0].raw) && hasUpd(w.sent[1].raw));
  assert.equal(w.sims.length, 4, "tx 1 once, tx 2 three times");
  assert.equal(w.sims[0].cfg.minContextSlot, 500, "tx 1: nothing of ours is on chain yet, the floor is the slot of the node that served the blockhash");
  assert.deepEqual(w.sims.slice(1).map((x) => x.cfg.minContextSlot), [503, 503, 503], "tx 2 is simulated on a bank that contains tx 1 (confirmed in slot 503)");
  assert.ok(w.sims.every((x) => x.cfg.commitment === "confirmed" && x.cfg.sigVerify === true));
  assert.ok(w.sims.slice(1).every((x) => x.raw.equals(w.sent[1].raw)), "no re-sign: the simulated transaction is the one that is sent");
  assert.deepEqual([p.stats.behindRetries, p.stats.preflightSkipped, p.stats.failures, p.stats.txs], [2, 0, 0, 2]);
  assert.match(p.costLine(), /RPC behind our last tx: 2 retries \/ 0 sent without preflight/);

  // (2) the NEXT push reads the accounts at minContextSlot = our last transaction (tx 2, slot 506): a node that still
  //     shows the scratch account of the push before is not believed
  reset(); w.sim2 = () => "ok"; w.readBehind = 1;
  r = await p.push({ m, slot: 200n });
  assert.deepEqual(w.reads, [{ commitment: "confirmed", minContextSlot: 506 }, { commitment: "confirmed", minContextSlot: 506 }]);
  assert.deepEqual(w.sims.map((x) => x.cfg.minContextSlot), [506, 509]);
  assert.equal(w.sent.length, 2); assert.equal(p.stats.behindRetries, 3);

  // (2b) the blockhash came from a node AHEAD of our last transaction: its slot is the floor (a node before it does not
  //      know the blockhash and would report BlockhashNotFound for a good transaction)
  reset(); w.bhAhead = 2;
  r = await p.push({ m, slot: 200n });
  assert.deepEqual(w.sims.map((x) => x.cfg.minContextSlot), [514, 517]); assert.equal(w.sent.length, 2);
  w.bhAhead = 0;

  // (3) no node reaches the slot within preflightWaitMs: tx 2 is sent WITHOUT preflight (the leader has tx 1) and the
  //     push succeeds; the read falls back to a plain one
  p = mk({ preflightWaitMs: 240 });
  reset(); w.sim2 = () => "behind";
  r = await p.push({ m, slot: 200n });
  assert.deepEqual([r.posted, r.txs], [true, 2]); assert.equal(w.sent.length, 2); assert.ok(hasUpd(w.sent[1].raw));
  assert.deepEqual([p.stats.behindRetries, p.stats.preflightSkipped, p.stats.failures], [2, 1, 0]);
  assert.ok(w.logs.some((l) => /no RPC node reached slot \d+ .* sending without preflight/.test(l)));
  reset(); w.sim2 = () => "ok"; w.readBehind = 99;
  r = await p.push({ m, slot: 200n });
  assert.equal(w.reads[w.reads.length - 1], "confirmed", "plain read after the wait"); assert.equal(w.reads.length, 4);
  assert.ok(w.logs.some((l) => /reading without minContextSlot/.test(l))); assert.equal(r.txs, 2);
  w.readBehind = 0;

  // (3b) the simulation of tx 2 itself fails in the RPC (timeout): tx 1 is on chain, tx 2 is sent anyway
  p = mk();
  reset(); w.sim2 = () => "rpc-down";
  r = await p.push({ m, slot: 200n });
  assert.deepEqual([r.posted, r.txs, w.sent.length, n2], [true, 2, 2, 1]); assert.ok(hasUpd(w.sent[1].raw));
  assert.deepEqual([p.stats.preflightSkipped, p.stats.failures], [1, 0]);
  assert.ok(w.logs.some((l) => /preflight of a follow-up transaction could not run \(simulateTransaction timed out/.test(l)));

  // (4) a PROGRAM error of the preflight at the right slot is real: thrown at once (no retry), tx 2 not sent, the
  //     complete logs are available (error object, and the log with fullLogs)
  const LOGS = ["Program ComputeBudget111111111111111111111111111111 invoke [1]", "Program ComputeBudget111111111111111111111111111111 success",
    "Program pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT invoke [1]", "Program log: Instruction: UpdatePriceFeed", "Program rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ invoke [2]", "Program log: Instruction: PostUpdate",
    "Program log: AnchorError caused by account: encoded_vaa. Error Code: WrongVaaOwner. Error Number: 6013. Error Message: The posted VAA account has the wrong owner..",
    "Program rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ failed: custom program error: 0x177d", "Program pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT failed: custom program error: 0x177d"];
  for (const fullLogs of [false, true]) {
    p = mk({ fullLogs });
    reset(); w.sim2 = () => ({ err: { InstructionError: [2, { Custom: 6013 }] }, logs: LOGS });
    const e: any = await p.push({ m, slot: 200n }).then(() => null, (x) => x);
    assert.ok(e instanceof PythPreflightError);
    assert.match(e.message, /^Simulation failed: \{"InstructionError":\[2,\{"Custom":6013\}\]\} \(custom program error: 0x177d\); logs: /);
    assert.match(e.message, /Error Code: WrongVaaOwner/); assert.deepEqual(e.logs, LOGS);
    assert.equal(w.sent.length, 1, "tx 1 went out, tx 2 did not"); assert.equal(n2, 1, "not retried");
    assert.deepEqual([p.stats.failures, p.stats.txs, p.stats.behindRetries], [1, 1, 0]);
    assert.equal(w.logs.some((l) => /full simulation logs:\n/.test(l) && l.includes(LOGS[0]) && l.includes(LOGS[8])), fullLogs);
  }
  // the keeper's benign-race patterns still see the code of a failed preflight (126 = oracleSameSlot)
  assert.match(new PythPreflightError({ InstructionError: [4, { Custom: 126 }] }, []).message, /0x7e\b|"Custom":126\b/);
  assert.ok(isMinContextSlotError(BEHIND()) && isMinContextSlotError({ code: -32016 }) && !isMinContextSlotError(new Error("Simulation failed")));
});

test("QuoteKeeper feed-age trigger: a flat market still posts once the price account is FEED_MAX_AGE_S - lead old; budget hard stop; off by default", async () => {
  const oracle = Keypair.generate(), pda = Keypair.generate().publicKey;
  const T0 = 1_800_000_000_000;
  const w = { slot: 10_000, now: T0, mark: 60_000_000_000n, lastOracleSlot: 9_990n, oracleAuth: pda, px: 60_000 as number | null, pub: BigInt(T0 / 1000) as bigint | null, hardStop: false, exhausted: false };
  const lines: string[] = [], calls: { forcePost: boolean }[] = [];
  const conn = { getAccountInfoAndContext: async () => ({ context: { slot: w.slot }, value: { data: fakeMarket(w) } }) } as unknown as Connection;
  const src: SpotSource = { name: "pyth", read: async (now) => (w.px === null ? null : { price: w.px, tsMs: now, fetchedMs: now }) };
  const mk = (config: Record<string, unknown>, withAge = true) => new QuoteKeeper({ conn, programId: PublicKey.default, market: PublicKey.default, oracle, funder: null, sources: [src], now: () => w.now, log: (l) => lines.push(l),
    governor: () => ({ multiplier: 1, exhausted: w.exhausted, hardStop: w.hardStop }),
    adapter: { authority: pda, push: async (a) => {
      calls.push({ forcePost: !!a.forcePost });
      const feedPrice = BigInt(Math.round(w.px! * 1e6));
      const s = adapterCrankStep({ mark: a.m.markPrice, feedPrice, maxMoveBps: a.m.maxMoveBps, landingSlot: a.slot + 2n, lastOracleSlot: a.m.lastOracleSlot, isEmpty: false });
      if (a.forcePost) w.pub = BigInt(Math.floor(w.now / 1000));           // a forced post refreshes the account
      return { sig: null, slot: null, price: s.price, capped: s.price !== feedPrice, posted: !!a.forcePost, txs: 0 };
    }, ...(withAge ? { feedPublishTime: async () => w.pub } : {}) },
    config: { live: false, minIntervalMs: 600_000, thresholdBps: 20, maxPushesPerHour: 1, guard: { singleSourceMaxGapBps: 1_500 }, ...config } });
  const k = mk({ feedMaxAgeS: 30, feedAgeLeadS: 10 });
  const step = async (sec: number, kk = k) => { w.slot += Math.round(sec * 2.5); w.now += sec * 1000; return kk.tick(); };
  // flat market, account 5 s .. 19 s old: nothing
  for (const s of [5, 5, 5, 4]) { const r = await step(s); assert.equal(r.kind, "skip"); assert.equal(r.reason, "within-threshold"); }
  assert.equal(calls.length, 0);
  // 20 s: the age push — a FORCED post although the price has not moved and the gap is 0
  let r = await step(1);
  assert.deepEqual([r.kind, r.reason, calls.length, calls[0].forcePost], ["push", "feed-age", 1, true]);
  // #132.3: health carries the price account's age; inside FEED_MAX_AGE_S it is not degraded
  assert.deepEqual([k.health().code, k.health().feedAgeS, k.health().feedAgeStop], [0, 20, false]);   // as read before the post
  assert.ok(lines.some((l) => /reason feed-age/.test(l)) && lines.some((l) => /via adapter: posted Pyth update \+ crank/.test(l)));
  // it repeats every 20 s and is neither counted by the hourly brake (1 / h here) nor held by the minimum interval (10 min)
  for (let i = 0; i < 5; i++) { for (const s of [10, 9]) assert.equal((await step(s)).kind, "skip"); r = await step(1); assert.equal(r.reason, "feed-age"); }
  assert.equal(calls.length, 6); assert.equal(k.stats.byReason["feed-age"], 6);
  assert.ok((k.stats.maxFeedAgeS ?? 0) >= 20 && (k.stats.maxFeedAgeS ?? 0) < 30, `max age ${k.stats.maxFeedAgeS}`);
  // a gap push that is going out anyway becomes a posting one when the account is due
  w.px = 60_250; await step(21);
  assert.deepEqual([calls.length, calls[6].forcePost], [7, true]);
  w.px = 60_000; w.mark = 60_000_000_000n; w.lastOracleSlot = BigInt(w.slot);
  // move budget exhausted: the age push still goes out (it is reserved like liveness) ...
  w.exhausted = true; w.pub = BigInt(Math.floor(w.now / 1000));
  await step(19); r = await step(2);
  assert.equal(r.reason, "feed-age"); assert.equal(calls.length, 8);
  // ... the EMPTY bucket stops it, with one ALARM; it resumes when the budget is back
  w.hardStop = true;
  await step(25); await step(25);
  assert.equal(calls.length, 8);
  assert.equal(lines.filter((l) => /ALARM BUDGET: the Pyth price account is \d+s old \(limit 30s\) but the spend budget is used up: NOT posting/.test(l)).length, 1);
  // #132.3: the mark is fresh (code would be 0) but the AMM's price account is not being posted: degraded, said once
  assert.deepEqual([k.health().code, k.health().feedAgeStop, (k.health().feedAgeS ?? 0) > 30], [1, true, true]);
  assert.equal(k.health().worst, 1);
  assert.equal(lines.filter((l) => /ALARM the Pyth price account is \d+s old \(FEED_MAX_AGE_S 30\) and the spend budget is used up: health degraded/.test(l)).length, 1);
  w.hardStop = false; w.exhausted = false;
  r = await step(1);
  assert.equal(r.reason, "feed-age"); assert.ok(lines.some((l) => /feed-age pushes resume/.test(l)));
  await step(1);   // the next read sees the posted account
  assert.deepEqual([k.health().code, k.health().feedAgeS], [0, 1]); assert.ok(lines.some((l) => /price account is fresh again/.test(l)));
  // no trusted spot: no push of any kind (the pusher would refuse anyway)
  w.px = null; const n0 = calls.length;
  await step(40); assert.equal(calls.length, n0);
  // #132.3: the account is not even read without a spot — its age is still counted from the last publish time seen
  assert.deepEqual([k.health().code, k.health().feedAgeS, k.health().feedAgeStop], [1, 41, false]);
  w.px = 60_000;
  // default config (feedMaxAgeS 0) and a hook without a price account: the trigger is off
  const n1 = calls.length;
  const off = mk({}); w.pub = BigInt(Math.floor(w.now / 1000)) - 500n;
  assert.equal((await step(5, off)).kind, "skip");
  assert.deepEqual([off.health().code, off.health().feedAgeS], [0, undefined]);   // FEED_MAX_AGE_S=0 (r4 setting): health as before
  const noAcct = mk({ feedMaxAgeS: 30 }, false);
  assert.equal((await step(5, noAcct)).kind, "skip");
  assert.equal(calls.length, n1);
});

test("PythAdapterPusher forcePost: posts although the on-chain price is within reuseBps; never when Hermes has nothing newer; feedPublishTime", async () => {
  const upd = parsePythAccumulatorUpdate(BIN);
  const btcU = upd.updates.find((u) => u.feedId.toString("hex") === BTC)!;
  const adapter = Keypair.generate().publicKey, cfgKey = Keypair.generate().publicKey, market = Keypair.generate().publicKey, perc = Keypair.generate().publicKey;
  const nowMs = Number(btcU.publishTime) * 1000 + 2_000;
  const w = { feed: null as Buffer | null };
  const conn = {
    getAccountInfo: async (k: PublicKey) => (k.equals(cfgKey) ? { owner: adapter, data: fakeCfg(adapter, cfgKey, market, perc) } : w.feed ? { data: w.feed, owner: PYTH_RECEIVER_PROGRAM_ID } : null),
    getMultipleAccountsInfo: async () => [w.feed ? { data: w.feed, owner: PYTH_RECEIVER_PROGRAM_ID } : null],
  } as unknown as Connection;
  const reading = { update: upd, feed: btcU, priceE6: btcU.priceE6!, confE6: btcU.confE6!, fetchedMs: nowMs, check: { ok: true, reason: "", maxDevBps: 1, used: ["coinbase"] } };
  const p = new PythAdapterPusher({ conn, payer: null, adapterProgram: adapter, adapterCfg: cfgKey, percolator: perc, market, feedId: BTC, source: { latest: () => reading }, now: () => nowMs });
  await p.init();
  assert.equal(await p.feedPublishTime(), null);
  const { parseMarket } = await import("../../src/lean/parsers.js");
  const m = parseMarket(fakeMarket({ mark: btcU.priceE6!, lastOracleSlot: 100n, oracleAuth: p.authority }));
  // on-chain: the SAME price, published 25 s earlier (still usable by the adapter): a normal push is crank-only ...
  const onchain = Buffer.from(FULL); onchain.writeBigInt64LE(btcU.price, 73); onchain.writeBigUInt64LE(btcU.conf, 81); onchain.writeBigInt64LE(btcU.publishTime - 25n, 93); onchain.writeBigUInt64LE(150n, 125);
  w.feed = onchain;
  assert.equal(await p.feedPublishTime(), btcU.publishTime - 25n);
  assert.equal((await p.push({ m, slot: 200n, dry: true })).posted, false);
  // ... the feed-age push posts
  assert.equal((await p.push({ m, slot: 200n, dry: true, forcePost: true })).posted, true);
  // the account already holds this very update: nothing newer to post, even when forced
  const same = Buffer.from(onchain); same.writeBigInt64LE(btcU.publishTime, 93); w.feed = same;
  assert.equal((await p.push({ m, slot: 200n, dry: true, forcePost: true })).posted, false);
});

test("#138.1 liveness-hold through the adapter: the jump the guard is holding back is NOT posted; the crank keeps the on-chain price", async () => {
  const adapter = Keypair.generate().publicKey, cfgKey = Keypair.generate().publicKey, market = Keypair.generate().publicKey, perc = Keypair.generate().publicKey;
  const P0 = btcU.priceE6!, P1 = (P0 * 10_060n) / 10_000n;                     // +60 bps: above jumpBps 50, inside holdDriftBps 100
  const w = { now: Number(btcU.publishTime) * 1000 + 2_000, slot: 10_000, px: P0, mark: P0, lastOracleSlot: 9_990n, feed: null as Buffer | null };
  const onchainAt = (raw: bigint) => { const b = Buffer.from(FULL); b.writeBigInt64LE(raw, 73); b.writeBigUInt64LE(btcU.conf, 81); b.writeBigInt64LE(btcU.publishTime, 93); b.writeBigUInt64LE(150n, 125); return b; };
  let pda = PublicKey.default;
  const conn = {
    getAccountInfo: async () => ({ owner: adapter, data: fakeCfg(adapter, cfgKey, market, perc) }),
    getMultipleAccountsInfo: async () => [w.feed ? { data: w.feed, owner: PYTH_RECEIVER_PROGRAM_ID } : null],
    getAccountInfoAndContext: async () => ({ context: { slot: w.slot }, value: { data: fakeMarket({ mark: w.mark, lastOracleSlot: w.lastOracleSlot, oracleAuth: pda }) } }),
  } as unknown as Connection;
  const ex: SpotSource = { name: "coinbase", read: async (t) => ({ price: Number(w.px) / 1e6, tsMs: t, fetchedMs: t }) };
  const src = pythCheckedSource({ feedId: BTC, exchanges: [ex], maxConfBps: 50n, minFetchMs: 0,
    fetchLatest: async () => ({ binary: BIN, update: { ...upd, updates: [{ ...btcU, priceE6: w.px, publishTime: btcU.publishTime + (w.px === P0 ? 0n : 1n) }] }, fetchedMs: w.now }) });
  const pusher = new PythAdapterPusher({ conn, payer: null, adapterProgram: adapter, adapterCfg: cfgKey, percolator: perc, market, feedId: BTC, source: src, now: () => w.now });
  pda = pusher.authority;
  const lines: string[] = [];
  const k = new QuoteKeeper({ conn, programId: PublicKey.default, market, oracle: null, funder: null, sources: [src], adapter: pusher, now: () => w.now, log: (l) => lines.push(l),
    config: { live: false, minIntervalMs: 0, guard: { singleSourceMaxGapBps: 1_500 } } });
  assert.equal((await k.tick()).reason, "within-threshold");                    // P0 accepted as the last good spot
  // the heartbeat is due (age 4,000 > 0.4 x 9,000) in the very tick the +60 bps update arrives
  w.px = P1; w.slot = 13_990; w.now += 1_000; w.feed = onchainAt(btcU.price);   // the account still holds P0
  const r = await k.tick();
  assert.equal(r.spotStatus, "jump-pending"); assert.equal(r.reason, "liveness-hold");
  assert.equal(r.kind, "push", lines.join("\n"));
  assert.equal(r.event!.price, P0, "the hold keeps the mark at the on-chain (accepted) price instead of stepping toward the unconfirmed jump");
  // no usable on-chain price to crank against: the hold refuses rather than posting the unconfirmed update
  w.feed = null; w.slot += 10; w.lastOracleSlot += 1n; w.px = (P0 * 9_940n) / 10_000n;   // (chain moved: no dry shadow) another unconfirmed jump, -60 bps
  const r2 = await k.tick();
  assert.deepEqual([r2.kind, r2.reason, r2.soon], ["skip", "hold-refused", true], "a refused hold is a fast-polled skip, not a send failure");
  assert.ok(lines.some((l) => /REFUSING the liveness hold: the on-chain Pyth feed is not usable/.test(l)), lines.join("\n"));
  // a usable on-chain price, but further from the hold target than holdDriftBps (100): refused too
  w.feed = onchainAt((btcU.price * 10_200n) / 10_000n); w.slot += 10; w.lastOracleSlot += 1n; w.px = P1;   // yet another unconfirmed jump
  const r2b = await k.tick();
  assert.deepEqual([r2b.kind, r2b.reason], ["skip", "hold-refused"]);
  assert.ok(lines.some((l) => /REFUSING the liveness hold: the on-chain Pyth price .* is more than 100 bps from the hold target/.test(l)), lines.join("\n"));
  assert.equal(k.stats.sendFailures, 0);
  // the next agreeing update confirms the jump: an ordinary push toward it, with the post
  w.feed = onchainAt(btcU.price); w.slot += 10; w.lastOracleSlot += 1n;
  const r3 = await k.tick();
  assert.equal(r3.kind, "push", lines.join("\n")); assert.ok(r3.event!.price > P0, `${r3.reason} ${r3.event!.price} vs ${P0}`);
});

test("freshExchangePrice: a frozen venue must not veto Pyth (2026-12-19 Coinbase ticker incident)", () => {
  const now = Date.parse("2026-12-19T17:30:00Z");
  assert.equal(freshExchangePrice({ price: 47159.23, tsMs: Date.parse("2026-12-19T16:04:51Z"), fetchedMs: now - 1_000 }, now), null);
  assert.equal(freshExchangePrice({ price: 46760, tsMs: now - 5_000, fetchedMs: now - 1_000 }, now), 46760);
  assert.equal(freshExchangePrice({ price: 46765.5, tsMs: null, fetchedMs: now - 1_000 }, now), 46765.5); // Kraken: no venue ts
  assert.equal(freshExchangePrice({ price: 46765.5, tsMs: null, fetchedMs: now - 11_000 }, now), null);   // fetch too old
  assert.equal(freshExchangePrice(null, now), null);
});
