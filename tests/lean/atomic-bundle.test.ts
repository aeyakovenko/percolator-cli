/** Offline tests for `buildAtomicBundle` (src/lean/bundle.ts): [crank?, RefreshLeg winners -> neutral -> losers, action + trailing markets].
 *  Winner / loser = sign of (kSide - entryK), percolator-lean b8208ca Program.lean `settleAndRefreshLeg` 670-684. */
import test from "node:test";
import assert from "node:assert/strict";
import { Connection, Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { withdrawCollateral, trade, liquidate, tradeWithMatcher, depositCollateral, adapterCrank, deriveOracleAuth, refreshLeg } from "../../src/lean/instructions.js";
import { buildAtomicBundle, classifyLeg } from "../../src/lean/bundle.js";
import { projectOracleK } from "../../src/lean/core-math.js";
import { withLegRefresh } from "../../src/lean/refresh.js";
import { IX, ADAPTER_IX, MAGIC, PORTFOLIO_SIZE, MARKET_SIZE, PflOff, LegOff, MktOff, SIDE, TRADE_MODE, K_ZERO, K_SCALE as KS, ADL_ONE } from "../../src/lean/constants.js";

const pk = () => Keypair.generate().publicKey;
const P = pk(), ADAPTER = pk(), MATCHER = pk(), dex = pk(), mint = pk(), vault = pk(), tok = pk();
const V = { dex, mint, vault };
const b58 = (k: PublicKey) => k.toBase58();
const E6 = 1_000_000n;

interface LegSpec { market: PublicKey; side: number; entryK?: bigint; rawBasis?: bigint }
function pflBuf(legs: LegSpec[]): Buffer {
  const b = Buffer.alloc(PORTFOLIO_SIZE);
  b.writeUInt32LE(MAGIC.PORTFOLIO, 0); dex.toBuffer().copy(b, PflOff.dex);
  legs.forEach((l, i) => {
    const o = PflOff.headerSize + i * PflOff.legStride;
    b.writeUInt8(1, o + LegOff.active); b.writeUInt8(l.side, o + LegOff.side); l.market.toBuffer().copy(b, o + LegOff.market);
    b.writeBigUInt64LE(l.rawBasis ?? (l.side === SIDE.FLAT ? 0n : 1_000_000n), o + LegOff.rawBasis);
    b.writeBigUInt64LE(l.entryK ?? K_ZERO, o + LegOff.entryK);
  });
  return b;
}
function mktBuf(o: { kLong?: bigint; kShort?: bigint; mark?: bigint } = {}): Buffer {
  const b = Buffer.alloc(MARKET_SIZE);
  b.writeUInt32LE(MAGIC.MARKET, 0); dex.toBuffer().copy(b, MktOff.dex);
  b.writeBigUInt64LE(o.mark ?? 100n * E6, MktOff.markPrice);
  b.writeBigUInt64LE(o.kLong ?? K_ZERO, MktOff.kLong); b.writeBigUInt64LE(o.kShort ?? K_ZERO, MktOff.kShort);
  b.writeBigUInt64LE(ADL_ONE, MktOff.adlLong); b.writeBigUInt64LE(ADL_ONE, MktOff.adlShort);
  for (const off of [MktOff.oiLong, MktOff.oiShort, MktOff.rawBasisLong, MktOff.rawBasisShort]) b.writeBigUInt64LE(1_000_000n, off);
  return b;
}
/** Stub Connection: serves account images; ANY other method (send / simulate / sign paths) throws. */
function mockConn(images: Map<string, Buffer>): { conn: Connection; calls: string[] } {
  const calls: string[] = [];
  const target = {
    getMultipleAccountsInfo: async (keys: PublicKey[]) => { calls.push("getMultipleAccountsInfo"); return keys.map((k) => { const d = images.get(b58(k)); return d ? { data: d, owner: P, lamports: 1, executable: false } : null; }); },
  };
  const conn = new Proxy(target, { get: (t, prop) => { if (prop in t) return (t as any)[prop]; if (prop === "then") return undefined; throw new Error(`stub Connection: unexpected ${String(prop)}`); } }) as unknown as Connection;
  return { conn, calls };
}
const isRefresh = (ix: TransactionInstruction) => ix.programId.equals(P) && ix.data[0] === IX.RefreshLeg;
const refreshTags = (ixs: TransactionInstruction[]) => ixs.filter(isRefresh).map((i) => `${b58(i.keys[1].pubkey)}:${b58(i.keys[2].pubkey)}`);
const trailing = (ix: TransactionInstruction, fixed: number) => ix.keys.slice(fixed).map((k) => `${b58(k.pubkey)}:${k.isSigner ? "s" : "-"}${k.isWritable ? "w" : "-"}`);
const ro = (k: PublicKey) => `${b58(k)}:--`;

// One portfolio, three open legs in portfolio order LOSER, NEUTRAL, WINNER (so winners-first must reorder):
//   mLose: long, entryK above kLong  -> loser      mFlat: short, entryK == kShort -> neutral      mWin: short, kShort above entryK -> winner
const mLose = pk(), mFlat = pk(), mWin = pk(), pfl = pk(), owner = pk(), cfg = pk(), feed = pk();
const images = () => new Map<string, Buffer>([
  [b58(pfl), pflBuf([{ market: mLose, side: SIDE.LONG, entryK: K_ZERO + 500n * KS }, { market: mFlat, side: SIDE.SHORT }, { market: mWin, side: SIDE.SHORT, entryK: K_ZERO - 300n * KS }])],
  [b58(mLose), mktBuf({ kLong: K_ZERO + 100n * KS })], [b58(mFlat), mktBuf()], [b58(mWin), mktBuf({ kShort: K_ZERO + 50n * KS })],
]);
const withdraw = () => withdrawCollateral(P, V, { portfolio: pfl, owner, destToken: tok, amount: 5n });

test("classifyLeg mirrors settleAndRefreshLeg: kSide > entryK winner (floor gain), entryK > kSide loser (ceil loss), flat / equal neutral", () => {
  const k = { kLong: K_ZERO + 10n * KS, kShort: K_ZERO - 10n * KS };
  assert.deepEqual(classifyLeg({ side: SIDE.LONG, rawBasis: 1_500_000n, entryK: K_ZERO + 7n * KS }, k), { class: "winner", pnl: 4n });   // floor(1.5e6 * 3 / 1e6)
  assert.deepEqual(classifyLeg({ side: SIDE.SHORT, rawBasis: 1_500_000n, entryK: K_ZERO - 7n * KS }, k), { class: "loser", pnl: -5n });  // ceil(1.5e6 * 3 / 1e6)
  assert.deepEqual(classifyLeg({ side: SIDE.LONG, rawBasis: 9n, entryK: K_ZERO + 10n * KS }, k), { class: "neutral", pnl: 0n });
  assert.deepEqual(classifyLeg({ side: SIDE.FLAT, rawBasis: 0n, entryK: 0n }, k), { class: "neutral", pnl: 0n });
  assert.deepEqual(classifyLeg({ side: SIDE.LONG, rawBasis: 0n, entryK: 0n }, k), { class: "neutral", pnl: 0n }, "rawBasis 0 settles nothing (Program.lean:670)");
});

test("no adapter: no crank; RefreshLeg ordered winner -> neutral -> loser; action last with every open leg's Market trailing", async () => {
  const { conn } = mockConn(images());
  const out = await buildAtomicBundle(conn, { percolator: P, action: withdraw() });
  assert.equal(out.cranks, 0);
  assert.equal(out.instructions.length, 4);
  assert.ok(out.instructions.slice(0, 3).every(isRefresh), "no crank: the bundle starts with the RefreshLegs");
  assert.ok(out.instructions.every((ix) => !ix.programId.equals(ADAPTER)));
  assert.deepEqual(refreshTags(out.instructions), [mWin, mFlat, mLose].map((m) => `${b58(m)}:${b58(pfl)}`));
  assert.deepEqual(out.legs.map((l) => l.class), ["winner", "neutral", "loser"]);
  assert.deepEqual(out.legs.map((l) => l.pnl), [350n, 0n, -400n]);
  const action = out.instructions[3];
  assert.equal(action.data[0], IX.WithdrawCollateral);
  assert.deepEqual(action.keys.slice(0, 7), withdraw().keys, "the action's fixed accounts are untouched");
  assert.deepEqual(trailing(action, 7), [ro(mLose), ro(mFlat), ro(mWin)], "trailing leg Markets are exactly what withLegRefresh appends");
});

test("same instruction SET as withLegRefresh — only the RefreshLeg order differs", async () => {
  const plain = await withLegRefresh(mockConn(images()).conn, [withdraw()], { percolator: P });
  const out = await buildAtomicBundle(mockConn(images()).conn, { percolator: P, action: withdraw() });
  assert.deepEqual(refreshTags(plain.instructions), [mLose, mFlat, mWin].map((m) => `${b58(m)}:${b58(pfl)}`), "withLegRefresh keeps portfolio leg order");
  assert.deepEqual([...refreshTags(out.instructions)].sort(), [...refreshTags(plain.instructions)].sort());
  const a = plain.instructions.at(-1)!, b = out.instructions.at(-1)!;
  assert.ok(a.data.equals(b.data));
  assert.deepEqual(a.keys, b.keys);
});

test("adapter given: the crank is instruction 0 (exactly adapterCrank), then winners before losers, then the action", async () => {
  const { conn } = mockConn(images());
  const out = await buildAtomicBundle(conn, { percolator: P, action: withdraw(), adapter: { program: ADAPTER, cfg, market: mLose, feed } });
  assert.equal(out.cranks, 1);
  assert.equal(out.instructions.length, 5);
  const crank = out.instructions[0], want = adapterCrank(ADAPTER, { cfg, market: mLose, feed, percolator: P });
  assert.ok(crank.programId.equals(ADAPTER));
  assert.deepEqual([...crank.data], [ADAPTER_IX.Crank]);
  assert.deepEqual(crank.keys, want.keys);
  assert.ok(crank.keys[3].pubkey.equals(deriveOracleAuth(ADAPTER, cfg)[0]));
  assert.deepEqual(refreshTags(out.instructions.slice(1)), [mWin, mFlat, mLose].map((m) => `${b58(m)}:${b58(pfl)}`));
  assert.equal(out.instructions[4].data[0], IX.WithdrawCollateral);
  assert.deepEqual(trailing(out.instructions[4], 7), [ro(mLose), ro(mFlat), ro(mWin)]);
  const two = await buildAtomicBundle(mockConn(images()).conn, { percolator: P, action: withdraw(), adapter: [{ program: ADAPTER, cfg, market: mLose, feed }, { program: ADAPTER, cfg: pk(), market: mWin, feed: pk() }] });
  assert.equal(two.cranks, 2);
  assert.ok(two.instructions.slice(0, 2).every((ix) => ix.programId.equals(ADAPTER)) && isRefresh(two.instructions[2]));
});

test("adapter.expectedMark: the cranked market's legs are classified at the projected post-crank K", async () => {
  // mLose's long is 400 behind at mark $100. A crank to $100.0005 lifts kLong by 500 (adl == ADL_ONE) -> the leg becomes a winner (+100).
  const out = await buildAtomicBundle(mockConn(images()).conn, { percolator: P, action: withdraw(), adapter: { program: ADAPTER, cfg, market: mLose, feed, expectedMark: 100n * E6 + 500n } });
  assert.deepEqual(out.legs.map((l) => [b58(l.market), l.class, l.pnl]), [[b58(mLose), "winner", 100n], [b58(mWin), "winner", 350n], [b58(mFlat), "neutral", 0n]]);
  // and a crank DOWN makes the neutral short on mFlat a winner, the long on mLose a deeper loser
  const down = projectOracleK({ markPrice: 100n * E6, kLong: K_ZERO, kShort: K_ZERO, oiLong: 10n, oiShort: 10n, rawBasisLong: 4n, rawBasisShort: 10n }, 100n * E6 - 3n);
  assert.deepEqual(down, { kLong: K_ZERO - 75_000n, kShort: K_ZERO + 30_000n }, "ONE net payment of diff x K_SCALE: the loser side pays ceil(oi * dK / rawBasis) = 10 * 30000 / 4, the winner side gains floor(oi * dK / rawBasis) = dK on an unreduced side");
  assert.throws(() => projectOracleK({ markPrice: 1n, kLong: 0n, kShort: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n }, 0n), RangeError);
});

test("order: 'losers-first' reverses the classes (same-market bundles), stable within a class", async () => {
  const out = await buildAtomicBundle(mockConn(images()).conn, { percolator: P, action: withdraw(), order: "losers-first" });
  assert.deepEqual(out.legs.map((l) => l.class), ["loser", "neutral", "winner"]);
});

test("Trade: both portfolios' legs are ordered across portfolios; the traded market's other legs trail the action", async () => {
  const mT = pk(), mX = pk(), mY = pk(), lp = pk(), sp = pk(), lo = pk(), so = pk();
  const img = new Map<string, Buffer>([
    [b58(lp), pflBuf([{ market: mX, side: SIDE.LONG, entryK: K_ZERO + 9n }])],   // loser (kLong == K_ZERO)
    [b58(sp), pflBuf([{ market: mY, side: SIDE.LONG, entryK: K_ZERO - 9n }])],   // winner
    [b58(mX), mktBuf()], [b58(mY), mktBuf()], [b58(mT), mktBuf()],
  ]);
  const action = trade(P, { dex, market: mT, longPortfolio: lp, longOwner: lo, shortPortfolio: sp, shortOwner: so, mode: TRADE_MODE.OPEN, qty: 10n });
  const out = await buildAtomicBundle(mockConn(img).conn, { percolator: P, action });
  assert.deepEqual(refreshTags(out.instructions), [`${b58(mY)}:${b58(sp)}`, `${b58(mX)}:${b58(lp)}`], "the short portfolio's winner goes before the long portfolio's loser");
  assert.equal(out.instructions.at(-1)!.data[0], IX.Trade);
  assert.deepEqual(trailing(out.instructions.at(-1)!, 6), [ro(mX), ro(mY)]);
});

test("TradeWithMatcher: taker + LP legs refreshed (winners first), other legs' Markets trail", async () => {
  const mT = pk(), mA = pk(), mB = pk(), taker = pk(), tOwner = pk(), lp = pk(), ctx = pk();
  const img = new Map<string, Buffer>([
    [b58(taker), pflBuf([{ market: mA, side: SIDE.SHORT, entryK: K_ZERO + 1n }])],  // loser
    [b58(lp), pflBuf([{ market: mB, side: SIDE.SHORT, entryK: K_ZERO - 1n }])],     // winner
    [b58(mA), mktBuf()], [b58(mB), mktBuf()],
  ]);
  const action = tradeWithMatcher(P, { dex, takerPortfolio: taker, taker: tOwner, lpPortfolio: lp, matcherProgram: MATCHER, matcherCtx: ctx, legs: [{ market: mT, mode: TRADE_MODE.NETTED, takerIsLong: true, maxQty: 5n }] });
  const out = await buildAtomicBundle(mockConn(img).conn, { percolator: P, action });
  assert.deepEqual(refreshTags(out.instructions), [`${b58(mB)}:${b58(lp)}`, `${b58(mA)}:${b58(taker)}`]);
  assert.deepEqual(trailing(out.instructions.at(-1)!, 7), [ro(mA), ro(mB)]);
});

test("Liquidate: the victim is never refreshed; a takeover refreshes only the liquidator's other legs", async () => {
  const mT = pk(), mO = pk(), mL1 = pk(), mL2 = pk(), victim = pk(), liqPfl = pk(), liqOwner = pk();
  const img = new Map<string, Buffer>([
    [b58(victim), pflBuf([{ market: mT, side: SIDE.LONG, entryK: K_ZERO + 99n }, { market: mO, side: SIDE.LONG }])],
    [b58(liqPfl), pflBuf([{ market: mL1, side: SIDE.LONG, entryK: K_ZERO + 2n }, { market: mL2, side: SIDE.LONG, entryK: K_ZERO - 2n }])],
    [b58(mT), mktBuf()], [b58(mO), mktBuf()], [b58(mL1), mktBuf()], [b58(mL2), mktBuf()],
  ]);
  const plain = await buildAtomicBundle(mockConn(img).conn, { percolator: P, action: liquidate(P, V, { market: mT, portfolio: victim, liquidatorToken: tok }) });
  assert.equal(plain.instructions.length, 1, "mode 0: no RefreshLeg at all");
  assert.deepEqual(trailing(plain.instructions[0], 7), [ro(mO)]);
  const take = await buildAtomicBundle(mockConn(img).conn, { percolator: P, action: liquidate(P, V, { market: mT, portfolio: victim, liquidatorToken: tok, mode: 1, liqPortfolio: liqPfl, liqOwner }) });
  assert.deepEqual(refreshTags(take.instructions), [`${b58(mL2)}:${b58(liqPfl)}`, `${b58(mL1)}:${b58(liqPfl)}`], "liquidator's winner before its loser; nothing for the victim");
  assert.equal(take.instructions.at(-1)!.data[0], IX.Liquidate);
});

test("unsigned + read-only: only getMultipleAccountsInfo is ever called; no leg -> just the action; wrong action rejected", async () => {
  const { conn, calls } = mockConn(images());
  await buildAtomicBundle(conn, { percolator: P, action: withdraw(), adapter: { program: ADAPTER, cfg, market: mLose, feed } });
  assert.deepEqual([...new Set(calls)], ["getMultipleAccountsInfo"]);
  const empty = pk();
  const none = await buildAtomicBundle(mockConn(new Map([[b58(empty), pflBuf([])]])).conn, { percolator: P, action: withdrawCollateral(P, V, { portfolio: empty, owner, destToken: tok, amount: 1n }) });
  assert.equal(none.instructions.length, 1);
  assert.deepEqual(none.legs, []);
  await assert.rejects(buildAtomicBundle(conn, { percolator: P, action: depositCollateral(P, V, { portfolio: pfl, depositor: owner, sourceToken: tok, amount: 1n }) }), /must be a percolator Trade/);
  await assert.rejects(buildAtomicBundle(conn, { percolator: pk(), action: withdraw() }), /must be a percolator Trade/);
});

test("a Market that cannot be read leaves its leg neutral instead of throwing", async () => {
  const img = images(); img.delete(b58(mWin));
  const out = await buildAtomicBundle(mockConn(img).conn, { percolator: P, action: withdraw() });
  assert.deepEqual(out.legs.map((l) => [b58(l.market), l.class]), [[b58(mFlat), "neutral"], [b58(mWin), "neutral"], [b58(mLose), "loser"]]);
});

test("refresh: caller-supplied RefreshLegs (a liquidation victim's other legs, bankrupt probes) are ordered with the rest, probes last, no duplicates", async () => {
  const mT = pk(), mW = pk(), mL = pk(), mB = pk(), victim = pk();
  const img = new Map<string, Buffer>([
    [b58(victim), pflBuf([{ market: mT, side: SIDE.LONG, entryK: K_ZERO + 99n }, { market: mB, side: SIDE.LONG, entryK: K_ZERO + 50n }, { market: mL, side: SIDE.LONG, entryK: K_ZERO + 5n }, { market: mW, side: SIDE.LONG, entryK: K_ZERO - 5n }])],
    [b58(mT), mktBuf()], [b58(mW), mktBuf()], [b58(mL), mktBuf()], [b58(mB), mktBuf()],
  ]);
  const rl = (market: PublicKey) => refreshLeg(P, { dex, market, portfolio: victim });
  const probe = new TransactionInstruction({ programId: P, keys: rl(mB).keys, data: Buffer.from([IX.RefreshLeg, 2]) });
  const out = await buildAtomicBundle(mockConn(img).conn, {
    percolator: P, action: liquidate(P, V, { market: mT, portfolio: victim, liquidatorToken: tok }), refresh: [probe, rl(mL), rl(mW)],
  });
  assert.deepEqual(out.legs.map((l) => [b58(l.market), l.class]), [[b58(mW), "winner"], [b58(mL), "loser"], [b58(mB), "probe"]]);
  assert.deepEqual([...out.instructions[2].data], [IX.RefreshLeg, 2], "the probe instruction is passed through unchanged");
  assert.equal(out.instructions.length, 4);
  assert.equal(out.instructions[3].data[0], IX.Liquidate);
  assert.deepEqual(trailing(out.instructions[3], 7), [ro(mB), ro(mL), ro(mW)], "the victim's other legs' Markets still trail the Liquidate");
  // a caller-supplied RefreshLeg that the helper would add anyway is not duplicated
  const dup = await buildAtomicBundle(mockConn(images()).conn, { percolator: P, action: withdraw(), refresh: [refreshLeg(P, { dex, market: mWin, portfolio: pfl })] });
  assert.deepEqual(refreshTags(dup.instructions), [mWin, mFlat, mLose].map((m) => `${b58(m)}:${b58(pfl)}`));
  await assert.rejects(buildAtomicBundle(mockConn(images()).conn, { percolator: P, action: withdraw(), refresh: [withdraw()] }), /RefreshLeg instructions only/);
});
