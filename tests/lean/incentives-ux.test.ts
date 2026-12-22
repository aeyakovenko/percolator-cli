/**
 * IncentivesModule client, the user's side: the reward status view (what am I owed, when can I claim, what next), the
 * claim builder (always the owner's own ATA), the RequestWithdraw wrappers (submit first), the grace-window planner
 * and the program-aware error decoder. No RPC.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  INC_IX, INC_CFG_SIZE, INC_TARGET_SIZE, INC_POOL_SIZE, INC_CHECKPOINT_SIZE, MAGIC_INC_CFG, MAGIC_INC_TARGET, MAGIC_INC_POOL, MAGIC_INC_CHECKPOINT,
  deriveIncPool, deriveIncCheckpoint, deriveIncTarget, incRewardStatus, incClaimIxs, incSubmitFirst, incSubmitNow, incSplitSetup, pvDepositWithSubmit, pvCancelWithdrawWithSubmit, pvRequestWithdrawWithSubmit, insRequestWithdrawWithSubmit, explainLeanError,
  parseIncentiveConfig, parseIncentiveTarget, parseIncEpochPool, parseIncReceiptCheckpoint, incReceiptView, type IncReader, type IncBinding, type IncEpochPool,
  PV_IX, PV_RECEIPT_SIZE, MAGIC_PVREC, INS_MODULE_IX, MODULE_INS_RECEIPT_SIZE, MAGIC_INS_RECEIPT, deriveInsPool,
} from "../../src/lean/index.js";

const K = (i: number) => new PublicKey(Buffer.alloc(32, i + 1));
const INC = K(50), CFG = K(51), PV = K(52), INSM = K(53), P = K(54), MINT = K(55), OWNER = K(56), VAULT = K(57), RECEIPT = K(58), LP = K(59), MARKET = K(60), OTHER = K(63);
const GENESIS = 1_000n, LEN = 40n;   // epoch e = [1000 + 40e, 1040 + 40e), claims of e open at 1060 + 40e
const cfgBuf = () => { const b = Buffer.alloc(INC_CFG_SIZE); b.writeUInt32LE(MAGIC_INC_CFG, 0); MINT.toBuffer().copy(b, 8); b.writeBigUInt64LE(12_000_000n, 104); b.writeBigUInt64LE(12_000_000n, 120); b.writeBigUInt64LE(LEN, 128); b.writeBigUInt64LE(GENESIS, 136); b.writeBigUInt64LE(1n, 144); b.writeBigUInt64LE(10_000n, 160); return b; };
const targetBuf = (key: PublicKey, w = 10_000n) => { const b = Buffer.alloc(INC_TARGET_SIZE); b.writeUInt32LE(MAGIC_INC_TARGET, 0); CFG.toBuffer().copy(b, 8); key.toBuffer().copy(b, 40); b.writeBigUInt64LE(w, 104); return b; };
/** fe3ad04: one pool per target; TV = the vault target's record */
const TV = deriveIncTarget(INC, CFG, VAULT);
const poolBuf = (epoch: bigint, cap = 12_000_000n, total = 1_000n, target = TV) => { const b = Buffer.alloc(INC_POOL_SIZE); b.writeUInt32LE(MAGIC_INC_POOL, 0); CFG.toBuffer().copy(b, 8); b.writeBigUInt64LE(epoch, 40); b.writeBigUInt64LE(cap, 48); b.writeBigUInt64LE(total, 56); target.toBuffer().copy(b, 72); return b; };
const chkBuf = (lastEpoch: bigint, score: bigint, claimed = false, counted = 0n, target = TV) => { const b = Buffer.alloc(INC_CHECKPOINT_SIZE); b.writeUInt32LE(MAGIC_INC_CHECKPOINT, 0); b[4] = claimed ? 1 : 0; CFG.toBuffer().copy(b, 8); target.toBuffer().copy(b, 40); OWNER.toBuffer().copy(b, 104); b.writeBigUInt64LE(lastEpoch, 136); b.writeBigUInt64LE(counted, 144); b.writeBigUInt64LE(score, 152); return b; };
const vaultReceipt = (shares = 4_000n, pending = 0n, req = 0n, start = 900n) => { const b = Buffer.alloc(PV_RECEIPT_SIZE); b.writeUInt32LE(MAGIC_PVREC, 0); VAULT.toBuffer().copy(b, 8); OWNER.toBuffer().copy(b, 40); b.writeBigUInt64LE(shares, 72); b.writeBigUInt64LE(pending, 88); b.writeBigUInt64LE(start, 104); b.writeBigUInt64LE(req, 112); return b; };
const insReceipt = (pool: PublicKey, shares = 4_000n) => { const b = Buffer.alloc(MODULE_INS_RECEIPT_SIZE); b.writeUInt32LE(MAGIC_INS_RECEIPT, 0); b.writeBigUInt64LE(shares, 8); pool.toBuffer().copy(b, 16); OWNER.toBuffer().copy(b, 48); b.writeBigUInt64LE(900n, 104); return b; };
const cfg = parseIncentiveConfig(cfgBuf()), target = parseIncentiveTarget(targetBuf(VAULT));
const pools = (...p: [bigint, bigint?][]) => new Map<bigint, IncEpochPool>(p.map(([e, total]) => [e, parseIncEpochPool(poolBuf(e, 12_000_000n, total ?? 1_000n))]));
const st = (slot: bigint, chk: Buffer | null, rc: Buffer | null, pl = pools([0n], [1n], [2n])) =>
  incRewardStatus({ cfg, target, slot, chk: chk ? parseIncReceiptCheckpoint(chk) : null, chkLamports: 2_004_480, receipt: incReceiptView(rc), pools: pl });

