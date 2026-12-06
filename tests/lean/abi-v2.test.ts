/** Dual-ABI tests: the r4 (e3e534d) ABI is byte-identical to the pre-port client (fixtures/r4-golden.json, captured at
 *  6d1cfb4 before the port), and the v2 (1ec11db) layouts / builders / liquidation rules, checked against REAL v2 account
 *  bytes captured on devnet (fixtures/v2-devnet.json, with facts known independently of the client's offset table). */
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import { Keypair, PublicKey, type Connection, type GetProgramAccountsFilter } from "@solana/web3.js";
import bs58 from "bs58";
import {
  LEAN_ABI, LEAN_ABIS, abiOfSize, abiSpecForSize, manifestAbi, assertManifestAbi, fundingCfgProblem, v2FundingCfgProblem, V2_CODE,
  MAGIC, ADL_ONE, K_ZERO, SIDE, STATUS, IX, TRADE_MODE, DEX_SIZE, MARKET_SIZE, ADAPTER_CFG_SIZE, ORACLE_AMM_CTX_SIZE, ORACLE_AMM_CODE, MktOff, DexOff, AdapterOff, AmmOff, SPL_TOKEN_ACCOUNT_RENT,
  accountKind, parseDex, parseMarket, parsePortfolio, parseAdapterConfig, parseOracleAmmCtx, checkDexInvariants, oracleAmmQuote, oracleAmmRevIsE3,
  initDexV2, createMarketV2, marketParamsV2Problem, assertOpOnAbi, packFundingCfg, deriveDexVault, discoverMarkets, discoverDexes, discoverAdapterCfgs, discoverOracleAmmCtxs,
  marketState, simLiquidate, simSettleLeg, simSyncLegMargins, evaluateLeg, decideLiquidation, planTick, marginWithFloor, mode0NeedsShortfall, DEFAULT_LIQUIDATOR_POLICY,
  postAdlRawAdd, legCloseCap, applyClose, postAdlRawAddV2, legCloseCapV2, applyCloseV2, forceClosePairA29033c, clearDeadLegA29033c, windDownPlanA29033c, forceClosePair1ec11db, windDownCloseLegV2, clearDeadLegV2, windDownPlanV2,
  simWindDownCloseLeg, planWindDown, clonePfl, cloneMkt, forceClosePair, clearDeadLeg, windDownCloseLeg, POS_SCALE, rewardNextReserveRate, oracleAmmQuoteIx, OracleAmmQuoteError, parseInsPool, parseModuleInsReceipt, deriveInsPool, DEAD_INS_SHARES,
  type MarketParamsV2, type MktState, type PflState, type LegState,
  decodeBountySnapshot,
} from "../../src/lean/index.js";
import { golden } from "./fixtures/_gen-r4-golden.js";

const FIX = new URL("./fixtures/", import.meta.url);
const K = (n: number) => new PublicKey(Buffer.alloc(32, n));
const E6 = 1_000_000n;
const $ = (n: number) => BigInt(Math.round(n * 1e6));

// ------------------------------------------------------------------ r4 unchanged
test("r4 ABI is byte-identical to the pre-port client: every builder's data + account metas, every parser's output", () => {
  const want = JSON.parse(fs.readFileSync(new URL("r4-golden.json", FIX), "utf8"));
  const got = JSON.parse(JSON.stringify(golden()));
  assert.deepEqual(got.ixs, want.ixs);
  // parsers: every field the old client produced is still produced with the same value (the port only ADDS abi / deficitMode)
  for (const k of Object.keys(want.parsed)) {
    if (Array.isArray(want.parsed[k])) { assert.deepEqual(got.parsed[k], want.parsed[k], k); continue; }
    for (const f of Object.keys(want.parsed[k])) assert.deepEqual(got.parsed[k][f], want.parsed[k][f], `${k}.${f}`);
    const added = Object.keys(got.parsed[k]).filter((f) => !(f in want.parsed[k]));
    assert.ok(added.every((f) => f === "abi" || f === "deficitMode"), `${k}: unexpected new fields ${added}`);   // (insuranceAuth is NOT emitted for r4 layouts)
    if ("abi" in got.parsed[k]) assert.equal(got.parsed[k].abi, "r4");
  }
});

// ------------------------------------------------------------------ registry
test("layout registry: sizes are disjoint, r4 entry IS the legacy tables, v2 offsets are the r4 ones shifted as upstream documents", () => {
  assert.deepEqual(LEAN_ABIS, ["r4", "v2"]);
  assert.deepEqual(LEAN_ABI.r4.sizes, { dex: DEX_SIZE, market: MARKET_SIZE, adapterCfg: ADAPTER_CFG_SIZE, oracleAmmCtx: ORACLE_AMM_CTX_SIZE });
  assert.deepEqual(LEAN_ABI.v2.sizes, { dex: 128, market: 400, adapterCfg: 312, oracleAmmCtx: 1712 });
  assert.equal(LEAN_ABI.r4.dex, DexOff); assert.equal(LEAN_ABI.r4.adapter, AdapterOff); assert.equal(LEAN_ABI.r4.amm, AmmOff);
  for (const kind of ["dex", "market", "adapterCfg", "oracleAmmCtx"] as const) {
    assert.equal(abiOfSize(kind, LEAN_ABI.r4.sizes[kind]), "r4"); assert.equal(abiOfSize(kind, LEAN_ABI.v2.sizes[kind]), "v2"); assert.equal(abiOfSize(kind, 368), null);
    assert.throws(() => abiSpecForSize(kind, 7), /bad size/);
  }
  // Market: -32 from markPrice to maxMoveBps (marketAdmin removed), -40 for maxOi..insurance (maxInsDrawBps removed), -48 from totalPosPnl on (insFronted moved to the end)
  const r4 = MktOff as Record<string, number>, v2 = LEAN_ABI.v2.mkt as unknown as Record<string, number | undefined>;
  for (const f of ["markPrice", "lastOracleSlot", "windDownSlot", "exitWindow", "maxStaleness", "lastRampSlot", "imBps", "mmBps", "liqFeeBps", "tradeFeeBps", "maxMoveBps"]) assert.equal(v2[f], r4[f] - 32, f);
  for (const f of ["maxOi", "realizedPool", "insurance"]) assert.equal(v2[f], r4[f] - 40, f);
  for (const f of ["totalPosPnl", "totalInsShares", "oiLong", "oiShort", "rawBasisLong", "rawBasisShort", "adlLong", "adlShort", "kLong", "kShort", "resolvedNum", "resolvedDen", "activeLegs", "minMm"]) assert.equal(v2[f], r4[f] - 48, f);
  // since 87290e9 (v2.1): rewardBps removed (100% of the trade fee -> reward pot), everything after it moves up 8 more bytes
  for (const f of ["rewardAccrued", "rewardRecipient", "fundingCfg", "premiumEwma"]) assert.equal(v2[f], r4[f] - 56, f);
  assert.deepEqual([v2.minMm, v2.rewardAccrued, v2.rewardRecipient, v2.fundingCfg, v2.premiumEwma], [296, 304, 312, 344, 352]);   // Layout.lean MktOff @ 1ec11db
  assert.equal(v2.rewardBps, undefined, "rewardBps does not exist on v2 @ 1ec11db"); assert.equal(r4.rewardBps, 352);
  assert.equal(LEAN_ABI.v2.commit, "d5d3ee7"); assert.equal(LEAN_ABI.r4.commit, "e3e534d");
  for (const f of ["magic", "status", "maxFrontBps", "marketId", "dex", "oracleAuth"]) assert.equal(v2[f], r4[f], f);
  // since 4fcb8ac: maxFrontBps u16 in bytes 6..7 (same place as r4), insFronted @360; no maxInsDrawBps. ba9b7d8: insuranceAuth (32 B) APPENDED @368 -> 400 B (unchanged at 1ec11db)
  assert.deepEqual([v2.deficitMode, v2.maxFrontBps, v2.insFronted], [5, 6, 360]); assert.equal(r4.insFronted, 232);
  for (const f of ["maxInsDrawBps", "marketAdmin"]) assert.equal(v2[f], undefined, `${f} does not exist on v2 @ 1ec11db`);
  assert.equal(LEAN_ABI.v2.mkt.premiumEwma + 8, 360); assert.equal(LEAN_ABI.v2.mkt.insFronted! + 8, 368); assert.equal(LEAN_ABI.v2.mkt.insuranceAuth, 368); assert.equal(LEAN_ABI.v2.mkt.insuranceAuth! + 32, LEAN_ABI.v2.sizes.market); assert.equal((MktOff as Record<string, number>).insuranceAuth, undefined); assert.equal(LEAN_ABI.v2.dex.totalRewards + 8, 128); assert.equal(LEAN_ABI.v2.adapter.ewmaMaxDevBps + 8, 312);
  assert.equal(LEAN_ABI.v2.amm.slotsBase + 8 * LEAN_ABI.v2.amm.slotStride, 1712);
  // Dex: -32 after allowFreeze (admin removed), feeVault / createFee / totalSurplus gone
  assert.equal(LEAN_ABI.v2.dex.quoteMint, DexOff.quoteMint - 32); assert.equal(LEAN_ABI.v2.dex.vaultPda, DexOff.vaultPda - 32);
  assert.deepEqual(LEAN_ABI.v2.caps, { fronting: true, frontLoss: "atResolve", insuranceLp: "authWithdraw", surplusBucket: false, mode0NeedsShortfall: true, minMmRequired: true, fundingBudget: "fullFee", feeRouting: "allToReward", deadOpError: 123, activeLegMinMargin: true, adlRounding: "floor", zeroFundingWhenOff: true, windDownOnDeficit: true, windDown: "singleLeg" });
  assert.deepEqual(LEAN_ABI.r4.caps, { fronting: true, frontLoss: "atBankruptcy", insuranceLp: "coreShares", surplusBucket: true, mode0NeedsShortfall: false, minMmRequired: false, fundingBudget: "nonRewardShare", feeRouting: "rewardBps", deadOpError: 102, activeLegMinMargin: false, adlRounding: "ceil", zeroFundingWhenOff: false, windDownOnDeficit: false, windDown: "pair" });
  // 1ec11db: the OracleAmm ctx pins its Dex @112 (inside the old 8-slot quote region; only quote slot 0 is ever written)
  assert.equal(LEAN_ABI.v2.amm.dex, 112); assert.equal(LEAN_ABI.v2.amm.dex! + 32, LEAN_ABI.v2.amm.baseSpreadBps); assert.ok(LEAN_ABI.v2.amm.quotesBase + 16 <= LEAN_ABI.v2.amm.dex!); assert.equal((AmmOff as Record<string, number>).dex, undefined);
  assert.deepEqual(LEAN_ABI.v2.removedOps, { core: [1, 3, 15, 20], adapter: [2, 3, 4], oracleAmm: [1, 3] });
});

test("manifest abi: absent = r4 (the r4 manifest is never rewritten), explicit v2, cross-checked against the on-chain Dex size", () => {
  const r4 = JSON.parse(fs.readFileSync(new URL("../../lean-mainnet-r4.json", import.meta.url), "utf8"));
  assert.equal(r4.abi, undefined); assert.equal(manifestAbi(r4), "r4");
  assert.equal(manifestAbi({ abi: "v2" }), "v2"); assert.equal(manifestAbi(null), "r4");
  assert.throws(() => manifestAbi({ abi: "v3" }), /not one of/);
  assert.equal(assertManifestAbi(r4, 208).abi, "r4"); assert.equal(assertManifestAbi({ abi: "v2" }, 128).abi, "v2");
  assert.throws(() => assertManifestAbi(r4, 128), /abi "r4" but its dex account is 128 B \(abi "v2"\)/);
  assert.throws(() => assertManifestAbi({ abi: "v2" }, 208), /abi "v2" but its dex account is 208 B/);
  assert.throws(() => assertManifestAbi({ abi: "v2" }, 100), /no known ABI/);
  const dev = JSON.parse(fs.readFileSync(new URL("../../lean-devnet/1ec11db/manifest-v2-devnet.json", import.meta.url), "utf8"));
  assert.equal(manifestAbi(dev), "v2"); assert.equal(dev.cluster, "devnet"); assert.equal(dev.ammVault.layout, "1ec11db");
  assert.ok(dev.liquidator.portfolios.long && dev.liquidator.portfolios.short && dev.liquidator.portfolios.long !== dev.liquidator.portfolios.short);
});

// ------------------------------------------------------------------ real v2 bytes
const fx = JSON.parse(fs.readFileSync(new URL("v2-devnet.json", FIX), "utf8"));
const B = (k: string) => Buffer.from(fx.accounts[k], "hex");

