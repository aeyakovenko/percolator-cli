/**
 * IncentivesModule client (`incentives_module.so`, percolator-lean 2728492 — DEVNET ONLY, not part of the live mainnet
 * set): the minimum needed to keep a receipt's reward score when its owner changes it, and InitIncentives.
 * 2728492 vs e016229: InitIncentives takes an OPTIONAL genesis-target tail (`incInitIncentives`, the genesis-deadlock
 * fix); the 113-byte form, every other instruction, the layouts and the PDAs are unchanged. e016229 vs e9d9b6f:
 * CloseReceiptCheckpoint accepts the signing owner itself as `dest` (e9d9b6f rejected that duplicate account with 800).
 *
 * WHY THIS EXISTS (owner rule: "a top up should happen after the receipt is consumed for rewards")
 *   SubmitReceipt scores `floor(floor(activeShares x slots / epochLenSlots) x weight / 10000)` over the slots since
 *   max(receipt.startSlot, epochStart, checkpoint.lastCountedSlot), with the receipt's CURRENT shares. Every Deposit
 *   onto an existing receipt and every CancelWithdraw sets receipt.startSlot = now (vault receipts and insurance /
 *   buffer pool receipts alike) — BY DESIGN. So the slots of the epoch before a top-up / cancel are only paid if the
 *   receipt was submitted BEFORE it: devnet, raw top-up of $1 at slot 36 of 40 -> 12.5 % of the epoch's score.
 *   The client therefore puts `SubmitReceipt(current epoch)` in front of the deposit / cancel IN THE SAME TRANSACTION
 *   whenever the receipt's vault / pool is a registered incentive target:
 *     pvDepositWithSubmit / pvCancelWithdrawWithSubmit / insDepositWithSubmit / insCancelWithdrawWithSubmit
 *   and `incSubmitFirst` is the plain "submit" helper they share. Without an `inc` argument, or when no target is
 *   registered for the vault / pool, they return exactly the one instruction of the raw builder.
 *
 * WHAT incSubmitFirst PREPENDS (all permissionless except the claim, which the receipt owner signs anyway):
 *   [AllocRecord checkpoint]            when the receipt has no ReceiptCheckpoint yet (160 B, payer funds the rent)
 *   [AllocRecord pool, InitEpochPool]   when nobody has opened the current epoch's pool yet (72 B)
 *   [create ATA, ClaimEpoch(prev)]      when the checkpoint still holds an UNCLAIMED score of an older epoch whose
 *                                       claims are open: a receipt cannot be rolled into the current epoch otherwise
 *                                       (807). If that pool has nothing to pay the score is forfeited instead.
 *   SubmitReceipt(current epoch)
 *   BLOCKED: an unclaimed score of the PREVIOUS epoch while its claims are not open yet (the first half of the
 *   current epoch: claimOpenSlot = epochEnd + epochLenSlots / 2). Nothing can roll the receipt then. `onBlocked`:
 *   "throw" (default: do the top-up after `readySlot`), "forfeit" (give the previous score up, owner-signed) or
 *   "skip" (send the bare deposit and lose the current epoch's slots so far).
 *   A receipt that was never submitted for the previous epoch gives that epoch up, as it would without the top-up.
 *
 * Layouts (Percolator/IncentivesModule.lean): IncentiveConfig 192 B, IncentiveTarget 136 B, EpochPool 72 B,
 * ReceiptCheckpoint 160 B, AppliedProposal 80 B. PDAs: mint authority ["incm", cfg], pool ["incp", cfg, epoch u64 LE],
 * checkpoint ["incc", cfg, receipt], target ["inct", cfg, targetKey], applied ["inca", cfg, proposal].
 * targetKey = the PercolatorVault state key (vault receipts) or the InsuranceModule pool PDA (insurance / buffer).
 */
