/** Prize monitor extras (src/lean/prize-monitor.ts decodeBountySnapshot `extras`): the OracleAmm ctx (+ pinned custom feeds)
 *  and the reward cfgs, decoded from the SAME account list. The pre-existing line / key must not change. */
import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { decodeBountySnapshot, type RawAccount, type BountyExtras } from "../../src/lean/prize-monitor.js";
import {
  MAGIC, MAGIC_REWARD, MARKET_SIZE, PORTFOLIO_SIZE, MktOff, PflOff, ORACLE_AMM_CTX_SIZE, ORACLE_AMM_CTX_SIZE_V1, AmmOff, AmmSlotOff,
  CUSTOM_FEED_ACCOUNT_SIZE, FeedOff, REWARD_CFG_SIZE, RewOff,
} from "../../src/lean/constants.js";

const pk = () => Keypair.generate().publicKey;
const PROG = pk(), AMM = pk(), FEEDPROG = pk(), REWARD = pk(), FEED_B = pk(), FEED_E = pk(), MKT_B = pk(), MKT_E = pk();
const USDC = 1_000_000n, SLOT = 1_000_000n;

function market(o: { insurance: bigint; rewardAccrued?: bigint }): RawAccount {
  const b = Buffer.alloc(MARKET_SIZE);
  b.writeUInt32LE(MAGIC.MARKET, 0);
  b.writeBigUInt64LE(59_200n * USDC, MktOff.markPrice); b.writeBigUInt64LE(o.insurance, MktOff.insurance);
  b.writeBigUInt64LE(o.rewardAccrued ?? 0n, MktOff.rewardAccrued);
  return { owner: PROG, data: b };
}
function pfl(capital: bigint): RawAccount {
  const b = Buffer.alloc(PORTFOLIO_SIZE);
  b.writeUInt32LE(MAGIC.PORTFOLIO, 0); b.writeBigUInt64LE(capital, PflOff.capital);
  return { owner: PROG, data: b };
}
function ctx(o: { paused?: boolean; base?: bigint; burned?: boolean; maxFeedAge?: bigint; feeds?: PublicKey[]; owner?: PublicKey; size?: number; magic?: number; maxInv?: bigint } = {}): RawAccount {
  const b = Buffer.alloc(o.size ?? ORACLE_AMM_CTX_SIZE);
  b.writeUInt32LE(o.magic ?? MAGIC.MRET, 0);
  if (!o.burned) pk().toBuffer().copy(b, AmmOff.owner);
  b.writeBigUInt64LE(o.base ?? 25n, AmmOff.baseSpreadBps); b.writeBigUInt64LE(25n, AmmOff.reduceSpreadBps);
  b.writeUInt8(o.paused ? 1 : 0, AmmOff.paused); b.writeUInt8(2, AmmOff.allowedCount);
  b.writeBigUInt64LE(1n, AmmOff.allowedMarkets); b.writeBigUInt64LE(6n, AmmOff.allowedMarkets + 8);
  if (b.length === ORACLE_AMM_CTX_SIZE) (o.feeds ?? [FEED_B, FEED_E]).forEach((f, i) => {
    const s = AmmOff.slotsBase + i * AmmOff.slotStride;
    b.writeUInt16LE(2, s + AmmSlotOff.tradeFeeBps); b.writeBigUInt64LE(o.maxInv ?? 1345n, s + AmmSlotOff.maxInvQty); b.writeBigUInt64LE(200n, s + AmmSlotOff.maxFillQty);
    b.writeBigUInt64LE(o.maxFeedAge ?? 150n, s + AmmSlotOff.maxFeedAge); f.toBuffer().copy(b, s + AmmSlotOff.feedAccount);
  });
  return { owner: o.owner ?? AMM, data: b };
}
function feed(publishSlot: bigint, o: { owner?: PublicKey; size?: number; magic?: number } = {}): RawAccount {
  const b = Buffer.alloc(o.size ?? CUSTOM_FEED_ACCOUNT_SIZE);
  b.writeUInt32LE(o.magic ?? MAGIC.FEED, 0); b.writeBigUInt64LE(59_200n * USDC, FeedOff.price); b.writeBigUInt64LE(publishSlot, FeedOff.publishSlot);
  return { owner: o.owner ?? FEEDPROG, data: b };
}
function rcfg(o: { market: PublicKey; rollover?: bigint; activeQuote?: bigint; epochId?: bigint; owner?: PublicKey; size?: number; magic?: number }): RawAccount {
  const b = Buffer.alloc(o.size ?? REWARD_CFG_SIZE);
  b.writeUInt32LE(o.magic ?? MAGIC_REWARD, 0); o.market.toBuffer().copy(b, RewOff.market);
  b.writeBigUInt64LE(o.rollover ?? 0n, RewOff.rolloverQuote); b.writeBigUInt64LE(o.activeQuote ?? 0n, RewOff.activeQuote); b.writeBigUInt64LE(o.epochId ?? 0n, RewOff.activeEpochId);
  return { owner: o.owner ?? REWARD, data: b };
}

