/** Round-4 AMM vault MIGRATION to the b8208ca OracleAmmMatcher (fee-on-top quotes, anti-spoof toxic-flow state,
 *  1,744 B ctx). The b8208ca program rejects the live 1,584 B (3faf5b3) ctx — every op requires dataLen == 1,744 — so
 *  the vault needs a NEW ctx; the LP portfolio, its funds and its inventory stay where they are.
 *
 *  DRY by default (reads + simulations only, prints the plan and the upgrade command); `--live` sends.
 *  IDEMPOTENT / CRASH-SAFE like lean-mainnet-r4-eth.ts: the new ctx address is recorded as pending BEFORE its atomic
 *  create+init transaction and adopted on the next run; every step checks on-chain state first; a second run sends
 *  no setup transaction. Nothing is ever withdrawn or deposited (only the smoke taker's float moves, and comes back).
 *
 *  Steps: 0 preflight: the matcher program's on-chain code must be the b8208ca build (sha256 checked)
 *         1 new OracleAmm ctx [BTC, ETH]: create + InitOracleAmm in ONE tx. Params are COPIED from the live ctx
 *           (spreads, skew, cross-beta, impacts, adaptive pads, per-market caps, feed accounts, corrGroup); the
 *           program reads each market's tradeFeeBps itself (fee-on-top); maxFeedAge is NEW and tight (AMM_MAX_FEED_AGE,
 *           default 150 slots ~ 60 s; IMMUTABLE once created)
 *         2 SetPortfolioMatcher: LP -> new ctx (allowed with inventory)   3 manifest: ammVault -> new ctx, old one kept
 *           under ammVault.previousCtx   4 smoke (single-signer taker on BTC and ETH: on-chain quote == client predictor,
 *           minimum half-spread, fee-on-top, anti-spoof, pair trade)   5 report
 *
 *  The matcher program: by default the SAME program id is expected to have been upgraded in place (manifest
 *  "oracleAmmMatcher"). To migrate with ZERO downtime deploy b8208ca to a FRESH program id instead and put it in the
 *  manifest as "oracleAmmMatcherNext" (or env ORACLE_AMM_MATCHER_NEXT): the old program + ctx keep quoting until step 2.
 *
 *  Env: SOLANA_RPC_URL (required), LEAN_MANIFEST (default lean-mainnet-r4.json), FUNDER_KEYPAIR, ORACLE_KEYPAIR
 *       (needed for the smoke: it keeps the feeds inside the tight maxFeedAge while it trades),
 *       (NOTE with keepers running: a keeper feed write landing between the smoke's read and its fill makes "on-chain quote ==
 *       predictor" fail spuriously — just re-run; the fills themselves are unaffected.)
 *       AMM_MAX_FEED_AGE (150), AMM_MIN_HALF_SPREAD_BPS (manifest ammMinHalfSpreadBps ?? 20), AMM_<PARAM> overrides
 *       (AMM_BASE_SPREAD_BPS, AMM_REDUCE_SPREAD_BPS, AMM_MAX_SKEW_BPS, AMM_CROSS_BETA_BPS, …; default = the live ctx's value),
 *       SMOKE_TAKER_USD (3), CONFIRM_MAINNET=yes (required with --live on mainnet-beta), SKIP_PROGRAM_HASH_CHECK=1 (devnet only)
 *  Flags: --live, --no-smoke */
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddress, getAccount } from "@solana/spl-token";
import * as fs from "fs";
import {
  GENESIS, LEAN_MAINNET, LEAN_DEVNET, PORTFOLIO_SIZE, ORACLE_AMM_CTX_SIZE, MAGIC, TRADE_MODE, SIDE, BPS_DEN, POS_SCALE,
  initPortfolio, depositCollateral, withdrawCollateral, refreshLeg, setPortfolioMatcher, oracleAmmInit, oracleAmmQuoteIx, getOracleAmmRev, oracleAmmRevIsE3, customFeedWrite, tradeWithMatcher,
  oracleAmmTradeFresh, withLegRefresh, realizeFlatLegs, parseMarket, parsePortfolio, parseOracleAmmCtx, oracleAmmQuote, oracleAmmSlotFor, oracleAmmMinHalfSpreadBps,
  oracleAmmFeedBandBps, clampFeedToMark, readOracleFeed, openLegs, accountKind, type Portfolio, type VaultAccounts, type OracleAmmCtx,
} from "../src/lean/index.js";
import {
  HOME, U, mask, parseUsd, loadKp, makeConn, sendTx, newAccountIx, acct, waitFor, readManifest, writeManifest, Checks, customCode, errName,
  pflValue, legOf, conservation, crossCheckedSpot, programCodeHash, detectOracleAmmRev, deriveDexVault, sleep,
} from "./_r4-eth-lib.js";

const argv = process.argv.slice(2);
const LIVE = argv.includes("--live"), SMOKE = !argv.includes("--no-smoke");
const env = (k: string, d: string) => (process.env[k] === undefined || process.env[k] === "" ? d : process.env[k]!);
const MANI_PATH = env("LEAN_MANIFEST", "lean-mainnet-r4.json");
const TAKER_FUND = parseUsd(env("SMOKE_TAKER_USD", "3"));
const SMOKE_QTY = { BTC: 100n, ETH: 3_000n } as const;
/** expected deployed code: percolator-lean b8208ca oracle_amm_matcher.so */
const EXPECT = { len: 24_416, sha256: "b5c3b57a70890a511c06ac21286118ece6fc356efb20da0a38923413848fc80d", so: "/home/ubuntu/build-tree/staging/b8208ca/oracle_amm_matcher.so" } as const;
type Sym = "BTC" | "ETH";
const SYMS: Sym[] = ["BTC", "ETH"];

if (!process.env.SOLANA_RPC_URL) throw new Error("set SOLANA_RPC_URL");
const conn: Connection = makeConn(process.env.SOLANA_RPC_URL);
const m = readManifest(MANI_PATH);
const save = () => writeManifest(MANI_PATH, m);
const funder = loadKp(env("FUNDER_KEYPAIR", `${HOME}/.config/solana/id.json`));
const ORACLE_PATH = env("ORACLE_KEYPAIR", `${HOME}/.config/solana/lean-mainnet-r4-oracle.json`);
const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex), MINT = new PublicKey(m.usdc);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const O = funder.publicKey;
if (!m.ammVault?.oracleAmm || !m.markets?.ETH?.market) throw new Error("the manifest has no OracleAmm vault / ETH market — run lean-mainnet-r4-eth.ts first");
const LP = new PublicKey(m.ammVault.lpPortfolio);
const MKT = (s: Sym) => new PublicKey(m.markets[s].market), FEED = (s: Sym) => new PublicKey(m.markets[s].ammFeed.account), FEEDP = new PublicKey(m.feedProgram);
const AMM = new PublicKey(env("ORACLE_AMM_MATCHER_NEXT", m.oracleAmmMatcherNext ?? m.oracleAmmMatcher));
const G = (m.ammMigration ??= {}) as any;   // migration bookkeeping
G.pending ??= {};
const FLOOR_CFG = BigInt(env("AMM_MIN_HALF_SPREAD_BPS", String(m.ammMinHalfSpreadBps ?? 20)));
const MAX_FEED_AGE = BigInt(env("AMM_MAX_FEED_AGE", "150"));
const ck = new Checks();
const bareChecked = new Set<string>();
let setupTxs = 0;
const send = async (what: string, ixs: TransactionInstruction[], signers: Keypair[] = [], setup = true) => {
  if (!LIVE) throw new Error(`BUG: tried to send "${what}" in DRY mode`);
  const sig = await sendTx(conn, funder, ixs, signers);
  if (setup) setupTxs++;
  console.log(`    tx ${what}: ${sig.slice(0, 20)}…`);
  return sig;
};
const market = async (k: PublicKey) => parseMarket((await acct(conn, k))!);
const portfolio = async (k: PublicKey) => parsePortfolio((await acct(conn, k))!);
async function consv(tag: string) { const c = await conservation(conn, P, DEX); ck.ok(c.ok, `conservation V==SPL==C+I+R+S+Rew ${tag} (${c.line})`); }
async function step(name: string, fn: () => Promise<string>) {
  console.log(`\n[${name}]`);
  if (LIVE) await consv(`before ${name}`);
  const r = await fn();
  console.log(`  -> ${r}`);
  if (LIVE) await consv(`after ${name}`);
}
/** signed bigint division truncating toward -infinity for negatives is not needed: PnL is rounded against the holder */
const sdiv = (a: bigint, b: bigint) => (a >= 0n ? a / b : -((-a + b - 1n) / b));
/** LIVE value of the LP without sending anything: stored value + the PnL each open leg accrued since its last RefreshLeg
 *  (rawBasis * (K_side - entryK) / 1e6, losses rounded up). Also returns K per leg market for a later drift computation. */
