/** DEVNET ONLY. Read-only probe of the bc2a0c6 bed: oracle age vs maxStaleness, AMM ctx limits, LP equity room, pools, reward cfgs. */
import { PublicKey } from "@solana/web3.js";
import { parseMarket, parseOracleAmmCtx, parsePortfolio, parseInsPool, parseRewardCfg, parsePvVault } from "../src/lean/index.js";
import { U, makeConn, readManifest, acct } from "./_lean-lib.js";
const mani = readManifest(process.env.R9_MANIFEST!), conn = makeConn(process.env.SOLANA_RPC_URL!);
const J = (x: any) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v));
(async () => {
  const slot = BigInt(await conn.getSlot("confirmed"));
  for (const s of ["BTC", "ETH"]) {
    const m = parseMarket((await acct(conn, new PublicKey(mani.markets[s].market)))!);
    console.log(`${s} status ${m.status} mark ${U(m.markPrice)} lastOracleSlot ${m.lastOracleSlot} age ${slot - m.lastOracleSlot} maxStaleness ${m.maxStaleness} rewardAccrued ${U((m as any).rewardAccrued)}`);
    const rc = parseRewardCfg((await acct(conn, new PublicKey(mani.markets[s].rewardCfg)))!);
    console.log(`  reward cfg ${J(rc).slice(0, 900)}`);
    for (const [k, key] of [["ins", mani.markets[s].insuranceAuth], ["buf", mani.markets[s].bufferAuth]]) {
      const p = parseInsPool((await acct(conn, new PublicKey(key)))!);
      console.log(`  ${k} pool ${key} totalShares ${p.totalShares} cd ${p.cooldownSlots} delay ${p.withdrawDelaySlots} kind ${p.poolKind}`);
    }
  }
  const ctx = parseOracleAmmCtx((await acct(conn, new PublicKey(mani.ammVault.ctx)))!);
  console.log(`ctx ${J(ctx).slice(0, 3000)}`);
  const lp = parsePortfolio((await acct(conn, new PublicKey(mani.ammVault.lpPortfolio)))!);
  console.log(`LP capital ${U(lp.capital)} lockedMm ${U(lp.totalLockedMm)} IM ${U(lp.totalIm)} legs ${J(lp.legs.filter((l) => l.rawBasis > 0n).map((l) => ({ m: l.market.toBase58().slice(0, 4), side: l.side, raw: l.rawBasis })))}`);
  const v = parsePvVault((await acct(conn, new PublicKey(mani.ammVault.vault.state)))!);
  console.log(`vault ${J(v).slice(0, 1500)}`);
})().catch((e) => { console.error(String(e)); process.exit(1); });