test("v2 parsers on real devnet account bytes (1ec11db): every field checked against independently known facts", () => {
  const k = fx.known;
  assert.deepEqual(["dex", "market", "adapterCfg", "oracleAmmCtx", "portfolio"].map((n) => accountKind(B(n))), ["dex", "market", "adapterCfg", "oracleAmmCtx", "portfolio"]);
  const d = parseDex(B("dex"));
  assert.equal(d.abi, "v2"); assert.equal(d.version, 2); assert.equal(d.decimals, 6); assert.equal(d.allowFreeze, 0);
  assert.equal(d.quoteMint.toBase58(), k.quoteMint); assert.equal(d.vault.toBase58(), k.vault);
  assert.equal(d.vault.toBase58(), deriveDexVault(new PublicKey(k.percolator), new PublicKey(k.dex))[0].toBase58());
  assert.equal(d.nextMarketId, 3n);                                   // two markets created
  assert.equal(d.vaultBalance, BigInt(k.splVaultBalance));           // == the SPL token account balance read in the same run
  assert.equal(k.feeToInsurance, "0"); assert.ok(BigInt(k.feeToReward) > 0n);   // 1ec11db: 100% of the trade fee went to the reward pot
  assert.ok(d.totalInsurance <= 2n * BigInt(k.insuranceDeposited) && d.totalInsurance > 2n * BigInt(k.insuranceDeposited) - E6); assert.ok(d.totalRewards >= BigInt(k.feeToReward));   // two $20 prizes, minus cents fronted to a refreshed winner
  assert.equal(d.totalCapital + d.totalInsurance + d.totalResidual + d.totalRewards, d.vaultBalance);   // V = C + I + R + F
  assert.equal(d.totalSurplus, 0n); assert.equal(d.createFee, 0n); assert.ok(d.admin.equals(PublicKey.default) && d.feeVault.equals(PublicKey.default));

  const m = parseMarket(B("market"));
  assert.equal(m.abi, "v2"); assert.equal(m.statusName, "Active"); assert.equal(m.deficitMode, 0); assert.equal(m.marketId, BigInt(k.marketId));
  assert.equal(m.dex.toBase58(), k.dex); assert.equal(m.oracleAuth.toBase58(), k.oracleAuth); assert.equal(m.rewardRecipient.toBase58(), k.rewAuth);
  assert.deepEqual([m.imBps, m.mmBps, m.liqFeeBps, m.tradeFeeBps, m.maxMoveBps, m.maxOi, m.exitWindow, m.maxStaleness], [1000n, 600n, 50n, 2n, 100n, 1_000_000n * E6, 10n, 9000n]);
  assert.equal(m.minMm, BigInt(k.minMm)); assert.equal(m.rewardBps, 10_000n); /* synthesized: the layout has no rewardBps, 100% goes to the reward pot */ assert.equal(m.fundingCfg, BigInt(k.fundingCfg));
  assert.deepEqual(m.funding, { baseIntE6: 100, deadbandE6: 500, maxFund8hBps: 100, decaySlots: 1440 });
  assert.equal(m.insurance + m.insFronted, BigInt(k.insuranceDeposited)); assert.equal(m.rewardAccrued, BigInt(k.feeToReward));
  // 1ec11db: no core LP shares (reserved zero); the insurance belongs to the birth-frozen insuranceAuth @368
  assert.equal(m.totalInsShares, 0n); assert.equal(m.insuranceAuth!.toBase58(), k.insuranceAuth); assert.equal(B("market").length, 400);
  assert.equal(new PublicKey(B("market").subarray(368, 400)).toBase58(), k.insuranceAuth);
  assert.deepEqual([m.oiLong, m.oiShort, m.rawBasisLong, m.rawBasisShort], [200n, 200n, 200n, 200n].map(() => BigInt(k.takerQty)));
  assert.deepEqual([m.adlLong, m.adlShort], [ADL_ONE, ADL_ONE]); assert.equal(m.activeLegs, 2n);
  assert.ok(m.markPrice > 30_000n * E6 && m.markPrice < 80_000n * E6 && m.lastOracleSlot > 529_000_000n && m.windDownSlot === 0n);
  assert.ok(m.kLong !== 0n && m.kShort !== 0n && m.resolvedNum === 0n);
  // 1ec11db fronting fields: the runbook's cap, nothing fronted on this market; fields the v2 layout does not have
  assert.equal(m.maxFrontBps, BigInt(k.maxFrontBps)); assert.equal(m.maxFrontBps, 10_000n); assert.ok(m.insFronted < E6);
  assert.equal(m.marketAdmin, null); assert.equal(m.maxInsDrawBps, 0n); assert.equal(m.warmupSlots, m.lastRampSlot);
  // a second REAL market captured with an UNPAID front (operator-oracle smoke market right after the bankrupt loser's liquidation)
  const mf = parseMarket(B("marketFronted")), kf = k.fronted;
  assert.equal(B("marketFronted").length, 400); assert.equal(mf.insuranceAuth!.toBase58(), kf.insuranceAuth); assert.equal(mf.totalInsShares, 0n); assert.equal(mf.abi, "v2"); assert.equal(mf.maxFrontBps, 10_000n); assert.equal(mf.deficitMode, 1);
  assert.equal(mf.insFronted, BigInt(kf.insFronted)); assert.ok(mf.insFronted > 0n); assert.equal(mf.insurance, BigInt(kf.insurance));
  assert.ok(mf.insurance > 0n);   // $10 that was never fronted + the $7.98 the bankrupt loser could still repay (both LPs stayed in)
  assert.equal(mf.insurance + mf.insFronted, 20_000_000n);   // I + F = the LPs' $20: the unpaid front is still counted in the pool's NAV
  // the market's InsuranceModule pool (insuranceAuth) and LP1's receipt, real bytes
  const pool = parseInsPool(B("insPool")), rc = parseModuleInsReceipt(B("insReceipt"));
  assert.equal(deriveInsPool(new PublicKey(kf.insuranceModule), new PublicKey(kf.market))[0].toBase58(), kf.insuranceAuth);
  assert.equal(pool.market.toBase58(), kf.market); assert.equal(pool.dex.toBase58(), k.dex); assert.equal(pool.percolatorProgram.toBase58(), k.percolator); assert.equal(pool.quoteMint.toBase58(), k.quoteMint);
  assert.equal(pool.cooldownSlots, 0n); assert.equal(pool.totalShares, BigInt(kf.poolTotalShares)); assert.equal(pool.totalShares, 18_181_818n);   // 12,000,000 + LP2's re-entry at NAV 1.10: floor(6.8e6 * 12e6 / 13.2e6)
  assert.equal(pool.bump, deriveInsPool(new PublicKey(kf.insuranceModule), new PublicKey(kf.market))[1]);
  assert.equal(rc.pool.toBase58(), kf.insuranceAuth); assert.equal(rc.owner.toBase58(), kf.lp1); assert.equal(rc.shares, 12_000_000n - DEAD_INS_SHARES); assert.equal(rc.shares, BigInt(kf.lp1Shares));
  assert.ok(BigInt(rc.lastDepositBucket) << 4n <= mf.lastOracleSlot && BigInt(rc.lastDepositBucket) << 4n > 529_000_000n);
  assert.equal(mf.fundingCfg, 0n); assert.equal(mf.maxStaleness, 400n); assert.equal(mf.oiLong, 0n); assert.equal(mf.oiShort, 0n);

  const a = parseAdapterConfig(B("adapterCfg"));
  assert.equal(a.abi, "v2"); assert.equal(a.feedType, 1); assert.equal(a.percolator.toBase58(), k.percolator); assert.equal(a.market.toBase58(), k.market);
  assert.equal(a.feed.toBase58(), k.pythFeed); assert.equal(a.feedId.toString("hex"), k.pythFeedId); assert.deepEqual([a.maxFeedAge, a.maxConfBps, a.fundingBpsPerStep], [60n, 50n, 0n]);
  assert.equal(a.feedOwner.toBase58(), "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");   /* the Pyth receiver owns the price-feed account (== r4 manifest pythOracle.receiver) */ assert.ok(a.admin.equals(PublicKey.default)); assert.equal(a.lastEwmaSlot, 0n); assert.equal(a.hasQuote, false);

  const c = parseOracleAmmCtx(B("oracleAmmCtx"));
  assert.equal(c.layout, "1ec11db"); assert.equal(c.abi, "v2"); assert.equal(c.owner, null); assert.equal(c.percolatorProgram!.toBase58(), k.percolator); assert.equal(c.paused, false);
  assert.deepEqual([c.baseSpreadBps, c.reduceSpreadBps, c.maxSkewBps, c.impactBps, c.confMultBps, c.maxUtilBps, c.crossBetaBps, c.toxicFlowMaxBps, c.basisSurchargeBps, c.quadImpactBps, c.volMultBps, c.ewmaDecaySlots],
    [5n, 5n, 1n, 5n, 10000n, 20000n, 1n, 20n, 10000n, 20n, 5000n, 150n]);                                     // == the r4 mainnet ctx WhYr5qxz
  assert.deepEqual(c.allowedMarkets, k.marketIds.map(BigInt));
  assert.deepEqual(c.slots.map((s) => [s.feedType, s.corrGroup, s.maxInvQty, s.maxFillQty, s.maxFeedAge, s.maxConfBps, s.tradeFeeBps]), [[1, 1, 13_700n, 2_000n, 60n, 50n, 2n], [1, 1, 492_000n, 50_000n, 60n, 50n, 2n]]);
  assert.equal(c.slots[0].feedAccount.toBase58(), k.pythFeed); assert.equal(c.slots[0].feedId.toString("hex"), k.pythFeedId);
  assert.equal(c.slots[0].lastAmmInv, 0n); assert.equal(c.slots[0].lastAmmSide, SIDE.FLAT);   // LP inventory as the QUOTE saw it (flat before this first fill)
  // 1ec11db: the quote of the FIRST fill saw no authenticated inventory change (the LP was flat, the stored state flat), so it
  // persisted nothing — the feed price / slot are written by the first quote AFTER a fill (ba9b7d8 wrote them on first use)
  assert.equal(c.slots[0].lastFeedPrice, 0n); assert.equal(c.slots[0].lastQuoteSlot, 0n); assert.equal(c.slots[0].volEwmaBps, 0n);
  assert.equal(c.dex!.toBase58(), k.dex);   // 1ec11db: the ctx's pinned Dex @112
  assert.equal(c.lastQuote.fillQty, BigInt(k.takerQty)); assert.ok(c.lastQuote.execPrice > m.markPrice * 999n / 1000n);

  const p = parsePortfolio(B("portfolio"));
  // a CROSS portfolio: the BTC leg (AMM fill) and an ETH leg (bilateral) share one margin account
  assert.equal(p.dex.toBase58(), k.dex); assert.equal(p.legs.length, 2); assert.equal(p.legs[0].sideName, "long"); assert.equal(p.legs[0].rawBasis, BigInt(k.takerQty)); assert.equal(p.legs[0].market.toBase58(), k.market);
  assert.equal(p.legs[1].marketId, 2n); assert.equal(p.totalMm, p.legs[0].cachedMm + p.legs[1].cachedMm); assert.equal(p.totalIm, p.legs[0].cachedIm + p.legs[1].cachedIm); assert.equal(p.totalLockedMm, p.legs[0].lockedMm + p.legs[1].lockedMm);
  assert.equal(p.legs[0].lockedMm, BigInt(k.minMm));   // a $8.9 position: MM = max(6%, minMm) = minMm
});

