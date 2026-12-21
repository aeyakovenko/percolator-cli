// DEVNET ONLY. CU comparison new vs ctl for every SUCCESSFUL tx that has a counterpart (same row id, both OK).
// Per tx: meta.computeUnitsConsumed (whole tx), the core's top-level (depth-1) invocations with their op bytes, and the core's
// CPI'd invocations (depth >= 2, e.g. Op 4 under the OracleAdapter crank). "own" = the last depth-1 core invocation minus its CPIs.
// Log diff: normalized log lines only one side has. smoke-fb14c64 (REVIEW-ae2be8a, #35 silent close): the whitelist is FLIPPED, the
// `0x0, 0x0, 0x0, 0x0, 0x0` line of a successful Op 19 is expected on CTL only (d43c661b) and on no NEW (69f85b93) tx; reported separately
// with the depth-1 Op 19 CU delta. Also carries the insurance (ins: bed.core = the INSURANCE program, bed.alt = the core, both
// normalized in logs) and T22 payout (t22p) sets.
// Usage (from the percolator-cli root, so @solana/web3.js resolves): node <D>/cu.mjs <D>
import fs from "fs"; import { Connection } from "@solana/web3.js";
const D = process.argv[2];
const conn = new Connection(`https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(process.env.HOME + "/.helius", "utf8").trim()}`, "confirmed");
if ((await conn.getGenesisHash()) !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") throw new Error("not devnet");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LOG19 = "Program log: 0x0, 0x0, 0x0, 0x0, 0x0";
async function cu(sig, core, ins) {
  for (let i = 0; i < 10; i++) {
    const t = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }).catch(() => null);
    if (t?.meta) {
      const msg = t.transaction.message, keys = msg.staticAccountKeys;
      const ops = msg.compiledInstructions.filter((ci) => keys[ci.programIdIndex].toBase58() === core).map((ci) => (ci.data.length ? ci.data[0] : -1));
      const stack = []; let coreCu = 0, coreN = 0, inner = 0, cpiCore = []; const each = [], eachInner = [];
      for (const l of t.meta.logMessages ?? []) {
        let m;
        if ((m = /^Program (\S+) invoke \[(\d+)\]/.exec(l))) stack.push(m[1]);
        else if ((m = /^Program (\S+) consumed (\d+) of/.exec(l))) {
          if (stack.length === 1 && m[1] === core) { coreCu += Number(m[2]); coreN++; each.push(Number(m[2])); eachInner.push(inner); inner = 0; }
          else { if (stack.length >= 2 && m[1] === core) cpiCore.push(Number(m[2])); if (stack.length === 2 && stack[0] === core) inner += Number(m[2]); }
        }
        else if (/^Program (\S+) (success|failed)/.test(l)) stack.pop();
      }
      const norm = (t.meta.logMessages ?? []).map((l) => (ins ? l.split(ins).join("ALT") : l).split(core).join("CORE").replace(/consumed \d+ of \d+/, "consumed N of M"));
      return { tx: t.meta.computeUnitsConsumed, core: coreCu, n: coreN, ops, cpiCore, last: each[each.length - 1] ?? 0, lastInner: eachInner[eachInner.length - 1] ?? 0, logs: norm };
    }
    await sleep(800);
  }
  return null;
}
const SETS = [["simple", "simple"], ["ins", "ins"], ["t22p", "t22p"], ["w4", "w4"], ["prem", "prem"], ["kpath", "kpath"], ["hdr", "hdr"], ["amm", "amm"], ["liq", "liq"], ["keeper", "keeper"], ["tr", "tr", "trade"], ["pay", "pay", "payouts"], ["w0", null], ["wd", "wd", "withdraw"], ["dep", "dep", "deposits"], ["", "", "journey"]];
const out = [];
for (const [r, b, label] of SETS) {
  const set = label ?? r, rn = r ? `rows-${r}-new.json` : "rows-new.json", rc = r ? `rows-${r}-ctl.json` : "rows-ctl.json";
  if (!fs.existsSync(`${D}/${rn}`) || !fs.existsSync(`${D}/${rc}`)) { console.error(`skip ${set}: rows missing`); continue; }
  const bn = b === null ? null : b ? `bed-${b}-new.json` : "bed-new.json", bc = b === null ? null : b ? `bed-${b}-ctl.json` : "bed-ctl.json";
  const N = JSON.parse(fs.readFileSync(`${D}/${rn}`)), C = new Map(JSON.parse(fs.readFileSync(`${D}/${rc}`)).map((x) => [x.id, x]));
  const bedN = bn ? JSON.parse(fs.readFileSync(`${D}/${bn}`)) : {}, bedC = bc ? JSON.parse(fs.readFileSync(`${D}/${bc}`)) : {};
  const coreN = bedN.core ?? process.env.CORE_NEW, coreC = bedC.core ?? process.env.CORE_CTL;
  for (const x of [...N, ...C.values()]) if (x.tag === undefined && x.ok === true && x.sig && !x.sig.includes(" ")) x.tag = "OK";
  for (const x of N) {
    const c = C.get(x.id);
    if (!c || x.tag !== "OK" || c.tag !== "OK" || !x.sig || !c.sig) continue;
    const a = await cu(x.sig, coreN, bedN.alt), y = await cu(c.sig, coreC, bedC.alt);
    if (!a || !y) { out.push({ set, id: x.id, err: "tx not found" }); continue; }
    const la = new Set(a.logs), lb = new Set(y.logs);
    const onlyNew = a.logs.filter((l) => !lb.has(l)), onlyCtl = y.logs.filter((l) => !la.has(l));
    const op19 = a.ops.includes(19);
    out.push({ set, id: x.id, what: x.what, ops: a.ops.join("+"), newTx: a.tx, ctlTx: y.tx, newCore: a.core, ctlCore: y.core, newCpiCore: a.cpiCore.join("+"), ctlCpiCore: y.cpiCore.join("+"),
      newLast: a.last, ctlLast: y.last, newLastInner: a.lastInner, ctlLastInner: y.lastInner, sigNew: x.sig, sigCtl: c.sig,
      logsOnlyNew: onlyNew, logsOnlyCtl: onlyCtl.filter((l) => !(op19 && l === LOG19)), log19: op19 ? { ctlOnly: onlyCtl.filter((l) => l === LOG19).length, inNew: a.logs.filter((l) => l === LOG19).length, inCtl: y.logs.filter((l) => l === LOG19).length } : null, nLogsNew: a.logs.length, nLogsCtl: y.logs.length });
  }
}
fs.writeFileSync(`${D}/cu.json`, JSON.stringify(out, null, 1) + "\n");
const pad = (s, n) => String(s).padStart(n);
const lines = [`${"set".padEnd(8)} ${"row".padEnd(26)} ${"core ops".padEnd(14)} ${pad("core new", 8)} ${pad("ctl", 7)} ${pad("delta", 6)}   ${pad("tx new", 7)} ${pad("ctl", 7)} ${pad("delta", 6)}   ${pad("own new", 7)} ${pad("ctl", 6)} ${pad("delta", 6)}   cpi'd core new / ctl`];
for (const o of out) lines.push(o.err ? `${o.set.padEnd(8)} ${o.id.padEnd(26)} ${o.err}` :
  `${o.set.padEnd(8)} ${o.id.slice(0, 26).padEnd(26)} ${o.ops.slice(0, 14).padEnd(14)} ${pad(o.newCore, 8)} ${pad(o.ctlCore, 7)} ${pad(o.newCore - o.ctlCore, 6)}   ${pad(o.newTx, 7)} ${pad(o.ctlTx, 7)} ${pad(o.newTx - o.ctlTx, 6)}   ${pad(o.newLast - o.newLastInner, 7)} ${pad(o.ctlLast - o.ctlLastInner, 6)} ${pad((o.newLast - o.newLastInner) - (o.ctlLast - o.ctlLastInner), 6)}   ${o.newCpiCore || "-"} / ${o.ctlCpiCore || "-"}`);
