/** Dual-ABI tests: the r4 (e3e534d) ABI is byte-identical to the pre-port client (fixtures/r4-golden.json, captured at
 *  6d1cfb4 before the port), and the v2 (74d0e1b) layouts / builders / liquidation rules, checked against REAL v2 account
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
    assert.ok(added.every((f) => f === "abi" || f === "deficitMode"), `${k}: unexpected new fields ${added}`);
    if ("abi" in got.parsed[k]) assert.equal(got.parsed[k].abi, "r4");
  }
});

// ------------------------------------------------------------------ registry
test("layout registry: sizes are disjoint, r4 entry IS the legacy tables, v2 offsets are the r4 ones shifted as upstream documents", () => {
  assert.deepEqual(LEAN_ABIS, ["r4", "v2"]);
  assert.deepEqual(LEAN_ABI.r4.sizes, { dex: DEX_SIZE, market: MARKET_SIZE, adapterCfg: ADAPTER_CFG_SIZE, oracleAmmCtx: ORACLE_AMM_CTX_SIZE });
  assert.deepEqual(LEAN_ABI.v2.sizes, { dex: 128, market: 368, adapterCfg: 312, oracleAmmCtx: 1712 });
  assert.equal(LEAN_ABI.r4.dex, DexOff); assert.equal(LEAN_ABI.r4.adapter, AdapterOff); assert.equal(LEAN_ABI.r4.amm, AmmOff);
  for (const kind of ["dex", "market", "adapterCfg", "oracleAmmCtx"] as const) {
    assert.equal(abiOfSize(kind, LEAN_ABI.r4.sizes[kind]), "r4"); assert.equal(abiOfSize(kind, LEAN_ABI.v2.sizes[kind]), "v2"); assert.equal(abiOfSize(kind, 400), null);
    assert.throws(() => abiSpecForSize(kind, 7), /bad size/);
  }
  // Market: -32 from markPrice to maxMoveBps (marketAdmin removed), -40 for maxOi..insurance (maxInsDrawBps removed), -48 from totalPosPnl on (insFronted removed)
  const r4 = MktOff as Record<string, number>, v2 = LEAN_ABI.v2.mkt as unknown as Record<string, number | undefined>;
  for (const f of ["markPrice", "lastOracleSlot", "windDownSlot", "exitWindow", "maxStaleness", "lastRampSlot", "imBps", "mmBps", "liqFeeBps", "tradeFeeBps", "maxMoveBps"]) assert.equal(v2[f], r4[f] - 32, f);
  for (const f of ["maxOi", "realizedPool", "insurance"]) assert.equal(v2[f], r4[f] - 40, f);
  for (const f of ["totalPosPnl", "totalInsShares", "oiLong", "oiShort", "rawBasisLong", "rawBasisShort", "adlLong", "adlShort", "kLong", "kShort", "resolvedNum", "resolvedDen", "activeLegs", "minMm", "rewardBps", "rewardAccrued", "rewardRecipient", "fundingCfg", "premiumEwma"]) assert.equal(v2[f], r4[f] - 48, f);
  for (const f of ["magic", "status", "marketId", "dex", "oracleAuth"]) assert.equal(v2[f], r4[f], f);
  for (const f of ["maxFrontBps", "maxInsDrawBps", "insFronted", "marketAdmin"]) assert.equal(v2[f], undefined, `${f} does not exist on v2 @ 74d0e1b`);
  assert.equal(LEAN_ABI.v2.mkt.premiumEwma + 8, 368); assert.equal(LEAN_ABI.v2.dex.totalRewards + 8, 128); assert.equal(LEAN_ABI.v2.adapter.ewmaMaxDevBps + 8, 312);
  assert.equal(LEAN_ABI.v2.amm.slotsBase + 8 * LEAN_ABI.v2.amm.slotStride, 1712);
  // Dex: -32 after allowFreeze (admin removed), feeVault / createFee / totalSurplus gone
  assert.equal(LEAN_ABI.v2.dex.quoteMint, DexOff.quoteMint - 32); assert.equal(LEAN_ABI.v2.dex.vaultPda, DexOff.vaultPda - 32);
  assert.deepEqual(LEAN_ABI.v2.caps, { fronting: false, surplusBucket: false, mode0NeedsShortfall: true, minMmRequired: true, fundingBudget: "rewardShare", deadOpError: 123 });
  assert.deepEqual(LEAN_ABI.r4.caps, { fronting: true, surplusBucket: true, mode0NeedsShortfall: false, minMmRequired: false, fundingBudget: "nonRewardShare", deadOpError: 102 });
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
  const dev = JSON.parse(fs.readFileSync(new URL("../../lean-devnet/v2-74d0e1b/manifest-v2-devnet.json", import.meta.url), "utf8"));
  assert.equal(manifestAbi(dev), "v2"); assert.equal(dev.cluster, "devnet"); assert.equal(dev.ammVault.layout, "74d0e1b");
  assert.ok(dev.liquidator.portfolios.long && dev.liquidator.portfolios.short && dev.liquidator.portfolios.long !== dev.liquidator.portfolios.short);
});

// ------------------------------------------------------------------ real v2 bytes
const fx = JSON.parse(fs.readFileSync(new URL("v2-devnet.json", FIX), "utf8"));
const B = (k: string) => Buffer.from(fx.accounts[k], "hex");

test("v2 parsers on real devnet account bytes (74d0e1b): every field checked against independently known facts", () => {
  const k = fx.known;
  assert.deepEqual(["dex", "market", "adapterCfg", "oracleAmmCtx", "portfolio"].map((n) => accountKind(B(n))), ["dex", "market", "adapterCfg", "oracleAmmCtx", "portfolio"]);
  const d = parseDex(B("dex"));
  assert.equal(d.abi, "v2"); assert.equal(d.version, 2); assert.equal(d.decimals, 6); assert.equal(d.allowFreeze, 0);
  assert.equal(d.quoteMint.toBase58(), k.quoteMint); assert.equal(d.vault.toBase58(), k.vault);
  assert.equal(d.vault.toBase58(), deriveDexVault(new PublicKey(k.percolator), new PublicKey(k.dex))[0].toBase58());
  assert.equal(d.nextMarketId, 3n);                                   // two markets created
  assert.equal(d.vaultBalance, BigInt(k.splVaultBalance));           // == the SPL token account balance read in the same run
  assert.equal(d.totalInsurance, 2n * BigInt(k.insuranceDeposited) + BigInt(k.feeToInsurance)); assert.equal(d.totalRewards, BigInt(k.feeToReward));
  assert.equal(d.totalCapital + d.totalInsurance + d.totalResidual + d.totalRewards, d.vaultBalance);   // V = C + I + R + F
  assert.equal(d.totalSurplus, 0n); assert.equal(d.createFee, 0n); assert.ok(d.admin.equals(PublicKey.default) && d.feeVault.equals(PublicKey.default));

  const m = parseMarket(B("market"));
  assert.equal(m.abi, "v2"); assert.equal(m.statusName, "Active"); assert.equal(m.deficitMode, 0); assert.equal(m.marketId, BigInt(k.marketId));
  assert.equal(m.dex.toBase58(), k.dex); assert.equal(m.oracleAuth.toBase58(), k.oracleAuth); assert.equal(m.rewardRecipient.toBase58(), k.rewAuth);
  assert.deepEqual([m.imBps, m.mmBps, m.liqFeeBps, m.tradeFeeBps, m.maxMoveBps, m.maxOi, m.exitWindow, m.maxStaleness], [1000n, 600n, 50n, 2n, 100n, 1_000_000n * E6, 10n, 9000n]);
  assert.equal(m.minMm, BigInt(k.minMm)); assert.equal(m.rewardBps, BigInt(k.rewardBps)); assert.equal(m.fundingCfg, BigInt(k.fundingCfg));
  assert.deepEqual(m.funding, { baseIntE6: 100, deadbandE6: 500, maxFund8hBps: 100, decaySlots: 720 });
  assert.equal(m.insurance, BigInt(k.insuranceDeposited) + BigInt(k.feeToInsurance)); assert.equal(m.rewardAccrued, BigInt(k.feeToReward)); assert.equal(m.totalInsShares, BigInt(k.insuranceDeposited));
  assert.deepEqual([m.oiLong, m.oiShort, m.rawBasisLong, m.rawBasisShort], [200n, 200n, 200n, 200n].map(() => BigInt(k.takerQty)));
  assert.deepEqual([m.adlLong, m.adlShort], [ADL_ONE, ADL_ONE]); assert.equal(m.activeLegs, 2n);
  assert.ok(m.markPrice > 30_000n * E6 && m.markPrice < 80_000n * E6 && m.lastOracleSlot > 529_000_000n && m.windDownSlot === 0n);
  assert.ok(m.kLong !== 0n && m.kShort !== 0n && m.resolvedNum === 0n);
  // fields the v2 layout does not have
  assert.equal(m.marketAdmin, null); assert.equal(m.maxFrontBps, 0n); assert.equal(m.maxInsDrawBps, 0n); assert.equal(m.insFronted, 0n); assert.equal(m.warmupSlots, m.lastRampSlot);

  const a = parseAdapterConfig(B("adapterCfg"));
  assert.equal(a.abi, "v2"); assert.equal(a.feedType, 1); assert.equal(a.percolator.toBase58(), k.percolator); assert.equal(a.market.toBase58(), k.market);
  assert.equal(a.feed.toBase58(), k.pythFeed); assert.equal(a.feedId.toString("hex"), k.pythFeedId); assert.deepEqual([a.maxFeedAge, a.maxConfBps, a.fundingBpsPerStep], [60n, 50n, 0n]);
  assert.equal(a.feedOwner.toBase58(), "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");   /* the Pyth receiver owns the price-feed account (== r4 manifest pythOracle.receiver) */ assert.ok(a.admin.equals(PublicKey.default)); assert.equal(a.lastEwmaSlot, 0n); assert.equal(a.hasQuote, false);

  const c = parseOracleAmmCtx(B("oracleAmmCtx"));
  assert.equal(c.layout, "74d0e1b"); assert.equal(c.abi, "v2"); assert.equal(c.owner, null); assert.equal(c.percolatorProgram!.toBase58(), k.percolator); assert.equal(c.paused, false);
  assert.deepEqual([c.baseSpreadBps, c.reduceSpreadBps, c.maxSkewBps, c.impactBps, c.confMultBps, c.maxUtilBps, c.crossBetaBps, c.toxicFlowMaxBps, c.basisSurchargeBps, c.quadImpactBps, c.volMultBps, c.ewmaDecaySlots],
    [5n, 5n, 1n, 5n, 10000n, 20000n, 1n, 20n, 10000n, 20n, 5000n, 150n]);                                     // == the r4 mainnet ctx WhYr5qxz
  assert.deepEqual(c.allowedMarkets, k.marketIds.map(BigInt));
  assert.deepEqual(c.slots.map((s) => [s.feedType, s.corrGroup, s.maxInvQty, s.maxFillQty, s.maxFeedAge, s.maxConfBps, s.tradeFeeBps]), [[1, 1, 13_700n, 2_000n, 60n, 50n, 2n], [1, 1, 492_000n, 50_000n, 60n, 50n, 2n]]);
  assert.equal(c.slots[0].feedAccount.toBase58(), k.pythFeed); assert.equal(c.slots[0].feedId.toString("hex"), k.pythFeedId);
  assert.equal(c.slots[0].lastAmmInv, 0n); assert.equal(c.slots[0].lastAmmSide, SIDE.FLAT);   // LP inventory as the QUOTE saw it (flat before this first fill)
  assert.equal(c.slots[0].lastFeedPrice, m.markPrice);
  assert.equal(c.lastQuote.fillQty, BigInt(k.takerQty)); assert.ok(c.lastQuote.execPrice > m.markPrice * 999n / 1000n);

  const p = parsePortfolio(B("portfolio"));
  assert.equal(p.dex.toBase58(), k.dex); assert.equal(p.legs.length, 1); assert.equal(p.legs[0].sideName, "long"); assert.equal(p.legs[0].rawBasis, BigInt(k.takerQty)); assert.equal(p.legs[0].market.toBase58(), k.market);
  assert.equal(p.legs[0].lockedMm, BigInt(k.minMm));   // a $8.9 position: MM = max(6%, minMm) = minMm
});

