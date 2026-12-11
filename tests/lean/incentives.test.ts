/**
 * IncentivesModule client: the ORDER of the instructions when a receipt that earns incentives is topped up or its
 * withdraw request is cancelled (SubmitReceipt of the current epoch first, in the same transaction), the cases with
 * nothing to prepend, the blocked case, and the exact score rule. No RPC: the three reads go through a stub.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  INC_IX, INC_CFG_SIZE, INC_TARGET_SIZE, INC_POOL_SIZE, INC_CHECKPOINT_SIZE, MAGIC_INC_CFG, MAGIC_INC_TARGET, MAGIC_INC_POOL, MAGIC_INC_CHECKPOINT,
  deriveIncPool, deriveIncCheckpoint, deriveIncTarget, deriveIncMintAuthority, incSubmitFirst, incScoreDelta, incEpochSlots, incEpochAt, incCloseReceiptCheckpoint, incReceiptView,
  pvDepositWithSubmit, pvCancelWithdrawWithSubmit, insDepositWithSubmit, insCancelWithdrawWithSubmit, type IncReader, type IncBinding,
  PV_IX, PV_RECEIPT_SIZE, MAGIC_PVREC, INS_MODULE_IX, MODULE_INS_RECEIPT_SIZE, MAGIC_INS_RECEIPT, deriveInsPool,
} from "../../src/lean/index.js";

const K = (i: number) => new PublicKey(Buffer.alloc(32, i + 1));
const INC = K(50), CFG = K(51), PV = K(52), INSM = K(53), P = K(54), MINT = K(55), OWNER = K(56), VAULT = K(57), RECEIPT = K(58), LP = K(59), MARKET = K(60), SRC = K(61), PAYER = K(62);
const V = { dex: K(1), mint: K(2), vault: K(3) };
const GENESIS = 1_000n, LEN = 40n;
const cfgBuf = () => { const b = Buffer.alloc(INC_CFG_SIZE); b.writeUInt32LE(MAGIC_INC_CFG, 0); MINT.toBuffer().copy(b, 8); b.writeBigUInt64LE(LEN, 128); b.writeBigUInt64LE(GENESIS, 136); b.writeBigUInt64LE(1n, 144); b.writeBigUInt64LE(10_000n, 160); return b; };
const targetBuf = (key: PublicKey, active = 10_000n, pending = 0n, act = 0n) => { const b = Buffer.alloc(INC_TARGET_SIZE); b.writeUInt32LE(MAGIC_INC_TARGET, 0); CFG.toBuffer().copy(b, 8); key.toBuffer().copy(b, 40); b.writeBigUInt64LE(active, 104); b.writeBigUInt64LE(pending, 112); b.writeBigUInt64LE(act, 120); return b; };
const poolBuf = (epoch: bigint, cap = 12_000_000n, total = 1_000n) => { const b = Buffer.alloc(INC_POOL_SIZE); b.writeUInt32LE(MAGIC_INC_POOL, 0); CFG.toBuffer().copy(b, 8); b.writeBigUInt64LE(epoch, 40); b.writeBigUInt64LE(cap, 48); b.writeBigUInt64LE(total, 56); return b; };
const chkBuf = (lastEpoch: bigint, score: bigint, claimed = false) => { const b = Buffer.alloc(INC_CHECKPOINT_SIZE); b.writeUInt32LE(MAGIC_INC_CHECKPOINT, 0); b[4] = claimed ? 1 : 0; CFG.toBuffer().copy(b, 8); OWNER.toBuffer().copy(b, 104); b.writeBigUInt64LE(lastEpoch, 136); b.writeBigUInt64LE(score, 152); return b; };
const vaultReceipt = (shares = 1_000_000n) => { const b = Buffer.alloc(PV_RECEIPT_SIZE); b.writeUInt32LE(MAGIC_PVREC, 0); VAULT.toBuffer().copy(b, 8); OWNER.toBuffer().copy(b, 40); b.writeBigUInt64LE(shares, 72); b.writeBigUInt64LE(900n, 104); return b; };
const insReceipt = (pool: PublicKey, shares = 1_000_000n) => { const b = Buffer.alloc(MODULE_INS_RECEIPT_SIZE); b.writeUInt32LE(MAGIC_INS_RECEIPT, 0); b.writeBigUInt64LE(shares, 8); pool.toBuffer().copy(b, 16); OWNER.toBuffer().copy(b, 48); b.writeBigUInt64LE(900n, 104); return b; };
/** a stub chain: accounts by address, a slot, and a count of the reads made */
function chain(accounts: [PublicKey, Buffer][], slot: bigint) {
  const m = new Map(accounts.map(([k, v]) => [k.toBase58(), v]));
  const rd: IncReader & { reads: number } = { reads: 0, getAccounts: async (keys) => { rd.reads++; return keys.map((k) => m.get(k.toBase58()) ?? null); }, getSlot: async () => slot, getRent: async (size) => 1_000 + size };
  return rd;
}
const bind: IncBinding = { program: INC, cfg: CFG };
const depArgs = { vault: VAULT, receipt: RECEIPT, owner: OWNER, vaultPortfolio: LP, percolatorProgram: P, sourceToken: SRC, amount: 5_000_000n };
const kinds = (ixs: { programId: PublicKey; data: Buffer }[]) => ixs.map((ix) => (ix.programId.equals(INC) ? `inc:${ix.data[0]}` : ix.programId.equals(PV) ? `pv:${ix.data[0]}` : ix.programId.equals(INSM) ? `ins:${ix.data[0]}` : ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) ? "ata" : "other"));
const SLOT_E2_LATE = GENESIS + 2n * LEN + 36n;   // epoch 2, slot 36 of 40
const registered = (extra: [PublicKey, Buffer][] = []): [PublicKey, Buffer][] => [[CFG, cfgBuf()], [deriveIncTarget(INC, CFG, VAULT), targetBuf(VAULT)], [RECEIPT, vaultReceipt()], ...extra];

