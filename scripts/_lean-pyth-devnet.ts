/** DEVNET ONLY proof of the Pyth -> oracle_adapter path (percolator-lean 9431d62 binaries on the rehearsal mirror in $OUT_DIR).
 *  Creates a SACRIFICIAL BTC market on the mirror's DEX (mainnet shape: built-in funding, maxMove 100 bps, maxStaleness
 *  9000, 0.003 BTC long vs short), deliberately ~2.6% BELOW the real price, with its own Pyth price-feed accounts in
 *  shard PROOF_SHARD (default 8, so the keepers' shard-7 accounts are not touched), and shows:
 *    A  REAL Pyth BTC posted with FULL verification and accepted: mark moves toward Pyth, clamped to maxMove per crank
 *       (three cranks: +100 bps, +100 bps, then exactly the Pyth price), ramp stamped on the saturated steps, built-in
 *       funding stepped by the core on every crank (oracle event), crank is permissionless (a random payer)
 *    B  rejections (extra adapter cfgs on the same market; the feed checks run before the CPI):
 *       stale feed 300 (maxFeedAge 1 s, and the real 60 s cfg after waiting), wrong pinned feed id 305, wide confidence
 *       301 (maxConf 0 bps), a NON-Full account (post_update_atomic = Partial) 304, wrong feed account 302,
 *       a cfg whose PDA is not the market's oracleAuth: 102 unauthorized
 *    C  oracleAuth rotation operator key -> adapter PDA -> operator key (rollback) -> adapter PDA, with the matching
 *       accept / reject on each side
 *    D  cost of one push, measured from transaction metadata (fees, CU, bytes, rent in / out)
 *  Usage: OUT_DIR=<mirror> scripts/lean-r4-eth-devnet-run.sh scripts/_lean-pyth-devnet.ts */
import { ComputeBudgetProgram, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount } from "@solana/spl-token";
import * as fs from "fs";
import {
  MARKET_SIZE, PORTFOLIO_SIZE, ADAPTER_CFG_SIZE, FEED_TYPE, TRADE_MODE, POS_SCALE, PYTH_FEED_IDS, PYTH_RECEIVER_PROGRAM_ID, ENCODED_VAA_HEADER,
  createMarket, initPortfolio, depositCollateral, trade, updateOracle, rotateOracleAuth, adapterInit, adapterCrank, deriveOracleAuth, withLegRefresh, packFundingCfg,
  parseMarket, parsePriceUpdateV2, adapterCrankStep, derivePythPriceFeedAccount, encodedVaaAddress, classifyPythScratch, fetchHermesLatest, pythPostGroups, pythPostUpdateAtomic,
  pythCrossCheck, maskPythSecrets, assertDevnet, type Market, type MarketParams, type VaultAccounts, type PythFeedUpdate,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, newAccountIx, acct, waitFor, readManifest, Checks, customCode, conservation, crossCheckedSpot, deriveDexVault, sleep } from "./_r4-eth-lib.js";

const OUT_DIR = process.env.OUT_DIR;
if (!OUT_DIR) throw new Error("set OUT_DIR");
if (!process.env.SOLANA_RPC_URL) throw new Error("set SOLANA_RPC_URL (use scripts/lean-r4-eth-devnet-run.sh)");
const conn = makeConn(process.env.SOLANA_RPC_URL);
const m = readManifest(process.env.LEAN_MANIFEST ?? `${OUT_DIR}/manifest.json`);
const funder = loadKp(`${HOME}/.config/solana/id.json`);
const O = funder.publicKey;
const P = new PublicKey(m.percolator), ADP = new PublicKey(m.oracleAdapter), M = new PublicKey(m.matcher), DEX = new PublicKey(m.dex), MINT = new PublicKey(m.usdc), FEEV = new PublicKey(m.feeVault);
const SHARD = Number(process.env.PROOF_SHARD ?? 8), TREASURY = 7;
const BTC = PYTH_FEED_IDS.BTC, ETH = PYTH_FEED_IDS.ETH;
const hermes = { apiKey: fs.readFileSync(`${HOME}/.pyth`, "utf8").replace(/\s/g, ""), timeoutMs: 8_000 };
const ck = new Checks();
const STATE = `${OUT_DIR}/pyth-proof-state.json`;
const st: any = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : {};
const saveState = () => fs.writeFileSync(STATE, JSON.stringify(st, null, 2));
const market = async (k: PublicKey): Promise<Market> => parseMarket((await acct(conn, k))!);
const costs: Record<string, { fee: number; cu: number; bytes: number; payerDelta: number }[]> = {};

