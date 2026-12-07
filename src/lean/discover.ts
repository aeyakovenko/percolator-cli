/**
 * percolator-lean account discovery via getProgramAccounts (magic + dataSize filters).
 */
import { Connection, PublicKey, GetProgramAccountsFilter } from "@solana/web3.js";
import bs58 from "bs58";
import {
  MAGIC, DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, INS_RECEIPT_SIZE, PflOff, MktOff, InsOff,
  PROP_CTX_SIZE, PropOff, ORACLE_AMM_CTX_SIZE, ORACLE_AMM_CTX_SIZE_V1, AmmOff, MATCHER_CFG_SIZE, MatcherCfgOff,
  REWARD_CFG_SIZE, RewOff, MAGIC_REWARD, EPOCH_SIZE, EpochOff, MAGIC_EPOCH, BIDDER_SIZE, BidOff, MAGIC_BID,
  ADAPTER_CFG_SIZE, AdapterOff, FEED_SIZE, CUSTOM_FEED_ACCOUNT_SIZE,
} from "./constants.js";
import {
  parseDex, parseMarket, parsePortfolio, parseInsReceipt, Dex, Market, Portfolio, InsReceipt,
  parsePropAmmCtx, parseOracleAmmCtx, parseMatcherConfig, parseRewardCfg, parseEpochState, parseBidReceipt, parseAdapterConfig, parseFeed,
  PropAmmCtx, OracleAmmCtx, MatcherConfig, RewardCfg, EpochState, BidReceipt, AdapterConfig, Feed,
} from "./parsers.js";
import { LEAN_ABI, type LeanAbi } from "./abi.js";

export interface Row<T> { address: PublicKey; lamports: number; data: T }

const magicFilter = (magic: number): GetProgramAccountsFilter => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(magic, 0);
  return { memcmp: { offset: 0, bytes: bs58.encode(b) } };
};
const keyFilter = (offset: number, key: PublicKey): GetProgramAccountsFilter =>
  ({ memcmp: { offset, bytes: key.toBase58() } });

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

/** `abi` picks the account size and the memcmp offsets of the scan (default "r4"; pass manifestAbi(manifest)). A program
 *  hosts exactly one ABI, so one scan per call. */
export const discoverDexes = (conn: Connection, programId: PublicKey, opts: { abi?: LeanAbi } = {}) =>
  scan<Dex>(conn, programId, LEAN_ABI[opts.abi ?? "r4"].sizes.dex, MAGIC.DEX, [], parseDex);

export const discoverMarkets = (conn: Connection, programId: PublicKey, opts: { dex?: PublicKey; abi?: LeanAbi } = {}) =>
  scan<Market>(conn, programId, LEAN_ABI[opts.abi ?? "r4"].sizes.market, MAGIC.MARKET, opts.dex ? [keyFilter(LEAN_ABI[opts.abi ?? "r4"].mkt.dex, opts.dex)] : [], parseMarket);

export const discoverPortfolios = (conn: Connection, programId: PublicKey, opts: { dex?: PublicKey; owner?: PublicKey } = {}) =>
  scan<Portfolio>(conn, programId, PORTFOLIO_SIZE, MAGIC.PORTFOLIO, [
    ...(opts.dex ? [keyFilter(PflOff.dex, opts.dex)] : []),
    ...(opts.owner ? [keyFilter(PflOff.owner, opts.owner)] : []),
  ], parsePortfolio);

export async function discoverInsReceipts(
  conn: Connection, programId: PublicKey, opts: { market?: PublicKey; owner?: PublicKey } = {},
): Promise<Row<InsReceipt>[]> {
  const extra: GetProgramAccountsFilter[] = [
    ...(opts.market ? [keyFilter(InsOff.market, opts.market)] : []),
    ...(opts.owner ? [keyFilter(InsOff.owner, opts.owner)] : []),
  ];
  // Scan by magic (without hiding wrong-sized INSR accounts) and strictly parse exact 88B receipts.
  const res = await conn.getProgramAccounts(programId, {
    commitment: "confirmed",
    filters: [magicFilter(MAGIC.INSURANCE), ...extra],
  });
  const rows: Row<InsReceipt>[] = [];
  for (const { pubkey, account } of res) {
    try {
      rows.push({ address: pubkey, lamports: account.lamports, data: parseInsReceipt(Buffer.from(account.data)) });
    } catch (e) {
      console.warn(`bad INSR account ${pubkey.toBase58()} (${account.data.length}B): ${(e as Error).message}`);
    }
  }
  return rows;
}

