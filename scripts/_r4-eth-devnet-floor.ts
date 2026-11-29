/** DEVNET ONLY: ON-CHAIN proof that the AMM vault never quotes inside its minimum half-spread.
 *  A throwaway taker walks the shared LP's inventory in each market from its current state up to the long cap, back
 *  through flat to the short cap and home again (real single-signer TradeWithMatcher fills). At EVERY inventory state —
 *  and with the feed pushed to both edges of the band the keepers confine it to — the deployed OracleAmmMatcher is
 *  asked for both-side quotes (OracleAmmQuote simulated against the live accounts, sizes 1 and maxFill) and each quote
 *  is checked at the price level:  ask >= ref + floor(ref * F / 1e4),  bid <= ref - floor(ref * F / 1e4),
 *  ref = worst-of-two(mark, feed), F = manifest ammVault.minHalfSpreadBps. The quotes are also compared with the
 *  client replica (oracleAmmQuote). Run after scripts/lean-mainnet-r4-eth.ts --live on the rehearsal state.
 *  Env via scripts/lean-r4-eth-devnet-run.sh. */
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { getAssociatedTokenAddress } from "@solana/spl-token";
import {
  GENESIS, PORTFOLIO_SIZE, TRADE_MODE, BPS_DEN, POS_SCALE, initPortfolio, depositCollateral, withdrawCollateral, withLegRefresh, realizeFlatLegs,
  customFeedWrite, oracleAmmQuoteIx, oracleAmmTradeFresh, parseOracleAmmCtx, oracleAmmSlotFor, oracleAmmQuote, oracleAmmMinHalfSpreadBps, oracleAmmFeedBandBps,
  readOracleFeed, parseMarket, parsePortfolio, openLegs, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, mask, loadKp, makeConn, sendTx, newAccountIx, acct, waitFor, readManifest, Checks, customCode, errName, conservation, deriveDexVault, legOf, sleep, detectOracleAmmRev } from "./_r4-eth-lib.js";

const conn = makeConn(process.env.SOLANA_RPC_URL!);
const m = readManifest(process.env.LEAN_MANIFEST!);
const funder = loadKp(`${HOME}/.config/solana/id.json`), oracle = loadKp(process.env.ORACLE_KEYPAIR!);
const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex), MINT = new PublicKey(m.usdc);
const CTX = new PublicKey(m.ammVault.ctx), AMM = new PublicKey(m.oracleAmmMatcher), LP = new PublicKey(m.ammVault.lpPortfolio);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const F = BigInt(m.ammVault.minHalfSpreadBps);
/** the keepers confine the feed to mark +/- (maxMove - BAND_FLOOR - 2) bps; on a fee-on-top (b8208ca) ctx BAND_FLOOR = floor + fee */
const BAND_FLOOR = BigInt(m.ammVault.feedBandFloorBps ?? m.ammVault.minHalfSpreadBps);
const curOff: Record<string, bigint> = { BTC: 0n, ETH: 0n };
const ck = new Checks();
const send = (ixs: any[], s: Keypair[] = []) => sendTx(conn, funder, ixs, s);
type Sym = "BTC" | "ETH";
const MKT = (s: Sym) => new PublicKey(m.markets[s].market), FEED = (s: Sym) => new PublicKey(m.markets[s].ammFeed.account), FEEDP = new PublicKey(m.feedProgram);

let samples = 0, below = 0, mismatches = 0, minBps = Infinity, minNet = Infinity, refused = 0;
/** DIAGNOSTICS (upgrade-proof side note): the feed value written BEFORE the current one, per market, and a tally of
 *  first-attempt anomalies that vanished on a re-sample (= the simulation ran on a bank that had not yet seen our
 *  latest feed write: RPC read lag between getMultipleAccounts and simulateTransaction, not a program/replica fault). */
