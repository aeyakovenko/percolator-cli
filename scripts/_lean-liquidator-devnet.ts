/** DEVNET ONLY: end-to-end proof of the liquidator + refresher keeper (scripts/_lean-liquidator.ts) against the core
 *  binary mainnet runs (e3e534d), on a FRESH program id / mint / DEX with operator-key oracles and maxFrontBps > 0.
 *
 *    OUT_DIR=<scratch dir with percolator-keypair.json, deployed by scripts/lean-r4-eth-devnet-deploy.sh percolator <e3e534d .so>>
 *    npx tsx scripts/_lean-liquidator-devnet.ts
 *
 *  One market per scenario (a mode-0 liquidation and every big oracle step change the market-wide fronting state):
 *    A  refresh a loser, fronted insurance repaid          (+ DRY changes nothing, + a tiny budget defers the refresh)
 *    D  solvent DUST leg below maintenance: logged and skipped
 *    B  solvent leg below maintenance: liquidated in mode 0 before it is bankrupt, fee received (+ SOLVENT_POLICY=never skips)
 *    C  BANKRUPT leg whose winner was fronted from insurance: RefreshLeg reverts 107, mode 0 writes the front off
 *    E  two-leg victim, target leg BANKRUPT and unfronted: sibling RefreshLeg + trailing market, shortfall > 0
 *    G  two-leg victim, target leg solvent: TAKEOVER (mode 1) into LIQ_PORTFOLIO, adl untouched
 *    F  quiet market that only hosts the sibling legs of E and G
 *    H+I  one portfolio short on both, BOTH legs bankrupt: bankrupt PROBE (RefreshLeg [10, 2]) of the sibling + mode 0, twice
 *    J  a market that is already OFF ADL_ONE (as mainnet r4 is): mode 0 leaves adlLong 0.5 with open interest left, then a
 *       leg on the haircut side is liquidated and a loser on the haircut side is refreshed
 *  Evidence: lean-devnet/liquidator-proof/*.txt (keeper output per run) + RESULTS.txt; the pre/post account bytes of every
 *  keeper transaction go to tests/lean/fixtures/liquidator-devnet.json, which tests/lean/liquidator.test.ts replays.
 *  The funder (~/.config/solana/id.json) pays. assertDevnet runs before setup's first transaction (the spl-token mint /
 *  token-account helpers sign right after it) and again before every program transaction this script sends; the keeper
 *  asserts the manifest's cluster itself before each of its signatures. Keys are written 0600. */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { createMint, createAccount, getOrCreateAssociatedTokenAccount, mintTo, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import {
  LEAN_DEVNET, LEAN_MAINNET, DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, INS_RECEIPT_SIZE, POS_SCALE, TRADE_MODE, ADL_ONE, SIDE,
  initDex, createMarket, initPortfolio, depositCollateral, depositInsurance, trade, updateOracle, refreshLeg, withLegRefresh, assertDevnet, writeSecretFile,
  parseMarket, parsePortfolio, deriveDexVault, decodeSolLog64, EvtTag, maskSecrets, marketState, type MarketParams, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, newAccountIx, acct, sleep, writeManifest, customCode, Checks } from "./_r4-eth-lib.js";

const OUT_DIR = process.env.OUT_DIR;
if (!OUT_DIR) throw new Error("set OUT_DIR (scratch dir holding percolator-keypair.json)");
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const EVID = path.join(REPO, "lean-devnet", "liquidator-proof");
const FIXTURE = path.join(REPO, "tests", "lean", "fixtures", "liquidator-devnet.json");
const conn = makeConn(`https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").replace(/\s/g, "")}`);
const funder = loadKp(`${HOME}/.config/solana/id.json`);
const P = loadKp(`${OUT_DIR}/percolator-keypair.json`).publicKey;
const MANI = `${OUT_DIR}/manifest.json`;
const O = funder.publicKey;
const C = new Checks();
const results: string[] = [];
const say = (l: string) => { console.log(l); results.push(l); };
const ok = (c: boolean, m: string) => { C.ok(c, m); results.push(`  ${c ? "PASS" : "FAIL"} ${m}`); return c; };
const USD = (n: number) => BigInt(Math.round(n * 1e6));
const send = async (ixs: TransactionInstruction[], s: Keypair[] = []) => { await assertDevnet(conn); return sendTx(conn, funder, ixs, s); };
function loadOrCreateKey(file: string): Keypair {
  if (!fs.existsSync(file)) writeSecretFile(file, JSON.stringify(Array.from(Keypair.generate().secretKey)));
  return loadKp(file);
}

const PRICE = 100n * POS_SCALE;   // $100.000000 per 1.0 base (1.0 = 1e6 units)
const PARAMS: MarketParams = { initPrice: PRICE, exitWindow: 10n, maxStaleness: 9000n, fundingCfg: 0n, imBps: 1000n, mmBps: 600n, liqFeeBps: 50n,
  tradeFeeBps: 2n, maxMoveBps: 100n, maxInsDrawBps: 2500n, maxFrontBps: 2500n, maxOi: 1_000_000n * POS_SCALE, minMm: 0n };

let V: VaultAccounts, dex: PublicKey, fTok: PublicKey, feeVault: PublicKey, oracle: Keypair, liquidator: Keypair;
const market: Record<string, PublicKey> = {};
const fixtures: any[] = [];

const mktOf = async (k: PublicKey) => parseMarket((await acct(conn, k))!);
const pflOf = async (k: PublicKey) => parsePortfolio((await acct(conn, k))!);
async function mkPfl(amount: bigint, owner: Keypair = funder): Promise<PublicKey> {
  const a = await newAccountIx(conn, O, PORTFOLIO_SIZE, P);
  await send([a.ix, initPortfolio(P, { dex, portfolio: a.kp.publicKey, owner: owner.publicKey }), depositCollateral(P, V, { portfolio: a.kp.publicKey, depositor: O, sourceToken: fTok, amount })], [a.kp, owner]);
  return a.kp.publicKey;
}
async function open(sym: string, long: PublicKey, short: PublicKey, qty: bigint) {
  const { instructions } = await withLegRefresh(conn, [trade(P, { dex, market: market[sym], longPortfolio: long, longOwner: O, shortPortfolio: short, shortOwner: O, mode: TRADE_MODE.OPEN, qty })], { percolator: P });
  await send(instructions);
}
/** Walk the operator oracle to `target` in steps of at most `stepBps` (never in the slot right after the previous push). */
async function pushTo(sym: string, target: bigint, stepBps: bigint) {
  for (let n = 0; n < 400; n++) {
    const m = await mktOf(market[sym]);
    if (m.markPrice === target) return;
    while (BigInt(await conn.getSlot("confirmed")) < m.lastOracleSlot + 2n) await sleep(300);
    const step = (m.markPrice * stepBps) / 10_000n;
    const next = target > m.markPrice ? (target - m.markPrice > step ? m.markPrice + step : target) : (m.markPrice - target > step ? m.markPrice - step : target);
    try { await send([updateOracle(P, { market: market[sym], oracleAuth: oracle.publicKey, price: next })], [oracle]); }
    catch (e) { if (customCode(e) !== 104 && customCode(e) !== 126) throw e; }   // clamp / same slot: re-read and retry
  }
  throw new Error(`pushTo ${sym}: did not reach ${target}`);
}
let runNo = 0;
/** One keeper tick as a child process. Returns its (masked) output; saves it as evidence. */
function keeper(name: string, live: boolean, env: Record<string, string> = {}): { out: string; code: number; sigs: string[] } {
  runNo++;
  const file = `${String(runNo).padStart(2, "0")}-${name}.txt`;
  const cmd = `${Object.entries(env).map(([k, v]) => `${k}=${v}`).join(" ")} npx tsx scripts/_lean-liquidator.ts --once ${live ? "--live" : "--dry"}`.trim().replaceAll(OUT_DIR!, "$OUT_DIR");
  const r = spawnSync("npx", ["tsx", "scripts/_lean-liquidator.ts", "--once", live ? "--live" : "--dry"], {
    cwd: REPO, encoding: "utf8",
    env: { ...process.env, LEAN_MANIFEST: MANI, LIQUIDATOR_KEYPAIR: `${OUT_DIR}/liquidator-keypair.json`, BUDGET_DIR: `${OUT_DIR}/budget`, ...env },
  });
  const out = maskSecrets(`${r.stdout ?? ""}${r.stderr ?? ""}`).split("\n").filter((l) => !l.startsWith("npm warn")).join("\n").replaceAll(OUT_DIR!, "$OUT_DIR");
  fs.writeFileSync(path.join(EVID, file), `$ LEAN_MANIFEST=$OUT_DIR/manifest.json LIQUIDATOR_KEYPAIR=$OUT_DIR/liquidator-keypair.json ${cmd}\n${out}\n[exit ${r.status}]\n`);
  say(`  keeper run ${file} (exit ${r.status})`);
  const sigs = [...out.matchAll(/\| ([1-9A-HJ-NP-Za-km-z]{80,90})$/gm)].map((m) => m[1]);
  return { out, code: r.status ?? -1, sigs };
}
const b64 = async (k: PublicKey) => (await acct(conn, k))!.toString("base64");
async function snap(keys: Record<string, PublicKey>) { const o: Record<string, { key: string; data: string }> = {}; for (const [n, k] of Object.entries(keys)) o[n] = { key: k.toBase58(), data: await b64(k) }; return o; }
async function txInfo(sig: string) {
  for (let i = 0; i < 20; i++) { const t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }); if (t?.meta) return t; await sleep(500); }
  throw new Error(`transaction ${sig} not found`);
}
const tokBal = async (k: PublicKey) => { const b = await conn.getTokenAccountBalance(k, "confirmed").catch(() => null); return b ? BigInt(b.value.amount) : 0n; };

