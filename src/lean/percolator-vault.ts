/**
 * PercolatorVault client (`percolator_vault.so`, percolator-lean f55ecf6, Percolator/PercolatorVault.lean): the
 * keyless share vault whose PDA owns a percolator Portfolio — the OracleAmm's LP. Builders, parsers, the exact share
 * math and a discovery scan. Op 4 VaultTakeoverLiquidate (liquidation vaults: a ctx with paused == 1) has no builder
 * here: we run no liquidation vault.
 * The program checks EXACT account sizes on every op (vault 304 B, receipt 152 B, ctx 1,856 B): the 296 B vaults of
 * the 9db4c10 / efb6525 builds (rounds 9-10) and the 264 B / 88 B accounts of 2bb0aa2 are rejected with
 * InvalidAccountData by this build, and vice versa (f55ecf6 appended vault.totalPendingShares u64 @296).
 *
 * MODEL
 *   - authority = PDA(["pvlt", vault], vaultProgram). It owns the vault's Portfolio (core InitPortfolio by CPI) and is
 *     the SPL owner of `vaultFeeTok`. Nothing else is a PDA: vault state (304 B), portfolio (976 B, core-owned), fee
 *     token account and every receipt (152 B) are keypair accounts the deployer / depositor creates and pays for.
 *   - InitVault (op 0): the VAULT KEYPAIR signs. Freezes percProg, dex, portfolio, fee token account, the matcher
 *     PROGRAM, 1..8 market ids, lockupSlots (<= 216,000), depositCap (0 = none), minDeposit (>= 1,000,000) and
 *     withdrawDelaySlots (<= 1,512,000; 0 = no withdraw queue). The fee token account must have no delegate and no
 *     close authority (505).
 *   - SetVaultMatcher (op 1): the vault keypair signs, ONCE (102 afterwards), no unbind. Binds a 1,856 B OracleAmm ctx
 *     of the frozen matcher program whose lpPfl is the vault's portfolio (504), on the vault's Dex (127), markets a
 *     subset of the vault's (508), no Custom feed. It does not read ctx.paused (setVaultMatcherProblems). Send
 *     InitVault + SetVaultMatcher in ONE transaction and create the portfolio account in that same transaction.
 *   - DepositVault (op 2): anyone. LIVE MARK (f55ecf6): every open vault leg's market must have had its oracle updated
 *     IN THIS SLOT (lastOracleSlot == slot, else 106 oracleStale) and the leg must have been refreshed AFTER that update
 *     (postOracle == 1, else 122) — i.e. [adapter Crank of every open-leg market, RefreshLeg of the counterparties, RefreshLeg
 *     of the vault legs, DepositVault] in ONE transaction (pvLiveMarkIxs). A deposit priced on the mark before a known
 *     oracle tick is refused. With no open leg nothing is checked. Markets as trailing accounts; no leg with posPnl > 0 (119). Mints at NAV = capital + totalLockedMm. First
 *     deposit: amount >= minDeposit, minted = amount - 1000, totalShares = NAV + amount. A FRESH receipt must sign.
 *     Optional minSharesOut (511). Sets receipt.lastDepositSlot = startSlot = slot (a top-up re-locks the whole
 *     receipt); it does NOT touch a queued request. Only the receipt's owner can deposit into it (111).
 *   - WithdrawVault (op 3): the receipt's owner, after lastDepositSlot + lockupSlots (501). LAX freshness: every open
 *     leg refreshed this slot, after the oracle when the oracle moved this slot (lastOracleSlot != slot || postOracle).
 *     Lowers vault.totalPendingShares by min(burn, the receipt's queued shares).
 *     live payout = floor(burn * (capital + totalLockedMm) / totalShares). With withdrawDelaySlots > 0 the burn must
 *     also be covered by a matured request (512 none, 513 burn > queued shares, 514 before withdrawUnlockSlot) and
 *     pays min(live, floor(burn * exitCapPayout / queued)): the request's snapshot CAPS the payout — what the shares
 *     gained after the request stays in the vault for the other shares (the 1,000 dead ones included) — while a loss
 *     still comes through. A matured request never expires. Then the PDA signs core op 7, which rejects the WHOLE
 *     instruction unless payout <= capital and capital + totalLockedMm - payout >= totalIm. Since efb6525, while the
 *     vault's portfolio holds a position (totalIm > 0): a withdraw in the SLOT of the receipt's last deposit is
 *     refused (501, also with lockupSlots == 0) and AFTER the withdraw totalIm <= (capital + totalLockedMm) / 5
 *     must hold (510): the vault keeps FIVE times the inventory's initial margin, not one (new inventory only
 *     enters at a TENTH: the matcher's entry cap 609, so a vault filled to that cap can still pay out half its
 *     equity). Since 9db4c10 a burn whose payout is 0 skips that gate (it still burns the shares). Size the burn with
 *     vaultMaxBurn. posPnl is NOT in the payout (burning forfeits the burner's part of it). A full burn closes the
 *     receipt and returns its rent to the owner. No fee, no pause.
 *   - RequestWithdrawVault (op 5): the receipt's owner queues shares (one request per receipt: 515; the lockup is not
 *     checked here). The vault account is WRITABLE (f55ecf6: totalPendingShares += shares). Freshness: the LIVE MARK
 *     rule of DepositVault for a leg on an ACTIVE market, the lax rule on a WINDDOWN / RESOLVED one; exitCapPayout =
 *     floor(shares * NAV / totalShares) NOW. The shares are not
 *     burned and stay at risk; withdrawUnlockSlot = slot + withdrawDelaySlots. Request AFTER the inventory is unwound
 *     and its gains are realised, or the cap is too low. With withdrawDelaySlots == 0 the request is accepted and
 *     ignored by WithdrawVault.
 *   - CancelWithdrawVault (op 6): the owner clears the request (and sets startSlot = slot); vault WRITABLE
 *     (totalPendingShares -= the receipt's queued shares). Cancel + Request again is how a cap taken too early is
 *     renewed (the delay restarts).
 *   - RequestVaultAmmExit (op 7) / CancelVaultAmmExit (op 8), f55ecf6: PERMISSIONLESS (no signer) — the vault's PDA signs
 *     the matcher's op 3 RequestAmmExit / op 4 CancelAmmExit for the vault's own LP portfolio, so the ctx's exit cooldown
 *     finally works for a vault LP. Gate (pvAmmExitGate): with T = totalShares, P = totalPendingShares (the sum of every
 *     receipt's queued shares), NAV = capital + totalLockedMm, pendVal = floor(P * NAV / T), remEq = NAV - pendVal:
 *     SHORTFALL = pendVal > capital || (totalIm > 0 && totalIm > floor(remEq / 5)). Op 7 needs P > 0 (512) and a
 *     SHORTFALL (517 insufficientLiquidity); op 8 needs P == 0 (515 withdrawAlreadyPending) since a5dd64b (#181 + #189: the
 *     queued owners clear their own requests with op 6 first, so a same-transaction deposit cannot cure the shortfall and
 *     cancel an exit, before or after exitUnlockSlot). Round 13's vault (1fe22d9 bytes, 9c1b3cec) let op 8 through with
 *     P > 0 and NO shortfall (cancelCodePre181). So a dust request cannot start an exit and nobody can cancel one while
 *     anything is queued. The matcher's own codes come through the CPI: 607 an exit is pending already, 608 none to cancel, 600
 *     the ctx is paused (a liquidation ctx). From exitUnlockSlot = request slot + ctx.cooldownSlots inventory-INCREASING
 *     quotes fail 600; reducing ones never stop.
 *   - startSlot, minShares, cumShareSlots / lastAccrualSlot (receipt) and totalDeposited, totalTakeoverFees,
 *     totalTakeoverCount (vault) are counters for an external reward: the program writes them and no gate reads them.
 *   - VaultTakeoverLiquidate (op 4): anyone, no signer; only when the bound ctx has paused == 1 (507 otherwise).
 *     Gates: mark updated this slot (106), |feed - mark| + conf pad <= mark * (liqFeeBps >> 1) / 10000 (509), the realised fee
 *     covers the gap (516), and after the takeover totalIm <= (capital + totalLockedMm) / 10 (510; / 5 before 9db4c10). The fee lands in
 *     vaultFeeTok and is deposited into the portfolio in the same instruction.
 *   - The program logs no events. Its error numbers 501..516 overlap the InsuranceModule's: decode by program id.
 */
