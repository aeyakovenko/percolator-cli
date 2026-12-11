/** DEVNET ONLY. Does the deployed oracle_amm_matcher serve an existing 1,856 B ctx — before and after an in-place
 *  upgrade of the matcher alone (9db4c10 -> e9d9b6f)? Real fills with tiny sizes on a migrated round-10 devnet
 *  deployment, keepers and the production liquidator running next to it:
 *    1 an OPENING fill (mode 0: the AMM's inventory grows)        2 its reduce-only close (mode 1)
 *    3 a NETTED fill (mode 4) opened and closed                   4 a fill that REDUCES the AMM's inventory in mode 0
 *      (simulated: 600 under 9db4c10, 103 invalidParams under e9d9b6f)
 *    5 a liquidator-shaped unload: a small leg on the liquidator's takeover portfolio (opened with the liquidator key);
 *      the running production liquidator is given 60 s to unload it to the AMM by itself, else it is closed here (mode 1)
 *    6 an opening fill of maxFillQty beyond the room (refused 602 / 609), a fill against the round-9 1,792 B ctx (refused)
 *  Env: R9_MANIFEST (the round-10 devnet manifest), R9_KEY_DIR, SOLANA_RPC_URL. Usage: _r10-matcher-probe-devnet.ts <label> */
import { PublicKey, type Keypair, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { assertCluster, deriveDexVault, maskSecrets, parseMarket, parsePortfolio, parseOracleAmmCtx, oracleAmmTradeFresh, tradeWithMatcher, withLegRefresh, depositCollateral, withdrawCollateral,
  LEAN_CODE, AMM_ENTRY_IM_DIV, SIDE, TRADE_MODE, type VaultAccounts } from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, conservation, simulate, sleep, errName, pythCranker, programCodeHash } from "./_lean-lib.js";

const label = process.argv[2] ?? "";
const mani = readManifest(process.env.R9_MANIFEST!), KEY_DIR = process.env.R9_KEY_DIR!;
if (!String(mani.cluster).startsWith("devnet") || Number(mani.round) !== 10) throw new Error("a round-10 devnet manifest only");
const conn = makeConn(process.env.SOLANA_RPC_URL!), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey, liq = loadKp(`${KEY_DIR}/liquidator.json`);
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), AMM = new PublicKey(mani.oracleAmmMatcher), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] }, fTok = getAssociatedTokenAddressSync(MINT, O);
const CTX = new PublicKey(mani.ammVault.ctx), LP = new PublicKey(mani.ammVault.vault.portfolio), TAKER = new PublicKey(mani.prizes.retired.userCrossRound9), TAKEOVER = new PublicKey(Object.values<string>(mani.liquidator.portfolios)[0]);
const BTC = new PublicKey(mani.markets.BTC.market);
const say = (l: string) => console.log(maskSecrets(l));
let fails = 0;
const ok = (c: boolean, m: string) => { if (!c) fails++; say(`  ${c ? "OK  " : "FAIL"} ${m}`); };
const pfl = async (k: PublicKey) => parsePortfolio((await acct(conn, k))!);
const leg = async (k: PublicKey, side: number) => (await pfl(k)).legs.find((l) => l.market.equals(BTC) && l.side === side && l.rawBasis > 0n)?.rawBasis ?? 0n;
const crank = async () => { const e = mani.pythOracle.markets.BTC; await pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(mani.markets.BTC.adapterCfg), percolator: P, market: BTC, feedId: e.feedId, symbol: "BTC", shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "r10p", log: () => undefined }).crank().catch((x) => say(`      (crank: ${errName(x)})`)); };
const fillIxs = async (taker: PublicKey, owner: PublicKey, mode: number, takerIsLong: boolean, qty: bigint) => { const m = parseMarket((await acct(conn, BTC))!);
  return oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: taker, taker: owner, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: BTC, mode, takerIsLong, maxQty: qty, limitPrice: mode === TRADE_MODE.CLOSE ? (takerIsLong ? 1n : m.markPrice * 2n) : takerIsLong ? (m.markPrice * 10_050n) / 10_000n : (m.markPrice * 9_950n) / 10_000n } }); };
