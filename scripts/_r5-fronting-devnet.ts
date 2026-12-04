/** DEVNET ONLY. Proof that insurance is genuinely AT RISK on markets created with maxFrontBps = 10000 (percolator-lean
 *  e3e534d core, byte-identical to mainnet), on the round-5 rehearsal mirror in $OUT_DIR.
 *
 *  P  REAL Pyth, on the rehearsed r5 BTC market itself (manifest-r5.json: Pyth adapter, the prize userCross vs the AMM LP):
 *     a real price move is cranked through the adapter, the WINNER leg is refreshed before the loser -> insurance fronts
 *     it (insFronted > 0, winner capital up, insurance down by the same amount); the loser is refreshed -> repaid in full.
 *  O  operator-keyed twin markets on the same DEX (same risk params, maxFrontBps = maxInsDrawBps = 10000, oracleAuth = a
 *     throw-away operator key so the price can be moved at will):
 *     i    +20 bps, winner refreshed first              -> fronted
 *     ii   losers refreshed                              -> insFronted repaid senior, insurance restored, lastRampSlot stamped
 *     iv-b +20 bps inside the 150-slot cooldown          -> NOT fronted (posPnl stays pending); after the cooldown -> fronted
 *     iii  price walked > initial margin against a loser sitting at the IM edge, never refreshed; Liquidate mode 0
 *          -> its shortfall is WRITTEN OFF against the fronted amount: insurance ends permanently lower by the shortfall
 *     iv-a the liquidation leaves adlLong < ADL_ONE      -> a later winner refresh is NOT fronted although insurance
 *          would cover it and the ramp cooldown is over
 *     iv-c second twin with a tiny insurance: winner A (PnL > R + insurance) is refused, then winner B is refused too
 *          although B alone would fit (the check is on ALL credited winners); control: B first -> fronted
 *  A refused front is NOT an error: RefreshLeg succeeds and the posPnl simply stays on the leg — every check below
 *  asserts STATE (insurance, insFronted, capital, leg.posPnl, lastRampSlot, adl), never an error code.
 *
 *  Usage: OUT_DIR=<mirror> scripts/lean-r4-eth-devnet-run.sh scripts/_r5-fronting-devnet.ts [--skip-pyth]
 *  Env: R5_MANIFEST ($OUT_DIR/manifest-r5.json) */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as fs from "fs";
import {
  assertDevnet, MARKET_SIZE, PORTFOLIO_SIZE, INS_RECEIPT_SIZE, SIDE, TRADE_MODE, POS_SCALE, ADL_ONE,
  createMarket, initPortfolio, depositCollateral, depositInsurance, withdrawInsurance, refreshLeg, trade, liquidate, updateOracle, withLegRefresh,
  parseMarket, parsePortfolio, parseInsReceipt, parseDex, insWithdrawReadyAt, writeSecretFile, type Market, type Portfolio, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, Checks, conservation, deriveDexVault, sleep, customCode } from "./_r4-eth-lib.js";
import { cloneMarketParams, pythCranker, simulate, deficitMode } from "./_r5-lib.js";

