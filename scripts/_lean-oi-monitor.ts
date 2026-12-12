/** Poll the live bounty deployment; print a line whenever a prize surface, a market's status or an AMM / reward /
 *  insurance-pool fact changes. Output (grepped by a watcher):
 *    `HH:MM:SS [baseline|CHANGE] BTC ins=$.. buf=$.. status=.. mark=$.. oi=L/S fund=.. | ETH .. | userCross=$.. [legs lev; collateral $..]
 *       | ammLp=$.. [..] | canary=$.. [..] | amm=live|PAUSED spread=B/Rbps | rewardPot=BTC:$..,ETH:$.. | insLp=BTC:$.. (n/total shares),ETH:..`
 *  - every account is read in ONE getMultipleAccountsInfo call (same-slot snapshot) and validated (owner == its
 *    program, size, magic); a mismatch or a missing account prints a [CHANGE] line with ` | ALERT=<reason>` appended
 *    instead of decoding garbage;
 *  - per market: insurance, front, bad-debt buffer and status (mark / OI / funding are printed but never trigger a
 *    line); the cross-margined user portfolio and the AMM LP that carries its opposite inventory as POSITIONS (equity
 *    incl. the unsettled PnL at the present K, the legs, the leverage; a [CHANGE] when a leg changes or the equity
 *    moves by max($1, 2 % of the notional)); the liquidation canary (scripts/lean-canary.ts; NOT a prize) the same
 *    way — a [CHANGE] when it is liquidated;
 *  - the OracleAmm ctx (pause, every frozen parameter), each market's reward pot (Market.rewardAccrued +
 *    cfg.rolloverQuote; a [CHANGE] on a new epoch) and OUR insurance LP shares per pool. LEAN_MONITOR_EXTRAS=0 turns
 *    these three off.
 *  Env: LEAN_MANIFEST (default: the live round's manifest of this checkout, _lean-lib.ts liveManifestPath), LEAN_RPC_URL (default mainnet Helius, key
 *  from ~/.helius, never printed), LEAN_POLL_MS (30000). `--once` prints one snapshot line and exits. */