/** send with up to 4 tries (a keeper's crank in between can make a leg stale: 606 / 122 / 126) */
async function fill(what: string, payer: Keypair, mk: () => Promise<TransactionInstruction[]>): Promise<string> {
  for (let i = 0; ; i++) { try { await assertCluster(conn, "devnet"); return await sendTx(conn, payer, await mk(), [], 900_000); } catch (e) { if (i >= 3) throw new Error(`${what}: ${errName(e)}`); await crank(); await sleep(1200); } }
}

(async () => {
  await assertCluster(conn, "devnet");
  const h = await programCodeHash(conn, AMM, LEAN_CODE.oracle_amm_matcher.len), pin = h?.sha256 === LEAN_CODE.oracle_amm_matcher.sha256 && h.restZero, ctxB = (await acct(conn, CTX))!, ctx = parseOracleAmmCtx(ctxB);
  say(`[${label}] slot ${await conn.getSlot("confirmed")}; oracle_amm_matcher ${AMM.toBase58()}: ${pin ? `== the abi.ts pin (${LEAN_CODE.oracle_amm_matcher.since}, ${LEAN_CODE.oracle_amm_matcher.len} B)` : `NOT the pin (an earlier build; first ${LEAN_CODE.oracle_amm_matcher.len} B sha256 ${h?.sha256.slice(0, 16)}…)`}; ctx ${CTX.toBase58()} ${ctxB.length} B, created ${mani.ammVault.createdAt}`);
  const m0 = parseMarket((await acct(conn, BTC))!), q = (10_000_000n * 1_000_000n) / m0.markPrice;   // ~$10 of BTC
  if ((await pfl(TAKER)).capital < 5_000_000n) await sendTx(conn, funder, [depositCollateral(P, VA, { portfolio: TAKER, depositor: O, sourceToken: fTok, amount: 8_000_000n })]);
  await crank();
  const inv0 = await leg(LP, SIDE.SHORT);
  // 1 + 2
  const s1 = await fill("open", funder, () => fillIxs(TAKER, O, TRADE_MODE.OPEN, true, q)), held = await leg(TAKER, SIDE.LONG), inv1 = await leg(LP, SIDE.SHORT);
  ok(held > 0n && inv1 === inv0 + held, `1 OPENING fill (mode 0): the probe taker bought ${held} BTC units (${s1}); the AMM's short inventory ${inv0} -> ${inv1}`);
  const s2 = await fill("close", funder, async () => fillIxs(TAKER, O, TRADE_MODE.CLOSE, true, await leg(TAKER, SIDE.LONG))), inv2 = await leg(LP, SIDE.SHORT);
  ok((await leg(TAKER, SIDE.LONG)) === 0n && inv2 === inv0, `2 REDUCE-ONLY close (mode 1) of those ${held} units (${s2}); the AMM's inventory is back at ${inv2}`);
  // 3
  const s3 = await fill("netted open", funder, () => fillIxs(TAKER, O, TRADE_MODE.NETTED, true, q)), h3 = await leg(TAKER, SIDE.LONG);
  const s3b = await fill("netted close", funder, async () => fillIxs(TAKER, O, TRADE_MODE.NETTED, false, await leg(TAKER, SIDE.LONG)));
  ok(h3 > 0n && (await leg(TAKER, SIDE.LONG)) === 0n && (await leg(LP, SIDE.SHORT)) === inv0, `3 NETTED fills (mode 4): bought ${h3} (${s3}) and sold them again (${s3b}); taker flat, AMM inventory ${inv0}`);
  // 4 the AMM is SHORT BTC: a taker SELL reduces its inventory. In mode 0 (open) that is the wrong mode for a reducing fill
  { await crank(); const r = await simulate(conn, O, await fillIxs(TAKER, O, TRADE_MODE.OPEN, false, q)), want = pin ? 103 : 600;
    ok(r.code === want, `4 a fill that REDUCES the AMM's inventory in mode 0 (a taker sell of ${q} against its short ${inv0}) simulates ${r.name} (expected ${want}: ${pin ? "e9d9b6f answers 103 invalidParams" : "builds before e9d9b6f answer 600 paused"}); modes 1 and 4 above went through`); }
  // 5 a leg on the liquidator's takeover portfolio, unloaded the way the liquidator does (reduce-only into the AMM)
  { const t0 = await pfl(TAKEOVER);
    if (t0.legs.some((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n)) ok(false, `5 the takeover portfolio ${TAKEOVER.toBase58()} already holds a leg: not a state this probe expects`);
    else { const s5 = await fill("takeover open", liq, () => fillIxs(TAKEOVER, liq.publicKey, TRADE_MODE.NETTED, true, q)), h5 = await leg(TAKEOVER, SIDE.LONG); let by = "the running production liquidator (its own unload, within 60 s)";
      for (let i = 0; i < 30 && (await leg(TAKEOVER, SIDE.LONG)) > 0n; i++) await sleep(2000);
      let s5b = "-"; if ((await leg(TAKEOVER, SIDE.LONG)) > 0n) { by = "this probe with the liquidator key (the liquidator did not act within 60 s)"; s5b = await fill("unload", liq, async () => fillIxs(TAKEOVER, liq.publicKey, TRADE_MODE.CLOSE, true, await leg(TAKEOVER, SIDE.LONG))); }
      ok(h5 > 0n && (await leg(TAKEOVER, SIDE.LONG)) === 0n && (await leg(LP, SIDE.SHORT)) === inv0, `5 liquidator-shaped UNLOAD: the takeover portfolio held long ${h5} BTC (opened ${s5}); unloaded reduce-only into the AMM by ${by}${s5b !== "-" ? ` (${s5b})` : ""}; takeover flat, AMM inventory ${inv0}`); } }
  // 6 refusals
  { await crank(); const lpP = await pfl(LP), slot = ctx.slots.find((x) => x.marketId === m0.marketId)!, inv = await leg(LP, SIDE.SHORT), capIm = (lpP.capital + lpP.totalLockedMm) / AMM_ENTRY_IM_DIV;
    const invRoom = slot.maxInvQty > inv ? slot.maxInvQty - inv : 0n, capRoom = capIm > lpP.totalIm ? ((((capIm - lpP.totalIm) * 10_000n) / m0.imBps) * 1_000_000n) / m0.markPrice : 0n;
    const r = await simulate(conn, O, await fillIxs(TAKER, O, TRADE_MODE.OPEN, true, slot.maxFillQty));
    ok(slot.maxFillQty > (invRoom < capRoom ? invRoom : capRoom) ? !r.ok && (r.code === 602 || r.code === 609) : true, `6a an opening buy of maxFillQty ${slot.maxFillQty} (room: ${invRoom} under the slot's inventory cap, ${capRoom} under the entry cap) simulates ${r.name}`);
    if (mani.previous?.ammCtx && mani.retiredMarkets?.BTC) { const octx = new PublicKey(mani.previous.ammCtx), om = new PublicKey(mani.retiredMarkets.BTC.market), ob = (await acct(conn, octx))!, mo = parseMarket((await acct(conn, om))!);
      const feed = new PublicKey(ob.subarray(384 + 40, 384 + 72)), base = tradeWithMatcher(P, { dex: DEX, takerPortfolio: TAKER, taker: O, lpPortfolio: new PublicKey(mani.previous.ammLp), matcherProgram: AMM, matcherCtx: octx, extraAccounts: [feed], legs: [{ market: om, mode: TRADE_MODE.NETTED, takerIsLong: true, maxQty: 100n, limitPrice: mo.markPrice * 2n }] });
      const r2 = await simulate(conn, O, (await withLegRefresh(conn, [base], { percolator: P })).instructions);
      ok(!r2.ok, `6b a fill against the round-9 ctx ${octx.toBase58()} (${ob.length} B) simulates ${r2.name.slice(0, 80)}`); } }
  const t = await pfl(TAKER); if (t.capital > 0n && !t.legs.some((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n)) await sendTx(conn, funder, [withdrawCollateral(P, VA, { portfolio: TAKER, owner: O, destToken: fTok, amount: t.capital })]);
  say(`conservation: ${(await conservation(conn, P, DEX)).line}`);
  say(`[${label}] ${fails ? `${fails} FAILED` : "all probes passed"}`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1500)); process.exit(1); });
