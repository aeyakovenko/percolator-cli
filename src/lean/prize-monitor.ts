/**
 * Pure decode/validate/key logic for the prize monitor (scripts/_lean-oi-monitor.ts).
 * Input = the three accounts of ONE getMultipleAccountsInfo snapshot: [market, vaultPortfolio, userLong].
 *
 * A prize portfolio's value is free `capital` + `totalLockedMm`: opening/closing a position only moves
 * collateral between the two, so the sum is what a thief would have to shrink.
 * Every account is validated (owner == percolator program, exact size, magic); a mismatch is surfaced
 * as an explicit problem (and is part of the change key) instead of decoding garbage.
 */
import { parseInsPool, parseModuleInsReceipt, insShareValue, INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, MAGIC_INS_POOL, MAGIC_INS_RECEIPT } from "./insurance-module.js";
import { PublicKey } from "@solana/web3.js";
import {
  MAGIC, MARKET_SIZE, PORTFOLIO_SIZE, MktOff, PflOff, LegOff, MAX_LEGS,
  ORACLE_AMM_CTX_SIZE, CUSTOM_FEED_ACCOUNT_SIZE, FEED_SIZE, REWARD_CFG_SIZE, MAGIC_REWARD,
} from "./constants.js";
import { LEAN_ABI, abiOfSize, oracleFundingNetE6, type LeanAbi, type MarketLayout } from "./abi.js";
import { parseOracleAmmCtx, parseFeed, parseRewardCfg } from "./parsers.js";
import { marketState, portfolioState, unsettledPnl, legNotional, type MktState } from "./liquidator.js";

export interface RawAccount { owner: PublicKey; data: Uint8Array }
export interface PrizePortfolio { state: "ok" | "closed" | "invalid"; capital: bigint; lockedMm: bigint; value: bigint }
export interface PrizeSnapshot {
  marketOk: boolean; insurance: bigint; status: string; mark: bigint;
  vaultPfl: PrizePortfolio; userLong: PrizePortfolio;
  /** validation failures (empty = healthy) */
  problems: string[];
  /** change-detection key: prizes rounded to 0.01 USDC + status + problems */
  key: string;
  /** `insurance=$.. | vaultPfl=$.. | userLong=$.. | status=.. | mark=$..` (+ ` | ALERT=..` when problems) */
  line: string;
}

const STATUS_NAMES = ["Active", "WindDown", "Resolved", "Tombstoned"];
const usd = (n: bigint) => (Number(n) / 1e6).toString();
const cents = (n: bigint) => (n / 10_000n).toString(); // round to 0.01 USDC — ignore sub-cent dust
const buf = (a: RawAccount) => Buffer.from(a.data.buffer, a.data.byteOffset, a.data.length);

/** null if `a` is a well-formed account of `programId` with the given size + magic, else the reason. */
export function validateAccount(a: RawAccount, programId: PublicKey, size: number, magic: number): string | null {
  if (!a.owner.equals(programId)) return `owner ${a.owner.toBase58()} != program ${programId.toBase58()}`;
  if (a.data.length !== size) return `size ${a.data.length} != ${size}`;
  const m = buf(a).readUInt32LE(0);
  if (m !== magic) return `magic 0x${m.toString(16)} != 0x${magic.toString(16)}`;
  return null;
}

function portfolio(name: string, a: RawAccount | null, programId: PublicKey, problems: string[]): PrizePortfolio {
  if (!a) return { state: "closed", capital: 0n, lockedMm: 0n, value: 0n };
  const bad = validateAccount(a, programId, PORTFOLIO_SIZE, MAGIC.PORTFOLIO);
  if (bad) { problems.push(`${name}: ${bad}`); return { state: "invalid", capital: 0n, lockedMm: 0n, value: 0n }; }
  const b = buf(a);
  const capital = b.readBigUInt64LE(PflOff.capital), lockedMm = b.readBigUInt64LE(PflOff.totalLockedMm);
  return { state: "ok", capital, lockedMm, value: capital + lockedMm };
}

/** Market offsets for an EXPECTED market size: the ABI table when the size is a known ABI's (416 = r4, 400 = v2 @ 1ec11db),
 *  else the r4 table. NOTE: 400 B was ALSO the size of the round-3 market (r4 offsets for the fields read here; its
 *  programs were closed in 2026-11). decodeBountySnapshot reads a 400 B market as v2; the legacy decodePrizeSnapshot keeps
 *  the r4 offsets unless told `abi: "v2"`. */
const mktOffFor = (marketSize: number, abi?: LeanAbi): MarketLayout => LEAN_ABI[abi ?? abiOfSize("market", marketSize) ?? "r4"].mkt;

/**
 * @param accounts   [market, vaultPortfolio, userLong] from one getMultipleAccountsInfo call
 * @param marketSize expected Market account size (default MARKET_SIZE = 416, 9b45ad1). The fields read
 *                   here (status@4, mark@112, insurance@224) sit at the same offsets in the 400-byte
 *                   round-3 layout, so pass 400 to watch a round-3 market.
 * @param abi        offsets to read with: "r4" (default — LEGACY single-market monitor: also for the 400-byte round-3
 *                   layout) or "v2" (a 400-byte 1ec11db market: pass marketSize 400 AND abi "v2").
 */