import { Connection, PublicKey, TransactionInstruction, type AccountMeta, type GetProgramAccountsFilter } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, MAGIC_CLOSED, ORACLE_AMM_CTX_SIZE } from "./constants.js";
import { adapterCrank as adapterCrankIx, type VaultAccounts } from "./instructions.js";

export const PV_VAULT_SIZE = 304;
export const PV_RECEIPT_SIZE = 152;
/** the core Portfolio the vault owns (PflOff.size) and the only ctx kind SetVaultMatcher accepts (AmmOff.size) */
export const PV_PORTFOLIO_SIZE = 976;
export const PV_MATCHER_CTX_SIZE = ORACLE_AMM_CTX_SIZE;
export const PV_FEE_TOKEN_SIZE = 165;
export const MAGIC_PVAULT = 0x544c5650; // "PVLT"
export const MAGIC_PVREC = 0x524c5650;  // "PVLR"
export const PV_AUTH_SEED = Buffer.from("pvlt");
/** shares locked forever by the first deposit; a burn must leave totalShares >= this (108) */
export const DEAD_PV_SHARES = 1_000n;
/** InitVault fails 103 with minDeposit below this / lockupSlots above this */
export const MIN_FIRST_PV_DEPOSIT = 1_000_000n;
export const MAX_PV_LOCKUP_SLOTS = 216_000n;
/** InitVault fails 103 with withdrawDelaySlots above this (~7 days) */
export const MAX_PV_WITHDRAW_DELAY_SLOTS = 1_512_000n;
export const PV_MAX_MARKETS = 8;
/** trailing Market accounts: WithdrawVault forwards at most 8 to core op 7 (103 above) */
export const PV_MAX_WITHDRAW_TRAIL = 8;
export const PV_IX = { InitVault: 0, SetVaultMatcher: 1, DepositVault: 2, WithdrawVault: 3, VaultTakeoverLiquidate: 4, RequestWithdrawVault: 5, CancelWithdrawVault: 6,
  RequestVaultAmmExit: 7, CancelVaultAmmExit: 8, /** 85709e4 (#194; round 16): permissionless settle of a matured request */ SettleMaturedWithdrawVault: 9 } as const;
export const PvOff = { magic: 0, pdaBump: 4, allowedCount: 5, percProg: 8, dex: 40, vaultPortfolio: 72, vaultFeeTok: 104, lockupSlots: 136, depositCap: 144,
  totalShares: 152, minDeposit: 160, allowedMatcherProg: 168, allowedMarkets: 200, withdrawDelaySlots: 264, totalDeposited: 272, totalTakeoverFees: 280, totalTakeoverCount: 288,
  /** f55ecf6: the exact sum of every receipt's pendingWithdrawShares */ totalPendingShares: 296 } as const;
export const PvRecOff = { magic: 0, vault: 8, owner: 40, shares: 72, lastDepositSlot: 80, pendingWithdrawShares: 88, withdrawUnlockSlot: 96, startSlot: 104, withdrawRequestSlot: 112,
  exitCapPayout: 120, minShares: 128, cumShareSlots: 136, lastAccrualSlot: 144 } as const;
/** vault error codes (namespace VErr); it also returns core PErr codes (102 second SetVaultMatcher, 103, 106, 107, 108,
 *  111, 119 deposit with posPnl > 0, 122 stale leg, 127 ctx on another Dex, ...) and, in the takeover, oracle-adapter
 *  codes 300..305 */
export const PV_ERRORS: Readonly<Record<number, string>> = {
  501: "lockupActive", 502: "capExceeded", 503: "progMismatch", 504: "pflMismatch", 505: "feeTokBad",
  506: "vaultMismatch", 507: "matcherNotAllowed", 508: "marketNotAllowed", 509: "spotDiverged", 510: "imCapExceeded",
  511: "minSharesNotMet", 512: "withdrawNotRequested", 513: "withdrawExceedsRequest", 514: "withdrawTimerActive", 515: "withdrawAlreadyPending", 516: "takeoverFeeShort",
  517: "insufficientLiquidity",
};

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
const tok = (v: VaultAccounts) => v.tokenProgram ?? TOKEN_PROGRAM_ID;
function classicToken(fn: string, v: VaultAccounts) {
  if (!tok(v).equals(TOKEN_PROGRAM_ID)) throw new Error(`${fn}: the vault accepts the classic SPL Token program only (120 otherwise)`);
}
const trail = (fn: string, markets: PublicKey[] | undefined, max: number): AccountMeta[] => {
  const m = markets ?? [];
  if (m.length > max) throw new RangeError(`${fn}: ${m.length} trailing markets > ${max}`);
  return m.map((k) => r(k));
};

/** The vault's authority PDA ["pvlt", vault]: owner of the vault's Portfolio and SPL owner of vaultFeeTok. */
export function deriveVaultAuthority(vaultProgram: PublicKey, vault: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([PV_AUTH_SEED, vault.toBuffer()], vaultProgram);
}

// ---------------------------------------------------------------- instruction builders
/** op 0 InitVault. Accounts (8, all distinct): vault(W, S) = fresh 296 B account owned by the vault program,
 *  payer (unused, no flags), dex(W), vaultPortfolio(W) = fresh 976 B account owned by the percolator program (the CPI
 *  initialises it with owner = authority), authority (must NOT sign), vaultFeeTok, percolatorProgram,
 *  matcherProgram (executable, != percolator).
 *  Data (36 + 8n B): [0, bump, n, pad, lockupSlots u64 @4, depositCap u64 @12, minDeposit u64 @20, n x marketId u64 @28,
 *  withdrawDelaySlots u64 @28+8n] (the program reads the last field as 0 when the data ends before it).
 *  `vaultFeeTok`: classic SPL token account, 165 B, mint = the dex's quote mint, SPL owner = authority, amount 0,
 *  initialised, no delegate, no close authority (vaultFeeTokProblems). */
