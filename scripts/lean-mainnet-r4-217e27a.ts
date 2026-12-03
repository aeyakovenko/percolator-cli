/** Round 4 (no-admin, e3e534d) -> OracleAmmMatcher 217e27a: MATCHER-ONLY in-place upgrade. READ-ONLY script.
 *
 *  THIS SCRIPT NEVER SENDS A TRANSACTION AND NEVER DEPLOYS. It reads accounts and simulates. The deploy itself is ONE
 *  `solana program deploy` typed by the operator (printed by the preflight); this script is run before it and after it.
 *
 *  What 217e27a changes (percolator-lean #14, Percolator/OracleAmmMatcher.lean only): an inventory-INCREASING quote is
 *  no longer clamped onto the mark's maxMove band. ask > markHi, bid < markLo, min(mark, feed) <= confPad and
 *  ref <= ref * edge / 1e4 fail closed with 604 oracleDiverged. Reducing quotes, state updates, the ctx layout (1,744 B),
 *  instruction data, error codes and every other program are unchanged: percolator / oracle_adapter / reward_module
 *  built at 217e27a are byte-identical to e3e534d and are NOT deployed.
 *
 *  Modes
 *   (default) preflight   staged oracle_amm_matcher.so == the pinned 217e27a build; core / adapter / reward on-chain ==
 *                         e3e534d; the matcher on-chain is e3e534d (or already 217e27a), upgrade authority, programdata
 *                         capacity; the live ctx is ownerless + Pyth-fed with the manifest's params; V == SPL == sum;
 *                         per market: where the increasing quotes sit inside the band right now (headroom before 604);
 *                         simulated quotes == the client replica of the DEPLOYED revision; a simulated narrow-band
 *                         quote shows the clamp on the real ctx; writes a snapshot of the ctx
 *                         and LP bytes (--snapshot=<file>, default <manifest>.217e27a-snapshot.json); prints the command
 *   --verify              after the deploy: on-chain matcher code == the staged 217e27a ELF (sha256 over the ELF length,
 *                         rest of the programdata zero); the other three programs still e3e534d; ctx bytes vs the
 *                         snapshot (identical, or identical outside the adaptive vol / flow / last-quote state when
 *                         fills / Pyth moves happened in between); LP portfolio still bound to the ctx; simulated
 *                         quotes == the 217e27a replica on every market, both sides; the narrow-band simulation that
 *                         returned the band edge before now returns 604 (the one check besides the code hash that
 *                         tells the two binaries apart — in-band quotes are identical); V == SPL == sum
 *  Usage:  SOLANA_RPC_URL=... npx tsx scripts/lean-mainnet-r4-217e27a.ts [--verify] [--snapshot=<file>]
 *          mainnet, key from ~/.helius, masked:  SCRIPT=scripts/lean-mainnet-r4-217e27a.ts scripts/lean-r4-eth-mainnet-dry.sh [--verify]
 *          (run both from the same directory with the same --snapshot, or with none: the default path is next to the manifest)
 *  Env:    LEAN_MANIFEST (lean-mainnet-r4.json), FUNDER_PUBKEY (default: the public key of ~/.config/solana/id.json),
 *          STAGING (/home/ubuntu/build-tree/staging/217e27a), SOLANA_CLI (~/.local/agave-latest/bin/solana) */
import { errText } from "../src/lean/mask.js";
import { PublicKey, Transaction } from "@solana/web3.js";
import { createHash } from "crypto";
import * as fs from "fs";
import {
  TRADE_MODE, BPS_DEN, parseMarket, parsePortfolio, parseOracleAmmCtx, openLegs, leanErrorName, refreshLeg, oracleAmmQuoteIx,
  ORACLE_AMM_CODE, ORACLE_AMM_CTX_SIZE, oracleAmmQuote, readOracleFeed, OracleAmmQuoteError, type OracleAmmRev, type OracleAmmCtx,
} from "../src/lean/index.js";
import { HOME, U, mask, loadKp, makeConn, acct, readManifest, Checks, conservation, programCodeHash, sleep } from "./_r4-eth-lib.js";

