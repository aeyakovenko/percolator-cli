/**
 * percolator-lean constants, account layouts, opcodes and error codes of the ONE ABI this client speaks: the live
 * mainnet deployment (round 16, lean-mainnet-v13.json). Which builds that is: abi.ts (LEAN_CODE). Older ABIs and
 * revisions are in git history only.
 */
import { PublicKey } from "@solana/web3.js";

// ---------- deployed programs (mainnet-beta, round 16: round 15's source + the #194 vault op 9, bytes built --certify-strict at
// percolator-lean 85709e4 (proofs green at 85709e4), NEW ids, upgrade keys BURNED 2026-12-16 ~13:50 UTC
// (formerly the funder); ids, hashes and accounts: lean-mainnet-v13.json). Round 15's ids (retired, upgrade keys burned 2026-12-16) are in
// lean-mainnet-v12.json; scripts that act on round 15 read that manifest directly. ----------
export const LEAN_MAINNET = {
  percolator: new PublicKey("Bh8chd8WmkQGomijCPxnya6zzdzSVQYDD2xpNnjpqu65"),
  oracleAdapter: new PublicKey("CrGbyZAG9yH5wsNW6WecMvq5q97aAaVWVnYScQAvSxB9"),
  rewardModule: new PublicKey("4iyCM3Ye1bGcPZkxjXffEqbEHdoZdzMkb91VLSLzuqFf"),
  insuranceModule: new PublicKey("AM3vxoA3gmqYDKyWoFyVtDDSc9oDoArKqLtjE7EuXSZo"),
  oracleAmmMatcher: new PublicKey("3LPYitUCAk1MyiVU3YWxu9RsNgsR8YBLNHKLAgN6Rmap"),
} as const;

export const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const SYSTEM_PROGRAM_ID = new PublicKey("11111111111111111111111111111111");

// ---------- scales & bounds ----------
export const POS_SCALE = 1_000_000n;
export const ADL_ONE = 1_000_000_000n;
export const BPS_DEN = 10_000n;
export const K_ZERO = 0x4000000000000000n;
/** extra precision of Market.kLong / kShort and Leg.entryK: a leg's unsettled PnL is
 *  rawBasis * |K_side - entryK| / (POS_SCALE * K_SCALE) */
export const K_SCALE = 10_000n;
export const MAX_PRICE = 1_000_000_000_000n;
export const MAX_OI = 10_000_000_000_000n;
export const MAX_LEGS = 8;
/** InitDex: minimum lamports the vault PDA must end up with (165-byte token account) */
export const SPL_TOKEN_ACCOUNT_RENT = 2_039_280n;

// ---------- magics (u32 LE at offset 0) ----------
export const MAGIC = {
  DEX: 0x58454450,        // "PDEX"
  MARKET: 0x50544b4d,     // "MKTP"
  PORTFOLIO: 0x4f4c4650,  // "PFLO"
  MRET: 0x5445524d,       // "MRET" — OracleAmm ctx / MatcherReturn header
  ADAPTER: 0x5044414f,    // "OADP"
  FEED: 0x44454546,       // "FEED"
} as const;

// ---------- PDA seed tags (4 bytes) ----------
export const SEED = {
  DEX_VAULT: Buffer.from("dvlt"),   // [dvlt, dex]           → percolator
  ORACLE_AUTH: Buffer.from("orac"), // [orac, adapterCfg]    → oracle_adapter
  REW_AUTH: Buffer.from("rewm"),    // [rewm, rewardCfg]     → reward_module
} as const;

export const STATUS = { ACTIVE: 0, WINDDOWN: 1, RESOLVED: 2, TOMBSTONED: 3 } as const;
export const SIDE = { FLAT: 0, LONG: 1, SHORT: 2 } as const;