export function pvInitVault(vaultProgram: PublicKey, a: { vault: PublicKey; payer: PublicKey; dex: PublicKey; vaultPortfolio: PublicKey; vaultFeeTok: PublicKey;
  percolatorProgram: PublicKey; matcherProgram: PublicKey; lockupSlots: bigint; depositCap: bigint; minDeposit: bigint; allowedMarketIds: bigint[];
  /** 0 = WithdrawVault needs no request; > 0 = RequestWithdrawVault first, then this many slots (immutable) */ withdrawDelaySlots: bigint }) {
  const fn = "pvInitVault", lockup = u64Arg(fn, "lockupSlots", a.lockupSlots), cap = u64Arg(fn, "depositCap", a.depositCap), minDep = u64Arg(fn, "minDeposit", a.minDeposit);
  const delay = u64Arg(fn, "withdrawDelaySlots", a.withdrawDelaySlots);
  const n = a.allowedMarketIds.length;
  if (n < 1 || n > PV_MAX_MARKETS) throw new RangeError(`${fn}: 1..${PV_MAX_MARKETS} market ids, got ${n} (103)`);
  if (lockup > MAX_PV_LOCKUP_SLOTS) throw new RangeError(`${fn}: lockupSlots ${lockup} > ${MAX_PV_LOCKUP_SLOTS} (103)`);
  if (delay > MAX_PV_WITHDRAW_DELAY_SLOTS) throw new RangeError(`${fn}: withdrawDelaySlots ${delay} > ${MAX_PV_WITHDRAW_DELAY_SLOTS} (103)`);
  if (minDep < MIN_FIRST_PV_DEPOSIT) throw new RangeError(`${fn}: minDeposit ${minDep} < ${MIN_FIRST_PV_DEPOSIT} (103)`);
  if (a.matcherProgram.equals(a.percolatorProgram)) throw new Error(`${fn}: matcherProgram must differ from the percolator program (507)`);
  const [authority, bump] = deriveVaultAuthority(vaultProgram, a.vault);
  distinct(fn, [["vault", a.vault], ["payer", a.payer], ["dex", a.dex], ["vaultPortfolio", a.vaultPortfolio], ["authority", authority], ["vaultFeeTok", a.vaultFeeTok],
    ["percolatorProgram", a.percolatorProgram], ["matcherProgram", a.matcherProgram]]);
  const d = Buffer.alloc(36 + 8 * n);
  d.writeUInt8(PV_IX.InitVault, 0); d.writeUInt8(bump, 1); d.writeUInt8(n, 2);
  d.writeBigUInt64LE(lockup, 4); d.writeBigUInt64LE(cap, 12); d.writeBigUInt64LE(minDep, 20);
  a.allowedMarketIds.forEach((mid, i) => {
    if (u64Arg(fn, `allowedMarketIds[${i}]`, mid) === 0n) throw new RangeError(`${fn}: market id 0 (103)`);
    d.writeBigUInt64LE(mid, 28 + 8 * i);
  });
  d.writeBigUInt64LE(delay, 28 + 8 * n);
  return new TransactionInstruction({ programId: vaultProgram,
    keys: [w(a.vault, true), r(a.payer), w(a.dex), w(a.vaultPortfolio), r(authority), r(a.vaultFeeTok), r(a.percolatorProgram), r(a.matcherProgram)], data: d });
}
/** op 1 SetVaultMatcher (one-shot). Accounts (6, all distinct): vault(W, S), payer (unused), vaultPortfolio(W),
 *  authority, percolatorProgram, matcherCtx. Data [1]. CPI: core op 22 signed by the authority. */
export function pvSetVaultMatcher(vaultProgram: PublicKey, a: { vault: PublicKey; payer: PublicKey; vaultPortfolio: PublicKey; percolatorProgram: PublicKey; matcherCtx: PublicKey }) {
  const fn = "pvSetVaultMatcher", [authority] = deriveVaultAuthority(vaultProgram, a.vault);
  distinct(fn, [["vault", a.vault], ["payer", a.payer], ["vaultPortfolio", a.vaultPortfolio], ["authority", authority], ["percolatorProgram", a.percolatorProgram], ["matcherCtx", a.matcherCtx]]);
  return new TransactionInstruction({ programId: vaultProgram,
    keys: [w(a.vault, true), r(a.payer), w(a.vaultPortfolio), r(authority), r(a.percolatorProgram), r(a.matcherCtx)], data: Buffer.from([PV_IX.SetVaultMatcher]) });
}
interface PvMoveArgs { vault: PublicKey; receipt: PublicKey; owner: PublicKey; vaultPortfolio: PublicKey; percolatorProgram: PublicKey;
  /** the Market account of EVERY open (non-flat) leg of the vault's portfolio; each must have been refreshed by core
   *  op 10 earlier in the same slot (put the RefreshLeg instructions before this one, after any oracle update) */
  openLegMarkets?: PublicKey[] }
/** op 2 DepositVault. Accounts (10 + trailing): vault(W), receipt(W, S when fresh), depositor(S), sourceToken(W),
 *  dex(W), vaultPortfolio(W), mint, dexVault(W), tokenProgram, percolatorProgram, then the open legs' markets (read-only).
 *  Data [2, amount u64, minSharesOut u64] = 17 B (511 when the deposit would mint fewer shares; 0 = no floor).
 *  `receipt`: a fresh 152 B account owned by the vault program (zeroed; `receiptSigner` REQUIRED, the receipt keypair
 *  signs) or a receipt this owner already holds in this vault (its lockup restarts; a queued request stays). */
/** INCENTIVES: a deposit onto an EXISTING receipt resets its startSlot — with a distributor configured use the
 *  ...WithSubmit wrapper of incentives-module.ts, which submits the receipt for the current epoch first. */
/** `spotAlign` (percolator-lean 9b5196f+, #95-C; NOT for the f55ecf6 vault, which would read the extra accounts as
 *  markets): a deposit into a vault with open inventory (portfolio totalIm > 0) must ALSO pass the vault portfolio's
 *  bound OracleAmm ctx and, per trailing market in the same order, the ctx-pinned live feed — n = 11 + 2k — and each
 *  market's mark must EQUAL that feed's price exactly (cranked in this slot; 106 oracleStale / spotDiverged otherwise). */
export function pvDeposit(vaultProgram: PublicKey, v: VaultAccounts, a: PvMoveArgs & { sourceToken: PublicKey; amount: bigint; receiptSigner?: boolean; minSharesOut?: bigint; spotAlign?: { ammCtx: PublicKey; feeds: PublicKey[] } }) {
  const fn = "pvDeposit", amount = u64Arg(fn, "amount", a.amount);
  if (a.spotAlign && a.spotAlign.feeds.length !== (a.openLegMarkets ?? []).length) throw new RangeError(`${fn}: spotAlign needs one feed per open-leg market (${a.spotAlign.feeds.length} feeds, ${(a.openLegMarkets ?? []).length} markets)`);
  if (a.spotAlign && (a.openLegMarkets ?? []).length === 0) throw new RangeError(`${fn}: spotAlign without open-leg markets (a flat vault takes no ctx / feeds)`);
  if (amount === 0n) throw new RangeError(`${fn}: amount must be > 0`);
  classicToken(fn, v);
  distinct(fn, [["vault", a.vault], ["receipt", a.receipt], ["depositor", a.owner], ["sourceToken", a.sourceToken], ["dex", v.dex], ["vaultPortfolio", a.vaultPortfolio],
    ["mint", v.mint], ["dexVault", v.vault], ["tokenProgram", tok(v)], ["percolatorProgram", a.percolatorProgram]]);
  const d = Buffer.alloc(17);
  d.writeUInt8(PV_IX.DepositVault, 0); d.writeBigUInt64LE(amount, 1); d.writeBigUInt64LE(u64Arg(fn, "minSharesOut", a.minSharesOut ?? 0n), 9);
  return new TransactionInstruction({ programId: vaultProgram, data: d,
    keys: [w(a.vault), w(a.receipt, a.receiptSigner === true), r(a.owner, true), w(a.sourceToken), w(v.dex), w(a.vaultPortfolio), r(v.mint), w(v.vault), r(tok(v)), r(a.percolatorProgram),
      ...trail(fn, a.openLegMarkets, PV_MAX_MARKETS), ...(a.spotAlign ? [r(a.spotAlign.ammCtx), ...a.spotAlign.feeds.map((k) => r(k))] : [])] });
}
/** op 3 WithdrawVault: burn `burnShares` of the owner's receipt for floor(burn * (capital + totalLockedMm) / totalShares),
 *  capped by the queued request when the vault has a withdraw delay (pvQueuedPayout; pvWithdrawProblem for the gates).
 *  Accounts (11 + trailing <= 8): vault(W), receipt(W), owner(W, S), destToken(W), dex(W),
 *  vaultPortfolio(W), authority, mint, dexVault(W), tokenProgram, percolatorProgram, then the open legs' markets.
 *  Data [3, burnShares u64] = 9 B. All-or-nothing: a burn above vaultMaxBurn fails in the core (108 / 107).
 *  `spotAlign` (percolator-lean b0a15c8+, #113; NOT for f55ecf6 / 864fb73 vaults, which would read the extra accounts as
 *  markets): a withdrawal from a vault with open inventory (portfolio totalIm > 0) must ALSO pass the vault portfolio's
 *  bound OracleAmm ctx and, per trailing market in the same order, the ctx-pinned feed — n = 12 + 2k (owner counted) —
 *  and each ACTIVE market's mark must EQUAL that feed's price exactly (spotDiverged otherwise). A market in wind-down or
 *  resolved is skipped (its feed slot is positional only). */
