/**
 * Tight-quote keeper pieces: the Hermes STREAM parser / fallback (src/lean/pyth-stream.ts), the shared BUDGET GOVERNOR
 * (src/lean/spend-budget.ts) and the FeedWriter's FAST path (src/lean/feed-keeper.ts). No network: the stream payload
 * is the real Hermes binary of tests/lean/fixtures/pyth-real.json, connections are fakes.
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Keypair, Transaction } from "@solana/web3.js";
import { sseDataLines, parseStreamPayload, HermesStream, streamOrRestLatest, type PythTick, type TickSource } from "../../src/lean/pyth-stream.js";
import { bucketFromHistory, multiplierForLevel, SpendLedger, FeeSettler, DEFAULT_BUDGET_CONFIG, MINUTE_MS, type BudgetConfig } from "../../src/lean/spend-budget.js";
import { FeedWriter, LAMPORTS_PER_SIGNATURE } from "../../src/lean/feed-keeper.js";
import { MAGIC, ORACLE_AMM_IX } from "../../src/lean/constants.js";
import { PYTH_FEED_IDS } from "../../src/lean/pyth.js";

const FX = JSON.parse(fs.readFileSync(new URL("./fixtures/pyth-real.json", import.meta.url), "utf8"));
const PAYLOAD = JSON.stringify({ binary: { encoding: "base64", data: [FX.hermesBinary] } });

// ---------------------------------------------------------------- stream
test("sseDataLines: data lines survive arbitrary chunk boundaries; comments and blank lines are dropped", () => {
  const text = `:hello\n\ndata: {"a":1}\n\ndata:{"b":2}\r\n\r\ndata: {"c":`;
  let carry = "", lines: string[] = [];
  for (let i = 0; i < text.length; i += 7) { const r = sseDataLines(carry, text.slice(i, i + 7)); carry = r.carry; lines = lines.concat(r.lines); }
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}']);
  assert.equal(carry, 'data: {"c":');
  assert.deepEqual(sseDataLines(carry, "3}\n").lines, ['{"c":3}']);
});

test("parseStreamPayload: a real Hermes update becomes one tick per feed with the adapter's E6 scaling; junk throws", () => {
  const ticks = parseStreamPayload(PAYLOAD, 1234);
  assert.ok(ticks.length >= 1);
  const btc = ticks.find((t) => t.feedId === PYTH_FEED_IDS.BTC)!;
  assert.ok(btc, "BTC feed in the fixture");
  assert.equal(btc.recvMs, 1234);
  assert.ok(btc.priceE6 > 1_000_000_000n && btc.confE6 >= 0n && btc.publishTime > 1_700_000_000);
  assert.equal(btc.priceE6, btc.feed!.priceE6);
  assert.ok(btc.update && btc.binary && btc.binary.subarray(0, 4).toString("latin1") === "PNAU");
  assert.throws(() => parseStreamPayload("{}", 0), /unexpected payload/);
  assert.throws(() => parseStreamPayload(JSON.stringify({ binary: { data: ["AAAA"] } }), 0), /PNAU/);
});

test("HermesStream: ticks reach onTick, a silent connection is dropped by the watchdog and reconnected, secrets never logged", async () => {
  const logs: string[] = [];
  let calls = 0, auth = "";
  const enc = new TextEncoder();
  const fetchFn = (async (_url: string, init: any) => {
    calls++; auth = init.headers.Authorization;
    const first = calls === 1;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode(`data: ${PAYLOAD}\n\n`));
        if (!first) c.enqueue(enc.encode(`data: not json\n\n`));
        init.signal.addEventListener("abort", () => { try { c.error(new Error("aborted")); } catch { /* closed */ } });
        // the first connection then goes silent (never closes): only the watchdog can end it
      },
    });
    return { ok: true, status: 200, body } as any;
  }) as any;
  const s = new HermesStream({ feedIds: [PYTH_FEED_IDS.BTC], apiKey: "SECRETKEY", silenceMs: 120, fetchFn, log: (l) => logs.push(l) });
  const got: PythTick[] = [];
  s.onTick((t) => got.push(t));
  s.start();
  await new Promise((r) => setTimeout(r, 900));
  s.stop();
  assert.equal(auth, "Bearer SECRETKEY");
  assert.ok(calls >= 2, `reconnected (${calls} connections)`);
  assert.ok(got.length >= 1 && got[0].feedId === PYTH_FEED_IDS.BTC);
  assert.ok(s.stats.drops >= 1 && s.stats.parseErrors >= 1);
  assert.ok(s.fresh(PYTH_FEED_IDS.BTC, 60_000) !== null);
  assert.equal(s.fresh(PYTH_FEED_IDS.BTC, 60_000, Date.now() + 120_000), null, "an old tick is not fresh");
  assert.ok(logs.some((l) => /silent for/.test(l)), "watchdog logged");
  assert.ok(!logs.join("\n").includes("SECRETKEY"));
});

