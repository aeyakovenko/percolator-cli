/** percolator-lean 8dc1bbe next to 08abab6 (upstream #35 / #36): ONLY insurance_module.so changes. Pool PDA seeds with
 *  the cooldown (svm-runner/src/main.rs derive_ins_pool :587), the receipt signer of a first deposit
 *  (ix_ins_deposit_signed :1633), the late-deposit guard (InsuranceModule.lean handleDeposit :422-430) — and that
 *  everything the live 08abab6 deployment uses is unchanged by default. Devnet: lean-devnet/8dc1bbe/README.md. */
import test from "node:test";
import assert from "node:assert/strict";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID, V2_CODE, V2_CODE_BY_REV, V2_REVS, V2_REV_CAPS, V2_REV_LATEST, V2_PROGRAMS, manifestV2Rev, v2RevOfCode, insModuleRevOfCode, adapterCrankStep, packFundingCapV2,
  deriveInsPool, insPoolSeedsOf, insPoolPayable, insLateDepositProblem, insInitPool, insDeposit, insWithdraw, INS_MAX_COOLDOWN_SLOTS, STATUS, type VaultAccounts,
} from "../../src/lean/index.js";

const K = (n: number) => new PublicKey(Buffer.alloc(32, n));
const MOD = K(1), PERC = K(2), DEX = K(3), MKT = K(4), MINT = K(5), VAULT = K(6), OWNER = K(7), RCPT = K(8), TOK = K(9);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: VAULT };
const metas = (ix: { keys: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[] }) => ix.keys.map((k) => `${k.pubkey.toBase58()}:${k.isWritable ? "w" : "r"}${k.isSigner ? "s" : ""}`);
const m = (k: PublicKey, f: string) => `${k.toBase58()}:${f}`;
const le8 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v, 0); return b; };

test("revision table: 8dc1bbe = the 08abab6 ELFs with a new insurance_module; the default revision stays 08abab6 (the live code)", () => {
  assert.deepEqual([...V2_REVS], ["06b4f17", "08abab6", "8dc1bbe", "42efdfa", "55c7815", "c1edaff", "2e5f160", "cac0572"]);
  assert.equal(V2_REV_LATEST, "08abab6"); assert.equal(V2_CODE, V2_CODE_BY_REV["08abab6"]);
  // upstream PROOFS.md ELF table @ 8dc1bbe (our build with lean-svm 0bf0352 equals it)
  assert.deepEqual(V2_CODE_BY_REV["8dc1bbe"].insurance_module, { len: 16_256, sha256: "013d3dac31acab3f83adebb193c05a2058e91ec89b1feccf7f848de933e0ff2c" });
  for (const p of V2_PROGRAMS) if (p !== "insurance_module") assert.deepEqual(V2_CODE_BY_REV["8dc1bbe"][p], V2_CODE_BY_REV["08abab6"][p], `${p} is byte-identical`);
  assert.notEqual(V2_CODE_BY_REV["8dc1bbe"].insurance_module.sha256, V2_CODE_BY_REV["08abab6"].insurance_module.sha256);
  assert.equal(V2_CODE_BY_REV["8dc1bbe"].insurance_module.len - V2_CODE_BY_REV["08abab6"].insurance_module.len, 432);   // an in-place upgrade would need `solana program extend`
  // the 08abab6 pins did not move
  assert.deepEqual(V2_CODE_BY_REV["08abab6"].insurance_module, { len: 15_824, sha256: "f9114dfcbe44acd451ae105ea9688d7fdd0b53f0252109cd6cff110d6a8071c2" });
  assert.equal(manifestV2Rev({ abi: "v2", commit: "8dc1bbe" }), "8dc1bbe"); assert.equal(manifestV2Rev({ abi: "v2", commit: "08abab6" }), "08abab6"); assert.equal(manifestV2Rev({ abi: "v2", commit: "dcf6996" }), "06b4f17");
});

