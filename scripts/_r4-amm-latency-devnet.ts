/** DEVNET ONLY: latency-arbitrage test of the OracleAmm vault (real transactions, real LP P&L).
 *
 *  Scenario (one per lag L, sign alternating so the mark does not drift): mark == feed == M, pads decayed. The TRUE price
 *  jumps to S = M * (1 + L bps). An informed taker who sees S before the keeper trades max size against the still-stale
 *  quote. `LAG_MS` later (keeper: REST poll + trigger + landing) the keeper catches up — UpdateOracle(S) + feed write(S)
 *  in one transaction, like the live keeper. The taker then unwinds against the vault at the new price.
 *  Measured on-chain (LP legs refreshed each time; the LP is flat on this market before and after):
 *     m2s  = LP value change right after the catch-up  = LP P&L if the taker exits ELSEWHERE at the true price
 *     rt   = LP value change after the taker's unwind  = LP P&L if the taker closes back against the vault
 *  plus the quote decomposition (base, skew, impact, quad, vol, toxic, basis, fee) of every fill from the client replica.
 *  Variants: `wave2` = a second jump of the same size right after the first catch-up (the Hawkes vol pad and the
 *  toxic-flow pad from wave 1 are live); `greedy` = 3 max-size fills inside one lag window.
 *  Env via scripts/lean-r4-eth-devnet-run.sh; LAGS (default "3,5,10,20,50"), LAG_MS (3000), SYMBOL (ETH), OUT_DIR. */
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddress } from "@solana/spl-token";
import * as fs from "fs";
import {
  GENESIS, PORTFOLIO_SIZE, TRADE_MODE, BPS_DEN, POS_SCALE, initPortfolio, depositCollateral, customFeedWrite, updateOracle, refreshLeg, realizeFlatLegs, oracleAmmTradeFresh,
  parseOracleAmmCtx, parsePortfolio, parseMarket, oracleAmmQuote, oracleAmmSlotFor, oracleAmmMinHalfSpreadBps, readOracleFeed, openLegs, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, mask, loadKp, makeConn, sendTx, newAccountIx, acct, waitFor, readManifest, Checks, conservation, deriveDexVault, legOf, pflValue, sleep, detectOracleAmmRev } from "./_r4-eth-lib.js";

const OUT = process.env.OUT_DIR!;
const conn = makeConn(process.env.SOLANA_RPC_URL!);
const m = readManifest(process.env.LEAN_MANIFEST!);
const funder = loadKp(`${HOME}/.config/solana/id.json`), oracle = loadKp(process.env.ORACLE_KEYPAIR!);
const SYM = process.env.SYMBOL ?? "ETH", LAG_MS = Number(process.env.LAG_MS ?? 3000);
const LAGS = (process.env.LAGS ?? "3,5,10,20,50").split(",").map((x) => BigInt(x.trim()));
const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex), MINT = new PublicKey(m.usdc);
const CTX = new PublicKey(m.ammVault.ctx), AMM = new PublicKey(m.ammVault.matcherProgram), LP = new PublicKey(m.ammVault.lpPortfolio), FEEDP = new PublicKey(m.feedProgram);
const MKT = new PublicKey(m.markets[SYM].market), FEED = new PublicKey(m.markets[SYM].ammFeed.account), ID = BigInt(m.markets[SYM].marketId);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const ck = new Checks();
const send = (ixs: any[], s: Keypair[] = []) => sendTx(conn, funder, ixs, s);
const sgn = (x: bigint) => `${x >= 0n ? "+" : "-"}$${U(x >= 0n ? x : -x)}`;

