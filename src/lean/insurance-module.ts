/**
 * InsuranceModule client (percolator-lean ba9b7d8, Percolator/InsuranceModule.lean, `insurance_module.so`): the
 * standalone, keyless insurance LP share pool of the v2 ABI. Builders, parsers, the exact share math and a discovery
 * scan. Mirrors the `ix_ins_*` builders of svm-runner/src/main.rs:1489-1577 byte for byte.
 *
 * MODEL
 *   - CreateMarket (core) freezes Market.insuranceAuth = pool, pool = PDA(["ins_pool", market], moduleProgram).
 *   - InitPool (op 0, permissionless, one-shot): binds the pool to (percolator program, dex, market, quote mint) and
 *     stores `cooldownSlots` (caller-chosen, immutable).
 *   - Deposit (op 1): mints shares at NAV = I + F (Market.insurance + Market.insFronted), then CPIs core op 8 with the
 *     owner's signature. First deposit: amount > 1000 atoms, minted = amount - 1000, totalShares = NAV + amount (the
 *     1000 dead shares and any insurance that was already there belong to nobody, forever).
 *   - Withdraw (op 2): burns shares for CASH ONLY: payout = floor(burn * I / totalShares), then the pool PDA signs core
 *     op 9. Works while insFronted > 0. The leaver gets nothing for its share of F and keeps no claim on it: a later
 *     repay of F raises I for the shares that are still there (and for the dead shares).
 *   - CloseReceipt (op 3): rent of an empty receipt back to its owner.
 *
 * THE POOL CANNOT BE CREATED ON A REAL CLUSTER AT ba9b7d8 (program finding; INS_POOL_CREATABLE_ON_CHAIN):
 *   InitPool requires `pool` to ALREADY be an account at the PDA address, owned by the module, with >= 152 B and
 *   magic 0 (InsuranceModule.lean handleInitPool). Allocating / assigning an account needs that account's signature;
 *   a PDA can only "sign" through its own program's invoke_signed, and the module's only two CPIs go to the percolator
 *   program (ops 8 / 9) — it has no System CreateAccount / Allocate / Assign CPI, and no other program derives
 *   "ins_pool". Upstream's LiteSVM suite writes the account directly (`svm.set_account`, svm-runner/src/boring_tests.rs
 *   create_market_with_ins_module -> main.rs create_prog_acc_at). Consequence: a market whose insuranceAuth is the
 *   pool PDA is DONATE-ONLY on devnet / mainnet — core op 8 accepts deposits, nothing can ever sign op 9.
 *   The builders below are therefore unit-tested only (bytes vs the Rust builders, math vs the boring_tests vectors);
 *   scripts/_lean-v2-smoke-devnet.ts records the failing InitPool on devnet.
 *
 * NOT the r4 core receipt: a module InsReceipt is 88 B with magic "INSR" like the r4 one (constants.ts InsOff) but has
 * other offsets. The owner program tells them apart; parseModuleInsReceipt / parseInsReceipt do not check the owner.
 */
import { Connection, PublicKey, TransactionInstruction, type AccountMeta, type GetProgramAccountsFilter } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, MAGIC_CLOSED } from "./constants.js";
import type { VaultAccounts } from "./instructions.js";

export const INS_POOL_SIZE = 152;
export const MODULE_INS_RECEIPT_SIZE = 88;
export const MAGIC_INS_POOL = 0x50534e49;    // "INSP"
export const MAGIC_INS_RECEIPT = 0x52534e49; // "INSR" (same as the r4 core receipt)
/** shares locked forever by the first deposit (anti-inflation); the first deposit must be LARGER than this */
export const DEAD_INS_SHARES = 1_000n;
export const INS_POOL_SEED = Buffer.from("ins_pool");
export const INS_MODULE_IX = { InitPool: 0, Deposit: 1, Withdraw: 2, CloseReceipt: 3 } as const;
/** InsuranceModule.lean InsPoolOff / InsRecOff */
export const InsPoolOff = { magic: 0, bump: 4, cooldownSlots: 8, totalShares: 16, percolatorProg: 24, dex: 56, market: 88, quoteMint: 120 } as const;
export const InsRecOff = { magic: 0, lastDepositBucket: 4, shares: 8, pool: 16, owner: 48 } as const;
/** module error codes (namespace IErr); it also returns core PErr codes (103 invalidParams, 108 insufficientFunds, ...) */
export const INS_MODULE_ERRORS: Readonly<Record<number, string>> = {
  500: "progMismatch", 501: "dexMismatch", 502: "mktMismatch", 503: "mintMismatch", 504: "poolMismatch",
  505: "cooldownActive", 506: "authMismatch", 507: "pdaMismatch", 508: "poolWipedOut", 509: "sharesNonzero",
};
/** sol_log_64 tags: init (cooldownSlots, bump), deposit (amount, minted, newTotalShares, nav),
 *  withdraw (burnShares, payout, newTotalShares, insurance), close (lamports) */
export const EVT_INS_INIT = 51, EVT_INS_DEPOSIT = 52, EVT_INS_WITHDRAW = 53, EVT_INS_CLOSE = 54;
/** false at ba9b7d8: see the header. Flip only for a module revision that allocates its own pool PDA. */
export const INS_POOL_CREATABLE_ON_CHAIN = false;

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

/** pool = PDA(["ins_pool", market], moduleProgram) — the value to pass as CreateMarket's insuranceAuth. */
export function deriveInsPool(moduleProgram: PublicKey, market: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([INS_POOL_SEED, market.toBuffer()], moduleProgram);
}

