/** DEVNET ONLY. Round-5 market-parameter experiments on a v2 (a603814) devnet deployment (the manifest of
 *  scripts/lean-v2-deploy.ts --devnet): IM 20% / MM 10% / liqFee 50 / maxMove MAX_MOVE_BPS (default 20).
 *
 *    A  CENSORSHIP (operator-oracle market CEN): a long is walked to maintenance margin, then NOBODY liquidates while
 *       the oracle keeps moving against it as fast as the program allows. Measured: updates and slots from "liquidatable"
 *       to "first bad debt", the mark move per update against the slots since the previous one (the catch-up rule), and
 *       one update after a deliberate gap. Then the PRODUCTION keeper (WINDDOWN_CLOSE=on from its first tick) liquidates
 *       the bankrupt leg (no buffer: the market winds down) and, after the exit window, finishes the wind-down.
 *    B  LIQUIDATION (market LQ2, buffer funded): the same keeper takes a solvent under-margined leg over (mode 1).
 *    C  AMM HEADROOM (Pyth-adapter market P20 created with its mark LAG_BPS below the real BTC feed, so the mark lags
 *       the feed and catches up one clamped crank at a time): at every step the opening quotes of an AMM with the r4
 *       parameters and one with the "tight" profile are simulated (buy and sell), and a REDUCING fill against an LP that
 *       holds inventory. Also the lamports one Pyth crank costs.
 *  Everything is recorded in <manifest dir>/proof/params-<maxMove>.json. No secret is printed. */
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  LEAN_ABI, assertDevnet, maskSecrets, manifestAbi, PORTFOLIO_SIZE, SIDE, TRADE_MODE, FEED_TYPE, STATUS, POS_SCALE,
  createMarketV2, marketParamsV2Problem, updateOracle, initPortfolio, depositCollateral, depositBuffer, trade, withLegRefresh, oracleAmmTradeFresh, oracleAmmInit, setPortfolioMatcher, adapterInit,
  slotsToMoveBps, deriveDexVault, deriveOracleAuth, parseMarket, parsePortfolio, marketState, portfolioState, evaluatePortfolio, type VaultAccounts, type MarketParamsV2,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, sleep } from "./_r4-eth-lib.js";