export function pvWithdraw(vaultProgram: PublicKey, v: VaultAccounts, a: PvMoveArgs & { destToken: PublicKey; burnShares: bigint; spotAlign?: { ammCtx: PublicKey; feeds: PublicKey[] } }) {
  const fn = "pvWithdraw", burn = u64Arg(fn, "burnShares", a.burnShares);
  if (burn === 0n) throw new RangeError(`${fn}: burnShares must be > 0`);
  if (a.spotAlign && a.spotAlign.feeds.length !== (a.openLegMarkets ?? []).length) throw new RangeError(`${fn}: spotAlign needs one feed per open-leg market (${a.spotAlign.feeds.length} feeds, ${(a.openLegMarkets ?? []).length} markets)`);
  if (a.spotAlign && (a.openLegMarkets ?? []).length === 0) throw new RangeError(`${fn}: spotAlign without open-leg markets (a flat vault takes no ctx / feeds)`);
  classicToken(fn, v);
  const [authority] = deriveVaultAuthority(vaultProgram, a.vault);
  distinct(fn, [["vault", a.vault], ["receipt", a.receipt], ["owner", a.owner], ["destToken", a.destToken], ["dex", v.dex], ["vaultPortfolio", a.vaultPortfolio], ["authority", authority],
    ["mint", v.mint], ["dexVault", v.vault], ["tokenProgram", tok(v)], ["percolatorProgram", a.percolatorProgram]]);
  const d = Buffer.alloc(9);
  d.writeUInt8(PV_IX.WithdrawVault, 0); d.writeBigUInt64LE(burn, 1);
  return new TransactionInstruction({ programId: vaultProgram, data: d,
    keys: [w(a.vault), w(a.receipt), w(a.owner, true), w(a.destToken), w(v.dex), w(a.vaultPortfolio), r(authority), r(v.mint), w(v.vault), r(tok(v)), r(a.percolatorProgram),
      ...trail(fn, a.openLegMarkets, PV_MAX_WITHDRAW_TRAIL), ...(a.spotAlign ? [r(a.spotAlign.ammCtx), ...a.spotAlign.feeds.map((k) => r(k))] : [])] });
}
/** op 9 SettleMaturedWithdrawVault (percolator-lean 85709e4, #194 — round 16's vault only; rounds 9-15 answer 123):
 *  PERMISSIONLESS settlement of the receipt's whole matured request, paid to the receipt OWNER's token account. Accounts
 *  == op 3's (11 + the open legs' markets + optional spotAlign): vault(W), receipt(W), owner(W, NOT a signer: the receipt
 *  owner's wallet, the rent of an emptied receipt goes there), destToken(W: SPL owner field == the receipt owner, mint ==
 *  the Dex quote mint), dex(W), vaultPortfolio(W), authority, mint, dexVault(W), tokenProgram, percolatorProgram, ...
 *  Data [9] (1 B: the burn is not the caller's choice). Gates: pvSettleProblem; payout: pvSettlePayout. */
export function pvSettleMaturedWithdraw(vaultProgram: PublicKey, v: VaultAccounts, a: PvMoveArgs & { destToken: PublicKey; spotAlign?: { ammCtx: PublicKey; feeds: PublicKey[] } }) {
  const fn = "pvSettleMaturedWithdraw";
  if (a.spotAlign && a.spotAlign.feeds.length !== (a.openLegMarkets ?? []).length) throw new RangeError(`${fn}: spotAlign needs one feed per open-leg market (${a.spotAlign.feeds.length} feeds, ${(a.openLegMarkets ?? []).length} markets)`);
  if (a.spotAlign && (a.openLegMarkets ?? []).length === 0) throw new RangeError(`${fn}: spotAlign without open-leg markets (a flat vault takes no ctx / feeds)`);
  classicToken(fn, v);
  const [authority] = deriveVaultAuthority(vaultProgram, a.vault);
  distinct(fn, [["vault", a.vault], ["receipt", a.receipt], ["owner", a.owner], ["destToken", a.destToken], ["dex", v.dex], ["vaultPortfolio", a.vaultPortfolio], ["authority", authority],
    ["mint", v.mint], ["dexVault", v.vault], ["tokenProgram", tok(v)], ["percolatorProgram", a.percolatorProgram]]);
  return new TransactionInstruction({ programId: vaultProgram, data: Buffer.from([PV_IX.SettleMaturedWithdrawVault]),
    keys: [w(a.vault), w(a.receipt), w(a.owner), w(a.destToken), w(v.dex), w(a.vaultPortfolio), r(authority), r(v.mint), w(v.vault), r(tok(v)), r(a.percolatorProgram),
      ...trail(fn, a.openLegMarkets, PV_MAX_WITHDRAW_TRAIL), ...(a.spotAlign ? [r(a.spotAlign.ammCtx), ...a.spotAlign.feeds.map((k) => r(k))] : [])] });
}
/** op 5 RequestWithdrawVault: queue `shares` of the receipt (0 < shares <= receipt.shares, totalShares - shares >= 1000:
 *  108; one request per receipt: 515). Snapshots exitCapPayout = floor(shares * NAV / totalShares) at THIS slot; a leg
 *  on an ACTIVE market needs the LIVE MARK (an oracle update in this slot, the RefreshLeg after it: pvLiveMarkIxs; 106 /
 *  122), a leg on a WINDDOWN / RESOLVED market the lax rule. Accounts (5 + trailing): vault(W: totalPendingShares),
 *  receipt(W), owner(S), vaultPortfolio, percolatorProgram, then the open legs' markets. Data [5, shares u64] = 9 B.
 *  (The 296 B vaults of rounds 9-10 took the vault read-only; a writable vault is accepted by them too.) */