const MK = [{ symbol: "BTC" }, { symbol: "ETH" }];
const PF = [{ name: "vaultPfl", mode: "collateral" as const }, { name: "userCross", mode: "collateral" as const }, { name: "ammLp", mode: "amm" as const }];
const BASE: (RawAccount | null)[] = [market({ insurance: 84_138_000n, rewardAccrued: 65_872n }), market({ insurance: 84_138_000n, rewardAccrued: 10_000n }), pfl(84_138_000n), pfl(60n * USDC), pfl(84n * USDC)];
const X: BountyExtras = {
  slot: SLOT,
  amm: { program: AMM, feeds: [{ symbol: "BTC", account: FEED_B, program: FEEDPROG }, { symbol: "ETH", account: FEED_E, program: FEEDPROG }] },
  rewards: [{ symbol: "BTC", program: REWARD, market: MKT_B }, { symbol: "ETH", program: REWARD, market: MKT_E }],
};
const EXTRA_OK = () => [ctx(), feed(SLOT - 12n), feed(SLOT - 9n), rcfg({ market: MKT_B, rollover: 4_128n }), rcfg({ market: MKT_E })];
const OLD_LINE = "BTC ins=$84.138 status=Active mark=$59200 oi=0/0 | ETH ins=$84.138 status=Active mark=$59200 oi=0/0 | vaultPfl=$84.138 | userCross=$60 | ammLp=$84";
const snap = (extra: (RawAccount | null)[], x: BountyExtras = X) => decodeBountySnapshot(PROG, MK, PF, [...BASE, ...extra], x);

test("no extras (old manifests): line and key are byte-identical to before, no amm / rewards fields", () => {
  const s = decodeBountySnapshot(PROG, MK, PF, BASE);
  assert.equal(s.line, OLD_LINE);
  assert.equal(s.key, "8413/Active|8413/Active|8413|6000|84|");
  assert.equal(s.amm, undefined);
  assert.equal(s.rewards, undefined);
  assert.deepEqual(decodeBountySnapshot(PROG, MK, PF, BASE, {}), s, "an empty extras object is the same as none");
  assert.throws(() => decodeBountySnapshot(PROG, MK, PF, [...BASE, ctx()]), /expected 5 accounts, got 6/);
});

test("healthy extras: the old line is an exact PREFIX; new fields are appended at the end", () => {
  const s = snap(EXTRA_OK());
  assert.deepEqual(s.problems, []);
  assert.equal(s.line, OLD_LINE + " | amm=live spread=25/25bps feedAge=BTC:12/150,ETH:9/150 | rewardPot=BTC:$0.07,ETH:$0.01");
  assert.ok(s.key.startsWith("8413/Active|8413/Active|8413|6000|84||"), "the old key is a prefix of the new key");
  assert.deepEqual(s.amm!.feeds.map((f) => [f.symbol, f.ok, f.age, f.maxFeedAge, f.stale]), [["BTC", true, 12n, 150n, false], ["ETH", true, 9n, 150n, false]]);
  assert.deepEqual(s.amm!.slots, ["1:1345/200/150/2", "6:1345/200/150/2"]);
  assert.equal(s.amm!.paused, false);
  assert.equal(s.amm!.ownerBurned, false);
  assert.deepEqual(s.rewards!.map((r) => [r.symbol, r.accrued, r.rollover, r.pot]), [["BTC", 65_872n, 4_128n, 70_000n], ["ETH", 10_000n, 0n, 10_000n]],
    "pot = Market.rewardAccrued + cfg.rolloverQuote (what the next StartEpoch auctions)");
  assert.throws(() => snap(EXTRA_OK().slice(1)), /expected 10 accounts, got 9/);
});