// ---------- account sizes (the programs check them with ==) ----------
// The DEX keeps its E6 accounting as raw token base units, so collateral must be a
// 6-decimal USD-style token (e.g. USDC); any other decimals silently breaks conservation.
export const COLLATERAL_DECIMALS = 6;
export const DEX_SIZE = 136;
export const MARKET_SIZE = 464;
export const PORTFOLIO_SIZE = 976;
export const ADAPTER_CFG_SIZE = 312;
export const ORACLE_AMM_CTX_SIZE = 1856;
export const FEED_SIZE = 32;
/** percolator-lean d37b2e85+ (#223 reincarnation guard): RewardCfg grew to 408 B (+marketId u64 at 400). The frozen
 *  mainnet r16 reward module (85709e4) keeps 400 B; parsers accept both, an account is CREATED at the size of the module it is for. */
export const REWARD_CFG_SIZE = 408;
export const REWARD_CFG_SIZE_V1 = 400;
/** The size to CREATE a RewardCfg at for the reward module pinned in `LEAN_CODE` (abi.ts). Change it together with the pin (#149). */
export const REWARD_CFG_SIZE_PINNED = REWARD_CFG_SIZE_V1;
export const EPOCH_SIZE = 104;
/** percolator-lean b8886ec+ (reward module after #98): EpochState grew to 112 B (+claimedBids u64 at 104). The frozen
 *  mainnet reward module keeps 104 B; parsers accept both, an account is CREATED at the size of the module it is for. */
export const EPOCH_SIZE_V2 = 112;
export const BIDDER_SIZE = 120;

// ---------- offsets ----------
/** Dex (136 B). Conservation: vaultBalance == SPL vault == totalCapital + totalInsurance + totalResidual +
 *  totalRewards + totalBuffer. Bytes 4 (version) and 80..87 (nextPortfolioId) are not written by the program. */
export const DexOff = {
  magic: 0, vaultBump: 5, decimals: 6, allowFreeze: 7, quoteMint: 8, vaultPda: 40, nextMarketId: 72,
  vaultBalance: 88, totalCapital: 96, totalInsurance: 104, totalResidual: 112, totalRewards: 120, totalBuffer: 128,
} as const;

/** Market (464 B). Reserved / never written: byte 5, 96..111 (was windDownSlot, exitWindow), 120..127, 200..207 (was
 *  totalInsShares), 352..359 (was premiumEwma). insuranceAuth / bufferAuth are frozen at CreateMarket (zero = nobody).
 *  cumFronted / cumRepaid / cumBadDebtPaid are WRAPPING u64 flow counters. */
export const MktOff = {
  magic: 0, status: 4, maxFrontBps: 6, marketId: 8, dex: 16, oracleAuth: 48, markPrice: 80, lastOracleSlot: 88,
  maxStaleness: 112, imBps: 128, mmBps: 136, liqFeeBps: 144, tradeFeeBps: 152, maxMoveBps: 160, maxOi: 168, realizedPool: 176,
  insurance: 184, totalPosPnl: 192, oiLong: 208, oiShort: 216, rawBasisLong: 224, rawBasisShort: 232, adlLong: 240, adlShort: 248,
  kLong: 256, kShort: 264, resolvedNum: 272, resolvedDen: 280, activeLegs: 288, minMm: 296, rewardAccrued: 304, rewardRecipient: 312,
  fundingCfg: 344, insFronted: 360, insuranceAuth: 368,
  buffer: 400, bufferAuth: 408, cumFronted: 440, cumRepaid: 448, cumBadDebtPaid: 456,
} as const;

/** Portfolio (976 B): 144 B header + 8 leg slots of 104 B. Bytes 4 (legCount) and 8..15 (portfolioId) are not written. */
export const PflOff = {
  magic: 0, totalLockedMm: 16, dex: 24, owner: 56, capital: 88,
  totalMm: 96, totalIm: 104, matcherCtx: 112, headerSize: 144, legStride: 104,
} as const;

export const LegOff = {
  active: 0, side: 1, bankruptMark: 2, marketId: 8, market: 16, rawBasis: 48, entryK: 56, posPnl: 64,
  cachedMm: 72, cachedIm: 80, lastRefreshSlot: 88, lockedMm: 96,
} as const;