export function decodePrizeSnapshot(
  programId: PublicKey, accounts: readonly (RawAccount | null)[], marketSize: number = MARKET_SIZE, abi: LeanAbi = "r4",
): PrizeSnapshot {
  if (accounts.length !== 3) throw new Error(`decodePrizeSnapshot: expected 3 accounts, got ${accounts.length}`);
  const [mkt, vp, ul] = accounts;
  const problems: string[] = [];
  let marketOk = false, insurance = 0n, status = "MISSING", mark = 0n;
  if (!mkt) problems.push("market: account not found");
  else {
    const bad = validateAccount(mkt, programId, marketSize, MAGIC.MARKET);
    if (bad) { problems.push(`market: ${bad}`); status = "INVALID"; }
    else {
      const b = buf(mkt);
      marketOk = true;
      const O = mktOffFor(marketSize, abi);
      insurance = b.readBigUInt64LE(O.insurance);
      mark = b.readBigUInt64LE(O.markPrice);
      status = STATUS_NAMES[b.readUInt8(O.status)] ?? `?${b.readUInt8(O.status)}`;
    }
  }
  const vaultPfl = portfolio("vaultPfl", vp, programId, problems);
  const userLong = portfolio("userLong", ul, programId, problems);
  const pKey = (p: PrizePortfolio) => (p.state === "ok" ? cents(p.value) : p.state);
  const pShow = (p: PrizePortfolio) => (p.state === "ok" ? usd(p.value) : p.state.toUpperCase());
  const key = `${marketOk ? cents(insurance) : status}|${pKey(vaultPfl)}|${pKey(userLong)}|${status}|${problems.join(";")}`;
  const line = `insurance=$${marketOk ? usd(insurance) : status} | vaultPfl=$${pShow(vaultPfl)} | userLong=$${pShow(userLong)} | status=${status} | mark=$${marketOk ? usd(mark) : status}`
    + (problems.length ? ` | ALERT=${problems.join("; ")}` : "");
  return { marketOk, insurance, status, mark, vaultPfl, userLong, problems, key, line };
}

// ---------------------------------------------------------------- multi-market bounty snapshot (round-4 ETH expansion)
export interface BountyMarketSpec { symbol: string; marketSize?: number;
  /** the market's address: needed to value a "position" portfolio (its legs name their market by address) */
  key?: PublicKey;
  /** v2 @ 1ec11db only: the key the manifest records as the market's insuranceAuth (the ONLY key that can withdraw its
   *  insurance — a wallet, the InsuranceModule pool PDA, or null for the zero key). When given it is compared with the
   *  on-chain field: a mismatch is an ALERT (the insurance prize would belong to somebody else). */
  insuranceAuth?: PublicKey | null;
  /** v2 @ a603814 only: the key the manifest records as the market's bufferAuth (null = zero key, donate-only). When
   *  given, a different on-chain key is an ALERT. */
  bufferAuth?: PublicKey | null;
  /** v2 @ a603814 only: ALERT while the market is ACTIVE and its buffer is BELOW this many atoms. Default 1: an ACTIVE
   *  market with an EMPTY buffer is reported (the next bankruptcy, of any size, winds it down in the liquidation
   *  itself). Pass 0n for a market that is run without a buffer on purpose. */
  bufferFloor?: bigint;
  /** v2 market with a funding cap only: the CreateMarket price (manifest markets[sym].initPrice). With it the line
   *  shows the net funding paid since birth, read from the K indices (abi.ts oracleFundingNetE6). */
  initPrice?: bigint }
export interface BountyPortfolioSpec {
  name: string;
  /** "collateral": value = capital + totalLockedMm, keyed to 0.01 USDC (a loose-collateral / position prize: any move is news).
   *  "amm": value additionally includes the legs' stored posPnl and is keyed to whole dollars — an AMM LP's capital moves
   *  by cents with every hunter fill, which is not news; a >= $1 move is.
   *  "position" (the cross-amm layout: the cross portfolio and the LP that carries its opposite inventory): value =
   *  EQUITY = capital + totalLockedMm + stored posPnl + the legs' UNSETTLED PnL at the markets' present K (the markets
   *  must carry `key`). The line shows the legs and the leverage; the key is the legs (any change of a quantity is
   *  news) plus the equity in steps of max($1, 2 % of the open notional) — a leveraged position's equity moves with
   *  every tick of the mark, which is not news; a move of 2 % of its notional is. */
  mode: "collateral" | "amm" | "position";
}
export interface BountyMarketState { symbol: string; ok: boolean; insurance: bigint; status: string; mark: bigint; oiLong: bigint; oiShort: bigint; /** Market.rewardAccrued */ rewardAccrued: bigint;
  /** Market.insFronted (0 on a layout without it): insurance currently lent to winners — `insurance` is lower by this much until the
   *  losers repay it (v2 @ 1ec11db: or until the market is resolved with it unpaid, then it is lost) */
  insFronted: bigint;
  /** v2 @ 1ec11db: Market.insuranceAuth (null = zero key). undefined on a layout without the field (r4).
   *  VALUATION at 1ec11db: `insurance` (I_m) is cash that insuranceAuth can take out at any moment with one signature —
   *  a drop of `ins=` WITHOUT a matching `fronted=` is either that withdrawal or a theft of that key. For a module pool
   *  an LP's part is insShareValue(shares, pool.totalShares, market) (insurance-module.ts). */
  insuranceAuth?: PublicKey | null;
  /** v2 @ a603814 only (undefined on r4): Market.buffer (the bad-debt buffer; it pays a bankruptcy's shortfall, and a
   *  charge that leaves it at 0 winds the market down), Market.bufferAuth (null = zero key) and the wrapping counter
   *  cumBadDebtPaid (total the buffer has paid). A WINDDOWN market is an ALERT: every open leg is closed by anyone with
   *  op 13 (up to dcf6996 after windDownSlot + exitWindow; 06b4f17: at once). (Market.deficitMode no longer exists.) */
  buffer?: bigint; bufferAuth?: PublicKey | null; cumBadDebtPaid?: bigint;
  /** v2 market with an oracle-funding cap (Market.fundingCfg != 0; absent otherwise — r4 and the 06b4f17 round-5
   *  markets): the cap in bps per 8 h and the net funding since birth in quote atoms per 1.0 unit (> 0 = the longs
   *  received it); netLongE6 null = not derivable (no initPrice in the spec, or an ADL haircut). Shown, never keyed. */
  funding?: { capBps: number; netLongE6: bigint | null } }