import { pythCranker, simulate } from "./_r5-lib.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MANI_PATH = process.env.V2_MANIFEST ?? `${REPO}/lean-devnet/06b4f17/manifest-v2-devnet.json`;
const KEY_DIR = process.env.V2_DEVNET_KEY_DIR ?? `${HOME}/.config/solana/lean-06b4f17-devnet`;
const MAX_MOVE = BigInt(process.env.MAX_MOVE_BPS ?? "20"), LAG_BPS = BigInt(process.env.LAG_BPS ?? "250");
const ONLY = (process.env.ONLY ?? "A,B,C").split(",");
const IM = BigInt(process.env.IM_BPS ?? "2000"), MM = BigInt(process.env.MM_BPS ?? "1000");
/** collateral of the 1.0-unit test position opened at $100: its initial margin + $0.10 */
const VICTIM_USD = IM * 10_000n + 100_000n;
const mani = readManifest(MANI_PATH);
if (manifestAbi(mani) !== "v2" || !String(mani.cluster).startsWith("devnet")) throw new Error(`${MANI_PATH} is not a devnet v2 manifest`);
const OUT = `${path.dirname(MANI_PATH)}/proof/params-${MAX_MOVE}${process.env.TAG ?? ""}.json`;
const st: any = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : { maxMoveBps: Number(MAX_MOVE) };
const save = () => fs.writeFileSync(OUT, JSON.stringify(st, null, 1) + "\n");
const rpcUrl = process.env.SOLANA_RPC_URL ?? `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = makeConn(rpcUrl);
const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey, liqKey = loadKp(`${KEY_DIR}/liquidator.json`);
const V2 = LEAN_ABI.v2;
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), AMM = new PublicKey(mani.oracleAmmMatcher), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const say = (l: string) => console.log(maskSecrets(l));
const PARAMS: MarketParamsV2 = { initPrice: 100_000_000n, imBps: IM, mmBps: MM, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: MAX_MOVE, maxOi: 1_000_000_000_000n, exitWindow: 10n, maxStaleness: 9000n, minMm: 1_000_000n, rewardRecipient: O, maxFrontBps: 5000n };
const send = async (label: string, ixs: TransactionInstruction[], signers: Keypair[] = []) => { await assertDevnet(conn); const s = await sendTx(conn, funder, ixs, signers, 800_000); (st.signatures ??= {})[label] = s; save(); await sleep(900); return s; };
const market = async (k: PublicKey) => parseMarket((await acct(conn, k))!);
const pfl = async (k: PublicKey) => parsePortfolio((await acct(conn, k))!);
const slotNow = async () => BigInt(await conn.getSlot("confirmed"));
const rentOf = (n: number) => conn.getMinimumBalanceForRentExemption(n);
async function newPortfolio(owner: Keypair, amount: bigint) {
  const kp = Keypair.generate();
  await send(`pfl.${kp.publicKey.toBase58().slice(0, 6)}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rentOf(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
    initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: owner.publicKey }), depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount })], [kp, owner]);
  return kp.publicKey;
}
async function newMarket(label: string, params: MarketParamsV2) {
  const prob = marketParamsV2Problem(params); if (prob) throw new Error(`${label}: ${prob}`);
  const mKp = Keypair.generate();
  await send(`${label}.market`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mKp.publicKey, lamports: await rentOf(V2.sizes.market), space: V2.sizes.market, programId: P }),
    createMarketV2(P, { dex: DEX, market: mKp.publicKey, mint: MINT, oracleAuth: O, creator: O, params })], [mKp]);
  return mKp.publicKey;
}
/** ONE oracle update toward `target` at the largest step the program accepts; returns what it did */
async function push(mkt: PublicKey, target: bigint) {
  for (let i = 0; i < 40; i++) {
    const m = await market(mkt), slot = await slotNow(), dt = slot > m.lastOracleSlot ? slot - m.lastOracleSlot : 1n;
    if (dt < 2n && m.markPrice !== target) { await sleep(450); continue; }   // wait one slot: the full step needs dt >= 2
    // the LARGEST step UpdateOracle accepts (Program.lean:1038-1041, :1063): mark * maxMove / 1e4, half of it when the update
    // lands in the slot right after the previous one. (clampPush, the keepers' step, stays below half of that: an r4 habit.)
    const maxAllowed = (m.markPrice * (dt === 1n && m.maxMoveBps > 1n ? m.maxMoveBps >> 1n : m.maxMoveBps)) / 10_000n;
    const gapPx = target > m.markPrice ? target - m.markPrice : m.markPrice - target, stepPx = gapPx < maxAllowed ? gapPx : maxAllowed;
    const px = target > m.markPrice ? m.markPrice + stepPx : m.markPrice - stepPx;
    try { await sendTx(conn, funder, [updateOracle(P, { market: mkt, oracleAuth: O, price: px })], [], 200_000); } catch { await sleep(300); continue; }
    const m1 = await market(mkt);
    if (m1.lastOracleSlot === m.lastOracleSlot) continue;
    const d = m1.markPrice > m.markPrice ? m1.markPrice - m.markPrice : m.markPrice - m1.markPrice;
    return { dt: m1.lastOracleSlot - m.lastOracleSlot, moveBpsE2: (d * 1_000_000n) / m.markPrice, mark: m1.markPrice, slot: m1.lastOracleSlot };
  }
  throw new Error("push: no oracle update landed");
}
async function evalLeg(mkt: PublicKey, k: PublicKey) {
  const ps = portfolioState(k, (await acct(conn, k))!), ms = new Map([[mkt.toBase58(), marketState(mkt, (await acct(conn, mkt))!)]]);
  return evaluatePortfolio(ps, ms, (await slotNow()) + 1n)[0];
}
const bilateral = async (label: string, mkt: PublicKey, long: [PublicKey, Keypair], short: [PublicKey, Keypair], mode: number, qty: bigint) =>
  send(label, (await withLegRefresh(conn, [trade(P, { dex: DEX, market: mkt, longPortfolio: long[0], longOwner: long[1].publicKey, shortPortfolio: short[0], shortOwner: short[1].publicKey, mode: mode as any, qty })], { percolator: P })).instructions, [long[1], short[1]].filter((k) => !k.publicKey.equals(O)));
