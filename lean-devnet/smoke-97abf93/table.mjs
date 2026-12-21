// table.mjs [set]: per-vector NEW vs CONTROL markdown table from rows-<set>-{new,ctl}.json (default set v265).
import fs from "fs";
const set = process.argv[2] ?? "v265", D = new URL(".", import.meta.url).pathname;
const rd = (l) => JSON.parse(fs.readFileSync(`${D}/rows-${set}-${l}.json`, "utf8"));
const N = rd("new"), C = rd("ctl"), cm = new Map(C.map((r) => [r.id, r])), ids = [...N.map((r) => r.id), ...C.filter((r) => !N.find((x) => x.id === r.id)).map((r) => r.id)];
const nm = new Map(N.map((r) => [r.id, r]));
const out = (r) => (!r ? "-" : r.ok === null ? "info" : `${r.tag ?? r.actual}${r.ok ? "" : " **FAIL**"}`);
const cu = (r) => (r?.cu ?? "-");
console.log(`| row | NEW | CTL | expected (new / ctl) | core CU new / ctl | tx bytes / keys new | tx bytes / keys ctl | sig new / sig ctl |`);
console.log(`|---|---|---|---|---|---|---|---|`);
for (const id of ids) {
  const n = nm.get(id), c = cm.get(id); if ((n?.ok ?? c?.ok) === null) continue;
  const ex = (r) => (r ? String(r.expect ?? "").replace(/ \((new|ctl);.*$/, "").replace(/\|/g, "/") : "-");
  const b = (r) => (r?.sim ? "sim" : r?.bytes ? `${r.bytes} / ${r.nKeys}` : "-");
  console.log(`| ${id} | ${out(n)} | ${out(c)} | ${ex(n)} / ${ex(c)} | ${cu(n)} / ${cu(c)} | ${b(n)} | ${b(c)} | ${n?.sig ?? (n?.sim ? "(simulated)" : "-")} / ${c?.sig ?? (c?.sim ? "(simulated)" : "-")} |`);
}
console.log(`\nnew pass ${N.filter((r) => r.ok === true).length} fail ${N.filter((r) => r.ok === false).length}; ctl pass ${C.filter((r) => r.ok === true).length} fail ${C.filter((r) => r.ok === false).length}`);