import { Connection, PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { TOKEN_PROGRAM_ID } from "./constants.js";
import type { VaultAccounts } from "./instructions.js";
import { deriveInsPool, insCancelWithdraw, insDeposit, MAGIC_INS_RECEIPT, MODULE_INS_RECEIPT_SIZE } from "./insurance-module.js";
import { MAGIC_PVREC, PV_RECEIPT_SIZE, pvCancelWithdraw, pvDeposit } from "./percolator-vault.js";

export const INC_CFG_SIZE = 192, INC_TARGET_SIZE = 136, INC_POOL_SIZE = 72, INC_CHECKPOINT_SIZE = 160, INC_APPLIED_SIZE = 80;
export const MAGIC_INC_CFG = 0x47434e49, MAGIC_INC_TARGET = 0x54434e49, MAGIC_INC_POOL = 0x50434e49, MAGIC_INC_CHECKPOINT = 0x4b434e49;
export const INC_IX = { InitIncentives: 0, InitEpochPool: 1, SubmitReceipt: 2, ClaimEpoch: 3, ApplyGovProposal: 4, AllocRecord: 5, CloseReceiptCheckpoint: 6, CloseAppliedProposal: 7 } as const;
/** AllocRecord kinds */
export const INC_RECORD = { Pool: 0, Checkpoint: 1, Applied: 2, Target: 3 } as const;
export const INC_ERRORS: Readonly<Record<number, string>> = {
  800: "inc.badParams", 801: "inc.authMismatch", 802: "inc.cfgMismatch", 803: "inc.epochNotOpen", 804: "inc.receiptBad", 805: "inc.unsupported", 806: "inc.staleEpoch", 807: "inc.unclaimedPrev",
  808: "inc.alreadyClaimed", 809: "inc.claimNotOpen", 810: "inc.nothingToClaim", 811: "inc.capExceeded", 812: "inc.notGovernance", 813: "inc.notPassed", 814: "inc.alreadyApplied", 815: "inc.targetsFull",
  816: "inc.notOwner", 817: "inc.badOp", 818: "inc.submitClosed", 819: "inc.graceOpen", 820: "inc.proposalExpired",
};
const BPS = 10_000n;
const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });
const le8 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };
const pk = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
const pda = (prog: PublicKey, ...seeds: (Buffer | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds, prog)[0];

// ---------------------------------------------------------------- addresses
export const deriveIncMintAuthority = (inc: PublicKey, cfg: PublicKey) => pda(inc, Buffer.from("incm"), cfg.toBuffer());
export const deriveIncPool = (inc: PublicKey, cfg: PublicKey, epoch: bigint) => pda(inc, Buffer.from("incp"), cfg.toBuffer(), le8(epoch));
export const deriveIncCheckpoint = (inc: PublicKey, cfg: PublicKey, receipt: PublicKey) => pda(inc, Buffer.from("incc"), cfg.toBuffer(), receipt.toBuffer());
export const deriveIncTarget = (inc: PublicKey, cfg: PublicKey, targetKey: PublicKey) => pda(inc, Buffer.from("inct"), cfg.toBuffer(), targetKey.toBuffer());

// ---------------------------------------------------------------- builders
/** IncentivesModule MAX_TARGETS (maxTargets of InitIncentives is 1..1024) */
export const INC_MAX_TARGETS = 1024n;
/** A genesis target of InitIncentives (percolator-lean 2728492): in force from the genesis epoch (activeWeight =
 *  weight, nothing pending). kind: 0 vault (targetKey = the PercolatorVault state), 1 insurance pool, 2 buffer pool
 *  (targetKey = the InsuranceModule pool PDA). The program accepts kinds up to 4, but SubmitReceipt scores only 0..2
 *  (805 otherwise), so a target of kind 3 / 4 could never earn: this client refuses it. */
export interface IncGenesisTarget { kind: 0 | 1 | 2; targetKey: PublicKey; receiptProgram: PublicKey; weight: bigint }
export interface IncInitArgs { cfg: PublicKey; mint: PublicKey; initEpochMint: bigint; rampStep: bigint; terminalEpochMint: bigint; epochLenSlots: bigint; activationDelayEpochs: bigint; maxTargets: bigint;
  govProgram: PublicKey; govRealm: PublicKey; genesisTargets?: IncGenesisTarget[] }
/** op 0 InitIncentives. `cfg` = a fresh 192 B account owned by the program that SIGNS; the mint's authority must
 *  already be the PDA ["incm", cfg] with no freeze authority (801 otherwise). Data: `[0, initEpochMint, rampStep,
 *  terminalEpochMint, epochLenSlots, activationDelayEpochs, maxTargets, govProgram, govRealm]` (113 B).
 *  percolator-lean 2728492 (the genesis-deadlock fix): optional genesis targets, appended as `[count u8, count x (kind
 *  u8, targetKey 32, receiptProgram 32, weight u64)]` with each target's record ["inct", cfg, targetKey] passed
 *  writable after tokProg, in the same order. Every record must be allocated beforehand (AllocRecord kind Target, see
 *  `incAllocGenesisTargets`: it does not read cfg, so it can run before or in the same transaction). The program
 *  checks count 1..255, count <= maxTargets (815), each weight 1..10000 and their sum <= 10000 (800), the canonical
 *  address and order (708), no duplicates (700). Without (or with an empty) `genesisTargets` the data is the 113-byte
 *  form: a distributor with no target, as before — whose targets then exist only through ApplyGovProposal. Use the
 *  genesis tail when the reward coin is also the vote coin and only the PDA can mint it (supply 0 at birth): without a
 *  target nothing can earn, so the supply stays 0 and CreateProposal (which needs supply > 0) is impossible. */
export function incInitIncentives(inc: PublicKey, a: IncInitArgs) {
  const g = a.genesisTargets ?? [];
  if (a.maxTargets < 1n || a.maxTargets > INC_MAX_TARGETS) throw new RangeError(`incInitIncentives: maxTargets must be 1..${INC_MAX_TARGETS}`);
  if (g.length > 255) throw new RangeError("incInitIncentives: at most 255 genesis targets (count is one byte)");
  if (BigInt(g.length) > a.maxTargets) throw new RangeError(`incInitIncentives: ${g.length} genesis targets > maxTargets ${a.maxTargets} (the program answers 815)`);
  let sum = 0n; const seen = new Set<string>();
  for (const t of g) {
    if (![0, 1, 2].includes(t.kind)) throw new RangeError(`incInitIncentives: genesis target kind ${t.kind} (0 vault, 1 insurance pool, 2 buffer pool; SubmitReceipt scores no other kind)`);
    if (t.weight < 1n || t.weight > BPS) throw new RangeError(`incInitIncentives: genesis weight ${t.weight} must be 1..10000 (800)`);
    if (seen.has(t.targetKey.toBase58())) throw new RangeError(`incInitIncentives: genesis target ${t.targetKey.toBase58()} twice (700)`);
    seen.add(t.targetKey.toBase58()); sum += t.weight;
  }
  if (sum > BPS) throw new RangeError(`incInitIncentives: genesis weights sum to ${sum} > 10000 (800)`);
  const tail = g.length ? Buffer.concat([Buffer.from([g.length]), ...g.map((t) => Buffer.concat([Buffer.from([t.kind]), t.targetKey.toBuffer(), t.receiptProgram.toBuffer(), le8(t.weight)]))]) : Buffer.alloc(0);
  return new TransactionInstruction({ programId: inc, keys: [w(a.cfg, true), r(a.mint), r(TOKEN_PROGRAM_ID), ...g.map((t) => w(deriveIncTarget(inc, a.cfg, t.targetKey)))],
    data: Buffer.concat([Buffer.from([INC_IX.InitIncentives]), le8(a.initEpochMint), le8(a.rampStep), le8(a.terminalEpochMint), le8(a.epochLenSlots), le8(a.activationDelayEpochs), le8(a.maxTargets), a.govProgram.toBuffer(), a.govRealm.toBuffer(), tail]) });
}
/** The AllocRecord (kind Target) instructions of the genesis targets' records, to send before / with InitIncentives;
 *  `lamports` = the rent of INC_TARGET_SIZE (136 B) bytes. */
export const incAllocGenesisTargets = (inc: PublicKey, a: { payer: PublicKey; cfg: PublicKey; targets: Pick<IncGenesisTarget, "targetKey">[]; lamports: bigint }) =>
  a.targets.map((t) => incAllocRecord(inc, { payer: a.payer, kind: INC_RECORD.Target, record: deriveIncTarget(inc, a.cfg, t.targetKey), cfg: a.cfg, key2: t.targetKey.toBuffer(), lamports: a.lamports }));
/** op 5 AllocRecord: System allocation of a canonical record address; `lamports` = its rent (0 when already funded). */
export function incAllocRecord(inc: PublicKey, a: { payer: PublicKey; kind: 0 | 1 | 2 | 3; record: PublicKey; cfg: PublicKey; key2: Buffer; lamports: bigint }) {
  if (a.key2.length > 32) throw new RangeError("incAllocRecord: key2 is at most 32 bytes");
  return new TransactionInstruction({ programId: inc, keys: [w(a.payer, true), w(a.record), r(SystemProgram.programId)],
    data: Buffer.concat([Buffer.from([INC_IX.AllocRecord, a.kind]), le8(a.lamports), a.cfg.toBuffer(), a.key2, Buffer.alloc(32 - a.key2.length)]) });
}
/** op 1 InitEpochPool (permissionless, only while `epoch` is the current epoch: 803 otherwise). */
export const incInitEpochPool = (inc: PublicKey, a: { cfg: PublicKey; epoch: bigint }) =>
  new TransactionInstruction({ programId: inc, keys: [r(a.cfg), w(deriveIncPool(inc, a.cfg, a.epoch))], data: Buffer.concat([Buffer.from([INC_IX.InitEpochPool]), le8(a.epoch)]) });
/** op 2 SubmitReceipt (permissionless; with `forfeitOwner` the receipt owner signs away the unclaimed score of an
 *  older epoch). Open until claimOpenSlot(epoch) (818 afterwards). The receipt is read-only. */
export const incSubmitReceipt = (inc: PublicKey, a: { cfg: PublicKey; targetKey: PublicKey; epoch: bigint; receipt: PublicKey; forfeitOwner?: PublicKey }) =>
  new TransactionInstruction({ programId: inc, data: Buffer.from([INC_IX.SubmitReceipt, a.forfeitOwner ? 1 : 0]),
    keys: [r(a.cfg), r(deriveIncTarget(inc, a.cfg, a.targetKey)), w(deriveIncPool(inc, a.cfg, a.epoch)), w(deriveIncCheckpoint(inc, a.cfg, a.receipt)), r(a.receipt), ...(a.forfeitOwner ? [r(a.forfeitOwner, true)] : [])] });
/** op 3 ClaimEpoch: the receipt owner mints floor(score x epochMintCap / totalScore) to `destToken`, from
 *  claimOpenSlot(epoch) on (809 before; 808 twice). Needs only the checkpoint — the position stays as it is. */
export const incClaimEpoch = (inc: PublicKey, a: { cfg: PublicKey; epoch: bigint; receipt: PublicKey; owner: PublicKey; mint: PublicKey; destToken: PublicKey }) =>
  new TransactionInstruction({ programId: inc, data: Buffer.from([INC_IX.ClaimEpoch]),
    keys: [r(a.cfg), w(deriveIncPool(inc, a.cfg, a.epoch)), w(deriveIncCheckpoint(inc, a.cfg, a.receipt)), r(a.owner, true), w(a.mint), w(a.destToken), r(deriveIncMintAuthority(inc, a.cfg)), r(TOKEN_PROGRAM_ID)] });
/** op 6 CloseReceiptCheckpoint: owner-signed rent reclaim once claims of its last epoch are open and nothing is
 *  unclaimed (810; `forfeit` gives an unclaimed score up). `dest` defaults to the owner itself (accepted since e016229;
 *  the two metas are then one writable signer account) — any other account works too. */
export const incCloseReceiptCheckpoint = (inc: PublicKey, a: { cfg: PublicKey; receipt: PublicKey; owner: PublicKey; dest?: PublicKey; forfeit?: boolean }) =>
  new TransactionInstruction({ programId: inc, data: Buffer.from(a.forfeit ? [INC_IX.CloseReceiptCheckpoint, 1] : [INC_IX.CloseReceiptCheckpoint]),
    keys: [r(a.cfg), w(deriveIncCheckpoint(inc, a.cfg, a.receipt)), r(a.owner, true), w(a.dest ?? a.owner)] });

// ---------------------------------------------------------------- parsers
export interface IncentiveConfig { mint: PublicKey; govProgram: PublicKey; govRealm: PublicKey; initEpochMint: bigint; rampStep: bigint; terminalEpochMint: bigint; epochLenSlots: bigint; genesisSlot: bigint;
  activationDelayEpochs: bigint; maxTargets: bigint; activeMintBps: bigint; pendingMintBps: bigint; pendingMintActivateEpoch: bigint; targetCount: bigint }
export interface IncentiveTarget { targetKind: number; cfg: PublicKey; targetKey: PublicKey; receiptProgram: PublicKey; activeWeight: bigint; pendingWeight: bigint; pendingActivateEpoch: bigint; targetIndex: bigint }
export interface IncEpochPool { cfg: PublicKey; epoch: bigint; epochMintCap: bigint; totalScore: bigint; totalMinted: bigint }
export interface IncReceiptCheckpoint { hasClaimed: boolean; cfg: PublicKey; target: PublicKey; receiptKey: PublicKey; owner: PublicKey; lastEpoch: bigint; lastCountedSlot: bigint; epochScore: bigint }
function expectAcc(b: Buffer, magic: number, size: number, what: string) {
  if (b.length !== size) throw new Error(`${what}: bad size (${b.length} != ${size})`);
  if (b.readUInt32LE(0) !== magic) throw new Error(`${what}: bad magic 0x${b.readUInt32LE(0).toString(16)}`);
}
export function parseIncentiveConfig(b: Buffer): IncentiveConfig {
  expectAcc(b, MAGIC_INC_CFG, INC_CFG_SIZE, "IncentiveConfig");
  const u = (o: number) => b.readBigUInt64LE(o);
  return { mint: pk(b, 8), govProgram: pk(b, 40), govRealm: pk(b, 72), initEpochMint: u(104), rampStep: u(112), terminalEpochMint: u(120), epochLenSlots: u(128), genesisSlot: u(136),
    activationDelayEpochs: u(144), maxTargets: u(152), activeMintBps: u(160), pendingMintBps: u(168), pendingMintActivateEpoch: u(176), targetCount: u(184) };
}
export function parseIncentiveTarget(b: Buffer): IncentiveTarget {
  expectAcc(b, MAGIC_INC_TARGET, INC_TARGET_SIZE, "IncentiveTarget");
  const u = (o: number) => b.readBigUInt64LE(o);
  return { targetKind: b[4], cfg: pk(b, 8), targetKey: pk(b, 40), receiptProgram: pk(b, 72), activeWeight: u(104), pendingWeight: u(112), pendingActivateEpoch: u(120), targetIndex: u(128) };
}
export function parseIncEpochPool(b: Buffer): IncEpochPool {
  expectAcc(b, MAGIC_INC_POOL, INC_POOL_SIZE, "EpochPool");
  return { cfg: pk(b, 8), epoch: b.readBigUInt64LE(40), epochMintCap: b.readBigUInt64LE(48), totalScore: b.readBigUInt64LE(56), totalMinted: b.readBigUInt64LE(64) };
}
export function parseIncReceiptCheckpoint(b: Buffer): IncReceiptCheckpoint {
  expectAcc(b, MAGIC_INC_CHECKPOINT, INC_CHECKPOINT_SIZE, "ReceiptCheckpoint");
  return { hasClaimed: b[4] === 1, cfg: pk(b, 8), target: pk(b, 40), receiptKey: pk(b, 72), owner: pk(b, 104), lastEpoch: b.readBigUInt64LE(136), lastCountedSlot: b.readBigUInt64LE(144), epochScore: b.readBigUInt64LE(152) };
}
/** The four fields SubmitReceipt reads of a live receipt (vault 152 B or insurance / buffer pool 136 B), or null when
 *  the account is not an initialised receipt. */
export function incReceiptView(b: Buffer | null): { vault: boolean; shares: bigint; pendingShares: bigint; startSlot: bigint; requestSlot: bigint; owner: PublicKey; targetKey: PublicKey } | null {
  if (!b || b.length < 4) return null;
  const magic = b.readUInt32LE(0), vault = b.length === PV_RECEIPT_SIZE && magic === MAGIC_PVREC;
  if (!vault && !(b.length === MODULE_INS_RECEIPT_SIZE && magic === MAGIC_INS_RECEIPT)) return null;
  return { vault, shares: b.readBigUInt64LE(vault ? 72 : 8), pendingShares: b.readBigUInt64LE(88), startSlot: b.readBigUInt64LE(104), requestSlot: b.readBigUInt64LE(112), owner: pk(b, vault ? 40 : 48), targetKey: pk(b, vault ? 8 : 16) };
}

// ---------------------------------------------------------------- exact math
export const incEpochAt = (c: Pick<IncentiveConfig, "genesisSlot" | "epochLenSlots">, slot: bigint): bigint | null => (slot < c.genesisSlot || c.epochLenSlots === 0n ? null : (slot - c.genesisSlot) / c.epochLenSlots);
/** [epochStart, epochEnd) and the slot submissions close / claims open: epochEnd + epochLenSlots / 2 */
export function incEpochSlots(c: Pick<IncentiveConfig, "genesisSlot" | "epochLenSlots">, epoch: bigint) {
  const start = c.genesisSlot + epoch * c.epochLenSlots, end = start + c.epochLenSlots;
  return { start, end, claimOpen: end + (c.epochLenSlots >> 1n) };
}
/** the value in force at `epoch` (target weight, mint rate) */
export const incEffValue = (active: bigint, pending: bigint, activateEpoch: bigint, epoch: bigint) => (activateEpoch !== 0n && epoch >= activateEpoch ? pending : active);
/** What a SubmitReceipt landing at `slot` adds to the receipt's score of `epoch` (handleSubmitReceipt, exact). */
export function incScoreDelta(a: { shares: bigint; pendingShares: bigint; startSlot: bigint; requestSlot: bigint; countedSlot: bigint; weight: bigint; epochLenSlots: bigint; epochStart: bigint; epochEnd: bigint; slot: bigint }): bigint {
  const max = (x: bigint, y: bigint) => (x > y ? x : y), min = (x: bigint, y: bigint) => (x < y ? x : y);
  const from = max(max(a.startSlot, a.epochStart), a.countedSlot), live = min(a.slot, a.epochEnd), to = a.requestSlot !== 0n && a.requestSlot < a.epochEnd ? min(live, a.requestSlot) : live;
  const dt = to > from ? to - from : 0n, active = a.shares > a.pendingShares ? a.shares - a.pendingShares : 0n;
  return (((active * dt) / a.epochLenSlots) * a.weight) / BPS;
}

// ---------------------------------------------------------------- submit before the receipt changes
/** the distributor a deposit / cancel should feed first */
export interface IncBinding { program: PublicKey; cfg: PublicKey;
  /** what to do when the receipt cannot be rolled into the current epoch yet (see the header). Default "throw". */
  onBlocked?: "throw" | "forfeit" | "skip" }
/** the three reads the planner needs (a Connection through `incReader`; a stub in the unit tests) */
export interface IncReader { getAccounts(keys: PublicKey[]): Promise<(Buffer | null)[]>; getSlot(): Promise<bigint>; getRent(size: number): Promise<number> }
export const incReader = (conn: Connection): IncReader => ({
  getAccounts: async (keys) => (await conn.getMultipleAccountsInfo(keys, "confirmed")).map((a) => (a ? Buffer.from(a.data) : null)),
  getSlot: async () => BigInt(await conn.getSlot("confirmed")),
  getRent: (size) => conn.getMinimumBalanceForRentExemption(size),
});
export type IncSubmitStatus = "no-distributor" | "no-target" | "zero-weight" | "no-receipt" | "before-genesis" | "submit" | "claim+submit" | "forfeit+submit" | "blocked-skipped";
export interface IncSubmitPlan { status: IncSubmitStatus; ixs: TransactionInstruction[]; epoch?: bigint; why: string }

/**
 * The plain "submit" helper: the instructions that bring `receipt`'s score of the CURRENT epoch up to now, ready to
 * be put in front of anything that changes the receipt (or sent on their own). `owner` = the receipt's owner, who
 * signs the transaction anyway when it deposits / cancels (needed for a ClaimEpoch of an older epoch or a forfeit);
 * `payer` funds a missing checkpoint / pool record. Returns no instruction when there is nothing to consume.
 */
export async function incSubmitFirst(rd: IncReader, inc: IncBinding | undefined, a: { receipt: PublicKey; targetKey: PublicKey; owner: PublicKey; payer?: PublicKey }): Promise<IncSubmitPlan> {
  if (!inc) return { status: "no-distributor", ixs: [], why: "no incentives distributor configured" };
  const I = inc.program, payer = a.payer ?? a.owner, target = deriveIncTarget(I, inc.cfg, a.targetKey), chk = deriveIncCheckpoint(I, inc.cfg, a.receipt);
  const [cb, tb, rb, kb] = await rd.getAccounts([inc.cfg, target, a.receipt, chk]);
  if (!cb || !tb || tb.length !== INC_TARGET_SIZE || tb.readUInt32LE(0) !== MAGIC_INC_TARGET) return { status: "no-target", ixs: [], why: `no IncentiveTarget for ${a.targetKey.toBase58()} in distributor ${inc.cfg.toBase58()}` };
  const cfg = parseIncentiveConfig(cb), tg = parseIncentiveTarget(tb), rc = incReceiptView(rb);
  if (!rc || rc.shares === 0n) return { status: "no-receipt", ixs: [], why: "the receipt does not exist yet or holds no shares: nothing to consume" };
  const slot = await rd.getSlot(), epoch = incEpochAt(cfg, slot);
  if (epoch === null) return { status: "before-genesis", ixs: [], why: "the distributor has not started" };
  if (incEffValue(tg.activeWeight, tg.pendingWeight, tg.pendingActivateEpoch, epoch) === 0n) return { status: "zero-weight", ixs: [], epoch, why: `the target's weight is 0 in epoch ${epoch}` };
  const hasChk = !!kb && kb.length === INC_CHECKPOINT_SIZE && kb.readUInt32LE(0) === MAGIC_INC_CHECKPOINT, k = hasChk ? parseIncReceiptCheckpoint(kb!) : null;
  const ixs: TransactionInstruction[] = [];
  let status: IncSubmitStatus = "submit", forfeit = false, why = `SubmitReceipt(epoch ${epoch}) first`;
  if (!kb) ixs.push(incAllocRecord(I, { payer, kind: INC_RECORD.Checkpoint, record: chk, cfg: inc.cfg, key2: a.receipt.toBuffer(), lamports: BigInt(await rd.getRent(INC_CHECKPOINT_SIZE)) }));
  const stale = k && k.lastEpoch < epoch && k.epochScore > 0n && !k.hasClaimed ? k : null;
  const [pb, ob] = await rd.getAccounts([deriveIncPool(I, inc.cfg, epoch), ...(stale ? [deriveIncPool(I, inc.cfg, stale.lastEpoch)] : [])]);
  if (stale) {
    const open = incEpochSlots(cfg, stale.lastEpoch).claimOpen;
    const old = ob && ob.length === INC_POOL_SIZE && ob.readUInt32LE(0) === MAGIC_INC_POOL ? parseIncEpochPool(ob) : null;
    if (slot >= open && old && old.totalScore > 0n && old.epochMintCap > 0n) {
      const dest = getAssociatedTokenAddressSync(cfg.mint, a.owner, true);
      ixs.push(createAssociatedTokenAccountIdempotentInstruction(payer, dest, a.owner, cfg.mint), incClaimEpoch(I, { cfg: inc.cfg, epoch: stale.lastEpoch, receipt: a.receipt, owner: a.owner, mint: cfg.mint, destToken: dest }));
      status = "claim+submit"; why = `ClaimEpoch(${stale.lastEpoch}) of the unclaimed score ${stale.epochScore}, then SubmitReceipt(epoch ${epoch})`;
    } else if (slot >= open) { forfeit = true; status = "forfeit+submit"; why = `the unclaimed score of epoch ${stale.lastEpoch} cannot be paid (its pool has nothing to mint): forfeited, then SubmitReceipt(epoch ${epoch})`; }
    else {
      const mode = inc.onBlocked ?? "throw", msg = `the receipt holds an unclaimed score (${stale.epochScore}) of epoch ${stale.lastEpoch} whose claims open at slot ${open} (now ${slot}): it cannot be rolled into epoch ${epoch} before that`;
      if (mode === "throw") throw Object.assign(new Error(`incSubmitFirst: ${msg}. Changing the receipt now would lose its epoch-${epoch} slots so far: do it from slot ${open} on, or pass onBlocked "forfeit" / "skip"`), { readySlot: open });
      if (mode === "skip") return { status: "blocked-skipped", ixs: [], epoch, why: `${msg}; sending without a submit (onBlocked "skip")` };
      forfeit = true; status = "forfeit+submit"; why = `${msg}; forfeited (onBlocked "forfeit")`;
    }
  }
  if (!pb) ixs.push(incAllocRecord(I, { payer, kind: INC_RECORD.Pool, record: deriveIncPool(I, inc.cfg, epoch), cfg: inc.cfg, key2: le8(epoch), lamports: BigInt(await rd.getRent(INC_POOL_SIZE)) }), incInitEpochPool(I, { cfg: inc.cfg, epoch }));
  ixs.push(incSubmitReceipt(I, { cfg: inc.cfg, targetKey: a.targetKey, epoch, receipt: a.receipt, forfeitOwner: forfeit ? a.owner : undefined }));
  return { status, ixs, epoch, why };
}

type PvDepositArgs = Parameters<typeof pvDeposit>[2];
type InsDepositArgs = Parameters<typeof insDeposit>[2];
/** DepositVault with the receipt's score consumed first. A fresh receipt (`receiptSigner`) has nothing to consume.
 *  Put the RefreshLeg instructions the vault needs BEFORE the returned ones. */
export async function pvDepositWithSubmit(rd: IncReader, vaultProgram: PublicKey, v: VaultAccounts, a: PvDepositArgs, inc?: IncBinding, payer?: PublicKey): Promise<TransactionInstruction[]> {
  const pre = inc && !a.receiptSigner ? (await incSubmitFirst(rd, inc, { receipt: a.receipt, targetKey: a.vault, owner: a.owner, payer })).ixs : [];
  return [...pre, pvDeposit(vaultProgram, v, a)];
}
/** CancelWithdrawVault with the receipt's score consumed first (the cancel resets startSlot). */
export async function pvCancelWithdrawWithSubmit(rd: IncReader, vaultProgram: PublicKey, a: { vault: PublicKey; receipt: PublicKey; owner: PublicKey }, inc?: IncBinding, payer?: PublicKey): Promise<TransactionInstruction[]> {
  const pre = inc ? (await incSubmitFirst(rd, inc, { receipt: a.receipt, targetKey: a.vault, owner: a.owner, payer })).ixs : [];
  return [...pre, pvCancelWithdraw(vaultProgram, a)];
}
/** InsuranceModule Deposit (insurance pool or buffer pool) with the receipt's score consumed first. */
export async function insDepositWithSubmit(rd: IncReader, moduleProgram: PublicKey, v: VaultAccounts, a: InsDepositArgs, inc?: IncBinding, payer?: PublicKey): Promise<TransactionInstruction[]> {
  const [pool] = deriveInsPool(moduleProgram, a.market, a.poolCooldownSlots, a.poolWithdrawDelaySlots ?? 0n, a.poolKind ?? 0);
  const pre = inc && !a.receiptSigner ? (await incSubmitFirst(rd, inc, { receipt: a.receipt, targetKey: pool, owner: a.owner, payer })).ixs : [];
  return [...pre, insDeposit(moduleProgram, v, a)];
}
/** InsuranceModule CancelWithdraw with the receipt's score consumed first. The pool (= the target key) is read from
 *  the receipt itself: the cancel instruction does not name it. */
export async function insCancelWithdrawWithSubmit(rd: IncReader, moduleProgram: PublicKey, a: { receipt: PublicKey; owner: PublicKey }, inc?: IncBinding, payer?: PublicKey): Promise<TransactionInstruction[]> {
  let pre: TransactionInstruction[] = [];
  if (inc) { const view = incReceiptView((await rd.getAccounts([a.receipt]))[0]); if (view && !view.vault) pre = (await incSubmitFirst(rd, inc, { receipt: a.receipt, targetKey: view.targetKey, owner: a.owner, payer })).ixs; }
  return [...pre, insCancelWithdraw(moduleProgram, a)];
}
