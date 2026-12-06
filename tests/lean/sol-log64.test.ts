/** `decodeSolLog64` (src/lean/events.ts) against REAL mainnet logMessages (fixtures/sol-log64-mainnet.json, captured read-only
 *  from the round-4 program) plus synthetic lines for the tags that have not been emitted on mainnet yet, and malformed input. */
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { decodeSolLog64, EvtTag, EVT_EPOCH_START, EVT_SUBMIT_BID, EVT_SETTLE_EPOCH, EVT_CLAIM_QUOTE, SOL_LOG64_EVENTS } from "../../src/lean/events.js";

const PERC = "EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB";
const REWARD = "CH9WNijiS9p6bKfSEgpHXujAJuxUJ29rgynZuZst9Utv";
const FIX: { transactions: { signature: string; slot: number; logMessages: string[] }[] } =
  JSON.parse(fs.readFileSync(new URL("./fixtures/sol-log64-mainnet.json", import.meta.url), "utf8"));
const tx = (sigPrefix: string) => { const t = FIX.transactions.find((x) => x.signature.startsWith(sigPrefix)); assert.ok(t, `fixture ${sigPrefix}`); return t!; };

test("tag table: the 17 tags the pinned sources emit (core, reward module, v2 insurance module), under the program's own identifiers", () => {
  assert.deepEqual(EvtTag, { oracle: 1, trade: 2, liquidate: 3, deposit: 4, withdraw: 5, forceClose: 6, resolve: 7, sweepSurplus: 8, claimReward: 9 });
  assert.deepEqual([EVT_EPOCH_START, EVT_SUBMIT_BID, EVT_SETTLE_EPOCH, EVT_CLAIM_QUOTE], [41, 42, 43, 44]);
  assert.deepEqual(Object.keys(SOL_LOG64_EVENTS).map(Number).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 41, 42, 43, 44, 51, 52, 53, 54]);
});

test("mainnet fixture: oracle crank (tag 1) — exact runtime line `Program log: 0x1, 0x6, 0x62901fd4, 0x0, 0x4a4`", () => {
  const t = tx("3cuc4AqrCt");
  assert.ok(t.logMessages.includes("Program log: 0x1, 0x6, 0x62901fd4, 0x0, 0x4a4"));
  const ev = decodeSolLog64(t.logMessages);
  assert.equal(ev.length, 1);
  assert.deepEqual(ev[0], {
    tag: 1n, name: "oracle", args: [6n, 0x62901fd4n, 0n, 0x4a4n],
    fields: { marketId: 6n, newPrice: 1_653_612_500n, fundSign: 0n, fundE6: 1188n },
    program: PERC, logIndex: t.logMessages.indexOf("Program log: 0x1, 0x6, 0x62901fd4, 0x0, 0x4a4"),
  });
});

test("mainnet fixture: TradeWithMatcher (tag 2) — packed (marketId << 8) | mode is unpacked; the event belongs to percolator, not the matcher CPI", () => {
  const ev = decodeSolLog64(tx("fLUq58E3L7").logMessages);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].name, "trade");
  assert.equal(ev[0].program, PERC, "logged after the matcher CPI returned, so the emitting program is percolator again");
  assert.deepEqual(ev[0].fields, { marketIdMode: 0x601n, marketId: 6n, mode: 1n, qty: 7200n, execPrice: 0x61ae868fn, markPrice: 0x61ff5184n });
});

test("mainnet fixtures: deposit (4), deposit + trade in one tx (4, 2), withdraw (5), and transactions without events", () => {
  const dep = decodeSolLog64(tx("3qjiWgskdP").logMessages);
  assert.deepEqual(dep.map((e) => [e.name, e.fields]), [["deposit", { portfolioId: 10n, amount: 393_024n, newCapital: 84_110_632n }]]);
  const both = decodeSolLog64(tx("Sb3ZZpwkYS").logMessages);
  assert.deepEqual(both.map((e) => e.name), ["deposit", "trade"]);
  assert.deepEqual(both[1].fields, { marketIdMode: 0x100n, marketId: 1n, mode: 0n, qty: 150n, execPrice: 0xdcefd8267n, markPrice: 0xdc7ef34fcn });
  assert.ok(both[0].logIndex < both[1].logIndex);
  const wd = decodeSolLog64(tx("62YCh6fyyH").logMessages);
  assert.deepEqual(wd.map((e) => [e.name, e.fields, e.program]), [["withdraw", { portfolioId: 2n, amount: 10_000n, newCapital: 10_806_251n }, PERC]]);
  assert.deepEqual(decodeSolLog64(tx("3coQguRFha").logMessages), []);
  assert.deepEqual(decodeSolLog64(tx("3LMivY7zBk").logMessages), [], "a reward-module tx that logs no event");
});