async function setup() {
  await assertDevnet(conn);
  for (const set of [LEAN_DEVNET, LEAN_MAINNET]) for (const o of Object.values(set)) if (o.equals(P)) throw new Error("refusing: shared/live program id");
  if (fs.existsSync(MANI)) throw new Error(`${MANI} already exists — use a fresh OUT_DIR state (delete manifest.json to rebuild on the same program)`);
  fs.mkdirSync(EVID, { recursive: true });
  for (const f of fs.readdirSync(EVID)) if (/^\d\d-.*\.txt$/.test(f)) fs.unlinkSync(path.join(EVID, f));
  oracle = loadOrCreateKey(`${OUT_DIR}/oracle-keypair.json`);
  liquidator = loadOrCreateKey(`${OUT_DIR}/liquidator-keypair.json`);
  await send([SystemProgram.transfer({ fromPubkey: O, toPubkey: liquidator.publicKey, lamports: 200_000_000 })]);
  const mint = await createMint(conn, funder, O, null, 6);
  fTok = (await getOrCreateAssociatedTokenAccount(conn, funder, mint, O)).address;
  await mintTo(conn, funder, mint, fTok, funder, 5_000n * POS_SCALE);
  feeVault = await createAccount(conn, funder, mint, O, Keypair.generate());
  const dexA = await newAccountIx(conn, O, DEX_SIZE, P);
  await send([dexA.ix, initDex(P, { dex: dexA.kp.publicKey, admin: O, mint, feeVault, decimals: 6, createFee: 0n })], [dexA.kp]);
  dex = dexA.kp.publicKey;
  V = { dex, mint, vault: deriveDexVault(P, dex)[0] };
  const maniMarkets: Record<string, any> = {};
  for (const sym of ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"]) {
    const a = await newAccountIx(conn, O, MARKET_SIZE, P);
    await send([a.ix, createMarket(P, { dex, market: a.kp.publicKey, mint, oracleAuth: oracle.publicKey, creator: O, creatorToken: fTok, feeVault, params: PARAMS })], [a.kp]);
    market[sym] = a.kp.publicKey;
    const m = await mktOf(a.kp.publicKey);
    maniMarkets[sym] = { market: a.kp.publicKey.toBase58(), marketId: m.marketId.toString(), oracleAuth: oracle.publicKey.toBase58() };
    if (!["F", "H", "I"].includes(sym)) {
      const r = await newAccountIx(conn, O, INS_RECEIPT_SIZE, P);
      await send([r.ix, depositInsurance(P, V, { market: a.kp.publicKey, receipt: r.kp.publicKey, lp: O, sourceToken: fTok, amount: USD(50) })], [r.kp]);
    }
  }
  writeManifest(MANI, { commit: "e3e534d", network: "devnet", purpose: "liquidator-proof", percolator: P.toBase58(), usdc: mint.toBase58(), dex: dex.toBase58(),
    oracleAuth: oracle.publicKey.toBase58(), feeVault: feeVault.toBase58(), markets: maniMarkets, liquidator: liquidator.publicKey.toBase58(), createdAt: new Date().toISOString() });
  say(`setup: program ${P.toBase58()} (e3e534d core) dex ${dex.toBase58()} mint ${mint.toBase58()} liquidator ${liquidator.publicKey.toBase58()}`);
  say(`markets ${Object.entries(market).map(([s, k]) => `${s}=${k.toBase58()}`).join(" ")}`);
  say(`params: im 10% mm 6% liqFee 0.5% tradeFee 2 bps (paid into insurance) maxMove 1% maxFrontBps 2500 maxInsDraw 2500, mark $100, insurance $50 per market (F, H, I: none)`);
}