test("conservation: v2 is V = C + I + R + F (no S), r4 keeps V = C + I + R + S + F; a mixed-ABI market set is refused", () => {
  const d = parseDex(B("dex")), m = parseMarket(B("market"));
  // the second market of the DEX was not captured: its buckets are what the Dex totals leave for it
  const eth = { ...m, marketId: 2n, insurance: d.totalInsurance - m.insurance, rewardAccrued: d.totalRewards - m.rewardAccrued, realizedPool: d.totalResidual - m.realizedPool, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n };
  const ok = checkDexInvariants(d, d.vaultBalance, [m, eth], []);
  assert.deepEqual(ok.problems.filter((x) => !/Σ\(capital/.test(x)), []);           // (portfolios not passed: only the capital sum is unverifiable)
  const bad = checkDexInvariants({ ...d, totalRewards: d.totalRewards + 1n }, d.vaultBalance, [m, eth], []);
  assert.ok(bad.problems.some((x) => /^C\+I\+R\+F \d+ != V/.test(x)));
  // r4: the surplus bucket S is part of the identity
  const r4d = { ...d, abi: "r4" as const, totalSurplus: 7n, vaultBalance: d.vaultBalance + 7n };
  const r4m = [{ ...m, abi: "r4" as const }, { ...eth, abi: "r4" as const }];
  assert.deepEqual(checkDexInvariants(r4d, r4d.vaultBalance, r4m, []).problems.filter((x) => !/Σ\(capital/.test(x)), []);
  assert.ok(checkDexInvariants({ ...r4d, totalSurplus: 6n }, r4d.vaultBalance, r4m, []).problems.some((x) => /^C\+I\+R\+S\+Rew/.test(x)));
  assert.ok(checkDexInvariants(d, d.vaultBalance, r4m, []).problems.some((x) => /abi r4 != dex abi v2/.test(x)));
});

test("v2 OracleAmm ctx quotes with the 1ec11db revision whatever q.rev says: 217e27a prices, but state is persisted ONLY on an authenticated fill", () => {
  const c = parseOracleAmmCtx(B("oracleAmmCtx")), m = parseMarket(B("market"));
  const lp = { capital: 20_000_000n, totalLockedMm: 0n, legs: [] as never[] };
  const q = { mode: TRADE_MODE.NETTED, takerIsLong: true, marketId: 1n, maxQty: 300n, markPrice: m.markPrice, maxMoveBps: m.maxMoveBps, feed: { price: m.markPrice, conf: m.markPrice / 10_000n }, slot: c.slots[0].lastQuoteSlot + 5n };
  const v2 = oracleAmmQuote(c, lp, q), v2b = oracleAmmQuote(c, lp, { ...q, rev: "b8208ca" });
  const r4 = oracleAmmQuote({ ...c, layout: "b8208ca", abi: "r4" }, lp, { ...q, rev: "217e27a" });
  assert.deepEqual(v2b, v2);
  // same price, fill and edge as 217e27a ...
  assert.deepEqual({ ...v2, next: null }, { ...r4, next: null });
  assert.ok(v2.execPrice > m.markPrice && v2.fillQty === 300n && v2.parts.fee === 2n);
  // ... but a quote that saw NO authenticated inventory change (authMag == 0: flat LP, flat stored state) writes nothing at
  // 1ec11db, where 217e27a stored the feed price / slot on first use or on any feed move (OracleAmmMatcher.lean:1053)
  const s0 = c.slots[0];
  assert.deepEqual(v2.next, { lastFeedPrice: s0.lastFeedPrice, lastQuoteSlot: s0.lastQuoteSlot, volEwmaBps: s0.volEwmaBps, flowEwmaBiased: s0.flowEwmaBiased, lastAmmInv: s0.lastAmmInv, lastAmmSide: s0.lastAmmSide });
  assert.equal(r4.next.lastFeedPrice, m.markPrice); assert.equal(r4.next.lastQuoteSlot, q.slot);
  // with a real inventory change since the last write (LP now short 200, stored flat) the state IS written
  const lpShort = { capital: 20_000_000n, totalLockedMm: 1_000_000n, legs: [{ marketId: 1n, side: SIDE.SHORT, rawBasis: 200n, lockedMm: 1_000_000n }] as never[] };
  const w = oracleAmmQuote(c, lpShort, { ...q, maxQty: 50n });
  assert.equal(w.next.lastFeedPrice, m.markPrice); assert.equal(w.next.lastQuoteSlot, q.slot); assert.equal(w.next.lastAmmInv, 200n); assert.equal(w.next.lastAmmSide, SIDE.SHORT);
  assert.ok(oracleAmmRevIsE3("1ec11db"));
  assert.deepEqual(ORACLE_AMM_CODE["1ec11db"], V2_CODE.oracle_amm_matcher);
});

test("1ec11db OracleAmm: ctx pinned to its Dex (127), ADL haircut = isRamping 3, reducing fills are mode 1 (or mode 4 without a haircut)", () => {
  const c = parseOracleAmmCtx(B("oracleAmmCtx")), m = parseMarket(B("market")), k = fx.known;
  assert.equal(c.dex!.toBase58(), k.dex, "ctx.dex @112 = the Dex of market 0 at InitOracleAmm");
  assert.equal(new PublicKey(B("oracleAmmCtx").subarray(112, 144)).toBase58(), k.dex);
  const base = { marketId: 1n, maxQty: 100n, markPrice: m.markPrice, maxMoveBps: m.maxMoveBps, feed: { price: m.markPrice, conf: 0n }, slot: c.slots[0].lastQuoteSlot + 5n };
  const flat = { capital: 20_000_000n, totalLockedMm: 0n, legs: [] as never[] };
  const code = (f: () => unknown) => { try { f(); return 0; } catch (e) { return e instanceof OracleAmmQuoteError ? e.code : -1; } };
  // LP portfolio on another Dex -> 127 dexMismatch (only when the caller says which Dex the LP is on)
  assert.equal(code(() => oracleAmmQuote(c, flat, { ...base, mode: TRADE_MODE.NETTED, takerIsLong: true, lpDex: K(77) })), 127);
  assert.equal(code(() => oracleAmmQuote(c, flat, { ...base, mode: TRADE_MODE.NETTED, takerIsLong: true, lpDex: new PublicKey(k.dex) })), 0);
  // increasing fill: refused in a ramp cooldown (isRamping 1) and under an ADL haircut (isRamping 3)
  assert.equal(code(() => oracleAmmQuote(c, flat, { ...base, mode: TRADE_MODE.NETTED, takerIsLong: true, isRamping: true })), 600);
  assert.equal(code(() => oracleAmmQuote(c, flat, { ...base, mode: TRADE_MODE.NETTED, takerIsLong: true, adlActive: true })), 600);
  // reducing fill (the LP is long 200, the taker buys): mode 1 always, mode 4 only without a haircut, mode 0 never
  const lpLong = { capital: 20_000_000n, totalLockedMm: 1_000_000n, legs: [{ marketId: 1n, side: SIDE.LONG, rawBasis: 200n, lockedMm: 1_000_000n }] as never[] };
  assert.equal(oracleAmmQuote(c, lpLong, { ...base, mode: TRADE_MODE.NETTED, takerIsLong: true }).isReducing, true);
  assert.equal(oracleAmmQuote(c, lpLong, { ...base, mode: TRADE_MODE.NETTED, takerIsLong: true, isRamping: true }).isReducing, true, "a ramp cooldown alone does not stop reducing fills");
  assert.equal(code(() => oracleAmmQuote(c, lpLong, { ...base, mode: TRADE_MODE.NETTED, takerIsLong: true, adlActive: true })), 600);
  assert.equal(oracleAmmQuote(c, lpLong, { ...base, mode: TRADE_MODE.CLOSE, takerIsLong: false, adlActive: true }).isReducing, true, "mode-1 close still reduces the AMM under a haircut");
  assert.equal(code(() => oracleAmmQuote(c, lpLong, { ...base, mode: TRADE_MODE.OPEN, takerIsLong: true })), 600);
  // the same reducing mode-0 / mode-4-under-haircut quotes are fine for the r4 matcher (adlActive is ignored there)
  const r4c = { ...c, layout: "b8208ca" as const, abi: "r4" as const };
  assert.equal(oracleAmmQuote(r4c, lpLong, { ...base, mode: TRADE_MODE.NETTED, takerIsLong: true, adlActive: true, rev: "217e27a" }).isReducing, true);
  // direct OracleAmmQuote builder: isRamping byte 3 / 1 / 0
  const off = { mode: TRADE_MODE.NETTED, takerIsLong: true, marketId: 1n, maxQty: 1n, markPrice: 1n, maxMoveBps: 1n };
  const byte = (o: object) => oracleAmmQuoteIx(K(1), { ctx: K(2), feed: K(3), lpPortfolio: K(4), offer: { ...off, ...o }, seq: 1n }).data.readUInt8(32 + 2);
  assert.deepEqual([byte({}), byte({ isRamping: true }), byte({ adlActive: true }), byte({ adlActive: true, isRamping: true })], [0, 1, 3, 3]);
});

test("1ec11db core mirrors: minMm floor on an eff-0 open leg, floor post-ADL rounding with full-close snap, 2x-capped reward rate", () => {
  // --- margin floor (syncLegMargins): rawBasis 1 on a side whose adl floors it to 0 effective quantity
  const mk = (abi: "r4" | "v2"): MktState => ({ abi, key: "M", marketId: 1n, status: STATUS.ACTIVE, markPrice: 100n * E6, lastOracleSlot: 10n, maxStaleness: 100n, lastRampSlot: 0n, imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, maxMoveBps: 100n,
    minMm: E6, maxFrontBps: 0n, realizedPool: 0n, insurance: 0n, insFronted: 0n, totalPosPnl: 0n, oiLong: 1n, oiShort: 1n, rawBasisLong: 3n, rawBasisShort: 1n, adlLong: ADL_ONE / 3n, adlShort: ADL_ONE, kLong: K_ZERO, kShort: K_ZERO, deficitMode: 1 });
  const run = (abi: "r4" | "v2") => {
    const leg: LegState = { index: 0, side: SIDE.LONG, market: "M", marketId: 1n, rawBasis: 1n, entryK: K_ZERO, posPnl: 0n, cachedMm: 0n, cachedIm: 0n, lastRefreshSlot: 0n, lockedMm: 0n, bankruptMark: 0 };
    const p: PflState = { key: "P", owner: "O", dex: "D", capital: 5n * E6, totalLockedMm: 0n, totalMm: 0n, totalIm: 0n, legs: [leg] };
    simSyncLegMargins(mk(abi), p, leg, 11n);
    return [leg.cachedMm, leg.cachedIm, leg.lockedMm, p.capital];
  };
  assert.deepEqual(run("r4"), [0n, 0n, 0n, 5n * E6], "r4: an eff-0 leg carries no margin");
  assert.deepEqual(run("v2"), [E6, E6, E6, 4n * E6], "v2 @ 1ec11db: minMm of MM and IM, locked from the free capital");
  // --- post-ADL rounding. side: oi 10, raw 15 (adl 2/3)
  assert.equal(postAdlRawAdd(5n, 10n, 15n), 8n, "r4: ceil(5 * 15 / 10)"); assert.equal(postAdlRawAddV2(5n, 10n, 15n), 7n, "1ec11db: floor");
  assert.equal(postAdlRawAddV2(1n, 10n, 15n), 1n, "never below qty"); assert.equal(postAdlRawAddV2(5n, 0n, 15n), null); assert.equal(postAdlRawAddV2(5n, 16n, 15n), null, "oi > raw is rejected (103)");
  assert.equal(postAdlRawAddV2(5n, 10n, 10n), 5n); assert.equal(postAdlRawAddV2(5n, 0n, 0n), 5n);
  assert.equal(legCloseCap(4n, 10n, 15n), 3n, "r4: ceil(4 * 10 / 15)"); assert.equal(legCloseCapV2(4n, 10n, 15n), 2n, "1ec11db: floor");
  assert.equal(legCloseCapV2(4n, 10n, 10n), 4n); assert.equal(legCloseCapV2(0n, 10n, 15n), 0n);
  // closing exactly the cap burns the WHOLE leg at 1ec11db (r4: only the proportional raw, here all 4 as well by the ceil)
  const st = { oiLong: 10n, oiShort: 10n, rawLong: 15n, rawShort: 10n };
  const v2c = applyCloseV2(st, { longRaw: 4n, shortRaw: 10n }, 2n)!;
  assert.deepEqual(v2c, { m: { oiLong: 8n, oiShort: 8n, rawLong: 11n, rawShort: 8n }, legs: { longRaw: 0n, shortRaw: 8n } });
  assert.equal(applyCloseV2(st, { longRaw: 4n, shortRaw: 10n }, 3n), null, "above the floor cap: 103 (r4's ceil cap allowed 3)");
  assert.ok(applyClose(st, { longRaw: 4n, shortRaw: 10n }, 3n));
  // a partial close that would leave a leg with raw > 0 but effective quantity 0 is rejected (103): the only long leg, raw 6 on
  // oi 2: closing 1 would leave raw 3 on oi 1 = floor(3 * 333,333,333 / 1e9) = 0 effective. Closing the cap (2) burns it all.
  const deep = { oiLong: 2n, oiShort: 2n, rawLong: 6n, rawShort: 2n };
  assert.equal(applyCloseV2(deep, { longRaw: 6n, shortRaw: 2n }, 1n), null);
  assert.deepEqual(applyCloseV2(deep, { longRaw: 6n, shortRaw: 2n }, 2n), { m: { oiLong: 0n, oiShort: 0n, rawLong: 0n, rawShort: 0n }, legs: { longRaw: 0n, shortRaw: 0n } });
  // --- reward reserve rate (RewardModule.lean nextReserveRateU64 @ 1ec11db; the r4 rule is the default and unchanged)
  assert.equal(rewardNextReserveRate(5_000n, 1_000_000n, 2_000_000n, 5_000n), 2_000_000n, "r4: healthy epoch jumps to the cleared rate");
  assert.equal(rewardNextReserveRate(5_000n, 1_000_000n, 2_000_000n, 5_000n, "v2"), 10_000n, "1ec11db: at most 2x per epoch");
  assert.equal(rewardNextReserveRate(500_000n, 1_000_000n, 600_000n, 500_000n, "v2"), 600_000n, "cleared rate inside the 2x cap");
  assert.equal(rewardNextReserveRate(5_000_000n, 1_000_000n, 10n, 5_000_000n), 5_000_000n, "r4: a dust bid freezes the rate");
  assert.equal(rewardNextReserveRate(5_000_000n, 1_000_000n, 10n, 5_000_000n, "v2"), 2_500_000n, "1ec11db: a bid below ceil(Bvirt / 4) halves it like an empty epoch");
  assert.equal(rewardNextReserveRate(5_000_000n, 1_000_000n, 1_250_000n, 5_000_000n, "v2"), 5_000_000n, "B == ceil(Bvirt / 4): unchanged");
  assert.equal(rewardNextReserveRate(5_000_000n, 1_000_000n, 1_249_999n, 5_000_000n, "v2"), 2_500_000n);
  assert.equal(rewardNextReserveRate(500_000n, 1_000_000n, 0n, 500_000n, "v2"), 250_000n);   // boring_tests R5: 0.5 -> 0.25 -> 0.125
  assert.equal(rewardNextReserveRate(1_500n, 1_000_000n, 0n, 1_500n, "v2"), 1_000n);
  assert.equal(rewardNextReserveRate(10n ** 12n, 1n, 10n ** 15n, 1n, "v2"), 10n ** 12n); assert.equal(rewardNextReserveRate(6n * 10n ** 11n, 1n, 10n ** 15n, 1n, "v2"), 10n ** 12n);
  assert.equal(rewardNextReserveRate(1_000n, 1n, 10n ** 15n, 1n, "v2"), 2_000n, "B / Q >= 1e6 returns the up-cap, not MAX_RATE");
});

// ------------------------------------------------------------------ builders
const MP: MarketParamsV2 = { initPrice: 60_000n * E6, imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n, maxOi: 1_000_000n * E6, exitWindow: 10n, maxStaleness: 9000n, minMm: 1_000_000n, rewardRecipient: K(10) };
const P = K(1);

test("initDexV2: 6 accounts (no fee vault), 12 bytes [op, bump, decimals, allowFreeze, rentLamports]", () => {
  const ix = initDexV2(P, { dex: K(2), admin: K(5), mint: K(3), decimals: 6, allowFreeze: 1, vault: K(4), vaultBump: 254 });
  assert.equal(ix.data.length, 12);
  assert.deepEqual([...ix.data.subarray(0, 4)], [IX.InitDex, 254, 6, 1]); assert.equal(ix.data.readBigUInt64LE(4), SPL_TOKEN_ACCOUNT_RENT);
  assert.deepEqual(ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), [[K(2).toBase58(), false, true], [K(5).toBase58(), true, true], [K(3).toBase58(), false, false], [K(4).toBase58(), false, true],
    ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", false, false], ["11111111111111111111111111111111", false, false]]);
  const derived = initDexV2(P, { dex: K(2), admin: K(5), mint: K(3), decimals: 6 });
  const [v, bump] = deriveDexVault(P, K(2));
  assert.ok(derived.keys[3].pubkey.equals(v)); assert.equal(derived.data[1], bump); assert.equal(derived.data[3], 0);
  assert.throws(() => initDexV2(P, { dex: K(2), admin: K(5), mint: K(3), decimals: 9 }), /6-decimal/);
  assert.throws(() => initDexV2(P, { dex: K(2), admin: K(5), mint: K(3), decimals: 6, rentLamports: 1n }), /rentLamports/);
});

test("createMarketV2 (1ec11db): 5 accounts, u64s from offset 1 in the v2 field order; 81 / 113 / 121 / 123 byte forms, no rewardBps", () => {
  const a = { dex: K(2), market: K(7), mint: K(3), oracleAuth: K(8), creator: K(5) };
  const FREE: MarketParamsV2 = { ...MP, tradeFeeBps: 0n, rewardRecipient: undefined };          // the only shape that may omit the recipient
  const i81 = createMarketV2(P, { ...a, params: FREE });
  assert.equal(i81.data.length, 81); assert.equal(i81.data[0], IX.CreateMarket);
  const u = (d: Buffer, o: number) => d.readBigUInt64LE(o);
  assert.deepEqual([1, 9, 17, 25, 33, 41, 49, 57, 65, 73].map((o) => u(i81.data, o)), [MP.initPrice, MP.imBps, MP.mmBps, MP.liqFeeBps, 0n, MP.maxMoveBps, MP.maxOi, MP.exitWindow, MP.maxStaleness, MP.minMm]);
  assert.deepEqual(i81.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), [[K(2).toBase58(), false, true], [K(7).toBase58(), false, true], [K(3).toBase58(), false, false], [K(8).toBase58(), false, false], [K(5).toBase58(), true, false]]);
  // a recipient given at tradeFeeBps 0 is still encoded (the program stores it whenever ix.len >= 113)
  const i113free = createMarketV2(P, { ...a, params: { ...FREE, rewardRecipient: K(10) } });
  assert.equal(i113free.data.length, 113); assert.ok(i113free.data.subarray(81, 113).equals(K(10).toBuffer())); assert.ok(i113free.data.subarray(0, 81).equals(i81.data));
  // the zero key counts as "no recipient"
  assert.equal(createMarketV2(P, { ...a, params: { ...FREE, rewardRecipient: PublicKey.default } }).data.length, 81);
  const i113 = createMarketV2(P, { ...a, params: MP });
  assert.equal(i113.data.length, 113); assert.equal(u(i113.data, 33), 2n); assert.ok(i113.data.subarray(81, 113).equals(K(10).toBuffer()));
  const f1440 = packFundingCfg({ baseIntE6: 100, deadbandE6: 500, maxFund8hBps: 100, decaySlots: 1440 });
  const i121 = createMarketV2(P, { ...a, params: { ...MP, fundingCfg: f1440 } });
  assert.equal(i121.data.length, 121); assert.equal(u(i121.data, 113), f1440); assert.ok(i121.data.subarray(0, 113).equals(i113.data));
  // 1ec11db: maxFrontBps u16 @121 -> 123 B, emitted only when > 0; the recipient / fundingCfg slots are then present (zero when unset)
  const i123 = createMarketV2(P, { ...a, params: { ...MP, fundingCfg: f1440, maxFrontBps: 10_000n } });
  assert.equal(i123.data.length, 123); assert.equal(i123.data.readUInt16LE(121), 10_000); assert.ok(i123.data.subarray(0, 121).equals(i121.data));
  const i123nf = createMarketV2(P, { ...a, params: { ...MP, maxFrontBps: 2500n } });
  assert.equal(i123nf.data.length, 123); assert.equal(u(i123nf.data, 113), 0n); assert.equal(i123nf.data.readUInt16LE(121), 2500); assert.ok(i123nf.data.subarray(0, 113).equals(i113.data));
  const i123free = createMarketV2(P, { ...a, params: { ...FREE, maxFrontBps: 1n } });
  assert.equal(i123free.data.length, 123); assert.ok(i123free.data.subarray(81, 121).equals(Buffer.alloc(40))); assert.ok(i123free.data.subarray(0, 81).equals(i81.data));
  // maxFrontBps 0 / omitted: byte-identical to the pre-fronting forms
  assert.ok(createMarketV2(P, { ...a, params: { ...MP, fundingCfg: f1440, maxFrontBps: 0n } }).data.equals(i121.data));
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, maxFrontBps: 10_001n } }), /maxFrontBps must be in 0\.\.10000/);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, maxInsDrawBps: 2500n } as MarketParamsV2 }), /maxInsDrawBps does not exist on v2 @ d5d3ee7/);
  // == the bytes the devnet market was created with: the parsed market carries exactly these values
  const m = parseMarket(B("market"));
  assert.equal(m.fundingCfg, f1440); assert.equal(m.minMm, MP.minMm); assert.equal(m.tradeFeeBps, MP.tradeFeeBps); assert.equal(m.maxFrontBps, 10_000n);
  // the 74d0e1b parameter is refused loudly instead of being dropped silently
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, rewardBps: 5000n } as MarketParamsV2 }), /rewardBps does not exist on v2 @ d5d3ee7/);
});

