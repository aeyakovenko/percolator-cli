/** DEVNET ONLY. Shared harness for the smoke-b524fb4 (copied into smoke-e9019d9) scripts written for this run (simple.ts, w4.ts, kpath.ts): env, rows,
 *  attempt (send WITHOUT preflight, read the outcome back), byte diffs, per-program CU (any depth) of a landed tx.
 *  Env: SMOKE_LABEL (new | ctl), SMOKE_CORE, SMOKE_FUNDER (never ~/.config/solana/id.json), SMOKE_OUT, SOLANA_RPC_URL (devnet). */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from "@solana/web3.js";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { loadKp, makeConn, sendTx, sendNoPreflight, acct, sleep } from "../../scripts/_lean-lib.js";

export const LABEL = process.env.SMOKE_LABEL!, P = new PublicKey(process.env.SMOKE_CORE!), FUNDER = process.env.SMOKE_FUNDER!, OUT = process.env.SMOKE_OUT!;
if (!LABEL || !FUNDER || !OUT) throw new Error("SMOKE_LABEL / SMOKE_CORE / SMOKE_FUNDER / SMOKE_OUT required");
if (/\/\.config\/solana\/id\.json$/.test(FUNDER)) throw new Error("refusing ~/.config/solana/id.json as the smoke funder");
export const funder = loadKp(FUNDER), O = funder.publicKey;
if (O.toBase58().startsWith("A3Mu2nQd")) throw new Error("refusing the mainnet funder key");
export const conn = makeConn(process.env.SOLANA_RPC_URL!);
export const AUX = JSON.parse(fs.readFileSync(`${OUT}/aux.json`, "utf8"));
export const E6 = 1_000_000n;
export const isNew = LABEL === "new";

