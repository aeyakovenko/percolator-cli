/**
 * InsuranceModule client (`insurance_module.so`): the standalone, keyless insurance LP share pool. Builders, parsers,
 * the exact share math and a discovery scan.
 *
 * MODEL
 *   - CreateMarket (core) freezes Market.insuranceAuth = pool, pool = PDA(["ins_pool", market, cooldownSlots u64 LE],
 *     moduleProgram): the cooldown is part of the address, so nobody can create the market's pool with another one.
 *   - InitPool (op 0, permissionless, one-shot): CREATES the pool PDA (tops it up to `rentLamports` from the payer,
 *     Allocate(152) + Assign(module) signed with the seeds), binds it to (percolator program, dex, market, quote mint)
 *     and stores `cooldownSlots` (<= 7 days). A second InitPool fails AccountAlreadyInitialized. Create the market
 *     and its pool in ONE transaction (the deploy runbook does).
 *   - Deposit (op 1): needs an ACTIVE market under its front cap (insLateDepositProblem); mints shares at NAV = I + F
 *     (Market.insurance + Market.insFronted), then CPIs core op 8 with the owner's signature. First deposit: amount >
 *     1000 atoms, minted = amount - 1000, totalShares = NAV + amount (the 1000 dead shares and any insurance that was
 *     already there belong to nobody, forever). A FRESH receipt (magic 0) must sign.
 *   - Withdraw (op 2): after the pool's cooldown (counted from the receipt's exact last deposit slot) burns shares for
 *     CASH ONLY: payout = floor(burn * I / totalShares), then the pool PDA signs core op 9. Works while insFronted >
 *     0. The leaver gets nothing for its share of F and keeps no claim on it: a later repay of F raises I for the
 *     shares that are still there (and for the dead shares).
 *   - CloseReceipt (op 3): rent of an empty receipt back to its owner.
 */
import { Connection, PublicKey, SystemProgram, TransactionInstruction, type AccountMeta, type GetProgramAccountsFilter } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, MAGIC_CLOSED } from "./constants.js";
import type { VaultAccounts } from "./instructions.js";

export const INS_POOL_SIZE = 152;
export const MODULE_INS_RECEIPT_SIZE = 88;
export const MAGIC_INS_POOL = 0x50534e49;    // "INSP"
export const MAGIC_INS_RECEIPT = 0x52534e49; // "INSR"
/** shares locked forever by the first deposit (anti-inflation); the first deposit must be LARGER than this */
export const DEAD_INS_SHARES = 1_000n;
export const INS_POOL_SEED = Buffer.from("ins_pool");
export const INS_MODULE_IX = { InitPool: 0, Deposit: 1, Withdraw: 2, CloseReceipt: 3 } as const;
export const InsPoolOff = { magic: 0, bump: 4, cooldownSlots: 8, totalShares: 16, percolatorProg: 24, dex: 56, market: 88, quoteMint: 120 } as const;
/** lastDepositSlot @80: the exact slot of the last deposit — what the withdraw cooldown counts from. */
export const InsRecOff = { magic: 0, lastDepositBucket: 4, shares: 8, pool: 16, owner: 48, lastDepositSlot: 80 } as const;
/** module error codes (namespace IErr); it also returns core PErr codes (103 invalidParams, 108 insufficientFunds, ...) */
export const INS_MODULE_ERRORS: Readonly<Record<number, string>> = {
  500: "progMismatch", 501: "dexMismatch", 502: "mktMismatch", 503: "mintMismatch", 504: "poolMismatch",
  505: "cooldownActive", 506: "authMismatch", 507: "pdaMismatch", 508: "poolWipedOut", 509: "sharesNonzero",
};
/** sol_log_64 tags: init (cooldownSlots, bump), deposit (amount, minted, newTotalShares, nav),
 *  withdraw (burnShares, payout, newTotalShares, insurance), close (lamports) */
export const EVT_INS_INIT = 51, EVT_INS_DEPOSIT = 52, EVT_INS_WITHDRAW = 53, EVT_INS_CLOSE = 54;
/** MAX_COOLDOWN_SLOTS (~7 days at 400 ms): InitPool fails 103 above it */
export const INS_MAX_COOLDOWN_SLOTS = 1_512_000n;
/** InitPool fails 103 when its `rentLamports` argument is below this (the SPL token account rent; the true rent-exempt
 *  minimum of the 152 B pool is 1,948,800 lamports) */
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

/** The pool PDA — the value to pass as CreateMarket's insuranceAuth: ["ins_pool", market, cooldownSlots u64 LE].
 *  `cooldownSlots` = the cooldown the pool will be / was created with (InsPool.cooldownSlots); another cooldown is
 *  another address. */
