/** DEVNET ONLY. Smoke test of a percolator-lean v2 (06b4f17) deployment made by
 *  `INSURANCE_AUTH=module scripts/lean-v2-deploy.ts --devnet`, driven end to end through the dual-ABI client. Every
 *  step prints the on-chain numbers next to the client's prediction and runs the conservation check
 *  V == SPL == C + I + R + F. PRIMARY insurance path: the InsuranceModule (every market's insuranceAuth is its pool PDA,
 *  insurance is LP shares on module receipts); the wallet path (insuranceAuth = a key, core op 9) is one regression market.
 *
 *    npx tsx scripts/_lean-v2-smoke-devnet.ts            phase RUN (resumable: finished sections are skipped):
 *        0 programs == the a603814 build (5 ELFs); DUAL-ABI read (r4 devnet mirror + this v2 deployment)
 *        1 real-Pyth cranks through the v2 oracle adapter
 *        2 CROSS on the Pyth markets: ONE portfolio opens BTC through the AMM (fee routing: 100% -> reward pot) and ETH
 *          bilaterally; shared margin (totalMm / totalIm = sum over the legs), withdraw limit = capital + lockedMm - totalIm
 *        3 InsuranceModule on the BTC market WITH open interest: a second LP deposits (shares at NAV), the pool's
 *          cooldown (505), foreign owner (111), core op 9 by a wallet (102), second InitPool, withdraw after the cooldown
 *        4 simulations: removed ops 123, minMm 0 / no recipient / maxFrontBps 10001 -> 103; a market WITHOUT
 *          insuranceAuth: op 9 -> 102 for everyone; UpdateOracle with funding on a fundingCfg-0 market -> 104 (S9)
 *        6 S1(a): solvent under-margined leg, mode 0 -> 103, mode-1 takeover by the liquidator keeper (TST market)
 *        7 FRONTING (FRT market, module pool with TWO LPs): A front -> LP2 withdraws while fronted (cash only, forfeits
 *          its part of the front) -> the loser's repay lands in I_m for the LP that stayed; B front -> bankrupt loser
 *          liquidated (mode 0) -> UNPAID front on an ACTIVE, empty market -> PIN REGRESSION: both LPs withdraw their
 *          cash with the front unpaid; the unpaid front is the loss, shared pro rata; a deposit while a front is unpaid
 *        8 CROSS + FRONTING on two operator-oracle markets XA / XB (module pools): X = long XA + short XB in ONE
 *          portfolio; XA up: X's winning leg is paid by FRONTING while its loser (CP) is unrefreshed, CP then repays;
 *          XB up: X's other leg is under water — what X can withdraw (net equity, every leg refreshed in the same slot);
 *          XB further up: X is solvent but under-margined -> the keeper takes its leg over (mode 1);
 *          Y = long XA + long XB with little capital; XB down: CP (winner, cross) is fronted, the only LP LEAVES while
 *          fronted, Y is BANKRUPT -> the keeper liquidates it in mode 0 (sibling leg in the same bundle) -> the repay
 *          lands in a pool without LPs (dead shares), the rest is an unpaid front; StartWindDown with a FRESH oracle
 *          (deficitMode, new at 1ec11db)
 *        5 InsuranceModule InitPool probes (PM market, pool NOT created with its market): parameter bounds, a pre-funded
 *          PDA, a STRANGER creating the pool with the 7-day cooldown, second InitPool; wallet-path regression (WAL)
 *        9 resolve FRT (oracle left stale) and XB (already winding down): insFronted is zeroed; deposits into a
 *          RESOLVED market are rejected; LPs exit from the RESOLVED market
 *       10 REGRESSIONS (a603814), three markets FCP / FCS / FCD with the 1ec11db / d5d3ee7 pre-state (haircut ratio 3),
 *          now reached with a BUFFER that covers the bankruptcy (the market stays ACTIVE with the ADL):
 *          B1 StartWindDown by a non-creator with a fresh oracle after the bankruptcy -> 105; stale-oracle wind-down;
 *          emptied with single-leg Op 13 closes (stranger: FCP winner first, FCD dust leg last; FCS by the production
 *          keeper with WINDDOWN_CLOSE=on), ResolveMarket, winners paid IN FULL by ClaimResolved (06b4f17: the only
 *          payout of a wound-down market), leftover buffer swept to the reward pot by the last claim (FCP, no
 *          bufferAuth) or withdrawn by bufferAuth (FCS / FCD); probes: op 13 ACTIVE 118, op 13 right after the
 *          wind-down OK (06b4f17: no exit window), op 15 123
 *       11 CROSS portfolio in a STALE-ORACLE wind-down (XW) with a live sibling market (XL): an unliquidated bankrupt
 *          cross leg closed by a stranger's Op 13 (write-off, per-leg firewall); PO: the d5d3ee7 adversarial order
 *      11b PO twins XV (bankrupt leg first), XQ (LA + W1 refreshed BEFORE the wind-down), XU (buffer > bad debt)
 *       12 BUFFER on BUF: ops 24 / 25, a bankruptcy covered by the buffer repays the insurance front, fronting under
 *          ADL, exact cover -> WINDDOWN in the liquidation, winner paid 100%
 *       13 FUNDING HOOK (06b4f17) on FND, an operator-oracle market with a 100 bps / 8 h cap: the oracle authority's
 *          (fundSign, fundE6) moves fundE6 per unit from one side to the other, exactly; cap + 1, sign 2, funding on an
 *          empty market and on a fundingCfg-0 market -> 104
 *       14 CLOSE (06b4f17) on CLS: a drained RESOLVED market is closed by CloseAccount directly (no TombstoneMarket),
 *          by a stranger who takes its rent; Portfolio CloseAccount; op 18 -> 123; RefreshLeg optFlag 1 -> 103;
 *          CreateMarket / StartWindDown without their old signer accounts
 *    npx tsx scripts/_lean-v2-smoke-devnet.ts --exit     phase EXIT: close every position, every LP burns its shares,
 *        all collateral is withdrawn
 *
 *  Env: V2_MANIFEST (default lean-devnet/06b4f17/manifest-v2-devnet.json), R4_MIRROR_MANIFEST, CAPTURE_FIXTURE=1 writes
 *  tests/lean/fixtures/v2-devnet.json (real v2 account bytes). */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, createTransferInstruction } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  LEAN_ABI, V2_CODE, ORACLE_AMM_CODE, assertDevnet, maskSecrets, writeSecretFile, manifestAbi, PORTFOLIO_SIZE, ADL_ONE, SIDE, TRADE_MODE, IX, ADAPTER_IX, ORACLE_AMM_IX,
  createMarketV2, updateOracle, initPortfolio, depositCollateral, withdrawCollateral, depositInsuranceV2, withdrawInsuranceV2, trade, liquidate, claimReward, withLegRefresh, oracleAmmTradeFresh, realizeFlatLegs,
  refreshLeg, clearDeadLeg, startWindDown, resolveMarket, claimResolved, legEffQty, STATUS, RAMP_FRONT_COOLDOWN, depositBuffer, withdrawBuffer, frontCounterProblem,
  deriveDexVault, deriveOracleAuth, parseDex, parseMarket, parsePortfolio, parseOracleAmmCtx, parseAdapterConfig, clampPush, checkDexInvariants,
  marketState, portfolioState, evaluatePortfolio, decideLiquidation, DEFAULT_LIQUIDATOR_POLICY, clonePfl, cloneMkt, simSettleLeg, simSyncLegMargins,
  windDownPlanV2, windDownCloseLegV2, simWindDownCloseLeg, planWindDown, simResolveAndClaim, resolveRatio, closeAccount, packFundingCapV2, oracleFundingCapE6, unsettledPnl, MAGIC_CLOSED,
  deriveInsPool, insInitPool, insDeposit, insWithdraw, parseInsPool, parseModuleInsReceipt, insDepositMint, insWithdrawPayout, insShareValue, insModuleWithdrawReadyAt,
  INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, INS_MODULE_ERRORS, INS_MAX_COOLDOWN_SLOTS, INS_POOL_MIN_RENT_LAMPORTS, DEAD_INS_SHARES, tombstoneMarket,
  type VaultAccounts, type MarketParamsV2, type LegEval,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, Checks, conservation, programCodeHash, sleep } from "./_r4-eth-lib.js";