test("streamOrRestLatest: the stream serves while fresh, REST when the stream is stale / replayed / multi-feed", async () => {
  const tick = parseStreamPayload(PAYLOAD, 10_000).find((t) => t.feedId === PYTH_FEED_IDS.BTC)!;
  let cur: PythTick | null = tick;
  const src: TickSource = { stats: {} as any, onTick: () => undefined, fresh: (_f, maxAge, now = 0) => (cur && now - cur.recvMs <= maxAge ? cur : null) };
  let now = 11_000, rest = 0;
  const f = streamOrRestLatest(src, { maxStreamAgeMs: 3_000, now: () => now, rest: (async () => { rest++; return { binary: Buffer.alloc(0), update: tick.update!, fetchedMs: now }; }) as any });
  const a = await f([PYTH_FEED_IDS.BTC]);
  assert.equal(a.fetchedMs, 10_000); assert.equal(a.binary, tick.binary); assert.equal(rest, 0);
  now = 14_500;                                    // 4.5 s old: stale
  await f([PYTH_FEED_IDS.BTC]); assert.equal(rest, 1);
  now = 11_000; cur = { ...tick, update: null, binary: null };   // a replayed tick cannot be posted
  await f([PYTH_FEED_IDS.BTC]); assert.equal(rest, 2);
  cur = tick; await f([PYTH_FEED_IDS.BTC, PYTH_FEED_IDS.ETH]); assert.equal(rest, 3);
  assert.deepEqual(f.stats, { stream: 1, rest: 3 });
});

// ---------------------------------------------------------------- budget governor
const CFG: BudgetConfig = { ...DEFAULT_BUDGET_CONFIG, budgetLamports: 140_000_000, burstFrac: 0.15 };
test("multiplierForLevel: 1 on schedule, geometric in between, maxMult when drained", () => {
  const c = { levelHi: 0.6, levelLo: 0.1, maxMult: 4 };
  assert.equal(multiplierForLevel(1, c), 1); assert.equal(multiplierForLevel(0.6, c), 1);
  assert.equal(multiplierForLevel(0.1, c), 4); assert.equal(multiplierForLevel(-3, c), 4);
  assert.ok(Math.abs(multiplierForLevel(0.35, c) - 2) < 1e-9, "half way = sqrt(maxMult)");
  assert.throws(() => multiplierForLevel(0.5, { levelHi: 0.1, levelLo: 0.6, maxMult: 4 }));
});

test("bucketFromHistory: spending at the refill rate holds the level, overspending drains it and raises the trigger, a quiet spell refills", () => {
  const cap = CFG.budgetLamports * CFG.burstFrac, perMin = (CFG.budgetLamports - cap) / 1440;
  const t0 = 30_000_000;                            // minute index
  const mk = (rate: number, mins: number, from = t0) => { const m: Record<string, number> = {}; for (let i = 0; i < mins; i++) m[String(from + i)] = rate; return m; };
  const at = (min: number) => min * MINUTE_MS;
  const none = bucketFromHistory({}, at(t0), CFG);
  assert.equal(none.tokens, cap); assert.equal(none.multiplier, 1); assert.equal(none.exhausted, false);
  const steady = bucketFromHistory(mk(perMin, 600), at(t0 + 600), CFG);
  assert.ok(steady.level > 0.95 && steady.multiplier === 1, `steady level ${steady.level}`);
  // 3x the sustainable rate: the bucket (3.6 h of budget) is gone in ~1.5 h
  const hot = bucketFromHistory(mk(3 * perMin, 60), at(t0 + 60), CFG);
  assert.ok(hot.level < 0.6 && hot.multiplier > 1 && hot.multiplier < 4, `hot level ${hot.level} x${hot.multiplier}`);
  const drained = bucketFromHistory(mk(3 * perMin, 240), at(t0 + 240), CFG, 20_000_000);
  assert.ok(drained.tokens < 0 && drained.multiplier === 4 && drained.exhausted);
  // after the burst: a quiet 4 h refills it completely
  const quiet = bucketFromHistory(mk(3 * perMin, 120), at(t0 + 120 + 240), CFG);
  assert.ok(quiet.level > 0.9 && quiet.multiplier === 1);
  // HARD bound: whatever the pattern, while the level stays >= 0 any 24 h of history spends <= the budget
  const day = bucketFromHistory(mk(perMin + cap / 1440, 1440), at(t0 + 1440), CFG);
  assert.ok(day.spent24h <= CFG.budgetLamports + 1 && day.tokens >= -1, `24h spend ${day.spent24h} tokens ${day.tokens}`);
  assert.ok(Math.abs(day.projectedPerDay / ((perMin + cap / 1440) * 1440) - 1) < 0.03, "last-hour rate projected to a day");
  // the reserve for mandatory writes switches MOVE writes off before the bucket is empty
  const nearEmpty = bucketFromHistory({ [String(t0)]: cap - 100_000 }, at(t0), CFG, 22_000_000);
  assert.ok(nearEmpty.tokens > 0 && nearEmpty.exhausted, "tokens below the 30-minute mandatory reserve");
});

