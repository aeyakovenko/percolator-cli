/**
 * The ONE deployed ABI this client speaks, and the rules of it that are not a byte layout (layouts: constants.ts).
 *
 * The code = the six ELFs of ROUND 16: percolator-lean 85709e4 (LEAN_REV), --certify-strict (frozen read-only in
 * /home/ubuntu/build-tree/frozen-85709e4; proofs green, #198 restored the vault trace rows with Op 9). Program source ==
 * round 15's (a653dcf) plus ONE vault change, percolator-lean #194: PercolatorVault Op 9 SettleMaturedWithdrawVault — any
 * keeper settles a MATURED queued withdrawal (whole request, min(live, exitCapPayout), paid only to the receipt owner's own
 * USDC token account, after lockup + unlock), so a departed LP's dust request can no longer pin op 8 (CancelVaultAmmExit,
 * still refused 515 while anything is queued: #189). percolator, oracle_adapter, reward_module, insurance_module and
 * oracle_amm_matcher are BYTE-IDENTICAL to round 15's ELFs; only percolator_vault differs. ABI / layouts / every other
 * error code are round 15's. LIVE on mainnet since 2026-12-16 ~12:07 UTC on NEW ids (lean-mainnet-v13.json); upgrade keys
 * BURNED 2026-12-16 ~13:50 UTC (formerly the funder). Round 15 (retired: a653dcf bytes on the ids lean-mainnet-v12.json
 * records, upgrade keys burned 2026-12-16; its vault has NO op 9: 123) is verified from that manifest inside
 * scripts/lean-mainnet-r16-migrate.ts only. History: round 15 moved off round 14 (a5dd64b, lean-mainnet-v11.json; #192 core
 * op 13 dust clear) with scripts/lean-mainnet-r15-migrate.ts; round 14 off round 13 (1fe22d9, lean-mainnet-v10.json; its
 * vault had the pre-#181 op 8 gate) with scripts/lean-mainnet-r14-migrate.ts;
 * round 13 off round 12 (d8dee78, lean-mainnet-v9.json) with scripts/lean-mainnet-r13-migrate.ts; round 12 off round 11
 * (core 05ee246, oracle_adapter / insurance_module 747e2c9, reward_module 4f1083d, oracle_amm_matcher e9d9b6f,
 * percolator_vault f55ecf6 — lean-mainnet-v8.json) with scripts/lean-mainnet-r12-migrate.ts.
 * Behaviour this client speaks for the new build and must NOT send to the round-11 programs: an OPEN PercolatorVault's
 * DepositVault / WithdrawVault (ACTIVE market) carry `spotAlign` (the bound ctx + one live feed per open-leg market; mark ==
 * feed, 509 otherwise); insWithdraw's optional 17-byte minPayout (515); EpochState 112 B (EPOCH_SIZE_V2). Unchanged for both:
 * the 1,856 B ctx (matcher source unchanged since e9d9b6f), the 304 B vault / 152 B vault receipt, 168 B pools / 136 B
 * receipts (InitPool rent floor 2,060,160), the 464 B Market / 976 B Portfolio / 136 B Dex; classic SPL-Token collateral only
 * (Token-2022 support of d381ea9 is not used: mint and Dex vault must be owned by the token program passed).
 *
 * What the programs do (each line was a per-revision switch once; all of them are now simply true):
 *   core        V == C + I + R + F + B (Dex.totalBuffer), V <= SPL (donations to the vault token account are surplus). No admin key, no create fee, no surplus bucket.
 *               100 % of every trade fee goes to the market's reward pot; CreateMarket needs minMm > 0 and, with
 *               tradeFeeBps > 0, a rewardRecipient. Insurance: anybody deposits (op 8), only Market.insuranceAuth
 *               withdraws (op 9) — LP shares live in the InsuranceModule. Bounded fronting (maxFrontBps): an unpaid
 *               front stays owed until ResolveMarket. Bad debt is paid by the market's buffer (ops 24 / 25); a charge
 *               that leaves the buffer at 0 puts an ACTIVE market into WINDDOWN. Liquidate mode 0 needs a shortfall
 *               (a solvent under-margined leg is taken over, mode 1); the fee is flat floor(notional * liqFeeBps / 1e4).
 *               Margins are measured on ceil(rawB * oi / raw) plus an ADL dust margin (core-math.ts); a mode-0 close
 *               that would leave a side under adl 1e6, or that takes the whole remaining OI while its own side keeps
 *               other legs, winds the market down instead. WINDDOWN is emptied leg by leg with op 13 (no exit
 *               window; a close that leaves a shortfall needs the portfolio's other legs fresh and their Markets
 *               trailing), then ResolveMarket, then ClaimResolved pays the winners. On an ACTIVE market op 13 clears a
 *               leg whose side has no oi or (since a653dcf, #192) whose close cap is 0 (simWindDownCloseLeg).
 *               UpdateOracle takes the funding
 *               from the oracle authority, capped by oracleFundingCapE6, and nets it with the price move into one
 *               side payment. A clamped fill must stay within imBps - mmBps of the mark, which is also the band a
 *               matcher is handed. The core emits no log events.
 *   adapter     the crank pays funding only on a market with a cap (fundingCfg != 0), clamped to the core's cap;
 *               InitAdapter refuses maxFeedAge > 9000.
 *   matcher     the ctx pins its Dex and its LP portfolio and quotes for that portfolio only; every parameter is
 *               frozen at init; no inventory-skew rebate on a reducing fill while the market has an ADL haircut.
 *   insurance   pool PDA seeds ["ins_pool", market, cooldownSlots u64 LE (, withdrawDelaySlots u64 LE when > 0)];
 *               pools are 168 B (bound to the marketId), receipts 136 B (smaller ones of earlier builds are refused); a pool is over the market's
 *               insurance (kind 0) or its buffer (kind 1, seed "buf_pool", core ops 24 / 25); a fresh receipt signs
 *               its first deposit; deposits need an ACTIVE market under its front cap and may carry minShares; the
 *               cooldown counts from the exact deposit slot; a pool with a withdraw delay pays only a matured
 *               RequestWithdraw (which never expires), capped at the shares' value when it was queued.
 *   vault       an adminless share vault whose PDA owns a percolator Portfolio (the OracleAmm's LP): anybody deposits
 *               and withdraws pro rata at NAV = capital + locked margin, after the vault's lockup since the receipt's
 *               last deposit; a withdrawal must leave the initial margin of the open inventory; a deposit needs an
 *               oracle update of every open leg's market in its own slot; anybody may start / stop the ctx's exit
 *               cooldown for the vault's LP: the start (op 7) gated on the queued shares' cash shortfall, the stop (op 8)
 *               only with NOTHING queued (a5dd64b, #189; percolator-vault.ts pvAmmExitGate); since 85709e4 (#194, round
 *               16) anybody may settle a MATURED queued request with op 9 (paid to its owner; pvSettleMaturedWithdraw).
 *   reward      InitReward refuses delegated / closable token accounts and the wider Token-2022 extension set;
 *               StartEpoch rejects a pot whose virtual bids would exceed 2^62 - 1.
 */