test("status: mid-epoch after a submit -> an ESTIMATE until claims open, and 'submit again in the grace window' later", () => {
  // epoch 1 = [1040, 1080); submitted at 1060 for 20 slots: score 4000 * 20 / 40 = 2000 of a pool total 4000
  const s = st(1_060n, chkBuf(1n, 2_000n, false, 1_060n), vaultReceipt(), pools([1n, 4_000n]));
  assert.equal(s.epochNow, 1n); assert.equal(s.next, "wait-claim");
  assert.deepEqual(s.payout, { amount: 6_000_000n, final: false });
  assert.equal(s.scored!.claimOpenSlot, 1_100n);
  assert.equal(s.unsubmitted!.epoch, 1n); assert.equal(s.unsubmitted!.delta, 0n, "nothing new to count in the slot of the submit");
  // in the grace window (epoch 2, before 1100): the last 20 slots of epoch 1 are not counted yet -> submit epoch 1 again
  const g = st(1_085n, chkBuf(1n, 2_000n, false, 1_060n), vaultReceipt(), pools([1n, 4_000n], [2n]));
  assert.equal(g.next, "submit-prev"); assert.equal(g.unsubmitted!.epoch, 1n); assert.equal(g.unsubmitted!.delta, 2_000n);
  assert.match(g.text, /submit epoch 1 again before slot 1100: \+2000/);
});

test("status: claim when open (final payout), then close only once nothing is unclaimed and the receipt is gone", () => {
  const c = st(1_101n, chkBuf(1n, 2_000n, false, 1_080n), vaultReceipt(), pools([1n, 4_000n], [2n]));
  assert.equal(c.next, "claim"); assert.deepEqual(c.payout, { amount: 6_000_000n, final: true }); assert.match(c.text, /claim epoch 1: 6000000/);
  assert.equal(c.closable, false);
  const gone = st(1_101n, chkBuf(1n, 2_000n, true, 1_080n), null, pools([1n, 4_000n], [2n]));
  assert.equal(gone.next, "close"); assert.ok(gone.closable); assert.match(gone.text, /2004480 lamports/);
});

test("status: a receipt that forgot the previous epoch is told to submit IT inside its grace window (not the current one)", () => {
  // no checkpoint at all, now = 1045 (epoch 1, grace of epoch 0 until 1060), pool 0 exists
  const s = st(1_045n, null, vaultReceipt(), pools([0n], [1n]));
  assert.equal(s.next, "submit-prev"); assert.equal(s.unsubmitted!.epoch, 0n); assert.equal(s.unsubmitted!.delta, 4_000n, "the whole epoch 0");
  // once the grace window closed (1060), epoch 0 is gone: submit the current one
  const late = st(1_061n, null, vaultReceipt(), pools([0n], [1n]));
  assert.equal(late.next, "submit"); assert.equal(late.unsubmitted!.epoch, 1n);
  // an epoch nobody opened a pool for never mints: not offered
  const unpooled = st(1_045n, null, vaultReceipt(), pools([1n]));
  assert.equal(unpooled.unsubmitted!.epoch, 1n);
});

