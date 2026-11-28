/** Round-4 bounty EXPANSION: add an ETH/USD market to the live DEX, move the AMM vault to a multi-market
 *  OracleAmmMatcher ctx [BTC, ETH] (same LP portfolio), put the "user" prize portfolio into a cross position
 *  (keeps its BTC LONG, adds an ETH SHORT vs the funder-owned counterparty) and split TOTAL_USD across the 5 bounty
 *  targets (BTC insurance, ETH insurance, vault portfolio, user cross portfolio, AMM LP portfolio).
 *
 *  DRY by default (reads only, prints the plan + budget table + deploy commands); `--live` sends.
 *  IDEMPOTENT / CRASH-SAFE: every step first checks on-chain state and skips when done; every created address is
 *  written to the manifest as "pending" BEFORE its (atomic create+init) transaction and promoted right after, so a
 *  crash never creates a second market / ctx / receipt; funding is deposit-only and each target is funded once
 *  (a `funded` marker per target) — a second run sends no setup transaction. No target is ever withdrawn from.
 *
 *  Steps: 1 ETH market (BTC's risk params + fundingCfg, operator oracle = BTC's oracle key; fee params configurable,
 *           CreateMarket is SIMULATED first; rewardBps > 0 -> its own RewardCfg wired like BTC's)
 *         2 Custom FEED accounts for BTC + ETH (feed program; create + first write in ONE tx, authority = oracle key)
 *         3 OracleAmm ctx [BTC, ETH] (create + init in ONE tx)   4 SetPortfolioMatcher: LP -> new ctx
 *         5 insurance (ETH receipt created funded; BTC receipt topped up)   6 vault portfolio top-up
 *         7 pre-fund user / AMM LP / counterparty   8 user ETH SHORT vs counterparty ETH LONG (bilateral Trade)
 *         9 smoke (single-signer taker vs the AMM on BTC and ETH, pair trade, guards)   10 exact final top-ups   11 report
 *
 *  Prerequisites in the manifest (set after deploying, see the DRY output): "oracleAmmMatcher", "feedProgram".
 *  Env: SOLANA_RPC_URL (required), LEAN_MANIFEST (default lean-mainnet-r4.json), FUNDER_KEYPAIR (default ~/.config/solana/id.json),
 *       ORACLE_KEYPAIR (default ~/.config/solana/lean-mainnet-r4-oracle.json), TOTAL_USD (420.69), ETH_SHORT_QTY (100000 = 0.1 ETH),
 *       ETH_TRADE_FEE_BPS / ETH_REWARD_BPS (or manifest.ethMarketParams.{tradeFeeBps,rewardBps}; defaults: BTC's fee, 10000), CP_BUFFER_BPS (5000: counterparty funded to 1.5x its initial margin), PREFUND_RESERVE_USD (0.5),
 *       AMM_BASE_SPREAD_BPS (20) AMM_REDUCE_SPREAD_BPS (10) AMM_MAX_SKEW_BPS (10) AMM_IMPACT_BPS (5) AMM_CONF_MULT_BPS (10000)
 *       AMM_MAX_UTIL_BPS (20000) AMM_MAX_FEED_AGE (market maxStaleness) AMM_MAX_CONF_BPS (100)
 *       AMM_BTC_MAX_FILL (200) AMM_ETH_MAX_FILL (~ same USD as BTC's) AMM_BTC_MAX_INV / AMM_ETH_MAX_INV (95% of the per-market utilization cap)
 *       SMOKE_TAKER_USD (3), CONFIRM_MAINNET=yes (required with --live on mainnet-beta), SKIP_PROGRAM_HASH_CHECK=1 (devnet experiments only)
 *  Flags: --live, --no-smoke (skip the taker smoke: a re-run then sends nothing but permissionless RefreshLegs),
 *         --sync-amm-params (UpdateOracleAmm an EXISTING ctx to the configured global params; without it they are left alone) */
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddress, getAccount, createAccount as splCreateAccount } from "@solana/spl-token";
import * as fs from "fs";
import {
  GENESIS, LEAN_MAINNET, LEAN_DEVNET, MARKET_SIZE, PORTFOLIO_SIZE, INS_RECEIPT_SIZE, ORACLE_AMM_CTX_SIZE_V1, CUSTOM_FEED_ACCOUNT_SIZE, MAGIC, FEED_TYPE,
  TRADE_MODE, SIDE, BPS_DEN, POS_SCALE, REWARD_CFG_SIZE, deriveRewAuth, parseRewardCfg, rewardInit,
  createMarket, initPortfolio, depositCollateral, withdrawCollateral, depositInsurance, trade, refreshLeg, setPortfolioMatcher,
  oracleAmmInit, oracleAmmUpdate, oracleAmmMinHalfSpreadBps, oracleAmmFeedBandBps, clampFeedToMark, customFeedWrite, tradeWithMatcher, oracleAmmTradeFresh, withLegRefresh, realizeFlatLegs,
  parseDex, parseMarket, parsePortfolio, parseInsReceipt, parseOracleAmmCtx, oracleAmmQuote, oracleAmmSlotFor, readOracleFeed, openLegs, accountKind,
  type Market, type Portfolio, type VaultAccounts, type MarketParams, type OracleAmmCtx,
} from "../src/lean/index.js";
import {
  HOME, U, mask, parseUsd, loadKp, makeConn, sendTx, newAccountIx, acct, waitFor, readManifest, writeManifest, Checks, customCode, errName,
  pflValue, insValue, legOf, conservation, crossCheckedSpot, programCodeHash, deriveDexVault, sleep,
} from "./_r4-eth-lib.js";

const argv = process.argv.slice(2);
const LIVE = argv.includes("--live"), SMOKE = !argv.includes("--no-smoke"), SYNC_AMM = argv.includes("--sync-amm-params");
const env = (k: string, d: string) => (process.env[k] === undefined || process.env[k] === "" ? d : process.env[k]!);
const envBig = (k: string, d: bigint) => BigInt(env(k, d.toString()));
const MANI_PATH = env("LEAN_MANIFEST", "lean-mainnet-r4.json");
const TOTAL = parseUsd(env("TOTAL_USD", "420.69"));
const ETH_SHORT_QTY = envBig("ETH_SHORT_QTY", 100_000n);
// ETH fee params: env > manifest.ethMarketParams > target defaults (tradeFeeBps = BTC's, rewardBps 10000 = 100% buy-and-burn like BTC).
// The script SIMULATES CreateMarket first and refuses with the reason if the deployed program rejects the combination.
const MP = readManifest(MANI_PATH).ethMarketParams ?? {};
const ETH_REWARD_BPS = envBig("ETH_REWARD_BPS", BigInt(MP.rewardBps ?? 10_000));
const ETH_TRADE_FEE_BPS: bigint | null = process.env.ETH_TRADE_FEE_BPS ? BigInt(process.env.ETH_TRADE_FEE_BPS) : MP.tradeFeeBps !== undefined ? BigInt(MP.tradeFeeBps) : null;
const CP_BUFFER_BPS = envBig("CP_BUFFER_BPS", 5_000n);
const RESERVE = parseUsd(env("PREFUND_RESERVE_USD", "0.5"));
const TAKER_FUND = parseUsd(env("SMOKE_TAKER_USD", "3"));
/** Minimum quoted half-spread of the AMM vault (bps): max(this, 5 x the highest tradeFeeBps of its markets). Manifest
 *  `ammMinHalfSpreadBps` or env AMM_MIN_HALF_SPREAD_BPS; the matcher has no floor parameter, so the spread params are
 *  DERIVED from it (base - crossBeta >= floor and reduce - maxSkew >= floor) and re-verified on-chain on every run. */
const FLOOR_CFG = envBig("AMM_MIN_HALF_SPREAD_BPS", BigInt(readManifest(MANI_PATH).ammMinHalfSpreadBps ?? 20));
const FLOOR_FEE_MULT = 5n;
const SMOKE_QTY = { BTC: 100n, ETH: 3_000n } as const;          // 0.0001 BTC / 0.003 ETH per smoke fill (~$5-6)
/** expected deployed code (percolator-lean 3faf5b3 oracle_amm_matcher.so / lean-devnet mock-feed) */
const EXPECT = {
  oracleAmmMatcher: { len: 22_760, sha256: "6432ea05677fb34b724a0e3aad6fc741bca41d9f9a44b24c01bec34284b58f34", so: "/home/ubuntu/build-tree/staging/3faf5b3/oracle_amm_matcher.so", maxLen: 45_520 },
  feedProgram: { len: 19_824, sha256: "58a6e7533a1923aedcfdea09bc73efce457f1dbbbb455a4b245db2b0758d90c2", so: "/home/ubuntu/percolator-cli/lean-devnet/mock-feed/target/deploy/mock_feed.so", maxLen: 19_824 },
} as const;
type Sym = "BTC" | "ETH";
const TARGETS = ["btcInsurance", "ethInsurance", "vaultPortfolio", "userCross", "ammLp"] as const;
type Target = typeof TARGETS[number];

if (!process.env.SOLANA_RPC_URL) throw new Error("set SOLANA_RPC_URL");
{ // This script builds and binds the 3faf5b3 (1,584 B) ctx. Once the vault has been migrated it must never run again:
  // its step 4 would re-bind the LP to the retired ctx and rewrite the manifest's ammVault.
  const mm = readManifest(env("LEAN_MANIFEST", "lean-mainnet-r4.json"));
  if (mm.ammVault?.layout === "b8208ca" || mm.ammMigration?.newCtx) throw new Error("this manifest's AMM vault has been migrated to the b8208ca OracleAmmMatcher: lean-mainnet-r4-eth.ts is retired for it — use scripts/lean-mainnet-r4-amm-b8208ca.ts");
}
const conn: Connection = makeConn(process.env.SOLANA_RPC_URL);
const m = readManifest(MANI_PATH);
const save = () => writeManifest(MANI_PATH, m);
const funder = loadKp(env("FUNDER_KEYPAIR", `${HOME}/.config/solana/id.json`));
const ORACLE_PATH = env("ORACLE_KEYPAIR", `${HOME}/.config/solana/lean-mainnet-r4-oracle.json`);
const RM = new PublicKey(m.rewardModule);
const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex), MINT = new PublicKey(m.usdc), BTC_MKT = new PublicKey(m.market);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const O = funder.publicKey;
const PFL = { vault: new PublicKey(m.prizes.vaultPortfolio), user: new PublicKey(m.prizes.userLong), cp: new PublicKey(m.counterpartyShort), lp: new PublicKey(m.ammVault.lpPortfolio) };
const ck = new Checks();
let setupTxs = 0;
const send = async (what: string, ixs: TransactionInstruction[], signers: Keypair[] = [], setup = true) => {
  if (!LIVE) throw new Error(`BUG: tried to send "${what}" in DRY mode`);   // hard stop: DRY never sends
  const sig = await sendTx(conn, funder, ixs, signers);
  if (setup) setupTxs++;
  console.log(`    tx ${what}: ${sig.slice(0, 20)}…`);
  return sig;
};
const X = (m.ethExpansion ??= {}) as any;      // expansion bookkeeping (pending addresses, funded markers)
X.pending ??= {}; X.targets ??= {};
const mk = (sym: Sym): any => ((m.markets ??= {})[sym] ??= {});
const pub = (s: string | undefined) => (s ? new PublicKey(s) : null);