export function deriveInsPool(moduleProgram: PublicKey, market: PublicKey, cooldownSlots: bigint): [PublicKey, number] {
  const cd = Buffer.alloc(8); cd.writeBigUInt64LE(u64Arg("deriveInsPool", "cooldownSlots", cooldownSlots), 0);
  return PublicKey.findProgramAddressSync([INS_POOL_SEED, market.toBuffer(), cd], moduleProgram);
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
 *  System program. Data [0, bump, cooldownSlots u64, rentLamports u64] = 18 B.
 *  `cooldownSlots`: a withdraw needs slot >= receipt.lastDepositSlot + cooldownSlots (0 = none). Immutable; it is part
 *  of the pool's address, so it must be the value the market's insuranceAuth was derived with (506 otherwise); the
 *  program rejects > INS_MAX_COOLDOWN_SLOTS (103).
 *  `rentLamports`: the pool PDA is topped up to this balance from `payer` (default / minimum INS_POOL_MIN_RENT_LAMPORTS). */
export function insInitPool(moduleProgram: PublicKey, a: { payer: PublicKey; market: PublicKey; dex: PublicKey; quoteMint: PublicKey; percolatorProgram: PublicKey; cooldownSlots: bigint; rentLamports?: bigint }) {
  const fn = "insInitPool", cd = u64Arg(fn, "cooldownSlots", a.cooldownSlots), rentLamports = u64Arg(fn, "rentLamports", a.rentLamports ?? INS_POOL_MIN_RENT_LAMPORTS);
  if (cd > INS_MAX_COOLDOWN_SLOTS) throw new RangeError(`${fn}: cooldownSlots ${cd} > MAX_COOLDOWN_SLOTS ${INS_MAX_COOLDOWN_SLOTS} (the program rejects it, 103)`);
  if (rentLamports < INS_POOL_MIN_RENT_LAMPORTS) throw new RangeError(`${fn}: rentLamports ${rentLamports} < ${INS_POOL_MIN_RENT_LAMPORTS} (the program rejects it, 103)`);
  const [pool, bump] = deriveInsPool(moduleProgram, a.market, cd);
  distinct(fn, [["pool", pool], ["payer", a.payer], ["market", a.market], ["dex", a.dex], ["quoteMint", a.quoteMint], ["percolatorProgram", a.percolatorProgram], ["systemProgram", SystemProgram.programId]]);
  const d = Buffer.alloc(18);
  d.writeUInt8(INS_MODULE_IX.InitPool, 0); d.writeUInt8(bump, 1); d.writeBigUInt64LE(cd, 2); d.writeBigUInt64LE(rentLamports, 10);
  return new TransactionInstruction({ programId: moduleProgram,
    keys: [w(pool), w(a.payer, true), r(a.market), r(a.dex), r(a.quoteMint), r(a.percolatorProgram), r(SystemProgram.programId)], data: d });
}
interface InsMoveArgs { market: PublicKey; receipt: PublicKey; owner: PublicKey; percolatorProgram: PublicKey;
  /** the cooldown of the market's pool (InsPool.cooldownSlots): it is part of the pool's address */
  poolCooldownSlots: bigint }
function moveKeys(moduleProgram: PublicKey, v: VaultAccounts, a: InsMoveArgs, token: PublicKey, fn: string, receiptSigner = false): AccountMeta[] {
  const [pool] = deriveInsPool(moduleProgram, a.market, a.poolCooldownSlots);
  distinct(fn, [["pool", pool], ["receipt", a.receipt], ["owner", a.owner], ["dex", v.dex], ["market", a.market], ["token", token], ["mint", v.mint], ["vault", v.vault],
    ["tokenProgram", v.tokenProgram ?? TOKEN_PROGRAM_ID], ["percolatorProgram", a.percolatorProgram]]);
  return [w(pool), w(a.receipt, receiptSigner), r(a.owner, true), w(v.dex), w(a.market), w(token), r(v.mint), w(v.vault), r(v.tokenProgram ?? TOKEN_PROGRAM_ID), r(a.percolatorProgram)];
}
/** op 1 Deposit. `receipt`: a fresh 88 B account owned by the module (zeroed) or the owner's existing receipt of this
 *  pool. Accounts (10): pool(W), receipt(W), owner(S), dex(W), market(W), sourceToken(W), mint, vault(W), tokenProgram,
 *  percolatorProgram. Data [1, amount u64] = 9 B.
 *  `receiptSigner`: mark the receipt as a signer — REQUIRED for a FRESH receipt (magic == 0; MissingRequiredSignature
 *  otherwise), not needed for a receipt that already holds this owner's shares. The receipt keypair must then sign
 *  the transaction (it signs the one that creates the receipt account anyway). */
export function insDeposit(moduleProgram: PublicKey, v: VaultAccounts, a: InsMoveArgs & { sourceToken: PublicKey; amount: bigint; receiptSigner?: boolean }) {
  const fn = "insDeposit", amount = u64Arg(fn, "amount", a.amount);
  if (amount === 0n) throw new RangeError(`${fn}: amount must be > 0`);
  const d = Buffer.alloc(9);
  d.writeUInt8(INS_MODULE_IX.Deposit, 0); d.writeBigUInt64LE(amount, 1);
  return new TransactionInstruction({ programId: moduleProgram, keys: moveKeys(moduleProgram, v, a, a.sourceToken, fn, a.receiptSigner === true), data: d });
}
/** op 2 Withdraw: burn `burnShares` of the owner's receipt for floor(burnShares * I / totalShares) of CASH (see
 *  insWithdrawPayout). Same 10 accounts with destToken in place of sourceToken. Data [2, burnShares u64] = 9 B. */
export function insWithdraw(moduleProgram: PublicKey, v: VaultAccounts, a: InsMoveArgs & { destToken: PublicKey; burnShares: bigint }) {
  const fn = "insWithdraw", burn = u64Arg(fn, "burnShares", a.burnShares);
  if (burn === 0n) throw new RangeError(`${fn}: burnShares must be > 0`);
  const d = Buffer.alloc(9);
  d.writeUInt8(INS_MODULE_IX.Withdraw, 0); d.writeBigUInt64LE(burn, 1);
  return new TransactionInstruction({ programId: moduleProgram, keys: moveKeys(moduleProgram, v, a, a.destToken, fn), data: d });
}
/** op 3 CloseReceipt (shares must be 0, else 509). Accounts (2): receipt(W), owner(W, S). Data [3]. */
export function insCloseReceipt(moduleProgram: PublicKey, a: { receipt: PublicKey; owner: PublicKey }) {
  distinct("insCloseReceipt", [["receipt", a.receipt], ["owner", a.owner]]);
  return new TransactionInstruction({ programId: moduleProgram, keys: [w(a.receipt), w(a.owner, true)], data: Buffer.from([INS_MODULE_IX.CloseReceipt]) });
}

// ---------------------------------------------------------------- parsers
export interface InsPool { bump: number; cooldownSlots: bigint; totalShares: bigint; percolatorProgram: PublicKey; dex: PublicKey; market: PublicKey; quoteMint: PublicKey }
export interface ModuleInsReceipt { lastDepositBucket: number; shares: bigint; pool: PublicKey; owner: PublicKey;
  /** the exact slot of the last deposit (0 on a receipt last written before the module stored it: no cooldown left) */
  lastDepositSlot: bigint }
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
    percolatorProgram: pk(b, InsPoolOff.percolatorProg), dex: pk(b, InsPoolOff.dex), market: pk(b, InsPoolOff.market), quoteMint: pk(b, InsPoolOff.quoteMint) };
}
/** A receipt of the InsuranceModule (owner program = the module). */
export function parseModuleInsReceipt(b: Buffer): ModuleInsReceipt {
  expectAcc(b, MAGIC_INS_RECEIPT, MODULE_INS_RECEIPT_SIZE, "module InsReceipt");
  return { lastDepositBucket: b.readUInt32LE(InsRecOff.lastDepositBucket), shares: b.readBigUInt64LE(InsRecOff.shares), pool: pk(b, InsRecOff.pool), owner: pk(b, InsRecOff.owner), lastDepositSlot: b.readBigUInt64LE(InsRecOff.lastDepositSlot) };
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
/** Live receipts (88 B "INSR") of the MODULE program, optionally of one pool / owner. */
export async function discoverModuleInsReceipts(conn: Connection, moduleProgram: PublicKey, opts: { pool?: PublicKey; owner?: PublicKey } = {}) {
  const magic = Buffer.alloc(4); magic.writeUInt32LE(MAGIC_INS_RECEIPT, 0);
  const filters: GetProgramAccountsFilter[] = [{ dataSize: MODULE_INS_RECEIPT_SIZE }, { memcmp: { offset: 0, bytes: magic.toString("base64"), encoding: "base64" } },
    ...(opts.pool ? [{ memcmp: { offset: InsRecOff.pool, bytes: opts.pool.toBase58() } }] : []),
    ...(opts.owner ? [{ memcmp: { offset: InsRecOff.owner, bytes: opts.owner.toBase58() } }] : [])];
  const res = await conn.getProgramAccounts(moduleProgram, { commitment: "confirmed", filters });
  return res.map(({ pubkey, account }) => ({ address: pubkey, lamports: account.lamports, data: parseModuleInsReceipt(Buffer.from(account.data)) }));
}