function keeper(symbols: Record<string, PublicKey>, outFile: string) {
  const km = `${path.dirname(MANI_PATH)}/proof/manifest-params-keeper-${MAX_MOVE}${process.env.TAG ?? ""}.json`;
  writeManifest(km, { ...mani, markets: { ...mani.markets, ...Object.fromEntries(Object.entries(symbols).map(([n, k]) => [n, { market: k.toBase58() }])) }, smoke: undefined, signatures: undefined });
  const tmp = fs.mkdtempSync("/tmp/lean-v2-params-");
  const out = spawnSync("npx", ["tsx", `${REPO}/scripts/_lean-liquidator.ts`, "--live", "--once"], { encoding: "utf8", cwd: REPO, maxBuffer: 1 << 24,
    env: { ...process.env, LEAN_MANIFEST: km, LEAN_RPC_URL: rpcUrl, LEAN_SYMBOLS: Object.keys(symbols).join(","), LIQUIDATOR_KEYPAIR: `${KEY_DIR}/liquidator.json`, BUDGET_DIR: `${tmp}/b`, LOCK_FILE: `${tmp}/l`, HEALTH_FILE: `${tmp}/h.json`, REFRESH_MIN_LOSS_USD: "1000000", WINDDOWN_CLOSE: "on" } });
  const log = maskSecrets(`${out.stdout ?? ""}${out.stderr ?? ""}`).split("\n").filter((l) => l && !/npm warn/.test(l));
  fs.appendFileSync(`${path.dirname(MANI_PATH)}/proof/${outFile}`, log.join("\n") + "\n");
  for (const l of log.filter((x) => /LIQUIDATED|WIND-DOWN|FAILED|ALARM/.test(x))) say(`    keeper| ${l.slice(0, 520)}`);
  return { status: out.status, log: log.join("\n") };
}

