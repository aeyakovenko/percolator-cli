/** Round 4: drive the BTC/USD and ETH/USD marks from REAL Pyth prices through the deployed oracle_adapter.
 *
 *  What it sets up (idempotent; DRY by default — reads, simulates and prints the plan, sends nothing):
 *    1. our own persistent Pyth price-feed accounts: push-oracle PDA [shard u16 LE, feedId] (default shard 7), owner =
 *       the Pyth receiver, written by a FULLY verified post of a Hermes update (2 transactions, ~10,000 lamports);
 *    2. one oracle_adapter cfg per market: feedType 1 (PythV2), pinned to that account + its owner + the feed id,
 *       maxFeedAge PYTH_MAX_FEED_AGE seconds (default 60), maxConf PYTH_MAX_CONF_BPS (default 50), EWMA off,
 *       fundingBpsPerStep 0 (the markets have built-in funding; the adapter passes 0 anyway);
 *    3. proof before anything is switched: a fresh post, then a SIMULATION of [UpdateMarketAuth(oracle -> adapter PDA),
 *       adapter Crank] — the simulated market must end with oracleAuth = PDA and the mark exactly where the adapter's
 *       clamp puts it. Nothing is rotated by plain --live.
 *    --rotate   (with --live) per market: [post tx], [update_price_feed, close, UpdateMarketAuth role 1 -> adapter PDA,
 *               adapter Crank] — rotation and first crank are ONE transaction, so a failing crank reverts the rotation.
 *               A market that is already rotated gets a post + crank instead (proves the live path again).
 *    --rollback (with --live) per market: UpdateMarketAuth role 1 back to the operator key (manifest oracleAuth). The
 *               adapter cfg and the price-feed account stay; --rotate can be run again later.
 *  Keepers: start them with ORACLE_SOURCE=pyth BEFORE --rotate (they push the Pyth-sourced price with the operator key
 *  until the on-chain oracleAuth becomes the PDA, then switch to [post, crank] by themselves; and back after --rollback).
 *
 *  Every post is cross-checked first: Pyth vs Coinbase+Kraken must agree within PYTH_DISAGREE_BPS (default 50).
 *  Records everything under manifest.pythOracle (the existing oracleAuth fields are left alone: they stay the operator
 *  key = the AMM Custom feed's write authority and the rollback target).
 *
 *  Usage:  SOLANA_RPC_URL=... npx tsx scripts/lean-mainnet-r4-pyth.ts [--live] [--rotate | --rollback]
 *  Env:    LEAN_MANIFEST (default lean-mainnet-r4.json), FUNDER_KEYPAIR (market admin + payer; default ~/.config/solana/id.json),
 *          PYTH_KEY_FILE (Hermes key, default ~/.pyth; never printed), HERMES_URL, PYTH_SYMBOLS (default BTC,ETH),
 *          PYTH_SHARD_ID (7), PYTH_TREASURY_ID (7), PYTH_MAX_FEED_AGE (60 s), PYTH_MAX_CONF_BPS (50), PYTH_DISAGREE_BPS (50),
 *          CONFIRM_MAINNET=yes (required with --live on mainnet-beta). */
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import * as fs from "fs";
import {
  GENESIS, ADAPTER_CFG_SIZE, FEED_TYPE, PYTH_FEED_IDS, PYTH_RECEIVER_PROGRAM_ID, PYTH_PUSH_ORACLE_PROGRAM_ID, PYTH_WORMHOLE_PROGRAM_ID, PRICE_UPDATE_V2_SIZE,
  adapterInit, adapterCrank, rotateOracleAuth, deriveOracleAuth, parseMarket, parseAdapterConfig, parsePriceUpdateV2, adapterPythReject, adapterCrankStep,
  derivePythPriceFeedAccount, derivePythGuardianSet, derivePythConfig, derivePythTreasury, encodedVaaAddress, classifyPythScratch, fetchHermesLatest, pythPostGroups, pythPostUpdateAtomic,
  pythCrossCheck, maskPythSecrets, ENCODED_VAA_HEADER, type Market, type PythAccumulatorUpdate, type PythFeedUpdate,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, waitFor, readManifest, writeManifest, Checks, errName, crossCheckedSpot, conservation, sleep } from "./_r4-eth-lib.js";

