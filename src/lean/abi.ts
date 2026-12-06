/**
 * DUAL-ABI LAYOUT REGISTRY — the single place where the two live core ABIs differ.
 *
 *   "r4"  percolator-lean e3e534d (round-4 mainnet: Dex 208 B, Market 416 B, adapter cfg 352 B, OracleAmm ctx 1,744 B)
 *   "v2"  percolator-lean ba9b7d8 (S1(a) bankruptcy-only ADL, 4 buckets V = C + I + R + F, 100% of every trade fee
 *         -> the market's reward pot, bounded insurance fronting: Market.maxFrontBps u16 @6 + Market.insFronted @360;
 *         NEW at ba9b7d8: the insurance LP share pool left the core. Market 400 B = the 4fcb8ac layout + insuranceAuth
 *         (Pubkey @368, birth-frozen, CreateMarket 155 B form); the core InsReceipt account is gone; a standalone
 *         InsuranceModule program (insurance-module.ts) holds pools / receipts. Sizes 128 / 400 / 312 / 1,712 B).
 *         It REPLACES the 4fcb8ac "v2.2" table (Market 368 B), which replaced 87290e9 (360 B) and 74d0e1b; none was ever
 *         deployed to mainnet. Their devnet deployments (lean-devnet/v2-74d0e1b/, v2.1-87290e9/, v2.2-4fcb8ac/) are
 *         history: their Market accounts are no longer readable by this client.
 *
 * One entry per ABI in LEAN_ABI: account sizes, offset tables, capability flags. Parsers pick the entry from the ACCOUNT
 * SIZE (all changed sizes are disjoint), instruction builders take an explicit `abi`, manifests carry
 * `abi: "r4" | "v2"` (absent = "r4": lean-mainnet-r4.json has no stamp and is never rewritten).
 * The legacy exports of constants.ts (DexOff, MktOff, AdapterOff, AmmOff, DEX_SIZE, MARKET_SIZE, ...) ARE the r4 tables
 * and stay so: the historical scripts import them.
 *
 * v2 FRONTING, as read from Program.lean @ ba9b7d8 (the settlement code is byte-identical to 4fcb8ac; it is NOT the
 * e3e534d / r4 fronting):
 *   - knob: ONE immutable per-market cap, Market.maxFrontBps (0..10000, CreateMarket data @121 u16, default 0 = off).
 *     There is no maxInsDrawBps. availIns = min(I_m, max(0, floor((I_m + insFronted) * maxFrontBps / 1e4) - insFronted)).
 *   - realizeWinnerPnl: R_m >= P+ pays 1:1 from R_m; else, when the market is ACTIVE, adlLong == adlShort == ADL_ONE,
 *     maxFrontBps > 0 and not inside the 150-slot ramp cooldown, and R_m + availIns covers the WHOLE P+ (all winners),
 *     the winner is paid min(posPnl, R_m) from R_m and the rest from insurance (I_m -= x, insFronted += x).
 *   - creditMarketFromLoser: a loser's payment repays insFronted into I_m FIRST, the remainder goes to R_m.
 *   - NO write-off at bankruptcy: writeOffShortfall only latches deficitMode = 1 and returns the whole bad debt as the
 *     ADL shortfall; insFronted keeps the unpaid front. lastRampSlot is stamped only on a bankruptcy (shortfall > 0),
 *     not on a repay (caps.frontLoss = "atResolve"; r4 writes the front off at the bankruptcy and stamps the ramp on
 *     every repay: "atBankruptcy").
 *   - insFronted is zeroed only by sweepResolvedDust once the market is RESOLVED and totalPosPnl == 0.
 * v2 INSURANCE @ ba9b7d8 (caps.insuranceLp = "authWithdraw"; r4 and 4fcb8ac: "coreShares"):
 *   - core op 8 DepositInsurance: ANYONE, [8, amount] (9 B), 7 accounts, any status but TOMBSTONED, mints nothing
 *     (I_m += amount). The donate byte, MIN_FIRST_INS_DEPOSIT and Market.totalInsShares (reserved zero) are gone.
 *   - core op 9 WithdrawInsurance: signed by Market.insuranceAuth (zero key = nobody, ever: donate-only market),
 *     [9, amount] with amount <= I_m, any status but TOMBSTONED. NO other gate: the 4fcb8ac `insFronted == 0` gate
 *     (119, the "unpaid-front pin"), the open-interest / ADL gate and the 160-slot cooldown (118) do not exist. What is
 *     currently fronted (insFronted) is not in I_m and cannot be withdrawn; it comes back to I_m only through loser
 *     repays and is written off at resolve.
 *   - TombstoneMarket still needs insurance == 0 and insFronted == 0.
 *   - LP shares: the InsuranceModule (pool PDA ["ins_pool", market] = the market's insuranceAuth). Deposit mints at
 *     NAV I + F, Withdraw pays cash only floor(burn * I / totalShares). See insurance-module.ts — including why its pool
 *     cannot be created on a real cluster at ba9b7d8.
 * Places that carry the revision: this table + V2_CODE, createMarketV2 / marketParamsV2Problem / depositInsuranceV2 /
 * withdrawInsuranceV2 (instructions.ts), insurance-module.ts, the "ba9b7d8" OracleAmm revision id (constants.ts / parsers.ts / discover.ts / deploy script), simSettleLeg
 * (liquidator.ts, keyed on caps.frontLoss), scripts/lean-v2-deploy.ts, tests/lean/abi-v2.test.ts + its fixture.
 * CAVEAT: parsers pick the layout from the ACCOUNT SIZE only — if a layout ever has the size of an r4 account (e.g.
 * Market back at 416 B) the two cannot be told apart and the parsers need an explicit `abi` argument.
 */
