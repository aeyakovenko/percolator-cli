/** DEVNET ONLY. percolator-lean 9db4c10: the OracleAmm's ENTRY cap (issue #59: 1,856 B ctx, slot imBps / minMm, error
 *  609) and the PercolatorVault's exit gate, on a stack of its OWN (R10_KEY_DIR: the four 9db4c10 ELFs — core and
 *  adapter are the live builds — own mint, Dex and ONE Pyth BTC market IM 1500 / MM 1000, minMm $1, no trade fee), so
 *  no other deployment is touched. IM 1500 makes the entry cap (all inventory <= 0.667 x the LP's equity) bind before
 *  the utilisation limit (2 x).
 *    keys      the four program keypairs (0600)
 *    fixture   a small vault + ctx in the shape of the tests' fixture (deposit $20, a 20-unit fill, half the shares
 *              queued, a $1 top-up) -> tests/lean/fixtures/devnet-r10-vault-accounts.json
 *    run       the proofs: InitOracleAmm copies imBps / minMm; a fill beyond the cap is refused 609 and one under it
 *              accepted, as the client predicts; the minMm floor; reduce-only fills at the cap; an unload that reduces
 *              the AMM's inventory (not capped) and one that increases it (planUnload cuts it to the cap); vault
 *              deposit / request / withdraw, 510, and a zero-payout burn below the exit gate
 *  Env: SOLANA_RPC_URL, R10_KEY_DIR. */
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, createInitializeAccount3Instruction, createMint, mintTo } from "@solana/spl-token";
import {
  assertCluster, deriveDexVault, deriveOracleAuth, derivePythPriceFeedAccount, maskSecrets, refreshLeg, initDex, createMarket, marketParamsProblem, adapterInit, initPortfolio, depositCollateral,
  oracleAmmInit, oracleAmmTradeFresh, parseMarket, parsePortfolio, parseOracleAmmCtx, parsePvVault, parsePvReceipt, pvInitVault, pvSetVaultMatcher, pvDeposit, pvWithdraw, pvRequestWithdraw, pvCancelWithdraw,
  pvWithdrawPayout, pvQueuedPayout, pvFreeExcess, vaultMaxBurn, pvWithdrawReadySlot, deriveVaultAuthority, readOracleFeed, ammEntryCapProblem, ammEntryCapMaxFill, ammEntryFillIm, planUnload, legClosableQty, marketState,
  PV_VAULT_SIZE, PV_RECEIPT_SIZE, ORACLE_AMM_CTX_SIZE, PORTFOLIO_SIZE, DEX_SIZE, MARKET_SIZE, ADAPTER_CFG_SIZE, FEED_TYPE, SIDE, TRADE_MODE, PYTH_FEED_IDS, DEFAULT_PYTH_SHARD_ID, AMM_ENTRY_IM_DIV,
  type Portfolio, type VaultAccounts, type MarketParams, type AmmEntryCap,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, keypairFile, conservation, simulate, sleep, pythCranker, programCodeHash, type SimResult } from "./_lean-lib.js";

const cmd = process.argv[2], KEY_DIR = process.env.R10_KEY_DIR!;
const key = (n: string) => keypairFile(`${KEY_DIR}/${n}.json`, true).kp;
const PROGRAMS = ["percolator", "oracle_adapter", "oracle_amm_matcher", "percolator_vault"];
if (cmd === "keys") { fs.mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 }); for (const p of PROGRAMS) console.log(`${p} ${key(`${p}-keypair`).publicKey.toBase58()}`); process.exit(0); }
const conn = makeConn(process.env.SOLANA_RPC_URL!), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const [P, ADP, AMM, PV] = PROGRAMS.map((p) => key(`${p}-keypair`).publicKey);
const FEED_ID = PYTH_FEED_IDS.BTC, FEED = derivePythPriceFeedAccount(DEFAULT_PYTH_SHARD_ID, FEED_ID);
const DEX = key("dex").publicKey, MKT = key("market").publicKey, CFG = key("adaptercfg").publicKey;
const say = (l: string) => console.log(maskSecrets(l));
let bad = 0;
const ok = (c: boolean, l: string) => { if (!c) bad++; say(`  ${c ? "OK  " : "FAIL"} ${l}`); };
const pfl = async (k: PublicKey) => parsePortfolio((await acct(conn, k))!);
const open = (p: Portfolio) => p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
const rent = (n: number) => conn.getMinimumBalanceForRentExemption(n);
const slotNow = async () => BigInt(await conn.getSlot("confirmed"));
const waitSlot = async (s: bigint) => { for (;;) { const c = await slotNow(); if (c >= s) return c; await sleep(Math.min(15_000, Number(s - c) * 350 + 400)); } };
const send = async (what: string, ixs: TransactionInstruction[], signers: Keypair[] = []) => { await assertCluster(conn, "devnet"); const s = await sendTx(conn, funder, ixs, signers, 900_000); say(`    tx ${what}: ${s}`); return s; };
const cranker = () => pythCranker(conn, funder, { adapter: ADP, adapterCfg: CFG, percolator: P, market: MKT, feedId: FEED_ID, symbol: "BTC", shardId: DEFAULT_PYTH_SHARD_ID, treasuryId: 7, seedTag: "r10", log: () => undefined });
async function crank(): Promise<void> { for (let i = 0; i < 12; i++) { const r = await cranker().crank().catch(() => null); if (r && !r.capped) return; await sleep(900); } }
const simRaw = (ixs: TransactionInstruction[]) => simulate(conn, O, ixs);
const sim = async (ixs: TransactionInstruction[]): Promise<SimResult> => { let s = await simRaw(ixs); if (!s.ok && (s.code === 106 || s.code === 300)) { await crank(); s = await simRaw(ixs); } return s; };
const verdict = (s: SimResult) => (s.ok ? "OK" : s.code !== null ? `error ${s.code}` : s.name);
const expect = (what: string, s: SimResult, want: number | "OK") => ok(want === "OK" ? s.ok : s.code === want, `${what}: ${verdict(s)} (expected ${want === "OK" ? "OK" : `error ${want}`})`);