// ============================================================================ A censorship
async function censorship() {
  say(`\n[A CENSORSHIP at IM ${IM} / MM ${MM} / liqFee 50 / maxMove ${MAX_MOVE}: how long can a liquidation be withheld before bad debt appears]`);
  const a: any = (st.A ??= {});
  const vKey = funder;
  if (!a.market) { a.market = (await newMarket("CEN", PARAMS)).toBase58(); save(); }
  const M = new PublicKey(a.market);
  if (!a.victim) { a.victim = (await newPortfolio(vKey, VICTIM_USD)).toBase58(); a.maker = (await newPortfolio(funder, 60_000_000n)).toBase58(); save(); }
  const VIC = new PublicKey(a.victim), MK = new PublicKey(a.maker);
  if (!a.opened) { await push(M, 100_000_000n); await bilateral("CEN.open", M, [VIC, vKey], [MK, funder], TRADE_MODE.OPEN, 1_000_000n); a.opened = true; save(); }
  if (!a.result) {
    // phase 1: down to maintenance margin (the keeper would act here)
    const samples: { dt: string; bps: number }[] = [];
    let ev = await evalLeg(M, VIC), target = 50_000_000n;
    while (!ev.liq.liquidatable) { const r = await push(M, target); samples.push({ dt: r.dt.toString(), bps: Number(r.moveBpsE2) / 100 }); ev = await evalLeg(M, VIC); }
    const m0 = await market(M), s0 = await slotNow();
    say(`    at $${U(m0.markPrice)} the long is LIQUIDATABLE: eq $${U(ev.liq.eq)} < MM $${U(ev.liq.mm)} (slot ${s0}) — nobody liquidates from here on`);
    // phase 2: maximum adverse move per update until the first bad debt
    let pushes = 0;
    while (!(ev.liq.settle.badDebt > 0n)) { const r = await push(M, target); pushes++; samples.push({ dt: r.dt.toString(), bps: Number(r.moveBpsE2) / 100 }); ev = await evalLeg(M, VIC); }
    const m1 = await market(M), s1 = await slotNow();
    const moved = ((m0.markPrice - m1.markPrice) * 1_000_000n) / m0.markPrice;
    // the catch-up rule, from the samples: dt == 1 -> at most maxMove / 2, dt >= 2 -> at most maxMove, however long the gap
    const half = samples.filter((x) => x.dt === "1"), full = samples.filter((x) => x.dt !== "1");
    const maxHalf = Math.max(0, ...half.map((x) => x.bps)), maxFull = Math.max(0, ...full.map((x) => x.bps));
    // one update after a deliberate gap of ~40 slots
    await sleep(17_000);
    const gap = await push(M, target);
    const perSlot = Number(MAX_MOVE) / 2, kTheory = Number(slotsToMoveBps(BigInt(Math.ceil(Number(moved) / 100)), MAX_MOVE));   // odd maxMove: a full step every second slot beats the truncated half step
    a.result = { liquidatableAt: m0.markPrice.toString(), eqAtMm: ev.liq.mm.toString(), badDebtAt: m1.markPrice.toString(), firstBadDebt: ev.liq.settle.badDebt.toString(), moveBps: Number(moved) / 100, updates: pushes, slotsElapsedOnDevnet: (s1 - s0).toString(),
      samples: { n: samples.length, dt1: half.length, maxMoveBpsAtDt1: maxHalf, dtGe2: full.length, maxMoveBpsAtDtGe2: maxFull, dtHistogram: Object.fromEntries([...new Set(samples.map((x) => x.dt))].map((d) => [d, samples.filter((x) => x.dt === d).length])) },
      afterGap: { dt: gap.dt.toString(), moveBps: Number(gap.moveBpsE2) / 100 }, maxMarkSpeedBpsPerSlot: perSlot, slotsAtMaxSpeed: kTheory };
    save();
    say(`  RESULT A: liquidatable at $${U(m0.markPrice)}, first bad debt ($${U(ev.liq.settle.badDebt)}) at $${U(m1.markPrice)}: the mark had to move ${Number(moved) / 100} bps further = ${pushes} updates (${s1 - s0} devnet slots at this script's pace).`);
    say(`           per update: dt == 1 -> max ${maxHalf} bps (${half.length} samples), dt >= 2 -> max ${maxFull} bps (${full.length} samples; dt histogram ${JSON.stringify(a.result.samples.dtHistogram)}); after a ${gap.dt}-slot gap ONE update moved ${Number(gap.moveBpsE2) / 100} bps (no catch-up for the missed slots)`);
    say(`           => the mark's top speed is ${perSlot} bps per slot (${MAX_MOVE} every second slot; ${MAX_MOVE >> 1n} in consecutive slots): ${Number(moved) / 100} bps take >= ${kTheory} slots (~${Math.round(kTheory * 0.4)} s) of withheld liquidation before the first atom of bad debt`);
  }
  if (!a.keeper) {
    // the production keeper, WINDDOWN_CLOSE=on from its first tick: bankrupt leg -> mode 0 (no buffer -> WINDDOWN), then it finishes the wind-down
    await push(M, (await market(M)).markPrice);
    const k1 = keeper({ CEN: M }, `params-${MAX_MOVE}${process.env.TAG ?? ""}-keeper.txt`);
    await sleep(2500);
    const m1 = await market(M);
    await sleep(3000);   // 06b4f17: no exit window (the first tick may already have closed, resolved and claimed)
    const k2 = keeper({ CEN: M }, `params-${MAX_MOVE}${process.env.TAG ?? ""}-keeper.txt`);
    await sleep(2500);
    let m2 = await market(M);
    if (m2.status !== STATUS.RESOLVED) { keeper({ CEN: M }, `params-${MAX_MOVE}${process.env.TAG ?? ""}-keeper.txt`); await sleep(2500); m2 = await market(M); }
    const v = await pfl(VIC), mk = await pfl(MK);
    a.keeper = { tick1: { exit: k1.status, liquidatedMode0: /LIQUIDATED mode 0/.test(k1.log), statusAfter: m1.statusName, windDownSlot: m1.windDownSlot.toString() },
      tick2: { exit: k2.status, closes: ((k1.log + k2.log).match(/ WIND-DOWN CLOSE /g) ?? []).length, realizes: ((k1.log + k2.log).match(/ WIND-DOWN (?:REALIZE|CLAIM) /g) ?? []).length, resolves: ((k1.log + k2.log).match(/ WIND-DOWN RESOLVE /g) ?? []).length },
      statusFinal: m2.statusName, victimEquity: (v.capital + v.totalLockedMm).toString(), makerEquity: (mk.capital + mk.totalLockedMm).toString(), makerDeposit: "60000000" };
    save();
    say(`  RESULT A keeper (WINDDOWN_CLOSE=on): tick 1 exit ${k1.status}, bankrupt leg liquidated mode 0: ${a.keeper.tick1.liquidatedMode0}, market ${m1.statusName}; later tick(s): ${a.keeper.tick2.closes} close(s), ${a.keeper.tick2.resolves} resolve(s), ${a.keeper.tick2.realizes} claim(s); market ${m2.statusName}; maker equity $${U(mk.capital + mk.totalLockedMm)} (deposited $60), victim $${U(v.capital + v.totalLockedMm)}`);
  }
}