async function main() {
  await setup();
  const ata = getAssociatedTokenAddressSync(V.mint, liquidator.publicKey);

  // ------------------------------------------------------------ positions (all opened at $100)
  const aW = await mkPfl(USD(50)), aL = await mkPfl(USD(50));
  await open("A", aW, aL, 1_000_000n);
  const dW = await mkPfl(USD(1)), dL = await mkPfl(1_100n);
  await open("D", dW, dL, 100n);
  const bH = await mkPfl(USD(50)), bU = await mkPfl(USD(10.6));
  await open("B", bH, bU, 1_000_000n);
  const cH = await mkPfl(USD(50)), cK = await mkPfl(USD(10.6));
  await open("C", cH, cK, 1_000_000n);
  const fCp = await mkPfl(USD(50));                      // counterparty of the sibling legs on F (short)
  const eH = await mkPfl(USD(50)), eX = await mkPfl(USD(11.3));
  await open("F", eX, fCp, 100_000n);
  await open("E", eH, eX, 1_000_000n);
  const gH = await mkPfl(USD(50)), gY = await mkPfl(USD(11.3));
  await open("F", gY, fCp, 100_000n);
  await open("G", gH, gY, 1_000_000n);
  const hH = await mkPfl(USD(50)), iH = await mkPfl(USD(50)), hZ = await mkPfl(USD(21.2));
  await open("H", hH, hZ, 1_000_000n);
  await open("I", iH, hZ, 1_000_000n);
  const jL1 = await mkPfl(USD(50)), jS0 = await mkPfl(USD(50)), jS1 = await mkPfl(USD(10.6));
  await open("J", jL1, jS0, 1_000_000n);
  await open("J", jL1, jS1, 1_000_000n);
  const liqPfl = await mkPfl(USD(30), liquidator);       // owned by the liquidator key: takeover target
  // trade fees are paid into the market's insurance: take the baselines after the opens
  const ins0: Record<string, bigint> = {};
  for (const [s0, k] of Object.entries(market)) ins0[s0] = (await mktOf(k)).insurance;
  say(`positions: A ${aW.toBase58()} long / ${aL.toBase58()} short 1.0 | D dust 100 units ${dL.toBase58()} short | B ${bU.toBase58()} short 1.0 ($10.6) | C ${cK.toBase58()} short 1.0 ($10.6) | E ${eX.toBase58()} short 1.0 + F long 0.1 ($11.3) | G ${gY.toBase58()} short 1.0 + F long 0.1 ($11.3) | H+I ${hZ.toBase58()} short 1.0 on both ($21.2) | J ${jL1.toBase58()} long 2.0 vs shorts ${jS0.toBase58()} ($50) and ${jS1.toBase58()} ($10.6) | LIQ_PORTFOLIO ${liqPfl.toBase58()} ($30)`);

  // ============================================================ A: refresh the loser, repay the front
  say("\n== A: a winner is FRONTED from insurance; the keeper refreshes the LOSER and the front is repaid ==");
  await pushTo("A", PRICE + (PRICE * 40n) / 10_000n, 20n);                      // +0.40% in 20 bps steps: no ramp stamp
  await send([refreshLeg(P, { dex, market: market.A, portfolio: aW })]);        // a user claims the winnings -> fronted
  let mA = await mktOf(market.A);
  ok(mA.insFronted > 0n && mA.insurance + mA.insFronted === ins0.A, `A: winner refresh fronted $${U(mA.insFronted)} from insurance (insurance $${U(ins0.A)} -> $${U(mA.insurance)}, realizedPool $${U(mA.realizedPool)})`);
  const wBefore = (await pflOf(aW)).legs[0].lastRefreshSlot;
  let r = keeper("live-without-key", true, { LIQUIDATOR_KEYPAIR: `${OUT_DIR}/no-such-key.json` });
  ok(r.code === 2 && /solana-keygen new/.test(r.out) && r.sigs.length === 0, "--live without the liquidator key: prints how to create it and exits 2 (creates nothing, sends nothing)");
  ok(!fs.existsSync(`${OUT_DIR}/no-such-key.json`), "the keeper did not create the key file");
  r = keeper("A-dry", false);
  ok(/DRY would REFRESH A .*\[repay\].*simulation OK/.test(r.out) && r.sigs.length === 0, "A (DRY): plans the loser refresh [repay], simulates it OK, sends nothing");
  ok((await mktOf(market.A)).insFronted === mA.insFronted, "A (DRY): on-chain state unchanged");
  r = keeper("A-live-tiny-budget", true, { BUDGET_SOL_PER_DAY: "0.00002", BUDGET_DIR: `${OUT_DIR}/budget-tiny` });
  ok(/REFRESH DEFERRED/.test(r.out) && r.sigs.length === 0 && (await mktOf(market.A)).insFronted === mA.insFronted, "A (LIVE, budget 0.00002 SOL/day): refresh DEFERRED by the budget governor, nothing sent");
  const preA = await snap({ market: market.A, portfolio: aL });
  r = keeper("A-live", true);
  const mA2 = await mktOf(market.A), lA = (await pflOf(aL)).legs[0];
  ok(r.sigs.length === 1 && /REFRESHED A /.test(r.out), `A (LIVE): loser refreshed in one tx ${r.sigs[0] ?? "?"}`);
  ok(mA2.insFronted === 0n && mA2.insurance === ins0.A, `A: insFronted $${U(mA.insFronted)} -> $${U(mA2.insFronted)}, insurance back to $${U(mA2.insurance)}`);
  ok(lA.entryK === mA2.kShort && (await pflOf(aW)).legs[0].lastRefreshSlot === wBefore, "A: loser settled at the live K; the WINNER leg was not touched by the keeper");
  if (r.sigs[0]) fixtures.push({ name: "A refresh loser (repays insFronted)", kind: "refresh", sig: r.sigs[0], slot: (await txInfo(r.sigs[0])).slot, legIndex: lA.index, pre: preA, post: await snap({ market: market.A, portfolio: aL }) });
  r = keeper("A-live-again", true);
  ok(r.sigs.length === 0, "A (LIVE again): nothing left to do, no transaction");

  // ============================================================ D: dust
  say("\n== D: SOLVENT DUST leg below maintenance margin: logged and skipped ==");
  await pushTo("D", PRICE + (PRICE * 500n) / 10_000n, 45n);
  const dBefore = await b64(dL);
  // ============================================================ B: solvent, mode 0
  say("\n== B: solvent leg below maintenance: liquidated (mode 0) BEFORE bankruptcy, fee received ==");
  await pushTo("B", PRICE + (PRICE * 460n) / 10_000n, 45n);
  r = keeper("B-dry-policy-never", false, { SOLVENT_POLICY: "never" });
  ok(/SKIP \[policy\] B short/.test(r.out) && !/would LIQUIDATE/.test(r.out), "B (DRY, SOLVENT_POLICY=never): the solvent leg is skipped because mode 0 would break adl on a market with insurance");
  r = keeper("B-dry", false);
  ok(/DRY would LIQUIDATE mode 0 \[under-margined\] B short.*simulation OK/.test(r.out) && r.sigs.length === 0, "B (DRY): plans the mode-0 liquidation, simulation OK, nothing sent");
  ok(/SKIP \[dust\] D short 100 /.test(r.out), "D: the dust leg (notional ~$0.0105 < $1) is logged as SKIP [dust]");
  const preB = await snap({ market: market.B, portfolio: bU });
  const tok0 = await tokBal(ata);
  r = keeper("B-live", true);
  const mB = await mktOf(market.B), pB = await pflOf(bU);
  let ev = r.sigs[0] ? decodeSolLog64((await txInfo(r.sigs[0])).meta!.logMessages, { program: P }).find((v) => Number(v.tag) === EvtTag.liquidate) : undefined;
  const feeB = (await tokBal(ata)) - tok0;
  ok(r.sigs.length === 1 && /LIQUIDATED mode 0 \[under-margined\] B short/.test(r.out) && /prediction MATCH/.test(r.out), `B (LIVE): liquidated in ${r.sigs[0] ?? "?"}, on-chain event matches the prediction`);
  ok(!!ev && ev.fields!.shortfall === 0n && ev.fields!.liqFee > 0n && feeB === ev.fields!.liqFee, `B: shortfall 0 (not bankrupt), liquidator ATA received $${U(feeB)} = the event's liqFee`);
  ok(pB.legs.every((l) => l.rawBasis === 0n) && pB.capital > 0n, `B: victim leg closed, victim keeps $${U(pB.capital)}`);
  ok(mB.adlLong !== ADL_ONE && mB.insurance === ins0.B, `B: mode 0 left adlLong ${mB.adlLong} != ADL_ONE (the documented cost of mode 0); insurance untouched $${U(mB.insurance)}`);
  ok((await b64(dL)) === dBefore, "D: dust portfolio untouched by the live run");
  if (r.sigs[0]) fixtures.push({ name: "B liquidate solvent leg mode 0", kind: "liquidate", mode: 0, sig: r.sigs[0], slot: (await txInfo(r.sigs[0])).slot, legIndex: 0,
    event: ev ? { rawClose: ev.fields!.rawClose.toString(), liqFee: ev.fields!.liqFee.toString(), shortfall: ev.fields!.shortfall.toString() } : null, pre: preB, post: await snap({ market: market.B, portfolio: bU }) });

  // ============================================================ C: bankrupt, fronted
  say("\n== C: BANKRUPT leg whose winner was fronted: RefreshLeg reverts, mode 0 settles it and writes the front off ==");
  await pushTo("C", PRICE + (PRICE * 1200n) / 10_000n, 45n);
  for (;;) { const m = await mktOf(market.C); const s = BigInt(await conn.getSlot("confirmed")); if (m.lastRampSlot === 0n || s > m.lastRampSlot + 155n) break; await sleep(5_000); }
  await send([refreshLeg(P, { dex, market: market.C, portfolio: cH })]);        // the winner claims -> fronted (no keeper was running)
  const mC = await mktOf(market.C);
  ok(mC.insFronted > 0n, `C: winner refresh fronted $${U(mC.insFronted)} of the $${U(ins0.C)} insurance while the loser cannot pay it back in full`);
  let refreshErr: number | null = null;
  try { await send([refreshLeg(P, { dex, market: market.C, portfolio: cK })]); } catch (e) { refreshErr = customCode(e); }
  ok(refreshErr === 107, `C: RefreshLeg of the bankrupt loser reverts with ${refreshErr} insufficientMargin (only Liquidate can settle it)`);
  r = keeper("C-dry", false);
  ok(/DRY would LIQUIDATE mode 0 \[bankrupt\] C short.*simulation OK/.test(r.out), "C (DRY): plans the mode-0 liquidation of the bankrupt leg");
  const preC = await snap({ market: market.C, portfolio: cK });
  r = keeper("C-live", true);
  const mC2 = await mktOf(market.C), pC = await pflOf(cK);
  ev = r.sigs[0] ? decodeSolLog64((await txInfo(r.sigs[0])).meta!.logMessages, { program: P }).find((v) => Number(v.tag) === EvtTag.liquidate) : undefined;
  ok(r.sigs.length === 1 && /LIQUIDATED mode 0 \[bankrupt\] C short/.test(r.out) && /prediction MATCH/.test(r.out), `C (LIVE): bankrupt leg liquidated in ${r.sigs[0] ?? "?"}, event matches the prediction`);
  ok(mC2.insFronted === 0n && mC2.insurance < ins0.C && pC.capital === 0n && pC.legs.every((l) => l.rawBasis === 0n),
    `C: front cleared; insurance $${U(ins0.C)} -> $${U(mC2.insurance)} (bad debt $${U(ins0.C - mC2.insurance)} written off — this is the loss the keeper exists to prevent by acting earlier, as in B)`);
  if (r.sigs[0]) fixtures.push({ name: "C liquidate bankrupt leg, fronted write-off", kind: "liquidate", mode: 0, sig: r.sigs[0], slot: (await txInfo(r.sigs[0])).slot, legIndex: 0,
    event: ev ? { rawClose: ev.fields!.rawClose.toString(), liqFee: ev.fields!.liqFee.toString(), shortfall: ev.fields!.shortfall.toString() } : null, pre: preC, post: await snap({ market: market.C, portfolio: cK }) });

  // ============================================================ E: two-leg victim, bankrupt target, unfronted
  say("\n== E: two-leg victim (E short + F long), E leg BANKRUPT and unfronted: sibling refresh + mode 0, shortfall > 0 ==");
  await pushTo("E", PRICE + (PRICE * 1200n) / 10_000n, 45n);
  const legE = (await pflOf(eX)).legs.find((l) => l.market.equals(market.E))!;
  const preE = await snap({ market: market.E, portfolio: eX, sibling: market.F });
  r = keeper("E-live", true);
  const mE = await mktOf(market.E), pE = await pflOf(eX);
  ev = r.sigs[0] ? decodeSolLog64((await txInfo(r.sigs[0])).meta!.logMessages, { program: P }).find((v) => Number(v.tag) === EvtTag.liquidate) : undefined;
  ok(r.sigs.length === 1 && /LIQUIDATED mode 0 \[bankrupt\] E short.*siblings refresh:F/.test(r.out) && /prediction MATCH/.test(r.out), `E (LIVE): liquidated with the F sibling refreshed in the same tx ${r.sigs[0] ?? "?"}, event matches the prediction`);
  const fLeg = pE.legs.find((l) => l.market.equals(market.F));
  ok(!!ev && ev.fields!.shortfall > 0n && mE.insurance === ins0.E, `E: unfronted bad debt -> event shortfall $${U(ev?.fields?.shortfall ?? 0n)} socialised by ADL (adl ${mE.adlLong}/${mE.adlShort}); insurance untouched $${U(mE.insurance)}`);
  ok(!!fLeg && fLeg.rawBasis === 100_000n && fLeg.lockedMm > 0n, `E: the victim's F leg survives with its own lockedMm $${U(fLeg?.lockedMm ?? 0n)} (per-leg firewall: not counted in the E leg's equity)`);
  if (r.sigs[0]) fixtures.push({ name: "E liquidate bankrupt leg of a two-leg victim (sibling refresh)", kind: "liquidate", mode: 0, sig: r.sigs[0], slot: (await txInfo(r.sigs[0])).slot, legIndex: legE.index,
    event: ev ? { rawClose: ev.fields!.rawClose.toString(), liqFee: ev.fields!.liqFee.toString(), shortfall: ev.fields!.shortfall.toString() } : null, pre: preE, post: await snap({ market: market.E, portfolio: eX, sibling: market.F }) });

  // ============================================================ G: two-leg victim, solvent, takeover
  say("\n== G: two-leg victim, solvent target: TAKEOVER (mode 1) into LIQ_PORTFOLIO — adl stays ADL_ONE ==");
  await pushTo("G", PRICE + (PRICE * 470n) / 10_000n, 45n);
  const legG = (await pflOf(gY)).legs.find((l) => l.market.equals(market.G))!;
  const preG = await snap({ market: market.G, portfolio: gY, sibling: market.F });
  const tok1 = await tokBal(ata);
  r = keeper("G-live-takeover", true, { LIQ_PORTFOLIO: liqPfl.toBase58() });
  const mG = await mktOf(market.G), pG = await pflOf(gY), pL = await pflOf(liqPfl);
  ev = r.sigs[0] ? decodeSolLog64((await txInfo(r.sigs[0])).meta!.logMessages, { program: P }).find((v) => Number(v.tag) === EvtTag.liquidate) : undefined;
  const feeG = (await tokBal(ata)) - tok1;
  ok(r.sigs.length === 1 && /LIQUIDATED mode 1 \[under-margined\] G short.*siblings refresh:F/.test(r.out) && /prediction MATCH/.test(r.out), `G (LIVE): taken over in ${r.sigs[0] ?? "?"}, event matches the prediction`);
  ok(mG.adlLong === ADL_ONE && mG.adlShort === ADL_ONE && mG.oiLong === 1_000_000n && mG.oiShort === 1_000_000n, "G: oi and adl untouched (ADL_ONE / ADL_ONE): insurance stays withdrawable, fronting stays on");
  const tl = pL.legs.find((l) => l.market.equals(market.G));
  ok(!!tl && tl.side === SIDE.SHORT && tl.rawBasis === 1_000_000n && feeG > 0n && feeG === (ev?.fields?.liqFee ?? -1n), `G: LIQ_PORTFOLIO now holds the 1.0 short; fee $${U(feeG)} received`);
  ok(!pG.legs.some((l) => l.market.equals(market.G) && l.rawBasis > 0n), "G: victim's G leg is flat");
  if (r.sigs[0]) fixtures.push({ name: "G takeover (mode 1) of a solvent leg of a two-leg victim", kind: "liquidate", mode: 1, sig: r.sigs[0], slot: (await txInfo(r.sigs[0])).slot, legIndex: legG.index,
    event: ev ? { rawClose: ev.fields!.rawClose.toString(), liqFee: ev.fields!.liqFee.toString(), shortfall: ev.fields!.shortfall.toString() } : null, pre: preG, post: await snap({ market: market.G, portfolio: gY, sibling: market.F }) });

  // ============================================================ H + I: both legs of one portfolio bankrupt
  say("\n== H+I: one portfolio, BOTH legs bankrupt: the sibling cannot be refreshed (107) -> bankrupt PROBE + mode 0, one leg per tick ==");
  await pushTo("H", PRICE + (PRICE * 1600n) / 10_000n, 45n);
  await pushTo("I", PRICE + (PRICE * 1600n) / 10_000n, 45n);
  for (const round of [1, 2]) {
    const zp = await pflOf(hZ);
    const openLegsZ = zp.legs.filter((l) => l.rawBasis > 0n);
    const preZ = openLegsZ.length === 2 ? await snap({ H: market.H, I: market.I, portfolio: hZ }) : null;
    r = keeper(`HI-live-${round}`, true, { LIQ_PORTFOLIO: liqPfl.toBase58() });
    ev = r.sigs[0] ? decodeSolLog64((await txInfo(r.sigs[0])).meta!.logMessages, { program: P }).find((v) => Number(v.tag) === EvtTag.liquidate) : undefined;
    const want = round === 1 ? /LIQUIDATED mode 0 \[bankrupt\] ([HI]) short.*siblings probe:[HI]/ : /LIQUIDATED mode 0 \[bankrupt\] ([HI]) short/;
    const hit = want.exec(r.out);
    ok(r.sigs.length === 1 && !!hit && /prediction MATCH/.test(r.out) && !!ev && ev.fields!.shortfall > 0n,
      `H+I (LIVE ${round}): ${round === 1 ? "first leg liquidated with the other leg PROBED in the same tx" : "remaining leg liquidated"} ${r.sigs[0] ?? "?"}, shortfall $${U(ev?.fields?.shortfall ?? 0n)}, event matches the prediction`);
    if (round === 1 && r.sigs[0] && hit && preZ) {
      const tgt = hit[1], sibSym = tgt === "H" ? "I" : "H";
      fixtures.push({ name: "H+I liquidate one of two bankrupt legs (sibling bankrupt probe)", kind: "liquidate", mode: 0, sig: r.sigs[0], slot: (await txInfo(r.sigs[0])).slot,
        legIndex: openLegsZ.find((l) => l.market.equals(market[tgt]))!.index,
        event: { rawClose: ev!.fields!.rawClose.toString(), liqFee: ev!.fields!.liqFee.toString(), shortfall: ev!.fields!.shortfall.toString() },
        pre: { market: preZ[tgt], portfolio: preZ.portfolio, sibling: preZ[sibSym] }, post: await snap({ market: market[tgt], portfolio: hZ, sibling: market[sibSym] }) });
    }
  }
  ok((await pflOf(hZ)).legs.every((l) => l.rawBasis === 0n), "H+I: both bankrupt legs are closed");

  // ============================================================ J: market already off ADL_ONE
  say("\n== J: mode 0 with open interest left (adlLong 0.5), then a liquidation and a loser refresh ON THE HAIRCUT SIDE ==");
  const evOf = async (sig?: string) => (sig ? decodeSolLog64((await txInfo(sig)).meta!.logMessages, { program: P }).find((v) => Number(v.tag) === EvtTag.liquidate) : undefined);
  const evJson = (e: typeof ev) => (e ? { rawClose: e.fields!.rawClose.toString(), liqFee: e.fields!.liqFee.toString(), shortfall: e.fields!.shortfall.toString() } : null);
  await pushTo("J", PRICE + (PRICE * 460n) / 10_000n, 45n);
  const preJ1 = await snap({ market: market.J, portfolio: jS1 });
  r = keeper("J-live-1-liquidate", true, { MAX_REFRESH_PER_TICK: "0" });
  ev = await evOf(r.sigs[0]);
  let mJ = await mktOf(market.J);
  ok(r.sigs.length === 1 && /LIQUIDATED mode 0 \[under-margined\] J short 1000000/.test(r.out) && /prediction MATCH/.test(r.out), `J (LIVE 1): one of two shorts liquidated in ${r.sigs[0] ?? "?"}, event matches the prediction`);
  ok(mJ.adlLong === ADL_ONE / 2n && mJ.adlShort === ADL_ONE && mJ.oiLong === 1_000_000n && mJ.rawBasisLong === 2_000_000n, `J: long side left at oi ${mJ.oiLong} for rawBasis ${mJ.rawBasisLong}: adlLong ${mJ.adlLong} (the state mainnet r4 is in, with open interest left)`);
  if (r.sigs[0]) fixtures.push({ name: "J1 mode 0 that leaves adlLong 0.5 with open interest left", kind: "liquidate", mode: 0, sig: r.sigs[0], slot: (await txInfo(r.sigs[0])).slot, legIndex: 0, event: evJson(ev), pre: preJ1, post: await snap({ market: market.J, portfolio: jS1 }) });
  // a user claims on the haircut long (nothing is fronted while adl != ADL_ONE: the gain stays posPnl) and a new pair opens
  await send([refreshLeg(P, { dex, market: market.J, portfolio: jL1 })]);
  const pJ1 = await pflOf(jL1);
  ok((await mktOf(market.J)).insFronted === 0n && pJ1.legs[0].posPnl > 0n, `J: winner refresh on the adl != ADL_ONE market fronts nothing; its gain $${U(pJ1.legs[0].posPnl)} stays unrealized posPnl`);
  const jL2 = await mkPfl(USD(10.9)), jS2 = await mkPfl(USD(50));
  await open("J", jL2, jS2, 1_000_000n);
  const l2 = (await pflOf(jL2)).legs[0];
  ok(l2.rawBasis === 2_000_000n, `J: a 1.0 long opened on the haircut side carries rawBasis ${l2.rawBasis} (adl 0.5)`);
  await pushTo("J", 99_400_000n, 45n);
  const preJ2 = await snap({ market: market.J, portfolio: jL2 });
  r = keeper("J-live-2-liquidate-haircut-side", true, { MAX_REFRESH_PER_TICK: "0" });
  ev = await evOf(r.sigs[0]);
  mJ = await mktOf(market.J);
  ok(r.sigs.length === 1 && /LIQUIDATED mode 0 \[under-margined\] J long 2000000/.test(r.out) && /prediction MATCH/.test(r.out), `J (LIVE 2): leg on the haircut side liquidated in ${r.sigs[0] ?? "?"} (pre-state adl ${ADL_ONE / 2n}/${ADL_ONE}), event matches the prediction`);
  ok(mJ.oiLong === 1_000_000n && mJ.oiShort === 1_000_000n && mJ.rawBasisLong === 2_000_000n && mJ.rawBasisShort === 2_000_000n, `J: rawBasis 2.0 closed = 1.0 of open interest off both sides (oi ${mJ.oiLong}/${mJ.oiShort}, adl ${mJ.adlLong}/${mJ.adlShort})`);
  if (r.sigs[0]) fixtures.push({ name: "J2 mode 0 of a leg on the haircut side (pre-state adl != ADL_ONE)", kind: "liquidate", mode: 0, sig: r.sigs[0], slot: (await txInfo(r.sigs[0])).slot, legIndex: l2.index, event: evJson(ev), pre: preJ2, post: await snap({ market: market.J, portfolio: jL2 }) });
  const preJ3 = await snap({ market: market.J, portfolio: jL1 });
  r = keeper("J-live-3-refresh-haircut-side", true);
  mJ = await mktOf(market.J);
  const lJ1 = (await pflOf(jL1)).legs[0];
  ok(r.sigs.length === 1 && /REFRESHED J .* long loss /.test(r.out) && lJ1.entryK === mJ.kLong, `J (LIVE 3): the losing long on the haircut side refreshed in ${r.sigs[0] ?? "?"}`);
  if (r.sigs[0]) fixtures.push({ name: "J3 refresh a loser on the haircut side (burns posPnl, rest realized from the pool)", kind: "refresh", sig: r.sigs[0], slot: (await txInfo(r.sigs[0])).slot, legIndex: lJ1.index, pre: preJ3, post: await snap({ market: market.J, portfolio: jL1 }) });

  // ============================================================ final
  say("\n== final: everything served, dust still skipped ==");
  r = keeper("final-live", true, { LIQ_PORTFOLIO: liqPfl.toBase58() });
  ok(r.sigs.length === 0 && /SKIP \[dust\] D short/.test(r.out) && /stats: /.test(r.out), "final (LIVE): no transaction; the dust leg is still skipped; stats line printed");
  ok((await b64(dL)) === dBefore, "D: dust portfolio byte-identical to before all keeper runs");
  const h = spawnSync("npx", ["tsx", "scripts/_lean-liquidator.ts", "--health"], { cwd: REPO, encoding: "utf8", env: { ...process.env, LEAN_MANIFEST: MANI, LIQ_PORTFOLIO: liqPfl.toBase58() } });
  fs.writeFileSync(path.join(EVID, "99-health.txt"), maskSecrets(`${h.stdout}${h.stderr}`).split("\n").filter((l) => !l.startsWith("npm warn")).join("\n") + `[exit ${h.status}]\n`);
  ok(h.status === 0, "--health reports 0 after the last run");

  // ============================================================ daemon mode through the start script
  say("\n== daemon: scripts/lean-liquidator-start.sh (env file, lock, heartbeat stats, health, SIGTERM) ==");
  const envFile = `${OUT_DIR}/liquidator.env`, logFile = `${OUT_DIR}/daemon.out`;
  fs.writeFileSync(envFile, `LEAN_MANIFEST=${MANI}\nLIQUIDATOR_KEYPAIR=${OUT_DIR}/liquidator-keypair.json\nBUDGET_DIR=${OUT_DIR}/budget\nLIQ_PORTFOLIO=${liqPfl.toBase58()}\nPOLL_MS=2000\nSTATS_MS=6000\n`);
  fs.rmSync(logFile, { force: true });
  const startEnv = { ...process.env, LEAN_LIQUIDATOR_ENV: envFile, LIQUIDATOR_LOG: logFile };
  const start = () => spawnSync("bash", ["scripts/lean-liquidator-start.sh"], { cwd: REPO, env: startEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  start();
  await sleep(22_000);
  start();                                                                    // second instance: must refuse (lock)
  await sleep(8_000);
  const hd = spawnSync("bash", ["scripts/lean-liquidator-start.sh", "--health"], { cwd: REPO, env: startEnv, encoding: "utf8" });
  let dlog = fs.readFileSync(logFile, "utf8");
  const lockPath = /lock (\S+\.lock)/.exec(dlog)?.[1];
  const dpid = lockPath && fs.existsSync(lockPath) ? Number(fs.readFileSync(lockPath, "utf8").trim()) : 0;
  ok((dlog.match(/ stats: /g) ?? []).length >= 2 && /liquidator LIVE on devnet/.test(dlog), `daemon: running, ${(dlog.match(/ stats: /g) ?? []).length} heartbeat stats lines in 30 s (STATS_MS=6000)`);
  ok(/another liquidator is running/.test(dlog), "daemon: a second start exits at once (lock file held by the first)");
  ok(hd.status === 0 && /health 0/.test(hd.stdout), "daemon: --health = 0 while it runs");
  if (dpid > 0) process.kill(dpid, "SIGTERM");
  await sleep(5_000);
  dlog = fs.readFileSync(logFile, "utf8");
  ok(dpid > 0 && /stopping \(SIGTERM\)/.test(dlog) && !!lockPath && !fs.existsSync(lockPath), "daemon: SIGTERM stops it cleanly and releases the lock");
  ok(!/LIQUIDATED|REFRESHED|FAILED/.test(dlog), "daemon: sent nothing (nothing to do), no failures");
  fs.writeFileSync(path.join(EVID, "98-daemon.txt"), `$ LEAN_LIQUIDATOR_ENV=$OUT_DIR/liquidator.env LIQUIDATOR_LOG=$OUT_DIR/daemon.out scripts/lean-liquidator-start.sh   (twice, then --health, then SIGTERM)\n${maskSecrets(dlog).split("\n").filter((l) => !l.startsWith("npm warn")).join("\n").replaceAll(OUT_DIR!, "$OUT_DIR")}\n--health: ${maskSecrets(hd.stdout).trim()} [exit ${hd.status}]\n`);

  for (const [s, k] of Object.entries(market)) { const m = marketState(k, (await acct(conn, k))!); say(`  market ${s}: mark $${U(m.markPrice)} insurance $${U(m.insurance)} insFronted $${U(m.insFronted)} realizedPool $${U(m.realizedPool)} totalPosPnl $${U(m.totalPosPnl)} oi ${m.oiLong}/${m.oiShort} adl ${m.adlLong}/${m.adlShort} deficitMode ${m.deficitMode}`); }
  say(`  liquidator ${liquidator.publicKey.toBase58()}: USDC fees received $${U(await tokBal(ata))}, SOL balance ${((await conn.getBalance(liquidator.publicKey)) / 1e9).toFixed(6)} (funded 0.2 per proof run)`);

  fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
  fs.writeFileSync(FIXTURE, JSON.stringify({ source: "scripts/_lean-liquidator-devnet.ts", cluster: "devnet", program: P.toBase58(), core: "e3e534d", cases: fixtures }, null, 1) + "\n");
  say(`\nRESULT: ${C.pass} passed, ${C.fails.length} failed`);
  fs.writeFileSync(path.join(EVID, "RESULTS.txt"), results.join("\n") + "\n");
  if (C.fails.length) process.exit(1);
}
main().then(() => process.exit(0)).catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1500)); try { fs.writeFileSync(path.join(EVID, "RESULTS.txt"), results.join("\n") + `\nABORTED: ${maskSecrets(String((e as Error)?.message ?? e)).slice(0, 400)}\n`); } catch { /* */ } process.exit(1); });
