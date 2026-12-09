/**
 * percolator-lean v2 account parsers (pinned to `2dc4d21`, offsets from constants.ts).
 */
import { PublicKey } from "@solana/web3.js";
import type { OracleAmmRev } from "./constants.js";
import {
  MAGIC, INS_WITHDRAW_COOLDOWN_BUCKETS, INS_BUCKET_SHIFT, DexOff, MktOff, PflOff, LegOff, InsOff, MatcherCfgOff, AdapterOff, FeedOff,
  DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, INS_RECEIPT_SIZE, MATCHER_CFG_SIZE, ADAPTER_CFG_SIZE,
  FEED_SIZE, MAX_LEGS, SIDE, STATUS, K_ZERO, ADL_ONE, PREM_ZERO,
  PropOff, PROP_CTX_SIZE, RewOff, EpochOff, BidOff, REWARD_CFG_SIZE, EPOCH_SIZE, BIDDER_SIZE,
  MAGIC_REWARD, MAGIC_EPOCH, MAGIC_BID, POS_SCALE, BPS_DEN, TRADE_MODE,
  ORACLE_AMM_CTX_SIZE, ORACLE_AMM_CTX_SIZE_V1, AmmOff, AmmOffV1, AmmSlotOff, PythOff, ChainlinkOff, FEED_TYPE, MAX_PRICE, ORACLE_AMM_FLOW_ZERO, ORACLE_AMM_FLOW_MAX,
} from "./constants.js";
import { LEAN_ABI, abiOfSize, abiSpecForSize, frontCounterProblem, type LeanAbi } from "./abi.js";

const u8 = (b: Buffer, o: number) => b.readUInt8(o);
const u32 = (b: Buffer, o: number) => b.readUInt32LE(o);
const u64 = (b: Buffer, o: number) => b.readBigUInt64LE(o);
const pk = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
const isZeroKey = (b: Buffer, o: number) => b.subarray(o, o + 32).every((x) => x === 0);
/** fields a layout does not have (offset undefined in abi.ts) read as 0 / the zero key */
const optU64 = (b: Buffer, o: number | undefined) => (o === undefined ? 0n : u64(b, o));
const optPk = (b: Buffer, o: number | undefined) => (o === undefined ? PublicKey.default : pk(b, o));

function expect(b: Buffer, magic: number, size: number, what: string) {
  if (b.length !== size) throw new Error(`${what}: bad size (${b.length} !== ${size})`);
  const m = u32(b, 0);
  if (m !== magic) throw new Error(`${what}: bad magic 0x${m.toString(16)}`);
}

/** Which percolator-lean account type a buffer holds (strict magic + exact size), or null. */
export function accountKind(b: Buffer): "dex" | "market" | "portfolio" | "insReceipt" | "matcherCfg" | "propAmmCtx" | "oracleAmmCtx" | "adapterCfg" | "feed" | "rewardCfg" | "epochState" | "bidReceipt" | null {
  if (b.length < 4) return null;
  switch (u32(b, 0)) {
    case MAGIC.DEX: return abiOfSize("dex", b.length) ? "dex" : null;
    case MAGIC.MARKET: return abiOfSize("market", b.length) ? "market" : null;
    case MAGIC.PORTFOLIO: return b.length === PORTFOLIO_SIZE ? "portfolio" : null;
    case MAGIC.INSURANCE: return b.length === INS_RECEIPT_SIZE ? "insReceipt" : null;
    case MAGIC.MATCHER: return b.length === MATCHER_CFG_SIZE ? "matcherCfg" : null;
    case MAGIC.MRET: return b.length === PROP_CTX_SIZE ? "propAmmCtx" : b.length === ORACLE_AMM_CTX_SIZE_V1 || abiOfSize("oracleAmmCtx", b.length) ? "oracleAmmCtx" : null;
    case MAGIC_REWARD: return b.length === REWARD_CFG_SIZE ? "rewardCfg" : null;
    case MAGIC_EPOCH: return b.length === EPOCH_SIZE ? "epochState" : null;
    case MAGIC_BID: return b.length === BIDDER_SIZE ? "bidReceipt" : null;
    case MAGIC.ADAPTER: return abiOfSize("adapterCfg", b.length) ? "adapterCfg" : null;
    case MAGIC.FEED: return b.length === FEED_SIZE ? "feed" : null;
    default: return null;
  }
}

// ---------------------------------------------------------------- Dex
export interface Dex {
  /** which core ABI this account belongs to (from its size). v2 has no admin / feeVault / createFee / totalSurplus:
   *  they parse as the zero key / 0 there. */
  abi: LeanAbi;
  version: number; vaultBump: number; decimals: number; allowFreeze: number;
  admin: PublicKey; quoteMint: PublicKey; vault: PublicKey; feeVault: PublicKey;
  nextMarketId: bigint; nextPortfolioId: bigint; createFee: bigint;
  vaultBalance: bigint; totalCapital: bigint; totalInsurance: bigint; totalResidual: bigint; totalSurplus: bigint; totalRewards: bigint;
  /** v2 @ a603814 ONLY (the key is ABSENT on r4): B_tot, the sum of every market's bad-debt buffer */
  totalBuffer?: bigint;
}
export function parseDex(b: Buffer): Dex {
  const spec = abiSpecForSize("dex", b.length, "Dex");
  expect(b, MAGIC.DEX, spec.sizes.dex, "Dex");
  const O = spec.dex;
  return {
    abi: spec.abi,
    version: u8(b, O.version), vaultBump: u8(b, O.vaultBump), decimals: u8(b, O.decimals), allowFreeze: u8(b, O.allowFreeze),
    admin: optPk(b, O.admin), quoteMint: pk(b, O.quoteMint), vault: pk(b, O.vaultPda), feeVault: optPk(b, O.feeVault),
    nextMarketId: u64(b, O.nextMarketId), nextPortfolioId: u64(b, O.nextPortfolioId), createFee: optU64(b, O.createFee),
    vaultBalance: u64(b, O.vaultBalance), totalCapital: u64(b, O.totalCapital), totalInsurance: u64(b, O.totalInsurance),
    totalResidual: u64(b, O.totalResidual), totalSurplus: optU64(b, O.totalSurplus), totalRewards: u64(b, O.totalRewards),
    ...(O.totalBuffer === undefined ? {} : { totalBuffer: u64(b, O.totalBuffer) }),
  };
}

// ---------------------------------------------------------------- Market
export interface Market {
  /** which core ABI this account belongs to (from its size). Fields the layout lacks parse as 0 / null: on v2 @ 1ec11db
   *  that is marketAdmin and maxInsDrawBps (maxFrontBps u16 @6 and insFronted @360 exist there since v2.2). EXCEPTION: rewardBps, which v2
   *  @ 1ec11db no longer stores because 100% of every trade fee goes to the reward pot — it is reported as 10000 there. */
  abi: LeanAbi;
  /** r4: 1 iff unfronted bad debt latched the order-independent deficit escrow. v2 @ a603814 has no such byte: 0. */
  deficitMode: number;
  status: number; statusName: string; marketId: bigint; dex: PublicKey;
  oracleAuth: PublicKey; marketAdmin: PublicKey | null;
  markPrice: bigint; lastOracleSlot: bigint; windDownSlot: bigint;
  exitWindow: bigint; maxStaleness: bigint;
  /** @deprecated legacy name of bytes 152..159 — same value as `lastRampSlot`. */
  warmupSlots: bigint;
  /** r4: slot of the last saturated oracle ramp tick / bankruptcy (0 = none); for 150 slots after it the PropAMM refuses
   *  to quote. v2 @ a603814 removed the field and the cooldown: 0. */
  lastRampSlot: bigint;
  imBps: bigint; mmBps: bigint; liqFeeBps: bigint; tradeFeeBps: bigint; maxMoveBps: bigint;
  maxInsDrawBps: bigint; maxOi: bigint; minMm: bigint;
  realizedPool: bigint; insurance: bigint; insFronted: bigint; maxFrontBps: bigint; totalPosPnl: bigint; totalInsShares: bigint;
  oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint;
  adlLong: bigint; adlShort: bigint;
  /** raw cumulative K (biased by K_ZERO) */
  kLong: bigint; kShort: bigint;
  resolvedNum: bigint; resolvedDen: bigint; activeLegs: bigint; rewardBps: bigint; rewardAccrued: bigint; rewardRecipient: PublicKey;
  /** v2 @ 1ec11db ONLY (the key is ABSENT on r4, whose parsed output is frozen by the golden fixture): the birth-frozen
   *  key that may sign core op 9 WithdrawInsurance; null = zero key (nobody can ever withdraw: donate-only market). */
  insuranceAuth?: PublicKey | null;
  /** v2 @ a603814 ONLY (ABSENT on r4): the market's bad-debt buffer B_m (quote atoms); the birth-frozen key that may
   *  sign op 25 WithdrawBuffer (null = zero key: donate-only); and three WRAPPING u64 flow counters — total fronted from
   *  insurance, total repaid to it, total bad debt paid by the buffer. Compare counters with wrapSub64 only. */
  buffer?: bigint; bufferAuth?: PublicKey | null; cumFronted?: bigint; cumRepaid?: bigint; cumBadDebtPaid?: bigint;
  /** 9b45ad1 built-in funding: packed cfg (0 = off), raw biased premium EWMA, and its signed E6 value (100 = 1 bps). */
  fundingCfg: bigint; premiumEwma: bigint; premiumE6: bigint;
  funding: { baseIntE6: number; deadbandE6: number; maxFund8hBps: number; decaySlots: number } | null;
}
const STATUS_NAMES = ["Active", "WindDown", "Resolved", "Tombstoned"];
const fundingOf = (c: bigint) => c === 0n ? null : {
  baseIntE6: Number(c & 0xffffn), deadbandE6: Number((c >> 16n) & 0xffffn), maxFund8hBps: Number((c >> 32n) & 0xffffn), decaySlots: Number((c >> 48n) & 0xffffn) };
