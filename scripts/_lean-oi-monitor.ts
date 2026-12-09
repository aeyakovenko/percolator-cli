/** Poll the live mainnet bounty market; print a line whenever one of the 3 prize surfaces or the status changes.
 *  Output (grepped by a watcher): `HH:MM:SS [baseline|CHANGE] insurance=$.. | vaultPfl=$.. | userLong=$.. | status=.. | mark=$..`
 *  - market + both prize portfolios are read in ONE getMultipleAccountsInfo call (same-slot snapshot);
 *  - a prize portfolio's value = free capital + totalLockedMm, so opening/closing the prize position
 *    (collateral moving between free and locked margin) is NOT a change;
 *  - every account is validated (owner == manifest percolator program, size, magic); a mismatch or a
 *    missing market prints a [CHANGE] line with ` | ALERT=<reason>` appended instead of decoding garbage.
 *  MULTI-MARKET manifests (round-4 ETH expansion: `markets.ETH` present) switch to the multi-target line
 *    `BTC ins=$.. status=.. mark=$.. oi=L/S | ETH ins=$.. .. | vaultPfl=$.. | userCross=$.. | ammLp=$..`
 *  covering every market's insurance + status + OI, the vault portfolio, the user cross portfolio (capital + lockedMm,
 *  0.01 USDC) and the AMM LP (capital + lockedMm + posPnl; a [CHANGE] only on a >= $1 move, since every hunter fill
 *  moves it by cents). Mark / OI are printed but never trigger a line. Old single-market manifests are unchanged.
 *  AMM + REWARDS (multi-market manifests that declare them; read in the SAME getMultipleAccountsInfo call): when
 *  `ammVault.kind == "OracleAmm"` the line ENDS with ` | amm=live|PAUSED spread=B/Rbps feedAge=BTC:age/max,ETH:..`
 *  (ctx + each pinned custom feed; `STALE` when a feed is older than its maxFeedAge), and when reward cfgs are declared
 *  (`rewardCfg`, `markets.<SYM>.rewardCfg`) with ` | rewardPot=BTC:$..,ETH:$..` (Market.rewardAccrued + cfg.rolloverQuote).
 *  These fields are appended after the existing ones (before any ` | ALERT=`), so prefix greps keep working. A [CHANGE]
 *  fires on pause/unpause, any AMM parameter change, a feed going stale/fresh, a new reward epoch, or a broken account —
 *  not on feed age or pot growth. LEAN_MONITOR_EXTRAS=0 turns the extra fields off.
 *  Env: LEAN_MANIFEST (default lean-mainnet-r4.json), LEAN_RPC_URL (default mainnet Helius),
 *  LEAN_MARKET_SIZE (default manifest.marketSize ?? 416; use 400 for the round-3 layout), LEAN_POLL_MS (30000). */
