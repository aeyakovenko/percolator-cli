/** Dual-ABI tests: the r4 (e3e534d) ABI is byte-identical to the pre-port client (fixtures/r4-golden.json, captured at
 *  6d1cfb4 before the port), and the v2 (1ec11db) layouts / builders / liquidation rules, checked against REAL v2 account
 *  bytes captured on devnet (fixtures/v2-devnet.json, with facts known independently of the client's offset table). */
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import { Keypair, PublicKey, type Connection, type GetProgramAccountsFilter } from "@solana/web3.js";
import bs58 from "bs58";
import { kScaleOf, matcherBandBps, openSpreadCapBps, slotsToMoveBps, firewallUsedBps, projectOracleK, classifyLeg, unsettledPnl, evaluatePortfolio,
  LEAN_ABI, LEAN_ABIS, abiOfSize, abiSpecForSize, manifestAbi, assertManifestAbi, fundingCfgProblem, v2FundingCfgProblem, V2_CODE_BY_REV, V2_REVS, V2_REV_LATEST, V2_REV_CAPS, manifestV2Rev, v2RevOfCode, oracleFundingNetE6,
  MAGIC, ADL_ONE, K_ZERO, SIDE, STATUS, IX, TRADE_MODE, DEX_SIZE, MARKET_SIZE, ADAPTER_CFG_SIZE, ORACLE_AMM_CTX_SIZE, ORACLE_AMM_CODE, MktOff, DexOff, AdapterOff, AmmOff, SPL_TOKEN_ACCOUNT_RENT,
  accountKind, parseDex, parseMarket, parsePortfolio, parseAdapterConfig, parseOracleAmmCtx, checkDexInvariants, oracleAmmQuote, oracleAmmRevIsE3,
  initDexV2, createMarketV2, marketParamsV2Problem, assertOpOnAbi, packFundingCfg, deriveDexVault, discoverMarkets, discoverDexes, discoverAdapterCfgs, discoverOracleAmmCtxs,
  marketState, simLiquidate, simSettleLeg, simSyncLegMargins, evaluateLeg, decideLiquidation, planTick, marginWithFloor, mode0NeedsShortfall, DEFAULT_LIQUIDATOR_POLICY,
  postAdlRawAdd, legCloseCap, applyClose, postAdlRawAddV2, legCloseCapV2, applyCloseV2, forceClosePairA29033c, clearDeadLegA29033c, windDownPlanA29033c, forceClosePair1ec11db, windDownCloseLegV2, clearDeadLegV2, windDownPlanV2,
  simWindDownCloseLeg, planWindDown, clonePfl, cloneMkt, forceClosePair, clearDeadLeg, windDownCloseLeg, POS_SCALE, rewardNextReserveRate, oracleAmmQuoteIx, OracleAmmQuoteError, parseInsPool, parseModuleInsReceipt, deriveInsPool, DEAD_INS_SHARES,
  type MarketParamsV2, type MktState, type PflState, type LegState,
  decodeBountySnapshot, depositBuffer, withdrawBuffer, wrapAdd64, wrapSub64, frontCounterProblem, U64_MAX,
  tombstoneMarket, simResolveAndClaim, resolveRatio, planResolvedClaims, oracleFundingCapE6, packFundingCapV2, startWindDown, refreshLeg, closeAccount, updateOracle,
} from "../../src/lean/index.js";
/** the ELFs of the 06b4f17 deployments this file pins (the live round 5); the 08abab6 table is tested in v2-08abab6.test.ts */
const V2_CODE = V2_CODE_BY_REV["06b4f17"];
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
  assert.deepEqual(LEAN_ABI.v2.sizes, { dex: 136, market: 464, adapterCfg: 312, oracleAmmCtx: 1712 });
  assert.equal(LEAN_ABI.r4.dex, DexOff); assert.equal(LEAN_ABI.r4.adapter, AdapterOff); assert.equal(LEAN_ABI.r4.amm, AmmOff);
  for (const kind of ["dex", "market", "adapterCfg", "oracleAmmCtx"] as const) {
    assert.equal(abiOfSize(kind, LEAN_ABI.r4.sizes[kind]), "r4"); assert.equal(abiOfSize(kind, LEAN_ABI.v2.sizes[kind]), "v2"); assert.equal(abiOfSize(kind, 368), null);
    assert.throws(() => abiSpecForSize(kind, 7), /bad size/);
  }
  // Market: -32 from markPrice to maxMoveBps (marketAdmin removed), -40 for maxOi..insurance (maxInsDrawBps removed), -48 from totalPosPnl on (insFronted moved to the end)
  const r4 = MktOff as Record<string, number>, v2 = LEAN_ABI.v2.mkt as unknown as Record<string, number | undefined>;
  for (const f of ["markPrice", "lastOracleSlot", "windDownSlot", "exitWindow", "maxStaleness", "imBps", "mmBps", "liqFeeBps", "tradeFeeBps", "maxMoveBps"]) assert.equal(v2[f], r4[f] - 32, f);
  for (const f of ["maxOi", "realizedPool", "insurance"]) assert.equal(v2[f], r4[f] - 40, f);
  for (const f of ["totalPosPnl", "totalInsShares", "oiLong", "oiShort", "rawBasisLong", "rawBasisShort", "adlLong", "adlShort", "kLong", "kShort", "resolvedNum", "resolvedDen", "activeLegs", "minMm"]) assert.equal(v2[f], r4[f] - 48, f);
  // since 87290e9 (v2.1): rewardBps removed (100% of the trade fee -> reward pot), everything after it moves up 8 more bytes
  for (const f of ["rewardAccrued", "rewardRecipient", "fundingCfg", "premiumEwma"]) assert.equal(v2[f], r4[f] - 56, f);
  assert.deepEqual([v2.minMm, v2.rewardAccrued, v2.rewardRecipient, v2.fundingCfg, v2.premiumEwma], [296, 304, 312, 344, 352]);   // Layout.lean MktOff @ 1ec11db
  assert.equal(v2.rewardBps, undefined, "rewardBps does not exist on v2 @ 1ec11db"); assert.equal(r4.rewardBps, 352);
  assert.equal(LEAN_ABI.v2.commit, "08abab6"); assert.deepEqual([...V2_REVS], ["06b4f17", "08abab6", "8dc1bbe", "42efdfa", "55c7815", "c1edaff", "2e5f160", "cac0572"]); assert.equal(V2_REV_LATEST, "08abab6"); assert.equal(LEAN_ABI.v2.kScale, 10_000n); assert.equal(LEAN_ABI.r4.kScale, 1n); assert.equal(LEAN_ABI.r4.commit, "e3e534d");
  for (const f of ["magic", "status", "maxFrontBps", "marketId", "dex", "oracleAuth"]) assert.equal(v2[f], r4[f], f);
  // since 4fcb8ac: maxFrontBps u16 in bytes 6..7 (same place as r4), insFronted @360; no maxInsDrawBps. ba9b7d8: insuranceAuth (32 B) APPENDED @368 -> 400 B (unchanged at 1ec11db)
  assert.deepEqual([v2.maxFrontBps, v2.insFronted], [6, 360]); assert.equal(r4.insFronted, 232);
  // a603814: deficitMode (byte 5) and lastRampSlot (bytes 120..127) are reserved zero on v2 — no offset; r4 keeps both
  assert.deepEqual([v2.deficitMode, v2.lastRampSlot, LEAN_ABI.r4.mkt.deficitMode, LEAN_ABI.r4.mkt.lastRampSlot], [undefined, undefined, 5, 152]);
  // a603814: buffer @400, bufferAuth @408 (32 B), three wrapping counters @440 / 448 / 456 -> Market 464 B; Dex.totalBuffer @128 -> 136 B
  assert.deepEqual([v2.buffer, v2.bufferAuth, v2.cumFronted, v2.cumRepaid, v2.cumBadDebtPaid], [400, 408, 440, 448, 456]); assert.equal(v2.cumBadDebtPaid! + 8, LEAN_ABI.v2.sizes.market);
  for (const f of ["buffer", "bufferAuth", "cumFronted", "cumRepaid", "cumBadDebtPaid"]) assert.equal(r4[f], undefined, `${f} does not exist on r4`);
  assert.deepEqual([LEAN_ABI.v2.dex.totalBuffer, LEAN_ABI.v2.dex.totalBuffer! + 8, (LEAN_ABI.r4.dex as Record<string, number | undefined>).totalBuffer], [128, LEAN_ABI.v2.sizes.dex, undefined]);
  for (const f of ["maxInsDrawBps", "marketAdmin"]) assert.equal(v2[f], undefined, `${f} does not exist on v2 @ 1ec11db`);
  assert.equal(LEAN_ABI.v2.mkt.premiumEwma + 8, 360); assert.equal(LEAN_ABI.v2.mkt.insFronted! + 8, 368); assert.equal(LEAN_ABI.v2.mkt.insuranceAuth, 368); assert.equal(LEAN_ABI.v2.mkt.insuranceAuth! + 32, LEAN_ABI.v2.mkt.buffer); assert.equal((MktOff as Record<string, number>).insuranceAuth, undefined); assert.equal(LEAN_ABI.v2.dex.totalRewards + 8, 128); assert.equal(LEAN_ABI.v2.adapter.ewmaMaxDevBps + 8, 312);
  assert.equal(LEAN_ABI.v2.amm.slotsBase + 8 * LEAN_ABI.v2.amm.slotStride, 1712);
  // Dex: -32 after allowFreeze (admin removed), feeVault / createFee / totalSurplus gone
  assert.equal(LEAN_ABI.v2.dex.quoteMint, DexOff.quoteMint - 32); assert.equal(LEAN_ABI.v2.dex.vaultPda, DexOff.vaultPda - 32);
  assert.deepEqual(LEAN_ABI.v2.caps, { fronting: true, frontLoss: "atResolve", insuranceLp: "authWithdraw", surplusBucket: false, mode0NeedsShortfall: true, minMmRequired: true, fundingBudget: "fullFee", feeRouting: "allToReward", deadOpError: 123, activeLegMinMargin: true, adlRounding: "floor", zeroFundingWhenOff: true, windDownOnDeficit: false, badDebt: "buffer", windDown: "singleLeg", openCap: "imGap", matcherBand: "openCap", liqFee: "flat", windDownPayout: "claim", exitWindow: false, funding: "oracleSupplied", coreEvents: false, deadFields: false, idleSigners: false });
  assert.deepEqual(LEAN_ABI.r4.caps, { fronting: true, frontLoss: "atBankruptcy", insuranceLp: "coreShares", surplusBucket: true, mode0NeedsShortfall: false, minMmRequired: false, fundingBudget: "nonRewardShare", feeRouting: "rewardBps", deadOpError: 102, activeLegMinMargin: false, adlRounding: "ceil", zeroFundingWhenOff: false, windDownOnDeficit: false, badDebt: "deficitLatch", windDown: "pair", openCap: "maxMove", matcherBand: "maxMove", liqFee: "deficitScaled", windDownPayout: "refresh", exitWindow: true, funding: "builtIn", coreEvents: true, deadFields: true, idleSigners: true });
  // 1ec11db: the OracleAmm ctx pins its Dex @112 (inside the old 8-slot quote region; only quote slot 0 is ever written)
  assert.equal(LEAN_ABI.v2.amm.dex, 112); assert.equal(LEAN_ABI.v2.amm.dex! + 32, LEAN_ABI.v2.amm.baseSpreadBps); assert.ok(LEAN_ABI.v2.amm.quotesBase + 16 <= LEAN_ABI.v2.amm.dex!); assert.equal((AmmOff as Record<string, number>).dex, undefined);
  assert.deepEqual(LEAN_ABI.v2.removedOps, { core: [1, 3, 15, 18, 20], adapter: [2, 3, 4], oracleAmm: [1, 3] });   // 06b4f17: + 18 TombstoneMarket
});

test("manifest abi: absent = r4 (the r4 manifest is never rewritten), explicit v2, cross-checked against the on-chain Dex size", () => {
  const r4 = JSON.parse(fs.readFileSync(new URL("../../lean-mainnet-r4.json", import.meta.url), "utf8"));
  assert.equal(r4.abi, undefined); assert.equal(manifestAbi(r4), "r4");
  assert.equal(manifestAbi({ abi: "v2" }), "v2"); assert.equal(manifestAbi(null), "r4");
  assert.throws(() => manifestAbi({ abi: "v3" }), /not one of/);
  assert.equal(assertManifestAbi(r4, 208).abi, "r4"); assert.equal(assertManifestAbi({ abi: "v2" }, 136).abi, "v2");
  assert.throws(() => assertManifestAbi(r4, 136), /abi "r4" but its dex account is 136 B \(abi "v2"\)/);
  assert.throws(() => assertManifestAbi({ abi: "v2" }, 128), /its dex account is 128 B \(no known ABI\)/);   // a d5d3ee7 (or older v2) Dex is not this ABI
  assert.throws(() => assertManifestAbi({ abi: "v2" }, 208), /abi "v2" but its dex account is 208 B/);
  assert.throws(() => assertManifestAbi({ abi: "v2" }, 100), /no known ABI/);
  const dev = JSON.parse(fs.readFileSync(new URL("../../lean-devnet/1ec11db/manifest-v2-devnet.json", import.meta.url), "utf8"));
  assert.equal(manifestAbi(dev), "v2"); assert.equal(dev.cluster, "devnet"); assert.equal(dev.ammVault.layout, "1ec11db");
  assert.ok(dev.liquidator.portfolios.long && dev.liquidator.portfolios.short && dev.liquidator.portfolios.long !== dev.liquidator.portfolios.short);
});

// ------------------------------------------------------------------ real v2 bytes
const fx = JSON.parse(fs.readFileSync(new URL("v2-devnet.json", FIX), "utf8"));
const B = (k: string) => Buffer.from(fx.accounts[k], "hex");

