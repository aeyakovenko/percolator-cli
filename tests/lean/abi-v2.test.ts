/** Dual-ABI tests: the r4 (e3e534d) ABI is byte-identical to the pre-port client (fixtures/r4-golden.json, captured at
 *  6d1cfb4 before the port), and the v2 (ba9b7d8) layouts / builders / liquidation rules, checked against REAL v2 account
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
  marketState, simLiquidate, simSettleLeg, evaluateLeg, decideLiquidation, planTick, marginWithFloor, mode0NeedsShortfall, DEFAULT_LIQUIDATOR_POLICY,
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
  assert.deepEqual([v2.minMm, v2.rewardAccrued, v2.rewardRecipient, v2.fundingCfg, v2.premiumEwma], [296, 304, 312, 344, 352]);   // Layout.lean MktOff @ ba9b7d8
  assert.equal(v2.rewardBps, undefined, "rewardBps does not exist on v2 @ ba9b7d8"); assert.equal(r4.rewardBps, 352);
  assert.equal(LEAN_ABI.v2.commit, "ba9b7d8"); assert.equal(LEAN_ABI.r4.commit, "e3e534d");
  for (const f of ["magic", "status", "maxFrontBps", "marketId", "dex", "oracleAuth"]) assert.equal(v2[f], r4[f], f);
  // since 4fcb8ac: maxFrontBps u16 in bytes 6..7 (same place as r4), insFronted @360; no maxInsDrawBps. ba9b7d8: insuranceAuth (32 B) APPENDED @368 -> 400 B
  assert.deepEqual([v2.deficitMode, v2.maxFrontBps, v2.insFronted], [5, 6, 360]); assert.equal(r4.insFronted, 232);
  for (const f of ["maxInsDrawBps", "marketAdmin"]) assert.equal(v2[f], undefined, `${f} does not exist on v2 @ ba9b7d8`);
  assert.equal(LEAN_ABI.v2.mkt.premiumEwma + 8, 360); assert.equal(LEAN_ABI.v2.mkt.insFronted! + 8, 368); assert.equal(LEAN_ABI.v2.mkt.insuranceAuth, 368); assert.equal(LEAN_ABI.v2.mkt.insuranceAuth! + 32, LEAN_ABI.v2.sizes.market); assert.equal((MktOff as Record<string, number>).insuranceAuth, undefined); assert.equal(LEAN_ABI.v2.dex.totalRewards + 8, 128); assert.equal(LEAN_ABI.v2.adapter.ewmaMaxDevBps + 8, 312);
  assert.equal(LEAN_ABI.v2.amm.slotsBase + 8 * LEAN_ABI.v2.amm.slotStride, 1712);
  // Dex: -32 after allowFreeze (admin removed), feeVault / createFee / totalSurplus gone
  assert.equal(LEAN_ABI.v2.dex.quoteMint, DexOff.quoteMint - 32); assert.equal(LEAN_ABI.v2.dex.vaultPda, DexOff.vaultPda - 32);
  assert.deepEqual(LEAN_ABI.v2.caps, { fronting: true, frontLoss: "atResolve", insuranceLp: "authWithdraw", surplusBucket: false, mode0NeedsShortfall: true, minMmRequired: true, fundingBudget: "fullFee", feeRouting: "allToReward", deadOpError: 123 });
  assert.deepEqual(LEAN_ABI.r4.caps, { fronting: true, frontLoss: "atBankruptcy", insuranceLp: "coreShares", surplusBucket: true, mode0NeedsShortfall: false, minMmRequired: false, fundingBudget: "nonRewardShare", feeRouting: "rewardBps", deadOpError: 102 });
  assert.deepEqual(LEAN_ABI.v2.removedOps, { core: [1, 3, 20], adapter: [2, 3, 4], oracleAmm: [1, 3] });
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
  const dev = JSON.parse(fs.readFileSync(new URL("../../lean-devnet/ba9b7d8/manifest-v2-devnet.json", import.meta.url), "utf8"));
  assert.equal(manifestAbi(dev), "v2"); assert.equal(dev.cluster, "devnet"); assert.equal(dev.ammVault.layout, "ba9b7d8");
  assert.ok(dev.liquidator.portfolios.long && dev.liquidator.portfolios.short && dev.liquidator.portfolios.long !== dev.liquidator.portfolios.short);
});

// ------------------------------------------------------------------ real v2 bytes
const fx = JSON.parse(fs.readFileSync(new URL("v2-devnet.json", FIX), "utf8"));
const B = (k: string) => Buffer.from(fx.accounts[k], "hex");

test("v2 parsers on real devnet account bytes (ba9b7d8): every field checked against independently known facts", () => {
  const k = fx.known;
  assert.deepEqual(["dex", "market", "adapterCfg", "oracleAmmCtx", "portfolio"].map((n) => accountKind(B(n))), ["dex", "market", "adapterCfg", "oracleAmmCtx", "portfolio"]);
  const d = parseDex(B("dex"));
  assert.equal(d.abi, "v2"); assert.equal(d.version, 2); assert.equal(d.decimals, 6); assert.equal(d.allowFreeze, 0);
  assert.equal(d.quoteMint.toBase58(), k.quoteMint); assert.equal(d.vault.toBase58(), k.vault);
  assert.equal(d.vault.toBase58(), deriveDexVault(new PublicKey(k.percolator), new PublicKey(k.dex))[0].toBase58());
  assert.equal(d.nextMarketId, 3n);                                   // two markets created
  assert.equal(d.vaultBalance, BigInt(k.splVaultBalance));           // == the SPL token account balance read in the same run
  assert.equal(k.feeToInsurance, "0"); assert.ok(BigInt(k.feeToReward) > 0n);   // ba9b7d8: 100% of the trade fee went to the reward pot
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
  // ba9b7d8: no core LP shares (reserved zero); the insurance belongs to the birth-frozen insuranceAuth @368
  assert.equal(m.totalInsShares, 0n); assert.equal(m.insuranceAuth!.toBase58(), k.insuranceAuth); assert.equal(B("market").length, 400);
  assert.equal(new PublicKey(B("market").subarray(368, 400)).toBase58(), k.insuranceAuth);
  assert.deepEqual([m.oiLong, m.oiShort, m.rawBasisLong, m.rawBasisShort], [200n, 200n, 200n, 200n].map(() => BigInt(k.takerQty)));
  assert.deepEqual([m.adlLong, m.adlShort], [ADL_ONE, ADL_ONE]); assert.equal(m.activeLegs, 2n);
  assert.ok(m.markPrice > 30_000n * E6 && m.markPrice < 80_000n * E6 && m.lastOracleSlot > 529_000_000n && m.windDownSlot === 0n);
  assert.ok(m.kLong !== 0n && m.kShort !== 0n && m.resolvedNum === 0n);
  // ba9b7d8 fronting fields: the runbook's cap, nothing fronted on this market; fields the v2 layout does not have
  assert.equal(m.maxFrontBps, BigInt(k.maxFrontBps)); assert.equal(m.maxFrontBps, 10_000n); assert.ok(m.insFronted < E6);
  assert.equal(m.marketAdmin, null); assert.equal(m.maxInsDrawBps, 0n); assert.equal(m.warmupSlots, m.lastRampSlot);
  // a second REAL market captured with an UNPAID front (operator-oracle smoke market right after the bankrupt loser's liquidation)
  const mf = parseMarket(B("marketFronted")), kf = k.fronted;
  assert.equal(B("marketFronted").length, 400); assert.equal(mf.insuranceAuth!.toBase58(), kf.insuranceAuth); assert.equal(mf.totalInsShares, 0n); assert.equal(mf.abi, "v2"); assert.equal(mf.maxFrontBps, 10_000n); assert.equal(mf.deficitMode, 1);
  assert.equal(mf.insFronted, BigInt(kf.insFronted)); assert.ok(mf.insFronted > 0n); assert.equal(mf.insurance, BigInt(kf.insurance));
  assert.ok(mf.insurance > 0n);   // what the bankrupt loser could still repay; the rest of the $20 had been withdrawn by insuranceAuth WHILE fronted
  assert.equal(mf.fundingCfg, 0n); assert.equal(mf.maxStaleness, 400n); assert.equal(mf.oiLong, 0n); assert.equal(mf.oiShort, 0n);

  const a = parseAdapterConfig(B("adapterCfg"));
  assert.equal(a.abi, "v2"); assert.equal(a.feedType, 1); assert.equal(a.percolator.toBase58(), k.percolator); assert.equal(a.market.toBase58(), k.market);
  assert.equal(a.feed.toBase58(), k.pythFeed); assert.equal(a.feedId.toString("hex"), k.pythFeedId); assert.deepEqual([a.maxFeedAge, a.maxConfBps, a.fundingBpsPerStep], [60n, 50n, 0n]);
  assert.equal(a.feedOwner.toBase58(), "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");   /* the Pyth receiver owns the price-feed account (== r4 manifest pythOracle.receiver) */ assert.ok(a.admin.equals(PublicKey.default)); assert.equal(a.lastEwmaSlot, 0n); assert.equal(a.hasQuote, false);

  const c = parseOracleAmmCtx(B("oracleAmmCtx"));
  assert.equal(c.layout, "ba9b7d8"); assert.equal(c.abi, "v2"); assert.equal(c.owner, null); assert.equal(c.percolatorProgram!.toBase58(), k.percolator); assert.equal(c.paused, false);
  assert.deepEqual([c.baseSpreadBps, c.reduceSpreadBps, c.maxSkewBps, c.impactBps, c.confMultBps, c.maxUtilBps, c.crossBetaBps, c.toxicFlowMaxBps, c.basisSurchargeBps, c.quadImpactBps, c.volMultBps, c.ewmaDecaySlots],
    [5n, 5n, 1n, 5n, 10000n, 20000n, 1n, 20n, 10000n, 20n, 5000n, 150n]);                                     // == the r4 mainnet ctx WhYr5qxz
  assert.deepEqual(c.allowedMarkets, k.marketIds.map(BigInt));
  assert.deepEqual(c.slots.map((s) => [s.feedType, s.corrGroup, s.maxInvQty, s.maxFillQty, s.maxFeedAge, s.maxConfBps, s.tradeFeeBps]), [[1, 1, 13_700n, 2_000n, 60n, 50n, 2n], [1, 1, 492_000n, 50_000n, 60n, 50n, 2n]]);
  assert.equal(c.slots[0].feedAccount.toBase58(), k.pythFeed); assert.equal(c.slots[0].feedId.toString("hex"), k.pythFeedId);
  assert.equal(c.slots[0].lastAmmInv, 0n); assert.equal(c.slots[0].lastAmmSide, SIDE.FLAT);   // LP inventory as the QUOTE saw it (flat before this first fill)
  { const df = c.slots[0].lastFeedPrice > m.markPrice ? c.slots[0].lastFeedPrice - m.markPrice : m.markPrice - c.slots[0].lastFeedPrice; assert.ok(df * 100n < m.markPrice); }   // the market was cranked again after the fill (the capture follows a second trade)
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