export function parseMarket(b: Buffer): Market {
  const spec = abiSpecForSize("market", b.length, "Market");
  expect(b, MAGIC.MARKET, spec.sizes.market, "Market");
  const O = spec.mkt;
  const status = u8(b, O.status);
  return {
    abi: spec.abi, deficitMode: O.deficitMode === undefined ? 0 : u8(b, O.deficitMode),
    status, statusName: STATUS_NAMES[status] ?? `?${status}`, marketId: u64(b, O.marketId), dex: pk(b, O.dex),
    oracleAuth: pk(b, O.oracleAuth), marketAdmin: O.marketAdmin === undefined || isZeroKey(b, O.marketAdmin) ? null : pk(b, O.marketAdmin),
    markPrice: u64(b, O.markPrice), lastOracleSlot: u64(b, O.lastOracleSlot), windDownSlot: u64(b, O.windDownSlot),
    exitWindow: u64(b, O.exitWindow), maxStaleness: u64(b, O.maxStaleness), warmupSlots: optU64(b, O.lastRampSlot), lastRampSlot: optU64(b, O.lastRampSlot),
    imBps: u64(b, O.imBps), mmBps: u64(b, O.mmBps), liqFeeBps: u64(b, O.liqFeeBps), tradeFeeBps: u64(b, O.tradeFeeBps),
    maxMoveBps: u64(b, O.maxMoveBps), maxInsDrawBps: optU64(b, O.maxInsDrawBps), maxOi: u64(b, O.maxOi), minMm: u64(b, O.minMm),
    realizedPool: u64(b, O.realizedPool), insurance: u64(b, O.insurance), insFronted: optU64(b, O.insFronted),
    maxFrontBps: O.maxFrontBps === undefined ? 0n : BigInt(b.readUInt16LE(O.maxFrontBps)),
    totalPosPnl: u64(b, O.totalPosPnl), totalInsShares: u64(b, O.totalInsShares),
    oiLong: u64(b, O.oiLong), oiShort: u64(b, O.oiShort), rawBasisLong: u64(b, O.rawBasisLong), rawBasisShort: u64(b, O.rawBasisShort),
    adlLong: u64(b, O.adlLong), adlShort: u64(b, O.adlShort), kLong: u64(b, O.kLong), kShort: u64(b, O.kShort),
    resolvedNum: u64(b, O.resolvedNum), resolvedDen: u64(b, O.resolvedDen), activeLegs: u64(b, O.activeLegs),
    rewardBps: O.rewardBps === undefined ? 10_000n : u64(b, O.rewardBps), rewardAccrued: u64(b, O.rewardAccrued), rewardRecipient: pk(b, O.rewardRecipient),
    // v2 @ 06b4f17 (caps.deadFields false): premiumEwma is never written (0) — there is no premium, report 0 instead of -2^62
    fundingCfg: u64(b, O.fundingCfg), premiumEwma: u64(b, O.premiumEwma), premiumE6: spec.caps.deadFields ? u64(b, O.premiumEwma) - PREM_ZERO : 0n,
    funding: fundingOf(u64(b, O.fundingCfg)),
    ...(O.insuranceAuth === undefined ? {} : { insuranceAuth: isZeroKey(b, O.insuranceAuth) ? null : pk(b, O.insuranceAuth) }),
    ...(O.buffer === undefined || O.bufferAuth === undefined ? {} : {
      buffer: u64(b, O.buffer), bufferAuth: isZeroKey(b, O.bufferAuth) ? null : pk(b, O.bufferAuth),
      cumFronted: optU64(b, O.cumFronted), cumRepaid: optU64(b, O.cumRepaid), cumBadDebtPaid: optU64(b, O.cumBadDebtPaid) }),
  };
}
/** Signed K relative to K_ZERO. */
export const kSigned = (k: bigint) => k - K_ZERO;
export const isMarketActive = (m: Market) => m.status === STATUS.ACTIVE;

// ---------------------------------------------------------------- Portfolio
export interface Leg {
  index: number; side: number; sideName: "flat" | "long" | "short";
  marketId: bigint; market: PublicKey;
  rawBasis: bigint; entryK: bigint; posPnl: bigint; cachedMm: bigint; cachedIm: bigint; lastRefreshSlot: bigint; lockedMm: bigint;
}
export interface Portfolio {
  legCount: number; portfolioId: bigint; totalLockedMm: bigint; dex: PublicKey; owner: PublicKey;
  capital: bigint; totalMm: bigint; totalIm: bigint; matcherCtx: PublicKey;
  /** active leg slots only */
  legs: Leg[];
}
const SIDE_NAMES = ["flat", "long", "short"] as const;
export function parsePortfolio(b: Buffer): Portfolio {
  expect(b, MAGIC.PORTFOLIO, PORTFOLIO_SIZE, "Portfolio");
  const O = PflOff;
  const legs: Leg[] = [];
  for (let i = 0; i < MAX_LEGS; i++) {
    const base = O.headerSize + i * O.legStride;
    if (u8(b, base + LegOff.active) === 0) continue;
    const side = u8(b, base + LegOff.side);
    legs.push({
      index: i, side, sideName: SIDE_NAMES[side] ?? "flat",
      marketId: u64(b, base + LegOff.marketId), market: pk(b, base + LegOff.market),
      rawBasis: u64(b, base + LegOff.rawBasis), entryK: u64(b, base + LegOff.entryK), posPnl: u64(b, base + LegOff.posPnl),
      cachedMm: u64(b, base + LegOff.cachedMm), cachedIm: u64(b, base + LegOff.cachedIm),
      lastRefreshSlot: u64(b, base + LegOff.lastRefreshSlot), lockedMm: u64(b, base + LegOff.lockedMm),
    });
  }
  return {
    legCount: u8(b, O.legCount), portfolioId: u64(b, O.portfolioId), totalLockedMm: u64(b, O.totalLockedMm),
    dex: pk(b, O.dex), owner: pk(b, O.owner), capital: u64(b, O.capital), totalMm: u64(b, O.totalMm), totalIm: u64(b, O.totalIm), matcherCtx: pk(b, O.matcherCtx),
    legs,
  };
}
/** Legs the program's same-slot freshness check covers (active and not flat). */
export const openLegs = (p: Portfolio) => p.legs.filter((l) => l.side !== SIDE.FLAT);

// ---------------------------------------------------------------- InsReceipt (r4 CORE receipt, 88 B "INSR")
// NOT the InsuranceModule receipt of v2 @ 1ec11db, which has the SAME size and magic but other offsets and is owned by
// the module program: parse that one with parseModuleInsReceipt (insurance-module.ts). Tell them apart by OWNER.
export interface InsReceipt {
  marketId: bigint; owner: PublicKey; market: PublicKey; shares: bigint;
  /** 55c167f: (slot >> 4) of the last share-minting DepositInsurance into this receipt. 0 for a receipt that was only
   *  deposited under an older program (bytes 4..7 were zero padding) => no cooldown left. */
  lastDepositBucket: number;
}
export function parseInsReceipt(b: Buffer): InsReceipt {
  expect(b, MAGIC.INSURANCE, INS_RECEIPT_SIZE, "InsReceipt");
  return { marketId: u64(b, InsOff.marketId), owner: pk(b, InsOff.owner), market: pk(b, InsOff.market), shares: u64(b, InsOff.shares),
    lastDepositBucket: b.readUInt32LE(InsOff.lastDepositBucket) };
}
/**
 * 55c167f (Issue #117) anti-JIT cooldown of WithdrawInsurance WHILE THE MARKET HAS OPEN INTEREST: the program
 * requires (slot >> 4) - receipt.lastDepositBucket >= 10, i.e. the first allowed slot is
 * `readySlot = (lastDepositBucket + 10) << 4` (between 145 and 160 slots after the deposit).
 * Returns that slot, whether `curSlot` has reached it, and how many slots are left.
 * NOT covered (read the Market): with OI > 0 the withdraw additionally needs insFronted == 0 and
 * adlLong == adlShort == ADL_ONE (else nonzeroOi 118); an EMPTY market (no OI, no raw basis) has no cooldown at all.
 * r4 ONLY. v2 @ 1ec11db has no core receipt and no core cooldown: core op 9 is signed by Market.insuranceAuth and is
 * ungated; the InsuranceModule has its own per-pool cooldown (insModuleWithdrawReadyAt in insurance-module.ts).
 */
export function insWithdrawReadyAt(receipt: Pick<InsReceipt, "lastDepositBucket">, curSlot: bigint | number): { ready: boolean; readySlot: bigint; slotsLeft: bigint } {
  const cur = BigInt(curSlot);
  const readySlot = (BigInt(receipt.lastDepositBucket) + INS_WITHDRAW_COOLDOWN_BUCKETS) << INS_BUCKET_SHIFT;
  // the program compares 32-bit buckets: mirror it exactly (cur bucket masked to u32, and it must not be behind)
  const curBucket = (cur >> INS_BUCKET_SHIFT) & 0xffffffffn;
  const ready = curBucket >= BigInt(receipt.lastDepositBucket) && curBucket - BigInt(receipt.lastDepositBucket) >= INS_WITHDRAW_COOLDOWN_BUCKETS;
  return { ready, readySlot, slotsLeft: ready || readySlot <= cur ? 0n : readySlot - cur };
}

// ---------------------------------------------------------------- PropAMM ctx (Matcher.lean:31-50)
export interface PropAmmQuoteSlot { execPrice: bigint; fillQty: bigint }
export interface PropAmmCtx {
  /** MatcherReturn header: status 0 = ok; seq = sequence number of the LAST quote written (core sends preSeq + 1). */
  status: number; seq: bigint;
  /** All 8 quote slots as last written (slot i = leg i of the most recent quote; stale beyond that quote's k). */
  quotes: PropAmmQuoteSlot[];
  owner: PublicKey; halfSpreadBps: bigint; impactBps: bigint; maxFillQty: bigint; paused: boolean;
  /** IMMUTABLE allowlist: the first `allowedCount` market ids. */
  allowedCount: number; allowedMarkets: bigint[];
}
/** Parse a 272-byte PropAMM ctx ("MRET" header + 8 quote slots + owner params + immutable allowlist). */
export function parsePropAmmCtx(b: Buffer): PropAmmCtx {
  expect(b, MAGIC.MRET, PROP_CTX_SIZE, "PropAmmCtx");
  const O = PropOff;
  const allowedCount = u8(b, O.allowedCount);
  if (allowedCount < 1 || allowedCount > MAX_LEGS) throw new Error(`PropAmmCtx: bad allowedCount ${allowedCount}`);
  return {
    status: u32(b, O.status), seq: u64(b, O.seq),
    quotes: Array.from({ length: MAX_LEGS }, (_, i) => ({
      execPrice: u64(b, O.quotesBase + i * O.quoteStride), fillQty: u64(b, O.quotesBase + i * O.quoteStride + 8) })),
    owner: pk(b, O.owner), halfSpreadBps: u64(b, O.halfSpreadBps), impactBps: u64(b, O.impactBps),
    maxFillQty: u64(b, O.maxFillQty), paused: u8(b, O.paused) !== 0,
    allowedCount, allowedMarkets: Array.from({ length: allowedCount }, (_, i) => u64(b, O.allowedMarkets + i * 8)),
  };
}

