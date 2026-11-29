/** DEVNET ONLY probes for the AMM vault migration to OracleAmmMatcher b8208ca. One phase per invocation:
 *    snapshot   (before the program upgrade) record the LP's capital/value/inventory + a 3faf5b3 reference quote per market
 *    old-ctx    (after the IN-PLACE upgrade, before the migration) what happens to the old 1,584 B ctx: a real taker
 *               trade and a direct quote must be REJECTED, the LP's funds/inventory are bit-for-bit unchanged and the
 *               owner can still withdraw from it (simulated)
 *    spoof      (after the migration) a stranger SENDS direct OracleAmmQuote calls: the toxic-flow EWMA does not move
 *               by the claimed size/side; a real fill then moves it by exactly the LP's inventory change; fee-on-top amounts
 *    live       (feed-only keepers RUNNING) for ROUNDS rounds: both feeds stay younger than maxFeedAge and a taker
 *               round trip on each market fills
 *    stopped    (keepers STOPPED, after > maxFeedAge slots) both feeds are stale and a taker trade is rejected
 *               (300 feedStale): the AMM fails closed; nothing about the LP changed
 *  Env via scripts/lean-r4-eth-devnet-run.sh; OUT_DIR (probe taker keypair + snapshot file); ROUNDS (default 6). */
import { Keypair, PublicKey, Transaction, SystemProgram } from "@solana/web3.js";
import { getAssociatedTokenAddress } from "@solana/spl-token";
import * as fs from "fs";
import {
  GENESIS, PORTFOLIO_SIZE, TRADE_MODE, POS_SCALE, BPS_DEN, initPortfolio, depositCollateral, withdrawCollateral, withLegRefresh, oracleAmmQuoteIx, oracleAmmTradeFresh,
  tradeWithMatcher, parseOracleAmmCtx, oracleAmmSlotFor, parseMarket, parsePortfolio, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, mask, loadKp, makeConn, sendTx, newAccountIx, acct, waitFor, readManifest, Checks, customCode, errName, conservation, deriveDexVault, legOf, pflValue, sleep, detectOracleAmmRev } from "./_r4-eth-lib.js";

const phase = process.argv[2];
const OUT = process.env.OUT_DIR!;
const conn = makeConn(process.env.SOLANA_RPC_URL!);
const m = readManifest(process.env.LEAN_MANIFEST!);
const funder = loadKp(`${HOME}/.config/solana/id.json`);
const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex), MINT = new PublicKey(m.usdc);
const CTX = new PublicKey(m.ammVault.ctx), AMM = new PublicKey(m.ammVault.matcherProgram), LP = new PublicKey(m.ammVault.lpPortfolio);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
type Sym = "BTC" | "ETH";
const SYMS: Sym[] = ["BTC", "ETH"];
const MKT = (s: Sym) => new PublicKey(m.markets[s].market), FEED = (s: Sym) => new PublicKey(m.markets[s].ammFeed.account), ID = (s: Sym) => BigInt(m.markets[s].marketId);
const QTY = { BTC: 100n, ETH: 3_000n } as const;
const ck = new Checks();
const send = (ixs: any[], s: Keypair[] = []) => sendTx(conn, funder, ixs, s);
const SNAP = `${OUT}/amm-b8208ca-snapshot.json`;
const lpState = async () => { const b = (await acct(conn, LP))!; const p = parsePortfolio(b); return { hash: Buffer.from(b).toString("base64"), capital: p.capital, value: pflValue(p), inv: SYMS.map((s) => legOf(p, ID(s)).toString()), ctx: p.matcherCtx.toBase58() }; };

async function taker() {
  const path = `${OUT}/probe-taker-keypair.json`, pp = `${OUT}/probe-taker-portfolio.txt`;
  if (!fs.existsSync(path)) fs.writeFileSync(path, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  const kp = loadKp(path), O = funder.publicKey, fTok = await getAssociatedTokenAddress(MINT, O);
  if (!fs.existsSync(pp)) {
    const a = await newAccountIx(conn, O, PORTFOLIO_SIZE, P);
    fs.writeFileSync(pp, a.kp.publicKey.toBase58());
    await send([a.ix, initPortfolio(P, { dex: DEX, portfolio: a.kp.publicKey, owner: kp.publicKey }), depositCollateral(P, V, { portfolio: a.kp.publicKey, depositor: O, sourceToken: fTok, amount: 20n * POS_SCALE })], [a.kp, kp]);
    await waitFor(conn, a.kp.publicKey, (b) => parsePortfolio(b).capital > 0n, "probe taker");
  }
  return { kp, TP: new PublicKey(fs.readFileSync(pp, "utf8").trim()) };
}
const tradeIxs = (t: { kp: Keypair; TP: PublicKey }, s: Sym, buy: boolean, qty: bigint, ctx = CTX, prog = AMM) =>
  oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: t.TP, taker: t.kp.publicKey, lpPortfolio: LP, matcherProgram: prog, matcherCtx: ctx, leg: { market: MKT(s), mode: TRADE_MODE.NETTED, takerIsLong: buy, maxQty: qty } });