const argv = process.argv.slice(2);
const VERIFY = argv.includes("--verify");
const env = (k: string, d: string) => (process.env[k] === undefined || process.env[k] === "" ? d : process.env[k]!);
const MANI_PATH = env("LEAN_MANIFEST", "lean-mainnet-r4.json");
if (!process.env.SOLANA_RPC_URL) throw new Error("set SOLANA_RPC_URL");
const conn = makeConn(process.env.SOLANA_RPC_URL);
const m = readManifest(MANI_PATH);
const O = process.env.FUNDER_PUBKEY ? new PublicKey(process.env.FUNDER_PUBKEY) : loadKp(env("FUNDER_KEYPAIR", `${HOME}/.config/solana/id.json`)).publicKey;
const STAGING = env("STAGING", "/home/ubuntu/build-tree/staging/217e27a");
const SOLANA = env("SOLANA_CLI", `${HOME}/.local/agave-latest/bin/solana`);
const SNAP = argv.find((a) => a.startsWith("--snapshot="))?.slice(11) ?? `${MANI_PATH}.217e27a-snapshot.json`;
const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex), ADP = new PublicKey(m.oracleAdapter), RWD = new PublicKey(m.rewardModule);
const AMM = new PublicKey(m.ammVault.matcherProgram), LP = new PublicKey(m.ammVault.lpPortfolio), CTX = new PublicKey(m.ammVault.ctx);
const SYMS = Object.keys(m.pythOracle?.markets ?? {}).filter((s) => m.markets?.[s]);
const MKT = (s: string) => new PublicKey(m.markets[s].market);
const ck = new Checks();
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const key32 = (b: Buffer, o: number) => { const s = b.subarray(o, o + 32); return s.every((x) => x === 0) ? "ZERO" : new PublicKey(s).toBase58(); };
const NEW = ORACLE_AMM_CODE["217e27a"], OLD = ORACLE_AMM_CODE.e3e534d;
/** e3e534d ELFs that STAY (the 217e27a build of each is byte-identical — tests/lean/oracle-amm.test.ts pins the matcher ELFs) */
const UNCHANGED = [
  { name: "percolator", id: P, len: 106_544, sha256: "0cd5124bcb5a9e1a1aa8b31ef53e3a6097eddef0bde96ebe3cb0e94a15d945e3" },
  { name: "oracle_adapter", id: ADP, len: 18_616, sha256: "819948679688d31ffafc77bd9f8e5bd56da04ec8bf1784948b20875ce7728522" },
  { name: "reward_module", id: RWD, len: 21_856, sha256: "2f184aec8fad54187d8e9535057706204a20803c74e56155c4966d28929d321e" },
] as const;
const big = (_: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);
/** the ctx without the per-market adaptive state and the last-quote scratch (those move with every fill / Pyth move) */
function stable(c: OracleAmmCtx): string {
  const { lastQuote: _lq, seq: _seq, quoteCount: _qc, slots, ...head } = c as any;   // seq / quote slots: written by every quote
  return JSON.stringify({ ...head, slots: slots.map(({ lastFeedPrice: _a, lastQuoteSlot: _b, volEwmaBps: _c, flowEwmaBiased: _d, lastAmmInv: _e, lastAmmSide: _f, ...rest }: any) => rest) }, big);
}
async function matcherState(): Promise<{ rev: OracleAmmRev | "unknown"; authority: string | null; capacity: number; sha: string }> {
  for (const rev of ["217e27a", "e3e534d"] as const) {
    const h = await programCodeHash(conn, AMM, ORACLE_AMM_CODE[rev].len);
    if (!h) throw new Error(`matcher ${AMM.toBase58()} is not an upgradeable program`);
    if (h.sha256 === ORACLE_AMM_CODE[rev].sha256 && h.restZero) return { rev, authority: h.authority, capacity: h.codeLen, sha: h.sha256 };
  }
  const h = (await programCodeHash(conn, AMM, NEW.len))!;
  return { rev: "unknown", authority: h.authority, capacity: h.codeLen, sha: h.sha256 };
}
async function pythReading(sl: { feedAccount: PublicKey; maxFeedAge: bigint; feedId: Buffer }) {
  const r = await conn.getAccountInfoAndContext(sl.feedAccount, "confirmed");
  if (!r.value) return null;
  try { return { ...readOracleFeed(1, Buffer.from(r.value.data), sl.maxFeedAge, { slot: BigInt(r.context.slot), unixTs: BigInt(Math.floor(Date.now() / 1000)) }, { feedId: sl.feedId }), err: null as string | null }; }
  catch (e) { return { price: 0n, conf: 0n, err: errText(e) }; }
}