test("status: a queued withdrawal is shown as earning nothing", () => {
  const s = st(1_070n, chkBuf(1n, 0n, false, 1_050n), vaultReceipt(4_000n, 1n, 1_050n), pools([1n]));
  assert.equal(s.queued, true); assert.equal(s.next, "queued"); assert.match(s.text, /earns nothing/);
});

test("incClaimIxs: the reward goes to the OWNER's associated token account, created idempotently in the same transaction", () => {
  const ixs = incClaimIxs(INC, { cfg: CFG, targetRecord: TV, mint: MINT, epoch: 3n, receipt: RECEIPT, owner: OWNER, payer: OTHER });
  assert.equal(ixs.length, 2); assert.ok(ixs[0].programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)); assert.equal(ixs[0].data[0], 1, "CreateIdempotent");
  const ata = getAssociatedTokenAddressSync(MINT, OWNER, true);
  assert.ok(ixs[0].keys[0].pubkey.equals(OTHER) && ixs[0].keys[1].pubkey.equals(ata) && ixs[0].keys[2].pubkey.equals(OWNER));
  assert.equal(ixs[1].data[0], INC_IX.ClaimEpoch); assert.ok(ixs[1].keys[5].pubkey.equals(ata)); assert.ok(ixs[1].keys[1].pubkey.equals(deriveIncPool(INC, TV, 3n)));
});

function chain(accounts: [PublicKey, Buffer][], slot: bigint): IncReader {
  const m = new Map(accounts.map(([k, v]) => [k.toBase58(), v]));
  return { getAccounts: async (keys) => keys.map((k) => m.get(k.toBase58()) ?? null), getSlot: async () => slot, getRent: async (size) => 1_000 + size };
}
const bind: IncBinding = { program: INC, cfg: CFG };
const kinds = (ixs: { programId: PublicKey; data: Buffer }[]) => ixs.map((ix) => (ix.programId.equals(INC) ? `inc:${ix.data[0]}` : ix.programId.equals(PV) ? `pv:${ix.data[0]}` : ix.programId.equals(INSM) ? `ins:${ix.data[0]}` : "other"));

test("RequestWithdraw wrappers: SubmitReceipt(current epoch) BEFORE the request (a request scores the epoch so far with the unqueued shares only)", async () => {
  const live: [PublicKey, Buffer][] = [[CFG, cfgBuf()], [deriveIncTarget(INC, CFG, VAULT), targetBuf(VAULT)], [RECEIPT, vaultReceipt()], [deriveIncCheckpoint(INC, CFG, RECEIPT), chkBuf(1n, 10n, false, 1_050n)], [deriveIncPool(INC, TV, 1n), poolBuf(1n)]];
  const v = await pvRequestWithdrawWithSubmit(chain(live, 1_070n), PV, { vault: VAULT, receipt: RECEIPT, owner: OWNER, vaultPortfolio: LP, percolatorProgram: P, shares: 4_000n }, bind);
  assert.deepEqual(kinds(v), [`inc:${INC_IX.SubmitReceipt}`, `pv:${PV_IX.RequestWithdrawVault}`]);
  assert.deepEqual(kinds(await pvRequestWithdrawWithSubmit(chain(live, 1_070n), PV, { vault: VAULT, receipt: RECEIPT, owner: OWNER, vaultPortfolio: LP, percolatorProgram: P, shares: 1n })), [`pv:${PV_IX.RequestWithdrawVault}`]);
  const [pool] = deriveInsPool(INSM, MARKET, 0n, 300n, 1);
  const acc: [PublicKey, Buffer][] = [[CFG, cfgBuf()], [deriveIncTarget(INC, CFG, pool), targetBuf(pool, 2_000n)], [RECEIPT, insReceipt(pool)], [deriveIncCheckpoint(INC, CFG, RECEIPT), chkBuf(1n, 10n, false, 1_050n, deriveIncTarget(INC, CFG, pool))], [deriveIncPool(INC, deriveIncTarget(INC, CFG, pool), 1n), poolBuf(1n, 2_400_000n, 1_000n, deriveIncTarget(INC, CFG, pool))]];
  const i = await insRequestWithdrawWithSubmit(chain(acc, 1_070n), INSM, { market: MARKET, receipt: RECEIPT, owner: OWNER, poolCooldownSlots: 0n, poolWithdrawDelaySlots: 300n, poolKind: 1, shares: 4_000n }, bind);
  assert.deepEqual(kinds(i), [`inc:${INC_IX.SubmitReceipt}`, `ins:${INS_MODULE_IX.RequestWithdraw}`]);
  assert.ok(i[0].keys[1].pubkey.equals(deriveIncTarget(INC, CFG, pool)), "the buffer pool PDA is the target key");
});

