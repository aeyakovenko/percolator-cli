/** DEVNET ONLY: in-place upgrade of the OracleAmmMatcher b8208ca -> b8cca72 with the EXISTING ctx (no rebind).
 *    prep   (program = b8208ca) give the vault mainnet-like non-trivial state: a persistent taker leaves positions against
 *           the LP on BOTH markets (LP inventory on both), feed jumps are booked (vol EWMA > 0), flow EWMA off-neutral.
 *           Snapshots the ctx account bytes + the LP binding to $OUT_DIR/amm-b8cca72-snapshot.json.
 *    post   (program = b8cca72, right after the in-place upgrade, BEFORE any quote) the ctx account is byte-for-byte the
 *           snapshot (same owner program, same 1,744 B), it parses with the same layout, the LP is still bound to it, and
 *           the FIRST quote of the new code is accepted on both markets and reinterprets the stored b8208ca EWMA fields
 *           exactly as the b8cca72 replica says (vol = stored * (D - dt) / D, flow unchanged rule) — simulated at the
 *           simulation's own slot, then a REAL taker fill on each market (quote == predictor, state == predictor).
 *  Env via scripts/lean-r4-eth-devnet-run.sh. */
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { getAssociatedTokenAddress } from "@solana/spl-token";
import * as crypto from "crypto";
import * as fs from "fs";
import {
  GENESIS, PORTFOLIO_SIZE, TRADE_MODE, SIDE, BPS_DEN, POS_SCALE, ORACLE_AMM_CTX_SIZE, initPortfolio, depositCollateral, customFeedWrite, oracleAmmQuoteIx, oracleAmmTradeFresh,
  parseOracleAmmCtx, parsePortfolio, parseMarket, oracleAmmQuote, oracleAmmSlotFor, readOracleFeed, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, mask, loadKp, makeConn, sendTx, newAccountIx, acct, waitFor, readManifest, Checks, conservation, deriveDexVault, legOf, sleep, detectOracleAmmRev } from "./_r4-eth-lib.js";

const phase = process.argv[2];
const OUT = process.env.OUT_DIR!;
const conn = makeConn(process.env.SOLANA_RPC_URL!);
const m = readManifest(process.env.LEAN_MANIFEST!);
const funder = loadKp(`${HOME}/.config/solana/id.json`), oracle = loadKp(process.env.ORACLE_KEYPAIR!);
const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex), MINT = new PublicKey(m.usdc);
const CTX = new PublicKey(m.ammVault.ctx), AMM = new PublicKey(m.ammVault.matcherProgram), LP = new PublicKey(m.ammVault.lpPortfolio), FEEDP = new PublicKey(m.feedProgram);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
type Sym = "BTC" | "ETH";
const SYMS: Sym[] = ["BTC", "ETH"];
const MKT = (s: Sym) => new PublicKey(m.markets[s].market), FEED = (s: Sym) => new PublicKey(m.markets[s].ammFeed.account), ID = (s: Sym) => BigInt(m.markets[s].marketId);
const ck = new Checks();
const send = (ixs: any[], s: Keypair[] = []) => sendTx(conn, funder, ixs, s);
const SNAP = `${OUT}/amm-b8cca72-snapshot.json`;
const sha = (b: Uint8Array) => crypto.createHash("sha256").update(b).digest("hex");
const J = (o: unknown) => JSON.stringify(o, (_k, v) => (typeof v === "bigint" ? v.toString() : v));

