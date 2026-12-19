/**
 * InsuranceModule client (`insurance_module.so`, percolator-lean 6addc73): the standalone, keyless LP share pool over a
 * market's insurance (pool kind 0) OR over its bad-debt buffer (pool kind 1). Builders, parsers, the exact share math
 * and a discovery scan.
 *
 * MODEL
 *   - CreateMarket (core) freezes Market.insuranceAuth = the kind-0 pool and / or Market.bufferAuth = the kind-1 pool,
 *     pool = PDA([tag, market, cooldownSlots u64 LE (, withdrawDelaySlots u64 LE when > 0)], moduleProgram), tag =
 *     "ins_pool" (kind 0) / "buf_pool" (kind 1): the kind, the cooldown and the withdraw delay are part of the
 *     address, so nobody can create the market's pool with other ones.
 *   - A BUFFER pool (kind 1) is the same share pool over Market.buffer: Deposit CPIs core op 24, Withdraw op 25 signed
 *     by the pool PDA, NAV = cash = B (the buffer has no fronting; a bad-debt charge simply lowers B for every share).
 *     A buffer that was in the market BEFORE the pool's first deposit goes to the dead shares: fund a pool-owned buffer
 *     ONLY through the module (never core op 24 first).
 *   - InitPool (op 0, permissionless, one-shot): CREATES the pool PDA (tops it up to `rentLamports` from the payer,
 *     Allocate(168) + Assign(module) signed with the seeds), binds it to (percolator program, dex, market, quote mint)
 *     and to the market's marketId (a market closed and re-created at the same address is another market: every op
 *     that reads the market fails 110 marketMismatch on a different id), and stores the kind (byte 5), `cooldownSlots` and `withdrawDelaySlots` (each <= 7 days). A second InitPool fails
 *     AccountAlreadyInitialized. Create the market and its pool in ONE transaction (the deploy runbook does).
 *   - Deposit (op 1): needs an ACTIVE market under its front cap (insLateDepositProblem); mints shares at NAV = I + F
 *     (Market.insurance + Market.insFronted), then CPIs core op 8 with the owner's signature. First deposit: amount >
 *     1000 atoms, minted = amount - 1000, totalShares = NAV + amount (the 1000 dead shares and any insurance that was
 *     already there belong to nobody, forever). A FRESH receipt (magic 0) must sign. With `minShares` (17-byte
 *     data) fewer minted shares fail 510 before any write.
 *   - Withdraw (op 2): after the pool's cooldown (counted from the receipt's exact last deposit slot) burns shares for
 *     CASH ONLY: payout = floor(burn * I / totalShares), then the pool PDA signs core op 9. Works while insFronted >
 *     0. The leaver gets nothing for its share of F and keeps no claim on it: a later repay of F raises I for the
 *     shares that are still there (and for the dead shares).
 *   - THE WITHDRAW QUEUE (pools with withdrawDelaySlots > 0; a delay-0 pool ignores it): RequestWithdraw (op 4)
 *     sets receipt.pendingWithdrawShares = shares (<= the receipt's shares, 108; 514 while a request is pending),
 *     withdrawUnlockSlot = slot + delay and exitCapPayout = floor(shares * NAV / totalShares) (NAV = I + F, or B);
 *     nothing is burned and the shares keep bearing losses. Withdraw then needs a request (511), burn <= pending
 *     (512) and slot >= unlock (513), pays min(the live cash value, floor(burn * exitCapPayout / pending)) and
 *     reduces pending and the cap. WHAT THE CAP CUTS OFF STAYS IN THE POOL for the remaining and the dead shares
 *     (insQueuedWithdrawPayout): if the pool's NAV per share rose after the request, CancelWithdraw + a new request
 *     (a new delay) is the only way to be paid it. CancelWithdraw (op 5) clears the request. A MATURED REQUEST
 *     NEVER EXPIRES and a later Deposit does not touch it: an LP that queues all its shares right after depositing
 *     has an instant exit (at no more than the value it had when it queued) from one delay later on, for as long as
 *     it likes — the delay only binds LPs who did not queue in advance (insQueuedWithdrawProblem). startSlot (the
 *     slot of the last Deposit / CancelWithdraw), withdrawRequestSlot and minShares (the smallest balance since the
 *     receipt was last empty) are bookkeeping for an off-chain reward: no instruction reads them.
 *   - CloseReceipt (op 3): rent of an empty receipt back to its owner.
 *   - Sizes are checked and never migrated: pool >= 168 B, receipt == 136 B (InvalidAccountData otherwise). The
 *     160 B pools of 1bcb95f .. 27bc839 and the 104 B receipts of 1bcb95f .. 2bb0aa2 are refused by this module: a
 *     160 B pool takes no Deposit / Withdraw / RequestWithdraw any more — whatever its market's insurance or buffer
 *     holds then can never leave (the pool PDA is the only authority) — and a 104 B receipt no op at all.
 */
