/**
 * Reward-auction bidder (src/lean/reward-module.ts, scripts/_lean-reward-bidder.ts): the exact clearing math against
 * two real mainnet epochs, the bid sizing rule, the rival's best response and how much of the pot it can recover, our
 * PnL uncontested / contested, the reserve re-calibration trap (why "bid 0.9 V every epoch" loses 40%), the tick
 * planner and the one-transaction start+bid size. Pure; no RPC.
 *
 *   npx -y tsx --test tests/lean/reward-bidder.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { NATIVE_MINT, createSyncNativeInstruction, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  rewardVirtBids, rewardQuotePaid, rewardPayout, rewardNextReserveRate, quoteValueInTarget, usdInTarget, targetValueUsd, sizeBid, attackerBestResponse, bidPnl,
  planBidderTick, rewardTargetsOfManifest, EPOCH_RENT_LAMPORTS, BID_RECEIPT_RENT_LAMPORTS, REWARD_MIN_RATE_E6, type BidderPolicy, type TickState,
} from "../../src/lean/reward-module.js";
import { rewardStartEpoch, rewardSubmitBid, EPOCH_SIZE, BIDDER_SIZE } from "../../src/lean/index.js";

const SOL = 67.47;                       // USD
const Q = 1_000_000n;                    // $1 pot
const V = quoteValueInTarget(Q, 6, 9, SOL); // its fair value in lamports
const BIG = 1n << 60n;
const near = (a: number, b: number, tol: number, msg?: string) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ""} ${a} vs ${b} (tol ${tol})`);

test("clearing math reproduces mainnet epoch 11 of both round-4 cfgs (2026-12-04)", () => {
  // BTC cfg 5Cjs…: Q 1092266, Bvirt 1093, B 130249 -> quotePaid 1083176, next rate 119246
  assert.equal(rewardVirtBids(1_092_266n, 1_000n), 1_093n);
  assert.equal(rewardQuotePaid(1_092_266n, 130_249n, 1_093n), 1_083_176n);
  assert.equal(rewardPayout(1_092_266n, 130_249n, 130_249n, 1_093n), 1_083_176n);
  assert.equal(rewardNextReserveRate(1_000n, 1_092_266n, 130_249n, 1_093n), 119_246n);
  // ETH cfg 2FMC…: Q 1000253, Bvirt 1001, B 119259 -> 991927, 119228
  assert.equal(rewardVirtBids(1_000_253n, 1_000n), 1_001n);
  assert.equal(rewardQuotePaid(1_000_253n, 119_259n, 1_001n), 991_927n);
  assert.equal(rewardNextReserveRate(1_000n, 1_000_253n, 119_259n, 1_001n), 119_228n);
  // that sole bidder paid ~0.8% of the pot's value for 99.2% of it
  const paidUsd = targetValueUsd(130_249n, 9, SOL);
  assert.ok(paidUsd / 1.092266 < 0.02, `uncontested epoch cleared at ${(paidUsd / 1.092266 * 100).toFixed(2)}% of value`);
});

test("reserve re-calibration: healthy -> cleared rate (no /4), under-filled -> unchanged, empty -> halved, floors/caps", () => {
  assert.equal(rewardNextReserveRate(5_000n, 1_000_000n, 2_000_000n, 5_000n), 2_000_000n);
  assert.equal(rewardNextReserveRate(5_000_000n, 1_000_000n, 10n, 5_000_000n), 5_000_000n);   // dust bid: unchanged
  assert.equal(rewardNextReserveRate(5_000_000n, 1_000_000n, 0n, 5_000_000n), 2_500_000n);    // empty: halved
  assert.equal(rewardNextReserveRate(1_500n, 1_000_000n, 0n, 1_500n), REWARD_MIN_RATE_E6);
  assert.equal(rewardNextReserveRate(1_000n, 1n, 10n ** 15n, 1n), 10n ** 12n);
  assert.equal(rewardVirtBids(1n, 1n), 1n);                                                    // ceil, never 0
  assert.equal(rewardVirtBids(10n ** 18n, 10n ** 12n), (1n << 62n) - 1n);                      // capped
  assert.equal(rewardQuotePaid(Q, 0n, 5n), 0n);
  assert.equal(rewardPayout(Q, 0n, 10n, 5n), 0n);
});

test("valuation helpers", () => {
  assert.equal(quoteValueInTarget(1_000_000n, 6, 9, 100), 10_000_000n);          // $1 at $100/SOL = 0.01 SOL
  assert.equal(usdInTarget(25, 9, 100), 250_000_000n);
  near(targetValueUsd(10_000_000n, 9, 100), 1, 1e-12);
  assert.throws(() => quoteValueInTarget(1n, 6, 9, 0), RangeError);
});

test("bid sizing: top the TOTAL (bids + Bvirt) up to f x V; caps; dust; never from memory", () => {
  const Bv = rewardVirtBids(Q, 1_000n);
  const base = { fairValue: V, virtBids: Bv, totalBids: 0n, ourBid: 0n, bidFraction: 0.9, maxBid: BIG, inventory: BIG };
  const s = sizeBid(base);
  assert.equal(s.topUp, (V * 9n) / 10n - Bv);
  assert.equal(s.limitedBy, "none");
  // already there (ours on chain): nothing more
  assert.equal(sizeBid({ ...base, totalBids: s.topUp, ourBid: s.topUp }).topUp, 0n);
  // a rival is in with r: we fill only the rest
  const r = V / 5n;
  assert.equal(sizeBid({ ...base, totalBids: r }).topUp, (V * 9n) / 10n - Bv - r);
  // rivals already past the target: nothing
  assert.equal(sizeBid({ ...base, totalBids: V }).topUp, 0n);
  // reserve alone already at the target (the epoch after a full-size bid): nothing
  assert.equal(sizeBid({ ...base, virtBids: (V * 9n) / 10n }).topUp, 0n);
  // caps
  const capped = sizeBid({ ...base, maxBid: 1_000n });
  assert.deepEqual([capped.topUp, capped.limitedBy, capped.wanted], [1_000n, "maxBid", s.topUp]);
  const inv = sizeBid({ ...base, inventory: 777n });
  assert.deepEqual([inv.topUp, inv.limitedBy], [777n, "inventory"]);
  assert.equal(sizeBid({ ...base, maxBid: 1_000n, totalBids: 1_000n, ourBid: 1_000n }).topUp, 0n);   // cap is on our TOTAL bid
  const dust = sizeBid({ ...base, totalBids: s.topUp - 5n, ourBid: s.topUp - 5n, minTopUp: 100n });
  assert.deepEqual([dust.topUp, dust.limitedBy], [0n, "dust"]);
  assert.throws(() => sizeBid({ ...base, bidFraction: 1 }), RangeError);
  assert.throws(() => sizeBid({ ...base, contestFraction: 0.5 }), RangeError);
  assert.throws(() => sizeBid({ ...base, ourBid: 5n }), RangeError);
});

test("uncontested: we bid ~0.9 V, receive ~the whole pot, PnL ~ +10% of the pot", () => {
  const Bv = rewardVirtBids(Q, 1_000n);
  const b = sizeBid({ fairValue: V, virtBids: Bv, totalBids: 0n, ourBid: 0n, bidFraction: 0.9, maxBid: BIG, inventory: BIG }).topUp;
  const payout = rewardPayout(Q, b, b, Bv);
  const paidUsd = targetValueUsd(b, 9, SOL), gotUsd = Number(payout) / 1e6;
  near(paidUsd, 0.9, 0.001, "paid");
  assert.ok(gotUsd > 0.9999, `received $${gotUsd}`);
  near(gotUsd - paidUsd, 0.10, 0.001, "PnL");
  near(bidPnl(Number(V), Number(b), Number(b), Number(Bv)) / Number(V), 0.10, 0.001, "bidPnl");
});

test("rival best response a* = sqrt(V(b+Bv)) - (b+Bv): closed form, really the maximum, and what it recovers", () => {
  const br = attackerBestResponse(1, 0.9);
  near(br.bid, Math.sqrt(0.9) - 0.9, 1e-12);
  near(br.profit, (1 - Math.sqrt(0.9)) ** 2, 1e-12);
  near(br.recoveredFraction, 0.00263, 0.00005);     // nets 0.26% of the pot
  near(br.grossFraction, 0.0513, 0.0005);           // by taking 5.1% of it for 4.9% of its value
  const profit = (a: number) => a / (a + 0.9) - a;
  for (const d of [-0.01, -0.001, 0.001, 0.01]) assert.ok(profit(br.bid + d) < br.profit, `a*+${d} must be worse`);
  // against an undefended reserve the same rival recovers nearly everything
  assert.ok(attackerBestResponse(1, 0.001).recoveredFraction > 0.93);
  near(attackerBestResponse(1, 0.45).recoveredFraction, 0.108, 0.001);
  // nothing to gain once the others are at or past fair value
  assert.deepEqual(attackerBestResponse(1, 1), { bid: 0, payout: 0, profit: 0, grossFraction: 0, recoveredFraction: 0 });
  assert.equal(attackerBestResponse(1, 1.7).bid, 0);
  // recovered fraction falls monotonically with our fraction
  let prev = 1;
  for (const f of [0.1, 0.3, 0.5, 0.7, 0.9, 0.97]) { const x = attackerBestResponse(1, f).recoveredFraction; assert.ok(x < prev); prev = x; }
});

test("contested AFTER us (integer clearing): rival nets ~0.26% of the pot, we still make ~ +4.9%", () => {
  const Bv = rewardVirtBids(Q, 1_000n);
  const ours = sizeBid({ fairValue: V, virtBids: Bv, totalBids: 0n, ourBid: 0n, bidFraction: 0.9, maxBid: BIG, inventory: BIG }).topUp;
  const rival = BigInt(Math.floor(attackerBestResponse(Number(V), Number(ours + Bv)).bid));
  const B = ours + rival;
  const rivalNetUsd = Number(rewardPayout(Q, rival, B, Bv)) / 1e6 - targetValueUsd(rival, 9, SOL);
  const ourNetUsd = Number(rewardPayout(Q, ours, B, Bv)) / 1e6 - targetValueUsd(ours, 9, SOL);
  near(rivalNetUsd, 0.00263, 0.0002, "rival net");
  near(ourNetUsd, 0.0487, 0.001, "our net");
  assert.ok(rewardPayout(Q, rival, B, Bv) + rewardPayout(Q, ours, B, Bv) <= rewardQuotePaid(Q, B, Bv));   // solvency
  // we do NOT chase: after the rival's bid the total is past the target, the planner sends nothing more
  assert.equal(sizeBid({ fairValue: V, virtBids: Bv, totalBids: B, ourBid: ours, bidFraction: 0.9, maxBid: BIG, inventory: BIG }).topUp, 0n);
});

test("rival got in FIRST: bounded by (1 - f); CONTEST_FRACTION c caps it at (1 - c) and keeps our margin >= 1/c - 1", () => {
  const run = (rivalFrac: number, c?: number) => {
    const rival = (V * BigInt(Math.round(rivalFrac * 1000))) / 1000n;
    const ours = sizeBid({ fairValue: V, virtBids: 0n, totalBids: rival, ourBid: 0n, bidFraction: 0.9, contestFraction: c, maxBid: BIG, inventory: BIG }).topUp;
    const B = rival + ours, v = Number(V);
    return { rivalNet: bidPnl(v, Number(rival), Number(B), 0) / v, ourNet: bidPnl(v, Number(ours), Number(B), 0) / v, total: Number(B) / v };
  };
  let worst = 0;
  for (let x = 0.01; x <= 1.2; x += 0.01) { const r = run(x); worst = Math.max(worst, r.rivalNet); assert.ok(r.ourNet >= -1e-9, `we never lose at bid time (rival ${x})`); }
  near(worst, 0.10, 0.002, "c = f: a first mover nets at most (1 - f)");
  let worstC = 0;
  for (let x = 0.01; x <= 1.2; x += 0.01) { const r = run(x, 0.97); worstC = Math.max(worstC, r.rivalNet); assert.ok(r.ourNet >= -1e-9); if (x <= 0.97) assert.ok(r.total <= 0.9701); }
  near(worstC, 0.03, 0.002, "c = 0.97: at most (1 - c)");
});

test("TWO-EPOCH TRAP: 'bid 0.9 V every epoch' loses ~40% of the 2nd pot; 'top the total up' bids ~0 and never loses", () => {
  // epoch 1: uncalibrated reserve, we bid to 0.9 V
  let rate = 1_000n;
  const Bv1 = rewardVirtBids(Q, rate);
  const b1 = sizeBid({ fairValue: V, virtBids: Bv1, totalBids: 0n, ourBid: 0n, bidFraction: 0.9, maxBid: BIG, inventory: BIG }).topUp;
  const paid1 = rewardQuotePaid(Q, b1, Bv1);
  rate = rewardNextReserveRate(rate, Q, b1, Bv1);
  // epoch 2: same fees again (+ the tiny rollover); the reserve now sits at the rate we cleared at
  const Q2 = Q + (Q - paid1), V2 = quoteValueInTarget(Q2, 6, 9, SOL), Bv2 = rewardVirtBids(Q2, rate);
  near(Number(Bv2) / Number(V2), 0.9, 0.001, "Bvirt of epoch 2 as a share of fair value");
  // (a) the literal rule: bid 0.9 V again
  const naive = (V2 * 9n) / 10n;
  const naiveNet = (Number(rewardPayout(Q2, naive, naive, Bv2)) / 1e6 - targetValueUsd(naive, 9, SOL)) / (Number(Q2) / 1e6);
  near(naiveNet, -0.40, 0.005, "naive rule PnL as a share of the pot");
  // (b) our rule: the reserve already defends
  const s2 = sizeBid({ fairValue: V2, virtBids: Bv2, totalBids: 0n, ourBid: 0n, bidFraction: 0.9, maxBid: BIG, inventory: BIG, minTopUp: usdInTarget(0.002, 9, SOL) });
  assert.equal(s2.topUp, 0n);
  // and a rival facing that reserve alone recovers the same ~0.26%
  near(attackerBestResponse(Number(V2), Number(Bv2)).recoveredFraction, 0.0026, 0.0003);
  // an EMPTY epoch halves the reserve; the epoch after it we are back in with ~0.45 V and a positive PnL
  const rate3 = rewardNextReserveRate(rate, Q2, 0n, Bv2);
  const Bv3 = rewardVirtBids(Q2, rate3);
  const b3 = sizeBid({ fairValue: V2, virtBids: Bv3, totalBids: 0n, ourBid: 0n, bidFraction: 0.9, maxBid: BIG, inventory: BIG }).topUp;
  near(Number(b3) / Number(V2), 0.45, 0.001);
  const net3 = (Number(rewardPayout(Q2, b3, b3, Bv3)) / 1e6 - targetValueUsd(b3, 9, SOL)) / (Number(Q2) / 1e6);
  near(net3, 0.05, 0.001, "half the pot for 0.45 V");
  // SOL +20% between epochs: the calibrated reserve is now worth 1.08 V -> nobody (we included) bids
  const V2up = quoteValueInTarget(Q2, 6, 9, SOL * 1.2);
  assert.equal(sizeBid({ fairValue: V2up, virtBids: Bv2, totalBids: 0n, ourBid: 0n, bidFraction: 0.9, maxBid: BIG, inventory: BIG }).topUp, 0n);
  assert.equal(attackerBestResponse(Number(V2up), Number(Bv2)).bid, 0);
});

// ---------------------------------------------------------------- planner
const POLICY: BidderPolicy = { bidFraction: 0.9, maxBidUsd: 25, minBidSlots: 2, minTopUpUsd: 0.002, startMode: "profit", minStartNetUsd: 0, startCostUsd: ((EPOCH_RENT_LAMPORTS + 15_000) / 1e9) * SOL };
const CFG = { activeQuote: 0n, rolloverQuote: 0n, minBatchQuote: 1_000_000n, reserveRateE6: 1_000n, quoteDecimals: 6, targetDecimals: 9 };
const idle = (o: Partial<TickState> = {}): TickState => ({ slot: 100n, cfg: CFG, rewardAccrued: 0n, epoch: null, ourBid: 0n, targetUsd: SOL, inventory: BIG, ...o });

test("planner, no active epoch: below minBatch waits; a $1 pot does not pay for its own start; a $5 pot does (start + bid)", () => {
  assert.equal(planBidderTick(idle({ rewardAccrued: 999_999n }), POLICY).kind, "wait");
  const one = planBidderTick(idle({ rewardAccrued: 1_000_000n }), POLICY);
  assert.equal(one.kind, "wait");                         // +$0.10 edge < $0.11 rent
  assert.match((one as any).why, /not worth it/);
  const five = planBidderTick(idle({ rewardAccrued: 4_000_000n, cfg: { ...CFG, rolloverQuote: 1_000_000n } }), POLICY);
  assert.equal(five.kind, "start");
  if (five.kind !== "start") return;
  assert.equal(five.pot, 5_000_000n);
  assert.equal(five.virtBids, 5_000n);
  assert.equal(five.bid, (five.fairValue * 9n) / 10n - 5_000n);
  near(five.expectedNetUsd, 0.5 - POLICY.startCostUsd, 0.002);
  // always: starts the $1 pot too; never: does not
  assert.equal(planBidderTick(idle({ rewardAccrued: 1_000_000n }), { ...POLICY, startMode: "always" }).kind, "start");
  assert.equal(planBidderTick(idle({ rewardAccrued: 5_000_000n }), { ...POLICY, startMode: "never" }).kind, "wait");
  // no price / budget exhausted: no start
  assert.equal(planBidderTick(idle({ rewardAccrued: 5_000_000n, targetUsd: null }), POLICY).kind, "wait");
  assert.equal(planBidderTick(idle({ rewardAccrued: 5_000_000n, budgetExhausted: true }), POLICY).kind, "wait");
  // reserve already calibrated at 0.9 V: nothing to earn -> profit mode does not start, always mode starts WITHOUT a bid
  const calibrated = { ...CFG, reserveRateE6: (quoteValueInTarget(5_000_000n, 6, 9, SOL) * 9n * 1_000_000n) / 10n / 5_000_000n + 1n };
  assert.equal(planBidderTick(idle({ rewardAccrued: 5_000_000n, cfg: calibrated }), POLICY).kind, "wait");
  const a = planBidderTick(idle({ rewardAccrued: 5_000_000n, cfg: calibrated }), { ...POLICY, startMode: "always" });
  assert.equal(a.kind, "start");
  assert.equal((a as any).bid, 0n);
  // MAX_BID_USD caps the bid of a big pot
  const big = planBidderTick(idle({ rewardAccrued: 1_000_000_000n }), POLICY);
  assert.equal(big.kind, "start");
  assert.equal((big as any).bid, usdInTarget(25, 9, SOL));
});

test("planner, active epoch (somebody else started it): bid, top up from the ON-CHAIN receipt, settle after endSlot", () => {
  const epoch = { settled: false, quotePot: Q, virtBids: 1_000n, totalBids: 0n, endSlot: 132n };
  const active = (o: Partial<TickState> = {}): TickState => idle({ cfg: { ...CFG, activeQuote: Q }, epoch, ...o });
  // an epoch that is NOT worth starting ($1 pot) is still defended once it exists
  const b = planBidderTick(active(), POLICY);
  assert.equal(b.kind, "bid");
  const full = (V * 9n) / 10n - 1_000n;
  assert.equal((b as any).amount, full);
  // our bid landed: nothing more
  assert.equal(planBidderTick(active({ epoch: { ...epoch, totalBids: full }, ourBid: full }), POLICY).kind, "wait");
  // half landed (e.g. inventory was short): top up the rest
  const half = full / 2n;
  assert.equal((planBidderTick(active({ epoch: { ...epoch, totalBids: half }, ourBid: half }), POLICY) as any).amount, full - half);
  // no price -> never bid blind; window closing -> no bid; ended -> settle (price or not); settled -> wait
  assert.equal(planBidderTick(active({ targetUsd: null }), POLICY).kind, "wait");
  assert.equal(planBidderTick(active({ slot: 131n }), POLICY).kind, "wait");
  assert.equal(planBidderTick(active({ slot: 130n }), POLICY).kind, "bid");
  assert.equal(planBidderTick(active({ slot: 132n, targetUsd: null }), POLICY).kind, "settle");
  assert.equal(planBidderTick(active({ slot: 500n, epoch: { ...epoch, settled: true } }), POLICY).kind, "wait");
  assert.equal(planBidderTick(active({ epoch: null }), POLICY).kind, "wait");
  // inventory short: bid what we have and say so
  const short = planBidderTick(active({ inventory: 1_234_567n }), POLICY);
  assert.equal((short as any).amount, 1_234_567n);
  assert.equal((short as any).sizing.limitedBy, "inventory");
  assert.equal(planBidderTick(active({ inventory: 0n }), POLICY).kind, "wait");
});

test("manifest: every {market, rewardCfg} (top level + markets.*), de-duplicated; REWARD_SYMBOLS filter; r5 shape", () => {
  const r4 = JSON.parse(fs.readFileSync(new URL("../../lean-mainnet-r4.json", import.meta.url), "utf8"));
  const t = rewardTargetsOfManifest(r4);
  assert.deepEqual(t.map((x) => x.symbol).sort(), ["BTC", "ETH"]);
  assert.equal(t.find((x) => x.symbol === "BTC")!.rewardCfg, "5CjsnHViXk6Nvj8hoGSW54W9YhggxzTggMsHitRxbAzx");
  assert.equal(t.find((x) => x.symbol === "ETH")!.rewardCfg, "2FMCzrsec1i2ZdXxHyRzfdy7KXSaahBkZCMyauehraEM");
  assert.deepEqual(rewardTargetsOfManifest(r4, ["eth"]).map((x) => x.symbol), ["ETH"]);
  const r5 = { market: "M1", rewardCfg: "C1", markets: { BTC: { market: "M1", rewardCfg: "C1" }, ETH: { market: "M2", rewardCfg: "C2" }, SOL: { market: "M3", rewardCfg: "C3" }, DOGE: { market: "M4" } } };
  assert.deepEqual(rewardTargetsOfManifest(r5), [{ symbol: "BTC", market: "M1", rewardCfg: "C1" }, { symbol: "ETH", market: "M2", rewardCfg: "C2" }, { symbol: "SOL", market: "M3", rewardCfg: "C3" }]);
  assert.deepEqual(rewardTargetsOfManifest({}), []);
});

test("[create epoch + StartEpoch + ATA + wrap + create receipt + SubmitBid] fits ONE transaction (32-slot epochs leave no time for two)", () => {
  const k = () => Keypair.generate().publicKey;
  const me = Keypair.generate(), epoch = Keypair.generate(), receipt = Keypair.generate();
  const rm = k(), cfg = k(), ata = getAssociatedTokenAddressSync(NATIVE_MINT, me.publicKey), escrow = k();
  const tx = new Transaction({ feePayer: me.publicKey, blockhash: PublicKey.default.toBase58(), lastValidBlockHeight: 1 }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }),
    SystemProgram.createAccount({ fromPubkey: me.publicKey, newAccountPubkey: epoch.publicKey, lamports: EPOCH_RENT_LAMPORTS, space: EPOCH_SIZE, programId: rm }),
    rewardStartEpoch(rm, { cfg, epochAcc: epoch.publicKey, dex: k(), market: k(), quoteMint: k(), dexVault: k(), quoteVault: k(), percolator: k() }),
    createAssociatedTokenAccountIdempotentInstruction(me.publicKey, ata, me.publicKey, NATIVE_MINT),
    SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: ata, lamports: 1n }), createSyncNativeInstruction(ata),
    SystemProgram.createAccount({ fromPubkey: me.publicKey, newAccountPubkey: receipt.publicKey, lamports: BID_RECEIPT_RENT_LAMPORTS, space: BIDDER_SIZE, programId: rm }),
    rewardSubmitBid(rm, { cfg, epochAcc: epoch.publicKey, bidReceipt: receipt.publicKey, bidder: me.publicKey, bidderTargetTok: ata, targetEscrow: escrow, targetMint: NATIVE_MINT, amount: 1n }),
  );
  tx.sign(me, epoch, receipt);
  const len = tx.serialize().length;
  assert.ok(len <= 1232, `start+bid transaction is ${len} bytes`);
  assert.equal(EPOCH_RENT_LAMPORTS, 1_614_720);
  assert.equal(BID_RECEIPT_RENT_LAMPORTS, 1_726_080);
});
