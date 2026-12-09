/** DEVNET ONLY. Proof bed for the ROUND-7 layout under a price WE drive: two markets at the round-7 parameters (IM 500 /
 *  MM 250 / liqFee 50 / maxMove 5, minMm $1, maxFrontBps 5000, insurance and buffer of one target each) fed by the oracle
 *  adapter from CUSTOM feed accounts (lean-devnet/mock-feed, written by the funder key: the mark follows the feed under
 *  the program's own clamp, exactly as it follows Pyth on mainnet), ONE OracleAmm ctx sized for the cross position with
 *  ONE LP, ONE cross portfolio (long market A + short market B, opened against the AMM at 95 % of the IM limit) and the
 *  liquidator's shared takeover portfolio. A Pyth-fed mirror cannot show a liquidation: nobody moves Pyth.
 *
 *    setup    everything above (resumable); writes <OUT>/bed-<TAG>.json and the liquidator's manifest
 *             <OUT>/manifest-bed-<TAG>.json (markets BTC / ETH, ammVault, prizes.layout cross-amm, liquidator)
 *    drive    PHASES, comma separated:   A:<pct>;B:<pct>@<ms>   walk both marks to <pct> % from their entry prices (one
 *                                                              [2 feed writes + 2 cranks] transaction every <ms>)
 *                                        hold:<sec>            keep both feeds fresh at the marks
 *             Every iteration reads markets / dex / vault / cross / LP / takeover in ONE call, checks conservation and
 *             logs every change of a leg, of the buffers, of the status, and when a cross leg is below maintenance ALONE
 *             (shared capital + its own lock, no sibling gain) and when it is LIQUIDATABLE (after the sibling's refresh).
 *    probe    simulations on the present state (nothing is sent): Liquidate of each cross leg in the long form (sibling
 *             leg refreshed first, its market trailing) and in the short form (no sibling refresh).
 *    victim   a small portfolio of the funder's (VICTIM_USD, default 2) that buys BTC from the AMM at ~18x: it goes
 *             bankrupt on a BTC fall while the cross is still solvent
 *    unbuffer <SYM>   op 25 WithdrawBuffer of that market's whole buffer (bufferAuth = the funder): the next bankruptcy
 *             there, of any size, winds the market down in the liquidation itself
 *    report   the end state.
 *  The liquidator is the production keeper, started next to it (scripts/lean-r7-cross-liq-devnet.sh).
 *  Env: V2_MANIFEST (a devnet deployment made by lean-v2-deploy.ts: program ids, Dex, mint, AMM parameters), V2_DEVNET_KEY_DIR,
 *  OUT, TAG, TARGET_USD (693.31), CROSS_USD (TARGET / 2), IM_BPS (500), MM_BPS (250), LIQ_USD (45), LEAD_BPS (5), CONF_BPS (4). */
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as fs from "fs";
import {
  LEAN_ABI, LEAN_DEVNET, CUSTOM_FEED_ACCOUNT_SIZE, FEED_TYPE, PORTFOLIO_SIZE, POS_SCALE, SIDE, TRADE_MODE, assertDevnet, maskSecrets, manifestAbi,
  createMarketV2, marketParamsV2Problem, adapterInit, adapterCrank, customFeedWrite, initPortfolio, depositCollateral, depositInsuranceV2, depositBuffer, oracleAmmInit, setPortfolioMatcher, oracleAmmTradeFresh,
  refreshLeg, liquidate, appendLegMarkets, withdrawBuffer, deriveDexVault, deriveOracleAuth, parseDex, parseMarket, parsePortfolio, marketState, portfolioState, evaluatePortfolio, planCross, adverseMoves, fmtX, fmtPct, fmtMove,
  type MarketParamsV2, type VaultAccounts, type MktState,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, parseUsd, sleep, errName } from "./_r4-eth-lib.js";
import { simulate } from "./_r5-lib.js";

