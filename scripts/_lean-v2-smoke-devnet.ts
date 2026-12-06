/** DEVNET ONLY. Smoke test of a percolator-lean v2 (ba9b7d8) deployment made by `scripts/lean-v2-deploy.ts --devnet`
 *  (INSURANCE_AUTH=wallet), driven end to end through the dual-ABI client. Every step prints the on-chain numbers next
 *  to the client's prediction and runs the conservation check V == SPL == C + I + R + F.
 *
 *    npx tsx scripts/_lean-v2-smoke-devnet.ts            phase RUN (resumable: finished sections are skipped):
 *        0 programs == the ba9b7d8 build (5 ELFs); DUAL-ABI read (r4 devnet mirror + this v2 deployment)
 *        1 real-Pyth cranks through the v2 oracle adapter
 *        2 CROSS on the Pyth markets: ONE portfolio opens BTC through the AMM (fee routing: 100% -> reward pot) and ETH
 *          bilaterally; shared margin (totalMm / totalIm = sum over the legs), withdraw limit = capital + lockedMm - totalIm
 *        3 insurance through the core (op 8 anyone / op 9 insuranceAuth): deposit + immediate withdraw with open
 *          interest; a foreign signer -> 102; amount > I -> 108
 *        4 simulations: removed ops 123, minMm 0 / no recipient / maxFrontBps 10001 -> 103; a market WITHOUT
 *          insuranceAuth: op 9 -> 102 for everyone
 *        5 InsuranceModule: a market whose insuranceAuth is the module pool PDA; InitPool / Deposit cannot work (the pool
 *          account cannot exist), core op 9 -> 102 for every signer: such a market is donate-only
 *        6 S1(a): solvent under-margined leg, mode 0 -> 103, mode-1 takeover by the liquidator keeper (TST market)
 *        7 FRONTING (FRT market, the v2.2 sequence): A front -> insuranceAuth withdraws ALL remaining insurance while
 *          fronted -> the loser's repay lands in I_m -> withdrawn / redeposited; B front -> withdraw the rest -> bankrupt
 *          loser liquidated (mode 0) -> UNPAID front on an ACTIVE, empty market -> PIN REGRESSION: the insurance that is
 *          there is withdrawable (4fcb8ac: 119); the unpaid front is the loss
 *        8 CROSS + FRONTING on two operator-oracle markets XA / XB: X = long XA + short XB in ONE portfolio;
 *          XA up: X's winning leg is paid by FRONTING while its loser (CP) is unrefreshed, CP then repays;
 *          XB up: X's other leg is under water — what X can withdraw (net equity, every leg refreshed in the same slot);
 *          XB further up: X is solvent but under-margined -> the keeper takes its leg over (mode 1);
 *          Y = long XA + long XB with little capital; XB down: CP (winner, cross) is fronted, Y is BANKRUPT -> the keeper
 *          liquidates it in mode 0 (sibling leg in the same bundle) -> unpaid front = insurance loss
 *        9 resolve FRT and XB (oracle left stale -> StartWindDown -> ResolveMarket): insFronted is zeroed, insurance
 *          deposited after the bankruptcy is untouched by the write-off
 *    npx tsx scripts/_lean-v2-smoke-devnet.ts --exit     phase EXIT: close every position, withdraw all insurance (op 9)
 *        and all collateral
 *
 *  Env: V2_MANIFEST (default lean-devnet/ba9b7d8/manifest-v2-devnet.json), R4_MIRROR_MANIFEST, CAPTURE_FIXTURE=1 writes
 *  tests/lean/fixtures/v2-devnet.json (real v2 account bytes). */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  LEAN_ABI, V2_CODE, ORACLE_AMM_CODE, assertDevnet, maskSecrets, writeSecretFile, manifestAbi, PORTFOLIO_SIZE, ADL_ONE, SIDE, TRADE_MODE, IX, ADAPTER_IX, ORACLE_AMM_IX,
  createMarketV2, updateOracle, initPortfolio, depositCollateral, withdrawCollateral, depositInsuranceV2, withdrawInsuranceV2, trade, liquidate, claimReward, withLegRefresh, oracleAmmTradeFresh, realizeFlatLegs,
  refreshLeg, clearDeadLeg, startWindDown, resolveMarket, STATUS, RAMP_FRONT_COOLDOWN,
  deriveDexVault, deriveOracleAuth, parseDex, parseMarket, parsePortfolio, parseOracleAmmCtx, parseAdapterConfig, clampPush, checkDexInvariants,
  marketState, portfolioState, evaluatePortfolio, decideLiquidation, DEFAULT_LIQUIDATOR_POLICY, clonePfl, cloneMkt, simSettleLeg, simSyncLegMargins,
  deriveInsPool, insInitPool, insDeposit, INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, INS_MODULE_ERRORS,
  type VaultAccounts, type MarketParamsV2, type LegEval,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, Checks, conservation, programCodeHash, sleep } from "./_r4-eth-lib.js";
import { pythCranker, simulate } from "./_r5-lib.js";
import { TransactionInstruction as TxIx } from "@solana/web3.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXIT = process.argv.includes("--exit");
const MANI_PATH = process.env.V2_MANIFEST ?? `${REPO}/lean-devnet/ba9b7d8/manifest-v2-devnet.json`;
const R4_PATH = process.env.R4_MIRROR_MANIFEST ?? `${REPO}/lean-devnet/upgrade-proof/r5-fronting/manifest-r5-devnet.json`;
const KEY_DIR = process.env.V2_DEVNET_KEY_DIR ?? `${HOME}/.config/solana/lean-ba9b7d8-devnet`;
const mani = readManifest(MANI_PATH);
if (manifestAbi(mani) !== "v2" || !String(mani.cluster).startsWith("devnet")) throw new Error(`${MANI_PATH} is not a devnet v2 manifest`);
const rpcUrl = process.env.SOLANA_RPC_URL ?? `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = makeConn(rpcUrl);
const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const liqKey = loadKp(`${KEY_DIR}/liquidator.json`);
const V2 = LEAN_ABI.v2;
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), RM = new PublicKey(mani.rewardModule), AMM = new PublicKey(mani.oracleAmmMatcher), INSM = new PublicKey(mani.insuranceModule);
const DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc), CTX = new PublicKey(mani.ammVault.ctx), LP = new PublicKey(mani.prizes.ammLp);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const SYMS = ["BTC", "ETH"] as const;
const MKT = (s: string) => new PublicKey(mani.markets[s].market);
const LIQ_LONG = new PublicKey(mani.liquidator.portfolios.long), LIQ_SHORT = new PublicKey(mani.liquidator.portfolios.short);
const ck = new Checks();
const say = (l: string) => console.log(maskSecrets(l));
const smoke: any = (mani.smoke ??= { signatures: {} });
const save = () => writeManifest(MANI_PATH, mani);
async function send(label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 800_000): Promise<string> {
  await assertDevnet(conn);
  const s = await sendTx(conn, funder, ixs, signers, cu);
  smoke.signatures[label] = s; save();
  say(`    tx ${label}: ${s}`);
  await sleep(1200);
  return s;
}
const market = async (k: PublicKey) => parseMarket((await acct(conn, k))!);
const pfl = async (k: PublicKey) => parsePortfolio((await acct(conn, k))!);
const tokBal = async (k: PublicKey) => conn.getTokenAccountBalance(k, "confirmed").then((b) => BigInt(b.value.amount)).catch(() => 0n);
const namedKey = (name: string) => { const p = `${KEY_DIR}/${name}.json`; if (fs.existsSync(p)) return loadKp(p); const kp = Keypair.generate(); writeSecretFile(p, JSON.stringify(Array.from(kp.secretKey))); return kp; };
const cranker = (s: string) => pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(mani.markets[s].adapterCfg), percolator: P, market: MKT(s), feedId: mani.pythOracle.markets[s].feedId, symbol: s,
  shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "v2s", log: () => undefined });
const rentOf = (n: number) => conn.getMinimumBalanceForRentExemption(n);
/** conservation after a step + the insurance / insFronted of the named markets (also appended to smoke.ledger) */
async function cons(label: string, mkts: Record<string, PublicKey> = {}) {
  const c = await conservation(conn, P, DEX);
  const parts: string[] = [];
  for (const [n, k] of Object.entries(mkts)) { const m = await market(k); parts.push(`${n} I $${U(m.insurance)} F $${U(m.insFronted)}`); (smoke.ledger ??= []).push({ step: label, market: n, insurance: m.insurance.toString(), insFronted: m.insFronted.toString() }); }
  save();
  ck.ok(c.ok, `${label}: ${parts.length ? parts.join(" | ") + " | " : ""}V == SPL == C + I + R + F ${c.line}`);
  return c;
}
async function newPortfolio(label: string, owner: Keypair, amount: bigint): Promise<PublicKey> {
  const kp = Keypair.generate();
  await send(`pfl.${label}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rentOf(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
    initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: owner.publicKey }), depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount })], [kp, owner]);
  return kp.publicKey;
}
const OP_PARAMS: MarketParamsV2 = { initPrice: 100_000_000n, imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n, maxOi: 1_000_000_000_000n, exitWindow: 10n, maxStaleness: 400n, minMm: 1_000_000n, rewardRecipient: O };
/** an operator-oracle market (oracleAuth = rewardRecipient = funder) */
async function newMarket(label: string, params: MarketParamsV2): Promise<PublicKey> {
  const mKp = Keypair.generate();
  await send(`${label}.market`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mKp.publicKey, lamports: await rentOf(V2.sizes.market), space: V2.sizes.market, programId: P }),
    createMarketV2(P, { dex: DEX, market: mKp.publicKey, mint: MINT, oracleAuth: O, creator: O, params })], [mKp]);
  return mKp.publicKey;
}
const insDep = (label: string, mkt: PublicKey, amount: bigint) => send(label, [depositInsuranceV2(P, V, { market: mkt, depositor: O, sourceToken: fTok, amount })]);
const insWd = (label: string, mkt: PublicKey, amount: bigint) => send(label, [withdrawInsuranceV2(P, V, { market: mkt, insuranceAuth: O, destToken: fTok, amount })]);
/** operator-oracle market: walk the mark to `target` (one clamped UpdateOracle per slot); target == mark re-stamps the oracle */
async function walk(mkt: PublicKey, target: bigint) {
  for (let i = 0; i < 150; i++) {
    const m = await market(mkt);
    if (m.markPrice === target && i > 0) return m;
    const slot = BigInt(await conn.getSlot("confirmed"));
    const dt = slot > m.lastOracleSlot ? slot - m.lastOracleSlot : 1n;
    const px = m.markPrice === target ? target : clampPush(m.markPrice, target, m.maxMoveBps, dt);
    await sendTx(conn, funder, [updateOracle(P, { market: mkt, oracleAuth: O, price: px })], [], 200_000).catch(() => undefined);
    await sleep(700);
  }
  throw new Error("walk: the mark did not reach the target");
}
const touch = async (mkt: PublicKey) => walk(mkt, (await market(mkt)).markPrice);
async function waitSlotPast(target: bigint, why: string, keepFresh: PublicKey[] = []) {
  for (let first = true; ; first = false) {
    const cur = BigInt(await conn.getSlot("confirmed"));
    if (cur > target) return;
    if (first) say(`    waiting ${target - cur + 1n} slots (${why})`);
    for (const k of keepFresh) await touch(k);
    await sleep(Math.min(15_000, Number(target - cur) * 400 + 500));
  }
}
const rampWait = async (mkt: PublicKey, keepFresh: PublicKey[] = []) => { const m = await market(mkt); if (m.lastRampSlot > 0n) await waitSlotPast(m.lastRampSlot + RAMP_FRONT_COOLDOWN, "RAMP_FRONT_COOLDOWN after the oracle walk", keepFresh); };
async function states(pflKey: PublicKey) {
  const ps = portfolioState(pflKey, (await acct(conn, pflKey))!);
  const ms = new Map<string, ReturnType<typeof marketState>>();
  for (const l of ps.legs) if (l.side !== SIDE.FLAT && !ms.has(l.market)) ms.set(l.market, marketState(l.market, (await acct(conn, new PublicKey(l.market)))!));
  return { ps, ms, slot: BigInt(await conn.getSlot("confirmed")) + 1n };
}
/** the client's simulation of the portfolio's open leg on `mkt` at the next slot (all its markets loaded) */
async function predict(mkt: PublicKey, pflKey: PublicKey): Promise<LegEval> {
  const { ps, ms, slot } = await states(pflKey);
  const e = evaluatePortfolio(ps, ms, slot).find((x) => x.market === mkt.toBase58());
  if (!e) throw new Error(`predict: ${pflKey.toBase58()} has no open leg on ${mkt.toBase58()}`);
  return e;
}
/** the client's prediction of what WithdrawCollateral allows after every open leg is refreshed: capital + lockedMm - totalIm */
async function predictMaxWithdraw(pflKey: PublicKey) {
  const { ps, ms, slot } = await states(pflKey);
  const p = clonePfl(ps), mm = new Map([...ms].map(([k, m]) => [k, cloneMkt(m)]));
  for (const l of p.legs) if (l.side !== SIDE.FLAT) { const m = mm.get(l.market)!; simSettleLeg(m, p, l, slot, false); simSyncLegMargins(m, p, l, slot); }
  const total = p.capital + p.totalLockedMm;
  return { max: total > p.totalIm ? total - p.totalIm : 0n, total, totalIm: p.totalIm, totalMm: p.totalMm, capital: p.capital };
}
const eqOf = async (k: PublicKey) => { const p = await pfl(k); return p.capital + p.totalLockedMm; };
/** one live tick of the production liquidator keeper on the named operator markets; returns its masked log */
function keeperOnce(symbols: Record<string, PublicKey>, outFile: string): { status: number | null; log: string } {
  const smokeMani = `${path.dirname(MANI_PATH)}/proof/manifest-v2-devnet-liquidator.json`;
  fs.mkdirSync(path.dirname(smokeMani), { recursive: true });
  writeManifest(smokeMani, { ...mani, markets: { ...mani.markets, ...Object.fromEntries(Object.entries(symbols).map(([n, k]) => [n, { market: k.toBase58() }])) }, smoke: undefined, signatures: undefined });
  const tmp = fs.mkdtempSync("/tmp/lean-v2-smoke-");
  const out = spawnSync("npx", ["tsx", `${REPO}/scripts/_lean-liquidator.ts`, "--live", "--once"], { encoding: "utf8", cwd: REPO, maxBuffer: 1 << 24,
    env: { ...process.env, LEAN_MANIFEST: smokeMani, LEAN_RPC_URL: rpcUrl, LEAN_SYMBOLS: Object.keys(symbols).join(","), LIQUIDATOR_KEYPAIR: `${KEY_DIR}/liquidator.json`, BUDGET_DIR: `${tmp}/budget`, LOCK_FILE: `${tmp}/lock`, HEALTH_FILE: `${tmp}/health.json`, REFRESH_MIN_LOSS_USD: "1000000" } });
  const klog = maskSecrets(`${out.stdout ?? ""}${out.stderr ?? ""}`).split("\n").filter((l) => l && !/npm warn/.test(l));
  fs.writeFileSync(`${path.dirname(MANI_PATH)}/proof/${outFile}`, klog.join("\n") + "\n");
  for (const l of klog.filter((x) => /liquidator LIVE|policy:|LIQUIDATED|FAILED|ALARM|stats:/.test(x))) say(`    keeper| ${l.slice(0, 420)}`);
  return { status: out.status, log: klog.join("\n") };
}
const bilateral = async (label: string, mkt: PublicKey, long: [PublicKey, Keypair], short: [PublicKey, Keypair], mode: number, qty: bigint) =>
  send(label, (await withLegRefresh(conn, [trade(P, { dex: DEX, market: mkt, longPortfolio: long[0], longOwner: long[1].publicKey, shortPortfolio: short[0], shortOwner: short[1].publicKey, mode: mode as any, qty })], { percolator: P })).instructions,
    [long[1], short[1]].filter((k) => !k.publicKey.equals(O)));

