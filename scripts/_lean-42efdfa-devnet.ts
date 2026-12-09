/**
 * DEVNET ONLY. The in-place upgrade rehearsal of the round-7 mirror (scripts/lean-42efdfa-devnet.sh mirror + bed) from
 * the LIVE code (8dc1bbe) to percolator-lean 42efdfa, phase by phase:
 *
 *   programs                 which revision each of the five programs runs now (code hash) and its code space
 *   snapshot <label>         every account the five programs own: key, kind, size, sha256 of its data; the Dex
 *                            conservation of every Dex -> <OUT>/snap-<label>.json
 *   diff <a> <b>             the accounts whose bytes differ between two snapshots (by kind)
 *   set <rev> <program|all>  ExtendProgram when the ELF is larger than the code space, then the <rev> ELF onto the SAME
 *                            program id (the upgrade authority is the funder). all = matcher, adapter, reward, insurance,
 *                            core, one after the other, 8 s apart (the keepers keep running: a mixed-version window)
 *   money <label>            what moves money through the modules, on BOTH mirror markets, every step a landed
 *                            transaction checked against the client's arithmetic and the Dex conservation:
 *                              - our EXISTING insurance receipt (written by the old code): Withdraw $1 of shares, Deposit $1
 *                              - a FRESH receipt that signs: Deposit $1, Withdraw all; unsigned -> MissingRequiredSignature
 *                              - op 25 WithdrawBuffer $1 by the bufferAuth (the funder), op 24 DepositBuffer $1 back;
 *                                op 25 by another key -> 102 (simulated)
 *                              - funding: the market's net funding since birth (from the K indices)
 * No secret is printed; the RPC key is masked.
 */
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import {
  V2_CODE_BY_REV, V2_PROGRAMS, V2_REVS, LEAN_ABI, assertDevnet, maskSecrets, accountKind, parseDex, parseMarket, parseInsPool, parseModuleInsReceipt,
  insDeposit, insWithdraw, insDepositMint, insWithdrawPayout, depositBuffer, withdrawBuffer, deriveDexVault, oracleFundingNetE6, discoverModuleInsReceipts,
  MAGIC_INS_POOL, MAGIC_INS_RECEIPT, INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE, type V2Program, type V2Rev, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, programCodeHash, sleep, Checks, conservation, errName } from "./_r4-eth-lib.js";
import { simulate } from "./_r5-lib.js";