const argv = process.argv.slice(2);
const LIVE = argv.includes("--live"), ROTATE = argv.includes("--rotate"), ROLLBACK = argv.includes("--rollback");
if (ROTATE && ROLLBACK) throw new Error("pass --rotate or --rollback, not both");
const env = (k: string, d: string) => (process.env[k] === undefined || process.env[k] === "" ? d : process.env[k]!);
const MANI_PATH = env("LEAN_MANIFEST", "lean-mainnet-r4.json");
if (!process.env.SOLANA_RPC_URL) throw new Error("set SOLANA_RPC_URL");
const conn = makeConn(process.env.SOLANA_RPC_URL);
const m = readManifest(MANI_PATH);
const funder = loadKp(env("FUNDER_KEYPAIR", `${HOME}/.config/solana/id.json`));
const O = funder.publicKey;
const P = new PublicKey(m.percolator), ADP = new PublicKey(m.oracleAdapter), DEX = new PublicKey(m.dex);
const SYMS = env("PYTH_SYMBOLS", "BTC,ETH").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
const SHARD = Number(env("PYTH_SHARD_ID", String(m.pythOracle?.shardId ?? 7))), TREASURY = Number(env("PYTH_TREASURY_ID", String(m.pythOracle?.treasuryId ?? 7)));
const MAX_FEED_AGE = BigInt(env("PYTH_MAX_FEED_AGE", String(m.pythOracle?.maxFeedAgeSec ?? 60))), MAX_CONF_BPS = BigInt(env("PYTH_MAX_CONF_BPS", String(m.pythOracle?.maxConfBps ?? 50)));
const DISAGREE_BPS = Number(env("PYTH_DISAGREE_BPS", "50"));
let hermesKey: string | undefined;
try { hermesKey = fs.readFileSync(env("PYTH_KEY_FILE", `${HOME}/.pyth`), "utf8").replace(/\s/g, "") || undefined; } catch { hermesKey = undefined; }
const hermes = { apiKey: hermesKey, url: process.env.HERMES_URL, timeoutMs: 8_000 };
const ck = new Checks();
const X: any = (m.pythOracle ??= {});
X.markets ??= {}; X.pending ??= {};
const save = () => { if (LIVE) writeManifest(MANI_PATH, m); };
const costs: { what: string; sig: string; fee: number; cu: number; bytes: number }[] = [];
let sent = 0;

const entryOf = (s: string) => m.markets?.[s] ?? (s === "BTC" ? { market: m.market } : null);
const operatorKey = (s: string) => new PublicKey(entryOf(s)?.oracleAuth ?? m.oracleAuth);
const market = async (k: PublicKey): Promise<Market> => parseMarket((await acct(conn, k))!);