async function landedSlot(sig: string) { for (let i = 0; i < 40; i++) { const st = (await conn.getSignatureStatuses([sig])).value[0]; if (st?.slot) return BigInt(st.slot); await sleep(300); } return 0n; }
async function read(minSlot = 0n) {
  for (let i = 0; ; i++) {
    const r = await conn.getMultipleAccountsInfoAndContext([CTX, LP, MKT, FEED], "confirmed");
    if (BigInt(r.context.slot) >= minSlot || i > 40) {
      const ctx = parseOracleAmmCtx(Buffer.from(r.value[0]!.data)), lp = parsePortfolio(Buffer.from(r.value[1]!.data)), mk = parseMarket(Buffer.from(r.value[2]!.data));
      const slot = oracleAmmSlotFor(ctx, mk.marketId)!;
      const fb = Buffer.from(r.value[3]!.data);
      let feed; try { feed = readOracleFeed(slot.feedType, fb, slot.maxFeedAge, { slot: BigInt(r.context.slot) }); } catch { feed = readOracleFeed(slot.feedType, fb, 1n << 40n, { slot: BigInt(r.context.slot) }); }
      return { ctx, lp, mk, slot, feed, at: BigInt(r.context.slot), feedAge: BigInt(r.context.slot) - fb.readBigUInt64LE(24) };
    }
    await sleep(400);
  }
}
async function setFeed(px: bigint) {
  const sig = await send([customFeedWrite(FEEDP, { feed: FEED, authority: oracle.publicKey, price: px, publishSlot: BigInt(await conn.getSlot("confirmed")) })], [oracle]);
  await read(await landedSlot(sig));
}
/** refresh the LP's open legs + realize flat-leg PnL, then return its value */
async function lpValue(): Promise<bigint> {
  const p = parsePortfolio((await acct(conn, LP))!);
  const ixs = [...openLegs(p).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: LP })), ...(await realizeFlatLegs(conn, LP, { percolator: P }))];
  let at = 0n;
  if (ixs.length) at = await landedSlot(await send(ixs));
  for (let i = 0; i < 30; i++) { const r = await conn.getAccountInfoAndContext(LP, "confirmed"); if (BigInt(r.context.slot) >= at) { const q = parsePortfolio(Buffer.from(r.value!.data)); if ((await realizeFlatLegs(conn, LP, { percolator: P })).length === 0) return pflValue(q); await send(await realizeFlatLegs(conn, LP, { percolator: P })); } await sleep(400); }
  return pflValue(parsePortfolio((await acct(conn, LP))!));
}
async function taker() {
  const path = `${OUT}/arb-taker-keypair.json`, pp = `${OUT}/arb-taker-portfolio.txt`;
  if (!fs.existsSync(path)) fs.writeFileSync(path, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  const kp = loadKp(path), O = funder.publicKey, fTok = await getAssociatedTokenAddress(MINT, O);
  if (!fs.existsSync(pp)) {
    const a = await newAccountIx(conn, O, PORTFOLIO_SIZE, P);
    fs.writeFileSync(pp, a.kp.publicKey.toBase58());
    await send([a.ix, initPortfolio(P, { dex: DEX, portfolio: a.kp.publicKey, owner: kp.publicKey }), depositCollateral(P, V, { portfolio: a.kp.publicKey, depositor: O, sourceToken: fTok, amount: 40n * POS_SCALE })], [a.kp, kp]);
    await waitFor(conn, a.kp.publicKey, (b) => parsePortfolio(b).capital > 0n, "arb taker");
  }
  return { kp, TP: new PublicKey(fs.readFileSync(pp, "utf8").trim()) };
}
interface Fill { exec: bigint; qty: bigint; edge: bigint; parts: string; ref: bigint; reducing: boolean }
async function fill(t: { kp: Keypair; TP: PublicKey }, buy: boolean, qty: bigint): Promise<Fill> {
  const pre = await read();
  const before = legOf(pre.lp, ID);
  const ixs = await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: t.TP, taker: t.kp.publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MKT, mode: TRADE_MODE.NETTED, takerIsLong: buy, maxQty: qty } });
  const at = await landedSlot(await send(ixs, [t.kp]));
  await waitFor(conn, LP, (b) => legOf(parsePortfolio(b), ID) !== before, "fill");
  const post = await read(at);
  const pred = oracleAmmQuote(pre.ctx, pre.lp, { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: ID, maxQty: qty, markPrice: pre.mk.markPrice, maxMoveBps: pre.mk.maxMoveBps, feed: pre.feed, slot: at });
  ck.ok(post.ctx.lastQuote.execPrice === pred.execPrice && post.ctx.lastQuote.fillQty === pred.fillQty, `fill ${buy ? "BUY" : "SELL"} ${pred.fillQty}: on-chain $${U(post.ctx.lastQuote.execPrice)} == predictor`);
  return { exec: post.ctx.lastQuote.execPrice, qty: post.ctx.lastQuote.fillQty, edge: pred.edgeBps, ref: pred.refPrice, reducing: pred.isReducing,
    parts: Object.entries(pred.parts).filter(([, v]) => v > 0n).map(([n, v]) => `${n} ${v}`).join("+") || (pred.isReducing ? `reduce ${(Number(pred.isBuy ? pred.execPrice - pred.refPrice : pred.refPrice - pred.execPrice) / Number(pred.refPrice) * 1e4).toFixed(1)}` : "0") };
}
/** wait until the adaptive pads of this market have fully decayed (ewmaDecaySlots after the last state write), feed kept fresh at the mark */
async function settle() {
  for (let i = 0; i < 80; i++) {
    const s = await read();
    if (s.feed.price !== s.mk.markPrice || s.feedAge > s.slot.maxFeedAge / 3n) await setFeed(s.mk.markPrice);
    const x = await read();
    if (x.at - x.slot.lastQuoteSlot >= x.ctx.ewmaDecaySlots || (x.slot.volEwmaBps === 0n && x.slot.flowEwmaBiased === 1_000_000n)) return;
    await sleep(5000);
  }
}
const rows: string[] = [];
async function scenario(t: { kp: Keypair; TP: PublicKey }, name: string, lagBps: bigint, up: boolean, o: { settle: boolean; fills: number }) {
  if (o.settle) await settle();
  else { const s = await read(); if (s.feedAge > s.slot.maxFeedAge / 3n) await setFeed(s.feed.price); }
  const s0 = await read();
  const M = s0.mk.markPrice, S = up ? M + (M * lagBps) / BPS_DEN : M - (M * lagBps) / BPS_DEN;
  const q = s0.slot.maxFillQty;
  const v0 = await lpValue();
  const inv0 = legOf(parsePortfolio((await acct(conn, LP))!), ID);
  // informed fills at the STALE quote (taker buys when the true price is above, sells when below)
  const opens: Fill[] = [];
  for (let i = 0; i < o.fills; i++) opens.push(await fill(t, up, q));
  await sleep(LAG_MS);
  // keeper catches up: mark + feed to the true price in ONE transaction
  const at = await landedSlot(await send([updateOracle(P, { market: MKT, oracleAuth: oracle.publicKey, price: S }), customFeedWrite(FEEDP, { feed: FEED, authority: oracle.publicKey, price: S, publishSlot: BigInt(await conn.getSlot("confirmed")) })], [oracle]));
  const s1 = await read(at);
  if (s1.mk.markPrice !== S) throw new Error("catch-up did not land at S");
  const v1 = await lpValue();
  // the taker unwinds against the vault at the new price (inventory-reducing fills)
  const closes: Fill[] = [];
  let left = opens.reduce((a, f) => a + f.qty, 0n);
  while (left > 0n) { const f = await fill(t, !up, left < q ? left : q); closes.push(f); left -= f.qty; }
  const v2 = await lpValue();
  const inv2 = legOf(parsePortfolio((await acct(conn, LP))!), ID);
  const qty = opens.reduce((a, f) => a + f.qty, 0n), notional = (qty * M) / POS_SCALE;
  const bps = (x: bigint) => (Number(x) / Number(notional) * 1e4).toFixed(1);
  const m2s = v1 - v0, rt = v2 - v0;
  ck.ok(inv2 === inv0, `${name}: LP inventory back at ${inv0}`);
  const row = `${name.padEnd(22)} lag ${String(lagBps).padStart(2)} bps ${up ? "up  " : "down"} | open ${opens.map((f) => `${f.edge}bps[${f.parts}]`).join(", ")} | close ${closes.map((f) => f.parts).join(", ")} | notional $${U(notional)} | LP m2s ${sgn(m2s)} (${bps(m2s)} bps) | LP round-trip ${sgn(rt)} (${bps(rt)} bps)`;
  rows.push(row); console.log(`  ROW ${row}`);
  return { m2s, rt, notional };
}

