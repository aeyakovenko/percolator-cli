/**
 * percolator-lean 14ab47d (#95-B: owner-signed SubmitReceipt + zero-delta watermark preservation): the SubmitReceipt
 * builder byte-exact against the instructions and accounts captured on DEVNET by scripts/_inc-95b-devnet.ts
 * (tests/lean/fixtures/inc-14ab47d.json: incentives Qh251WQv…, lean-devnet/incentives-14ab47d), and the planner rule
 * that it plans nothing the caller cannot sign.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import {
  INC_CFG_SIZE, INC_POOL_SIZE, INC_TARGET_SIZE, INC_IX, MAGIC_INC_CFG, MAGIC_INC_TARGET, MAGIC_INC_POOL,
  deriveIncPool, deriveIncTarget, deriveIncCheckpoint, parseIncReceiptCheckpoint, parseIncEpochPool,
  incSubmitReceipt, incSubmitFirst, incSubmitNow, insCancelWithdrawWithSubmit, explainLeanError, type IncReader,
  MODULE_INS_RECEIPT_SIZE, MAGIC_INS_RECEIPT,
} from "../../src/lean/index.js";

const FX = JSON.parse(fs.readFileSync(new URL("./fixtures/inc-14ab47d.json", import.meta.url), "utf8"));
const INC = new PublicKey(FX.incentives), CFG = new PublicKey(FX.cfg), INSP = new PublicKey(FX.ethInsPool), E = BigInt(FX.epoch), L = BigInt(FX.epochLenSlots);
const HANA = new PublicKey(FX.owners.hana), RC_HANA = new PublicKey(FX.receipts.hana);
const bytes = (x: any) => Buffer.from(x?.data ?? x);
const acc = (n: string) => { const a = FX.accounts[n]; assert.ok(a, `fixture account ${n}`); return { key: new PublicKey(a.key), data: bytes(a.data) }; };
interface CapIx { programId: string; keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: any }
const txOf = (n: string) => { const t = FX.txs[n]; assert.ok(t, `fixture tx ${n}`); return t as { sig: string; slot: number; ixs: CapIx[] }; };
function sameIx(built: TransactionInstruction, cap: CapIx) {
  assert.equal(built.programId.toBase58(), cap.programId);
  assert.deepEqual(built.keys.map((k) => k.pubkey.toBase58()), cap.keys.map((k) => k.pubkey));
  assert.equal(built.data.toString("hex"), bytes(cap.data).toString("hex"));
  // a message marks the fee payer writable: only "built writable => captured writable" is checked
  built.keys.forEach((k, i) => { assert.equal(k.isSigner, cap.keys[i].isSigner, `signer flag of key ${i}`); if (k.isWritable) assert.ok(cap.keys[i].isWritable, `key ${i} writable`); });
}

test("SubmitReceipt builder == the devnet instructions: [cfg, target record, pool w, checkpoint w, receipt, OWNER signer] + [2, 0]", () => {
  for (const n of ["SubmitReceipt(hana, zero-delta)", "SubmitReceipt(hana, grace)"]) {
    const ixs = txOf(n).ixs.filter((i) => i.programId === INC.toBase58());
    assert.equal(ixs.length, 1, n);
    const built = incSubmitReceipt(INC, { cfg: CFG, targetKey: INSP, epoch: E, receipt: RC_HANA, owner: HANA });
    sameIx(built, ixs[0]);
    assert.equal(ixs[0].keys.length, 6); assert.equal(ixs[0].keys[5].pubkey, HANA.toBase58()); assert.ok(ixs[0].keys[5].isSigner, "the owner signed (and paid the fee: writable in the message)");
    assert.ok(built.keys[5].isSigner && !built.keys[5].isWritable, "the builder asks for a read-only signer");
    assert.equal(bytes(ixs[0].data).toString("hex"), "0200");
  }
  // forfeit = data byte 1 (the account list does not change)
  assert.equal(incSubmitReceipt(INC, { cfg: CFG, targetKey: INSP, epoch: E, receipt: RC_HANA, owner: HANA, forfeit: true }).data.toString("hex"), "0201");
});

test("zero-delta preservation on devnet: hana's early owner submit left lastCountedSlot at 0; her grace submit scored the full window", () => {
  const z = parseIncReceiptCheckpoint(acc("chk-new-hana-after-zero").data);
  assert.ok(acc("chk-new-hana-after-zero").key.equals(deriveIncCheckpoint(INC, CFG, RC_HANA)));
  assert.equal(z.lastEpoch, E); assert.equal(z.epochScore, 0n); assert.equal(z.lastCountedSlot, 0n, "a zero-credit submit does not move the watermark");
  assert.ok(z.owner.equals(HANA) && z.receiptKey.equals(RC_HANA) && z.target.equals(deriveIncTarget(INC, CFG, INSP)));
  assert.ok(BigInt(txOf("SubmitReceipt(hana, zero-delta)").slot) > 0n);
  const g = parseIncReceiptCheckpoint(acc("chk-new-hana-grace").data);
  assert.equal(g.epochScore, 1n, "floor(1 share x L / L)"); assert.equal(g.lastCountedSlot, BigInt(FX.genesis) + (E + 1n) * L, "the watermark is the epoch's end now");
  const pz = parseIncEpochPool(acc("pool-new-after-zero").data), pg = parseIncEpochPool(acc("pool-new-after-grace").data);
  assert.ok(acc("pool-new-after-grace").key.equals(deriveIncPool(INC, deriveIncTarget(INC, CFG, INSP), E)));
  assert.equal(pz.totalScore, 0n); assert.equal(pg.totalScore, 2n, "hana 1 + tom 1"); assert.equal(pg.epochMintCap, 1_000_000n);
});

// ---------------------------------------------------------------- the planner: nothing the caller cannot sign
const K = (i: number) => new PublicKey(Buffer.alloc(32, i + 1));
const I = K(50), C = K(51), OWNER = K(56), STRANGER = K(57), RECEIPT = K(58), POOLK = K(60), MNT = K(55), INSM = K(61);
const TP = deriveIncTarget(I, C, POOLK);
const GEN = 1_000n, LEN = 40n;
const cfgB = () => { const b = Buffer.alloc(INC_CFG_SIZE); b.writeUInt32LE(MAGIC_INC_CFG, 0); MNT.toBuffer().copy(b, 8); b.writeBigUInt64LE(12_000_000n, 104); b.writeBigUInt64LE(12_000_000n, 120); b.writeBigUInt64LE(LEN, 128); b.writeBigUInt64LE(GEN, 136); b.writeBigUInt64LE(1n, 144); b.writeBigUInt64LE(10_000n, 160); return b; };
const tgtB = () => { const b = Buffer.alloc(INC_TARGET_SIZE); b.writeUInt32LE(MAGIC_INC_TARGET, 0); C.toBuffer().copy(b, 8); POOLK.toBuffer().copy(b, 40); INSM.toBuffer().copy(b, 72); b.writeBigUInt64LE(10_000n, 104); return b; };
const poolB = (e: bigint) => { const b = Buffer.alloc(INC_POOL_SIZE); b.writeUInt32LE(MAGIC_INC_POOL, 0); C.toBuffer().copy(b, 8); b.writeBigUInt64LE(e, 40); b.writeBigUInt64LE(12_000_000n, 48); TP.toBuffer().copy(b, 72); return b; };
const rcB = () => { const b = Buffer.alloc(MODULE_INS_RECEIPT_SIZE); b.writeUInt32LE(MAGIC_INS_RECEIPT, 0); b.writeBigUInt64LE(4_000n, 8); POOLK.toBuffer().copy(b, 16); OWNER.toBuffer().copy(b, 48); b.writeBigUInt64LE(900n, 104); return b; };
const chain = (a: [PublicKey, Buffer][], slot: bigint): IncReader => { const m = new Map(a.map(([k, v]) => [k.toBase58(), v])); return { getAccounts: async (ks) => ks.map((k) => m.get(k.toBase58()) ?? null), getSlot: async () => slot, getRent: async (n) => 1_000 + n }; };
const bind = { program: I, cfg: C };

test("planner: the owner's submit carries the owner as the 6th account (signer); a stranger gets 'not-owner' and no instruction", async () => {
  const slot = GEN + 2n * LEN + 30n, rd = chain([[C, cfgB()], [TP, tgtB()], [RECEIPT, rcB()], [deriveIncPool(I, TP, 2n), poolB(2n)]], slot);
  const mine = await incSubmitNow(rd, bind, { receipt: RECEIPT, targetKey: POOLK, owner: OWNER });
  assert.equal(mine.status, "submit");
  const sub = mine.ixs.find((x) => x.programId.equals(I) && x.data[0] === INC_IX.SubmitReceipt)!;
  assert.equal(sub.keys.length, 6); assert.ok(sub.keys[5].pubkey.equals(OWNER) && sub.keys[5].isSigner && !sub.keys[5].isWritable);
  for (const standalone of [true, false]) {
    const theirs = await incSubmitFirst(rd, bind, { receipt: RECEIPT, targetKey: POOLK, owner: STRANGER, payer: STRANGER, standalone });
    assert.equal(theirs.status, "not-owner"); assert.equal(theirs.ixs.length, 0, "no checkpoint / pool rent either");
    assert.match(theirs.why, /only its owner can submit/);
  }
  // a wrapper called with a wallet that does not own the receipt adds no submit (the change itself is the caller's)
  const cancel = await insCancelWithdrawWithSubmit(rd, INSM, { receipt: RECEIPT, owner: STRANGER }, bind);
  assert.equal(cancel.filter((x) => x.programId.equals(I)).length, 0);
});

test("error text: 816 names SubmitReceipt; MissingRequiredSignature names the receipt owner", () => {
  const inc = INC.toBase58();
  const e816 = explainLeanError({ [inc]: "incentives" }, [`Program ${inc} failed: custom program error: 0x330`]);
  assert.equal(e816.name, "inc.notOwner"); assert.match(e816.line, /submit/);
  const sig = explainLeanError({ [inc]: "incentives" }, [`Program ${inc} failed: missing required signature for instruction`]);
  assert.match(sig.line, /owner/);
});
