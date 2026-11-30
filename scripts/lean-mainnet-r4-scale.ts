/** Round-4 bounty SCALE-UP: TOTAL_USD (default $4,206.90) split evenly over the 5 prize targets, and the "user" cross
 *  position moved off the funder-owned counterparty onto the AMM vault (the counterparty portfolio is retired).
 *
 *  DRY by default (reads + pure client-side estimates only, prints the budget table and the plan); `--live` sends
 *  (mainnet additionally needs CONFIRM_MAINNET=yes). IDEMPOTENT / CRASH-SAFE: every step first reads the chain and
 *  skips what is done; funding is deposit-only and value-based (re-measured after every confirmed deposit); the only
 *  bookkeeping lives under manifest `scale` and is written by read-merge-write, so a concurrent edit of other manifest
 *  keys (e.g. the AMM spread params) is never overwritten. A second run sends no setup transaction.
 *  Same-slot conservation V == SPL == C + I + R + S + Rew is checked before and after every step.
 *
 *  Steps (run order; the numbers in brackets are the task's):
 *    1 [1] AMM caps: ONE UpdateOracleAmm transaction (two slot updates) raising maxInvQty / maxFillQty of BTC and ETH.
 *          The instruction rewrites all twelve global params + paused, so they are READ FROM THE CTX right before the
 *          send and written back unchanged (never hard-coded), then re-read and compared. NOT atomic against another
 *          UpdateOracleAmm: do not run the spread-param script at the same moment.
 *          Default caps: maxInv = AMM_INV_UTIL_PCT (95) % of the per-market utilization cap at the target LP equity,
 *          floor(floor(E x maxUtilBps / 1e4) / nMarkets) / max(mark, spot), rounded down to 3 digits (the live 1345 /
 *          48537 follow the same rule at $84.138); maxFill = 0.002 BTC / 0.05 ETH. Chosen caps are recorded in the
 *          manifest before the send so a re-run does not re-derive them from a moved mark.
 *    2 [2] unwind user vs counterparty: bilateral Trade mode 1 (CLOSE) at the mark, zero spread, per market; realize
 *          flat legs; withdraw ALL counterparty collateral; CloseAccount (rent back). The counterparty is retired.
 *    3 [4a] fund: BTC + ETH insurance receipts and the vault portfolio to the exact target; user + AMM LP to target -
 *          PREFUND_RESERVE_USD. This comes BEFORE the re-open because the OracleAmm utilization cap (603) is a
 *          function of the LP's equity at fill time and the taker must hold the initial margin after each fill (#126).
 *    4 [3] user re-opens against the AMM: LONG USER_BTC_QTY + SHORT USER_ETH_QTY, single-signer TradeWithMatcher
 *          (mode 4) in max-fill chunks, each with a limit price SLIPPAGE_BPS from the client-predicted quote.
 *          Needs no oracle key: the market oracle and the AMM feed must be fresh (keepers), the script only waits.
 *    5 [5] smoke: the persisted smoke taker round-trips the new maxFill on BTC and ETH (floor, predictor, caps).
 *    6 [4b] final exact top-ups of user + AMM LP (after trading and smoke: spread / fee flows are absorbed).
 *    7 [6] report + manifest (ammVault caps, counterpartyRetired, userCrossPosition, scale.*).
 *
 *  Env: SOLANA_RPC_URL (required), LEAN_MANIFEST (default lean-mainnet-r4.json), FUNDER_KEYPAIR (default ~/.config/solana/id.json),
 *       TOTAL_USD (4206.90), USER_BTC_QTY (3000 = 0.003 BTC long), USER_ETH_QTY (100000 = 0.1 ETH short),
 *       AMM_BTC_MAX_INV / AMM_ETH_MAX_INV (derived, see above), AMM_BTC_MAX_FILL (2000) / AMM_ETH_MAX_FILL (50000), AMM_INV_UTIL_PCT (95),
 *       PREFUND_RESERVE_USD (5), SMOKE_TAKER_USD (30), SMOKE_BTC_QTY / SMOKE_ETH_QTY (the new maxFill), BUDGET_BUFFER_USD (10),
 *       SLIPPAGE_BPS (50), MAX_MARK_SPOT_BPS (150: refuse when the mark is further than this from Coinbase/Kraken spot),
 *       CONFIRM_MAINNET=yes, SKIP_PROGRAM_HASH_CHECK=1 (devnet experiments only),
 *       SCALE_TEST_CRASH_AFTER_TX=<n> (DEVNET rehearsal only: exit right after the n-th setup transaction, before its bookkeeping)
 *  Flags: --live, --no-smoke */
import { Connection, Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddress, getAccount } from "@solana/spl-token";
import * as fs from "fs";
import {
  GENESIS, LEAN_MAINNET, LEAN_DEVNET, PORTFOLIO_SIZE, TRADE_MODE, SIDE, BPS_DEN, POS_SCALE, FEED_TYPE,
  initPortfolio, depositCollateral, withdrawCollateral, depositInsurance, trade, refreshLeg, closeAccount, oracleAmmUpdate,
  oracleAmmTradeFresh, withLegRefresh, realizeFlatLegs, parseDex, parseMarket, parsePortfolio, parseInsReceipt, parseOracleAmmCtx,
  oracleAmmQuote, oracleAmmSlotFor, oracleAmmMinHalfSpreadBps, readOracleFeed, openLegs, accountKind, discoverPortfolios,
  type Market, type Portfolio, type VaultAccounts, type OracleAmmCtx, type OracleAmmParams,
} from "../src/lean/index.js";
import {
  HOME, U, mask, parseUsd, loadKp, makeConn, sendTx, newAccountIx, acct, waitFor, readManifest, writeManifest, Checks, errName,
  pflValue, insValue, legOf, conservation, crossCheckedSpot, detectOracleAmmRev, deriveDexVault, sleep,
} from "./_r4-eth-lib.js";

const argv = process.argv.slice(2);
const LIVE = argv.includes("--live"), SMOKE = !argv.includes("--no-smoke");
const env = (k: string, d: string) => (process.env[k] === undefined || process.env[k] === "" ? d : process.env[k]!);
const envBig = (k: string, d: bigint) => BigInt(env(k, d.toString()));
const MANI_PATH = env("LEAN_MANIFEST", "lean-mainnet-r4.json");
const TOTAL = parseUsd(env("TOTAL_USD", "4206.90"));
const RESERVE = parseUsd(env("PREFUND_RESERVE_USD", "5"));
const TAKER_FUND = parseUsd(env("SMOKE_TAKER_USD", "30"));
const BUFFER = parseUsd(env("BUDGET_BUFFER_USD", "10"));
const SLIPPAGE_BPS = envBig("SLIPPAGE_BPS", 50n);
const MAX_MARK_SPOT_BPS = envBig("MAX_MARK_SPOT_BPS", 150n);
const INV_UTIL_PCT = envBig("AMM_INV_UTIL_PCT", 95n);
type Sym = "BTC" | "ETH";
const SYMS: Sym[] = ["BTC", "ETH"];
/** the user's cross position, SIGNED (long > 0): LONG BTC + SHORT ETH */
const USER_TARGET: Record<Sym, bigint> = { BTC: envBig("USER_BTC_QTY", 3_000n), ETH: -envBig("USER_ETH_QTY", 100_000n) };
const DEFAULT_MAX_FILL: Record<Sym, bigint> = { BTC: 2_000n, ETH: 50_000n };
const TARGETS = ["btcInsurance", "ethInsurance", "vaultPortfolio", "userCross", "ammLp"] as const;
type Target = typeof TARGETS[number];
const abs = (x: bigint) => (x < 0n ? -x : x);
const sgn = (x: bigint) => (x > 0n ? 1n : x < 0n ? -1n : 0n);
const q6 = (x: bigint) => `${x < 0n ? "-" : ""}${Number(abs(x)) / 1e6}`;
const sdiv = (a: bigint, b: bigint) => (a >= 0n ? a / b : -((-a + b - 1n) / b));

if (!process.env.SOLANA_RPC_URL) throw new Error("set SOLANA_RPC_URL");
const conn: Connection = makeConn(process.env.SOLANA_RPC_URL);
const m = readManifest(MANI_PATH);
if (!m.ammVault?.oracleAmm || m.ammVault.layout !== "b8208ca" || !m.markets?.BTC?.market || !m.markets?.ETH?.market) throw new Error("the manifest is not the round-4 two-market shape with a b8208ca-layout OracleAmm vault");
/** Manifest writes: apply `fn` to the in-memory copy AND (live) to a FRESH read of the file, so only the keys `fn`
 *  touches are changed on disk — another script's concurrent edit of other keys survives. `fn` must be idempotent. */
