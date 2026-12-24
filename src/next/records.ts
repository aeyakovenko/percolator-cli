/**
 * Core's accounts for the next round, field by field as in percolator-lean `Percolator/Records.lean`.
 * tests/next/core.test.ts compares these tables with that file.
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

export type Dex = Decoded<typeof DEX>;
export type Market = Decoded<typeof MARKET>;
export type Leg = Decoded<typeof LEG> & { place: number };
export type Portfolio = Decoded<typeof PORTFOLIO> & { legs: Leg[] };

/** The account has this record's exact size and first four letters, as every program checks it. */
export const isRecord = (data: Buffer, size: number, magic: string): boolean =>
  data.length === size && data.toString("latin1", 0, 4) === magic;

function checked(data: Buffer, size: number, magic: string) {
  if (!isRecord(data, size, magic)) throw new Error(`not a ${magic} account of ${size} bytes (it has ${data.length})`);
}
export function readDex(data: Buffer): Dex {
  checked(data, DEX_SIZE, "PDEX");
  return decode(DEX, data);
}
export function readMarket(data: Buffer): Market {
  checked(data, MARKET_SIZE, "MKTP");
  return decode(MARKET, data);
}
/** `legs` has only the taken places; `place` is the position's place in the portfolio, which Op 17 asks for. */
export function readPortfolio(data: Buffer): Portfolio {
  checked(data, PORTFOLIO_SIZE, "PFLO");
  const legs = Array.from({ length: MAX_LEGS }, (_, place) => ({
    ...decode(LEG, data, sizeOf(PORTFOLIO) + place * LEG_SIZE), place,
  })).filter((l) => l.active !== 0);
  return { ...decode(PORTFOLIO, data), legs };
}