test("v2 OracleAmm ctx quotes with the ba9b7d8 revision whatever q.rev says, and exactly like 217e27a on the same parameters", () => {
  const c = parseOracleAmmCtx(B("oracleAmmCtx")), m = parseMarket(B("market"));
  const lp = { capital: 20_000_000n, totalLockedMm: 0n, legs: [] as never[] };
  const q = { mode: TRADE_MODE.NETTED, takerIsLong: true, marketId: 1n, maxQty: 300n, markPrice: m.markPrice, maxMoveBps: m.maxMoveBps, feed: { price: m.markPrice, conf: m.markPrice / 10_000n }, slot: c.slots[0].lastQuoteSlot + 5n };
  const v2 = oracleAmmQuote(c, lp, q), v2b = oracleAmmQuote(c, lp, { ...q, rev: "b8208ca" });
  const r4 = oracleAmmQuote({ ...c, layout: "b8208ca", abi: "r4" }, lp, { ...q, rev: "217e27a" });
  assert.deepEqual(v2, r4); assert.deepEqual(v2b, v2);
  assert.ok(v2.execPrice > m.markPrice && v2.fillQty === 300n && v2.parts.fee === 2n);
  assert.ok(oracleAmmRevIsE3("ba9b7d8"));
  assert.deepEqual(ORACLE_AMM_CODE["ba9b7d8"], V2_CODE.oracle_amm_matcher);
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

test("createMarketV2 (ba9b7d8): 5 accounts, u64s from offset 1 in the v2 field order; 81 / 113 / 121 / 123 byte forms, no rewardBps", () => {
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
  // ba9b7d8: maxFrontBps u16 @121 -> 123 B, emitted only when > 0; the recipient / fundingCfg slots are then present (zero when unset)
  const i123 = createMarketV2(P, { ...a, params: { ...MP, fundingCfg: f1440, maxFrontBps: 10_000n } });
  assert.equal(i123.data.length, 123); assert.equal(i123.data.readUInt16LE(121), 10_000); assert.ok(i123.data.subarray(0, 121).equals(i121.data));
  const i123nf = createMarketV2(P, { ...a, params: { ...MP, maxFrontBps: 2500n } });
  assert.equal(i123nf.data.length, 123); assert.equal(u(i123nf.data, 113), 0n); assert.equal(i123nf.data.readUInt16LE(121), 2500); assert.ok(i123nf.data.subarray(0, 113).equals(i113.data));
  const i123free = createMarketV2(P, { ...a, params: { ...FREE, maxFrontBps: 1n } });
  assert.equal(i123free.data.length, 123); assert.ok(i123free.data.subarray(81, 121).equals(Buffer.alloc(40))); assert.ok(i123free.data.subarray(0, 81).equals(i81.data));
  // maxFrontBps 0 / omitted: byte-identical to the pre-fronting forms
  assert.ok(createMarketV2(P, { ...a, params: { ...MP, fundingCfg: f1440, maxFrontBps: 0n } }).data.equals(i121.data));
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, maxFrontBps: 10_001n } }), /maxFrontBps must be in 0\.\.10000/);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, maxInsDrawBps: 2500n } as MarketParamsV2 }), /maxInsDrawBps does not exist on v2 @ ba9b7d8/);
  // == the bytes the devnet market was created with: the parsed market carries exactly these values
  const m = parseMarket(B("market"));
  assert.equal(m.fundingCfg, f1440); assert.equal(m.minMm, MP.minMm); assert.equal(m.tradeFeeBps, MP.tradeFeeBps); assert.equal(m.maxFrontBps, 10_000n);
  // the 74d0e1b parameter is refused loudly instead of being dropped silently
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, rewardBps: 5000n } as MarketParamsV2 }), /rewardBps does not exist on v2 @ ba9b7d8/);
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
  // funding budget at ba9b7d8 (checkFundingCfg): the WHOLE trade fee, tradeFeeBps x 72000 (maxMove 100, maxFund 100 here)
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