import { Connection, PublicKey, SystemProgram, TransactionInstruction, type AccountMeta, type GetProgramAccountsFilter } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, MAGIC_CLOSED } from "./constants.js";
import type { VaultAccounts } from "./instructions.js";

export const INS_POOL_SIZE = 168;
export const MODULE_INS_RECEIPT_SIZE = 136;
export const MAGIC_INS_POOL = 0x50534e49;    // "INSP"
export const MAGIC_INS_RECEIPT = 0x52534e49; // "INSR"
/** shares locked forever by the first deposit (anti-inflation); the first deposit must be LARGER than this */
export const DEAD_INS_SHARES = 1_000n;
export const INS_POOL_SEED = Buffer.from("ins_pool");
export const BUF_POOL_SEED = Buffer.from("buf_pool");
/** InsPool.poolKind (byte 5): what the pool holds shares of. 0 = Market.insurance (core ops 8 / 9, auth = Market.insuranceAuth),
 *  1 = Market.buffer (core ops 24 / 25, auth = Market.bufferAuth). */
export const INS_POOL_KIND = { Insurance: 0, Buffer: 1 } as const;
export type InsPoolKind = 0 | 1;
export const INS_MODULE_IX = { InitPool: 0, Deposit: 1, Withdraw: 2, CloseReceipt: 3, RequestWithdraw: 4, CancelWithdraw: 5 } as const;
export const InsPoolOff = { magic: 0, bump: 4, poolKind: 5, cooldownSlots: 8, totalShares: 16, percolatorProg: 24, dex: 56, market: 88, quoteMint: 120, withdrawDelaySlots: 152, marketId: 160 } as const;
/** lastDepositSlot @80: the exact slot of the last deposit — what the withdraw cooldown counts from; @88 / @96 / @112 /
 *  @120: the queued withdrawal (RequestWithdraw); @104 / @128: reward bookkeeping no instruction reads. */
export const InsRecOff = { magic: 0, lastDepositBucket: 4, shares: 8, pool: 16, owner: 48, lastDepositSlot: 80, pendingWithdrawShares: 88, withdrawUnlockSlot: 96,
  startSlot: 104, withdrawRequestSlot: 112, exitCapPayout: 120, minShares: 128 } as const;
/** module error codes (namespace IErr); it also returns core PErr codes (103 invalidParams, 108 insufficientFunds, ...) */
export const INS_MODULE_ERRORS: Readonly<Record<number, string>> = {
  500: "progMismatch", 501: "dexMismatch", 502: "mktMismatch", 503: "mintMismatch", 504: "poolMismatch",
  505: "cooldownActive", 506: "authMismatch", 507: "pdaMismatch", 508: "poolWipedOut", 509: "sharesNonzero",
  510: "minSharesNotMet", 511: "withdrawNotRequested", 512: "withdrawExceedsRequest", 513: "withdrawTimerActive", 514: "withdrawAlreadyPending", 515: "minPayoutNotMet",
};
/** sol_log_64 tags: init (cooldownSlots, bump), deposit (amount, minted, newTotalShares, nav),
 *  withdraw (burnShares, payout, newTotalShares, insurance), close (lamports), request / cancel withdraw */
export const EVT_INS_INIT = 51, EVT_INS_DEPOSIT = 52, EVT_INS_WITHDRAW = 53, EVT_INS_CLOSE = 54, EVT_INS_REQ_WITHDRAW = 55, EVT_INS_CANCEL_WITHDRAW = 56;
/** MAX_COOLDOWN_SLOTS (~7 days at 400 ms): InitPool fails 103 above it */
export const INS_MAX_COOLDOWN_SLOTS = 1_512_000n;
/** the same bound on InitPool's withdrawDelaySlots */
export const INS_MAX_WITHDRAW_DELAY_SLOTS = INS_MAX_COOLDOWN_SLOTS;
/** InitPool requires `rentLamports >= 2,060,160` and fails 103 below it (InsuranceModule.lean `handleInitPool`; the
 *  constant was the 168 B pool's rent-exempt minimum at the old 6,960 lamports/byte rate; checked on devnet: 2,039,280 is
 *  rejected). The program tops the pool PDA up to this balance from the payer. This is the default and the client-side
 *  minimum. */
export const INS_POOL_MIN_RENT_LAMPORTS = 2_060_160n;