// ============================================================================ 7 fronting (single market)
async function fronting() {
  say("\n[7 FRONTING on FRT (maxFrontBps 10000, insuranceAuth = funder wallet): front / withdraw while fronted / repay | bankrupt loser -> unpaid front | PIN REGRESSION]");
  const f: any = (smoke.frt ??= {});
  const INS = 20_000_000n, Q = 1_000_000n;
  if (!f.market) {
    const cm = createMarketV2(P, { dex: DEX, market: Keypair.generate().publicKey, mint: MINT, oracleAuth: O, creator: O, params: { ...OP_PARAMS, maxFrontBps: 10_000n, insuranceAuth: O } });
    ck.ok(cm.data.length === 155 && cm.data.readUInt16LE(121) === 10_000 && new PublicKey(cm.data.subarray(123, 155)).equals(O), `createMarketV2 with insuranceAuth: ${cm.data.length} B, maxFrontBps u16 @121, insuranceAuth @123`);
    f.market = (await newMarket("FRT", { ...OP_PARAMS, maxFrontBps: 10_000n, insuranceAuth: O })).toBase58(); save();
    await insDep("FRT.insurance", new PublicKey(f.market), INS);
    f.insDeposited = INS.toString(); f.ledger = { deposited: INS.toString(), withdrawn: "0" }; save();
  }
  const FRT = new PublicKey(f.market), loserKey = namedKey("smoke-loser"), M = { FRT };
  const led = (dep: bigint, wd: bigint) => { f.ledger.deposited = (BigInt(f.ledger.deposited) + dep).toString(); f.ledger.withdrawn = (BigInt(f.ledger.withdrawn) + wd).toString(); save(); };
  { const m = await market(FRT); ck.ok(m.abi === "v2" && m.maxFrontBps === 10_000n && m.insuranceAuth?.equals(O) === true && m.totalInsShares === 0n, `FRT market ${FRT.toBase58()}: 400 B, maxFrontBps ${m.maxFrontBps}, insuranceAuth ${m.insuranceAuth?.toBase58()} (the funder), no core shares, insurance $${U(m.insurance)}, insFronted $${U(m.insFronted)}`); }
  if (!f.winner) { f.winner = (await newPortfolio("FRT.winner", funder, 15_000_000n)).toBase58(); save(); }
  if (!f.loser) { f.loser = (await newPortfolio("FRT.loser", loserKey, 11_000_000n)).toBase58(); save(); }
  const W = new PublicKey(f.winner), L = new PublicKey(f.loser);
  if (!f.opened) { await walk(FRT, 100_000_000n); await bilateral("FRT.open", FRT, [W, funder], [L, loserKey], TRADE_MODE.OPEN, Q); f.opened = true; save(); }
  await cons("FRT start", M);

  // ---- A: front, withdraw everything that is left WHILE fronted, repay
  if (!f.roundA) {
    await walk(FRT, 103_000_000n); await rampWait(FRT, [FRT]);
    const m0 = await market(FRT), w0 = await eqOf(W), pW = await predict(FRT, W);
    const sigW = await send("FRT.A.refresh-winner", [refreshLeg(P, { dex: DEX, market: FRT, portfolio: W })]);
    const m1 = await market(FRT), w1 = await eqOf(W);
    ck.ok(m1.insFronted > 0n && m1.insFronted === pW.refresh.fronted && m0.insurance - m1.insurance === m1.insFronted && w1 - w0 === m1.insFronted,
      `A front: winner (long ${Q} from $100, mark $${U(m1.markPrice)}) refreshed BEFORE the loser: fronted $${U(m1.insFronted)} (client predicted $${U(pW.refresh.fronted)}); insurance $${U(m0.insurance)} -> $${U(m1.insurance)}, winner capital +$${U(w1 - w0)}`);
    await cons("A fronted", M);
    // who can withdraw, and how much, while a front is outstanding
    const foreign = await simulate(conn, O, [withdrawInsuranceV2(P, V, { market: FRT, insuranceAuth: loserKey.publicKey, destToken: fTok, amount: 1n })]);
    const over = await simulate(conn, O, [withdrawInsuranceV2(P, V, { market: FRT, insuranceAuth: O, destToken: fTok, amount: m1.insurance + 1n })]);
    const all = await simulate(conn, O, [withdrawInsuranceV2(P, V, { market: FRT, insuranceAuth: O, destToken: fTok, amount: m1.insurance })]);
    const anyDep = await simulate(conn, O, [depositInsuranceV2(P, V, { market: FRT, depositor: O, sourceToken: fTok, amount: 1n })]);
    ck.ok(foreign.code === 102 && over.code === 108 && all.ok, `while insFronted $${U(m1.insFronted)}: WithdrawInsurance signed by another key simulates ${foreign.name}; insuranceAuth for I + 1 atom simulates ${over.name}; insuranceAuth for ALL of I ($${U(m1.insurance)}) simulates ${all.name} (4fcb8ac: 119); a deposit while fronted simulates ${anyDep.name}`);
    const t0 = await tokBal(fTok);
    const sigX = await insWd("FRT.A.withdraw-all-while-fronted", FRT, m1.insurance); led(0n, m1.insurance);
    const m2 = await market(FRT), t1 = await tokBal(fTok);
    ck.ok(m2.insurance === 0n && m2.insFronted === m1.insFronted && t1 - t0 === m1.insurance, `A withdraw while fronted: insuranceAuth took ALL $${U(t1 - t0)}: insurance $${U(m2.insurance)}, insFronted still $${U(m2.insFronted)} (the fronted money is NOT withdrawable: it is in the winner's capital)`);
    await cons("A fronted, insurance withdrawn", M);
    const pL = await predict(FRT, L);
    const sigL = await send("FRT.A.refresh-loser", [refreshLeg(P, { dex: DEX, market: FRT, portfolio: L })]);
    const m3 = await market(FRT);
    ck.ok(m3.insFronted === 0n && m3.insurance === m1.insFronted && pL.refresh.repaid === m1.insFronted && m3.lastRampSlot === m2.lastRampSlot && m3.deficitMode === 0,
      `A repay: the loser's refresh repays $${U(m1.insFronted)} (client predicted $${U(pL.refresh.repaid)}) INTO I_m: insurance $${U(m2.insurance)} -> $${U(m3.insurance)}, insFronted $${U(m3.insFronted)}; no ramp stamp`);
    await cons("A repaid", M);
    await insDep("FRT.A.redeposit", FRT, INS - m3.insurance); led(INS - m3.insurance, 0n);
    f.roundA = { mark: m1.markPrice.toString(), fronted: m1.insFronted.toString(), predictedFronted: pW.refresh.fronted.toString(), withdrawnWhileFronted: m1.insurance.toString(), repaid: m1.insFronted.toString(), predictedRepaid: pL.refresh.repaid.toString(),
      sims: { foreignSigner: foreign.name, overI: over.name, allOfI: all.name }, sigWinner: sigW, sigWithdraw: sigX, sigLoser: sigL }; save();
    await cons("A insurance back at $20", M);
  }

  // ---- B: front + bankrupt loser -> unpaid front; PIN REGRESSION
  if (!f.roundB) {
    await walk(FRT, 113_000_000n); await rampWait(FRT, [FRT]);
    const m0 = await market(FRT), w0 = await eqOf(W), l0 = await eqOf(L), pW = await predict(FRT, W), pL0 = await predict(FRT, L);
    const rL = await simulate(conn, O, [refreshLeg(P, { dex: DEX, market: FRT, portfolio: L })]);
    ck.ok(!pL0.refreshOk && pL0.liq.settle.badDebt > 0n && rL.code === 107, `B: at $${U(m0.markPrice)} the loser (capital $${U(l0)}) is BANKRUPT: client bad debt $${U(pL0.liq.settle.badDebt)}, RefreshLeg simulates ${rL.name}`);
    const sigW = await send("FRT.B.refresh-winner", [refreshLeg(P, { dex: DEX, market: FRT, portfolio: W })]);
    const m1 = await market(FRT), w1 = await eqOf(W);
    ck.ok(m1.insFronted > 0n && m1.insFronted === pW.refresh.fronted && m0.insurance - m1.insurance === m1.insFronted && w1 - w0 === m1.insFronted,
      `B front: winner refreshed first: fronted $${U(m1.insFronted)} (client predicted $${U(pW.refresh.fronted)}); insurance $${U(m0.insurance)} -> $${U(m1.insurance)}`);
    await cons("B fronted", M);
    const sigX = await insWd("FRT.B.withdraw-all-while-fronted", FRT, m1.insurance); led(0n, m1.insurance);
    const m1b = await market(FRT);
    ck.ok(m1b.insurance === 0n && m1b.insFronted === m1.insFronted, `B: insuranceAuth withdrew the remaining $${U(m1.insurance)} while $${U(m1.insFronted)} is fronted: insurance $0, insFronted $${U(m1b.insFronted)}`);
    await cons("B fronted, insurance withdrawn", M);
    const pL = await predict(FRT, L), dec = decideLiquidation(pL, marketState(FRT, (await acct(conn, FRT))!), { ...DEFAULT_LIQUIDATOR_POLICY, takeover: true });
    ck.ok(dec.action === "liquidate" && dec.mode === 0 && pL.liq.settle.writtenOff === 0n && pL.liq.settle.shortfall === pL.liq.settle.badDebt && pL.liq.settle.frontUnpaid === m1.insFronted - pL.liq.settle.repaid,
      `client: ${dec.action} mode ${dec.mode} [${dec.reason}] — bad debt $${U(pL.liq.settle.badDebt)} = ADL shortfall, repays $${U(pL.liq.settle.repaid)}, insFronted left unpaid $${U(pL.liq.settle.frontUnpaid)}`);
    const t0 = await tokBal(fTok);
    const sigQ = await send("FRT.B.liquidate-loser", [liquidate(P, V, { market: FRT, portfolio: L, liquidatorToken: fTok, mode: 0, reqQty: 0n })]);
    const m2 = await market(FRT), l2 = await eqOf(L), t1 = await tokBal(fTok);
    ck.ok(m2.insFronted === pL.liq.settle.frontUnpaid && m2.insFronted > 0n && m2.insurance === pL.liq.settle.repaid && l2 === 0n && m2.deficitMode === 1 && m2.oiLong === 0n && m2.oiShort === 0n && t1 - t0 === pL.liq.liqFee,
      `B bankruptcy: Liquidate mode 0 took the loser's last $${U(l0)}: repaid $${U(m2.insurance)} into I_m (predicted $${U(pL.liq.settle.repaid)}), liq fee $${U(t1 - t0)}; insFronted $${U(m1.insFronted)} -> $${U(m2.insFronted)} UNPAID (predicted $${U(pL.liq.settle.frontUnpaid)}); deficitMode ${m2.deficitMode}, oi ${m2.oiLong}/${m2.oiShort}`);
    if (process.env.CAPTURE_FIXTURE === "1") { // a real ba9b7d8 market with an UNPAID front
      const fp = `${REPO}/tests/lean/fixtures/v2-devnet.json`, fxj = JSON.parse(fs.readFileSync(fp, "utf8"));
      fxj.accounts.marketFronted = (await acct(conn, FRT))!.toString("hex");
      fxj.known.fronted = { market: FRT.toBase58(), insFronted: m2.insFronted.toString(), insurance: m2.insurance.toString(), insuranceAuth: O.toBase58(), note: "operator-oracle smoke market right after the bankrupt loser's Liquidate mode 0" };
      fs.writeFileSync(fp, JSON.stringify(fxj, null, 1) + "\n");
      say("    captured accounts.marketFronted into tests/lean/fixtures/v2-devnet.json");
    }
    await cons("B after the bankruptcy", M);
    const sigC = await send("FRT.B.clear-dead-leg", [clearDeadLeg(P, { dex: DEX, market: FRT, portfolio: W })]);
    const m3 = await market(FRT);
    ck.ok(m3.rawBasisLong === 0n && m3.rawBasisShort === 0n && m3.activeLegs === 0n && m3.totalPosPnl === 0n && m3.insFronted === m2.insFronted && m3.status === STATUS.ACTIVE,
      `ClearDeadLeg on the winner: market EMPTY and ACTIVE, insFronted still $${U(m3.insFronted)} (the 4fcb8ac pin state)`);
    // PIN REGRESSION
    const t2 = await tokBal(fTok);
    const sigP = await insWd("FRT.B.PIN-withdraw-with-unpaid-front", FRT, m3.insurance); led(0n, m3.insurance);
    const m4 = await market(FRT), t3 = await tokBal(fTok);
    const L0 = f.ledger, lost = BigInt(L0.deposited) - BigInt(L0.withdrawn);
    ck.ok(t3 - t2 === m3.insurance && m4.insurance === 0n && m4.insFronted === m3.insFronted && lost === m3.insFronted,
      `PIN REGRESSION: with $${U(m3.insFronted)} of UNPAID front on the empty ACTIVE market, WithdrawInsurance paid the whole remaining $${U(t3 - t2)} (4fcb8ac: 119 until resolve). Insurance owner: deposited $${U(BigInt(L0.deposited))}, withdrew $${U(BigInt(L0.withdrawn))}: LOSS $${U(lost)} == the unpaid front (kept by the winner: +$${U(w1 - w0)} for a loser who could pay $${U(l0)})`);
    await cons("B pin regression: all insurance withdrawn, front unpaid", M);
    // insurance put in AFTER the bankruptcy: is it touched by the write-off at resolve? (checked in section 9)
    await insDep("FRT.B.deposit-after-bankruptcy", FRT, 5_000_000n); led(5_000_000n, 0n);
    await cons("B $5 deposited next to the unpaid front", M);
    f.roundB = { mark: m0.markPrice.toString(), fronted: m1.insFronted.toString(), predictedFronted: pW.refresh.fronted.toString(), loserCapital: l0.toString(), badDebt: pL.liq.settle.badDebt.toString(), repaid: m2.insurance.toString(), predictedRepaid: pL.liq.settle.repaid.toString(),
      unpaid: m2.insFronted.toString(), predictedUnpaid: pL.liq.settle.frontUnpaid.toString(), pinWithdrawn: (t3 - t2).toString(), ownerLoss: lost.toString(), winnerGain: (w1 - w0).toString(), sigWinner: sigW, sigWithdraw: sigX, sigLiquidate: sigQ, sigClear: sigC, sigPinWithdraw: sigP }; save();
  }
}

