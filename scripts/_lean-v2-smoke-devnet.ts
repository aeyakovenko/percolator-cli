/** DEVNET ONLY. Smoke test of a percolator-lean v2.1 (87290e9) deployment made by `scripts/lean-v2-deploy.ts --devnet`,
 *  driven end to end through the dual-ABI client.
 *
 *    npx tsx scripts/_lean-v2-smoke-devnet.ts            phase RUN:
 *        0 programs == the 87290e9 build; DUAL-ABI read: the r4 (e3e534d) devnet mirror AND the v2 deployment are parsed
 *          by the same client in the same process, each with its own conservation identity
 *        1 real-Pyth cranks through the v2 oracle adapter (312 B cfg)
 *        2 one AMM trade (v2 OracleAmm ctx, 1,712 B): 100% of the trade fee -> the market's rewardAccrued (F), the
 *          market's insurance (I) does not move; V == SPL == C + I + R + F
 *        3 insurance: deposit into a fresh receipt on the market WITH open interest, wait the cooldown, withdraw it all
 *        4 removed ops answer 123; CreateMarket with minMm = 0 answers 103; CreateMarket with tradeFeeBps > 0 and NO
 *          rewardRecipient answers 103 (the old 81 B form and a zero recipient)
 *        5 S1(a) on an operator-oracle test market: a SOLVENT under-margined leg — Liquidate mode 0 simulates 103; the
 *          keeper (scripts/_lean-liquidator.ts --live --once, per-side takeover portfolios from the manifest) takes it
 *          over in mode 1, adl stays ADL_ONE
 *    npx tsx scripts/_lean-v2-smoke-devnet.ts --exit     phase EXIT: close every position, withdraw every insurance receipt
 *        and all collateral; what is left in the vault is exactly R + F (fee dust that belongs to the reward module)
 *
 *  Env: V2_MANIFEST (default lean-devnet/v2.1-87290e9/manifest-v2-devnet.json), R4_MIRROR_MANIFEST (default the r5 devnet
 *  mirror manifest), CAPTURE_FIXTURE=1 writes tests/lean/fixtures/v2-devnet.json (real v2 account bytes). */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  LEAN_ABI, V2_CODE, ORACLE_AMM_CODE, assertDevnet, maskSecrets, writeSecretFile, manifestAbi, PORTFOLIO_SIZE, INS_RECEIPT_SIZE, ADL_ONE, SIDE, TRADE_MODE, IX, ADAPTER_IX, ORACLE_AMM_IX,
  createMarketV2, updateOracle, initPortfolio, depositCollateral, withdrawCollateral, depositInsurance, withdrawInsurance, trade, liquidate, claimReward, withLegRefresh, oracleAmmTradeFresh, realizeFlatLegs,
  deriveDexVault, deriveOracleAuth, parseDex, parseMarket, parsePortfolio, parseOracleAmmCtx, parseAdapterConfig, parseInsReceipt, insWithdrawReadyAt, clampPush, checkDexInvariants,
  marketState, portfolioState, evaluatePortfolio, decideLiquidation, DEFAULT_LIQUIDATOR_POLICY, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, Checks, conservation, programCodeHash, sleep } from "./_r4-eth-lib.js";