async function consv(tag: string) {
  const c = await conservation(conn, P, DEX);
  ck.ok(c.ok, `conservation V==SPL==C+I+R+S+Rew ${tag} (${c.line})`);
}
/** Run one step: `fn(dry)` returns a one-line status. Conservation is checked (same slot) before and after when live. */
async function step(name: string, fn: () => Promise<string>) {
  console.log(`\n[${name}]`);
  if (LIVE) await consv(`before ${name}`);
  const r = await fn();
  console.log(`  -> ${r}`);
  if (LIVE) await consv(`after ${name}`);
}
const market = async (k: PublicKey) => parseMarket((await acct(conn, k))!);
const portfolio = async (k: PublicKey) => parsePortfolio((await acct(conn, k))!);

/** Create-once helper: `ready(buf)` says whether the recorded account is initialised. The address is stored as pending
 *  BEFORE the atomic create+init tx, so a crash after the tx landed is adopted on the next run instead of re-created. */
async function ensureCreated(name: string, recorded: () => string | undefined, record: (a: string) => void,
  space: number, owner: PublicKey, ready: (b: Buffer) => boolean, build: (kp: Keypair) => Promise<{ ixs: TransactionInstruction[]; signers: Keypair[] }> | { ixs: TransactionInstruction[]; signers: Keypair[] }): Promise<{ key: PublicKey | null; created: boolean }> {
  const rec = recorded();
  if (rec) {
    const b = await acct(conn, new PublicKey(rec));
    if (!b || !ready(b)) throw new Error(`${name}: manifest records ${rec} but it is missing / not initialised on-chain — investigate before re-running`);
    return { key: new PublicKey(rec), created: false };
  }
  const pend = X.pending[name] as string | undefined;
  if (pend) {
    const b = await acct(conn, new PublicKey(pend));
    if (b && ready(b)) { record(pend); delete X.pending[name]; if (LIVE) save(); console.log(`    adopted ${name} ${pend} (created by an interrupted run)`); return { key: new PublicKey(pend), created: false }; }
    if (LIVE) { delete X.pending[name]; save(); }
  }
  if (!LIVE) return { key: null, created: false };
  const a = await newAccountIx(conn, O, space, owner);
  X.pending[name] = a.kp.publicKey.toBase58(); save();
  const { ixs, signers } = await build(a.kp);
  await send(`create ${name}`, [a.ix, ...ixs], [a.kp, ...signers]);
  await waitFor(conn, a.kp.publicKey, ready, name);
  record(a.kp.publicKey.toBase58()); delete X.pending[name]; save();
  return { key: a.kp.publicKey, created: true };
}

/** RefreshLeg every open leg + realize flat legs carrying posPnl, then return the portfolio (value is then current). */
async function refreshed(k: PublicKey, sendIt: boolean): Promise<Portfolio> {
  const p = await portfolio(k);
  if (!sendIt) return p;
  const ixs = [...openLegs(p).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: k })), ...(await realizeFlatLegs(conn, k, { percolator: P }))];
  if (!ixs.length) return p;
  const slot0 = await conn.getSlot("confirmed");
  await send(`refresh ${k.toBase58().slice(0, 6)}…`, ixs, [], false);
  for (let i = 0; i < 20; i++) {
    const q = await portfolio(k);
    if (openLegs(q).every((l) => Number(l.lastRefreshSlot) >= slot0) && q.legs.every((l) => l.side !== SIDE.FLAT || l.posPnl === 0n || i > 6)) return q;
    await sleep(600);
  }
  return portfolio(k);
}