(async () => {
  await assertCluster(conn, "devnet");
  const hashes = await Promise.all([[AMM, 30856], [PV, 40952]].map(async ([k, n]) => (await programCodeHash(conn, k as PublicKey, n as number))?.sha256.slice(0, 16)));
  say(`[${cmd}] slot ${await slotNow()}; percolator ${P.toBase58()}, adapter ${ADP.toBase58()}, matcher ${AMM.toBase58()} (sha256 ${hashes[0]}…), vault ${PV.toBase58()} (sha256 ${hashes[1]}…)`);
  // ---------------------------------------------------------------- the stack
  const mintKp = key("mint");
  if (!(await acct(conn, mintKp.publicKey))) await createMint(conn, funder, O, null, 6, mintKp);
  const MINT = mintKp.publicKey, fTok = getAssociatedTokenAddressSync(MINT, O);
  await getOrCreateAssociatedTokenAccount(conn, funder, MINT, O);
  const bal = () => conn.getTokenAccountBalance(fTok).then((b) => BigInt(b.value.amount));
  if ((await bal()) < 1_000_000_000n) await mintTo(conn, funder, MINT, fTok, funder, 5_000_000_000n);
  const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
  if (!(await acct(conn, DEX))) await send("initDex", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: DEX, lamports: await rent(DEX_SIZE), space: DEX_SIZE, programId: P }), initDex(P, { dex: DEX, admin: O, mint: MINT, decimals: 6, allowFreeze: 0 })], [key("dex")]);
  if (!(await acct(conn, MKT))) {
    const rd = await cranker().read(); if (!rd) throw new Error("no cross-checked Pyth price");
    const params: MarketParams = { initPrice: rd.priceE6, imBps: 1500n, mmBps: 1000n, liqFeeBps: 50n, tradeFeeBps: 0n, maxMoveBps: 5n, maxOi: 1_000_000_000_000n, maxStaleness: 9_000n, minMm: 1_000_000n };
    const prob = marketParamsProblem(params); if (prob) throw new Error(prob);
    await send("market+adapter", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: MKT, lamports: await rent(MARKET_SIZE), space: MARKET_SIZE, programId: P }),
      createMarket(P, { dex: DEX, market: MKT, mint: MINT, oracleAuth: deriveOracleAuth(ADP, CFG)[0], params }),
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: CFG, lamports: await rent(ADAPTER_CFG_SIZE), space: ADAPTER_CFG_SIZE, programId: ADP }),
      adapterInit(ADP, { cfg: CFG, payer: O, percolator: P, market: MKT, feed: FEED, feedType: FEED_TYPE.PYTH_V2, maxFeedAge: 60n, maxConfBps: 50n, fundingBpsPerStep: 0n, feedId: Buffer.from(FEED_ID, "hex") })], [key("market"), key("adaptercfg")]);
  }
  await crank();
  const mkt = async () => parseMarket((await acct(conn, MKT))!);
  const m0 = await mkt();
  say(`market ${MKT.toBase58()}: id ${m0.marketId}, IM ${m0.imBps} / MM ${m0.mmBps} bps, minMm $${U(m0.minMm)}, mark ${m0.markPrice}`);
  interface V { tag: string; vKp: Keypair; lpKp: Keypair; feeKp: Keypair; ctxKp: Keypair; rcKp: Keypair }
  const mkV = (tag: string): V => ({ tag, vKp: key(`${tag}-vault`), lpKp: key(`${tag}-lp`), feeKp: key(`${tag}-feetok`), ctxKp: key(`${tag}-ctx`), rcKp: key(`${tag}-receipt`) });
  const setup = async (t: V, o: { lockup: bigint; delay: bigint; cooldown: bigint; base: bigint; decay: number; maxInv: bigint; maxFill: bigint }) => {
    const VAULT = t.vKp.publicKey, LP = t.lpKp.publicKey, CTX = t.ctxKp.publicKey, [AUTH] = deriveVaultAuthority(PV, VAULT);
    if (!(await acct(conn, CTX))) await send(`${t.tag}.ctx`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: CTX, lamports: await rent(ORACLE_AMM_CTX_SIZE), space: ORACLE_AMM_CTX_SIZE, programId: AMM }),
      oracleAmmInit(AMM, { ctx: CTX, percolator: P, lpPortfolio: LP, baseSpreadBps: o.base, reduceSpreadBps: o.base, maxSkewBps: 1n, impactBps: 2n, confMultBps: 10_000n, maxUtilBps: 20_000n, crossBetaBps: 0, toxicFlowMaxBps: 3, basisSurchargeBps: 0, quadImpactBps: 0, volMultBps: 5000, ewmaDecaySlots: o.decay, paused: false, cooldownSlots: o.cooldown,
        markets: [{ marketId: m0.marketId, feed: FEED, feedType: FEED_TYPE.PYTH_V2, feedId: Buffer.from(FEED_ID, "hex"), corrGroup: 0, market: MKT, adapterCfg: CFG, maxInvQty: o.maxInv, maxFillQty: o.maxFill, maxFeedAge: 300n, maxConfBps: 50n }] })], [t.ctxKp]);
    if (!(await acct(conn, VAULT))) await send(`${t.tag}.vault.init+bind`, [
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: VAULT, lamports: await rent(PV_VAULT_SIZE), space: PV_VAULT_SIZE, programId: PV }),
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: LP, lamports: await rent(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: t.feeKp.publicKey, lamports: await rent(165), space: 165, programId: TOKEN_PROGRAM_ID }),
      createInitializeAccount3Instruction(t.feeKp.publicKey, MINT, AUTH),
      pvInitVault(PV, { vault: VAULT, payer: O, dex: DEX, vaultPortfolio: LP, vaultFeeTok: t.feeKp.publicKey, percolatorProgram: P, matcherProgram: AMM, lockupSlots: o.lockup, depositCap: 0n, minDeposit: 1_000_000n, allowedMarketIds: [m0.marketId], withdrawDelaySlots: o.delay }),
      pvSetVaultMatcher(PV, { vault: VAULT, payer: O, vaultPortfolio: LP, percolatorProgram: P, matcherCtx: CTX })], [t.vKp, t.lpKp, t.feeKp]);
  };
  const taker = async (name: string, usd: bigint) => { const kp = key(name); if (!(await acct(conn, kp.publicKey))) await send(`pfl.${name}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rent(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
    initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: O }), depositCollateral(P, VA, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount: usd })], [kp]); return kp.publicKey; };
  const leg = async (mode: number, long: boolean, qty: bigint, limit?: bigint) => { const m = await mkt(); return { market: MKT, mode, takerIsLong: long, maxQty: qty, limitPrice: limit ?? (mode === TRADE_MODE.CLOSE ? (long ? 1n : m.markPrice * 2n) : long ? (m.markPrice * 10_300n) / 10_000n : (m.markPrice * 9_700n) / 10_000n) }; };
  const trade = async (t: V, tk: PublicKey, mode: number, long: boolean, qty: bigint, limit?: bigint) => oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: tk, taker: O, lpPortfolio: t.lpKp.publicKey, matcherProgram: AMM, matcherCtx: t.ctxKp.publicKey, leg: await leg(mode, long, qty, limit) });
  const fill = async (what: string, t: V, tk: PublicKey, mode: number, long: boolean, qty: bigint, limit?: bigint) => { for (let i = 0; ; i++) { try { return await send(`${t.tag}.${what}`, await trade(t, tk, mode, long, qty, limit)); } catch (e) { if (i >= 4) throw e; await crank(); await sleep(1200); } } };
  const fresh = async (t: V, takers: PublicKey[]) => { const ixs: TransactionInstruction[] = []; for (const k of takers) for (const l of open(await pfl(k))) ixs.push(refreshLeg(P, { dex: DEX, market: l.market, portfolio: k }));
    const lp = await pfl(t.lpKp.publicKey), markets = open(lp).map((l) => l.market); for (const m of markets) ixs.push(refreshLeg(P, { dex: DEX, market: m, portfolio: t.lpKp.publicKey })); return { ixs, lp, markets }; };
  const base = (t: V) => ({ vault: t.vKp.publicKey, receipt: t.rcKp.publicKey, owner: O, vaultPortfolio: t.lpKp.publicKey, percolatorProgram: P });
  const view = async (t: V) => { const v = parsePvVault((await acct(conn, t.vKp.publicKey))!), rc = parsePvReceipt((await acct(conn, t.rcKp.publicKey))!), lp = await pfl(t.lpKp.publicKey); return { v, rc, lp, nav: lp.capital + lp.totalLockedMm }; };
  const firstDeposit = async (t: V, amount: bigint) => { if (!(await acct(conn, t.rcKp.publicKey))) await send(`${t.tag}.vault.deposit`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: t.rcKp.publicKey, lamports: await rent(PV_RECEIPT_SIZE), space: PV_RECEIPT_SIZE, programId: PV }),
    pvDeposit(PV, VA, { ...base(t), sourceToken: fTok, amount, receiptSigner: true, minSharesOut: amount - 1000n })], [t.rcKp]); };
  /** the entry cap's inputs as a quote would read them now: the LP after a RefreshLeg (sent), max(mark, feed) */
  const capOf = async (t: V): Promise<AmmEntryCap> => { await crank(); const lp0 = await pfl(t.lpKp.publicKey); if (open(lp0).length) await send(`${t.tag}.refresh-lp`, open(lp0).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: t.lpKp.publicKey })));
    const lp = await pfl(t.lpKp.publicKey), m = await mkt(), c = parseOracleAmmCtx((await acct(conn, t.ctxKp.publicKey))!).slots[0];
    const fd = readOracleFeed(FEED_TYPE.PYTH_V2, (await acct(conn, FEED))!, 300n, { slot: await slotNow(), unixTs: BigInt(Math.floor(Date.now() / 1000)) });
    return { lpEquity: lp.capital + lp.totalLockedMm, lpTotalIm: lp.totalIm, imBps: c.imBps, minMm: c.minMm, refPrice: fd.price > m.markPrice ? fd.price : m.markPrice }; };
  const capLine = (c: AmmEntryCap) => `LP equity $${U(c.lpEquity)}, total initial margin $${U(c.lpTotalIm)} of the $${U(c.lpEquity / AMM_ENTRY_IM_DIV)} cap (${c.lpEquity > 0n ? (c.lpTotalIm * 1000n) / (c.lpEquity / AMM_ENTRY_IM_DIV) : 0n} per mille)`;

  // ================================================================ fixture
  if (cmd === "fixture") {
    const t = mkV("fx"), LOCKUP = 20n, DELAY = 40n, COOLDOWN = 300n, TK = await taker("fx-taker", 10_000_000n);
    await setup(t, { lockup: LOCKUP, delay: DELAY, cooldown: COOLDOWN, base: 3n, decay: 150, maxInv: 200n, maxFill: 50n });
    await firstDeposit(t, 20_000_000n); await crank();
    if (!open(await pfl(TK)).length) await fill("fill.open", t, TK, TRADE_MODE.OPEN, true, 20n);
    let a = await view(t);
    if (a.rc.pendingWithdrawShares === 0n) { await waitSlot(a.rc.lastDepositSlot + LOCKUP + 1n); let f = await fresh(t, [TK]);
      await send("fx.request-half", [...f.ixs, pvRequestWithdraw(PV, { ...base(t), openLegMarkets: f.markets, shares: a.rc.shares / 2n })]);
      f = await fresh(t, [TK]); await send("fx.topup", [...f.ixs, pvDeposit(PV, VA, { ...base(t), openLegMarkets: f.markets, sourceToken: fTok, amount: 1_000_000n })]); }
    const names: [string, PublicKey][] = [["vault", t.vKp.publicKey], ["vaultReceipt", t.rcKp.publicKey], ["vaultPortfolio", t.lpKp.publicKey], ["ctx", t.ctxKp.publicKey], ["btcMarket", MKT]];
    const res = await conn.getMultipleAccountsInfoAndContext(names.map(([, k]) => k), "confirmed");
    const out = { note: "devnet, percolator-lean 9db4c10 PercolatorVault + OracleAmmMatcher on their own stack (scripts/_r10-vaultport-devnet.ts fixture): a 296 B vault with a withdraw delay, a 152 B receipt with a queued request and a later top-up, the vault's portfolio with open inventory, the 1,856 B ctx (slot stride 184: imBps / minMm), its market (IM 1500 / MM 1000, minMm $1); read at one slot",
      slot: String(res.context.slot),
      ids: { percolator: P.toBase58(), percolatorVault: PV.toBase58(), oracleAmmMatcher: AMM.toBase58(), funder: O.toBase58(), vaultAuthority: deriveVaultAuthority(PV, t.vKp.publicKey)[0].toBase58(), vaultLockupSlots: LOCKUP.toString(), vaultWithdrawDelaySlots: DELAY.toString(), ammCooldownSlots: COOLDOWN.toString() },
      keys: Object.fromEntries(names.map(([n, k]) => [n, k.toBase58()])),
      accounts: Object.fromEntries(names.map(([n], i) => [n, { owner: res.value[i]!.owner.toBase58(), data: Buffer.from(res.value[i]!.data).toString("base64") }])) };
    const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "../tests/lean/fixtures/devnet-r10-vault-accounts.json");
    fs.writeFileSync(file, JSON.stringify(out, null, 1) + "\n"); a = await view(t);
    say(`  fixture written: ${file} (slot ${out.slot}); receipt ${a.rc.shares} shares, ${a.rc.pendingWithdrawShares} queued; LP legs [${open(a.lp).map((l) => `${l.sideName} ${l.rawBasis}`).join(", ")}], totalIm $${U(a.lp.totalIm)}, NAV $${U(a.nav)}`);
    return;
  }
  if (cmd !== "run") throw new Error("usage: keys | fixture | run");
  const RUN = process.env.R10_RUN ?? "m", t = mkV(RUN), DELAY = 5n;
  await setup(t, { lockup: 0n, delay: DELAY, cooldown: 0n, base: 2n, decay: 0, maxInv: 1_000_000_000n, maxFill: 1_000_000_000n });
  await firstDeposit(t, 399_000_000n);
  const T1 = await taker(`${RUN}-t1`, 120_000_000n), L = await taker(`${RUN}-l`, 30_000_000n), S = await taker(`${RUN}-s`, 40_000_000n), ALL = [T1, L, S];
  // ---------------------------------------------------------------- 1. InitOracleAmm copies imBps / minMm
  say("\n[1] InitOracleAmm");
  { const c = parseOracleAmmCtx((await acct(conn, t.ctxKp.publicKey))!), x = c.slots[0];
    ok((await acct(conn, t.ctxKp.publicKey))!.length === 1856 && x.imBps === m0.imBps && x.minMm === m0.minMm && x.tradeFeeBps === m0.tradeFeeBps && x.maxInvQty === 1_000_000_000n && x.feedAccount.equals(FEED),
      `ctx ${t.ctxKp.publicKey.toBase58()} is ${ORACLE_AMM_CTX_SIZE} B; slot 0: imBps ${x.imBps} and minMm ${x.minMm} = the market's (${m0.imBps} / ${m0.minMm}) although InitOracleAmm's data carries neither; the fields after them parse at the new stride (maxInvQty ${x.maxInvQty}, feed ${x.feedAccount.toBase58()})`); }
  // a top-up with a slippage floor
  { const a = await view(t); if (a.v.totalDeposited < 400_000_000n) { const f = await fresh(t, ALL); await send("vault.topup", [...f.ixs, pvDeposit(PV, VA, { ...base(t), openLegMarkets: f.markets, sourceToken: fTok, amount: 1_000_000n, minSharesOut: 990_000n })]); } }
  // ---------------------------------------------------------------- 2. the entry cap
  say("\n[2] the entry cap: lp.totalIm + max(ceil(ceil(q x ref / 1e6) x imBps / 1e4), minMm) <= floor(lpEquity / 10)");
  let c = await capOf(t);
  if (c.lpTotalIm === 0n) { const q = ammEntryCapMaxFill(c)!; say(`  flat: ${capLine(c)}; the client's largest admissible fill ${q} units ($${U((q * c.refPrice) / 1_000_000n)} of notional); the utilisation limit alone would admit $${U(2n * c.lpEquity)}`);
    await fill("fill.t1.open-60pct", t, T1, TRADE_MODE.OPEN, true, (q * 6n) / 10n); c = await capOf(t); }
  if ((c.lpEquity / AMM_ENTRY_IM_DIV - c.lpTotalIm) > 3_000_000n) {
    const q = ammEntryCapMaxFill(c)!, over = (q * 103n) / 100n, under = (q * 99n) / 100n;
    say(`  ${capLine(c)}; largest admissible fill now ${q} units`);
    ok(ammEntryCapProblem(c, over)?.code === 609 && ammEntryCapProblem(c, under) === null && ammEntryCapProblem(c, q) === null && ammEntryCapProblem(c, q + 1n + q / 100_000n)?.code === 609, `client: ammEntryCapProblem says 609 for ${over} units (IM ${ammEntryFillIm(c, over)}) and null for ${under} (IM ${ammEntryFillIm(c, under)}); ammEntryCapMaxFill is the boundary`);
    expect(`an inventory-increasing fill of ${over} units (3 % beyond the cap)`, await sim(await trade(t, T1, TRADE_MODE.OPEN, true, over)), 609);
    expect(`an inventory-increasing fill of ${under} units (1 % inside it)`, await sim(await trade(t, T1, TRADE_MODE.OPEN, true, under)), "OK");
    await fill("fill.t1.open-to-the-cap", t, T1, TRADE_MODE.OPEN, true, under); c = await capOf(t);
  }
  { const room = c.lpEquity / AMM_ENTRY_IM_DIV - c.lpTotalIm, mx = ammEntryCapMaxFill(c);
    say(`  at the cap: ${capLine(c)}; room $${U(room)}; the slot's minMm floor $${U(c.minMm)} is charged on every increasing fill`);
    if (room < c.minMm) { ok(mx === 0n && ammEntryCapProblem(c, 1n)?.code === 609, `client: room below the minMm floor -> no increasing fill at all (ammEntryCapMaxFill 0), although the linear margin of 1 unit is ${ammEntryFillIm({ ...c, minMm: 0n }, 1n)}`);
      expect("an inventory-increasing fill of ONE unit with the room below the minMm floor", await sim(await trade(t, T1, TRADE_MODE.OPEN, true, 1n)), 609); }
    const lp = await pfl(t.lpKp.publicKey), ctx = parseOracleAmmCtx((await acct(conn, t.ctxKp.publicKey))!), m = await mkt(), inv = open(lp)[0];
    say(`  the other limits are far: inventory ${inv.rawBasis} of maxInvQty ${ctx.slots[0].maxInvQty}; notional $${U((inv.rawBasis * m.markPrice) / 1_000_000n)} of the utilisation limit $${U((c.lpEquity * ctx.maxUtilBps) / 10_000n)}`); }
  // ---------------------------------------------------------------- 3. reducing fills at the cap; unloads
  say("\n[3] fills that REDUCE the AMM's inventory at the cap; a liquidation-shaped unload");
  { const h = open(await pfl(T1))[0], part = (h.rawBasis * 15n) / 100n;
    expect(`reduce-only: T1 closes ${part} of its long ${h.rawBasis} with the LP at the cap`, await sim(await trade(t, T1, TRADE_MODE.CLOSE, true, part)), "OK");
    if (!open(await pfl(L)).length && !open(await pfl(S)).length) await fill("fill.t1.close-15pct", t, T1, TRADE_MODE.CLOSE, true, part); }
  if (!open(await pfl(L)).length && !open(await pfl(S)).length) {
    // L (a takeover portfolio's shape) ends up LONG while the AMM is short — as after taking over a leg of the cross
    c = await capOf(t); const q = (ammEntryCapMaxFill(c)! * 5n) / 10n;
    await fill("fill.l.open", t, L, TRADE_MODE.OPEN, true, q); c = await capOf(t);
    const m = marketState(MKT.toBase58(), (await acct(conn, MKT))!), lp = await pfl(t.lpKp.publicKey), lpLeg = open(lp)[0], own = open(await pfl(L))[0], ctx = parseOracleAmmCtx((await acct(conn, t.ctxKp.publicKey))!);
    const plan = planUnload({ side: own.side, qty: own.rawBasis, lpSide: lpLeg.side, lpQty: legClosableQty(m, { side: lpLeg.side, rawBasis: lpLeg.rawBasis }), lpRawQty: lpLeg.rawBasis, maxFillQty: ctx.slots[0].maxFillQty, maxInvQty: ctx.slots[0].maxInvQty, markPrice: m.markPrice, slippageBps: 100n, maxFills: 4, imCap: c });
    ok(plan.fills.length === 1 && plan.fills[0].mode === 1 && plan.left === 0n && plan.cappedBy === "", `unload of a LONG ${own.rawBasis} into an AMM that is SHORT ${lpLeg.rawBasis} (${capLine(c)}): planUnload = [${plan.fills.map((f) => `mode ${f.mode} ${f.qty}`).join(", ")}], nothing left — it REDUCES the AMM's inventory, the entry cap does not apply`);
    for (const f of plan.fills) await fill("fill.l.unload", t, L, f.mode, f.takerIsLong, f.qty, f.limitPrice);
    ok(open(await pfl(L)).length === 0, "the unload landed: L is flat");
  }
  // S ends up SHORT while the AMM is short too: unloading it (S buys) INCREASES the AMM's inventory
  if (!open(await pfl(S)).length) { const lpLeg = open(await pfl(t.lpKp.publicKey))[0]; await crank(); await fill("fill.s.open-short", t, S, TRADE_MODE.NETTED, false, (lpLeg.rawBasis * 20n) / 100n); }
  // ---------------------------------------------------------------- 4. the vault: request, timer, 510, a paying withdraw
  say("\n[4] PercolatorVault: request / withdraw with the inventory open");
  { let a = await view(t);
    if (a.rc.pendingWithdrawShares === 0n && a.nav > 300_000_000n) { let f = await fresh(t, ALL);
      await send("vault.request-all", [...f.ixs, pvRequestWithdraw(PV, { ...base(t), openLegMarkets: f.markets, shares: a.rc.shares })]); a = await view(t); f = await fresh(t, ALL);
      ok(a.rc.pendingWithdrawShares === a.rc.shares && a.rc.withdrawUnlockSlot === a.rc.withdrawRequestSlot + DELAY, `RequestWithdrawVault of all ${a.rc.shares} shares: unlock at ${a.rc.withdrawUnlockSlot}, exitCapPayout $${U(a.rc.exitCapPayout)}`);
      if ((await slotNow()) < a.rc.withdrawUnlockSlot) expect("WithdrawVault before the request's timer", await simRaw([...f.ixs, pvWithdraw(PV, VA, { ...base(t), openLegMarkets: f.markets, destToken: fTok, burnShares: 1_000_000n })]), 514);
      await waitSlot(pvWithdrawReadySlot(a.v, a.rc)! + 1n);
      // leave room under the entry cap for about HALF of what S's unload needs
      c = await capOf(t); const s = open(await pfl(S))[0].rawBasis, needS = ammEntryFillIm(c, s), target = AMM_ENTRY_IM_DIV * (c.lpTotalIm + needS / 2n), p = c.lpEquity - target;
      a = await view(t); f = await fresh(t, ALL);
      const burn = (p * a.v.totalShares) / a.nav, leave3 = ((a.nav - 3n * f.lp.totalIm) * a.v.totalShares) / a.nav, mb = vaultMaxBurn(a.v, f.lp, a.rc);
      say(`  NAV $${U(a.nav)}, IM $${U(f.lp.totalIm)}: free excess $${U(pvFreeExcess(f.lp))} (NAV - 5 x IM), vaultMaxBurn ${mb.burn} shares = $${U(mb.payout)}`);
      expect("WithdrawVault that would leave 3 x the initial margin", await sim([...f.ixs, pvWithdraw(PV, VA, { ...base(t), openLegMarkets: f.markets, destToken: fTok, burnShares: leave3 })]), 510);
      const b0 = await bal(), want = pvQueuedPayout(a.v, a.rc, burn, f.lp);
      await send("vault.withdraw", [...f.ixs, pvWithdraw(PV, VA, { ...base(t), openLegMarkets: f.markets, destToken: fTok, burnShares: burn })]);
      const got = (await bal()) - b0; ok(got > 0n && got <= want + 5000n && got + 5000n >= want, `a paying WithdrawVault of ${burn} shares: $${U(got)} (pvQueuedPayout $${U(want)}; live $${U(pvWithdrawPayout(burn, a.v.totalShares, f.lp))})`);
    }
  }
  // ---------------------------------------------------------------- 5. an unload that INCREASES the AMM's inventory
  say("\n[5] an unload that increases the AMM's inventory, near the cap");
  { const own = open(await pfl(S))[0];
    if (own && process.env.R10_FROM !== "6") { c = await capOf(t);
      const m = marketState(MKT.toBase58(), (await acct(conn, MKT))!), lp = await pfl(t.lpKp.publicKey), lpLeg = open(lp)[0], ctx = parseOracleAmmCtx((await acct(conn, t.ctxKp.publicKey))!);
      const args = { side: own.side, qty: own.rawBasis, lpSide: lpLeg.side, lpQty: legClosableQty(m, { side: lpLeg.side, rawBasis: lpLeg.rawBasis }), lpRawQty: lpLeg.rawBasis, maxFillQty: ctx.slots[0].maxFillQty, maxInvQty: ctx.slots[0].maxInvQty, markPrice: m.markPrice, slippageBps: 100n, maxFills: 4,
        util: { lpEquity: c.lpEquity, maxUtilBps: ctx.maxUtilBps, allowedCount: ctx.allowedCount, refPrice: c.refPrice } };
      const blind = planUnload(args), plan = planUnload({ ...args, imCap: { ...c, lpEquity: (c.lpEquity * 9_970n) / 10_000n } });
      say(`  S is SHORT ${own.rawBasis}, the AMM SHORT ${lpLeg.rawBasis}; ${capLine(c)}. Without the entry cap planUnload would send [${blind.fills.map((f) => `mode ${f.mode} ${f.qty}`).join(", ")}]; with it [${plan.fills.map((f) => `mode ${f.mode} ${f.qty}`).join(", ")}], ${plan.left} left, cappedBy "${plan.cappedBy}"`);
      ok(blind.fills.length === 1 && blind.fills[0].qty === own.rawBasis && plan.fills.length === 1 && plan.fills[0].mode === 4 && plan.fills[0].qty < own.rawBasis && plan.left > 0n && plan.cappedBy === "initialMargin", `planUnload with imCap cuts the mode-4 fill to the entry cap: ${plan.note}`);
      const fb = blind.fills[0], fp = plan.fills[0];
      expect(`the uncut unload (mode 4, ${fb.qty} units)`, await sim(await trade(t, S, fb.mode, fb.takerIsLong, fb.qty, fb.limitPrice)), 609);
      const sp = await sim(await trade(t, S, fp.mode, fp.takerIsLong, fp.qty, fp.limitPrice)); expect(`the cut unload (mode 4, ${fp.qty} units)`, sp, "OK");
      if (sp.ok) { await fill("fill.s.unload-cut", t, S, fp.mode, fp.takerIsLong, fp.qty, fp.limitPrice); const after = open(await pfl(S))[0]; ok((after?.rawBasis ?? 0n) === own.rawBasis - fp.qty, `the cut unload landed: S short ${own.rawBasis} -> ${after?.rawBasis ?? 0n}; ${capLine(await capOf(t))}`); }
    }
  }
  // ---------------------------------------------------------------- 6. below the exit gate: a zero-payout burn
  say("\n[6] the exit gate (totalIm <= NAV / 5 after a PAYING withdraw) and a zero-payout burn");
  { let a = await view(t), f = await fresh(t, ALL);
    if (pvFreeExcess(f.lp) > 2_000_000n) { const mb = vaultMaxBurn(a.v, f.lp, a.rc);
      for (const bps of [9_999n, 9_990n, 9_950n]) { f = await fresh(t, ALL); const burn = (vaultMaxBurn(a.v, f.lp, a.rc).burn * bps) / 10_000n; try { await send(`vault.withdraw-max-${bps}`, [...f.ixs, pvWithdraw(PV, VA, { ...base(t), openLegMarkets: f.markets, destToken: fTok, burnShares: burn })]); break; } catch (e) { say(`    (${bps} bps of vaultMaxBurn ${mb.burn}: refused, the mark moved)`); } }
    }
    let below = false;
    for (let i = 0; i < 70 && !below; i++) { await crank(); f = await fresh(t, ALL); if (f.ixs.length) await sendTx(conn, funder, f.ixs, [], 400_000).catch(() => undefined); const x = await view(t); below = x.lp.totalIm > x.nav / 5n && pvQueuedPayout(x.v, x.rc, 1n, x.lp) === 0n; if (!below) await sleep(5000); }
    a = await view(t); f = await fresh(t, ALL);
    say(`  NAV $${U(a.nav)}, IM $${U(f.lp.totalIm)}, NAV / 5 = $${U(a.nav / 5n)}: ${below ? "BELOW the exit gate, share price below 1 (the mark moved against the LP after the maximal withdraw)" : "still at / above the gate"}; totalShares ${a.v.totalShares}, queued ${a.rc.pendingWithdrawShares}`);
    if (below) {
      const one = pvQueuedPayout(a.v, a.rc, 1n, f.lp), big = 200_000n, bigPay = pvQueuedPayout(a.v, a.rc, big, f.lp);
      ok(one === 0n && bigPay > 0n && pvFreeExcess(f.lp) === 0n && vaultMaxBurn(a.v, f.lp, a.rc).burn === 0n, `client: a burn of 1 share pays ${one}, of ${big} shares $${U(bigPay)}; free excess 0, vaultMaxBurn offers nothing`);
      expect(`WithdrawVault of ${big} shares (payout > 0) below the gate`, await sim([...f.ixs, pvWithdraw(PV, VA, { ...base(t), openLegMarkets: f.markets, destToken: fTok, burnShares: big })]), 510);
      expect("WithdrawVault of ONE share (payout 0) below the gate: the 9db4c10 exemption — the share is burned for nothing [simulated only]", await sim([...f.ixs, pvWithdraw(PV, VA, { ...base(t), openLegMarkets: f.markets, destToken: fTok, burnShares: 1n })]), "OK");
      expect("a reduce-only fill below the gate", await sim(await trade(t, T1, TRADE_MODE.CLOSE, true, 100n)), "OK");
      expect("an inventory-increasing fill of 1 unit below the gate", await sim(await trade(t, T1, TRADE_MODE.OPEN, true, 1n)), 609);
    } else say("  NOT PROVEN on chain in this run: the mark did not move against the LP within the polling window");
    // a cancel clears the queue
    if (process.env.R10_CANCEL === "1") { await send("vault.cancel", [pvCancelWithdraw(PV, { vault: t.vKp.publicKey, receipt: t.rcKp.publicKey, owner: O })]); }
  }
  say(`conservation: ${(await conservation(conn, P, DEX)).line}`);
  say(bad ? `${bad} CHECK(S) FAILED` : "all checks passed");
  if (bad) process.exitCode = 1;
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1800)); process.exit(1); });