import { DEX_SIZE, MARKET_SIZE, ADAPTER_CFG_SIZE, ORACLE_AMM_CTX_SIZE, DexOff, MktOff, AdapterOff, AmmOff } from "./constants.js";

export type LeanAbi = "r4" | "v2";
export const LEAN_ABIS: readonly LeanAbi[] = ["r4", "v2"];

/** Offsets a layout may not have are `undefined`; the parsers then report 0 / null for that field. */
export interface DexLayout {
  magic: number; version: number; vaultBump: number; decimals: number; allowFreeze: number; quoteMint: number; vaultPda: number;
  nextMarketId: number; nextPortfolioId: number; vaultBalance: number; totalCapital: number; totalInsurance: number; totalResidual: number; totalRewards: number;
  admin?: number; feeVault?: number; createFee?: number; totalSurplus?: number;
}
export interface MarketLayout {
  magic: number; status: number; deficitMode: number; marketId: number; dex: number; oracleAuth: number; markPrice: number; lastOracleSlot: number;
  windDownSlot: number; exitWindow: number; maxStaleness: number; lastRampSlot: number; imBps: number; mmBps: number; liqFeeBps: number;
  tradeFeeBps: number; maxMoveBps: number; maxOi: number; realizedPool: number; insurance: number; totalPosPnl: number; totalInsShares: number;
  oiLong: number; oiShort: number; rawBasisLong: number; rawBasisShort: number; adlLong: number; adlShort: number; kLong: number; kShort: number;
  resolvedNum: number; resolvedDen: number; activeLegs: number; minMm: number; rewardAccrued: number; rewardRecipient: number;
  fundingCfg: number; premiumEwma: number;
  /** r4 only: bps of the trade fee routed to the reward pot. v2 has no such field (100% of the fee goes to the
   *  reward pot); parseMarket reports 10000 there. */
  rewardBps?: number;
  /** r4 only (ignored padding since e3e534d) */
  marketAdmin?: number;
  /** FRONTING fields. r4: all three. v2 @ ba9b7d8: maxFrontBps (u16 @6) and insFronted (u64 @360); maxInsDrawBps does not
   *  exist there (parses as 0). */
  maxFrontBps?: number; maxInsDrawBps?: number; insFronted?: number;
  /** v2 @ ba9b7d8 only: the birth-frozen key that may sign core op 9 WithdrawInsurance (zero = nobody) */
  insuranceAuth?: number;
}
export interface AdapterLayout {
  magic: number; pdaBump: number; feedType: number; quoteFeedType: number; flags: number; percProg: number; market: number; feedAccount: number;
  maxFeedAge: number; maxConfBps: number; fundingBpsPerStep: number; feedOwner: number; feedId: number; quoteFeed: number; quoteFeedOwner: number;
  quoteFeedId: number; ewmaAlphaBps: number; ewmaPrice: number; ewmaMaxDevBps: number;
  admin?: number; lastEwmaSlot?: number;
}
export interface OracleAmmLayout {
  magic: number; status: number; seq: number; quotesBase: number; quoteStride: number; baseSpreadBps: number; reduceSpreadBps: number; maxSkewBps: number;
  paused: number; allowedCount: number; crossBetaBps: number; toxicFlowMaxBps: number; basisSurchargeBps: number; allowedMarkets: number;
  impactBps: number; confMultBps: number; maxUtilBps: number; quadImpactBps: number; volMultBps: number; ewmaDecaySlots: number;
  percolatorProg: number; slotsBase: number; slotStride: number;
  owner?: number;
}
export interface LeanAbiSpec {
  abi: LeanAbi;
  /** percolator-lean commit the tables were read from */
  commit: string;
  sizes: { dex: number; market: number; adapterCfg: number; oracleAmmCtx: number };
  dex: DexLayout; mkt: MarketLayout; adapter: AdapterLayout; amm: OracleAmmLayout;
  caps: {
    /** insurance fronting exists (Market.maxFrontBps / insFronted, CreateMarket knob) */
    fronting: boolean;
    /** when a front that a bankrupt loser cannot repay stops being owed to insurance:
     *  "atBankruptcy" (r4 e3e534d): the bad debt is written off against insFronted in the bankrupt settlement, only the
     *    rest is the ADL shortfall; every settlement that lowers insFronted stamps lastRampSlot;
     *  "atResolve" (v2 @ ba9b7d8): nothing is written off — the whole bad debt is the ADL shortfall, insFronted keeps the
     *    unpaid front (later losers of the market repay it ahead of R_m) until ResolveMarket / ClaimResolved zero it;
     *    lastRampSlot is stamped only by a bankruptcy. While insFronted > 0 insurance LP deposits / withdrawals fail 119. */
    frontLoss: "atBankruptcy" | "atResolve";
    /** who owns a market's insurance:
     *  "coreShares" (r4 e3e534d): LP shares in the core (Market.totalInsShares + 88 B InsReceipt accounts of the core
     *    program; DepositInsurance / WithdrawInsurance take a receipt, withdraw burns shares, gated by OI / ADL /
     *    cooldown / insFronted);
     *  "authWithdraw" (v2 @ ba9b7d8): the core has no shares — anybody deposits an amount, only Market.insuranceAuth
     *    withdraws an amount (<= I_m, ungated). LP shares live in the external InsuranceModule. */
    insuranceLp: "coreShares" | "authWithdraw";
    /** Dex.totalSurplus bucket + SweepSurplus + feeVault + createFee (V = C + I + R + S + F); otherwise V = C + I + R + F */
    surplusBucket: boolean;
    /** Liquidate mode 0 requires shortfall > 0 (S1(a)): a SOLVENT under-margined leg can only be taken over (mode 1) */
    mode0NeedsShortfall: boolean;
    /** CreateMarket rejects minMm == 0 */
    minMmRequired: boolean;
    /** which slice of the trade fee the funding guard budgets: "nonRewardShare" (r4: tradeFeeBps - floor(tradeFeeBps *
     *  rewardBps / 1e4)) or "fullFee" (v2 @ ba9b7d8: tradeFeeBps itself) — see fundingCfgProblem */
    fundingBudget: "nonRewardShare" | "fullFee";
    /** where creditTradeFee sends the trade fee: "rewardBps" (r4: floor(fee * Market.rewardBps / 1e4) -> rewardAccrued, the
     *  rest -> insurance / surplus) or "allToReward" (v2 @ ba9b7d8: 100% -> rewardAccrued, insurance gets NO trade fee;
     *  CreateMarket requires a non-zero rewardRecipient whenever tradeFeeBps > 0) */
    feeRouting: "rewardBps" | "allToReward";
    /** error a dead / removed admin op fails with (r4: 102 unauthorized, v2: 123 invalidInstruction) */
    deadOpError: number;
  };
  /** opcodes that no longer exist per program (they fail `caps.deadOpError`) */
  removedOps: { core: readonly number[]; adapter: readonly number[]; oracleAmm: readonly number[] };
}
export const LEAN_ABI: Readonly<Record<LeanAbi, LeanAbiSpec>> = {
  r4: {
    abi: "r4", commit: "e3e534d",
    sizes: { dex: DEX_SIZE, market: MARKET_SIZE, adapterCfg: ADAPTER_CFG_SIZE, oracleAmmCtx: ORACLE_AMM_CTX_SIZE },
    dex: DexOff, mkt: { ...MktOff, deficitMode: 5 }, adapter: AdapterOff, amm: AmmOff,
    caps: { fronting: true, frontLoss: "atBankruptcy", insuranceLp: "coreShares", surplusBucket: true, mode0NeedsShortfall: false, minMmRequired: false, fundingBudget: "nonRewardShare", feeRouting: "rewardBps", deadOpError: 102 },
    removedOps: { core: [], adapter: [], oracleAmm: [] },
  },
  v2: {
    abi: "v2", commit: "ba9b7d8",
    sizes: { dex: 128, market: 400, adapterCfg: 312, oracleAmmCtx: 1712 },
    dex: { // Layout.lean:108-124
      magic: 0, version: 4, vaultBump: 5, decimals: 6, allowFreeze: 7, quoteMint: 8, vaultPda: 40, nextMarketId: 72, nextPortfolioId: 80,
      vaultBalance: 88, totalCapital: 96, totalInsurance: 104, totalResidual: 112, totalRewards: 120,
    },
    mkt: { // Layout.lean:125-168 (MktOff @ ba9b7d8): the 4fcb8ac offsets + insuranceAuth appended @368; totalInsShares @200 is reserved zero
      magic: 0, status: 4, deficitMode: 5, maxFrontBps: 6, marketId: 8, dex: 16, oracleAuth: 48, markPrice: 80, lastOracleSlot: 88, windDownSlot: 96, exitWindow: 104,
      maxStaleness: 112, lastRampSlot: 120, imBps: 128, mmBps: 136, liqFeeBps: 144, tradeFeeBps: 152, maxMoveBps: 160, maxOi: 168, realizedPool: 176,
      insurance: 184, totalPosPnl: 192, totalInsShares: 200, oiLong: 208, oiShort: 216, rawBasisLong: 224, rawBasisShort: 232, adlLong: 240, adlShort: 248,
      kLong: 256, kShort: 264, resolvedNum: 272, resolvedDen: 280, activeLegs: 288, minMm: 296, rewardAccrued: 304, rewardRecipient: 312,
      fundingCfg: 344, premiumEwma: 352, insFronted: 360, insuranceAuth: 368,
    },
    adapter: { // OracleAdapter.lean:68-89
      magic: 0, pdaBump: 4, feedType: 5, quoteFeedType: 6, flags: 7, percProg: 8, market: 40, feedAccount: 72, maxFeedAge: 104, maxConfBps: 112,
      fundingBpsPerStep: 120, feedOwner: 128, feedId: 160, quoteFeed: 192, quoteFeedOwner: 224, quoteFeedId: 256, ewmaAlphaBps: 288, ewmaPrice: 296, ewmaMaxDevBps: 304,
    },
    amm: { // OracleAmmMatcher.lean:66-91 (the per-slot layout AmmSlotOff is unchanged)
      magic: 0, status: 4, seq: 8, quotesBase: 16, quoteStride: 16, baseSpreadBps: 144, reduceSpreadBps: 152, maxSkewBps: 160, paused: 168, allowedCount: 169,
      crossBetaBps: 170, toxicFlowMaxBps: 172, basisSurchargeBps: 174, allowedMarkets: 176, impactBps: 240, confMultBps: 248, maxUtilBps: 256,
      quadImpactBps: 264, volMultBps: 266, ewmaDecaySlots: 268, percolatorProg: 272, slotsBase: 304, slotStride: 176,
    },
    caps: { fronting: true, frontLoss: "atResolve", insuranceLp: "authWithdraw", surplusBucket: false, mode0NeedsShortfall: true, minMmRequired: true, fundingBudget: "fullFee", feeRouting: "allToReward", deadOpError: 123 },
    removedOps: { core: [1, 3, 20], adapter: [2, 3, 4], oracleAmm: [1, 3] }, // UpdateCreateFee, UpdateMarketAuth, SweepSurplus | InitEwma, PushEwmaMark, BurnAdmin | Update, BurnOwner
  },
};
export type LeanAccountClass = keyof LeanAbiSpec["sizes"];
/** The ABI whose `kind` account has exactly `size` bytes, or null (sizes are disjoint between ABIs). */
export function abiOfSize(kind: LeanAccountClass, size: number): LeanAbi | null {
  for (const a of LEAN_ABIS) if (LEAN_ABI[a].sizes[kind] === size) return a;
  return null;
}
/** Every size a `kind` account can have (for scans that must see both ABIs). */
export const abiSizes = (kind: LeanAccountClass): number[] => LEAN_ABIS.map((a) => LEAN_ABI[a].sizes[kind]);
/** The spec for `kind` at `size`; throws naming every known size when none matches. */
export function abiSpecForSize(kind: LeanAccountClass, size: number, what: string = kind): LeanAbiSpec {
  const a = abiOfSize(kind, size);
  if (!a) throw new Error(`${what}: bad size (${size} is not one of ${LEAN_ABIS.map((x) => `${LEAN_ABI[x].sizes[kind]} [${x}]`).join(", ")})`);
  return LEAN_ABI[a];
}
/** ABI a manifest declares: `abi` ("r4" | "v2"); absent = "r4" (every manifest written before the v2 port). */
export function manifestAbi(m: { abi?: unknown } | null | undefined): LeanAbi {
  const v = m?.abi;
  if (v === undefined || v === null || v === "") return "r4";
  if (v === "r4" || v === "v2") return v;
  throw new Error(`manifest abi "${String(v)}" is not one of ${LEAN_ABIS.join(", ")}`);
}
/** Refuse to run a manifest against a DEX of the other ABI (call at keeper start with the on-chain Dex account size). */
export function assertManifestAbi(m: { abi?: unknown } | null | undefined, dexSize: number): LeanAbiSpec {
  const want = manifestAbi(m), got = abiOfSize("dex", dexSize);
  if (got !== want) throw new Error(`manifest says abi "${want}" but its dex account is ${dexSize} B (${got ? `abi "${got}"` : "no known ABI"})`);
  return LEAN_ABI[want];
}
/** v2 (ba9b7d8) ELFs as built from source with lean-svm 03d9f4f (sha256 == the V2_*_ELF_SHA256 constants upstream pins in
 *  Percolator/Verify/MainnetFacts.lean). insurance_module is NEW at ba9b7d8. The adapter / reward / AMM sources did not
 *  change since 4fcb8ac; their ELFs differ because Market grew to 400 B. */