/** simulated direct OracleAmmQuote (free, nothing is sent) on every market, both sides == the replica at `rev` */
async function quotes(rev: OracleAmmRev) {
  const c = parseOracleAmmCtx((await acct(conn, CTX))!);
  for (const s of SYMS) {
    const mk = parseMarket((await acct(conn, MKT(s)))!), sl = c.slots.find((x) => x.marketId === mk.marketId)!;
    let done = false, last = "";
    for (let attempt = 0; attempt < 12 && !done; attempt++) {
      const feed = await pythReading(sl);
      if (!feed || feed.err) { last = feed?.err ?? "no feed account"; await sleep(3000); continue; }
      const res: string[] = []; let okAll = true;
      for (const buy of [true, false]) {
        const ctxNow = parseOracleAmmCtx((await acct(conn, CTX))!), lpP = parsePortfolio((await acct(conn, LP))!), mkNow = parseMarket((await acct(conn, MKT(s)))!);
        const hasLeg = openLegs(lpP).some((l) => l.marketId === mk.marketId);
        const offer = { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: mk.marketId, maxQty: 1n, markPrice: mkNow.markPrice, maxMoveBps: mkNow.maxMoveBps };
        const tx = new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(...(hasLeg ? [refreshLeg(P, { dex: DEX, market: MKT(s), portfolio: LP })] : []), oracleAmmQuoteIx(AMM, { ctx: CTX, feed: sl.feedAccount, lpPortfolio: LP, seq: 5n, offer }));
        const r = await conn.simulateTransaction(tx, undefined, [CTX]);
        let want: bigint | number = 0n, kind = "";
        try { const w = oracleAmmQuote(ctxNow, lpP, { ...offer, feed, slot: BigInt(r.context.slot), rev }); want = w.execPrice; kind = w.isReducing ? "reducing" : `increasing, edge ${w.edgeBps} bps`; }
        catch (e) { if (e instanceof OracleAmmQuoteError) { want = e.code; kind = `replica rejects ${e.code}`; } else throw e; }
        if (r.value.err) {
          const ie = (r.value.err as any).InstructionError, code = ie && typeof ie[1] === "object" && "Custom" in ie[1] ? ie[1].Custom : null;
          if (typeof want === "number" && code === want) { res.push(`${buy ? "ask" : "bid"} REJECTED ${code} ${leanErrorName(code)} == replica`); continue; }
          okAll = false; last = `simulation ${JSON.stringify(r.value.err)} vs replica ${want} (a Pyth post / crank landed in between: retrying)`; break;
        }
        const got = parseOracleAmmCtx(Buffer.from(r.value.accounts![0]!.data[0], "base64")).lastQuote.execPrice;
        const ref = buy ? (mkNow.markPrice > feed.price ? mkNow.markPrice : feed.price) : (mkNow.markPrice < feed.price ? mkNow.markPrice : feed.price);
        res.push(`${buy ? "ask" : "bid"} $${U(got)} = ${(Number(buy ? got - ref : ref - got) / Number(ref) * 1e4).toFixed(2)} bps ${buy ? "above max" : "below min"}(mark $${U(mkNow.markPrice)}, Pyth $${U(feed.price)}) [${kind}]`);
        if (got !== want) { okAll = false; last = `on-chain ${got} != replica ${want} (a Pyth post / crank landed in between: retrying)`; break; }
      }
      if (okAll) { done = true; ck.ok(true, `${s}: simulated quote == the ${rev} replica: ${res.join("; ")}`); } else await sleep(2500);
    }
    if (!done) ck.ok(false, `${s}: simulated quote == the ${rev} replica (${last}) — are the keepers posting Pyth updates?`);
  }
}

