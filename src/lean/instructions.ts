/**
 * percolator-lean v2 instruction builders (percolator core + matcher + oracle_adapter).
 *
 * PINNED to percolator-lean `2dc4d21`. Data layouts and account orders mirror the
 * `ix_*` builders in percolator-lean/svm-runner/src/main.rs at that commit (verified
 * end-to-end on devnet by lean-devnet/runner) and the Lean handlers.
 *
 * Core ops 20-23 (SweepSurplus, ClaimReward, SetPortfolioMatcher, TradeWithMatcher) and the PropAMM
 * matcher ops (propAmm*) are derived clean-room from Percolator/Program.lean + Percolator/Matcher.lean
 * at `887ba02` and proven on devnet by scripts/_lean-propamm-devnet.ts. Line numbers cited below refer to the
 * COMMITTED files (`git show 887ba02:Percolator/<file>`), which is what is deployed — not to a dirty working tree.
 */
import { PublicKey, TransactionInstruction, AccountMeta } from "@solana/web3.js";
import {
  IX, MATCHER_IX, PROP_AMM_IX, ADAPTER_IX, REWARD_IX, SEED, TOKEN_PROGRAM_ID, SYSTEM_PROGRAM_ID,
  SPL_TOKEN_ACCOUNT_RENT, MARKET_AUTH_ROLE, TRADE_MODE, COLLATERAL_DECIMALS, MAX_FUND_8H_BPS, MAX_FUND_DEADBAND_E6,
  MAX_LEGS, BPS_DEN, ORACLE_AMM_IX, ORACLE_AMM_MAX_CONF_MULT_BPS, ORACLE_AMM_MAX_UTIL_BPS, FEED_TYPE, MAGIC,
  ORACLE_AMM_HEADER_LEN, ORACLE_AMM_DESC_LEN,
  MAX_PRICE, MAX_OI, MIN_EXIT_WINDOW,
} from "./constants.js";
import { LEAN_ABI, v2FundingCfgProblem, type LeanAbi } from "./abi.js";

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });

function data(len: number, op: number): Buffer {
  const b = Buffer.alloc(len);
  b.writeUInt8(op, 0);
  return b;
}
const ix = (programId: PublicKey, keys: AccountMeta[], d: Buffer) =>
  new TransactionInstruction({ programId, keys, data: d });

// ---------------------------------------------------------------- PDAs
export function deriveDexVault(programId: PublicKey, dex: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([SEED.DEX_VAULT, dex.toBuffer()], programId);
}
export function deriveLpAuth(matcherProgram: PublicKey, matcherCfg: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([SEED.LP_AUTH, matcherCfg.toBuffer()], matcherProgram);
}
export function deriveRewAuth(rewardProgram: PublicKey, rewardCfg: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([SEED.REW_AUTH, rewardCfg.toBuffer()], rewardProgram);
}
export function deriveOracleAuth(adapterProgram: PublicKey, adapterCfg: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([SEED.ORACLE_AUTH, adapterCfg.toBuffer()], adapterProgram);
}

// ---------------------------------------------------------------- shared token accounts
export interface VaultAccounts {
  dex: PublicKey;
  mint: PublicKey;
  vault: PublicKey;
  tokenProgram?: PublicKey;
}
const tok = (v: VaultAccounts) => v.tokenProgram ?? TOKEN_PROGRAM_ID;

// ================================================================= percolator core
/** op 0. `dex` must be a fresh DEX_SIZE account owned by the program. Admin pays vault rent top-up. */
export function initDex(p: PublicKey, a: {
  dex: PublicKey; admin: PublicKey; mint: PublicKey; feeVault: PublicKey;
  decimals: number; createFee: bigint; rentLamports?: bigint; allowFreeze?: 0 | 1; // a056eee: 1 = allow a blessed freeze-authority mint (e.g. real USDC)
  vaultBump?: number; vault?: PublicKey; tokenProgram?: PublicKey; systemProgram?: PublicKey;
}): TransactionInstruction {
  if (a.decimals !== COLLATERAL_DECIMALS)
    throw new Error(`initDex: collateral must be ${COLLATERAL_DECIMALS}-decimal (the DEX stores E6 accounting as raw token base units); got decimals=${a.decimals}`);
  const [vault, bump] = a.vault && a.vaultBump !== undefined ? [a.vault, a.vaultBump] : deriveDexVault(p, a.dex);
  const d = data(20, IX.InitDex);
  d.writeUInt8(bump, 1);
  d.writeUInt8(a.decimals, 2);
  d.writeUInt8(a.allowFreeze ?? 0, 3);
  d.writeBigUInt64LE(a.createFee, 4);
  d.writeBigUInt64LE(a.rentLamports ?? SPL_TOKEN_ACCOUNT_RENT, 12);
  return ix(p, [
    w(a.dex), w(a.admin, true), r(a.mint), w(vault), r(a.feeVault),
    r(a.tokenProgram ?? TOKEN_PROGRAM_ID), r(a.systemProgram ?? SYSTEM_PROGRAM_ID),
  ], d);
}

/** op 1. Optional `newAdmin` rotates the DEX admin (cannot be the zero key).
 *  @deprecated DEAD at e3e534d: fails 102 for everyone (Dex bytes 8..40 are ignored padding, createFee is frozen). */
export function updateCreateFee(p: PublicKey, a: { dex: PublicKey; admin: PublicKey; newFee: bigint; newAdmin?: PublicKey }) {
  const d = data(9, IX.UpdateCreateFee);
  d.writeBigUInt64LE(a.newFee, 1);
  const keys = [w(a.dex), r(a.admin, true)];
  if (a.newAdmin) keys.push(r(a.newAdmin));
  return ix(p, keys, d);
}

export interface MarketParams {
  initPrice: bigint;       // E6
  exitWindow: bigint;      // slots, >= MIN_EXIT_WINDOW
  maxStaleness: bigint;    // slots
  warmupSlots?: bigint;    // LEGACY/ignored: removed on-chain (ix byte 28 is fundingCfg since 9b45ad1)
  fundingCfg?: bigint;     // 9b45ad1: packed built-in HL/Binance funding (0 = off). Build with packFundingCfg().
  imBps: bigint; mmBps: bigint; liqFeeBps: bigint; tradeFeeBps: bigint;
  maxMoveBps: bigint;      // a056eee: maxMoveBps<=2500, 4*mm+(mm^2+999)/1000+liqFee<=mmBps, mmBps+maxMove<=imBps
  maxInsDrawBps: bigint;
  maxOi: bigint;           // E6
  minMm?: bigint;          // E6 floor, default 0
  maxFrontBps?: bigint;    // a056eee: bps of I_m usable for I_m-contained cross-PnL fronting (default 0); <= maxInsDrawBps
  rewardBps?: bigint;      // ee69211: bps of trade fee routed to this market's reward module (default 0); <= 10000
  rewardRecipient?: PublicKey; // ee69211: reward-module auth PDA = deriveRewAuth(rewardProg, rewardCfg); required iff rewardBps>0
}

/** 9b45ad1: pack the immutable built-in funding config for CreateMarket (0 = disabled).
 *  baseIntE6 (100 = +0.01%/8h) | deadbandE6 (500 = ±0.05%) | maxFund8hBps (100 = ±1%/8h) | decaySlots (premium EWMA decay).
 *  On-chain guard: tradeFeeBps > 0 and max(maxFund8hBps, maxMoveBps) * decaySlots <= tradeFeeBps * SLOTS_PER_8H. */
export function packFundingCfg(c: { baseIntE6: number; deadbandE6: number; maxFund8hBps: number; decaySlots: number }): bigint {
  const u16 = (n: number, f: string) => { if (!Number.isInteger(n) || n < 0 || n > 0xffff) throw new RangeError(`packFundingCfg: ${f} must be u16, got ${n}`); return BigInt(n); };
  const base = u16(c.baseIntE6, "baseIntE6"), db = u16(c.deadbandE6, "deadbandE6"), cap = u16(c.maxFund8hBps, "maxFund8hBps"), dec = u16(c.decaySlots, "decaySlots");
  if (cap < 1n || cap > MAX_FUND_8H_BPS) throw new RangeError(`packFundingCfg: maxFund8hBps must be 1..${MAX_FUND_8H_BPS}`);
  if (dec < 1n) throw new RangeError("packFundingCfg: decaySlots must be >= 1");
  if (base > cap * 100n) throw new RangeError("packFundingCfg: baseIntE6 must be <= maxFund8hBps*100");
  if (db > MAX_FUND_DEADBAND_E6) throw new RangeError(`packFundingCfg: deadbandE6 must be <= ${MAX_FUND_DEADBAND_E6}`);
  return base | (db << 16n) | (cap << 32n) | (dec << 48n);
}

/** op 2. `market` must be a fresh MARKET_SIZE account owned by the program. Creator pays the DEX create fee in quote tokens. */
export function createMarket(p: PublicKey, a: {
  dex: PublicKey; market: PublicKey; mint: PublicKey; oracleAuth: PublicKey;
  creator: PublicKey; creatorToken: PublicKey; feeVault: PublicKey; params: MarketParams;
  tokenProgram?: PublicKey;
}) {
  const m = a.params;
  if (m.liqFeeBps < 0n || m.liqFeeBps > m.mmBps) {
    throw new RangeError(`createMarket: liqFeeBps (${m.liqFeeBps}) must be in 0..mmBps (${m.mmBps})`);
  }
  const useReward = (m.rewardBps ?? 0n) > 0n;
  // On-chain: rewardBps > 0 requires a non-zero recipient (else invalidParams). Never silently encode the zero key.
  if (useReward && (!m.rewardRecipient || m.rewardRecipient.equals(PublicKey.default))) {
    throw new Error(`createMarket: rewardBps (${m.rewardBps}) > 0 requires a non-default rewardRecipient (the reward-module auth PDA, deriveRewAuth(rewardProg, rewardCfg))`);
  }
  const d = data(useReward ? 140 : 100, IX.CreateMarket); // ee69211: +rewardBps@100 +rewardRecipient@108
  d.writeUInt16LE(Number(m.maxFrontBps ?? 0n), 2); // a056eee: maxFrontBps u16 at offset 2
  [m.initPrice, m.exitWindow, m.maxStaleness, m.fundingCfg ?? 0n, m.imBps, m.mmBps, m.liqFeeBps,
    m.tradeFeeBps, m.maxMoveBps, m.maxInsDrawBps, m.maxOi, m.minMm ?? 0n]
    .forEach((v, i) => d.writeBigUInt64LE(v, 4 + 8 * i));
  if (useReward) {
    d.writeBigUInt64LE(m.rewardBps ?? 0n, 100);
    m.rewardRecipient!.toBuffer().copy(d, 108);
  }
  return ix(p, [
    w(a.dex), w(a.market), r(a.mint), r(a.oracleAuth), r(a.creator, true),
    w(a.creatorToken), w(a.feeVault), r(a.tokenProgram ?? TOKEN_PROGRAM_ID),
  ], d);
}

// ================================================================= v2 ABI (1ec11db) core builders
// Only InitDex and CreateMarket changed their accounts / data; every other core op (4..19, 21..23) and the satellite
// Init / Crank / Quote instructions are byte-identical on both ABIs (the ACCOUNTS they are given differ in size, which
// is the caller's createAccount) — except op 13 in WINDDOWN (single-leg close since d5d3ee7, see clearDeadLeg) and the
// buffer ops 24 / 25, which exist on v2 @ a603814 only (depositBuffer / withdrawBuffer).
// Ops 1, 3, 15, 20 (core), 2..4 (adapter), 1 / 3 (OracleAmm) do not exist on v2: see
// assertOpOnAbi.

/** Throw when `op` of `program` does not exist on `abi` (v2 removed the dead admin ops: they fail 123 there). */
export function assertOpOnAbi(abi: LeanAbi, program: "core" | "adapter" | "oracleAmm", op: number, what = "instruction"): void {
  if (LEAN_ABI[abi].removedOps[program].includes(op)) throw new Error(`${what}: ${program} op ${op} does not exist on the ${abi} ABI (${LEAN_ABI[abi].commit}): it fails ${LEAN_ABI[abi].caps.deadOpError}`);
}

/** v2 op 0 InitDex (Program.lean handleInitDex): `dex` = fresh 136 B account owned by the program (a603814; 128 B before). No admin is stored,
 *  there is no fee vault and no create fee. Accounts (6): dex(W), admin(S, pays the vault rent), mint, vaultPda(W),
 *  tokenProgram, systemProgram. Data (12 B): [0, vaultBump, decimals, allowFreeze, rentLamports u64 @4]. */
export function initDexV2(p: PublicKey, a: {
  dex: PublicKey; admin: PublicKey; mint: PublicKey; decimals: number; rentLamports?: bigint; allowFreeze?: 0 | 1;
  vaultBump?: number; vault?: PublicKey; tokenProgram?: PublicKey; systemProgram?: PublicKey;
}): TransactionInstruction {
  if (a.decimals !== COLLATERAL_DECIMALS)
    throw new Error(`initDexV2: collateral must be ${COLLATERAL_DECIMALS}-decimal (the DEX stores E6 accounting as raw token base units); got decimals=${a.decimals}`);
  const rent = reqU64("initDexV2", "rentLamports", a.rentLamports ?? SPL_TOKEN_ACCOUNT_RENT);
  if (rent < SPL_TOKEN_ACCOUNT_RENT) throw new RangeError(`initDexV2: rentLamports must be >= ${SPL_TOKEN_ACCOUNT_RENT}`);
  const [vault, bump] = a.vault && a.vaultBump !== undefined ? [a.vault, a.vaultBump] : deriveDexVault(p, a.dex);
  const d = data(12, IX.InitDex);
  d.writeUInt8(bump, 1);
  d.writeUInt8(a.decimals, 2);
  d.writeUInt8(a.allowFreeze ?? 0, 3);
  d.writeBigUInt64LE(rent, 4);
  return ix(p, [w(a.dex), w(a.admin, true), r(a.mint), w(vault), r(a.tokenProgram ?? TOKEN_PROGRAM_ID), r(a.systemProgram ?? SYSTEM_PROGRAM_ID)], d);
}

