// DEVNET ONLY. CU comparison new vs ctl for every SUCCESSFUL tx that has a counterpart (same row id, both OK).
// Per tx: meta.computeUnitsConsumed (whole tx, incl. ComputeBudget 150 CU) and the core program's own top-level
// invocations (sum of its depth-1 "consumed" lines; includes its CPIs, e.g. the SPL TransferChecked).
// Usage (from the percolator-cli root, so @solana/web3.js resolves): node <D>/cu.mjs <D>
import fs from "fs"; import { Connection } from "@solana/web3.js";
const D = process.argv[2];
const conn = new Connection(`https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(process.env.HOME + "/.helius", "utf8").trim()}`, "confirmed");
if ((await conn.getGenesisHash()) !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") throw new Error("not devnet");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function cu(sig, core) {
  for (let i = 0; i < 10; i++) {
    const t = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }).catch(() => null);
    if (t?.meta) {
      const stack = []; let coreCu = 0, coreN = 0;
      for (const l of t.meta.logMessages ?? []) {
        let m;
        if ((m = /^Program (\S+) invoke \[(\d+)\]/.exec(l))) stack.push(m[1]);
        else if ((m = /^Program (\S+) consumed (\d+) of/.exec(l))) { if (stack.length === 1 && m[1] === core) { coreCu += Number(m[2]); coreN++; } }
        else if (/^Program (\S+) (success|failed)/.test(l)) stack.pop();
      }
      return { tx: t.meta.computeUnitsConsumed, core: coreCu, n: coreN };
    }
    await sleep(800);
  }
  return null;
}
const out = [];
for (const [rn, rc, bn, bc, set] of [["rows-wd-new.json", "rows-wd-ctl.json", "bed-wd-new.json", "bed-wd-ctl.json", "withdraw"], ["rows-dep-new.json", "rows-dep-ctl.json", "bed-dep-new.json", "bed-dep-ctl.json", "deposits"], ["rows-new.json", "rows-ctl.json", "bed-new.json", "bed-ctl.json", "journey"]]) {
  const N = JSON.parse(fs.readFileSync(`${D}/${rn}`)), C = new Map(JSON.parse(fs.readFileSync(`${D}/${rc}`)).map((r) => [r.id, r]));
  const coreN = JSON.parse(fs.readFileSync(`${D}/${bn}`)).core, coreC = JSON.parse(fs.readFileSync(`${D}/${bc}`)).core;
  for (const r of N) {
    const c = C.get(r.id);
    if (!c || r.tag !== "OK" || c.tag !== "OK" || !r.sig || !c.sig) continue;
    const a = await cu(r.sig, coreN), b = await cu(c.sig, coreC);
    if (!a || !b) { out.push({ set, id: r.id, err: "tx not found" }); continue; }
    out.push({ set, id: r.id, what: r.what, newTx: a.tx, ctlTx: b.tx, newCore: a.core, ctlCore: b.core, nInv: a.n, sigNew: r.sig, sigCtl: c.sig });
  }
}
fs.writeFileSync(`${D}/cu.json`, JSON.stringify(out, null, 1) + "\n");
const pct = (x, y) => (y ? ((100 * (x - y)) / y).toFixed(1) : "-");
const lines = [`${"set".padEnd(9)} ${"row".padEnd(24)} ${"core new".padStart(8)} ${"core ctl".padStart(8)} ${"delta".padStart(6)} ${"%".padStart(6)}   ${"tx new".padStart(7)} ${"tx ctl".padStart(7)} ${"delta".padStart(6)}`];
for (const o of out) lines.push(o.err ? `${o.set.padEnd(9)} ${o.id.padEnd(24)} ${o.err}` : `${o.set.padEnd(9)} ${o.id.padEnd(24)} ${String(o.newCore).padStart(8)} ${String(o.ctlCore).padStart(8)} ${String(o.newCore - o.ctlCore).padStart(6)} ${pct(o.newCore, o.ctlCore).padStart(6)}   ${String(o.newTx).padStart(7)} ${String(o.ctlTx).padStart(7)} ${String(o.newTx - o.ctlTx).padStart(6)}`);
fs.writeFileSync(`${D}/cu-table.txt`, lines.join("\n") + "\n");
console.log(lines.join("\n"));