export interface BountyPortfolioState extends PrizePortfolio { name: string; posPnl: bigint; legs: number;
  /** "position" mode only: unsettled PnL at the present K, open notional at the marks, the legs as text ("BTC L 69353 + ETH S 2298698") */
  unsettled?: bigint; notional?: bigint; legsText?: string }
export interface BountySnapshot {
  markets: BountyMarketState[]; portfolios: BountyPortfolioState[]; problems: string[]; key: string; line: string;
  /** present only when `extras.amm` was passed */
  amm?: BountyAmmState;
  /** present only when `extras.rewards` was passed (same order) */
  rewards?: BountyRewardState[];
  /** present only when `extras.insPools` was passed (same order) */
  insPools?: BountyInsPoolState[];
}

// ---- optional extras: the OracleAmm ctx (+ its pinned custom feeds) and the reward cfgs, read in the SAME snapshot
export interface BountyAmmFeedSpec { symbol: string; /** feed account address (cross-checked against the ctx slot's pinned feed) */ account: PublicKey; /** program that owns the feed account */ program: PublicKey }
export interface BountyAmmSpec { /** OracleAmmMatcher program (owner of the ctx) */ program: PublicKey; /** expected ctx size (default ORACLE_AMM_CTX_SIZE = 1,744 B, b8208ca) */ ctxSize?: number; feeds: BountyAmmFeedSpec[] }
export interface BountyRewardSpec { /** symbol of the market in `markets` this cfg pays out for */ symbol: string; /** reward-module program (owner of the cfg) */ program: PublicKey; /** the market's address (cross-checked against cfg.market) */ market?: PublicKey }
export interface BountyExtras {
  /** slot of the snapshot (`getMultipleAccountsInfoAndContext().context.slot`) — needed for the feed ages */
  slot?: bigint | number;
  amm?: BountyAmmSpec;
  rewards?: BountyRewardSpec[];
  /** v2 @ 1ec11db, markets whose insuranceAuth is an InsuranceModule pool: [pool, receipt] per entry, after the rewards */
  insPools?: BountyInsPoolSpec[];
}
/** The insurance PRIZE of a module-pool market is a receipt's LP shares, not Market.insurance (other LPs may deposit /
 *  withdraw next to it: `ins=` then moves without anything being stolen). */
export interface BountyInsPoolSpec { /** symbol of the market in `markets` */ symbol: string; /** InsuranceModule program (owner of pool + receipt) */ program: PublicKey;
  /** the pool PDA (== the market's insuranceAuth) */ pool: PublicKey; /** the market's address (cross-checked against pool.market) */ market?: PublicKey;
  /** owner the receipt must have */ owner?: PublicKey; /** the cooldown the pool was created with (a different value is an ALERT) */ cooldownSlots?: bigint }
export interface BountyInsPoolState { symbol: string; ok: boolean; totalShares: bigint; cooldownSlots: bigint;
  /** shares on OUR receipt; they only ever drop by a Withdraw signed by the receipt's owner */
  shares: bigint;
  /** what a Withdraw of all our shares pays now: floor(shares * I / totalShares) */
  cash: bigint;
  /** our pro-rata part of Market.insFronted: paid only if losers repay while we hold the shares, lost at resolve */
  fronted: bigint }