test("no distributor / no target registered / fresh receipt: exactly the raw instruction, nothing prepended", async () => {
  const none = chain([], SLOT_E2_LATE);
  assert.deepEqual(kinds(await pvDepositWithSubmit(none, PV, V, depArgs)), [`pv:${PV_IX.DepositVault}`]);
  assert.equal(none.reads, 0, "without a binding the chain is not even read");
  // a distributor exists, but this vault is not one of its targets
  const noTarget = chain([[CFG, cfgBuf()], [RECEIPT, vaultReceipt()]], SLOT_E2_LATE);
  assert.deepEqual(kinds(await pvDepositWithSubmit(noTarget, PV, V, depArgs, bind)), [`pv:${PV_IX.DepositVault}`]);
  assert.equal((await incSubmitFirst(noTarget, bind, { receipt: RECEIPT, targetKey: VAULT, owner: OWNER })).status, "no-target");
  // a FRESH receipt (its first deposit) has no score to consume
  const reg = chain(registered(), SLOT_E2_LATE);
  assert.deepEqual(kinds(await pvDepositWithSubmit(reg, PV, V, { ...depArgs, receiptSigner: true }, bind)), [`pv:${PV_IX.DepositVault}`]);
  // a target whose weight is 0 in the current epoch (not active yet)
  const zero = chain([[CFG, cfgBuf()], [deriveIncTarget(INC, CFG, VAULT), targetBuf(VAULT, 0n, 10_000n, 3n)], [RECEIPT, vaultReceipt()]], SLOT_E2_LATE);
  assert.equal((await incSubmitFirst(zero, bind, { receipt: RECEIPT, targetKey: VAULT, owner: OWNER })).status, "zero-weight");
});

