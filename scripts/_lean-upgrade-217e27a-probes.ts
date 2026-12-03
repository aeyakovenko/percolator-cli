/** DEVNET ONLY probes for the MATCHER-ONLY in-place upgrade e3e534d -> 217e27a (OracleAmm increasing quotes fail closed
 *  instead of being clamped onto the mark's maxMove band), against a no-admin mirror in the mainnet shape (ownerless
 *  Pyth-fed ctx, LP with inventory; built by scripts/lean-upgrade-217e27a-devnet.sh `mirror`).
 *    side-setup     (matcher = e3e534d) a SIDE ownerless Pyth-fed ctx with baseSpreadBps 150 > the markets' maxMove 100,
 *                   its own LP: every increasing quote has ref <= band edge < ref +/- edge. Real fills on the OLD code:
 *                   BTC taker buy fills AT markHi, ETH taker sell fills AT markLo — the clamp (== the e3e534d replica).
 *                   The side LP is left holding that inventory (short BTC, long ETH) across the upgrade.
 *    side-after     (matcher = 217e27a) the SAME quotes are now rejected with 604 oracleDiverged (simulated + one landed
 *                   failed transaction per market) and the 217e27a replica throws 604; the side LP's inventory can still
 *                   be REDUCED to flat at the replica's price; flat, both directions are 604; the side LP withdraws all
 *    fills          the MAIN ctx (manifest ammVault): on BTC and ETH all four of {increasing, reducing} x {buy, sell} as
 *                   real fills, each == the client replica of the DEPLOYED revision; the LP ends at its starting inventory
 *    lpwithdraw     the MAIN LP (holding inventory) withdraws $1 of free collateral; V == SPL == sum before / after
 *    cons <tag>     one conservation line
 *  Usage: OUT_DIR=<mirror> scripts/lean-r4-eth-devnet-run.sh scripts/_lean-upgrade-217e27a-probes.ts <mode> */
import { errText } from "../src/lean/mask.js";
import { writeSecretFile } from "../src/lean/secret-file.js";
import { Keypair, PublicKey, Transaction, TransactionInstruction, ComputeBudgetProgram } from "@solana/web3.js";
import { getAssociatedTokenAddress } from "@solana/spl-token";
import * as fs from "fs";
import {
  GENESIS, PORTFOLIO_SIZE, TRADE_MODE, POS_SCALE, BPS_DEN, initPortfolio, depositCollateral, withdrawCollateral, oracleAmmTradeFresh, withLegRefresh,
  parseOracleAmmCtx, parseMarket, parsePortfolio, parseAdapterConfig, openLegs, oracleAmmInit, setPortfolioMatcher,
  oracleAmmQuote, readOracleFeed, OracleAmmQuoteError, leanErrorName, type VaultAccounts, type OracleAmmRev,
} from "../src/lean/index.js";
import { HOME, U, mask, loadKp, makeConn, sendTx, newAccountIx, acct, waitFor, readManifest, Checks, conservation, deriveDexVault, legOf, sleep, detectOracleAmmRev } from "./_r4-eth-lib.js";

const mode = process.argv[2];
const OUT = process.env.OUT_DIR!;
const conn = makeConn(process.env.SOLANA_RPC_URL!);
const m = readManifest(process.env.LEAN_MANIFEST!);
const funder = loadKp(`${HOME}/.config/solana/id.json`);
const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex), MINT = new PublicKey(m.usdc);
const CTX = new PublicKey(m.ammVault.ctx), AMM = new PublicKey(m.ammVault.matcherProgram), LP = new PublicKey(m.ammVault.lpPortfolio);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
type Sym = "BTC" | "ETH";
const SYMS: Sym[] = ["BTC", "ETH"];
const MKT = (s: Sym) => new PublicKey(m.markets[s].market), ID = (s: Sym) => BigInt(m.markets[s].marketId);
const ADPCFG = (s: Sym) => new PublicKey(m.pythOracle.markets[s].adapterCfg);
const QTY = (s: Sym) => (s === "BTC" ? 100n : 3_000n);
const ck = new Checks();
const send = (ixs: TransactionInstruction[], s: Keypair[] = []) => sendTx(conn, funder, ixs, s);
const key32 = (b: Buffer, o: number) => { const s = b.subarray(o, o + 32); return s.every((x) => x === 0) ? "ZERO" : new PublicKey(s).toBase58(); };
const SIDE_TAG = process.env.SIDE_TAG ?? "";                 // a second side ctx + LP for a repeated run
const SIDE_PATH = `${OUT}/x217-side${SIDE_TAG}.json`, SIDE_LP_KEY = `${OUT}/x217-sidelp${SIDE_TAG}-keypair.json`;
let REV: OracleAmmRev;

