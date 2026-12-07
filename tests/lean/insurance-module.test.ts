/** InsuranceModule client (percolator-lean 1ec11db): builders byte-for-byte against svm-runner/src/main.rs `ix_ins_*`
 *  (:1492-1581) and the core op 8 / op 9 builders; share math against the vectors asserted by
 *  svm-runner/src/boring_tests.rs (t13 share pool, dust / donation hardening) and the cash-only exit while fronted.
 *  Since 1ec11db the module is also exercised on devnet (InitPool creates its pool PDA): lean-devnet/1ec11db/ and the
 *  real pool / receipt bytes in fixtures/v2-devnet.json (abi-v2.test.ts). */
import test from "node:test";
import assert from "node:assert/strict";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID, IX, LEAN_ABI, MAGIC_CLOSED, createMarketV2, depositInsuranceV2, withdrawInsuranceV2, depositInsurance, parseInsReceipt,
  deriveInsPool, insInitPool, insDeposit, insWithdraw, insCloseReceipt, parseInsPool, parseModuleInsReceipt, insDepositMint, insWithdrawPayout, insShareValue,
  insModuleWithdrawReadyAt, checkInsPoolInvariants, INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, MAGIC_INS_POOL, MAGIC_INS_RECEIPT, DEAD_INS_SHARES, INS_MODULE_ERRORS,
  INS_POOL_CREATABLE_ON_CHAIN, INS_MAX_SANE_COOLDOWN_SLOTS, INS_MAX_COOLDOWN_SLOTS, INS_POOL_MIN_RENT_LAMPORTS, decodeSolLog64, type VaultAccounts, type MarketParamsV2,
} from "../../src/lean/index.js";

const K = (n: number) => new PublicKey(Buffer.alloc(32, n));
const MOD = K(1), PERC = K(2), DEX = K(3), MKT = K(4), MINT = K(5), VAULT = K(6), OWNER = K(7), RCPT = K(8), TOK = K(9);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: VAULT };
const USD = 1_000_000n;
const metas = (ix: { keys: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[] }) => ix.keys.map((k) => `${k.pubkey.toBase58()}:${k.isWritable ? "w" : "r"}${k.isSigner ? "s" : ""}`);
const m = (k: PublicKey, f: string) => `${k.toBase58()}:${f}`;

test("pool PDA = [\"ins_pool\", market] of the module; InitPool (1ec11db): 7 accounts incl. payer + System, [0, bump, cooldownSlots u64, rentLamports u64]", () => {
  const [pool, bump] = deriveInsPool(MOD, MKT);
  assert.deepEqual([pool, bump], PublicKey.findProgramAddressSync([Buffer.from("ins_pool"), MKT.toBuffer()], MOD));
  assert.equal(Buffer.from("ins_pool").readBigUInt64LE(0), 0x6c6f6f705f736e69n, "TAG_INS_POOL (InsuranceModule.lean) is the 8 seed bytes little-endian");
  const args = { payer: OWNER, market: MKT, dex: DEX, quoteMint: MINT, percolatorProgram: PERC };
  const ix = insInitPool(MOD, { ...args, cooldownSlots: 160n });
  assert.ok(ix.programId.equals(MOD));
  // svm-runner/src/main.rs ix_ins_init_pool: pool(W), payer(W,S), mkt, dex, quote_mint, perc_prog, SYSTEM_PROGRAM_ID
  assert.deepEqual(metas(ix), [m(pool, "w"), m(OWNER, "ws"), m(MKT, "r"), m(DEX, "r"), m(MINT, "r"), m(PERC, "r"), m(SystemProgram.programId, "r")]);
  const want = Buffer.alloc(18); want[0] = 0; want[1] = bump; want.writeBigUInt64LE(160n, 2); want.writeBigUInt64LE(2_039_280n, 10);
  assert.deepEqual(ix.data, want);
  assert.equal(insInitPool(MOD, { ...args, cooldownSlots: 0n, rentLamports: 3_000_000n }).data.readBigUInt64LE(10), 3_000_000n);
  // the program's own bounds (103): cooldown <= MAX_COOLDOWN_SLOTS (~7 days), rentLamports >= 2,039,280
  assert.equal(INS_MAX_COOLDOWN_SLOTS, 1_512_000n); assert.equal(INS_POOL_MIN_RENT_LAMPORTS, 2_039_280n); assert.equal(INS_MAX_SANE_COOLDOWN_SLOTS, INS_MAX_COOLDOWN_SLOTS);
  assert.ok(insInitPool(MOD, { ...args, cooldownSlots: INS_MAX_COOLDOWN_SLOTS }));
  assert.throws(() => insInitPool(MOD, { ...args, cooldownSlots: INS_MAX_COOLDOWN_SLOTS + 1n }), /MAX_COOLDOWN_SLOTS/);
  assert.throws(() => insInitPool(MOD, { ...args, cooldownSlots: (1n << 64n) - 1n }), /MAX_COOLDOWN_SLOTS/);
  assert.throws(() => insInitPool(MOD, { ...args, cooldownSlots: 0n, rentLamports: 2_039_279n }), /rentLamports/);
  assert.throws(() => insInitPool(MOD, { ...args, payer: MKT, cooldownSlots: 0n }), /distinct/);
  // rent-exempt minimum of the 152 B pool is below the floor the program demands: (128 + 152) * 3480 * 2
  assert.ok(BigInt((128 + INS_POOL_SIZE) * 3480 * 2) < INS_POOL_MIN_RENT_LAMPORTS);
  assert.equal(INS_POOL_CREATABLE_ON_CHAIN, true, "1ec11db: InitPool allocates the pool PDA itself (shown on devnet)");
});