// ============================================================================ B solvent takeover by the keeper
async function takeover() {
  say(`\n[B LIQUIDATION at the round-5 parameters: the production keeper (WINDDOWN_CLOSE=on) takes over a solvent under-margined leg; the market has a buffer]`);
  const b: any = (st.B ??= {});
  if (!b.market) { b.market = (await newMarket("LQ2", { ...PARAMS, bufferAuth: O })).toBase58(); save(); }
  const M = new PublicKey(b.market);
  if (!b.victim) { b.victim = (await newPortfolio(funder, 20_100_000n)).toBase58(); b.maker = (await newPortfolio(funder, 60_000_000n)).toBase58(); save(); }
  const VIC = new PublicKey(b.victim), MK = new PublicKey(b.maker);
  if (!b.opened) { await push(M, 100_000_000n); await bilateral("LQ2.open", M, [VIC, funder], [MK, funder], TRADE_MODE.OPEN, 1_000_000n);
    await send("LQ2.buffer", [depositBuffer(P, V, { market: M, depositor: O, sourceToken: fTok, amount: 5_000_000n })]); b.opened = true; save(); }
  if (!b.halfStep) {
    // THE HALF-STEP RULE on chain: pairs of updates sent 350 ms apart, the second one a FULL maxMove step from the first
    // one's price. Landing in the very next slot it must fail 104 oracleClamp (only maxMove / 2 is allowed there);
    // two or more slots later it is accepted.
    const rows: { dt: number; ok: boolean; err: string | null }[] = [];
    for (let k = 0; k < 10; k++) {
      await sleep(1500);
      const m = await market(M), bh = (await conn.getLatestBlockhash("confirmed")).blockhash;
      const p1 = m.markPrice + 1n, p2 = p1 + (p1 * m.maxMoveBps) / 10_000n - 1n;   // tx1: +1 atom (valid at any dt); tx2: a full step up from it
      const mkTx = (price: bigint, cu: number) => { const t = new Transaction({ feePayer: O, recentBlockhash: bh }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), updateOracle(P, { market: M, oracleAuth: O, price })); t.sign(funder); return t.serialize(); };
      const s1 = await conn.sendRawTransaction(mkTx(p1, 200_000), { skipPreflight: true, maxRetries: 0 });
      await sleep(350);
      const s2 = await conn.sendRawTransaction(mkTx(p2, 200_001), { skipPreflight: true, maxRetries: 0 });
      await sleep(6000);
      const [t1, t2] = await Promise.all([s1, s2].map((x) => conn.getTransaction(x, { commitment: "confirmed", maxSupportedTransactionVersion: 0 })));
      if (!t1 || !t2 || t1.meta?.err) continue;
      rows.push({ dt: t2.slot - t1.slot, ok: !t2.meta?.err, err: t2.meta?.err ? JSON.stringify(t2.meta.err) : null });
    }
    b.halfStep = { pairs: rows, dt1: rows.filter((r) => r.dt === 1).map((r) => (r.ok ? "accepted" : r.err)), dtGe2: rows.filter((r) => r.dt >= 2).map((r) => (r.ok ? "accepted" : r.err)), sameSlot: rows.filter((r) => r.dt === 0).map((r) => (r.ok ? "accepted" : r.err)) };
    save();
    say(`  RESULT half-step rule (${rows.length} pairs; second update = a FULL ${MAX_MOVE} bps step): landed 1 slot after the first: ${JSON.stringify(b.halfStep.dt1)}; >= 2 slots after: ${JSON.stringify(b.halfStep.dtGe2)}; same slot: ${JSON.stringify(b.halfStep.sameSlot)}`);
    await push(M, 100_000_000n);
  }
  if (!b.result) {
    for (const side of ["long", "short"] as const) { const k = new PublicKey(mani.liquidator.portfolios[side]); if ((await pfl(k)).capital < 30_000_000n) await send(`LQ2.fund-liquidator-${side}`, [depositCollateral(P, V, { portfolio: k, depositor: O, sourceToken: fTok, amount: 40_000_000n })]); }
    let ev = await evalLeg(M, VIC);
    while (!ev.liq.liquidatable) { await push(M, 50_000_000n); ev = await evalLeg(M, VIC); }
    const m0 = await market(M);
    const k = keeper({ LQ2: M }, `params-${MAX_MOVE}${process.env.TAG ?? ""}-keeper.txt`);
    await sleep(2500);
    const m1 = await market(M), v = await pfl(VIC);
    const holder = (await pfl(new PublicKey(mani.liquidator.portfolios.long))).legs.find((l) => l.market.equals(M) && l.side === SIDE.LONG);
    b.result = { mark: m0.markPrice.toString(), eq: ev.liq.eq.toString(), mm: ev.liq.mm.toString(), exit: k.status, mode1: /LIQUIDATED mode 1/.test(k.log), failed: /FAILED/.test(k.log) ? (k.log.split("\n").find((l) => /FAILED|SKIP/.test(l)) ?? "").slice(0, 400) : null,
      statusAfter: m1.statusName, buffer: (m1.buffer ?? 0n).toString(), victimOpen: v.legs.some((l) => l.side !== SIDE.FLAT), liquidatorHolds: (holder?.rawBasis ?? 0n).toString(), liquidatorCapitalUsd: U((await pfl(new PublicKey(mani.liquidator.portfolios.long))).capital) };
    save();
    say(`  RESULT B: at $${U(m0.markPrice)} eq $${U(ev.liq.eq)} < MM $${U(ev.liq.mm)}; keeper exit ${k.status}, mode-1 takeover: ${b.result.mode1}${b.result.failed ? ` — ${b.result.failed}` : ""}; market ${m1.statusName}, buffer $${U(m1.buffer ?? 0n)} untouched; the liquidator's long portfolio now holds ${holder?.rawBasis ?? 0n}`);
  }
}

