/** Offline tests for the satellite-program discover helpers (src/lean/discover.ts) with a stub Connection whose
 *  getProgramAccounts really APPLIES the dataSize / memcmp filters it is given (so a missing or wrong filter fails). */
import test from "node:test";
import assert from "node:assert/strict";
import { Connection, Keypair, PublicKey, type GetProgramAccountsFilter } from "@solana/web3.js";
import bs58 from "bs58";
import {
  discoverPropAmmCtxs, discoverOracleAmmCtxs, discoverMatcherCfgs, discoverRewardCfgs, discoverEpochStates, discoverBidReceipts,
  discoverAdapterCfgs, discoverCustomFeeds,
} from "../../src/lean/discover.js";
import {
  MAGIC, MAGIC_REWARD, MAGIC_EPOCH, MAGIC_BID, MAGIC_CLOSED, PROP_CTX_SIZE, PropOff, ORACLE_AMM_CTX_SIZE, ORACLE_AMM_CTX_SIZE_V1, AmmOff,
  MATCHER_CFG_SIZE, MatcherCfgOff, REWARD_CFG_SIZE, RewOff, EPOCH_SIZE, EpochOff, BIDDER_SIZE, BidOff, ADAPTER_CFG_SIZE, AdapterOff,
  FEED_SIZE, FeedOff, CUSTOM_FEED_ACCOUNT_SIZE,
} from "../../src/lean/constants.js";

const pk = () => Keypair.generate().publicKey;
const b58 = (k: PublicKey) => k.toBase58();
interface Stored { pubkey: PublicKey; owner: PublicKey; data: Buffer }

function stub(store: Stored[]) {
  const calls: { program: string; filters: GetProgramAccountsFilter[] }[] = [];
  const target = {
    getProgramAccounts: async (program: PublicKey, cfg: { filters?: GetProgramAccountsFilter[] }) => {
      const filters = cfg.filters ?? [];
      calls.push({ program: b58(program), filters });
      return store.filter((a) => a.owner.equals(program) && filters.every((f) => {
        if ("dataSize" in f) return a.data.length === f.dataSize;
        const want = Buffer.from(bs58.decode(f.memcmp.bytes));
        return a.data.length >= f.memcmp.offset + want.length && a.data.subarray(f.memcmp.offset, f.memcmp.offset + want.length).equals(want);
      })).map((a) => ({ pubkey: a.pubkey, account: { data: a.data, owner: a.owner, lamports: 7, executable: false } }));
    },
  };
  const conn = new Proxy(target, { get: (t, p) => { if (p in t) return (t as any)[p]; if (p === "then") return undefined; throw new Error(`stub Connection: unexpected ${String(p)}`); } }) as unknown as Connection;
  return { conn, calls };
}
const acct = (owner: PublicKey, size: number, magic: number, fill: (b: Buffer) => void = () => {}): Stored => {
  const data = Buffer.alloc(size); data.writeUInt32LE(magic, 0); fill(data);
  return { pubkey: pk(), owner, data };
};
const put = (b: Buffer, off: number, k: PublicKey) => { k.toBuffer().copy(b, off); };
const addrs = (rows: { address: PublicKey }[]) => rows.map((r) => b58(r.address)).sort();
const keys = (...a: Stored[]) => a.map((x) => b58(x.pubkey)).sort();
/** every call must carry exactly one dataSize filter and a magic memcmp at offset 0 */
function assertStrict(calls: { filters: GetProgramAccountsFilter[] }[], size: number, magic: number) {
  const m = Buffer.alloc(4); m.writeUInt32LE(magic, 0);
  for (const c of calls) {
    assert.deepEqual(c.filters.filter((f) => "dataSize" in f), [{ dataSize: size }]);
    assert.ok(c.filters.some((f) => "memcmp" in f && f.memcmp.offset === 0 && f.memcmp.bytes === bs58.encode(m)), "magic memcmp @0");
  }
}

const MATCHER = pk(), AMM = pk(), REWARD = pk(), ADAPTER = pk(), FEEDPROG = pk(), OTHER = pk();

