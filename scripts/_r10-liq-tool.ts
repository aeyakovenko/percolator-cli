/** DEVNET ONLY, ROUND-10 (9db4c10 vault) BED ONLY: its vault-deposit SETUP sends RefreshLegs without an oracle update, which the f55ecf6 vault refuses (106; use pvLiveMarkIxs). The OracleAmm ENTRY cap (9db4c10: an inventory-increasing fill needs the LP's total initial margin incl.
 *  the fill <= LP equity / 10, else 609) on the round-10 liquidation bed (scripts/_r10-liq.sh), read and probed with
 *  this client's helpers (src/lean/liquidator.ts ammEntryCapProblem / ammEntryCapMaxFill / ammEntryFillIm).
 *    cap <label>                              the LP: equity, totalIm, the cap (equity / 10), the room; per market its leg,
 *                                             the slot's imBps / minMm and the largest inventory-increasing fill admitted
 *    taker <portfolio name> <SYM> <long|short> <qty> [send]   an opening fill of a funder-owned watched portfolio against
 *                                             the vault's ctx: the client's prediction (609 or pass) vs the RPC simulation;
 *                                             with `send`, sent when the simulation passes
 *  Env: R9_MANIFEST, R9_KEY_DIR, R9_SCRATCH, LIQ_OUT, SOLANA_RPC_URL (scripts/_r10-liq.sh run). */
import { PublicKey } from "@solana/web3.js";
import { SIDE, TRADE_MODE, ammEntryCapMaxFill, ammEntryCapProblem, ammEntryFillIm, oracleAmmTradeFresh, parseMarket, parseOracleAmmCtx, parsePortfolio, type AmmEntryCap } from "../src/lean/index.js";
import { U, acct, conservation, sendTx, simulate } from "./_lean-lib.js";
import { readMockFeed } from "./_r9-liq9-mock.js";
import { AMM, CTX, DEX, FEED, LP, MK, O, P, SYMS, conn, devnet, funder, say, watched } from "./_r9-liq9-lib.js";