import { DEX_SIZE, K_SCALE, K_ZERO, ADL_ONE } from "./constants.js";

export type LeanProgram = "percolator" | "oracle_adapter" | "reward_module" | "insurance_module" | "oracle_amm_matcher" | "percolator_vault";
export const LEAN_PROGRAMS: readonly LeanProgram[] = ["percolator", "oracle_adapter", "reward_module", "insurance_module", "oracle_amm_matcher", "percolator_vault"];
/** percolator-lean commit whose build this client pins (the manifest's `commit`). Round 16 (LIVE since 2026-12-16,
 *  lean-mainnet-v13.json; upgrade keys burned 2026-12-16): round 15's program source + the #194 vault Op 9
 *  (SettleMaturedWithdrawVault), strict-certified at 85709e4. Round 15's programs (a653dcf bytes, lean-mainnet-v12.json
 *  records their len / sha256 — the r16 migration reads them from there as OLD_CODE) are retired; LEAN_MAINNET
 *  (constants.ts) names the round-16 ids. */
export const LEAN_REV = "85709e4";
/** The pinned ELFs: exact length + sha256 (/home/ubuntu/build-tree/frozen-85709e4; == lean-mainnet-v13.json programs.*,
 *  read back from mainnet after the round-16 smoke), and the first commit that built each one byte for byte: d2f1f65 for the four programs whose
 *  bytes are round 13's (lean-devnet/gate-d2f1f65, gate-1fe22d9, gate-a5dd64b), a653dcf for the core (#192; 6ad27d5 is the
 *  fix, a653dcf adds proofs only), 85709e4 for the vault (#194 op 9: PercolatorVault.lean is identical at 14c4c52, the fix;
 *  85709e4 is the strict-certified build with the #198 proof rows). ABI / layouts / error codes == round 15; vault op 9 is the one behaviour change. */