test("PropAMM vs OracleAmm ctxs share the MRET magic: told apart by exact size; owner filter; wrong program / magic / size excluded", async () => {
  const o1 = pk(), o2 = pk();
  const prop = (owner: PublicKey, prog = MATCHER) => acct(prog, PROP_CTX_SIZE, MAGIC.MRET, (b) => { b.writeUInt8(1, PropOff.allowedCount); b.writeBigUInt64LE(1n, PropOff.allowedMarkets); put(b, PropOff.owner, owner); b.writeBigUInt64LE(25n, PropOff.halfSpreadBps); });
  const amm = (owner: PublicKey, size = ORACLE_AMM_CTX_SIZE, prog = AMM) => acct(prog, size, MAGIC.MRET, (b) => { b.writeUInt8(2, AmmOff.allowedCount); b.writeBigUInt64LE(1n, AmmOff.allowedMarkets); b.writeBigUInt64LE(6n, AmmOff.allowedMarkets + 8); put(b, AmmOff.owner, owner); b.writeBigUInt64LE(25n, AmmOff.baseSpreadBps); });
  const p1 = prop(o1), p2 = prop(o2), a1 = amm(o1), a2 = amm(o2), aOld = amm(o1, ORACLE_AMM_CTX_SIZE_V1);
  // one program hosting all three sizes (as a PropAMM upgraded in place would) + decoys
  const pSame = prop(o1, AMM), badAllow = acct(MATCHER, PROP_CTX_SIZE, MAGIC.MRET) /* allowedCount 0 -> parser rejects */;
  const { conn, calls } = stub([p1, p2, a1, a2, aOld, pSame, badAllow, acct(MATCHER, PROP_CTX_SIZE, MAGIC.FEED), acct(MATCHER, PROP_CTX_SIZE + 8, MAGIC.MRET), prop(o1, OTHER), amm(o1, ORACLE_AMM_CTX_SIZE, OTHER)]);
  const warn = console.warn; const warned: string[] = []; console.warn = (m: string) => { warned.push(m); };
  try {
    const props = await discoverPropAmmCtxs(conn, MATCHER);
    assert.deepEqual(addrs(props), keys(p1, p2), "the unparseable ctx is skipped with a warning, not thrown");
    assert.equal(warned.length, 1);
    assert.equal(props[0].data.halfSpreadBps, 25n);
    assert.equal(props[0].lamports, 7);
  } finally { console.warn = warn; }
  assert.deepEqual(addrs(await discoverPropAmmCtxs(conn, MATCHER, { owner: o2 })), keys(p2));
  assertStrict(calls, PROP_CTX_SIZE, MAGIC.MRET);
  calls.length = 0;
  const amms = await discoverOracleAmmCtxs(conn, AMM);
  assert.deepEqual(addrs(amms), keys(a1, a2), "default = the b8208ca 1,744 B layout only (no PropAMM ctx, no 1,584 B ctx)");
  assert.ok(amms.every((r) => r.data.layout === "b8208ca" && r.data.allowedMarkets.join() === "1,6" && r.data.baseSpreadBps === 25n));
  assert.deepEqual(addrs(await discoverOracleAmmCtxs(conn, AMM, { owner: o2 })), keys(a2));
  assertStrict(calls, ORACLE_AMM_CTX_SIZE, MAGIC.MRET);
  const old = await discoverOracleAmmCtxs(conn, AMM, { layout: "3faf5b3" });
  assert.deepEqual(addrs(old), keys(aOld));
  assert.equal(old[0].data.layout, "3faf5b3");
  assert.deepEqual(addrs(await discoverPropAmmCtxs(conn, AMM)), keys(pSame));
});

test("legacy matcher cfg: 160 B MTCH, optional owner / market / lpPortfolio filters", async () => {
  const o = pk(), mk1 = pk(), mk2 = pk(), lp = pk();
  const cfg = (market: PublicKey, owner = o) => acct(MATCHER, MATCHER_CFG_SIZE, MAGIC.MATCHER, (b) => { put(b, MatcherCfgOff.owner, owner); put(b, MatcherCfgOff.market, market); put(b, MatcherCfgOff.lpPortfolio, lp); b.writeBigUInt64LE(9n, MatcherCfgOff.maxFillQty); });
  const c1 = cfg(mk1), c2 = cfg(mk2, pk());
  const { conn, calls } = stub([c1, c2, acct(MATCHER, MATCHER_CFG_SIZE, MAGIC.MRET), acct(MATCHER, PROP_CTX_SIZE, MAGIC.MATCHER), acct(OTHER, MATCHER_CFG_SIZE, MAGIC.MATCHER)]);
  assert.deepEqual(addrs(await discoverMatcherCfgs(conn, MATCHER)), keys(c1, c2));
  assert.deepEqual(addrs(await discoverMatcherCfgs(conn, MATCHER, { market: mk2 })), keys(c2));
  assert.deepEqual(addrs(await discoverMatcherCfgs(conn, MATCHER, { owner: o })), keys(c1));
  const byLp = await discoverMatcherCfgs(conn, MATCHER, { lpPortfolio: lp, market: mk1 });
  assert.deepEqual(addrs(byLp), keys(c1));
  assert.ok(byLp[0].data.market.equals(mk1) && byLp[0].data.maxFillQty === 9n);
  assertStrict(calls, MATCHER_CFG_SIZE, MAGIC.MATCHER);
});