const MANI_PATH = process.env.V2_MANIFEST!, KEY_DIR = process.env.V2_DEVNET_KEY_DIR!, OUT = process.env.OUT!, TAG = process.env.TAG ?? "A";
const mani = readManifest(MANI_PATH);
if (manifestAbi(mani) !== "v2" || !String(mani.cluster).startsWith("devnet")) throw new Error(`${MANI_PATH} is not a devnet v2 manifest`);
const TARGET = parseUsd(process.env.TARGET_USD ?? "693.31"), CROSS_USD = process.env.CROSS_USD ? parseUsd(process.env.CROSS_USD) : TARGET / 2n, LP_USD = 6n * TARGET - CROSS_USD;
const IM = BigInt(process.env.IM_BPS ?? "500"), MM = BigInt(process.env.MM_BPS ?? "250"), LIQ_USD = parseUsd(process.env.LIQ_USD ?? "45");
const LEAD = BigInt(process.env.LEAD_BPS ?? "5"), CONF = BigInt(process.env.CONF_BPS ?? "4");
const ST_PATH = `${OUT}/bed-${TAG}.json`, LM_PATH = `${OUT}/manifest-bed-${TAG}.json`;
fs.mkdirSync(OUT, { recursive: true });
const st: any = fs.existsSync(ST_PATH) ? JSON.parse(fs.readFileSync(ST_PATH, "utf8")) : { tag: TAG, legs: { BTC: {}, ETH: {} } };
const save = () => fs.writeFileSync(ST_PATH, JSON.stringify(st, null, 1) + "\n");
const conn = makeConn(process.env.SOLANA_RPC_URL ?? `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`);
const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey, liqKey = loadKp(`${KEY_DIR}/liquidator.json`);
const V2 = LEAN_ABI.v2, MOCK = LEAN_DEVNET.mockFeed;
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), AMM = new PublicKey(mani.oracleAmmMatcher), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const VAULT = deriveDexVault(P, DEX)[0], V: VaultAccounts = { dex: DEX, mint: MINT, vault: VAULT };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const SYMS = ["BTC", "ETH"] as const;
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${maskSecrets(l)}`);
const rentOf = (n: number) => conn.getMinimumBalanceForRentExemption(n);
const send = async (label: string, ixs: TransactionInstruction[], signers: Keypair[] = []) => { await assertDevnet(conn); const s = await sendTx(conn, funder, ixs, signers, 900_000); (st.signatures ??= {})[label] = s; save(); await sleep(800); return s; };
const pctOf = (mark: bigint, p0: bigint) => Number(((mark - p0) * 1_000_000n) / p0) / 10_000;
const K = (s: string, f: string) => new PublicKey(st.legs[s][f]);
async function newPortfolio(label: string, owner: Keypair, amount: bigint): Promise<string> {
  if (st[label]) return st[label];
  const kp = Keypair.generate();
  await send(`pfl.${label}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rentOf(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
    initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: owner.publicKey }), depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount })], [kp, owner]);
  st[label] = kp.publicKey.toBase58(); save();
  return st[label];
}
const crankIxs = async (prices: Record<string, bigint>) => { const slot = BigInt(await conn.getSlot("confirmed")); return SYMS.flatMap((s) => [customFeedWrite(MOCK, { feed: K(s, "feed"), authority: O, price: prices[s], conf: (prices[s] * CONF) / 10_000n, publishSlot: slot }), adapterCrank(ADP, { cfg: K(s, "adapterCfg"), market: K(s, "market"), feed: K(s, "feed"), percolator: P })]); };
const marks = async () => Object.fromEntries(await Promise.all(SYMS.map(async (s) => [s, parseMarket((await acct(conn, K(s, "market")))!).markPrice] as const))) as Record<string, bigint>;