export const V2_CODE: Readonly<Record<"percolator" | "oracle_adapter" | "reward_module" | "insurance_module" | "oracle_amm_matcher", { len: number; sha256: string }>> = {
  percolator: { len: 99_656, sha256: "a78a9a4b8bd04feb3411c48d7c0f34968af4cc7c32c5fac410a9bd98a35f42b5" },
  oracle_adapter: { len: 18_656, sha256: "a35086265adcff3cae26ea6031fe79affe6a90d4ffc76ac383b75e937d722e81" },
  reward_module: { len: 21_856, sha256: "328296e026c2c21096066bbae484c2ffb1e6ce759b698051f1216322475d4f59" },
  insurance_module: { len: 13_248, sha256: "b24ddc8957df90b32c624deaea088ea5c16724ded27657c279d391be16e14005" },
  oracle_amm_matcher: { len: 23_672, sha256: "6f82e04db47f3f98a6c2a8def70eef3efe1a3adccd1ffc3dfab77f106113ab4f" },
};

/**
 * The on-chain funding guard (checkFundingCfg) as a client check; returns null when the program would accept, else why not.
 * The "irrecoverable" fee the budget is built from differs:
 *   r4 (e3e534d Program.lean:770-783): irrec = tradeFeeBps - floor(tradeFeeBps * rewardBps / 1e4)   (the NON-reward slice)
 *   v2 (ba9b7d8 checkFundingCfg, unchanged since 4fcb8ac): irrec = tradeFeeBps   (the whole fee: all of it leaves to the reward pot; rewardBps
 *                                      does not exist and is ignored here)
 * Both: irrec > 0, 1 <= maxFund8hBps <= 1000, decaySlots >= 1, baseIntE6 <= maxFund8hBps * 100, deadbandE6 <= 50000,
 * max(maxFund8hBps, maxMoveBps) * decaySlots <= irrec * 72000. fundingCfg == 0 (off) always passes.
 * (So tradeFee 2 / maxMove 100 / decay 1440 — the live r4 markets' funding, grandfathered there from before the guard
 *  because their rewardBps is 10000 — is REJECTED by e3e534d and ACCEPTED by v2 exactly at the boundary: 100 * 1440 =
 *  144000 = 2 * 72000.)
 */