/** Thrown by `propAmmQuote` where the on-chain quote would fail; `code` is the program's custom error number. */
export class PropAmmQuoteError extends Error {
  constructor(public readonly code: number, message: string) { super(message); this.name = "PropAmmQuoteError"; }
}
export interface PropAmmQuoteLeg {
  mode: number; takerIsLong: boolean; marketId: bigint; maxQty: bigint;
  /** Market.markPrice and Market.maxMoveBps as they will be when the trade lands. */
  markPrice: bigint; maxMoveBps: bigint;
  /** Market is inside its 150-slot ramp cooldown (lastRampSlot != 0 && slot - lastRampSlot <= 150). */
  isRamping?: boolean;
}
export interface PropAmmQuote { isBuy: boolean; execPrice: bigint; fillQty: bigint; effBps: bigint; hedged: boolean }
const U64_MAX_Q = (1n << 64n) - 1n;
/**
 * Pure off-chain replica of PropAmmQuote (Matcher.lean:246-337) for a whole basket: what `tradeWithMatcher` will
 * fill at for these legs given the ctx params and each market's mark/maxMoveBps.
 *   fillQty   = min(maxQty, maxFillQty)                                   (CLAMP, never a reject)
 *   effBps    = min(halfSpread' + floor(fillQty * impactBps / 1e6), maxMoveBps)
 *   delta     = floor(mark * effBps / 10000)
 *   execPrice = buy ? mark + delta : max(mark - delta, 1)                  (buy = ask >= mark, sell = bid <= mark)
 *   halfSpread' = halfSpreadBps >> 1 when the basket has k >= 2 legs with BOTH a buy and a sell ("hedged").
 * Throws PropAmmQuoteError(200) if paused / a leg is ramping, (201) if a leg's market is not allowlisted,
 * (103) on a bad mode / zero qty / zero mark — the same codes the transaction would fail with.
 */
export function propAmmQuote(
  ctx: Pick<PropAmmCtx, "halfSpreadBps" | "impactBps" | "maxFillQty" | "paused" | "allowedMarkets">, legs: PropAmmQuoteLeg[],
): PropAmmQuote[] {
  if (legs.length < 1 || legs.length > MAX_LEGS) throw new RangeError(`propAmmQuote: needs 1..${MAX_LEGS} legs, got ${legs.length}`);
  if (ctx.paused) throw new PropAmmQuoteError(200, "PropAMM is paused");
  const buy = (l: PropAmmQuoteLeg) => (l.mode !== TRADE_MODE.CLOSE && l.takerIsLong) || (l.mode === TRADE_MODE.CLOSE && !l.takerIsLong);
  const hedged = legs.length >= 2 && legs.some(buy) && legs.some((l) => !buy(l));
  const effHalf = hedged ? ctx.halfSpreadBps >> 1n : ctx.halfSpreadBps;
  const fit = (v: bigint, what: string) => { if (v > U64_MAX_Q) throw new RangeError(`propAmmQuote: ${what} overflows u64 (the on-chain quote would fail)`); return v; };
  return legs.map((l, i) => {
    if (!(l.mode === TRADE_MODE.OPEN || l.mode === TRADE_MODE.CLOSE || l.mode === TRADE_MODE.NETTED) || l.maxQty <= 0n || l.markPrice <= 0n)
      throw new PropAmmQuoteError(103, `leg ${i}: invalid mode/qty/mark`);
    if (!ctx.allowedMarkets.includes(l.marketId)) throw new PropAmmQuoteError(201, `leg ${i}: market id ${l.marketId} is not in the PropAMM allowlist`);
    if (l.isRamping) throw new PropAmmQuoteError(200, `leg ${i}: market ${l.marketId} is in its ramp cooldown (PropAMM does not quote)`);
    const fillQty = l.maxQty < ctx.maxFillQty ? l.maxQty : ctx.maxFillQty;
    const raw = fit(effHalf + fit((fillQty * ctx.impactBps) / POS_SCALE, "impact"), "spread");
    const effBps = raw > l.maxMoveBps ? l.maxMoveBps : raw;
    const delta = fit((l.markPrice * effBps) / BPS_DEN, "delta");
    const isBuy = buy(l);
    const execPrice = isBuy ? fit(l.markPrice + delta, "ask") : (l.markPrice > delta ? l.markPrice - delta : 1n);
    return { isBuy, execPrice, fillQty, effBps, hedged };
  });
}

// ---------------------------------------------------------------- OracleAmm ctx (b8208ca 1,744 B; 3faf5b3 1,584 B)
export interface OracleAmmSlot {
  marketId: bigint; feedType: number; pinFeedId: boolean;
  /** IMMUTABLE correlation group (0 = independent) */
  corrGroup: number;
  maxInvQty: bigint; maxFillQty: bigint;
  /** slots (Custom/Chainlink/Switchboard) or seconds (Pyth) */
  maxFeedAge: bigint; maxConfBps: bigint; feedAccount: PublicKey; feedOwner: PublicKey; feedId: Buffer;
  /** adaptive state, rewritten by every quote when ewmaDecaySlots > 0 */
  lastFeedPrice: bigint; lastQuoteSlot: bigint; volEwmaBps: bigint;
  /** biased by ORACLE_AMM_FLOW_ZERO (1e6 = neutral, above = takers have been buying) */
  flowEwmaBiased: bigint;
  /** b8208ca: the market's tradeFeeBps copied at init (IMMUTABLE) and added on top of every inventory-increasing quote (0 on a 3faf5b3 ctx). */
  tradeFeeBps: bigint;
  /** b8208ca: the LP's (rawBasis, side) on this market as of the last state-writing quote — the toxic-flow EWMA only moves by
   *  the authenticated change of the real LP inventory (0 / FLAT on a 3faf5b3 ctx). */
  lastAmmInv: bigint; lastAmmSide: number;
}
export interface OracleAmmCtx {
  /** "b8208ca" = 1,744 B ctx (fee-on-top, authenticated flow, pinned percolator program); "3faf5b3" = 1,584 B ctx */
  layout: "b8208ca" | "3faf5b3" | "1ec11db";
  /** core ABI the ctx's matcher belongs to ("v2" for the 1,712 B 1ec11db ctx, "r4" otherwise) */
  abi: LeanAbi;
  /** b8208ca: the percolator program the LP portfolio must be owned by (null on a 3faf5b3 ctx) */
  percolatorProgram: PublicKey | null;
  /** v2 @ 1ec11db ONLY (the key is ABSENT on the other layouts): the Dex the ctx is pinned to (@112, copied from market 0
   *  by InitOracleAmm). The LP portfolio and every allowed market must be on it (127 dexMismatch). */
  dex?: PublicKey;
  /** v2 ctx ONLY (the key is ABSENT on the other layouts): the LP portfolio pinned at @80 by an 08abab6 InitOracleAmm
   *  (account 1), null on a ctx created by an earlier matcher (zero bytes). The 08abab6 matcher quotes for this
   *  portfolio only (605) — and not at all on a ctx with null here. */
  lpPfl?: PublicKey | null;
  status: number; seq: bigint;
  /** quote slot 0 as last written (the OracleAmm only ever quotes one leg) */
  lastQuote: PropAmmQuoteSlot;
  /** null = owner burned (BurnAmmOwner): every parameter is frozen forever */
  owner: PublicKey | null;
  baseSpreadBps: bigint; reduceSpreadBps: bigint; maxSkewBps: bigint; impactBps: bigint; confMultBps: bigint; maxUtilBps: bigint;
  crossBetaBps: bigint; toxicFlowMaxBps: bigint; basisSurchargeBps: bigint; quadImpactBps: bigint; volMultBps: bigint; ewmaDecaySlots: bigint;
  paused: boolean;
  /** IMMUTABLE allowlist (same bytes as the PropAMM allowlist) + per-market feed/cap slots, index-aligned. */
  allowedCount: number; allowedMarkets: bigint[]; slots: OracleAmmSlot[];
}
/** Parse an OracleAmm ctx of either layout (1,744 B b8208ca or 1,584 B 3faf5b3; told apart by the account size). */
export function parseOracleAmmCtx(b: Buffer): OracleAmmCtx {
  // three layouts: 1,744 B (b8208ca, r4 ABI), 1,712 B (1ec11db, v2 ABI: no owner field) and the retired 1,584 B (3faf5b3)
  const abi = abiOfSize("oracleAmmCtx", b.length);
  const v2 = abi !== null;   // "b8208ca features" (fee-on-top, authenticated flow, pinned percolator program) — also on 1ec11db
  if (!v2 && b.length !== ORACLE_AMM_CTX_SIZE_V1) throw new Error(`OracleAmmCtx: bad size (${b.length} is neither ${ORACLE_AMM_CTX_SIZE} nor ${LEAN_ABI.v2.sizes.oracleAmmCtx} nor ${ORACLE_AMM_CTX_SIZE_V1})`);
  expect(b, MAGIC.MRET, b.length, "OracleAmmCtx");
  const O: import("./abi.js").OracleAmmLayout = abi ? LEAN_ABI[abi].amm : { ...AmmOff, ...AmmOffV1 }, S = AmmSlotOff;
  const u16 = (o: number) => BigInt(b.readUInt16LE(o));
  const allowedCount = u8(b, O.allowedCount);
  if (allowedCount < 1 || allowedCount > MAX_LEGS) throw new Error(`OracleAmmCtx: bad allowedCount ${allowedCount}`);
  const allowedMarkets = Array.from({ length: allowedCount }, (_, i) => u64(b, O.allowedMarkets + i * 8));
  return {
    layout: abi === "v2" ? "1ec11db" : v2 ? "b8208ca" : "3faf5b3", abi: abi ?? "r4", percolatorProgram: v2 ? pk(b, O.percolatorProg) : null,
    ...(O.dex !== undefined ? { dex: pk(b, O.dex) } : {}),
    ...(O.lpPfl !== undefined ? { lpPfl: isZeroKey(b, O.lpPfl) ? null : pk(b, O.lpPfl) } : {}),
    status: u32(b, O.status), seq: u64(b, O.seq),
    lastQuote: { execPrice: u64(b, O.quotesBase), fillQty: u64(b, O.quotesBase + 8) },
    owner: O.owner === undefined || isZeroKey(b, O.owner) ? null : pk(b, O.owner),
    baseSpreadBps: u64(b, O.baseSpreadBps), reduceSpreadBps: u64(b, O.reduceSpreadBps), maxSkewBps: u64(b, O.maxSkewBps),
    impactBps: u64(b, O.impactBps), confMultBps: u64(b, O.confMultBps), maxUtilBps: u64(b, O.maxUtilBps),
    crossBetaBps: u16(O.crossBetaBps), toxicFlowMaxBps: u16(O.toxicFlowMaxBps), basisSurchargeBps: u16(O.basisSurchargeBps),
    quadImpactBps: u16(O.quadImpactBps), volMultBps: u16(O.volMultBps), ewmaDecaySlots: u16(O.ewmaDecaySlots),
    paused: u8(b, O.paused) !== 0, allowedCount, allowedMarkets,
    slots: allowedMarkets.map((marketId, i) => {
      const s = O.slotsBase + i * O.slotStride;
      return {
        marketId, feedType: u8(b, s + S.feedType), pinFeedId: (u8(b, s + S.flags) & 1) !== 0, corrGroup: u8(b, s + S.corrGroup),
        maxInvQty: u64(b, s + S.maxInvQty), maxFillQty: u64(b, s + S.maxFillQty), maxFeedAge: u64(b, s + S.maxFeedAge),
        maxConfBps: u64(b, s + S.maxConfBps), feedAccount: pk(b, s + S.feedAccount), feedOwner: pk(b, s + S.feedOwner),
        feedId: Buffer.from(b.subarray(s + S.feedId, s + S.feedId + 32)),
        lastFeedPrice: u64(b, s + S.lastFeedPrice), lastQuoteSlot: u64(b, s + S.lastQuoteSlot),
        volEwmaBps: BigInt(u32(b, s + S.volEwmaBps)), flowEwmaBiased: BigInt(u32(b, s + S.flowEwmaBiased)),
        tradeFeeBps: v2 ? BigInt(b.readUInt16LE(s + S.tradeFeeBps)) : 0n,
        lastAmmInv: v2 ? u64(b, s + S.lastAmmInv) : 0n, lastAmmSide: v2 ? u8(b, s + S.lastAmmSide) : SIDE.FLAT,
      };
    }),
  };
}
/** The ctx's slot for `marketId` (its `feedAccount` is the account a taker must pass right after the market), or undefined. */
export const oracleAmmSlotFor = (ctx: Pick<OracleAmmCtx, "slots">, marketId: bigint) => ctx.slots.find((s) => s.marketId === marketId);