/** CreateMarket parameters of the v2 ABI (1ec11db). No rewardBps: 100% of every trade fee goes to the market's reward pot
 *  (Market.rewardAccrued, claimable only by rewardRecipient); insurance receives NO trade fee. ONE fronting knob,
 *  maxFrontBps (there is no maxInsDrawBps on v2). */
export interface MarketParamsV2 {
  initPrice: bigint; imBps: bigint; mmBps: bigint; liqFeeBps: bigint; tradeFeeBps: bigint; maxMoveBps: bigint; maxOi: bigint;
  /** 06b4f17: IGNORED by the program (data @57 is reserved, Market.exitWindow stays 0; a wind-down has no exit
   *  window). Optional; whatever is given is still written into the reserved slot. */
  exitWindow?: bigint;
  maxStaleness: bigint;
  /** MANDATORY > 0 on v2 (E6 quote atoms): the per-leg maintenance-margin floor. Use >= 1_000_000 ($1). */
  minMm: bigint;
  /** the only key that may claim this market's reward pot (the reward-module auth PDA). MANDATORY non-zero whenever
   *  tradeFeeBps > 0 (the fees would be stranded otherwise); optional at tradeFeeBps 0 (stored when given). Immutable. */
  rewardRecipient?: PublicKey;
  /** 06b4f17: 0 / omitted = the market can never carry funding; else ONLY bits 32..47 are read: maxFund8hBps (1..1000),
   *  the cap on what the market's oracle authority may pass as funding with a price update (abi.ts oracleFundingCapE6;
   *  build with packFundingCapV2). There is no built-in formula any more. An ADAPTER-fed market never gets funding
   *  whatever this is (the shipped adapter sends 0). */
  fundingCfg?: bigint;
  /** BOUNDED INSURANCE FRONTING cap, 0..10000 bps (0 / omitted = off, the program default). Immutable. A winner whose
   *  market pool R_m does not cover the market's total posPnl is paid from the market's insurance, at most this share of
   *  (insurance + insFronted) outstanding at any time; losers repay it ahead of R_m. 10000 = the WHOLE insurance of the
   *  market can be fronted — and is lost for good when the loser goes bankrupt before repaying. */
  maxFrontBps?: bigint;
  /** 1ec11db: the ONLY key that may ever withdraw this market's insurance (core op 9), frozen at birth. Zero / omitted =
   *  nobody: every insurance deposit to the market is then a donation that never leaves (a RESOLVED market's orphan
   *  insurance goes to the reward pot). Intended value: the InsuranceModule pool PDA (deriveInsPool); send the module's
   *  InitPool in the SAME transaction (insurance-module.ts: InitPool is permissionless and its cooldown immutable; at
   *  ba9b7d8 the pool could not be created at all). A wallet key makes that wallet the sole owner of the market's insurance. */
  insuranceAuth?: PublicKey;
  /** a603814: the ONLY key that may ever withdraw this market's bad-debt buffer (core op 25), frozen at birth. Zero /
   *  omitted = nobody: every DepositBuffer is then a donation that leaves the buffer only as a bad-debt payment — or,
   *  at ResolveMarket, into the market's reward pot (when the market has a rewardRecipient; without one it stays in the
   *  buffer for good and the market can never be tombstoned). A wallet key can take the whole buffer out at any time
   *  (the withdrawal itself never winds the market down; the next bankruptcy on an empty buffer does). */
  bufferAuth?: PublicKey;
}
const zeroKey = (k: PublicKey | undefined) => !k || k.equals(PublicKey.default);
/** Why the v2 program would reject these CreateMarket parameters with 103, or null (pure port of handleCreateMarket's checks). */
export function marketParamsV2Problem(m: MarketParamsV2): string | null {
  const funding = m.fundingCfg ?? 0n;
  if (m.minMm <= 0n) return "minMm must be > 0 on v2";
  if ((m.maxFrontBps ?? 0n) < 0n || (m.maxFrontBps ?? 0n) > BPS_DEN) return "maxFrontBps must be in 0..10000";
  if (m.tradeFeeBps > 0n && zeroKey(m.rewardRecipient)) return "tradeFeeBps > 0 needs a non-zero rewardRecipient (100% of the trade fee goes to its reward pot)";
  if (m.initPrice <= 0n || m.initPrice > MAX_PRICE) return "initPrice out of range";
  // 06b4f17: exitWindow is not read (it was MIN_EXIT_WINDOW..216000 up to dcf6996)
  if (m.maxStaleness < 1n || m.maxStaleness > 9_000n) return "maxStaleness must be in 1..9000";
  if (!(m.mmBps > 0n && m.mmBps < m.imBps && m.imBps <= BPS_DEN)) return "need 0 < mmBps < imBps <= 10000";
  if (m.liqFeeBps > m.mmBps || m.maxMoveBps > 1500n) return "liqFeeBps > mmBps or maxMoveBps > 1500";
  const k5 = 5n * m.maxMoveBps + (m.maxMoveBps * m.maxMoveBps * 12n + 9999n) / 10000n;
  const liqAtP5 = m.liqFeeBps + (m.liqFeeBps * k5 + 9999n) / 10000n;
  if (k5 + liqAtP5 > m.mmBps) return `5-slot move + liquidation fee (${k5} + ${liqAtP5} bps) exceeds mmBps ${m.mmBps}`;
  if (m.mmBps + m.maxMoveBps > m.imBps) return "mmBps + maxMoveBps > imBps";
  if (m.tradeFeeBps > 1000n || m.maxOi <= 0n || m.maxOi > MAX_OI) return "tradeFeeBps > 1000 or maxOi out of range";
  return v2FundingCfgProblem({ fundingCfg: funding, tradeFeeBps: m.tradeFeeBps, maxMoveBps: m.maxMoveBps });
}
/** v2 op 2 CreateMarket (Program.lean handleCreateMarket @ 06b4f17): `market` = fresh 464 B account owned by the program.
 *  No create fee, no market admin. Accounts (4): dex(W), market(W), mint, oracleAuth — NO signer is read (up to dcf6996
 *  a fifth account, the creator, had to sign; a trailing account is still tolerated, `creator` is ignored here). Whoever
 *  holds a fresh program-owned 464 B account can therefore turn it into a market: create the account and send
 *  CreateMarket in ONE transaction.
 *  Data: [2, initPrice@1, imBps@9, mmBps@17, liqFeeBps@25, tradeFeeBps@33, maxMoveBps@41, maxOi@49, (reserved, was exitWindow)@57,
 *  maxStaleness@65, minMm@73] = 81 B; + rewardRecipient@81 = 113 B; + fundingCfg@113 = 121 B (the 32-byte recipient must
 *  be present to set fundingCfg — and funding needs tradeFeeBps > 0, which needs a non-zero recipient anyway);
 *  + maxFrontBps@121 (u16) = 123 B, emitted ONLY when maxFrontBps > 0 (the recipient / fundingCfg slots are then present
 *  and may be zero) — with maxFrontBps 0 / omitted the data is byte-identical to the 87290e9 forms;
 *  + insuranceAuth@123 (32 B) = 155 B, emitted ONLY when insuranceAuth is a non-zero key (maxFrontBps is then present
 *  and may be 0);
 *  + bufferAuth@155 (32 B) = 187 B (a603814), emitted ONLY when bufferAuth is a non-zero key (the insuranceAuth slot is
 *  then present and may be zero).
 *  Throws where the program would return 103 (marketParamsV2Problem). */
export function createMarketV2(p: PublicKey, a: { dex: PublicKey; market: PublicKey; mint: PublicKey; oracleAuth: PublicKey; creator?: PublicKey; params: MarketParamsV2 }) {
  const m = a.params, fn = "createMarketV2";
  if ((m as { maxInsDrawBps?: unknown }).maxInsDrawBps !== undefined) throw new Error(`${fn}: maxInsDrawBps does not exist on v2 @ ${LEAN_ABI.v2.commit} (the only fronting knob is maxFrontBps) — remove it`);
  const front = reqU64(fn, "maxFrontBps", m.maxFrontBps ?? 0n);
  if ((m as { rewardBps?: unknown }).rewardBps !== undefined) throw new Error(`${fn}: rewardBps does not exist on v2 @ ${LEAN_ABI.v2.commit} (100% of the trade fee goes to the reward pot) — remove it`);
  for (const k of ["initPrice", "imBps", "mmBps", "liqFeeBps", "tradeFeeBps", "maxMoveBps", "maxOi", "maxStaleness", "minMm"] as const) reqU64(fn, k, m[k]);
  const exitWindow = reqU64(fn, "exitWindow", m.exitWindow ?? 0n);
  const funding = reqU64(fn, "fundingCfg", m.fundingCfg ?? 0n);
  const prob = marketParamsV2Problem(m);
  if (prob) throw new RangeError(`${fn}: ${prob} (the program would fail 103 invalidParams)`);
  reqDistinct(fn, [["dex", a.dex], ["market", a.market], ["mint", a.mint], ["oracleAuth", a.oracleAuth]]);
  const hasRecipient = !zeroKey(m.rewardRecipient);
  const hasInsAuth = !zeroKey(m.insuranceAuth);
  const hasBufAuth = !zeroKey(m.bufferAuth);
  const d = data(hasBufAuth ? 187 : hasInsAuth ? 155 : front !== 0n ? 123 : funding !== 0n ? 121 : hasRecipient ? 113 : 81, IX.CreateMarket);
  [m.initPrice, m.imBps, m.mmBps, m.liqFeeBps, m.tradeFeeBps, m.maxMoveBps, m.maxOi, exitWindow, m.maxStaleness, m.minMm]
    .forEach((v, i) => d.writeBigUInt64LE(v, 1 + 8 * i));
  if (hasRecipient) m.rewardRecipient!.toBuffer().copy(d, 81);
  if (d.length >= 121) d.writeBigUInt64LE(funding, 113);
  if (d.length >= 123) d.writeUInt16LE(Number(front), 121);
  if (hasInsAuth) m.insuranceAuth!.toBuffer().copy(d, 123);
  if (hasBufAuth) m.bufferAuth!.toBuffer().copy(d, 155);
  return ix(p, [w(a.dex), w(a.market), r(a.mint), r(a.oracleAuth)], d);
}

/** op 3 role 0 with a new key: transfer market admin.
 *  @deprecated DEAD at e3e534d: op 3 UpdateMarketAuth fails 102 for everyone (Market bytes 80..112 are ignored padding). */
export function transferMarketAdmin(p: PublicKey, a: { market: PublicKey; admin: PublicKey; newAdmin: PublicKey }) {
  return ix(p, [w(a.market), r(a.admin, true), r(a.newAdmin)], Buffer.from([IX.UpdateMarketAuth, MARKET_AUTH_ROLE.ADMIN]));
}
/** op 3 role 0 without a new key: burn market admin (irreversible). @deprecated DEAD at e3e534d (102). */
export function burnMarketAdmin(p: PublicKey, a: { market: PublicKey; admin: PublicKey }) {
  return ix(p, [w(a.market), r(a.admin, true)], Buffer.from([IX.UpdateMarketAuth, MARKET_AUTH_ROLE.ADMIN]));
}
/** op 3 role 1: rotate oracle authority.
 *  @deprecated DEAD at e3e534d (102): a market's oracleAuth can never change again — no rotation, no rollback. */
export function rotateOracleAuth(p: PublicKey, a: { market: PublicKey; admin: PublicKey; newOracle: PublicKey }) {
  return ix(p, [w(a.market), r(a.admin, true), r(a.newOracle)], Buffer.from([IX.UpdateMarketAuth, MARKET_AUTH_ROLE.ORACLE]));
}

/** op 4. |newPrice - mark| + fundingE6 must be <= mark * maxMoveBps; one update per slot. fundingSign 0 = longs pay.
 *  r4 (e3e534d) and v2 up to dcf6996: a market with built-in funding (fundingCfg != 0) rejects any fundingE6 != 0.
 *  v2 @ 06b4f17: the caller's (fundingSign, fundingE6) IS the funding — fundingE6 per unit moves from the named side to
 *  the other, at most oracleFundingCapE6 (abi.ts; 104 beyond; 0 only on an empty market or with fundingCfg == 0). */
export function updateOracle(p: PublicKey, a: { market: PublicKey; oracleAuth: PublicKey; price: bigint; fundingSign?: 0 | 1; fundingE6?: bigint }) {
  const d = data(18, IX.UpdateOracle);
  d.writeBigUInt64LE(a.price, 1);
  d.writeUInt8(a.fundingSign ?? 0, 9);
  d.writeBigUInt64LE(a.fundingE6 ?? 0n, 10);
  return ix(p, [w(a.market), r(a.oracleAuth, true)], d);
}

/** op 5. `portfolio` must be a fresh PORTFOLIO_SIZE account owned by the program. */
export function initPortfolio(p: PublicKey, a: { dex: PublicKey; portfolio: PublicKey; owner: PublicKey }) {
  return ix(p, [w(a.dex), w(a.portfolio), r(a.owner, true)], Buffer.from([IX.InitPortfolio]));
}

