/** DEVNET ONLY. percolator-lean efb6525 vs f09ce3f, vault + OracleAmm matcher, on a stack of its OWN (its own
 *  percolator program — the core ELF is the same since 2bb0aa2 — its own efb6525 oracle adapter, mint, Dex and ONE
 *  Pyth BTC market with a 30 bps matcher band: IM 500 / MM 470), so nothing of any other deployment is touched.
 *  Two SIDES trade on that market, each a PercolatorVault (lockup 0, withdraw delay 0) that is the LP of its own ctx
 *  (base 2 / reduce 2, volMultBps 50,000, toxicFlowMaxBps 0 = the vol pad is NOT capped, ewmaDecaySlots 20):
 *    f09   the f09ce3f vault + matcher programs        efb   the efb6525 vault + matcher programs
 *    keys           the four new program keypairs (0600) in R9V_KEY_DIR
 *    run            setup, then on BOTH sides: the calm same-price skip (606), issue #52 (same-slot deposit ->
 *                   withdraw, 5 x IM after a withdraw), a deposit around an oracle tick (122), issue #56 finding 1
 *                   (flat LP, more than ewmaDecaySlots, the price drifts: opens brick on f09, work on efb)
 *    after-upgrade  the f09 side's accounts once ITS two programs were upgraded IN PLACE to efb6525
 *  Env: SOLANA_RPC_URL, R9V_KEY_DIR; R9E_DRIFT_BPS (6.2), R9E_MAX_WAIT_S (1500). */
import * as fs from "fs";
import { Keypair, PublicKey, SystemProgram, Transaction, ComputeBudgetProgram, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, createInitializeAccount3Instruction, createMint, mintTo } from "@solana/spl-token";
import {
  assertCluster, deriveDexVault, deriveOracleAuth, derivePythPriceFeedAccount, maskSecrets, refreshLeg, initDex, createMarket, marketParamsProblem, adapterInit, adapterCrank, initPortfolio, depositCollateral,
  oracleAmmInit, oracleAmmQuoteIx, oracleAmmTradeFresh, tradeWithMatcher, appendLegMarkets, parseMarket, parsePortfolio, parseOracleAmmCtx, parsePvVault, parsePvReceipt, pvInitVault, pvSetVaultMatcher, pvDeposit, pvWithdraw,
  pvWithdrawPayout, pvWithdrawProblem, pvFreeExcess, vaultMaxBurn, deriveVaultAuthority, matcherBandBps, readOracleFeed,
  PV_VAULT_SIZE, PV_RECEIPT_SIZE, ORACLE_AMM_CTX_SIZE, PORTFOLIO_SIZE, DEX_SIZE, MARKET_SIZE, ADAPTER_CFG_SIZE, FEED_TYPE, SIDE, TRADE_MODE, PYTH_FEED_IDS, DEFAULT_PYTH_SHARD_ID, type Portfolio, type VaultAccounts, type MarketParams,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, keypairFile, conservation, simulate, sleep, pythCranker, programCodeHash, type SimResult } from "./_lean-lib.js";

const cmd = process.argv[2], KEY_DIR = process.env.R9V_KEY_DIR!;
const key = (n: string) => keypairFile(`${KEY_DIR}/${n}.json`, true).kp;
const NEW_PROGRAMS = ["efb-percolator", "efb-oracle_adapter", "efb-oracle_amm_matcher", "efb-percolator_vault"];
if (cmd === "keys") { fs.mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 }); for (const p of NEW_PROGRAMS) console.log(`${p} ${key(`${p}-keypair`).publicKey.toBase58()}`); process.exit(0); }
const conn = makeConn(process.env.SOLANA_RPC_URL!), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const P = key("efb-percolator-keypair").publicKey, ADP = key("efb-oracle_adapter-keypair").publicKey;
interface Side { name: "f09" | "efb"; PV: PublicKey; AMM: PublicKey }
const SIDES: Side[] = [
  { name: "f09", PV: key("percolator_vault-keypair").publicKey, AMM: key("oracle_amm_matcher-keypair").publicKey },
  { name: "efb", PV: key("efb-percolator_vault-keypair").publicKey, AMM: key("efb-oracle_amm_matcher-keypair").publicKey }];
const BUILD: Record<string, [number, string][]> = {
  f09ce3f: [[37480, "47c9049b841610534cd3aa4792c261c4b29d6200922bbf072b522a3e4cfba4a7"], [29504, "5c501caef9abbefd5b49c814d9b11f4bf018b5ceddf2463601afc9bead4436a5"]],
  efb6525: [[38280, "d9295fd573cd2d03284292b7b247e8d12135e5823a3d34b647c2030bcc6363a2"], [30200, "a98c130ea89aa88d0f24333a85c9b498ab6f72b8e7c9bd764a2b6a9f96ab01c2"]] };