export function fundingCfgProblem(abi: LeanAbi, p: { fundingCfg: bigint; tradeFeeBps: bigint; maxMoveBps: bigint; rewardBps?: bigint }): string | null {
  const c = p.fundingCfg;
  if (c === 0n) return null;
  const baseInt = c & 0xffffn, deadband = (c >> 16n) & 0xffffn, maxFund = (c >> 32n) & 0xffffn, decay = (c >> 48n) & 0xffffn;
  const v2 = LEAN_ABI[abi].caps.fundingBudget === "fullFee";
  const rewShare = (p.tradeFeeBps * (p.rewardBps ?? 0n)) / 10_000n;
  const irrec = v2 ? p.tradeFeeBps : p.tradeFeeBps > rewShare ? p.tradeFeeBps - rewShare : 0n;
  const budget = irrec * 72_000n;
  if (v2 && p.tradeFeeBps > 1000n) return "tradeFeeBps > 1000";
  if (v2 && p.maxMoveBps > 1500n) return "maxMoveBps > 1500";
  if (irrec === 0n) return v2 ? "built-in funding needs tradeFeeBps > 0" : `irrecoverable fee tradeFeeBps ${p.tradeFeeBps} - reward share ${rewShare} is 0`;
  if (maxFund < 1n || maxFund > 1000n) return "maxFund8hBps must be 1..1000";
  if (decay < 1n) return "decaySlots must be >= 1";
  if (baseInt > maxFund * 100n) return "baseIntE6 > maxFund8hBps * 100";
  if (deadband > 50_000n) return "deadbandE6 > 50000";
  if (maxFund * decay > budget) return `maxFund8hBps ${maxFund} * decaySlots ${decay} = ${maxFund * decay} > budget ${budget} (irrecoverable fee ${irrec} bps * 72000)`;
  if (p.maxMoveBps * decay > budget) return `maxMoveBps ${p.maxMoveBps} * decaySlots ${decay} = ${p.maxMoveBps * decay} > budget ${budget} (irrecoverable fee ${irrec} bps * 72000)`;
  return null;
}
export const v2FundingCfgProblem = (p: { fundingCfg: bigint; tradeFeeBps: bigint; maxMoveBps: bigint }) => fundingCfgProblem("v2", p);