test("v2 parsers on real devnet account bytes (06b4f17): every field checked against independently known facts; the fields 06b4f17 no longer writes read 0", () => {
  const k = fx.known;
  assert.deepEqual(["dex", "market", "adapterCfg", "oracleAmmCtx", "portfolio"].map((n) => accountKind(B(n))), ["dex", "market", "adapterCfg", "oracleAmmCtx", "portfolio"]);
  const d = parseDex(B("dex"));
  assert.equal(d.abi, "v2"); assert.equal(d.version, 0); assert.equal(d.nextPortfolioId, 0n); /* 06b4f17: Dex.version (was 2) and nextPortfolioId are not written */ assert.equal(d.decimals, 6); assert.equal(d.allowFreeze, 0);
  assert.equal(d.quoteMint.toBase58(), k.quoteMint); assert.equal(d.vault.toBase58(), k.vault);
  assert.equal(d.vault.toBase58(), deriveDexVault(new PublicKey(k.percolator), new PublicKey(k.dex))[0].toBase58());
  assert.equal(d.nextMarketId, 3n);                                   // two markets created
  assert.equal(d.vaultBalance, BigInt(k.splVaultBalance));           // == the SPL token account balance read in the same run
  assert.equal(k.feeToInsurance, "0"); assert.ok(BigInt(k.feeToReward) > 0n);   // 1ec11db: 100% of the trade fee went to the reward pot
  assert.ok(d.totalInsurance <= 2n * BigInt(k.insuranceDeposited) && d.totalInsurance > 2n * BigInt(k.insuranceDeposited) - E6); assert.ok(d.totalRewards >= BigInt(k.feeToReward));   // two $20 prizes, minus cents fronted to a refreshed winner
  assert.equal(B("dex").length, 136); assert.equal(d.totalBuffer, 2n * BigInt(k.bufferDeposited)); assert.equal(B("dex").readBigUInt64LE(128), d.totalBuffer);   // a603814: the two markets' buffers
  assert.equal(d.totalCapital + d.totalInsurance + d.totalResidual + d.totalRewards + d.totalBuffer!, d.vaultBalance);   // V = C + I + R + F + B
  assert.equal(d.totalSurplus, 0n); assert.equal(d.createFee, 0n); assert.ok(d.admin.equals(PublicKey.default) && d.feeVault.equals(PublicKey.default));

  const m = parseMarket(B("market"));
  assert.equal(m.abi, "v2"); assert.equal(m.statusName, "Active"); assert.equal(m.deficitMode, 0); assert.equal(m.marketId, BigInt(k.marketId));
  assert.equal(m.dex.toBase58(), k.dex); assert.equal(m.oracleAuth.toBase58(), k.oracleAuth); assert.equal(m.rewardRecipient.toBase58(), k.rewAuth);
  assert.deepEqual([m.imBps, m.mmBps, m.liqFeeBps, m.tradeFeeBps, m.maxMoveBps, m.maxOi, m.exitWindow, m.maxStaleness], [2000n, 1000n, 50n, 2n, 5n, 1_000_000n * E6, 0n, 9000n]);   // the 06b4f17 smoke deployment: the round-5 parameters; exitWindow is not stored any more
  assert.equal(m.minMm, BigInt(k.minMm)); assert.equal(m.rewardBps, 10_000n); /* synthesized: the layout has no rewardBps, 100% goes to the reward pot */ assert.equal(m.fundingCfg, BigInt(k.fundingCfg));
  assert.equal(m.fundingCfg, 0n); assert.equal(m.funding, null);   // round 5: no funding cap on an adapter-fed market
  assert.equal(m.premiumEwma, 0n); assert.equal(m.premiumE6, 0n);   // 06b4f17 never writes premiumEwma (dcf6996: PREM_ZERO); the parser reports 0, not -2^62
  assert.equal(m.insurance + m.insFronted, BigInt(k.insuranceDeposited)); assert.equal(m.rewardAccrued, BigInt(k.feeToReward));
  // 1ec11db: no core LP shares (reserved zero); the insurance belongs to the birth-frozen insuranceAuth @368
  assert.equal(m.totalInsShares, 0n); assert.equal(m.insuranceAuth!.toBase58(), k.insuranceAuth); assert.equal(B("market").length, 464);
  // a603814: the buffer the deploy funded (op 24), its birth-frozen authority @408, three counters still 0 or tiny; no deficitMode / lastRampSlot
  assert.equal(m.buffer, BigInt(k.bufferDeposited)); assert.equal(m.bufferAuth?.toBase58() ?? null, k.bufferAuth); assert.equal(new PublicKey(B("market").subarray(408, 440)).toBase58(), k.bufferAuth);
  assert.equal(m.cumBadDebtPaid, 0n); assert.equal(wrapAdd64(m.insFronted, m.cumRepaid!), m.cumFronted); assert.equal(frontCounterProblem(m), null);
  assert.equal(B("market").readUInt8(5), 0); assert.equal(B("market").readBigUInt64LE(120), 0n); assert.equal(m.lastRampSlot, 0n);
  assert.equal(new PublicKey(B("market").subarray(368, 400)).toBase58(), k.insuranceAuth);
  assert.deepEqual([m.oiLong, m.oiShort, m.rawBasisLong, m.rawBasisShort], [200n, 200n, 200n, 200n].map(() => BigInt(k.takerQty)));
  assert.deepEqual([m.adlLong, m.adlShort], [ADL_ONE, ADL_ONE]); assert.equal(m.activeLegs, 2n);
  assert.ok(m.markPrice > 30_000n * E6 && m.markPrice < 80_000n * E6 && m.lastOracleSlot > 529_000_000n && m.windDownSlot === 0n);
  assert.ok(m.kLong !== 0n && m.kShort !== 0n && m.resolvedNum === 0n);
  // 1ec11db fronting fields: the runbook's cap, nothing fronted on this market; fields the v2 layout does not have
  assert.equal(m.maxFrontBps, BigInt(k.maxFrontBps)); assert.equal(m.maxFrontBps, 5_000n); assert.ok(m.insFronted < E6);
  assert.equal(m.marketAdmin, null); assert.equal(m.maxInsDrawBps, 0n); assert.equal(m.warmupSlots, m.lastRampSlot);
  // a second REAL market captured with an UNPAID front (operator-oracle smoke market right after the bankrupt loser's liquidation)
  const mf = parseMarket(B("marketFronted")), kf = k.fronted;
  assert.equal(B("marketFronted").length, 464); assert.equal(mf.insuranceAuth!.toBase58(), kf.insuranceAuth); assert.equal(mf.totalInsShares, 0n); assert.equal(mf.abi, "v2"); assert.equal(mf.maxFrontBps, 5_000n); assert.equal(mf.deficitMode, 0);
  // a603814: its $1.00 buffer was smaller than the bad debt ($2.02): the charge emptied it and the SAME Liquidate wound the market down
  assert.equal(mf.status, STATUS.WINDDOWN); assert.equal(mf.windDownSlot, BigInt(kf.windDownSlot)); assert.equal(mf.windDownSlot, 0n); assert.equal(mf.exitWindow, 0n); /* 06b4f17: neither is written */ assert.equal(mf.buffer, 0n); assert.equal(mf.bufferAuth, null); assert.equal(mf.cumBadDebtPaid, 1_000_000n);
  assert.deepEqual([mf.cumFronted, mf.cumRepaid], [BigInt(kf.cumFronted), BigInt(kf.cumRepaid)]); assert.equal(mf.cumFronted! - mf.cumRepaid!, mf.insFronted); assert.equal(frontCounterProblem(mf), null);
  assert.equal(mf.insFronted, 1_020_000n);   // bad debt $2.02 - buffer $1.00
  assert.equal(mf.insFronted, BigInt(kf.insFronted)); assert.ok(mf.insFronted > 0n); assert.equal(mf.insurance, BigInt(kf.insurance));
  assert.ok(mf.insurance > 0n);   // $10 that was never fronted + the $7.98 the bankrupt loser could still repay + the buffer's $1.00 (both LPs stayed in)
  assert.equal(mf.insurance + mf.insFronted, 20_000_000n);   // I + F = the LPs' $20: the unpaid front is still counted in the pool's NAV
  // the market's InsuranceModule pool (insuranceAuth) and LP1's receipt, real bytes
  const pool = parseInsPool(B("insPool")), rc = parseModuleInsReceipt(B("insReceipt"));
  assert.equal(deriveInsPool(new PublicKey(kf.insuranceModule), new PublicKey(kf.market))[0].toBase58(), kf.insuranceAuth);
  assert.equal(pool.market.toBase58(), kf.market); assert.equal(pool.dex.toBase58(), k.dex); assert.equal(pool.percolatorProgram.toBase58(), k.percolator); assert.equal(pool.quoteMint.toBase58(), k.quoteMint);
  assert.equal(pool.cooldownSlots, 0n); assert.equal(pool.totalShares, BigInt(kf.poolTotalShares)); assert.equal(pool.totalShares, 18_181_818n);   // 12,000,000 + LP2's re-entry at NAV 1.10: floor(6.8e6 * 12e6 / 13.2e6)
  assert.equal(pool.bump, deriveInsPool(new PublicKey(kf.insuranceModule), new PublicKey(kf.market))[1]);
  assert.equal(rc.pool.toBase58(), kf.insuranceAuth); assert.equal(rc.owner.toBase58(), kf.lp1); assert.equal(rc.shares, 12_000_000n - DEAD_INS_SHARES); assert.equal(rc.shares, BigInt(kf.lp1Shares));
  assert.ok(BigInt(rc.lastDepositBucket) << 4n <= mf.lastOracleSlot && BigInt(rc.lastDepositBucket) << 4n > 529_000_000n);
  assert.equal(mf.fundingCfg, 0n); assert.equal(mf.maxStaleness, 400n);
  // the bankrupt short was closed WITHOUT ADL: the winner's long is still open (closed later by op 13), adl untouched
  assert.deepEqual([mf.oiLong, mf.oiShort, mf.rawBasisLong, mf.rawBasisShort, mf.adlLong], [1_000_000n, 0n, 1_000_000n, 0n, ADL_ONE]);

  const a = parseAdapterConfig(B("adapterCfg"));
  assert.equal(a.abi, "v2"); assert.equal(a.feedType, 1); assert.equal(a.percolator.toBase58(), k.percolator); assert.equal(a.market.toBase58(), k.market);
  assert.equal(a.feed.toBase58(), k.pythFeed); assert.equal(a.feedId.toString("hex"), k.pythFeedId); assert.deepEqual([a.maxFeedAge, a.maxConfBps, a.fundingBpsPerStep], [60n, 50n, 0n]);
  assert.equal(a.feedOwner.toBase58(), "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");   /* the Pyth receiver owns the price-feed account (== r4 manifest pythOracle.receiver) */ assert.ok(a.admin.equals(PublicKey.default)); assert.equal(a.lastEwmaSlot, 0n); assert.equal(a.hasQuote, false);

  const c = parseOracleAmmCtx(B("oracleAmmCtx"));
  assert.equal(c.layout, "1ec11db"); assert.equal(c.abi, "v2"); assert.equal(c.owner, null); assert.equal(c.percolatorProgram!.toBase58(), k.percolator); assert.equal(c.paused, false);
  assert.deepEqual([c.baseSpreadBps, c.reduceSpreadBps, c.maxSkewBps, c.impactBps, c.confMultBps, c.maxUtilBps, c.crossBetaBps, c.toxicFlowMaxBps, c.basisSurchargeBps, c.quadImpactBps, c.volMultBps, c.ewmaDecaySlots],
    [3n, 3n, 1n, 2n, 10000n, 20000n, 1n, 3n, 2500n, 0n, 5000n, 150n]);                                        // the runbook's "tight" profile (pinned for round 5; the band is IM - MM = 1000 bps at 06b4f17)
  assert.deepEqual(c.allowedMarkets, k.marketIds.map(BigInt));
  assert.deepEqual(c.slots.map((s) => [s.feedType, s.corrGroup, s.maxInvQty, s.maxFillQty, s.maxFeedAge, s.maxConfBps, s.tradeFeeBps]), [[1, 1, 13_700n, 2_000n, 300n, 50n, 2n], [1, 1, 492_000n, 50_000n, 300n, 50n, 2n]]);   // the ctx's own maxFeedAge is 300 s (the adapter's stays 60)
  assert.equal(c.slots[0].feedAccount.toBase58(), k.pythFeed); assert.equal(c.slots[0].feedId.toString("hex"), k.pythFeedId);
  assert.equal(c.slots[0].lastAmmInv, 0n); assert.equal(c.slots[0].lastAmmSide, SIDE.FLAT);   // LP inventory as the QUOTE saw it (flat before this first fill)
  // 1ec11db: the quote of the FIRST fill saw no authenticated inventory change (the LP was flat, the stored state flat), so it
  // persisted nothing — the feed price / slot are written by the first quote AFTER a fill (ba9b7d8 wrote them on first use)
  assert.equal(c.slots[0].lastFeedPrice, 0n); assert.equal(c.slots[0].lastQuoteSlot, 0n); assert.equal(c.slots[0].volEwmaBps, 0n);
  assert.equal(c.dex!.toBase58(), k.dex);   // 1ec11db: the ctx's pinned Dex @112
  assert.equal(c.lastQuote.fillQty, BigInt(k.takerQty)); assert.ok(c.lastQuote.execPrice > m.markPrice * 999n / 1000n);

  const p = parsePortfolio(B("portfolio"));
  // a CROSS portfolio: the BTC leg (AMM fill) and an ETH leg (bilateral) share one margin account
  assert.equal(p.legCount, 0); assert.equal(p.portfolioId, 0n);   // 06b4f17: Portfolio.legCount / portfolioId are not written — count the active leg slots
  assert.equal(p.dex.toBase58(), k.dex); assert.equal(p.legs.length, 2); assert.equal(p.legs[0].sideName, "long"); assert.equal(p.legs[0].rawBasis, BigInt(k.takerQty)); assert.equal(p.legs[0].market.toBase58(), k.market);
  assert.equal(p.legs[1].marketId, 2n); assert.equal(p.totalMm, p.legs[0].cachedMm + p.legs[1].cachedMm); assert.equal(p.totalIm, p.legs[0].cachedIm + p.legs[1].cachedIm); assert.equal(p.totalLockedMm, p.legs[0].lockedMm + p.legs[1].lockedMm);
  assert.equal(p.legs[0].lockedMm, BigInt(k.minMm));   // a $8.9 position: MM = max(6%, minMm) = minMm
});

