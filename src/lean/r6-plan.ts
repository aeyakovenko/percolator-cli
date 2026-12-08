/**
 * PURE gates and sizes of the round-6 migration (scripts/lean-mainnet-r6-migrate.ts): no RPC, no keys. Unit-tested in
 * tests/lean/r6-plan.test.ts.
 *
 * The one rule everything here serves: the insurance module is upgraded IN PLACE to 8dc1bbe, whose Withdraw cannot
 * sign for a pool created by 08abab6 (2-seed PDA). From that moment an old pool pays nobody. So before the upgrade
 *   - nobody but the dead shares may be left in any old pool, and
 *   - no old market may be ACTIVE (8dc1bbe accepts a Deposit on an ACTIVE market only: a non-ACTIVE old market is
 *     sealed against new deposits the moment the new code is live).
 * 08abab6 still accepts deposits into WINDDOWN / RESOLVED markets, so the receipt scan is repeated right before the
 * upgrade and again right after it (see `upgradeGate`, `sealBroken`).
 */
import { STATUS } from "./constants.js";
import { DEAD_INS_SHARES } from "./insurance-module.js";

const CENT = 10_000n;

export interface OldPoolView { symbol: string; marketStatus: number; poolTotalShares: bigint; insFronted: bigint }
export interface ReceiptView { address: string; pool: string; owner: string; shares: bigint }
export interface UpgradeGate { ok: boolean; problems: string[]; foreignShares: bigint; ourShares: bigint }

/** May the insurance module be upgraded now? `receipts` = EVERY receipt of the module program (a full scan), `ours` =
 *  the owner keys that are ours. Every problem is a reason somebody's money would be stranded (or already could be). */
export function upgradeGate(pools: readonly OldPoolView[], receipts: readonly ReceiptView[], ours: ReadonlySet<string>): UpgradeGate {
  const problems: string[] = [];
  let foreignShares = 0n, ourShares = 0n;
  for (const p of pools) {
    if (p.marketStatus === STATUS.ACTIVE) problems.push(`${p.symbol}: the market is still ACTIVE — the 8dc1bbe module would keep accepting deposits into its pool, which can never pay out`);
    if (p.poolTotalShares > DEAD_INS_SHARES) problems.push(`${p.symbol}: the pool holds ${p.poolTotalShares} shares, ${p.poolTotalShares - DEAD_INS_SHARES} more than the ${DEAD_INS_SHARES} dead shares — somebody's shares would be stranded`);
  }
  for (const r of receipts) {
    if (r.shares === 0n) continue;
    if (ours.has(r.owner)) { ourShares += r.shares; problems.push(`our receipt ${r.address} still holds ${r.shares} shares: withdraw it first`); }
    else { foreignShares += r.shares; problems.push(`THIRD-PARTY receipt ${r.address} (owner ${r.owner}) holds ${r.shares} shares of pool ${r.pool}: the upgrade would strand them`); }
  }
  return { ok: problems.length === 0, problems, foreignShares, ourShares };
}

/** After the upgrade: is any share (beyond the dead ones) inside an old pool? Then the seal was beaten in the race
 *  between the last scan and the upgrade — the only way out for that holder is rolling the module back to 08abab6,
 *  which must happen BEFORE any 3-seed pool exists (a 3-seed pool does not pay under 08abab6). */
export function sealBroken(pools: readonly Pick<OldPoolView, "symbol" | "poolTotalShares">[], receipts: readonly ReceiptView[], oldPools: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const p of pools) if (p.poolTotalShares > DEAD_INS_SHARES) out.push(`${p.symbol}: pool totalShares ${p.poolTotalShares} > ${DEAD_INS_SHARES} dead shares`);
  for (const r of receipts) if (r.shares > 0n && oldPools.has(r.pool)) out.push(`receipt ${r.address} (owner ${r.owner}) holds ${r.shares} shares of old pool ${r.pool}`);
  return out;
}

/** The per-target size of the new round: everything that came back, split over `targets` (10: per market a long and a
 *  short portfolio, the insurance receipt, the buffer and half of the AMM LP), rounded DOWN to the cent. `recovered`
 *  is the funder's USDC now minus what it held before the migration started: no USDC of the wallet's own is used. */
export function r6Target(recovered: bigint, targets = 10n): { target: bigint; used: bigint; left: bigint } {
  if (recovered <= 0n || targets <= 0n) return { target: 0n, used: 0n, left: recovered > 0n ? recovered : 0n };
  const target = (recovered / targets / CENT) * CENT;
  return { target, used: target * targets, left: recovered - target * targets };
}

export interface KeeperView { symbol: string; market: string; lockPid: number | null; lockAlive: boolean }
/** Local reasons the oracle of an old market will NOT go stale (checked before the wait is started): a quote keeper
 *  holds the market's lock, or the pause file that keeps cron from restarting the keepers is missing. */
