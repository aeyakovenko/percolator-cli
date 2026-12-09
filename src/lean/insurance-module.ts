/**
 * InsuranceModule client (`insurance_module.so`): the standalone, keyless insurance LP share pool. Builders, parsers,
 * the exact share math and a discovery scan.
 *
 * MODEL
 *   - CreateMarket (core) freezes Market.insuranceAuth = pool, pool = PDA(["ins_pool", market, cooldownSlots u64 LE
 *     (, withdrawDelaySlots u64 LE when > 0)], moduleProgram): the cooldown and the withdraw delay are part of the
 *     address, so nobody can create the market's pool with other ones.
 *   - InitPool (op 0, permissionless, one-shot): CREATES the pool PDA (tops it up to `rentLamports` from the payer,
 *     Allocate(160) + Assign(module) signed with the seeds), binds it to (percolator program, dex, market, quote mint)
 *     and stores `cooldownSlots` and `withdrawDelaySlots` (each <= 7 days). A second InitPool fails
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
 *     sets receipt.pendingWithdrawShares = shares (<= the receipt's shares, 108; 514 while a request is pending) and
 *     withdrawUnlockSlot = slot + delay; nothing is burned and the shares keep earning / bearing losses. Withdraw
 *     then needs a request (511), burn <= pending (512) and slot >= unlock (513), and reduces pending by the burn.
 *     CancelWithdraw (op 5) clears the request. A MATURED REQUEST NEVER EXPIRES and a later Deposit does not touch
 *     it: an LP that queues all its shares right after depositing has an instant exit from one delay later on, for
 *     as long as it likes — the delay only binds LPs who did not queue in advance (insQueuedWithdrawProblem).
 *   - CloseReceipt (op 3): rent of an empty receipt back to its owner.
 *   - Sizes are checked and never migrated: pool >= 160 B, receipt == 104 B (InvalidAccountData otherwise). The
 *     152 B pools / 88 B receipts of the builds before percolator-lean 1bcb95f are refused by this module.
 */
import { Connection, PublicKey, SystemProgram, TransactionInstruction, type AccountMeta, type GetProgramAccountsFilter } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, MAGIC_CLOSED } from "./constants.js";
import type { VaultAccounts } from "./instructions.js";

export const INS_POOL_SIZE = 160;
export const MODULE_INS_RECEIPT_SIZE = 104;
export const MAGIC_INS_POOL = 0x50534e49;    // "INSP"
export const MAGIC_INS_RECEIPT = 0x52534e49; // "INSR"
/** shares locked forever by the first deposit (anti-inflation); the first deposit must be LARGER than this */
export const DEAD_INS_SHARES = 1_000n;
export const INS_POOL_SEED = Buffer.from("ins_pool");
export const INS_MODULE_IX = { InitPool: 0, Deposit: 1, Withdraw: 2, CloseReceipt: 3, RequestWithdraw: 4, CancelWithdraw: 5 } as const;
export const InsPoolOff = { magic: 0, bump: 4, cooldownSlots: 8, totalShares: 16, percolatorProg: 24, dex: 56, market: 88, quoteMint: 120, withdrawDelaySlots: 152 } as const;
/** lastDepositSlot @80: the exact slot of the last deposit — what the withdraw cooldown counts from; @88 / @96: the
 *  queued withdrawal (RequestWithdraw). */
export const InsRecOff = { magic: 0, lastDepositBucket: 4, shares: 8, pool: 16, owner: 48, lastDepositSlot: 80, pendingWithdrawShares: 88, withdrawUnlockSlot: 96 } as const;
/** module error codes (namespace IErr); it also returns core PErr codes (103 invalidParams, 108 insufficientFunds, ...) */
export const INS_MODULE_ERRORS: Readonly<Record<number, string>> = {
  500: "progMismatch", 501: "dexMismatch", 502: "mktMismatch", 503: "mintMismatch", 504: "poolMismatch",
  505: "cooldownActive", 506: "authMismatch", 507: "pdaMismatch", 508: "poolWipedOut", 509: "sharesNonzero",
  510: "minSharesNotMet", 511: "withdrawNotRequested", 512: "withdrawExceedsRequest", 513: "withdrawTimerActive", 514: "withdrawAlreadyPending",
};
/** sol_log_64 tags: init (cooldownSlots, bump), deposit (amount, minted, newTotalShares, nav),
 *  withdraw (burnShares, payout, newTotalShares, insurance), close (lamports), request / cancel withdraw */