test("conservation: v2 is V = C + I + R + F + B (no S; a603814 buffer bucket), r4 keeps V = C + I + R + S + F; a mixed-ABI market set is refused", () => {
  const d = parseDex(B("dex")), m = parseMarket(B("market"));
  // the second market of the DEX was not captured: its buckets are what the Dex totals leave for it
  const eth = { ...m, marketId: 2n, insurance: d.totalInsurance - m.insurance, rewardAccrued: d.totalRewards - m.rewardAccrued, realizedPool: d.totalResidual - m.realizedPool, buffer: d.totalBuffer! - m.buffer!, insFronted: 0n, cumFronted: 0n, cumRepaid: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n };
  const ok = checkDexInvariants(d, d.vaultBalance, [m, eth], []);
  assert.deepEqual(ok.problems.filter((x) => !/Σ\(capital/.test(x)), []);           // (portfolios not passed: only the capital sum is unverifiable)
  const bad = checkDexInvariants({ ...d, totalRewards: d.totalRewards + 1n }, d.vaultBalance, [m, eth], []);
  assert.ok(bad.problems.some((x) => /^C\+I\+R\+F\+B \d+ != V/.test(x)));
  // a603814: the buffers are a bucket of their own (sum of Market.buffer == Dex.totalBuffer) and the front counters must add up
  assert.ok(checkDexInvariants(d, d.vaultBalance, [m, { ...eth, buffer: eth.buffer + 1n }], []).problems.some((x) => /^Σbuffer \d+ != B \d+/.test(x)));
  assert.ok(checkDexInvariants(d, d.vaultBalance, [m, { ...eth, cumFronted: 5n }], []).problems.some((x) => /market 2: insFronted 0 \+ cumRepaid 0 != cumFronted 5/.test(x)));
  // r4: the surplus bucket S is part of the identity
  const r4d = { ...d, abi: "r4" as const, totalSurplus: 7n, totalBuffer: undefined, vaultBalance: d.vaultBalance + 7n - d.totalBuffer! };
  const r4m = [{ ...m, abi: "r4" as const }, { ...eth, abi: "r4" as const }];
  assert.deepEqual(checkDexInvariants(r4d, r4d.vaultBalance, r4m, []).problems.filter((x) => !/Σ\(capital/.test(x)), []);
  assert.ok(checkDexInvariants({ ...r4d, totalSurplus: 6n }, r4d.vaultBalance, r4m, []).problems.some((x) => /^C\+I\+R\+S\+Rew/.test(x)));
  assert.ok(checkDexInvariants(d, d.vaultBalance, r4m, []).problems.some((x) => /abi r4 != dex abi v2/.test(x)));
});

test("v2 OracleAmm ctx quotes with the 1ec11db revision whatever q.rev says: 217e27a prices, but state is persisted ONLY on an authenticated fill", () => {
  const c = parseOracleAmmCtx(B("oracleAmmCtx")), m = parseMarket(B("market"));
  const lp = { capital: 20_000_000n, totalLockedMm: 0n, legs: [] as never[] };
  const q = { mode: TRADE_MODE.NETTED, takerIsLong: true, marketId: 1n, maxQty: 300n, markPrice: m.markPrice, maxMoveBps: matcherBandBps("v2", m), feed: { price: m.markPrice, conf: m.markPrice / 10_000n }, slot: c.slots[0].lastQuoteSlot + 5n };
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

test("v2 OracleAmm @ a603814: ctx pinned to its Dex (127), ADL haircut = isRamping 2 (no ramp cooldown), reducing fills are mode 1 (or mode 4 without a haircut)", () => {
  const c = parseOracleAmmCtx(B("oracleAmmCtx")), m = parseMarket(B("market")), k = fx.known;
  assert.equal(c.dex!.toBase58(), k.dex, "ctx.dex @112 = the Dex of market 0 at InitOracleAmm");
  assert.equal(new PublicKey(B("oracleAmmCtx").subarray(112, 144)).toBase58(), k.dex);
  const base = { marketId: 1n, maxQty: 100n, markPrice: m.markPrice, maxMoveBps: matcherBandBps("v2", m), feed: { price: m.markPrice, conf: 0n }, slot: c.slots[0].lastQuoteSlot + 5n };
  const flat = { capital: 20_000_000n, totalLockedMm: 0n, legs: [] as never[] };
  const code = (f: () => unknown) => { try { f(); return 0; } catch (e) { return e instanceof OracleAmmQuoteError ? e.code : -1; } };
  // LP portfolio on another Dex -> 127 dexMismatch (only when the caller says which Dex the LP is on)
  assert.equal(code(() => oracleAmmQuote(c, flat, { ...base, mode: TRADE_MODE.NETTED, takerIsLong: true, lpDex: K(77) })), 127);
  assert.equal(code(() => oracleAmmQuote(c, flat, { ...base, mode: TRADE_MODE.NETTED, takerIsLong: true, lpDex: new PublicKey(k.dex) })), 0);
  // a603814: an INCREASING fill is gated on `paused` alone — the core sends 2 (ADL) or 0, there is no ramp cooldown, and
  // the matcher reads only bit 1, for reducing fills (d5d3ee7: both refused with 600)
  assert.equal(code(() => oracleAmmQuote(c, flat, { ...base, mode: TRADE_MODE.NETTED, takerIsLong: true, isRamping: true })), 0);
  assert.equal(code(() => oracleAmmQuote(c, flat, { ...base, mode: TRADE_MODE.NETTED, takerIsLong: true, adlActive: true })), 0);
  assert.equal(code(() => oracleAmmQuote({ ...c, paused: true }, flat, { ...base, mode: TRADE_MODE.NETTED, takerIsLong: true })), 600);
  // r4 keeps its ramp refusal
  assert.equal(code(() => oracleAmmQuote({ ...c, layout: "b8208ca" as const, abi: "r4" as const }, flat, { ...base, mode: TRADE_MODE.NETTED, takerIsLong: true, isRamping: true, rev: "217e27a" })), 600);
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
  // direct OracleAmmQuote builder: isRamping byte 2 (ADL, the a603814 core's value) / 1 (r4 ramp) / 0
  const off = { mode: TRADE_MODE.NETTED, takerIsLong: true, marketId: 1n, maxQty: 1n, markPrice: 1n, maxMoveBps: 1n };
  const byte = (o: object) => oracleAmmQuoteIx(K(1), { ctx: K(2), feed: K(3), lpPortfolio: K(4), offer: { ...off, ...o }, seq: 1n }).data.readUInt8(32 + 2);
  assert.deepEqual([byte({}), byte({ isRamping: true }), byte({ adlActive: true }), byte({ adlActive: true, isRamping: true })], [0, 1, 2, 2]);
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

test("createMarketV2 (06b4f17): 4 accounts and no signer, u64s from offset 1 in the v2 field order; 81 / 113 / 121 / 123 / 155 / 187 byte forms, no rewardBps", () => {
  const a = { dex: K(2), market: K(7), mint: K(3), oracleAuth: K(8), creator: K(5) };
  const FREE: MarketParamsV2 = { ...MP, tradeFeeBps: 0n, rewardRecipient: undefined };          // the only shape that may omit the recipient
  const i81 = createMarketV2(P, { ...a, params: FREE });
  assert.equal(i81.data.length, 81); assert.equal(i81.data[0], IX.CreateMarket);
  const u = (d: Buffer, o: number) => d.readBigUInt64LE(o);
  assert.deepEqual([1, 9, 17, 25, 33, 41, 49, 57, 65, 73].map((o) => u(i81.data, o)), [MP.initPrice, MP.imBps, MP.mmBps, MP.liqFeeBps, 0n, MP.maxMoveBps, MP.maxOi, MP.exitWindow, MP.maxStaleness, MP.minMm]);
  assert.deepEqual(i81.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), [[K(2).toBase58(), false, true], [K(7).toBase58(), false, true], [K(3).toBase58(), false, false], [K(8).toBase58(), false, false]]);   // 06b4f17: the creator (was account 4, signer) is not read
  assert.deepEqual(createMarketV2(P, { dex: K(2), market: K(7), mint: K(3), oracleAuth: K(8), params: FREE }).keys, i81.keys);   // `creator` is optional and ignored
  // 06b4f17: data @57 (was exitWindow) is reserved — an omitted exitWindow writes 0 there, nothing is validated
  { const { exitWindow: _x, ...noExit } = FREE; const i0 = createMarketV2(P, { ...a, params: noExit }); assert.equal(u(i0.data, 57), 0n); assert.ok(i0.data.subarray(65).equals(i81.data.subarray(65))); }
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
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, maxInsDrawBps: 2500n } as MarketParamsV2 }), /maxInsDrawBps does not exist on v2 @ 08abab6/);
  // ba9b7d8: insuranceAuth @123 -> 155 B; a603814: bufferAuth @155 -> 187 B (each emitted only for a non-zero key; the slots before it are then present)
  const i155 = createMarketV2(P, { ...a, params: { ...MP, fundingCfg: f1440, maxFrontBps: 10_000n, insuranceAuth: K(11) } });
  assert.equal(i155.data.length, 155); assert.ok(i155.data.subarray(123, 155).equals(K(11).toBuffer())); assert.ok(i155.data.subarray(0, 123).equals(i123.data));
  const i187 = createMarketV2(P, { ...a, params: { ...MP, fundingCfg: f1440, maxFrontBps: 10_000n, insuranceAuth: K(11), bufferAuth: K(12) } });
  assert.equal(i187.data.length, 187); assert.ok(i187.data.subarray(155, 187).equals(K(12).toBuffer())); assert.ok(i187.data.subarray(0, 155).equals(i155.data)); assert.equal(i187.keys.length, 4);
  const i187only = createMarketV2(P, { ...a, params: { ...FREE, bufferAuth: K(12) } });   // a buffer authority alone: every earlier optional slot is zero
  assert.equal(i187only.data.length, 187); assert.ok(i187only.data.subarray(81, 155).equals(Buffer.alloc(74))); assert.ok(i187only.data.subarray(155).equals(K(12).toBuffer()));
  assert.equal(createMarketV2(P, { ...a, params: { ...MP, insuranceAuth: K(11), bufferAuth: PublicKey.default } }).data.length, 155);   // the zero key = no bufferAuth (donate-only)
  // == the bytes the devnet market was created with: the parsed market carries exactly these values
  const m = parseMarket(B("market"));
  assert.equal(m.fundingCfg, 0n); assert.equal(m.funding, null); assert.equal(m.minMm, MP.minMm);   // 06b4f17 deployment: no funding cap on an adapter-fed market assert.equal(m.tradeFeeBps, MP.tradeFeeBps); assert.equal(m.maxFrontBps, 5_000n);   // FRT at the round-5 fronting cap
  // the 74d0e1b parameter is refused loudly instead of being dropped silently
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, rewardBps: 5000n } as MarketParamsV2 }), /rewardBps does not exist on v2 @ 08abab6/);
});

test("createMarketV2 guards = the program's 103 checks: minMm > 0, reward recipient whenever tradeFeeBps > 0, margin ladder; 06b4f17: no exit window, fundingCfg = a cap only", () => {
  const a = { dex: K(2), market: K(7), mint: K(3), oracleAuth: K(8), creator: K(5) };
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, minMm: 0n } }), /minMm must be > 0/);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, rewardRecipient: undefined } }), /tradeFeeBps > 0 needs a non-zero rewardRecipient/);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, rewardRecipient: PublicKey.default } }), /tradeFeeBps > 0 needs a non-zero rewardRecipient/);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, tradeFeeBps: 1n, rewardRecipient: undefined } }), /rewardRecipient/);
  assert.equal(marketParamsV2Problem({ ...MP, tradeFeeBps: 0n, rewardRecipient: undefined }), null);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, mmBps: 560n } }), /5-slot move \+ liquidation fee/);   // 512 + 53 > 560
  assert.equal(marketParamsV2Problem({ ...MP, mmBps: 565n }), null);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, imBps: 650n } }), /mmBps \+ maxMoveBps > imBps/);
  for (const exitWindow of [0n, 9n, 216_001n]) assert.equal(marketParamsV2Problem({ ...MP, exitWindow }), null);   // 06b4f17: not read (dcf6996: 10..216000)
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, maxStaleness: 9001n } }), /maxStaleness/);
  assert.throws(() => createMarketV2(P, { ...a, params: { ...MP, tradeFeeBps: 1001n } }), /tradeFeeBps > 1000/);
  assert.throws(() => createMarketV2(P, { ...a, market: K(2), params: MP }), /distinct|same|alias/i);
  // 06b4f17 checkFundingCfg: ONLY maxFund8hBps (bits 32..47) in 1..1000. The fee budget, the decay, the base rate and the
  // deadband are not read any more (dcf6996: maxFund x decay and maxMove x decay <= tradeFeeBps x 72000)
  const f = (decaySlots: number, maxFund8hBps = 100) => packFundingCfg({ baseIntE6: 100, deadbandE6: 500, maxFund8hBps, decaySlots });
  const prob = (tradeFeeBps: bigint, cfg: bigint) => marketParamsV2Problem({ ...MP, tradeFeeBps, fundingCfg: cfg });
  assert.equal(prob(2n, f(1440)), null);
  assert.equal(prob(2n, f(1441)), null);                            // dcf6996: "> budget 144000"
  assert.equal(prob(1n, f(721)), null);
  assert.equal(prob(2n, f(1000, 200)), null);
  assert.equal(marketParamsV2Problem({ ...MP, tradeFeeBps: 0n, rewardRecipient: undefined, fundingCfg: f(1) }), null);   // no fee needed
  assert.equal(prob(2n, 0n), null);                                 // no cap: the market can never carry funding
  assert.equal(prob(2n, packFundingCapV2(1)), null); assert.equal(prob(2n, packFundingCapV2(1000)), null);
  assert.equal(packFundingCapV2(100), 100n << 32n); assert.throws(() => packFundingCapV2(0)); assert.throws(() => packFundingCapV2(1001));
  assert.match(prob(2n, 1n)!, /maxFund8hBps must be 1\.\.1000/);     // non-zero cfg with a zero cap
  assert.equal(v2FundingCfgProblem({ fundingCfg: f(1), tradeFeeBps: 2n, maxMoveBps: 1501n }), null);   // (maxMove > 1500 is CreateMarket's own rule, not the funding guard's)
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

test("removed ops are refused per ABI (v2: core 1 / 3 / 15 / 18 / 20, adapter 2-4, OracleAmm 1 / 3 fail 123)", () => {
  for (const op of [1, 3, 15, 18, 20]) { assert.throws(() => assertOpOnAbi("v2", "core", op), /does not exist on the v2 ABI \(08abab6\): it fails 123/); assert.doesNotThrow(() => assertOpOnAbi("r4", "core", op)); }
  // 06b4f17: TombstoneMarket is gone — the builder keeps the r4 bytes by default and refuses v2
  assert.deepEqual([...tombstoneMarket(P, { market: K(7) }).data], [IX.TombstoneMarket]); assert.throws(() => tombstoneMarket(P, { market: K(7) }, "v2"), /TombstoneMarket: core op 18 does not exist on the v2 ABI/);
  for (const op of [2, 3, 4]) assert.throws(() => assertOpOnAbi("v2", "adapter", op));
  for (const op of [1, 3]) assert.throws(() => assertOpOnAbi("v2", "oracleAmm", op));
  for (const op of [0, 2, 4, 12, 19, 21, 22, 23]) assert.doesNotThrow(() => assertOpOnAbi("v2", "core", op));
  assert.doesNotThrow(() => assertOpOnAbi("v2", "adapter", 1)); assert.doesNotThrow(() => assertOpOnAbi("v2", "oracleAmm", 2));
});

// ------------------------------------------------------------------ 06b4f17: slim core
test("06b4f17 funding hook: oracleFundingCapE6 = min(mark x cap x dt / 72000, clamp budget left); 0 on an empty market or without a cap", () => {
  const m = { markPrice: 100_000_000n, maxMoveBps: 100n, fundingCfg: packFundingCapV2(100), lastOracleSlot: 1000n, oiLong: 5n, oiShort: 5n, rawBasisLong: 5n, rawBasisShort: 5n };
  // 100 bps / 8 h = 1e4 E6 per 72000 slots: $100 x 1e4 x dt / (1e6 x 72000)
  assert.equal(oracleFundingCapE6(m, m.markPrice, 1001n), 13n);          // dt 1: floor(1e8 x 1e4 / 7.2e10)
  assert.equal(oracleFundingCapE6(m, m.markPrice, 1025n), 347n);         // dt 25
  assert.equal(oracleFundingCapE6(m, m.markPrice, 1000n + 72_000n), 1_000_000n);   // 8 h: 1% of the mark — and exactly the clamp budget
  assert.equal(oracleFundingCapE6(m, m.markPrice, 1000n + 10n * 72_000n), 1_000_000n);   // capped by the clamp budget (mark x maxMove)
  assert.equal(oracleFundingCapE6({ ...m, maxMoveBps: 1500n }, m.markPrice, 1000n + 720_001n), 10_000_000n);   // dt capped at 10 x 8 h: 10%
  // the price move shares the budget: a full step leaves nothing, half a step leaves half (dt 1 halves the step first)
  assert.equal(oracleFundingCapE6(m, 101_000_000n, 1002n), 0n);
  assert.equal(oracleFundingCapE6(m, 100_999_990n, 1002n), 10n);
  assert.equal(oracleFundingCapE6(m, 100_500_000n, 1001n), 0n);          // dt 1: maxAllowed = 50 bps
  assert.throws(() => oracleFundingCapE6(m, 100_500_001n, 1001n), /exceeds the clamp/);
  assert.equal(oracleFundingCapE6({ ...m, fundingCfg: 0n }, m.markPrice, 1100n), 0n);
  assert.equal(oracleFundingCapE6({ ...m, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n }, 250_000_000n, 1100n), 0n);   // empty market: any price, no funding
  // only the cap is read: the three other fundingCfg fields do not change it
  assert.equal(oracleFundingCapE6({ ...m, fundingCfg: packFundingCfg({ baseIntE6: 100, deadbandE6: 500, maxFund8hBps: 100, decaySlots: 1440 }) }, m.markPrice, 1025n), 347n);
  assert.equal(LEAN_ABI.v2.caps.funding, "oracleSupplied"); assert.equal(LEAN_ABI.r4.caps.funding, "builtIn");
  const ix = updateOracle(P, { market: K(7), oracleAuth: K(8), price: 100_000_000n, fundingSign: 1, fundingE6: 347n });
  assert.deepEqual([ix.data.length, ix.data[0], ix.data.readBigUInt64LE(1), ix.data[9], ix.data.readBigUInt64LE(10)], [18, IX.UpdateOracle, 100_000_000n, 1, 347n]);
});

test("06b4f17 account lists: StartWindDown 1 account and no signer on v2 (r4: market + signer); RefreshLeg optFlag 1 refused for v2; CloseAccount bytes", () => {
  const w = startWindDown(P, { market: K(7) }, "v2");
  assert.deepEqual(w.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), [[K(7).toBase58(), false, true]]); assert.deepEqual([...w.data], [IX.StartWindDown]);
  assert.deepEqual(startWindDown(P, { market: K(7), caller: K(5) }, "v2").keys.length, 1);
  const w4 = startWindDown(P, { market: K(7), caller: K(5) });
  assert.deepEqual(w4.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), [[K(7).toBase58(), false, true], [K(5).toBase58(), true, false]]);
  assert.throws(() => startWindDown(P, { market: K(7) }), /needs the caller's signature/);
  assert.throws(() => refreshLeg(P, { dex: K(2), market: K(7), portfolio: K(9), forceHaircut: true, owner: K(5) }, "v2"), /forceHaircut \(optFlag 1\) does not exist on v2/);
  assert.deepEqual([...refreshLeg(P, { dex: K(2), market: K(7), portfolio: K(9), forceHaircut: true, owner: K(5) }).data], [IX.RefreshLeg, 1]);   // r4 unchanged
  assert.deepEqual([...refreshLeg(P, { dex: K(2), market: K(7), portfolio: K(9) }, "v2").data], [IX.RefreshLeg, 0]);
  const c = closeAccount(P, { account: K(7), authority: K(5), destination: K(6) });
  assert.deepEqual(c.keys.map((k) => [k.isSigner, k.isWritable]), [[false, true], [true, false], [false, true]]); assert.deepEqual([...c.data], [IX.CloseAccount]);
  for (const cap of ["exitWindow", "coreEvents", "deadFields", "idleSigners"] as const) { assert.equal(LEAN_ABI.v2.caps[cap], false); assert.equal(LEAN_ABI.r4.caps[cap], true); }
});

