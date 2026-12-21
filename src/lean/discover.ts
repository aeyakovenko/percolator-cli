/**
 * Read-only discovery over `getProgramAccounts`: every helper scans the program that OWNS the account type with a
 * strict dataSize + magic filter (+ optional pubkey memcmp filters) and parses each hit. Nothing here signs or sends.
 * (InsuranceModule receipts: discoverModuleInsReceipts in insurance-module.ts.)
 */
import { Connection, PublicKey, GetProgramAccountsFilter } from "@solana/web3.js";
import bs58 from "bs58";
import {
  MAGIC, DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, PflOff, MktOff, ORACLE_AMM_CTX_SIZE, AmmOff,
  REWARD_CFG_SIZE, REWARD_CFG_SIZE_V1, EPOCH_SIZE, EPOCH_SIZE_V2, BIDDER_SIZE, MAGIC_REWARD, MAGIC_EPOCH, MAGIC_BID, RewOff, EpochOff, BidOff,
  ADAPTER_CFG_SIZE, AdapterOff,
} from "./constants.js";
import {
  parseDex, parseMarket, parsePortfolio, parseOracleAmmCtx, parseRewardCfg, parseEpochState, parseBidReceipt, parseAdapterConfig,
  type Dex, type Market, type Portfolio, type OracleAmmCtx, type RewardCfg, type EpochState, type BidReceipt, type AdapterConfig,
} from "./parsers.js";

export interface Row<T> { address: PublicKey; lamports: number; data: T }

const magicFilter = (magic: number): GetProgramAccountsFilter => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(magic, 0);
  return { memcmp: { offset: 0, bytes: bs58.encode(b) } };
};
const keyFilters = (pairs: [number, PublicKey | undefined][]): GetProgramAccountsFilter[] =>
  pairs.flatMap(([offset, key]) => (key ? [{ memcmp: { offset, bytes: key.toBase58() } }] : []));

async function scan<T>(
  conn: Connection, programId: PublicKey, size: number, magic: number,
  extra: GetProgramAccountsFilter[], parse: (b: Buffer) => T,
): Promise<Row<T>[]> {
  const res = await conn.getProgramAccounts(programId, {
    commitment: "confirmed",
    filters: [{ dataSize: size }, magicFilter(magic), ...extra],
  });
  const rows: Row<T>[] = [];
  for (const { pubkey, account } of res) {
    try {
      rows.push({ address: pubkey, lamports: account.lamports, data: parse(Buffer.from(account.data)) });
    } catch (e) {
      console.warn(`skip ${pubkey.toBase58()}: ${(e as Error).message}`);
    }
  }
  return rows;
}

// ---------------------------------------------------------------- percolator core
export const discoverDexes = (conn: Connection, programId: PublicKey) =>
  scan<Dex>(conn, programId, DEX_SIZE, MAGIC.DEX, [], parseDex);

export const discoverMarkets = (conn: Connection, programId: PublicKey, opts: { dex?: PublicKey } = {}) =>
  scan<Market>(conn, programId, MARKET_SIZE, MAGIC.MARKET, keyFilters([[MktOff.dex, opts.dex]]), parseMarket);

export const discoverPortfolios = (conn: Connection, programId: PublicKey, opts: { dex?: PublicKey; owner?: PublicKey } = {}) =>
  scan<Portfolio>(conn, programId, PORTFOLIO_SIZE, MAGIC.PORTFOLIO, keyFilters([[PflOff.dex, opts.dex], [PflOff.owner, opts.owner]]), parsePortfolio);

/** Every market and portfolio of one DEX, plus its vault token balance — the inputs to checkDexInvariants. */
export async function snapshotDex(conn: Connection, programId: PublicKey, dexAddress: PublicKey) {
  const info = await conn.getAccountInfo(dexAddress, "confirmed");
  if (!info) throw new Error(`dex ${dexAddress.toBase58()} not found`);
  const dex = parseDex(Buffer.from(info.data));
  const [markets, portfolios, vaultBal] = await Promise.all([
    discoverMarkets(conn, programId, { dex: dexAddress }),
    discoverPortfolios(conn, programId, { dex: dexAddress }),
    conn.getTokenAccountBalance(dex.vault, "confirmed"),
  ]);
  return { dex, markets, portfolios, vaultTokenBalance: BigInt(vaultBal.value.amount) };
}

// ---------------------------------------------------------------- satellite programs
/** OracleAmm ctxs (1,856 B "MRET") of an OracleAmmMatcher program; `lpPortfolio` / `dex` match the ctx's pins. */
export const discoverOracleAmmCtxs = (conn: Connection, oracleAmmProgram: PublicKey, opts: { lpPortfolio?: PublicKey; dex?: PublicKey } = {}) =>
  scan<OracleAmmCtx>(conn, oracleAmmProgram, ORACLE_AMM_CTX_SIZE, MAGIC.MRET, keyFilters([[AmmOff.lpPfl, opts.lpPortfolio], [AmmOff.dex, opts.dex]]), parseOracleAmmCtx);

/** Reward configs ("REWM": 400 B on the r16 module, 408 B since d37b2e85) of a reward-module program. */
export const discoverRewardCfgs = async (conn: Connection, rewardProgram: PublicKey, opts: { market?: PublicKey; dex?: PublicKey } = {}) => {
  const f = keyFilters([[RewOff.market, opts.market], [RewOff.dex, opts.dex]]);
  const [a, b] = await Promise.all([REWARD_CFG_SIZE_V1, REWARD_CFG_SIZE].map((n) => scan<RewardCfg>(conn, rewardProgram, n, MAGIC_REWARD, f, parseRewardCfg)));
  return [...a, ...b];
};

/** Epoch states ("EPCH": 104 B, or 112 B since b8886ec) of a reward-module program. */
export const discoverEpochStates = async (conn: Connection, rewardProgram: PublicKey, opts: { cfg?: PublicKey } = {}) => {
  const f = keyFilters([[EpochOff.cfg, opts.cfg]]);
  const [a, b] = await Promise.all([EPOCH_SIZE, EPOCH_SIZE_V2].map((n) => scan<EpochState>(conn, rewardProgram, n, MAGIC_EPOCH, f, parseEpochState)));
  return [...a, ...b];
};

/** LIVE bid receipts (120 B "BIDR"); a claimed receipt is stamped "DEAD" and is not returned. */
export const discoverBidReceipts = (conn: Connection, rewardProgram: PublicKey, opts: { cfg?: PublicKey; bidder?: PublicKey; epochAcc?: PublicKey } = {}) =>
  scan<BidReceipt>(conn, rewardProgram, BIDDER_SIZE, MAGIC_BID,
    keyFilters([[BidOff.cfg, opts.cfg], [BidOff.bidder, opts.bidder], [BidOff.epochAcc, opts.epochAcc]]), parseBidReceipt);

/** Oracle adapter configs (312 B "OADP") of an oracle-adapter program. */
export const discoverAdapterCfgs = (conn: Connection, adapterProgram: PublicKey, opts: { market?: PublicKey } = {}) =>
  scan<AdapterConfig>(conn, adapterProgram, ADAPTER_CFG_SIZE, MAGIC.ADAPTER, keyFilters([[AdapterOff.market, opts.market]]), parseAdapterConfig);