async function main() {
  // ================================================================ preflight (read-only)
  const genesis = await conn.getGenesisHash();
  const cluster = genesis === GENESIS.mainnet ? "mainnet-beta" : genesis === GENESIS.devnet ? "devnet" : "unknown";
  console.log(`${LIVE ? "LIVE" : "DRY"} round-4 ETH expansion on ${cluster}; manifest ${MANI_PATH}; total $${U(TOTAL)} over ${TARGETS.length} targets`);
  if (cluster === "unknown") throw new Error("unknown cluster");
  if (cluster === "mainnet-beta") {
    if (!P.equals(LEAN_MAINNET.percolator)) throw new Error("mainnet RPC but the manifest is not the round-4 mainnet manifest");
    if (LIVE && process.env.CONFIRM_MAINNET !== "yes") throw new Error("refusing to send on mainnet-beta without CONFIRM_MAINNET=yes");
  } else if (P.equals(LEAN_MAINNET.percolator) || P.equals(LEAN_DEVNET.percolator)) throw new Error("devnet RPC with a live/shared program id in the manifest");

  const dex = parseDex((await acct(conn, DEX))!);
  const btc = await market(BTC_MKT);
  if (!dex.admin.equals(O)) throw new Error("funder is not the DEX admin");
  if (!dex.quoteMint.equals(MINT)) throw new Error("manifest usdc != DEX quote mint");
  if (btc.statusName !== "Active" || !btc.marketAdmin?.equals(O)) throw new Error("BTC market is not Active / funder is not its admin");
  let oracle: Keypair | null = null;
  try { oracle = loadKp(ORACLE_PATH); } catch { if (LIVE) throw new Error("cannot load ORACLE_KEYPAIR"); }
  if (oracle && !oracle.publicKey.equals(btc.oracleAuth)) throw new Error("ORACLE_KEYPAIR is not the BTC market's oracle authority");
  for (const [n, k] of Object.entries(PFL)) { const p = await portfolio(k); if (!p.owner.equals(O) || !p.dex.equals(DEX)) throw new Error(`${n} portfolio is not funder-owned on this DEX`); }
  mk("BTC").market ??= BTC_MKT.toBase58(); mk("BTC").marketId ??= btc.marketId.toString(); mk("BTC").insReceipt ??= m.insReceipt;
  const fTok = await getAssociatedTokenAddress(MINT, O);
  const wallet = (await getAccount(conn, fTok)).amount;
  const spot = { BTC: await crossCheckedSpot("BTC"), ETH: await crossCheckedSpot("ETH") };
  console.log(`spot BTC $${U(spot.BTC.px)} (cb ${spot.BTC.coinbase} / kr ${spot.BTC.kraken})  ETH $${U(spot.ETH.px)} (cb ${spot.ETH.coinbase} / kr ${spot.ETH.kraken})`);
  console.log(`BTC market id ${btc.marketId} mark $${U(btc.markPrice)}; DEX nextMarketId ${dex.nextMarketId} createFee $${U(dex.createFee)}; wallet USDC $${U(wallet)}`);
  const slotNow = await conn.getSlot("confirmed");
  const oracleAge = (k: Market) => BigInt(slotNow) - k.lastOracleSlot;
  if (oracleAge(btc) > (btc.maxStaleness * 8n) / 10n) throw new Error(`BTC oracle age ${oracleAge(btc)} > 0.8 x maxStaleness: wait for the keeper`);

  // ---- the RefreshLeg / realize bundles this run sends for the user, counterparty and AMM LP must work on the LIVE state
  for (const [n, k] of Object.entries(PFL)) {
    const p = await portfolio(k);
    const ixs = [...openLegs(p).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: k })), ...(await realizeFlatLegs(conn, k, { percolator: P }))];
    if (!ixs.length) { console.log(`  refresh bundle ${n}: nothing to refresh`); continue; }
    const sim = await conn.simulateTransaction(new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(...ixs));
    const code = customCode(JSON.stringify(sim.value.err));
    console.log(`  refresh bundle ${n}: ${ixs.length} ix simulate ${sim.value.err ? `FAILED ${code ?? ""} ${JSON.stringify(sim.value.err)}` : `OK (${sim.value.unitsConsumed} CU)`}`);
    if (sim.value.err) { if (LIVE) throw new Error(`the refresh bundle of the ${n} portfolio fails on the live state (${code}): investigate before funding`); console.log("  WARNING --live would refuse until this refresh works"); }
  }

  // ---- programs
  const programs: Record<"oracleAmmMatcher" | "feedProgram", PublicKey | null> = { oracleAmmMatcher: pub(m.oracleAmmMatcher), feedProgram: pub(m.feedProgram) };
  let programsOk = true;
  for (const key of ["oracleAmmMatcher", "feedProgram"] as const) {
    const e = EXPECT[key], id = programs[key];
    const rent = (await conn.getMinimumBalanceForRentExemption(45 + e.maxLen)) + (await conn.getMinimumBalanceForRentExemption(36));
    const cmd = `~/.local/agave-latest/bin/solana program deploy ${e.so} --program-id <NEW-${key}-keypair.json> --max-len ${e.maxLen} -u <MAINNET_RPC> -k ~/.config/solana/id.json --upgrade-authority ~/.config/solana/id.json`;
    if (!id) { programsOk = false; console.log(`  TODO deploy ${key} (${e.len} B, sha256 ${e.sha256.slice(0, 16)}…; rent ${(rent / 1e9).toFixed(6)} SOL at --max-len ${e.maxLen}) and set "${key}" in the manifest:\n       ${cmd}`); continue; }
    const h = await programCodeHash(conn, id, e.len);
    if (!h) { programsOk = false; console.log(`  FAIL ${key} ${id.toBase58()} is not a deployed upgradeable program`); continue; }
    const match = h.sha256 === e.sha256 && h.restZero;
    if (!match && process.env.SKIP_PROGRAM_HASH_CHECK !== "1") { programsOk = false; console.log(`  FAIL ${key} ${id.toBase58()} code hash ${h.sha256.slice(0, 16)}… != expected ${e.sha256.slice(0, 16)}…`); continue; }
    console.log(`  program ${key} ${id.toBase58()} code sha256 ${h.sha256.slice(0, 16)}… ${match ? "== expected" : "(hash check skipped)"}; upgrade authority ${h.authority ?? "none"}`);
    if (h.authority !== O.toBase58()) console.log(`  NOTE ${key} upgrade authority is not the funder`);
  }
  if (LIVE && !programsOk) throw new Error("oracleAmmMatcher / feedProgram are not ready (see above)");
  const AMM = programs.oracleAmmMatcher, FEEDP = programs.feedProgram;

  // ---- budget table (current values; user/LP values use the stored posPnl of their last refresh)
  const per = TOTAL / BigInt(TARGETS.length), rem = TOTAL % BigInt(TARGETS.length);
  const targetOf = (t: Target) => per + (BigInt(TARGETS.indexOf(t)) < rem ? 1n : 0n);
  const ethMktKey = pub(mk("ETH").market);
  const currentValues = async (): Promise<Record<Target, bigint>> => {
    const b = await market(BTC_MKT);
    const ek = pub(mk("ETH").market);
    const e = ek ? await market(ek) : null;
    const rB = parseInsReceipt((await acct(conn, new PublicKey(m.insReceipt)))!);
    const rEb = mk("ETH").insReceipt ? await acct(conn, new PublicKey(mk("ETH").insReceipt)) : null;
    if (!rB.owner.equals(O)) throw new Error("BTC insurance receipt is not funder-owned");
    return {
      btcInsurance: insValue(rB.shares, b), ethInsurance: e && rEb ? insValue(parseInsReceipt(rEb).shares, e) : 0n,
      vaultPortfolio: pflValue(await portfolio(PFL.vault)), userCross: pflValue(await portfolio(PFL.user)), ammLp: pflValue(await portfolio(PFL.lp)),
    };
  };
  const cur = await currentValues();
  const cp0 = await portfolio(PFL.cp);
  const ethPx = ethMktKey ? (await market(ethMktKey)).markPrice : spot.ETH.px;
  const cpHasEth = ethMktKey ? legOf(cp0, BigInt(mk("ETH").marketId)) === ETH_SHORT_QTY : false;
  const cpIm = cp0.totalIm + (cpHasEth ? 0n : (ETH_SHORT_QTY * ethPx / POS_SCALE) * btc.imBps / BPS_DEN);
  const cpTarget = cpIm + (cpIm * CP_BUFFER_BPS) / BPS_DEN;
  const cpAdd = X.counterparty?.funded ? 0n : (cpTarget > pflValue(cp0) ? cpTarget - pflValue(cp0) : 0n);
  let need = cpAdd + (SMOKE ? TAKER_FUND : 0n) + 100_000n;
  console.log(`\n  BUDGET  total $${U(TOTAL)} = ${TARGETS.length} x $${U(per)}${rem ? ` (+1 micro on the first ${rem})` : ""}`);
  console.log(`  ${"target".padEnd(16)} ${"current".padStart(12)} ${"target".padStart(12)} ${"deposit".padStart(12)}  status`);
  for (const t of TARGETS) {
    const add = X.targets[t]?.funded ? 0n : (targetOf(t) > cur[t] ? targetOf(t) - cur[t] : 0n);
    need += add;
    const over = cur[t] > targetOf(t) ? ` ABOVE target by $${U(cur[t] - targetOf(t))} (not withdrawn)` : "";
    console.log(`  ${t.padEnd(16)} ${U(cur[t]).padStart(12)} ${U(targetOf(t)).padStart(12)} ${U(add).padStart(12)}  ${X.targets[t]?.funded ? "funded" : "to fund"}${over}`);
  }
  console.log(`  ${"counterparty".padEnd(16)} ${U(pflValue(cp0)).padStart(12)} ${U(cpTarget).padStart(12)} ${U(cpAdd).padStart(12)}  ${X.counterparty?.funded ? "funded" : "to fund"} (NOT a prize: ${Number(BPS_DEN + CP_BUFFER_BPS) / 1e4}x its 10x initial margin $${U(cpIm)})`);
  console.log(`  wallet USDC needed $${U(need)} (incl. $${U(SMOKE ? TAKER_FUND : 0n)} smoke taker float, returned) — wallet has $${U(wallet)}`);
  if (wallet < need) { if (LIVE) throw new Error(`wallet is short by $${U(need - wallet)} USDC`); console.log(`  WARNING wallet is short by $${U(need - wallet)} USDC — --live would refuse`); }
  if (!LIVE) console.log("\n  (DRY: the steps below only report what --live would do)");

  // ================================================================ 1. ETH market
  await step("1 ETH/USD market (+ its own reward cfg)", async () => {
    const feeBps = ETH_TRADE_FEE_BPS ?? btc.tradeFeeBps, useReward = ETH_REWARD_BPS > 0n;
    // The reward cfg address must be known BEFORE CreateMarket (Market.rewardRecipient = PDA(rewm, cfg) is immutable) and
    // the cfg must be created + InitReward'ed atomically AFTER the market exists. Its keypair is therefore persisted
    // (0600, never printed) before anything is sent: losing it would leave the market's rewards unclaimable forever.
    const BTC_CFG = new PublicKey(m.rewardCfg);
    let cfgKp: Keypair | null = null, rewAuth: PublicKey | undefined;
    const cfgPath = `${MANI_PATH}.eth-reward-cfg-keypair.json`;
    if (useReward) {
      if (mk("ETH").rewardCfg) rewAuth = deriveRewAuth(RM, new PublicKey(mk("ETH").rewardCfg))[0];
      if (fs.existsSync(cfgPath)) cfgKp = loadKp(cfgPath);
      else if (!mk("ETH").rewardCfg) { cfgKp = Keypair.generate(); if (LIVE) fs.writeFileSync(cfgPath, JSON.stringify(Array.from(cfgKp.secretKey)), { mode: 0o600 }); }
      if (cfgKp && mk("ETH").rewardCfg && mk("ETH").rewardCfg !== cfgKp.publicKey.toBase58()) throw new Error("ETH reward cfg keypair file does not match the manifest");
      if (cfgKp) rewAuth = deriveRewAuth(RM, cfgKp.publicKey)[0];
      if (cfgKp && LIVE && !mk("ETH").rewardCfg) { Object.assign(mk("ETH"), { rewardCfg: cfgKp.publicKey.toBase58(), rewAuth: rewAuth!.toBase58() }); save(); }
    }
    const params: MarketParams = {
      initPrice: spot.ETH.px, exitWindow: btc.exitWindow, maxStaleness: btc.maxStaleness, fundingCfg: btc.fundingCfg,
      imBps: btc.imBps, mmBps: btc.mmBps, liqFeeBps: btc.liqFeeBps, tradeFeeBps: feeBps, maxMoveBps: btc.maxMoveBps,
      maxInsDrawBps: btc.maxInsDrawBps, maxOi: btc.maxOi, minMm: btc.minMm, maxFrontBps: btc.maxFrontBps, rewardBps: ETH_REWARD_BPS, rewardRecipient: rewAuth,
    };
    const build = (mkt: PublicKey) => createMarket(P, { dex: DEX, market: mkt, mint: MINT, oracleAuth: btc.oracleAuth, creator: O, creatorToken: fTok, feeVault: dex.feeVault, params });
    if (!mk("ETH").market && !X.pending.ethMarket) {
      // Ask the DEPLOYED program first: simulate CreateMarket (no signatures, nothing sent) and explain a rejection.
      const a = await newAccountIx(conn, O, MARKET_SIZE, P);
      const sim = await conn.simulateTransaction(new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(a.ix, build(a.kp.publicKey)));
      if (sim.value.err) {
        const code = customCode(JSON.stringify(sim.value.err));
        const f = btc.funding, irrecov = (feeBps * (BPS_DEN - ETH_REWARD_BPS)) / BPS_DEN;
        const why = code === 103 && f && irrecov * 72_000n < BigInt(Math.max(f.maxFund8hBps, Number(btc.maxMoveBps))) * BigInt(f.decaySlots)
          ? `this looks like a core older than 3faf5b3, whose checkFundingCfg only counts the fee slice that is NOT routed to rewards: irrecovFeeBps = floor(tradeFeeBps ${feeBps} x (10000 - rewardBps ${ETH_REWARD_BPS}) / 10000) = ${irrecov}; it needs irrecov > 0 and max(maxFund8hBps ${f.maxFund8hBps}, maxMoveBps ${btc.maxMoveBps}) x decaySlots ${f.decaySlots} = ${BigInt(Math.max(f.maxFund8hBps, Number(btc.maxMoveBps))) * BigInt(f.decaySlots)} <= irrecov x 72000 = ${irrecov * 72_000n}. `
            + "Upgrade the core to 3faf5b3 (it budgets the whole trade fee) or use e.g. ETH_TRADE_FEE_BPS=4 ETH_REWARD_BPS=5000."
          : `simulation error ${JSON.stringify(sim.value.err)}`;
        const msg = `CreateMarket(ETH, tradeFeeBps ${feeBps}, rewardBps ${ETH_REWARD_BPS}, fundingCfg ${btc.fundingCfg}) is REJECTED by the on-chain program (${code ?? "?"}): ${why}`;
        if (LIVE) throw new Error(msg);
        return `BLOCKED — ${msg}`;
      }
      console.log(`    CreateMarket simulation OK (tradeFeeBps ${feeBps}, rewardBps ${ETH_REWARD_BPS}, fundingCfg ${btc.fundingCfg})`);
    }
    const r = await ensureCreated("ethMarket", () => mk("ETH").market, (a) => { mk("ETH").market = a; }, MARKET_SIZE, P,
      (b) => accountKind(b) === "market", (kp) => ({ ixs: [build(kp.publicKey)], signers: [] }));
    if (!r.key) return `TODO create ETH/USD at $${U(spot.ETH.px)} (im ${btc.imBps} mm ${btc.mmBps} liqFee ${btc.liqFeeBps} tradeFee ${feeBps} maxMove ${btc.maxMoveBps} maxStaleness ${btc.maxStaleness} fundingCfg ${btc.fundingCfg} rewardBps ${ETH_REWARD_BPS}${useReward ? " + own RewardCfg mirroring BTC's" : ""}); its id will be ${dex.nextMarketId}`;
    const e = await market(r.key);
    Object.assign(mk("ETH"), { marketId: e.marketId.toString(), oracleAuth: e.oracleAuth.toBase58(), tradeFeeBps: Number(e.tradeFeeBps), rewardBps: Number(e.rewardBps), initPrice: mk("ETH").initPrice ?? e.markPrice.toString(), createdAt: mk("ETH").createdAt ?? new Date().toISOString() });
    if (LIVE) save();
    ck.ok(e.dex.equals(DEX) && e.statusName === "Active" && e.oracleAuth.equals(btc.oracleAuth) && !!e.marketAdmin?.equals(O), "ETH market: on the DEX, Active, same oracle key, funder admin");
    ck.ok(e.imBps === btc.imBps && e.mmBps === btc.mmBps && e.liqFeeBps === btc.liqFeeBps && e.maxMoveBps === btc.maxMoveBps && e.maxStaleness === btc.maxStaleness
      && e.maxInsDrawBps === btc.maxInsDrawBps && e.maxOi === btc.maxOi && e.minMm === btc.minMm && e.exitWindow === btc.exitWindow && e.fundingCfg === btc.fundingCfg, "ETH market: risk params + fundingCfg identical to BTC");
    // fee params are immutable once created: a fresh market must match the request; an existing one is reported as-is
    if (r.created) ck.ok(e.tradeFeeBps === feeBps && e.rewardBps === ETH_REWARD_BPS, `ETH market: created with tradeFeeBps ${e.tradeFeeBps}, rewardBps ${e.rewardBps}`);
    else if (e.tradeFeeBps !== feeBps || e.rewardBps !== ETH_REWARD_BPS) ck.note(`ETH market already exists with tradeFeeBps ${e.tradeFeeBps} / rewardBps ${e.rewardBps} (immutable); the configured ${feeBps} / ${ETH_REWARD_BPS} is ignored`);
    console.log(`    ETH fees: tradeFeeBps ${e.tradeFeeBps}, rewardBps ${e.rewardBps} -> ${Number(e.tradeFeeBps * e.rewardBps) / 1e4} bps to the reward module, ${Number(e.tradeFeeBps * (BPS_DEN - e.rewardBps)) / 1e4} bps to ${e.fundingCfg !== 0n ? "Dex.totalSurplus" : "the market insurance"}`);
    let rw = "";
    if (e.rewardBps > 0n) {
      // ---- reward module wiring, exactly like BTC's cfg (same target mint / burn mode / epoch params)
      const CFG = new PublicKey(mk("ETH").rewardCfg);
      const auth = deriveRewAuth(RM, CFG)[0];
      ck.ok(e.rewardRecipient.equals(auth), "ETH market: rewardRecipient = PDA(rewm, ETH reward cfg)");
      const bc = parseRewardCfg((await acct(conn, BTC_CFG))!);
      const cfgBuf = await acct(conn, CFG);
      if (!cfgBuf || accountKind(cfgBuf) !== "rewardCfg") {
        if (!LIVE) rw = "; TODO reward cfg: 3 token accounts + [createAccount(cfg) + InitReward] in one tx";
        else {
          if (!cfgKp) throw new Error(`ETH reward cfg ${CFG.toBase58()} is not initialised and its keypair file ${cfgPath} is missing`);
          const tok = async (name: "quoteVault" | "targetEscrow" | "burnSink", mint: PublicKey) => {
            if (mk("ETH")[name] && (await acct(conn, new PublicKey(mk("ETH")[name])))) return new PublicKey(mk("ETH")[name]);
            const a = await splCreateAccount(conn, funder, mint, auth, Keypair.generate());
            mk("ETH")[name] = a.toBase58(); save(); setupTxs++;
            return a;
          };
          const quoteVault = await tok("quoteVault", MINT), targetEscrow = await tok("targetEscrow", bc.targetMint);
          const burnSink = bc.burnMode === 1 ? await tok("burnSink", bc.targetMint) : undefined;
          const rent = await conn.getMinimumBalanceForRentExemption(REWARD_CFG_SIZE);
          await send("createAccount(cfg) + InitReward (ETH)", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: CFG, lamports: rent, space: REWARD_CFG_SIZE, programId: RM }),
            rewardInit(RM, { cfg: CFG, mktAdmin: O, percolator: P, dex: DEX, market: r.key, quoteMint: MINT, quoteVault, targetMint: bc.targetMint, targetEscrow, burnSink, burnMode: bc.burnMode as 0 | 1,
              epochSlots: bc.epochSlots, minBatchQuote: bc.minBatchQuote, reserveRateE6: bc.reserveRateE6 })], [cfgKp]);
          await waitFor(conn, CFG, (b) => accountKind(b) === "rewardCfg", "ETH reward cfg");
          rw = "; reward cfg initialised";
        }
      }
      const cb = await acct(conn, CFG);
      if (cb && accountKind(cb) === "rewardCfg") {
        const c = parseRewardCfg(cb);
        ck.ok(c.market.equals(r.key) && c.dex.equals(DEX) && c.percolator.equals(P) && c.targetMint.equals(bc.targetMint) && c.burnMode === bc.burnMode
          && c.epochSlots === bc.epochSlots && c.minBatchQuote === bc.minBatchQuote && (c.reserveRateE6 === bc.reserveRateE6 || c.activeEpochId > 0n || bc.activeEpochId > 0n), `ETH reward cfg ${CFG.toBase58().slice(0, 8)}… bound to the ETH market, same target mint / burn mode / epoch params as BTC's`);
        rw ||= "; reward cfg ready";
      }
    }
    return `${r.created ? "created" : "exists"} ${r.key.toBase58()} id ${e.marketId} mark $${U(e.markPrice)} oracle age ${BigInt(await conn.getSlot("confirmed")) - e.lastOracleSlot}${rw}`;
  });
  const ETH_MKT = pub(mk("ETH").market);
  const MKT: Record<Sym, PublicKey | null> = { BTC: BTC_MKT, ETH: ETH_MKT };
  const idOf = (s: Sym) => BigInt(mk(s).marketId);
  if (ETH_MKT) { const e = await market(ETH_MKT); if (BigInt(await conn.getSlot("confirmed")) - e.lastOracleSlot > (e.maxStaleness * 8n) / 10n) throw new Error("ETH oracle is older than 0.8 x maxStaleness: start the ETH keeper (LEAN_SYMBOL=ETH) first"); }

  /** the floor in force: max(configured, 5 x the highest trade fee of the AMM's markets) */
  const floorBps = () => {
    const fees = [btc.tradeFeeBps, mk("ETH").tradeFeeBps !== undefined ? BigInt(mk("ETH").tradeFeeBps) : (ETH_TRADE_FEE_BPS ?? btc.tradeFeeBps)];
    const byFee = FLOOR_FEE_MULT * fees.reduce((a, b) => (a > b ? a : b));
    return FLOOR_CFG > byFee ? FLOOR_CFG : byFee;
  };
  mk("BTC").maxMoveBps ??= Number(btc.maxMoveBps);
  if (ETH_MKT) mk("ETH").maxMoveBps ??= Number((await market(ETH_MKT)).maxMoveBps);

  // ================================================================ 2. Custom FEED accounts (+ keep them fresh for this run)
  await step("2 AMM feed accounts (Custom FEED, written by the oracle key)", async () => {
    if (!FEEDP) return "TODO (needs feedProgram)";
    const out: string[] = [];
    for (const s of ["BTC", "ETH"] as Sym[]) {
      if (!MKT[s]) { out.push(`${s}: TODO after the market exists`); continue; }
      const r = await ensureCreated(`${s}Feed`, () => mk(s).ammFeed?.account, (a) => { mk(s).ammFeed = { kind: "custom", feedType: FEED_TYPE.CUSTOM, account: a, program: FEEDP.toBase58(), authority: btc.oracleAuth.toBase58() }; },
        CUSTOM_FEED_ACCOUNT_SIZE, FEEDP, (b) => b.length === CUSTOM_FEED_ACCOUNT_SIZE && b.readUInt32LE(0) === MAGIC.FEED,
        async (kp) => ({ ixs: [customFeedWrite(FEEDP, { feed: kp.publicKey, authority: oracle!.publicKey, price: clampFeedToMark(spot[s].px, (await market(MKT[s]!)).markPrice, (await market(MKT[s]!)).maxMoveBps, floorBps()), publishSlot: BigInt(await conn.getSlot("confirmed")) })], signers: [oracle!] }));
      if (!r.key) { out.push(`${s}: TODO create + first write in one tx`); continue; }
      const info = (await conn.getAccountInfo(r.key, "confirmed"))!;
      const b = Buffer.from(info.data);
      ck.ok(info.owner.equals(FEEDP) && new PublicKey(b.subarray(32, 64)).equals(btc.oracleAuth), `${s} feed ${r.key.toBase58().slice(0, 8)}… owned by the feed program, write authority = oracle key`);
      const age = BigInt(await conn.getSlot("confirmed")) - b.readBigUInt64LE(24), maxAge = (await market(MKT[s]!)).maxStaleness;
      if (age > maxAge / 2n && LIVE) {   // normally the oracle keeper writes it with every push; only touch it when it is getting old
        const mkNow = await market(MKT[s]!), fpx = clampFeedToMark(spot[s].px, mkNow.markPrice, mkNow.maxMoveBps, floorBps());
        await send(`refresh ${s} feed`, [customFeedWrite(FEEDP, { feed: r.key, authority: oracle!.publicKey, price: fpx, publishSlot: BigInt(await conn.getSlot("confirmed")) })], [oracle!], false);
        out.push(`${s}: ${r.key.toBase58()} was ${age} slots old -> rewritten at $${U(fpx)}`);
      } else out.push(`${s}: ${r.created ? "created" : "exists"} ${r.key.toBase58()} price $${U(b.readBigUInt64LE(8))} age ${age} slots`);
    }
    return out.join("; ");
  });

  // ================================================================ 3. OracleAmm ctx [BTC, ETH]
  // Spread params are derived from the FLOOR (the matcher has no minimum-spread field):
  //   tightest increasing edge = baseSpread - crossBeta, tightest reducing edge = reduceSpread - maxSkew  (oracleAmmMinHalfSpreadBps)
  // so base = reduce = floor + max(maxSkew, crossBeta) keeps BOTH >= floor (on-chain also needs reduce <= base).
  const FLOOR = floorBps();
  const skewD = envBig("AMM_MAX_SKEW_BPS", 5n), crossD = BigInt(env("AMM_CROSS_BETA_BPS", "5"));
  const spreadD = FLOOR + (skewD > crossD ? skewD : crossD);
  const ammParams = {
    baseSpreadBps: envBig("AMM_BASE_SPREAD_BPS", spreadD), reduceSpreadBps: envBig("AMM_REDUCE_SPREAD_BPS", spreadD), maxSkewBps: skewD,
    impactBps: envBig("AMM_IMPACT_BPS", 5n), confMultBps: envBig("AMM_CONF_MULT_BPS", 10_000n), maxUtilBps: envBig("AMM_MAX_UTIL_BPS", 20_000n),
    // EV+ extras (3faf5b3): they only widen inventory-increasing quotes (crossBeta also tightens a cross-hedging fill)
    crossBetaBps: Number(crossD), toxicFlowMaxBps: Number(env("AMM_TOXIC_FLOW_MAX_BPS", "20")), basisSurchargeBps: Number(env("AMM_BASIS_SURCHARGE_BPS", "10000")),
    quadImpactBps: Number(env("AMM_QUAD_IMPACT_BPS", "20")), volMultBps: Number(env("AMM_VOL_MULT_BPS", "10000")), ewmaDecaySlots: Number(env("AMM_EWMA_DECAY_SLOTS", "150")),
  };
  const CORR_GROUP = Number(env("AMM_CORR_GROUP", "1"));   // BTC and ETH share one correlated-beta group
  if (oracleAmmMinHalfSpreadBps(ammParams) < FLOOR) throw new Error(`AMM params break the minimum half-spread: min(base ${ammParams.baseSpreadBps} - crossBeta ${ammParams.crossBetaBps}, reduce ${ammParams.reduceSpreadBps} - maxSkew ${ammParams.maxSkewBps}) = ${oracleAmmMinHalfSpreadBps(ammParams)} bps < floor ${FLOOR} bps`);
  if (FLOOR + 2n >= btc.maxMoveBps) throw new Error(`floor ${FLOOR} bps does not fit inside the market's maxMoveBps ${btc.maxMoveBps} price band`);
  await step("3 OracleAmm ctx [BTC, ETH]", async () => {
    const ready = !!AMM && !!ETH_MKT && !!mk("BTC").ammFeed && !!mk("ETH").ammFeed;
    const lpTarget = targetOf("ammLp");
    const capPerMkt = (lpTarget * ammParams.maxUtilBps / BPS_DEN) / 2n;                         // per-market notional cap at the funded equity
    const px = { BTC: btc.markPrice > spot.BTC.px ? btc.markPrice : spot.BTC.px, ETH: spot.ETH.px };
    const inv = (s: Sym) => envBig(`AMM_${s}_MAX_INV`, (capPerMkt * 95n / 100n) * POS_SCALE / px[s]);
    const fillBtc = envBig("AMM_BTC_MAX_FILL", 200n);
    const fill = { BTC: fillBtc, ETH: envBig("AMM_ETH_MAX_FILL", ((fillBtc * px.BTC / px.ETH) / 100n) * 100n) };
    const plan = (["BTC", "ETH"] as Sym[]).map((s) => `${s} maxInv ${inv(s)} (~$${U(inv(s) * px[s] / POS_SCALE)}) maxFill ${fill[s]} (~$${U(fill[s] * px[s] / POS_SCALE)})`).join(", ");
    const pdesc = `baseSpread ${ammParams.baseSpreadBps} reduceSpread ${ammParams.reduceSpreadBps} maxSkew ${ammParams.maxSkewBps} impact ${ammParams.impactBps} confMult ${ammParams.confMultBps} maxUtil ${ammParams.maxUtilBps} crossBeta ${ammParams.crossBetaBps} toxicFlowMax ${ammParams.toxicFlowMaxBps} basisSurcharge ${ammParams.basisSurchargeBps} quadImpact ${ammParams.quadImpactBps} volMult ${ammParams.volMultBps} ewmaDecaySlots ${ammParams.ewmaDecaySlots} corrGroup ${CORR_GROUP}`;
    if (!ready && !m.ammVault?.oracleAmm) return `TODO create ctx: ${pdesc}; ${plan}`;
    const maxFeedAge = envBig("AMM_MAX_FEED_AGE", btc.maxStaleness), maxConfBps = envBig("AMM_MAX_CONF_BPS", 100n);
    const r = await ensureCreated("oracleAmmCtx", () => X.oracleAmmCtx, (a) => { X.oracleAmmCtx = a; }, ORACLE_AMM_CTX_SIZE_V1 /* this script targets the 3faf5b3 matcher; b8208ca = lean-mainnet-r4-amm-b8208ca.ts */, AMM!,
      (b) => b.readUInt32LE(0) === MAGIC.MRET, (kp) => ({ signers: [], ixs: [oracleAmmInit(AMM!, { ctx: kp.publicKey, owner: O, ...ammParams,
        markets: (["BTC", "ETH"] as Sym[]).map((s) => ({ marketId: idOf(s), feed: new PublicKey(mk(s).ammFeed.account), feedType: mk(s).ammFeed.feedType, corrGroup: CORR_GROUP, maxInvQty: inv(s), maxFillQty: fill[s], maxFeedAge, maxConfBps })) })] }));
    if (!r.key) return `TODO create ctx: ${pdesc}; ${plan}`;
    let info = (await conn.getAccountInfo(r.key, "confirmed"))!;
    let c = parseOracleAmmCtx(Buffer.from(info.data));
    // The ON-CHAIN params of an existing ctx are authoritative: a re-run with different / missing AMM_* env must not
    // silently rewrite the live vault's quoting. They are only changed with the explicit --sync-amm-params flag.
    const want: [keyof typeof ammParams, bigint][] = (Object.keys(ammParams) as (keyof typeof ammParams)[]).map((k) => [k, BigInt(ammParams[k])]);
    const diff = want.filter(([k, v]) => (c as any)[k] !== v);
    let synced = "";
    if (diff.length) {
      synced = `; params ${diff.map(([k, v]) => `${k} ${(c as any)[k]} -> ${v}`).join(", ")}`;
      if (!SYNC_AMM) { ck.note(`on-chain AMM params differ from the configured ones (${synced.slice(9)}) — left as they are; pass --sync-amm-params to apply`); synced = ""; }
      else if (!LIVE) synced = `; TODO UpdateOracleAmm:${synced.slice(8)}`;
      else {
        await send("UpdateOracleAmm (sync params)", [oracleAmmUpdate(AMM!, { ctx: r.key, owner: O, ...ammParams, paused: c.paused })]);
        await waitFor(conn, r.key, (b) => { const n = parseOracleAmmCtx(b); return want.every(([k, v]) => (n as any)[k] === v); }, "ctx params");
        info = (await conn.getAccountInfo(r.key, "confirmed"))!; c = parseOracleAmmCtx(Buffer.from(info.data));
      }
    }
    ck.ok(info.owner.equals(AMM!) && !!c.owner?.equals(O) && !c.paused, "OracleAmm ctx: owned by the matcher program, ctx owner = funder, not paused");
    // ---- minimum half-spread: structural bound from the ON-CHAIN params + a sampled sweep of the quote function
    const minHs = oracleAmmMinHalfSpreadBps(c);
    ck.ok(minHs >= FLOOR, `AMM minimum half-spread: min(base ${c.baseSpreadBps} - crossBeta ${c.crossBetaBps}, reduce ${c.reduceSpreadBps} - maxSkew ${c.maxSkewBps}) = ${minHs} bps >= floor ${FLOOR} bps (= max(${FLOOR_CFG}, ${FLOOR_FEE_MULT} x tradeFeeBps))`);
    const sweep = sweepFloor(c, FLOOR, { BTC: btc.markPrice, ETH: (await market(ETH_MKT!)).markPrice }, btc.maxMoveBps);
    ck.ok(sweep.bad === 0, `AMM quote sweep: ${sweep.n} quotes (both markets x both sides x inventory -max..+max x other-leg hedge/amplify x flow/vol state x feed at both band edges) — tightest half-spread ${sweep.minBps.toFixed(2)} bps over the worst-of-two reference, none below ${FLOOR} bps`);
    m.ammMinHalfSpreadBps ??= Number(FLOOR_CFG);
    X.ammFloor = { floorBps: Number(FLOOR), feedBandBps: Number(oracleAmmFeedBandBps(btc.maxMoveBps, FLOOR)), structuralMinBps: Number(minHs) }; if (LIVE) save();
    ck.ok(c.allowedCount === 2 && c.allowedMarkets[0] === idOf("BTC") && c.allowedMarkets[1] === idOf("ETH"), `OracleAmm ctx: immutable allowlist = [BTC ${idOf("BTC")}, ETH ${idOf("ETH")}]`);
    ck.ok((["BTC", "ETH"] as Sym[]).every((s, i) => c.slots[i].feedAccount.toBase58() === mk(s).ammFeed.account && c.slots[i].feedOwner.equals(FEEDP!) && c.slots[i].feedType === mk(s).ammFeed.feedType), "OracleAmm ctx: each market pinned to its feed account + feed program");
    return `${r.created ? "created" : "exists"} ${r.key.toBase58()} spread ${c.baseSpreadBps}/${c.reduceSpreadBps} skew ${c.maxSkewBps} impact ${c.impactBps} util ${c.maxUtilBps} crossBeta ${c.crossBetaBps} toxicFlowMax ${c.toxicFlowMaxBps} basisSurcharge ${c.basisSurchargeBps} quadImpact ${c.quadImpactBps} volMult ${c.volMultBps} ewmaDecaySlots ${c.ewmaDecaySlots}; `
      + c.slots.map((s, i) => `${i ? "ETH" : "BTC"} maxInv ${s.maxInvQty} maxFill ${s.maxFillQty} maxFeedAge ${s.maxFeedAge} corrGroup ${s.corrGroup}`).join(", ") + synced;
  });
  const CTX = pub(X.oracleAmmCtx);

  // ================================================================ 4. re-bind the existing LP portfolio
  await step("4 SetPortfolioMatcher: AMM LP -> OracleAmm ctx", async () => {
    const lp = await portfolio(PFL.lp);
    if (!CTX) return `TODO re-bind LP ${PFL.lp.toBase58()} (now bound to ${lp.matcherCtx.toBase58().slice(0, 8)}…, inventory ${lp.legs.filter((l) => l.rawBasis > 0n).map((l) => `${l.sideName} ${l.rawBasis} @id ${l.marketId}`).join(", ") || "flat"})`;
    let did = false;
    if (!lp.matcherCtx.equals(CTX)) {
      if (!LIVE) return `TODO re-bind LP from ${lp.matcherCtx.toBase58().slice(0, 8)}… to ${CTX.toBase58().slice(0, 8)}…`;
      await send("SetPortfolioMatcher", [setPortfolioMatcher(P, { portfolio: PFL.lp, owner: O, matcherCtx: CTX })]);
      await waitFor(conn, PFL.lp, (b) => parsePortfolio(b).matcherCtx.equals(CTX), "LP re-bound");
      did = true;
    }
    {   // (re)write the manifest description of the vault from the ON-CHAIN ctx: first bind, and whenever its params changed
      const c = parseOracleAmmCtx((await acct(conn, CTX))!);
      const prevJson = JSON.stringify(m.ammVault);
      const createdAt = m.ammVault.oracleAmm ? m.ammVault.createdAt : new Date().toISOString();
      if (!m.ammVault.oracleAmm) m.ammVaultPropAmm ??= m.ammVault;   // keep the retired PropAMM description
      m.ammVault = { kind: "OracleAmm", matcherProgram: AMM!.toBase58(), ctx: CTX.toBase58(), lpPortfolio: PFL.lp.toBase58(), ownerKey: m.ammVaultPropAmm.ownerKey,
        baseSpreadBps: Number(c.baseSpreadBps), reduceSpreadBps: Number(c.reduceSpreadBps), maxSkewBps: Number(c.maxSkewBps), impactBps: Number(c.impactBps), confMultBps: Number(c.confMultBps), maxUtilBps: Number(c.maxUtilBps),
        crossBetaBps: Number(c.crossBetaBps), toxicFlowMaxBps: Number(c.toxicFlowMaxBps), basisSurchargeBps: Number(c.basisSurchargeBps), quadImpactBps: Number(c.quadImpactBps), volMultBps: Number(c.volMultBps), ewmaDecaySlots: Number(c.ewmaDecaySlots),
        halfSpreadBps: Number(c.baseSpreadBps), minHalfSpreadBps: Number(floorBps()), allowedMarketIds: c.allowedMarkets.map(String),
        markets: c.slots.map((s, i) => ({ symbol: i ? "ETH" : "BTC", marketId: s.marketId.toString(), market: mk(i ? "ETH" : "BTC").market, feedType: s.feedType, feedAccount: s.feedAccount.toBase58(), feedProgram: s.feedOwner.toBase58(), corrGroup: s.corrGroup, maxInvQty: s.maxInvQty.toString(), maxFillQty: s.maxFillQty.toString(), maxFeedAge: s.maxFeedAge.toString() })),
        oracleAmm: true, createdAt };
      m.prizes.ammLp = PFL.lp.toBase58(); m.prizes.ethInsurance = mk("ETH").market; m.prizes.userCross = m.prizes.userLong;
      if (LIVE && JSON.stringify(m.ammVault) !== prevJson) save();
    }
    const after = await portfolio(PFL.lp);
    ck.ok(after.matcherCtx.equals(CTX), `LP ${PFL.lp.toBase58().slice(0, 8)}… is bound to the OracleAmm ctx (inventory kept: ${after.legs.filter((l) => l.rawBasis > 0n).map((l) => `${l.sideName} ${l.rawBasis} @id ${l.marketId}`).join(", ") || "flat"})`);
    return did ? "re-bound" : "already bound";
  });

  // ================================================================ funding helpers (deposit-only, once per target)
  const mark = (t: string, rec: any) => { (t === "counterparty" ? (X.counterparty = { ...(X.counterparty ?? {}), ...rec }) : (X.targets[t] = { ...(X.targets[t] ?? {}), ...rec })); save(); };
  async function fundPortfolio(t: Target | "counterparty", k: PublicKey, goal: bigint, final: boolean): Promise<string> {
    const st = t === "counterparty" ? X.counterparty : X.targets[t];
    if (st?.funded) { const v = pflValue(await portfolio(k)); return `${t}: already funded (now $${U(v)}${t !== "counterparty" ? `, ${v >= goal ? "+" : "-"}$${U(v >= goal ? v - goal : goal - v)} vs target` : ""})`; }
    if (!LIVE) { const v = pflValue(await portfolio(k)); return `${t}: TODO deposit $${U(goal > v ? goal - v : 0n)} -> $${U(goal)}`; }
    let dep = 0n, v = pflValue(await refreshed(k, true));
    for (let i = 0; i < 3 && v < goal; i++) {           // an oracle push between the read and the deposit can leave a few micro short: top up again
      const add = goal - v;
      const capBefore = (await portfolio(k)).capital;
      await send(`deposit $${U(add)} -> ${t}`, [depositCollateral(P, V, { portfolio: k, depositor: O, sourceToken: fTok, amount: add })]);
      dep += add;
      // NEVER decide on a stale read: wait until the confirmed deposit is VISIBLE (capital up by exactly `add`, or more
      // if a refresh realized PnL) before measuring again — otherwise a lagging RPC could trigger a second deposit.
      await waitFor(conn, k, (b) => parsePortfolio(b).capital >= capBefore + add, `${t} deposit to become visible`, 90);
      v = pflValue(await refreshed(k, true));
    }
    if (final) mark(t, { funded: true, targetMicro: goal.toString(), valueAfterFundingMicro: v.toString(), fundedAt: new Date().toISOString() });
    else mark(t, { prefundedMicro: (BigInt(st?.prefundedMicro ?? "0") + dep).toString() });
    return `${t}: deposited $${U(dep)} -> value $${U(v)}${v > goal ? ` (ABOVE the ${final ? "target" : "pre-fund level"} by $${U(v - goal)}, nothing withdrawn)` : ""}`;
  }

  // ================================================================ 5. insurance
  await step("5 insurance: ETH receipt (created funded) + BTC top-up", async () => {
    const out: string[] = [];
    // ETH: the receipt is created together with its full deposit (atomic) — existing receipt == funded
    if (!ETH_MKT) out.push(`ethInsurance: TODO deposit $${U(targetOf("ethInsurance"))} into a new receipt`);
    else {
      const r = await ensureCreated("ethInsReceipt", () => mk("ETH").insReceipt, (a) => { mk("ETH").insReceipt = a; }, INS_RECEIPT_SIZE, P, (b) => accountKind(b) === "insReceipt",
        (kp) => ({ signers: [], ixs: [depositInsurance(P, V, { market: ETH_MKT, receipt: kp.publicKey, lp: O, sourceToken: fTok, amount: targetOf("ethInsurance") })] }));
      if (!r.key) out.push(`ethInsurance: TODO deposit $${U(targetOf("ethInsurance"))} into a new receipt`);
      else {
        const e = await market(ETH_MKT), rc = parseInsReceipt((await acct(conn, r.key))!), v = insValue(rc.shares, e);
        ck.ok(rc.owner.equals(O) && rc.market.equals(ETH_MKT), "ETH insurance receipt: funder-owned, on the ETH market");
        if (!X.targets.ethInsurance?.funded && LIVE) mark("ethInsurance", { funded: true, targetMicro: targetOf("ethInsurance").toString(), valueAfterFundingMicro: v.toString(), fundedAt: new Date().toISOString() });
        out.push(`ethInsurance: receipt ${r.key.toBase58()} ${r.created ? "created" : "exists"} value $${U(v)} (market pool $${U(e.insurance)})`);
      }
    }
    // BTC: top up the existing receipt
    const R = new PublicKey(m.insReceipt);
    const val = async () => insValue(parseInsReceipt((await acct(conn, R))!).shares, await market(BTC_MKT));
    let v = await val();
    const goal = targetOf("btcInsurance");
    if (X.targets.btcInsurance?.funded) out.push(`btcInsurance: already funded (now $${U(v)})`);
    else if (!LIVE) out.push(`btcInsurance: TODO deposit $${U(goal > v ? goal - v : 0n)} -> $${U(goal)}`);
    else {
      const add = goal > v ? goal - v : 0n;
      if (add > 0n) {
        await send(`deposit $${U(add)} -> BTC insurance`, [depositInsurance(P, V, { market: BTC_MKT, receipt: R, lp: O, sourceToken: fTok, amount: add })]);
        for (let j = 0; j < 90 && (await val()) === v; j++) await sleep(700);
        if ((await val()) === v) throw new Error("BTC insurance deposit confirmed but is not visible yet — re-run (the top-up will not be repeated blindly: the receipt value is re-read)");
        v = await val();
      }
      mark("btcInsurance", { funded: true, targetMicro: goal.toString(), valueAfterFundingMicro: v.toString(), fundedAt: new Date().toISOString() });
      out.push(`btcInsurance: deposited $${U(add)} -> receipt value $${U(v)}${v > goal ? ` (ABOVE target by $${U(v - goal)})` : ""}`);
    }
    return out.join("; ");
  });

  // ================================================================ 6/7. vault (exact) + pre-fund user / LP / counterparty
  await step("6 vault portfolio top-up", () => fundPortfolio("vaultPortfolio", PFL.vault, targetOf("vaultPortfolio"), true));
  await step("7 pre-fund user + AMM LP (target - reserve) and the counterparty", async () => {
    const out: string[] = [];
    for (const [t, k] of [["userCross", PFL.user], ["ammLp", PFL.lp]] as [Target, PublicKey][]) {
      if (X.targets[t]?.funded || X.targets[t]?.prefundedMicro !== undefined) out.push(`${t}: ${X.targets[t]?.funded ? "already funded" : "already pre-funded"}`);
      else out.push(await fundPortfolio(t, k, targetOf(t) - RESERVE, false));
    }
    if (X.counterparty?.funded) out.push("counterparty: already funded");
    else out.push(await fundPortfolio("counterparty", PFL.cp, cpTarget, true));
    return out.join("; ");
  });

  // ================================================================ 8. user cross: ETH SHORT vs counterparty ETH LONG
  await step(`8 user cross: ${Number(ETH_SHORT_QTY) / 1e6} ETH SHORT (user) vs LONG (counterparty)`, async () => {
    if (!ETH_MKT) return "TODO after the ETH market exists";
    const eid = idOf("ETH");
    const u = await portfolio(PFL.user), c = await portfolio(PFL.cp);
    const have = -legOf(u, eid);
    if (legOf(u, eid) > 0n || have > ETH_SHORT_QTY || legOf(c, eid) !== have) throw new Error(`unexpected ETH legs: user ${legOf(u, eid)}, counterparty ${legOf(c, eid)} — investigate`);
    if (have < ETH_SHORT_QTY) {
      if (!LIVE) return `TODO bilateral Trade OPEN ${ETH_SHORT_QTY - have} (user short / counterparty long) at mark`;
      const { instructions } = await withLegRefresh(conn, [trade(P, { dex: DEX, market: ETH_MKT, longPortfolio: PFL.cp, longOwner: O, shortPortfolio: PFL.user, shortOwner: O, mode: TRADE_MODE.OPEN, qty: ETH_SHORT_QTY - have })], { percolator: P, matcher: new PublicKey(m.matcher) });
      const d0 = parseDex((await acct(conn, DEX))!), e0 = await market(ETH_MKT);
      await send("Trade OPEN ETH", instructions);
      await waitFor(conn, PFL.user, (b) => legOf(parsePortfolio(b), eid) === -ETH_SHORT_QTY, "user ETH short");
      const d1 = parseDex((await acct(conn, DEX))!), e1 = await market(ETH_MKT);
      const rew = e1.rewardAccrued - e0.rewardAccrued, sur = d1.totalSurplus - d0.totalSurplus, notional = (ETH_SHORT_QTY - have) * e1.markPrice / POS_SCALE;
      const fee = 2n * (notional * e1.tradeFeeBps / BPS_DEN);   // both sides pay tradeFeeBps
      X.ethTradeFeeSplit = { notionalMicro: notional.toString(), rewardMicro: rew.toString(), surplusMicro: sur.toString() }; save();
      ck.ok(rew + sur > 0n && rew + sur <= fee + 2n && rew + sur >= fee - 2n, `ETH trade fee = $${U(rew + sur)} on $${U(notional)} notional (${e1.tradeFeeBps} bps x 2 sides = $${U(fee)})`);
      const expRew = (rew + sur) * e1.rewardBps / BPS_DEN;
      ck.ok(rew >= expRew - 2n && rew <= expRew + 2n, `ETH fee split: $${U(rew)} -> market.rewardAccrued (rewardBps ${e1.rewardBps}), $${U(sur)} -> Dex.totalSurplus`);
    }
    const u2 = await portfolio(PFL.user), c2 = await portfolio(PFL.cp), bid = idOf("BTC");
    ck.ok(legOf(u2, eid) === -ETH_SHORT_QTY && legOf(c2, eid) === ETH_SHORT_QTY, `user is SHORT ${Number(ETH_SHORT_QTY) / 1e6} ETH, counterparty LONG the same`);
    ck.ok(legOf(u2, bid) > 0n && legOf(u2, bid) === -legOf(c2, bid), `user keeps its BTC LONG (${Number(legOf(u2, bid)) / 1e6} BTC), counterparty the opposite — funder net flat in both markets`);
    return have < ETH_SHORT_QTY ? "opened" : "already open";
  });

  // ================================================================ 9. smoke
  if (SMOKE) await step("9 smoke: single-signer taker vs the AMM vault (BTC, ETH, pair trade)", async () => {
    if (!LIVE) return "skipped in DRY";
    if (!CTX || !ETH_MKT) return "skipped (setup incomplete)";
    // The smoke must NEVER gate the remaining funding steps: on a live market a hunter fill between two of its reads
    // (or a cap / stale-mark reject) can make it throw. Record that as a failed check and carry on to steps 10-11.
    try { return await smoke(CTX, { BTC: BTC_MKT, ETH: ETH_MKT }, fTok); }
    catch (e) { ck.ok(false, `smoke aborted: ${errName(e)} — funding continues; re-run to repeat the smoke (the taker key is persisted, its float is recoverable)`); return "ABORTED (see FAIL above)"; }
  });

  // ================================================================ 10. exact final top-ups (user, LP)
  await step("10 final top-ups: user cross + AMM LP to the exact target", async () => {
    const out: string[] = [];
    for (const [t, k] of [["userCross", PFL.user], ["ammLp", PFL.lp]] as [Target, PublicKey][]) out.push(await fundPortfolio(t, k, targetOf(t), true));
    return out.join("; ");
  });

  // ================================================================ 11. report
  console.log("\n[11 final state]");
  if (LIVE) { await refreshed(PFL.user, true); await refreshed(PFL.lp, true); }
  const fin = await currentValues();
  let sum = 0n, sumFunded = 0n, allFunded = true;
  console.log(`  ${"target".padEnd(16)} ${"value now".padStart(12)} ${"target".padStart(12)} ${"at funding".padStart(12)}  address`);
  const addr: Record<Target, string> = { btcInsurance: `receipt ${m.insReceipt} (market ${m.market})`, ethInsurance: `receipt ${mk("ETH").insReceipt ?? "-"} (market ${mk("ETH").market ?? "-"})`, vaultPortfolio: PFL.vault.toBase58(), userCross: PFL.user.toBase58(), ammLp: `${PFL.lp.toBase58()} (ctx ${X.oracleAmmCtx ?? "-"})` };
  for (const t of TARGETS) {
    sum += fin[t];
    const f = X.targets[t]?.valueAfterFundingMicro; if (f === undefined) allFunded = false; else sumFunded += BigInt(f);
    console.log(`  ${t.padEnd(16)} ${U(fin[t]).padStart(12)} ${U(targetOf(t)).padStart(12)} ${(f === undefined ? "-" : U(BigInt(f))).padStart(12)}  ${addr[t]}`);
  }
  console.log(`  ${"TOTAL".padEnd(16)} ${U(sum).padStart(12)} ${U(TOTAL).padStart(12)} ${(allFunded ? U(sumFunded) : "-").padStart(12)}`);
  const cpv = await portfolio(PFL.cp);
  console.log(`  counterparty (not a prize) ${PFL.cp.toBase58()} value $${U(pflValue(cpv))} IM $${U(cpv.totalIm)} MM $${U(cpv.totalMm)}`);
  if (allFunded) {
    const dF = sumFunded > TOTAL ? sumFunded - TOTAL : TOTAL - sumFunded, dN = sum > TOTAL ? sum - TOTAL : TOTAL - sum;
    ck.ok(dF <= 10n, `targets summed to $${U(sumFunded)} when funded (target $${U(TOTAL)}, diff ${dF} micro-USDC)`);
    ck.ok(dN <= 1_000_000n, `targets sum to $${U(sum)} now (${sum >= TOTAL ? "+" : "-"}$${U(dN)} vs $${U(TOTAL)}: mark-to-market drift of the user/AMM positions + AMM spread income)`);
    const u = await portfolio(PFL.user);
    ck.ok(u.totalIm > 0n && pflValue(u) >= 2n * u.totalIm && pflValue(u) > 3n * u.totalMm, `user cross margin healthy: value $${U(pflValue(u))} vs IM $${U(u.totalIm)} / MM $${U(u.totalMm)} (legs ${u.legs.filter((l) => l.rawBasis > 0n).map((l) => `${l.sideName} ${l.rawBasis} @id ${l.marketId}`).join(", ")})`);
    ck.ok(pflValue(cpv) >= cpv.totalIm, `counterparty covers its initial margin ($${U(pflValue(cpv))} >= $${U(cpv.totalIm)})`);
    if (LIVE && !X.completedAt) { X.completedAt = new Date().toISOString(); X.totalUsd = U(TOTAL); save(); }
  } else console.log("  (not all targets funded yet)");
  if (LIVE) await consv("at the end");
  console.log(`\nR4-ETH ${LIVE ? "LIVE" : "DRY"}: ${ck.pass} ok, ${ck.fails.length} failed; setup transactions sent: ${setupTxs}`);
  if (ck.fails.length) { for (const f of ck.fails) console.log(`  FAILED: ${f}`); process.exit(1); }
}