test("conservation: v2 is V = C + I + R + F (no S), r4 keeps V = C + I + R + S + F; a mixed-ABI market set is refused", () => {
  const d = parseDex(B("dex")), m = parseMarket(B("market"));
  const eth = { ...m, marketId: 2n, insurance: 20_000_000n, rewardAccrued: 0n, realizedPool: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n };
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

test("v2 OracleAmm ctx quotes with the 74d0e1b revision whatever q.rev says, and exactly like 217e27a on the same parameters", () => {
  const c = parseOracleAmmCtx(B("oracleAmmCtx")), m = parseMarket(B("market"));
  const lp = { capital: 20_000_000n, totalLockedMm: 0n, legs: [] as never[] };
  const q = { mode: TRADE_MODE.NETTED, takerIsLong: true, marketId: 1n, maxQty: 300n, markPrice: m.markPrice, maxMoveBps: m.maxMoveBps, feed: { price: m.markPrice, conf: m.markPrice / 10_000n }, slot: c.slots[0].lastQuoteSlot + 5n };
  const v2 = oracleAmmQuote(c, lp, q), v2b = oracleAmmQuote(c, lp, { ...q, rev: "b8208ca" });
  const r4 = oracleAmmQuote({ ...c, layout: "b8208ca", abi: "r4" }, lp, { ...q, rev: "217e27a" });
  assert.deepEqual(v2, r4); assert.deepEqual(v2b, v2);
  assert.ok(v2.execPrice > m.markPrice && v2.fillQty === 300n && v2.parts.fee === 2n);
  assert.ok(oracleAmmRevIsE3("74d0e1b"));
  assert.deepEqual(ORACLE_AMM_CODE["74d0e1b"], V2_CODE.oracle_amm_matcher);
});

// ------------------------------------------------------------------ builders
const MP: MarketParamsV2 = { initPrice: 60_000n * E6, imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n, maxOi: 1_000_000n * E6, exitWindow: 10n, maxStaleness: 9000n, minMm: 1_000_000n };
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

test("createMarketV2: 5 accounts, u64s from offset 1 in the v2 field order; 81 / 121 / 129 byte forms", () => {
  const a = { dex: K(2), market: K(7), mint: K(3), oracleAuth: K(8), creator: K(5) };
  const i81 = createMarketV2(P, { ...a, params: MP });
  assert.equal(i81.data.length, 81); assert.equal(i81.data[0], IX.CreateMarket);
  const u = (d: Buffer, o: number) => d.readBigUInt64LE(o);
  assert.deepEqual([1, 9, 17, 25, 33, 41, 49, 57, 65, 73].map((o) => u(i81.data, o)), [MP.initPrice, MP.imBps, MP.mmBps, MP.liqFeeBps, MP.tradeFeeBps, MP.maxMoveBps, MP.maxOi, MP.exitWindow, MP.maxStaleness, MP.minMm]);
  assert.deepEqual(i81.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), [[K(2).toBase58(), false, true], [K(7).toBase58(), false, true], [K(3).toBase58(), false, false], [K(8).toBase58(), false, false], [K(5).toBase58(), true, false]]);
  const i121 = createMarketV2(P, { ...a, params: { ...MP, rewardBps: 5000n, rewardRecipient: K(10) } });
  assert.equal(i121.data.length, 121); assert.equal(u(i121.data, 81), 5000n); assert.ok(i121.data.subarray(89, 121).equals(K(10).toBuffer())); assert.ok(i121.data.subarray(0, 81).equals(i81.data));
  const f720 = packFundingCfg({ baseIntE6: 100, deadbandE6: 500, maxFund8hBps: 100, decaySlots: 720 });
  const i129 = createMarketV2(P, { ...a, params: { ...MP, rewardBps: 5000n, rewardRecipient: K(10), fundingCfg: f720 } });
  assert.equal(i129.data.length, 129); assert.equal(u(i129.data, 121), f720); assert.ok(i129.data.subarray(0, 121).equals(i121.data));
  // == the bytes the devnet market was created with: the parsed market carries exactly these values
  const m = parseMarket(B("market"));
  assert.equal(m.fundingCfg, f720); assert.equal(m.rewardBps, 5000n); assert.equal(m.minMm, MP.minMm);
});

test("createMarketV2 guards = the program's 103 checks: minMm > 0, reward recipient, margin ladder, v2 funding budget", () => {
  const a = { dex: K(2), market: K(7), mint: K(3), oracleAuth: K(8), creator: K(5) };
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, minMm: 0n } }), /minMm must be > 0/);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, rewardBps: 5000n } }), /rewardRecipient/);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, rewardBps: 10_001n, rewardRecipient: K(10) } }), /rewardBps > 10000/);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, mmBps: 560n } }), /5-slot move \+ liquidation fee/);   // 512 + 53 > 560
  assert.equal(marketParamsV2Problem({ ...MP, mmBps: 565n }), null);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, imBps: 650n } }), /mmBps \+ maxMoveBps > imBps/);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, exitWindow: 9n } }), /exitWindow/);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, maxStaleness: 9001n } }), /maxStaleness/);
  assert.throws(() => createMarketV2(P, { ...a, market: K(2), params: MP }), /distinct|same|alias/i);
  // funding budget table of the assessment (tradeFee 2, maxMove 100)
  const f = (decaySlots: number) => packFundingCfg({ baseIntE6: 100, deadbandE6: 500, maxFund8hBps: 100, decaySlots });
  const prob = (rewardBps: bigint, cfg: bigint) => marketParamsV2Problem({ ...MP, rewardBps, rewardRecipient: rewardBps > 0n ? K(10) : undefined, fundingCfg: cfg });
  assert.equal(prob(10_000n, f(1440)), null);                       // irrec 2, budget 144000 = 100 x 1440: the live r4 combination is accepted on v2
  assert.match(prob(10_000n, f(1441))!, /> budget 144000/);
  assert.match(prob(5_000n, f(1440))!, /> budget 72000/);           // irrec 1, budget 72000: rejected
  assert.equal(prob(5_000n, f(720)), null);
  assert.match(prob(0n, f(720))!, /irrecoverable fee .* is 0/);     // no reward share -> no budget
  assert.match(prob(4_999n, f(1))!, /is 0/);                        // floor(2 * 4999 / 1e4) = 0
  assert.equal(prob(0n, 0n), null);                                 // funding off: no guard
  assert.equal(v2FundingCfgProblem({ fundingCfg: f(720), tradeFeeBps: 2n, maxMoveBps: 100n, rewardBps: 5000n }), null);
  // r4 (e3e534d) budgets the NON-reward slice: the opposite of v2
  assert.equal(fundingCfgProblem("r4", { fundingCfg: f(1440), tradeFeeBps: 2n, maxMoveBps: 100n, rewardBps: 0n }), null);            // irrec 2
  assert.match(fundingCfgProblem("r4", { fundingCfg: f(1440), tradeFeeBps: 2n, maxMoveBps: 100n, rewardBps: 10_000n })!, /is 0/);   // the live r4 markets' own combination (grandfathered) is rejected by e3e534d
  assert.match(fundingCfgProblem("r4", { fundingCfg: f(1440), tradeFeeBps: 2n, maxMoveBps: 100n, rewardBps: 5_000n })!, /> budget 72000/);
  assert.equal(fundingCfgProblem("r4", { fundingCfg: f(720), tradeFeeBps: 2n, maxMoveBps: 100n, rewardBps: 5_000n }), null);         // the r5 devnet mirror's choice
});