test("Deposit / Withdraw: 10 accounts in the Rust order, [op, u64]; CloseReceipt: [3], receipt(W) + owner(W,S)", () => {
  const [pool] = deriveInsPool(MOD, MKT);
  const order = (t: PublicKey) => [m(pool, "w"), m(RCPT, "w"), m(OWNER, "rs"), m(DEX, "w"), m(MKT, "w"), m(t, "w"), m(MINT, "r"), m(VAULT, "w"), m(TOKEN_PROGRAM_ID, "r"), m(PERC, "r")];
  const dep = insDeposit(MOD, V, { market: MKT, receipt: RCPT, owner: OWNER, percolatorProgram: PERC, sourceToken: TOK, amount: 100n * USD });
  assert.deepEqual(metas(dep), order(TOK));
  assert.deepEqual([...dep.data], [1, ...new Uint8Array(new BigUint64Array([100n * USD]).buffer)]);
  const wd = insWithdraw(MOD, V, { market: MKT, receipt: RCPT, owner: OWNER, percolatorProgram: PERC, destToken: TOK, burnShares: 50n * USD });
  assert.deepEqual(metas(wd), order(TOK));
  assert.deepEqual([...wd.data], [2, ...new Uint8Array(new BigUint64Array([50n * USD]).buffer)]);
  const cl = insCloseReceipt(MOD, { receipt: RCPT, owner: OWNER });
  assert.deepEqual(metas(cl), [m(RCPT, "w"), m(OWNER, "ws")]); assert.deepEqual([...cl.data], [3]);
  assert.throws(() => insDeposit(MOD, V, { market: MKT, receipt: RCPT, owner: OWNER, percolatorProgram: PERC, sourceToken: TOK, amount: 0n }), /amount must be > 0/);
  assert.throws(() => insWithdraw(MOD, V, { market: MKT, receipt: RCPT, owner: OWNER, percolatorProgram: PERC, destToken: VAULT, burnShares: 1n }), /distinct/);
});