test("explainLeanError: decodes by the program that FAILED (innermost), with words a user can act on", () => {
  const programs = { [INC.toBase58()]: "incentives" as const, [PV.toBase58()]: "vault" as const, [INSM.toBase58()]: "insurance" as const, [P.toBase58()]: "core" as const };
  const fail = (prog: PublicKey | string, code: number) => `Program ${typeof prog === "string" ? prog : prog.toBase58()} failed: custom program error: 0x${code.toString(16)}`;
  const e809 = explainLeanError(programs, [`Program ${INC.toBase58()} invoke [1]`, fail(INC, 809)]);
  assert.equal(e809.kind, "incentives"); assert.equal(e809.name, "inc.claimNotOpen"); assert.match(e809.line, /claims for this epoch are not open yet/);
  // the same number means different things in the vault and in the insurance module
  assert.match(explainLeanError(programs, [fail(PV, 512)]).line, /vault\.withdrawNotRequested/);
  assert.match(explainLeanError(programs, [fail(INSM, 512)]).line, /ins\.withdrawExceedsRequest/);
  // a CPI failure: SPL Token fails first (wrong-mint destination of ClaimEpoch), then the incentives program
  const spl = explainLeanError(programs, [`Program ${INC.toBase58()} invoke [1]`, "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA invoke [2]", "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA failed: custom program error: 0x3", fail(INC, 3)]);
  assert.equal(spl.kind, "token"); assert.match(spl.line, /ANOTHER mint/);
  // a core code raised inside a vault instruction is decoded as the core's
  assert.match(explainLeanError(programs, [fail(PV, 106)]).line, /core\.oracleStale.*oracle/);
  // no logs: the custom code of the error text, and runtime errors in words
  assert.equal(explainLeanError(programs, [], 'transaction failed: {"InstructionError":[0,{"Custom":808}]}').code, 808);
  assert.match(explainLeanError(programs, [`Program ${INC.toBase58()} failed: invalid account data for instruction`]).line, /wrong size or layout/);
});

test("grace window: a receipt nobody submitted in epoch 0 is NOT rolled into epoch 1 (that loses epoch 0 for good: 806)", async () => {
  // slot 1045: epoch 1, grace of epoch 0 until 1060; pools 0 and 1 exist; no checkpoint
  const acc: [PublicKey, Buffer][] = [[CFG, cfgBuf()], [deriveIncTarget(INC, CFG, VAULT), targetBuf(VAULT)], [RECEIPT, vaultReceipt()], [deriveIncPool(INC, TV, 0n), poolBuf(0n)], [deriveIncPool(INC, TV, 1n), poolBuf(1n)]];
  const a = { receipt: RECEIPT, targetKey: VAULT, owner: OWNER };
  // the plain submit: epoch 0, the whole of it
  const now = await incSubmitNow(chain(acc, 1_045n), bind, a);
  assert.equal(now.status, "submit-prev"); assert.equal(now.epoch, 0n);
  assert.deepEqual(kinds(now.ixs), [`inc:${INC_IX.AllocRecord}`, `inc:${INC_IX.SubmitReceipt}`]);
  assert.ok(now.ixs[1].keys[2].pubkey.equals(deriveIncPool(INC, TV, 0n)));
  assert.match(now.why, /\+4000/);
  // before a top-up: refuse by default (the top-up costs epoch 0 or epoch 1 so far), from claimOpen(0) on it is free
  await assert.rejects(() => incSubmitFirst(chain(acc, 1_045n), bind, a), (e: any) => e.readySlot === 1_060n && /epoch-0 slots \(\+4000\)/.test(e.message) && /epoch-1 slots so far \(\+500\)/.test(e.message));
  const skip = await pvDepositWithSubmit(chain(acc, 1_045n), PV, { dex: K(1), mint: K(2), vault: K(3) }, { vault: VAULT, receipt: RECEIPT, owner: OWNER, vaultPortfolio: LP, percolatorProgram: P, sourceToken: K(61), amount: 1n }, { ...bind, onBlocked: "skip" });
  assert.deepEqual(kinds(skip), [`inc:${INC_IX.AllocRecord}`, `inc:${INC_IX.SubmitReceipt}`, `pv:${PV_IX.DepositVault}`]);
  assert.ok(skip[1].keys[2].pubkey.equals(deriveIncPool(INC, TV, 0n)), "skip keeps epoch 0");
  const forfeit = await incSubmitFirst(chain(acc, 1_045n), { ...bind, onBlocked: "forfeit" }, a);
  assert.equal(forfeit.status, "submit"); assert.equal(forfeit.epoch, 1n); assert.match(forfeit.why, /uncounted slots \(\+4000\) are given up/);
  // an epoch nobody opened a pool for cannot be submitted: straight to the current epoch, as before
  const noPool0 = acc.filter(([k]) => !k.equals(deriveIncPool(INC, TV, 0n)));
  assert.equal((await incSubmitFirst(chain(noPool0, 1_045n), bind, a)).status, "submit");
  // after the grace window: the current epoch
  assert.equal((await incSubmitNow(chain(acc, 1_061n), bind, a)).epoch, 1n);
});

