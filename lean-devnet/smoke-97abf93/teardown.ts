/** DEVNET ONLY. teardown.ts: unwind EVERY account the given core owns, before the program is closed, so no rent is stranded.
 *  Discovery is by getProgramAccounts(core) (Dex 136 B / Market 464 B / Portfolio 976 B); signers come from the run's keystore
 *  ($K/keys-<label>/<pubkey>.json, written by v265) and the capture files ($K/capture-*-<label>.jsonl, every Keypair.generate() of the
 *  kit suites). Order: Op 14 on every ACTIVE market once stale -> Op 13 ClearDeadLeg every open leg (other legs refreshed + trailing)
 *  -> Op 16 -> Op 17 ClaimResolved every leg slot -> drain insurance / buffer / reward (Ops 9 / 25 / 21, auth keys) -> Op 19 market
 *  -> Op 7 withdraw all capital + Op 19 every portfolio (owner signs) -> burn + close every SPL token account whose owner key we hold.
 *  Dex accounts (no close op) and the Dex vault token accounts (owned by the Dex PDA) stay; listed at the end with everything else.
 *  Env: SMOKE_LABEL, SMOKE_CORE, SMOKE_FUNDER, SMOKE_OUT, SOLANA_RPC_URL, KEYDIR ($K), TD_MAXWAIT_S (default 900). */
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { burn, closeAccount, createAccount, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, unpackAccount } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { LABEL, P, funder, O, conn, outcome, name, sleep } from "./_h.js";
import { U } from "../../scripts/_lean-lib.js";