test("06b4f17 flat liquidation fee: a solvent takeover pays the full liqFeeBps of what it closes on v2; r4 keeps the deficit-scaled fee with its quarter floor", () => {
  const K0 = 1n << 62n, MK = "Mkt1111111111111111111111111111111111111111";
  const mk = (abi: "r4" | "v2"): MktState => ({ abi, key: MK, marketId: 7n, status: STATUS.ACTIVE, markPrice: 100_000_000n, lastOracleSlot: 100n, maxStaleness: 9000n, lastRampSlot: 0n,
    imBps: 2000n, mmBps: 1000n, liqFeeBps: 50n, maxMoveBps: 5n, minMm: 1_000_000n, maxFrontBps: 0n, realizedPool: 0n, insurance: 0n, insFronted: 0n, totalPosPnl: 0n,
    oiLong: 1_000_000n, oiShort: 1_000_000n, rawBasisLong: 1_000_000n, rawBasisShort: 1_000_000n, adlLong: ADL_ONE, adlShort: ADL_ONE, kLong: K0, kShort: K0, deficitMode: 0, activeLegs: 2n, buffer: 0n });
  // a 1.0 long at $100 (notional $100, MM $10) with equity $9.90: deficit $0.10, maxFee $0.50
  const pf = (): PflState => ({ key: "V", owner: "o", dex: "d", capital: 0n, totalLockedMm: 9_900_000n, totalMm: 10_000_000n, totalIm: 20_000_000n,
    legs: [{ index: 0, side: SIDE.LONG, market: MK, marketId: 7n, rawBasis: 1_000_000n, entryK: K0, posPnl: 0n, cachedMm: 10_000_000n, cachedIm: 20_000_000n, lastRefreshSlot: 100n, lockedMm: 9_900_000n, bankruptMark: 0 }] });
  const run = (abi: "r4" | "v2", reqQty: bigint) => { const p = pf(); return simLiquidate(mk(abi), p, p.legs[0], 101n, { mode: 1, reqQty }); };
  const v2 = run("v2", 0n), r4 = run("r4", 0n);
  assert.deepEqual([v2.ok, v2.deficit, v2.maxFee, v2.liqFee], [true, 100_000n, 500_000n, 500_000n]);            // flat: maxFee
  assert.deepEqual([r4.ok, r4.deficit, r4.maxFee, r4.liqFee], [true, 100_000n, 500_000n, 125_000n]);            // max(deficit, maxFee / 4)
  // a 40% slice: fee on the closed notional only — v2 $0.20, r4 max($0.10, $0.05) = $0.10
  const v2s = run("v2", 400_000n), r4s = run("r4", 400_000n);
  assert.deepEqual([v2s.ok, v2s.rawClose, v2s.maxFee, v2s.liqFee], [true, 400_000n, 200_000n, 200_000n]);
  assert.deepEqual([r4s.ok, r4s.rawClose, r4s.maxFee, r4s.liqFee], [true, 400_000n, 200_000n, 100_000n]);
  // #107 with the flat fee: the remainder must be at MM after it. 1.2% of the leg cures $0.114 (MM 10% - fee 0.5% of $1.20):
  // enough for the $0.10 deficit; 1.0% ($0.095) is not. The SMALLEST curing slice is where it was at dcf6996: there the
  // deficit exceeds maxFee and the old fee was maxFee too — the flat fee only costs the victim more on larger slices.
  assert.equal(run("v2", 12_000n).ok, true); assert.equal(run("v2", 10_000n).ok, false); assert.equal(run("v2", 10_000n).err, "invalidParams");
  assert.equal(run("r4", 12_000n).ok, true); assert.equal(run("r4", 10_000n).ok, false);
  assert.equal(LEAN_ABI.v2.caps.liqFee, "flat"); assert.equal(LEAN_ABI.r4.caps.liqFee, "deficitScaled");
});

test("06b4f17 realizeFlatLegs: a flat leg with pending PnL is refreshed on an ACTIVE v2 market, waits on a WINDDOWN one, and is claimed (ClaimResolved) on a RESOLVED one", async () => {
  const mktKey = new PublicKey(fx.known.fronted.market), pflKey = K(9);
  // a real v2 portfolio, slot 0 rewritten into a FLAT slot with $5 pending on the captured FRT market
  const pb = Buffer.from(B("portfolio")), o = 144;   // PflOff.headerSize; LegOff: side @1, market @16, rawBasis @48, posPnl @64
  pb.writeUInt8(SIDE.FLAT, o + 1); mktKey.toBuffer().copy(pb, o + 16); pb.writeBigUInt64LE(0n, o + 48); pb.writeBigUInt64LE(5_000_000n, o + 64);
  pb.writeUInt8(0, o + 104);   // slot 1 inactive: one leg only
  const conn = (status: number) => { const mb = Buffer.from(B("marketFronted")); mb.writeUInt8(status, 4);
    return { getAccountInfo: async () => ({ owner: P, data: pb }), getMultipleAccountsInfo: async () => [{ owner: P, data: mb }] } as unknown as Connection; };
  const { realizeFlatLegs } = await import("../../src/lean/refresh.js");
  const act = await realizeFlatLegs(conn(STATUS.ACTIVE), pflKey);
  assert.deepEqual(act.map((i) => [...i.data]), [[IX.RefreshLeg, 0]]);
  assert.deepEqual(await realizeFlatLegs(conn(STATUS.WINDDOWN), pflKey), []);   // 06b4f17: a RefreshLeg pays nothing off an ACTIVE market (dcf6996: it was the payout)
  const res = await realizeFlatLegs(conn(STATUS.RESOLVED), pflKey);
  assert.deepEqual(res.map((i) => [...i.data]), [[IX.ClaimResolved]]);
  assert.deepEqual(res[0].keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), [[fx.known.dex, false, true], [mktKey.toBase58(), false, true], [pflKey.toBase58(), false, true]]);
  assert.ok(res[0].programId.equals(P));
});

// ------------------------------------------------------------------ discover
test("discover with abi v2: the scan uses the v2 account size and the v2 memcmp offsets (and only finds v2 accounts)", async () => {
  const prog = K(40), dexA = Keypair.generate().publicKey;
  const mk = (size: number, dexOff: number) => { const b = Buffer.alloc(size); b.writeUInt32LE(MAGIC.MARKET, 0); dexA.toBuffer().copy(b, dexOff); return b; };
  const store = [{ pubkey: K(41), data: B("market") }, { pubkey: K(42), data: mk(464, 16) }, { pubkey: K(43), data: mk(416, 16) }, { pubkey: K(47), data: mk(400, 16) } /* a d5d3ee7 market: no live ABI */, { pubkey: K(44), data: B("dex") }, { pubkey: K(45), data: B("adapterCfg") }, { pubkey: K(46), data: B("oracleAmmCtx") }];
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
  assert.deepEqual(calls[1].filter((f) => "dataSize" in f), [{ dataSize: 464 }]);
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
const move = (m: MktState, d: bigint) => { m.markPrice += d; m.kLong += d * kScaleOf(m.abi); m.kShort -= d * kScaleOf(m.abi); return m; };   // d6d9c11: K moves by delta x K_SCALE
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
  { const pp = clone(pb), mm = clone(mb), WDS0 = mm.windDownSlot; const r = simLiquidate(mm, pp, pp.legs[0], SLOT, { mode: 0 }); assert.equal(r.ok, true); assert.ok(r.settle.shortfall > 0n); assert.equal(mm.deficitMode, 0); assert.equal(mm.insurance, $(50));   // insurance never absorbs bad debt
    // a603814: no buffer on this market -> the bankrupt Liquidate itself winds it down; the leg is closed without ADL
    assert.deepEqual([mm.status, mm.windDownSlot, r.settle.bufferPaid, r.settle.windDownTriggered, mm.oiLong, mm.rawBasisLong, mm.oiShort, mm.rawBasisShort, r.adlShortAfter], [STATUS.WINDDOWN, WDS0, 0n, true, 0n, 0n, E6, E6, ADL_ONE]); }   // #133.4: 06b4f17 :706-709 stores the status only, windDownSlot stays as it was
  // the same bankruptcy on a market whose buffer covers it: ACTIVE, the d5d3ee7 ADL (the other side keeps raw basis without oi)
  { const pp = clone(pb), mm = { ...clone(mb), buffer: $(5) }; const r = simLiquidate(mm, pp, pp.legs[0], SLOT, { mode: 0 }); const sf = r.settle.shortfall;
    assert.deepEqual([r.ok, r.settle.bufferPaid, r.settle.windDownTriggered, mm.status, mm.buffer, mm.cumBadDebtPaid, mm.oiLong, mm.oiShort, mm.rawBasisShort, r.adlShortAfter, mm.realizedPool], [true, sf, false, STATUS.ACTIVE, $(5) - sf, sf, 0n, 0n, E6, 0n, $(12)]); }
  // EXACT cover (buffer == bad debt): paid in full AND wound down — the test is "buffer == 0 after the charge"
  { const pp = clone(pb), probe = simLiquidate(clone(mb), clone(pb), clone(pb).legs[0], SLOT, { mode: 0 }).settle.shortfall, mm = { ...clone(mb), buffer: probe }; const r = simLiquidate(mm, pp, pp.legs[0], SLOT, { mode: 0 });
    assert.deepEqual([r.settle.bufferPaid, r.settle.windDownTriggered, mm.status, mm.buffer, mm.realizedPool], [probe, true, STATUS.WINDDOWN, 0n, $(12)]); }
  // buffer one atom above the bad debt: stays ACTIVE with 1 atom
  { const pp = clone(pb), probe = simLiquidate(clone(mb), clone(pb), clone(pb).legs[0], SLOT, { mode: 0 }).settle.shortfall, mm = { ...clone(mb), buffer: probe + 1n }; simLiquidate(mm, pp, pp.legs[0], SLOT, { mode: 0 }); assert.deepEqual([mm.status, mm.buffer], [STATUS.ACTIVE, 1n]); }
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

test("v2 fronting @ a603814: no ADL / ramp gate on the winner side; loser side — no write-off at bankruptcy, the buffer pays first (repaying the front), an emptied buffer winds the market down", () => {
  const ms = marketState("m", B("market"));
  assert.equal(ms.abi, "v2"); assert.equal(ms.maxFrontBps, 5_000n); assert.ok(ms.insFronted < E6); assert.equal(ms.deficitMode, 0); assert.equal(ms.minMm, 1_000_000n);
  const msf = marketState("m", B("marketFronted"));
  assert.equal(msf.abi, "v2"); assert.equal(msf.insFronted, BigInt(fx.known.fronted.insFronted)); assert.equal(msf.deficitMode, 0);
  assert.deepEqual([msf.status, msf.buffer, msf.cumBadDebtPaid, msf.windDownSlot], [STATUS.WINDDOWN, 0n, 1_000_000n, BigInt(fx.known.fronted.windDownSlot)]);   // marketState carries the a603814 fields on v2
  // winner: same realizeWinnerPnl on both ABIs
  const run = (maxFrontBps: bigint, o: Partial<MktState> = {}) => { const m = mkt({ maxFrontBps, ...o }); const p = pfl($(20), [leg(m, SIDE.LONG)]); move(m, $(3)); const r = simSettleLeg(m, p, p.legs[0], SLOT, false); return { r, m }; };
  const off = run(0n), on = run(10_000n);
  assert.deepEqual([off.r.fronted, off.r.realized, off.m.insurance, off.m.insFronted], [0n, 0n, $(50), 0n]);        // knob off: the winner waits for the losers (R_m only)
  assert.deepEqual([on.r.fronted, on.r.realized, on.m.insurance, on.m.insFronted], [$(3), $(3), $(47), $(3)]);      // fronted from insurance
  // cap: availIns = min(I, floor((I + fronted) * bps / 1e4) - fronted); coverage is all-or-nothing over the whole P+
  assert.deepEqual([run(600n).r.fronted, run(599n).r.fronted], [$(3), 0n]);                                          // 6% of $50 = $3 covers; 5.99% does not -> nothing fronted
  assert.equal(run(10_000n, { insurance: $(2.99) }).r.fronted, 0n);
  assert.equal(run(1000n, { insurance: $(46), insFronted: $(4) }).r.fronted, 0n);                                    // cap 10% of NAV $50 = $5, $4 already out -> $1 < $3
  // a603814: the ADL gate and the ramp cooldown are gone on v2 (r4 keeps both); in WINDDOWN every winner is escrowed (nothing paid, nothing fronted)
  for (const o of [{ lastRampSlot: SLOT - 150n }, { adlShort: ADL_ONE - 1n }, { adlLong: ADL_ONE - 1n }] as Partial<MktState>[]) { assert.ok(run(10_000n, o).r.fronted > 0n); assert.equal(run(10_000n, { ...o, abi: "r4" }).r.fronted, 0n); }
  { const w = run(10_000n, { status: STATUS.WINDDOWN }); assert.deepEqual([w.r.fronted, w.r.realized, w.r.gain, w.m.totalPosPnl, w.m.insurance], [0n, 0n, $(3), $(3), $(50)]); }
  { const w = run(10_000n, { status: STATUS.WINDDOWN, realizedPool: $(9) }); assert.deepEqual([w.r.realized, w.m.realizedPool], [0n, $(9)], "also with a full pot: no winner is paid while raw basis is open in a wind-down (d5d3ee7 paid 1:1 without a latched deficit)"); }
  assert.equal(run(10_000n, { lastRampSlot: SLOT - 151n }).r.fronted, $(3));
  // the front counter advances with every front, mod 2^64
  assert.equal(run(10_000n, { cumFronted: 7n }).m.cumFronted, 7n + $(3)); assert.equal(run(10_000n, { cumFronted: U64_MAX - 1n }).m.cumFronted, $(3) - 2n);

  // loser repays senior: insFronted first, then R_m. v2: NO ramp stamp; r4: stamped
  const repay = (abi: "v2" | "r4") => { const m = mkt({ abi, maxFrontBps: 10_000n, insurance: $(47), insFronted: $(3) }); const p = pfl($(11), [leg(m, SIDE.SHORT)]); move(m, $(4)); const r = simSettleLeg(m, p, p.legs[0], SLOT, false); return { r, m }; };
  const v = repay("v2"), o = repay("r4");
  for (const x of [v, o]) assert.deepEqual([x.r.ok, x.r.repaid, x.m.insFronted, x.m.insurance, x.m.realizedPool], [true, $(3), 0n, $(50), $(1)]);
  assert.deepEqual([v.r.rampStamped, v.m.lastRampSlot, o.r.rampStamped, o.m.lastRampSlot], [false, 0n, true, SLOT]);

  // bankrupt loser with an outstanding front: capital $8 against a $10 loss, $10 fronted
  const bust = (abi: "v2" | "r4", o: Partial<MktState> = {}) => { const m = mkt({ abi, maxFrontBps: 10_000n, insurance: $(40), insFronted: $(10), ...o }); const p = pfl($(8), [leg(m, SIDE.SHORT)]); move(m, $(10));
    const refresh = simSettleLeg(clone(m), clone(p), clone(p.legs[0]), SLOT, false); const r = simSettleLeg(m, p, p.legs[0], SLOT, true); return { refresh, r, m }; };
  const bv = bust("v2"), br = bust("r4");
  assert.equal(bv.refresh.ok, false); assert.equal(br.refresh.ok, false);                                            // RefreshLeg reverts 107 on both
  // v2 @ 1ec11db (writeOffShortfall :602-606, creditMarketFromLoser :502-515): nothing written off, the whole $2 is the ADL
  // shortfall, the $8 collected repays the front, $2 of it stays owed (frontUnpaid) — insurance is at $48 of its $50
  assert.deepEqual([bv.r.badDebt, bv.r.writtenOff, bv.r.shortfall, bv.r.repaid, bv.r.frontUnpaid], [$(2), 0n, $(2), $(8), $(2)]);
  // a603814: no deficitMode, no ramp stamp; the market has no buffer, so this settlement puts it into WINDDOWN
  assert.deepEqual([bv.m.insFronted, bv.m.insurance, bv.m.realizedPool, bv.m.deficitMode, bv.m.lastRampSlot, bv.m.status, bv.m.windDownSlot, bv.r.bufferPaid, bv.r.windDownTriggered, bv.r.rampStamped], [$(2), $(48), 0n, 0, 0n, STATUS.WINDDOWN, undefined, 0n, true, false]);   // #133.4: windDownSlot is not written at 06b4f17
  // a buffer smaller than the bad debt: all of it is paid, INTO THE FRONT first; the rest of the front stays unpaid; WINDDOWN
  const b1 = bust("v2", { buffer: $(1), cumFronted: $(10) });
  assert.deepEqual([b1.r.shortfall, b1.r.bufferPaid, b1.r.repaid, b1.r.frontUnpaid, b1.r.windDownTriggered, b1.m.buffer, b1.m.cumBadDebtPaid, b1.m.insFronted, b1.m.insurance, b1.m.realizedPool, b1.m.status, b1.m.cumRepaid], [$(2), $(1), $(9), $(1), true, 0n, $(1), $(1), $(49), 0n, STATUS.WINDDOWN, $(9)]);
  assert.equal(frontCounterProblem({ ...b1.m, status: b1.m.status }), null);
  // a buffer larger than the bad debt: the front is repaid in full, the market stays ACTIVE; `shortfall` stays the gross bad debt (the event value)
  const b5 = bust("v2", { buffer: $(5), cumFronted: $(10) });
  assert.deepEqual([b5.r.shortfall, b5.r.bufferPaid, b5.r.repaid, b5.r.frontUnpaid, b5.r.windDownTriggered, b5.m.buffer, b5.m.cumBadDebtPaid, b5.m.insFronted, b5.m.insurance, b5.m.status], [$(2), $(2), $(10), 0n, false, $(3), $(2), 0n, $(50), STATUS.ACTIVE]);
  // a buffer charge beyond the front goes to the pot: $10 loss, $4 fronted, buffer $5 -> front repaid 4, pot 6
  const b4 = bust("v2", { buffer: $(5), insFronted: $(4), insurance: $(46) });
  assert.deepEqual([b4.r.repaid, b4.m.insFronted, b4.m.realizedPool, b4.m.buffer], [$(4), 0n, $(6), $(3)]);
  assert.equal(br.r.bufferPaid, undefined); assert.equal(br.r.windDownTriggered, undefined);   // r4 results carry no buffer fields
  // r4 (e3e534d): the $2 is written off against insFronted (no ADL shortfall, no deficitMode), the $8 repays the rest
  assert.deepEqual([br.r.badDebt, br.r.writtenOff, br.r.shortfall, br.r.repaid, br.r.frontUnpaid], [$(2), $(2), 0n, $(8), 0n]);
  assert.deepEqual([br.m.insFronted, br.m.insurance, br.m.realizedPool, br.m.deficitMode, br.m.lastRampSlot], [0n, $(48), 0n, 0, SLOT]);
  // v2: a LATER loser of the same market repays the stale front ahead of R_m (insurance is senior to the winners)
  const later = pfl($(20), [leg(bv.m, SIDE.SHORT)]); move(bv.m, $(5)); const rl = simSettleLeg(bv.m, later, later.legs[0], SLOT + 1n, false);
  assert.deepEqual([rl.repaid, bv.m.insFronted, bv.m.insurance, bv.m.realizedPool], [$(2), 0n, $(50), $(3)]);
});

/** the captured fronted market is in WINDDOWN with an empty buffer (its bankruptcy ran the $1 buffer out); MF() is the
 *  same account made ACTIVE with a $1 buffer, so the front / pool tests below read "no problem". The ALERTs have their own test. */
const MF = () => { const b = Buffer.from(B("marketFronted")); b.writeUInt8(STATUS.ACTIVE, LEAN_ABI.v2.mkt.status); b.writeBigUInt64LE(1_000_000n, LEAN_ABI.v2.mkt.buffer!); return b; };
test("bounty monitor on v2 (a603814): the buffer is shown and keyed; an EMPTY buffer on an ACTIVE market, a foreign bufferAuth and a WINDDOWN market are ALERTs", () => {
  const prog = K(60), raw = B("marketFronted"), kf = fx.known.fronted, M = LEAN_ABI.v2.mkt;
  assert.equal(raw.readUInt8(M.status), STATUS.WINDDOWN); assert.equal(raw.readBigUInt64LE(M.buffer!), 0n);
  // as captured: WINDDOWN (set by the Liquidate that emptied the buffer)
  const w = decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 464 }], [], [{ owner: prog, data: raw }]);
  assert.deepEqual(w.problems, ["FRT market: WINDDOWN — anyone closes every open leg at the frozen mark now (op 13, no exit window); gains are paid after ResolveMarket by ClaimResolved"]);
  assert.match(w.line, / buf=\$0 status=WindDown /); assert.deepEqual([w.markets[0].buffer, w.markets[0].bufferAuth, w.markets[0].cumBadDebtPaid], [0n, null, 1_000_000n]);
  // ACTIVE with a funded buffer: no problem; the buffer is in the line and in the key
  const ok = decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 464 }], [], [{ owner: prog, data: MF() }]);
  assert.deepEqual(ok.problems, []); assert.match(ok.line, / buf=\$1 status=Active /); assert.ok(ok.key.includes("+b100/")); assert.notEqual(ok.key, w.key);
  // a buffer payment / withdrawal changes the key
  const half = MF(); half.writeBigUInt64LE(500_000n, M.buffer!);
  assert.notEqual(decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 464 }], [], [{ owner: prog, data: half }]).key, ok.key);
  // ACTIVE with an EMPTY buffer: the next bankruptcy ends the market
  const empty = MF(); empty.writeBigUInt64LE(0n, M.buffer!);
  const e = decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 464 }], [], [{ owner: prog, data: empty }]);
  assert.deepEqual(e.problems, ["FRT market: buffer EMPTY while ACTIVE — the next bankruptcy, of any size, winds the market down in the liquidation itself"]);
  assert.deepEqual(decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 464, bufferFloor: 0n }], [], [{ owner: prog, data: empty }]).problems, [], "bufferFloor 0: a market run without a buffer on purpose");
  assert.match(decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 464, bufferFloor: 2_000_000n }], [], [{ owner: prog, data: MF() }]).problems[0], /buffer \$1 below the floor \$2/);
  // the manifest's bufferAuth is compared with the on-chain key (zero here)
  assert.deepEqual(decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 464, bufferAuth: null }], [], [{ owner: prog, data: MF() }]).problems, []);
  assert.match(decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 464, bufferAuth: K(9) }], [], [{ owner: prog, data: MF() }]).problems[0], /FRT market: bufferAuth ZERO != expected /);
  const btc = decodeBountySnapshot(prog, [{ symbol: "BTC", marketSize: 464, bufferAuth: new PublicKey(fx.known.bufferAuth) }], [], [{ owner: prog, data: B("market") }]);
  assert.deepEqual(btc.problems, []); assert.equal(btc.markets[0].buffer, BigInt(fx.known.bufferDeposited)); assert.equal(btc.markets[0].bufferAuth!.toBase58(), fx.known.bufferAuth);
  // r4 markets carry none of this (no buffer field; byte 5 = its deficitMode is not an alert of this monitor)
  const r4m = Buffer.alloc(MARKET_SIZE); r4m.writeUInt32LE(MAGIC.MARKET, 0); r4m.writeUInt8(1, 5);
  const r4s = decodeBountySnapshot(prog, [{ symbol: "BTC" }], [], [{ owner: prog, data: r4m }]);
  assert.deepEqual(r4s.problems, []); assert.equal(r4s.markets[0].buffer, undefined); assert.doesNotMatch(r4s.line, /buf=/);
});

