/** Shared pieces of the round-5 "insurance at risk" re-creation (scripts/lean-mainnet-r5-fronting.ts, its devnet mirror
 *  setup and the devnet fronting proof). Pure instruction builders + small readers; nothing here signs or sends.
 *  No secret is ever printed: keypairs are only loaded / written 0600, RPC keys are masked by the callers' error paths. */
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, ComputeBudgetProgram } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createInitializeAccount3Instruction } from "@solana/spl-token";
import * as fs from "fs";
import {
  MARKET_SIZE, ADAPTER_CFG_SIZE, REWARD_CFG_SIZE, ORACLE_AMM_CTX_SIZE, FEED_TYPE, SIDE, ADL_ONE,
  createMarket, adapterInit, rewardInit, oracleAmmInit, deriveOracleAuth, deriveRewAuth, leanErrorName, writeSecretFile,
  pythCheckedSource, PythAdapterPusher, coinbaseV2Source, krakenSource, parseMarket, maskSecrets,
  type Market, type MarketParams, type Portfolio, type RewardCfg, type OracleAmmParams, type AdlMarketState,
} from "../src/lean/index.js";
import { HOME, loadKp, acct, sleep } from "./_r4-eth-lib.js";

export const TOKEN_ACCOUNT_SIZE = 165;
export const key32 = (b: Buffer, o: number) => { const s = b.subarray(o, o + 32); return s.every((x) => x === 0) ? "ZERO" : new PublicKey(s).toBase58(); };
/** Market byte 5: 1 iff unfronted bad debt latched the order-independent deficit escrow (not exposed by parseMarket). */
export const deficitMode = (b: Buffer) => b.readUInt8(5);
export const adlState = (m: Pick<Market, "oiLong" | "oiShort" | "rawBasisLong" | "rawBasisShort">): AdlMarketState => ({ oiLong: m.oiLong, oiShort: m.oiShort, rawLong: m.rawBasisLong, rawShort: m.rawBasisShort });
export const healthy = (m: Pick<Market, "adlLong" | "adlShort">) => m.adlLong === ADL_ONE && m.adlShort === ADL_ONE;
/** signed raw basis of a portfolio's leg in `marketId` (+ long, - short, 0 flat / absent) */
export const legRaw = (p: Portfolio, marketId: bigint, side: number) => p.legs.find((l) => l.marketId === marketId && l.side === side && l.rawBasis > 0n)?.rawBasis ?? 0n;
export const hasLeg = (p: Portfolio, marketId: bigint) => p.legs.some((l) => l.marketId === marketId && l.side !== SIDE.FLAT && l.rawBasis > 0n);

/** Load a keypair file, or create it 0600 when `create` (never in a DRY run: the caller passes create=false and gets an
 *  in-memory key that is NOT persisted, good only for simulation). */
export function keypairFile(path: string, create: boolean): { kp: Keypair; persisted: boolean } {
  if (fs.existsSync(path)) return { kp: loadKp(path), persisted: true };
  const kp = Keypair.generate();
  if (create) writeSecretFile(path, JSON.stringify(Array.from(kp.secretKey)));
  return { kp, persisted: create };
}

/** The immutable CreateMarket parameters of an existing market, with the fronting knobs replaced. */
export function cloneMarketParams(old: Market, o: { initPrice: bigint; maxFrontBps: bigint; maxInsDrawBps: bigint; rewardRecipient?: PublicKey }): MarketParams {
  return {
    initPrice: o.initPrice, exitWindow: old.exitWindow, maxStaleness: old.maxStaleness, fundingCfg: old.fundingCfg,
    imBps: old.imBps, mmBps: old.mmBps, liqFeeBps: old.liqFeeBps, tradeFeeBps: old.tradeFeeBps, maxMoveBps: old.maxMoveBps,
    maxInsDrawBps: o.maxInsDrawBps, maxOi: old.maxOi, minMm: old.minMm, maxFrontBps: o.maxFrontBps,
    rewardBps: old.rewardBps, rewardRecipient: old.rewardBps > 0n ? o.rewardRecipient : undefined,
  };
}
/** The param fields that must be IDENTICAL between the old market and its re-creation (everything but the two fronting knobs, the price and the reward PDA). */
export const SAME_PARAM_KEYS = ["exitWindow", "maxStaleness", "fundingCfg", "imBps", "mmBps", "liqFeeBps", "tradeFeeBps", "maxMoveBps", "maxOi", "minMm", "rewardBps"] as const;

/** [createAccount(market), CreateMarket(oracleAuth = PDA(adapter, cfg)), createAccount(cfg), InitAdapter (cfg signs; Pyth
 *  PriceUpdateV2 account + feed id pinned)] — one transaction: the market never exists without its oracle adapter.
 *  e3e534d: market, adapter cfg are adminless from birth (Market@80 and AdapterCfg@8 stay zero). */
