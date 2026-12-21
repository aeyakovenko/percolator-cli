/** DEVNET ONLY. GovernanceModule smoke for percolator-lean 9164c2e (governance_module.so 26,704 B 327b50f7: Ops 5 / 10
 *  compiled from the #128 DSL) vs the CONTROL 461d829 ELF (24,912 B 3fafe120). Ported from the gov phase of
 *  scripts/_gov-veto-devnet.ts, extended with the vector list of proof-ledger/REVIEW-6077f2b.md §1. The SAME script runs on
 *  each program id; every attempted tx is sent WITHOUT preflight and recorded with its full InstructionError; rejects record
 *  whether the watched accounts' bytes stayed unchanged, successes record which bytes changed + the parsed fields.
 *  Env: GOV_LABEL (new | ctl), GOV_PROGRAM (id), GOV_SHA (expected code sha256), GOV_LEN, GOV_FUNDER (key file), GOV_OUT,
 *  SOLANA_RPC_URL (devnet). Stakes per realm: v500 500, v1a 1, v1b 1, v498 498 (supply 1000), vote coin 0 decimals. */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, LAMPORTS_PER_SOL, type AccountMeta } from "@solana/web3.js";
import { createMint, createAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import {
  assertCluster, maskSecrets, TOKEN_PROGRAM_ID, GOV_PROP_SIZE, GOV_REALM_SIZE, GOV_ESCROW_SIZE, GOV_VOTE_SIZE, GOV_ACTION,
  deriveGovEscrowAuthority, deriveGovVoteRecord, govInitRealm, govLockVoteCoins, govUnlockVoteCoins, govCreateProposal, govCreateVetoProposal,
  govCastVote, govFinalizeProposal, govAllocVoteRecord, govCloseVoteEscrow, govCloseVoteRecord, govCloseProposal, govVetoProposal, parseGovProposal,
  type GovProposalArgs,
} from "../../../src/lean/index.js";
import { loadKp, makeConn, sendTx, sendNoPreflight, acct, sleep, programCodeHash } from "../../../scripts/_lean-lib.js";

const LABEL = process.env.GOV_LABEL!, GOV = new PublicKey(process.env.GOV_PROGRAM!), SHA = process.env.GOV_SHA!, OUT = process.env.GOV_OUT!, FUNDER = process.env.GOV_FUNDER!;
if (/\/\.config\/solana\/id\.json$/.test(FUNDER)) throw new Error("refusing id.json");
const funder = loadKp(FUNDER), O = funder.publicKey, conn = makeConn(process.env.SOLANA_RPC_URL!);
const PERIOD = BigInt(process.env.GOV_PERIOD ?? "100");
const ROWS = `${OUT}/rows-gov-${LABEL}.json`, rows: any[] = [];
const save = () => fs.writeFileSync(ROWS, JSON.stringify(rows, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n");
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${maskSecrets(l)}`);
let pass = 0, fail = 0;
function outcome(err: string | null): { tag: string; ix: number | null } {
  if (!err) return { tag: "OK", ix: null };
  const ie = JSON.parse(err)?.InstructionError; if (!ie) return { tag: err, ix: null };
  const v = ie[1]; return { tag: typeof v === "string" ? v : "Custom" in v ? `Custom:${v.Custom}` : JSON.stringify(v), ix: ie[0] };
}
function diffRanges(a: Buffer | null, b: Buffer | null): string {
  if (!a || !b) return `${a ? a.length : "none"} -> ${b ? b.length : "none"}`;
  if (a.length !== b.length) return `len ${a.length} -> ${b.length}`;
  const rs: [number, number][] = [];
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { const l = rs[rs.length - 1]; if (l && l[1] === i - 1) l[1] = i; else rs.push([i, i]); }
  return rs.length ? rs.map(([x, y]) => (x === y ? `${x}` : `${x}..${y}`)).join(",") : "none";
}
const propFields = (b: Buffer | null) => { try { const p = parseGovProposal(b!); return `passed ${p.passed} kind ${p.actionKind} yes ${p.yesVotes} snap ${p.snapshotSupply}`; } catch { return b ? `len ${b.length}` : "none"; } };
/** send without preflight; expect = tag list ("OK", "Custom:n", builtin name); `watch` = accounts whose bytes are compared */
async function attempt(id: string, what: string, expect: string | string[], ixs: TransactionInstruction[], signers: Keypair[] = [], watch: PublicKey[] = []) {
  await assertCluster(conn, "devnet");
  const before = await Promise.all(watch.map((k) => acct(conn, k)));
  const r = await sendNoPreflight(conn, funder, ixs, signers, 400_000);
  const after = await Promise.all(watch.map((k) => acct(conn, k)));
  const o = outcome(r.err), exp = Array.isArray(expect) ? expect : [expect];
  const diffs = watch.map((k, i) => diffRanges(before[i], after[i]));
  const unchanged = diffs.every((d) => d === "none");
  const fields = after.map((b) => propFields(b));
  const ok = exp.includes(o.tag) && (o.tag === "OK" || unchanged);
  ok ? pass++ : fail++;
  rows.push({ id, ok, what, expect: exp, tag: o.tag, ix: o.ix, sig: r.sig, diffs, unchanged, fields }); save();
  say(`${ok ? "PASS" : "FAIL"} ${id}: ${what} | expect ${exp.join("|")} | actual ${o.tag}${o.ix !== null ? ` (ix#${o.ix})` : ""} | ${o.tag === "OK" ? `diff ${diffs.join(" / ")} ; ${fields.join(" / ")}` : unchanged ? "unchanged" : `CHANGED ${diffs.join(" / ")}`} | ${r.sig}`);
  return { ...r, tag: o.tag };
}
const info = (id: string, what: string) => { rows.push({ id, ok: null, what }); save(); say(`info ${id}: ${what}`); };
const m = (k: PublicKey, w: boolean, s = false): AccountMeta => ({ pubkey: k, isWritable: w, isSigner: s });
const gix = (keys: AccountMeta[], data: number[] | Buffer) => new TransactionInstruction({ programId: GOV, keys, data: Buffer.from(data) });
const rent = (n: number) => conn.getMinimumBalanceForRentExemption(n);
const slotNow = async () => BigInt(await conn.getSlot("confirmed"));
async function until(s: bigint) { for (;;) { const c = await slotNow(); if (c >= s) return c; await sleep(Math.min(5_000, Number(s - c) * 350 + 150)); } }
const prop = async (k: PublicKey) => parseGovProposal((await acct(conn, k))!);
/** an account of `space` bytes, all zero, owned by `owner` */
async function zeroAcc(space: number, owner: PublicKey) { const k = Keypair.generate(); await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await rent(space), space, programId: owner })], [k]); return k.publicKey; }

const VOTERS = { v500: 500n, v1a: 1n, v1b: 1n, v498: 498n } as const;
type V = keyof typeof VOTERS;
const voter: Record<V, Keypair> = { v500: Keypair.generate(), v1a: Keypair.generate(), v1b: Keypair.generate(), v498: Keypair.generate() };
interface Realm { name: string; realm: PublicKey; mint: PublicKey; vault: PublicKey; esc: Partial<Record<V | "funder", PublicKey>>; tok: Partial<Record<V | "funder", PublicKey>> }
async function mkRealm(name: string, stakes: boolean, freeze = false, period = PERIOD): Promise<Realm> {
  const mint = await createMint(conn, funder, O, freeze ? O : null, 0, Keypair.generate(), { commitment: "confirmed" });
  const rl: Realm = { name, realm: PublicKey.default, mint, vault: PublicKey.default, esc: {}, tok: {} };
  rl.tok.funder = await createAccount(conn, funder, mint, O, Keypair.generate(), { commitment: "confirmed" });
  if (stakes) for (const v of Object.keys(VOTERS) as V[]) { rl.tok[v] = await createAccount(conn, funder, mint, voter[v].publicKey, Keypair.generate(), { commitment: "confirmed" }); await mintTo(conn, funder, mint, rl.tok[v]!, funder, VOTERS[v], [], { commitment: "confirmed" }); }
  const rk = Keypair.generate(); rl.realm = rk.publicKey;
  rl.vault = await createAccount(conn, funder, mint, deriveGovEscrowAuthority(GOV, rl.realm), Keypair.generate(), { commitment: "confirmed" });
  const r = await attempt(`0.S.${name}`, `InitGovRealm ${name} (votingPeriodSlots ${period})`, "OK",
    [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rl.realm, lamports: await rent(GOV_REALM_SIZE), space: GOV_REALM_SIZE, programId: GOV }), govInitRealm(GOV, { realm: rl.realm, mint, escrowVault: rl.vault, votingPeriodSlots: period })], [rk], []);
  if (r.tag !== "OK") throw new Error(`realm ${name} init failed`);
  if (stakes) for (const v of Object.keys(VOTERS) as V[]) {
    const e = Keypair.generate(); rl.esc[v] = e.publicKey;
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: e.publicKey, lamports: await rent(GOV_ESCROW_SIZE), space: GOV_ESCROW_SIZE, programId: GOV }),
      govLockVoteCoins(GOV, { realm: rl.realm, escrow: e.publicKey, voter: voter[v].publicKey, voterToken: rl.tok[v]!, mint, escrowVault: rl.vault, amount: VOTERS[v], escrowSigns: true })], [e, voter[v]]);
  }
  info(`realm.${name}`, `realm ${rl.realm.toBase58()} mint ${mint.toBase58()} vault ${rl.vault.toBase58()}${stakes ? " stakes 500/1/1/498 locked" : ""}`);
  return rl;
}
const junk = Keypair.generate().publicKey;
const A = (v: bigint): GovProposalArgs => ({ actionKind: GOV_ACTION.SetMintRateBps, targetKind: 0, newValue: v, targetKey: junk, receiptProgram: junk });
/** create + alloc vote records (one tx), votes (+ finalize) (second tx) */
async function propose(rl: Realm, name: string, a: GovProposalArgs | { veto: PublicKey }, voters: V[], finalize: boolean) {
  const kp = Keypair.generate(), K = kp.publicKey, lam = BigInt(await rent(GOV_VOTE_SIZE));
  const create = "veto" in a ? govCreateVetoProposal(GOV, { realm: rl.realm, prop: K, mint: rl.mint, origProp: a.veto }) : govCreateProposal(GOV, { realm: rl.realm, prop: K, mint: rl.mint, ...a });
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: K, lamports: await rent(GOV_PROP_SIZE), space: GOV_PROP_SIZE, programId: GOV }), create,
    ...voters.map((v) => govAllocVoteRecord(GOV, { payer: O, prop: K, voter: voter[v].publicKey, lamports: lam }))], [kp]);
  if (voters.length || finalize) await sendTx(conn, funder, [...voters.map((v) => govCastVote(GOV, { prop: K, escrow: rl.esc[v]!, voter: voter[v].publicKey })), ...(finalize ? [govFinalizeProposal(GOV, { prop: K, realm: rl.realm, mint: rl.mint })] : [])], voters.map((v) => voter[v]));
  const p = await prop(K);
  info(`prop.${name}`, `${name} ${K.toBase58()} kind ${p.actionKind} yes ${p.yesVotes}/${p.snapshotSupply} passed ${p.passed} end ${p.votingEndSlot}`);
  return { key: K, kp };
}

(async () => {
  await assertCluster(conn, "devnet");
  say(`GOV SMOKE ${LABEL}: program ${GOV.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL), period ${PERIOD}`);
  const ph = await programCodeHash(conn, GOV, Number(process.env.GOV_LEN));
  if (ph?.sha256 !== SHA) throw new Error(`code sha ${ph?.sha256} != ${SHA}`);
  info("S0.code", `on-chain code sha256 ${ph.sha256} (rest zero ${ph.restZero}, authority ${ph.authority})`);
  // voters need no SOL (the funder pays every fee and every rent)
  const g1 = await mkRealm("g1", true), g2 = await mkRealm("g2", true);
  // wrong-kind accounts
  const SYS144 = await zeroAcc(144, SystemProgram.programId), SYS88 = await zeroAcc(88, SystemProgram.programId);
  const Z143 = await zeroAcc(143, GOV), Z144 = await zeroAcc(144, GOV), Z145 = await zeroAcc(145, GOV), Z87 = await zeroAcc(87, GOV), Z88 = await zeroAcc(88, GOV), Z89 = await zeroAcc(89, GOV);
  const M81 = await zeroAcc(81, SystemProgram.programId);
  info("aux", `SYS144 ${SYS144.toBase58()} SYS88 ${SYS88.toBase58()} Z143/144/145 ${Z143.toBase58()}/${Z144.toBase58()}/${Z145.toBase58()} Z87/88/89 ${Z87.toBase58()}/${Z88.toBase58()}/${Z89.toBase58()} M81 ${M81.toBase58()}`);

  // ============================================================ Op 5 FinalizeProposal [prop W, realm, mint]
  const P_ok = await propose(g1, "P_ok (501)", A(5000n), ["v500", "v1a"], false);
  const P_500 = await propose(g1, "P_500 (500 = floor)", A(4000n), ["v500"], false);
  const P_v = await propose(g1, "P_v (veto of P_ok, no votes)", { veto: P_ok.key }, [], false);
  const P_g2 = await propose(g2, "P_g2 (g2, 998)", A(3000n), ["v500", "v498"], false);
  const F = (p: PublicKey, r: PublicKey, mi: PublicKey, pw = true) => gix([m(p, pw), m(r, false), m(mi, false)], [5]);
  const W1 = [P_ok.key];
  await attempt("5.R.two-accounts", "Op 5 with 2 accounts [prop, realm]", "NotEnoughAccountKeys", [gix([m(P_ok.key, true), m(g1.realm, false)], [5])], [], W1);
  await attempt("5.R.mint-is-prop", "Op 5 mint = prop", "Custom:700", [gix([m(P_ok.key, true), m(g1.realm, false), m(P_ok.key, true)], [5])], [], W1);
  await attempt("5.R.prop-ro", "Op 5 prop read-only", "InvalidAccountData", [F(P_ok.key, g1.realm, g1.mint, false)], [], W1);
  await attempt("5.R.prop-foreign-owner", "Op 5 prop = 144 B system-owned", "IllegalOwner", [F(SYS144, g1.realm, g1.mint)], [], [SYS144]);
  await attempt("5.R.prop-143", "Op 5 prop = 143 B zeroed pid-owned (undersize)", "InvalidAccountData", [F(Z143, g1.realm, g1.mint)], [], [Z143]);
  await attempt("5.R.prop-magic0", "Op 5 prop = 144 B zeroed pid-owned (DEAD / no magic)", "Custom:701", [F(Z144, g1.realm, g1.mint)], [], [Z144]);
  await attempt("5.R.prop-is-escrow", "Op 5 prop = a VoteEscrow (88 B, undersize)", "InvalidAccountData", [F(g1.esc.v1b!, g1.realm, g1.mint)], [], [g1.esc.v1b!]);
  await attempt("5.R.realm-foreign-owner", "Op 5 realm = 88 B system-owned", "IllegalOwner", [F(P_ok.key, SYS88, g1.mint)], [], W1);
  await attempt("5.R.realm-87", "Op 5 realm = 87 B pid-owned", "InvalidAccountData", [F(P_ok.key, Z87, g1.mint)], [], W1);
  await attempt("5.R.realm-magic0", "Op 5 realm = 88 B zeroed pid-owned", "Custom:701", [F(P_ok.key, Z88, g1.mint)], [], W1);
  await attempt("5.R.mint-81", "Op 5 mint = an 81 B account", "Custom:703", [F(P_ok.key, g1.realm, M81)], [], W1);
  await attempt("5.R.realm-mismatch", "Op 5 prop.realm != realm (g2 realm + g2 mint)", "Custom:702", [F(P_ok.key, g2.realm, g2.mint)], [], W1);
  await attempt("5.R.mint-mismatch", "Op 5 realm.mint != mint (g1 realm + g2 mint)", "Custom:703", [F(P_ok.key, g1.realm, g2.mint)], [], W1);
  await attempt("5.R.kind3", "Op 5 of a veto proposal (actionKind 3)", "Custom:709", [F(P_v.key, g1.realm, g1.mint)], [], [P_v.key]);
  await attempt("5.R.floor", "Op 5 with yes 500 = floor(1000/2)", "Custom:706", [F(P_500.key, g1.realm, g1.mint)], [], [P_500.key]);
  // DIFFER class (expected: control InvalidAccountData, new 701)
  await attempt("5.D.prop-145", "Op 5 prop = 145 B zeroed pid-owned (OVERSIZE)", ["InvalidAccountData", "Custom:701"], [F(Z145, g1.realm, g1.mint)], [], [Z145]);
  await attempt("5.D.realm-is-prop", "Op 5 realm slot = a proposal (144 B, PROP magic)", ["InvalidAccountData", "Custom:701"], [F(P_ok.key, P_500.key, g1.mint)], [], [P_ok.key, P_500.key]);
  await attempt("5.D.realm-89", "Op 5 realm = 89 B zeroed pid-owned (OVERSIZE)", ["InvalidAccountData", "Custom:701"], [F(P_ok.key, Z89, g1.mint)], [], W1);
  // multi-fault precedence pairs
  await attempt("5.MF.ro-and-foreign", "Op 5 prop read-only AND system-owned", ["IllegalOwner", "InvalidAccountData"], [F(SYS144, g1.realm, g1.mint, false)], [], [SYS144]);
  await attempt("5.MF.foreign-and-dup", "Op 5 prop system-owned AND mint = realm (dup)", ["IllegalOwner", "Custom:700"], [gix([m(SYS144, true), m(g1.realm, false), m(g1.realm, false)], [5])], [], [SYS144]);
  await attempt("5.MF.mint81-and-realm", "Op 5 mint 81 B AND prop.realm != realm", ["Custom:702", "Custom:703"], [F(P_ok.key, g2.realm, M81)], [], W1);
  // success, then the replay
  await attempt("5.S", "Op 5 FinalizeProposal P_ok (501 = floor+1)", "OK", [F(P_ok.key, g1.realm, g1.mint)], [], W1);
  await attempt("5.R.passed1", "Op 5 again on the passed P_ok", "Custom:705", [F(P_ok.key, g1.realm, g1.mint)], [], W1);

  // ============================================================ Op 10 VetoProposal [vetoProp W, origProp W, realm, mint]
  const O1 = P_ok.key;   // passed 501 / 1000 -> floor 501
  const Va = await propose(g1, "Va veto O1 (501)", { veto: O1 }, ["v500", "v1a"], false);
  const Vb = await propose(g1, "Vb veto O1 (502)", { veto: O1 }, ["v500", "v1a", "v1b"], false);
  const VV = await propose(g1, "VV veto of veto Vb", { veto: Vb.key }, ["v500", "v498"], false);
  const V4 = await propose(g1, "V4 veto of not-passed P_500", { veto: P_500.key }, ["v500", "v498"], false);
  const Vg2 = await propose(g2, "Vg2 (g2 veto targeting g1 O1)", { veto: O1 }, [], false);
  const VE = (vp: PublicKey, op: PublicKey, r: PublicKey, mi: PublicKey, vpw = true, opw = true) => gix([m(vp, vpw), m(op, opw), m(r, false), m(mi, false)], [10]);
  const W2 = [Vb.key, O1];
  await attempt("10.R.three-accounts", "Op 10 with 3 accounts", "NotEnoughAccountKeys", [gix([m(Vb.key, true), m(O1, true), m(g1.realm, false)], [10])], [], W2);
  await attempt("10.R.vp-is-op", "Op 10 vetoProp = origProp", "Custom:700", [VE(O1, O1, g1.realm, g1.mint)], [], [O1]);
  await attempt("10.R.vp-ro", "Op 10 vetoProp read-only", "InvalidAccountData", [VE(Vb.key, O1, g1.realm, g1.mint, false)], [], W2);
  await attempt("10.R.op-ro", "Op 10 origProp read-only", "InvalidAccountData", [VE(Vb.key, O1, g1.realm, g1.mint, true, false)], [], W2);
  await attempt("10.R.vp-foreign", "Op 10 vetoProp = 144 B system-owned", "IllegalOwner", [VE(SYS144, O1, g1.realm, g1.mint)], [], [SYS144, O1]);
  await attempt("10.R.op-foreign", "Op 10 origProp = 144 B system-owned", "IllegalOwner", [VE(Vb.key, SYS144, g1.realm, g1.mint)], [], [Vb.key, SYS144]);
  await attempt("10.R.vp-143", "Op 10 vetoProp = 143 B pid-owned", "InvalidAccountData", [VE(Z143, O1, g1.realm, g1.mint)], [], [Z143, O1]);
  await attempt("10.R.op-143", "Op 10 origProp = 143 B pid-owned", "InvalidAccountData", [VE(Vb.key, Z143, g1.realm, g1.mint)], [], [Vb.key, Z143]);
  await attempt("10.R.vp-magic0", "Op 10 vetoProp = 144 B zeroed pid-owned", "Custom:701", [VE(Z144, O1, g1.realm, g1.mint)], [], [Z144, O1]);
  await attempt("10.R.op-magic0", "Op 10 origProp = 144 B zeroed pid-owned", "Custom:701", [VE(Vb.key, Z144, g1.realm, g1.mint)], [], [Vb.key, Z144]);
  await attempt("10.R.realm-foreign", "Op 10 realm = 88 B system-owned", "IllegalOwner", [VE(Vb.key, O1, SYS88, g1.mint)], [], W2);
  await attempt("10.R.realm-87", "Op 10 realm = 87 B pid-owned", "InvalidAccountData", [VE(Vb.key, O1, Z87, g1.mint)], [], W2);
  await attempt("10.R.realm-magic0", "Op 10 realm = 88 B zeroed pid-owned", "Custom:701", [VE(Vb.key, O1, Z88, g1.mint)], [], W2);
  await attempt("10.R.mint-81", "Op 10 mint = 81 B", "Custom:703", [VE(Vb.key, O1, g1.realm, M81)], [], W2);
  await attempt("10.R.mint-mismatch", "Op 10 realm.mint != mint", "Custom:703", [VE(Vb.key, O1, g1.realm, g2.mint)], [], W2);
  await attempt("10.R.vp-realm", "Op 10 vp.realm != realm (a g2 veto proposal targeting O1)", "Custom:702", [VE(Vg2.key, O1, g1.realm, g1.mint)], [], [Vg2.key, O1]);
  await attempt("10.R.op-realm", "Op 10 op.realm != realm (orig = a g2 proposal)", "Custom:702", [VE(Vb.key, P_g2.key, g1.realm, g1.mint)], [], [Vb.key, P_g2.key]);
  await attempt("10.R.target", "Op 10 targetKey != origProp (Vb with P_500)", "Custom:709", [VE(Vb.key, P_500.key, g1.realm, g1.mint)], [], [Vb.key, P_500.key]);
  await attempt("10.R.vp-kind", "Op 10 vp kind != 3 (ordinary P_500 as the veto of O1)", "Custom:709", [VE(P_500.key, O1, g1.realm, g1.mint)], [], [P_500.key, O1]);
  await attempt("10.R.op-kind3", "Op 10 op kind = 3 (VV vetoes the veto Vb)", "Custom:709", [VE(VV.key, Vb.key, g1.realm, g1.mint)], [], [VV.key, Vb.key]);
  await attempt("10.R.op-passed0", "Op 10 op passed 0 (V4 vs P_500)", "Custom:709", [VE(V4.key, P_500.key, g1.realm, g1.mint)], [], [V4.key, P_500.key]);
  await attempt("10.R.floor", "Op 10 Va yes 501 == floor 501", "Custom:706", [VE(Va.key, O1, g1.realm, g1.mint)], [], [Va.key, O1]);
  // DIFFER class
  await attempt("10.D.vp-145", "Op 10 vetoProp = 145 B zeroed pid-owned (OVERSIZE)", ["InvalidAccountData", "Custom:701"], [VE(Z145, O1, g1.realm, g1.mint)], [], [Z145, O1]);
  await attempt("10.D.op-145", "Op 10 origProp = 145 B zeroed pid-owned (OVERSIZE)", ["InvalidAccountData", "Custom:701"], [VE(Vb.key, Z145, g1.realm, g1.mint)], [], [Vb.key, Z145]);
  await attempt("10.D.realm-is-prop", "Op 10 realm slot = a proposal (P_500)", ["InvalidAccountData", "Custom:701"], [VE(Vb.key, O1, P_500.key, g1.mint)], [], [Vb.key, O1, P_500.key]);
  await attempt("10.D.realm-89", "Op 10 realm = 89 B zeroed pid-owned (OVERSIZE)", ["InvalidAccountData", "Custom:701"], [VE(Vb.key, O1, Z89, g1.mint)], [], W2);
  // success + after
  await attempt("10.S", "Op 10 Vb (502 > 501) lands: vp passed 1, op passed 2", "OK", [VE(Vb.key, O1, g1.realm, g1.mint)], [], W2);
  await attempt("10.R.replay", "Op 10 Vb again (vp passed 1)", "Custom:705", [VE(Vb.key, O1, g1.realm, g1.mint)], [], W2);
  await attempt("10.R.op-passed2", "Op 10 Va after O1 is vetoed (op passed 2)", "Custom:709", [VE(Va.key, O1, g1.realm, g1.mint)], [], [Va.key, O1]);
  await attempt("5.R.passed2", "Op 5 on the vetoed original O1 (passed 2)", "Custom:705", [F(O1, g1.realm, g1.mint)], [], [O1]);
  await attempt("5.R.landed-veto", "Op 5 on the landed veto Vb", "Custom:709", [F(Vb.key, g1.realm, g1.mint)], [], [Vb.key]);
  // unanimous original: 999 refused, 1000 lands
  const O2 = await propose(g1, "O2 unanimous (1000)", A(2000n), ["v500", "v1a", "v1b", "v498"], true);
  const Vd = await propose(g1, "Vd veto O2 (999)", { veto: O2.key }, ["v500", "v1a", "v498"], false);
  const Ve = await propose(g1, "Ve veto O2 (1000)", { veto: O2.key }, ["v500", "v1a", "v1b", "v498"], false);
  await attempt("10.R.unanimous-999", "Op 10 Vd 999 == min(origYes 1000, sup-1)", "Custom:706", [VE(Vd.key, O2.key, g1.realm, g1.mint)], [], [Vd.key, O2.key]);
  await attempt("10.S.unanimous-1000", "Op 10 Ve 1000 lands on the unanimous O2", "OK", [VE(Ve.key, O2.key, g1.realm, g1.mint)], [], [Ve.key, O2.key]);
  // late targets (window checks run last)
  const O3 = await propose(g1, "O3 (501, passed)", A(1500n), ["v500", "v1a"], true);
  const Vlate = await propose(g1, "Vlate veto O3 (998)", { veto: O3.key }, ["v500", "v498"], false);

  // ============================================================ live supply > snapshot (g2): 998 yes, then +1000 coins minted
  const P2_live = await propose(g2, "P2_live (998 of 1000)", A(1000n), ["v500", "v498"], false);
  await mintTo(conn, funder, g2.mint, g2.tok.funder!, funder, 1000n, [], { commitment: "confirmed" });
  await attempt("5.R.live-gt-snapshot", "Op 5 P2_live 998 yes; live supply 2000 > snapshot 1000 -> bar 1000", "Custom:706", [F(P2_live.key, g2.realm, g2.mint)], [], [P2_live.key]);

  // ============================================================ Ops 0-4 / 6-9 control equality (g2 + extra realms)
  { const mint = await createMint(conn, funder, O, null, 0, Keypair.generate(), { commitment: "confirmed" }), rk = Keypair.generate(), vault = await createAccount(conn, funder, mint, deriveGovEscrowAuthority(GOV, rk.publicKey), Keypair.generate(), { commitment: "confirmed" });
    await attempt("0.R.period0", "InitGovRealm votingPeriodSlots 0", "Custom:709", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rk.publicKey, lamports: await rent(GOV_REALM_SIZE), space: GOV_REALM_SIZE, programId: GOV }), govInitRealm(GOV, { realm: rk.publicKey, mint, escrowVault: vault, votingPeriodSlots: 0n })], [rk]); }
  { const mint = await createMint(conn, funder, O, O, 0, Keypair.generate(), { commitment: "confirmed" }), rk = Keypair.generate(), vault = await createAccount(conn, funder, mint, deriveGovEscrowAuthority(GOV, rk.publicKey), Keypair.generate(), { commitment: "confirmed" });
    await attempt("0.R.freeze-mint", "InitGovRealm with a mint that has a freeze authority", "Custom:703", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rk.publicKey, lamports: await rent(GOV_REALM_SIZE), space: GOV_REALM_SIZE, programId: GOV }), govInitRealm(GOV, { realm: rk.publicKey, mint, escrowVault: vault, votingPeriodSlots: PERIOD })], [rk]); }
  // Op 1 LockVoteCoins
  const fe = Keypair.generate(); g2.esc.funder = fe.publicKey;
  await attempt("1.S.fresh", "LockVoteCoins: the funder locks 5 into a fresh escrow (escrow signs)", "OK", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: fe.publicKey, lamports: await rent(GOV_ESCROW_SIZE), space: GOV_ESCROW_SIZE, programId: GOV }),
    govLockVoteCoins(GOV, { realm: g2.realm, escrow: fe.publicKey, voter: O, voterToken: g2.tok.funder!, mint: g2.mint, escrowVault: g2.vault, amount: 5n, escrowSigns: true })], [fe], [g2.vault]);
  await attempt("1.S.topup", "LockVoteCoins: top-up 3 (escrow does not sign)", "OK", [govLockVoteCoins(GOV, { realm: g2.realm, escrow: fe.publicKey, voter: O, voterToken: g2.tok.funder!, mint: g2.mint, escrowVault: g2.vault, amount: 3n })], [], [fe.publicKey]);
  { const e2 = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: e2.publicKey, lamports: await rent(GOV_ESCROW_SIZE), space: GOV_ESCROW_SIZE, programId: GOV })], [e2]);   // created in its OWN tx, so e2 is not a signer of the next one
    await attempt("1.R.fresh-unsigned", "LockVoteCoins into a fresh (zeroed, pid-owned) escrow that does not sign", "MissingRequiredSignature", [
      gix([m(g2.realm, false), m(e2.publicKey, true), m(O, false, true), m(g2.tok.funder!, true), m(g2.mint, false), m(g2.vault, true), m(TOKEN_PROGRAM_ID, false)], Buffer.concat([Buffer.from([1]), Buffer.from(new BigUint64Array([1n]).buffer)]))], [], [e2.publicKey]); }
  await attempt("1.R.others-escrow", "LockVoteCoins: the funder locks into v1a's escrow", "Custom:711", [govLockVoteCoins(GOV, { realm: g2.realm, escrow: g2.esc.v1a!, voter: O, voterToken: g2.tok.funder!, mint: g2.mint, escrowVault: g2.vault, amount: 1n })], [], [g2.esc.v1a!]);
  await attempt("1.R.amount0", "LockVoteCoins amount 0", "Custom:709", [govLockVoteCoins(GOV, { realm: g2.realm, escrow: fe.publicKey, voter: O, voterToken: g2.tok.funder!, mint: g2.mint, escrowVault: g2.vault, amount: 0n })], [], [fe.publicKey]);
  // Op 2 UnlockVoteCoins
  const U = (a: { escrow: PublicKey; owner: PublicKey; ownerToken: PublicKey; amount: bigint }) => govUnlockVoteCoins(GOV, { realm: g2.realm, mint: g2.mint, escrowVault: g2.vault, ...a });
  await attempt("2.S", "UnlockVoteCoins: the funder unlocks 1 (never voted)", "OK", [U({ escrow: fe.publicKey, owner: O, ownerToken: g2.tok.funder!, amount: 1n })], [], [fe.publicKey]);
  { const ix = U({ escrow: g2.esc.v1a!, owner: voter.v1a.publicKey, ownerToken: g2.tok.v1a!, amount: 1n }); ix.keys[2] = m(voter.v1a.publicKey, false, false);
    await attempt("2.R.unsigned", "UnlockVoteCoins: v1a's own escrow, owner key not signing", "MissingRequiredSignature", [ix], [], [g2.esc.v1a!]); }
  await attempt("2.R.non-owner", "UnlockVoteCoins: v1a signs for the funder's escrow", "Custom:711", [U({ escrow: fe.publicKey, owner: voter.v1a.publicKey, ownerToken: g2.tok.v1a!, amount: 1n })], [voter.v1a], [fe.publicKey]);
  await attempt("2.R.locked", "UnlockVoteCoins: v500 after voting (locked until votingEnd)", "Custom:712", [U({ escrow: g2.esc.v500!, owner: voter.v500.publicKey, ownerToken: g2.tok.v500!, amount: 1n })], [voter.v500], [g2.esc.v500!]);
  await attempt("2.R.overdraw", "UnlockVoteCoins: the funder asks 100 of 7 (5 + 3 - 1)", "Custom:713", [U({ escrow: fe.publicKey, owner: O, ownerToken: g2.tok.funder!, amount: 100n })], [], [fe.publicKey]);
  await attempt("2.R.tok-is-vault", "UnlockVoteCoins: ownerToken = the escrow vault", "Custom:700", [U({ escrow: fe.publicKey, owner: O, ownerToken: g2.vault, amount: 1n })], [], [fe.publicKey]);
  // Op 3 CreateProposal
  const p3 = Keypair.generate();
  await attempt("3.S", "CreateProposal on g2", "OK", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: p3.publicKey, lamports: await rent(GOV_PROP_SIZE), space: GOV_PROP_SIZE, programId: GOV }), govCreateProposal(GOV, { realm: g2.realm, prop: p3.publicKey, mint: g2.mint, ...A(777n) })], [p3], [g2.realm]);
  await attempt("3.R.reused", "CreateProposal again on the same proposal account", "AccountAlreadyInitialized", [govCreateProposal(GOV, { realm: g2.realm, prop: p3.publicKey, mint: g2.mint, ...A(778n) })], [p3], [p3.publicKey, g2.realm]);
  { const g0 = await mkRealm("g0-supply0", false), p0 = Keypair.generate();
    await attempt("3.R.supply0", "CreateProposal on a realm whose mint supply is 0", "Custom:709", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: p0.publicKey, lamports: await rent(GOV_PROP_SIZE), space: GOV_PROP_SIZE, programId: GOV }), govCreateProposal(GOV, { realm: g0.realm, prop: p0.publicKey, mint: g0.mint, ...A(1n) })], [p0], [g0.realm]); }
  // Op 6 AllocVoteRecord + Op 4 CastVote (on p3)
  const lam = BigInt(await rent(GOV_VOTE_SIZE));
  await attempt("6.S", "AllocVoteRecord v1b on p3", "OK", [govAllocVoteRecord(GOV, { payer: O, prop: p3.publicKey, voter: voter.v1b.publicKey, lamports: lam })], [], []);
  await sendTx(conn, funder, [govAllocVoteRecord(GOV, { payer: O, prop: p3.publicKey, voter: O, lamports: lam }), govAllocVoteRecord(GOV, { payer: O, prop: p3.publicKey, voter: voter.v1a.publicKey, lamports: lam })]);
  { const ix = govAllocVoteRecord(GOV, { payer: O, prop: p3.publicKey, voter: voter.v498.publicKey, lamports: lam }); ix.keys[1] = m(Keypair.generate().publicKey, true);
    await attempt("6.R.wrong-pda", "AllocVoteRecord with a vote-record key that is not the PDA", "Custom:708", [ix]); }
  await attempt("4.S", "CastVote v1b on p3", "OK", [govCastVote(GOV, { prop: p3.publicKey, escrow: g2.esc.v1b!, voter: voter.v1b.publicKey })], [voter.v1b], [p3.publicKey, g2.esc.v1b!]);
  await attempt("4.R.double", "CastVote v1b again", "Custom:714", [govCastVote(GOV, { prop: p3.publicKey, escrow: g2.esc.v1b!, voter: voter.v1b.publicKey })], [voter.v1b], [p3.publicKey]);
  { const ix = govCastVote(GOV, { prop: p3.publicKey, escrow: g2.esc.v1a!, voter: voter.v1a.publicKey }); ix.keys[2] = m(deriveGovVoteRecord(GOV, p3.publicKey, voter.v1b.publicKey), true);
    await attempt("4.R.wrong-record", "CastVote v1a with v1b's vote record", "Custom:708", [ix], [voter.v1a], [p3.publicKey]); }
  await attempt("2.S.empty", "UnlockVoteCoins: the funder unlocks the rest (7)", "OK", [U({ escrow: fe.publicKey, owner: O, ownerToken: g2.tok.funder!, amount: 7n })], [], [fe.publicKey]);
  await attempt("4.R.empty-escrow", "CastVote with an emptied escrow (funder)", "Custom:713", [govCastVote(GOV, { prop: p3.publicKey, escrow: fe.publicKey, voter: O })], [], [p3.publicKey]);
  // Op 7 CloseVoteEscrow
  await attempt("7.R.amount", "CloseVoteEscrow v1a's escrow (amount 1)", "Custom:713", [govCloseVoteEscrow(GOV, { escrow: g2.esc.v1a!, owner: voter.v1a.publicKey, dest: voter.v1a.publicKey })], [voter.v1a], [g2.esc.v1a!]);
  await attempt("7.R.locked", "CloseVoteEscrow v500's escrow (amount 500, locked by a vote)", ["Custom:713", "Custom:712"], [govCloseVoteEscrow(GOV, { escrow: g2.esc.v500!, owner: voter.v500.publicKey, dest: voter.v500.publicKey })], [voter.v500], [g2.esc.v500!]);
  await attempt("7.S", "CloseVoteEscrow the funder's emptied escrow", "OK", [govCloseVoteEscrow(GOV, { escrow: fe.publicKey, owner: O, dest: O })], [], []);
  // Op 8 / Op 9 inside the window
  await attempt("8.R.before-end", "CloseVoteRecord v1b on p3 before votingEnd", "Custom:709", [govCloseVoteRecord(GOV, { prop: p3.publicKey, voter: voter.v1b.publicKey, dest: O })], [voter.v1b], []);
  await attempt("9.R.in-window", "CloseProposal p3 inside its window", "Custom:709", [govCloseProposal(GOV, { prop: p3.publicKey, realm: g2.realm, dest: O })], [], [p3.publicKey]);
  await attempt("9.R.passed", "CloseProposal of the passed ordinary O3", "Custom:705", [govCloseProposal(GOV, { prop: O3.key, realm: g1.realm, dest: O })], [], [O3.key]);
  // unknown op / empty
  await attempt("11.R.badop", "op 11", "Custom:707", [gix([m(g1.realm, false)], [11])]);
  await attempt("11.R.empty", "empty instruction data", "InvalidInstructionData", [gix([m(g1.realm, false)], [])]);

  // ============================================================ late: after the windows
  const lateEnd = [await prop(Vlate.key), await prop(P_500.key), await prop(p3.publicKey)].reduce((x, p) => (p.votingEndSlot + PERIOD > x ? p.votingEndSlot + PERIOD : x), 0n);
  const voteEnd = (await prop(p3.publicKey)).votingEndSlot;
  say(`waiting for votingEnd ${voteEnd} (CastVote / CloseVoteRecord) and the last final window ${lateEnd}`);
  await until(voteEnd + 1n);
  await attempt("4.R.after-end", "CastVote v1a on p3 after votingEnd", "Custom:704", [govCastVote(GOV, { prop: p3.publicKey, escrow: g2.esc.v1a!, voter: voter.v1a.publicKey })], [voter.v1a], [p3.publicKey]);
  await attempt("8.S", "CloseVoteRecord v1b on p3 after votingEnd", "OK", [govCloseVoteRecord(GOV, { prop: p3.publicKey, voter: voter.v1b.publicKey, dest: O })], [voter.v1b], []);
  await until(lateEnd + 1n);
  await attempt("5.R.late", "Op 5 P_500 at slot >= end + period", "Custom:704", [F(P_500.key, g1.realm, g1.mint)], [], [P_500.key]);
  await attempt("10.R.late", "Op 10 Vlate (998 > 501) at slot >= vetoEnd + period", "Custom:704", [VE(Vlate.key, O3.key, g1.realm, g1.mint)], [], [Vlate.key, O3.key]);
  await attempt("9.S", "CloseProposal of the failed p3 after its window (rent -> funder)", "OK", [govCloseProposal(GOV, { prop: p3.publicKey, realm: g2.realm, dest: O })], [], []);
  say(`DONE ${LABEL}: ${pass} pass, ${fail} fail; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { say(`ABORT ${LABEL}: ${maskSecrets(String(e?.stack ?? e))}`); save(); process.exit(2); });
