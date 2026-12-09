/**
 * `buildAtomicBundle`: one-call, UNSIGNED instruction list for an action that needs same-slot fresh legs:
 *
 *   [ adapterCrank (only if `adapter` given), RefreshLeg (WINNERS, then neutral, then LOSERS)..., action ]
 *
 * It wraps `withLegRefresh` (refresh.ts) — the RefreshLeg set, the "never refresh the liquidation victim" rule and the
 * trailing leg Markets appended to the action are exactly what `withLegRefresh` produces; this helper only puts the
 * optional oracle crank in front and ORDERS the RefreshLeg instructions. It never signs and never sends.
 *
 * WINNER / LOSER (the core's settleAndRefreshLeg): for an open leg (`side != FLAT && rawBasis > 0`) with `kSide` = the
 * Market's cumulative `kLong` / `kShort` of the leg's side:
 *   - WINNER  `kSide > entryK`: gain = floor(rawBasis * (kSide - entryK) / (POS_SCALE * K_SCALE)) is credited to the
 *             leg's `posPnl`, then moved into the portfolio's free `capital` — from the market's `realizedPool` R_m, or
 *             fronted from its insurance I_m — or left as `posPnl` when neither backs it. A winner refresh never fails
 *             for lack of backing and never lowers `capital`.
 *   - LOSER   `entryK > kSide`: loss = ceil(rawBasis * (entryK - kSide) / (POS_SCALE * K_SCALE)) burns the leg's own
 *             `posPnl`, then the portfolio's shared free `capital`, then ONLY this leg's `lockedMm`. What is left is
 *             bad debt, and RefreshLeg does not settle a bankrupt leg: the WHOLE transaction fails with
 *             insufficientMargin (107).
 *   - NEUTRAL `kSide == entryK`: no new PnL.
 *
 * WHY WINNERS FIRST: free `capital` is shared across the legs of a cross-margined portfolio. Refreshing the winning
 * legs first realizes their gains into `capital` BEFORE a losing leg debits it, so a loss that exceeds
 * (leg posPnl + current free capital + that leg's lockedMm) but is covered by the portfolio's other, winning legs
 * settles instead of reverting the bundle with 107. Losers-first can revert a bundle winners-first lands.
 *
 * THE OPPOSITE PULL — SAME MARKET, DIFFERENT PORTFOLIOS (both sides of a Trade; a taker and the LP of a
 * TradeWithMatcher each holding a leg on one market): the loser's payment goes to that market's insurance repayment /
 * `realizedPool`, which is what winners are paid from. With the winner first, and R_m not yet covering the market's
 * total `posPnl`:
 *   (a) `maxFrontBps == 0`: the gain stays unrealized `posPnl` for this transaction, and the actions' margin checks
 *       count `capital + totalLockedMm` only. At worst the action is cleanly rejected; a later RefreshLeg realizes it.
 *   (b) `maxFrontBps > 0`: the gain is FRONTED from insurance (`insFronted` rises); the loser's refresh right after it
 *       repays the front. Winners-first costs nothing beyond the insurance being lent for the length of the
 *       transaction; losers-first avoids the front altogether when `insFronted` was 0.
 * The default stays winners-first because its failure mode (a 107 revert of a solvent cross-margined portfolio) has no
 * workaround.
 *
 * LIQUIDATE: the program requires EVERY open leg of the victim to be fresh this slot and to match its live Market, or
 * to carry a live-verified bankrupt mark; it settles the target leg itself. Like `withLegRefresh`, this helper never
 * auto-refreshes the victim (a RefreshLeg on a bankrupt leg reverts with 107). For a multi-leg victim pass the
 * RefreshLeg instructions for its OTHER legs in `refresh` — plain `refreshLeg(..)` for a solvent leg, or the
 * permissionless bankrupt probe (`refreshLegProbe`) for a bankrupt one. They are ordered with the rest; probes go
 * last (they assert `loss > posPnl + capital + lockedMm` against the then-current capital).
 *
 * SNAPSHOT CAVEATS: the classification uses the Market K values read now. The adapter crank at the head of the bundle
 * moves K before the refreshes execute; pass `adapter.expectedMark` to classify the cranked market's legs at the
 * projected post-crank K (the price move, plus `adapter.expectedFunding` when given — an adapter crank on a market
 * with a funding cap pays funding with the step, adapterCrankStep). Build the bundle right before sending, and
 * rebuild on retry.
 */
import { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { IX, SIDE, POS_SCALE, K_SCALE } from "./constants.js";
import { projectOracleK } from "./core-math.js";
import { parsePortfolio, parseMarket, type Leg } from "./parsers.js";
import { adapterCrank } from "./instructions.js";
import { withLegRefresh } from "./refresh.js";

export type LegPnlClass = "winner" | "neutral" | "loser" | "probe";
export type AtomicBundleOrder = "winners-first" | "losers-first";

export interface AtomicBundleAdapter {
  /** oracle adapter program id */
  program: PublicKey;
  cfg: PublicKey; market: PublicKey; feed: PublicKey; quoteFeed?: PublicKey;
  /** Optional: the mark (E6) the crank is expected to set; legs on `market` are then classified at the projected K. */
  expectedMark?: bigint;
  /** Optional, with expectedMark: the funding the crank is expected to pass with it (adapterCrankStep's fundSign /
   *  fundE6 — non-zero only on a market with a funding cap). */
  expectedFunding?: { sign: 0 | 1; e6: bigint };
}
export interface AtomicBundleArgs {
  percolator: PublicKey;
  /** ONE percolator Trade, TradeWithMatcher, WithdrawCollateral or Liquidate instruction (as built by instructions.ts). */
  action: TransactionInstruction;
  /** Prepend a permissionless adapter Crank for this market (or several markets). Omit for no crank. */
  adapter?: AtomicBundleAdapter | AtomicBundleAdapter[];
  /** Extra percolator RefreshLeg instructions to include (e.g. a liquidation victim's other legs, or bankrupt probes).
   *  They are de-duplicated against the automatic ones and ordered with them. */
  refresh?: TransactionInstruction[];
  /** Default "winners-first" (see the header for when "losers-first" is the better choice). */
  order?: AtomicBundleOrder;
}
export interface BundleLeg {
  /** "probe" = a caller-supplied bankrupt probe (RefreshLeg optFlag 2): settles nothing, always placed last */
  market: PublicKey; portfolio: PublicKey; class: LegPnlClass;
  /** Unsettled PnL in quote atoms at the classified K (>0 gain, <0 loss, 0 neutral / unknown). */
  pnl: bigint;
}
export interface AtomicBundle {
  /** UNSIGNED: [crank?..., RefreshLeg..., action (+ trailing leg Markets)] */
  instructions: TransactionInstruction[];
  /** number of adapter cranks at the head */
  cranks: number;
  /** the RefreshLeg instructions in bundle order, with their classification */
  legs: BundleLeg[];
}

const ACTION_OPS: readonly number[] = [IX.Trade, IX.TradeWithMatcher, IX.WithdrawCollateral, IX.Liquidate];
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** Classify one leg against its Market's K exactly as the core's settleAndRefreshLeg branches. */
export function classifyLeg(leg: Pick<Leg, "side" | "rawBasis" | "entryK">, k: { kLong: bigint; kShort: bigint }): { class: Exclude<LegPnlClass, "probe">; pnl: bigint } {
  if (leg.side === SIDE.FLAT || leg.rawBasis === 0n) return { class: "neutral", pnl: 0n };
  const kSide = leg.side === SIDE.LONG ? k.kLong : k.kShort;
  const d = POS_SCALE * K_SCALE;
  if (kSide > leg.entryK) return { class: "winner", pnl: (leg.rawBasis * (kSide - leg.entryK)) / d };
  if (leg.entryK > kSide) return { class: "loser", pnl: -ceilDiv(leg.rawBasis * (leg.entryK - kSide), d) };
  return { class: "neutral", pnl: 0n };
}

export async function buildAtomicBundle(conn: Connection, args: AtomicBundleArgs): Promise<AtomicBundle> {
  const { percolator, action } = args;
  if (!action.programId.equals(percolator) || !ACTION_OPS.includes(action.data[0])) {
    throw new Error("buildAtomicBundle: action must be a percolator Trade, TradeWithMatcher, WithdrawCollateral or Liquidate instruction");
  }
  const order: AtomicBundleOrder = args.order ?? "winners-first";
  const adapters = args.adapter ? (Array.isArray(args.adapter) ? args.adapter : [args.adapter]) : [];
  const cranks = adapters.map((a) => adapterCrank(a.program, { cfg: a.cfg, market: a.market, feed: a.feed, percolator, quoteFeed: a.quoteFeed }));

  const extra = args.refresh ?? [];
  for (const ix of extra) {
    if (!ix.programId.equals(percolator) || ix.data[0] !== IX.RefreshLeg || ix.keys.length < 3) throw new Error("buildAtomicBundle: `refresh` must contain percolator RefreshLeg instructions only");
  }
  // withLegRefresh passes the caller's RefreshLegs through (and skips its own duplicates of them), then inserts the missing ones
  const { instructions } = await withLegRefresh(conn, [...extra, action], { percolator });
  const finalAction = instructions[instructions.length - 1];
  const refreshes = instructions.slice(0, -1); // everything in front of the action is a RefreshLeg

  // One more read for the classification: every refreshed (market, portfolio).
  const keys = new Map<string, PublicKey>();
  for (const ix of refreshes) { keys.set(ix.keys[1].pubkey.toBase58(), ix.keys[1].pubkey); keys.set(ix.keys[2].pubkey.toBase58(), ix.keys[2].pubkey); }
  const keyList = [...keys.values()];
  const infos = keyList.length ? await conn.getMultipleAccountsInfo(keyList, "confirmed") : [];
  const data = new Map<string, Buffer>();
  infos.forEach((info, i) => { if (info && info.owner.equals(percolator)) data.set(keyList[i].toBase58(), Buffer.from(info.data)); });
  const expected = new Map(adapters.filter((a) => a.expectedMark !== undefined).map((a) => [a.market.toBase58(), a.expectedMark as bigint]));
  const expectedFund = new Map(adapters.filter((a) => a.expectedMark !== undefined && a.expectedFunding).map((a) => [a.market.toBase58(), a.expectedFunding!]));

  const classified = refreshes.map((ix, index) => {
    const market = ix.keys[1].pubkey, portfolio = ix.keys[2].pubkey;
    let c: { class: LegPnlClass; pnl: bigint } = { class: "neutral", pnl: 0n };
    if (ix.data.length >= 2 && ix.data[1] === 2) return { ix, index, leg: { market, portfolio, class: "probe", pnl: 0n } as BundleLeg };
    try { // an account that vanished / changed type since withLegRefresh's read stays "neutral" — never throw here
      const mb = data.get(market.toBase58()), pb = data.get(portfolio.toBase58());
      if (mb && pb) {
        const m = parseMarket(mb);
        const leg = parsePortfolio(pb).legs.find((l) => l.market.equals(market));
        const exp = expected.get(market.toBase58());
        if (leg) c = classifyLeg(leg, exp !== undefined ? projectOracleK(m, exp, expectedFund.get(market.toBase58())) : m);
      }
    } catch { /* neutral */ }
    return { ix, index, leg: { market, portfolio, ...c } as BundleLeg };
  });
  const rank: Record<LegPnlClass, number> = order === "winners-first" ? { winner: 0, neutral: 1, loser: 2, probe: 3 } : { loser: 0, neutral: 1, winner: 2, probe: 3 };
  classified.sort((a, b) => rank[a.leg.class] - rank[b.leg.class] || a.index - b.index); // stable within a class

  return {
    instructions: [...cranks, ...classified.map((c) => c.ix), finalAction],
    cranks: cranks.length,
    legs: classified.map((c) => c.leg),
  };
}