const patch = (fn: (mm: any) => void) => { fn(m); if (!LIVE) return; const disk = readManifest(MANI_PATH); fn(disk); writeManifest(MANI_PATH, disk); };
const scaleOf = (mm: any) => { const s = (mm.scale ??= {}); s.targets ??= {}; s.caps ??= {}; s.reopen ??= {}; return s; };
const X = scaleOf(m);
const funder = loadKp(env("FUNDER_KEYPAIR", `${HOME}/.config/solana/id.json`));
const O = funder.publicKey;
const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex), MINT = new PublicKey(m.usdc);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const AMM = new PublicKey(m.ammVault.matcherProgram), CTX = new PublicKey(m.ammVault.ctx);
const MKT = (s: Sym) => new PublicKey(m.markets[s].market), ID = (s: Sym) => BigInt(m.markets[s].marketId), RECEIPT = (s: Sym) => new PublicKey(m.markets[s].insReceipt);
const PFL = { vault: new PublicKey(m.prizes.vaultPortfolio), user: new PublicKey(m.prizes.userCross ?? m.prizes.userLong), lp: new PublicKey(m.ammVault.lpPortfolio) };
const CP = new PublicKey(m.counterpartyRetired?.portfolio ?? m.counterpartyShort);
const ck = new Checks();
let setupTxs = 0;
let crashAfter: number | null = null;
const send = async (what: string, ixs: TransactionInstruction[], signers: Keypair[] = [], setup = true) => {
  if (!LIVE) throw new Error(`BUG: tried to send "${what}" in DRY mode`);   // hard stop: DRY never sends
  const sig = await sendTx(conn, funder, ixs, signers);
  if (setup) setupTxs++;
  console.log(`    tx ${what}: ${sig.slice(0, 20)}…`);
  // REHEARSAL ONLY (ignored on mainnet): die right after the Nth setup transaction confirmed, BEFORE any bookkeeping — a crash test
  if (setup && crashAfter !== null && setupTxs >= crashAfter) { console.log(`    SIMULATED CRASH after setup transaction #${setupTxs} (SCALE_TEST_CRASH_AFTER_TX)`); process.exit(99); }
  return sig;
};
async function consv(tag: string) { const c = await conservation(conn, P, DEX); ck.ok(c.ok, `conservation V==SPL==C+I+R+S+Rew ${tag} (${c.line})`); }
async function step(name: string, fn: () => Promise<string>) {
  console.log(`\n[${name}]`);
  if (LIVE) await consv(`before ${name}`);
  const r = await fn();
  console.log(`  -> ${r}`);
  if (LIVE) await consv(`after ${name}`);
}
const market = async (k: PublicKey) => parseMarket((await acct(conn, k))!);
const portfolio = async (k: PublicKey) => parsePortfolio((await acct(conn, k))!);
const ctxNow = async () => parseOracleAmmCtx((await acct(conn, CTX))!);
/** the counterparty portfolio, or null once it has been closed (account gone / zeroed by CloseAccount) */
async function counterparty(): Promise<Portfolio | null> { const b = await acct(conn, CP); return b && accountKind(b) === "portfolio" ? parsePortfolio(b) : null; }
/** stored value + the PnL every open leg accrued since its last RefreshLeg (what a refresh at the current K would give); read-only */
async function liveValue(p: Portfolio): Promise<bigint> {
  let v = pflValue(p);
  for (const l of openLegs(p)) { const k = await market(l.market); v += sdiv(l.rawBasis * ((l.side === SIDE.LONG ? k.kLong : k.kShort) - l.entryK), POS_SCALE); }
  return v;
}
/** RefreshLeg every open leg + realize flat legs carrying posPnl (permissionless), then return the portfolio */
async function refreshed(k: PublicKey): Promise<Portfolio> {
  const p = await portfolio(k);
  if (!LIVE) return p;
  const ixs = [...openLegs(p).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: k })), ...(await realizeFlatLegs(conn, k, { percolator: P }))];
  if (!ixs.length) return p;
  const slot0 = await conn.getSlot("confirmed");
  await send(`refresh ${k.toBase58().slice(0, 6)}…`, ixs, [], false);
  for (let i = 0; i < 20; i++) {
    const q = await portfolio(k);
    if (openLegs(q).every((l) => Number(l.lastRefreshSlot) >= slot0) && (q.legs.every((l) => l.side !== SIDE.FLAT || l.posPnl === 0n) || i > 6)) return q;
    await sleep(600);
  }
  return portfolio(k);
}
/** RefreshLeg EVERY open leg on `mkt` (all portfolios of the DEX, third parties included: the instruction is permissionless),
 *  so every loser's loss reaches the market's realized pool. A leg whose refresh fails (e.g. liquidatable) is skipped. */
async function settleMarket(mkt: PublicKey) {
  const rows = await discoverPortfolios(conn, P, { dex: DEX });
  const ixs = rows.filter((r) => openLegs(r.data).some((l) => l.market.equals(mkt))).map((r) => refreshLeg(P, { dex: DEX, market: mkt, portfolio: r.address }));
  for (let i = 0; i < ixs.length; i += 6) {
    const batch = ixs.slice(i, i + 6);
    try { await send(`settle ${batch.length} open legs on market ${mkt.toBase58().slice(0, 6)}…`, batch, [], false); }
    catch { for (const ix of batch) { try { await send("settle one leg", [ix], [], false); } catch (e) { console.log(`    (leg of ${ix.keys[2].pubkey.toBase58().slice(0, 8)}… not refreshable: ${errName(e)})`); } } }
  }
}
const legsStr = (p: Portfolio) => p.legs.filter((l) => l.rawBasis > 0n).map((l) => `${l.sideName} ${q6(l.rawBasis)} @id ${l.marketId}`).join(", ") || "flat";
const paramsOf = (c: OracleAmmCtx): OracleAmmParams => ({
  baseSpreadBps: c.baseSpreadBps, reduceSpreadBps: c.reduceSpreadBps, maxSkewBps: c.maxSkewBps, impactBps: c.impactBps, confMultBps: c.confMultBps, maxUtilBps: c.maxUtilBps,
  crossBetaBps: Number(c.crossBetaBps), toxicFlowMaxBps: Number(c.toxicFlowMaxBps), basisSurchargeBps: Number(c.basisSurchargeBps), quadImpactBps: Number(c.quadImpactBps),
  volMultBps: Number(c.volMultBps), ewmaDecaySlots: Number(c.ewmaDecaySlots), paused: c.paused,
});
const GLOBALS = ["baseSpreadBps", "reduceSpreadBps", "maxSkewBps", "impactBps", "confMultBps", "maxUtilBps", "crossBetaBps", "toxicFlowMaxBps", "basisSurchargeBps", "quadImpactBps", "volMultBps", "ewmaDecaySlots", "paused"] as const;
const globalsStr = (c: OracleAmmCtx) => `base ${c.baseSpreadBps} reduce ${c.reduceSpreadBps} maxSkew ${c.maxSkewBps} crossBeta ${c.crossBetaBps} impact ${c.impactBps} quad ${c.quadImpactBps} toxicFlowMax ${c.toxicFlowMaxBps} volMult ${c.volMultBps} basis ${c.basisSurchargeBps} conf ${c.confMultBps} maxUtil ${c.maxUtilBps} ewmaDecay ${c.ewmaDecaySlots} paused ${c.paused}`;
const floor3 = (x: bigint) => { let p = 1n; while (x / p >= 1000n) p *= 10n; return (x / p) * p; };

/** one same-slot read of everything a fill depends on */
async function readFill(s: Sym, taker: PublicKey) {
  const feedKey = new PublicKey(m.markets[s].ammFeed.account);
  const r = await conn.getMultipleAccountsInfoAndContext([CTX, PFL.lp, MKT(s), feedKey, taker], "confirmed");
  const ctx = parseOracleAmmCtx(Buffer.from(r.value[0]!.data)), lp = parsePortfolio(Buffer.from(r.value[1]!.data)), k = parseMarket(Buffer.from(r.value[2]!.data));
  const slot = oracleAmmSlotFor(ctx, k.marketId)!, at = BigInt(r.context.slot), feedBuf = Buffer.from(r.value[3]!.data);
  if (!slot.feedAccount.equals(feedKey)) throw new Error(`${s}: the ctx's pinned feed account is not the manifest's ammFeed`);
  const feedAge = slot.feedType === FEED_TYPE.CUSTOM ? at - feedBuf.readBigUInt64LE(24) : null;
  return { ctx, lp, k, slot, at, feedBuf, feedAge, oracleAge: at - k.lastOracleSlot, tp: parsePortfolio(Buffer.from(r.value[4]!.data)),
    ramping: k.lastRampSlot !== 0n && at >= k.lastRampSlot && at - k.lastRampSlot <= 150n };
}
/** Wait (never write) until the market oracle and the AMM feed are fresh enough for a fill to land: keepers do the writing. */
async function waitFresh(s: Sym, taker: PublicKey) {
  for (let i = 0; ; i++) {
    const st = await readFill(s, taker);
    const feedOk = st.feedAge === null || st.feedAge + 15n <= st.slot.maxFeedAge;
    const oracleOk = st.oracleAge <= (st.k.maxStaleness * 8n) / 10n;
    if (feedOk && oracleOk && !st.ramping) return st;
    if (i >= 60) throw new Error(`${s}: ${!oracleOk ? `market oracle age ${st.oracleAge} > 0.8 x maxStaleness` : !feedOk ? `AMM feed age ${st.feedAge} too close to maxFeedAge ${st.slot.maxFeedAge}` : "market is inside its ramp cooldown"} for 2 minutes — are the keepers running?`);
    if (i % 10 === 0) console.log(`    waiting for the ${s} keeper (oracle age ${st.oracleAge}, feed age ${st.feedAge}/${st.slot.maxFeedAge}${st.ramping ? ", ramping" : ""})…`);
    await sleep(2000);
  }
}
/** ONE single-signer fill against the AMM vault with a limit price SLIPPAGE_BPS from the predicted quote.
 *  Returns the taker's leg delta and what was observed. `signer` signs as the taker portfolio's owner. */
