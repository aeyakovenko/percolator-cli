// Proof: the Pyth encoded-VAA scratch account is a deterministic createWithSeed address
//   scratch = createWithSeed(payer, "pv-<feedId12>", PYTH_WORMHOLE_PROGRAM_ID)
// so anyone can fund it with the rent-exempt minimum before the keeper's first post. PythAdapterPusher then sees a
// non-empty account, calls it "stranded" and emits close_encoded_vaa for it. But close_encoded_vaa
// requires an EncodedVaa account OWNED BY the Wormhole program; a plain system-owned account (what a
// transfer creates) fails with AccountOwnedByWrongProgram (0x7d4). Even without the close, the
// SystemProgram's createAccountWithSeed rejects a pre-funded address ("already in use"). A rent-exempt-minimum pre-fund
// therefore stops every Pyth post (and the adapter crank / AMM feed write behind it) until the
// operator recovers the address by hand.
//
// The proof simulates only the two EXTERNAL programs' account rules (SystemProgram create/transfer,
// Wormhole init/write/verify/close) and runs the real PythAdapterPusher / planPythPost / packInOrder
// against them. It is hermetic: no validator, no network, no real keys.
//
//   marked (green while the flaw is open):
//     corepack pnpm exec tsx --test tests/security/pyth-scratch-prefund.security.test.ts
//   bare (fails on its assertion until the fix):
//     LYBER_RAW=1 corepack pnpm exec tsx --test tests/security/pyth-scratch-prefund.security.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "crypto";
import * as fs from "fs";
import { Connection, Keypair, PublicKey, SystemInstruction, SystemProgram, Transaction } from "@solana/web3.js";
import { PythAdapterPusher } from "../../src/lean/pyth-keeper.js";
import { adapterInit, deriveOracleAuth } from "../../src/lean/instructions.js";
import { parseMarket } from "../../src/lean/parsers.js";
import {
  derivePythPriceFeedAccount, encodedVaaAddress, parsePythAccumulatorUpdate, PYTH_FEED_IDS,
  PYTH_PUSH_ORACLE_PROGRAM_ID, PYTH_RECEIVER_PROGRAM_ID, PYTH_WORMHOLE_PROGRAM_ID,
} from "../../src/lean/pyth.js";
import { ADAPTER_CFG_SIZE, AdapterOff, FEED_TYPE, MAGIC, MARKET_SIZE, MktOff } from "../../src/lean/constants.js";

const proof = (title: string, body: (t: any) => Promise<void> | void) =>
  test(title, async (t) => {
    const outcome = await Promise.resolve().then(() => body(t)).then(() => "passed", (error: unknown) => error);
    if (outcome !== "passed" && (process.env.LYBER_RAW || !(outcome instanceof assert.AssertionError))) throw outcome;
    if (process.env.LYBER_RAW) return;
    assert.notEqual(outcome, "passed", `${title}: the flaw is fixed. Replace proof( with test( and keep it.`);
  });

const FX = JSON.parse(fs.readFileSync(new URL("../lean/fixtures/pyth-real.json", import.meta.url), "utf8"));
const upd = parsePythAccumulatorUpdate(Buffer.from(FX.hermesBinary, "base64"));
const BTC = PYTH_FEED_IDS.BTC;
const feedAccount = derivePythPriceFeedAccount(7, BTC);
const disc = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8).toString("hex");
const D = { init: disc("init_encoded_vaa"), write: disc("write_encoded_vaa"), verify: disc("verify_encoded_vaa_v1"), close: disc("close_encoded_vaa") };

function fakeCfg(adapter: PublicKey, cfgKey: PublicKey, market: PublicKey, perc: PublicKey): Buffer {
  const ix = adapterInit(adapter, { cfg: cfgKey, admin: PublicKey.default, percolator: perc, market, feed: feedAccount, feedType: FEED_TYPE.PYTH_V2,
    maxFeedAge: 60n, maxConfBps: 50n, fundingBpsPerStep: 0n, feedId: Buffer.from(BTC, "hex") });
  const b = Buffer.alloc(ADAPTER_CFG_SIZE), A = AdapterOff;
  b.writeUInt32LE(MAGIC.ADAPTER, A.magic); b[A.pdaBump] = ix.data[1]; b[A.feedType] = ix.data[2]; b[A.flags] = 2;
  perc.toBuffer().copy(b, A.percProg); market.toBuffer().copy(b, A.market); ix.keys[4].pubkey.toBuffer().copy(b, A.feedAccount);
  b.writeBigUInt64LE(60n, A.maxFeedAge); b.writeBigUInt64LE(50n, A.maxConfBps); PYTH_RECEIVER_PROGRAM_ID.toBuffer().copy(b, A.feedOwner); ix.data.subarray(28, 60).copy(b, A.feedId);
  return b;
}
function fakeMarket(oracleAuth: PublicKey): Buffer {
  const b = Buffer.alloc(MARKET_SIZE);
  b.writeUInt32LE(MAGIC.MARKET, 0);
  oracleAuth.toBuffer().copy(b, MktOff.oracleAuth);
  b.writeBigUInt64LE(60_000_000_000n, MktOff.markPrice); b.writeBigUInt64LE(1n, MktOff.lastOracleSlot);
  b.writeBigUInt64LE(9_000n, MktOff.maxStaleness); b.writeBigUInt64LE(100n, MktOff.maxMoveBps);
  b.writeBigUInt64LE(3_000n, MktOff.oiLong); b.writeBigUInt64LE(3_000n, MktOff.oiShort);
  return b;
}