export function rowsFor(set: string) {
  const ROWS = `${OUT}/rows-${set}-${LABEL}.json`, rows: any[] = [];
  const save = () => fs.writeFileSync(ROWS, JSON.stringify(rows, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n");
  const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${L.maskSecrets(l)}`);
  const st = { pass: 0, fail: 0, notrun: 0 };
  function row(id: string, ok: boolean, what: string, expect: string, actual: string, sig?: string, extra?: any) {
    ok ? st.pass++ : st.fail++; rows.push({ id, ok, what, expect, actual, sig: sig ?? null, ...(extra ?? {}) }); save();
    say(`${ok ? "PASS" : "FAIL"} ${id}: ${what} | expect ${expect} | actual ${actual}${sig ? ` | ${sig}` : ""}`);
  }
  function info(id: string, what: string, sig?: string) { rows.push({ id, ok: null, what, actual: what, sig: sig ?? null }); save(); say(`info ${id}: ${what}${sig ? ` | ${sig}` : ""}`); }
  function notRun(id: string, what: string) { st.notrun++; rows.push({ id, ok: null, notRun: true, what, actual: `NOT RUN: ${what}` }); save(); say(`NOT RUN ${id}: ${what}`); }
  /** send WITHOUT preflight; expect "OK" | "Custom:n" | builtin | "*" (any; compared new vs ctl) | "!OK" | {new, ctl} per-core */
  async function attempt(id: string, what: string, expect: string | string[] | { new: string | string[]; ctl: string | string[] }, ixs: TransactionInstruction[],
    signers: Keypair[] = [], payer: Keypair = funder, cuLimit = 600_000, extra?: (r: { tag: string; sig: string }) => Promise<any>) {
    await L.assertCluster(conn, "devnet");
    const r = await sendNoPreflight(conn, payer, ixs, signers, cuLimit);
    const o = outcome(r.err);
    const e0 = !Array.isArray(expect) && typeof expect === "object" ? (isNew ? expect.new : expect.ctl) : expect;
    const exp = Array.isArray(e0) ? e0 : [e0];
    const x = extra ? await extra({ tag: o.tag, sig: r.sig }) : undefined;
    const okv = exp.includes(o.tag) || exp.includes("*") || (exp.includes("!OK") && o.tag !== "OK");
    const perCore = !Array.isArray(expect) && typeof expect === "object";
    row(id, okv, what, exp.map(name).join(" | ") + (perCore ? ` (${LABEL}-specific)` : ""), `${name(o.tag)}${o.ix !== null ? ` (ix#${o.ix})` : ""}`, r.sig, { tag: o.tag, ...(x ?? {}) });
    return { ...r, tag: o.tag };
  }
  return { row, info, notRun, attempt, say, st, rows };
}
export function outcome(err: string | null): { tag: string; ix: number | null } {
  if (!err) return { tag: "OK", ix: null };
  let j: any; try { j = JSON.parse(err); } catch { return { tag: err.slice(0, 80), ix: null }; }
  const ie = j?.InstructionError; if (!ie) return { tag: err.slice(0, 80), ix: null };
  const v = ie[1]; return { tag: typeof v === "string" ? v : "Custom" in v ? `Custom:${v.Custom}` : JSON.stringify(v), ix: ie[0] };
}
export const name = (t: string) => (t === "*" ? "(any; compared new vs ctl)" : t === "!OK" ? "(any failure)" : t.startsWith("Custom:") ? `${t} ${L.leanErrorName(Number(t.slice(7)))}` : t);
export const m = (k: PublicKey, w: boolean, s = false): AccountMeta => ({ pubkey: k, isWritable: w, isSigner: s });
export const raw = (keys: AccountMeta[], data: number[] | Buffer) => new TransactionInstruction({ programId: P, keys, data: Buffer.from(data) });
export function diff(a: Buffer | null, b: Buffer | null): string {
  if (!a || !b) return `${a ? a.length : "none"} -> ${b ? b.length : "none"}`;
  if (a.length !== b.length) return `len ${a.length} -> ${b.length}`;
  const rs: [number, number][] = [];
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { const l = rs[rs.length - 1]; if (l && l[1] === i - 1) l[1] = i; else rs.push([i, i]); }
  return rs.length ? rs.map(([x, y]) => (x === y ? `${x}` : `${x}..${y}`)).join(",") : "none";
}
export const bal = async (k: PublicKey) => BigInt((await conn.getTokenAccountBalance(k, "confirmed").catch(() => ({ value: { amount: "0" } }))).value.amount);
/** create a program-owned (or `owner`-owned) zero account of `space` bytes */
export async function mkAcct(space: number, owner: PublicKey = P, kp = Keypair.generate()): Promise<PublicKey> {
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(space), space, programId: owner })], [kp]);
  return kp.publicKey;
}
export const createIx = async (kp: Keypair, space: number, owner: PublicKey = P) =>
  SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(space), space, programId: owner });
export { acct, sleep, sendTx, sendNoPreflight };

/** Per-program CU of a landed tx at every depth: [{prog, depth, consumed}] in log order + the tx total + the CU limit it asked for. */
export async function txCu(sig: string): Promise<{ tx: number; limit: number | null; progs: { prog: string; depth: number; consumed: number }[]; logs: string[] } | null> {
  for (let i = 0; i < 20; i++) {
    const t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
    if (t?.meta) {
      const stack: string[] = [], progs: { prog: string; depth: number; consumed: number }[] = [];
      for (const l of t.meta.logMessages ?? []) {
        let mm;
        if ((mm = /^Program (\S+) invoke \[(\d+)\]/.exec(l))) stack.push(mm[1]);
        else if ((mm = /^Program (\S+) consumed (\d+) of/.exec(l))) progs.push({ prog: mm[1], depth: stack.length, consumed: Number(mm[2]) });
        else if (/^Program (\S+) (success|failed)/.test(l)) stack.pop();
      }
      let limit: number | null = null;
      const msg: any = t.transaction.message, keys = msg.staticAccountKeys ?? msg.accountKeys;
      for (const ci of msg.compiledInstructions) {
        const pid = keys[ci.programIdIndex].toBase58(), data = Buffer.from(ci.data);
        if (pid === "ComputeBudget111111111111111111111111111111" && data[0] === 2) limit = data.readUInt32LE(1);
      }
      return { tx: t.meta.computeUnitsConsumed ?? 0, limit, progs, logs: t.meta.logMessages ?? [] };
    }
    await sleep(700);
  }
  return null;
}