test("removed ops are refused per ABI (v2: core 1 / 3 / 20, adapter 2-4, OracleAmm 1 / 3 fail 123)", () => {
  for (const op of [1, 3, 20]) { assert.throws(() => assertOpOnAbi("v2", "core", op), /does not exist on the v2 ABI \(ba9b7d8\): it fails 123/); assert.doesNotThrow(() => assertOpOnAbi("r4", "core", op)); }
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
  assert.deepEqual((await discoverOracleAmmCtxs(conn, prog, { layout: "ba9b7d8" })).map((r) => r.data.layout), ["ba9b7d8"]);
  assert.throws(() => discoverOracleAmmCtxs(conn, prog, { layout: "ba9b7d8", owner: K(1) }), /no owner field/);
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

test("v2 fronting (unchanged at ba9b7d8): winner side == r4 (data-driven); loser side differs — no write-off at bankruptcy, no ramp stamp on a repay (caps.frontLoss)", () => {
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
  // v2 @ ba9b7d8 (writeOffShortfall :594-598, creditMarketFromLoser :494-505): nothing written off, the whole $2 is the ADL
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

test("bounty monitor on v2 (ba9b7d8) markets: an outstanding front is shown next to the (lower) insurance and is part of the change key", () => {
  const prog = K(60), acc = (n: string) => ({ owner: prog, data: B(n) });
  const s = decodeBountySnapshot(prog, [{ symbol: "BTC", marketSize: 400, insuranceAuth: new PublicKey(fx.known.insuranceAuth) }, { symbol: "FRT", marketSize: 400 }], [], [acc("market"), acc("marketFronted")]);
  const kf = fx.known.fronted;
  assert.deepEqual(s.problems, []);
  const mb = parseMarket(B("market")), usd = (n: bigint) => (Number(n) / 1e6).toString();
  assert.deepEqual([s.markets[0].insFronted, s.markets[1].insFronted, s.markets[1].insurance], [mb.insFronted, BigInt(kf.insFronted), BigInt(kf.insurance)]);
  assert.equal(s.markets[0].insuranceAuth!.toBase58(), fx.known.insuranceAuth); assert.equal(s.markets[1].insuranceAuth!.toBase58(), kf.insuranceAuth);
  assert.ok(s.line.startsWith(`BTC ins=$${usd(mb.insurance)}${mb.insFronted > 0n ? ` fronted=$${usd(mb.insFronted)}` : ""} status=Active `), s.line);
  assert.ok(s.line.includes(`FRT ins=$${usd(BigInt(kf.insurance))} fronted=$${usd(BigInt(kf.insFronted))} status=Active `), s.line);
  assert.ok(s.key.includes(`+f${BigInt(kf.insFronted) / 10_000n}/`));
  // ba9b7d8: the manifest's insuranceAuth is compared with the on-chain one — a different key owning the insurance is an ALERT
  const bad = decodeBountySnapshot(prog, [{ symbol: "BTC", marketSize: 400, insuranceAuth: K(9) }, { symbol: "FRT", marketSize: 400, insuranceAuth: null }], [], [acc("market"), acc("marketFronted")]);
  assert.equal(bad.problems.length, 2); assert.match(bad.line, /ALERT=BTC market: insuranceAuth .* != expected .*; FRT market: insuranceAuth .* != expected ZERO/);
  assert.notEqual(bad.key, s.key);
});