/** Every market, portfolio, and insurance receipt of one DEX, plus its vault token balance — the inputs to checkDexInvariants. */
export async function snapshotDex(conn: Connection, programId: PublicKey, dexAddress: PublicKey) {
  const info = await conn.getAccountInfo(dexAddress, "confirmed");
  if (!info) throw new Error(`dex ${dexAddress.toBase58()} not found`);
  const dex = parseDex(Buffer.from(info.data));
  // the Dex account's size names the ABI: the market scan needs it (size 464 and the dex key at 16 on v2, #133.2), and
  // only an ABI with core insurance shares (r4) has INSR receipts in this program
  const [markets, portfolios, allReceipts, vaultBal] = await Promise.all([
    discoverMarkets(conn, programId, { dex: dexAddress, abi: dex.abi }),
    discoverPortfolios(conn, programId, { dex: dexAddress }),
    LEAN_ABI[dex.abi].caps.insuranceLp === "coreShares" ? discoverInsReceipts(conn, programId) : Promise.resolve([] as Row<InsReceipt>[]),
    conn.getTokenAccountBalance(dex.vault, "confirmed"),
  ]);
  const marketSet = new Set(markets.map((m) => m.address.toBase58()));
  const receipts = allReceipts.filter((r) => marketSet.has(r.data.market.toBase58()));
  return { dex, markets, portfolios, receipts, vaultTokenBalance: BigInt(vaultBal.value.amount) };
}

// ---------------------------------------------------------------- satellite programs (read-only)
// Each helper scans the program that OWNS the account type — NOT the percolator program — with a strict
// dataSize + magic filter (+ optional pubkey memcmp filters) and parses every hit with the existing parse* function.
const keyFilters = (pairs: [number, PublicKey | undefined][]): GetProgramAccountsFilter[] =>
  pairs.flatMap(([offset, key]) => (key ? [keyFilter(offset, key)] : []));

/** PropAMM ctxs (272 B "MRET") of a PropAMM matcher program. */
export const discoverPropAmmCtxs = (conn: Connection, matcherProgram: PublicKey, opts: { owner?: PublicKey } = {}) =>
  scan<PropAmmCtx>(conn, matcherProgram, PROP_CTX_SIZE, MAGIC.MRET, keyFilters([[PropOff.owner, opts.owner]]), parsePropAmmCtx);

/**
 * OracleAmm ctxs of an OracleAmmMatcher program. Default = the b8208ca 1,744 B layout; `layout: "3faf5b3"` scans the
 * retired 1,584 B layout instead (same "MRET" magic as the PropAMM ctx — only the exact size tells the three apart).
 * `owner` matches the ctx owner (a burned owner is the zero key and matches no filter).
 */
export function discoverOracleAmmCtxs(conn: Connection, oracleAmmProgram: PublicKey, opts: { owner?: PublicKey; layout?: "b8208ca" | "3faf5b3" | "1ec11db" } = {}) {
  if (opts.layout === "1ec11db") {   // v2 ABI: 1,712 B, no owner field (every ctx is ownerless)
    if (opts.owner) throw new Error("discoverOracleAmmCtxs: a 1ec11db (v2) ctx has no owner field to filter on");
    return scan<OracleAmmCtx>(conn, oracleAmmProgram, LEAN_ABI.v2.sizes.oracleAmmCtx, MAGIC.MRET, [], parseOracleAmmCtx);
  }
  return scan<OracleAmmCtx>(conn, oracleAmmProgram, opts.layout === "3faf5b3" ? ORACLE_AMM_CTX_SIZE_V1 : ORACLE_AMM_CTX_SIZE, MAGIC.MRET,
    keyFilters([[AmmOff.owner, opts.owner]]), parseOracleAmmCtx);
}

