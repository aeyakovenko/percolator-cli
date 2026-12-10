/** READ ONLY (no keypair is loaded; simulations only, nothing is sent). How large a reduce-only slice of the round-8
 *  cross position does the core accept RIGHT NOW against the round-8 ctx? Simulates TradeWithMatcher mode 1 of the
 *  cross portfolio (lean-mainnet-v5.json) for a ladder of quantities on both legs and prints the portfolio's margin
 *  numbers next to it. Raw read of the 1,712 B ctx, as in scripts/lean-mainnet-r9-migrate.ts.
 *    npx tsx scripts/_r9-close-sim-mainnet.ts [manifest] */
import * as fs from "fs";
import { PublicKey } from "@solana/web3.js";
import { maskSecrets, parseMarket, parsePortfolio, tradeWithMatcher, withLegRefresh, notionalAtMark, SIDE, TRADE_MODE } from "../src/lean/index.js";
import { makeConn, readManifest, acct, simulate, U } from "./_lean-lib.js";

const mani = readManifest(process.argv[2] ?? "lean-mainnet-v5.json"), DEVNET = String(mani.cluster).startsWith("devnet");
const conn = makeConn(`https://${DEVNET ? "devnet" : "mainnet"}.helius-rpc.com/?api-key=${fs.readFileSync(`${process.env.HOME}/.helius`, "utf8").trim()}`);
const say = (l: string) => console.log(maskSecrets(l));
const P = new PublicKey(mani.percolator), DEX = new PublicKey(mani.dex), AMM = new PublicKey(mani.oracleAmmMatcher), O = new PublicKey(mani.upgradeAuthority);
const CTX = new PublicKey(mani.ammVault.ctx), LP = new PublicKey(mani.ammVault.vault.portfolio);
(async () => {
  const slot = BigInt(await conn.getSlot("confirmed")), ctx = (await acct(conn, CTX))!;
  for (const [name, key] of [["userCross", mani.prizes.userCross], ["canary", mani.canary?.portfolio]] as const) {
    if (!key) continue;
    const pf = new PublicKey(key), p = parsePortfolio((await acct(conn, pf))!), legs = p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
    let N = 0n; const ms = new Map<string, ReturnType<typeof parseMarket>>();
    for (const l of legs) { const m = parseMarket((await acct(conn, l.market))!); ms.set(l.market.toBase58(), m); N += notionalAtMark(l.rawBasis, m.markPrice); }
    const eq = p.capital + p.totalLockedMm;
    say(`${name} ${key}: capital $${U(p.capital)} + locked MM $${U(p.totalLockedMm)} = $${U(eq)}; totalIm $${U(p.totalIm)}; notional at the mark $${U(N)} -> equity ${(Number((eq * 1_000_000n) / (N || 1n)) / 10_000).toFixed(2)} % of notional (IM 5 %, MM 2.5 %); posPnl ${legs.map((l) => U(l.posPnl)).join(" / ")}`);
    for (const l of legs) {
      const m = ms.get(l.market.toBase58())!, i = [...Array(Math.min(ctx.readUInt8(169), 8)).keys()].find((k) => ctx.readBigUInt64LE(176 + 8 * k) === m.marketId)!;
      const s = 304 + i * 176, maxFill = ctx.readBigUInt64LE(s + 16), feed = new PublicKey(ctx.subarray(s + 40, s + 72)), long = l.side === SIDE.LONG;
      say(`  ${long ? "LONG" : "SHORT"} ${l.rawBasis} of market id ${m.marketId}: mark $${U(m.markPrice)}, oracle age ${slot - m.lastOracleSlot} slots, leg refreshed ${slot - l.lastRefreshSlot} slots ago, ctx maxFillQty ${maxFill}`);
      for (const q of [maxFill / 100n, maxFill / 10n, maxFill / 4n, maxFill / 2n, maxFill, l.rawBasis].filter((x, k, a) => x > 0n && a.indexOf(x) === k)) {
        const base = tradeWithMatcher(P, { dex: DEX, takerPortfolio: pf, taker: O, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, extraAccounts: [feed], legs: [{ market: l.market, mode: TRADE_MODE.CLOSE, takerIsLong: long, maxQty: q, limitPrice: long ? 1n : m.markPrice * 2n }] });
        const r = await simulate(conn, O, (await withLegRefresh(conn, [base], { percolator: P })).instructions);
        say(`      close ${String(q).padStart(9)} (~$${U(notionalAtMark(q, m.markPrice))}${q > maxFill ? ", above maxFillQty: the matcher fills maxFillQty" : ""}): ${r.ok ? `OK (${r.cu} CU)` : r.name}`);
      }
    }
  }
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1500)); process.exit(1); });
