/** DEVNET ONLY. Build a mirror of the CURRENT mainnet round-4 state (2026-12-04) for the round-5 "insurance at risk"
 *  rehearsal, on a FRESH DEX of already-deployed devnet programs whose code is byte-identical to mainnet (checked by
 *  sha256: core / oracle_adapter / reward_module e3e534d, OracleAmmMatcher 217e27a). InitDex / CreateMarket are
 *  permissionless, so nothing of the source mirror's state is touched — only its program ids are reused.
 *
 *  What it builds (everything adminless, Pyth-fed, maxFrontBps = 0 like the live markets):
 *    BTC  userCross long 3000 | AMM LP short 2200, third-party short 819, third-party long 1, attacker long 18
 *    ETH  userCross short 100000 | third-party long 99999, attacker long 1          (the LP holds NO ETH leg: mainnet today)
 *    insurance receipts (ours) on both markets + a small third-party share on BTC, vault portfolio, ownerless Pyth-fed
 *    OracleAmm ctx bound to the LP
 *  then the DUST-ADL INSURANCE PIN exactly as on mainnet: both markets are created RAMP_BPS above the real Pyth price,
 *  the attacker's long legs sit at the initial-margin edge, real Pyth cranks walk the mark down (100 bps per crank), and
 *  a SOLVENT `Liquidate mode=0` of each attacker leg leaves
 *    BTC oi 3001/3001 rawBasis 3001/3019 (adlShort 994037760)      ETH oi 99999/99999 rawBasis 99999/100000 (adlShort 999990000)
 *  with WithdrawInsurance failing 118 on both.
 *
 *  Usage: OUT_DIR=<new dir under /home/ubuntu/build-tree> scripts/lean-r4-eth-devnet-run.sh scripts/_r5-devnet-setup.ts
 *  Env: SRC_MANIFEST (program ids; default /home/ubuntu/build-tree/mirror-217e27a/manifest.json), TARGET_USD (100), RAMP_BPS (640) */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { createMint, getOrCreateAssociatedTokenAccount, mintTo, createAccount as splCreateAccount } from "@solana/spl-token";
import * as fs from "fs";
import {
  assertDevnet, DEX_SIZE, PORTFOLIO_SIZE, INS_RECEIPT_SIZE, ORACLE_AMM_CODE, PYTH_FEED_IDS, DEFAULT_PYTH_SHARD_ID, SIDE, TRADE_MODE, POS_SCALE, ADL_ONE,
  initDex, initPortfolio, depositCollateral, depositInsurance, withdrawInsurance, setPortfolioMatcher, trade, liquidate, withLegRefresh, packFundingCfg,
  parseMarket, parsePortfolio, parseRewardCfg, parseOracleAmmCtx, parseInsReceipt, derivePythPriceFeedAccount, insWithdrawReadyAt, oracleAmmMinHalfSpreadBps, writeSecretFile,
  type MarketParams, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, newAccountIx, acct, readManifest, writeManifest, Checks, conservation, programCodeHash, deriveDexVault, sleep, parseUsd } from "./_r4-eth-lib.js";
import { marketWithPythAdapterIxs, rewardTokenAccountIxs, rewardCfgIxs, ownerlessPythAmmCtxIxs, rewAuthOf, oracleAuthOf, pythCranker, simulate, key32 } from "./_r5-lib.js";

