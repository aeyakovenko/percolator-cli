/** READ-ONLY availability probe for a round-5 v2 manifest (sends nothing: simulateTransaction without signatures).
 *  Every PROBE_MS (default 8000) for PROBE_MIN minutes (default 16), per market (BTC, ETH), through the deployment's
 *  shared OracleAmm ctx:
 *    open buy   the market's long prize portfolio buys QTY more (mode 4)        -> banded by the matcher (604 outside)
 *    open sell  the short prize portfolio sells QTY more (mode 4)
 *    exit long  the long prize portfolio closes QTY in mode 1 with a limit price  -> unbanded at dcf6996
 *    exit short the short prize portfolio closes QTY in mode 1 with a limit price
 *  and the mark-vs-feed lag (the Pyth price account the matcher reads) and conf at that moment. The client's quote
 *  model (oracleAmmQuote with matcherBandBps) is evaluated on the same snapshot and compared with the simulation.
 *  Output: one line per probe and a summary; JSON to PROBE_OUT. Env: LEAN_MANIFEST, LEAN_RPC_URL, PROBE_MS, PROBE_MIN. */
import { PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import {
  maskSecrets, TRADE_MODE, matcherBandBps, oracleAmmTradeFresh, parseMarket, parsePortfolio, parseOracleAmmCtx, parsePriceUpdateV2, oracleAmmQuote, OracleAmmQuoteError,
} from "../src/lean/index.js";
import { HOME, makeConn, acct, readManifest, sleep } from "./_r4-eth-lib.js";
import { simulate } from "./_r5-lib.js";

const mani = readManifest(process.env.LEAN_MANIFEST!);
const rpc = process.env.LEAN_RPC_URL ?? `https://${String(mani.cluster).startsWith("devnet") ? "devnet" : "mainnet"}.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = makeConn(rpc);
const P = new PublicKey(mani.percolator), AMM = new PublicKey(mani.oracleAmmMatcher), DEX = new PublicKey(mani.dex), CTX = new PublicKey(mani.ammVault.ctx), LP = new PublicKey(mani.prizes.ammLp);
const O = new PublicKey(mani.funder ?? mani.owner ?? mani.programs?.percolator?.authority ?? "11111111111111111111111111111111");
const MS = Number(process.env.PROBE_MS ?? "8000"), MIN = Number(process.env.PROBE_MIN ?? "16");
const say = (l: string) => console.log(maskSecrets(l));
const SYMS = ["BTC", "ETH"] as const;

(async () => {
  const rows: any[] = [], end = Date.now() + MIN * 60_000;
  const owner = (await (async () => parsePortfolio((await acct(conn, new PublicKey(mani.prizes.btcLong)))!).owner)());
  void O;
  while (Date.now() < end) {
    for (const s of SYMS) {
      try {
        const M = new PublicKey(mani.markets[s].market), long = new PublicKey(mani.prizes[`${s.toLowerCase()}Long`]), short = new PublicKey(mani.prizes[`${s.toLowerCase()}Short`]);
        const feedKey = new PublicKey(mani.pythOracle.markets[s].priceFeedAccount);
        const [mB, fB, cB, lB] = await Promise.all([acct(conn, M), acct(conn, feedKey), acct(conn, CTX), acct(conn, LP)]);
        const m = parseMarket(mB!), f = parsePriceUpdateV2(fB!), ctx = parseOracleAmmCtx(cB!), lp = parsePortfolio(lB!);
        const slotCfg = ctx.slots.find((x) => x.marketId === m.marketId)!, qty = slotCfg.maxFillQty / 2n > 0n ? slotCfg.maxFillQty / 2n : 1n;
        const sim = async (taker: PublicKey, mode: number, takerIsLong: boolean, limitPrice?: bigint) => {
          try { const r = await simulate(conn, owner, await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: taker, taker: owner, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: M, mode, takerIsLong, maxQty: qty, ...(limitPrice ? { limitPrice } : {}) } as any }));
            return r.ok ? "OK" : r.code !== null ? String(r.code) : r.name.slice(0, 40); } catch (e) { return `ERR ${String((e as Error).message).slice(0, 40)}`; }
        };
        const ageS = Math.floor(Date.now() / 1000) - Number(f.publishTime);
        const model = (mode: number, takerIsLong: boolean) => {
          if (BigInt(ageS) > slotCfg.maxFeedAge) return "300";   // feed older than the ctx allows (no keeper pushing)
          try { oracleAmmQuote(ctx, lp, { mode, takerIsLong, marketId: m.marketId, maxQty: qty, markPrice: m.markPrice, maxMoveBps: matcherBandBps("v2", m), feed: { price: f.priceE6!, conf: f.confE6! }, adlActive: false } as any); return "OK"; }
          catch (e) { return e instanceof OracleAmmQuoteError ? String(e.code) : `ERR ${String((e as Error).message).slice(0, 30)}`; }
        };
        const row = { t: new Date().toISOString().slice(11, 19), sym: s, mark: m.markPrice.toString(), feed: f.priceE6!.toString(), lagBps: Number(((f.priceE6! - m.markPrice) * 1_000_000n) / m.markPrice) / 100, confBps: Number((f.confE6! * 1_000_000n) / f.priceE6!) / 100,
          feedAgeS: Math.floor(Date.now() / 1000) - Number(f.publishTime), bandBps: Number(matcherBandBps("v2", m)), qty: qty.toString(),
          openBuy: await sim(long, TRADE_MODE.NETTED, true), openSell: await sim(short, TRADE_MODE.NETTED, false),
          exitLong: await sim(long, TRADE_MODE.CLOSE, true, 1n), exitShort: await sim(short, TRADE_MODE.CLOSE, false, m.markPrice * 2n),
          modelOpenBuy: model(TRADE_MODE.NETTED, true), modelOpenSell: model(TRADE_MODE.NETTED, false) };
        rows.push(row);
        say(`${row.t} ${s} lag ${row.lagBps.toFixed(2).padStart(7)} bps conf ${row.confBps.toFixed(2)} feed age ${row.feedAgeS}s band ${row.bandBps} | open buy ${row.openBuy} (model ${row.modelOpenBuy}) sell ${row.openSell} (model ${row.modelOpenSell}) | mode-1 exit long ${row.exitLong} short ${row.exitShort}`);
      } catch (e) { say(`${new Date().toISOString().slice(11, 19)} ${s} probe failed: ${String((e as Error).message).slice(0, 120)}`); }
    }
    if (process.env.PROBE_OUT) fs.writeFileSync(process.env.PROBE_OUT, JSON.stringify(rows, null, 1) + "\n");
    await sleep(MS);
  }
  for (const s of SYMS) {
    const r = rows.filter((x) => x.sym === s), pct = (k: string) => `${r.filter((x) => x[k] === "OK").length}/${r.length}`;
    const mis = r.filter((x) => x.openBuy !== x.modelOpenBuy || x.openSell !== x.modelOpenSell).length;
    say(`SUMMARY ${s}: ${r.length} probes; open buy OK ${pct("openBuy")}, open sell OK ${pct("openSell")}, mode-1 exit long OK ${pct("exitLong")}, exit short OK ${pct("exitShort")}; |lag| max ${Math.max(0, ...r.map((x) => Math.abs(x.lagBps))).toFixed(2)} bps, median ${(r.map((x) => Math.abs(x.lagBps)).sort((a, b) => a - b)[Math.floor(r.length / 2)] ?? 0).toFixed(2)} bps; conf ${Math.min(...r.map((x) => x.confBps)).toFixed(2)}..${Math.max(...r.map((x) => x.confBps)).toFixed(2)} bps; client model != simulation on ${mis} probe(s)`);
  }
  process.exit(0);
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.message ?? e)).slice(0, 600)); process.exit(1); });