export const EVT_INS_INIT = 51, EVT_INS_DEPOSIT = 52, EVT_INS_WITHDRAW = 53, EVT_INS_CLOSE = 54, EVT_INS_REQ_WITHDRAW = 55, EVT_INS_CANCEL_WITHDRAW = 56;
/** MAX_COOLDOWN_SLOTS (~7 days at 400 ms): InitPool fails 103 above it */
export const INS_MAX_COOLDOWN_SLOTS = 1_512_000n;
/** the same bound on InitPool's withdrawDelaySlots */
export const INS_MAX_WITHDRAW_DELAY_SLOTS = INS_MAX_COOLDOWN_SLOTS;
/** InitPool fails 103 when its `rentLamports` argument is below this (the SPL token account rent; the true rent-exempt
 *  minimum of the 160 B pool is 2,004,480 lamports) */
export const INS_POOL_MIN_RENT_LAMPORTS = 2_039_280n;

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
/** The pool PDA — the value to pass as CreateMarket's insuranceAuth: ["ins_pool", market, cooldownSlots u64 LE] and,
 *  ONLY when withdrawDelaySlots > 0, a further seed withdrawDelaySlots u64 LE. Both are the values the pool will be /
 *  was created with (InsPool.cooldownSlots / .withdrawDelaySlots); other values are another address. */
