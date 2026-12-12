/**
 * GovernanceModule client (`governance_module.so`, percolator-lean 8b17ebc — DEVNET ONLY by owner decision, not part
 * of the live mainnet set): coin-weighted 50%+1 voting with a non-custodial vote escrow, and (8b17ebc) the instant veto.
 *
 * Layouts (Percolator/GovernanceModule.lean; UNCHANGED by 8b17ebc): GovRealm 88 B, VoteEscrow 88 B, GovProposal 144 B,
 * VoteRecord 80 B. PDAs: escrow authority ["govv", realm], vote record ["govr", proposal, voter].
 * GovProposal.actionKind: 0 AddTarget, 1 SetTargetWeight, 2 SetMintRateBps, 3 Veto (8b17ebc: targetKey = the vetoed
 * proposal). GovProposal.passed: 0 open, 1 passed, 2 VETOED (8b17ebc).
 *
 * THE VETO (8b17ebc), two permissionless steps in two programs:
 *   1. governance op 10 VetoProposal [vetoProp w, origProp w, realm, mint]: a veto proposal (actionKind 3, targetKey =
 *      the original) whose yesVotes > max(sup/2, min(origYes, sup-1)), sup = max(veto snapshotSupply, live supply),
 *      lands INSTANTLY (no FinalizeProposal: 709 on a veto proposal) while slot < veto.votingEndSlot +
 *      votingPeriodSlots; it sets veto.passed = 1 and orig.passed = 2. The original must be passed (== 1).
 *   2. incentives op 8 VetoPendingActivation (see incentives-module.ts incVetoPendingActivation): clears the pending
 *      change the original applied, only while its activation epoch is still in the future.
 *   The governance step does NOT know about activation epochs: a veto that lands after the change activated still
 *   marks the original vetoed but changes nothing in the distributor. `govVetoStatus` computes both deadlines.
 */
import { PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "./constants.js";

export const GOV_REALM_SIZE = 88, GOV_ESCROW_SIZE = 88, GOV_PROP_SIZE = 144, GOV_VOTE_SIZE = 80;
export const MAGIC_GOV_REALM = 0x4c525647, MAGIC_GOV_ESCROW = 0x53455647, MAGIC_GOV_PROP = 0x50525647, MAGIC_GOV_VOTE = 0x54565647;
export const GOV_IX = { InitGovRealm: 0, LockVoteCoins: 1, UnlockVoteCoins: 2, CreateProposal: 3, CastVote: 4, FinalizeProposal: 5, AllocVoteRecord: 6, CloseVoteEscrow: 7, CloseVoteRecord: 8, CloseProposal: 9, VetoProposal: 10 } as const;
export const GOV_ACTION = { AddTarget: 0, SetTargetWeight: 1, SetMintRateBps: 2, Veto: 3 } as const;
export const GOV_PASSED = { Open: 0, Passed: 1, Vetoed: 2 } as const;
export const GOV_ERRORS: Readonly<Record<number, string>> = {
  700: "gov.aliased", 701: "gov.badMagic", 702: "gov.realmMismatch", 703: "gov.mintMismatch", 704: "gov.votingClosed", 705: "gov.alreadyPassed", 706: "gov.noMajority", 707: "gov.badOp",
  708: "gov.pdaMismatch", 709: "gov.badParams", 710: "gov.vaultMismatch", 711: "gov.notOwner", 712: "gov.stillLocked", 713: "gov.insufficient", 714: "gov.alreadyVoted",
};
/** What a voter needs to know, per code (the same code means different things in different instructions). */
export const GOV_ERROR_HELP: Readonly<Record<number, string>> = {
  700: "an account was passed twice", 701: "not an initialized governance record (closed, or another kind)", 702: "the record belongs to another realm",
  703: "wrong vote mint for this realm", 704: "too late: the voting window (CastVote) or the finalization / veto window (votingEndSlot + votingPeriodSlots) has closed",
  705: "already decided: the proposal already passed (or the veto already landed)",
  706: "not enough yes votes yet: a proposal needs > 50% of max(snapshot, live supply); a VETO needs > max(50%, min(the original's yes votes, supply - 1)) — see govVetoStatus",
  707: "unknown instruction",
  708: "wrong vote record address", 709: "not allowed for this proposal: e.g. FinalizeProposal of a veto proposal (use VetoProposal), a veto of a proposal that has not passed / of another veto, a veto proposal that targets a different proposal, CloseProposal before its window ends or of a passed proposal, or CreateProposal at supply 0",
  710: "wrong escrow vault", 711: "only the escrow owner can do this", 712: "the coins are locked until the end of the last vote they were used in",
  713: "nothing locked / not enough locked (or the escrow is not empty when closing)", 714: "already voted on this proposal",
};

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });
const le8 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };
const pk = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
const pda = (prog: PublicKey, ...seeds: (Buffer | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds, prog)[0];
const ix = (gov: PublicKey, keys: AccountMeta[], data: Buffer) => new TransactionInstruction({ programId: gov, keys, data });

// ---------------------------------------------------------------- addresses
export const deriveGovEscrowAuthority = (gov: PublicKey, realm: PublicKey) => pda(gov, Buffer.from("govv"), realm.toBuffer());
export const deriveGovVoteRecord = (gov: PublicKey, prop: PublicKey, voter: PublicKey) => pda(gov, Buffer.from("govr"), prop.toBuffer(), voter.toBuffer());

// ---------------------------------------------------------------- builders
/** op 0: `realm` = a fresh 88 B account owned by the program that signs; `escrowVault` = a token account of `mint`
 *  owned by deriveGovEscrowAuthority(realm). */
export const govInitRealm = (gov: PublicKey, a: { realm: PublicKey; mint: PublicKey; escrowVault: PublicKey; votingPeriodSlots: bigint }) =>
  ix(gov, [w(a.realm, true), r(a.mint), r(a.escrowVault), r(TOKEN_PROGRAM_ID)], Buffer.concat([Buffer.from([GOV_IX.InitGovRealm]), le8(a.votingPeriodSlots)]));
/** op 1: `escrowSigns` = true for the FIRST lock into a fresh 88 B escrow account (its own key must sign). */
export const govLockVoteCoins = (gov: PublicKey, a: { realm: PublicKey; escrow: PublicKey; voter: PublicKey; voterToken: PublicKey; mint: PublicKey; escrowVault: PublicKey; amount: bigint; escrowSigns?: boolean }) =>
  ix(gov, [r(a.realm), w(a.escrow, !!a.escrowSigns), r(a.voter, true), w(a.voterToken), r(a.mint), w(a.escrowVault), r(TOKEN_PROGRAM_ID)], Buffer.concat([Buffer.from([GOV_IX.LockVoteCoins]), le8(a.amount)]));
/** op 2 */
export const govUnlockVoteCoins = (gov: PublicKey, a: { realm: PublicKey; escrow: PublicKey; owner: PublicKey; ownerToken: PublicKey; mint: PublicKey; escrowVault: PublicKey; amount: bigint }) =>
  ix(gov, [r(a.realm), w(a.escrow), r(a.owner, true), w(a.ownerToken), r(a.mint), w(a.escrowVault), r(deriveGovEscrowAuthority(gov, a.realm)), r(TOKEN_PROGRAM_ID)], Buffer.concat([Buffer.from([GOV_IX.UnlockVoteCoins]), le8(a.amount)]));
export interface GovProposalArgs { actionKind: number; targetKind: number; newValue: bigint; targetKey: PublicKey; receiptProgram: PublicKey }
/** op 3: `prop` = a fresh 144 B account owned by the program. Data `[3, actionKind, targetKind, newValue u64, targetKey 32, receiptProgram 32]` (75 B). */
/** 1429313 (#95-A): the fresh proposal account must SIGN (it is created by the same transaction with its own keypair). */
export const govCreateProposal = (gov: PublicKey, a: { realm: PublicKey; prop: PublicKey; mint: PublicKey } & GovProposalArgs) =>
  ix(gov, [w(a.realm), w(a.prop, true), r(a.mint)], Buffer.concat([Buffer.from([GOV_IX.CreateProposal, a.actionKind, a.targetKind]), le8(a.newValue), a.targetKey.toBuffer(), a.receiptProgram.toBuffer()]));
/** op 3 for a VETO proposal (8b17ebc): actionKind 3, targetKey = the proposal to veto (targetKind / newValue /
 *  receiptProgram are not read by VetoProposal and are written as 0). */
export const govCreateVetoProposal = (gov: PublicKey, a: { realm: PublicKey; prop: PublicKey; mint: PublicKey; origProp: PublicKey }) =>
  govCreateProposal(gov, { realm: a.realm, prop: a.prop, mint: a.mint, actionKind: GOV_ACTION.Veto, targetKind: 0, newValue: 0n, targetKey: a.origProp, receiptProgram: PublicKey.default });
/** op 4 */
export const govCastVote = (gov: PublicKey, a: { prop: PublicKey; escrow: PublicKey; voter: PublicKey }) =>
  ix(gov, [w(a.prop), w(a.escrow), w(deriveGovVoteRecord(gov, a.prop, a.voter)), r(a.voter, true)], Buffer.from([GOV_IX.CastVote]));
/** op 5 (refused with 709 for a veto proposal since 8b17ebc) */
export const govFinalizeProposal = (gov: PublicKey, a: { prop: PublicKey; realm: PublicKey; mint: PublicKey }) =>
  ix(gov, [w(a.prop), r(a.realm), r(a.mint)], Buffer.from([GOV_IX.FinalizeProposal]));
/** op 6: `lamports` = the rent of GOV_VOTE_SIZE bytes */
export const govAllocVoteRecord = (gov: PublicKey, a: { payer: PublicKey; prop: PublicKey; voter: PublicKey; lamports: bigint }) =>
  ix(gov, [w(a.payer, true), w(deriveGovVoteRecord(gov, a.prop, a.voter)), r(SystemProgram.programId)], Buffer.concat([Buffer.from([GOV_IX.AllocVoteRecord]), le8(a.lamports), a.prop.toBuffer(), a.voter.toBuffer()]));
/** op 7 */
export const govCloseVoteEscrow = (gov: PublicKey, a: { escrow: PublicKey; owner: PublicKey; dest: PublicKey }) => ix(gov, [w(a.escrow), r(a.owner, true), w(a.dest)], Buffer.from([GOV_IX.CloseVoteEscrow]));
/** op 8 */
export const govCloseVoteRecord = (gov: PublicKey, a: { prop: PublicKey; voter: PublicKey; dest: PublicKey }) =>
  ix(gov, [w(deriveGovVoteRecord(gov, a.prop, a.voter)), r(a.prop), r(a.voter, true), w(a.dest)], Buffer.from([GOV_IX.CloseVoteRecord]));
/** op 9: PERMISSIONLESS, the rent goes to `dest` (any writable account the caller names) once slot >=
 *  votingEndSlot + votingPeriodSlots, for a proposal that did not pass — and (8b17ebc) for a VETO proposal whether it
 *  landed or not. A vetoed ORIGINAL (passed 2) and a passed proposal can never be closed. */
export const govCloseProposal = (gov: PublicKey, a: { prop: PublicKey; realm: PublicKey; dest: PublicKey }) => ix(gov, [w(a.prop), r(a.realm), w(a.dest)], Buffer.from([GOV_IX.CloseProposal]));
/** op 10 VetoProposal (8b17ebc): permissionless, no signer needed beyond the fee payer, CPI-free. */
export const govVetoProposal = (gov: PublicKey, a: { vetoProp: PublicKey; origProp: PublicKey; realm: PublicKey; mint: PublicKey }) =>
  ix(gov, [w(a.vetoProp), w(a.origProp), r(a.realm), r(a.mint)], Buffer.from([GOV_IX.VetoProposal]));

// ---------------------------------------------------------------- parsers
export interface GovRealm { version: number; escAuthBump: number; mint: PublicKey; votingPeriodSlots: bigint; nextProposalId: bigint; escrowVault: PublicKey }
export interface GovProposal { passed: number; actionKind: number; targetKind: number; realm: PublicKey; proposalId: bigint; targetKey: PublicKey; receiptProgram: PublicKey; newValue: bigint; votingEndSlot: bigint; snapshotSupply: bigint; yesVotes: bigint }
export interface VoteEscrow { realm: PublicKey; owner: PublicKey; amount: bigint; unlockSlot: bigint }
export interface VoteRecord { voted: boolean; realm: PublicKey; proposalId: bigint; voter: PublicKey }
function expectAcc(b: Buffer, magic: number, size: number, what: string) {
  if (b.length !== size) throw new Error(`${what}: bad size (${b.length} != ${size})`);
  if (b.readUInt32LE(0) !== magic) throw new Error(`${what}: bad magic 0x${b.readUInt32LE(0).toString(16)}`);
}
export function parseGovRealm(b: Buffer): GovRealm {
  expectAcc(b, MAGIC_GOV_REALM, GOV_REALM_SIZE, "GovRealm");
  return { version: b[4], escAuthBump: b[5], mint: pk(b, 8), votingPeriodSlots: b.readBigUInt64LE(40), nextProposalId: b.readBigUInt64LE(48), escrowVault: pk(b, 56) };
}
export function parseGovProposal(b: Buffer): GovProposal {
  expectAcc(b, MAGIC_GOV_PROP, GOV_PROP_SIZE, "GovProposal");
  const u = (o: number) => b.readBigUInt64LE(o);
  return { passed: b[4], actionKind: b[5], targetKind: b[6], realm: pk(b, 8), proposalId: u(40), targetKey: pk(b, 48), receiptProgram: pk(b, 80), newValue: u(112), votingEndSlot: u(120), snapshotSupply: u(128), yesVotes: u(136) };
}
export function parseVoteEscrow(b: Buffer): VoteEscrow {
  expectAcc(b, MAGIC_GOV_ESCROW, GOV_ESCROW_SIZE, "VoteEscrow");
  return { realm: pk(b, 8), owner: pk(b, 40), amount: b.readBigUInt64LE(72), unlockSlot: b.readBigUInt64LE(80) };
}
export function parseVoteRecord(b: Buffer): VoteRecord {
  expectAcc(b, MAGIC_GOV_VOTE, GOV_VOTE_SIZE, "VoteRecord");
  return { voted: b[4] === 1, realm: pk(b, 8), proposalId: b.readBigUInt64LE(40), voter: pk(b, 48) };
}

// ---------------------------------------------------------------- thresholds and deadlines
const maxB = (a: bigint, b: bigint) => (a > b ? a : b), minB = (a: bigint, b: bigint) => (a < b ? a : b);
/** FinalizeProposal: yes > max(snapshot, live) / 2 */
export const govMajority = (yes: bigint, snapshot: bigint, live: bigint) => yes > maxB(snapshot, live) / 2n;
/** strictVetoMajority's floor: the veto needs yesVotes STRICTLY above it. sup = max(veto snapshot, live supply). */
export function govVetoFloor(sup: bigint, origYes: bigint): bigint { const cap = sup > 0n ? sup - 1n : 0n; return maxB(sup / 2n, minB(origYes, cap)); }
/** The program's strictVetoMajority (GovernanceModule.lean) */
export const govVetoPasses = (vetoYes: bigint, snapshot: bigint, live: bigint, origYes: bigint) => { const sup = maxB(snapshot, live); return sup > 0n && vetoYes > govVetoFloor(sup, origYes); };
/** Finalization (and veto) window: slot < votingEndSlot + votingPeriodSlots */
export const govFinalEndSlot = (p: Pick<GovProposal, "votingEndSlot">, votingPeriodSlots: bigint) => p.votingEndSlot + votingPeriodSlots;

export interface GovVetoStatus {
  /** yes votes the veto still needs before VetoProposal can land (0 = it can land now) */
  missing: bigint; needed: bigint; floor: bigint; sup: bigint;
  /** last slot at which CastVote on the veto works (exclusive end) and the last slot VetoProposal works (exclusive end) */
  voteEndSlot: bigint; vetoEndSlot: bigint;
  state: "can-land" | "needs-votes" | "landed" | "too-late" | "original-not-passed" | "not-a-veto";
  text: string;
}
/** What a token holder needs to know about a veto proposal: how many more yes votes, until when. `live` = the vote
 *  mint's current supply. The distributor-side deadline (the original's activation epoch) is in incVetoableChanges. */
export function govVetoStatus(a: { veto: GovProposal; orig: GovProposal; live: bigint; votingPeriodSlots: bigint; slot: bigint }): GovVetoStatus {
  const sup = maxB(a.veto.snapshotSupply, a.live), floor = govVetoFloor(sup, a.orig.yesVotes), needed = floor + 1n, missing = a.veto.yesVotes >= needed ? 0n : needed - a.veto.yesVotes;
  const voteEndSlot = a.veto.votingEndSlot, vetoEndSlot = govFinalEndSlot(a.veto, a.votingPeriodSlots);
  const base = { missing, needed, floor, sup, voteEndSlot, vetoEndSlot };
  if (a.veto.actionKind !== GOV_ACTION.Veto || a.orig.actionKind === GOV_ACTION.Veto) return { ...base, state: "not-a-veto", text: "not a veto proposal (actionKind 3) of a non-veto proposal" };
  if (a.veto.passed !== 0 || a.orig.passed === GOV_PASSED.Vetoed) return { ...base, state: "landed", text: "the veto landed: the original is marked vetoed (passed = 2)" };
  if (a.orig.passed !== GOV_PASSED.Passed) return { ...base, state: "original-not-passed", text: "the original has not passed: nothing to veto (VetoProposal answers 709)" };
  if (a.slot >= vetoEndSlot) return { ...base, state: "too-late", text: `the veto window closed at slot ${vetoEndSlot} (votingEndSlot + votingPeriodSlots)` };
  if (missing === 0n) return { ...base, state: "can-land", text: `${a.veto.yesVotes} yes > ${floor}: anyone can send VetoProposal now (before slot ${vetoEndSlot})` };
  const voteOpen = a.slot < voteEndSlot;
  return { ...base, state: "needs-votes", text: `${missing} more yes votes needed (> max(${sup}/2, min(original yes ${a.orig.yesVotes}, ${sup} - 1)) = ${floor}); ${voteOpen ? `voting closes at slot ${voteEndSlot}` : "voting is CLOSED: this veto can no longer pass"}` };
}
