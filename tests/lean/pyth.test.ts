/**
 * Pure tests for the Pyth -> oracle_adapter tooling (src/lean/pyth.ts, src/lean/pyth-keeper.ts) on REAL captured data
 * (tests/lean/fixtures/pyth-real.json: a Hermes response and two devnet PriceUpdateV2 accounts). No network.
 *
 *   npx -y tsx --test tests/lean/pyth.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import { Connection, Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import {
  PYTH_FEED_IDS, PYTH_RECEIVER_PROGRAM_ID, PYTH_PUSH_ORACLE_PROGRAM_ID, PYTH_WORMHOLE_PROGRAM_ID, DEFAULT_PYTH_SHARD_ID,
  derivePythPriceFeedAccount, derivePythGuardianSet, derivePythConfig, derivePythTreasury, parsePythAccumulatorUpdate, pythScaleE6, trimVaaSignatures,
  planPythPost, pythUpdatePriceFeed, pythPostUpdateAtomic, parsePriceUpdateV2, adapterCrankStep, adapterPythReject, maskPythSecrets, encodedVaaAddress,
} from "../../src/lean/pyth.js";
import { pythCrossCheck, pythCheckedSource, packInOrder, legacyTxSize, pythPostGroups, PythAdapterPusher } from "../../src/lean/pyth-keeper.js";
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
    assert.equal(u.confE6, BigInt(p.conf) / 100n);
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
  // adapter-side funding (only when the market has NO built-in funding): inside the remaining budget, sign = direction
  const f = s({ feedPrice: M + 500_000_000n, fundBps: 50n });
  assert.equal(f.fundSign, 1); assert.equal(f.fundE6, 100_000_000n, "capped by maxAllowed - step");
  assert.equal(s({ feedPrice: M - 1n, fundBps: 5n }).fundSign, 0);
  // property (Formal Proof #1): |newP - oldP| + fundE6 <= floor(oldP * effMaxMove / 10000)
  let x = 123456789n;
  const rnd = (n: bigint) => { x = (x * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n); return x % n; };
  for (let i = 0; i < 2000; i++) {
    const mark = 1n + rnd(10n ** 12n), feedPrice = 1n + rnd(10n ** 12n), maxMoveBps = rnd(2501n), fundBps = rnd(200n), half = rnd(2n) === 0n;
    const r = adapterCrankStep({ mark, feedPrice, maxMoveBps, landingSlot: half ? 101n : 150n, lastOracleSlot: 100n, isEmpty: false, fundBps });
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
  const ix = adapterInit(adapter, { cfg: cfgKey, admin: PublicKey.default, percolator: perc, market, feed: o.feed ?? derivePythPriceFeedAccount(7, BTC), feedType: o.feedType ?? FEED_TYPE.PYTH_V2,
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
