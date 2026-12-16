/** DEVNET, read-only: the op 9 bed's vault / LP / ctx / cross state (op9-peek.ts <manifest>). */
import { PublicKey } from "@solana/web3.js";
import * as L from "../../src/lean/index.js";
import { U, makeConn, acct, readManifest } from "../../scripts/_lean-lib.js";
const mani = readManifest(process.argv[2]), conn = makeConn(process.env.SOLANA_RPC_URL!);
(async () => {
  const v = L.parsePvVault((await acct(conn, new PublicKey(mani.ammVault.vault.state)))!), lp = L.parsePortfolio((await acct(conn, new PublicKey(mani.ammVault.vault.portfolio)))!);
  const ctx = L.parseOracleAmmCtx((await acct(conn, new PublicKey(mani.ammVault.ctx)))!), cross = L.parsePortfolio((await acct(conn, new PublicKey(mani.prizes.userCross)))!);
  const nav = L.pvNav(lp);
  console.log(`vault shares ${v.totalShares} pending ${v.totalPendingShares}; LP capital $${U(lp.capital)} lockedMm $${U(lp.totalLockedMm)} totalIm $${U(lp.totalIm)} NAV $${U(nav)} (${(Number(nav) / Number(v.totalShares)).toFixed(9)} per share)`);
  for (const [n, p] of [["LP", lp], ["cross", cross]] as const) for (const l of p.legs.filter((x) => x.rawBasis > 0n)) console.log(`  ${n} ${l.market.toBase58().slice(0, 6)} ${l.sideName} ${l.rawBasis} posPnl $${U(l.posPnl)}`);
  for (const s of Object.keys(mani.markets)) { const m = L.parseMarket((await acct(conn, new PublicKey(mani.markets[s].market)))!); console.log(`  ${s} mark $${U(m.markPrice)} lastOracleSlot ${m.lastOracleSlot} realizedPool? ${(m as any).realizedPool ?? "-"} insFronted ${(m as any).insFronted ?? "-"}`); }
  console.log(`ctx exitRequestSlot ${ctx.exitRequestSlot} exitUnlockSlot ${ctx.exitUnlockSlot}; cross capital $${U(cross.capital)}`);
})();
