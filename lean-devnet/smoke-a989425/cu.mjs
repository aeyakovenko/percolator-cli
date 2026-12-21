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
      const stack = []; let coreCu = 0, coreN = 0, inner = 0; const each = [], eachInner = [];
      for (const l of t.meta.logMessages ?? []) {
        let m;
        if ((m = /^Program (\S+) invoke \[(\d+)\]/.exec(l))) stack.push(m[1]);
        else if ((m = /^Program (\S+) consumed (\d+) of/.exec(l))) { if (stack.length === 1 && m[1] === core) { coreCu += Number(m[2]); coreN++; each.push(Number(m[2])); eachInner.push(inner); inner = 0; }
          else if (stack.length === 2 && stack[0] === core) inner += Number(m[2]); }
        else if (/^Program (\S+) (success|failed)/.test(l)) stack.pop();
      }
      const norm = (t.meta.logMessages ?? []).map((l) => l.split(core).join("CORE").replace(/consumed \d+ of \d+/, "consumed N of M"));
      return { tx: t.meta.computeUnitsConsumed, core: coreCu, n: coreN, last: each[each.length - 1] ?? 0, lastInner: eachInner[eachInner.length - 1] ?? 0, logs: norm };
    }
    await sleep(800);
  }
  return null;
}
const out = [];
for (const [rn, rc, bn, bc, set] of [["rows-hdr-new2.json", "rows-hdr-ctl2.json", "bed-hdr-new2.json", "bed-hdr-ctl2.json", "hdr"], ["rows-amm-new.json", "rows-amm-ctl.json", "bed-amm-new.json", "bed-amm-ctl.json", "amm"], ["rows-liq-new.json", "rows-liq-ctl.json", "bed-liq-new.json", "bed-liq-ctl.json", "liq"], ["rows-liq2-new.json", "rows-liq2-ctl.json", "bed-liq2-new.json", "bed-liq2-ctl.json", "liq2"], ["rows-keeper-new.json", "rows-keeper-ctl.json", "bed-keeper-new.json", "bed-keeper-ctl.json", "keeper"], ["rows-tr-new.json", "rows-tr-ctl.json", "bed-tr-new.json", "bed-tr-ctl.json", "trade"], ["rows-pay-new.json", "rows-pay-ctl.json", "bed-pay-new.json", "bed-pay-ctl.json", "payouts"], ["rows-w0-new.json", "rows-w0-ctl.json", null, null, "w0"], ["rows-wd-new.json", "rows-wd-ctl.json", "bed-wd-new.json", "bed-wd-ctl.json", "withdraw"], ["rows-dep-new.json", "rows-dep-ctl.json", "bed-dep-new.json", "bed-dep-ctl.json", "deposits"], ["rows-new.json", "rows-ctl.json", "bed-new.json", "bed-ctl.json", "journey"]]) {
  if (!fs.existsSync(`${D}/${rn}`) || !fs.existsSync(`${D}/${rc}`)) { console.error(`skip ${set}: rows missing`); continue; }
  const N = JSON.parse(fs.readFileSync(`${D}/${rn}`)), C = new Map(JSON.parse(fs.readFileSync(`${D}/${rc}`)).map((r) => [r.id, r]));
  const coreN = bn ? JSON.parse(fs.readFileSync(`${D}/${bn}`)).core : process.env.CORE_NEW, coreC = bc ? JSON.parse(fs.readFileSync(`${D}/${bc}`)).core : process.env.CORE_CTL;
  for (const r of N) if (r.tag === undefined && r.ok === true && r.sig && !r.sig.includes(" ")) r.tag = "OK";
  for (const r of C.values()) if (r.tag === undefined && r.ok === true && r.sig && !r.sig.includes(" ")) r.tag = "OK";
  for (const r of N) {
    const c = C.get(r.id);
    if (!c || r.tag !== "OK" || c.tag !== "OK" || !r.sig || !c.sig) continue;
    const a = await cu(r.sig, coreN), b = await cu(c.sig, coreC);
    if (!a || !b) { out.push({ set, id: r.id, err: "tx not found" }); continue; }
    const la = new Set(a.logs), lb = new Set(b.logs);
    out.push({ set, id: r.id, what: r.what, newTx: a.tx, ctlTx: b.tx, newCore: a.core, ctlCore: b.core, nInv: a.n, newLast: a.last, ctlLast: b.last, newLastInner: a.lastInner, ctlLastInner: b.lastInner, sigNew: r.sig, sigCtl: c.sig,
      logsOnlyNew: a.logs.filter((l) => !lb.has(l)), logsOnlyCtl: b.logs.filter((l) => !la.has(l)), nLogsNew: a.logs.length, nLogsCtl: b.logs.length });
  }
}
fs.writeFileSync(`${D}/cu.json`, JSON.stringify(out, null, 1) + "\n");
const pct = (x, y) => (y ? ((100 * (x - y)) / y).toFixed(1) : "-");
const lines = [`${"set".padEnd(9)} ${"row".padEnd(24)} ${"core new".padStart(8)} ${"core ctl".padStart(8)} ${"delta".padStart(6)} ${"%".padStart(6)}   ${"tx new".padStart(7)} ${"tx ctl".padStart(7)} ${"delta".padStart(6)}   ${"last-ix new".padStart(11)} ${"ctl".padStart(6)} ${"delta".padStart(6)}   ${"last-ix own (minus CPIs) new".padStart(29)} ${"ctl".padStart(6)} ${"delta".padStart(6)}`];
for (const o of out) lines.push(o.err ? `${o.set.padEnd(9)} ${o.id.padEnd(24)} ${o.err}` : `${o.set.padEnd(9)} ${o.id.padEnd(24)} ${String(o.newCore).padStart(8)} ${String(o.ctlCore).padStart(8)} ${String(o.newCore - o.ctlCore).padStart(6)} ${pct(o.newCore, o.ctlCore).padStart(6)}   ${String(o.newTx).padStart(7)} ${String(o.ctlTx).padStart(7)} ${String(o.newTx - o.ctlTx).padStart(6)}   ${String(o.newLast).padStart(11)} ${String(o.ctlLast).padStart(6)} ${String(o.newLast - o.ctlLast).padStart(6)}   ${String(o.newLast - o.newLastInner).padStart(29)} ${String(o.ctlLast - o.ctlLastInner).padStart(6)} ${String((o.newLast - o.newLastInner) - (o.ctlLast - o.ctlLastInner)).padStart(6)}`);
const ld = out.filter((o) => !o.err && (o.logsOnlyNew.length || o.logsOnlyCtl.length)).map((o) => `${o.set.padEnd(9)} ${o.id.padEnd(24)} log lines ${o.nLogsNew} vs ${o.nLogsCtl}; only ctl: ${JSON.stringify(o.logsOnlyCtl)}; only new: ${JSON.stringify(o.logsOnlyNew)}`);
fs.writeFileSync(`${D}/log-diff.txt`, (ld.length ? ld.join("\n") : "no log differences") + "\n");
fs.writeFileSync(`${D}/cu-table.txt`, lines.join("\n") + "\n");
console.log(lines.join("\n"));