export function pvRequestWithdraw(vaultProgram: PublicKey, a: PvMoveArgs & { shares: bigint }) {
  const fn = "pvRequestWithdraw", shares = u64Arg(fn, "shares", a.shares);
  if (shares === 0n) throw new RangeError(`${fn}: shares must be > 0`);
  distinct(fn, [["vault", a.vault], ["receipt", a.receipt], ["owner", a.owner], ["vaultPortfolio", a.vaultPortfolio], ["percolatorProgram", a.percolatorProgram]]);
  const d = Buffer.alloc(9);
  d.writeUInt8(PV_IX.RequestWithdrawVault, 0); d.writeBigUInt64LE(shares, 1);
  return new TransactionInstruction({ programId: vaultProgram, data: d,
    keys: [w(a.vault), w(a.receipt), r(a.owner, true), r(a.vaultPortfolio), r(a.percolatorProgram), ...trail(fn, a.openLegMarkets, PV_MAX_MARKETS)] });
}
/** op 6 CancelWithdrawVault: clear the receipt's queued request (also fine when nothing is queued) and set its
 *  startSlot to this slot. Accounts (exactly 3): vault(W: totalPendingShares), receipt(W), owner(S). Data [6]. */
export function pvCancelWithdraw(vaultProgram: PublicKey, a: { vault: PublicKey; receipt: PublicKey; owner: PublicKey }) {
  distinct("pvCancelWithdraw", [["vault", a.vault], ["receipt", a.receipt], ["owner", a.owner]]);
  return new TransactionInstruction({ programId: vaultProgram, keys: [w(a.vault), w(a.receipt), r(a.owner, true)], data: Buffer.from([PV_IX.CancelWithdrawVault]) });
}
/** op 7 RequestVaultAmmExit / op 8 CancelVaultAmmExit (f55ecf6): PERMISSIONLESS — nobody signs; the vault's PDA signs
 *  the matcher's op 3 / op 4 for the vault's LP portfolio by CPI. Accounts (exactly 5, distinct): vault, vaultPortfolio,
 *  authority (the vault PDA, NOT a signer here), matcherProgram (= vault.matcherProgram: 507), matcherCtx(W) (owned by
 *  it: 507; its lpPfl must be the vault's portfolio: the matcher checks). Data [7] / [8]. Gates: pvAmmExitGate. */
function pvAmmExitIx(fn: string, op: number, vaultProgram: PublicKey, a: PvAmmExitArgs) {
  const [authority] = deriveVaultAuthority(vaultProgram, a.vault);
  distinct(fn, [["vault", a.vault], ["vaultPortfolio", a.vaultPortfolio], ["authority", authority], ["matcherProgram", a.matcherProgram], ["matcherCtx", a.matcherCtx]]);
  return new TransactionInstruction({ programId: vaultProgram, keys: [r(a.vault), r(a.vaultPortfolio), r(authority), r(a.matcherProgram), w(a.matcherCtx)], data: Buffer.from([op]) });
}
export interface PvAmmExitArgs { vault: PublicKey; vaultPortfolio: PublicKey; matcherProgram: PublicKey; matcherCtx: PublicKey }
export const pvRequestVaultAmmExit = (vaultProgram: PublicKey, a: PvAmmExitArgs) => pvAmmExitIx("pvRequestVaultAmmExit", PV_IX.RequestVaultAmmExit, vaultProgram, a);
export const pvCancelVaultAmmExit = (vaultProgram: PublicKey, a: PvAmmExitArgs) => pvAmmExitIx("pvCancelVaultAmmExit", PV_IX.CancelVaultAmmExit, vaultProgram, a);
/** One market of the vault's portfolio for the LIVE MARK rule: its oracle_adapter config and the feed account that
 *  config pins (AdapterConfig.feed; quoteFeed for a 2-leg composite). */
export interface PvLiveMarket { market: PublicKey; adapterCfg: PublicKey; feed: PublicKey; quoteFeed?: PublicKey | null }
/** The adapter Crank of every given market (once each): put these FIRST in the transaction, then the RefreshLegs
 *  (counterparties, then the vault's own legs), then DepositVault / RequestWithdrawVault — what the LIVE MARK rule asks
 *  (106 / 122). The crank reads the PERSISTENT feed account: it must be fresh (inside the adapter's maxFeedAge) — post
 *  first when no keeper does (a Pyth push); the core refuses a second oracle update in one slot (oracleSameSlot), so when
 *  a keeper cranked in the very slot the transaction lands in, it fails as a whole: send it again. */
export function pvLiveMarkIxs(adapterProgram: PublicKey, percolatorProgram: PublicKey, markets: PvLiveMarket[]): TransactionInstruction[] {
  const seen = new Set<string>();
  return markets.filter((m) => { const k = m.market.toBase58(); if (seen.has(k)) return false; seen.add(k); return true; })
    .map((m) => adapterCrankIx(adapterProgram, { cfg: m.adapterCfg, market: m.market, feed: m.feed, percolator: percolatorProgram, quoteFeed: m.quoteFeed ?? undefined }));
}
// ---------------------------------------------------------------- parsers
export interface PvVault { pdaBump: number; percolatorProgram: PublicKey; dex: PublicKey; vaultPortfolio: PublicKey; vaultFeeTok: PublicKey;
  /** a withdraw needs slot >= receipt.lastDepositSlot + lockupSlots; immutable */ lockupSlots: bigint;
  /** NAV + amount must stay <= this on a deposit (0 = no cap); immutable */ depositCap: bigint;
  totalShares: bigint;
  /** floor of the FIRST deposit only */ minDeposit: bigint;
  matcherProgram: PublicKey; allowedMarketIds: bigint[];
  /** > 0: a withdraw needs a RequestWithdrawVault this many slots earlier; immutable */ withdrawDelaySlots: bigint;
  /** counters (saturating), read by no gate: quote ever deposited through DepositVault; takeover fees swept; takeovers */
  totalDeposited: bigint; totalTakeoverFees: bigint; totalTakeoverCount: bigint;
  /** f55ecf6: the sum of every receipt's queued shares (RequestWithdrawVault adds, CancelWithdrawVault / WithdrawVault
   *  take off); what the AMM-exit gate prices */ totalPendingShares: bigint }
export interface PvReceipt { vault: PublicKey; owner: PublicKey; shares: bigint; lastDepositSlot: bigint;
  /** the queued request: shares (0 = none), the slot it was made, the slot it matures (never expires afterwards) and
   *  the most it can pay in total (the NAV share of the queued shares when the request was made) */
  pendingWithdrawShares: bigint; withdrawRequestSlot: bigint; withdrawUnlockSlot: bigint; exitCapPayout: bigint;
  /** reward counters, read by no gate: slot of the last deposit / cancel; the smallest share count the receipt ever
   *  held since it was last empty; sum of (shares - queued shares) x slots; the slot that sum was last brought up to */
  startSlot: bigint; minShares: bigint; cumShareSlots: bigint; lastAccrualSlot: bigint }