async function setup() {
  await assertDevnet(conn);
  for (const s of SYMS) {
    const L = st.legs[s];
    if (!L.p0) { L.p0 = parseMarket((await acct(conn, new PublicKey(mani.markets[s].market)))!).markPrice.toString(); save(); }
    const P0 = BigInt(L.p0);
    if (!L.feed) {
      const kp = Keypair.generate();
      await send(`${s}.feed.create`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rentOf(CUSTOM_FEED_ACCOUNT_SIZE), space: CUSTOM_FEED_ACCOUNT_SIZE, programId: MOCK }),
        customFeedWrite(MOCK, { feed: kp.publicKey, authority: O, price: P0, conf: (P0 * CONF) / 10_000n, publishSlot: BigInt(await conn.getSlot("confirmed")) })], [kp]);
      L.feed = kp.publicKey.toBase58(); save();
    }
    if (!L.market) {
      const params: MarketParamsV2 = { initPrice: P0, imBps: IM, mmBps: MM, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 5n, maxOi: 1_000_000n * POS_SCALE, maxStaleness: 9000n, minMm: 1_000_000n,
        rewardRecipient: O, fundingCfg: BigInt(mani.fundingCfg?.packed ?? 0), maxFrontBps: 5000n, insuranceAuth: O, bufferAuth: O };
      const prob = marketParamsV2Problem(params); if (prob) throw new Error(prob);
      const mKp = Keypair.generate(), aKp = Keypair.generate(), [oracleAuth] = deriveOracleAuth(ADP, aKp.publicKey);
      await send(`${s}.market.create`, [
        SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mKp.publicKey, lamports: await rentOf(V2.sizes.market), space: V2.sizes.market, programId: P }),
        createMarketV2(P, { dex: DEX, market: mKp.publicKey, mint: MINT, oracleAuth, params }),
        SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: aKp.publicKey, lamports: await rentOf(V2.sizes.adapterCfg), space: V2.sizes.adapterCfg, programId: ADP }),
        adapterInit(ADP, { cfg: aKp.publicKey, admin: O, percolator: P, market: mKp.publicKey, feed: new PublicKey(L.feed), feedType: FEED_TYPE.CUSTOM, maxFeedAge: 150n, maxConfBps: 50n, fundingBpsPerStep: 0n, cfgSigns: true })], [mKp, aKp]);
      L.market = mKp.publicKey.toBase58(); L.adapterCfg = aKp.publicKey.toBase58(); save();
    }
    if (!L.funded) {
      await send(`${s}.insurance+buffer`, [depositInsuranceV2(P, V, { market: K(s, "market"), depositor: O, sourceToken: fTok, amount: TARGET }), depositBuffer(P, V, { market: K(s, "market"), depositor: O, sourceToken: fTok, amount: TARGET })]);
      L.funded = true; save();
    }
  }
  const lp = await newPortfolio("ammLp", funder, LP_USD);
  const p0 = Object.fromEntries(SYMS.map((s) => [s, BigInt(st.legs[s].p0)])) as Record<string, bigint>;
  const HUGE = 1n << 60n;
  const size = planCross({ equity: CROSS_USD, leverageBps: (10_000n * 10_000n * 95n) / (IM * 100n), imBps: IM, lp: { equity: LP_USD, maxUtilBps: 19_000n, allowedCount: 2n },
    legs: SYMS.map((s, i) => ({ symbol: s, takerIsLong: i === 0, mark: p0[s], maxInvQty: HUGE, maxFillQty: HUGE, lpInvSameSide: 0n, held: 0n })) });
  const cap = (s: string) => { const q = size.legs.find((l) => l.symbol === s)!.qty; return { maxInv: (q * 110n) / 100n, maxFill: (q * 110n) / 100n / 7n }; };
  if (!st.ctx) {
    const a = mani.ammVault, ctxKp = Keypair.generate();
    const params = { baseSpreadBps: BigInt(a.baseSpreadBps), reduceSpreadBps: BigInt(a.reduceSpreadBps), maxSkewBps: BigInt(a.maxSkewBps), impactBps: BigInt(a.impactBps), confMultBps: BigInt(a.confMultBps), maxUtilBps: 20_000n,
      crossBetaBps: Number(a.crossBetaBps), toxicFlowMaxBps: Number(a.toxicFlowMaxBps), basisSurchargeBps: Number(a.basisSurchargeBps), quadImpactBps: Number(a.quadImpactBps), volMultBps: Number(a.volMultBps), ewmaDecaySlots: Number(a.ewmaDecaySlots) };
    const ids = Object.fromEntries(await Promise.all(SYMS.map(async (s) => [s, parseMarket((await acct(conn, K(s, "market")))!).marketId] as const)));
    await send("amm.ctx", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: ctxKp.publicKey, lamports: await rentOf(V2.sizes.oracleAmmCtx), space: V2.sizes.oracleAmmCtx, programId: AMM }),
      oracleAmmInit(AMM, { ctx: ctxKp.publicKey, owner: O, percolator: P, lpPortfolio: new PublicKey(lp), ...params, paused: false,
        markets: SYMS.map((s) => ({ marketId: ids[s], feed: K(s, "feed"), feedType: FEED_TYPE.CUSTOM, corrGroup: 1, market: K(s, "market"), adapterCfg: K(s, "adapterCfg"), maxInvQty: cap(s).maxInv, maxFillQty: cap(s).maxFill, maxFeedAge: 300n, maxConfBps: 50n })) }),
      setPortfolioMatcher(P, { portfolio: new PublicKey(lp), owner: O, matcherCtx: ctxKp.publicKey })], [ctxKp]);
    st.ctx = ctxKp.publicKey.toBase58(); st.caps = Object.fromEntries(SYMS.map((s) => [s, { maxInvQty: cap(s).maxInv.toString(), maxFillQty: cap(s).maxFill.toString() }])); save();
  }
  const cross = await newPortfolio("userCross", funder, CROSS_USD);
  if (!st.opened) {
    for (let round = 0, stuck = 0; round < 60 && stuck < 12; round++) {
      let open = 0;
      for (const l of size.legs) {
        const held = parsePortfolio((await acct(conn, new PublicKey(cross)))!).legs.find((x) => x.market.equals(K(l.symbol, "market")) && x.rawBasis > 0n)?.rawBasis ?? 0n;
        if (held >= l.qty) continue;
        open++;
        const q = l.qty - held < cap(l.symbol).maxFill ? l.qty - held : cap(l.symbol).maxFill;
        try {
          await send(`crank.${round}.${l.symbol}`, await crankIxs(p0));
          const limitPrice = l.takerIsLong ? p0[l.symbol] + (p0[l.symbol] * 40n) / 10_000n : p0[l.symbol] - (p0[l.symbol] * 40n) / 10_000n;
          await send(`${l.symbol}.open-cross.${held}`, await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: new PublicKey(cross), taker: O, lpPortfolio: new PublicKey(lp), matcherProgram: AMM, matcherCtx: new PublicKey(st.ctx), leg: { market: K(l.symbol, "market"), mode: TRADE_MODE.NETTED, takerIsLong: l.takerIsLong, maxQty: q, limitPrice } }));
          stuck = 0;
        } catch (e) { stuck++; say(`  retry ${l.symbol} fill (${errName(e)})`); await sleep(1500); }
      }
      if (!open) break;
    }
    const c = parsePortfolio((await acct(conn, new PublicKey(cross)))!);
    if (c.legs.filter((x) => x.rawBasis > 0n).length !== 2) throw new Error("the cross legs are not open: run setup again");
    st.opened = Object.fromEntries(size.legs.map((l) => [l.symbol, { side: l.takerIsLong ? "long" : "short", qty: (c.legs.find((x) => x.market.equals(K(l.symbol, "market")))?.rawBasis ?? 0n).toString(), notional: l.notional.toString() }])); save();
  }
  const shared = await newPortfolio("takeover", liqKey, LIQ_USD);
  const c = parsePortfolio((await acct(conn, new PublicKey(cross)))!), eq = c.capital + c.totalLockedMm, N = size.notional;
  const liq = adverseMoves({ equity: eq, longNotional: size.legs[0].notional, shortNotional: size.legs[1].notional }, MM), bk = adverseMoves({ equity: eq, longNotional: size.legs[0].notional, shortNotional: size.legs[1].notional }, 0n);
  st.sizing = { crossCollateral: U(CROSS_USD), crossEquityAfterOpening: U(eq), notional: U(N), leverage: fmtX((N * 10_000n) / eq), lpCapital: U(LP_USD), liquidatableBothBps: String(liq.bothBps), bankruptBothBps: String(bk.bothBps), takeover: U(LIQ_USD) }; save();
  writeManifest(LM_PATH, { abi: "v2", commit: mani.commit, round: 7, cluster: mani.cluster, network: mani.network, percolator: mani.percolator, dex: mani.dex, usdc: mani.usdc, oracleAdapter: mani.oracleAdapter, oracleAmmMatcher: mani.oracleAmmMatcher,
    markets: Object.fromEntries(SYMS.map((s) => [s, { market: st.legs[s].market, adapterCfg: st.legs[s].adapterCfg, feed: st.legs[s].feed, initPrice: st.legs[s].p0, amm: { ctx: st.ctx, lpPortfolio: lp, matcherProgram: mani.oracleAmmMatcher } }])),
    prizes: { layout: "cross-amm", userCross: cross, ammLp: lp, cross: { portfolio: cross, lpPortfolio: lp, ctx: st.ctx } }, liquidator: { owner: liqKey.publicKey.toBase58(), portfolios: { shared } } });
  say(`setup ${TAG}: markets BTC ${st.legs.BTC.market} ($${U(p0.BTC)}) / ETH ${st.legs.ETH.market} ($${U(p0.ETH)}) at IM ${IM} / MM ${MM}, insurance and buffer $${U(TARGET)} each; ctx ${st.ctx} caps ${SYMS.map((s) => `${s} ${st.caps[s].maxInvQty}/${st.caps[s].maxFillQty}`).join(", ")}, LP ${lp} $${U(LP_USD)}; ` +
    `CROSS ${cross}: ${SYMS.map((s) => `${st.opened[s].side} ${st.opened[s].qty} ${s}`).join(" + ")}, equity $${U(eq)} of $${U(CROSS_USD)} deposited, notional $${U(N)} = ${fmtX((N * 10_000n) / eq)}; liquidatable after ${fmtMove("BTC", "-", liq.longOnlyBps)} | ${fmtMove("ETH", "+", liq.shortOnlyBps)} | both ${fmtPct(liq.bothBps)}; bankrupt after both ${fmtPct(bk.bothBps)}; takeover portfolio ${shared} $${U(LIQ_USD)}; liquidator manifest ${LM_PATH}`);
}