test("core op 8 / op 9 at 1ec11db: 7 accounts, 9 B, no receipt; the r4 builders are a different shape", () => {
  const d = depositInsuranceV2(PERC, V, { market: MKT, depositor: OWNER, sourceToken: TOK, amount: 7n });
  assert.deepEqual(metas(d), [m(DEX, "w"), m(MKT, "w"), m(OWNER, "rs"), m(TOK, "w"), m(MINT, "r"), m(VAULT, "w"), m(TOKEN_PROGRAM_ID, "r")]);
  assert.deepEqual([...d.data], [IX.DepositInsurance, 7, 0, 0, 0, 0, 0, 0, 0]);
  const w = withdrawInsuranceV2(PERC, V, { market: MKT, insuranceAuth: OWNER, destToken: TOK, amount: 9n });
  assert.deepEqual(metas(w), [m(DEX, "w"), m(MKT, "w"), m(OWNER, "rs"), m(TOK, "w"), m(MINT, "r"), m(VAULT, "w"), m(TOKEN_PROGRAM_ID, "r")]);
  assert.deepEqual([...w.data], [IX.WithdrawInsurance, 9, 0, 0, 0, 0, 0, 0, 0]);
  assert.throws(() => withdrawInsuranceV2(PERC, V, { market: MKT, insuranceAuth: OWNER, destToken: TOK, amount: 0n }), /amount must be > 0/);
  assert.throws(() => depositInsuranceV2(PERC, V, { market: MKT, depositor: OWNER, sourceToken: VAULT, amount: 1n }), /distinct/);
  const r4 = depositInsurance(PERC, V, { market: MKT, receipt: RCPT, lp: OWNER, sourceToken: TOK, amount: 7n });
  assert.equal(r4.keys.length, 8); assert.equal(r4.data.length, 10);
  assert.equal(LEAN_ABI.v2.caps.insuranceLp, "authWithdraw"); assert.equal(LEAN_ABI.r4.caps.insuranceLp, "coreShares");
});

test("createMarketV2: insuranceAuth is the 155-byte form (@123); without it the 81 / 113 / 121 / 123 B forms are unchanged", () => {
  const base: MarketParamsV2 = { initPrice: 100n * USD, imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n, maxOi: 1_000_000_000_000n, exitWindow: 10n, maxStaleness: 400n, minMm: USD, rewardRecipient: K(11) };
  const mk = (p: MarketParamsV2) => createMarketV2(PERC, { dex: DEX, market: MKT, mint: MINT, oracleAuth: K(12), creator: OWNER, params: p });
  const [pool] = deriveInsPool(MOD, MKT);
  const full = mk({ ...base, maxFrontBps: 10_000n, insuranceAuth: pool });
  assert.equal(full.data.length, 155);
  assert.equal(full.data.readUInt16LE(121), 10_000);
  assert.ok(new PublicKey(full.data.subarray(123, 155)).equals(pool));
  assert.equal(full.keys.length, 4);   // 06b4f17: dex, market, mint, oracleAuth — the creator is not read any more
  const noFront = mk({ ...base, insuranceAuth: OWNER });
  assert.equal(noFront.data.length, 155, "insuranceAuth forces the long form even with maxFrontBps 0 / funding off");
  assert.equal(noFront.data.readUInt16LE(121), 0); assert.equal(noFront.data.readBigUInt64LE(113), 0n);
  assert.deepEqual(full.data.subarray(0, 121), mk({ ...base, maxFrontBps: 10_000n }).data.subarray(0, 121));
  assert.equal(mk({ ...base, maxFrontBps: 10_000n }).data.length, 123);
  assert.equal(mk(base).data.length, 113);
  assert.equal(mk({ ...base, insuranceAuth: PublicKey.default }).data.length, 113, "a zero insuranceAuth is the same as none");
  assert.equal(mk({ ...base, tradeFeeBps: 0n, rewardRecipient: undefined }).data.length, 81);
});