export function keeperGate(keepers: readonly KeeperView[], pauseFile: string, pausePresent: boolean, lockDir: string): string[] {
  const out: string[] = [];
  for (const k of keepers) if (k.lockAlive) out.push(`${k.symbol}: a quote keeper is RUNNING on ${k.market} (pid ${k.lockPid}, lock ${lockDir}/lean-quote-keeper-${k.market}.lock) — stop it: kill ${k.lockPid}`);
  if (!pausePresent) out.push(`the keeper pause file ${pauseFile} is ABSENT: cron (scripts/lean-r5-keepers-start.sh, every 5 minutes) restarts the keepers — create it first: touch ${pauseFile}`);
  return out;
}

/** What a matcher-bound LP keeps while it still holds inventory that faces somebody: max(110 % of the inventory's
 *  notional, 3 x its initial margin). A flat LP keeps nothing. */
export function lpKeepWhileOpen(notional: bigint, totalIm: bigint): bigint {
  if (notional <= 0n) return 0n;
  const a = (notional * 11_000n + 9_999n) / 10_000n, b = 3n * totalIm;
  return a > b ? a : b;
}

// ------------------------------------------------------------------ the old markets' reward pots (their buffers end there)
import { rewardVirtBids, rewardPayout, rewardNextReserveRate, quoteValueInTarget, REWARD_MIN_RATE_E6 } from "./reward-module.js";

/** floor(sqrt(n)) */
export function isqrt(n: bigint): bigint {
  if (n < 0n) throw new RangeError("isqrt of a negative number");
  if (n < 2n) return n;
  let x = BigInt(Math.floor(Math.sqrt(Number(n))));
  while (x * x > n) x--;
  while ((x + 1n) * (x + 1n) <= n) x++;
  return x;
}
/** The bid that maximises (value received - value burned) against `others` = Bvirt + every bid that is not ours, for a
 *  pot worth `V` (all in target atoms): b* = floor(sqrt(V * L)) - L, 0 when L >= V. b* + L <= V always: the total never
 *  pays more than the pot is worth at the price V was computed with. */
export function maxNetBid(V: bigint, others: bigint): bigint {
  if (V <= 0n || others <= 0n || others >= V) return 0n;
  const b = isqrt(V * others) - others;
  return b > 0n ? b : 0n;
}
export interface PotStepInput {
  /** quote atoms the next epoch would auction: cfg.rolloverQuote + market.rewardAccrued */
  pot: bigint; rateE6: bigint; minBatchQuote: bigint;
  /** USD per whole target token (Pyth SOL/USD) */
  targetUsd: number; quoteDecimals?: number; targetDecimals?: number;
  /** what ONE epoch costs whoever starts it, in target atoms (lamports): the EpochState rent (never refunded) + fees */
  epochCost: bigint;
}
export interface PotStep {
  action: "stop" | "empty" | "bid";
  why: string;
  /** empty epochs before the bid in the best plan found (0 = bid now) */
  emptyEpochs: number;
  /** at the rate the bid would be placed at */
  rateAtBid: bigint; virtBids: bigint; bid: bigint; payout: bigint;
  /** payout valued in target atoms - bid - (emptyEpochs + 1) x epochCost */
  net: bigint;
}
/** What to do with a pot NOW: every empty epoch (no bid) halves the reserve rate down to the 1e3 floor and rolls the
 *  pot over, at the price of one epoch; a bid epoch takes payout = pot x b / (b + Bvirt). Picks the number of empty
 *  epochs k that maximises the net (max-net bid at rate / 2^k, less k + 1 epochs), then says what the next epoch is. */
export function potNextStep(i: PotStepInput): PotStep {
  const qd = i.quoteDecimals ?? 6, td = i.targetDecimals ?? 9;
  const none: PotStep = { action: "stop", why: "", emptyEpochs: 0, rateAtBid: i.rateE6, virtBids: 0n, bid: 0n, payout: 0n, net: 0n };
  if (i.pot < i.minBatchQuote) return { ...none, why: `the pot ${i.pot} is below minBatchQuote ${i.minBatchQuote}: StartEpoch would fail` };
  const V = quoteValueInTarget(i.pot, qd, td, i.targetUsd);
  let best: PotStep | null = null, rate = i.rateE6;
  for (let k = 0; k < 64; k++) {
    const L = rewardVirtBids(i.pot, rate) || 1n, bid = maxNetBid(V, L), payout = rewardPayout(i.pot, bid, bid, L);
    const net = quoteValueInTarget(payout, qd, td, i.targetUsd) - bid - BigInt(k + 1) * i.epochCost;
    if (!best || net > best.net) best = { action: k === 0 ? "bid" : "empty", why: "", emptyEpochs: k, rateAtBid: rate, virtBids: L, bid, payout, net };
    if (rate <= REWARD_MIN_RATE_E6) break;
    rate = rewardNextReserveRate(rate, i.pot, 0n, L, "v2");
  }
  if (!best || best.net <= 0n || best.bid === 0n) return { ...(best ?? none), action: "stop", why: "no bid at any reachable reserve rate nets more than the epochs cost" };
  return { ...best, why: best.emptyEpochs ? `${best.emptyEpochs} empty epoch(s) first: the reserve rate ${i.rateE6} -> ${best.rateAtBid}` : `bid now at reserve rate ${i.rateE6}` };
}
export interface PotSweep { emptyEpochs: number; rateAtBid: bigint; pot: bigint; virtBids: bigint; bid: bigint; payout: bigint; remainder: bigint; rateAfter: bigint }
export interface PotPlan { sweeps: PotSweep[]; recovered: bigint; burned: bigint; epochs: number; rent: bigint; left: bigint; /** recovered valued in target atoms - burned - rent */ net: bigint }
/** The whole uncontested drain of one pot: sweep, then sweep the rolled-over remainder while that still nets more than
 *  its epochs cost (a settled bid epoch re-calibrates the rate upwards, at most x 2 on the v2 reward module). */