test("SpendLedger: two keepers share one budget through per-keeper files; restart keeps the history; corrections and refunds apply", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "budget-test-"));
  let now = 30_000_000 * MINUTE_MS;
  const logs: string[] = [];
  const mk = (id: string) => new SpendLedger({ dir, id, config: { budgetLamports: 1_000_000, burstFrac: 0.2 }, mandatoryLamportsPerDay: 100_000, now: () => now, log: (l) => logs.push(l), peerCacheMs: 0 });
  const btc = mk("BTC"), eth = mk("ETH");
  assert.equal(btc.snapshot().keepers, 2);
  btc.charge("feed-move", 60_000, 12); btc.flush(true);
  eth.charge("feed-move", 60_000, 12); eth.flush(true);
  const s = btc.snapshot();
  assert.equal(s.spent24h, 120_000, "both keepers' spend is visible to each");
  assert.equal(eth.snapshot().spent24h, 120_000);
  assert.equal(s.capacity, 200_000); assert.ok(Math.abs(s.level - 0.4) < 1e-9);
  assert.ok(s.multiplier > 1 && !s.exhausted);
  assert.equal(s.mandatoryPerDay, 200_000);
  assert.ok(logs.some((l) => /ahead of schedule/.test(l)));
  // ETH burns the rest: BTC sees the exhaustion without spending anything itself
  eth.charge("feed-move", 79_000, 16); eth.flush(true);
  const ex = btc.snapshot();
  assert.ok(ex.exhausted && ex.multiplier === DEFAULT_BUDGET_CONFIG.maxMult, `tokens ${ex.tokens} reserve ${ex.reserve}`);
  assert.ok(logs.some((l) => /ALARM BUDGET EXHAUSTED/.test(l)));
  // a measured-fee correction and a refund (transaction never landed)
  eth.charge("feed-move", -5_000, -1); eth.flush(true);
  assert.equal(btc.snapshot().spent24h, 194_000);
  // restart: a new ledger for the same id resumes from its file
  const btc2 = mk("BTC");
  assert.equal(btc2.totals.lamports, 60_000); assert.equal(btc2.snapshot().spent24h, 194_000);
  // a day later everything has rolled off and the bucket is full again
  now += 26 * 60 * MINUTE_MS;
  const later = btc2.snapshot();
  assert.equal(later.spent24h, 0); assert.ok(later.level > 0.99 && !later.exhausted);
  assert.match(btc2.line(71), /budget 0\.00100 SOL\/day \(\$0\.07\) shared by 2 keeper\(s\)/);
  // dry mode never touches the directory
  const dry = new SpendLedger({ dir: path.join(dir, "nope"), id: "X", memoryOnly: true });
  dry.charge("k", 5_000);
  assert.equal(fs.existsSync(path.join(dir, "nope")), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("FeeSettler: the estimate is replaced by the measured meta.fee; a transaction that never lands is refunded", async () => {
  let now = 30_000_000 * MINUTE_MS;
  const ledger = new SpendLedger({ dir: "unused", id: "T", memoryOnly: true, now: () => now });
  const fees: Record<string, number | null> = { a: 5_000, b: 15_000, c: null };
  const conn = { getTransaction: async (sig: string) => (fees[sig] === null ? null : { meta: { fee: fees[sig] } }) } as any;
  const st = new FeeSettler({ conn, ledger, now: () => now, maxTries: 2, retryMs: 10 });
  for (const sig of ["a", "b", "c"]) { ledger.charge("feed-move", 5_000, 1, now); st.add(sig, "feed-move", 5_000, now); }
  assert.equal(ledger.totals.lamports, 15_000);
  for (let i = 0; i < 4; i++) { now += 2_000; await st.pump(); }
  assert.deepEqual({ settled: st.stats.settled, notLanded: st.stats.notLanded, pending: st.stats.pending }, { settled: 2, notLanded: 1, pending: 0 });
  assert.equal(ledger.totals.lamports, 20_000, "5,000 + 15,000 measured, the third refunded");
  assert.equal(ledger.totals.txs, 2);
  assert.match(st.line(), /2 landed txs: 20000 lamports actual vs 10000 estimated; 1 never landed/);
});

// ---------------------------------------------------------------- FeedWriter fast path
const P = 60_000_000_000n;
function fakeConn(feedPrice: bigint, publishSlot: bigint, slotNow: number) {
  const data = Buffer.alloc(64);
  data.writeUInt32LE(MAGIC.FEED, 0); data.writeBigUInt64LE(feedPrice, 8); data.writeBigUInt64LE(publishSlot, 24);
  const sent: Transaction[] = [];
  let reads = 0, failNext = false;
  return {
    conn: {
      getAccountInfoAndContext: async () => { reads++; return { context: { slot: slotNow }, value: { data } }; },
      getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 }),
      sendRawTransaction: async (raw: Buffer) => { sent.push(Transaction.from(raw)); return `sig${sent.length}`; },
      getSignatureStatuses: async () => { const err = failNext ? { InstructionError: [2, { Custom: 602 }] } : null; failNext = false; return { value: [{ err, confirmationStatus: "processed", slot: slotNow }] }; },
      onAccountChange: () => 1,
    } as any,
    sent, reads: () => reads, failOnce: () => { failNext = true; },
  };
}
const mk = (conn: any, logs: string[], o: Partial<ConstructorParameters<typeof FeedWriter>[0]> = {}) => {
  const k = Keypair.generate();
  return new FeedWriter({ conn, feedProgram: Keypair.generate().publicKey, feed: Keypair.generate().publicKey, authority: k, payer: k, maxFeedAge: 150n, floorBps: 6n, live: true, moveBps: 2, log: (l) => logs.push(l), ...o });
};
const bps = (n: number) => P + (P * BigInt(Math.round(n * 100))) / 1_000_000n;

