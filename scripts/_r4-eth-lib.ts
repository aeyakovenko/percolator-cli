/** Shared helpers for the round-4 ETH expansion (scripts/lean-mainnet-r4-eth.ts and its devnet rehearsal setup).
 *  No secrets are ever printed: keypairs are only loaded, RPC api keys are masked in every error path. */
import { errText, maskSecrets } from "../src/lean/mask.js";
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
} from "@solana/web3.js";
import * as crypto from "crypto";
import * as fs from "fs";
import {
  parseDex, parseMarket, parsePortfolio, parseInsReceipt, deriveDexVault, leanErrorName, ORACLE_AMM_CODE, setOracleAmmRev, type OracleAmmRev,
  V2_REVS, V2_CODE_BY_REV, manifestV2Rev, v2RevOfCode, type V2Rev, type V2Program,
  type Market, type Portfolio, type VaultAccounts,
} from "../src/lean/index.js";

export const HOME = process.env.HOME!;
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

/** Send + confirm with a fresh blockhash; re-broadcasts while waiting; retries only on transport-level problems
 *  (never on a program error). Throws an Error whose message carries the program logs' custom code. */
export async function sendTx(conn: Connection, payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[] = [], cuLimit = 400_000): Promise<string> {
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
      for (let i = 0; ; i++) {
        await sleep(500);
        const st = (await conn.getSignatureStatuses([sig]).catch(() => null))?.value[0];
        if (st?.err) throw new Error(`transaction failed: ${JSON.stringify(st.err)} (${sig})`);
        if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return sig;
        if (i % 4 === 3) {
          const h = await conn.getBlockHeight("confirmed").catch(() => 0);
          if (h > lastValidBlockHeight + 5) {
            const fin = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: true })).value[0];
            if (fin?.err) throw new Error(`transaction failed: ${JSON.stringify(fin.err)} (${sig})`);
            if (fin) return sig;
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
      await sleep(1500 * (attempt + 1));
    }
  }
  throw new Error(mask(String((lastErr as Error)?.message ?? lastErr)));
}
/** A fresh keypair + the createAccount instruction for it (rent-exempt, owned by `owner`). */
export async function newAccountIx(conn: Connection, payer: PublicKey, space: number, owner: PublicKey) {
  const kp = Keypair.generate();
  const lamports = await conn.getMinimumBalanceForRentExemption(space);
  return { kp, ix: SystemProgram.createAccount({ fromPubkey: payer, newAccountPubkey: kp.publicKey, lamports, space, programId: owner }) };
}
export async function acct(conn: Connection, k: PublicKey): Promise<Buffer | null> {
  const a = await conn.getAccountInfo(k, "confirmed");
  return a ? Buffer.from(a.data) : null;
}
/** Poll until `pred(account data)` holds at "confirmed" (RPC read lag after a confirmed write). */
export async function waitFor(conn: Connection, k: PublicKey, pred: (b: Buffer) => boolean, what: string, tries = 20): Promise<Buffer> {
  for (let i = 0; i < tries; i++) {
    const b = await acct(conn, k);
    if (b && pred(b)) return b;
    await sleep(700);
  }
  throw new Error(`timed out waiting for ${what} (${k.toBase58()})`);
}

// ------------------------------------------------------------------ values
/** A portfolio's value as the bounty counts it: free capital + locked margin + unrealized positive PnL (stored at the last refresh). */
export const pflValue = (p: Portfolio) => p.capital + p.totalLockedMm + p.legs.reduce((a, l) => a + l.posPnl, 0n);
/** The quote value of an insurance receipt's shares (floor). */
export const insValue = (shares: bigint, mk: Pick<Market, "insurance" | "totalInsShares">) => mk.totalInsShares === 0n ? 0n : (shares * mk.insurance) / mk.totalInsShares;
export const legOf = (p: Portfolio, marketId: bigint) => { const l = p.legs.find((x) => x.marketId === marketId && x.rawBasis > 0n); return l ? (l.side === 1 ? 1n : -1n) * l.rawBasis : 0n; };

