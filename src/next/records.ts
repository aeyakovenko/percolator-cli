/**
 * The accounts of the next round, field by field as the `Records.lean` files of percolator-lean have them.
 * tests/next/records.test.ts compares these tables with those files.
 */
import { PublicKey } from "@solana/web3.js";

export type FieldType = "u8" | "u16" | "u32" | "u64" | "pubkey";
type Table = Record<string, readonly [FieldType, number]>;
type Value<T extends FieldType> = T extends "pubkey" ? PublicKey : T extends "u64" ? bigint : number;
type Decoded<T extends Table> = { -readonly [K in keyof T]: Value<T[K][0]> };

const WIDTH: Record<FieldType, number> = { u8: 1, u16: 2, u32: 4, u64: 8, pubkey: 32 };

export const DEX = {
  vaultBump: ["u8", 4], decimals: ["u8", 5], allowFreeze: ["u8", 6], reserved: ["u8", 7],
  quoteMint: ["pubkey", 8], vaultPda: ["pubkey", 40], nextMarketId: ["u64", 72],
} as const satisfies Table;

export const MARKET = {
  status: ["u8", 4], reserved: ["u8", 5], maxFrontBps: ["u16", 6], marketId: ["u64", 8],
  dex: ["pubkey", 16], oracleAuth: ["pubkey", 48], rewardRecipient: ["pubkey", 80],
  insuranceAuth: ["pubkey", 112], bufferAuth: ["pubkey", 144], rentTo: ["pubkey", 176],
  imBps: ["u64", 208], mmBps: ["u64", 216], liqFeeBps: ["u64", 224], tradeFeeBps: ["u64", 232],
  maxMoveBps: ["u64", 240], maxOi: ["u64", 248], minMm: ["u64", 256], maxStaleness: ["u64", 264],
  fundingCfg: ["u64", 272], markPrice: ["u64", 280], lastOracleSlot: ["u64", 288], premiumEwma: ["u64", 296],
  kLong: ["u64", 304], kShort: ["u64", 312], oiLong: ["u64", 320], oiShort: ["u64", 328],
  rawBasisLong: ["u64", 336], rawBasisShort: ["u64", 344], activeLegs: ["u64", 352],
  realizedPool: ["u64", 360], insurance: ["u64", 368], totalPosPnl: ["u64", 376], insFronted: ["u64", 384],
  buffer: ["u64", 392], rewardAccrued: ["u64", 400], resolvedNum: ["u64", 408], resolvedDen: ["u64", 416],
  remLong: ["u64", 424], remShort: ["u64", 432], premiumSlot: ["u64", 440], fundingOwed: ["u64", 448],
} as const satisfies Table;

export const PORTFOLIO = {
  reserved: ["u32", 4], dex: ["pubkey", 8], owner: ["pubkey", 40], matcherCtx: ["pubkey", 72],
  capital: ["u64", 104], totalLockedMm: ["u64", 112], totalMm: ["u64", 120], totalIm: ["u64", 128],
} as const satisfies Table;

export const LEG = {
  active: ["u8", 0], side: ["u8", 1], reserved: ["u16", 2], reserved2: ["u32", 4], marketId: ["u64", 8],
  market: ["pubkey", 16], rawBasis: ["u64", 48], entryK: ["u64", 56], posPnl: ["u64", 64],
  cachedMm: ["u64", 72], cachedIm: ["u64", 80], lockedMm: ["u64", 88],
} as const satisfies Table;

export const sizeOf = (t: Table): number => Math.max(...Object.values(t).map(([type, at]) => at + WIDTH[type]));

export const MAX_LEGS = 8;
export const DEX_SIZE = sizeOf(DEX);
export const MARKET_SIZE = sizeOf(MARKET);
export const LEG_SIZE = sizeOf(LEG);
export const PORTFOLIO_SIZE = sizeOf(PORTFOLIO) + MAX_LEGS * LEG_SIZE;