async function lpLive(p: Portfolio) {
  const k = new Map<string, Awaited<ReturnType<typeof market>>>();
  let unsettled = 0n;
  const legs: { market: PublicKey; side: number; rawBasis: bigint; kAtStart: bigint }[] = [];
  for (const l of openLegs(p)) {
    const mk = await market(l.market);
    k.set(l.market.toBase58(), mk);
    const kSide = l.side === SIDE.LONG ? mk.kLong : mk.kShort;
    unsettled += sdiv(l.rawBasis * (kSide - l.entryK), POS_SCALE);
    legs.push({ market: l.market, side: l.side, rawBasis: l.rawBasis, kAtStart: kSide });
  }
  return { value: pflValue(p) + unsettled, unsettled, legs, k };
}
/** refresh open legs + realize flat-leg PnL so the stored value is current (permissionless instructions) */
async function refreshedLp(sendIt: boolean): Promise<Portfolio> {
  const p = await portfolio(LP);
  if (!sendIt) return p;
  const ixs = [...openLegs(p).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: LP })), ...(await realizeFlatLegs(conn, LP, { percolator: P }))];
  if (!ixs.length) return p;
  const slot0 = await conn.getSlot("confirmed");
  await send("refresh LP", ixs, [], false);
  for (let i = 0; i < 20; i++) { const q = await portfolio(LP); if (openLegs(q).every((l) => Number(l.lastRefreshSlot) >= slot0)) return q; await sleep(600); }
  return portfolio(LP);
}

/** Sweep the client replica over the state space with the ON-CHAIN params: tightest quoted half-spread over the worst-of-two reference. */
function sweepFloor(c: OracleAmmCtx, floor: bigint, bandFloor: bigint, marks: Record<Sym, bigint>, maxMoveBps: bigint) {
  const band = oracleAmmFeedBandBps(maxMoveBps, bandFloor);
  let n = 0, bad = 0, minBps = Infinity, minNet = Infinity;
  const lg = (marketId: bigint, signed: bigint, lockedMm = 0n) => ({ index: 0, side: signed > 0n ? SIDE.LONG : signed < 0n ? SIDE.SHORT : SIDE.FLAT, sideName: "flat" as const, marketId, market: PublicKey.default,
    rawBasis: signed < 0n ? -signed : signed, entryK: 0n, posPnl: 0n, cachedMm: 0n, cachedIm: 0n, lastRefreshSlot: 0n, lockedMm });
  c.slots.forEach((slot, i) => {
    const other = c.slots[1 - i], mark = marks[i ? "ETH" : "BTC"];
    for (const invStep of [-10n, -7n, -4n, -1n, 0n, 1n, 4n, 7n, 10n]) for (const otherSide of [-1n, 0n, 1n]) for (const flow of [0n, 500_000n, 1_000_000n, 1_500_000n, 2_000_000n])
      for (const feedOff of [-band, 0n, band]) for (const buy of [true, false]) for (const qty of [1n, slot.maxFillQty]) {
        const inv = (slot.maxInvQty * invStep) / 10n;
        const legs = [lg(slot.marketId, inv), ...(other && otherSide !== 0n ? [lg(other.marketId, otherSide * other.maxInvQty, 50_000_000_000n)] : [])];
        // the stored "last inventory" equals the current one (no pending authenticated flow) so the sampled flow state is the one applied
        const ctx: OracleAmmCtx = { ...c, slots: c.slots.map((s2, j) => (j === i ? { ...s2, flowEwmaBiased: flow, volEwmaBps: flow === 0n ? 0n : 37n, lastQuoteSlot: 1_000n, lastFeedPrice: mark, lastAmmInv: inv < 0n ? -inv : inv, lastAmmSide: inv > 0n ? SIDE.LONG : inv < 0n ? SIDE.SHORT : SIDE.FLAT } : s2)) };
        let q;
        try { q = oracleAmmQuote(ctx, { capital: 1_000_000_000_000n, totalLockedMm: 0n, legs }, { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: slot.marketId, maxQty: qty, markPrice: mark, maxMoveBps, feed: { price: mark + (mark * feedOff) / BPS_DEN, conf: 0n }, slot: 1_010n }); }
        catch { continue; }
        n++;
        const d = (q.refPrice * floor) / BPS_DEN;
        if (!(buy ? q.execPrice >= q.refPrice + d : q.execPrice <= q.refPrice - d)) bad++;
        const bps = (Number(buy ? q.execPrice - q.refPrice : q.refPrice - q.execPrice) / Number(q.refPrice)) * 1e4;
        minBps = Math.min(minBps, bps);
        minNet = Math.min(minNet, bps - Number(q.parts.fee));      // what the LP keeps after paying the open fee on an increasing fill
      }
  });
  return { n, bad, minBps, minNet };
}