// ============================================================================ 8 cross margin + fronting on two operator markets
async function cross() {
  say("\n[8 CROSS + FRONTING on XA / XB (operator oracles, maxFrontBps 10000, $20 insurance each, insuranceAuth = funder)]");
  const x: any = (smoke.cross ??= {});
  const INS = 20_000_000n, Q = 1_000_000n, H = 500_000n;
  const xKey = namedKey("smoke-cross"), yKey = namedKey("smoke-cross2");
  if (!x.XA) { x.XA = (await newMarket("XA", { ...OP_PARAMS, maxStaleness: 9000n, maxFrontBps: 10_000n, insuranceAuth: O })).toBase58(); save(); await insDep("XA.insurance", new PublicKey(x.XA), INS); }
  if (!x.XB) { x.XB = (await newMarket("XB", { ...OP_PARAMS, maxFrontBps: 10_000n, insuranceAuth: O })).toBase58(); x.xbLedger = { deposited: INS.toString(), withdrawn: "0" }; save(); await insDep("XB.insurance", new PublicKey(x.XB), INS); }
  const XA = new PublicKey(x.XA), XB = new PublicKey(x.XB), M = { XA, XB };
  if (!x.X) { x.X = (await newPortfolio("cross.X", xKey, 25_000_000n)).toBase58(); save(); }
  if (!x.CP) { x.CP = (await newPortfolio("cross.CP", funder, 90_000_000n)).toBase58(); save(); }
  const X = new PublicKey(x.X), CP = new PublicKey(x.CP);
  const fresh = async () => { await touch(XA); await touch(XB); };
  /** the liquidator portfolio (the keeper uses whichever of its two can take the leg) holding a short XB leg */
  const xbHolder = async () => { for (const key of [LIQ_LONG, LIQ_SHORT]) { const leg = (await pfl(key)).legs.find((l) => l.market.equals(XB) && l.side === SIDE.SHORT && l.rawBasis > 0n); if (leg) return { key, leg }; } return null; };
  const wdSim = async (k: PublicKey, owner: PublicKey, amount: bigint, refresh: boolean) => {
    const ix = withdrawCollateral(P, V, { portfolio: k, owner, destToken: fTok, amount });
    return simulate(conn, O, refresh ? (await withLegRefresh(conn, [ix], { percolator: P })).instructions : [ix]);
  };

  // ---- 8.1 one portfolio, two markets: shared margin and the withdraw limit
  if (!x.opened) {
    await walk(XA, 100_000_000n); await walk(XB, 100_000_000n);
    await bilateral("X.open-long-XA", XA, [X, xKey], [CP, funder], TRADE_MODE.OPEN, Q);
    await fresh();
    await bilateral("X.open-short-XB", XB, [CP, funder], [X, xKey], TRADE_MODE.OPEN, Q);
    x.opened = true; save();
  }
  if (!x.shared) {
    await fresh();
    const p = await pfl(X), open = p.legs.filter((l) => l.side !== SIDE.FLAT), pm = await predictMaxWithdraw(X);
    const sMm = open.reduce((a, l) => a + l.cachedMm, 0n), sIm = open.reduce((a, l) => a + l.cachedIm, 0n), sLock = open.reduce((a, l) => a + l.lockedMm, 0n);
    ck.ok(open.length === 2 && p.totalMm === sMm && p.totalIm === sIm && p.totalLockedMm === sLock, `X ${X.toBase58()}: ONE portfolio, legs long XA ${Q} + short XB ${Q}; totalMm $${U(p.totalMm)} = Σ leg MM, totalIm $${U(p.totalIm)} = Σ leg IM, locked $${U(p.totalLockedMm)}, free capital $${U(p.capital)}`);
    const [noRef, okMax, over] = [await wdSim(X, xKey.publicKey, 1n, false), await wdSim(X, xKey.publicKey, pm.max, true), await wdSim(X, xKey.publicKey, pm.max + 1n, true)];
    ck.ok(!noRef.ok && okMax.ok && over.code === 107, `withdraw limit (client: capital + lockedMm $${U(pm.total)} - totalIm $${U(pm.totalIm)} = $${U(pm.max)}): withdrawing 1 atom WITHOUT refreshing the legs simulates ${noRef.name}; $${U(pm.max)} with both legs refreshed simulates ${okMax.name}; 1 atom more simulates ${over.name}`);
    x.shared = { totalMm: p.totalMm.toString(), totalIm: p.totalIm.toString(), maxWithdraw: pm.max.toString(), sims: { noRefresh: noRef.name, max: okMax.name, maxPlus1: over.name } }; save();
    await cons("8.1 cross portfolio opened", M);
  }

  // ---- 8.2 XA up: the cross winner's leg is paid by fronting; the loser (CP) repays
  if (!x.front) {
    await walk(XA, 103_000_000n); await rampWait(XA, [XA, XB]); await fresh();
    const a0 = await market(XA), p0 = await pfl(X), pW = await predict(XA, X);
    const sigW = await send("X.refresh-winning-XA-leg", [refreshLeg(P, { dex: DEX, market: XA, portfolio: X })]);
    const a1 = await market(XA), p1 = await pfl(X);
    ck.ok(a1.insFronted > 0n && a1.insFronted === pW.refresh.fronted && a0.insurance - a1.insurance === a1.insFronted && (p1.capital + p1.totalLockedMm) - (p0.capital + p0.totalLockedMm) === a1.insFronted,
      `8.2 cross winner fronted: X's XA leg (+$${U(pW.pnl)}) refreshed while its loser CP is unrefreshed: XA insurance fronts $${U(a1.insFronted)} (client predicted $${U(pW.refresh.fronted)}): XA insurance $${U(a0.insurance)} -> $${U(a1.insurance)}; X free capital $${U(p0.capital)} -> $${U(p1.capital)} (shared by BOTH legs)`);
    await cons("8.2 X fronted on XA", M);
    // ---- 8.3 XB up: X's other leg is under water. What can X take out?
    await walk(XB, 103_000_000n); await fresh();
    const pB = await predict(XB, X), pm = await predictMaxWithdraw(X), p2 = await pfl(X);
    const [noRef, okMax, over] = [await wdSim(X, xKey.publicKey, a1.insFronted, false), await wdSim(X, xKey.publicKey, pm.max, true), await wdSim(X, xKey.publicKey, pm.max + 1n, true)];
    ck.ok(pB.pnl < 0n && !noRef.ok && okMax.ok && over.code === 107,
      `8.3 loser leg in the same portfolio: X's XB leg is at $${U(pB.pnl)} unsettled, free capital $${U(p2.capital)} includes the fronted $${U(a1.insFronted)}. Withdrawing the fronted $${U(a1.insFronted)} WITHOUT refreshing simulates ${noRef.name} (every open leg must be refreshed in the slot: the XB loss is settled first). With both legs refreshed the limit is the NET: client max $${U(pm.max)} (equity $${U(pm.total)} - totalIm $${U(pm.totalIm)}) simulates ${okMax.name}, 1 atom more simulates ${over.name}`);
    const t0 = await tokBal(fTok), amt = pm.max > 1_000_000n ? 1_000_000n : pm.max;
    const sigD = await send("X.withdraw-1usd-with-loser-leg-open", (await withLegRefresh(conn, [withdrawCollateral(P, V, { portfolio: X, owner: xKey.publicKey, destToken: fTok, amount: amt })], { percolator: P })).instructions, [xKey]);
    const t1 = await tokBal(fTok), b1 = await market(XB), p3 = await pfl(X);
    ck.ok(t1 - t0 === amt && p3.capital + p3.totalLockedMm >= p3.totalIm, `X withdrew $${U(t1 - t0)} with the loser leg open (its loss $${U(-pB.pnl)} was settled in the same tx: XB R_m $${U(b1.realizedPool)}); equity $${U(p3.capital + p3.totalLockedMm)} >= totalIm $${U(p3.totalIm)}`);
    await cons("8.3 X withdrew within net equity", M);
    // CP: loser on XA repays the front; winner on XB is paid from R_m
    const pCA = await predict(XA, CP);
    const sigL = await send("CP.refresh-XA-repay", [refreshLeg(P, { dex: DEX, market: XA, portfolio: CP })]);
    const a2 = await market(XA);
    ck.ok(a2.insFronted === 0n && a2.insurance === a0.insurance && pCA.refresh.repaid === a1.insFronted, `8.2 repay: CP (the XA loser) refreshed: repaid $${U(a1.insFronted)} (client predicted $${U(pCA.refresh.repaid)}); XA insurance back at $${U(a2.insurance)}, insFronted $${U(a2.insFronted)}`);
    await send("CP.refresh-XB", [refreshLeg(P, { dex: DEX, market: XB, portfolio: CP })]);
    x.front = { fronted: a1.insFronted.toString(), predictedFronted: pW.refresh.fronted.toString(), repaid: a1.insFronted.toString(), predictedRepaid: pCA.refresh.repaid.toString(), xbLegPnl: pB.pnl.toString(), maxWithdraw: pm.max.toString(),
      sims: { frontedCashNoRefresh: noRef.name, max: okMax.name, maxPlus1: over.name }, sigWinner: sigW, sigWithdraw: sigD, sigRepay: sigL }; save();
    await cons("8.2 CP repaid XA", M);
  }

  // ---- 8.4 XB further up: X solvent but under-margined -> mode-1 takeover by the keeper (cross portfolio, sibling leg in the bundle)
  if (!x.takeover) {
    let ev: LegEval | null = null;
    for (let px = (await market(XB)).markPrice; px < 135_000_000n; ) {
      await touch(XA);
      ev = await predict(XB, X);
      if (ev.liq.liquidatable) break;
      px += 1_000_000n; await walk(XB, px);
    }
    if (!ev?.liq.liquidatable) throw new Error("8.4: X never became liquidatable");
    await fresh(); ev = await predict(XB, X);
    const b0 = await market(XB), dec = decideLiquidation(ev, marketState(XB, (await acct(conn, XB))!), { ...DEFAULT_LIQUIDATOR_POLICY, takeover: true });
    const r0 = await simulate(conn, O, (await withLegRefresh(conn, [liquidate(P, V, { market: XB, portfolio: X, liquidatorToken: fTok, mode: 0, reqQty: 0n })], { percolator: P })).instructions);
    ck.ok(ev.liq.settle.shortfall === 0n && ev.takeoverOnly === true && dec.action === "liquidate" && dec.mode === 1 && ev.siblings.length === 1 && !r0.ok,
      `8.4 at XB $${U(b0.markPrice)}: X's short XB leg is SOLVENT and under-margined (client: eq $${U(ev.liq.eq)} < MM $${U(ev.liq.mm)}, shortfall 0, ${ev.siblings.length} sibling step for its XA leg) -> decision ${dec.action} mode ${dec.mode}; mode 0 simulates ${r0.name}`);
    const k = keeperOnce({ XA, XB }, "3b-liquidator-keeper-cross-takeover.txt");
    await sleep(2000);
    const b1 = await market(XB), pX = await pfl(X), h = await xbHolder();
    ck.ok(k.status === 0 && /LIQUIDATED mode 1/.test(k.log) && !!h && h.leg.rawBasis === ev.liq.rawClose && !pX.legs.some((l) => l.market.equals(XB) && l.side !== SIDE.FLAT) && pX.legs.some((l) => l.market.equals(XA) && l.side === SIDE.LONG),
      `keeper exit ${k.status}: LIQUIDATED mode 1 — liquidator portfolio ${h?.key.toBase58()} now holds short ${h?.leg.rawBasis} XB (client predicted rawClose ${ev.liq.rawClose}); X keeps its long XA leg, equity $${U(pX.capital + pX.totalLockedMm)}`);
    ck.ok(b1.adlLong === ADL_ONE && b1.adlShort === ADL_ONE && b1.oiLong === b0.oiLong && b1.deficitMode === 0 && b1.insFronted === 0n, `XB untouched by the takeover: adl ${b1.adlLong}/${b1.adlShort}, oi ${b1.oiLong}/${b1.oiShort}, deficitMode 0, insurance $${U(b1.insurance)}`);
    x.takeover = { holder: h?.key.toBase58() ?? null, mark: b0.markPrice.toString(), eq: ev.liq.eq.toString(), mm: ev.liq.mm.toString(), rawClose: ev.liq.rawClose.toString(), mode0: r0.name, sig: /LIQUIDATED mode 1[^\n]*?([1-9A-HJ-NP-Za-km-z]{86,88})/.exec(k.log)?.[1] ?? null }; save();
    await cons("8.4 cross takeover", M);
  }

  // (resume of a run whose first pass looked for the taken-over leg in the wrong liquidator portfolio: re-verify it now)
  if (x.takeover && !x.takeover.holder && !x.xbFlat) {
    const h = await xbHolder(), pX = await pfl(X);
    ck.ok(!!h && h.leg.rawBasis === BigInt(x.takeover.rawClose) && !pX.legs.some((l) => l.market.equals(XB) && l.side !== SIDE.FLAT) && pX.legs.some((l) => l.market.equals(XA) && l.side === SIDE.LONG),
      `8.4 re-verified: liquidator portfolio ${h?.key.toBase58()} holds the taken-over short ${h?.leg.rawBasis} XB (client predicted rawClose ${x.takeover.rawClose}); X keeps only its long XA leg`);
    x.takeover.holder = h?.key.toBase58() ?? null; save();
  }
  // ---- 8.5 empty XB (the liquidator's short vs CP's long), then Y = long XA + long XB with little capital
  if (!x.xbFlat) {
    await fresh();
    const h = await xbHolder();
    if (h) await bilateral("XB.close-liquidator-vs-CP", XB, [CP, funder], [h.key, liqKey], TRADE_MODE.CLOSE, h.leg.rawBasis);
    for (const [n, k] of [["CP", CP], ["liquidator.long", LIQ_LONG], ["liquidator.short", LIQ_SHORT], ["X", X]] as const) { const ixs = await realizeFlatLegs(conn, k, { percolator: P }); if (ixs.length) await send(`XB.realize.${n}`, ixs); }
    const b = await market(XB);
    ck.ok(b.oiLong === 0n && b.oiShort === 0n && b.insFronted === 0n && b.insurance === INS, `XB emptied: oi ${b.oiLong}/${b.oiShort}, insurance $${U(b.insurance)}, R_m ${b.realizedPool}, P+ ${b.totalPosPnl}`);
    if (b.oiLong !== 0n) throw new Error("8.5: XB is not empty");
    x.xbFlat = true; save();
    await cons("8.5 XB emptied", M);
  }
  if (!x.Y) { x.Y = (await newPortfolio("cross.Y", yKey, 13_000_000n)).toBase58(); save(); }
  const Y = new PublicKey(x.Y);
  if (!x.yOpened) {
    const has = async (mkt: PublicKey) => (await pfl(Y)).legs.some((l) => l.market.equals(mkt) && l.side !== SIDE.FLAT);
    await fresh();
    if (!(await has(XA))) await bilateral("Y.open-long-XA", XA, [Y, yKey], [CP, funder], TRADE_MODE.OPEN, H);
    await fresh();
    if (!(await has(XB))) await bilateral("Y.open-long-XB", XB, [Y, yKey], [CP, funder], TRADE_MODE.OPEN, H);
    x.yOpened = { xbMark: (await market(XB)).markPrice.toString() }; save();
    await cons("8.5 Y opened (long XA + long XB)", M);
  }
  if (!x.bankrupt) {
    const led = (dep: bigint, wd: bigint) => { x.xbLedger.deposited = (BigInt(x.xbLedger.deposited) + dep).toString(); x.xbLedger.withdrawn = (BigInt(x.xbLedger.withdrawn) + wd).toString(); save(); };
    // walk XB down until Y's XB leg is bankrupt by at least $1.5
    let ev: LegEval | null = null;
    for (let px = (await market(XB)).markPrice; px > 60_000_000n; ) {
      await touch(XA);
      ev = await predict(XB, Y);
      if (!ev.refreshOk && ev.liq.settle.badDebt >= 1_500_000n) break;
      px -= 1_000_000n; await walk(XB, px);
    }
    await rampWait(XB, [XA, XB]); await fresh();
    const b0 = await market(XB), y0 = await pfl(Y), c0 = await eqOf(CP), pC = await predict(XB, CP);
    ev = await predict(XB, Y);
    const rY = await simulate(conn, O, [refreshLeg(P, { dex: DEX, market: XB, portfolio: Y })]);
    ck.ok(!ev.refreshOk && ev.liq.settle.badDebt > 0n && rY.code === 107, `8.5 at XB $${U(b0.markPrice)} (Y opened at $${U(BigInt(x.yOpened.xbMark))}): Y (capital $${U(y0.capital)}, locked $${U(y0.totalLockedMm)} over 2 legs) is BANKRUPT on XB: client bad debt $${U(ev.liq.settle.badDebt)} (its XA leg's locked margin is not available to XB), RefreshLeg simulates ${rY.name}`);
    const sigW = await send("CP.refresh-winning-XB-leg", [refreshLeg(P, { dex: DEX, market: XB, portfolio: CP })]);
    const b1 = await market(XB), c1 = await eqOf(CP);
    ck.ok(b1.insFronted > 0n && b1.insFronted === pC.refresh.fronted && b0.insurance - b1.insurance === b1.insFronted && c1 - c0 === b1.insFronted,
      `8.5 front: CP (cross portfolio, winner on XB) refreshed first: XB insurance fronts $${U(b1.insFronted)} (client predicted $${U(pC.refresh.fronted)}): insurance $${U(b0.insurance)} -> $${U(b1.insurance)}`);
    await cons("8.5 CP fronted on XB", M);
    const sigX = await insWd("XB.withdraw-all-while-fronted", XB, b1.insurance); led(0n, b1.insurance);
    await cons("8.5 XB insurance withdrawn while fronted", M);
    await fresh();
    const pY = await predict(XB, Y), dec = decideLiquidation(pY, marketState(XB, (await acct(conn, XB))!), { ...DEFAULT_LIQUIDATOR_POLICY, takeover: true });
    ck.ok(dec.action === "liquidate" && dec.mode === 0 && pY.liq.settle.shortfall === pY.liq.settle.badDebt, `client: ${dec.action} mode ${dec.mode} [${dec.reason}]: bad debt $${U(pY.liq.settle.badDebt)}, repays $${U(pY.liq.settle.repaid)}, unpaid front $${U(pY.liq.settle.frontUnpaid)}, ${pY.siblings.length} sibling step (Y's XA leg)`);
    const k = keeperOnce({ XA, XB }, "3c-liquidator-keeper-cross-bankrupt.txt");
    await sleep(2000);
    const b2 = await market(XB), y2 = await pfl(Y);
    ck.ok(k.status === 0 && /LIQUIDATED mode 0/.test(k.log) && b2.insFronted === pY.liq.settle.frontUnpaid && b2.insFronted > 0n && b2.insurance === pY.liq.settle.repaid && b2.deficitMode === 1 && !y2.legs.some((l) => l.market.equals(XB) && l.side !== SIDE.FLAT) && y2.legs.some((l) => l.market.equals(XA) && l.side === SIDE.LONG),
      `keeper exit ${k.status}: LIQUIDATED mode 0 (bankrupt leg of a cross portfolio): repaid $${U(b2.insurance)} (predicted $${U(pY.liq.settle.repaid)}), insFronted $${U(b1.insFronted)} -> $${U(b2.insFronted)} UNPAID (predicted $${U(pY.liq.settle.frontUnpaid)}); deficitMode ${b2.deficitMode}, oi ${b2.oiLong}/${b2.oiShort}; Y keeps its XA leg (locked $${U(y2.totalLockedMm)}, capital $${U(y2.capital)})`);
    await cons("8.5 Y liquidated: unpaid front on XB", M);
    if (b2.oiLong === 0n && b2.oiShort === 0n && b2.rawBasisShort > 0n) await send("CP.clear-dead-XB-leg", [clearDeadLeg(P, { dex: DEX, market: XB, portfolio: CP })]);
    const b3 = await market(XB);
    if (b3.insurance > 0n) { await insWd("XB.PIN-withdraw-with-unpaid-front", XB, b3.insurance); led(0n, b3.insurance); }
    const b4 = await market(XB), lost = BigInt(x.xbLedger.deposited) - BigInt(x.xbLedger.withdrawn);
    ck.ok(b4.insurance === 0n && b4.status === STATUS.ACTIVE && lost === b4.insFronted, `XB insurance owner: deposited $${U(BigInt(x.xbLedger.deposited))}, withdrew $${U(BigInt(x.xbLedger.withdrawn))} (all of it with a front outstanding, market ACTIVE): LOSS $${U(lost)} == the unpaid front $${U(b4.insFronted)}`);
    x.bankrupt = { mark: b0.markPrice.toString(), fronted: b1.insFronted.toString(), predictedFronted: pC.refresh.fronted.toString(), badDebt: pY.liq.settle.badDebt.toString(), repaid: b2.insurance.toString(), predictedRepaid: pY.liq.settle.repaid.toString(),
      unpaid: b2.insFronted.toString(), predictedUnpaid: pY.liq.settle.frontUnpaid.toString(), ownerLoss: lost.toString(), sigWinner: sigW, sigWithdraw: sigX, sig: /LIQUIDATED mode 0[^\n]*?([1-9A-HJ-NP-Za-km-z]{86,88})/.exec(k.log)?.[1] ?? null }; save();
    await cons("8.5 XB: all insurance withdrawn, front unpaid", M);
  }
}