test("parsers: InsPool 152 B, module InsReceipt 88 B (NOT the r4 core receipt layout of the same size and magic)", () => {
  const p = Buffer.alloc(INS_POOL_SIZE);
  p.writeUInt32LE(MAGIC_INS_POOL, 0); p.writeUInt8(254, 4); p.writeBigUInt64LE(160n, 8); p.writeBigUInt64LE(150n * USD, 16);
  PERC.toBuffer().copy(p, 24); DEX.toBuffer().copy(p, 56); MKT.toBuffer().copy(p, 88); MINT.toBuffer().copy(p, 120);
  const pool = parseInsPool(p);
  assert.deepEqual({ ...pool, percolatorProgram: pool.percolatorProgram.toBase58(), dex: pool.dex.toBase58(), market: pool.market.toBase58(), quoteMint: pool.quoteMint.toBase58() },
    { bump: 254, cooldownSlots: 160n, totalShares: 150n * USD, percolatorProgram: PERC.toBase58(), dex: DEX.toBase58(), market: MKT.toBase58(), quoteMint: MINT.toBase58() });
  assert.equal(p.subarray(0, 4).toString("ascii"), "INSP");
  const r = Buffer.alloc(MODULE_INS_RECEIPT_SIZE);
  r.writeUInt32LE(MAGIC_INS_RECEIPT, 0); r.writeUInt32LE(123456, 4); r.writeBigUInt64LE(50n * USD, 8); K(20).toBuffer().copy(r, 16); OWNER.toBuffer().copy(r, 48);
  const rc = parseModuleInsReceipt(r);
  assert.equal(rc.shares, 50n * USD); assert.equal(rc.lastDepositBucket, 123456); assert.ok(rc.pool.equals(K(20))); assert.ok(rc.owner.equals(OWNER));
  // the SAME bytes read with the r4 core layout give other values: the owner program must pick the parser
  const asR4 = parseInsReceipt(r);
  assert.notEqual(asR4.shares, rc.shares); assert.ok(!asR4.owner.equals(OWNER));
  assert.throws(() => parseInsPool(Buffer.alloc(151)), /bad size/);
  r.writeUInt32LE(MAGIC_CLOSED, 0);
  assert.throws(() => parseModuleInsReceipt(r), /closed/);
  assert.equal(INS_MODULE_ERRORS[505], "cooldownActive"); assert.equal(INS_MODULE_ERRORS[507], "pdaMismatch");
  const ev = decodeSolLog64(["Program log: 0x35, 0x2faf080, 0x2faf080, 0x3e8, 0xb532b80"]);
  assert.equal(ev[0].name, "EVT_INS_WITHDRAW");
});

test("share math == boring_tests.rs t13: dead shares, donation-neutral pricing, both LPs exit in full", () => {
  let S = 0n, I = 0n;
  const dep = (amount: bigint, F = 0n) => { const r = insDepositMint(S, { insurance: I, insFronted: F }, amount); if (!r.ok) return r; S = r.newTotalShares; I += amount; return r; };
  const wd = (burn: bigint) => { const pay = insWithdrawPayout(burn, I, S); S -= burn; I -= pay; return pay; };
  const first = insDepositMint(0n, { insurance: 0n, insFronted: 0n }, DEAD_INS_SHARES);
  assert.deepEqual([first.ok, !first.ok && first.code], [false, 103], "first deposit <= 1000 atoms is rejected (103)");
  const d1 = dep(100n * USD); assert.ok(d1.ok); if (!d1.ok) return;
  assert.equal(S, 100n * USD); assert.equal(d1.minted, 100n * USD - DEAD_INS_SHARES);
  I += 20n * USD;                                   // core op 8 donation: NAV 1.00 -> 1.20
  const d2 = dep(60n * USD); assert.ok(d2.ok); if (!d2.ok) return;
  assert.equal(d2.minted, 50n * USD, "LP2 $60 at NAV 1.20 -> exactly 50,000,000 shares"); assert.equal(S, 150n * USD); assert.equal(I, 180n * USD);
  I += 10n * USD;
  const p1 = wd(d1.minted), p2 = wd(d2.minted);
  assert.equal(p1, (d1.minted * 190n * USD) / (150n * USD)); assert.ok(p1 > 126n * USD && p2 > 63n * USD);
  assert.equal(S, DEAD_INS_SHARES, "the dead shares stay forever");
  // donation hardening (boring_tests :1840-1887): $10 donated before the first LP is locked behind dead shares
  S = 0n; I = 10n * USD;
  const d3 = dep(5n * USD); assert.ok(d3.ok); if (!d3.ok) return;
  assert.equal(S, 15n * USD); assert.equal(d3.minted, 5n * USD - DEAD_INS_SHARES);
  assert.equal(wd(d3.minted), 5n * USD - DEAD_INS_SHARES); assert.equal(I, 10n * USD + DEAD_INS_SHARES); assert.equal(S, 10n * USD + DEAD_INS_SHARES);
  const d4 = dep(10n * USD); assert.ok(d4.ok); if (!d4.ok) return;
  assert.equal(d4.minted, 10n * USD); assert.equal(wd(d4.minted), 10n * USD);
  assert.deepEqual(insDepositMint(1000n, { insurance: 0n, insFronted: 0n }, USD), { ok: false, code: 508, why: "pool wiped out (I + F == 0 with shares outstanding)" });
});