test("grace window, diligent receipt (epoch 0 scored mid-epoch): incSubmitNow submits epoch 0 again (no throw), then 'wait'", async () => {
  const withChk = (counted: bigint): [PublicKey, Buffer][] => [[CFG, cfgBuf()], [deriveIncTarget(INC, CFG, VAULT), targetBuf(VAULT)], [RECEIPT, vaultReceipt()], [deriveIncCheckpoint(INC, CFG, RECEIPT), chkBuf(0n, 2_000n, false, counted)], [deriveIncPool(INC, TV, 0n), poolBuf(0n)], [deriveIncPool(INC, TV, 1n), poolBuf(1n)]];
  const a = { receipt: RECEIPT, targetKey: VAULT, owner: OWNER };
  const p = await incSubmitNow(chain(withChk(1_020n), 1_045n), bind, a);
  assert.equal(p.status, "submit-prev"); assert.deepEqual(kinds(p.ixs), [`inc:${INC_IX.SubmitReceipt}`]); assert.match(p.why, /\+2000/);
  const w = await incSubmitNow(chain(withChk(1_040n), 1_045n), bind, a);
  assert.equal(w.status, "wait"); assert.equal(w.ixs.length, 0); assert.match(w.why, /from slot 1060/);
  // from claimOpen(0): claim epoch 0, then submit epoch 1
  const c = await incSubmitNow(chain(withChk(1_040n), 1_061n), bind, a);
  assert.equal(c.status, "claim+submit"); assert.ok(c.ixs.at(-1)!.keys[2].pubkey.equals(deriveIncPool(INC, TV, 1n)));
});

test("grace window, a QUEUED receipt with an unclaimed previous score: CancelWithdraw is not refused (nothing of the current epoch to lose)", async () => {
  // half queued since slot 1030 (epoch 0); epoch-0 score counted to 1030, unclaimed; now 1045 (grace of epoch 0)
  const acc: [PublicKey, Buffer][] = [[CFG, cfgBuf()], [deriveIncTarget(INC, CFG, VAULT), targetBuf(VAULT)], [RECEIPT, vaultReceipt(4_000n, 2_000n, 1_030n)], [deriveIncCheckpoint(INC, CFG, RECEIPT), chkBuf(0n, 1_500n, false, 1_030n)],
    [deriveIncPool(INC, TV, 0n), poolBuf(0n)], [deriveIncPool(INC, TV, 1n), poolBuf(1n)]];
  const ixs = await pvCancelWithdrawWithSubmit(chain(acc, 1_045n), PV, { vault: VAULT, receipt: RECEIPT, owner: OWNER }, bind);
  assert.deepEqual(kinds(ixs), [`pv:${PV_IX.CancelWithdrawVault}`], "the bare cancel, no throw");
  const plan = await incSubmitFirst(chain(acc, 1_045n), bind, { receipt: RECEIPT, targetKey: VAULT, owner: OWNER });
  assert.equal(plan.status, "blocked-skipped"); assert.match(plan.why, /nothing is lost/);
  // the same receipt NOT queued, with slots of epoch 1 already countable: a real trade-off -> refused by default
  const live: [PublicKey, Buffer][] = acc.map(([k, v]) => [k, k.equals(RECEIPT) ? vaultReceipt() : v]);
  await assert.rejects(() => pvCancelWithdrawWithSubmit(chain(live, 1_045n), PV, { vault: VAULT, receipt: RECEIPT, owner: OWNER }, bind), (e: any) => e.readySlot === 1_060n);
});

