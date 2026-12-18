/** Shared helpers of the scripts in this directory (the deploy runbook, the canary, the keepers).
 *  No secrets are ever printed: keypairs are only loaded / written 0600, RPC api keys are masked in every error path. */
import { errText, maskSecrets } from "../src/lean/mask.js";
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction, TransactionInstruction,
} from "@solana/web3.js";
import * as crypto from "crypto";
import * as fs from "fs";
import {
  parseDex, parseMarket, deriveDexVault, leanErrorName, writeSecretFile, LEAN_CODE, type LeanProgram,
  pythCheckedSource, PythAdapterPusher, coinbaseV2Source, krakenSource, type Market, type Portfolio,
} from "../src/lean/index.js";

export const HOME = process.env.HOME!;
/** The manifest of the LIVE mainnet round, for every script's default: lean-mainnet-v5.json (round 8) once the round-8
 *  migration has completed it (`round8CompleteAt`), lean-mainnet-v4.json (round 7) until then. The fallback (and v4)
 *  can be deleted once round 8 is live. scripts/lean-live-manifest.sh is the same rule for the shell start scripts. */
export function liveManifestPath(repo: string): string {
  // round 16: lean-mainnet-v13.json once scripts/lean-mainnet-r16-migrate.ts has verified it (`round16CompleteAt`)
  const v13 = `${repo}/lean-mainnet-v13.json`;
  try { if (JSON.parse(fs.readFileSync(v13, "utf8")).round16CompleteAt) return v13; } catch { /* not there yet */ }
  // round 15: lean-mainnet-v12.json once scripts/lean-mainnet-r15-migrate.ts has verified it (`round15CompleteAt`)
  const v12 = `${repo}/lean-mainnet-v12.json`;
  try { if (JSON.parse(fs.readFileSync(v12, "utf8")).round15CompleteAt) return v12; } catch { /* not there yet */ }
  // round 14: lean-mainnet-v11.json once scripts/lean-mainnet-r14-migrate.ts has verified it (`round14CompleteAt`)
  const v11 = `${repo}/lean-mainnet-v11.json`;
  try { if (JSON.parse(fs.readFileSync(v11, "utf8")).round14CompleteAt) return v11; } catch { /* not there yet */ }
  // round 13: lean-mainnet-v10.json once scripts/lean-mainnet-r13-migrate.ts has verified it (`round13CompleteAt`)
  const v10 = `${repo}/lean-mainnet-v10.json`;
  try { if (JSON.parse(fs.readFileSync(v10, "utf8")).round13CompleteAt) return v10; } catch { /* not there yet */ }
  // round 12: lean-mainnet-v9.json once scripts/lean-mainnet-r12-migrate.ts has verified it (`round12CompleteAt`)
  const v9 = `${repo}/lean-mainnet-v9.json`;
  try { if (JSON.parse(fs.readFileSync(v9, "utf8")).round12CompleteAt) return v9; } catch { /* not there yet */ }
  // round 11: lean-mainnet-v8.json once scripts/lean-mainnet-r11-migrate.ts has verified it (`round11CompleteAt`)
  const v8 = `${repo}/lean-mainnet-v8.json`;
  try { if (JSON.parse(fs.readFileSync(v8, "utf8")).round11CompleteAt) return v8; } catch { /* not there yet */ }
  // round 10: lean-mainnet-v7.json once scripts/lean-mainnet-r10-migrate.ts has verified it (`round10CompleteAt`)
  const v7 = `${repo}/lean-mainnet-v7.json`;
  try { if (JSON.parse(fs.readFileSync(v7, "utf8")).round10CompleteAt) return v7; } catch { /* not there yet */ }
  // round 9: lean-mainnet-v6.json once scripts/lean-mainnet-r9-migrate.ts has verified it (`round9CompleteAt`)
  const v6 = `${repo}/lean-mainnet-v6.json`;
  try { if (JSON.parse(fs.readFileSync(v6, "utf8")).round9CompleteAt) return v6; } catch { /* not there yet */ }
  const v5 = `${repo}/lean-mainnet-v5.json`;
  try { if (JSON.parse(fs.readFileSync(v5, "utf8")).round8CompleteAt) return v5; } catch { /* not there yet */ }
  return `${repo}/lean-mainnet-v4.json`;
}
export const mask = maskSecrets;
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const loadKp = (p: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p, "utf8"))));
/** micro-USDC -> "12.345678" */
export const U = (x: bigint) => `${x < 0n ? "-" : ""}${(x < 0n ? -x : x) / 1_000_000n}.${((x < 0n ? -x : x) % 1_000_000n).toString().padStart(6, "0")}`;
/** "420.69" -> 420690000n (exact decimal parse, no floats) */
export function parseUsd(s: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(s.trim());
  if (!m) throw new Error(`bad USD amount "${s}" (use up to 6 decimals)`);
  return BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0"));
}

