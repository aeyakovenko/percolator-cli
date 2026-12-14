/** DEVNET ONLY. user-behaviors aef8ab0, part 4: a normal governance voter flow and a normal incentives LP flow against
 *  the d8dee78 GovernanceModule / IncentivesModule ELFs, deployed at NEW program ids (upgrade authority = funder).
 *
 *    deploy  governance_module.so / incentives_module.so of /home/ubuntu/build-tree/d8dee78/src/build at fresh ids
 *            (keys in ~/.config/solana/ub-r13-20261214/govinc), on-chain code sha256 == local ELF sha256
 *    gov     vote coin (0 decimals, no freeze authority) 400 -> alice, 600 -> bob; InitGovRealm (votingPeriodSlots
 *            UB4_PERIOD, default 40); both lock; P1 (both cast) + P2 (only alice casts, bob withholds = "no": the program
 *            has no "no" vote, CastVote only adds yes votes); early unlock (712); FinalizeProposal P1 (ok) / P2 (706);
 *            unlock FULL; CloseVoteRecord / CloseVoteEscrow / CloseProposal (P1 705: passed is never closable; P2 ok)
 *    inc     two LPs deposit $5 / $15 into the bed's BTC insurance pool (manifest-ub3-devnet.json, read only), then a
 *            distributor (genesis target = that pool, weight 10000, epoch UB4_EPOCH, default 300 slots), submit in
 *            epoch 0 and again in its grace window, ClaimEpoch (lp5 first, lp15 second), CloseReceiptCheckpoint,
 *            RequestWithdraw -> Withdraw (after the pool's 300-slot delay) -> CloseReceipt
 *
 *  Evidence: lean-devnet/user-behaviors-r13-b57d77c/govinc/rows.jsonl ({id, user, what, ok, code, sig, before, after}).
 *  Run: lean-devnet/user-behaviors-r13-b57d77c/govinc/run.sh <phase> (builds the Helius devnet URL, masks the log). */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { MINT_SIZE, createInitializeMint2Instruction, createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAssociatedTokenAddressSync, createInitializeAccount3Instruction } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  assertCluster, maskSecrets, explainLeanError, TOKEN_PROGRAM_ID, deriveDexVault, type VaultAccounts, type LeanProgramKind,
  MODULE_INS_RECEIPT_SIZE, insDeposit, insRequestWithdraw, insWithdraw, insCloseReceipt, deriveInsPool, parseModuleInsReceipt, parseInsPool,
  GOV_PROP_SIZE, GOV_REALM_SIZE, GOV_ESCROW_SIZE, GOV_VOTE_SIZE, GOV_ACTION, deriveGovEscrowAuthority, deriveGovVoteRecord, govInitRealm, govLockVoteCoins, govUnlockVoteCoins, govCreateProposal,
  govCastVote, govFinalizeProposal, govAllocVoteRecord, govCloseProposal, govCloseVoteRecord, govCloseVoteEscrow, parseGovProposal, parseGovRealm, parseVoteEscrow, parseVoteRecord,
  INC_CFG_SIZE, INC_TARGET_SIZE, INC_POOL_SIZE, INC_CHECKPOINT_SIZE, deriveIncMintAuthority, deriveIncTarget, deriveIncPool, deriveIncCheckpoint,
  incInitIncentives, incAllocGenesisTargets, incSubmitNow, incReader, incClaimIxs, incCloseReceiptCheckpoint, incEpochSlots,
  parseIncentiveConfig, parseIncentiveTarget, parseIncEpochPool, parseIncReceiptCheckpoint, type IncBinding,
} from "../src/lean/index.js";
import { HOME, loadKp, makeConn, sendTx, sendNoPreflight, acct, readManifest, keypairFile, sleep, programCodeHash, customCode } from "./_lean-lib.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = `${REPO}/lean-devnet/user-behaviors-r13-b57d77c/govinc`, KEY_DIR = `${HOME}/.config/solana/ub-r13-20261214/govinc`;
const BUILD = "/home/ubuntu/build-tree/frozen-1fe22d9";
const MANI = `${REPO}/lean-devnet/user-behaviors-r13-b57d77c/bed/manifest-ub3-devnet.json`;
const RPC = process.env.SOLANA_RPC_URL ?? "";
if (!/^https:\/\/devnet\./.test(RPC)) throw new Error("SOLANA_RPC_URL must be a devnet URL");
const TAG = process.env.UB4_TAG ?? "a", PERIOD = BigInt(process.env.UB4_PERIOD ?? "40"), L = BigInt(process.env.UB4_EPOCH ?? "300");
const conn = makeConn(RPC), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
const J = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v instanceof PublicKey ? v.toBase58() : v));
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${maskSecrets(l)}`);
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const SF = `${OUT}/state.json`;
const st = (): any => (fs.existsSync(SF) ? JSON.parse(fs.readFileSync(SF, "utf8")) : {});
const save = (patch: Record<string, unknown>) => fs.writeFileSync(SF, JSON.stringify({ ...st(), ...JSON.parse(J(patch)) }, null, 1) + "\n");
const key = (n: string) => keypairFile(`${KEY_DIR}/${TAG}-${n}.json`, true).kp;
const ata = (m: PublicKey, o: PublicKey) => getAssociatedTokenAddressSync(m, o);
const rent = async (n: number) => BigInt(await conn.getMinimumBalanceForRentExemption(n));
const slotNow = async () => BigInt(await conn.getSlot("confirmed"));
async function until(s: bigint) { for (;;) { const c = await slotNow(); if (c >= s) return c; await sleep(Math.max(250, Math.min(6_000, Number(s - c) * 300))); } }
const tokBal = async (k: PublicKey) => { const b = await acct(conn, k); return b ? b.readBigUInt64LE(64) : null; };
const lam = async (k: PublicKey) => BigInt(await conn.getBalance(k, "confirmed"));

let GOV = PublicKey.default, INC = PublicKey.default;
const mani = readManifest(MANI);
if (!String(mani.cluster).startsWith("devnet")) throw new Error("not a devnet manifest");
const INSM = new PublicKey(mani.insuranceModule), P = new PublicKey(mani.percolator), DEX = new PublicKey(mani.dex), USDC = new PublicKey(mani.usdc);
const PROGS = (): Record<string, LeanProgramKind> => ({ [GOV.toBase58()]: "governance", [INC.toBase58()]: "incentives", [INSM.toBase58()]: "insurance", [P.toBase58()]: "core" });

// ------------------------------------------------------------------ rows: {id, user, what, ok, code, sig, before, after}
let seq = 0;
const ROWS = `${OUT}/rows.jsonl`;
function row(phase: string, x: { user: string; what: string; ok: boolean; code?: number | null; sig?: string | null; before?: unknown; after?: unknown; [k: string]: unknown }) {
  const id = `${phase}${TAG}-${String(++seq).padStart(2, "0")}`;
  fs.appendFileSync(ROWS, J({ id, user: x.user, what: x.what, ok: x.ok, code: x.code ?? null, sig: x.sig ?? null, before: x.before ?? null, after: x.after ?? null, ...Object.fromEntries(Object.entries(x).filter(([k]) => !["user", "what", "ok", "code", "sig", "before", "after"].includes(k))), at: new Date().toISOString() }) + "\n");
  return id;
}
interface Res { ok: boolean; sig: string | null; code: number | null; err?: string; text?: string }
/** a normal wallet send (preflight on). On failure the code is decoded and recorded. */
async function send(phase: string, user: string, what: string, payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[] = [], bal?: { before?: () => Promise<unknown>; after?: () => Promise<unknown> }, extra: Record<string, unknown> = {}): Promise<Res> {
  await assertCluster(conn, "devnet");
  const before = bal?.before ? await bal.before() : undefined;
  let r: Res;
  try { const sig = await sendTx(conn, payer, ixs, signers); r = { ok: true, sig, code: null }; }
  catch (e) { const m = maskSecrets(String((e as Error).message)); const sm = /\(([1-9A-HJ-NP-Za-km-z]{80,90})\)/.exec(m); r = { ok: false, sig: sm?.[1] ?? null, code: customCode(e), err: m.slice(0, 400) }; }
  const after = bal?.after ? await bal.after() : undefined;
  const id = row(phase, { user, what, ok: r.ok, code: r.code, sig: r.sig, before, after, err: r.err, ...extra });
  say(`${r.ok ? "OK  " : "FAIL"} ${id} ${user}: ${what}${r.code !== null ? ` code ${r.code}` : ""}${before !== undefined ? ` before ${J(before)}` : ""}${after !== undefined ? ` after ${J(after)}` : ""} [${r.sig}]${r.err ? ` | ${r.err.slice(0, 250)}` : ""}`);
  return r;
}
/** an expected refusal, landed WITHOUT preflight (on-chain evidence, fee paid) */
async function refuse(phase: string, user: string, what: string, payer: Keypair, ixs: TransactionInstruction[], expect: number, signers: Keypair[] = []): Promise<Res> {
  await assertCluster(conn, "devnet");
  const r = await sendNoPreflight(conn, payer, ixs, signers);
  let text = "";
  if (!r.ok) { const tx = await conn.getTransaction(r.sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null); text = explainLeanError(PROGS(), tx?.meta?.logMessages ?? [], r.err ?? undefined).line; }
  const good = !r.ok && r.code === expect;
  const id = row(phase, { user, what, ok: r.ok, code: r.code, sig: r.sig, expectedRefusal: expect, refusedAsExpected: good, text });
  say(`${good ? "REFUSED-OK" : "UNEXPECTED"} ${id} ${user}: ${what}: ${r.ok ? "LANDED" : `code ${r.code ?? r.err}`} (expected ${expect}) "${text}" [${r.sig}]`);
  return { ok: r.ok, sig: r.sig, code: r.code, text };
}

// ------------------------------------------------------------------ deploy
async function deploy() {
  await assertCluster(conn, "devnet");
  const cli = process.env.SOLANA_CLI ?? `${HOME}/.local/agave-latest/bin/solana`, out: Record<string, unknown> = {};
  for (const p of ["governance_module", "incentives_module"]) {
    const f = `${BUILD}/${p}.so`, b = fs.readFileSync(f), kf = `${KEY_DIR}/${p}-1fe22d9-keypair.json`, bf = `${KEY_DIR}/${p}-1fe22d9-buffer.json`;
    keypairFile(kf, true); keypairFile(bf, true);
    const id = loadKp(kf).publicKey;
    let sig: string | null = null;
    if (!(await conn.getAccountInfo(id))) {
      say(`deploying ${p}.so (${b.length} B, sha256 ${sha(b)}) -> ${id.toBase58()} (devnet)`);
      const res = spawnSync(cli, ["program", "deploy", f, "--program-id", kf, "--buffer", bf, "-u", RPC, "-k", `${HOME}/.config/solana/id.json`, "--upgrade-authority", `${HOME}/.config/solana/id.json`, "--with-compute-unit-price", "1000"], { encoding: "utf8", maxBuffer: 1 << 24 });
      const txt = maskSecrets(`${res.stdout ?? ""}\n${res.stderr ?? ""}`);
      for (const l of txt.split("\n").filter((x) => /^(Program Id|Signature|Error)/.test(x.trim()))) say(`    ${l}`);
      sig = /Signature:\s*(\S+)/.exec(txt)?.[1] ?? null;
    }
    let h = await programCodeHash(conn, id, b.length);
    for (let i = 0; i < 20 && h?.sha256 !== sha(b); i++) { await sleep(1000); h = await programCodeHash(conn, id, b.length); }
    const ok = h?.sha256 === sha(b) && !!h?.restZero && h?.authority === O.toBase58();
    row("D", { user: "funder", what: `deploy ${p} (d8dee78) at ${id.toBase58()}: on-chain sha256 ${h?.sha256} vs local ${sha(b)}, authority ${h?.authority}`, ok, sig, before: null, after: { sha256: h?.sha256, len: b.length, restZero: h?.restZero } });
    say(`${ok ? "OK  " : "FAIL"} ${p} ${id.toBase58()}: on-chain code sha256 ${h?.sha256} ${ok ? "==" : "!="} local ${sha(b)} (${b.length} B), upgrade authority ${h?.authority} [${sig}]`);
    out[p] = id; out[`${p}Sha256`] = sha(b); out[`${p}Len`] = b.length; out[`${p}DeploySig`] = sig;
  }
  save(out);
}
function loadIds() { const s = st(); if (!s.governance_module || !s.incentives_module) throw new Error("run the deploy phase first"); GOV = new PublicKey(s.governance_module); INC = new PublicKey(s.incentives_module); }

// ------------------------------------------------------------------ wallets (each pays its own fees)
async function fund(names: Keypair[], lamports = 200_000_000) {
  const ixs = []; for (const k of names) if ((await lam(k.publicKey)) < 100_000_000n) ixs.push(SystemProgram.transfer({ fromPubkey: O, toPubkey: k.publicKey, lamports }));
  if (ixs.length) { const sig = await sendTx(conn, funder, ixs); say(`  funded ${ixs.length} wallets with SOL [${sig}]`); return sig; }
  return null;
}

// ================================================================== governance
async function gov() {
  loadIds();
  const alice = key("voter-alice"), bob = key("voter-bob");
  const STAKE: [Keypair, string, bigint][] = [[alice, "alice", 400n], [bob, "bob", 600n]];
  say(`=== GOV (governance ${GOV.toBase58()}), votingPeriodSlots ${PERIOD}: alice ${alice.publicKey.toBase58()} (400), bob ${bob.publicKey.toBase58()} (600)`);
  const fs1 = await fund([alice, bob]);
  if (fs1) row("G", { user: "funder", what: "fund voter wallets with 0.2 SOL each (only SOL)", ok: true, sig: fs1 });
  const mintKp = key("vote-mint"), realmKp = key("realm"), vaultKp = key("escrow-vault"), M = mintKp.publicKey, R = realmKp.publicKey, V = vaultKp.publicKey;
  if (!(await acct(conn, M))) await send("G", "funder", "vote coin: mint (0 decimals, NO freeze authority) + ATAs + MintTo alice 400, bob 600", funder, [
    SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: M, lamports: Number(await rent(MINT_SIZE)), space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }), createInitializeMint2Instruction(M, 0, O, null),
    ...STAKE.map(([k]) => createAssociatedTokenAccountIdempotentInstruction(O, ata(M, k.publicKey), k.publicKey, M)), ...STAKE.map(([k, , a]) => createMintToInstruction(M, ata(M, k.publicKey), O, a))], [mintKp]);
  if (!(await acct(conn, R))) await send("G", "funder", `InitGovRealm (votingPeriodSlots ${PERIOD}) + escrow vault owned by the ["govv", realm] PDA`, funder, [
    SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: V, lamports: Number(await rent(165)), space: 165, programId: TOKEN_PROGRAM_ID }), createInitializeAccount3Instruction(V, M, deriveGovEscrowAuthority(GOV, R)),
    SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: R, lamports: Number(await rent(GOV_REALM_SIZE)), space: GOV_REALM_SIZE, programId: GOV }), govInitRealm(GOV, { realm: R, mint: M, escrowVault: V, votingPeriodSlots: PERIOD })], [vaultKp, realmKp]);
  const realm = parseGovRealm((await acct(conn, R))!);
  row("G", { user: "client", what: `parseGovRealm on the d8dee78 realm (${GOV_REALM_SIZE} B): votingPeriodSlots ${realm.votingPeriodSlots}, mint ${realm.mint.toBase58()}`, ok: realm.mint.equals(M) && realm.votingPeriodSlots === PERIOD && realm.escrowVault.equals(V) });
  save({ gov: { realm: R, mint: M, vault: V, alice: alice.publicKey, bob: bob.publicKey } });

  // --- lock: each voter creates its own 88 B escrow and locks everything
  const esc: Record<string, Keypair> = { alice: key("escrow-alice"), bob: key("escrow-bob") };
  const pre: Record<string, bigint> = {};
  for (const [k, n, a] of STAKE) {
    pre[n] = (await tokBal(ata(M, k.publicKey)))!;
    if (await acct(conn, esc[n].publicKey)) continue;
    await send("G", n, `LockVoteCoins ${a} (fresh escrow, voter pays rent + fee)`, k, [
      SystemProgram.createAccount({ fromPubkey: k.publicKey, newAccountPubkey: esc[n].publicKey, lamports: Number(await rent(GOV_ESCROW_SIZE)), space: GOV_ESCROW_SIZE, programId: GOV }),
      govLockVoteCoins(GOV, { realm: R, escrow: esc[n].publicKey, voter: k.publicKey, voterToken: ata(M, k.publicKey), mint: M, escrowVault: V, amount: a, escrowSigns: true })], [esc[n]],
      { before: async () => ({ token: (pre[n]).toString() }), after: async () => ({ token: String(await tokBal(ata(M, k.publicKey))), escrow: String(parseVoteEscrow((await acct(conn, esc[n].publicKey))!).amount) }) });
  }
  for (const [, n, a] of STAKE) { const e = parseVoteEscrow((await acct(conn, esc[n].publicKey))!); row("G", { user: "client", what: `parseVoteEscrow ${n} (${GOV_ESCROW_SIZE} B): amount ${e.amount}, unlockSlot ${e.unlockSlot}`, ok: e.amount === a }); }

  // --- proposals: alice proposes P1 and P2 in one transaction
  const p1 = key("prop-P1"), p2 = key("prop-P2");
  const args = { actionKind: GOV_ACTION.SetMintRateBps, targetKind: 0, newValue: 10_000n, targetKey: PublicKey.default, receiptProgram: PublicKey.default };
  await send("G", "alice", "CreateProposal P1 + P2 (SetMintRateBps 10000; alice pays the 144 B rent)", alice, [
    SystemProgram.createAccount({ fromPubkey: alice.publicKey, newAccountPubkey: p1.publicKey, lamports: Number(await rent(GOV_PROP_SIZE)), space: GOV_PROP_SIZE, programId: GOV }), govCreateProposal(GOV, { realm: R, prop: p1.publicKey, mint: M, ...args }),
    SystemProgram.createAccount({ fromPubkey: alice.publicKey, newAccountPubkey: p2.publicKey, lamports: Number(await rent(GOV_PROP_SIZE)), space: GOV_PROP_SIZE, programId: GOV }), govCreateProposal(GOV, { realm: R, prop: p2.publicKey, mint: M, ...args })], [p1, p2]);
  const P1 = parseGovProposal((await acct(conn, p1.publicKey))!), P2 = parseGovProposal((await acct(conn, p2.publicKey))!);
  row("G", { user: "client", what: `parseGovProposal P1/P2 (${GOV_PROP_SIZE} B): ids ${P1.proposalId}/${P2.proposalId}, snapshot ${P1.snapshotSupply}, votingEndSlot ${P1.votingEndSlot}/${P2.votingEndSlot}`, ok: P1.snapshotSupply === 1000n && P1.passed === 0 });
  const vrRent = await rent(GOV_VOTE_SIZE);
  const vote = (k: Keypair, n: string, props: Keypair[]) => send("G", n, `AllocVoteRecord + CastVote on ${props.map((p) => (p === p1 ? "P1" : "P2")).join(" + ")}`, k,
    props.flatMap((p) => [govAllocVoteRecord(GOV, { payer: k.publicKey, prop: p.publicKey, voter: k.publicKey, lamports: vrRent }), govCastVote(GOV, { prop: p.publicKey, escrow: esc[n].publicKey, voter: k.publicKey })]));
  // alice votes YES on P1 and P2; bob votes YES on P1 only and withholds on P2 (= "no": no other way to say no)
  await Promise.all([vote(alice, "alice", [p1, p2]), vote(bob, "bob", [p1])]);
  const v1 = parseGovProposal((await acct(conn, p1.publicKey))!), v2 = parseGovProposal((await acct(conn, p2.publicKey))!);
  const vr = parseVoteRecord((await acct(conn, deriveGovVoteRecord(GOV, p1.publicKey, bob.publicKey)))!);
  row("G", { user: "client", what: `tallies: P1 yes ${v1.yesVotes}/1000, P2 yes ${v2.yesVotes}/1000 (bob withheld = no); parseVoteRecord bob/P1 (${GOV_VOTE_SIZE} B) voted ${vr.voted}`, ok: v1.yesVotes === 1000n && v2.yesVotes === 400n && vr.voted });
  // --- try to unlock while locked (both voted: unlockSlot = votingEndSlot)
  for (const [k, n, a] of STAKE) {
    const e = parseVoteEscrow((await acct(conn, esc[n].publicKey))!);
    say(`  ${n} escrow ${e.amount}, unlockSlot ${e.unlockSlot}, now ${await slotNow()}`);
    await refuse("G", n, `UnlockVoteCoins ${a} BEFORE the voting period ends (unlockSlot ${e.unlockSlot})`, k, [govUnlockVoteCoins(GOV, { realm: R, escrow: esc[n].publicKey, owner: k.publicKey, ownerToken: ata(M, k.publicKey), mint: M, escrowVault: V, amount: a })], 712);
  }
  await refuse("G", "bob", "CloseVoteRecord P1 before votingEndSlot", bob, [govCloseVoteRecord(GOV, { prop: p1.publicKey, voter: bob.publicKey, dest: bob.publicKey })], 709);
  await refuse("G", "bob", "FinalizeProposal P2 before its end (only 400 of 1000 yes)", bob, [govFinalizeProposal(GOV, { prop: p2.publicKey, realm: R, mint: M })], 706);
  // --- the period ends: Finalize P1 at once (window [end, end + period))
  const end = v1.votingEndSlot > v2.votingEndSlot ? v1.votingEndSlot : v2.votingEndSlot;
  const at = await until(end);
  say(`  slot ${at} >= votingEndSlot ${end} (finalize window closes at ${v1.votingEndSlot + PERIOD})`);
  await send("G", "bob", "FinalizeProposal P1 (1000 yes of 1000)", bob, [govFinalizeProposal(GOV, { prop: p1.publicKey, realm: R, mint: M })], [], { after: async () => ({ passed: parseGovProposal((await acct(conn, p1.publicKey))!).passed }) });
  await refuse("G", "alice", "FinalizeProposal P2 (400 yes of 1000: no majority)", alice, [govFinalizeProposal(GOV, { prop: p2.publicKey, realm: R, mint: M })], 706);
  { const now = await slotNow(), fin = v2.votingEndSlot + PERIOD;
    if (now + 8n < fin) await refuse("G", "alice", `CloseProposal P2 (not passed) before votingEndSlot + period (now ${now} < ${fin})`, alice, [govCloseProposal(GOV, { prop: p2.publicKey, realm: R, dest: alice.publicKey })], 709);
    else say(`  skipped the early CloseProposal P2 probe: slot ${now} too close to ${fin}`); }
  // --- unlock the FULL amount
  const back: Record<string, unknown> = {};
  for (const [k, n, a] of STAKE) {
    const r = await send("G", n, `UnlockVoteCoins FULL ${a} back to own token account`, k, [govUnlockVoteCoins(GOV, { realm: R, escrow: esc[n].publicKey, owner: k.publicKey, ownerToken: ata(M, k.publicKey), mint: M, escrowVault: V, amount: a })], [],
      { before: async () => ({ preLock: pre[n].toString(), token: String(await tokBal(ata(M, k.publicKey))), escrow: String(parseVoteEscrow((await acct(conn, esc[n].publicKey))!).amount) }), after: async () => ({ token: String(await tokBal(ata(M, k.publicKey))), escrow: String(parseVoteEscrow((await acct(conn, esc[n].publicKey))!).amount) }) });
    const now = (await tokBal(ata(M, k.publicKey)))!;
    back[n] = { preLock: pre[n], afterUnlock: now, equal: now === pre[n] };
    row("G", { user: n, what: `token balance after unlock == pre-lock amount (${pre[n]})`, ok: r.ok && now === pre[n], before: pre[n].toString(), after: now.toString() });
  }
  // --- rent back
  for (const [k, n] of STAKE) {
    await send("G", n, "CloseVoteRecord P1 (rent to self)", k, [govCloseVoteRecord(GOV, { prop: p1.publicKey, voter: k.publicKey, dest: k.publicKey })], [], { before: async () => ({ sol: String(await lam(k.publicKey)) }), after: async () => ({ sol: String(await lam(k.publicKey)) }) });
    if (n === "alice") await send("G", n, "CloseVoteRecord P2 (rent to self)", k, [govCloseVoteRecord(GOV, { prop: p2.publicKey, voter: k.publicKey, dest: k.publicKey })], [], { before: async () => ({ sol: String(await lam(k.publicKey)) }), after: async () => ({ sol: String(await lam(k.publicKey)) }) });
    await send("G", n, "CloseVoteEscrow (empty, unlocked; rent to self)", k, [govCloseVoteEscrow(GOV, { escrow: esc[n].publicKey, owner: k.publicKey, dest: k.publicKey })], [], { before: async () => ({ sol: String(await lam(k.publicKey)) }), after: async () => ({ sol: String(await lam(k.publicKey)) }) });
  }
  await refuse("G", "alice", "CloseProposal P1 (passed) inside the finalize window", alice, [govCloseProposal(GOV, { prop: p1.publicKey, realm: R, dest: alice.publicKey })], 705);
  await until(v2.votingEndSlot + PERIOD);
  await send("G", "alice", "CloseProposal P2 (failed, after votingEndSlot + votingPeriodSlots; rent to alice)", alice, [govCloseProposal(GOV, { prop: p2.publicKey, realm: R, dest: alice.publicKey })], [], { before: async () => ({ sol: String(await lam(alice.publicKey)) }), after: async () => ({ sol: String(await lam(alice.publicKey)) }) });
  await refuse("G", "alice", "CloseProposal P1 (passed) after the window: a passed proposal is never closable", alice, [govCloseProposal(GOV, { prop: p1.publicKey, realm: R, dest: alice.publicKey })], 705);
  await sleep(1500);
  for (const [k, n] of STAKE) row("G", { user: n, what: "final: token balance and SOL", ok: true, after: { token: String(await tokBal(ata(M, k.publicKey))), sol: String(await lam(k.publicKey)) } });
  save({ govResult: { P1: p1.publicKey, P2: p2.publicKey, back } });
  say("=== GOV done");
}

// ================================================================== incentives
async function inc() {
  loadIds();
  const BTC = mani.markets.BTC, MKT = new PublicKey(BTC.market), DELAY = BigInt(BTC.insWithdrawDelaySlots), INSP = deriveInsPool(INSM, MKT, 0n, DELAY, 0)[0];
  if (!INSP.equals(new PublicKey(BTC.insuranceAuth)) || !INSP.equals(new PublicKey(BTC.insPool))) throw new Error("BTC insurance pool PDA != manifest");
  const VA: VaultAccounts = { dex: DEX, mint: USDC, vault: deriveDexVault(P, DEX)[0] };
  const ipool = parseInsPool((await acct(conn, INSP))!);
  say(`=== INC (incentives ${INC.toBase58()}), epoch ${L} slots; BTC insurance pool ${INSP.toBase58()} (delay ${ipool.withdrawDelaySlots}, cooldown ${ipool.cooldownSlots}, totalShares ${ipool.totalShares})`);
  const lp5 = key("lp5"), lp15 = key("lp15");
  const LPS: [Keypair, string, bigint, Keypair][] = [[lp5, "lp5", 5_000_000n, key("lp5-ins-receipt")], [lp15, "lp15", 15_000_000n, key("lp15-ins-receipt")]];
  const fsig = await fund([lp5, lp15]);
  if (fsig) row("I", { user: "funder", what: "fund LP wallets with 0.2 SOL each", ok: true, sig: fsig });
  { const mi = (await acct(conn, USDC))!; const auth = new PublicKey(mi.subarray(4, 36)); if (!auth.equals(O)) throw new Error("funder is not the bed's USDC mint authority"); }
  const needUsdc = [] as TransactionInstruction[];
  for (const [k, , a] of LPS) { needUsdc.push(createAssociatedTokenAccountIdempotentInstruction(O, ata(USDC, k.publicKey), k.publicKey, USDC)); if (((await tokBal(ata(USDC, k.publicKey))) ?? 0n) < a && !(await acct(conn, LPS.find((x) => x[0] === k)![3].publicKey))) needUsdc.push(createMintToInstruction(USDC, ata(USDC, k.publicKey), O, a)); }
  if (needUsdc.length > 2) await send("I", "funder", "mint test USDC: lp5 $5, lp15 $15", funder, needUsdc);
  const usdc0: Record<string, bigint> = {};
  for (const [k, n] of LPS) usdc0[n] = (await tokBal(ata(USDC, k.publicKey)))!;
  // --- deposits (before the distributor starts, so both receipts exist for the whole epoch 0)
  for (const [k, n, a, rc] of LPS) {
    if (await acct(conn, rc.publicKey)) continue;
    await send("I", n, `insDeposit $${Number(a) / 1e6} into the BTC insurance pool (fresh 136 B receipt)`, k, [
      SystemProgram.createAccount({ fromPubkey: k.publicKey, newAccountPubkey: rc.publicKey, lamports: Number(await rent(MODULE_INS_RECEIPT_SIZE)), space: MODULE_INS_RECEIPT_SIZE, programId: INSM }),
      insDeposit(INSM, VA, { market: MKT, receipt: rc.publicKey, owner: k.publicKey, percolatorProgram: P, poolCooldownSlots: 0n, poolWithdrawDelaySlots: DELAY, poolKind: 0, sourceToken: ata(USDC, k.publicKey), amount: a, receiptSigner: true })], [rc],
      { before: async () => ({ usdc: usdc0[n].toString() }), after: async () => ({ usdc: String(await tokBal(ata(USDC, k.publicKey))), shares: String(parseModuleInsReceipt((await acct(conn, rc.publicKey))!).shares) }) });
  }
  const shares: Record<string, bigint> = {};
  for (const [, n, , rc] of LPS) shares[n] = parseModuleInsReceipt((await acct(conn, rc.publicKey))!).shares;
  // --- distributor: reward mint (authority = PDA), genesis target = BTC insurance pool (kind 1, weight 10000)
  const cfgKp = key("inc-cfg"), rmKp = key("inc-reward-mint"), CFG = cfgKp.publicKey, RM = rmKp.publicKey, BIND: IncBinding = { program: INC, cfg: CFG };
  const s = st(), REALM = s.gov?.realm ? new PublicKey(s.gov.realm) : key("realm").publicKey;
  const targets = [{ kind: 1 as const, targetKey: INSP, receiptProgram: INSM, weight: 10_000n }];
  if (!(await acct(conn, CFG))) {
    await send("I", "funder", "reward mint (6 decimals, authority = [incm, cfg] PDA, no freeze) + AllocRecord genesis target", funder, [
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: RM, lamports: Number(await rent(MINT_SIZE)), space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }), createInitializeMint2Instruction(RM, 6, deriveIncMintAuthority(INC, CFG), null),
      ...incAllocGenesisTargets(INC, { payer: O, cfg: CFG, targets, lamports: await rent(INC_TARGET_SIZE) })], [rmKp]);
    await send("I", "funder", `InitIncentives (initEpochMint 10.000000, ramp 0, terminal 10.000000, epoch ${L} slots, delay 1, maxTargets 4, gov = ${GOV.toBase58().slice(0, 8)}.. realm ${REALM.toBase58().slice(0, 8)}.., genesis target BTC insurance pool weight 10000)`, funder, [
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: CFG, lamports: Number(await rent(INC_CFG_SIZE)), space: INC_CFG_SIZE, programId: INC }),
      incInitIncentives(INC, { cfg: CFG, mint: RM, initEpochMint: 10_000_000n, rampStep: 0n, terminalEpochMint: 10_000_000n, epochLenSlots: L, activationDelayEpochs: 1n, maxTargets: 4n, govProgram: GOV, govRealm: REALM, genesisTargets: targets })], [cfgKp]);
  }
  const cfg = parseIncentiveConfig((await acct(conn, CFG))!), G = cfg.genesisSlot, E0 = incEpochSlots(cfg, 0n);
  const tg = parseIncentiveTarget((await acct(conn, deriveIncTarget(INC, CFG, INSP)))!);
  row("I", { user: "client", what: `parseIncentiveConfig (${INC_CFG_SIZE} B) genesis ${G}, epochLen ${cfg.epochLenSlots}, targetCount ${cfg.targetCount}, weightReserve ${cfg.weightReserve}; parseIncentiveTarget (${INC_TARGET_SIZE} B) kind ${tg.targetKind} weight ${tg.activeWeight}`, ok: cfg.epochLenSlots === L && cfg.targetCount === 1n && tg.activeWeight === 10_000n && tg.targetKey.equals(INSP) });
  save({ inc: { cfg: CFG, rewardMint: RM, genesis: G, epochLen: L, target: INSP, lp5: lp5.publicKey, lp15: lp15.publicKey, receipts: LPS.map((x) => x[3].publicKey), shares } });
  say(`  epoch 0 = [${E0.start}, ${E0.end}), claimOpen ${E0.claimOpen}; shares lp5 ${shares.lp5}, lp15 ${shares.lp15}`);
  const rd = incReader(conn), rcOf = (n: string) => LPS.find((x) => x[1] === n)![3].publicKey;
  const submit = async (k: Keypair, n: string, label: string) => {
    const plan = await incSubmitNow(rd, BIND, { receipt: rcOf(n), targetKey: INSP, owner: k.publicKey });
    say(`  plan ${n}: ${plan.status} (epoch ${plan.epoch}) — ${plan.why}`);
    if (!plan.ixs.length) { row("I", { user: n, what: `${label}: nothing to send (${plan.status})`, ok: false, plan: plan.status }); return; }
    const chkK = deriveIncCheckpoint(INC, CFG, rcOf(n));
    await send("I", n, `${label}: SubmitReceipt via incSubmitNow (${plan.status}, epoch ${plan.epoch}; ${plan.ixs.length} ix)`, k, plan.ixs, [], { after: async () => { const c = parseIncReceiptCheckpoint((await acct(conn, chkK))!); return { epoch: String(c.lastEpoch), score: String(c.epochScore), countedTo: String(c.lastCountedSlot) }; } });
  };
  // --- epoch 0: submit (same epoch), lp5 first (it opens the pool), then lp15
  await until(E0.start + 20n);
  await submit(lp5, "lp5", "epoch 0 mid-epoch");
  await submit(lp15, "lp15", "epoch 0 mid-epoch");
  { const p = parseIncEpochPool((await acct(conn, deriveIncPool(INC, deriveIncTarget(INC, CFG, INSP), 0n)))!); row("I", { user: "client", what: `parseIncEpochPool (${INC_POOL_SIZE} B) epoch 0: cap ${p.epochMintCap}, totalScore ${p.totalScore}`, ok: p.epochMintCap === 10_000_000n }); }
  // --- grace window of epoch 0: submit again so the whole epoch counts
  await until(E0.end + 5n);
  await submit(lp5, "lp5", "epoch 0 grace window");
  await submit(lp15, "lp15", "epoch 0 grace window");
  // --- claims open
  await until(E0.claimOpen + 1n);
  const poolK = deriveIncPool(INC, deriveIncTarget(INC, CFG, INSP), 0n), pool0 = parseIncEpochPool((await acct(conn, poolK))!);
  const chk: Record<string, ReturnType<typeof parseIncReceiptCheckpoint>> = {};
  for (const [, n] of LPS) chk[n] = parseIncReceiptCheckpoint((await acct(conn, deriveIncCheckpoint(INC, CFG, rcOf(n))))!);
  const expect: Record<string, bigint> = {};
  for (const [, n] of LPS) expect[n] = (chk[n].epochScore * pool0.epochMintCap) / pool0.totalScore;
  row("I", { user: "client", what: `pool 0 before claims: cap ${pool0.epochMintCap}, totalScore ${pool0.totalScore} (lp5 score ${chk.lp5.epochScore}, lp15 score ${chk.lp15.epochScore}; shares ${shares.lp5}/${shares.lp15}); expected mint lp5 ${expect.lp5}, lp15 ${expect.lp15}`, ok: pool0.totalScore === chk.lp5.epochScore + chk.lp15.epochScore, expect });
  const minted: Record<string, bigint> = {};
  for (const [k, n] of LPS) {   // lp5 claims first, lp15 (the later claimer) second
    const dest = ata(RM, k.publicKey);
    const r = await send("I", n, `ClaimEpoch(0) (incClaimIxs: ATA + claim)`, k, incClaimIxs(INC, { cfg: CFG, targetRecord: chk[n].target, mint: RM, epoch: 0n, receipt: rcOf(n), owner: k.publicKey }), [],
      { before: async () => ({ reward: String((await tokBal(dest)) ?? 0n), poolMinted: String(parseIncEpochPool((await acct(conn, poolK))!).totalMinted) }), after: async () => ({ reward: String((await tokBal(dest)) ?? 0n), poolMinted: String(parseIncEpochPool((await acct(conn, poolK))!).totalMinted) }) });
    minted[n] = (await tokBal(dest)) ?? 0n;
    row("I", { user: n, what: `minted ${minted[n]} vs expected pro-rata ${expect[n]}${r.code === 811 ? " — capExceeded!" : ""}`, ok: r.ok && minted[n] === expect[n], code: r.code, before: expect[n].toString(), after: minted[n].toString() });
  }
  const poolF = parseIncEpochPool((await acct(conn, poolK))!);
  row("I", { user: "client", what: `pool 0 after claims: totalMinted ${poolF.totalMinted} <= cap ${poolF.epochMintCap} (dust ${poolF.epochMintCap - poolF.totalMinted})`, ok: poolF.totalMinted <= poolF.epochMintCap && poolF.totalMinted === minted.lp5 + minted.lp15 });
  await refuse("I", "lp15", "ClaimEpoch(0) a second time", lp15, incClaimIxs(INC, { cfg: CFG, targetRecord: chk.lp15.target, mint: RM, epoch: 0n, receipt: rcOf("lp15"), owner: lp15.publicKey }), 808);
  for (const [k, n] of LPS) await send("I", n, "CloseReceiptCheckpoint (claimed; rent to self)", k, [incCloseReceiptCheckpoint(INC, { cfg: CFG, receipt: rcOf(n), owner: k.publicKey })], [], { before: async () => ({ sol: String(await lam(k.publicKey)) }), after: async () => ({ sol: String(await lam(k.publicKey)) }) });
  // --- exit the insurance pool: RequestWithdraw all -> wait the delay -> Withdraw all -> CloseReceipt
  const unlock: Record<string, bigint> = {};
  for (const [k, n, , rc] of LPS) {
    const sh = parseModuleInsReceipt((await acct(conn, rc.publicKey))!).shares;
    await send("I", n, `RequestWithdraw ALL ${sh} shares`, k, [insRequestWithdraw(INSM, { market: MKT, receipt: rc.publicKey, owner: k.publicKey, poolCooldownSlots: 0n, poolWithdrawDelaySlots: DELAY, poolKind: 0, shares: sh })], [],
      { after: async () => { const x = parseModuleInsReceipt((await acct(conn, rc.publicKey))!); return { pending: String(x.pendingWithdrawShares), unlockSlot: String(x.withdrawUnlockSlot), exitCap: String(x.exitCapPayout) }; } });
    unlock[n] = parseModuleInsReceipt((await acct(conn, rc.publicKey))!).withdrawUnlockSlot;
  }
  { const [k, n, , rc] = LPS[0]; await refuse("I", n, "Withdraw before the withdraw delay matured", k, [insWithdraw(INSM, VA, { market: MKT, receipt: rc.publicKey, owner: k.publicKey, percolatorProgram: P, poolCooldownSlots: 0n, poolWithdrawDelaySlots: DELAY, poolKind: 0, destToken: ata(USDC, k.publicKey), burnShares: shares[n] })], 513); }
  await until((unlock.lp5 > unlock.lp15 ? unlock.lp5 : unlock.lp15) + 1n);
  const usdcBack: Record<string, unknown> = {};
  for (const [k, n, a, rc] of LPS) {
    const sh = parseModuleInsReceipt((await acct(conn, rc.publicKey))!).shares, b0 = (await tokBal(ata(USDC, k.publicKey)))!;
    const r = await send("I", n, `Withdraw ALL ${sh} shares`, k, [insWithdraw(INSM, VA, { market: MKT, receipt: rc.publicKey, owner: k.publicKey, percolatorProgram: P, poolCooldownSlots: 0n, poolWithdrawDelaySlots: DELAY, poolKind: 0, destToken: ata(USDC, k.publicKey), burnShares: sh })], [],
      { before: async () => ({ usdc: b0.toString() }), after: async () => ({ usdc: String(await tokBal(ata(USDC, k.publicKey))) }) });
    const b1 = (await tokBal(ata(USDC, k.publicKey)))!;
    usdcBack[n] = { deposited: a, returned: b1 - b0, usdcBeforeDeposit: usdc0[n], usdcNow: b1 };
    row("I", { user: n, what: `USDC returned ${b1 - b0} for a ${a} deposit (net ${b1 - usdc0[n]} vs pre-deposit)`, ok: r.ok, before: usdc0[n].toString(), after: b1.toString() });
    await send("I", n, "CloseReceipt (shares 0; rent to self)", k, [insCloseReceipt(INSM, { receipt: rc.publicKey, owner: k.publicKey })], [], { before: async () => ({ sol: String(await lam(k.publicKey)) }), after: async () => ({ sol: String(await lam(k.publicKey)) }) });
  }
  save({ incResult: { pool0: { cap: poolF.epochMintCap, totalScore: poolF.totalScore, totalMinted: poolF.totalMinted }, scores: { lp5: chk.lp5.epochScore, lp15: chk.lp15.epochScore }, expect, minted, usdcBack } });
  say("=== INC done");
}

const phase = process.argv[2] ?? "";
const run = phase === "deploy" ? deploy : phase === "gov" ? gov : phase === "inc" ? inc : null;
if (!run) { console.error("usage: _ub4-govinc-devnet.ts deploy|gov|inc"); process.exit(2); }
run().then(() => process.exit(0)).catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e))); process.exit(1); });