import { pythCranker, simulate } from "./_r5-lib.js";
import { TransactionInstruction as TxIx } from "@solana/web3.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXIT = process.argv.includes("--exit");
const MANI_PATH = process.env.V2_MANIFEST ?? `${REPO}/lean-devnet/06b4f17/manifest-v2-devnet.json`;
const R4_PATH = process.env.R4_MIRROR_MANIFEST ?? `${REPO}/lean-devnet/upgrade-proof/r5-fronting/manifest-r5-devnet.json`;
const KEY_DIR = process.env.V2_DEVNET_KEY_DIR ?? `${HOME}/.config/solana/lean-06b4f17-devnet`;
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
  let counters = true;
  for (const [n, k] of Object.entries(mkts)) { const m = await market(k); parts.push(`${n} I $${U(m.insurance)} F $${U(m.insFronted)} B $${U(m.buffer ?? 0n)}`); if (frontCounterProblem(m)) counters = false;
    (smoke.ledger ??= []).push({ step: label, market: n, insurance: m.insurance.toString(), insFronted: m.insFronted.toString(), buffer: (m.buffer ?? 0n).toString(), cumFronted: (m.cumFronted ?? 0n).toString(), cumRepaid: (m.cumRepaid ?? 0n).toString(), cumBadDebtPaid: (m.cumBadDebtPaid ?? 0n).toString() }); }
  save();
  // PotMutex (upstream proves it for every trace): a market never holds a realized pot AND an outstanding front
  let mutex = true;
  for (const k of Object.values(mkts)) { const m = await market(k); if (m.realizedPool !== 0n && m.insFronted !== 0n) mutex = false; }
  ck.ok(c.ok && mutex && counters, `${label}: ${parts.length ? parts.join(" | ") + " | " : ""}V == SPL == C + I + R + F + B ${c.line}${parts.length ? (mutex ? " | PotMutex ok" : " | PotMutex VIOLATED (R_m > 0 and insFronted > 0)") + (counters ? " | insFronted + cumRepaid == cumFronted" : " | FRONT COUNTERS BROKEN") : ""}`);
  return c;
}
async function newPortfolio(label: string, owner: Keypair, amount: bigint): Promise<PublicKey> {
  const kp = Keypair.generate();
  await send(`pfl.${label}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rentOf(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
    initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: owner.publicKey }), depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount })], [kp, owner]);
  return kp.publicKey;
}
/** round 5: the fronting cap of the FRT scenario market (the cap the mainnet markets get) */
const FRT_FRONT = BigInt(process.env.SMOKE_FRT_FRONT_BPS ?? "5000");
const OP_PARAMS: MarketParamsV2 = { initPrice: 100_000_000n, imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n, maxOi: 1_000_000_000_000n, maxStaleness: 400n, minMm: 1_000_000n, rewardRecipient: O };
/** an operator-oracle market (oracleAuth = rewardRecipient = funder) */
async function newMarket(label: string, params: MarketParamsV2): Promise<PublicKey> {
  const mKp = Keypair.generate();
  await send(`${label}.market`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mKp.publicKey, lamports: await rentOf(V2.sizes.market), space: V2.sizes.market, programId: P }),
    createMarketV2(P, { dex: DEX, market: mKp.publicKey, mint: MINT, oracleAuth: O, creator: O, params })], [mKp]);
  return mKp.publicKey;
}
const insDep = (label: string, mkt: PublicKey, amount: bigint) => send(label, [depositInsuranceV2(P, V, { market: mkt, depositor: O, sourceToken: fTok, amount })]);
const insWd = (label: string, mkt: PublicKey, amount: bigint) => send(label, [withdrawInsuranceV2(P, V, { market: mkt, insuranceAuth: O, destToken: fTok, amount })]);
// ---- InsuranceModule (1ec11db): a market's insuranceAuth is its pool PDA; insurance is LP shares on module receipts
type Lp = { name: string; key: Keypair };
const LP1: Lp = { name: "lp1", key: funder }, LP2: Lp = { name: "lp2", key: namedKey("smoke-lp2") };
const poolOf = (mkt: PublicKey) => deriveInsPool(INSM, mkt)[0];
const poolSt = async (mkt: PublicKey) => parseInsPool((await acct(conn, poolOf(mkt)))!);
/** simulation result with the module's own error names (500..509) */
const mname = (r: { code: number | null; name: string }) => (r.code !== null && INS_MODULE_ERRORS[r.code] ? `${r.name.replace(/ unknown.*$/, "")} ${INS_MODULE_ERRORS[r.code]}`.replace(/\s+/g, " ") : r.name);
const recKey = (mkt: PublicKey, lp: Lp) => `${mkt.toBase58()}:${lp.name}`;
const lpLed = (mkt: PublicKey, lp: Lp): { deposited: string; withdrawn: string } => ((smoke.lpLedger ??= {})[recKey(mkt, lp)] ??= { deposited: "0", withdrawn: "0" });
const lpLoss = (mkt: PublicKey, lp: Lp) => BigInt(lpLed(mkt, lp).deposited) - BigInt(lpLed(mkt, lp).withdrawn);
async function lpReceipt(mkt: PublicKey, lp: Lp): Promise<PublicKey | null> {
  const k = (smoke.receipts ??= {})[recKey(mkt, lp)];
  return k && (await acct(conn, new PublicKey(k))) ? new PublicKey(k) : null;
}
async function lpShares(mkt: PublicKey, lp: Lp): Promise<bigint> { const r = await lpReceipt(mkt, lp); return r ? parseModuleInsReceipt((await acct(conn, r))!).shares : 0n; }
/** the LP's quote token account (the funder's ATA, or the LP's own ATA topped up from the funder) */
async function lpToken(lp: Lp, need = 0n): Promise<PublicKey> {
  if (lp.key === funder) return fTok;
  const ata = (await getOrCreateAssociatedTokenAccount(conn, funder, MINT, lp.key.publicKey)).address;
  const bal = await tokBal(ata);
  if (bal < need) await send(`fund.${lp.name}.${Date.now()}`, [createTransferInstruction(fTok, ata, O, need - bal)]);
  return ata;
}
/** module Deposit, checked against the client's share math (insDepositMint) */
async function lpDeposit(label: string, mkt: PublicKey, lp: Lp, amount: bigint) {
  const tok = await lpToken(lp, amount);
  const m0 = await market(mkt), p0 = await poolSt(mkt), s0 = await lpShares(mkt, lp), pred = insDepositMint(p0.totalShares, m0, amount);
  if (!pred.ok) throw new Error(`${label}: the client predicts ${pred.code} (${pred.why})`);
  const pre: TransactionInstruction[] = [], signers: Keypair[] = lp.key === funder ? [] : [lp.key];
  let receipt = await lpReceipt(mkt, lp);
  if (!receipt) {
    const kp = Keypair.generate(); receipt = kp.publicKey; signers.push(kp);
    pre.push(SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rentOf(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM }));
    smoke.receipts[recKey(mkt, lp)] = kp.publicKey.toBase58(); save();
  }
  const sig = await send(label, [...pre, insDeposit(INSM, V, { market: mkt, receipt, owner: lp.key.publicKey, percolatorProgram: P, sourceToken: tok, amount })], signers);
  const L = lpLed(mkt, lp); L.deposited = (BigInt(L.deposited) + amount).toString(); save();
  const m1 = await market(mkt), p1 = await poolSt(mkt), s1 = await lpShares(mkt, lp);
  ck.ok(s1 - s0 === pred.minted && p1.totalShares === pred.newTotalShares && m1.insurance === m0.insurance + amount && m1.insFronted === m0.insFronted,
    `${label}: ${lp.name} deposited $${U(amount)} at NAV I + F = $${U(pred.nav)} over ${p0.totalShares} shares -> minted ${s1 - s0} (client predicted ${pred.minted}); totalShares ${p1.totalShares} (predicted ${pred.newTotalShares}); insurance $${U(m0.insurance)} -> $${U(m1.insurance)}`);
  return { minted: s1 - s0, sig };
}
/** module Withdraw (default: ALL of the LP's shares), checked against insWithdrawPayout: cash only */
async function lpWithdraw(label: string, mkt: PublicKey, lp: Lp, burn?: bigint) {
  const tok = await lpToken(lp), receipt = await lpReceipt(mkt, lp);
  if (!receipt) throw new Error(`${label}: ${lp.name} has no receipt on ${mkt.toBase58()}`);
  const m0 = await market(mkt), p0 = await poolSt(mkt), s0 = await lpShares(mkt, lp), b = burn ?? s0;
  const pred = insWithdrawPayout(b, m0.insurance, p0.totalShares), val = insShareValue(b, p0.totalShares, m0), t0 = await tokBal(tok);
  const sig = await send(label, [insWithdraw(INSM, V, { market: mkt, receipt, owner: lp.key.publicKey, percolatorProgram: P, destToken: tok, burnShares: b })], lp.key === funder ? [] : [lp.key]);
  const t1 = await tokBal(tok), m1 = await market(mkt), p1 = await poolSt(mkt), s1 = await lpShares(mkt, lp);
  const L = lpLed(mkt, lp); L.withdrawn = (BigInt(L.withdrawn) + (t1 - t0)).toString(); save();
  ck.ok(t1 - t0 === pred && s0 - s1 === b && p1.totalShares === p0.totalShares - b && m1.insurance === m0.insurance - pred && m1.insFronted === m0.insFronted,
    `${label}: ${lp.name} burned ${b} of ${p0.totalShares} shares for CASH floor(burn x I / total) = $${U(t1 - t0)} (client predicted $${U(pred)}${val.fronted > 0n ? `; its part of the front, $${U(val.fronted)}, is forfeited` : ""}); insurance $${U(m0.insurance)} -> $${U(m1.insurance)}, insFronted $${U(m1.insFronted)} unchanged, totalShares ${p1.totalShares}`);
  return { paid: t1 - t0, burned: b, forfeited: val.fronted, sig };
}
/** an operator-oracle market whose insuranceAuth is its InsuranceModule pool: CreateMarket + InitPool in ONE transaction */
async function newModuleMarket(label: string, params: MarketParamsV2, cooldownSlots = 0n): Promise<PublicKey> {
  const mKp = Keypair.generate(), pool = poolOf(mKp.publicKey);
  await send(`${label}.market+pool`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mKp.publicKey, lamports: await rentOf(V2.sizes.market), space: V2.sizes.market, programId: P }),
    createMarketV2(P, { dex: DEX, market: mKp.publicKey, mint: MINT, oracleAuth: O, creator: O, params: { ...params, insuranceAuth: pool } }),
    insInitPool(INSM, { payer: O, market: mKp.publicKey, dex: DEX, quoteMint: MINT, percolatorProgram: P, cooldownSlots })], [mKp]);
  return mKp.publicKey;
}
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
function keeperOnce(symbols: Record<string, PublicKey>, outFile: string, extraEnv: Record<string, string> = {}): { status: number | null; log: string } {
  const smokeMani = `${path.dirname(MANI_PATH)}/proof/manifest-v2-devnet-liquidator.json`;
  fs.mkdirSync(path.dirname(smokeMani), { recursive: true });
  writeManifest(smokeMani, { ...mani, markets: { ...mani.markets, ...Object.fromEntries(Object.entries(symbols).map(([n, k]) => [n, { market: k.toBase58() }])) }, smoke: undefined, signatures: undefined });
  const tmp = fs.mkdtempSync("/tmp/lean-v2-smoke-");
  const out = spawnSync("npx", ["tsx", `${REPO}/scripts/_lean-liquidator.ts`, "--live", "--once"], { encoding: "utf8", cwd: REPO, maxBuffer: 1 << 24,
    env: { ...process.env, LEAN_MANIFEST: smokeMani, LEAN_RPC_URL: rpcUrl, LEAN_SYMBOLS: Object.keys(symbols).join(","), LIQUIDATOR_KEYPAIR: `${KEY_DIR}/liquidator.json`, BUDGET_DIR: `${tmp}/budget`, LOCK_FILE: `${tmp}/lock`, HEALTH_FILE: `${tmp}/health.json`, REFRESH_MIN_LOSS_USD: "1000000", ...extraEnv } });
  const klog = maskSecrets(`${out.stdout ?? ""}${out.stderr ?? ""}`).split("\n").filter((l) => l && !/npm warn/.test(l));
  fs.writeFileSync(`${path.dirname(MANI_PATH)}/proof/${outFile}`, klog.join("\n") + "\n");
  for (const l of klog.filter((x) => /liquidator LIVE|policy:|LIQUIDATED|WIND-DOWN|FAILED|ALARM|stats:/.test(x))) say(`    keeper| ${l.slice(0, 420)}`);
  return { status: out.status, log: klog.join("\n") };
}
const bilateral = async (label: string, mkt: PublicKey, long: [PublicKey, Keypair], short: [PublicKey, Keypair], mode: number, qty: bigint) =>
  send(label, (await withLegRefresh(conn, [trade(P, { dex: DEX, market: mkt, longPortfolio: long[0], longOwner: long[1].publicKey, shortPortfolio: short[0], shortOwner: short[1].publicKey, mode: mode as any, qty })], { percolator: P })).instructions,
    [long[1], short[1]].filter((k) => !k.publicKey.equals(O)));

// ============================================================================ 7 fronting (single market, module pool with two LPs)
async function fronting() {
  say(`\n[7 FRONTING on FRT (maxFrontBps ${FRT_FRONT}, insuranceAuth = InsuranceModule pool, LP1 $12 + LP2 $8): front / LP leaves while fronted / repay | bankrupt loser -> unpaid front shared by the LPs | PIN REGRESSION]`);
  const f: any = (smoke.frt ??= {});
  const D1 = 12_000_000n, D2 = 8_000_000n, INS = D1 + D2, Q = 1_000_000n;
  if (!f.market) { f.market = (await newModuleMarket("FRT", { ...OP_PARAMS, maxFrontBps: FRT_FRONT }, 0n)).toBase58(); save(); }
  const FRT = new PublicKey(f.market), loserKey = namedKey("smoke-loser"), M = { FRT };
  if (!f.lpIn) {
    await lpDeposit("FRT.lp1-deposit", FRT, LP1, D1);
    await lpDeposit("FRT.lp2-deposit", FRT, LP2, D2);
    f.lpIn = true; save();
  }
  { const m = await market(FRT), pl = await poolSt(FRT), pa = await conn.getAccountInfo(poolOf(FRT), "confirmed");
    ck.ok(m.abi === "v2" && m.maxFrontBps === FRT_FRONT && m.insuranceAuth?.equals(poolOf(FRT)) === true && pa!.owner.equals(INSM) && pa!.data.length === INS_POOL_SIZE && pl.market.equals(FRT) && pl.cooldownSlots === 0n,
      `FRT market ${FRT.toBase58()}: ${V2.sizes.market} B, maxFrontBps ${m.maxFrontBps}, insuranceAuth = pool PDA ${poolOf(FRT).toBase58()} (152 B, owned by the module, created by InitPool in the market's transaction, cooldown 0); insurance $${U(m.insurance)}, insFronted $${U(m.insFronted)}, totalShares ${pl.totalShares} (LP1 ${await lpShares(FRT, LP1)}, LP2 ${await lpShares(FRT, LP2)}, dead ${DEAD_INS_SHARES})`); }
  if (!f.winner) { f.winner = (await newPortfolio("FRT.winner", funder, 15_000_000n)).toBase58(); save(); }
  if (!f.loser) { f.loser = (await newPortfolio("FRT.loser", loserKey, 11_000_000n)).toBase58(); save(); }
  const W = new PublicKey(f.winner), L = new PublicKey(f.loser);
  if (!f.opened) { await walk(FRT, 100_000_000n); await bilateral("FRT.open", FRT, [W, funder], [L, loserKey], TRADE_MODE.OPEN, Q); f.opened = true; save(); }
  await cons("FRT start", M);
  const tok2 = await lpToken(LP2), rc2 = (await lpReceipt(FRT, LP2))!;

  // ---- A: front, LP2 leaves WHILE fronted, the loser repays, LP2 comes back
  if (!f.roundA) {
    await walk(FRT, 103_000_000n); await rampWait(FRT, [FRT]);
    const m0 = await market(FRT), w0 = await eqOf(W), pW = await predict(FRT, W);
    const sigW = await send("FRT.A.refresh-winner", [refreshLeg(P, { dex: DEX, market: FRT, portfolio: W })]);
    const m1 = await market(FRT), w1 = await eqOf(W);
    ck.ok(m1.insFronted > 0n && m1.insFronted === pW.refresh.fronted && m0.insurance - m1.insurance === m1.insFronted && w1 - w0 === m1.insFronted,
      `A front: winner (long ${Q} from $100, mark $${U(m1.markPrice)}) refreshed BEFORE the loser: fronted $${U(m1.insFronted)} (client predicted $${U(pW.refresh.fronted)}); insurance $${U(m0.insurance)} -> $${U(m1.insurance)}, winner capital +$${U(w1 - w0)}`);
    await cons("A fronted", M);
    // who can take insurance out, and how much, while a front is outstanding
    const s2 = await lpShares(FRT, LP2), pl = await poolSt(FRT), v2 = insShareValue(s2, pl.totalShares, m1);
    const core = await simulate(conn, O, [withdrawInsuranceV2(P, V, { market: FRT, insuranceAuth: O, destToken: fTok, amount: 1n })]);
    const foreign = await simulate(conn, O, [insWithdraw(INSM, V, { market: FRT, receipt: rc2, owner: O, percolatorProgram: P, destToken: fTok, burnShares: 1n })]);
    const over = await simulate(conn, O, [insWithdraw(INSM, V, { market: FRT, receipt: rc2, owner: LP2.key.publicKey, percolatorProgram: P, destToken: tok2, burnShares: s2 + 1n })]);
    const all = await simulate(conn, O, [insWithdraw(INSM, V, { market: FRT, receipt: rc2, owner: LP2.key.publicKey, percolatorProgram: P, destToken: tok2, burnShares: s2 })]);
    ck.ok(core.code === 102 && foreign.code === 111 && over.code === 108 && all.ok,
      `while insFronted $${U(m1.insFronted)}: core WithdrawInsurance signed by the market's creator simulates ${core.name} (only the pool PDA is insuranceAuth); module Withdraw of LP2's receipt signed by another key simulates ${mname(foreign)}; LP2 burning 1 share more than it has simulates ${mname(over)}; LP2 burning ALL its shares simulates ${all.name} (4fcb8ac: 119)`);
    const wd = await lpWithdraw("FRT.A.lp2-withdraw-all-while-fronted", FRT, LP2);
    const m2 = await market(FRT);
    ck.ok(wd.paid === v2.cash && wd.forfeited === v2.fronted && v2.fronted > 0n && m2.insFronted === m1.insFronted,
      `A LP2 leaves while fronted: its ${s2} shares had NAV $${U(v2.nav)} = cash $${U(v2.cash)} + $${U(v2.fronted)} of the front; Withdraw paid the cash only: $${U(wd.paid)}. The fronted part stays with the pool (LP1 + dead shares)`);
    await cons("A fronted, LP2 out", M);
    const pL = await predict(FRT, L);
    const sigL = await send("FRT.A.refresh-loser", [refreshLeg(P, { dex: DEX, market: FRT, portfolio: L })]);
    const m3 = await market(FRT), pl3 = await poolSt(FRT), s1 = await lpShares(FRT, LP1), v1 = insShareValue(s1, pl3.totalShares, m3);
    ck.ok(m3.insFronted === 0n && m3.insurance === m2.insurance + m1.insFronted && pL.refresh.repaid === m1.insFronted && m3.lastRampSlot === m2.lastRampSlot && m3.deficitMode === 0,
      `A repay: the loser's refresh repays $${U(m1.insFronted)} (client predicted $${U(pL.refresh.repaid)}) INTO I_m: insurance $${U(m2.insurance)} -> $${U(m3.insurance)}, insFronted $${U(m3.insFronted)}; no ramp stamp`);
    ck.ok(v1.cash > D1, `A after the repay: LP1's ${s1} shares are worth $${U(v1.cash)} (deposited $${U(D1)}): it collected the $${U(wd.forfeited)} LP2 gave up by leaving while fronted`);
    await cons("A repaid", M);
    const back = await lpDeposit("FRT.A.lp2-redeposit", FRT, LP2, INS - m3.insurance);
    f.roundA = { mark: m1.markPrice.toString(), fronted: m1.insFronted.toString(), predictedFronted: pW.refresh.fronted.toString(), lp2Shares: s2.toString(), lp2Nav: v2.nav.toString(), lp2Cash: wd.paid.toString(), lp2Forfeited: wd.forfeited.toString(),
      repaid: m1.insFronted.toString(), predictedRepaid: pL.refresh.repaid.toString(), lp1ValueAfterRepay: v1.cash.toString(), lp2ReMinted: back.minted.toString(),
      sims: { coreWithdrawByWallet: core.name, foreignOwner: mname(foreign), overShares: mname(over), allShares: all.name }, sigWinner: sigW, sigWithdraw: wd.sig, sigLoser: sigL }; save();
    await cons("A insurance back at $20", M);
  }

  // ---- B (a603814): buffer $1.00 < the bad debt. Front + bankrupt loser -> the buffer is consumed (it repays the front
  //      first), the SAME Liquidate puts the market into WINDDOWN; the rest of the front stays unpaid and is shared by
  //      the LPs; PIN REGRESSION (every LP leaves with the front unpaid)
  if (!f.roundB) {
    const BUF = 1_000_000n;
    if (!f.bufferIn) {
      const b0 = (await market(FRT)).buffer ?? 0n;
      await send("FRT.B.deposit-buffer", [depositBuffer(P, V, { market: FRT, depositor: O, sourceToken: fTok, amount: BUF })]);
      const mB = await market(FRT), wdNone = await simulate(conn, O, [withdrawBuffer(P, V, { market: FRT, bufferAuth: O, destToken: fTok, amount: 1n })]);
      ck.ok(b0 === 0n && mB.buffer === BUF && mB.bufferAuth === null && wdNone.code === 102 && mB.status === STATUS.ACTIVE,
        `B buffer: op 24 DepositBuffer $${U(BUF)} -> Market.buffer $${U(mB.buffer ?? 0n)}; FRT was created without a bufferAuth (donate-only): op 25 WithdrawBuffer signed by the creator simulates ${wdNone.name}`);
      f.bufferIn = { amount: BUF.toString(), withdrawByCreator: wdNone.name }; save();
      await cons("B buffer funded", M);
    }
    await walk(FRT, 113_000_000n);
    const m0 = await market(FRT), w0 = await eqOf(W), l0 = await eqOf(L), pW = await predict(FRT, W), pL0 = await predict(FRT, L);
    const rL = await simulate(conn, O, [refreshLeg(P, { dex: DEX, market: FRT, portfolio: L })]);
    ck.ok(!pL0.refreshOk && pL0.liq.settle.badDebt > BUF && rL.code === 107, `B: at $${U(m0.markPrice)} the loser (capital $${U(l0)}) is BANKRUPT: client bad debt $${U(pL0.liq.settle.badDebt)} > the buffer $${U(BUF)}, RefreshLeg simulates ${rL.name}`);
    const sigW = await send("FRT.B.refresh-winner", [refreshLeg(P, { dex: DEX, market: FRT, portfolio: W })]);
    const m1 = await market(FRT), w1 = await eqOf(W);
    ck.ok(m1.insFronted > 0n && m1.insFronted === pW.refresh.fronted && m0.insurance - m1.insurance === m1.insFronted && w1 - w0 === m1.insFronted,
      `B front: winner refreshed first: fronted $${U(m1.insFronted)} (client predicted $${U(pW.refresh.fronted)}); insurance $${U(m0.insurance)} -> $${U(m1.insurance)}`);
    await cons("B fronted", M);
    const wdFresh = await simulate(conn, O, [startWindDown(P, { market: FRT, caller: O })]);
    const pL = await predict(FRT, L), dec = decideLiquidation(pL, marketState(FRT, (await acct(conn, FRT))!), { ...DEFAULT_LIQUIDATOR_POLICY, takeover: true });
    const st = pL.liq.settle;
    ck.ok(dec.action === "liquidate" && dec.mode === 0 && st.writtenOff === 0n && st.shortfall === st.badDebt && st.bufferPaid === BUF && st.windDownTriggered === true && st.frontUnpaid === m1.insFronted - st.repaid && st.repaid === l0 + BUF,
      `client: ${dec.action} mode ${dec.mode} [${dec.reason}] — bad debt $${U(st.badDebt)}: the buffer pays $${U(st.bufferPaid ?? 0n)} of it (all it has -> the market winds down in this instruction); repaid to insurance $${U(st.repaid)} = the loser's $${U(l0)} + the buffer's $${U(BUF)}; insFronted left unpaid $${U(st.frontUnpaid)}`);
    const t0 = await tokBal(fTok);
    const sigQ = await send("FRT.B.liquidate-loser", [liquidate(P, V, { market: FRT, portfolio: L, liquidatorToken: fTok, mode: 0, reqQty: 0n })]);
    const m2 = await market(FRT), l2 = await eqOf(L), t1 = await tokBal(fTok);
    ck.ok(m2.insFronted === st.frontUnpaid && m2.insFronted > 0n && m2.insurance === m1.insurance + st.repaid && l2 === 0n && m2.status === STATUS.WINDDOWN && m2.buffer === 0n && m2.cumBadDebtPaid === BUF
      && m2.oiShort === 0n && m2.rawBasisShort === 0n && m2.oiLong === Q && m2.rawBasisLong === Q && m2.adlLong === ADL_ONE && t1 - t0 === pL.liq.liqFee,
      `B bankruptcy: Liquidate mode 0 took the loser's last $${U(l0)} and the whole buffer $${U(BUF)}: repaid $${U(m2.insurance - m1.insurance)} into I_m (predicted $${U(st.repaid)}), liq fee $${U(t1 - t0)}; insFronted $${U(m1.insFronted)} -> $${U(m2.insFronted)} UNPAID (predicted $${U(st.frontUnpaid)}); ` +
      `buffer $${U(m2.buffer ?? 0n)}, cumBadDebtPaid $${U(m2.cumBadDebtPaid ?? 0n)}; status ${m2.statusName} — the buffer ran out, the market is over; the bankrupt short was closed WITHOUT ADL: oi ${m2.oiLong}/${m2.oiShort}, raw ${m2.rawBasisLong}/${m2.rawBasisShort}, adlLong ${m2.adlLong} (the winner's long is still open)`);
    const wdAfter = await simulate(conn, O, [startWindDown(P, { market: FRT, caller: liqKey.publicKey })]), upd = await simulate(conn, O, [updateOracle(P, { market: FRT, oracleAuth: O, price: m2.markPrice })]);
    ck.ok(wdFresh.code === 105 && wdAfter.code === 101 && upd.code === 101, `StartWindDown with a FRESH oracle: before the bankruptcy simulates ${wdFresh.name}; after it ${wdAfter.name} (already WINDDOWN — nobody had to call it); UpdateOracle simulates ${upd.name}: the mark is frozen at $${U(m2.markPrice)}`);
    if (process.env.CAPTURE_FIXTURE === "1") { // a real a603814 market with an UNPAID front after a buffer charge + its module pool and a receipt
      const fp = `${REPO}/tests/lean/fixtures/v2-devnet.json`, fxj = JSON.parse(fs.readFileSync(fp, "utf8"));
      fxj.accounts.marketFronted = (await acct(conn, FRT))!.toString("hex");
      fxj.accounts.insPool = (await acct(conn, poolOf(FRT)))!.toString("hex");
      fxj.accounts.insReceipt = (await acct(conn, (await lpReceipt(FRT, LP1))!))!.toString("hex");
      const plF = await poolSt(FRT);
      fxj.known.fronted = { market: FRT.toBase58(), insFronted: m2.insFronted.toString(), insurance: m2.insurance.toString(), insuranceAuth: poolOf(FRT).toBase58(), insuranceModule: INSM.toBase58(), poolTotalShares: plF.totalShares.toString(),
        lp1: O.toBase58(), lp1Shares: (await lpShares(FRT, LP1)).toString(), status: m2.status, windDownSlot: m2.windDownSlot.toString(), buffer: (m2.buffer ?? 0n).toString(), cumFronted: (m2.cumFronted ?? 0n).toString(), cumRepaid: (m2.cumRepaid ?? 0n).toString(), cumBadDebtPaid: (m2.cumBadDebtPaid ?? 0n).toString(),
        note: "operator-oracle smoke market right after the bankrupt loser's Liquidate mode 0 emptied the $1 buffer (WINDDOWN); pool with two LPs" };
      fs.writeFileSync(fp, JSON.stringify(fxj, null, 1) + "\n");
      say("    captured accounts.marketFronted / insPool / insReceipt into tests/lean/fixtures/v2-devnet.json");
    }
    await cons("B after the bankruptcy", M);
    // the winner's leg is closed like every leg of a wind-down: op 13, at once (06b4f17 has no exit window)
    const early = await simulate(conn, O, [clearDeadLeg(P, { dex: DEX, market: FRT, portfolio: W })]), slotE = BigInt(await conn.getSlot("confirmed"));
    await waitSlotPast(m2.windDownSlot + m2.exitWindow, "FRT exit window");
    const sigC = await send("FRT.B.clear-dead-leg", [clearDeadLeg(P, { dex: DEX, market: FRT, portfolio: W })]);
    const m3 = await market(FRT);
    ck.ok(slotE > 0n && early.ok && m2.windDownSlot === 0n && m2.exitWindow === 0n && m3.rawBasisLong === 0n && m3.rawBasisShort === 0n && m3.oiLong === 0n && m3.activeLegs === 0n && m3.totalPosPnl === 0n && m3.insFronted === m2.insFronted && m3.status === STATUS.WINDDOWN,
      `Op 13 on the winner (right after the bankruptcy it already simulated ${early.name}: no exit window, windDownSlot / exitWindow read ${m2.windDownSlot} / ${m2.exitWindow}): market EMPTY in WINDDOWN, insFronted still $${U(m3.insFronted)} (the 4fcb8ac pin state)`);
    // PIN REGRESSION + loss sharing: both LPs burn everything with the front unpaid
    const pl = await poolSt(FRT), s1 = await lpShares(FRT, LP1), s2 = await lpShares(FRT, LP2), v1 = insShareValue(s1, pl.totalShares, m3), v2 = insShareValue(s2, pl.totalShares, m3);
    const w1r = await lpWithdraw("FRT.B.PIN-lp1-withdraw-with-unpaid-front", FRT, LP1);
    const w2r = await lpWithdraw("FRT.B.PIN-lp2-withdraw-with-unpaid-front", FRT, LP2);
    const m4 = await market(FRT), pl4 = await poolSt(FRT), loss1 = lpLoss(FRT, LP1), loss2 = lpLoss(FRT, LP2);
    ck.ok(m4.insFronted === m3.insFronted && pl4.totalShares === DEAD_INS_SHARES && loss1 + loss2 === m4.insFronted + m4.insurance && m4.insurance < 10_000n && m4.insFronted === st.badDebt - BUF,
      `PIN REGRESSION: with $${U(m3.insFronted)} of UNPAID front on the empty WINDDOWN market both LPs withdrew all their cash (4fcb8ac: 119 until resolve): LP1 $${U(w1r.paid)} for ${s1} shares, LP2 $${U(w2r.paid)} for ${s2} shares (of ${pl.totalShares}). Over both rounds LP1 is ${loss1 >= 0n ? `-$${U(loss1)}` : `+$${U(-loss1)}`}, LP2 is ${loss2 >= 0n ? `-$${U(loss2)}` : `+$${U(-loss2)}`}: together $${U(loss1 + loss2)} == the unpaid front $${U(m4.insFronted)} + ${m4.insurance} atoms left to the ${DEAD_INS_SHARES} dead shares. The unpaid front == bad debt $${U(st.badDebt)} - buffer $${U(BUF)}: the buffer took the first $${U(BUF)} of the LPs' loss (the winner kept +$${U(w1 - w0)})`);
    const d2 = w2r.paid > v2.cash ? w2r.paid - v2.cash : v2.cash - w2r.paid;
    ck.ok(w1r.paid === v1.cash && d2 <= 1n && v1.fronted > 0n && v2.fronted > 0n,
      `the unpaid front is shared pro rata by shares (client insShareValue before the withdrawals): LP1 ${s1} shares = cash $${U(v1.cash)} + $${U(v1.fronted)} of the front (lost), LP2 ${s2} shares = cash $${U(v2.cash)} + $${U(v2.fronted)} (lost); paid $${U(w1r.paid)} / $${U(w2r.paid)}`);
    await cons("B pin regression: every LP out, front unpaid", M);
    // a deposit WHILE a front is unpaid is priced at I + F, but can only ever leave at cash value (WINDDOWN still takes deposits)
    const AMT = 5_000_000n, predD = insDepositMint(pl4.totalShares, m4, AMT);
    const dep = await lpDeposit("FRT.B.lp1-deposit-next-to-unpaid-front", FRT, LP1, AMT);
    const m5 = await market(FRT), pl5 = await poolSt(FRT), v5 = insShareValue(dep.minted, pl5.totalShares, m5);
    ck.ok(predD.ok && v5.cash < AMT, `B deposit next to an unpaid front: $${U(AMT)} bought ${dep.minted} shares at NAV $${U(m4.insurance + m4.insFronted)} (I ${m4.insurance} atoms + F $${U(m4.insFronted)}) over ${pl4.totalShares} dead shares; they can be withdrawn for $${U(v5.cash)} — $${U(AMT - v5.cash)} of the deposit now belongs to the dead shares (nobody)`);
    await cons("B $5 deposited next to the unpaid front", M);
    f.roundB = { mark: m0.markPrice.toString(), fronted: m1.insFronted.toString(), predictedFronted: pW.refresh.fronted.toString(), loserCapital: l0.toString(), badDebt: st.badDebt.toString(), buffer: BUF.toString(), bufferPaid: (st.bufferPaid ?? 0n).toString(),
      repaid: (m2.insurance - m1.insurance).toString(), predictedRepaid: st.repaid.toString(), windDownSlot: m2.windDownSlot.toString(),
      unpaid: m2.insFronted.toString(), predictedUnpaid: st.frontUnpaid.toString(), lp1Paid: w1r.paid.toString(), lp2Paid: w2r.paid.toString(), lp1Loss: loss1.toString(), lp2Loss: loss2.toString(), deadShareCash: m4.insurance.toString(), winnerGain: (w1 - w0).toString(),
      depositNextToFront: { amount: AMT.toString(), minted: dep.minted.toString(), cashValue: v5.cash.toString() }, sims: { windDownFreshBefore: wdFresh.name, windDownAfter: wdAfter.name, updateOracleAfter: upd.name, op13InExitWindow: early.name },
      sigWinner: sigW, sigLiquidate: sigQ, sigClear: sigC, sigPinWithdraw1: w1r.sig, sigPinWithdraw2: w2r.sig }; save();
  }
}

// ============================================================================ 8 cross margin + fronting on two operator markets
async function cross() {
  say("\n[8 CROSS + FRONTING on XA / XB (operator oracles, maxFrontBps 10000, insuranceAuth = InsuranceModule pools, LP1 $20 each)]");
  const x: any = (smoke.cross ??= {});
  const INS = 20_000_000n, Q = 1_000_000n, H = 500_000n;
  const xKey = namedKey("smoke-cross"), yKey = namedKey("smoke-cross2");
  if (!x.XA) { x.XA = (await newModuleMarket("XA", { ...OP_PARAMS, maxStaleness: 9000n, maxFrontBps: 10_000n })).toBase58(); save(); }
  if (!x.XB) { x.XB = (await newModuleMarket("XB", { ...OP_PARAMS, maxStaleness: 9000n, maxFrontBps: 10_000n })).toBase58(); save(); }
  if (!x.lpIn) { await lpDeposit("XA.lp1-deposit", new PublicKey(x.XA), LP1, INS); await lpDeposit("XB.lp1-deposit", new PublicKey(x.XB), LP1, INS); x.lpIn = true; save(); }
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
    // the only LP leaves while the front is outstanding: cash only
    const wd = await lpWithdraw("XB.lp1-withdraw-all-while-fronted", XB, LP1);
    const bW = await market(XB);
    await cons("8.5 XB: the LP left while fronted", M);
    await fresh();
    const pY = await predict(XB, Y), dec = decideLiquidation(pY, marketState(XB, (await acct(conn, XB))!), { ...DEFAULT_LIQUIDATOR_POLICY, takeover: true });
    ck.ok(dec.action === "liquidate" && dec.mode === 0 && pY.liq.settle.shortfall === pY.liq.settle.badDebt, `client: ${dec.action} mode ${dec.mode} [${dec.reason}]: bad debt $${U(pY.liq.settle.badDebt)}, repays $${U(pY.liq.settle.repaid)}, unpaid front $${U(pY.liq.settle.frontUnpaid)}, ${pY.siblings.length} sibling step (Y's XA leg)`);
    const k = keeperOnce({ XA, XB }, "3c-liquidator-keeper-cross-bankrupt.txt");
    await sleep(2000);
    const b2 = await market(XB), y2 = await pfl(Y);
    ck.ok(k.status === 0 && /LIQUIDATED mode 0/.test(k.log) && b2.insFronted === pY.liq.settle.frontUnpaid && b2.insFronted > 0n && b2.insurance === bW.insurance + pY.liq.settle.repaid && b2.status === STATUS.WINDDOWN && (b2.buffer ?? 0n) === 0n && pY.liq.settle.windDownTriggered === true && pY.liq.settle.bufferPaid === 0n && !y2.legs.some((l) => l.market.equals(XB) && l.side !== SIDE.FLAT) && y2.legs.some((l) => l.market.equals(XA) && l.side === SIDE.LONG),
      `keeper exit ${k.status}: LIQUIDATED mode 0 (bankrupt leg of a cross portfolio): repaid $${U(b2.insurance - bW.insurance)} (predicted $${U(pY.liq.settle.repaid)}), insFronted $${U(b1.insFronted)} -> $${U(b2.insFronted)} UNPAID (predicted $${U(pY.liq.settle.frontUnpaid)}); XB has NO buffer: status ${b2.statusName} (set by the liquidation itself), oi ${b2.oiLong}/${b2.oiShort} (no ADL); Y keeps its XA leg (locked $${U(y2.totalLockedMm)}, capital $${U(y2.capital)})`);
    await cons("8.5 Y liquidated: unpaid front on XB", M);
    // the repay landed in a pool whose only LP has left: it belongs to the dead shares
    const plB = await poolSt(XB), lost = lpLoss(XB, LP1);
    const coreW = await simulate(conn, O, [withdrawInsuranceV2(P, V, { market: XB, insuranceAuth: O, destToken: fTok, amount: 1n })]);
    ck.ok(plB.totalShares === DEAD_INS_SHARES && (await lpShares(XB, LP1)) === 0n && coreW.code === 102 && lost === b2.insFronted + b2.insurance,
      `XB insurance LP: deposited $${U(INS)}, got $${U(wd.paid)} back by leaving while $${U(b1.insFronted)} was fronted: LOSS $${U(lost)} = the unpaid front $${U(b2.insFronted)} + $${U(b2.insurance)} that the bankrupt loser repaid AFTER the LP left. That repay sits in I_m, owned by the ${DEAD_INS_SHARES} dead shares: no receipt can claim it, core WithdrawInsurance by a wallet simulates ${coreW.name}`);
    // a603814: no StartWindDown is needed (or possible): the bankruptcy on the buffer-less market wound it down
    await touch(XA);
    const bWD = await market(XB);
    const wdSim = await simulate(conn, O, [startWindDown(P, { market: XB, caller: liqKey.publicKey })]);
    ck.ok(bWD.status === STATUS.WINDDOWN && wdSim.code === 101, `XB (no buffer): in WINDDOWN since the bankrupt leg's Liquidate — nobody called StartWindDown (it now simulates ${wdSim.name})`);
    if (bWD.rawBasisShort > 0n || bWD.rawBasisLong > 0n) {
      // 06b4f17: in WINDDOWN op 13 closes CP's leg alone, at once (no exit window)
      const early = await simulate(conn, O, [clearDeadLeg(P, { dex: DEX, market: XB, portfolio: CP })]), slotE = BigInt(await conn.getSlot("confirmed"));
      await waitSlotPast(bWD.windDownSlot + bWD.exitWindow, "XB exit window", [XA]);
      const cpSt = portfolioState(CP, (await acct(conn, CP))!), xbSt = marketState(XB, (await acct(conn, XB))!), cpLeg = cpSt.legs.find((l) => l.market === XB.toBase58() && l.side !== SIDE.FLAT)!;
      const simC = simWindDownCloseLeg(xbSt, cpSt, cpLeg, BigInt(await conn.getSlot("confirmed")) + 1n);
      await send("CP.clear-dead-XB-leg", [clearDeadLeg(P, { dex: DEX, market: XB, portfolio: CP })]);
      const bC = await market(XB), cpC = await pfl(CP);
      ck.ok(simC.ok && slotE > 0n && early.ok && bC.oiLong === xbSt.oiLong && bC.oiShort === xbSt.oiShort && bC.rawBasisLong === 0n && bC.rawBasisShort === 0n && bC.activeLegs === 0n && cpC.capital === cpSt.capital && cpC.totalLockedMm === cpSt.totalLockedMm && bC.insFronted === xbSt.insFronted,
        `XB wind-down (cross portfolio CP, the winner; the bankrupt side was closed without ADL): op 13 simulated ${early.name} at once (no exit window); one Op 13 closed CP's XB leg: oi ${bC.oiLong}/${bC.oiShort} raw ${bC.rawBasisLong}/${bC.rawBasisShort}, active legs ${bC.activeLegs}, CP capital $${U(cpC.capital)} locked $${U(cpC.totalLockedMm)} == predicted, insFronted $${U(bC.insFronted)} still unpaid; CP's XA leg untouched`);
    }
    x.bankrupt = { mark: b0.markPrice.toString(), fronted: b1.insFronted.toString(), predictedFronted: pC.refresh.fronted.toString(), badDebt: pY.liq.settle.badDebt.toString(), repaid: (b2.insurance - bW.insurance).toString(), predictedRepaid: pY.liq.settle.repaid.toString(),
      unpaid: b2.insFronted.toString(), predictedUnpaid: pY.liq.settle.frontUnpaid.toString(), lpPaidWhileFronted: wd.paid.toString(), lpLoss: lost.toString(), strandedWithDeadShares: b2.insurance.toString(), sigWinner: sigW, sigWithdraw: wd.sig, windDownBy: "the bankrupt leg's Liquidate (no buffer)", windDownSlot: bWD.windDownSlot.toString(),
      sig: /LIQUIDATED mode 0[^\n]*?([1-9A-HJ-NP-Za-km-z]{86,88})/.exec(k.log)?.[1] ?? null }; save();
    await cons("8.5 XB: all insurance withdrawn, front unpaid", M);
  }
}

// ============================================================================ 9 resolve = write-off
async function resolveWriteOff() {
  say("\n[9 RESOLVE: FRT (buffer ran out) and XB (no buffer), both wound down by their bankruptcy -> ResolveMarket zeroes insFronted (the write-off)]");
  const jobs: [string, any, PublicKey][] = [["FRT", smoke.frt, new PublicKey(smoke.frt.market)], ["XB", smoke.cross, new PublicKey(smoke.cross.XB)]];
  for (const [name, rec, mkt] of jobs) {
    if (rec.resolved) continue;
    const m0 = await market(mkt);
    ck.ok(m0.oiLong === 0n && m0.rawBasisLong === 0n && m0.rawBasisShort === 0n, `${name}: empty (oi 0, raw basis ${m0.rawBasisLong}/${m0.rawBasisShort}, legs ${m0.activeLegs}), status ${m0.status}, insurance $${U(m0.insurance)}, insFronted $${U(m0.insFronted)}`);
    if (m0.status === STATUS.ACTIVE) {
      const early = await simulate(conn, O, [startWindDown(P, { market: mkt, caller: O })]);
      if (BigInt(await conn.getSlot("confirmed")) <= m0.lastOracleSlot + m0.maxStaleness) ck.ok(early.code === 105, `${name}: StartWindDown while the oracle is fresh and deficitMode ${m0.deficitMode} simulates ${early.name} (an unpaid front on a market WITHOUT a deficit cannot be written off while anybody keeps the oracle alive)`);
      await waitSlotPast(m0.lastOracleSlot + m0.maxStaleness, `${name} operator oracle going stale (maxStaleness ${m0.maxStaleness})`);
      await send(`${name}.start-wind-down`, [startWindDown(P, { market: mkt, caller: O })]);
    }
    let sR = "";
    for (let i = 0; ; i++) { try { sR = await send(`${name}.resolve`, [resolveMarket(P, { dex: DEX, market: mkt })]); break; } catch (e) { if (i >= 5) throw e; say(`    retry resolve (${String((e as Error).message).slice(0, 100)})`); await sleep(6000); } }
    const m1 = await market(mkt);
    ck.ok(m1.status === STATUS.RESOLVED && m0.insFronted > 0n && m1.insFronted === 0n && m1.insurance === m0.insurance,
      `${name}: RESOLVED: insFronted $${U(m0.insFronted)} -> $${U(m1.insFronted)} (written off; nobody is charged for it any more), insurance $${U(m0.insurance)} -> $${U(m1.insurance)} (the write-off takes NOTHING from what is in I_m)`);
    // 1ec11db: no deposit into a RESOLVED market (ba9b7d8 accepted it)
    const rk = Keypair.generate();
    const dCore = await simulate(conn, O, [depositInsuranceV2(P, V, { market: mkt, depositor: O, sourceToken: fTok, amount: 1n })]);
    const dMod = await simulate(conn, O, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rk.publicKey, lamports: await rentOf(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM }),
      insDeposit(INSM, V, { market: mkt, receipt: rk.publicKey, owner: O, percolatorProgram: P, sourceToken: fTok, amount: 2_000_000n })]);
    ck.ok(dCore.code === 101 && !dMod.ok, `${name} RESOLVED: core DepositInsurance simulates ${dCore.name}, module Deposit simulates ${mname(dMod)} (1ec11db: ACTIVE / WINDDOWN only)`);
    // LPs still in the pool leave from the RESOLVED market
    for (const lp of [LP1, LP2]) if ((await lpShares(mkt, lp)) > 0n) await lpWithdraw(`${name}.${lp.name}-withdraw-after-resolve`, mkt, lp);
    const m2 = await market(mkt), pl = await poolSt(mkt), tomb = await simulate(conn, O, [tombstoneMarket(P, { market: mkt })]);   // the r4 bytes of op 18
    const closeM = await simulate(conn, O, [closeAccount(P, { account: mkt, authority: O, destination: liqKey.publicKey })]);
    let tombThrew = false; try { tombstoneMarket(P, { market: mkt }, "v2"); } catch { tombThrew = true; }
    ck.ok(pl.totalShares === DEAD_INS_SHARES && m2.insurance > 0n && tomb.code === 123 && closeM.code === 119 && tombThrew,
      `${name} after every LP left: $${U(m2.insurance)} stays in I_m for the ${DEAD_INS_SHARES} dead shares; a RESOLVED market with an insuranceAuth is not swept to the reward pot. Op 18 TombstoneMarket simulates ${tomb.name} (removed at 06b4f17; the v2 builder throws); CloseAccount of the market simulates ${closeM.name} (needs insurance == 0) — the market account can never be closed`);
    rec.resolved = { writtenOff: m0.insFronted.toString(), insuranceAtResolve: m0.insurance.toString(), leftForDeadShares: m2.insurance.toString(), depositCore: dCore.name, depositModule: mname(dMod), tombstone: tomb.name, sigResolve: sR }; save();
    await cons(`9 ${name} resolved`, { [name]: mkt });
  }
}