test("FeedWriter fast path: decides from cached state with no read, writes on move / heartbeat, queues behind an in-flight write", async () => {
  const logs: string[] = [], f = fakeConn(P, 990n, 1_000);
  let nowMs = 1_000_000;
  const sentInfo: any[] = [];
  const w = mk(f.conn, logs, { now: () => nowMs, onSent: (i) => sentInfo.push(i) });
  assert.equal(await w.onPrice({ price: bps(5), recvMs: nowMs }), null, "no market state yet: the fast path does not guess");
  assert.equal(w.stats.fastSkippedState, 1);
  await w.afterTick({ mark: P, maxMoveBps: 100n, spot: P, hold: null, slot: 1_000n, pushed: false });   // slow path primes mark / slot / feed
  const reads = f.reads();
  assert.equal((await w.onPrice({ price: bps(1.5), recvMs: nowMs }))!.reason, "fresh");
  const d = await w.onPrice({ price: bps(2.5), recvMs: nowMs });
  assert.equal(d!.reason, "move");
  assert.equal(f.reads(), reads, "no account read in front of a fast write");
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].signatures.length, 1, "oracle key pays: one signature");
  assert.deepEqual(sentInfo.map((i) => [i.reason, i.lamports]), [["move", LAMPORTS_PER_SIGNATURE]]);
  // the write is the new reference: the same price again is fresh, and the publishSlot never runs ahead of the chain
  assert.equal((await w.onPrice({ price: bps(2.5), recvMs: nowMs }))!.reason, "fresh");
  const pub = f.sent[0].instructions[1].data.readBigUInt64LE(24);
  assert.equal(pub, 1_000n);
  nowMs = 1_000_000 + 9_000;                             // market state 9 s old: still usable; estimate = 1000 + 20 slots
  assert.equal((await w.onPrice({ price: bps(2.6), recvMs: nowMs }))!.reason, "fresh");
  nowMs = 1_000_000 + 11_000;                            // older than maxStateAgeMs: refuse to decide
  assert.equal(await w.onPrice({ price: bps(9), recvMs: nowMs }), null);
  assert.ok(w.stats.fastWrites === 1 && w.latency.toLand.length === 1);
  assert.match(w.costLine(), /fast path 1 writes/);
});