test("exit while fronted is CASH ONLY: the leaver forfeits its part of F; a later repay goes to whoever stayed (or to the dead shares)", () => {
  // one LP, $20, then $12 fronted: I 8, F 12
  const S = 20n * USD, lp = S - DEAD_INS_SHARES, mk = { insurance: 8n * USD, insFronted: 12n * USD };
  const v = insShareValue(lp, S, mk);
  assert.equal(v.cash, (lp * 8n * USD) / S); assert.equal(v.nav, (lp * 20n * USD) / S); assert.equal(v.fronted, v.nav - v.cash);
  assert.equal(insWithdrawPayout(lp, mk.insurance, S), v.cash, "Withdraw pays floor(burn * I / S): $7.9996 of a $19.999 claim");
  // a deposit while fronted is priced at I + F (no dilution of the LPs who wait) — and can only leave at cash value
  const d = insDepositMint(S, mk, 10n * USD); assert.ok(d.ok); if (!d.ok) return;
  assert.equal(d.minted, 10n * USD);
  assert.equal(insWithdrawPayout(d.minted, mk.insurance + 10n * USD, d.newTotalShares), 6n * USD, "deposit $10 while 60% of the NAV is fronted, leave at once: $6 back");
  // the only LP left while fronted; the front is then repaid in full: the $12 belong to the 1000 dead shares — nobody
  const afterExit = { S: S - lp, I: mk.insurance - v.cash };
  assert.equal(afterExit.S, DEAD_INS_SHARES);
  const late = insDepositMint(afterExit.S, { insurance: afterExit.I + 12n * USD, insFronted: 0n }, USD); assert.ok(late.ok); if (!late.ok) return;
  assert.ok(late.minted < 100n, "a later LP gets almost no shares per dollar: the repaid front stays with the dead shares");
  // cooldown: slot >= (bucket << 4) + cooldown; an overflowing cooldown bricks the receipt
  assert.deepEqual(insModuleWithdrawReadyAt({ cooldownSlots: 160n }, { lastDepositBucket: 100 }, 1759), { ready: false, readySlot: 1760n, slotsLeft: 1n, bricked: false });
  assert.equal(insModuleWithdrawReadyAt({ cooldownSlots: 160n }, { lastDepositBucket: 100 }, 1760).ready, true);
  assert.equal(insModuleWithdrawReadyAt({ cooldownSlots: 0n }, { lastDepositBucket: 4_000_000_000 }, 1).ready, true);
  assert.equal(insModuleWithdrawReadyAt({ cooldownSlots: (1n << 64n) - 1n }, { lastDepositBucket: 1 }, 10n ** 12n).bricked, true);
  const pool = { bump: 1, cooldownSlots: 0n, totalShares: S, percolatorProgram: PERC, dex: DEX, market: MKT, quoteMint: MINT };
  assert.equal(checkInsPoolInvariants(pool, [{ lastDepositBucket: 0, shares: lp, pool: K(20), owner: OWNER }]).ok, true);
  assert.match(checkInsPoolInvariants(pool, [{ lastDepositBucket: 0, shares: S, pool: K(20), owner: OWNER }]).problems[0], /dead shares 0 < 1000/);
  void SystemProgram;
});