test("key: feed age and pot growth are NOT news; pause, a parameter / cap change, owner burn, a stale feed and a new epoch ARE", () => {
  const k0 = snap(EXTRA_OK()).key;
  const withX = (i: number, a: RawAccount, x: BountyExtras = X) => { const e = EXTRA_OK(); e[i] = a; return snap(e, x); };
  assert.equal(withX(1, feed(SLOT - 140n)).key, k0, "feed age moves every slot");
  assert.equal(snap(EXTRA_OK(), { ...X, slot: SLOT + 100n }).key, k0);
  assert.equal(withX(3, rcfg({ market: MKT_B, rollover: 999_999n })).key, k0, "pot growth is not keyed");
  const paused = withX(0, ctx({ paused: true }));
  assert.notEqual(paused.key, k0);
  assert.ok(paused.line.includes(" | amm=PAUSED spread=25/25bps "));
  assert.deepEqual(paused.problems, [], "paused is a state, not an account problem");
  assert.notEqual(withX(0, ctx({ base: 30n })).key, k0);
  assert.notEqual(withX(0, ctx({ maxInv: 1n })).key, k0);
  assert.notEqual(withX(0, ctx({ burned: true })).key, k0);
  const stale = withX(2, feed(SLOT - 151n));
  assert.notEqual(stale.key, k0);
  assert.ok(stale.line.includes("feedAge=BTC:12/150,ETH:STALE 151/150"));
  assert.equal(withX(2, feed(SLOT - 150n)).key, k0, "age == maxFeedAge is still fresh (on-chain: slot - publishSlot <= maxFeedAge)");
  assert.equal(withX(2, feed(SLOT + 2n)).amm!.feeds[1].age, 0n, "a publishSlot ahead of a lagging read clamps to age 0");
  assert.notEqual(withX(3, rcfg({ market: MKT_B, rollover: 4_128n, epochId: 1n, activeQuote: 70_000n })).key, k0, "a new reward epoch is news");
  const noSlot = snap(EXTRA_OK(), { ...X, slot: undefined });
  assert.ok(noSlot.line.includes("feedAge=BTC:?/150,ETH:?/150"));
  assert.deepEqual(noSlot.problems, []);
});