// ------------------------------------------------------------------ minimum half-spread sweep (pure, uses the on-chain ctx params)
/** Sample the client replica of the on-chain quote over the state space and measure the half-spread actually quoted
 *  over the worst-of-two reference (ask / ref - 1, 1 - bid / ref). Feed positions cover the edges of the band the
 *  keepers confine the feed to (clampFeedToMark). Returns the tightest half-spread and how many samples are below the floor. */
function sweepFloor(c: OracleAmmCtx, floor: bigint, marks: Record<Sym, bigint>, maxMoveBps: bigint): { n: number; bad: number; minBps: number } {
  const band = oracleAmmFeedBandBps(maxMoveBps, floor);
  let n = 0, bad = 0, minBps = Infinity;
  const lg = (marketId: bigint, signed: bigint, lockedMm = 0n) => ({ index: 0, side: signed > 0n ? SIDE.LONG : signed < 0n ? SIDE.SHORT : SIDE.FLAT, sideName: "flat" as const, marketId, market: PublicKey.default,
    rawBasis: signed < 0n ? -signed : signed, entryK: 0n, posPnl: 0n, cachedMm: 0n, cachedIm: 0n, lastRefreshSlot: 0n, lockedMm });
  c.slots.forEach((slot, i) => {
    const other = c.slots[1 - i], mark = marks[i ? "ETH" : "BTC"];
    for (const invStep of [-10n, -7n, -4n, -1n, 0n, 1n, 4n, 7n, 10n]) for (const otherSide of [-1n, 0n, 1n]) for (const flow of [0n, 500_000n, 1_000_000n, 1_500_000n, 2_000_000n])
      for (const feedOff of [-band, 0n, band]) for (const buy of [true, false]) for (const qty of [1n, slot.maxFillQty]) {
        const inv = (slot.maxInvQty * invStep) / 10n;
        const legs = [lg(slot.marketId, inv), ...(other && otherSide !== 0n ? [lg(other.marketId, otherSide * other.maxInvQty, 50_000_000_000n)] : [])];
        const ctx: OracleAmmCtx = { ...c, slots: c.slots.map((s2, j) => (j === i ? { ...s2, flowEwmaBiased: flow, volEwmaBps: flow === 0n ? 0n : 37n, lastQuoteSlot: 1_000n, lastFeedPrice: mark } : s2)) };
        const feedP = mark + (mark * feedOff) / BPS_DEN;
        let q;
        try { q = oracleAmmQuote(ctx, { capital: 1_000_000_000_000n, totalLockedMm: 0n, legs }, { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: slot.marketId, maxQty: qty, markPrice: mark, maxMoveBps, feed: { price: feedP, conf: 0n }, slot: 1_010n }); }
        catch { continue; }                                   // a refused quote (cap reached / empty) is not a quote
        n++;
        // price-level test, exact in integers: ask >= ref + floor(ref * floor / 1e4), bid <= ref - floor(ref * floor / 1e4)
        const d = (q.refPrice * floor) / BPS_DEN;
        const okP = buy ? q.execPrice >= q.refPrice + d : q.execPrice <= q.refPrice - d;
        const bps = (Number(buy ? q.execPrice - q.refPrice : q.refPrice - q.execPrice) / Number(q.refPrice)) * 1e4;
        if (bps < minBps) minBps = bps;
        if (!okP) bad++;
      }
  });
  return { n, bad, minBps };
}