async function main() {
  // ================================================================ 0. preflight (read-only)
  const genesis = await conn.getGenesisHash();
  const cluster = genesis === GENESIS.mainnet ? "mainnet-beta" : genesis === GENESIS.devnet ? "devnet" : "unknown";
  console.log(`${LIVE ? "LIVE" : "DRY"} AMM vault migration to OracleAmmMatcher b8208ca on ${cluster}; manifest ${MANI_PATH}`);
  if (cluster === "unknown") throw new Error("unknown cluster");
  if (cluster === "mainnet-beta") {
    if (!P.equals(LEAN_MAINNET.percolator)) throw new Error("mainnet RPC but the manifest is not the round-4 mainnet manifest");
    if (LIVE && process.env.CONFIRM_MAINNET !== "yes") throw new Error("refusing to send on mainnet-beta without CONFIRM_MAINNET=yes");
  } else if (P.equals(LEAN_MAINNET.percolator) || P.equals(LEAN_DEVNET.percolator)) throw new Error("devnet RPC with a live/shared program id in the manifest");

  const lp0 = await portfolio(LP);
  if (!lp0.owner.equals(O) || !lp0.dex.equals(DEX)) throw new Error("the AMM LP portfolio is not funder-owned on this DEX");
  const mk0 = { BTC: await market(MKT("BTC")), ETH: await market(MKT("ETH")) };
  for (const s of SYMS) if (mk0[s].statusName !== "Active") throw new Error(`${s} market is ${mk0[s].statusName}`);
  let oracle: Keypair | null = null;
  try { oracle = loadKp(ORACLE_PATH); } catch { if (LIVE && SMOKE) throw new Error("cannot load ORACLE_KEYPAIR (needed by the smoke; use --no-smoke to migrate without it)"); }
  // The smoke only uses this key to write the AMM Custom feeds, so it must be the FEED authority. Since the Pyth rotation the
  // market's oracleAuth is the oracle_adapter PDA (not a keypair), so compare against the manifest's feed authority instead.
  const feedAuth = new PublicKey(m.markets?.BTC?.ammFeed?.authority ?? mk0.BTC.oracleAuth.toBase58());
  if (oracle && !oracle.publicKey.equals(feedAuth)) throw new Error("ORACLE_KEYPAIR is not the AMM feed authority");
  const fTok = await getAssociatedTokenAddress(MINT, O);
  const wallet = (await getAccount(conn, fTok)).amount;
  const slotNow = BigInt(await conn.getSlot("confirmed"));
  for (const s of SYMS) if (slotNow - mk0[s].lastOracleSlot > (mk0[s].maxStaleness * 8n) / 10n) throw new Error(`${s} oracle is older than 0.8 x maxStaleness: wait for the keeper`);

  // ---- current vault
  const oldCtxKey = new PublicKey(G.previousCtx ?? m.ammVault.ctx);
  const curCtxKey = new PublicKey(m.ammVault.ctx);
  const oldInfo = await conn.getAccountInfo(oldCtxKey, "confirmed");
  if (!oldInfo) throw new Error(`old ctx ${oldCtxKey.toBase58()} not found`);
  const oldCtx = parseOracleAmmCtx(Buffer.from(oldInfo.data));
  console.log(`current vault: LP ${LP.toBase58()} value $${U(pflValue(lp0))} (capital $${U(lp0.capital)}, inventory ${lp0.legs.filter((l) => l.rawBasis > 0n).map((l) => `${l.sideName} ${l.rawBasis} @id ${l.marketId}`).join(", ") || "flat"}) bound to ${lp0.matcherCtx.toBase58()}`);
  console.log(`  ctx to migrate FROM: ${oldCtxKey.toBase58()} (${oldInfo.data.length} B, layout ${oldCtx.layout}, program ${oldInfo.owner.toBase58()}) maxFeedAge ${oldCtx.slots.map((s) => s.maxFeedAge).join("/")}`);
  if (oldCtx.allowedCount !== 2 || oldCtx.allowedMarkets[0] !== mk0.BTC.marketId || oldCtx.allowedMarkets[1] !== mk0.ETH.marketId) throw new Error("the live ctx is not [BTC, ETH]");

  // ---- the matcher program must be the b8208ca build
  // (b8cca72 = the same 1,744 B ctx layout with the Hawkes time-decay vol: accepted too; the client predictor is switched
  //  to whichever revision is deployed, so "quote == predictor" and the anti-spoof check hold for both)
  const det = await detectOracleAmmRev(conn, AMM);
  const h = await programCodeHash(conn, AMM, EXPECT.len);
  const hashOk = det.rev !== null;
  const inPlace = AMM.equals(oldInfo.owner);
  console.log(`  matcher program ${AMM.toBase58()} (${inPlace ? "the SAME id as the live ctx's program: in-place upgrade" : "a NEW program id: zero-downtime migration"}) code sha256 ${det.sha256 ? det.sha256.slice(0, 16) + "…" : "not deployed"} ${hashOk ? `== ${det.rev}${det.rev === "b8cca72" ? " (Hawkes time-decay vol; same ctx layout as b8208ca)" : ""}` : "!= b8208ca " + EXPECT.sha256.slice(0, 16) + "… / b8cca72"}; code capacity ${h?.codeLen ?? 0} B; upgrade authority ${h?.authority ?? "none"}`);
  const hashGate = hashOk || process.env.SKIP_PROGRAM_HASH_CHECK === "1";
  if (!hashOk) {
    console.log(`  TODO ${inPlace ? "UPGRADE IN PLACE" : "DEPLOY"} (${EXPECT.len} B${h && h.codeLen < EXPECT.len ? ` — DOES NOT FIT the ${h.codeLen} B program data: extend it first with \`solana program extend ${AMM.toBase58()} ${EXPECT.len - h.codeLen}\`` : ""}):\n` +
      `       ~/.local/agave-latest/bin/solana program deploy ${EXPECT.so} --program-id ${inPlace ? AMM.toBase58() : "<NEW-keypair.json> --max-len 48832"} -u <RPC> -k ~/.config/solana/id.json --upgrade-authority ~/.config/solana/id.json`);
    if (inPlace) console.log("       NOTE: from the moment the program is upgraded in place until step 2 of this script lands, the vault does NOT quote (the b8208ca program rejects the 1,584 B ctx with InvalidAccountData). Funds are untouched. Run this script right after the upgrade.");
    if (LIVE && !hashGate) throw new Error("the matcher program is not the b8208ca build (see above)");
  }
  if (h && h.authority !== O.toBase58()) console.log("  NOTE the matcher program's upgrade authority is not the funder");

  // ---- params: copied from the live ctx (env overrides), fee-on-top read by the program, NEW tight maxFeedAge
  const fees = { BTC: mk0.BTC.tradeFeeBps, ETH: mk0.ETH.tradeFeeBps };
  // operator policy: LP net floor >= AMM_FLOOR_FEE_MULT (default 5) x the highest trade fee of the vault's markets
  const byFee = BigInt(env("AMM_FLOOR_FEE_MULT", "5")) * (fees.BTC > fees.ETH ? fees.BTC : fees.ETH);
  const FLOOR = FLOOR_CFG > byFee ? FLOOR_CFG : byFee;
  const eb = (k: string, d: bigint) => BigInt(env(k, d.toString()));
  const params = {
    baseSpreadBps: eb("AMM_BASE_SPREAD_BPS", oldCtx.baseSpreadBps), reduceSpreadBps: eb("AMM_REDUCE_SPREAD_BPS", oldCtx.reduceSpreadBps), maxSkewBps: eb("AMM_MAX_SKEW_BPS", oldCtx.maxSkewBps),
    impactBps: eb("AMM_IMPACT_BPS", oldCtx.impactBps), confMultBps: eb("AMM_CONF_MULT_BPS", oldCtx.confMultBps), maxUtilBps: eb("AMM_MAX_UTIL_BPS", oldCtx.maxUtilBps),
    crossBetaBps: Number(eb("AMM_CROSS_BETA_BPS", oldCtx.crossBetaBps)), toxicFlowMaxBps: Number(eb("AMM_TOXIC_FLOW_MAX_BPS", oldCtx.toxicFlowMaxBps)), basisSurchargeBps: Number(eb("AMM_BASIS_SURCHARGE_BPS", oldCtx.basisSurchargeBps)),
    quadImpactBps: Number(eb("AMM_QUAD_IMPACT_BPS", oldCtx.quadImpactBps)), volMultBps: Number(eb("AMM_VOL_MULT_BPS", oldCtx.volMultBps)), ewmaDecaySlots: Number(eb("AMM_EWMA_DECAY_SLOTS", oldCtx.ewmaDecaySlots)),
  };
  // minimum half-spread with fee-on-top: taker-facing = min(base - crossBeta + fee, reduce - maxSkew); the LP additionally pays
  // the open fee on increasing fills, so its NET edge = min(base - crossBeta, reduce - maxSkew). Require the NET bound >= floor.
  const planned = { ...params, crossBetaBps: BigInt(params.crossBetaBps), layout: "b8208ca", slots: [{ tradeFeeBps: fees.BTC }, { tradeFeeBps: fees.ETH }] };
  const grossMin = oracleAmmMinHalfSpreadBps(planned), netMin = oracleAmmMinHalfSpreadBps(planned, { net: true });
  console.log(`  planned params: base ${params.baseSpreadBps} reduce ${params.reduceSpreadBps} maxSkew ${params.maxSkewBps} crossBeta ${params.crossBetaBps} impact ${params.impactBps} quad ${params.quadImpactBps} toxicFlowMax ${params.toxicFlowMaxBps} basisSurcharge ${params.basisSurchargeBps} volMult ${params.volMultBps} ewmaDecaySlots ${params.ewmaDecaySlots} confMult ${params.confMultBps} maxUtil ${params.maxUtilBps}`);
  console.log(`  fee-on-top (read by the program from each Market): BTC ${fees.BTC} bps, ETH ${fees.ETH} bps; maxFeedAge ${MAX_FEED_AGE} slots (was ${oldCtx.slots[0].maxFeedAge}); minimum half-spread: quoted ${grossMin} bps (increasing fills >= ${params.baseSpreadBps - BigInt(params.crossBetaBps) + (fees.BTC < fees.ETH ? fees.BTC : fees.ETH)}, reducing >= ${params.reduceSpreadBps - params.maxSkewBps}), LP net of its own open fee ${netMin} bps; floor ${FLOOR} bps`);
  // The price cap at mark x (1 +/- maxMove) can clip an increasing quote; for the LP's NET edge (after the fee-on-top it pays
  // away) to stay >= floor there too, the feed must stay within maxMove - (floor + fee) - 2 bps of the mark: the keepers
  // read this "band floor" from the manifest (ammVault.feedBandFloorBps).
  const BAND_FLOOR = FLOOR + (fees.BTC > fees.ETH ? fees.BTC : fees.ETH);
  if (netMin < FLOOR) throw new Error(`params break the minimum half-spread: LP net edge ${netMin} bps < floor ${FLOOR} bps`);
  if (FLOOR + 2n >= mk0.BTC.maxMoveBps) throw new Error("floor does not fit inside the market's maxMoveBps band");
  console.log(`  wallet USDC $${U(wallet)}${SMOKE ? ` (smoke taker float $${U(TAKER_FUND)}, returned)` : ""}`);
  if (LIVE && SMOKE && wallet < TAKER_FUND + 100_000n) throw new Error("wallet USDC is short for the smoke taker float (use --no-smoke)");
  if (!LIVE) console.log("\n  (DRY: the steps below only report what --live would do)");
  const lpValue0 = pflValue(lp0), lpCap0 = lp0.capital;
  // mark-aware baseline: stored value + the PnL every open leg has accrued since its last RefreshLeg (K_side - entryK),
  // i.e. what the value WOULD be after a refresh at the current marks — without sending anything
  const live0 = await lpLive(lp0);

  // ================================================================ 1. new ctx (create + init in one tx)
  let CTX: PublicKey | null = pub(G.newCtx);
  await step("1 new OracleAmm ctx (1,744 B, b8208ca) [BTC, ETH]", async () => {
    const ready = (b: Buffer) => b.length === ORACLE_AMM_CTX_SIZE && b.readUInt32LE(0) === MAGIC.MRET;
    if (CTX) { const b = await acct(conn, CTX); if (!b || !ready(b)) throw new Error(`manifest records the new ctx ${CTX.toBase58()} but it is missing / not initialised`); }
    else if (G.pending.newCtx) {
      const b = await acct(conn, new PublicKey(G.pending.newCtx));
      if (b && ready(b)) { CTX = new PublicKey(G.pending.newCtx); G.newCtx = G.pending.newCtx; delete G.pending.newCtx; if (LIVE) save(); console.log(`    adopted ctx ${CTX.toBase58()} (created by an interrupted run)`); }
      else if (LIVE) { delete G.pending.newCtx; save(); }
    }
    let created = false;
    if (!CTX) {
      const a = await newAccountIx(conn, O, ORACLE_AMM_CTX_SIZE, AMM);
      const init = oracleAmmInit(AMM, { ctx: a.kp.publicKey, owner: O, percolator: P, ...params,
        markets: SYMS.map((s, i) => ({ marketId: mk0[s].marketId, market: MKT(s), feed: oldCtx.slots[i].feedAccount, feedType: oldCtx.slots[i].feedType, corrGroup: oldCtx.slots[i].corrGroup,
          feedId: oldCtx.slots[i].pinFeedId ? oldCtx.slots[i].feedId : undefined, maxInvQty: eb(`AMM_${s}_MAX_INV`, oldCtx.slots[i].maxInvQty), maxFillQty: eb(`AMM_${s}_MAX_FILL`, oldCtx.slots[i].maxFillQty),
          maxFeedAge: MAX_FEED_AGE, maxConfBps: oldCtx.slots[i].maxConfBps })) });
      if (!hashGate) return `TODO create + init the new ctx (needs the b8208ca program first)`;
      // ask the DEPLOYED program first (no signatures, nothing sent)
      const sim = await conn.simulateTransaction(new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(a.ix, init));
      if (sim.value.err) { const msg = `InitOracleAmm is rejected by the on-chain program: ${JSON.stringify(sim.value.err)} ${(sim.value.logs ?? []).slice(-2).join(" | ").slice(0, 200)}`; if (LIVE) throw new Error(msg); return `BLOCKED — ${msg}`; }
      if (!LIVE) return `TODO create + InitOracleAmm in one tx (simulation OK, ${sim.value.unitsConsumed} CU; rent ${((await conn.getMinimumBalanceForRentExemption(ORACLE_AMM_CTX_SIZE)) / 1e9).toFixed(6)} SOL)`;
      G.pending.newCtx = a.kp.publicKey.toBase58(); G.startedAt ??= new Date().toISOString(); save();
      await send("createAccount(ctx) + InitOracleAmm", [a.ix, init], [a.kp]);
      await waitFor(conn, a.kp.publicKey, ready, "new ctx");
      CTX = a.kp.publicKey; G.newCtx = CTX.toBase58(); delete G.pending.newCtx; save(); created = true;
    }
    const info = (await conn.getAccountInfo(CTX, "confirmed"))!;
    const c = parseOracleAmmCtx(Buffer.from(info.data));
    ck.ok(info.owner.equals(AMM) && c.layout === "b8208ca" && (c.owner === null || c.owner.equals(O)) && !c.paused && !!c.percolatorProgram?.equals(P), `new ctx: owned by the b8208ca-layout matcher program, ctx owner = ${c.owner === null ? "ZERO (burned: params frozen)" : "funder"}${getOracleAmmRev() === "e3e534d" ? " (ignored by the e3e534d matcher: params frozen)" : ""}, pinned percolator program, not paused`);
    ck.ok(c.allowedCount === 2 && c.allowedMarkets[0] === mk0.BTC.marketId && c.allowedMarkets[1] === mk0.ETH.marketId, `new ctx: immutable allowlist = [BTC ${mk0.BTC.marketId}, ETH ${mk0.ETH.marketId}]`);
    ck.ok(SYMS.every((s, i) => c.slots[i].feedAccount.equals(FEED(s)) && c.slots[i].feedOwner.equals(FEEDP) && c.slots[i].feedType === oldCtx.slots[i].feedType && c.slots[i].corrGroup === oldCtx.slots[i].corrGroup), "new ctx: same pinned feed accounts / feed program / corrGroup as the old ctx");
    ck.ok(SYMS.every((s, i) => c.slots[i].tradeFeeBps === fees[s]), `new ctx: fee-on-top = each market's tradeFeeBps (BTC ${c.slots[0].tradeFeeBps}, ETH ${c.slots[1].tradeFeeBps} bps), read by the program`);
    ck.ok(c.slots.every((s2) => s2.maxFeedAge === MAX_FEED_AGE) || !created, `new ctx: maxFeedAge ${c.slots.map((s2) => s2.maxFeedAge).join("/")} slots (IMMUTABLE)`);
    const same = (["baseSpreadBps", "reduceSpreadBps", "maxSkewBps", "impactBps", "confMultBps", "maxUtilBps", "crossBetaBps", "toxicFlowMaxBps", "basisSurchargeBps", "quadImpactBps", "volMultBps", "ewmaDecaySlots"] as const).filter((k) => c[k] !== oldCtx[k]);
    const capsSame = c.slots.every((s2, i) => s2.maxInvQty === oldCtx.slots[i].maxInvQty && s2.maxFillQty === oldCtx.slots[i].maxFillQty);
    if (same.length || !capsSame) ck.note(`new ctx differs from the old one in: ${[...same.map((k) => `${k} ${oldCtx[k]} -> ${c[k]}`), ...(capsSame ? [] : ["per-market caps"])].join(", ")}`);
    else ck.ok(true, "new ctx: spreads / skew / cross-beta / impacts / adaptive pads / per-market caps identical to the old ctx");
    const net = oracleAmmMinHalfSpreadBps(c, { net: true }), gross = oracleAmmMinHalfSpreadBps(c);
    ck.ok(net >= FLOOR, `minimum half-spread from the ON-CHAIN params: quoted >= ${gross} bps, LP net of the open fee >= ${net} bps; floor ${FLOOR} bps (= max(${FLOOR_CFG}, ${env("AMM_FLOOR_FEE_MULT", "5")} x tradeFeeBps))`);
    const sw = sweepFloor(c, FLOOR, BAND_FLOOR, { BTC: mk0.BTC.markPrice, ETH: mk0.ETH.markPrice }, mk0.BTC.maxMoveBps);
    ck.ok(sw.bad === 0 && sw.minNet >= Number(FLOOR) - 1e-3 /* integer price rounding */, `quote sweep: ${sw.n} quotes (feed at mark and at both edges of the +/-${oracleAmmFeedBandBps(mk0.BTC.maxMoveBps, BAND_FLOOR)} bps band) — tightest quoted half-spread ${sw.minBps.toFixed(2)} bps, tightest net of fee-on-top ${sw.minNet.toFixed(2)} bps, none below ${FLOOR} bps`);
    return `${created ? "created" : "exists"} ${CTX.toBase58()} maxFeedAge ${c.slots[0].maxFeedAge}; ` + c.slots.map((s2, i) => `${SYMS[i]} fee ${s2.tradeFeeBps} maxInv ${s2.maxInvQty} maxFill ${s2.maxFillQty}`).join(", ");
  });

  // ================================================================ 2. re-bind the LP
  await step("2 SetPortfolioMatcher: AMM LP -> new ctx", async () => {
    const lp = await portfolio(LP);
    if (!CTX) return `TODO re-bind LP (now bound to ${lp.matcherCtx.toBase58().slice(0, 8)}…)`;
    let did = false;
    if (!lp.matcherCtx.equals(CTX)) {
      if (!lp.matcherCtx.equals(oldCtxKey)) throw new Error(`LP is bound to ${lp.matcherCtx.toBase58()}, neither the old nor the new ctx — investigate`);
      if (!LIVE) return `TODO re-bind LP from ${oldCtxKey.toBase58().slice(0, 8)}… to ${CTX.toBase58().slice(0, 8)}… (inventory ${lp.legs.filter((l) => l.rawBasis > 0n).map((l) => `${l.sideName} ${l.rawBasis}`).join(", ") || "flat"} is kept)`;
      await send("SetPortfolioMatcher", [setPortfolioMatcher(P, { portfolio: LP, owner: O, matcherCtx: CTX })]);
      await waitFor(conn, LP, (b) => parsePortfolio(b).matcherCtx.equals(CTX!), "LP re-bound");
      did = true;
    }
    const after = await portfolio(LP);
    ck.ok(after.matcherCtx.equals(CTX), `LP ${LP.toBase58().slice(0, 8)}… is bound to the new ctx (inventory kept: ${after.legs.filter((l) => l.rawBasis > 0n).map((l) => `${l.sideName} ${l.rawBasis} @id ${l.marketId}`).join(", ") || "flat"})`);
    ck.ok(after.capital === lpCap0 || !did, `LP capital untouched by the re-bind ($${U(after.capital)})`);
    return did ? "re-bound" : "already bound";
  });

  // ================================================================ 3. manifest
  await step("3 manifest", async () => {
    if (!CTX) return "TODO point ammVault at the new ctx, keep the old one under ammVault.previousCtx";
    const lp = await portfolio(LP);
    if (!lp.matcherCtx.equals(CTX)) return "TODO (LP not re-bound yet)";
    const c = parseOracleAmmCtx((await acct(conn, CTX))!);
    const prevJson = JSON.stringify(m.ammVault);
    G.previousCtx ??= oldCtxKey.toBase58();
    const prev = m.ammVault.ctx === CTX.toBase58() ? { previousCtx: m.ammVault.previousCtx, previousMatcherProgram: m.ammVault.previousMatcherProgram, previousLayout: m.ammVault.previousLayout }
      : { previousCtx: m.ammVault.ctx, previousMatcherProgram: m.ammVault.matcherProgram, previousLayout: oldCtx.layout };
    m.ammVault = { kind: "OracleAmm", layout: "b8208ca", matcherProgram: AMM.toBase58(), ctx: CTX.toBase58(), lpPortfolio: LP.toBase58(), ownerKey: m.ammVault.ownerKey,
      baseSpreadBps: Number(c.baseSpreadBps), reduceSpreadBps: Number(c.reduceSpreadBps), maxSkewBps: Number(c.maxSkewBps), impactBps: Number(c.impactBps), confMultBps: Number(c.confMultBps), maxUtilBps: Number(c.maxUtilBps),
      crossBetaBps: Number(c.crossBetaBps), toxicFlowMaxBps: Number(c.toxicFlowMaxBps), basisSurchargeBps: Number(c.basisSurchargeBps), quadImpactBps: Number(c.quadImpactBps), volMultBps: Number(c.volMultBps), ewmaDecaySlots: Number(c.ewmaDecaySlots),
      halfSpreadBps: Number(c.baseSpreadBps), minHalfSpreadBps: Number(FLOOR), feeOnTop: true, feedBandFloorBps: Number(BAND_FLOOR), allowedMarketIds: c.allowedMarkets.map(String),
      markets: c.slots.map((s2, i) => ({ symbol: SYMS[i], marketId: s2.marketId.toString(), market: m.markets[SYMS[i]].market, feedType: s2.feedType, feedAccount: s2.feedAccount.toBase58(), feedProgram: s2.feedOwner.toBase58(),
        corrGroup: s2.corrGroup, tradeFeeBps: Number(s2.tradeFeeBps), maxInvQty: s2.maxInvQty.toString(), maxFillQty: s2.maxFillQty.toString(), maxFeedAge: s2.maxFeedAge.toString() })),
      oracleAmm: true, createdAt: m.ammVault.ctx === CTX.toBase58() ? m.ammVault.createdAt : new Date().toISOString(), ...prev };
    if (!AMM.equals(new PublicKey(m.oracleAmmMatcher))) { m.oracleAmmMatcherPrevious ??= m.oracleAmmMatcher; m.oracleAmmMatcher = AMM.toBase58(); delete m.oracleAmmMatcherNext; }
    const changed = JSON.stringify(m.ammVault) !== prevJson;
    if (changed && LIVE) { G.completedAt ??= new Date().toISOString(); save(); }
    ck.ok(m.ammVault.ctx === CTX.toBase58() && m.ammVault.previousCtx === oldCtxKey.toBase58(), `manifest ammVault.ctx = new ctx, ammVault.previousCtx = ${oldCtxKey.toBase58().slice(0, 8)}… (old ${m.ammVault.previousLayout} ctx; its account cannot be closed — the matcher has no close instruction — so its rent stays there)`);
    return changed ? (LIVE ? "updated (keepers must be RESTARTED: they read maxFeedAge from the manifest at startup)" : "TODO update") : "already up to date";
  });

  // ================================================================ 4. smoke
  if (SMOKE) await step("4 smoke: single-signer taker vs the migrated vault", async () => {
    if (!LIVE) return "skipped in DRY";
    if (!CTX || !(await portfolio(LP)).matcherCtx.equals(CTX)) return "skipped (migration incomplete)";
    try { return await smoke(CTX, oracle!, fTok, mk0.BTC.maxMoveBps, FLOOR, BAND_FLOOR); }
    catch (e) { ck.ok(false, `smoke aborted: ${errName(e)} — re-run to repeat it (the taker key is persisted, its float is recoverable)`); return "ABORTED (see FAIL above)"; }
  });

  // ================================================================ 5. report
  console.log("\n[5 final state]");
  const lpEnd = await refreshedLp(LIVE);
  console.log(`  LP ${LP.toBase58()} value $${U(pflValue(lpEnd))} (was $${U(lpValue0)} at the start: ${pflValue(lpEnd) >= lpValue0 ? "+" : "-"}$${U(pflValue(lpEnd) >= lpValue0 ? pflValue(lpEnd) - lpValue0 : lpValue0 - pflValue(lpEnd))}) bound to ${lpEnd.matcherCtx.toBase58()}`);
  if (CTX && lpEnd.matcherCtx.equals(CTX)) {
    // MARK-AWARE: the LP's value legitimately moves with the marks / funding on the inventory it holds, and a stored
    // (un-refreshed) start value does not even include PnL accrued before this run. Compare LIVE values (stored +
    // unsettled K PnL) and allow exactly the K move of the run on the inventory held at the start:
    //   liveEnd >= liveStart + sum_legs inv0 * (K_end - K_start)   (the smoke's own round trips return to inv0 and earn spread)
    // If a third party changed the LP's inventory during the run the drift is not attributable -> informational only.
    const liveEnd = await lpLive(lpEnd);
    let drift = 0n, notional = 0n;
    for (const l0 of live0.legs) {
      const k1 = liveEnd.k.get(l0.market.toBase58()) ?? (await market(l0.market));
      const kNow = l0.side === SIDE.LONG ? k1.kLong : k1.kShort;
      drift += sdiv(l0.rawBasis * (kNow - l0.kAtStart), POS_SCALE);
      notional += (l0.rawBasis * k1.markPrice) / POS_SCALE;
    }
    const sameInv = live0.legs.length === liveEnd.legs.length && live0.legs.every((l0) => liveEnd.legs.some((l1) => l1.market.equals(l0.market) && l1.side === l0.side && l1.rawBasis === l0.rawBasis));
    const tol = 2_000n + notional / 10_000n;                    // $0.002 + 1 bp of the inventory notional: settlement rounding
    const d = liveEnd.value - live0.value;
    const line = `LP live value $${U(live0.value)} -> $${U(liveEnd.value)} (${d >= 0n ? "+" : "-"}$${U(d >= 0n ? d : -d)}); mark/funding move on the start inventory [${live0.legs.map((l) => `${l.side === SIDE.LONG ? "+" : "-"}${l.rawBasis}`).join(", ") || "flat"}] accounts for ${drift >= 0n ? "+" : "-"}$${U(drift >= 0n ? drift : -drift)}`;
    if (sameInv) ck.ok(d >= drift - tol, `LP funds untouched: ${line}; nothing else left the LP (stored value at the start was $${U(lpValue0)}, not refreshed)`);
    else if (d >= drift - tol) ck.ok(true, `LP funds untouched: ${line} (inventory changed during the run by other takers' fills)`);
    else ck.note(`LP inventory was changed by other takers' fills during the run and the marks moved: ${line} — not attributable to this script (no deposit / withdrawal instruction was sent to the LP); re-run when the vault is quiet for a hard assertion`);
  }
  if (LIVE) await consv("at the end");
  console.log(`\nAMM-B8208CA ${LIVE ? "LIVE" : "DRY"}: ${ck.pass} ok, ${ck.fails.length} failed; setup transactions sent: ${setupTxs}`);
  if (ck.fails.length) { for (const f of ck.fails) console.log(`  FAILED: ${f}`); process.exit(1); }
}
function pub(s: string | undefined) { return s ? new PublicKey(s) : null; }