import { pythCranker, simulate } from "./_r5-lib.js";
import { TransactionInstruction as TxIx } from "@solana/web3.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXIT = process.argv.includes("--exit");
const MANI_PATH = process.env.V2_MANIFEST ?? `${REPO}/lean-devnet/v2.1-87290e9/manifest-v2-devnet.json`;
const R4_PATH = process.env.R4_MIRROR_MANIFEST ?? `${REPO}/lean-devnet/upgrade-proof/r5-fronting/manifest-r5-devnet.json`;
const KEY_DIR = process.env.V2_DEVNET_KEY_DIR ?? `${HOME}/.config/solana/lean-v2.1-devnet`;
const mani = readManifest(MANI_PATH);
if (manifestAbi(mani) !== "v2" || !String(mani.cluster).startsWith("devnet")) throw new Error(`${MANI_PATH} is not a devnet v2 manifest`);
const rpcUrl = process.env.SOLANA_RPC_URL ?? `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = makeConn(rpcUrl);
const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const liqKey = loadKp(`${KEY_DIR}/liquidator.json`);
const V2 = LEAN_ABI.v2;
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), RM = new PublicKey(mani.rewardModule), AMM = new PublicKey(mani.oracleAmmMatcher);
const DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc), CTX = new PublicKey(mani.ammVault.ctx), LP = new PublicKey(mani.prizes.ammLp);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const SYMS = ["BTC", "ETH"] as const;
const MKT = (s: string) => new PublicKey(mani.markets[s].market);
const ck = new Checks();
const say = (l: string) => console.log(maskSecrets(l));
const smoke: any = (mani.smoke ??= { signatures: {} });
const save = () => writeManifest(MANI_PATH, mani);
async function send(label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 600_000): Promise<string> {
  await assertDevnet(conn);
  const s = await sendTx(conn, funder, ixs, signers, cu);
  smoke.signatures[label] = s; save();
  say(`    tx ${label}: ${s}`);
  return s;
}
const market = async (k: PublicKey) => parseMarket((await acct(conn, k))!);
const pfl = async (k: PublicKey) => parsePortfolio((await acct(conn, k))!);
const tokBal = async (k: PublicKey) => conn.getTokenAccountBalance(k, "confirmed").then((b) => BigInt(b.value.amount)).catch(() => 0n);
const namedKey = (name: string) => { const p = `${KEY_DIR}/${name}.json`; if (fs.existsSync(p)) return loadKp(p); const kp = Keypair.generate(); writeSecretFile(p, JSON.stringify(Array.from(kp.secretKey))); return kp; };
const cranker = (s: string) => pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(mani.markets[s].adapterCfg), percolator: P, market: MKT(s), feedId: mani.pythOracle.markets[s].feedId, symbol: s,
  shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "v2s", log: () => undefined });
async function cons(label: string) { const c = await conservation(conn, P, DEX); ck.ok(c.ok, `${label}: V == SPL == C + I + R + F ${c.line}`); return c; }
async function newPortfolio(label: string, owner: Keypair, amount: bigint): Promise<PublicKey> {
  const kp = Keypair.generate();
  await send(`pfl.${label}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
    initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: owner.publicKey }), depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount })], [kp, owner]);
  return kp.publicKey;
}
/** operator-oracle market: walk the mark to `target` (one clamped UpdateOracle per slot) */
async function walk(mkt: PublicKey, target: bigint) {
  for (let i = 0; i < 90; i++) {
    const m = await market(mkt);
    if (m.markPrice === target) return m;
    const slot = BigInt(await conn.getSlot("confirmed"));
    const dt = slot > m.lastOracleSlot ? slot - m.lastOracleSlot : 1n;
    const px = clampPush(m.markPrice, target, m.maxMoveBps, dt);
    await sendTx(conn, funder, [updateOracle(P, { market: mkt, oracleAuth: O, price: px })], [], 200_000);
    await sleep(900);
  }
  throw new Error("walk: the mark did not reach the target");
}