/** op 6. Anyone (`depositor`) may fund any portfolio. */
export function depositCollateral(p: PublicKey, v: VaultAccounts, a: { portfolio: PublicKey; depositor: PublicKey; sourceToken: PublicKey; amount: bigint }) {
  const d = data(9, IX.DepositCollateral);
  d.writeBigUInt64LE(a.amount, 1);
  return ix(p, [w(v.dex), w(a.portfolio), r(a.depositor, true), w(a.sourceToken), r(v.mint), w(v.vault), r(tok(v))], d);
}

/** op 7. Requires every open leg refreshed in the same slot — wrap with `withLegRefresh`. */
export function withdrawCollateral(p: PublicKey, v: VaultAccounts, a: { portfolio: PublicKey; owner: PublicKey; destToken: PublicKey; amount: bigint }) {
  const d = data(9, IX.WithdrawCollateral);
  d.writeBigUInt64LE(a.amount, 1);
  return ix(p, [w(v.dex), w(a.portfolio), r(a.owner, true), w(a.destToken), r(v.mint), w(v.vault), r(tok(v))], d);
}

/** v2 @ 1ec11db op 8 DepositInsurance (Program.lean handleDepositInsurance): ANYONE adds `amount` to the market's
 *  insurance I_m — no receipt, no shares (the LP share pool is the external InsuranceModule, which CPIs this op).
 *  Market ACTIVE or WINDDOWN only (106 invalidStatus on RESOLVED / TOMBSTONED; ba9b7d8 took RESOLVED). Accounts (7): dex(W), market(W), depositor(S), sourceToken(W), mint, vault(W),
 *  tokenProgram. Data [8, amount u64] = 9 B. A direct call is a gift to whoever can withdraw (Market.insuranceAuth). */
export function depositInsuranceV2(p: PublicKey, v: VaultAccounts, a: { market: PublicKey; depositor: PublicKey; sourceToken: PublicKey; amount: bigint }) {
  const fn = "depositInsuranceV2", amount = reqU64(fn, "amount", a.amount);
  if (amount === 0n) throw new RangeError(`${fn}: amount must be > 0 (the program would fail 103)`);
  reqDistinct(fn, [["dex", v.dex], ["market", a.market], ["depositor", a.depositor], ["sourceToken", a.sourceToken], ["mint", v.mint], ["vault", v.vault]]);
  const d = data(9, IX.DepositInsurance);
  d.writeBigUInt64LE(amount, 1);
  return ix(p, [w(v.dex), w(a.market), r(a.depositor, true), w(a.sourceToken), r(v.mint), w(v.vault), r(tok(v))], d);
}
/** v2 @ 1ec11db op 9 WithdrawInsurance (Program.lean handleWithdrawInsurance): `insuranceAuth` (must equal the
 *  market's birth-frozen Market.insuranceAuth, else 102; a market whose insuranceAuth is zero fails 102 for everyone)
 *  takes `amount` <= I_m (else 108) out of the market's insurance. Any status but TOMBSTONED. There is NO other gate:
 *  open interest, ADL state, insFronted > 0 and deposit age do not matter. Accounts (7): dex(W), market(W),
 *  insuranceAuth(S), destToken(W), mint, vault(W), tokenProgram. Data [9, amount u64] = 9 B.
 *  (When insuranceAuth is the InsuranceModule pool PDA only that program can sign: use insWithdraw.) */
export function withdrawInsuranceV2(p: PublicKey, v: VaultAccounts, a: { market: PublicKey; insuranceAuth: PublicKey; destToken: PublicKey; amount: bigint }) {
  const fn = "withdrawInsuranceV2", amount = reqU64(fn, "amount", a.amount);
  if (amount === 0n) throw new RangeError(`${fn}: amount must be > 0 (the program would fail 103)`);
  reqDistinct(fn, [["dex", v.dex], ["market", a.market], ["insuranceAuth", a.insuranceAuth], ["destToken", a.destToken], ["mint", v.mint], ["vault", v.vault]]);
  const d = data(9, IX.WithdrawInsurance);
  d.writeBigUInt64LE(amount, 1);
  return ix(p, [w(v.dex), w(a.market), r(a.insuranceAuth, true), w(a.destToken), r(v.mint), w(v.vault), r(tok(v))], d);
}

/** v2 @ a603814 op 24 DepositBuffer (Program.lean handleDepositBuffer :1230-1256): ANYONE adds `amount` to the market's
 *  bad-debt buffer B_m (and Dex.totalBuffer). Market ACTIVE or WINDDOWN only (101 on RESOLVED / TOMBSTONED). Accounts
 *  (7): dex(W), market(W), depositor(S), sourceToken(W), mint, vault(W), tokenProgram. Data [24, amount u64] = 9 B.
 *  The deposit is a gift: only Market.bufferAuth can take it out again (nobody when that key is zero). Does not exist
 *  on r4 (throws). */
export function depositBuffer(p: PublicKey, v: VaultAccounts, a: { market: PublicKey; depositor: PublicKey; sourceToken: PublicKey; amount: bigint }, abi: LeanAbi = "v2") {
  const fn = "depositBuffer", amount = reqU64(fn, "amount", a.amount);
  if (LEAN_ABI[abi].caps.badDebt !== "buffer") throw new Error(`${fn}: op 24 does not exist on the ${abi} ABI (${LEAN_ABI[abi].commit}): there is no market buffer`);
  if (amount === 0n) throw new RangeError(`${fn}: amount must be > 0 (the program would fail 103)`);
  reqDistinct(fn, [["dex", v.dex], ["market", a.market], ["depositor", a.depositor], ["sourceToken", a.sourceToken], ["mint", v.mint], ["vault", v.vault]]);
  const d = data(9, IX.DepositBuffer);
  d.writeBigUInt64LE(amount, 1);
  return ix(p, [w(v.dex), w(a.market), r(a.depositor, true), w(a.sourceToken), r(v.mint), w(v.vault), r(tok(v))], d);
}
/** v2 @ a603814 op 25 WithdrawBuffer (Program.lean handleWithdrawBuffer :1258-1291): `bufferAuth` (must equal the
 *  market's birth-frozen Market.bufferAuth, else 102; a market whose bufferAuth is zero fails 102 for everyone) takes
 *  `amount` <= B_m (else 108) out of the buffer. Any status but TOMBSTONED (101). It does NOT wind the market down, also
 *  when it empties the buffer — the next bad-debt charge on the empty buffer does. Accounts (7): dex(W), market(W),
 *  bufferAuth(S), destToken(W), mint, vault(W), tokenProgram. Data [25, amount u64] = 9 B. Does not exist on r4 (throws). */
export function withdrawBuffer(p: PublicKey, v: VaultAccounts, a: { market: PublicKey; bufferAuth: PublicKey; destToken: PublicKey; amount: bigint }, abi: LeanAbi = "v2") {
  const fn = "withdrawBuffer", amount = reqU64(fn, "amount", a.amount);
  if (LEAN_ABI[abi].caps.badDebt !== "buffer") throw new Error(`${fn}: op 25 does not exist on the ${abi} ABI (${LEAN_ABI[abi].commit}): there is no market buffer`);
  if (amount === 0n) throw new RangeError(`${fn}: amount must be > 0 (the program would fail 103)`);
  reqDistinct(fn, [["dex", v.dex], ["market", a.market], ["bufferAuth", a.bufferAuth], ["destToken", a.destToken], ["mint", v.mint], ["vault", v.vault]]);
  const d = data(9, IX.WithdrawBuffer);
  d.writeBigUInt64LE(amount, 1);
  return ix(p, [w(v.dex), w(a.market), r(a.bufferAuth, true), w(a.destToken), r(v.mint), w(v.vault), r(tok(v))], d);
}

/** r4 (e3e534d) op 8 — NOT v2 @ 1ec11db (use depositInsuranceV2 / insDeposit there: 7 accounts, no receipt).
 *  `receipt` is a fresh INS_RECEIPT_SIZE account (or existing receipt of `lp`). donate=true mints no shares. */
export function depositInsurance(p: PublicKey, v: VaultAccounts, a: { market: PublicKey; receipt: PublicKey; lp: PublicKey; sourceToken: PublicKey; amount: bigint; donate?: boolean }) {
  const d = data(10, IX.DepositInsurance);
  d.writeBigUInt64LE(a.amount, 1);
  d.writeUInt8(a.donate ? 1 : 0, 9);
  return ix(p, [w(v.dex), w(a.market), w(a.receipt), r(a.lp, true), w(a.sourceToken), r(v.mint), w(v.vault), r(tok(v))], d);
}

/** r4 (e3e534d) op 9 — NOT v2 @ 1ec11db (use withdrawInsuranceV2 / insWithdraw there). Only when the market has zero OI. */
export function withdrawInsurance(p: PublicKey, v: VaultAccounts, a: { market: PublicKey; receipt: PublicKey; lp: PublicKey; destToken: PublicKey; burnShares: bigint }) {
  const d = data(9, IX.WithdrawInsurance);
  d.writeBigUInt64LE(a.burnShares, 1);
  return ix(p, [w(v.dex), w(a.market), w(a.receipt), r(a.lp, true), w(a.destToken), r(v.mint), w(v.vault), r(tok(v))], d);
}

/** op 10. Permissionless (or owner-signed when `forceHaircut = true`, realizing flat-leg posPnl pro-rata even when R_m < P+_m).
 *  v2 @ 06b4f17 has no forceHaircut (optFlag 1 is 103; a wind-down's gains are paid by ClaimResolved only): with `abi`
 *  "v2" that form throws. */
export function refreshLeg(p: PublicKey, a: {
  dex: PublicKey; market: PublicKey; portfolio: PublicKey; forceHaircut?: boolean; owner?: PublicKey;
}, abi: LeanAbi = "r4") {
  const keys = [w(a.dex), w(a.market), w(a.portfolio)];
  if (a.forceHaircut && LEAN_ABI[abi].caps.windDownPayout === "claim") throw new Error(`refreshLeg: forceHaircut (optFlag 1) does not exist on ${abi} @ ${LEAN_ABI[abi].commit} (103) — pending PnL of a wound-down market is paid by claimResolved after resolveMarket`);
  if (a.forceHaircut) {
    if (!a.owner) {
      throw new Error("refreshLeg: forceHaircut=true requires portfolio owner signer");
    }
    keys.push(r(a.owner, true));
  }
  return ix(p, keys, Buffer.from([IX.RefreshLeg, a.forceHaircut ? 1 : 0]));
}

/** op 10, optFlag 2 (`probeBankrupt`, Program.lean:1352-1367). Permissionless: verifies the leg is bankrupt at the live K
 *  (`loss > posPnl + capital + lockedMm`, else positionHealthy 116) WITHOUT settling anything and stamps it fresh for the
 *  slot, so a Liquidate of ANOTHER leg of the same portfolio passes the all-legs-fresh check. */
export function refreshLegProbe(p: PublicKey, a: { dex: PublicKey; market: PublicKey; portfolio: PublicKey }) {
  return ix(p, [w(a.dex), w(a.market), w(a.portfolio)], Buffer.from([IX.RefreshLeg, 2]));
}

/**
 * op 11. Bilateral: both owners sign. mode OPEN = both increase (L long, S short);
 * CLOSE = both reduce. execPrice 0 = at mark; otherwise within maxMoveBps of mark.
 * OPEN requires every open leg of both portfolios refreshed this slot — wrap with `withLegRefresh`.
 */
export function trade(p: PublicKey, a: {
  dex: PublicKey; market: PublicKey; longPortfolio: PublicKey; longOwner: PublicKey;
  shortPortfolio: PublicKey; shortOwner: PublicKey; mode: number; qty: bigint; execPrice?: bigint;
}) {
  const d = data(18, IX.Trade);
  d.writeUInt8(a.mode, 1);
  d.writeBigUInt64LE(a.qty, 2);
  d.writeBigUInt64LE(a.execPrice ?? 0n, 10);
  return ix(p, [w(a.dex), w(a.market), w(a.longPortfolio), r(a.longOwner, true), w(a.shortPortfolio), r(a.shortOwner, true)], d);
}
export const tradeOpen = (p: PublicKey, a: Omit<Parameters<typeof trade>[1], "mode">) => trade(p, { ...a, mode: TRADE_MODE.OPEN });
export const tradeClose = (p: PublicKey, a: Omit<Parameters<typeof trade>[1], "mode">) => trade(p, { ...a, mode: TRADE_MODE.CLOSE });

/** op 12. Permissionless; fee goes to `liquidatorToken`. Supports optional `mode` (0=ADL/normal, 1=takeover) and `reqQty` (0=full). */
export function liquidate(p: PublicKey, v: VaultAccounts, a: {
  market: PublicKey; portfolio: PublicKey; liquidatorToken: PublicKey;
  mode?: number; reqQty?: bigint; liqPortfolio?: PublicKey; liqOwner?: PublicKey;
}) {
  const mode = a.mode ?? 0;
  if (mode !== 0 && mode !== 1) throw new RangeError(`liquidate: mode must be 0 (ADL/normal) or 1 (takeover), got ${mode} (e3e534d rejects any other value with 103)`);
  const reqQty = a.reqQty ?? 0n;
  const keys = [w(v.dex), w(a.market), w(a.portfolio), w(a.liquidatorToken), r(v.mint), w(v.vault), r(tok(v))];
  if (mode === 1) {
    if (!a.liqPortfolio || !a.liqOwner) {
      throw new Error("liquidate: mode=1 (takeover) requires liqPortfolio and liqOwner");
    }
    keys.push(w(a.liqPortfolio), r(a.liqOwner, true));
  }
  if (a.mode === undefined && a.reqQty === undefined) {
    return ix(p, keys, Buffer.from([IX.Liquidate]));
  }
  const d = data(10, IX.Liquidate);
  d.writeUInt8(mode, 1);
  d.writeBigUInt64LE(reqQty, 2);
  return ix(p, keys, d);
}

