/**
 * percolator-lean instruction builders: percolator core, oracle_adapter, oracle_amm_matcher, reward_module (the
 * insurance_module's are in insurance-module.ts). Data layouts and account orders are those of the deployed programs
 * (abi.ts LEAN_CODE); every builder that could encode something the program rejects throws instead.
 */
import { PublicKey, TransactionInstruction, AccountMeta } from "@solana/web3.js";
import {
  IX, ADAPTER_IX, REWARD_IX, SEED, TOKEN_PROGRAM_ID, SYSTEM_PROGRAM_ID,
  SPL_TOKEN_ACCOUNT_RENT, TRADE_MODE, COLLATERAL_DECIMALS,
  MAX_LEGS, BPS_DEN, ORACLE_AMM_IX, FEED_TYPE,
  ORACLE_AMM_HEADER_LEN, ORACLE_AMM_DESC_LEN, MAX_AMM_COOLDOWN_SLOTS,
  MAX_PRICE, MAX_OI,
} from "./constants.js";
import { fundingCfgProblem } from "./abi.js";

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
/** op 0 InitDex: `dex` = fresh DEX_SIZE (136 B) account owned by the program. No admin is stored, there is no fee
 *  vault and no create fee. Accounts (6): dex(W), admin(S, pays the vault rent), mint, vaultPda(W), tokenProgram,
 *  systemProgram. Data (12 B): [0, vaultBump, decimals, allowFreeze, rentLamports u64 @4]. */
export function initDex(p: PublicKey, a: {
  dex: PublicKey; admin: PublicKey; mint: PublicKey; decimals: number; rentLamports?: bigint; allowFreeze?: 0 | 1;
  vaultBump?: number; vault?: PublicKey; tokenProgram?: PublicKey; systemProgram?: PublicKey;
}): TransactionInstruction {
  if (a.decimals !== COLLATERAL_DECIMALS)
    throw new Error(`initDex: collateral must be ${COLLATERAL_DECIMALS}-decimal (the DEX stores E6 accounting as raw token base units); got decimals=${a.decimals}`);
  const rent = reqU64("initDex", "rentLamports", a.rentLamports ?? SPL_TOKEN_ACCOUNT_RENT);
  if (rent < SPL_TOKEN_ACCOUNT_RENT) throw new RangeError(`initDex: rentLamports must be >= ${SPL_TOKEN_ACCOUNT_RENT}`);
  const [vault, bump] = a.vault && a.vaultBump !== undefined ? [a.vault, a.vaultBump] : deriveDexVault(p, a.dex);
  const d = data(12, IX.InitDex);
  d.writeUInt8(bump, 1);
  d.writeUInt8(a.decimals, 2);
  d.writeUInt8(a.allowFreeze ?? 0, 3);
  d.writeBigUInt64LE(rent, 4);
  return ix(p, [w(a.dex), w(a.admin, true), r(a.mint), w(vault), r(a.tokenProgram ?? TOKEN_PROGRAM_ID), r(a.systemProgram ?? SYSTEM_PROGRAM_ID)], d);
}

/** CreateMarket parameters. 100% of every trade fee goes to the market's reward pot (Market.rewardAccrued, claimable
 *  only by rewardRecipient); insurance receives NO trade fee. Everything here is frozen at birth. */