export interface BountyAmmFeedState { symbol: string; ok: boolean; price: bigint; publishSlot: bigint; /** slots since publish (null: unknown slot / invalid feed) */ age: bigint | null; maxFeedAge: bigint | null; stale: boolean }
export interface BountyAmmState {
  ok: boolean; paused: boolean; ownerBurned: boolean;
  baseSpreadBps: bigint; reduceSpreadBps: bigint; maxSkewBps: bigint; impactBps: bigint; confMultBps: bigint; maxUtilBps: bigint;
  crossBetaBps: bigint; toxicFlowMaxBps: bigint; basisSurchargeBps: bigint; quadImpactBps: bigint; volMultBps: bigint; ewmaDecaySlots: bigint;
  /** per allow-listed market: `marketId:maxInvQty/maxFillQty/maxFeedAge/tradeFeeBps` */
  slots: string[];
  feeds: BountyAmmFeedState[];
}
export interface BountyRewardState {
  symbol: string; ok: boolean;
  /** Market.rewardAccrued — fees accrued in the DEX vault, not yet pulled by StartEpoch */
  accrued: bigint;
  /** cfg.rolloverQuote — unsold quote carried into the next epoch */
  rollover: bigint;
  /** accrued + rollover: what the NEXT StartEpoch would auction (RewardModule.lean:16-17, 667-668) */
  pot: bigint;
  /** cfg.activeQuote — the pot of the epoch currently being auctioned (0 = none) */
  activeQuote: bigint; activeEpochId: bigint; pendingClaims: bigint;
}

/**
 * Multi-market / multi-target variant of `decodePrizeSnapshot`.
 * @param accounts ONE getMultipleAccountsInfo result ordered [market_0..market_{m-1}, portfolio_0..portfolio_{p-1}].
 * Line: `BTC ins=$.. status=.. mark=$.. oi=L/S | ETH ins=.. | vaultPfl=$.. | userCross=$.. | ammLp=$..` (+ ` | ALERT=..`).
 * Key: per market insurance (0.01 USDC) + status, per portfolio its value bucket (see BountyPortfolioSpec.mode), problems.
 * Mark and open interest are shown but are NOT part of the key (they change with every oracle push / trade).
 *
 * `extras` (optional; omit it and the snapshot is byte-identical to before): the accounts then continue with
 * [ammCtx, feed_0..feed_{f-1}] (when `extras.amm`) and [rewardCfg_0..] (when `extras.rewards`), all from the SAME read,
 * each validated like the others (owner == ITS program, exact size, magic). The line gets NEW trailing fields — after
 * the portfolios, before any ` | ALERT=` suffix, so the existing prefix is unchanged:
 *   ` | amm=live spread=25/25bps feedAge=BTC:12/150,ETH:9/150 | rewardPot=BTC:$0.07,ETH:$0.01`
 * (`amm=PAUSED`, `STALE` after a feed older than its maxFeedAge — the fail-closed AMM then refuses to quote).
 * Key additions: AMM paused / owner-burned / every parameter and cap + each feed's stale flag, and each reward cfg's
 * active epoch id. Feed ages and the accrued pot are shown but NOT keyed (they change every slot / every fee).
 */
/** ` fund=cap5bps/8h net=+0.0421bps(longs)` for a v2 market with a funding cap, "" otherwise (r4 and the 06b4f17
 *  round-5 markets keep their line byte for byte). net = funding since the market's birth as bps of the mark, with the
 *  side that RECEIVED it; `net=?` without an initPrice or after an ADL haircut. */
