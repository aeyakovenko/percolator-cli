/** Fixed-input snapshot of the code paths the live keepers run: the parsers, the liquidator's settlement /
 *  liquidation / wind-down arithmetic and planners, the adapter crank predictor and the instruction bytes — evaluated on
 *  the accounts of the live mainnet deployment as they were at one slot (mainnet-r7-state.json), on stressed copies of
 *  them (mark shifts, an ADL-reduced side, WINDDOWN) and on fixed instruction arguments. tests/lean/live-golden.test.ts
 *  compares a digest of every entry with mainnet-r7-golden.json. */
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import * as L from "../../../src/lean/index.js";

export interface LiveState { slot: number; ids: Record<string, string>; accounts: Record<string, { owner: string; data: string }> }

/** JSON-able form: bigint -> "123n", PublicKey -> base58, Buffer -> hex, instruction -> {programId, keys, data} */
export function normalize(v: any): any {
  if (typeof v === "bigint") return `${v}n`;
  if (v instanceof PublicKey) return v.toBase58();
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return `hex:${Buffer.from(v).toString("hex")}`;
  if (v instanceof Map) return [...v.entries()].map(([k, x]) => [normalize(k), normalize(x)]);
  if (v instanceof Set) return [...v.values()].map(normalize);
  if (v instanceof TransactionInstruction) return { programId: v.programId.toBase58(), keys: v.keys.map((k) => `${k.pubkey.toBase58()}${k.isSigner ? ":S" : ""}${k.isWritable ? ":W" : ""}`), data: Buffer.from(v.data).toString("hex") };
  if (Array.isArray(v)) return v.map(normalize);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, normalize(v[k])]));
  return v;
}