// ============================================================================ 10 REGRESSIONS (d5d3ee7): B1 deficit wind-down, single-leg Op 13 wind-down close
/** Three markets with the 1ec11db / d5d3ee7 regression pre-state (one bankrupt short of 2.0 against 3.0 of longs: oi 1e6 /
 *  1e6, raw basis 3e6 / 1e6, adlLong 333,333,333 — a haircut ratio of 3, not exact in the 1e9 index), each wound down in
 *  deficit mode by a STRANGER and emptied with Op 13 ClearDeadLeg, ONE leg per instruction, no owner signature:
 *    FCP  ONE long of 3.0                        winner first: long0, then short1 (oi 0 / 1,000,000 in between)
 *    FCS  longs 2.0 + 1.0                        by the PRODUCTION KEEPER (WINDDOWN_CLOSE=on): loser first, then the
 *                                                winners, RefreshLeg, ResolveMarket — one --once tick
 *    FCD  longs 2,999,998 + a dust leg of raw 2  long0 (closes 999,999 oi), the dust leg LAST on its side (snaps oi 1), short1
 *  Probes: op 13 on the ACTIVE market 118, op 13 inside the exit window 117, op 15 123.
 *  B1 is measured on the way: StartWindDown by a non-creator with a fresh oracle, before and after the bankruptcy. */
type WdCase = { tag: string; longs: bigint[]; caps: bigint[]; what: string; order: ["long" | "short", number][] | "keeper"; bufAuth: "none" | "wallet" };
/** a603814: the regression pre-state (a mode-0 ADL on a market that stays ACTIVE) needs a buffer larger than the bad debt */
const WD_BUFFER = 2_000_000n;
/** the regression markets' oracle is left to go stale (the only way to wind down a market whose buffer covers its bad debt) */
const WD_MAX_STALENESS = 150n;
const WD_CASES: WdCase[] = [
  { tag: "FCP", longs: [3_000_000n], caps: [60_000_000n], what: "ONE long of 3.0 (the 1ec11db deadlock scenario)", order: [["long", 0], ["short", 0]], bufAuth: "none" },
  { tag: "FCS", longs: [2_000_000n, 1_000_000n], caps: [45_000_000n, 25_000_000n], what: "split long 2.0 + 1.0, emptied by the production keeper", order: "keeper", bufAuth: "wallet" },
  { tag: "FCD", longs: [2_999_998n, 2n], caps: [60_000_000n, 5_000_000n], what: "a dust long leg (raw 2) next to 2,999,998, the dust leg closed last on its side", order: [["long", 0], ["long", 1], ["short", 0]], bufAuth: "wallet" },
];
/** exit window of the regression markets: long enough for the "inside the window" probes (mainnet uses 10) */
const WD_EXIT_WINDOW = 40n;
/** a transaction paid and signed ONLY by the liquidator key — it owns none of the regression portfolios and created none of the markets */
async function sendStranger(label: string, ixs: TransactionInstruction[]): Promise<string> {
  await assertDevnet(conn);
  if ((await conn.getBalance(liqKey.publicKey)) < 20_000_000) await send("stranger.fund-sol", [SystemProgram.transfer({ fromPubkey: O, toPubkey: liqKey.publicKey, lamports: 100_000_000 })]);
  const s = await sendTx(conn, liqKey, ixs, [], 800_000);
  smoke.signatures[label] = s; save();
  say(`    tx ${label} (signed by the stranger ${liqKey.publicKey.toBase58().slice(0, 8)}… only): ${s}`);
  await sleep(1200);
  return s;
}
const legRaw = async (k: PublicKey, mkt: PublicKey) => (await pfl(k)).legs.find((l) => l.market.equals(mkt) && l.side !== SIDE.FLAT)?.rawBasis ?? 0n;
const legPnl = async (k: PublicKey, mkt: PublicKey) => (await pfl(k)).legs.find((l) => l.market.equals(mkt))?.posPnl ?? 0n;
const adlSt = (m: { oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint }) => ({ oiLong: m.oiLong, oiShort: m.oiShort, rawLong: m.rawBasisLong, rawShort: m.rawBasisShort });
const adlStr = (a: { oiLong: bigint; oiShort: bigint; rawLong: bigint; rawShort: bigint }) => `oi ${a.oiLong}/${a.oiShort} raw ${a.rawLong}/${a.rawShort}`;
/** the deleted op 15 as raw bytes (the client's builder refuses to build it for v2) */
const rawOp15 = (mkt: PublicKey, a: PublicKey, b: PublicKey) => new TxIx({ programId: P, keys: [DEX, mkt, a, b].map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })), data: Buffer.from([IX.ForceClosePair]) });
const mktSt = async (k: PublicKey) => marketState(k, (await acct(conn, k))!);
const pflSt = async (k: PublicKey) => portfolioState(k, (await acct(conn, k))!);
/** sum of the open legs' rawBasis on `mkt` per side == the market's rawBasis (what the single-leg wind-down relies on) */
async function sideSum(mkt: PublicKey, pfls: PublicKey[]) {
  const m = await market(mkt); let L = 0n, S = 0n;
  for (const k of pfls) for (const l of (await pfl(k)).legs) if (l.market.equals(mkt) && l.side !== SIDE.FLAT) { if (l.side === SIDE.LONG) L += l.rawBasis; else S += l.rawBasis; }
  return { ok: L === m.rawBasisLong && S === m.rawBasisShort, line: `legs ${L}/${S} == market rawBasis ${m.rawBasisLong}/${m.rawBasisShort}` };
}
/** ONE Op 13 on `k`'s open leg on `mkt`, signed by the stranger; the whole handler is predicted first (settlement with
 *  write-off, side update, margins) and compared with the chain. */
async function windDownClose(label: string, what: string, mkt: PublicKey, k: PublicKey, mk: Record<string, PublicKey>) {
  const ms = await mktSt(mkt), ps = await pflSt(k), m0 = cloneMkt(ms), p0 = clonePfl(ps);
  const leg = ps.legs.find((l) => l.market === mkt.toBase58() && l.side !== SIDE.FLAT && l.rawBasis > 0n);
  if (!leg) { ck.ok(false, `${label}: ${what} has no open leg on the market`); return null; }
  const side = leg.side === SIDE.LONG ? "long" as const : "short" as const, raw = leg.rawBasis;
  const kern = windDownCloseLegV2(adlSt(m0), side, raw);
  const sim = simWindDownCloseLeg(ms, ps, leg, BigInt(await conn.getSlot("confirmed")) + 1n);
  const sig = await sendStranger(label, [clearDeadLeg(P, { dex: DEX, market: mkt, portfolio: k })]);
  const m1 = await market(mkt), p1 = await pfl(k), l1 = p1.legs.find((l) => l.market.equals(mkt));
  const ok = sim.ok && !!kern && m1.oiLong === ms.oiLong && m1.oiShort === ms.oiShort && m1.rawBasisLong === ms.rawBasisLong && m1.rawBasisShort === ms.rawBasisShort
    && kern.oiLong === m1.oiLong && kern.oiShort === m1.oiShort && kern.rawLong === m1.rawBasisLong && kern.rawShort === m1.rawBasisShort
    && m1.adlLong === ms.adlLong && m1.adlShort === ms.adlShort && m1.realizedPool === ms.realizedPool && m1.totalPosPnl === ms.totalPosPnl && m1.status === ms.status && (m1.buffer ?? 0n) === (ms.buffer ?? 0n) && (m1.cumBadDebtPaid ?? 0n) === (ms.cumBadDebtPaid ?? 0n)
    && m1.insurance === ms.insurance && m1.insFronted === ms.insFronted && m1.activeLegs === ms.activeLegs && p1.capital === ps.capital && p1.totalLockedMm === ps.totalLockedMm
    && p1.totalMm === ps.totalMm && p1.totalIm === ps.totalIm && (l1?.posPnl ?? 0n) === leg.posPnl && !(l1 && l1.side !== SIDE.FLAT);
  ck.ok(ok, `${label} Op 13 on ${what} (${side} raw ${raw}): ${adlStr(adlSt(m0))} -> ${adlStr(adlSt(m1))} (side oi -${sim.oiClosed}), adl ${m1.adlLong}/${m1.adlShort}, active legs ${m0.activeLegs} -> ${m1.activeLegs}; ` +
    `settled ${sim.settle.loss > 0n ? `loss $${U(sim.settle.loss)}` : `gain $${U(sim.settle.gain)}`}${sim.settle.shortfall > 0n ? `, BAD DEBT $${U(sim.settle.shortfall)} (buffer paid $${U(sim.settle.bufferPaid ?? 0n)}, written off $${U(sim.settle.shortfall - (sim.settle.bufferPaid ?? 0n))})` : ""}${sim.settle.repaid > 0n ? `, repaid front $${U(sim.settle.repaid)}` : ""}, paid now $${U(sim.settle.realized)}, pending PnL $${U(l1?.posPnl ?? 0n)}; ` +
    `portfolio capital $${U(p0.capital)} -> $${U(p1.capital)}, locked $${U(p0.totalLockedMm)} -> $${U(p1.totalLockedMm)}; R_m $${U(m0.realizedPool)} -> $${U(m1.realizedPool)}, P+ $${U(m1.totalPosPnl)}, buffer $${U(m0.buffer ?? 0n)} -> $${U(m1.buffer ?? 0n)} — every number == the client's prediction`);
  await cons(label, mk);
  return { sig, sim, side, raw, paid: sim.settle.realized, pending: l1?.posPnl ?? 0n };
}
/** ResolveMarket by the stranger unless the market is RESOLVED already (payWinners resolves; the sections' own resolve
 *  steps come after it). Returns the signature of the resolve. */
async function resolveOnce(label: string, mkt: PublicKey): Promise<string> {
  if ((await market(mkt)).status === STATUS.RESOLVED) return smoke.signatures[label] ?? "";
  return sendStranger(label, [resolveMarket(P, { dex: DEX, market: mkt })]);
}
/** winners' pending PnL at 06b4f17: NOTHING is paid while the market is WINDDOWN (a RefreshLeg of the flat slot succeeds
 *  and pays 0; the owner-signed optFlag 1 is 103). The empty market is RESOLVED (permissionless; fixes resolvedNum /
 *  resolvedDen = min(R, P+) / P+ and zeroes insFronted), then ClaimResolved — permissionless, here by the stranger —
 *  pays floor(p * num / den) per portfolio; the LAST claim sweeps what is left of R_m (and an orphan buffer). */
async function payWinners(tag: string, mkt: PublicKey, rows: [string, PublicKey][], mk: Record<string, PublicKey>, dustMax = 0n) {
  const out: string[] = []; let okPay = true, tot = 0n;
  const m0 = await market(mkt), pend = (await Promise.all(rows.map(([, k]) => legPnl(k, mkt)))).reduce((a, b) => a + b, 0n);
  if (m0.status === STATUS.WINDDOWN) {
    const first = rows.find(([, k]) => k) as [string, PublicKey], e0 = await eqOf(first[1]);
    const rf = await simulate(conn, liqKey.publicKey, [refreshLeg(P, { dex: DEX, market: mkt, portfolio: first[1] })]);
    const fh = await simulate(conn, O, [new TxIx({ programId: P, keys: [DEX, mkt, first[1]].map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })).concat([{ pubkey: O, isSigner: true, isWritable: false }]), data: Buffer.from([IX.RefreshLeg, 1]) })]);
    const cl = await simulate(conn, liqKey.publicKey, [claimResolved(P, { dex: DEX, market: mkt, portfolio: first[1] })]);
    const rr = resolveRatio(await mktSt(mkt));
    await resolveOnce(`${tag}.resolve`, mkt);
    const mR = await market(mkt);
    ck.ok(fh.code === 103 && cl.code === 101 && (await eqOf(first[1])) === e0 && mR.status === STATUS.RESOLVED && mR.resolvedNum === rr.resolvedNum && mR.resolvedDen === rr.resolvedDen && mR.insFronted === 0n && mR.totalPosPnl === m0.totalPosPnl
      && ((m0.buffer ?? 0n) === 0n || !!m0.bufferAuth || m0.totalPosPnl === 0n || mR.buffer === m0.buffer),
      `${tag} in WINDDOWN, empty, P+ $${U(m0.totalPosPnl)} pending (R_m $${U(m0.realizedPool)}): RefreshLeg of ${first[0]}'s flat slot simulates ${rf.name} and pays nothing; RefreshLeg optFlag 1 (the removed owner-signed haircut) simulates ${fh.name}; ClaimResolved before the resolve simulates ${cl.name}. ` +
      `ResolveMarket by the stranger: RESOLVED at ${mR.resolvedNum} / ${mR.resolvedDen} (client: ${rr.resolvedNum} / ${rr.resolvedDen}), insFronted $${U(m0.insFronted)} -> $${U(mR.insFronted)} with P+ still $${U(mR.totalPosPnl)} (#24)${(m0.buffer ?? 0n) > 0n && !m0.bufferAuth && m0.totalPosPnl > 0n ? `; the orphan buffer $${U(mR.buffer ?? 0n)} waits for the last claim` : ""}`);
  }
  for (const [n, k] of rows) {
    const p = await legPnl(k, mkt); if (p === 0n) continue;
    const m = await market(mkt), want = m.resolvedDen === 0n ? 0n : (p * m.resolvedNum) / m.resolvedDen, e0 = await eqOf(k);
    await sendStranger(`${tag}.claim-${n}`, [claimResolved(P, { dex: DEX, market: mkt, portfolio: k })]);
    const got = (await eqOf(k)) - e0; okPay &&= got === want && (await legPnl(k, mkt)) === 0n; tot += got;
    out.push(`${n}: pending $${U(p)} -> paid $${U(got)} (predicted $${U(want)})`);
  }
  const m1 = await market(mkt);
  ck.ok(okPay && m1.totalPosPnl === 0n && m1.realizedPool === 0n && m0.realizedPool - tot <= BigInt(rows.length) + dustMax + (m0.realizedPool > m0.totalPosPnl ? m0.realizedPool - m0.totalPosPnl : 0n),
    `${tag} winners paid by permissionless ClaimResolved after the resolve: ${out.join("; ") || "nothing pending"}; total $${U(tot)} of $${U(pend)} pending; the last claim swept the rest of R_m (${m0.realizedPool - tot} atoms) — R_m ${m1.realizedPool}, P+ ${m1.totalPosPnl}`);
  await cons(`${tag} winners paid`, mk);
  return { total: tot, rows: out };
}