test("reward cfg / epoch state / bid receipt: per-type size + magic, filters by market / dex / cfg / bidder / epoch; claimed (DEAD) receipts excluded", async () => {
  const mk1 = pk(), mk2 = pk(), dex = pk(), bidderA = pk(), bidderB = pk();
  const rcfg = (market: PublicKey) => acct(REWARD, REWARD_CFG_SIZE, MAGIC_REWARD, (b) => { put(b, RewOff.market, market); put(b, RewOff.dex, dex); b.writeBigUInt64LE(777n, RewOff.rolloverQuote); });
  const r1 = rcfg(mk1), r2 = rcfg(mk2);
  const epoch = (cfg: Stored, id: bigint) => acct(REWARD, EPOCH_SIZE, MAGIC_EPOCH, (b) => { put(b, EpochOff.cfg, cfg.pubkey); b.writeBigUInt64LE(id, EpochOff.epochId); });
  const e1 = epoch(r1, 1n), e2 = epoch(r1, 2n), e3 = epoch(r2, 1n);
  const bid = (cfg: Stored, ep: Stored, bidder: PublicKey, amount: bigint, magic = MAGIC_BID) => acct(REWARD, BIDDER_SIZE, magic, (b) => { put(b, BidOff.cfg, cfg.pubkey); put(b, BidOff.epochAcc, ep.pubkey); put(b, BidOff.bidder, bidder); b.writeBigUInt64LE(amount, BidOff.amount); });
  const b1 = bid(r1, e1, bidderA, 10n), b2 = bid(r1, e2, bidderA, 20n), b3 = bid(r1, e2, bidderB, 30n), b4 = bid(r2, e3, bidderA, 40n);
  const dead = bid(r1, e1, bidderA, 0n, MAGIC_CLOSED);
  const { conn, calls } = stub([r1, r2, e1, e2, e3, b1, b2, b3, b4, dead,
    acct(REWARD, REWARD_CFG_SIZE, MAGIC_EPOCH), acct(REWARD, EPOCH_SIZE, MAGIC_BID), acct(REWARD, BIDDER_SIZE, MAGIC_REWARD), acct(OTHER, REWARD_CFG_SIZE, MAGIC_REWARD), acct(OTHER, BIDDER_SIZE, MAGIC_BID)]);

  assert.deepEqual(addrs(await discoverRewardCfgs(conn, REWARD)), keys(r1, r2));
  const one = await discoverRewardCfgs(conn, REWARD, { market: mk2 });
  assert.deepEqual(addrs(one), keys(r2));
  assert.ok(one[0].data.market.equals(mk2) && one[0].data.rolloverQuote === 777n && one[0].data.activeEpochAcc === null);
  assert.deepEqual(addrs(await discoverRewardCfgs(conn, REWARD, { dex })), keys(r1, r2));
  assert.deepEqual(await discoverRewardCfgs(conn, REWARD, { dex: pk() }), []);
  assertStrict(calls, REWARD_CFG_SIZE, MAGIC_REWARD); calls.length = 0;

  assert.deepEqual(addrs(await discoverEpochStates(conn, REWARD)), keys(e1, e2, e3));
  const eps = await discoverEpochStates(conn, REWARD, { cfg: r1.pubkey });
  assert.deepEqual(addrs(eps), keys(e1, e2));
  assert.deepEqual(eps.map((e) => e.data.epochId).sort(), [1n, 2n]);
  assertStrict(calls, EPOCH_SIZE, MAGIC_EPOCH); calls.length = 0;

  assert.deepEqual(addrs(await discoverBidReceipts(conn, REWARD)), keys(b1, b2, b3, b4), "the DEAD (claimed) receipt is not returned");
  assert.deepEqual(addrs(await discoverBidReceipts(conn, REWARD, { cfg: r1.pubkey })), keys(b1, b2, b3));
  assert.deepEqual(addrs(await discoverBidReceipts(conn, REWARD, { bidder: bidderA })), keys(b1, b2, b4));
  const both = await discoverBidReceipts(conn, REWARD, { cfg: r1.pubkey, bidder: bidderA });
  assert.deepEqual(addrs(both), keys(b1, b2));
  assert.deepEqual(both.map((r) => r.data.amount).sort(), [10n, 20n]);
  assert.deepEqual(addrs(await discoverBidReceipts(conn, REWARD, { epochAcc: e2.pubkey, bidder: bidderB })), keys(b3));
  assertStrict(calls, BIDDER_SIZE, MAGIC_BID);
  assert.deepEqual(await discoverBidReceipts(conn, OTHER, { bidder: bidderB }), [], "scans only the program it is given");
});

