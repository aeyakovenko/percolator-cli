/** DEVNET, READ ONLY. Compute units of the reward-module instructions of the rehearsal, old ELF against new ELF:
 *  for every signature in <evidence dir>/state.json, the units each reward-module invocation consumed (from the
 *  transaction's log lines "Program <id> consumed N of M compute units"), grouped by instruction and by code. */
import * as fs from "fs";
import { maskSecrets } from "../src/lean/index.js";
import { HOME, makeConn, readManifest } from "./_lean-lib.js";

const OUT = process.env.R9_OUT!, mani = readManifest(process.env.R9_MANIFEST!), RM: string = mani.rewardModule;
const conn = makeConn(`https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").replace(/\s/g, "")}`);
const st = JSON.parse(fs.readFileSync(`${OUT}/state.json`, "utf8"));
const rows: { what: string; under: string; sig: string }[] = [];
for (const sym of Object.keys(st)) for (const e of st[sym].epochs) {
  rows.push({ what: e.receipts.length && e.receipts[0].bids[0].sig === e.startSig ? "StartEpoch (+ SubmitBid fresh receipt, same tx)" : "StartEpoch", under: e.startedUnder, sig: e.startSig });
  for (const r of e.receipts) { r.bids.forEach((b: any, i: number) => { if (b.sig !== e.startSig) rows.push({ what: i === 0 ? "SubmitBid fresh receipt" : "SubmitBid top-up", under: b.under, sig: b.sig }); }); if (r.claimSig) rows.push({ what: "ClaimQuote", under: r.claimedUnder, sig: r.claimSig }); }
  if (e.settleSig) rows.push({ what: BigInt(e.totalBids) > 0n ? "SettleEpoch (burn to the dead sink)" : "SettleEpoch (empty epoch)", under: e.settledUnder, sig: e.settleSig });
}
(async () => {
  const agg: Record<string, Record<string, number[]>> = {};
  for (const r of rows) {
    const tx = await conn.getTransaction(r.sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    const logs = tx?.meta?.logMessages ?? [], cu = logs.map((l) => new RegExp(`^Program ${RM} consumed (\\d+) of`).exec(l)?.[1]).filter(Boolean).map(Number);
    console.log(maskSecrets(`  ${r.what} | ${r.under} | reward-module invocations consumed ${cu.join(" + ")} CU (tx total ${tx?.meta?.computeUnitsConsumed}) | ${tx?.meta?.err ? "FAILED" : "ok"} | ${r.sig}`));
    ((agg[r.what] ??= {})[r.under.split(" ")[0]] ??= []).push(...cu.slice(0, 1));
  }
  const builds = [...new Set(Object.values(agg).flatMap((by) => Object.keys(by)))].sort();
  console.log(`\n  first reward-module invocation of each transaction, CU (includes its CPIs): instruction | ${builds.join(" | ")}`);
  for (const [w, by] of Object.entries(agg)) console.log(`  ${w} | ${builds.map((b) => [...new Set(by[b] ?? [])].sort((x, y) => x - y).join(", ") || "-").join(" | ")}`);
  process.exit(0);
})().catch((e) => { console.error(maskSecrets(String(e?.stack ?? e))); process.exit(1); });