async function windDownRegression(c: WdCase) {
  say(`\n[10 ${c.tag}: ${c.what} — buffer $${U(WD_BUFFER)} (bufferAuth ${c.bufAuth}) covers the bankruptcy, the market stays ACTIVE with the 3:1 ADL; B1; stale-oracle wind-down by a stranger, emptied with single-leg Op 13]`);
  const d: any = ((smoke.wd ??= {})[c.tag] ??= {});
  const s2Key = namedKey("smoke-fcp-short");
  if (!d.market) { d.market = (await newMarket(c.tag, { ...OP_PARAMS, maxStaleness: WD_MAX_STALENESS, exitWindow: WD_EXIT_WINDOW, ...(c.bufAuth === "wallet" ? { bufferAuth: O } : {}) })).toBase58(); save(); }
  const M = new PublicKey(d.market);
  d.longs ??= [];
  for (let i = d.longs.length; i < c.longs.length; i++) { d.longs.push((await newPortfolio(`${c.tag}.long${i}`, funder, c.caps[i])).toBase58()); save(); }
  if (!d.s1) { d.s1 = (await newPortfolio(`${c.tag}.short1`, funder, 30_000_000n)).toBase58(); save(); }
  if (!d.s2) { d.s2 = (await newPortfolio(`${c.tag}.short2`, s2Key, 21_000_000n)).toBase58(); save(); }
  const LG = (d.longs as string[]).map((x) => new PublicKey(x)), S1 = new PublicKey(d.s1), S2 = new PublicKey(d.s2);
  const deposits = c.caps.reduce((a, b) => a + b, 0n) + 30_000_000n + 21_000_000n;
  const mk = { [c.tag]: M };
  const who = (side: "long" | "short", i: number): [string, PublicKey] => (side === "long" ? [`long${i}`, LG[i]] : ["short1", S1]);
  if (!d.opened) {
    await walk(M, 100_000_000n);
    // short1 takes 1.0, short2 takes 2.0, filled from the longs in order
    const want: [PublicKey, Keypair, bigint][] = [[S1, funder, 1_000_000n], [S2, s2Key, 2_000_000n]];
    let n = 0;
    for (let i = 0; i < LG.length; i++) {
      let left = c.longs[i];
      for (const w of want) { const q = left < w[2] ? left : w[2]; if (q === 0n) continue; await touch(M); await bilateral(`${c.tag}.open-${++n}`, M, [LG[i], funder], [w[0], w[1]], TRADE_MODE.OPEN, q); w[2] -= q; left -= q; }
    }
    const m = await market(M);
    ck.ok(m.oiLong === 3_000_000n && m.oiShort === 3_000_000n && m.rawBasisLong === 3_000_000n && m.adlLong === ADL_ONE, `${c.tag} opened: longs ${c.longs.join(" + ")} against short1 1,000,000 + short2 2,000,000 (${adlStr(adlSt(m))}), fees in the reward pot ${m.rewardAccrued} atoms`);
    // B1 baseline: a healthy market with a fresh oracle cannot be wound down
    const wd0 = await simulate(conn, liqKey.publicKey, [startWindDown(P, { market: M, caller: liqKey.publicKey })]);
    ck.ok(wd0.code === 105, `B1 baseline ${c.tag}: StartWindDown by a non-creator on the healthy market (fresh oracle) simulates ${wd0.name}`);
    d.opened = { windDownBefore: wd0.name }; save();
    await cons(`10 ${c.tag} opened`, mk);
  }
  if (!d.buffer) {
    // FCP: the donate-only buffer is funded by a key that did not create the market (op 24 is permissionless)
    const dep = c.bufAuth === "none" ? LP2 : LP1, tok = await lpToken(dep, WD_BUFFER);
    await touch(M);
    const sig = await send(`${c.tag}.deposit-buffer`, [depositBuffer(P, V, { market: M, depositor: dep.key.publicKey, sourceToken: tok, amount: WD_BUFFER })], dep.key === funder ? [] : [dep.key]);
    const m = await market(M);
    ck.ok(m.buffer === WD_BUFFER && (m.bufferAuth?.toBase58() ?? null) === (c.bufAuth === "wallet" ? O.toBase58() : null),
      `${c.tag} buffer: op 24 DepositBuffer $${U(WD_BUFFER)} by ${dep.key === funder ? "the creator" : `${dep.key.publicKey.toBase58().slice(0, 8)}… (not the creator, owner of nothing here)`} -> Market.buffer $${U(m.buffer ?? 0n)}; bufferAuth ${m.bufferAuth?.toBase58() ?? "zero (donate-only)"}`);
    d.buffer = { amount: WD_BUFFER.toString(), by: dep.key.publicKey.toBase58(), auth: c.bufAuth, sig }; save();
    await cons(`10 ${c.tag} buffer funded`, mk);
  }
  if (!d.haircut) {
    let ev: LegEval | null = null;
    for (let px = (await market(M)).markPrice; px < 125_000_000n; ) {
      ev = await predict(M, S2);
      if (!ev.refreshOk && ev.liq.settle.badDebt >= 500_000n) break;
      px += 1_000_000n; await walk(M, px);
    }
    await touch(M); ev = await predict(M, S2);
    const m0 = await market(M), t0 = await tokBal(fTok), sf = ev.liq.settle.shortfall;
    const sig = await send(`${c.tag}.liquidate-bankrupt-short2`, [liquidate(P, V, { market: M, portfolio: S2, liquidatorToken: fTok, mode: 0, reqQty: 0n })]);
    const m1 = await market(M), liqFee = (await tokBal(fTok)) - t0;
    ck.ok(sf > 0n && sf < WD_BUFFER && ev.liq.settle.bufferPaid === sf && ev.liq.settle.windDownTriggered === false && m1.status === STATUS.ACTIVE && m1.buffer === WD_BUFFER - sf && m1.cumBadDebtPaid === sf
      && m1.realizedPool - m0.realizedPool === ev.liq.settle.loss && m1.oiLong === 1_000_000n && m1.oiShort === 1_000_000n && m1.rawBasisLong === 3_000_000n && m1.rawBasisShort === 1_000_000n && m1.adlLong === ev.liq.adlLongAfter && m1.adlLong === 333_333_333n,
      `${c.tag} at $${U(m0.markPrice)}: short2 (2.0) bankrupt by $${U(sf)} -> Liquidate mode 0: the BUFFER pays the bad debt (buffer $${U(WD_BUFFER)} -> $${U(m1.buffer ?? 0n)}, cumBadDebtPaid $${U(m1.cumBadDebtPaid ?? 0n)}), the pot received the leg's WHOLE loss $${U(ev.liq.settle.loss)}; the market stays ${m1.statusName}; ` +
      `ADL as before: ${adlStr(adlSt(m1))}, adlLong ${m1.adlLong} (client predicted ${ev.liq.adlLongAfter}) — the regression pre-state (haircut ratio 3, not exact in the 1e9 index)`);
    d.haircut = { mark: m0.markPrice.toString(), shortfall: sf.toString(), bufferPaid: (ev.liq.settle.bufferPaid ?? 0n).toString(), bufferLeft: (m1.buffer ?? 0n).toString(), adlLong: m1.adlLong.toString(), liqFee: liqFee.toString(), sig }; save();
    await cons(`10 ${c.tag} haircut`, mk);
  }
  if (!d.windDown) {
    // B1: the market is LIVE after its bankruptcy (long(s) and short1 are solvent and open), the oracle is fresh
    await touch(M);
    const mB = await market(M);
    const sum = await sideSum(M, [...LG, S1, S2]);
    // on the ACTIVE market op 13 is still "dead leg only": every open leg here sits on a side with open interest
    const act: string[] = [];
    for (const [n, k] of [...LG.map((k, i) => [`long${i}`, k] as const), ["short1", S1] as const]) act.push(`${n} ${(await simulate(conn, liqKey.publicKey, [clearDeadLeg(P, { dex: DEX, market: M, portfolio: k })])).code}`);
    const b1 = await simulate(conn, liqKey.publicKey, [startWindDown(P, { market: M, caller: liqKey.publicKey })]), slotB1 = BigInt(await conn.getSlot("confirmed"));
    // d5d3ee7 blocked every open while deficitMode was latched (115); a603814 has no such state
    const openSim = await simulate(conn, O, (await withLegRefresh(conn, [trade(P, { dex: DEX, market: M, longPortfolio: LG[0], longOwner: O, shortPortfolio: S1, shortOwner: O, mode: TRADE_MODE.OPEN as any, qty: 100_000n })], { percolator: P })).instructions);
    ck.ok(b1.code === 105 && mB.status === STATUS.ACTIVE && slotB1 - mB.lastOracleSlot <= mB.maxStaleness,
      `B1 FIXED ${c.tag}: after ONE bankruptcy (bad debt $${U(BigInt(d.haircut.shortfall))}, paid by the buffer) StartWindDown by a non-creator with an oracle ${slotB1 - mB.lastOracleSlot} slots old (maxStaleness ${mB.maxStaleness}) simulates ${b1.name} — d5d3ee7: it succeeded. The market is ${mB.statusName} with ${mB.activeLegs} open legs; a new open (0.1 long0 / short1) simulates ${openSim.name} (d5d3ee7: 115 while the deficit was latched)`);
    await waitSlotPast(mB.lastOracleSlot + mB.maxStaleness, `${c.tag} operator oracle going stale (maxStaleness ${mB.maxStaleness})`);
    const sig = await sendStranger(`${c.tag}.start-wind-down-stale`, [startWindDown(P, { market: M, caller: liqKey.publicKey })]);
    const mW = await market(M), age = BigInt(await conn.getSlot("confirmed")) - mB.lastOracleSlot;   // 06b4f17 stamps no windDownSlot
    // 06b4f17: no exit window — op 13 works at once; the deleted op 15 123 (at any time)
    const slotIn = BigInt(await conn.getSlot("confirmed"));
    const in13 = await simulate(conn, liqKey.publicKey, [clearDeadLeg(P, { dex: DEX, market: M, portfolio: LG[0] })]);
    const op15 = await simulate(conn, liqKey.publicKey, [rawOp15(M, LG[0], S1)]);
    const upd = await simulate(conn, O, [updateOracle(P, { market: M, oracleAuth: O, price: mW.markPrice })]);
    const rf = await simulate(conn, O, [refreshLeg(P, { dex: DEX, market: M, portfolio: LG[0] })]);
    ck.ok(mW.status === STATUS.WINDDOWN && age > mW.maxStaleness && !liqKey.publicKey.equals(O) && !upd.ok && mW.buffer === mB.buffer,
      `${c.tag} wound down by a non-creator (${liqKey.publicKey.toBase58().slice(0, 8)}…) through the STALE-ORACLE path only (oracle ${age} slots old > maxStaleness ${mW.maxStaleness}): status WINDDOWN (windDownSlot / exitWindow read ${mW.windDownSlot} / ${mW.exitWindow}: not written at 06b4f17); the mark is frozen at $${U(mW.markPrice)} (UpdateOracle by the oracle authority simulates ${upd.name}); RefreshLeg simulates ${rf.name}; buffer $${U(mW.buffer ?? 0n)} untouched`);
    ck.ok(sum.ok && act.every((x) => x.endsWith(" 118")) && op15.code === 123 && in13.ok && slotIn > 0n,
      `${c.tag} probes: ${sum.line}; op 13 on the ACTIVE market (before the wind-down): ${act.join(", ")} (nonzeroOi: a leg on a side with open interest, the dust leg included, cannot be removed while ACTIVE); ` +
      `op 13 at slot ${slotIn}, right after StartWindDown: ${in13.name} (no exit window); op 15 ForceClosePair (raw bytes): ${op15.name}`);
    d.windDown = { sig, path: "stale oracle", oracleAgeSlots: age.toString(), b1StartWindDownFreshAfterBankruptcy: b1.name, openAfterBankruptcy: openSim.name, updateOracle: upd.name, signer: liqKey.publicKey.toBase58(), op13WhileActive: act, op13InExitWindow: in13.name, op15: op15.name, sideSum: sum.line }; save();
  }
  if (!d.emptied) {
    const mW = await market(M);
    await waitSlotPast(mW.windDownSlot + mW.exitWindow, `${c.tag} exit window`);
    const raws0 = await Promise.all(LG.map((k) => legRaw(k, M))), s0 = await legRaw(S1, M);
    if (c.order === "keeper") {
      // the production keeper with WINDDOWN_CLOSE=on: its plan (planWindDown: bankrupt, losers, winners) and its numbers are predicted here first
      const all: [string, PublicKey][] = [...LG.map((k, i) => [`long${i}`, k] as [string, PublicKey]), ["short1", S1]];
      const sm = await mktSt(M), sp = new Map<string, Awaited<ReturnType<typeof pflSt>>>();
      for (const [, k] of all) sp.set(k.toBase58(), await pflSt(k));
      const slot = BigInt(await conn.getSlot("confirmed")) + 1n;
      const plan = planWindDown(sm, [...sp.values()], slot);
      const nameOf = (key: string) => all.find(([, k]) => k.toBase58() === key)![0];
      const eq0 = new Map([...sp].map(([k, p]) => [k, p.capital + p.totalLockedMm]));
      for (const cl of plan.closes) { const p = sp.get(cl.portfolio)!; simWindDownCloseLeg(sm, p, p.legs.find((l) => l.index === cl.legIndex)!, slot); }
      const rc = simResolveAndClaim(sm, [...sp.values()]);   // 06b4f17: resolve, then ClaimResolved per winner
      const want = new Map([...sp].map(([k, p]) => [k, p.capital + p.totalLockedMm]));
      say(`    client plan for the keeper: ${plan.detail}; order ${plan.closes.map((x) => `${nameOf(x.portfolio)} (PnL ${x.pnl < 0n ? "-" : ""}$${U(x.pnl < 0n ? -x.pnl : x.pnl)})`).join(" -> ")}; predicted equity ${all.map(([n, k]) => `${n} $${U(eq0.get(k.toBase58())!)} -> $${U(want.get(k.toBase58())!)}`).join(", ")}`);
      const kp = keeperOnce({ [c.tag]: M }, "3d-liquidator-keeper-winddown.txt", { WINDDOWN_CLOSE: "on" });
      await sleep(2500);
      const mE = await market(M);
      const nClose = (kp.log.match(/ WIND-DOWN CLOSE /g) ?? []).length, nReal = (kp.log.match(/ WIND-DOWN CLAIM /g) ?? []).length, nRes = (kp.log.match(/ WIND-DOWN RESOLVE /g) ?? []).length;
      let okEq = true; const rows: string[] = [];
      for (const [n, k] of all) { const e = await eqOf(k); okEq &&= e === want.get(k.toBase58()); rows.push(`${n} $${U(eq0.get(k.toBase58())!)} -> $${U(e)}`); }
      ck.ok(kp.status === 0 && plan.phase === "close" && plan.sideSumOk && nClose === plan.closes.length && nClose === Number(mW.activeLegs) && nReal === LG.length && nRes === 1 && mE.status === STATUS.RESOLVED && okEq
        && mE.oiLong === 0n && mE.oiShort === 0n && mE.rawBasisLong === 0n && mE.rawBasisShort === 0n && mE.activeLegs === 0n && mE.totalPosPnl === 0n,
        `${c.tag} emptied, paid and RESOLVED by the production keeper in one tick (exit ${kp.status}): ${nClose} Op 13 closes (== the ${mW.activeLegs} open legs, order ${plan.closes.map((x) => nameOf(x.portfolio)).join(" -> ")}), ${nRes} ResolveMarket (predicted ratio ${rc.resolvedNum} / ${rc.resolvedDen}), ${nReal} ClaimResolved; ` +
        `equity ${rows.join(", ")} == predicted; ${adlStr(adlSt(mE))}, R_m ${mE.realizedPool} atoms, P+ ${mE.totalPosPnl}`);
      const paid = all.filter(([n]) => n.startsWith("long")).map(([n, k]) => `${n}: paid $${U(want.get(k.toBase58())! - eq0.get(k.toBase58())!)}`);
      d.emptied = { by: "keeper", steps: plan.closes.map((x) => `ClearDeadLeg(${nameOf(x.portfolio)})`), sigs: [...kp.log.matchAll(/ WIND-DOWN (?:CLOSE|CLAIM|RESOLVE)[^\n]*?([1-9A-HJ-NP-Za-km-z]{86,88})\s*$/gm)].map((x) => x[1]) };
      d.paid = { total: all.filter(([n]) => n.startsWith("long")).reduce((a, [, k]) => a + want.get(k.toBase58())! - eq0.get(k.toBase58())!, 0n).toString(), rows: paid };
      d.resolved = { sig: /WIND-DOWN RESOLVE[^\n]*?([1-9A-HJ-NP-Za-km-z]{86,88})\s*$/m.exec(kp.log)?.[1] ?? null, by: "keeper" }; save();
      await cons(`10 ${c.tag} keeper wind-down`, mk);
    } else {
      // resumable: a leg an earlier pass already closed (its transaction landed before that pass died) is not in the order
      const order = c.order.filter(([sd, i]) => (sd === "long" ? raws0[i] : s0) > 0n);
      const plan0 = windDownPlanV2(adlSt(mW), raws0, [s0], order);
      say(`    client plan (single-leg kernel), order ${order.map(([sd, i]) => who(sd, i)[0]).join(" -> ")}${order.length < c.order.length ? ` (resumed: ${c.order.length - order.length} leg(s) were closed by an earlier pass)` : ""}: ${plan0.steps.map((s) => `Op13(${who(s.side, s.leg)[0]} raw ${s.raw}) closes oi ${s.oiClosed}`).join(" -> ")} -> ${plan0.done ? "EMPTY" : "NOT EMPTY"}`);
      const done: string[] = [], sigs: string[] = []; let oneSided = "";
      for (let n = 0; n < order.length; n++) {
        const [nm, k] = who(order[n][0], order[n][1]);
        const r = await windDownClose(`${c.tag}.wd-${n + 1}-op13-${nm}`, `${c.tag}.${nm}`, M, k, mk);
        if (!r) break;
        ck.ok(r.side === plan0.steps[n].side && r.raw === plan0.steps[n].raw && r.sim.oiClosed === plan0.steps[n].oiClosed, `${c.tag} step ${n + 1} == the plan's step (${nm}, raw ${r.raw}, oi closed ${r.sim.oiClosed})`);
        done.push(`ClearDeadLeg(${nm})`); sigs.push(r.sig);
        const m = await market(M);
        if (m.oiLong !== m.oiShort && n + 1 < order.length) {
          // one-sided state: the legs still open keep working (RefreshLeg), ResolveMarket is not possible yet
          const [nn, nk] = who(order[n + 1][0], order[n + 1][1]);
          const rf = await simulate(conn, liqKey.publicKey, [refreshLeg(P, { dex: DEX, market: M, portfolio: nk })]), rs = await simulate(conn, liqKey.publicKey, [resolveMarket(P, { dex: DEX, market: M })]);
          ck.ok(rf.ok && rs.code === 118, `${c.tag} one-sided state ${adlStr(adlSt(m))}: RefreshLeg on the still-open ${nn} simulates ${rf.name}, ResolveMarket simulates ${rs.name}`);
          oneSided = adlStr(adlSt(m));
        }
      }
      const mE = await market(M);
      ck.ok(mE.oiLong === 0n && mE.oiShort === 0n && mE.rawBasisLong === 0n && mE.rawBasisShort === 0n && mE.activeLegs === 0n && plan0.done && done.length === plan0.steps.length && BigInt(done.length) === mW.activeLegs,
        `${c.tag}: the wind-down is EMPTY after ${done.length} single-leg Op 13 instruction(s) [${done.join(", ")}] == the ${mW.activeLegs} open legs; ${adlStr(adlSt(mE))}, active legs ${mE.activeLegs}, R_m $${U(mE.realizedPool)}, P+ $${U(mE.totalPosPnl)}`);
      d.emptied = { by: "stranger", steps: done, sigs, oneSided }; save();
    }
  }
  if (!d.paid) {
    const r = await payWinners(c.tag, M, LG.map((k, i) => [`long${i}`, k] as [string, PublicKey]), mk);
    d.paid = { total: r.total.toString(), rows: r.rows }; save();
  }
  if (!d.resolved) {
    const sig = await resolveOnce(`${c.tag}.resolve`, M);
    const m3 = await market(M);
    ck.ok(m3.status === STATUS.RESOLVED, `${c.tag} RESOLVED by the stranger (resolved ${m3.resolvedNum}/${m3.resolvedDen}, R_m ${m3.realizedPool}, P+ ${m3.totalPosPnl}, reward pot ${m3.rewardAccrued} atoms)`);
    for (const [n, k] of [...LG.map((k, i) => [`${c.tag}.long${i}`, k] as const), [`${c.tag}.short1`, S1] as const, [`${c.tag}.short2`, S2] as const]) {
      const ix = claimResolved(P, { dex: DEX, market: M, portfolio: k });
      if ((await legPnl(k, M)) > 0n && (await simulate(conn, liqKey.publicKey, [ix])).ok) { const e0 = await eqOf(k); await sendStranger(`${n}.claim-resolved`, [ix]); say(`    ${n}: ClaimResolved paid $${U((await eqOf(k)) - e0)}`); }
    }
    d.resolved = { sig, by: "stranger" }; save();
    await cons(`10 ${c.tag} resolved`, mk);
  }
  if (!d.bufferOut) {
    // what the bankruptcy left in the buffer: swept to the reward pot at resolve (no bufferAuth) or withdrawn by bufferAuth
    const m = await market(M), left = WD_BUFFER - BigInt(d.haircut.shortfall), paidTot = BigInt(d.paid.total);
    const gainTot = 3_000_000n * (BigInt(d.haircut.mark) - 100_000_000n) / 1_000_000n;
    ck.ok(paidTot + 3n >= gainTot && paidTot <= gainTot, `${c.tag}: the winners were paid $${U(paidTot)} of their $${U(gainTot)} gain (3.0 x $${U(BigInt(d.haircut.mark) - 100_000_000n)}) — IN FULL: the buffer paid the bankrupt short's $${U(BigInt(d.haircut.shortfall))} (d5d3ee7, no buffer: $31.96 of $33.00)`);
    const depR = await simulate(conn, O, [depositBuffer(P, V, { market: M, depositor: O, sourceToken: fTok, amount: 1n })]);
    if (c.bufAuth === "none") {
      const w = await simulate(conn, O, [withdrawBuffer(P, V, { market: M, bufferAuth: O, destToken: fTok, amount: 1n })]);
      ck.ok(m.status === STATUS.RESOLVED && m.buffer === 0n && w.code === 102 && depR.code === 101 && m.rewardAccrued >= left,
        `${c.tag} leftover buffer $${U(left)} (no bufferAuth): the last ClaimResolved swept it into the market's reward pot (rewardAccrued ${m.rewardAccrued} atoms = trade fees + $${U(left)}; Market.buffer ${m.buffer}); op 25 by the creator simulates ${w.name}; op 24 on the RESOLVED market simulates ${depR.name}`);
      d.bufferOut = { left: left.toString(), sweptToRewardPot: left.toString(), withdrawn: "0" }; save();
    } else {
      const stranger = await simulate(conn, liqKey.publicKey, [withdrawBuffer(P, V, { market: M, bufferAuth: liqKey.publicKey, destToken: fTok, amount: 1n })]);
      const over = await simulate(conn, O, [withdrawBuffer(P, V, { market: M, bufferAuth: O, destToken: fTok, amount: left + 1n })]);
      const t0 = await tokBal(fTok);
      const sig = await send(`${c.tag}.withdraw-buffer`, [withdrawBuffer(P, V, { market: M, bufferAuth: O, destToken: fTok, amount: left })]);
      const m2 = await market(M), got = (await tokBal(fTok)) - t0;
      ck.ok(m.status === STATUS.RESOLVED && m.buffer === left && stranger.code === 102 && over.code === 108 && depR.code === 101 && got === left && m2.buffer === 0n,
        `${c.tag} leftover buffer $${U(left)} (bufferAuth = the creator) stayed in Market.buffer through ResolveMarket: op 25 by a stranger simulates ${stranger.name}, $${U(left + 1n)} simulates ${over.name}, op 24 on the RESOLVED market simulates ${depR.name}; bufferAuth withdrew $${U(got)}`);
      d.bufferOut = { left: left.toString(), sweptToRewardPot: "0", withdrawn: got.toString(), sig }; save();
    }
    await cons(`10 ${c.tag} buffer out`, mk);
  }
  if (!d.withdrawn) {
    // ALL funds out: every portfolio withdraws its whole capital
    let out = 0n; const rows: string[] = [];
    for (const [n, k, owner] of [...LG.map((k, i) => [`long${i}`, k, funder] as const), ["short1", S1, funder] as const, ["short2", S2, s2Key] as const]) {
      const p = await pfl(k);
      ck.ok(!p.legs.some((l) => l.side !== SIDE.FLAT || l.posPnl > 0n) && p.totalLockedMm === 0n, `${c.tag}.${n}: no leg, no pending PnL, no locked margin; capital $${U(p.capital)}`);
      if (p.capital > 0n) await send(`${c.tag}.${n}.withdraw-all`, [withdrawCollateral(P, V, { portfolio: k, owner: owner.publicKey, destToken: fTok, amount: p.capital })], owner === funder ? [] : [owner]);
      out += p.capital; rows.push(`${n} $${U(p.capital)}`);
    }
    const m = await market(M), liqFee = BigInt(d.haircut.liqFee), bufOut = BigInt(d.bufferOut.withdrawn), sf = BigInt(d.haircut.shortfall);
    ck.ok(m.status === STATUS.RESOLVED && deposits + WD_BUFFER - out - bufOut === m.rewardAccrued + m.realizedPool + m.insurance + liqFee + (m.buffer ?? 0n) && m.totalPosPnl === 0n && m.insFronted === 0n && m.realizedPool + m.insurance <= 10n,
      `${c.tag} ALL FUNDS WITHDRAWN: traders in $${U(deposits)}, out $${U(out)} [${rows.join(", ")}] — $${U(out > deposits ? out - deposits : 0n)} MORE than they put in: the buffer's $${U(sf)} bad-debt payment minus the trade fees; buffer in $${U(WD_BUFFER)}, back to its authority $${U(bufOut)}; ` +
      `everything in - everything out == reward pot ${m.rewardAccrued} atoms (recipient: the creator) + liquidation fee ${liqFee} + dust ${m.realizedPool + m.insurance}; nothing is locked in the market`);
    d.withdrawn = { deposits: deposits.toString(), out: out.toString(), rewardPot: m.rewardAccrued.toString(), dust: (m.realizedPool + m.insurance).toString() }; save();
    await cons(`10 ${c.tag} all withdrawn`, mk);
  }
}

// ============================================================================ 11 CROSS portfolio in a STALE-ORACLE wind-down: who is paid in what order
/** Markets XW (its oracle is left to go stale -> permissionless StartWindDown, deficitMode 0) and XL (stays live).
 *    W1, W2  long 0.5 XW each (winners)        LA  short 0.5 XW (solvent loser)
 *    X       short 0.5 XW + long 0.5 XL in ONE portfolio, capital $10.50 — BANKRUPT on XW at the frozen mark, never
 *            liquidated (Liquidate needs an ACTIVE market with a fresh oracle)        CPL  short 0.5 XL
 *  The stranger closes the legs in the order that favours W1: LA (the pot fills), W1 (paid 1:1 at once — no deficit is
 *  latched yet), X (free capital + the XW leg's locked margin, the rest written off, deficitMode latches; the XL leg's
 *  locked margin is NOT touched), W2 (takes the whole bad debt). The same pre-state closed in the keeper's order
 *  (bankrupt first) would have shared the bad debt pro rata — computed by the client for comparison. */