const pk = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
function expectAcc(b: Buffer, magic: number, size: number, what: string) {
  if (b.length !== size) throw new Error(`${what}: bad size (${b.length} != ${size})`);
  const m = b.readUInt32LE(0);
  if (m === MAGIC_CLOSED) throw new Error(`${what}: closed ("DEAD")`);
  if (m !== magic) throw new Error(`${what}: bad magic 0x${m.toString(16)}`);
}
export function parsePvVault(b: Buffer): PvVault {
  expectAcc(b, MAGIC_PVAULT, PV_VAULT_SIZE, "PercolatorVault");
  const n = b.readUInt8(PvOff.allowedCount);
  if (n < 1 || n > PV_MAX_MARKETS) throw new Error(`PercolatorVault: allowedCount ${n}`);
  return { pdaBump: b.readUInt8(PvOff.pdaBump), percolatorProgram: pk(b, PvOff.percProg), dex: pk(b, PvOff.dex), vaultPortfolio: pk(b, PvOff.vaultPortfolio), vaultFeeTok: pk(b, PvOff.vaultFeeTok),
    lockupSlots: b.readBigUInt64LE(PvOff.lockupSlots), depositCap: b.readBigUInt64LE(PvOff.depositCap), totalShares: b.readBigUInt64LE(PvOff.totalShares), minDeposit: b.readBigUInt64LE(PvOff.minDeposit),
    matcherProgram: pk(b, PvOff.allowedMatcherProg), allowedMarketIds: Array.from({ length: n }, (_, i) => b.readBigUInt64LE(PvOff.allowedMarkets + 8 * i)),
    withdrawDelaySlots: b.readBigUInt64LE(PvOff.withdrawDelaySlots), totalDeposited: b.readBigUInt64LE(PvOff.totalDeposited),
    totalTakeoverFees: b.readBigUInt64LE(PvOff.totalTakeoverFees), totalTakeoverCount: b.readBigUInt64LE(PvOff.totalTakeoverCount), totalPendingShares: b.readBigUInt64LE(PvOff.totalPendingShares) };
}
export function parsePvReceipt(b: Buffer): PvReceipt {
  expectAcc(b, MAGIC_PVREC, PV_RECEIPT_SIZE, "VaultReceipt");
  const u = (o: number) => b.readBigUInt64LE(o), O = PvRecOff;
  return { vault: pk(b, O.vault), owner: pk(b, O.owner), shares: u(O.shares), lastDepositSlot: u(O.lastDepositSlot),
    pendingWithdrawShares: u(O.pendingWithdrawShares), withdrawRequestSlot: u(O.withdrawRequestSlot), withdrawUnlockSlot: u(O.withdrawUnlockSlot), exitCapPayout: u(O.exitCapPayout),
    startSlot: u(O.startSlot), minShares: u(O.minShares), cumShareSlots: u(O.cumShareSlots), lastAccrualSlot: u(O.lastAccrualSlot) };
}

// ---------------------------------------------------------------- client-side checks the program does not make
/** What InitVault checks on `vaultFeeTok` (since f09ce3f also: no delegate, u32 @72, and no close authority, u32 @128)
 *  plus the two SPL fields it still leaves unchecked, so the runbook fails before sending. `data`: the raw 165 B
 *  token account. Empty = fine. */
export function vaultFeeTokProblems(data: Buffer, expect: { mint: PublicKey; authority: PublicKey }): string[] {
  const p: string[] = [];
  if (data.length !== PV_FEE_TOKEN_SIZE) return [`size ${data.length} != ${PV_FEE_TOKEN_SIZE} (505)`];
  if (!pk(data, 0).equals(expect.mint)) p.push("mint != the dex quote mint (112)");
  if (!pk(data, 32).equals(expect.authority)) p.push("SPL owner != the vault authority PDA (505)");
  if (data.readBigUInt64LE(64) !== 0n) p.push("amount != 0 (505)");
  if (data.readUInt8(108) !== 1) p.push("state != Initialized (505)");
  if (data.readUInt32LE(72) !== 0) p.push("a delegate is set (505)");
  if (data.readUInt32LE(109) !== 0) p.push("is_native is set (NOT checked by InitVault)");
  if (data.readBigUInt64LE(121) !== 0n) p.push("delegated_amount != 0 (NOT checked by InitVault below 2^56)");
  if (data.readUInt32LE(129) !== 0) p.push("a close authority is set (505): it could close the account and block every takeover");
  return p;
}
/** The ctx fields a vault bind depends on, checked before sending: lpPfl (SetVaultMatcher rejects another portfolio's
 *  ctx with 504 since f09ce3f) and paused, which SetVaultMatcher does NOT read. `ctx`: the parsed OracleAmm ctx.
 *  `wantPaused`: false for an AMM vault, true for a liquidation vault (paused is fixed at InitOracleAmm). */
export function setVaultMatcherProblems(ctx: { lpPfl?: PublicKey | null; paused: boolean | number }, vaultPortfolio: PublicKey, wantPaused: boolean): string[] {
  const p: string[] = [];
  if (!ctx.lpPfl || !ctx.lpPfl.equals(vaultPortfolio)) p.push("ctx.lpPfl != the vault's portfolio (504)");
  if (Boolean(ctx.paused) !== wantPaused) p.push(`ctx.paused is ${Boolean(ctx.paused)}, wanted ${wantPaused} (immutable)`);
  return p;
}

// ---------------------------------------------------------------- exact share math (handleDepositVault / handleWithdrawVault)
/** The vault portfolio's header fields the math needs, read AFTER every open leg was refreshed in the slot.
 *  `posPnlSum`: the sum of leg.posPnl over all ACTIVE leg slots, flat ones included. */
export interface PvPortfolioView { capital: bigint; totalLockedMm: bigint; totalIm: bigint; posPnlSum: bigint }
/** NAV both deposits and withdrawals are priced at: free capital + locked maintenance margin (no posPnl). */
export const pvNav = (f: Pick<PvPortfolioView, "capital" | "totalLockedMm">): bigint => f.capital + f.totalLockedMm;
/** What DepositVault(amount) mints, or the code it fails with: 119 a leg has posPnl > 0 / NAV 0 with shares out,
 *  502 deposit cap, 103 first deposit below minDeposit or 0 shares. (Stale legs fail 122 before any of this.) */
export function pvDepositMint(vault: Pick<PvVault, "totalShares" | "depositCap" | "minDeposit">, f: PvPortfolioView, amount: bigint):
  { ok: true; minted: bigint; newTotalShares: bigint; nav: bigint } | { ok: false; code: number; why: string } {
  const nav = pvNav(f);
  if (amount <= 0n) return { ok: false, code: 103, why: "amount must be > 0" };
  if (f.posPnlSum !== 0n) return { ok: false, code: 119, why: `vault legs hold ${f.posPnlSum} of unrealised posPnl: refresh the losers, then the vault legs` };
  if (vault.depositCap > 0n && nav + amount > vault.depositCap) return { ok: false, code: 502, why: `NAV ${nav} + ${amount} > depositCap ${vault.depositCap}` };
  if (vault.totalShares === 0n) {
    if (amount < vault.minDeposit || amount <= DEAD_PV_SHARES) return { ok: false, code: 103, why: `first deposit must be >= minDeposit ${vault.minDeposit}` };
    return { ok: true, minted: amount - DEAD_PV_SHARES, newTotalShares: nav + amount, nav };
  }
  if (nav === 0n) return { ok: false, code: 119, why: "vault wiped out (NAV 0 with shares outstanding)" };
  const minted = (amount * vault.totalShares) / nav;
  if (minted === 0n) return { ok: false, code: 103, why: "amount mints 0 shares" };
  return { ok: true, minted, newTotalShares: vault.totalShares + minted, nav };
}
/** Quote paid for burning `burnShares`: floor(burn * NAV / totalShares). When this is 0 (NAV 0, or a burn too small
 *  to be worth one atom) the program STILL burns the shares and pays nothing: never send such a burn. */
export const pvWithdrawPayout = (burnShares: bigint, totalShares: bigint, f: Pick<PvPortfolioView, "capital" | "totalLockedMm">): bigint =>
  totalShares === 0n ? 0n : (burnShares * pvNav(f)) / totalShares;