// ------------------------------------------------------------------ smoke
async function smoke(CTX: PublicKey, oracle: Keypair, fTok: PublicKey, maxMoveBps: bigint, FLOOR: bigint, BAND_FLOOR: bigint): Promise<string> {
  const X = (m.ethExpansion ??= {}) as any;
  const takerPath = `${MANI_PATH}.smoke-taker-keypair.json`;
  if (!fs.existsSync(takerPath)) fs.writeFileSync(takerPath, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  const taker = loadKp(takerPath);
  let TP = X.smokeTaker?.owner === taker.publicKey.toBase58() ? new PublicKey(X.smokeTaker.portfolio) : null;
  if (!TP || !(await acct(conn, TP))) {
    const a = await newAccountIx(conn, O, PORTFOLIO_SIZE, P);
    X.smokeTaker = { owner: taker.publicKey.toBase58(), portfolio: a.kp.publicKey.toBase58(), keyFile: "<manifest>.smoke-taker-keypair.json" }; save();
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
  const id = (s: Sym) => BigInt(m.markets[s].marketId);
  const spot = { BTC: (await crossCheckedSpot("BTC")).px, ETH: (await crossCheckedSpot("ETH")).px };
  /** The new ctx has a TIGHT maxFeedAge: keep the feed fresh while the smoke trades (normally the keeper's feed-only mode does this). */
  const freshFeed = async (s: Sym) => {
    const r = await conn.getMultipleAccountsInfoAndContext([FEED(s), MKT(s), CTX], "confirmed");
    const age = BigInt(r.context.slot) - Buffer.from(r.value[0]!.data).readBigUInt64LE(24);
    const maxAge = oracleAmmSlotFor(parseOracleAmmCtx(Buffer.from(r.value[2]!.data)), id(s))!.maxFeedAge;
    if (age * 3n < maxAge) return;
    const mk = parseMarket(Buffer.from(r.value[1]!.data));
    const before = Buffer.from(r.value[0]!.data);
    spot[s] = (await crossCheckedSpot(s)).px;                    // a fresh cross-checked spot for every refresh
    await send(`refresh ${s} feed`, [customFeedWrite(FEEDP, { feed: FEED(s), authority: oracle.publicKey, price: clampFeedToMark(spot[s], mk.markPrice, mk.maxMoveBps, BAND_FLOOR), publishSlot: BigInt(r.context.slot) })], [oracle], false);
    await waitFor(conn, FEED(s), (b) => !b.equals(before), "feed refresh");
  };
  /** slot of our last landed fill per market: a read that does not reflect it yet (RPC read lag) is retried, otherwise the
   *  replica would be fed a stale pre-state and "quote == predictor" would fail spuriously */
  const lastLanded: Record<string, bigint> = { BTC: 0n, ETH: 0n };
  const read = async (s: Sym) => {
    let r = await conn.getMultipleAccountsInfoAndContext([CTX, LP, MKT(s), FEED(s)], "confirmed");
    for (let i = 0; i < 30; i++) {
      const sl = oracleAmmSlotFor(parseOracleAmmCtx(Buffer.from(r.value[0]!.data)), id(s))!;
      if (BigInt(r.context.slot) >= lastLanded[s] && (lastLanded[s] === 0n || sl.lastQuoteSlot >= lastLanded[s] || sl.lastQuoteSlot === 0n)) break;
      await sleep(500);
      r = await conn.getMultipleAccountsInfoAndContext([CTX, LP, MKT(s), FEED(s)], "confirmed");
    }
    const ctx = parseOracleAmmCtx(Buffer.from(r.value[0]!.data)), lp = parsePortfolio(Buffer.from(r.value[1]!.data)), k = parseMarket(Buffer.from(r.value[2]!.data));
    const slot = oracleAmmSlotFor(ctx, k.marketId)!;
    const feed = readOracleFeed(slot.feedType, Buffer.from(r.value[3]!.data), slot.maxFeedAge, { slot: BigInt(r.context.slot) });
    const ramping = k.lastRampSlot !== 0n && BigInt(r.context.slot) >= k.lastRampSlot && BigInt(r.context.slot) - k.lastRampSlot <= 150n;
    return { ctx, lp, k, slot, feed, ramping, at: BigInt(r.context.slot) };
  };
  const fill = async (s: Sym, buy: boolean, qty: bigint, opts: { limit?: bigint } = {}) => {
    await freshFeed(s);
    const st = await read(s);
    const predAt = (s2: bigint) => oracleAmmQuote(st.ctx, st.lp, { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: st.k.marketId, maxQty: qty, markPrice: st.k.markPrice, maxMoveBps: st.k.maxMoveBps, isRamping: st.ramping, feed: st.feed, slot: s2 });
    const est = predAt(st.at + 2n);
    const limit = opts.limit ?? (buy ? est.execPrice + est.execPrice / 200n : est.execPrice - est.execPrice / 200n);
    const ixs = await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: TP!, taker: taker.publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MKT(s), mode: TRADE_MODE.NETTED, takerIsLong: buy, maxQty: qty, limitPrice: limit } });
    const t0 = legOf(await portfolio(TP!), st.k.marketId);
    const sig = await send(`taker ${buy ? "buys" : "sells"} ${qty} ${s}`, ixs, [taker], false);   // ONLY the taker signs the trade
    const landed = (await conn.getSignatureStatuses([sig])).value[0]?.slot;
    if (landed) lastLanded[s] = BigInt(landed);
    const pred = predAt(BigInt(landed ?? st.at));
    const tpAfter = parsePortfolio(await waitFor(conn, TP!, (b) => legOf(parsePortfolio(b), st.k.marketId) !== t0, `${s} fill`));
    const after = parseOracleAmmCtx((await acct(conn, CTX))!), sl = oracleAmmSlotFor(after, st.k.marketId)!;
    const ref = pred.refPrice, d = (ref * FLOOR) / BPS_DEN;
    return { pred, got: after.lastQuote, delta: legOf(tpAfter, st.k.marketId) - t0, floorOk: buy ? after.lastQuote.execPrice >= ref + d : after.lastQuote.execPrice <= ref - d,
      stateOk: sl.flowEwmaBiased === pred.next.flowEwmaBiased && sl.volEwmaBps === pred.next.volEwmaBps && sl.lastAmmInv === pred.next.lastAmmInv && sl.lastAmmSide === pred.next.lastAmmSide,
      bps: (Number(buy ? after.lastQuote.execPrice - ref : ref - after.lastQuote.execPrice) / Number(ref)) * 1e4 };
  };
  const lpP0 = await refreshedLp(true);
  const lp0 = pflValue(lpP0);
  const smokeLive0 = await lpLive(lpP0);
  const marks0 = { BTC: (await market(MKT("BTC"))).markPrice, ETH: (await market(MKT("ETH"))).markPrice };

  for (const s of SYMS) {
    const q = SMOKE_QTY[s];
    const inv0 = legOf(await portfolio(LP), id(s));
    const firstBuy = inv0 <= 0n;                                 // start on the inventory-INCREASING side so the unwind is always fillable
    let rej = "no error";
    try { await fill(s, firstBuy, q, { limit: firstBuy ? (await market(MKT(s))).markPrice * 99n / 100n : (await market(MKT(s))).markPrice * 101n / 100n }); } catch (e) { rej = errName(e); }
    ck.ok(/^130 /.test(rej), `${s}: taker limit beyond the AMM quote is rejected (130 execPriceClamp) — got ${rej}`);
    const a = await fill(s, firstBuy, q);
    ck.ok(a.delta === (firstBuy ? q : -q) && legOf(await portfolio(LP), id(s)) - inv0 === (firstBuy ? -q : q), `${s}: taker ${firstBuy ? "bought" : "sold"} ${Number(q) / 1e6} from the LP with ONE signature (LP inventory ${inv0} -> ${inv0 + (firstBuy ? -q : q)})`);
    ck.ok(a.got.execPrice === a.pred.execPrice && a.got.fillQty === a.pred.fillQty, `${s}: on-chain quote == client oracleAmmQuote() (exec $${U(a.got.execPrice)}, increasing fill, ref $${U(a.pred.refPrice)}, edge ${a.pred.edgeBps} bps = ${Object.entries(a.pred.parts).filter(([, v]) => v > 0n).map(([n, v]) => `${n} ${v}`).join(" + ")})`);
    ck.ok(a.pred.parts.fee === BigInt(m.ammVault.markets.find((x: any) => x.symbol === s)?.tradeFeeBps ?? (await market(MKT(s))).tradeFeeBps) && a.pred.parts.fee > 0n, `${s}: fee-on-top — the increasing quote carries the market's ${a.pred.parts.fee} bps trade fee on top of the spread`);
    ck.ok(a.floorOk, `${s}: increasing fill ${a.bps.toFixed(2)} bps from the worst-of-two reference >= floor ${FLOOR} bps`);
    ck.ok(a.stateOk, `${s}: adaptive state written on-chain == predicted (authenticated LP inventory ${a.pred.next.lastAmmSide === SIDE.LONG ? "long" : a.pred.next.lastAmmSide === SIDE.SHORT ? "short" : "flat"} ${a.pred.next.lastAmmInv}, flow ${a.pred.next.flowEwmaBiased})`);
    // anti-spoof: a DIRECT OracleAmmQuote (no trade) can only move the adaptive state the way ANY next quote would —
    // slot decay + the AUTHENTICATED change of the LP's real inventory since the last state write (here: the fill just
    // above, which the program only books at the next quote) — never by the size / side the caller claims.
    // The program stores its own Clock slot in `lastQuoteSlot` when it writes the state, so each simulation's slot is
    // read back from its result and the replica is evaluated at EXACTLY that slot. (Two simulations usually run in
    // different slots, so their EWMAs legitimately differ by one slot of decay: comparing them with each other, or
    // with a replica evaluated around the READ slot, fails spuriously on a slower RPC — the 2026-11-29 mainnet smoke.)
    {
      const st = await read(s);
      const res: { claim: string; flow: bigint; simSlot: bigint | null; expect: bigint; ok: boolean }[] = [];
      for (const buy of [true, false]) for (const qty of [st.slot.maxFillQty, st.slot.maxFillQty * 1000n]) {
        const offer = { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: st.k.marketId, maxQty: qty, markPrice: st.k.markPrice, maxMoveBps: st.k.maxMoveBps };
        const ixn = oracleAmmQuoteIx(AMM, { ctx: CTX, feed: FEED(s), lpPortfolio: LP, seq: 9n, offer });
        // e3e534d: with LP inventory on the market a bare direct quote is rejected outright (606 stalePortfolio) unless
        // the LP's leg was refreshed in the same slot — so the spoof attempt carries the (permissionless) RefreshLeg
        const e3Pre = oracleAmmRevIsE3(getOracleAmmRev()) && legOf(st.lp, st.k.marketId) !== 0n ? [refreshLeg(P, { dex: DEX, market: MKT(s), portfolio: LP })] : [];
        if (e3Pre.length && !bareChecked.has(s)) {
          bareChecked.add(s);
          const bare = await conn.simulateTransaction(new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ixn), undefined, [CTX]);
          const calm = st.k.markPrice === st.slot.lastFeedPrice && st.feed.price === st.slot.lastFeedPrice;
          // the fill just above refreshed the LP's leg: a simulation that still runs in THAT slot is legitimately accepted
          const legSlot = (await portfolio(LP)).legs.find((l) => l.marketId === st.k.marketId)?.lastRefreshSlot ?? 0n;
          const sameSlot = BigInt(bare.context.slot) <= legSlot;
          ck.ok(calm || sameSlot || customCode(JSON.stringify(bare.value.err)) === 606, `${s}: e3e534d — a bare direct OracleAmmQuote while the LP holds inventory is rejected with 606 stalePortfolio (${calm ? "calm: mark == feed == last feed, allowed" : sameSlot ? `simulated in slot ${bare.context.slot}, the slot the LP leg was last refreshed in: allowed` : JSON.stringify(bare.value.err)})`);
        }
        const sim = await conn.simulateTransaction(new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(...e3Pre, ixn), undefined, [CTX]);
        if (sim.value.err) continue;                              // refused (cap / band): no state to compare
        const after = oracleAmmSlotFor(parseOracleAmmCtx(Buffer.from(sim.value.accounts![0]!.data[0], "base64")), st.k.marketId)!;
        const wrote = after.lastQuoteSlot !== st.slot.lastQuoteSlot || after.flowEwmaBiased !== st.slot.flowEwmaBiased || after.lastAmmInv !== st.slot.lastAmmInv || after.lastAmmSide !== st.slot.lastAmmSide;
        const simSlot = wrote ? after.lastQuoteSlot : null;
        // state the program must write at that slot: fully determined by (stored state, REAL LP inventory, slot)
        const want = simSlot === null ? st.slot : oracleAmmQuote(st.ctx, st.lp, { mode: TRADE_MODE.NETTED, takerIsLong: true, marketId: st.k.marketId, maxQty: 1n, markPrice: st.k.markPrice, maxMoveBps: st.k.maxMoveBps, feed: st.feed, slot: simSlot }).next;
        res.push({ claim: `${buy ? "BUY" : "SELL"} ${qty}`, flow: after.flowEwmaBiased, simSlot, expect: want.flowEwmaBiased,
          ok: after.flowEwmaBiased === want.flowEwmaBiased && after.lastAmmInv === want.lastAmmInv && after.lastAmmSide === want.lastAmmSide });
      }
      const inv = legOf(st.lp, st.k.marketId), last = st.slot.lastAmmSide === SIDE.LONG ? st.slot.lastAmmInv : st.slot.lastAmmSide === SIDE.SHORT ? -st.slot.lastAmmInv : 0n;
      ck.ok(res.length >= 2 && res.every((r) => r.ok),
        `${s}: anti-spoof — ${res.length} direct OracleAmmQuote calls claiming max-size and 1000x-max-size BUYs / SELLs each leave the toxic-flow EWMA exactly at decay(stored ${st.slot.flowEwmaBiased}, slots since ${st.slot.lastQuoteSlot}) ${inv === last ? "" : `+ the authenticated inventory change ${last} -> ${inv} `}for the slot the simulation ran in [${res.map((r) => `${r.claim}: ${r.flow}@${r.simSlot ?? "no write"}${r.ok ? "" : ` != ${r.expect}`}`).join("; ")}]: the claimed size / side has no effect`);
    }
    const b = await fill(s, !firstBuy, q);
    ck.ok(b.delta === (firstBuy ? -q : q) && legOf(await portfolio(TP!), id(s)) === 0n && legOf(await portfolio(LP), id(s)) === inv0, `${s}: round trip closed — taker flat, LP back at inventory ${inv0}`);
    ck.ok(b.got.execPrice === b.pred.execPrice && b.pred.isReducing && b.pred.parts.fee === 0n, `${s}: the unwind was an inventory-REDUCING fill at the predicted price $${U(b.got.execPrice)} (no fee term on reducing fills)`);
    ck.ok(b.floorOk, `${s}: reducing fill ${b.bps.toFixed(2)} bps from the reference >= floor ${FLOOR} bps`);
  }
  // 2-leg basket rejected (k == 1), pair trade = two instructions in one transaction
  {
    for (const s of SYMS) await freshFeed(s);
    const two = tradeWithMatcher(P, { dex: DEX, takerPortfolio: TP!, taker: taker.publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, extraAccounts: [FEED("BTC")],
      legs: [{ market: MKT("BTC"), mode: TRADE_MODE.NETTED, takerIsLong: true, maxQty: SMOKE_QTY.BTC }, { market: MKT("ETH"), mode: TRADE_MODE.NETTED, takerIsLong: false, maxQty: SMOKE_QTY.ETH }] });
    const { instructions } = await withLegRefresh(conn, [two], { percolator: P, matcher: AMM });
    const sim = await conn.simulateTransaction(new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(...instructions));
    ck.ok(customCode(JSON.stringify(sim.value.err)) === 103, `a 2-leg basket in ONE TradeWithMatcher is still rejected (k == 1 only): simulated error ${customCode(JSON.stringify(sim.value.err))}`);
    const lpB = legOf(await portfolio(LP), id("BTC")), lpE = legOf(await portfolio(LP), id("ETH"));
    const leg = (s: Sym, buy: boolean, qty: bigint, other?: Sym) => oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: TP!, taker: taker.publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX,
      leg: { market: MKT(s), mode: TRADE_MODE.NETTED, takerIsLong: buy, maxQty: qty }, otherLegMarkets: other ? [MKT(other)] : undefined });
    const dedupe = (ixs: TransactionInstruction[]) => ixs.filter((ix, i) => ixs.findIndex((o) => o.programId.equals(ix.programId) && o.data.equals(ix.data) && o.keys.length === ix.keys.length && o.keys.every((k2, j) => k2.pubkey.equals(ix.keys[j].pubkey))) === i);
    await send("pair: long BTC + short ETH (one tx)", dedupe([...(await leg("BTC", true, SMOKE_QTY.BTC)), ...(await leg("ETH", false, SMOKE_QTY.ETH, "BTC"))]), [taker], false);
    const t1 = parsePortfolio(await waitFor(conn, TP!, (b) => legOf(parsePortfolio(b), id("BTC")) !== 0n, "pair open"));
    const gotB = legOf(t1, id("BTC")), gotE = legOf(t1, id("ETH"));
    ck.ok(gotB > 0n && gotE < 0n, `pair trade in ONE transaction (2 TradeWithMatcher ixs, 1 signer): taker LONG ${Number(gotB) / 1e6} BTC + SHORT ${Number(-gotE) / 1e6} ETH`);
    for (const s of SYMS) await freshFeed(s);
    await send("pair unwind (one tx)", dedupe([...(await leg("BTC", false, gotB)), ...(await leg("ETH", true, -gotE))]), [taker], false);
    const t2 = parsePortfolio(await waitFor(conn, TP!, (b) => legOf(parsePortfolio(b), id("BTC")) === 0n && legOf(parsePortfolio(b), id("ETH")) === 0n, "pair unwind"));
    const l2 = await portfolio(LP);
    ck.ok(openLegs(t2).length === 0 && legOf(l2, id("BTC")) === lpB && legOf(l2, id("ETH")) === lpE, "pair unwound in one transaction: taker flat, LP inventory restored");
  }
  const flat = await realizeFlatLegs(conn, TP!, { percolator: P });
  if (flat.length) await send("realize taker flat legs", flat, [], false);
  await sleep(1500);
  const tpEnd = await portfolio(TP!);
  if (tpEnd.capital > 0n) {
    const { instructions } = await withLegRefresh(conn, [withdrawCollateral(P, V, { portfolio: TP!, owner: taker.publicKey, destToken: fTok, amount: tpEnd.capital })], { percolator: P, matcher: AMM });
    await send("return taker float", instructions, [taker], false);
  }
  const lpP1 = await refreshedLp(true);
  const lp1 = pflValue(lpP1);
  const same = marks0.BTC === (await market(MKT("BTC"))).markPrice && marks0.ETH === (await market(MKT("ETH"))).markPrice;
  if (same) ck.ok(lp1 >= lp0, `AMM LP earned over the smoke at unchanged marks ($${U(lp0)} -> $${U(lp1)}, +$${U(lp1 - lp0)} NET of the open fees it paid)`);
  else {
    // marks moved while the smoke ran: the LP's start inventory carries that move; the smoke itself must still not cost it
    const liveS = await lpLive(lpP1);
    let drift = 0n;
    for (const l0 of smokeLive0.legs) { const k1 = liveS.k.get(l0.market.toBase58()) ?? (await market(l0.market)); drift += sdiv(l0.rawBasis * ((l0.side === SIDE.LONG ? k1.kLong : k1.kShort) - l0.kAtStart), POS_SCALE); }
    const sameInv = smokeLive0.legs.length === liveS.legs.length && smokeLive0.legs.every((l0) => liveS.legs.some((l1) => l1.market.equals(l0.market) && l1.side === l0.side && l1.rawBasis === l0.rawBasis));
    const msg = `marks moved during the smoke; LP value $${U(lp0)} -> $${U(lp1)}, of which ${drift >= 0n ? "+" : "-"}$${U(drift >= 0n ? drift : -drift)} is the mark/funding move on its start inventory`;
    if (sameInv) ck.ok(lp1 - lp0 >= drift - 2_000n, `AMM LP did not lose to the smoke: ${msg}`);
    else ck.note(`${msg} (inventory also changed by other takers: not comparable)`);
  }
  return `taker float returned $${U(tpEnd.capital)} of $${U(TAKER_FUND)} (cost = spread + fees)`;
}

main().then(() => process.exit(0)).catch((e) => { console.error("ERR", mask(String((e as Error)?.message ?? e)).replace(/\s+/g, " ").slice(0, 900)); process.exit(1); });
