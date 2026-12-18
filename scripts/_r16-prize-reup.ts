// One-off (2026-12-18, round 16): after the BTC long leg of the cross prize portfolio was liquidated (mode 1, 15:28Z),
// top its equity back up to the opening collateral and re-open the BTC long against the OracleAmm so the cross is
// balanced again (BTC long notional ~= ETH short notional). DRY by default (simulate only); --live sends (CONFIRM_MAINNET=yes).
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as fs from "fs";
import {
  assertCluster, maskSecrets, SIDE, TRADE_MODE, depositCollateral, deriveDexVault, parseMarket, parsePortfolio, oracleAmmTradeFresh,
  marketState, portfolioState, unsettledPnl, notionalAtMark, adverseMoves, fmtX, fmtPct, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, conservation, simulate, sleep } from "./_lean-lib.js";

const LIVE = process.argv.includes("--live");
if (LIVE && process.env.CONFIRM_MAINNET !== "yes") throw new Error("--live sends MAINNET transactions: set CONFIRM_MAINNET=yes");
const MANI = "lean-mainnet-v13.json";
const say = (l: string) => console.log(maskSecrets(l));
const mani = readManifest(MANI);
if (Number(mani.round) !== 16) throw new Error(`${MANI} is not the round-16 manifest`);
const conn = makeConn(`https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`);
const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const P = new PublicKey(mani.percolator), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc), AMM = new PublicKey(mani.oracleAmmMatcher);
const CROSS = new PublicKey(mani.prizes.cross.portfolio), LP = new PublicKey(mani.prizes.ammLp), CTX = new PublicKey(mani.prizes.cross.ctx);
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const mK = (s: string) => new PublicKey(mani.markets[s].market);
const TARGET_EQ = BigInt(process.env.REUP_EQUITY ?? mani.prizes.cross.collateral);   // opening collateral ($318.89)
const LIMIT_BPS = 50n;

async function view() {
  const r = await conn.getMultipleAccountsInfo([CROSS, mK("BTC"), mK("ETH")], "confirmed");
  const pb = Buffer.from(r[0]!.data), p = parsePortfolio(pb), mb = [Buffer.from(r[1]!.data), Buffer.from(r[2]!.data)], mk = mb.map((b) => parseMarket(b));
  const ps = portfolioState(CROSS, pb), ms = new Map(["BTC", "ETH"].map((s, i) => [mK(s).toBase58(), marketState(mK(s), mb[i])]));
  const pend = ps.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n).reduce((a, l) => { const m = ms.get(l.market); return m ? a + unsettledPnl(m, l) : a; }, 0n);
  const q = (s: string, side: number) => p.legs.find((x) => x.market.equals(mK(s)) && x.side === side && x.rawBasis > 0n)?.rawBasis ?? 0n;
  const btcQ = q("BTC", SIDE.LONG), ethQ = q("ETH", SIDE.SHORT);
  const equity = p.capital + p.totalLockedMm + p.legs.reduce((a, l) => a + l.posPnl, 0n) + pend;
  return { p, mk, btcQ, ethQ, equity, btcN: notionalAtMark(btcQ, mk[0].markPrice), ethN: notionalAtMark(ethQ, mk[1].markPrice) };
}
const show = (tag: string, v: Awaited<ReturnType<typeof view>>) => {
  const N = v.btcN + v.ethN, lev = v.equity > 0n ? (N * 10_000n) / v.equity : 0n;
  const d = adverseMoves({ equity: v.equity, longNotional: v.btcN, shortNotional: v.ethN }, v.mk[0].mmBps);
  say(`${tag}: LONG ${v.btcQ} BTC ($${U(v.btcN)}) + SHORT ${v.ethQ} ETH ($${U(v.ethN)}); equity $${U(v.equity)} (capital $${U(v.p.capital)}), notional $${U(N)}, leverage ${fmtX(lev)}; liquidatable after BTC -${fmtPct(d.longOnlyBps)} | ETH +${fmtPct(d.shortOnlyBps)} | both ${fmtPct(d.bothBps)}`);
};