const U64_MAX = (1n << 64n) - 1n;
const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });
function u64Arg(fn: string, name: string, v: bigint): bigint {
  if (typeof v !== "bigint" || v < 0n || v > U64_MAX) throw new RangeError(`${fn}: ${name} must be a u64 bigint, got ${String(v)}`);
  return v;
}
function distinct(fn: string, named: [string, PublicKey][]) {
  const seen = new Map<string, string>();
  for (const [name, key] of named) {
    const prev = seen.get(key.toBase58());
    if (prev !== undefined) throw new Error(`${fn}: ${name} must be distinct from ${prev} (${key.toBase58()})`);
    seen.set(key.toBase58(), name);
  }
}

const le8 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v, 0); return b; };
/** The pool PDA — the value to pass as CreateMarket's insuranceAuth (kind 0) / bufferAuth (kind 1): ["ins_pool" |
 *  "buf_pool", market, cooldownSlots u64 LE] and, ONLY when withdrawDelaySlots > 0, a further seed withdrawDelaySlots
 *  u64 LE. All are the values the pool will be / was created with (InsPool.poolKind / .cooldownSlots /
 *  .withdrawDelaySlots); other values are another address. */
export function deriveInsPool(moduleProgram: PublicKey, market: PublicKey, cooldownSlots: bigint, withdrawDelaySlots = 0n, poolKind: InsPoolKind = 0): [PublicKey, number] {
  const seeds = [poolKind === 1 ? BUF_POOL_SEED : INS_POOL_SEED, market.toBuffer(), le8(u64Arg("deriveInsPool", "cooldownSlots", cooldownSlots))];
  if (u64Arg("deriveInsPool", "withdrawDelaySlots", withdrawDelaySlots) > 0n) seeds.push(le8(withdrawDelaySlots));
  return PublicKey.findProgramAddressSync(seeds, moduleProgram);
}
/** The Deposit guard, null when the deposit passes it: the market must be ACTIVE (101 invalidStatus) and
 *  insFronted <= floor((insurance + insFronted) * maxFrontBps / 10000) (103 invalidParams).
 *  `status`: Market.status (0 = ACTIVE). */
export function insLateDepositProblem(m: InsMarketView & { status: number; maxFrontBps: bigint }): { code: number; why: string } | null {
  if (m.status !== 0) return { code: 101, why: `market status ${m.status} is not ACTIVE` };
  const nav = m.insurance + m.insFronted, cap = (nav * m.maxFrontBps) / 10_000n;
  if (m.insFronted > cap) return { code: 103, why: `insFronted ${m.insFronted} > floor(NAV ${nav} * maxFrontBps ${m.maxFrontBps} / 10000) = ${cap}` };
  return null;
}

// ---------------------------------------------------------------- instruction builders
/** op 0 InitPool. Accounts (7): pool(W) = the uncreated PDA, payer(W, S), market, dex, quoteMint, percolatorProgram,
 *  System program. Data [0, bump, cooldownSlots u64, rentLamports u64] = 18 B, + withdrawDelaySlots u64 = 26 B when the
 *  delay is > 0 (absent = 0), + poolKind u8 = 27 B for a buffer pool (absent = 0). The market's insuranceAuth (kind 0)
 *  / bufferAuth (kind 1) must be this pool (506).
 *  `cooldownSlots`: a withdraw needs slot >= receipt.lastDepositSlot + cooldownSlots (0 = none). Immutable; it is part
 *  of the pool's address, so it must be the value the market's insuranceAuth was derived with (506 otherwise); the
 *  program rejects > INS_MAX_COOLDOWN_SLOTS (103).
 *  `withdrawDelaySlots`: slots between RequestWithdraw and the first Withdraw it allows (0 = no queue). Immutable and
 *  part of the address like the cooldown.
 *  `rentLamports`: the pool PDA is topped up to this balance from `payer` (default / minimum INS_POOL_MIN_RENT_LAMPORTS). */