async function taker() {
  const path = `${OUT}/hop-taker-keypair.json`, pp = `${OUT}/hop-taker-portfolio.txt`;
  if (!fs.existsSync(path)) fs.writeFileSync(path, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  const kp = loadKp(path), O = funder.publicKey, fTok = await getAssociatedTokenAddress(MINT, O);
  if (!fs.existsSync(pp)) {
    const a = await newAccountIx(conn, O, PORTFOLIO_SIZE, P);
    fs.writeFileSync(pp, a.kp.publicKey.toBase58());
    await send([a.ix, initPortfolio(P, { dex: DEX, portfolio: a.kp.publicKey, owner: kp.publicKey }), depositCollateral(P, V, { portfolio: a.kp.publicKey, depositor: O, sourceToken: fTok, amount: 30n * POS_SCALE })], [a.kp, kp]);
    await waitFor(conn, a.kp.publicKey, (b) => parsePortfolio(b).capital > 0n, "hop taker");
  }
  return { kp, TP: new PublicKey(fs.readFileSync(pp, "utf8").trim()) };
}
async function setFeed(s: Sym, px: bigint) {
  await send([customFeedWrite(FEEDP, { feed: FEED(s), authority: oracle.publicKey, price: px, publishSlot: BigInt(await conn.getSlot("confirmed")) })], [oracle]);
  for (let i = 0; i < 40; i++) { const r = await conn.getAccountInfo(FEED(s), "confirmed"); if (r && Buffer.from(r.data).readBigUInt64LE(8) === px) return; await sleep(300); }
}
async function read(s: Sym, minSlot = 0n) {
  for (let i = 0; ; i++) {
    const r = await conn.getMultipleAccountsInfoAndContext([CTX, LP, MKT(s), FEED(s)], "confirmed");
    if (BigInt(r.context.slot) >= minSlot || i > 40) {
      const ctx = parseOracleAmmCtx(Buffer.from(r.value[0]!.data)), lp = parsePortfolio(Buffer.from(r.value[1]!.data)), mk = parseMarket(Buffer.from(r.value[2]!.data));
      const slot = oracleAmmSlotFor(ctx, mk.marketId)!;
      // a stale feed is still readable here (the callers rewrite it before trading): fall back to an unlimited age
      const fb = Buffer.from(r.value[3]!.data);
      let feed; try { feed = readOracleFeed(slot.feedType, fb, slot.maxFeedAge, { slot: BigInt(r.context.slot) }); } catch { feed = readOracleFeed(slot.feedType, fb, 1n << 40n, { slot: BigInt(r.context.slot) }); }
      return { ctx, lp, mk, slot, feed, at: BigInt(r.context.slot), raw: Buffer.from(r.value[0]!.data), owner: r.value[0]!.owner };
    }
    await sleep(400);
  }
}
/** a REAL single-signer taker fill; checks quote == predictor and written state == predictor at the landing slot */
async function fill(t: { kp: Keypair; TP: PublicKey }, s: Sym, buy: boolean, qty: bigint, label: string) {
  const pre0 = await read(s);
  await setFeed(s, pre0.feed.price);                                    // keep the feed fresh (tight maxFeedAge) without moving it
  const pre = await read(s);
  const before = legOf(parsePortfolio((await acct(conn, LP))!), ID(s));
  const ixs = await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: t.TP, taker: t.kp.publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MKT(s), mode: TRADE_MODE.NETTED, takerIsLong: buy, maxQty: qty } });
  const sig = await send(ixs, [t.kp]);
  let landed = 0n;
  for (let i = 0; i < 40 && !landed; i++) { const st = (await conn.getSignatureStatuses([sig])).value[0]; if (st?.slot) landed = BigInt(st.slot); else await sleep(300); }
  await waitFor(conn, LP, (b) => legOf(parsePortfolio(b), ID(s)) !== before, `${s} fill`);
  const post = await read(s, landed);
  const pred = oracleAmmQuote(pre.ctx, pre.lp, { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: pre.mk.marketId, maxQty: qty, markPrice: pre.mk.markPrice, maxMoveBps: pre.mk.maxMoveBps, feed: pre.feed, slot: landed });
  const st = post.slot;
  ck.ok(post.ctx.lastQuote.execPrice === pred.execPrice && post.ctx.lastQuote.fillQty === pred.fillQty && st.volEwmaBps === pred.next.volEwmaBps && st.flowEwmaBiased === pred.next.flowEwmaBiased && st.lastAmmInv === pred.next.lastAmmInv && st.lastQuoteSlot === pred.next.lastQuoteSlot,
    `${label}: ${s} taker ${buy ? "bought" : "sold"} ${qty} (LP inventory ${before} -> ${legOf(post.lp, ID(s))}); on-chain quote $${U(post.ctx.lastQuote.execPrice)} == predictor, written state (vol ${st.volEwmaBps}, flow ${st.flowEwmaBiased}, lastAmmInv ${st.lastAmmInv}, lastQuoteSlot ${st.lastQuoteSlot}) == predictor`);
}

