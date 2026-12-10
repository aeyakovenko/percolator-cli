/**
 * The ONE deployed ABI this client speaks, and the rules of it that are not a byte layout (layouts: constants.ts).
 *
 * Live code = lean-mainnet-v5.json `programs` (round 8): six ELFs of percolator-lean 2bb0aa2 — percolator and
 * oracle_amm_matcher are the c1edaff builds (percolator: 6addc73 since 2026-12-10 ~02:25 UTC), oracle_adapter and reward_module the 6addc73 builds (upgraded in place 2026-12-10 ~00:40 UTC),
 * insurance_module the 1bcb95f build, upgraded IN PLACE by the round-8 migration, and percolator_vault, deployed new
 * in round 8 (LEAN_CODE). Every earlier ABI /
 * revision this client used to carry (r4 e3e534d, v2 06b4f17 … 55c7815, the 152 B / 88 B insurance accounts of the
 * module before 1bcb95f) is in git history only.
 *
 * What the programs do (each line was a per-revision switch once; all of them are now simply true):
 *   core        V == SPL == C + I + R + F + B (Dex.totalBuffer). No admin key, no create fee, no surplus bucket.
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
 *               trailing), then ResolveMarket, then ClaimResolved pays the winners. UpdateOracle takes the funding
 *               from the oracle authority, capped by oracleFundingCapE6, and nets it with the price move into one
 *               side payment. A clamped fill must stay within imBps - mmBps of the mark, which is also the band a
 *               matcher is handed. The core emits no log events.
 *   adapter     the crank pays funding only on a market with a cap (fundingCfg != 0), clamped to the core's cap;
 *               InitAdapter refuses maxFeedAge > 9000.
 *   matcher     the ctx pins its Dex and its LP portfolio and quotes for that portfolio only; every parameter is
 *               frozen at init; no inventory-skew rebate on a reducing fill while the market has an ADL haircut.
 *   insurance   pool PDA seeds ["ins_pool", market, cooldownSlots u64 LE (, withdrawDelaySlots u64 LE when > 0)];
 *               pools are 160 B, receipts 104 B (smaller ones of earlier builds are refused); a fresh receipt signs
 *               its first deposit; deposits need an ACTIVE market under its front cap and may carry minShares; the
 *               cooldown counts from the exact deposit slot; a pool with a withdraw delay pays only a matured
 *               RequestWithdraw (which never expires).
 *   vault       an adminless share vault whose PDA owns a percolator Portfolio (the OracleAmm's LP): anybody deposits
 *               and withdraws pro rata at NAV = capital + locked margin, after the vault's lockup since the receipt's
 *               last deposit; a withdrawal must leave the initial margin of the open inventory (percolator-vault.ts).
 *   reward      InitReward refuses delegated / closable token accounts and the wider Token-2022 extension set;
 *               StartEpoch rejects a pot whose virtual bids would exceed 2^62 - 1.
 */
import { DEX_SIZE, K_SCALE, K_ZERO, ADL_ONE } from "./constants.js";

export type LeanProgram = "percolator" | "oracle_adapter" | "reward_module" | "insurance_module" | "oracle_amm_matcher" | "percolator_vault";
export const LEAN_PROGRAMS: readonly LeanProgram[] = ["percolator", "oracle_adapter", "reward_module", "insurance_module", "oracle_amm_matcher", "percolator_vault"];
/** percolator-lean commit whose build is deployed (the manifest's `commit`) */
export const LEAN_REV = "2bb0aa2";
/** The deployed ELFs: exact length + sha256 (== lean-mainnet-v5.json programs.*), and the first commit that built each
 *  one byte for byte (built from the tarballs with the pinned lean-svm: lean-devnet/{42efdfa,2e5f160,cac0572,r8}/README.md). */
export const LEAN_CODE: Readonly<Record<LeanProgram, { len: number; sha256: string; since: string }>> = {
  percolator: { len: 90_472, sha256: "7f1b1f4f6802c1ba6d056935a8c213ff12205bc3798cffe70da1195d3a114f00", since: "6addc73" },
  oracle_adapter: { len: 23_848, sha256: "61f1be99c27af91f249da9035303fa71283805b82b0b80534d9f8ac846367b18", since: "6addc73" },
  reward_module: { len: 27_112, sha256: "c6350f5297b41392e34fef6752b56f9632d033acddaaf440357a312766ebde89", since: "6addc73" },
  insurance_module: { len: 19_120, sha256: "0eb4e2422a8e90fa056d8fa65466776aeac2dd150bd9ea051fcfc5972e2c97a3", since: "1bcb95f" },
  oracle_amm_matcher: { len: 25_912, sha256: "f162e6926b2292fb54dfb71eb0fefe31c7d2f413ff7f4d74b4ab65ad7ab3156f", since: "c1edaff" },
  // NEW in round 8 (a new program id): the LP vault. Built at 2bb0aa2 and, byte-identical, at upstream 19fb739.
  percolator_vault: { len: 31_248, sha256: "2aa0f108032003e0f72e390d2b701c7db80e59bc3af6765d20d1fe2c966ebdcb", since: "2bb0aa2" },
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
