// DEVNET ONLY. Governance: compare rows-gov-new.json vs rows-gov-ctl.json (tag, unchanged flag, success diffs + parsed fields)
// and build the CU table of every successful pair (tx total + the governance program's own depth-1 consumed).
// Usage (from the percolator-cli root): node <G>/compare-cu.mjs <G> <newProgramId> <ctlProgramId>
import fs from "fs"; import { Connection } from "@solana/web3.js";
const [G, PN, PC] = process.argv.slice(2);
const conn = new Connection(`https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(process.env.HOME + "/.helius", "utf8").trim()}`, "confirmed");
if ((await conn.getGenesisHash()) !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") throw new Error("not devnet");
const N = JSON.parse(fs.readFileSync(`${G}/rows-gov-new.json`)), C = new Map(JSON.parse(fs.readFileSync(`${G}/rows-gov-ctl.json`)).map((r) => [r.id, r]));
const EXPECTED_DIFF = new Set(["5.D.prop-145", "5.D.realm-is-prop", "5.D.realm-89", "10.D.vp-145", "10.D.op-145", "10.D.realm-is-prop", "10.D.realm-89", "5.MF.ro-and-foreign", "5.MF.foreign-and-dup", "5.MF.mint81-and-realm"]);
const L = []; let same = 0; const diffs = [];
for (const r of N) {
  if (r.tag === undefined) continue;
  const c = C.get(r.id);
  const eqTag = c && c.tag === r.tag, eqUnch = c && c.unchanged === r.unchanged, eqPost = r.tag !== "OK" || (c && JSON.stringify(c.diffs) === JSON.stringify(r.diffs) && JSON.stringify(c.fields) === JSON.stringify(r.fields));
  const eq = eqTag && eqUnch && eqPost;
  if (eq) same++; else diffs.push({ id: r.id, n: r.tag, c: c?.tag, cls: EXPECTED_DIFF.has(r.id) ? "EXPECTED" : "UNEXPECTED", why: !eqTag ? "code" : !eqUnch ? "frame" : "post-state" });
  L.push(`${eq ? "same" : "DIFF"}  ${r.id.padEnd(26)} new ${String(r.tag).padEnd(26)} ctl ${String(c?.tag).padEnd(26)}${eq ? "" : `  [${EXPECTED_DIFF.has(r.id) ? "EXPECTED" : "UNEXPECTED"} ${!eqTag ? "code" : !eqUnch ? "frame" : "post-state"}]`}`);
}
const a = new Set(N.map((r) => r.id)), b = new Set([...C.keys()]);
L.push("", `${same} identical, ${diffs.length} different (${diffs.filter((d) => d.cls === "EXPECTED").length} expected, ${diffs.filter((d) => d.cls === "UNEXPECTED").length} UNEXPECTED)`, `only-new: ${[...a].filter((x) => !b.has(x))} only-ctl: ${[...b].filter((x) => !a.has(x))}`);
fs.writeFileSync(`${G}/compare-gov-new-vs-ctl.txt`, L.join("\n") + "\n");
console.log(L.slice(-3).join("\n")); for (const d of diffs) console.log(`  ${d.cls} ${d.id}: new ${d.n} ctl ${d.c} (${d.why})`);
// CU
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function cu(sig, prog) {
  for (let i = 0; i < 10; i++) { const t = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }).catch(() => null);
    if (t?.meta) { const st = []; let own = 0; for (const l of t.meta.logMessages ?? []) { let m; if ((m = /^Program (\S+) invoke \[(\d+)\]/.exec(l))) st.push(m[1]); else if ((m = /^Program (\S+) consumed (\d+) of/.exec(l))) { if (st.length === 1 && m[1] === prog) own += Number(m[2]); } else if (/^Program \S+ (success|failed)/.test(l)) st.pop(); }
      return { tx: t.meta.computeUnitsConsumed, own }; } await sleep(700); } return null; }
const T = [`${"row".padEnd(22)} ${"own new".padStart(7)} ${"own ctl".padStart(7)} ${"delta".padStart(6)} ${"%".padStart(6)}   ${"tx new".padStart(6)} ${"tx ctl".padStart(6)}`], out = [];
for (const r of N) { const c = C.get(r.id); if (r.tag !== "OK" || !c || c.tag !== "OK") continue;
  const x = await cu(r.sig, PN), y = await cu(c.sig, PC); if (!x || !y) continue; out.push({ id: r.id, ...x, ctlTx: y.tx, ctlOwn: y.own, sigNew: r.sig, sigCtl: c.sig });
  T.push(`${r.id.padEnd(22)} ${String(x.own).padStart(7)} ${String(y.own).padStart(7)} ${String(x.own - y.own).padStart(6)} ${(y.own ? (100 * (x.own - y.own)) / y.own : 0).toFixed(1).padStart(6)}   ${String(x.tx).padStart(6)} ${String(y.tx).padStart(6)}`); }
fs.writeFileSync(`${G}/cu-gov.json`, JSON.stringify(out, null, 1) + "\n"); fs.writeFileSync(`${G}/cu-gov-table.txt`, T.join("\n") + "\n"); console.log(T.join("\n"));