export interface MarketParams {
  initPrice: bigint; imBps: bigint; mmBps: bigint; liqFeeBps: bigint; tradeFeeBps: bigint; maxMoveBps: bigint; maxOi: bigint;
  maxStaleness: bigint;
  /** MANDATORY > 0 (E6 quote atoms): the per-leg maintenance-margin floor. Use >= 1_000_000 ($1). */
  minMm: bigint;
  /** the only key that may claim this market's reward pot (the reward-module auth PDA). MANDATORY non-zero whenever
   *  tradeFeeBps > 0 (the fees would be stranded otherwise); optional at tradeFeeBps 0 (stored when given). */
  rewardRecipient?: PublicKey;
  /** 0 / omitted = the market can never carry funding; else ONLY bits 32..47 are read: maxFund8hBps (1..1000), the cap
   *  on what the market's oracle authority may pass as funding with a price update (abi.ts oracleFundingCapE6; build
   *  with packFundingCap). */
  fundingCfg?: bigint;
  /** BOUNDED INSURANCE FRONTING cap, 0..10000 bps (0 / omitted = off). A winner whose market pool R_m does not cover
   *  the market's total posPnl is paid from the market's insurance, at most this share of (insurance + insFronted)
   *  outstanding at any time; losers repay it ahead of R_m. 10000 = the WHOLE insurance of the market can be fronted —
   *  and is lost for good when the loser goes bankrupt before repaying. */
  maxFrontBps?: bigint;
  /** the ONLY key that may ever withdraw this market's insurance (core op 9). Zero / omitted = nobody: every insurance
   *  deposit to the market is then a donation that never leaves (a RESOLVED market's orphan insurance goes to the
   *  reward pot). Intended value: the InsuranceModule pool PDA (deriveInsPool); send the module's InitPool in the SAME
   *  transaction (InitPool is permissionless). A wallet key makes that wallet the sole owner of the market's insurance. */
  insuranceAuth?: PublicKey;
  /** the ONLY key that may ever withdraw this market's bad-debt buffer (core op 25). Zero / omitted = nobody: every
   *  DepositBuffer is then a donation that leaves the buffer only as a bad-debt payment — or, at ResolveMarket, into
   *  the market's reward pot (when the market has a rewardRecipient; without one it stays in the buffer for good). A
   *  wallet key can take the whole buffer out at any time (the withdrawal itself never winds the market down; the next
   *  bankruptcy on an empty buffer does). */
  bufferAuth?: PublicKey;
}
const zeroKey = (k: PublicKey | undefined) => !k || k.equals(PublicKey.default);
/** Why the program would reject these CreateMarket parameters with 103, or null (pure port of handleCreateMarket's checks). */
export function marketParamsProblem(m: MarketParams): string | null {
  const funding = m.fundingCfg ?? 0n;
  if (m.minMm <= 0n) return "minMm must be > 0";
  if ((m.maxFrontBps ?? 0n) < 0n || (m.maxFrontBps ?? 0n) > BPS_DEN) return "maxFrontBps must be in 0..10000";
  if (m.tradeFeeBps > 0n && zeroKey(m.rewardRecipient)) return "tradeFeeBps > 0 needs a non-zero rewardRecipient (100% of the trade fee goes to its reward pot)";
  if (m.initPrice <= 0n || m.initPrice > MAX_PRICE) return "initPrice out of range";
  if (m.maxStaleness < 1n || m.maxStaleness > 9_000n) return "maxStaleness must be in 1..9000";
  if (!(m.mmBps > 0n && m.mmBps < m.imBps && m.imBps <= BPS_DEN)) return "need 0 < mmBps < imBps <= 10000";
  if (m.liqFeeBps > m.mmBps || m.maxMoveBps > 1500n) return "liqFeeBps > mmBps or maxMoveBps > 1500";
  const k5 = 5n * m.maxMoveBps + (m.maxMoveBps * m.maxMoveBps * 12n + 9999n) / 10000n;
  const liqAtP5 = m.liqFeeBps + (m.liqFeeBps * k5 + 9999n) / 10000n;
  if (k5 + liqAtP5 > m.mmBps) return `5-slot move + liquidation fee (${k5} + ${liqAtP5} bps) exceeds mmBps ${m.mmBps}`;
  if (m.mmBps + m.maxMoveBps > m.imBps) return "mmBps + maxMoveBps > imBps";
  if (m.tradeFeeBps > 1000n || m.maxOi <= 0n || m.maxOi > MAX_OI) return "tradeFeeBps > 1000 or maxOi out of range";
  return fundingCfgProblem({ fundingCfg: funding });
}
/** op 2 CreateMarket: `market` = fresh MARKET_SIZE (464 B) account owned by the program. No create fee, no market
 *  admin. Accounts (4): dex(W), market(W), mint, oracleAuth — NO signer is read. Whoever holds a fresh program-owned
 *  464 B account can therefore turn it into a market: create the account and send CreateMarket in ONE transaction.
 *  Data: [2, initPrice@1, imBps@9, mmBps@17, liqFeeBps@25, tradeFeeBps@33, maxMoveBps@41, maxOi@49, (reserved)@57,
 *  maxStaleness@65, minMm@73] = 81 B; + rewardRecipient@81 = 113 B; + fundingCfg@113 = 121 B; + maxFrontBps@121 (u16)
 *  = 123 B; + insuranceAuth@123 = 155 B; + bufferAuth@155 = 187 B. The shortest form that carries every non-zero
 *  optional field is emitted (earlier slots are then present and may be zero).
 *  Throws where the program would return 103 (marketParamsProblem). */
export function createMarket(p: PublicKey, a: { dex: PublicKey; market: PublicKey; mint: PublicKey; oracleAuth: PublicKey; params: MarketParams }) {
  const m = a.params, fn = "createMarket";
  const front = reqU64(fn, "maxFrontBps", m.maxFrontBps ?? 0n);
  for (const k of ["initPrice", "imBps", "mmBps", "liqFeeBps", "tradeFeeBps", "maxMoveBps", "maxOi", "maxStaleness", "minMm"] as const) reqU64(fn, k, m[k]);
  const funding = reqU64(fn, "fundingCfg", m.fundingCfg ?? 0n);
  const prob = marketParamsProblem(m);
  if (prob) throw new RangeError(`${fn}: ${prob} (the program would fail 103 invalidParams)`);
  reqDistinct(fn, [["dex", a.dex], ["market", a.market], ["mint", a.mint], ["oracleAuth", a.oracleAuth]]);
  const hasRecipient = !zeroKey(m.rewardRecipient);
  const hasInsAuth = !zeroKey(m.insuranceAuth);
  const hasBufAuth = !zeroKey(m.bufferAuth);
  const d = data(hasBufAuth ? 187 : hasInsAuth ? 155 : front !== 0n ? 123 : funding !== 0n ? 121 : hasRecipient ? 113 : 81, IX.CreateMarket);
  [m.initPrice, m.imBps, m.mmBps, m.liqFeeBps, m.tradeFeeBps, m.maxMoveBps, m.maxOi, 0n, m.maxStaleness, m.minMm]
    .forEach((v, i) => d.writeBigUInt64LE(v, 1 + 8 * i));
  if (hasRecipient) m.rewardRecipient!.toBuffer().copy(d, 81);
  if (d.length >= 121) d.writeBigUInt64LE(funding, 113);
  if (d.length >= 123) d.writeUInt16LE(Number(front), 121);
  if (hasInsAuth) m.insuranceAuth!.toBuffer().copy(d, 123);
  if (hasBufAuth) m.bufferAuth!.toBuffer().copy(d, 155);
  return ix(p, [w(a.dex), w(a.market), r(a.mint), r(a.oracleAuth)], d);
}