function fundTxt(st: BountyMarketState): string {
  if (!st.funding) return "";
  const n = st.funding.netLongE6;
  if (n === null || st.mark === 0n) return ` fund=cap${st.funding.capBps}bps/8h net=?`;
  const a = n < 0n ? -n : n, e4 = (a * 100_000_000n) / st.mark;   // 1e-4 bps
  return ` fund=cap${st.funding.capBps}bps/8h net=${n === 0n ? "0" : `${n > 0n ? "+" : "-"}${e4 / 10_000n}.${(e4 % 10_000n).toString().padStart(4, "0")}bps(${n > 0n ? "longs" : "shorts"})`}`;
}
export function decodeBountySnapshot(
  programId: PublicKey, markets: readonly BountyMarketSpec[], portfolios: readonly BountyPortfolioSpec[], accounts: readonly (RawAccount | null)[],
  extras: BountyExtras = {},
): BountySnapshot {
  const nExtra = (extras.amm ? 1 + extras.amm.feeds.length : 0) + (extras.rewards?.length ?? 0) + 2 * (extras.insPools?.length ?? 0);
  const nBase = markets.length + portfolios.length;
  if (accounts.length !== nBase + nExtra) throw new Error(`decodeBountySnapshot: expected ${nBase + nExtra} accounts, got ${accounts.length}`);
  const problems: string[] = [];
  const ms: BountyMarketState[] = markets.map((spec, i) => {
    const a = accounts[i];
    const st: BountyMarketState = { symbol: spec.symbol, ok: false, insurance: 0n, status: "MISSING", mark: 0n, oiLong: 0n, oiShort: 0n, rewardAccrued: 0n, insFronted: 0n };
    if (!a) { problems.push(`${spec.symbol} market: account not found`); return st; }
    const bad = validateAccount(a, programId, spec.marketSize ?? MARKET_SIZE, MAGIC.MARKET);
    if (bad) { problems.push(`${spec.symbol} market: ${bad}`); st.status = "INVALID"; return st; }
    const b = buf(a), O = mktOffFor(spec.marketSize ?? MARKET_SIZE);
    let insAuth: { insuranceAuth?: PublicKey | null } = {};
    if (O.insuranceAuth !== undefined) {
      const raw = b.subarray(O.insuranceAuth, O.insuranceAuth + 32), cur = raw.every((x) => x === 0) ? null : new PublicKey(raw);
      insAuth = { insuranceAuth: cur };
      if (spec.insuranceAuth !== undefined && (cur?.toBase58() ?? null) !== (spec.insuranceAuth?.toBase58() ?? null))
        problems.push(`${spec.symbol} market: insuranceAuth ${cur?.toBase58() ?? "ZERO"} != expected ${spec.insuranceAuth?.toBase58() ?? "ZERO"}`);
    }
    const statusByte = b.readUInt8(O.status);
    let deficit: { buffer?: bigint; bufferAuth?: PublicKey | null; cumBadDebtPaid?: bigint } = {};
    if (LEAN_ABI[abiOfSize("market", spec.marketSize ?? MARKET_SIZE) ?? "r4"].caps.badDebt === "buffer" && O.buffer !== undefined && O.bufferAuth !== undefined && O.cumBadDebtPaid !== undefined) {
      const bufAmt = b.readBigUInt64LE(O.buffer), rawAuth = b.subarray(O.bufferAuth, O.bufferAuth + 32), curAuth = rawAuth.every((x) => x === 0) ? null : new PublicKey(rawAuth);
      deficit = { buffer: bufAmt, bufferAuth: curAuth, cumBadDebtPaid: b.readBigUInt64LE(O.cumBadDebtPaid) };
      if (spec.bufferAuth !== undefined && (curAuth?.toBase58() ?? null) !== (spec.bufferAuth?.toBase58() ?? null))
        problems.push(`${spec.symbol} market: bufferAuth ${curAuth?.toBase58() ?? "ZERO"} != expected ${spec.bufferAuth?.toBase58() ?? "ZERO"}`);
      const floor = spec.bufferFloor ?? 1n;
      if (statusByte === 0 && bufAmt < floor) problems.push(bufAmt === 0n
        ? `${spec.symbol} market: buffer EMPTY while ACTIVE — the next bankruptcy, of any size, winds the market down in the liquidation itself`
        : `${spec.symbol} market: buffer $${usd(bufAmt)} below the floor $${usd(floor)} — a bankruptcy with bad debt >= the buffer winds the market down`);
      // 06b4f17 writes neither windDownSlot nor exitWindow (0 + 0): there is no exit window, op 13 works at once
      const unlock = b.readBigUInt64LE(O.windDownSlot) + b.readBigUInt64LE(O.exitWindow);
      if (statusByte === 1) problems.push(unlock === 0n
        ? `${spec.symbol} market: WINDDOWN — anyone closes every open leg at the frozen mark now (op 13, no exit window); gains are paid after ResolveMarket by ClaimResolved`
        : `${spec.symbol} market: WINDDOWN since slot ${b.readBigUInt64LE(O.windDownSlot)} — after slot ${unlock} anyone closes every open leg at the frozen mark (op 13)`);
    }
    let funding: { funding?: { capBps: number; netLongE6: bigint | null } } = {};
    const mAbi = LEAN_ABI[abiOfSize("market", spec.marketSize ?? MARKET_SIZE) ?? "r4"];
    if (mAbi.caps.funding === "oracleSupplied" && b.readBigUInt64LE(O.fundingCfg) !== 0n) {
      const cfg = b.readBigUInt64LE(O.fundingCfg);
      const net = spec.initPrice === undefined ? null : oracleFundingNetE6({ markPrice: b.readBigUInt64LE(O.markPrice), kLong: b.readBigUInt64LE(O.kLong), kShort: b.readBigUInt64LE(O.kShort),
        adlLong: b.readBigUInt64LE(O.adlLong), adlShort: b.readBigUInt64LE(O.adlShort) }, spec.initPrice, mAbi.kScale);
      funding = { funding: { capBps: Number((cfg >> 32n) & 0xffffn), netLongE6: net } };
    }
    return { symbol: spec.symbol, ok: true, ...insAuth, ...deficit, ...funding, insurance: b.readBigUInt64LE(O.insurance), mark: b.readBigUInt64LE(O.markPrice),
      status: STATUS_NAMES[b.readUInt8(O.status)] ?? `?${b.readUInt8(O.status)}`, oiLong: b.readBigUInt64LE(O.oiLong), oiShort: b.readBigUInt64LE(O.oiShort), rewardAccrued: b.readBigUInt64LE(O.rewardAccrued),
      insFronted: O.insFronted === undefined ? 0n : b.readBigUInt64LE(O.insFronted) };
  });
  // markets by address, for "position" portfolios
  const mkByKey = new Map<string, { st: MktState; symbol: string }>();
  markets.forEach((spec, i) => { const a = accounts[i]; if (spec.key && a && ms[i].ok) { try { mkByKey.set(spec.key.toBase58(), { st: marketState(spec.key, buf(a)), symbol: spec.symbol }); } catch { /* reported above */ } } });
  const ps: BountyPortfolioState[] = portfolios.map((spec, i) => {
    const a = accounts[markets.length + i];
    const base = portfolio(spec.name, a, programId, problems);
    let posPnl = 0n, legs = 0;
    if (spec.mode === "position" && a && base.state === "ok") {
      const p = portfolioState(spec.name, buf(a));
      let unsettled = 0n, notional = 0n; const txt: string[] = [];
      for (const l of p.legs) {
        posPnl += l.posPnl;
        if (l.side === 0 || l.rawBasis === 0n) continue;
        legs++;
        const m = mkByKey.get(l.market);
        if (!m) { txt.push(`? ${l.side === 1 ? "L" : "S"} ${l.rawBasis}`); problems.push(`${spec.name}: a leg on a market that is not watched (${l.market})`); continue; }
        unsettled += unsettledPnl(m.st, l); notional += legNotional(m.st, l);
        txt.push(`${m.symbol} ${l.side === 1 ? "L" : "S"} ${l.rawBasis}`);
      }
      return { ...base, name: spec.name, posPnl, legs, unsettled, notional, legsText: txt.join(" + ") || "flat", value: base.value + posPnl + unsettled };
    }
    if (a && base.state === "ok") {
      const b = buf(a);
      for (let l = 0; l < MAX_LEGS; l++) {
        const o = PflOff.headerSize + l * PflOff.legStride;
        if (b.readUInt8(o + LegOff.active) === 0) continue;
        posPnl += b.readBigUInt64LE(o + LegOff.posPnl);
        if (b.readBigUInt64LE(o + LegOff.rawBasis) > 0n) legs++;
      }
    }
    return { ...base, name: spec.name, posPnl, legs, value: spec.mode === "amm" ? base.value + posPnl : base.value };
  });
  // a front (insFronted > 0) is part of the key and of the line, so a drop of `ins` can be told from a theft; nothing is added while it is 0
  // v2 @ a603814: the buffer is part of the key and of the line (a bad-debt payment or a bufferAuth withdrawal is news)
  const mKey = (st: BountyMarketState) => (st.ok ? `${cents(st.insurance)}${st.insFronted > 0n ? `+f${cents(st.insFronted)}` : ""}${st.buffer !== undefined ? `+b${cents(st.buffer)}` : ""}/${st.status}` : st.status);
  const posStep = (st: BountyPortfolioState) => { const s = (st.notional ?? 0n) / 50n; return s > 1_000_000n ? s : 1_000_000n; };
  const pKey = (st: BountyPortfolioState, mode: string) => (st.state !== "ok" ? st.state : mode === "position" ? `${st.legsText}@${(st.value < 0n ? 0n : st.value) / posStep(st)}` : mode === "amm" ? (st.value / 1_000_000n).toString() : cents(st.value));
  const levTxt = (st: BountyPortfolioState) => (st.notional && st.value > 0n ? ` ${(Number((st.notional * 100n) / st.value) / 100).toFixed(2)}x` : st.notional ? " UNDERWATER" : "");
  const key = [...ms.map(mKey), ...ps.map((st, i) => pKey(st, portfolios[i].mode)), problems.join(";")].join("|");
  const line = [
    ...ms.map((st) => (st.ok ? `${st.symbol} ins=$${usd(st.insurance)}${st.insFronted > 0n ? ` fronted=$${usd(st.insFronted)}` : ""}${st.buffer !== undefined ? ` buf=$${usd(st.buffer)}` : ""} status=${st.status} mark=$${usd(st.mark)} oi=${st.oiLong}/${st.oiShort}${fundTxt(st)}` : `${st.symbol} ${st.status}`)),
    ...ps.map((st, i) => `${st.name}=$${st.state === "ok" ? (st.value < 0n ? `-${usd(-st.value)}` : usd(st.value)) : st.state.toUpperCase()}${st.state === "ok" && portfolios[i].mode === "position" ? ` [${st.legsText}${levTxt(st)}; collateral $${usd(st.capital + st.lockedMm)}]` : ""}`),
  ].join(" | ");
  if (!nExtra) return { markets: ms, portfolios: ps, problems, key, line: line + alertSuffix(problems) };

  // ---- extras (problems found here are appended AFTER the base key was built, so they get their own key segment)
  const baseProblems = problems.length;
  let cursor = nBase;
  const keyParts: string[] = [], lineParts: string[] = [];
  let amm: BountyAmmState | undefined, rewards: BountyRewardState[] | undefined, insPools: BountyInsPoolState[] | undefined;
  if (extras.amm) {
    amm = decodeAmm(extras.amm, accounts[cursor], accounts.slice(cursor + 1, cursor + 1 + extras.amm.feeds.length), extras.slot, problems);
    cursor += 1 + extras.amm.feeds.length;
    const feedTxt = amm.feeds.map((f) => `${f.symbol}:${!f.ok ? "INVALID" : `${f.stale ? "STALE " : ""}${f.age ?? "?"}/${f.maxFeedAge ?? "?"}`}`).join(",");
    lineParts.push(amm.ok
      ? `amm=${amm.paused ? "PAUSED" : "live"} spread=${amm.baseSpreadBps}/${amm.reduceSpreadBps}bps` + (amm.feeds.length ? ` feedAge=${feedTxt}` : "")
      : `amm=INVALID` + (amm.feeds.length ? ` feedAge=${feedTxt}` : ""));
    keyParts.push(amm.ok
      ? ["amm", amm.paused ? "paused" : "live", amm.ownerBurned ? "burned" : "owned", amm.baseSpreadBps, amm.reduceSpreadBps, amm.maxSkewBps, amm.impactBps,
        amm.confMultBps, amm.maxUtilBps, amm.crossBetaBps, amm.toxicFlowMaxBps, amm.basisSurchargeBps, amm.quadImpactBps, amm.volMultBps, amm.ewmaDecaySlots,
        ...amm.slots, ...amm.feeds.map((f) => `${f.symbol}:${!f.ok ? "invalid" : f.stale ? "stale" : "fresh"}`)].join(",")
      : "amm,invalid");
  }
  if (extras.rewards?.length) {
    rewards = extras.rewards.map((spec, i) => decodeReward(spec, accounts[cursor + i], markets, ms, problems));
    lineParts.push(`rewardPot=${rewards.map((r) => `${r.symbol}:${r.ok ? `$${usd(r.pot)}` : "INVALID"}`).join(",")}`);
    keyParts.push(`rew,${rewards.map((r) => `${r.symbol}:${r.ok ? r.activeEpochId : "invalid"}`).join(",")}`);
    cursor += extras.rewards.length;
  }
  if (extras.insPools?.length) {
    insPools = extras.insPools.map((spec, i) => decodeInsPool(spec, accounts[cursor + 2 * i], accounts[cursor + 2 * i + 1], markets, ms, problems));
    // keyed on OUR shares (any drop = the prize was withdrawn) and our cash value to the cent (drops with a front, a loss)
    lineParts.push(`insLp=${insPools.map((r) => `${r.symbol}:${r.ok ? `$${usd(r.cash)}${r.fronted > 0n ? `+$${usd(r.fronted)} fronted` : ""} (${r.shares}/${r.totalShares} shares)` : "INVALID"}`).join(",")}`);
    keyParts.push(`insLp,${insPools.map((r) => `${r.symbol}:${r.ok ? `${r.shares}/${cents(r.cash)}` : "invalid"}`).join(",")}`);
  }
  return {
    markets: ms, portfolios: ps, problems, amm, rewards, insPools,
    key: [key, ...keyParts, problems.slice(baseProblems).join(";")].join("|"),
    line: [line, ...lineParts].join(" | ") + alertSuffix(problems),
  };
}
const alertSuffix = (problems: string[]) => (problems.length ? ` | ALERT=${problems.join("; ")}` : "");