export function insInitPool(moduleProgram: PublicKey, a: { payer: PublicKey; market: PublicKey; dex: PublicKey; quoteMint: PublicKey; percolatorProgram: PublicKey; cooldownSlots: bigint; withdrawDelaySlots?: bigint; rentLamports?: bigint; poolKind?: InsPoolKind }) {
  const fn = "insInitPool", kind = a.poolKind ?? 0, cd = u64Arg(fn, "cooldownSlots", a.cooldownSlots), delay = u64Arg(fn, "withdrawDelaySlots", a.withdrawDelaySlots ?? 0n), rentLamports = u64Arg(fn, "rentLamports", a.rentLamports ?? INS_POOL_MIN_RENT_LAMPORTS);
  if (cd > INS_MAX_COOLDOWN_SLOTS) throw new RangeError(`${fn}: cooldownSlots ${cd} > MAX_COOLDOWN_SLOTS ${INS_MAX_COOLDOWN_SLOTS} (the program rejects it, 103)`);
  if (delay > INS_MAX_WITHDRAW_DELAY_SLOTS) throw new RangeError(`${fn}: withdrawDelaySlots ${delay} > ${INS_MAX_WITHDRAW_DELAY_SLOTS} (the program rejects it, 103)`);
  if (rentLamports < INS_POOL_MIN_RENT_LAMPORTS) throw new RangeError(`${fn}: rentLamports ${rentLamports} < ${INS_POOL_MIN_RENT_LAMPORTS} (the program rejects it, 103)`);
  const [pool, bump] = deriveInsPool(moduleProgram, a.market, cd, delay, kind);
  distinct(fn, [["pool", pool], ["payer", a.payer], ["market", a.market], ["dex", a.dex], ["quoteMint", a.quoteMint], ["percolatorProgram", a.percolatorProgram], ["systemProgram", SystemProgram.programId]]);
  const d = Buffer.alloc(kind === 1 ? 27 : delay > 0n ? 26 : 18);
  d.writeUInt8(INS_MODULE_IX.InitPool, 0); d.writeUInt8(bump, 1); d.writeBigUInt64LE(cd, 2); d.writeBigUInt64LE(rentLamports, 10);
  if (d.length >= 26) d.writeBigUInt64LE(delay, 18);
  if (kind === 1) d.writeUInt8(1, 26);
  return new TransactionInstruction({ programId: moduleProgram,
    keys: [w(pool), w(a.payer, true), r(a.market), r(a.dex), r(a.quoteMint), r(a.percolatorProgram), r(SystemProgram.programId)], data: d });
}
interface InsMoveArgs { market: PublicKey; receipt: PublicKey; owner: PublicKey; percolatorProgram: PublicKey;
  /** the cooldown of the market's pool (InsPool.cooldownSlots): it is part of the pool's address */
  poolCooldownSlots: bigint;
  /** the withdraw delay of the market's pool (InsPool.withdrawDelaySlots; default 0): part of the address when > 0 */
  poolWithdrawDelaySlots?: bigint;
  /** which of the market's pools (default 0 = the insurance pool; 1 = the buffer pool): part of the address */
  poolKind?: InsPoolKind }
function moveKeys(moduleProgram: PublicKey, v: VaultAccounts, a: InsMoveArgs, token: PublicKey, fn: string, receiptSigner = false): AccountMeta[] {
  const [pool] = deriveInsPool(moduleProgram, a.market, a.poolCooldownSlots, a.poolWithdrawDelaySlots ?? 0n, a.poolKind ?? 0);
  distinct(fn, [["pool", pool], ["receipt", a.receipt], ["owner", a.owner], ["dex", v.dex], ["market", a.market], ["token", token], ["mint", v.mint], ["vault", v.vault],
    ["tokenProgram", v.tokenProgram ?? TOKEN_PROGRAM_ID], ["percolatorProgram", a.percolatorProgram]]);
  return [w(pool), w(a.receipt, receiptSigner), r(a.owner, true), w(v.dex), w(a.market), w(token), r(v.mint), w(v.vault), r(v.tokenProgram ?? TOKEN_PROGRAM_ID), r(a.percolatorProgram)];
}
/** op 1 Deposit. `receipt`: a fresh 136 B account owned by the module (zeroed) or the owner's existing receipt of this
 *  pool. Accounts (10): pool(W), receipt(W), owner(S), dex(W), market(W), sourceToken(W), mint, vault(W), tokenProgram,
 *  percolatorProgram. Data [1, amount u64] = 9 B, or with `minShares` [1, amount u64, minShares u64] = 17 B (fewer
 *  shares minted -> 510 before any write; insDepositMint predicts the mint).
 *  `receiptSigner`: mark the receipt as a signer — REQUIRED for a FRESH receipt (magic == 0; MissingRequiredSignature
 *  otherwise), not needed for a receipt that already holds this owner's shares. The receipt keypair must then sign
 *  the transaction (it signs the one that creates the receipt account anyway). */
/** INCENTIVES: a deposit onto an EXISTING receipt resets its startSlot — with a distributor configured use the
 *  ...WithSubmit wrapper of incentives-module.ts, which submits the receipt for the current epoch first. */