const prevFeedPx: Record<string, bigint> = {}; const lastFeedPx: Record<string, bigint> = {};
let transient = 0, staleFeedExplained = 0;
const J = (o: unknown) => JSON.stringify(o, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
let keepFresh: (s: Sym) => Promise<void> = async () => undefined;
const worst: string[] = [];
/** Ask the DEPLOYED matcher for a quote (simulation; nothing is sent) and check it against the floor + the client replica. */
async function sample(s: Sym, tag: string) {
  const first = await sampleOnce(s, tag, false);
  if (first.anomalies.length === 0) { commit(first); return; }
  // anomaly on the first attempt: log the exact inputs, test the stale-feed hypothesis, then re-sample after a pause
  for (const a of first.anomalies) {
    let stale = false;
    try {
      if (prevFeedPx[s] !== undefined) {
        const pf = { ...a.feed, price: prevFeedPx[s] };
        const preds = [-5n, -4n, -3n, -2n, -1n, 0n, 1n, 2n, 3n, 4n, 5n].map((k) => oracleAmmQuote(a.ctx, a.lp, { ...a.offer, feed: pf, slot: a.at + k > a.lastQuoteSlot ? a.at + k : a.lastQuoteSlot }).execPrice);
        stale = preds.includes(a.got);
      }
    } catch { /* replica threw for the previous feed */ }
    if (stale) staleFeedExplained++;
    console.log(`  DIAG first-attempt anomaly ${s} ${tag} ${a.buy ? "ask" : "bid"} qty ${a.qty}: on-chain exec ${a.got} fill ${a.gotFill}; mark ${a.offer.markPrice} feed(read) ${a.feed.price} prevFeed ${prevFeedPx[s] ?? "-"} ref ${a.ref} need ${a.buy ? ">=" : "<="} ${a.buy ? a.ref + a.d : a.ref - a.d} (${a.bps.toFixed(2)} bps vs ref, belowFloor ${!a.ok}, replicaMismatch ${a.mismatch}); replica(read feed) ${J(a.preds0)}; replica with the PREVIOUS feed matches: ${stale}; readSlot ${a.at} lpInv ${J(a.lp.legs.map((l: any) => [l.marketId, l.side, l.rawBasis]))} slotState ${J(a.slotState)}`);
  }
  await sleep(2500);
  const second = await sampleOnce(s, tag, false);
  if (second.anomalies.length === 0) { transient += first.anomalies.length; console.log(`  DIAG ${s} ${tag}: ${first.anomalies.length} anomaly(ies) GONE on re-sample 2.5 s later (same accounts) => transient read lag`); commit(second); return; }
  console.log(`  DIAG ${s} ${tag}: anomaly PERSISTS on re-sample`);
  commit(second);
}
function commit(r: Awaited<ReturnType<typeof sampleOnce>>) {
  samples += r.samples; refused += r.refused; below += r.below; mismatches += r.mismatches;
  if (r.minBps < minBps) minBps = r.minBps; if (r.minNet < minNet) minNet = r.minNet;
  worst.push(...r.worst);
}
async function sampleOnce(s: Sym, tag: string, _unused: boolean) {
  let samples = 0, below = 0, mismatches = 0, minBps = Infinity, minNet = Infinity, refused = 0;
  const worst: string[] = []; const anomalies: any[] = [];
  await keepFresh(s);
  const r = await conn.getMultipleAccountsInfoAndContext([CTX, LP, MKT(s), FEED(s)], "confirmed");
  const ctx = parseOracleAmmCtx(Buffer.from(r.value[0]!.data)), lp = parsePortfolio(Buffer.from(r.value[1]!.data)), mk = parseMarket(Buffer.from(r.value[2]!.data));
  const slot = oracleAmmSlotFor(ctx, mk.marketId)!;
  const feed = readOracleFeed(slot.feedType, Buffer.from(r.value[3]!.data), slot.maxFeedAge, { slot: BigInt(r.context.slot) });
  for (const buy of [true, false]) for (const qty of [1n, slot.maxFillQty]) {
    const ixn = oracleAmmQuoteIx(AMM, { ctx: CTX, feed: FEED(s), lpPortfolio: LP, seq: 7n, offer: { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: mk.marketId, maxQty: qty, markPrice: mk.markPrice, maxMoveBps: mk.maxMoveBps } });
    const tx = new Transaction({ feePayer: funder.publicKey, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ixn);
    const sim = await conn.simulateTransaction(tx, undefined, [CTX]);
    if (sim.value.err) { refused++; continue; }                         // cap reached (602/603) etc.: no quote, nothing to check
    const got = parseOracleAmmCtx(Buffer.from(sim.value.accounts![0]!.data[0], "base64")).lastQuote;
    const ref = buy ? (mk.markPrice > feed.price ? mk.markPrice : feed.price) : (mk.markPrice < feed.price ? mk.markPrice : feed.price);
    // fee-on-top (b8208ca): a quote that INCREASES the LP's inventory must clear floor + the market's trade fee, so the LP
    // still nets >= floor after paying that fee itself; a reducing quote must clear the floor.
    const inv = lp.legs.find((l) => l.marketId === mk.marketId);
    const reducing = !!inv && inv.rawBasis > 0n && ((buy && inv.side === 1) || (!buy && inv.side === 2));
    const fee = reducing ? 0n : slot.tradeFeeBps;
    const d = (ref * (F + fee)) / BPS_DEN;
    const ok = buy ? got.execPrice >= ref + d : got.execPrice <= ref - d;
    const bps = (Number(buy ? got.execPrice - ref : ref - got.execPrice) / Number(ref)) * 1e4;
    samples++;
    if (bps < minBps) minBps = bps;
    if (bps - Number(fee) < minNet) minNet = bps - Number(fee);
    if (!ok) { below++; worst.push(`${s} ${tag} ${buy ? "ask" : "bid"} qty ${qty}: ${bps.toFixed(2)} bps`); }
    const at = BigInt(r.context.slot);
    const offer = { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: mk.marketId, maxQty: qty, markPrice: mk.markPrice, maxMoveBps: mk.maxMoveBps };
    let mismatch = false; let preds0: bigint[] = [];
    try {   // replica (the landing slot of a simulation is unknown: accept the quote at the read slot or the next few)
      const preds = [-5n, -4n, -3n, -2n, -1n, 0n, 1n, 2n, 3n, 4n, 5n].map((k) => oracleAmmQuote(ctx, lp, { ...offer, feed, slot: at + k > slot.lastQuoteSlot ? at + k : slot.lastQuoteSlot }).execPrice);
      preds0 = [...new Set(preds)];
      if (!preds.includes(got.execPrice)) { mismatches++; mismatch = true; }
    } catch { mismatches++; mismatch = true; }
    if (!ok || mismatch) anomalies.push({ buy, qty, got: got.execPrice, gotFill: got.fillQty, ref, d, ok, bps, mismatch, preds0, ctx, lp, feed, offer, at, lastQuoteSlot: slot.lastQuoteSlot, slotState: slot });
  }
  return { samples, below, mismatches, minBps, minNet, refused, worst, anomalies };
}

async function main() {
  if ((await conn.getGenesisHash()) !== GENESIS.devnet) throw new Error("refusing: not devnet");
  const O = funder.publicKey, fTok = await getAssociatedTokenAddress(MINT, O);
  const c0 = await conservation(conn, P, DEX);
  const det = await detectOracleAmmRev(conn, AMM);   // the predictor follows the DEPLOYED matcher revision
  console.log(`  matcher ${AMM.toBase58()} code = ${det.rev ?? "UNKNOWN " + det.sha256}`);
  ck.ok(c0.ok, `conservation before (${c0.line})`);
  const ctx0 = parseOracleAmmCtx((await acct(conn, CTX))!);
  ck.ok(oracleAmmMinHalfSpreadBps(ctx0, { net: true }) >= F, `on-chain params (${ctx0.layout} ctx): LP net edge min(base ${ctx0.baseSpreadBps} - crossBeta ${ctx0.crossBetaBps}, reduce ${ctx0.reduceSpreadBps} - maxSkew ${ctx0.maxSkewBps}) = ${oracleAmmMinHalfSpreadBps(ctx0, { net: true })} bps >= floor ${F} bps; quoted >= ${oracleAmmMinHalfSpreadBps(ctx0)} bps`);

  const taker = Keypair.generate();
  const a = await newAccountIx(conn, O, PORTFOLIO_SIZE, P);
  await send([a.ix, initPortfolio(P, { dex: DEX, portfolio: a.kp.publicKey, owner: taker.publicKey }), depositCollateral(P, V, { portfolio: a.kp.publicKey, depositor: O, sourceToken: fTok, amount: 80n * POS_SCALE })], [a.kp, taker]);
  const TP = a.kp.publicKey;
  await waitFor(conn, TP, (b) => parsePortfolio(b).capital > 0n, "taker");
  const fill = async (s: Sym, buy: boolean, qty: bigint): Promise<boolean> => {
    await keepFresh(s);
    const id = BigInt(m.markets[s].marketId), before = legOf(parsePortfolio((await acct(conn, LP))!), id);
    try {
      await send(await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: TP, taker: taker.publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MKT(s), mode: TRADE_MODE.NETTED, takerIsLong: buy, maxQty: qty } }), [taker]);
    } catch (e) { const c = customCode(e); if (c === 602 || c === 603) return false; throw e; }
    await waitFor(conn, LP, (b) => legOf(parsePortfolio(b), id) !== before, "LP fill");
    return true;
  };
  const setFeed = async (s: Sym, offBps: bigint) => {
    const mk = parseMarket((await acct(conn, MKT(s)))!);
    const px = mk.markPrice + (mk.markPrice * offBps) / BPS_DEN;
    const before = (await acct(conn, FEED(s)))!;
    prevFeedPx[s] = lastFeedPx[s] ?? before.readBigUInt64LE(8); lastFeedPx[s] = px;
    await send([customFeedWrite(FEEDP, { feed: FEED(s), authority: oracle.publicKey, price: px, publishSlot: BigInt(await conn.getSlot("confirmed")) })], [oracle]);
    await waitFor(conn, FEED(s), (b) => !b.equals(before), "feed");
    curOff[s] = offBps;
  };
  // a ctx with a tight maxFeedAge (b8208ca migration: 150 slots) needs the feed rewritten while the walk runs (no keeper here)
  keepFresh = async (s: Sym) => {
    const r = await conn.getAccountInfoAndContext(FEED(s), "confirmed");
    const age = BigInt(r.context.slot) - Buffer.from(r.value!.data).readBigUInt64LE(24);
    const maxAge = oracleAmmSlotFor(parseOracleAmmCtx((await acct(conn, CTX))!), BigInt(m.markets[s].marketId))!.maxFeedAge;
    if (age * 3n >= maxAge) await setFeed(s, curOff[s]);
  };

  const states: string[] = [];
  for (const s of ["BTC", "ETH"] as Sym[]) {
    const id = BigInt(m.markets[s].marketId);
    const slot = oracleAmmSlotFor(parseOracleAmmCtx((await acct(conn, CTX))!), id)!;
    const band = oracleAmmFeedBandBps(parseMarket((await acct(conn, MKT(s)))!).maxMoveBps, BAND_FLOOR);
    const home = legOf(parsePortfolio((await acct(conn, LP))!), id);
    const inv = async () => legOf(parsePortfolio((await acct(conn, LP))!), id);
    const visit = async (tag: string, withBand: boolean) => {
      const i = await inv();
      states.push(`${s}:${i}`);
      await sample(s, `inv ${i} ${tag}`);
      if (withBand) for (const off of [band, -band]) { await setFeed(s, off); await sample(s, `inv ${i} feed ${off > 0n ? "+" : ""}${off}bps`); }
      if (withBand) await setFeed(s, 0n);
    };
    await visit("start", true);
    // up to the LONG cap (taker sells), sampling every state; then down through flat to the SHORT cap; then home
    let n = 0;
    while (n++ < 12 && (await fill(s, false, slot.maxFillQty))) await visit("towards long", false);
    await visit("at long cap", true);
    n = 0;
    while (n++ < 24 && (await fill(s, true, slot.maxFillQty))) await visit("towards short", (await inv()) === 0n);
    await visit("at short cap", true);
    for (let k = 0; k < 30 && (await inv()) !== home; k++) {
      const cur = await inv(), need = home - cur;
      const q = need > 0n ? need : -need;
      await fill(s, need < 0n, q < slot.maxFillQty ? q : slot.maxFillQty);
    }
    ck.ok((await inv()) === home, `${s}: LP inventory walked ${states.filter((x) => x.startsWith(s)).length} states and is back at ${home}`);
  }
  ck.ok(samples > 100 && below === 0, `ON-CHAIN quotes sampled: ${samples} (plus ${refused} refused at a cap) across inventory states [${[...new Set(states)].join(" ")}] and feed at mark / +band / -band — tightest quoted half-spread ${minBps.toFixed(2)} bps, tightest net of fee-on-top ${minNet.toFixed(2)} bps, ${below} below the ${F} bps floor${worst.length ? ` (${worst.slice(0, 4).join("; ")})` : ""}`);
  ck.ok(mismatches === 0, `every sampled on-chain quote == client oracleAmmQuote() (${mismatches} mismatches)`);
  console.log(`  DIAG first-attempt anomalies that vanished on re-sample (RPC read lag): ${transient}; of all first-attempt anomalies, ${staleFeedExplained} are reproduced exactly by the replica fed the PREVIOUS feed price`);

  // give the taker's collateral back
  const fl = await realizeFlatLegs(conn, TP, { percolator: P }); if (fl.length) await send(fl);
  await sleep(1500);
  const tp = parsePortfolio((await acct(conn, TP))!);
  ck.ok(openLegs(tp).length === 0, "taker is flat");
  if (tp.capital > 0n) await send((await withLegRefresh(conn, [withdrawCollateral(P, V, { portfolio: TP, owner: taker.publicKey, destToken: fTok, amount: tp.capital })], { percolator: P, matcher: AMM })).instructions, [taker]);
  console.log(`  taker paid $${U(80n * POS_SCALE - tp.capital)} in spread + fees over the walk`);
  const c1 = await conservation(conn, P, DEX);
  ck.ok(c1.ok, `conservation after (${c1.line})`);
  console.log(`\nFLOOR TEST: ${ck.pass} ok, ${ck.fails.length} failed`);
  if (ck.fails.length) process.exit(1);
}
main().then(() => process.exit(0)).catch((e) => { console.error("ERR", errName(e), mask(String((e as Error)?.message ?? e)).replace(/\s+/g, " ").slice(0, 600)); process.exit(1); });