// ============================================================================ 9 resolve = write-off
async function resolveWriteOff() {
  say("\n[9 RESOLVE: oracle left stale -> StartWindDown -> ResolveMarket zeroes insFronted (the write-off)]");
  const jobs: [string, any, PublicKey][] = [["FRT", smoke.frt, new PublicKey(smoke.frt.market)], ["XB", smoke.cross, new PublicKey(smoke.cross.XB)]];
  for (const [name, rec, mkt] of jobs) {
    if (rec.resolved) continue;
    const m0 = await market(mkt);
    if (m0.status === STATUS.ACTIVE) {
      ck.ok(m0.oiLong === 0n && m0.rawBasisLong === 0n && m0.rawBasisShort === 0n, `${name}: empty (oi 0, raw basis ${m0.rawBasisLong}/${m0.rawBasisShort}, legs ${m0.activeLegs}), insurance $${U(m0.insurance)}, insFronted $${U(m0.insFronted)}`);
      const early = await simulate(conn, O, [startWindDown(P, { market: mkt, caller: O })]);
      if (BigInt(await conn.getSlot("confirmed")) <= m0.lastOracleSlot + m0.maxStaleness) ck.ok(!early.ok, `${name}: StartWindDown while the oracle is fresh simulates ${early.name} (an unpaid front cannot be written off while anybody keeps the oracle alive)`);
      await waitSlotPast(m0.lastOracleSlot + m0.maxStaleness, `${name} operator oracle going stale (maxStaleness ${m0.maxStaleness})`, name === "XB" ? [] : []);
      await send(`${name}.start-wind-down`, [startWindDown(P, { market: mkt, caller: O })]);
    }
    const sR = await send(`${name}.resolve`, [resolveMarket(P, { dex: DEX, market: mkt })]);
    const m1 = await market(mkt);
    ck.ok(m1.status === STATUS.RESOLVED && m0.insFronted > 0n && m1.insFronted === 0n && m1.insurance === m0.insurance,
      `${name}: RESOLVED: insFronted $${U(m0.insFronted)} -> $${U(m1.insFronted)} (written off; nobody is charged for it any more), insurance $${U(m0.insurance)} -> $${U(m1.insurance)} (the write-off takes NOTHING from what is in I_m)`);
    if (m1.insurance > 0n) {
      const t0 = await tokBal(fTok);
      await insWd(`${name}.withdraw-after-resolve`, mkt, m1.insurance);
      ck.ok((await tokBal(fTok)) - t0 === m1.insurance, `${name}: insuranceAuth withdrew the remaining $${U(m1.insurance)} from the RESOLVED market`);
    }
    rec.resolved = { writtenOff: m0.insFronted.toString(), insuranceAtResolve: m0.insurance.toString(), sigResolve: sR }; save();
    await cons(`9 ${name} resolved`, { [name]: mkt });
  }
}