/** LEGACY 160 B "MTCH" passive-matcher configs (pre-PropAMM programs only). */
export const discoverMatcherCfgs = (conn: Connection, matcherProgram: PublicKey, opts: { owner?: PublicKey; market?: PublicKey; lpPortfolio?: PublicKey } = {}) =>
  scan<MatcherConfig>(conn, matcherProgram, MATCHER_CFG_SIZE, MAGIC.MATCHER,
    keyFilters([[MatcherCfgOff.owner, opts.owner], [MatcherCfgOff.market, opts.market], [MatcherCfgOff.lpPortfolio, opts.lpPortfolio]]), parseMatcherConfig);

/** Reward configs (400 B "REWM") of a reward-module program. */
export const discoverRewardCfgs = (conn: Connection, rewardProgram: PublicKey, opts: { market?: PublicKey; dex?: PublicKey } = {}) =>
  scan<RewardCfg>(conn, rewardProgram, REWARD_CFG_SIZE, MAGIC_REWARD, keyFilters([[RewOff.market, opts.market], [RewOff.dex, opts.dex]]), parseRewardCfg);

/** Epoch states (104 B "EPCH") of a reward-module program. */
export const discoverEpochStates = (conn: Connection, rewardProgram: PublicKey, opts: { cfg?: PublicKey } = {}) =>
  scan<EpochState>(conn, rewardProgram, EPOCH_SIZE, MAGIC_EPOCH, keyFilters([[EpochOff.cfg, opts.cfg]]), parseEpochState);

/** LIVE bid receipts (120 B "BIDR"); a claimed receipt is stamped "DEAD" and is not returned. */
export const discoverBidReceipts = (conn: Connection, rewardProgram: PublicKey, opts: { cfg?: PublicKey; bidder?: PublicKey; epochAcc?: PublicKey } = {}) =>
  scan<BidReceipt>(conn, rewardProgram, BIDDER_SIZE, MAGIC_BID,
    keyFilters([[BidOff.cfg, opts.cfg], [BidOff.bidder, opts.bidder], [BidOff.epochAcc, opts.epochAcc]]), parseBidReceipt);

/** Oracle adapter configs (352 B "OADP") of an oracle-adapter program. */
export function discoverAdapterCfgs(conn: Connection, adapterProgram: PublicKey, opts: { market?: PublicKey; admin?: PublicKey; abi?: LeanAbi } = {}) {
  const spec = LEAN_ABI[opts.abi ?? "r4"];
  if (opts.admin && spec.adapter.admin === undefined) throw new Error(`discoverAdapterCfgs: a ${spec.abi} adapter cfg has no admin field to filter on`);
  return scan<AdapterConfig>(conn, adapterProgram, spec.sizes.adapterCfg, MAGIC.ADAPTER, keyFilters([[spec.adapter.market, opts.market], [spec.adapter.admin ?? 0, opts.admin]]), parseAdapterConfig);
}

export interface CustomFeed extends Feed { authority: PublicKey }
/**
 * Custom "FEED" accounts written through a feed program (`customFeedWrite`): 64 B = the 32 B FEED record
 * (magic, price E6, conf E6, publishSlot) + the 32 B write authority (zero key until the first write claims it).
 */
export const discoverCustomFeeds = (conn: Connection, feedProgram: PublicKey, opts: { authority?: PublicKey } = {}) =>
  scan<CustomFeed>(conn, feedProgram, CUSTOM_FEED_ACCOUNT_SIZE, MAGIC.FEED, keyFilters([[FEED_SIZE, opts.authority]]),
    (b) => ({ ...parseFeed(b.subarray(0, FEED_SIZE)), authority: new PublicKey(b.subarray(FEED_SIZE, FEED_SIZE + 32)) }));
