/** DEVNET ONLY. The f09ce3f PercolatorVault (296 B / 152 B receipts, withdraw queue) and OracleAmmMatcher (1,792 B ctx,
 *  exit cooldown) driven with THIS client's builders, at fresh program ids bound to the percolator / Dex / markets of
 *  the devnet mirror (lean-devnet/9f41737/manifest-r8-mirror.json; core and adapter are unchanged since 2bb0aa2).
 *    keys   the two program keypairs (0600) in R9V_KEY_DIR; deploy them with `solana program deploy --program-id`
 *    run    ctx (cooldown 300) + vault (lockup 20, withdraw delay 40) + deposit with minSharesOut + a fill, the queue
 *           (512 / 515 / 514 / 513, partial queued withdraw, cancel), the fixture tests/lean/fixtures/
 *           devnet-r9-vault-accounts.json, a request made BEFORE the inventory is closed (the cap), the calm-drift
 *           state of issue #56 finding 1, the full withdraw; then RequestAmmExit / CancelAmmExit: impossible for the
 *           vault's ctx, real on a second ctx whose LP portfolio a wallet owns
 *  Env: R9_MANIFEST, SOLANA_RPC_URL, R9V_KEY_DIR. */
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { Keypair, PublicKey, SystemProgram, Transaction, ComputeBudgetProgram, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, createInitializeAccount3Instruction, mintTo } from "@solana/spl-token";
import {
  assertCluster, deriveDexVault, maskSecrets, refreshLeg, initPortfolio, depositCollateral, setPortfolioMatcher, oracleAmmInit, oracleAmmQuoteIx, oracleAmmRequestExit, oracleAmmCancelExit, oracleAmmTradeFresh,
  parseMarket, parsePortfolio, parseOracleAmmCtx, parsePvVault, parsePvReceipt, pvInitVault, pvSetVaultMatcher, pvDeposit, pvWithdraw, pvRequestWithdraw, pvCancelWithdraw, pvWithdrawPayout, pvQueuedPayout, pvWithdrawProblem,
  pvRequestProblem, pvWithdrawReadySlot, vaultMaxBurn, deriveVaultAuthority, vaultFeeTokProblems, setVaultMatcherProblems, matcherBandBps,
  PV_VAULT_SIZE, PV_RECEIPT_SIZE, ORACLE_AMM_CTX_SIZE, PORTFOLIO_SIZE, FEED_TYPE, SIDE, TRADE_MODE, type Portfolio, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, keypairFile, conservation, simulate, sleep, pythCranker, type SimResult } from "./_lean-lib.js";

const cmd = process.argv[2], KEY_DIR = process.env.R9V_KEY_DIR!;
const key = (n: string) => keypairFile(`${KEY_DIR}/${n}.json`, true).kp;
if (cmd === "keys") { fs.mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 }); for (const p of ["percolator_vault", "oracle_amm_matcher"]) console.log(`${p} ${key(`${p}-keypair`).publicKey.toBase58()}`); process.exit(0); }
const mani = readManifest(process.env.R9_MANIFEST!);
if (!String(mani.cluster).startsWith("devnet")) throw new Error("devnet manifests only");
const conn = makeConn(process.env.SOLANA_RPC_URL!), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const PV = key("percolator_vault-keypair").publicKey, AMM = key("oracle_amm_matcher-keypair").publicKey;
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] }, fTok = getAssociatedTokenAddressSync(MINT, O);
const SYMS = ["BTC", "ETH"], mkt = (s: string) => new PublicKey(mani.markets[s].market), BTC = mkt("BTC");
const LOCKUP = 20n, DELAY = 40n, COOLDOWN = 300n;
const say = (l: string) => console.log(maskSecrets(l));
let bad = 0;
const ok = (c: boolean, l: string) => { if (!c) bad++; say(`  ${c ? "OK  " : "FAIL"} ${l}`); };
const pfl = async (k: PublicKey) => parsePortfolio((await acct(conn, k))!);
const open = (p: Portfolio) => p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
const bal = () => conn.getTokenAccountBalance(fTok).then((b) => BigInt(b.value.amount));
const rent = (n: number) => conn.getMinimumBalanceForRentExemption(n);
const slotNow = async () => BigInt(await conn.getSlot("confirmed"));
const waitSlot = async (s: bigint) => { for (;;) { const c = await slotNow(); if (c >= s) return c; await sleep(Math.min(15_000, Number(s - c) * 350 + 400)); } };
const send = async (what: string, ixs: TransactionInstruction[], signers: Keypair[] = []) => { await assertCluster(conn, "devnet"); const s = await sendTx(conn, funder, ixs, signers, 900_000); say(`    tx ${what}: ${s}`); return s; };
async function crank() { for (const s of SYMS) { const e = mani.pythOracle.markets[s];
  await pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(mani.markets[s].adapterCfg), percolator: P, market: mkt(s), feedId: e.feedId, symbol: s, shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "r9n", log: () => undefined }).crank().catch(() => undefined); } }