test("incSplitSetup: checkpoint / pool setup and an older claim can go first; SubmitReceipt stays in front of the change", async () => {
  // first submit of epoch 1 by a receipt whose epoch-0 score is claimable: ATA + ClaimEpoch(0) + AllocRecord pool + InitEpochPool + SubmitReceipt(1) + deposit
  const acc: [PublicKey, Buffer][] = [[CFG, cfgBuf()], [deriveIncTarget(INC, CFG, VAULT), targetBuf(VAULT)], [RECEIPT, vaultReceipt()], [deriveIncCheckpoint(INC, CFG, RECEIPT), chkBuf(0n, 1_500n, false, 1_040n)], [deriveIncPool(INC, TV, 0n), poolBuf(0n)]];
  const ixs = await pvDepositWithSubmit(chain(acc, 1_070n), PV, { dex: K(1), mint: K(2), vault: K(3) }, { vault: VAULT, receipt: RECEIPT, owner: OWNER, vaultPortfolio: LP, percolatorProgram: P, sourceToken: K(61), amount: 1n }, bind);
  const { setup, rest } = incSplitSetup(INC, ixs);
  assert.deepEqual(kinds(setup), ["other", `inc:${INC_IX.ClaimEpoch}`, `inc:${INC_IX.AllocRecord}`, `inc:${INC_IX.InitEpochPool}`]);
  assert.deepEqual(kinds(rest), [`inc:${INC_IX.SubmitReceipt}`, `pv:${PV_IX.DepositVault}`]);
  // nothing to set up: everything stays together
  const plain = incSplitSetup(INC, rest);
  assert.equal(plain.setup.length, 0); assert.equal(plain.rest.length, 2);
});