test("removed ops are refused per ABI (v2: core 1 / 3 / 20, adapter 2-4, OracleAmm 1 / 3 fail 123)", () => {
  for (const op of [1, 3, 20]) { assert.throws(() => assertOpOnAbi("v2", "core", op), /does not exist on the v2 ABI \(74d0e1b\): it fails 123/); assert.doesNotThrow(() => assertOpOnAbi("r4", "core", op)); }
  for (const op of [2, 3, 4]) assert.throws(() => assertOpOnAbi("v2", "adapter", op));
  for (const op of [1, 3]) assert.throws(() => assertOpOnAbi("v2", "oracleAmm", op));
  for (const op of [0, 2, 4, 12, 19, 21, 22, 23]) assert.doesNotThrow(() => assertOpOnAbi("v2", "core", op));
  assert.doesNotThrow(() => assertOpOnAbi("v2", "adapter", 1)); assert.doesNotThrow(() => assertOpOnAbi("v2", "oracleAmm", 2));
});

// ------------------------------------------------------------------ discover
test("discover with abi v2: the scan uses the v2 account size and the v2 memcmp offsets (and only finds v2 accounts)", async () => {
  const prog = K(40), dexA = Keypair.generate().publicKey;
  const mk = (size: number, dexOff: number) => { const b = Buffer.alloc(size); b.writeUInt32LE(MAGIC.MARKET, 0); dexA.toBuffer().copy(b, dexOff); return b; };
  const store = [{ pubkey: K(41), data: B("market") }, { pubkey: K(42), data: mk(368, 16) }, { pubkey: K(43), data: mk(416, 16) }, { pubkey: K(44), data: B("dex") }, { pubkey: K(45), data: B("adapterCfg") }, { pubkey: K(46), data: B("oracleAmmCtx") }];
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
  assert.deepEqual(calls[1].filter((f) => "dataSize" in f), [{ dataSize: 368 }]);
  assert.ok(calls[1].some((f) => "memcmp" in f && f.memcmp.offset === 16 && f.memcmp.bytes === fx.known.dex));
  assert.deepEqual((await discoverMarkets(conn, prog)).map((r) => r.address.toBase58()), [K(43).toBase58()]);          // default r4: 416 B only
  assert.deepEqual((await discoverDexes(conn, prog, { abi: "v2" })).map((r) => r.address.toBase58()), [K(44).toBase58()]);
  assert.deepEqual((await discoverDexes(conn, prog)).length, 0);
  const adp = await discoverAdapterCfgs(conn, prog, { abi: "v2", market: new PublicKey(fx.known.market) });
  assert.deepEqual(adp.map((r) => r.address.toBase58()), [K(45).toBase58()]);
  assert.ok(calls.at(-1)!.some((f) => "memcmp" in f && f.memcmp.offset === 40));                                         // v2 AdpOff.market
  assert.throws(() => discoverAdapterCfgs(conn, prog, { abi: "v2", admin: K(1) }), /no admin field/);
  assert.deepEqual((await discoverOracleAmmCtxs(conn, prog, { layout: "74d0e1b" })).map((r) => r.data.layout), ["74d0e1b"]);
  assert.throws(() => discoverOracleAmmCtxs(conn, prog, { layout: "74d0e1b", owner: K(1) }), /no owner field/);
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

test("fronting is data-driven, not ABI-keyed: marketState of a v2 account has no fronting (0), and a v2 state WITH maxFrontBps fronts like r4 (ready for upstream re-adding it)", () => {
  const ms = marketState("m", B("market"));
  assert.equal(ms.abi, "v2"); assert.equal(ms.maxFrontBps, 0n); assert.equal(ms.insFronted, 0n); assert.equal(ms.deficitMode, 0); assert.equal(ms.minMm, 1_000_000n);
  const run = (maxFrontBps: bigint) => { const m = mkt({ maxFrontBps }); const p = pfl($(20), [leg(m, SIDE.LONG)]); move(m, $(3)); const r = simSettleLeg(m, p, p.legs[0], SLOT, false); return { r, m }; };
  const off = run(0n), on = run(10_000n);
  assert.deepEqual([off.r.fronted, off.r.realized, off.m.insurance, off.m.insFronted], [0n, 0n, $(50), 0n]);        // v2 today: the winner waits for the losers (R_m only)
  assert.deepEqual([on.r.fronted, on.r.realized, on.m.insurance, on.m.insFronted], [$(3), $(3), $(47), $(3)]);      // with the knob: fronted from insurance
});
