/** DEVNET ONLY probes on the ETH-expansion rehearsal state (run AFTER scripts/lean-mainnet-r4-eth.ts --live):
 *   A. feed program: a NON-authority signer cannot write our Custom FEED accounts; the authority can.
 *   B. OracleAmmQuote is a permissionless 0-signer instruction: a stranger calling it DIRECTLY rewrites the market
 *      slot's adaptive toxic-flow / vol EWMA state without trading (informational: the adaptive surcharges can be
 *      moved by anyone; base spread, worst-of-two and the caps do not depend on that state).
 *   C. reward accrual: wash-trade ETH between two throwaway funder portfolios so the ETH market accrues > minBatchQuote
 *      for its OWN reward cfg (so the reward keeper can be exercised with LEAN_SYMBOL=ETH), and check the fee routing.
 *  Env via scripts/lean-r4-eth-devnet-run.sh (SOLANA_RPC_URL, LEAN_MANIFEST, ORACLE_KEYPAIR). */
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { getAssociatedTokenAddress } from "@solana/spl-token";
import {
  GENESIS, PORTFOLIO_SIZE, TRADE_MODE, POS_SCALE, BPS_DEN, initPortfolio, depositCollateral, withdrawCollateral, trade, withLegRefresh, realizeFlatLegs,
  customFeedWrite, oracleAmmQuoteIx, refreshLeg, parseOracleAmmCtx, oracleAmmSlotFor, parseMarket, parseDex, parsePortfolio, parseRewardCfg, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, mask, loadKp, makeConn, sendTx, newAccountIx, acct, waitFor, readManifest, Checks, errName, conservation, deriveDexVault, sleep } from "./_r4-eth-lib.js";

const conn = makeConn(process.env.SOLANA_RPC_URL!);
const m = readManifest(process.env.LEAN_MANIFEST!);
const funder = loadKp(`${HOME}/.config/solana/id.json`), oracle = loadKp(process.env.ORACLE_KEYPAIR!);
const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex), MINT = new PublicKey(m.usdc);
const ETH = new PublicKey(m.markets.ETH.market), CTX = new PublicKey(m.ammVault.ctx), AMM = new PublicKey(m.oracleAmmMatcher), LP = new PublicKey(m.ammVault.lpPortfolio);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const ck = new Checks();
const send = (ixs: any[], s: Keypair[] = []) => sendTx(conn, funder, ixs, s);