test("FeedWriter governor: the budget multiplier raises the move trigger, exhaustion stops MOVE writes but never heartbeats, the safe bound alarms", async () => {
  const logs: string[] = [], f = fakeConn(P, 1_000n, 1_000);
  let g = { multiplier: 1, exhausted: false }, nowMs = 5_000_000;
  const w = mk(f.conn, logs, { now: () => nowMs, governor: () => g, safeMoveBps: 3 });
  const prime = () => w.afterTick({ mark: P, maxMoveBps: 100n, spot: P, hold: null, slot: 1_000n, pushed: false });
  await prime();
  g = { multiplier: 2, exhausted: false };
  assert.deepEqual(w.trigger(), { moveBps: 4, exhausted: false });
  assert.equal((await w.onPrice({ price: bps(3), recvMs: nowMs }))!.reason, "fresh", "3 bps < 2 x 2 bps");
  assert.equal((await w.onPrice({ price: bps(4.2), recvMs: nowMs }))!.write, true);
  assert.ok(logs.some((l) => /ALARM feed: the budget governor raised the move trigger to 4\.00 bps > the safe bound 3 bps/.test(l)));
  g = { multiplier: 4, exhausted: true };
  const before = f.sent.length;
  const skipped = await w.onPrice({ price: bps(30), recvMs: nowMs });
  assert.equal(skipped!.write, false); assert.equal(f.sent.length, before);
  assert.ok(logs.some((l) => /budget exhausted -> MOVE writes are OFF/.test(l)) && w.stats.budgetSkips === 1);
  // heartbeat still goes out while exhausted (slow path sees an old feed)
  const f2 = fakeConn(P, 1_000n, 1_120), w2 = mk(f2.conn, logs, { now: () => nowMs, governor: () => g });
  assert.equal((await w2.afterTick({ mark: P, maxMoveBps: 100n, spot: P, hold: null, slot: 1_120n, pushed: false }))!.reason, "heartbeat");
  assert.equal(f2.sent.length, 1);
  // a governor that throws must never stop the feed
  const w3 = mk(fakeConn(P, 1_000n, 1_000).conn, logs, { governor: () => { throw new Error("boom"); } });
  assert.deepEqual(w3.trigger(), { moveBps: 2, exhausted: false });
});

test("FeedWriter vol booking: a move write carries an OracleAmm op 2 quote; if that quote fails the feed is rewritten alone at once", async () => {
  const logs: string[] = [], f = fakeConn(P, 1_000n, 1_000);
  const book = { matcherProgram: Keypair.generate().publicKey, ctx: Keypair.generate().publicKey, lpPortfolio: Keypair.generate().publicKey, marketId: 1n };
  const w = mk(f.conn, logs, { book });
  await w.afterTick({ mark: P, maxMoveBps: 100n, spot: P, hold: null, slot: 1_000n, pushed: false });
  await w.onPrice({ price: bps(3), recvMs: Date.now() });
  assert.equal(f.sent.length, 1);
  const ixs = f.sent[0].instructions;
  assert.equal(ixs.length, 3, "compute budget + feed write + quote");
  assert.ok(ixs[2].programId.equals(book.matcherProgram) && ixs[2].data[0] === ORACLE_AMM_IX.Quote);
  assert.equal(f.sent[0].signatures.length, 1, "the booking adds no signature = no fee");
  assert.equal(ixs[2].data.readBigUInt64LE(32 + 32), bps(3), "the quote's mark is the price just written (never outside the band)");
  assert.equal(w.bookStats.booked, 1);
  // the booking quote fails on-chain: the same price goes out again WITHOUT it
  f.failOnce();
  await w.onPrice({ price: bps(6), recvMs: Date.now() });
  assert.equal(f.sent.length, 3);
  assert.equal(f.sent[1].instructions.length, 3); assert.equal(f.sent[2].instructions.length, 2);
  assert.equal(f.sent[2].instructions[1].data.readBigUInt64LE(8), bps(6));
  assert.equal(w.bookStats.failed, 1); assert.equal(w.stats.failures, 0);
});