async function run() {
  say("\n[0 programs, dual-ABI read]");
  for (const [name, id] of [["percolator", P], ["oracle_adapter", ADP], ["reward_module", RM], ["insurance_module", INSM], ["oracle_amm_matcher", AMM]] as const) {
    const h = await programCodeHash(conn, id, V2_CODE[name].len);
    ck.ok(!!h && h.sha256 === V2_CODE[name].sha256 && h.restZero, `${name} ${id.toBase58()}: on-chain sha256 ${h?.sha256.slice(0, 16)}… == ba9b7d8 build`);
  }
  ck.ok(ORACLE_AMM_CODE["ba9b7d8"].sha256 === V2_CODE.oracle_amm_matcher.sha256, "client OracleAmm revision table knows the v2 matcher (ba9b7d8)");
  { // the r4 mirror on devnet (e3e534d programs) read by the SAME client, next to the v2 deployment
    const r4 = readManifest(R4_PATH), P4 = new PublicKey(r4.percolator), D4 = new PublicKey(r4.dex);
    ck.ok(manifestAbi(r4) === "r4", `r4 mirror manifest ${path.basename(R4_PATH)}: no abi stamp -> "r4"`);
    const d4 = parseDex((await acct(conn, D4))!), c4 = await conservation(conn, P4, D4);
    ck.ok(d4.abi === "r4" && c4.ok, `r4 mirror DEX ${D4.toBase58()} (208 B, abi r4): V == SPL == C + I + R + S + F ${c4.line}`);
    for (const s of SYMS) {
      const m4 = parseMarket((await acct(conn, new PublicKey(r4.markets[s].market)))!), a4 = parseAdapterConfig((await acct(conn, new PublicKey(r4.pythOracle.markets[s].adapterCfg)))!);
      ck.ok(m4.abi === "r4" && m4.dex.equals(D4) && m4.oracleAuth.toBase58() === r4.markets[s].oracleAuth && m4.insuranceAuth === undefined && a4.abi === "r4" && a4.market.toBase58() === r4.markets[s].market,
        `r4 mirror ${s} market (416 B): dex / oracleAuth == manifest, no insuranceAuth field, maxFrontBps ${m4.maxFrontBps}, insurance $${U(m4.insurance)} (${m4.totalInsShares} core shares); adapter cfg 352 B bound to it`);
    }
    const x4 = parseOracleAmmCtx((await acct(conn, new PublicKey(r4.ammVault.ctx)))!);
    ck.ok(x4.abi === "r4" && x4.layout === "b8208ca" && x4.percolatorProgram!.equals(P4), `r4 mirror OracleAmm ctx (1,744 B, b8208ca) parsed`);
    const d2 = parseDex((await acct(conn, DEX))!);
    ck.ok(d2.abi === "v2" && d2.totalSurplus === 0n && d2.quoteMint.equals(MINT), `v2 DEX ${DEX.toBase58()} (128 B, abi v2) parsed in the same process`);
    for (const s of SYMS) { const m = await market(MKT(s)); ck.ok(m.abi === "v2" && m.insuranceAuth?.equals(O) === true && m.maxFrontBps === BigInt(mani.fronting.maxFrontBps), `v2 ${s} market (400 B): insuranceAuth ${m.insuranceAuth?.toBase58()} @368 == the funder, maxFrontBps ${m.maxFrontBps}, insurance $${U(m.insurance)}`); }
  }
  const PY = { BTC: MKT("BTC"), ETH: MKT("ETH") };
  await cons("start", PY);

  say("\n[1 real-Pyth cranks through the v2 adapter]");
  for (const s of SYMS) {
    const before = await market(MKT(s)), r = await cranker(s).crank();
    ck.ok(r.market.lastOracleSlot > before.lastOracleSlot && r.market.abi === "v2", `${s}: adapter crank moved lastOracleSlot ${before.lastOracleSlot} -> ${r.market.lastOracleSlot}, mark $${U(r.market.markPrice)} (Pyth $${U(r.feedPrice)})${r.capped ? " [clamped]" : ""}`);
    if (r.sig) { smoke.signatures[`${s}.pyth-crank`] = r.sig; save(); }
  }

  say("\n[2 CROSS on the Pyth markets: BTC through the AMM (fee -> reward pot), ETH bilateral, one portfolio]");
  const taker = new PublicKey(mani.prizes.userCross), vaultPfl = new PublicKey(mani.prizes.vaultPortfolio), QTY = 200n, EQ = 5_000n;
  if (!smoke.ammTrade) {
    const m0 = await market(MKT("BTC")), d0 = parseDex((await acct(conn, DEX))!);
    let sig = "";
    for (let i = 0; ; i++) {
      try {
        await cranker("BTC").crank();
        sig = await send("BTC.amm-buy", await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: taker, taker: O, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MKT("BTC"), mode: TRADE_MODE.NETTED, takerIsLong: true, maxQty: QTY } }));
        break;
      } catch (e) { if (i >= 4) throw e; say(`    retry AMM trade (${String((e as Error).message).slice(0, 100)})`); await sleep(1500); }
    }
    const m1 = await market(MKT("BTC")), d1 = parseDex((await acct(conn, DEX))!);
    const dI = m1.insurance - m0.insurance, dF = m1.rewardAccrued - m0.rewardAccrued, dC = d0.totalCapital - d1.totalCapital;
    ck.ok(m1.oiLong === m0.oiLong + QTY && m1.oiShort === m1.oiLong, `BTC: userCross bought ${QTY} from the AMM LP (oi ${m0.oiLong} -> ${m1.oiLong}), ${sig.slice(0, 12)}…`);
    ck.ok(dF > 0n && dI === 0n && d1.totalRewards - d0.totalRewards === dF && dC === dF && d1.vaultBalance === d0.vaultBalance, `fee routing: trade fee ${dF} atoms -> rewardAccrued (100%); insurance unchanged; Dex F +${dF}, C -${dC}, V unchanged`);
    smoke.ammTrade = { qty: QTY.toString(), fee: dF.toString(), toReward: dF.toString(), toInsurance: dI.toString(), sig }; save();
  }
  if (!smoke.pythCross) {
    for (let i = 0; ; i++) {
      try { await cranker("ETH").crank(); await cranker("BTC").crank(); await bilateral("ETH.bilateral-open", MKT("ETH"), [taker, funder], [vaultPfl, funder], TRADE_MODE.OPEN, EQ); break; }
      catch (e) { if (i >= 4) throw e; say(`    retry ETH bilateral (${String((e as Error).message).slice(0, 100)})`); await sleep(1500); }
    }
    const p = await pfl(taker), open = p.legs.filter((l) => l.side !== SIDE.FLAT);
    const sMm = open.reduce((a, l) => a + l.cachedMm, 0n), sIm = open.reduce((a, l) => a + l.cachedIm, 0n);
    ck.ok(open.length === 2 && p.totalMm === sMm && p.totalIm === sIm && open.some((l) => l.market.equals(MKT("BTC"))) && open.some((l) => l.market.equals(MKT("ETH"))),
      `userCross ${taker.toBase58()}: legs on BTC (AMM, ${QTY}) AND ETH (bilateral, ${EQ}) in ONE portfolio: totalMm $${U(p.totalMm)} = Σ leg MM (${open.map((l) => U(l.cachedMm)).join(" + ")}), totalIm $${U(p.totalIm)} = Σ leg IM, locked $${U(p.totalLockedMm)}, free $${U(p.capital)}`);
    smoke.pythCross = { ethQty: EQ.toString(), totalMm: p.totalMm.toString(), totalIm: p.totalIm.toString() }; save();
  }
  if (!smoke.pythCross.maxWithdraw) {
    await cranker("ETH").crank(); await cranker("BTC").crank();
    const pm = await predictMaxWithdraw(taker), mk = (amount: bigint) => withdrawCollateral(P, V, { portfolio: taker, owner: O, destToken: fTok, amount });
    const noRef = await simulate(conn, O, [mk(1n)]);
    const okSmall = await simulate(conn, O, (await withLegRefresh(conn, [mk(pm.max - 1_000_000n)], { percolator: P })).instructions);
    const over = await simulate(conn, O, (await withLegRefresh(conn, [mk(pm.max + 1_000_000n)], { percolator: P })).instructions);
    // both legs sit on the minMm floor here (IM == MM == $1 each), so the margin limit equals the free capital: one more dollar
    // fails the earlier `capital >= amount` check (108) instead of the margin check (107, shown in section 8.1)
    ck.ok(!noRef.ok && okSmall.ok && (over.code === 107 || over.code === 108), `withdraw limit on live Pyth marks (client: equity $${U(pm.total)} - totalIm $${U(pm.totalIm)} = $${U(pm.max)}, free capital $${U(pm.capital)}): 1 atom without refreshing the two legs simulates ${noRef.name}; max - $1 with both refreshed simulates ${okSmall.name}; max + $1 simulates ${over.name} (the $1 margins absorb mark moves between read and simulation)`);
    smoke.pythCross.maxWithdraw = pm.max.toString(); smoke.pythCross.sims = { noRefresh: noRef.name, maxMinus1: okSmall.name, maxPlus1: over.name }; save();
  }
  await cons("after the AMM + bilateral trades", PY);

  if (process.env.CAPTURE_FIXTURE === "1") { // real v2 account bytes + facts known independently of the client's offset table
    const [d, m, a, c, pT, vb] = [await acct(conn, DEX), await acct(conn, MKT("BTC")), await acct(conn, new PublicKey(mani.markets.BTC.adapterCfg)), await acct(conn, CTX), await acct(conn, taker), await tokBal(V.vault)];
    fs.writeFileSync(`${REPO}/tests/lean/fixtures/v2-devnet.json`, JSON.stringify({
      source: `devnet ${P.toBase58()} (percolator-lean ba9b7d8), captured by scripts/_lean-v2-smoke-devnet.ts after one AMM trade + one bilateral ETH trade`,
      accounts: { dex: d!.toString("hex"), market: m!.toString("hex"), adapterCfg: a!.toString("hex"), oracleAmmCtx: c!.toString("hex"), portfolio: pT!.toString("hex") },
      known: { dex: DEX.toBase58(), quoteMint: MINT.toBase58(), vault: V.vault.toBase58(), splVaultBalance: vb.toString(), market: MKT("BTC").toBase58(), marketId: mani.markets.BTC.marketId, oracleAuth: deriveOracleAuth(ADP, new PublicKey(mani.markets.BTC.adapterCfg))[0].toBase58(),
        rewAuth: mani.markets.BTC.rewAuth, percolator: P.toBase58(), pythFeed: mani.pythOracle.markets.BTC.priceFeedAccount, pythFeedId: mani.pythOracle.markets.BTC.feedId, marketIds: SYMS.map((s) => mani.markets[s].marketId),
        takerQty: QTY.toString(), insuranceDeposited: mani.markets.BTC.insuranceDeposited, insuranceAuth: O.toBase58(), feeToInsurance: smoke.ammTrade.toInsurance, feeToReward: smoke.ammTrade.toReward, minMm: "1000000", fundingCfg: mani.fundingCfg.packed, maxFrontBps: String(mani.fronting.maxFrontBps) },
    }, null, 1) + "\n");
    say("    captured tests/lean/fixtures/v2-devnet.json");
  }

  say("\n[3 insurance through the core on the BTC market WITH open interest (op 8 anyone, op 9 insuranceAuth)]");
  if (!smoke.insRoundTrip) {
    const AMT = 5_000_000n, b0 = await tokBal(fTok), m0 = await market(MKT("BTC"));
    await insDep("BTC.ins-deposit", MKT("BTC"), AMT);
    const m1 = await market(MKT("BTC"));
    const foreign = await simulate(conn, O, [withdrawInsuranceV2(P, V, { market: MKT("BTC"), insuranceAuth: liqKey.publicKey, destToken: fTok, amount: 1n })]);
    const over = await simulate(conn, O, [withdrawInsuranceV2(P, V, { market: MKT("BTC"), insuranceAuth: O, destToken: fTok, amount: m1.insurance + 1n })]);
    const zero = new TxIx({ programId: P, keys: withdrawInsuranceV2(P, V, { market: MKT("BTC"), insuranceAuth: O, destToken: fTok, amount: 1n }).keys, data: Buffer.from([IX.WithdrawInsurance, 0, 0, 0, 0, 0, 0, 0, 0]) });
    const rZero = await simulate(conn, O, [zero]);
    await insWd("BTC.ins-withdraw", MKT("BTC"), AMT);
    const b1 = await tokBal(fTok), m2 = await market(MKT("BTC"));
    ck.ok(m1.insurance === m0.insurance + AMT && m1.totalInsShares === 0n && m2.insurance === m0.insurance && b1 === b0 && m2.oiLong > 0n,
      `deposited $${U(AMT)} (no receipt, no shares) and withdrew it in the NEXT transaction with open interest ${m2.oiLong}: no cooldown at ba9b7d8 (4fcb8ac: 118 for 160 slots); wallet net ${b1 - b0}`);
    ck.ok(foreign.code === 102 && over.code === 108 && rZero.code === 103, `WithdrawInsurance signed by a key that is not insuranceAuth simulates ${foreign.name}; amount I + 1 simulates ${over.name}; amount 0 simulates ${rZero.name}`);
    smoke.insRoundTrip = { amount: AMT.toString(), net: (b1 - b0).toString(), sims: { foreignSigner: foreign.name, overI: over.name, zero: rZero.name } }; save();
  }
  await cons("after the insurance round trip", PY);

  say("\n[4 removed ops -> 123, CreateMarket parameter checks -> 103, a market without insuranceAuth]");
  {
    const dead: [string, TransactionInstruction][] = [
      [`core ${IX.UpdateCreateFee} UpdateCreateFee`, new TxIx({ programId: P, keys: [{ pubkey: DEX, isSigner: false, isWritable: true }, { pubkey: O, isSigner: true, isWritable: false }], data: Buffer.from([IX.UpdateCreateFee, 0, 0, 0, 0, 0, 0, 0, 0]) })],
      [`core ${IX.UpdateMarketAuth} UpdateMarketAuth`, new TxIx({ programId: P, keys: [{ pubkey: MKT("BTC"), isSigner: false, isWritable: true }, { pubkey: O, isSigner: true, isWritable: false }], data: Buffer.from([IX.UpdateMarketAuth, 1]) })],
      [`core ${IX.SweepSurplus} SweepSurplus`, new TxIx({ programId: P, keys: [{ pubkey: DEX, isSigner: false, isWritable: true }, { pubkey: O, isSigner: true, isWritable: false }], data: Buffer.from([IX.SweepSurplus, 0, 0, 0, 0, 0, 0, 0, 0]) })],
      [`adapter ${ADAPTER_IX.InitEwma} InitEwma`, new TxIx({ programId: ADP, keys: [{ pubkey: new PublicKey(mani.markets.BTC.adapterCfg), isSigner: false, isWritable: true }, { pubkey: O, isSigner: true, isWritable: false }], data: Buffer.from([ADAPTER_IX.InitEwma]) })],
      [`oracleAmm ${ORACLE_AMM_IX.Update} UpdateOracleAmm`, new TxIx({ programId: AMM, keys: [{ pubkey: CTX, isSigner: false, isWritable: true }, { pubkey: O, isSigner: true, isWritable: false }], data: Buffer.from([ORACLE_AMM_IX.Update]) })],
    ];
    for (const [name, ix] of dead) { const r = await simulate(conn, O, [ix]); ck.ok(r.code === V2.caps.deadOpError, `${name}: simulates ${r.name} (removed on v2)`); }
    const mk0 = Keypair.generate(), good = createMarketV2(P, { dex: DEX, market: mk0.publicKey, mint: MINT, oracleAuth: O, creator: O, params: { ...OP_PARAMS, maxFrontBps: 10_000n, insuranceAuth: O } });
    const mkAcc = SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mk0.publicKey, lamports: await rentOf(V2.sizes.market), space: V2.sizes.market, programId: P });
    const sim = async (d: Buffer) => simulate(conn, O, [mkAcc, new TxIx({ programId: P, keys: good.keys, data: d })]);
    const noMm = Buffer.from(good.data); noMm.writeBigUInt64LE(0n, 73);
    const zeroRec = Buffer.from(good.data); zeroRec.fill(0, 81, 113);
    const overFront = Buffer.from(good.data); overFront.writeUInt16LE(10_001, 121);
    const [r0, rZ, rO, rG, r123] = [await sim(noMm), await sim(zeroRec), await sim(overFront), await sim(Buffer.from(good.data)), await sim(Buffer.from(good.data.subarray(0, 123)))];
    ck.ok(r0.code === 103 && rZ.code === 103 && rO.code === 103 && rG.ok && r123.ok, `CreateMarket (155 B form): minMm 0 simulates ${r0.name}; zero rewardRecipient with tradeFeeBps 2 simulates ${rZ.name}; maxFrontBps 10001 simulates ${rO.name}; the valid 155 B form simulates ${rG.name}; the 123 B form (no insuranceAuth) simulates ${r123.name}`);
    let threw = 0;
    for (const bad of [{ minMm: 0n }, { maxFrontBps: 10_001n }, { rewardRecipient: undefined }]) try { createMarketV2(P, { dex: DEX, market: mk0.publicKey, mint: MINT, oracleAuth: O, creator: O, params: { ...OP_PARAMS, ...bad } }); } catch { threw++; }
    ck.ok(threw === 3, "client builder createMarketV2 refuses minMm 0, maxFrontBps 10001 and a missing rewardRecipient before anything is sent");
  }

  say("\n[6 S1(a): solvent under-margined leg — mode 0 rejected (103), mode-1 takeover by the liquidator keeper]");
  if (!smoke.tst?.market) { smoke.tst = { market: (await newMarket("TST", { ...OP_PARAMS, maxStaleness: 9000n })).toBase58(), note: "operator-oracle test market, 113 B CreateMarket form: no fronting, NO insuranceAuth" }; save(); }
  const TST = new PublicKey(smoke.tst.market);
  if (!smoke.noAuth) {   // [4 cont.] a market created without insuranceAuth: donate-only
    const m = await market(TST);
    const r1 = await simulate(conn, O, [withdrawInsuranceV2(P, V, { market: TST, insuranceAuth: O, destToken: fTok, amount: 1n })]);
    const rD = await simulate(conn, O, [depositInsuranceV2(P, V, { market: TST, depositor: O, sourceToken: fTok, amount: 1n })]);
    ck.ok(m.insuranceAuth === null && r1.code === 102 && rD.ok, `TST market (created without insuranceAuth: zero key): WithdrawInsurance by its creator simulates ${r1.name}; a deposit simulates ${rD.name} — every deposit there is a donation`);
    smoke.noAuth = { withdraw: r1.name, deposit: rD.name }; save();
  }
  const victimKey = namedKey("smoke-victim");
  if (!smoke.tst.victim) { smoke.tst.victim = (await newPortfolio("TST.victim", victimKey, 10_100_000n)).toBase58(); save(); }
  if (!smoke.tst.maker) { smoke.tst.maker = (await newPortfolio("TST.maker", funder, 30_000_000n)).toBase58(); save(); }
  const victim = new PublicKey(smoke.tst.victim), maker = new PublicKey(smoke.tst.maker), TQ = 1_000_000n;
  if (!smoke.tst.opened) { await walk(TST, 100_000_000n); await bilateral("TST.open", TST, [victim, victimKey], [maker, funder], TRADE_MODE.OPEN, TQ); smoke.tst.opened = true; save(); }
  if (!smoke.tst.liquidated) {
    const mW = await walk(TST, 94_900_000n);
    const ev = await predict(TST, victim), ms = marketState(TST, (await acct(conn, TST))!);
    const dec = decideLiquidation(ev, ms, { ...DEFAULT_LIQUIDATOR_POLICY, takeover: true }), decNo = decideLiquidation(ev, ms, { ...DEFAULT_LIQUIDATOR_POLICY, takeover: false });
    ck.ok(ev.liq.liquidatable && ev.liq.settle.shortfall === 0n && ev.takeoverOnly === true && dec.action === "liquidate" && dec.mode === 1 && decNo.action === "skip",
      `client at $${U(mW.markPrice)}: leg SOLVENT and under-margined (eq $${U(ev.liq.eq)} < MM $${U(ev.liq.mm)}, shortfall 0) -> ${dec.action} mode ${dec.mode} (without a takeover portfolio: ${decNo.action} [${decNo.reason}])`);
    const r0 = await simulate(conn, O, [liquidate(P, V, { market: TST, portfolio: victim, liquidatorToken: fTok, mode: 0, reqQty: 0n })]);
    ck.ok(r0.code === 103, `program: Liquidate mode 0 on the solvent leg simulates ${r0.name}`);
    const m0 = await market(TST), k = keeperOnce({ TST }, "3-liquidator-keeper-once.txt");
    await sleep(2000);
    const m1 = await market(TST), vP = await pfl(victim), lL = await pfl(LIQ_LONG);
    ck.ok(k.status === 0 && /LIQUIDATED mode 1/.test(k.log), `keeper exit ${k.status}: LIQUIDATED mode 1`);
    ck.ok(!vP.legs.some((l) => l.side !== SIDE.FLAT) && lL.legs.some((l) => l.market.equals(TST) && l.side === SIDE.LONG && l.rawBasis === TQ), `victim leg is flat; the liquidator's LONG-side portfolio now holds long ${TQ} on TST`);
    ck.ok(m1.adlLong === ADL_ONE && m1.adlShort === ADL_ONE && m1.oiLong === m0.oiLong && m1.deficitMode === 0, `TST market untouched by the takeover: adl ${m1.adlLong}/${m1.adlShort}, oi ${m1.oiLong}/${m1.oiShort}, deficitMode 0`);
    smoke.tst.liquidated = { sig: /LIQUIDATED mode 1[^\n]*?([1-9A-HJ-NP-Za-km-z]{86,88})/.exec(k.log)?.[1] ?? null, victimCapitalLeft: (vP.capital + vP.totalLockedMm).toString() }; save();
  }
  await cons("after the takeover");

  await fronting();
  await cross();
  await insuranceModule();
  await resolveWriteOff();
  { const d = parseDex((await acct(conn, DEX))!); const ms = [await market(MKT("BTC")), await market(MKT("ETH")), await market(TST), await market(new PublicKey(smoke.frt.market)), await market(new PublicKey(smoke.cross.XA)), await market(new PublicKey(smoke.cross.XB)),
      ...(smoke.insModule?.market ? [await market(new PublicKey(smoke.insModule.market))] : [])];
    const r = checkDexInvariants(d, await tokBal(V.vault), ms, []); const only = r.problems.filter((p) => !/Σ\(capital\+lockedMm\)/.test(p));
    ck.ok(only.length === 0, `checkDexInvariants (v2: V = C + I + R + F, ΣI, ΣR, ΣF over all ${ms.length} markets)${only.length ? `: ${only.join("; ")}` : ""}`); }
}