const MANI = process.env.X42_MANIFEST!, BED = process.env.X42_BED ?? "", KEY_DIR = process.env.X42_KEY_DIR!, OUT = process.env.X42_OUT!;
const [PHASE, A1, A2] = process.argv.slice(2);
const mani = readManifest(MANI), bed = BED && fs.existsSync(BED) ? JSON.parse(fs.readFileSync(BED, "utf8")) : null;
if (!String(mani.cluster).startsWith("devnet")) throw new Error(`${MANI} is not a devnet manifest`);
const rpcUrl = process.env.SOLANA_RPC_URL ?? `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = makeConn(rpcUrl), FUNDER_KEY = `${HOME}/.config/solana/id.json`, funder = loadKp(FUNDER_KEY), O = funder.publicKey;
const SOLANA_CLI = process.env.SOLANA_CLI ?? `${HOME}/.local/agave-latest/bin/solana`;
const BUILD: Record<string, string> = { "8dc1bbe": "/home/ubuntu/build-tree/8dc1bbe/0bf0352/percolator-lean/build", "42efdfa": "/home/ubuntu/build-tree/42efdfa/f9d2737/percolator-lean/build", "55c7815": "/home/ubuntu/build-tree/55c7815/f9d2737/percolator-lean/build", "c1edaff": "/home/ubuntu/build-tree/c1edaff/b37b7af/percolator-lean/build", "2e5f160": "/home/ubuntu/build-tree/2e5f160/percolator-lean/build", "cac0572": "/home/ubuntu/build-tree/cac0572/percolator-lean/build" };
const IDS: Record<V2Program, PublicKey> = { percolator: new PublicKey(mani.percolator), oracle_adapter: new PublicKey(mani.oracleAdapter), reward_module: new PublicKey(mani.rewardModule), insurance_module: new PublicKey(mani.insuranceModule), oracle_amm_matcher: new PublicKey(mani.oracleAmmMatcher) };
const P = IDS.percolator, INSM = IDS.insurance_module, DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] }, fTok = getAssociatedTokenAddressSync(MINT, O);
const say = (l: string) => console.log(maskSecrets(l));
const ck = new Checks();
fs.mkdirSync(OUT, { recursive: true });
const j = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n";

/** the revisions whose ELF of `p` is the deployed one (several revisions can share an ELF) */
async function revsOf(p: V2Program): Promise<{ revs: V2Rev[]; sha256: string | null; codeLen: number; authority: string | null }> {
  let sha: string | null = null, codeLen = 0, authority: string | null = null; const revs: V2Rev[] = [];
  for (const r of V2_REVS) { const want = V2_CODE_BY_REV[r][p], h = await programCodeHash(conn, IDS[p], want.len); if (!h) continue; codeLen = h.codeLen; authority = h.authority; if (h.sha256 === want.sha256 && h.restZero) { revs.push(r); sha = h.sha256; } else sha ??= null; }
  if (!sha) { const pa = await conn.getAccountInfo(IDS[p]), pd = await conn.getAccountInfo(new PublicKey(pa!.data.subarray(4, 36))); const code = Buffer.from(pd!.data).subarray(45); let e = code.length; while (e > 0 && code[e - 1] === 0) e--; sha = crypto.createHash("sha256").update(code.subarray(0, e)).digest("hex"); }
  return { revs, sha256: sha, codeLen, authority };
}
async function programs() {
  const out: any = {};
  for (const p of V2_PROGRAMS) { const r = await revsOf(p); out[p] = { id: IDS[p].toBase58(), ...r }; say(`  ${p.padEnd(18)} ${IDS[p].toBase58()}: ${r.revs.length ? r.revs.join(" = ") : "UNKNOWN CODE"} (sha256 ${r.sha256?.slice(0, 16)}…, code space ${r.codeLen} B, upgrade authority ${r.authority === O.toBase58() ? "the funder" : r.authority})`); }
  return out;
}

async function snapshot(label: string) {
  await assertDevnet(conn);
  const out: any = { label, at: new Date().toISOString(), slot: await conn.getSlot("confirmed"), programs: await programs(), accounts: {}, dexes: {} };
  for (const p of V2_PROGRAMS) {
    const rows = await conn.getProgramAccounts(IDS[p], { commitment: "confirmed" });
    for (const a of rows) {
      const d = Buffer.from(a.account.data);
      let kind = accountKind(d) as string | null;
      if (!kind && d.length === INS_POOL_SIZE && d.readUInt32LE(0) === MAGIC_INS_POOL) kind = "insPool";
      if (!kind && d.length === MODULE_INS_RECEIPT_SIZE && d.readUInt32LE(0) === MAGIC_INS_RECEIPT) kind = "moduleInsReceipt";
      out.accounts[a.pubkey.toBase58()] = { program: p, kind: kind ?? `unknown-${d.length}`, size: d.length, sha256: crypto.createHash("sha256").update(d).digest("hex"), lamports: a.account.lamports };
      if (kind === "dex") { const c = await conservation(conn, P, a.pubkey); out.dexes[a.pubkey.toBase58()] = { ok: c.ok, line: c.line }; ck.ok(c.ok, `Dex ${a.pubkey.toBase58()} conservation ${c.line}`); }
    }
  }
  const kinds: Record<string, number> = {}; for (const a of Object.values<any>(out.accounts)) kinds[`${a.program}:${a.kind}`] = (kinds[`${a.program}:${a.kind}`] ?? 0) + 1;
  out.kinds = kinds;
  say(`  snapshot ${label} @slot ${out.slot}: ${Object.keys(out.accounts).length} accounts — ${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(", ")}`);
  ck.ok(!Object.values<any>(out.accounts).some((a) => String(a.kind).startsWith("unknown")), "every account of the five programs is of a kind and size the client knows");
  fs.writeFileSync(`${OUT}/snap-${label}.json`, j(out));
}
function diff(a: string, b: string) {
  const x = JSON.parse(fs.readFileSync(`${OUT}/snap-${a}.json`, "utf8")), y = JSON.parse(fs.readFileSync(`${OUT}/snap-${b}.json`, "utf8"));
  const changed: Record<string, number> = {}, same: Record<string, number> = {}; let gone = 0, born = 0, resized = 0;
  for (const [k, v] of Object.entries<any>(x.accounts)) { const w = y.accounts[k]; if (!w) { gone++; continue; } if (w.size !== v.size || w.program !== v.program) resized++; const t = `${v.program}:${v.kind}`; if (w.sha256 === v.sha256) same[t] = (same[t] ?? 0) + 1; else changed[t] = (changed[t] ?? 0) + 1; }
  for (const k of Object.keys(y.accounts)) if (!x.accounts[k]) born++;
  say(`  ${a} (slot ${x.slot}) -> ${b} (slot ${y.slot}): ${Object.keys(x.accounts).length} accounts before; byte-identical ${JSON.stringify(same)}; changed (by the keepers / the smoke) ${JSON.stringify(changed)}; ${born} new, ${gone} gone, ${resized} changed size or owner`);
  ck.ok(resized === 0 && gone === 0, `no account changed size or owner, none disappeared between ${a} and ${b}`);
}

async function setRev(rev: V2Rev, which: string) {
  await assertDevnet(conn);
  const order: V2Program[] = which === "all" ? ["oracle_amm_matcher", "oracle_adapter", "reward_module", "insurance_module", "percolator"] : [which as V2Program];
  const cli = (args: string[]) => {
    const r = spawnSync(SOLANA_CLI, [...args, "-u", rpcUrl, "-k", FUNDER_KEY], { encoding: "utf8", maxBuffer: 1 << 24 });
    return `${r.stdout ?? ""}\n${r.stderr ?? ""}`.split("\n").filter((l) => /^(Program Id|Signature|Error|error|Extended)/.test(l)).map((l) => maskSecrets(l));
  };
  const log: any[] = [];
  for (const p of order) {
    if (!V2_PROGRAMS.includes(p)) throw new Error(`unknown program ${p}`);
    const want = V2_CODE_BY_REV[rev][p], elf = `${BUILD[rev]}/${p}.so`, local = fs.readFileSync(elf);
    if (local.length !== want.len || crypto.createHash("sha256").update(local).digest("hex") !== want.sha256) throw new Error(`${elf} is not the pinned ${rev} build`);
    let h = (await programCodeHash(conn, IDS[p], want.len))!;
    const rec: any = { program: p, id: IDS[p].toBase58(), to: rev, codeSpaceBefore: h.codeLen, at: new Date().toISOString() };
    if (h.sha256 === want.sha256 && h.restZero) { say(`  ${p}: already the ${rev} ELF`); rec.skipped = true; log.push(rec); continue; }
    if (h.codeLen < want.len) {
      const add = Math.max(want.len - h.codeLen, 10_240);
      say(`  ${p}: the ${rev} ELF (${want.len} B) is larger than the code space (${h.codeLen} B): ExtendProgram by ${add} B`);
      rec.extend = cli(["program", "extend", IDS[p].toBase58(), String(add)]); for (const l of rec.extend) say(`    ${l}`);
      for (let i = 0; i < 20; i++) { h = (await programCodeHash(conn, IDS[p], want.len))!; if (h.codeLen >= want.len) break; await sleep(1500); }
      if (h.codeLen < want.len) throw new Error(`${p}: the program data account was not extended`);
    }
    rec.deploy = cli(["program", "deploy", elf, "--program-id", IDS[p].toBase58(), "--upgrade-authority", FUNDER_KEY]); for (const l of rec.deploy) say(`    ${l}`);
    for (let i = 0; i < 30; i++) { h = (await programCodeHash(conn, IDS[p], want.len))!; if (h.sha256 === want.sha256) break; await sleep(1500); }
    rec.sha256 = h.sha256; rec.codeSpaceAfter = h.codeLen; rec.slot = await conn.getSlot("confirmed");
    ck.ok(h.sha256 === want.sha256 && h.restZero, `${p} ${IDS[p].toBase58()}: on-chain code sha256 ${h.sha256.slice(0, 16)}… == the ${rev} build (${want.len} B in ${h.codeLen} B of code space, the rest zero) @slot ${rec.slot}`);
    log.push(rec);
    if (order.length > 1) await sleep(8000);
  }
  const f = `${OUT}/upgrades.json`, all = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : [];
  all.push(...log); fs.writeFileSync(f, j(all));
}

async function money(label: string) {
  await assertDevnet(conn);
  const out: any = { label, at: new Date().toISOString(), programs: await programs(), markets: {} };
  const send = (l: string, ixs: TransactionInstruction[], signers: Keypair[] = []) => sendTx(conn, funder, ixs, signers, 600_000);
  const cons = async (what: string) => { const c = await conservation(conn, P, DEX); ck.ok(c.ok, `conservation after ${what}: ${c.line}`); };
  const stranger = Keypair.generate();
  for (const [sym, e] of Object.entries<any>(mani.markets)) {
    const mk = new PublicKey(e.market), rec: any = {}; out.markets[sym] = rec;
    const market = async () => parseMarket((await acct(conn, mk))!);
    const m0 = await market(), pool = m0.insuranceAuth!, pl0 = parseInsPool((await acct(conn, pool))!), cd = { poolCooldownSlots: pl0.cooldownSlots };
    const shares = async (rc: PublicKey) => parseModuleInsReceipt((await acct(conn, rc))!).shares;
    const tok = async () => BigInt((await conn.getTokenAccountBalance(fTok, "confirmed")).value.amount);
    // ---- our existing receipt (created and written by the code the mirror was deployed with)
    const ours = (await discoverModuleInsReceipts(conn, INSM, { pool, owner: O })).filter((r) => r.data.shares > 0n).sort((a, b) => (a.data.shares > b.data.shares ? -1 : 1))[0];
    if (!ours) throw new Error(`${sym}: no receipt of ours on pool ${pool.toBase58()}`);
    const rc = ours.address, tail0 = (await acct(conn, rc))!.readBigUInt64LE(80);
    {
      const m = await market(), pl = parseInsPool((await acct(conn, pool))!), burn = 1_000_000n, pred = insWithdrawPayout(burn, m.insurance, pl.totalShares), t0 = await tok(), s0 = await shares(rc);
      const sig = await send(`${sym}.ins.withdraw-existing`, [insWithdraw(INSM, V, { market: mk, receipt: rc, owner: O, percolatorProgram: P, destToken: fTok, burnShares: burn, ...cd })]);
      const m1 = await market(), t1 = await tok();
      ck.ok(t1 - t0 === pred && (await shares(rc)) === s0 - burn && m1.insurance === m.insurance - pred, `${sym} insurance: Withdraw ${burn} shares of our EXISTING receipt ${rc.toBase58()} (bytes 80..87 before: ${tail0}) paid $${U(t1 - t0)} (client predicted $${U(pred)}), insurance $${U(m.insurance)} -> $${U(m1.insurance)} [${sig}]`);
      rec.withdrawExisting = { sig, paid: (t1 - t0).toString() };
    }
    {
      const m = await market(), pl = parseInsPool((await acct(conn, pool))!), amt = 1_000_000n, pred = insDepositMint(pl.totalShares, m, amt), s0 = await shares(rc);
      if (!pred.ok) throw new Error(`${sym}: the client predicts ${pred.code} for the deposit`);
      const sig = await send(`${sym}.ins.deposit-existing`, [insDeposit(INSM, V, { market: mk, receipt: rc, owner: O, percolatorProgram: P, sourceToken: fTok, amount: amt, ...cd })]);
      const m1 = await market(), tail = (await acct(conn, rc))!.readBigUInt64LE(80);
      ck.ok((await shares(rc)) - s0 === pred.minted && m1.insurance === m.insurance + amt, `${sym} insurance: Deposit $1 into the existing receipt minted ${pred.minted} shares (client prediction), insurance $${U(m1.insurance)}; receipt bytes 80..87 now ${tail}${tail > 0n ? " (the 42efdfa module stores the deposit slot there)" : " (this module leaves them 0)"} [${sig}]`);
      rec.depositExisting = { sig, bytes80: tail.toString() };
    }
    // ---- a fresh receipt: unsigned refused, signed accepted, withdrawn in full
    {
      const kp = Keypair.generate(), create = SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM });
      const dep = (signer: boolean) => insDeposit(INSM, V, { market: mk, receipt: kp.publicKey, owner: O, percolatorProgram: P, sourceToken: fTok, amount: 1_000_000n, ...cd, ...(signer ? { receiptSigner: true } : {}) });
      const sigC = await send(`${sym}.ins.create-receipt`, [create], [kp]);
      const un = await simulate(conn, O, [dep(false)]);
      ck.ok(!un.ok && /MissingRequiredSignature/.test(un.name), `${sym} insurance: Deposit into a fresh receipt that does not sign -> ${un.name} (simulated)`);
      const m = await market(), pl = parseInsPool((await acct(conn, pool))!), pred = insDepositMint(pl.totalShares, m, 1_000_000n);
      const sigD = await send(`${sym}.ins.deposit-fresh`, [dep(true)], [kp]);
      const got = await shares(kp.publicKey);
      ck.ok(pred.ok && got === pred.minted, `${sym} insurance: a FRESH signed receipt ${kp.publicKey.toBase58()}: $1 -> ${got} shares [create ${sigC}, deposit ${sigD}]`);
      const m2 = await market(), pl2 = parseInsPool((await acct(conn, pool))!), pay = insWithdrawPayout(got, m2.insurance, pl2.totalShares), t0 = await tok();
      const sigW = await send(`${sym}.ins.withdraw-fresh`, [insWithdraw(INSM, V, { market: mk, receipt: kp.publicKey, owner: O, percolatorProgram: P, destToken: fTok, burnShares: got, ...cd })]);
      ck.ok((await tok()) - t0 === pay, `${sym} insurance: the fresh receipt withdrew all ${got} shares for $${U(pay)} [${sigW}]`);
      rec.fresh = { receipt: kp.publicKey.toBase58(), create: sigC, deposit: sigD, withdraw: sigW };
    }
    await cons(`${sym} insurance`);
    // ---- buffer: op 25 by the bufferAuth, op 24 back; another key 102
    {
      const m = await market(), t0 = await tok();
      const sigW = await send(`${sym}.op25`, [withdrawBuffer(P, V, { market: mk, bufferAuth: O, destToken: fTok, amount: 1_000_000n })]);
      const m1 = await market();
      ck.ok(m1.buffer === m.buffer! - 1_000_000n && (await tok()) - t0 === 1_000_000n, `${sym} buffer: op 25 WithdrawBuffer $1 by the bufferAuth: $${U(m.buffer!)} -> $${U(m1.buffer!)} [${sigW}]`);
      const sigD = await send(`${sym}.op24`, [depositBuffer(P, V, { market: mk, depositor: O, sourceToken: fTok, amount: 1_000_000n })]);
      ck.ok((await market()).buffer === m.buffer, `${sym} buffer: op 24 DepositBuffer $1 back: $${U(m.buffer!)} [${sigD}]`);
      const no = await simulate(conn, O, [withdrawBuffer(P, V, { market: mk, bufferAuth: stranger.publicKey, destToken: fTok, amount: 1_000_000n })]).catch((x) => ({ ok: false, code: null, name: errName(x) }));
      ck.ok(!no.ok, `${sym} buffer: op 25 by another key -> ${no.name} (simulated)`);
      rec.buffer = { withdraw: sigW, deposit: sigD };
    }
    await cons(`${sym} buffer`);
    const m9 = await market(), fund = oracleFundingNetE6(m9, BigInt(e.initPrice), LEAN_ABI.v2.kScale);
    rec.funding = { netE6: fund?.toString() ?? null, mark: m9.markPrice.toString(), lastOracleSlot: m9.lastOracleSlot.toString(), rewardAccrued: m9.rewardAccrued.toString(), insFronted: m9.insFronted.toString(), cumFronted: (m9.cumFronted ?? 0n).toString(), cumRepaid: (m9.cumRepaid ?? 0n).toString() };
    say(`  ${sym}: mark ${m9.markPrice} (last oracle slot ${m9.lastOracleSlot}), net funding since birth ${fund === null ? "n/a (ADL)" : `${fund} atoms per unit (long side received)`}, reward pot $${U(m9.rewardAccrued)}, insFronted $${U(m9.insFronted)}, fronted in total $${U(m9.cumFronted ?? 0n)} / repaid $${U(m9.cumRepaid ?? 0n)}`);
  }
  void bed;
  fs.writeFileSync(`${OUT}/money-${label}.json`, j(out));
}

(async () => {
  await assertDevnet(conn);
  say(`[${PHASE} ${A1 ?? ""} ${A2 ?? ""}] mirror ${MANI.replace(/^.*lean-devnet/, "lean-devnet")}`);
  if (PHASE === "programs") await programs();
  else if (PHASE === "snapshot") await snapshot(A1 ?? "now");
  else if (PHASE === "diff") diff(A1!, A2!);
  else if (PHASE === "set") await setRev(A1 as V2Rev, A2 ?? "all");
  else if (PHASE === "money") await money(A1 ?? "now");
  else throw new Error("phase: programs | snapshot <label> | diff <a> <b> | set <rev> <program|all> | money <label>");
  say(`${PHASE}: ${ck.pass} ok, ${ck.fails.length} failed`);
  if (ck.fails.length) process.exit(1);
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e))); process.exit(1); });