/** where the vault's INCREASING quotes sit inside the mark's maxMove band right now, and how far the Pyth price may run
 *  ahead of the mark before 217e27a rejects (604) what e3e534d clamped */
async function headroom() {
  const c = parseOracleAmmCtx((await acct(conn, CTX))!), lpP = parsePortfolio((await acct(conn, LP))!);
  for (const s of SYMS) {
    const mk = parseMarket((await acct(conn, MKT(s)))!), sl = c.slots.find((x) => x.marketId === mk.marketId)!;
    const feed = await pythReading(sl);
    if (!feed || feed.err) { ck.note(`${s}: Pyth account not readable / stale (${feed?.err ?? "missing"}) — the vault is failing closed right now (300), headroom not computed`); continue; }
    const gapBps = Number(feed.price > mk.markPrice ? feed.price - mk.markPrice : mk.markPrice - feed.price) / Number(mk.markPrice) * 1e4;
    const qIn = (buy: boolean, price: bigint, rev: OracleAmmRev) => oracleAmmQuote(c, lpP, { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: mk.marketId, maxQty: 1n, markPrice: mk.markPrice, maxMoveBps: mk.maxMoveBps, feed: { price, conf: feed.conf }, rev });
    const out: string[] = [];
    for (const buy of [true, false]) {
      let now = ""; try { const w = qIn(buy, feed.price, "217e27a"); now = w.isReducing ? "reducing (unchanged by 217e27a)" : `edge ${w.edgeBps} bps`; } catch (e) { now = `REJECTED ${(e as OracleAmmQuoteError).code}`; }
      // smallest feed-vs-mark gap (feed ahead of the mark on the taker's side) at which 217e27a rejects an increasing fill
      let lim = -1;
      for (let g = 0; g <= Number(mk.maxMoveBps); g++) {
        const px = buy ? mk.markPrice + (mk.markPrice * BigInt(g)) / BPS_DEN : mk.markPrice - (mk.markPrice * BigInt(g)) / BPS_DEN;
        try { if (qIn(buy, px, "217e27a").isReducing) { lim = -2; break; } } catch (e) { if ((e as OracleAmmQuoteError).code === 604) { lim = g; break; } }
      }
      out.push(`${buy ? "taker buy" : "taker sell"}: ${now}; ${lim === -2 ? "reducing side — no change" : lim < 0 ? `no 604 up to a ${mk.maxMoveBps} bps gap` : `604 once Pyth is >= ${lim} bps ${buy ? "above" : "below"} the mark (e3e534d: filled at the band edge up to ~${mk.maxMoveBps} bps)`}`);
    }
    console.log(`  ${s}: mark $${U(mk.markPrice)} Pyth $${U(feed.price)} +/- $${U(feed.conf)} (gap ${gapBps.toFixed(2)} bps, band +/- ${mk.maxMoveBps} bps) | ${out.join(" | ")}`);
    // the same threshold over the whole state space the FROZEN params allow: adaptive pads at their caps (vol, toxic flow,
    // inventory one fill below maxInv -> skew + impact + quad) and the Pyth confidence anywhere up to the slot's maxConfBps
    const sat = (buy: boolean, confBps: bigint) => {
      const side = buy ? 2 : 1, inv = sl.maxInvQty > 1n ? sl.maxInvQty - 1n : 0n;       // AMM short when takers buy, long when they sell
      const c2 = { ...c, slots: c.slots.map((x) => (x.marketId === mk.marketId ? { ...x, volEwmaBps: 10_000n, flowEwmaBiased: buy ? 2_000_000n : 0n, lastAmmInv: inv, lastAmmSide: side, lastFeedPrice: mk.markPrice, lastQuoteSlot: 1n } : x)) } as OracleAmmCtx;
      const lp2 = { capital: 1n << 60n, totalLockedMm: 0n, matcherCtx: CTX, legs: inv > 0n ? [{ index: 0, side, sideName: buy ? "short" : "long", marketId: mk.marketId, market: MKT(s), rawBasis: inv, entryK: 0n, posPnl: 0n, cachedMm: 0n, cachedIm: 0n, lastRefreshSlot: 0n, lockedMm: 0n }] : [] } as any;
      let edge = -1n;
      for (let g = 0; g <= Number(mk.maxMoveBps); g++) {
        const px = buy ? mk.markPrice + (mk.markPrice * BigInt(g)) / BPS_DEN : mk.markPrice - (mk.markPrice * BigInt(g)) / BPS_DEN;
        try { const w = oracleAmmQuote(c2, lp2, { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: mk.marketId, maxQty: 1n, markPrice: mk.markPrice, maxMoveBps: mk.maxMoveBps, feed: { price: px, conf: (px * confBps) / BPS_DEN }, slot: 1n, rev: "217e27a" }); if (g === 0) edge = w.edgeBps; }
        catch (e) { if ((e as OracleAmmQuoteError).code === 604) return { g, edge }; throw e; }
      }
      return { g: -1, edge };
    };
    const nowConf = (feed.conf * BPS_DEN) / feed.price, rows: string[] = [];
    for (const confBps of [nowConf, 20n, sl.maxConfBps]) for (const buy of [true, false]) {
      const r = sat(buy, confBps);
      rows.push(`conf ${confBps} bps ${buy ? "buy" : "sell"}: ${r.g === 0 ? "604 ALREADY AT ZERO GAP" : r.g < 0 ? "never" : `604 from a ${r.g} bps gap`}${r.edge >= 0n ? ` (edge ${r.edge} bps at zero gap)` : ""}`);
    }
    console.log(`    ${s} WORST CASE (every adaptive pad at its cap, inventory at maxInv): ${rows.join("; ")}`);
  }
}