test("rules: the three core / adapter / matcher rules of 8dc1bbe ARE the 08abab6 ones; the ins* rules belong to the new module only", () => {
  const { insPoolSeedsCooldown: a, insReceiptSigner: b, insLateDepositGuard: c, ...core } = V2_REV_CAPS["8dc1bbe"];
  const { insPoolSeedsCooldown: a0, insReceiptSigner: b0, insLateDepositGuard: c0, ...core0 } = V2_REV_CAPS["08abab6"];
  assert.deepEqual(core, core0); assert.deepEqual(core, { adapterFunding: "capped", op13Fresh: true, ammLpPin: true, coreMath: "adlFloor", oracleNetPay: false, adlMinWindDown: false, adapterHybrid328: false, insReceiptSlot: false, rewardInitStrict: false, liqSameSideGuard: false, ammAdlNoSkew: false, adapterFeedAgeCap: false, rewardVirtBidsReject: false, rewardInitTlvStrict: false });
  assert.deepEqual([a, b, c], [true, true, true]); assert.deepEqual([a0, b0, c0], [false, false, false]);
  assert.deepEqual([V2_REV_CAPS["06b4f17"].insPoolSeedsCooldown, V2_REV_CAPS["06b4f17"].insReceiptSigner, V2_REV_CAPS["06b4f17"].insLateDepositGuard], [false, false, false]);
  // code hash -> rules. Shared ELFs resolve to the earliest revision; the insurance rules come from the MODULE's hash
  assert.equal(v2RevOfCode("insurance_module", V2_CODE_BY_REV["8dc1bbe"].insurance_module.sha256), "8dc1bbe");
  assert.equal(v2RevOfCode("oracle_adapter", V2_CODE_BY_REV["8dc1bbe"].oracle_adapter.sha256), "08abab6");
  assert.equal(insModuleRevOfCode(V2_CODE_BY_REV["8dc1bbe"].insurance_module.sha256), "8dc1bbe");
  assert.equal(insModuleRevOfCode(V2_CODE_BY_REV["08abab6"].insurance_module.sha256), "legacy");   // the live mainnet module
  assert.equal(insModuleRevOfCode("00"), null);
  // the keeper's funding prediction is the 08abab6 one when the adapter is reported as 8dc1bbe (same adapter ELF)
  const a8 = { mark: 47_651_463_530n, feedPrice: 47_652_463_530n, maxMoveBps: 5n, landingSlot: 150n, lastOracleSlot: 100n, isEmpty: false, fundBps: 1n, fundingCfg: packFundingCapV2(5) };
  assert.deepEqual(adapterCrankStep({ ...a8, rev: "8dc1bbe" }), adapterCrankStep({ ...a8, rev: "08abab6" }));
  assert.notDeepEqual(adapterCrankStep({ ...a8, rev: "8dc1bbe" }), adapterCrankStep({ ...a8, rev: "06b4f17" }));
});

test("pool PDA: [\"ins_pool\", market, cooldownSlots u64 LE] with a cooldown, [\"ins_pool\", market] without (08abab6 unchanged)", () => {
  const legacy = deriveInsPool(MOD, MKT);
  assert.deepEqual(legacy, PublicKey.findProgramAddressSync([Buffer.from("ins_pool"), MKT.toBuffer()], MOD));
  for (const cd of [0n, 1n, 160n, INS_MAX_COOLDOWN_SLOTS]) {
    const got = deriveInsPool(MOD, MKT, cd);
    assert.deepEqual(got, PublicKey.findProgramAddressSync([Buffer.from("ins_pool"), MKT.toBuffer(), le8(cd)], MOD));
    assert.ok(!got[0].equals(legacy[0]), `cooldown ${cd}: not the 2-seed address (cooldown 0 too: 8 zero bytes are a seed)`);
    assert.equal(insPoolSeedsOf(MOD, MKT, got[0], cd), "cooldown");
  }
  // #36: the cooldown is part of the address — a different cooldown is a different pool
  assert.ok(!deriveInsPool(MOD, MKT, 0n)[0].equals(deriveInsPool(MOD, MKT, 1_512_000n)[0]));
  assert.ok(!deriveInsPool(MOD, MKT, 160n)[0].equals(deriveInsPool(MOD, K(40), 160n)[0]));
  assert.ok(!deriveInsPool(MOD, MKT, 160n)[0].equals(deriveInsPool(K(41), MKT, 160n)[0]));
  assert.equal(insPoolSeedsOf(MOD, MKT, legacy[0], 0n), "legacy"); assert.equal(insPoolSeedsOf(MOD, MKT, deriveInsPool(MOD, MKT, 160n)[0], 161n), null); assert.equal(insPoolSeedsOf(MOD, MKT, K(42), 0n), null);
  assert.throws(() => deriveInsPool(MOD, MKT, -1n), /u64/); assert.throws(() => deriveInsPool(MOD, MKT, 1n << 64n), /u64/);
  // which code can pay out of which pool: only the code whose derivation the pool's address has
  assert.deepEqual([insPoolPayable("legacy", "legacy"), insPoolPayable("cooldown", "cooldown"), insPoolPayable("legacy", "cooldown"), insPoolPayable("cooldown", "legacy")], [true, true, false, false]);
});