import { liveManifestPath } from "./_lean-lib.js";
import { errText } from "../src/lean/mask.js";
import { Connection, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { manifestAbi } from "../src/lean/abi.js";
import { decodeBountySnapshot, type BountyMarketSpec, type BountyPortfolioSpec, type BountyExtras } from "../src/lean/prize-monitor.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rpc = process.env.LEAN_RPC_URL ?? `https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${process.env.HOME}/.helius`, "utf8").trim()}`;
const conn = new Connection(rpc, "confirmed");
const MANI = JSON.parse(fs.readFileSync(process.env.LEAN_MANIFEST ?? liveManifestPath(REPO), "utf8"));
manifestAbi(MANI);   // throws on a manifest of another ABI (the round-3 monitor runs from its own old-ABI checkout)
if (MANI.prizes?.layout !== "cross-amm" || !MANI.prizes.userCross || !MANI.prizes.ammLp) throw new Error("manifest prizes.layout is not \"cross-amm\" (userCross + ammLp)");
const PROGRAM = new PublicKey(MANI.percolator);
const POLL_MS = Number(process.env.LEAN_POLL_MS ?? 30_000);
const t = () => new Date().toISOString().slice(11, 19);

// every market of the manifest (BTC first). The manifest records each market's birth-frozen insuranceAuth / bufferAuth
// (null = zero key): a different on-chain value is an ALERT; a market deployed WITHOUT a buffer (bufferDeposited "0")
// is not reported as "buffer EMPTY"; initPrice lets the line show the net funding since birth.
const symbols: string[] = ["BTC", ...Object.keys(MANI.markets).filter((k) => k !== "BTC" && MANI.markets[k]?.market)];
const M_KEYS = symbols.map((s) => new PublicKey(MANI.markets[s].market));
const M_SPECS: BountyMarketSpec[] = symbols.map((s, i) => { const e = MANI.markets[s], ia = e.insuranceAuth, ba = e.bufferAuth;
  return { symbol: s, key: M_KEYS[i], ...(ia !== undefined ? { insuranceAuth: ia ? new PublicKey(ia) : null } : {}),
    ...(ba !== undefined ? { bufferAuth: ba ? new PublicKey(ba) : null } : {}), ...(e.bufferDeposited === "0" ? { bufferFloor: 0n } : {}),
    ...(e.initPrice !== undefined ? { initPrice: BigInt(e.initPrice) } : {}) }; });
// the two prize positions, then the liquidation canary (manifest top level, NOT a prize)
const P_SPECS: BountyPortfolioSpec[] = [{ name: "userCross" }, { name: "ammLp" }];
const P_KEYS = [new PublicKey(MANI.prizes.userCross), new PublicKey(MANI.prizes.ammLp)];
if (typeof MANI.canary?.portfolio === "string" && !MANI.canary.closedAt) { P_SPECS.push({ name: "canary" }); P_KEYS.push(new PublicKey(MANI.canary.portfolio)); }

// extras (same single read): the OracleAmm ctx, the reward cfg of every watched market, our insurance pool + receipt
const EXTRAS_ON = process.env.LEAN_MONITOR_EXTRAS !== "0";
const X_KEYS: PublicKey[] = []; const X_SPEC: BountyExtras = {};
const AV = MANI.ammVault;
if (EXTRAS_ON && AV?.ctx && AV.matcherProgram) {
  X_SPEC.amm = { program: new PublicKey(AV.matcherProgram) };
  X_KEYS.push(new PublicKey(AV.ctx));
}
if (EXTRAS_ON && MANI.rewardModule) {
  const rew = symbols.map((s, i) => ({ symbol: s, cfg: MANI.markets[s].rewardCfg as string | undefined, market: M_KEYS[i] })).filter((r) => r.cfg);
  if (rew.length) {
    X_SPEC.rewards = rew.map((r) => ({ symbol: r.symbol, program: new PublicKey(MANI.rewardModule), market: r.market }));
    X_KEYS.push(...rew.map((r) => new PublicKey(r.cfg!)));
  }
}
if (EXTRAS_ON && MANI.insuranceModule) {
  // per market: its insurance pool and (from round 9 on) its buffer pool, each with OUR receipt
  const pools = symbols.flatMap((s, i) => { const e = MANI.markets[s] ?? {}; return [
    { s, market: M_KEYS[i], pool: e.insPool, receipt: e.insReceipt, cd: e.insCooldownSlots, delay: e.insWithdrawDelaySlots },
    { s, market: M_KEYS[i], pool: e.bufPool, receipt: e.bufReceipt, cd: e.bufCooldownSlots, delay: e.bufWithdrawDelaySlots }]; }).filter((x) => x.pool && x.receipt);
  if (pools.length) {
    X_SPEC.insPools = pools.map((x) => ({ symbol: x.s, program: new PublicKey(MANI.insuranceModule), pool: new PublicKey(x.pool), market: x.market,
      ...(x.cd !== undefined ? { cooldownSlots: BigInt(x.cd) } : {}), ...(x.delay !== undefined ? { withdrawDelaySlots: BigInt(x.delay) } : {}), ...((MANI.funder ?? MANI.upgradeAuthority) ? { owner: new PublicKey(MANI.funder ?? MANI.upgradeAuthority) } : {}) }));
    X_KEYS.push(...pools.flatMap((x) => [new PublicKey(x.pool), new PublicKey(x.receipt)]));
  }
}

let last = ""; let errStreak = 0;
async function tick() {
  try {
    const infos = await conn.getMultipleAccountsInfo([...M_KEYS, ...P_KEYS, ...X_KEYS], "confirmed");
    errStreak = 0;
    const s = decodeBountySnapshot(PROGRAM, M_SPECS, P_SPECS, infos, X_SPEC);
    if (s.key !== last) { console.log(`${t()} ${last === "" && s.problems.length === 0 ? "[baseline] " : "[CHANGE] "}${s.line}`); last = s.key; }
  } catch (e) { errStreak++; if (errStreak >= 4) console.log(`${t()} poll error x${errStreak} (persistent): ${errText(e).slice(0, 70)}`); } // ignore transient single hiccups
}
const ONCE = process.argv.includes("--once");   // print one snapshot line and exit (smoke / cron use)
(async () => { for (;;) { await tick(); if (ONCE) process.exit(last === "" ? 1 : 0); await new Promise(r => setTimeout(r, POLL_MS)); } })();