(async () => {
  if ((await conn.getGenesisHash()) !== GENESIS.devnet) throw new Error("refusing: not devnet");
  const det = await detectOracleAmmRev(conn, AMM);
  const c0 = parseOracleAmmCtx((await acct(conn, CTX))!);
  const net = oracleAmmMinHalfSpreadBps(c0, { net: true });
  console.log(`latency test on ${SYM}: matcher ${det.rev}, params base ${c0.baseSpreadBps} reduce ${c0.reduceSpreadBps} maxSkew ${c0.maxSkewBps} crossBeta ${c0.crossBetaBps} toxicFlowMax ${c0.toxicFlowMaxBps} volMult ${c0.volMultBps} ewmaDecay ${c0.ewmaDecaySlots} => LP net floor ${net} bps; keeper lag ${LAG_MS} ms; lags ${LAGS.join(",")} bps`);
  const t = await taker();
  // the LP must be FLAT on this market so that its value change is the scenario's P&L only
  { const inv = legOf(parsePortfolio((await acct(conn, LP))!), ID); if (inv !== 0n) throw new Error(`LP holds ${inv} on ${SYM}: flatten it first (the test needs a flat LP on this market)`); }
  let up = true, tot1 = 0n, totRt = 0n;
  for (const L of LAGS) { const r = await scenario(t, "single max fill", L, up, { settle: true, fills: 1 }); tot1 += r.m2s; totRt += r.rt; up = !up; }
  // second wave: a jump of the same size right after the first one was caught up (pads from wave 1 still live)
  for (const L of LAGS.filter((x) => x === 10n || x === 20n)) {
    await scenario(t, "wave 1", L, true, { settle: true, fills: 1 });
    await scenario(t, "wave 2 (pads live)", L, true, { settle: false, fills: 1 });
    await scenario(t, "wave 1 (back)", L, false, { settle: true, fills: 1 });
    await scenario(t, "wave 2 (back)", L, false, { settle: false, fills: 1 });
  }
  // greedy: three max fills inside one lag window at the largest lag
  const big = LAGS[LAGS.length - 1];
  await scenario(t, "greedy 3 fills", big, true, { settle: true, fills: 3 });
  await scenario(t, "greedy 3 fills (back)", big, false, { settle: true, fills: 3 });
  const c = await conservation(conn, P, DEX);
  ck.ok(c.ok, `conservation (${c.line})`);
  console.log(`\nSUMMARY net floor ${net} bps (${det.rev}), keeper lag ${LAG_MS} ms:`);
  for (const r of rows) console.log(`  ${r}`);
  console.log(`  single-fill scenarios, one of each lag: LP total mark-to-spot ${sgn(tot1)}, total after the taker's unwind ${sgn(totRt)}`);
  console.log(`\nLATENCY ${net}bps: ${ck.pass} ok, ${ck.fails.length} failed`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error("ERR", mask(String((e as Error)?.stack ?? e)).slice(0, 1200)); process.exit(1); });
