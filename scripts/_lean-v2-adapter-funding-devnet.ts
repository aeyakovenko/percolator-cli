/** DEVNET ONLY. percolator-lean 06b4f17: can an ADAPTER-fed market carry funding?
 *
 *  06b4f17 moved the funding out of the core: UpdateOracle applies the (fundSign, fundE6) its oracle authority passes,
 *  inside a cap (fundingCfg bits 32..47). The oracle adapter's ELF did not change. OracleAdapter.lean (:728-746) passes
 *  fundBps = 0 whenever the market's fundingCfg != 0 and its own fundingBpsPerStep otherwise. This script shows both
 *  halves on a deployment made by scripts/lean-v2-deploy.ts --devnet, on two Pyth-fed markets at the round-5 parameters:
 *    CAP   fundingCfg = the largest cap (1000 bps / 8 h), adapter fundingBpsPerStep 0. With open interest, every crank's
 *          K change is compared with the price move alone: kLong += dMark x K_SCALE, kShort -= dMark x K_SCALE, although
 *          the cap left room for funding (oracleFundingCapE6 > 0).
 *    STEP  fundingCfg = 0, adapter fundingBpsPerStep 1. With open interest a crank that has to move the mark carries
 *          funding and the core rejects it (104): simulated only, plus the same crank on an EMPTY twin (snap, no funding).
 *  Env: V2_MANIFEST, OUT (default <manifest dir>/proof), CRANKS (default 10). No secret is printed. */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as fs from "fs";
import * as path from "path";
import {
  LEAN_ABI, assertDevnet, maskSecrets, manifestAbi, PORTFOLIO_SIZE, TRADE_MODE, FEED_TYPE, packFundingCapV2, oracleFundingCapE6,
  createMarketV2, marketParamsV2Problem, initPortfolio, depositCollateral, trade, withLegRefresh, adapterInit, adapterCrank,
  deriveDexVault, deriveOracleAuth, parseMarket, parseAdapterConfig, parsePriceUpdateV2, type VaultAccounts, type MarketParamsV2,
} from "../src/lean/index.js";
import { HOME, loadKp, makeConn, sendTx, acct, readManifest, sleep } from "./_r4-eth-lib.js";
import { pythCranker, simulate } from "./_r5-lib.js";