/** Thrown where the on-chain OracleAmm quote / feed read would fail; `code` is the program's custom error number. */
export class OracleAmmQuoteError extends Error {
  constructor(public readonly code: number, message: string) { super(message); this.name = "OracleAmmQuoteError"; }
}
export interface OracleFeedReading { price: bigint; conf: bigint }
/**
 * Off-chain replica of the on-chain feed reader (OracleAdapter.lean `parseOracleFeed`) for the three formats the
 * client decodes: Custom FEED (0), Pyth PriceUpdateV2 (1), Chainlink OCR2 Transmissions (2). Returns (priceE6, confE6)
 * or throws OracleAmmQuoteError with the on-chain code (300 stale, 304 bad format, 305 bad feed id, 100 bad magic,
 * 103 price out of range). `clock.slot` / `clock.unixTs` = the cluster clock the trade will land at.
 * Account key/owner pinning (302 / IllegalOwner) is checked by the caller against the ctx slot.
 */
export function readOracleFeed(
  feedType: number, data: Buffer, maxFeedAge: bigint, clock: { slot: bigint; unixTs?: bigint }, pin?: { feedId: Buffer },
): OracleFeedReading {
  const bad = (m: string) => new OracleAmmQuoteError(304, `feed: ${m}`);
  const range = (p: bigint) => { if (p <= 0n || p > MAX_PRICE) throw new OracleAmmQuoteError(103, `feed: price ${p} out of range`); return p; };
  if (feedType === FEED_TYPE.CUSTOM) {
    if (data.length < FEED_SIZE) throw bad("account too small");
    if (u32(data, FeedOff.magic) !== MAGIC.FEED) throw new OracleAmmQuoteError(100, "feed: bad magic");
    const pub = u64(data, FeedOff.publishSlot);
    if (!(clock.slot >= pub && clock.slot - pub <= maxFeedAge)) throw new OracleAmmQuoteError(300, `feed stale: publishSlot ${pub}, slot ${clock.slot}, maxAge ${maxFeedAge}`);
    return { price: range(u64(data, FeedOff.price)), conf: u64(data, FeedOff.conf) };
  }
  if (feedType === FEED_TYPE.PYTH_V2) {
    if (data.length < PythOff.minSize) throw bad("account too small");
    if (u64(data, 0) !== 0xcdf47e9d6323f122n || u8(data, PythOff.verLevel) !== 1) throw bad("not a fully verified PriceUpdateV2");
    if (pin && !data.subarray(PythOff.feedId, PythOff.feedId + 32).equals(pin.feedId)) throw new OracleAmmQuoteError(305, "feed: feed id mismatch");
    const raw = data.readBigInt64LE(PythOff.price), conf = u64(data, PythOff.conf), expo = data.readInt32LE(PythOff.expo);
    const pubT = data.readBigInt64LE(PythOff.publishTime), posted = u64(data, PythOff.postedSlot);
    if (raw <= 0n) throw bad("non-positive price");
    if (clock.unixTs === undefined) throw new Error("readOracleFeed: clock.unixTs is required for a Pyth feed");
    const ts = clock.unixTs;
    const fresh = pubT >= 0n && ((ts >= pubT && ts - pubT <= maxFeedAge) || (pubT > ts && pubT - ts <= 30n)) && posted <= clock.slot;
    if (!fresh) throw new OracleAmmQuoteError(300, `feed stale: publishTime ${pubT}, now ${ts}, maxAge ${maxFeedAge}s`);
    const scale = (v: bigint) => {
      if (expo < 0) { const n = -expo; if (n > 18) throw bad("exponent"); return n >= 6 ? v / 10n ** BigInt(n - 6) : v * 10n ** BigInt(6 - n); }
      if (expo > 6) throw bad("exponent");
      return v * 10n ** BigInt(expo + 6);
    };
    return { price: range(scale(raw)), conf: scale(conf) };
  }
  if (feedType === FEED_TYPE.CHAINLINK) {
    const C = ChainlinkOff;
    if (data.length < C.headerTotal + C.entrySize) throw bad("account too small");
    if (u8(data, C.version) !== 2) throw bad("not a v2 Transmissions account");
    const dec = u8(data, C.decimals), round = u32(data, C.latestRoundId), len = u32(data, C.liveLength), cur = u32(data, C.liveCursor);
    if (round === 0 || len === 0) throw bad("no rounds");
    const o = C.headerTotal + ((cur + len - 1) % len) * C.entrySize;
    if (data.length < o + C.entrySize) throw bad("account too small");
    const slot = u64(data, o), ans = u64(data, o + 16) | (u64(data, o + 24) << 64n);
    if (u64(data, o + 24) >> 63n !== 0n || ans === 0n) throw bad("non-positive answer");
    if (!(clock.slot >= slot && clock.slot - slot <= maxFeedAge)) throw new OracleAmmQuoteError(300, `feed stale: round slot ${slot}, slot ${clock.slot}, maxAge ${maxFeedAge}`);
    if (dec > 18) throw bad("decimals");
    return { price: range(dec >= 6 ? ans / 10n ** BigInt(dec - 6) : ans * 10n ** BigInt(6 - dec)), conf: 0n };
  }
  throw new Error(`readOracleFeed: feedType ${feedType} is not decoded by the client (simulate oracleAmmQuoteIx instead)`);
}

export interface OracleAmmQuoteInput {
  mode: number; takerIsLong: boolean; marketId: bigint; maxQty: bigint;
  /** Market.markPrice as it will be when the trade lands, and the band value the core hands the matcher for this
   *  market: Market.maxMoveBps on r4, matcherBandBps("v2", market) (= the opening cap) on v2 @ dcf6996. */
  markPrice: bigint; maxMoveBps: bigint;
  /** r4: market is inside its ramp cooldown (lastRampSlot != 0 && slot - lastRampSlot <= 150) — or has an ADL haircut on
   *  either side (the r4 core folds both into isRamping = 1). IGNORED for a v2 @ a603814 ctx (no ramp cooldown there). */
  isRamping?: boolean;
  /** v2 @ a603814: the market has an ADL haircut on either side (adlLong or adlShort < ADL_ONE). The core then passes
   *  isRamping = 2: a REDUCING fill in mode 4 (netted) is refused (600) — only a mode-1 close may reduce the AMM.
   *  INCREASING fills are NOT refused under ADL any more (1ec11db..d5d3ee7 sent 3 and refused them). Ignored on r4. */
  adlActive?: boolean;
  /** the matcher is c1edaff or later (V2_REV_CAPS.ammAdlNoSkew): with `adlActive` a REDUCING fill gets no
   *  inventory-skew rebate (skew 0). Absent = the 08abab6 .. 55c7815 rule (the rebate also under ADL). */
  adlNoSkew?: boolean;
  /** v2 @ 1ec11db: the LP portfolio's Dex (Portfolio.dex). When given and different from ctx.dex the quote fails 127. */
  lpDex?: PublicKey;
  /** v2 @ 08abab6: the address of the LP portfolio the quote is made for. When given: a ctx with a pinned lpPfl quotes
   *  only for that address (605); with `rev: "08abab6"` a ctx WITHOUT a pin (created before 08abab6) fails 605 too. */
  lpPortfolio?: PublicKey;
  /** Live feed reading for this market's pinned feed (see readOracleFeed). */
  feed: OracleFeedReading;
  /** Slot the trade lands in. Only matters when ctx.ewmaDecaySlots > 0 (the vol / toxic-flow EWMAs decay per slot);
   *  omitted = the slot of the previous quote (no decay), which gives the WIDEST possible adaptive surcharge. */
  slot?: bigint;
  /** Matcher code revision for a "b8208ca"-layout ctx (the ctx does not say which program runs it): "b8208ca" = 3/4-blend
   *  vol, "b8cca72" = Hawkes time-decay vol + writes only on a real change, "e3e534d" = b8cca72 with CEILING decay and
   *  the LP-leg freshness rule (606), "217e27a" = e3e534d whose INCREASING quotes fail closed (604) instead of being
   *  clamped to the mark's maxMove band. Default: getOracleAmmRev(). */
  rev?: OracleAmmRev;
  /** e3e534d only: was the LP's leg on this market refreshed (RefreshLeg / a fill) in the landing slot? The program rejects
   *  with 606 stalePortfolio when the LP holds inventory on the market, the leg was NOT refreshed in this slot and the
   *  quote is not "calm" (calm = mark == feed == the last feed price the ctx stored). Default true: every trade built by
   *  withLegRefresh / oracleAmmTradeFresh carries the RefreshLeg. Pass false to model a bare direct OracleAmmQuote. */
  lpLegFresh?: boolean;
}
const ORACLE_AMM_REVS: readonly OracleAmmRev[] = ["b8208ca", "b8cca72", "e3e534d", "217e27a", "1ec11db", "08abab6"];
/** The revision deployed on the live round-4 mainnet matcher (D9P5Aej…): the default when nothing else is said. */
export const ORACLE_AMM_REV_LATEST: OracleAmmRev = "217e27a";
let oracleAmmRev: OracleAmmRev = (() => {
  const env = (globalThis as any).process?.env?.LEAN_ORACLE_AMM_REV as string | undefined;
  if (env === undefined || env === "") return ORACLE_AMM_REV_LATEST;
  if ((ORACLE_AMM_REVS as readonly string[]).includes(env)) return env as OracleAmmRev;
  throw new RangeError(`LEAN_ORACLE_AMM_REV=${env} is not a known OracleAmm revision (${ORACLE_AMM_REVS.join(", ")})`);
})();
/** Revision the predictor assumes when `q.rev` is omitted (initial value: env LEAN_ORACLE_AMM_REV, any known revision,
 *  else ORACLE_AMM_REV_LATEST = "217e27a", the live mainnet matcher).
 *  Scripts that talk to a deployed matcher should detect it from the program's code hash (ORACLE_AMM_CODE) and set it. */