test("FeedWriter guard: an unconfirmed price is written WITH a confidence band (never refused by the budget), the slow path leaves it alone, a confirmed price clears it", async () => {
  const logs: string[] = [], f = fakeConn(P, 1_000n, 1_000);
  let nowMs = 9_000_000;
  const w = mk(f.conn, logs, { now: () => nowMs, governor: () => ({ multiplier: 4, exhausted: true }) });
  const prime = (o: any = {}) => w.afterTick({ mark: P, maxMoveBps: 100n, spot: P, hold: null, slot: 1_000n, pushed: false, ...o });
  await prime();
  const band = (P * 55n) / 10_000n;
  assert.equal((await w.onPrice({ price: bps(55), recvMs: nowMs, conf: band }))!.write, true, "guard write goes out although the budget is exhausted");
  assert.equal(f.sent.length, 1);
  const d0 = f.sent[0].instructions[1].data;
  assert.equal(d0.readBigUInt64LE(8), bps(55)); assert.equal(d0.readBigUInt64LE(16), band, "conf = the disagreement");
  assert.ok(logs.some((l) => /ALARM feed GUARD/.test(l)));
  // same disagreement again: nothing new to write; a hold-price heartbeat/move from the slow path is suppressed
  assert.equal((await w.onPrice({ price: bps(55), recvMs: nowMs, conf: band }))!.write, false);
  assert.equal((await prime({ spot: null, hold: P }))!.write, false, "the slow path does not overwrite an active guard");
  assert.equal(f.sent.length, 1);
  nowMs += 8_500;                                   // re-asserted after GUARD_REFRESH_MS
  await prime({ spot: null, hold: P });
  assert.equal((await w.onPrice({ price: bps(55), recvMs: nowMs, conf: band }))!.write, true);
  // confirmed (conf 0) at the same price: the band is removed at once even though the price did not move
  const cleared = await w.onPrice({ price: bps(55), recvMs: nowMs });
  assert.equal(cleared!.write, true);
  assert.equal(f.sent[f.sent.length - 1].instructions[1].data.readBigUInt64LE(16), 0n);
  assert.ok(logs.some((l) => /feed guard cleared/.test(l)) && w.stats.guardWrites === 3);
});

test("FeedWriter vol booking on an e3e534d matcher: RefreshLeg(dex, market, LP) rides in front of the quote while the LP holds a leg", async () => {
  const logs: string[] = [], f = fakeConn(P, 1_000n, 1_000);
  const perc = Keypair.generate().publicKey, dex = Keypair.generate().publicKey, market = Keypair.generate().publicKey;
  const book = { matcherProgram: Keypair.generate().publicKey, ctx: Keypair.generate().publicKey, lpPortfolio: Keypair.generate().publicKey, marketId: 1n, refreshLp: { percolator: perc, dex, market } };
  const w = mk(f.conn, logs, { book });
  await w.afterTick({ mark: P, maxMoveBps: 100n, spot: P, hold: null, slot: 1_000n, pushed: false });
  // LP flat on this market (the default until told otherwise): no RefreshLeg (it would fail legNotFound)
  await w.onPrice({ price: bps(3), recvMs: Date.now() });
  assert.equal(f.sent[0].instructions.length, 3, "compute budget + feed write + quote");
  // LP holds a leg: [budget, feed write, RefreshLeg, quote], still ONE signature
  w.setLpLeg(true);
  await w.onPrice({ price: bps(6), recvMs: Date.now() });
  const ixs = f.sent[1].instructions;
  assert.equal(ixs.length, 4);
  assert.ok(ixs[2].programId.equals(perc) && ixs[2].data[0] === 10, "core op 10 RefreshLeg");
  assert.deepEqual(ixs[2].keys.map((k) => k.pubkey.toBase58()), [dex, market, book.lpPortfolio].map((k) => k.toBase58()));
  assert.ok(ixs[2].keys.every((k) => k.isWritable && !k.isSigner));
  assert.ok(ixs[3].programId.equals(book.matcherProgram) && ixs[3].data[0] === ORACLE_AMM_IX.Quote);
  assert.equal(f.sent[1].signatures.length, 1);
  // without refreshLp (b8cca72 matcher) the LP state changes nothing
  const f2 = fakeConn(P, 1_000n, 1_000), w2 = mk(f2.conn, logs, { book: { ...book, refreshLp: undefined } });
  await w2.afterTick({ mark: P, maxMoveBps: 100n, spot: P, hold: null, slot: 1_000n, pushed: false });
  w2.setLpLeg(true);
  await w2.onPrice({ price: bps(3), recvMs: Date.now() });
  assert.equal(f2.sent[0].instructions.length, 3);
});