async function crossWindDown() {
  say("\n[11 CROSS portfolio in a stale-oracle WIND-DOWN (XW) with a live sibling market (XL): single-leg closes, payout order, the per-leg firewall]");
  const d: any = (smoke.xw ??= {});
  const xKey = namedKey("smoke-xw");
  if (!d.XW) { d.XW = (await newMarket("XW", { ...OP_PARAMS, maxStaleness: 120n, exitWindow: WD_EXIT_WINDOW })).toBase58(); save(); }
  if (!d.XL) { d.XL = (await newMarket("XL", { ...OP_PARAMS, maxStaleness: 9000n })).toBase58(); save(); }
  const XW = new PublicKey(d.XW), XL = new PublicKey(d.XL), mk = { XW, XL };
  const CAPS: Record<string, bigint> = { W1: 20_000_000n, W2: 20_000_000n, LA: 30_000_000n, X: 10_500_000n, CPL: 20_000_000n };
  d.pfls ??= {};
  for (const n of Object.keys(CAPS)) if (!d.pfls[n]) { d.pfls[n] = (await newPortfolio(`XW.${n}`, n === "X" ? xKey : funder, CAPS[n])).toBase58(); save(); }
  const K = Object.fromEntries(Object.entries(d.pfls as Record<string, string>).map(([n, k]) => [n, new PublicKey(k)])) as Record<string, PublicKey>;
  const ownerOf = (n: string) => (n === "X" ? xKey : funder);
  const Q = 500_000n;
  if (!d.opened) {
    await walk(XW, 100_000_000n); await walk(XL, 100_000_000n);
    await touch(XW); await bilateral("XW.open-W1-LA", XW, [K.W1, funder], [K.LA, funder], TRADE_MODE.OPEN, Q);
    await touch(XW); await bilateral("XW.open-W2-X", XW, [K.W2, funder], [K.X, xKey], TRADE_MODE.OPEN, Q);
    await touch(XL); await touch(XW); await bilateral("XL.open-X-CPL", XL, [K.X, xKey], [K.CPL, funder], TRADE_MODE.OPEN, Q);
    const x = await pfl(K.X), mw = await market(XW);
    ck.ok(x.legs.filter((l) => l.side !== SIDE.FLAT).length === 2 && mw.oiLong === 2n * Q && mw.oiShort === 2n * Q,
      `opened at $100: XW longs W1 0.5 + W2 0.5 against shorts LA 0.5 + X 0.5; XL: X long 0.5 against CPL. X is ONE portfolio with two legs: capital $${U(x.capital)} free + $${U(x.totalLockedMm)} locked (totalMm $${U(x.totalMm)}, totalIm $${U(x.totalIm)})`);
    d.opened = true; save();
    await cons("11 opened", mk);
  }
  if (!d.windDown) {
    // XW up until X's XW leg is bankrupt (its loss exceeds X's free capital + that leg's locked margin); nobody liquidates
    let ev = await predict(XW, K.X);
    for (let px = (await market(XW)).markPrice; px < 125_000_000n && !(ev.liq.settle.badDebt >= 900_000n); ) { px += 1_000_000n; await walk(XW, px); ev = await predict(XW, K.X); }
    await touch(XL);
    const m0 = await market(XW);
    const early = await simulate(conn, liqKey.publicKey, [startWindDown(P, { market: XW, caller: liqKey.publicKey })]);
    ck.ok(ev.liq.settle.badDebt > 0n && !ev.refreshOk && (m0.buffer ?? 0n) === 0n && early.code === 105,
      `XW at $${U(m0.markPrice)}: X's short leg has an unsettled loss of $${U(-ev.pnl)}, more than X can pay from its free capital and that leg's margin: bad debt $${U(ev.liq.settle.badDebt)} (RefreshLeg would revert). Nobody liquidates it. No buffer, oracle fresh: StartWindDown by a stranger simulates ${early.name}`);
    await waitSlotPast(m0.lastOracleSlot + m0.maxStaleness, `XW operator oracle going stale (maxStaleness ${m0.maxStaleness})`, [XL]);
    const sum = await sideSum(XW, Object.values(K));
    const sig = await sendStranger("XW.start-wind-down-stale", [startWindDown(P, { market: XW, caller: liqKey.publicKey })]);
    const mW = await market(XW), slotIn = BigInt(await conn.getSlot("confirmed"));
    const liq = await simulate(conn, O, [liquidate(P, V, { market: XW, portfolio: K.X, liquidatorToken: fTok, mode: 0, reqQty: 0n })]);
    const in13 = await simulate(conn, liqKey.publicKey, [clearDeadLeg(P, { dex: DEX, market: XW, portfolio: K.X })]);
    const op15 = await simulate(conn, liqKey.publicKey, [rawOp15(XW, K.W1, K.LA)]);
    ck.ok(mW.status === STATUS.WINDDOWN && slotIn - m0.lastOracleSlot > m0.maxStaleness && sum.ok && liq.code === 101 && op15.code === 123 && in13.ok,
      `XW wound down by a stranger through the STALE-ORACLE path (oracle ${slotIn - m0.lastOracleSlot} slots old > ${m0.maxStaleness}); mark frozen at $${U(mW.markPrice)}; ${sum.line}; ` +
      `Liquidate on X's bankrupt leg now simulates ${liq.name} — only op 13 can close it; op 13 right after StartWindDown: ${in13.name} (no exit window); op 15: ${op15.name}`);
    d.windDown = { sig, mark: mW.markPrice.toString(), badDebt: ev.liq.settle.badDebt.toString(), liquidate: liq.name, op13InExitWindow: in13.name, op15: op15.name }; save();
  }
  if (!d.closed) {
    const mW = await market(XW);
    await waitSlotPast(mW.windDownSlot + mW.exitWindow, "XW exit window", [XL]);
    // the two orders, simulated on the same pre-state: (a) the one sent below, (b) the keeper's (planWindDown: bankrupt first)
    const names = ["LA", "W1", "X", "W2"], slot = BigInt(await conn.getSlot("confirmed")) + 1n;
    const base = await mktSt(XW), bp = new Map<string, Awaited<ReturnType<typeof pflSt>>>();
    for (const n of names) bp.set(n, await pflSt(K[n]));
    const runOrder = (order: string[]) => {
      const m = cloneMkt(base), ps = new Map([...bp].map(([n, p]) => [n, clonePfl(p)]));
      for (const n of order) { const p = ps.get(n)!; simWindDownCloseLeg(m, p, p.legs.find((l) => l.market === XW.toBase58() && l.side !== SIDE.FLAT)!, slot); }
      simResolveAndClaim(m, [...ps.values()]);   // 06b4f17: every pending gain is paid at ONE ratio after the resolve
      return Object.fromEntries(names.map((n) => [n, ps.get(n)!.capital + ps.get(n)!.totalLockedMm - (bp.get(n)!.capital + bp.get(n)!.totalLockedMm)])) as Record<string, bigint>;
    };
    const kOrder = planWindDown(base, [...bp.values()], slot).closes.map((c) => names.find((n) => K[n].toBase58() === c.portfolio)!);
    const adv = runOrder(names), fair = runOrder(kOrder);
    const sg = (x: bigint) => `${x < 0n ? "-" : "+"}$${U(x < 0n ? -x : x)}`;
    say(`    predicted equity change, order ${names.join(" -> ")} (sent below): ${names.map((n) => `${n} ${sg(adv[n])}`).join(", ")}`);
    say(`    predicted equity change, keeper order ${kOrder.join(" -> ")} (bankrupt first):   ${names.map((n) => `${n} ${sg(fair[n])}`).join(", ")}`);
    const xl0 = (await pfl(K.X)).legs.find((l) => l.market.equals(XL))!, mxl0 = await market(XL);
    const res: Record<string, Awaited<ReturnType<typeof windDownClose>>> = {};
    for (let i = 0; i < names.length; i++) res[names[i]] = await windDownClose(`XW.wd-${i + 1}-op13-${names[i]}`, `XW.${names[i]}`, XW, K[names[i]], mk);
    const mC = await market(XW), x1 = await pfl(K.X), xl1 = x1.legs.find((l) => l.market.equals(XL))!, mxl1 = await market(XL);
    ck.ok(!!res.W1 && res.W1.paid === 0n && res.W1.pending === res.W1.sim.settle.gain && res.W1.pending > 0n && !!res.X && res.X.sim.settle.shortfall > 0n && res.X.sim.settle.bufferPaid === 0n && !!res.W2 && res.W2.paid === 0n && res.W2.pending === res.W2.sim.settle.gain,
      `PO, the d5d3ee7 order again (solvent loser, W1, bankrupt X, W2): W1's close paid NOTHING at once (d5d3ee7: its whole $${U(res.W1?.sim.settle.gain ?? 0n)}) — in a wind-down every winner waits until the market is flat: W1 pending $${U(res.W1?.pending ?? 0n)}, W2 pending $${U(res.W2?.pending ?? 0n)}; X's close wrote off $${U(res.X?.sim.settle.shortfall ?? 0n)} (no buffer); R_m $${U(mC.realizedPool)} for P+ $${U(mC.totalPosPnl)}`);
    ck.ok(xl1.side === xl0.side && xl1.rawBasis === xl0.rawBasis && xl1.lockedMm === xl0.lockedMm && xl1.entryK === xl0.entryK && xl1.lastRefreshSlot === xl0.lastRefreshSlot && x1.capital === 0n && x1.totalLockedMm === xl0.lockedMm
      && mxl1.oiLong === mxl0.oiLong && mxl1.rawBasisLong === mxl0.rawBasisLong && mxl1.realizedPool === mxl0.realizedPool && mxl1.status === STATUS.ACTIVE,
      `per-leg firewall: the stranger's Op 13 on X's XW leg took X's free capital to $${U(x1.capital)} and that leg's locked margin, and left X's XL leg exactly as it was (long ${xl1.rawBasis}, locked $${U(xl1.lockedMm)}, not refreshed); the XL market is untouched (oi ${mxl1.oiLong}/${mxl1.oiShort}, ${mxl1.statusName})`);
    const pay = await payWinners("XW", XW, [["W2", K.W2], ["W1", K.W1]], mk);
    let okAdv = true; const got: string[] = [];
    for (const n of names) { const p = await pfl(K[n]), e = p.capital + p.totalLockedMm - (bp.get(n)!.capital + bp.get(n)!.totalLockedMm); okAdv &&= e === adv[n]; got.push(`${n} ${sg(e)}`); }
    const absd = (a: bigint, b: bigint) => (a > b ? a - b : b - a);
    ck.ok(okAdv && absd(adv.W1, adv.W2) <= 1n && absd(fair.W1, fair.W2) <= 1n && absd(adv.W1, fair.W1) <= 1n && absd(adv.W2, fair.W2) <= 1n && adv.W1 < (res.W2?.sim.settle.gain ?? 0n),
      `PO FIXED inside a wind-down: actual ${got.join(", ")} == predicted. W1 and W2 each got ${((Number(adv.W2) / Number(res.W2?.sim.settle.gain || 1n)) * 100).toFixed(1)}% of their $${U(res.W2?.sim.settle.gain ?? 0n)} gain — the bad debt is shared pro rata although the closes were sent in the order that gave W1 100% and W2 88% at d5d3ee7; ` +
      `the bankrupt-first order (client simulation on the same pre-state) pays W1 ${sg(fair.W1)} and W2 ${sg(fair.W2)}: the order no longer matters`);
    // X afterwards: its XL leg is alive, nothing can be withdrawn
    await touch(XL);
    const lim = await predictMaxWithdraw(K.X);
    const wx = await simulate(conn, O, [...(await withLegRefresh(conn, [withdrawCollateral(P, V, { portfolio: K.X, owner: xKey.publicKey, destToken: fTok, amount: 1n })], { percolator: P })).instructions]);
    ck.ok(lim.max === 0n && !wx.ok, `X after the close: capital $${U(lim.capital)}, equity $${U(lim.total)} vs totalIm $${U(lim.totalIm)} (its XL leg): withdraw limit $${U(lim.max)}; WithdrawCollateral of 1 atom simulates ${wx.name}`);
    d.closed = { order: names, keeperOrder: kOrder, actual: Object.fromEntries(names.map((n) => [n, adv[n].toString()])), keeperOrderWouldPay: Object.fromEntries(names.map((n) => [n, fair[n].toString()])),
      writtenOff: (res.X?.sim.settle.shortfall ?? 0n).toString(), w2Paid: pay.total.toString(), sigs: names.map((n) => res[n]?.sig) }; save();
  }
  if (!d.resolved) {
    const sig = await resolveOnce("XW.resolve", XW);
    const m3 = await market(XW);
    ck.ok(m3.status === STATUS.RESOLVED && m3.totalPosPnl === 0n, `XW RESOLVED by the stranger (R_m ${m3.realizedPool}, P+ ${m3.totalPosPnl}, reward pot ${m3.rewardAccrued} atoms)`);
    d.resolved = { sig }; save();
    await cons("11 XW resolved", mk);
  }
  if (!d.withdrawn) {
    // X's live XL leg is closed by its owner (a $1 deposit pays the closing fee), then everything is withdrawn
    let extra = 0n;
    if ((await legRaw(K.X, XL)) > 0n) {
      extra = 1_000_000n;
      await send("XW.X.deposit-for-the-close", [depositCollateral(P, V, { portfolio: K.X, depositor: O, sourceToken: fTok, amount: extra })]);
      await touch(XL); await bilateral("XL.close-X-CPL", XL, [K.X, xKey], [K.CPL, funder], TRADE_MODE.CLOSE, await legRaw(K.X, XL));
    }
    d.extra = (BigInt(d.extra ?? "0") + extra).toString(); save();
    for (const n of Object.keys(CAPS)) { const ixs = await realizeFlatLegs(conn, K[n], { percolator: P }); if (ixs.length) await send(`XW.${n}.realize`, ixs); }
    let out = 0n; const rows: string[] = [];
    for (const n of Object.keys(CAPS)) {
      const p = await pfl(K[n]);
      ck.ok(!p.legs.some((l) => l.side !== SIDE.FLAT || l.posPnl > 0n) && p.totalLockedMm === 0n, `XW.${n}: no leg, no pending PnL, no locked margin; capital $${U(p.capital)}`);
      if (p.capital > 0n) await send(`XW.${n}.withdraw-all`, [withdrawCollateral(P, V, { portfolio: K[n], owner: ownerOf(n).publicKey, destToken: fTok, amount: p.capital })], n === "X" ? [xKey] : []);
      out += p.capital; rows.push(`${n} $${U(p.capital)}`);
    }
    const mw = await market(XW), ml = await market(XL), dep = Object.values(CAPS).reduce((a, b) => a + b, 0n) + BigInt(d.extra);
    ck.ok(dep - out === mw.rewardAccrued + ml.rewardAccrued + mw.realizedPool + ml.realizedPool && mw.realizedPool + ml.realizedPool <= 10n && mw.insurance === 0n && ml.oiLong === 0n,
      `XW / XL ALL FUNDS WITHDRAWN: in $${U(dep)}, out $${U(out)} [${rows.join(", ")}]; the difference $${U(dep - out)} == trade fees in the two reward pots (${mw.rewardAccrued} + ${ml.rewardAccrued} atoms) + dust ${mw.realizedPool + ml.realizedPool}; the written-off bad debt was shared by W1 and W2, nothing is locked`);
    d.withdrawn = { deposits: dep.toString(), out: out.toString() }; save();
    await cons("11 all withdrawn", mk);
  }
}

// ============================================================================ 11b PO twins: the same bankrupt pre-state, other orders / a buffer
/** XW's XW-side pre-state without the cross leg (X's capital is chosen so that it is bankrupt by the SAME $1.02 at the
 *  same mark): W1, W2 long 0.5; LA short 0.5 (solvent); X short 0.5, bankrupt at the frozen mark and never liquidated.
 *  The oracle goes stale, a stranger winds the market down and closes the four legs in `order`.
 *    XV  no buffer, bankrupt leg FIRST (the keeper's order)       -> must pay what XW paid in the adversarial order
 *    XQ  no buffer, but LA and W1 are refreshed by a stranger while the market is still ACTIVE (before the wind-down)
 *    XU  buffer $2.00 > the bad debt, adversarial order            -> nobody takes a loss */
type PoCase = { tag: string; what: string; buffer: bigint; order: string[]; preRefresh?: string[] };
const PO_CASES: PoCase[] = [
  { tag: "XV", what: "no buffer, closes sent BANKRUPT LEG FIRST (X, W2, W1, LA)", buffer: 0n, order: ["X", "W2", "W1", "LA"] },
  { tag: "XQ", what: "no buffer; BEFORE the wind-down a stranger refreshes LA and W1 on the ACTIVE market", buffer: 0n, order: ["LA", "W1", "X", "W2"], preRefresh: ["LA", "W1"] },
  { tag: "XU", what: "buffer $2.00 > the bad debt; adversarial order (LA, W1, X, W2)", buffer: 2_000_000n, order: ["LA", "W1", "X", "W2"] },
];
const sgn = (x: bigint) => `${x < 0n ? "-" : "+"}$${U(x < 0n ? -x : x)}`;
async function payoutTwin(c: PoCase) {
  say(`\n[11b ${c.tag}: PO twin of XW — ${c.what}]`);
  const d: any = ((smoke.po ??= {})[c.tag] ??= {});
  const xKey = namedKey("smoke-xw");
  if (!d.market) { d.market = (await newMarket(c.tag, { ...OP_PARAMS, maxStaleness: 120n, bufferAuth: O })).toBase58(); save(); }
  const M = new PublicKey(d.market), mk = { [c.tag]: M };
  const CAPS: Record<string, bigint> = { W1: 20_000_000n, W2: 20_000_000n, LA: 30_000_000n, X: 7_490_000n }, names = Object.keys(CAPS);
  d.pfls ??= {};
  for (const n of names) if (!d.pfls[n]) { d.pfls[n] = (await newPortfolio(`${c.tag}.${n}`, n === "X" ? xKey : funder, CAPS[n])).toBase58(); save(); }
  const K = Object.fromEntries(Object.entries(d.pfls as Record<string, string>).map(([n, k]) => [n, new PublicKey(k)])) as Record<string, PublicKey>;
  const Q = 500_000n;
  if (!d.opened) {
    await walk(M, 100_000_000n);
    await touch(M); await bilateral(`${c.tag}.open-W1-LA`, M, [K.W1, funder], [K.LA, funder], TRADE_MODE.OPEN, Q);
    await touch(M); await bilateral(`${c.tag}.open-W2-X`, M, [K.W2, funder], [K.X, xKey], TRADE_MODE.OPEN, Q);
    if (c.buffer > 0n) await send(`${c.tag}.deposit-buffer`, [depositBuffer(P, V, { market: M, depositor: O, sourceToken: fTok, amount: c.buffer })]);
    d.opened = true; save();
    await cons(`11b ${c.tag} opened`, mk);
  }
  if (!d.windDown) {
    let ev = await predict(M, K.X);
    for (let px = (await market(M)).markPrice; px < 125_000_000n && !(ev.liq.settle.badDebt >= 900_000n); ) { px += 1_000_000n; await walk(M, px); ev = await predict(M, K.X); }
    const m0 = await market(M);
    d.eq0 ??= Object.fromEntries(await Promise.all(names.map(async (n) => [n, (await eqOf(K[n])).toString()]))); save();
    ck.ok(ev.liq.settle.badDebt > 0n && !ev.refreshOk && (m0.buffer ?? 0n) === c.buffer, `${c.tag} at $${U(m0.markPrice)}: X's short is bankrupt by $${U(ev.liq.settle.badDebt)} and nobody liquidates it; buffer $${U(m0.buffer ?? 0n)}`);
    if (c.preRefresh && !d.pre) {
      // RefreshLeg is permissionless and needs no fresh oracle: on the ACTIVE market a winner is paid 1:1 from what the settled losers paid in
      const pre: Record<string, string> = {};
      for (const n of c.preRefresh) { const e0 = await eqOf(K[n]); await sendStranger(`${c.tag}.pre-refresh-${n}`, [refreshLeg(P, { dex: DEX, market: M, portfolio: K[n] })]); pre[n] = ((await eqOf(K[n])) - e0).toString(); }
      const m = await market(M);
      ck.ok(m.status === STATUS.ACTIVE && BigInt(pre.W1) === -BigInt(pre.LA) && BigInt(pre.W1) > 0n && m.realizedPool === 0n && m.totalPosPnl === 0n,
        `${c.tag} BEFORE the wind-down (market ACTIVE): a stranger's RefreshLeg on LA paid $${U(-BigInt(pre.LA))} into the pot, its RefreshLeg on W1 paid W1 ${sgn(BigInt(pre.W1))} = W1's WHOLE gain at once (R_m >= P+: only W1's claim was booked); the pot is empty again`);
      d.pre = pre; save();
      await cons(`11b ${c.tag} pre-refresh`, mk);
    }
    await waitSlotPast(m0.lastOracleSlot + m0.maxStaleness, `${c.tag} operator oracle going stale (maxStaleness ${m0.maxStaleness})`);
    const sig = await sendStranger(`${c.tag}.start-wind-down-stale`, [startWindDown(P, { market: M, caller: liqKey.publicKey })]);
    const mW = await market(M);
    const ageW = BigInt(await conn.getSlot("confirmed")) - m0.lastOracleSlot;
    ck.ok(mW.status === STATUS.WINDDOWN && ageW > m0.maxStaleness, `${c.tag} wound down by a stranger (stale oracle, ${ageW} slots old); mark frozen at $${U(mW.markPrice)}`);
    d.windDown = { sig, mark: mW.markPrice.toString(), badDebt: ev.liq.settle.badDebt.toString() }; save();
  }
  if (!d.closed) {
    const mW = await market(M);
    await waitSlotPast(mW.windDownSlot + mW.exitWindow, `${c.tag} exit window`);
    const slot = BigInt(await conn.getSlot("confirmed")) + 1n;
    const base = await mktSt(M), bp = new Map<string, Awaited<ReturnType<typeof pflSt>>>();
    for (const n of names) bp.set(n, await pflSt(K[n]));
    const m = cloneMkt(base), ps = new Map([...bp].map(([n, p]) => [n, clonePfl(p)]));
    for (const n of c.order) { const p = ps.get(n)!, leg = p.legs.find((l) => l.market === M.toBase58() && l.side !== SIDE.FLAT); if (leg) simWindDownCloseLeg(m, p, leg, slot); }
    simResolveAndClaim(m, [...ps.values()]);   // 06b4f17: resolve, then ClaimResolved
    const pred = Object.fromEntries(names.map((n) => [n, ps.get(n)!.capital + ps.get(n)!.totalLockedMm])) as Record<string, bigint>;
    const sigs: string[] = []; let sf = 0n, bufPaid = 0n;
    for (let i = 0; i < c.order.length; i++) {
      const n = c.order[i];
      const r = await windDownClose(`${c.tag}.wd-${i + 1}-op13-${n}`, `${c.tag}.${n}`, M, K[n], mk);
      if (r) { sigs.push(r.sig); sf += r.sim.settle.shortfall; bufPaid += r.sim.settle.bufferPaid ?? 0n; }
    }
    await payWinners(c.tag, M, [["W2", K.W2], ["W1", K.W1]], mk);
    const tot: Record<string, bigint> = {}; let okPred = true;
    for (const n of names) { const e = await eqOf(K[n]); okPred &&= e === pred[n]; tot[n] = e - BigInt(d.eq0[n]); }
    const mE = await market(M), gain = (Q * (BigInt(d.windDown.mark) - 100_000_000n)) / 1_000_000n, absd = (a: bigint, b: bigint) => (a > b ? a - b : b - a);
    const line = `${c.tag} equity change since the bankrupt pre-state: ${names.map((n) => `${n} ${sgn(tot[n])}`).join(", ")} == predicted; each winner's gain $${U(gain)}; bad debt $${U(sf)}, buffer paid $${U(bufPaid)}, written off $${U(sf - bufPaid)}`;
    const xw = smoke.xw?.closed?.actual;
    if (c.tag === "XV") ck.ok(okPred && absd(tot.W1, tot.W2) <= 1n && tot.W1 < gain && (!xw || (absd(tot.W1, BigInt(xw.W1)) <= 1n && absd(tot.W2, BigInt(xw.W2)) <= 1n)),
      `PO, BOTH ORDERS ON CHAIN: ${line}. Closed bankrupt-first, W1 and W2 are paid ${sgn(tot.W1)} / ${sgn(tot.W2)}${xw ? ` — XW, closed in the adversarial order, paid ${sgn(BigInt(xw.W1))} / ${sgn(BigInt(xw.W2))}: the same to the atom` : ""}`);
    else if (c.tag === "XQ") ck.ok(okPred && tot.W1 === gain && tot.W2 === gain - sf && sf > 0n,
      `PO SURVIVES BEFORE THE WIND-DOWN: ${line}. W1, refreshed while the market was still ACTIVE, kept 100% of its gain; W2 took the WHOLE bad debt (${((Number(tot.W2) / Number(gain)) * 100).toFixed(1)}%) — the d5d3ee7 outcome, reached with two permissionless RefreshLeg instructions sent before StartWindDown`);
    else ck.ok(okPred && tot.W1 === gain && tot.W2 === gain && bufPaid === sf && sf > 0n && mE.buffer === c.buffer - sf,
      `PO with a BUFFER: ${line}. Both winners are paid in full; the buffer paid X's bad debt in the wind-down (Op 13 charges it too): $${U(c.buffer)} -> $${U(mE.buffer ?? 0n)}`);
    d.closed = { order: c.order, total: Object.fromEntries(names.map((n) => [n, tot[n].toString()])), gain: gain.toString(), badDebt: sf.toString(), bufferPaid: bufPaid.toString(), sigs }; save();
  }
  if (!d.resolved) {
    const sig = await resolveOnce(`${c.tag}.resolve`, M);
    const m3 = await market(M);
    let bufOut = 0n;
    if ((m3.buffer ?? 0n) > 0n) { bufOut = m3.buffer!; await send(`${c.tag}.withdraw-buffer`, [withdrawBuffer(P, V, { market: M, bufferAuth: O, destToken: fTok, amount: bufOut })]); }
    ck.ok(m3.status === STATUS.RESOLVED && m3.totalPosPnl === 0n, `${c.tag} RESOLVED by the stranger (R_m ${m3.realizedPool}, P+ ${m3.totalPosPnl})${bufOut ? `; bufferAuth withdrew the leftover buffer $${U(bufOut)}` : ""}`);
    d.resolved = { sig, bufferWithdrawn: bufOut.toString() }; save();
    await cons(`11b ${c.tag} resolved`, mk);
  }
  if (!d.withdrawn) {
    let out = 0n; const rows: string[] = [];
    for (const n of names) {
      const p = await pfl(K[n]);
      ck.ok(!p.legs.some((l) => l.side !== SIDE.FLAT || l.posPnl > 0n) && p.totalLockedMm === 0n, `${c.tag}.${n}: no leg, no pending PnL, no locked margin; capital $${U(p.capital)}`);
      if (p.capital > 0n) await send(`${c.tag}.${n}.withdraw-all`, [withdrawCollateral(P, V, { portfolio: K[n], owner: (n === "X" ? xKey : funder).publicKey, destToken: fTok, amount: p.capital })], n === "X" ? [xKey] : []);
      out += p.capital; rows.push(`${n} $${U(p.capital)}`);
    }
    const m = await market(M), dep = Object.values(CAPS).reduce((a, b) => a + b, 0n);
    ck.ok(dep + c.buffer - out - BigInt(d.resolved.bufferWithdrawn) === m.rewardAccrued + m.realizedPool && m.realizedPool <= 10n && (m.buffer ?? 0n) === 0n,
      `${c.tag} ALL FUNDS WITHDRAWN: in $${U(dep)}${c.buffer ? ` + buffer $${U(c.buffer)}` : ""}, out $${U(out)} [${rows.join(", ")}]${c.buffer ? ` + buffer back $${U(BigInt(d.resolved.bufferWithdrawn))}` : ""}; the difference == trade fees in the reward pot ${m.rewardAccrued} atoms + dust ${m.realizedPool}`);
    d.withdrawn = { deposits: dep.toString(), out: out.toString() }; save();
    await cons(`11b ${c.tag} all withdrawn`, mk);
  }
}