const ld = out.filter((o) => !o.err && (o.logsOnlyNew.length || o.logsOnlyCtl.length)).map((o) => `${o.set.padEnd(8)} ${o.id.padEnd(26)} log lines ${o.nLogsNew} vs ${o.nLogsCtl}; only ctl: ${JSON.stringify(o.logsOnlyCtl)}; only new: ${JSON.stringify(o.logsOnlyNew)}`);
const l19 = out.filter((o) => !o.err && o.log19 !== null).map((o) => `${o.set.padEnd(8)} ${o.id.padEnd(26)} Op 19 tx: "${LOG19}" x${o.log19.inCtl} on ctl, x${o.log19.inNew} on new ${o.log19.inNew === 0 && o.log19.inCtl > 0 ? "OK" : "UNEXPECTED"}; core depth-1 CU new ${o.newCore} ctl ${o.ctlCore} delta ${o.newCore - o.ctlCore}`);
fs.writeFileSync(`${D}/log-diff.txt`, `UNEXPECTED (not whitelisted) log differences:\n${ld.length ? ld.join("\n") : "none"}\n\nWHITELISTED Op 19 close log (REVIEW-ae2be8a: expected on ctl only):\n${l19.join("\n") || "none"}\n`);
fs.writeFileSync(`${D}/cu-table.txt`, lines.join("\n") + "\n");
console.log(lines.join("\n"));