export interface Conservation { slot: number; ok: boolean; V: bigint; spl: bigint; sum: bigint; line: string }
/** V == SPL == C + I + R + S + Rew from ONE getMultipleAccountsInfoAndContext (same slot). */
export async function conservation(conn: Connection, program: PublicKey, dex: PublicKey): Promise<Conservation> {
  const vault = deriveDexVault(program, dex)[0];
  const r = await conn.getMultipleAccountsInfoAndContext([dex, vault], "confirmed");
  const d = parseDex(Buffer.from(r.value[0]!.data)), spl = Buffer.from(r.value[1]!.data).readBigUInt64LE(64);
  // v2 @ a603814: + B (Dex.totalBuffer, the sum of the markets' bad-debt buffers); absent on r4
  const sum = d.totalCapital + d.totalInsurance + d.totalResidual + d.totalSurplus + d.totalRewards + (d.totalBuffer ?? 0n);
  const ok = d.vaultBalance === spl && spl === sum;
  return { slot: r.context.slot, ok, V: d.vaultBalance, spl, sum,
    line: `@slot ${r.context.slot} V=$${U(d.vaultBalance)} SPL=$${U(spl)} C=$${U(d.totalCapital)} I=$${U(d.totalInsurance)} R=$${U(d.totalResidual)} S=$${U(d.totalSurplus)} Rew=$${U(d.totalRewards)}${d.totalBuffer !== undefined ? ` B=$${U(d.totalBuffer)}` : ""}` };
}

// ------------------------------------------------------------------ spot
/** Coinbase spot cross-checked with Kraken (must agree within `agreeBps`); returns the midpoint in E6. */
export async function crossCheckedSpot(symbol: "BTC" | "ETH", agreeBps = 50): Promise<{ px: bigint; coinbase: number; kraken: number }> {
  const get = async (url: string) => { const r = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { Accept: "application/json", "User-Agent": "lean-r4/1.0" } }); if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`); return r.json() as Promise<any>; };
  const cb = Number((await get(`https://api.coinbase.com/v2/prices/${symbol}-USD/spot`))?.data?.amount);
  const kj = await get(`https://api.kraken.com/0/public/Ticker?pair=${symbol === "BTC" ? "XBTUSD" : "ETHUSD"}`);
  const t: any = kj?.result ? Object.values(kj.result)[0] : undefined;
  const kr = (Number(t?.b?.[0]) + Number(t?.a?.[0])) / 2;
  if (!(cb > 0) || !(kr > 0)) throw new Error(`${symbol} spot: bad reading coinbase=${cb} kraken=${kr}`);
  const gap = (Math.abs(cb - kr) / kr) * 1e4;
  if (gap > agreeBps) throw new Error(`${symbol} spot: Coinbase ${cb} and Kraken ${kr} differ ${gap.toFixed(1)} bps > ${agreeBps}`);
  return { px: BigInt(Math.round(((cb + kr) / 2) * 1e6)), coinbase: cb, kraken: kr };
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

/** Which OracleAmmMatcher revision is deployed at `programId` (by code hash), and make the client predictor use it. */
export async function detectOracleAmmRev(conn: Connection, programId: PublicKey): Promise<{ rev: OracleAmmRev | null; sha256: string | null; codeLen: number }> {
  let sha: string | null = null, codeLen = 0;
  for (const rev of Object.keys(ORACLE_AMM_CODE) as OracleAmmRev[]) {
    const h = await programCodeHash(conn, programId, ORACLE_AMM_CODE[rev].len);
    if (!h) return { rev: null, sha256: null, codeLen: 0 };
    sha = h.sha256; codeLen = h.codeLen;
    if (h.sha256 === ORACLE_AMM_CODE[rev].sha256 && h.restZero) { setOracleAmmRev(rev); return { rev, sha256: h.sha256, codeLen }; }
  }
  return { rev: null, sha256: sha, codeLen };
}

/** Which v2 revision (abi.ts V2Rev) the deployed `which` program is: by its on-chain code hash (the earliest revision
 *  with that ELF); when the code matches no
 *  pinned build (an older devnet deployment) the manifest's `commit` decides. Reads only. */
export async function detectV2Rev(conn: Connection, which: V2Program, programId: PublicKey, mani?: { abi?: unknown; commit?: unknown }): Promise<{ rev: V2Rev; source: "code" | "manifest"; sha256: string | null }> {
  let sha: string | null = null;
  for (const rev of [...V2_REVS].reverse()) {
    const want = V2_CODE_BY_REV[rev][which];
    const h = await programCodeHash(conn, programId, want.len);
    if (!h) break;
    sha = h.sha256;
    // several revisions can share a program's ELF (8dc1bbe changed only the insurance module): name the EARLIEST one,
    // as v2RevOfCode does — the live 08abab6 adapter is reported as 08abab6, not as 8dc1bbe
    if (h.sha256 === want.sha256 && h.restZero) return { rev: v2RevOfCode(which, h.sha256) ?? rev, source: "code", sha256: h.sha256 };
  }
  return { rev: manifestV2Rev(mani ?? { abi: "v2" }), source: "manifest", sha256: sha };
}

export { parseDex, parseMarket, parsePortfolio, parseInsReceipt, deriveDexVault };
export type { VaultAccounts };