const MANI_PATH = process.env.V2_MANIFEST!;
const mani = readManifest(MANI_PATH);
if (manifestAbi(mani) !== "v2" || !String(mani.cluster).startsWith("devnet")) throw new Error(`${MANI_PATH} is not a devnet v2 manifest`);
const OUT = `${process.env.OUT ?? `${path.dirname(MANI_PATH)}/proof`}/adapter-funding.json`;
const st: any = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : {};
const save = () => fs.writeFileSync(OUT, JSON.stringify(st, null, 1) + "\n");
const conn = makeConn(process.env.SOLANA_RPC_URL ?? `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`);
const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const V2 = LEAN_ABI.v2;
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const say = (l: string) => console.log(maskSecrets(l));
const send = async (ixs: TransactionInstruction[], signers: Keypair[] = []) => { await assertDevnet(conn); const s = await sendTx(conn, funder, ixs, signers, 800_000); await sleep(600); return s; };
const market = async (k: PublicKey) => parseMarket((await acct(conn, k))!);
const rentOf = (n: number) => conn.getMinimumBalanceForRentExemption(n);
const py = mani.pythOracle.markets.BTC, FEED = new PublicKey(py.priceFeedAccount), feedId: string = py.feedId;
const feedNow = async () => parsePriceUpdateV2((await acct(conn, FEED))!).priceE6!;
async function newPortfolio(amount: bigint) {
  const kp = Keypair.generate();
  await send([SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rentOf(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
    initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: O }), depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount })], [kp]);
  return kp.publicKey;
}
async function newAdapterMarket(tag: string, fundingCfg: bigint, fundingBpsPerStep: bigint): Promise<{ market: PublicKey; cfg: PublicKey }> {
  if (st[tag]?.market) return { market: new PublicKey(st[tag].market), cfg: new PublicKey(st[tag].adapterCfg) };
  const params: MarketParamsV2 = { initPrice: await feedNow(), imBps: 2000n, mmBps: 1000n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 5n, maxOi: 1_000_000_000_000n, maxStaleness: 9000n, minMm: 1_000_000n, rewardRecipient: O, fundingCfg, maxFrontBps: 5000n };
  const prob = marketParamsV2Problem(params); if (prob) throw new Error(prob);
  const mKp = Keypair.generate(), aKp = Keypair.generate(), [oracleAuth] = deriveOracleAuth(ADP, aKp.publicKey);
  await send([
    SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mKp.publicKey, lamports: await rentOf(V2.sizes.market), space: V2.sizes.market, programId: P }),
    createMarketV2(P, { dex: DEX, market: mKp.publicKey, mint: MINT, oracleAuth, params }),
    SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: aKp.publicKey, lamports: await rentOf(V2.sizes.adapterCfg), space: V2.sizes.adapterCfg, programId: ADP }),
    adapterInit(ADP, { cfg: aKp.publicKey, admin: O, percolator: P, market: mKp.publicKey, feed: FEED, feedType: FEED_TYPE.PYTH_V2, maxFeedAge: 60n, maxConfBps: 50n, fundingBpsPerStep, feedId: Buffer.from(feedId, "hex"), cfgSigns: true })], [mKp, aKp]);
  st[tag] = { market: mKp.publicKey.toBase58(), adapterCfg: aKp.publicKey.toBase58(), fundingCfg: fundingCfg.toString(), adapterFundingBpsPerStep: fundingBpsPerStep.toString() }; save();
  return { market: mKp.publicKey, cfg: aKp.publicKey };
}
const cranker = (m: PublicKey, cfg: PublicKey) => pythCranker(conn, funder, { adapter: ADP, adapterCfg: cfg, percolator: P, market: m, feedId, symbol: "BTC", shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "v2s", log: () => undefined });
async function open(tag: string, m: PublicKey, cfg: PublicKey) {
  if (st[tag].opened) return;
  st[tag].long ??= (await newPortfolio(30_000_000n)).toBase58(); st[tag].short ??= (await newPortfolio(30_000_000n)).toBase58(); save();
  await cranker(m, cfg).crank();   // empty market: the mark snaps onto the feed; the trade needs a fresh oracle
  await send((await withLegRefresh(conn, [trade(P, { dex: DEX, market: m, longPortfolio: new PublicKey(st[tag].long), longOwner: O, shortPortfolio: new PublicKey(st[tag].short), shortOwner: O, mode: TRADE_MODE.OPEN as any, qty: 1_000n })], { percolator: P })).instructions);
  st[tag].opened = true; save();
}