interface Snap { slot: bigint; mark: Record<string, bigint>; row: any; consOk: boolean; consLine: string }
async function read(): Promise<Snap> {
  const keys = [K("BTC", "market"), K("ETH", "market"), DEX, VAULT, new PublicKey(st.userCross), new PublicKey(st.ammLp), new PublicKey(st.takeover)];
  const r = await conn.getMultipleAccountsInfoAndContext(keys, "confirmed"), b = r.value.map((a) => Buffer.from(a!.data)), slot = BigInt(r.context.slot);
  const mk = [parseMarket(b[0]), parseMarket(b[1])], ms = [marketState(keys[0], b[0]), marketState(keys[1], b[1])], d = parseDex(b[2]), spl = b[3].readBigUInt64LE(64);
  const sum = d.totalCapital + d.totalInsurance + d.totalResidual + d.totalSurplus + d.totalRewards + (d.totalBuffer ?? 0n);
  const mkts = new Map<string, MktState>(ms.map((m) => [m.key, m]));
  const cross = portfolioState(keys[4], b[4]), lp = portfolioState(keys[5], b[5]), tk = portfolioState(keys[6], b[6]);
  const ev = evaluatePortfolio(cross, mkts, slot + 1n), lev = evaluatePortfolio(lp, mkts, slot + 1n);
  const legOf = (p: typeof cross, i: number) => p.legs.find((l) => l.market === ms[i].key && l.side !== SIDE.FLAT && l.rawBasis > 0n);
  const row: any = { t: Date.now(), slot: Number(slot), crossCap: cross.capital.toString(), crossLocked: cross.totalLockedMm.toString(), lpEq: (lp.capital + lp.totalLockedMm).toString(), tkEq: (tk.capital + tk.totalLockedMm).toString() };
  SYMS.forEach((s, i) => {
    const e = ev.find((x) => x.market === ms[i].key), le = lev.find((x) => x.market === ms[i].key);
    Object.assign(row, { [`${s}.mark`]: mk[i].markPrice.toString(), [`${s}.pct`]: pctOf(mk[i].markPrice, BigInt(st.legs[s].p0)), [`${s}.status`]: mk[i].statusName, [`${s}.buffer`]: (mk[i].buffer ?? 0n).toString(), [`${s}.cumBad`]: (mk[i].cumBadDebtPaid ?? 0n).toString(),
      [`${s}.insFronted`]: mk[i].insFronted.toString(), [`${s}.raw`]: (legOf(cross, i)?.rawBasis ?? 0n).toString(), [`${s}.pnl`]: (e?.pnl ?? 0n).toString(), [`${s}.aloneEq`]: (e?.alone?.eq ?? 0n).toString(), [`${s}.aloneMm`]: (e?.alone?.mm ?? 0n).toString(),
      [`${s}.eq`]: (e?.liq.eq ?? 0n).toString(), [`${s}.mm`]: (e?.liq.mm ?? 0n).toString(), [`${s}.liq`]: !!e?.liq.liquidatable, [`${s}.bad`]: (e?.liq.settle.badDebt ?? 0n).toString(), [`${s}.aloneUnder`]: !!e && !!e.alone && e.alone.eq < e.alone.mm,
      [`${s}.lpRaw`]: (legOf(lp, i)?.rawBasis ?? 0n).toString(), [`${s}.lpLiq`]: !!le?.liq.liquidatable, [`${s}.tkRaw`]: (legOf(tk, i)?.rawBasis ?? 0n).toString() });
  });
  return { slot, mark: { BTC: mk[0].markPrice, ETH: mk[1].markPrice }, row, consOk: d.vaultBalance === spl && spl === sum,
    consLine: `V=$${U(d.vaultBalance)} SPL=$${U(spl)} C=$${U(d.totalCapital)} I=$${U(d.totalInsurance)} R=$${U(d.totalResidual)} Rew=$${U(d.totalRewards)} B=$${U(d.totalBuffer ?? 0n)}` };
}
async function drive() {
  await assertDevnet(conn);
  const stats = (st.drive ??= { iterations: 0, conservationOk: 0, conservationBad: 0, sent: 0, events: [] as string[] });
  let prev: any = null, bh = { hash: "", atMs: 0 }, nonce = 0;
  const at = (r: any) => `BTC ${r["BTC.pct"] >= 0 ? "+" : ""}${r["BTC.pct"].toFixed(2)}% ETH ${r["ETH.pct"] >= 0 ? "+" : ""}${r["ETH.pct"].toFixed(2)}% slot ${r.slot}`;
  function note(s: Snap) {
    const r = s.row; stats.iterations++;
    if (s.consOk) stats.conservationOk++; else { stats.conservationBad++; say(`CONSERVATION DEVIATION @slot ${s.slot}: ${s.consLine}`); }
    const ev: string[] = [];
    if (prev) for (const x of SYMS) {
      if (r[`${x}.raw`] !== prev[`${x}.raw`]) ev.push(`CROSS ${x} leg ${prev[`${x}.raw`]} -> ${r[`${x}.raw`]} (capital $${U(BigInt(r.crossCap))} + locked $${U(BigInt(r.crossLocked))})`);
      if (r[`${x}.tkRaw`] !== prev[`${x}.tkRaw`]) ev.push(`TAKEOVER portfolio ${x} leg ${prev[`${x}.tkRaw`]} -> ${r[`${x}.tkRaw`]} (equity $${U(BigInt(r.tkEq))})`);
      if (r[`${x}.lpRaw`] !== prev[`${x}.lpRaw`]) ev.push(`AMM LP ${x} leg ${prev[`${x}.lpRaw`]} -> ${r[`${x}.lpRaw`]} (LP equity $${U(BigInt(r.lpEq))})`);
      if (r[`${x}.buffer`] !== prev[`${x}.buffer`]) ev.push(`${x} BUFFER $${U(BigInt(prev[`${x}.buffer`]))} -> $${U(BigInt(r[`${x}.buffer`]))} (cumBadDebtPaid ${r[`${x}.cumBad`]})`);
      if (r[`${x}.insFronted`] !== prev[`${x}.insFronted`]) ev.push(`${x} insFronted $${U(BigInt(prev[`${x}.insFronted`]))} -> $${U(BigInt(r[`${x}.insFronted`]))}`);
      if (r[`${x}.status`] !== prev[`${x}.status`]) ev.push(`${x} MARKET status ${prev[`${x}.status`]} -> ${r[`${x}.status`]}`);
      if (r[`${x}.aloneUnder`] !== prev[`${x}.aloneUnder`]) ev.push(`cross ${x} leg ALONE (shared capital + its own lock, sibling untouched) is ${r[`${x}.aloneUnder`] ? "BELOW" : "back above"} maintenance: eq $${U(BigInt(r[`${x}.aloneEq`]))} vs MM $${U(BigInt(r[`${x}.aloneMm`]))}; unsettled $${U(BigInt(r[`${x}.pnl`]))}`);
      if (r[`${x}.liq`] !== prev[`${x}.liq`]) ev.push(`cross ${x} leg is ${r[`${x}.liq`] ? "LIQUIDATABLE" : "NOT liquidatable (positionHealthy)"} after the sibling's refresh: eq $${U(BigInt(r[`${x}.eq`]))} vs MM $${U(BigInt(r[`${x}.mm`]))}${BigInt(r[`${x}.bad`]) > 0n ? `, BAD DEBT $${U(BigInt(r[`${x}.bad`]))}` : ""}`);
      if (r[`${x}.lpLiq`] !== prev[`${x}.lpLiq`]) ev.push(`AMM LP ${x} leg is ${r[`${x}.lpLiq`] ? "LIQUIDATABLE" : "healthy"}`);
    }
    for (const e of ev) { const line = `${at(r)}: ${e}`; stats.events.push(line); say(line); }
    prev = r;
    if (stats.iterations % 20 === 0) { save(); say(`${at(r)} | cross [BTC ${r["BTC.raw"]} pnl $${U(BigInt(r["BTC.pnl"]))}, ETH ${r["ETH.raw"]} pnl $${U(BigInt(r["ETH.pnl"]))}] capital $${U(BigInt(r.crossCap))} + locked $${U(BigInt(r.crossLocked))} | takeover [${r["BTC.tkRaw"]}, ${r["ETH.tkRaw"]}] $${U(BigInt(r.tkEq))} | LP [${r["BTC.lpRaw"]}, ${r["ETH.lpRaw"]}] $${U(BigInt(r.lpEq))} | buffers $${U(BigInt(r["BTC.buffer"]))} / $${U(BigInt(r["ETH.buffer"]))} | conservation ${stats.conservationOk} ok / ${stats.conservationBad} bad`); }
  }
  async function push(s: Snap, target: Record<string, bigint>) {
    if (Date.now() - bh.atMs > 15_000) bh = { hash: (await conn.getLatestBlockhash("confirmed")).blockhash, atMs: Date.now() };
    nonce = (nonce + 1) % 1000;
    const tx = new Transaction({ feePayer: O, recentBlockhash: bh.hash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 + nonce }),
      ...SYMS.flatMap((x) => [customFeedWrite(MOCK, { feed: K(x, "feed"), authority: O, price: target[x], conf: (target[x] * CONF) / 10_000n, publishSlot: s.slot }), adapterCrank(ADP, { cfg: K(x, "adapterCfg"), market: K(x, "market"), feed: K(x, "feed"), percolator: P })]));
    tx.sign(funder);
    await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 0 }).catch(() => undefined);
    stats.sent++;
  }
  for (const ph of (process.env.PHASES ?? "hold:10").split(",").map((x) => x.trim()).filter(Boolean)) {
    const [head, msS] = ph.split("@"), ms = Number(msS ?? "450"), hold = head.startsWith("hold:") ? Number(head.slice(5)) : 0;
    const goals: Record<string, bigint> = {};
    if (!hold) for (const part of head.split(";")) { const [a, v] = part.split(":"), sym = a === "A" ? "BTC" : a === "B" ? "ETH" : a; goals[sym] = (BigInt(st.legs[sym].p0) * BigInt(Math.round((100 + Number(v)) * 10_000))) / 1_000_000n; }
    const t0 = Date.now();
    let s = await read(); note(s);
    say(`PHASE ${ph} from ${at(s.row)}`);
    for (;;) {
      const it = Date.now();
      if (hold ? Date.now() - t0 >= hold * 1000 : SYMS.every((x) => goals[x] === undefined || s.mark[x] === goals[x])) break;
      if (SYMS.some((x) => s.row[`${x}.status`] !== "Active")) { say("a market is not ACTIVE any more: stopping the drive"); break; }
      const target: Record<string, bigint> = {};
      for (const x of SYMS) { const g = goals[x] ?? s.mark[x], step = (s.mark[x] * LEAD) / 10_000n; target[x] = hold || g === s.mark[x] ? s.mark[x] : g > s.mark[x] ? (s.mark[x] + step > g ? g : s.mark[x] + step) : (s.mark[x] - step < g ? g : s.mark[x] - step); }
      await assertDevnet(conn);
      await push(s, target);
      await sleep(Math.max(50, (hold ? 3000 : ms) - (Date.now() - it)));
      s = await read(); note(s);
    }
    const line = `PHASE ${ph} done at ${at(s.row)} after ${((Date.now() - t0) / 1000).toFixed(0)} s`;
    stats.events.push(line); say(line);
  }
  save();
}
/** Liquidate of each cross leg, simulated: the long form (sibling refreshed first, its market trailing) and the short form */
async function probe() {
  const s = await read(), cross = new PublicKey(st.userCross), tk = new PublicKey(st.takeover), liqTok = getAssociatedTokenAddressSync(MINT, liqKey.publicKey);
  say(`PROBE at BTC ${s.row["BTC.pct"].toFixed(2)}% / ETH ${s.row["ETH.pct"].toFixed(2)}% (slot ${s.slot}); cross capital $${U(BigInt(s.row.crossCap))} + locked $${U(BigInt(s.row.crossLocked))}`);
  await send("probe.crank", await crankIxs(s.mark));   // both oracles fresh, marks unchanged
  for (const [i, x] of SYMS.entries()) {
    const sib = SYMS[1 - i], r = s.row;
    const liq = (mode: 0 | 1) => liquidate(P, V, { market: K(x, "market"), portfolio: cross, liquidatorToken: liqTok, mode, reqQty: 0n, ...(mode === 1 ? { liqPortfolio: tk, liqOwner: liqKey.publicKey } : {}) });
    const longForm = await simulate(conn, liqKey.publicKey, [refreshLeg(P, { dex: DEX, market: K(sib, "market"), portfolio: cross }), appendLegMarkets(liq(1), [K(sib, "market")])]);
    const shortForm = await simulate(conn, liqKey.publicKey, [liq(1)]);
    const noRefresh = await simulate(conn, liqKey.publicKey, [appendLegMarkets(liq(1), [K(sib, "market")])]);
    say(`PROBE ${x} leg (unsettled $${U(BigInt(r[`${x}.pnl`]))}; ALONE eq $${U(BigInt(r[`${x}.aloneEq`]))} vs MM $${U(BigInt(r[`${x}.aloneMm`]))} = ${r[`${x}.aloneUnder`] ? "BELOW maintenance" : "above maintenance"}; with the sibling ${sib} refreshed (its unsettled $${U(BigInt(r[`${sib}.pnl`]))} swept into the shared capital) eq $${U(BigInt(r[`${x}.eq`]))} vs MM $${U(BigInt(r[`${x}.mm`]))}):`);
    say(`   Liquidate mode 1, LONG form [RefreshLeg ${sib} sibling, Liquidate + trailing ${sib} market] simulates ${longForm.name}`);
    say(`   Liquidate mode 1 with the trailing market but WITHOUT the sibling's RefreshLeg simulates ${noRefresh.name}`);
    say(`   Liquidate mode 1, short form (no sibling refresh, no trailing market) simulates ${shortForm.name}`);
  }
}
async function victim() {
  await assertDevnet(conn);
  const usd = parseUsd(process.env.VICTIM_USD ?? "2"), v = await newPortfolio("victim", funder, usd), m = await marks();
  const qty = (usd * 18n * POS_SCALE) / m.BTC;
  if (!st.victimOpened) {
    await send("victim.crank", await crankIxs(m));
    await send("victim.open", await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: new PublicKey(v), taker: O, lpPortfolio: new PublicKey(st.ammLp), matcherProgram: AMM, matcherCtx: new PublicKey(st.ctx), leg: { market: K("BTC", "market"), mode: TRADE_MODE.NETTED, takerIsLong: true, maxQty: qty } }));
    st.victimOpened = { qty: qty.toString() }; save();
  }
  const p = parsePortfolio((await acct(conn, new PublicKey(v)))!);
  say(`victim ${v}: $${U(usd)} deposited, long ${p.legs.find((l) => l.rawBasis > 0n)?.rawBasis ?? 0n} BTC against the AMM (~$${U((qty * m.BTC) / POS_SCALE)} notional), capital $${U(p.capital)} + locked $${U(p.totalLockedMm)}: bankrupt after a BTC fall of ~${(Number(((p.capital + p.totalLockedMm) * 10_000n * POS_SCALE) / (qty * m.BTC)) / 100).toFixed(2)} %`);
}
async function unbuffer(sym: string) {
  await assertDevnet(conn);
  const mk = parseMarket((await acct(conn, K(sym, "market")))!);
  if ((mk.buffer ?? 0n) > 0n) await send(`${sym}.withdraw-buffer`, [withdrawBuffer(P, V, { market: K(sym, "market"), bufferAuth: O, destToken: fTok, amount: mk.buffer! })]);
  say(`${sym}: buffer $${U(mk.buffer ?? 0n)} -> $${U(parseMarket((await acct(conn, K(sym, "market")))!).buffer ?? 0n)} (op 25 by the funder): a bankruptcy on this market now winds it down in the liquidation itself`);
}
async function report() {
  const s = await read(), r = s.row;
  say(`REPORT ${TAG}: BTC ${r["BTC.pct"].toFixed(2)}% (${r["BTC.status"]}) ETH ${r["ETH.pct"].toFixed(2)}% (${r["ETH.status"]}) | cross [BTC ${r["BTC.raw"]}, ETH ${r["ETH.raw"]}] capital $${U(BigInt(r.crossCap))} + locked $${U(BigInt(r.crossLocked))} (opened: ${SYMS.map((x) => `${st.opened[x].side} ${st.opened[x].qty} ${x}`).join(" + ")}) | takeover [${r["BTC.tkRaw"]}, ${r["ETH.tkRaw"]}] $${U(BigInt(r.tkEq))} | AMM LP [${r["BTC.lpRaw"]}, ${r["ETH.lpRaw"]}] $${U(BigInt(r.lpEq))} | buffers $${U(BigInt(r["BTC.buffer"]))} / $${U(BigInt(r["ETH.buffer"]))} (bad debt paid ${r["BTC.cumBad"]} / ${r["ETH.cumBad"]}) | insFronted $${U(BigInt(r["BTC.insFronted"]))} / $${U(BigInt(r["ETH.insFronted"]))} | conservation now ${s.consOk ? "OK" : "DEVIATION"} ${s.consLine}; over the drives ${st.drive?.conservationOk ?? 0} ok / ${st.drive?.conservationBad ?? 0} bad of ${st.drive?.iterations ?? 0} snapshots`);
}
(async () => {
  const cmd = process.argv[2];
  if (cmd === "setup") await setup(); else if (cmd === "drive") await drive(); else if (cmd === "probe") await probe(); else if (cmd === "report") await report(); else if (cmd === "victim") await victim(); else if (cmd === "unbuffer") await unbuffer(process.argv[3] ?? "BTC");
  else throw new Error("usage: _r7-cross-liq-devnet.ts setup | drive | probe | victim | unbuffer <SYM> | report");
  process.exit(0);
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 900)); process.exit(1); });
