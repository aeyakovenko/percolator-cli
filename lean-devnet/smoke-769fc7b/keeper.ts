/** DEVNET ONLY. REPLAY of our mainnet liquidator keeper (scripts/_lean-liquidator.ts, as launched on mainnet: LEAN_MANIFEST only, so
 *  every knob at its default: PRIORITY_MICROLAMPORTS 0 -> no header ix, CU_LIMIT 400000 (+ the tx nonce), one SHARED takeover portfolio
 *  owned by the keeper key, TAKEOVER_SLICE on / safety 100 bps, UNLOAD on against an OracleAmm, RECYCLE on, MAX_LIQ_PER_TICK 4).
 *  The keeper key is the FEE PAYER, the liqOwner and the owner of the fee ATA (created at start like a --live start). Its planning is
 *  the keeper's own library (src/lean/liquidator.ts: evaluatePortfolio / planTick / decideLiquidation / planTakeoverSlice / planUnload /
 *  planDeadLegs / planCapital) on a snapshot of this devnet bed, and the instructions are built by verbatim copies of the keeper's
 *  liquidationIxs / doUnload / doDeadLegs / doCapital bodies (simulate first, then sendTx, as the keeper does).
 *  Bed (per core): MKA driven by an OracleAdapter on a mock CUSTOM feed + an OracleAmm ctx (matcher) bound to an LP portfolio (the
 *  unload target); MKB / MKC / MKD on a manual oracle. The price driver (feed write + adapter Crank, UpdateOracle) runs before every tick.
 *    phase 1  MKA -4.9%: Vbig (10 units, $60) and Va (2 units, $12) under MM, solvent; the takeover portfolio TK ($40, holding a SHORT 1
 *             on MKB) is too small for Vbig's whole leg -> SLICE (mode 1 + reqQty) with TK's MKB leg refreshed + trailing; unload to the
 *             AMM in the same tick; next tick Va whole-leg takeover + unload
 *    phase 2  MKB / MKC -8%: Vpb long on both, bankrupt on EACH leg alone -> mode 0 with the sibling refreshLegProbe + trailing, then the other leg
 *    phase 3  MKD -6%: VdL (the only long) bankrupt -> mode 0 leaves VdS's short a DEAD leg (side oi 0): Liquidate on it in both modes
 *             (raw, 115), then the keeper's ClearDeadLeg (op 13) with its sibling pre-refresh (MKB) + trailing
 *    phase 4  quiet tick: RECYCLE of the fee ATA into TK (op 6 from the keeper key)
 *  Env as liq.ts plus ${OUT}/aux.json {feedProgram, adapter, matcher} (shared devnet aux programs, closed at the end). */
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { createMint, createAccount, mintTo, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { loadKp, makeConn, sendTx, sendNoPreflight, acct, conservation, sleep, U, customCode } from "../../scripts/_lean-lib.js";
import type { PflState, MktState, LegEval, PlannedLiquidation, PlannedRefresh, TakeoverSlicePlan, LiquidatorPolicy } from "../../src/lean/index.js";

const LABEL = process.env.SMOKE_LABEL!, P = new PublicKey(process.env.SMOKE_CORE!), FUNDER = process.env.SMOKE_FUNDER!, OUT = process.env.SMOKE_OUT!;
if (/\/\.config\/solana\/id\.json$/.test(FUNDER)) throw new Error("id.json not used by this smoke");
const AUX = JSON.parse(fs.readFileSync(`${OUT}/aux.json`, "utf8"));
const FEEDPROG = new PublicKey(AUX.feedProgram), ADP = new PublicKey(AUX.adapter), AMM = new PublicKey(AUX.matcher);
const funder = loadKp(FUNDER), O = funder.publicKey, conn = makeConn(process.env.SOLANA_RPC_URL!);
const E6 = 1_000_000n, MINTED = 200_000n * E6, STALE = 150n;
const ROWS = `${OUT}/rows-keeper-${LABEL}.json`, rows: any[] = [];
const save = () => fs.writeFileSync(ROWS, JSON.stringify(rows, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n");
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${L.maskSecrets(l)}`);
let pass = 0, fail = 0;
function row(id: string, ok: boolean, what: string, expect: string, actual: string, sig?: string, extra?: any) {
  ok ? pass++ : fail++; rows.push({ id, ok, what, expect, actual, sig: sig ?? null, ...(extra ?? {}) }); save();
  say(`${ok ? "PASS" : "FAIL"} ${id}: ${what} | expect ${expect} | actual ${actual}${sig ? ` | ${sig}` : ""}`);
}
const info = (id: string, what: string) => { rows.push({ id, ok: null, what, actual: what }); save(); say(`info ${id}: ${what}`); };
function outcome(err: string | null): { tag: string; ix: number | null } {
  if (!err) return { tag: "OK", ix: null };
  let j: any; try { j = JSON.parse(err); } catch { return { tag: err.slice(0, 80), ix: null }; }
  const ie = j?.InstructionError; if (!ie) return { tag: err.slice(0, 80), ix: null };
  const v = ie[1]; return { tag: typeof v === "string" ? v : "Custom" in v ? `Custom:${v.Custom}` : JSON.stringify(v), ix: ie[0] };
}
const name = (t: string) => (t.startsWith("Custom:") ? `${t} ${L.leanErrorName(Number(t.slice(7)))}` : t);
const m = (k: PublicKey, w: boolean, s = false) => ({ pubkey: k, isWritable: w, isSigner: s });
const balOf = async (k: PublicKey) => BigInt((await conn.getTokenAccountBalance(k, "confirmed").catch(() => ({ value: { amount: "0" } }))).value.amount);
const SIDE = L.SIDE, STATUS = L.STATUS;

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`KEEPER-REPLAY ${LABEL}: core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL); aux feed ${FEEDPROG.toBase58()} adapter ${ADP.toBase58()} matcher ${AMM.toBase58()}`);
  // ---------------------------------------------------------------- bed
  const K = Keypair.generate();   // the keeper key: fee payer + liqOwner + fee-ATA owner (like lean-mainnet-liquidator.json)
  await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: K.publicKey, lamports: 150_000_000 })]);
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const fTok = await createAccount(conn, funder, mint, O, Keypair.generate(), { commitment: "confirmed" });
  await mintTo(conn, funder, mint, fTok, funder, MINTED, [], { commitment: "confirmed" });
  const dexK = Keypair.generate(), DEX = dexK.publicKey;
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: DEX, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }), L.initDex(P, { dex: DEX, admin: O, mint, decimals: 6 })], [dexK]);
  const VAULT = L.deriveDexVault(P, DEX)[0], V: L.VaultAccounts = { dex: DEX, mint, vault: VAULT };
  const orc = Keypair.generate(), insK = Keypair.generate(), bufK = Keypair.generate(), rewK = Keypair.generate();
  const params = (): L.MarketParams => ({ initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 2n, maxMoveBps: 40n, maxOi: 1_000_000n * E6, maxStaleness: STALE, minMm: E6,
    insuranceAuth: insK.publicKey, bufferAuth: bufK.publicKey, maxFrontBps: 5000n, rewardRecipient: rewK.publicKey });
  const newMarket = async (oracleAuth: PublicKey) => { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
      L.createMarket(P, { dex: DEX, market: k.publicKey, mint, oracleAuth, params: params() })], [k]); return k.publicKey; };
  // MKA: OracleAdapter on a mock CUSTOM feed (the AMM reads the same feed)
  const feedK = Keypair.generate(), FEED = feedK.publicKey, cfgK = Keypair.generate(), CFG = cfgK.publicKey;
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: FEED, lamports: await conn.getMinimumBalanceForRentExemption(64), space: 64, programId: FEEDPROG })], [feedK]);
  const feedWrite = (price: bigint, slot: bigint) => { const d = Buffer.alloc(32); d.writeUInt32LE(L.MAGIC.FEED, 0); d.writeBigUInt64LE(price, 8); d.writeBigUInt64LE(0n, 16); d.writeBigUInt64LE(slot, 24);
    return new TransactionInstruction({ programId: FEEDPROG, keys: [m(FEED, true), m(O, false, true)], data: d }); };
  await sendTx(conn, funder, [feedWrite(100n * E6, BigInt(await conn.getSlot("confirmed")))]);
  const MKA = await newMarket(L.deriveOracleAuth(ADP, CFG)[0]);
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: CFG, lamports: await conn.getMinimumBalanceForRentExemption(L.ADAPTER_CFG_SIZE), space: L.ADAPTER_CFG_SIZE, programId: ADP }),
    L.adapterInit(ADP, { cfg: CFG, payer: O, percolator: P, market: MKA, feed: FEED, feedType: L.FEED_TYPE.CUSTOM, maxFeedAge: 9000n, maxConfBps: 50n, fundingBpsPerStep: 0n })], [cfgK]);
  const MKB = await newMarket(orc.publicKey), MKC = await newMarket(orc.publicKey), MKD = await newMarket(orc.publicKey);
  const mkName = (k: PublicKey | string) => { const s = typeof k === "string" ? k : k.toBase58(); return s === MKA.toBase58() ? "MKA" : s === MKB.toBase58() ? "MKB" : s === MKC.toBase58() ? "MKC" : s === MKD.toBase58() ? "MKD" : s.slice(0, 6); };
  await sendTx(conn, funder, [MKA, MKB, MKC, MKD].flatMap((mk) => [L.depositInsurance(P, V, { market: mk, depositor: O, sourceToken: fTok, amount: 50n * E6 }), L.depositBuffer(P, V, { market: mk, depositor: O, sourceToken: fTok, amount: 50n * E6 })]));
  const mkt = async (k: PublicKey) => L.parseMarket((await acct(conn, k))!);
  // the price driver (stands in for the mainnet cranker): MKA = feed write + adapter Crank; others = UpdateOracle
  const target = new Map<string, bigint>([MKA, MKB, MKC, MKD].map((k) => [k.toBase58(), 100n * E6]));
  async function push(k: PublicKey, px?: bigint) {
    const p = px ?? target.get(k.toBase58())!;
    for (let i = 0; i < 25; i++) {
      const slot = BigInt(await conn.getSlot("confirmed"));
      const ixs = k.equals(MKA) ? [feedWrite(p, slot), L.adapterCrank(ADP, { cfg: CFG, market: MKA, feed: FEED, percolator: P })] : [L.updateOracle(P, { market: k, oracleAuth: orc.publicKey, price: p })];
      const r = await sendNoPreflight(conn, funder, ixs, k.equals(MKA) ? [] : [orc]);
      if (r.ok) return;
      const t = outcome(r.err).tag; if (t !== "Custom:104" && t !== "Custom:126") throw new Error(`oracle push ${mkName(k)} ${name(t)} ${r.err}`);
      await sleep(450);
    }
    throw new Error("oracle push never landed");
  }
  const pushAll = async () => { for (const k of [MKA, MKB, MKC, MKD]) await push(k); };
  async function drop(k: PublicKey, bps: bigint) { const tgt = (100n * E6 * (10000n - bps)) / 10000n; let px = (await mkt(k)).markPrice;
    while (px > tgt) { px = px - (px * 39n) / 10000n; if (px < tgt) px = tgt; target.set(k.toBase58(), px); await push(k, px); }
    const got = (await mkt(k)).markPrice; if (got !== tgt) info(`drop.${mkName(k)}`, `${mkName(k)} mark ${got} != target ${tgt}`); }
  // portfolios
  const users: Record<string, Keypair> = {}, pfls: Record<string, PublicKey> = {};
  async function pfl(nm: string, dep: bigint, ownerKp?: Keypair) { const kp = ownerKp ?? Keypair.generate(); users[nm] = kp; const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
      L.initPortfolio(P, { dex: DEX, portfolio: k.publicKey, owner: kp.publicKey }), ...(dep > 0n ? [L.depositCollateral(P, V, { portfolio: k.publicKey, depositor: O, sourceToken: fTok, amount: dep })] : [])], [k, kp]);
    pfls[nm] = k.publicKey; return k.publicKey; }
  async function open(longNm: string, shortNm: string, qty: bigint, k: PublicKey) { await push(k);
    const ixs = (await L.withLegRefresh(conn, [L.trade(P, { dex: DEX, market: k, longPortfolio: pfls[longNm], longOwner: users[longNm].publicKey, shortPortfolio: pfls[shortNm], shortOwner: users[shortNm].publicKey, mode: 0, qty })], { percolator: P })).instructions;
    const r = await sendNoPreflight(conn, funder, ixs, [users[longNm], users[shortNm]], 800_000);
    row(`S.open-${longNm}-${shortNm}-${mkName(k)}`, r.ok, `OPEN ${U(qty)} ${longNm} long / ${shortNm} short on ${mkName(k)}`, "OK", r.ok ? "OK" : name(outcome(r.err).tag), r.sig); }
  for (const [nm, d] of [["cpA", 20_000n * E6], ["cpBL", 20_000n * E6], ["cpBS", 20_000n * E6], ["cpC", 20_000n * E6], ["Vbig", 60n * E6], ["Va", 12n * E6], ["Vpb", 20_100_000n], ["VdL", 10_050_000n], ["VdS", 30n * E6], ["flat", 5n * E6]] as const) await pfl(nm, d);
  const TK = await pfl("TK", 40n * E6, K);   // the SHARED takeover portfolio, owned by the keeper key
  const lpOwner = Keypair.generate(); const LP = await pfl("LP", 5_000n * E6, lpOwner);
  // OracleAmm ctx on MKA, pinned to LP; LP bound to it
  const ctxK = Keypair.generate(), CTX = ctxK.publicKey, mA = await mkt(MKA);
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: CTX, lamports: await conn.getMinimumBalanceForRentExemption(L.ORACLE_AMM_CTX_SIZE), space: L.ORACLE_AMM_CTX_SIZE, programId: AMM }),
    L.oracleAmmInit(AMM, { ctx: CTX, percolator: P, lpPortfolio: LP, paused: false, cooldownSlots: 0n,
      maxUtilBps: 20_000n, volMultBps: 5000, ewmaDecaySlots: 150, baseSpreadBps: 3n, reduceSpreadBps: 3n, maxSkewBps: 1n, impactBps: 2n, confMultBps: 10_000n, crossBetaBps: 1, toxicFlowMaxBps: 3, basisSurchargeBps: 2500, quadImpactBps: 0,
      markets: [{ marketId: mA.marketId, feed: FEED, feedType: L.FEED_TYPE.CUSTOM, market: MKA, adapterCfg: CFG, maxInvQty: 100n * E6, maxFillQty: 10n * E6, maxFeedAge: 150n, maxConfBps: 50n }] })], [ctxK], 600_000);
  await sendTx(conn, funder, [L.setPortfolioMatcher(P, { portfolio: LP, owner: lpOwner.publicKey, matcherCtx: CTX })], [lpOwner]);
  // positions
  const Q = 2n * E6;
  await open("Vbig", "cpA", 10n * E6, MKA); await open("Va", "cpA", Q, MKA);
  await open("cpBL", "TK", 1n * E6, MKB);                          // TK holds a SHORT 1 on MKB (its other leg)
  await open("Vpb", "cpBS", Q, MKB); await open("Vpb", "cpC", Q, MKC);
  await open("VdL", "VdS", Q, MKD); await open("cpBL", "VdS", 1n * E6, MKB);   // VdS: short MKD (the leg that goes dead) + short MKB (its sibling)
  const bed = { core: P.toBase58(), dex: DEX.toBase58(), keeper: K.publicKey.toBase58(), MKA: MKA.toBase58(), MKB: MKB.toBase58(), MKC: MKC.toBase58(), MKD: MKD.toBase58(), feed: FEED.toBase58(), adapterCfg: CFG.toBase58(), ammCtx: CTX.toBase58(),
    pfls: Object.fromEntries(Object.entries(pfls).map(([k, v]) => [k, v.toBase58()])) };
  fs.writeFileSync(`${OUT}/bed-keeper-${LABEL}.json`, JSON.stringify(bed, null, 1) + "\n"); say(`bed ${JSON.stringify(bed)}`);
  const pname = (k: string) => Object.entries(pfls).find(([, v]) => v.toBase58() === k)?.[0] ?? k.slice(0, 6);

  // ---------------------------------------------------------------- the keeper (verbatim logic of scripts/_lean-liquidator.ts)
  const payer = K, dex = DEX, ata = getAssociatedTokenAddressSync(mint, K.publicKey, false, TOKEN_PROGRAM_ID);
  const ataIx = createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, ata, payer.publicKey, mint, TOKEN_PROGRAM_ID);
  let ataExists = (await conn.getAccountInfo(ata, "confirmed")) !== null;
  const cuLimit = 400_000, unloadCu = 800_000, prio = 0; let txNonce = 0;
  const header = (): TransactionInstruction[] => (prio > 0 ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: prio })] : []);
  const policy: LiquidatorPolicy = { ...L.DEFAULT_LIQUIDATOR_POLICY, nearBankruptSteps: 2n, takeover: true, refreshMinLoss: 250_000n, firewallBps: 2500n, repayMinLoss: 10_000n, maxLiquidationsPerTick: 4, maxRefreshesPerTick: 12,
    exclude: new Set([TK.toBase58()]), ownNearMmBps: 3000n, ownMinGain: 250_000n, ownPortfolios: new Set([LP.toBase58()]) };
  const sliceOn = true, safetyBps = 100n, unloadSlippageBps = 100n, unloadMaxFills = 8, unloadUtilMarginBps = 30n, maxWindDown = 4;
  const recycleKeep = 0n, recycleMin = 50_000n, takeoverMin = 30_000_000n, liqSolMin = 0.05;
  const ammOf = new Map<string, { ctx: PublicKey; lp: PublicKey; matcher: PublicKey }>([[MKA.toBase58(), { ctx: CTX, lp: LP, matcher: AMM }]]);
  const targets = [MKA, MKB, MKC, MKD], targetSet = new Set(targets.map((t) => t.toBase58()));
  const liqPortfolios = [TK];
  const sym = mkName;
  const tokenAmount = (a: { data: Buffer; owner: PublicKey } | null | undefined): bigint | null => a && a.owner.equals(TOKEN_PROGRAM_ID) && a.data.length >= 72 && a.data.subarray(0, 32).equals(mint.toBuffer()) ? a.data.readBigUInt64LE(64) : null;
  interface Snapshot { slot: bigint; pfls: PflState[]; markets: Map<string, MktState>; liqPfls: PflState[]; feeBalance: bigint | null; solLamports: bigint | null }
  async function snapshot(): Promise<Snapshot> {
    const slot = BigInt(await conn.getSlot("confirmed"));
    const keys = Object.values(pfls).filter((k) => !k.equals(TK));
    const accts = await conn.getMultipleAccountsInfo([...keys, ...liqPortfolios, ata, K.publicKey], "confirmed");
    const pf: PflState[] = [];
    keys.forEach((k, i) => { const a = accts[i]; if (a && a.owner.equals(P) && a.data.length === L.PORTFOLIO_SIZE) pf.push(L.portfolioState(k, Buffer.from(a.data))); });
    const lq: PflState[] = [];
    liqPortfolios.forEach((k, i) => { const a = accts[keys.length + i]; if (a) lq.push(L.portfolioState(k, Buffer.from(a.data))); });
    const mk = new Map<string, MktState>();
    const ma = await conn.getMultipleAccountsInfo(targets, "confirmed");
    targets.forEach((k, i) => mk.set(k.toBase58(), L.marketState(k, Buffer.from(ma[i]!.data))));
    const ta = accts[keys.length + liqPortfolios.length], ka = accts[keys.length + liqPortfolios.length + 1];
    return { slot, pfls: pf, markets: mk, liqPfls: lq, feeBalance: tokenAmount(ta ? { data: Buffer.from(ta.data), owner: ta.owner } : null), solLamports: ka ? BigInt(ka.lamports) : null };
  }
  async function simulate(ixs: TransactionInstruction[], cu = cuLimit): Promise<{ err: string | null; logs: string[] }> {
    const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash })
      .add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu + (txNonce = (txNonce + 1) % 1000) }), ...ixs);
    const r = await conn.simulateTransaction(tx);
    if (!r.value.err) return { err: null, logs: r.value.logs ?? [] };
    return { err: JSON.stringify(r.value.err), logs: r.value.logs ?? [] };
  }
  async function send(ixs: TransactionInstruction[], cu = cuLimit, signers: Keypair[] = []): Promise<string> {
    await L.assertCluster(conn, "devnet");
    return sendTx(conn, payer, ixs, signers, cu + (txNonce = (txNonce + 1) % 1000));
  }
  /** one keeper transaction: simulate (a reject there is a keeper-visible reject) then send; one row */
  async function keeperTx(id: string, what: string, ixs: TransactionInstruction[], cu = cuLimit): Promise<string | null> {
    const sim = await simulate(ixs, cu);
    if (sim.err) { row(id, false, `${what} [keeper simulation]`, "OK", name(outcome(sim.err).tag), undefined, { tag: outcome(sim.err).tag, simLogs: sim.logs.slice(-4) }); return null; }
    try { const sig = await send(ixs, cu); row(id, true, what, "OK", "OK", sig, { tag: "OK" }); return sig; }
    catch (e) { const t = customCode(e as Error); row(id, false, what, "OK", t === null ? String(e).slice(0, 120) : `Custom:${t}`, undefined, { tag: t === null ? "send-error" : `Custom:${t}` }); return null; }
  }
  // liquidationIxs: VERBATIM (scripts/_lean-liquidator.ts:526)
  function liquidationIxs(e: LegEval, mode: 0 | 1, liqPfl: PflState | null, reqQty: bigint = 0n): TransactionInstruction[] {
    const market = new PublicKey(e.market), portfolio = new PublicKey(e.portfolio);
    const ixs: TransactionInstruction[] = [];
    const trailing: PublicKey[] = [];
    for (const s of e.siblings) {
      const a = { dex, market: new PublicKey(s.market), portfolio };
      ixs.push(s.kind === "probe" ? L.refreshLegProbe(P, a) : L.refreshLeg(P, a));
      trailing.push(a.market);
    }
    if (mode === 1 && liqPfl) {
      for (const l of liqPfl.legs) {
        if (l.side === SIDE.FLAT || l.market === e.market) continue;
        ixs.push(L.refreshLeg(P, { dex, market: new PublicKey(l.market), portfolio: new PublicKey(liqPfl.key) }));
        trailing.push(new PublicKey(l.market));
      }
    }
    const liq = L.liquidate(P, V, { market, portfolio, liquidatorToken: ata!, mode, reqQty, ...(mode === 1 ? { liqPortfolio: new PublicKey(liqPfl!.key), liqOwner: payer!.publicKey } : {}) });
    ixs.push(L.appendLegMarkets(liq, trailing));
    return ixs;
  }
  const stuck = new Map<string, string>();
  function pickTakeover(e: LegEval, snap: Snapshot): { pfl: PflState | null; plan: TakeoverSlicePlan | null; problem: string | null } {
    const liqPfls = snap.liqPfls;
    if (!liqPfls.length) return { pfl: null, plan: null, problem: "no takeover portfolio" };
    const victim = snap.pfls.find((p) => p.key === e.portfolio);
    if (!victim) return { pfl: null, plan: null, problem: "the victim portfolio is not in this tick's snapshot" };
    const probs: string[] = []; let best: { pfl: PflState; plan: TakeoverSlicePlan } | null = null;
    for (const p of liqPfls) {
      if (p.owner !== payer.publicKey.toBase58()) { probs.push("not owned by the liquidator key"); continue; }
      const st = stuck.get(`${p.key}:${e.market}`); if (st) { probs.push(`stuck: ${st}`); continue; }
      const plan = L.planTakeoverSlice(victim, e.legIndex, snap.markets, p, snap.slot + 1n, { slice: sliceOn, safetyBps });
      if (!plan.feasible) { probs.push(`${plan.reason} — ${plan.detail}`); continue; }
      if (!best || plan.rawClose > best.plan.rawClose) best = { pfl: p, plan };
    }
    return best ? { pfl: best.pfl, plan: best.plan, problem: null } : { pfl: null, plan: null, problem: probs.join("; ") };
  }
  let tookOver = false;
  async function doLiquidation(tag: string, x: PlannedLiquidation, snap: Snapshot): Promise<0 | 1 | null> {
    const e = x.eval; let mode = x.decision.mode; let liqPfl: PflState | null = null, slice: TakeoverSlicePlan | null = null;
    const what = `${sym(e.market)} ${e.side === SIDE.LONG ? "LONG" : "SHORT"} ${e.rawBasis} of ${pname(e.portfolio)} (eq ${U(e.liq.eq)} vs MM ${U(e.liq.mm)}, bad debt ${U(e.liq.settle.badDebt)})`;
    if (mode === 1) {
      const pick = pickTakeover(e, snap); liqPfl = pick.pfl; slice = pick.plan;
      if (pick.problem) { info(`${tag}.unserved-${pname(e.portfolio)}`, `UNSERVED ${what}: takeover impossible (${pick.problem.replace(/\d{4,}/g, "#")})`); return null; }
    }
    const pl = mode === 1 && slice ? slice.sim.liq : e.liq;
    const reqQty = mode === 1 && slice ? slice.reqQty : 0n;
    const shape = `${e.siblings.length ? `siblings ${e.siblings.map((s) => `${s.kind}:${sym(s.market)}`).join(",")}; ` : ""}${mode === 1 && liqPfl ? `taker other legs ${liqPfl.legs.filter((l) => l.side !== SIDE.FLAT && l.market !== e.market).map((l) => sym(l.market)).join(",") || "-"}; ` : ""}${slice && !slice.full ? `SLICE reqQty ${reqQty} of ${e.rawBasis}` : "whole leg"}`;
    const ixs = [...header(), ...(ataExists ? [] : [ataIx]), ...liquidationIxs(e, mode, liqPfl, reqQty)];
    const t0 = await balOf(ata), m0 = snap.markets.get(e.market)!;
    const id = `${tag}.liq-mode${mode}-${pname(e.portfolio)}-${sym(e.market)}`;
    const sig = await keeperTx(id, `KEEPER LIQUIDATE mode ${mode} [${x.decision.reason}] ${what}; ${shape}`, ixs);
    if (!sig) return null;
    const fee = (await balOf(ata)) - t0;
    let closed: bigint | null = null, bufPaid: bigint | null = null;
    { const va = await acct(conn, new PublicKey(e.portfolio)), ma = await acct(conn, new PublicKey(e.market));
      if (va) closed = e.rawBasis - (L.portfolioState(e.portfolio, va).legs.find((l) => l.index === e.legIndex && l.market === e.market && l.side !== SIDE.FLAT)?.rawBasis ?? 0n);
      if (ma) bufPaid = (L.marketState(e.market, ma).cumBadDebtPaid - m0.cumBadDebtPaid) & ((1n << 64n) - 1n); }
    const match = closed === pl.rawClose && fee === pl.liqFee && (bufPaid === null || bufPaid === pl.settle.bufferPaid);
    info(`${id}.prediction`, `on-chain rawClose ${closed} liqFee ${U(fee)} bufferPaid ${bufPaid === null ? "?" : U(bufPaid)} | predicted rawClose ${pl.rawClose} liqFee ${U(pl.liqFee)} bufferPaid ${U(pl.settle.bufferPaid)} | ${match ? "prediction MATCH" : "prediction differs"}`);
    if (mode === 1) { tookOver = true; if (slice && liqPfl) { const i = snap.liqPfls.findIndex((p) => p.key === liqPfl!.key); if (i >= 0) snap.liqPfls[i] = { ...slice.liqAfter, key: liqPfl.key, owner: liqPfl.owner, dex: liqPfl.dex }; } }
    return mode;
  }
  async function doRefreshes(tag: string, list: PlannedRefresh[]): Promise<void> {
    const byMkt = new Map<string, PlannedRefresh[]>();
    for (const r of list) (byMkt.get(r.eval.market) ?? byMkt.set(r.eval.market, []).get(r.eval.market)!).push(r);
    for (const [mk, rs] of byMkt) {
      const build = (b: PlannedRefresh[]) => [...header(), ...b.map((r) => L.refreshLeg(P, { dex, market: new PublicKey(mk), portfolio: new PublicKey(r.eval.portfolio) }))];
      await keeperTx(`${tag}.refresh-${sym(mk)}-${rs.map((r) => pname(r.eval.portfolio)).join("+")}`, `KEEPER REFRESH ${sym(mk)} ${rs.map((r) => `${pname(r.eval.portfolio)} loss ${U(r.loss)} [${r.trigger}]`).join(", ")}`, build(rs));
    }
  }
  async function doUnload(tag: string, snap: Snapshot): Promise<boolean> {
    let sent = false;
    for (const lp0 of snap.liqPfls) {
      for (const leg of lp0.legs) {
        const sk = `${lp0.key}:${leg.market}`;
        if (leg.side === SIDE.FLAT || leg.rawBasis === 0n) { stuck.delete(sk); continue; }
        const mm = snap.markets.get(leg.market)!; const amm = ammOf.get(leg.market);
        if (!amm) { info(`${tag}.holding-${sym(leg.market)}`, `HOLDING ${sym(leg.market)} ${leg.side === SIDE.LONG ? "LONG" : "SHORT"} ${leg.rawBasis} in TK: no OracleAmm is configured for this market`); continue; }
        if (mm.status !== STATUS.ACTIVE) { stuck.set(sk, "market not ACTIVE"); continue; }
        const [cInfo, lInfo] = await conn.getMultipleAccountsInfo([amm.ctx, amm.lp], "confirmed");
        const ammCtx = L.parseOracleAmmCtx(Buffer.from(cInfo!.data));
        const slotCfg = ammCtx.slots.find((x) => x.marketId === mm.marketId)!;
        const lpS = L.portfolioState(amm.lp, Buffer.from(lInfo!.data)), lpLeg = lpS.legs.find((l) => l.marketId === mm.marketId && l.side !== SIDE.FLAT);
        const cur = snap.slot + 1n;
        const lpC = L.clonePfl(lpS);
        for (const l of lpC.legs) { const om = l.side === SIDE.FLAT ? undefined : snap.markets.get(l.market); if (om) L.simSettleLeg(L.cloneMkt(om), lpC, l, cur, false); }
        let feedP = 0n;
        try { const fInfo = await conn.getAccountInfo(slotCfg.feedAccount, "confirmed"); if (fInfo) feedP = L.readOracleFeed(slotCfg.feedType, Buffer.from(fInfo.data), slotCfg.maxFeedAge, { slot: cur, unixTs: BigInt(Math.floor(Date.now() / 1000)) }, slotCfg.pinFeedId ? { feedId: slotCfg.feedId } : undefined).price; } catch { /* the simulation names it */ }
        const refPrice = feedP > mm.markPrice ? feedP : mm.markPrice;
        const lpEq = lpC.capital + lpC.totalLockedMm;
        const util = { lpEquity: (lpEq * (10_000n - unloadUtilMarginBps)) / 10_000n, maxUtilBps: ammCtx.maxUtilBps, allowedCount: ammCtx.allowedCount, refPrice };
        const ownQty = L.unloadOwnQty(mm, leg), fillsMax = L.unloadFillsPerTick(mm, leg.side, lpLeg?.side ?? SIDE.FLAT, unloadMaxFills);
        const plan = L.planUnload({ side: leg.side, qty: ownQty, lpSide: lpLeg?.side ?? SIDE.FLAT, lpQty: lpLeg ? L.legClosableQty(mm, lpLeg) : 0n, lpRawQty: lpLeg?.rawBasis ?? 0n,
          maxFillQty: slotCfg.maxFillQty, maxInvQty: slotCfg.maxInvQty, markPrice: mm.markPrice, slippageBps: unloadSlippageBps, maxFills: fillsMax, util,
          imCap: { lpEquity: util.lpEquity, lpTotalIm: lpC.totalIm, imBps: slotCfg.imBps, minMm: slotCfg.minMm, refPrice } });
        const others = lp0.legs.filter((l) => l.side !== SIDE.FLAT && l.market !== leg.market).map((l) => new PublicKey(l.market));
        if (!plan.fills.length) info(`${tag}.unload-none-${sym(leg.market)}`, `UNLOAD plan empty for TK ${leg.rawBasis} on ${sym(leg.market)}: ${plan.note}`);
        let n = 0;
        for (const f of plan.fills) {
          let q = f.qty, ixs: TransactionInstruction[] = [];
          for (let tries = 0; ; tries++) {
            ixs = [...header(), ...await L.oracleAmmTradeFresh(conn, P, { dex, takerPortfolio: new PublicKey(lp0.key), taker: payer.publicKey, lpPortfolio: amm.lp, matcherProgram: amm.matcher, matcherCtx: amm.ctx,
              leg: { market: new PublicKey(leg.market), mode: f.mode, takerIsLong: f.takerIsLong, maxQty: q, limitPrice: f.limitPrice }, otherLegMarkets: others })];
            const sim = await simulate(ixs, unloadCu); const c = sim.err ? customCode(new Error(sim.err)) : null;
            if ((c === 602 || c === 603 || c === 609) && f.mode === 4 && tries < 4 && q > 1n) { q /= 2n; continue; }
            break;
          }
          n++;
          const sig = await keeperTx(`${tag}.unload-${sym(leg.market)}-fill${n}`, `KEEPER UNLOAD mode ${f.mode} ${f.takerIsLong === (f.mode === 1) ? "sell" : "buy"} ${q} of TK's ${sym(leg.market)} ${leg.side === SIDE.LONG ? "LONG" : "SHORT"} to the OracleAmm (limit ${U(f.limitPrice)}, mark ${U(mm.markPrice)}; RefreshLeg x${ixs.length - 1} + TradeWithMatcher${others.length ? ` + trailing ${others.map(sym).join(",")}` : ""})`, ixs, unloadCu);
          if (!sig) { stuck.set(sk, "unload failed"); break; }
          sent = true;
        }
      }
    }
    return sent;
  }
  async function doDeadLegs(tag: string, snap0: Snapshot): Promise<boolean> {
    const dead = (s: Snapshot) => L.planDeadLegs([...s.pfls, ...s.liqPfls], s.markets, s.slot + 1n).filter((d) => targetSet.has(d.market));
    if (!dead(snap0).length) return false;
    const snap = await snapshot(); let sent = 0;
    for (const d of dead(snap)) {
      const pk = new PublicKey(d.portfolio), market = new PublicKey(d.market);
      if (d.action !== "clear" || sent >= maxWindDown) { info(`${tag}.dead-not-cleared-${pname(d.portfolio)}`, `DEAD LEG ${sym(d.market)} of ${pname(d.portfolio)} NOT cleared [${d.reason}]`); continue; }
      const pre = d.siblings.map((x) => (x.kind === "probe" ? L.refreshLegProbe : L.refreshLeg)(P, { dex, market: new PublicKey(x.market), portfolio: pk }));
      const ixs = [...header(), ...pre, L.clearDeadLeg(P, { dex, market, portfolio: pk, otherMarkets: d.siblings.map((x) => new PublicKey(x.market)) })];
      if (await keeperTx(`${tag}.cleardead-${pname(d.portfolio)}-${sym(d.market)}`, `KEEPER CLEAR DEAD LEG ${sym(d.market)} ${d.side === SIDE.LONG ? "LONG" : "SHORT"} ${d.rawBasis} of ${pname(d.portfolio)} [${d.reason}] (pre ${d.siblings.map((x) => `${x.kind}:${sym(x.market)}`).join(",") || "-"})`, ixs)) sent++;
    }
    return sent > 0;
  }
  async function doCapital(tag: string, snap: Snapshot): Promise<void> {
    const plan = L.planCapital({ owner: payer.publicKey.toBase58(), dex: dex.toBase58(), feeBalance: snap.feeBalance, solLamports: snap.solLamports, configured: liqPortfolios.map((k) => k.toBase58()), portfolios: snap.liqPfls, funderBalance: null },
      { recycleKeep, recycleMin, takeoverMin, solMin: BigInt(Math.round(liqSolMin * 1e9)), recycle: true, topup: null });
    for (const a of plan.alarms) info(`${tag}.alarm-${a.kind}`, `ALARM ${a.kind}: ${a.detail.replace(/\d+\.\d+/g, "#")}`);
    if (!plan.recycle) return;
    const ixs = [...header(), L.depositCollateral(P, V, { portfolio: new PublicKey(plan.recycle.portfolio), depositor: payer.publicKey, sourceToken: ata, amount: plan.recycle.amount })];
    await keeperTx(`${tag}.recycle`, `KEEPER RECYCLE ${U(plan.recycle.amount)} of liquidation fees from the fee ATA into TK (op 6 signed by the keeper key)`, ixs);
  }
  async function tick(tag: string): Promise<{ liqs: number; unload: boolean }> {
    await pushAll();   // the price driver (mainnet: the cranker) keeps every market's oracle fresh
    const snap = await snapshot(); const curSlot = snap.slot + 1n;
    const evals: LegEval[] = []; for (const p of snap.pfls) evals.push(...L.evaluatePortfolio(p, snap.markets, curSlot, targetSet));
    const plan = L.planTick(evals, snap.markets, policy);
    info(`${tag}.plan`, `liquidations [${plan.liquidations.map((x) => `${pname(x.eval.portfolio)}:${sym(x.eval.market)}:mode${x.decision.mode}:${x.decision.reason}`).join(" ")}] refreshes [${plan.refreshes.map((r) => `${pname(r.eval.portfolio)}:${sym(r.eval.market)}:${r.trigger}`).join(" ")}] skipped ${plan.skipped.length} atRisk ${plan.atRisk}`);
    tookOver = false; let landed = 0, unloadSent = false;
    for (const x of plan.liquidations) { if ((await doLiquidation(tag, x, snap)) !== null) landed++; }
    if (plan.refreshes.length) await doRefreshes(tag, plan.refreshes);
    if (tookOver || snap.liqPfls.some((p) => p.legs.some((l) => l.side !== SIDE.FLAT))) { let s2 = snap; if (tookOver) { await sleep(1200); s2 = await snapshot(); } unloadSent = await doUnload(tag, s2); }
    if (!landed && !unloadSent) await doCapital(tag, snap);
    await doDeadLegs(tag, snap);
    return { liqs: landed, unload: unloadSent };
  }
  async function books(id: string) {
    const c = await conservation(conn, P, DEX); let ok = c.ok && c.spl === c.V;
    let tot = 0n; for (const k of [fTok, ata, VAULT]) tot += await balOf(k); ok &&= tot === MINTED;
    let sum = 0n; for (const k of Object.values(pfls)) { const b = await acct(conn, k); if (b && b.readUInt32LE(0) === L.MAGIC.PORTFOLIO) { const p = L.parsePortfolio(b); sum += p.capital + p.totalLockedMm; } }
    const dx = L.parseDex((await acct(conn, DEX))!); ok &&= dx.totalCapital === sum;
    row(`${id}.V`, ok, "Dex V == SPL == C+I+R+Rew+B; tokens == minted; Dex.totalCapital == sum(capital + lockedMm)", "all equal", `${c.line.replace(/@slot \d+ /, "")}; tokens ${U(tot)}; C ${U(dx.totalCapital)} vs pfls ${U(sum)}`);
  }

  // --live start: the fee ATA is created idempotently in its own transaction (scripts/_lean-liquidator.ts:373)
  if (!ataExists) { const sig = await send([ataIx], 60_000); ataExists = true; row("K0.ata", true, "KEEPER START: create the fee ATA (idempotent) from the keeper key", "OK", "OK", sig, { tag: "OK" }); }
  await books("S");
  // ---------------------------------------------------------------- phase 1: MKA -4.9% -> slice + unload, whole-leg + unload
  await drop(MKA, 490n); info("K1.mark", `MKA mark ${U((await mkt(MKA)).markPrice)} (feed + adapter crank)`);
  for (let t = 1; t <= 4; t++) { const r = await tick(`K1.t${t}`); if (!r.liqs && !r.unload) break; }
  { const tk = L.parsePortfolio((await acct(conn, TK))!), lp = L.parsePortfolio((await acct(conn, LP))!);
    info("K1.after", `TK legs ${tk.legs.filter((l) => l.side !== 0).map((l) => `${mkName(l.market)} ${l.sideName} ${l.rawBasis}`).join(", ")}; LP legs ${lp.legs.filter((l) => l.side !== 0).map((l) => `${mkName(l.market)} ${l.sideName} ${l.rawBasis}`).join(", ")}; Vbig legs ${L.parsePortfolio((await acct(conn, pfls.Vbig))!).legs.filter((l) => l.side !== 0).map((l) => l.rawBasis).join(",") || "-"}; Va legs ${L.parsePortfolio((await acct(conn, pfls.Va))!).legs.filter((l) => l.side !== 0).length}`); }
  await books("K1");
  // ---------------------------------------------------------------- phase 2: MKB / MKC -8% -> Vpb bankrupt on each leg alone (probe sibling)
  await drop(MKB, 800n); await drop(MKC, 800n);
  for (let t = 1; t <= 4; t++) { const r = await tick(`K2.t${t}`); if (!r.liqs && !r.unload) break; }
  info("K2.after", `Vpb open legs ${L.parsePortfolio((await acct(conn, pfls.Vpb))!).legs.filter((l) => l.side !== 0).length}`);
  await books("K2");
  // ---------------------------------------------------------------- phase 3: MKD -6% -> VdL mode 0 -> VdS dead -> 115 x2 -> ClearDeadLeg
  await drop(MKD, 600n);
  { const r = await tick("K3.t1"); if (!r.liqs) info("K3.t1.none", "no liquidation landed in K3.t1"); }
  { const md = await mkt(MKD); info("K3.mkd", `MKD oi ${U(md.oiLong)}/${U(md.oiShort)} raw ${md.rawBasisLong}/${md.rawBasisShort} status ${md.status}`);
    await pushAll();
    for (const mode of [0, 1] as const) {
      const keys = [m(DEX, true), m(MKD, true), m(pfls.VdS, true), m(ata, true), m(mint, false), m(VAULT, true), m(TOKEN_PROGRAM_ID, false), ...(mode === 1 ? [m(TK, true), m(K.publicKey, false, true)] : []), m(MKB, false)];
      const d = Buffer.alloc(10); d.writeUInt8(12, 0); d.writeUInt8(mode, 1);
      const r = await sendNoPreflight(conn, K, [L.refreshLeg(P, { dex: DEX, market: MKB, portfolio: pfls.VdS }), new TransactionInstruction({ programId: P, keys, data: d })], [], 400_000);
      const o = outcome(r.err); row(`K3.dead-liq-mode${mode}`, o.tag === "Custom:115", `Liquidate mode ${mode} on VdS's DEAD MKD leg (side oi 0), sibling MKB refreshed + trailing`, "Custom:115 adlHaircutActive", `${name(o.tag)}${o.ix !== null ? ` (ix#${o.ix})` : ""}`, r.sig, { tag: o.tag });
    } }
  for (let t = 2; t <= 3; t++) { const r = await tick(`K3.t${t}`); if (!r.liqs && !r.unload) break; }
  info("K3.after", `VdS open legs ${L.parsePortfolio((await acct(conn, pfls.VdS))!).legs.filter((l) => l.side !== 0).map((l) => mkName(l.market)).join(",")}`);
  await books("K3");
  // ---------------------------------------------------------------- phase 4: a quiet tick (recycle)
  await tick("K4.t1");
  info("K4.after", `fee ATA ${U(await balOf(ata))}; TK capital ${U(L.parsePortfolio((await acct(conn, TK))!).capital)}`);
  await books("K4");
  // sweep the keeper key back to the funder (it holds only SOL; the ATA keeps its rent)
  { const lam = await conn.getBalance(K.publicKey, "confirmed"); if (lam > 10_000) await sendTx(conn, K, [SystemProgram.transfer({ fromPubkey: K.publicKey, toPubkey: O, lamports: lam - 5_000 })], [], 10_000); }
  say(`DONE ${LABEL}: ${pass} pass, ${fail} fail; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { say(`ABORT ${LABEL}: ${L.maskSecrets(String(e?.stack ?? e))}`); save(); process.exit(2); });