const which = async (id: PublicKey) => { for (const [rev, l] of Object.entries(BUILD)) for (const [len, h] of l) { const c = await programCodeHash(conn, id, len); if (c && c.sha256 === h && c.restZero) return rev; } return "UNKNOWN"; };
const FEED_ID = PYTH_FEED_IDS.BTC, FEED = derivePythPriceFeedAccount(DEFAULT_PYTH_SHARD_ID, FEED_ID);
const DEX = key("efb-dex").publicKey, MKT = key("efb-market").publicKey, CFG = key("efb-adaptercfg").publicKey;
const DRIFT_BPS = Number(process.env.R9E_DRIFT_BPS ?? "6.2"), MAX_WAIT_S = Number(process.env.R9E_MAX_WAIT_S ?? "1500"), DECAY = 20n;
const say = (l: string) => console.log(maskSecrets(l));
let bad = 0;
const ok = (c: boolean, l: string) => { if (!c) bad++; say(`  ${c ? "OK  " : "FAIL"} ${l}`); };
const pfl = async (k: PublicKey) => parsePortfolio((await acct(conn, k))!);
const open = (p: Portfolio) => p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
const rent = (n: number) => conn.getMinimumBalanceForRentExemption(n);
const slotNow = async () => BigInt(await conn.getSlot("confirmed"));
const waitSlot = async (s: bigint) => { for (;;) { const c = await slotNow(); if (c >= s) return c; await sleep(Math.min(15_000, Number(s - c) * 350 + 400)); } };
const send = async (what: string, ixs: TransactionInstruction[], signers: Keypair[] = []) => { await assertCluster(conn, "devnet"); const s = await sendTx(conn, funder, ixs, signers, 900_000); say(`    tx ${what}: ${s}`); return s; };
const cranker = () => pythCranker(conn, funder, { adapter: ADP, adapterCfg: CFG, percolator: P, market: MKT, feedId: FEED_ID, symbol: "BTC", shardId: DEFAULT_PYTH_SHARD_ID, treasuryId: 7, seedTag: "r9e", log: () => undefined });
/** crank until the mark has caught up with the feed (the clamp is 5 bps per update) */
async function crank(): Promise<void> { for (let i = 0; i < 12; i++) { const r = await cranker().crank().catch(() => null); if (r && !r.capped) return; await sleep(900); } }
const simRaw = (ixs: TransactionInstruction[]) => simulate(conn, O, ixs);
const sim = async (ixs: TransactionInstruction[]): Promise<SimResult> => { let s = await simRaw(ixs); if (!s.ok && (s.code === 106 || s.code === 300)) { await crank(); s = await simRaw(ixs); } return s; };
const verdict = (s: SimResult) => (s.ok ? "OK" : s.code !== null ? `error ${s.code}` : s.name);
const expect = (what: string, s: SimResult, want: number | "OK") => ok(want === "OK" ? s.ok : s.code === want, `${what}: ${verdict(s)} (expected ${want === "OK" ? "OK" : `error ${want}`})`);