function decodeAmm(spec: BountyAmmSpec, ctxAcc: RawAccount | null, feedAccs: readonly (RawAccount | null)[], slot: bigint | number | undefined, problems: string[]): BountyAmmState {
  const st: BountyAmmState = {
    ok: false, paused: false, ownerBurned: false, baseSpreadBps: 0n, reduceSpreadBps: 0n, maxSkewBps: 0n, impactBps: 0n, confMultBps: 0n, maxUtilBps: 0n,
    crossBetaBps: 0n, toxicFlowMaxBps: 0n, basisSurchargeBps: 0n, quadImpactBps: 0n, volMultBps: 0n, ewmaDecaySlots: 0n, slots: [], feeds: [],
  };
  let ctx: ReturnType<typeof parseOracleAmmCtx> | null = null;
  if (!ctxAcc) problems.push("ammCtx: account not found");
  else {
    const bad = validateAccount(ctxAcc, spec.program, spec.ctxSize ?? ORACLE_AMM_CTX_SIZE, MAGIC.MRET);
    if (bad) problems.push(`ammCtx: ${bad}`);
    else {
      try { ctx = parseOracleAmmCtx(buf(ctxAcc)); } catch (e) { problems.push(`ammCtx: ${(e as Error).message}`); }
    }
  }
  if (ctx) {
    Object.assign(st, {
      ok: true, paused: ctx.paused, ownerBurned: ctx.owner === null, baseSpreadBps: ctx.baseSpreadBps, reduceSpreadBps: ctx.reduceSpreadBps,
      maxSkewBps: ctx.maxSkewBps, impactBps: ctx.impactBps, confMultBps: ctx.confMultBps, maxUtilBps: ctx.maxUtilBps, crossBetaBps: ctx.crossBetaBps,
      toxicFlowMaxBps: ctx.toxicFlowMaxBps, basisSurchargeBps: ctx.basisSurchargeBps, quadImpactBps: ctx.quadImpactBps, volMultBps: ctx.volMultBps,
      ewmaDecaySlots: ctx.ewmaDecaySlots, slots: ctx.slots.map((s) => `${s.marketId}:${s.maxInvQty}/${s.maxFillQty}/${s.maxFeedAge}/${s.tradeFeeBps}`),
    });
  }
  st.feeds = spec.feeds.map((f, i) => {
    const fs: BountyAmmFeedState = { symbol: f.symbol, ok: false, price: 0n, publishSlot: 0n, age: null, maxFeedAge: null, stale: false };
    const pinned = ctx?.slots.find((s) => s.feedAccount.equals(f.account));
    if (ctx && !pinned) problems.push(`${f.symbol} ammFeed: ${f.account.toBase58()} is not a feed pinned by the AMM ctx`);
    if (pinned) fs.maxFeedAge = pinned.maxFeedAge;
    const a = feedAccs[i];
    if (!a) { problems.push(`${f.symbol} ammFeed: account not found`); return fs; }
    const bad = validateAccount(a, f.program, CUSTOM_FEED_ACCOUNT_SIZE, MAGIC.FEED);
    if (bad) { problems.push(`${f.symbol} ammFeed: ${bad}`); return fs; }
    const feed = parseFeed(buf(a).subarray(0, FEED_SIZE));
    fs.ok = true; fs.price = feed.price; fs.publishSlot = feed.publishSlot;
    if (slot !== undefined) {
      const now = BigInt(slot);
      fs.age = now > feed.publishSlot ? now - feed.publishSlot : 0n;
      // the on-chain reader also treats a FUTURE publishSlot as stale (300); "confirmed" reads can lag by a slot or two, so only age is judged here
      fs.stale = fs.maxFeedAge !== null && fs.age > fs.maxFeedAge;
    }
    return fs;
  });
  return st;
}