export function insDeposit(moduleProgram: PublicKey, v: VaultAccounts, a: InsMoveArgs & { sourceToken: PublicKey; amount: bigint; minShares?: bigint; receiptSigner?: boolean }) {
  const fn = "insDeposit", amount = u64Arg(fn, "amount", a.amount);
  if (amount === 0n) throw new RangeError(`${fn}: amount must be > 0`);
  const d = Buffer.alloc(a.minShares === undefined ? 9 : 17);
  d.writeUInt8(INS_MODULE_IX.Deposit, 0); d.writeBigUInt64LE(amount, 1);
  if (a.minShares !== undefined) d.writeBigUInt64LE(u64Arg(fn, "minShares", a.minShares), 9);
  return new TransactionInstruction({ programId: moduleProgram, keys: moveKeys(moduleProgram, v, a, a.sourceToken, fn, a.receiptSigner === true), data: d });
}
/** op 2 Withdraw: burn `burnShares` of the owner's receipt for floor(burnShares * I / totalShares) of CASH (see
 *  insWithdrawPayout). Same 10 accounts with destToken in place of sourceToken. Data [2, burnShares u64] = 9 B. On a
 *  pool with a withdraw delay it needs a matured RequestWithdraw covering the burn (insQueuedWithdrawProblem) and pays
 *  no more than the request's cap (insQueuedWithdrawPayout). */
/** `minPayout` (32a6816+): when given, the 17-byte form [2, burnShares u64, minPayout u64]; the module refuses with 515
 *  minPayoutNotMet if the computed payout is below it (no state written). Omitted: the legacy 9-byte form (minPayout 0). */
export function insWithdraw(moduleProgram: PublicKey, v: VaultAccounts, a: InsMoveArgs & { destToken: PublicKey; burnShares: bigint; minPayout?: bigint }) {
  const fn = "insWithdraw", burn = u64Arg(fn, "burnShares", a.burnShares);
  if (burn === 0n) throw new RangeError(`${fn}: burnShares must be > 0`);
  const d = Buffer.alloc(a.minPayout === undefined ? 9 : 17);
  d.writeUInt8(INS_MODULE_IX.Withdraw, 0); d.writeBigUInt64LE(burn, 1);
  if (a.minPayout !== undefined) d.writeBigUInt64LE(u64Arg(fn, "minPayout", a.minPayout), 9);
  return new TransactionInstruction({ programId: moduleProgram, keys: moveKeys(moduleProgram, v, a, a.destToken, fn), data: d });
}
/** op 4 RequestWithdraw: queue `shares` of the receipt (pending = shares, unlock = slot + the pool's delay, exit cap =
 *  the shares' NAV now; nothing is burned). Accounts (4): pool, receipt(W), owner(S), market. Data [4, shares u64] =
 *  9 B. 103 on a pool without a delay, 108 above the receipt's shares, 514 while a request is pending. */
export function insRequestWithdraw(moduleProgram: PublicKey, a: Pick<InsMoveArgs, "market" | "receipt" | "owner" | "poolCooldownSlots" | "poolWithdrawDelaySlots" | "poolKind"> & { shares: bigint }) {
  const fn = "insRequestWithdraw", shares = u64Arg(fn, "shares", a.shares);
  if (shares === 0n) throw new RangeError(`${fn}: shares must be > 0`);
  const [pool] = deriveInsPool(moduleProgram, a.market, a.poolCooldownSlots, a.poolWithdrawDelaySlots ?? 0n, a.poolKind ?? 0);
  distinct(fn, [["pool", pool], ["receipt", a.receipt], ["owner", a.owner], ["market", a.market]]);
  return new TransactionInstruction({ programId: moduleProgram, keys: [r(pool), w(a.receipt), r(a.owner, true), r(a.market)], data: Buffer.concat([Buffer.from([INS_MODULE_IX.RequestWithdraw]), le8(shares)]) });
}
/** op 5 CancelWithdraw: clear the receipt's queued request (and set startSlot = now). Accounts (2): receipt(W), owner(S). Data [5]. */
export function insCancelWithdraw(moduleProgram: PublicKey, a: { receipt: PublicKey; owner: PublicKey }) {
  distinct("insCancelWithdraw", [["receipt", a.receipt], ["owner", a.owner]]);
  return new TransactionInstruction({ programId: moduleProgram, keys: [w(a.receipt), r(a.owner, true)], data: Buffer.from([INS_MODULE_IX.CancelWithdraw]) });
}
/** op 3 CloseReceipt (shares must be 0, else 509). Accounts (2): receipt(W), owner(W, S). Data [3]. */
export function insCloseReceipt(moduleProgram: PublicKey, a: { receipt: PublicKey; owner: PublicKey }) {
  distinct("insCloseReceipt", [["receipt", a.receipt], ["owner", a.owner]]);
  return new TransactionInstruction({ programId: moduleProgram, keys: [w(a.receipt), w(a.owner, true)], data: Buffer.from([INS_MODULE_IX.CloseReceipt]) });
}