const OUT_DIR = process.env.OUT_DIR;
if (!OUT_DIR) throw new Error("set OUT_DIR");
if (!process.env.SOLANA_RPC_URL) throw new Error("set SOLANA_RPC_URL (use scripts/lean-r4-eth-devnet-run.sh)");
if (fs.existsSync(`${OUT_DIR}/manifest.json`)) throw new Error(`${OUT_DIR}/manifest.json already exists: use a NEW OUT_DIR (this setup is one-shot)`);
const conn = makeConn(process.env.SOLANA_RPC_URL);
const src = readManifest(process.env.SRC_MANIFEST ?? "/home/ubuntu/build-tree/mirror-217e27a/manifest.json");
const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const P = new PublicKey(src.percolator), ADP = new PublicKey(src.oracleAdapter), RM = new PublicKey(src.rewardModule), AMM = new PublicKey(src.ammVault.matcherProgram);
const TARGET = parseUsd(process.env.TARGET_USD ?? "100"), RAMP_BPS = BigInt(process.env.RAMP_BPS ?? "640");
const SYMS = ["BTC", "ETH"] as const;
type Sym = (typeof SYMS)[number];
const ck = new Checks();
const sigs: Record<string, string> = {};
const send = async (label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 400_000) => { const s = await sendTx(conn, funder, ixs, signers, cu); sigs[label] = s; console.log(`    tx ${label}: ${s.slice(0, 20)}…`); return s; };
const market = async (k: PublicKey) => parseMarket((await acct(conn, k))!);
const pfl = async (k: PublicKey) => parsePortfolio((await acct(conn, k))!);
const newKey = (name: string) => { const kp = Keypair.generate(); writeSecretFile(`${OUT_DIR}/${name}-keypair.json`, JSON.stringify(Array.from(kp.secretKey))); return kp; };
/** e3e534d ELFs (the mainnet noAdmin record) */
const PINNED = [
  { name: "percolator", id: P, len: 106_544, sha256: "0cd5124bcb5a9e1a1aa8b31ef53e3a6097eddef0bde96ebe3cb0e94a15d945e3" },
  { name: "oracle_adapter", id: ADP, len: 18_616, sha256: "819948679688d31ffafc77bd9f8e5bd56da04ec8bf1784948b20875ce7728522" },
  { name: "reward_module", id: RM, len: 21_856, sha256: "2f184aec8fad54187d8e9535057706204a20803c74e56155c4966d28929d321e" },
  { name: "oracle_amm_matcher", id: AMM, ...ORACLE_AMM_CODE["217e27a"] },
];