/** op 4 UpdateOracle. |newPrice - mark| + fundingE6 must be <= mark * maxMoveBps (halved one slot after the previous
 *  update); one update per slot. The caller's (fundingSign, fundingE6) IS the funding: fundingE6 per unit moves from
 *  the named side (0 = longs pay) to the other, at most oracleFundingCapE6 (abi.ts; 104 beyond; 0 only on an empty
 *  market or with fundingCfg == 0). */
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

/** op 8 DepositInsurance: ANYONE adds `amount` to the market's insurance I_m — no receipt, no shares (the LP share
 *  pool is the InsuranceModule, which CPIs this op). Market ACTIVE or WINDDOWN only. Accounts (7): dex(W), market(W),
 *  depositor(S), sourceToken(W), mint, vault(W), tokenProgram. Data [8, amount u64] = 9 B. A direct call is a gift to
 *  whoever can withdraw (Market.insuranceAuth). */
export function depositInsurance(p: PublicKey, v: VaultAccounts, a: { market: PublicKey; depositor: PublicKey; sourceToken: PublicKey; amount: bigint }) {
  const fn = "depositInsurance", amount = reqU64(fn, "amount", a.amount);
  if (amount === 0n) throw new RangeError(`${fn}: amount must be > 0 (the program would fail 103)`);
  reqDistinct(fn, [["dex", v.dex], ["market", a.market], ["depositor", a.depositor], ["sourceToken", a.sourceToken], ["mint", v.mint], ["vault", v.vault]]);
  const d = data(9, IX.DepositInsurance);
  d.writeBigUInt64LE(amount, 1);
  return ix(p, [w(v.dex), w(a.market), r(a.depositor, true), w(a.sourceToken), r(v.mint), w(v.vault), r(tok(v))], d);
}
/** op 9 WithdrawInsurance: `insuranceAuth` (must equal the market's birth-frozen Market.insuranceAuth, else 102; a
 *  market whose insuranceAuth is zero fails 102 for everyone) takes `amount` <= I_m (else 108) out of the market's
 *  insurance. There is NO other gate: open interest, ADL state, insFronted > 0 and deposit age do not matter.
 *  Accounts (7): dex(W), market(W), insuranceAuth(S), destToken(W), mint, vault(W), tokenProgram. Data [9, amount u64]
 *  = 9 B. (When insuranceAuth is the InsuranceModule pool PDA only that program can sign: use insWithdraw.) */
export function withdrawInsurance(p: PublicKey, v: VaultAccounts, a: { market: PublicKey; insuranceAuth: PublicKey; destToken: PublicKey; amount: bigint }) {
  const fn = "withdrawInsurance", amount = reqU64(fn, "amount", a.amount);
  if (amount === 0n) throw new RangeError(`${fn}: amount must be > 0 (the program would fail 103)`);
  reqDistinct(fn, [["dex", v.dex], ["market", a.market], ["insuranceAuth", a.insuranceAuth], ["destToken", a.destToken], ["mint", v.mint], ["vault", v.vault]]);
  const d = data(9, IX.WithdrawInsurance);
  d.writeBigUInt64LE(amount, 1);
  return ix(p, [w(v.dex), w(a.market), r(a.insuranceAuth, true), w(a.destToken), r(v.mint), w(v.vault), r(tok(v))], d);
}

/** op 24 DepositBuffer: ANYONE adds `amount` to the market's bad-debt buffer B_m (and Dex.totalBuffer). Market ACTIVE
 *  or WINDDOWN only (101 otherwise). Accounts (7): dex(W), market(W), depositor(S), sourceToken(W), mint, vault(W),
 *  tokenProgram. Data [24, amount u64] = 9 B. The deposit is a gift: only Market.bufferAuth can take it out again
 *  (nobody when that key is zero). */