export const getOracleAmmRev = (): OracleAmmRev => oracleAmmRev;
export function setOracleAmmRev(rev: OracleAmmRev): void {
  if (!(ORACLE_AMM_REVS as readonly string[]).includes(rev)) throw new RangeError(`setOracleAmmRev: unknown revision ${String(rev)}`);
  oracleAmmRev = rev;
}
/** e3e534d rules (ceiling decay, 606 LP-leg freshness, ownerless frozen ctx) apply: e3e534d and every later revision. */
export const oracleAmmRevIsE3 = (rev: OracleAmmRev | null | undefined): boolean => rev === "e3e534d" || rev === "217e27a" || rev === "1ec11db" || rev === "08abab6";
export interface OracleAmmQuote {
  isBuy: boolean;
  /** true = the fill reduces the AMM's inventory (always-on, tighter spread, capped at the inventory so it never flips) */
  isReducing: boolean;
  execPrice: bigint; fillQty: bigint;
  /** worst-of-two reference incl. confidence pad: max(mark, feed) + pad for a taker buy, min(mark, feed) - pad for a sell */
  refPrice: bigint;
  skewBps: bigint;
  /** total edge in bps of refPrice applied to an inventory-increasing fill (0 for reducing fills), and its parts */
  edgeBps: bigint;
  parts: { base: bigint; skew: bigint; impact: bigint; quad: bigint; vol: bigint; toxic: bigint; basis: bigint; fee: bigint };
  /** adaptive state this quote will write into the market slot (unchanged when ewmaDecaySlots == 0, or — b8208ca — when
   *  nothing happened since the last write: same slot and the LP inventory unchanged) */
  next: { lastFeedPrice: bigint; lastQuoteSlot: bigint; volEwmaBps: bigint; flowEwmaBiased: bigint; lastAmmInv: bigint; lastAmmSide: number };
}
const mulDiv = (a: bigint, b: bigint, c: bigint) => (a * b) / c;
const mulDivCeil = (a: bigint, b: bigint, c: bigint) => (a * b + c - 1n) / c;
/**
 * LAYOUT DIFFERENCES handled here (ctx.layout):
 *   b8208ca: + `fee` = the slot's tradeFeeBps is added to every inventory-INCREASING edge (fee-on-top; reducing fills unchanged);
 *            the toxic-flow EWMA no longer moves by the quote's own (possibly fake) size — at each quote it first applies the
 *            AUTHENTICATED change of the LP's real inventory since the last state write (|Δinv| / maxInv, direction of the
 *            taker flow that caused it), so a direct OracleAmmQuote call without a fill cannot move it; state is only
 *            written when the slot advanced, the inventory changed, or the slot was never written.
 *   3faf5b3: flow += this quote's fill / maxInv after pricing (spoofable by direct calls), no fee term.
 * Pure off-chain replica of OracleAmmQuote (b8208ca OracleAmmMatcher.lean:780-1020; 3faf5b3 :714-981): what a single-leg
 * `tradeWithMatcher` against an OracleAmm-bound LP fills at, given the ctx (params + adaptive state), the LP portfolio
 * (live inventory, equity, per-leg lockedMm), the market's mark/maxMoveBps, the live feed reading and the landing slot.
 *   taker buys : ref = max(mark, feed) + confPad      taker sells: ref = max(min(mark, feed) - confPad, 1)
 *   skew       = min(maxSkew, floor(|inv| * maxSkew / maxInv))
 *   REDUCING (taker trades against the AMM's inventory; fill capped at |inv|; unaffected by pause / ramp / EV+ pads):
 *     buy : ref -/+ floor(ref * |skew - reduceSpread| / 1e4)  (rebate when skew >= reduceSpread), must be <= mark*(1+maxMove) (604), floored at mark*(1-maxMove)
 *     sell: mirror image, must be >= mark*(1-maxMove) (604), capped at mark*(1+maxMove)
 *   INCREASING (600 if paused/ramping, 602 if |inv| + fill > maxInv, 603 if ceil(postInv * max(mark, feed) / 1e6) >
 *     floor(floor(equity * maxUtil / 1e4) / nMarkets)):
 *     edge = base' + skew + floor(postInv * impact / maxInv) + quad + volPad + toxicPad + basisPad, where
 *       base'    = baseSpread -/+ crossBps (other legs of the same corrGroup: hedging fill gets the discount, amplifying pays),
 *                  crossBps = min(crossBeta, floor(|netGroupLockedMm| * crossBeta / max(equity / 20, 1)))
 *       quad     = floor(floor(u * u / 1e4) * quadImpact / 1e4), u = min(1e4, floor(postInv * 1e4 / maxInv))
 *       volPad   = floor(vol * volMult / 1e4) capped at toxicFlowMax (when that is > 0); vol = decayed EWMA blended with the
 *                  feed move since the previous quote
 *       toxicPad = min(toxicFlowMax, floor(flowOnTheHitSide * toxicFlowMax / 1e6))
 *       basisPad = min(1e4, floor(floor(|mark - feed| * 1e4 / feed) * basisSurcharge / 1e4))
 *     up to e3e534d: ask = min(ref + floor(ref * edge / 1e4), markHi) (604 if ref > markHi), bid = max(ref - floor(ref * edge / 1e4), markLo) (604 if ref < markLo).
 *     217e27a (FAIL CLOSED, upstream issue #14): ask = ref + floor(ref * edge / 1e4), 604 if ask > markHi; bid = ref - floor(ref * edge / 1e4),
 *       604 if min(mark, feed) <= confPad, if ref <= floor(ref * edge / 1e4) or if bid < markLo. No clamp: the fill either carries the full
 *       edge + fee-on-top or does not happen. REDUCING quotes are unchanged (still clamped on the far side, 604 on the near side).
 * Throws OracleAmmQuoteError with the on-chain code (103, 600..605, 301 wide confidence).
 */