(async () => {
  await assertCluster(conn, "mainnet");
  const v0 = await view(); show("before", v0);
  if (!v0.p.owner.equals(O)) throw new Error(`the prize portfolio's owner is ${v0.p.owner.toBase58()}, not the funder`);
  const dep = TARGET_EQ > v0.equity + 5_000_000n ? TARGET_EQ - v0.equity : 0n;   // top up only when more than $5 short
  const btcMark = v0.mk[0].markPrice, target = (v0.ethN * 1_000_000n) / btcMark, qty = target > v0.btcQ ? target - v0.btcQ : 0n;
  if (qty === 0n) { say("the BTC long already matches the ETH short: nothing to open"); return; }   // balance BTC long notional to the ETH short notional
  const limitPrice = btcMark + (btcMark * LIMIT_BPS) / 10_000n;
  say(`plan: deposit $${U(dep)} (equity $${U(v0.equity)} -> $${U(TARGET_EQ)}), then open LONG ${qty} BTC (~$${U(notionalAtMark(qty, btcMark))} at mark $${U(btcMark)}, limit $${U(limitPrice)}) against the OracleAmm`);
  const depIxs: TransactionInstruction[] = dep > 0n ? [depositCollateral(P, VA, { portfolio: CROSS, depositor: O, sourceToken: fTok, amount: dep })] : [];
  const tradeIxs = async () => oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: CROSS, taker: O, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: mK("BTC"), mode: TRADE_MODE.NETTED, takerIsLong: true, maxQty: qty, limitPrice } });
  const sim = await simulate(conn, O, [...depIxs, ...(await tradeIxs())]);
  say(`SIM deposit+open: ${sim.ok ? "ok" : sim.name}${sim.ok ? "" : " " + (sim.logs ?? []).slice(-4).join(" | ")}`);
  if (!sim.ok) throw new Error("simulation failed: nothing sent");
  if (!LIVE) { say("DRY: nothing sent (pass --live with CONFIRM_MAINNET=yes)"); return; }
  const c0 = await conservation(conn, P, DEX); say(`conservation before: ${c0.line}`);
  if (depIxs.length) { const s = await sendTx(conn, funder, depIxs); say(`tx deposit: ${s}`); await sleep(600); }
  // the OracleAmm caps one fill (fill cap ~10.8K units): repeat until the BTC long matches the ETH short
  const sigs: string[] = [];
  for (let i = 0; i < 12; i++) {
    const v = await view(); const left = target > v.btcQ ? target - v.btcQ : 0n;
    if (left < 100n) break;
    const mark = v.mk[0].markPrice, lim = mark + (mark * LIMIT_BPS) / 10_000n;
    const ixs = await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: CROSS, taker: O, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: mK("BTC"), mode: TRADE_MODE.NETTED, takerIsLong: true, maxQty: left, limitPrice: lim } });
    const sm = await simulate(conn, O, ixs); if (!sm.ok) { say(`fill ${i + 1}: SIM ${sm.name}: stopping`); break; }
    const s2 = await sendTx(conn, funder, ixs, [], 900_000); sigs.push(s2); say(`tx open BTC long (fill ${i + 1}, up to ${left}): ${s2}`); await sleep(1200);
  }
  const s2 = sigs.join(",");
  const v1 = await view(); show("after", v1);
  const c1 = await conservation(conn, P, DEX); say(`conservation after: ${c1.ok ? "OK" : "FAIL"} ${c1.line}`);
  const m = readManifest(MANI);
  m.prizes.cross.reopened = [...(m.prizes.cross.reopened ?? []), JSON.parse(JSON.stringify({ at: new Date().toISOString(), reason: "BTC long liquidated (mode 1) 2026-12-18T15:28Z; re-upped and re-opened", deposit: dep, btcQty: v1.btcQ, equity: v1.equity, sigs: { open: s2 } }, (_, x) => typeof x === "bigint" ? x.toString() : x))];
  writeManifest(MANI, m);
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 2000)); process.exit(1); });
