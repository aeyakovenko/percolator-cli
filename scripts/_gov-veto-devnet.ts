/** DEVNET ONLY. percolator-lean 8b17ebc ("instant 50%+1+epsilon veto for pending activations"): GovernanceModule op 10
 *  VetoProposal + IncentivesModule op 8 VetoPendingActivation, at FRESH devnet program ids, with fast settings
 *  (votingPeriodSlots 20, epochLenSlots GV_EPOCH (default 200), activationDelayEpochs 1).
 *
 *    deploy   the 8b17ebc governance_module.so / incentives_module.so (/home/ubuntu/build-tree/8b17ebc) at new ids
 *    gov      bed 1, governance only: a wallet-minted vote coin with exact stakes 500 / 1 / 1 / 498 — the threshold
 *             edges of strictVetoMajority, FinalizeProposal / CloseProposal of veto proposals, governance-side refusals
 *    inc      bed 2, governance + a distributor (genesis targets: the round-11 devnet mirror's BTC insurance + buffer
 *             pools): veto of a pending mint rate, a pending target weight and an unactivated AddTarget; the next
 *             epoch's cap / weights / receipt scores; re-proposal; too-late and non-pending vetoes
 *    stack    a SetTargetWeight applied onto a still-pending AddTarget, then both vetoed (fresh distributor)
 *    fixtures the raw accounts and instructions recorded by gov / inc -> tests/lean/fixtures/gov-veto-8b17ebc.json
 *
 *  Run: lean-devnet/gov-veto-8b17ebc/run.sh <log> <phase>. Keys: ~/.config/solana/lean-gov-veto-devnet (never printed).
 *  Nothing here touches mainnet: the RPC must be a devnet URL and the genesis hash is checked before every send. */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { MINT_SIZE, AuthorityType, createInitializeMint2Instruction, createInitializeAccount3Instruction, createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, createSetAuthorityInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  assertCluster, maskSecrets, TOKEN_PROGRAM_ID, MODULE_INS_RECEIPT_SIZE, insDeposit,
  GOV_PROP_SIZE, GOV_REALM_SIZE, GOV_ESCROW_SIZE, GOV_VOTE_SIZE, GOV_ACTION, deriveGovEscrowAuthority, deriveGovVoteRecord, govInitRealm, govLockVoteCoins, govCreateProposal, govCreateVetoProposal,
  govCastVote, govFinalizeProposal, govAllocVoteRecord, govCloseProposal, govVetoProposal, parseGovProposal, parseGovRealm, govVetoFloor, govVetoPasses, govVetoStatus, govFinalEndSlot, type GovProposalArgs,
  INC_CFG_SIZE, INC_TARGET_SIZE, INC_POOL_SIZE, INC_CHECKPOINT_SIZE, INC_APPLIED_SIZE, INC_RECORD, MAGIC_INC_TARGET, deriveIncMintAuthority, deriveIncTarget, deriveIncPool, deriveIncCheckpoint, deriveIncApplied,
  incInitIncentives, incAllocGenesisTargets, incAllocRecord, incApplyGovProposal, incVetoPendingActivation, incInitEpochPool, incSubmitReceipt, incClaimEpoch, incCloseAppliedProposal,
  parseIncentiveConfig, parseIncentiveTarget, parseIncEpochPool, parseIncReceiptCheckpoint, incEffValue, incEpochSlots, incScoreDelta, incReceiptView, incVetoableChanges, explainLeanError,
  type VaultAccounts, deriveDexVault, type IncentiveTarget,
} from "../src/lean/index.js";
import { HOME, loadKp, makeConn, sendTx, sendNoPreflight, acct, readManifest, keypairFile, sleep, Checks, programCodeHash } from "./_lean-lib.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = `${REPO}/lean-devnet/gov-veto-8b17ebc`, KEY_DIR = `${HOME}/.config/solana/lean-gov-veto-devnet`;
const BUILD = "/home/ubuntu/build-tree/8b17ebc/percolator-lean/build";
const RPC = process.env.SOLANA_RPC_URL ?? "";
if (!/^https:\/\/devnet\./.test(RPC)) throw new Error("SOLANA_RPC_URL must be a devnet URL");
const conn = makeConn(RPC), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const TAG = process.env.GV_TAG ?? "a", L = BigInt(process.env.GV_EPOCH ?? "200"), PERIOD = 20n;
const SF = `${OUT}/state.json`;
const st = (): any => (fs.existsSync(SF) ? JSON.parse(fs.readFileSync(SF, "utf8")) : {});
const save = (x: any) => fs.writeFileSync(SF, JSON.stringify(JSON.parse(J(x)), null, 1) + "\n");
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${maskSecrets(l)}`);
const J = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v instanceof PublicKey ? v.toBase58() : Buffer.isBuffer(v) ? v.toString("base64") : v));
const ck = new Checks();
fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
const ROWS = `${OUT}/txs-${TAG}.jsonl`, CAP = `${OUT}/captures-${TAG}.jsonl`;
const row = (x: Record<string, unknown>) => fs.appendFileSync(ROWS, J({ at: new Date().toISOString(), ...x }) + "\n");
const key = (n: string) => keypairFile(`${KEY_DIR}/${TAG}-${n}.json`, true).kp;
const wallet = (n: string) => keypairFile(`${KEY_DIR}/wallet-${n}.json`, true).kp;
const slotNow = async () => BigInt(await conn.getSlot("confirmed"));
async function until(s: bigint) { for (;;) { const c = await slotNow(); if (c >= s) return c; await sleep(Math.min(6_000, Number(s - c) * 350 + 150)); } }
const ata = (mint: PublicKey, owner: PublicKey) => getAssociatedTokenAddressSync(mint, owner);
const rent = (n: number) => conn.getMinimumBalanceForRentExemption(n);

let GOV = PublicKey.default, INC = PublicKey.default;
const PROGS = () => ({ [GOV.toBase58()]: "governance" as const, [INC.toBase58()]: "incentives" as const });

// ------------------------------------------------------------------ sending: every landed / refused tx is a row
interface Landed { sig: string; slot: bigint }
async function sigSlot(sig: string): Promise<bigint> { for (let i = 0; i < 20; i++) { const s = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: true })).value[0]; if (s?.slot) return BigInt(s.slot); await sleep(400); } return 0n; }
async function land(label: string, payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[] = []): Promise<Landed> {
  await assertCluster(conn, "devnet");
  try { const sig = await sendTx(conn, payer, ixs, signers), slot = await sigSlot(sig); row({ label, ok: true, sig, slot }); say(`  tx  ${label}: slot ${slot} [${sig}]`); return { sig, slot }; }
  catch (e) { const m = maskSecrets(String((e as Error).message)); row({ label, ok: false, err: m }); say(`  ERR ${label}: ${m.slice(0, 300)}`); throw e; }
}
/** send WITHOUT preflight, expect an on-chain refusal with `code` (a number = custom code; a string = a runtime error substring) */
async function refuse(label: string, payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[], code: number | string): Promise<{ sig: string; code: number | null; slot: bigint }> {
  await assertCluster(conn, "devnet");
  const r = await sendNoPreflight(conn, payer, ixs, signers), slot = await sigSlot(r.sig);
  let line = "";
  if (!r.ok) { const tx = await conn.getTransaction(r.sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null); line = explainLeanError(PROGS(), tx?.meta?.logMessages ?? [], r.err ?? undefined).line; }
  const good = !r.ok && (typeof code === "number" ? r.code === code : (r.err ?? "").includes(code));
  ck.ok(good, `REFUSED ${label}: ${r.ok ? "LANDED (expected a refusal)" : `${r.code ?? r.err} — client text: "${line}"`} (expected ${code}) slot ${slot} [${r.sig}]`);
  row({ label, ok: r.ok, refusedAsExpected: good, sig: r.sig, code: r.code, err: r.err, expected: code, slot, text: line });
  return { sig: r.sig, code: r.code, slot };
}
async function capture(name: string, k: PublicKey, extra: Record<string, unknown> = {}) { const b = await acct(conn, k); fs.appendFileSync(CAP, J({ kind: "account", name, key: k, len: b?.length ?? 0, data: b ?? Buffer.alloc(0), ...extra }) + "\n"); return b; }
async function captureTx(name: string, sig: string) {
  const tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  if (!tx) return;
  const msg = tx.transaction.message, keys = msg.staticAccountKeys, ixs = msg.compiledInstructions.map((ci) => ({ programId: keys[ci.programIdIndex], keys: ci.accountKeyIndexes.map((i) => ({ pubkey: keys[i], isSigner: msg.isAccountSigner(i), isWritable: msg.isAccountWritable(i) })), data: Buffer.from(ci.data) }));
  fs.appendFileSync(CAP, J({ kind: "tx", name, sig, slot: tx.slot, ixs: ixs.filter((x) => x.programId.equals(GOV) || x.programId.equals(INC)), logs: tx.meta?.logMessages ?? [] }) + "\n");
}

// ------------------------------------------------------------------ deploy
async function deploy() {
  const s = st(), cli = process.env.SOLANA_CLI ?? `${HOME}/.local/agave-latest/bin/solana`;
  await assertCluster(conn, "devnet");
  for (const p of ["governance_module", "incentives_module"]) {
    const f = `${BUILD}/${p}.so`, b = fs.readFileSync(f), kf = `${KEY_DIR}/${p}-8b17ebc-keypair.json`;
    keypairFile(kf, true);
    const id = loadKp(kf).publicKey;
    if (!(await conn.getAccountInfo(id))) {
      say(`deploying ${p}.so (${b.length} B, sha256 ${sha(b)}) -> ${id.toBase58()} (devnet)`);
      const res = spawnSync(cli, ["program", "deploy", f, "--program-id", kf, "-u", RPC, "-k", `${HOME}/.config/solana/id.json`, "--upgrade-authority", `${HOME}/.config/solana/id.json`], { encoding: "utf8", maxBuffer: 1 << 24 });
      for (const l of `${res.stdout ?? ""}\n${res.stderr ?? ""}`.split("\n").filter((x) => /^(Program Id|Signature|Error)/.test(x.trim()))) say(`    ${l}`);
    }
    let h = await programCodeHash(conn, id, b.length); for (let i = 0; i < 20 && h?.sha256 !== sha(b); i++) { await sleep(800); h = await programCodeHash(conn, id, b.length); }
    ck.ok(h?.sha256 === sha(b) && !!h?.restZero && h?.authority === O.toBase58(), `${p} ${id.toBase58()}: on-chain code sha256 ${h?.sha256} == the 8b17ebc build (${b.length} B), upgrade authority = the funder`);
    s[p] = id.toBase58(); s[`${p}Sha256`] = sha(b); s[`${p}Len`] = b.length;
  }
  save(s);
}

// ------------------------------------------------------------------ wallets, realms, proposals
const VOTERS = { v500: 500n, v1a: 1n, v1b: 1n, v498: 498n } as const;
type V = keyof typeof VOTERS;
const vk = (v: V | "funder") => (v === "funder" ? funder : wallet(v));
const stranger = () => wallet("stranger");
async function fundWallets() {
  const ixs: TransactionInstruction[] = [];
  for (const n of [...Object.keys(VOTERS), "stranger", "ivy"]) { const k = wallet(n).publicKey; if ((await conn.getBalance(k, "confirmed")) < 150_000_000) ixs.push(SystemProgram.transfer({ fromPubkey: O, toPubkey: k, lamports: 300_000_000 })); }
  if (ixs.length) await land("fund wallets (SOL only)", funder, ixs);
  for (const n of [...Object.keys(VOTERS), "stranger"]) say(`  wallet ${n} ${wallet(n).publicKey.toBase58()}`);
}
interface Realm { name: string; realm: PublicKey; mint: PublicKey; vault: PublicKey; esc: Partial<Record<V | "funder", PublicKey>> }
/** a vote coin with 0 decimals: stakes = VOTERS, all locked; `authorityAfter` = who holds the mint authority afterwards */
async function mkRealm(name: string, keepAuthority: boolean, preInit: (mint: PublicKey) => Promise<void> = async () => {}): Promise<Realm> {
  const mintKp = key(`${name}-mint`), realmKp = key(`${name}-realm`), vaultKp = key(`${name}-escrow-vault`), M = mintKp.publicKey, R = realmKp.publicKey;
  const ve: Realm = { name, realm: R, mint: M, vault: vaultKp.publicKey, esc: {} };
  if (!(await acct(conn, M))) await land(`${name}: vote coin (0 decimals) + stakes ${Object.entries(VOTERS).map(([k, v]) => `${k} ${v}`).join(", ")}`, funder, [
    SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: M, lamports: await rent(MINT_SIZE), space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }), createInitializeMint2Instruction(M, 0, O, null),
    ...[...Object.keys(VOTERS).map((v) => vk(v as V).publicKey), O].map((k) => createAssociatedTokenAccountIdempotentInstruction(O, ata(M, k), k, M)),
    ...Object.entries(VOTERS).map(([v, amt]) => createMintToInstruction(M, ata(M, vk(v as V).publicKey), O, amt))], [mintKp]);
  if (!(await acct(conn, R))) await land(`${name}: InitGovRealm (votingPeriodSlots ${PERIOD})`, funder, [
    SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: ve.vault, lamports: await rent(165), space: 165, programId: TOKEN_PROGRAM_ID }), createInitializeAccount3Instruction(ve.vault, M, deriveGovEscrowAuthority(GOV, R)),
    SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: R, lamports: await rent(GOV_REALM_SIZE), space: GOV_REALM_SIZE, programId: GOV }), govInitRealm(GOV, { realm: R, mint: M, escrowVault: ve.vault, votingPeriodSlots: PERIOD })], [vaultKp, realmKp]);
  await Promise.all(Object.entries(VOTERS).map(async ([v, amt]) => {
    const kp = vk(v as V), e = key(`${name}-escrow-${v}`); ve.esc[v as V] = e.publicKey;
    if (await acct(conn, e.publicKey)) return;
    await land(`${name}: LockVoteCoins ${v} ${amt}`, kp, [SystemProgram.createAccount({ fromPubkey: kp.publicKey, newAccountPubkey: e.publicKey, lamports: await rent(GOV_ESCROW_SIZE), space: GOV_ESCROW_SIZE, programId: GOV }),
      govLockVoteCoins(GOV, { realm: R, escrow: e.publicKey, voter: kp.publicKey, voterToken: ata(M, kp.publicKey), mint: M, escrowVault: ve.vault, amount: amt, escrowSigns: true })], [e]);
  }));
  await preInit(M);
  if (!keepAuthority) return ve;
  return ve;
}
async function lockFunder(rl: Realm, amount: bigint) {
  const e = key(`${rl.name}-escrow-funder`); rl.esc.funder = e.publicKey;
  await land(`${rl.name}: funder locks ${amount}`, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: e.publicKey, lamports: await rent(GOV_ESCROW_SIZE), space: GOV_ESCROW_SIZE, programId: GOV }),
    govLockVoteCoins(GOV, { realm: rl.realm, escrow: e.publicKey, voter: O, voterToken: ata(rl.mint, O), mint: rl.mint, escrowVault: rl.vault, amount, escrowSigns: true })], [e]);
}
const supply = async (m: PublicKey) => (await acct(conn, m))!.readBigUInt64LE(36);
const prop = async (k: PublicKey) => parseGovProposal((await acct(conn, k))!);
/** create (+ allocate vote records) in one tx, the votes (+ finalize) in a second: both inside the 20-slot window */
async function propose(rl: Realm, name: string, a: GovProposalArgs | { veto: PublicKey }, voters: (V | "funder")[], finalize: boolean): Promise<{ key: PublicKey; created: Landed; voted: Landed | null }> {
  const kp = Keypair.generate(), K = kp.publicKey, lam = BigInt(await rent(GOV_VOTE_SIZE));
  const create = "veto" in a ? govCreateVetoProposal(GOV, { realm: rl.realm, prop: K, mint: rl.mint, origProp: a.veto }) : govCreateProposal(GOV, { realm: rl.realm, prop: K, mint: rl.mint, ...a });
  const created = await land(`${rl.name}: CreateProposal ${name} + AllocVoteRecord x${voters.length}`, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: K, lamports: await rent(GOV_PROP_SIZE), space: GOV_PROP_SIZE, programId: GOV }), create,
    ...voters.map((v) => govAllocVoteRecord(GOV, { payer: O, prop: K, voter: vk(v).publicKey, lamports: lam }))], [kp]);
  if (!voters.length && !finalize) return { key: K, created, voted: null };
  const voted = await land(`${rl.name}: CastVote ${voters.join("+")}${finalize ? " + FinalizeProposal" : ""} on ${name}`, funder, [...voters.map((v) => govCastVote(GOV, { prop: K, escrow: rl.esc[v]!, voter: vk(v).publicKey })), ...(finalize ? [govFinalizeProposal(GOV, { prop: K, realm: rl.realm, mint: rl.mint })] : [])], voters.filter((v) => v !== "funder").map((v) => vk(v)));
  const p = await prop(K);
  say(`  ${name} ${K.toBase58()}: id ${p.proposalId}, actionKind ${p.actionKind}, yes ${p.yesVotes} of snapshot ${p.snapshotSupply}, passed ${p.passed}, votingEndSlot ${p.votingEndSlot} (final window to ${p.votingEndSlot + PERIOD})`);
  return { key: K, created, voted };
}
const vetoIx = (rl: Realm, veto: PublicKey, orig: PublicKey) => govVetoProposal(GOV, { vetoProp: veto, origProp: orig, realm: rl.realm, mint: rl.mint });

// ================================================================== bed 1: thresholds (governance only)
async function bedGov() {
  const s = st(); GOV = new PublicKey(s.governance_module); INC = new PublicKey(s.incentives_module);
  say(`=== BED 1 (governance only) tag ${TAG}: governance ${GOV.toBase58()} — stakes v500 500, v1a 1, v1b 1, v498 498 (supply 1000)`);
  await fundWallets();
  const rl = await mkRealm("g1", true);
  const junkKey = Keypair.generate().publicKey, A = (v: bigint): GovProposalArgs => ({ actionKind: GOV_ACTION.SetMintRateBps, targetKind: 0, newValue: v, targetKey: junkKey, receiptProgram: junkKey });
  const res: any = { realm: rl.realm, mint: rl.mint };

  // --- 3a: original passed with 50%+1 (501 of 1000): veto 500 (== sup/2) fails, 501 (== origYes) fails, 502 succeeds
  say("\n--- 3a: original 501 / 1000 (50%+1). floor = max(1000/2, min(501, 999)) = 501: the veto needs >= 502");
  const O1 = await propose(rl, "O1 (SetMintRateBps 5000)", A(5000n), ["v500", "v1a"], true);
  ck.ok((await prop(O1.key)).passed === 1 && govVetoFloor(1000n, 501n) === 501n, `O1 passed with 501 of 1000; client govVetoFloor(1000, 501) = ${govVetoFloor(1000n, 501n)}`);
  const [Va, Vb, Vc] = await Promise.all([propose(rl, "Va veto O1 (500 = sup/2)", { veto: O1.key }, ["v500"], false), propose(rl, "Vb veto O1 (501 = origYes)", { veto: O1.key }, ["v500", "v1a"], false), propose(rl, "Vc veto O1 (502)", { veto: O1.key }, ["v500", "v1a", "v1b"], false)]);
  await capture("veto-proposal-open", Vc.key);
  { const vc = await prop(Vc.key), o1 = await prop(O1.key), sv = govVetoStatus({ veto: vc, orig: o1, live: await supply(rl.mint), votingPeriodSlots: PERIOD, slot: await slotNow() });
    ck.ok(vc.actionKind === 3 && vc.targetKey.equals(O1.key) && vc.passed === 0, `Vc is a veto proposal (actionKind 3, targetKey = O1, passed 0); client govVetoStatus: ${sv.state} — "${sv.text}"`); }
  const [ra, rb, fin] = await Promise.all([refuse("3a VetoProposal Va (yes 500 == sup/2)", stranger(), [vetoIx(rl, Va.key, O1.key)], [], 706), refuse("3a VetoProposal Vb (yes 501 == origYes 501)", stranger(), [vetoIx(rl, Vb.key, O1.key)], [], 706),
    refuse("4 FinalizeProposal of the (still open) veto proposal Vb", stranger(), [govFinalizeProposal(GOV, { prop: Vb.key, realm: rl.realm, mint: rl.mint })], [], 709)]);
  res.a = { O1: O1.key, Va: Va.key, Vb: Vb.key, Vc: Vc.key, refusedA: ra.sig, refusedB: rb.sig };
  const lc = await land("3a VetoProposal Vc (yes 502 > 501) — signed by a stranger only", stranger(), [vetoIx(rl, Vc.key, O1.key)]);
  await captureTx("VetoProposal", lc.sig); await capture("veto-proposal-landed", Vc.key); await capture("orig-vetoed", O1.key);
  { const vc = await prop(Vc.key), o1 = await prop(O1.key); ck.ok(vc.passed === 1 && o1.passed === 2, `3a Vc landed at slot ${lc.slot} (before its votingEndSlot ${vc.votingEndSlot}: instant): Vc.passed = ${vc.passed}, O1.passed = ${o1.passed} (vetoed) [${lc.sig}]`); }
  res.a.landed = lc.sig; res.a.finalizeRefused = fin.sig;
  await Promise.all([
    refuse("3a replay: VetoProposal Vc again", stranger(), [vetoIx(rl, Vc.key, O1.key)], [], 705),
    refuse("3a VetoProposal Vb after O1 is vetoed (orig.passed 2)", stranger(), [vetoIx(rl, Vb.key, O1.key)], [], 709),
    refuse("4 FinalizeProposal of the LANDED veto proposal Vc", stranger(), [govFinalizeProposal(GOV, { prop: Vc.key, realm: rl.realm, mint: rl.mint })], [], 709),
    refuse("4 FinalizeProposal of the vetoed original O1", stranger(), [govFinalizeProposal(GOV, { prop: O1.key, realm: rl.realm, mint: rl.mint })], [], 705),
  ]);

  // --- 3b: unanimous original (1000 / 1000): floor = max(500, min(1000, 999)) = 999 -> needs all 1000
  say("\n--- 3b: unanimous original 1000 / 1000: floor = max(500, min(1000, 999)) = 999: the veto needs 1000 (every coin, incl. the original's own yes voters)");
  const O2 = await propose(rl, "O2 unanimous (SetMintRateBps 4000)", A(4000n), ["v500", "v1a", "v1b", "v498"], true);
  const [Vd, Ve] = await Promise.all([propose(rl, "Vd veto O2 (999 = sup-1)", { veto: O2.key }, ["v500", "v1a", "v498"], false), propose(rl, "Ve veto O2 (1000)", { veto: O2.key }, ["v500", "v1a", "v1b", "v498"], false)]);
  const rd = await refuse("3b VetoProposal Vd (yes 999 == sup-1 == min(origYes 1000, sup-1))", stranger(), [vetoIx(rl, Vd.key, O2.key)], [], 706);
  const le = await land("3b VetoProposal Ve (yes 1000 > 999)", stranger(), [vetoIx(rl, Ve.key, O2.key)]);
  ck.ok((await prop(O2.key)).passed === 2 && govVetoFloor(1000n, 1000n) === 999n && !govVetoPasses(999n, 1000n, 1000n, 1000n) && govVetoPasses(1000n, 1000n, 1000n, 1000n), `3b the unanimous O2 is vetoable: 999 refused (706), 1000 landed (O2.passed 2) [${le.sig}]`);
  res.b = { O2: O2.key, Vd: Vd.key, Ve: Ve.key, refusedD: rd.sig, landed: le.sig };

  // --- 3c: the supply grows after the original passed: origYes 501 <= sup/2 = 600 -> a veto with exactly origYes fails, 600 fails, 601 lands
  say("\n--- 3c: original 501 / 1000, then 200 more coins are minted (supply 1200): floor = max(600, min(501, 1199)) = 600");
  const O3 = await propose(rl, "O3 (SetMintRateBps 3000)", A(3000n), ["v500", "v1a"], true);
  await land("3c MintTo 200 coins to the funder (supply 1000 -> 1200)", funder, [createMintToInstruction(rl.mint, ata(rl.mint, O), O, 200n)]);
  await lockFunder(rl, 99n);
  ck.ok((await supply(rl.mint)) === 1200n, `3c live supply ${await supply(rl.mint)}; govVetoFloor(1200, 501) = ${govVetoFloor(1200n, 501n)}`);
  const [Vf, Vg, Vh] = await Promise.all([propose(rl, "Vf veto O3 (501 = origYes <= sup/2)", { veto: O3.key }, ["v500", "v1a"], false), propose(rl, "Vg veto O3 (600 = sup/2)", { veto: O3.key }, ["v500", "funder", "v1a"], false), propose(rl, "Vh veto O3 (601)", { veto: O3.key }, ["v500", "funder", "v1a", "v1b"], false)]);
  const [rf, rg] = await Promise.all([refuse("3c VetoProposal Vf (yes 501 == origYes, <= 1200/2)", stranger(), [vetoIx(rl, Vf.key, O3.key)], [], 706), refuse("3c VetoProposal Vg (yes 600 == 1200/2)", stranger(), [vetoIx(rl, Vg.key, O3.key)], [], 706)]);
  const lh = await land("3c VetoProposal Vh (yes 601 > 600)", stranger(), [vetoIx(rl, Vh.key, O3.key)]);
  ck.ok((await prop(O3.key)).passed === 2, `3c O3 vetoed by 601 of 1200 although O3 had 501 [${lh.sig}]`);
  res.c = { O3: O3.key, Vf: Vf.key, Vg: Vg.key, Vh: Vh.key, refusedF: rf.sig, refusedG: rg.sig, landed: lh.sig };

  // --- 6 (governance side): what cannot be vetoed
  say("\n--- 6 governance-side refusals");
  const O4 = await propose(rl, "O4 (never passes: yes 1)", A(2000n), ["v1a"], false);
  const O5 = await propose(rl, "O5 (passed: 601 of 1200)", A(2500n), ["v500", "funder", "v1a", "v1b"], true);
  const [V4, V5x, V5] = await Promise.all([propose(rl, "V4 veto of the NOT passed O4", { veto: O4.key }, ["v500", "v498"], false), propose(rl, "V5x veto proposal targeting O5 (presented with O2)", { veto: O5.key }, ["v500", "v498"], false), propose(rl, "V5 veto O5 (998 > 601: enough, landed only after its window)", { veto: O5.key }, ["v500", "v498"], false)]);
  const VV = await propose(rl, "VV veto of the veto Vc", { veto: Vc.key }, ["v500", "v498"], false);
  res.six = { O4: O4.key, O5: O5.key, V4: V4.key, V5: V5.key, VV: VV.key };
  res.six.r = await Promise.all([
    refuse("6 VetoProposal V4: the original O4 has not passed (passed 0)", stranger(), [vetoIx(rl, V4.key, O4.key)], [], 709),
    refuse("6 VetoProposal V5x presented with a DIFFERENT original (O2) than its targetKey O5", stranger(), [vetoIx(rl, V5x.key, O2.key)], [], 709),
    refuse("6 VetoProposal VV: a veto of a veto proposal (orig actionKind 3)", stranger(), [vetoIx(rl, VV.key, Vc.key)], [], 709),
    refuse("6 VetoProposal with vetoProp == origProp (O5, O5)", stranger(), [vetoIx(rl, O5.key, O5.key)], [], 700),
    refuse("6 VetoProposal with an ordinary proposal as the veto (O5 'vetoes' O3)", stranger(), [vetoIx(rl, O5.key, O3.key)], [], 709),
  ]).then((x) => x.map((y) => y.sig));
  const v5 = await prop(V5.key); await until(govFinalEndSlot(v5, PERIOD) + 1n);
  res.six.late = (await refuse(`6 VetoProposal V5 after votingEndSlot + votingPeriodSlots (${govFinalEndSlot(v5, PERIOD)}) although it has 998 yes`, stranger(), [vetoIx(rl, V5.key, O5.key)], [], 704)).sig;
  { const sv = govVetoStatus({ veto: await prop(V5.key), orig: await prop(O5.key), live: await supply(rl.mint), votingPeriodSlots: PERIOD, slot: await slotNow() }); ck.ok(sv.state === "too-late", `client govVetoStatus for V5 now: ${sv.state} — "${sv.text}"`); }

  // --- 4: CloseProposal of finished veto proposals: anyone, rent to any dest
  say("\n--- 4 CloseProposal");
  const vc = await prop(Vc.key); await until(govFinalEndSlot(vc, PERIOD) + 1n);
  const dest = Keypair.generate().publicKey, before = BigInt(await conn.getBalance(Vc.key, "confirmed"));
  const cl = await land("4 CloseProposal of the LANDED veto Vc by a stranger, dest = a fresh address", stranger(), [govCloseProposal(GOV, { prop: Vc.key, realm: rl.realm, dest })]);
  const got = BigInt(await conn.getBalance(dest, "confirmed")), gone = await conn.getAccountInfo(Vc.key, "confirmed");
  ck.ok(got === before && (!gone || gone.lamports === 0), `4 Vc closed: its ${before} lamports went to the stranger-chosen dest ${dest.toBase58()} (balance ${got}); the funder who paid the rent got nothing [${cl.sig}]`);
  const cla = await land("4 CloseProposal of the FAILED veto Va (passed 0) by a stranger to himself", stranger(), [govCloseProposal(GOV, { prop: Va.key, realm: rl.realm, dest: stranger().publicKey })]);
  res.close = { landedVeto: cl.sig, failedVeto: cla.sig, dest, lamports: before };
  res.close.vetoedOrig = (await refuse("4 CloseProposal of the VETOED original O1 (passed 2, actionKind 2): never closable", stranger(), [govCloseProposal(GOV, { prop: O1.key, realm: rl.realm, dest: stranger().publicKey })], [], 705)).sig;
  res.close.early = (await (async () => { const Vx = await propose(rl, "Vx veto O5 (no votes)", { veto: O5.key }, [], false); return (await refuse("4 CloseProposal of a veto proposal inside its window", stranger(), [govCloseProposal(GOV, { prop: Vx.key, realm: rl.realm, dest: stranger().publicKey })], [], 709)).sig; })());
  await capture("realm-g1", rl.realm);

  // --- 3d: live supply ABOVE the veto's snapshot: a veto that had enough votes at its snapshot loses them when coins are minted
  say("\n--- 3d: live supply grows AFTER the veto proposal was created: sup = max(snapshot, live)");
  const O6 = await propose(rl, "O6 (passed: 601 of 1200)", A(1500n), ["v500", "funder", "v1a", "v1b"], true);
  const V6 = await propose(rl, "V6 veto O6 (998 > 601 at its snapshot 1200)", { veto: O6.key }, ["v500", "v498"], false);
  ck.ok(govVetoPasses(998n, 1200n, 1200n, 601n) && !govVetoPasses(998n, 1200n, 2200n, 601n), "client: 998 passes at live 1200, fails at live 2200 (floor 1100)");
  await land("3d MintTo 1000 more coins to the funder (supply 1200 -> 2200, after V6's snapshot)", funder, [createMintToInstruction(rl.mint, ata(rl.mint, O), O, 1000n)]);
  res.d = { O6: O6.key, V6: V6.key, refused: (await refuse("3d VetoProposal V6 (998 yes; snapshot 1200 but live 2200 -> floor 1100)", stranger(), [vetoIx(rl, V6.key, O6.key)], [], 706)).sig };
  { const sv = govVetoStatus({ veto: await prop(V6.key), orig: await prop(O6.key), live: await supply(rl.mint), votingPeriodSlots: PERIOD, slot: await slotNow() }); ck.ok(sv.state === "needs-votes" && sv.floor === 1100n, `client govVetoStatus V6: ${sv.state} - "${sv.text}"`); }
  const s2 = st(); s2.bed1 = res; save(s2);
}

// ================================================================== bed 2: the distributor
async function bedInc() {
  const s = st(); GOV = new PublicKey(s.governance_module); INC = new PublicKey(s.incentives_module);
  const mani = readManifest(`${REPO}/lean-devnet/f55ecf6/manifest-v8-devnet.json`);
  if (!String(mani.cluster).startsWith("devnet")) throw new Error("not a devnet manifest");
  const P = new PublicKey(mani.percolator), DEX = new PublicKey(mani.dex), USDC = new PublicKey(mani.usdc), INSM = new PublicKey(mani.insuranceModule), PV = new PublicKey(mani.ammVault.vault.program), VAULT = new PublicKey(mani.ammVault.vault.state);
  const BTC = mani.markets.BTC, INSP = new PublicKey(BTC.insPool), BUFP = new PublicKey(BTC.bufPool), ETHINS = new PublicKey(mani.markets.ETH.insPool), MKT = new PublicKey(BTC.market);
  const VA: VaultAccounts = { dex: DEX, mint: USDC, vault: deriveDexVault(P, DEX)[0] };
  say(`=== BED 2 (distributor) tag ${TAG}: governance ${GOV.toBase58()}, incentives ${INC.toBase58()}; epoch ${L} slots, delay 1; targets on the round-11 devnet mirror: BTC insurance pool ${INSP.toBase58()}, BTC buffer pool ${BUFP.toBase58()}, vault ${VAULT.toBase58()}, ETH insurance pool ${ETHINS.toBase58()}`);
  await fundWallets();
  const res: any = {};
  // two insurance-pool receipts (ivy) that earn from genesis: one scores epoch a+1, the other epoch a+2
  const ivy = wallet("ivy"), rcA = key("ivy-rc-a"), rcB = key("ivy-rc-b");
  if (!(await acct(conn, rcA.publicKey))) {
    await land("ivy: test USDC", funder, [createAssociatedTokenAccountIdempotentInstruction(O, ata(USDC, ivy.publicKey), ivy.publicKey, USDC), createMintToInstruction(USDC, ata(USDC, ivy.publicKey), O, 4_000_000n)]);
    for (const rc of [rcA, rcB]) await land(`ivy: insurance-pool Deposit $1 (receipt ${rc.publicKey.toBase58().slice(0, 8)}…)`, ivy, [SystemProgram.createAccount({ fromPubkey: ivy.publicKey, newAccountPubkey: rc.publicKey, lamports: await rent(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM }),
      insDeposit(INSM, VA, { market: MKT, receipt: rc.publicKey, owner: ivy.publicKey, percolatorProgram: P, poolCooldownSlots: 0n, poolWithdrawDelaySlots: BigInt(BTC.insWithdrawDelaySlots), poolKind: 0, sourceToken: ata(USDC, ivy.publicKey), amount: 1_000_000n, receiptSigner: true })], [rc]);
  }
  // the vote coin: stakes as bed 1, then the mint authority goes to the distributor's PDA in the InitIncentives tx
  const rl = await mkRealm("g2", false);
  const cfgKp = key("cfg"), CFG = cfgKp.publicKey;
  const genesis = [{ kind: 1 as const, targetKey: INSP, receiptProgram: INSM, weight: 5_000n }, { kind: 2 as const, targetKey: BUFP, receiptProgram: INSM, weight: 2_000n }];
  const T = { ins: deriveIncTarget(INC, CFG, INSP), buf: deriveIncTarget(INC, CFG, BUFP), vault: deriveIncTarget(INC, CFG, VAULT), eth: deriveIncTarget(INC, CFG, ETHINS) };
  const R = { cfg: await rent(INC_CFG_SIZE), target: await rent(INC_TARGET_SIZE), pool: await rent(INC_POOL_SIZE), chk: await rent(INC_CHECKPOINT_SIZE), applied: await rent(INC_APPLIED_SIZE) };
  if (!(await acct(conn, CFG))) {
    await land("g2: AllocRecord x2 (genesis target records, 144 B)", funder, incAllocGenesisTargets(INC, { payer: O, cfg: CFG, targets: genesis, lamports: BigInt(R.target) }));
    const t = await land("g2: SetAuthority(mint -> PDA [incm, cfg]) + InitIncentives (200 B cfg, genesis: BTC insurance 5000, BTC buffer 2000; 10 coins/epoch flat; maxTargets 4)", funder, [
      createSetAuthorityInstruction(rl.mint, O, AuthorityType.MintTokens, deriveIncMintAuthority(INC, CFG)),
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: CFG, lamports: R.cfg, space: INC_CFG_SIZE, programId: INC }),
      incInitIncentives(INC, { cfg: CFG, mint: rl.mint, initEpochMint: 10_000_000n, rampStep: 0n, terminalEpochMint: 10_000_000n, epochLenSlots: L, activationDelayEpochs: 1n, maxTargets: 4n, govProgram: GOV, govRealm: rl.realm, genesisTargets: genesis })], [cfgKp]);
    res.init = t.sig;
  }
  const cfg = async () => parseIncentiveConfig((await acct(conn, CFG))!);
  const tgt = async (k: PublicKey): Promise<IncentiveTarget | null> => { const b = await acct(conn, k); return b && b.length === INC_TARGET_SIZE && b.readUInt32LE(0) === MAGIC_INC_TARGET ? parseIncentiveTarget(b) : null; };
  const c0 = await cfg(), G = c0.genesisSlot, E = (e: bigint) => incEpochSlots(c0, e), epochNow = async () => ((await slotNow()) - G) / L;
  await capture("cfg-genesis", CFG); await capture("target-genesis", T.ins);
  ck.ok(c0.targetCount === 2n && c0.pendingMintPropId === 0n && (await acct(conn, CFG))!.length === 200 && (await acct(conn, T.ins))!.length === 144, `InitIncentives: cfg ${CFG.toBase58()} is 200 B (pendingMintPropId @192 = 0), targets are 144 B (pendingPropId @136 = 0), targetCount 2, genesis slot ${G}`);
  res.cfg = CFG; res.realm = rl.realm; res.mint = rl.mint; res.genesis = G; res.targets = T; res.ivy = { a: rcA.publicKey, b: rcB.publicKey };
  const s1 = st(); s1.bed2 = res; save(s1);

  // ---------------------------------------------------------------- epoch a: originals, apply, vetoes
  let a = (await epochNow()) + 1n; await until(E(a).start + 2n);
  say(`\n--- epoch a = ${a} (slots ${E(a).start}..${E(a).end - 1n}): six originals (each 501 / 1000), apply four, veto three + one before apply`);
  const SW = (k: PublicKey, v: bigint): GovProposalArgs => ({ actionKind: GOV_ACTION.SetTargetWeight, targetKind: 1, newValue: v, targetKey: k, receiptProgram: INSM });
  const MR = (v: bigint): GovProposalArgs => ({ actionKind: GOV_ACTION.SetMintRateBps, targetKind: 0, newValue: v, targetKey: PublicKey.default, receiptProgram: PublicKey.default });
  const AT = (k: PublicKey, kind: number, prog: PublicKey, v: bigint): GovProposalArgs => ({ actionKind: GOV_ACTION.AddTarget, targetKind: kind, newValue: v, targetKey: k, receiptProgram: prog });
  const yes: V[] = ["v500", "v1a"];
  const [Pm, Pw, Pa, Pb, Pp] = await Promise.all([propose(rl, "Pm SetMintRateBps 5000", MR(5000n), yes, true), propose(rl, "Pw SetTargetWeight BTC-insurance 9000", SW(T.ins, 9000n), yes, true), propose(rl, "Pa AddTarget vault 3000", AT(VAULT, 0, PV, 3000n), yes, true),
    propose(rl, "Pb AddTarget ETH insurance pool 1000 (never vetoed in time)", AT(ETHINS, 1, INSM, 1000n), yes, true), propose(rl, "Pp SetMintRateBps 7000 (vetoed BEFORE apply)", MR(7000n), yes, true)]);
  const appl = (p: PublicKey, target: PublicKey | null, allocTarget?: PublicKey) => [incAllocRecord(INC, { payer: O, kind: INC_RECORD.Applied, record: deriveIncApplied(INC, CFG, p), cfg: CFG, key2: p.toBuffer(), lamports: BigInt(R.applied) }),
    ...(allocTarget ? [incAllocRecord(INC, { payer: O, kind: INC_RECORD.Target, record: deriveIncTarget(INC, CFG, allocTarget), cfg: CFG, key2: allocTarget.toBuffer(), lamports: BigInt(R.target) })] : []), incApplyGovProposal(INC, { cfg: CFG, prop: p, target })];
  const ap = await Promise.all([land("ApplyGovProposal Pm (mint rate; target slot = System program)", funder, appl(Pm.key, null)), land("ApplyGovProposal Pw", funder, appl(Pw.key, T.ins)), land("ApplyGovProposal Pa (+ AllocRecord target vault)", funder, appl(Pa.key, T.vault, VAULT)), land("ApplyGovProposal Pb (+ AllocRecord target ETH insurance)", funder, appl(Pb.key, T.eth, ETHINS))]);
  const ea = (ap.reduce((m, x) => (x.slot > m ? x.slot : m), 0n) - G) / L;
  ck.ok(ea === a && ap.every((x) => (x.slot - G) / L === a), `the four applies landed in epoch ${a} (slots ${ap.map((x) => x.slot).join(", ")}): each activates in epoch ${a + 1n}`);
  const pm = await prop(Pm.key), pw = await prop(Pw.key), pa = await prop(Pa.key), pb = await prop(Pb.key), pp = await prop(Pp.key);
  await capture("cfg-pending-mint", CFG, { pmId: pm.proposalId }); await capture("target-pending-weight", T.ins, { pwId: pw.proposalId }); await capture("target-pending-add", T.vault, { paId: pa.proposalId });
  { const c = await cfg(), ti = (await tgt(T.ins))!, tv = (await tgt(T.vault))!, te = (await tgt(T.eth))!;
    ck.ok(c.pendingMintBps === 5000n && c.pendingMintActivateEpoch === a + 1n && c.pendingMintPropId === pm.proposalId, `cfg after Apply Pm: pendingMintBps 5000, activate ${c.pendingMintActivateEpoch}, pendingMintPropId ${c.pendingMintPropId} == Pm.proposalId ${pm.proposalId}`);
    ck.ok(ti.activeWeight === 5000n && ti.pendingWeight === 9000n && ti.pendingActivateEpoch === a + 1n && ti.pendingPropId === pw.proposalId, `BTC-insurance target after Apply Pw: active 5000, pending 9000 @ epoch ${ti.pendingActivateEpoch}, pendingPropId ${ti.pendingPropId} == Pw.proposalId`);
    ck.ok(tv.activeWeight === 0n && tv.pendingWeight === 3000n && tv.pendingPropId === pa.proposalId && tv.targetIndex === 2n && te.targetIndex === 3n && c.targetCount === 4n, `AddTarget vault: index ${tv.targetIndex}, pendingPropId ${tv.pendingPropId}; AddTarget ETH insurance: index ${te.targetIndex}; targetCount ${c.targetCount}`);
    const vis = incVetoableChanges(c, [[T.ins, ti], [T.vault, tv], [T.eth, te]], await slotNow());
    ck.ok(vis.length === 4, `client incVetoableChanges lists ${vis.length} vetoable changes:\n      ${vis.map((x) => x.text).join("\n      ")}`); }
  // non-pending / not-vetoed probes
  res.notVetoed = (await refuse("6 VetoPendingActivation of Pm BEFORE any veto (Pm.passed 1)", stranger(), [incVetoPendingActivation(INC, { cfg: CFG, origProp: Pm.key, prop: pm })], [], 813)).sig;
  // Pp: vetoed before it was applied
  const Vp = await propose(rl, "Vp veto Pp (502)", { veto: Pp.key }, ["v500", "v1a", "v1b"], false);
  const lvp = await land("VetoProposal Vp (Pp not applied yet)", stranger(), [vetoIx(rl, Vp.key, Pp.key)]);
  res.prePp = { Pp: Pp.key, Vp: Vp.key, landed: lvp.sig };
  res.prePp.apply = (await refuse("6 ApplyGovProposal of the vetoed Pp (passed 2)", funder, appl(Pp.key, null), [], 813)).sig;
  res.prePp.vpa = (await refuse("6 VetoPendingActivation of Pp (vetoed but never applied: the pending mint rate is Pm's)", stranger(), [incVetoPendingActivation(INC, { cfg: CFG, origProp: Pp.key, prop: pp })], [], 800)).sig;
  // the three vetoes of applied, pending changes
  const [Vm, Vw, Va] = await Promise.all([propose(rl, "Vm veto Pm (502)", { veto: Pm.key }, ["v500", "v1a", "v1b"], false), propose(rl, "Vw veto Pw (502)", { veto: Pw.key }, ["v500", "v1a", "v1b"], false), propose(rl, "Va veto Pa (502)", { veto: Pa.key }, ["v500", "v1a", "v1b"], false)]);
  const lm = await land("2 VetoProposal Vm + VetoPendingActivation Pm (one tx, a stranger signs)", stranger(), [vetoIx(rl, Vm.key, Pm.key), incVetoPendingActivation(INC, { cfg: CFG, origProp: Pm.key, prop: pm })]);
  await captureTx("VetoProposal+VetoPendingActivation(mint)", lm.sig); await capture("cfg-after-veto", CFG);
  const lw1 = await land("2 VetoProposal Vw", stranger(), [vetoIx(rl, Vw.key, Pw.key)]);
  res.wrongTarget = (await refuse("6 VetoPendingActivation Pw with the WRONG target (BTC buffer record)", stranger(), [{ ...incVetoPendingActivation(INC, { cfg: CFG, origProp: Pw.key, prop: pw }), keys: incVetoPendingActivation(INC, { cfg: CFG, origProp: Pw.key, prop: pw }).keys.map((k, i) => (i === 2 ? { ...k, pubkey: T.buf } : k)) }], [], 802)).sig;
  const lw2 = await land("2 VetoPendingActivation Pw", stranger(), [incVetoPendingActivation(INC, { cfg: CFG, origProp: Pw.key, prop: pw })]);
  await captureTx("VetoPendingActivation(weight)", lw2.sig); await capture("target-after-veto-weight", T.ins);
  const la = await land("2 VetoProposal Va + VetoPendingActivation Pa (AddTarget)", stranger(), [vetoIx(rl, Va.key, Pa.key), incVetoPendingActivation(INC, { cfg: CFG, origProp: Pa.key, prop: pa })]);
  await captureTx("VetoProposal+VetoPendingActivation(add)", la.sig); await capture("target-after-veto-add", T.vault); await capture("orig-vetoed-mint", Pm.key); await capture("veto-landed-mint", Vm.key);
  const vend = [lm, lw2, la].reduce((m, x) => (x.slot > m ? x.slot : m), 0n);
  ck.ok((vend - G) / L === a, `the vetoes landed in epoch ${a} (slots ${lm.slot}, ${lw1.slot}/${lw2.slot}, ${la.slot}), before the activation epoch ${a + 1n} starts at slot ${E(a + 1n).start}`);
  { const c = await cfg(), ti = (await tgt(T.ins))!, tvb = (await acct(conn, T.vault))!;
    ck.ok(c.pendingMintBps === 0n && c.pendingMintActivateEpoch === 0n && c.pendingMintPropId === 0n && c.activeMintBps === 10_000n, `2 mint-rate veto: cfg pending 0 / activate 0 / propId 0, active ${c.activeMintBps}`);
    ck.ok(ti.activeWeight === 5000n && ti.pendingWeight === 0n && ti.pendingActivateEpoch === 0n && ti.pendingPropId === 0n, `2 weight veto: BTC-insurance target pending 0 / activate 0 / propId 0, active ${ti.activeWeight}`);
    ck.ok(tvb.length === 144 && tvb.readUInt32LE(0) === 0 && c.targetCount === 3n, `2 AddTarget veto: vault target record magic 0 (still allocated, ${tvb.length} B, rent stays in it), targetCount 4 -> ${c.targetCount}`);
    ck.ok((await prop(Pm.key)).passed === 2 && (await prop(Pw.key)).passed === 2 && (await prop(Pa.key)).passed === 2, "Pm / Pw / Pa are marked vetoed (passed 2)"); }
  res.vetoes = { Pm: Pm.key, Pw: Pw.key, Pa: Pa.key, Pb: Pb.key, Vm: Vm.key, Vw: Vw.key, Va: Va.key, mint: lm.sig, weight: [lw1.sig, lw2.sig], add: la.sig };
  await Promise.all([
    refuse("6 replay: VetoPendingActivation Pm again (nothing pending)", stranger(), [incVetoPendingActivation(INC, { cfg: CFG, origProp: Pm.key, prop: pm })], [], 800),
    refuse("6 replay: VetoPendingActivation Pa again (target magic 0)", stranger(), [incVetoPendingActivation(INC, { cfg: CFG, origProp: Pa.key, prop: pa })], [], 701),
    refuse("6 ApplyGovProposal of a VETO proposal (Vm, actionKind 3)", funder, appl(Vm.key, null), [], 800),
  ]).then((x) => (res.replays = x.map((y) => y.sig)));
  const s2 = st(); s2.bed2 = res; save(s2);

  // ---------------------------------------------------------------- epoch a+1: nothing vetoed activates; Pb (not vetoed) does
  await until(E(a + 1n).start + 2n);
  say(`\n--- epoch a+1 = ${a + 1n}: the vetoed changes do not activate; re-propose all three; Pb is vetoed TOO LATE`);
  const lp1 = await land(`InitEpochPool ${a + 1n}`, stranger(), [incAllocRecord(INC, { payer: stranger().publicKey, kind: INC_RECORD.Pool, record: deriveIncPool(INC, CFG, a + 1n), cfg: CFG, key2: (() => { const b = Buffer.alloc(8); b.writeBigUInt64LE(a + 1n); return b; })(), lamports: BigInt(R.pool) }), incInitEpochPool(INC, { cfg: CFG, epoch: a + 1n })]);
  const pool1 = parseIncEpochPool((await acct(conn, deriveIncPool(INC, CFG, a + 1n)))!);
  ck.ok(pool1.epochMintCap === 10_000_000n, `2 epoch ${a + 1n} cap ${pool1.epochMintCap} == 10 coins x 10000 bps (the vetoed 5000 bps would give 5,000,000) [${lp1.sig}]`);
  { const ti = (await tgt(T.ins))!, te = (await tgt(T.eth))!, c = await cfg();
    ck.ok(incEffValue(ti.activeWeight, ti.pendingWeight, ti.pendingActivateEpoch, a + 1n) === 5000n && (await tgt(T.vault)) === null && incEffValue(te.activeWeight, te.pendingWeight, te.pendingActivateEpoch, a + 1n) === 1000n,
      `2 epoch ${a + 1n} weights: BTC insurance ${incEffValue(ti.activeWeight, ti.pendingWeight, ti.pendingActivateEpoch, a + 1n)} (vetoed 9000), vault target: none (vetoed AddTarget), ETH insurance (Pb, not vetoed) 1000; targetCount ${c.targetCount}`); }
  // ivy's receipt A scores epoch a+1 at weight 5000
  const scoreAt = async (rc: Keypair, e: bigint, w: bigint, label: string) => {
    const lam = BigInt(R.chk), chk = deriveIncCheckpoint(INC, CFG, rc.publicKey);
    const t = await land(label, stranger(), [...((await acct(conn, chk)) ? [] : [incAllocRecord(INC, { payer: stranger().publicKey, kind: INC_RECORD.Checkpoint, record: chk, cfg: CFG, key2: rc.publicKey.toBuffer(), lamports: lam })]), incSubmitReceipt(INC, { cfg: CFG, targetKey: INSP, epoch: e, receipt: rc.publicKey })]);
    const k = parseIncReceiptCheckpoint((await acct(conn, chk))!), rv = incReceiptView((await acct(conn, rc.publicKey))!)!, ep = E(e);
    const exp = (wt: bigint) => incScoreDelta({ shares: rv.shares, pendingShares: rv.pendingShares, startSlot: rv.startSlot, requestSlot: rv.requestSlot, countedSlot: 0n, weight: wt, epochLenSlots: L, epochStart: ep.start, epochEnd: ep.end, slot: t.slot });
    ck.ok(k.epochScore === exp(w) && k.epochScore !== exp(w === 5000n ? 9000n : 5000n), `${label}: score ${k.epochScore} == shares ${rv.shares} x ${t.slot - ep.start} slots / ${L} x ${w} / 10000 (at the other weight it would be ${exp(w === 5000n ? 9000n : 5000n)}) [${t.sig}]`);
    return t.sig;
  };
  res.scoreA = await scoreAt(rcA, a + 1n, 5000n, `2 SubmitReceipt ivy/A for epoch ${a + 1n} (BTC insurance weight must be 5000)`);
  // too late: Pb activated this epoch -> the governance veto lands, the distributor refuses
  const Vb = await propose(rl, "Vb veto Pb (502) — after Pb activated", { veto: Pb.key }, ["v500", "v1a", "v1b"], false);
  const lb = await land("6 VetoProposal Vb (governance side: lands although Pb is already in force)", stranger(), [vetoIx(rl, Vb.key, Pb.key)]);
  res.late = { Vb: Vb.key, landed: lb.sig };
  res.late.vpa = (await refuse("6 VetoPendingActivation Pb after its activation epoch", stranger(), [incVetoPendingActivation(INC, { cfg: CFG, origProp: Pb.key, prop: pb })], [], 800)).sig;
  { const te = (await tgt(T.eth))!; ck.ok((await prop(Pb.key)).passed === 2 && incEffValue(te.activeWeight, te.pendingWeight, te.pendingActivateEpoch, a + 1n) === 1000n, `6 GOTCHA: Pb is now marked vetoed (passed 2) in governance, but its target stays in force (weight 1000): the veto is recorded and changes nothing`); }
  // 5: re-propose the same three changes with a fresh 50%+1
  const [Pm2, Pw2, Pa2] = await Promise.all([propose(rl, "Pm2 SetMintRateBps 5000 (again)", MR(5000n), yes, true), propose(rl, "Pw2 SetTargetWeight BTC-insurance 9000 (again)", SW(T.ins, 9000n), yes, true), propose(rl, "Pa2 AddTarget vault 3000 (again)", AT(VAULT, 0, PV, 3000n), yes, true)]);
  const ap2 = await Promise.all([land("5 ApplyGovProposal Pm2", funder, appl(Pm2.key, null)), land("5 ApplyGovProposal Pw2", funder, appl(Pw2.key, T.ins)), land("5 ApplyGovProposal Pa2 (the vault record still exists with magic 0: NO AllocRecord)", funder, appl(Pa2.key, T.vault))]);
  const e2 = (ap2.reduce((m, x) => (x.slot > m ? x.slot : m), 0n) - G) / L;
  { const c = await cfg(), tv = (await tgt(T.vault))!, te = (await tgt(T.eth))!;
    ck.ok(e2 === a + 1n && c.pendingMintBps === 5000n && c.pendingMintActivateEpoch === a + 2n && tv.pendingWeight === 3000n && c.targetCount === 4n, `5 re-applied in epoch ${e2}: pending mint 5000 @ ${c.pendingMintActivateEpoch}, vault target back (pending 3000, index ${tv.targetIndex}), targetCount ${c.targetCount}`);
    if (tv.targetIndex === te.targetIndex) ck.note(`targetIndex collision: the re-added vault target got index ${tv.targetIndex}, the same as the ETH insurance target (VetoPendingActivation decrements targetCount without renumbering). targetIndex is written but never read by 8b17ebc, so nothing breaks today.`); }
  res.reprop = { Pm2: Pm2.key, Pw2: Pw2.key, Pa2: Pa2.key, applies: ap2.map((x) => x.sig) };
  const s3 = st(); s3.bed2 = res; save(s3);

  // ---------------------------------------------------------------- epoch a+2: the re-proposed changes are in force
  await until(E(a + 2n).start + 2n);
  say(`\n--- epoch a+2 = ${a + 2n}: the re-proposed changes activate normally`);
  const lp2 = await land(`InitEpochPool ${a + 2n}`, stranger(), [incAllocRecord(INC, { payer: stranger().publicKey, kind: INC_RECORD.Pool, record: deriveIncPool(INC, CFG, a + 2n), cfg: CFG, key2: (() => { const b = Buffer.alloc(8); b.writeBigUInt64LE(a + 2n); return b; })(), lamports: BigInt(R.pool) }), incInitEpochPool(INC, { cfg: CFG, epoch: a + 2n })]);
  const pool2 = parseIncEpochPool((await acct(conn, deriveIncPool(INC, CFG, a + 2n)))!);
  ck.ok(pool2.epochMintCap === 5_000_000n, `5 epoch ${a + 2n} cap ${pool2.epochMintCap} == 10 coins x 5000 bps: the re-proposed mint rate is in force [${lp2.sig}]`);
  { const ti = (await tgt(T.ins))!, tv = (await tgt(T.vault))!;
    ck.ok(incEffValue(ti.activeWeight, ti.pendingWeight, ti.pendingActivateEpoch, a + 2n) === 9000n && incEffValue(tv.activeWeight, tv.pendingWeight, tv.pendingActivateEpoch, a + 2n) === 3000n, `5 epoch ${a + 2n} weights: BTC insurance 9000, vault 3000`); }
  res.scoreB = await scoreAt(rcB, a + 2n, 9000n, `5 SubmitReceipt ivy/B for epoch ${a + 2n} (BTC insurance weight must now be 9000)`);
  // too late for the re-proposed ones: a veto now changes nothing
  // regression basics: ivy claims epoch a+1 (receipt A) once its claims open, then closes nothing (receipt live)
  await until(E(a + 1n).claimOpen + 1n);
  const ivyAta = ata(rl.mint, ivy.publicKey);
  const cl = await land(`7 ClaimEpoch ${a + 1n} for ivy/A into her own ATA`, ivy, [createAssociatedTokenAccountIdempotentInstruction(ivy.publicKey, ivyAta, ivy.publicKey, rl.mint), incClaimEpoch(INC, { cfg: CFG, epoch: a + 1n, receipt: rcA.publicKey, owner: ivy.publicKey, mint: rl.mint, destToken: ivyAta })]);
  { const b = (await acct(conn, ivyAta))!.readBigUInt64LE(64), p = parseIncEpochPool((await acct(conn, deriveIncPool(INC, CFG, a + 1n)))!); ck.ok(b > 0n && b === p.totalMinted, `7 ivy claimed ${b} reward atoms of epoch ${a + 1n} (pool totalMinted ${p.totalMinted}, cap ${p.epochMintCap}, sole scorer) [${cl.sig}]`); }
  res.claim = cl.sig;
  // 4 (incentives side): the applied marker of a vetoed original is closable after the apply deadline (votingEnd + 3 epochs)
  const dl = pm.votingEndSlot + 3n * L;
  say(`  waiting for Pm's apply deadline (slot ${dl}) to close its AppliedProposal marker`);
  await until(dl + 1n);
  const dest = Keypair.generate().publicKey, lamA = BigInt(await conn.getBalance(deriveIncApplied(INC, CFG, Pm.key), "confirmed"));
  const ca = await land("4 CloseAppliedProposal of the VETOED Pm's marker by a stranger to a fresh dest", stranger(), [incCloseAppliedProposal(INC, { cfg: CFG, prop: Pm.key, dest })]);
  ck.ok(BigInt(await conn.getBalance(dest, "confirmed")) === lamA, `4 the vetoed Pm's AppliedProposal (${lamA} lamports) went to ${dest.toBase58()} [${ca.sig}]`);
  const cv = await land("4 CloseProposal of the landed veto Vm (stranger -> himself)", stranger(), [govCloseProposal(GOV, { prop: Vm.key, realm: rl.realm, dest: stranger().publicKey })]);
  res.closes = { applied: ca.sig, veto: cv.sig };
  res.closes.orig = (await refuse("4 CloseProposal of the vetoed original Pm (passed 2): rent stranded for good", stranger(), [govCloseProposal(GOV, { prop: Pm.key, realm: rl.realm, dest: stranger().publicKey })], [], 705)).sig;
  const s4 = st(); s4.bed2 = res; save(s4);
}