/** Behavioural check on the REAL ctx that tells the two binaries apart with nothing sent: a direct OracleAmmQuote takes
 *  the mark and maxMoveBps from its instruction data, so simulate an INCREASING quote with the real mark and a NARROW
 *  band chosen so that  ref <= band edge < ref +/- edge.  e3e534d answers with the band edge (the clamp), 217e27a with 604. */
async function discriminator(rev: OracleAmmRev) {
  const c = parseOracleAmmCtx((await acct(conn, CTX))!);
  for (const s of SYMS) {
    const mk0 = parseMarket((await acct(conn, MKT(s)))!), sl = c.slots.find((x) => x.marketId === mk0.marketId)!;
    let done = false, last = "";
    for (let attempt = 0; attempt < 10 && !done; attempt++) {
      const feed = await pythReading(sl);
      if (!feed || feed.err) { last = feed?.err ?? "no feed account"; await sleep(3000); continue; }
      const ctxNow = parseOracleAmmCtx((await acct(conn, CTX))!), lpP = parsePortfolio((await acct(conn, LP))!), mkNow = parseMarket((await acct(conn, MKT(s)))!);
      const leg = openLegs(lpP).find((l) => l.marketId === mkNow.marketId), buy = !leg || leg.sideName === "short";   // the increasing direction
      const r0 = await conn.getSlot("confirmed");
      let pick: { mm: bigint; edge: bigint; clamp: bigint } | null = null;
      for (let mm = 1n; mm <= mkNow.maxMoveBps && !pick; mm++) {
        const args = { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: mkNow.marketId, maxQty: 1n, markPrice: mkNow.markPrice, maxMoveBps: mm, feed, slot: BigInt(r0) };
        const d = (mkNow.markPrice * mm) / BPS_DEN, edgePx = buy ? mkNow.markPrice + d : mkNow.markPrice - d;
        let o: bigint | null = null, n: number | null = null;
        try { o = oracleAmmQuote(ctxNow, lpP, { ...args, rev: "e3e534d" }).execPrice; } catch { o = null; }
        try { oracleAmmQuote(ctxNow, lpP, { ...args, rev: "217e27a" }); } catch (e) { n = (e as OracleAmmQuoteError).code; }
        if (o === edgePx && n === 604) pick = { mm, edge: 0n, clamp: edgePx };
      }
      if (!pick) { last = "no band width gives ref <= edge < ref +/- edge right now"; await sleep(2500); continue; }
      const offer = { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: mkNow.marketId, maxQty: 1n, markPrice: mkNow.markPrice, maxMoveBps: pick.mm };
      const tx = new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(...(leg ? [refreshLeg(P, { dex: DEX, market: MKT(s), portfolio: LP })] : []), oracleAmmQuoteIx(AMM, { ctx: CTX, feed: sl.feedAccount, lpPortfolio: LP, seq: 5n, offer }));
      const r = await conn.simulateTransaction(tx, undefined, [CTX]);
      const ie = (r.value.err as any)?.InstructionError, code = ie && typeof ie[1] === "object" && "Custom" in ie[1] ? ie[1].Custom : null;
      const got = r.value.err ? null : parseOracleAmmCtx(Buffer.from(r.value.accounts![0]!.data[0], "base64")).lastQuote.execPrice;
      const what = `${s}: simulated increasing ${buy ? "ask" : "bid"} with the real mark $${U(mkNow.markPrice)} and a ${pick.mm} bps band (edge $${U(pick.clamp)}; ref <= edge < ref ${buy ? "+" : "-"} spread)`;
      if (rev === "217e27a") { if (code === 604) { done = true; ck.ok(true, `${what} -> REJECTED 604 ${leanErrorName(604)}: the deployed code fails closed (e3e534d answered $${U(pick.clamp)}, the band edge)`); } else last = `expected 604, got ${got !== null ? `$${U(got)}` : JSON.stringify(r.value.err)}`; }
      else if (got === pick.clamp) { done = true; ck.ok(true, `${what} -> $${U(got)} = the band edge: the deployed e3e534d code CLAMPS (217e27a will answer 604 to this exact simulation)`); }
      else last = `expected the band edge $${U(pick.clamp)}, got ${got !== null ? `$${U(got)}` : JSON.stringify(r.value.err)}`;
      if (!done) await sleep(2500);
    }
    if (!done) ck.ok(false, `${s}: clamp-vs-604 simulation on the real ctx (${last})`);
  }
}