test("top-up of a registered vault receipt: SubmitReceipt(current epoch) FIRST, then DepositVault, in one instruction list", async () => {
  const rd = chain(registered([[deriveIncCheckpoint(INC, CFG, RECEIPT), chkBuf(2n, 123n)], [deriveIncPool(INC, CFG, 2n), poolBuf(2n)]]), SLOT_E2_LATE);
  const ixs = await pvDepositWithSubmit(rd, PV, V, depArgs, bind);
  assert.deepEqual(kinds(ixs), [`inc:${INC_IX.SubmitReceipt}`, `pv:${PV_IX.DepositVault}`]);
  const sub = ixs[0];
  assert.deepEqual([...sub.data], [INC_IX.SubmitReceipt, 0]);
  assert.deepEqual(sub.keys.map((k) => k.pubkey.toBase58()), [CFG, deriveIncTarget(INC, CFG, VAULT), deriveIncPool(INC, CFG, 2n), deriveIncCheckpoint(INC, CFG, RECEIPT), RECEIPT].map((k) => k.toBase58()));
  assert.deepEqual(sub.keys.map((k) => k.isWritable), [false, false, true, true, false], "the receipt is read-only for the distributor");
  assert.ok(sub.keys.every((k) => !k.isSigner), "a plain submit needs no signature");
});

test("first submission ever in an epoch nobody opened: AllocRecord checkpoint, AllocRecord pool, InitEpochPool, SubmitReceipt, then the deposit", async () => {
  const rd = chain(registered(), SLOT_E2_LATE);
  const ixs = await pvDepositWithSubmit(rd, PV, V, depArgs, bind, PAYER);
  assert.deepEqual(kinds(ixs), [`inc:${INC_IX.AllocRecord}`, `inc:${INC_IX.AllocRecord}`, `inc:${INC_IX.InitEpochPool}`, `inc:${INC_IX.SubmitReceipt}`, `pv:${PV_IX.DepositVault}`]);
  const [aChk, aPool, init] = ixs;
  assert.equal(aChk.data[1], 1); assert.equal(aChk.data.readBigUInt64LE(2), BigInt(1_000 + INC_CHECKPOINT_SIZE)); assert.equal(aChk.data.length, 74);
  assert.ok(aChk.keys[0].pubkey.equals(PAYER) && aChk.keys[0].isSigner && aChk.keys[1].pubkey.equals(deriveIncCheckpoint(INC, CFG, RECEIPT)) && aChk.keys[2].pubkey.equals(SystemProgram.programId));
  assert.equal(aPool.data[1], 0); assert.equal(aPool.data.readBigUInt64LE(42), 2n, "the pool record is keyed by the epoch (u64 LE)");
  assert.equal(init.data.readBigUInt64LE(1), 2n);
});