const OUT_DIR = process.env.OUT_DIR;
if (!OUT_DIR) throw new Error("set OUT_DIR");
if (!process.env.SOLANA_RPC_URL) throw new Error("set SOLANA_RPC_URL (use scripts/lean-r4-eth-devnet-run.sh)");
const conn = makeConn(process.env.SOLANA_RPC_URL);
const N = readManifest(process.env.R5_MANIFEST ?? `${OUT_DIR}/manifest-r5.json`);
const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const P = new PublicKey(N.percolator), DEX = new PublicKey(N.dex), ADP = new PublicKey(N.oracleAdapter), MINT = new PublicKey(N.usdc), AMM = new PublicKey(N.ammVault.matcherProgram);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
/** Layout.lean RAMP_FRONT_COOLDOWN */
const COOLDOWN = 150n;
const ck = new Checks();
const evidence: { step: string; sigs: string[]; facts: Record<string, string> }[] = [];
let cur: { step: string; sigs: string[]; facts: Record<string, string> } = { step: "setup", sigs: [], facts: {} };
const begin = (step: string) => { cur = { step, sigs: [], facts: {} }; evidence.push(cur); console.log(`\n== ${step}`); };
const fact = (k: string, v: bigint | string | number) => { cur.facts[k] = typeof v === "bigint" ? v.toString() : String(v); };
const send = async (label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 400_000) => { const s = await sendTx(conn, funder, ixs, signers, cu); cur.sigs.push(`${label}: ${s}`); console.log(`    tx ${label}: ${s}`); return s; };
const mktBuf = async (k: PublicKey) => (await acct(conn, k))!;
const market = async (k: PublicKey): Promise<Market> => parseMarket(await mktBuf(k));
const pfl = async (k: PublicKey): Promise<Portfolio> => parsePortfolio((await acct(conn, k))!);
const total = (p: Portfolio) => p.capital + p.totalLockedMm;
const legPnl = (p: Portfolio, mid: bigint) => p.legs.find((l) => l.marketId === mid)?.posPnl ?? 0n;
const slotNow = async () => BigInt(await conn.getSlot("confirmed"));
async function waitSlot(target: bigint, why: string) { let s = await slotNow(); if (s <= target) console.log(`    waiting ${target - s + 1n} slots (${why})`); while (s <= target) { await sleep(Math.min(Number(target - s + 1n) * 420, 20_000)); s = await slotNow(); } }
/** RefreshLeg and wait until the account shows the refresh */
async function refresh(label: string, mkt: PublicKey, portfolio: PublicKey) {
  const s0 = await slotNow();
  await send(label, [refreshLeg(P, { dex: DEX, market: mkt, portfolio })]);
  const mid = (await market(mkt)).marketId;
  for (let i = 0; i < 30; i++) { const p = await pfl(portfolio); const l = p.legs.find((x) => x.marketId === mid); if (!l || l.lastRefreshSlot >= s0) return; await sleep(500); }
}
const snap = async (mkt: PublicKey, ps: Record<string, PublicKey>) => {
  const b = await mktBuf(mkt), m = parseMarket(b), out: Record<string, Portfolio> = {};
  for (const [n, k] of Object.entries(ps)) out[n] = await pfl(k);
  return { m, def: deficitMode(b), p: out, slot: await slotNow() };
};

