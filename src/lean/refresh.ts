/**
 * Same-slot leg freshness helper.
 *
 * `Trade` (open), `TradeWithMatcher`, `WithdrawCollateral` and `Liquidate` reject with `stalePortfolioLeg` (122)
 * unless every open leg of each portfolio involved was refreshed in the *current slot* — on a real cluster that means
 * bundling `RefreshLeg` for each open leg into the same transaction — AND the Market of each of those legs is among
 * the instruction's accounts (the program re-verifies every open leg live against its Market).
 *
 * `withLegRefresh` takes the instructions you want to send and returns them with the required RefreshLeg
 * instructions inserted immediately before each instruction that needs them (skipping legs already refreshed earlier
 * in the same list), and with the missing Markets appended as trailing read-only accounts:
 *   - WithdrawCollateral: the Market of EVERY open leg of the portfolio (the instruction itself carries no market,
 *     so even a single-leg portfolio needs one trailing account);
 *   - Trade / TradeWithMatcher: the Markets of the OTHER open legs of both portfolios (the LP's legs are refreshed
 *     too, so a taker can trade against the AMM's LP without knowing its current inventory);
 *   - Liquidate: the Markets of the victim's OTHER open legs (+ the takeover liquidator's other legs in mode 1).
 *
 * Only legs that are active AND non-flat are refreshed — exactly what the program checks.
 */
import { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { IX, SIDE, STATUS } from "./constants.js";
import { accountKind, parsePortfolio, parseMarket, openLegs, parseOracleAmmCtx, oracleAmmSlotFor } from "./parsers.js";
import { refreshLeg, tradeWithMatcher, claimResolved } from "./instructions.js";

export interface RefreshOptions {
  /** the percolator program the instructions are for */
  percolator: PublicKey;
}

function needsFreshLegs(ix: TransactionInstruction, perc: PublicKey): boolean {
  const op = ix.data[0];
  return ix.programId.equals(perc) && (op === IX.Trade || op === IX.WithdrawCollateral || op === IX.Liquidate || op === IX.TradeWithMatcher);
}

/**
 * Append `markets` to `ix` as trailing READ-ONLY accounts, skipping any key the instruction already carries (a
 * duplicate could not be found by the program's trailing scan anyway, and TradeWithMatcher rejects a duplicate
 * first trailing account with aliasedAccounts 109). Returns `ix` itself when there is nothing to add.
 * Use it directly when you build your own RefreshLeg bundle instead of calling `withLegRefresh`.
 */
export function appendLegMarkets(ix: TransactionInstruction, markets: PublicKey[]): TransactionInstruction {
  const present = new Set(ix.keys.map((k) => k.pubkey.toBase58()));
  const add: PublicKey[] = [];
  for (const mk of markets) {
    if (present.has(mk.toBase58())) continue;
    present.add(mk.toBase58());
    add.push(mk);
  }
  if (!add.length) return ix;
  return new TransactionInstruction({
    programId: ix.programId, data: ix.data,
    keys: [...ix.keys, ...add.map((pubkey) => ({ pubkey, isSigner: false, isWritable: false }))],
  });
}

export async function withLegRefresh(
  conn: Connection, ixs: TransactionInstruction[], opts: RefreshOptions,
): Promise<{ instructions: TransactionInstruction[]; added: number }> {
  const perc = opts.percolator;

  const candidates = new Map<string, PublicKey>();
  for (const ix of ixs) {
    if (!needsFreshLegs(ix, perc)) continue;
    for (const k of ix.keys) candidates.set(k.pubkey.toBase58(), k.pubkey);
  }
  const keys = [...candidates.values()];
  const infos = keys.length ? await conn.getMultipleAccountsInfo(keys, "confirmed") : [];
  const portfolios = new Map<string, ReturnType<typeof parsePortfolio>>();
  infos.forEach((info, i) => {
    if (!info || !info.owner.equals(perc)) return;
    const b = Buffer.from(info.data);
    if (accountKind(b) === "portfolio") portfolios.set(keys[i].toBase58(), parsePortfolio(b));
  });

  const seen = new Set<string>(); // `${market}:${portfolio}`
  const out: TransactionInstruction[] = [];
  let added = 0;
  for (const ixIn of ixs) {
    let ix = ixIn;
    if (ix.programId.equals(perc) && ix.data[0] === IX.RefreshLeg && ix.keys.length >= 3) {
      seen.add(`${ix.keys[1].pubkey.toBase58()}:${ix.keys[2].pubkey.toBase58()}`);
    }
    if (needsFreshLegs(ix, perc)) {
      const isLiquidate = ix.programId.equals(perc) && ix.data[0] === IX.Liquidate;
      if (isLiquidate) {
        // Never auto-refresh the liquidated victim portfolio: `handleLiquidate` settles the
        // target leg itself (with `allowBankrupt = true`), and calling `RefreshLeg` on a bankrupt
        // leg rejects with `insufficientMargin` (107). Callers may supply explicit `RefreshLeg`
        // instructions beforehand for other legs of a solvent multi-leg victim.
        // For mode=1 takeovers (`keys[7]` = liqPortfolio), refresh only the liquidator's OTHER
        // open legs (excluding the target market `keys[1]`, which `handleLiquidate` settles).
        const isTakeover = ix.data.length >= 2 && ix.data[1] === 1 && ix.keys.length >= 8;
        const targetMkt = ix.keys[1]?.pubkey;
        // the Markets of the victim's (and takeover liquidator's) OTHER open legs must ride along.
        const liqPfls = [ix.keys[2]?.pubkey, ...(isTakeover ? [ix.keys[7].pubkey] : [])].filter(Boolean) as PublicKey[];
        ix = appendLegMarkets(ix, liqPfls.flatMap((k) => openLegs(portfolios.get(k.toBase58()) ?? { legs: [] } as any).map((l) => l.market)));
        if (isTakeover && targetMkt) {
          const liqPflKey = ix.keys[7].pubkey;
          const liqPfl = portfolios.get(liqPflKey.toBase58());
          if (liqPfl) {
            for (const leg of openLegs(liqPfl)) {
              if (leg.market.equals(targetMkt)) continue;
              const tag = `${leg.market.toBase58()}:${liqPflKey.toBase58()}`;
              if (seen.has(tag)) continue;
              seen.add(tag);
              out.push(refreshLeg(perc, { dex: liqPfl.dex, market: leg.market, portfolio: liqPflKey }));
              added++;
            }
          }
        }
      } else {
        // Carry every open leg's Market IN the instruction (see header).
        const trailing: PublicKey[] = [];
        for (const k of ix.keys) {
          const p = portfolios.get(k.pubkey.toBase58());
          if (!p) continue;
          for (const leg of openLegs(p)) {
            trailing.push(leg.market);
            const tag = `${leg.market.toBase58()}:${k.pubkey.toBase58()}`;
            if (seen.has(tag)) continue;
            seen.add(tag);
            out.push(refreshLeg(perc, { dex: p.dex, market: leg.market, portfolio: k.pubkey }));
            added++;
          }
        }
        if (ix.programId.equals(perc)) ix = appendLegMarkets(ix, trailing);
      }
    }
    out.push(ix);
  }
  return { instructions: out, added };
}

/**
 * Closing a position settles the long before the short, so the winner's profit can be left as `posPnl` on a
 * now-FLAT leg (the loser's loss hadn't reached R_m yet). That leg stays active and blocks CloseAccount until it is
 * paid out. This returns, for every flat leg with posPnl > 0: RefreshLeg on an ACTIVE market, ClaimResolved
 * (permissionless) on a RESOLVED one, and NOTHING on a WINDDOWN market (a RefreshLeg pays nothing off an ACTIVE
 * market: the leg has to wait for ResolveMarket).
 */
export async function realizeFlatLegs(
  conn: Connection, portfolio: PublicKey, opts: Partial<RefreshOptions> = {},
): Promise<TransactionInstruction[]> {
  const info = await conn.getAccountInfo(portfolio, "confirmed");
  if (!info) throw new Error(`portfolio ${portfolio.toBase58()} not found`);
  const perc = opts.percolator ?? info.owner;
  const p = parsePortfolio(Buffer.from(info.data));
  const flat = p.legs.filter((l) => l.side === SIDE.FLAT && l.posPnl > 0n);
  if (!flat.length) return [];
  const mkts = await conn.getMultipleAccountsInfo(flat.map((l) => l.market), "confirmed");
  const out: TransactionInstruction[] = [];
  flat.forEach((leg, i) => {
    const m = mkts[i];
    if (!m) return;
    const status = parseMarket(Buffer.from(m.data)).status;
    if (status === STATUS.ACTIVE) out.push(refreshLeg(perc, { dex: p.dex, market: leg.market, portfolio }));
    else if (status === STATUS.RESOLVED) out.push(claimResolved(perc, { dex: p.dex, market: leg.market, portfolio }));
  });
  return out;
}

/**
 * ONE-CALL builder for a taker trade against the OracleAmm's LP portfolio: `[RefreshLeg..., TradeWithMatcher]` for
 * ONE market leg, signed by the taker only. It reads the ctx to find the market's pinned feed account and passes it
 * as the FIRST trailing account (core forwards [ctx, feed, lpPortfolio] to the matcher), followed by the other open
 * legs' Markets. Build it right before sending: the leg set is a snapshot.
 * The OracleAmm quotes exactly one leg per instruction (k == 1): for a pair trade put two of these in one transaction
 * and build the second AFTER the first with `otherLegMarkets` = the first leg's market (the leg does not exist yet
 * when this helper snapshots the portfolios, so it cannot be discovered; the first trade itself leaves those legs
 * fresh for the slot, so no extra RefreshLeg is needed).
 * NOT covered here: the market's oracle must be fresh (age <= maxStaleness, else oracleStale 106).
 */
export async function oracleAmmTradeFresh(
  conn: Connection, percolator: PublicKey,
  args: Omit<Parameters<typeof tradeWithMatcher>[1], "legs" | "extraAccounts"> & { leg: Parameters<typeof tradeWithMatcher>[1]["legs"][0]; otherLegMarkets?: PublicKey[] },
): Promise<TransactionInstruction[]> {
  const [ctxInfo, mktInfo] = await conn.getMultipleAccountsInfo([args.matcherCtx, args.leg.market], "confirmed");
  if (!ctxInfo || !mktInfo) throw new Error("oracleAmmTradeFresh: matcher ctx or market account not found");
  const ctx = parseOracleAmmCtx(Buffer.from(ctxInfo.data));
  const marketId = parseMarket(Buffer.from(mktInfo.data)).marketId;
  const slot = oracleAmmSlotFor(ctx, marketId);
  if (!slot) throw new Error(`oracleAmmTradeFresh: market id ${marketId} is not in the OracleAmm allowlist [${ctx.allowedMarkets.join(", ")}]`);
  const { otherLegMarkets, leg, ...rest } = args;
  const base = tradeWithMatcher(percolator, { ...rest, legs: [leg], extraAccounts: [slot.feedAccount] });
  const { instructions } = await withLegRefresh(conn, [base], { percolator });
  if (otherLegMarkets?.length) {
    const last = instructions.length - 1;
    instructions[last] = appendLegMarkets(instructions[last], otherLegMarkets);
  }
  return instructions;
}