export function depositBuffer(p: PublicKey, v: VaultAccounts, a: { market: PublicKey; depositor: PublicKey; sourceToken: PublicKey; amount: bigint }) {
  const fn = "depositBuffer", amount = reqU64(fn, "amount", a.amount);
  if (amount === 0n) throw new RangeError(`${fn}: amount must be > 0 (the program would fail 103)`);
  reqDistinct(fn, [["dex", v.dex], ["market", a.market], ["depositor", a.depositor], ["sourceToken", a.sourceToken], ["mint", v.mint], ["vault", v.vault]]);
  const d = data(9, IX.DepositBuffer);
  d.writeBigUInt64LE(amount, 1);
  return ix(p, [w(v.dex), w(a.market), r(a.depositor, true), w(a.sourceToken), r(v.mint), w(v.vault), r(tok(v))], d);
}
/** op 25 WithdrawBuffer: `bufferAuth` (must equal the market's birth-frozen Market.bufferAuth, else 102; a market
 *  whose bufferAuth is zero fails 102 for everyone) takes `amount` <= B_m (else 108) out of the buffer. It does NOT
 *  wind the market down, also when it empties the buffer — the next bad-debt charge on the empty buffer does.
 *  Accounts (7): dex(W), market(W), bufferAuth(S), destToken(W), mint, vault(W), tokenProgram. Data [25, amount u64] = 9 B. */
export function withdrawBuffer(p: PublicKey, v: VaultAccounts, a: { market: PublicKey; bufferAuth: PublicKey; destToken: PublicKey; amount: bigint }) {
  const fn = "withdrawBuffer", amount = reqU64(fn, "amount", a.amount);
  if (amount === 0n) throw new RangeError(`${fn}: amount must be > 0 (the program would fail 103)`);
  reqDistinct(fn, [["dex", v.dex], ["market", a.market], ["bufferAuth", a.bufferAuth], ["destToken", a.destToken], ["mint", v.mint], ["vault", v.vault]]);
  const d = data(9, IX.WithdrawBuffer);
  d.writeBigUInt64LE(amount, 1);
  return ix(p, [w(v.dex), w(a.market), r(a.bufferAuth, true), w(a.destToken), r(v.mint), w(v.vault), r(tok(v))], d);
}

/** op 10 RefreshLeg, optFlag 0. Permissionless: settles the leg at the live K. Pending PnL of a market that is no
 *  longer ACTIVE is NOT paid here: it is paid by claimResolved after resolveMarket. */
export function refreshLeg(p: PublicKey, a: { dex: PublicKey; market: PublicKey; portfolio: PublicKey }) {
  return ix(p, [w(a.dex), w(a.market), w(a.portfolio)], Buffer.from([IX.RefreshLeg, 0]));
}

/** op 10, optFlag 2 (`probeBankrupt`). Permissionless: verifies the leg is bankrupt at the live K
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
  if (mode !== 0 && mode !== 1) throw new RangeError(`liquidate: mode must be 0 (ADL/normal) or 1 (takeover), got ${mode} (the program rejects any other value with 103)`);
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

/** op 13 ([13]; dex(W), market(W), portfolio(W), then the portfolio's OTHER legs' Markets read-only; no signer).
 *  ACTIVE market: only when that side's OI is 0 or (since a653dcf, #192) the leg's close cap floor(rawLeg * oi / rawSide)
 *  is 0 — a dust leg left by a partial ADL; the side keeps its oi, rawSide -= rawLeg, the owner's locked MM goes back
 *  to its capital (118 otherwise; the round-14 core: oi == 0 only).
 *  WINDDOWN market: the wind-down close. It closes ANY open leg alone, at once, at the frozen mark — the leg is
 *  settled (a loss it cannot pay is charged to the market's buffer, the rest written off) and the side loses
 *  floor(rawLeg * oi / rawSide) of oi (all of it on the side's last leg). When the settlement leaves a shortfall,
 *  every OTHER open leg of the portfolio must have been refreshed in this slot (RefreshLeg earlier in the
 *  transaction; the bankrupt probe for a leg that is itself bankrupt) and its Market must trail the instruction:
 *  `otherMarkets` (de-duplicated against `market`; 122 without them). */
export function clearDeadLeg(p: PublicKey, a: { dex: PublicKey; market: PublicKey; portfolio: PublicKey; otherMarkets?: PublicKey[] }) {
  const seen = new Set<string>([a.dex.toBase58(), a.market.toBase58(), a.portfolio.toBase58()]);
  const trail = (a.otherMarkets ?? []).filter((k) => { const s = k.toBase58(); if (seen.has(s)) return false; seen.add(s); return true; });
  return ix(p, [w(a.dex), w(a.market), w(a.portfolio), ...trail.map((k) => r(k))], Buffer.from([IX.ClearDeadLeg]));
}

/** op 14 StartWindDown. ONLY when oracle age > maxStaleness (105 oracleNotStale otherwise) — nobody can wind a live
 *  market down early. 1 account, no signer is read (the fee payer is the only signature of the transaction). */
export function startWindDown(p: PublicKey, a: { market: PublicKey }) {
  return ix(p, [w(a.market)], Buffer.from([IX.StartWindDown]));
}

/** op 16 ResolveMarket. Permissionless once OI, raw basis and active legs are all 0. */
export function resolveMarket(p: PublicKey, a: { dex: PublicKey; market: PublicKey }) {
  return ix(p, [w(a.dex), w(a.market)], Buffer.from([IX.ResolveMarket]));
}

/** op 17 ClaimResolved. Permissionless; pays a flat leg's posPnl at the resolved ratio floor(posPnl * resolvedNum /
 *  resolvedDen) and frees the slot. This is the ONLY way a gain that was still pending when the market left ACTIVE is
 *  ever paid; the last claim also runs the resolve sweep (orphan buffer / dust). 125 legNotFound when the portfolio has
 *  no slot on the market, 118 when the leg is still open. */