// ---------------------------------------------------------------- parsers
export interface InsPool { bump: number; /** 0 = insurance pool, 1 = buffer pool */ poolKind: InsPoolKind; cooldownSlots: bigint; totalShares: bigint; percolatorProgram: PublicKey; dex: PublicKey; market: PublicKey; quoteMint: PublicKey;
  /** slots between RequestWithdraw and the Withdraw it allows (0 = no queue) */ withdrawDelaySlots: bigint;
  /** Market.marketId the pool was bound to at InitPool */ marketId: bigint }
export interface ModuleInsReceipt { lastDepositBucket: number; shares: bigint; pool: PublicKey; owner: PublicKey;
  /** the exact slot of the last deposit */
  lastDepositSlot: bigint;
  /** the queued withdrawal: shares still withdrawable under the request (0 = none) and the first slot it may be used */
  pendingWithdrawShares: bigint; withdrawUnlockSlot: bigint;
  /** the slot of the queued request (0 = none) and the most its pending shares can be paid: their NAV at the request */
  withdrawRequestSlot: bigint; exitCapPayout: bigint;
  /** reward bookkeeping (read by no instruction): the slot of the last Deposit / CancelWithdraw, and the smallest share
   *  balance since the receipt was last empty */
  startSlot: bigint; minShares: bigint }
const pk = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
function expectAcc(b: Buffer, magic: number, size: number, what: string) {
  if (b.length !== size) throw new Error(`${what}: bad size (${b.length} != ${size})`);
  const m = b.readUInt32LE(0);
  if (m === MAGIC_CLOSED) throw new Error(`${what}: closed ("DEAD")`);
  if (m !== magic) throw new Error(`${what}: bad magic 0x${m.toString(16)}`);
}
export function parseInsPool(b: Buffer): InsPool {
  expectAcc(b, MAGIC_INS_POOL, INS_POOL_SIZE, "InsPool");
  const kind = b.readUInt8(InsPoolOff.poolKind);
  if (kind > 1) throw new Error(`InsPool: bad poolKind ${kind}`);
  return { bump: b.readUInt8(InsPoolOff.bump), poolKind: kind as InsPoolKind, cooldownSlots: b.readBigUInt64LE(InsPoolOff.cooldownSlots), totalShares: b.readBigUInt64LE(InsPoolOff.totalShares),
    percolatorProgram: pk(b, InsPoolOff.percolatorProg), dex: pk(b, InsPoolOff.dex), market: pk(b, InsPoolOff.market), quoteMint: pk(b, InsPoolOff.quoteMint), withdrawDelaySlots: b.readBigUInt64LE(InsPoolOff.withdrawDelaySlots), marketId: b.readBigUInt64LE(InsPoolOff.marketId) };
}
/** A receipt of the InsuranceModule (owner program = the module). */
export function parseModuleInsReceipt(b: Buffer): ModuleInsReceipt {
  expectAcc(b, MAGIC_INS_RECEIPT, MODULE_INS_RECEIPT_SIZE, "module InsReceipt");
  return { lastDepositBucket: b.readUInt32LE(InsRecOff.lastDepositBucket), shares: b.readBigUInt64LE(InsRecOff.shares), pool: pk(b, InsRecOff.pool), owner: pk(b, InsRecOff.owner), lastDepositSlot: b.readBigUInt64LE(InsRecOff.lastDepositSlot),
    pendingWithdrawShares: b.readBigUInt64LE(InsRecOff.pendingWithdrawShares), withdrawUnlockSlot: b.readBigUInt64LE(InsRecOff.withdrawUnlockSlot),
    withdrawRequestSlot: b.readBigUInt64LE(InsRecOff.withdrawRequestSlot), exitCapPayout: b.readBigUInt64LE(InsRecOff.exitCapPayout),
    startSlot: b.readBigUInt64LE(InsRecOff.startSlot), minShares: b.readBigUInt64LE(InsRecOff.minShares) };
}

// ---------------------------------------------------------------- exact share math (handleDeposit / handleWithdraw)
export interface InsMarketView { insurance: bigint; insFronted: bigint }
/** The market as a pool of `kind` sees it: `insurance` = the pool's CASH bucket (Market.insurance, or Market.buffer for
 *  a buffer pool) and `insFronted` = what is owed to it on top (a buffer pool has none). Pass the result to every
 *  function below that takes an InsMarketView. */
export const insPoolView = (kind: InsPoolKind, m: { insurance: bigint; insFronted: bigint; buffer: bigint }): InsMarketView =>
  kind === 1 ? { insurance: m.buffer, insFronted: 0n } : { insurance: m.insurance, insFronted: m.insFronted };