test("validation: each extra account is checked against ITS program / size / magic — ALERT stays the final suffix, after the new fields", () => {
  const bad = (i: number, a: RawAccount | null) => { const e: (RawAccount | null)[] = EXTRA_OK(); e[i] = a; return snap(e); };
  const k0 = snap(EXTRA_OK()).key;
  const wrongOwner = bad(0, ctx({ owner: PROG }));
  assert.match(wrongOwner.line, / \| amm=INVALID feedAge=BTC:12\/\?,ETH:9\/\? \| rewardPot=BTC:\$0\.07,ETH:\$0\.01 \| ALERT=ammCtx: owner .* != program /);
  assert.ok(wrongOwner.line.startsWith(OLD_LINE + " | "));
  assert.notEqual(wrongOwner.key, k0);
  assert.match(bad(0, ctx({ size: ORACLE_AMM_CTX_SIZE_V1 })).problems[0], /^ammCtx: size 1584 != 1744$/);
  assert.match(bad(0, ctx({ magic: MAGIC.FEED })).problems[0], /^ammCtx: magic /);
  assert.deepEqual(bad(0, null).problems, ["ammCtx: account not found"]);
  assert.match(bad(1, feed(SLOT, { owner: AMM })).problems[0], /^BTC ammFeed: owner /);
  assert.match(bad(1, feed(SLOT, { size: 32 })).problems[0], /^BTC ammFeed: size 32 != 64$/);
  assert.match(bad(2, feed(SLOT, { magic: MAGIC.MRET })).problems[0], /^ETH ammFeed: magic /);
  const goneFeed = bad(2, null);
  assert.deepEqual(goneFeed.problems, ["ETH ammFeed: account not found"]);
  assert.ok(goneFeed.line.includes("feedAge=BTC:12/150,ETH:INVALID") && goneFeed.line.endsWith(" | ALERT=ETH ammFeed: account not found"));
  // the manifest's feed is not the one the ctx pins
  const repinned = bad(0, ctx({ feeds: [FEED_B, pk()] }));
  assert.match(repinned.problems[0], /^ETH ammFeed: .* is not a feed pinned by the AMM ctx$/);
  assert.notEqual(repinned.key, k0);
  assert.match(bad(3, rcfg({ market: MKT_B, owner: PROG })).problems[0], /^BTC rewardCfg: owner /);
  assert.match(bad(4, rcfg({ market: MKT_E, size: 408 })).problems[0], /^ETH rewardCfg: size 408 != 400$/);
  assert.match(bad(4, rcfg({ market: MKT_E, magic: MAGIC.MRET })).problems[0], /^ETH rewardCfg: magic /);
  assert.match(bad(4, rcfg({ market: MKT_B })).problems[0], /^ETH rewardCfg: cfg\.market .* != /);
  const goneCfg = bad(3, null);
  assert.ok(goneCfg.line.includes("rewardPot=BTC:INVALID,ETH:$0.01") && goneCfg.problems[0] === "BTC rewardCfg: account not found");
  // base problems still come first and an extras problem never rewrites the base key prefix
  const both = decodeBountySnapshot(PROG, MK, PF, [null, ...BASE.slice(1), ...EXTRA_OK().slice(0, 4), null], X);
  assert.deepEqual(both.problems, ["BTC market: account not found", "ETH rewardCfg: account not found"]);
  assert.ok(both.key.startsWith("MISSING|8413/Active|8413|6000|84|BTC market: account not found|"));
  assert.ok(both.line.endsWith(" | ALERT=BTC market: account not found; ETH rewardCfg: account not found"));
});

test("amm only / rewards only (partial manifests) and a ctx with no declared feeds", () => {
  const ammOnly = decodeBountySnapshot(PROG, MK, PF, [...BASE, ctx(), feed(SLOT - 1n)], { slot: SLOT, amm: { program: AMM, feeds: [{ symbol: "BTC", account: FEED_B, program: FEEDPROG }] } });
  assert.equal(ammOnly.line, OLD_LINE + " | amm=live spread=25/25bps feedAge=BTC:1/150");
  assert.equal(ammOnly.rewards, undefined);
  const noFeeds = decodeBountySnapshot(PROG, MK, PF, [...BASE, ctx()], { amm: { program: AMM, feeds: [] } });
  assert.equal(noFeeds.line, OLD_LINE + " | amm=live spread=25/25bps");
  const rewOnly = decodeBountySnapshot(PROG, MK, PF, [...BASE, rcfg({ market: MKT_E, rollover: 5n })], { rewards: [{ symbol: "ETH", program: REWARD }] });
  assert.equal(rewOnly.line, OLD_LINE + " | rewardPot=ETH:$0.010005");
  assert.equal(rewOnly.amm, undefined);
  assert.deepEqual(rewOnly.problems, []);
});

