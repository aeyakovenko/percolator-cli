/** DEVNET ONLY. On a round-5 devnet deployment: each market's LONG prize portfolio buys maxFillQty from the shared
 *  OracleAmm (mode 4), so the AMM holds a short the prize portfolio can later close against in mode 1 (the unbanded exit
 *  of dcf6996; a mode-1 close needs BOTH sides to reduce — against a flat AMM the core answers 125 legNotFound).
 *  `--close` sends that mode-1 close instead (with a limit price).  V2_MANIFEST=<manifest> npx tsx scripts/_lean-v2-amm-open-devnet.ts [--close] */
import { PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import { assertDevnet, maskSecrets, TRADE_MODE, oracleAmmTradeFresh, parseMarket, parsePortfolio, parseOracleAmmCtx } from "../src/lean/index.js";
import { HOME, loadKp, makeConn, readManifest, sendTx, acct } from "./_r4-eth-lib.js";

(async () => {
  const mani = readManifest(process.env.V2_MANIFEST!);
  if (!String(mani.cluster).startsWith("devnet")) throw new Error("not a devnet manifest");
  const conn = makeConn(process.env.SOLANA_RPC_URL ?? `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`);
  const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey, close = process.argv.includes("--close");
  const P = new PublicKey(mani.percolator), AMM = new PublicKey(mani.oracleAmmMatcher), DEX = new PublicKey(mani.dex), CTX = new PublicKey(mani.ammVault.ctx), LP = new PublicKey(mani.prizes.ammLp);
  const ctx = parseOracleAmmCtx((await acct(conn, CTX))!);
  for (const s of ["BTC", "ETH"]) {
    const M = new PublicKey(mani.markets[s].market), T = new PublicKey(mani.prizes[`${s.toLowerCase()}Long`]);
    const m = parseMarket((await acct(conn, M))!), qty = ctx.slots.find((x) => x.marketId === m.marketId)!.maxFillQty;
    for (let i = 0; ; i++) {
      try {
        await assertDevnet(conn);
        const leg = close ? { market: M, mode: TRADE_MODE.CLOSE, takerIsLong: true, maxQty: qty, limitPrice: 1n } : { market: M, mode: TRADE_MODE.NETTED, takerIsLong: true, maxQty: qty };
        const sig = await sendTx(conn, funder, await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: T, taker: O, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: leg as any }), [], 800_000);
        const lp = parsePortfolio((await acct(conn, LP))!).legs.find((l) => l.marketId === m.marketId);
        console.log(`${s}: ${close ? "mode-1 close (limit $0.000001)" : "open"} ${qty} units, long prize portfolio vs the AMM at mark $${(Number(m.markPrice) / 1e6).toFixed(2)}: ${sig} — AMM leg now ${lp ? `${lp.sideName} ${lp.rawBasis}` : "flat"}`);
        break;
      } catch (e) { if (i >= 4) { console.log(`${s}: FAILED ${maskSecrets(String((e as Error).message)).replace(/\s+/g, " ").slice(0, 300)}`); break; } await new Promise((r) => setTimeout(r, 2500)); }
    }
  }
  process.exit(0);
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.message ?? e)).slice(0, 400)); process.exit(1); });