// ============================================================================ 12 BUFFER (a603814): ops 24 / 25, covered bankruptcy, fronting under ADL, exact cover
/** BUF: module-insurance market (LP1 $30, maxFrontBps 10000), bufferAuth = the creator. W long 2.0 against A short 1.0
 *  (capital $11) and B short 1.0 (capital $16).
 *    ops      op 24 by a non-creator and by the creator, op 25 by a stranger (102) / too much (108) / by bufferAuth
 *    covered  W is fronted its whole gain; A goes bankrupt by less than the buffer: the buffer charge repays the front
 *             (insurance loses nothing), the market stays ACTIVE with an ADL haircut; StartWindDown 105 (B1)
 *    frontAdl one more tick: W is fronted AGAIN although adlLong < 1 (d5d3ee7: no fronting under ADL); B repays everything
 *    exact    bufferAuth takes the buffer down to EXACTLY B's bad debt (ACTIVE: a withdrawal never winds down); B's
 *             Liquidate is paid in full by the buffer AND puts the market into WINDDOWN (buffer == 0 after the charge);
 *             W is closed by a stranger's Op 13 and paid 100%; resolve; the insurance LP leaves whole */
async function bufferSection() {
  say("\n[12 BUFFER on BUF (module insurance $30, fronting 100%, bufferAuth = creator): ops 24 / 25 | bankruptcy covered by the buffer repays the front | fronting under ADL | exact cover -> WINDDOWN]");
  const d: any = (smoke.buf ??= {});
  const aKey = namedKey("smoke-loser"), bKey = namedKey("smoke-fcp-short");
  if (!d.market) { d.market = (await newModuleMarket("BUF", { ...OP_PARAMS, maxFrontBps: 10_000n, maxStaleness: 9000n, bufferAuth: O }, 0n)).toBase58(); save(); }
  const M = new PublicKey(d.market), mk = { BUF: M };
  const INS = 30_000_000n, B0 = 5_000_000n, Q = 1_000_000n, CAPS = { W: 40_000_000n, A: 11_000_000n, B: 16_000_000n };
  if (!d.lpIn) { await lpDeposit("BUF.lp1-deposit", M, LP1, INS); d.lpIn = true; save(); }
  for (const [n, owner] of [["W", funder], ["A", aKey], ["B", bKey]] as const) if (!d[n]) { d[n] = (await newPortfolio(`BUF.${n}`, owner, CAPS[n])).toBase58(); save(); }
  const W = new PublicKey(d.W), A = new PublicKey(d.A), B = new PublicKey(d.B);
  if (!d.opened) {
    await walk(M, 100_000_000n);
    await touch(M); await bilateral("BUF.open-W-A", M, [W, funder], [A, aKey], TRADE_MODE.OPEN, Q);
    await touch(M); await bilateral("BUF.open-W-B", M, [W, funder], [B, bKey], TRADE_MODE.OPEN, Q);
    d.opened = true; save();
    await cons("12 opened", mk);
  }
  if (!d.ops) {
    const tok2 = await lpToken(LP2, 1_000_000n), dx0 = parseDex((await acct(conn, DEX))!);
    const good = depositBuffer(P, V, { market: M, depositor: O, sourceToken: fTok, amount: 1n });
    const zero = await simulate(conn, O, [new TxIx({ programId: P, keys: good.keys, data: Buffer.from([IX.DepositBuffer, 0, 0, 0, 0, 0, 0, 0, 0]) })]);
    const sig24 = await send("BUF.op24-deposit-by-a-non-creator", [depositBuffer(P, V, { market: M, depositor: LP2.key.publicKey, sourceToken: tok2, amount: 1_000_000n })], [LP2.key]);
    await send("BUF.op24-deposit-by-the-creator", [depositBuffer(P, V, { market: M, depositor: O, sourceToken: fTok, amount: 4_500_000n })]);
    const m1 = await market(M), dx1 = parseDex((await acct(conn, DEX))!);
    const w102 = await simulate(conn, O, [withdrawBuffer(P, V, { market: M, bufferAuth: LP2.key.publicKey, destToken: tok2, amount: 1n })]);
    const w108 = await simulate(conn, O, [withdrawBuffer(P, V, { market: M, bufferAuth: O, destToken: fTok, amount: (m1.buffer ?? 0n) + 1n })]);
    const t0 = await tokBal(fTok);
    const sig25 = await send("BUF.op25-withdraw-by-bufferAuth", [withdrawBuffer(P, V, { market: M, bufferAuth: O, destToken: fTok, amount: 500_000n })]);
    const m2 = await market(M), dx2 = parseDex((await acct(conn, DEX))!), got = (await tokBal(fTok)) - t0;
    ck.ok(zero.code === 103 && m1.buffer === 5_500_000n && dx1.totalBuffer! - dx0.totalBuffer! === 5_500_000n && dx1.vaultBalance - dx0.vaultBalance === 5_500_000n && w102.code === 102 && w108.code === 108
      && got === 500_000n && m2.buffer === B0 && dx1.totalBuffer! - dx2.totalBuffer! === 500_000n && m2.status === STATUS.ACTIVE && m2.cumBadDebtPaid === 0n && m2.bufferAuth?.equals(O) === true,
      `BUF ops: op 24 amount 0 simulates ${zero.name}; op 24 by ${LP2.key.publicKey.toBase58().slice(0, 8)}… (not the creator) $1.00 + by the creator $4.50 -> Market.buffer $${U(m1.buffer ?? 0n)}, Dex.totalBuffer +$${U(dx1.totalBuffer! - dx0.totalBuffer!)}, V +$${U(dx1.vaultBalance - dx0.vaultBalance)}; ` +
      `op 25 signed by the depositor who is not bufferAuth simulates ${w102.name}; $${U((m1.buffer ?? 0n) + 1n)} simulates ${w108.name}; bufferAuth withdrew $${U(got)} -> buffer $${U(m2.buffer ?? 0n)}; the market stays ${m2.statusName}`);
    d.ops = { sig24, sig25, zeroAmount: zero.name, strangerWithdraw: w102.name, overWithdraw: w108.name }; save();
    await cons("12 buffer ops", mk);
  }
  if (!d.covered) {
    let ev = await predict(M, A);
    for (let px = (await market(M)).markPrice; px < 125_000_000n && !(ev.liq.settle.badDebt >= 500_000n); ) { px += 1_000_000n; await walk(M, px); ev = await predict(M, A); }
    await touch(M);
    const m0 = await market(M), w0 = await eqOf(W), pW = await predict(M, W);
    const sigW = await send("BUF.refresh-winner", [refreshLeg(P, { dex: DEX, market: M, portfolio: W })]);
    const m1 = await market(M), w1 = await eqOf(W);
    ck.ok(m1.insFronted > 0n && m1.insFronted === pW.refresh.fronted && w1 - w0 === m1.insFronted && m1.cumFronted === m1.insFronted && m1.cumRepaid === 0n,
      `BUF at $${U(m0.markPrice)}: W (long 2.0) refreshed before the losers: insurance fronts its whole gain $${U(m1.insFronted)} (predicted $${U(pW.refresh.fronted)}); insurance $${U(m0.insurance)} -> $${U(m1.insurance)}; cumFronted $${U(m1.cumFronted ?? 0n)}`);
    await cons("12 fronted", mk);
    await touch(M);
    const pA = await predict(M, A), st = pA.liq.settle, sf = st.shortfall, a0 = await eqOf(A), t0 = await tokBal(fTok);
    const sig = await send("BUF.liquidate-A-covered-by-the-buffer", [liquidate(P, V, { market: M, portfolio: A, liquidatorToken: fTok, mode: 0, reqQty: 0n })]);
    const m2 = await market(M), liqFee = (await tokBal(fTok)) - t0;
    const b1 = await simulate(conn, O, [startWindDown(P, { market: M, caller: liqKey.publicKey })]);
    ck.ok(sf > 0n && sf < B0 && st.bufferPaid === sf && st.windDownTriggered === false && m2.status === STATUS.ACTIVE && m2.buffer === B0 - sf && m2.cumBadDebtPaid === sf
      && st.repaid === st.loss && st.repaid === a0 + sf && m2.insFronted === m1.insFronted - st.repaid && m2.insurance === m1.insurance + st.repaid && m2.realizedPool === 0n && m2.cumRepaid === st.repaid
      && m2.adlLong === pA.liq.adlLongAfter && m2.adlLong < ADL_ONE && frontCounterProblem(m2) === null && b1.code === 105,
      `BUF bankruptcy COVERED by the buffer: A (short 1.0, equity $${U(a0)}) owes $${U(st.loss)}: bad debt $${U(sf)} < buffer $${U(B0)} -> Liquidate mode 0: buffer $${U(B0)} -> $${U(m2.buffer ?? 0n)} (cumBadDebtPaid $${U(m2.cumBadDebtPaid ?? 0n)}); A's $${U(a0)} + the buffer's $${U(sf)} = $${U(st.repaid)} repay the FRONT first: insFronted $${U(m1.insFronted)} -> $${U(m2.insFronted)}, insurance $${U(m1.insurance)} -> $${U(m2.insurance)} — the insurance LPs lose nothing on this bankruptcy; ` +
      `market ${m2.statusName}, adlLong ${m2.adlLong} (ADL as before); StartWindDown by a stranger simulates ${b1.name} (B1). ` +
      `BUFFER EXTRACTION: A put in $${U(CAPS.A)} and lost all of it; the long on the other side of A's contract was paid that contract's whole $${U(st.loss)} gain — whoever holds both sides nets ${sgn(st.loss - CAPS.A)} = the buffer charge $${U(sf)} minus A's opening fee`);
    d.covered = { mark: m0.markPrice.toString(), fronted: m1.insFronted.toString(), shortfall: sf.toString(), bufferPaid: (st.bufferPaid ?? 0n).toString(), repaid: st.repaid.toString(), adlLong: m2.adlLong.toString(), liqFee: liqFee.toString(), startWindDown: b1.name, pairNet: (st.loss - CAPS.A).toString(), sigWinner: sigW, sig }; save();
    await cons("12 covered bankruptcy", mk);
  }
  if (!d.frontAdl) {
    await walk(M, (await market(M)).markPrice + 1_000_000n);
    const m0 = await market(M), w0 = await eqOf(W), pW = await predict(M, W);
    const sigW = await send("BUF.refresh-winner-under-adl", [refreshLeg(P, { dex: DEX, market: M, portfolio: W })]);
    const m1 = await market(M), w1 = await eqOf(W);
    ck.ok(m0.adlLong < ADL_ONE && pW.refresh.fronted > 0n && m1.insFronted - m0.insFronted === pW.refresh.fronted && w1 - w0 === pW.refresh.fronted,
      `FRONTING UNDER ADL (new at a603814): at $${U(m0.markPrice)} with adlLong ${m0.adlLong} W's refresh is fronted $${U(m1.insFronted - m0.insFronted)} more (predicted $${U(pW.refresh.fronted)}): insFronted $${U(m0.insFronted)} -> $${U(m1.insFronted)} — d5d3ee7 fronted nothing while an ADL haircut was active`);
    await touch(M);
    const pB = await predict(M, B);
    const sigB = await send("BUF.refresh-B-repays", [refreshLeg(P, { dex: DEX, market: M, portfolio: B })]);
    const m2 = await market(M);
    ck.ok(pB.refreshOk && m2.insFronted === 0n && m2.insurance === INS && m2.cumRepaid === m2.cumFronted && frontCounterProblem(m2) === null,
      `B (solvent) refreshed: repays $${U(pB.refresh.repaid)}: insFronted $${U(m2.insFronted)}, insurance back at $${U(m2.insurance)}; counters cumFronted $${U(m2.cumFronted ?? 0n)} == cumRepaid $${U(m2.cumRepaid ?? 0n)}`);
    d.frontAdl = { mark: m0.markPrice.toString(), adlLong: m0.adlLong.toString(), fronted: (m1.insFronted - m0.insFronted).toString(), sigWinner: sigW, sigRepay: sigB }; save();
    await cons("12 fronted under ADL, repaid", mk);
  }
  if (!d.exact) {
    let ev = await predict(M, B);
    for (let px = (await market(M)).markPrice; px < 135_000_000n && !(ev.liq.settle.badDebt >= 500_000n); ) { px += 1_000_000n; await walk(M, px); ev = await predict(M, B); }
    await touch(M); ev = await predict(M, B);
    const sf = ev.liq.settle.shortfall, mPre = await market(M);
    // bufferAuth takes the buffer down to EXACTLY the bad debt: the withdrawal itself changes nothing else
    if ((mPre.buffer ?? 0n) > sf) await send("BUF.op25-withdraw-down-to-the-bad-debt", [withdrawBuffer(P, V, { market: M, bufferAuth: O, destToken: fTok, amount: mPre.buffer! - sf })]);
    await touch(M);
    const mA = await market(M), pB = await predict(M, B), st = pB.liq.settle;
    if (st.shortfall !== sf || mA.buffer !== sf) throw new Error(`12 exact: bad debt ${st.shortfall} / buffer ${mA.buffer} moved away from ${sf}`);
    const sig = await send("BUF.liquidate-B-exact-cover", [liquidate(P, V, { market: M, portfolio: B, liquidatorToken: fTok, mode: 0, reqQty: 0n })]);
    const m1 = await market(M);
    const upd = await simulate(conn, O, [updateOracle(P, { market: M, oracleAuth: O, price: m1.markPrice })]), sw = await simulate(conn, O, [startWindDown(P, { market: M, caller: O })]);
    const dep = await simulate(conn, O, [depositBuffer(P, V, { market: M, depositor: O, sourceToken: fTok, amount: 1_000_000n })]);
    const liq2 = await simulate(conn, O, [liquidate(P, V, { market: M, portfolio: W, liquidatorToken: fTok, mode: 0, reqQty: 0n })]);
    ck.ok(mA.status === STATUS.ACTIVE && st.bufferPaid === sf && st.windDownTriggered === true && m1.status === STATUS.WINDDOWN && m1.buffer === 0n && m1.cumBadDebtPaid === BigInt(d.covered.shortfall) + sf
      && m1.oiShort === 0n && m1.rawBasisShort === 0n && m1.oiLong === mA.oiLong && m1.rawBasisLong === mA.rawBasisLong && m1.adlLong === mA.adlLong && m1.realizedPool - mA.realizedPool === st.loss && m1.insFronted === 0n
      && upd.code === 101 && sw.code === 101 && dep.ok && liq2.code === 101,
      `EXACT COVER: bufferAuth withdrew the buffer down to B's bad debt $${U(sf)} (market still ${mA.statusName}: op 25 never winds down). B's Liquidate mode 0: the buffer pays the whole bad debt (pot +$${U(st.loss)} = B's whole loss) AND, being at 0 afterwards, the market is ${m1.statusName}; ` +
      `the bankrupt short is closed without ADL (oi ${m1.oiLong}/${m1.oiShort}, raw ${m1.rawBasisLong}/${m1.rawBasisShort}, adlLong ${m1.adlLong} unchanged). Afterwards: UpdateOracle ${upd.name}, StartWindDown ${sw.name}, Liquidate ${liq2.name}; op 24 DepositBuffer of $1 still simulates ${dep.name} (a refill does not revive the market)`);
    await cons("12 exact cover -> WINDDOWN", mk);
    await waitSlotPast(m1.windDownSlot + m1.exitWindow, "BUF exit window");
    const r = await windDownClose("BUF.wd-op13-W", "BUF.W", M, W, mk);
    const pay = await payWinners("BUF", M, [["W", W]], mk, 100n);   // adlLong 0.5: the winner's gain is floored at every K step, atoms stay in the pot
    ck.ok(!!r && r.paid === 0n && r.pending === r.sim.settle.gain && pay.total === r.pending && pay.total > 0n, `BUF wind-down: a stranger's Op 13 closed W (gain $${U(r?.sim.settle.gain ?? 0n)} pending), ResolveMarket + ClaimResolved paid it $${U(pay.total)} — 100%: the buffer covered the bad debt exactly, nobody is haircut`);
    d.exact = { mark: mA.markPrice.toString(), shortfall: sf.toString(), windDownSlot: m1.windDownSlot.toString(), winnerPaid: pay.total.toString(), sims: { updateOracle: upd.name, startWindDown: sw.name, depositBuffer: dep.name, liquidate: liq2.name }, sig }; save();
  }
  if (!d.resolved) {
    const sig = await resolveOnce("BUF.resolve", M);
    const m = await market(M);
    const dep = await simulate(conn, O, [depositBuffer(P, V, { market: M, depositor: O, sourceToken: fTok, amount: 1n })]), wd = await simulate(conn, O, [withdrawBuffer(P, V, { market: M, bufferAuth: O, destToken: fTok, amount: 1n })]);
    const w = await lpWithdraw("BUF.lp1-withdraw-after-resolve", M, LP1);
    ck.ok(m.status === STATUS.RESOLVED && dep.code === 101 && wd.code === 108 && lpLoss(M, LP1) >= 0n && lpLoss(M, LP1) <= DEAD_INS_SHARES + 1n,
      `BUF RESOLVED: op 24 simulates ${dep.name}, op 25 on the empty buffer simulates ${wd.name}; the insurance LP withdrew $${U(w.paid)} of its $${U(INS)} (the ${DEAD_INS_SHARES} dead shares' ${lpLoss(M, LP1)} atoms stay): TWO bankruptcies (bad debt $${U(BigInt(d.covered.shortfall))} + $${U(BigInt(d.exact.shortfall))}), both paid by the buffer, cost insurance nothing`);
    d.resolved = { sig, lpPaid: w.paid.toString() }; save();
    await cons("12 resolved", mk);
  }
  if (!d.withdrawn) {
    let out = 0n; const rows: string[] = [];
    for (const [n, k, owner] of [["W", W, funder], ["A", A, aKey], ["B", B, bKey]] as const) {
      const ixs = await realizeFlatLegs(conn, k, { percolator: P }); if (ixs.length) await send(`BUF.${n}.realize`, ixs);
      const p = await pfl(k);
      ck.ok(!p.legs.some((l) => l.side !== SIDE.FLAT || l.posPnl > 0n) && p.totalLockedMm === 0n, `BUF.${n}: no leg, no pending PnL, no locked margin; capital $${U(p.capital)}`);
      if (p.capital > 0n) await send(`BUF.${n}.withdraw-all`, [withdrawCollateral(P, V, { portfolio: k, owner: owner.publicKey, destToken: fTok, amount: p.capital })], owner === funder ? [] : [owner]);
      out += p.capital; rows.push(`${n} $${U(p.capital)}`);
    }
    const m = await market(M), caps = CAPS.W + CAPS.A + CAPS.B, paid = m.cumBadDebtPaid ?? 0n, liqFee = BigInt(d.covered.liqFee);
    const dust = caps + paid - m.rewardAccrued - liqFee - out;   // ADL rounding left in the pot, swept into insurance by ResolveMarket
    ck.ok(dust >= 0n && dust <= 100n && m.realizedPool === 0n && (m.buffer ?? 0n) === 0n,
      `BUF ALL FUNDS WITHDRAWN: traders in $${U(caps)}, out $${U(out)} [${rows.join(", ")}] = in + the buffer's bad-debt payments $${U(paid)} (cumBadDebtPaid) - trade fees ${m.rewardAccrued} atoms - ${dust} atoms of ADL rounding dust: the buffer money went to the winners`);
    d.withdrawn = { deposits: caps.toString(), out: out.toString(), cumBadDebtPaid: paid.toString() }; save();
    await cons("12 all withdrawn", mk);
  }
  { // final accounting from the chain (runs on every pass): every atom is in a named place
    const m = await market(M), caps = CAPS.W + CAPS.A + CAPS.B, out = BigInt(d.withdrawn.out), paid = m.cumBadDebtPaid ?? 0n, dust = caps + paid - m.rewardAccrued - BigInt(d.covered.liqFee) - out;
    ck.ok(dust >= 0n && dust <= 100n && m.insurance + BigInt(d.resolved.lpPaid) - INS === dust && m.realizedPool === 0n && m.totalPosPnl === 0n && paid === BigInt(d.covered.shortfall) + BigInt(d.exact.shortfall),
      `BUF final accounting: traders in $${U(caps)}, out $${U(out)} = in + $${U(paid)} paid by the buffer (cumBadDebtPaid = the two bad debts) - ${m.rewardAccrued} atoms of trade fees - ${dust} atoms; those ${dust} atoms are the winner's floored gain under the ADL haircut (pending $${U(BigInt(d.exact.winnerPaid))} of a $4 move), left in the pot and swept into INSURANCE by the last ClaimResolved: I_m ${m.insurance} + LP withdrawal ${d.resolved.lpPaid} - deposit ${INS} = ${m.insurance + BigInt(d.resolved.lpPaid) - INS}`);
  }
}

/** every market the smoke uses, by name */
function smokeMarkets(): [string, PublicKey][] {
  const pk = (x: string) => new PublicKey(x);
  return [["BTC", MKT("BTC")], ["ETH", MKT("ETH")], ...(smoke.tst?.market ? [["TST", pk(smoke.tst.market)] as [string, PublicKey]] : []), ...(smoke.frt?.market ? [["FRT", pk(smoke.frt.market)] as [string, PublicKey]] : []),
    ...(smoke.cross?.XA ? [["XA", pk(smoke.cross.XA)], ["XB", pk(smoke.cross.XB)]] as [string, PublicKey][] : []),
    ...(smoke.insModule?.market ? [["PM", pk(smoke.insModule.market)] as [string, PublicKey]] : []), ...(smoke.insModule?.wal?.market ? [["WAL", pk(smoke.insModule.wal.market)] as [string, PublicKey]] : []),
    ...Object.entries(smoke.wd ?? {}).map(([t, w]: [string, any]) => [t, pk(w.market)] as [string, PublicKey]),
    ...(smoke.xw?.XW ? [["XW", pk(smoke.xw.XW)], ["XL", pk(smoke.xw.XL)]] as [string, PublicKey][] : []),
    ...Object.entries(smoke.po ?? {}).map(([t, w]: [string, any]) => [t, pk(w.market)] as [string, PublicKey]),
    ...(smoke.buf?.market ? [["BUF", pk(smoke.buf.market)] as [string, PublicKey]] : []),
    ...(smoke.fnd?.market ? [["FND", pk(smoke.fnd.market)] as [string, PublicKey]] : [])];
}