async function send(what: string, ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 400_000): Promise<string> {
  const bytes = new Transaction({ feePayer: O, recentBlockhash: "11111111111111111111111111111111" }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs).compileMessage().serialize().length + 1 + 64 * (1 + signers.filter((x) => !x.publicKey.equals(O)).length);
  const sig = await sendTx(conn, funder, ixs, signers, cu);
  sent++;
  let fee = 0, used = 0;
  for (let i = 0; i < 10; i++) {
    const t = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }).catch(() => null);
    if (t?.meta) { fee = t.meta.fee; used = t.meta.computeUnitsConsumed ?? 0; break; }
    await sleep(500);
  }
  costs.push({ what, sig, fee, cu: used, bytes });
  console.log(`    sent ${what}: ${sig.slice(0, 16)}… fee ${fee} lamports, ${used} CU, ${bytes} B`);
  return sig;
}
async function simulate(ixs: TransactionInstruction[], read: PublicKey[] = []) {
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: O, recentBlockhash: blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }), ...ixs);
  const r = await conn.simulateTransaction(new VersionedTransaction(tx.compileMessage()), { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed",
    accounts: { encoding: "base64", addresses: read.map((k) => k.toBase58()) } });
  return { err: r.value.err, logs: r.value.logs ?? [], cu: r.value.unitsConsumed ?? 0,
    accounts: (r.value.accounts ?? []).map((a) => (a ? Buffer.from((a.data as unknown as [string, string])[0], "base64") : null)) };
}
const simErr = (r: { err: unknown; logs: string[] }) => `${JSON.stringify(r.err)} ${r.logs.filter((l) => /failed|Error|error/.test(l)).slice(-2).join(" | ")}`.slice(0, 260);

/** Hermes latest for one feed, refused unless Coinbase+Kraken agree with it within DISAGREE_BPS. */
async function checkedUpdate(sym: string, feedId: string): Promise<{ update: PythAccumulatorUpdate; feed: PythFeedUpdate }> {
  const [{ update }, spot] = await Promise.all([fetchHermesLatest([feedId], hermes), crossCheckedSpot(sym as "BTC" | "ETH", DISAGREE_BPS)]);
  const feed = update.updates.find((u) => u.feedId.toString("hex") === feedId)!;
  const c = pythCrossCheck({ priceE6: feed.priceE6, confE6: feed.confE6, publishTime: feed.publishTime, nowMs: Date.now(), exchanges: { coinbase: spot.coinbase, kraken: spot.kraken },
    maxDisagreeBps: DISAGREE_BPS, maxConfBps: MAX_CONF_BPS, minExchanges: 2 });
  if (!c.ok) throw new Error(`${sym}: REFUSING to post: ${c.reason}`);
  console.log(`    ${sym} Pyth $${U(feed.priceE6!)} ±$${U(feed.confE6!)} (${(Number(feed.confE6! * 1_000_000n / feed.priceE6!) / 100).toFixed(1)} bps) publish_time ${feed.publishTime}; Coinbase ${spot.coinbase} Kraken ${spot.kraken}: max deviation ${c.maxDevBps.toFixed(1)} bps <= ${DISAGREE_BPS}; VAA ${update.vaa.length} B, ${update.numSignatures} signatures, guardian set ${update.guardianSetIndex}`);
  return { update, feed };
}
const seedOf = (feedId: string) => `ps-${feedId.slice(0, 12)}`;
/** Post a checked update (FULL verification) and run `tail` after it, crank last. Returns the feed update that was posted. */
async function post(sym: string, feedId: string, what: string, tail: TransactionInstruction[] = []): Promise<PythFeedUpdate> {
  const { update, feed } = await checkedUpdate(sym, feedId);
  const scratch = await encodedVaaAddress(O, seedOf(feedId));
  const scratchState = classifyPythScratch(await conn.getAccountInfo(scratch, "confirmed"));
  if (scratchState.kind !== "empty") console.log(`    (scratch account ${scratch.toBase58()} is ${scratchState.kind}: ${scratchState.kind === "stranded" ? "closing it first" : scratchState.kind === "prefunded" ? "taking it over with AllocateWithSeed" : "refusing"})`);
  const g = await pythPostGroups({ payer: O, update, feeds: [feedId], shardId: SHARD, treasuryId: TREASURY, seed: seedOf(feedId), scratchState, tail,
    rentLamports: await conn.getMinimumBalanceForRentExemption(ENCODED_VAA_HEADER + update.vaa.length) });
  for (let i = 0; i < g.groups.length; i++) await send(`${sym} ${what} ${i + 1}/${g.groups.length}`, g.groups[i], [], g.computeUnits);
  return feed;
}
async function chainClock(): Promise<{ slot: bigint; unixTs: bigint }> {
  const slot = await conn.getSlot("confirmed");
  const t = await conn.getBlockTime(slot).catch(() => null);
  return { slot: BigInt(slot), unixTs: BigInt(t ?? Math.floor(Date.now() / 1000)) };
}

