/**
 * Read-only survey of every percolator-lean DEX on a cluster: discovers all DEXes,
 * markets, portfolios and insurance receipts under the program, parses them, and checks the
 * conservation invariants per DEX (checkDexInvariants, incl. the per-market receipt share sum
 * Σ receipt.shares <= totalInsShares). No signing.
 *
 *   pnpm lean:survey                      # devnet program GD43…
 *   LEAN_PROG=<id> SOLANA_RPC_URL=… pnpm lean:survey
 *   pnpm -s lean:survey --json            # one JSON document on stdout instead of the text lines (-s: no pnpm banner)
 *
 * Exit code 1 if any DEX violates an invariant (text and --json alike).
 */
import { maskSecrets } from "../src/lean/mask.js";
import { Connection, PublicKey } from "@solana/web3.js";
import {
  LEAN_DEVNET, POS_SCALE, discoverDexes, discoverMarkets, discoverPortfolios, discoverInsReceipts, checkDexInvariants,
} from "../src/lean/index.js";

const RPC = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
const PROG = new PublicKey(process.env.LEAN_PROG ?? LEAN_DEVNET.percolator.toBase58());
const conn = new Connection(RPC, "confirmed");
const usd = (v: bigint) => (Number(v) / Number(POS_SCALE)).toFixed(2);
const JSON_OUT = process.argv.includes("--json");
const mask = maskSecrets;

async function main() {
  const [dexes, markets, portfolios, receipts] = await Promise.all([
    discoverDexes(conn, PROG), discoverMarkets(conn, PROG), discoverPortfolios(conn, PROG), discoverInsReceipts(conn, PROG),
  ]);
  if (!JSON_OUT) console.log(`program ${PROG.toBase58()}: ${dexes.length} dexes, ${markets.length} markets, ${portfolios.length} portfolios`);
  let bad = 0;
  const report: Record<string, unknown>[] = [];
  for (const d of dexes) {
    const ms = markets.filter((m) => m.data.dex.equals(d.address));
    const ps = portfolios.filter((p) => p.data.dex.equals(d.address));
    const bal = BigInt((await conn.getTokenAccountBalance(d.data.vault, "confirmed")).value.amount);
    // receipts of THIS dex only (marketId is per-DEX, so match on the market address like snapshotDex does)
    const mset = new Set(ms.map((m) => m.address.toBase58()));
    const rs = receipts.filter((r) => mset.has(r.data.market.toBase58()));
    const rep = checkDexInvariants(d.data, bal, ms.map((m) => m.data), ps.map((p) => p.data), rs.map((r) => r.data));
    const status = ms.reduce((acc, m) => { acc[m.data.statusName] = (acc[m.data.statusName] ?? 0) + 1; return acc; }, {} as Record<string, number>);
    const openLegs = ps.reduce((a, p) => a + p.data.legs.filter((l) => l.side !== 0).length, 0);
    report.push({
      dex: d.address.toBase58(), ok: rep.ok, problems: rep.problems, vaultBalance: d.data.vaultBalance.toString(), vaultTokenBalance: bal.toString(),
      totalCapital: d.data.totalCapital.toString(), totalInsurance: d.data.totalInsurance.toString(), totalResidual: d.data.totalResidual.toString(),
      totalSurplus: d.data.totalSurplus.toString(), totalRewards: d.data.totalRewards.toString(),
      markets: ms.length, marketStatus: status, portfolios: ps.length, openLegs, insReceipts: rs.length,
      insShares: ms.map((m) => ({ market: m.address.toBase58(), marketId: m.data.marketId.toString(), totalInsShares: m.data.totalInsShares.toString(),
        receiptShares: rs.filter((r) => r.data.market.equals(m.address)).reduce((a, r) => a + r.data.shares, 0n).toString() })),
    });
    if (!rep.ok) bad++;
    if (JSON_OUT) continue;
    console.log(
      `${rep.ok ? "OK  " : "FAIL"} dex ${d.address.toBase58()} V=${usd(d.data.vaultBalance)} C=${usd(d.data.totalCapital)} ` +
      `I=${usd(d.data.totalInsurance)} R=${usd(d.data.totalResidual)} | markets ${JSON.stringify(status)} | ` +
      `portfolios ${ps.length} (${openLegs} open legs)`,
    );
    if (!rep.ok) for (const p of rep.problems) console.log(`       - ${p}`);
  }
  if (JSON_OUT) {
    console.log(JSON.stringify({
      program: PROG.toBase58(), ok: bad === 0, failed: bad,
      counts: { dexes: dexes.length, markets: markets.length, portfolios: portfolios.length, insReceipts: receipts.length }, dexes: report,
    }, null, 2));
  } else if (bad) console.log(`${bad} dex(es) violate invariants`);
  if (bad) process.exitCode = 1;
}
main().catch((e) => { console.error(mask(String((e as Error)?.stack ?? e))); process.exit(1); });
