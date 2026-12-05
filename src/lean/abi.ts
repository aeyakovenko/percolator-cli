/**
 * DUAL-ABI LAYOUT REGISTRY — the single place where the two live core ABIs differ.
 *
 *   "r4"  percolator-lean e3e534d (round-4 mainnet: Dex 208 B, Market 416 B, adapter cfg 352 B, OracleAmm ctx 1,744 B)
 *   "v2"  percolator-lean 87290e9 "v2.1" (S1(a) bankruptcy-only ADL, 4 buckets V = C + I + R + F, 100% of every trade fee
 *         -> the market's reward pot, compact ABI: 128 / 360 / 312 / 1,712 B). It REPLACES the 74d0e1b table (Market 368 B
 *         with a rewardBps field @304 and a reward / insurance fee split), which was never deployed to mainnet: the
 *         devnet 74d0e1b deployment (lean-devnet/v2-74d0e1b/) is no longer readable by this client.
 *
 * One entry per ABI in LEAN_ABI: account sizes, offset tables, capability flags. Parsers pick the entry from the ACCOUNT
 * SIZE (all changed sizes are disjoint), instruction builders take an explicit `abi`, manifests carry
 * `abi: "r4" | "v2"` (absent = "r4": lean-mainnet-r4.json has no stamp and is never rewritten).
 * The legacy exports of constants.ts (DexOff, MktOff, AdapterOff, AmmOff, DEX_SIZE, MARKET_SIZE, ...) ARE the r4 tables
 * and stay so: the historical scripts import them.
 *
 * >>> WHEN INSURANCE FRONTING IS RE-ADDED TO v2 (CreateMarket maxFrontBps / maxInsDrawBps, Market.insFronted, fronting in
 * >>> realizeWinnerPnl, write-off) — the places to touch. The list was derived by actually adding three fake fronting
 * >>> fields to the v2 table (Market 384 B): `tsc` stayed clean and all 232 pre-existing unit tests passed; only
 * >>> tests/lean/abi-v2.test.ts failed (8 tests: fixture bytes, shift assertions, createMarketV2 refusing).
 * >>>   LAYOUT (this file, LEAN_ABI.v2 — the only offset table):
 * >>>    1. `commit`, `sizes.market` (and any other size that moves), the `mkt` offsets (add maxFrontBps / maxInsDrawBps /
 * >>>       insFronted, shift the rest), `caps.fronting = true`;
 * >>>    2. V2_CODE below (every ELF changes: new sha256 / length), and the default V2_BUILD_DIR in scripts/lean-v2-deploy.ts.
 * >>>   INSTRUCTIONS (src/lean/instructions.ts):
 * >>>    3. MarketParamsV2 + createMarketV2() (the new fields in the data; it THROWS while caps.fronting is true and it
 * >>>       has not been updated) + marketParamsV2Problem() (the new 103 checks, e.g. maxFrontBps <= maxInsDrawBps).
 * >>>   MATCHER REVISION (the OracleAmm ELF changes with the Market layout, its quoting presumably does not):
 * >>>    4. the "87290e9" revision id: OracleAmmRev + ORACLE_AMM_CODE (constants.ts), ORACLE_AMM_REVS / oracleAmmRevIsE3 /
 * >>>       the `layout` label and the forced revision in parseOracleAmmCtx + oracleAmmQuote (parsers.ts), the
 * >>>       `layout` option of discoverOracleAmmCtxs (discover.ts), `matcherRev` written by the deploy script.
 * >>>   RUNBOOK / LIQUIDATOR:
 * >>>    5. scripts/lean-v2-deploy.ts: marketParams() (pass the knobs), the verify step, the header / DRY text;
 * >>>    6. src/lean/liquidator.ts needs NO change if upstream restores the e3e534d settlement (simRealizeWinner /
 * >>>       simSettleLeg are that code, driven by Market.maxFrontBps / insFronted which parse as 0 while the offsets are
 * >>>       absent) — diff settleAndRefreshLeg / realizeWinnerPnl / writeOffShortfall against e3e534d to confirm.
 * >>>   TESTS: tests/lean/abi-v2.test.ts (size / shift assertions), a re-captured tests/lean/fixtures/v2-devnet.json
 * >>>    (CAPTURE_FIXTURE=1 scripts/_lean-v2-smoke-devnet.ts on a fresh devnet deployment), the pinned code table in
 * >>>    tests/lean/oracle-amm.test.ts.
 * >>> Everything else (parsers, discover filters, prize monitor, pyth keeper, keeper scripts) reads sizes and offsets
 * >>> from this table. CAVEAT: parsers pick the layout from the ACCOUNT SIZE only — if a re-added layout ever has the
 * >>> size of an r4 account (e.g. Market back at 416 B) the two cannot be told apart and the parsers need an explicit
 * >>> `abi` argument. A v2 deployment made BEFORE the change stops being readable once the table moves (this already
 * >>> happened once: 74d0e1b -> 87290e9 moved Market 368 -> 360 B).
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
  /** r4 only: bps of the trade fee routed to the reward pot. v2 @ 87290e9 has no such field (100% of the fee goes to the
   *  reward pot); parseMarket reports 10000 there. */
  rewardBps?: number;
  /** r4 only (ignored padding since e3e534d) */
  marketAdmin?: number;
  /** FRONTING fields: present on r4, absent on v2 @ 87290e9 (to be re-added upstream). maxFrontBps is a u16, the others u64. */
  maxFrontBps?: number; maxInsDrawBps?: number; insFronted?: number;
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
    /** insurance fronting exists (Market.maxFrontBps / insFronted, CreateMarket knobs, write-off against insurance) */
    fronting: boolean;
    /** Dex.totalSurplus bucket + SweepSurplus + feeVault + createFee (V = C + I + R + S + F); otherwise V = C + I + R + F */
    surplusBucket: boolean;
    /** Liquidate mode 0 requires shortfall > 0 (S1(a)): a SOLVENT under-margined leg can only be taken over (mode 1) */
    mode0NeedsShortfall: boolean;
    /** CreateMarket rejects minMm == 0 */
    minMmRequired: boolean;
    /** which slice of the trade fee the funding guard budgets: "nonRewardShare" (r4: tradeFeeBps - floor(tradeFeeBps *
     *  rewardBps / 1e4)) or "fullFee" (v2 @ 87290e9: tradeFeeBps itself) — see fundingCfgProblem */
    fundingBudget: "nonRewardShare" | "fullFee";
    /** where creditTradeFee sends the trade fee: "rewardBps" (r4: floor(fee * Market.rewardBps / 1e4) -> rewardAccrued, the
     *  rest -> insurance / surplus) or "allToReward" (v2 @ 87290e9: 100% -> rewardAccrued, insurance gets NO trade fee;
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
    caps: { fronting: true, surplusBucket: true, mode0NeedsShortfall: false, minMmRequired: false, fundingBudget: "nonRewardShare", feeRouting: "rewardBps", deadOpError: 102 },
    removedOps: { core: [], adapter: [], oracleAmm: [] },
  },
  v2: {
    abi: "v2", commit: "87290e9",
    sizes: { dex: 128, market: 360, adapterCfg: 312, oracleAmmCtx: 1712 },
    dex: { // Layout.lean:108-124
      magic: 0, version: 4, vaultBump: 5, decimals: 6, allowFreeze: 7, quoteMint: 8, vaultPda: 40, nextMarketId: 72, nextPortfolioId: 80,
      vaultBalance: 88, totalCapital: 96, totalInsurance: 104, totalResidual: 112, totalRewards: 120,
    },
    mkt: { // Layout.lean:128-170 — FRONTING: add maxFrontBps / maxInsDrawBps / insFronted here when upstream re-adds them
      magic: 0, status: 4, deficitMode: 5, marketId: 8, dex: 16, oracleAuth: 48, markPrice: 80, lastOracleSlot: 88, windDownSlot: 96, exitWindow: 104,
      maxStaleness: 112, lastRampSlot: 120, imBps: 128, mmBps: 136, liqFeeBps: 144, tradeFeeBps: 152, maxMoveBps: 160, maxOi: 168, realizedPool: 176,
      insurance: 184, totalPosPnl: 192, totalInsShares: 200, oiLong: 208, oiShort: 216, rawBasisLong: 224, rawBasisShort: 232, adlLong: 240, adlShort: 248,
      kLong: 256, kShort: 264, resolvedNum: 272, resolvedDen: 280, activeLegs: 288, minMm: 296, rewardAccrued: 304, rewardRecipient: 312,
      fundingCfg: 344, premiumEwma: 352,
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
    caps: { fronting: false, surplusBucket: false, mode0NeedsShortfall: true, minMmRequired: true, fundingBudget: "fullFee", feeRouting: "allToReward", deadOpError: 123 },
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
/** v2 (87290e9) ELFs as built from source (sha256 == the constants upstream pins in Percolator/Verify/MainnetFacts.lean). */
export const V2_CODE: Readonly<Record<"percolator" | "oracle_adapter" | "reward_module" | "oracle_amm_matcher", { len: number; sha256: string }>> = {
  percolator: { len: 100_536, sha256: "b259fb8ca9cc351aa3d643dc1a463f5bc5db8e7ee2597f0eacf70694ba587d2a" },
  oracle_adapter: { len: 18_656, sha256: "c92e7b41b1a5d19576d001c5d51add6903114b381ec40c014624ddec0b69bd53" },
  reward_module: { len: 21_856, sha256: "a3e99306d9138c2bb5a1a316f7eea51234195470d91bbd106431016e19cf046c" },
  oracle_amm_matcher: { len: 23_672, sha256: "c5fd347caa6b355b0064530b42ec6816b23b654ce9c5eb0274d7e8c2aaaf607a" },
};

/**
 * The on-chain funding guard (checkFundingCfg) as a client check; returns null when the program would accept, else why not.
 * The "irrecoverable" fee the budget is built from differs:
 *   r4 (e3e534d Program.lean:770-783): irrec = tradeFeeBps - floor(tradeFeeBps * rewardBps / 1e4)   (the NON-reward slice)
 *   v2 (87290e9 Program.lean:694-706): irrec = tradeFeeBps   (the whole fee: all of it leaves to the reward pot; rewardBps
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