// ============================================================================ C AMM headroom while the mark lags the feed
const AV = mani.ammVault;
const R4P = { baseSpreadBps: 5n, reduceSpreadBps: 5n, maxSkewBps: 1n, impactBps: 5n, confMultBps: 10_000n, maxUtilBps: 20_000n, crossBetaBps: 1, toxicFlowMaxBps: 20, basisSurchargeBps: 10_000, quadImpactBps: 20, volMultBps: 5000, ewmaDecaySlots: 150 };
const TIGHT = { ...R4P, baseSpreadBps: 3n, reduceSpreadBps: 3n, impactBps: 2n, toxicFlowMaxBps: 3, basisSurchargeBps: 2500, quadImpactBps: 0 };
async function ammHeadroom() {
  say(`\n[C AMM HEADROOM at maxMove ${MAX_MOVE}: a Pyth-adapter market whose mark starts ${LAG_BPS} bps below the real BTC feed and catches up crank by crank]`);
  const c: any = (st.C ??= {});
  const py = mani.pythOracle.markets.BTC, feed = new PublicKey(py.priceFeedAccount), feedId: string = py.feedId;
  const mk = (cfg: PublicKey, mkt: PublicKey) => pythCranker(conn, funder, { adapter: ADP, adapterCfg: cfg, percolator: P, market: mkt, feedId, symbol: "BTC", shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "v2s", log: () => undefined });
  if (!c.market) {
    const probe = mk(new PublicKey(mani.markets.BTC.adapterCfg), new PublicKey(mani.markets.BTC.market)), rd = await probe.read();
    if (!rd) throw new Error("no Pyth price");
    await probe.crank();   // a fresh price-feed account
    const mKp = Keypair.generate(), aKp = Keypair.generate(), [oracleAuth] = deriveOracleAuth(ADP, aKp.publicKey);
    const init = (rd.priceE6 * (10_000n - LAG_BPS)) / 10_000n;
    await send("P20.market+adapter", [
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mKp.publicKey, lamports: await rentOf(V2.sizes.market), space: V2.sizes.market, programId: P }),
      createMarketV2(P, { dex: DEX, market: mKp.publicKey, mint: MINT, oracleAuth, creator: O, params: { ...PARAMS, initPrice: init } }),
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: aKp.publicKey, lamports: await rentOf(V2.sizes.adapterCfg), space: V2.sizes.adapterCfg, programId: ADP }),
      adapterInit(ADP, { cfg: aKp.publicKey, admin: O, percolator: P, market: mKp.publicKey, feed, feedType: FEED_TYPE.PYTH_V2, maxFeedAge: 60n, maxConfBps: 50n, fundingBpsPerStep: 0n, feedId: Buffer.from(feedId, "hex"), cfgSigns: true })], [mKp, aKp]);
    c.market = mKp.publicKey.toBase58(); c.adapterCfg = aKp.publicKey.toBase58(); c.initPrice = init.toString(); c.feedAtInit = rd.priceE6.toString(); save();
  }
  const M = new PublicKey(c.market), CFG = new PublicKey(c.adapterCfg), cr = mk(CFG, M), m00 = await market(M);
  const cap = { maxInvQty: 13_700n, maxFillQty: 2_000n };
  c.ctx ??= {};
  for (const [name, params] of [["r4", R4P], ["tight", TIGHT], ["inv", TIGHT]] as const) {
    if (c.ctx[name]) continue;
    const lp = await newPortfolio(funder, 40_000_000n), ctxKp = Keypair.generate();
    await send(`P20.ctx.${name}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: ctxKp.publicKey, lamports: await rentOf(V2.sizes.oracleAmmCtx), space: V2.sizes.oracleAmmCtx, programId: AMM }),
      oracleAmmInit(AMM, { ctx: ctxKp.publicKey, owner: O, percolator: P, ...params, paused: false, markets: [{ marketId: m00.marketId, feed, feedType: FEED_TYPE.PYTH_V2, feedId: Buffer.from(feedId, "hex"), corrGroup: 1, market: M, adapterCfg: CFG, ...cap, maxFeedAge: 60n, maxConfBps: 50n }] }),
      setPortfolioMatcher(P, { portfolio: lp, owner: O, matcherCtx: ctxKp.publicKey })], [ctxKp]);
    c.ctx[name] = { ctx: ctxKp.publicKey.toBase58(), lp: lp.toBase58() }; save();
  }
  if (!c.taker) { c.taker = (await newPortfolio(funder, 40_000_000n)).toBase58(); c.cp = (await newPortfolio(funder, 40_000_000n)).toBase58(); save(); }
  const TAKER = new PublicKey(c.taker), CP = new PublicKey(c.cp);
  const quote = async (name: string, takerIsLong: boolean, qty = 500n) => {
    try { const r = await simulate(conn, O, await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: TAKER, taker: O, lpPortfolio: new PublicKey(c.ctx[name].lp), matcherProgram: AMM, matcherCtx: new PublicKey(c.ctx[name].ctx), leg: { market: M, mode: TRADE_MODE.NETTED, takerIsLong, maxQty: qty } }));
      return r.ok ? "OK" : r.code !== null ? String(r.code) : r.name.slice(0, 40); } catch (e) { return `ERR ${String((e as Error).message).slice(0, 40)}`; }
  };
  if (!c.inventory) {
    // the "inv" LP gets a LONG inventory by a bilateral open against CP (signed by the owner), at the lagging mark
    // NO crank before this: an EMPTY market snaps its mark to the feed in ONE update (Program.lean:1028-1033); only a market
    // with open interest is clamped. The fresh market's own creation slot counts as a fresh oracle.
    try { await bilateral("P20.lp-inventory", M, [new PublicKey(c.ctx.inv.lp), funder], [CP, funder], TRADE_MODE.OPEN, 1_000n); c.inventory = "long 1000 (bilateral)"; }
    catch (e) { c.inventory = `FAILED: ${maskSecrets(String((e as Error).message)).slice(0, 160)}`; }
    save();
  }
  if (!c.rows) {
    const rows: any[] = [];
    for (let i = 0; i < 60; i++) {
      const m0 = await market(M); if (i === 0) c.markBeforeFirstCrank = { mark: m0.markPrice.toString(), oi: m0.oiLong.toString() };
      const r = await cr.crank(), m1 = r.market;
      const lag = ((r.feedPrice - m1.markPrice) * 1_000_000n) / m1.markPrice, step = ((m1.markPrice - m0.markPrice) * 1_000_000n) / m0.markPrice;
      let fee: number | null = null;
      if (r.sig && rows.length < 3) { const tx = await conn.getTransaction(r.sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }); fee = tx?.meta?.fee ?? null; }
      const row = { i, slot: m1.lastOracleSlot.toString(), dt: (m1.lastOracleSlot - m0.lastOracleSlot).toString(), stepBps: Number(step) / 100, lagBps: Number(lag) / 100, crankFeeLamports: fee,
        r4Buy: await quote("r4", true), r4Sell: await quote("r4", false), tightBuy: await quote("tight", true), tightSell: await quote("tight", false),
        invReduceBuy: await quote("inv", true), invIncreaseSell: await quote("inv", false) };
      rows.push(row);
      say(`    crank ${String(i).padStart(2)}: dt ${row.dt} step ${row.stepBps.toFixed(2)} bps, mark lags the feed by ${row.lagBps.toFixed(2)} bps | r4 buy ${row.r4Buy} sell ${row.r4Sell} | tight buy ${row.tightBuy} sell ${row.tightSell} | LP-long: taker buy (REDUCING) ${row.invReduceBuy}, taker sell (increasing) ${row.invIncreaseSell}`);
      if (lag < 50n && lag > -50n && rows.filter((x) => Math.abs(x.lagBps) < 0.5).length >= 4) break;
    }
    c.rows = rows;
    const first = (k: string) => { const ok = rows.filter((x) => x[k] === "OK"); return ok.length ? Math.max(...ok.map((x) => Math.abs(x.lagBps))) : null; };
    c.summary = { maxLagBpsWithOk: { r4Buy: first("r4Buy"), r4Sell: first("r4Sell"), tightBuy: first("tightBuy"), tightSell: first("tightSell"), invReduceBuy: first("invReduceBuy"), invIncreaseSell: first("invIncreaseSell") },
      crankFeeLamports: rows.map((x) => x.crankFeeLamports).filter((x) => x !== null), cranksToCatchUp: rows.findIndex((x) => Math.abs(x.lagBps) < 1) };
    save();
    say(`  RESULT C: largest mark-vs-feed lag at which the quote was still accepted: ${JSON.stringify(c.summary.maxLagBpsWithOk)}; catch-up of ${LAG_BPS} bps took ${c.summary.cranksToCatchUp} cranks; adapter-crank transaction fee ${JSON.stringify(c.summary.crankFeeLamports)} lamports`);
  }
}

(async () => {
  await assertDevnet(conn);
  say(`round-5 parameter experiments on devnet — program ${P.toBase58()} dex ${DEX.toBase58()} — IM ${IM} / MM ${MM} / liqFee 50 / maxMove ${MAX_MOVE}; liquidator ${liqKey.publicKey.toBase58()}`);
  void AV; void POS_SCALE;
  if (ONLY.includes("A")) await censorship();
  if (ONLY.includes("B")) await takeover();
  if (ONLY.includes("C")) await ammHeadroom();
  if (ONLY.includes("D")) {
    say("\n[D real AMM fills through the deployment's shared ctx: open + close on BTC and ETH]");
    const d: any = (st.D ??= {}), CTX = new PublicKey(mani.ammVault.ctx), LPP = new PublicKey(mani.prizes.ammLp);
    if (!d.taker) { d.taker = (await newPortfolio(funder, 20_000_000n)).toBase58(); save(); }
    const T = new PublicKey(d.taker);
    for (const sym of ["BTC", "ETH"]) {
      if (d[sym]) continue;
      const e = mani.markets[sym], M = new PublicKey(e.market), qty = BigInt(mani.ammVault.markets.find((x: any) => x.symbol === sym).maxFillQty) / 4n;
      const cr = pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(e.adapterCfg), percolator: P, market: M, feedId: mani.pythOracle.markets[sym].feedId, symbol: sym, shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "v2s", log: () => undefined });
      const row: any = {};
      for (const [what, long] of [["open", true], ["close", false]] as const) for (let i = 0; ; i++) {
        try { const r = await cr.crank(); const m0 = r.market;
          const sig = await send(`D.${sym}.${what}`, await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: T, taker: O, lpPortfolio: LPP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: M, mode: TRADE_MODE.NETTED, takerIsLong: long, maxQty: qty } }));
          const m1 = await market(M); row[what] = { sig, mark: m0.markPrice.toString(), feed: r.feedPrice.toString(), oiAfter: m1.oiLong.toString() }; break;
        } catch (err) { if (i >= 5) { row[what] = { failed: maskSecrets(String((err as Error).message)).slice(0, 200) }; break; } await sleep(1500); }
      }
      d[sym] = { qty: qty.toString(), ...row }; save();
      say(`  RESULT D ${sym}: taker bought ${qty} from the AMM (${row.open?.sig ? `ok, oi ${row.open.oiAfter}` : `FAILED ${row.open?.failed}`}) and sold it back (${row.close?.sig ? `ok, oi ${row.close.oiAfter}` : `FAILED ${row.close?.failed}`}); maxMove ${(await market(M)).maxMoveBps} bps, AMM profile ${mani.ammVault.profile}`);
    }
  }
  say("\nPARAMS-EXPERIMENTS done");
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.message ?? e)).slice(0, 900)); process.exit(1); });