test("createMarketV2 guards = the program's 103 checks: minMm > 0, reward recipient whenever tradeFeeBps > 0, margin ladder, v2 funding budget", () => {
  const a = { dex: K(2), market: K(7), mint: K(3), oracleAuth: K(8), creator: K(5) };
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, minMm: 0n } }), /minMm must be > 0/);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, rewardRecipient: undefined } }), /tradeFeeBps > 0 needs a non-zero rewardRecipient/);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, rewardRecipient: PublicKey.default } }), /tradeFeeBps > 0 needs a non-zero rewardRecipient/);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, tradeFeeBps: 1n, rewardRecipient: undefined } }), /rewardRecipient/);
  assert.equal(marketParamsV2Problem({ ...MP, tradeFeeBps: 0n, rewardRecipient: undefined }), null);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, mmBps: 560n } }), /5-slot move \+ liquidation fee/);   // 512 + 53 > 560
  assert.equal(marketParamsV2Problem({ ...MP, mmBps: 565n }), null);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, imBps: 650n } }), /mmBps \+ maxMoveBps > imBps/);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, exitWindow: 9n } }), /exitWindow/);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, maxStaleness: 9001n } }), /maxStaleness/);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, tradeFeeBps: 1001n } }), /tradeFeeBps > 1000/);
  assert.throws(() => createMarketV2(P, { ...a, market: K(2), params: MP }), /distinct|same|alias/i);
  // funding budget at 1ec11db (checkFundingCfg): the WHOLE trade fee, tradeFeeBps x 72000 (maxMove 100, maxFund 100 here)
  const f = (decaySlots: number, maxFund8hBps = 100) => packFundingCfg({ baseIntE6: 100, deadbandE6: 500, maxFund8hBps, decaySlots });
  const prob = (tradeFeeBps: bigint, cfg: bigint) => marketParamsV2Problem({ ...MP, tradeFeeBps, fundingCfg: cfg });
  assert.equal(prob(2n, f(1440)), null);                            // budget 144000 = 100 x 1440: the live r4 funding is accepted on v2, at the boundary
  assert.match(prob(2n, f(1441))!, /> budget 144000/);
  assert.equal(prob(1n, f(720)), null);                             // budget 72000
  assert.match(prob(1n, f(721))!, /> budget 72000/);
  assert.match(prob(2n, f(1000, 200))!, /maxFund8hBps 200 \* decaySlots 1000 = 200000 > budget 144000/);
  assert.match(marketParamsV2Problem({ ...MP, tradeFeeBps: 0n, rewardRecipient: undefined, fundingCfg: f(1) })!, /built-in funding needs tradeFeeBps > 0/);   // no fee -> no budget
  assert.match(marketParamsV2Problem({ ...MP, tradeFeeBps: 0n, fundingCfg: f(1) })!, /built-in funding needs tradeFeeBps > 0/);
  assert.equal(prob(2n, 0n), null);                                 // funding off: no guard
  assert.equal(v2FundingCfgProblem({ fundingCfg: f(1440), tradeFeeBps: 2n, maxMoveBps: 100n }), null);
  assert.match(v2FundingCfgProblem({ fundingCfg: f(1), tradeFeeBps: 2n, maxMoveBps: 1501n })!, /maxMoveBps > 1500/);
  assert.match(v2FundingCfgProblem({ fundingCfg: (1001n << 32n) | (1n << 48n), tradeFeeBps: 2n, maxMoveBps: 100n })!, /maxFund8hBps must be 1\.\.1000/);   // hand-packed: packFundingCfg refuses it
  // a rewardBps passed to the v2 guard is ignored (the field is gone)
  assert.equal(fundingCfgProblem("v2", { fundingCfg: f(1440), tradeFeeBps: 2n, maxMoveBps: 100n, rewardBps: 0n }), null);
  // r4 (e3e534d) budgets the NON-reward slice — unchanged
  assert.equal(fundingCfgProblem("r4", { fundingCfg: f(1440), tradeFeeBps: 2n, maxMoveBps: 100n, rewardBps: 0n }), null);            // irrec 2
  assert.equal(fundingCfgProblem("r4", { fundingCfg: f(1440), tradeFeeBps: 2n, maxMoveBps: 100n }), null);                            // rewardBps absent = 0
  assert.match(fundingCfgProblem("r4", { fundingCfg: f(1440), tradeFeeBps: 2n, maxMoveBps: 100n, rewardBps: 10_000n })!, /is 0/);   // the live r4 markets' own combination (grandfathered) is rejected by e3e534d
  assert.match(fundingCfgProblem("r4", { fundingCfg: f(1440), tradeFeeBps: 2n, maxMoveBps: 100n, rewardBps: 5_000n })!, /> budget 72000/);
  assert.equal(fundingCfgProblem("r4", { fundingCfg: f(720), tradeFeeBps: 2n, maxMoveBps: 100n, rewardBps: 5_000n }), null);         // the r5 devnet mirror's choice
});

test("removed ops are refused per ABI (v2: core 1 / 3 / 15 / 20, adapter 2-4, OracleAmm 1 / 3 fail 123)", () => {
  for (const op of [1, 3, 15, 20]) { assert.throws(() => assertOpOnAbi("v2", "core", op), /does not exist on the v2 ABI \(d5d3ee7\): it fails 123/); assert.doesNotThrow(() => assertOpOnAbi("r4", "core", op)); }
  for (const op of [2, 3, 4]) assert.throws(() => assertOpOnAbi("v2", "adapter", op));
  for (const op of [1, 3]) assert.throws(() => assertOpOnAbi("v2", "oracleAmm", op));
  for (const op of [0, 2, 4, 12, 19, 21, 22, 23]) assert.doesNotThrow(() => assertOpOnAbi("v2", "core", op));
  assert.doesNotThrow(() => assertOpOnAbi("v2", "adapter", 1)); assert.doesNotThrow(() => assertOpOnAbi("v2", "oracleAmm", 2));
});

