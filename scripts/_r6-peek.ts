/** READ-ONLY state dump of a v2 Dex (markets, pools, portfolios). `npx tsx scripts/_r6-peek.ts <mainnet|devnet> <manifest>`.
 *  Account reads only; the RPC key is never printed. */
import { PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import { snapshotDex, SIDE, maskSecrets, parseInsPool, deriveInsPool } from "../src/lean/index.js";
import { HOME, U, makeConn, readManifest, acct } from "./_r4-eth-lib.js";
const cl = process.argv[2] ?? "mainnet", mp = process.argv[3] ?? "lean-mainnet-v2-funded.json";
const conn = makeConn(`https://${cl}.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`);
(async () => {
  const M = readManifest(mp), P = new PublicKey(M.percolator), DEX = new PublicKey(M.dex);
  const s = await snapshotDex(conn, P, DEX), slot = await conn.getSlot("confirmed");
  console.log("slot", slot, JSON.stringify(s.dex, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
  for (const m of s.markets) {
    const d: any = m.data;
    console.log("MKT", m.address.toBase58(), "id", d.marketId, d.statusName, "mark", U(d.markPrice), "oi", d.oiLong, d.oiShort, "raw", d.rawBasisLong, d.rawBasisShort, "I", U(d.insurance), "fronted", d.insFronted, "B", U(d.buffer ?? 0n), "R", U(d.realizedPool), "P+", U(d.totalPosPnl), "rew", U(d.rewardAccrued), "lastOracle", d.lastOracleSlot, "age", BigInt(slot) - d.lastOracleSlot, "maxStale", d.maxStaleness, "exitWin", d.exitWindow, "activeLegs", d.activeLegs, "insAuth", d.insuranceAuth?.toBase58());
    const pool = d.insuranceAuth ? await acct(conn, d.insuranceAuth) : null;
    if (pool) { const p = parseInsPool(pool); console.log("   pool totalShares", p.totalShares, "cooldown", p.cooldownSlots, "2seed", deriveInsPool(new PublicKey(M.insuranceModule), m.address)[0].equals(d.insuranceAuth)); }
  }
  for (const p of s.portfolios) {
    const d = p.data;
    console.log("PFL", p.address.toBase58(), "owner", d.owner.toBase58(), "cap", U(d.capital), "locked", U(d.totalLockedMm), "im", U(d.totalIm), "ctx", d.matcherCtx.toBase58().slice(0, 8), d.legs.map((l: any) => `[m${l.marketId} ${l.side === SIDE.LONG ? "L" : l.side === SIDE.SHORT ? "S" : "F"} ${l.rawBasis} pos ${l.posPnl} lk ${l.lockedMm}]`).join(" "));
  }
  console.log("receipts(core)", s.receipts.length);
})().catch((e) => { console.error(maskSecrets(String(e?.stack ?? e))); process.exit(1); });