// ================================================================== stack: SetTargetWeight applied on a still-pending AddTarget
/** A fresh distributor (one genesis target, maxTargets 2): AddTarget X and SetTargetWeight X both pass and are applied
 *  in the same epoch (the SetWeight on the record the AddTarget just created). Then: can the AddTarget still be vetoed?
 *  what does vetoing the SetWeight leave behind? */
async function bedStack() {
  const s = st(); GOV = new PublicKey(s.governance_module); INC = new PublicKey(s.incentives_module);
  const mani = readManifest(`${REPO}/lean-devnet/f55ecf6/manifest-v8-devnet.json`);
  if (!String(mani.cluster).startsWith("devnet")) throw new Error("not a devnet manifest");
  const INSM = new PublicKey(mani.insuranceModule), PV = new PublicKey(mani.ammVault.vault.program), VAULT = new PublicKey(mani.ammVault.vault.state), INSP = new PublicKey(mani.markets.BTC.insPool), ETHINS = new PublicKey(mani.markets.ETH.insPool);
  say(`=== STACK tag ${TAG}: SetTargetWeight applied onto a pending AddTarget (epoch ${L} slots)`);
  await fundWallets();
  const rl = await mkRealm("g3", false), cfgKp = key("cfg3"), CFG = cfgKp.publicKey, res: any = { cfg: CFG };
  const genesis = [{ kind: 1 as const, targetKey: INSP, receiptProgram: INSM, weight: 5_000n }];
  const R = { cfg: await rent(INC_CFG_SIZE), target: await rent(INC_TARGET_SIZE), applied: await rent(INC_APPLIED_SIZE) };
  if (!(await acct(conn, CFG))) {
    await land("g3: AllocRecord genesis target", funder, incAllocGenesisTargets(INC, { payer: O, cfg: CFG, targets: genesis, lamports: BigInt(R.target) }));
    await land("g3: SetAuthority + InitIncentives (maxTargets 2)", funder, [createSetAuthorityInstruction(rl.mint, O, AuthorityType.MintTokens, deriveIncMintAuthority(INC, CFG)),
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: CFG, lamports: R.cfg, space: INC_CFG_SIZE, programId: INC }),
      incInitIncentives(INC, { cfg: CFG, mint: rl.mint, initEpochMint: 10_000_000n, rampStep: 0n, terminalEpochMint: 10_000_000n, epochLenSlots: L, activationDelayEpochs: 1n, maxTargets: 2n, govProgram: GOV, govRealm: rl.realm, genesisTargets: genesis })], [cfgKp]);
  }
  const c0 = parseIncentiveConfig((await acct(conn, CFG))!), G = c0.genesisSlot, E = (e: bigint) => incEpochSlots(c0, e);
  const X = deriveIncTarget(INC, CFG, VAULT), tgt = async () => { const b = (await acct(conn, X))!; return { magic: b.readUInt32LE(0), t: b.readUInt32LE(0) ? parseIncentiveTarget(b) : null }; };
  const a = ((await slotNow()) - G) / L + 1n; await until(E(a).start + 2n);
  const yes: V[] = ["v500", "v1a"];
  const [Pa, Pw] = await Promise.all([propose(rl, "Pa AddTarget vault 3000", { actionKind: 0, targetKind: 0, newValue: 3000n, targetKey: VAULT, receiptProgram: PV }, yes, true),
    propose(rl, "Pw SetTargetWeight (the vault record) 4000", { actionKind: 1, targetKind: 0, newValue: 4000n, targetKey: X, receiptProgram: PV }, yes, true)]);
  const appl = (p: PublicKey, target: PublicKey, allocTarget?: PublicKey) => [incAllocRecord(INC, { payer: O, kind: INC_RECORD.Applied, record: deriveIncApplied(INC, CFG, p), cfg: CFG, key2: p.toBuffer(), lamports: BigInt(R.applied) }),
    ...(allocTarget ? [incAllocRecord(INC, { payer: O, kind: INC_RECORD.Target, record: deriveIncTarget(INC, CFG, allocTarget), cfg: CFG, key2: allocTarget.toBuffer(), lamports: BigInt(R.target) })] : []), incApplyGovProposal(INC, { cfg: CFG, prop: p, target })];
  await land("apply Pa (AddTarget, creates the record)", funder, appl(Pa.key, X, VAULT));
  const t1 = (await tgt()).t!, pa = await prop(Pa.key), pw = await prop(Pw.key);
  await land("apply Pw (SetTargetWeight onto the still-pending AddTarget record)", funder, appl(Pw.key, X));
  const t2 = (await tgt()).t!, c1 = parseIncentiveConfig((await acct(conn, CFG))!);
  ck.ok(t1.pendingPropId === pa.proposalId && t2.pendingPropId === pw.proposalId && t2.pendingWeight === 4000n && t2.activeWeight === 0n && c1.targetCount === 2n,
    `after both applies: pending 3000 (Pa #${pa.proposalId}) was OVERWRITTEN by 4000 (Pw #${pw.proposalId}); active ${t2.activeWeight}; targetCount ${c1.targetCount}`);
  const [Va, Vw] = await Promise.all([propose(rl, "Va veto Pa", { veto: Pa.key }, ["v500", "v1a", "v1b"], false), propose(rl, "Vw veto Pw", { veto: Pw.key }, ["v500", "v1a", "v1b"], false)]);
  await land("VetoProposal Va", stranger(), [vetoIx(rl, Va.key, Pa.key)]);
  res.vetoAdd = (await refuse("VetoPendingActivation Pa (AddTarget) after a SetWeight overwrote its pending: pendingPropId is Pw's", stranger(), [incVetoPendingActivation(INC, { cfg: CFG, origProp: Pa.key, prop: pa })], [], 800)).sig;
  const lw = await land("VetoProposal Vw + VetoPendingActivation Pw", stranger(), [vetoIx(rl, Vw.key, Pw.key), incVetoPendingActivation(INC, { cfg: CFG, origProp: Pw.key, prop: pw })]);
  const t3 = await tgt(), c2 = parseIncentiveConfig((await acct(conn, CFG))!);
  ck.ok(t3.magic !== 0 && t3.t!.activeWeight === 0n && t3.t!.pendingWeight === 0n && c2.targetCount === 2n,
    `after BOTH vetoes landed in governance: the vault target is still a LIVE record (magic set) with active 0 / pending 0 and holds a slot: targetCount ${c2.targetCount} = maxTargets ${c2.maxTargets} [${lw.sig}]`);
  res.vetoWeight = lw.sig;
  await until(E(a + 1n).start + 2n);
  const t4 = (await tgt()).t!;
  ck.ok(incEffValue(t4.activeWeight, t4.pendingWeight, t4.pendingActivateEpoch, a + 1n) === 0n, `epoch ${a + 1n}: the vault target's weight is 0 (neither 3000 nor 4000 activated) - but the slot is used and no instruction removes a target`);
  const Pn = await propose(rl, "Pn AddTarget ETH insurance pool 1000 (no room left)", { actionKind: 0, targetKind: 1, newValue: 1000n, targetKey: ETHINS, receiptProgram: INSM }, yes, true);
  res.full = (await refuse("ApplyGovProposal Pn: the weight-0 leftover target fills maxTargets 2", funder, appl(Pn.key, deriveIncTarget(INC, CFG, ETHINS), ETHINS), [], 815)).sig;
  const s2 = st(); s2.stack = res; save(s2);
}