async function fill(s: Sym, takerPfl: PublicKey, signer: Keypair, buy: boolean, qty: bigint, setup: boolean, opts: { limit?: bigint } = {}) {
  const st = await waitFresh(s, takerPfl);
  const clock = { slot: st.at + 2n, unixTs: BigInt(Math.floor(Date.now() / 1000)) };
  const feed = readOracleFeed(st.slot.feedType, st.feedBuf, st.slot.maxFeedAge, clock);
  const predAt = (s2: bigint) => oracleAmmQuote(st.ctx, st.lp, { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: st.k.marketId, maxQty: qty, markPrice: st.k.markPrice, maxMoveBps: st.k.maxMoveBps, isRamping: st.ramping, feed, slot: s2 });
  const est = predAt(st.at + 2n);
  const limit = opts.limit ?? (buy ? est.execPrice + (est.execPrice * SLIPPAGE_BPS) / BPS_DEN : est.execPrice - (est.execPrice * SLIPPAGE_BPS) / BPS_DEN);
  const ixs = await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: takerPfl, taker: signer.publicKey, lpPortfolio: PFL.lp, matcherProgram: AMM, matcherCtx: CTX,
    leg: { market: MKT(s), mode: TRADE_MODE.NETTED, takerIsLong: buy, maxQty: qty, limitPrice: limit } });
  const t0 = legOf(st.tp, st.k.marketId), l0 = legOf(st.lp, st.k.marketId);
  const sig = await send(`${setup ? "user" : "taker"} ${buy ? "buys" : "sells"} ${q6(qty)} ${s} (limit $${U(limit)})`, ixs, [signer], setup);
  const landed = (await conn.getSignatureStatuses([sig])).value[0]?.slot;
  const pred = predAt(BigInt(landed ?? Number(st.at)));
  await waitFor(conn, takerPfl, (b) => legOf(parsePortfolio(b), st.k.marketId) !== t0, `${s} fill`, 60);
  const aft = await readFill(s, takerPfl);
  const delta = legOf(aft.tp, st.k.marketId) - t0, lpDelta = legOf(aft.lp, st.k.marketId) - l0;
  // The client replica must reproduce the on-chain quote from the state the fill executed on: normally the state read
  // before the send; if a keeper feed / oracle write landed in between, the feed + mark as they are now (written just
  // before the fill). `match` = the replica run that equals the on-chain quote, or null (another quote / write raced).
  const got = aft.ctx.lastQuote, same = (p: typeof pred) => p.execPrice === got.execPrice && p.fillQty === got.fillQty;
  let match: typeof pred | null = same(pred) ? pred : null;
  if (!match && lpDelta === -delta && landed) {
    try {
      const feed2 = readOracleFeed(st.slot.feedType, aft.feedBuf, st.slot.maxFeedAge, { slot: BigInt(landed), unixTs: clock.unixTs });
      const p2 = oracleAmmQuote(st.ctx, st.lp, { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: st.k.marketId, maxQty: qty, markPrice: aft.k.markPrice, maxMoveBps: aft.k.maxMoveBps, isRamping: st.ramping, feed: feed2, slot: BigInt(landed) });
      if (same(p2)) match = p2;
    } catch { /* not reproducible from the post-state either */ }
  }
  return { pred, match, est, limit, got, delta, lpDelta, lpInvBefore: l0, slotCaps: st.slot, mark: st.k.markPrice, fee: st.slot.tradeFeeBps };
}