(async () => {
  const genesis = await conn.getGenesisHash();
  const cluster = genesis === "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" ? "mainnet-beta" : genesis === "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" ? "devnet" : genesis;
  console.log(`OracleAmmMatcher 217e27a ${VERIFY ? "post-deploy VERIFY" : "PREFLIGHT"} (read-only; ${cluster}); manifest ${MANI_PATH.replace(/^.*\/(mirror[^/]*)\//, "<$1>/")}`);
  console.log(`  matcher ${AMM.toBase58()} ctx ${CTX.toBase58()} LP ${LP.toBase58()}`);

  // ---- staged ELF
  let stagedOk = false;
  try { const b = fs.readFileSync(`${STAGING}/oracle_amm_matcher.so`); stagedOk = sha(b) === NEW.sha256 && b.length === NEW.len; ck.ok(stagedOk, `staged ${STAGING}/oracle_amm_matcher.so: ${b.length} B sha256 ${sha(b)} == the pinned 217e27a build`); }
  catch { ck.ok(false, `staged ${STAGING}/oracle_amm_matcher.so is readable`); }
  for (const u of UNCHANGED) {
    try { const b = fs.readFileSync(`${STAGING}/${u.name}.so`); ck.ok(sha(b) === u.sha256 && b.length === u.len, `staged ${u.name}.so at 217e27a is byte-identical to e3e534d (${b.length} B ${sha(b).slice(0, 16)}…) — NOT deployed`); }
    catch { ck.note(`staged ${STAGING}/${u.name}.so not readable (only needed to show it is unchanged)`); }
    const h = await programCodeHash(conn, u.id, u.len);
    ck.ok(!!h && h.sha256 === u.sha256 && h.restZero, `${u.name} ${u.id.toBase58()}: on-chain code is e3e534d (${h?.sha256.slice(0, 16)}…), untouched by this upgrade`);
  }

  // ---- matcher program
  const st = await matcherState();
  if (VERIFY) ck.ok(st.rev === "217e27a", `matcher on-chain code sha256 ${st.sha} == staged 217e27a ELF (${NEW.len} B, remaining ${st.capacity - NEW.len} B of programdata are zero)`);
  else ck.ok(st.rev !== "unknown", `matcher on-chain code is ${st.rev === "217e27a" ? "ALREADY 217e27a" : st.rev === "e3e534d" ? `e3e534d (${OLD.len} B, sha256 ${st.sha.slice(0, 16)}…)` : `UNKNOWN (sha256 ${st.sha})`}`);
  ck.ok(st.authority === O.toBase58(), `matcher upgrade authority ${st.authority} == ${O.toBase58()} (the only key left; it is kept)`);
  if (st.capacity >= NEW.len) console.log(`  programdata capacity ${st.capacity} B >= ${NEW.len} B (no extend needed)`);
  else ck.ok(false, `programdata capacity ${st.capacity} B < ${NEW.len} B: run \`solana program extend ${AMM.toBase58()} ${NEW.len - st.capacity}\` first`);
  const rev: OracleAmmRev = st.rev === "unknown" ? "e3e534d" : st.rev;

  // ---- ctx + LP
  const cb = (await acct(conn, CTX))!, lb = (await acct(conn, LP))!;
  const info = await conn.getAccountInfo(CTX, "confirmed");
  const c = parseOracleAmmCtx(cb), lpP = parsePortfolio(lb), a = m.ammVault;
  ck.ok(!!info && info.owner.equals(AMM) && cb.length === ORACLE_AMM_CTX_SIZE && c.layout === "b8208ca", `ctx: owned by the matcher program, ${cb.length} B (the b8208ca layout — 217e27a reads the same offsets)`);
  ck.ok(key32(cb, 144) === "ZERO" && c.slots.every((x) => x.feedType === 1) && !c.paused, `ctx: ownerless (bytes 144..176 zero), every slot Pyth-fed, not paused`);
  const have = [c.baseSpreadBps, c.reduceSpreadBps, c.maxSkewBps, c.impactBps, c.crossBetaBps, c.quadImpactBps, c.toxicFlowMaxBps, c.volMultBps, c.basisSurchargeBps, c.ewmaDecaySlots, c.confMultBps, c.maxUtilBps].map((x) => BigInt(x)).join("/");
  const want = [a.baseSpreadBps, a.reduceSpreadBps, a.maxSkewBps, a.impactBps, a.crossBetaBps, a.quadImpactBps, a.toxicFlowMaxBps, a.volMultBps, a.basisSurchargeBps, a.ewmaDecaySlots, a.confMultBps, a.maxUtilBps].map((x: any) => BigInt(x)).join("/");
  ck.ok(have === want, `ctx params == manifest (base/reduce/skew/impact/cross/quad/toxic/vol/basis/decay/conf/util = ${have})`);
  ck.ok(!!lpP.matcherCtx?.equals(CTX), `LP ${LP.toBase58()} is bound to the ctx; capital $${U(lpP.capital)}, legs [${openLegs(lpP).map((l) => `${l.sideName} ${l.rawBasis}@id${l.marketId}`).join(", ") || "flat"}]`);

  // ---- snapshot / compare
  if (!VERIFY) {
    fs.writeFileSync(SNAP, JSON.stringify({ takenAt: new Date().toISOString(), cluster, matcherRev: st.rev, matcherSha256: st.sha, ctx: CTX.toBase58(), ctxSha256: sha(cb), ctxBase64: cb.toString("base64"), lp: LP.toBase58(), lpSha256: sha(lb), lpBase64: lb.toString("base64") }, null, 1));
    console.log(`  snapshot of the ctx (sha256 ${sha(cb).slice(0, 16)}…) and LP (sha256 ${sha(lb).slice(0, 16)}…) bytes -> ${SNAP.replace(/^.*\/(mirror[^/]*)\//, "<$1>/")}`);
  } else if (fs.existsSync(SNAP)) {
    const sn = JSON.parse(fs.readFileSync(SNAP, "utf8")), cb0 = Buffer.from(sn.ctxBase64, "base64"), lb0 = Buffer.from(sn.lpBase64, "base64");
    if (cb0.equals(cb)) ck.ok(true, `ctx bytes are IDENTICAL to the pre-deploy snapshot of ${sn.takenAt} (sha256 ${sha(cb)})`);
    else {
      const diff: number[] = []; for (let i = 0; i < cb.length; i++) if (cb[i] !== cb0[i]) diff.push(i);
      ck.ok(stable(parseOracleAmmCtx(cb0)) === stable(c), `ctx differs from the snapshot of ${sn.takenAt} ONLY in the adaptive state / last-quote scratch (${diff.length} bytes at offsets ${diff.slice(0, 12).join(",")}${diff.length > 12 ? ",…" : ""}: fills or Pyth moves since then); every parameter, cap, feed binding and the allowlist are identical`);
    }
    if (lb0.equals(lb)) ck.ok(true, `LP portfolio bytes are IDENTICAL to the snapshot`);
    else { const l0 = parsePortfolio(lb0); ck.note(`LP portfolio changed since the snapshot (fills / refreshes): capital $${U(l0.capital)} -> $${U(lpP.capital)}, legs [${openLegs(l0).map((l) => `${l.sideName} ${l.rawBasis}@id${l.marketId}`).join(", ") || "flat"}] -> [${openLegs(lpP).map((l) => `${l.sideName} ${l.rawBasis}@id${l.marketId}`).join(", ") || "flat"}]`); }
  } else ck.note(`no pre-deploy snapshot at ${SNAP}: ctx byte comparison skipped (run the preflight before the deploy)`);

  const cons = await conservation(conn, P, DEX); ck.ok(cons.ok, `V == SPL == C+I+R+S+Rew: ${cons.line}`);
  console.log("\n[quotes]");
  await headroom();
  await quotes(rev);
  await discriminator(rev);

  if (!VERIFY && st.rev === "e3e534d" && stagedOk) {
    console.log(`\nDEPLOY (matcher only; the operator runs it — this script does not):`);
    console.log(`  ${SOLANA.replace(HOME, "~")} program deploy ${STAGING}/oracle_amm_matcher.so --program-id ${AMM.toBase58()} --upgrade-authority ~/.config/solana/id.json -k ~/.config/solana/id.json -u "$RPC" --use-rpc`);
    console.log(`  (RPC = the ${cluster} URL this script ran with, e.g. the Helius URL built from ~/.helius; re-run this preflight right before deploying)`);
    console.log(`  then the same wrapper / env as this run with --verify (same --snapshot path: ${SNAP.replace(/^.*\/(mirror[^/]*)\//, "<$1>/")})`);
  }
  console.log(`\nR4-217E27A ${VERIFY ? "VERIFY" : "PREFLIGHT"}: ${ck.pass} ok, ${ck.fails.length} failed`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error("ERR", mask(String((e as Error)?.stack ?? e)).slice(0, 900)); process.exit(1); });