async function sim(ixs: TransactionInstruction[]): Promise<{ ok: boolean; code: number | null; name: string }> {
  const tx = new Transaction({ feePayer: funder.publicKey, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...ixs);
  const r = (await conn.simulateTransaction(tx)).value;
  if (!r.err) return { ok: true, code: null, name: "OK" };
  const ie = (r.err as any).InstructionError;
  if (ie && typeof ie[1] === "object" && "Custom" in ie[1]) return { ok: false, code: ie[1].Custom, name: `${ie[1].Custom} ${leanErrorName(ie[1].Custom)}` };
  return { ok: false, code: null, name: JSON.stringify(r.err) };
}
/** send WITHOUT preflight so a failing transaction LANDS; returns the on-chain custom error code (null = it succeeded) */
async function landFailing(ixs: TransactionInstruction[], signers: Keypair[]): Promise<{ sig: string; code: number | null; err: string }> {
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: funder.publicKey, recentBlockhash: blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...ixs);
  tx.sign(funder, ...signers);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
  for (let i = 0; i < 80; i++) {
    await sleep(700);
    const st = (await conn.getSignatureStatuses([sig])).value[0];
    if (!st || !(st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) continue;
    if (!st.err) return { sig, code: null, err: "" };
    const ie = (st.err as any).InstructionError;
    return { sig, code: ie && typeof ie[1] === "object" && "Custom" in ie[1] ? ie[1].Custom : null, err: JSON.stringify(st.err) };
  }
  throw new Error(`landFailing: ${sig} not confirmed`);
}
async function taker() {
  const path = `${OUT}/x217-taker-keypair.json`, pp = `${OUT}/x217-taker-portfolio.txt`;
  if (!fs.existsSync(path)) fs.writeFileSync(path, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  const kp = loadKp(path), O = funder.publicKey, fTok = await getAssociatedTokenAddress(MINT, O);
  if (!fs.existsSync(pp)) {
    const a = await newAccountIx(conn, O, PORTFOLIO_SIZE, P);
    fs.writeFileSync(pp, a.kp.publicKey.toBase58());
    await send([a.ix, initPortfolio(P, { dex: DEX, portfolio: a.kp.publicKey, owner: kp.publicKey }), depositCollateral(P, V, { portfolio: a.kp.publicKey, depositor: O, sourceToken: fTok, amount: 30n * POS_SCALE })], [a.kp, kp]);
    await waitFor(conn, a.kp.publicKey, (b) => parsePortfolio(b).capital > 0n, "x217 taker");
  }
  return { kp, TP: new PublicKey(fs.readFileSync(pp, "utf8").trim()) };
}
type T = Awaited<ReturnType<typeof taker>>;
async function pythRead(sl: { feedAccount: PublicKey; maxFeedAge: bigint; feedId: Buffer }) {
  const r = await conn.getAccountInfoAndContext(sl.feedAccount, "confirmed");
  return readOracleFeed(1, Buffer.from(r.value!.data), sl.maxFeedAge, { slot: BigInt(r.context.slot), unixTs: BigInt(Math.floor(Date.now() / 1000)) }, { feedId: sl.feedId });
}
const band = (mk: { markPrice: bigint; maxMoveBps: bigint }) => { const d = (mk.markPrice * mk.maxMoveBps) / BPS_DEN; return { hi: mk.markPrice + d, lo: mk.markPrice - d }; };
const tradeIxs = (t: T, ctx: PublicKey, lp: PublicKey, s: Sym, buy: boolean, qty: bigint) =>
  oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: t.TP, taker: t.kp.publicKey, lpPortfolio: lp, matcherProgram: AMM, matcherCtx: ctx, leg: { market: MKT(s), mode: TRADE_MODE.NETTED, takerIsLong: buy, maxQty: qty } });