async function doSymbol(sym: string) {
  console.log(`\n== ${sym}`);
  const ent = entryOf(sym);
  if (!ent?.market) throw new Error(`manifest has no market for ${sym}`);
  const feedId = String(X.markets[sym]?.feedId ?? PYTH_FEED_IDS[sym] ?? "");
  if (!/^[0-9a-f]{64}$/.test(feedId)) throw new Error(`no Pyth feed id for ${sym}`);
  const MKT = new PublicKey(ent.market), feedAcc = derivePythPriceFeedAccount(SHARD, feedId), opKey = operatorKey(sym);
  const E: any = (X.markets[sym] ??= {});
  Object.assign(E, { feedId, priceFeedAccount: feedAcc.toBase58() });
  let mk = await market(MKT);
  ck.ok(mk.statusName === "Active" && mk.dex.equals(DEX), `${sym} market ${MKT.toBase58().slice(0, 8)}… is Active on the DEX (mark $${U(mk.markPrice)}, maxMove ${mk.maxMoveBps} bps, maxStaleness ${mk.maxStaleness}, fundingCfg ${mk.fundingCfg})`);
  ck.ok(!!mk.marketAdmin?.equals(O), `${sym} market admin is the signer ${O.toBase58().slice(0, 8)}… (UpdateMarketAuth needs it; the rotation stays reversible while it is not burned)`);

  // ---- 1. the persistent Pyth price-feed account (must exist BEFORE InitAdapter: its owner is pinned at init)
  let fa = await conn.getAccountInfo(feedAcc, "confirmed");
  if (!fa) {
    if (!LIVE) {
      // prove (read-only) that this cluster verifies a Hermes update: tx 1 of the full post, and the receiver's atomic path
      const { update, feed } = await checkedUpdate(sym, feedId);
      const g = await pythPostGroups({ payer: O, update, feeds: [feedId], shardId: SHARD, treasuryId: TREASURY, seed: seedOf(feedId) });
      const s1 = await simulate(g.groups[0]);
      ck.ok(s1.err === null, `${sym} simulation: createAccountWithSeed + init + write + verify_encoded_vaa_v1 of the Hermes VAA passes on this cluster (${s1.cu} CU)${s1.err ? ` — ${simErr(s1)}` : ""}`);
      const tmp = Keypair.generate();
      const s2 = await simulate([pythPostUpdateAtomic({ payer: O, priceUpdateAccount: tmp.publicKey, vaa: update.vaa, update: feed, treasuryId: TREASURY })]);
      ck.ok(s2.err === null, `${sym} simulation: the receiver accepts the merkle proof + data source (post_update_atomic, ${s2.cu} CU)${s2.err ? ` — ${simErr(s2)}` : ""}`);
      console.log(`    TODO create price-feed account ${feedAcc.toBase58()} (shard ${SHARD}): 2 transactions, rent ${await conn.getMinimumBalanceForRentExemption(PRICE_UPDATE_V2_SIZE)} lamports (one time)`);
      console.log(`    TODO adapter cfg (${ADAPTER_CFG_SIZE} B, rent ${await conn.getMinimumBalanceForRentExemption(ADAPTER_CFG_SIZE)} lamports), then the rotation proof by simulation`);
      return;
    }
    await post(sym, feedId, "first post (creates the price-feed account)");
    fa = await conn.getAccountInfo(feedAcc, "confirmed");
    E.firstPostAt = new Date().toISOString(); save();
  }
  if (!fa) throw new Error(`${sym}: price-feed account ${feedAcc.toBase58()} is still missing`);
  let pu = parsePriceUpdateV2(Buffer.from(fa.data));
  ck.ok(fa.owner.equals(PYTH_RECEIVER_PROGRAM_ID) && pu.full && pu.feedId.toString("hex") === feedId,
    `${sym} price-feed account ${feedAcc.toBase58()} (shard ${SHARD}): owner = Pyth receiver, verification Full, feed id matches (price $${pu.priceE6 === null ? "?" : U(pu.priceE6)}, publish_time ${pu.publishTime})`);

  // ---- 2. adapter cfg
  let cfgKey: PublicKey | null = E.adapterCfg ? new PublicKey(E.adapterCfg) : null;
  const ready = (b: Buffer) => b.length === ADAPTER_CFG_SIZE && b.readUInt32LE(0) !== 0;
  if (!cfgKey && X.pending[sym]) {
    const b = await acct(conn, new PublicKey(X.pending[sym]));
    if (b && ready(b)) { cfgKey = new PublicKey(X.pending[sym]); E.adapterCfg = cfgKey.toBase58(); console.log(`    adopted adapter cfg ${E.adapterCfg} (created by an interrupted run)`); }
    delete X.pending[sym]; save();
  }
  if (!cfgKey) {
    if (!LIVE) { console.log(`    TODO create the adapter cfg: [createAccount ${ADAPTER_CFG_SIZE} B, InitAdapter(PythV2, feed ${feedAcc.toBase58().slice(0, 8)}…, feed id pinned, maxFeedAge ${MAX_FEED_AGE}s, maxConf ${MAX_CONF_BPS} bps)] in one tx`); return; }
    const kp = Keypair.generate();
    X.pending[sym] = kp.publicKey.toBase58(); save();
    await send(`${sym} create adapter cfg + InitAdapter`, [
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(ADAPTER_CFG_SIZE), space: ADAPTER_CFG_SIZE, programId: ADP }),
      adapterInit(ADP, { cfg: kp.publicKey, admin: O, percolator: P, market: MKT, feed: feedAcc, feedType: FEED_TYPE.PYTH_V2, maxFeedAge: MAX_FEED_AGE, maxConfBps: MAX_CONF_BPS, fundingBpsPerStep: 0n, feedId: Buffer.from(feedId, "hex") }),
    ], [kp]);
    await waitFor(conn, kp.publicKey, ready, `${sym} adapter cfg`);
    cfgKey = kp.publicKey; E.adapterCfg = cfgKey.toBase58(); E.createdAt = new Date().toISOString(); delete X.pending[sym]; save();
  }
  const cInfo = await conn.getAccountInfo(cfgKey, "confirmed");
  if (!cInfo || !cInfo.owner.equals(ADP)) throw new Error(`${sym}: adapter cfg ${cfgKey.toBase58()} is missing / not owned by the adapter program`);
  const c = parseAdapterConfig(Buffer.from(cInfo.data));
  const [pda, bump] = deriveOracleAuth(ADP, cfgKey);
  E.oracleAuthPda = pda.toBase58(); E.operatorOracleAuth = opKey.toBase58(); E.maxFeedAgeSec = Number(c.maxFeedAge); E.maxConfBps = Number(c.maxConfBps);
  ck.ok(c.feedType === FEED_TYPE.PYTH_V2 && c.market.equals(MKT) && c.percolator.equals(P) && c.feed.equals(feedAcc) && c.feedOwner.equals(PYTH_RECEIVER_PROGRAM_ID) && (c.flags & 2) !== 0 && c.feedId.toString("hex") === feedId,
    `${sym} adapter cfg ${cfgKey.toBase58()}: PythV2, bound to this market + program, feed account + owner (receiver) + feed id pinned`);
  ck.ok(c.pdaBump === bump && !c.hasQuote && c.ewmaAlphaBps === 0n && !c.hybridAfterHours && c.fundingBpsPerStep === 0n, `${sym} adapter cfg: canonical PDA bump ${bump}, single leg, EWMA off, fundingBpsPerStep 0 -> oracle PDA ${pda.toBase58()}`);
  ck.ok(c.maxFeedAge === MAX_FEED_AGE && c.maxConfBps === MAX_CONF_BPS, `${sym} adapter cfg: maxFeedAge ${c.maxFeedAge}s, maxConf ${c.maxConfBps} bps${c.maxFeedAge === MAX_FEED_AGE && c.maxConfBps === MAX_CONF_BPS ? "" : ` (requested ${MAX_FEED_AGE}s / ${MAX_CONF_BPS} bps — the cfg is immutable)`}`);
  save();

  const crankIx = adapterCrank(ADP, { cfg: cfgKey, market: MKT, feed: feedAcc, percolator: P });
  const isEmpty = (k: Market) => k.oiLong === 0n && k.oiShort === 0n && k.rawBasisLong === 0n && k.rawBasisShort === 0n;
  const predict = (k: Market, feedPrice: bigint, slot: bigint) => adapterCrankStep({ mark: k.markPrice, feedPrice, maxMoveBps: k.maxMoveBps, landingSlot: slot + 2n, lastOracleSlot: k.lastOracleSlot, isEmpty: isEmpty(k) }).price;
  mk = await market(MKT);
  const rotated = mk.oracleAuth.equals(pda);
  if (!rotated) ck.ok(mk.oracleAuth.equals(opKey), `${sym} oracleAuth is the operator key ${opKey.toBase58().slice(0, 8)}… (not rotated yet)`);
  else ck.note(`${sym} oracleAuth is ALREADY the adapter PDA ${pda.toBase58()}`);

  // ---- rollback
  if (ROLLBACK) {
    if (!rotated) { ck.note(`${sym}: nothing to roll back (oracleAuth is ${mk.oracleAuth.toBase58()})`); return; }
    const ix = rotateOracleAuth(P, { market: MKT, admin: O, newOracle: opKey });
    if (!LIVE) { const s = await simulate([ix], [MKT]); ck.ok(s.err === null && !!s.accounts[0] && parseMarket(s.accounts[0]).oracleAuth.equals(opKey), `${sym} simulation: UpdateMarketAuth role 1 back to the operator key ${opKey.toBase58()} passes${s.err ? ` — ${simErr(s)}` : ""}`); return; }
    E.rollbackSig = await send(`${sym} ROLLBACK oracleAuth -> operator key`, [ix]);
    const after = parseMarket(await waitFor(conn, MKT, (b) => parseMarket(b).oracleAuth.equals(opKey), `${sym} rollback`));
    E.rolledBackAt = new Date().toISOString(); save();
    ck.ok(after.oracleAuth.equals(opKey), `${sym} ROLLED BACK: oracleAuth = operator key ${opKey.toBase58()} (the operator keeper can push again; mark $${U(after.markPrice)})`);
    return;
  }

  // ---- 3. proof by simulation: [rotate, crank] on a fresh post (nothing changes on-chain except the Pyth feed account)
  if (!rotated) {
    let clock = await chainClock();
    let rej = adapterPythReject(pu, { ...clock, unixTs: clock.unixTs + 10n, maxFeedAge: c.maxFeedAge, maxConfBps: c.maxConfBps, feedId: c.feedId });
    if (rej !== null && LIVE && !ROTATE) {
      await post(sym, feedId, "post (for the rotation proof)");
      pu = parsePriceUpdateV2(Buffer.from((await conn.getAccountInfo(feedAcc, "confirmed"))!.data));
      clock = await chainClock();
      rej = adapterPythReject(pu, { ...clock, maxFeedAge: c.maxFeedAge, maxConfBps: c.maxConfBps, feedId: c.feedId });
    }
    if (!ROTATE) {
      mk = await market(MKT);
      const s = await simulate([rotateOracleAuth(P, { market: MKT, admin: O, newOracle: pda }), crankIx], [MKT]);
      if (rej !== null) {
        const code = /custom program error: 0x([0-9a-f]+)/.exec(s.logs.join(" "))?.[1];
        ck.ok(s.err !== null && code !== undefined && parseInt(code, 16) === rej, `${sym} simulation [rotate, crank] with the on-chain Pyth feed as it is (publish_time ${pu.publishTime}): the adapter rejects it with ${rej} exactly as predicted (${rej === 300 ? "feedStale: a fresh post is needed — run with --live" : rej})`);
      } else {
        const sm = s.accounts[0] ? parseMarket(s.accounts[0]) : null;
        const want = predict(mk, pu.priceE6!, clock.slot);
        ck.ok(s.err === null && !!sm && sm.oracleAuth.equals(pda), `${sym} simulation [UpdateMarketAuth -> PDA, adapter Crank] passes (${s.cu} CU)${s.err ? ` — ${simErr(s)}` : ""}`);
        if (sm) ck.ok(sm.markPrice === want && sm.lastOracleSlot > mk.lastOracleSlot, `${sym} simulated crank: mark $${U(mk.markPrice)} -> $${U(sm.markPrice)} (Pyth $${U(pu.priceE6!)}; predicted $${U(want)}), oracle slot refreshed`);
      }
      console.log(`    ${sym} ready: ${LIVE ? "run again with --live --rotate to switch the oracle authority" : "DRY — nothing sent"}`);
      return;
    }
  }

  // ---- 4. rotate (or, when already rotated, a live post + crank)
  if (!LIVE) {
    const s = await simulate(rotated ? [crankIx] : [rotateOracleAuth(P, { market: MKT, admin: O, newOracle: pda }), crankIx], [MKT]);
    ck.note(`${sym} DRY --rotate: simulation of ${rotated ? "[crank]" : "[rotate, crank]"} against the CURRENT on-chain feed -> ${s.err === null ? "passes" : simErr(s)} (a live run posts a fresh update first)`);
    return;
  }
  const before = mk;
  const tail = rotated ? [crankIx] : [rotateOracleAuth(P, { market: MKT, admin: O, newOracle: pda }), crankIx];
  const posted = await post(sym, feedId, rotated ? "post + crank" : "post + ROTATE oracleAuth -> adapter PDA + crank", tail);
  const after = parseMarket(await waitFor(conn, MKT, (b) => { const k = parseMarket(b); return k.oracleAuth.equals(pda) && k.lastOracleSlot > before.lastOracleSlot; }, `${sym} rotation + crank`));
  const want = predict(before, posted.priceE6!, before.lastOracleSlot + 10n);
  if (!rotated) { E.rotatedAt = new Date().toISOString(); E.rotateSig = costs[costs.length - 1].sig; delete E.rolledBackAt; delete E.rollbackSig; }
  E.lastCrank = { at: new Date().toISOString(), markBefore: before.markPrice.toString(), markAfter: after.markPrice.toString(), pyth: posted.priceE6!.toString(), sig: costs[costs.length - 1].sig };
  save();
  ck.ok(after.oracleAuth.equals(pda), `${sym} oracleAuth = adapter PDA ${pda.toBase58()}${rotated ? "" : " (ROTATED in the same transaction as the first crank)"}`);
  const dist = (a: bigint, b: bigint) => (a > b ? a - b : b - a);
  // exact unless a keeper push landed between our read and the crank; then the mark must at least be no further from Pyth
  ck.ok(after.markPrice === want || dist(after.markPrice, posted.priceE6!) <= dist(before.markPrice, posted.priceE6!), `${sym} crank moved the mark $${U(before.markPrice)} -> $${U(after.markPrice)} toward Pyth $${U(posted.priceE6!)} (adapter clamp predicts $${U(want)}; premium EWMA ${before.premiumE6} -> ${after.premiumE6})`);
}