async function capState() {
  const lp = parsePortfolio((await acct(conn, LP()))!), ctx = parseOracleAmmCtx((await acct(conn, CTX()))!), slot = await conn.getSlot("confirmed");
  const per: Record<string, { c: AmmEntryCap; legSide: number; legRaw: bigint; mark: bigint }> = {};
  for (const s of SYMS) {
    const m = parseMarket((await acct(conn, MK(s)))!), feed = readMockFeed((await acct(conn, FEED(s)))!).priceE6, sl = ctx.slots.find((x) => x.marketId === m.marketId)!;
    const leg = lp.legs.find((l) => l.market.equals(MK(s)) && l.rawBasis > 0n && l.side !== SIDE.FLAT);
    per[s] = { c: { lpEquity: lp.capital + lp.totalLockedMm, lpTotalIm: lp.totalIm, imBps: sl.imBps, minMm: sl.minMm, refPrice: m.markPrice > feed ? m.markPrice : feed }, legSide: leg?.side ?? SIDE.FLAT, legRaw: leg?.rawBasis ?? 0n, mark: m.markPrice };
  }
  return { lp, per, slot };
}
const sideName = (s: number) => (s === SIDE.LONG ? "long" : s === SIDE.SHORT ? "short" : "flat");
function capLine(label: string, st: Awaited<ReturnType<typeof capState>>): string {
  const eq = st.lp.capital + st.lp.totalLockedMm, cap = eq / 10n, room = cap - st.lp.totalIm;
  return `ENTRY CAP ${label} @slot ${st.slot}: LP equity $${U(eq)} -> cap $${U(cap)} (a tenth); LP totalIm $${U(st.lp.totalIm)} = ${(Number((st.lp.totalIm * 10_000n) / (cap > 0n ? cap : 1n)) / 100).toFixed(2)} % of the cap; room $${room < 0n ? "-" : ""}${U(room < 0n ? -room : room)}${room < 0n ? " (OVER the cap: only reducing fills quote)" : ""} | ` +
    SYMS.map((s) => { const p = st.per[s], mf = ammEntryCapMaxFill(p.c); return `${s}: LP ${sideName(p.legSide)} ${p.legRaw}, slot imBps ${p.c.imBps} minMm $${U(p.c.minMm)}, largest inventory-INCREASING fill now ${mf === null ? "unlimited" : `${mf} units ($${U((mf * p.c.refPrice) / 1_000_000n)})`}`; }).join("; ");
}
(async () => {
  const [cmd, ...a] = process.argv.slice(2);
  if (cmd === "cap") say(capLine(a.join(" ") || "now", await capState()));
  else if (cmd === "taker") {
    const [name, sym, side, qtyS, sendFlag] = a, pk = new PublicKey(watched()[name]), long = side === "long", qty = BigInt(qtyS);
    const st = await capState(), p = st.per[sym];
    say(capLine(`before the ${side} ${qty} ${sym} fill of ${name}`, st));
    // a taker BUY makes the LP sell: inventory-increasing when the LP is short or flat on that market (and vice versa)
    const lpAdds = long ? p.legSide !== SIDE.LONG : p.legSide !== SIDE.SHORT, incQty = lpAdds ? qty : qty > p.legRaw ? qty - p.legRaw : 0n;
    const prob = incQty > 0n ? ammEntryCapProblem(p.c, incQty) : null;
    say(`  client: the fill ${incQty > 0n ? `INCREASES the LP's ${sym} inventory by ${incQty} (entry IM $${U(ammEntryFillIm(p.c, incQty))})` : "only REDUCES the LP's inventory (never capped)"} -> predicted ${prob ? `609 imCapExceeded: ${prob.why}` : "to pass the entry cap"}`);
    const lim = long ? p.mark + (p.mark * 60n) / 10_000n : p.mark - (p.mark * 60n) / 10_000n;
    const ixs = await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: pk, taker: O, lpPortfolio: LP(), matcherProgram: AMM, matcherCtx: CTX(), leg: { market: MK(sym), mode: TRADE_MODE.NETTED, takerIsLong: long, maxQty: qty, limitPrice: lim } });
    const sim = await simulate(conn, O, ixs);
    const agree = prob ? sim.code === 609 : sim.code !== 609;
    say(`  RPC simulation: ${sim.name} (${sim.cu} CU) -> the client's entry-cap prediction ${agree ? "AGREES" : "DISAGREES"}${!prob && !sim.ok ? " (refused for another reason than the entry cap)" : ""}`);
    if (sendFlag === "send" && sim.ok) { await devnet(); const sig = await sendTx(conn, funder, ixs, [], 900_000); say(`  SETUP sent | ${sig}`); say(capLine("after it", await capState())); }
  } else if (cmd === "close") {
    // SETUP: a funder-owned watched portfolio closes its leg on <SYM> REDUCE-ONLY (mode 1; the only fill the matcher
    // quotes on a market with an ADL haircut, where a netted fill is refused 600), in fills of at most maxFillQty
    const pk = new PublicKey(watched()[a[0]]), sym = a[1], ctx = parseOracleAmmCtx((await acct(conn, CTX()))!);
    for (let i = 0; i < 20; i++) {
      const leg = parsePortfolio((await acct(conn, pk))!).legs.find((l) => l.market.equals(MK(sym)) && l.rawBasis > 0n && l.side !== SIDE.FLAT);
      if (!leg) break;
      const m = parseMarket((await acct(conn, MK(sym)))!), maxFill = ctx.slots.find((x) => x.marketId === m.marketId)!.maxFillQty, long = leg.side === SIDE.LONG, q = leg.rawBasis < maxFill ? leg.rawBasis : maxFill;
      const ixs = await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: pk, taker: O, lpPortfolio: LP(), matcherProgram: AMM, matcherCtx: CTX(), leg: { market: MK(sym), mode: TRADE_MODE.CLOSE, takerIsLong: long, maxQty: q, limitPrice: long ? 1n : m.markPrice * 2n } });
      const sim = await simulate(conn, O, ixs);
      if (!sim.ok) { say(`  reduce-only close of ${q} ${sym} (${a[0]} ${long ? "long" : "short"} ${leg.rawBasis}) simulates ${sim.name}`); break; }
      await devnet(); say(`  SETUP ${a[0]}: reduce-only close of ${q} ${sym} (leg ${leg.rawBasis}) | ${await sendTx(conn, funder, ixs, [], 900_000)}`);
    }
    say(capLine(`after closing ${a[0]} ${sym}`, await capState()));
  } else if (cmd === "vault-deposit" || cmd === "vault-cancel") {
    // SETUP by the funder on OUR vault receipt: DepositVault (the LP's open legs refreshed first) / CancelWithdrawVault
    const { mani } = await import("./_r9-liq9-lib.js"), v = mani.ammVault.vault, vp = new PublicKey(v.program), V = { dex: DEX, mint: new PublicKey(mani.usdc), vault: (await import("../src/lean/index.js")).deriveDexVault(P, DEX)[0] };
    const { pvDeposit, pvCancelWithdraw, refreshLeg, parsePvVault } = await import("../src/lean/index.js"), { getAssociatedTokenAddressSync } = await import("@solana/spl-token"), { parseUsd } = await import("./_lean-lib.js");
    const lp = parsePortfolio((await acct(conn, LP()))!), open = lp.legs.filter((l) => l.rawBasis > 0n && l.side !== SIDE.FLAT);
    await devnet();
    const before = parsePvVault((await acct(conn, new PublicKey(v.state)))!);
    const ixs = cmd === "vault-cancel" ? [pvCancelWithdraw(vp, { vault: new PublicKey(v.state), receipt: new PublicKey(v.receipt), owner: O })]
      : [...open.map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: LP() })), pvDeposit(vp, V, { vault: new PublicKey(v.state), receipt: new PublicKey(v.receipt), owner: O, vaultPortfolio: LP(), percolatorProgram: P, openLegMarkets: open.map((l) => l.market), sourceToken: getAssociatedTokenAddressSync(V.mint, O), amount: parseUsd(a[0]) })];
    const sim = await simulate(conn, O, ixs);
    say(`${cmd === "vault-cancel" ? "CancelWithdrawVault of our receipt" : `DepositVault $${a[0]} onto our receipt (the LP's ${open.length} leg(s) refreshed first)`} simulates ${sim.name}`);
    if (sim.ok) { const sig = await sendTx(conn, funder, ixs, [], 900_000); const after = parsePvVault((await acct(conn, new PublicKey(v.state)))!); say(`  SETUP sent | ${sig} | vault totalShares ${before.totalShares} -> ${after.totalShares}`); say(capLine("after it", await capState())); }
  } else throw new Error("usage: _r10-liq-tool.ts cap <label> | taker <name> <SYM> <long|short> <qty> [send] | vault-deposit <usd> | vault-cancel");
  say(`conservation: ${(await conservation(conn, P, DEX)).line}`);
  process.exit(0);
})().catch((e) => { console.error("ERR", String((e as Error)?.stack ?? e).replace(/api-key=[^ &"]+/g, "api-key=***").slice(0, 1200)); process.exit(1); });