export function liveSnapshot(state: LiveState): Record<string, any> {
  const out: Record<string, any> = {};
  const put = (name: string, f: () => any) => { try { out[name] = normalize(f()); } catch (e) { out[name] = `THROWS ${(e as Error).message}`; } };
  const ids = state.ids, P = ids.percolator, slot = BigInt(state.slot);
  const acc = (k: string) => Buffer.from(state.accounts[k].data, "base64");
  const byOwner = (owner: string, size: number) => Object.keys(state.accounts).filter((k) => state.accounts[k].owner === owner && acc(k).length === size).sort();

  // ---- parsers
  for (const k of byOwner(P, L.DEX_SIZE)) put(`parseDex ${k}`, () => L.parseDex(acc(k)));
  for (const k of byOwner(P, L.MARKET_SIZE)) put(`parseMarket ${k}`, () => L.parseMarket(acc(k)));
  for (const k of byOwner(P, L.PORTFOLIO_SIZE)) put(`parsePortfolio ${k}`, () => L.parsePortfolio(acc(k)));
  for (const k of byOwner(ids.oracleAmmMatcher, L.ORACLE_AMM_CTX_SIZE)) put(`parseOracleAmmCtx ${k}`, () => L.parseOracleAmmCtx(acc(k)));
  for (const k of byOwner(ids.oracleAdapter, L.ADAPTER_CFG_SIZE)) put(`parseAdapterConfig ${k}`, () => L.parseAdapterConfig(acc(k)));
  for (const k of [...byOwner(ids.rewardModule, L.REWARD_CFG_SIZE_V1), ...byOwner(ids.rewardModule, L.REWARD_CFG_SIZE)].sort()) put(`parseRewardCfg ${k}`, () => L.parseRewardCfg(acc(k)));
  for (const k of byOwner(ids.insuranceModule, L.INS_POOL_SIZE)) put(`parseInsPool ${k}`, () => L.parseInsPool(acc(k)));
  for (const k of byOwner(ids.insuranceModule, L.MODULE_INS_RECEIPT_SIZE)) put(`parseModuleInsReceipt ${k}`, () => L.parseModuleInsReceipt(acc(k)));
  for (const k of Object.keys(state.accounts).filter((k) => acc(k).length === 134).sort()) {
    put(`parsePriceUpdateV2 ${k}`, () => L.parsePriceUpdateV2(acc(k)));
    put(`readOracleFeed ${k}`, () => L.readOracleFeed(1, acc(k), 1_000_000_000n, { slot, unixTs: 1_800_000_000n }));
  }
  for (const k of Object.keys(state.accounts).sort()) put(`accountKind ${k}`, () => L.accountKind(acc(k)));

  // ---- liquidator arithmetic on the state as it was and on shifted marks
  const mkKeys = byOwner(P, L.MARKET_SIZE), pfKeys = byOwner(P, L.PORTFOLIO_SIZE);
  const baseMkts = () => new Map<string, L.MktState>(mkKeys.map((k) => [k, L.marketState(k, acc(k))]));
  const pfls = () => pfKeys.map((k) => L.portfolioState(k, acc(k)));
  put("marketState", () => [...baseMkts().values()]);
  put("portfolioState", () => pfls());
  const liqPfl = () => L.portfolioState(ids.liquidatorPfl, acc(ids.liquidatorPfl));
  const pol = (takeover: boolean): L.LiquidatorPolicy => ({ ...L.DEFAULT_LIQUIDATOR_POLICY, takeover, firewallBps: 2500n, ownPortfolios: new Set([ids.ammLp, ids.userCross]) });
  for (const [shift, which] of [[0n, "all"], [600n, "all"], [-600n, "all"], [4000n, "all"], [-4000n, "all"], ...mkKeys.flatMap((k): [bigint, string][] => [[600n, k], [-600n, k]])] as [bigint, string][]) {
    const tag = `shift ${shift} ${which === "all" ? "all" : which.slice(0, 6)}`;
    const mk = () => {
      const ms = baseMkts();
      for (const m of ms.values()) {
        if (shift === 0n || (which !== "all" && which !== m.key)) continue;
        const np = m.markPrice + (m.markPrice * shift) / 10_000n, kk = L.projectOracleK(m, np);
        m.kLong = kk.kLong; m.kShort = kk.kShort; m.markPrice = np; m.lastOracleSlot = slot;
      }
      return ms;
    };
    put(`${tag} projectOracleK`, () => [...mk().values()].map((m) => [m.key, m.kLong, m.kShort, m.markPrice]));
    put(`${tag} evaluatePortfolio`, () => pfls().map((p) => L.evaluatePortfolio(p, mk(), slot + 1n)));
    for (const t of [false, true]) put(`${tag} planTick takeover=${t}`, () => { const ms = mk(); 
      // `unserved` came with #151, after the golden: without a `canServe` it is empty, and the rest is as recorded
      const { unserved, ...plan } = L.planTick(pfls().flatMap((p) => L.evaluatePortfolio(p, ms, slot + 1n)), ms, pol(t));
      return unserved.length ? { unserved, ...plan } : plan; });
    for (const p0 of pfls()) for (const l of p0.legs) {
      if (l.side === L.SIDE.FLAT) continue;
      const id = `${tag} ${p0.key.slice(0, 6)} leg${l.index}`;
      put(`${id} pnl / notional / closable`, () => { const m = mk().get(l.market)!; return [L.unsettledPnl(m, l), L.legNotional(m, l), L.legClosableQty(m, l), L.unloadOwnQty(m, l)]; });
      for (const mode of [0, 1] as const) for (const req of [0n, l.rawBasis / 3n]) put(`${id} simLiquidationBundle mode${mode} req${req}`, () => L.simLiquidationBundle(L.clonePfl(p0), l.index, mk(), slot + 1n, mode, req));
      put(`${id} planTakeoverSlice`, () => L.planTakeoverSlice(L.clonePfl(p0), l.index, mk(), liqPfl(), slot + 1n, { slice: true, safetyBps: 100n }));
      put(`${id} simSettleLeg`, () => { const ms = mk(), p = L.clonePfl(p0); const r = L.simSettleLeg(ms.get(l.market)!, p, p.legs.find((x) => x.index === l.index)!, slot + 1n, true); return [r, p, ms.get(l.market)]; });
      put(`${id} simWindDownCloseBundle`, () => { const ms = mk(); ms.get(l.market)!.status = L.STATUS.WINDDOWN; return L.simWindDownCloseBundle(L.clonePfl(p0), l.index, ms, slot + 1n); });
    }
    for (const k of mkKeys) {
      put(`${tag} planWindDown ${k.slice(0, 6)}`, () => { const ms = mk(); ms.get(k)!.status = L.STATUS.WINDDOWN; return L.planWindDown(ms.get(k)!, pfls()); });
      put(`${tag} resolveRatio ${k.slice(0, 6)}`, () => L.resolveRatio(mk().get(k)!));
    }
  }
  // an ADL-reduced side (ceil quantities, dust margin, the wind-down guards): halve one side's open interest
  for (const k of mkKeys) for (const side of ["oiLong", "oiShort"] as const) {
    const mk = () => { const ms = baseMkts(); const m = ms.get(k)!; m[side] = m[side] / 2n + 1n; return ms; };
    put(`adl ${k.slice(0, 6)} ${side} evaluatePortfolio`, () => pfls().map((p) => L.evaluatePortfolio(p, mk(), slot + 1n)));
    for (const p0 of pfls()) for (const l of p0.legs) if (l.side !== L.SIDE.FLAT && l.market === k) {
      for (const mode of [0, 1] as const) put(`adl ${k.slice(0, 6)} ${side} ${p0.key.slice(0, 6)} simLiquidationBundle mode${mode}`, () => L.simLiquidationBundle(L.clonePfl(p0), l.index, mk(), slot + 1n, mode, l.rawBasis / 2n));
      put(`adl ${k.slice(0, 6)} ${side} ${p0.key.slice(0, 6)} closable / fills`, () => { const m = mk().get(k)!; return [L.legClosableQty(m, l), L.unloadFillsPerTick(m, l.side, 1, 8), L.unloadFillsPerTick(m, l.side, 2, 8)]; });
    }
  }
  // ResolveMarket + ClaimResolved on an emptied market
  for (const k of mkKeys) put(`simResolveAndClaim ${k.slice(0, 6)}`, () => {
    const m = baseMkts().get(k)!; m.status = L.STATUS.WINDDOWN; m.oiLong = m.oiShort = m.rawBasisLong = m.rawBasisShort = 0n; m.activeLegs = 0n; m.totalPosPnl = 7_000_000n; m.realizedPool = 5_000_000n;
    const ps = pfls(); for (const p of ps) for (const l of p.legs) if (l.market === k) { l.side = L.SIDE.FLAT; l.rawBasis = 0n; l.posPnl = 1_000_000n; }
    return [L.simResolveAndClaim(m, ps), L.planResolvedClaims({ key: k, status: L.STATUS.RESOLVED }, { resolvedNum: 5n, resolvedDen: 7n }, ps)];
  });
  put("planUnload", () => [1, 2].flatMap((side) => [0, 1, 2].map((lpSide) => L.planUnload({ side, qty: 123_456n, lpSide, lpQty: 50_000n, lpRawQty: 60_000n, maxFillQty: 20_000n, maxInvQty: 400_000n, markPrice: 50_000_000_000n, slippageBps: 100n, maxFills: 8, util: { lpEquity: 4_000_000_000n, maxUtilBps: 20_000n, allowedCount: 2, refPrice: 50_100_000_000n } }))));

  // ---- rules
  put("bands", () => [L.openSpreadCapBps({ imBps: 500n, mmBps: 250n }), L.matcherBandBps({ imBps: 500n, mmBps: 250n }), L.slotsToMoveBps(250n, 5n), L.slotsToMoveBps(25n, 5n), L.packFundingCap(5)]);
  for (const k of mkKeys) {
    const m = L.parseMarket(acc(k));
    put(`funding ${k.slice(0, 6)}`, () => [[1n, 2n, 100n].map((dt) => L.oracleFundingCapE6(m, m.markPrice + 1000n, m.lastOracleSlot + dt)), L.oracleFundingNetE6(m, m.markPrice - 12345n), L.frontCounterProblem(m)]);
    for (const feed of [m.markPrice + m.markPrice / 500n, m.markPrice - m.markPrice / 5000n, m.markPrice]) for (const dt of [1n, 2n, 50n])
      put(`adapterCrankStep ${k.slice(0, 6)} ${feed - m.markPrice} dt${dt}`, () => L.adapterCrankStep({ mark: m.markPrice, feedPrice: feed, maxMoveBps: m.maxMoveBps, landingSlot: m.lastOracleSlot + dt, lastOracleSlot: m.lastOracleSlot, isEmpty: false, fundingCfg: m.fundingCfg, fundBps: 1n }));
    put(`adapterCrankStep ${k.slice(0, 6)} empty`, () => L.adapterCrankStep({ mark: m.markPrice, feedPrice: m.markPrice + 5n, maxMoveBps: m.maxMoveBps, landingSlot: 10n, lastOracleSlot: 5n, isEmpty: true, fundingCfg: m.fundingCfg, fundBps: 1n }));
  }
  const K = (i: number) => new PublicKey(Buffer.alloc(32, i + 1));
  const params: L.MarketParams = { initPrice: 50_000_000_000n, imBps: 500n, mmBps: 250n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 5n, maxOi: 1_000_000_000_000n, maxStaleness: 9000n, minMm: 1_000_000n };
  put("marketParamsProblem", () => [L.marketParamsProblem({ ...params, rewardRecipient: K(7), fundingCfg: L.packFundingCap(5) }), L.marketParamsProblem(params), L.marketParamsProblem({ ...params, tradeFeeBps: 0n, minMm: 0n }), L.marketParamsProblem({ ...params, tradeFeeBps: 0n, mmBps: 20n }), L.marketParamsProblem({ ...params, tradeFeeBps: 0n, fundingCfg: 1001n << 32n })]);
  put("rewardMath", () => [L.rewardVirtBids(563_480n, 3_527_696n), L.rewardVirtBidsRejected(563_480n, 3_527_696n), L.rewardVirtBidsRejected(1n << 62n, 1_000_000n), L.rewardQuotePaid(563_480n, 1_000_000n, 1_987_787n), L.rewardPayout(563_480n, 400_000n, 1_000_000n, 1_987_787n),
    L.rewardNextReserveRate(3_527_696n, 563_480n, 1_000_000n, 1_987_787n), L.rewardNextReserveRate(3_527_696n, 563_480n, 0n, 1_987_787n), L.rewardNextReserveRate(3_527_696n, 563_480n, 9_000_000n, 1_987_787n)]);
  put("insRules", () => [
    L.insModuleWithdrawReadyAt({ cooldownSlots: 160n }, { lastDepositSlot: 16_005n }, 16_100n), L.insModuleWithdrawReadyAt({ cooldownSlots: 160n }, { lastDepositSlot: 16_005n }, 16_200n), L.insModuleWithdrawReadyAt({ cooldownSlots: 0n }, { lastDepositSlot: 16_005n }, 1n),
    L.insDepositMint(1_000_000n, { insurance: 2_000_000n, insFronted: 500_000n }, 700_000n), L.insDepositMint(0n, { insurance: 0n, insFronted: 0n }, 1000n), L.insDepositMint(0n, { insurance: 0n, insFronted: 0n }, 5000n),
    L.insWithdrawPayout(300_000n, 2_000_000n, 1_000_000n), L.insShareValue(300_000n, 1_000_000n, { insurance: 2_000_000n, insFronted: 500_000n }),
    L.insLateDepositProblem({ status: 0, insurance: 100n, insFronted: 900n, maxFrontBps: 5000n }), L.insLateDepositProblem({ status: 1, insurance: 100n, insFronted: 0n, maxFrontBps: 5000n }), L.insLateDepositProblem({ status: 0, insurance: 100n, insFronted: 10n, maxFrontBps: 5000n }),
  ]);
  put("adverseMoves", () => [L.adverseMoves({ equity: 346_710_000n, longNotional: 3_293_705_463n, shortNotional: 3_293_744_462n }, 250n), L.adverseMoves({ equity: 346_710_000n, longNotional: 3_293_705_463n, shortNotional: 3_293_744_462n }, 0n)]);

  // ---- instruction bytes and account metas
  const prog = K(100), V = { dex: K(1), mint: K(2), vault: K(3) };
  const ixs: Record<string, () => any> = {
    initDex: () => L.initDex(prog, { dex: K(1), admin: K(4), mint: K(2), decimals: 6, allowFreeze: 1 }),
    createMarket_full: () => L.createMarket(prog, { dex: K(1), market: K(5), mint: K(2), oracleAuth: K(6), params: { ...params, rewardRecipient: K(7), fundingCfg: L.packFundingCap(5), maxFrontBps: 5000n, insuranceAuth: K(8), bufferAuth: K(9) } }),
    createMarket_min: () => L.createMarket(prog, { dex: K(1), market: K(5), mint: K(2), oracleAuth: K(6), params: { ...params, tradeFeeBps: 0n } }),
    updateOracle: () => L.updateOracle(prog, { market: K(5), oracleAuth: K(6), price: 123n, fundingSign: 1, fundingE6: 7n }),
    initPortfolio: () => L.initPortfolio(prog, { dex: K(1), portfolio: K(10), owner: K(11) }),
    depositCollateral: () => L.depositCollateral(prog, V, { portfolio: K(10), depositor: K(11), sourceToken: K(12), amount: 5n }),
    withdrawCollateral: () => L.withdrawCollateral(prog, V, { portfolio: K(10), owner: K(11), destToken: K(12), amount: 5n }),
    depositInsurance: () => L.depositInsurance(prog, V, { market: K(5), depositor: K(11), sourceToken: K(12), amount: 5n }),
    withdrawInsurance: () => L.withdrawInsurance(prog, V, { market: K(5), insuranceAuth: K(8), destToken: K(12), amount: 5n }),
    depositBuffer: () => L.depositBuffer(prog, V, { market: K(5), depositor: K(11), sourceToken: K(12), amount: 5n }),
    withdrawBuffer: () => L.withdrawBuffer(prog, V, { market: K(5), bufferAuth: K(9), destToken: K(12), amount: 5n }),
    refreshLeg: () => L.refreshLeg(prog, { dex: K(1), market: K(5), portfolio: K(10) }),
    refreshLegProbe: () => L.refreshLegProbe(prog, { dex: K(1), market: K(5), portfolio: K(10) }),
    trade: () => L.trade(prog, { dex: K(1), market: K(5), longPortfolio: K(10), longOwner: K(11), shortPortfolio: K(13), shortOwner: K(14), mode: 0, qty: 9n, execPrice: 3n }),
    liquidate_bare: () => L.liquidate(prog, V, { market: K(5), portfolio: K(10), liquidatorToken: K(12) }),
    liquidate_mode0: () => L.liquidate(prog, V, { market: K(5), portfolio: K(10), liquidatorToken: K(12), mode: 0, reqQty: 77n }),
    liquidate_mode1: () => L.liquidate(prog, V, { market: K(5), portfolio: K(10), liquidatorToken: K(12), mode: 1, reqQty: 77n, liqPortfolio: K(13), liqOwner: K(14) }),
    clearDeadLeg_short: () => L.clearDeadLeg(prog, { dex: K(1), market: K(5), portfolio: K(10) }),
    clearDeadLeg_long: () => L.clearDeadLeg(prog, { dex: K(1), market: K(5), portfolio: K(10), otherMarkets: [K(5), K(15), K(16), K(15)] }),
    startWindDown: () => L.startWindDown(prog, { market: K(5) }),
    resolveMarket: () => L.resolveMarket(prog, { dex: K(1), market: K(5) }),
    claimResolved: () => L.claimResolved(prog, { dex: K(1), market: K(5), portfolio: K(10) }),
    closeAccount: () => L.closeAccount(prog, { account: K(10), authority: K(11), destination: K(12) }),
    claimReward: () => L.claimReward(prog, V, { market: K(5), rewardAuth: K(7), destToken: K(12) }),
    setPortfolioMatcher: () => L.setPortfolioMatcher(prog, { portfolio: K(10), owner: K(11), matcherCtx: K(17) }),
    setPortfolioMatcher_null: () => L.setPortfolioMatcher(prog, { portfolio: K(10), owner: K(11), matcherCtx: null }),
    tradeWithMatcher: () => L.tradeWithMatcher(prog, { dex: K(1), takerPortfolio: K(10), taker: K(11), lpPortfolio: K(13), matcherProgram: K(18), matcherCtx: K(17), legs: [{ market: K(5), mode: 4, takerIsLong: true, maxQty: 9n, limitPrice: 3n }, { market: K(15), mode: 1, takerIsLong: false, maxQty: 8n }], extraAccounts: [K(19), K(20)] }),
    oracleAmmInit: () => L.oracleAmmInit(K(18), { ctx: K(17), percolator: prog, lpPortfolio: K(13), markets: [
      { marketId: 3n, feed: K(21), feedType: 1, feedId: Buffer.alloc(32, 9), corrGroup: 1, market: K(5), adapterCfg: K(22), maxInvQty: 100n, maxFillQty: 10n, maxFeedAge: 300n, maxConfBps: 50n },
      { marketId: 4n, feed: K(23), feedType: 1, feedId: Buffer.alloc(32, 8), corrGroup: 1, market: K(15), adapterCfg: K(24), maxInvQty: 200n, maxFillQty: 20n, maxFeedAge: 300n, maxConfBps: 50n }],
      baseSpreadBps: 10n, reduceSpreadBps: 5n, maxSkewBps: 8n, impactBps: 20n, confMultBps: 10_000n, maxUtilBps: 20_000n, crossBetaBps: 3, toxicFlowMaxBps: 30, basisSurchargeBps: 10_000, quadImpactBps: 40, volMultBps: 10_000, ewmaDecaySlots: 150 }),
    oracleAmmQuoteIx: () => L.oracleAmmQuoteIx(K(18), { ctx: K(17), feed: K(21), lpPortfolio: K(13), offer: { mode: 4, takerIsLong: true, marketId: 3n, maxQty: 9n, limitPrice: 0n, markPrice: 50_000n, maxMoveBps: 250n, adlActive: true }, seq: 12n, lpCapital: 5n, slot: 6n }),
    adapterInit: () => L.adapterInit(K(25), { cfg: K(22), payer: K(4), percolator: prog, market: K(5), feed: K(21), feedType: 1, maxFeedAge: 60n, maxConfBps: 50n, fundingBpsPerStep: 1n, feedId: Buffer.alloc(32, 9) }),
    adapterCrank: () => L.adapterCrank(K(25), { cfg: K(22), market: K(5), feed: K(21), percolator: prog }),
    rewardInit: () => L.rewardInit(K(26), { cfg: K(27), payer: K(4), percolator: prog, dex: K(1), market: K(5), quoteMint: K(2), quoteVault: K(28), targetMint: K(29), targetEscrow: K(30), burnSink: K(31), burnMode: 1, epochSlots: 9000n, minBatchQuote: 1_000_000n, reserveRateE6: 1_000_000n }),
    rewardStartEpoch: () => L.rewardStartEpoch(K(26), { cfg: K(27), epochAcc: K(32), dex: K(1), market: K(5), quoteMint: K(2), dexVault: K(3), quoteVault: K(28), percolator: prog }),
    rewardSubmitBid: () => L.rewardSubmitBid(K(26), { cfg: K(27), epochAcc: K(32), bidReceipt: K(33), bidder: K(11), bidderTargetTok: K(34), targetEscrow: K(30), targetMint: K(29), amount: 5n }),
    rewardSettleEpoch: () => L.rewardSettleEpoch(K(26), { cfg: K(27), epochAcc: K(32), targetEscrow: K(30), targetMint: K(29), burnSink: K(31), burnMode: 1 }),
    rewardClaimQuote: () => L.rewardClaimQuote(K(26), { cfg: K(27), epochAcc: K(32), bidReceipt: K(33), bidder: K(11), quoteVault: K(28), bidderQuoteTok: K(12), quoteMint: K(2) }),
    deriveInsPool: () => L.deriveInsPool(K(35), K(5), 160n),
    insInitPool: () => L.insInitPool(K(35), { payer: K(4), market: K(5), dex: K(1), quoteMint: K(2), percolatorProgram: prog, cooldownSlots: 160n }),
    insDeposit: () => L.insDeposit(K(35), V, { market: K(5), receipt: K(36), owner: K(11), percolatorProgram: prog, poolCooldownSlots: 160n, sourceToken: K(12), amount: 5n, receiptSigner: true }),
    insWithdraw: () => L.insWithdraw(K(35), V, { market: K(5), receipt: K(36), owner: K(11), percolatorProgram: prog, poolCooldownSlots: 160n, destToken: K(12), burnShares: 5n }),
    insCloseReceipt: () => L.insCloseReceipt(K(35), { receipt: K(36), owner: K(11) }),
    deriveInsPool_delay: () => L.deriveInsPool(K(35), K(5), 0n, 1500n),
    insInitPool_delay: () => L.insInitPool(K(35), { payer: K(4), market: K(5), dex: K(1), quoteMint: K(2), percolatorProgram: prog, cooldownSlots: 0n, withdrawDelaySlots: 1500n }),
    insDeposit_minShares: () => L.insDeposit(K(35), V, { market: K(5), receipt: K(36), owner: K(11), percolatorProgram: prog, poolCooldownSlots: 0n, poolWithdrawDelaySlots: 1500n, sourceToken: K(12), amount: 5n, minShares: 4n, receiptSigner: true }),
    insRequestWithdraw: () => L.insRequestWithdraw(K(35), { market: K(5), receipt: K(36), owner: K(11), poolCooldownSlots: 0n, poolWithdrawDelaySlots: 1500n, shares: 5n }),
    insCancelWithdraw: () => L.insCancelWithdraw(K(35), { receipt: K(36), owner: K(11) }),
    derivePDAs: () => [L.deriveDexVault(prog, K(1)), L.deriveRewAuth(K(26), K(27)), L.deriveOracleAuth(K(25), K(22)), L.derivePythPriceFeedAccount(0, Buffer.alloc(32, 9))],
    appendLegMarkets: () => L.appendLegMarkets(L.refreshLeg(prog, { dex: K(1), market: K(5), portfolio: K(10) }), [K(5), K(15)]),
    pythIxs: () => [L.wormholeInitEncodedVaa({ writeAuthority: K(4), encodedVaa: K(40) }), L.wormholeWriteEncodedVaa({ writeAuthority: K(4), encodedVaa: K(40), index: 3, data: Buffer.from([1, 2, 3]) }), L.wormholeVerifyEncodedVaaV1({ writeAuthority: K(4), encodedVaa: K(40), guardianSetIndex: 4 }), L.wormholeCloseEncodedVaa({ writeAuthority: K(4), encodedVaa: K(40) })],
  };
  for (const [n, f] of Object.entries(ixs)) put(`ix ${n}`, f);
  return out;
}