const KD = process.env.KEYDIR!, OUT = process.env.SMOKE_OUT!, MAXWAIT = Number(process.env.TD_MAXWAIT_S ?? 900);
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${L.maskSecrets(l)}`);
const log: any[] = []; const note = (k: string, v: any) => { log.push({ k, ...v }); fs.writeFileSync(`${OUT}/teardown-${LABEL}.json`, JSON.stringify(log, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 1) + "\n"); };

// ---------------------------------------------------------------- keystore
const KS = new Map<string, Keypair>();
const add = (arr: number[]) => { const k = Keypair.fromSecretKey(Uint8Array.from(arr)); KS.set(k.publicKey.toBase58(), k); };
if (fs.existsSync(`${KD}/keys-${LABEL}`)) for (const f of fs.readdirSync(`${KD}/keys-${LABEL}`)) if (f.endsWith(".json")) add(JSON.parse(fs.readFileSync(`${KD}/keys-${LABEL}/${f}`, "utf8")));
for (const f of fs.readdirSync(KD)) if (f.startsWith("capture-") && f.endsWith(`-${LABEL}.jsonl`)) for (const l of fs.readFileSync(`${KD}/${f}`, "utf8").split("\n")) if (l.trim()) add(JSON.parse(l));
KS.set(O.toBase58(), funder);
const key = (k: PublicKey | null | undefined) => (k ? KS.get(k.toBase58()) ?? null : null);

async function send(ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 1_400_000) {
  await L.assertCluster(conn, "devnet");
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: O, recentBlockhash: blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs);
  const u = new Map<string, Keypair>([[O.toBase58(), funder]]); for (const s of signers) u.set(s.publicKey.toBase58(), s);
  tx.sign(...u.values());
  const raw = tx.serialize(), sig = await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 });
  for (let i = 0; ; i++) {
    await sleep(500);
    const s = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: i > 8 }).catch(() => null))?.value[0];
    if (s && (s.err || s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return { sig, ok: !s.err, tag: outcome(s.err ? JSON.stringify(s.err) : null).tag };
    if (i % 4 === 3) { if ((await conn.getBlockHeight("confirmed").catch(() => 0)) > lastValidBlockHeight + 5) return { sig, ok: false, tag: "expired" };
      await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => undefined); }
  }
}

type Acc = { pubkey: PublicKey; data: Buffer; lamports: number };
async function scan() {
  const a = await conn.getProgramAccounts(P, { commitment: "confirmed" });
  const out = { dex: [] as Acc[], mkt: [] as Acc[], pfl: [] as Acc[], other: [] as Acc[] };
  for (const x of a) { const d = Buffer.from(x.account.data), acc = { pubkey: x.pubkey, data: d, lamports: x.account.lamports }, kind = L.accountKind(d);
    if (kind === "dex") out.dex.push(acc); else if (kind === "market") out.mkt.push(acc); else if (kind === "portfolio") out.pfl.push(acc); else out.other.push(acc); }
  return out;
}
const dexInfo = new Map<string, { dex: PublicKey; mint: PublicKey; vault: PublicKey; tokenProgram: PublicKey; sink?: PublicKey }>();
async function vaultOf(dex: PublicKey) {
  const k = dex.toBase58(); if (dexInfo.has(k)) return dexInfo.get(k)!;
  const d = L.parseDex((await conn.getAccountInfo(dex, "confirmed"))!.data as Buffer), mi = await conn.getAccountInfo(d.quoteMint, "confirmed");
  const v = { dex, mint: d.quoteMint, vault: d.vault, tokenProgram: mi!.owner }; dexInfo.set(k, v); return v;
}
async function sinkOf(dex: PublicKey) {
  const v = await vaultOf(dex); if (v.sink) return v;
  v.sink = await createAccount(conn, funder, v.mint, O, Keypair.generate(), { commitment: "confirmed" }, v.tokenProgram); note("sink", { mint: v.mint.toBase58(), sink: v.sink.toBase58() }); return v;
}
/** every token account of `mint`: Helius getProgramAccountsV2 (paginated; plain getProgramAccounts on the token program is refused),
 *  falling back to getTokenLargestAccounts (top 20; enough for a smoke mint) */
async function tokenAccountsOfMint(mint: PublicKey, prog: PublicKey) {
  const out: { pubkey: PublicKey; account: any }[] = [];
  try {
    let pk: string | null = null;
    for (let page = 0; page < 50; page++) {
      const body = { jsonrpc: "2.0", id: 1, method: "getProgramAccountsV2", params: [prog.toBase58(), { encoding: "base64", commitment: "confirmed", limit: 1000, ...(pk ? { paginationKey: pk } : {}),
        filters: [...(prog.equals(TOKEN_PROGRAM_ID) ? [{ dataSize: 165 }] : []), { memcmp: { offset: 0, bytes: mint.toBase58() } }] }] };
      const r: any = await (await fetch(process.env.SOLANA_RPC_URL!, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
      if (r.error) throw new Error(r.error.message);
      for (const a of r.result.accounts ?? []) out.push({ pubkey: new PublicKey(a.pubkey), account: { ...a.account, owner: new PublicKey(a.account.owner), data: Buffer.from(a.account.data[0], "base64") } });
      pk = r.result.paginationKey ?? null; if (!pk) break;
    }
    return out;
  } catch (e) {
    note("tok-scan-fallback", { mint: mint.toBase58(), err: L.maskSecrets(String((e as Error).message)).slice(0, 160) });
    const l = (await conn.getTokenLargestAccounts(mint, "confirmed")).value, infos = await conn.getMultipleAccountsInfo(l.map((x) => x.address), "confirmed");
    return l.map((x, i) => ({ pubkey: x.address, account: infos[i] })).filter((x) => x.account);
  }
}
const VA = (v: { dex: PublicKey; mint: PublicKey; vault: PublicKey; tokenProgram: PublicKey }): L.VaultAccounts => ({ dex: v.dex, mint: v.mint, vault: v.vault, tokenProgram: v.tokenProgram });

(async () => {
  await L.assertCluster(conn, "devnet");
  const bal0 = await conn.getBalance(O);
  say(`TEARDOWN ${LABEL} core ${P.toBase58()} keystore ${KS.size} keys funder ${(bal0 / 1e9).toFixed(6)} SOL`);
  let s = await scan();
  say(`found dex ${s.dex.length} markets ${s.mkt.length} portfolios ${s.pfl.length} other ${s.other.length}`);

  // ---- 1. Op 14 on every ACTIVE market (once its oracle is stale)
  const act = () => s.mkt.map((a) => ({ a, m: L.parseMarket(a.data) })).filter((x) => x.m.status === L.STATUS.ACTIVE);
  const t0 = Date.now();
  while (act().length && (Date.now() - t0) / 1000 < MAXWAIT) {
    const slot = BigInt(await conn.getSlot("confirmed"));
    for (const { a, m } of act()) if (slot - m.lastOracleSlot > m.maxStaleness) { const r = await send([L.startWindDown(P, { market: a.pubkey })], [], 50_000); if (!r.ok && r.tag !== "Custom:101") note("op14-fail", { market: a.pubkey.toBase58(), tag: r.tag }); }
    s = await scan(); const left = act(); if (!left.length) break;
    const need = left.map(({ m }) => Number(m.lastOracleSlot + m.maxStaleness + 2n - slot)).reduce((x, y) => Math.min(x, y), 1e9);
    say(`op14: ${left.length} ACTIVE markets still fresh; next stale in ~${need} slots`); await sleep(Math.max(4000, Math.min(60000, need * 420)));
  }
  for (const { a, m } of act()) note("stranded-active", { market: a.pubkey.toBase58(), maxStaleness: m.maxStaleness });

  // ---- 2. Op 13 ClearDeadLeg every open leg on a WINDDOWN market
  const status = new Map<string, number>(); for (const a of s.mkt) status.set(a.pubkey.toBase58(), L.parseMarket(a.data).status);
  for (let pass = 0; pass < 4; pass++) {
    let prog = 0, todo = 0;
    for (const pa of (await scan()).pfl) {
      const p = L.parsePortfolio(pa.data);
      for (const leg of p.legs.filter((l) => l.side !== L.SIDE.FLAT && status.get(l.market.toBase58()) === L.STATUS.WINDDOWN)) {
        todo++;
        const cur = L.parsePortfolio((await conn.getAccountInfo(pa.pubkey, "confirmed"))!.data as Buffer);
        if (!cur.legs.find((l) => l.market.equals(leg.market) && l.side !== L.SIDE.FLAT)) continue;
        const others = cur.legs.filter((l) => l.side !== L.SIDE.FLAT && !l.market.equals(leg.market)).map((l) => l.market);
        const clr = L.clearDeadLeg(P, { dex: p.dex, market: leg.market, portfolio: pa.pubkey, otherMarkets: others });
        const tries: TransactionInstruction[][] = [[...others.map((m) => L.refreshLeg(P, { dex: p.dex, market: m, portfolio: pa.pubkey })), clr], [clr],
          [...others.map((m) => L.refreshLegProbe(P, { dex: p.dex, market: m, portfolio: pa.pubkey })), clr]];
        let done = false, last = "";
        for (const t of tries) { const r = await send(t); if (r.ok) { done = true; prog++; break; } last = r.tag; }
        if (!done) note("clear-fail", { pfl: pa.pubkey.toBase58(), market: leg.market.toBase58(), tag: last, pass });
      }
    }
    say(`clear pass ${pass}: ${prog} cleared of ${todo}`); if (!todo || !prog) break;
  }

  // ---- 3. Op 16 resolve, 4. Op 17 claim every leg slot on a RESOLVED market
  s = await scan();
  for (const a of s.mkt) { const m = L.parseMarket(a.data); if (m.status !== L.STATUS.WINDDOWN) continue;
    const r = await send([L.resolveMarket(P, { dex: m.dex, market: a.pubkey })], [], 100_000); if (!r.ok) note("op16-fail", { market: a.pubkey.toBase58(), tag: r.tag, oi: [m.oiLong, m.oiShort], legs: m.activeLegs }); }
  s = await scan(); for (const a of s.mkt) status.set(a.pubkey.toBase58(), L.parseMarket(a.data).status);
  for (const pa of s.pfl) { const p = L.parsePortfolio(pa.data);
    for (const leg of p.legs.filter((l) => l.side === L.SIDE.FLAT && status.get(l.market.toBase58()) === L.STATUS.RESOLVED)) {
      const r = await send([L.claimResolved(P, { dex: p.dex, market: leg.market, portfolio: pa.pubkey })], [], 100_000); if (!r.ok) note("op17-fail", { pfl: pa.pubkey.toBase58(), market: leg.market.toBase58(), tag: r.tag }); } }

  // ---- 5. drain + Op 19 every RESOLVED market
  s = await scan();
  for (const a of s.mkt) { const m = L.parseMarket(a.data); if (m.status !== L.STATUS.RESOLVED) { note("market-not-resolved", { market: a.pubkey.toBase58(), status: m.statusName }); continue; }
    const v = await sinkOf(m.dex), ixs: TransactionInstruction[] = [], sg: Keypair[] = [];
    if (m.insurance > 0n) { const k = key(m.insuranceAuth); if (k) { ixs.push(L.withdrawInsurance(P, VA(v), { market: a.pubkey, insuranceAuth: k.publicKey, destToken: v.sink!, amount: m.insurance })); sg.push(k); } }
    if (m.buffer > 0n) { const k = key(m.bufferAuth); if (k) { ixs.push(L.withdrawBuffer(P, VA(v), { market: a.pubkey, bufferAuth: k.publicKey, destToken: v.sink!, amount: m.buffer })); sg.push(k); } }
    if (m.rewardAccrued > 0n) { const k = key(m.rewardRecipient); if (k) { ixs.push(L.claimReward(P, VA(v), { market: a.pubkey, rewardAuth: k.publicKey, destToken: v.sink!, amount: 0n })); sg.push(k); } }
    if (ixs.length) { const r = await send(ixs, sg); if (!r.ok) note("drain-fail", { market: a.pubkey.toBase58(), tag: r.tag }); }
    const r = await send([L.closeAccount(P, { account: a.pubkey, authority: O, destination: O })], [], 50_000);
    if (!r.ok) { const m2 = L.parseMarket((await conn.getAccountInfo(a.pubkey, "confirmed"))!.data as Buffer);
      note("market-close-fail", { market: a.pubkey.toBase58(), tag: r.tag, I: m2.insurance, B: m2.buffer, R: m2.realizedPool, rew: m2.rewardAccrued, P: m2.totalPosPnl, legs: m2.activeLegs, insAuthKnown: !!key(m2.insuranceAuth), bufAuthKnown: !!key(m2.bufferAuth) }); } }

  // ---- 6. withdraw + Op 19 every portfolio
  s = await scan();
  for (const pa of s.pfl) { const p = L.parsePortfolio(pa.data), ow = key(p.owner);
    if (!ow) { note("pfl-owner-unknown", { pfl: pa.pubkey.toBase58(), owner: p.owner.toBase58(), capital: p.capital, legs: p.legs.length }); continue; }
    if (p.legs.length || p.totalLockedMm || p.totalMm || p.totalIm) { note("pfl-not-empty", { pfl: pa.pubkey.toBase58(), legs: p.legs.map((l) => `${l.sideName}:${status.get(l.market.toBase58()) ?? "?"}:${l.posPnl}`), locked: p.totalLockedMm }); continue; }
    const v = await sinkOf(p.dex), ixs: TransactionInstruction[] = [];
    if (p.capital > 0n) ixs.push(L.withdrawCollateral(P, VA(v), { portfolio: pa.pubkey, owner: ow.publicKey, destToken: v.sink!, amount: p.capital }));
    ixs.push(L.closeAccount(P, { account: pa.pubkey, authority: ow.publicKey, destination: O }));
    const r = await send(ixs, [ow]); if (!r.ok) note("pfl-close-fail", { pfl: pa.pubkey.toBase58(), tag: r.tag, capital: p.capital }); }

  // ---- 7. SPL token accounts of every Dex mint whose owner key we hold (burn + close; rent -> funder)
  s = await scan(); for (const a of s.dex) await vaultOf(a.pubkey);
  let tokClosed = 0, tokLeft = 0;
  for (const v of dexInfo.values()) {
    const accs = await tokenAccountsOfMint(v.mint, v.tokenProgram);
    note("tok-scan", { mint: v.mint.toBase58(), n: accs.length });
    for (const x of accs) { let ta; try { ta = unpackAccount(x.pubkey, x.account, v.tokenProgram); } catch { continue; }
      const ow = key(ta.owner); if (!ow) { tokLeft++; continue; }
      try { if (ta.amount > 0n) await burn(conn, funder, x.pubkey, v.mint, ow, ta.amount, [], { commitment: "confirmed" }, v.tokenProgram);
        await closeAccount(conn, funder, x.pubkey, O, ow, [], { commitment: "confirmed" }, v.tokenProgram); tokClosed++; }
      catch (e) { tokLeft++; note("tok-close-fail", { tok: x.pubkey.toBase58(), err: L.maskSecrets(String((e as Error).message)).slice(0, 160) }); } }
  }

  // ---- 8. what is left
  s = await scan();
  const sum = (a: Acc[]) => a.reduce((x, y) => x + y.lamports, 0);
  const left = { dex: s.dex.length, dexLamports: sum(s.dex), markets: s.mkt.length, marketLamports: sum(s.mkt), pfls: s.pfl.length, pflLamports: sum(s.pfl), other: s.other.length, otherLamports: sum(s.other),
    tombstones: s.other.filter((a) => a.data.length >= 4 && a.data.readUInt32LE(0) === L.MAGIC_CLOSED).length, tokClosed, tokLeft, funderDelta: (await conn.getBalance(O)) - bal0 };
  note("left", left);
  say(`LEFT dex ${left.dex} (${(left.dexLamports / 1e9).toFixed(6)} SOL) markets ${left.markets} (${(left.marketLamports / 1e9).toFixed(6)}) portfolios ${left.pfls} (${(left.pflLamports / 1e9).toFixed(6)}) other ${left.other} (${(left.otherLamports / 1e9).toFixed(6)}); tokens closed ${tokClosed} left ${tokLeft}; funder ${left.funderDelta >= 0 ? "+" : ""}${(left.funderDelta / 1e9).toFixed(6)} SOL`);
  say(`DONE teardown ${LABEL} fails ${log.filter((x) => /fail|unknown|not-|stranded/.test(x.k)).length}`);
  process.exit(0);
})().catch((e) => { console.error(L.maskSecrets(String(e?.stack ?? e))); process.exit(1); });
