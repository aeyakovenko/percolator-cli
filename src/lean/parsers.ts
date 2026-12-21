/**
 * percolator-lean account parsers (offsets: constants.ts; strict magic + exact size).
 */
import { PublicKey } from "@solana/web3.js";
import {
  MAGIC, DexOff, MktOff, PflOff, LegOff, AdapterOff, FeedOff,
  DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, ADAPTER_CFG_SIZE,
  FEED_SIZE, MAX_LEGS, SIDE, STATUS, ADL_ONE,
  RewOff, EpochOff, BidOff, REWARD_CFG_SIZE, REWARD_CFG_SIZE_V1, EPOCH_SIZE, EPOCH_SIZE_V2, BIDDER_SIZE,
  MAGIC_REWARD, MAGIC_EPOCH, MAGIC_BID,
  ORACLE_AMM_CTX_SIZE, AmmOff, AmmSlotOff, VOL_SUB_SCALE, PythOff, ChainlinkOff, FEED_TYPE, MAX_PRICE,
} from "./constants.js";
import { frontCounterProblem } from "./abi.js";

const u8 = (b: Buffer, o: number) => b.readUInt8(o);
const u32 = (b: Buffer, o: number) => b.readUInt32LE(o);
const u64 = (b: Buffer, o: number) => b.readBigUInt64LE(o);
const pk = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
const isZeroKey = (b: Buffer, o: number) => b.subarray(o, o + 32).every((x) => x === 0);

function expect(b: Buffer, magic: number, size: number, what: string) {
  if (b.length !== size) throw new Error(`${what}: bad size (${b.length} !== ${size})`);
  const m = u32(b, 0);
  if (m !== magic) throw new Error(`${what}: bad magic 0x${m.toString(16)}`);
}

/** Which core / matcher / adapter / reward account type a buffer holds (strict magic + exact size), or null.
 *  (InsuranceModule pools and receipts: insurance-module.ts.) */
export function accountKind(b: Buffer): "dex" | "market" | "portfolio" | "oracleAmmCtx" | "adapterCfg" | "feed" | "rewardCfg" | "epochState" | "bidReceipt" | null {
  if (b.length < 4) return null;
  switch (u32(b, 0)) {
    case MAGIC.DEX: return b.length === DEX_SIZE ? "dex" : null;
    case MAGIC.MARKET: return b.length === MARKET_SIZE ? "market" : null;
    case MAGIC.PORTFOLIO: return b.length === PORTFOLIO_SIZE ? "portfolio" : null;
    case MAGIC.MRET: return b.length === ORACLE_AMM_CTX_SIZE ? "oracleAmmCtx" : null;
    case MAGIC_REWARD: return b.length === REWARD_CFG_SIZE || b.length === REWARD_CFG_SIZE_V1 ? "rewardCfg" : null;
    case MAGIC_EPOCH: return b.length === EPOCH_SIZE || b.length === EPOCH_SIZE_V2 ? "epochState" : null;
    case MAGIC_BID: return b.length === BIDDER_SIZE ? "bidReceipt" : null;
    case MAGIC.ADAPTER: return b.length === ADAPTER_CFG_SIZE ? "adapterCfg" : null;
    case MAGIC.FEED: return b.length === FEED_SIZE ? "feed" : null;
    default: return null;
  }
}

// ---------------------------------------------------------------- Dex
export interface Dex {
  vaultBump: number; decimals: number; allowFreeze: number;
  quoteMint: PublicKey; vault: PublicKey; nextMarketId: bigint;
  /** V == SPL vault == totalCapital + totalInsurance + totalResidual + totalRewards + totalBuffer */
  vaultBalance: bigint; totalCapital: bigint; totalInsurance: bigint; totalResidual: bigint; totalRewards: bigint;
  /** B_tot, the sum of every market's bad-debt buffer */
  totalBuffer: bigint;
}
export function parseDex(b: Buffer): Dex {
  expect(b, MAGIC.DEX, DEX_SIZE, "Dex");
  const O = DexOff;
  return {
    vaultBump: u8(b, O.vaultBump), decimals: u8(b, O.decimals), allowFreeze: u8(b, O.allowFreeze),
    quoteMint: pk(b, O.quoteMint), vault: pk(b, O.vaultPda), nextMarketId: u64(b, O.nextMarketId),
    vaultBalance: u64(b, O.vaultBalance), totalCapital: u64(b, O.totalCapital), totalInsurance: u64(b, O.totalInsurance),
    totalResidual: u64(b, O.totalResidual), totalRewards: u64(b, O.totalRewards), totalBuffer: u64(b, O.totalBuffer),
  };
}

