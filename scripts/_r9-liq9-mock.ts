/** DEVNET ONLY test fixture for the round-9 core-upgrade liquidation rehearsal (lean-devnet/6addc73/liq).
 *
 *  A PercolatorVault refuses an OracleAmm ctx with a Custom feed (checkAmmNoCustomFeedLoop), and neither the oracle
 *  adapter nor the matcher hardcodes the Pyth receiver as the feed's owner (both pin the owner of the account they
 *  were initialised with). So the mirror's markets read feedType 1 (PythV2) accounts in the exact PriceUpdateV2 byte
 *  layout, with the real Pyth feed ids, OWNED BY A TINY DEVNET PROGRAM OF OURS (mock_pyth, source
 *  /home/ubuntu/build-tree/mock-pyth/src/lib.rs: the funder writes the bytes). Everything downstream is the production
 *  path: adapter Crank (format / age / conf checks, the core's clamp, funding), the vault-owned OracleAmm reading the same
 *  account, the liquidator's readOracleFeed. Only the price SOURCE is ours.
 *
 *  `pythCranker` here has the interface of scripts/_lean-lib.ts pythCranker, so scripts/_r9-liq9-deploy.ts is
 *  lean-v2-deploy.ts with two substitutions (this cranker, and the feed account). */
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import * as fs from "fs";
import { PRICE_UPDATE_V2_DISC, PYTH_FEED_IDS, adapterCrank, assertCluster, parseMarket, parsePriceUpdateV2, writeSecretFile, type Market } from "../src/lean/index.js";
import { HOME, acct, loadKp, parseUsd, sendTx, sleep } from "./_lean-lib.js";

export const MOCK_PYTH = new PublicKey("DfXeMgWFAVMqXewt1CBSu1wVjXvN79uaj8yvaemQnEcG");
export const MOCK_FEED_SIZE = 200;
export const MOCK_KEY_DIR = process.env.V2_KEY_DIR ?? process.env.R9_KEY_DIR ?? `${HOME}/.config/solana/lean-r9-liq-devnet`;
/** the conf written with every price, bps of the price (BTC / ETH on Pyth: ~2-6 bps) */
export const MOCK_CONF_BPS = BigInt(process.env.MOCK_CONF_BPS ?? "4");
const P0: Record<string, bigint> = { BTC: parseUsd(process.env.MOCK_P0_BTC ?? "50000"), ETH: parseUsd(process.env.MOCK_P0_ETH ?? "1500") };

export function mockFeedKeypair(sym: string): Keypair {
  const p = `${MOCK_KEY_DIR}/mock-feed-${sym}.json`;
  if (fs.existsSync(p)) return loadKp(p);
  const kp = Keypair.generate();
  fs.mkdirSync(MOCK_KEY_DIR, { recursive: true });
  writeSecretFile(p, JSON.stringify(Array.from(kp.secretKey)));
  return kp;
}
export const mockFeedFor = (sym: string): PublicKey => mockFeedKeypair(sym).publicKey;

/** the 133 bytes of a fully verified PriceUpdateV2 (expo -8, as BTC / ETH on Pyth) */
export function mockPythBytes(a: { authority: PublicKey; feedId: string; priceE6: bigint; confE6: bigint; publishTime: bigint; postedSlot: bigint }): Buffer {
  const d = Buffer.alloc(133), price = a.priceE6 * 100n, conf = a.confE6 * 100n;
  d.writeBigUInt64LE(PRICE_UPDATE_V2_DISC, 0);
  a.authority.toBuffer().copy(d, 8);
  d[40] = 1;
  Buffer.from(a.feedId, "hex").copy(d, 41);
  d.writeBigInt64LE(price, 73); d.writeBigUInt64LE(conf, 81); d.writeInt32LE(-8, 89);
  d.writeBigInt64LE(a.publishTime, 93); d.writeBigInt64LE(a.publishTime - 1n, 101);
  d.writeBigInt64LE(price, 109); d.writeBigUInt64LE(conf, 117); d.writeBigUInt64LE(a.postedSlot, 125);
  const back = parsePriceUpdateV2(d);
  if (!back.full || back.priceE6 !== a.priceE6 || back.publishTime !== a.publishTime || back.postedSlot !== a.postedSlot) throw new Error("mockPythBytes: the bytes do not parse back as the PriceUpdateV2 asked for");
  return d;
}
export function mockPythWrite(a: { feed: PublicKey; authority: PublicKey; feedId: string; priceE6: bigint; confE6?: bigint; publishTime: bigint; postedSlot: bigint }): TransactionInstruction {
  const data = mockPythBytes({ ...a, confE6: a.confE6 ?? (a.priceE6 * MOCK_CONF_BPS) / 10_000n });
  return new TransactionInstruction({ programId: MOCK_PYTH, keys: [{ pubkey: a.feed, isSigner: false, isWritable: true }, { pubkey: a.authority, isSigner: true, isWritable: false }], data });
}