// ============================================================================ 5 InsuranceModule: the pool PDA cannot exist
async function insuranceModule() {
  say("\n[5 InsuranceModule: a market whose insuranceAuth is the module's pool PDA]");
  const im: any = (smoke.insModule ??= {});
  if (!im.market) {
    const mKp = Keypair.generate(), [pool, bump] = deriveInsPool(INSM, mKp.publicKey);
    await send("PM.market", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mKp.publicKey, lamports: await rentOf(V2.sizes.market), space: V2.sizes.market, programId: P }),
      createMarketV2(P, { dex: DEX, market: mKp.publicKey, mint: MINT, oracleAuth: O, creator: O, params: { ...OP_PARAMS, maxFrontBps: 10_000n, insuranceAuth: pool } })], [mKp]);
    Object.assign(im, { market: mKp.publicKey.toBase58(), pool: pool.toBase58(), bump }); save();
  }
  const PM = new PublicKey(im.market), POOL = new PublicKey(im.pool);
  const m = await market(PM);
  ck.ok(m.insuranceAuth?.equals(POOL) === true && deriveInsPool(INSM, PM)[0].equals(POOL), `PM market ${PM.toBase58()}: insuranceAuth = pool PDA ${POOL.toBase58()} = PDA(["ins_pool", market], insurance_module ${INSM.toBase58()})`);
  const name = (r: { code: number | null; name: string }) => (r.code !== null && INS_MODULE_ERRORS[r.code] ? `${r.name.replace(/custom:\d+/, "")}${INS_MODULE_ERRORS[r.code]}` : r.name);
  const init = insInitPool(INSM, { market: PM, dex: DEX, quoteMint: MINT, percolatorProgram: P, cooldownSlots: 0n });
  if (!im.done) {
    const a0 = await conn.getAccountInfo(POOL);
    const r1 = await simulate(conn, O, [init]);
    ck.ok(a0 === null && !r1.ok, `InitPool with the pool account NOT existing: simulates ${name(r1)} (the handler needs owner == module and >= ${INS_POOL_SIZE} B)`);
    // the only thing an outsider can do to a PDA address: send it lamports -> a 0-byte System-owned account
    const sigT = await send("PM.fund-pool-pda", [SystemProgram.transfer({ fromPubkey: O, toPubkey: POOL, lamports: await rentOf(INS_POOL_SIZE) })]);
    const a1 = await conn.getAccountInfo(POOL);
    const r2 = await simulate(conn, O, [init]);
    ck.ok(!!a1 && a1.owner.equals(SystemProgram.programId) && a1.data.length === 0 && !r2.ok, `after funding the PDA with rent for ${INS_POOL_SIZE} B: owner ${a1?.owner.toBase58()} (System), ${a1?.data.length} B — InitPool simulates ${name(r2)}`);
    // allocate / assign need the account's own signature, which only the module could give via invoke_signed: it never does
    const alloc = await simulate(conn, O, [SystemProgram.allocate({ accountPubkey: POOL, space: INS_POOL_SIZE }), SystemProgram.assign({ accountPubkey: POOL, programId: INSM })]);
    let sendErr = "";
    try { await sendTx(conn, funder, [SystemProgram.allocate({ accountPubkey: POOL, space: INS_POOL_SIZE }), SystemProgram.assign({ accountPubkey: POOL, programId: INSM })], [], 200_000); } catch (e) { sendErr = maskSecrets(String((e as Error).message)).replace(/\s+/g, " ").slice(0, 120); }
    ck.ok(sendErr !== "", `System Allocate + Assign of the pool PDA cannot be signed (no private key exists for a PDA): the client refuses to build a valid transaction [${sendErr}]${alloc.ok ? " (an UNSIGNED simulation passes only because simulation skips signature checks)" : ""}`);
    const rk = Keypair.generate();
    const dep = await simulate(conn, O, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rk.publicKey, lamports: await rentOf(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM }),
      insDeposit(INSM, V, { market: PM, receipt: rk.publicKey, owner: O, percolatorProgram: P, sourceToken: fTok, amount: 2_000_000n })]);
    ck.ok(!dep.ok, `module Deposit (10 accounts, 9 B) on the uninitialised pool simulates ${name(dep)}`);
    // the core side: anybody can deposit, nobody can ever withdraw
    await insDep("PM.core-deposit-1-atom", PM, 1n);
    const w1 = await simulate(conn, O, [withdrawInsuranceV2(P, V, { market: PM, insuranceAuth: O, destToken: fTok, amount: 1n })]);
    const w2 = await simulate(conn, O, [new TxIx({ programId: P, data: Buffer.from([IX.WithdrawInsurance, 1, 0, 0, 0, 0, 0, 0, 0]), keys: [{ pubkey: DEX, isSigner: false, isWritable: true }, { pubkey: PM, isSigner: false, isWritable: true }, { pubkey: POOL, isSigner: false, isWritable: false },
      { pubkey: fTok, isSigner: false, isWritable: true }, { pubkey: MINT, isSigner: false, isWritable: false }, { pubkey: V.vault, isSigner: false, isWritable: true }, { pubkey: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), isSigner: false, isWritable: false }] })]);
    const mA = await market(PM);
    ck.ok(mA.insurance === 1n && w1.code === 102 && !w2.ok, `PM: core DepositInsurance of 1 atom landed (insurance ${mA.insurance}); WithdrawInsurance signed by the creator simulates ${w1.name}; with the pool PDA as a NON-signer account it simulates ${w2.name}. insuranceAuth is a key nobody can sign for: the market is DONATE-ONLY, the atom is stranded`);
    im.done = { initNoAccount: name(r1), initSystemOwned: name(r2), moduleDeposit: name(dep), coreWithdrawByCreator: w1.name, coreWithdrawPoolNotSigner: w2.name, allocateAssign: sendErr, sigFund: sigT, strandedAtoms: "1", strandedLamports: String(await rentOf(INS_POOL_SIZE)) }; save();
  }
  await cons("5 insurance module probes", { PM });
}