// ---------------------------------------------------------------- Market
export interface Market {
  status: number; statusName: string; marketId: bigint; dex: PublicKey;
  oracleAuth: PublicKey;
  markPrice: bigint; lastOracleSlot: bigint; maxStaleness: bigint;
  imBps: bigint; mmBps: bigint; liqFeeBps: bigint; tradeFeeBps: bigint; maxMoveBps: bigint;
  maxOi: bigint; minMm: bigint;
  realizedPool: bigint; insurance: bigint; insFronted: bigint; maxFrontBps: bigint; totalPosPnl: bigint;
  oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint;
  adlLong: bigint; adlShort: bigint;
  /** raw cumulative K (biased by K_ZERO, scaled by K_SCALE) */
  kLong: bigint; kShort: bigint;
  resolvedNum: bigint; resolvedDen: bigint; activeLegs: bigint; rewardAccrued: bigint; rewardRecipient: PublicKey;
  /** the birth-frozen key that may sign core op 9 WithdrawInsurance; null = zero key (nobody: donate-only market) */
  insuranceAuth: PublicKey | null;
  /** the market's bad-debt buffer B_m (quote atoms) and the birth-frozen key that may sign op 25 WithdrawBuffer
   *  (null = zero key: donate-only) */
  buffer: bigint; bufferAuth: PublicKey | null;
  /** three WRAPPING u64 flow counters — total fronted from insurance, total repaid to it, total bad debt paid by the
   *  buffer. Compare counters with wrapSub64 only. */
  cumFronted: bigint; cumRepaid: bigint; cumBadDebtPaid: bigint;
  /** packed funding cfg (0 = the market never carries funding) and its only live field: the cap in bps per 8 h */
  fundingCfg: bigint; maxFund8hBps: number;
}
const STATUS_NAMES = ["Active", "WindDown", "Resolved", "Tombstoned"];
export function parseMarket(b: Buffer): Market {
  expect(b, MAGIC.MARKET, MARKET_SIZE, "Market");
  const O = MktOff;
  const status = u8(b, O.status), fundingCfg = u64(b, O.fundingCfg);
  return {
    status, statusName: STATUS_NAMES[status] ?? `?${status}`, marketId: u64(b, O.marketId), dex: pk(b, O.dex),
    oracleAuth: pk(b, O.oracleAuth),
    markPrice: u64(b, O.markPrice), lastOracleSlot: u64(b, O.lastOracleSlot), maxStaleness: u64(b, O.maxStaleness),
    imBps: u64(b, O.imBps), mmBps: u64(b, O.mmBps), liqFeeBps: u64(b, O.liqFeeBps), tradeFeeBps: u64(b, O.tradeFeeBps),
    maxMoveBps: u64(b, O.maxMoveBps), maxOi: u64(b, O.maxOi), minMm: u64(b, O.minMm),
    realizedPool: u64(b, O.realizedPool), insurance: u64(b, O.insurance), insFronted: u64(b, O.insFronted),
    maxFrontBps: BigInt(b.readUInt16LE(O.maxFrontBps)), totalPosPnl: u64(b, O.totalPosPnl),
    oiLong: u64(b, O.oiLong), oiShort: u64(b, O.oiShort), rawBasisLong: u64(b, O.rawBasisLong), rawBasisShort: u64(b, O.rawBasisShort),
    adlLong: u64(b, O.adlLong), adlShort: u64(b, O.adlShort), kLong: u64(b, O.kLong), kShort: u64(b, O.kShort),
    resolvedNum: u64(b, O.resolvedNum), resolvedDen: u64(b, O.resolvedDen), activeLegs: u64(b, O.activeLegs),
    rewardAccrued: u64(b, O.rewardAccrued), rewardRecipient: pk(b, O.rewardRecipient),
    insuranceAuth: isZeroKey(b, O.insuranceAuth) ? null : pk(b, O.insuranceAuth),
    buffer: u64(b, O.buffer), bufferAuth: isZeroKey(b, O.bufferAuth) ? null : pk(b, O.bufferAuth),
    cumFronted: u64(b, O.cumFronted), cumRepaid: u64(b, O.cumRepaid), cumBadDebtPaid: u64(b, O.cumBadDebtPaid),
    fundingCfg, maxFund8hBps: Number((fundingCfg >> 32n) & 0xffffn),
  };
}