test("an UNCLAIMED score of an older epoch: claimed first when its claims are open; blocked while they are not", async () => {
  const withOld = (slot: bigint) => chain(registered([[deriveIncCheckpoint(INC, CFG, RECEIPT), chkBuf(1n, 500n)], [deriveIncPool(INC, CFG, 1n), poolBuf(1n)], [deriveIncPool(INC, CFG, 2n), poolBuf(2n)]]), slot);
  const open = incEpochSlots({ genesisSlot: GENESIS, epochLenSlots: LEN }, 1n).claimOpen;   // = start of epoch 2 + 20
  assert.equal(open, GENESIS + 2n * LEN + 20n);
  // second half of epoch 2: create ATA, ClaimEpoch(1) signed by the owner, SubmitReceipt(2), deposit
  const ixs = await pvDepositWithSubmit(withOld(SLOT_E2_LATE), PV, V, depArgs, bind);
  assert.deepEqual(kinds(ixs), ["ata", `inc:${INC_IX.ClaimEpoch}`, `inc:${INC_IX.SubmitReceipt}`, `pv:${PV_IX.DepositVault}`]);
  const claim = ixs[1];
  assert.ok(claim.keys[1].pubkey.equals(deriveIncPool(INC, CFG, 1n)) && claim.keys[3].pubkey.equals(OWNER) && claim.keys[3].isSigner && claim.keys[4].pubkey.equals(MINT) && claim.keys[6].pubkey.equals(deriveIncMintAuthority(INC, CFG)));
  assert.ok(ixs[2].keys[2].pubkey.equals(deriveIncPool(INC, CFG, 2n)), "the submit goes to the CURRENT epoch");
  // first half of epoch 2: nothing can roll the receipt -> refuse to build the top-up, and say from which slot it works
  const early = GENESIS + 2n * LEN + 5n;
  await assert.rejects(() => pvDepositWithSubmit(withOld(early), PV, V, depArgs, bind), (e: any) => /claims open at slot 1100/.test(e.message) && e.readySlot === open);
  // the caller may give the old score up (owner-signed forfeit) or send the bare deposit
  const f = await pvDepositWithSubmit(withOld(early), PV, V, depArgs, { ...bind, onBlocked: "forfeit" });
  assert.deepEqual(kinds(f), [`inc:${INC_IX.SubmitReceipt}`, `pv:${PV_IX.DepositVault}`]);
  assert.deepEqual([...f[0].data], [INC_IX.SubmitReceipt, 1]); assert.ok(f[0].keys[5].pubkey.equals(OWNER) && f[0].keys[5].isSigner);
  assert.deepEqual(kinds(await pvDepositWithSubmit(withOld(early), PV, V, depArgs, { ...bind, onBlocked: "skip" })), [`pv:${PV_IX.DepositVault}`]);
  // an old score that was claimed (or is 0) does not block and needs no claim
  const claimed = chain(registered([[deriveIncCheckpoint(INC, CFG, RECEIPT), chkBuf(1n, 500n, true)], [deriveIncPool(INC, CFG, 2n), poolBuf(2n)]]), early);
  assert.deepEqual(kinds(await pvDepositWithSubmit(claimed, PV, V, depArgs, bind)), [`inc:${INC_IX.SubmitReceipt}`, `pv:${PV_IX.DepositVault}`]);
  // an old pool with nothing to mint: the worthless score is forfeited rather than blocking for ever
  const dead = chain(registered([[deriveIncCheckpoint(INC, CFG, RECEIPT), chkBuf(1n, 500n)], [deriveIncPool(INC, CFG, 2n), poolBuf(2n)]]), SLOT_E2_LATE);
  assert.equal((await incSubmitFirst(dead, bind, { receipt: RECEIPT, targetKey: VAULT, owner: OWNER })).status, "forfeit+submit");
});

test("CancelWithdrawVault, InsuranceModule Deposit and CancelWithdraw: the same order; the pool PDA is the target key", async () => {
  const live: [PublicKey, Buffer][] = [[deriveIncCheckpoint(INC, CFG, RECEIPT), chkBuf(2n, 1n)], [deriveIncPool(INC, CFG, 2n), poolBuf(2n)]];
  assert.deepEqual(kinds(await pvCancelWithdrawWithSubmit(chain(registered(live), SLOT_E2_LATE), PV, { vault: VAULT, receipt: RECEIPT, owner: OWNER }, bind)), [`inc:${INC_IX.SubmitReceipt}`, `pv:${PV_IX.CancelWithdrawVault}`]);
  assert.deepEqual(kinds(await pvCancelWithdrawWithSubmit(chain([], SLOT_E2_LATE), PV, { vault: VAULT, receipt: RECEIPT, owner: OWNER })), [`pv:${PV_IX.CancelWithdrawVault}`]);
  for (const kind of [0, 1] as const) {   // insurance pool, buffer pool
    const [pool] = deriveInsPool(INSM, MARKET, 10n, 30n, kind);
    const acc: [PublicKey, Buffer][] = [[CFG, cfgBuf()], [deriveIncTarget(INC, CFG, pool), targetBuf(pool, 5_000n)], [RECEIPT, insReceipt(pool)], ...live];
    const a = { market: MARKET, receipt: RECEIPT, owner: OWNER, percolatorProgram: P, poolCooldownSlots: 10n, poolWithdrawDelaySlots: 30n, poolKind: kind, sourceToken: SRC, amount: 1_000_000n };
    const dep = await insDepositWithSubmit(chain(acc, SLOT_E2_LATE), INSM, V, a, bind);
    assert.deepEqual(kinds(dep), [`inc:${INC_IX.SubmitReceipt}`, `ins:${INS_MODULE_IX.Deposit}`]);
    assert.ok(dep[0].keys[1].pubkey.equals(deriveIncTarget(INC, CFG, pool)));
    assert.deepEqual(kinds(await insDepositWithSubmit(chain(acc, SLOT_E2_LATE), INSM, V, { ...a, receiptSigner: true }, bind)), [`ins:${INS_MODULE_IX.Deposit}`]);
    const can = await insCancelWithdrawWithSubmit(chain(acc, SLOT_E2_LATE), INSM, { receipt: RECEIPT, owner: OWNER }, bind);
    assert.deepEqual(kinds(can), [`inc:${INC_IX.SubmitReceipt}`, `ins:${INS_MODULE_IX.CancelWithdraw}`]);
    assert.ok(can[0].keys[1].pubkey.equals(deriveIncTarget(INC, CFG, pool)), "the pool is read from the receipt");
    // a pool that is not a target: the bare instruction
    assert.deepEqual(kinds(await insCancelWithdrawWithSubmit(chain([[CFG, cfgBuf()], [RECEIPT, insReceipt(pool)]], SLOT_E2_LATE), INSM, { receipt: RECEIPT, owner: OWNER }, bind)), [`ins:${INS_MODULE_IX.CancelWithdraw}`]);
  }
});