export function claimResolved(p: PublicKey, a: { dex: PublicKey; market: PublicKey; portfolio: PublicKey }) {
  return ix(p, [w(a.dex), w(a.market), w(a.portfolio)], Buffer.from([IX.ClaimResolved]));
}

/** op 19 CloseAccount. An empty Portfolio (owner; capital, margins 0 and all 8 slots inactive + FLAT, 119 otherwise)
 *  or a RESOLVED Market that is fully drained (oi, rawBasis, insurance, insFronted, buffer, realizedPool,
 *  rewardAccrued, activeLegs, totalPosPnl all 0; 119 otherwise; 101 when not RESOLVED) — for a market ANY signer is
 *  accepted as `authority` and the rent goes to `destination`. The account is zeroed and stamped MAGIC_CLOSED. */
export function closeAccount(p: PublicKey, a: { account: PublicKey; authority: PublicKey; destination: PublicKey }) {
  return ix(p, [w(a.account), r(a.authority, true), w(a.destination)], Buffer.from([IX.CloseAccount]));
}

// ================================================================= shared guards, core ops 21-23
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
 * op 21 ClaimReward. ONLY the market's immutable `rewardRecipient` may sign (normally the reward-module PDA via CPI —
 * see rewardStartEpoch — but any key the market was created with works). Pays `market.rewardAccrued` from the DEX
 * vault to `destToken`.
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
 * op 22 SetPortfolioMatcher. The portfolio OWNER binds an external matcher ctx (the OracleAmm ctx) to their
 * portfolio — after this ANYONE can trade against the portfolio through `tradeWithMatcher` at whatever price that
 * ctx's program quotes, so only bind a ctx whose program you trust. Pass `matcherCtx: null` to revoke (stores the
 * zero key). The owner keeps sole custody of withdrawals.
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
  /** Max base quantity (E6). The matcher may fill LESS (it clamps to its maxFillQty); there is no min-fill field. */
  maxQty: bigint;
  /** Worst acceptable exec price (E6): buys fill only at <= limit, sells only at >= limit (else execPriceClamp 130).
   *  0 / omitted = NO limit (the fill is then only bounded by the market's maxMoveBps band around mark). */
  limitPrice?: bigint;
}