export function deriveInsPool(moduleProgram: PublicKey, market: PublicKey, cooldownSlots: bigint, withdrawDelaySlots = 0n): [PublicKey, number] {
  const seeds = [INS_POOL_SEED, market.toBuffer(), le8(u64Arg("deriveInsPool", "cooldownSlots", cooldownSlots))];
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
 *  delay is > 0 (absent = 0).
 *  `cooldownSlots`: a withdraw needs slot >= receipt.lastDepositSlot + cooldownSlots (0 = none). Immutable; it is part
 *  of the pool's address, so it must be the value the market's insuranceAuth was derived with (506 otherwise); the
 *  program rejects > INS_MAX_COOLDOWN_SLOTS (103).
 *  `withdrawDelaySlots`: slots between RequestWithdraw and the first Withdraw it allows (0 = no queue). Immutable and
 *  part of the address like the cooldown.
 *  `rentLamports`: the pool PDA is topped up to this balance from `payer` (default / minimum INS_POOL_MIN_RENT_LAMPORTS). */
export function insInitPool(moduleProgram: PublicKey, a: { payer: PublicKey; market: PublicKey; dex: PublicKey; quoteMint: PublicKey; percolatorProgram: PublicKey; cooldownSlots: bigint; withdrawDelaySlots?: bigint; rentLamports?: bigint }) {
  const fn = "insInitPool", cd = u64Arg(fn, "cooldownSlots", a.cooldownSlots), delay = u64Arg(fn, "withdrawDelaySlots", a.withdrawDelaySlots ?? 0n), rentLamports = u64Arg(fn, "rentLamports", a.rentLamports ?? INS_POOL_MIN_RENT_LAMPORTS);
  if (cd > INS_MAX_COOLDOWN_SLOTS) throw new RangeError(`${fn}: cooldownSlots ${cd} > MAX_COOLDOWN_SLOTS ${INS_MAX_COOLDOWN_SLOTS} (the program rejects it, 103)`);
  if (delay > INS_MAX_WITHDRAW_DELAY_SLOTS) throw new RangeError(`${fn}: withdrawDelaySlots ${delay} > ${INS_MAX_WITHDRAW_DELAY_SLOTS} (the program rejects it, 103)`);
  if (rentLamports < INS_POOL_MIN_RENT_LAMPORTS) throw new RangeError(`${fn}: rentLamports ${rentLamports} < ${INS_POOL_MIN_RENT_LAMPORTS} (the program rejects it, 103)`);
  const [pool, bump] = deriveInsPool(moduleProgram, a.market, cd, delay);
  distinct(fn, [["pool", pool], ["payer", a.payer], ["market", a.market], ["dex", a.dex], ["quoteMint", a.quoteMint], ["percolatorProgram", a.percolatorProgram], ["systemProgram", SystemProgram.programId]]);
  const d = Buffer.alloc(delay > 0n ? 26 : 18);
  d.writeUInt8(INS_MODULE_IX.InitPool, 0); d.writeUInt8(bump, 1); d.writeBigUInt64LE(cd, 2); d.writeBigUInt64LE(rentLamports, 10);
  if (delay > 0n) d.writeBigUInt64LE(delay, 18);
  return new TransactionInstruction({ programId: moduleProgram,
    keys: [w(pool), w(a.payer, true), r(a.market), r(a.dex), r(a.quoteMint), r(a.percolatorProgram), r(SystemProgram.programId)], data: d });
}
interface InsMoveArgs { market: PublicKey; receipt: PublicKey; owner: PublicKey; percolatorProgram: PublicKey;
  /** the cooldown of the market's pool (InsPool.cooldownSlots): it is part of the pool's address */
  poolCooldownSlots: bigint;
  /** the withdraw delay of the market's pool (InsPool.withdrawDelaySlots; default 0): part of the address when > 0 */
  poolWithdrawDelaySlots?: bigint }
function moveKeys(moduleProgram: PublicKey, v: VaultAccounts, a: InsMoveArgs, token: PublicKey, fn: string, receiptSigner = false): AccountMeta[] {
  const [pool] = deriveInsPool(moduleProgram, a.market, a.poolCooldownSlots, a.poolWithdrawDelaySlots ?? 0n);
  distinct(fn, [["pool", pool], ["receipt", a.receipt], ["owner", a.owner], ["dex", v.dex], ["market", a.market], ["token", token], ["mint", v.mint], ["vault", v.vault],
    ["tokenProgram", v.tokenProgram ?? TOKEN_PROGRAM_ID], ["percolatorProgram", a.percolatorProgram]]);
  return [w(pool), w(a.receipt, receiptSigner), r(a.owner, true), w(v.dex), w(a.market), w(token), r(v.mint), w(v.vault), r(v.tokenProgram ?? TOKEN_PROGRAM_ID), r(a.percolatorProgram)];
}
/** op 1 Deposit. `receipt`: a fresh 104 B account owned by the module (zeroed) or the owner's existing receipt of this
 *  pool. Accounts (10): pool(W), receipt(W), owner(S), dex(W), market(W), sourceToken(W), mint, vault(W), tokenProgram,
 *  percolatorProgram. Data [1, amount u64] = 9 B, or with `minShares` [1, amount u64, minShares u64] = 17 B (fewer
 *  shares minted -> 510 before any write; insDepositMint predicts the mint).
 *  `receiptSigner`: mark the receipt as a signer — REQUIRED for a FRESH receipt (magic == 0; MissingRequiredSignature
 *  otherwise), not needed for a receipt that already holds this owner's shares. The receipt keypair must then sign
 *  the transaction (it signs the one that creates the receipt account anyway). */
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
 *  pool with a withdraw delay it needs a matured RequestWithdraw covering the burn (insQueuedWithdrawProblem). */
export function insWithdraw(moduleProgram: PublicKey, v: VaultAccounts, a: InsMoveArgs & { destToken: PublicKey; burnShares: bigint }) {
  const fn = "insWithdraw", burn = u64Arg(fn, "burnShares", a.burnShares);
  if (burn === 0n) throw new RangeError(`${fn}: burnShares must be > 0`);
  const d = Buffer.alloc(9);
  d.writeUInt8(INS_MODULE_IX.Withdraw, 0); d.writeBigUInt64LE(burn, 1);
  return new TransactionInstruction({ programId: moduleProgram, keys: moveKeys(moduleProgram, v, a, a.destToken, fn), data: d });
}
/** op 4 RequestWithdraw: queue `shares` of the receipt (pending = shares, unlock = slot + the pool's delay; nothing is
 *  burned). Accounts (3): pool, receipt(W), owner(S). Data [4, shares u64] = 9 B. 108 above the receipt's shares, 514
 *  while a request is pending. */
export function insRequestWithdraw(moduleProgram: PublicKey, a: Pick<InsMoveArgs, "market" | "receipt" | "owner" | "poolCooldownSlots" | "poolWithdrawDelaySlots"> & { shares: bigint }) {
  const fn = "insRequestWithdraw", shares = u64Arg(fn, "shares", a.shares);
  if (shares === 0n) throw new RangeError(`${fn}: shares must be > 0`);
  const [pool] = deriveInsPool(moduleProgram, a.market, a.poolCooldownSlots, a.poolWithdrawDelaySlots ?? 0n);
  distinct(fn, [["pool", pool], ["receipt", a.receipt], ["owner", a.owner]]);
  return new TransactionInstruction({ programId: moduleProgram, keys: [r(pool), w(a.receipt), r(a.owner, true)], data: Buffer.concat([Buffer.from([INS_MODULE_IX.RequestWithdraw]), le8(shares)]) });
}
/** op 5 CancelWithdraw: clear the receipt's queued request. Accounts (2): receipt(W), owner(S). Data [5]. */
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
export interface InsPool { bump: number; cooldownSlots: bigint; totalShares: bigint; percolatorProgram: PublicKey; dex: PublicKey; market: PublicKey; quoteMint: PublicKey;
  /** slots between RequestWithdraw and the Withdraw it allows (0 = no queue) */ withdrawDelaySlots: bigint }
export interface ModuleInsReceipt { lastDepositBucket: number; shares: bigint; pool: PublicKey; owner: PublicKey;
  /** the exact slot of the last deposit */
  lastDepositSlot: bigint;
  /** the queued withdrawal: shares still withdrawable under the request (0 = none) and the first slot it may be used */
  pendingWithdrawShares: bigint; withdrawUnlockSlot: bigint }
const pk = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
function expectAcc(b: Buffer, magic: number, size: number, what: string) {
  if (b.length !== size) throw new Error(`${what}: bad size (${b.length} != ${size})`);
  const m = b.readUInt32LE(0);
  if (m === MAGIC_CLOSED) throw new Error(`${what}: closed ("DEAD")`);
  if (m !== magic) throw new Error(`${what}: bad magic 0x${m.toString(16)}`);
}
export function parseInsPool(b: Buffer): InsPool {
  expectAcc(b, MAGIC_INS_POOL, INS_POOL_SIZE, "InsPool");
  return { bump: b.readUInt8(InsPoolOff.bump), cooldownSlots: b.readBigUInt64LE(InsPoolOff.cooldownSlots), totalShares: b.readBigUInt64LE(InsPoolOff.totalShares),
    percolatorProgram: pk(b, InsPoolOff.percolatorProg), dex: pk(b, InsPoolOff.dex), market: pk(b, InsPoolOff.market), quoteMint: pk(b, InsPoolOff.quoteMint), withdrawDelaySlots: b.readBigUInt64LE(InsPoolOff.withdrawDelaySlots) };
}
/** A receipt of the InsuranceModule (owner program = the module). */
export function parseModuleInsReceipt(b: Buffer): ModuleInsReceipt {
  expectAcc(b, MAGIC_INS_RECEIPT, MODULE_INS_RECEIPT_SIZE, "module InsReceipt");
  return { lastDepositBucket: b.readUInt32LE(InsRecOff.lastDepositBucket), shares: b.readBigUInt64LE(InsRecOff.shares), pool: pk(b, InsRecOff.pool), owner: pk(b, InsRecOff.owner), lastDepositSlot: b.readBigUInt64LE(InsRecOff.lastDepositSlot),
    pendingWithdrawShares: b.readBigUInt64LE(InsRecOff.pendingWithdrawShares), withdrawUnlockSlot: b.readBigUInt64LE(InsRecOff.withdrawUnlockSlot) };
}

// ---------------------------------------------------------------- exact share math (handleDeposit / handleWithdraw)
export interface InsMarketView { insurance: bigint; insFronted: bigint }
/** What Deposit(amount) does to the pool, or the error code it fails with (103 invalidParams: first deposit <= 1000
 *  atoms, or 0 shares; 508 poolWipedOut: shares exist but I + F == 0). */
export function insDepositMint(totalShares: bigint, m: InsMarketView, amount: bigint): { ok: true; minted: bigint; newTotalShares: bigint; nav: bigint } | { ok: false; code: number; why: string } {
  const nav = m.insurance + m.insFronted;
  if (amount <= 0n) return { ok: false, code: 103, why: "amount must be > 0" };
  if (totalShares === 0n) {
    if (amount <= DEAD_INS_SHARES) return { ok: false, code: 103, why: `first deposit must be > ${DEAD_INS_SHARES} atoms` };
    return { ok: true, minted: amount - DEAD_INS_SHARES, newTotalShares: nav + amount, nav };
  }
  if (nav === 0n) return { ok: false, code: 508, why: "pool wiped out (I + F == 0 with shares outstanding)" };
  const minted = (amount * totalShares) / nav;
  if (minted === 0n) return { ok: false, code: 103, why: "amount mints 0 shares" };
  return { ok: true, minted, newTotalShares: totalShares + minted, nav };
}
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
/** Live receipts (104 B "INSR") of the MODULE program, optionally of one pool / owner. */
export async function discoverModuleInsReceipts(conn: Connection, moduleProgram: PublicKey, opts: { pool?: PublicKey; owner?: PublicKey } = {}) {
  const magic = Buffer.alloc(4); magic.writeUInt32LE(MAGIC_INS_RECEIPT, 0);
  const filters: GetProgramAccountsFilter[] = [{ dataSize: MODULE_INS_RECEIPT_SIZE }, { memcmp: { offset: 0, bytes: magic.toString("base64"), encoding: "base64" } },
    ...(opts.pool ? [{ memcmp: { offset: InsRecOff.pool, bytes: opts.pool.toBase58() } }] : []),
    ...(opts.owner ? [{ memcmp: { offset: InsRecOff.owner, bytes: opts.owner.toBase58() } }] : [])];
  const res = await conn.getProgramAccounts(moduleProgram, { commitment: "confirmed", filters });
  return res.map(({ pubkey, account }) => ({ address: pubkey, lamports: account.lamports, data: parseModuleInsReceipt(Buffer.from(account.data)) }));
}