test("score rule, epochs and the receipt view", () => {
  const c = { genesisSlot: GENESIS, epochLenSlots: LEN };
  assert.equal(incEpochAt(c, GENESIS - 1n), null); assert.equal(incEpochAt(c, GENESIS), 0n); assert.equal(incEpochAt(c, GENESIS + 119n), 2n);
  assert.deepEqual(incEpochSlots(c, 2n), { start: 1_080n, end: 1_120n, claimOpen: 1_140n });
  const base = { shares: 98_326_153n, pendingShares: 0n, requestSlot: 0n, countedSlot: 0n, weight: 8_000n, epochLenSlots: LEN, epochStart: 1_080n, epochEnd: 1_120n };
  // the devnet case: a raw $1 top-up at slot 36 of 40 moved startSlot there -> 4 of 40 slots, 12.5 %
  assert.equal(incScoreDelta({ ...base, startSlot: 1_116n, slot: 1_130n }), 7_866_092n);
  // submitted first (startSlot still before the epoch): 36 slots now, the remaining 4 after the top-up
  const before = incScoreDelta({ ...base, shares: 97_352_583n, startSlot: 900n, slot: 1_116n }), after = incScoreDelta({ ...base, startSlot: 1_116n, countedSlot: 1_116n, slot: 1_130n });
  assert.equal(before, (((97_352_583n * 36n) / 40n) * 8_000n) / 10_000n);
  assert.ok(before + after > 9n * 7_866_092n, "submit-first keeps ~the whole epoch");
  // queued shares earn nothing and the count stops at the request slot
  assert.equal(incScoreDelta({ ...base, shares: 100n * 40n, pendingShares: 50n * 40n, requestSlot: 1_100n, startSlot: 900n, weight: 10_000n, slot: 1_130n }), 1_000n);
  assert.equal(incReceiptView(Buffer.alloc(152)), null);
  assert.ok(incReceiptView(vaultReceipt(7n))!.vault && incReceiptView(vaultReceipt(7n))!.shares === 7n && incReceiptView(vaultReceipt())!.targetKey.equals(VAULT));
  // e016229: the owner may name itself as dest (the default); the instruction then lists the owner twice
  const self = incCloseReceiptCheckpoint(INC, { cfg: CFG, receipt: RECEIPT, owner: OWNER });
  assert.deepEqual([...self.data], [INC_IX.CloseReceiptCheckpoint]);
  assert.deepEqual(self.keys.map((k) => k.pubkey.toBase58()), [CFG, deriveIncCheckpoint(INC, CFG, RECEIPT), OWNER, OWNER].map((k) => k.toBase58()));
  assert.ok(self.keys[2].isSigner && self.keys[3].isWritable && self.keys[1].isWritable);
  const other = incCloseReceiptCheckpoint(INC, { cfg: CFG, receipt: RECEIPT, owner: OWNER, dest: PAYER, forfeit: true });
  assert.deepEqual([...other.data], [INC_IX.CloseReceiptCheckpoint, 1]); assert.ok(other.keys[3].pubkey.equals(PAYER));
});