const feedAge = async (s: Sym) => { const r = await conn.getAccountInfoAndContext(FEED(s), "confirmed"); return BigInt(r.context.slot) - Buffer.from(r.value!.data).readBigUInt64LE(24); };
const simQuote = async (s: Sym, buy: boolean, qty: bigint) => {
  const mk = parseMarket((await acct(conn, MKT(s)))!);
  const ixn = oracleAmmQuoteIx(AMM, { ctx: CTX, feed: FEED(s), lpPortfolio: LP, seq: 3n, offer: { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: mk.marketId, maxQty: qty, markPrice: mk.markPrice, maxMoveBps: mk.maxMoveBps } });
  const sim = await conn.simulateTransaction(new Transaction({ feePayer: funder.publicKey, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ixn), undefined, [CTX]);
  if (sim.value.err) return { err: JSON.stringify(sim.value.err), code: customCode(JSON.stringify(sim.value.err)) };
  const c = parseOracleAmmCtx(Buffer.from(sim.value.accounts![0]!.data[0], "base64"));
  return { exec: c.lastQuote.execPrice, fill: c.lastQuote.fillQty, mark: mk.markPrice };
};

async function main() {
  if ((await conn.getGenesisHash()) !== GENESIS.devnet) throw new Error("refusing: not devnet");
  await detectOracleAmmRev(conn, AMM);   // the predictor follows the deployed matcher revision
  const c0 = await conservation(conn, P, DEX);
  ck.ok(c0.ok, `conservation (${c0.line})`);

  if (phase === "snapshot") {
    const st = await lpState();
    const quotes: any = {};
    for (const s of SYMS) for (const buy of [true, false]) { const q = await simQuote(s, buy, QTY[s]); quotes[`${s}:${buy ? "buy" : "sell"}`] = "exec" in q ? { exec: q.exec!.toString(), mark: q.mark!.toString() } : q; }
    fs.writeFileSync(SNAP, JSON.stringify({ lp: { ...st, capital: st.capital.toString(), value: st.value.toString() }, quotes, ctxSize: (await acct(conn, CTX))!.length }, null, 2));
    ck.ok(st.ctx === CTX.toBase58(), `snapshot: LP capital $${U(st.capital)} value $${U(st.value)} inventory [BTC ${st.inv[0]}, ETH ${st.inv[1]}] bound to the ${(await acct(conn, CTX))!.length} B ctx; reference quotes ${JSON.stringify(quotes).slice(0, 200)}`);
  } else if (phase === "old-ctx") {
    const snap = JSON.parse(fs.readFileSync(SNAP, "utf8"));
    const t = await taker();
    const st = await lpState();
    ck.ok(st.hash === snap.lp.hash, `after the in-place program upgrade the LP portfolio account is BYTE-IDENTICAL to before (capital $${U(st.capital)}, inventory [${st.inv.join(", ")}], still bound to the old ctx)`);
    for (const s of SYMS) {
      let rej = "no error";
      try { await send(await tradeIxs(t, s, true, QTY[s]), [t.kp]); } catch (e) { rej = mask(String((e as Error).message)).replace(/\s+/g, " "); }
      ck.ok(/invalid account data|InvalidAccountData/i.test(rej), `${s}: a taker trade against the OLD 1,584 B ctx is REJECTED by the upgraded program (${(/Error processing[^.|]*\.?[^.|]*/.exec(rej)?.[0] ?? rej).slice(0, 110)})`);
      const q = await simQuote(s, true, QTY[s]);
      ck.ok("err" in q && /InvalidAccountData/.test(q.err!), `${s}: a direct OracleAmmQuote on the old ctx is rejected too (${"err" in q ? q.err : "quoted!"})`);
    }
    const st2 = await lpState();
    ck.ok(st2.hash === st.hash, "the rejected trades changed nothing in the LP portfolio (funds + inventory untouched)");
    const O = funder.publicKey, fTok = await getAssociatedTokenAddress(MINT, O);
    const { instructions } = await withLegRefresh(conn, [withdrawCollateral(P, V, { portfolio: LP, owner: O, destToken: fTok, amount: 1_000_000n })], { percolator: P, matcher: AMM });
    const sim = await conn.simulateTransaction(new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(...instructions));
    ck.ok(!sim.value.err, `the LP owner can still WITHDRAW from the LP portfolio while the vault is dark (simulated $1 withdrawal: ${sim.value.err ? JSON.stringify(sim.value.err) : "OK"}) — funds are never stranded`);
  } else if (phase === "spoof") {
    const t = await taker();
    for (const s of SYMS) {
      const mk = parseMarket((await acct(conn, MKT(s)))!);
      const slot0 = oracleAmmSlotFor(parseOracleAmmCtx((await acct(conn, CTX))!), mk.marketId)!;
      const pokeIx = (buy: boolean, n: number) => [oracleAmmQuoteIx(AMM, { ctx: CTX, feed: FEED(s), lpPortfolio: LP, seq: 0n, offer: { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: mk.marketId, maxQty: slot0.maxFillQty, markPrice: mk.markPrice, maxMoveBps: mk.maxMoveBps } }),
        SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: funder.publicKey, lamports: 1 + n })];
      // The state is written at quote time, BEFORE that quote's own fill settles, so the last REAL fill may still be pending in
      // it: one settling call first (it applies exactly that authenticated inventory change, whatever it claims).
      await send(pokeIx(true, 0));
      await sleep(1500);
      const before = oracleAmmSlotFor(parseOracleAmmCtx((await acct(conn, CTX))!), mk.marketId)!;
      const lpNow = parsePortfolio((await acct(conn, LP))!);
      const realInv = legOf(lpNow, mk.marketId);
      ck.ok(before.lastAmmInv === (realInv < 0n ? -realInv : realInv), `${s}: the ctx's authenticated inventory (${before.lastAmmSide === 2 ? "short" : before.lastAmmSide === 1 ? "long" : "flat"} ${before.lastAmmInv}) == the LP's real inventory (${realInv})`);
      // now a stranger SENDS direct quotes claiming max-size SELLS (on 3faf5b3 each one pushed the flow EWMA down by fill/maxInv)
      for (let i = 0; i < 3; i++) await send(pokeIx(false, 10 + i));
      await sleep(1500);
      const after = oracleAmmSlotFor(parseOracleAmmCtx((await acct(conn, CTX))!), mk.marketId)!;
      const towardNeutral = before.flowEwmaBiased >= 1_000_000n ? after.flowEwmaBiased <= before.flowEwmaBiased && after.flowEwmaBiased >= 1_000_000n : after.flowEwmaBiased >= before.flowEwmaBiased && after.flowEwmaBiased <= 1_000_000n;
      ck.ok(towardNeutral && after.lastAmmInv === before.lastAmmInv && after.lastQuoteSlot > before.lastQuoteSlot, `${s}: 3 direct OracleAmmQuote calls claiming max-size sells: flow EWMA ${before.flowEwmaBiased} -> ${after.flowEwmaBiased} = pure decay toward 1000000 (on 3faf5b3 each call moved it by -${(before.maxFillQty * 1_000_000n) / before.maxInvQty}); authenticated inventory unchanged`);
      // a REAL fill moves it by exactly |Δ LP inventory| / maxInv at the next quote
      const inv0 = legOf(parsePortfolio((await acct(conn, LP))!), mk.marketId);
      const firstBuy = inv0 <= 0n;
      await send(await tradeIxs(t, s, firstBuy, QTY[s]), [t.kp]);
      await waitFor(conn, LP, (b) => legOf(parsePortfolio(b), mk.marketId) !== inv0, "fill");
      const q = await simQuote(s, firstBuy, 1n);
      await send(await tradeIxs(t, s, !firstBuy, QTY[s]), [t.kp]);      // unwind (this quote WRITES the state incl. the first fill's flow)
      await waitFor(conn, LP, (b) => legOf(parsePortfolio(b), mk.marketId) === inv0, "unwind");
      const fin = oracleAmmSlotFor(parseOracleAmmCtx((await acct(conn, CTX))!), mk.marketId)!;
      const step = (QTY[s] * 1_000_000n) / fin.maxInvQty;
      ck.ok("exec" in q && (firstBuy ? fin.flowEwmaBiased > after.flowEwmaBiased : fin.flowEwmaBiased < after.flowEwmaBiased), `${s}: a REAL ${firstBuy ? "buy" : "sell"} of ${QTY[s]} moved the flow EWMA ${after.flowEwmaBiased} -> ${fin.flowEwmaBiased} (authenticated step ${step} per fill, direction = the taker flow)`);
    }
    // fee-on-top amounts vs the 3faf5b3 reference quotes taken before the upgrade
    const snap = JSON.parse(fs.readFileSync(SNAP, "utf8"));
    for (const s of SYMS) {
      const mk = parseMarket((await acct(conn, MKT(s)))!), slot = oracleAmmSlotFor(parseOracleAmmCtx((await acct(conn, CTX))!), mk.marketId)!;
      ck.ok(slot.tradeFeeBps === mk.tradeFeeBps, `${s}: ctx fee-on-top ${slot.tradeFeeBps} bps == Market.tradeFeeBps ${mk.tradeFeeBps} bps (= $${U((QTY[s] * mk.markPrice / POS_SCALE) * mk.tradeFeeBps / BPS_DEN)} on a $${U(QTY[s] * mk.markPrice / POS_SCALE)} fill, exactly what the LP pays core for opening); 3faf5b3 reference quote before the upgrade: ${JSON.stringify(snap.quotes[`${s}:buy`]).slice(0, 80)}`);
    }
  } else if (phase === "live") {
    const t = await taker();
    const rounds = Number(process.env.ROUNDS ?? 6);
    let fills = 0, maxAge = 0n;
    const maxFeedAge = BigInt(m.ammVault.markets[0].maxFeedAge);
    for (let r = 0; r < rounds; r++) {
      for (const s of SYMS) {
        const age = await feedAge(s); if (age > maxAge) maxAge = age;
        const inv0 = legOf(parsePortfolio((await acct(conn, LP))!), ID(s)), firstBuy = inv0 <= 0n;
        await send(await tradeIxs(t, s, firstBuy, QTY[s]), [t.kp]);
        await waitFor(conn, LP, (b) => legOf(parsePortfolio(b), ID(s)) !== inv0, "fill");
        await send(await tradeIxs(t, s, !firstBuy, QTY[s]), [t.kp]);
        await waitFor(conn, LP, (b) => legOf(parsePortfolio(b), ID(s)) === inv0, "unwind");
        fills += 2;
      }
      console.log(`    round ${r + 1}/${rounds}: fills ok, feed ages BTC ${await feedAge("BTC")} ETH ${await feedAge("ETH")} / ${maxFeedAge} slots`);
      await sleep(9000);
    }
    ck.ok(fills === rounds * 4 && maxAge <= maxFeedAge, `feed-only keepers running: ${fills} taker fills over ${rounds} rounds all succeeded; the feeds were never older than ${maxAge} slots (maxFeedAge ${maxFeedAge})`);
  } else if (phase === "stopped") {
    const t = await taker();
    const maxFeedAge = BigInt(m.ammVault.markets[0].maxFeedAge);
    for (let i = 0; i < 60 && ((await feedAge("BTC")) <= maxFeedAge || (await feedAge("ETH")) <= maxFeedAge); i++) await sleep(5000);
    const st = await lpState();
    for (const s of SYMS) {
      const age = await feedAge(s);
      let rej = "no error";
      try { await send(await tradeIxs(t, s, true, QTY[s]), [t.kp]); } catch (e) { rej = errName(e); }
      ck.ok(age > maxFeedAge && /^300 /.test(rej), `${s}: keeper stopped, feed age ${age} > maxFeedAge ${maxFeedAge}: a taker trade is REJECTED (${rej}) — the AMM fails closed`);
      const q = await simQuote(s, false, QTY[s]);
      ck.ok("err" in q && q.code === 300, `${s}: sells are rejected as well (${"err" in q ? q.code : "quoted!"})`);
    }
    ck.ok((await lpState()).hash === st.hash, "the LP portfolio is unchanged while the AMM is closed");
  } else throw new Error("phase: snapshot | old-ctx | spoof | live | stopped");

  console.log(`PROBE ${phase}: ${ck.pass} ok, ${ck.fails.length} failed`);
  if (ck.fails.length) process.exit(1);
}
main().then(() => process.exit(0)).catch((e) => { console.error("ERR", errName(e), mask(String((e as Error)?.message ?? e)).replace(/\s+/g, " ").slice(0, 600)); process.exit(1); });