/** Equity a vault must keep per unit of its inventory's initial margin after a WithdrawVault (510 below it). */
export const PV_WITHDRAW_IM_MULT = 5n;
/** The most a WithdrawVault can pay right now: min(capital, capital + totalLockedMm - 5 x totalIm), never < 0 — the
 *  core lets out min(capital, NAV - totalIm) and the vault then requires totalIm <= floor(NAV after / 5) (510).
 *  With no open leg (totalIm 0) this is the whole NAV. (The core also needs lockedMm >= cachedMm on every open leg,
 *  else nothing: 107.) */
export function pvFreeExcess(f: Pick<PvPortfolioView, "capital" | "totalLockedMm" | "totalIm">): bigint {
  const nav = pvNav(f), keep = PV_WITHDRAW_IM_MULT * f.totalIm, over = nav > keep ? nav - keep : 0n;
  return f.capital < over ? f.capital : over;
}
type PvQueue = Pick<PvReceipt, "pendingWithdrawShares" | "exitCapPayout">;
/** What WithdrawVault(burn) really pays (pvQueuedPayout / pvExitCapLimit): the live pro-rata payout, capped — only
 *  in a vault with a withdraw delay — by the request's snapshot: min(live, floor(burn * exitCapPayout / queued)). */
export function pvQueuedPayout(vault: Pick<PvVault, "totalShares" | "withdrawDelaySlots">, receipt: PvQueue, burn: bigint, f: Pick<PvPortfolioView, "capital" | "totalLockedMm">): bigint {
  const live = pvWithdrawPayout(burn, vault.totalShares, f);
  if (vault.withdrawDelaySlots === 0n || receipt.pendingWithdrawShares === 0n) return live;
  const cap = (burn * receipt.exitCapPayout) / receipt.pendingWithdrawShares;
  return live < cap ? live : cap;
}
/** What op 9 SettleMaturedWithdrawVault pays (85709e4): burn = the receipt's whole pendingWithdrawShares, payout =
 *  min(live, floor(pend * exitCapPayout / pend)) = min(live, exitCapPayout) — the queue cap applies whatever
 *  withdrawDelaySlots is (op 3 with delay 0 pays live). 0 when nothing is queued (op 9 then fails 512). */
export function pvSettlePayout(vault: Pick<PvVault, "totalShares">, receipt: PvQueue, f: Pick<PvPortfolioView, "capital" | "totalLockedMm">): bigint {
  const pend = receipt.pendingWithdrawShares;
  if (pend === 0n) return 0n;
  const live = pvWithdrawPayout(pend, vault.totalShares, f), cap = (pend * receipt.exitCapPayout) / pend;
  return live < cap ? live : cap;
}
/** op 9's own checks in the program's order, null when it passes them (the core CPI / 510 exit gate come after):
 *  111 `owner` is not the receipt's owner, then the destination token account (505 not an initialised 165+ B classic SPL
 *  token account, 111 its owner field is not the receipt owner, 112 another mint), 501 lockup (also the slot of the last
 *  deposit while the vault holds a position: pass `f`), 512 nothing queued, 514 before withdrawUnlockSlot, 108 the burn
 *  would leave fewer than 1000 total shares. `dest` = the parsed token account (null = missing / not a token account). */
export function pvSettleProblem(vault: Pick<PvVault, "totalShares" | "lockupSlots">, receipt: Pick<PvReceipt, "owner" | "shares" | "lastDepositSlot" | "pendingWithdrawShares" | "withdrawUnlockSlot">,
  a: { owner: PublicKey; dest: { owner: PublicKey; mint: PublicKey; initialized: boolean } | null; quoteMint: PublicKey }, curSlot: bigint | number, f?: Pick<PvPortfolioView, "totalIm">): { code: number; why: string } | null {
  const slot = BigInt(curSlot);
  if (!a.owner.equals(receipt.owner)) return { code: 111, why: `the owner account ${a.owner.toBase58()} is not the receipt's owner ${receipt.owner.toBase58()}` };
  if (!a.dest || !a.dest.initialized) return { code: 505, why: "the destination is not an initialised classic SPL token account" };
  if (!a.dest.owner.equals(receipt.owner)) return { code: 111, why: `the destination token account belongs to ${a.dest.owner.toBase58()}, not to the receipt owner ${receipt.owner.toBase58()}` };
  if (!a.dest.mint.equals(a.quoteMint)) return { code: 112, why: `the destination's mint ${a.dest.mint.toBase58()} is not the Dex quote mint ${a.quoteMint.toBase58()}` };
  const ready = receipt.lastDepositSlot + vault.lockupSlots;
  if (slot < ready) return { code: 501, why: `slot ${slot} < unlock ${ready}` };
  if (f && f.totalIm > 0n && slot <= receipt.lastDepositSlot) return { code: 501, why: `the vault holds a position: not in the slot of the receipt's last deposit (${receipt.lastDepositSlot})` };
  const pend = receipt.pendingWithdrawShares;
  if (pend === 0n) return { code: 512, why: "no RequestWithdrawVault is queued on the receipt" };
  if (slot < receipt.withdrawUnlockSlot) return { code: 514, why: `slot ${slot} < the request's unlock ${receipt.withdrawUnlockSlot}` };
  if (pend > receipt.shares || receipt.shares > vault.totalShares || vault.totalShares - pend < DEAD_PV_SHARES) return { code: 108, why: `burn ${pend} outside the share bounds` };
  return null;
}
/** The largest burn of the receipt WithdrawVault accepts now, and what it pays: bounded by the receipt, by
 *  totalShares - 1000, by the queued shares (a vault with a withdraw delay) and by the free excess (largest B whose
 *  payout is <= freeExcess = what leaves 5 x the open inventory's initial margin behind). Slot gates (lockup, the request's timer) are pvWithdrawProblem's. */
export function vaultMaxBurn(vault: Pick<PvVault, "totalShares" | "withdrawDelaySlots">, f: Pick<PvPortfolioView, "capital" | "totalLockedMm" | "totalIm">, receipt: Pick<PvReceipt, "shares"> & PvQueue): { burn: bigint; payout: bigint; freeExcess: bigint } {
  const nav = pvNav(f), T = vault.totalShares, free = pvFreeExcess(f), queued = vault.withdrawDelaySlots > 0n;
  let burn = receipt.shares;
  const floorCap = T > DEAD_PV_SHARES ? T - DEAD_PV_SHARES : 0n;
  if (burn > floorCap) burn = floorCap;
  if (queued && burn > receipt.pendingWithdrawShares) burn = receipt.pendingWithdrawShares;
  if (nav > 0n) {
    // payout(B) = min(live(B), cap(B)) <= free as soon as ONE of the two is
    let byFree = ((free + 1n) * T - 1n) / nav;
    if (queued && receipt.exitCapPayout > 0n) { const byCap = ((free + 1n) * receipt.pendingWithdrawShares - 1n) / receipt.exitCapPayout; if (byCap > byFree) byFree = byCap; }
    if (burn > byFree && !(queued && receipt.exitCapPayout === 0n)) burn = byFree;
  }
  // a burn whose payout floors to 0 is ACCEPTED by the program and pays nothing (the core CPI and, since 9db4c10, the
  // 5 x IM gate are skipped): never offer it
  const payout = pvQueuedPayout(vault, receipt, burn, f);
  return payout === 0n ? { burn: 0n, payout: 0n, freeExcess: free } : { burn, payout, freeExcess: free };
}
/** WithdrawVault's own checks before the core CPI, null when `burn` passes: 501 lockup, 501 again for a withdraw in
 *  the slot of the receipt's last deposit while the vault holds a position (pass `f`: without it that rule is not
 *  looked at — it only matters with lockupSlots == 0), 108 share bounds and, in a vault with a withdraw delay, 512
 *  nothing queued / 513 burn above the queued shares / 514 the request's timer. The 5 x IM rule (510) is checked
 *  AFTER the payout: vaultMaxBurn sizes for it. */
