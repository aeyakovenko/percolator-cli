/**
 * Pure decode / validate / key logic for the bounty monitor (scripts/_lean-oi-monitor.ts).
 * Input = the accounts of ONE getMultipleAccountsInfo snapshot:
 *   [market_0.., portfolio_0.., ammCtx?, rewardCfg_0..?, (insPool_i, insReceipt_i)..?]
 *
 * Every account is validated (owner == ITS program, exact size, magic); a mismatch is surfaced as an explicit
 * problem (and is part of the change key) instead of decoding garbage.
 */
import { parseInsPool, parseModuleInsReceipt, insShareValue, insPoolView, INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, MAGIC_INS_POOL, MAGIC_INS_RECEIPT } from "./insurance-module.js";
import { PublicKey } from "@solana/web3.js";
import { MAGIC, MARKET_SIZE, PORTFOLIO_SIZE, ORACLE_AMM_CTX_SIZE, REWARD_CFG_SIZE, REWARD_CFG_SIZE_V1, MAGIC_REWARD, STATUS, MktOff } from "./constants.js";
import { oracleFundingNetE6 } from "./abi.js";
import { parseMarket, parseOracleAmmCtx, parseRewardCfg } from "./parsers.js";
import { marketState, portfolioState, unsettledPnl, legNotional, type MktState } from "./liquidator.js";

export interface RawAccount { owner: PublicKey; data: Uint8Array }

const usd = (n: bigint) => (Number(n) / 1e6).toString();
const cents = (n: bigint) => (n / 10_000n).toString(); // round to 0.01 USDC — ignore sub-cent dust
const buf = (a: RawAccount) => Buffer.from(a.data.buffer, a.data.byteOffset, a.data.length);
const keyStr = (k: PublicKey | null) => k?.toBase58() ?? "ZERO";

/** null if `a` is a well-formed account of `programId` with the given size + magic, else the reason. */
export function validateAccount(a: RawAccount, programId: PublicKey, size: number, magic: number): string | null {
  if (!a.owner.equals(programId)) return `owner ${a.owner.toBase58()} != program ${programId.toBase58()}`;
  if (a.data.length !== size) return `size ${a.data.length} != ${size}`;
  const m = buf(a).readUInt32LE(0);
  if (m !== magic) return `magic 0x${m.toString(16)} != 0x${magic.toString(16)}`;
  return null;
}

export interface BountyMarketSpec { symbol: string;
  /** the market's address: a position portfolio's legs name their market by address */
  key: PublicKey;
  /** the key the manifest records as the market's insuranceAuth (the ONLY key that can withdraw its insurance — a
   *  wallet, the InsuranceModule pool PDA, or null for the zero key). When given it is compared with the on-chain
   *  field: a mismatch is an ALERT (the insurance prize would belong to somebody else). */
  insuranceAuth?: PublicKey | null;
  /** the key the manifest records as the market's bufferAuth (null = zero key, donate-only). When given, a different
   *  on-chain key is an ALERT. */
  bufferAuth?: PublicKey | null;
  /** ALERT while the market is ACTIVE and its buffer is BELOW this many atoms. Default 1: an ACTIVE market with an
   *  EMPTY buffer is reported (the next bankruptcy, of any size, winds it down in the liquidation itself). Pass 0n for
   *  a market that is run without a buffer on purpose. */
  bufferFloor?: bigint;
  /** the CreateMarket price (manifest markets[sym].initPrice). With it the line shows, for a market with a funding
   *  cap, the net funding paid since birth, read from the K indices (abi.ts oracleFundingNetE6). */
  initPrice?: bigint }
/** A watched portfolio, shown as a POSITION: value = EQUITY = capital + totalLockedMm + stored posPnl + the legs'
 *  UNSETTLED PnL at the markets' present K. The line shows the legs and the leverage; the key is the legs (any change
 *  of a quantity is news) plus the equity in steps of max($1, 2 % of the open notional) — a leveraged position's
 *  equity moves with every tick of the mark, which is not news; a move of 2 % of its notional is. */