export function oracleAmmQuote(
  ctx: OracleAmmCtx, lp: Pick<Portfolio, "capital" | "totalLockedMm" | "legs"> & { matcherCtx?: PublicKey }, q: OracleAmmQuoteInput,
): OracleAmmQuote {
  if (!(q.mode === TRADE_MODE.OPEN || q.mode === TRADE_MODE.CLOSE || q.mode === TRADE_MODE.NETTED) || q.maxQty <= 0n || q.markPrice <= 0n)
    throw new OracleAmmQuoteError(103, "invalid mode/qty/mark");
  const mSlot = ctx.slots.findIndex((s) => s.marketId === q.marketId);
  if (mSlot < 0) throw new OracleAmmQuoteError(601, `market id ${q.marketId} is not in the OracleAmm allowlist`);
  const slot = ctx.slots[mSlot];
  const n = BigInt(ctx.allowedCount);
  const legFor = (id: bigint) => lp.legs.find((l) => l.marketId === id);   // first ACTIVE leg slot on that market
  const leg = legFor(q.marketId);
  const ammSide = leg ? leg.side : SIDE.FLAT, ammInv = leg ? leg.rawBasis : 0n;
  const equity = lp.capital + lp.totalLockedMm;
  const { price: feedP, conf: feedC } = q.feed;
  if (feedC > mulDiv(feedP, slot.maxConfBps, BPS_DEN)) throw new OracleAmmQuoteError(301, "feed confidence too wide");
  const isBuy = (q.mode !== TRADE_MODE.CLOSE && q.takerIsLong) || (q.mode === TRADE_MODE.CLOSE && !q.takerIsLong);
  const isReducing = (isBuy && ammSide === SIDE.LONG && ammInv > 0n) || (!isBuy && ammSide === SIDE.SHORT && ammInv > 0n);
  const confPad = feedC > 0n && ctx.confMultBps > 0n ? mulDivCeil(feedC, ctx.confMultBps, BPS_DEN) : 0n;
  const moveDelta = mulDiv(q.markPrice, q.maxMoveBps, BPS_DEN);
  const markHi = q.markPrice + moveDelta, markLo = q.markPrice > moveDelta ? q.markPrice - moveDelta : 1n;
  const hi = q.markPrice > feedP ? q.markPrice : feedP, lo = q.markPrice < feedP ? q.markPrice : feedP;
  const refBuy = hi + confPad, refSell = lo > confPad ? lo - confPad : 1n;
  const min = (x: bigint, y: bigint) => (x < y ? x : y);

  // ---- adaptive EWMAs, decayed to the landing slot
  const FZ = ORACLE_AMM_FLOW_ZERO, decay = ctx.ewmaDecaySlots;
  const curSlot = q.slot ?? slot.lastQuoteSlot;
  const prevFlow = slot.flowEwmaBiased === 0n && slot.lastQuoteSlot === 0n ? FZ : slot.flowEwmaBiased;
  const dt = curSlot > slot.lastQuoteSlot ? curSlot - slot.lastQuoteSlot : 0n;
  const v2 = ctx.layout === "b8208ca" || ctx.layout === "1ec11db";
  // a 1,712 B ctx can only be run by the 1ec11db matcher: the revision comes from the ctx itself there (a dual-ABI
  // process must not depend on the module-global default, which describes the r4 deployment)
  const revNow: OracleAmmRev = ctx.layout === "1ec11db" ? "1ec11db" : q.rev ?? oracleAmmRev;
  const hawkes = v2 && (revNow === "b8cca72" || oracleAmmRevIsE3(revNow));
  // e3e534d: decays round UP (mulDiv64Ceil) so 1-slot sampling can never strip the state by rounding — which also means
  // a value v does not decay at all across a gap dt while v * dt < ewmaDecaySlots (see ORACLE_AMM_CODE notes)
  const e3 = v2 && oracleAmmRevIsE3(revNow);
  // 217e27a (upstream issue #14): an INCREASING quote that falls outside the mark's maxMove band is REJECTED (604)
  // instead of being clamped onto the band edge (the clamp stripped the edge + fee-on-top from the LP's price)
  const failClosed = v2 && (revNow === "217e27a" || revNow === "1ec11db");
  // 1ec11db: ctx pinned to one Dex; state persisted only on an authenticated fill; reducing fills are mode 1, or mode 4
  // without an ADL haircut (OracleAmmMatcher.lean:910, :1053, :1104)
  const r1ec = v2 && revNow === "1ec11db";
  // dcf6996 (the only matcher a 1,712 B ctx runs with): a mode-1 fill — the taker's reduce-only close — has NO band:
  // no 604 and no clamp onto mark +- band, whether the AMM reduces or absorbs (OracleAmmMatcher.lean:926-947, :1041-1055)
  const unbanded = r1ec && q.mode === TRADE_MODE.CLOSE;
  // a603814: the v2 core sends isRamping = 2 (ADL) or 0 and the matcher gates INCREASING fills on `paused` alone
  // (OracleAmmMatcher.lean:945); r4 keeps its ramp / ADL refusal
  const rampOrAdl = r1ec ? false : !!q.isRamping;
  if (r1ec && ctx.dex && q.lpDex && !ctx.dex.equals(q.lpDex)) throw new OracleAmmQuoteError(127, "LP portfolio is on another Dex than the ctx (dexMismatch)");
  // 08abab6 (#30; OracleAmmMatcher.lean:1127): the quote is for the ctx's pinned LP portfolio only. The quoting itself
  // is the "1ec11db" arithmetic; q.rev / the module default "08abab6" only says that an UNPINNED ctx is dead.
  if (r1ec && ctx.lpPfl && q.lpPortfolio && !ctx.lpPfl.equals(q.lpPortfolio)) throw new OracleAmmQuoteError(605, "the ctx is pinned to another LP portfolio (badPortfolio)");
  if (r1ec && ctx.lpPfl === null && (q.rev ?? oracleAmmRev) === "08abab6") throw new OracleAmmQuoteError(605, "the ctx has no pinned LP portfolio (created before 08abab6): the 08abab6 matcher gives it no quote");
  const dec = e3 ? mulDivCeil : mulDiv;
  // e3e534d: LP-leg freshness (606), checked before any state is touched
  if (e3 && leg && ammSide !== SIDE.FLAT && q.lpLegFresh === false
    && !(slot.lastFeedPrice > 0n && q.markPrice === slot.lastFeedPrice && feedP === slot.lastFeedPrice))
    throw new OracleAmmQuoteError(606, "LP leg not refreshed in this slot and mark/feed moved (prepend RefreshLeg for the LP's leg)");
  // b8208ca: authenticated flow = the change of the LP's REAL inventory since the last state write
  let authMag = 0n, authIsBuy = false;
  if (v2) {
    const pS = slot.lastAmmSide, pI = slot.lastAmmInv, cS = ammSide, cI = ammInv;
    if (!(pS === cS && pI === cI)) {
      if (pS === SIDE.LONG && cS === SIDE.LONG) { authMag = cI < pI ? pI - cI : cI - pI; authIsBuy = cI < pI; }
      else if (pS === SIDE.SHORT && cS === SIDE.SHORT) { authMag = cI > pI ? cI - pI : pI - cI; authIsBuy = cI > pI; }
      else if (cS === SIDE.SHORT) { authMag = pS === SIDE.LONG ? pI + cI : cI; authIsBuy = true; }
      else if (cS === SIDE.LONG) { authMag = pS === SIDE.SHORT ? pI + cI : cI; authIsBuy = false; }
      else { authMag = pS === SIDE.LONG || pS === SIDE.SHORT ? pI : 0n; authIsBuy = pS === SIDE.LONG; }
    }
  }
  let curVol = 0n, curFlow = FZ;
  if (decay > 0n) {
    const decVol = dt >= decay ? 0n : dec(slot.volEwmaBps, decay - dt, decay);
    let inst = 0n;
    if (slot.lastFeedPrice > 0n) inst = min(mulDiv(feedP > slot.lastFeedPrice ? feedP - slot.lastFeedPrice : slot.lastFeedPrice - feedP, BPS_DEN, slot.lastFeedPrice), BPS_DEN);
    if (hawkes) curVol = min(decVol + inst, BPS_DEN);          // b8cca72: jumps accumulate, only wall-clock time decays them
    else { const blend = (decVol * 3n + inst) >> 2n; curVol = min(inst > blend ? inst : blend, BPS_DEN); }
    if (dt >= decay) curFlow = FZ;
    else if (prevFlow >= FZ) curFlow = FZ + dec(prevFlow - FZ, decay - dt, decay);
    else curFlow = FZ - dec(FZ - prevFlow, decay - dt, decay);
    if (v2 && authMag > 0n) {
      const step = mulDiv(authMag, FZ, slot.maxInvQty);
      curFlow = authIsBuy ? (curFlow + step <= ORACLE_AMM_FLOW_MAX ? curFlow + step : ORACLE_AMM_FLOW_MAX) : (curFlow >= step ? curFlow - step : 0n);
    }
  }

  const rawSkew = mulDiv(ammInv, ctx.maxSkewBps, slot.maxInvQty);
  const skewAll = min(rawSkew, ctx.maxSkewBps), skewBps = skewAll;
  const up = (ref: bigint, bps: bigint) => ref + mulDiv(ref, bps, BPS_DEN);
  const down = (ref: bigint, bps: bigint) => { const d = mulDiv(ref, bps, BPS_DEN); return ref > d ? ref - d : 1n; };
  const rawFill = min(q.maxQty, slot.maxFillQty);
  const fillQty = isReducing && rawFill > ammInv ? ammInv : rawFill;
  let execPrice: bigint, edgeBps = 0n;
  const parts = { base: 0n, skew: 0n, impact: 0n, quad: 0n, vol: 0n, toxic: 0n, basis: 0n, fee: 0n };
  const refPrice = isBuy ? refBuy : refSell;
  if (isReducing) {
    if (r1ec && !(q.mode === TRADE_MODE.CLOSE || (q.mode === TRADE_MODE.NETTED && !q.adlActive)))
      throw new OracleAmmQuoteError(600, q.mode === TRADE_MODE.NETTED ? "reducing fill in mode 4 while an ADL haircut is active (1ec11db: close with mode 1)" : "reducing fill must be mode 1 or 4 (1ec11db)");
    if (fillQty <= 0n) throw new OracleAmmQuoteError(103, "empty reducing fill");
    const red = ctx.reduceSpreadBps;
    const skewBps = q.adlNoSkew && q.adlActive ? 0n : skewAll;   // c1edaff C-3: no raw-inflated rebate under ADL
    if (isBuy) {
      const raw = skewBps >= red ? down(refBuy, skewBps - red) : up(refBuy, red - skewBps);
      if (unbanded) execPrice = raw;
      else {
        if (raw > markHi) throw new OracleAmmQuoteError(604, "reducing ask is above the mark's band (mark is stale vs the feed)");
        execPrice = raw < markLo ? markLo : raw;
      }
    } else {
      const raw = skewBps >= red ? up(refSell, skewBps - red) : down(refSell, red - skewBps);
      if (unbanded) execPrice = raw;
      else {
        if (raw < markLo) throw new OracleAmmQuoteError(604, "reducing bid is below the mark's band (mark is stale vs the feed)");
        execPrice = raw > markHi ? markHi : raw;
      }
    }
  } else {
    if (ctx.paused || rampOrAdl) throw new OracleAmmQuoteError(600, ctx.paused ? "OracleAmm is paused for inventory-increasing fills" : q.isRamping ? "market is in its ramp cooldown" : "market has an ADL haircut (isRamping = 3)");
    const postInv = ammInv + fillQty;
    if (postInv > slot.maxInvQty) throw new OracleAmmQuoteError(602, `post-trade inventory ${postInv} > maxInvQty ${slot.maxInvQty}`);
    if (ctx.maxUtilBps > 0n) {
      const postNot = mulDivCeil(postInv, hi, POS_SCALE), cap = mulDiv(equity, ctx.maxUtilBps, BPS_DEN) / n;
      if (postNot > cap) throw new OracleAmmQuoteError(603, `post-trade notional ${postNot} > per-market utilization cap ${cap}`);
    }
    parts.skew = skewBps;
    parts.impact = mulDiv(postInv, ctx.impactBps, slot.maxInvQty);
    if (ctx.quadImpactBps > 0n) { const u = min(mulDiv(postInv, BPS_DEN, slot.maxInvQty), BPS_DEN); parts.quad = mulDiv(mulDiv(u, u, BPS_DEN), ctx.quadImpactBps, BPS_DEN); }
    // cross-asset correlated-beta skew: signed lockedMm of the OTHER allowed markets in the same corrGroup
    parts.base = ctx.baseSpreadBps;
    if (ctx.crossBetaBps > 0n && slot.corrGroup !== 0 && equity > 0n) {
      let grpL = 0n, grpS = 0n;
      ctx.slots.forEach((o, i) => {
        if (i === mSlot || o.corrGroup !== slot.corrGroup) return;
        const ol = legFor(o.marketId);
        if (!ol) return;
        if (ol.side === SIDE.LONG) grpL += ol.lockedMm; else if (ol.side === SIDE.SHORT) grpS += ol.lockedMm;
      });
      if (grpL !== grpS) {
        const netMm = grpL > grpS ? grpL - grpS : grpS - grpL, refMm = equity >= 20n ? equity / 20n : 1n;
        const cBps = min(mulDiv(netMm, ctx.crossBetaBps, refMm), ctx.crossBetaBps);
        const grpIsLong = grpL > grpS, hedge = (isBuy && grpIsLong) || (!isBuy && !grpIsLong);
        parts.base = hedge ? (ctx.baseSpreadBps > cBps ? ctx.baseSpreadBps - cBps : 0n) : ctx.baseSpreadBps + cBps;
      }
    }
    if (decay > 0n && ctx.volMultBps > 0n && curVol > 0n) { const vp = mulDiv(curVol, ctx.volMultBps, BPS_DEN); parts.vol = ctx.toxicFlowMaxBps > 0n && vp > ctx.toxicFlowMaxBps ? ctx.toxicFlowMaxBps : vp; }
    if (decay > 0n && ctx.toxicFlowMaxBps > 0n) {
      const hit = isBuy ? (curFlow > FZ ? curFlow - FZ : 0n) : (curFlow < FZ ? FZ - curFlow : 0n);
      parts.toxic = min(mulDiv(hit, ctx.toxicFlowMaxBps, FZ), ctx.toxicFlowMaxBps);
    }
    if (ctx.basisSurchargeBps > 0n && feedP > 0n) parts.basis = min(mulDiv(mulDiv(hi - lo, BPS_DEN, feedP), ctx.basisSurchargeBps, BPS_DEN), BPS_DEN);
    if (v2) parts.fee = slot.tradeFeeBps;                       // fee-on-top: the LP pays the market's trade fee on this (opening) fill
    edgeBps = parts.base + parts.skew + parts.impact + parts.quad + parts.vol + parts.toxic + parts.basis + parts.fee;
    if (failClosed) {
      if (isBuy) {
        const ask = up(refBuy, edgeBps);
        if (!unbanded && ask > markHi) throw new OracleAmmQuoteError(604, "increasing ask (reference + edge) is above the mark's maxMove band — rejected, not clamped (217e27a)");
        execPrice = ask;
      } else {
        if (lo <= confPad) throw new OracleAmmQuoteError(604, "confidence pad swallows the sell reference (217e27a)");
        const dlt = mulDiv(refSell, edgeBps, BPS_DEN);
        if (refSell <= dlt) throw new OracleAmmQuoteError(604, "edge swallows the sell reference (217e27a)");
        const bid = refSell - dlt;
        if (!unbanded && bid < markLo) throw new OracleAmmQuoteError(604, "increasing bid (reference - edge) is below the mark's maxMove band — rejected, not clamped (217e27a)");
        execPrice = bid;
      }
    } else if (isBuy) {
      if (refBuy > markHi) throw new OracleAmmQuoteError(604, "feed is above the mark's maxMove band");
      const ask = up(refBuy, edgeBps);
      execPrice = ask < markHi ? ask : markHi;
    } else {
      if (refSell < markLo) throw new OracleAmmQuoteError(604, "feed is below the mark's maxMove band");
      const bid = down(refSell, edgeBps);
      execPrice = bid > markLo ? bid : markLo;
    }
  }
  if (execPrice <= 0n || execPrice > MAX_PRICE) throw new OracleAmmQuoteError(103, "price out of range");
  let next = { lastFeedPrice: slot.lastFeedPrice, lastQuoteSlot: slot.lastQuoteSlot, volEwmaBps: slot.volEwmaBps, flowEwmaBiased: slot.flowEwmaBiased, lastAmmInv: slot.lastAmmInv, lastAmmSide: slot.lastAmmSide };
  if (v2) {
    // b8208ca: any quote in a new slot rewrites the state; b8cca72: only a real fill (authenticated inventory change),
    // a feed move since the last write, or first use — otherwise the stored state (incl. lastQuoteSlot) is untouched
    // 1ec11db: ONLY an authenticated inventory change writes (a feed move or first use alone does not), so a direct
    // OracleAmmQuote can never move vol / lastFeedPrice / lastQuoteSlot
    const writes = r1ec ? authMag > 0n : hawkes ? authMag > 0n || feedP !== slot.lastFeedPrice || slot.lastQuoteSlot === 0n : dt > 0n || authMag > 0n || slot.lastQuoteSlot === 0n;
    if (decay > 0n && writes)
      next = { lastFeedPrice: feedP, lastQuoteSlot: curSlot, volEwmaBps: curVol, flowEwmaBiased: curFlow, lastAmmInv: ammInv, lastAmmSide: ammSide };
  } else if (decay > 0n) {
    const step = mulDiv(fillQty, FZ, slot.maxInvQty);
    const newFlow = isBuy ? (curFlow + step <= ORACLE_AMM_FLOW_MAX ? curFlow + step : ORACLE_AMM_FLOW_MAX) : (curFlow >= step ? curFlow - step : 0n);
    next = { ...next, lastFeedPrice: feedP, lastQuoteSlot: curSlot, volEwmaBps: curVol, flowEwmaBiased: newFlow };
  }
  return { isBuy, isReducing, execPrice, fillQty, refPrice, skewBps, edgeBps, parts, next };
}