// ====================================================================== P: real Pyth on the rehearsed r5 market
async function pythFront() {
  begin("P real-Pyth front + repay on the rehearsed r5 BTC market (prize userCross vs the AMM LP)");
  const e = N.markets.BTC, MKT = new PublicKey(e.market), UC = new PublicKey(N.prizes.userCross), LP = new PublicKey(N.ammVault.lpPortfolio);
  const cr = pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(e.adapterCfg), percolator: P, market: MKT, feedId: N.pythOracle.markets.BTC.feedId, symbol: "BTC", shardId: N.pythOracle.shardId, treasuryId: N.pythOracle.treasuryId, seedTag: "r5p", log: (l) => console.log(`    ${l}`) });
  const mid = BigInt(e.marketId);
  // settle both legs first so that the move below is the only unsettled PnL
  await refresh("pre-refresh userCross", MKT, UC); await refresh("pre-refresh LP", MKT, LP);
  let m0 = await market(MKT);
  if (m0.insFronted > 0n) { ck.ok(false, "the market already carries a front"); return; }
  let moved: Market | null = null, sig: string | null = null;
  for (let i = 0; i < 12 && !moved; i++) {
    const r = await cr.crank();
    if (r.market.markPrice !== m0.markPrice) { moved = r.market; sig = r.sig; } else await sleep(5000);
  }
  if (!moved) { ck.ok(false, "Pyth did not move in a minute"); return; }
  if (sig) cur.sigs.push(`pyth post + adapter crank: ${sig}`);
  console.log(`    Pyth crank: mark $${U(m0.markPrice)} -> $${U(moved.markPrice)} (lastRampSlot ${moved.lastRampSlot})`);
  if (moved.lastRampSlot !== 0n && (await slotNow()) - moved.lastRampSlot <= COOLDOWN) await waitSlot(moved.lastRampSlot + COOLDOWN, "ramp cooldown stamped by the crank");
  const up = moved.markPrice > m0.markPrice, W = up ? UC : LP, L = up ? LP : UC, wName = up ? "userCross (long)" : "AMM LP (short)", lName = up ? "AMM LP (short)" : "userCross (long)";
  const a = await snap(MKT, { W, L });
  await refresh(`refresh WINNER ${wName}`, MKT, W);
  const b = await snap(MKT, { W, L });
  const fronted = b.m.insFronted - a.m.insFronted, gain = total(b.p.W) - total(a.p.W);
  fact("markBefore", m0.markPrice); fact("markAfter", moved.markPrice); fact("winner", wName); fact("insuranceBefore", a.m.insurance); fact("insuranceAfterFront", b.m.insurance); fact("insFronted", b.m.insFronted); fact("winnerGain", gain);
  ck.ok(fronted > 0n && a.m.insurance - b.m.insurance === fronted && gain === fronted + (a.m.realizedPool - b.m.realizedPool) && legPnl(b.p.W, mid) === 0n,
    `FRONTED on a Pyth move: winner ${wName} refreshed first -> capital +$${U(gain)}, insurance $${U(a.m.insurance)} -> $${U(b.m.insurance)} (-$${U(fronted)}), insFronted ${a.m.insFronted} -> ${b.m.insFronted}, realizedPool ${a.m.realizedPool} -> ${b.m.realizedPool}`);
  await refresh(`refresh LOSER ${lName}`, MKT, L);
  const c = await snap(MKT, { W, L });
  fact("insuranceAfterRepay", c.m.insurance); fact("loserPaid", total(b.p.L) - total(c.p.L));
  ck.ok(c.m.insFronted === 0n && c.m.insurance === a.m.insurance && total(b.p.L) - total(c.p.L) >= fronted && c.m.lastRampSlot >= b.slot - 5n,
    `REPAID: loser ${lName} refreshed -> paid $${U(total(b.p.L) - total(c.p.L))}, insFronted ${b.m.insFronted} -> 0, insurance back to $${U(c.m.insurance)}, lastRampSlot stamped ${c.m.lastRampSlot} (fronting pauses ${COOLDOWN} slots)`);
}