/** Lean `satAdd64`: I + F capped at u64::MAX (032604b; a checked add used to overflow, #238). */
export const insSatAdd = (a: bigint, b: bigint): bigint => (a > U64_MAX - b ? U64_MAX : a + b);
/** The NAV Deposit and RequestWithdraw read: I + F saturated at u64::MAX (B for a buffer pool, whose view has F = 0). */
export const insNav = (m: InsMarketView): bigint => insSatAdd(m.insurance, m.insFronted);
/** What Deposit(amount) does to the pool, or the error code it fails with (103 invalidParams: first deposit <= 1000
 *  atoms, or 0 shares; 508 poolWipedOut: shares exist but I + F == 0). Mirrors lean `depositMintShares` (032604b):
 *  exact floor(amount * totalShares / (I + F)) while I + F < 2^64; at or above 2^64 it prices on
 *  halfDen = ceil((I + F) / 2) and amount >> 1, so it never mints more than the exact pro-rata amount. */
export function insDepositMint(totalShares: bigint, m: InsMarketView, amount: bigint): { ok: true; minted: bigint; newTotalShares: bigint; nav: bigint } | { ok: false; code: number; why: string } {
  const nav = insNav(m);
  if (amount <= 0n) return { ok: false, code: 103, why: "amount must be > 0" };
  if (totalShares === 0n) {
    if (amount <= DEAD_INS_SHARES) return { ok: false, code: 103, why: `first deposit must be > ${DEAD_INS_SHARES} atoms` };
    if (nav + amount > U64_MAX) return { ok: false, code: -1, why: "ArithmeticOverflow (first deposit: NAV + amount >= 2^64)" };
    return { ok: true, minted: amount - DEAD_INS_SHARES, newTotalShares: nav + amount, nav };
  }
  if (nav === 0n) return { ok: false, code: 508, why: "pool wiped out (I + F == 0 with shares outstanding)" };
  const { insurance: i, insFronted: f } = m;
  const minted = i > U64_MAX - f
    ? ((amount >> 1n) * totalShares) / ((i >> 1n) + (f >> 1n) + ((i & 1n) | (f & 1n)))
    : (amount * totalShares) / nav;
  if (minted === 0n) return { ok: false, code: 103, why: "amount mints 0 shares" };
  if (minted > U64_MAX || totalShares + minted > U64_MAX) return { ok: false, code: -1, why: "ArithmeticOverflow (minted / total shares >= 2^64)" };
  return { ok: true, minted, newTotalShares: totalShares + minted, nav };
}
/** RequestWithdraw's exit cap: floor(requestShares * NAV / totalShares) with NAV = I + F saturated (lean navQuote,
 *  032604b); 0 when totalShares is 0. Withdraw later pays min(live cash value, floor(burn * cap / pending)). */
export const insRequestExitCap = (requestShares: bigint, totalShares: bigint, m: InsMarketView): bigint =>
  totalShares === 0n ? 0n : (requestShares * insNav(m)) / totalShares;
/** Cash paid for burning `burnShares`: floor(burnShares * I / totalShares) (0 when the market account is gone). */
export const insWithdrawPayout = (burnShares: bigint, insurance: bigint, totalShares: bigint): bigint =>
  totalShares === 0n ? 0n : (burnShares * insurance) / totalShares;
/** Value of `shares`: `cash` = what Withdraw pays NOW; `fronted` = the holder's pro-rata part of insFronted, which is
 *  paid only if losers repay it WHILE the shares are still held (burning forfeits it; a resolve writes it off);
 *  `nav` = cash + fronted, the price Deposit charges. */
export function insShareValue(shares: bigint, totalShares: bigint, m: InsMarketView): { cash: bigint; fronted: bigint; nav: bigint } {
  if (totalShares === 0n) return { cash: 0n, fronted: 0n, nav: 0n };
  const cash = (shares * m.insurance) / totalShares, nav = (shares * (m.insurance + m.insFronted)) / totalShares;
  return { cash, fronted: nav - cash, nav };
}
/** First slot at which Withdraw passes the pool's cooldown: receipt.lastDepositSlot + cooldownSlots (0 = no cooldown). */
export function insModuleWithdrawReadyAt(pool: Pick<InsPool, "cooldownSlots">, receipt: Pick<ModuleInsReceipt, "lastDepositSlot">, curSlot: bigint | number): { ready: boolean; readySlot: bigint; slotsLeft: bigint } {
  const now = BigInt(curSlot);
  if (pool.cooldownSlots === 0n) return { ready: true, readySlot: 0n, slotsLeft: 0n };
  const readySlot = receipt.lastDepositSlot + pool.cooldownSlots;
  return { ready: now >= readySlot, readySlot, slotsLeft: now >= readySlot ? 0n : readySlot - now };
}
/** Withdraw's queue check (after the cooldown), null when `burn` passes: on a pool with a delay it needs a request
 *  (511), burn <= the requested shares (512) and slot >= the unlock slot (513). A delay-0 pool has no check. */
