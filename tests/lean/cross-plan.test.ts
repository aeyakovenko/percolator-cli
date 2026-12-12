/** Round-6 re-layout (one cross-margined prize against the OracleAmm): the pure sizes of src/lean/relayout-plan.ts. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { planCross, adverseMoves, fmtX, fmtPct, fmtMove } from "../../src/lean/index.js";

const $ = (n: number) => BigInt(Math.round(n * 1e6));
// the live round-6 ctx: one target ($694.74) of inventory per market, 7 fills, maxUtil 200 % over 2 markets
const BTC = { symbol: "BTC", takerIsLong: true, mark: $(47_400), maxInvQty: 14_648n, maxFillQty: 2_092n, lpInvSameSide: 0n, held: 0n };
const ETH = { symbol: "ETH", takerIsLong: false, mark: $(1_432), maxInvQty: 484_997n, maxFillQty: 69_285n, lpInvSameSide: 0n, held: 0n };
// (the LP's equity is ten times the round-6 one: since 9db4c10 the matcher's entry cap holds the LP's total initial
// margin within a TENTH of its equity, so the old sizes need that much more behind them)
const LP = { equity: $(13_894.8), maxUtilBps: 20_000n, allowedCount: 2n };

test("planCross: the live caps hold the 4-target cross at 0.5x — maxInvQty is the limit, not utilisation or margin", () => {
  const p = planCross({ equity: $(2_776.74), leverageBps: 40_000n, imBps: 2_000n, legs: [BTC, ETH], lp: LP });
  assert.deepEqual(p.legs.map((l) => l.limit), ["maxInvQty", "maxInvQty"]);
  // 14648 = 7 x 2092 + 4: the 4-unit tail is dropped (a dust fill); 484997 = 7 x 69285 + 2 likewise
  assert.deepEqual(p.legs.map((l) => [l.qty, l.fills]), [[14_644n, 7n], [484_995n, 7n]]);
  assert.equal(p.leverageBps, 5_000n);                               // $1,388.6 on $2,776.74
  assert.equal(p.lpLeverageBps, 999n);
  assert.ok(p.legs[0].caps.utilization! > p.legs[0].caps.maxInvQty);  // utilisation would allow twice as much
  assert.equal(p.notes.length, 0);
});
test("planCross: with less collateral the same caps give 4x; asking for more than the IM limit is cut to 95 % of it", () => {
  const p = planCross({ equity: $(340), leverageBps: 40_000n, imBps: 2_000n, legs: [BTC, ETH], lp: LP });
  assert.deepEqual(p.legs.map((l) => l.limit), ["target", "target"]);
  assert.ok(p.leverageBps >= 39_900n && p.leverageBps <= 40_000n);
  const q = planCross({ equity: $(100), leverageBps: 50_000n, imBps: 2_000n, legs: [BTC, ETH], lp: LP });
  assert.equal(q.askedBps, 47_500n); assert.match(q.notes[0], /own initial margin/);
  assert.deepEqual(q.legs.map((l) => l.limit), ["ownMargin", "ownMargin"]);
  assert.ok(q.leverageBps <= 47_500n && q.leverageBps > 47_400n);
});
test("planCross: without the inventory cap the matcher's entry cap stops the cross (the LP's initial margin within a tenth of its equity)", () => {
  const big = (l: typeof BTC) => ({ ...l, maxInvQty: l.maxInvQty * 100n });
  const p = planCross({ equity: $(2_778.96), leverageBps: 40_000n, imBps: 2_000n, legs: [big(BTC), big(ETH)], lp: { ...LP, maxUtilBps: 0n } });
  assert.deepEqual(p.legs.map((l) => l.limit), ["lpMargin", "lpMargin"]);
  // 95 % of ($13,894.80 / 10) / 20 % = $6,600 of opposite notional -> 2.37x of the cross, 0.475x of the LP
  assert.ok(p.lpLeverageBps <= 4_750n && p.lpLeverageBps > 4_730n);
  assert.ok(p.leverageBps > 23_600n && p.leverageBps <= 23_750n);
  assert.match(p.notes[0], /entry cap/);
  // the round-10 layout: six targets of $690, the cross 0.5 target at 19x, IM 500 — $327.75 of LP margin inside 95 % of
  // the $379.50 cap; with 0.75 target of collateral the same 19x would need $491.63 of $362.25 and is cut by the cap
  const legs10 = [big(BTC), big(ETH)], lp10 = (eq: number) => ({ equity: $(eq), maxUtilBps: 19_000n, allowedCount: 2n });
  const r10 = planCross({ equity: $(345), leverageBps: 190_000n, imBps: 500n, legs: legs10, lp: lp10(3_795) });
  assert.deepEqual(r10.legs.map((l) => l.limit), ["target", "target"]); assert.ok(r10.leverageBps > 189_900n && r10.notional * 500n / 10_000n <= $(3_795) / 10n * 95n / 100n);
  const cut = planCross({ equity: $(517.5), leverageBps: 190_000n, imBps: 500n, legs: legs10, lp: { ...lp10(3_622.5), maxUtilBps: 0n } });
  assert.deepEqual(cut.legs.map((l) => l.limit), ["lpMargin", "lpMargin"]); assert.ok(cut.lpLeverageBps <= 19_000n && cut.lpLeverageBps > 18_950n && cut.leverageBps < 134_000n);
  // and the utilisation cap, when it is the tighter one: 200 % / 2 markets = the LP's equity per market
  const u = planCross({ equity: $(2_778.96), leverageBps: 40_000n, imBps: 2_000n, legs: [big(BTC), big(ETH)], lp: { ...LP, equity: $(100_000), maxUtilBps: 500n } });
  assert.deepEqual(u.legs.map((l) => l.limit), ["utilization", "utilization"]);
  assert.ok(u.legs[0].notional <= $(2_500));
});
test("planCross: somebody else's inventory on the LP uses the cap; a resumed run only opens what is missing and never plans a reduction", () => {
  // a third party is long 4,648 BTC against the AMM (the LP is short 4,648): 10,000 units of room are left
  const p = planCross({ equity: $(2_776.74), leverageBps: 40_000n, imBps: 2_000n, legs: [{ ...BTC, lpInvSameSide: 4_648n }, ETH], lp: LP });
  assert.equal(p.legs[0].caps.maxInvQty, 10_000n); assert.equal(p.legs[0].qty, 10_000n); assert.equal(p.legs[0].fills, 5n);
  // resumed after 3 of 7 fills: the LP's short IS ours
  const r = planCross({ equity: $(2_776.74), leverageBps: 40_000n, imBps: 2_000n, legs: [{ ...BTC, lpInvSameSide: 6_276n, held: 6_276n }, ETH], lp: LP });
  assert.equal(r.legs[0].qty, 14_644n); assert.equal(r.legs[0].toOpen, 8_368n); assert.equal(r.legs[0].fills, 4n);
  // the leg is already larger than today's plan (the mark moved): it stays
  const k = planCross({ equity: $(100), leverageBps: 10_000n, imBps: 2_000n, legs: [{ ...BTC, lpInvSameSide: 14_644n, held: 14_644n }, ETH], lp: LP });
  assert.equal(k.legs[0].qty, 14_644n); assert.equal(k.legs[0].toOpen, 0n); assert.equal(k.legs[0].fills, 0n);
  assert.throws(() => planCross({ equity: 0n, leverageBps: 1n, imBps: 2_000n, legs: [BTC], lp: LP }), /positive/);
});

test("adverseMoves: 4x long/short at MM 10 % is liquidatable after ~15 % against both legs, bankrupt after 25 %", () => {
  const pos = { equity: $(1_000), longNotional: $(2_000), shortNotional: $(2_000) };
  const liq = adverseMoves(pos, 1_000n), bk = adverseMoves(pos, 0n);
  // E - L x = m (L (1 - x) + S)  ->  x = (1000 - 400) / (2000 x 0.9) = 33.34 %; short alone: 600 / 2200 = 27.28 %
  assert.equal(liq.longOnlyBps, 3_334n); assert.equal(liq.shortOnlyBps, 2_728n); assert.equal(liq.bothBps, 1_500n);
  assert.equal(bk.longOnlyBps, 5_000n); assert.equal(bk.shortOnlyBps, 5_000n); assert.equal(bk.bothBps, 2_500n);
  // check the liquidation point: long -15 %, short +15 %: equity 1000 - 300 - 300 = 400 = 10 % of 1700 + 2300
  assert.equal($(1_000) - $(300) - $(300), (($(1_700) + $(2_300)) * 1_000n) / 10_000n);
});
test("adverseMoves: the 0.5x cross of the live caps is out of reach (the long cannot fall more than 100 %); already below MM = 0", () => {
  const liq = adverseMoves({ equity: $(2_776.74), longNotional: $(694), shortNotional: $(694) }, 1_000n);
  assert.equal(liq.longOnlyBps, null); assert.equal(liq.bothBps, null);
  assert.ok(liq.shortOnlyBps! > 30_000n);                             // the short market would have to more than quadruple
  assert.deepEqual(adverseMoves({ equity: $(50), longNotional: $(500), shortNotional: $(500) }, 1_000n), { longOnlyBps: 0n, shortOnlyBps: 0n, bothBps: 0n });
  assert.equal(adverseMoves({ equity: $(50), longNotional: $(500), shortNotional: 0n }, 1_000n).shortOnlyBps, null);
});
test("the formatters", () => {
  assert.equal(fmtX(40_000n), "4.00x"); assert.equal(fmtX(5_012n), "0.50x");
  assert.equal(fmtPct(1_500n), "15.00%"); assert.equal(fmtPct(null), "never");
  assert.equal(fmtMove("BTC", "-", null), "BTC never (not even at -100%)"); assert.equal(fmtMove("ETH", "+", 2_728n), "ETH +27.28%");
});

test("#139.2 planCross: a resumed UNEVEN cross commits the held leg's margin first — neither the taker's nor the LP's IM limit is exceeded", () => {
  // two $1 legs, IM 5 %, 19x asked; leg A already holds 800 units, leg B nothing
  const leg = (symbol: string, held: bigint) => ({ symbol, takerIsLong: symbol === "A", mark: $(1), maxInvQty: $(10_000), maxFillQty: $(1_000), lpInvSameSide: held, held });
  const legs = [leg("A", $(800)), leg("B", 0n)];
  const im = (p: ReturnType<typeof planCross>) => p.legs.reduce((a, l) => a + (l.notional * 500n + 9_999n) / 10_000n, 0n);
  // LP-limited: LP $500 -> entry cap $50 of IM, $47.50 at 95 %
  const lp = planCross({ equity: $(200), leverageBps: 190_000n, imBps: 500n, legs, lp: { equity: $(500), maxUtilBps: 0n, allowedCount: 2n } });
  assert.ok(im(lp) <= $(47.5), `LP-limited IM ${im(lp)}`);
  assert.deepEqual(lp.legs.map((l) => [l.qty, l.toOpen, l.limit]), [[$(800), 0n, "lpMargin"], [$(150), $(150), "lpMargin"]]);
  // taker-limited: $50 of equity -> $47.50 of IM at 95 %
  const tk = planCross({ equity: $(50), leverageBps: 190_000n, imBps: 500n, legs, lp: { equity: $(5_000), maxUtilBps: 0n, allowedCount: 2n } });
  assert.ok(im(tk) <= $(47.5), `taker-limited IM ${im(tk)}`);
  assert.deepEqual(tk.legs.map((l) => [l.qty, l.toOpen]), [[$(800), 0n], [$(150), $(150)]]);
  assert.ok(tk.notes.some((n) => /own initial margin/.test(n)));
  // a held leg alone over the limit: nothing more is opened (it is never planned down either)
  const over = planCross({ equity: $(30), leverageBps: 190_000n, imBps: 500n, legs, lp: { equity: $(5_000), maxUtilBps: 0n, allowedCount: 2n } });
  assert.deepEqual(over.legs.map((l) => [l.qty, l.toOpen]), [[$(800), 0n], [0n, 0n]]);
  assert.ok(over.notes.some((n) => /over a margin limit by itself/.test(n)));
});