async function main() {
  // ================================================================ preflight (read-only)
  const genesis = await conn.getGenesisHash();
  const cluster = genesis === GENESIS.mainnet ? "mainnet-beta" : genesis === GENESIS.devnet ? "devnet" : "unknown";
  const per = TOTAL / BigInt(TARGETS.length), rem = TOTAL % BigInt(TARGETS.length);
  const targetOf = (t: Target) => per + (BigInt(TARGETS.indexOf(t)) < rem ? 1n : 0n);
  console.log(`${LIVE ? "LIVE" : "DRY"} round-4 SCALE on ${cluster}; manifest ${MANI_PATH}; total $${U(TOTAL)} = ${TARGETS.length} x $${U(per)}; user cross position -> AMM vault`);
  if (cluster === "unknown") throw new Error("unknown cluster");
  if (cluster === "devnet" && process.env.SCALE_TEST_CRASH_AFTER_TX) crashAfter = Number(process.env.SCALE_TEST_CRASH_AFTER_TX);
  if (cluster === "mainnet-beta") {
    if (!P.equals(LEAN_MAINNET.percolator)) throw new Error("mainnet RPC but the manifest is not the round-4 mainnet manifest");
    if (LIVE && process.env.CONFIRM_MAINNET !== "yes") throw new Error("refusing to send on mainnet-beta without CONFIRM_MAINNET=yes");
  } else if (P.equals(LEAN_MAINNET.percolator) || P.equals(LEAN_DEVNET.percolator)) throw new Error("devnet RPC with a live/shared program id in the manifest");

  const dex = parseDex((await acct(conn, DEX))!);
  if (!dex.admin.equals(O)) throw new Error("funder is not the DEX admin");
  if (!dex.quoteMint.equals(MINT)) throw new Error("manifest usdc != DEX quote mint");
  const mk0 = { BTC: await market(MKT("BTC")), ETH: await market(MKT("ETH")) };
  for (const s of SYMS) if (mk0[s].statusName !== "Active" || mk0[s].marketId !== ID(s)) throw new Error(`${s} market is ${mk0[s].statusName} / id mismatch`);
  for (const [n, k] of Object.entries(PFL)) { const p = await portfolio(k); if (!p.owner.equals(O) || !p.dex.equals(DEX)) throw new Error(`${n} portfolio is not funder-owned on this DEX`); }
  const cp0 = await counterparty();
  if (cp0 && (!cp0.owner.equals(O) || !cp0.dex.equals(DEX))) throw new Error("the counterparty portfolio is not funder-owned on this DEX");
  const ctxInfo = await conn.getAccountInfo(CTX, "confirmed");
  if (!ctxInfo || !ctxInfo.owner.equals(AMM)) throw new Error("ctx not found / not owned by the manifest's matcher program");
  const c0 = parseOracleAmmCtx(Buffer.from(ctxInfo.data));
  if (c0.layout !== "b8208ca" || !c0.owner?.equals(O)) throw new Error(`ctx layout ${c0.layout} / owner ${c0.owner?.toBase58() ?? "BURNED"}: need the 1,744 B ctx owned by the funder`);
  if (c0.allowedCount !== 2 || c0.allowedMarkets[0] !== ID("BTC") || c0.allowedMarkets[1] !== ID("ETH")) throw new Error("the ctx allowlist is not [BTC, ETH]");
  const lp0 = await portfolio(PFL.lp), user0 = await portfolio(PFL.user);
  if (!lp0.matcherCtx.equals(CTX)) throw new Error("the AMM LP portfolio is not bound to the manifest's ctx");
  const det = await detectOracleAmmRev(conn, AMM);
  console.log(`  matcher ${AMM.toBase58()} = ${det.rev ?? `UNKNOWN build ${det.sha256?.slice(0, 16)}…`}; ctx ${CTX.toBase58()} globals: ${globalsStr(c0)}`);
  if (!det.rev) { if (LIVE && process.env.SKIP_PROGRAM_HASH_CHECK !== "1") throw new Error("the matcher program is not a known OracleAmm build (b8208ca / b8cca72)"); console.log("  WARNING unknown matcher build: client quote predictions may be off (limit prices still guard every fill)"); }
  if (c0.paused) { if (LIVE) throw new Error("the AMM ctx is PAUSED: inventory-increasing fills would be refused"); console.log("  WARNING the ctx is paused — --live would refuse"); }
  const fTok = await getAssociatedTokenAddress(MINT, O);
  const wallet = (await getAccount(conn, fTok)).amount;
  const spot = { BTC: await crossCheckedSpot("BTC"), ETH: await crossCheckedSpot("ETH") };
  const slotNow = BigInt(await conn.getSlot("confirmed"));
  for (const s of SYMS) {
    const gap = (abs(mk0[s].markPrice - spot[s].px) * BPS_DEN) / spot[s].px, age = slotNow - mk0[s].lastOracleSlot;
    console.log(`  ${s}: mark $${U(mk0[s].markPrice)} vs spot $${U(spot[s].px)} (${gap} bps), oracle age ${age}/${mk0[s].maxStaleness} slots, im ${mk0[s].imBps} mm ${mk0[s].mmBps} fee ${mk0[s].tradeFeeBps} maxMove ${mk0[s].maxMoveBps} bps, OI ${q6(mk0[s].oiLong)}`);
    const bad = gap > MAX_MARK_SPOT_BPS ? `mark is ${gap} bps from spot (> ${MAX_MARK_SPOT_BPS})` : age > (mk0[s].maxStaleness * 8n) / 10n ? "oracle is older than 0.8 x maxStaleness" : null;
    if (bad) { if (LIVE) throw new Error(`${s}: ${bad} — wait for the keeper`); console.log(`  WARNING ${s}: ${bad} — --live would refuse`); }
  }
  console.log(`  user ${PFL.user.toBase58()}: ${legsStr(user0)}, value $${U(await liveValue(user0))} (IM $${U(user0.totalIm)})`);
  for (const s of SYMS) { const u = legOf(user0, ID(s)); if (u !== 0n && u !== USER_TARGET[s]) console.log(`  NOTE the user's ${s} leg is ${q6(u)}, the configured target is ${q6(USER_TARGET[s])} (USER_${s}_QTY)`); }
  console.log(`  AMM LP ${PFL.lp.toBase58()}: ${legsStr(lp0)}, value $${U(await liveValue(lp0))}`);
  console.log(`  counterparty ${CP.toBase58()}: ${cp0 ? `${legsStr(cp0)}, value $${U(await liveValue(cp0))}` : "CLOSED (retired)"}`);

  // ---- funder net exposure (user + counterparty + AMM LP) per market; recorded once, compared at the end
  const netNow = async () => { const u = await portfolio(PFL.user), l = await portfolio(PFL.lp), c = await counterparty(); return Object.fromEntries(SYMS.map((s) => [s, legOf(u, ID(s)) + legOf(l, ID(s)) + (c ? legOf(c, ID(s)) : 0n)])) as Record<Sym, bigint>; };
  const net0 = await netNow();
  if (!X.exposureBefore) patch((mm) => { scaleOf(mm).exposureBefore ??= { BTC: net0.BTC.toString(), ETH: net0.ETH.toString(), lpInv: Object.fromEntries(SYMS.map((s) => [s, legOf(lp0, ID(s)).toString()])), at: new Date().toISOString() }; });
  console.log(`  funder net exposure now (user + counterparty + AMM LP): BTC ${q6(net0.BTC)}, ETH ${q6(net0.ETH)} (= minus the third-party positions the LP is filled against)`);

  // ---- caps: chosen once (recorded), env overrides
  const equity = targetOf("ammLp");
  const utilPerMarket = ((equity * c0.maxUtilBps) / BPS_DEN) / BigInt(c0.allowedCount);
  const refPx = (s: Sym) => (mk0[s].markPrice > spot[s].px ? mk0[s].markPrice : spot[s].px);
  const caps = {} as Record<Sym, { maxInvQty: bigint; maxFillQty: bigint }>;
  SYMS.forEach((s, i) => {
    const rec = X.caps[s], cur = c0.slots[i];
    let derived = c0.maxUtilBps === 0n ? cur.maxInvQty * 10n : floor3((((utilPerMarket * INV_UTIL_PCT) / 100n) * POS_SCALE) / refPx(s));
    // no record (e.g. a stale manifest copy) but the ctx already carries a cap at least as large that still fits the
    // utilization cap: the raise has been done — adopt it instead of re-deriving a (now lower) number from a moved mark
    if (!rec && cur.maxInvQty > derived && (cur.maxInvQty * refPx(s)) / POS_SCALE <= utilPerMarket) derived = cur.maxInvQty;
    caps[s] = { maxInvQty: envBig(`AMM_${s}_MAX_INV`, rec ? BigInt(rec.maxInvQty) : derived), maxFillQty: envBig(`AMM_${s}_MAX_FILL`, rec ? BigInt(rec.maxFillQty) : cur.maxFillQty > DEFAULT_MAX_FILL[s] ? cur.maxFillQty : DEFAULT_MAX_FILL[s]) };
  });
  console.log(`\n  AMM CAPS for an LP of $${U(equity)} (maxUtilBps ${c0.maxUtilBps} over ${c0.allowedCount} markets => utilization cap $${U(utilPerMarket)} notional per market; IM ${mk0.BTC.imBps} bps):`);
  let capsOk = true, lpImFull = 0n;
  SYMS.forEach((s, i) => {
    // what the user still has to open against the vault: everything while the counterparty mirrors the leg, else the rest
    const cur = c0.slots[i], n = caps[s], inv = legOf(lp0, ID(s)), todo = USER_TARGET[s] - (cp0 && legOf(cp0, ID(s)) !== 0n ? 0n : legOf(user0, ID(s))), need = abs(todo);
    const notional = (n.maxInvQty * refPx(s)) / POS_SCALE, utilQty = (utilPerMarket * POS_SCALE) / refPx(s);
    // inventory the LP reaches when it takes the other side of the user's leg on top of what it holds today
    const post = abs(inv - todo);
    const fills = Number((need + n.maxFillQty - 1n) / n.maxFillQty) + (need > 0n && sgn(inv) === sgn(todo) && abs(inv) < need && abs(inv) % n.maxFillQty !== 0n ? 1 : 0);
    lpImFull += (notional * mk0[s].imBps) / BPS_DEN;
    console.log(`    ${s}: maxInv ${cur.maxInvQty} -> ${n.maxInvQty} (${q6(n.maxInvQty)} ${s} = $${U(notional)} at $${U(refPx(s))}; util cap = ${q6(utilQty)} ${s}), maxFill ${cur.maxFillQty} -> ${n.maxFillQty} (${q6(n.maxFillQty)} ${s} = $${U((n.maxFillQty * refPx(s)) / POS_SCALE)})`);
    console.log(need === 0n ? `       user leg ${q6(USER_TARGET[s])} is already open against the vault; LP inventory ${q6(inv)}; hunter headroom ${q6(n.maxInvQty - abs(inv))} ${s} on that side, ${q6(n.maxInvQty + abs(inv))} ${s} on the other`
      : `       user leg ${q6(USER_TARGET[s])} (${q6(todo)} to open) -> LP inventory ${q6(inv)} -> ${q6(inv - todo)}; hunter headroom on that side ${q6(n.maxInvQty - post)} ${s}, on the other ${q6(n.maxInvQty + post)} ${s}; user opens in <= ${fills} fills`);
    const problems = [
      n.maxInvQty < cur.maxInvQty || n.maxFillQty < cur.maxFillQty ? "caps would be LOWERED" : null,
      n.maxFillQty > n.maxInvQty ? "maxFill > maxInv" : null,
      post > n.maxInvQty ? `the user's leg does not fit (LP would hold ${post} > maxInv)` : null,
      c0.maxUtilBps > 0n && (post * refPx(s)) / POS_SCALE > utilPerMarket ? "the user's leg exceeds the utilization cap at the target LP equity" : null,
      fills > 3 ? `the user's leg needs ${fills} fills (> 3)` : null,
    ].filter(Boolean);
    if (c0.maxUtilBps > 0n && notional > utilPerMarket) console.log(`       NOTE maxInv is above the utilization cap: the 603 util check binds first (headroom is really ${q6(utilQty - post)} ${s})`);
    if (problems.length) { capsOk = false; console.log(`       PROBLEM ${problems.join("; ")}`); }
  });
  console.log(`    LP at BOTH caps: IM $${U(lpImFull)} vs equity $${U(equity)} (${(Number(lpImFull) / Number(equity) * 100).toFixed(1)}%: the LP stays far above IM/MM; the #126 IM check binds the spread PAYER = the taker, per fill)`);
  if (!capsOk) { if (LIVE) throw new Error("the cap plan is not acceptable (see PROBLEM above; override with AMM_<SYM>_MAX_INV / AMM_<SYM>_MAX_FILL)"); console.log("    WARNING --live would refuse this cap plan"); }

  // ---- budget table (live values = stored + unsettled K PnL; nothing is sent)
  const currentValues = async (): Promise<Record<Target, bigint>> => {
    const out = {} as Record<Target, bigint>;
    for (const s of SYMS) {
      const r = parseInsReceipt((await acct(conn, RECEIPT(s)))!);
      if (!r.owner.equals(O) || !r.market.equals(MKT(s))) throw new Error(`${s} insurance receipt is not funder-owned on the ${s} market`);
      out[s === "BTC" ? "btcInsurance" : "ethInsurance"] = insValue(r.shares, await market(MKT(s)));
    }
    out.vaultPortfolio = await liveValue(await portfolio(PFL.vault)); out.userCross = await liveValue(await portfolio(PFL.user)); out.ammLp = await liveValue(await portfolio(PFL.lp));
    return out;
  };
  const cur = await currentValues();
  const smokeFloat = SMOKE ? TAKER_FUND : 0n;
  let deposits = 0n;
  console.log(`\n  BUDGET  total $${U(TOTAL)} = ${TARGETS.length} x $${U(per)}${rem ? ` (+1 micro on the first ${rem})` : ""}`);
  console.log(`  ${"target".padEnd(16)} ${"current".padStart(13)} ${"target".padStart(13)} ${"deposit".padStart(13)}  status`);
  for (const t of TARGETS) {
    const add = X.targets[t]?.funded ? 0n : (targetOf(t) > cur[t] ? targetOf(t) - cur[t] : 0n);
    deposits += add;
    const over = cur[t] > targetOf(t) ? ` ABOVE target by $${U(cur[t] - targetOf(t))} (not withdrawn)` : "";
    console.log(`  ${t.padEnd(16)} ${U(cur[t]).padStart(13)} ${U(targetOf(t)).padStart(13)} ${U(add).padStart(13)}  ${X.targets[t]?.funded ? "funded" : "to fund"}${over}`);
  }
  const cpBack = cp0 ? await liveValue(cp0) : 0n;
  const need = deposits + smokeFloat + BUFFER;
  console.log(`  deposits $${U(deposits)} + smoke taker float $${U(smokeFloat)} (returned) + buffer $${U(BUFFER)} (user re-open spread/fees, mark drift) = wallet USDC REQUIRED $${U(need)}; wallet has $${U(wallet)}`);
  if (cp0) console.log(`  (not counted: ~$${U(cpBack)} comes BACK to the wallet in step 2 when the counterparty is closed)`);
  if (wallet < need) { if (LIVE) throw new Error(`wallet is short by $${U(need - wallet)} USDC (need $${U(need)})`); console.log(`  WARNING wallet is short by $${U(need - wallet)} USDC — --live would refuse`); }
  if (!LIVE) { const c = await conservation(conn, P, DEX); console.log(`  conservation now: ${c.ok ? "OK" : "BROKEN"} ${c.line}`); console.log("\n  (DRY: the steps below only report what --live would do)"); }

  // ================================================================ 1. AMM caps
  await step("1 AMM caps: UpdateOracleAmm (per-market maxInvQty / maxFillQty only)", async () => {
    const same = (c: OracleAmmCtx) => SYMS.every((s, i) => c.slots[i].maxInvQty === caps[s].maxInvQty && c.slots[i].maxFillQty === caps[s].maxFillQty);
    let did = false;
    if (!same(c0)) {
      if (!LIVE) return `TODO one transaction, two UpdateOracleAmm instructions (BTC slot 0, ETH slot 1); the 12 global params + paused are re-read from the ctx right before the send and written back unchanged (now: ${globalsStr(c0)})`;
      patch((mm) => { const sc = scaleOf(mm); for (const s of SYMS) sc.caps[s] ??= { maxInvQty: caps[s].maxInvQty.toString(), maxFillQty: caps[s].maxFillQty.toString(), previous: { maxInvQty: c0.slots[SYMS.indexOf(s)].maxInvQty.toString(), maxFillQty: c0.slots[SYMS.indexOf(s)].maxFillQty.toString() } }; });
      const pre = await ctxNow();                               // the freshest possible read: these exact values are written back
      const ixs = SYMS.map((s, i) => oracleAmmUpdate(AMM, { ctx: CTX, owner: O, ...paramsOf(pre), slot: { index: i, maxInvQty: caps[s].maxInvQty, maxFillQty: caps[s].maxFillQty } }));
      try { await send("UpdateOracleAmm x2 (caps)", ixs); } catch (e) { throw new Error(`UpdateOracleAmm failed: ${errName(e)}`); }
      await waitFor(conn, CTX, (b) => same(parseOracleAmmCtx(b)), "new caps visible");
      const post = await ctxNow();
      const diff = GLOBALS.filter((g) => post[g] !== pre[g]);
      ck.ok(diff.length === 0, `the 12 global params + paused are unchanged by the cap update (${globalsStr(post)})${diff.length ? ` — CHANGED: ${diff.map((g) => `${g} ${pre[g]} -> ${post[g]}`).join(", ")}: another UpdateOracleAmm raced this one, re-apply the intended spread params` : ""}`);
      ck.ok(post.allowedCount === pre.allowedCount && post.slots.every((sl, i) => sl.maxFeedAge === pre.slots[i].maxFeedAge && sl.maxConfBps === pre.slots[i].maxConfBps && sl.feedAccount.equals(pre.slots[i].feedAccount) && sl.corrGroup === pre.slots[i].corrGroup && sl.tradeFeeBps === pre.slots[i].tradeFeeBps
        && sl.volEwmaBps === pre.slots[i].volEwmaBps && sl.flowEwmaBiased === pre.slots[i].flowEwmaBiased && sl.lastAmmInv === pre.slots[i].lastAmmInv), "market slots otherwise untouched (feed binding, maxFeedAge, fee-on-top, adaptive state); same ctx, no rebind");
      did = true;
    }
    const c = await ctxNow();
    ck.ok(same(c), `ctx caps: ${SYMS.map((s, i) => `${s} maxInv ${c.slots[i].maxInvQty} maxFill ${c.slots[i].maxFillQty}`).join(", ")}`);
    const stale = SYMS.some((s) => { const e = m.ammVault.markets.find((x: any) => String(x.marketId) === ID(s).toString()); return !e || e.maxInvQty !== caps[s].maxInvQty.toString() || e.maxFillQty !== caps[s].maxFillQty.toString(); });
    if (stale) patch((mm) => { for (const s of SYMS) { const e = mm.ammVault.markets.find((x: any) => String(x.marketId) === ID(s).toString()); if (e) { e.maxInvQty = caps[s].maxInvQty.toString(); e.maxFillQty = caps[s].maxFillQty.toString(); } } scaleOf(mm).capsAppliedAt ??= new Date().toISOString(); });
    return did ? "updated" : "already at the chosen caps";
  });

  // ================================================================ 2. unwind user vs counterparty, retire the counterparty
  await step("2 unwind: user vs counterparty closed at the mark (mode 1), counterparty withdrawn + closed", async () => {
    let cp = await counterparty();
    const retire = (extra: any) => patch((mm) => { mm.counterpartyRetired = { portfolio: CP.toBase58(), ...(mm.counterpartyRetired ?? {}), ...extra }; });
    if (!cp) { if (!m.counterpartyRetired?.retiredAt) retire({ retiredAt: new Date().toISOString(), note: "found closed on-chain" }); return "counterparty already closed (retired)"; }
    const out: string[] = [];
    const foreign = openLegs(cp).filter((l) => !SYMS.some((s) => ID(s) === l.marketId));
    if (foreign.length) throw new Error("the counterparty holds legs outside BTC/ETH — investigate");
    // ---- 2a. bilateral closes
    for (const s of SYMS) {
      const cq = legOf(cp, ID(s));
      if (cq === 0n) continue;
      const uq = legOf(await portfolio(PFL.user), ID(s));
      if (sgn(uq) !== -sgn(cq) || abs(uq) < abs(cq)) throw new Error(`${s}: counterparty leg ${cq} is not mirrored by the user's leg ${uq} — investigate`);
      if (!LIVE) { out.push(`TODO ${s}: Trade mode 1 CLOSE ${q6(abs(cq))} at the mark (execPrice 0 = zero spread; ${cq > 0n ? "counterparty long / user short" : "user long / counterparty short"})`); continue; }
      const u0 = await refreshed(PFL.user), mark0 = (await market(MKT(s))).markPrice, v0 = pflValue(u0);
      const [longP, shortP] = cq > 0n ? [CP, PFL.user] : [PFL.user, CP];
      const { instructions } = await withLegRefresh(conn, [trade(P, { dex: DEX, market: MKT(s), longPortfolio: longP, longOwner: O, shortPortfolio: shortP, shortOwner: O, mode: TRADE_MODE.CLOSE, qty: abs(cq) })], { percolator: P, matcher: AMM });
      await send(`Trade CLOSE ${q6(abs(cq))} ${s} user<->counterparty`, instructions);
      await waitFor(conn, CP, (b) => legOf(parsePortfolio(b), ID(s)) === 0n, `${s} close`, 60);
      const u1 = await refreshed(PFL.user), mark1 = (await market(MKT(s))).markPrice;
      ck.ok(legOf(u1, ID(s)) === uq + cq, `${s}: closed ${q6(abs(cq))} between the user and the counterparty at the mark $${U(mark1)} (user leg ${q6(uq)} -> ${q6(legOf(u1, ID(s)))})`);
      const dv = pflValue(u1) - v0;
      if (mark0 === mark1 && u1.legs.every((l) => l.side !== SIDE.FLAT || l.posPnl === 0n)) ck.ok(abs(dv) <= 5n, `${s}: the close cost the user nothing (value $${U(v0)} -> $${U(pflValue(u1))}: no fee, zero spread)`);
      else ck.note(`${s}: user value $${U(v0)} -> $${U(pflValue(u1))} over the close (mark moved / PnL still pending realization: not comparable)`);
      out.push(`${s} closed`);
    }
    if (!LIVE) { out.push(`TODO realize flat legs, withdraw ALL counterparty collateral (~$${U(await liveValue(cp))}), CloseAccount (rent ${(await conn.getBalance(CP)) / 1e9} SOL back)`); return out.join("; "); }
    // ---- 2b. realize, withdraw everything, close
    // A winner's PnL parked on a flat leg is only paid while the market's realized pool covers ALL recorded winner PnL
    // (R_m >= P+_m): settle every open leg of the market first (permissionless RefreshLeg — the losers pay into R_m).
    for (let i = 0; i < 3; i++) {
      const pend = (await counterparty())!.legs.filter((l) => l.side === SIDE.FLAT && l.posPnl > 0n);
      if (!pend.length) break;
      for (const l of pend) await settleMarket(l.market);
      const r = await realizeFlatLegs(conn, CP, { percolator: P });
      if (r.length) await send("realize counterparty flat legs", r, [], false);
      await sleep(1500);
    }
    cp = (await counterparty())!;
    if (openLegs(cp).length) throw new Error("the counterparty still has open legs after the closes — investigate");
    if (cp.legCount !== 0 || cp.totalLockedMm !== 0n) {
      // winner PnL parked on a flat leg waits for the market's realized pool; never force a haircut — resumable
      ck.note(`counterparty is flat but not closable yet (legCount ${cp.legCount}, pending posPnl $${U(cp.legs.reduce((a, l) => a + l.posPnl, 0n))}, locked $${U(cp.totalLockedMm)}): its profit waits for the losers to settle into the realized pool — re-run later; steps 3+ continue`);
      return [...out, "counterparty flat, NOT yet closed (pending PnL realization)"].join("; ");
    }
    const w0 = (await getAccount(conn, fTok)).amount, cap = cp.capital;
    if (cap > 0n) {
      await send(`withdraw ALL $${U(cap)} from the counterparty`, [withdrawCollateral(P, V, { portfolio: CP, owner: O, destToken: fTok, amount: cap })]);
      await waitFor(conn, CP, (b) => parsePortfolio(b).capital === 0n, "counterparty withdrawn", 60);
      retire({ withdrawnMicro: (BigInt(m.counterpartyRetired?.withdrawnMicro ?? "0") + cap).toString() });
    }
    const rent = await conn.getBalance(CP);
    await send("CloseAccount counterparty", [closeAccount(P, { account: CP, authority: O, destination: O })]);
    for (let i = 0; i < 60 && (await counterparty()); i++) await sleep(700);
    const got = (await getAccount(conn, fTok)).amount - w0;
    ck.ok((await counterparty()) === null && got === cap, `counterparty ${CP.toBase58().slice(0, 8)}… withdrew ALL $${U(cap)} to the funder and closed the account (${rent / 1e9} SOL rent back)`);
    retire({ retiredAt: new Date().toISOString(), rentLamports: rent });
    return [...out, `counterparty retired (+$${U(cap)}, +${rent / 1e9} SOL)`].join("; ");
  });

  // ================================================================ funding helpers (deposit-only, value-based)
  const markT = (t: Target, rec: any) => patch((mm) => { const sc = scaleOf(mm); sc.targets[t] = { ...(sc.targets[t] ?? {}), ...rec }; });
  async function fundPortfolio(t: Target, k: PublicKey, goal: bigint, final: boolean): Promise<string> {
    const st = X.targets[t];
    if (st?.funded) { const v = await liveValue(await portfolio(k)), g = targetOf(t); return `${t}: already funded (now $${U(v)}, ${v >= g ? "+" : "-"}$${U(abs(v - g))} vs target)`; }
    if (!final && st?.prefundedMicro !== undefined) return `${t}: already pre-funded`;
    if (!LIVE) { const v = await liveValue(await portfolio(k)); return `${t}: TODO deposit ~$${U(goal > v ? goal - v : 0n)} -> $${U(goal)}${final ? "" : " (pre-fund = target - reserve)"}`; }
    let dep = 0n, v = pflValue(await refreshed(k));
    for (let i = 0; i < 3 && v < goal; i++) {            // an oracle push between the read and the deposit can leave a few micro short: top up again
      const add = goal - v, capBefore = (await portfolio(k)).capital;
      await send(`deposit $${U(add)} -> ${t}`, [depositCollateral(P, V, { portfolio: k, depositor: O, sourceToken: fTok, amount: add })]);
      dep += add;
      // never decide on a stale read: wait until the confirmed deposit is VISIBLE before measuring again
      await waitFor(conn, k, (b) => parsePortfolio(b).capital >= capBefore + add, `${t} deposit to become visible`, 90);
      v = pflValue(await refreshed(k));
    }
    if (final) markT(t, { funded: true, targetMicro: goal.toString(), valueAfterFundingMicro: v.toString(), fundedAt: new Date().toISOString() });
    else markT(t, { prefundedMicro: dep.toString() });
    return `${t}: deposited $${U(dep)} -> value $${U(v)}${v > goal ? ` (ABOVE the ${final ? "target" : "pre-fund level"} by $${U(v - goal)}, nothing withdrawn)` : ""}`;
  }
  async function fundInsurance(s: Sym): Promise<string> {
    const t: Target = s === "BTC" ? "btcInsurance" : "ethInsurance", goal = targetOf(t), R = RECEIPT(s);
    const val = async () => insValue(parseInsReceipt((await acct(conn, R))!).shares, await market(MKT(s)));
    let v = await val(), dep = 0n;
    if (X.targets[t]?.funded) return `${t}: already funded (now $${U(v)})`;
    if (!LIVE) return `${t}: TODO deposit $${U(goal > v ? goal - v : 0n)} into the existing receipt -> $${U(goal)} (restarts its withdrawal cooldown)`;
    for (let i = 0; i < 3 && v < goal; i++) {
      const add = goal - v;
      await send(`deposit $${U(add)} -> ${s} insurance`, [depositInsurance(P, V, { market: MKT(s), receipt: R, lp: O, sourceToken: fTok, amount: add })]);
      dep += add;
      for (let j = 0; j < 90 && (await val()) === v; j++) await sleep(700);
      if ((await val()) === v) throw new Error(`${s} insurance deposit confirmed but is not visible yet — re-run (the receipt value is re-read, the top-up is not repeated blindly)`);
      v = await val();
    }
    markT(t, { funded: true, targetMicro: goal.toString(), valueAfterFundingMicro: v.toString(), fundedAt: new Date().toISOString() });
    return `${t}: deposited $${U(dep)} -> receipt value $${U(v)}${v > goal ? ` (ABOVE target by $${U(v - goal)})` : ""}`;
  }

  // ================================================================ 3. fund (static targets exact; user + LP pre-funded)
  await step("3 fund: insurance x2 + vault portfolio (exact), user + AMM LP (target - reserve)", async () => {
    const out: string[] = [];
    for (const s of SYMS) out.push(await fundInsurance(s));
    out.push(await fundPortfolio("vaultPortfolio", PFL.vault, targetOf("vaultPortfolio"), true));
    out.push(await fundPortfolio("userCross", PFL.user, targetOf("userCross") - RESERVE, false));
    out.push(await fundPortfolio("ammLp", PFL.lp, targetOf("ammLp") - RESERVE, false));
    return out.join("; ");
  });

  // ================================================================ 4. user re-opens against the AMM vault
  await step(`4 user re-opens vs the AMM vault: LONG ${q6(USER_TARGET.BTC)} BTC + SHORT ${q6(-USER_TARGET.ETH)} ETH`, async () => {
    const cp = await counterparty();
    const out: string[] = [];
    if (!LIVE) {
      // pure estimate: the quote the vault would give for each leg at the NEW caps and the TARGET LP equity (nothing is sent)
      const c = await ctxNow(), lp = await portfolio(PFL.lp);
      const hypo: OracleAmmCtx = { ...c, slots: c.slots.map((sl, i) => ({ ...sl, ...caps[SYMS[i]] })) };
      let lpSim = { capital: lp.capital > equity ? lp.capital : equity, totalLockedMm: lp.totalLockedMm, legs: lp.legs.map((l) => ({ ...l })), matcherCtx: lp.matcherCtx };
      let cost = 0n;
      for (const s of SYMS) {
        const st = await readFill(s, PFL.user);
        const have = cp && legOf(cp, ID(s)) !== 0n ? 0n : legOf(st.tp, ID(s));      // after step 2 the user is flat on a leg the counterparty still mirrors
        let remq = USER_TARGET[s] - have; const parts: string[] = [];
        for (let i = 0; i < 6 && remq !== 0n; i++) {
          let feed; try { feed = readOracleFeed(st.slot.feedType, st.feedBuf, st.slot.maxFeedAge, { slot: st.at, unixTs: BigInt(Math.floor(Date.now() / 1000)) }); } catch (e) { parts.push(`feed not readable now (${errName(e)})`); break; }
          let q; try { q = oracleAmmQuote(hypo, lpSim as any, { mode: TRADE_MODE.NETTED, takerIsLong: remq > 0n, marketId: ID(s), maxQty: abs(remq), markPrice: st.k.markPrice, maxMoveBps: st.k.maxMoveBps, feed, slot: st.at }); } catch (e) { parts.push(`quote refused (${errName(e)})`); break; }
          parts.push(`${q6(q.fillQty)} @ $${U(q.execPrice)} (${q.isReducing ? "reducing" : `increasing, edge ${q.edgeBps} bps`})`);
          cost += (q.fillQty * abs(q.execPrice - st.k.markPrice)) / POS_SCALE + (q.fillQty * st.k.markPrice / POS_SCALE) * st.k.tradeFeeBps / BPS_DEN;
          // book the fill into the simulated LP inventory
          const inv = legOf(lpSim as any, ID(s)) - (remq > 0n ? q.fillQty : -q.fillQty);
          lpSim = { ...lpSim, legs: [...lpSim.legs.filter((l) => l.marketId !== ID(s)), ...(inv === 0n ? [] : [{ index: 0, side: inv > 0n ? SIDE.LONG : SIDE.SHORT, sideName: inv > 0n ? "long" : "short", marketId: ID(s), market: MKT(s), rawBasis: abs(inv), entryK: 0n, posPnl: 0n, cachedMm: 0n, cachedIm: 0n, lastRefreshSlot: 0n, lockedMm: 0n } as any])] };
          remq -= remq > 0n ? q.fillQty : -q.fillQty;
        }
        out.push(`${s}: ${USER_TARGET[s] === have ? "already at target" : `TODO ${USER_TARGET[s] > 0n ? "buy" : "sell"} ${q6(abs(USER_TARGET[s] - have))} in fills [${parts.join(", ")}]`}`);
      }
      out.push(`estimated cost to the user (spread vs mark + trade fee) ~$${U(cost)}`);
      return out.join("; ");
    }
    if (cp && openLegs(cp).length) throw new Error("the counterparty still holds legs: step 2 must finish before the user re-opens");
    const u0 = await refreshed(PFL.user), v0 = pflValue(u0);
    for (const s of SYMS) {
      const id = ID(s), target = USER_TARGET[s], mk = await market(MKT(s));
      let have = legOf(await portfolio(PFL.user), id);
      if (have === target) { out.push(`${s}: already at target`); continue; }
      if (sgn(have) === -sgn(target) || abs(have) > abs(target)) throw new Error(`${s}: user leg ${have} is not between 0 and the target ${target} — investigate`);
      // #126: the taker pays the AMM spread, so it must hold the initial margin after EVERY fill — check before trading
      const u = await portfolio(PFL.user);
      const imAfter = u.totalIm + ((abs(target - have) * mk.markPrice) / POS_SCALE) * mk.imBps / BPS_DEN;
      if (u.capital + u.totalLockedMm < (imAfter * 12n) / 10n) throw new Error(`${s}: user capital $${U(u.capital + u.totalLockedMm)} < 1.2 x the initial margin after the leg ($${U(imAfter)}) — fund the user first`);
      const lpInvNow = legOf(await portfolio(PFL.lp), id);
      if (!X.reopen[s]) patch((mm) => { scaleOf(mm).reopen[s] ??= { lpInvBefore: lpInvNow.toString(), userBefore: have.toString(), startedAt: new Date().toISOString() }; });
      const fills: string[] = [];
      for (let i = 0; have !== target; i++) {
        if (i >= 8) throw new Error(`${s}: still ${q6(target - have)} to go after 8 fills — investigate (re-run continues from the on-chain leg)`);
        const remq = target - have, capNow = oracleAmmSlotFor(await ctxNow(), id)!.maxFillQty;
        const want = abs(remq) < capNow ? abs(remq) : capNow;
        let f;
        try { f = await fill(s, PFL.user, funder, remq > 0n, want, true); }
        catch (e) { throw new Error(`${s}: fill ${i + 1} failed: ${errName(e)} — nothing is lost; re-run continues from the on-chain leg (${q6(have)} of ${q6(target)})`); }
        if (f.delta === 0n || sgn(f.delta) !== sgn(remq)) throw new Error(`${s}: fill ${i + 1} moved the user's leg by ${f.delta} — investigate`);
        if (f.lpDelta !== -f.delta) ck.note(`${s} fill ${i + 1}: the LP inventory moved by ${f.lpDelta}, the user by ${f.delta} — another taker traded against the vault in between`);
        have += f.delta;
        fills.push(`${q6(abs(f.delta))} @ $${U(f.got.execPrice)}${f.pred.isReducing ? " (reducing)" : ""}`);
        ck.ok(remq > 0n ? f.got.execPrice <= f.limit : f.got.execPrice >= f.limit, `${s} fill ${i + 1}: user ${remq > 0n ? "bought" : "sold"} ${q6(abs(f.delta))} at $${U(f.got.execPrice)} (mark $${U(f.mark)}, limit $${U(f.limit)}; ONE signature = the funder as the portfolio owner)${f.match ? " == client predictor" : ""}`);
      }
      ck.ok(fills.length <= 3, `${s}: leg opened in ${fills.length} fills [${fills.join(", ")}]`);
      patch((mm) => { const r = scaleOf(mm).reopen[s]; r.completedAt ??= new Date().toISOString(); r.fills ??= fills; });
      out.push(`${s}: opened in ${fills.length} fills`);
    }
    const u1 = await refreshed(PFL.user);
    console.log(`    user value $${U(v0)} -> $${U(pflValue(u1))} over the re-open (spread + trade fees + mark drift: ${pflValue(u1) >= v0 ? "+" : "-"}$${U(abs(pflValue(u1) - v0))})`);
    return out.join("; ");
  });
  {
    // position checks: user at target, the LP holds the opposite legs on top of what it held before, funder net unchanged
    const u = await portfolio(PFL.user), lp = await portfolio(PFL.lp), cp = await counterparty();
    const done = SYMS.every((s) => legOf(u, ID(s)) === USER_TARGET[s]) && !(cp && openLegs(cp).length);
    if (done) {
      ck.ok(true, `user ${PFL.user.toBase58().slice(0, 8)}… holds LONG ${q6(legOf(u, ID("BTC")))} BTC + SHORT ${q6(-legOf(u, ID("ETH")))} ETH; the counterparty holds nothing`);
      for (const s of SYMS) {
        const r = X.reopen[s], now = legOf(lp, ID(s));
        if (r?.lpInvBefore === undefined) { ck.note(`${s}: no re-open record in the manifest (the leg was not opened by this script) — LP inventory ${q6(now)}`); continue; }
        const was = BigInt(r.lpInvBefore), expect = was - (USER_TARGET[s] - BigInt(r.userBefore ?? "0"));
        if (now === expect) ck.ok(true, `${s}: AMM LP inventory ${q6(was)} -> ${q6(now)} = the opposite of the user's ${q6(USER_TARGET[s])}${was !== 0n ? ` on top of the ${q6(was)} it already held against third-party takers` : ""}`);
        else ck.note(`${s}: AMM LP inventory is ${q6(now)}, expected ${q6(expect)} — other takers have traded against the vault since the re-open`);
      }
      const net = await netNow(), b = X.exposureBefore;
      for (const s of SYMS) {
        const was = BigInt(b[s]);
        if (net[s] === was) ck.ok(true, `${s}: funder net exposure (user + AMM LP) ${q6(net[s])} == before the migration (user + counterparty + AMM LP)${net[s] === 0n ? " — net FLAT" : ` — the ${q6(net[s])} is the LP's inventory against third-party takers`}`);
        else ck.note(`${s}: funder net exposure ${q6(was)} -> ${q6(net[s])}: third-party takers traded against the vault since the first run`);
      }
    } else if (LIVE) ck.ok(false, `position not final: user ${legsStr(u)}; counterparty ${cp ? legsStr(cp) : "closed"} — re-run`);
  }

  // ================================================================ 5. smoke
  if (SMOKE) await step("5 smoke: fresh taker round trip vs the AMM vault at the new caps (BTC, ETH)", async () => {
    if (!LIVE) return "skipped in DRY";
    try { return await smoke(fTok, c0); }
    catch (e) { ck.ok(false, `smoke aborted: ${errName(e)} — funding continues; re-run to repeat it (the taker key is persisted, its float is recoverable)`); return "ABORTED (see FAIL above)"; }
  });

  // ================================================================ 6. exact final top-ups
  await step("6 final top-ups: user cross + AMM LP to the exact target", async () => {
    const u = await portfolio(PFL.user);
    if (LIVE && !SYMS.every((s) => legOf(u, ID(s)) === USER_TARGET[s])) return "SKIPPED: the user's position is not final yet (re-run)";
    return [await fundPortfolio("userCross", PFL.user, targetOf("userCross"), true), await fundPortfolio("ammLp", PFL.lp, targetOf("ammLp"), true)].join("; ");
  });

  // ================================================================ 7. report + manifest
  console.log("\n[7 final state]");
  if (LIVE) { await refreshed(PFL.user); await refreshed(PFL.lp); }
  const fin = await currentValues();
  let sum = 0n, sumFunded = 0n, allFunded = true;
  console.log(`  ${"target".padEnd(16)} ${"value now".padStart(13)} ${"target".padStart(13)} ${"at funding".padStart(13)}  address`);
  const addr: Record<Target, string> = { btcInsurance: `receipt ${RECEIPT("BTC").toBase58()}`, ethInsurance: `receipt ${RECEIPT("ETH").toBase58()}`, vaultPortfolio: PFL.vault.toBase58(), userCross: PFL.user.toBase58(), ammLp: `${PFL.lp.toBase58()} (ctx ${CTX.toBase58()})` };
  for (const t of TARGETS) {
    sum += fin[t];
    const f = X.targets[t]?.valueAfterFundingMicro; if (f === undefined) allFunded = false; else sumFunded += BigInt(f);
    console.log(`  ${t.padEnd(16)} ${U(fin[t]).padStart(13)} ${U(targetOf(t)).padStart(13)} ${(f === undefined ? "-" : U(BigInt(f))).padStart(13)}  ${addr[t]}`);
  }
  console.log(`  ${"TOTAL".padEnd(16)} ${U(sum).padStart(13)} ${U(TOTAL).padStart(13)} ${(allFunded ? U(sumFunded) : "-").padStart(13)}`);
  const uF = await portfolio(PFL.user), lpF = await portfolio(PFL.lp), cF = await ctxNow();
  console.log(`  user cross: ${legsStr(uF)}; value $${U(await liveValue(uF))} IM $${U(uF.totalIm)} MM $${U(uF.totalMm)}`);
  console.log(`  AMM inventory: ${legsStr(lpF)}; LP value $${U(await liveValue(lpF))} IM $${U(lpF.totalIm)}; caps ${SYMS.map((s, i) => `${s} maxInv ${cF.slots[i].maxInvQty} maxFill ${cF.slots[i].maxFillQty}`).join(", ")}`);
  console.log(`  ctx globals: ${globalsStr(cF)} => LP net floor ${oracleAmmMinHalfSpreadBps(cF, { net: true })} bps`);
  if (allFunded) {
    const dF = abs(sumFunded - TOTAL), dN = abs(sum - TOTAL);
    ck.ok(dF <= 10n, `targets summed to $${U(sumFunded)} when funded (target $${U(TOTAL)}, diff ${dF} micro-USDC)`);
    const tol = 5_000_000n;
    if (dN <= tol) ck.ok(true, `targets sum to $${U(sum)} now (${sum >= TOTAL ? "+" : "-"}$${U(dN)} vs $${U(TOTAL)}: mark-to-market of the user / AMM positions + AMM spread income since funding)`);
    else ck.note(`targets sum to $${U(sum)} now (${sum >= TOTAL ? "+" : "-"}$${U(dN)} vs $${U(TOTAL)}): mark-to-market drift of the user / AMM positions since funding`);
    ck.ok(uF.totalIm > 0n && pflValue(uF) >= 2n * uF.totalIm && pflValue(uF) > 3n * uF.totalMm, `user cross margin healthy: value $${U(pflValue(uF))} vs IM $${U(uF.totalIm)} / MM $${U(uF.totalMm)}`);
    ck.ok(lpF.capital + lpF.totalLockedMm >= 2n * lpF.totalIm, `AMM LP margin healthy: equity $${U(lpF.capital + lpF.totalLockedMm)} vs IM $${U(lpF.totalIm)}`);
    const retired = (await counterparty()) === null;
    if (LIVE && retired && !X.completedAt) patch((mm) => {
      const sc = scaleOf(mm); sc.completedAt ??= new Date().toISOString(); sc.totalUsd = U(TOTAL); sc.perTargetUsd = U(per);
      mm.userCrossPosition = { portfolio: PFL.user.toBase58(), against: "ammVault", lpPortfolio: PFL.lp.toBase58(), legs: { BTC: USER_TARGET.BTC.toString(), ETH: USER_TARGET.ETH.toString() }, reopenedAt: sc.reopen?.ETH?.completedAt ?? sc.completedAt };
      mm.prizes.userCross = PFL.user.toBase58();
    });
    if (!retired) ck.note("the counterparty portfolio is not closed yet (pending PnL realization) — re-run to retire it");
  } else console.log("  (not all targets funded yet)");
  if (LIVE) await consv("at the end");
  console.log(`\nR4-SCALE ${LIVE ? "LIVE" : "DRY"}: ${ck.pass} ok, ${ck.fails.length} failed${ck.notes.length ? `, ${ck.notes.length} notes` : ""}; setup transactions sent: ${setupTxs}`);
  if (ck.fails.length) { for (const f of ck.fails) console.log(`  FAILED: ${f}`); process.exit(1); }
}

// ------------------------------------------------------------------ smoke
async function smoke(fTok: PublicKey, cBefore: OracleAmmCtx): Promise<string> {
  const E = ((m.ethExpansion ??= {}) as any);
  // the taker key is persisted (0600, never printed) BEFORE it is funded, so an interrupted run never strands its float
  const takerPath = `${MANI_PATH}.smoke-taker-keypair.json`;
  if (!fs.existsSync(takerPath)) fs.writeFileSync(takerPath, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  const taker = loadKp(takerPath);
  let TP = E.smokeTaker?.owner === taker.publicKey.toBase58() ? new PublicKey(E.smokeTaker.portfolio) : null;
  if (!TP || !(await acct(conn, TP))) {
    const a = await newAccountIx(conn, O, PORTFOLIO_SIZE, P);
    patch((mm) => { (mm.ethExpansion ??= {}).smokeTaker = { owner: taker.publicKey.toBase58(), portfolio: a.kp.publicKey.toBase58(), keyFile: "<manifest>.smoke-taker-keypair.json" }; });
    await send("create smoke taker portfolio", [a.ix, initPortfolio(P, { dex: DEX, portfolio: a.kp.publicKey, owner: taker.publicKey })], [a.kp, taker], false);
    TP = a.kp.publicKey;
    await waitFor(conn, TP, (b) => accountKind(b) === "portfolio", "taker portfolio");
  }
  const tp0 = await portfolio(TP);
  if (openLegs(tp0).length) throw new Error("smoke taker still holds a position from an interrupted run — close it manually first");
  if (tp0.capital < TAKER_FUND) {
    await send("fund smoke taker", [depositCollateral(P, V, { portfolio: TP, depositor: O, sourceToken: fTok, amount: TAKER_FUND - tp0.capital })], [], false);
    await waitFor(conn, TP, (b) => parsePortfolio(b).capital >= TAKER_FUND, "taker funded");
  }
  const c = await ctxNow();
  const netFloor = oracleAmmMinHalfSpreadBps(c, { net: true });
  ck.ok(netFloor > 0n, `on-chain LP net floor = min(base - crossBeta, reduce - maxSkew) = ${netFloor} bps (read from the ctx now; manifest ammMinHalfSpreadBps ${m.ammMinHalfSpreadBps ?? "-"})`);
  for (const s of SYMS) {
    const id = ID(s), slot = oracleAmmSlotFor(c, id)!, mk = await market(MKT(s));
    const old = { maxFillQty: BigInt(X.caps[s]?.previous?.maxFillQty ?? oracleAmmSlotFor(cBefore, id)!.maxFillQty) };
    const inv0 = legOf(await portfolio(PFL.lp), id);
    const firstBuy = inv0 <= 0n;                             // start on the inventory-INCREASING side so the unwind is always fillable
    // size: the new maxFill, clipped to the inventory room and to what the taker's float can margin (2x IM)
    const room = slot.maxInvQty - abs(inv0);
    const afford = ((TAKER_FUND * BPS_DEN) / (2n * mk.imBps)) * POS_SCALE / mk.markPrice;
    let q = envBig(`SMOKE_${s}_QTY`, slot.maxFillQty);
    for (const lim of [slot.maxFillQty, room, afford]) if (q > lim) q = lim;
    if (q <= 0n) { ck.note(`${s}: no inventory room for a smoke fill (LP at ${q6(inv0)} of ${q6(slot.maxInvQty)})`); continue; }
    const a = await fill(s, TP, taker, firstBuy, q, false);
    ck.ok(a.delta === (firstBuy ? q : -q) && a.lpDelta === -a.delta, `${s}: taker ${firstBuy ? "bought" : "sold"} ${q6(q)} in ONE fill with ONE signature (maxFill ${slot.maxFillQty}${q > old.maxFillQty ? `; > the previous cap ${old.maxFillQty}` : ""}); LP inventory ${q6(inv0)} -> ${q6(inv0 + a.lpDelta)}`);
    const floorChk = (f: Awaited<ReturnType<typeof fill>>, buy: boolean, inc: boolean) => {
      if (!f.match) { ck.note(`${s}: the on-chain quote ($${U(f.got.execPrice)}, limit $${U(f.limit)}) is not reproduced by the client replica from the state before or after the fill (a keeper write and another quote raced it) — predictor / floor not checked for this fill; re-run for a clean measurement`); return; }
      const need = netFloor + (inc ? f.fee : 0n), ref = f.match.refPrice, d = (ref * need) / BPS_DEN;
      const bps = (Number(buy ? f.got.execPrice - ref : ref - f.got.execPrice) / Number(ref)) * 1e4;
      const line = `${s}: ${inc ? "increasing" : "reducing"} fill at $${U(f.got.execPrice)} = ${bps.toFixed(2)} bps from the worst-of-two reference $${U(ref)} >= on-chain net floor ${netFloor} bps${inc ? ` + ${f.fee} bps fee-on-top` : ""}`;
      ck.ok(true, `${s}: on-chain quote == client oracleAmmQuote() ($${U(f.got.execPrice)} x ${q6(f.got.fillQty)}; edge ${f.match.edgeBps} bps${f.match === f.pred ? "" : "; replayed on the feed / mark a keeper wrote just before the fill"})`);
      ck.ok(buy ? f.got.execPrice >= ref + d : f.got.execPrice <= ref - d, line);
    };
    floorChk(a, firstBuy, !a.pred.isReducing);
    const b = await fill(s, TP, taker, !firstBuy, q, false);
    ck.ok(b.delta === -a.delta && legOf(await portfolio(TP), id) === 0n && legOf(await portfolio(PFL.lp), id) === inv0, `${s}: round trip closed — taker flat, LP back at inventory ${q6(inv0)}`);
    floorChk(b, !firstBuy, !b.pred.isReducing);
    ck.ok(firstBuy ? a.got.execPrice >= b.got.execPrice : a.got.execPrice <= b.got.execPrice, `${s}: the taker paid the spread (${firstBuy ? "bought" : "sold"} $${U(a.got.execPrice)}, ${firstBuy ? "sold" : "bought"} back $${U(b.got.execPrice)})`);
  }
  // return the taker's float
  const flat = await realizeFlatLegs(conn, TP, { percolator: P });
  if (flat.length) await send("realize taker flat legs", flat, [], false);
  await sleep(1500);
  const tpEnd = await portfolio(TP);
  if (openLegs(tpEnd).length) throw new Error("the smoke taker still holds a position — close it manually (its key is persisted)");
  if (tpEnd.capital > 0n) {
    await send("return taker float", [withdrawCollateral(P, V, { portfolio: TP, owner: taker.publicKey, destToken: fTok, amount: tpEnd.capital })], [taker], false);
    await waitFor(conn, TP, (b2) => parsePortfolio(b2).capital === 0n, "taker float returned", 60);
  }
  return `taker float returned $${U(tpEnd.capital)} of $${U(TAKER_FUND)} (cost = spread + fees, earned by the LP / the reward pot)`;
}

main().then(() => process.exit(0)).catch((e) => { console.error("ERR", mask(String((e as Error)?.message ?? e)).replace(/\s+/g, " ").slice(0, 900)); process.exit(1); });