// ------------------------------------------------------------------ discover
test("discover with abi v2: the scan uses the v2 account size and the v2 memcmp offsets (and only finds v2 accounts)", async () => {
  const prog = K(40), dexA = Keypair.generate().publicKey;
  const mk = (size: number, dexOff: number) => { const b = Buffer.alloc(size); b.writeUInt32LE(MAGIC.MARKET, 0); dexA.toBuffer().copy(b, dexOff); return b; };
  const store = [{ pubkey: K(41), data: B("market") }, { pubkey: K(42), data: mk(400, 16) }, { pubkey: K(43), data: mk(416, 16) }, { pubkey: K(44), data: B("dex") }, { pubkey: K(45), data: B("adapterCfg") }, { pubkey: K(46), data: B("oracleAmmCtx") }];
  const calls: GetProgramAccountsFilter[][] = [];
  const conn = { getProgramAccounts: async (_p: PublicKey, cfg: { filters?: GetProgramAccountsFilter[] }) => {
    const filters = cfg.filters ?? []; calls.push(filters);
    return store.filter((a) => filters.every((f) => { if ("dataSize" in f) return a.data.length === f.dataSize; const w = Buffer.from(bs58.decode(f.memcmp.bytes)); return a.data.subarray(f.memcmp.offset, f.memcmp.offset + w.length).equals(w); }))
      .map((a) => ({ pubkey: a.pubkey, account: { data: a.data, owner: prog, lamports: 1, executable: false } }));
  } } as unknown as Connection;
  const all = await discoverMarkets(conn, prog, { abi: "v2" });
  assert.deepEqual(all.map((r) => r.address.toBase58()).sort(), [K(41), K(42)].map((k) => k.toBase58()).sort());
  assert.ok(all.every((r) => r.data.abi === "v2"));
  const one = await discoverMarkets(conn, prog, { abi: "v2", dex: new PublicKey(fx.known.dex) });
  assert.deepEqual(one.map((r) => r.address.toBase58()), [K(41).toBase58()]);
  assert.deepEqual(calls[1].filter((f) => "dataSize" in f), [{ dataSize: 400 }]);
  assert.ok(calls[1].some((f) => "memcmp" in f && f.memcmp.offset === 16 && f.memcmp.bytes === fx.known.dex));
  assert.deepEqual((await discoverMarkets(conn, prog)).map((r) => r.address.toBase58()), [K(43).toBase58()]);          // default r4: 416 B only
  assert.deepEqual((await discoverDexes(conn, prog, { abi: "v2" })).map((r) => r.address.toBase58()), [K(44).toBase58()]);
  assert.deepEqual((await discoverDexes(conn, prog)).length, 0);
  const adp = await discoverAdapterCfgs(conn, prog, { abi: "v2", market: new PublicKey(fx.known.market) });
  assert.deepEqual(adp.map((r) => r.address.toBase58()), [K(45).toBase58()]);
  assert.ok(calls.at(-1)!.some((f) => "memcmp" in f && f.memcmp.offset === 40));                                         // v2 AdpOff.market
  assert.throws(() => discoverAdapterCfgs(conn, prog, { abi: "v2", admin: K(1) }), /no admin field/);
  assert.deepEqual((await discoverOracleAmmCtxs(conn, prog, { layout: "1ec11db" })).map((r) => r.data.layout), ["1ec11db"]);
  assert.throws(() => discoverOracleAmmCtxs(conn, prog, { layout: "1ec11db", owner: K(1) }), /no owner field/);
  assert.equal((await discoverOracleAmmCtxs(conn, prog)).length, 0);
});

// ------------------------------------------------------------------ liquidator (S1(a))
const SLOT = 1_000_000n;
const key = () => Keypair.generate().publicKey.toBase58();
function mkt(o: Partial<MktState> = {}): MktState {
  return { abi: "v2", key: key(), marketId: 1n, status: STATUS.ACTIVE, markPrice: 100n * E6, lastOracleSlot: SLOT - 10n, maxStaleness: 9000n, lastRampSlot: 0n,
    imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, maxMoveBps: 100n, minMm: 1_000_000n, maxFrontBps: 0n, realizedPool: 0n, insurance: $(50), insFronted: 0n, totalPosPnl: 0n,
    oiLong: E6, oiShort: E6, rawBasisLong: E6, rawBasisShort: E6, adlLong: ADL_ONE, adlShort: ADL_ONE, kLong: K_ZERO, kShort: K_ZERO, deficitMode: 0, ...o };
}
const move = (m: MktState, d: bigint) => { m.markPrice += d; m.kLong += d; m.kShort -= d; return m; };
function leg(m: MktState, side: number, raw = E6): LegState {
  const mm = marginWithFloor(raw, m.markPrice, m.mmBps, m.minMm), im = marginWithFloor(raw, m.markPrice, m.imBps, m.minMm);
  return { index: 0, side, market: m.key, marketId: m.marketId, rawBasis: raw, entryK: side === SIDE.LONG ? m.kLong : m.kShort, posPnl: 0n, cachedMm: mm, cachedIm: im, lastRefreshSlot: SLOT - 100n, lockedMm: mm, bankruptMark: 0 };
}
function pfl(deposit: bigint, legs: LegState[]): PflState {
  const locked = legs.reduce((a, l) => a + l.lockedMm, 0n);
  return { key: key(), owner: key(), dex: key(), capital: deposit - locked, totalLockedMm: locked, totalMm: locked, totalIm: legs.reduce((a, l) => a + l.cachedIm, 0n), legs };
}
const clone = <T>(x: T): T => structuredClone(x);

test("S1(a): mode 0 on a SOLVENT under-margined leg fails invalidParams on v2 (ok on r4); mode 1 succeeds with adl untouched; a bankrupt leg is mode 0 only", () => {
  const m = mkt(), p = pfl($(10.1), [leg(m, SIDE.LONG)]);
  move(m, -$(5.1));                                                  // eq 5.0 < MM 5.694: liquidatable, no bad debt
  assert.equal(mode0NeedsShortfall(m), true); assert.equal(mode0NeedsShortfall({ abi: "r4" }), false); assert.equal(mode0NeedsShortfall({}), false);
  const s0 = simLiquidate(clone(m), clone(p), clone(p).legs[0], SLOT, { mode: 0 });
  { const pp = clone(p); const r = simLiquidate(clone(m), pp, pp.legs[0], SLOT, { mode: 0 }); assert.equal(r.ok, false); assert.equal(r.err, "invalidParams"); assert.equal(r.mode0Solvent, true); assert.equal(r.liquidatable, true); assert.equal(r.settle.shortfall, 0n); }
  assert.equal(s0.ok, false);
  { const pp = clone(p), mm = clone(m); const r = simLiquidate(mm, pp, pp.legs[0], SLOT, { mode: 1 }); assert.equal(r.ok, true); assert.deepEqual([r.adlLongAfter, r.adlShortAfter, mm.oiLong, mm.rawBasisLong], [ADL_ONE, ADL_ONE, E6, E6]); assert.equal(r.liqFee, 474_500n); }   // == the devnet keeper transaction (TST, $94.90 mark)
  { const pp = clone(p), mm = { ...clone(m), abi: "r4" as const }; const r = simLiquidate(mm, pp, pp.legs[0], SLOT, { mode: 0 }); assert.equal(r.ok, true); assert.ok(r.adlShortAfter !== ADL_ONE || r.adlLongAfter !== ADL_ONE || mm.oiLong === 0n); }
  // bankrupt: loss 12 > deposit 10.1 -> shortfall; mode 0 works on v2, mode 1 fails insufficientMargin
  const mb = move(mkt(), -$(12)), pb = pfl($(10.1), [leg(mkt(), SIDE.LONG)]); pb.legs[0].market = mb.key;
  { const pp = clone(pb), mm = clone(mb); const r = simLiquidate(mm, pp, pp.legs[0], SLOT, { mode: 0 }); assert.equal(r.ok, true); assert.ok(r.settle.shortfall > 0n); assert.equal(mm.deficitMode, 1); assert.equal(mm.insurance, $(50)); }   // insurance never absorbs bad debt
  { const pp = clone(pb); const r = simLiquidate(clone(mb), pp, pp.legs[0], SLOT, { mode: 1 }); assert.equal(r.err, "insufficientMargin"); }
});

test("S1(a) policy: solvent leg -> takeover only (no mode-0 fallback, no dust skip); without a takeover portfolio it is a loud skip; bankrupt -> mode 0", () => {
  const m = mkt(), p = pfl($(10.1), [leg(m, SIDE.LONG)]);
  move(m, -$(5.1));
  const mk = new Map([[m.key, m]]);
  const e = evaluateLeg(p, 0, mk, SLOT);
  assert.equal(e.takeoverOnly, true); assert.equal(e.liq.ok, true); assert.equal(e.liq.liquidatable, true); assert.equal(e.breaksAdl, false);
  const T = { ...DEFAULT_LIQUIDATOR_POLICY, takeover: true }, N = { ...DEFAULT_LIQUIDATOR_POLICY, takeover: false };
  assert.deepEqual([decideLiquidation(e, m, T).action, decideLiquidation(e, m, T).mode], ["liquidate", 1]);
  const dn = decideLiquidation(e, m, N);
  assert.deepEqual([dn.action, dn.reason, dn.mode], ["skip", "no-takeover", 1]); assert.match(dn.detail, /NO liquidator portfolio/);
  for (const sp of ["never", "near-bankrupt", "above-dust"] as const) assert.equal(decideLiquidation(e, m, { ...T, solventPolicy: sp }).action, "liquidate");   // solventPolicy is about mode 0: irrelevant
  // dust: a 1-unit leg below the dust threshold IS taken over on v2 (it carries >= minMm of margin)
  const md = mkt(), pd = pfl(1_000_050n, [leg(md, SIDE.LONG, 1n)]);
  for (let i = 0; i < 60; i++) { move(md, -$(1)); if (i < 59) { const l = pd.legs[0]; const r = simSettleLeg(md, pd, l, SLOT, false); assert.ok(r.ok); } }
  const ed = evaluateLeg(pd, 0, new Map([[md.key, md]]), SLOT);
  assert.ok(ed.notional < DEFAULT_LIQUIDATOR_POLICY.dustNotional && ed.liq.liquidatable && ed.takeoverOnly);
  const dd = decideLiquidation(ed, md, T);
  assert.deepEqual([dd.action, dd.mode, dd.dust], ["liquidate", 1, true]);
  assert.equal(decideLiquidation({ ...ed, takeoverOnly: false }, { ...md, abi: "r4" }, T).reason, "dust");                 // the r4 policy is unchanged: dust is skipped
  // planTick counts the unserved leg as at-risk and puts it in `skipped`
  const plan = planTick([e], mk, N, SLOT);
  assert.equal(plan.atRisk, 1); assert.equal(plan.liquidations.length, 0); assert.equal(plan.skipped[0].decision.reason, "no-takeover");
  assert.equal(planTick([e], mk, T, SLOT).liquidations[0].decision.mode, 1);
  // bankrupt leg: mode 0, takeoverOnly not set
  const mb = mkt(), pb = pfl($(10.1), [leg(mb, SIDE.LONG)]); move(mb, -$(12));
  const eb = evaluateLeg(pb, 0, new Map([[mb.key, mb]]), SLOT);
  assert.ok(!eb.takeoverOnly); assert.deepEqual([decideLiquidation(eb, mb, T).action, decideLiquidation(eb, mb, T).mode, decideLiquidation(eb, mb, T).reason], ["liquidate", 0, "bankrupt"]);
  // healthy leg: nothing
  const mh = mkt(), ph = pfl($(10.1), [leg(mh, SIDE.LONG)]); move(mh, -$(1));
  assert.equal(decideLiquidation(evaluateLeg(ph, 0, new Map([[mh.key, mh]]), SLOT), mh, T).action, "none");
});