// ---------------------------------------------------------------- "position" portfolios (the cross-amm layout)
test("position mode: equity = capital + locked + posPnl + UNSETTLED PnL at the present K; legs and leverage in the line; keyed on the legs and coarse equity", async () => {
  const { LegOff, ADL_ONE, K_ZERO } = await import("../../src/lean/constants.js");
  const mk = (mark: bigint, kLong: bigint): RawAccount => {
    const a = market({ insurance: 693n * USDC }), b = a.data as Buffer;
    b.writeBigUInt64LE(mark, MktOff.markPrice); b.writeBigUInt64LE(ADL_ONE, MktOff.adlLong); b.writeBigUInt64LE(ADL_ONE, MktOff.adlShort);
    b.writeBigUInt64LE(kLong, MktOff.kLong); b.writeBigUInt64LE(2n * K_ZERO - kLong, MktOff.kShort);
    return a;
  };
  const leg = (b: Buffer, slot: number, market: PublicKey, side: number, raw: bigint, lockedMm: bigint, posPnl = 0n) => {
    const o = PflOff.headerSize + slot * PflOff.legStride;
    b.writeUInt8(1, o + LegOff.active); b.writeUInt8(side, o + LegOff.side); market.toBuffer().copy(b, o + LegOff.market);
    b.writeBigUInt64LE(raw, o + LegOff.rawBasis); b.writeBigUInt64LE(K_ZERO, o + LegOff.entryK); b.writeBigUInt64LE(posPnl, o + LegOff.posPnl); b.writeBigUInt64LE(lockedMm, o + LegOff.lockedMm);
  };
  // cross: long 0.07 BTC at $47,000 (K_ZERO) + short 2.3 ETH at $1,430; capital 180 + locks 82 + 82
  const cross = pfl(180n * USDC), cb = cross.data as Buffer;
  cb.writeBigUInt64LE(164n * USDC, PflOff.totalLockedMm);
  leg(cb, 0, MKT_B, 1, 70_000n, 82n * USDC); leg(cb, 1, MKT_E, 2, 2_300_000n, 82n * USDC);
  const spec = [{ symbol: "BTC", key: MKT_B }, { symbol: "ETH", key: MKT_E }], P1 = [{ name: "userCross", mode: "position" as const }];
  // marks unchanged: equity = the collateral, notional 3290 + 3289 = 6579 -> 19.12x
  let s = decodeBountySnapshot(PROG, spec, P1, [mk(47_000n * USDC, K_ZERO), mk(1_430n * USDC, K_ZERO), cross]);
  assert.equal(s.portfolios[0].value, 344n * USDC); assert.equal(s.portfolios[0].unsettled, 0n); assert.equal(s.portfolios[0].legs, 2);
  assert.match(s.line, /userCross=\$344 \[BTC L 70000 \+ ETH S 2300000 19\.12x; collateral \$344\]/);
  const k0 = s.key;
  // BTC +$100: the long has an unsettled gain of 0.07 x 100 = $7 — in the value, but below the 2 % step of the key
  s = decodeBountySnapshot(PROG, spec, P1, [mk(47_100n * USDC, K_ZERO + 100n * USDC), mk(1_430n * USDC, K_ZERO), cross]);
  assert.equal(s.portfolios[0].unsettled, 7n * USDC); assert.equal(s.portfolios[0].value, 351n * USDC); assert.equal(s.key, k0);
  // BTC -$3,000: an unsettled loss of $210 — a move of more than 2 % of the notional: a new key
  s = decodeBountySnapshot(PROG, spec, P1, [mk(44_000n * USDC, K_ZERO - 3_000n * USDC), mk(1_430n * USDC, K_ZERO), cross]);
  assert.equal(s.portfolios[0].value, 134n * USDC); assert.notEqual(s.key, k0); assert.match(s.line, /userCross=\$134 \[BTC L 70000 \+ ETH S 2300000 47\.5\dx/);
  // a leg quantity changes (a takeover slice): a new key whatever the equity
  const cut = pfl(180n * USDC), xb = cut.data as Buffer; xb.writeBigUInt64LE(164n * USDC, PflOff.totalLockedMm);
  leg(xb, 0, MKT_B, 1, 60_000n, 82n * USDC); leg(xb, 1, MKT_E, 2, 2_300_000n, 82n * USDC);
  assert.notEqual(decodeBountySnapshot(PROG, spec, P1, [mk(47_000n * USDC, K_ZERO), mk(1_430n * USDC, K_ZERO), cut]).key, k0);
  // under water: the equity is shown negative, the leverage as UNDERWATER; a leg on an unwatched market is a problem
  s = decodeBountySnapshot(PROG, spec, P1, [mk(41_000n * USDC, K_ZERO - 6_000n * USDC), mk(1_430n * USDC, K_ZERO), cross]);
  assert.match(s.line, /userCross=\$-76 \[BTC L 70000 \+ ETH S 2300000 UNDERWATER/);
  s = decodeBountySnapshot(PROG, [{ symbol: "BTC", key: MKT_B }, { symbol: "ETH" }], P1, [mk(47_000n * USDC, K_ZERO), mk(1_430n * USDC, K_ZERO), cross]);
  assert.match(s.problems.join(";"), /userCross: a leg on a market that is not watched/);
});
