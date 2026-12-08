/**
 * REAL Pyth prices for the percolator-lean `oracle_adapter` (feedType 1 = PythV2), with zero extra dependencies.
 *
 *   Hermes (off-chain, free)  ->  accumulator update ("PNAU": one Wormhole VAA + one merkle proof per feed)
 *   Wormhole receiver (HDwc…) ->  encoded-VAA account: init + write + verify_encoded_vaa_v1 (ALL guardian signatures)
 *   Pyth push oracle (pythW…) ->  update_price_feed: CPIs the receiver's post_update and stores the result in the
 *                                 PERSISTENT price-feed account PDA [shardId u16 LE, feedId] (owner = the receiver
 *                                 rec5…, verification_level = Full), so the adapter's pinned feed account never changes
 *   oracle_adapter            ->  Crank reads that account (PythOff offsets), clamps, and CPIs percolator UpdateOracle
 *
 * The builders below are hand-rolled from the published IDLs of @pythnetwork/pyth-solana-receiver 0.8.2
 * (pyth_push_oracle, pyth_solana_receiver, wormhole_core_bridge_solana; Anchor "global:<snake_case>" discriminators)
 * and proven against the deployed programs on devnet by scripts/_lean-pyth-devnet.ts. The three program ids are the same
 * on devnet and mainnet. Anyone may post a (newer) verified update to a price-feed account and anyone may crank the
 * adapter: the keeper is only the party that pays to do it lazily.
 *
 * Secrets: the Hermes key is only ever sent as an `Authorization: Bearer` header; maskPythSecrets() strips it (and RPC
 * api keys) from anything that is logged.
 */