test("v2 fronting (unchanged at 1ec11db): winner side == r4 (data-driven); loser side differs — no write-off at bankruptcy, no ramp stamp on a repay (caps.frontLoss)", () => {
  const ms = marketState("m", B("market"));
  assert.equal(ms.abi, "v2"); assert.equal(ms.maxFrontBps, 10_000n); assert.ok(ms.insFronted < E6); assert.equal(ms.deficitMode, 0); assert.equal(ms.minMm, 1_000_000n);
  const msf = marketState("m", B("marketFronted"));
  assert.equal(msf.abi, "v2"); assert.equal(msf.insFronted, BigInt(fx.known.fronted.insFronted)); assert.equal(msf.deficitMode, 1);
  // winner: same realizeWinnerPnl on both ABIs
  const run = (maxFrontBps: bigint, o: Partial<MktState> = {}) => { const m = mkt({ maxFrontBps, ...o }); const p = pfl($(20), [leg(m, SIDE.LONG)]); move(m, $(3)); const r = simSettleLeg(m, p, p.legs[0], SLOT, false); return { r, m }; };
  const off = run(0n), on = run(10_000n);
  assert.deepEqual([off.r.fronted, off.r.realized, off.m.insurance, off.m.insFronted], [0n, 0n, $(50), 0n]);        // knob off: the winner waits for the losers (R_m only)
  assert.deepEqual([on.r.fronted, on.r.realized, on.m.insurance, on.m.insFronted], [$(3), $(3), $(47), $(3)]);      // fronted from insurance
  // cap: availIns = min(I, floor((I + fronted) * bps / 1e4) - fronted); coverage is all-or-nothing over the whole P+
  assert.deepEqual([run(600n).r.fronted, run(599n).r.fronted], [$(3), 0n]);                                          // 6% of $50 = $3 covers; 5.99% does not -> nothing fronted
  assert.equal(run(10_000n, { insurance: $(2.99) }).r.fronted, 0n);
  assert.equal(run(1000n, { insurance: $(46), insFronted: $(4) }).r.fronted, 0n);                                    // cap 10% of NAV $50 = $5, $4 already out -> $1 < $3
  for (const o of [{ lastRampSlot: SLOT - 150n }, { adlShort: ADL_ONE - 1n }, { status: STATUS.WINDDOWN }] as Partial<MktState>[]) assert.equal(run(10_000n, o).r.fronted, 0n);
  assert.equal(run(10_000n, { lastRampSlot: SLOT - 151n }).r.fronted, $(3));

  // loser repays senior: insFronted first, then R_m. v2: NO ramp stamp; r4: stamped
  const repay = (abi: "v2" | "r4") => { const m = mkt({ abi, maxFrontBps: 10_000n, insurance: $(47), insFronted: $(3) }); const p = pfl($(11), [leg(m, SIDE.SHORT)]); move(m, $(4)); const r = simSettleLeg(m, p, p.legs[0], SLOT, false); return { r, m }; };
  const v = repay("v2"), o = repay("r4");
  for (const x of [v, o]) assert.deepEqual([x.r.ok, x.r.repaid, x.m.insFronted, x.m.insurance, x.m.realizedPool], [true, $(3), 0n, $(50), $(1)]);
  assert.deepEqual([v.r.rampStamped, v.m.lastRampSlot, o.r.rampStamped, o.m.lastRampSlot], [false, 0n, true, SLOT]);

  // bankrupt loser with an outstanding front: capital $8 against a $10 loss, $10 fronted
  const bust = (abi: "v2" | "r4") => { const m = mkt({ abi, maxFrontBps: 10_000n, insurance: $(40), insFronted: $(10) }); const p = pfl($(8), [leg(m, SIDE.SHORT)]); move(m, $(10));
    const refresh = simSettleLeg(clone(m), clone(p), clone(p.legs[0]), SLOT, false); const r = simSettleLeg(m, p, p.legs[0], SLOT, true); return { refresh, r, m }; };
  const bv = bust("v2"), br = bust("r4");
  assert.equal(bv.refresh.ok, false); assert.equal(br.refresh.ok, false);                                            // RefreshLeg reverts 107 on both
  // v2 @ 1ec11db (writeOffShortfall :602-606, creditMarketFromLoser :502-515): nothing written off, the whole $2 is the ADL
  // shortfall, the $8 collected repays the front, $2 of it stays owed (frontUnpaid) — insurance is at $48 of its $50
  assert.deepEqual([bv.r.badDebt, bv.r.writtenOff, bv.r.shortfall, bv.r.repaid, bv.r.frontUnpaid], [$(2), 0n, $(2), $(8), $(2)]);
  assert.deepEqual([bv.m.insFronted, bv.m.insurance, bv.m.realizedPool, bv.m.deficitMode, bv.m.lastRampSlot], [$(2), $(48), 0n, 1, SLOT]);
  // r4 (e3e534d): the $2 is written off against insFronted (no ADL shortfall, no deficitMode), the $8 repays the rest
  assert.deepEqual([br.r.badDebt, br.r.writtenOff, br.r.shortfall, br.r.repaid, br.r.frontUnpaid], [$(2), $(2), 0n, $(8), 0n]);
  assert.deepEqual([br.m.insFronted, br.m.insurance, br.m.realizedPool, br.m.deficitMode, br.m.lastRampSlot], [0n, $(48), 0n, 0, SLOT]);
  // v2: a LATER loser of the same market repays the stale front ahead of R_m (insurance is senior to the winners)
  const later = pfl($(20), [leg(bv.m, SIDE.SHORT)]); move(bv.m, $(5)); const rl = simSettleLeg(bv.m, later, later.legs[0], SLOT + 1n, false);
  assert.deepEqual([rl.repaid, bv.m.insFronted, bv.m.insurance, bv.m.realizedPool], [$(2), 0n, $(50), $(3)]);
});

/** the captured fronted market is ACTIVE with deficitMode 1 (right after its bankruptcy); MF() is the same account with
 *  deficitMode 0, so the front / pool tests below read "no problem" as before. The deficit ALERT has its own test. */
const MF = () => { const b = Buffer.from(B("marketFronted")); b.writeUInt8(0, LEAN_ABI.v2.mkt.deficitMode); return b; };
test("bounty monitor on v2 (d5d3ee7): an ACTIVE market in deficitMode and a WINDDOWN market are ALERTs (anyone can end / is ending the market)", () => {
  const prog = K(60), raw = B("marketFronted");
  assert.equal(raw.readUInt8(LEAN_ABI.v2.mkt.deficitMode), 1); assert.equal(raw.readUInt8(LEAN_ABI.v2.mkt.status), STATUS.ACTIVE);
  const s = decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 400 }], [], [{ owner: prog, data: raw }]);
  assert.deepEqual(s.problems, ["FRT market: deficitMode 1 while ACTIVE — anyone can StartWindDown it now (fresh oracle too)"]);
  assert.equal(s.markets[0].deficitMode, 1); assert.match(s.line, /ALERT=FRT market: deficitMode 1 while ACTIVE/);
  const ok = decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 400 }], [], [{ owner: prog, data: MF() }]);
  assert.deepEqual([ok.problems, ok.markets[0].deficitMode], [[], 0]); assert.notEqual(ok.key, s.key);
  const wd = Buffer.from(raw); wd.writeUInt8(STATUS.WINDDOWN, LEAN_ABI.v2.mkt.status); wd.writeBigUInt64LE(1000n, LEAN_ABI.v2.mkt.windDownSlot); wd.writeBigUInt64LE(10n, LEAN_ABI.v2.mkt.exitWindow);
  const w = decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 400 }], [], [{ owner: prog, data: wd }]);
  assert.deepEqual(w.problems, ["FRT market: WINDDOWN since slot 1000 — after slot 1010 anyone closes every open leg at the frozen mark (op 13)"]);
  assert.match(w.line, /status=WindDown /);
  // r4 markets carry no such alert (stale-oracle wind-down only, ForceClosePair pairs)
  const r4m = Buffer.alloc(MARKET_SIZE); r4m.writeUInt32LE(MAGIC.MARKET, 0); r4m.writeUInt8(1, 5);
  assert.deepEqual(decodeBountySnapshot(prog, [{ symbol: "BTC" }], [], [{ owner: prog, data: r4m }]).problems, []);
});

test("bounty monitor on v2 (1ec11db) markets: an outstanding front is shown next to the (lower) insurance and is part of the change key", () => {
  const prog = K(60), acc = (n: string) => ({ owner: prog, data: n === "marketFronted" ? MF() : B(n) });
  const s = decodeBountySnapshot(prog, [{ symbol: "BTC", marketSize: 400, insuranceAuth: new PublicKey(fx.known.insuranceAuth) }, { symbol: "FRT", marketSize: 400 }], [], [acc("market"), acc("marketFronted")]);
  const kf = fx.known.fronted;
  assert.deepEqual(s.problems, []);
  const mb = parseMarket(B("market")), usd = (n: bigint) => (Number(n) / 1e6).toString();
  assert.deepEqual([s.markets[0].insFronted, s.markets[1].insFronted, s.markets[1].insurance], [mb.insFronted, BigInt(kf.insFronted), BigInt(kf.insurance)]);
  assert.equal(s.markets[0].insuranceAuth!.toBase58(), fx.known.insuranceAuth); assert.equal(s.markets[1].insuranceAuth!.toBase58(), kf.insuranceAuth);
  assert.ok(s.line.startsWith(`BTC ins=$${usd(mb.insurance)}${mb.insFronted > 0n ? ` fronted=$${usd(mb.insFronted)}` : ""} status=Active `), s.line);
  assert.ok(s.line.includes(`FRT ins=$${usd(BigInt(kf.insurance))} fronted=$${usd(BigInt(kf.insFronted))} status=Active `), s.line);
  assert.ok(s.key.includes(`+f${BigInt(kf.insFronted) / 10_000n}/`));
  // 1ec11db: the manifest's insuranceAuth is compared with the on-chain one — a different key owning the insurance is an ALERT
  const bad = decodeBountySnapshot(prog, [{ symbol: "BTC", marketSize: 400, insuranceAuth: K(9) }, { symbol: "FRT", marketSize: 400, insuranceAuth: null }], [], [acc("market"), acc("marketFronted")]);
  assert.equal(bad.problems.length, 2); assert.match(bad.line, /ALERT=BTC market: insuranceAuth .* != expected .*; FRT market: insuranceAuth .* != expected ZERO/);
  assert.notEqual(bad.key, s.key);
});

test("bounty monitor, module-pool insurance (1ec11db): the prize is OUR receipt's shares — cash value, forfeitable front, pool / receipt checks", () => {
  const prog = K(60), mod = K(61), kf = fx.known.fronted, pool = new PublicKey(kf.insuranceAuth), mktKey = new PublicKey(kf.market);
  const spec = { symbol: "FRT", program: mod, pool, market: mktKey, owner: new PublicKey(kf.lp1), cooldownSlots: 0n };
  const accs = (poolData = B("insPool"), rcData = B("insReceipt"), owner = mod) => [{ owner: prog, data: MF() }, { owner, data: poolData }, { owner: mod, data: rcData }];
  const s = decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 400, insuranceAuth: pool }], [], accs(), { insPools: [spec] });
  assert.deepEqual(s.problems, []);
  // LP1: 11,999,000 of 18,181,818 shares; I $17.98, F $2.02 (the smoke's FRT market right after the bankruptcy)
  const st = s.insPools![0], S = 18_181_818n, sh = 11_999_000n;
  assert.deepEqual([st.ok, st.shares, st.totalShares, st.cooldownSlots], [true, sh, S, 0n]);
  assert.equal(st.cash, (sh * 17_980_000n) / S); assert.equal(st.cash, 11_865_811n);   // == what LP1's Withdraw paid on devnet
  assert.equal(st.fronted, (sh * 20_000_000n) / S - st.cash); assert.equal(st.fronted, 1_333_089n);
  assert.match(s.line, /insLp=FRT:\$11\.865811\+\$1\.333089 fronted \(11999000\/18181818 shares\)$/);
  assert.ok(s.key.endsWith("|insLp,FRT:11999000/1186|"), s.key);
  // without the extra the snapshot is what it was
  const plain = decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 400, insuranceAuth: pool }], [], accs().slice(0, 1));
  assert.ok(s.line.startsWith(plain.line) && s.key.startsWith(plain.key));
  // our shares dropped (somebody withdrew with the owner key): a different key, lower value
  const rc2 = Buffer.from(B("insReceipt")); rc2.writeBigUInt64LE(1_000_000n, 8);
  const less = decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 400, insuranceAuth: pool }], [], accs(B("insPool"), rc2), { insPools: [spec] });
  assert.notEqual(less.key, s.key); assert.equal(less.insPools![0].shares, 1_000_000n); assert.deepEqual(less.problems, []);
  // ALERTs: pool owned by another program, wrong cooldown, a receipt of another owner / pool, missing accounts
  const p = (x: { problems: string[] }) => x.problems.join(" | ");
  assert.match(p(decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 400 }], [], accs(B("insPool"), B("insReceipt"), K(62)), { insPools: [spec] })), /FRT insPool: owner .* != program/);
  assert.match(p(decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 400 }], [], accs(), { insPools: [{ ...spec, cooldownSlots: 48n }] })), /cooldownSlots 0 != expected 48/);
  assert.match(p(decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 400 }], [], accs(), { insPools: [{ ...spec, owner: K(63) }] })), /insReceipt: owner .* != expected/);
  assert.match(p(decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 400 }], [], accs(), { insPools: [{ ...spec, pool: K(64) }] })), /insuranceAuth is not this pool.*receipt\.pool/);
  assert.match(p(decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 400 }], [], [accs()[0], null, null], { insPools: [spec] })), /FRT insPool: account not found/);
  assert.throws(() => decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 400 }], [], accs().slice(0, 2), { insPools: [spec] }), /expected 3 accounts/);
});