async function meta(sig: string) {
  for (let i = 0; i < 12; i++) {
    const t = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }).catch(() => null);
    if (t?.meta) return t;
    await sleep(500);
  }
  return null;
}
/** send + record fee / CU / size / payer balance change under `label` */
async function send(label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], payer: Keypair = funder, cu = 400_000): Promise<{ sig: string; logs: string[] }> {
  const bytes = new Transaction({ feePayer: payer.publicKey, recentBlockhash: "11111111111111111111111111111111" }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs).compileMessage().serialize().length + 1 + 64 * (1 + signers.filter((x) => !x.publicKey.equals(payer.publicKey)).length);
  const sig = await sendTx(conn, payer, ixs, signers, cu);
  const t = await meta(sig);
  (costs[label] ??= []).push({ fee: t?.meta?.fee ?? 0, cu: t?.meta?.computeUnitsConsumed ?? 0, bytes, payerDelta: t?.meta ? t.meta.postBalances[0] - t.meta.preBalances[0] : 0 });
  return { sig, logs: t?.meta?.logMessages ?? [] };
}
/** expect a program error `code` from simulation-at-send (nothing lands) */
async function reject(what: string, code: number, ixs: TransactionInstruction[], signers: Keypair[] = [], payer: Keypair = funder) {
  try { await sendTx(conn, payer, ixs, signers); ck.ok(false, `${what}: expected error ${code}, but the transaction SUCCEEDED`); }
  catch (e) { const c = customCode(e); ck.ok(c === code, `${what}: rejected with ${c ?? maskPythSecrets(String((e as Error).message)).slice(0, 120)}${c === code ? "" : ` (expected ${code})`}`); }
}
async function checked(feedId: string, sym: "BTC" | "ETH") {
  const [{ update }, spot] = await Promise.all([fetchHermesLatest([feedId], hermes), crossCheckedSpot(sym, 50)]);
  const feed = update.updates.find((u) => u.feedId.toString("hex") === feedId)!;
  const c = pythCrossCheck({ priceE6: feed.priceE6, confE6: feed.confE6, publishTime: feed.publishTime, nowMs: Date.now(), exchanges: { coinbase: spot.coinbase, kraken: spot.kraken }, minExchanges: 2 });
  if (!c.ok) throw new Error(`cross-check: ${c.reason}`);
  return { update, feed, dev: c.maxDevBps };
}
/** FULL-verification post of the latest BTC update into shard SHARD, then `tail` */
async function post(label: string, tail: TransactionInstruction[] = [], payer: Keypair = funder): Promise<{ feed: PythFeedUpdate; logs: string[]; txs: number }> {
  const { update, feed } = await checked(BTC, "BTC");
  const seed = `pp-${BTC.slice(0, 12)}`;
  const scratchState = classifyPythScratch(await conn.getAccountInfo(await encodedVaaAddress(payer.publicKey, seed), "confirmed"));
  const g = await pythPostGroups({ payer: payer.publicKey, update, feeds: [BTC], shardId: SHARD, treasuryId: TREASURY, seed, scratchState, tail,
    rentLamports: await conn.getMinimumBalanceForRentExemption(ENCODED_VAA_HEADER + update.vaa.length) });
  let logs: string[] = [];
  for (const grp of g.groups) logs = (await send(label, grp, [], payer, g.computeUnits)).logs;
  return { feed, logs, txs: g.groups.length };
}
const oracleEvent = (logs: string[]) => { const l = logs.map((x) => /Program log: 0x1, (0x[0-9a-f]+), (0x[0-9a-f]+), (0x[0-9a-f]+), (0x[0-9a-f]+)/.exec(x)).find(Boolean); return l ? { marketId: BigInt(l[1]), newPrice: BigInt(l[2]), fundSign: Number(BigInt(l[3])), fundE6: BigInt(l[4]) } : null; };
const mkCfg = async (label: string, a: { market: PublicKey; feed: PublicKey; maxFeedAge: bigint; maxConfBps: bigint; feedId?: string }) => {
  const acc = await newAccountIx(conn, O, ADAPTER_CFG_SIZE, ADP);
  await send(label, [acc.ix, adapterInit(ADP, { cfg: acc.kp.publicKey, admin: O, percolator: P, market: a.market, feed: a.feed, feedType: FEED_TYPE.PYTH_V2, maxFeedAge: a.maxFeedAge, maxConfBps: a.maxConfBps, fundingBpsPerStep: 0n, feedId: a.feedId ? Buffer.from(a.feedId, "hex") : undefined })], [acc.kp]);
  return acc.kp.publicKey;
};