// ---------------------------------------------------------------- instruction builders
/** ~30 days of slots: insInitPool refuses a larger cooldown */
export const INS_MAX_SANE_COOLDOWN_SLOTS = 216_000n * 30n;
/** op 0 InitPool. Accounts (5): pool(W), market, dex, quoteMint, percolatorProgram. Data [0, bump, cooldownSlots u64] = 10 B.
 *  `cooldownSlots`: a withdraw needs slot >= (receipt.lastDepositBucket << 4) + cooldownSlots (0 = none). Immutable and
 *  chosen by WHOEVER calls InitPool first; the program computes the unlock slot with a checked add, so a value near
 *  2^64 makes every Withdraw of the pool fail forever — refused here above INS_MAX_SANE_COOLDOWN_SLOTS. */
export function insInitPool(moduleProgram: PublicKey, a: { market: PublicKey; dex: PublicKey; quoteMint: PublicKey; percolatorProgram: PublicKey; cooldownSlots: bigint }) {
  const fn = "insInitPool", cd = u64Arg(fn, "cooldownSlots", a.cooldownSlots);
  if (cd > INS_MAX_SANE_COOLDOWN_SLOTS) throw new RangeError(`${fn}: cooldownSlots ${cd} > ${INS_MAX_SANE_COOLDOWN_SLOTS} would lock every LP of the pool for more than 30 days`);
  const [pool, bump] = deriveInsPool(moduleProgram, a.market);
  distinct(fn, [["pool", pool], ["market", a.market], ["dex", a.dex], ["quoteMint", a.quoteMint], ["percolatorProgram", a.percolatorProgram]]);
  const d = Buffer.alloc(10);
  d.writeUInt8(INS_MODULE_IX.InitPool, 0); d.writeUInt8(bump, 1); d.writeBigUInt64LE(cd, 2);
  return new TransactionInstruction({ programId: moduleProgram, keys: [w(pool), r(a.market), r(a.dex), r(a.quoteMint), r(a.percolatorProgram)], data: d });
}
interface InsMoveArgs { market: PublicKey; receipt: PublicKey; owner: PublicKey; percolatorProgram: PublicKey }
function moveKeys(moduleProgram: PublicKey, v: VaultAccounts, a: InsMoveArgs, token: PublicKey, fn: string): AccountMeta[] {
  const [pool] = deriveInsPool(moduleProgram, a.market);
  distinct(fn, [["pool", pool], ["receipt", a.receipt], ["owner", a.owner], ["dex", v.dex], ["market", a.market], ["token", token], ["mint", v.mint], ["vault", v.vault],
    ["tokenProgram", v.tokenProgram ?? TOKEN_PROGRAM_ID], ["percolatorProgram", a.percolatorProgram]]);
  return [w(pool), w(a.receipt), r(a.owner, true), w(v.dex), w(a.market), w(token), r(v.mint), w(v.vault), r(v.tokenProgram ?? TOKEN_PROGRAM_ID), r(a.percolatorProgram)];
}
/** op 1 Deposit. `receipt`: a fresh 88 B account owned by the module (zeroed) or the owner's existing receipt of this
 *  pool. Accounts (10): pool(W), receipt(W), owner(S), dex(W), market(W), sourceToken(W), mint, vault(W), tokenProgram,
 *  percolatorProgram. Data [1, amount u64] = 9 B. */
export function insDeposit(moduleProgram: PublicKey, v: VaultAccounts, a: InsMoveArgs & { sourceToken: PublicKey; amount: bigint }) {
  const fn = "insDeposit", amount = u64Arg(fn, "amount", a.amount);
  if (amount === 0n) throw new RangeError(`${fn}: amount must be > 0`);
  const d = Buffer.alloc(9);
  d.writeUInt8(INS_MODULE_IX.Deposit, 0); d.writeBigUInt64LE(amount, 1);
  return new TransactionInstruction({ programId: moduleProgram, keys: moveKeys(moduleProgram, v, a, a.sourceToken, fn), data: d });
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
export interface ModuleInsReceipt { lastDepositBucket: number; shares: bigint; pool: PublicKey; owner: PublicKey }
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
/** A receipt of the InsuranceModule (owner program = the module). Do NOT feed it an r4 core receipt. */
export function parseModuleInsReceipt(b: Buffer): ModuleInsReceipt {
  expectAcc(b, MAGIC_INS_RECEIPT, MODULE_INS_RECEIPT_SIZE, "module InsReceipt");
  return { lastDepositBucket: b.readUInt32LE(InsRecOff.lastDepositBucket), shares: b.readBigUInt64LE(InsRecOff.shares), pool: pk(b, InsRecOff.pool), owner: pk(b, InsRecOff.owner) };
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
/** First slot at which Withdraw passes the pool's cooldown: (lastDepositBucket << 4) + cooldownSlots (0 = no cooldown).
 *  `bricked`: the sum overflows u64 — the program's checked add fails and NO withdraw of this receipt can ever pass. */
export function insModuleWithdrawReadyAt(pool: Pick<InsPool, "cooldownSlots">, receipt: Pick<ModuleInsReceipt, "lastDepositBucket">, curSlot: bigint | number): { ready: boolean; readySlot: bigint; slotsLeft: bigint; bricked: boolean } {
  const now = BigInt(curSlot);
  if (pool.cooldownSlots === 0n) return { ready: true, readySlot: 0n, slotsLeft: 0n, bricked: false };
  const readySlot = (BigInt(receipt.lastDepositBucket) << 4n) + pool.cooldownSlots;
  if (readySlot > U64_MAX) return { ready: false, readySlot, slotsLeft: readySlot - now, bricked: true };
  return { ready: now >= readySlot, readySlot, slotsLeft: now >= readySlot ? 0n : readySlot - now, bricked: false };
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