export function potPlan(i: PotStepInput, maxSweeps = 6): PotPlan {
  const qd = i.quoteDecimals ?? 6, td = i.targetDecimals ?? 9;
  const out: PotPlan = { sweeps: [], recovered: 0n, burned: 0n, epochs: 0, rent: 0n, left: i.pot, net: 0n };
  let pot = i.pot, rate = i.rateE6;
  for (let n = 0; n < maxSweeps; n++) {
    const s = potNextStep({ ...i, pot, rateE6: rate });
    if (s.action === "stop") break;
    const rateAfter = rewardNextReserveRate(s.rateAtBid, pot, s.bid, s.virtBids, "v2");
    out.sweeps.push({ emptyEpochs: s.emptyEpochs, rateAtBid: s.rateAtBid, pot, virtBids: s.virtBids, bid: s.bid, payout: s.payout, remainder: pot - s.payout, rateAfter });
    out.recovered += s.payout; out.burned += s.bid; out.epochs += s.emptyEpochs + 1;
    pot -= s.payout; rate = rateAfter;
  }
  out.rent = BigInt(out.epochs) * i.epochCost; out.left = pot;
  out.net = quoteValueInTarget(out.recovered, qd, td, i.targetUsd) - out.burned - out.rent;
  return out;
}

export interface PotAnswerInput extends Omit<PotStepInput, "pot"> {
  /** the ACTIVE epoch: its pot, its Bvirt (fixed at StartEpoch), what we have in it and what everybody else has */
  quotePot: bigint; virtBids: bigint; ours: bigint; rivals: bigint;
}
export interface PotAnswer { add: bigint; why: string; netAnswer: bigint; netWait: bigint }
/** Somebody else bid into an epoch of ours. Answer (top our bid up to b* against Bvirt + theirs) or let it settle?
 *  Both futures are valued in target atoms: what this epoch pays us, less what we burn in it, plus the uncontested
 *  `potPlan` of what rolls over at the reserve rate the settlement leaves behind. A dust bid in an early "empty" epoch
 *  (below ceil(Bvirt / 4) the v2 module still halves the rate) is NOT answered: at a high rate b* is a large share of
 *  the pot's value, and the rollover is worth almost all of it. A real bid at a low rate is: it takes the pot. */
export function potAnswer(i: PotAnswerInput): PotAnswer {
  const qd = i.quoteDecimals ?? 6, td = i.targetDecimals ?? 9;
  const val = (q: bigint) => quoteValueInTarget(q, qd, td, i.targetUsd);
  const V = val(i.quotePot);
  const future = (ourBid: bigint) => {
    const B = ourBid + i.rivals, paid = B > 0n ? (i.quotePot * B) / (B + i.virtBids) : 0n, rollover = i.quotePot - paid;
    const rate = rewardNextReserveRate(i.rateE6, i.quotePot, B, i.virtBids, "v2");
    const mine = rewardPayout(i.quotePot, ourBid, B, i.virtBids);
    const next = potPlan({ pot: rollover, rateE6: rate, minBatchQuote: i.minBatchQuote, targetUsd: i.targetUsd, quoteDecimals: qd, targetDecimals: td, epochCost: i.epochCost });
    return val(mine) - ourBid + (next.net > 0n ? next.net : 0n);
  };
  const want = maxNetBid(V, i.virtBids + i.rivals), netWait = future(i.ours);
  if (i.rivals <= 0n || want <= i.ours) return { add: 0n, why: "nothing to answer", netAnswer: netWait, netWait };
  const netAnswer = future(want);
  if (netAnswer > netWait) return { add: want - i.ours, why: `answering nets ${netAnswer} against ${netWait} for letting it settle`, netAnswer, netWait };
  return { add: 0n, why: `letting the epoch settle nets ${netWait}, answering ${netAnswer}: not answered`, netAnswer, netWait };
}