/** op 13 ([13]; dex(W), market(W), portfolio(W); no signer) — the same bytes on both ABIs, two meanings:
 *  r4 (e3e534d) and v2 on an ACTIVE market: only when that side's OI is 0 (118 otherwise).
 *  v2 @ d5d3ee7 on a WINDDOWN market: the wind-down close. It closes ANY open leg alone (up to dcf6996 only after
 *  windDownSlot + exitWindow, 117 before; 06b4f17 has no exit window: at once) at the frozen mark — the leg is settled (a loss it cannot pay is charged to the market's buffer, the rest written off), the side
 *  loses floor(rawLeg * oi / rawSide) of oi (all of it on the side's last leg). adl-heal.ts windDownCloseLegV2.
 *  v2 @ 08abab6 (#25.2): when the settlement leaves a shortfall, every OTHER open leg of the portfolio must have been
 *  refreshed in this slot (RefreshLeg earlier in the transaction; the bankrupt probe for a leg that is itself
 *  bankrupt) and its Market must trail the instruction: `otherMarkets` (read-only, de-duplicated against `market`;
 *  122 without them). 06b4f17 and r4 ignore trailing accounts, so the long form is valid everywhere. */
export function clearDeadLeg(p: PublicKey, a: { dex: PublicKey; market: PublicKey; portfolio: PublicKey; otherMarkets?: PublicKey[] }) {
  const seen = new Set<string>([a.dex.toBase58(), a.market.toBase58(), a.portfolio.toBase58()]);
  const trail = (a.otherMarkets ?? []).filter((k) => { const s = k.toBase58(); if (seen.has(s)) return false; seen.add(s); return true; });
  return ix(p, [w(a.dex), w(a.market), w(a.portfolio), ...trail.map((k) => r(k))], Buffer.from([IX.ClearDeadLeg]));
}
/** v2 @ d5d3ee7: the permissionless single-leg wind-down close — op 13 under the name of what it does there. */
export const windDownCloseLeg = clearDeadLeg;

/** op 14. Up to 9431d62: market admin anytime; anyone once oracle age > maxStaleness.
 *  e3e534d: ONLY when oracle age > maxStaleness (105 oracleNotStale otherwise) — nobody can wind a live market down early. */
export function startWindDown(p: PublicKey, a: { market: PublicKey; caller?: PublicKey }, abi: LeanAbi = "r4") {
  // v2 @ 06b4f17: 1 account, no signer is read (the fee payer is the only signature of the transaction)
  if (!LEAN_ABI[abi].caps.idleSigners) return ix(p, [w(a.market)], Buffer.from([IX.StartWindDown]));
  if (!a.caller) throw new Error(`startWindDown: ${abi} @ ${LEAN_ABI[abi].commit} needs the caller's signature`);
  return ix(p, [w(a.market), r(a.caller, true)], Buffer.from([IX.StartWindDown]));
}

/** op 15 — r4 (e3e534d) ONLY. Permissionless after windDownSlot + exitWindow. v2 @ d5d3ee7 deleted it (123): pass
 *  `abi` "v2" and this throws; a v2 wind-down is emptied with clearDeadLeg / windDownCloseLeg, one leg per instruction. */
export function forceClosePair(p: PublicKey, a: { dex: PublicKey; market: PublicKey; longPortfolio: PublicKey; shortPortfolio: PublicKey }, abi: LeanAbi = "r4") {
  assertOpOnAbi(abi, "core", IX.ForceClosePair, "ForceClosePair");
  return ix(p, [w(a.dex), w(a.market), w(a.longPortfolio), w(a.shortPortfolio)], Buffer.from([IX.ForceClosePair]));
}

/** op 16 (35cd13c: + dex for resolved-dust sweep). Permissionless once OI, raw basis and active legs are all 0. */
export function resolveMarket(p: PublicKey, a: { dex: PublicKey; market: PublicKey }) {
  return ix(p, [w(a.dex), w(a.market)], Buffer.from([IX.ResolveMarket]));
}

/** op 17. Permissionless; pays a flat leg's posPnl at the resolved ratio floor(posPnl * resolvedNum / resolvedDen) and
 *  frees the slot. On v2 @ 06b4f17 this is the ONLY way a gain that was still pending when the market left ACTIVE is
 *  ever paid; the last claim also runs the resolve sweep (orphan buffer / dust). 125 legNotFound when the portfolio has
 *  no slot on the market, 118 when the leg is still open. */
export function claimResolved(p: PublicKey, a: { dex: PublicKey; market: PublicKey; portfolio: PublicKey }) {
  return ix(p, [w(a.dex), w(a.market), w(a.portfolio)], Buffer.from([IX.ClaimResolved]));
}

/** op 18 — r4 (e3e534d) and v2 up to dcf6996. Permissionless once resolved and fully drained. v2 @ 06b4f17 DELETED it
 *  (123): pass `abi` "v2" and this throws; there a drained RESOLVED market is closed directly with closeAccount. */
export function tombstoneMarket(p: PublicKey, a: { market: PublicKey }, abi: LeanAbi = "r4") {
  assertOpOnAbi(abi, "core", IX.TombstoneMarket, "TombstoneMarket");
  return ix(p, [w(a.market)], Buffer.from([IX.TombstoneMarket]));
}

/** op 19. Empty Portfolio (owner), empty InsReceipt (owner; r4), or Tombstoned Market (r4: admin, or anyone if burned).
 *  v2 @ 06b4f17: an empty Portfolio (owner; capital, margins 0 and all 8 slots inactive + FLAT, 119 otherwise) or a
 *  RESOLVED Market that is fully drained (oi, rawBasis, insurance, insFronted, buffer, realizedPool, rewardAccrued,
 *  activeLegs, totalPosPnl all 0; 119 otherwise; 101 when not RESOLVED) — for a market ANY signer is accepted as
 *  `authority` and the rent goes to `destination`. The account is zeroed and stamped MAGIC_CLOSED. */
export function closeAccount(p: PublicKey, a: { account: PublicKey; authority: PublicKey; destination: PublicKey }) {
  return ix(p, [w(a.account), r(a.authority, true), w(a.destination)], Buffer.from([IX.CloseAccount]));
}

// ================================================================= core ops 20-23 (887ba02)
const U64_MAX = (1n << 64n) - 1n;
/** Throw unless `v` is a bigint in 0..2^64-1 (Buffer.writeBigUInt64LE would otherwise throw an opaque RangeError). */
function reqU64(fn: string, name: string, v: bigint): bigint {
  if (typeof v !== "bigint" || v < 0n || v > U64_MAX) throw new RangeError(`${fn}: ${name} must be a u64 bigint, got ${String(v)}`);
  return v;
}
/** Throw if any two of the named accounts are the same key (the program rejects duplicates as aliasedAccounts 109). */
function reqDistinct(fn: string, named: [string, PublicKey][]) {
  const seen = new Map<string, string>();
  for (const [name, key] of named) {
    const b58 = key.toBase58();
    const prev = seen.get(b58);
    if (prev !== undefined) throw new Error(`${fn}: ${name} must be distinct from ${prev} (${b58})`);
    seen.set(b58, name);
  }
}

/**
 * op 20 SweepSurplus (Program.lean:2061-2087). DEX admin sweeps protocol surplus S (only `Dex.totalSurplus`;
 * C/I/R/rewards untouched) from the DEX vault to the DEX's pinned `feeVault` token account. At 887ba02 S only grows
 * from resolved-market dust / orphan insurance (insurance of a RESOLVED market that has no LP shares, Program.lean:126-148).
 * Accounts: dex(W), admin(S), mint, vault(W), feeVault(W), tokenProgram. Data (9 B): [20, amount:u64]; amount 0 = all.
 * Rejects with invalidParams (103) when there is nothing to sweep or amount > S.
 * e3e534d: PERMISSIONLESS — `admin` is any signer (the stored DEX admin is ignored); the destination is still the
 * DEX's immutable `feeVault`.
 */
export function sweepSurplus(p: PublicKey, v: VaultAccounts, a: { admin: PublicKey; feeVault: PublicKey; amount?: bigint }) {
  const amount = reqU64("sweepSurplus", "amount", a.amount ?? 0n);
  reqDistinct("sweepSurplus", [["dex", v.dex], ["admin", a.admin], ["mint", v.mint], ["vault", v.vault], ["feeVault", a.feeVault], ["tokenProgram", tok(v)]]);
  const d = data(9, IX.SweepSurplus);
  d.writeBigUInt64LE(amount, 1);
  return ix(p, [w(v.dex), r(a.admin, true), r(v.mint), w(v.vault), w(a.feeVault), r(tok(v))], d);
}

/**
 * op 21 ClaimReward (Program.lean:2089-2121). ONLY the market's immutable `rewardRecipient` may sign (normally the
 * reward-module PDA via CPI — see rewardStartEpoch — but any key the market was created with works). Pays
 * `market.rewardAccrued` from the DEX vault to `destToken`.
 * Accounts: dex(W), market(W), rewardAuth(S), mint, vault(W), destToken(W), tokenProgram. Data (9 B): [21, amount:u64]; 0 = all.
 */
export function claimReward(p: PublicKey, v: VaultAccounts, a: { market: PublicKey; rewardAuth: PublicKey; destToken: PublicKey; amount?: bigint }) {
  const amount = reqU64("claimReward", "amount", a.amount ?? 0n);
  reqDistinct("claimReward", [["dex", v.dex], ["market", a.market], ["rewardAuth", a.rewardAuth], ["mint", v.mint], ["vault", v.vault], ["destToken", a.destToken], ["tokenProgram", tok(v)]]);
  const d = data(9, IX.ClaimReward);
  d.writeBigUInt64LE(amount, 1);
  return ix(p, [w(v.dex), w(a.market), r(a.rewardAuth, true), r(v.mint), w(v.vault), w(a.destToken), r(tok(v))], d);
}

/**
 * op 22 SetPortfolioMatcher (Program.lean:2123-2143). The portfolio OWNER binds an external matcher ctx (e.g. a
 * PropAMM ctx) to their portfolio — after this ANYONE can trade against the portfolio through `tradeWithMatcher`
 * at whatever price that ctx's program quotes, so only bind a ctx whose program AND owner you control/trust.
 * Pass `matcherCtx: null` to revoke (stores the zero key). The owner keeps sole custody of withdrawals.
 * Accounts: portfolio(W), owner(S), [matcherCtx]. Data: [22].
 * NOTE: the program does not validate the ctx account at bind time (any key is stored verbatim).
 */
export function setPortfolioMatcher(p: PublicKey, a: { portfolio: PublicKey; owner: PublicKey; matcherCtx: PublicKey | null }) {
  const keys = [w(a.portfolio), r(a.owner, true)];
  if (a.matcherCtx) {
    if (a.matcherCtx.equals(PublicKey.default)) throw new Error("setPortfolioMatcher: matcherCtx is the zero key; pass matcherCtx: null to unbind");
    reqDistinct("setPortfolioMatcher", [["portfolio", a.portfolio], ["owner", a.owner], ["matcherCtx", a.matcherCtx]]);
    keys.push(r(a.matcherCtx));
  } else {
    if (a.matcherCtx !== null) throw new Error("setPortfolioMatcher: matcherCtx is required (pass null explicitly to unbind)");
    reqDistinct("setPortfolioMatcher", [["portfolio", a.portfolio], ["owner", a.owner]]);
  }
  return ix(p, keys, Buffer.from([IX.SetPortfolioMatcher]));
}

/** One market leg of a `tradeWithMatcher` basket. */
export interface MatcherLeg {
  market: PublicKey;
  /** TRADE_MODE.OPEN (0), CLOSE (1) or NETTED/FLIP (4). Prefer NETTED: it reduces, hands off, opens and flips as needed. */
  mode: number;
  /** OPEN/NETTED: true = taker BUYS (goes long). CLOSE: true = taker currently HOLDS the long it is reducing (i.e. taker SELLS). */
  takerIsLong: boolean;
  /** Max base quantity (E6). The matcher may fill LESS (PropAMM clamps to its maxFillQty); there is no min-fill field. */
  maxQty: bigint;
  /** Worst acceptable exec price (E6): buys fill only at <= limit, sells only at >= limit (else execPriceClamp 130).
   *  0 / omitted = NO limit (the fill is then only bounded by the market's maxMoveBps band around mark). */
  limitPrice?: bigint;
}
/** True when the taker is economically buying on this leg (Program.lean:2282-2283 / Matcher.lean:290). */
export const matcherLegIsBuy = (l: { mode: number; takerIsLong: boolean }) =>
  (l.mode !== TRADE_MODE.CLOSE && l.takerIsLong) || (l.mode === TRADE_MODE.CLOSE && !l.takerIsLong);