type Acct = { lamports: number; owner: PublicKey; data: Buffer; initialized?: boolean; verified?: boolean; writeAuthority?: string };

/** The external programs' account rules, applied to the real instructions the pusher builds. */
async function simulate(raw: Buffer, accounts: Map<string, Acct>): Promise<{ feedUpdated: boolean }> {
  let feedUpdated = false;
  for (const ix of Transaction.from(raw).instructions) {
    if (ix.programId.equals(SystemProgram.programId)) {
      const type = SystemInstruction.decodeInstructionType(ix);
      if (type === "CreateWithSeed") {
        const p = SystemInstruction.decodeCreateWithSeed(ix);
        const lamports = Number(p.lamports), space = Number(p.space);
        const key = p.newAccountPubkey.toBase58(), st = accounts.get(key);
        if (st && (st.lamports > 0 || st.data.length > 0 || !st.owner.equals(SystemProgram.programId))) throw new Error(`createAccountWithSeed: ${key} already in use`);
        accounts.set(key, { lamports, owner: p.programId, data: Buffer.alloc(space) });
      } else if (type === "Create") {
        const p = SystemInstruction.decodeCreateAccount(ix);
        const lamports = Number(p.lamports), space = Number(p.space);
        const key = p.newAccountPubkey.toBase58(), st = accounts.get(key);
        if (st && (st.lamports > 0 || st.data.length > 0 || !st.owner.equals(SystemProgram.programId))) throw new Error(`createAccount: ${key} already in use`);
        accounts.set(key, { lamports, owner: p.programId, data: Buffer.alloc(space) });
      } else if (type === "TransferWithSeed") {
        const p = SystemInstruction.decodeTransferWithSeed(ix);
        const amt = Number(p.lamports);
        if (!(await PublicKey.createWithSeed(p.basePubkey, p.seed, p.programId)).equals(p.fromPubkey)) throw new Error("transferWithSeed: wrong derived address");
        const from = accounts.get(p.fromPubkey.toBase58());
        if (!from || !from.owner.equals(SystemProgram.programId) || from.lamports < amt) throw new Error("transferWithSeed: cannot debit");
        from.lamports -= amt;
        if (from.lamports === 0) accounts.delete(p.fromPubkey.toBase58());
        const to = accounts.get(p.toPubkey.toBase58()) ?? { lamports: 0, owner: SystemProgram.programId, data: Buffer.alloc(0) };
        to.lamports += amt; accounts.set(p.toPubkey.toBase58(), to);
      } else if (type === "Transfer") {
        const p = SystemInstruction.decodeTransfer(ix);
        const amt = Number(p.lamports);
        const to = accounts.get(p.toPubkey.toBase58()) ?? { lamports: 0, owner: SystemProgram.programId, data: Buffer.alloc(0) };
        to.lamports += amt; accounts.set(p.toPubkey.toBase58(), to);
      } else if (type === "AllocateWithSeed") {
        const p = SystemInstruction.decodeAllocateWithSeed(ix);
        const key = p.accountPubkey.toBase58();
        if (!(await PublicKey.createWithSeed(p.basePubkey, p.seed, p.programId)).equals(p.accountPubkey)) throw new Error("allocateWithSeed: wrong derived address");
        const st = accounts.get(key);
        if (!st || !st.owner.equals(SystemProgram.programId)) throw new Error("allocateWithSeed: account is not system-owned");
        st.data = Buffer.alloc(Number(p.space));
      } else if (type === "AssignWithSeed") {
        const p = SystemInstruction.decodeAssignWithSeed(ix);
        const key = p.accountPubkey.toBase58();
        if (!(await PublicKey.createWithSeed(p.basePubkey, p.seed, p.programId)).equals(p.accountPubkey)) throw new Error("assignWithSeed: wrong derived address");
        const st = accounts.get(key);
        if (!st || !st.owner.equals(SystemProgram.programId)) throw new Error("assignWithSeed: account is not system-owned");
        st.owner = p.programId;
      }
      continue;
    }
    if (ix.programId.equals(PYTH_WORMHOLE_PROGRAM_ID)) {
      const d = ix.data.subarray(0, 8).toString("hex");
      const key = ix.keys[1]?.pubkey.toBase58();
      const st = key ? accounts.get(key) : undefined;
      if (d === D.close) {
        if (!st || !st.owner.equals(PYTH_WORMHOLE_PROGRAM_ID)) throw new Error(`close_encoded_vaa: ${key} is not a Wormhole EncodedVaa`);
        accounts.delete(key);
      } else if (d === D.init) {
        if (!st || !st.owner.equals(PYTH_WORMHOLE_PROGRAM_ID)) throw new Error("init_encoded_vaa: account not owned by Wormhole");
        st.initialized = true; st.verified = false; st.writeAuthority = ix.keys[0].pubkey.toBase58();
      } else if (d === D.write) {
        if (!st?.initialized || st.writeAuthority !== ix.keys[0].pubkey.toBase58()) throw new Error("write_encoded_vaa: not initialized for this authority");
      } else if (d === D.verify) {
        if (!st?.initialized || st.writeAuthority !== ix.keys[0].pubkey.toBase58()) throw new Error("verify_encoded_vaa_v1: not initialized for this authority");
        st.verified = true;
      }
      continue;
    }
    if (ix.programId.equals(PYTH_PUSH_ORACLE_PROGRAM_ID)) {
      const st = ix.keys[2] ? accounts.get(ix.keys[2].pubkey.toBase58()) : undefined;
      if (!st?.verified) throw new Error("update_price_feed: encoded VAA is not verified");
      feedUpdated = true;
    }
  }
  return { feedUpdated };
}