// ------------------------------------------------------------------ smoke
async function smoke(CTX: PublicKey, MKT: Record<Sym, PublicKey>, fTok: PublicKey): Promise<string> {
  const AMM = new PublicKey(m.oracleAmmMatcher);
  // the taker key is persisted (0600, never printed) BEFORE it is funded, so an interrupted run never strands its float
  const takerPath = `${MANI_PATH}.smoke-taker-keypair.json`;
  if (!fs.existsSync(takerPath)) fs.writeFileSync(takerPath, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  const taker = loadKp(takerPath);
  let TP = X.smokeTaker?.owner === taker.publicKey.toBase58() ? new PublicKey(X.smokeTaker.portfolio) : null;
  if (!TP || !(await acct(conn, TP))) {
    const a = await newAccountIx(conn, O, PORTFOLIO_SIZE, P);
    X.smokeTaker = { owner: taker.publicKey.toBase58(), portfolio: a.kp.publicKey.toBase58(), keyFile: "<manifest>.smoke-taker-keypair.json" }; save();
    await send("create smoke taker portfolio", [a.ix, initPortfolio(P, { dex: DEX, portfolio: a.kp.publicKey, owner: taker.publicKey })], [a.kp, taker], false);
    TP = a.kp.publicKey;
    await waitFor(conn, TP, (b) => accountKind(b) === "portfolio", "taker portfolio");
  }
  const tp0 = await portfolio(TP);
  if (openLegs(tp0).length) throw new Error("smoke taker still holds a position from an interrupted run — close it manually first");
  if (tp0.capital < TAKER_FUND) {
    await send("fund smoke taker", [depositCollateral(P, V, { portfolio: TP, depositor: O, sourceToken: fTok, amount: TAKER_FUND - tp0.capital })], [], false);
    await waitFor(conn, TP, (b) => parsePortfolio(b).capital >= TAKER_FUND, "taker funded");
  }
  const lp0 = pflValue(await refreshed(PFL.lp, true));
  const marks0 = { BTC: (await market(MKT.BTC)).markPrice, ETH: (await market(MKT.ETH)).markPrice };
  const idOf = (s: Sym) => BigInt(m.markets[s].marketId);

  /** predict the fill from pre-state with the client-side replica, send, and compare with what the matcher wrote */
  const fill = async (s: Sym, buy: boolean, qty: bigint, opts: { limit?: bigint; expectFail?: boolean } = {}) => {
    const r = await conn.getMultipleAccountsInfoAndContext([CTX, PFL.lp, MKT[s], new PublicKey(m.markets[s].ammFeed.account)], "confirmed");
    const ctx = parseOracleAmmCtx(Buffer.from(r.value[0]!.data)), lp = parsePortfolio(Buffer.from(r.value[1]!.data)), k = parseMarket(Buffer.from(r.value[2]!.data));
    const slot = oracleAmmSlotFor(ctx, k.marketId)!;
    const feed = readOracleFeed(slot.feedType, Buffer.from(r.value[3]!.data), slot.maxFeedAge, { slot: BigInt(r.context.slot), unixTs: BigInt(Math.floor(Date.now() / 1000)) });
    const ramping = k.lastRampSlot !== 0n && BigInt(r.context.slot) >= k.lastRampSlot && BigInt(r.context.slot) - k.lastRampSlot <= 150n;
    const predAt = (s2: bigint) => oracleAmmQuote(ctx, lp, { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: k.marketId, maxQty: qty, markPrice: k.markPrice, maxMoveBps: k.maxMoveBps, isRamping: ramping, feed, slot: s2 });
    const est = predAt(BigInt(r.context.slot) + 2n);
    const limit = opts.limit ?? (buy ? est.execPrice + est.execPrice / 200n : est.execPrice - est.execPrice / 200n);   // 0.5% slippage guard
    const ixs = await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: TP!, taker: taker.publicKey, lpPortfolio: PFL.lp, matcherProgram: AMM, matcherCtx: CTX,
      leg: { market: MKT[s], mode: TRADE_MODE.NETTED, takerIsLong: buy, maxQty: qty, limitPrice: limit } });
    const t0 = legOf(await portfolio(TP!), k.marketId);
    const sig = await send(`taker ${buy ? "buys" : "sells"} ${qty} ${s}`, ixs, [taker], false);   // ONLY the taker signs the trade (the funder is just the fee payer)
    // the vol / toxic-flow EWMAs decay per slot, so the exact quote depends on the LANDING slot: replay the predictor at it
    const landed = (await conn.getSignatureStatuses([sig])).value[0]?.slot;
    const pred = predAt(BigInt(landed ?? r.context.slot));
    const tpAfter = parsePortfolio(await waitFor(conn, TP!, (b) => legOf(parsePortfolio(b), k.marketId) !== t0, `${s} fill`));
    const q = parseOracleAmmCtx((await acct(conn, CTX))!).lastQuote;
    const st = oracleAmmSlotFor(parseOracleAmmCtx((await acct(conn, CTX))!), k.marketId)!;
    return { pred, got: q, delta: legOf(tpAfter, k.marketId) - t0, isReducing: pred.isReducing, stateOk: st.flowEwmaBiased === pred.next.flowEwmaBiased && st.volEwmaBps === pred.next.volEwmaBps };
  };

  const notes: string[] = [];
  for (const s of ["BTC", "ETH"] as Sym[]) {
    const id = idOf(s), q = SMOKE_QTY[s];
    const inv0 = legOf(await portfolio(PFL.lp), id);
    const firstBuy = inv0 <= 0n;                             // start on the inventory-INCREASING side so the unwind is always fillable
    // slippage guard: a limit on the wrong side of the quote is rejected by core (130) and costs nothing but the fee
    let rej = "no error";
    try { await fill(s, firstBuy, q, { limit: firstBuy ? (await market(MKT[s])).markPrice * 99n / 100n : (await market(MKT[s])).markPrice * 101n / 100n }); } catch (e) { rej = errName(e); }
    ck.ok(/^130 /.test(rej), `${s}: taker limit beyond the AMM quote is rejected (130 execPriceClamp) — got ${rej}`);
    const a = await fill(s, firstBuy, q);
    ck.ok(a.delta === (firstBuy ? q : -q) && legOf(await portfolio(PFL.lp), id) - inv0 === (firstBuy ? -q : q), `${s}: taker ${firstBuy ? "bought" : "sold"} ${Number(q) / 1e6} from the shared LP with ONE signature (LP inventory ${inv0} -> ${inv0 + (firstBuy ? -q : q)})`);
    ck.ok(a.got.execPrice === a.pred.execPrice && a.got.fillQty === a.pred.fillQty, `${s}: on-chain quote == client oracleAmmQuote() (exec $${U(a.got.execPrice)}, ${a.pred.isReducing ? "reducing" : "increasing"} fill, ref $${U(a.pred.refPrice)}, edge ${a.pred.edgeBps} bps = ${Object.entries(a.pred.parts).filter(([, v]) => v > 0n).map(([n, v]) => `${n} ${v}`).join(" + ")})`);
    ck.ok(a.stateOk, `${s}: adaptive vol / toxic-flow EWMA state written on-chain == predicted (flow ${a.pred.next.flowEwmaBiased}, vol ${a.pred.next.volEwmaBps} bps)`);
    const b = await fill(s, !firstBuy, q);
    ck.ok(b.delta === (firstBuy ? -q : q) && legOf(await portfolio(TP!), id) === 0n && legOf(await portfolio(PFL.lp), id) === inv0, `${s}: round trip closed — taker flat, LP back at inventory ${inv0}`);
    ck.ok(b.got.execPrice === b.pred.execPrice && b.isReducing, `${s}: the unwind was an inventory-REDUCING fill at the predicted price $${U(b.got.execPrice)}`);
    ck.ok(firstBuy ? a.got.execPrice >= b.got.execPrice : a.got.execPrice <= b.got.execPrice, `${s}: taker paid the spread (${firstBuy ? "bought" : "sold"} $${U(a.got.execPrice)}, ${firstBuy ? "sold" : "bought"} back $${U(b.got.execPrice)})`);
  }

  // multi-leg basket: the OracleAmm quotes ONE leg per CPI (k == 1) — a 2-leg TradeWithMatcher must be rejected (simulated only)
  {
    const two = tradeWithMatcher(P, { dex: DEX, takerPortfolio: TP!, taker: taker.publicKey, lpPortfolio: PFL.lp, matcherProgram: AMM, matcherCtx: CTX, extraAccounts: [new PublicKey(m.markets.BTC.ammFeed.account)],
      legs: [{ market: MKT.BTC, mode: TRADE_MODE.NETTED, takerIsLong: true, maxQty: SMOKE_QTY.BTC }, { market: MKT.ETH, mode: TRADE_MODE.NETTED, takerIsLong: false, maxQty: SMOKE_QTY.ETH }] });
    const { instructions } = await withLegRefresh(conn, [two], { percolator: P, matcher: AMM });
    const tx = new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(...instructions);
    const sim = await conn.simulateTransaction(tx);
    const code = customCode(JSON.stringify(sim.value.err));
    ck.ok(code === 103, `a 2-leg basket in ONE TradeWithMatcher is rejected by the OracleAmm (k == 1 only): simulated error ${code}`);
  }
  // pair trade = two single-leg TradeWithMatcher instructions in ONE transaction (atomic): long BTC + short ETH, then unwind
  {
    const lpB = legOf(await portfolio(PFL.lp), idOf("BTC")), lpE = legOf(await portfolio(PFL.lp), idOf("ETH"));
    const leg = (s: Sym, buy: boolean, other?: Sym) => oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: TP!, taker: taker.publicKey, lpPortfolio: PFL.lp, matcherProgram: AMM, matcherCtx: CTX,
      leg: { market: MKT[s], mode: TRADE_MODE.NETTED, takerIsLong: buy, maxQty: SMOKE_QTY[s] }, otherLegMarkets: other ? [MKT[other]] : undefined });
    const dedupe = (ixs: TransactionInstruction[]) => ixs.filter((ix, i) => ixs.findIndex((o) => o.programId.equals(ix.programId) && o.data.equals(ix.data) && o.keys.length === ix.keys.length && o.keys.every((k2, j) => k2.pubkey.equals(ix.keys[j].pubkey))) === i);
    const tB = legOf(await portfolio(TP!), idOf("BTC"));
    await send("pair: long BTC + short ETH (one tx)", dedupe([...(await leg("BTC", true)), ...(await leg("ETH", false, "BTC"))]), [taker], false);
    const t1 = parsePortfolio(await waitFor(conn, TP!, (b) => legOf(parsePortfolio(b), idOf("BTC")) !== tB, "pair open"));
    const l1 = await portfolio(PFL.lp);
    const gotB = legOf(t1, idOf("BTC")), gotE = legOf(t1, idOf("ETH"));
    ck.ok(gotB > 0n && gotE < 0n, `pair trade in ONE transaction (2 TradeWithMatcher ixs, 1 signer): taker LONG ${Number(gotB) / 1e6} BTC + SHORT ${Number(-gotE) / 1e6} ETH against the same LP`);
    ck.ok(legOf(l1, idOf("BTC")) === lpB - gotB && legOf(l1, idOf("ETH")) === lpE - gotE, `the shared LP took the other side of both legs (BTC ${lpB} -> ${legOf(l1, idOf("BTC"))}, ETH ${lpE} -> ${legOf(l1, idOf("ETH"))})`);
    // unwind: the taker now holds both legs, so withLegRefresh discovers them itself
    const un = async (s: Sym, buy: boolean, qty: bigint) => oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: TP!, taker: taker.publicKey, lpPortfolio: PFL.lp, matcherProgram: AMM, matcherCtx: CTX,
      leg: { market: MKT[s], mode: TRADE_MODE.NETTED, takerIsLong: buy, maxQty: qty } });
    await send("pair unwind (one tx)", dedupe([...(await un("BTC", false, gotB)), ...(await un("ETH", true, -gotE))]), [taker], false);
    const t2 = parsePortfolio(await waitFor(conn, TP!, (b) => legOf(parsePortfolio(b), idOf("BTC")) === 0n && legOf(parsePortfolio(b), idOf("ETH")) === 0n, "pair unwind"));
    const l2 = await portfolio(PFL.lp);
    ck.ok(openLegs(t2).length === 0 && legOf(l2, idOf("BTC")) === lpB && legOf(l2, idOf("ETH")) === lpE, "pair unwound in one transaction: taker flat, LP inventory restored");
  }

  // return the taker's float
  const flat = await realizeFlatLegs(conn, TP!, { percolator: P });
  if (flat.length) await send("realize taker flat legs", flat, [], false);
  await sleep(1500);
  const tpEnd = await portfolio(TP!);
  if (tpEnd.capital > 0n) {
    const { instructions } = await withLegRefresh(conn, [withdrawCollateral(P, V, { portfolio: TP!, owner: taker.publicKey, destToken: fTok, amount: tpEnd.capital })], { percolator: P, matcher: AMM });
    await send("return taker float", instructions, [taker], false);
  }
  notes.push(`taker float returned $${U(tpEnd.capital)} of $${U(TAKER_FUND)} (cost = spread + fees)`);
  const lp1 = pflValue(await refreshed(PFL.lp, true));
  const marks1 = { BTC: (await market(MKT.BTC)).markPrice, ETH: (await market(MKT.ETH)).markPrice };
  const same = marks0.BTC === marks1.BTC && marks0.ETH === marks1.ETH;
  if (same) ck.ok(lp1 >= lp0, `AMM LP did not lose value over the smoke at unchanged marks ($${U(lp0)} -> $${U(lp1)}, +$${U(lp1 - lp0)})`);
  else ck.note(`marks moved during the smoke; LP value $${U(lp0)} -> $${U(lp1)} (not comparable)`);
  return notes.join("; ");
}

main().then(() => process.exit(0)).catch((e) => { console.error("ERR", mask(String((e as Error)?.message ?? e)).replace(/\s+/g, " ").slice(0, 900)); process.exit(1); });