(async () => {
  await assertCluster(conn, "devnet");
  for (const s of SIDES) say(`side ${s.name}: vault program ${s.PV.toBase58()} = ${await which(s.PV)}, matcher program ${s.AMM.toBase58()} = ${await which(s.AMM)}`);
  say(`[${cmd}] slot ${await slotNow()}; percolator ${P.toBase58()}, adapter ${ADP.toBase58()} (efb6525), dex ${DEX.toBase58()}, market ${MKT.toBase58()}`);
  // ---------------------------------------------------------------- the stack: mint, dex, one market
  const mintKp = key("efb-mint");
  if (!(await acct(conn, mintKp.publicKey))) await createMint(conn, funder, O, null, 6, mintKp);
  const MINT = mintKp.publicKey, fTok = getAssociatedTokenAddressSync(MINT, O);
  await getOrCreateAssociatedTokenAccount(conn, funder, MINT, O);
  const bal = () => conn.getTokenAccountBalance(fTok).then((b) => BigInt(b.value.amount));
  if ((await bal()) < 500_000_000n) await mintTo(conn, funder, MINT, fTok, funder, 2_000_000_000n);
  const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
  if (!(await acct(conn, DEX))) await send("initDex", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: DEX, lamports: await rent(DEX_SIZE), space: DEX_SIZE, programId: P }), initDex(P, { dex: DEX, admin: O, mint: MINT, decimals: 6, allowFreeze: 0 })], [key("efb-dex")]);
  if (!(await acct(conn, MKT))) {
    const rd = await cranker().read(); if (!rd) throw new Error("no cross-checked Pyth price");
    const params: MarketParams = { initPrice: rd.priceE6, imBps: 500n, mmBps: 470n, liqFeeBps: 50n, tradeFeeBps: 0n, maxMoveBps: 5n, maxOi: 1_000_000_000_000n, maxStaleness: 9_000n, minMm: 100_000n };
    const prob = marketParamsProblem(params); if (prob) throw new Error(prob);
    await send("market+adapter", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: MKT, lamports: await rent(MARKET_SIZE), space: MARKET_SIZE, programId: P }),
      createMarket(P, { dex: DEX, market: MKT, mint: MINT, oracleAuth: deriveOracleAuth(ADP, CFG)[0], params }),
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: CFG, lamports: await rent(ADAPTER_CFG_SIZE), space: ADAPTER_CFG_SIZE, programId: ADP }),
      adapterInit(ADP, { cfg: CFG, payer: O, percolator: P, market: MKT, feed: FEED, feedType: FEED_TYPE.PYTH_V2, maxFeedAge: 60n, maxConfBps: 50n, fundingBpsPerStep: 0n, feedId: Buffer.from(FEED_ID, "hex") })], [key("efb-market"), key("efb-adaptercfg")]);
  }
  await crank();
  const mkt = async () => parseMarket((await acct(conn, MKT))!);
  const m0 = await mkt(), BAND = matcherBandBps(m0);
  say(`market: id ${m0.marketId}, IM ${m0.imBps} / MM ${m0.mmBps} bps, the band the core hands the matcher ${BAND} bps, mark ${m0.markPrice}`);
  // ---------------------------------------------------------------- per side: ctx, vault, receipt, taker
  const T = (s: Side) => ({ s, vKp: key(`efb-${s.name}-vault`), lpKp: key(`efb-${s.name}-lp`), feeKp: key(`efb-${s.name}-feetok`), ctxKp: key(`efb-${s.name}-ctx`), rcKp: key(`efb-${s.name}-receipt`), tkKp: key(`efb-${s.name}-taker`) });
  type Ctx = ReturnType<typeof T>;
  const amm = (s: Side, lp: PublicKey, ctx: PublicKey) => oracleAmmInit(s.AMM, { ctx, percolator: P, lpPortfolio: lp, baseSpreadBps: 2n, reduceSpreadBps: 2n, maxSkewBps: 0n, impactBps: 0n, confMultBps: 10_000n, maxUtilBps: 20_000n,
    crossBetaBps: 0, toxicFlowMaxBps: 0, basisSurchargeBps: 0, quadImpactBps: 0, volMultBps: 50_000, ewmaDecaySlots: Number(DECAY), paused: false, cooldownSlots: 0n,
    markets: [{ marketId: m0.marketId, feed: FEED, feedType: FEED_TYPE.PYTH_V2, feedId: Buffer.from(FEED_ID, "hex"), corrGroup: 0, market: MKT, adapterCfg: CFG, maxInvQty: 6000n, maxFillQty: 3000n, maxFeedAge: 300n, maxConfBps: 50n }] });
  const setup = async (t: Ctx) => {
    const { s } = t, VAULT = t.vKp.publicKey, LP = t.lpKp.publicKey, CTX = t.ctxKp.publicKey, [AUTH] = deriveVaultAuthority(s.PV, VAULT);
    if (!(await acct(conn, CTX))) await send(`${s.name}.ctx`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: CTX, lamports: await rent(ORACLE_AMM_CTX_SIZE), space: ORACLE_AMM_CTX_SIZE, programId: s.AMM }), amm(s, LP, CTX)], [t.ctxKp]);
    if (!(await acct(conn, VAULT))) await send(`${s.name}.vault.init+bind`, [
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: VAULT, lamports: await rent(PV_VAULT_SIZE), space: PV_VAULT_SIZE, programId: s.PV }),
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: LP, lamports: await rent(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: t.feeKp.publicKey, lamports: await rent(165), space: 165, programId: TOKEN_PROGRAM_ID }),
      createInitializeAccount3Instruction(t.feeKp.publicKey, MINT, AUTH),
      pvInitVault(s.PV, { vault: VAULT, payer: O, dex: DEX, vaultPortfolio: LP, vaultFeeTok: t.feeKp.publicKey, percolatorProgram: P, matcherProgram: s.AMM, lockupSlots: 0n, depositCap: 0n, minDeposit: 1_000_000n, allowedMarketIds: [m0.marketId], withdrawDelaySlots: 0n }),
      pvSetVaultMatcher(s.PV, { vault: VAULT, payer: O, vaultPortfolio: LP, percolatorProgram: P, matcherCtx: CTX })], [t.vKp, t.lpKp, t.feeKp]);
    if (!(await acct(conn, t.rcKp.publicKey))) await send(`${s.name}.vault.deposit`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: t.rcKp.publicKey, lamports: await rent(PV_RECEIPT_SIZE), space: PV_RECEIPT_SIZE, programId: s.PV }),
      pvDeposit(s.PV, VA, { vault: VAULT, receipt: t.rcKp.publicKey, owner: O, vaultPortfolio: LP, percolatorProgram: P, sourceToken: fTok, amount: 100_000_000n, receiptSigner: true })], [t.rcKp]);
    if (!(await acct(conn, t.tkKp.publicKey))) await send(`${s.name}.taker`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: t.tkKp.publicKey, lamports: await rent(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
      initPortfolio(P, { dex: DEX, portfolio: t.tkKp.publicKey, owner: O }), depositCollateral(P, VA, { portfolio: t.tkKp.publicKey, depositor: O, sourceToken: fTok, amount: 40_000_000n })], [t.tkKp]);
  };
  const leg = async (mode: number, long: boolean, qty: bigint) => { const m = await mkt(); return { market: MKT, mode, takerIsLong: long, maxQty: qty, limitPrice: mode === TRADE_MODE.CLOSE ? (long ? 1n : m.markPrice * 2n) : long ? (m.markPrice * 10_100n) / 10_000n : (m.markPrice * 9_900n) / 10_000n }; };
  const trade = async (t: Ctx, mode: number, long: boolean, qty: bigint) => oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: t.tkKp.publicKey, taker: O, lpPortfolio: t.lpKp.publicKey, matcherProgram: t.s.AMM, matcherCtx: t.ctxKp.publicKey, leg: await leg(mode, long, qty) });
  const fill = async (what: string, t: Ctx, mode: number, long: boolean, qty: bigint) => { for (let i = 0; ; i++) { try { return await send(`${t.s.name}.${what}`, await trade(t, mode, long, qty)); } catch (e) { if (i >= 4) throw e; await crank(); await sleep(1200); } } };
  const fresh = async (t: Ctx) => { const ixs: TransactionInstruction[] = []; for (const l of open(await pfl(t.tkKp.publicKey))) ixs.push(refreshLeg(P, { dex: DEX, market: l.market, portfolio: t.tkKp.publicKey }));
    const lp = await pfl(t.lpKp.publicKey), markets = open(lp).map((l) => l.market); for (const m of markets) ixs.push(refreshLeg(P, { dex: DEX, market: m, portfolio: t.lpKp.publicKey })); return { ixs, lp, markets }; };
  const base = (t: Ctx) => ({ vault: t.vKp.publicKey, receipt: t.rcKp.publicKey, owner: O, vaultPortfolio: t.lpKp.publicKey, percolatorProgram: P });
  const view = async (t: Ctx) => { const v = parsePvVault((await acct(conn, t.vKp.publicKey))!), rc = parsePvReceipt((await acct(conn, t.rcKp.publicKey))!), lp = await pfl(t.lpKp.publicKey); return { v, rc, lp, nav: lp.capital + lp.totalLockedMm }; };
  const ctxOf = async (t: Ctx) => parseOracleAmmCtx((await acct(conn, t.ctxKp.publicKey))!);
  const slotLine = async (t: Ctx) => { const c = await ctxOf(t), x = c.slots[0]; return `lastFeedPrice ${x.lastFeedPrice}, lastQuoteSlot ${x.lastQuoteSlot}, vol u32 ${x.volEwmaSubBps} (= ${x.volEwmaBps} bps as efb6525 reads it), flow ${x.flowEwmaBiased}, lastAmmInv ${x.lastAmmInv}`; };
  const directQuote = async (t: Ctx, seq: bigint) => { const m = await mkt(); return oracleAmmQuoteIx(t.s.AMM, { ctx: t.ctxKp.publicKey, feed: FEED, lpPortfolio: t.lpKp.publicKey, seq, offer: { mode: 0, takerIsLong: true, marketId: m.marketId, maxQty: 10n, markPrice: m.markPrice, maxMoveBps: matcherBandBps(m) } }); };
  const ts = SIDES.map(T);

  // ================================================================ (d) after the in-place upgrade of the f09 side
  if (cmd === "after-upgrade") {
    const t = ts[0], rev = [await which(t.s.PV), await which(t.s.AMM)];
    ok(rev[0] === "efb6525" && rev[1] === "efb6525", `the f09 side's programs now carry ${rev.join(" / ")}`);
    const a = await view(t), c = await ctxOf(t);
    ok(a.v.totalShares > 0n && a.rc.shares > 0n && c.lpPfl!.equals(t.lpKp.publicKey), `the accounts f09ce3f wrote still parse: vault ${PV_VAULT_SIZE} B totalShares ${a.v.totalShares}, receipt ${PV_RECEIPT_SIZE} B shares ${a.rc.shares}, ctx ${ORACLE_AMM_CTX_SIZE} B; ctx slot: ${await slotLine(t)}`);
    await crank();
    const m = await mkt(), x = c.slots[0], drift = Number(((m.markPrice > x.lastFeedPrice ? m.markPrice - x.lastFeedPrice : x.lastFeedPrice - m.markPrice) * 1_000_000n) / x.lastFeedPrice) / 100;
    const s1 = await sim(await trade(t, TRADE_MODE.OPEN, true, 20n));
    expect(`the ctx f09ce3f left flat and stale (mark ${drift} bps from its lastFeedPrice, ${(await slotNow()) - x.lastQuoteSlot} slots ago): an opening fill under efb6525`, s1, "OK");
    if (s1.ok) { await fill("fill.open-after-upgrade", t, TRADE_MODE.OPEN, true, 2000n); say(`    ctx slot after it: ${await slotLine(t)}`); }
    // the vault ops on the f09-born vault / receipt
    let f = await fresh(t);
    expect("DepositVault $2 on the f09-born receipt", await sim([...f.ixs, pvDeposit(t.s.PV, VA, { ...base(t), openLegMarkets: f.markets, sourceToken: fTok, amount: 2_000_000n })]), "OK");
    expect("the same deposit + a WithdrawVault in ONE transaction, position open (issue #52 #1)", await sim([...f.ixs, pvDeposit(t.s.PV, VA, { ...base(t), openLegMarkets: f.markets, sourceToken: fTok, amount: 2_000_000n }), pvWithdraw(t.s.PV, VA, { ...base(t), openLegMarkets: f.markets, destToken: fTok, burnShares: 1_000_000n })]), 501);
    const b = await view(t); f = await fresh(t);
    const mb = vaultMaxBurn(b.v, f.lp, b.rc), over = ((pvFreeExcess(f.lp) + 2n * f.lp.totalIm) * b.v.totalShares) / b.nav;
    expect(`WithdrawVault of ${over} shares (it would leave ~3 x the initial margin $${U(f.lp.totalIm)})`, await sim([...f.ixs, pvWithdraw(t.s.PV, VA, { ...base(t), openLegMarkets: f.markets, destToken: fTok, burnShares: over })]), 510);
    const part = (mb.burn * 3n) / 10n, b0 = await bal();
    expect(`WithdrawVault of 99.8 % of vaultMaxBurn (${(mb.burn * 998n) / 1000n} shares, ~$${U((mb.payout * 998n) / 1000n)} of NAV $${U(b.nav)})`, await sim([...f.ixs, pvWithdraw(t.s.PV, VA, { ...base(t), openLegMarkets: f.markets, destToken: fTok, burnShares: (mb.burn * 998n) / 1000n })]), "OK");
    f = await fresh(t); await send("f09.withdraw-after-upgrade", [...f.ixs, pvWithdraw(t.s.PV, VA, { ...base(t), openLegMarkets: f.markets, destToken: fTok, burnShares: part })]);
    const d = await view(t);
    ok(d.rc.shares === b.rc.shares - part && d.v.totalShares === b.v.totalShares - part, `a real WithdrawVault of ${part} shares paid $${U((await bal()) - b0)}: receipt ${b.rc.shares} -> ${d.rc.shares}, totalShares ${b.v.totalShares} -> ${d.v.totalShares}`);
    const tk = open(await pfl(t.tkKp.publicKey))[0]; if (tk) await fill("fill.close-after-upgrade", t, TRADE_MODE.CLOSE, tk.side === SIDE.LONG, tk.rawBasis);
    ok(open(await pfl(t.lpKp.publicKey)).length === 0, "the taker closed against the upgraded ctx (reduce-only): the LP is flat");
    say(`conservation: ${(await conservation(conn, P, DEX)).line}`); say(bad ? `${bad} CHECK(S) FAILED` : "all checks passed"); if (bad) process.exitCode = 1; return;
  }
  // ================================================================ the matcher's postOracle rule (issue #56 finding 2, second half)
  if (cmd === "post-oracle") {
    const t = ts[1], flagsSmoke = process.argv[3] === "smoke";
    if (!open(await pfl(t.lpKp.publicKey)).length) await fill("fill.open", t, TRADE_MODE.OPEN, true, 20n);
    // the last fill's inventory change is still unseen by the ctx: the first quote after it prices the whole drift since
    // its last state write as a jump (x 5 here, uncapped). A direct quote with a wide caller-chosen band stores the state;
    // one decay window later the vol is gone.
    { const m = await mkt(); await crank();
      await send("efb.direct-quote-flush", [refreshLeg(P, { dex: DEX, market: MKT, portfolio: t.lpKp.publicKey }), oracleAmmQuoteIx(t.s.AMM, { ctx: t.ctxKp.publicKey, feed: FEED, lpPortfolio: t.lpKp.publicKey, seq: 9n, offer: { mode: 0, takerIsLong: true, marketId: m.marketId, maxQty: 10n, markPrice: m.markPrice, maxMoveBps: 5_000n } })]);
      say(`    ctx slot after the flush: ${await slotLine(t)}`); await waitSlot((await slotNow()) + DECAY + 5n); }
    await cranker().crank().catch(() => null); await waitSlot((await slotNow()) + 2n);
    const tick = adapterCrank(ADP, { cfg: CFG, market: MKT, feed: FEED, percolator: P }), ixs = await trade(t, TRADE_MODE.OPEN, true, 10n);
    const before = await simRaw([...ixs.slice(0, -1), tick, ixs[ixs.length - 1]]), after = await simRaw([tick, ...ixs]);
    const failed = (s: SimResult) => [...s.logs].reverse().find((l) => / failed: /.test(l))?.replace(/^Program /, "") ?? "";
    say(`  efb matcher ${await which(t.s.AMM)}, LP holds inventory. [RefreshLeg taker, RefreshLeg LP, oracle update, fill] in ONE transaction: ${verdict(before)} ${failed(before)}`);
    say(`  [oracle update, RefreshLeg taker, RefreshLeg LP, fill]: ${verdict(after)} ${failed(after)}`);
    say(`  inner failures of the first: ${before.logs.filter((l) => / failed: /.test(l)).join(" | ")}`);
    // the same slot seen from a LATER transaction: the LP's leg was refreshed before the oracle update of the slot
    const isLp = (ix: TransactionInstruction) => ix.keys.length >= 3 && ix.keys[2].pubkey.equals(t.lpKp.publicKey), lpRef = refreshLeg(P, { dex: DEX, market: MKT, portfolio: t.lpKp.publicKey });
    const stale = await simRaw([lpRef, tick, ...ixs.filter((ix, i) => i === ixs.length - 1 || !isLp(ix))]), again = await simRaw([lpRef, tick, ...ixs]);
    say(`  [RefreshLeg LP, oracle update, RefreshLeg taker, fill] (the LP's leg is fresh for the slot, but from BEFORE the update): ${verdict(stale)} ${stale.logs.filter((l) => / failed: /.test(l)).join(" | ")}`);
    say(`  [RefreshLeg LP, oracle update, RefreshLeg taker, RefreshLeg LP AGAIN, fill] (what oracleAmmTradeFresh sends in such a slot): ${verdict(again)} ${failed(again)}`);
    const core = await programCodeHash(conn, P, 87552);
    say(`  core ${P.toBase58()} sha256 ${core?.sha256.slice(0, 16)}… (${core?.codeLen} B)`);
    if (flagsSmoke) {
      // smoke on this core with the efb6525 matcher / vault: an opening fill, a deposit, a withdraw one slot later, a reduce-only close
      await fill("smoke.fill.open", t, TRADE_MODE.OPEN, true, 200n);
      let f = await fresh(t); const a = await view(t);
      await send("efb.smoke.deposit", [...f.ixs, pvDeposit(t.s.PV, VA, { ...base(t), openLegMarkets: f.markets, sourceToken: fTok, amount: 3_000_000n })]);
      const b = await view(t); await waitSlot(b.rc.lastDepositSlot + 2n); f = await fresh(t);
      const b0 = await bal(); await send("efb.smoke.withdraw", [...f.ixs, pvWithdraw(t.s.PV, VA, { ...base(t), openLegMarkets: f.markets, destToken: fTok, burnShares: 2_000_000n })]);
      const c = await view(t);
      ok(b.rc.shares > a.rc.shares && c.rc.shares === b.rc.shares - 2_000_000n, `smoke: DepositVault $3 (${a.rc.shares} -> ${b.rc.shares} shares), WithdrawVault of 2,000,000 shares paid $${U((await bal()) - b0)} (-> ${c.rc.shares}); vaultMaxBurn now ${vaultMaxBurn(c.v, c.lp, c.rc).burn} shares`);
      const tk = open(await pfl(t.tkKp.publicKey))[0]; await crank(); await fill("smoke.fill.close", t, TRADE_MODE.CLOSE, tk.side === SIDE.LONG, tk.rawBasis);
      ok(open(await pfl(t.lpKp.publicKey)).length === 0 && open(await pfl(t.tkKp.publicKey)).length === 0, "smoke: the reduce-only close went through; taker and LP are flat");
      say(`conservation: ${(await conservation(conn, P, DEX)).line}`); say(bad ? `${bad} CHECK(S) FAILED` : "all checks passed");
    }
    return;
  }
  if (cmd !== "run") throw new Error("usage: keys | run | after-upgrade | post-oracle");
  for (const t of ts) await setup(t);
  for (const t of ts) { const a = await view(t); say(`side ${t.s.name}: vault ${t.vKp.publicKey.toBase58()} (lockup ${a.v.lockupSlots}, delay ${a.v.withdrawDelaySlots}), LP ${t.lpKp.publicKey.toBase58()} NAV $${U(a.nav)}, ctx ${t.ctxKp.publicKey.toBase58()}, receipt ${a.rc.shares} shares`); }

  // ================================================================ 1. the calm same-price skip (issue #56 finding 2)
  say("\n[1] the LP's traded leg: calm same-price skip (f09ce3f) vs ALWAYS refreshed in the slot (efb6525)");
  for (const t of ts) {
    await crank();
    if (!open(await pfl(t.tkKp.publicKey)).length) { await fill("fill.open-1", t, TRADE_MODE.OPEN, true, 1000n); await fill("fill.open-2", t, TRADE_MODE.OPEN, true, 1000n); }
    // a third fill so that the ctx's lastFeedPrice is the feed's current value; then NO crank: mark == feed == lastFeedPrice
    await fill("fill.open-3", t, TRADE_MODE.OPEN, true, 10n);
    const c = await ctxOf(t), m = await mkt(), fd = readOracleFeed(FEED_TYPE.PYTH_V2, (await acct(conn, FEED))!, 300n, { slot: await slotNow(), unixTs: BigInt(Math.floor(Date.now() / 1000)) });
    const calm = c.slots[0].lastFeedPrice === m.markPrice && fd.price === m.markPrice;
    // the taker's leg is refreshed, the LP's is NOT (what withLegRefresh / oracleAmmTradeFresh would add is left out)
    const raw = appendLegMarkets(tradeWithMatcher(P, { dex: DEX, takerPortfolio: t.tkKp.publicKey, taker: O, lpPortfolio: t.lpKp.publicKey, matcherProgram: t.s.AMM, matcherCtx: t.ctxKp.publicKey, legs: [await leg(TRADE_MODE.OPEN, true, 10n)], extraAccounts: [FEED] }), []);
    await waitSlot((await slotNow()) + 2n);
    const noLp = await simRaw([refreshLeg(P, { dex: DEX, market: MKT, portfolio: t.tkKp.publicKey }), raw]);
    const withLp = await simRaw([refreshLeg(P, { dex: DEX, market: MKT, portfolio: t.tkKp.publicKey }), refreshLeg(P, { dex: DEX, market: MKT, portfolio: t.lpKp.publicKey }), raw]);
    say(`  ${t.s.name}: calm state ${calm} (ctx lastFeedPrice ${c.slots[0].lastFeedPrice}, mark ${m.markPrice}, feed ${fd.price}); a fill WITHOUT a RefreshLeg of the LP's leg: ${verdict(noLp)}; with it: ${verdict(withLp)}`);
    if (t.s.name === "efb") { expect("efb: a fill whose transaction does not refresh the LP's traded leg", noLp, 606); expect("efb: the same fill with the LP's leg refreshed first (what oracleAmmTradeFresh always builds)", withLp, "OK"); }
    else ok(withLp.ok, `f09: with the LP's leg refreshed the fill simulates OK (without it: ${verdict(noLp)}${calm ? " — the calm skip" : ""})`);
  }

  // ================================================================ 2. issue #52: same-slot deposit -> withdraw, 5 x IM
  say("\n[2] issue #52 with a position open (LP short ~2,010 units)");
  for (const t of ts) {
    const { s } = t; await crank();
    let f = await fresh(t), a = await view(t);
    const dep = () => pvDeposit(s.PV, VA, { ...base(t), openLegMarkets: f.markets, sourceToken: fTok, amount: 5_000_000n });
    const wd = (burn: bigint) => pvWithdraw(s.PV, VA, { ...base(t), openLegMarkets: f.markets, destToken: fTok, burnShares: burn });
    say(`  ${s.name}: NAV $${U(a.nav)} (capital $${U(a.lp.capital)}), initial margin of the inventory $${U(a.lp.totalIm)}, receipt ${a.rc.shares} of ${a.v.totalShares} shares`);
    const sand = await sim([...f.ixs, dep(), wd(4_000_000n)]);
    if (s.name === "efb") { expect("efb: DepositVault $5 + WithdrawVault in ONE transaction (lockupSlots 0)", sand, 501);
      ok(pvWithdrawProblem(a.v, { ...a.rc, lastDepositSlot: 77n }, 1n, 77n, a.lp)?.code === 501 && pvWithdrawProblem(a.v, { ...a.rc, lastDepositSlot: 77n }, 1n, 78n, a.lp) === null, "client: pvWithdrawProblem(…, f) says 501 in the deposit's slot and null one slot later"); }
    else ok(sand.ok, `f09: the same one-transaction deposit + withdraw simulates ${verdict(sand)} (the sandwich f09ce3f still allows)`);
    // a deposit just BEFORE an oracle tick is accepted by both builds; AFTER a same-slot tick it needs a re-refresh (122)
    const depOnly = await sim([...f.ixs, dep()]);
    await cranker().crank().catch(() => null); await waitSlot((await slotNow()) + 2n); f = await fresh(t);
    const tick = adapterCrank(ADP, { cfg: CFG, market: MKT, feed: FEED, percolator: P });
    const afterTick = await simRaw([...f.ixs, tick, dep()]), reRefreshed = await simRaw([tick, ...f.ixs, dep()]);
    say(`  ${s.name}: DepositVault with the legs refreshed BEFORE an oracle update of the same transaction: ${verdict(afterTick)}; refreshed AFTER it: ${verdict(reRefreshed)}; a deposit just before a tick (no update in its transaction): ${verdict(depOnly)}`);
    if (s.name === "efb") { expect("efb: deposit priced on legs refreshed BEFORE a same-slot oracle update", afterTick, 122); expect("efb: the same deposit with the legs refreshed after the update", reRefreshed, "OK"); expect("efb: a deposit in a transaction without an oracle update (i.e. just before the next tick)", depOnly, "OK"); }
    // the deposit for real, then a withdraw one slot later
    f = await fresh(t); await send(`${s.name}.deposit-5`, [...f.ixs, dep()]);
    a = await view(t); await waitSlot(a.rc.lastDepositSlot + 2n); f = await fresh(t);
    await send(`${s.name}.withdraw-next-slot`, [...f.ixs, wd(4_000_000n)]);
    const b = await view(t);
    ok(b.rc.shares === a.rc.shares - 4_000_000n, `${s.name}: a WithdrawVault in a LATER slot goes through (receipt ${a.rc.shares} -> ${b.rc.shares})`);
    // 5 x IM
    f = await fresh(t);
    const mb = vaultMaxBurn(b.v, f.lp, b.rc), free = pvFreeExcess(f.lp), nav = f.lp.capital + f.lp.totalLockedMm;
    const leave3 = ((nav - 3n * f.lp.totalIm) * b.v.totalShares) / nav, leaveHalf = ((nav - f.lp.totalIm / 2n) * b.v.totalShares) / nav;
    const sMax = await sim([...f.ixs, wd((mb.burn * 998n) / 1000n)]), s3 = await sim([...f.ixs, wd(leave3)]), sHalf = await sim([...f.ixs, wd(leaveHalf < b.rc.shares ? leaveHalf : b.rc.shares)]);
    say(`  ${s.name}: NAV $${U(nav)}, IM $${U(f.lp.totalIm)}; the client's vaultMaxBurn ${mb.burn} shares = $${U(mb.payout)} (free excess $${U(free)} = NAV - 5 x IM); 99.8 % of it: ${verdict(sMax)}; a burn that leaves 3 x IM: ${verdict(s3)}; one that leaves 0.5 x IM: ${verdict(sHalf)}`);
    if (s.name === "efb") { expect("efb: WithdrawVault at 99.8 % of the client's vaultMaxBurn", sMax, "OK"); expect("efb: WithdrawVault that would leave 3 x the initial margin", s3, 510); ok(!sHalf.ok, `efb: leaving 0.5 x IM is refused (${verdict(sHalf)})`);
      const half = mb.burn / 2n, b0 = await bal(); f = await fresh(t); await send("efb.withdraw-half-of-max", [...f.ixs, wd(half)]); say(`    paid $${U((await bal()) - b0)} for ${half} shares`); }
    else ok(s3.ok && !sHalf.ok, `f09: leaving 3 x IM is ALLOWED (${verdict(s3)}): f09ce3f only keeps 1 x IM (0.5 x: ${verdict(sHalf)})`);
  }

  // ================================================================ 3. issue #56 finding 1
  say(`\n[3] issue #56 finding 1: flat LP, > ewmaDecaySlots (${DECAY}) without a fill, the price drifts; band ${BAND} bps, volMultBps 50,000, toxicFlowMaxBps 0`);
  for (const t of ts) {
    const tk = open(await pfl(t.tkKp.publicKey))[0];
    if (tk) { await crank(); await fill("fill.close", t, TRADE_MODE.CLOSE, tk.side === SIDE.LONG, tk.rawBasis); }
    for (let i = 0; i < 3; i++) { const pend = (await pfl(t.lpKp.publicKey)).legs.filter((l) => l.side === SIDE.FLAT && l.posPnl > 0n); if (!pend.length) break; await send(`${t.s.name}.realize`, [refreshLeg(P, { dex: DEX, market: MKT, portfolio: t.tkKp.publicKey }), ...pend.map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: t.lpKp.publicKey }))]).catch(() => undefined); }
    await crank(); await send(`${t.s.name}.direct-quote`, [await directQuote(t, 7n)]);   // the ctx sees the flat inventory and stores it
    ok(open(await pfl(t.lpKp.publicKey)).length === 0, `${t.s.name}: the LP is flat; ctx slot: ${await slotLine(t)}`);
  }
  const ref = (await ctxOf(ts[0])).slots[0], refE = (await ctxOf(ts[1])).slots[0], t0 = Date.now();
  say(`  waiting until the mark is >= ${DRIFT_BPS} bps away from BOTH ctxs' lastFeedPrice (${ref.lastFeedPrice} / ${refE.lastFeedPrice}) and ${2n * DECAY} slots have passed (at most ${MAX_WAIT_S} s) …`);
  let driftF = 0, driftE = 0;
  const dOf = (mark: bigint, last: bigint) => Number(((mark > last ? mark - last : last - mark) * 1_000_000n) / last) / 100;
  for (;;) {
    await crank(); const m = await mkt(), now = await slotNow();
    driftF = dOf(m.markPrice, ref.lastFeedPrice); driftE = dOf(m.markPrice, refE.lastFeedPrice);
    if (driftF >= DRIFT_BPS && driftE >= DRIFT_BPS && now > ref.lastQuoteSlot + 2n * DECAY && now > refE.lastQuoteSlot + 2n * DECAY) break;
    if ((Date.now() - t0) / 1000 > MAX_WAIT_S) { say(`  gave up after ${MAX_WAIT_S} s: drift ${driftF} / ${driftE} bps`); break; }
    await sleep(15_000);
  }
  for (const t of ts) {
    await crank();
    const m = await mkt(), c = await ctxOf(t), x = c.slots[0], now = await slotNow(), drift = dOf(m.markPrice, x.lastFeedPrice);
    const fd = readOracleFeed(FEED_TYPE.PYTH_V2, (await acct(conn, FEED))!, 300n, { slot: now, unixTs: BigInt(Math.floor(Date.now() / 1000)) });
    const ixs = await trade(t, TRADE_MODE.OPEN, true, 20n), s1 = await simRaw(ixs);
    const probe = new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), await directQuote(t, 8n));
    const r = (await conn.simulateTransaction(probe, undefined, [t.ctxKp.publicKey])).value, post = !r.err && r.accounts?.[0] ? parseOracleAmmCtx(Buffer.from(r.accounts[0].data[0], "base64")) : null;
    const edge = post ? Number(((post.lastQuote.execPrice - m.markPrice) * 1_000_000n) / m.markPrice) / 100 : null;
    say(`  ${t.s.name}: ${now - x.lastQuoteSlot} slots after the last state write; lastFeedPrice ${x.lastFeedPrice}, mark ${m.markPrice} (${drift} bps away), feed ${fd.price} conf ${Number((fd.conf * 1_000_000n) / fd.price) / 100} bps; a direct opening quote: ${r.err ? JSON.stringify(r.err) : `ask = mark + ${edge} bps`}; an opening fill of 20 units through the core: ${verdict(s1)}`);
    if (t.s.name === "f09") ok(!s1.ok && s1.code === 604, `f09: the opening fill fails 604 oracleDiverged (the stale reference counts as a ${Math.floor(drift)} bps jump x 5 = ${Math.floor(drift) * 5} bps of vol pad on top of base 2 + conf, against a ${BAND} bps band); nothing can update lastFeedPrice while the LP is flat: BRICKED until the price comes back`);
    else { expect("efb: the same opening fill", s1, "OK");
      if (s1.ok) { await send("efb.fill.open-after-drift", ixs); const y = (await ctxOf(t)).slots[0];
        ok(y.lastFeedPrice !== x.lastFeedPrice && y.lastQuoteSlot > x.lastQuoteSlot, `efb: the fill landed and the quote re-synced the reference: ${await slotLine(t)}`); } }
  }
  say(`conservation: ${(await conservation(conn, P, DEX)).line}`);
  say(bad ? `${bad} CHECK(S) FAILED` : "all checks passed");
  if (bad) process.exitCode = 1;
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1800)); process.exit(1); });