(async () => {
  await assertDevnet(conn);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  console.log(`R5 devnet mirror setup -> ${OUT_DIR}; per-target $${U(TARGET)}; markets start ${RAMP_BPS} bps above Pyth`);
  console.log("\n[0 programs == mainnet code]");
  for (const p of PINNED) { const h = await programCodeHash(conn, p.id, p.len); ck.ok(!!h && h.sha256 === p.sha256 && h.restZero, `${p.name} ${p.id.toBase58()}: on-chain code sha256 ${h?.sha256.slice(0, 16)}… == the mainnet build (${p.len} B)`); }
  if (ck.fails.length) throw new Error("the source mirror's programs are not the mainnet builds");

  console.log("\n[1 mint, DEX]");
  const mint = await createMint(conn, funder, O, null, 6);
  const fTok = (await getOrCreateAssociatedTokenAccount(conn, funder, mint, O)).address;
  await mintTo(conn, funder, mint, fTok, funder, 1_000_000n * POS_SCALE);
  const feeVault = await splCreateAccount(conn, funder, mint, O, Keypair.generate());
  const dexA = await newAccountIx(conn, O, DEX_SIZE, P);
  await send("initDex", [dexA.ix, initDex(P, { dex: dexA.kp.publicKey, admin: O, mint, feeVault, decimals: 6, createFee: 0n })], [dexA.kp]);
  const DEX = dexA.kp.publicKey, V: VaultAccounts = { dex: DEX, mint, vault: deriveDexVault(P, DEX)[0] };
  ck.ok(key32((await acct(conn, DEX))!, 8) === "ZERO", `DEX ${DEX.toBase58()}: adminless from birth (bytes 8..40 zero), createFee 0`);

  console.log("\n[2 markets (old shape: maxFrontBps 0, maxInsDrawBps 2500) + Pyth adapters + reward cfgs]");
  const like = parseRewardCfg((await acct(conn, new PublicKey(src.rewardCfg)))!);
  // e3e534d rejects the live markets' own (tradeFee 2, rewardBps 10000, funding 100/500/100/1440) combination (103: checkFundingCfg
  // budgets only the fee slice NOT routed to rewards) — they are grandfathered. The mirror keeps the 2 bps fee and a reward
  // cfg (rewardBps 5000) and halves the premium decay (720 slots) so that max(maxFund8h, maxMove) x decay <= irrecFee x 72000 holds.
  const fc = { baseIntE6: 100, deadbandE6: 500, maxFund8hBps: 100, decaySlots: 720 };
  const mk: Record<Sym, any> = { BTC: {}, ETH: {} };
  for (const s of SYMS) {
    const feedId = PYTH_FEED_IDS[s], feed = derivePythPriceFeedAccount(DEFAULT_PYTH_SHARD_ID, feedId);
    const mKp = Keypair.generate(), aKp = Keypair.generate(), rKp = Keypair.generate(), qv = Keypair.generate(), te = Keypair.generate(), bs = Keypair.generate();
    const cr = pythCranker(conn, funder, { adapter: ADP, adapterCfg: aKp.publicKey, percolator: P, market: mKp.publicKey, feedId, symbol: s, shardId: DEFAULT_PYTH_SHARD_ID, treasuryId: 7, seedTag: "r5s", log: (l) => console.log(`    ${l}`) });
    const rd = await cr.read();
    if (!rd) throw new Error(`${s}: no cross-checked Pyth price`);
    const initPrice = (rd.priceE6 * (10_000n + RAMP_BPS)) / 10_000n;
    const rewAuth = rewAuthOf(RM, rKp.publicKey);
    const params: MarketParams = { initPrice, exitWindow: 10n, maxStaleness: 9000n, fundingCfg: packFundingCfg(fc), imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n,
      maxInsDrawBps: 2500n, maxOi: 1_000_000n * POS_SCALE, minMm: 0n, maxFrontBps: 0n, rewardBps: 5_000n, rewardRecipient: rewAuth };
    await send(`${s}.market+adapter`, await marketWithPythAdapterIxs(conn, { percolator: P, adapter: ADP, dex: DEX, mint, creator: O, creatorToken: fTok, feeVault, market: mKp.publicKey, adapterCfg: aKp.publicKey,
      params, feed, feedId: Buffer.from(feedId, "hex"), maxFeedAge: 60n, maxConfBps: 50n }), [mKp, aKp]);
    await send(`${s}.reward-token-accounts`, await rewardTokenAccountIxs(conn, O, rewAuth, [{ key: qv.publicKey, mint }, { key: te.publicKey, mint: like.targetMint }, { key: bs.publicKey, mint: like.targetMint }]), [qv, te, bs]);
    await send(`${s}.reward-cfg`, await rewardCfgIxs(conn, { rewardModule: RM, percolator: P, dex: DEX, market: mKp.publicKey, quoteMint: mint, payer: O, cfg: rKp.publicKey, quoteVault: qv.publicKey, targetEscrow: te.publicKey, burnSink: bs.publicKey, like }), [rKp]);
    const m = await market(mKp.publicKey);
    ck.ok(m.oracleAuth.equals(oracleAuthOf(ADP, aKp.publicKey)) && m.marketAdmin === null && m.maxFrontBps === 0n && m.rewardRecipient.equals(rewAuth), `${s} market ${mKp.publicKey.toBase58()} id ${m.marketId}: oracleAuth = adapter PDA, adminless, maxFrontBps 0, init $${U(initPrice)} (Pyth $${U(rd.priceE6)})`);
    mk[s] = { market: mKp.publicKey, marketId: m.marketId, adapterCfg: aKp.publicKey, rewardCfg: rKp.publicKey, rewAuth, quoteVault: qv.publicKey, targetEscrow: te.publicKey, burnSink: bs.publicKey, feed, feedId, cr, initPrice };
  }

  console.log("\n[3 portfolios, insurance, OracleAmm ctx]");
  const hunter = newKey("third-party-hunter"), attacker = newKey("third-party-attacker");
  const mkPfl = async (name: string, owner: Keypair, amount: bigint) => {
    const a = await newAccountIx(conn, O, PORTFOLIO_SIZE, P);
    await send(`pfl.${name}`, [a.ix, initPortfolio(P, { dex: DEX, portfolio: a.kp.publicKey, owner: owner.publicKey }), depositCollateral(P, V, { portfolio: a.kp.publicKey, depositor: O, sourceToken: fTok, amount })], [a.kp, owner]);
    return a.kp.publicKey;
  };
  const edge = (qty: bigint, px: bigint) => { const n = (qty * px + POS_SCALE - 1n) / POS_SCALE; return (n * 1000n + 9999n) / 10_000n + (n * 2n + 9999n) / 10_000n + 3n; };   // IM + trade fee + 3 micro
  const vault = await mkPfl("vault", funder, TARGET), userCross = await mkPfl("userCross", funder, TARGET), lp = await mkPfl("lp", funder, TARGET);
  const tB = await mkPfl("tp-btc-short", hunter, 30n * POS_SCALE), tC = await mkPfl("tp-btc-long1", hunter, 1n * POS_SCALE), tE = await mkPfl("tp-eth-long", hunter, 60n * POS_SCALE);
  const tA = await mkPfl("attacker-btc-dust", attacker, edge(18n, mk.BTC.initPrice)), tD = await mkPfl("attacker-eth-dust", attacker, edge(1n, mk.ETH.initPrice));
  const ins: Record<Sym, PublicKey> = {} as any;
  for (const s of SYMS) {
    const r = await newAccountIx(conn, O, INS_RECEIPT_SIZE, P);
    await send(`${s}.insurance`, [r.ix, depositInsurance(P, V, { market: mk[s].market, receipt: r.kp.publicKey, lp: O, sourceToken: fTok, amount: TARGET })], [r.kp]);
    ins[s] = r.kp.publicKey;
  }
  { // a third-party insurance LP on BTC (mainnet: 6 USDC of foreign shares), paid from a token account of the hunter
    const hTok = (await getOrCreateAssociatedTokenAccount(conn, funder, mint, hunter.publicKey)).address;
    await mintTo(conn, funder, mint, hTok, funder, 1n * POS_SCALE);
    const r = await newAccountIx(conn, O, INS_RECEIPT_SIZE, P);
    await send("BTC.insurance.third-party", [r.ix, depositInsurance(P, V, { market: mk.BTC.market, receipt: r.kp.publicKey, lp: hunter.publicKey, sourceToken: hTok, amount: 432_100n })], [r.kp, hunter]);
  }
  const live = parseOracleAmmCtx((await acct(conn, new PublicKey(src.ammVault.ctx)))!);
  const ammParams = { baseSpreadBps: live.baseSpreadBps, reduceSpreadBps: live.reduceSpreadBps, maxSkewBps: live.maxSkewBps, impactBps: live.impactBps, confMultBps: live.confMultBps, maxUtilBps: live.maxUtilBps,
    crossBetaBps: Number(live.crossBetaBps), toxicFlowMaxBps: Number(live.toxicFlowMaxBps), basisSurchargeBps: Number(live.basisSurchargeBps), quadImpactBps: Number(live.quadImpactBps), volMultBps: Number(live.volMultBps), ewmaDecaySlots: Number(live.ewmaDecaySlots) };
  const caps: Record<Sym, [bigint, bigint]> = { BTC: [13_700n, 2_000n], ETH: [492_000n, 50_000n] };
  const ctxKp = Keypair.generate();
  await send("amm.ctx+bind", [...await ownerlessPythAmmCtxIxs(conn, { matcher: AMM, percolator: P, payer: O, ctx: ctxKp.publicKey, params: ammParams as any,
    slots: SYMS.map((s) => ({ symbol: s, marketId: mk[s].marketId, market: mk[s].market, adapterCfg: mk[s].adapterCfg, feed: mk[s].feed, feedId: Buffer.from(mk[s].feedId, "hex"), corrGroup: 1, maxInvQty: caps[s][0], maxFillQty: caps[s][1], maxFeedAge: 60n, maxConfBps: 50n })) }),
    setPortfolioMatcher(P, { portfolio: lp, owner: O, matcherCtx: ctxKp.publicKey })], [ctxKp]);
  const ctx = parseOracleAmmCtx((await acct(conn, ctxKp.publicKey))!);
  ck.ok(ctx.owner === null && ctx.slots.every((x) => x.feedType === 1) && (await pfl(lp)).matcherCtx.equals(ctxKp.publicKey), `OracleAmm ctx ${ctxKp.publicKey.toBase58()}: ownerless, Pyth-fed, LP bound`);

  console.log("\n[4 positions (bilateral opens at the initial mark, before the first crank)]");
  const open = async (label: string, s: Sym, long: PublicKey, longOwner: Keypair, short: PublicKey, shortOwner: Keypair, qty: bigint) =>
    send(`open.${label}`, (await withLegRefresh(conn, [trade(P, { dex: DEX, market: mk[s].market, longPortfolio: long, longOwner: longOwner.publicKey, shortPortfolio: short, shortOwner: shortOwner.publicKey, mode: TRADE_MODE.OPEN, qty })], { percolator: P, matcher: AMM })).instructions, [longOwner, shortOwner]);
  await open("BTC userCross/LP 2200", "BTC", userCross, funder, lp, funder, 2200n);
  await open("BTC userCross/third 800", "BTC", userCross, funder, tB, hunter, 800n);
  await open("BTC third/third 1", "BTC", tC, hunter, tB, hunter, 1n);
  await open("BTC attacker/third 18", "BTC", tA, attacker, tB, hunter, 18n);
  await open("ETH third/userCross 99999", "ETH", tE, hunter, userCross, funder, 99_999n);
  await open("ETH attacker/userCross 1", "ETH", tD, attacker, userCross, funder, 1n);
  for (const s of SYMS) { const m = await market(mk[s].market); console.log(`    ${s}: oi ${m.oiLong}/${m.oiShort} rawBasis ${m.rawBasisLong}/${m.rawBasisShort} mark $${U(m.markPrice)}`); }

  console.log("\n[5 real Pyth cranks walk the mark down to the feed]");
  for (const s of SYMS) {
    for (let i = 0; i < 30; i++) {
      const r = await mk[s].cr.crank();
      console.log(`    ${s} crank ${i + 1}: mark $${U(r.market.markPrice)} (feed $${U(r.feedPrice)})${r.capped ? " clamped" : ""}`);
      if (!r.capped) break;
      await sleep(1200);
    }
  }

  console.log("\n[6 the dust-ADL pin: solvent Liquidate mode=0 of the attacker's legs]");
  for (const [s, victim] of [["BTC", tA], ["ETH", tD]] as [Sym, PublicKey][]) {
    const before = await market(mk[s].market);
    const sig = await send(`${s}.liquidate-mode0`, [liquidate(P, V, { market: mk[s].market, portfolio: victim, liquidatorToken: fTok, mode: 0, reqQty: 0n })]);
    await sleep(1500);
    const t = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    const ev = (t?.meta?.logMessages ?? []).map((x) => /Program log: 0x3, (0x[0-9a-f]+), (0x[0-9a-f]+), (0x[0-9a-f]+), (0x[0-9a-f]+)/.exec(x)).find(Boolean);
    const m = await market(mk[s].market);
    ck.ok(!!ev && BigInt(ev[4]) === 0n, `${s}: Liquidate mode 0 closed ${ev ? BigInt(ev[2]) : "?"} raw with shortfall ${ev ? BigInt(ev[4]) : "?"} (SOLVENT), fee ${ev ? BigInt(ev[3]) : "?"}`);
    ck.ok(m.adlShort < ADL_ONE && m.adlLong === ADL_ONE && m.oiLong === m.oiShort && m.rawBasisShort > m.oiShort, `${s}: oi ${before.oiLong}/${before.oiShort} -> ${m.oiLong}/${m.oiShort}, rawBasis ${m.rawBasisLong}/${m.rawBasisShort}, adlShort ${m.adlShort} < 1e9`);
  }
  const btc = await market(mk.BTC.market), eth = await market(mk.ETH.market);
  ck.ok(btc.oiLong === 3001n && btc.rawBasisLong === 3001n && btc.rawBasisShort === 3019n && btc.adlShort === 994_037_760n, "BTC == mainnet shape: oi 3001/3001, rawBasis 3001/3019, adlShort 994037760");
  ck.ok(eth.oiLong === 99_999n && eth.rawBasisLong === 99_999n && eth.rawBasisShort === 100_000n && eth.adlShort === 999_990_000n, "ETH == mainnet shape: oi 99999/99999, rawBasis 99999/100000, adlShort 999990000");
  const lpP = await pfl(lp), ucP = await pfl(userCross);
  ck.ok(!lpP.legs.some((l) => l.marketId === mk.ETH.marketId && l.side !== SIDE.FLAT), "the AMM LP holds no ETH leg (the ETH long is a third party's) — the mainnet shape of 2026-12-04");
  console.log(`    userCross legs: ${ucP.legs.map((l) => `${l.sideName} ${l.rawBasis}@id${l.marketId}`).join(", ")} | LP legs: ${lpP.legs.map((l) => `${l.sideName} ${l.rawBasis}@id${l.marketId}`).join(", ")}`);

  console.log("\n[7 the pin: WithdrawInsurance of our receipts fails 118 (cooldown already over)]");
  for (const s of SYMS) {
    const rc = parseInsReceipt((await acct(conn, ins[s]))!);
    for (let i = 0; i < 200 && !insWithdrawReadyAt(rc, await conn.getSlot("confirmed")).ready; i++) await sleep(2000);
    const r = await simulate(conn, O, [withdrawInsurance(P, V, { market: mk[s].market, receipt: ins[s], lp: O, destToken: fTok, burnShares: rc.shares })]);
    ck.ok(r.code === 118, `${s}: WithdrawInsurance(${rc.shares} shares) simulates ${r.name} — pinned by adl != ADL_ONE, not by the cooldown`);
  }
  const c = await conservation(conn, P, DEX);
  ck.ok(c.ok, `V == SPL == C+I+R+S+Rew ${c.line}`);

  const floor = oracleAmmMinHalfSpreadBps({ baseSpreadBps: ctx.baseSpreadBps, reduceSpreadBps: ctx.reduceSpreadBps, maxSkewBps: ctx.maxSkewBps, crossBetaBps: ctx.crossBetaBps } as any);
  const entry = (s: Sym) => ({ market: mk[s].market.toBase58(), marketId: mk[s].marketId.toString(), insReceipt: ins[s].toBase58(), maxMoveBps: 100, rewardCfg: mk[s].rewardCfg.toBase58(), rewAuth: mk[s].rewAuth.toBase58(),
    quoteVault: mk[s].quoteVault.toBase58(), targetEscrow: mk[s].targetEscrow.toBase58(), burnSink: mk[s].burnSink.toBase58(), tradeFeeBps: 2, rewardBps: 5000 });
  writeManifest(`${OUT_DIR}/manifest.json`, {
    commit: "e3e534d", round: 4, cluster: "devnet", network: "devnet-rehearsal (r5 fronting)", percolator: P.toBase58(), rewardModule: RM.toBase58(), oracleAdapter: ADP.toBase58(), usdc: mint.toBase58(), dex: DEX.toBase58(),
    market: mk.BTC.market.toBase58(), oracleAuth: oracleAuthOf(ADP, mk.BTC.adapterCfg).toBase58(), feeVault: feeVault.toBase58(), fundingCfg: { ...fc, packed: packFundingCfg(fc).toString() },
    rewardCfg: mk.BTC.rewardCfg.toBase58(), rewAuth: mk.BTC.rewAuth.toBase58(), quoteVault: mk.BTC.quoteVault.toBase58(), targetEscrow: mk.BTC.targetEscrow.toBase58(), burnSink: mk.BTC.burnSink.toBase58(),
    insReceipt: ins.BTC.toBase58(), ownersKey: "funder/id.json",
    prizes: { insurance: mk.BTC.market.toBase58(), vaultPortfolio: vault.toBase58(), userLong: userCross.toBase58(), ammLp: lp.toBase58(), ethInsurance: mk.ETH.market.toBase58(), userCross: userCross.toBase58() },
    ammVault: { kind: "OracleAmm", layout: "b8208ca", matcherProgram: AMM.toBase58(), ctx: ctxKp.publicKey.toBase58(), lpPortfolio: lp.toBase58(), ownerKey: null,
      baseSpreadBps: Number(ctx.baseSpreadBps), reduceSpreadBps: Number(ctx.reduceSpreadBps), maxSkewBps: Number(ctx.maxSkewBps), impactBps: Number(ctx.impactBps), confMultBps: Number(ctx.confMultBps), maxUtilBps: Number(ctx.maxUtilBps),
      crossBetaBps: Number(ctx.crossBetaBps), toxicFlowMaxBps: Number(ctx.toxicFlowMaxBps), basisSurchargeBps: Number(ctx.basisSurchargeBps), quadImpactBps: Number(ctx.quadImpactBps), volMultBps: Number(ctx.volMultBps), ewmaDecaySlots: Number(ctx.ewmaDecaySlots),
      halfSpreadBps: Number(ctx.baseSpreadBps), minHalfSpreadBps: Number(floor), feeOnTop: true, allowedMarketIds: SYMS.map((s) => mk[s].marketId.toString()),
      markets: SYMS.map((s) => ({ symbol: s, marketId: mk[s].marketId.toString(), market: mk[s].market.toBase58(), feedType: 1, feedAccount: mk[s].feed.toBase58(), feedProgram: ctx.slots.find((x) => x.marketId === mk[s].marketId)!.feedOwner.toBase58(),
        corrGroup: 1, tradeFeeBps: 2, maxInvQty: caps[s][0].toString(), maxFillQty: caps[s][1].toString(), maxFeedAge: "60", maxFeedAgeUnit: "seconds", maxConfBps: "50" })),
      oracleAmm: true, createdAt: new Date().toISOString(), matcherRev: "217e27a", feed: "pyth" },
    oracleAmmMatcher: AMM.toBase58(),
    markets: { BTC: entry("BTC"), ETH: entry("ETH") },
    pythOracle: { markets: Object.fromEntries(SYMS.map((s) => [s, { feedId: mk[s].feedId, priceFeedAccount: mk[s].feed.toBase58(), adapterCfg: mk[s].adapterCfg.toBase58(), oracleAuthPda: oracleAuthOf(ADP, mk[s].adapterCfg).toBase58(),
      maxFeedAgeSec: 60, maxConfBps: 50, createdAt: new Date().toISOString(), rotatedAt: new Date().toISOString() }])), shardId: DEFAULT_PYTH_SHARD_ID, treasuryId: 7, maxFeedAgeSec: 60, maxConfBps: 50 },
    userCrossPosition: { portfolio: userCross.toBase58(), against: "ammVault", lpPortfolio: lp.toBase58(), legs: { BTC: "3000", ETH: "-100000" } },
    topup: { perTarget: U(TARGET), totalUsd: U(TARGET * 5n) },
    devnet: { purpose: "round-5 fronting rehearsal: mirror of the mainnet state of 2026-12-04 incl. the dust-ADL insurance pin", programsFrom: process.env.SRC_MANIFEST ?? "/home/ubuntu/build-tree/mirror-217e27a/manifest.json",
      thirdParties: { hunter: hunter.publicKey.toBase58(), attacker: attacker.publicKey.toBase58(), btcShort819: tB.toBase58(), btcLong1: tC.toBase58(), ethLong99999: tE.toBase58(), attackerBtcDust: tA.toBase58(), attackerEthDust: tD.toBase58() },
      rampBps: Number(RAMP_BPS), signatures: sigs },
  });
  console.log(`\nR5-MIRROR-SETUP: ${ck.pass} ok, ${ck.fails.length} failed -> ${OUT_DIR}/manifest.json`);
  process.exit(ck.fails.length ? 1 : 0);   // explicit: the Pyth source keeps sockets open
})().catch((e) => { console.error("ERR", String((e as Error)?.message ?? e).replace(/api-key=[^ "&]*/g, "api-key=***").slice(0, 600)); process.exit(1); });