export interface BountyPortfolioSpec { name: string }
export interface BountyMarketState { symbol: string; ok: boolean; insurance: bigint; status: string; mark: bigint; oiLong: bigint; oiShort: bigint; /** Market.rewardAccrued */ rewardAccrued: bigint;
  /** Market.insFronted: insurance currently lent to winners — `insurance` is lower by this much until the losers
   *  repay it (or until the market is resolved with it unpaid, then it is lost) */
  insFronted: bigint;
  /** Market.insuranceAuth (null = zero key). `insurance` (I_m) is cash that insuranceAuth can take out at any moment —
   *  a drop of `ins=` WITHOUT a matching `fronted=` is either that withdrawal or a theft of that key. For a module
   *  pool an LP's part is insShareValue(shares, pool.totalShares, market) (insurance-module.ts). */
  insuranceAuth: PublicKey | null;
  /** Market.buffer (the bad-debt buffer; it pays a bankruptcy's shortfall, and a charge that leaves it at 0 winds the
   *  market down), Market.bufferAuth (null = zero key) and the wrapping counter cumBadDebtPaid. */
  buffer: bigint; bufferAuth: PublicKey | null; cumBadDebtPaid: bigint;
  /** market with a funding cap only: the cap in bps per 8 h and the net funding since birth in quote atoms per 1.0
   *  unit (> 0 = the longs received it); netLongE6 null = not derivable (no initPrice in the spec, or an ADL
   *  haircut). Shown, never keyed. */
  funding?: { capBps: number; netLongE6: bigint | null } }
export interface BountyPortfolioState { name: string; state: "ok" | "closed" | "invalid"; capital: bigint; lockedMm: bigint;
  /** equity (see BountyPortfolioSpec) */
  value: bigint; posPnl: bigint; legs: number;
  /** unsettled PnL at the present K, open notional at the marks, the legs as text ("BTC L 69353 + ETH S 2298698") */
  unsettled: bigint; notional: bigint; legsText: string }
export interface BountySnapshot {
  markets: BountyMarketState[]; portfolios: BountyPortfolioState[]; problems: string[]; key: string; line: string;
  /** present only when `extras.amm` was passed */
  amm?: BountyAmmState;
  /** present only when `extras.rewards` was passed (same order) */
  rewards?: BountyRewardState[];
  /** present only when `extras.insPools` was passed (same order) */
  insPools?: BountyInsPoolState[];
}

// ---- optional extras: the OracleAmm ctx, the reward cfgs and the insurance pools, read in the SAME snapshot
export interface BountyAmmSpec { /** OracleAmmMatcher program (owner of the ctx) */ program: PublicKey }
export interface BountyRewardSpec { /** symbol of the market in `markets` this cfg pays out for */ symbol: string; /** reward-module program (owner of the cfg) */ program: PublicKey; /** the market's address (cross-checked against cfg.market) */ market?: PublicKey }
export interface BountyExtras {
  amm?: BountyAmmSpec;
  rewards?: BountyRewardSpec[];
  /** markets whose insuranceAuth is an InsuranceModule pool: [pool, receipt] per entry, after the rewards */
  insPools?: BountyInsPoolSpec[];
}
/** The insurance PRIZE of a module-pool market is a receipt's LP shares, not Market.insurance (other LPs may deposit /
 *  withdraw next to it: `ins=` then moves without anything being stolen). */
export interface BountyInsPoolSpec { /** symbol of the market in `markets` */ symbol: string; /** InsuranceModule program (owner of pool + receipt) */ program: PublicKey;
  /** the pool PDA (== the market's insuranceAuth, or its bufferAuth for a buffer pool: the pool account says which) */ pool: PublicKey; /** the market's address (cross-checked against pool.market) */ market?: PublicKey;
  /** owner the receipt must have */ owner?: PublicKey; /** the cooldown / withdraw delay the pool was created with (a different value is an ALERT) */ cooldownSlots?: bigint; withdrawDelaySlots?: bigint }
export interface BountyInsPoolState { symbol: string; ok: boolean; totalShares: bigint; cooldownSlots: bigint; withdrawDelaySlots: bigint;
  /** OUR receipt's queued withdrawal (RequestWithdraw): shares and unlock slot; 0 = none */
  pendingWithdrawShares: bigint; withdrawUnlockSlot: bigint;
  /** shares on OUR receipt; they only ever drop by a Withdraw signed by the receipt's owner */
  shares: bigint;
  /** what a Withdraw of all our shares pays now: floor(shares * I / totalShares) */
  cash: bigint;
  /** our pro-rata part of Market.insFronted: paid only if losers repay while we hold the shares, lost at resolve */
  fronted: bigint }