export const LEAN_CODE: Readonly<Record<LeanProgram, { len: number; sha256: string; since: string }>> = {
  percolator: { len: 113_664, sha256: "a79323f143268571169ff496118d9e8149e0eb942297a40779e5280d0d947e26", since: "a653dcf" },
  oracle_adapter: { len: 25_152, sha256: "2b4c1e5a6cffe48634e00213b1ff4a4a5c15350a540b7c4b0dc0b957beba4182", since: "d2f1f65" },
  reward_module: { len: 38_280, sha256: "90d26feb8c8fe1aa06a8996db790700d1595ae8a6e2c246ae9ca5804d4bfc097", since: "d2f1f65" },
  insurance_module: { len: 28_056, sha256: "6602dad35552568a7d97a3d61a654cad4724868d32cfb650bab12ac0fd111164", since: "d2f1f65" },
  oracle_amm_matcher: { len: 35_472, sha256: "763e3465f58fa70bfe94f40ab688420fdfd240a9e89bbb52ea3fa634757990bc", since: "d2f1f65" },
  percolator_vault: { len: 69_120, sha256: "abffc0196a2bdc86a626a7eb5907c8e02cafad9fe3747482a328303d870ec4e2", since: "85709e4" },
};

/** The ABI tag a manifest must carry ("v2": the name the live manifests were written with). Throws on anything else —
 *  a manifest of another ABI must never be run with this client. */
export const MANIFEST_ABI = "v2";
export function manifestAbi(m: { abi?: unknown } | null | undefined): typeof MANIFEST_ABI {
  if (m?.abi !== MANIFEST_ABI) throw new Error(`manifest abi "${String(m?.abi ?? "(none)")}" is not "${MANIFEST_ABI}": this client speaks only the live ABI (older ones: git history)`);
  return MANIFEST_ABI;
}
/** Refuse to run a manifest against a DEX of another ABI (call at keeper start with the on-chain Dex account size). */
export function assertManifestAbi(m: { abi?: unknown } | null | undefined, dexSize: number): void {
  manifestAbi(m);
  if (dexSize !== DEX_SIZE) throw new Error(`manifest says abi "${MANIFEST_ABI}" but its dex account is ${dexSize} B, not ${DEX_SIZE} B`);
}

/** Core opening-spread cap in bps of the mark (error 130 beyond floor(mark * cap / 1e4)): imBps - mmBps. */
export const openSpreadCapBps = (m: { imBps: bigint; mmBps: bigint }): bigint => m.imBps - m.mmBps;
/** The bps value the core hands a matcher for this market (offer u64 @40; the OracleAmm builds its 604 band from it):
 *  the opening cap. */
export const matcherBandBps = openSpreadCapBps;

/** Why CreateMarket would reject this fundingCfg, or null. 0 = the market never carries funding; otherwise ONLY bits
 *  32..47 are read: maxFund8hBps, 1..1000. */
export function fundingCfgProblem(p: { fundingCfg: bigint }): string | null {
  if (p.fundingCfg === 0n) return null;
  const maxFund = (p.fundingCfg >> 32n) & 0xffffn;
  return maxFund < 1n || maxFund > 1000n ? "maxFund8hBps must be 1..1000" : null;
}
/** fundingCfg for CreateMarket: only the cap is read (bits 32..47). */
export function packFundingCap(maxFund8hBps: number): bigint {
  if (!Number.isInteger(maxFund8hBps) || maxFund8hBps < 1 || maxFund8hBps > 1000) throw new RangeError("packFundingCap: maxFund8hBps must be 1..1000");
  return BigInt(maxFund8hBps) << 32n;
}
/**
 * UpdateOracle: the largest fundE6 (quote atoms per unit of position, charged to the side `fundSign` names: 0 = longs
 * pay, 1 = shorts pay) the oracle authority may pass together with `newPrice` at `curSlot`. 0 on an empty market or
 * with fundingCfg == 0 (there any non-zero funding — or fundSign != 0 — is 104). Throws when the price move itself is
 * outside the clamp (104 before the funding is looked at).
 */
