/** DEVNET ONLY. OUR KEEPER'S Op 4 PATH, replayed exactly: src/lean/pyth-keeper.ts PythAdapterPusher.push (the class the quote
 *  keeper runs with ORACLE_SOURCE=pyth) against a PythV2 OracleAdapter cfg on THIS core. A real Hermes update (Bearer key from
 *  ~/.pyth, never printed) is posted with FULL Wormhole verification into the devnet Pyth push-oracle price-feed account (shard 7,
 *  the keeper default) and the adapter Crank CPIs Core Op 4. The pusher builds, preflights and sends the transactions itself:
 *  setComputeUnitLimit(40,000 [+ post CU] + nonce), no priority fee, post groups then the crank LAST.
 *  Arms: (K1) post + crank on a market WITH OI and a 1% mark gap -> clamped; (K2..) crank-only / post per the pusher's own reuse
 *  rule, clamped until the mark converges, then IN-BAND with funding (fundingCfg cap 1000 bps / 8h, fundingBpsPerStep 1);
 *  (E1) empty-market snap. After each push: mark == the pusher's prediction (adapterCrankStep), lastOracleSlot == the crank slot,
 *  kL / kS deltas recorded; per-program CU at every depth vs the tx CU limit (headroom). Conservation at the end. */
import { Keypair, PublicKey, SystemProgram, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { createMint, createAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { conservation } from "../../scripts/_lean-lib.js";
import { LABEL, P, funder, O, conn, AUX, E6, rowsFor, sendTx, sendNoPreflight, acct, sleep, txCu, outcome, name } from "./_h.js";

const ADP = new PublicKey(AUX.adapter);
const FEED_ID = Buffer.from("e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", "hex");   // BTC/USD
const SHARD = L.DEFAULT_PYTH_SHARD_ID;
const { row, info, say, st } = rowsFor("kpath");
let pythKey: string | undefined; try { pythKey = fs.readFileSync(`${process.env.HOME}/.pyth`, "utf8").replace(/\s/g, "") || undefined; } catch { pythKey = undefined; }

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`KPATH ${LABEL}: core ${P.toBase58()} adapter ${ADP.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL); Pyth key ${pythKey ? "present" : "ABSENT"}`);
  const FEED = L.derivePythPriceFeedAccount(SHARD, FEED_ID);
  let reading: L.PythCheckedReading | null = null;
  async function read() {
    const h = await L.fetchHermesLatest([FEED_ID], { apiKey: pythKey, timeoutMs: 6_000 });
    const feed = h.update.updates.find((u) => u.feedId.equals(FEED_ID))!;
    reading = { update: h.update, feed, priceE6: feed.priceE6!, confE6: feed.confE6!, fetchedMs: h.fetchedMs, check: { ok: true, reason: "", maxDevBps: 0, used: [] } };
    return reading;
  }
  const p0 = (await read()).priceE6;
  info("bed.pyth", `Hermes BTC/USD ${L.fmtUsdE6(p0)} conf ${reading!.confE6} publish ${reading!.feed.publishTime}; price-feed account ${FEED.toBase58()} (shard ${SHARD})`);

  // ---------------------------------------------------------------- bed
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const fTok = await createAccount(conn, funder, mint, O, Keypair.generate(), { commitment: "confirmed" });
  await mintTo(conn, funder, mint, fTok, funder, 10_000n * E6, [], { commitment: "confirmed" });
  const dexK = Keypair.generate(), DEX = dexK.publicKey;
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: DEX, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }), L.initDex(P, { dex: DEX, admin: O, mint, decimals: 6 })], [dexK]);
  const V: L.VaultAccounts = { dex: DEX, mint, vault: L.deriveDexVault(P, DEX)[0] };
  async function market(initPrice: bigint, fundingCfg: bigint) {
    const mk = Keypair.generate(), cfg = Keypair.generate();
    const params: L.MarketParams = { initPrice, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 0n, maxMoveBps: 40n, maxOi: 1_000_000n * E6, maxStaleness: 3000n, minMm: E6, fundingCfg };
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mk.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
      L.createMarket(P, { dex: DEX, market: mk.publicKey, mint, oracleAuth: L.deriveOracleAuth(ADP, cfg.publicKey)[0], params })], [mk]);
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: cfg.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.ADAPTER_CFG_SIZE), space: L.ADAPTER_CFG_SIZE, programId: ADP }),
      L.adapterInit(ADP, { cfg: cfg.publicKey, payer: O, percolator: P, market: mk.publicKey, feed: FEED, feedType: L.FEED_TYPE.PYTH_V2, maxFeedAge: 60n, maxConfBps: 100n, fundingBpsPerStep: 1n, feedId: FEED_ID })], [cfg]);
    return { MK: mk.publicKey, CFG: cfg.publicKey };
  }
  const MP = await market((p0 * 101n) / 100n, L.packFundingCap(1000));   // OI + a 1% gap above Pyth: clamped, then in-band with funding
  const ME = await market((p0 * 90n) / 100n, L.packFundingCap(1000));    // empty: snap
  const mkt = async (k: PublicKey) => L.parseMarket((await acct(conn, k))!);
  // two portfolios, a position at the init price (the market's lastOracleSlot = its creation slot, staleness 3000)
  const users: Keypair[] = [Keypair.generate(), Keypair.generate()], pf: PublicKey[] = [];
  for (const u of users) { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
      L.initPortfolio(P, { dex: DEX, portfolio: k.publicKey, owner: u.publicKey }), L.depositCollateral(P, V, { portfolio: k.publicKey, depositor: O, sourceToken: fTok, amount: 300n * E6 })], [k, u]); pf.push(k.publicKey); }
  const QTY = 3_000n;   // 0.003 BTC
  const tr = await sendNoPreflight(conn, funder, [L.trade(P, { dex: DEX, market: MP.MK, longPortfolio: pf[0], longOwner: users[0].publicKey, shortPortfolio: pf[1], shortOwner: users[1].publicKey, mode: 0, qty: QTY })], users);
  row("bed.open", tr.ok, `OPEN ${QTY} atoms long pf0 / short pf1 on MP at the init price (no crank yet)`, "OK", name(outcome(tr.err).tag), tr.sig);
  const m0 = await mkt(MP.MK);
  const bed = { core: P.toBase58(), dex: DEX.toBase58(), MP: MP.MK.toBase58(), CFG_P: MP.CFG.toBase58(), ME: ME.MK.toBase58(), CFG_E: ME.CFG.toBase58(), feed: FEED.toBase58(), pfls: pf.map((k) => k.toBase58()) };
  fs.writeFileSync(`${process.env.SMOKE_OUT}/bed-kpath-${LABEL}.json`, JSON.stringify(bed, null, 1) + "\n"); say(`bed ${JSON.stringify(bed)}`);
  info("bed.mp", `MP mark ${L.fmtUsdE6(m0.markPrice)} oi ${m0.oiLong}/${m0.oiShort} maxMove ${m0.maxMoveBps} fundingCfg cap ${m0.maxFund8hBps} kL ${m0.kLong} kS ${m0.kShort}`);

  // ---------------------------------------------------------------- the keeper's pusher, unchanged
  const sent: { sig: string; signatures: number }[] = [];
  const pusher = (cfg: PublicKey, mk: PublicKey) => new L.PythAdapterPusher({ conn, payer: funder, adapterProgram: ADP, adapterCfg: cfg, percolator: P, market: mk, feedId: FEED_ID, shardId: SHARD,
    source: { latest: () => reading }, seedTag: `sm${LABEL}`, log: (l) => say(`  pusher: ${l}`), onTx: (i) => sent.push({ sig: i.sig, signatures: i.signatures }) });
  const cuRows: any[] = [];
  async function doPush(id: string, pu: L.PythAdapterPusher, mk: PublicKey, forcePost: boolean, extraLabel = "") {
    await read();
    const before = await mkt(mk), slot = BigInt(await conn.getSlot("confirmed")), n0 = sent.length;
    let res: L.PythPushResult;
    try { res = await pu.push({ m: before, slot, forcePost }); }
    catch (e) { row(id, false, `keeper push${extraLabel}`, "OK", `THREW ${String((e as Error)?.message ?? e).slice(0, 300)}`); return null; }
    const after = await mkt(mk);
    const txs = sent.slice(n0);
    const crank = await txCu(res.sig!);
    const core4 = crank?.progs.filter((p) => p.prog === P.toBase58()) ?? [];
    const adp = crank?.progs.find((p) => p.prog === ADP.toBase58() && p.depth === 1);
    const postCu: number[] = [];
    for (const t of txs.slice(0, -1)) { const c = await txCu(t.sig); if (c) postCu.push(c.tx); }
    const isEmpty = before.oiLong === 0n && before.oiShort === 0n;
    const arm = isEmpty ? "empty-snap" : res.capped ? "clamped" : res.fundE6 > 0n ? "in-band+funding" : "in-band";
    const kMoved = after.kLong !== before.kLong || after.kShort !== before.kShort;
    const okPrice = after.markPrice === res.price, okSlot = after.lastOracleSlot === BigInt(res.slot!), okFund = true;   // k moves with every price move on a market with OI (and funding adds to it): recorded, not asserted
    row(id, okPrice && okSlot && okFund, `keeper push${extraLabel}: ${res.posted ? "POST + crank" : "crank-only"} (${res.txs} tx), arm ${arm}; mark ${L.fmtUsdE6(before.markPrice)} -> ${L.fmtUsdE6(after.markPrice)} (feed ${L.fmtUsdE6(res.feedPrice)}), fund ${res.fundSign}/${res.fundE6}`,
      "OK; mark == prediction; lastOracleSlot == crank slot",
      `OK; mark ${after.markPrice === res.price ? "==" : "!="} prediction ${res.price}; slot ${okSlot ? "==" : "!="}; dkL ${after.kLong - before.kLong} dkS ${after.kShort - before.kShort}`, res.sig!,
      { tag: "OK", arm, posted: res.posted, txs: res.txs, fundE6: res.fundE6, capped: res.capped });
    const c = { id, arm, posted: res.posted, crankTx: crank?.tx, limit: crank?.limit, headroom: crank && crank.limit ? crank.limit - crank.tx : null, adapter: adp?.consumed, coreOp4: core4.map((p) => `${p.consumed}@d${p.depth}`).join(","), postTxs: postCu, sigs: txs.map((t) => t.sig) };
    cuRows.push(c);
    info(`${id}.cu`, `crank tx CU ${crank?.tx} of limit ${crank?.limit} (headroom ${c.headroom}); adapter ${adp?.consumed}; core Op 4 ${c.coreOp4}; post txs ${JSON.stringify(postCu)}`);
    return res;
  }
  const puP = pusher(MP.CFG, MP.MK), puE = pusher(ME.CFG, ME.MK);
  await doPush("K1", puP, MP.MK, true, " forcePost (OI, 1% gap)");
  let seen = new Set<string>(cuRows.map((c) => c.arm));
  for (let i = 2; i <= 10 && !(seen.has("in-band+funding") && i > 4); i++) {
    await sleep(1600);
    await doPush(`K${i}`, puP, MP.MK, false);
    seen = new Set<string>(cuRows.map((c) => c.arm));
  }
  if (!cuRows.some((c) => c.arm === "in-band+funding")) info("K.nofund", "NO in-band push with funding happened within 10 pushes (the mark did not converge to Pyth)");
  if (!cuRows.some((c) => !c.posted)) info("K.nocrankonly", "every push posted (the feed moved > 2 bps between pushes)");
  await doPush("E1", puE, ME.MK, false, " empty market");
  await sleep(1600);
  await doPush("E2", puE, ME.MK, false, " empty market again");
  fs.writeFileSync(`${process.env.SMOKE_OUT}/kpath-cu-${LABEL}.json`, JSON.stringify(cuRows, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n");
  await pusher(MP.CFG, MP.MK).sweep().catch(() => false);
  const c = await conservation(conn, P, DEX);
  row("Z.cons", c.ok, "conservation V == SPL == C+I+R+Rew+B", "ok", c.line);
  say(`DONE ${LABEL}: ${st.pass} pass, ${st.fail} fail; txs sent by the pusher ${sent.length}; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(st.fail ? 1 : 0);
})().catch((e) => { console.error(`FATAL ${L.maskSecrets(String(e?.stack ?? e))}`); process.exit(1); });