function decodeInsPool(spec: BountyInsPoolSpec, poolAcc: RawAccount | null, rcAcc: RawAccount | null, markets: readonly BountyMarketSpec[], ms: BountyMarketState[], problems: string[]): BountyInsPoolState {
  const st: BountyInsPoolState = { symbol: spec.symbol, ok: false, totalShares: 0n, cooldownSlots: 0n, shares: 0n, cash: 0n, fronted: 0n };
  if (!poolAcc) { problems.push(`${spec.symbol} insPool: account not found`); return st; }
  const bad = validateAccount(poolAcc, spec.program, INS_POOL_SIZE, MAGIC_INS_POOL);
  if (bad) { problems.push(`${spec.symbol} insPool: ${bad}`); return st; }
  const pool = parseInsPool(buf(poolAcc));
  if (spec.market && !pool.market.equals(spec.market)) problems.push(`${spec.symbol} insPool: pool.market ${pool.market.toBase58()} != ${spec.market.toBase58()}`);
  if (spec.cooldownSlots !== undefined && pool.cooldownSlots !== spec.cooldownSlots) problems.push(`${spec.symbol} insPool: cooldownSlots ${pool.cooldownSlots} != expected ${spec.cooldownSlots}`);
  const mi = markets.findIndex((m) => m.symbol === spec.symbol), mkt = mi >= 0 && ms[mi].ok ? ms[mi] : null;
  if (mkt && mkt.insuranceAuth !== undefined && (mkt.insuranceAuth?.toBase58() ?? null) !== spec.pool.toBase58()) problems.push(`${spec.symbol} insPool: the market's insuranceAuth is not this pool`);
  if (!rcAcc) { problems.push(`${spec.symbol} insReceipt: account not found`); return st; }
  const badR = validateAccount(rcAcc, spec.program, MODULE_INS_RECEIPT_SIZE, MAGIC_INS_RECEIPT);
  if (badR) { problems.push(`${spec.symbol} insReceipt: ${badR}`); return st; }
  const rc = parseModuleInsReceipt(buf(rcAcc));
  if (!rc.pool.equals(spec.pool)) problems.push(`${spec.symbol} insReceipt: receipt.pool ${rc.pool.toBase58()} != ${spec.pool.toBase58()}`);
  if (spec.owner && !rc.owner.equals(spec.owner)) problems.push(`${spec.symbol} insReceipt: owner ${rc.owner.toBase58()} != expected ${spec.owner.toBase58()}`);
  if (rc.shares > pool.totalShares) problems.push(`${spec.symbol} insReceipt: shares ${rc.shares} > pool.totalShares ${pool.totalShares}`);
  const v = mkt ? insShareValue(rc.shares, pool.totalShares, { insurance: mkt.insurance, insFronted: mkt.insFronted }) : { cash: 0n, fronted: 0n };
  return { symbol: spec.symbol, ok: true, totalShares: pool.totalShares, cooldownSlots: pool.cooldownSlots, shares: rc.shares, cash: v.cash, fronted: v.fronted };
}

