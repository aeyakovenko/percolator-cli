// row-by-row outcome diff new vs ctl: node cmp.mjs rows-X-new.json rows-X-ctl.json
import fs from "fs";
const [a, b] = process.argv.slice(2).map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
const norm = (s) => String(s ?? "").replace(/@?slot \d+ ?/g, "").replace(/[1-9A-HJ-NP-Za-km-z]{32,88}/g, "<key>");
const key = (r) => (r.ok === null ? `info:${norm(r.actual)}` : `${r.ok}:${r.tag ?? norm(r.actual)}`);
const B = new Map(b.map((r) => [r.id, r])); let same = 0, diff = 0, info = 0;
for (const r of a) { const c = B.get(r.id); if (!c) { console.log(`ONLY-NEW ${r.id}`); diff++; continue; }
  if (r.ok === null) { if (norm(r.actual) !== norm(c.actual)) { console.log(`INFO-DIFF ${r.id}\n  new: ${r.actual}\n  ctl: ${c.actual}`); info++; } continue; }
  if (key(r) === key(c)) same++; else { diff++; console.log(`DIFF ${r.id}: new ${key(r)} | ctl ${key(c)} | ${r.what}`); } }
for (const c of b) if (!a.find((r) => r.id === c.id)) { console.log(`ONLY-CTL ${c.id}`); diff++; }
console.log(`rows ${a.length}/${b.length}: ${same} identical, ${diff} different outcome, ${info} info rows differ; new pass ${a.filter((r) => r.ok === true).length} fail ${a.filter((r) => r.ok === false).length}; ctl pass ${b.filter((r) => r.ok === true).length} fail ${b.filter((r) => r.ok === false).length}`);