/** fetch with retries: transient "fetch failed" / 429 must not abort a multi-step run. */
const retryFetch: typeof fetch = async (input: any, init?: any) => {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(input, init);
      if (r.status === 429 && i < 8) { await sleep(600 * (i + 1)); continue; }
      return r;
    } catch (e) { if (i >= 8) throw e; await sleep(600 * (i + 1)); }
  }
};
export const makeConn = (rpc: string) => new Connection(rpc, { commitment: "confirmed", fetch: retryFetch as any, disableRetryOnRateLimit: true });

// ------------------------------------------------------------------ manifest (atomic writes; keys are only ever ADDED)
export function readManifest(path: string): any { return JSON.parse(fs.readFileSync(path, "utf8")); }
export function writeManifest(path: string, m: any) {
  const tmp = `${path}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(m, null, 2) + "\n");
  fs.renameSync(tmp, path);
}
/** Load a keypair file, or create it 0600 when `create` (never in a DRY run: the caller passes create=false and gets an
 *  in-memory key that is NOT persisted, good only for simulation). */
export function keypairFile(path: string, create: boolean): { kp: Keypair; persisted: boolean } {
  if (fs.existsSync(path)) return { kp: loadKp(path), persisted: true };
  const kp = Keypair.generate();
  if (create) writeSecretFile(path, JSON.stringify(Array.from(kp.secretKey)));
  return { kp, persisted: create };
}

// ------------------------------------------------------------------ checks
export class Checks {
  pass = 0; fails: string[] = []; notes: string[] = [];
  ok(c: boolean, msg: string) { if (c) { this.pass++; console.log(`  OK   ${msg}`); } else { this.fails.push(msg); console.log(`  FAIL ${msg}`); } return c; }
  note(msg: string) { this.notes.push(msg); console.log(`  NOTE ${msg}`); }
}

// ------------------------------------------------------------------ transactions
export function customCode(e: unknown): number | null {
  const s = errText(e);
  const m = /custom program error: 0x([0-9a-fA-F]+)/.exec(s) ?? /"Custom":\s*(\d+)/.exec(s);
  if (!m) return null;
  return m[0].startsWith("custom") ? parseInt(m[1], 16) : Number(m[1]);
}
export const errName = (e: unknown) => { const c = customCode(e); return c === null ? mask(String((e as Error)?.message ?? e)).replace(/\s+/g, " ").slice(0, 160) : `${c} ${leanErrorName(c)}`; };

const isConfirmed = (st: { confirmationStatus?: string | null } | null | undefined) => !!st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized");
/** Send + confirm with a fresh blockhash; re-broadcasts while waiting; retries only on transport-level problems
 *  (never on a program error). Throws an Error whose message carries the program logs' custom code. */
export async function sendTx(conn: Connection, payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[] = [], cuLimit = 400_000,
  /** test hooks: poll interval (default 500 ms) and how many post-expiry status checks a signature that is still only
   *  "processed" gets before sendTx gives up with an UNCONFIRMED error (default 20 = ~40 s), retry backoff (1500 ms) */
  opt: { pollMs?: number; expiredProcessedChecks?: number; backoffMs?: number } = {}): Promise<string> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
      const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash })
        .add(ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit })).add(...ixs);
      const uniq = new Map<string, Keypair>([[payer.publicKey.toBase58(), payer]]);
      for (const s of signers) uniq.set(s.publicKey.toBase58(), s);
      tx.sign(...uniq.values());
      const raw = tx.serialize();
      const sig = await conn.sendRawTransaction(raw, { preflightCommitment: "confirmed", maxRetries: 0 });
      // From here on the transaction may land: NEVER build a second one unless this one has provably expired
      // (a duplicate deposit must be impossible). Transport hiccups while polling are swallowed.
      // issue #145: once ANY status answer reported this signature, a later "not found" is an unknown outcome
      // (a lagging load-balanced node, or a dropped fork) - never a licence to build a second transaction.
      let expiredProcessed = 0, seen = false;
      for (let i = 0; ; i++) {
        await sleep(opt.pollMs ?? 500);
        const st = (await conn.getSignatureStatuses([sig]).catch(() => null))?.value[0];
        if (st) seen = true;
        if (st?.err) throw new Error(`transaction failed: ${JSON.stringify(st.err)} (${sig})`);
        if (isConfirmed(st)) return sig;
        if (i % 4 === 3) {
          const h = await conn.getBlockHeight("confirmed").catch(() => 0);
          if (h > lastValidBlockHeight + 5) {
            const fin = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: true })).value[0];
            if (fin?.err) throw new Error(`transaction failed: ${JSON.stringify(fin.err)} (${sig})`);
            if (isConfirmed(fin)) return sig;
            // issue #137: seen, but only "processed" (a fork that may still be dropped): neither landed nor safe to
            // rebuild. Keep watching; if it never confirms, give up with an error that is NOT retried (no second
            // transaction) and names the signature, so the caller reconciles before it advances any state.
            if (fin) {
              seen = true;
              if (++expiredProcessed >= (opt.expiredProcessedChecks ?? 20))
                throw new Error(`UNCONFIRMED: ${sig} is still only "processed" after its blockhash expired; outcome unknown — check the chain before sending again`);
              continue;
            }
            if (seen) throw new Error(`UNCONFIRMED: ${sig} was reported earlier but the history lookup no longer finds it; outcome unknown — check the chain before sending again`);
            throw new Error("block height exceeded");
          }
          await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => undefined);
        }
      }
    } catch (e) {
      lastErr = e;
      const t = errText(e);
      // "Transaction simulation failed: Blockhash not found" is the PREFLIGHT of an RPC node that has not seen the blockhash
      // yet: nothing was forwarded, so a fresh blockhash and a new attempt are safe (it used to be thrown as a
      // "Simulation failed" before the retry rule below was reached)
      const preflightBlockhash = customCode(e) === null && /blockhash not found/i.test(t) && !/transaction failed/i.test(t);
      if (!preflightBlockhash && (customCode(e) !== null || /transaction failed|Simulation failed|InstructionError/i.test(t))) throw new Error(mask(t + (((e as any)?.logs ?? []) as string[]).slice(-6).join(" | ")));
      if (!/block height exceeded|blockhash not found/i.test(t)) throw new Error(mask(t));
      await sleep((opt.backoffMs ?? 1500) * (attempt + 1));
    }
  }
  throw new Error(mask(String((lastErr as Error)?.message ?? lastErr)));
}
/** DEVNET proofs: SEND a transaction WITHOUT preflight (it is expected to fail on chain) and read its result back:
 *  { sig, ok, code } — code = the custom program error of the failed instruction (null when it landed or failed
 *  otherwise). The fee is paid either way. */
export async function sendNoPreflight(conn: Connection, payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[] = [], cuLimit = 400_000): Promise<{ sig: string; ok: boolean; code: number | null; err: string | null }> {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit })).add(...ixs);
  const uniq = new Map<string, Keypair>([[payer.publicKey.toBase58(), payer]]);
  for (const s of signers) uniq.set(s.publicKey.toBase58(), s);
  tx.sign(...uniq.values());
  const raw = tx.serialize(), sig = await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 });
  for (let i = 0; ; i++) {
    await sleep(500);
    const st = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: i > 8 }).catch(() => null))?.value[0];
    if (st && (st.err || st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
      const e = st.err ? JSON.stringify(st.err) : null;
      return { sig, ok: !st.err, code: e ? customCode(e) : null, err: e };
    }
    if (i % 4 === 3) {
      if ((await conn.getBlockHeight("confirmed").catch(() => 0)) > lastValidBlockHeight + 5) throw new Error(`sendNoPreflight: ${sig} expired without landing`);
      await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => undefined);
    }
  }
}
export async function acct(conn: Connection, k: PublicKey): Promise<Buffer | null> {
  const a = await conn.getAccountInfo(k, "confirmed");
  return a ? Buffer.from(a.data) : null;
}

export interface SimResult { ok: boolean; code: number | null; name: string; cu: number; logs: string[] }
/** simulateTransaction without signatures (sigVerify off): what the DEPLOYED program would do right now. Sends nothing. */
export async function simulate(conn: Connection, payer: PublicKey, ixs: TransactionInstruction[], cu = 1_400_000): Promise<SimResult> {
  const tx = new Transaction({ feePayer: payer, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs);
  let r;
  try { r = (await conn.simulateTransaction(tx)).value; }
  catch (e) { return { ok: false, code: null, name: maskSecrets(String((e as Error)?.message ?? e)).replace(/\s+/g, " ").slice(0, 200), cu: 0, logs: [] }; }
  const used = r.unitsConsumed ?? 0, logs = r.logs ?? [];
  if (!r.err) return { ok: true, code: null, name: "OK", cu: used, logs };
  const ie = (r.err as any).InstructionError;
  if (ie && typeof ie[1] === "object" && "Custom" in ie[1]) return { ok: false, code: ie[1].Custom, name: `ix#${ie[0]} ${ie[1].Custom} ${leanErrorName(ie[1].Custom)}`, cu: used, logs };
  return { ok: false, code: null, name: JSON.stringify(r.err), cu: used, logs };
}