async function run() {
  say("\n[0 programs, dual-ABI read]");
  for (const [name, id] of [["percolator", P], ["oracle_adapter", ADP], ["reward_module", RM], ["oracle_amm_matcher", AMM]] as const) {
    const h = await programCodeHash(conn, id, V2_CODE[name].len);
    ck.ok(!!h && h.sha256 === V2_CODE[name].sha256 && h.restZero, `${name} ${id.toBase58()}: on-chain sha256 ${h?.sha256.slice(0, 16)}… == 87290e9 build`);
  }
  ck.ok(ORACLE_AMM_CODE["87290e9"].sha256 === V2_CODE.oracle_amm_matcher.sha256, "client OracleAmm revision table knows the v2 matcher (87290e9)");
  { // the r4 mirror on devnet (e3e534d programs, fronting markets) read by the SAME client, next to the v2 deployment
    const r4 = readManifest(R4_PATH), P4 = new PublicKey(r4.percolator), D4 = new PublicKey(r4.dex);
    ck.ok(manifestAbi(r4) === "r4", `r4 mirror manifest ${path.basename(R4_PATH)}: no abi stamp -> "r4"`);
    const d4 = parseDex((await acct(conn, D4))!), c4 = await conservation(conn, P4, D4);
    ck.ok(d4.abi === "r4" && c4.ok, `r4 mirror DEX ${D4.toBase58()} (208 B, abi r4): V == SPL == C + I + R + S + F ${c4.line}`);
    for (const s of SYMS) {
      const m4 = parseMarket((await acct(conn, new PublicKey(r4.markets[s].market)))!), a4 = parseAdapterConfig((await acct(conn, new PublicKey(r4.pythOracle.markets[s].adapterCfg)))!);
      ck.ok(m4.abi === "r4" && m4.dex.equals(D4) && m4.oracleAuth.toBase58() === r4.markets[s].oracleAuth && m4.rewardRecipient.toBase58() === r4.markets[s].rewAuth && m4.maxFrontBps === BigInt(r4.markets[s].maxFrontBps) && m4.tradeFeeBps === 2n
        && a4.abi === "r4" && a4.market.toBase58() === r4.markets[s].market,
        `r4 mirror ${s} market (416 B): dex / oracleAuth / rewardRecipient == manifest, maxFrontBps ${m4.maxFrontBps}, insFronted $${U(m4.insFronted)}, insurance $${U(m4.insurance)}; adapter cfg 352 B bound to it`);
    }
    const x4 = parseOracleAmmCtx((await acct(conn, new PublicKey(r4.ammVault.ctx)))!);
    ck.ok(x4.abi === "r4" && x4.layout === "b8208ca" && x4.percolatorProgram!.equals(P4) && x4.baseSpreadBps === BigInt(r4.ammVault.baseSpreadBps), `r4 mirror OracleAmm ctx (1,744 B, b8208ca): pinned program and spreads == manifest`);
    const d2 = parseDex((await acct(conn, DEX))!);
    ck.ok(d2.abi === "v2" && d2.totalSurplus === 0n && d2.quoteMint.equals(MINT), `v2 DEX ${DEX.toBase58()} (128 B, abi v2) parsed in the same process`);
  }
  await cons("start");

  say("\n[1 real-Pyth cranks through the v2 adapter]");
  for (const s of SYMS) {
    const before = await market(MKT(s)), r = await cranker(s).crank();
    ck.ok(r.market.lastOracleSlot > before.lastOracleSlot && r.market.abi === "v2", `${s}: adapter crank moved lastOracleSlot ${before.lastOracleSlot} -> ${r.market.lastOracleSlot}, mark $${U(r.market.markPrice)} (Pyth $${U(r.feedPrice)})${r.capped ? " [clamped]" : ""}`);
    if (r.sig) { smoke.signatures[`${s}.pyth-crank`] = r.sig; save(); }
  }

  say("\n[2 AMM trade: 100% of the fee -> the reward pot]");
  const taker = new PublicKey(mani.prizes.userCross), QTY = 200n;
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
    await sleep(1500);
    const m1 = await market(MKT("BTC")), d1 = parseDex((await acct(conn, DEX))!);
    const dI = m1.insurance - m0.insurance, dF = m1.rewardAccrued - m0.rewardAccrued, fee = dF;
    // the fee the program charges: ceil(notional x tradeFeeBps / 1e4) per side, from the fill event price is not needed —
    // capital left the two portfolios' C bucket by exactly what entered F (conservation is checked right after)
    const dC = d0.totalCapital - d1.totalCapital;
    ck.ok(m1.oiLong === m0.oiLong + QTY && m1.oiShort === m1.oiLong, `BTC: taker bought ${QTY} from the AMM LP (oi ${m0.oiLong} -> ${m1.oiLong}), ${sig.slice(0, 12)}…`);
    ck.ok(fee > 0n && dI === 0n && m1.rewardBps === 10_000n, `fee routing: trade fee ${fee} atoms -> rewardAccrued +${dF} (100%); market insurance unchanged (${m0.insurance} -> ${m1.insurance}); nothing to the DEX`);
    ck.ok(d1.totalRewards - d0.totalRewards === dF && d1.totalInsurance === d0.totalInsurance && dC === fee && d1.totalResidual === d0.totalResidual && d1.vaultBalance === d0.vaultBalance,
      `Dex totals: F +${d1.totalRewards - d0.totalRewards}, I +${d1.totalInsurance - d0.totalInsurance}, C -${dC}, R +${d1.totalResidual - d0.totalResidual}, V unchanged (the fee moved C -> F only)`);
    smoke.ammTrade = { qty: QTY.toString(), fee: fee.toString(), toReward: dF.toString(), toInsurance: dI.toString(), sig };
    save();
  }
  await cons("after the AMM trade");

  if (process.env.CAPTURE_FIXTURE === "1") { // real v2 account bytes + facts known independently of the client's offset table
    const [d, m, a, c, pT, vb] = [await acct(conn, DEX), await acct(conn, MKT("BTC")), await acct(conn, new PublicKey(mani.markets.BTC.adapterCfg)), await acct(conn, CTX), await acct(conn, taker), await tokBal(V.vault)];
    fs.writeFileSync(`${REPO}/tests/lean/fixtures/v2-devnet.json`, JSON.stringify({
      source: `devnet ${P.toBase58()} (percolator-lean 87290e9), captured by scripts/_lean-v2-smoke-devnet.ts after one AMM trade`,
      accounts: { dex: d!.toString("hex"), market: m!.toString("hex"), adapterCfg: a!.toString("hex"), oracleAmmCtx: c!.toString("hex"), portfolio: pT!.toString("hex") },
      known: { dex: DEX.toBase58(), quoteMint: MINT.toBase58(), vault: V.vault.toBase58(), splVaultBalance: vb.toString(), market: MKT("BTC").toBase58(), marketId: mani.markets.BTC.marketId, oracleAuth: deriveOracleAuth(ADP, new PublicKey(mani.markets.BTC.adapterCfg))[0].toBase58(),
        rewAuth: mani.markets.BTC.rewAuth, percolator: P.toBase58(), pythFeed: mani.pythOracle.markets.BTC.priceFeedAccount, pythFeedId: mani.pythOracle.markets.BTC.feedId, marketIds: SYMS.map((s) => mani.markets[s].marketId),
        takerQty: QTY.toString(), insuranceDeposited: "20000000", feeToInsurance: smoke.ammTrade.toInsurance, feeToReward: smoke.ammTrade.toReward, minMm: "1000000", fundingCfg: mani.fundingCfg.packed },
    }, null, 1) + "\n");
    say("    captured tests/lean/fixtures/v2-devnet.json");
  }

  say("\n[3 insurance deposit + withdraw on the market WITH open interest]");
  if (!smoke.insRoundTrip) {
    const kp = Keypair.generate(), AMT = 5_000_000n, b0 = await tokBal(fTok);
    await send("BTC.ins-deposit", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(INS_RECEIPT_SIZE), space: INS_RECEIPT_SIZE, programId: P }),
      depositInsurance(P, V, { market: MKT("BTC"), receipt: kp.publicKey, lp: O, sourceToken: fTok, amount: AMT })], [kp]);
    const rc = parseInsReceipt((await acct(conn, kp.publicKey))!);
    const early = await simulate(conn, O, [withdrawInsurance(P, V, { market: MKT("BTC"), receipt: kp.publicKey, lp: O, destToken: fTok, burnShares: rc.shares })]);
    ck.ok(!early.ok, `withdraw inside the cooldown simulates ${early.name} (anti-JIT cooldown, market has OI)`);
    for (let i = 0; i < 120 && !insWithdrawReadyAt(rc, await conn.getSlot("confirmed")).ready; i++) await sleep(2000);
    await cranker("BTC").crank();
    const m = await market(MKT("BTC"));
    await send("BTC.ins-withdraw", [withdrawInsurance(P, V, { market: MKT("BTC"), receipt: kp.publicKey, lp: O, destToken: fTok, burnShares: rc.shares })]);
    await sleep(1500);
    const b1 = await tokBal(fTok);
    ck.ok(m.adlLong === ADL_ONE && m.adlShort === ADL_ONE && b0 - b1 <= 1n && b0 - b1 >= 0n, `deposited $${U(AMT)} (${rc.shares} shares), withdrew after the cooldown with adl == ADL_ONE: wallet net ${b1 - b0} atom(s) (share rounding only)`);
    smoke.insRoundTrip = { amount: AMT.toString(), net: (b1 - b0).toString() }; save();
  }
  await cons("after the insurance round trip");

  say("\n[4 removed ops -> 123, minMm = 0 -> 103, tradeFeeBps > 0 without rewardRecipient -> 103]");
  {
    const dead: [string, TransactionInstruction][] = [
      [`core ${IX.UpdateCreateFee} UpdateCreateFee`, new TxIx({ programId: P, keys: [{ pubkey: DEX, isSigner: false, isWritable: true }, { pubkey: O, isSigner: true, isWritable: false }], data: Buffer.from([IX.UpdateCreateFee, 0, 0, 0, 0, 0, 0, 0, 0]) })],
      [`core ${IX.UpdateMarketAuth} UpdateMarketAuth`, new TxIx({ programId: P, keys: [{ pubkey: MKT("BTC"), isSigner: false, isWritable: true }, { pubkey: O, isSigner: true, isWritable: false }], data: Buffer.from([IX.UpdateMarketAuth, 1]) })],
      [`core ${IX.SweepSurplus} SweepSurplus`, new TxIx({ programId: P, keys: [{ pubkey: DEX, isSigner: false, isWritable: true }, { pubkey: O, isSigner: true, isWritable: false }], data: Buffer.from([IX.SweepSurplus, 0, 0, 0, 0, 0, 0, 0, 0]) })],
      [`adapter ${ADAPTER_IX.InitEwma} InitEwma`, new TxIx({ programId: ADP, keys: [{ pubkey: new PublicKey(mani.markets.BTC.adapterCfg), isSigner: false, isWritable: true }, { pubkey: O, isSigner: true, isWritable: false }], data: Buffer.from([ADAPTER_IX.InitEwma]) })],
      [`oracleAmm ${ORACLE_AMM_IX.Update} UpdateOracleAmm`, new TxIx({ programId: AMM, keys: [{ pubkey: CTX, isSigner: false, isWritable: true }, { pubkey: O, isSigner: true, isWritable: false }], data: Buffer.from([ORACLE_AMM_IX.Update]) })],
      [`oracleAmm ${ORACLE_AMM_IX.BurnOwner} BurnAmmOwner`, new TxIx({ programId: AMM, keys: [{ pubkey: CTX, isSigner: false, isWritable: true }, { pubkey: O, isSigner: true, isWritable: false }], data: Buffer.from([ORACLE_AMM_IX.BurnOwner]) })],
    ];
    for (const [name, ix] of dead) { const r = await simulate(conn, O, [ix]); ck.ok(r.code === V2.caps.deadOpError, `${name}: simulates ${r.name} (removed on v2)`); }
    // minMm = 0: hand-built data (createMarketV2 refuses to build it)
    const mk0 = Keypair.generate(), good = createMarketV2(P, { dex: DEX, market: mk0.publicKey, mint: MINT, oracleAuth: O, creator: O,
      params: { initPrice: 100_000_000n, imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n, maxOi: 1_000_000_000_000n, exitWindow: 10n, maxStaleness: 9000n, minMm: 1n, rewardRecipient: O } });
    const bad = Buffer.from(good.data); bad.writeBigUInt64LE(0n, 73);
    const mkAcc = SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mk0.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(V2.sizes.market), space: V2.sizes.market, programId: P });
    const r0 = await simulate(conn, O, [mkAcc, new TxIx({ programId: P, keys: good.keys, data: bad })]);
    ck.ok(r0.code === 103, `CreateMarket with minMm = 0: simulates ${r0.name}`);
    // 87290e9: tradeFeeBps > 0 needs a non-zero rewardRecipient — the 81 B form (no recipient) and a zero recipient both fail,
    // the same data with tradeFeeBps = 0 is accepted (simulation only: nothing is created)
    ck.ok(good.data.length === 113, `createMarketV2 data with a recipient and funding off: ${good.data.length} B`);
    const short = Buffer.from(good.data.subarray(0, 81)), zeroRec = Buffer.from(good.data); zeroRec.fill(0, 81, 113);
    const free = Buffer.from(short); free.writeBigUInt64LE(0n, 33);
    const sim = async (d: Buffer) => simulate(conn, O, [mkAcc, new TxIx({ programId: P, keys: good.keys, data: d })]);
    const [rS, rZ, rF, rG] = [await sim(short), await sim(zeroRec), await sim(free), await sim(Buffer.from(good.data))];
    ck.ok(rS.code === 103 && rZ.code === 103, `CreateMarket with tradeFeeBps 2 and no rewardRecipient: 81 B form simulates ${rS.name}, zero recipient simulates ${rZ.name}`);
    ck.ok(rF.ok && rG.ok, `controls: the 81 B form with tradeFeeBps 0 simulates ${rF.name}, the 113 B form with a recipient simulates ${rG.name}`);
    { let t = false; try { createMarketV2(P, { dex: DEX, market: mk0.publicKey, mint: MINT, oracleAuth: O, creator: O, params: { initPrice: 100_000_000n, imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n, maxOi: 1n, exitWindow: 10n, maxStaleness: 9000n, minMm: 1n } }); } catch { t = true; }
      ck.ok(t, "client builder createMarketV2 refuses tradeFeeBps > 0 without a rewardRecipient before anything is sent"); }
    let threw = false; try { createMarketV2(P, { dex: DEX, market: mk0.publicKey, mint: MINT, oracleAuth: O, creator: O, params: { initPrice: 1n, imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n, maxOi: 1n, exitWindow: 10n, maxStaleness: 9000n, minMm: 0n } }); } catch { threw = true; }
    ck.ok(threw, "client builder createMarketV2 refuses minMm = 0 before anything is sent");
  }

  say("\n[5 S1(a): solvent under-margined leg — mode 0 rejected (103), mode-1 takeover by the liquidator keeper]");
  if (!smoke.tst?.market) {
    const mKp = Keypair.generate();
    await send("TST.market", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mKp.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(V2.sizes.market), space: V2.sizes.market, programId: P }),
      createMarketV2(P, { dex: DEX, market: mKp.publicKey, mint: MINT, oracleAuth: O, creator: O,
        params: { initPrice: 100_000_000n, imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n, maxOi: 1_000_000_000_000n, exitWindow: 10n, maxStaleness: 9000n, minMm: 1_000_000n, rewardRecipient: O } })], [mKp]);
    smoke.tst = { market: mKp.publicKey.toBase58(), note: "operator-oracle test market (oracleAuth = rewardRecipient = funder), 113 B CreateMarket form, funding off" }; save();
  }
  const TST = new PublicKey(smoke.tst.market);
  const victimKey = namedKey("smoke-victim");
  if (!smoke.tst.victim) { smoke.tst.victim = (await newPortfolio("TST.victim", victimKey, 10_100_000n)).toBase58(); save(); }
  if (!smoke.tst.maker) { smoke.tst.maker = (await newPortfolio("TST.maker", funder, 30_000_000n)).toBase58(); save(); }
  const victim = new PublicKey(smoke.tst.victim), maker = new PublicKey(smoke.tst.maker), TQ = 1_000_000n;
  if (!smoke.tst.opened) {
    await walk(TST, 100_000_000n);
    await send("TST.open", (await withLegRefresh(conn, [trade(P, { dex: DEX, market: TST, longPortfolio: victim, longOwner: victimKey.publicKey, shortPortfolio: maker, shortOwner: O, mode: TRADE_MODE.OPEN, qty: TQ })], { percolator: P })).instructions, [victimKey]);
    smoke.tst.opened = true; save();
  }
  if (!smoke.tst.liquidated) {
    const mW = await walk(TST, 94_900_000n);
    say(`    TST mark walked to $${U(mW.markPrice)} (victim long ${TQ} from $100, deposited $10.10)`);
    // (a) client simulation: takeover-only
    const slot = BigInt(await conn.getSlot("confirmed")) + 1n;
    const ms = new Map([[TST.toBase58(), marketState(TST, (await acct(conn, TST))!)]]);
    const ev = evaluatePortfolio(portfolioState(victim, (await acct(conn, victim))!), ms, slot)[0];
    const dec = decideLiquidation(ev, ms.get(TST.toBase58())!, { ...DEFAULT_LIQUIDATOR_POLICY, takeover: true });
    const decNo = decideLiquidation(ev, ms.get(TST.toBase58())!, { ...DEFAULT_LIQUIDATOR_POLICY, takeover: false });
    ck.ok(ev.liq.liquidatable && ev.liq.settle.shortfall === 0n && ev.takeoverOnly === true && dec.action === "liquidate" && dec.mode === 1 && decNo.action === "skip" && decNo.reason === "no-takeover",
      `client: leg is SOLVENT and under-margined (eq $${U(ev.liq.eq)} < MM $${U(ev.liq.mm)}, shortfall 0) -> takeover only; decision ${dec.action} mode ${dec.mode} (without a takeover portfolio: ${decNo.action} [${decNo.reason}])`);
    // (b) the program: mode 0 on the solvent leg -> 103
    const r0 = await simulate(conn, O, [liquidate(P, V, { market: TST, portfolio: victim, liquidatorToken: fTok, mode: 0, reqQty: 0n })]);
    ck.ok(r0.code === 103, `program: Liquidate mode 0 on the solvent leg simulates ${r0.name} (the dust-pin path is closed)`);
    // (c) the keeper, live, one tick
    const smokeMani = `${path.dirname(MANI_PATH)}/proof/manifest-v2-devnet-liquidator.json`;
    fs.mkdirSync(path.dirname(smokeMani), { recursive: true });
    writeManifest(smokeMani, { ...mani, markets: { ...mani.markets, TST: { market: TST.toBase58() } }, smoke: undefined, signatures: undefined });
    const m0 = await market(TST), tmp = fs.mkdtempSync("/tmp/lean-v2-smoke-");
    const out = spawnSync("npx", ["tsx", `${REPO}/scripts/_lean-liquidator.ts`, "--live", "--once"], { encoding: "utf8", cwd: REPO, maxBuffer: 1 << 24,
      env: { ...process.env, LEAN_MANIFEST: smokeMani, LEAN_RPC_URL: rpcUrl, LEAN_SYMBOLS: "TST", LIQUIDATOR_KEYPAIR: `${KEY_DIR}/liquidator.json`, BUDGET_DIR: `${tmp}/budget`, LOCK_FILE: `${tmp}/lock`, HEALTH_FILE: `${tmp}/health.json`, REFRESH_MIN_LOSS_USD: "1000000" } });
    const klog = maskSecrets(`${out.stdout ?? ""}${out.stderr ?? ""}`).split("\n").filter((l) => l && !/npm warn/.test(l));
    fs.writeFileSync(`${path.dirname(MANI_PATH)}/proof/3-liquidator-keeper-once.txt`, klog.join("\n") + "\n");
    for (const l of klog.filter((x) => /liquidator LIVE|policy:|LIQUIDATED|FAILED|ALARM|stats:/.test(x))) say(`    keeper| ${l.slice(0, 420)}`);
    await sleep(2000);
    const m1 = await market(TST), vP = await pfl(victim), lL = await pfl(new PublicKey(mani.liquidator.portfolios.long));
    const liqSig = /LIQUIDATED mode 1 .*\| ([1-9A-HJ-NP-Za-km-z]{80,90})\s*$/m.exec(klog.join("\n"))?.[1] ?? /LIQUIDATED mode 1[^\n]*?([1-9A-HJ-NP-Za-km-z]{86,88})/.exec(klog.join("\n"))?.[1];
    ck.ok(out.status === 0 && /LIQUIDATED mode 1/.test(klog.join("\n")), `keeper exit ${out.status}: LIQUIDATED mode 1${liqSig ? ` (${liqSig})` : ""}`);
    ck.ok(!vP.legs.some((l) => l.side !== SIDE.FLAT) && lL.legs.some((l) => l.market.equals(TST) && l.side === SIDE.LONG && l.rawBasis === TQ), `victim leg is flat; the liquidator's LONG-side portfolio now holds long ${TQ} on TST`);
    ck.ok(m1.adlLong === ADL_ONE && m1.adlShort === ADL_ONE && m1.oiLong === m0.oiLong && m1.rawBasisLong === m0.rawBasisLong && m1.deficitMode === 0, `TST market untouched by the takeover: adl ${m1.adlLong}/${m1.adlShort}, oi ${m1.oiLong}/${m1.oiShort}, rawBasis ${m1.rawBasisLong}/${m1.rawBasisShort}, deficitMode 0`);
    smoke.tst.liquidated = { sig: liqSig ?? null, victimCapitalLeft: (vP.capital + vP.totalLockedMm).toString() }; save();
  }
  await cons("after the takeover");
  { const d = parseDex((await acct(conn, DEX))!); const ms = [await market(MKT("BTC")), await market(MKT("ETH")), await market(TST)];
    const r = checkDexInvariants(d, await tokBal(V.vault), ms, []); const only = r.problems.filter((p) => !/Σ\(capital\+lockedMm\)/.test(p));
    ck.ok(only.length === 0, `checkDexInvariants (v2: V = C + I + R + F, ΣI, ΣR, ΣF over all three markets)${only.length ? `: ${only.join("; ")}` : ""}`); }
}