export function insQueuedWithdrawProblem(pool: Pick<InsPool, "withdrawDelaySlots">, receipt: Pick<ModuleInsReceipt, "pendingWithdrawShares" | "withdrawUnlockSlot">, burn: bigint, curSlot: bigint | number): { code: number; why: string } | null {
  if (pool.withdrawDelaySlots === 0n) return null;
  if (receipt.pendingWithdrawShares === 0n) return { code: 511, why: "no RequestWithdraw pending" };
  if (burn > receipt.pendingWithdrawShares) return { code: 512, why: `burn ${burn} > requested ${receipt.pendingWithdrawShares}` };
  if (BigInt(curSlot) < receipt.withdrawUnlockSlot) return { code: 513, why: `slot ${curSlot} < unlock ${receipt.withdrawUnlockSlot}` };
  return null;
}
/** What Withdraw(burn) PAYS on a pool with a delay (after insQueuedWithdrawProblem passed): the live cash value capped
 *  by the request, min(floor(burn * cash / totalShares), floor(burn * exitCapPayout / pending)). `left` = what the cap
 *  cut off: it stays in the pool for the shares that remain — for the dead shares alone if the leaver was the last LP
 *  (then nobody can ever withdraw it). A delay-0 pool pays the live value. */
export function insQueuedWithdrawPayout(pool: Pick<InsPool, "withdrawDelaySlots" | "totalShares">, receipt: Pick<ModuleInsReceipt, "pendingWithdrawShares" | "exitCapPayout">, burn: bigint, cash: bigint): { payout: bigint; live: bigint; left: bigint } {
  const live = insWithdrawPayout(burn, cash, pool.totalShares);
  if (pool.withdrawDelaySlots === 0n || receipt.pendingWithdrawShares === 0n) return { payout: live, live, left: 0n };
  const cap = (burn * receipt.exitCapPayout) / receipt.pendingWithdrawShares;
  return live <= cap ? { payout: live, live, left: 0n } : { payout: cap, live, left: live - cap };
}
/** Pool consistency: receipts never exceed totalShares, and once anything was deposited at least DEAD_INS_SHARES are
 *  owned by nobody. Pass every live receipt of the pool. */
export function checkInsPoolInvariants(pool: InsPool, receipts: ModuleInsReceipt[]): { ok: boolean; problems: string[]; receiptShares: bigint; deadShares: bigint } {
  const problems: string[] = [];
  const receiptShares = receipts.reduce((a, x) => a + x.shares, 0n);
  if (receiptShares > pool.totalShares) problems.push(`Σreceipt.shares ${receiptShares} > totalShares ${pool.totalShares}`);
  else if (pool.totalShares > 0n && pool.totalShares - receiptShares < DEAD_INS_SHARES) problems.push(`dead shares ${pool.totalShares - receiptShares} < ${DEAD_INS_SHARES}`);
  return { ok: problems.length === 0, problems, receiptShares, deadShares: pool.totalShares > receiptShares ? pool.totalShares - receiptShares : 0n };
}

// ---------------------------------------------------------------- discovery
/** Live receipts (136 B "INSR") of the MODULE program, optionally of one pool / owner. */
export async function discoverModuleInsReceipts(conn: Connection, moduleProgram: PublicKey, opts: { pool?: PublicKey; owner?: PublicKey } = {}) {
  const magic = Buffer.alloc(4); magic.writeUInt32LE(MAGIC_INS_RECEIPT, 0);
  const filters: GetProgramAccountsFilter[] = [{ dataSize: MODULE_INS_RECEIPT_SIZE }, { memcmp: { offset: 0, bytes: magic.toString("base64"), encoding: "base64" } },
    ...(opts.pool ? [{ memcmp: { offset: InsRecOff.pool, bytes: opts.pool.toBase58() } }] : []),
    ...(opts.owner ? [{ memcmp: { offset: InsRecOff.owner, bytes: opts.owner.toBase58() } }] : [])];
  const res = await conn.getProgramAccounts(moduleProgram, { commitment: "confirmed", filters });
  return res.map(({ pubkey, account }) => ({ address: pubkey, lamports: account.lamports, data: parseModuleInsReceipt(Buffer.from(account.data)) }));
}