test("d5d3ee7 (Change 1): op 13 closes ONE leg in WINDDOWN, any order empties the haircut pre-states in exactly (open legs) steps; op 15 is gone on v2", () => {
  assert.equal(LEAN_ABI.v2.caps.windDown, "singleLeg"); assert.equal(LEAN_ABI.r4.caps.windDown, "pair");
  assert.deepEqual(V2_CODE.percolator, { len: 121_824, sha256: "52bb58c09e5c749f2a868fe38e1053104a75fe43c8b17869fa24ccb15faafdaa" });
  assert.deepEqual(LEAN_ABI.v2.removedOps.core, [1, 3, 15, 20]); assert.deepEqual(LEAN_ABI.r4.removedOps.core, []);
  // builders: op 15 throws for v2 and is byte-identical for r4; op 13 is [13] + (dex, market, portfolio) writable, no signer
  const [P, D, M, A, B] = [1, 2, 3, 4, 5].map((n) => new PublicKey(Buffer.alloc(32, n)));
  assert.throws(() => forceClosePair(P, { dex: D, market: M, longPortfolio: A, shortPortfolio: B }, "v2"), /ForceClosePair: core op 15 does not exist on the v2 ABI \(d5d3ee7\): it fails 123/);
  for (const ix of [forceClosePair(P, { dex: D, market: M, longPortfolio: A, shortPortfolio: B }), forceClosePair(P, { dex: D, market: M, longPortfolio: A, shortPortfolio: B }, "r4")]) {
    assert.deepEqual([...ix.data], [15]); assert.deepEqual(ix.keys.map((k) => [k.pubkey.toBase58(), k.isWritable, k.isSigner]), [D, M, A, B].map((k) => [k.toBase58(), true, false])); }
  const c13 = clearDeadLeg(P, { dex: D, market: M, portfolio: A });
  assert.equal(windDownCloseLeg, clearDeadLeg); assert.deepEqual([...c13.data], [13]);
  assert.deepEqual(c13.keys.map((k) => [k.pubkey.toBase58(), k.isWritable, k.isSigner]), [D, M, A].map((k) => [k.toBase58(), true, false]));

  // the devnet pre-state (one bankrupt short of 2.0 liquidated against 3.0 of longs): haircut ratio 3
  const pre = { oiLong: 1_000_000n, oiShort: 1_000_000n, rawLong: 3_000_000n, rawShort: 1_000_000n };
  const Z = { oiLong: 0n, oiShort: 0n, rawLong: 0n, rawShort: 0n };
  // FCP — one long holds the whole side: its close takes the WHOLE oi (no 999,999 / dust left), the short side is untouched
  const p1 = windDownCloseLegV2(pre, "long", 3_000_000n)!;
  assert.deepEqual(p1, { oiLong: 0n, oiShort: 1_000_000n, rawLong: 0n, rawShort: 1_000_000n });
  assert.deepEqual(windDownCloseLegV2(p1, "short", 1_000_000n), Z);
  // ... and short first: the two sides' oi differ in between
  assert.deepEqual(windDownCloseLegV2(pre, "short", 1_000_000n), { ...pre, oiShort: 0n, rawShort: 0n });
  // FCS — 2.0 + 1.0: the first takes floor(2e6 * 1e6 / 3e6) = 666,666, the last leg snaps the remaining 333,334
  const s1 = windDownCloseLegV2(pre, "long", 2_000_000n)!;
  assert.deepEqual(s1, { ...pre, oiLong: 333_334n, rawLong: 1_000_000n });
  assert.deepEqual(windDownCloseLegV2(s1, "long", 1_000_000n), { ...pre, oiLong: 0n, rawLong: 0n });
  const fcs = windDownPlanV2(pre, [2_000_000n, 1_000_000n], [1_000_000n]);
  assert.deepEqual([fcs.done, fcs.steps.map((x) => `${x.side}${x.leg}:${x.oiClosed}`)], [true, ["long0:666666", "long1:333334", "short0:1000000"]]);
  assert.deepEqual(windDownPlanV2(pre, [2_000_000n, 1_000_000n], [1_000_000n], "shortsFirst").steps.map((x) => `${x.side}${x.leg}:${x.oiClosed}`), ["short0:1000000", "long0:666666", "long1:333334"]);
  assert.deepEqual(windDownPlanV2(pre, [2_000_000n, 1_000_000n], [1_000_000n], [["long", 1], ["short", 0], ["long", 0]]).steps.map((x) => `${x.side}${x.leg}:${x.oiClosed}`), ["long1:333333", "short0:1000000", "long0:666667"]);
  // FCD — a dust leg (raw 2): closes 0 oi, burns its raw; the big leg then holds the side
  assert.deepEqual(windDownCloseLegV2(pre, "long", 2n), { ...pre, rawLong: 2_999_998n });
  const fcd = windDownPlanV2(pre, [2_999_998n, 2n], [1_000_000n]);
  assert.deepEqual([fcd.done, fcd.steps.map((x) => `${x.side}${x.leg}:${x.oiClosed}`)], [true, ["long0:999999", "long1:1", "short0:1000000"]]);
  // the state 1ec11db got stuck in (oi 1/1, raw 3/1): two instructions
  assert.equal(windDownPlanV2({ oiLong: 1n, oiShort: 1n, rawLong: 3n, rawShort: 1n }, [3n], [1n]).done, true);
  // rejections: no raw / more raw than the side
  assert.equal(windDownCloseLegV2(pre, "long", 0n), null); assert.equal(windDownCloseLegV2(pre, "long", 3_000_001n), null);
  // ACTIVE market: op 13 is still "dead leg only" (side oi 0), 118 otherwise — a dust leg stays until a wind-down
  assert.equal(clearDeadLegV2(pre, "long", 2n, false), null);
  assert.deepEqual(clearDeadLegV2({ ...pre, oiLong: 0n }, "long", 3_000_000n, false), { ...pre, oiLong: 0n, rawLong: 0n });
  assert.deepEqual(clearDeadLegV2(pre, "long", 2n, true), { ...pre, rawLong: 2_999_998n });

  // exhaustive small states, EVERY closing order of up to 4 legs (also the ones that leave oiLong != oiShort in between):
  // done in exactly (open legs) steps, and oi <= rawBasis on both sides after every step
  const perms = <T,>(a: T[]): T[][] => (a.length <= 1 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((r) => [x, ...r])));
  let n = 0;
  for (let oi = 1n; oi <= 4n; oi++) for (let l0 = 1n; l0 <= 6n; l0++) for (let l1 = 0n; l1 <= 5n; l1++) for (let s0 = 1n; s0 <= 5n; s0++) for (let s1 = 0n; s1 <= 3n; s1++) {
    if (l0 + l1 < oi || s0 + s1 < oi) continue;
    const m0 = { oiLong: oi, oiShort: oi, rawLong: l0 + l1, rawShort: s0 + s1 };
    const legs = ([["long", 0], ["long", 1], ["short", 0], ["short", 1]] as ["long" | "short", number][]).filter(([sd, i]) => (sd === "long" ? [l0, l1] : [s0, s1])[i] > 0n);
    for (const order of perms(legs)) {
      const r = windDownPlanV2(m0, [l0, l1], [s0, s1], order);
      assert.ok(r.done && r.steps.length === legs.length, `oi ${oi} longs ${l0}/${l1} shorts ${s0}/${s1} order ${order.join(" ")}`);
      let m = m0;
      for (const st of r.steps) { m = windDownCloseLegV2(m, st.side, st.raw)!; assert.ok(m.oiLong <= m.rawLong && m.oiShort <= m.rawShort); }
      n++;
    }
  }
  assert.equal(n, 43_264, `${n} orders`);
  // what the termination rests on (upstream: "chain-level side-sum invariant is next"): legs that sum to LESS than the
  // side's raw basis never snap the open interest to 0 — nothing can close the remainder and ResolveMarket stays 118
  const short1 = windDownPlanV2(pre, [2_999_999n], [1_000_000n]);
  assert.deepEqual([short1.done, short1.m], [false, { oiLong: 1n, oiShort: 0n, rawLong: 1n, rawShort: 0n }]);
});

test("d5d3ee7 simWindDownCloseLeg / planWindDown: settle with write-off, exit window, order, payout only after the last close", () => {
  const K0 = 1n << 62n, MK = "Mkt1111111111111111111111111111111111111111";
  const mk = (o: Partial<MktState> = {}): MktState => ({ abi: "v2", key: MK, marketId: 7n, status: STATUS.WINDDOWN, markPrice: 111_000_000n, lastOracleSlot: 90n, maxStaleness: 9000n, lastRampSlot: 0n,
    imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, maxMoveBps: 100n, minMm: 1_000_000n, maxFrontBps: 0n, realizedPool: 20_960_000n, insurance: 0n, insFronted: 0n, totalPosPnl: 0n,
    oiLong: 1_000_000n, oiShort: 1_000_000n, rawBasisLong: 3_000_000n, rawBasisShort: 1_000_000n, adlLong: 333_333_333n, adlShort: ADL_ONE, kLong: K0 + 11_000_000n, kShort: K0 - 11_000_000n, deficitMode: 1,
    windDownSlot: 100n, exitWindow: 10n, activeLegs: 2n, ...o });
  const leg = (side: number, raw: bigint, locked: bigint): LegState => ({ index: 0, side, market: MK, marketId: 7n, rawBasis: raw, entryK: K0, posPnl: 0n, cachedMm: locked, cachedIm: locked, lastRefreshSlot: 95n, lockedMm: locked, bankruptMark: 0 });
  const pf = (key: string, capital: bigint, l: LegState): PflState => ({ key, owner: "o", dex: "d", capital, totalLockedMm: l.lockedMm, totalMm: l.cachedMm, totalIm: l.cachedIm, legs: [l] });
  assert.equal(POS_SCALE, 1_000_000n);
  const long0 = pf("L", 60_000_000n, leg(SIDE.LONG, 3_000_000n, 6_660_000n)), short1 = pf("S", 30_000_000n, leg(SIDE.SHORT, 1_000_000n, 6_660_000n));
  // gates
  assert.equal(simWindDownCloseLeg(mk(), clonePfl(short1), clonePfl(short1).legs[0], 109n).err, "exitWindowActive");
  assert.equal(simWindDownCloseLeg(mk({ status: STATUS.ACTIVE }), clonePfl(short1), clonePfl(short1).legs[0], 200n).err, "nonzeroOi");
  assert.equal(simWindDownCloseLeg(mk({ status: STATUS.RESOLVED }), clonePfl(short1), clonePfl(short1).legs[0], 200n).err, "invalidStatus");
  assert.throws(() => simWindDownCloseLeg(mk({ abi: "r4" }), clonePfl(short1), clonePfl(short1).legs[0], 200n), /v2 @ d5d3ee7 only/);
  // plan: exit window, then loser first, winner second
  assert.equal(planWindDown(mk(), [long0, short1], 105n).phase, "exitWindow");
  const plan = planWindDown(mk(), [long0, short1], 110n);
  assert.deepEqual([plan.phase, plan.unlockSlot, plan.sideSumOk, plan.closes.map((c) => [c.portfolio, c.pnl, c.badDebt])], ["close", 110n, true, [["S", -11_000_000n, 0n], ["L", 33_000_000n, 0n]]]);
  // run it: the short pays $11 into the pot, its margin is released; the long's $33 stays PENDING (its own raw basis is
  // still open while it settles) and is paid pro rata by a later RefreshLeg: floor(33 * 31.96 / 33) = $31.96
  const m = mk(), S = clonePfl(short1), L = clonePfl(long0);
  const r1 = simWindDownCloseLeg(m, S, S.legs[0], 110n);
  assert.deepEqual([r1.ok, r1.oiClosed, r1.settle.loss, r1.settle.shortfall, m.realizedPool, m.oiLong, m.oiShort, m.rawBasisShort, m.adlShort, S.capital, S.totalLockedMm, S.totalMm, S.legs[0].side, m.activeLegs, m.deficitMode],
    [true, 1_000_000n, 11_000_000n, 0n, 31_960_000n, 1_000_000n, 0n, 0n, ADL_ONE, 25_660_000n, 0n, 0n, SIDE.FLAT, 1n, 1]);
  assert.equal(planWindDown(m, [L, S], 111n).closes.length, 1);
  const r2 = simWindDownCloseLeg(m, L, L.legs[0], 111n);
  assert.deepEqual([r2.ok, r2.oiClosed, r2.settle.gain, r2.settle.realized, L.legs[0].posPnl, m.totalPosPnl, m.oiLong, m.rawBasisLong, m.adlLong, L.capital, m.activeLegs, m.deficitMode],
    [true, 1_000_000n, 33_000_000n, 0n, 33_000_000n, 33_000_000n, 0n, 0n, ADL_ONE, 66_660_000n, 0n, 1]);
  const after = planWindDown(m, [L, S], 112n);
  assert.deepEqual([after.phase, after.realizes], ["realize", [{ portfolio: "L", legIndex: 0, posPnl: 33_000_000n }]]);
  const pay = simSettleLeg(m, L, L.legs[0], 112n, false);
  assert.deepEqual([pay.realized, L.capital, m.realizedPool, m.totalPosPnl, m.deficitMode], [31_960_000n, 98_620_000n, 0n, 0n, 0]);
  assert.equal(planWindDown(m, [L, S], 113n).phase, "resolve");
  // a BANKRUPT leg closed by op 13: no Liquidate, no fee — the bad debt is written off and latches deficitMode; it goes first
  const poor = pf("B", 2_000_000n, leg(SIDE.SHORT, 1_000_000n, 6_660_000n));
  const m2 = mk({ deficitMode: 0, realizedPool: 0n, rawBasisLong: 1_000_000n, adlLong: ADL_ONE }), B = clonePfl(poor);
  assert.deepEqual(planWindDown(m2, [long0, poor], 110n).closes.map((c) => [c.portfolio, c.badDebt]), [["B", 2_340_000n], ["L", 0n]]);
  const rb = simWindDownCloseLeg(m2, B, B.legs[0], 110n);
  assert.deepEqual([rb.ok, rb.settle.badDebt, rb.settle.shortfall, m2.deficitMode, m2.realizedPool, B.capital, B.totalLockedMm], [true, 2_340_000n, 2_340_000n, 1, 8_660_000n, 0n, 0n]);
  // a leg missing from the scan: the known legs do not add up
  assert.equal(planWindDown(mk(), [short1], 110n).sideSumOk, false);
  assert.equal(planWindDown(mk({ oiShort: 0n, rawBasisShort: 0n, activeLegs: 1n }), [], 110n).phase, "incomplete");
  assert.throws(() => planWindDown(mk({ status: STATUS.ACTIVE }), [], 110n), /not in WINDDOWN/);
});