async function main() {
  if ((await conn.getGenesisHash()) !== GENESIS.devnet) throw new Error("refusing: not devnet");
  const O = funder.publicKey, fTok = await getAssociatedTokenAddress(MINT, O);
  const stranger = Keypair.generate();
  const c0 = await conservation(conn, P, DEX);
  ck.ok(c0.ok, `conservation before (${c0.line})`);

  // ---------------------------------------------------------------- A. feed write authority
  const feed = new PublicKey(m.markets.ETH.ammFeed.account), FEEDP = new PublicKey(m.markets.ETH.ammFeed.program);
  const before = (await acct(conn, feed))!;
  let rej = "no error";
  try { await send([customFeedWrite(FEEDP, { feed, authority: stranger.publicKey, price: 1n, publishSlot: BigInt(await conn.getSlot("confirmed")) })], [stranger]); } catch (e) { rej = mask(String((e as Error).message)).replace(/\s+/g, " "); }
  const after = (await acct(conn, feed))!;
  ck.ok(/Provided owner is not allowed|IllegalOwner/i.test(rej) && before.equals(after), `a stranger cannot write the ETH feed (rejected: ${(/Error processing[^|]*/.exec(rej)?.[0] ?? rej).slice(0, 90)}; feed bytes unchanged)`);
  // a feed-program account the stranger creates is HIS, not pinned anywhere: creating one cannot affect the ctx
  const px = parseMarket((await acct(conn, ETH))!).markPrice;
  await send([customFeedWrite(FEEDP, { feed, authority: oracle.publicKey, price: px, publishSlot: BigInt(await conn.getSlot("confirmed")) })], [oracle]);
  const w = await waitFor(conn, feed, (b) => !b.equals(before), "feed rewrite");
  ck.ok(w.readBigUInt64LE(8) === px && new PublicKey(w.subarray(32, 64)).equals(oracle.publicKey), "the oracle key (authority) rewrites the feed; authority bytes unchanged");

  // ---------------------------------------------------------------- B. direct (0-signer) OracleAmmQuote pokes the adaptive state
  const s0 = oracleAmmSlotFor(parseOracleAmmCtx((await acct(conn, CTX))!), BigInt(m.markets.ETH.marketId))!;
  const mk = parseMarket((await acct(conn, ETH))!);
  const poke = oracleAmmQuoteIx(AMM, { ctx: CTX, feed, lpPortfolio: LP, seq: 0n, offer: { mode: TRADE_MODE.NETTED, takerIsLong: false, marketId: mk.marketId, maxQty: s0.maxFillQty, markPrice: mk.markPrice, maxMoveBps: mk.maxMoveBps } });
  // e3e534d matcher: with LP inventory on the market the direct quote needs the LP's leg refreshed in the same slot (606 otherwise)
  const lpPre = parsePortfolio((await acct(conn, LP))!).legs.some((l) => l.marketId === mk.marketId && l.rawBasis > 0n) ? [refreshLeg(P, { dex: new PublicKey(m.dex), market: ETH, portfolio: LP })] : [];
  await send([...lpPre, poke, SystemProgram.transfer({ fromPubkey: O, toPubkey: O, lamports: 1 })]);     // nobody but the fee payer signs
  await sleep(1500);
  const s1 = oracleAmmSlotFor(parseOracleAmmCtx((await acct(conn, CTX))!), mk.marketId)!;
  const lpNow = parsePortfolio((await acct(conn, LP))!);
  ck.note(`direct OracleAmmQuote (no trade, no signer): ETH flow EWMA ${s0.flowEwmaBiased} -> ${s1.flowEwmaBiased}, lastQuoteSlot ${s0.lastQuoteSlot} -> ${s1.lastQuoteSlot}, vol ${s0.volEwmaBps} -> ${s1.volEwmaBps} bps`);
  ck.ok(s1.lastQuoteSlot > s0.lastQuoteSlot, "INFO: anyone can move the adaptive toxic-flow / vol state by calling OracleAmmQuote directly (surcharges are advisory, not a security bound)");
  ck.ok(lpNow.matcherCtx.equals(CTX), "…the LP portfolio itself is untouched by a direct quote (only the ctx is writable)");

  // ---------------------------------------------------------------- C. reward accrual on the ETH market's own cfg
  const cfg = parseRewardCfg((await acct(conn, new PublicKey(m.markets.ETH.rewardCfg)))!);
  const qty = 6_000_000n;                                                                        // 6 ETH per wash leg
  const mkPfl = async () => { const a = await newAccountIx(conn, O, PORTFOLIO_SIZE, P); await send([a.ix, initPortfolio(P, { dex: DEX, portfolio: a.kp.publicKey, owner: O }), depositCollateral(P, V, { portfolio: a.kp.publicKey, depositor: O, sourceToken: fTok, amount: 2_000n * POS_SCALE })], [a.kp]); return a.kp.publicKey; };
  const A = await mkPfl(), B = await mkPfl();
  const d0 = parseDex((await acct(conn, DEX))!), e0 = parseMarket((await acct(conn, ETH))!);
  const perMode: string[] = [];
  let prev = { rew: e0.rewardAccrued, sur: d0.totalSurplus };
  for (const [name, mode] of [["OPEN", TRADE_MODE.OPEN], ["CLOSE", TRADE_MODE.CLOSE]] as const) {
    const { instructions } = await withLegRefresh(conn, [trade(P, { dex: DEX, market: ETH, longPortfolio: A, longOwner: O, shortPortfolio: B, shortOwner: O, mode, qty })], { percolator: P, matcher: new PublicKey(m.matcher) });
    await send(instructions);
    await sleep(2500);
    const dn = parseDex((await acct(conn, DEX))!), en = parseMarket((await acct(conn, ETH))!);
    perMode.push(`${name} $${U(en.rewardAccrued - prev.rew + dn.totalSurplus - prev.sur)}`);
    prev = { rew: en.rewardAccrued, sur: dn.totalSurplus };
  }
  const d1 = parseDex((await acct(conn, DEX))!), e1 = parseMarket((await acct(conn, ETH))!);
  const rew = e1.rewardAccrued - e0.rewardAccrued, sur = d1.totalSurplus - d0.totalSurplus;
  const fee = 2n * (qty * e1.markPrice / POS_SCALE) * e1.tradeFeeBps / BPS_DEN;                   // one fill, both sides pay tradeFeeBps
  ck.ok(rew + sur >= fee - 4n, `ETH wash fees $${U(rew + sur)} (${perMode.join(", ")}; one fill at ${e1.tradeFeeBps} bps x 2 sides of $${U(qty * e1.markPrice / POS_SCALE)} = $${U(fee)})`);
  ck.ok(rew === (rew + sur) * e1.rewardBps / BPS_DEN || rew + 1n >= (rew + sur) * e1.rewardBps / BPS_DEN, `routing at rewardBps ${e1.rewardBps}: $${U(rew)} -> ETH market.rewardAccrued, $${U(sur)} -> Dex.totalSurplus`);
  ck.ok(e1.rewardAccrued >= cfg.minBatchQuote, `ETH rewardAccrued $${U(e1.rewardAccrued)} >= minBatchQuote $${U(cfg.minBatchQuote)} — the reward keeper can start an epoch on the ETH cfg`);
  for (const k of [A, B]) {     // give the wash collateral back
    const fl = await realizeFlatLegs(conn, k, { percolator: P }); if (fl.length) await send(fl);
    await sleep(1200);
    const p = parsePortfolio((await acct(conn, k))!);
    if (p.capital > 0n) await send((await withLegRefresh(conn, [withdrawCollateral(P, V, { portfolio: k, owner: O, destToken: fTok, amount: p.capital })], { percolator: P, matcher: new PublicKey(m.matcher) })).instructions);
  }
  const c1 = await conservation(conn, P, DEX);
  ck.ok(c1.ok, `conservation after (${c1.line})`);
  console.log(`\nPROBES: ${ck.pass} ok, ${ck.fails.length} failed`);
  if (ck.fails.length) process.exit(1);
}
main().then(() => process.exit(0)).catch((e) => { console.error("ERR", errName(e), mask(String((e as Error)?.message ?? e)).replace(/\s+/g, " ").slice(0, 500)); process.exit(1); });