/**
 * op 23 TradeWithMatcher (Program.lean:2310-2401). SINGLE-SIGNER taker trade against an LP portfolio whose owner
 * bound `matcherCtx` with `setPortfolioMatcher` — the LP does NOT sign. Core CPIs the matcher program once with all
 * k offers (0 signers, only `matcherCtx` writable), validates the returned (execPrice, fillQty) per leg and settles
 * through the same tradeCore as `trade`.
 *
 * Accounts: dex(W), takerPortfolio(W), taker(S), lpPortfolio(W), matcherProgram, matcherCtx(W), market_0..k-1 (W),
 *           then optional trailing read-only accounts (`extraAccounts`).
 * Data (2 + 18k B): [23, k, (mode:u8, takerIsLong:u8, maxQty:u64, limitPrice:u64) x k].
 *
 * `extraAccounts`: the FIRST one is forwarded read-only to the matcher as its `extraAcc` (Program.lean:2386-2389;
 * ignored by the PropAMM, the LimitMatcher wants the Instructions sysvar there); it must not duplicate an earlier
 * account. Further trailing accounts are ignored at 887ba02.
 *
 * FRESHNESS: every OTHER open leg of the taker AND of the LP must have been refreshed (RefreshLeg) earlier in the
 * same slot — i.e. in the same transaction — or the trade fails with stalePortfolioLeg (122); this includes the
 * second leg of the taker's own basket when unwinding it. Wrap the instruction with `withLegRefresh`.
 */
export function tradeWithMatcher(p: PublicKey, a: {
  dex: PublicKey; takerPortfolio: PublicKey; taker: PublicKey; lpPortfolio: PublicKey;
  matcherProgram: PublicKey; matcherCtx: PublicKey; legs: MatcherLeg[]; extraAccounts?: PublicKey[];
}) {
  const fn = "tradeWithMatcher";
  const k = a.legs?.length ?? 0;
  if (k < 1 || k > MAX_LEGS) throw new RangeError(`${fn}: needs 1..${MAX_LEGS} legs, got ${k}`);
  if (a.matcherProgram.equals(p)) throw new Error(`${fn}: matcherProgram must not be the percolator program itself`);
  const extras = a.extraAccounts ?? [];
  reqDistinct(fn, [
    ["dex", a.dex], ["takerPortfolio", a.takerPortfolio], ["taker", a.taker], ["lpPortfolio", a.lpPortfolio],
    ["matcherProgram", a.matcherProgram], ["matcherCtx", a.matcherCtx],
    ...a.legs.map((l, i): [string, PublicKey] => [`legs[${i}].market`, l.market]),
    ...extras.map((e, i): [string, PublicKey] => [`extraAccounts[${i}]`, e]),
  ]);
  const d = data(2 + 18 * k, IX.TradeWithMatcher);
  d.writeUInt8(k, 1);
  a.legs.forEach((l, i) => {
    if (l.mode !== TRADE_MODE.OPEN && l.mode !== TRADE_MODE.CLOSE && l.mode !== TRADE_MODE.NETTED)
      throw new RangeError(`${fn}: legs[${i}].mode must be 0 (open), 1 (close) or 4 (netted), got ${l.mode}`);
    if (typeof l.takerIsLong !== "boolean") throw new TypeError(`${fn}: legs[${i}].takerIsLong must be a boolean`);
    if (reqU64(fn, `legs[${i}].maxQty`, l.maxQty) === 0n) throw new RangeError(`${fn}: legs[${i}].maxQty must be > 0`);
    const o = 2 + 18 * i;
    d.writeUInt8(l.mode, o);
    d.writeUInt8(l.takerIsLong ? 1 : 0, o + 1);
    d.writeBigUInt64LE(l.maxQty, o + 2);
    d.writeBigUInt64LE(reqU64(fn, `legs[${i}].limitPrice`, l.limitPrice ?? 0n), o + 10);
  });
  return ix(p, [
    w(a.dex), w(a.takerPortfolio), r(a.taker, true), w(a.lpPortfolio), r(a.matcherProgram), w(a.matcherCtx),
    ...a.legs.map((l) => w(l.market)), ...extras.map((e) => r(e)),
  ], d);
}

// ================================================================= PropAMM matcher (Matcher.lean @ 887ba02)
export interface PropAmmParams {
  /** Half-spread in bps of mark, 0..10000. Must exceed the market's tradeFeeBps for the LP to net a profit (the LP pays the trade fee too). */
  halfSpreadBps: bigint;
  /** Extra bps per 1.0 base unit filled: impact = floor(fillQty * impactBps / 1e6). */
  impactBps: bigint;
  /** Per-leg fill cap (E6, > 0). Larger requests are PARTIALLY filled at this size, not rejected. */
  maxFillQty: bigint;
  /** true = every quote fails with matcher.paused (200) — opens AND closes. */
  paused?: boolean;
}
function propAmmParamBytes(fn: string, op: number, len: number, a: PropAmmParams): Buffer {
  reqU64(fn, "halfSpreadBps", a.halfSpreadBps); reqU64(fn, "impactBps", a.impactBps); reqU64(fn, "maxFillQty", a.maxFillQty);
  if (a.halfSpreadBps > BPS_DEN) throw new RangeError(`${fn}: halfSpreadBps must be <= ${BPS_DEN}, got ${a.halfSpreadBps}`);
  if (a.maxFillQty === 0n) throw new RangeError(`${fn}: maxFillQty must be > 0`);
  if (a.paused !== undefined && typeof a.paused !== "boolean") throw new TypeError(`${fn}: paused must be a boolean`);
  const d = data(len, op);
  d.writeUInt8(a.paused ? 1 : 0, 1);
  d.writeBigUInt64LE(a.halfSpreadBps, 4);
  d.writeBigUInt64LE(a.impactBps, 12);
  d.writeBigUInt64LE(a.maxFillQty, 20);
  return d;
}

/**
 * PropAMM op 0 InitPropAmm (Matcher.lean:190-221). `ctx` = fresh zeroed PROP_CTX_SIZE (272 B) account owned by the
 * matcher program. Create it in the SAME transaction: init is first-come (any signer can claim an uninitialized ctx).
 * `allowedMarketIds` = 1..8 `Market.marketId` values (NOT pubkeys; ids are per-DEX, so bind the ctx only to a
 * portfolio of the intended DEX). The allowlist is IMMUTABLE; params/paused are owner-updatable.
 * Accounts: ctx(W), owner(S). Data (28 + 8n B):
 *   [0, paused:u8, n:u8, pad:u8, halfSpreadBps:u64 @4, impactBps:u64 @12, maxFillQty:u64 @20, marketId_i:u64 @28+8i].
 */
export function propAmmInit(m: PublicKey, a: { ctx: PublicKey; owner: PublicKey; allowedMarketIds: bigint[] } & PropAmmParams) {
  const fn = "propAmmInit";
  const n = a.allowedMarketIds?.length ?? 0;
  if (n < 1 || n > MAX_LEGS) throw new RangeError(`${fn}: allowedMarketIds needs 1..${MAX_LEGS} market ids, got ${n}`);
  reqDistinct(fn, [["ctx", a.ctx], ["owner", a.owner]]);
  const d = propAmmParamBytes(fn, PROP_AMM_IX.Init, 28 + 8 * n, a);
  d.writeUInt8(n, 2);
  const seen = new Set<bigint>();
  a.allowedMarketIds.forEach((id, i) => {
    if (reqU64(fn, `allowedMarketIds[${i}]`, id) === 0n) throw new RangeError(`${fn}: allowedMarketIds[${i}] must be > 0 (market ids start at 1)`);
    if (seen.has(id)) throw new Error(`${fn}: duplicate market id ${id} in allowedMarketIds`);
    seen.add(id);
    d.writeBigUInt64LE(id, 28 + 8 * i);
  });
  return ix(m, [w(a.ctx), r(a.owner, true)], d);
}

/**
 * PropAMM op 1 UpdatePropAmm (Matcher.lean:223-244). Owner-gated (ownerMismatch 111 otherwise): replaces
 * halfSpreadBps / impactBps / maxFillQty / paused. ALL four are overwritten — pass the current values for the ones
 * you are not changing (`paused` defaults to false = quoting). The market allowlist cannot be changed.
 * Accounts: ctx(W), owner(S). Data (28 B): [1, paused:u8, pad:u16, halfSpreadBps:u64 @4, impactBps:u64 @12, maxFillQty:u64 @20].
 */
export function propAmmUpdate(m: PublicKey, a: { ctx: PublicKey; owner: PublicKey } & PropAmmParams) {
  reqDistinct("propAmmUpdate", [["ctx", a.ctx], ["owner", a.owner]]);
  return ix(m, [w(a.ctx), r(a.owner, true)], propAmmParamBytes("propAmmUpdate", PROP_AMM_IX.Update, 28, a));
}

/** One offer of a raw PropAmmQuote request (what core serializes per leg, Program.lean:2243-2250; header 2371-2375). */
export interface PropAmmOffer {
  mode: number; takerIsLong: boolean; marketId: bigint; maxQty: bigint; limitPrice?: bigint;
  markPrice: bigint; maxMoveBps: bigint; isRamping?: boolean;
  /** v2 OracleAmm only: the market has an ADL haircut — the a603814 core then sends isRamping = 2 (bit 1; 1ec11db..d5d3ee7 sent 3). */
  adlActive?: boolean;
}
/**
 * PropAMM op 2 PropAmmQuote (Matcher.lean:310-337) — the RAW 0-signer entrypoint core CPIs into. It is
 * permissionless (no signer, no caller check), so it can be SIMULATED as a quote/inspection call: after
 * simulation the ctx holds [MRET, status 0, seq, (execPrice, fillQty) x k] (decode with parsePropAmmCtx).
 * Sending it for real only overwrites the ctx header/quote slots; proven harmless on devnet (a stranger set
 * seq = 2^64-1 and the next real fill still settled: core re-quotes with seq = preSeq + 1, wrapping, and never
 * trusts stale slots). For an off-chain answer without any RPC use `propAmmQuote` in parsers.ts.
 * Accounts: ctx(W). Data (32 + 48k B): [2, k, pad6, lpCapital:u64 @8, slot:u64 @16, seq:u64 @24,
 *   (mode:u8, takerIsLong:u8, isRamping:u8, pad5, marketId:u64, maxQty:u64, limitPrice:u64, markPrice:u64, maxMoveBps:u64) x k].
 */
export function propAmmQuoteIx(m: PublicKey, a: { ctx: PublicKey; offers: PropAmmOffer[]; seq: bigint; lpCapital?: bigint; slot?: bigint }) {
  const fn = "propAmmQuoteIx";
  const k = a.offers?.length ?? 0;
  if (k < 1 || k > MAX_LEGS) throw new RangeError(`${fn}: needs 1..${MAX_LEGS} offers, got ${k}`);
  const d = data(32 + 48 * k, PROP_AMM_IX.Quote);
  d.writeUInt8(k, 1);
  d.writeBigUInt64LE(reqU64(fn, "lpCapital", a.lpCapital ?? 0n), 8);
  d.writeBigUInt64LE(reqU64(fn, "slot", a.slot ?? 0n), 16);
  d.writeBigUInt64LE(reqU64(fn, "seq", a.seq), 24);
  a.offers.forEach((o, i) => {
    if (o.mode !== TRADE_MODE.OPEN && o.mode !== TRADE_MODE.CLOSE && o.mode !== TRADE_MODE.NETTED)
      throw new RangeError(`${fn}: offers[${i}].mode must be 0, 1 or 4, got ${o.mode}`);
    if (reqU64(fn, `offers[${i}].maxQty`, o.maxQty) === 0n) throw new RangeError(`${fn}: offers[${i}].maxQty must be > 0`);
    if (reqU64(fn, `offers[${i}].markPrice`, o.markPrice) === 0n) throw new RangeError(`${fn}: offers[${i}].markPrice must be > 0`);
    const b = 32 + 48 * i;
    d.writeUInt8(o.mode, b);
    d.writeUInt8(o.takerIsLong ? 1 : 0, b + 1);
    d.writeUInt8(o.adlActive ? 2 : o.isRamping ? 1 : 0, b + 2);   // a603814 core: 2 = ADL active, else 0 (no ramp cooldown; `isRamping` 1 is the r4 / PropAMM value)
    d.writeBigUInt64LE(reqU64(fn, `offers[${i}].marketId`, o.marketId), b + 8);
    d.writeBigUInt64LE(o.maxQty, b + 16);
    d.writeBigUInt64LE(reqU64(fn, `offers[${i}].limitPrice`, o.limitPrice ?? 0n), b + 24);
    d.writeBigUInt64LE(o.markPrice, b + 32);
    d.writeBigUInt64LE(reqU64(fn, `offers[${i}].maxMoveBps`, o.maxMoveBps), b + 40);
  });
  return ix(m, [w(a.ctx)], d);
}

// ================================================================= OracleAmmMatcher (OracleAmmMatcher.lean @ 3faf5b3)
/** Global (owner-updatable) OracleAmm quoting parameters. On-chain guard (103): reduceSpreadBps <= baseSpreadBps <= 10000,
 *  crossBetaBps <= baseSpreadBps, maxSkewBps + crossBetaBps <= baseSpreadBps + reduceSpreadBps (non-negative round-trip EV),
 *  impactBps / quadImpactBps / toxicFlowMaxBps <= 10000, basisSurchargeBps / volMultBps / confMultBps / maxUtilBps <= 50000. */