export async function marketWithPythAdapterIxs(conn: Connection, a: {
  percolator: PublicKey; adapter: PublicKey; dex: PublicKey; mint: PublicKey; creator: PublicKey; creatorToken: PublicKey; feeVault: PublicKey;
  market: PublicKey; adapterCfg: PublicKey; params: MarketParams; feed: PublicKey; feedId: Buffer; maxFeedAge: bigint; maxConfBps: bigint;
}): Promise<TransactionInstruction[]> {
  const [oracleAuth] = deriveOracleAuth(a.adapter, a.adapterCfg);
  return [
    SystemProgram.createAccount({ fromPubkey: a.creator, newAccountPubkey: a.market, lamports: await conn.getMinimumBalanceForRentExemption(MARKET_SIZE), space: MARKET_SIZE, programId: a.percolator }),
    createMarket(a.percolator, { dex: a.dex, market: a.market, mint: a.mint, oracleAuth, creator: a.creator, creatorToken: a.creatorToken, feeVault: a.feeVault, params: a.params }),
    SystemProgram.createAccount({ fromPubkey: a.creator, newAccountPubkey: a.adapterCfg, lamports: await conn.getMinimumBalanceForRentExemption(ADAPTER_CFG_SIZE), space: ADAPTER_CFG_SIZE, programId: a.adapter }),
    adapterInit(a.adapter, { cfg: a.adapterCfg, admin: a.creator, percolator: a.percolator, market: a.market, feed: a.feed, feedType: FEED_TYPE.PYTH_V2,
      maxFeedAge: a.maxFeedAge, maxConfBps: a.maxConfBps, fundingBpsPerStep: 0n, feedId: a.feedId, cfgSigns: true }),
  ];
}

/** SPL token accounts owned by the reward-module PDA (created with fresh keypairs; 2 instructions each). */
export async function rewardTokenAccountIxs(conn: Connection, payer: PublicKey, rewAuth: PublicKey, accts: { key: PublicKey; mint: PublicKey }[]): Promise<TransactionInstruction[]> {
  const rent = await conn.getMinimumBalanceForRentExemption(TOKEN_ACCOUNT_SIZE);
  return accts.flatMap((t) => [
    SystemProgram.createAccount({ fromPubkey: payer, newAccountPubkey: t.key, lamports: rent, space: TOKEN_ACCOUNT_SIZE, programId: TOKEN_PROGRAM_ID }),
    createInitializeAccount3Instruction(t.key, t.mint, rewAuth),
  ]);
}
/** [createAccount(reward cfg), InitReward (cfg signs)] with the same target mint / burn mode / epoch params as `like`. */
export async function rewardCfgIxs(conn: Connection, a: {
  rewardModule: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey; quoteMint: PublicKey; payer: PublicKey; cfg: PublicKey;
  quoteVault: PublicKey; targetEscrow: PublicKey; burnSink?: PublicKey;
  like: Pick<RewardCfg, "targetMint" | "burnMode" | "epochSlots" | "minBatchQuote" | "reserveRateE6">;
}): Promise<TransactionInstruction[]> {
  return [
    SystemProgram.createAccount({ fromPubkey: a.payer, newAccountPubkey: a.cfg, lamports: await conn.getMinimumBalanceForRentExemption(REWARD_CFG_SIZE), space: REWARD_CFG_SIZE, programId: a.rewardModule }),
    rewardInit(a.rewardModule, { cfg: a.cfg, mktAdmin: a.payer, percolator: a.percolator, dex: a.dex, market: a.market, quoteMint: a.quoteMint, quoteVault: a.quoteVault,
      targetMint: a.like.targetMint, targetEscrow: a.targetEscrow, burnSink: a.like.burnMode === 1 ? a.burnSink : undefined, burnMode: a.like.burnMode as 0 | 1,
      epochSlots: a.like.epochSlots, minBatchQuote: a.like.minBatchQuote, reserveRateE6: a.like.reserveRateE6, cfgSigns: true }),
  ];
}
export const rewAuthOf = (rewardModule: PublicKey, cfg: PublicKey) => deriveRewAuth(rewardModule, cfg)[0];
export const oracleAuthOf = (adapter: PublicKey, cfg: PublicKey) => deriveOracleAuth(adapter, cfg)[0];

export interface AmmSlotSpec { symbol: string; marketId: bigint; market: PublicKey; adapterCfg: PublicKey; feed: PublicKey; feedId: Buffer; corrGroup: number; maxInvQty: bigint; maxFillQty: bigint; maxFeedAge: bigint; maxConfBps: bigint }
/** [createAccount(ctx), InitOracleAmm] in the e3e534d / 217e27a form: the ctx signs, no owner is stored (bytes 144..176
 *  stay zero), every slot reads the SAME Pyth account that drives its market (checked against Market.oracleAuth). */