import { createHash } from "crypto";
import { AccountMeta, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { BPS_DEN, MAX_PRICE, PythOff } from "./constants.js";
import { V2_REV_CAPS, type V2Rev } from "./abi.js";

export const PYTH_RECEIVER_PROGRAM_ID = new PublicKey("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
export const PYTH_PUSH_ORACLE_PROGRAM_ID = new PublicKey("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT");
export const PYTH_WORMHOLE_PROGRAM_ID = new PublicKey("HDwcJBJXjL9FpJ7UBsYBtaDjsBUhuLCUYoz3zr8SWWaQ");
export const HERMES_URL = "https://hermes.pyth.network";
/** Pyth price feed ids (hex, no 0x) — verified against Hermes /v2/price_feeds. */
export const PYTH_FEED_IDS: Record<string, string> = {
  BTC: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
  ETH: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
};
/** Our own push-oracle shard: price-feed accounts nobody else writes by default (shard 0 = Pyth's sponsored feeds). */
export const DEFAULT_PYTH_SHARD_ID = 7;
/** Receiver treasury the (currently zero) update fee goes to; id 7 exists and is rent-exempt on devnet and mainnet. */
export const DEFAULT_PYTH_TREASURY_ID = 7;
/** Anchor discriminator of a PriceUpdateV2 account, as the adapter compares it (u64 LE). */
export const PRICE_UPDATE_V2_DISC = 0xcdf47e9d6323f122n;
/** Header of a Wormhole EncodedVaa account: disc 8 + status 1 + write_authority 32 + version 1 + vec len 4. */
export const ENCODED_VAA_HEADER = 46;
export const PRICE_UPDATE_V2_SIZE = 134;
/** Compute budgets (measured on devnet with a 3-signature VAA, see scripts/_lean-pyth-devnet.ts; generous margins). */
export const PYTH_POST_CU = { base: 30_000, verifyPerSignature: 35_000, updatePriceFeed: 60_000, adapterCrank: 40_000 };

/** Strip RPC api keys and Bearer tokens from anything that is logged. */
export function maskPythSecrets(s: unknown): string {
  return String(s).replace(/api-key=[^&\s"')]+/gi, "api-key=***").replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer ***");
}

const disc = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
const hexId = (id: string | Buffer): Buffer => {
  const b = Buffer.isBuffer(id) ? id : Buffer.from(id.replace(/^0x/, ""), "hex");
  if (b.length !== 32) throw new Error(`pyth feed id must be 32 bytes, got ${b.length}`);
  return b;
};
const u16le = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32le = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });

// ---------------------------------------------------------------- PDAs
/** The persistent push-oracle price-feed account for (shard, feed): owner = the Pyth receiver. */
export function derivePythPriceFeedAccount(shardId: number, feedId: string | Buffer, pushOracle = PYTH_PUSH_ORACLE_PROGRAM_ID): PublicKey {
  if (!Number.isInteger(shardId) || shardId < 0 || shardId > 0xffff) throw new RangeError(`shardId must be a u16, got ${shardId}`);
  return PublicKey.findProgramAddressSync([u16le(shardId), hexId(feedId)], pushOracle)[0];
}
export function derivePythGuardianSet(index: number, wormhole = PYTH_WORMHOLE_PROGRAM_ID): PublicKey {
  const b = Buffer.alloc(4); b.writeUInt32BE(index);
  return PublicKey.findProgramAddressSync([Buffer.from("GuardianSet"), b], wormhole)[0];
}
export const derivePythConfig = (receiver = PYTH_RECEIVER_PROGRAM_ID) => PublicKey.findProgramAddressSync([Buffer.from("config")], receiver)[0];
export const derivePythTreasury = (id: number, receiver = PYTH_RECEIVER_PROGRAM_ID) => PublicKey.findProgramAddressSync([Buffer.from("treasury"), Buffer.from([id])], receiver)[0];

// ---------------------------------------------------------------- accumulator update ("PNAU")
export interface PythFeedUpdate {
  feedId: Buffer;
  /** the 85-byte PriceFeedMessage (merkle leaf) and its proof path (20-byte nodes) */
  message: Buffer; proof: Buffer[];
  price: bigint; conf: bigint; expo: number; publishTime: bigint; prevPublishTime: bigint;
  /** price / conf scaled to E6 exactly like the adapter (floor); null when the adapter would reject the value */
  priceE6: bigint | null; confE6: bigint | null;
}
export interface PythAccumulatorUpdate {
  vaa: Buffer; guardianSetIndex: number; numSignatures: number; updates: PythFeedUpdate[];
}
/** Scale a non-negative Pyth value with exponent `expo` to E6 the way OracleAdapter.lean does (floor). Throws on an exponent the adapter rejects. */
export function pythScaleE6(v: bigint, expo: number): bigint {
  if (expo < 0) {
    const n = -expo;
    if (n > 18) throw new RangeError(`pyth exponent ${expo} is not supported by the adapter`);
    return n >= 6 ? v / 10n ** BigInt(n - 6) : v * 10n ** BigInt(6 - n);
  }
  if (expo > 6) throw new RangeError(`pyth exponent ${expo} is not supported by the adapter`);
  return v * 10n ** BigInt(expo + 6);
}
/** Parse a Hermes binary update (accumulator format v1, WormholeMerkle proof). Throws on anything else. */
export function parsePythAccumulatorUpdate(b: Buffer): PythAccumulatorUpdate {
  if (b.length < 12 || b.subarray(0, 4).toString("latin1") !== "PNAU") throw new Error("not a Pyth accumulator update (PNAU)");
  if (b[4] !== 1) throw new Error(`unsupported accumulator major version ${b[4]}`);
  let o = 7 + b[6];
  if (b[o++] !== 0) throw new Error("unsupported accumulator proof type (expected WormholeMerkle)");
  const need = (n: number) => { if (o + n > b.length) throw new Error("truncated accumulator update"); };
  need(2); const vaaLen = b.readUInt16BE(o); o += 2;
  need(vaaLen); const vaa = Buffer.from(b.subarray(o, o + vaaLen)); o += vaaLen;
  if (vaa.length < 6 || vaa[0] !== 1) throw new Error("unsupported VAA version");
  need(1); const n = b[o++];
  const updates: PythFeedUpdate[] = [];
  for (let i = 0; i < n; i++) {
    need(2); const ml = b.readUInt16BE(o); o += 2;
    need(ml); const message = Buffer.from(b.subarray(o, o + ml)); o += ml;
    need(1); const np = b[o++];
    need(20 * np);
    const proof: Buffer[] = [];
    for (let k = 0; k < np; k++) { proof.push(Buffer.from(b.subarray(o, o + 20))); o += 20; }
    if (message[0] !== 0 || message.length < 85) continue; // not a PriceFeedMessage (e.g. TWAP): ignore
    const price = message.readBigInt64BE(33), conf = message.readBigUInt64BE(41), expo = message.readInt32BE(49);
    let priceE6: bigint | null = null, confE6: bigint | null = null;
    try { if (price > 0n) { const p = pythScaleE6(price, expo); if (p > 0n && p <= MAX_PRICE) { priceE6 = p; confE6 = pythScaleE6(conf, expo); } } } catch { /* adapter would reject */ }
    updates.push({ feedId: Buffer.from(message.subarray(1, 33)), message, proof, price, conf, expo,
      publishTime: message.readBigInt64BE(53), prevPublishTime: message.readBigInt64BE(61), priceE6, confE6 });
  }
  return { vaa, guardianSetIndex: vaa.readUInt32BE(1), numSignatures: vaa[5], updates };
}
/** Keep only the first `n` guardian signatures of a VAA (what post_update_atomic needs to fit one transaction). */
export function trimVaaSignatures(vaa: Buffer, n: number): Buffer {
  const cur = vaa[5];
  if (n > cur) throw new Error(`VAA has ${cur} signatures, cannot keep ${n}`);
  const out = Buffer.concat([vaa.subarray(0, 6 + n * 66), vaa.subarray(6 + cur * 66)]);
  out[5] = n;
  return out;
}

export interface HermesOptions {
  /** Hermes API key (sent as `Authorization: Bearer`); omit for the public endpoint */
  apiKey?: string; url?: string; timeoutMs?: number; fetchFn?: typeof fetch;
}
/** Latest update for `feedIds` (one VAA covering all of them). Never logs or throws the key. */
export async function fetchHermesLatest(feedIds: (string | Buffer)[], o: HermesOptions = {}): Promise<{ binary: Buffer; update: PythAccumulatorUpdate; fetchedMs: number }> {
  const q = feedIds.map((f) => `ids[]=0x${hexId(f).toString("hex")}`).join("&");
  const f = o.fetchFn ?? fetch;
  let res: Response;
  try {
    res = await f(`${o.url ?? HERMES_URL}/v2/updates/price/latest?${q}&encoding=base64&parsed=false`, {
      headers: { Accept: "application/json", ...(o.apiKey ? { Authorization: `Bearer ${o.apiKey}` } : {}) },
      signal: AbortSignal.timeout(o.timeoutMs ?? 4_000),
    });
  } catch (e) { throw new Error(`hermes: ${maskPythSecrets((e as Error)?.message ?? e)}`); }
  if (!res.ok) throw new Error(`hermes: HTTP ${res.status}`);
  const j: any = await res.json();
  const data = j?.binary?.data;
  if (!Array.isArray(data) || data.length !== 1 || typeof data[0] !== "string") throw new Error("hermes: unexpected response shape");
  const binary = Buffer.from(data[0], "base64");
  const update = parsePythAccumulatorUpdate(binary);
  for (const id of feedIds) if (!update.updates.some((u) => u.feedId.equals(hexId(id)))) throw new Error(`hermes: update is missing feed ${hexId(id).toString("hex").slice(0, 12)}…`);
  return { binary, update, fetchedMs: Date.now() };
}

// ---------------------------------------------------------------- instructions
const merkleArgs = (u: Pick<PythFeedUpdate, "message" | "proof">) => Buffer.concat([u32le(u.message.length), u.message, u32le(u.proof.length), ...u.proof]);

/** The deterministic encoded-VAA scratch account of `payer` (createAccountWithSeed: no extra signer). */
export async function encodedVaaAddress(payer: PublicKey, seed = "pyth-vaa", wormhole = PYTH_WORMHOLE_PROGRAM_ID): Promise<PublicKey> {
  return PublicKey.createWithSeed(payer, seed, wormhole);
}
/** UPPER BOUND of the rent-exempt minimum for `space` bytes ((128 + space) x 6960, the classic rate; devnet and mainnet
 *  charged (128 + space) x 5080 when this was written). Only a fallback for the scratch account, whose lamports all come
 *  back on close: pass `rentLamports` from getMinimumBalanceForRentExemption to fund it exactly. */
export const rentExemptLamports = (space: number) => (128 + space) * 6960;

/**
 * What sits at the scratch address right now. The address is public (payer + seed), so ANYONE can send lamports to it:
 *   empty      no account                                        -> createAccountWithSeed
 *   stranded   owned by the Wormhole program (a failed push)     -> close_encoded_vaa first, then create
 *   prefunded  System-owned, no data (a third party funded it)   -> top up to rent + AllocateWithSeed (createAccount
 *              would fail with "already in use", and close_encoded_vaa cannot close a System-owned account)
 *   foreign    anything else. Only the base signer (the payer) can allocate / assign this address, so this should be
 *              impossible: never touched, posting is refused.
 */
export type PythScratchState =
  | { kind: "empty" }
  | { kind: "stranded" }
  | { kind: "prefunded"; lamports: number }
  | { kind: "foreign"; owner: PublicKey; dataLen: number };
export function classifyPythScratch(info: { owner: PublicKey; lamports: number; data: { length: number } } | null | undefined, wormhole = PYTH_WORMHOLE_PROGRAM_ID): PythScratchState {
  if (!info) return { kind: "empty" };
  if (info.owner.equals(wormhole)) return { kind: "stranded" };
  if (info.owner.equals(SystemProgram.programId) && info.data.length === 0) return { kind: "prefunded", lamports: info.lamports };
  return { kind: "foreign", owner: info.owner, dataLen: info.data.length };
}

export function wormholeInitEncodedVaa(a: { writeAuthority: PublicKey; encodedVaa: PublicKey }, wormhole = PYTH_WORMHOLE_PROGRAM_ID) {
  return new TransactionInstruction({ programId: wormhole, keys: [r(a.writeAuthority, true), w(a.encodedVaa)], data: disc("init_encoded_vaa") });
}
export function wormholeWriteEncodedVaa(a: { writeAuthority: PublicKey; encodedVaa: PublicKey; index: number; data: Buffer }, wormhole = PYTH_WORMHOLE_PROGRAM_ID) {
  return new TransactionInstruction({ programId: wormhole, keys: [r(a.writeAuthority, true), w(a.encodedVaa)],
    data: Buffer.concat([disc("write_encoded_vaa"), u32le(a.index), u32le(a.data.length), a.data]) });
}
export function wormholeVerifyEncodedVaaV1(a: { writeAuthority: PublicKey; encodedVaa: PublicKey; guardianSetIndex: number }, wormhole = PYTH_WORMHOLE_PROGRAM_ID) {
  return new TransactionInstruction({ programId: wormhole, keys: [r(a.writeAuthority, true), w(a.encodedVaa), r(derivePythGuardianSet(a.guardianSetIndex, wormhole))], data: disc("verify_encoded_vaa_v1") });
}
export function wormholeCloseEncodedVaa(a: { writeAuthority: PublicKey; encodedVaa: PublicKey }, wormhole = PYTH_WORMHOLE_PROGRAM_ID) {
  return new TransactionInstruction({ programId: wormhole, keys: [w(a.writeAuthority, true), w(a.encodedVaa)], data: disc("close_encoded_vaa") });
}
/** Pyth push oracle `update_price_feed`: verified encoded VAA + merkle proof -> the persistent (shard, feed) account. Permissionless. */
export function pythUpdatePriceFeed(a: {
  payer: PublicKey; encodedVaa: PublicKey; update: Pick<PythFeedUpdate, "message" | "proof" | "feedId">; shardId?: number; treasuryId?: number;
}) {
  const shard = a.shardId ?? DEFAULT_PYTH_SHARD_ID, treasury = a.treasuryId ?? DEFAULT_PYTH_TREASURY_ID;
  const keys = [w(a.payer, true), r(PYTH_RECEIVER_PROGRAM_ID), r(a.encodedVaa), r(derivePythConfig()), w(derivePythTreasury(treasury)),
    w(derivePythPriceFeedAccount(shard, a.update.feedId)), r(SystemProgram.programId)];
  return new TransactionInstruction({ programId: PYTH_PUSH_ORACLE_PROGRAM_ID, keys,
    data: Buffer.concat([disc("update_price_feed"), merkleArgs(a.update), Buffer.from([treasury]), u16le(shard), a.update.feedId]) });
}
/** Pyth receiver `post_update_atomic` (PARTIAL verification: only the signatures that fit one transaction) into a
 *  keypair account. The adapter REJECTS such an account unless it happens to be Full — used by the negative test. */
export function pythPostUpdateAtomic(a: {
  payer: PublicKey; priceUpdateAccount: PublicKey; vaa: Buffer; update: Pick<PythFeedUpdate, "message" | "proof">; treasuryId?: number;
}) {
  const treasury = a.treasuryId ?? DEFAULT_PYTH_TREASURY_ID;
  const keys = [w(a.payer, true), r(derivePythGuardianSet(a.vaa.readUInt32BE(1))), r(derivePythConfig()), w(derivePythTreasury(treasury)),
    w(a.priceUpdateAccount, true), r(SystemProgram.programId), r(a.payer, true)];
  return new TransactionInstruction({ programId: PYTH_RECEIVER_PROGRAM_ID, keys,
    data: Buffer.concat([disc("post_update_atomic"), u32le(a.vaa.length), a.vaa, merkleArgs(a.update), Buffer.from([treasury])]) });
}

export interface PythPostPlan {
  encodedVaa: PublicKey;
  /** [close a stranded account] + create with seed (or, for a pre-funded address: [top-up transfer] + AllocateWithSeed) + init + write chunk(s) */
  open: TransactionInstruction[];
  /** verify_encoded_vaa_v1 + one update_price_feed per feed */
  verifyAndUpdate: TransactionInstruction[];
  /** close_encoded_vaa: the scratch account's rent goes back to the payer */
  close: TransactionInstruction;
  /** compute units to budget for open + verifyAndUpdate + close */
  computeUnits: number;
  rentLamports: number;
}
/**
 * Instructions that post `update` (FULL verification) into the persistent price-feed accounts of `feeds`.
 * Run them in order; `open` .. `close` in ONE transaction is atomic (nothing can be stranded). When they are split
 * across transactions and a later one fails, the scratch account stays behind: pass `scratchState` (classifyPythScratch
 * of the account the caller just read) on the next plan to reclaim it first. The same option handles a scratch address
 * that a third party pre-funded (see PythScratchState). `closeFirst: true` is the old spelling of { kind: "stranded" }.
 * The account creation (create / allocate) is always followed directly by init_encoded_vaa: keep them in ONE transaction.
 */
export async function planPythPost(a: {
  payer: PublicKey; update: PythAccumulatorUpdate; feeds: (string | Buffer)[]; shardId?: number; treasuryId?: number;
  seed?: string; closeFirst?: boolean; scratchState?: PythScratchState; writeChunk?: number; rentLamports?: number;
}): Promise<PythPostPlan> {
  const encodedVaa = await encodedVaaAddress(a.payer, a.seed);
  const seed = a.seed ?? "pyth-vaa", vaa = a.update.vaa, space = ENCODED_VAA_HEADER + vaa.length, rentLamports = a.rentLamports ?? rentExemptLamports(space);
  const auth = { writeAuthority: a.payer, encodedVaa };
  const open: TransactionInstruction[] = [];
  const st: PythScratchState = a.scratchState ?? (a.closeFirst ? { kind: "stranded" } : { kind: "empty" });
  if (st.kind === "foreign") throw new Error(`planPythPost: REFUSING to use the scratch account ${encodedVaa.toBase58()}: it is owned by ${st.owner.toBase58()} with ${st.dataLen} bytes of data (neither a Wormhole encoded VAA nor a plain pre-funded System account)`);
  if (st.kind === "prefunded") {
    // somebody sent lamports to the (public) address: createAccountWithSeed would fail forever. Take the account over:
    // top it up to rent exemption, then System AllocateWithSeed = allocate + assign to the Wormhole program (base signer =
    // payer). The sender's lamports come back to the payer with the rent when the account is closed.
    const missing = Math.max(0, rentLamports - st.lamports);
    if (missing > 0) open.push(SystemProgram.transfer({ fromPubkey: a.payer, toPubkey: encodedVaa, lamports: missing }));
    open.push(SystemProgram.allocate({ accountPubkey: encodedVaa, basePubkey: a.payer, seed, space, programId: PYTH_WORMHOLE_PROGRAM_ID }));
  } else {
    if (st.kind === "stranded") open.push(wormholeCloseEncodedVaa(auth));
    open.push(SystemProgram.createAccountWithSeed({ fromPubkey: a.payer, basePubkey: a.payer, seed, newAccountPubkey: encodedVaa, lamports: rentLamports, space, programId: PYTH_WORMHOLE_PROGRAM_ID }));
  }
  open.push(wormholeInitEncodedVaa(auth));
  const chunk = a.writeChunk ?? 700;
  for (let i = 0; i < vaa.length; i += chunk) open.push(wormholeWriteEncodedVaa({ ...auth, index: i, data: vaa.subarray(i, i + chunk) }));
  const verifyAndUpdate = [wormholeVerifyEncodedVaaV1({ ...auth, guardianSetIndex: a.update.guardianSetIndex })];
  for (const f of a.feeds) {
    const u = a.update.updates.find((x) => x.feedId.equals(hexId(f)));
    if (!u) throw new Error(`planPythPost: the update has no feed ${hexId(f).toString("hex").slice(0, 12)}…`);
    verifyAndUpdate.push(pythUpdatePriceFeed({ payer: a.payer, encodedVaa, update: u, shardId: a.shardId, treasuryId: a.treasuryId }));
  }
  const computeUnits = PYTH_POST_CU.base + PYTH_POST_CU.verifyPerSignature * a.update.numSignatures + PYTH_POST_CU.updatePriceFeed * a.feeds.length;
  return { encodedVaa, open, verifyAndUpdate, close: wormholeCloseEncodedVaa(auth), computeUnits, rentLamports };
}

// ---------------------------------------------------------------- PriceUpdateV2 account
export interface PriceUpdateV2 {
  writeAuthority: PublicKey;
  /** true = VerificationLevel::Full (what the adapter requires); false = Partial { numSignatures } */
  full: boolean; numSignatures: number | null;
  feedId: Buffer; price: bigint; conf: bigint; expo: number; publishTime: bigint; prevPublishTime: bigint; emaPrice: bigint; emaConf: bigint; postedSlot: bigint;
  priceE6: bigint | null; confE6: bigint | null;
}
/** Decode a receiver-owned PriceUpdateV2 account (Borsh: the Partial variant is one byte longer than Full). */
export function parsePriceUpdateV2(d: Buffer): PriceUpdateV2 {
  if (d.length < PythOff.minSize || d.readBigUInt64LE(0) !== PRICE_UPDATE_V2_DISC) throw new Error("not a PriceUpdateV2 account");
  const tag = d[40];
  if (tag !== 0 && tag !== 1) throw new Error(`PriceUpdateV2: unknown verification level ${tag}`);
  const full = tag === 1, o = full ? 41 : 42;
  const price = d.readBigInt64LE(o + 32), conf = d.readBigUInt64LE(o + 40), expo = d.readInt32LE(o + 48);
  let priceE6: bigint | null = null, confE6: bigint | null = null;
  try { if (price > 0n) { const p = pythScaleE6(price, expo); if (p > 0n && p <= MAX_PRICE) { priceE6 = p; confE6 = pythScaleE6(conf, expo); } } } catch { /* adapter would reject */ }
  return { writeAuthority: new PublicKey(d.subarray(8, 40)), full, numSignatures: full ? null : d[41], feedId: Buffer.from(d.subarray(o, o + 32)),
    price, conf, expo, publishTime: d.readBigInt64LE(o + 52), prevPublishTime: d.readBigInt64LE(o + 60), emaPrice: d.readBigInt64LE(o + 68), emaConf: d.readBigUInt64LE(o + 76),
    postedSlot: d.readBigUInt64LE(o + 84), priceE6, confE6 };
}

// ---------------------------------------------------------------- adapter crank predictor
/**
 * Pure mirror of OracleAdapter.lean `computeCrankStep` (9431d62): the mark an adapter Crank will push.
 *   empty market (no OI, no raw basis)  -> snaps to the feed price
 *   otherwise                           -> moves toward it by at most floor(mark * effMaxMove / 10000), where effMaxMove is
 *                                          HALVED when the crank lands exactly one slot after the previous oracle update
 * `fundBps` = the adapter's fundingBpsPerStep. What becomes of it depends on the revision:
 *   `rev` absent / "06b4f17" (r4 and v2 up to 06b4f17; handleCrank zeroes fundBps when Market.fundingCfg != 0 — pass
 *      fundBps 0 for such a market, as before): fundE6 = min(floor(mark * fundBps / 1e4), maxAllowed - step);
 *   `rev` "08abab6" (computeCrankStep :605-638): funding ONLY with `fundingCfg` != 0, and
 *      fundE6 = min(floor(mark * fundBps / 1e4), floor(mark * maxFund8hBps * 100 * min(dt, 720000) / (1e6 * 72000)),
 *      maxAllowed - step), dt = landingSlot - lastOracleSlot; a funding of 0 carries sign 0.
 * fundSign 0 = the LONG side pays (mark above the feed), 1 = the SHORT side pays: always the direction of this crank's
 * price step. No funding on an empty market, at mark == feed, or when the step used the whole clamp.
 */
export function adapterCrankStep(a: {
  mark: bigint; feedPrice: bigint; maxMoveBps: bigint; landingSlot: bigint; lastOracleSlot: bigint; isEmpty: boolean; fundBps?: bigint;
  /** v2 revision of the adapter (abi.ts V2Rev; 8dc1bbe runs the 08abab6 adapter ELF); absent = the pre-08abab6 rule */
  rev?: V2Rev;
  /** Market.fundingCfg — read only with rev "08abab6" (default 0 = the market has no cap: no funding) */
  fundingCfg?: bigint;
}): { price: bigint; step: bigint; maxAllowed: bigint; fundSign: 0 | 1; fundE6: bigint } {
  if (a.isEmpty) return { price: a.feedPrice, step: 0n, maxAllowed: 0n, fundSign: 0, fundE6: 0n };
  const eff = a.landingSlot === a.lastOracleSlot + 1n && a.maxMoveBps > 1n ? a.maxMoveBps >> 1n : a.maxMoveBps;
  const maxAllowed = (a.mark * eff) / BPS_DEN;
  let price: bigint, step: bigint;
  if (a.feedPrice >= a.mark) { const raw = a.feedPrice - a.mark; step = raw < maxAllowed ? raw : maxAllowed; price = a.mark + step; }
  else { const raw = a.mark - a.feedPrice; step = raw < maxAllowed ? raw : maxAllowed; if (a.mark > step) price = a.mark - step; else { price = 1n; step = a.mark - 1n; } }
  const rem = maxAllowed >= step ? maxAllowed - step : 0n, fundBps = a.fundBps ?? 0n;
  if (a.rev !== undefined && V2_REV_CAPS[a.rev].adapterFunding === "capped") {
    const cfg = a.fundingCfg ?? 0n;
    if (cfg !== 0n && fundBps > 0n && a.feedPrice !== a.mark && rem > 0n) {
      const maxFundE6 = ((cfg >> 32n) & 0xffffn) * 100n;
      const dt = a.landingSlot > a.lastOracleSlot ? a.landingSlot - a.lastOracleSlot : 0n, dtCap = dt < 720_000n ? dt : 720_000n;
      const byRate = dtCap === 0n ? 0n : (a.mark * (maxFundE6 * dtCap)) / (1_000_000n * 72_000n);
      const cap = byRate < rem ? byRate : rem, rawF = (a.mark * fundBps) / BPS_DEN, f = rawF < cap ? rawF : cap;
      if (f > 0n) return { price, step, maxAllowed, fundSign: a.mark > a.feedPrice ? 0 : 1, fundE6: f };
    }
    return { price, step, maxAllowed, fundSign: 0, fundE6: 0n };
  }
  if (a.feedPrice !== a.mark && rem > 0n && fundBps > 0n) {
    const rawF = (a.mark * fundBps) / BPS_DEN;
    return { price, step, maxAllowed, fundSign: a.mark > a.feedPrice ? 0 : 1, fundE6: rawF < rem ? rawF : rem };
  }
  return { price, step, maxAllowed, fundSign: 0, fundE6: 0n };
}
/** Would the adapter accept this PriceUpdateV2 at cluster time `unixTs` / `slot`? Returns the on-chain error code it would fail with, or null. */
export function adapterPythReject(p: PriceUpdateV2, c: { unixTs: bigint; slot: bigint; maxFeedAge: bigint; maxConfBps: bigint; feedId?: Buffer }): number | null {
  if (!p.full) return 304;
  if (c.feedId && !p.feedId.equals(c.feedId)) return 305;
  if (p.price <= 0n) return 304;
  const fresh = p.publishTime >= 0n && ((c.unixTs >= p.publishTime && c.unixTs - p.publishTime <= c.maxFeedAge) || (p.publishTime > c.unixTs && p.publishTime - c.unixTs <= 30n)) && p.postedSlot <= c.slot;
  if (!fresh) return 300;
  if (p.priceE6 === null || p.confE6 === null) return 103;
  if (p.confE6 > (p.priceE6 * c.maxConfBps) / BPS_DEN) return 301;
  return null;
}