import { errText } from "../src/lean/mask.js";
import { Connection, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import { LEAN_ABI, manifestAbi } from "../src/lean/abi.js";
import { decodePrizeSnapshot, decodeBountySnapshot, type BountyMarketSpec, type BountyPortfolioSpec, type BountyExtras } from "../src/lean/prize-monitor.js";

const rpc = process.env.LEAN_RPC_URL ?? `https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${process.env.HOME}/.helius`, "utf8").trim()}`;
const conn = new Connection(rpc, "confirmed");
const MANI = JSON.parse(fs.readFileSync(process.env.LEAN_MANIFEST ?? `${process.env.HOME}/percolator-cli/lean-mainnet-r4.json`, "utf8"));
const PROGRAM = new PublicKey(MANI.percolator);
const MARKET = new PublicKey(MANI.market);
// The 3 prize surfaces — watch these, NOT the DEX-vault total (hunters cycle their own collateral,
// which is noise). Theft = a prize actually shrinking: insurance, or either prize portfolio's capital+lockedMm.
const VAULT_PFL = new PublicKey(MANI.prizes.vaultPortfolio); // prize 2 (loose collateral)
const USER_LONG = new PublicKey(MANI.prizes.userLong); // prize 3 (long position)
// account sizes come from the manifest's ABI ("abi": "r4" default | "v2"): Market 416 / 400 B, OracleAmm ctx 1,744 / 1,712 B
const ABI = LEAN_ABI[manifestAbi(MANI)];
const MKT_SIZE = Number(process.env.LEAN_MARKET_SIZE ?? MANI.marketSize ?? ABI.sizes.market);
const POLL_MS = Number(process.env.LEAN_POLL_MS ?? 30_000);
const t = () => new Date().toISOString().slice(11, 19);

// multi-market mode: every market in manifest.markets (BTC first) + vault / user / AMM LP portfolios
const MULTI = MANI.markets && Object.keys(MANI.markets).some((k) => k !== "BTC" && MANI.markets[k]?.market);
const symbols: string[] = MULTI ? ["BTC", ...Object.keys(MANI.markets).filter((k) => k !== "BTC" && MANI.markets[k]?.market)] : [];
// v2 @ 1ec11db: the manifest records each market's birth-frozen insuranceAuth (null = zero key); a different on-chain value is an ALERT
// v2 @ a603814: the same for bufferAuth; a market deployed WITHOUT a buffer (bufferDeposited "0") is not reported as "buffer EMPTY"
const M_SPECS: BountyMarketSpec[] = symbols.map((s) => { const e = MANI.markets[s] ?? {}, ia = e.insuranceAuth, ba = e.bufferAuth;
  return { symbol: s, marketSize: MKT_SIZE, ...(e.market ? { key: new PublicKey(e.market) } : {}), ...(ABI.abi === "v2" && ia !== undefined ? { insuranceAuth: ia ? new PublicKey(ia) : null } : {}),
    ...(ABI.abi === "v2" && ba !== undefined ? { bufferAuth: ba ? new PublicKey(ba) : null } : {}), ...(ABI.abi === "v2" && e.bufferDeposited === "0" ? { bufferFloor: 0n } : {}),
    // 08abab6: a market with a funding cap shows its net funding since birth (needs the CreateMarket price)
    ...(ABI.abi === "v2" && e.initPrice !== undefined ? { initPrice: BigInt(e.initPrice) } : {}) }; });
const M_KEYS = symbols.map((s) => new PublicKey(s === "BTC" ? (MANI.markets.BTC?.market ?? MANI.market) : MANI.markets[s].market));
// round-5 manifests (scripts/lean-v2-deploy.ts): four prize portfolios that HOLD positions (long / short per market) — valued
// with their stored posPnl and keyed to whole dollars ("amm" mode), like the AMM LP. Older manifests: the two loose-collateral prizes.
// ROUND 7 (prizes.layout "cross-amm", scripts/lean-v2-deploy.ts PRIZE_LAYOUT=cross): ONE cross-margined user portfolio
// opened against the OracleAmm and the LP that carries its opposite inventory — both shown as POSITIONS: equity incl.
// the unsettled PnL at the present K, the legs, the leverage (src/lean/prize-monitor.ts "position").
const CROSS_LAYOUT = MANI.prizes.layout === "cross-amm" && MANI.prizes.userCross && MANI.prizes.ammLp;
const R5_PFLS = CROSS_LAYOUT ? [] : ["btcLong", "btcShort", "ethLong", "ethShort"].filter((n) => MANI.prizes[n]);
const P_SPECS: BountyPortfolioSpec[] = CROSS_LAYOUT ? [{ name: "userCross", mode: "position" }, { name: "ammLp", mode: "position" }]
  : R5_PFLS.length === 4 ? R5_PFLS.map((n) => ({ name: n, mode: "amm" as const }))
  : [{ name: "vaultPfl", mode: "collateral" }, { name: MANI.prizes.userCross ? "userCross" : "userLong", mode: "collateral" }];
const P_KEYS = CROSS_LAYOUT ? [new PublicKey(MANI.prizes.userCross), new PublicKey(MANI.prizes.ammLp)]
  : R5_PFLS.length === 4 ? R5_PFLS.map((n) => new PublicKey(MANI.prizes[n])) : [VAULT_PFL, new PublicKey(MANI.prizes.userCross ?? MANI.prizes.userLong)];
// the liquidation canary (scripts/lean-r7-canary.ts; manifest top level, NOT a prize): shown as its own position,
// after the prizes. A [CHANGE] when a leg of it changes — i.e. when it is liquidated.
if (MULTI && typeof MANI.canary?.portfolio === "string" && !MANI.canary.closedAt) { P_SPECS.push({ name: "canary", mode: "position" }); P_KEYS.push(new PublicKey(MANI.canary.portfolio)); }
if (!CROSS_LAYOUT && MULTI && (MANI.prizes.ammLp ?? MANI.ammVault?.lpPortfolio)) { P_SPECS.push({ name: "ammLp", mode: "amm" }); P_KEYS.push(new PublicKey(MANI.prizes.ammLp ?? MANI.ammVault.lpPortfolio)); }

// extras (same single read): OracleAmm ctx + its pinned custom feeds, and the reward cfg of every watched market
const EXTRAS_ON = MULTI && process.env.LEAN_MONITOR_EXTRAS !== "0";
const X_KEYS: PublicKey[] = []; const X_SPEC: BountyExtras = {};
const AV = MANI.ammVault;
if (EXTRAS_ON && AV?.ctx && AV.matcherProgram && (AV.kind === "OracleAmm" || AV.oracleAmm === true)) {
  const feeds = (AV.markets ?? []).filter((m: any) => m.feedAccount && (m.feedType ?? 0) === 0 && (m.feedProgram ?? MANI.feedProgram))
    .map((m: any) => ({ symbol: String(m.symbol ?? m.marketId), account: new PublicKey(m.feedAccount), program: new PublicKey(m.feedProgram ?? MANI.feedProgram) }));
  X_SPEC.amm = { program: new PublicKey(AV.matcherProgram), feeds, ctxSize: ABI.sizes.oracleAmmCtx };
  X_KEYS.push(new PublicKey(AV.ctx), ...feeds.map((f: any) => f.account));
}
if (EXTRAS_ON && MANI.rewardModule) {
  const rew = symbols.map((s, i) => ({ symbol: s, cfg: (s === "BTC" ? (MANI.markets.BTC?.rewardCfg ?? MANI.rewardCfg) : MANI.markets[s]?.rewardCfg) as string | undefined, market: M_KEYS[i] })).filter((r) => r.cfg);
  if (rew.length) {
    X_SPEC.rewards = rew.map((r) => ({ symbol: r.symbol, program: new PublicKey(MANI.rewardModule), market: r.market }));
    X_KEYS.push(...rew.map((r) => new PublicKey(r.cfg!)));
  }
}

// v2 @ 1ec11db, INSURANCE_AUTH=module deployments: our insurance prize is a module receipt's shares (pool + receipt per market)
if (EXTRAS_ON && ABI.abi === "v2" && MANI.insuranceModule) {
  const pools = symbols.map((s, i) => ({ s, e: MANI.markets[s], market: M_KEYS[i] })).filter((x) => x.e?.insPool && x.e?.insReceipt);
  if (pools.length) {
    X_SPEC.insPools = pools.map((x) => ({ symbol: x.s, program: new PublicKey(MANI.insuranceModule), pool: new PublicKey(x.e.insPool), market: x.market,
      ...(x.e.insCooldownSlots !== undefined ? { cooldownSlots: BigInt(x.e.insCooldownSlots) } : {}), ...(MANI.upgradeAuthority ? { owner: new PublicKey(MANI.upgradeAuthority) } : {}) }));
    X_KEYS.push(...pools.flatMap((x) => [new PublicKey(x.e.insPool), new PublicKey(x.e.insReceipt)]));
  }
}

let last = ""; let errStreak = 0;
async function tick() {
  try {
    const { context, value: infos } = await conn.getMultipleAccountsInfoAndContext(MULTI ? [...M_KEYS, ...P_KEYS, ...X_KEYS] : [MARKET, VAULT_PFL, USER_LONG], "confirmed");
    errStreak = 0;
    // key = the 3 prizes (insurance + both prize portfolios' capital+lockedMm, 0.01 USDC) + status + any
    // validation problem. Fires only on a real prize move or a broken/replaced account — plus, with the AMM / reward
    // extras: AMM pause or parameter change, a feed crossing stale <-> fresh, a new reward epoch.
    const s = MULTI ? decodeBountySnapshot(PROGRAM, M_SPECS, P_SPECS, infos, { ...X_SPEC, slot: context.slot }) : decodePrizeSnapshot(PROGRAM, infos, MKT_SIZE);
    if (s.key !== last) { console.log(`${t()} ${last === "" && s.problems.length === 0 ? "[baseline] " : "[CHANGE] "}${s.line}`); last = s.key; }
  } catch (e) { errStreak++; if (errStreak >= 4) console.log(`${t()} poll error x${errStreak} (persistent): ${errText(e).slice(0, 70)}`); } // ignore transient single hiccups
}
const ONCE = process.argv.includes("--once");   // print one snapshot line and exit (smoke / cron use)
(async () => { for (;;) { await tick(); if (ONCE) process.exit(last === "" ? 1 : 0); await new Promise(r => setTimeout(r, POLL_MS)); } })();
