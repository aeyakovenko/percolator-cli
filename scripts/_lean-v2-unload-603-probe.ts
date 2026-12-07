/** DEVNET ONLY, read-only (simulateTransaction, nothing is signed or sent): the mode-4 fill the unload plan sent BEFORE issue #132.1
 *  (min(held, maxFillQty), limited by maxInvQty only) against an OracleAmm whose utilisation limit is reached.
 *  usage: _lean-v2-unload-603-probe.ts <dir of manifest-takeover-U.json>   (the feed must be fresh: run the bed's
 *  `drive` with PHASES=hold:40 next to it) */
import { Connection, PublicKey, Transaction, ComputeBudgetProgram } from "@solana/web3.js";
import * as fs from "fs";
import * as L from "../src/lean/index.js";
const OUT = process.argv[2];
const mani = JSON.parse(fs.readFileSync(`${OUT}/manifest-takeover-U.json`, "utf8"));
const conn = new Connection(`https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${process.env.HOME}/.helius`, "utf8").trim()}`, "confirmed");
await L.assertDevnet(conn);
const P = new PublicKey(mani.percolator), dex = new PublicKey(mani.dex), e = mani.markets.TKU, M = new PublicKey(e.market);
const ctxK = new PublicKey(e.amm.ctx), lpK = new PublicKey(e.amm.lpPortfolio), tk = new PublicKey(mani.liquidator.portfolios.shared), owner = new PublicKey(mani.liquidator.owner);
const [mi, ci, li, ti] = await conn.getMultipleAccountsInfo([M, ctxK, lpK, tk], "confirmed");
const m = L.marketState(M, Buffer.from(mi!.data)), ctx = L.parseOracleAmmCtx(Buffer.from(ci!.data)), lp = L.portfolioState(lpK, Buffer.from(li!.data)), t = L.portfolioState(tk, Buffer.from(ti!.data));
const slot = ctx.slots.find((s: any) => s.marketId === m.marketId)!, lpLeg = lp.legs.find((l: any) => l.marketId === m.marketId && l.side !== 0), tLeg = t.legs.find((l: any) => l.marketId === m.marketId && l.side !== 0);
const U = (x: bigint) => (Number(x) / 1e6).toFixed(6);
const lpEq = lp.capital + lp.totalLockedMm;
const lim = L.ammUtilMaxInv({ lpEquity: lpEq, maxUtilBps: ctx.maxUtilBps, allowedCount: ctx.allowedCount, refPrice: m.markPrice });
console.log(`AMM ctx: maxInvQty ${slot.maxInvQty}, maxFillQty ${slot.maxFillQty}, maxUtilBps ${ctx.maxUtilBps} over ${ctx.allowedCount} market(s); LP equity $${U(lpEq)} (unsettled), mark $${U(m.markPrice)} -> utilisation limit ${lim} units; AMM inventory ${lpLeg ? `side ${lpLeg.side} raw ${lpLeg.rawBasis}` : "flat"}; takeover portfolio holds ${tLeg ? `side ${tLeg.side} raw ${tLeg.rawBasis}` : "nothing"}`);
const sim = async (qty: bigint) => {
  const ixs = await L.oracleAmmTradeFresh(conn, P, { dex, takerPortfolio: tk, taker: owner, lpPortfolio: lpK, matcherProgram: new PublicKey(e.amm.matcherProgram), matcherCtx: ctxK,
    leg: { market: M, mode: 4, takerIsLong: true, maxQty: qty, limitPrice: m.markPrice + m.markPrice / 100n } });
  const tx = new Transaction({ feePayer: owner, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }), ...ixs);
  const r = await conn.simulateTransaction(tx);
  return r.value.err ? JSON.stringify(r.value.err) : "OK";
};
if (tLeg) {
  const held = tLeg.rawBasis, oldFill = held < slot.maxFillQty ? held : slot.maxFillQty;
  console.log(`the fill the plan WITHOUT the utilisation limit sends (min(held, maxFillQty) = ${oldFill}; maxInvQty room ${slot.maxInvQty - (lpLeg?.rawBasis ?? 0n)}): ${await sim(oldFill)}`);
}