// ---------------------------------------------------------------- OracleAmm minimum half-spread (floor)
/**
 * The 3faf5b3 OracleAmm has NO explicit minimum-spread parameter. The tightest edge (bps of the worst-of-two reference)
 * its formulas can produce is:
 *   inventory-INCREASING fill: adjBase + skew + impact + quad + vol + toxic + basis, every addend >= 0 and
 *     adjBase >= baseSpread - crossBeta (the cross-hedge discount, OracleAmmMatcher.lean:877-897)   -> baseSpread - crossBeta
 *   inventory-REDUCING fill : reduceSpread - skew, skew <= maxSkew (a REBATE once skew > reduceSpread, :820-846) -> reduceSpread - maxSkew
 * so the guaranteed floor is min(baseSpread - crossBeta, reduceSpread - maxSkew) (negative = the AMM can pay a rebate).
 * This is a bound on the QUOTED edge; the ask is additionally capped at mark * (1 + maxMoveBps) and the bid floored at
 * mark * (1 - maxMoveBps) (:931-941), which can only cut into the edge when the feed sits close to the edge of the mark's
 * band — keep the feed inside `oracleAmmFeedBandBps` of the mark (see clampFeedToMark) and the cap never binds below the floor.
 */
export function oracleAmmMinHalfSpreadBps(
  p: { baseSpreadBps: bigint; reduceSpreadBps: bigint; maxSkewBps: bigint; crossBetaBps?: bigint | number; slots?: { tradeFeeBps: bigint }[]; layout?: string },
  o: { net?: boolean } = {},
): bigint {
  // b8208ca fee-on-top: an inventory-increasing quote additionally carries the market's tradeFeeBps (the smallest one bounds it).
  // `net: true` returns the LP's edge AFTER paying that fee itself on the opening fill (= the bound without the fee term).
  const fees = (p.layout === "b8208ca" || p.layout === "1ec11db") && p.slots?.length ? p.slots.map((s) => s.tradeFeeBps) : [0n];
  const fee = o.net ? 0n : fees.reduce((a, b) => (a < b ? a : b));
  const inc = p.baseSpreadBps - BigInt(p.crossBetaBps ?? 0) + fee, red = p.reduceSpreadBps - p.maxSkewBps;
  return inc < red ? inc : red;
}
/** Widest |feed - mark| (bps of mark) at which the maxMove price cap still leaves >= floorBps of edge over the
 *  worst-of-two reference: maxMoveBps - floorBps - 2 (2 bps of slack for the multiplicative rounding). <= 0 = feed must equal mark. */
export function oracleAmmFeedBandBps(maxMoveBps: bigint, floorBps: bigint): bigint {
  const d = maxMoveBps - floorBps - 2n;
  return d > 0n ? d : 0n;
}
/**
 * The price an operator should WRITE to the OracleAmm's Custom FEED: the live spot, clamped into
 * mark * (1 +/- oracleAmmFeedBandBps). Inside the band the AMM prices off max/min(mark, spot) as usual; beyond it (a
 * move the clamped oracle has not caught up with yet) the feed stops short so that
 *   ask >= ref * (1 + floor)  and  ask <= mark * (1 + maxMove)   can both hold  (ref = max(mark, feed) <= mark * (1 + band)),
 * i.e. the quoted half-spread over the reference never drops below the floor because of the band cap.
 * `mark` must be the mark the market will have when the feed is read — write the feed in the SAME transaction as UpdateOracle.
 */
export function clampFeedToMark(spot: bigint, mark: bigint, maxMoveBps: bigint, floorBps: bigint): bigint {
  const d = (mark * oracleAmmFeedBandBps(maxMoveBps, floorBps)) / BPS_DEN;
  const hi = mark + d, lo = mark > d ? mark - d : 1n;
  return spot > hi ? hi : spot < lo ? lo : spot;
}

// ---------------------------------------------------------------- reward module (RewardModule.lean:78-128)
export interface RewardCfg {
  pdaBump: number; burnMode: number; quoteDecimals: number; targetDecimals: number;
  percolator: PublicKey; dex: PublicKey; market: PublicKey; quoteMint: PublicKey; quoteVault: PublicKey;
  targetMint: PublicKey; targetEscrow: PublicKey; targetTokProg: PublicKey;
  /** burnMode 1 dead-sink token account (zero key in burnMode 0). */
  burnSinkTok: PublicKey;
  /** Current epoch account, or null when no epoch is active (zero key). */
  activeEpochAcc: PublicKey | null;
  epochSlots: bigint; minBatchQuote: bigint; reserveRateE6: bigint; activeEpochId: bigint; activeQuote: bigint;
  rolloverQuote: bigint; pendingClaims: bigint; totalQuoteSpent: bigint; totalTargetBurned: bigint;
}
export function parseRewardCfg(b: Buffer): RewardCfg {
  expect(b, MAGIC_REWARD, REWARD_CFG_SIZE, "RewardCfg");
  const O = RewOff;
  return {
    pdaBump: u8(b, O.pdaBump), burnMode: u8(b, O.burnMode), quoteDecimals: u8(b, O.quoteDecimals), targetDecimals: u8(b, O.targetDecimals),
    percolator: pk(b, O.percProg), dex: pk(b, O.dex), market: pk(b, O.market), quoteMint: pk(b, O.quoteMint),
    quoteVault: pk(b, O.quoteVault), targetMint: pk(b, O.targetMint), targetEscrow: pk(b, O.targetEscrow),
    targetTokProg: pk(b, O.targetTokProg), burnSinkTok: pk(b, O.burnSinkTok),
    activeEpochAcc: isZeroKey(b, O.activeEpochAcc) ? null : pk(b, O.activeEpochAcc),
    epochSlots: u64(b, O.epochSlots), minBatchQuote: u64(b, O.minBatchQuote), reserveRateE6: u64(b, O.reserveRateE6),
    activeEpochId: u64(b, O.activeEpochId), activeQuote: u64(b, O.activeQuote), rolloverQuote: u64(b, O.rolloverQuote),
    pendingClaims: u64(b, O.pendingClaims), totalQuoteSpent: u64(b, O.totalQuoteSpent), totalTargetBurned: u64(b, O.totalTargetBurned),
  };
}

export interface EpochState {
  settled: boolean; cfg: PublicKey; epochId: bigint;
  /** Q_e: quote pot auctioned this epoch. */ quotePot: bigint;
  /** B_virt: virtual reserve bids. */ virtBids: bigint;
  /** B_e: total target bid so far. */ totalBids: bigint;
  /** floor(Q_e * B_e / (B_e + B_virt)), fixed at settle. */ quotePaid: bigint;
  startSlot: bigint; endSlot: bigint; claimedQuote: bigint;
}
export function parseEpochState(b: Buffer): EpochState {
  expect(b, MAGIC_EPOCH, EPOCH_SIZE, "EpochState");
  const O = EpochOff;
  return {
    settled: u8(b, O.settled) !== 0, cfg: pk(b, O.cfg), epochId: u64(b, O.epochId), quotePot: u64(b, O.quotePot),
    virtBids: u64(b, O.virtBids), totalBids: u64(b, O.totalBids), quotePaid: u64(b, O.quotePaid),
    startSlot: u64(b, O.startSlot), endSlot: u64(b, O.endSlot), claimedQuote: u64(b, O.claimedQuote),
  };
}