async function prep() {
  const det = await detectOracleAmmRev(conn, AMM);
  ck.ok(det.rev === "b8208ca", `matcher program ${AMM.toBase58()} is the b8208ca build (${det.sha256?.slice(0, 16)}…)`);
  const t = await taker();
  // inventory on BOTH markets: the taker keeps a long ETH and a short BTC against the LP
  const sE = await read("ETH"), sB = await read("BTC");
  if (legOf(sE.lp, ID("ETH")) === 0n) await fill(t, "ETH", true, 3_000n, "prep");
  if (legOf(parsePortfolio((await acct(conn, LP))!), ID("BTC")) === 0n) await fill(t, "BTC", true, 200n, "prep");   // LP short BTC (takers long), like mainnet
  void sB;
  // book a feed jump on each market (vol EWMA > 0) with a direct quote
  for (const [s, bps] of [["BTC", 20n], ["ETH", 30n]] as const) {
    const a = await read(s);
    await setFeed(s, a.slot.lastFeedPrice + (a.slot.lastFeedPrice * bps) / BPS_DEN);
    await send([oracleAmmQuoteIx(AMM, { ctx: CTX, feed: FEED(s), lpPortfolio: LP, seq: 9n, offer: { mode: TRADE_MODE.NETTED, takerIsLong: true, marketId: a.mk.marketId, maxQty: 1n, markPrice: a.mk.markPrice, maxMoveBps: a.mk.maxMoveBps } })]);
    await sleep(1500);
  }
  const lpNow = parsePortfolio((await acct(conn, LP))!);
  const r = await conn.getAccountInfoAndContext(CTX, "confirmed");
  const ctx = parseOracleAmmCtx(Buffer.from(r.value!.data));
  for (const s of SYMS) {
    const sl = oracleAmmSlotFor(ctx, ID(s))!;
    ck.ok(legOf(lpNow, ID(s)) !== 0n && sl.volEwmaBps > 0n && sl.flowEwmaBiased !== 1_000_000n && sl.lastQuoteSlot > 0n,
      `${s}: LP inventory ${legOf(lpNow, ID(s))}; stored vol ${sl.volEwmaBps} bps, flow ${sl.flowEwmaBiased}, lastAmmInv ${sl.lastAmmSide === SIDE.SHORT ? "-" : ""}${sl.lastAmmInv}, lastFeedPrice ${sl.lastFeedPrice}, lastQuoteSlot ${sl.lastQuoteSlot} (non-trivial adaptive state)`);
  }
  ck.ok(lpNow.matcherCtx.equals(CTX) && r.value!.data.length === ORACLE_AMM_CTX_SIZE, `LP ${LP.toBase58()} bound to ctx ${CTX.toBase58()} (${r.value!.data.length} B, owner ${r.value!.owner.toBase58()})`);
  fs.writeFileSync(SNAP, JSON.stringify({ at: r.context.slot, ctxSha256: sha(r.value!.data), ctxLen: r.value!.data.length, ctxB64: Buffer.from(r.value!.data).toString("base64"), owner: r.value!.owner.toBase58(), lpMatcherCtx: lpNow.matcherCtx.toBase58(),
    lpCapital: lpNow.capital.toString(), inv: Object.fromEntries(SYMS.map((s) => [s, legOf(lpNow, ID(s)).toString()])) }, null, 1));
  const c = await conservation(conn, P, DEX);
  ck.ok(c.ok, `conservation (${c.line})`);
  console.log(`  snapshot -> ${SNAP} (ctx sha256 ${sha(r.value!.data).slice(0, 16)}…)`);
}

