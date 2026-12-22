/**
 * IncentivesModule client (`incentives_module.so`, percolator-lean 14ab47d — DEVNET ONLY, not part of the live mainnet
 * set): the minimum needed to keep a receipt's reward score when its owner changes it, InitIncentives, and the veto.
 * 14ab47d vs fe3ad04 (#95-B, layouts / PDAs / every other instruction unchanged): SubmitReceipt is OWNER-SIGNED on every
 *   call — a 6th account, the receipt owner (receipt @40 vault / @48 insurance + buffer), signer (MissingRequiredSignature
 *   unsigned; 816 another key or a duplicate; NotEnoughAccountKeys with 5 accounts). Nobody can submit (or keep) a
 *   receipt for anyone else: no keeper / relayer can score other people's receipts. And a submit that credits 0 (floor
 *   of activeShares x slots / epochLenSlots) no longer moves checkpoint.lastCountedSlot: before, an early zero-credit
 *   submit of a small receipt threw its uncounted slots away (a stranger could zero a sub-epoch holder's epoch). It still
 *   rolls the checkpoint into the pool's epoch (lastEpoch, score reset) like before. A 5-account submit built for
 *   fe3ad04 is refused; this client's 6-account submit also lands on fe3ad04 (it ignores the extra signer there).
 * fe3ad04 vs 8b17ebc (#94, cross-target reward dilution): every target gets its OWN EpochPool per epoch,
 *   ["incp", TARGET RECORD, epoch u64 LE] (the IncentiveTarget record address ["inct", cfg, targetKey], not cfg), 104 B
 *   (+ target pubkey @72), freezing targetCap = floor(floor(baseEpochMint(e) x mintBps / 10000) x targetWeight(e) / 10000)
 *   (incTargetCap). InitEpochPool takes [cfg, target record, pool]; AllocRecord kind Pool is keyed (target record,
 *   epoch); SubmitReceipt / ClaimEpoch require pool.target == the target / checkpoint.target (802). Scores are RAW
 *   share-time within the target: floor(activeShares x slots / epochLenSlots) — the weight is applied once, in the cap.
 *   IncentiveConfig 200 -> 208 B (+ weightReserve u64 @200 = the sum over targets of max(active, pending if scheduled
 *   higher), incWeightBound): genesis / AddTarget / SetTargetWeight answer 800 when it would pass 10000
 *   (incWeightReserveAfter); VetoPendingActivation gives the vetoed part back. New 800s: a genesis target whose
 *   floor(initEpochMint x weight / 10000) is 0, and SubmitReceipt into a pool whose cap is 0 (a weight-0 / rate-0 epoch).
 *   8b17ebc distributors (200 B cfg, 72 B pools) are NOT readable by fe3ad04 nor by this client: a new distributor is needed.
 * 8b17ebc vs 2728492: IncentiveConfig 192 -> 200 B (+ pendingMintPropId u64 @192) and IncentiveTarget 136 -> 144 B
 * (+ pendingPropId u64 @136): ApplyGovProposal records the proposalId of the change it schedules; new op 8
 * VetoPendingActivation (incVetoPendingActivation) clears that pending change once governance marked the proposal
 * vetoed (governance-module.ts govVetoProposal), only while its activation epoch is still in the future. Accounts made
 * by 2728492 (192 / 136 B) are NOT readable by 8b17ebc (exact-size checks): a new distributor is needed.
 * 2728492 vs e016229: InitIncentives takes an OPTIONAL genesis-target tail (`incInitIncentives`, the genesis-deadlock
 * fix); the 113-byte form, every other instruction, the layouts and the PDAs are unchanged. e016229 vs e9d9b6f:
 * CloseReceiptCheckpoint accepts the signing owner itself as `dest` (e9d9b6f rejected that duplicate account with 800).
 *
 * WHY THIS EXISTS (owner rule: "a top up should happen after the receipt is consumed for rewards")
 *   SubmitReceipt scores `floor(activeShares x slots / epochLenSlots)` (fe3ad04; the target's weight is in its pool's cap) over the slots since
 *   max(receipt.startSlot, epochStart, checkpoint.lastCountedSlot), with the receipt's CURRENT shares. Every Deposit
 *   onto an existing receipt and every CancelWithdraw sets receipt.startSlot = now (vault receipts and insurance /
 *   buffer pool receipts alike) — BY DESIGN. So the slots of the epoch before a top-up / cancel are only paid if the
 *   receipt was submitted BEFORE it: devnet, raw top-up of $1 at slot 36 of 40 -> 12.5 % of the epoch's score.
 *   The client therefore puts `SubmitReceipt` in front of the change IN THE SAME TRANSACTION whenever the receipt's
 *   vault / pool is a registered incentive target:
 *     pvDepositWithSubmit / pvCancelWithdrawWithSubmit / insDepositWithSubmit / insCancelWithdrawWithSubmit
 *     pvRequestWithdrawWithSubmit / insRequestWithdrawWithSubmit (a request scores the epoch so far with the UNQUEUED
 *       shares only and stops the count at the request slot: a full request without a submit first loses the epoch so far)
 *   Without an `inc` argument, or when no target is registered for the vault / pool, they return exactly the one
 *   instruction of the raw builder. `incSubmitNow` is the plain "submit for rewards" action (nothing changes after it).
 *
 * WHAT incSubmitFirst PREPENDS (the submits and the claim are signed by the receipt owner — the wrappers' `owner`, who
 * signs the change anyway; the planner plans nothing for a receipt `owner` does not own: status "not-owner"):
 *   [AllocRecord checkpoint]            when the receipt has no ReceiptCheckpoint yet (160 B, payer funds the rent)
 *   [create ATA, ClaimEpoch(old)]       when the checkpoint still holds an UNCLAIMED score of an older epoch whose
 *                                       claims are open: a receipt cannot be rolled into a later epoch otherwise
 *                                       (807). If that pool has nothing to pay the score is forfeited instead.
 *   [AllocRecord pool, InitEpochPool]   when nobody has opened the TARGET's pool of the current epoch yet (104 B,
 *                                       never refunded); nothing at all when that pool's cap is / would be 0 (800)
 *   SubmitReceipt(current epoch)        — or SubmitReceipt(PREVIOUS epoch) inside its grace window (first half of
 *                                       the current epoch, before claimOpenSlot = epochEnd + epochLenSlots / 2)
 *                                       while the receipt still has slots of it to count: see incSubmitFirst.
 *   The setup part (records, ATA, old claim) may go in an earlier transaction: incSplitSetup.
 *   THE GRACE WINDOW TRADE-OFF: there, a change costs either the previous epoch's uncounted slots or the current
 *   epoch's slots so far (an unclaimed previous score cannot be rolled forward before its claims open). `onBlocked`:
 *   "throw" (default: do the change after `readySlot`), "skip" (keep the previous epoch) or "forfeit" (keep the
 *   current one). When the current epoch has nothing countable yet (e.g. cancelling a queued receipt) nothing is lost
 *   and the change goes through. (Before this fix the helper rolled a receipt that had not been submitted for the
 *   previous epoch into the current one, which made the WHOLE previous epoch unsubmittable: 806.)
 *
 * WHAT A USER SEES: incRewardStatus / incRewardStatusFor (owed, estimate vs final, when claims open, the next
 * action), discoverIncCheckpoints (checkpoints of receipts already closed), incClaimIxs (claim into the owner's own
 * ATA), and errors.ts explainLeanError (program-aware error text).
 *
 * Layouts (Percolator/IncentivesModule.lean, fe3ad04 = 14ab47d): IncentiveConfig 208 B, IncentiveTarget 144 B, EpochPool 104 B,
 * ReceiptCheckpoint 160 B, AppliedProposal 80 B. PDAs: mint authority ["incm", cfg], pool ["incp", target record, epoch u64 LE],
 * checkpoint ["incc", cfg, receipt], target ["inct", cfg, targetKey], applied ["inca", cfg, proposal].
 * targetKey = the PercolatorVault state key (vault receipts) or the InsuranceModule pool PDA (insurance / buffer).
 */