const sim = async (ixs: TransactionInstruction[]): Promise<SimResult> => { let s = await simulate(conn, O, ixs); if (!s.ok && (s.code === 106 || s.code === 300 || s.code === 122)) { await crank(); s = await simulate(conn, O, ixs); } return s; };
const expectSim = async (what: string, ixs: TransactionInstruction[], want: number | "OK" | string) => { const s = await sim(ixs);
  ok(want === "OK" ? s.ok : typeof want === "number" ? s.code === want : s.name.includes(want), `${what}: simulates ${s.ok ? "OK" : s.name}${want === "OK" || s.ok ? "" : ""} (expected ${want})`); return s; };
const ammSpec = (lp: PublicKey, ctx: PublicKey, cooldownSlots: bigint) => oracleAmmInit(AMM, { ctx, percolator: P, lpPortfolio: lp, baseSpreadBps: 3n, reduceSpreadBps: 3n, maxSkewBps: 1n, impactBps: 2n, confMultBps: 10_000n, maxUtilBps: 20_000n,
  crossBetaBps: 1, toxicFlowMaxBps: 3, basisSurchargeBps: 2500, quadImpactBps: 0, volMultBps: 5000, ewmaDecaySlots: 150, paused: false, cooldownSlots,
  markets: SYMS.map((s) => ({ marketId: BigInt(mani.markets[s].marketId), feed: new PublicKey(mani.pythOracle.markets[s].priceFeedAccount), feedType: FEED_TYPE.PYTH_V2, feedId: Buffer.from(mani.pythOracle.markets[s].feedId, "hex"), corrGroup: 1,
    market: mkt(s), adapterCfg: new PublicKey(mani.markets[s].adapterCfg), maxInvQty: s === "BTC" ? 200n : 6000n, maxFillQty: s === "BTC" ? 50n : 1500n, maxFeedAge: 300n, maxConfBps: 50n })) });
const trade = async (ctx: PublicKey, lp: PublicKey, taker: PublicKey, mode: number, long: boolean, qty: bigint) => { const m = parseMarket((await acct(conn, BTC))!);
  return oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: taker, taker: O, lpPortfolio: lp, matcherProgram: AMM, matcherCtx: ctx, leg: { market: BTC, mode, takerIsLong: long, maxQty: qty, limitPrice: mode === TRADE_MODE.CLOSE ? (long ? 1n : m.markPrice * 2n) : long ? (m.markPrice * 10_100n) / 10_000n : (m.markPrice * 9_900n) / 10_000n } }); };