/** OracleAmmMatcher ctx (1,856 B, 9db4c10; the program rejects any other size, so the 1,792 B ctx of f09ce3f ..
 *  747e2c9 cannot quote under this build): MatcherReturn header + quote slots (0..80), the pinned LP portfolio @80 and Dex @112, the
 *  frozen parameters, the market-id allowlist, the exit cooldown + reward counters (304..384) and 8 market slots of
 *  184 B (176 B before 9db4c10: imBps @6 and minMm @176 are new, copied from the Market at init for the entry cap).
 *  Every parameter is frozen at InitOracleAmm (no owner, no update op); the tail of each slot is adaptive state
 *  rewritten by quotes. exitRequestSlot / exitUnlockSlot are written only by RequestAmmExit / CancelAmmExit, which
 *  the LP portfolio's OWNER signs: with a PercolatorVault as LP that is the vault's PDA, which signs them through the
 *  vault's permissionless ops 7 / 8 (f55ecf6; op 7 gated on the queued shares' cash shortfall, op 8 since a5dd64b only with
 *  nothing queued: pvAmmExitGate). The counters @336..384 are written by fills and read by no gate. */
export const AmmOff = {
  magic: 0, status: 4, seq: 8, quotesBase: 16, quoteStride: 16, lpPfl: 80, dex: 112, baseSpreadBps: 144, reduceSpreadBps: 152, maxSkewBps: 160, paused: 168, allowedCount: 169,
  crossBetaBps: 170, toxicFlowMaxBps: 172, basisSurchargeBps: 174, allowedMarkets: 176, impactBps: 240, confMultBps: 248, maxUtilBps: 256,
  quadImpactBps: 264, volMultBps: 266, ewmaDecaySlots: 268, percolatorProg: 272,
  cooldownSlots: 304, startSlot: 312, exitRequestSlot: 320, exitUnlockSlot: 328, totalFillCount: 336, totalVolumeQty: 344, totalVolumeNotional: 352, cumActiveSlots: 360,
  lastRewardSlot: 368, minEquity: 376, slotsBase: 384, slotStride: 184,
} as const;
/** ENTRY cap of the OracleAmm (9db4c10, issue #59): an inventory-INCREASING fill needs
 *  lp.totalIm + max(ceil(ceil(fillQty x max(mark, feed) / 1e6) x slot.imBps / 1e4), slot.minMm) <= floor(lpEquity / this)
 *  (609 otherwise); lpEquity = capital + totalLockedMm. Reducing fills are never capped. */
export const AMM_ENTRY_IM_DIV = 10n;
/** AmmSlot.volEwmaBps (u32 @152) holds the realized-vol EWMA in bps x this (efb6525; whole bps before) */
export const VOL_SUB_SCALE = 100_000n;
/** InitOracleAmm fails 103 with cooldownSlots above this (~7 days) */
export const MAX_AMM_COOLDOWN_SLOTS = 1_512_000n;
export const AmmSlotOff = {
  feedType: 0, flags: 1, corrGroup: 2, tradeFeeBps: 4, imBps: 6, maxInvQty: 8, maxFillQty: 16, maxFeedAge: 24, maxConfBps: 32, feedAccount: 40, feedOwner: 72, feedId: 104,
  lastFeedPrice: 136, lastQuoteSlot: 144, volEwmaBps: 152, flowEwmaBiased: 156, lastAmmInv: 160, lastAmmSide: 168, minMm: 176,
} as const;
/** InitOracleAmm header length and per-market descriptor stride. */
export const ORACLE_AMM_HEADER_LEN = 64;
export const ORACLE_AMM_DESC_LEN = 80;
/** OracleAmmMatcher opcodes. Quote (2) is the 0-signer CPI entrypoint (k == 1 ONLY); RequestExit / CancelExit are
 *  signed by the LP portfolio's owner. */
export const ORACLE_AMM_IX = { Init: 0, Quote: 2, RequestExit: 3, CancelExit: 4 } as const;
/** Pyth PriceUpdateV2 / Chainlink OCR2 Transmissions offsets as the on-chain feed parser reads them. */
export const PythOff = { minSize: 133, verLevel: 40, feedId: 41, price: 73, conf: 81, expo: 89, publishTime: 93, postedSlot: 125 } as const;
export const ChainlinkOff = { headerTotal: 200, entrySize: 48, version: 8, decimals: 138, latestRoundId: 143, liveLength: 148, liveCursor: 152 } as const;