async function post() {
  const snap = JSON.parse(fs.readFileSync(SNAP, "utf8"));
  const det = await detectOracleAmmRev(conn, AMM);
  ck.ok(det.rev === "b8cca72", `matcher program ${AMM.toBase58()} is now the b8cca72 build (${det.sha256?.slice(0, 16)}…), upgraded IN PLACE (same program id)`);
  const r = await conn.getAccountInfoAndContext(CTX, "confirmed");
  const raw = Buffer.from(r.value!.data);
  ck.ok(sha(raw) === snap.ctxSha256 && raw.length === snap.ctxLen && r.value!.owner.toBase58() === snap.owner, `the EXISTING ctx is byte-for-byte unchanged by the upgrade (sha256 ${sha(raw).slice(0, 16)}…, ${raw.length} B, owner ${r.value!.owner.toBase58()})`);
  const ctx = parseOracleAmmCtx(raw);
  const lp = parsePortfolio((await acct(conn, LP))!);
  ck.ok(ctx.layout === "b8208ca" && lp.matcherCtx.toBase58() === snap.lpMatcherCtx && lp.capital.toString() === snap.lpCapital, `ctx parses with the unchanged 1,744 B layout; the LP is still bound to it (no SetPortfolioMatcher), capital untouched $${U(lp.capital)}`);
  // FIRST quote of the new code on the old state: simulated, compared at the simulation's own slot when it writes
  for (const s of SYMS) {
    const st = await read(s);
    const D = st.ctx.ewmaDecaySlots;
    for (const buy of [true, false]) {
      const ixn = oracleAmmQuoteIx(AMM, { ctx: CTX, feed: FEED(s), lpPortfolio: LP, seq: 9n, offer: { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: st.mk.marketId, maxQty: st.slot.maxFillQty, markPrice: st.mk.markPrice, maxMoveBps: st.mk.maxMoveBps } });
      const sim = await conn.simulateTransaction(new Transaction({ feePayer: funder.publicKey, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ixn), undefined, [CTX]);
      if (sim.value.err) { ck.ok(false, `${s}: first ${buy ? "ask" : "bid"} of the new code on the existing ctx REJECTED: ${JSON.stringify(sim.value.err).slice(0, 80)}`); continue; }
      const after = parseOracleAmmCtx(Buffer.from(sim.value.accounts![0]!.data[0], "base64")), a = oracleAmmSlotFor(after, st.mk.marketId)!;
      const wrote = a.lastQuoteSlot !== st.slot.lastQuoteSlot;
      // the quote price pins the slot when nothing is written: accept the replica at the read slot or the next few
      const cands = wrote ? [a.lastQuoteSlot] : [0n, 1n, 2n, 3n, 4n, 5n, 6n].map((k) => st.at + k);
      const preds = cands.map((sl) => oracleAmmQuote(st.ctx, st.lp, { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: st.mk.marketId, maxQty: st.slot.maxFillQty, markPrice: st.mk.markPrice, maxMoveBps: st.mk.maxMoveBps, feed: st.feed, slot: sl, rev: "b8cca72" }));
      const hit = preds.find((p2) => p2.execPrice === after.lastQuote.execPrice && p2.next.volEwmaBps === a.volEwmaBps && p2.next.flowEwmaBiased === a.flowEwmaBiased && p2.next.lastQuoteSlot === a.lastQuoteSlot);
      const dt = (wrote ? a.lastQuoteSlot : st.at) - st.slot.lastQuoteSlot;
      ck.ok(!!hit, `${s}: first ${buy ? "ask" : "bid"} of b8cca72 on the b8208ca-written state is ACCEPTED: exec $${U(after.lastQuote.execPrice)} == b8cca72 predictor (edge parts ${hit ? J(hit.parts) : "?"}); stored vol ${st.slot.volEwmaBps} is read as time-decaying (${dt} of ${D} slots -> ${dt >= D ? 0n : (st.slot.volEwmaBps * (D - dt)) / D} bps), state ${wrote ? `rewritten (vol ${a.volEwmaBps}, flow ${a.flowEwmaBiased})` : "NOT rewritten (nothing changed)"}`);
    }
  }
  // REAL fills with the existing ctx on both markets (reduce then re-open, so the LP inventory ends where it was)
  const t = await taker();
  await fill(t, "ETH", false, 1_000n, "post-upgrade");
  await fill(t, "ETH", true, 1_000n, "post-upgrade");
  await fill(t, "BTC", true, 50n, "post-upgrade");
  await fill(t, "BTC", false, 50n, "post-upgrade");
  const lp2 = parsePortfolio((await acct(conn, LP))!);
  ck.ok(SYMS.every((s) => legOf(lp2, ID(s)).toString() === snap.inv[s]) && lp2.matcherCtx.equals(CTX), `LP inventory back at ${J(snap.inv)}, still bound to the same ctx`);
  const c = await conservation(conn, P, DEX);
  ck.ok(c.ok, `conservation (${c.line})`);
}

(async () => {
  if ((await conn.getGenesisHash()) !== GENESIS.devnet) throw new Error("refusing: not devnet");
  if (phase === "prep") await prep(); else if (phase === "post") await post();
  else if (phase === "flatten") {
    // the persistent hop taker closes its position on one market (the LP's inventory there goes back toward flat)
    await detectOracleAmmRev(conn, AMM);
    const s = (process.argv[3] ?? "ETH") as Sym, t = await taker();
    for (let i = 0; i < 6; i++) {
      const pos = legOf(parsePortfolio((await acct(conn, t.TP))!), ID(s));
      if (pos === 0n) break;
      const st = await read(s); const q = pos > 0n ? pos : -pos;
      await fill(t, s, pos < 0n, q < st.slot.maxFillQty ? q : st.slot.maxFillQty, "flatten");
    }
    ck.ok(legOf(parsePortfolio((await acct(conn, t.TP))!), ID(s)) === 0n, `hop taker flat on ${s}; LP inventory there now ${legOf(parsePortfolio((await acct(conn, LP))!), ID(s))}`);
  } else throw new Error("phase: prep | post | flatten <SYM>");
  console.log(`\nB8CCA72 ${phase}: ${ck.pass} ok, ${ck.fails.length} failed`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error("ERR", mask(String((e as Error)?.stack ?? e)).slice(0, 1200)); process.exit(1); });