export interface BountyAmmState {
  ok: boolean; paused: boolean;
  baseSpreadBps: bigint; reduceSpreadBps: bigint; maxSkewBps: bigint; impactBps: bigint; confMultBps: bigint; maxUtilBps: bigint;
  crossBetaBps: bigint; toxicFlowMaxBps: bigint; basisSurchargeBps: bigint; quadImpactBps: bigint; volMultBps: bigint; ewmaDecaySlots: bigint;
  /** per allow-listed market: `marketId:maxInvQty/maxFillQty/maxFeedAge/tradeFeeBps` */
  slots: string[];
  /** the ctx's frozen exit cooldown and the LP owner's exit request (0 = none; non-zero is reported as a problem) */
  cooldownSlots: bigint; exitRequestSlot: bigint; exitUnlockSlot: bigint;
}
export interface BountyRewardState {
  symbol: string; ok: boolean;
  /** Market.rewardAccrued — fees accrued in the DEX vault, not yet pulled by StartEpoch */
  accrued: bigint;
  /** cfg.rolloverQuote — unsold quote carried into the next epoch */
  rollover: bigint;
  /** accrued + rollover: what the NEXT StartEpoch would auction */
  pot: bigint;
  /** cfg.activeQuote — the pot of the epoch currently being auctioned (0 = none) */
  activeQuote: bigint; activeEpochId: bigint; pendingClaims: bigint;
}

/** ` fund=cap5bps/8h net=+0.0421bps(longs)` for a market with a funding cap, "" otherwise. net = funding since the
 *  market's birth as bps of the mark, with the side that RECEIVED it; `net=?` without an initPrice or after an ADL
 *  haircut. */
function fundTxt(st: BountyMarketState): string {
  if (!st.funding) return "";
  const n = st.funding.netLongE6;
  if (n === null || st.mark === 0n) return ` fund=cap${st.funding.capBps}bps/8h net=?`;
  const a = n < 0n ? -n : n, e4 = (a * 100_000_000n) / st.mark;   // 1e-4 bps
  return ` fund=cap${st.funding.capBps}bps/8h net=${n === 0n ? "0" : `${n > 0n ? "+" : "-"}${e4 / 10_000n}.${(e4 % 10_000n).toString().padStart(4, "0")}bps(${n > 0n ? "longs" : "shorts"})`}`;
}
const alertSuffix = (problems: string[]) => (problems.length ? ` | ALERT=${problems.join("; ")}` : "");

/**
 * @param accounts ONE getMultipleAccountsInfo result ordered [market_0.., portfolio_0.., then the extras: ammCtx (when
 *   `extras.amm`), rewardCfg_0.. (when `extras.rewards`), (insPool_i, insReceipt_i).. (when `extras.insPools`)].
 * Line: `BTC ins=$.. buf=$.. status=.. mark=$.. oi=L/S fund=.. | ETH .. | userCross=$.. [legs lev; collateral $..] | ..
 *        | amm=live spread=3/3bps | rewardPot=BTC:$..,ETH:$.. | insLp=BTC:$.. (n/total shares),..` (+ ` | ALERT=..`).
 * Key: per market insurance, front and buffer (0.01 USDC) + status, per portfolio its legs and equity bucket, the
 * problems; with the extras: AMM paused + every parameter and cap, each reward cfg's active epoch id, our insurance
 * shares and their cash value. Mark, open interest, funding and the accrued pot are shown but NOT keyed.
 */