export interface BidReceipt { cfg: PublicKey; epochAcc: PublicKey; bidder: PublicKey; epochId: bigint; amount: bigint }
/** Throws on a claimed receipt: ClaimQuote zeroes it and stamps the "DEAD" magic (MAGIC_CLOSED). */
export function parseBidReceipt(b: Buffer): BidReceipt {
  expect(b, MAGIC_BID, BIDDER_SIZE, "BidReceipt");
  const O = BidOff;
  return { cfg: pk(b, O.cfg), epochAcc: pk(b, O.epochAcc), bidder: pk(b, O.bidder), epochId: u64(b, O.epochId), amount: u64(b, O.amount) };
}

// ---------------------------------------------------------------- matcher / adapter / feed
/** @deprecated LEGACY 160-byte passive-matcher config (pre-PropAMM). Use PropAmmCtx / parsePropAmmCtx. */
export interface MatcherConfig {
  pdaBump: number; paused: boolean; owner: PublicKey; percolator: PublicKey; lpPortfolio: PublicKey;
  halfSpreadBps: bigint; impactBps: bigint; maxFillQty: bigint; market: PublicKey;
}
/** @deprecated LEGACY (pre-PropAMM): the 887ba02 matcher never creates this account. Use parsePropAmmCtx. */
export function parseMatcherConfig(b: Buffer): MatcherConfig {
  expect(b, MAGIC.MATCHER, MATCHER_CFG_SIZE, "MatcherConfig");
  const O = MatcherCfgOff;
  return {
    pdaBump: u8(b, O.pdaBump), paused: u8(b, O.paused) !== 0, owner: pk(b, O.owner), percolator: pk(b, O.percProg),
    lpPortfolio: pk(b, O.lpPortfolio), halfSpreadBps: u64(b, O.halfSpreadBps), impactBps: u64(b, O.impactBps), maxFillQty: u64(b, O.maxFillQty),
    market: pk(b, O.market),
  };
}

export interface AdapterConfig {
  /** core ABI of the adapter (from the cfg size: 352 B r4, 312 B v2 — v2 has no admin and no lastEwmaSlot) */
  abi: LeanAbi;
  pdaBump: number; feedType: number; quoteFeedType: number; flags: number;
  admin: PublicKey; percolator: PublicKey; market: PublicKey; feed: PublicKey; feedOwner: PublicKey; feedId: Buffer;
  maxFeedAge: bigint; maxConfBps: bigint; fundingBpsPerStep: bigint;
  hasQuote: boolean; quoteFeed: PublicKey | null; quoteFeedOwner: PublicKey | null; quoteFeedId: Buffer | null;
  hybridAfterHours: boolean; ewmaAlphaBps: bigint; ewmaPrice: bigint; ewmaMaxDevBps: bigint; lastEwmaSlot: bigint;
}
export function parseAdapterConfig(b: Buffer): AdapterConfig {
  const spec = abiSpecForSize("adapterCfg", b.length, "AdapterConfig");
  expect(b, MAGIC.ADAPTER, spec.sizes.adapterCfg, "AdapterConfig");
  const O = spec.adapter;
  const flags = u8(b, O.flags);
  const hasQuote = (flags & 1) !== 0;
  return {
    abi: spec.abi,
    pdaBump: u8(b, O.pdaBump), feedType: u8(b, O.feedType), quoteFeedType: u8(b, O.quoteFeedType), flags,
    admin: optPk(b, O.admin), percolator: pk(b, O.percProg), market: pk(b, O.market), feed: pk(b, O.feedAccount),
    feedOwner: pk(b, O.feedOwner), feedId: Buffer.from(b.subarray(O.feedId, O.feedId + 32)),
    maxFeedAge: u64(b, O.maxFeedAge), maxConfBps: u64(b, O.maxConfBps),
    fundingBpsPerStep: u64(b, O.fundingBpsPerStep), hasQuote, quoteFeed: hasQuote ? pk(b, O.quoteFeed) : null,
    quoteFeedOwner: hasQuote ? pk(b, O.quoteFeedOwner) : null, quoteFeedId: hasQuote ? Buffer.from(b.subarray(O.quoteFeedId, O.quoteFeedId + 32)) : null,
    hybridAfterHours: (flags & 8) !== 0, ewmaAlphaBps: u64(b, O.ewmaAlphaBps), ewmaPrice: u64(b, O.ewmaPrice), ewmaMaxDevBps: u64(b, O.ewmaMaxDevBps), lastEwmaSlot: optU64(b, O.lastEwmaSlot),
  };
}

export interface Feed { price: bigint; conf: bigint; publishSlot: bigint }
export function parseFeed(b: Buffer): Feed {
  expect(b, MAGIC.FEED, FEED_SIZE, "Feed");
  return { price: u64(b, FeedOff.price), conf: u64(b, FeedOff.conf), publishSlot: u64(b, FeedOff.publishSlot) };
}

// ---------------------------------------------------------------- invariants
export interface InvariantReport { ok: boolean; problems: string[] }
/**
 * Off-chain check of the conservation invariants the LiteSVM suite asserts:
 *   V == SPL balance, C+I+R+S == V, Σ pfl.capital == C, Σ m.insurance == I, Σ m.realizedPool == R,
 *   Σ m.feeSurplus == S, per market oiLong == oiShort <= min(maxOi, rawBasis) and adl <= ADL_ONE,
 *   per portfolio Σ leg.cachedMm/Im == totalMm/Im and active legs == legCount.
 *   Mirrors assert_dex_invariants in percolator-lean/svm-runner (2dc4d21).
 * Pass every market and portfolio of the DEX (e.g. from discover.ts) for the sum checks to apply.
 */
export function checkDexInvariants(
  dex: Dex, vaultTokenBalance: bigint, markets: Market[], portfolios: Portfolio[], receipts?: InsReceipt[],
): InvariantReport {
  const problems: string[] = [];
  const need = (c: boolean, m: string) => { if (!c) problems.push(m); };
  need(dex.vaultBalance === vaultTokenBalance, `V ${dex.vaultBalance} != SPL ${vaultTokenBalance}`);
  // r4: V = C + I + R + S + F;  v2 @ a603814: V = C + I + R + F + B — no surplus bucket (parsed as 0), B = Σ market buffers
  const sum = dex.totalCapital + dex.totalInsurance + dex.totalResidual + dex.totalSurplus + dex.totalRewards + (dex.totalBuffer ?? 0n);
  need(sum === dex.vaultBalance, `${dex.abi === "v2" ? "C+I+R+F+B" : "C+I+R+S+Rew"} ${sum} != V ${dex.vaultBalance}`);
  if (dex.totalBuffer !== undefined) {
    const sumBuf = markets.reduce((a, m) => a + (m.buffer ?? 0n), 0n);
    need(sumBuf === dex.totalBuffer, `Σbuffer ${sumBuf} != B ${dex.totalBuffer}`);
    for (const m of markets) { const p = frontCounterProblem(m); if (p) problems.push(`market ${m.marketId}: ${p}`); }
  }
  for (const m of markets) need(m.abi === dex.abi, `market ${m.marketId}: abi ${m.abi} != dex abi ${dex.abi}`);
  const sumRew = markets.reduce((a, m) => a + m.rewardAccrued, 0n);
  need(sumRew === dex.totalRewards, `ΣrewardAccrued ${sumRew} != totalRewards ${dex.totalRewards}`);
  const sumCap = portfolios.reduce((a, p) => a + p.capital + p.totalLockedMm, 0n);
  need(sumCap === dex.totalCapital, `Σ(capital+lockedMm) ${sumCap} != C ${dex.totalCapital}`);
  const sumIns = markets.reduce((a, m) => a + m.insurance, 0n);
  need(sumIns === dex.totalInsurance, `Σinsurance ${sumIns} != I ${dex.totalInsurance}`);
  const sumR = markets.reduce((a, m) => a + m.realizedPool, 0n);
  need(sumR === dex.totalResidual, `ΣrealizedPool ${sumR} != R ${dex.totalResidual}`);
  // a056eee: per-market feeSurplus(232) became insFronted (F_m); S_tot is swept separately, no per-market sum to assert.
  for (const m of markets) {
    const id = `market ${m.marketId}`;
    // v2 (caps.windDown "singleLeg"): a WINDDOWN market is closed out one leg, one side at a time (Op 13 and the
    // bankrupt Liquidate that winds it down, closeSingleLegSide :1637-1654 @ 06b4f17), so the two sides differ until
    // the last close; ResolveMarket needs both at 0. Everywhere else every OI write moves both sides by the same amount.
    const oneSided = LEAN_ABI[m.abi].caps.windDown === "singleLeg" && m.status === STATUS.WINDDOWN;
    if (!oneSided) need(m.oiLong === m.oiShort, `${id}: oiLong ${m.oiLong} != oiShort ${m.oiShort}`);
    need(m.oiLong <= m.maxOi, `${id}: oi ${m.oiLong} > maxOi ${m.maxOi}`);
    if (oneSided) need(m.oiShort <= m.maxOi, `${id}: oiShort ${m.oiShort} > maxOi ${m.maxOi}`);
    need(m.oiLong <= m.rawBasisLong, `${id}: oiLong ${m.oiLong} > rawBasisLong ${m.rawBasisLong}`);
    need(m.oiShort <= m.rawBasisShort, `${id}: oiShort ${m.oiShort} > rawBasisShort ${m.rawBasisShort}`);
    need(m.adlLong <= ADL_ONE && m.adlShort <= ADL_ONE, `${id}: adl > ADL_ONE`);
    // r4 only: on v2 @ 1ec11db totalInsShares is reserved zero and receipts belong to the InsuranceModule (checkInsPoolInvariants)
    if (receipts && LEAN_ABI[m.abi].caps.insuranceLp === "coreShares") {
      const mShares = receipts.filter((r) => r.marketId === m.marketId).reduce((a, r) => a + r.shares, 0n);
      need(mShares <= m.totalInsShares, `${id}: Σreceipt.shares ${mShares} > totalInsShares ${m.totalInsShares}`);
    }
  }
  for (const p of portfolios) {
    const mm = p.legs.reduce((a, l) => a + l.cachedMm, 0n);
    const im = p.legs.reduce((a, l) => a + l.cachedIm, 0n);
    const lck = p.legs.reduce((a, l) => a + l.lockedMm, 0n);
    need(mm === p.totalMm, `portfolio ${p.portfolioId}: Σmm ${mm} != totalMm ${p.totalMm}`);
    need(im === p.totalIm, `portfolio ${p.portfolioId}: Σim ${im} != totalIm ${p.totalIm}`);
    need(lck === p.totalLockedMm, `portfolio ${p.portfolioId}: ΣlockedMm ${lck} != totalLockedMm ${p.totalLockedMm}`);
    // v2 @ 06b4f17 no longer maintains Portfolio.legCount / portfolioId (both read 0)
    if (LEAN_ABI[dex.abi].caps.deadFields) need(p.legs.length === p.legCount, `portfolio ${p.portfolioId}: active legs ${p.legs.length} != legCount ${p.legCount}`);
  }
  return { ok: problems.length === 0, problems };
}