async function exit() {
  say("\n[EXIT: close every position, withdraw all insurance and collateral]");
  const b0 = await tokBal(fTok);
  const TST = new PublicKey(smoke.tst.market), XA = new PublicKey(smoke.cross.XA), XB = new PublicKey(smoke.cross.XB), FRT = new PublicKey(smoke.frt.market);
  const victimKey = namedKey("smoke-victim"), loserKey = namedKey("smoke-loser"), xKey = namedKey("smoke-cross"), yKey = namedKey("smoke-cross2");
  const X = new PublicKey(smoke.cross.X), Y = new PublicKey(smoke.cross.Y), CP = new PublicKey(smoke.cross.CP);
  const taker = new PublicKey(mani.prizes.userCross), vaultPfl = new PublicKey(mani.prizes.vaultPortfolio);
  const legOn = async (k: PublicKey, mkt: PublicKey) => (await pfl(k)).legs.find((l) => l.market.equals(mkt) && l.side !== SIDE.FLAT && l.rawBasis > 0n);
  // 1 Pyth markets: the AMM position and the bilateral ETH position
  for (let i = 0; i < 5; i++) {
    const leg = await legOn(taker, MKT("BTC"));
    if (!leg) break;
    try { await cranker("BTC").crank(); await cranker("ETH").crank();
      await send(`exit.BTC.amm-close${i ? `-${i}` : ""}`, await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: taker, taker: O, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MKT("BTC"), mode: TRADE_MODE.NETTED, takerIsLong: leg.side !== SIDE.LONG, maxQty: leg.rawBasis } }));
    } catch (e) { say(`    retry AMM close (${String((e as Error).message).slice(0, 120)})`); await sleep(2000); }
  }
  for (let i = 0; i < 5; i++) {
    const leg = await legOn(taker, MKT("ETH"));
    if (!leg) break;
    try { await cranker("ETH").crank(); await cranker("BTC").crank(); await bilateral(`exit.ETH.close${i ? `-${i}` : ""}`, MKT("ETH"), [taker, funder], [vaultPfl, funder], TRADE_MODE.CLOSE, leg.rawBasis); }
    catch (e) { say(`    retry ETH close (${String((e as Error).message).slice(0, 120)})`); await sleep(2000); }
  }
  // 2 operator markets: TST (liquidator long vs maker), XA (X long 1.0, Y long 0.5 vs CP short 1.5)
  await walk(TST, (await market(TST)).markPrice); await walk(XA, (await market(XA)).markPrice);
  { const leg = await legOn(LIQ_LONG, TST); if (leg) await bilateral("exit.TST.close", TST, [LIQ_LONG, liqKey], [new PublicKey(smoke.tst.maker), funder], TRADE_MODE.CLOSE, leg.rawBasis); }
  for (const [n, k, key] of [["X", X, xKey], ["Y", Y, yKey]] as const) {
    const leg = await legOn(k, XA);
    if (leg) { await walk(XA, (await market(XA)).markPrice); await bilateral(`exit.XA.close-${n}`, XA, [k, key], [CP, funder], TRADE_MODE.CLOSE, leg.rawBasis); }
  }
  // 3 realize flat legs, then withdraw every portfolio's capital
  const owners: [string, PublicKey, Keypair][] = [["vaultPortfolio", vaultPfl, funder], ["userCross", taker, funder], ["ammLp", LP, funder], ["liquidator.long", LIQ_LONG, liqKey], ["liquidator.short", LIQ_SHORT, liqKey],
    ["TST.maker", new PublicKey(smoke.tst.maker), funder], ["TST.victim", new PublicKey(smoke.tst.victim), victimKey], ["FRT.winner", new PublicKey(smoke.frt.winner), funder], ["FRT.loser", new PublicKey(smoke.frt.loser), loserKey],
    ["cross.X", X, xKey], ["cross.Y", Y, yKey], ["cross.CP", CP, funder]];
  for (let pass = 0; pass < 3; pass++) for (const [name, k] of owners) { const ixs = await realizeFlatLegs(conn, k, { percolator: P }); if (ixs.length) await send(`exit.realize.${name}${pass ? `-${pass}` : ""}`, ixs).catch((e) => say(`    realize ${name}: ${String((e as Error).message).slice(0, 120)}`)); }
  for (const [name, k, owner] of owners) {
    const p = await pfl(k);
    ck.ok(!p.legs.some((l) => l.side !== SIDE.FLAT) && p.totalLockedMm === 0n, `${name}: no open leg, no locked margin, capital $${U(p.capital)}`);
    if (p.capital > 0n) await send(`exit.withdraw.${name}`, [withdrawCollateral(P, V, { portfolio: k, owner: owner.publicKey, destToken: fTok, amount: p.capital })], owner === funder ? [] : [owner]);
  }
  // 4 insurance: everything insuranceAuth (the funder) can take, on every market; reward pots whose recipient is the funder
  const all: [string, PublicKey][] = [["BTC", MKT("BTC")], ["ETH", MKT("ETH")], ["TST", TST], ["FRT", FRT], ["XA", XA], ["XB", XB], ...(smoke.insModule?.market ? [["PM", new PublicKey(smoke.insModule.market)] as [string, PublicKey]] : [])];
  for (const [n, k] of all) {
    const m = await market(k);
    if (m.insurance > 0n && m.insuranceAuth?.equals(O)) await insWd(`exit.${n}.ins-withdraw`, k, m.insurance);
    if (m.rewardAccrued > 0n && m.rewardRecipient.equals(O)) await send(`exit.${n}.claim-reward`, [claimReward(P, V, { market: k, rewardAuth: O, destToken: fTok })]);
  }
  await sleep(2000);
  const d = parseDex((await acct(conn, DEX))!), spl = await tokBal(V.vault), b1 = await tokBal(fTok);
  const ms = await Promise.all(all.map(([, k]) => market(k)));
  const c = await conservation(conn, P, DEX);
  ck.ok(c.ok, `V == SPL == C + I + R + F ${c.line}`);
  ck.ok(d.totalCapital === 0n, `C == 0: every portfolio's collateral is withdrawn`);
  ck.ok(ms.every((m) => m.oiLong === 0n && m.oiShort === 0n && m.insFronted === 0n), "no open interest on any market, insFronted == 0 everywhere");
  const pot = ms.reduce((a, m) => a + m.rewardAccrued, 0n), insLeft = ms.reduce((a, m) => a + m.insurance, 0n), rLeft = ms.reduce((a, m) => a + m.realizedPool, 0n);
  const stranded = ms.filter((m) => !m.insuranceAuth?.equals(O)).reduce((a, m) => a + m.insurance, 0n);
  ck.ok(spl === pot + insLeft + rLeft && insLeft === stranded && stranded <= 10n && rLeft <= 10n, `vault after the exit: $${U(spl)} = reward pots ${pot} atoms (BTC / ETH: claimable only by the reward module) + insurance nobody can withdraw ${stranded} atom(s) (PM: pool-PDA insuranceAuth; TST: zero insuranceAuth) + residual dust ${rLeft}`);
  say(`    funder USDC: ${U(b0)} -> ${U(b1)} (+$${U(b1 - b0)} returned by the exit)`);
  smoke.exit = { vaultLeft: spl.toString(), rewardPots: pot.toString(), strandedInsurance: stranded.toString(), residualDust: rLeft.toString(), at: new Date().toISOString(), conservation: c.line }; save();
}

(async () => {
  await assertDevnet(conn);
  say(`v2 (ba9b7d8) devnet smoke — ${EXIT ? "EXIT" : "RUN"} — program ${P.toBase58()} dex ${DEX.toBase58()} manifest ${path.relative(REPO, MANI_PATH)}`);
  if (EXIT) await exit(); else await run();
  say(`\nV2-SMOKE ${EXIT ? "EXIT" : "RUN"}: ${ck.pass} ok, ${ck.fails.length} failed`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.message ?? e)).slice(0, 900)); process.exit(1); });