async function exit() {
  say("\n[EXIT: close every position, withdraw all insurance and collateral]");
  const b0 = await tokBal(fTok);
  const TST = smoke.tst?.market ? new PublicKey(smoke.tst.market) : null;
  const liqLong = new PublicKey(mani.liquidator.portfolios.long), liqShort = new PublicKey(mani.liquidator.portfolios.short);
  const victimKey = fs.existsSync(`${KEY_DIR}/smoke-victim.json`) ? loadKp(`${KEY_DIR}/smoke-victim.json`) : null;
  // 1 the AMM position
  const taker = new PublicKey(mani.prizes.userCross);
  for (let i = 0; i < 5; i++) {
    const leg = (await pfl(taker)).legs.find((l) => l.market.equals(MKT("BTC")) && l.side !== SIDE.FLAT && l.rawBasis > 0n);
    if (!leg) break;
    try {
      await cranker("BTC").crank();
      await send(`exit.BTC.amm-close${i ? `-${i}` : ""}`, await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: taker, taker: O, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MKT("BTC"), mode: TRADE_MODE.NETTED, takerIsLong: leg.side !== SIDE.LONG, maxQty: leg.rawBasis } }));
    } catch (e) { say(`    retry AMM close (${String((e as Error).message).slice(0, 120)})`); await sleep(2000); }
  }
  // 2 the test market: liquidator long vs maker short (bilateral close, both owners sign)
  if (TST) {
    const maker = new PublicKey(smoke.tst.maker);
    const leg = (await pfl(liqLong)).legs.find((l) => l.market.equals(TST) && l.side === SIDE.LONG && l.rawBasis > 0n);
    if (leg) {
      const m = await market(TST);
      await sendTx(conn, funder, [updateOracle(P, { market: TST, oracleAuth: O, price: m.markPrice })], [], 200_000).catch(() => undefined);   // keep the operator oracle fresh
      await send("exit.TST.close", (await withLegRefresh(conn, [trade(P, { dex: DEX, market: TST, longPortfolio: liqLong, longOwner: liqKey.publicKey, shortPortfolio: maker, shortOwner: O, mode: TRADE_MODE.CLOSE, qty: leg.rawBasis })], { percolator: P })).instructions, [liqKey]);
    }
  }
  // 3 realize flat legs, then withdraw every portfolio's capital
  const owners: [string, PublicKey, Keypair][] = [["vaultPortfolio", new PublicKey(mani.prizes.vaultPortfolio), funder], ["userCross", taker, funder], ["ammLp", LP, funder], ["liquidator.long", liqLong, liqKey], ["liquidator.short", liqShort, liqKey]];
  if (TST) { owners.push(["TST.maker", new PublicKey(smoke.tst.maker), funder]); if (victimKey && smoke.tst.victim) owners.push(["TST.victim", new PublicKey(smoke.tst.victim), victimKey]); }
  for (let pass = 0; pass < 3; pass++) for (const [name, k] of owners) { const ixs = await realizeFlatLegs(conn, k, { percolator: P }); if (ixs.length) await send(`exit.realize.${name}${pass ? `-${pass}` : ""}`, ixs); }
  for (const [name, k, owner] of owners) {
    const p = await pfl(k);
    ck.ok(!p.legs.some((l) => l.side !== SIDE.FLAT) && p.totalLockedMm === 0n, `${name}: no open leg, no locked margin, capital $${U(p.capital)}`);
    if (p.capital > 0n) await send(`exit.withdraw.${name}`, [withdrawCollateral(P, V, { portfolio: k, owner: owner.publicKey, destToken: fTok, amount: p.capital })], owner === funder ? [] : [owner]);
  }
  // 4 insurance receipts (cooldown long over) + the test market's reward pot (its recipient is the funder)
  for (const s of SYMS) {
    const rk = new PublicKey(mani.markets[s].insReceipt), rc = parseInsReceipt((await acct(conn, rk))!);
    if (rc.shares > 0n) { await cranker(s).crank(); await send(`exit.${s}.ins-withdraw`, [withdrawInsurance(P, V, { market: MKT(s), receipt: rk, lp: O, destToken: fTok, burnShares: rc.shares })]); }
  }
  if (TST) { const m = await market(TST); if (m.rewardAccrued > 0n) await send("exit.TST.claim-reward", [claimReward(P, V, { market: TST, rewardAuth: O, destToken: fTok })]); }
  // At 87290e9 no trade fee reaches insurance, so a market WITHOUT any insurance LP (the test market) normally has
  // insurance 0 here. Kept for the remaining source of LP-less insurance (realized-pool dust on a market without a
  // rewardRecipient): it has no owner until somebody becomes an LP (or the market is resolved).
  if (TST) {
    const m = await market(TST);
    if (m.insurance > 0n && m.totalInsShares === 0n) {
      smoke.exit ??= {}; smoke.exit.orphanInsurance = { market: "TST", atoms: m.insurance.toString(), note: "insurance on a market with no insurance LP" }; save();
      const kp = Keypair.generate(), t0 = await tokBal(fTok);
      await send("exit.TST.ins-deposit", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(INS_RECEIPT_SIZE), space: INS_RECEIPT_SIZE, programId: P }),
        depositInsurance(P, V, { market: TST, receipt: kp.publicKey, lp: O, sourceToken: fTok, amount: 1_000_000n })], [kp]);
      const rc = parseInsReceipt((await acct(conn, kp.publicKey))!);
      await sendTx(conn, funder, [updateOracle(P, { market: TST, oracleAuth: O, price: m.markPrice })], [], 200_000).catch(() => undefined);
      await send("exit.TST.ins-withdraw", [withdrawInsurance(P, V, { market: TST, receipt: kp.publicKey, lp: O, destToken: fTok, burnShares: rc.shares })]);
      await sleep(1500);
      const t1 = await tokBal(fTok), mA = await market(TST);
      ck.note(`TST had $${U(m.insurance)} in insurance with NO insurance LP (orphan until an LP exists or the market resolves): a first LP deposit of $1 + full withdrawal moved wallet by ${t1 - t0} atoms, TST insurance now ${mA.insurance}`);
      smoke.exit.orphanInsurance.afterFirstLp = { walletDelta: (t1 - t0).toString(), insuranceLeft: mA.insurance.toString() }; save();
    }
  }
  await sleep(2000);
  const d = parseDex((await acct(conn, DEX))!), spl = await tokBal(V.vault), b1 = await tokBal(fTok);
  const ms = [await market(MKT("BTC")), await market(MKT("ETH")), ...(TST ? [await market(TST)] : [])];
  const c = await conservation(conn, P, DEX);
  ck.ok(c.ok, `V == SPL == C + I + R + F ${c.line}`);
  ck.ok(d.totalCapital === 0n, `C == 0: every portfolio's collateral is withdrawn`);
  ck.ok(ms.every((m) => m.oiLong === 0n && m.oiShort === 0n && m.rawBasisLong === 0n && m.rawBasisShort === 0n && m.adlLong === ADL_ONE && m.adlShort === ADL_ONE), "no open interest on any market, adl == ADL_ONE");
  const pot = ms.reduce((a, m) => a + m.rewardAccrued, 0n), insLeft = ms.reduce((a, m) => a + m.insurance, 0n), rLeft = ms.reduce((a, m) => a + m.realizedPool, 0n);
  const orphan = TST ? (await market(TST)).insurance : 0n;
  ck.ok(spl === pot + insLeft + rLeft && insLeft - orphan + rLeft <= 10n, `vault after the exit: $${U(spl)} = reward pots F ${pot} (BTC/ETH: claimable only by the reward module, below its 1 USDC minimum batch) + LP-less test-market insurance ${orphan} + insurance dust ${insLeft - orphan} + residual dust ${rLeft} atoms — nothing of ours is left behind`);
  say(`    funder USDC: ${U(b0)} -> ${U(b1)} (+$${U(b1 - b0)} returned by the exit)`);
  smoke.exit = { ...(smoke.exit ?? {}), vaultLeft: spl.toString(), rewardPots: pot.toString(), insuranceDust: insLeft.toString(), residualDust: rLeft.toString(), at: new Date().toISOString(), conservation: c.line }; save();
}

(async () => {
  await assertDevnet(conn);
  say(`v2 (87290e9) devnet smoke — ${EXIT ? "EXIT" : "RUN"} — program ${P.toBase58()} dex ${DEX.toBase58()} manifest ${path.relative(REPO, MANI_PATH)}`);
  if (EXIT) await exit(); else await run();
  say(`\nV2-SMOKE ${EXIT ? "EXIT" : "RUN"}: ${ck.pass} ok, ${ck.fails.length} failed`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.message ?? e)).slice(0, 900)); process.exit(1); });