function decode<T extends Table>(t: T, data: Buffer, base = 0): Decoded<T> {
  const read = ([type, at]: readonly [FieldType, number]) => {
    const o = base + at;
    switch (type) {
      case "u8": return data.readUInt8(o);
      case "u16": return data.readUInt16LE(o);
      case "u32": return data.readUInt32LE(o);
      case "u64": return data.readBigUInt64LE(o);
      case "pubkey": return new PublicKey(data.subarray(o, o + 32));
    }
  };
  return Object.fromEntries(Object.entries(t).map(([name, f]) => [name, read(f)])) as Decoded<T>;
}

/** The account has this record's exact size and first four letters, as every program checks it. */
export const isRecord = (data: Buffer, size: number, magic: string): boolean =>
  data.length === size && data.toString("latin1", 0, 4) === magic;

function checked(data: Buffer, size: number, magic: string) {
  if (!isRecord(data, size, magic)) throw new Error(`not a ${magic} account of ${size} bytes (it has ${data.length})`);
}
const reader = <T extends Table>(magic: string, t: T, size = sizeOf(t)) => (data: Buffer): Decoded<T> => {
  checked(data, size, magic);
  return decode(t, data);
};

export type Dex = Decoded<typeof DEX>;
export const readDex = reader("PDEX", DEX);
export type Market = Decoded<typeof MARKET>;
export const readMarket = reader("MKTP", MARKET);
export type Leg = Decoded<typeof LEG> & { place: number };
export type Portfolio = Decoded<typeof PORTFOLIO> & { legs: Leg[] };
/** `legs` has only the taken places; `place` is the position's place in the portfolio, which Op 17 asks for. */
export function readPortfolio(data: Buffer): Portfolio {
  const header = reader("PFLO", PORTFOLIO, PORTFOLIO_SIZE)(data);
  const legs = Array.from({ length: MAX_LEGS }, (_, place) => ({
    ...decode(LEG, data, sizeOf(PORTFOLIO) + place * LEG_SIZE), place,
  })).filter((l) => l.active !== 0);
  return { ...header, legs };
}

// ---- the insurance program ----

export const POOL = {
  bump: ["u8", 4], poolKind: ["u8", 5], reserved: ["u16", 6], cooldownSlots: ["u64", 8], totalShares: ["u64", 16],
  percolatorProg: ["pubkey", 24], dex: ["pubkey", 56], market: ["pubkey", 88], quoteMint: ["pubkey", 120],
  withdrawDelaySlots: ["u64", 152], marketId: ["u64", 160],
} as const satisfies Table;
export type Pool = Decoded<typeof POOL>;
export const readPool = reader("INSP", POOL);

export const RECEIPT = {
  shares: ["u64", 8], pool: ["pubkey", 16], owner: ["pubkey", 48], lastDepositSlot: ["u64", 80],
  pendingWithdrawShares: ["u64", 88], withdrawUnlockSlot: ["u64", 96], startSlot: ["u64", 104],
  exitCapPayout: ["u64", 112], minShares: ["u64", 120],
} as const satisfies Table;
export type Receipt = Decoded<typeof RECEIPT>;
export const RECEIPT_SIZE = sizeOf(RECEIPT);
export const readReceipt = reader("INSR", RECEIPT);

// ---- the reward program ----

export const REWARD = {
  pdaBump: ["u8", 4], quoteDecimals: ["u8", 5], reserved: ["u16", 6],
  percProg: ["pubkey", 8], dex: ["pubkey", 40], market: ["pubkey", 72], quoteMint: ["pubkey", 104],
  quoteVault: ["pubkey", 136], targetMint: ["pubkey", 168], targetEscrow: ["pubkey", 200],
  activeEpochAcc: ["pubkey", 232], epochSlots: ["u64", 264], minBatch: ["u64", 272],
  rate: ["u64", 280], activeEpochId: ["u64", 288], activeQuote: ["u64", 296], rollover: ["u64", 304],
  pendingClaims: ["u64", 312], marketId: ["u64", 320], minRate: ["u64", 328],
} as const satisfies Table;
export type Reward = Decoded<typeof REWARD>;
export const REWARD_SIZE = sizeOf(REWARD);
export const readReward = reader("REWM", REWARD);