// ------------------------------------------------------------------ values
/** raw basis of a portfolio's leg in `marketId` on `side` (0 when flat / absent) */
export const legRaw = (p: Portfolio, marketId: bigint, side: number) => p.legs.find((l) => l.marketId === marketId && l.side === side && l.rawBasis > 0n)?.rawBasis ?? 0n;

export interface Conservation { slot: number; ok: boolean; V: bigint; spl: bigint; sum: bigint; surplus: bigint; line: string }
/** V == C + I + R + Rew + B and V <= SPL from ONE getMultipleAccountsInfoAndContext (same slot). SPL may exceed V: anyone can
 *  SPL-transfer tokens straight into the Dex vault token account (a donation nobody can claim back); that is not a loss, so
 *  it is reported as `surplus`, not as a failure (found by the AnTT port's trace invariant: V == SPL is not invariant). */
export async function conservation(conn: Connection, program: PublicKey, dex: PublicKey): Promise<Conservation> {
  const vault = deriveDexVault(program, dex)[0];
  const r = await conn.getMultipleAccountsInfoAndContext([dex, vault], "confirmed");
  const d = parseDex(Buffer.from(r.value[0]!.data)), spl = Buffer.from(r.value[1]!.data).readBigUInt64LE(64);
  const sum = d.totalCapital + d.totalInsurance + d.totalResidual + d.totalRewards + d.totalBuffer;
  const ok = d.vaultBalance === sum && spl >= d.vaultBalance, surplus = spl > d.vaultBalance ? spl - d.vaultBalance : 0n;
  return { slot: r.context.slot, ok, V: d.vaultBalance, spl, sum, surplus,
    line: `@slot ${r.context.slot} V=$${U(d.vaultBalance)} SPL=$${U(spl)} C=$${U(d.totalCapital)} I=$${U(d.totalInsurance)} R=$${U(d.totalResidual)} Rew=$${U(d.totalRewards)} B=$${U(d.totalBuffer)}${surplus > 0n ? ` (donated surplus $${U(surplus)})` : ""}` };
}