async function run() {
  say("\n[0 programs, dual-ABI read]");
  for (const [name, id] of [["percolator", P], ["oracle_adapter", ADP], ["reward_module", RM], ["insurance_module", INSM], ["oracle_amm_matcher", AMM]] as const) {
    const h = await programCodeHash(conn, id, V2_CODE[name].len);
    ck.ok(!!h && h.sha256 === V2_CODE[name].sha256 && h.restZero, `${name} ${id.toBase58()}: on-chain sha256 ${h?.sha256.slice(0, 16)}… == ${V2.commit} build`);
  }
  ck.ok(ORACLE_AMM_CODE["1ec11db"].sha256 === V2_CODE.oracle_amm_matcher.sha256, "client OracleAmm revision table knows the v2 matcher (1ec11db)");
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
    ck.ok(d2.abi === "v2" && d2.totalSurplus === 0n && d2.quoteMint.equals(MINT), `v2 DEX ${DEX.toBase58()} (${V2.sizes.dex} B, abi v2, totalBuffer $${U(d2.totalBuffer ?? 0n)}) parsed in the same process`);
    for (const s of SYMS) { const m = await market(MKT(s)), pl = await poolSt(MKT(s));
      (smoke.receipts ??= {})[recKey(MKT(s), LP1)] ??= mani.markets[s].insReceipt; save();   // the deploy's own LP receipt
      ck.ok(m.abi === "v2" && m.insuranceAuth?.equals(poolOf(MKT(s))) === true && mani.markets[s].insPool === poolOf(MKT(s)).toBase58() && pl.market.equals(MKT(s)) && m.maxFrontBps === BigInt(mani.fronting.maxFrontBps)
        && m.buffer === BigInt(mani.markets[s].bufferDeposited) && (m.bufferAuth?.toBase58() ?? null) === (mani.markets[s].bufferAuth ?? null) && m.deficitMode === 0 && m.lastRampSlot === 0n,
        `v2 ${s} market (${V2.sizes.market} B): buffer $${U(m.buffer ?? 0n)} @400, bufferAuth ${m.bufferAuth?.toBase58() ?? "zero"} @408 (the deploy's BUFFER_USD / BUFFER_AUTH), counters ${m.cumFronted}/${m.cumRepaid}/${m.cumBadDebtPaid}; insuranceAuth ${m.insuranceAuth?.toBase58()} @368 == its InsuranceModule pool PDA (cooldown ${pl.cooldownSlots} slots, totalShares ${pl.totalShares}, our receipt ${await lpShares(MKT(s), LP1)} shares), maxFrontBps ${m.maxFrontBps}, insurance $${U(m.insurance)}`); }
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

  if (process.env.CAPTURE_FIXTURE === "1" && !smoke.frt) { // only on the FIRST pass (a resumed run must not overwrite the capture with a later state); real v2 account bytes + facts known independently of the client's offset table
    const [d, m, a, c, pT, vb] = [await acct(conn, DEX), await acct(conn, MKT("BTC")), await acct(conn, new PublicKey(mani.markets.BTC.adapterCfg)), await acct(conn, CTX), await acct(conn, taker), await tokBal(V.vault)];
    fs.writeFileSync(`${REPO}/tests/lean/fixtures/v2-devnet.json`, JSON.stringify({
      source: `devnet ${P.toBase58()} (percolator-lean ${V2.commit}), captured by scripts/_lean-v2-smoke-devnet.ts after one AMM trade + one bilateral ETH trade`,
      accounts: { dex: d!.toString("hex"), market: m!.toString("hex"), adapterCfg: a!.toString("hex"), oracleAmmCtx: c!.toString("hex"), portfolio: pT!.toString("hex") },
      known: { dex: DEX.toBase58(), quoteMint: MINT.toBase58(), vault: V.vault.toBase58(), splVaultBalance: vb.toString(), market: MKT("BTC").toBase58(), marketId: mani.markets.BTC.marketId, oracleAuth: deriveOracleAuth(ADP, new PublicKey(mani.markets.BTC.adapterCfg))[0].toBase58(),
        rewAuth: mani.markets.BTC.rewAuth, percolator: P.toBase58(), pythFeed: mani.pythOracle.markets.BTC.priceFeedAccount, pythFeedId: mani.pythOracle.markets.BTC.feedId, marketIds: SYMS.map((s) => mani.markets[s].marketId),
        takerQty: QTY.toString(), insuranceDeposited: mani.markets.BTC.insuranceDeposited, bufferDeposited: mani.markets.BTC.bufferDeposited, bufferAuth: mani.markets.BTC.bufferAuth, insuranceAuth: poolOf(MKT("BTC")).toBase58(), insuranceModule: INSM.toBase58(), ammDex: DEX.toBase58(), feeToInsurance: smoke.ammTrade.toInsurance, feeToReward: smoke.ammTrade.toReward, minMm: "1000000", fundingCfg: mani.fundingCfg?.packed ?? "0", maxFrontBps: String(mani.fronting.maxFrontBps) },
    }, null, 1) + "\n");
    say("    captured tests/lean/fixtures/v2-devnet.json");
  }

  say("\n[3 InsuranceModule on the BTC market WITH open interest: a second LP, the pool cooldown, who may withdraw]");
  if (!smoke.insRoundTrip) {
    const BTC = MKT("BTC"), AMT = 5_000_000n, tok2 = await lpToken(LP2, AMT), b0 = await tokBal(tok2), m0 = await market(BTC), pl = await poolSt(BTC);
    const dep = await lpDeposit("BTC.lp2-deposit", BTC, LP2, AMT);
    const rc2 = (await lpReceipt(BTC, LP2))!, rcSt = parseModuleInsReceipt((await acct(conn, rc2))!), s2 = rcSt.shares;
    const mkW = (owner: PublicKey, dest: PublicKey, burn: bigint) => insWithdraw(INSM, V, { market: BTC, receipt: rc2, owner, percolatorProgram: P, destToken: dest, burnShares: burn });
    const early = await simulate(conn, O, [mkW(LP2.key.publicKey, tok2, s2)]);
    const foreign = await simulate(conn, O, [mkW(O, fTok, 1n)]);
    const core = await simulate(conn, O, [withdrawInsuranceV2(P, V, { market: BTC, insuranceAuth: O, destToken: fTok, amount: 1n })]);
    const donate = await simulate(conn, O, [depositInsuranceV2(P, V, { market: BTC, depositor: O, sourceToken: fTok, amount: 1n })]);
    const again = await simulate(conn, O, [insInitPool(INSM, { payer: O, market: BTC, dex: DEX, quoteMint: MINT, percolatorProgram: P, cooldownSlots: 0n })]);
    const rdy = insModuleWithdrawReadyAt(pl, rcSt, BigInt(await conn.getSlot("confirmed")));
    ck.ok((pl.cooldownSlots === 0n ? early.ok : early.code === 505) && foreign.code === 111 && core.code === 102 && donate.ok && !again.ok,
      `BTC pool (cooldown ${pl.cooldownSlots} slots): LP2 withdrawing right after its deposit simulates ${mname(early)} (client: ready at slot ${rdy.readySlot}, ${rdy.slotsLeft} slots left); another key on LP2's receipt simulates ${mname(foreign)}; core WithdrawInsurance by the funder wallet simulates ${core.name}; a core DepositInsurance by anyone (a donation to the share holders) simulates ${donate.name}; a second InitPool simulates ${again.name}`);
    await waitSlotPast(rdy.readySlot, "the pool's withdraw cooldown");
    const wd = await lpWithdraw("BTC.lp2-withdraw-after-cooldown", BTC, LP2);
    const b1 = await tokBal(tok2), m2 = await market(BTC);
    ck.ok(m2.insurance === m0.insurance && b1 === b0 && m2.oiLong > 0n && m2.totalInsShares === 0n, `LP2 deposited $${U(AMT)} (${dep.minted} shares) and withdrew it after the cooldown with open interest ${m2.oiLong}: paid $${U(wd.paid)}, LP2 net ${b1 - b0}; the core holds no shares (totalInsShares ${m2.totalInsShares})`);
    smoke.insRoundTrip = { amount: AMT.toString(), minted: dep.minted.toString(), paid: wd.paid.toString(), net: (b1 - b0).toString(), cooldownSlots: pl.cooldownSlots.toString(),
      sims: { cooldown: mname(early), foreignOwner: mname(foreign), coreWithdrawByWallet: core.name, coreDonation: donate.name, secondInitPool: again.name } }; save();
  }
  await cons("after the insurance-module round trip", PY);

  say("\n[4 removed ops -> 123, CreateMarket parameter checks -> 103, a market without insuranceAuth]");
  {
    const dead: [string, TransactionInstruction][] = [
      [`core ${IX.UpdateCreateFee} UpdateCreateFee`, new TxIx({ programId: P, keys: [{ pubkey: DEX, isSigner: false, isWritable: true }, { pubkey: O, isSigner: true, isWritable: false }], data: Buffer.from([IX.UpdateCreateFee, 0, 0, 0, 0, 0, 0, 0, 0]) })],
      [`core ${IX.UpdateMarketAuth} UpdateMarketAuth`, new TxIx({ programId: P, keys: [{ pubkey: MKT("BTC"), isSigner: false, isWritable: true }, { pubkey: O, isSigner: true, isWritable: false }], data: Buffer.from([IX.UpdateMarketAuth, 1]) })],
      [`core ${IX.TombstoneMarket} TombstoneMarket (removed at 06b4f17)`, new TxIx({ programId: P, keys: [{ pubkey: MKT("BTC"), isSigner: false, isWritable: true }], data: Buffer.from([IX.TombstoneMarket]) })],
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
  if (!smoke.s9) {   // [4 cont.] S9 at 1ec11db: a market with fundingCfg 0 takes NO funding from its oracle authority
    const m = await touch(TST);
    const nextPx = m.markPrice + 1n;
    const withFund = await simulate(conn, O, [updateOracle(P, { market: TST, oracleAuth: O, price: nextPx, fundingSign: 0, fundingE6: 1n })]);
    const noFund = await simulate(conn, O, [updateOracle(P, { market: TST, oracleAuth: O, price: nextPx })]);
    ck.ok(m.fundingCfg === 0n && withFund.code === 104 && noFund.ok, `TST (fundingCfg 0): UpdateOracle carrying fundE6 = 1 simulates ${withFund.name}; the same push with fundE6 = 0 simulates ${noFund.name} (ba9b7d8 accepted external funding inside the clamp budget)`);
    smoke.s9 = { withFunding: withFund.name, zeroFunding: noFund.name }; save();
  }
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
  for (const c of WD_CASES) await windDownRegression(c);
  await crossWindDown();
  for (const c of PO_CASES) await payoutTwin(c);
  await bufferSection();
  await fundingHook();
  await closeSection();
  if (!smoke.oldForms?.freshOracle) {   // 06b4f17 reads fewer accounts; the dcf6996 account lists (a trailing signer) must still be accepted
    const tst = new PublicKey(smoke.tst.market), mk0 = Keypair.generate();
    await touch(tst);   // a FRESH oracle: StartWindDown must stop at the staleness check (105) in both forms
    const create = createMarketV2(P, { dex: DEX, market: mk0.publicKey, mint: MINT, oracleAuth: O, params: { ...OP_PARAMS } });
    const mkAcc = SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mk0.publicKey, lamports: await rentOf(V2.sizes.market), space: V2.sizes.market, programId: P });
    const c4 = await simulate(conn, O, [mkAcc, create]);
    const c5 = await simulate(conn, O, [mkAcc, new TxIx({ programId: P, keys: [...create.keys, { pubkey: liqKey.publicKey, isSigner: false, isWritable: false }], data: create.data })]);   // a fifth account that does NOT sign
    const c5s = await simulate(conn, O, [mkAcc, new TxIx({ programId: P, keys: [...create.keys, { pubkey: O, isSigner: true, isWritable: false }], data: create.data })]);                   // the dcf6996 form: creator == oracleAuth, signer
    const w1 = await simulate(conn, liqKey.publicKey, [startWindDown(P, { market: tst }, "v2")]);
    const w2 = await simulate(conn, liqKey.publicKey, [startWindDown(P, { market: tst, caller: liqKey.publicKey })]);   // the r4 / dcf6996 form: market + signer
    ck.ok(c4.ok && c5.ok && c5s.ok && w1.code === 105 && w2.code === 105,
      `account lists at ${V2.commit}: CreateMarket with 4 accounts and no signer simulates ${c4.name}; with a fifth, NON-signing account ${c5.name}; in the dcf6996 form (creator = oracleAuth as a signing fifth account) ${c5s.name}. StartWindDown on the ACTIVE TST market with a fresh oracle: 1 account ${w1.name}, the old 2-account form ${w2.name} (both reach the staleness check)`);
    smoke.oldForms = { freshOracle: true, create4: c4.name, create5NoSigner: c5.name, create5Signer: c5s.name, windDown1: w1.name, windDown2: w2.name }; save();
  }
  { const d = parseDex((await acct(conn, DEX))!); const ms = await Promise.all(smokeMarkets().map(([, k]) => market(k)));
    const r = checkDexInvariants(d, await tokBal(V.vault), ms, []); const only = r.problems.filter((p) => !/Σ\(capital\+lockedMm\)/.test(p));
    ck.ok(only.length === 0, `checkDexInvariants (v2: V = C + I + R + F + B, ΣI, ΣR, ΣF, ΣB, front counters over all ${ms.length} markets)${only.length ? `: ${only.join("; ")}` : ""}`); }
}

// ============================================================================ 13 funding hook (06b4f17)
/** 06b4f17: the oracle authority passes the funding with the price. FND is an operator-oracle market whose fundingCfg
 *  holds only the cap (100 bps / 8 h). Every number is predicted by oracleFundingCapE6 / unsettledPnl first. */
async function fundingHook() {
  say("\n[13 FUNDING HOOK on FND (operator oracle, fundingCfg = cap 100 bps / 8 h): UpdateOracle carries (fundSign, fundE6); cap, sign, empty market]");
  const d: any = (smoke.fnd ??= {});
  const CAP = 100, Q = 1_000_000n, fKey = namedKey("smoke-loser");
  if (!d.market) { d.market = (await newMarket("FND", { ...OP_PARAMS, maxStaleness: 9000n, fundingCfg: packFundingCapV2(CAP) })).toBase58(); save(); }
  const M = new PublicKey(d.market), mk = { FND: M };
  const capAt = (m: Awaited<ReturnType<typeof market>>, px: bigint, slot: bigint) => oracleFundingCapE6(m, px, slot);
  const waitDt = async (n: bigint) => { const m = await market(M); await waitSlotPast(m.lastOracleSlot + n, `FND: ${n} slots since the last oracle update`); };
  if (!d.empty) {
    await waitDt(3n);
    const m = await market(M);
    const withFund = await simulate(conn, O, [updateOracle(P, { market: M, oracleAuth: O, price: m.markPrice, fundingSign: 0, fundingE6: 1n })]);
    const signOnly = await simulate(conn, O, [updateOracle(P, { market: M, oracleAuth: O, price: m.markPrice, fundingSign: 1, fundingE6: 0n })]);
    const snap = await simulate(conn, O, [updateOracle(P, { market: M, oracleAuth: O, price: m.markPrice * 2n })]);
    ck.ok(m.fundingCfg === packFundingCapV2(CAP) && m.funding?.maxFund8hBps === CAP && m.premiumEwma === 0n && m.premiumE6 === 0n && m.exitWindow === 0n && withFund.code === 104 && signOnly.code === 104 && snap.ok,
      `FND created with fundingCfg ${m.fundingCfg} = cap ${CAP} bps / 8 h (premiumEwma ${m.premiumEwma}, exitWindow ${m.exitWindow}: not written at ${V2.commit}). EMPTY market: UpdateOracle with fundE6 = 1 simulates ${withFund.name}, with fundSign 1 alone ${signOnly.name}; a 2x price jump without funding simulates ${snap.name} (the empty-market snap is still there)`);
    d.empty = { withFunding: withFund.name, signOnly: signOnly.name, snap: snap.name }; save();
  }
  if (!d.long) { d.long = (await newPortfolio("FND.long", funder, 20_000_000n)).toBase58(); d.short = (await newPortfolio("FND.short", fKey, 20_000_000n)).toBase58(); save(); }
  const L = new PublicKey(d.long), S = new PublicKey(d.short);
  if (!d.opened) { await touch(M); await bilateral("FND.open", M, [L, funder], [S, fKey], TRADE_MODE.OPEN, Q); d.opened = true; save(); await cons("13 FND opened", mk); }
  const pnlOf = async (k: PublicKey) => { const ps = await pflSt(k), ms = await mktSt(M); const l = ps.legs.find((x) => x.market === M.toBase58() && x.side !== SIDE.FLAT)!; return unsettledPnl(ms, l); };
  for (const [name, sign] of [["longsPay", 0], ["shortsPay", 1]] as const) {
    if (d[name]) continue;
    // settle both legs first so that the unsettled PnL afterwards is the funding alone
    await touch(M);
    await sendStranger(`FND.${name}.pre-refresh`, [refreshLeg(P, { dex: DEX, market: M, portfolio: L }), refreshLeg(P, { dex: DEX, market: M, portfolio: S })]);
    await waitDt(25n);
    const m0 = await market(M), slot = BigInt(await conn.getSlot("confirmed"));
    const F = capAt(m0, m0.markPrice, slot);                      // the cap at the slot just read: a later landing slot only raises it
    const over = capAt(m0, m0.markPrice, slot + 40n) + 1n;        // above the cap of any slot the simulation can run in
    const maxStep = (m0.markPrice * m0.maxMoveBps) / 10_000n;
    const rOver = await simulate(conn, O, [updateOracle(P, { market: M, oracleAuth: O, price: m0.markPrice, fundingSign: sign, fundingE6: over })]);
    const rSign = await simulate(conn, O, [updateOracle(P, { market: M, oracleAuth: O, price: m0.markPrice, fundingSign: 2 as any, fundingE6: 0n })]);
    const rFull = await simulate(conn, O, [updateOracle(P, { market: M, oracleAuth: O, price: m0.markPrice + maxStep, fundingSign: sign, fundingE6: 1n })]);
    const rMove = await simulate(conn, O, [updateOracle(P, { market: M, oracleAuth: O, price: m0.markPrice + maxStep })]);
    const eL0 = await eqOf(L), eS0 = await eqOf(S);
    const sig = await send(`FND.${name}.update-oracle-with-funding`, [updateOracle(P, { market: M, oracleAuth: O, price: m0.markPrice, fundingSign: sign, fundingE6: F })]);
    const m1 = await market(M), capLanded = capAt(m0, m0.markPrice, m1.lastOracleSlot), uL = await pnlOf(L), uS = await pnlOf(S);
    const dK = F * V2.kScale, pay = (Q * F + 999_999n) / 1_000_000n, get = (Q * F) / 1_000_000n;
    const kOk = sign === 0 ? m1.kLong === m0.kLong - dK && m1.kShort === m0.kShort + dK : m1.kLong === m0.kLong + dK && m1.kShort === m0.kShort - dK;
    ck.ok(F > 0n && F <= capLanded && rOver.code === 104 && rSign.code === 104 && rFull.code === 104 && rMove.ok && m1.markPrice === m0.markPrice && kOk && (sign === 0 ? uL === -pay && uS === get : uL === get && uS === -pay),
      `FND ${name}: UpdateOracle at the same price with fundSign ${sign}, fundE6 ${F} (cap ${F} at slot ${slot}, ${capLanded} at the landing slot ${m1.lastOracleSlot}, dt ${m1.lastOracleSlot - m0.lastOracleSlot}; formula mark x ${CAP} bps x dt / 72000) landed: K long ${m1.kLong - m0.kLong}, K short ${m1.kShort - m0.kShort} (= -/+ fundE6 x ${V2.kScale}); ` +
      `unsettled PnL long ${uL} atoms, short ${uS} atoms on ${Q} units == predicted (the payer is charged ceil, the receiver floor). Simulated: fundE6 ${over} (above the cap) ${rOver.name}; fundSign 2 ${rSign.name}; a full-clamp price step + fundE6 1 ${rFull.name} (the funding shares the clamp budget), the same step without funding ${rMove.name}`);
    // settle: payer first, then the receiver is paid 1:1 from the pot
    const order = sign === 0 ? [L, S] : [S, L];
    await sendStranger(`FND.${name}.settle`, order.map((k) => refreshLeg(P, { dex: DEX, market: M, portfolio: k })));
    const dL = (await eqOf(L)) - eL0, dS = (await eqOf(S)) - eS0, m2 = await market(M);
    ck.ok((sign === 0 ? dL === -pay && dS === get : dL === get && dS === -pay) && m2.totalPosPnl === 0n && m2.realizedPool === pay - get,
      `FND ${name} settled by a stranger's RefreshLeg: long equity ${dL} atoms, short equity ${dS} atoms; pot R_m ${m2.realizedPool} (the rounding atom), P+ ${m2.totalPosPnl} — funding moved ${get} atoms from the ${sign === 0 ? "long" : "short"} to the ${sign === 0 ? "short" : "long"}`);
    d[name] = { fundE6: F.toString(), capAtLanding: capLanded.toString(), dt: (m1.lastOracleSlot - m0.lastOracleSlot).toString(), payer: (-pay).toString(), receiver: get.toString(), sims: { overCap: rOver.name, sign2: rSign.name, fullStepPlusFunding: rFull.name }, sig }; save();
    await cons(`13 FND ${name}`, mk);
  }
  if (!d.closed) {
    await touch(M); await bilateral("FND.close", M, [L, funder], [S, fKey], TRADE_MODE.CLOSE, Q);
    for (const [n, k, owner] of [["long", L, funder], ["short", S, fKey]] as const) {
      const ixs = await realizeFlatLegs(conn, k, { percolator: P }); if (ixs.length) await send(`FND.${n}.realize`, ixs);
      const p = await pfl(k);
      if (p.capital > 0n) await send(`FND.${n}.withdraw-all`, [withdrawCollateral(P, V, { portfolio: k, owner: owner.publicKey, destToken: fTok, amount: p.capital })], owner === funder ? [] : [owner]);
    }
    const m = await market(M);
    ck.ok(m.oiLong === 0n && m.oiShort === 0n && m.totalPosPnl === 0n, `FND closed and withdrawn: oi ${m.oiLong}/${m.oiShort}, R_m ${m.realizedPool} atoms, reward pot ${m.rewardAccrued} atoms`);
    d.closed = true; save();
    await cons("13 FND closed", mk);
  }
}

// ============================================================================ 14 CloseAccount (06b4f17)
/** 06b4f17: there is no TombstoneMarket. A RESOLVED market that is fully drained is closed by CloseAccount directly —
 *  by ANY signer, who names the rent destination. A Portfolio is closed by its owner once it is empty. */