(async () => {
  const genesis = await conn.getGenesisHash();
  const cluster = genesis === GENESIS.mainnet ? "mainnet-beta" : genesis === GENESIS.devnet ? "devnet" : "unknown";
  if (cluster === "unknown") throw new Error("unknown cluster");
  if (cluster === "mainnet-beta" && LIVE && process.env.CONFIRM_MAINNET !== "yes") throw new Error("refusing to send on mainnet-beta without CONFIRM_MAINNET=yes");
  console.log(`round-4 Pyth oracle (${cluster}, ${LIVE ? "LIVE" : "DRY"}${ROTATE ? " --rotate" : ROLLBACK ? " --rollback" : ""}): percolator ${P.toBase58()} adapter ${ADP.toBase58()} signer ${O.toBase58()} manifest ${MANI_PATH}`);
  console.log(`  Hermes ${hermes.url ?? "https://hermes.pyth.network"} (${hermesKey ? "key loaded" : "NO key: public endpoint"}); shard ${SHARD}, treasury ${TREASURY}, maxFeedAge ${MAX_FEED_AGE}s, maxConf ${MAX_CONF_BPS} bps, cross-check ${DISAGREE_BPS} bps`);
  // the three Pyth programs + the accounts every post touches must exist on this cluster
  const need = [PYTH_RECEIVER_PROGRAM_ID, PYTH_PUSH_ORACLE_PROGRAM_ID, PYTH_WORMHOLE_PROGRAM_ID, ADP, derivePythConfig(), derivePythTreasury(TREASURY)];
  const infos = await conn.getMultipleAccountsInfo(need, "confirmed");
  ck.ok(infos.slice(0, 4).every((a) => !!a?.executable), "Pyth receiver, push oracle, Wormhole receiver and the oracle_adapter are deployed");
  ck.ok(!!infos[4] && !!infos[5] && infos[5]!.lamports >= await conn.getMinimumBalanceForRentExemption(0), `Pyth receiver config + treasury ${TREASURY} exist (treasury ${infos[5]?.lamports ?? 0} lamports, rent-exempt)`);
  Object.assign(X, { shardId: SHARD, treasuryId: TREASURY, maxFeedAgeSec: Number(MAX_FEED_AGE), maxConfBps: Number(MAX_CONF_BPS), receiver: PYTH_RECEIVER_PROGRAM_ID.toBase58(), pushOracle: PYTH_PUSH_ORACLE_PROGRAM_ID.toBase58(), wormhole: PYTH_WORMHOLE_PROGRAM_ID.toBase58() });
  void derivePythGuardianSet;
  const bal0 = await conn.getBalance(O, "confirmed");
  const c0 = await conservation(conn, P, DEX);
  for (const s of SYMS) {
    try { await doSymbol(s); } catch (e) { ck.ok(false, `${s}: ${maskPythSecrets(errName(e))}`); }
  }
  if (Object.keys(X.pending).length === 0) delete X.pending;
  save();
  const c1 = await conservation(conn, P, DEX);
  ck.ok(c0.ok && c1.ok, `conservation V == SPL == C+I+R+S+Rew before and after (${c1.line})`);
  if (costs.length) {
    const bal1 = await conn.getBalance(O, "confirmed");
    console.log(`\ncost: ${costs.length} transactions, fees ${costs.reduce((a, x) => a + x.fee, 0)} lamports, signer balance ${bal1 - bal0 >= 0 ? "+" : ""}${bal1 - bal0} lamports (fees + one-time rent of new accounts)`);
  }
  console.log(`\nR4-PYTH ${LIVE ? "LIVE" : "DRY"}${ROTATE ? " ROTATE" : ROLLBACK ? " ROLLBACK" : ""}: ${ck.pass} ok, ${ck.fails.length} failed; transactions sent: ${sent}`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error("ERR", maskPythSecrets(String((e as Error)?.message ?? e)).slice(0, 600)); process.exit(1); });