test("every fixture transaction decodes without throwing, and only tags 1/2/4/5 occur in them", () => {
  const tags = new Set<bigint>();
  for (const t of FIX.transactions) for (const e of decodeSolLog64(t.logMessages)) { tags.add(e.tag); assert.equal(e.program, PERC); assert.ok(e.name && e.fields); }
  assert.deepEqual([...tags].sort(), [1n, 2n, 4n, 5n]);
});

test("SYNTHETIC lines (same runtime format) for the tags not seen on mainnet: 3, 6, 7, 8, 9 and the reward module's 41-44", () => {
  const wrap = (prog: string, lines: string[]) => [`Program ${prog} invoke [1]`, ...lines, `Program ${prog} consumed 1 of 2 compute units`, `Program ${prog} success`];
  const core = decodeSolLog64(wrap(PERC, [
    "Program log: 0x3, 0x601, 0x10, 0x20, 0x0",       // liquidate: market 6, mode 1 (takeover)
    "Program log: 0x6, 0x2, 0x64, 0x3e8, 0x1c5a0000", // forceClose
    "Program log: 0x7, 0x2, 0x5, 0x9, 0x0",           // resolve
    "Program log: 0x8, 0x1f4, 0x0, 0x0, 0x0",         // sweepSurplus
    "Program log: 0x9, 0x1, 0x10160, 0x0, 0x0",       // claimReward
  ]));
  assert.deepEqual(core.map((e) => [e.name, e.fields]), [
    ["liquidate", { marketIdMode: 0x601n, marketId: 6n, mode: 1n, rawClose: 16n, liqFee: 32n, shortfall: 0n }],
    ["forceClose", { marketId: 2n, closedQty: 100n, remainingOiLong: 1000n, slot: 0x1c5a0000n }],
    ["resolve", { marketId: 2n, resolvedNum: 5n, resolvedDen: 9n }],
    ["sweepSurplus", { sweepAmt: 500n, remainingSurplus: 0n }],
    ["claimReward", { marketId: 1n, claimAmt: 65_888n, remainingReward: 0n }],
  ]);
  // StartEpoch CPIs into percolator ClaimReward: tag 9 belongs to percolator (depth 2), tag 41 to the reward module (depth 1)
  const rew = decodeSolLog64([
    `Program ${REWARD} invoke [1]`, `Program ${PERC} invoke [2]`, "Program log: 0x9, 0x1, 0x10160, 0x0, 0x0", `Program ${PERC} success`,
    "Program log: 0x29, 0x3, 0x10160, 0x2710, 0x1c5a0100", `Program ${REWARD} success`,
    `Program ${REWARD} invoke [1]`, "Program log: 0x2a, 0x3, 0x64, 0xc8, 0x12c", `Program ${REWARD} success`,
    `Program ${REWARD} invoke [1]`, "Program log: 0x2b, 0x3, 0x10000, 0x12c, 0xf4240", `Program ${REWARD} success`,
    `Program ${REWARD} invoke [1]`, "Program log: 0x2c, 0x3, 0xc8, 0xaaaa, 0xaaaa", `Program ${REWARD} success`,
  ]);
  assert.deepEqual(rew.map((e) => [e.name, e.program]), [["claimReward", PERC], ["EVT_EPOCH_START", REWARD], ["EVT_SUBMIT_BID", REWARD], ["EVT_SETTLE_EPOCH", REWARD], ["EVT_CLAIM_QUOTE", REWARD]]);
  assert.deepEqual(rew[1].fields, { epochId: 3n, quotePot: 65_888n, virtBids: 10_000n, endSlot: 0x1c5a0100n });
  assert.deepEqual(rew[2].fields, { epochId: 3n, received: 100n, receiptAmount: 200n, totalBids: 300n });
  assert.deepEqual(rew[3].fields, { epochId: 3n, quotePaid: 65_536n, totalBids: 300n, nextRateE6: 1_000_000n });
  assert.deepEqual(rew[4].fields, { epochId: 3n, bidAmount: 200n, payout: 0xaaaan, claimedQuote: 0xaaaan });
  // program filter (string, PublicKey, or a list)
  const all = [...wrap(PERC, ["Program log: 0x4, 0x1, 0x2, 0x3, 0x0"]), ...wrap(REWARD, ["Program log: 0x2a, 0x1, 0x2, 0x3, 0x4"]), ...wrap("11111111111111111111111111111111", ["Program log: 0x1, 0x2, 0x3, 0x4, 0x5"])];
  assert.deepEqual(decodeSolLog64(all).map((e) => e.name), ["deposit", "EVT_SUBMIT_BID", "oracle"], "unfiltered: ANY program's five-hex line decodes — use the filter");
  assert.deepEqual(decodeSolLog64(all, { program: PERC }).map((e) => e.name), ["deposit"]);
  assert.deepEqual(decodeSolLog64(all, { program: new PublicKey(REWARD) }).map((e) => e.name), ["EVT_SUBMIT_BID"]);
  assert.deepEqual(decodeSolLog64(all, { program: [PERC, new PublicKey(REWARD)] }).length, 2);
});