const fill = async (what: string, ctx: PublicKey, lp: PublicKey, taker: PublicKey, mode: number, long: boolean, qty: bigint) => { for (let i = 0; ; i++) { try { return await send(what, await trade(ctx, lp, taker, mode, long, qty)); } catch (e) { if (i >= 4) throw e; await crank(); await sleep(1200); } } };
const newPortfolio = async (name: string, usd: bigint) => { const kp = key(name); if (!(await acct(conn, kp.publicKey))) await send(`pfl.${name}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rent(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
  initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: O }), depositCollateral(P, VA, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount: usd })], [kp]); return kp.publicKey; };

(async () => {
  await assertCluster(conn, "devnet");
  if (cmd !== "run") throw new Error("usage: keys | run");
  const RUN = process.env.R9V_RUN ?? "a";
  say(`[run ${RUN}] slot ${await slotNow()}; vault program ${PV.toBase58()}, matcher program ${AMM.toBase58()} (f09ce3f) on percolator ${P.toBase58()} / dex ${DEX.toBase58()}`);
  if ((await bal()) < 80_000_000n) await mintTo(conn, funder, MINT, fTok, funder, 300_000_000n);
  const vKp = key(`${RUN}-vault-state`), lpKp = key(`${RUN}-vault-portfolio`), feeKp = key(`${RUN}-vault-feetok`), ctxKp = key(`${RUN}-ctx`), rcKp = key(`${RUN}-receipt`);
  const VAULT = vKp.publicKey, LP = lpKp.publicKey, CTX = ctxKp.publicKey, RC = rcKp.publicKey, [AUTH] = deriveVaultAuthority(PV, VAULT);
  const TAKER = await newPortfolio(`${RUN}-taker`, 10_000_000n);
  // ---------------------------------------------------------------- ctx + vault
  if (!(await acct(conn, CTX))) await send("ctx.init", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: CTX, lamports: await rent(ORACLE_AMM_CTX_SIZE), space: ORACLE_AMM_CTX_SIZE, programId: AMM }), ammSpec(LP, CTX, COOLDOWN)], [ctxKp]);
  { const c = parseOracleAmmCtx((await acct(conn, CTX))!);
    ok(c.cooldownSlots === COOLDOWN && c.startSlot > 0n && c.lastRewardSlot === c.startSlot && c.exitRequestSlot === 0n && c.exitUnlockSlot === 0n && c.minEquity === 0n && c.slots.length === 2 && c.slots[0].maxInvQty === 200n && c.lpPfl!.equals(LP),
      `InitOracleAmm with the trailing cooldownSlots: ${ORACLE_AMM_CTX_SIZE} B ctx ${CTX.toBase58()}, cooldown ${c.cooldownSlots}, startSlot ${c.startSlot}, minEquity ${c.minEquity} (the LP portfolio did not exist yet), slots parsed at the new base`); }
  if (!(await acct(conn, VAULT))) {
    ok(setVaultMatcherProblems(parseOracleAmmCtx((await acct(conn, CTX))!), LP, false).length === 0, "the ctx is pinned to the vault's future portfolio");
    await send("vault.init+bind", [
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: VAULT, lamports: await rent(PV_VAULT_SIZE), space: PV_VAULT_SIZE, programId: PV }),
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: LP, lamports: await rent(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: feeKp.publicKey, lamports: await rent(165), space: 165, programId: TOKEN_PROGRAM_ID }),
      createInitializeAccount3Instruction(feeKp.publicKey, MINT, AUTH),
      pvInitVault(PV, { vault: VAULT, payer: O, dex: DEX, vaultPortfolio: LP, vaultFeeTok: feeKp.publicKey, percolatorProgram: P, matcherProgram: AMM, lockupSlots: LOCKUP, depositCap: 0n, minDeposit: 1_000_000n, allowedMarketIds: SYMS.map((s) => BigInt(mani.markets[s].marketId)), withdrawDelaySlots: DELAY }),
      pvSetVaultMatcher(PV, { vault: VAULT, payer: O, vaultPortfolio: LP, percolatorProgram: P, matcherCtx: CTX })], [vKp, lpKp, feeKp]);
  }
  const base = { vault: VAULT, receipt: RC, owner: O, vaultPortfolio: LP, percolatorProgram: P };
  const view = async () => { const v = parsePvVault((await acct(conn, VAULT))!), rb = await acct(conn, RC), rc = rb && rb.readUInt32LE(0) !== 0 ? (() => { try { return parsePvReceipt(rb); } catch { return null; } })() : null, lp = await pfl(LP); return { v, rc, lp, nav: lp.capital + lp.totalLockedMm }; };
  /** counterparties first, then the vault's own legs; the open legs' markets for the vault op */
  const fresh = async () => { const ixs: TransactionInstruction[] = []; for (const l of open(await pfl(TAKER))) ixs.push(refreshLeg(P, { dex: DEX, market: l.market, portfolio: TAKER }));
    const lp = await pfl(LP), markets = open(lp).map((l) => l.market); for (const m of markets) ixs.push(refreshLeg(P, { dex: DEX, market: m, portfolio: LP })); return { ixs, lp, markets }; };
  { const a = await view(), lp = a.lp;
    ok(a.v.withdrawDelaySlots === DELAY && a.v.lockupSlots === LOCKUP && a.v.totalDeposited >= 0n && a.v.totalTakeoverCount === 0n && lp.owner.equals(AUTH) && lp.matcherCtx.equals(CTX) && vaultFeeTokProblems((await acct(conn, feeKp.publicKey))!, { mint: MINT, authority: AUTH }).length === 0,
      `InitVault with the trailing withdrawDelaySlots + SetVaultMatcher: ${PV_VAULT_SIZE} B vault ${VAULT.toBase58()}, lockup ${a.v.lockupSlots}, withdraw delay ${a.v.withdrawDelaySlots}; its PDA ${AUTH.toBase58()} owns the LP portfolio, bound to the ctx`); }
  // ---------------------------------------------------------------- deposit (minSharesOut), a fill
  if (!(await view()).rc) {
    const mk = async (minOut: bigint) => [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: RC, lamports: await rent(PV_RECEIPT_SIZE), space: PV_RECEIPT_SIZE, programId: PV }), pvDeposit(PV, VA, { ...base, sourceToken: fTok, amount: 20_000_000n, receiptSigner: true, minSharesOut: minOut })];
    await expectSim("first DepositVault $20 with minSharesOut = 20,000,000 (it mints 19,999,000)", await mk(20_000_000n), 511);
    await send("vault.deposit", await mk(19_999_000n), [rcKp]);
  }
  { const a = await view(), rc = a.rc!;
    ok(rc.shares === 19_999_000n && rc.minShares === rc.shares && rc.startSlot === rc.lastDepositSlot && rc.lastAccrualSlot === rc.lastDepositSlot && rc.cumShareSlots === 0n && rc.pendingWithdrawShares === 0n && a.v.totalDeposited === 20_000_000n && a.v.totalShares === 20_000_000n,
      `DepositVault on a fresh ${PV_RECEIPT_SIZE} B receipt ${RC.toBase58()}: ${rc.shares} shares, minShares ${rc.minShares}, startSlot ${rc.startSlot}; vault totalDeposited $${U(a.v.totalDeposited)}`); }
  await crank();
  if (!open(await pfl(TAKER)).length) await fill("fill.open", CTX, LP, TAKER, TRADE_MODE.OPEN, true, 20n);
  { const c = parseOracleAmmCtx((await acct(conn, CTX))!), lp = await pfl(LP);
    ok(open(lp).length === 1 && c.minEquity > 0n && c.minEquity <= 20_000_000n, `a taker bought 20 BTC units from the vault's ctx: LP legs [${open(lp).map((l) => `${l.sideName} ${l.rawBasis}`).join(", ")}], ctx minEquity $${U(c.minEquity)}, fills counted so far ${c.totalFillCount} (a fill is counted by the NEXT quote that sees the inventory change)`); }
  // ---------------------------------------------------------------- the queue
  { let a = await view(), rc = a.rc!;
    if (rc.pendingWithdrawShares === 0n && rc.shares === 19_999_000n) {
      await waitSlot(rc.lastDepositSlot + LOCKUP + 1n);
      let f = await fresh();
      ok(pvWithdrawProblem(a.v, rc, 1_000_000n, await slotNow())?.code === 512 && pvWithdrawReadySlot(a.v, rc) === null, "client: a withdraw needs a request first (pvWithdrawProblem 512, pvWithdrawReadySlot null)");
      await expectSim("WithdrawVault with nothing queued", [...f.ixs, pvWithdraw(PV, VA, { ...base, openLegMarkets: f.markets, destToken: fTok, burnShares: 1_000_000n })], 512);
      const half = rc.shares / 2n; f = await fresh();
      await send("vault.request-half", [...f.ixs, pvRequestWithdraw(PV, { ...base, openLegMarkets: f.markets, shares: half })]);
      a = await view(); rc = a.rc!;
      const capNow = pvWithdrawPayout(half, a.v.totalShares, a.lp);
      ok(rc.pendingWithdrawShares === half && rc.withdrawUnlockSlot === rc.withdrawRequestSlot + DELAY && rc.exitCapPayout > 0n && rc.exitCapPayout <= capNow + 2000n && rc.exitCapPayout + 2000n >= capNow && rc.shares === 19_999_000n,
        `RequestWithdrawVault(${half}): queued ${rc.pendingWithdrawShares}, requested at ${rc.withdrawRequestSlot}, unlocks at ${rc.withdrawUnlockSlot}, exitCapPayout $${U(rc.exitCapPayout)} (NAV share now $${U(capNow)}); shares unchanged ${rc.shares}`);
      f = await fresh();
      ok(pvRequestProblem(a.v, rc, 1n)?.code === 515, "client: pvRequestProblem 515 while a request is queued");
      await expectSim("a second RequestWithdrawVault", [...f.ixs, pvRequestWithdraw(PV, { ...base, openLegMarkets: f.markets, shares: 1n })], 515);
      await expectSim("WithdrawVault before the request's timer", [...f.ixs, pvWithdraw(PV, VA, { ...base, openLegMarkets: f.markets, destToken: fTok, burnShares: half })], 514);
      ok(pvWithdrawProblem(a.v, rc, half, await slotNow())?.code === 514 && pvWithdrawReadySlot(a.v, rc) === rc.withdrawUnlockSlot, `client: pvWithdrawProblem 514, ready at slot ${pvWithdrawReadySlot(a.v, rc)}`);
      // a top-up keeps the queue and restarts the lockup
      f = await fresh();
      await send("vault.topup", [...f.ixs, pvDeposit(PV, VA, { ...base, openLegMarkets: f.markets, sourceToken: fTok, amount: 1_000_000n })]);
      const b = await view();
      ok(b.rc!.pendingWithdrawShares === half && b.rc!.exitCapPayout === rc.exitCapPayout && b.rc!.shares > rc.shares && b.rc!.lastDepositSlot > rc.lastDepositSlot && b.rc!.startSlot === b.rc!.lastDepositSlot && b.rc!.minShares === rc.shares && b.rc!.cumShareSlots > 0n,
        `a top-up of $1: shares ${rc.shares} -> ${b.rc!.shares}, the queued request is untouched, lastDepositSlot = startSlot = ${b.rc!.startSlot} (the lockup restarts), minShares stays ${b.rc!.minShares}, cumShareSlots ${b.rc!.cumShareSlots} (only the ${rc.shares - half} unqueued shares earn)`);
    }
    // ---- fixture: vault + queued receipt + LP portfolio with open inventory + ctx, read in one call
    a = await view();
    if (a.rc && a.rc.pendingWithdrawShares > 0n && a.rc.shares > 19_999_000n && process.env.R9V_FIXTURE !== "0") {
      const names: [string, PublicKey][] = [["vault", VAULT], ["vaultReceipt", RC], ["vaultPortfolio", LP], ["ctx", CTX], ["btcMarket", BTC]];
      const res = await conn.getMultipleAccountsInfoAndContext(names.map(([, k]) => k), "confirmed");
      const out = { note: "devnet, percolator-lean f09ce3f PercolatorVault + OracleAmmMatcher at fresh program ids on the 9f41737 mirror's percolator / Dex / markets (scripts/_r9-vault-newabi-devnet.ts): a 296 B vault with a withdraw delay, a 152 B receipt with a queued request, the vault's portfolio with open inventory, the 1,792 B ctx; read at one slot",
        slot: String(res.context.slot),
        ids: { percolator: P.toBase58(), percolatorVault: PV.toBase58(), oracleAmmMatcher: AMM.toBase58(), funder: O.toBase58(), vaultAuthority: AUTH.toBase58(), vaultLockupSlots: LOCKUP.toString(), vaultWithdrawDelaySlots: DELAY.toString(), ammCooldownSlots: COOLDOWN.toString() },
        keys: Object.fromEntries(names.map(([n, k]) => [n, k.toBase58()])),
        accounts: Object.fromEntries(names.map(([n], i) => [n, { owner: res.value[i]!.owner.toBase58(), data: Buffer.from(res.value[i]!.data).toString("base64") }])) };
      const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "../tests/lean/fixtures/devnet-r9-vault-accounts.json");
      fs.writeFileSync(file, JSON.stringify(out, null, 1) + "\n"); say(`  fixture written: ${file} (slot ${out.slot})`);
    }
    if (a.rc && a.rc.pendingWithdrawShares > 0n && a.rc.pendingWithdrawShares < 15_000_000n) {
      rc = a.rc; const ready = pvWithdrawReadySlot(a.v, rc)!;
      say(`  waiting for slot ${ready} (the request's timer and the restarted lockup) …`); await waitSlot(ready + 1n);
      let f = await fresh();
      await expectSim("WithdrawVault of more than the queued shares", [...f.ixs, pvWithdraw(PV, VA, { ...base, openLegMarkets: f.markets, destToken: fTok, burnShares: rc.pendingWithdrawShares + 1n })], 513);
      const part = rc.pendingWithdrawShares / 2n, b0 = await bal(); f = await fresh();
      const want = pvQueuedPayout(a.v, rc, part, f.lp), mb = vaultMaxBurn(a.v, f.lp, rc);
      const sig = await send("vault.withdraw-queued-part", [...f.ixs, pvWithdraw(PV, VA, { ...base, openLegMarkets: f.markets, destToken: fTok, burnShares: part })]);
      const got = (await bal()) - b0, b = await view();
      ok(got > 0n && got <= want + 2000n && got + 2000n >= want && b.rc!.shares === rc.shares - part && b.rc!.pendingWithdrawShares === rc.pendingWithdrawShares - part && b.rc!.exitCapPayout < rc.exitCapPayout && b.v.totalShares === a.v.totalShares - part && mb.burn >= part && mb.burn <= rc.pendingWithdrawShares,
        `matured: WithdrawVault of ${part} queued shares paid $${U(got)} (pvQueuedPayout at the read before: $${U(want)}; live $${U(pvWithdrawPayout(part, a.v.totalShares, f.lp))}); queued ${rc.pendingWithdrawShares} -> ${b.rc!.pendingWithdrawShares}, cap $${U(rc.exitCapPayout)} -> $${U(b.rc!.exitCapPayout)}; vaultMaxBurn offered ${mb.burn} (${sig})`);
      await send("vault.cancel", [pvCancelWithdraw(PV, { vault: VAULT, receipt: RC, owner: O })]);
      const c = await view(); f = await fresh();
      ok(c.rc!.pendingWithdrawShares === 0n && c.rc!.withdrawUnlockSlot === 0n && c.rc!.exitCapPayout === 0n && c.rc!.withdrawRequestSlot === 0n && c.rc!.startSlot > b.rc!.startSlot, `CancelWithdrawVault: the queue is empty, startSlot ${b.rc!.startSlot} -> ${c.rc!.startSlot}`);
      await expectSim("WithdrawVault after the cancel", [...f.ixs, pvWithdraw(PV, VA, { ...base, openLegMarkets: f.markets, destToken: fTok, burnShares: 1_000_000n })], 512);
    }
  }
  // ---------------------------------------------------------------- a request made BEFORE the inventory is closed, #56 finding 1, the full withdraw
  { let a = await view();
    if (a.rc && a.rc.pendingWithdrawShares === 0n) { const f = await fresh();
      await send("vault.request-all", [...f.ixs, pvRequestWithdraw(PV, { ...base, openLegMarkets: f.markets, shares: a.rc.shares })]); a = await view();
      say(`  RequestWithdrawVault of ALL ${a.rc!.shares} shares with the inventory still OPEN: exitCapPayout $${U(a.rc!.exitCapPayout)}, unlocks at ${a.rc!.withdrawUnlockSlot}`); }
    if (a.rc && open(a.lp).length) {
      await crank(); const t = open(await pfl(TAKER))[0];
      await fill("fill.close", CTX, LP, TAKER, TRADE_MODE.CLOSE, t.side === SIDE.LONG, t.rawBasis);
      // a direct, permissionless quote: the ctx sees the flat inventory and stores it; from here on a flat ctx writes nothing
      await crank(); const c0 = parseOracleAmmCtx((await acct(conn, CTX))!), m = parseMarket((await acct(conn, BTC))!);
      const q = () => oracleAmmQuoteIx(AMM, { ctx: CTX, feed: c0.slots[0].feedAccount, lpPortfolio: LP, seq: 7n, offer: { mode: 0, takerIsLong: true, marketId: m.marketId, maxQty: 10n, markPrice: m.markPrice, maxMoveBps: matcherBandBps(m) } });
      await send("ctx.direct-quote", [q()]);
      const c1 = parseOracleAmmCtx((await acct(conn, CTX))!), s1 = c1.slots[0];
      ok(c1.totalFillCount >= 2n && c1.totalVolumeQty >= 40n && c1.cumActiveSlots > 0n && s1.lastAmmInv === 0n && s1.lastQuoteSlot > 0n,
        `the taker closed against the ctx; reward counters: ${c1.totalFillCount} fills, ${c1.totalVolumeQty} qty, $${U(c1.totalVolumeNotional)} notional, ${c1.cumActiveSlots} active slots, minEquity $${U(c1.minEquity)}; slot state: lastAmmInv ${s1.lastAmmInv}, lastFeedPrice ${s1.lastFeedPrice}, lastQuoteSlot ${s1.lastQuoteSlot}`);
      // issue #56 finding 1: flat LP, prevSlot != 0, nothing writes lastFeedPrice any more; wait > ewmaDecaySlots
      const until = s1.lastQuoteSlot + 2n * c1.ewmaDecaySlots + 20n; say(`  #56-1: the LP is flat; waiting for slot ${until} (2 x ewmaDecaySlots after the last state write) …`); await waitSlot(until); await crank();
      const m2 = parseMarket((await acct(conn, BTC))!), probe = oracleAmmQuoteIx(AMM, { ctx: CTX, feed: c0.slots[0].feedAccount, lpPortfolio: LP, seq: 8n, offer: { mode: 0, takerIsLong: true, marketId: m.marketId, maxQty: 10n, markPrice: m2.markPrice, maxMoveBps: matcherBandBps(m2) } });
      const tx = new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), probe);
      const r = (await conn.simulateTransaction(tx, undefined, [CTX])).value, post = r.accounts?.[0] ? parseOracleAmmCtx(Buffer.from(r.accounts[0].data[0], "base64")) : null;
      const c2 = parseOracleAmmCtx((await acct(conn, CTX))!), s2 = c2.slots[0];
      const drift = s2.lastFeedPrice > 0n ? (((m2.markPrice > s2.lastFeedPrice ? m2.markPrice - s2.lastFeedPrice : s2.lastFeedPrice - m2.markPrice) * 1_000_000n) / s2.lastFeedPrice) : 0n;
      const edge = post && post.lastQuote.execPrice > 0n ? ((post.lastQuote.execPrice - m2.markPrice) * 1_000_000n) / m2.markPrice : null;
      ok(!r.err && s2.lastFeedPrice === s1.lastFeedPrice && s2.lastQuoteSlot === s1.lastQuoteSlot,
        `#56-1 state reproduced: ${(await slotNow()) - s1.lastQuoteSlot} slots later lastFeedPrice is still ${s2.lastFeedPrice} (mark now ${m2.markPrice}: ${Number(drift) / 100} bps away) and no quote can update it; an opening quote inside the core's band of ${matcherBandBps(m2)} bps simulates ${r.err ? JSON.stringify(r.err) : "OK"}: ask ${post?.lastQuote.execPrice} = mark + ${edge === null ? "?" : Number(edge) / 100} bps (worst case with these parameters: base 3 + cross 1 + impact 2 + vol pad <= toxicFlowMaxBps 3 + toxic 3 + fee 2 = 14 bps + conf + basis)`);
      await fill("fill.open-after-calm", CTX, LP, TAKER, TRADE_MODE.OPEN, true, 10n);
      const t2 = open(await pfl(TAKER))[0]; await fill("fill.close-after-calm", CTX, LP, TAKER, TRADE_MODE.CLOSE, t2.side === SIDE.LONG, t2.rawBasis);
      ok(open(await pfl(LP)).length === 0, "a real opening fill + its close went through after the calm period: the vault's ctx is not bricked with these parameters; the LP is flat again");
    }
    // realise what is pending on flat slots (a withdrawal forfeits it), then the full withdraw
    for (const k of [TAKER, LP]) for (let i = 0; i < 3; i++) { const pend = (await pfl(k)).legs.filter((l) => l.side === SIDE.FLAT && l.posPnl > 0n); if (!pend.length) break; await send("realize", pend.map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: k }))); }
    a = await view();
    if (a.rc) { const rc = a.rc, ready = pvWithdrawReadySlot(a.v, rc)!; await waitSlot(ready + 1n);
      const live = pvWithdrawPayout(rc.shares, a.v.totalShares, a.lp), want = pvQueuedPayout(a.v, rc, rc.shares, a.lp), b0 = await bal();
      ok(pvWithdrawProblem(a.v, rc, rc.shares, await slotNow()) === null && vaultMaxBurn(a.v, a.lp, rc).burn === rc.shares, `client: the full burn passes every gate now (vaultMaxBurn = all ${rc.shares} shares)`);
      const sig = await send("vault.withdraw-all", [pvWithdraw(PV, VA, { ...base, destToken: fTok, burnShares: rc.shares })]);
      const got = (await bal()) - b0, c = await view(), gone = await conn.getAccountInfo(RC, "confirmed");
      ok(got === want && want <= live && !gone, `WithdrawVault of ALL ${rc.shares} shares paid $${U(got)} = min(live $${U(live)}, the request's cap $${U(rc.exitCapPayout)}); the receipt is closed (rent back); the vault keeps $${U(c.nav)} for ${c.v.totalShares} dead shares — $${U(live - got)} of it is OURS, left behind because the request was made before the inventory was closed (${sig})`);
    }
  }
  // ---------------------------------------------------------------- RequestAmmExit / CancelAmmExit
  { const exit = (lpOwner: PublicKey) => oracleAmmRequestExit(AMM, { ctx: CTX, lpPortfolio: LP, lpOwner });
    const noSig = exit(AUTH); noSig.keys[2].isSigner = false;
    await expectSim("vault ctx: RequestAmmExit signed by our wallet", [exit(O)], 111);
    await expectSim("vault ctx: RequestAmmExit naming the vault's PDA without its signature", [noSig], "MissingRequiredSignature");
    const s = await sim([exit(AUTH)]);
    say(`  NOTE vault ctx: RequestAmmExit with the PDA FLAGGED as signer simulates ${s.ok ? "OK" : s.name} (signature checks are off in a simulation) — it can never be SENT: only the vault program can sign for its PDA and it has no instruction that calls the matcher. exitRequestSlot stays ${parseOracleAmmCtx((await acct(conn, CTX))!).exitRequestSlot}: the cooldown of a vault's ctx is inert`);
    // a ctx whose LP portfolio a WALLET owns: the exit cooldown for real
    const L2 = await newPortfolio(`${RUN}-wallet-lp`, 10_000_000n), c2Kp = key(`${RUN}-ctx2`), C2 = c2Kp.publicKey, CD2 = 12n;
    if (!(await acct(conn, C2))) await send("ctx2.init+bind", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: C2, lamports: await rent(ORACLE_AMM_CTX_SIZE), space: ORACLE_AMM_CTX_SIZE, programId: AMM }), ammSpec(L2, C2, CD2), setPortfolioMatcher(P, { portfolio: L2, owner: O, matcherCtx: C2 })], [c2Kp]);
    const x = parseOracleAmmCtx((await acct(conn, C2))!);
    ok(x.minEquity === 10_000_000n && x.cooldownSlots === CD2, `ctx2 ${C2.toBase58()} for a wallet-owned LP portfolio that existed at init: minEquity seeded $${U(x.minEquity)}, cooldown ${x.cooldownSlots}`);
    await crank();
    if (x.exitRequestSlot === 0n && !open(await pfl(L2)).length) {
      await fill("ctx2.fill.open", C2, L2, TAKER, TRADE_MODE.OPEN, true, 10n);
      await send("ctx2.request-exit", [oracleAmmRequestExit(AMM, { ctx: C2, lpPortfolio: L2, lpOwner: O })]);
      const y = parseOracleAmmCtx((await acct(conn, C2))!);
      ok(y.exitRequestSlot > 0n && y.exitUnlockSlot === y.exitRequestSlot + CD2, `RequestAmmExit by the LP owner: exitRequestSlot ${y.exitRequestSlot}, exitUnlockSlot ${y.exitUnlockSlot}`);
      await expectSim("a second RequestAmmExit", [oracleAmmRequestExit(AMM, { ctx: C2, lpPortfolio: L2, lpOwner: O })], 607);
      await waitSlot(y.exitUnlockSlot + 1n); await crank();
      await expectSim("after the cooldown: an inventory-INCREASING fill", await trade(C2, L2, TAKER, TRADE_MODE.OPEN, true, 5n), 600);
      const t = open(await pfl(TAKER))[0]; await fill("ctx2.fill.close-after-exit", C2, L2, TAKER, TRADE_MODE.CLOSE, t.side === SIDE.LONG, t.rawBasis);
      ok(open(await pfl(L2)).length === 0, "after the cooldown a REDUCING fill still goes through: the wallet LP is flat");
      await send("ctx2.cancel-exit", [oracleAmmCancelExit(AMM, { ctx: C2, lpPortfolio: L2, lpOwner: O })]);
      const z = parseOracleAmmCtx((await acct(conn, C2))!);
      ok(z.exitRequestSlot === 0n && z.exitUnlockSlot === 0n && z.startSlot > y.startSlot, `CancelAmmExit: exit cleared, startSlot ${y.startSlot} -> ${z.startSlot}`);
      await expectSim("a second CancelAmmExit", [oracleAmmCancelExit(AMM, { ctx: C2, lpPortfolio: L2, lpOwner: O })], 608);
      await crank(); await expectSim("after the cancel: an inventory-increasing fill", await trade(C2, L2, TAKER, TRADE_MODE.OPEN, true, 5n), "OK");
    }
  }
  say(`conservation: ${(await conservation(conn, P, DEX)).line}`);
  say(bad ? `${bad} CHECK(S) FAILED` : "all checks passed");
  if (bad) process.exitCode = 1;
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1800)); process.exit(1); });