// ------------------------------------------------------------------ deployed-program verification
const LOADER_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
/** sha256 of the first `len` bytes of an upgradeable program's code + whether the rest is zero padding + its upgrade authority. */
export async function programCodeHash(conn: Connection, programId: PublicKey, len: number): Promise<{ sha256: string; restZero: boolean; authority: string | null; codeLen: number } | null> {
  const p = await conn.getAccountInfo(programId, "confirmed");
  if (!p || !p.executable || !p.owner.equals(LOADER_UPGRADEABLE) || p.data.length < 36) return null;
  const pd = await conn.getAccountInfo(new PublicKey(p.data.subarray(4, 36)), "confirmed");
  if (!pd) return null;
  const d = Buffer.from(pd.data), code = d.subarray(45);
  return {
    sha256: crypto.createHash("sha256").update(code.subarray(0, len)).digest("hex"), restZero: code.subarray(len).every((x) => x === 0),
    authority: d[12] === 1 ? new PublicKey(d.subarray(13, 45)).toBase58() : null, codeLen: code.length,
  };
}
/** Is the deployed `which` program the pinned build (abi.ts LEAN_CODE)? Reads only. `pinned: false` = the program was
 *  upgraded (or is another build): this client still speaks the one ABI it knows — the caller logs it loudly. */