/** the CLUSTER clock (the adapter compares publishTime with the Clock sysvar, not with this host's time) */
let clockOff: { off: number; atMs: number } | null = null;
export async function clusterClock(conn: Connection): Promise<{ slot: bigint; unixTs: bigint }> {
  const slot = await conn.getSlot("confirmed");
  if (!clockOff || Date.now() - clockOff.atMs > 20_000) {
    let t: number | null = null;
    for (const s of [slot, slot - 2, slot - 8]) { t = await conn.getBlockTime(s).catch(() => null); if (t) break; }
    if (t) clockOff = { off: t - Math.floor(Date.now() / 1000), atMs: Date.now() };
    else if (!clockOff) throw new Error("no block time from the RPC");
  }
  return { slot: BigInt(slot), unixTs: BigInt(Math.floor(Date.now() / 1000) + clockOff!.off - 1) };
}
export function readMockFeed(b: Buffer): { priceE6: bigint; publishTime: bigint; postedSlot: bigint } {
  const p = parsePriceUpdateV2(b.subarray(0, 134));
  if (p.priceE6 === null) throw new Error("mock feed: no price");
  return { priceE6: p.priceE6, publishTime: p.publishTime, postedSlot: p.postedSlot };
}
/** create the feed account (owned by mock_pyth) with its first write, when it does not exist yet */
export async function ensureMockFeed(conn: Connection, funder: Keypair, sym: string, priceE6?: bigint): Promise<PublicKey> {
  await assertCluster(conn, "devnet");
  const kp = mockFeedKeypair(sym), have = await conn.getAccountInfo(kp.publicKey, "confirmed");
  if (have) { if (!have.owner.equals(MOCK_PYTH)) throw new Error(`${kp.publicKey.toBase58()} is not a mock_pyth account`); return kp.publicKey; }
  const c = await clusterClock(conn), price = priceE6 ?? P0[sym];
  if (!price) throw new Error(`no initial price for ${sym} (MOCK_P0_${sym})`);
  await sendTx(conn, funder, [
    SystemProgram.createAccount({ fromPubkey: funder.publicKey, newAccountPubkey: kp.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(MOCK_FEED_SIZE), space: MOCK_FEED_SIZE, programId: MOCK_PYTH }),
    mockPythWrite({ feed: kp.publicKey, authority: funder.publicKey, feedId: PYTH_FEED_IDS[sym], priceE6: price, publishTime: c.unixTs, postedSlot: c.slot }),
  ], [kp]);
  return kp.publicKey;
}

/** Drop-in for scripts/_lean-lib.ts pythCranker: the price is what the mock feed holds (the initial price before it exists). */
export function pythCranker(conn: Connection, payer: Keypair, a: { adapter: PublicKey; adapterCfg: PublicKey; percolator: PublicKey; market: PublicKey; feedId: string; symbol: string; shardId?: number; treasuryId?: number; seedTag?: string; log?: (l: string) => void }) {
  const sym = Object.keys(PYTH_FEED_IDS).find((k) => PYTH_FEED_IDS[k] === a.feedId) ?? a.symbol;
  let last: bigint | null = null;
  const feedPrice = async () => { const feed = await ensureMockFeed(conn, payer, sym); last = readMockFeed((await acct(conn, feed))!).priceE6; return { feed, priceE6: last }; };
  return {
    async crank(): Promise<{ sig: string | null; capped: boolean; price: bigint; feedPrice: bigint; market: Market }> {
      for (let i = 0; ; i++) {
        try {
          const { feed, priceE6 } = await feedPrice(), m0 = parseMarket((await acct(conn, a.market))!), c = await clusterClock(conn);
          const sig = await sendTx(conn, payer, [mockPythWrite({ feed, authority: payer.publicKey, feedId: a.feedId, priceE6, publishTime: c.unixTs, postedSlot: c.slot }),
            adapterCrank(a.adapter, { cfg: a.adapterCfg, market: a.market, feed, percolator: a.percolator })]);
          for (let k = 0; k < 20; k++) { const m1 = parseMarket((await acct(conn, a.market))!); if (m1.lastOracleSlot > m0.lastOracleSlot) return { sig, capped: m1.markPrice !== priceE6, price: m1.markPrice, feedPrice: priceE6, market: m1 }; await sleep(500); }
          throw new Error("the crank did not move lastOracleSlot");
        } catch (e) { if (i >= 3) throw e; await sleep(1500); }
      }
    },
    feedPrice: () => last,
    async read() { const r = await feedPrice(); return { priceE6: r.priceE6 }; },
  };
}
export { ComputeBudgetProgram, Transaction };
