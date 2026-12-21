// DEVNET ONLY. CU of every successful A/B pair in rows-ins.json (same id, both OK): whole tx + the insurance module's
// own depth-1 invocation (incl. its core CPI) + the core's depth-2 share. Usage (from percolator-cli root): node cu-ins.mjs <ins dir> <rows subdir or .>
import fs from "fs"; import { Connection } from "@solana/web3.js";
const D = process.argv[2], sub = process.argv[3] ?? ".";
const conn = new Connection(`https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(process.env.HOME + "/.helius", "utf8").trim()}`, "confirmed");
if ((await conn.getGenesisHash()) !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") throw new Error("not devnet");
const bed = JSON.parse(fs.readFileSync(`${D}/${sub}/bed-ins.json`)), R = JSON.parse(fs.readFileSync(`${D}/${sub}/rows-ins.json`));
const mod = { A: bed.A.module, B: bed.B.module };
async function cu(sig, m) { for (let i = 0; i < 10; i++) { const t = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }).catch(() => null);
  if (t?.meta) { const st = []; let own = 0, core = 0;
    for (const l of t.meta.logMessages ?? []) { let x; if ((x = /^Program (\S+) invoke \[(\d+)\]/.exec(l))) st.push(x[1]); else if ((x = /^Program (\S+) consumed (\d+) of/.exec(l))) { if (st.length === 1 && x[1] === m) own += +x[2]; if (st.length === 2 && x[1] === bed.core) core += +x[2]; } else if (/^Program \S+ (success|failed)/.test(l)) st.pop(); }
    return { tx: t.meta.computeUnitsConsumed, own, core }; } await new Promise((r) => setTimeout(r, 700)); } return null; }
const by = {}; for (const r of R) if (r.side !== "AB") (by[r.id] ??= {})[r.side] = r;
const out = ["row                         A module  B module  delta     %   | A core-CPI B core-CPI | A tx   B tx"];
for (const [id, v] of Object.entries(by)) { if (v.A?.tag !== "OK" || v.B?.tag !== "OK") continue;
  const a = await cu(v.A.sig, mod.A), b = await cu(v.B.sig, mod.B); if (!a || !b) { out.push(`${id} tx not found`); continue; }
  out.push(`${id.padEnd(27)} ${String(a.own).padStart(8)} ${String(b.own).padStart(9)} ${String(b.own - a.own).padStart(6)} ${(a.own ? (100 * (b.own - a.own) / a.own).toFixed(1) : "-").padStart(6)}   | ${String(a.core).padStart(9)} ${String(b.core).padStart(10)} | ${a.tx} ${b.tx}`); }
fs.writeFileSync(`${D}/${sub}/cu-ins.txt`, out.join("\n") + "\n"); console.log(out.join("\n"));