(async () => {
  await assertDevnet(conn);
  say(`adapter funding at ${V2.commit} — program ${P.toBase58()} adapter ${ADP.toBase58()}`);
  // ---- CAP: a market WITH a funding cap, fed by the adapter
  const cap = await newAdapterMarket("CAP", packFundingCapV2(1000), 0n);
  await open("CAP", cap.market, cap.cfg);
  const a0 = parseAdapterConfig((await acct(conn, cap.cfg))!);
  const rows: any[] = (st.CAP.rows ??= []);
  for (let i = rows.length; i < Number(process.env.CRANKS ?? "10"); i++) {
    const m0 = await market(cap.market);
    try { await cranker(cap.market, cap.cfg).crank(); } catch (e) { say(`  CAP crank ${i} failed: ${String((e as Error).message).slice(0, 160)}`); await sleep(4000); continue; }
    const m1 = await market(cap.market);
    if (m1.lastOracleSlot === m0.lastOracleSlot) { await sleep(4000); continue; }
    const dMark = m1.markPrice - m0.markPrice, dKL = m1.kLong - m0.kLong, dKS = m1.kShort - m0.kShort;
    const room = oracleFundingCapE6(m0, m1.markPrice, m1.lastOracleSlot);
    const priceOnly = dKL === dMark * V2.kScale && dKS === -dMark * V2.kScale;
    rows.push({ slot: m1.lastOracleSlot.toString(), dt: (m1.lastOracleSlot - m0.lastOracleSlot).toString(), mark0: m0.markPrice.toString(), mark1: m1.markPrice.toString(), dMark: dMark.toString(), dKLong: dKL.toString(), dKShort: dKS.toString(), fundingRoomE6: room.toString(), priceOnly }); save();
    say(`  CAP crank ${i}: dt ${m1.lastOracleSlot - m0.lastOracleSlot} mark ${m0.markPrice} -> ${m1.markPrice} (d ${dMark}); K long ${dKL} K short ${dKS} == +/- dMark x ${V2.kScale}: ${priceOnly}; the cap allowed a funding of up to ${room} atoms per unit`);
    await sleep(5000);
  }
  const m = await market(cap.market);
  const all = rows.length > 0 && rows.every((r) => r.priceOnly), withRoom = rows.filter((r) => BigInt(r.fundingRoomE6) > 0n).length, moved = rows.filter((r) => r.dMark !== "0").length;
  say(`RESULT CAP: market ${cap.market.toBase58()} fundingCfg ${m.fundingCfg} (cap ${m.funding?.maxFund8hBps} bps / 8 h), oracleAuth = adapter PDA, adapter fundingBpsPerStep ${a0.fundingBpsPerStep}, oi ${m.oiLong}/${m.oiShort}: ${rows.length} cranks landed (${moved} moved the mark), K changed by the PRICE MOVE ALONE on ${rows.filter((r) => r.priceOnly).length} of them (${withRoom} had room for funding under the cap) -> ${all ? "the adapter passes NO funding" : "FUNDING SEEN"}`);
  st.CAP.result = { cranks: rows.length, moved, priceOnly: rows.filter((r) => r.priceOnly).length, withFundingRoom: withRoom }; save();

  // ---- STEP: fundingCfg 0 + an adapter with its own fundingBpsPerStep: the crank carries funding, the core rejects it
  const step = await newAdapterMarket("STEP", 0n, 1n);
  await open("STEP", step.market, step.cfg);
  const twin = await newAdapterMarket("STEPEMPTY", 0n, 1n);
  const probes: any[] = (st.STEP.probes = []);
  for (let i = 0; probes.filter((p: any) => p.gapBps < 5).length < 4 && i < 60; i++) {
    const ms = await market(step.market), feed = await feedNow();
    if (feed === ms.markPrice) { await sleep(3000); continue; }   // the adapter adds funding only when it moves the mark
    // A FULL clamp step leaves no budget, so the adapter's funding is 0 and the crank passes: walk the mark to within one
    // step of the feed with real cranks first; the probe that matters is the PARTIAL step (gap below maxMove)
    const gap = feed > ms.markPrice ? feed - ms.markPrice : ms.markPrice - feed, fullStep = (ms.markPrice * ms.maxMoveBps) / 10_000n;
    if (gap >= fullStep) {
      try { await cranker(step.market, step.cfg).crank(); say(`  STEP walk: gap ${Number((gap * 1_000_000n) / ms.markPrice) / 100} bps >= the full step: a real crank was sent (a full step leaves no clamp budget -> no funding)`); }
      catch (err) { const t = String((err as Error).message); probes.push({ mark: ms.markPrice.toString(), feed: feed.toString(), gapBps: Number((gap * 1_000_000n) / ms.markPrice) / 100, loaded: `SENT and failed: ${/"Custom":104| 0x68\b/.test(t) ? "104 oracleClamp" : t.slice(0, 80)}`, empty: "-" }); save(); say(`  STEP walk crank failed: ${t.slice(0, 160)}`); }
      await sleep(2500); continue;
    }
    const ix = adapterCrank(ADP, { cfg: step.cfg, market: step.market, feed: FEED, percolator: P });
    const ixE = adapterCrank(ADP, { cfg: twin.cfg, market: twin.market, feed: FEED, percolator: P });
    const r = await simulate(conn, O, [ix]), rE = await simulate(conn, O, [ixE]);
    probes.push({ mark: ms.markPrice.toString(), feed: feed.toString(), gapBps: Number((gap * 1_000_000n) / ms.markPrice) / 100, loaded: r.name, empty: rE.name }); save();
    say(`  STEP probe ${probes.length}: mark ${ms.markPrice} feed ${feed} (gap ${Number((gap * 1_000_000n) / ms.markPrice) / 100} bps, a PARTIAL step): crank of the LOADED market simulates ${r.name}; crank of the EMPTY twin simulates ${rE.name}`);
    await sleep(4000);
  }
  say(`RESULT STEP: market ${step.market.toBase58()} fundingCfg 0, adapter fundingBpsPerStep 1, oi ${(await market(step.market)).oiLong}: ${probes.filter((p: any) => p.gapBps < 5 && / 104 /.test(` ${p.loaded} `)).length} of ${probes.filter((p: any) => p.gapBps < 5).length} PARTIAL-step cranks simulate 104 oracleClamp (the adapter's own funding on a market without a cap); full-step cranks pass (no budget left, funding 0); the empty twin: ${probes.filter((p: any) => p.empty === "OK").length} OK`);
  process.exit(0);
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.message ?? e)).slice(0, 900)); process.exit(1); });