export function pvWithdrawProblem(vault: Pick<PvVault, "totalShares" | "lockupSlots" | "withdrawDelaySlots">, receipt: Pick<PvReceipt, "shares" | "lastDepositSlot" | "pendingWithdrawShares" | "withdrawUnlockSlot">, burn: bigint, curSlot: bigint | number,
  f?: Pick<PvPortfolioView, "totalIm">): { code: number; why: string } | null {
  const ready = receipt.lastDepositSlot + vault.lockupSlots;
  if (BigInt(curSlot) < ready) return { code: 501, why: `slot ${curSlot} < unlock ${ready}` };
  if (f && f.totalIm > 0n && BigInt(curSlot) <= receipt.lastDepositSlot) return { code: 501, why: `the vault holds a position: no withdraw in the slot of the receipt's last deposit (${receipt.lastDepositSlot})` };
  if (burn <= 0n || burn > receipt.shares || receipt.shares > vault.totalShares) return { code: 108, why: `burn ${burn} outside 1..${receipt.shares}` };
  if (vault.totalShares - burn < DEAD_PV_SHARES) return { code: 108, why: `burn would leave fewer than ${DEAD_PV_SHARES} total shares` };
  if (vault.withdrawDelaySlots === 0n) return null;
  if (receipt.pendingWithdrawShares === 0n) return { code: 512, why: "no RequestWithdrawVault is queued on the receipt" };
  if (burn > receipt.pendingWithdrawShares) return { code: 513, why: `burn ${burn} > the ${receipt.pendingWithdrawShares} queued shares` };
  if (BigInt(curSlot) < receipt.withdrawUnlockSlot) return { code: 514, why: `slot ${curSlot} < the request's unlock ${receipt.withdrawUnlockSlot}` };
  return null;
}
/** RequestWithdrawVault's own checks, null when `shares` can be queued: 108 share bounds, 515 a request is queued
 *  already (CancelWithdrawVault first). */
export function pvRequestProblem(vault: Pick<PvVault, "totalShares">, receipt: Pick<PvReceipt, "shares" | "pendingWithdrawShares">, shares: bigint): { code: number; why: string } | null {
  if (shares <= 0n || shares > receipt.shares || receipt.shares > vault.totalShares) return { code: 108, why: `shares ${shares} outside 1..${receipt.shares}` };
  if (vault.totalShares - shares < DEAD_PV_SHARES) return { code: 108, why: `the request would leave fewer than ${DEAD_PV_SHARES} total shares` };
  if (receipt.pendingWithdrawShares !== 0n) return { code: 515, why: `${receipt.pendingWithdrawShares} shares are queued already` };
  return null;
}
/** The first slot a WithdrawVault of the receipt's queued shares (delay 0: of any of its shares) passes the slot
 *  gates, or null when the vault has a withdraw delay and nothing is queued (RequestWithdrawVault first). Pass `f`
 *  like pvWithdrawProblem: while the vault holds a position the slot of the last deposit itself is excluded (#140.3;
 *  it only matters with lockupSlots == 0). */
export function pvWithdrawReadySlot(vault: Pick<PvVault, "lockupSlots" | "withdrawDelaySlots">, receipt: Pick<PvReceipt, "lastDepositSlot" | "pendingWithdrawShares" | "withdrawUnlockSlot">,
  f?: Pick<PvPortfolioView, "totalIm">): bigint | null {
  let lock = receipt.lastDepositSlot + vault.lockupSlots;
  if (f && f.totalIm > 0n && lock <= receipt.lastDepositSlot) lock = receipt.lastDepositSlot + 1n;
  if (vault.withdrawDelaySlots === 0n) return lock;
  if (receipt.pendingWithdrawShares === 0n) return null;
  return lock > receipt.withdrawUnlockSlot ? lock : receipt.withdrawUnlockSlot;
}
/** The AMM-exit gate of ops 7 / 8 (handleRequestVaultAmmExit / handleCancelVaultAmmExit), from the vault and its
 *  portfolio as they are: `shortfall` = the queue is short of cash (pendVal > capital) or what stays after it would
 *  carry more than a fifth of its equity as initial margin. requestCode / cancelCode = what op 7 / op 8 of the PINNED
 *  build (a5dd64b) would fail with in the vault program (null = it passes on to the matcher, which may still answer
 *  607 / 608 / 600); cancelCodePre181 = op 8 of round 13's vault (1fe22d9 bytes: P == 0 or no shortfall, no unlock check). */
export function pvAmmExitGate(vault: Pick<PvVault, "totalShares" | "totalPendingShares">, f: Pick<PvPortfolioView, "capital" | "totalLockedMm" | "totalIm">):
  { pending: bigint; pendVal: bigint; nav: bigint; remEq: bigint; shortfall: boolean; requestCode: number | null; cancelCode: number | null; cancelCodePre181: number | null; why: string } {
  const T = vault.totalShares, P = vault.totalPendingShares, nav = pvNav(f);
  const pendVal = T === 0n ? 0n : (P * nav) / T, remEq = nav >= pendVal ? nav - pendVal : 0n;
  const shortfall = pendVal > f.capital || (f.totalIm > 0n && f.totalIm > remEq / 5n);
  const requestCode = !(T > 0n && P > 0n && P <= T) ? 512 : !shortfall ? 517 : null;
  const cancelCode = P === 0n ? null : 515;
  const cancelCodePre181 = P === 0n ? null : !(T > 0n && P <= T) || shortfall ? 515 : null;
  const why = `pending ${P} of ${T} shares = ${pendVal} atoms of NAV ${nav} vs free capital ${f.capital}; after it ${remEq} of equity carries totalIm ${f.totalIm} (a fifth: ${remEq / 5n}) -> ${shortfall ? "SHORTFALL" : "no shortfall"}`;
  return { pending: P, pendVal, nav, remEq, shortfall, requestCode, cancelCode, cancelCodePre181, why };
}
// ---------------------------------------------------------------- discovery
/** Live receipts (152 B "PVLR") of the vault program, optionally of one vault / owner. The 88 B receipts of the
 *  2bb0aa2 build are NOT matched: a scan for leftovers of an older build must filter on its own sizes. */
export async function discoverVaultReceipts(conn: Connection, vaultProgram: PublicKey, opts: { vault?: PublicKey; owner?: PublicKey } = {}) {
  const magic = Buffer.alloc(4); magic.writeUInt32LE(MAGIC_PVREC, 0);
  const filters: GetProgramAccountsFilter[] = [{ dataSize: PV_RECEIPT_SIZE }, { memcmp: { offset: 0, bytes: magic.toString("base64"), encoding: "base64" } },
    ...(opts.vault ? [{ memcmp: { offset: PvRecOff.vault, bytes: opts.vault.toBase58() } }] : []),
    ...(opts.owner ? [{ memcmp: { offset: PvRecOff.owner, bytes: opts.owner.toBase58() } }] : [])];
  const res = await conn.getProgramAccounts(vaultProgram, { commitment: "confirmed", filters });
  return res.map(({ pubkey, account }) => ({ address: pubkey, lamports: account.lamports, data: parsePvReceipt(Buffer.from(account.data)) }));
}

