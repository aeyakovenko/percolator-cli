// DEVNET ONLY. Per-vector NEW vs CTL table (accepts AND rejects) for the groups this run targets: simple C* / X* (Op 19), ins (Op 2
// lengths), t22p (Ops 9 / 25 / 21 to 170 B ATAs). Per row: outcome tag both sides, the depth-1 CU of the program under test
// (core; for ins the insurance module), the whole-tx CU, the normalized log lines only one side has, and both sigs.
// Usage (from the worktree root): node lean-devnet/smoke-fb14c64/table.mjs lean-devnet/smoke-fb14c64 > vectors.md
import fs from "fs"; import { Connection } from "@solana/web3.js";
const D = process.argv[2];
const conn = new Connection(`https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(process.env.HOME + "/.helius", "utf8").trim()}`, "confirmed");
if ((await conn.getGenesisHash()) !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") throw new Error("not devnet");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LOG19 = "Program log: 0x0, 0x0, 0x0, 0x0, 0x0";
async function tx(sig, prog, alt) {
  for (let i = 0; i < 10; i++) {
    const t = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }).catch(() => null);
    if (t?.meta) {
      const stack = [], own = [];
      for (const l of t.meta.logMessages ?? []) { let m;
        if ((m = /^Program (\S+) invoke \[(\d+)\]/.exec(l))) stack.push(m[1]);
        else if ((m = /^Program (\S+) consumed (\d+) of/.exec(l))) { if (stack.length === 1 && m[1] === prog) own.push(Number(m[2])); }
        else if (/^Program (\S+) (success|failed)/.test(l)) stack.pop(); }
      const logs = (t.meta.logMessages ?? []).map((l) => l.split(prog).join("PROG").split(alt ?? "\u0000").join("ALT").replace(/consumed \d+ of \d+/, "consumed N of M").replace(/Program \S+ failed: .*/, (x) => x));
      return { tx: t.meta.computeUnitsConsumed, prog: own.reduce((a, b) => a + b, 0), logs };
    }
    await sleep(700);
  }
  return null;
}
const sets = [["simple", (id) => /^(C|X)\d/.test(id)], ["ins", () => true], ["t22p", () => true]];
const out = [], json = [];
for (const [set, pick] of sets) {
  const fn = `${D}/rows-${set}-new.json`, fc = `${D}/rows-${set}-ctl.json`;
  if (!fs.existsSync(fn) || !fs.existsSync(fc)) { out.push(`(${set}: rows missing)`); continue; }
  const bn = JSON.parse(fs.readFileSync(`${D}/bed-${set}-new.json`)), bc = JSON.parse(fs.readFileSync(`${D}/bed-${set}-ctl.json`));
  const N = JSON.parse(fs.readFileSync(fn)), C = new Map(JSON.parse(fs.readFileSync(fc)).map((x) => [x.id, x]));
  out.push(`\n### ${set}\n`, "| row | NEW | CTL | same | prog CU new / ctl (delta) | tx CU new / ctl | log lines only on one side | sig new / sig ctl |", "|---|---|---|---|---|---|---|---|");
  for (const x of N) {
    if (!pick(x.id) || !x.sig || x.tag === undefined) continue;
    const c = C.get(x.id); if (!c) { out.push(`| ${x.id} | ${x.tag} | (missing) | NO | | | | |`); continue; }
    const a = await tx(x.sig, bn.core, bn.alt), b = c.sig ? await tx(c.sig, bc.core, bc.alt) : null;
    let ld = "", cuS = "", txS = "";
    if (a && b) {
      const sa = new Set(a.logs), sb = new Set(b.logs), on = a.logs.filter((l) => !sb.has(l)), oc = b.logs.filter((l) => !sa.has(l));
      ld = x.tag !== c.tag ? `(outcome differs: ${oc.length} ctl-only / ${on.length} new-only lines, e.g. ctl's core CPI + token transfer)` : [...oc.map((l) => `ctl: \`${l === LOG19 ? "0x0 x5 (Op 19 close log)" : l}\``), ...on.map((l) => `new: \`${l}\``)].join("; ") || "none";
      cuS = `${a.prog} / ${b.prog} (${a.prog - b.prog >= 0 ? "+" : ""}${a.prog - b.prog})`; txS = `${a.tx} / ${b.tx}`;
      json.push({ set, id: x.id, newTag: x.tag, ctlTag: c.tag, newProg: a.prog, ctlProg: b.prog, newTx: a.tx, ctlTx: b.tx, onlyNew: on, onlyCtl: oc, sigNew: x.sig, sigCtl: c.sig });
    }
    out.push(`| ${x.id} | ${x.tag} | ${c.tag} | ${x.tag === c.tag ? "yes" : "**NO**"} | ${cuS} | ${txS} | ${ld} | ${x.sig} / ${c.sig ?? ""} |`);
  }
}
fs.writeFileSync(`${D}/vectors.json`, JSON.stringify(json, null, 1) + "\n");
console.log(out.join("\n"));