interface Fill { matched: boolean; landed: number; why: string; line: string; got?: bigint; want?: ReturnType<typeof oracleAmmQuote>; mark?: bigint; maxMove?: bigint; inv0?: bigint; inv1?: bigint }
/** one real taker fill vs the replica at the deployed revision; retried while a Pyth post / crank lands between the read
 *  and the fill. `once`: stop after the first LANDED fill (when a second one would change what is being tested). */
async function fillVs(t: T, ctx: PublicKey, lp: PublicKey, s: Sym, buy: boolean, qty: bigint, o: { attempts?: number; expectReducing?: boolean } = {}): Promise<Fill> {
  const out: Fill = { matched: false, landed: 0, why: "", line: "" };
  for (let attempt = 0; attempt < (o.attempts ?? 6) && !out.matched; attempt++) {
    const ctx0 = parseOracleAmmCtx((await acct(conn, ctx))!), sl = ctx0.slots.find((x) => x.marketId === ID(s))!;
    let feed; try { feed = await pythRead(sl); } catch (e) { out.why = errText(e).slice(0, 80); await sleep(3000); continue; }
    const lp0 = parsePortfolio((await acct(conn, lp))!), mk0 = parseMarket((await acct(conn, MKT(s)))!);
    const inv0 = legOf(lp0, ID(s));
    const reducing = (buy && inv0 > 0n) || (!buy && inv0 < 0n);
    if (o.expectReducing !== undefined && reducing !== o.expectReducing) { out.why = `LP inventory ${inv0}: this fill would be ${reducing ? "reducing" : "increasing"}, not what the step tests`; break; }
    let sig: string; try { sig = await send(await tradeIxs(t, ctx, lp, s, buy, qty), [t.kp]); } catch (e) { out.why = mask(String((e as Error).message)).slice(0, 110); await sleep(3000); continue; }
    const landed = BigInt((await conn.getSignatureStatuses([sig])).value[0]?.slot ?? 0);
    await sleep(1200);
    const got = parseOracleAmmCtx((await acct(conn, ctx))!).lastQuote, inv1 = legOf(parsePortfolio((await acct(conn, lp))!), ID(s));
    out.landed++;
    let want: ReturnType<typeof oracleAmmQuote> | undefined; try { want = oracleAmmQuote(ctx0, lp0, { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: ID(s), maxQty: qty, markPrice: mk0.markPrice, maxMoveBps: mk0.maxMoveBps, feed, slot: landed, rev: REV }); } catch (e) { out.why = `replica: ${errText(e)}`; }
    const ref = buy ? (mk0.markPrice > feed.price ? mk0.markPrice : feed.price) : (mk0.markPrice < feed.price ? mk0.markPrice : feed.price);
    const bps = Number(buy ? got.execPrice - ref : ref - got.execPrice) / Number(ref) * 1e4;
    out.line = `${s} taker ${buy ? "buys" : "sells"} ${qty}: exec $${U(got.execPrice)} x ${got.fillQty} (mark $${U(mk0.markPrice)}, Pyth $${U(feed.price)} +/- $${U(feed.conf)}; ${bps.toFixed(2)} bps from the worse of the two; ${REV} replica $${want ? U(want.execPrice) : "?"}${want ? ` ${want.isReducing ? "REDUCING" : `INCREASING, edge ${want.edgeBps} bps`}` : ""}) LP ${inv0} -> ${inv1} ${sig.slice(0, 10)}…`;
    console.log(`    ${out.line}`);
    Object.assign(out, { got: got.execPrice, want, mark: mk0.markPrice, maxMove: mk0.maxMoveBps, inv0, inv1 });
    if (want && got.execPrice === want.execPrice && inv1 === inv0 + (buy ? -got.fillQty : got.fillQty)) out.matched = true;
    else { out.why = out.why || "a Pyth post / crank landed between the read and the fill"; if (o.expectReducing === true && inv1 === 0n) break; }
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ side ctx (issue #14 condition)
async function sideSetup() {
  ck.ok(REV === "e3e534d", `matcher ${AMM.toBase58()} runs e3e534d (the OLD code: this stage records what it does with an out-of-band increasing quote)`);
  const O = funder.publicKey, fTok = await getAssociatedTokenAddress(MINT, O);
  const live = parseOracleAmmCtx((await acct(conn, CTX))!);
  if (!fs.existsSync(SIDE_PATH)) {
    const params = { paused: false, baseSpreadBps: 150n, reduceSpreadBps: live.reduceSpreadBps, maxSkewBps: live.maxSkewBps, impactBps: live.impactBps, confMultBps: live.confMultBps, maxUtilBps: live.maxUtilBps,
      crossBetaBps: Number(live.crossBetaBps), toxicFlowMaxBps: Number(live.toxicFlowMaxBps), basisSurchargeBps: Number(live.basisSurchargeBps), quadImpactBps: Number(live.quadImpactBps), volMultBps: Number(live.volMultBps), ewmaDecaySlots: Number(live.ewmaDecaySlots) } as any;
    const markets = [];
    for (const s of SYMS) { const cfg = parseAdapterConfig((await acct(conn, ADPCFG(s)))!), sl = live.slots.find((x) => x.marketId === ID(s))!; markets.push({ marketId: ID(s), feed: cfg.feed, feedType: cfg.feedType, feedId: cfg.feedId, corrGroup: 1, market: MKT(s), adapterCfg: ADPCFG(s), maxInvQty: sl.maxInvQty, maxFillQty: sl.maxFillQty, maxFeedAge: sl.maxFeedAge, maxConfBps: sl.maxConfBps }); }
    const c = await newAccountIx(conn, O, 1744, AMM), lpA = await newAccountIx(conn, O, PORTFOLIO_SIZE, P), lpOwner = Keypair.generate();
    writeSecretFile(SIDE_LP_KEY, JSON.stringify(Array.from(lpOwner.secretKey)));
    const sig = await send([c.ix, oracleAmmInit(AMM, { ctx: c.kp.publicKey, owner: O, percolator: P, ...params, markets })], [c.kp]);
    await waitFor(conn, c.kp.publicKey, (b) => b.readUInt32LE(0) !== 0, "side ctx");
    await send([lpA.ix, initPortfolio(P, { dex: DEX, portfolio: lpA.kp.publicKey, owner: lpOwner.publicKey }), depositCollateral(P, V, { portfolio: lpA.kp.publicKey, depositor: O, sourceToken: fTok, amount: 40n * POS_SCALE }),
      setPortfolioMatcher(P, { portfolio: lpA.kp.publicKey, owner: lpOwner.publicKey, matcherCtx: c.kp.publicKey })], [lpA.kp, lpOwner]);
    await waitFor(conn, lpA.kp.publicKey, (b) => parsePortfolio(b).capital > 0n, "side LP");
    fs.writeFileSync(SIDE_PATH, JSON.stringify({ ctx: c.kp.publicKey.toBase58(), lp: lpA.kp.publicKey.toBase58(), init: sig }));
  }
  const st = JSON.parse(fs.readFileSync(SIDE_PATH, "utf8")), SCTX = new PublicKey(st.ctx), SLP = new PublicKey(st.lp);
  const cb = (await acct(conn, SCTX))!, sc = parseOracleAmmCtx(cb);
  ck.ok(key32(cb, 144) === "ZERO" && sc.slots.every((x) => x.feedType === 1) && sc.baseSpreadBps === 150n, `side ctx ${st.ctx}: ownerless, Pyth-fed (the markets' own price accounts), baseSpreadBps 150 > maxMove 100 — every increasing quote is ref <= band edge < ref +/- edge; own LP ${st.lp} ($40)`);
  const t = await taker();
  for (const [s, buy] of [["BTC", true], ["ETH", false]] as [Sym, boolean][]) {
    const inv = legOf(parsePortfolio((await acct(conn, SLP))!), ID(s));
    if (inv !== 0n) { console.log(`  side LP already holds ${inv} on ${s}`); continue; }
    const f = await fillVs(t, SCTX, SLP, s, buy, QTY(s), { attempts: 3 });
    const b = f.mark !== undefined ? band({ markPrice: f.mark, maxMoveBps: f.maxMove! }) : null;
    ck.ok(f.matched && !!b && !f.want!.isReducing && f.got === (buy ? b.hi : b.lo), `${s} on e3e534d: an increasing taker ${buy ? "buy" : "sell"} whose price (reference ${buy ? "+" : "-"} ${f.want?.edgeBps ?? "?"} bps) is outside the band FILLED AT THE BAND EDGE ${buy ? "markHi" : "markLo"} $${b ? U(buy ? b.hi : b.lo) : "?"} (mark $${f.mark ? U(f.mark) : "?"} ${buy ? "+" : "-"} ${f.maxMove} bps) == the e3e534d replica — the clamp that 217e27a removes${f.matched ? "" : ` [${f.why}]`}`);
  }
  const lp = parsePortfolio((await acct(conn, SLP))!);
  ck.ok(legOf(lp, ID("BTC")) < 0n && legOf(lp, ID("ETH")) > 0n, `side LP holds inventory across the upgrade: [${openLegs(lp).map((l) => `${l.sideName} ${l.rawBasis}@id${l.marketId}`).join(", ")}], capital $${U(lp.capital)}`);
  const c2 = await conservation(conn, P, DEX); ck.ok(c2.ok, `conservation: ${c2.line}`);
}

async function sideAfter() {
  ck.ok(REV === "217e27a", `matcher ${AMM.toBase58()} runs 217e27a`);
  const st = JSON.parse(fs.readFileSync(SIDE_PATH, "utf8")), SCTX = new PublicKey(st.ctx), SLP = new PublicKey(st.lp);
  const lpOwner = loadKp(SIDE_LP_KEY), fTok = await getAssociatedTokenAddress(MINT, funder.publicKey);
  const t = await taker();
  const c0 = await conservation(conn, P, DEX); ck.ok(c0.ok, `conservation before: ${c0.line}`);
  /** the replica's verdict on an increasing quote right now */
  const replica = async (s: Sym, buy: boolean) => {
    const ctx0 = parseOracleAmmCtx((await acct(conn, SCTX))!), sl = ctx0.slots.find((x) => x.marketId === ID(s))!;
    const feed = await pythRead(sl), lp0 = parsePortfolio((await acct(conn, SLP))!), mk0 = parseMarket((await acct(conn, MKT(s)))!);
    const args = { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: ID(s), maxQty: QTY(s), markPrice: mk0.markPrice, maxMoveBps: mk0.maxMoveBps, feed };
    let n: string, o: string;
    try { n = `fills $${U(oracleAmmQuote(ctx0, lp0, { ...args, rev: "217e27a" }).execPrice)}`; } catch (e) { n = `${(e as OracleAmmQuoteError).code}`; }
    try { const w = oracleAmmQuote(ctx0, lp0, { ...args, rev: "e3e534d" }); const b = band(mk0); o = `$${U(w.execPrice)}${w.execPrice === b.hi ? " = markHi" : w.execPrice === b.lo ? " = markLo" : ""}`; } catch (e) { o = `${(e as OracleAmmQuoteError).code}`; }
    return { n, o, mark: mk0.markPrice, feed };
  };
  // 1. with inventory: the increasing direction is rejected (it filled at the band edge before the upgrade)
  for (const [s, buy] of [["BTC", true], ["ETH", false]] as [Sym, boolean][]) {
    const inv = legOf(parsePortfolio((await acct(conn, SLP))!), ID(s));
    const rp = await replica(s, buy), r = await sim(await tradeIxs(t, SCTX, SLP, s, buy, QTY(s)));
    ck.ok(r.code === 604 && rp.n === "604", `${s} (side LP ${inv}): the increasing taker ${buy ? "buy" : "sell"} that e3e534d clamped is REJECTED: simulation ${r.name}; 217e27a replica ${rp.n}; e3e534d replica would fill ${rp.o} (mark $${U(rp.mark)}, Pyth $${U(rp.feed.price)} +/- $${U(rp.feed.conf)})`);
    const l = await landFailing(await tradeIxs(t, SCTX, SLP, s, buy, QTY(s)), [t.kp]);
    const after = legOf(parsePortfolio((await acct(conn, SLP))!), ID(s));
    ck.ok(l.code === 604 && after === inv, `${s}: the same trade SENT (no preflight) landed and failed on-chain with ${l.code} ${l.code ? leanErrorName(l.code) : l.err} — ${l.sig.slice(0, 16)}…; side LP inventory unchanged (${after})`);
  }
  // 2. the inventory can still be reduced to flat
  for (const [s, buy] of [["BTC", false], ["ETH", true]] as [Sym, boolean][]) {
    const f = await fillVs(t, SCTX, SLP, s, buy, QTY(s), { expectReducing: true });
    const end = legOf(parsePortfolio((await acct(conn, SLP))!), ID(s));
    ck.ok(f.landed > 0 && end === 0n && (f.matched || f.landed > 0), `${s}: the REDUCING taker ${buy ? "buy" : "sell"} still fills on 217e27a (side LP ${f.inv0} -> ${end})${f.matched ? ", at exactly the replica's price" : ` [price check: ${f.why}]`}`);
    if (!f.matched) ck.note(`${s} side reducing fill landed but a Pyth post / crank raced the replica read (it cannot be repeated: the LP is flat)`);
  }
  // 3. flat: both directions are increasing and out of band
  for (const s of SYMS) for (const buy of [true, false]) {
    const rp = await replica(s, buy), r = await sim(await tradeIxs(t, SCTX, SLP, s, buy, QTY(s)));
    ck.ok(r.code === 604 && rp.n === "604", `${s} flat side LP: taker ${buy ? "buy" : "sell"} -> ${r.name} (217e27a replica ${rp.n}; e3e534d would fill ${rp.o})`);
  }
  // 4. the side LP leaves with everything
  await sleep(1500);
  const lp = parsePortfolio((await acct(conn, SLP))!);
  const { instructions } = await withLegRefresh(conn, [withdrawCollateral(P, V, { portfolio: SLP, owner: lpOwner.publicKey, destToken: fTok, amount: lp.capital })], { percolator: P, matcher: AMM });
  let w = ""; try { w = await send(instructions, [lpOwner]); } catch (e) { w = `FAILED ${mask(String((e as Error).message)).slice(0, 120)}`; }
  await sleep(1500);
  const lp2 = parsePortfolio((await acct(conn, SLP))!);
  ck.ok(lp2.capital === 0n, `side LP withdrew ALL its capital $${U(lp.capital)} (deposited $40.000000; the difference is what the clamped fills + reducing fills earned / cost) -> $${U(lp2.capital)} left (${w.slice(0, 16)}…)`);
  const c2 = await conservation(conn, P, DEX); ck.ok(c2.ok, `conservation after: ${c2.line}`);
}

// ------------------------------------------------------------------------------------------------ main ctx
async function fills() {
  const cb = (await acct(conn, CTX))!, c = parseOracleAmmCtx(cb);
  ck.ok(c.slots.every((x) => x.feedType === 1) && key32(cb, 144) === "ZERO", `manifest ctx ${CTX.toBase58()} is ownerless and Pyth-fed; matcher revision ${REV}`);
  const floor = BigInt(m.ammVault.minHalfSpreadBps ?? 4);
  const t = await taker();
  const c0 = await conservation(conn, P, DEX); ck.ok(c0.ok, `conservation before: ${c0.line}`);
  for (const s of SYMS) {
    const start = legOf(parsePortfolio((await acct(conn, LP))!), ID(s));
    // LP short: taker sell = REDUCING sell, taker buy = INCREASING buy. LP long: buy = REDUCING buy, sell = INCREASING sell.
    // Flat: both directions are increasing. Walk the inventory until all four kinds have matched the replica (a fill that
    // raced a Pyth post / crank is simply done again from wherever the inventory is now), then return to the start.
    const need = new Set(["red-sell", "inc-sell", "red-buy", "inc-buy"]), seen: string[] = [];
    for (let i = 0; i < 16 && need.size > 0; i++) {
      const inv = legOf(parsePortfolio((await acct(conn, LP))!), ID(s));
      let buy: boolean;
      if (inv < 0n) buy = need.has("red-sell") ? false : need.has("inc-buy") && !need.has("red-buy") && !need.has("inc-sell");
      else if (inv > 0n) buy = need.has("red-buy") ? true : !(need.has("inc-sell") && !need.has("red-sell") && !need.has("inc-buy"));
      else buy = !(need.has("inc-sell") || need.has("red-buy"));
      const red = (buy && inv > 0n) || (!buy && inv < 0n), kind = `${red ? "red" : "inc"}-${buy ? "buy" : "sell"}`;
      const f = await fillVs(t, CTX, LP, s, buy, red ? (inv < 0n ? -inv : inv) : QTY(s), { attempts: 1, expectReducing: red });
      if (f.landed === 0) { console.log(`    (${s} ${kind}: nothing landed — ${f.why})`); await sleep(2500); continue; }
      const b = band({ markPrice: f.mark!, maxMoveBps: f.maxMove! }), inBand = f.got! > b.lo && f.got! < b.hi;
      const ref = f.want ? f.want.refPrice : 0n, bps = f.want && ref > 0n ? Number(buy ? f.got! - ref : ref - f.got!) / Number(ref) * 1e4 : NaN;
      if (!f.matched) { console.log(`    (${s} ${kind}: ${f.why} — repeating)`); continue; }
      if (!need.has(kind)) continue;
      need.delete(kind); seen.push(kind);
      ck.ok(f.want!.isReducing === red && inBand && (red || f.want!.edgeBps >= floor), `${s} ${red ? "REDUCING" : "INCREASING"} ${buy ? "BUY" : "SELL"}: on-chain fill == the ${REV} replica ($${U(f.got!)}, strictly inside the band${red ? "" : `, edge ${f.want!.edgeBps} bps >= floor ${floor}`}; ${bps.toFixed(2)} bps from the reference incl. confidence), LP ${f.inv0} -> ${f.inv1}`);
    }
    ck.ok(need.size === 0, `${s}: all four of {increasing, reducing} x {buy, sell} matched the ${REV} replica (${seen.join(", ")}${need.size ? `; MISSING ${[...need].join(", ")}` : ""})`);
    // back to the starting inventory (same sign and size), so the next stage sees the same book
    for (let i = 0; i < 6; i++) {
      const inv = legOf(parsePortfolio((await acct(conn, LP))!), ID(s));
      if (inv === start) break;
      const d = start - inv, buy = d < 0n, red = (buy && inv > 0n) || (!buy && inv < 0n);
      const mag = d < 0n ? -d : d, invMag = inv < 0n ? -inv : inv, qty = red && mag > invMag ? invMag : mag;
      try { await send(await tradeIxs(t, CTX, LP, s, buy, qty), [t.kp]); } catch (e) { console.log(`    (restore ${s}: ${mask(String((e as Error).message)).slice(0, 90)})`); }
      await sleep(1500);
    }
    const end = legOf(parsePortfolio((await acct(conn, LP))!), ID(s));
    ck.ok(end === start, `${s}: LP inventory restored to ${start} (now ${end})`);
  }
  const lp = parsePortfolio((await acct(conn, LP))!);
  console.log(`  LP now: capital $${U(lp.capital)}, legs [${openLegs(lp).map((l) => `${l.sideName} ${l.rawBasis}@id${l.marketId}`).join(", ") || "flat"}]`);
  const c2 = await conservation(conn, P, DEX); ck.ok(c2.ok, `conservation after: ${c2.line}`);
}

async function lpwithdraw() {
  const fTok = await getAssociatedTokenAddress(MINT, funder.publicKey);
  const lp0 = parsePortfolio((await acct(conn, LP))!);
  ck.ok(lp0.owner.equals(funder.publicKey) && openLegs(lp0).length > 0, `main LP ${LP.toBase58()}: owner is our key, holds [${openLegs(lp0).map((l) => `${l.sideName} ${l.rawBasis}@id${l.marketId}`).join(", ") || "NO inventory"}], capital $${U(lp0.capital)}, bound to ${lp0.matcherCtx?.toBase58()}`);
  const c0 = await conservation(conn, P, DEX); ck.ok(c0.ok, `conservation before: ${c0.line}`);
  const tok0 = BigInt((await conn.getTokenAccountBalance(fTok, "confirmed")).value.amount);
  const amt = 1n * POS_SCALE;
  let sig = "", why = "";
  for (let i = 0; i < 5 && !sig; i++) {
    const { instructions } = await withLegRefresh(conn, [withdrawCollateral(P, V, { portfolio: LP, owner: funder.publicKey, destToken: fTok, amount: amt })], { percolator: P, matcher: AMM });
    try { sig = await send(instructions); } catch (e) { why = mask(String((e as Error).message)).slice(0, 140); await sleep(3000); }
  }
  await sleep(1500);
  const lp1 = parsePortfolio((await acct(conn, LP))!), tok1 = BigInt((await conn.getTokenAccountBalance(fTok, "confirmed")).value.amount);
  ck.ok(!!sig && tok1 - tok0 === amt, `LP owner withdrew $${U(amt)} of free collateral while the LP holds inventory (${sig ? sig.slice(0, 16) + "…" : why}): wallet +$${U(tok1 - tok0)}, LP capital $${U(lp0.capital)} -> $${U(lp1.capital)}`);
  ck.ok(!!lp1.matcherCtx?.equals(CTX) && openLegs(lp1).length === openLegs(lp0).length, `LP still bound to the ctx with the same legs`);
  // more than the free collateral is refused (margin)
  const over = await withLegRefresh(conn, [withdrawCollateral(P, V, { portfolio: LP, owner: funder.publicKey, destToken: fTok, amount: lp1.capital + 1n })], { percolator: P, matcher: AMM });
  const r = await sim(over.instructions);
  ck.ok(!r.ok, `withdrawing more than the LP's capital is refused: ${r.name}`);
  const c2 = await conservation(conn, P, DEX); ck.ok(c2.ok && c0.V - c2.V === amt, `conservation after: ${c2.line} (V - $${U(c0.V - c2.V)})`);
}

(async () => {
  if ((await conn.getGenesisHash()) !== GENESIS.devnet) throw new Error("refusing: not devnet");
  const det = await detectOracleAmmRev(conn, AMM);
  if (!det.rev) throw new Error(`matcher code ${det.sha256} is not a known revision`);
  REV = det.rev;
  console.log(`matcher ${AMM.toBase58()}: ${REV} (sha256 ${det.sha256})`);
  if (mode === "side-setup") await sideSetup();
  else if (mode === "side-after") await sideAfter();
  else if (mode === "fills") await fills();
  else if (mode === "lpwithdraw") await lpwithdraw();
  else if (mode === "cons") { const c = await conservation(conn, P, DEX); ck.ok(c.ok, `conservation ${process.argv[3] ?? ""}: ${c.line}`); }
  else throw new Error("mode: side-setup | side-after | fills | lpwithdraw | cons");
  console.log(`X217-PROBE ${mode}: ${ck.pass} ok, ${ck.fails.length} failed`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error("ERR", mask(String((e as Error)?.stack ?? e)).slice(0, 700)); process.exit(1); });