function decodeReward(spec: BountyRewardSpec, a: RawAccount | null, markets: readonly BountyMarketSpec[], ms: BountyMarketState[], problems: string[]): BountyRewardState {
  const st: BountyRewardState = { symbol: spec.symbol, ok: false, accrued: 0n, rollover: 0n, pot: 0n, activeQuote: 0n, activeEpochId: 0n, pendingClaims: 0n };
  if (!a) { problems.push(`${spec.symbol} rewardCfg: account not found`); return st; }
  const bad = validateAccount(a, spec.program, REWARD_CFG_SIZE, MAGIC_REWARD);
  if (bad) { problems.push(`${spec.symbol} rewardCfg: ${bad}`); return st; }
  const cfg = parseRewardCfg(buf(a));
  if (spec.market && !cfg.market.equals(spec.market)) problems.push(`${spec.symbol} rewardCfg: cfg.market ${cfg.market.toBase58()} != ${spec.market.toBase58()}`);
  const mi = markets.findIndex((m) => m.symbol === spec.symbol);
  const accrued = mi >= 0 && ms[mi].ok ? ms[mi].rewardAccrued : 0n;
  return { symbol: spec.symbol, ok: true, accrued, rollover: cfg.rolloverQuote, pot: accrued + cfg.rolloverQuote,
    activeQuote: cfg.activeQuote, activeEpochId: cfg.activeEpochId, pendingClaims: cfg.pendingClaims };
}