test("InitPool / Deposit / Withdraw on an 8dc1bbe pool: the 3-seed pool + its bump, the receipt signs a first deposit; defaults are the 08abab6 forms", () => {
  const args = { payer: OWNER, market: MKT, dex: DEX, quoteMint: MINT, percolatorProgram: PERC };
  const [legacy, bumpL] = deriveInsPool(MOD, MKT), [pool, bump] = deriveInsPool(MOD, MKT, 160n);
  const init = insInitPool(MOD, { ...args, cooldownSlots: 160n, poolSeeds: "cooldown" });
  assert.deepEqual(metas(init), [m(pool, "w"), m(OWNER, "ws"), m(MKT, "r"), m(DEX, "r"), m(MINT, "r"), m(PERC, "r"), m(SystemProgram.programId, "r")]);
  const want = Buffer.alloc(18); want[0] = 0; want[1] = bump; want.writeBigUInt64LE(160n, 2); want.writeBigUInt64LE(2_039_280n, 10);
  assert.deepEqual(init.data, want);
  // the cooldown in the data is the one in the seeds, always
  assert.ok(insInitPool(MOD, { ...args, cooldownSlots: 0n, poolSeeds: "cooldown" }).keys[0].pubkey.equals(deriveInsPool(MOD, MKT, 0n)[0]));
  for (const legacyInit of [insInitPool(MOD, { ...args, cooldownSlots: 160n }), insInitPool(MOD, { ...args, cooldownSlots: 160n, poolSeeds: "legacy" })]) {
    assert.ok(legacyInit.keys[0].pubkey.equals(legacy)); assert.equal(legacyInit.data[1], bumpL);
  }

  const mv = { market: MKT, receipt: RCPT, owner: OWNER, percolatorProgram: PERC };
  const order = (p: PublicKey, t: PublicKey, rc: string) => [m(p, "w"), m(RCPT, rc), m(OWNER, "rs"), m(DEX, "w"), m(MKT, "w"), m(t, "w"), m(MINT, "r"), m(VAULT, "w"), m(TOKEN_PROGRAM_ID, "r"), m(PERC, "r")];
  // svm-runner ix_ins_deposit_signed: accounts[1] = AccountMeta::new(receipt, true); nothing else moves
  const first = insDeposit(MOD, V, { ...mv, sourceToken: TOK, amount: 5n, poolCooldownSlots: 160n, receiptSigner: true });
  assert.deepEqual(metas(first), order(pool, TOK, "ws")); assert.deepEqual([...first.data], [1, 5, 0, 0, 0, 0, 0, 0, 0]);
  // a later deposit into the same receipt: no receipt signature (ix_ins_deposit)
  assert.deepEqual(metas(insDeposit(MOD, V, { ...mv, sourceToken: TOK, amount: 5n, poolCooldownSlots: 160n })), order(pool, TOK, "w"));
  assert.deepEqual(metas(insDeposit(MOD, V, { ...mv, sourceToken: TOK, amount: 5n, poolCooldownSlots: 160n, receiptSigner: false })), order(pool, TOK, "w"));
  assert.deepEqual(metas(insWithdraw(MOD, V, { ...mv, destToken: TOK, burnShares: 5n, poolCooldownSlots: 160n })), order(pool, TOK, "w"));
  // 08abab6 (live mainnet) forms: the 2-seed pool, the receipt never a signer
  assert.deepEqual(metas(insDeposit(MOD, V, { ...mv, sourceToken: TOK, amount: 5n })), order(legacy, TOK, "w"));
  assert.deepEqual(metas(insWithdraw(MOD, V, { ...mv, destToken: TOK, burnShares: 5n })), order(legacy, TOK, "w"));
  // the two axes are independent (the in-place-upgrade rehearsal: an OLD pool under NEW code, fresh receipt signed)
  assert.deepEqual(metas(insDeposit(MOD, V, { ...mv, sourceToken: TOK, amount: 5n, receiptSigner: true })), order(legacy, TOK, "ws"));
});

test("late-deposit guard (8dc1bbe Deposit): ACTIVE only (101), insFronted <= floor(NAV * maxFrontBps / 10000) (103)", () => {
  const ok = { status: STATUS.ACTIVE, insurance: 10_000_000n, insFronted: 0n, maxFrontBps: 5000n };
  assert.equal(insLateDepositProblem(ok), null);
  for (const status of [STATUS.WINDDOWN, STATUS.RESOLVED, STATUS.TOMBSTONED]) assert.equal(insLateDepositProblem({ ...ok, status })?.code, 101);
  // NAV 20: cap 10 at 5000 bps — F == cap passes, one atom more fails
  assert.equal(insLateDepositProblem({ ...ok, insurance: 10_000_000n, insFronted: 10_000_000n }), null);
  assert.equal(insLateDepositProblem({ ...ok, insurance: 9_999_999n, insFronted: 10_000_000n })?.code, 103);
  // the floor: NAV 3 atoms at 5000 bps -> cap 1
  assert.equal(insLateDepositProblem({ ...ok, insurance: 2n, insFronted: 1n }), null);
  assert.equal(insLateDepositProblem({ ...ok, insurance: 1n, insFronted: 2n })?.code, 103);
  // maxFrontBps 10000 (no cap below NAV): never refused for the front; 0: any front refuses
  assert.equal(insLateDepositProblem({ ...ok, maxFrontBps: 10_000n, insurance: 0n, insFronted: 7n }), null);
  assert.equal(insLateDepositProblem({ ...ok, maxFrontBps: 0n, insurance: 100n, insFronted: 1n })?.code, 103);
  assert.equal(insLateDepositProblem({ ...ok, maxFrontBps: 0n, insurance: 100n, insFronted: 0n }), null);
  // status is checked first
  assert.equal(insLateDepositProblem({ status: STATUS.RESOLVED, insurance: 1n, insFronted: 2n, maxFrontBps: 5000n })?.code, 101);
});