export interface OracleAmmParams {
  /** Half-spread (bps of the worst-of-two reference) on fills that INCREASE the AMM's inventory. */
  baseSpreadBps: bigint;
  /** Half-spread on fills that REDUCE the AMM's inventory (always on, even paused / ramping). */
  reduceSpreadBps: bigint;
  /** Max inventory skew (bps) reached at |inventory| == maxInvQty. */
  maxSkewBps: bigint;
  /** Extra bps at |postInventory| == maxInvQty (linear in postInv / maxInvQty). */
  impactBps: bigint;
  /** Feed-confidence multiplier in bps (10000 = 1.0x conf added to asks / subtracted from bids). */
  confMultBps: bigint;
  /** Portfolio-wide notional cap in bps of LP equity (capital + totalLockedMm), SPLIT evenly over the allowed markets; 0 = off. */
  maxUtilBps: bigint;
  /** true = inventory-increasing fills fail with oracleAmm.paused (600); reducing fills still quote. */
  paused?: boolean;
  // ---- EV+ extras (3faf5b3); every one defaults to 0 = off and only ever WIDENS inventory-increasing quotes
  //      (crossBeta can also tighten a cross-hedging fill by up to crossBetaBps).
  /** Max cross-asset skew (bps, u16): markets sharing a non-zero `corrGroup` pay up to +crossBeta for adding same-direction
   *  risk and get up to -crossBeta for hedging it (scaled by the group's net lockedMm vs 5% of LP equity). */
  crossBetaBps?: number;
  /** Cap (bps, u16) of the toxic-flow surcharge on the side takers have been hitting, and of the realized-vol pad. */
  toxicFlowMaxBps?: number;
  /** Multiplier (bps, u16; 10000 = 1x) on the |mark - feed| / feed gap added as a surcharge. */
  basisSurchargeBps?: number;
  /** Quadratic inventory impact (bps, u16) at |postInventory| == maxInvQty: (postInv / maxInv)^2 * quadImpactBps. */
  quadImpactBps?: number;
  /** Multiplier (bps, u16; 10000 = 1x) on the realized-vol EWMA (bps of feed move between quotes). */
  volMultBps?: number;
  /** Decay horizon in slots (u16) of the vol / toxic-flow EWMAs; 0 turns BOTH adaptive surcharges off (stateless quotes). */
  ewmaDecaySlots?: number;
}
/** One IMMUTABLE market slot of an OracleAmm ctx. */
export interface OracleAmmMarketSpec {
  marketId: bigint;
  /** Pinned feed ACCOUNT (its key and its owner program are stored at init). */
  feed: PublicKey;
  /** FEED_TYPE: 0 Custom FEED, 1 Pyth PriceUpdateV2, 2 Chainlink OCR2, 3 Switchboard. */
  feedType: number;
  /** Optional 32-byte Pyth feed id to pin (sets flags bit 0). */
  feedId?: Buffer;
  /** IMMUTABLE correlation group (u8): 0 = independent; markets with the same non-zero group share the cross-beta skew. */
  corrGroup?: number;
  /** b8208ca: the percolator Market ACCOUNT of `marketId` (the program reads its immutable tradeFeeBps from it and
   *  checks owner == percolator, marketId match). Required together with `percolator` on oracleAmmInit for a 1,744 B ctx. */
  market?: PublicKey;
  /** e3e534d: the market's OracleAdapter cfg account. Give it on EVERY market to build the e3e534d InitOracleAmm
   *  (accounts become ctx(W,S), payer, percolator, then (feed_i, market_i, adapterCfg_i) triples). The program checks
   *  sha256 PDA("orac", adapterCfg) == Market.oracleAuth and that feed / feedType / feed owner (and the pinned feedId)
   *  equal the adapter cfg's — i.e. the AMM can only read THE SAME feed that drives the market's mark. */
  adapterCfg?: PublicKey;
  /** Hard cap on |inventory| in this market (base E6, > 0). Owner-updatable (frozen at e3e534d). */
  maxInvQty: bigint;
  /** Max fill per trade in this market (base E6, > 0); larger requests are partially filled. Owner-updatable. */
  maxFillQty: bigint;
  /** Feed freshness bound: SLOTS for Custom/Chainlink/Switchboard, SECONDS for Pyth (>= 1). IMMUTABLE. */
  maxFeedAge: bigint;
  /** Max feed conf/price in bps (<= 10000). IMMUTABLE. */
  maxConfBps: bigint;
}
function oracleAmmHeader(fn: string, op: number, len: number, a: OracleAmmParams): Buffer {
  for (const k of ["baseSpreadBps", "reduceSpreadBps", "maxSkewBps", "impactBps", "confMultBps", "maxUtilBps"] as const) reqU64(fn, k, a[k]);
  if (a.baseSpreadBps > BPS_DEN) throw new RangeError(`${fn}: baseSpreadBps must be <= ${BPS_DEN}`);
  if (a.reduceSpreadBps > a.baseSpreadBps) throw new RangeError(`${fn}: reduceSpreadBps (${a.reduceSpreadBps}) must be <= baseSpreadBps (${a.baseSpreadBps})`);
  const u16 = (k: "crossBetaBps" | "toxicFlowMaxBps" | "basisSurchargeBps" | "quadImpactBps" | "volMultBps" | "ewmaDecaySlots", max: number) => {
    const v = a[k] ?? 0;
    if (!Number.isInteger(v) || v < 0 || v > max) throw new RangeError(`${fn}: ${k} must be an integer in 0..${max}, got ${v}`);
    return v;
  };
  const cross = BigInt(u16("crossBetaBps", 10_000));
  if (cross > a.baseSpreadBps) throw new RangeError(`${fn}: crossBetaBps (${cross}) must be <= baseSpreadBps (${a.baseSpreadBps})`);
  if (a.maxSkewBps + cross > a.baseSpreadBps + a.reduceSpreadBps || a.maxSkewBps > BPS_DEN)
    throw new RangeError(`${fn}: maxSkewBps + crossBetaBps (${a.maxSkewBps + cross}) must be <= baseSpreadBps + reduceSpreadBps (${a.baseSpreadBps + a.reduceSpreadBps})`);
  if (a.impactBps > BPS_DEN) throw new RangeError(`${fn}: impactBps must be <= ${BPS_DEN}`);
  if (a.confMultBps > ORACLE_AMM_MAX_CONF_MULT_BPS) throw new RangeError(`${fn}: confMultBps must be <= ${ORACLE_AMM_MAX_CONF_MULT_BPS}`);
  if (a.maxUtilBps > ORACLE_AMM_MAX_UTIL_BPS) throw new RangeError(`${fn}: maxUtilBps must be <= ${ORACLE_AMM_MAX_UTIL_BPS}`);
  if (a.paused !== undefined && typeof a.paused !== "boolean") throw new TypeError(`${fn}: paused must be a boolean`);
  const d = data(len, op);
  d.writeUInt8(a.paused ? 1 : 0, 1);
  d.writeBigUInt64LE(a.baseSpreadBps, 4);
  d.writeBigUInt64LE(a.reduceSpreadBps, 12);
  d.writeBigUInt64LE(a.maxSkewBps, 20);
  d.writeBigUInt64LE(a.impactBps, 28);
  d.writeBigUInt64LE(a.confMultBps, 36);
  d.writeBigUInt64LE(a.maxUtilBps, 44);
  d.writeUInt16LE(Number(cross), 52);
  d.writeUInt16LE(u16("toxicFlowMaxBps", 10_000), 54);
  d.writeUInt16LE(u16("basisSurchargeBps", 50_000), 56);
  d.writeUInt16LE(u16("quadImpactBps", 10_000), 58);
  d.writeUInt16LE(u16("volMultBps", 50_000), 60);
  d.writeUInt16LE(u16("ewmaDecaySlots", 0xffff), 62);
  return d;
}

/**
 * OracleAmm op 0 InitOracleAmm (b8208ca OracleAmmMatcher.lean:615-700). `ctx` = fresh zeroed ORACLE_AMM_CTX_SIZE (1,744 B;
 * 1,584 B = ORACLE_AMM_CTX_SIZE_V1 for a 3faf5b3 program)
 * account owned by the OracleAmmMatcher program — create it in the SAME transaction (init is first-come).
 * `markets` = 1..8 slots; the market-id allowlist and each slot's feed binding (type, account key, account OWNER as
 * it is at init time, maxFeedAge, maxConfBps, feedId) and corrGroup are IMMUTABLE.
 * Accounts (b8208ca): ctx(W), owner(S), percolator program, then per market (feed_i, market_i) — the program copies
 *   Market.tradeFeeBps into the slot (IMMUTABLE) and adds it on top of every inventory-increasing quote.
 * Accounts (3faf5b3): ctx(W), owner(S), feed_0..feed_{n-1}.
 * Data (64 + 80n B, both layouts): [0, paused, n, pad, baseSpreadBps@4, reduceSpreadBps@12, maxSkewBps@20, impactBps@28, confMultBps@36,
 *   maxUtilBps@44, crossBetaBps:u16@52, toxicFlowMaxBps:u16@54, basisSurchargeBps:u16@56, quadImpactBps:u16@58, volMultBps:u16@60,
 *   ewmaDecaySlots:u16@62, then per market @64+80i: feedType:u8, flags:u8, corrGroup:u8, pad5, marketId, maxInvQty, maxFillQty,
 *   maxFeedAge, maxConfBps, feedId:32].
 */
export function oracleAmmInit(m: PublicKey, a: {
  ctx: PublicKey; owner: PublicKey; markets: OracleAmmMarketSpec[];
  /** b8208ca (1,744 B ctx): the percolator program id — pinned in the ctx (the LP portfolio must be owned by it) and used
   *  to authenticate each market account. Accounts become ctx(W), owner(S), percolator, then (feed_i, market_i) pairs.
   *  Omit ONLY for a 3faf5b3 program (1,584 B ctx; accounts ctx, owner, feed_i). */
  percolator?: PublicKey;
  /** v2 @ 08abab6 (#30): the LP portfolio the ctx will quote for, account 1 of the e3e534d-form InitOracleAmm (where
   *  earlier matchers read an unused "payer"). Its KEY is pinned at ctx @80 (non-zero, 103) — the account need not
   *  exist yet. REQUIRED for an 08abab6 matcher: without it account 1 is `owner` and the ctx is pinned to that wallet,
   *  i.e. dead. Leave unset for 06b4f17 and r4. */
  lpPortfolio?: PublicKey;
} & OracleAmmParams) {
  const fn = "oracleAmmInit";
  if (a.percolator) {
    if (a.percolator.equals(m)) throw new Error(`${fn}: percolator must not be the matcher program itself`);
    a.markets?.forEach((s, i) => { if (!s.market) throw new Error(`${fn}: markets[${i}].market (the Market account) is required with percolator (b8208ca layout)`); });
  } else if (a.markets?.some((s) => s.market)) throw new Error(`${fn}: markets[].market given without percolator — pass percolator for the b8208ca layout`);
  const n = a.markets?.length ?? 0;
  if (n < 1 || n > MAX_LEGS) throw new RangeError(`${fn}: needs 1..${MAX_LEGS} markets, got ${n}`);
  reqDistinct(fn, [["ctx", a.ctx], ["owner", a.owner], ...a.markets.map((s, i): [string, PublicKey] => [`markets[${i}].feed`, s.feed])]);
  const d = oracleAmmHeader(fn, ORACLE_AMM_IX.Init, ORACLE_AMM_HEADER_LEN + ORACLE_AMM_DESC_LEN * n, a);
  d.writeUInt8(n, 2);
  const seen = new Set<bigint>();
  a.markets.forEach((s, i) => {
    const o = ORACLE_AMM_HEADER_LEN + ORACLE_AMM_DESC_LEN * i, what = `markets[${i}]`;
    const grp = s.corrGroup ?? 0;
    if (!Number.isInteger(grp) || grp < 0 || grp > 255) throw new RangeError(`${fn}: ${what}.corrGroup must be 0..255`);
    if (!Number.isInteger(s.feedType) || s.feedType < FEED_TYPE.CUSTOM || s.feedType > FEED_TYPE.SWITCHBOARD) throw new RangeError(`${fn}: ${what}.feedType must be 0..3`);
    if (reqU64(fn, `${what}.marketId`, s.marketId) === 0n) throw new RangeError(`${fn}: ${what}.marketId must be > 0`);
    if (seen.has(s.marketId)) throw new Error(`${fn}: duplicate market id ${s.marketId}`);
    seen.add(s.marketId);
    if (reqU64(fn, `${what}.maxInvQty`, s.maxInvQty) === 0n || reqU64(fn, `${what}.maxFillQty`, s.maxFillQty) === 0n) throw new RangeError(`${fn}: ${what}.maxInvQty and maxFillQty must be > 0`);
    if (reqU64(fn, `${what}.maxFeedAge`, s.maxFeedAge) < 1n) throw new RangeError(`${fn}: ${what}.maxFeedAge must be >= 1`);
    if (reqU64(fn, `${what}.maxConfBps`, s.maxConfBps) > BPS_DEN) throw new RangeError(`${fn}: ${what}.maxConfBps must be <= ${BPS_DEN}`);
    if (s.feedId && s.feedId.length !== 32) throw new Error(`${fn}: ${what}.feedId must be 32 bytes`);
    d.writeUInt8(s.feedType, o);
    d.writeUInt8(s.feedId ? 1 : 0, o + 1);
    d.writeUInt8(grp, o + 2);
    d.writeBigUInt64LE(s.marketId, o + 8);
    d.writeBigUInt64LE(s.maxInvQty, o + 16);
    d.writeBigUInt64LE(s.maxFillQty, o + 24);
    d.writeBigUInt64LE(s.maxFeedAge, o + 32);
    d.writeBigUInt64LE(s.maxConfBps, o + 40);
    if (s.feedId) s.feedId.copy(d, o + 48);
  });
  if (a.percolator) {
    reqDistinct(fn, [["ctx", a.ctx], ["owner", a.owner], ["percolator", a.percolator],
      ...a.markets.flatMap((s, i): [string, PublicKey][] => [[`markets[${i}].feed`, s.feed], [`markets[${i}].market`, s.market!]])]);
    const withAdp = a.markets.filter((s) => s.adapterCfg).length;
    if (withAdp > 0) {
      // e3e534d: ctx signs (no owner is stored — the ctx is immutable from birth), (feed, market, adapterCfg) triples, tighter bounds
      if (withAdp !== n) throw new Error(`${fn}: adapterCfg must be given on every market or on none (e3e534d layout)`);
      if (a.baseSpreadBps < 1n) throw new RangeError(`${fn}: e3e534d needs baseSpreadBps >= 1`);
      if (a.confMultBps < BPS_DEN) throw new RangeError(`${fn}: e3e534d needs confMultBps >= ${BPS_DEN}`);
      if (a.maxUtilBps < 1n || a.maxUtilBps > 20_000n) throw new RangeError(`${fn}: e3e534d needs maxUtilBps in 1..20000`);
      a.markets.forEach((s, i) => {
        if (s.maxFeedAge > 300n) throw new RangeError(`${fn}: e3e534d needs markets[${i}].maxFeedAge <= 300`);
        if (s.maxConfBps > 500n) throw new RangeError(`${fn}: e3e534d needs markets[${i}].maxConfBps <= 500`);
      });
      reqDistinct(fn, [["ctx", a.ctx], ...a.markets.map((s, i): [string, PublicKey] => [`markets[${i}].adapterCfg`, s.adapterCfg!])]);
      if (a.lpPortfolio) reqDistinct(fn, [["ctx", a.ctx], ["lpPortfolio", a.lpPortfolio], ["percolator", a.percolator]]);
      return ix(m, [w(a.ctx, true), r(a.lpPortfolio ?? a.owner), r(a.percolator), ...a.markets.flatMap((s) => [r(s.feed), r(s.market!), r(s.adapterCfg!)])], d);
    }
    return ix(m, [w(a.ctx), r(a.owner, true), r(a.percolator), ...a.markets.flatMap((s) => [r(s.feed), r(s.market!)])], d);
  }
  return ix(m, [w(a.ctx), r(a.owner, true), ...a.markets.map((s) => r(s.feed))], d);
}