test("bounty monitor on v2 (1ec11db) markets: an outstanding front is shown next to the (lower) insurance and is part of the change key", () => {
  const prog = K(60), acc = (n: string) => ({ owner: prog, data: n === "marketFronted" ? MF() : B(n) });
  const s = decodeBountySnapshot(prog, [{ symbol: "BTC", marketSize: 464, insuranceAuth: new PublicKey(fx.known.insuranceAuth) }, { symbol: "FRT", marketSize: 464 }], [], [acc("market"), acc("marketFronted")]);
  const kf = fx.known.fronted;
  assert.deepEqual(s.problems, []);
  const mb = parseMarket(B("market")), usd = (n: bigint) => (Number(n) / 1e6).toString();
  assert.deepEqual([s.markets[0].insFronted, s.markets[1].insFronted, s.markets[1].insurance], [mb.insFronted, BigInt(kf.insFronted), BigInt(kf.insurance)]);
  assert.equal(s.markets[0].insuranceAuth!.toBase58(), fx.known.insuranceAuth); assert.equal(s.markets[1].insuranceAuth!.toBase58(), kf.insuranceAuth);
  assert.ok(s.line.startsWith(`BTC ins=$${usd(mb.insurance)}${mb.insFronted > 0n ? ` fronted=$${usd(mb.insFronted)}` : ""} buf=$${usd(mb.buffer!)} status=Active `), s.line);
  assert.ok(s.line.includes(`FRT ins=$${usd(BigInt(kf.insurance))} fronted=$${usd(BigInt(kf.insFronted))} buf=$1 status=Active `), s.line);
  assert.ok(s.key.includes(`+f${BigInt(kf.insFronted) / 10_000n}+b100/`));
  // 1ec11db: the manifest's insuranceAuth is compared with the on-chain one — a different key owning the insurance is an ALERT
  const bad = decodeBountySnapshot(prog, [{ symbol: "BTC", marketSize: 464, insuranceAuth: K(9) }, { symbol: "FRT", marketSize: 464, insuranceAuth: null }], [], [acc("market"), acc("marketFronted")]);
  assert.equal(bad.problems.length, 2); assert.match(bad.line, /ALERT=BTC market: insuranceAuth .* != expected .*; FRT market: insuranceAuth .* != expected ZERO/);
  assert.notEqual(bad.key, s.key);
});

test("bounty monitor, module-pool insurance (1ec11db): the prize is OUR receipt's shares — cash value, forfeitable front, pool / receipt checks", () => {
  const prog = K(60), mod = K(61), kf = fx.known.fronted, pool = new PublicKey(kf.insuranceAuth), mktKey = new PublicKey(kf.market);
  const spec = { symbol: "FRT", program: mod, pool, market: mktKey, owner: new PublicKey(kf.lp1), cooldownSlots: 0n };
  const accs = (poolData = B("insPool"), rcData = B("insReceipt"), owner = mod) => [{ owner: prog, data: MF() }, { owner, data: poolData }, { owner: mod, data: rcData }];
  const s = decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 464, insuranceAuth: pool }], [], accs(), { insPools: [spec] });
  assert.deepEqual(s.problems, []);
  // LP1: 11,999,000 of 18,181,818 shares; I $18.98, F $1.02 (the smoke's FRT market right after the bankruptcy: $7.98 from the loser + $1.00 from the buffer repaid)
  const st = s.insPools![0], S = 18_181_818n, sh = 11_999_000n;
  assert.deepEqual([st.ok, st.shares, st.totalShares, st.cooldownSlots], [true, sh, S, 0n]);
  assert.equal(st.cash, (sh * 18_980_000n) / S); assert.equal(st.cash, 12_525_756n);   // == what LP1's Withdraw paid on devnet
  assert.equal(st.fronted, (sh * 20_000_000n) / S - st.cash); assert.equal(st.fronted, 673_144n);
  assert.match(s.line, /insLp=FRT:\$12\.525756\+\$0\.673144 fronted \(11999000\/18181818 shares\)$/);
  assert.ok(s.key.endsWith("|insLp,FRT:11999000/1252|"), s.key);
  // without the extra the snapshot is what it was
  const plain = decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 464, insuranceAuth: pool }], [], accs().slice(0, 1));
  assert.ok(s.line.startsWith(plain.line) && s.key.startsWith(plain.key));
  // our shares dropped (somebody withdrew with the owner key): a different key, lower value
  const rc2 = Buffer.from(B("insReceipt")); rc2.writeBigUInt64LE(1_000_000n, 8);
  const less = decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 464, insuranceAuth: pool }], [], accs(B("insPool"), rc2), { insPools: [spec] });
  assert.notEqual(less.key, s.key); assert.equal(less.insPools![0].shares, 1_000_000n); assert.deepEqual(less.problems, []);
  // ALERTs: pool owned by another program, wrong cooldown, a receipt of another owner / pool, missing accounts
  const p = (x: { problems: string[] }) => x.problems.join(" | ");
  assert.match(p(decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 464 }], [], accs(B("insPool"), B("insReceipt"), K(62)), { insPools: [spec] })), /FRT insPool: owner .* != program/);
  assert.match(p(decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 464 }], [], accs(), { insPools: [{ ...spec, cooldownSlots: 48n }] })), /cooldownSlots 0 != expected 48/);
  assert.match(p(decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 464 }], [], accs(), { insPools: [{ ...spec, owner: K(63) }] })), /insReceipt: owner .* != expected/);
  assert.match(p(decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 464 }], [], accs(), { insPools: [{ ...spec, pool: K(64) }] })), /insuranceAuth is not this pool.*receipt\.pool/);
  assert.match(p(decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 464 }], [], [accs()[0], null, null], { insPools: [spec] })), /FRT insPool: account not found/);
  assert.throws(() => decodeBountySnapshot(prog, [{ symbol: "FRT", marketSize: 464 }], [], accs().slice(0, 2), { insPools: [spec] }), /expected 3 accounts/);
});