/** Oracle adapter cfg (312 B; a hybrid after-hours cfg is 328 B and is not parsed by this client). */
export const FEED_TYPE = { CUSTOM: 0, PYTH_V2: 1, CHAINLINK: 2, SWITCHBOARD: 3 } as const;
export const AdapterOff = {
  magic: 0, pdaBump: 4, feedType: 5, quoteFeedType: 6, flags: 7, percProg: 8, market: 40, feedAccount: 72, maxFeedAge: 104, maxConfBps: 112,
  fundingBpsPerStep: 120, feedOwner: 128, feedId: 160, quoteFeed: 192, quoteFeedOwner: 224, quoteFeedId: 256, ewmaAlphaBps: 288, ewmaPrice: 296, ewmaMaxDevBps: 304,
} as const;

export const FeedOff = { magic: 0, price: 8, conf: 16, publishSlot: 24 } as const;

// ---------- opcodes ----------
/** The 21 core opcodes (1, 3, 15, 18 and 20 do not exist: 123 invalidInstruction). */
export const IX = {
  InitDex: 0, CreateMarket: 2, UpdateOracle: 4,
  InitPortfolio: 5, DepositCollateral: 6, WithdrawCollateral: 7, DepositInsurance: 8,
  WithdrawInsurance: 9, RefreshLeg: 10, Trade: 11, Liquidate: 12, ClearDeadLeg: 13,
  StartWindDown: 14, ResolveMarket: 16, ClaimResolved: 17,
  CloseAccount: 19, ClaimReward: 21, SetPortfolioMatcher: 22, TradeWithMatcher: 23,
  DepositBuffer: 24, WithdrawBuffer: 25,
} as const;
export const ADAPTER_IX = { Init: 0, Crank: 1 } as const;
export const REWARD_IX = { InitReward: 0, StartEpoch: 1, SubmitBid: 2, SettleEpoch: 3, ClaimQuote: 4 } as const;

// ---------- reward module offsets ----------
export const RewOff = {
  magic: 0, pdaBump: 4, burnMode: 5, quoteDecimals: 6, targetDecimals: 7, percProg: 8, dex: 40,
  market: 72, quoteMint: 104, quoteVault: 136, targetMint: 168, targetEscrow: 200, targetTokProg: 232,
  burnSinkTok: 264, activeEpochAcc: 296, epochSlots: 328, minBatchQuote: 336, reserveRateE6: 344,
  activeEpochId: 352, activeQuote: 360, rolloverQuote: 368, pendingClaims: 376, totalQuoteSpent: 384,
  totalTargetBurned: 392,
  /** 408 B configs only (absent in the 400 B r16 layout). */ marketId: 400,
} as const;
export const EpochOff = {
  magic: 0, settled: 4, cfg: 8, epochId: 40, quotePot: 48, virtBids: 56, totalBids: 64,
  quotePaid: 72, startSlot: 80, endSlot: 88, claimedQuote: 96,
  /** 112 B epochs only (b8886ec+): the sum of the closed receipts' bids; the last claim sweeps the rounding dust */
  claimedBids: 104,
} as const;
export const BidOff = { magic: 0, cfg: 8, epochAcc: 40, bidder: 72, epochId: 104, amount: 112 } as const;
export const MAGIC_REWARD = 0x4d574552; // "REWM"
export const MAGIC_EPOCH = 0x48435045;  // "EPCH"
export const MAGIC_BID = 0x52444942;    // "BIDR"
export const MAGIC_CLOSED = 0x44454144; // "DEAD" — stamped on closed accounts incl. claimed BidReceipts

/** 0 = open/increase, 1 = reduce, 4 = auto-netted buy/sell (reduce + hand-off + open + flip in one). With
 *  TradeWithMatcher use NETTED for "just buy/sell qty": OPEN/CLOSE fail (invalidSide/legNotFound) whenever the
 *  LP's current inventory is on the wrong side. Modes 2/3 (position hand-off) are used internally by NETTED and are
 *  rejected by TradeWithMatcher; bilateral `trade` passes its mode byte through unfiltered. */