/**
 * OracleAmm op 1 UpdateOracleAmm (OracleAmmMatcher.lean:644-712). Owner-gated (111; 102 once the owner is burned).
 * Overwrites ALL twelve global params + paused — pass the current values for the ones you keep (an omitted EV+ extra
 * is written as 0 = off). With `slot` it also replaces that market slot's maxInvQty / maxFillQty (80 B form).
 * Allowlist, feed bindings and corrGroup cannot change.
 * Accounts: ctx(W), owner(S). Data: [1, paused, slotIdx, updateSlotFlag, 6 x u64 @4.., 6 x u16 @52.., (maxInvQty@64, maxFillQty@72)].
 * @deprecated DEAD at e3e534d: fails 102 for everyone — spreads, caps and the pause flag of an existing ctx are frozen
 * forever (ctx bytes 144..176 are ignored padding). To change anything: create a NEW ctx and re-bind the LP portfolio.
 */
export function oracleAmmUpdate(m: PublicKey, a: { ctx: PublicKey; owner: PublicKey; slot?: { index: number; maxInvQty: bigint; maxFillQty: bigint } } & OracleAmmParams) {
  const fn = "oracleAmmUpdate";
  reqDistinct(fn, [["ctx", a.ctx], ["owner", a.owner]]);
  const d = oracleAmmHeader(fn, ORACLE_AMM_IX.Update, a.slot ? ORACLE_AMM_HEADER_LEN + 16 : ORACLE_AMM_HEADER_LEN, a);
  if (a.slot) {
    if (!Number.isInteger(a.slot.index) || a.slot.index < 0 || a.slot.index >= MAX_LEGS) throw new RangeError(`${fn}: slot.index must be 0..${MAX_LEGS - 1}`);
    if (reqU64(fn, "slot.maxInvQty", a.slot.maxInvQty) === 0n || reqU64(fn, "slot.maxFillQty", a.slot.maxFillQty) === 0n) throw new RangeError(`${fn}: slot.maxInvQty and maxFillQty must be > 0`);
    d.writeUInt8(a.slot.index, 2);
    d.writeUInt8(1, 3);
    d.writeBigUInt64LE(a.slot.maxInvQty, ORACLE_AMM_HEADER_LEN);
    d.writeBigUInt64LE(a.slot.maxFillQty, ORACLE_AMM_HEADER_LEN + 8);
  }
  return ix(m, [w(a.ctx), r(a.owner, true)], d);
}

/** OracleAmm op 3 BurnAmmOwner (OracleAmmMatcher.lean:985-998): IRREVERSIBLY zeroes the ctx owner — every parameter
 *  (incl. paused) is frozen forever. Accounts: ctx(W), owner(S). Data: [3].
 *  @deprecated DEAD at e3e534d (102): every ctx is ownerless there; run it BEFORE that upgrade if the zero bytes matter. */
export function oracleAmmBurnOwner(m: PublicKey, a: { ctx: PublicKey; owner: PublicKey }) {
  reqDistinct("oracleAmmBurnOwner", [["ctx", a.ctx], ["owner", a.owner]]);
  return ix(m, [w(a.ctx), r(a.owner, true)], Buffer.from([ORACLE_AMM_IX.BurnOwner]));
}

/**
 * OracleAmm op 2 OracleAmmQuote (OracleAmmMatcher.lean:714-981) — the RAW 0-signer entrypoint core CPIs into with
 * [ctx(W), feed(R), lpPortfolio(R)] and exactly ONE offer (k must be 1, else 103). Permissionless, so it can be
 * SIMULATED as a live quote: after simulation the ctx holds (execPrice, fillQty) in quote slot 0 (parseOracleAmmCtx).
 * NOTE: it is permissionless ON-CHAIN too — a direct call rewrites the quote slots AND (when ewmaDecaySlots > 0, up to
 * the 217e27a / ba9b7d8 matchers) the market slot's adaptive vol / toxic-flow EWMA state, without any trade happening.
 * v2 @ 1ec11db: the adaptive state is written only when the LP's real inventory changed since the last write, so a
 * direct call can at most apply a fill that already happened (see oracleAmmQuote); offer.adlActive -> isRamping 3.
 * `feed` must be the ctx's pinned feed account for the offer's market (302) and `lpPortfolio` must be bound to `ctx` (605).
 * For an off-chain answer use `oracleAmmQuote` in parsers.ts. Data layout = PropAmmQuote's (32 + 48 B).
 */
export function oracleAmmQuoteIx(m: PublicKey, a: { ctx: PublicKey; feed: PublicKey; lpPortfolio: PublicKey; offer: PropAmmOffer; seq: bigint; lpCapital?: bigint; slot?: bigint }) {
  reqDistinct("oracleAmmQuoteIx", [["ctx", a.ctx], ["feed", a.feed], ["lpPortfolio", a.lpPortfolio]]);
  const q = propAmmQuoteIx(m, { ctx: a.ctx, offers: [a.offer], seq: a.seq, lpCapital: a.lpCapital, slot: a.slot });
  const d = Buffer.from(q.data);
  d.writeUInt8(ORACLE_AMM_IX.Quote, 0);
  return ix(m, [w(a.ctx), r(a.feed), r(a.lpPortfolio)], d);
}

// ================================================================= Custom FEED writer (lean-devnet/mock-feed program)
/**
 * Write a Custom "FEED" (32 B: magic, price E6, conf E6, publishSlot) through the feed-owner program. The account is
 * CUSTOM_FEED_ACCOUNT_SIZE (64 B) and owned by `feedProgram`; bytes 32..64 hold the authority, claimed by the FIRST
 * write — so create the account and send the first write in the SAME transaction. Later writes need the same signer.
 * `publishSlot` must be <= the slot the consumer reads it in (a future slot reads as stale 300), so pass a recent
 * confirmed slot. Accounts: feed(W), authority(S). Data (32 B): [FEED:u32, pad4, price:u64, conf:u64, publishSlot:u64].
 */
export function customFeedWrite(feedProgram: PublicKey, a: { feed: PublicKey; authority: PublicKey; price: bigint; conf?: bigint; publishSlot: bigint }) {
  const fn = "customFeedWrite";
  reqDistinct(fn, [["feed", a.feed], ["authority", a.authority]]);
  if (reqU64(fn, "price", a.price) === 0n) throw new RangeError(`${fn}: price must be > 0`);
  const d = Buffer.alloc(32);
  d.writeUInt32LE(MAGIC.FEED, 0);
  d.writeBigUInt64LE(a.price, 8);
  d.writeBigUInt64LE(reqU64(fn, "conf", a.conf ?? 0n), 16);
  d.writeBigUInt64LE(reqU64(fn, "publishSlot", a.publishSlot), 24);
  return ix(feedProgram, [w(a.feed), r(a.authority, true)], d);
}

// ================================================================= LEGACY passive matcher (pre-PropAMM, 160-byte config)
// The matcher program deployed at 887ba02 (devnet 2HQtUr...; per the manifests mainnet r4 runs the same source) is the PropAMM above: its op 0/1 take
// exactly [ctx, owner] and op 2 is the 0-signer quote, so the four builders below no longer match ANY deployed
// program. They are kept only so old imports keep compiling.
/** @deprecated LEGACY (pre-PropAMM) — does not match the 887ba02 matcher. Use `propAmmInit` + `setPortfolioMatcher`.
 *  matcher op 0. `cfg` = fresh MATCHER_CFG_SIZE account owned by the matcher; `lpPortfolio` = fresh PORTFOLIO_SIZE account owned by percolator. */
export function matcherInit(m: PublicKey, a: {
  cfg: PublicKey; owner: PublicKey; dex: PublicKey; lpPortfolio: PublicKey; percolator: PublicKey;
  market: PublicKey; // e1e4404: MatcherConfig pins the Market it may fill against
  halfSpreadBps: bigint; impactBps: bigint; maxFillQty: bigint;
}) {
  const [lpAuth, bump] = deriveLpAuth(m, a.cfg);
  const d = data(28, MATCHER_IX.Init);
  d.writeUInt8(bump, 1);
  d.writeBigUInt64LE(a.halfSpreadBps, 4);
  d.writeBigUInt64LE(a.impactBps, 12);
  d.writeBigUInt64LE(a.maxFillQty, 20);
  return ix(m, [w(a.cfg), r(a.owner, true), w(a.dex), w(a.lpPortfolio), r(lpAuth), r(a.percolator), r(a.market)], d);
}

/** @deprecated LEGACY (pre-PropAMM) — use `propAmmUpdate`. matcher op 1. */
export function matcherUpdate(m: PublicKey, a: { cfg: PublicKey; owner: PublicKey; paused: boolean; halfSpreadBps: bigint; impactBps: bigint; maxFillQty: bigint }) {
  const d = data(28, MATCHER_IX.Update);
  d.writeUInt8(a.paused ? 1 : 0, 1);
  d.writeBigUInt64LE(a.halfSpreadBps, 4);
  d.writeBigUInt64LE(a.impactBps, 12);
  d.writeBigUInt64LE(a.maxFillQty, 20);
  return ix(m, [w(a.cfg), r(a.owner, true)], d);
}

/** @deprecated LEGACY (pre-PropAMM) — use core `tradeWithMatcher`. matcher op 2. Single-signer taker fill against the LP portfolio. mode OPEN/CLOSE; limitPrice is the worst acceptable price. */
export function matcherFill(m: PublicKey, a: {
  cfg: PublicKey; dex: PublicKey; market: PublicKey; lpPortfolio: PublicKey;
  takerPortfolio: PublicKey; taker: PublicKey; percolator: PublicKey;
  mode: number; takerIsLong: boolean; qty: bigint; limitPrice: bigint;
}) {
  const [lpAuth] = deriveLpAuth(m, a.cfg);
  const d = data(19, MATCHER_IX.Fill);
  d.writeUInt8(a.mode, 1);
  d.writeUInt8(a.takerIsLong ? 1 : 0, 2);
  d.writeBigUInt64LE(a.qty, 3);
  d.writeBigUInt64LE(a.limitPrice, 11);
  return ix(m, [
    r(a.cfg), w(a.dex), w(a.market), w(a.lpPortfolio), r(lpAuth), w(a.takerPortfolio), r(a.taker, true), r(a.percolator),
  ], d);
}

/** @deprecated LEGACY (pre-PropAMM) — the LP owner now holds the portfolio directly: use `withdrawCollateral`.
 *  matcher op 3. LP owner withdraws from the PDA-owned LP portfolio. */
export function matcherWithdrawLp(m: PublicKey, v: VaultAccounts, a: { cfg: PublicKey; owner: PublicKey; lpPortfolio: PublicKey; destToken: PublicKey; percolator: PublicKey; amount: bigint }) {
  const [lpAuth] = deriveLpAuth(m, a.cfg);
  const d = data(9, MATCHER_IX.WithdrawLp);
  d.writeBigUInt64LE(a.amount, 1);
  return ix(m, [
    r(a.cfg), r(a.owner, true), w(v.dex), w(a.lpPortfolio), r(lpAuth), w(a.destToken), r(v.mint), w(v.vault), r(tok(v)), r(a.percolator),
  ], d);
}