async function closeSection() {
  say("\n[14 CLOSE on CLS: CloseAccount of a drained RESOLVED market (no TombstoneMarket) by a stranger; Portfolio CloseAccount; the shorter account lists]");
  const d: any = (smoke.cls ??= {});
  const bKey = namedKey("smoke-loser"), Q = 500_000n;
  if (!d.market) { d.market = (await newMarket("CLS", { ...OP_PARAMS, maxStaleness: 120n })).toBase58(); save(); }
  const M = new PublicKey(d.market);
  if (!d.a) { d.a = (await newPortfolio("CLS.a", funder, 15_000_000n)).toBase58(); d.b = (await newPortfolio("CLS.b", bKey, 15_000_000n)).toBase58(); save(); }
  const A = new PublicKey(d.a), B = new PublicKey(d.b);
  if (!d.traded) {
    await touch(M); await bilateral("CLS.open", M, [A, funder], [B, bKey], TRADE_MODE.OPEN, Q);
    await walk(M, 102_000_000n);
    await touch(M); await bilateral("CLS.close", M, [A, funder], [B, bKey], TRADE_MODE.CLOSE, Q);
    for (const [n, k] of [["a", A], ["b", B]] as const) { const ixs = await realizeFlatLegs(conn, k, { percolator: P }); if (ixs.length) await send(`CLS.${n}.realize`, ixs); }
    const m = await market(M), a = await pfl(A), b = await pfl(B);
    ck.ok(m.oiLong === 0n && m.activeLegs === 0n && m.totalPosPnl === 0n && a.legs.length === 0 && b.legs.length === 0 && a.legCount === 0 && a.portfolioId === 0n,
      `CLS: a 0.5 long / short opened at $100 and closed at $102 while ACTIVE, the winner realized by RefreshLeg (paid 1:1): market empty, both portfolios without a leg slot (Portfolio.legCount ${a.legCount}, portfolioId ${a.portfolioId}: not written at ${V2.commit})`);
    d.traded = true; save();
    await cons("14 CLS traded", { CLS: M });
  }
  if (!d.resolved) {
    const m0 = await market(M);
    const fresh = await simulate(conn, liqKey.publicKey, [startWindDown(P, { market: M }, "v2")]);
    const closeActive = await simulate(conn, liqKey.publicKey, [closeAccount(P, { account: M, authority: liqKey.publicKey, destination: liqKey.publicKey })]);
    if (BigInt(await conn.getSlot("confirmed")) <= m0.lastOracleSlot + m0.maxStaleness) ck.ok(fresh.code === 105 && closeActive.code === 101, `CLS ACTIVE with a fresh oracle: StartWindDown in its 1-account form (no signer account) simulates ${fresh.name}; CloseAccount of the market simulates ${closeActive.name}`);
    await waitSlotPast(m0.lastOracleSlot + m0.maxStaleness, `CLS operator oracle going stale (maxStaleness ${m0.maxStaleness})`);
    const sW = await sendStranger("CLS.start-wind-down", [startWindDown(P, { market: M }, "v2")]);
    const sR = await sendStranger("CLS.resolve", [resolveMarket(P, { dex: DEX, market: M })]);
    const m1 = await market(M);
    const early = await simulate(conn, liqKey.publicKey, [closeAccount(P, { account: M, authority: liqKey.publicKey, destination: liqKey.publicKey })]);
    ck.ok(m1.status === STATUS.RESOLVED && m1.rewardAccrued > 0n && m1.realizedPool === 0n && early.code === 119,
      `CLS wound down (1-account StartWindDown, signed by the stranger as fee payer only) and RESOLVED; reward pot ${m1.rewardAccrued} atoms (trade fees + swept dust) still inside: CloseAccount of the market simulates ${early.name}`);
    d.resolved = { sigWindDown: sW, sigResolve: sR }; save();
  }
  if (!d.marketClosed) {
    const m = await market(M);
    if (m.rewardAccrued > 0n) await send("CLS.claim-reward", [claimReward(P, V, { market: M, rewardAuth: O, destToken: fTok })]);
    const m2 = await market(M), lam0 = await conn.getBalance(M), s0 = await conn.getBalance(liqKey.publicKey);
    const sig = await sendStranger("CLS.close-market-account", [closeAccount(P, { account: M, authority: liqKey.publicKey, destination: liqKey.publicKey })]);
    const after = await conn.getAccountInfo(M, "confirmed"), s1 = await conn.getBalance(liqKey.publicKey);
    const fee = (await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }))?.meta?.fee ?? 0;
    ck.ok(m2.rewardAccrued === 0n && m2.insurance === 0n && (m2.buffer ?? 0n) === 0n && (after === null || (after.lamports === 0 && Buffer.from(after.data).readUInt32LE(0) === MAGIC_CLOSED)) && s1 - s0 === lam0 - fee,
      `CLS drained (reward pot claimed by its recipient, insurance / buffer / pot 0): CloseAccount of the MARKET account sent by the stranger ${liqKey.publicKey.toBase58().slice(0, 8)}… — not the creator, no role on the market — landed; the account is ${after === null ? "gone" : "zeroed and stamped MAGIC_CLOSED"} and its rent ${lam0} lamports went to the stranger (balance +${s1 - s0} = rent - fee ${fee}). There is no TombstoneMarket step and no authority check on a market close`);
    d.marketClosed = { sig, rentLamports: lam0, to: liqKey.publicKey.toBase58() }; save();
  }
  if (!d.portfolioClosed) {
    const b0 = await pfl(B);
    const notEmpty = await simulate(conn, O, [closeAccount(P, { account: B, authority: bKey.publicKey, destination: O })]);   // fee payer = the funder: the owner key holds no SOL (InvalidAccountForFee otherwise)
    const a0 = await pfl(A);
    if (a0.capital > 0n) await send("CLS.a.withdraw-all", [withdrawCollateral(P, V, { portfolio: A, owner: O, destToken: fTok, amount: a0.capital })]);
    const wrong = await simulate(conn, liqKey.publicKey, [closeAccount(P, { account: A, authority: liqKey.publicKey, destination: liqKey.publicKey })]);
    const lam0 = await conn.getBalance(A);
    const sig = await send("CLS.a.close-portfolio", [closeAccount(P, { account: A, authority: O, destination: liqKey.publicKey })]);
    const after = await conn.getAccountInfo(A, "confirmed");
    ck.ok(b0.capital > 0n && notEmpty.code === 119 && wrong.code === 111 && after === null && lam0 > 0,
      `Portfolio CloseAccount: B with $${U(b0.capital)} of capital simulates ${notEmpty.name}; the emptied A closed by a non-owner simulates ${wrong.name}; closed by its owner: the account is gone (rent ${lam0} lamports returned)`);
    if (b0.capital > 0n) await send("CLS.b.withdraw-all", [withdrawCollateral(P, V, { portfolio: B, owner: bKey.publicKey, destToken: fTok, amount: b0.capital })], [bKey]);
    await send("CLS.b.close-portfolio", [closeAccount(P, { account: B, authority: bKey.publicKey, destination: O })], [bKey]);
    d.portfolioClosed = { sig }; save();
    await cons("14 CLS closed");
  }
  if (!d.portfolioProbe) {
    // the Portfolio rules once more on a fresh account (also re-run after a pass whose simulation had no fee payer):
    // capital > 0 -> 119, emptied -> closed by its owner, rent to the named destination
    if (!d.c || !(await acct(conn, new PublicKey(d.c)))) { d.c = (await newPortfolio("CLS.c", bKey, 1_000_000n)).toBase58(); save(); }
    const C = new PublicKey(d.c), close = closeAccount(P, { account: C, authority: bKey.publicKey, destination: O });
    const c0 = await pfl(C);
    const notEmpty = c0.capital > 0n ? await simulate(conn, O, [close]) : null;
    if (c0.capital > 0n) await send("CLS.c.withdraw-all", [withdrawCollateral(P, V, { portfolio: C, owner: bKey.publicKey, destToken: fTok, amount: c0.capital })], [bKey]);
    const stranger = await simulate(conn, O, [closeAccount(P, { account: C, authority: liqKey.publicKey, destination: liqKey.publicKey })]);
    const lam0 = await conn.getBalance(C);
    const sig = await send("CLS.c.close-portfolio", [close], [bKey]);
    // the funder is fee payer AND destination: its balance change INSIDE this transaction (other runs spend from the same wallet)
    const meta = (await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }))?.meta, fee = meta?.fee ?? 0;
    const after = await conn.getAccountInfo(C, "confirmed"), gained = meta ? meta.postBalances[0] - meta.preBalances[0] : NaN;
    ck.ok((notEmpty === null || notEmpty.code === 119) && stranger.code === 111 && after === null && gained === lam0 - fee,
      `Portfolio CloseAccount (fresh portfolio C of another owner): with $${U(c0.capital)} of capital it simulates ${notEmpty?.name ?? "(not probed: already withdrawn)"}; emptied, a non-owner simulates ${stranger.name}; its owner closed it: the account is gone and its rent ${lam0} lamports went to the destination the owner named (the funder's balance in that transaction: +${gained} = rent - fee ${fee})`);
    d.portfolioProbe = { sig, withCapital: notEmpty?.name ?? null, nonOwner: stranger.name, rentLamports: lam0 }; save();
  }
}

// ============================================================================ 5 InsuranceModule InitPool probes + the wallet path
async function insuranceModule() {
  say("\n[5 InsuranceModule InitPool probes: a market whose pool is NOT created in its own transaction (PM) | wallet-path regression (WAL)]");
  const im: any = (smoke.insModule ??= {});
  if (!im.market) {
    const mKp = Keypair.generate(), [pool, bump] = deriveInsPool(INSM, mKp.publicKey);
    await send("PM.market", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mKp.publicKey, lamports: await rentOf(V2.sizes.market), space: V2.sizes.market, programId: P }),
      createMarketV2(P, { dex: DEX, market: mKp.publicKey, mint: MINT, oracleAuth: O, creator: O, params: { ...OP_PARAMS, maxFrontBps: 10_000n, insuranceAuth: pool } })], [mKp]);
    Object.assign(im, { market: mKp.publicKey.toBase58(), pool: pool.toBase58(), bump }); save();
  }
  const PM = new PublicKey(im.market), POOL = new PublicKey(im.pool);
  const m = await market(PM);
  ck.ok(m.insuranceAuth?.equals(POOL) === true && poolOf(PM).equals(POOL), `PM market ${PM.toBase58()}: insuranceAuth = pool PDA ${POOL.toBase58()} = PDA(["ins_pool", market], insurance_module ${INSM.toBase58()}); created WITHOUT InitPool`);
  if (!im.done) {
    const a0 = await conn.getAccountInfo(POOL, "confirmed");
    const mk = (payer: PublicKey, patch?: (d: Buffer) => void) => { const ix = insInitPool(INSM, { payer, market: PM, dex: DEX, quoteMint: MINT, percolatorProgram: P, cooldownSlots: 0n }); if (patch) patch(ix.data); return ix; };
    const rk = Keypair.generate();
    const depEarly = await simulate(conn, O, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rk.publicKey, lamports: await rentOf(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM }),
      insDeposit(INSM, V, { market: PM, receipt: rk.publicKey, owner: O, percolatorProgram: P, sourceToken: fTok, amount: 2_000_000n })]);
    const coreW = await simulate(conn, O, [withdrawInsuranceV2(P, V, { market: PM, insuranceAuth: O, destToken: fTok, amount: 1n })]);
    const rCd = await simulate(conn, O, [mk(O, (d) => d.writeBigUInt64LE(INS_MAX_COOLDOWN_SLOTS + 1n, 2))]);
    const rRent = await simulate(conn, O, [mk(O, (d) => d.writeBigUInt64LE(INS_POOL_MIN_RENT_LAMPORTS - 1n, 10))]);
    const rBump = await simulate(conn, O, [mk(O, (d) => d.writeUInt8((d.readUInt8(1) + 255) % 256, 1))]);
    const rOk = await simulate(conn, O, [mk(O)]);
    ck.ok(a0 === null && !depEarly.ok && coreW.code === 102 && rCd.code === 103 && rRent.code === 103 && !rBump.ok && rOk.ok,
      `before InitPool (pool account does not exist): module Deposit simulates ${mname(depEarly)}, core WithdrawInsurance by the creator ${coreW.name}; InitPool with cooldown ${INS_MAX_COOLDOWN_SLOTS + 1n} simulates ${rCd.name}, with rentLamports ${INS_POOL_MIN_RENT_LAMPORTS - 1n} ${rRent.name}, with a wrong bump ${rBump.name}; the valid form simulates ${rOk.name}`);
    // griefing attempt: somebody pre-funds the PDA address (a 0-byte System account) before InitPool
    const pre = await rentOf(0);
    const sigT = await send("PM.prefund-pool-pda", [SystemProgram.transfer({ fromPubkey: O, toPubkey: POOL, lamports: pre })]);
    const a1 = await conn.getAccountInfo(POOL, "confirmed");
    // a STRANGER (not the market's creator) creates the pool and picks the immutable cooldown: the 7-day maximum
    const s0 = await conn.getBalance(liqKey.publicKey, "confirmed");
    const sigI = await send("PM.init-pool-by-stranger-max-cooldown", [insInitPool(INSM, { payer: liqKey.publicKey, market: PM, dex: DEX, quoteMint: MINT, percolatorProgram: P, cooldownSlots: INS_MAX_COOLDOWN_SLOTS })], [liqKey]);
    const a2 = await conn.getAccountInfo(POOL, "confirmed"), pl = parseInsPool(Buffer.from(a2!.data)), s1 = await conn.getBalance(liqKey.publicKey, "confirmed");
    ck.ok(!!a1 && a1.owner.equals(SystemProgram.programId) && a1.data.length === 0 && a1.lamports === pre && a2!.owner.equals(INSM) && a2!.data.length === INS_POOL_SIZE && BigInt(a2!.lamports) === INS_POOL_MIN_RENT_LAMPORTS && BigInt(s0 - s1) === INS_POOL_MIN_RENT_LAMPORTS - BigInt(pre)
      && pl.cooldownSlots === INS_MAX_COOLDOWN_SLOTS && pl.market.equals(PM) && pl.dex.equals(DEX) && pl.percolatorProgram.equals(P) && pl.quoteMint.equals(MINT) && pl.bump === im.bump && pl.totalShares === 0n,
      `pre-funded PDA (${a1?.lamports} lamports, System-owned, 0 B) did NOT block InitPool: a stranger (${liqKey.publicKey.toBase58()}) created the pool — ${INS_POOL_SIZE} B, owner = module, ${a2!.lamports} lamports (the payer topped up ${s0 - s1}), bound to market / dex / program / mint — and froze cooldownSlots = ${pl.cooldownSlots} (~7 days): InitPool is permissionless, the FIRST caller decides`);
    const again = await simulate(conn, O, [mk(O)]);
    const rk2 = Keypair.generate();
    const depWd = await simulate(conn, O, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rk2.publicKey, lamports: await rentOf(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM }),
      insDeposit(INSM, V, { market: PM, receipt: rk2.publicKey, owner: O, percolatorProgram: P, sourceToken: fTok, amount: 2_000_000n }),
      insWithdraw(INSM, V, { market: PM, receipt: rk2.publicKey, owner: O, percolatorProgram: P, destToken: fTok, burnShares: 1n })]);
    ck.ok(!again.ok && depWd.code === 505, `PM pool: a second InitPool (the creator trying to fix the cooldown) simulates ${again.name}; Deposit $2 + Withdraw in one transaction simulates ${mname(depWd)} at the Withdraw — every deposit to this market's insurance is locked for ${pl.cooldownSlots} slots, for good`);
    im.done = { depositBeforeInit: mname(depEarly), coreWithdrawByCreator: coreW.name, cooldownOverMax: rCd.name, rentBelowMin: rRent.name, wrongBump: rBump.name, prefundLamports: String(pre), poolLamports: String(a2!.lamports), strangerPaid: String(s0 - s1),
      cooldownSlots: pl.cooldownSlots.toString(), secondInit: again.name, depositThenWithdraw: mname(depWd), sigPrefund: sigT, sigInit: sigI }; save();
  }
  await cons("5 InitPool probes", { PM });

  // wallet path (insuranceAuth = a key): core op 8 / op 9, unchanged since ba9b7d8
  if (!im.wal) {
    const WAL = await newMarket("WAL", { ...OP_PARAMS, maxFrontBps: 10_000n, insuranceAuth: O });
    const AMT = 5_000_000n, b0 = await tokBal(fTok);
    await insDep("WAL.ins-deposit", WAL, AMT);
    const m1 = await market(WAL);
    const foreign = await simulate(conn, O, [withdrawInsuranceV2(P, V, { market: WAL, insuranceAuth: liqKey.publicKey, destToken: fTok, amount: 1n })]);
    const over = await simulate(conn, O, [withdrawInsuranceV2(P, V, { market: WAL, insuranceAuth: O, destToken: fTok, amount: m1.insurance + 1n })]);
    await insWd("WAL.ins-withdraw", WAL, AMT);
    const b1 = await tokBal(fTok), m2 = await market(WAL);
    ck.ok(m1.insuranceAuth?.equals(O) === true && m1.insurance === AMT && m2.insurance === 0n && b1 === b0 && foreign.code === 102 && over.code === 108,
      `WAL market (insuranceAuth = the funder WALLET): core DepositInsurance $${U(AMT)} and WithdrawInsurance $${U(AMT)} in the next transaction (no shares, no cooldown), wallet net ${b1 - b0}; another signer simulates ${foreign.name}, I + 1 atom simulates ${over.name}`);
    im.wal = { market: WAL.toBase58(), amount: AMT.toString(), net: (b1 - b0).toString(), sims: { foreignSigner: foreign.name, overI: over.name } }; save();
    await cons("5 wallet-path regression", { WAL });
  }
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
  // a round-5 deployment has four prize portfolios (userCross / vaultPortfolio are aliases of btcLong / btcShort)
  const r5Prizes: [string, PublicKey, Keypair][] = (["ethLong", "ethShort"] as const).filter((n) => mani.prizes[n]).map((n) => [n, new PublicKey(mani.prizes[n]), funder]);
  const owners: [string, PublicKey, Keypair][] = [["vaultPortfolio", vaultPfl, funder], ["userCross", taker, funder], ...r5Prizes, ["ammLp", LP, funder], ["liquidator.long", LIQ_LONG, liqKey], ["liquidator.short", LIQ_SHORT, liqKey],
    ["TST.maker", new PublicKey(smoke.tst.maker), funder], ["TST.victim", new PublicKey(smoke.tst.victim), victimKey], ["FRT.winner", new PublicKey(smoke.frt.winner), funder], ["FRT.loser", new PublicKey(smoke.frt.loser), loserKey],
    ["cross.X", X, xKey], ["cross.Y", Y, yKey], ["cross.CP", CP, funder],
    ...Object.entries((smoke.xw?.pfls ?? {}) as Record<string, string>).map(([n, k]) => [`XW.${n}`, new PublicKey(k), n === "X" ? namedKey("smoke-xw") : funder] as [string, PublicKey, Keypair]),
    ...Object.entries(smoke.po ?? {}).flatMap(([t, w]: [string, any]) => Object.entries((w.pfls ?? {}) as Record<string, string>).map(([n, k]) => [`${t}.${n}`, new PublicKey(k), n === "X" ? namedKey("smoke-xw") : funder] as [string, PublicKey, Keypair])),
    ...(smoke.buf?.W ? [["BUF.W", new PublicKey(smoke.buf.W), funder], ["BUF.A", new PublicKey(smoke.buf.A), loserKey], ["BUF.B", new PublicKey(smoke.buf.B), namedKey("smoke-fcp-short")]] as [string, PublicKey, Keypair][] : []),
    ...Object.entries(smoke.wd ?? {}).flatMap(([t, w]: [string, any]) => [...(w.longs as string[]).map((x, i) => [`${t}.long${i}`, new PublicKey(x), funder]), [`${t}.short1`, new PublicKey(w.s1), funder], [`${t}.short2`, new PublicKey(w.s2), namedKey("smoke-fcp-short")]] as [string, PublicKey, Keypair][])];
  for (let pass = 0; pass < 3; pass++) for (const [name, k] of owners) { const ixs = await realizeFlatLegs(conn, k, { percolator: P }); if (ixs.length) await send(`exit.realize.${name}${pass ? `-${pass}` : ""}`, ixs).catch((e) => say(`    realize ${name}: ${String((e as Error).message).slice(0, 120)}`)); }
  for (const [name, k, owner] of owners) {
    const p = await pfl(k);
    ck.ok(!p.legs.some((l) => l.side !== SIDE.FLAT) && p.totalLockedMm === 0n, `${name}: no open leg, no locked margin, capital $${U(p.capital)}`);
    if (p.capital > 0n) await send(`exit.withdraw.${name}`, [withdrawCollateral(P, V, { portfolio: k, owner: owner.publicKey, destToken: fTok, amount: p.capital })], owner === funder ? [] : [owner]);
  }
  // 4 insurance: every LP burns all its shares (module pools); a wallet insuranceAuth takes everything; reward pots whose recipient is the funder
  const all = smokeMarkets();
  for (const s of SYMS) (smoke.receipts ??= {})[recKey(MKT(s), LP1)] ??= mani.markets[s].insReceipt;
  for (const [n, k] of all) {
    const m = await market(k);
    for (const lp of [LP1, LP2]) if ((await lpShares(k, lp)) > 0n) await lpWithdraw(`exit.${n}.${lp.name}-withdraw`, k, lp);
    if (m.insurance > 0n && m.insuranceAuth?.equals(O)) await insWd(`exit.${n}.ins-withdraw`, k, m.insurance);
    if (m.rewardAccrued > 0n && m.rewardRecipient.equals(O)) await send(`exit.${n}.claim-reward`, [claimReward(P, V, { market: k, rewardAuth: O, destToken: fTok })]);
  }
  // a603814: a buffer whose bufferAuth is the funder comes back with op 25 (the BTC / ETH buffers of the deploy). In a pass of
  // its own: lpWithdraw measures the funder's token balance, which must not move in between
  for (const [n, k] of all) { const m = await market(k); if ((m.buffer ?? 0n) > 0n && m.bufferAuth?.equals(O)) { await send(`exit.${n}.withdraw-buffer`, [withdrawBuffer(P, V, { market: k, bufferAuth: O, destToken: fTok, amount: m.buffer! })]); say(`    ${n}: bufferAuth withdrew the buffer $${U(m.buffer!)}`); } }
  await sleep(2000);
  const d = parseDex((await acct(conn, DEX))!), spl = await tokBal(V.vault), b1 = await tokBal(fTok);
  const ms = await Promise.all(all.map(([, k]) => market(k)));
  const c = await conservation(conn, P, DEX);
  ck.ok(c.ok, `V == SPL == C + I + R + F + B ${c.line}`);
  ck.ok(d.totalCapital === 0n, `C == 0: every portfolio's collateral is withdrawn`);
  ck.ok(ms.every((m) => m.oiLong === 0n && m.oiShort === 0n && m.insFronted === 0n), "no open interest on any market, insFronted == 0 everywhere");
  const pot = ms.reduce((a, m) => a + m.rewardAccrued, 0n), insLeft = ms.reduce((a, m) => a + m.insurance, 0n), rLeft = ms.reduce((a, m) => a + m.realizedPool, 0n), bufLeft = ms.reduce((a, m) => a + (m.buffer ?? 0n), 0n);
  // what stays: reward pots (reward module only), insurance of pools whose LPs are all out (owned by the dead shares), dust
  const leftRows: string[] = []; let poolsOk = true, receiptShares = 0n;
  for (const [n, k] of all) {
    const m = await market(k);
    if (!m.insuranceAuth || m.insuranceAuth.equals(O)) { if (m.insurance > 0n) leftRows.push(`${n} ${m.insurance} atoms (${m.insuranceAuth ? "wallet" : "no insuranceAuth: donation"})`); continue; }
    const pb = await acct(conn, poolOf(k)), tot = pb && pb.length === INS_POOL_SIZE ? parseInsPool(pb).totalShares : 0n;
    for (const lp of [LP1, LP2]) receiptShares += await lpShares(k, lp);
    if (!(tot === 0n || tot === DEAD_INS_SHARES)) poolsOk = false;
    if (m.insurance > 0n) leftRows.push(`${n} $${U(m.insurance)} (pool totalShares ${tot})`);
  }
  ck.ok(spl === pot + insLeft + rLeft + bufLeft && (d.totalBuffer ?? 0n) === bufLeft && poolsOk && receiptShares === 0n && rLeft <= 10n,
    `vault after the exit: $${U(spl)} = reward pots ${pot} atoms (BTC / ETH: claimable only by the reward module) + insurance $${U(insLeft)} that no LP receipt can claim [${leftRows.join("; ")}] + residual dust ${rLeft} + buffers nobody can withdraw $${U(bufLeft)}; every LP receipt holds 0 shares, every used pool is down to its ${DEAD_INS_SHARES} dead shares`);
  const stranded = insLeft;
  say(`    funder USDC: ${U(b0)} -> ${U(b1)} (+$${U(b1 - b0)} returned by the exit; LP2 holds $${U(await tokBal(await lpToken(LP2)))} in its own account)`);
  smoke.exit = { vaultLeft: spl.toString(), buffersLeft: bufLeft.toString(), rewardPots: pot.toString(), strandedInsurance: stranded.toString(), residualDust: rLeft.toString(), at: new Date().toISOString(), conservation: c.line }; save();
}

(async () => {
  await assertDevnet(conn);
  say(`v2 (${V2.commit}) devnet smoke — ${EXIT ? "EXIT" : "RUN"} — program ${P.toBase58()} dex ${DEX.toBase58()} manifest ${path.relative(REPO, MANI_PATH)}`);
  if (EXIT) await exit(); else await run();
  say(`\nV2-SMOKE ${EXIT ? "EXIT" : "RUN"}: ${ck.pass} ok, ${ck.fails.length} failed`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.message ?? e)).slice(0, 900)); process.exit(1); });