test("unknown tag: returned raw (name / fields null); u64::MAX round-trips as bigint", () => {
  const ev = decodeSolLog64(["Program log: 0x63, 0xffffffffffffffff, 0x0, 0x1, 0x2", "Program log: 0xffffffffffffffff, 0x0, 0x0, 0x0, 0x0"]);
  assert.deepEqual(ev[0], { tag: 99n, name: null, args: [0xffffffffffffffffn, 0n, 1n, 2n], fields: null, program: null, logIndex: 0 });
  assert.equal(ev[1].tag, 2n ** 64n - 1n);
  assert.equal(ev[1].name, null);
});

test("malformed / unrelated lines are skipped and nothing ever throws", () => {
  const junk: unknown[] = [
    "", "Program log: ", "Program log: hello", "Program log: 0x1, 0x2, 0x3, 0x4", "Program log: 0x1, 0x2, 0x3, 0x4, 0x5, 0x6",
    "Program log: 0x1,0x2,0x3,0x4,0x5", "Program log: 0x1, 0x2, 0x3, 0x4, 0x5 ", " Program log: 0x1, 0x2, 0x3, 0x4, 0x5",
    "Program log: 1, 2, 3, 4, 5", "Program log: 0x1, 0x2, 0x3, 0x4, 0xzz", "Program log: 0X1, 0x2, 0x3, 0x4, 0x5", "Program log: 0x1, 0x2, 0x3, 0x4, 0xAB",
    "Program log: 0x, 0x2, 0x3, 0x4, 0x5", "Program log: 0x1, 0x2, 0x3, 0x4, 0x10000000000000000" /* 17 hex digits: not a u64 */,
    "Program data: 0x1, 0x2, 0x3, 0x4, 0x5", "Program log: -0x1, 0x2, 0x3, 0x4, 0x5", "Log truncated",
    "Program EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB invoke [x]", "Program  invoke [1]", "Program log: invoke [1]",
    "Program EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB failed: custom program error: 0x6b",
    null, undefined, 42, {}, ["Program log: 0x1, 0x2, 0x3, 0x4, 0x5"],
  ];
  assert.deepEqual(decodeSolLog64(junk as string[]), []);
  assert.deepEqual(decodeSolLog64([]), []);
  assert.deepEqual(decodeSolLog64(null), []);
  assert.deepEqual(decodeSolLog64(undefined), []);
  assert.deepEqual(decodeSolLog64("Program log: 0x1, 0x2, 0x3, 0x4, 0x5" as unknown as string[]), []);
  // a valid line between junk still decodes; truncated logs (no invoke line) give program null; a filter then drops it
  const mixed = [...(junk as string[]), "Program log: 0x5, 0x2, 0x2710, 0xa4e3eb, 0x0"];
  const ev = decodeSolLog64(mixed);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].name, "withdraw");
  assert.equal(ev[0].program, null);
  assert.deepEqual(decodeSolLog64(mixed, { program: PERC }), []);
});

test("invoke stack: nested CPI, failed inner program, and depth resync on partial logs", () => {
  const A = PERC, B = REWARD;
  const ev = decodeSolLog64([
    `Program ${A} invoke [1]`, `Program ${B} invoke [2]`, "Program log: 0x2a, 0x1, 0x1, 0x1, 0x1",
    `Program ${B} failed: custom program error: 0x1`, "Program log: 0x4, 0x1, 0x1, 0x1, 0x0", `Program ${A} failed: custom program error: 0x1`,
    "Program log: 0x4, 0x9, 0x9, 0x9, 0x0",                               // outside any invoke
    `Program ${B} invoke [3]`, "Program log: 0x2a, 0x2, 0x2, 0x2, 0x2",   // logs cut before this line: depth 3 with an unknown parent
    `Program ${A} invoke [1]`, "Program log: 0x4, 0x3, 0x3, 0x3, 0x0",    // a new top-level invoke resets the stack
  ]);
  assert.deepEqual(ev.map((e) => e.program), [B, A, null, B, A]);
});