// ================================================================= oracle adapter
/**
 * adapter op 0 (f2b8b11). `cfg` = fresh ADAPTER_CFG_SIZE account owned by the adapter.
 * Create the market with oracleAuth = deriveOracleAuth(adapter, cfg). `feedType`:
 * 0=Custom FEED, 1=Pyth PriceUpdateV2, 2=Chainlink OCR2, 3=Switchboard. For a 2-leg
 * composite (base/quote, e.g. STOXX/SOL) pass `quoteFeed`/`quoteFeedType`. Optional
 * 32-byte `feedId`/`quoteFeedId` pin Pyth feed ids. maxFeedAge is seconds for Pyth,
 * slots otherwise. The feed account owner(s) are pinned at init.
 */
export function adapterInit(o: PublicKey, a: {
  cfg: PublicKey; admin: PublicKey; percolator: PublicKey; market: PublicKey; feed: PublicKey;
  feedType: number; maxFeedAge: bigint; maxConfBps: bigint; fundingBpsPerStep: bigint;
  feedId?: Buffer; quoteFeed?: PublicKey; quoteFeedType?: number; quoteFeedId?: Buffer;
  /** e3e534d: the CFG account must sign InitAdapter (create it in the same transaction with its keypair); `admin` is
   *  only a payer slot there (not checked against the market, not stored: adapters are adminless from birth and the
   *  market only needs a non-zero oracleAuth). Leave unset for a 9431d62-or-older adapter (market admin signs). */
  cfgSigns?: boolean;
}) {
  // size: 28 base; +32 if feedId (pins base); +32 more if quoteFeedId
  if (a.quoteFeedId && !a.feedId) {
    throw new Error("adapterInit: quoteFeedId requires feedId (cannot leave base feedId all-zero)");
  }
  // The program only pins quoteFeedId inside the composite branch (6th account present); without a
  // quoteFeed account it would be silently dropped and the adapter would be a single-leg feed.
  if (a.quoteFeedId && !a.quoteFeed) {
    throw new Error("adapterInit: quoteFeedId requires quoteFeed (a quote feed id is only meaningful for a 2-leg composite adapter)");
  }
  if (a.feedId && a.feedId.length !== 32) throw new Error("feedId must be 32 bytes");
  if (a.quoteFeedId && a.quoteFeedId.length !== 32) throw new Error("quoteFeedId must be 32 bytes");
  const [, bump] = deriveOracleAuth(o, a.cfg);
  let len = 28;
  if (a.feedId) len = 60;
  if (a.quoteFeedId) len = 92;
  const d = data(len, ADAPTER_IX.Init);
  d.writeUInt8(bump, 1);
  d.writeUInt8(a.feedType, 2);
  d.writeUInt8(a.quoteFeedType ?? 0, 3);
  d.writeBigUInt64LE(a.maxFeedAge, 4);
  d.writeBigUInt64LE(a.maxConfBps, 12);
  d.writeBigUInt64LE(a.fundingBpsPerStep, 20);
  if (a.feedId) a.feedId.copy(d, 28);
  if (a.quoteFeedId) a.quoteFeedId.copy(d, 60);
  const keys = [w(a.cfg, !!a.cfgSigns), r(a.admin, !a.cfgSigns), r(a.percolator), r(a.market), r(a.feed)];
  if (a.quoteFeed) keys.push(r(a.quoteFeed)); // n>=6 → FLAG_HAS_QUOTE
  return ix(o, keys, d);
}

/** adapter op 1 (f2b8b11). Permissionless crank: feed(s) → clamped UpdateOracle CPI. Pass `quoteFeed` for a composite adapter. */
export function adapterCrank(o: PublicKey, a: { cfg: PublicKey; market: PublicKey; feed: PublicKey; percolator: PublicKey; quoteFeed?: PublicKey }) {
  const [oracAuth] = deriveOracleAuth(o, a.cfg);
  // cfg is writable: with EWMA enabled the crank updates ewmaPrice/lastEwmaSlot on it.
  const keys = [w(a.cfg), w(a.market), r(a.feed), r(oracAuth), r(a.percolator)];
  if (a.quoteFeed) keys.push(r(a.quoteFeed));
  return ix(o, keys, Buffer.from([ADAPTER_IX.Crank]));
}

/** adapter op 2 (f3b9fb9). One-shot immutable EWMA / Hybrid After-Hours config. alphaBps 1..10000 (0=pass-through, needs hybrid); initEwma 0 seeds on first crank.
 *  @deprecated DEAD at e3e534d (102): EWMA can only be configured at InitAdapter birth (117 B form, not built by this client). */
export function adapterInitEwma(o: PublicKey, a: { cfg: PublicKey; admin: PublicKey; hybridAfterHours: boolean; alphaBps: bigint; maxDevBps: bigint; initEwma: bigint }) {
  if (a.alphaBps < 0n || a.alphaBps > 10000n)
    throw new RangeError(`adapterInitEwma: alphaBps must be in 0..10000, got ${a.alphaBps}`);
  if (a.alphaBps === 0n && !a.hybridAfterHours)
    throw new Error("adapterInitEwma: alphaBps=0 (pass-through) only makes sense with hybridAfterHours=true");
  const d = data(26, ADAPTER_IX.InitEwma);
  d.writeUInt8(a.hybridAfterHours ? 1 : 0, 1);
  d.writeBigUInt64LE(a.alphaBps, 2);
  d.writeBigUInt64LE(a.maxDevBps, 10);
  d.writeBigUInt64LE(a.initEwma, 18);
  return ix(o, [w(a.cfg), r(a.admin, true)], d);
}

/** adapter op 3 (f3b9fb9). Admin nudges the carried EWMA base mark (after-hours), clamped ±ewmaMaxDevBps/slot.
 *  @deprecated DEAD at e3e534d (102). */
export function adapterPushEwmaMark(o: PublicKey, a: { cfg: PublicKey; admin: PublicKey; markE6: bigint }) {
  const d = data(9, ADAPTER_IX.PushEwmaMark);
  d.writeBigUInt64LE(a.markE6, 1);
  return ix(o, [w(a.cfg), r(a.admin, true)], d);
}

// ================================================================= reward module (161ed3c)
/** reward op 0 (InitReward). One-shot bind of a RewardCfg to a market's buy-and-burn.
 *  cfg = fresh REWARD_CFG_SIZE account owned by the reward program; quoteVault/targetEscrow(/burnSink
 *  for burnMode=1) = SPL token accounts owned by the rewm PDA, amount 0. mktAdmin signs (== mkt.marketAdmin).
 *  e3e534d: pass `cfgSigns: true` — the CFG account signs instead (create it in the same transaction); markets are
 *  adminless, `mktAdmin` is only an account slot. The quote mint must be exactly 82 B (plain SPL mint) and a Token-2022
 *  target mint with DefaultAccountState / PermanentDelegate / TransferHook extensions is rejected. */
export function rewardInit(rm: PublicKey, a: {
  cfg: PublicKey; mktAdmin: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey;
  quoteMint: PublicKey; quoteVault: PublicKey; targetMint: PublicKey; targetEscrow: PublicKey;
  burnSink?: PublicKey; burnMode: 0 | 1; epochSlots: bigint; minBatchQuote: bigint; reserveRateE6: bigint;
  quoteTokProg?: PublicKey; targetTokProg?: PublicKey; cfgSigns?: boolean;
}): TransactionInstruction {
  // The three token accounts must be pairwise distinct (the program rejects quoteVault == targetEscrow as
  // aliasedAccounts; a burnSink aliasing either would route the "burn" back into a live module account).
  if (a.quoteVault.equals(a.targetEscrow)) {
    throw new Error("rewardInit: quoteVault and targetEscrow must be distinct token accounts");
  }
  if (a.burnMode === 1) {
    if (!a.burnSink || a.burnSink.equals(a.targetEscrow)) {
      throw new Error("rewardInit: burnMode=1 requires a burnSink distinct from targetEscrow");
    }
    if (a.burnSink.equals(a.quoteVault)) {
      throw new Error("rewardInit: burnMode=1 requires a burnSink distinct from quoteVault");
    }
  }
  const [rewAuth, bump] = deriveRewAuth(rm, a.cfg);
  const d = data(28, REWARD_IX.InitReward);
  d.writeUInt8(bump, 1); // InitReward reads the rewm-PDA bump from data byte 1
  d.writeUInt8(a.burnMode, 2);
  d.writeBigUInt64LE(a.epochSlots, 4);
  d.writeBigUInt64LE(a.minBatchQuote, 12);
  d.writeBigUInt64LE(a.reserveRateE6, 20);
  const keys: AccountMeta[] = [
    w(a.cfg, !!a.cfgSigns), r(a.mktAdmin, !a.cfgSigns), r(a.percolator), r(a.dex), r(a.market), r(rewAuth),
    r(a.quoteMint), w(a.quoteVault), r(a.quoteTokProg ?? TOKEN_PROGRAM_ID),
    r(a.targetMint), w(a.targetEscrow), r(a.targetTokProg ?? TOKEN_PROGRAM_ID),
  ];
  if (a.burnMode === 1) keys.push(w(a.burnSink!));
  return ix(rm, keys, d);
}

/** reward op 1 (StartEpoch, permissionless): CPI-pulls market.rewardAccrued into a fresh epoch's quotePot. */
export function rewardStartEpoch(rm: PublicKey, a: {
  cfg: PublicKey; epochAcc: PublicKey; dex: PublicKey; market: PublicKey; quoteMint: PublicKey;
  dexVault: PublicKey; quoteVault: PublicKey; percolator: PublicKey; quoteTokProg?: PublicKey;
}): TransactionInstruction {
  const [rewAuth] = deriveRewAuth(rm, a.cfg);
  return ix(rm, [
    w(a.cfg), w(a.epochAcc), w(a.dex), w(a.market), r(rewAuth), r(a.quoteMint),
    w(a.dexVault), w(a.quoteVault), r(a.quoteTokProg ?? TOKEN_PROGRAM_ID), r(a.percolator),
  ], Buffer.from([REWARD_IX.StartEpoch]));
}
/** reward op 2 (SubmitBid, permissionless): bidder escrows `amount` target tokens (wSOL) into the epoch.
 *  e3e534d: a FRESH bid receipt (magic 0) must SIGN (closes the front-run of a just-created receipt account), so the
 *  receipt is marked as a signer by default — sign with its keypair (the transaction that creates it already does).
 *  Older programs ignore the flag. Pass `receiptSigns: false` only to top up an EXISTING receipt whose key you lack. */
export function rewardSubmitBid(rm: PublicKey, a: {
  cfg: PublicKey; epochAcc: PublicKey; bidReceipt: PublicKey; bidder: PublicKey; bidderTargetTok: PublicKey;
  targetEscrow: PublicKey; targetMint: PublicKey; amount: bigint; targetTokProg?: PublicKey; receiptSigns?: boolean;
}): TransactionInstruction {
  const d = data(9, REWARD_IX.SubmitBid);
  d.writeBigUInt64LE(a.amount, 1);
  return ix(rm, [
    r(a.cfg), w(a.epochAcc), w(a.bidReceipt, a.receiptSigns ?? true), r(a.bidder, true), w(a.bidderTargetTok),
    w(a.targetEscrow), r(a.targetMint), r(a.targetTokProg ?? TOKEN_PROGRAM_ID),
  ], d);
}
/** reward op 3 (SettleEpoch, permissionless): clears xy=k, burns escrowed target (burnMode=1 -> dead-sink). */
export function rewardSettleEpoch(rm: PublicKey, a: {
  cfg: PublicKey; epochAcc: PublicKey; targetEscrow: PublicKey; targetMint: PublicKey;
  burnSink?: PublicKey; burnMode: 0 | 1; targetTokProg?: PublicKey;
}): TransactionInstruction {
  const [rewAuth] = deriveRewAuth(rm, a.cfg);
  const keys: AccountMeta[] = [
    w(a.cfg), w(a.epochAcc), r(rewAuth), w(a.targetEscrow),
    a.burnMode === 0 ? w(a.targetMint) : r(a.targetMint),
    r(a.targetTokProg ?? TOKEN_PROGRAM_ID),
  ];
  if (a.burnMode === 1) {
    if (!a.burnSink || a.burnSink.equals(a.targetEscrow)) {
      throw new Error("rewardSettleEpoch: burnMode=1 requires a burnSink distinct from targetEscrow");
    }
    keys.push(w(a.burnSink));
  }
  return ix(rm, keys, Buffer.from([REWARD_IX.SettleEpoch]));
}
/** reward op 4 (ClaimQuote): bidder claims their pro-rata quote (USDC) payout from a settled epoch. */
export function rewardClaimQuote(rm: PublicKey, a: {
  cfg: PublicKey; epochAcc: PublicKey; bidReceipt: PublicKey; bidder: PublicKey; quoteVault: PublicKey;
  bidderQuoteTok: PublicKey; quoteMint: PublicKey; quoteTokProg?: PublicKey;
}): TransactionInstruction {
  const [rewAuth] = deriveRewAuth(rm, a.cfg);
  return ix(rm, [
    w(a.cfg), w(a.epochAcc), w(a.bidReceipt), w(a.bidder, true), r(rewAuth),
    w(a.quoteVault), w(a.bidderQuoteTok), r(a.quoteMint), r(a.quoteTokProg ?? TOKEN_PROGRAM_ID),
  ], Buffer.from([REWARD_IX.ClaimQuote]));
}