test("single-leg wind-down (d5d3ee7 Change 1, unchanged at a603814): op 13 closes ONE leg in WINDDOWN, any order empties the haircut pre-states in exactly (open legs) steps; op 15 is gone on v2", () => {
  assert.equal(LEAN_ABI.v2.caps.windDown, "singleLeg"); assert.equal(LEAN_ABI.r4.caps.windDown, "pair");
  assert.deepEqual(V2_CODE.percolator, { len: 97_032, sha256: "8526e42287f30d959d2fddbf64063954d096ba31ea37677427aa35f73291dafc" });   // 06b4f17 built with lean-svm dd12ad9 (dcf6996: 103,536 B 395fdd2f…)
  assert.deepEqual(LEAN_ABI.v2.removedOps.core, [1, 3, 15, 18, 20]); assert.deepEqual(LEAN_ABI.r4.removedOps.core, []);
  // builders: op 15 throws for v2 and is byte-identical for r4; op 13 is [13] + (dex, market, portfolio) writable, no signer
  const [P, D, M, A, B] = [1, 2, 3, 4, 5].map((n) => new PublicKey(Buffer.alloc(32, n)));
  assert.throws(() => forceClosePair(P, { dex: D, market: M, longPortfolio: A, shortPortfolio: B }, "v2"), /ForceClosePair: core op 15 does not exist on the v2 ABI \(08abab6\): it fails 123/);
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

test("simWindDownCloseLeg / planWindDown @ 06b4f17: settle with buffer charge / write-off, no exit window, order, payout only by ClaimResolved after the resolve", () => {
  const K0 = 1n << 62n, MK = "Mkt1111111111111111111111111111111111111111";
  const mk = (o: Partial<MktState> = {}): MktState => ({ abi: "v2", key: MK, marketId: 7n, status: STATUS.WINDDOWN, markPrice: 111_000_000n, lastOracleSlot: 90n, maxStaleness: 9000n, lastRampSlot: 0n,
    imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, maxMoveBps: 100n, minMm: 1_000_000n, maxFrontBps: 0n, realizedPool: 20_960_000n, insurance: 0n, insFronted: 0n, totalPosPnl: 0n,
    oiLong: 1_000_000n, oiShort: 1_000_000n, rawBasisLong: 3_000_000n, rawBasisShort: 1_000_000n, adlLong: 333_333_333n, adlShort: ADL_ONE, kLong: K0 + 11_000_000n * 10_000n, kShort: K0 - 11_000_000n * 10_000n, deficitMode: 0,
    windDownSlot: 100n, exitWindow: 10n, activeLegs: 2n, ...o });
  const leg = (side: number, raw: bigint, locked: bigint): LegState => ({ index: 0, side, market: MK, marketId: 7n, rawBasis: raw, entryK: K0, posPnl: 0n, cachedMm: locked, cachedIm: locked, lastRefreshSlot: 95n, lockedMm: locked, bankruptMark: 0 });
  const pf = (key: string, capital: bigint, l: LegState): PflState => ({ key, owner: "o", dex: "d", capital, totalLockedMm: l.lockedMm, totalMm: l.cachedMm, totalIm: l.cachedIm, legs: [l] });
  assert.equal(POS_SCALE, 1_000_000n);
  const long0 = pf("L", 60_000_000n, leg(SIDE.LONG, 3_000_000n, 6_660_000n)), short1 = pf("S", 30_000_000n, leg(SIDE.SHORT, 1_000_000n, 6_660_000n));
  // gates. 06b4f17 writes neither windDownSlot nor exitWindow (both read 0): the close passes at once. The kernel still
  // honours the two fields when a caller sets them (the HISTORY rule: 117 before windDownSlot + exitWindow)
  assert.equal(simWindDownCloseLeg(mk({ windDownSlot: 0n, exitWindow: 0n }), clonePfl(short1), clonePfl(short1).legs[0], 1n).ok, true);
  assert.equal(planWindDown(mk({ windDownSlot: 0n, exitWindow: 0n }), [long0, short1], 1n).phase, "close");
  assert.equal(simWindDownCloseLeg(mk(), clonePfl(short1), clonePfl(short1).legs[0], 109n).err, "exitWindowActive");
  assert.equal(simWindDownCloseLeg(mk({ status: STATUS.ACTIVE }), clonePfl(short1), clonePfl(short1).legs[0], 200n).err, "nonzeroOi");
  assert.equal(simWindDownCloseLeg(mk({ status: STATUS.RESOLVED }), clonePfl(short1), clonePfl(short1).legs[0], 200n).err, "invalidStatus");
  assert.throws(() => simWindDownCloseLeg(mk({ abi: "r4" }), clonePfl(short1), clonePfl(short1).legs[0], 200n), /v2 @ d5d3ee7 only/);
  // plan: exit window, then loser first, winner second
  assert.equal(planWindDown(mk(), [long0, short1], 105n).phase, "exitWindow");
  const plan = planWindDown(mk(), [long0, short1], 110n);
  assert.deepEqual([plan.phase, plan.unlockSlot, plan.sideSumOk, plan.closes.map((c) => [c.portfolio, c.pnl, c.badDebt])], ["close", 110n, true, [["S", -11_000_000n, 0n], ["L", 33_000_000n, 0n]]]);
  // run it: the short pays $11 into the pot, its margin is released; the long's $33 stays PENDING: at 06b4f17 nothing is
  // paid off an ACTIVE market — a RefreshLeg of the flat slot pays 0 — until ResolveMarket fixes the ratio 31.96 / 33,
  // then ClaimResolved pays floor(33 * 31.96 / 33) = $31.96
  const m = mk(), S = clonePfl(short1), L = clonePfl(long0);
  const r1 = simWindDownCloseLeg(m, S, S.legs[0], 110n);
  assert.deepEqual([r1.ok, r1.oiClosed, r1.settle.loss, r1.settle.shortfall, m.realizedPool, m.oiLong, m.oiShort, m.rawBasisShort, m.adlShort, S.capital, S.totalLockedMm, S.totalMm, S.legs[0].side, m.activeLegs, m.status],
    [true, 1_000_000n, 11_000_000n, 0n, 31_960_000n, 1_000_000n, 0n, 0n, ADL_ONE, 25_660_000n, 0n, 0n, SIDE.FLAT, 1n, STATUS.WINDDOWN]);
  assert.equal(planWindDown(m, [L, S], 111n).closes.length, 1);
  const r2 = simWindDownCloseLeg(m, L, L.legs[0], 111n);
  assert.deepEqual([r2.ok, r2.oiClosed, r2.settle.gain, r2.settle.realized, L.legs[0].posPnl, m.totalPosPnl, m.oiLong, m.rawBasisLong, m.adlLong, L.capital, m.activeLegs, m.status],
    [true, 1_000_000n, 33_000_000n, 0n, 33_000_000n, 33_000_000n, 0n, 0n, ADL_ONE, 66_660_000n, 0n, STATUS.WINDDOWN]);
  const after = planWindDown(m, [L, S], 112n);
  assert.deepEqual([after.phase, after.realizes], ["resolve", [{ portfolio: "L", legIndex: 0, posPnl: 33_000_000n }]]);
  assert.match(after.detail, /ResolveMarket, then ClaimResolved for 1 flat leg/);
  const noPay = simSettleLeg(m, L, L.legs[0], 112n, false);
  assert.deepEqual([noPay.ok, noPay.realized, L.legs[0].posPnl, L.capital, m.realizedPool, m.totalPosPnl], [true, 0n, 33_000_000n, 66_660_000n, 31_960_000n, 33_000_000n]);
  assert.deepEqual(resolveRatio(m), { resolvedNum: 31_960_000n, resolvedDen: 33_000_000n });
  assert.throws(() => planResolvedClaims(m, resolveRatio(m), [L, S]), /not RESOLVED/);
  { const mc = cloneMkt(m), Lc = clonePfl(L); mc.status = STATUS.RESOLVED;
    assert.deepEqual(planResolvedClaims(mc, resolveRatio(m), [Lc, S]), [{ portfolio: "L", legIndex: 0, posPnl: 33_000_000n, pay: 31_960_000n }]); }
  const pay = simResolveAndClaim(m, [L, S]);
  assert.deepEqual([pay.paid.get("L"), pay.resolvedNum, pay.resolvedDen, pay.dust, L.capital, L.legs[0].posPnl, m.realizedPool, m.totalPosPnl, m.status], [31_960_000n, 31_960_000n, 33_000_000n, 0n, 98_620_000n, 0n, 0n, 0n, STATUS.RESOLVED]);
  // r4 keeps the RefreshLeg payout (golden-fixture behaviour): the same flat slot is paid by simSettleLeg there
  { const mr: MktState = { ...mk({ abi: "r4", deficitMode: 1, realizedPool: 31_960_000n, totalPosPnl: 33_000_000n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, kLong: K0, kShort: K0 }) };
    const Lr = pf("L", 66_660_000n, { ...leg(SIDE.FLAT, 0n, 0n), posPnl: 33_000_000n });
    assert.equal(simSettleLeg(mr, Lr, Lr.legs[0], 112n, false).realized, 31_960_000n); }
  // a BANKRUPT leg closed by op 13: no Liquidate, no fee — without a buffer the bad debt is written off; it goes first
  const poor = pf("B", 2_000_000n, leg(SIDE.SHORT, 1_000_000n, 6_660_000n));
  const m2 = mk({ deficitMode: 0, realizedPool: 0n, rawBasisLong: 1_000_000n, adlLong: ADL_ONE }), B = clonePfl(poor);
  assert.deepEqual(planWindDown(m2, [long0, poor], 110n).closes.map((c) => [c.portfolio, c.badDebt]), [["B", 2_340_000n], ["L", 0n]]);
  const rb = simWindDownCloseLeg(m2, B, B.legs[0], 110n);
  assert.deepEqual([rb.ok, rb.settle.badDebt, rb.settle.shortfall, rb.settle.bufferPaid, m2.realizedPool, B.capital, B.totalLockedMm], [true, 2_340_000n, 2_340_000n, 0n, 8_660_000n, 0n, 0n]);
  // a603814: op 13 charges the buffer too — $1 of the $2.34 is paid, the pot gets it (no front here); a buffer that covers it all leaves the winner whole
  { const m3 = mk({ realizedPool: 0n, rawBasisLong: 1_000_000n, adlLong: ADL_ONE, buffer: 1_000_000n }), B3 = clonePfl(poor), r3 = simWindDownCloseLeg(m3, B3, B3.legs[0], 110n);
    assert.deepEqual([r3.settle.shortfall, r3.settle.bufferPaid, r3.settle.windDownTriggered, m3.buffer, m3.cumBadDebtPaid, m3.realizedPool, m3.status], [2_340_000n, 1_000_000n, false, 0n, 1_000_000n, 9_660_000n, STATUS.WINDDOWN]); }
  { const m4 = mk({ realizedPool: 0n, rawBasisLong: 1_000_000n, adlLong: ADL_ONE, buffer: 5_000_000n }), B4 = clonePfl(poor), L4 = pf("L", 60_000_000n, leg(SIDE.LONG, 1_000_000n, 6_660_000n));
    simWindDownCloseLeg(m4, B4, B4.legs[0], 110n); simWindDownCloseLeg(m4, L4, L4.legs[0], 110n); const p4 = simResolveAndClaim(m4, [L4, B4]);
    assert.deepEqual([m4.buffer, m4.cumBadDebtPaid, p4.paid.get("L"), m4.realizedPool, p4.dust], [2_660_000n, 2_340_000n, 11_000_000n, 0n, 0n]); }
  // PAYOUT ORDER (the d5d3ee7 finding): two winners, a solvent loser and a bankrupt one, no buffer. Every closing order pays the same
  { const mkPo = () => mk({ realizedPool: 0n, oiLong: 1_000_000n, oiShort: 1_000_000n, rawBasisLong: 1_000_000n, rawBasisShort: 1_000_000n, adlLong: ADL_ONE, activeLegs: 4n, markPrice: 117_000_000n, kLong: K0 + 17_000_000n * 10_000n, kShort: K0 - 17_000_000n * 10_000n });
    const mkP = () => ({ W1: pf("W1", 17_000_000n, leg(SIDE.LONG, 500_000n, 3_000_000n)), W2: pf("W2", 17_000_000n, leg(SIDE.LONG, 500_000n, 3_000_000n)), LA: pf("LA", 27_000_000n, leg(SIDE.SHORT, 500_000n, 3_000_000n)), X: pf("X", 4_480_000n, leg(SIDE.SHORT, 500_000n, 3_000_000n)) });
    const runPo = (order: ("W1" | "W2" | "LA" | "X")[]) => { const m = mkPo(), P = mkP(); for (const n of order) simWindDownCloseLeg(m, P[n], P[n].legs[0], 110n); simResolveAndClaim(m, Object.values(P));
      return [P.W1.capital - 20_000_000n, P.W2.capital - 20_000_000n, m.realizedPool, m.totalPosPnl]; };
    const adv = runPo(["LA", "W1", "X", "W2"]), fair = runPo(["X", "W2", "W1", "LA"]);
    assert.deepEqual(adv, [7_990_000n, 7_990_000n, 0n, 0n]); assert.deepEqual(fair, adv);   // each winner: $8.50 gain, $7.99 paid (d5d3ee7, adversarial order: $8.50 / $7.48)
    for (const order of [["W1", "W2", "LA", "X"], ["W2", "X", "LA", "W1"], ["LA", "X", "W1", "W2"]] as const) assert.deepEqual(runPo([...order]), adv); }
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

/** the d5d3ee7 ELFs (history: all five were replaced at a603814) */
const D5D3EE7_CODE = {
  percolator: { len: 121_824, sha256: "52bb58c09e5c749f2a868fe38e1053104a75fe43c8b17869fa24ccb15faafdaa" },
  oracle_adapter: { len: 19_408, sha256: "801830f6b451b4a1d2cadc76dc17f72a0b84b89dbe6477b83b04402bf78fa45d" },
  reward_module: { len: 27_520, sha256: "be86c43e88dbfae29a99f1fd2f23cb8e4a0e5663c46ba83525c2bd0c16578521" },
  insurance_module: { len: 17_120, sha256: "30bde70eede407feb85f42182e187493317e034d0fbcc49a6bb1e26cdffe5314" },
  oracle_amm_matcher: { len: 25_968, sha256: "68624c5d04f53fcd7c7ed2004f17a9c7320e02f5c9af5bf6e4d1814bb48efb7f" },
} as const;
test("HISTORY a29033c devnet smoke manifest: programs == the pinned build, the three haircut wind-downs finished permissionlessly and paid out", () => {
  const dev = JSON.parse(fs.readFileSync(new URL("../../lean-devnet/a29033c/manifest-v2-devnet.json", import.meta.url), "utf8"));
  assert.equal(manifestAbi(dev), "v2"); assert.equal(dev.commit, "a29033c"); assert.equal(dev.cluster, "devnet"); assert.equal(dev.ammVault.layout, "1ec11db");
  // history: a29033c's percolator.so (op 15 still existed); the other four ELFs are the 1ec11db..d5d3ee7 builds (all five changed at a603814)
  assert.deepEqual({ len: dev.programs.percolator.len, sha256: dev.programs.percolator.sha256 }, { len: 127_288, sha256: "0fc730ce249ab94cd04fa5ceb975ad483e1b418539c69569139f04adb9edd3e4" });
  for (const p of ["oracle_adapter", "reward_module", "insurance_module", "oracle_amm_matcher"] as const) assert.deepEqual({ len: dev.programs[p].len, sha256: dev.programs[p].sha256 }, D5D3EE7_CODE[p]);
  assert.deepEqual(Object.keys(dev.smoke.wd), ["FCP", "FCS", "FCD"]);
  assert.deepEqual(dev.smoke.wd.FCP.emptied.steps, ["ForceClosePair(long0)"]); assert.equal(dev.smoke.wd.FCP.emptied.old1ec11db.stuck, true);
  assert.deepEqual(dev.smoke.wd.FCS.emptied.steps, ["ForceClosePair(long0)", "ForceClosePair(long1)"]);
  assert.deepEqual(dev.smoke.wd.FCD.emptied.steps, ["ClearDeadLeg(long1)", "ForceClosePair(long0)"]);
  for (const t of ["FCP", "FCS", "FCD"]) { const w = dev.smoke.wd[t];
    assert.equal(w.haircut.adlLong, "333333333"); assert.ok(w.resolved.sig && w.windDown.signer === dev.liquidator.owner && BigInt(w.windDown.oracleAgeSlots) < 400n);
    assert.equal(BigInt(w.withdrawn.deposits) - BigInt(w.withdrawn.out), BigInt(w.withdrawn.rewardPot) + BigInt(w.withdrawn.dust)); }
});

test("HISTORY d5d3ee7 devnet smoke manifest: programs == the d5d3ee7 build; FCP / FCS / FCD emptied by one Op 13 per open leg and paid out; the stale-oracle cross wind-down", () => {
  const dev = JSON.parse(fs.readFileSync(new URL("../../lean-devnet/d5d3ee7/manifest-v2-devnet.json", import.meta.url), "utf8"));
  assert.equal(manifestAbi(dev), "v2"); assert.equal(dev.commit, "d5d3ee7"); assert.equal(dev.cluster, "devnet"); assert.equal(dev.ammVault.layout, "1ec11db");
  for (const p of ["percolator", "oracle_adapter", "reward_module", "insurance_module", "oracle_amm_matcher"] as const) { assert.deepEqual({ len: dev.programs[p].len, sha256: dev.programs[p].sha256 }, D5D3EE7_CODE[p]); assert.notEqual(D5D3EE7_CODE[p].sha256, V2_CODE[p].sha256, `${p} changed at a603814`); }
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

// ------------------------------------------------------------------ a603814: buffer ops, wrapping counters
test("a603814 ops 24 / 25: DepositBuffer / WithdrawBuffer bytes and accounts; they do not exist on r4", () => {
  const [P, D, M, S, T, MI, VA] = [1, 2, 3, 4, 5, 6, 7].map((n) => new PublicKey(Buffer.alloc(32, n)));
  const V = { dex: D, mint: MI, vault: VA };
  assert.deepEqual([IX.DepositBuffer, IX.WithdrawBuffer], [24, 25]);
  const dep = depositBuffer(P, V, { market: M, depositor: S, sourceToken: T, amount: 2_500_000n });
  assert.deepEqual([...dep.data], [24, ...Buffer.from(new BigUint64Array([2_500_000n]).buffer)]); assert.equal(dep.data.length, 9);
  const TOK = dep.keys[6].pubkey.toBase58();
  assert.deepEqual(dep.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]),
    [[D.toBase58(), false, true], [M.toBase58(), false, true], [S.toBase58(), true, false], [T.toBase58(), false, true], [MI.toBase58(), false, false], [VA.toBase58(), false, true], [TOK, false, false]]);
  assert.equal(TOK, "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
  const wd = withdrawBuffer(P, V, { market: M, bufferAuth: S, destToken: T, amount: 1n });
  assert.deepEqual([...wd.data], [25, 1, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(wd.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), dep.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]));   // same 7 accounts: the signer is bufferAuth, the token account the destination
  // same account list as the insurance ops 8 / 9 of the v2 core
  assert.throws(() => depositBuffer(P, V, { market: M, depositor: S, sourceToken: T, amount: 0n }), /amount must be > 0/);
  assert.throws(() => withdrawBuffer(P, V, { market: M, bufferAuth: S, destToken: T, amount: 0n }), /amount must be > 0/);
  assert.throws(() => depositBuffer(P, V, { market: M, depositor: S, sourceToken: VA, amount: 1n }), /distinct|same/i);
  assert.throws(() => depositBuffer(P, V, { market: M, depositor: S, sourceToken: T, amount: 1n }, "r4"), /op 24 does not exist on the r4 ABI \(e3e534d\)/);
  assert.throws(() => withdrawBuffer(P, V, { market: M, bufferAuth: S, destToken: T, amount: 1n }, "r4"), /op 25 does not exist on the r4 ABI \(e3e534d\)/);
  assert.equal(LEAN_ABI.v2.caps.badDebt, "buffer"); assert.equal(LEAN_ABI.r4.caps.badDebt, "deficitLatch");
  assert.ok(!LEAN_ABI.v2.removedOps.core.includes(24) && !LEAN_ABI.v2.removedOps.core.includes(25));
});

test("a603814 flow counters WRAP at 2^64: wrapAdd64 / wrapSub64, the front identity mod 2^64, and the simulation across the wrap", () => {
  const TOP = 1n << 64n;
  assert.equal(U64_MAX, TOP - 1n);
  assert.equal(wrapAdd64(U64_MAX, 1n), 0n); assert.equal(wrapAdd64(U64_MAX - 4n, 10n), 5n); assert.equal(wrapAdd64(5n, 7n), 12n);
  // a delta read across the wrap is still exact; comparing the raw values would say the counter went DOWN
  assert.equal(wrapSub64(5n, U64_MAX - 4n), 10n); assert.equal(wrapSub64(12n, 5n), 7n); assert.equal(wrapSub64(0n, 0n), 0n);
  // identity insFronted + cumRepaid == cumFronted (mod 2^64) on ACTIVE / WINDDOWN markets
  assert.equal(frontCounterProblem({ status: STATUS.ACTIVE, insFronted: 3n, cumFronted: 10n, cumRepaid: 7n }), null);
  assert.equal(frontCounterProblem({ status: STATUS.WINDDOWN, insFronted: 10n, cumFronted: 5n, cumRepaid: U64_MAX - 4n }), null, "cumFronted wrapped, cumRepaid not yet");
  assert.match(frontCounterProblem({ status: STATUS.ACTIVE, insFronted: 3n, cumFronted: 10n, cumRepaid: 6n })!, /insFronted 3 \+ cumRepaid 6 != cumFronted 10/);
  // RESOLVED: the resolve zeroes insFronted and leaves the counters — not a problem; a layout without counters (r4) is never checked
  assert.equal(frontCounterProblem({ status: STATUS.RESOLVED, insFronted: 0n, cumFronted: 10n, cumRepaid: 7n }), null);
  assert.equal(frontCounterProblem({ status: STATUS.ACTIVE, insFronted: 3n }), null);
  // the simulation follows the program's wrapping arithmetic: front $3 with cumFronted 2 below the top, repay it with cumRepaid 1 below the top
  const m = mkt({ maxFrontBps: 10_000n, cumFronted: U64_MAX - 1n, cumRepaid: U64_MAX - 1n, insFronted: 0n });
  const w = pfl($(20), [leg(m, SIDE.LONG)]), l = pfl($(20), [leg(m, SIDE.SHORT)]); move(m, $(3));
  const f = simSettleLeg(m, w, w.legs[0], SLOT, false);
  assert.deepEqual([f.fronted, m.insFronted, m.cumFronted, m.cumRepaid], [$(3), $(3), $(3) - 2n, U64_MAX - 1n]); assert.equal(frontCounterProblem(m), null);
  const r = simSettleLeg(m, l, l.legs[0], SLOT, false);
  assert.deepEqual([r.repaid, m.insFronted, m.cumFronted, m.cumRepaid], [$(3), 0n, $(3) - 2n, $(3) - 2n]); assert.equal(frontCounterProblem(m), null);
  // cumBadDebtPaid wraps the same way (and nothing reads it: the buffer charge itself is min(shortfall, buffer))
  const mb = move(mkt({ buffer: $(5), cumBadDebtPaid: U64_MAX }), -$(12)), pb = pfl($(10.1), [leg(mkt(), SIDE.LONG)]); pb.legs[0].market = mb.key;
  const q = simLiquidate(mb, pb, pb.legs[0], SLOT, { mode: 0 });
  assert.deepEqual([q.settle.bufferPaid, mb.cumBadDebtPaid, mb.buffer], [q.settle.shortfall, q.settle.shortfall - 1n, $(5) - q.settle.shortfall]);
  // r4 states never grow these fields
  const m4 = mkt({ abi: "r4", maxFrontBps: 10_000n }), w4 = pfl($(20), [leg(m4, SIDE.LONG)]); move(m4, $(3)); simSettleLeg(m4, w4, w4.legs[0], SLOT, false);
  assert.deepEqual([m4.cumFronted, m4.buffer, m4.insFronted], [undefined, undefined, $(3)]);
});

test("06b4f17 devnet smoke manifest: programs == the pinned build; buffer-covered bankruptcies keep the market ACTIVE (B1 105), the wind-down pays pro rata in every order by resolve + claim, the pre-wind-down queue jump, the funding hook, CloseAccount of a market", () => {
  const dev = JSON.parse(fs.readFileSync(new URL("../../lean-devnet/06b4f17/manifest-v2-devnet-smoke.json", import.meta.url), "utf8")), sm = dev.smoke;
  assert.equal(manifestAbi(dev), "v2"); assert.equal(dev.commit, "06b4f17"); assert.equal(dev.fundingCfg, null); assert.equal(dev.cluster, "devnet"); assert.equal(dev.ammVault.layout, "1ec11db");
  for (const p of ["percolator", "oracle_adapter", "reward_module", "insurance_module", "oracle_amm_matcher"] as const) assert.deepEqual({ len: dev.programs[p].len, sha256: dev.programs[p].sha256 }, V2_CODE[p]);
  for (const s of ["BTC", "ETH"]) { assert.equal(dev.markets[s].bufferDeposited, "5000000"); assert.equal(dev.markets[s].bufferAuthMode, "wallet"); }
  // 10: the bankruptcy ($1.04) is paid by the $2 buffer, StartWindDown with a fresh oracle is refused, the wind-down came through the stale oracle
  assert.deepEqual(Object.keys(sm.wd), ["FCP", "FCS", "FCD"]);
  for (const t of ["FCP", "FCS", "FCD"]) { const w = sm.wd[t];
    assert.equal(w.haircut.adlLong, "333333333"); assert.equal(w.haircut.bufferPaid, w.haircut.shortfall); assert.equal(BigInt(w.haircut.bufferLeft), 2_000_000n - BigInt(w.haircut.shortfall));
    assert.match(w.windDown.b1StartWindDownFreshAfterBankruptcy, /105 oracleNotStale/); assert.equal(w.windDown.path, "stale oracle"); assert.ok(BigInt(w.windDown.oracleAgeSlots) > 150n);
    assert.equal(w.windDown.op13InExitWindow, "OK");   // 06b4f17: no exit window — op 13 right after StartWindDown (dcf6996: 117)
    assert.match(w.windDown.op15, /123 invalidInstruction/); assert.ok((w.windDown.op13WhileActive as string[]).every((x) => x.endsWith(" 118")));
    assert.ok(BigInt(w.paid.total) >= 32_999_990n && BigInt(w.paid.total) <= 33_000_000n, "winners paid in full (d5d3ee7: $31.96)");
    assert.equal(BigInt(w.bufferOut.sweptToRewardPot) + BigInt(w.bufferOut.withdrawn), BigInt(w.bufferOut.left)); }
  assert.deepEqual([sm.wd.FCP.emptied.by, sm.wd.FCS.emptied.by, sm.wd.FCP.bufferOut.withdrawn, sm.wd.FCS.bufferOut.sweptToRewardPot], ["stranger", "keeper", "0", "0"]);
  // 7 / 8: buffer $1 < bad debt $2.02 -> $1.02 of front unpaid, WINDDOWN by the liquidation; XB without a buffer
  assert.deepEqual([sm.frt.roundB.badDebt, sm.frt.roundB.bufferPaid, sm.frt.roundB.unpaid], ["2020000", "1000000", "1020000"]); assert.match(sm.frt.roundB.sims.windDownAfter, /101 invalidStatus/);
  assert.equal(sm.frt.roundB.sims.op13InExitWindow, "OK"); assert.equal(sm.frt.roundB.windDownSlot, "0");   // 06b4f17: op 13 at once; windDownSlot is not written
  assert.equal(BigInt(sm.frt.roundB.lp1Loss) + BigInt(sm.frt.roundB.lp2Loss), 1_020_000n + BigInt(sm.frt.roundB.deadShareCash));
  assert.match(sm.cross.bankrupt.windDownBy, /Liquidate/);
  // 11 / 11b PO: inside the wind-down both orders pay $7.99 / $7.99 on chain; refreshed BEFORE the wind-down W1 keeps $8.50 and W2 gets $7.48
  assert.deepEqual([sm.xw.closed.actual.W1, sm.xw.closed.actual.W2], ["7990000", "7990000"]); assert.deepEqual(sm.xw.closed.order, ["LA", "W1", "X", "W2"]);
  assert.deepEqual([sm.po.XV.closed.order[0], sm.po.XV.closed.total.W1, sm.po.XV.closed.total.W2], ["X", "7990000", "7990000"]);
  assert.deepEqual([sm.po.XQ.closed.total.W1, sm.po.XQ.closed.total.W2, sm.po.XQ.closed.badDebt], ["8500000", "7480000", "1020000"]);
  // XU: a buffer larger than the bad debt — both winners whole, the buffer pays X's bad debt in the wind-down (Op 13 charges it too)
  assert.deepEqual([sm.po.XU.closed.total.W1, sm.po.XU.closed.total.W2, sm.po.XU.closed.bufferPaid], ["8500000", "8500000", "1020000"]);
  // 12 BUF: covered bankruptcy (pair nets the buffer charge minus the fee), fronting under ADL, exact cover -> WINDDOWN, insurance whole
  assert.deepEqual([sm.buf.covered.shortfall, sm.buf.covered.bufferPaid, sm.buf.covered.pairNet, sm.buf.exact.shortfall], ["1020000", "1020000", "1000000", "1020000"]);
  assert.match(sm.buf.covered.startWindDown, /105 oracleNotStale/); assert.ok(BigInt(sm.buf.frontAdl.fronted) > 0n && BigInt(sm.buf.frontAdl.adlLong) < ADL_ONE);
  assert.equal(sm.buf.withdrawn.cumBadDebtPaid, "2040000"); assert.equal(sm.exit.buffersLeft, "0");
  // 13 funding hook (06b4f17): fundE6 inside the cap moves exactly that much per unit from the named side to the other
  for (const k of ["longsPay", "shortsPay"]) { const f = sm.fnd[k];
    assert.ok(BigInt(f.fundE6) > 0n && BigInt(f.fundE6) <= BigInt(f.capAtLanding)); assert.equal(BigInt(f.payer), -BigInt(f.fundE6)); assert.equal(f.receiver, f.fundE6);   // 1.0 unit: fundE6 atoms
    for (const s of ["overCap", "sign2", "fullStepPlusFunding"]) assert.match(f.sims[s], /104 oracleClamp/); }
  assert.match(sm.fnd.empty.withFunding, /104 oracleClamp/); assert.match(sm.fnd.empty.signOnly, /104 oracleClamp/); assert.equal(sm.fnd.empty.snap, "OK");
  // the cap at the recorded dt: $100 x 100 bps x dt / 72000
  assert.equal(oracleFundingCapE6({ markPrice: 100_000_000n, maxMoveBps: 100n, fundingCfg: packFundingCapV2(100), lastOracleSlot: 0n, oiLong: 1n, oiShort: 1n, rawBasisLong: 1n, rawBasisShort: 1n }, 100_000_000n, BigInt(sm.fnd.longsPay.dt)), BigInt(sm.fnd.longsPay.capAtLanding));
  // 14 CloseAccount (06b4f17): a drained RESOLVED market closed by a stranger who got its rent; portfolio rules; old account lists accepted
  assert.ok(sm.cls.marketClosed.rentLamports > 0 && sm.cls.marketClosed.to === sm.wd.FCP.windDown.signer && sm.cls.marketClosed.to !== dev.upgradeAuthority); assert.match(sm.cls.portfolioProbe.withCapital, /119 nonzeroState/); assert.match(sm.cls.portfolioProbe.nonOwner, /111 ownerMismatch/);
  assert.deepEqual([sm.oldForms.create4, sm.oldForms.create5NoSigner, sm.oldForms.create5Signer], ["OK", "OK", "OK"]); assert.match(sm.oldForms.windDown1, /105 oracleNotStale/); assert.match(sm.oldForms.windDown2, /105 oracleNotStale/);
  for (const n of ["FRT", "XB"]) { const r = n === "FRT" ? sm.frt.resolved : sm.cross.resolved; assert.match(r.tombstone, /123 invalidInstruction/); }   // op 18 is gone
});

// ------------------------------------------------------------------ d6d9c11: K_SCALE, opening spread cap, keeper firewall
test("d6d9c11 K_SCALE: a leg's PnL is rawBasis x dK / (POS_SCALE x 10_000) on v2 and rawBasis x dK / POS_SCALE on r4; projectOracleK scales the price delta", () => {
  // the same $3 move on a 1.5-unit long: r4 K moves by 3e6, v2 K by 3e10; both settle to $4.50
  const r4 = { abi: "r4" as const, markPrice: 100n * E6, kLong: K_ZERO, kShort: K_ZERO, adlLong: ADL_ONE, adlShort: ADL_ONE, oiLong: 3n * E6, oiShort: 3n * E6, rawBasisLong: 3n * E6, rawBasisShort: 3n * E6 };
  const v2 = { ...r4, abi: "v2" as const };
  const k4 = projectOracleK(r4, 103n * E6), k2 = projectOracleK(v2, 103n * E6);
  assert.deepEqual([k4.kLong - K_ZERO, K_ZERO - k4.kShort], [3n * E6, 3n * E6]);
  assert.deepEqual([k2.kLong - K_ZERO, K_ZERO - k2.kShort], [30_000n * E6, 30_000n * E6]);
  const long = { side: SIDE.LONG, rawBasis: 1_500_000n, entryK: K_ZERO }, short = { ...long, side: SIDE.SHORT };
  assert.deepEqual(classifyLeg(long, k4), { class: "winner", pnl: 4_500_000n }); assert.deepEqual(classifyLeg(long, k2), { class: "winner", pnl: 4_500_000n });
  assert.deepEqual(classifyLeg(short, k4), { class: "loser", pnl: -4_500_000n }); assert.deepEqual(classifyLeg(short, k2), { class: "loser", pnl: -4_500_000n });
  // a v2 K read with the r4 scale would be 10,000x too large — the abi tag is what selects the divisor
  assert.deepEqual(classifyLeg(long, { kLong: k2.kLong, kShort: k2.kShort }), { class: "winner", pnl: 45_000_000_000n });
  // reduced side (oi 1 of raw 3): the loser pays ceil(oi x dK / raw) per raw unit — at K_SCALE the rounding is 1e-10 per unit, not 1e-6
  const red = projectOracleK({ ...v2, oiLong: E6, rawBasisLong: 3n * E6 }, 100n * E6 - 1n);
  assert.equal(K_ZERO - red.kLong, 3334n);   // ceil(1e6 x 10_000 / 3e6): r4 would pay ceil(1/3) = 1 whole K unit, 3x the true loss
  const m = mkt(), l = leg(m, SIDE.SHORT), p = pfl($(20), [l]);
  move(m, $(3));
  assert.equal(m.kLong - K_ZERO, 30_000n * E6); assert.equal(unsettledPnl(m, l), -$(3));
  assert.equal(simSettleLeg(m, p, l, SLOT, false).ok, true); assert.equal(l.entryK, m.kShort);
});
test("06b4f17: the CORE opening band is IM - MM on v2 (the 8 x maxMove term of issue #20 is gone) and maxMove on r4", () => {
  assert.equal(openSpreadCapBps("v2", { maxMoveBps: 4n, imBps: 1000n, mmBps: 500n }), 500n);    // dcf6996: 32
  assert.equal(openSpreadCapBps("v2", { maxMoveBps: 10n, imBps: 520n, mmBps: 500n }), 20n);     // the IM - MM gap, as before
  assert.equal(openSpreadCapBps("v2", { maxMoveBps: 12n, imBps: 2000n, mmBps: 1000n }), 1000n); // dcf6996: 96
  assert.equal(openSpreadCapBps("v2", { maxMoveBps: 5n, imBps: 2000n, mmBps: 1000n }), 1000n);  // round 5 (dcf6996: 40)
  assert.equal(openSpreadCapBps("v2", { maxMoveBps: 200n, imBps: 2000n, mmBps: 1000n }), 1000n);
  assert.equal(openSpreadCapBps("r4", { maxMoveBps: 100n, imBps: 1000n, mmBps: 600n }), 100n);
  assert.equal(LEAN_ABI.v2.caps.openCap, "imGap"); assert.equal(LEAN_ABI.r4.caps.openCap, "maxMove");
  // fastest mark: maxMove every second slot or maxMove >> 1 every slot
  assert.equal(slotsToMoveBps(1000n, 20n), 99n); assert.equal(slotsToMoveBps(1000n, 12n), 167n); assert.equal(slotsToMoveBps(1000n, 10n), 199n);
  assert.equal(slotsToMoveBps(1000n, 5n), 399n);   // odd: 5 >> 1 = 2 per slot would take 500; a full step every second slot takes 399
  assert.equal(slotsToMoveBps(500n, 5n), 199n); assert.equal(slotsToMoveBps(25n, 5n), 9n);
});
test("d6d9c11 Change 4 (keeper): a loser is refreshed once its loss eats FIREWALL bps of its own posPnl + lockedMm, first, whatever its size; r4 has no such trigger", () => {
  const m = mkt({ oiLong: 10n * E6, oiShort: 10n * E6, rawBasisLong: 10n * E6, rawBasisShort: 10n * E6 });
  // two shorts with plenty of free capital: 1.0 (lockedMm $6) and 0.02 (lockedMm = minMm $1)
  const big = pfl($(500), [leg(m, SIDE.SHORT, E6)]), small = pfl($(500), [leg(m, SIDE.SHORT, 20_000n)]);
  move(m, $(2));                                    // big loses $2.00 (33% of $6), small $0.04 (4% of $1)
  const ev = (mm: MktState) => [big, small].flatMap((p) => evaluatePortfolio(p, new Map([[mm.key, mm]]), SLOT));
  const POL = { ...DEFAULT_LIQUIDATOR_POLICY, refreshMinLoss: $(1000), firewallBps: 2500n };
  let e = ev(m);
  assert.deepEqual(e.map((x) => x.firewall), [$(6), $(1)]); assert.deepEqual(e.map(firewallUsedBps), [3333n, 400n]);
  let plan = planTick(e, new Map([[m.key, m]]), POL, SLOT);
  assert.deepEqual(plan.refreshes.map((r) => [r.eval.portfolio, r.trigger]), [[big.key, "firewall"]]);
  assert.equal(planTick(e, new Map([[m.key, m]]), { ...POL, firewallBps: 0n }, SLOT).refreshes.length, 0);   // off: only the dollar threshold
  move(m, $(11));                                   // +$13: small has lost $0.26 (26% of its $1), big $13 (217%: free capital still pays it)
  e = ev(m); plan = planTick(e, new Map([[m.key, m]]), POL, SLOT);
  assert.deepEqual(plan.refreshes.map((r) => [r.eval.portfolio, r.trigger]), [[big.key, "firewall"], [small.key, "firewall"]]);   // most consumed first
  // r4: no firewall field, no trigger
  const m4: MktState = { ...m, abi: "r4", kLong: K_ZERO + (m.kLong - K_ZERO) / 10_000n, kShort: K_ZERO - (K_ZERO - m.kShort) / 10_000n };
  const e4 = [big, small].flatMap((p) => evaluatePortfolio(p, new Map([[m4.key, m4]]), SLOT));
  assert.ok(e4.every((x) => x.firewall === undefined && firewallUsedBps(x) === 0n));
  assert.equal(planTick(e4, new Map([[m4.key, m4]]), POL, SLOT).refreshes.length, 0);
});

// ------------------------------------------------------------------ dcf6996: matcher band = the opening cap, mode-1 closes unbanded
test("06b4f17: matchers are handed the opening cap IM - MM (r4: maxMove); a v2 OracleAmm mode-1 close has no band, mode 0 / 4 fills keep it (604)", () => {
  assert.equal(LEAN_ABI.v2.caps.matcherBand, "openCap"); assert.equal(LEAN_ABI.r4.caps.matcherBand, "maxMove");
  assert.equal(matcherBandBps("v2", { maxMoveBps: 5n, imBps: 2000n, mmBps: 1000n }), 1000n);    // round 5 (dcf6996: 40)
  assert.equal(matcherBandBps("v2", { maxMoveBps: 4n, imBps: 1000n, mmBps: 500n }), 500n);
  assert.equal(matcherBandBps("r4", { maxMoveBps: 100n, imBps: 1000n, mmBps: 600n }), 100n);
  const c = parseOracleAmmCtx(B("oracleAmmCtx")), mark = 100_000_000n;
  const code = (f: () => unknown) => { try { f(); return 0; } catch (e) { return e instanceof OracleAmmQuoteError ? e.code : -1; } };
  const q = (mode: number, takerIsLong: boolean, feed: bigint, band = 40n) => ({ marketId: 1n, maxQty: 100n, markPrice: mark, maxMoveBps: band, feed: { price: feed, conf: 50_000n }, slot: c.slots[0].lastQuoteSlot + 5n, mode, takerIsLong });
  const flat = { capital: 20_000_000n, totalLockedMm: 0n, legs: [] as never[] };
  const lpLong = { capital: 20_000_000n, totalLockedMm: 1_000_000n, legs: [{ marketId: 1n, side: SIDE.LONG, rawBasis: 200n, lockedMm: 1_000_000n }] as never[] };
  const lpShort = { capital: 20_000_000n, totalLockedMm: 1_000_000n, legs: [{ marketId: 1n, side: SIDE.SHORT, rawBasis: 200n, lockedMm: 1_000_000n }] as never[] };
  // the quotes below are evaluated at a 40 bps band (the dcf6996 value at maxMove 5; the matcher is the same ELF) and,
  // where marked, at the 1000 bps band 06b4f17 hands it at IM 2000 / MM 1000
  // mark == feed, conf 5 bps: an open fits a 40 bps band and not a raw 5 bps one (d6d9c11)
  assert.equal(code(() => oracleAmmQuote(c, flat, q(TRADE_MODE.NETTED, true, mark))), 0);
  assert.equal(code(() => oracleAmmQuote(c, flat, q(TRADE_MODE.NETTED, true, mark, 1000n))), 0);
  assert.equal(code(() => oracleAmmQuote(c, flat, q(TRADE_MODE.NETTED, true, mark, 5n))), 604);
  // feed 5% above the mark: opens and a mode-4 reducing buy are rejected ...
  const up = 105_000_000n, down = 95_000_000n;
  assert.equal(code(() => oracleAmmQuote(c, flat, q(TRADE_MODE.NETTED, true, up))), 604);
  assert.equal(code(() => oracleAmmQuote(c, lpLong, q(TRADE_MODE.NETTED, true, up))), 604);
  // 06b4f17's band: a feed 5% (and 9%) above the mark is INSIDE it — the open fills, priced off the feed; 11% is out again
  assert.equal(code(() => oracleAmmQuote(c, flat, q(TRADE_MODE.NETTED, true, up, 1000n))), 0);
  assert.ok(oracleAmmQuote(c, flat, q(TRADE_MODE.NETTED, true, up, 1000n)).execPrice > up);
  assert.equal(code(() => oracleAmmQuote(c, flat, q(TRADE_MODE.NETTED, true, 107_000_000n, 1000n))), 0);
  assert.equal(code(() => oracleAmmQuote(c, flat, q(TRADE_MODE.NETTED, true, 109_000_000n, 1000n))), 604);   // feed + conf + edge (25% lag surcharge) is past mark + 10%
  // ... the taker's mode-1 close fills at the feed-side reference, far outside the band, in both directions
  const exitBuy = oracleAmmQuote(c, lpLong, q(TRADE_MODE.CLOSE, false, up));     // a short taker buys back from the long AMM
  assert.ok(exitBuy.execPrice > up && exitBuy.execPrice > (mark * 10_040n) / 10_000n);
  const exitSell = oracleAmmQuote(c, lpShort, q(TRADE_MODE.CLOSE, true, down));  // a long taker sells to the short AMM
  assert.ok(exitSell.execPrice < down && exitSell.execPrice < (mark * 9_960n) / 10_000n);
  // inside the band the mode-1 price is the same formula as before (no clamp was active): equal to the mode-4 reducing price
  assert.equal(oracleAmmQuote(c, lpLong, q(TRADE_MODE.CLOSE, false, mark)).execPrice, oracleAmmQuote(c, lpLong, q(TRADE_MODE.NETTED, true, mark)).execPrice);
});

// ---------------------------------------------------------------- issue #133 (audit of the 06b4f17 port)
import { snapshotDex } from "../../src/lean/discover.js";

test("#133.2 snapshotDex scans the markets with the Dex account's ABI: a v2 DEX gets its 464-byte markets (and no INSR scan), an r4 DEX is scanned as before", async () => {
  const prog = Keypair.generate().publicKey, dexKey = new PublicKey(fx.known.dex), mktKey = new PublicKey(fx.known.market), K = () => Keypair.generate().publicKey;
  const dexData = B("dex"), vault = parseDex(dexData).vault;
  const otherDex = Buffer.from(B("market")); K().toBuffer().copy(otherDex, LEAN_ABI.v2.mkt.dex);
  const r4Dex = Buffer.alloc(DEX_SIZE); r4Dex.writeUInt32LE(MAGIC.DEX, 0);
  const r4DexKey = K(), r4Mkt = Buffer.alloc(MARKET_SIZE); r4Mkt.writeUInt32LE(MAGIC.MARKET, 0); r4DexKey.toBuffer().copy(r4Mkt, MktOff.dex);
  const store = [{ pubkey: mktKey, data: B("market") }, { pubkey: K(), data: otherDex }, { pubkey: K(), data: r4Mkt }, { pubkey: K(), data: B("portfolio") }];
  const scans: number[] = [];
  const conn = {
    getAccountInfo: async (k: PublicKey) => (k.equals(dexKey) ? { data: dexData } : k.equals(r4DexKey) ? { data: r4Dex } : null),
    getTokenAccountBalance: async (_k: PublicKey) => ({ value: { amount: "123" } }),
    getProgramAccounts: async (_p: PublicKey, cfg: { filters?: GetProgramAccountsFilter[] }) => {
      const filters = cfg.filters ?? [];
      scans.push((filters.find((f) => "dataSize" in f) as { dataSize: number } | undefined)?.dataSize ?? -1);   // -1: the INSR scan (by magic only)
      return store.filter((a) => filters.every((f) => {
        if ("dataSize" in f) return a.data.length === f.dataSize;
        const want = Buffer.from(bs58.decode(f.memcmp.bytes));
        return a.data.length >= f.memcmp.offset + want.length && a.data.subarray(f.memcmp.offset, f.memcmp.offset + want.length).equals(want);
      })).map((a) => ({ pubkey: a.pubkey, account: { data: a.data, lamports: 1 } }));
    },
  } as unknown as Connection;
  const s = await snapshotDex(conn, prog, dexKey);
  assert.equal(s.dex.abi, "v2");
  assert.deepEqual(s.markets.map((m) => m.address.toBase58()), [mktKey.toBase58()]);          // before: [] (scanned as 416-byte r4 markets)
  assert.equal(s.markets[0].data.abi, "v2"); assert.equal(s.portfolios.length, 1); assert.deepEqual(s.receipts, []); assert.equal(s.vaultTokenBalance, 123n);
  assert.deepEqual([...scans].sort((a, b) => a - b), [464, 976]);                             // markets + portfolios; no INSR scan on v2
  assert.ok(vault instanceof PublicKey);
  scans.length = 0;
  const r = await snapshotDex(conn, prog, r4DexKey);                                           // r4: 416-byte markets and the receipt scan, as before
  assert.equal(r.dex.abi, "r4"); assert.equal(r.markets.length, 1); assert.equal(r.markets[0].data.abi, "r4");
  assert.deepEqual([...scans].sort((a, b) => a - b), [-1, MARKET_SIZE, 976]);
});

test("#133.3 checkDexInvariants: a v2 market in WINDDOWN may have one side closed before the other (Op 13 closes one leg); every other state keeps oiLong == oiShort, r4 always", () => {
  const d = parseDex(B("dex")), m = parseMarket(B("market"));
  const rest = { ...m, marketId: 2n, insurance: d.totalInsurance - m.insurance, rewardAccrued: d.totalRewards - m.rewardAccrued, realizedPool: d.totalResidual - m.realizedPool, buffer: d.totalBuffer! - m.buffer!, insFronted: 0n, cumFronted: 0n, cumRepaid: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n };
  const oi = (x: typeof m) => checkDexInvariants(d, d.vaultBalance, [x, rest], []).problems.filter((p) => /oi/i.test(p) && !/Σ/.test(p));
  const raw = m.rawBasisLong > m.rawBasisShort ? m.rawBasisLong : m.rawBasisShort, base = { ...m, maxOi: 10n * raw, rawBasisLong: raw, rawBasisShort: raw, oiLong: raw, oiShort: raw };
  assert.ok(raw > 0n);
  assert.deepEqual(oi({ ...base, status: STATUS.ACTIVE }), []);
  // mid wind-down: the long legs are closed, the shorts are still open
  const mid = { ...base, status: STATUS.WINDDOWN, oiLong: 0n, rawBasisLong: 0n };
  assert.deepEqual(oi(mid), []);
  assert.equal(oi({ ...mid, status: STATUS.ACTIVE }).length, 1); assert.match(oi({ ...mid, status: STATUS.ACTIVE })[0], /oiLong 0 != oiShort/);     // ACTIVE: still an alarm
  assert.equal(oi({ ...mid, status: STATUS.RESOLVED }).length, 1);                                                                               // ResolveMarket needs both at 0
  assert.equal(oi({ ...mid, abi: "r4" as const }).filter((p) => /oiLong 0 != oiShort/.test(p)).length, 1);                                       // r4 winds down in pairs
  // the other bounds still hold on the open side while the sides differ
  assert.match(oi({ ...mid, maxOi: raw - 1n })[0], /oiShort \d+ > maxOi/);
  assert.match(oi({ ...mid, oiShort: raw + 1n })[0], /oiShort \d+ > rawBasisShort/);
});
