/** Dust-ADL insurance-pin heal planner (src/lean/adl-heal.ts) against the mainnet round-4 states of 2026-12-04 and the
 *  rounding rules of percolator-lean e3e534d (deriveAdlU64, proportionalRawRedU64, postAdlRawAddU64, legCloseCapU64). */
import test from "node:test";
import assert from "node:assert/strict";
import { ADL_ONE } from "../../src/lean/constants.js";
import {
  deriveAdl, proportionalRawRed, postAdlRawAdd, legCloseCap, applyClose, applyOpen, isHealed, planAdlHeal, maxBilateralClose,
  type AdlMarketState, type FriendlyLegs,
} from "../../src/lean/adl-heal.js";

// mainnet BTC: longs 3001/3001, shorts oi 3001 raw 3019; friendly: userCross long 3000, AMM LP short 2200
const BTC: AdlMarketState = { oiLong: 3001n, oiShort: 3001n, rawLong: 3001n, rawShort: 3019n };
const BTC_LEGS: FriendlyLegs = { longRaw: 3000n, shortRaw: 2200n };
// mainnet ETH: longs 99999/99999 (one third party), shorts oi 99999 raw 100000 (all userCross)
const ETH: AdlMarketState = { oiLong: 99_999n, oiShort: 99_999n, rawLong: 99_999n, rawShort: 100_000n };

test("deriveAdl mirrors deriveAdlU64 (the on-chain values of 2026-12-04)", () => {
  assert.equal(deriveAdl(3001n, 3019n), 994_037_760n);
  assert.equal(deriveAdl(99_999n, 100_000n), 999_990_000n);
  assert.equal(deriveAdl(3001n, 3001n), ADL_ONE);
  assert.equal(deriveAdl(0n, 0n), ADL_ONE);
  assert.equal(deriveAdl(5n, 0n), ADL_ONE);
  assert.equal(deriveAdl(0n, 7n), 0n);
});

test("rounding kernels: close burns ceil, open mints ceil, close cap zeroes the leg", () => {
  assert.equal(proportionalRawRed(1n, 2200n, 3019n, 3001n), 2n);      // haircut side: 2 raw for 1 OI
  assert.equal(proportionalRawRed(1n, 3000n, 3001n, 3001n), 1n);      // healthy side: 1 for 1
  assert.equal(proportionalRawRed(1n, 1n, 3019n, 3001n), 1n);         // never more than the leg holds
  assert.equal(proportionalRawRed(5n, 9n, 0n, 0n), 9n);
  assert.equal(postAdlRawAdd(2n, 99_999n, 100_000n), 3n);
  assert.equal(postAdlRawAdd(2n, 99_999n, 99_999n), 2n);
  assert.equal(postAdlRawAdd(7n, 0n, 0n), 7n);
  assert.equal(postAdlRawAdd(1n, 0n, 5n), null);                      // 100% wiped-out side: 115
  assert.equal(legCloseCap(2200n, 3001n, 3019n), 2187n);              // "close AMM BTC short fully (qty 2187)"
  assert.equal(legCloseCap(3000n, 3001n, 3001n), 3000n);
  assert.equal(legCloseCap(0n, 3001n, 3019n), 0n);
});

test("BTC: exactly 18 qty-1 closes heal 3001/3019 -> 2983/2983; 17 leave it pinned", () => {
  const p = planAdlHeal(BTC, BTC_LEGS);
  assert.equal(p.healable, true);
  assert.equal(p.haircutSide, "short");
  assert.equal(p.openQty, 0n);
  assert.equal(p.closes, 18);
  assert.deepEqual(p.after, { oiLong: 2983n, oiShort: 2983n, rawLong: 2983n, rawShort: 2983n });
  assert.deepEqual(p.legsAfter, { longRaw: 2982n, shortRaw: 2164n });
  let m = BTC, legs = BTC_LEGS;
  for (let i = 0; i < 17; i++) { const r = applyClose(m, legs, 1n)!; m = r.m; legs = r.legs; }
  assert.equal(isHealed(m), false);
  assert.deepEqual(m, { oiLong: 2984n, oiShort: 2984n, rawLong: 2984n, rawShort: 2985n });
  assert.equal(isHealed(applyClose(m, legs, 1n)!.m), true);
});