import { Connection, PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { TOKEN_PROGRAM_ID } from "./constants.js";
import type { VaultAccounts } from "./instructions.js";
import { deriveInsPool, insCancelWithdraw, insDeposit, insRequestWithdraw, MAGIC_INS_RECEIPT, MODULE_INS_RECEIPT_SIZE } from "./insurance-module.js";
import { MAGIC_PVREC, PV_RECEIPT_SIZE, pvCancelWithdraw, pvDeposit, pvRequestWithdraw } from "./percolator-vault.js";

export const INC_CFG_SIZE = 208, INC_TARGET_SIZE = 144, INC_POOL_SIZE = 104, INC_CHECKPOINT_SIZE = 160, INC_APPLIED_SIZE = 80;
export const MAGIC_INC_CFG = 0x47434e49, MAGIC_INC_TARGET = 0x54434e49, MAGIC_INC_POOL = 0x50434e49, MAGIC_INC_CHECKPOINT = 0x4b434e49;
export const INC_IX = { InitIncentives: 0, InitEpochPool: 1, SubmitReceipt: 2, ClaimEpoch: 3, ApplyGovProposal: 4, AllocRecord: 5, CloseReceiptCheckpoint: 6, CloseAppliedProposal: 7, VetoPendingActivation: 8 } as const;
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
/** fe3ad04: the EpochPool of ONE target: ["incp", target RECORD (deriveIncTarget), epoch u64 LE] (8b17ebc: cfg). */
export const deriveIncPool = (inc: PublicKey, targetRecord: PublicKey, epoch: bigint) => pda(inc, Buffer.from("incp"), targetRecord.toBuffer(), le8(epoch));
/** the EpochPool of the target registered for `targetKey` (vault state / insurance or buffer pool PDA) */
export const deriveIncPoolFor = (inc: PublicKey, cfg: PublicKey, targetKey: PublicKey, epoch: bigint) => deriveIncPool(inc, deriveIncTarget(inc, cfg, targetKey), epoch);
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
/** op 0 InitIncentives. `cfg` = a fresh 208 B (INC_CFG_SIZE) account owned by the program that SIGNS; the mint's authority must
 *  already be the PDA ["incm", cfg] with no freeze authority (801 otherwise). Data: `[0, initEpochMint, rampStep,
 *  terminalEpochMint, epochLenSlots, activationDelayEpochs, maxTargets, govProgram, govRealm]` (113 B).
 *  percolator-lean 2728492 (the genesis-deadlock fix): optional genesis targets, appended as `[count u8, count x (kind
 *  u8, targetKey 32, receiptProgram 32, weight u64)]` with each target's record ["inct", cfg, targetKey] passed
 *  writable after tokProg, in the same order. Every record must be allocated beforehand (AllocRecord kind Target, see
 *  `incAllocGenesisTargets`: it does not read cfg, so it can run before or in the same transaction). The program
 *  checks count 1..255, count <= maxTargets (815), each weight 1..10000 and their sum <= 10000 (800; fe3ad04 stores
 *  that sum as cfg.weightReserve), floor(initEpochMint x weight / 10000) > 0 for each (800, fe3ad04), the canonical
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
    if ((a.initEpochMint * t.weight) / BPS === 0n) throw new RangeError(`incInitIncentives: genesis target ${t.targetKey.toBase58()}: floor(initEpochMint ${a.initEpochMint} x weight ${t.weight} / 10000) = 0 — its slice of the first epoch would be 0 (fe3ad04 answers 800)`);
    if (seen.has(t.targetKey.toBase58())) throw new RangeError(`incInitIncentives: genesis target ${t.targetKey.toBase58()} twice (700)`);
    seen.add(t.targetKey.toBase58()); sum += t.weight;
  }
  if (sum > BPS) throw new RangeError(`incInitIncentives: genesis weights sum to ${sum} > 10000 (800)`);
  const tail = g.length ? Buffer.concat([Buffer.from([g.length]), ...g.map((t) => Buffer.concat([Buffer.from([t.kind]), t.targetKey.toBuffer(), t.receiptProgram.toBuffer(), le8(t.weight)]))]) : Buffer.alloc(0);
  return new TransactionInstruction({ programId: inc, keys: [w(a.cfg, true), r(a.mint), r(TOKEN_PROGRAM_ID), ...g.map((t) => w(deriveIncTarget(inc, a.cfg, t.targetKey)))],
    data: Buffer.concat([Buffer.from([INC_IX.InitIncentives]), le8(a.initEpochMint), le8(a.rampStep), le8(a.terminalEpochMint), le8(a.epochLenSlots), le8(a.activationDelayEpochs), le8(a.maxTargets), a.govProgram.toBuffer(), a.govRealm.toBuffer(), tail]) });
}
/** The AllocRecord (kind Target) instructions of the genesis targets' records, to send before / with InitIncentives;
 *  `lamports` = the rent of INC_TARGET_SIZE (144 B) bytes. */
export const incAllocGenesisTargets = (inc: PublicKey, a: { payer: PublicKey; cfg: PublicKey; targets: Pick<IncGenesisTarget, "targetKey">[]; lamports: bigint }) =>
  a.targets.map((t) => incAllocRecord(inc, { payer: a.payer, kind: INC_RECORD.Target, record: deriveIncTarget(inc, a.cfg, t.targetKey), cfg: a.cfg, key2: t.targetKey.toBuffer(), lamports: a.lamports }));
/** op 5 AllocRecord: System allocation of a canonical record address; `lamports` = its rent (0 when already funded).
 *  The record's seeds are (`cfg`, `key2`) — EXCEPT kind Pool (fe3ad04): (target record, epoch), so pass the target
 *  RECORD as `cfg` there, or use incAllocPool. */
export function incAllocRecord(inc: PublicKey, a: { payer: PublicKey; kind: 0 | 1 | 2 | 3; record: PublicKey; cfg: PublicKey; key2: Buffer; lamports: bigint }) {
  if (a.key2.length > 32) throw new RangeError("incAllocRecord: key2 is at most 32 bytes");
  return new TransactionInstruction({ programId: inc, keys: [w(a.payer, true), w(a.record), r(SystemProgram.programId)],
    data: Buffer.concat([Buffer.from([INC_IX.AllocRecord, a.kind]), le8(a.lamports), a.cfg.toBuffer(), a.key2, Buffer.alloc(32 - a.key2.length)]) });
}
/** AllocRecord kind Pool (fe3ad04): the EpochPool record of the target registered for `targetKey`, keyed
 *  (target record, epoch); `lamports` = the rent of INC_POOL_SIZE (104 B). */
export const incAllocPool = (inc: PublicKey, a: { payer: PublicKey; cfg: PublicKey; targetKey: PublicKey; epoch: bigint; lamports: bigint }) => {
  const t = deriveIncTarget(inc, a.cfg, a.targetKey);
  return incAllocRecord(inc, { payer: a.payer, kind: INC_RECORD.Pool, record: deriveIncPool(inc, t, a.epoch), cfg: t, key2: le8(a.epoch), lamports: a.lamports });
};
/** op 1 InitEpochPool (permissionless, only while `epoch` is the current epoch: 803 otherwise). fe3ad04: one pool per
 *  TARGET, accounts [cfg, target record, pool]; it freezes epochMintCap = incTargetCap (the target's slice). */
export const incInitEpochPool = (inc: PublicKey, a: { cfg: PublicKey; targetKey: PublicKey; epoch: bigint }) => {
  const t = deriveIncTarget(inc, a.cfg, a.targetKey);
  return new TransactionInstruction({ programId: inc, keys: [r(a.cfg), r(t), w(deriveIncPool(inc, t, a.epoch))], data: Buffer.concat([Buffer.from([INC_IX.InitEpochPool]), le8(a.epoch)]) });
};
/** op 2 SubmitReceipt, OWNER-SIGNED (14ab47d, #95-B): [cfg, target record, pool w, checkpoint w, receipt, owner
 *  signer] + [2, forfeit u8]. `owner` = the receipt's owner (receipt @40 vault / @48 pool), on every call: unsigned ->
 *  MissingRequiredSignature, another key -> 816. `forfeit` gives up the unclaimed score of an older epoch. Open until
 *  claimOpenSlot(epoch) (818 afterwards). The receipt is read-only. The pool is the target's own (802 for another
 *  target's), and a pool whose cap is 0 refuses every submit (800). A submit that credits 0 leaves lastCountedSlot as it
 *  was (14ab47d). fe3ad04 reads only the first 5 accounts (and the 6th as the forfeit signer). */
export const incSubmitReceipt = (inc: PublicKey, a: { cfg: PublicKey; targetKey: PublicKey; epoch: bigint; receipt: PublicKey; owner: PublicKey; forfeit?: boolean }) => {
  const t = deriveIncTarget(inc, a.cfg, a.targetKey);
  return new TransactionInstruction({ programId: inc, data: Buffer.from([INC_IX.SubmitReceipt, a.forfeit ? 1 : 0]),
    keys: [r(a.cfg), r(t), w(deriveIncPool(inc, t, a.epoch)), w(deriveIncCheckpoint(inc, a.cfg, a.receipt)), r(a.receipt), r(a.owner, true)] });
};
/** op 3 ClaimEpoch: the receipt owner mints floor(score x epochMintCap / totalScore) to `destToken`, from
 *  claimOpenSlot(epoch) on (809 before; 808 twice). Needs only the checkpoint — the position stays as it is.
 *  fe3ad04: the pool is the one of the checkpoint's target: `targetRecord` = checkpoint.target (the IncentiveTarget
 *  record address; 802 for another target's pool). The account list is unchanged. */
export const incClaimEpoch = (inc: PublicKey, a: { cfg: PublicKey; targetRecord: PublicKey; epoch: bigint; receipt: PublicKey; owner: PublicKey; mint: PublicKey; destToken: PublicKey }) =>
  new TransactionInstruction({ programId: inc, data: Buffer.from([INC_IX.ClaimEpoch]),
    keys: [r(a.cfg), w(deriveIncPool(inc, a.targetRecord, a.epoch)), w(deriveIncCheckpoint(inc, a.cfg, a.receipt)), r(a.owner, true), w(a.mint), w(a.destToken), r(deriveIncMintAuthority(inc, a.cfg)), r(TOKEN_PROGRAM_ID)] });
/** op 6 CloseReceiptCheckpoint: owner-signed rent reclaim once claims of its last epoch are open and nothing is
 *  unclaimed (810; `forfeit` gives an unclaimed score up). `dest` defaults to the owner itself (accepted since e016229;
 *  the two metas are then one writable signer account) — any other account works too. */
export const incCloseReceiptCheckpoint = (inc: PublicKey, a: { cfg: PublicKey; receipt: PublicKey; owner: PublicKey; dest?: PublicKey; forfeit?: boolean }) =>
  new TransactionInstruction({ programId: inc, data: Buffer.from(a.forfeit ? [INC_IX.CloseReceiptCheckpoint, 1] : [INC_IX.CloseReceiptCheckpoint]),
    keys: [r(a.cfg), w(deriveIncCheckpoint(inc, a.cfg, a.receipt)), r(a.owner, true), w(a.dest ?? a.owner)] });
export const deriveIncApplied = (inc: PublicKey, cfg: PublicKey, prop: PublicKey) => pda(inc, Buffer.from("inca"), cfg.toBuffer(), prop.toBuffer());
/** The IncentiveTarget record a governance proposal acts on: AddTarget (0) -> ["inct", cfg, targetKey] (targetKey =
 *  the vault / pool); SetTargetWeight (1) -> targetKey IS the record; SetMintRateBps (2) -> none. */
export function incProposalTarget(inc: PublicKey, cfg: PublicKey, p: { actionKind: number; targetKey: PublicKey }): PublicKey | null {
  if (p.actionKind === 0) return deriveIncTarget(inc, cfg, p.targetKey);
  if (p.actionKind === 1) return p.targetKey;
  return null;
}
/** op 4 ApplyGovProposal (permissionless): [cfg w, prop, applied w (allocate it first: AllocRecord kind Applied),
 *  target w]. For SetMintRateBps the target slot is not read: any account (default the System program). */
export const incApplyGovProposal = (inc: PublicKey, a: { cfg: PublicKey; prop: PublicKey; target?: PublicKey | null }) =>
  new TransactionInstruction({ programId: inc, data: Buffer.from([INC_IX.ApplyGovProposal]),
    keys: [w(a.cfg), r(a.prop), w(deriveIncApplied(inc, a.cfg, a.prop)), w(a.target ?? SystemProgram.programId)] });
/** op 7 CloseAppliedProposal (permissionless after the apply deadline; rent to `dest`) */
export const incCloseAppliedProposal = (inc: PublicKey, a: { cfg: PublicKey; prop: PublicKey; dest: PublicKey }) =>
  new TransactionInstruction({ programId: inc, data: Buffer.from([INC_IX.CloseAppliedProposal]), keys: [r(a.cfg), r(a.prop), w(deriveIncApplied(inc, a.cfg, a.prop)), w(a.dest)] });
/** op 8 VetoPendingActivation (percolator-lean 8b17ebc; permissionless, CPI-free, instant): [cfg w, origProp, target w].
 *  Needs origProp.passed == 2 (vetoed by governance op 10, else 813), the change still pending (its activation epoch >
 *  the current epoch, else 800) and the distributor's pending change to be THIS proposal's (pendingMintPropId /
 *  target.pendingPropId == origProp.proposalId, else 800). Clears pendingMintBps / pendingWeight (+ their activate
 *  epoch and prop id); for an unactivated AddTarget it also sets the target's magic to 0 and decrements targetCount.
 *  fe3ad04: cfg.weightReserve := weightReserve - incWeightBound(target before) + activeWeight (the vetoed raise is freed).
 *  The program always reads 3 accounts: for SetMintRateBps `target` is ignored (the System program is passed). */
export function incVetoPendingActivation(inc: PublicKey, a: { cfg: PublicKey; origProp: PublicKey; prop: { actionKind: number; targetKey: PublicKey } }) {
  const t = incProposalTarget(inc, a.cfg, a.prop);
  if (a.prop.actionKind > 2) throw new RangeError(`incVetoPendingActivation: actionKind ${a.prop.actionKind} schedules nothing (0 AddTarget, 1 SetTargetWeight, 2 SetMintRateBps)`);
  return new TransactionInstruction({ programId: inc, data: Buffer.from([INC_IX.VetoPendingActivation]),
    keys: [w(a.cfg), r(a.origProp), t ? w(t) : r(SystemProgram.programId)] });
}

// ---------------------------------------------------------------- parsers
export interface IncentiveConfig { mint: PublicKey; govProgram: PublicKey; govRealm: PublicKey; initEpochMint: bigint; rampStep: bigint; terminalEpochMint: bigint; epochLenSlots: bigint; genesisSlot: bigint;
  activationDelayEpochs: bigint; maxTargets: bigint; activeMintBps: bigint; pendingMintBps: bigint; pendingMintActivateEpoch: bigint; targetCount: bigint;
  /** 8b17ebc: proposalId of the SetMintRateBps proposal whose pendingMintBps is scheduled (0 when none) */
  pendingMintPropId: bigint;
  /** fe3ad04: the sum over registered targets of incWeightBound (max(active, pending when scheduled higher)); <= 10000 */
  weightReserve: bigint }
export interface IncentiveTarget { targetKind: number; cfg: PublicKey; targetKey: PublicKey; receiptProgram: PublicKey; activeWeight: bigint; pendingWeight: bigint; pendingActivateEpoch: bigint; targetIndex: bigint;
  /** 8b17ebc: proposalId of the AddTarget / SetTargetWeight proposal whose pendingWeight is scheduled (0 for genesis targets) */
  pendingPropId: bigint }
/** fe3ad04: one target's pool of one epoch; epochMintCap = that target's slice (incTargetCap), `target` = its record */
export interface IncEpochPool { cfg: PublicKey; epoch: bigint; epochMintCap: bigint; totalScore: bigint; totalMinted: bigint; target: PublicKey }
export interface IncReceiptCheckpoint { hasClaimed: boolean; cfg: PublicKey; target: PublicKey; receiptKey: PublicKey; owner: PublicKey; lastEpoch: bigint; lastCountedSlot: bigint; epochScore: bigint }
function expectAcc(b: Buffer, magic: number, size: number, what: string) {
  if (b.length !== size) throw new Error(`${what}: bad size (${b.length} != ${size})`);
  if (b.readUInt32LE(0) !== magic) throw new Error(`${what}: bad magic 0x${b.readUInt32LE(0).toString(16)}`);
}
export function parseIncentiveConfig(b: Buffer): IncentiveConfig {
  expectAcc(b, MAGIC_INC_CFG, INC_CFG_SIZE, "IncentiveConfig");
  const u = (o: number) => b.readBigUInt64LE(o);
  return { mint: pk(b, 8), govProgram: pk(b, 40), govRealm: pk(b, 72), initEpochMint: u(104), rampStep: u(112), terminalEpochMint: u(120), epochLenSlots: u(128), genesisSlot: u(136),
    activationDelayEpochs: u(144), maxTargets: u(152), activeMintBps: u(160), pendingMintBps: u(168), pendingMintActivateEpoch: u(176), targetCount: u(184), pendingMintPropId: u(192), weightReserve: u(200) };
}
export function parseIncentiveTarget(b: Buffer): IncentiveTarget {
  expectAcc(b, MAGIC_INC_TARGET, INC_TARGET_SIZE, "IncentiveTarget");
  const u = (o: number) => b.readBigUInt64LE(o);
  return { targetKind: b[4], cfg: pk(b, 8), targetKey: pk(b, 40), receiptProgram: pk(b, 72), activeWeight: u(104), pendingWeight: u(112), pendingActivateEpoch: u(120), targetIndex: u(128), pendingPropId: u(136) };
}
export function parseIncEpochPool(b: Buffer): IncEpochPool {
  expectAcc(b, MAGIC_INC_POOL, INC_POOL_SIZE, "EpochPool");
  return { cfg: pk(b, 8), epoch: b.readBigUInt64LE(40), epochMintCap: b.readBigUInt64LE(48), totalScore: b.readBigUInt64LE(56), totalMinted: b.readBigUInt64LE(64), target: pk(b, 72) };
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
/** What a SubmitReceipt landing at `slot` adds to the receipt's score of `epoch` (handleSubmitReceipt, exact).
 *  fe3ad04: raw share-time, floor(activeShares x dt / epochLenSlots) — no weight factor (the weight is in the cap). */
export function incScoreDelta(a: { shares: bigint; pendingShares: bigint; startSlot: bigint; requestSlot: bigint; countedSlot: bigint; epochLenSlots: bigint; epochStart: bigint; epochEnd: bigint; slot: bigint }): bigint {
  const max = (x: bigint, y: bigint) => (x > y ? x : y), min = (x: bigint, y: bigint) => (x < y ? x : y);
  const from = max(max(a.startSlot, a.epochStart), a.countedSlot), live = min(a.slot, a.epochEnd), to = a.requestSlot !== 0n && a.requestSlot < a.epochEnd ? min(live, a.requestSlot) : live;
  const dt = to > from ? to - from : 0n, active = a.shares > a.pendingShares ? a.shares - a.pendingShares : 0n;
  return (active * dt) / a.epochLenSlots;
}
/** baseEpochMint: min(terminal, init + e x ramp) (overflow-free when init <= terminal), exact */
export function incBaseEpochMint(c: Pick<IncentiveConfig, "initEpochMint" | "rampStep" | "terminalEpochMint">, e: bigint): bigint {
  if (c.rampStep === 0n) return c.initEpochMint;
  return e > (c.terminalEpochMint - c.initEpochMint) / c.rampStep ? c.terminalEpochMint : c.initEpochMint + e * c.rampStep;
}
/** fe3ad04: the epochMintCap InitEpochPool freezes for `target` in `epoch`: floor(floor(baseEpochMint(e) x mintBps(e) /
 *  10000) x weight(e) / 10000). A target's pool never pays more than this, whatever other targets' receipts do; 0 means
 *  every SubmitReceipt into that pool is refused (800). */
export function incTargetCap(cfg: Pick<IncentiveConfig, "initEpochMint" | "rampStep" | "terminalEpochMint" | "activeMintBps" | "pendingMintBps" | "pendingMintActivateEpoch">,
  target: Pick<IncentiveTarget, "activeWeight" | "pendingWeight" | "pendingActivateEpoch">, epoch: bigint): bigint {
  const bps = incEffValue(cfg.activeMintBps, cfg.pendingMintBps, cfg.pendingMintActivateEpoch, epoch);
  const budget = (incBaseEpochMint(cfg, epoch) * bps) / BPS;
  return (budget * incEffValue(target.activeWeight, target.pendingWeight, target.pendingActivateEpoch, epoch)) / BPS;
}
/** fe3ad04 targetWeightBound: the most this target can weigh at any epoch while its slots are stored — what it holds
 *  of cfg.weightReserve. NOTE: after a DECREASE activates, active still holds the OLD weight in the record, so the
 *  bound (and the reserve) stays at the old weight until another SetTargetWeight of that target is applied. */
export const incWeightBound = (t: Pick<IncentiveTarget, "activeWeight" | "pendingWeight" | "pendingActivateEpoch">) =>
  (t.pendingActivateEpoch !== 0n && t.pendingWeight > t.activeWeight ? t.pendingWeight : t.activeWeight);
/** fe3ad04: what ApplyGovProposal would make cfg.weightReserve, or why it answers 800. AddTarget: reserve + newValue.
 *  SetTargetWeight (`target` = the record as it is, `currentEpoch` = the apply's epoch): reserve - bound(target) +
 *  max(newValue, weight in force now). Both must stay <= 10000. */
export function incWeightReserveAfter(cfg: Pick<IncentiveConfig, "weightReserve">, p: { actionKind: number; newValue: bigint }, target: Pick<IncentiveTarget, "activeWeight" | "pendingWeight" | "pendingActivateEpoch"> | null, currentEpoch: bigint):
  { ok: true; reserve: bigint } | { ok: false; reserve: bigint; why: string } {
  if (p.actionKind === 0) {
    const n = cfg.weightReserve + p.newValue;
    return n <= BPS ? { ok: true, reserve: n } : { ok: false, reserve: n, why: `AddTarget weight ${p.newValue}: weightReserve ${cfg.weightReserve} + ${p.newValue} = ${n} > 10000 (800) — ${BPS - cfg.weightReserve} bps are free` };
  }
  if (p.actionKind === 1) {
    if (!target) return { ok: false, reserve: cfg.weightReserve, why: "SetTargetWeight of a target that is not registered" };
    const old = incWeightBound(target), eff = incEffValue(target.activeWeight, target.pendingWeight, target.pendingActivateEpoch, currentEpoch);
    if (cfg.weightReserve < old) return { ok: false, reserve: cfg.weightReserve, why: `weightReserve ${cfg.weightReserve} < this target's bound ${old} (800)` };
    const n = cfg.weightReserve - old + (p.newValue > eff ? p.newValue : eff);
    return n <= BPS ? { ok: true, reserve: n } : { ok: false, reserve: n, why: `SetTargetWeight ${p.newValue}: weightReserve ${cfg.weightReserve} - this target's ${old} + max(${p.newValue}, ${eff} in force) = ${n} > 10000 (800)` };
  }
  return { ok: true, reserve: cfg.weightReserve };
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
export type IncSubmitStatus = "no-distributor" | "no-target" | "zero-weight" | "zero-cap" | "no-receipt" | "not-owner" | "before-genesis" | "submit" | "claim+submit" | "forfeit+submit" | "blocked-skipped"
  | "submit-prev" | "wait" | "claim" | "nothing";
export interface IncSubmitPlan { status: IncSubmitStatus; ixs: TransactionInstruction[]; epoch?: bigint; why: string }

/**
 * The instructions that bring `receipt`'s score up to now, ready to be put in front of anything that changes the
 * receipt (a top-up, a cancel, a withdraw request) — or, with `standalone: true` (= incSubmitNow), sent on their own.
 * `owner` = the receipt's owner, who signs the transaction anyway when it deposits / cancels, and who must sign every
 * SubmitReceipt (14ab47d) and ClaimEpoch: a receipt whose owner is not `owner` gets nothing planned ("not-owner": nobody
 * can submit another wallet's receipt); `payer` funds a missing checkpoint / pool record.
 *
 * THE GRACE WINDOW (first half of epoch E, before claimOpenSlot(E-1)): SubmitReceipt(E-1) is still open and counts the
 * receipt's slots of E-1 that no submit has counted yet — the WHOLE epoch for a receipt nobody submitted in E-1 —
 * while a SubmitReceipt(E) would roll the checkpoint into E and make E-1 unsubmittable for good (806). And once E-1
 * holds a score, nothing can roll the receipt into E before that score's claims open (807). So in that window:
 *   - standalone: SubmitReceipt(E-1) ("submit-prev"); nothing more is possible until claimOpenSlot(E-1) ("wait").
 *   - before a change (which resets the receipt's startSlot): the change costs EITHER the uncounted slots of E-1 OR the
 *     slots of E so far (when nothing of E is countable yet — e.g. a queued receipt being cancelled — it costs nothing:
 *     the "skip" path is taken whatever onBlocked says). onBlocked "throw" (default): refuse, with `readySlot` =
 *     claimOpenSlot(E-1); "skip": keep
 *     E-1 (SubmitReceipt(E-1), then the change; E's slots so far are lost); "forfeit": keep E so far (an unclaimed
 *     E-1 score is forfeited, owner-signed; uncounted E-1 slots are given up).
 * Returns no instruction when there is nothing to consume.
 */
export async function incSubmitFirst(rd: IncReader, inc: IncBinding | undefined, a: { receipt: PublicKey; targetKey: PublicKey; owner: PublicKey; payer?: PublicKey; standalone?: boolean }): Promise<IncSubmitPlan> {
  if (!inc) return { status: "no-distributor", ixs: [], why: "no incentives distributor configured" };
  const I = inc.program, payer = a.payer ?? a.owner, target = deriveIncTarget(I, inc.cfg, a.targetKey), chk = deriveIncCheckpoint(I, inc.cfg, a.receipt);
  const [cb, tb, rb, kb] = await rd.getAccounts([inc.cfg, target, a.receipt, chk]);
  if (!cb || !tb || tb.length !== INC_TARGET_SIZE || tb.readUInt32LE(0) !== MAGIC_INC_TARGET) return { status: "no-target", ixs: [], why: `no IncentiveTarget for ${a.targetKey.toBase58()} in distributor ${inc.cfg.toBase58()}` };
  const cfg = parseIncentiveConfig(cb), tg = parseIncentiveTarget(tb), rc = incReceiptView(rb);
  if (!rc || rc.shares === 0n) return { status: "no-receipt", ixs: [], why: "the receipt does not exist yet or holds no shares: nothing to consume" };
  // 14ab47d: SubmitReceipt needs the receipt owner's signature (816 / MissingRequiredSignature): plan nothing `owner` cannot sign
  if (!rc.owner.equals(a.owner)) return { status: "not-owner", ixs: [], why: `the receipt is owned by ${rc.owner.toBase58()}, not ${a.owner.toBase58()}: only its owner can submit it (SubmitReceipt is owner-signed)` };
  const slot = await rd.getSlot(), epoch = incEpochAt(cfg, slot);
  if (epoch === null) return { status: "before-genesis", ixs: [], why: "the distributor has not started" };
  const weightAt = (e: bigint) => incEffValue(tg.activeWeight, tg.pendingWeight, tg.pendingActivateEpoch, e);
  const hasChk = !!kb && kb.length === INC_CHECKPOINT_SIZE && kb.readUInt32LE(0) === MAGIC_INC_CHECKPOINT, k = hasChk ? parseIncReceiptCheckpoint(kb!) : null;
  const prevE = epoch > 0n && slot < incEpochSlots(cfg, epoch - 1n).claimOpen ? epoch - 1n : null;
  if (weightAt(epoch) === 0n && (prevE === null || weightAt(prevE) === 0n)) return { status: "zero-weight", ixs: [], epoch, why: `the target's weight is 0 in epoch ${epoch}` };
  const ixs: TransactionInstruction[] = [], mode = inc.onBlocked ?? "throw";
  const stale = k && k.lastEpoch < epoch && k.epochScore > 0n && !k.hasClaimed ? k : null;
  // fe3ad04: the pools are the TARGET's (["incp", target record, epoch]); an older score sits in its checkpoint's target's pool
  const [pb, ob, qb] = await rd.getAccounts([deriveIncPool(I, target, epoch), stale ? deriveIncPool(I, stale.target, stale.lastEpoch) : inc.cfg, prevE !== null ? deriveIncPool(I, target, prevE) : inc.cfg]);
  const isPool = (b: Buffer | null) => !!b && b.length === INC_POOL_SIZE && b.readUInt32LE(0) === MAGIC_INC_POOL;
  /** the cap of this target's pool of epoch `e`: frozen in the pool once opened, else what InitEpochPool would freeze now */
  const capOf = (b: Buffer | null, e: bigint) => (isPool(b) ? parseIncEpochPool(b!).epochMintCap : incTargetCap(cfg, tg, e));
  // anybody can send lamports to the PDA first: only a real checkpoint counts as existing (#148; AllocRecord accepts a pre-funded PDA)
  if (!hasChk) ixs.push(incAllocRecord(I, { payer, kind: INC_RECORD.Checkpoint, record: chk, cfg: inc.cfg, key2: a.receipt.toBuffer(), lamports: BigInt(await rd.getRent(INC_CHECKPOINT_SIZE)) }));
  // 1. an unclaimed score whose claims are open: claim it (or forfeit a worthless one) — it blocks every later submit
  let claimedOld = false, forfeitOld = false, oldWhy = "";
  if (stale && slot >= incEpochSlots(cfg, stale.lastEpoch).claimOpen) {
    const old = isPool(ob) ? parseIncEpochPool(ob!) : null;
    if (old && old.totalScore > 0n && old.epochMintCap > 0n) {
      const dest = getAssociatedTokenAddressSync(cfg.mint, a.owner, true);
      ixs.push(createAssociatedTokenAccountIdempotentInstruction(payer, dest, a.owner, cfg.mint), incClaimEpoch(I, { cfg: inc.cfg, targetRecord: stale.target, epoch: stale.lastEpoch, receipt: a.receipt, owner: a.owner, mint: cfg.mint, destToken: dest }));
      claimedOld = true; oldWhy = `ClaimEpoch(${stale.lastEpoch}) of the unclaimed score ${stale.epochScore}, then `;
    } else { forfeitOld = true; oldWhy = `the unclaimed score of epoch ${stale.lastEpoch} cannot be paid (its pool has nothing to mint): forfeited, then `; }
  }
  // 2. the grace window of the previous epoch
  const owedPrev = !!stale && prevE !== null && stale.lastEpoch === prevE;                 // claims of prevE are not open yet
  let prevDelta = 0n;
  if (prevE !== null && isPool(qb) && parseIncEpochPool(qb!).epochMintCap > 0n && (!k || k.lastEpoch <= prevE)) {
    const s = incEpochSlots(cfg, prevE);
    prevDelta = incScoreDelta({ shares: rc.shares, pendingShares: rc.pendingShares, startSlot: rc.startSlot, requestSlot: rc.requestSlot, countedSlot: k && k.lastEpoch === prevE ? k.lastCountedSlot : 0n,
      epochLenSlots: cfg.epochLenSlots, epochStart: s.start, epochEnd: s.end, slot });
  }
  const submitPrev = () => incSubmitReceipt(I, { cfg: inc.cfg, targetKey: a.targetKey, epoch: prevE!, receipt: a.receipt, owner: a.owner, forfeit: forfeitOld });
  if (prevE !== null && (owedPrev || prevDelta > 0n)) {
    const open = incEpochSlots(cfg, prevE).claimOpen, cur = incEpochSlots(cfg, epoch);
    const curDelta = capOf(pb, epoch) === 0n ? 0n : incScoreDelta({ shares: rc.shares, pendingShares: rc.pendingShares, startSlot: rc.startSlot, requestSlot: rc.requestSlot, countedSlot: 0n, epochLenSlots: cfg.epochLenSlots,
      epochStart: cur.start, epochEnd: cur.end, slot });
    const what = `${owedPrev ? `the receipt holds an unclaimed score (${stale!.epochScore}) of epoch ${prevE}` : `the receipt can still be counted for epoch ${prevE}`}${prevDelta > 0n ? ` (+${prevDelta} not submitted yet)` : ""}, whose submissions close and claims open at slot ${open} (now ${slot})`;
    if (a.standalone) {
      if (prevDelta > 0n) { ixs.push(submitPrev()); return { status: "submit-prev", ixs, epoch: prevE, why: `${oldWhy}SubmitReceipt(epoch ${prevE}): +${prevDelta}; ${what}. Epoch ${epoch} can be submitted from slot ${open} on (claim epoch ${prevE} first) — nothing of it is lost by waiting` }; }
      return { status: "wait", ixs: claimedOld || forfeitOld ? ixs : [], epoch: prevE, why: `${what}: nothing to submit now; claim epoch ${prevE} and submit epoch ${epoch} from slot ${open} on — nothing is lost by waiting` };
    }
    // the current epoch has nothing to lose (no slot of it is countable yet, or the receipt is queued): keep the previous
    const eff = curDelta === 0n ? "skip" : mode;
    if (eff === "throw") throw Object.assign(new Error(`incSubmitFirst: ${what}. Changing the receipt now costs either its uncounted epoch-${prevE} slots (+${prevDelta}) or its epoch-${epoch} slots so far (+${curDelta}): do it from slot ${open} on, or pass onBlocked "skip" (keep epoch ${prevE}) / "forfeit" (keep epoch ${epoch} so far)`), { readySlot: open });
    if (eff === "skip") {
      if (prevDelta > 0n) ixs.push(submitPrev());
      return { status: prevDelta > 0n ? "submit-prev" : "blocked-skipped", ixs: prevDelta > 0n || claimedOld || forfeitOld ? ixs : [], epoch: prevE, why: `${what}; ${prevDelta > 0n ? `SubmitReceipt(epoch ${prevE}) first, ` : ""}${curDelta === 0n ? `nothing of epoch ${epoch} is countable yet: nothing is lost` : `the epoch-${epoch} slots so far (+${curDelta}) are given up (onBlocked "skip")`}` };
    }
    if (owedPrev) forfeitOld = true;   // "forfeit": keep the current epoch
    oldWhy += `${owedPrev ? `the unclaimed score of epoch ${prevE} is forfeited` : `epoch ${prevE}'s uncounted slots (+${prevDelta}) are given up`} (onBlocked "forfeit"), then `;
  }
  // 3. the current epoch
  if (weightAt(epoch) === 0n) return { status: "zero-weight", ixs: [], epoch, why: `the target's weight is 0 in epoch ${epoch}` };
  // fe3ad04: a pool whose cap is 0 (rate 0, or a budget x weight that rounds to 0) refuses every SubmitReceipt (800):
  // nothing is sent (no pool / checkpoint rent for a submit that cannot land)
  if (capOf(pb, epoch) === 0n) return { status: "zero-cap", ixs: [], epoch, why: `the target's pool cap of epoch ${epoch} is 0 (mint rate / budget x weight rounds to 0): a SubmitReceipt would be refused (800)` };
  // a submit that would score nothing (a queued receipt, a deposit / cancel in this very slot) is not sent: it would
  // only pay rent (a 160 B checkpoint, or the target's 104 B pool of the epoch, which is never refunded)
  const cs = incEpochSlots(cfg, epoch), nowDelta = incScoreDelta({ shares: rc.shares, pendingShares: rc.pendingShares, startSlot: rc.startSlot, requestSlot: rc.requestSlot,
    countedSlot: k && k.lastEpoch === epoch ? k.lastCountedSlot : 0n, epochLenSlots: cfg.epochLenSlots, epochStart: cs.start, epochEnd: cs.end, slot });
  if (nowDelta === 0n) return claimedOld ? { status: "claim", ixs, epoch, why: `${oldWhy.replace(/, then $/, "")}; nothing of epoch ${epoch} to submit yet` }
    : { status: "nothing", ixs: [], epoch, why: `${forfeitOld ? oldWhy.replace(/, then $/, "") + " (not needed yet); " : ""}a SubmitReceipt now would add 0 to epoch ${epoch}${rc.pendingShares > 0n ? " (a withdrawal is queued: the receipt earns nothing until CancelWithdraw)" : ""}: nothing sent` };
  if (!isPool(pb)) ixs.push(incAllocPool(I, { payer, cfg: inc.cfg, targetKey: a.targetKey, epoch, lamports: BigInt(await rd.getRent(INC_POOL_SIZE)) }), incInitEpochPool(I, { cfg: inc.cfg, targetKey: a.targetKey, epoch }));
  ixs.push(incSubmitReceipt(I, { cfg: inc.cfg, targetKey: a.targetKey, epoch, receipt: a.receipt, owner: a.owner, forfeit: forfeitOld }));
  return { status: claimedOld ? "claim+submit" : forfeitOld ? "forfeit+submit" : "submit", ixs, epoch, why: `${oldWhy}SubmitReceipt(epoch ${epoch})` };
}
/** The plain "submit for rewards" action (a wallet button; the receipt owner signs — 14ab47d: no keeper can submit
 *  for users): incSubmitFirst with nothing changing the
 *  receipt afterwards — inside the previous epoch's grace window it submits THAT epoch (status "submit-prev"; or
 *  "wait" when there is nothing left to count) instead of throwing or rolling the receipt into the current epoch. */
export const incSubmitNow = (rd: IncReader, inc: IncBinding | undefined, a: { receipt: PublicKey; targetKey: PublicKey; owner: PublicKey; payer?: PublicKey }) => incSubmitFirst(rd, inc, { ...a, standalone: true });

/** Split the output of a ...WithSubmit wrapper (or incSubmitFirst) into the one-off SETUP instructions — AllocRecord
 *  (checkpoint / pool), InitEpochPool, the ATA creation and an older epoch's ClaimEpoch — and the rest (SubmitReceipt
 *  and the change that follows it). The setup may land in an EARLIER transaction without losing anything; only the
 *  SubmitReceipt must stay right in front of the change. Use it when the change has to carry other instructions too:
 *  a vault top-up under the LIVE MARK (adapter cranks + RefreshLegs + submit + deposit) is ~1,110 bytes, and the
 *  pool setup of the first submit of an epoch (+2 instructions) takes it past the 1,232-byte packet limit (devnet:
 *  1,240 bytes, "Transaction too large"). */
export function incSplitSetup(inc: PublicKey, ixs: TransactionInstruction[]): { setup: TransactionInstruction[]; rest: TransactionInstruction[] } {
  const isSetup = (ix: TransactionInstruction) => (ix.programId.equals(inc) && ix.data[0] !== INC_IX.SubmitReceipt) || ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID);
  let n = 0;
  while (n < ixs.length && isSetup(ixs[n])) n++;
  return { setup: ixs.slice(0, n), rest: ixs.slice(n) };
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

/** RequestWithdrawVault with the receipt's score consumed first. A queued request clips the receipt's scoring at the
 *  request slot AND scores the slots before it with (shares - queued) only (uncountedSlots / activeShares): a FULL
 *  request sent without a submit first loses the whole epoch so far, a partial one the queued fraction of it. Put the
 *  live-mark instructions (pvLiveMarkIxs + RefreshLegs) BEFORE the returned ones. */
export async function pvRequestWithdrawWithSubmit(rd: IncReader, vaultProgram: PublicKey, a: Parameters<typeof pvRequestWithdraw>[1], inc?: IncBinding, payer?: PublicKey): Promise<TransactionInstruction[]> {
  const pre = inc ? (await incSubmitFirst(rd, inc, { receipt: a.receipt, targetKey: a.vault, owner: a.owner, payer })).ixs : [];
  return [...pre, pvRequestWithdraw(vaultProgram, a)];
}
/** InsuranceModule RequestWithdraw (insurance or buffer pool) with the receipt's score consumed first (see
 *  pvRequestWithdrawWithSubmit for why). */
export async function insRequestWithdrawWithSubmit(rd: IncReader, moduleProgram: PublicKey, a: Parameters<typeof insRequestWithdraw>[1], inc?: IncBinding, payer?: PublicKey): Promise<TransactionInstruction[]> {
  const [pool] = deriveInsPool(moduleProgram, a.market, a.poolCooldownSlots, a.poolWithdrawDelaySlots ?? 0n, a.poolKind ?? 0);
  const pre = inc ? (await incSubmitFirst(rd, inc, { receipt: a.receipt, targetKey: pool, owner: a.owner, payer })).ixs : [];
  return [...pre, insRequestWithdraw(moduleProgram, a)];
}

// ---------------------------------------------------------------- claim + close, the user's side
/** ClaimEpoch of the checkpoint's scored epoch into the OWNER's associated token account of the reward mint, created
 *  (idempotent) in the same transaction. The program mints to ANY token account of the reward mint it is given (it
 *  does not check who owns `destToken`), so a hand-picked destination is the one way to send a reward to someone
 *  else by mistake: this builder never takes one. `payer` funds the ATA when it is missing (default: the owner).
 *  fe3ad04: `targetRecord` = checkpoint.target (the pool is that target's; discoverIncCheckpoints / incRewardStatusFor
 *  give it even after the receipt is closed). */
export function incClaimIxs(inc: PublicKey, a: { cfg: PublicKey; targetRecord: PublicKey; mint: PublicKey; epoch: bigint; receipt: PublicKey; owner: PublicKey; payer?: PublicKey }): TransactionInstruction[] {
  const dest = getAssociatedTokenAddressSync(a.mint, a.owner, true);
  return [createAssociatedTokenAccountIdempotentInstruction(a.payer ?? a.owner, dest, a.owner, a.mint),
    incClaimEpoch(inc, { cfg: a.cfg, targetRecord: a.targetRecord, epoch: a.epoch, receipt: a.receipt, owner: a.owner, mint: a.mint, destToken: dest })];
}

/** Every ReceiptCheckpoint whose owner is `owner` (optionally of one distributor): how a user finds the checkpoints of
 *  receipts it has already withdrawn and closed — a claim and the rent of the checkpoint (160 B) are still waiting
 *  there, and nothing else points at them once the receipt account is gone. */
export async function discoverIncCheckpoints(conn: Connection, inc: PublicKey, opts: { owner: PublicKey; cfg?: PublicKey }): Promise<{ key: PublicKey; lamports: number; chk: IncReceiptCheckpoint }[]> {
  const filters = [{ dataSize: INC_CHECKPOINT_SIZE }, { memcmp: { offset: 104, bytes: opts.owner.toBase58() } }, ...(opts.cfg ? [{ memcmp: { offset: 8, bytes: opts.cfg.toBase58() } }] : [])];
  const rows = await conn.getProgramAccounts(inc, { commitment: "confirmed", filters });
  return rows.filter((x) => Buffer.from(x.account.data).readUInt32LE(0) === MAGIC_INC_CHECKPOINT)
    .map((x) => ({ key: x.pubkey, lamports: x.account.lamports, chk: parseIncReceiptCheckpoint(Buffer.from(x.account.data)) }));
}

// ---------------------------------------------------------------- "what am I owed, and what do I do next"
export type IncNextAction = "claim" | "wait-claim" | "submit-prev" | "submit" | "queued" | "close" | "nothing";
export interface IncRewardStatus {
  slot: bigint; epochNow: bigint | null;
  /** the checkpoint's epoch, its score and whether it was claimed (null: no checkpoint yet) */
  scored: { epoch: bigint; score: bigint; claimed: boolean; claimOpenSlot: bigint; submitClosesSlot: bigint } | null;
  /** floor(score x cap / totalScore) with the pool as it is NOW: final from claimOpenSlot on; before that other
   *  receipts can still be submitted and the share only shrinks (an ESTIMATE) */
  payout: { amount: bigint; final: boolean } | null;
  /** what a SubmitReceipt landing now would add (exact), and to which epoch: the previous one while its grace window
   *  is open and the receipt can still be counted for it, else the current one */
  unsubmitted: { epoch: bigint; delta: bigint; submitClosesSlot: bigint;
    /** nobody opened the epoch's pool yet: the submit opens it, which only works until the epoch's END (= submitClosesSlot) */
    poolUnopened?: true } | null;
  /** the receipt has a queued withdrawal: it earns nothing from the request slot on until CancelWithdraw */
  queued: boolean;
  /** the checkpoint's rent comes back with CloseReceiptCheckpoint (owner-signed) once nothing is unclaimed */
  closable: boolean; rentLamports: number | null;
  /** fe3ad04: the IncentiveTarget record the checkpoint scores for (= what ClaimEpoch's pool is keyed by; pass it to
   *  incClaimIxs) — the checkpoint's, else the one given; and this target's whole slice of the current epoch
   *  (incTargetCap: the most every receipt of this target together can be paid for it) */
  targetRecord: PublicKey | null; targetCapNow: bigint | null;
  next: IncNextAction; text: string;
}
/** Pure: the reward status of one receipt from the accounts a wallet can read (no RPC). `receipt` null = closed /
 *  never created; `pools` = THIS TARGET's EpochPools (fe3ad04: ["incp", target record, epoch]) of the checkpoint's
 *  epoch and of the epochs around now (by epoch); `targetRecord` = the target record's address (default: chk.target). */
export function incRewardStatus(a: { cfg: IncentiveConfig; target: IncentiveTarget | null; slot: bigint; chk: IncReceiptCheckpoint | null; chkLamports?: number;
  receipt: ReturnType<typeof incReceiptView>; pools: Map<bigint, IncEpochPool>; targetRecord?: PublicKey | null }): IncRewardStatus {
  const { cfg, slot, chk, receipt } = a, epochNow = incEpochAt(cfg, slot);
  const targetRecord = chk?.target ?? a.targetRecord ?? null, targetCapNow = a.target && epochNow !== null ? incTargetCap(cfg, a.target, epochNow) : null;
  const fmtEp = (e: bigint) => `epoch ${e}`;
  const scored = chk ? { epoch: chk.lastEpoch, score: chk.epochScore, claimed: chk.hasClaimed, claimOpenSlot: incEpochSlots(cfg, chk.lastEpoch).claimOpen, submitClosesSlot: incEpochSlots(cfg, chk.lastEpoch).claimOpen } : null;
  const pool = chk ? a.pools.get(chk.lastEpoch) : undefined;
  const payout = chk && !chk.hasClaimed && chk.epochScore > 0n && pool && pool.totalScore > 0n ? { amount: (chk.epochScore * pool.epochMintCap) / pool.totalScore, final: slot >= scored!.claimOpenSlot } : null;
  const queued = !!receipt && receipt.pendingShares > 0n;
  // what a submit would add now, and for which epoch
  let unsubmitted: IncRewardStatus["unsubmitted"] = null;
  if (receipt && a.target && epochNow !== null) {
    const cands: bigint[] = [];
    if (epochNow > 0n && slot < incEpochSlots(cfg, epochNow - 1n).claimOpen) cands.push(epochNow - 1n);
    cands.push(epochNow);
    for (const e of cands) {
      if (chk && chk.lastEpoch > e) continue;                                   // 806: the checkpoint moved past it
      if (!a.pools.has(e)) { if (e === epochNow) { /* the pool can still be opened (InitEpochPool) */ } else continue; }   // an unpooled past epoch never mints
      // fe3ad04: a pool whose cap is (or would be frozen) 0 refuses every SubmitReceipt (800): nothing to submit there
      if ((a.pools.get(e)?.epochMintCap ?? incTargetCap(cfg, a.target, e)) === 0n) continue;
      const s = incEpochSlots(cfg, e), counted = chk && chk.lastEpoch === e ? chk.lastCountedSlot : 0n;
      const delta = incScoreDelta({ shares: receipt.shares, pendingShares: receipt.pendingShares, startSlot: receipt.startSlot, requestSlot: receipt.requestSlot, countedSlot: counted, epochLenSlots: cfg.epochLenSlots, epochStart: s.start, epochEnd: s.end, slot });
      // #141.1: an epoch whose pool nobody opened yet can only be submitted while it is CURRENT (InitEpochPool: 803
      // after its end), so its deadline is the epoch's end, not the grace window's
      if (delta > 0n || e === epochNow) { unsubmitted = { epoch: e, delta, submitClosesSlot: a.pools.has(e) ? s.claimOpen : s.end, ...(a.pools.has(e) ? {} : { poolUnopened: true }) }; if (delta > 0n) break; }
    }
  }
  const owed = chk && !chk.hasClaimed && chk.epochScore > 0n;
  const closable = !!chk && slot >= scored!.claimOpenSlot && !owed;
  let next: IncNextAction = "nothing", text = "";
  if (owed && slot >= scored!.claimOpenSlot) { next = "claim"; text = `claim ${fmtEp(chk!.lastEpoch)}: ${payout ? payout.amount : 0n} reward atoms (score ${chk!.epochScore})${payout ? "" : " — its pool has nothing to mint"}`; }
  else if (unsubmitted && unsubmitted.delta > 0n && chk && owed && unsubmitted.epoch === chk.lastEpoch && unsubmitted.epoch !== epochNow) { next = "submit-prev"; text = `submit ${fmtEp(unsubmitted.epoch)} again before slot ${unsubmitted.submitClosesSlot}: +${unsubmitted.delta} score (its slots up to the epoch's end are not counted yet)`; }
  else if (unsubmitted && unsubmitted.delta > 0n && chk && owed && unsubmitted.epoch === epochNow && chk.lastEpoch === epochNow) { next = "submit"; text = `${fmtEp(chk.lastEpoch)}: score ${chk.epochScore} so far (+${unsubmitted.delta} since the last submit); submit it again between slot ${incEpochSlots(cfg, chk.lastEpoch).end} and ${unsubmitted.submitClosesSlot} (its grace window) to count the whole epoch, then claim from slot ${scored!.claimOpenSlot}`; }
  else if (owed) { next = "wait-claim"; text = `${fmtEp(chk!.lastEpoch)}: score ${chk!.epochScore}, ~${payout?.amount ?? 0n} reward atoms (estimate until slot ${scored!.claimOpenSlot}, when claims open)${unsubmitted && unsubmitted.delta > 0n && unsubmitted.epoch > chk!.lastEpoch ? `; then claim it and submit ${fmtEp(unsubmitted.epoch)} (+${unsubmitted.delta} so far — nothing is lost by waiting)` : ""}`; }
  // #141.2: a queued receipt still has the score of its slots BEFORE the request to submit (incSubmitNow sends it)
  else if (unsubmitted && unsubmitted.delta > 0n) {
    next = unsubmitted.epoch === epochNow ? "submit" : "submit-prev";
    text = `submit ${fmtEp(unsubmitted.epoch)} before slot ${unsubmitted.submitClosesSlot}: +${unsubmitted.delta} score so far` +
      (unsubmitted.poolUnopened ? ` (its pool is not opened yet: this submit opens it, which only works until the epoch ends at slot ${unsubmitted.submitClosesSlot})` : "") +
      (queued ? " — the slots before your queued withdrawal; nothing more accrues until CancelWithdraw" : unsubmitted.epoch === epochNow ? " (submit again in its last half-epoch grace window to count the rest)" : "");
  }
  else if (queued) { next = "queued"; text = "a withdrawal is queued: the receipt earns nothing from its request slot on (CancelWithdraw to earn again)"; }
  else if (!receipt && closable) { next = "close"; text = `nothing left to claim: close the checkpoint to get its ${a.chkLamports ?? "?"} lamports of rent back`; }
  else text = receipt ? "nothing to do right now" : "no live receipt";
  return { slot, epochNow, scored, payout, unsubmitted, queued, closable, rentLamports: a.chkLamports ?? null, targetRecord, targetCapNow, next, text };
}
/** incRewardStatus read from the chain: cfg, target, checkpoint, receipt and the pools it needs. `targetKey` = the
 *  vault state / pool PDA (read from the receipt when it still exists); without it and without a receipt the target
 *  record is the checkpoint's (fe3ad04: the pools are that target's). */
export async function incRewardStatusFor(conn: Connection, inc: IncBinding, a: { receipt: PublicKey; targetKey?: PublicKey }): Promise<IncRewardStatus> {
  const I = inc.program, chkKey = deriveIncCheckpoint(I, inc.cfg, a.receipt);
  const [ci, ri, ki] = await conn.getMultipleAccountsInfo([inc.cfg, a.receipt, chkKey], "confirmed");
  if (!ci) throw new Error(`incRewardStatusFor: no distributor ${inc.cfg.toBase58()}`);
  const cfg = parseIncentiveConfig(Buffer.from(ci.data)), receipt = incReceiptView(ri ? Buffer.from(ri.data) : null);
  const kb = ki && ki.data.length === INC_CHECKPOINT_SIZE && Buffer.from(ki.data).readUInt32LE(0) === MAGIC_INC_CHECKPOINT ? Buffer.from(ki.data) : null, chk = kb ? parseIncReceiptCheckpoint(kb) : null;
  const slot = BigInt(await conn.getSlot("confirmed")), now = incEpochAt(cfg, slot);
  const epochs = [...new Set([chk?.lastEpoch, now, now !== null && now > 0n ? now - 1n : undefined].filter((e): e is bigint => e !== undefined && e !== null))];
  const tKey = a.targetKey ?? receipt?.targetKey;
  const tRec = tKey ? deriveIncTarget(I, inc.cfg, tKey) : chk?.target ?? null;
  const [ti, ...pis] = tRec ? await conn.getMultipleAccountsInfo([tRec, ...epochs.map((e) => deriveIncPool(I, tRec, e))], "confirmed") : [null];
  const target = ti && ti.data.length === INC_TARGET_SIZE && Buffer.from(ti.data).readUInt32LE(0) === MAGIC_INC_TARGET ? parseIncentiveTarget(Buffer.from(ti.data)) : null;
  const pools = new Map<bigint, IncEpochPool>();
  pis.forEach((p, i) => { if (p && p.data.length === INC_POOL_SIZE && Buffer.from(p.data).readUInt32LE(0) === MAGIC_INC_POOL) pools.set(epochs[i], parseIncEpochPool(Buffer.from(p.data))); });
  return incRewardStatus({ cfg, target, slot, chk, chkLamports: ki?.lamports, receipt, pools, targetRecord: tRec });
}

export interface IncVetoable { what: "mint-rate" | "add-target" | "set-weight"; proposalId: bigint; value: bigint; activateEpoch: bigint;
  /** VetoPendingActivation works while slot < this (= the first slot of the activation epoch) */
  deadlineSlot: bigint; target: PublicKey | null; text: string }
/** 8b17ebc: every change scheduled in the distributor that VetoPendingActivation could still clear at `slot`, with
 *  the slot it activates at — the distributor-side veto deadline (VetoProposal in governance has its own window, see
 *  governance-module.ts govVetoStatus; BOTH must be met). `targets` = [record address, parsed record]. An AddTarget is
 *  "add-target" while its activeWeight is 0 (the program refuses to remove a target that already earned weight). */
export function incVetoableChanges(cfg: IncentiveConfig, targets: [PublicKey, IncentiveTarget][], slot: bigint): IncVetoable[] {
  const e = incEpochAt(cfg, slot); if (e === null) return [];
  const at = (ep: bigint) => cfg.genesisSlot + ep * cfg.epochLenSlots, out: IncVetoable[] = [];
  if (cfg.pendingMintActivateEpoch > e)
    out.push({ what: "mint-rate", proposalId: cfg.pendingMintPropId, value: cfg.pendingMintBps, activateEpoch: cfg.pendingMintActivateEpoch, deadlineSlot: at(cfg.pendingMintActivateEpoch), target: null,
      text: `mint rate ${cfg.activeMintBps} -> ${cfg.pendingMintBps} bps (proposal #${cfg.pendingMintPropId}) activates in epoch ${cfg.pendingMintActivateEpoch} at slot ${at(cfg.pendingMintActivateEpoch)}: veto before then` });
  for (const [k, t] of targets) {
    if (!(t.pendingActivateEpoch > e)) continue;
    const add = t.activeWeight === 0n;
    out.push({ what: add ? "add-target" : "set-weight", proposalId: t.pendingPropId, value: t.pendingWeight, activateEpoch: t.pendingActivateEpoch, deadlineSlot: at(t.pendingActivateEpoch), target: k,
      text: `${add ? "new target" : "target"} ${t.targetKey.toBase58()} weight ${t.activeWeight} -> ${t.pendingWeight} (proposal #${t.pendingPropId}) activates in epoch ${t.pendingActivateEpoch} at slot ${at(t.pendingActivateEpoch)}: veto before then` });
  }
  return out;
}

/** IncentivesModule errors as a user would need them: what went wrong and what to do. */
export const INC_ERROR_HELP: Readonly<Record<number, string>> = {
  800: "bad parameters, or an account passed twice / in the wrong place (fe3ad04: the targets' weights would reserve more than 10000 bps in total — AddTarget / SetTargetWeight / genesis, see incWeightReserveAfter; a genesis target whose floor(initEpochMint x weight / 10000) is 0; SubmitReceipt into a pool whose cap is 0. VetoPendingActivation: the change already activated, or the distributor's pending change is not this proposal's — a later proposal replaced it, or the proposal was vetoed before it was applied)",
  801: "the reward mint does not belong to this distributor",
  802: "this record belongs to another distributor, receipt or target (fe3ad04: the epoch pool is another target's — a receipt submits / claims only in its own target's pool)",
  803: "an epoch's pool can only be opened during that epoch",
  804: "not a live receipt of this target (closed, another vault / pool, or another program's account)",
  805: "this target kind cannot earn",
  806: "the receipt was already submitted for a LATER epoch: this one can no longer be submitted",
  807: "the receipt holds an unclaimed reward of an earlier epoch: claim it (or forfeit it) first — claims open half an epoch after that epoch ends",
  808: "this checkpoint has no unclaimed reward for that epoch (already claimed, or the receipt was never scored for it)",
  809: "claims for this epoch are not open yet: they open half an epoch after the epoch ends",
  810: "nothing to claim (no score, or the pool minted nothing) — or, when closing: a reward is still unclaimed, claim it first",
  811: "the epoch's mint cap is exhausted",
  812: "not a proposal of this distributor's governance realm", 813: "the proposal did not pass (VetoPendingActivation: the proposal is not VETOED yet — land VetoProposal in governance first; ApplyGovProposal: a vetoed proposal can no longer be applied)", 814: "the proposal was already applied",
  815: "the distributor has no room for another target",
  816: "only the receipt's owner can do this (submit / claim / forfeit / close; 14ab47d: every SubmitReceipt is owner-signed)",
  817: "unknown instruction",
  818: "submissions for this epoch are closed (its claim window has opened)",
  819: "the change is not in force yet (grace window still open)",
  820: "the proposal's apply window has passed",
};