test("adapter cfg (filter by market / admin) and custom FEED accounts (64 B: 32 B record + authority)", async () => {
  const mk1 = pk(), mk2 = pk(), admin = pk(), auth = pk();
  const acfg = (market: PublicKey, adm = admin) => acct(ADAPTER, ADAPTER_CFG_SIZE, MAGIC.ADAPTER, (b) => { put(b, AdapterOff.market, market); put(b, AdapterOff.admin, adm); b.writeBigUInt64LE(150n, AdapterOff.maxFeedAge); });
  const c1 = acfg(mk1), c2 = acfg(mk2, pk());
  const feed = (authority: PublicKey, price: bigint, size = CUSTOM_FEED_ACCOUNT_SIZE) => acct(FEEDPROG, size, MAGIC.FEED, (b) => {
    b.writeBigUInt64LE(price, FeedOff.price); b.writeBigUInt64LE(3n, FeedOff.conf); b.writeBigUInt64LE(1234n, FeedOff.publishSlot); if (size >= 64) put(b, FEED_SIZE, authority);
  });
  const f1 = feed(auth, 59_000_000_000n), f2 = feed(pk(), 1_650_000_000n), bare = feed(auth, 1n, FEED_SIZE);
  const { conn, calls } = stub([c1, c2, f1, f2, bare, acct(ADAPTER, ADAPTER_CFG_SIZE, MAGIC.FEED), acct(ADAPTER, FEED_SIZE, MAGIC.ADAPTER), acct(FEEDPROG, CUSTOM_FEED_ACCOUNT_SIZE, MAGIC.ADAPTER), acct(OTHER, CUSTOM_FEED_ACCOUNT_SIZE, MAGIC.FEED)]);

  assert.deepEqual(addrs(await discoverAdapterCfgs(conn, ADAPTER)), keys(c1, c2));
  const byMkt = await discoverAdapterCfgs(conn, ADAPTER, { market: mk1 });
  assert.deepEqual(addrs(byMkt), keys(c1));
  assert.ok(byMkt[0].data.market.equals(mk1) && byMkt[0].data.maxFeedAge === 150n);
  assert.deepEqual(addrs(await discoverAdapterCfgs(conn, ADAPTER, { admin })), keys(c1));
  assert.deepEqual(await discoverAdapterCfgs(conn, ADAPTER, { market: pk() }), []);
  assertStrict(calls, ADAPTER_CFG_SIZE, MAGIC.ADAPTER); calls.length = 0;

  const feeds = await discoverCustomFeeds(conn, FEEDPROG);
  assert.deepEqual(addrs(feeds), keys(f1, f2), "the bare 32 B FEED record is a different account shape and is not returned");
  const mine = await discoverCustomFeeds(conn, FEEDPROG, { authority: auth });
  assert.deepEqual(addrs(mine), keys(f1));
  assert.deepEqual({ ...mine[0].data, authority: b58(mine[0].data.authority) }, { price: 59_000_000_000n, conf: 3n, publishSlot: 1234n, authority: b58(auth) });
  assertStrict(calls, CUSTOM_FEED_ACCOUNT_SIZE, MAGIC.FEED);
});