test("status: in the grace window with the previous score unclaimed and counted to its end, the CURRENT epoch is 'wait-claim' (not 'submit')", () => {
  // epoch 0 counted to its end (1040), unclaimed; now 1045: epoch 1 has 5 countable slots but cannot be submitted before 1060
  const s = st(1_045n, chkBuf(0n, 2_000n, false, 1_040n), vaultReceipt(), pools([0n, 4_000n], [1n]));
  assert.equal(s.next, "wait-claim"); assert.equal(s.unsubmitted!.epoch, 1n);
  assert.match(s.text, /estimate until slot 1060.*then claim it and submit epoch 1 \(\+500 so far/);
});

test("a submit that would score 0 is not sent (it would only pay the checkpoint / non-refundable pool rent): queued receipt; an open older claim is still sent", async () => {
  // fully queued since 1030; now 1070 (epoch 1, after the grace window of epoch 0); no pool 1 yet; epoch-0 score claimed
  const queued: [PublicKey, Buffer][] = [[CFG, cfgBuf()], [deriveIncTarget(INC, CFG, VAULT), targetBuf(VAULT)], [RECEIPT, vaultReceipt(4_000n, 4_000n, 1_030n)], [deriveIncCheckpoint(INC, CFG, RECEIPT), chkBuf(0n, 1_000n, true, 1_030n)], [deriveIncPool(INC, TV, 0n), poolBuf(0n)]];
  const a = { receipt: RECEIPT, targetKey: VAULT, owner: OWNER };
  const n = await incSubmitNow(chain(queued, 1_070n), bind, a);
  assert.equal(n.status, "nothing"); assert.equal(n.ixs.length, 0); assert.match(n.why, /queued/);
  // the same receipt with its epoch-0 score UNCLAIMED: the claim is still built, the zero submit is not
  const owed = queued.map(([k, v]): [PublicKey, Buffer] => [k, k.equals(deriveIncCheckpoint(INC, CFG, RECEIPT)) ? chkBuf(0n, 1_000n, false, 1_030n) : v]);
  const c = await incSubmitNow(chain(owed, 1_070n), bind, a);
  assert.equal(c.status, "claim"); assert.deepEqual(kinds(c.ixs), ["other", `inc:${INC_IX.ClaimEpoch}`]);
  // a fresh receipt deposited in this very slot: nothing to count, no checkpoint rent
  const fresh: [PublicKey, Buffer][] = [[CFG, cfgBuf()], [deriveIncTarget(INC, CFG, VAULT), targetBuf(VAULT)], [RECEIPT, vaultReceipt(4_000n, 0n, 0n, 1_070n)], [deriveIncPool(INC, TV, 1n), poolBuf(1n)]];
  assert.equal((await incSubmitNow(chain(fresh, 1_070n), bind, a)).ixs.length, 0);
});

test("#141.1 status: an epoch whose pool nobody opened must be submitted before the epoch ENDS (InitEpochPool 803 after), not before the grace window closes", () => {
  const s = st(1_035n, null, vaultReceipt(), new Map());
  assert.equal(s.next, "submit"); assert.equal(s.unsubmitted!.epoch, 0n); assert.equal(s.unsubmitted!.delta, 3_500n);
  assert.equal(s.unsubmitted!.submitClosesSlot, 1_040n, "the end of epoch 0, not its grace window (1060)");
  assert.equal(s.unsubmitted!.poolUnopened, true);
  assert.match(s.text, /before slot 1040.*pool is not opened yet/);
  // once the pool exists the grace window applies again
  const p = st(1_035n, null, vaultReceipt(), pools([0n]));
  assert.deepEqual([p.unsubmitted!.submitClosesSlot, p.unsubmitted!.poolUnopened], [1_060n, undefined]);
});

test("#141.2 status: a PARTIAL withdrawal request does not hide the score of the slots before it (incSubmitNow would submit it)", async () => {
  // 4000 shares, 2000 queued at 1030, no checkpoint; at 1045 epoch 0's grace window is open: 2000 x 30 / 40 = 1500
  const s = st(1_045n, null, vaultReceipt(4_000n, 2_000n, 1_030n, 900n), pools([0n], [1n]));
  assert.equal(s.queued, true);
  assert.deepEqual([s.next, s.unsubmitted!.epoch, s.unsubmitted!.delta, s.unsubmitted!.submitClosesSlot], ["submit-prev", 0n, 1_500n, 1_060n]);
  assert.match(s.text, /submit epoch 0 before slot 1060: \+1500 .*queued withdrawal/);
  // the planner agrees: the plain submit sends SubmitReceipt(epoch 0) for exactly those slots
  const acc: [PublicKey, Buffer][] = [[CFG, cfgBuf()], [deriveIncTarget(INC, CFG, VAULT), targetBuf(VAULT)], [RECEIPT, vaultReceipt(4_000n, 2_000n, 1_030n, 900n)], [deriveIncPool(INC, TV, 0n), poolBuf(0n)], [deriveIncPool(INC, TV, 1n), poolBuf(1n)]];
  const plan = await incSubmitNow(chain(acc, 1_045n), bind, { receipt: RECEIPT, targetKey: VAULT, owner: OWNER });
  assert.deepEqual([plan.status, plan.epoch], ["submit-prev", 0n]); assert.match(plan.why, /\+1500/);
  // nothing left before the request: "queued" as before
  const q = st(1_070n, chkBuf(1n, 0n, false, 1_050n), vaultReceipt(4_000n, 1n, 1_050n), pools([1n]));
  assert.equal(q.next, "queued");
});

test("#148 incSubmitFirst: lamports sent to the checkpoint PDA first do not hide that the checkpoint is missing", async () => {
  const base: [PublicKey, Buffer][] = [[CFG, cfgBuf()], [deriveIncTarget(INC, CFG, VAULT), targetBuf(VAULT)], [RECEIPT, vaultReceipt()], [deriveIncPool(INC, TV, 1n), poolBuf(1n)]];
  const a = { receipt: RECEIPT, targetKey: VAULT, owner: OWNER };
  const without = await incSubmitFirst(chain(base, 1_070n), bind, a);
  const dusted = await incSubmitFirst(chain([...base, [deriveIncCheckpoint(INC, CFG, RECEIPT), Buffer.alloc(0)]], 1_070n), bind, a);
  assert.equal(without.status, "submit"); assert.ok(kinds(without.ixs).includes(`inc:${INC_IX.AllocRecord}`));
  assert.deepEqual(kinds(dusted.ixs), kinds(without.ixs));
});
