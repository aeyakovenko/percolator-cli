/** Round-6 migration: the pure gates and sizes of src/lean/r6-plan.ts. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STATUS, DEAD_INS_SHARES, upgradeGate, sealBroken, r6Target, keeperGate, lpKeepWhileOpen, isqrt, maxNetBid, potNextStep, potPlan,
  rewardVirtBids, rewardPayout, rewardNextReserveRate, quoteValueInTarget, REWARD_MIN_RATE_E6, EPOCH_RENT_LAMPORTS,
} from "../../src/lean/index.js";

const US = "A3Mu2nQdjJXhJkuUDBbF2BdvgDs5KodNE9XsetXNMrCK", THEM = "3fwMAkQsGuVdTupPN92RayWBhNg2n5zCJVSc15Q3TgMt";
const pool = (symbol: string, marketStatus: number, poolTotalShares = DEAD_INS_SHARES) => ({ symbol, marketStatus, poolTotalShares, insFronted: 0n });

test("upgradeGate: only resolved / wound-down markets with nothing but the dead shares pass", () => {
  const pools = ["BTC", "ETH", "BTC0", "ETH0"].map((s) => pool(s, STATUS.RESOLVED));
  const empty = [{ address: "r1", pool: "p1", owner: US, shares: 0n }];
  assert.equal(upgradeGate(pools, empty, new Set([US])).ok, true);
  assert.equal(upgradeGate([pool("X", STATUS.WINDDOWN)], [], new Set([US])).ok, true);
  // one market still ACTIVE: the 8dc1bbe module would keep taking deposits into a pool that cannot pay
  const g1 = upgradeGate([...pools.slice(1), pool("BTC", STATUS.ACTIVE)], empty, new Set([US]));
  assert.equal(g1.ok, false); assert.match(g1.problems[0], /BTC: the market is still ACTIVE/);
  // our own receipt not withdrawn yet
  const g2 = upgradeGate(pools, [{ address: "r1", pool: "p1", owner: US, shares: 555_729_000n }], new Set([US]));
  assert.equal(g2.ok, false); assert.equal(g2.ourShares, 555_729_000n); assert.equal(g2.foreignShares, 0n);
  // a third party inside: never upgrade over it
  const g3 = upgradeGate(pools, [{ address: "r9", pool: "p1", owner: THEM, shares: 5_000_000n }], new Set([US]));
  assert.equal(g3.ok, false); assert.equal(g3.foreignShares, 5_000_000n); assert.match(g3.problems.join(" "), /THIRD-PARTY receipt r9/);
  // shares in the pool that no scanned receipt explains (a receipt the scan missed) also stop it
  const g4 = upgradeGate([pool("ETH", STATUS.RESOLVED, DEAD_INS_SHARES + 1n)], [], new Set([US]));
  assert.equal(g4.ok, false); assert.match(g4.problems[0], /1 more than the 1000 dead shares/);
});

test("sealBroken: a share that got into an OLD pool is found; a new 3-seed pool's shares are not its business", () => {
  const oldPools = new Set(["p1", "p2"]);
  assert.deepEqual(sealBroken([pool("BTC", STATUS.RESOLVED)], [{ address: "n1", pool: "newPool", owner: THEM, shares: 9n }], oldPools), []);
  assert.equal(sealBroken([pool("BTC", STATUS.RESOLVED)], [{ address: "r9", pool: "p2", owner: THEM, shares: 9n }], oldPools).length, 1);
  assert.equal(sealBroken([pool("BTC", STATUS.RESOLVED, DEAD_INS_SHARES + 7n)], [], oldPools).length, 1);
});

test("r6Target: everything that came back over 10 targets, down to the cent; nothing when nothing came back", () => {
  assert.deepEqual(r6Target(4_446_123_456n), { target: 444_610_000n, used: 4_446_100_000n, left: 23_456n });
  assert.deepEqual(r6Target(0n), { target: 0n, used: 0n, left: 0n });
  assert.deepEqual(r6Target(-5n), { target: 0n, used: 0n, left: 0n });
  const t = r6Target(6_948_000_001n); assert.ok(t.used <= 6_948_000_001n && t.left < 100_000n);
});

test("keeperGate: a live keeper lock or a missing pause file refuses the wait", () => {
  const rows = [{ symbol: "BTC", market: "M1", lockPid: 42, lockAlive: true }, { symbol: "ETH", market: "M2", lockPid: 7, lockAlive: false }, { symbol: "BTC0", market: "M3", lockPid: null, lockAlive: false }];
  const p = keeperGate(rows, "/h/.pause", false, "/tmp");
  assert.equal(p.length, 2); assert.match(p[0], /BTC: a quote keeper is RUNNING on M1 \(pid 42/); assert.match(p[1], /touch \/h\/\.pause/);
  assert.deepEqual(keeperGate(rows.slice(1), "/h/.pause", true, "/tmp"), []);
});

test("lpKeepWhileOpen: 110 % of the inventory's notional or 3 x IM, nothing when flat", () => {
  assert.equal(lpKeepWhileOpen(0n, 0n), 0n);
  assert.equal(lpKeepWhileOpen(100_000_000n, 20_000_000n), 110_000_000n);
  assert.equal(lpKeepWhileOpen(100_000_000n, 50_000_000n), 150_000_000n);
});

test("isqrt / maxNetBid: b* = floor(sqrt(V L)) - L, never past the pot's value", () => {
  for (const n of [0n, 1n, 2n, 15n, 16n, 17n, 10n ** 30n + 12345n]) { const r = isqrt(n); assert.ok(r * r <= n && (r + 1n) * (r + 1n) > n); }
  const V = 11_600_000_000n, L = 694_200n;                  // a $694.20 pot at $59.84 / SOL, the reserve at the floor
  const b = maxNetBid(V, L);
  assert.equal(b, isqrt(V * L) - L);
  assert.ok(b + L <= V);
  // it IS the maximum of value received - value burned
  const net = (x: bigint) => (V * x) / (x + L) - x;
  assert.ok(net(b) >= net(b - b / 50n) && net(b) >= net(b + b / 50n));
  assert.equal(maxNetBid(V, V), 0n); assert.equal(maxNetBid(V, V + 1n), 0n); assert.equal(maxNetBid(0n, 5n), 0n);
});

test("potNextStep: empty epochs down to the floor while a halving gains more than an epoch costs, then the bid", () => {
  const i = { pot: 694_834_918n, rateE6: 3_527_696n, minBatchQuote: 1_000_000n, targetUsd: 59.95, epochCost: BigInt(EPOCH_RENT_LAMPORTS) + 20_000n };
  const s = potNextStep(i);
  assert.equal(s.action, "empty"); assert.equal(s.emptyEpochs, 12); assert.equal(s.rateAtBid, REWARD_MIN_RATE_E6);
  // at the floor: bid now
  const f = potNextStep({ ...i, rateE6: 1_000n });
  assert.equal(f.action, "bid"); assert.equal(f.virtBids, rewardVirtBids(i.pot, 1_000n));
  assert.equal(f.payout, rewardPayout(i.pot, f.bid, f.bid, f.virtBids));
  assert.ok(f.payout * 100n > i.pot * 98n, "more than 98 % of the pot comes back");
  assert.ok(f.bid + f.virtBids <= quoteValueInTarget(i.pot, 6, 9, i.targetUsd), "bid + Bvirt never exceeds the pot's value");
  // a pot below the minimum batch cannot start an epoch; a dust pot is not worth one
  assert.equal(potNextStep({ ...i, pot: 999_999n }).action, "stop");
  assert.equal(potNextStep({ ...i, pot: 1_000_000n, rateE6: 1_000n, epochCost: 50_000_000n }).action, "stop");
  // an expensive epoch makes fewer halvings worth it
  assert.ok(potNextStep({ ...i, epochCost: 500_000_000n }).emptyEpochs < 12);
});

test("potPlan: the uncontested drain — a second sweep of the remainder only while it pays for its epoch", () => {
  const i = { pot: 556_268_068n, rateE6: 119_228n, minBatchQuote: 1_000_000n, targetUsd: 59.95, epochCost: BigInt(EPOCH_RENT_LAMPORTS) + 20_000n };
  const p = potPlan(i);
  assert.equal(p.sweeps[0].emptyEpochs, 7);
  assert.equal(p.sweeps[0].rateAfter, rewardNextReserveRate(1_000n, i.pot, p.sweeps[0].bid, p.sweeps[0].virtBids, "v2"));
  assert.equal(p.sweeps[0].rateAfter, 2_000n, "the v2 reward module lets a healthy epoch at most double the rate");
  assert.equal(p.sweeps.length, 2);
  assert.equal(p.sweeps[1].pot, i.pot - p.sweeps[0].payout);
  assert.equal(p.recovered + p.left, i.pot);
  assert.ok(p.left < i.minBatchQuote, "what is left is below the minimum batch: nobody can auction it");
  assert.equal(p.epochs, 9); assert.equal(p.rent, 9n * i.epochCost);
  assert.ok(p.net > 0n && p.recovered * 1000n > i.pot * 995n);
  // with an epoch that costs more than the remainder is worth, there is no second sweep
  assert.equal(potPlan({ ...i, rateE6: 1_000n, epochCost: 200_000_000n }).sweeps.length, 1);
});

test("potAnswer: a dust bid at a high reserve rate is not answered; a real bid at a low rate is", async () => {
  const { potAnswer } = await import("../../src/lean/index.js");
  const base = { minBatchQuote: 1_000_000n, targetUsd: 59.95, epochCost: BigInt(EPOCH_RENT_LAMPORTS) + 20_000n };
  const pot = 694_834_918n, V = quoteValueInTarget(pot, 6, 9, 59.95);
  // mainnet BTC0 at its starting rate: 1 lamport from a stranger in our first "empty" epoch
  const hi = { ...base, quotePot: pot, rateE6: 3_527_696n, virtBids: rewardVirtBids(pot, 3_527_696n), ours: 0n };
  assert.ok(maxNetBid(V, hi.virtBids + 1n) > 2_000_000_000n, "b* there would be more than 2 SOL");
  const dust = potAnswer({ ...hi, rivals: 1n });
  assert.equal(dust.add, 0n); assert.ok(dust.netWait > dust.netAnswer);
  // a quarter of Bvirt keeps the rate where it is and takes ~20 % of the pot: still better left alone than answered with ~3 SOL
  assert.equal(potAnswer({ ...hi, rivals: hi.virtBids / 4n + 1n }).add, 0n);
  // the rehearsed sniper: its best response into an empty epoch at rate 7,812 — unanswered it takes ~98 % of the pot
  const lo = { ...base, quotePot: pot, rateE6: 7_812n, virtBids: rewardVirtBids(pot, 7_812n), ours: 0n };
  const snipe = potAnswer({ ...lo, rivals: maxNetBid(V, lo.virtBids) });
  assert.ok(snipe.add > 0n && snipe.netAnswer > snipe.netWait);
  assert.ok(snipe.add + lo.virtBids + maxNetBid(V, lo.virtBids) <= V, "never past the pot's value");
  // a rival that tripled our bid at the floor: answered
  const fl = { ...base, quotePot: pot, rateE6: 1_000n, virtBids: rewardVirtBids(pot, 1_000n) };
  const ours = maxNetBid(V, fl.virtBids);
  assert.ok(potAnswer({ ...fl, ours, rivals: 3n * ours }).add > 0n);
  // nobody else: nothing to do
  assert.equal(potAnswer({ ...fl, ours, rivals: 0n }).add, 0n);
});