export async function detectLeanCode(conn: Connection, which: LeanProgram, programId: PublicKey): Promise<{ pinned: boolean; sha256: string | null; label: string }> {
  const want = LEAN_CODE[which], h = await programCodeHash(conn, programId, want.len);
  const pinned = !!h && h.sha256 === want.sha256 && h.restZero;
  return { pinned, sha256: h?.sha256 ?? null,
    label: pinned ? `the pinned ${which} build (abi.ts LEAN_CODE: first built at ${want.since}, ${want.len} B; on-chain code hash)`
      : `NOT the pinned ${which} build (abi.ts LEAN_CODE: ${want.since}, ${want.len} B; on chain: code ${h ? `${h.sha256.slice(0, 16)}…, ${h.codeLen} B` : "unreadable"}): this client assumes the rules of ${which} ${want.since}` };
}

// ------------------------------------------------------------------ one Pyth push (keeper-less contexts)
/** One cross-checked REAL Pyth push through a market's oracle adapter (post with full verification when needed, then
 *  the permissionless adapter crank). `seedTag` keeps our scratch account apart from the keepers'. */
export function pythCranker(conn: Connection, payer: Keypair, a: { adapter: PublicKey; adapterCfg: PublicKey; percolator: PublicKey; market: PublicKey; feedId: string; symbol: string; shardId?: number; treasuryId?: number; seedTag?: string; log?: (l: string) => void }) {
  let key: string | undefined;
  try { key = fs.readFileSync(process.env.PYTH_KEY_FILE ?? `${HOME}/.pyth`, "utf8").replace(/\s/g, "") || undefined; } catch { key = undefined; }
  const log = (l: string) => (a.log ?? (() => undefined))(maskSecrets(l));
  const src = pythCheckedSource({ feedId: a.feedId, hermes: { apiKey: key, timeoutMs: 8_000 }, exchanges: [coinbaseV2Source({ symbol: a.symbol }), krakenSource({ symbol: a.symbol })], maxDisagreeBps: 50, minExchanges: 1, log });
  const pusher = new PythAdapterPusher({ conn, payer, adapterProgram: a.adapter, adapterCfg: a.adapterCfg, percolator: a.percolator, market: a.market, feedId: a.feedId,
    shardId: a.shardId, treasuryId: a.treasuryId, source: { latest: () => src.latest() }, seedTag: a.seedTag ?? "r5", confirmTimeoutMs: 30_000, log });
  return {
    /** one push; returns the result and the market after it */
    async crank(): Promise<{ sig: string | null; capped: boolean; price: bigint; feedPrice: bigint; market: Market }> {
      for (let i = 0; ; i++) {
        try {
          if ((await src.read(Date.now())) === null || !src.latest()) throw new Error("no cross-checked Pyth price");
          const m0 = parseMarket((await acct(conn, a.market))!), slot = BigInt(await conn.getSlot("confirmed"));
          const r = await pusher.push({ m: m0, slot });
          for (let k = 0; k < 20; k++) { const m1 = parseMarket((await acct(conn, a.market))!); if (m1.lastOracleSlot > m0.lastOracleSlot) return { sig: r.sig, capped: r.capped, price: r.price, feedPrice: r.feedPrice, market: m1 }; await sleep(500); }
          throw new Error("the crank did not move lastOracleSlot");
        } catch (e) { if (i >= 3) throw new Error(maskSecrets(String((e as Error)?.message ?? e)).slice(0, 300)); await sleep(1500); }
      }
    },
    feedPrice: () => src.latest()?.priceE6 ?? null,
    async read() { await src.read(Date.now()); return src.latest(); },
  };
}