// ====================================================================== O: operator-keyed twins
async function twins() {
  begin("O setup: operator-keyed twin markets (r5 BTC risk params, maxFrontBps = maxInsDrawBps = 10000)");
  const r5 = await market(new PublicKey(N.markets.BTC.market));
  const dex = parseDex((await acct(conn, DEX))!);
  const opPath = `${OUT_DIR}/fronting-operator-keypair.json`;
  if (!fs.existsSync(opPath)) writeSecretFile(opPath, JSON.stringify(Array.from(Keypair.generate().secretKey)));
  const operator = loadKp(opPath);
  const P0 = 50_000n * POS_SCALE;
  const rent = (n: number) => conn.getMinimumBalanceForRentExemption(n);
  const mkMarket = async (label: string) => {
    const kp = Keypair.generate();
    const params = cloneMarketParams({ ...r5, rewardBps: 0n } as Market, { initPrice: P0, maxFrontBps: 10_000n, maxInsDrawBps: 10_000n });
    await send(`create ${label}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rent(MARKET_SIZE), space: MARKET_SIZE, programId: P }),
      createMarket(P, { dex: DEX, market: kp.publicKey, mint: MINT, oracleAuth: operator.publicKey, creator: O, creatorToken: fTok, feeVault: dex.feeVault, params })], [kp]);
    return kp.publicKey;
  };
  const mkPfl = async (label: string, amount: bigint) => {
    const kp = Keypair.generate();
    await send(`portfolio ${label}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rent(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
      initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: O }), depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount })], [kp]);
    return kp.publicKey;
  };
  const insure = async (label: string, mkt: PublicKey, amount: bigint) => {
    const kp = Keypair.generate();
    await send(`insurance ${label}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rent(INS_RECEIPT_SIZE), space: INS_RECEIPT_SIZE, programId: P }),
      depositInsurance(P, V, { market: mkt, receipt: kp.publicKey, lp: O, sourceToken: fTok, amount })], [kp]);
    return kp.publicKey;
  };
  const open = async (label: string, mkt: PublicKey, long: PublicKey, short: PublicKey, qty: bigint) =>
    send(`open ${label}`, (await withLegRefresh(conn, [trade(P, { dex: DEX, market: mkt, longPortfolio: long, longOwner: O, shortPortfolio: short, shortOwner: O, mode: TRADE_MODE.OPEN, qty })], { percolator: P, matcher: AMM })).instructions);
  /** operator price move of `bps` (never in the slot right after the previous update: dt >= 2 keeps the full maxMove) */
  const move = async (mkt: PublicKey, bps: bigint): Promise<Market> => {
    for (let i = 0; ; i++) {
      const m = await market(mkt);
      await waitSlot(m.lastOracleSlot + 2n, "oracle pacing");
      const price = (m.markPrice * (10_000n + bps)) / 10_000n;
      try { await send(`oracle ${bps > 0n ? "+" : ""}${bps} bps -> $${U(price)}`, [updateOracle(P, { market: mkt, oracleAuth: operator.publicKey, price })], [operator]); }
      catch (e) { if (customCode(e) === 104 && i < 6) { await sleep(1200); continue; } throw e; }
      for (let k = 0; k < 30; k++) { const m2 = await market(mkt); if (m2.lastOracleSlot > m.lastOracleSlot) return m2; await sleep(400); }
      throw new Error("oracle update not visible");
    }
  };
  const edge = (qty: bigint, px: bigint) => { const n = (qty * px + POS_SCALE - 1n) / POS_SCALE; return (n * r5.imBps + 9999n) / 10_000n + (n * r5.tradeFeeBps + 9999n) / 10_000n + 3n; };

  // ---------------------------------------------------------------- twin F1
  const F1 = await mkMarket("twin F1");
  const W = await mkPfl("W (long 0.02 BTC)", 300n * POS_SCALE), L1 = await mkPfl("L1 (short 0.01 BTC at the IM edge)", edge(10_000n, P0)), L2 = await mkPfl("L2 (short 0.01 BTC)", 300n * POS_SCALE);
  await open("W/L1 10000", F1, W, L1, 10_000n); await open("W/L2 10000", F1, W, L2, 10_000n);
  const R1 = await insure("F1 $500", F1, 500n * POS_SCALE);
  const ps = { W, L1, L2 };
  const mid = (await market(F1)).marketId;
  const s0 = await snap(F1, ps);
  const I0 = s0.m.insurance;
  fact("market", F1.toBase58()); fact("insurance", I0); fact("maxFrontBps", s0.m.maxFrontBps); fact("operator", operator.publicKey.toBase58());
  ck.ok(s0.m.maxFrontBps === 10_000n && s0.m.maxInsDrawBps === 10_000n && s0.m.oiLong === 20_000n && s0.m.insFronted === 0n && s0.m.lastRampSlot === 0n && I0 >= 500n * POS_SCALE,
    `twin F1 ${F1.toBase58()}: maxFrontBps 10000, oi 20000/20000 (W long vs L1 + L2 short) at $${U(s0.m.markPrice)}, insurance $${U(I0)}, L1 collateral $${U(total(s0.p.L1))} (IM edge)`);

  begin("O-i winner refreshed before the losers -> insurance fronts");
  const m1 = await move(F1, 20n);
  const a = await snap(F1, ps);
  await refresh("refresh WINNER W", F1, W);
  const b = await snap(F1, ps);
  const f1 = b.m.insFronted, g1 = total(b.p.W) - total(a.p.W);
  fact("mark", m1.markPrice); fact("fronted", f1); fact("winnerGain", g1); fact("insuranceAfter", b.m.insurance);
  ck.ok(m1.lastRampSlot === 0n, `+20 bps did not stamp a ramp (lastRampSlot ${m1.lastRampSlot})`);
  ck.ok(f1 > 0n && g1 === f1 && I0 - b.m.insurance === f1 && a.m.realizedPool === 0n && legPnl(b.p.W, mid) === 0n,
    `FRONTED: W capital +$${U(g1)} with realizedPool 0 — insurance $${U(I0)} -> $${U(b.m.insurance)}, insFronted 0 -> ${f1} ($${U(f1)})`);

  begin("O-ii losers refreshed -> insFronted repaid senior, insurance restored");
  await refresh("refresh LOSER L1", F1, L1); await refresh("refresh LOSER L2", F1, L2);
  const c = await snap(F1, ps);
  fact("insuranceAfter", c.m.insurance); fact("lastRampSlot", c.m.lastRampSlot);
  ck.ok(c.m.insFronted === 0n && c.m.insurance === I0 && total(b.p.L1) + total(b.p.L2) - total(c.p.L1) - total(c.p.L2) >= f1,
    `REPAID: L1 + L2 paid $${U(total(b.p.L1) + total(b.p.L2) - total(c.p.L1) - total(c.p.L2))}, insFronted ${f1} -> 0, insurance back to $${U(c.m.insurance)} (== before)`);
  ck.ok(c.m.lastRampSlot > 0n && c.m.lastRampSlot >= b.slot - 2n, `the repayment stamped lastRampSlot = ${c.m.lastRampSlot}: new fronting pauses for ${COOLDOWN} slots`);

  begin("O-iv-b ramp cooldown: the same winner is NOT fronted inside the cooldown, and IS fronted after it");
  const m2 = await move(F1, 20n);
  await refresh("refresh WINNER W (inside the cooldown)", F1, W);
  const d = await snap(F1, ps);
  const pend = legPnl(d.p.W, mid);
  fact("pendingPosPnl", pend); fact("slotsSinceRamp", d.slot - d.m.lastRampSlot);
  ck.ok(m2.lastRampSlot === c.m.lastRampSlot && d.slot - d.m.lastRampSlot <= COOLDOWN && pend > 0n && d.m.insFronted === 0n && d.m.insurance === I0 && total(d.p.W) === total(c.p.W) && d.m.adlLong === ADL_ONE && d.m.adlShort === ADL_ONE,
    `REFUSED (silently): ${d.slot - d.m.lastRampSlot} slots after the stamp W's +$${U(pend)} stays pending on the leg — insurance $${U(d.m.insurance)} untouched, insFronted 0, adl healthy, insurance ample`);
  await waitSlot(d.m.lastRampSlot + COOLDOWN, "RAMP_FRONT_COOLDOWN");
  await refresh("refresh WINNER W (after the cooldown)", F1, W);
  const e = await snap(F1, ps);
  fact("frontedAfterCooldown", e.m.insFronted);
  ck.ok(e.m.insFronted === pend && I0 - e.m.insurance === pend && legPnl(e.p.W, mid) === 0n && total(e.p.W) - total(d.p.W) === pend, `FRONTED after the cooldown: the same $${U(pend)} is now paid by insurance ($${U(I0)} -> $${U(e.m.insurance)}), insFronted ${e.m.insFronted}`);
  { // a front in flight pins every insurance LP's exit (118), cooldown or not
    const rc = parseInsReceipt((await acct(conn, R1))!);
    for (let i = 0; i < 60 && !insWithdrawReadyAt(rc, await conn.getSlot("confirmed")).ready; i++) await sleep(2000);
    const r = await simulate(conn, O, [withdrawInsurance(P, V, { market: F1, receipt: R1, lp: O, destToken: fTok, burnShares: rc.shares })]);
    ck.ok(r.code === 118, `while insFronted > 0, WithdrawInsurance simulates ${r.name} (deposit cooldown over, adl healthy): a front in flight pins the insurance LP`);
  }

  begin("O-iii loser driven bankrupt before repaying, Liquidate mode 0 -> the fronted amount is written off");
  for (let i = 0; i < 6; i++) { await move(F1, 20n); await refresh(`refresh WINNER W (front ${i + 2})`, F1, W); }
  const g = await snap(F1, ps);
  const F = g.m.insFronted;
  ck.ok(F > e.m.insFronted && I0 - g.m.insurance === F && g.m.lastRampSlot === c.m.lastRampSlot, `six more +20 bps fronts: insFronted $${U(F)}, insurance $${U(g.m.insurance)} (= $${U(I0)} - fronted)`);
  let mm = g.m;
  const stop = (P0 * 11_080n) / 10_000n;
  while (mm.markPrice < stop) mm = await move(F1, 90n);            // > 10% against L1, which was last settled at +20 bps
  const h = await snap(F1, ps);
  const liqSig = await send("Liquidate L1 mode 0 (never refreshed since step ii)", [liquidate(P, V, { market: F1, portfolio: L1, liquidatorToken: fTok, mode: 0, reqQty: 0n })]);
  await sleep(2000);
  const tx = await conn.getTransaction(liqSig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
  const ev = (tx?.meta?.logMessages ?? []).map((x) => /Program log: 0x3, (0x[0-9a-f]+), (0x[0-9a-f]+), (0x[0-9a-f]+), (0x[0-9a-f]+)/.exec(x)).find(Boolean);
  // The event's 4th value is the shortfall LEFT after the write-off (writeOffShortfall returns sf - min(sf, insFronted)):
  // 0 here, because insurance absorbed all of it. The written-off amount is read from the state: what did NOT come back.
  const unfronted = ev ? BigInt(ev[4]) : -1n;
  const k = await snap(F1, ps);
  const repaid = k.m.insurance - h.m.insurance, writtenOff = F - repaid;
  // independent: L1's loss since its last settlement (step ii, at m1) minus everything it owned
  const l1Loss = (10_000n * (h.m.markPrice - m1.markPrice) + POS_SCALE - 1n) / POS_SCALE, expected = l1Loss - total(h.p.L1);
  fact("markAtLiquidation", h.m.markPrice); fact("frontedBefore", F); fact("l1UnsettledLoss", l1Loss); fact("l1Collateral", total(h.p.L1)); fact("bankruptShortfall", expected); fact("writtenOff", writtenOff); fact("repaidFromCollateral", repaid);
  fact("unfrontedShortfallInEvent", unfronted); fact("insuranceBeforeFronting", I0); fact("insuranceAfter", k.m.insurance); fact("deficitMode", k.def);
  ck.ok(expected > 0n && total(k.p.L1) === 0n && !k.p.L1.legs.some((l) => l.marketId === mid && l.side !== SIDE.FLAT),
    `L1 was BANKRUPT at $${U(h.m.markPrice)}: unsettled loss $${U(l1Loss)} > everything it owned $${U(total(h.p.L1))} (shortfall $${U(expected)}); Liquidate mode 0 closed the leg and took the whole collateral`);
  ck.ok(k.m.insFronted === 0n && writtenOff > 0n && k.m.insurance === I0 - writtenOff && (writtenOff > expected ? writtenOff - expected : expected - writtenOff) <= 5n,
    `WRITTEN OFF: insFronted $${U(F)} -> 0, of which only $${U(repaid)} came back from L1's collateral and $${U(writtenOff)} (== the bankrupt shortfall) was written off — insurance is $${U(k.m.insurance)} = $${U(I0)} - $${U(writtenOff)}: PERMANENTLY LOWER`);
  ck.ok(unfronted === 0n && k.def === 0, `the shortfall was fully absorbed by insurance: the liquidation event reports 0 UNFRONTED shortfall, no deficit mode (deficitMode ${k.def}) — the winners lost nothing, the insurance LP paid`);
  await refresh("refresh LOSER L2 (solvent)", F1, L2);
  const k2 = await snap(F1, ps);
  ck.ok(k2.m.insurance === I0 - writtenOff && k2.m.insFronted === 0n, `after the solvent loser L2 settled too, insurance is still $${U(k2.m.insurance)} — nothing brings the $${U(writtenOff)} back`);

  begin("O-iv-a adl != ADL_ONE pauses fronting (after the ramp cooldown, with ample insurance)");
  ck.ok(k2.m.adlLong < ADL_ONE && k2.m.adlShort === ADL_ONE, `the mode-0 liquidation left oi ${k2.m.oiLong}/${k2.m.oiShort} rawBasis ${k2.m.rawBasisLong}/${k2.m.rawBasisShort}: adlLong ${k2.m.adlLong} < 1e9`);
  await refresh("refresh WINNER W (settles the ramp; paid from realizedPool as far as it reaches)", F1, W);
  const q0 = await snap(F1, ps);
  await waitSlot(q0.m.lastRampSlot + COOLDOWN, "RAMP_FRONT_COOLDOWN after the liquidation");
  const m5 = await move(F1, 20n);
  const q1 = await snap(F1, ps);
  await refresh("refresh WINNER W (adlLong < ADL_ONE)", F1, W);
  const q2 = await snap(F1, ps);
  const pend2 = legPnl(q2.p.W, mid);
  fact("adlLong", q2.m.adlLong); fact("pendingPosPnl", pend2); fact("slotsSinceRamp", q2.slot - q2.m.lastRampSlot); fact("insurance", q2.m.insurance); fact("realizedPool", q2.m.realizedPool); fact("totalPosPnl", q2.m.totalPosPnl);
  ck.ok(m5.lastRampSlot === q0.m.lastRampSlot && q2.slot - q2.m.lastRampSlot > COOLDOWN && q2.def === 0 && pend2 > 0n && q2.m.realizedPool < q2.m.totalPosPnl && q2.m.realizedPool + q2.m.insurance >= q2.m.totalPosPnl
    && q2.m.insFronted === 0n && q2.m.insurance === q1.m.insurance,
    `REFUSED (silently): ${q2.slot - q2.m.lastRampSlot} slots after the last stamp, no deficit mode, realizedPool $${U(q2.m.realizedPool)} + insurance $${U(q2.m.insurance)} >= totalPosPnl $${U(q2.m.totalPosPnl)} — yet W's $${U(pend2)} stays pending and insurance is untouched: adlLong ${q2.m.adlLong} != ADL_ONE is what pauses fronting`);
  await refresh("refresh LOSER L2", F1, L2); await refresh("refresh WINNER W (now backed by realizedPool)", F1, W);
  const q3 = await snap(F1, ps);
  ck.ok(q3.m.insurance === q2.m.insurance && q3.m.insFronted === 0n, `once the loser paid, W is settled from realizedPool (pending $${U(legPnl(q3.p.W, mid))}); insurance unchanged $${U(q3.m.insurance)}`);

  // ---------------------------------------------------------------- twin F2: the all-winners coverage check
  begin("O-iv-c coverage: R + available insurance must cover ALL credited winners");
  const F2 = await mkMarket("twin F2");
  const WA = await mkPfl("WA (long 0.02 BTC)", 300n * POS_SCALE), WB = await mkPfl("WB (long 0.001 BTC)", 50n * POS_SCALE), LS = await mkPfl("LS (short 0.021 BTC)", 400n * POS_SCALE);
  await open("WA/LS 20000", F2, WA, LS, 20_000n); await open("WB/LS 1000", F2, WB, LS, 1_000n);
  await insure("F2 $1", F2, 1n * POS_SCALE);
  const p2 = { WA, WB, LS }, mid2 = (await market(F2)).marketId;
  const t0 = await snap(F2, p2), J0 = t0.m.insurance;
  const n1 = await move(F2, 20n);
  await refresh("refresh WINNER WA (PnL > insurance)", F2, WA);
  const t1 = await snap(F2, p2);
  const pa = legPnl(t1.p.WA, mid2);
  ck.ok(n1.lastRampSlot === 0n && pa > J0 && t1.m.insFronted === 0n && t1.m.insurance === J0 && t1.m.totalPosPnl === pa && t1.m.adlLong === ADL_ONE && t1.m.adlShort === ADL_ONE,
    `twin F2 ${F2.toBase58()}: insurance $${U(J0)}, no ramp, adl healthy; WA's +$${U(pa)} > R 0 + insurance -> REFUSED, pending, totalPosPnl $${U(t1.m.totalPosPnl)}`);
  await refresh("refresh WINNER WB (PnL < insurance, but WA is pending)", F2, WB);
  const t2 = await snap(F2, p2);
  const pb = legPnl(t2.p.WB, mid2);
  fact("market", F2.toBase58()); fact("insurance", J0); fact("pendingA", pa); fact("pendingB", pb); fact("totalPosPnl", t2.m.totalPosPnl);
  ck.ok(pb > 0n && pb < J0 && t2.m.totalPosPnl === pa + pb && t2.m.insFronted === 0n && t2.m.insurance === J0 && total(t2.p.WB) === total(t1.p.WB),
    `REFUSED (silently): WB's +$${U(pb)} alone would fit in insurance $${U(J0)}, but R + insurance < totalPosPnl $${U(t2.m.totalPosPnl)} (WA + WB) -> nothing fronted`);
  await refresh("refresh LOSER LS", F2, LS); await refresh("refresh WA (from realizedPool)", F2, WA); await refresh("refresh WB (from realizedPool)", F2, WB);
  const t3 = await snap(F2, p2);
  ck.ok(t3.m.totalPosPnl === 0n && t3.m.insurance === J0 && t3.m.insFronted === 0n && t3.m.lastRampSlot === 0n, `after the loser paid, both winners are settled from realizedPool; insurance $${U(t3.m.insurance)} untouched, no ramp stamp`);
  const n2 = await move(F2, 20n);
  await refresh("control: refresh WINNER WB FIRST", F2, WB);
  const t4 = await snap(F2, p2);
  fact("controlFronted", t4.m.insFronted);
  ck.ok(n2.lastRampSlot === 0n && t4.m.insFronted > 0n && t4.m.insFronted < J0 && J0 - t4.m.insurance === t4.m.insFronted && legPnl(t4.p.WB, mid2) === 0n,
    `CONTROL: same market, same move, WB refreshed FIRST (the only credited winner) -> FRONTED $${U(t4.m.insFronted)} (insurance $${U(J0)} -> $${U(t4.m.insurance)})`);
  await refresh("refresh WINNER WA (does not fit in what is left)", F2, WA);
  const t5 = await snap(F2, p2);
  ck.ok(legPnl(t5.p.WA, mid2) > 0n && t5.m.insFronted === t4.m.insFronted && t5.m.insurance === t4.m.insurance, `and WA after it is refused again (pending $${U(legPnl(t5.p.WA, mid2))})`);
  await refresh("refresh LOSER LS", F2, LS);
  const t6 = await snap(F2, p2);
  ck.ok(t6.m.insFronted === 0n && t6.m.insurance === J0, `the loser repays the front: insurance back to $${U(t6.m.insurance)}`);
}

(async () => {
  await assertDevnet(conn);
  console.log(`R5 fronting proof on devnet: percolator ${P.toBase58()} DEX ${DEX.toBase58()}`);
  if (!process.argv.includes("--skip-pyth")) await pythFront();
  if (!process.argv.includes("--skip-twins")) await twins();
  begin("conservation");
  const c = await conservation(conn, P, DEX);
  ck.ok(c.ok, `V == SPL == C+I+R+S+Rew ${c.line}`);
  fs.writeFileSync(`${OUT_DIR}/fronting-evidence.json`, JSON.stringify({ at: new Date().toISOString(), percolator: P.toBase58(), dex: DEX.toBase58(), pass: ck.pass, failed: ck.fails, steps: evidence }, null, 2) + "\n");
  console.log(`\nR5-FRONTING-PROOF: ${ck.pass} ok, ${ck.fails.length} failed -> ${OUT_DIR}/fronting-evidence.json`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error("ERR", String((e as Error)?.message ?? e).replace(/api-key=[^ "&]*/g, "api-key=***").slice(0, 700)); process.exit(1); });