export const EPOCH = {
  settled: ["u8", 4], reserved: ["u8", 5], reserved2: ["u16", 6], cfg: ["pubkey", 8], epochId: ["u64", 40],
  pot: ["u64", 48], virtBids: ["u64", 56], totalBids: ["u64", 64], quotePaid: ["u64", 72], startSlot: ["u64", 80],
  endSlot: ["u64", 88],
} as const satisfies Table;
export type Epoch = Decoded<typeof EPOCH>;
export const EPOCH_SIZE = sizeOf(EPOCH);
export const readEpoch = reader("EPCH", EPOCH);

export const BID = {
  cfg: ["pubkey", 8], epochAcc: ["pubkey", 40], bidder: ["pubkey", 72], epochId: ["u64", 104], amount: ["u64", 112],
} as const satisfies Table;
export type Bid = Decoded<typeof BID>;
export const BID_SIZE = sizeOf(BID);
export const readBid = reader("BIDR", BID);

// ---- the oracle adapter ----

export const ADAPTER = {
  pdaBump: ["u8", 4], feedType: ["u8", 5], quoteFeedType: ["u8", 6], flags: ["u8", 7], percProg: ["pubkey", 8],
  market: ["pubkey", 40], feedAccount: ["pubkey", 72], maxFeedAge: ["u64", 104], maxConfBps: ["u64", 112],
  feedOwner: ["pubkey", 120], feedId: ["pubkey", 152], quoteFeed: ["pubkey", 184], quoteFeedOwner: ["pubkey", 216],
  quoteFeedId: ["pubkey", 248], ewmaAlphaBps: ["u64", 280], average: ["u64", 288], ewmaMaxDevBps: ["u64", 296],
  movedAt: ["u64", 304], baseSeen: ["u64", 312], baseLive: ["u64", 320], baseId: ["u64", 328],
  basePrice: ["u64", 336], baseConf: ["u64", 344], baseTime: ["u64", 352], baseLookedAt: ["u64", 360],
  quoteSeen: ["u64", 368], quoteLive: ["u64", 376], quoteId: ["u64", 384], quotePrice: ["u64", 392],
  quoteConf: ["u64", 400], quoteTime: ["u64", 408], quoteLookedAt: ["u64", 416], dex: ["pubkey", 424],
  marketId: ["u64", 456],
} as const satisfies Table;
export type Adapter = Decoded<typeof ADAPTER>;
export const ADAPTER_SIZE = sizeOf(ADAPTER);
export const readAdapter = reader("OADP", ADAPTER);

// ---- the PropAMM ----

export const PROP_AMM = {
  status: ["u32", 4], seq: ["u64", 8], owner: ["pubkey", 144], halfSpreadBps: ["u64", 176], impactBps: ["u64", 184],
  maxFillQty: ["u64", 192], paused: ["u8", 200], allowedCount: ["u8", 201], unused1: ["u8", 202],
  unused2: ["u8", 203], unused3: ["u32", 204], market0: ["u64", 208], market1: ["u64", 216], market2: ["u64", 224],
  market3: ["u64", 232], market4: ["u64", 240], market5: ["u64", 248], market6: ["u64", 256], market7: ["u64", 264],
  maxAge: ["u64", 272], maxConfBps: ["u64", 280], staleCentiBps: ["u64", 288], adapterProg: ["pubkey", 296],
} as const satisfies Table;
export type PropAmm = Decoded<typeof PROP_AMM>;
/** Behind the table: for each of the eight places its adapter, the noted price, its time and its clock. */
export const PROP_AMM_SIZE = 776;
export const readPropAmm = reader("MRET", PROP_AMM, PROP_AMM_SIZE);