// ================================================================== fixtures for the unit tests
function fixtures() {
  const rows = fs.readFileSync(CAP, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const s = st(), pick: Record<string, unknown> = { governance: s.governance_module, incentives: s.incentives_module, accounts: {}, txs: {} };
  for (const r of rows) { if (r.kind === "account") (pick.accounts as any)[r.name] = r; else (pick.txs as any)[r.name] = { sig: r.sig, slot: r.slot, ixs: r.ixs }; }
  fs.writeFileSync(`${REPO}/tests/lean/fixtures/gov-veto-8b17ebc.json`, JSON.stringify(pick, null, 1) + "\n");
  say(`wrote tests/lean/fixtures/gov-veto-8b17ebc.json: ${Object.keys(pick.accounts as object).length} accounts, ${Object.keys(pick.txs as object).length} txs`);
}

(async () => {
  await assertCluster(conn, "devnet");
  const phase = process.argv[2];
  if (phase === "deploy") await deploy();
  else if (phase === "gov") await bedGov();
  else if (phase === "inc") await bedInc();
  else if (phase === "stack") await bedStack();
  else if (phase === "fixtures") fixtures();
  else throw new Error("phase: deploy | gov | inc | fixtures");
  say(`\n=== ${phase}: ${ck.pass} ok, ${ck.fails.length} failed${ck.fails.length ? `\n  ${ck.fails.join("\n  ")}` : ""}${ck.notes.length ? `\n  notes:\n  ${ck.notes.join("\n  ")}` : ""}`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { say(`FATAL ${maskSecrets(String((e as Error)?.stack ?? e))}`); process.exit(2); });