export function oracleFundingCapE6(m: { markPrice: bigint; maxMoveBps: bigint; fundingCfg: bigint; lastOracleSlot: bigint; oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint }, newPrice: bigint, curSlot: bigint): bigint {
  if (m.oiLong === 0n && m.oiShort === 0n && m.rawBasisLong === 0n && m.rawBasisShort === 0n) return 0n;
  const dt = curSlot - m.lastOracleSlot;
  const effMove = dt === 1n && m.maxMoveBps > 1n ? m.maxMoveBps >> 1n : m.maxMoveBps;
  const maxAllowed = (m.markPrice * effMove) / 10_000n;
  const diff = newPrice >= m.markPrice ? newPrice - m.markPrice : m.markPrice - newPrice;
  if (diff > maxAllowed) throw new Error(`oracleFundingCapE6: the move ${diff} exceeds the clamp ${maxAllowed}`);
  if (m.fundingCfg === 0n) return 0n;
  const maxFundE6 = ((m.fundingCfg >> 32n) & 0xffffn) * 100n, rem = maxAllowed - diff;
  const dtCap = dt < 720_000n ? dt : 720_000n;
  const byRate = dtCap <= 0n || rem === 0n ? 0n : (m.markPrice * (maxFundE6 * dtCap)) / (1_000_000n * 72_000n);
  return byRate < rem ? byRate : rem;
}
/**
 * Net funding a market has paid since its creation, read from its K indices: quote atoms (E6) per 1.0 unit of
 * position, > 0 = the LONG side received it (the shorts paid), < 0 = the longs paid.
 *   kLong - K_ZERO = +(mark - initPrice + F) x K_SCALE,  kShort - K_ZERO = -(mark - initPrice + F) x K_SCALE
 * holds exactly while neither side was ever ADL-reduced, so F = (kLong - K_ZERO) / K_SCALE - (mark - initPrice).
 * `initPrice` = the CreateMarket price (manifest markets[sym].initPrice). null when an ADL haircut is or was active
 * (adl != ADL_ONE now, or the two K are no longer mirror images): the identity does not hold then.
 */
export function oracleFundingNetE6(m: { markPrice: bigint; kLong: bigint; kShort: bigint; adlLong: bigint; adlShort: bigint }, initPrice: bigint): bigint | null {
  if (m.adlLong !== ADL_ONE || m.adlShort !== ADL_ONE || m.kLong - K_ZERO !== K_ZERO - m.kShort) return null;
  const d = m.kLong - K_ZERO;
  if (d % K_SCALE !== 0n) return null;
  return d / K_SCALE - (m.markPrice - initPrice);
}

/** a + b mod 2^64 — how the program advances Market.cumFronted / cumRepaid / cumBadDebtPaid (the counters WRAP). */
export const wrapAdd64 = (a: bigint, b: bigint): bigint => (a + b) & ((1n << 64n) - 1n);
/** counter delta `after - before` mod 2^64: the amount that flowed between two reads of a wrapping counter. Never
 *  compare the raw values with < / >. */
export const wrapSub64 = (after: bigint, before: bigint): bigint => (after - before) & ((1n << 64n) - 1n);
/**
 * Front-counter identity: insFronted + cumRepaid == cumFronted (mod 2^64) on every ACTIVE / WINDDOWN market. null =
 * holds, or the market is RESOLVED (ResolveMarket zeroes insFronted without touching the counters: the unpaid front is
 * then cumFronted - cumRepaid).
 */
export function frontCounterProblem(m: { status: number; insFronted: bigint; cumFronted: bigint; cumRepaid: bigint }): string | null {
  if (m.status > 1) return null;
  return wrapAdd64(m.insFronted, m.cumRepaid) === m.cumFronted ? null
    : `insFronted ${m.insFronted} + cumRepaid ${m.cumRepaid} != cumFronted ${m.cumFronted} (mod 2^64)`;
}