export async function ownerlessPythAmmCtxIxs(conn: Connection, a: { matcher: PublicKey; percolator: PublicKey; payer: PublicKey; ctx: PublicKey; params: OracleAmmParams & { paused?: boolean }; slots: AmmSlotSpec[] }): Promise<TransactionInstruction[]> {
  return [
    SystemProgram.createAccount({ fromPubkey: a.payer, newAccountPubkey: a.ctx, lamports: await conn.getMinimumBalanceForRentExemption(ORACLE_AMM_CTX_SIZE), space: ORACLE_AMM_CTX_SIZE, programId: a.matcher }),
    oracleAmmInit(a.matcher, { ctx: a.ctx, owner: a.payer, percolator: a.percolator, ...a.params, paused: false,
      markets: a.slots.map((s) => ({ marketId: s.marketId, feed: s.feed, feedType: FEED_TYPE.PYTH_V2, feedId: s.feedId, corrGroup: s.corrGroup, market: s.market, adapterCfg: s.adapterCfg,
        maxInvQty: s.maxInvQty, maxFillQty: s.maxFillQty, maxFeedAge: s.maxFeedAge, maxConfBps: s.maxConfBps })) }),
  ];
}

export interface SimResult { ok: boolean; code: number | null; name: string; cu: number; logs: string[] }
/** simulateTransaction without signatures (sigVerify off): what the DEPLOYED program would do right now. Sends nothing. */
export async function simulate(conn: Connection, payer: PublicKey, ixs: TransactionInstruction[], cu = 1_400_000): Promise<SimResult> {
  const tx = new Transaction({ feePayer: payer, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs);
  let r;
  try { r = (await conn.simulateTransaction(tx)).value; }
  catch (e) { return { ok: false, code: null, name: maskSecrets(String((e as Error)?.message ?? e)).replace(/\s+/g, " ").slice(0, 200), cu: 0, logs: [] }; }
  const used = r.unitsConsumed ?? 0, logs = r.logs ?? [];
  if (!r.err) return { ok: true, code: null, name: "OK", cu: used, logs };
  const ie = (r.err as any).InstructionError;
  if (ie && typeof ie[1] === "object" && "Custom" in ie[1]) return { ok: false, code: ie[1].Custom, name: `ix#${ie[0]} ${ie[1].Custom} ${leanErrorName(ie[1].Custom)}`, cu: used, logs };
  return { ok: false, code: null, name: JSON.stringify(r.err), cu: used, logs };
}
/** bytes of the legacy transaction these instructions make (1232 max) */
export function txBytes(payer: PublicKey, ixs: TransactionInstruction[], nSigners: number): number {
  const msg = new Transaction({ feePayer: payer, recentBlockhash: "11111111111111111111111111111111" }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs).compileMessage();
  return msg.serialize().length + 1 + 64 * Math.max(nSigners, msg.header.numRequiredSignatures);
}

/** DEVNET / keeper-less contexts: one cross-checked REAL Pyth push through a market's oracle adapter (post with full
 *  verification when needed, then the permissionless adapter crank). `seedTag` keeps our scratch account apart from the keepers'. */
export function pythCranker(conn: Connection, payer: Keypair, a: { adapter: PublicKey; adapterCfg: PublicKey; percolator: PublicKey; market: PublicKey; feedId: string; symbol: string; shardId?: number; treasuryId?: number; seedTag?: string; log?: (l: string) => void }) {
  let key: string | undefined;
  try { key = fs.readFileSync(process.env.PYTH_KEY_FILE ?? `${HOME}/.pyth`, "utf8").replace(/\s/g, "") || undefined; } catch { key = undefined; }
  const log = (l: string) => (a.log ?? (() => undefined))(maskSecrets(l));
  const src = pythCheckedSource({ feedId: a.feedId, hermes: { apiKey: key, timeoutMs: 8_000 }, exchanges: [coinbaseV2Source({ symbol: a.symbol }), krakenSource({ symbol: a.symbol })], maxDisagreeBps: 50, minExchanges: 1, log });
  const pusher = new PythAdapterPusher({ conn, payer, adapterProgram: a.adapter, adapterCfg: a.adapterCfg, percolator: a.percolator, market: a.market, feedId: a.feedId,
    shardId: a.shardId, treasuryId: a.treasuryId, source: { latest: () => src.latest() }, seedTag: a.seedTag ?? "r5", confirmTimeoutMs: 30_000, log });
  return {
    /** one push; returns the result and the market after it */
    async crank(): Promise<{ sig: string | null; capped: boolean; price: bigint; feedPrice: bigint; market: Market }> {
      for (let i = 0; ; i++) {
        try {
          if ((await src.read(Date.now())) === null || !src.latest()) throw new Error("no cross-checked Pyth price");
          const m0 = parseMarket((await acct(conn, a.market))!), slot = BigInt(await conn.getSlot("confirmed"));
          const r = await pusher.push({ m: m0, slot });
          for (let k = 0; k < 20; k++) { const m1 = parseMarket((await acct(conn, a.market))!); if (m1.lastOracleSlot > m0.lastOracleSlot) return { sig: r.sig, capped: r.capped, price: r.price, feedPrice: r.feedPrice, market: m1 }; await sleep(500); }
          throw new Error("the crank did not move lastOracleSlot");
        } catch (e) { if (i >= 3) throw new Error(maskSecrets(String((e as Error)?.message ?? e)).slice(0, 300)); await sleep(1500); }
      }
    },
    feedPrice: () => src.latest()?.priceE6 ?? null,
    async read() { await src.read(Date.now()); return src.latest(); },
  };
}