async function main() {
  await assertDevnet(conn);
  console.log(`Pyth adapter devnet proof: percolator ${P.toBase58()} adapter ${ADP.toBase58()} shard ${SHARD}`);
  const c0 = await conservation(conn, P, DEX);
  const feedBtc = derivePythPriceFeedAccount(SHARD, BTC), feedEth = derivePythPriceFeedAccount(SHARD, ETH);
  const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
  const fTok = (await getOrCreateAssociatedTokenAccount(conn, funder, MINT, O)).address;

  // ---------------------------------------------------------------- setup: feed accounts must exist before InitAdapter
  console.log("\n== setup");
  const first = await post("post (1 feed, 2 txs)");
  const fa = (await conn.getAccountInfo(feedBtc, "confirmed"))!;
  const pu0 = parsePriceUpdateV2(Buffer.from(fa.data));
  ck.ok(fa.owner.equals(PYTH_RECEIVER_PROGRAM_ID) && pu0.full && fa.data.length === 134 && fa.data[40] === 1 && Buffer.from(fa.data).readBigInt64LE(93) === first.feed.publishTime && pu0.priceE6 === first.feed.priceE6,
    `REAL Pyth BTC posted with FULL verification: account ${feedBtc.toBase58()} owner = receiver, 134 B, verification byte@40 = 1, price@73 $${U(pu0.priceE6!)} = Hermes, publish_time@93 ${pu0.publishTime}, posted_slot@125 ${pu0.postedSlot}`);
  // an ETH account in the same shard (wrong-feed-account / wrong-feed-id tests)
  if (!(await conn.getAccountInfo(feedEth, "confirmed"))) {
    const e = await checked(ETH, "ETH");
    const g = await pythPostGroups({ payer: O, update: e.update, feeds: [ETH], shardId: SHARD, treasuryId: TREASURY, seed: "pp-eth", rentLamports: await conn.getMinimumBalanceForRentExemption(ENCODED_VAA_HEADER + e.update.vaa.length) });
    for (const grp of g.groups) await send("first post of a feed (creates the 134 B account)", grp, [], funder, g.computeUnits);
  }

  // sacrificial market ~2.6% below Pyth, operator-keyed at first, with open interest (so the clamp applies)
  const operator = Keypair.generate();
  const pyth0 = first.feed.priceE6!;
  const init = (pyth0 * 9740n) / 10_000n;
  const fc = { baseIntE6: 100, deadbandE6: 500, maxFund8hBps: 100, decaySlots: 1440 };
  const params: MarketParams = { initPrice: init, exitWindow: 10n, maxStaleness: 9000n, fundingCfg: packFundingCfg(fc), imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n,
    maxMoveBps: 100n, maxInsDrawBps: 2500n, maxOi: 1_000_000n * POS_SCALE, minMm: 0n, rewardBps: 0n };
  const mkA = await newAccountIx(conn, O, MARKET_SIZE, P);
  await send("setup", [mkA.ix, createMarket(P, { dex: DEX, market: mkA.kp.publicKey, mint: MINT, oracleAuth: operator.publicKey, creator: O, creatorToken: fTok, feeVault: FEEV, params })], [mkA.kp]);
  const MKT = mkA.kp.publicKey;
  const mkPfl = async (amount: bigint) => {
    const a = await newAccountIx(conn, O, PORTFOLIO_SIZE, P);
    await send("setup", [a.ix, initPortfolio(P, { dex: DEX, portfolio: a.kp.publicKey, owner: O }), depositCollateral(P, V, { portfolio: a.kp.publicKey, depositor: O, sourceToken: fTok, amount })], [a.kp]);
    return a.kp.publicKey;
  };
  const pL = await mkPfl(60n * POS_SCALE), pS = await mkPfl(60n * POS_SCALE);
  await send("setup", (await withLegRefresh(conn, [trade(P, { dex: DEX, market: MKT, longPortfolio: pL, longOwner: O, shortPortfolio: pS, shortOwner: O, mode: TRADE_MODE.OPEN, qty: 3000n })], { percolator: P, matcher: M })).instructions);
  let mk = await market(MKT);
  ck.ok(mk.oiLong === 3000n && mk.oiShort === 3000n && mk.fundingCfg !== 0n && mk.maxMoveBps === 100n && mk.maxStaleness === 9000n,
    `sacrificial market ${MKT.toBase58()} (id ${mk.marketId}): mark $${U(mk.markPrice)} = Pyth - 2.6%, OI 0.003/0.003 BTC, built-in funding, maxMove 100 bps, maxStaleness 9000`);
  const cfg = await mkCfg("create adapter cfg + InitAdapter (1 tx)", { market: MKT, feed: feedBtc, maxFeedAge: 60n, maxConfBps: 50n, feedId: BTC });
  const [pda] = deriveOracleAuth(ADP, cfg);
  const crank = (c: PublicKey = cfg, feed: PublicKey = feedBtc) => adapterCrank(ADP, { cfg: c, market: MKT, feed, percolator: P });
  Object.assign(st, { market: MKT.toBase58(), cfg: cfg.toBase58(), pda: pda.toBase58(), long: pL.toBase58(), short: pS.toBase58() }); saveState();

  // ---------------------------------------------------------------- C1: before the rotation the adapter PDA is not the oracle authority
  console.log("\n== C  rotation forward / rollback");
  await post("post (1 feed, 2 txs)");
  await reject("adapter Crank BEFORE the rotation (fresh, valid Pyth feed; PDA is not oracleAuth)", 102, [crank()]);
  await send("rotate", [rotateOracleAuth(P, { market: MKT, admin: O, newOracle: pda })]);
  mk = parseMarket(await waitFor(conn, MKT, (b) => parseMarket(b).oracleAuth.equals(pda), "rotation"));
  ck.ok(mk.oracleAuth.equals(pda), `UpdateMarketAuth role 1: oracleAuth rotated operator key -> adapter PDA ${pda.toBase58()}`);
  await reject("operator UpdateOracle AFTER the rotation", 102, [updateOracle(P, { market: MKT, oracleAuth: operator.publicKey, price: mk.markPrice })], [operator]);

  // ---------------------------------------------------------------- A: accepted, clamped, funding, permissionless
  console.log("\n== A  real Pyth accepted, clamped to maxMove per crank");
  const stranger = Keypair.generate();
  await send("setup", [SystemProgram.transfer({ fromPubkey: O, toPubkey: stranger.publicKey, lamports: 0.02 * LAMPORTS_PER_SOL })]);
  for (let i = 1; i <= 3; i++) {
    const before = await market(MKT);
    // crank 1: posted + cranked by a STRANGER (nothing here needs our keys); cranks 2-3: post + crank by the funder
    const r = await post(i === 1 ? "post + crank by a stranger" : "post + crank (2 txs)", [crank()], i === 1 ? stranger : funder);
    const after = parseMarket(await waitFor(conn, MKT, (b) => parseMarket(b).lastOracleSlot > before.lastOracleSlot, `crank ${i}`));
    const want = adapterCrankStep({ mark: before.markPrice, feedPrice: r.feed.priceE6!, maxMoveBps: before.maxMoveBps, landingSlot: after.lastOracleSlot, lastOracleSlot: before.lastOracleSlot, isEmpty: false });
    const ev = oracleEvent(r.logs);
    const stepBps = Number((after.markPrice - before.markPrice) * 1_000_000n / before.markPrice) / 100;
    const clamped = want.price !== r.feed.priceE6!;
    ck.ok(after.markPrice === want.price && (clamped ? after.markPrice - before.markPrice === (before.markPrice * 100n) / 10_000n : after.markPrice === r.feed.priceE6!),
      `crank ${i}${i === 1 ? " (posted + cranked by a random keypair: permissionless)" : ""}: mark $${U(before.markPrice)} -> $${U(after.markPrice)} (+${stepBps.toFixed(2)} bps) toward Pyth $${U(r.feed.priceE6!)}: ${clamped ? "CLAMPED to exactly floor(mark x 100 bps)" : "reached the Pyth price exactly"} = predicted $${U(want.price)}`);
    ck.ok(!!ev && ev.newPrice === after.markPrice && ev.marketId === after.marketId, `  core oracle event: newPrice $${ev ? U(ev.newPrice) : "?"}, built-in funding step fundSign ${ev?.fundSign} (${ev?.fundSign === 0 ? "longs pay" : "shorts pay"}) fundE6 ${ev?.fundE6}; K long ${before.kLong}->${after.kLong}, K short ${before.kShort}->${after.kShort}, premiumEwma ${before.premiumE6}->${after.premiumE6}`);
    ck.ok(clamped ? after.lastRampSlot === after.lastOracleSlot : true, `  ${clamped ? `saturated step stamps lastRampSlot = ${after.lastRampSlot} (the adapter always takes the full allowed step: no ramp-free pacing)` : `final step ${stepBps.toFixed(2)} bps: lastRampSlot ${after.lastRampSlot === after.lastOracleSlot ? "stamped (step >= half the allowance)" : "not stamped"}`}`);
    await sleep(1500);
  }
  // crank-only inside maxFeedAge: no post needed, one transaction
  { const before = await market(MKT);
    await send("crank only (feed still fresh, 1 tx)", [crank()], [], funder, 40_000);
    const after = parseMarket(await waitFor(conn, MKT, (b) => parseMarket(b).lastOracleSlot > before.lastOracleSlot, "crank-only"));
    ck.ok(after.markPrice === before.markPrice, `crank only, no new post (feed ${Math.floor(Date.now() / 1000) - Number(parsePriceUpdateV2(Buffer.from((await conn.getAccountInfo(feedBtc, "confirmed"))!.data)).publishTime)}s old <= 60s): accepted, mark unchanged $${U(after.markPrice)}, oracle slot refreshed (liveness)`); }

  // ---------------------------------------------------------------- B: rejections
  console.log("\n== B  rejections");
  const cfgStale1 = await mkCfg("setup", { market: MKT, feed: feedBtc, maxFeedAge: 1n, maxConfBps: 50n, feedId: BTC });
  const cfgWrongId = await mkCfg("setup", { market: MKT, feed: feedBtc, maxFeedAge: 3600n, maxConfBps: 50n, feedId: ETH });
  const cfgConf0 = await mkCfg("setup", { market: MKT, feed: feedBtc, maxFeedAge: 3600n, maxConfBps: 0n, feedId: BTC });
  // a Partial (non-Full) PriceUpdateV2: the receiver's single-transaction path, same 3 guardian signatures
  const { update: upd, feed: f1 } = await checked(BTC, "BTC");
  const partial = Keypair.generate();
  await send("post_update_atomic (Partial, 1 tx)", [pythPostUpdateAtomic({ payer: O, priceUpdateAccount: partial.publicKey, vaa: upd.vaa, update: f1, treasuryId: TREASURY })], [partial]);
  const pa = (await conn.getAccountInfo(partial.publicKey, "confirmed"))!;
  const pp = parsePriceUpdateV2(Buffer.from(pa.data));
  ck.ok(pa.owner.equals(PYTH_RECEIVER_PROGRAM_ID) && !pp.full && pa.data[40] === 0, `constructed a NON-Full PriceUpdateV2 ${partial.publicKey.toBase58()}: owner = receiver, verification byte@40 = 0 (Partial, ${pp.numSignatures} signatures), same feed id, price $${pp.priceE6 === null ? "?" : U(pp.priceE6)}`);
  const cfgPartial = await mkCfg("setup", { market: MKT, feed: partial.publicKey, maxFeedAge: 3600n, maxConfBps: 50n });
  await sleep(2500);
  await reject("stale feed (cfg maxFeedAge 1 s, feed a few seconds old)", 300, [crank(cfgStale1)]);
  await reject("wrong feed id (cfg pins the ETH feed id, account holds BTC)", 305, [crank(cfgWrongId)]);
  await reject(`wide confidence (cfg maxConf 0 bps, Pyth conf ${(Number(f1.confE6! * 1_000_000n / f1.priceE6!) / 100).toFixed(1)} bps)`, 301, [crank(cfgConf0)]);
  await reject("NON-Full verification account (Partial, pinned by key + owner in its own cfg)", 304, [crank(cfgPartial, partial.publicKey)]);
  await reject("wrong feed account passed to the crank (ETH account, cfg pins the BTC account)", 302, [crank(cfg, feedEth)]);
  await reject("the Partial account passed to the live cfg", 302, [crank(cfg, partial.publicKey)]);
  { const pu = parsePriceUpdateV2(Buffer.from((await conn.getAccountInfo(feedBtc, "confirmed"))!.data));
    const wait = Number(pu.publishTime) + 66 - Math.floor(Date.now() / 1000);
    console.log(`    waiting ${Math.max(0, wait)}s for the live cfg's feed to pass maxFeedAge 60 s…`);
    if (wait > 0) await sleep(wait * 1000);
    await reject(`stale feed on the LIVE cfg (maxFeedAge 60 s, feed ${Math.floor(Date.now() / 1000) - Number(pu.publishTime)}s old): the mark cannot be cranked without a fresh post`, 300, [crank()]); }

  // ---------------------------------------------------------------- C2: rollback and forward again
  console.log("\n== C  rollback");
  await send("rotate", [rotateOracleAuth(P, { market: MKT, admin: O, newOracle: operator.publicKey })]);
  mk = parseMarket(await waitFor(conn, MKT, (b) => parseMarket(b).oracleAuth.equals(operator.publicKey), "rollback"));
  ck.ok(mk.oracleAuth.equals(operator.publicKey), "ROLLBACK: oracleAuth rotated adapter PDA -> operator key");
  await post("post (1 feed, 2 txs)");
  await reject("adapter Crank AFTER the rollback (fresh feed)", 102, [crank()]);
  await send("operator UpdateOracle (1 tx, 2 signatures)", [updateOracle(P, { market: MKT, oracleAuth: operator.publicKey, price: mk.markPrice + 1_000_000n })], [operator], funder, 40_000);
  const afterOp = parseMarket(await waitFor(conn, MKT, (b) => parseMarket(b).markPrice === mk.markPrice + 1_000_000n, "operator push"));
  ck.ok(afterOp.markPrice === mk.markPrice + 1_000_000n, `operator UpdateOracle works again after the rollback (mark $${U(afterOp.markPrice)})`);
  const before2 = afterOp;
  const r2 = await post("post + rotate + crank (2 txs)", [rotateOracleAuth(P, { market: MKT, admin: O, newOracle: pda }), crank()]);
  const after2 = parseMarket(await waitFor(conn, MKT, (b) => { const k = parseMarket(b); return k.oracleAuth.equals(pda) && k.lastOracleSlot > before2.lastOracleSlot; }, "re-rotation"));
  ck.ok(after2.oracleAuth.equals(pda) && after2.markPrice === r2.feed.priceE6!, `forward again, atomically: [update_price_feed, close, UpdateMarketAuth -> PDA, adapter Crank] in one transaction; mark $${U(before2.markPrice)} -> $${U(after2.markPrice)} = Pyth`);

  // ---------------------------------------------------------------- D: costs
  console.log("\n== D  measured cost (transaction metadata)");
  for (const [label, xs] of Object.entries(costs)) {
    if (label === "setup" || label === "rotate") continue;
    const n = xs.length, fee = xs.reduce((a, x) => a + x.fee, 0), cu = xs.map((x) => x.cu), by = xs.map((x) => x.bytes), d = xs.reduce((a, x) => a + x.payerDelta, 0);
    console.log(`    ${label}: ${n} tx sample(s); fee ${[...new Set(xs.map((x) => x.fee))].join("/")} lamports per tx (total ${fee}); CU ${Math.min(...cu)}..${Math.max(...cu)}; size ${Math.min(...by)}..${Math.max(...by)} B; payer balance change ${d} lamports`);
  }
  const p2 = costs["post + crank (2 txs)"] ?? [];
  if (p2.length >= 2) {
    const pair = p2.slice(0, 2), fee = pair[0].fee + pair[1].fee, delta = pair[0].payerDelta + pair[1].payerDelta;
    ck.ok(fee === 10_000 && delta === -10_000, `one push = [post tx 1, post tx 2 + crank]: 2 transactions, 2 signatures, fee ${fee} lamports, payer balance ${delta} lamports (the scratch account's rent ${-pair[0].payerDelta - pair[0].fee} lamports is paid in tx 1 and returned in tx 2), CU ${pair[0].cu} + ${pair[1].cu}`);
  }
  const c1 = await conservation(conn, P, DEX);
  ck.ok(c0.ok && c1.ok, `conservation V == SPL == C+I+R+S+Rew before and after (${c1.line})`);
  console.log(`\nPYTH-ADAPTER PROOF: ${ck.pass} ok, ${ck.fails.length} failed`);
  process.exit(ck.fails.length ? 1 : 0);
}
main().catch((e) => { console.error("ERR", maskPythSecrets(String((e as Error)?.message ?? e)).slice(0, 700)); process.exit(1); });