// ---------------------------------------------------------------- Portfolio
export interface Leg {
  index: number; side: number; sideName: "flat" | "long" | "short";
  marketId: bigint; market: PublicKey;
  rawBasis: bigint; entryK: bigint; posPnl: bigint; cachedMm: bigint; cachedIm: bigint; lastRefreshSlot: bigint; lockedMm: bigint;
}
export interface Portfolio {
  totalLockedMm: bigint; dex: PublicKey; owner: PublicKey;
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
    totalLockedMm: u64(b, O.totalLockedMm),
    dex: pk(b, O.dex), owner: pk(b, O.owner), capital: u64(b, O.capital), totalMm: u64(b, O.totalMm), totalIm: u64(b, O.totalIm), matcherCtx: pk(b, O.matcherCtx),
    legs,
  };
}
/** Legs the program's same-slot freshness check covers (active and not flat). */
export const openLegs = (p: Portfolio) => p.legs.filter((l) => l.side !== SIDE.FLAT);

// ---------------------------------------------------------------- OracleAmm ctx (1,856 B)
export interface OracleAmmSlot {
  marketId: bigint; feedType: number; pinFeedId: boolean;
  /** correlation group (0 = independent) */
  corrGroup: number;
  maxInvQty: bigint; maxFillQty: bigint;
  /** slots (Custom/Chainlink/Switchboard) or seconds (Pyth) */
  maxFeedAge: bigint; maxConfBps: bigint; feedAccount: PublicKey; feedOwner: PublicKey; feedId: Buffer;
  /** the market's tradeFeeBps copied at init and added on top of every inventory-increasing quote */
  tradeFeeBps: bigint;
  /** the market's imBps and minMm copied at init: what the ENTRY cap charges an inventory-increasing fill
   *  (ammEntryCapProblem) */
  imBps: bigint; minMm: bigint;
  /** adaptive state, written only when the LP's authenticated inventory changed since the last write. flowEwmaBiased
   *  is biased by 1e6 (= neutral, above = takers have been buying); lastAmmInv / lastAmmSide = the LP's (rawBasis,
   *  side) on this market as of that write. After ewmaDecaySlots without an authenticated fill ANY quote (also a
   *  direct, unauthenticated one) re-syncs lastFeedPrice / lastQuoteSlot and zeroes the vol / flow state (efb6525).
   *  volEwmaSubBps = the u32 as stored: realized-vol EWMA in 1e-5 bps (VOL_SUB_SCALE, <= 1e9); volEwmaBps = that in
   *  bps. (f09ce3f stored whole bps in the same u32: a slot last written by f09ce3f code reads 100,000x too small
   *  here — i.e. as ~0 — until its next state write.) */
  lastFeedPrice: bigint; lastQuoteSlot: bigint; volEwmaSubBps: bigint; volEwmaBps: number; flowEwmaBiased: bigint;
  lastAmmInv: bigint; lastAmmSide: number;
}
export interface OracleAmmCtx {
  /** the percolator program the LP portfolio must be owned by */
  percolatorProgram: PublicKey;
  /** the Dex the ctx is pinned to (copied from market 0 by InitOracleAmm): the LP portfolio and every allowed market
   *  must be on it (127 dexMismatch) */
  dex: PublicKey;
  /** the ONLY LP portfolio the matcher quotes for (605 otherwise); null = zero bytes: such a ctx never quotes */
  lpPfl: PublicKey | null;
  status: number; seq: bigint;
  /** quote slot 0 as last written (the OracleAmm only ever quotes one leg) */
  lastQuote: { execPrice: bigint; fillQty: bigint };
  baseSpreadBps: bigint; reduceSpreadBps: bigint; maxSkewBps: bigint; impactBps: bigint; confMultBps: bigint; maxUtilBps: bigint;
  crossBetaBps: bigint; toxicFlowMaxBps: bigint; basisSurchargeBps: bigint; quadImpactBps: bigint; volMultBps: bigint; ewmaDecaySlots: bigint;
  paused: boolean;
  /** frozen at init: slots between the LP owner's RequestAmmExit and the end of inventory-increasing quotes (600) */
  cooldownSlots: bigint;
  /** the LP owner's exit request: its slot (0 = none) and the slot from which increasing quotes fail. Only the LP
   *  portfolio's owner can set them — never a PercolatorVault's PDA — so with a vault LP both stay 0. */
  exitRequestSlot: bigint; exitUnlockSlot: bigint;
  /** reward counters, read by no gate: slot of init / the last CancelAmmExit; fills, quantity, notional and slots
   *  counted while no exit is pending; the slot they were last brought up to; the SMALLEST LP equity (capital +
   *  totalLockedMm) any quote ever saw (0 = none yet) */
  startSlot: bigint; totalFillCount: bigint; totalVolumeQty: bigint; totalVolumeNotional: bigint; cumActiveSlots: bigint; lastRewardSlot: bigint; minEquity: bigint;
  /** allowlist + per-market feed/cap slots, index-aligned */
  allowedCount: number; allowedMarkets: bigint[]; slots: OracleAmmSlot[];
}
export function parseOracleAmmCtx(b: Buffer): OracleAmmCtx {
  expect(b, MAGIC.MRET, ORACLE_AMM_CTX_SIZE, "OracleAmmCtx");
  const O = AmmOff, S = AmmSlotOff;
  const u16 = (o: number) => BigInt(b.readUInt16LE(o));
  const allowedCount = u8(b, O.allowedCount);
  if (allowedCount < 1 || allowedCount > MAX_LEGS) throw new Error(`OracleAmmCtx: bad allowedCount ${allowedCount}`);
  const allowedMarkets = Array.from({ length: allowedCount }, (_, i) => u64(b, O.allowedMarkets + i * 8));
  return {
    percolatorProgram: pk(b, O.percolatorProg), dex: pk(b, O.dex), lpPfl: isZeroKey(b, O.lpPfl) ? null : pk(b, O.lpPfl),
    status: u32(b, O.status), seq: u64(b, O.seq),
    lastQuote: { execPrice: u64(b, O.quotesBase), fillQty: u64(b, O.quotesBase + 8) },
    baseSpreadBps: u64(b, O.baseSpreadBps), reduceSpreadBps: u64(b, O.reduceSpreadBps), maxSkewBps: u64(b, O.maxSkewBps),
    impactBps: u64(b, O.impactBps), confMultBps: u64(b, O.confMultBps), maxUtilBps: u64(b, O.maxUtilBps),
    crossBetaBps: u16(O.crossBetaBps), toxicFlowMaxBps: u16(O.toxicFlowMaxBps), basisSurchargeBps: u16(O.basisSurchargeBps),
    quadImpactBps: u16(O.quadImpactBps), volMultBps: u16(O.volMultBps), ewmaDecaySlots: u16(O.ewmaDecaySlots),
    paused: u8(b, O.paused) !== 0, cooldownSlots: u64(b, O.cooldownSlots), exitRequestSlot: u64(b, O.exitRequestSlot), exitUnlockSlot: u64(b, O.exitUnlockSlot),
    startSlot: u64(b, O.startSlot), totalFillCount: u64(b, O.totalFillCount), totalVolumeQty: u64(b, O.totalVolumeQty), totalVolumeNotional: u64(b, O.totalVolumeNotional),
    cumActiveSlots: u64(b, O.cumActiveSlots), lastRewardSlot: u64(b, O.lastRewardSlot), minEquity: u64(b, O.minEquity),
    allowedCount, allowedMarkets,
    slots: allowedMarkets.map((marketId, i) => {
      const s = O.slotsBase + i * O.slotStride;
      return {
        marketId, feedType: u8(b, s + S.feedType), pinFeedId: (u8(b, s + S.flags) & 1) !== 0, corrGroup: u8(b, s + S.corrGroup),
        maxInvQty: u64(b, s + S.maxInvQty), maxFillQty: u64(b, s + S.maxFillQty), maxFeedAge: u64(b, s + S.maxFeedAge),
        maxConfBps: u64(b, s + S.maxConfBps), feedAccount: pk(b, s + S.feedAccount), feedOwner: pk(b, s + S.feedOwner),
        feedId: Buffer.from(b.subarray(s + S.feedId, s + S.feedId + 32)),
        lastFeedPrice: u64(b, s + S.lastFeedPrice), lastQuoteSlot: u64(b, s + S.lastQuoteSlot),
        volEwmaSubBps: BigInt(u32(b, s + S.volEwmaBps)), volEwmaBps: u32(b, s + S.volEwmaBps) / Number(VOL_SUB_SCALE), flowEwmaBiased: BigInt(u32(b, s + S.flowEwmaBiased)),
        tradeFeeBps: BigInt(b.readUInt16LE(s + S.tradeFeeBps)), imBps: BigInt(b.readUInt16LE(s + S.imBps)), minMm: u64(b, s + S.minMm),
        lastAmmInv: u64(b, s + S.lastAmmInv), lastAmmSide: u8(b, s + S.lastAmmSide),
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
 * Off-chain replica of the on-chain feed reader for the three formats the client decodes: Custom FEED (0), Pyth
 * PriceUpdateV2 (1), Chainlink OCR2 Transmissions (2). Returns (priceE6, confE6) or throws OracleAmmQuoteError with
 * the on-chain code (300 stale, 304 bad format, 305 bad feed id, 100 bad magic, 103 price out of range).
 * `clock.slot` / `clock.unixTs` = the cluster clock the trade will land at. Account key/owner pinning (302 /
 * IllegalOwner) is checked by the caller against the ctx slot.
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
    // the confidence is rounded UP since efb6525 (scaleU64ToE6Ceil); the price is floored
    const confUp = expo < -6 && conf % 10n ** BigInt(-expo - 6) !== 0n ? scale(conf) + 1n : scale(conf);
    return { price: range(scale(raw)), conf: confUp };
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

// ---------------------------------------------------------------- OracleAmm minimum half-spread
/**
 * Smallest edge (bps of the reference price) an OracleAmm ctx can ever quote, from its frozen parameters:
 *   inventory-INCREASING fill: adjBase + skew + impact + quad + vol + toxic + basis + fee, every addend >= 0 and
 *     adjBase >= baseSpread - crossBeta (the cross-hedge discount)          -> baseSpread - crossBeta + fee
 *   inventory-REDUCING fill : reduceSpread - skew, skew <= maxSkew (a REBATE once skew > reduceSpread) -> reduceSpread - maxSkew
 * so the guaranteed floor is the smaller of the two (negative = the AMM can pay a rebate). `fee` = the smallest
 * tradeFeeBps of the ctx's slots (the matcher adds the market's fee on top of every increasing quote); `net: true`
 * returns the LP's edge AFTER paying that fee itself on the opening fill (= the bound without the fee term).
 */
export function oracleAmmMinHalfSpreadBps(
  p: { baseSpreadBps: bigint; reduceSpreadBps: bigint; maxSkewBps: bigint; crossBetaBps?: bigint | number; slots?: { tradeFeeBps: bigint }[] },
  o: { net?: boolean } = {},
): bigint {
  const fees = p.slots?.length ? p.slots.map((s) => s.tradeFeeBps) : [0n];
  const fee = o.net ? 0n : fees.reduce((a, b) => (a < b ? a : b));
  const inc = p.baseSpreadBps - BigInt(p.crossBetaBps ?? 0) + fee, red = p.reduceSpreadBps - p.maxSkewBps;
  return inc < red ? inc : red;
}

// ---------------------------------------------------------------- reward module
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
  /** Core Market.marketId bound at InitReward (408 B configs); null on the 400 B r16 layout. */
  marketId: bigint | null;
}
export function parseRewardCfg(b: Buffer): RewardCfg {
  expect(b, MAGIC_REWARD, b.length === REWARD_CFG_SIZE_V1 ? REWARD_CFG_SIZE_V1 : REWARD_CFG_SIZE, "RewardCfg");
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
    marketId: b.length >= O.marketId + 8 ? u64(b, O.marketId) : null,
  };
}

export interface EpochState {
  settled: boolean; cfg: PublicKey; epochId: bigint;
  /** Q_e: quote pot auctioned this epoch. */ quotePot: bigint;
  /** B_virt: virtual reserve bids. */ virtBids: bigint;
  /** B_e: total target bid so far. */ totalBids: bigint;
  /** floor(Q_e * B_e / (B_e + B_virt)), fixed at settle. */ quotePaid: bigint;
  startSlot: bigint; endSlot: bigint; claimedQuote: bigint;
  /** 112 B epochs (b8886ec+): sum of the closed receipts' bids; null on a 104 B epoch */ claimedBids: bigint | null;
}
export function parseEpochState(b: Buffer): EpochState {
  expect(b, MAGIC_EPOCH, b.length === EPOCH_SIZE_V2 ? EPOCH_SIZE_V2 : EPOCH_SIZE, "EpochState");
  const O = EpochOff;
  return {
    settled: u8(b, O.settled) !== 0, cfg: pk(b, O.cfg), epochId: u64(b, O.epochId), quotePot: u64(b, O.quotePot),
    virtBids: u64(b, O.virtBids), totalBids: u64(b, O.totalBids), quotePaid: u64(b, O.quotePaid),
    startSlot: u64(b, O.startSlot), endSlot: u64(b, O.endSlot), claimedQuote: u64(b, O.claimedQuote),
    claimedBids: b.length === EPOCH_SIZE_V2 ? u64(b, O.claimedBids) : null,
  };
}

export interface BidReceipt { cfg: PublicKey; epochAcc: PublicKey; bidder: PublicKey; epochId: bigint; amount: bigint }
/** Throws on a claimed receipt: ClaimQuote zeroes it and stamps the "DEAD" magic (MAGIC_CLOSED). */
export function parseBidReceipt(b: Buffer): BidReceipt {
  expect(b, MAGIC_BID, BIDDER_SIZE, "BidReceipt");
  const O = BidOff;
  return { cfg: pk(b, O.cfg), epochAcc: pk(b, O.epochAcc), bidder: pk(b, O.bidder), epochId: u64(b, O.epochId), amount: u64(b, O.amount) };
}

// ---------------------------------------------------------------- adapter / feed
export interface AdapterConfig {
  pdaBump: number; feedType: number; quoteFeedType: number; flags: number;
  percolator: PublicKey; market: PublicKey; feed: PublicKey; feedOwner: PublicKey; feedId: Buffer;
  maxFeedAge: bigint; maxConfBps: bigint; fundingBpsPerStep: bigint;
  hasQuote: boolean; quoteFeed: PublicKey | null; quoteFeedOwner: PublicKey | null; quoteFeedId: Buffer | null;
  hybridAfterHours: boolean; ewmaAlphaBps: bigint; ewmaPrice: bigint; ewmaMaxDevBps: bigint;
}
export function parseAdapterConfig(b: Buffer): AdapterConfig {
  expect(b, MAGIC.ADAPTER, ADAPTER_CFG_SIZE, "AdapterConfig");
  const O = AdapterOff;
  const flags = u8(b, O.flags);
  const hasQuote = (flags & 1) !== 0;
  return {
    pdaBump: u8(b, O.pdaBump), feedType: u8(b, O.feedType), quoteFeedType: u8(b, O.quoteFeedType), flags,
    percolator: pk(b, O.percProg), market: pk(b, O.market), feed: pk(b, O.feedAccount),
    feedOwner: pk(b, O.feedOwner), feedId: Buffer.from(b.subarray(O.feedId, O.feedId + 32)),
    maxFeedAge: u64(b, O.maxFeedAge), maxConfBps: u64(b, O.maxConfBps),
    fundingBpsPerStep: u64(b, O.fundingBpsPerStep), hasQuote, quoteFeed: hasQuote ? pk(b, O.quoteFeed) : null,
    quoteFeedOwner: hasQuote ? pk(b, O.quoteFeedOwner) : null, quoteFeedId: hasQuote ? Buffer.from(b.subarray(O.quoteFeedId, O.quoteFeedId + 32)) : null,
    hybridAfterHours: (flags & 8) !== 0, ewmaAlphaBps: u64(b, O.ewmaAlphaBps), ewmaPrice: u64(b, O.ewmaPrice), ewmaMaxDevBps: u64(b, O.ewmaMaxDevBps),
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
 * Off-chain check of the conservation invariants:
 *   V == SPL balance, C + I + R + F + B == V, Σ (pfl.capital + lockedMm) == C, Σ m.insurance == I, Σ m.realizedPool == R,
 *   Σ m.rewardAccrued == F, Σ m.buffer == B, the front-counter identity, per market oiLong == oiShort (except while
 *   a WINDDOWN market is emptied one leg at a time) <= min(maxOi, rawBasis) and adl <= ADL_ONE, per portfolio
 *   Σ leg.cachedMm / cachedIm / lockedMm == totalMm / totalIm / totalLockedMm.
 * Pass every market and portfolio of the DEX (e.g. from discover.ts) for the sum checks to apply.
 */
export function checkDexInvariants(dex: Dex, vaultTokenBalance: bigint, markets: Market[], portfolios: Portfolio[]): InvariantReport {
  const problems: string[] = [];
  const need = (c: boolean, m: string) => { if (!c) problems.push(m); };
  need(dex.vaultBalance === vaultTokenBalance, `V ${dex.vaultBalance} != SPL ${vaultTokenBalance}`);
  const sum = dex.totalCapital + dex.totalInsurance + dex.totalResidual + dex.totalRewards + dex.totalBuffer;
  need(sum === dex.vaultBalance, `C+I+R+F+B ${sum} != V ${dex.vaultBalance}`);
  const sumBuf = markets.reduce((a, m) => a + m.buffer, 0n);
  need(sumBuf === dex.totalBuffer, `Σbuffer ${sumBuf} != B ${dex.totalBuffer}`);
  for (const m of markets) { const p = frontCounterProblem(m); if (p) problems.push(`market ${m.marketId}: ${p}`); }
  const sumRew = markets.reduce((a, m) => a + m.rewardAccrued, 0n);
  need(sumRew === dex.totalRewards, `ΣrewardAccrued ${sumRew} != totalRewards ${dex.totalRewards}`);
  const sumCap = portfolios.reduce((a, p) => a + p.capital + p.totalLockedMm, 0n);
  need(sumCap === dex.totalCapital, `Σ(capital+lockedMm) ${sumCap} != C ${dex.totalCapital}`);
  const sumIns = markets.reduce((a, m) => a + m.insurance, 0n);
  need(sumIns === dex.totalInsurance, `Σinsurance ${sumIns} != I ${dex.totalInsurance}`);
  const sumR = markets.reduce((a, m) => a + m.realizedPool, 0n);
  need(sumR === dex.totalResidual, `ΣrealizedPool ${sumR} != R ${dex.totalResidual}`);
  for (const m of markets) {
    const id = `market ${m.marketId}`;
    // a WINDDOWN market is closed out one leg, one side at a time (op 13 and the bankrupt Liquidate that winds it
    // down), so the two sides differ until the last close; ResolveMarket needs both at 0
    const oneSided = m.status === STATUS.WINDDOWN;
    if (!oneSided) need(m.oiLong === m.oiShort, `${id}: oiLong ${m.oiLong} != oiShort ${m.oiShort}`);
    need(m.oiLong <= m.maxOi, `${id}: oi ${m.oiLong} > maxOi ${m.maxOi}`);
    if (oneSided) need(m.oiShort <= m.maxOi, `${id}: oiShort ${m.oiShort} > maxOi ${m.maxOi}`);
    need(m.oiLong <= m.rawBasisLong, `${id}: oiLong ${m.oiLong} > rawBasisLong ${m.rawBasisLong}`);
    need(m.oiShort <= m.rawBasisShort, `${id}: oiShort ${m.oiShort} > rawBasisShort ${m.rawBasisShort}`);
    need(m.adlLong <= ADL_ONE && m.adlShort <= ADL_ONE, `${id}: adl > ADL_ONE`);
  }
  portfolios.forEach((p, i) => {
    const id = `portfolio #${i} (owner ${p.owner.toBase58()})`;
    const mm = p.legs.reduce((a, l) => a + l.cachedMm, 0n);
    const im = p.legs.reduce((a, l) => a + l.cachedIm, 0n);
    const lck = p.legs.reduce((a, l) => a + l.lockedMm, 0n);
    need(mm === p.totalMm, `${id}: Σmm ${mm} != totalMm ${p.totalMm}`);
    need(im === p.totalIm, `${id}: Σim ${im} != totalIm ${p.totalIm}`);
    need(lck === p.totalLockedMm, `${id}: ΣlockedMm ${lck} != totalLockedMm ${p.totalLockedMm}`);
  });
  return { ok: problems.length === 0, problems };
}