export function decodeBountySnapshot(
  programId: PublicKey, markets: readonly BountyMarketSpec[], portfolios: readonly BountyPortfolioSpec[], accounts: readonly (RawAccount | null)[],
  extras: BountyExtras = {},
): BountySnapshot {
  const nExtra = (extras.amm ? 1 : 0) + (extras.rewards?.length ?? 0) + 2 * (extras.insPools?.length ?? 0);
  const nBase = markets.length + portfolios.length;
  if (accounts.length !== nBase + nExtra) throw new Error(`decodeBountySnapshot: expected ${nBase + nExtra} accounts, got ${accounts.length}`);
  const problems: string[] = [];
  const mkByKey = new Map<string, { st: MktState; symbol: string; resolvedNum: bigint; resolvedDen: bigint }>();
  const ms: BountyMarketState[] = markets.map((spec, i) => {
    const a = accounts[i];
    const st: BountyMarketState = { symbol: spec.symbol, ok: false, insurance: 0n, status: "MISSING", mark: 0n, oiLong: 0n, oiShort: 0n, rewardAccrued: 0n, insFronted: 0n,
      insuranceAuth: null, buffer: 0n, bufferAuth: null, cumBadDebtPaid: 0n };
    if (!a) { problems.push(`${spec.symbol} market: account not found`); return st; }
    const bad = validateAccount(a, programId, MARKET_SIZE, MAGIC.MARKET);
    if (bad) { problems.push(`${spec.symbol} market: ${bad}`); st.status = "INVALID"; return st; }
    const m = parseMarket(buf(a));
    mkByKey.set(spec.key.toBase58(), { st: marketState(spec.key, buf(a)), symbol: spec.symbol,
      resolvedNum: buf(a).readBigUInt64LE(MktOff.resolvedNum), resolvedDen: buf(a).readBigUInt64LE(MktOff.resolvedDen) });
    if (spec.insuranceAuth !== undefined && keyStr(m.insuranceAuth) !== keyStr(spec.insuranceAuth))
      problems.push(`${spec.symbol} market: insuranceAuth ${keyStr(m.insuranceAuth)} != expected ${keyStr(spec.insuranceAuth)}`);
    if (spec.bufferAuth !== undefined && keyStr(m.bufferAuth) !== keyStr(spec.bufferAuth))
      problems.push(`${spec.symbol} market: bufferAuth ${keyStr(m.bufferAuth)} != expected ${keyStr(spec.bufferAuth)}`);
    const floor = spec.bufferFloor ?? 1n;
    if (m.status === STATUS.ACTIVE && m.buffer < floor) problems.push(m.buffer === 0n
      ? `${spec.symbol} market: buffer EMPTY while ACTIVE — the next bankruptcy, of any size, winds the market down in the liquidation itself`
      : `${spec.symbol} market: buffer $${usd(m.buffer)} below the floor $${usd(floor)} — a bankruptcy with bad debt >= the buffer winds the market down`);
    if (m.status === STATUS.WINDDOWN) problems.push(`${spec.symbol} market: WINDDOWN — anyone closes every open leg at the frozen mark now (op 13, no exit window); gains are paid after ResolveMarket by ClaimResolved`);
    const funding = m.fundingCfg === 0n ? {} : { funding: { capBps: m.maxFund8hBps, netLongE6: spec.initPrice === undefined ? null : oracleFundingNetE6(m, spec.initPrice) } };
    return { symbol: spec.symbol, ok: true, insuranceAuth: m.insuranceAuth, buffer: m.buffer, bufferAuth: m.bufferAuth, cumBadDebtPaid: m.cumBadDebtPaid, ...funding,
      insurance: m.insurance, mark: m.markPrice, status: m.statusName, oiLong: m.oiLong, oiShort: m.oiShort, rewardAccrued: m.rewardAccrued, insFronted: m.insFronted };
  });
  const ps: BountyPortfolioState[] = portfolios.map((spec, i) => {
    const a = accounts[markets.length + i];
    const st: BountyPortfolioState = { name: spec.name, state: "closed", capital: 0n, lockedMm: 0n, value: 0n, posPnl: 0n, legs: 0, unsettled: 0n, notional: 0n, legsText: "flat" };
    if (!a) return st;
    const bad = validateAccount(a, programId, PORTFOLIO_SIZE, MAGIC.PORTFOLIO);
    if (bad) { problems.push(`${spec.name}: ${bad}`); return { ...st, state: "invalid" }; }
    const p = portfolioState(spec.name, buf(a));
    let posPnl = 0n, legs = 0, unsettled = 0n, notional = 0n; const txt: string[] = [];
    for (const l of p.legs) {
      // on a RESOLVED market a stored gain is worth only what ClaimResolved pays: floor(posPnl * resolvedNum / resolvedDen)
      const rm = mkByKey.get(l.market);
      posPnl += rm && rm.st.status === STATUS.RESOLVED && l.posPnl > 0n
        ? (rm.resolvedDen === 0n ? 0n : (l.posPnl * rm.resolvedNum) / rm.resolvedDen)
        : l.posPnl;
      if (l.side === 0 || l.rawBasis === 0n) continue;
      legs++;
      const m = rm;
      if (!m) { txt.push(`? ${l.side === 1 ? "L" : "S"} ${l.rawBasis}`); problems.push(`${spec.name}: a leg on a market that is not watched (${l.market})`); continue; }
      unsettled += unsettledPnl(m.st, l); notional += legNotional(m.st, l);
      txt.push(`${m.symbol} ${l.side === 1 ? "L" : "S"} ${l.rawBasis}`);
    }
    return { name: spec.name, state: "ok", capital: p.capital, lockedMm: p.totalLockedMm, posPnl, legs, unsettled, notional, legsText: txt.join(" + ") || "flat",
      value: p.capital + p.totalLockedMm + posPnl + unsettled };
  });
  // a front (insFronted > 0) is part of the key and of the line, so a drop of `ins` can be told from a theft; so is
  // the buffer (a bad-debt payment or a bufferAuth withdrawal is news)
  const mKey = (st: BountyMarketState) => (st.ok ? `${cents(st.insurance)}${st.insFronted > 0n ? `+f${cents(st.insFronted)}` : ""}+b${cents(st.buffer)}/${st.status}` : st.status);
  const posStep = (st: BountyPortfolioState) => { const s = st.notional / 50n; return s > 1_000_000n ? s : 1_000_000n; };
  const pKey = (st: BountyPortfolioState) => (st.state !== "ok" ? st.state : `${st.legsText}@${(st.value < 0n ? 0n : st.value) / posStep(st)}`);
  const levTxt = (st: BountyPortfolioState) => (st.notional && st.value > 0n ? ` ${(Number((st.notional * 100n) / st.value) / 100).toFixed(2)}x` : st.notional ? " UNDERWATER" : "");
  const key = [...ms.map(mKey), ...ps.map(pKey), problems.join(";")].join("|");
  const line = [
    ...ms.map((st) => (st.ok ? `${st.symbol} ins=$${usd(st.insurance)}${st.insFronted > 0n ? ` fronted=$${usd(st.insFronted)}` : ""} buf=$${usd(st.buffer)} status=${st.status} mark=$${usd(st.mark)} oi=${st.oiLong}/${st.oiShort}${fundTxt(st)}` : `${st.symbol} ${st.status}`)),
    ...ps.map((st) => `${st.name}=$${st.state === "ok" ? (st.value < 0n ? `-${usd(-st.value)}` : usd(st.value)) : st.state.toUpperCase()}${st.state === "ok" ? ` [${st.legsText}${levTxt(st)}; collateral $${usd(st.capital + st.lockedMm)}]` : ""}`),
  ].join(" | ");
  if (!nExtra) return { markets: ms, portfolios: ps, problems, key, line: line + alertSuffix(problems) };

  // ---- extras (problems found here are appended AFTER the base key was built, so they get their own key segment)
  const baseProblems = problems.length;
  let cursor = nBase;
  const keyParts: string[] = [], lineParts: string[] = [];
  let amm: BountyAmmState | undefined, rewards: BountyRewardState[] | undefined, insPools: BountyInsPoolState[] | undefined;
  if (extras.amm) {
    amm = decodeAmm(extras.amm, accounts[cursor], problems);
    cursor += 1;
    lineParts.push(amm.ok ? `amm=${amm.paused ? "PAUSED" : "live"} spread=${amm.baseSpreadBps}/${amm.reduceSpreadBps}bps` : `amm=INVALID`);
    keyParts.push(amm.ok
      ? ["amm", amm.paused ? "paused" : "live", amm.baseSpreadBps, amm.reduceSpreadBps, amm.maxSkewBps, amm.impactBps,
        amm.confMultBps, amm.maxUtilBps, amm.crossBetaBps, amm.toxicFlowMaxBps, amm.basisSurchargeBps, amm.quadImpactBps, amm.volMultBps, amm.ewmaDecaySlots,
        amm.cooldownSlots, amm.exitRequestSlot, ...amm.slots].join(",")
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
    lineParts.push(`insLp=${insPools.map((r) => `${r.symbol}:${r.ok ? `$${usd(r.cash)}${r.fronted > 0n ? `+$${usd(r.fronted)} fronted` : ""} (${r.shares}/${r.totalShares} shares${r.pendingWithdrawShares > 0n ? `, ${r.pendingWithdrawShares} queued from slot ${r.withdrawUnlockSlot}` : ""})` : "INVALID"}`).join(",")}`);
    keyParts.push(`insLp,${insPools.map((r) => `${r.symbol}:${r.ok ? `${r.shares}/${cents(r.cash)}/${r.pendingWithdrawShares}` : "invalid"}`).join(",")}`);
  }
  return {
    markets: ms, portfolios: ps, problems, amm, rewards, insPools,
    key: [key, ...keyParts, problems.slice(baseProblems).join(";")].join("|"),
    line: [line, ...lineParts].join(" | ") + alertSuffix(problems),
  };
}

function decodeAmm(spec: BountyAmmSpec, ctxAcc: RawAccount | null, problems: string[]): BountyAmmState {
  const st: BountyAmmState = {
    ok: false, paused: false, baseSpreadBps: 0n, reduceSpreadBps: 0n, maxSkewBps: 0n, impactBps: 0n, confMultBps: 0n, maxUtilBps: 0n,
    crossBetaBps: 0n, toxicFlowMaxBps: 0n, basisSurchargeBps: 0n, quadImpactBps: 0n, volMultBps: 0n, ewmaDecaySlots: 0n, slots: [],
    cooldownSlots: 0n, exitRequestSlot: 0n, exitUnlockSlot: 0n,
  };
  if (!ctxAcc) { problems.push("ammCtx: account not found"); return st; }
  const bad = validateAccount(ctxAcc, spec.program, ORACLE_AMM_CTX_SIZE, MAGIC.MRET);
  if (bad) { problems.push(`ammCtx: ${bad}`); return st; }
  let ctx: ReturnType<typeof parseOracleAmmCtx>;
  try { ctx = parseOracleAmmCtx(buf(ctxAcc)); } catch (e) { problems.push(`ammCtx: ${(e as Error).message}`); return st; }
  // only the LP portfolio's owner can request an exit (a vault's PDA never can): on our ctx it is never expected
  // KEEPER NOTE (round 16, percolator-lean 85709e4 / #194): an exit armed through the vault's op 7 is cancelled by op 8 only
  // with NOTHING queued; a MATURED queued request whose owner is gone can now be settled by anybody with vault op 9
  // (pvSettleMaturedWithdraw: paid to its owner, the caller earns nothing), then op 8 reopens the AMM. No keeper or
  // liquidator of this client sends op 7 / 8 / 9 (round 15's vault has no op 9); a settle duty would be new keeper policy.
  if (ctx.exitRequestSlot !== 0n) problems.push(`ammCtx: an exit was requested at slot ${ctx.exitRequestSlot}: inventory-increasing quotes stop at slot ${ctx.exitUnlockSlot}`);
  return {
    cooldownSlots: ctx.cooldownSlots, exitRequestSlot: ctx.exitRequestSlot, exitUnlockSlot: ctx.exitUnlockSlot,
    ok: true, paused: ctx.paused, baseSpreadBps: ctx.baseSpreadBps, reduceSpreadBps: ctx.reduceSpreadBps,
    maxSkewBps: ctx.maxSkewBps, impactBps: ctx.impactBps, confMultBps: ctx.confMultBps, maxUtilBps: ctx.maxUtilBps, crossBetaBps: ctx.crossBetaBps,
    toxicFlowMaxBps: ctx.toxicFlowMaxBps, basisSurchargeBps: ctx.basisSurchargeBps, quadImpactBps: ctx.quadImpactBps, volMultBps: ctx.volMultBps,
    ewmaDecaySlots: ctx.ewmaDecaySlots, slots: ctx.slots.map((s) => `${s.marketId}:${s.maxInvQty}/${s.maxFillQty}/${s.maxFeedAge}/${s.tradeFeeBps}`),
  };
}

function decodeInsPool(spec: BountyInsPoolSpec, poolAcc: RawAccount | null, rcAcc: RawAccount | null, markets: readonly BountyMarketSpec[], ms: BountyMarketState[], problems: string[]): BountyInsPoolState {
  const st: BountyInsPoolState = { symbol: spec.symbol, ok: false, totalShares: 0n, cooldownSlots: 0n, withdrawDelaySlots: 0n, pendingWithdrawShares: 0n, withdrawUnlockSlot: 0n, shares: 0n, cash: 0n, fronted: 0n };
  if (!poolAcc) { problems.push(`${spec.symbol} insPool: account not found`); return st; }
  const bad = validateAccount(poolAcc, spec.program, INS_POOL_SIZE, MAGIC_INS_POOL);
  if (bad) { problems.push(`${spec.symbol} insPool: ${bad}`); return st; }
  const pool = parseInsPool(buf(poolAcc));
  if (spec.market && !pool.market.equals(spec.market)) problems.push(`${spec.symbol} insPool: pool.market ${pool.market.toBase58()} != ${spec.market.toBase58()}`);
  if (spec.cooldownSlots !== undefined && pool.cooldownSlots !== spec.cooldownSlots) problems.push(`${spec.symbol} insPool: cooldownSlots ${pool.cooldownSlots} != expected ${spec.cooldownSlots}`);
  if (spec.withdrawDelaySlots !== undefined && pool.withdrawDelaySlots !== spec.withdrawDelaySlots) problems.push(`${spec.symbol} insPool: withdrawDelaySlots ${pool.withdrawDelaySlots} != expected ${spec.withdrawDelaySlots}`);
  const mi = markets.findIndex((m) => m.symbol === spec.symbol), mkt = mi >= 0 && ms[mi].ok ? ms[mi] : null;
  // a buffer pool (kind 1) holds shares of Market.buffer and must be the market's bufferAuth
  const what = pool.poolKind === 1 ? "bufferAuth" : "insuranceAuth";
  st.symbol = pool.poolKind === 1 ? `${spec.symbol}.buf` : spec.symbol;
  if (mkt && keyStr(pool.poolKind === 1 ? mkt.bufferAuth : mkt.insuranceAuth) !== spec.pool.toBase58()) problems.push(`${spec.symbol} insPool: the market's ${what} is not this pool`);
  if (!rcAcc) { problems.push(`${spec.symbol} insReceipt: account not found`); return st; }
  const badR = validateAccount(rcAcc, spec.program, MODULE_INS_RECEIPT_SIZE, MAGIC_INS_RECEIPT);
  if (badR) { problems.push(`${spec.symbol} insReceipt: ${badR}`); return st; }
  const rc = parseModuleInsReceipt(buf(rcAcc));
  if (!rc.pool.equals(spec.pool)) problems.push(`${spec.symbol} insReceipt: receipt.pool ${rc.pool.toBase58()} != ${spec.pool.toBase58()}`);
  if (spec.owner && !rc.owner.equals(spec.owner)) problems.push(`${spec.symbol} insReceipt: owner ${rc.owner.toBase58()} != expected ${spec.owner.toBase58()}`);
  if (rc.shares > pool.totalShares) problems.push(`${spec.symbol} insReceipt: shares ${rc.shares} > pool.totalShares ${pool.totalShares}`);
  const v = mkt ? insShareValue(rc.shares, pool.totalShares, insPoolView(pool.poolKind, mkt)) : { cash: 0n, fronted: 0n };
  return { symbol: st.symbol, ok: true, totalShares: pool.totalShares, cooldownSlots: pool.cooldownSlots, withdrawDelaySlots: pool.withdrawDelaySlots, pendingWithdrawShares: rc.pendingWithdrawShares, withdrawUnlockSlot: rc.withdrawUnlockSlot,
    shares: rc.shares, cash: v.cash, fronted: v.fronted };
}

function decodeReward(spec: BountyRewardSpec, a: RawAccount | null, markets: readonly BountyMarketSpec[], ms: BountyMarketState[], problems: string[]): BountyRewardState {
  const st: BountyRewardState = { symbol: spec.symbol, ok: false, accrued: 0n, rollover: 0n, pot: 0n, activeQuote: 0n, activeEpochId: 0n, pendingClaims: 0n };
  if (!a) { problems.push(`${spec.symbol} rewardCfg: account not found`); return st; }
  const bad = validateAccount(a, spec.program, a.data.length === REWARD_CFG_SIZE_V1 ? REWARD_CFG_SIZE_V1 : REWARD_CFG_SIZE, MAGIC_REWARD);
  if (bad) { problems.push(`${spec.symbol} rewardCfg: ${bad}`); return st; }
  const cfg = parseRewardCfg(buf(a));
  if (spec.market && !cfg.market.equals(spec.market)) problems.push(`${spec.symbol} rewardCfg: cfg.market ${cfg.market.toBase58()} != ${spec.market.toBase58()}`);
  const mi = markets.findIndex((m) => m.symbol === spec.symbol);
  const accrued = mi >= 0 && ms[mi].ok ? ms[mi].rewardAccrued : 0n;
  return { symbol: spec.symbol, ok: true, accrued, rollover: cfg.rolloverQuote, pot: accrued + cfg.rolloverQuote,
    activeQuote: cfg.activeQuote, activeEpochId: cfg.activeEpochId, pendingClaims: cfg.pendingClaims };
}