/**
 * op 23 TradeWithMatcher. SINGLE-SIGNER taker trade against an LP portfolio whose owner bound `matcherCtx` with
 * `setPortfolioMatcher` — the LP does NOT sign. Core CPIs the matcher program once per leg (0 signers, only
 * `matcherCtx` writable), validates the returned (execPrice, fillQty) and settles through the same path as `trade`.
 *
 * Accounts: dex(W), takerPortfolio(W), taker(S), lpPortfolio(W), matcherProgram, matcherCtx(W), market_0..k-1 (W),
 *           then trailing read-only accounts (`extraAccounts`).
 * Data (2 + 18k B): [23, k, (mode:u8, takerIsLong:u8, maxQty:u64, limitPrice:u64) x k].
 *
 * `extraAccounts`: the FIRST one is forwarded read-only to the matcher (the OracleAmm wants the market's price feed
 * there); it must not duplicate an earlier account. The Markets of the taker's and the LP's OTHER open legs follow.
 *
 * FRESHNESS: every OTHER open leg of the taker AND of the LP must have been refreshed (RefreshLeg) earlier in the
 * same slot — i.e. in the same transaction — or the trade fails with stalePortfolioLeg (122); this includes the
 * second leg of the taker's own basket when unwinding it. Use `oracleAmmTradeFresh` (refresh.ts), which builds the
 * whole transaction.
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

// ================================================================= OracleAmmMatcher
/** OracleAmm quoting parameters, FROZEN at InitOracleAmm. On-chain guard (103): 1 <= baseSpreadBps <= 10000,
 *  reduceSpreadBps <= baseSpreadBps, crossBetaBps <= baseSpreadBps, maxSkewBps + crossBetaBps <= baseSpreadBps +
 *  reduceSpreadBps (non-negative round-trip EV), impactBps / quadImpactBps / toxicFlowMaxBps <= 10000,
 *  basisSurchargeBps / volMultBps <= 50000, 10000 <= confMultBps <= 50000, 1 <= maxUtilBps <= 20000. */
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
  /** Slots (<= 1,512,000; default 0) between the LP owner's RequestAmmExit and the end of inventory-increasing quotes.
   *  Only the LP portfolio's OWNER can request the exit: with a PercolatorVault as LP the vault's PDA does, through the
   *  vault's permissionless op 7 when its queued withdrawals are short of cash (pvRequestVaultAmmExit, f55ecf6). */
  cooldownSlots?: bigint;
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
  /** correlation group (u8): 0 = independent; markets with the same non-zero group share the cross-beta skew. */
  corrGroup?: number;
  /** the percolator Market ACCOUNT of `marketId` (the program reads its tradeFeeBps from it and checks owner ==
   *  percolator, marketId match, Dex). */
  market: PublicKey;
  /** the market's OracleAdapter cfg account. The program checks PDA("orac", adapterCfg) == Market.oracleAuth and that
   *  feed / feedType / feed owner (and the pinned feedId) equal the adapter cfg's — i.e. the AMM can only read THE
   *  SAME feed that drives the market's mark. */
  adapterCfg: PublicKey;
  /** Hard cap on |inventory| in this market (base E6, > 0). */
  maxInvQty: bigint;
  /** Max fill per trade in this market (base E6, > 0); larger requests are partially filled. */
  maxFillQty: bigint;
  /** Feed freshness bound: SLOTS for Custom/Chainlink/Switchboard, SECONDS for Pyth (1..300). */
  maxFeedAge: bigint;
  /** Max feed conf/price in bps (<= 500). */
  maxConfBps: bigint;
}
function oracleAmmHeader(fn: string, len: number, a: OracleAmmParams): Buffer {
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
  if (a.confMultBps > 50_000n) throw new RangeError(`${fn}: confMultBps must be <= 50000`);
  if (a.maxUtilBps > 50_000n) throw new RangeError(`${fn}: maxUtilBps must be <= 50000`);
  if (a.paused !== undefined && typeof a.paused !== "boolean") throw new TypeError(`${fn}: paused must be a boolean`);
  const d = data(len, ORACLE_AMM_IX.Init);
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
 * OracleAmm op 0 InitOracleAmm. `ctx` = fresh zeroed ORACLE_AMM_CTX_SIZE (1,856 B) account owned by the
 * OracleAmmMatcher program; it SIGNS (create it in the same transaction). No owner is stored: the ctx is immutable
 * from birth. `markets` = 1..8 slots. `lpPortfolio` is the ONLY portfolio the ctx will ever quote for (its key is
 * pinned at ctx @80 — the account need not exist yet); the Dex of market 0 is pinned at @112.
 * Accounts: ctx(W,S), lpPortfolio, percolator program, then per market (feed_i, market_i, adapterCfg_i).
 * Data (64 + 80n + 8 B): [0, paused, n, pad, baseSpreadBps@4, reduceSpreadBps@12, maxSkewBps@20, impactBps@28, confMultBps@36,
 *   maxUtilBps@44, crossBetaBps:u16@52, toxicFlowMaxBps:u16@54, basisSurchargeBps:u16@56, quadImpactBps:u16@58, volMultBps:u16@60,
 *   ewmaDecaySlots:u16@62, then per market @64+80i: feedType:u8, flags:u8, corrGroup:u8, pad5, marketId, maxInvQty, maxFillQty,
 *   maxFeedAge, maxConfBps, feedId:32; then cooldownSlots:u64 @64+80n (read as 0 when the data ends before it)].
 */
export function oracleAmmInit(m: PublicKey, a: { ctx: PublicKey; percolator: PublicKey; lpPortfolio: PublicKey; markets: OracleAmmMarketSpec[] } & OracleAmmParams) {
  const fn = "oracleAmmInit";
  if (a.percolator.equals(m)) throw new Error(`${fn}: percolator must not be the matcher program itself`);
  const n = a.markets?.length ?? 0;
  if (n < 1 || n > MAX_LEGS) throw new RangeError(`${fn}: needs 1..${MAX_LEGS} markets, got ${n}`);
  a.markets.forEach((s, i) => { if (!s.market || !s.adapterCfg) throw new Error(`${fn}: markets[${i}] needs market (the Market account) and adapterCfg`); });
  const cooldown = reqU64(fn, "cooldownSlots", a.cooldownSlots ?? 0n);
  if (cooldown > MAX_AMM_COOLDOWN_SLOTS) throw new RangeError(`${fn}: cooldownSlots must be <= ${MAX_AMM_COOLDOWN_SLOTS}`);
  const d = oracleAmmHeader(fn, ORACLE_AMM_HEADER_LEN + ORACLE_AMM_DESC_LEN * n + 8, a);
  d.writeUInt8(n, 2);
  d.writeBigUInt64LE(cooldown, ORACLE_AMM_HEADER_LEN + ORACLE_AMM_DESC_LEN * n);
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
    if (reqU64(fn, `${what}.maxFeedAge`, s.maxFeedAge) < 1n || s.maxFeedAge > 300n) throw new RangeError(`${fn}: ${what}.maxFeedAge must be in 1..300`);
    if (reqU64(fn, `${what}.maxConfBps`, s.maxConfBps) > 500n) throw new RangeError(`${fn}: ${what}.maxConfBps must be <= 500`);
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
  if (a.baseSpreadBps < 1n) throw new RangeError(`${fn}: baseSpreadBps must be >= 1`);
  if (a.confMultBps < BPS_DEN) throw new RangeError(`${fn}: confMultBps must be >= ${BPS_DEN}`);
  if (a.maxUtilBps < 1n || a.maxUtilBps > 20_000n) throw new RangeError(`${fn}: maxUtilBps must be in 1..20000`);
  reqDistinct(fn, [["ctx", a.ctx], ["lpPortfolio", a.lpPortfolio], ["percolator", a.percolator],
    ...a.markets.flatMap((s, i): [string, PublicKey][] => [[`markets[${i}].feed`, s.feed], [`markets[${i}].market`, s.market]])]);
  reqDistinct(fn, [["ctx", a.ctx], ...a.markets.map((s, i): [string, PublicKey] => [`markets[${i}].adapterCfg`, s.adapterCfg])]);
  return ix(m, [w(a.ctx, true), r(a.lpPortfolio), r(a.percolator), ...a.markets.flatMap((s) => [r(s.feed), r(s.market), r(s.adapterCfg)])], d);
}
/** OracleAmm op 3 RequestAmmExit / op 4 CancelAmmExit. Accounts (exactly 3): ctx(W), lpPortfolio, lpOwner(S) = the
 *  OWNER of the ctx's LP portfolio (111 otherwise). Request (not while paused: 600; one at a time: 607) freezes the
 *  reward counters and sets exitUnlockSlot = slot + cooldownSlots, from which inventory-increasing quotes fail 600
 *  (reducing ones never stop); Cancel (608 when none) clears it and restarts startSlot. For a PercolatorVault
 *  LP the vault's PDA signs them by CPI: pvRequestVaultAmmExit / pvCancelVaultAmmExit (percolator-vault.ts, f55ecf6). */
export function oracleAmmRequestExit(m: PublicKey, a: { ctx: PublicKey; lpPortfolio: PublicKey; lpOwner: PublicKey }) {
  reqDistinct("oracleAmmRequestExit", [["ctx", a.ctx], ["lpPortfolio", a.lpPortfolio], ["lpOwner", a.lpOwner]]);
  return ix(m, [w(a.ctx), r(a.lpPortfolio), r(a.lpOwner, true)], Buffer.from([ORACLE_AMM_IX.RequestExit]));
}
export function oracleAmmCancelExit(m: PublicKey, a: { ctx: PublicKey; lpPortfolio: PublicKey; lpOwner: PublicKey }) {
  reqDistinct("oracleAmmCancelExit", [["ctx", a.ctx], ["lpPortfolio", a.lpPortfolio], ["lpOwner", a.lpOwner]]);
  return ix(m, [w(a.ctx), r(a.lpPortfolio), r(a.lpOwner, true)], Buffer.from([ORACLE_AMM_IX.CancelExit]));
}

/** The one offer of a raw OracleAmmQuote request (what core serializes per leg). */
export interface OracleAmmOffer {
  mode: number; takerIsLong: boolean; marketId: bigint; maxQty: bigint; limitPrice?: bigint;
  markPrice: bigint;
  /** the band the core hands the matcher: matcherBandBps(market) (abi.ts) */
  maxMoveBps: bigint;
  /** the market has an ADL haircut (the core then sends flag byte 2: a reducing fill gets no inventory-skew rebate) */
  adlActive?: boolean;
}
/**
 * OracleAmm op 2 OracleAmmQuote — the RAW 0-signer entrypoint core CPIs into with [ctx(W), feed(R), lpPortfolio(R)]
 * and exactly ONE offer. Permissionless, so it can be SIMULATED as a live quote: after simulation the ctx holds
 * (execPrice, fillQty) in quote slot 0 (parseOracleAmmCtx). Sent for real it rewrites the quote slots; the adaptive
 * state is written only when the LP's real inventory changed since the last write, so a direct call can at most apply
 * a fill that already happened. `feed` must be the ctx's pinned feed account for the offer's market (302) and
 * `lpPortfolio` the ctx's pinned LP portfolio (605).
 * Data (80 B): [2, 1, pad6, lpCapital:u64 @8, slot:u64 @16, seq:u64 @24, mode:u8 @32, takerIsLong:u8, flags:u8, pad5,
 *   marketId:u64 @40, maxQty:u64, limitPrice:u64, markPrice:u64, maxMoveBps:u64].
 */
export function oracleAmmQuoteIx(m: PublicKey, a: { ctx: PublicKey; feed: PublicKey; lpPortfolio: PublicKey; offer: OracleAmmOffer; seq: bigint; lpCapital?: bigint; slot?: bigint }) {
  const fn = "oracleAmmQuoteIx", o = a.offer, b = 32;
  reqDistinct(fn, [["ctx", a.ctx], ["feed", a.feed], ["lpPortfolio", a.lpPortfolio]]);
  if (o.mode !== TRADE_MODE.OPEN && o.mode !== TRADE_MODE.CLOSE && o.mode !== TRADE_MODE.NETTED) throw new RangeError(`${fn}: offer.mode must be 0, 1 or 4, got ${o.mode}`);
  if (reqU64(fn, "offer.maxQty", o.maxQty) === 0n) throw new RangeError(`${fn}: offer.maxQty must be > 0`);
  if (reqU64(fn, "offer.markPrice", o.markPrice) === 0n) throw new RangeError(`${fn}: offer.markPrice must be > 0`);
  const d = data(32 + 48, ORACLE_AMM_IX.Quote);
  d.writeUInt8(1, 1);
  d.writeBigUInt64LE(reqU64(fn, "lpCapital", a.lpCapital ?? 0n), 8);
  d.writeBigUInt64LE(reqU64(fn, "slot", a.slot ?? 0n), 16);
  d.writeBigUInt64LE(reqU64(fn, "seq", a.seq), 24);
  d.writeUInt8(o.mode, b);
  d.writeUInt8(o.takerIsLong ? 1 : 0, b + 1);
  d.writeUInt8(o.adlActive ? 2 : 0, b + 2);
  d.writeBigUInt64LE(reqU64(fn, "offer.marketId", o.marketId), b + 8);
  d.writeBigUInt64LE(o.maxQty, b + 16);
  d.writeBigUInt64LE(reqU64(fn, "offer.limitPrice", o.limitPrice ?? 0n), b + 24);
  d.writeBigUInt64LE(o.markPrice, b + 32);
  d.writeBigUInt64LE(reqU64(fn, "offer.maxMoveBps", o.maxMoveBps), b + 40);
  return ix(m, [w(a.ctx), r(a.feed), r(a.lpPortfolio)], d);
}

// ================================================================= oracle adapter
/**
 * adapter op 0 InitAdapter. `cfg` = fresh ADAPTER_CFG_SIZE account owned by the adapter; it SIGNS (create it in the
 * same transaction). Adapters are adminless from birth; `payer` is only an account slot. Create the market with
 * oracleAuth = deriveOracleAuth(adapter, cfg). `feedType`: 0=Custom FEED, 1=Pyth PriceUpdateV2, 2=Chainlink OCR2,
 * 3=Switchboard. For a 2-leg composite (base/quote) pass `quoteFeed`/`quoteFeedType`. Optional 32-byte
 * `feedId`/`quoteFeedId` pin Pyth feed ids. maxFeedAge is seconds for Pyth, slots otherwise, at most 9000 (103
 * beyond). The feed account owner(s) are pinned at init. `fundingBpsPerStep`: what a crank charges as funding per
 * step, paid only on a market with a funding cap and clamped to the core's cap (pyth.ts adapterCrankStep).
 */
export function adapterInit(o: PublicKey, a: {
  cfg: PublicKey; payer: PublicKey; percolator: PublicKey; market: PublicKey; feed: PublicKey;
  feedType: number; maxFeedAge: bigint; maxConfBps: bigint; fundingBpsPerStep: bigint;
  feedId?: Buffer; quoteFeed?: PublicKey; quoteFeedType?: number; quoteFeedId?: Buffer;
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
  if (a.maxFeedAge > 9_000n) throw new RangeError(`adapterInit: maxFeedAge ${a.maxFeedAge} > 9000 (the program would fail 103)`);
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
  const keys = [w(a.cfg, true), r(a.payer), r(a.percolator), r(a.market), r(a.feed)];
  if (a.quoteFeed) keys.push(r(a.quoteFeed)); // n>=6 → FLAG_HAS_QUOTE
  return ix(o, keys, d);
}

/** adapter op 1 Crank. Permissionless: feed(s) → clamped UpdateOracle CPI (price + the adapter's funding). Pass
 *  `quoteFeed` for a composite adapter. */
export function adapterCrank(o: PublicKey, a: { cfg: PublicKey; market: PublicKey; feed: PublicKey; percolator: PublicKey; quoteFeed?: PublicKey }) {
  const [oracAuth] = deriveOracleAuth(o, a.cfg);
  const keys = [w(a.cfg), w(a.market), r(a.feed), r(oracAuth), r(a.percolator)];
  if (a.quoteFeed) keys.push(r(a.quoteFeed));
  return ix(o, keys, Buffer.from([ADAPTER_IX.Crank]));
}

// ================================================================= reward module
/** reward op 0 InitReward. One-shot bind of a RewardCfg to a market's buy-and-burn.
 *  cfg = fresh REWARD_CFG_SIZE_PINNED account (the size depends on the module version) owned by the reward program; it SIGNS (create it in the same transaction);
 *  `payer` is only an account slot. quoteVault / targetEscrow (/ burnSink for burnMode=1) = token accounts owned by
 *  the rewm PDA, amount 0, without a delegate or close authority. The quote mint must be exactly 82 B (plain SPL
 *  mint); burnMode 0 is refused on the native mint and on a mint with a freeze authority; a Token-2022 target mint
 *  is refused when its TLV carries any of extensions 3, 4, 6, 9, 10, 12, 14, 16, 24, 25, 26, 28 or an unknown type. */
export function rewardInit(rm: PublicKey, a: {
  cfg: PublicKey; payer: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey;
  quoteMint: PublicKey; quoteVault: PublicKey; targetMint: PublicKey; targetEscrow: PublicKey;
  burnSink?: PublicKey; burnMode: 0 | 1; epochSlots: bigint; minBatchQuote: bigint; reserveRateE6: bigint;
  quoteTokProg?: PublicKey; targetTokProg?: PublicKey;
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
    w(a.cfg, true), r(a.payer), r(a.percolator), r(a.dex), r(a.market), r(rewAuth),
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
 *  A FRESH bid receipt (magic 0) must SIGN (closes the front-run of a just-created receipt account), so the receipt
 *  is marked as a signer by default — sign with its keypair (the transaction that creates it already does). Pass
 *  `receiptSigns: false` only to top up an EXISTING receipt whose key you lack. */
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