async function runPush(scratchState: Acct | null) {
  const payer = Keypair.generate();
  const adapterProgram = Keypair.generate().publicKey, adapterCfg = Keypair.generate().publicKey;
  const percolator = Keypair.generate().publicKey, market = Keypair.generate().publicKey;
  const cfgData = fakeCfg(adapterProgram, adapterCfg, market, percolator);
  const scratch = await encodedVaaAddress(payer.publicKey, `pv-${BTC.slice(0, 12)}`);
  const accounts = new Map<string, Acct>();
  if (scratchState) accounts.set(scratch.toBase58(), scratchState);
  const reading = {
    update: upd, feed: upd.updates.find((u) => u.feedId.toString("hex") === BTC)!,
    priceE6: upd.updates.find((u) => u.feedId.toString("hex") === BTC)!.priceE6!,
    confE6: upd.updates.find((u) => u.feedId.toString("hex") === BTC)!.confE6!,
    fetchedMs: Date.now(), check: { ok: true, reason: "", maxDevBps: 1, used: ["coinbase"] },
  };
  let feedUpdated = false;
  const conn = {
    getAccountInfo: async (pk: PublicKey) => (pk.equals(adapterCfg) ? { owner: adapterProgram, data: cfgData, lamports: 1, executable: false } : null),
    getMultipleAccountsInfo: async (pks: PublicKey[]) => pks.map((pk) => {
      if (pk.equals(feedAccount)) return null;
      if (pk.equals(scratch) && scratchState) return { owner: scratchState.owner, data: scratchState.data, lamports: scratchState.lamports, executable: false };
      return null;
    }),
    getMinimumBalanceForRentExemption: async () => 2_000_000,
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 }),
    sendRawTransaction: async (raw: Buffer) => { feedUpdated = (await simulate(raw, accounts)).feedUpdated || feedUpdated; return "5".repeat(64); },
    getSignatureStatuses: async () => ({ value: [{ err: null, confirmationStatus: "confirmed", slot: 1 }] }),
  } as unknown as Connection;
  const pusher = new PythAdapterPusher({
    conn, payer, adapterProgram, adapterCfg, percolator, market, feedId: BTC,
    source: { latest: () => reading }, now: () => Date.now(), log: () => undefined,
  });
  const m = parseMarket(fakeMarket(deriveOracleAuth(adapterProgram, adapterCfg)[0]));
  let error: unknown = null;
  try { await pusher.push({ m, slot: 100n }); } catch (e) { error = e; }
  return { error, feedUpdated, scratch: scratch.toBase58(), accounts };
}

proof("security: a pre-funded Pyth scratch address does not stop the keeper's post", async () => {
  // what a rent-exempt-minimum transfer leaves at the deterministic scratch address: a system-owned account
  const r = await runPush({ lamports: 890_880, owner: SystemProgram.programId, data: Buffer.alloc(0) });
  assert.equal(r.error, null, `the push must survive a pre-funded scratch account: ${(r.error as Error)?.message}`);
  assert.ok(r.feedUpdated, "the Pyth price-feed update must be posted");
});

test("control: a genuinely stranded Wormhole EncodedVaa is closed and re-created (today's happy path)", async () => {
  const payer = Keypair.generate();
  const r = await runPush({ lamports: 2_000_000, owner: PYTH_WORMHOLE_PROGRAM_ID, data: Buffer.alloc(46 + upd.vaa.length), initialized: true, verified: true, writeAuthority: payer.publicKey.toBase58() });
  assert.equal(r.error, null, `a valid stranded scratch must still work: ${(r.error as Error)?.message}`);
  assert.ok(r.feedUpdated);
});

test("control: an absent scratch account is created normally (today's happy path)", async () => {
  const r = await runPush(null);
  assert.equal(r.error, null, `an absent scratch must still work: ${(r.error as Error)?.message}`);
  assert.ok(r.feedUpdated);
});