test("HISTORY a29033c (S10): ForceClosePair sized by the side caps + ClearDeadLeg of a cap-0 leg finish every haircut wind-down; 1ec11db's rule got stuck", () => {
  // the devnet pre-state of lean-devnet/1ec11db section 10: one bankrupt short of 2.0 against 3.0 of longs
  const pre = { oiLong: 1_000_000n, oiShort: 1_000_000n, rawLong: 3_000_000n, rawShort: 1_000_000n };
  // 1ec11db: the long's effective quantity floor(3e6 * 333,333,333 / 1e9) = 999,999 -> oi 1/1, a raw-3 / effective-0 leg, nothing accepted
  const old = forceClosePair1ec11db(pre, 3_000_000n, 1_000_000n);
  assert.deepEqual([old.q, old.m, old.longRaw, old.longEff, old.stuck], [999_999n, { oiLong: 1n, oiShort: 1n, rawLong: 3n, rawShort: 1n }, 3n, 0n, true]);
  assert.equal(forceClosePair1ec11db({ oiLong: 1_000_000n, oiShort: 1_000_000n, rawLong: 2_000_000n, rawShort: 1_000_000n }, 2_000_000n, 1_000_000n).stuck, false, "a haircut ratio of 2 is exact: it closed cleanly there too");
  // a29033c on the same state: the leg holding the whole side has cap == oi, closing at the cap burns the whole leg
  assert.deepEqual(forceClosePairA29033c(pre, { longRaw: 3_000_000n, shortRaw: 1_000_000n }), { q: 1_000_000n, m: { oiLong: 0n, oiShort: 0n, rawLong: 0n, rawShort: 0n }, legs: { longRaw: 0n, shortRaw: 0n } });
  // ... and on the state 1ec11db got stuck in
  assert.deepEqual(forceClosePairA29033c(old.m, { longRaw: 3n, shortRaw: 1n }), { q: 1n, m: { oiLong: 0n, oiShort: 0n, rawLong: 0n, rawShort: 0n }, legs: { longRaw: 0n, shortRaw: 0n } });
  // split long 2.0 + 1.0: caps 666,666 + 333,333 < oi; the first close burns the whole 2.0 leg, the second leg then holds the side
  const a = forceClosePairA29033c(pre, { longRaw: 2_000_000n, shortRaw: 1_000_000n }) as any;
  assert.deepEqual([a.q, a.m, a.legs], [666_666n, { oiLong: 333_334n, oiShort: 333_334n, rawLong: 1_000_000n, rawShort: 333_334n }, { longRaw: 0n, shortRaw: 333_334n }]);
  const split = windDownPlanA29033c(pre, [2_000_000n, 1_000_000n], [1_000_000n]);
  assert.deepEqual([split.done, split.steps.map((s) => s.op), split.steps.map((s) => (s.op === "forceClosePair" ? s.q : -1n))], [true, ["forceClosePair", "forceClosePair"], [666_666n, 333_334n]]);
  // dust leg (raw 2, cap floor(2 * 1e6 / 3e6) = 0): ForceClosePair 103, ClearDeadLeg only in WINDDOWN, then one ForceClosePair
  assert.deepEqual(forceClosePairA29033c(pre, { longRaw: 2n, shortRaw: 1_000_000n }), { error: 103 });
  assert.deepEqual(forceClosePairA29033c(pre, { longRaw: 0n, shortRaw: 1_000_000n }), { error: 118 });
  assert.equal(clearDeadLegA29033c(pre, "long", 2n, false), null, "ACTIVE: 118 while the side has open interest");
  assert.deepEqual(clearDeadLegA29033c(pre, "long", 2n, true), { ...pre, rawLong: 2_999_998n });
  assert.equal(clearDeadLegA29033c(pre, "long", 3n, true), null, "cap 1: not a dead leg");
  assert.deepEqual(clearDeadLegA29033c({ ...pre, oiLong: 0n }, "long", 3_000_000n, false), { ...pre, oiLong: 0n, rawLong: 0n }, "side oi 0: any status");
  const dust = windDownPlanA29033c(pre, [2_999_998n, 2n], [1_000_000n]);
  assert.deepEqual([dust.done, dust.steps.map((s) => s.op)], [true, ["clearDeadLeg", "forceClosePair"]]);
  // three dust legs holding a whole side of oi 1: two sweeps, then the last leg has cap == oi
  const three = windDownPlanA29033c({ oiLong: 1n, oiShort: 1n, rawLong: 3n, rawShort: 1n }, [1n, 1n, 1n], [1n]);
  assert.deepEqual([three.done, three.steps.map((s) => s.op)], [true, ["clearDeadLeg", "clearDeadLeg", "forceClosePair"]]);
  // exhaustive small states: every haircut wind-down with oiLong == oiShort ends (the S10 claim), rawBasis strictly falls each step
  let n = 0;
  for (let oi = 1n; oi <= 6n; oi++) for (let l0 = 1n; l0 <= 9n; l0++) for (let l1 = 0n; l1 <= 9n; l1++) for (let s0 = 1n; s0 <= 7n; s0++) for (let s1 = 0n; s1 <= 3n; s1++) {
    if (l0 + l1 < oi || s0 + s1 < oi) continue;
    const r = windDownPlanA29033c({ oiLong: oi, oiShort: oi, rawLong: l0 + l1, rawShort: s0 + s1 }, [l0, l1], [s0, s1]);
    assert.ok(r.done, `oi ${oi} longs ${l0}/${l1} shorts ${s0}/${s1} must terminate`); n++;
  }
  assert.ok(n > 5000);
});

test("HISTORY a29033c devnet smoke manifest: programs == the pinned build, the three haircut wind-downs finished permissionlessly and paid out", () => {
  const dev = JSON.parse(fs.readFileSync(new URL("../../lean-devnet/a29033c/manifest-v2-devnet.json", import.meta.url), "utf8"));
  assert.equal(manifestAbi(dev), "v2"); assert.equal(dev.commit, "a29033c"); assert.equal(dev.cluster, "devnet"); assert.equal(dev.ammVault.layout, "1ec11db");
  // history: a29033c's percolator.so (op 15 still existed); the other four ELFs are still the pinned ones
  assert.deepEqual({ len: dev.programs.percolator.len, sha256: dev.programs.percolator.sha256 }, { len: 127_288, sha256: "0fc730ce249ab94cd04fa5ceb975ad483e1b418539c69569139f04adb9edd3e4" });
  for (const p of ["oracle_adapter", "reward_module", "insurance_module", "oracle_amm_matcher"] as const) assert.deepEqual({ len: dev.programs[p].len, sha256: dev.programs[p].sha256 }, V2_CODE[p]);
  assert.deepEqual(Object.keys(dev.smoke.wd), ["FCP", "FCS", "FCD"]);
  assert.deepEqual(dev.smoke.wd.FCP.emptied.steps, ["ForceClosePair(long0)"]); assert.equal(dev.smoke.wd.FCP.emptied.old1ec11db.stuck, true);
  assert.deepEqual(dev.smoke.wd.FCS.emptied.steps, ["ForceClosePair(long0)", "ForceClosePair(long1)"]);
  assert.deepEqual(dev.smoke.wd.FCD.emptied.steps, ["ClearDeadLeg(long1)", "ForceClosePair(long0)"]);
  for (const t of ["FCP", "FCS", "FCD"]) { const w = dev.smoke.wd[t];
    assert.equal(w.haircut.adlLong, "333333333"); assert.ok(w.resolved.sig && w.windDown.signer === dev.liquidator.owner && BigInt(w.windDown.oracleAgeSlots) < 400n);
    assert.equal(BigInt(w.withdrawn.deposits) - BigInt(w.withdrawn.out), BigInt(w.withdrawn.rewardPot) + BigInt(w.withdrawn.dust)); }
});

test("d5d3ee7 devnet smoke manifest: programs == the pinned build; FCP / FCS / FCD emptied by one Op 13 per open leg and paid out; the stale-oracle cross wind-down", () => {
  const dev = JSON.parse(fs.readFileSync(new URL("../../lean-devnet/d5d3ee7/manifest-v2-devnet.json", import.meta.url), "utf8"));
  assert.equal(manifestAbi(dev), "v2"); assert.equal(dev.commit, "d5d3ee7"); assert.equal(dev.cluster, "devnet"); assert.equal(dev.ammVault.layout, "1ec11db");
  for (const p of ["percolator", "oracle_adapter", "reward_module", "insurance_module", "oracle_amm_matcher"] as const) assert.deepEqual({ len: dev.programs[p].len, sha256: dev.programs[p].sha256 }, V2_CODE[p]);
  assert.deepEqual(Object.keys(dev.smoke.wd), ["FCP", "FCS", "FCD"]);
  // winner first / the production keeper (loser first) / the dust leg last on its side
  assert.deepEqual([dev.smoke.wd.FCP.emptied.by, dev.smoke.wd.FCP.emptied.steps], ["stranger", ["ClearDeadLeg(long0)", "ClearDeadLeg(short1)"]]);
  assert.deepEqual([dev.smoke.wd.FCS.emptied.by, dev.smoke.wd.FCS.emptied.steps], ["keeper", ["ClearDeadLeg(short1)", "ClearDeadLeg(long1)", "ClearDeadLeg(long0)"]]);
  assert.deepEqual([dev.smoke.wd.FCD.emptied.by, dev.smoke.wd.FCD.emptied.steps], ["stranger", ["ClearDeadLeg(long0)", "ClearDeadLeg(long1)", "ClearDeadLeg(short1)"]]);
  for (const t of ["FCP", "FCS", "FCD"]) { const w = dev.smoke.wd[t];
    assert.equal(w.haircut.adlLong, "333333333"); assert.ok(w.resolved.sig && w.windDown.signer === dev.liquidator.owner && BigInt(w.windDown.oracleAgeSlots) < 400n);
    assert.match(w.windDown.op15, /123 invalidInstruction/); assert.ok((w.windDown.op13WhileActive as string[]).every((x) => x.endsWith(" 118")));
    assert.equal(BigInt(w.withdrawn.deposits) - BigInt(w.withdrawn.out), BigInt(w.withdrawn.rewardPot) + BigInt(w.withdrawn.dust) + BigInt(w.haircut.liqFee)); }
  // the same $31.96 of $33.00 that a29033c paid on these pre-states
  assert.equal(dev.smoke.wd.FCP.paid.total, "31960000");
  // XW: the sender's order decided who took the bad debt; the keeper's order would have shared it
  const x = dev.smoke.xw.closed;
  assert.deepEqual(x.order, ["LA", "W1", "X", "W2"]); assert.equal(x.keeperOrder[0], "X");
  assert.ok(BigInt(x.writtenOff) > 0n && BigInt(x.actual.W1) > BigInt(x.actual.W2));
  assert.equal(BigInt(x.actual.W1) - BigInt(x.actual.W2), BigInt(x.writtenOff), "W2 took the whole written-off amount");
  const d = BigInt(x.keeperOrderWouldPay.W1) - BigInt(x.keeperOrderWouldPay.W2); assert.ok(d >= -1n && d <= 1n);
  assert.match(dev.smoke.xw.windDown.liquidate, /101 invalidStatus/); assert.match(dev.smoke.xw.windDown.op15, /123 invalidInstruction/);
});