test("ordering hazard: closing the friendly short leg first makes the market unhealable", () => {
  const all = applyClose(BTC, BTC_LEGS, maxBilateralClose(BTC, BTC_LEGS))!;
  assert.equal(maxBilateralClose(BTC, BTC_LEGS), 2187n);
  assert.deepEqual(all.m, { oiLong: 814n, oiShort: 814n, rawLong: 814n, rawShort: 819n });
  assert.equal(all.legs.shortRaw, 0n);
  assert.equal(isHealed(all.m), false);
  assert.equal(planAdlHeal(all.m, all.legs, { allowOpen: false }).healable, false);
});

test("ETH with a friendly long: one qty-1 close heals 99999/100000 -> 99998/99998", () => {
  const p = planAdlHeal(ETH, { longRaw: 99_999n, shortRaw: 100_000n });
  assert.equal(p.healable, true);
  assert.equal(p.closes, 1);
  assert.equal(p.openQty, 0n);
  assert.deepEqual(p.after, { oiLong: 99_998n, oiShort: 99_998n, rawLong: 99_998n, rawShort: 99_998n });
});

test("ETH without a friendly long (the long is a third party): open 2, then two qty-1 closes", () => {
  const legs = { longRaw: 0n, shortRaw: 100_000n };
  assert.equal(planAdlHeal(ETH, legs, { allowOpen: false }).healable, false);
  const p = planAdlHeal(ETH, legs);
  assert.equal(p.healable, true);
  assert.equal(p.openQty, 2n);
  assert.equal(p.closes, 2);
  assert.deepEqual(p.steps, [{ kind: "open", qty: 2n }, { kind: "close", qty: 1n }, { kind: "close", qty: 1n }]);
  // 99999/100000 -(open 2)-> 100001/100003 -> 100000/100001 -> 99999/99999
  const o = applyOpen(ETH, legs, 2n)!;
  assert.deepEqual(o.m, { oiLong: 100_001n, oiShort: 100_001n, rawLong: 100_001n, rawShort: 100_003n });
  assert.deepEqual(p.after, { oiLong: 99_999n, oiShort: 99_999n, rawLong: 99_999n, rawShort: 99_999n });
  assert.deepEqual(p.legsAfter, { longRaw: 0n, shortRaw: 99_999n });   // the helper long is flat again
  // open 1 is not enough: 100000/100002 -> one close -> 99999/100000 (back where it started)
  const o1 = applyOpen(ETH, legs, 1n)!;
  assert.deepEqual(applyClose(o1.m, o1.legs, 1n)!.m, ETH);
});

test("integer ratio (oi 1, raw 2, residue held by the attacker) is unhealable by anyone else", () => {
  const m: AdlMarketState = { oiLong: 1n, oiShort: 1n, rawLong: 1n, rawShort: 2n };
  const p = planAdlHeal(m, { longRaw: 0n, shortRaw: 0n });
  assert.equal(p.healable, false);
  assert.match(p.reason, /exact integer 2/);
  assert.equal(p.steps.length, 0);
  // the residue holder itself (short raw 2) against a friendly long 1 closes the whole market: 0/0 is healed
  const own = planAdlHeal(m, { longRaw: 1n, shortRaw: 2n });
  assert.equal(own.healable, true);
  assert.deepEqual(own.after, { oiLong: 0n, oiShort: 0n, rawLong: 0n, rawShort: 0n });
});

test("healthy market: nothing to do; haircut on the long side is planned symmetrically", () => {
  const ok = planAdlHeal({ oiLong: 10n, oiShort: 10n, rawLong: 10n, rawShort: 10n }, { longRaw: 4n, shortRaw: 4n });
  assert.equal(ok.haircutSide, "none");
  assert.equal(ok.closes, 0);
  const p = planAdlHeal({ oiLong: 3001n, oiShort: 3001n, rawLong: 3019n, rawShort: 3001n }, { longRaw: 2200n, shortRaw: 3000n });
  assert.equal(p.haircutSide, "long");
  assert.equal(p.closes, 18);
  assert.equal(isHealed(p.after), true);
});

test("not enough friendly raw on the haircut side: reported, not looped forever", () => {
  const p = planAdlHeal(BTC, { longRaw: 3000n, shortRaw: 20n }, { allowOpen: false });   // 20 raw = 10 closes of 2
  assert.equal(p.healable, false);
  assert.match(p.reason, /cannot bring oi back/);
  assert.equal(applyClose(BTC, { longRaw: 0n, shortRaw: 5n }, 1n), null);
  assert.equal(applyClose(BTC, BTC_LEGS, 0n), null);
});