export const TRADE_MODE = { OPEN: 0, CLOSE: 1, FLIP: 4, NETTED: 4 } as const;

// ---------- custom error codes ----------
export const LEAN_ERRORS: Record<number, string> = {
  100: "invalidMagic", 101: "invalidStatus", 102: "unauthorized", 103: "invalidParams",
  104: "oracleClamp", 105: "oracleNotStale", 106: "oracleStale", 107: "insufficientMargin",
  108: "insufficientFunds", 109: "aliasedAccounts", 110: "marketMismatch", 111: "ownerMismatch",
  112: "mintMismatch", 113: "vaultMismatch", 114: "oiLimitExceeded", 115: "adlHaircutActive",
  116: "positionHealthy", 117: "exitWindowActive", 118: "nonzeroOi", 119: "nonzeroState",
  120: "invalidTokenProg", 121: "invalidSide", 122: "stalePortfolioLeg", 123: "invalidInstruction",
  124: "portfolioFull", 125: "legNotFound", 126: "oracleSameSlot", 127: "dexMismatch",
  128: "invalidVaultState", 129: "invalidSysProg", 130: "execPriceClamp", 131: "invalidMatcher",
  // OracleAmmMatcher. 600 = inventory-INCREASING fills paused, or the LP owner's exit cooldown ran out (reducing fills
  // stay on), or a mode-4 fill that reduces the AMM's inventory on a side with an ADL haircut (use mode 1). Since
  // e9d9b6f a REDUCING fill in a mode other than 1 / 4 is 103 invalidParams (it was 600); 604 = feed / mark too far apart, or an increasing quote whose price leaves the band; 606 = the LP holds
  // inventory on the market and its leg was not refreshed in THIS slot (always, since efb6525: no calm-price skip).
  600: "oracleAmm.paused", 601: "oracleAmm.marketMismatch", 602: "oracleAmm.invCapExceeded",
  603: "oracleAmm.utilCapExceeded", 604: "oracleAmm.oracleDiverged", 605: "oracleAmm.badPortfolio",
  606: "oracleAmm.stalePortfolio", 607: "oracleAmm.exitAlreadyPending", 608: "oracleAmm.exitNotPending",
  // 609 = an inventory-increasing fill would take the LP's total initial margin above a tenth of its equity (entry cap)
  609: "oracleAmm.imCapExceeded",
  // oracle adapter
  300: "adapter.feedStale", 301: "adapter.feedWideConf", 302: "adapter.feedMismatch",
  303: "adapter.progMismatch", 304: "adapter.badFeedFormat", 305: "adapter.badFeedId",
  306: "adapter.ewmaDevExceeded", 307: "adapter.ewmaNotEnabled", 308: "adapter.ewmaSameSlot",
  // reward module
  400: "reward.progMismatch", 401: "reward.dexMismatch", 402: "reward.mktMismatch", 403: "reward.mintMismatch",
  404: "reward.sinkMismatch", 405: "reward.epochActive", 406: "reward.badBurnMode", 407: "reward.recipientBad",
  408: "reward.belowMinBatch", 409: "reward.epochClosed", 410: "reward.epochNotEnded", 411: "reward.epochMismatch",
  413: "reward.vaultMismatch",
  // insurance module (insurance-module.ts INS_MODULE_ERRORS)
  500: "ins.progMismatch", 501: "ins.dexMismatch", 502: "ins.mktMismatch", 503: "ins.mintMismatch", 504: "ins.poolMismatch",
  505: "ins.cooldownActive", 506: "ins.authMismatch", 507: "ins.pdaMismatch", 508: "ins.poolWipedOut", 509: "ins.sharesNonzero",
  510: "ins.minSharesNotMet", 511: "ins.withdrawNotRequested", 512: "ins.withdrawExceedsRequest", 513: "ins.withdrawTimerActive",
  514: "ins.withdrawAlreadyPending", 515: "ins.minPayoutNotMet",
};

/** Map a custom program error number to its name ("custom:<n>" if unknown). */
export function leanErrorName(code: number): string {
  return LEAN_ERRORS[code] ?? `custom:${code}`;
}
