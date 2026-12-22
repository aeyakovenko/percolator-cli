/** DEVNET ONLY. smoke-0406e88: Incentives Op 1 InitEpochPool on the DSL (3b766ccd, bd8bc771) vs the previous program (4fc407a4).
 *  Needs only the incentives program: the genesis targets are an insurance pool of the old devnet bed (its two 1-share receipts, hana and
 *  tom, still exist) and an unused key. cfg keys are ground so that every PDA has bump 255 (each bump try costs CU, so CU is comparable).
 *  Bed A: epoch of 1e9 slots (epoch 0 stays open). Bed B: 300-slot epochs, with SubmitReceipt and ClaimEpoch on the pool Op 1 opened.
 *  Before a step lands, every single-fault variant of it is simulated (_neg.ts). */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { MINT_SIZE, AuthorityType, TOKEN_PROGRAM_ID, createInitializeMint2Instruction, createSetAuthorityInstruction, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { HOME, loadKp, programCodeHash } from "../../scripts/_lean-lib.js";
import { LABEL, OUT, P as I, funder, O, conn, rowsFor, sendTx, acct, sleep, txCu, bal, diff } from "./_h.js";
import { neg } from "./_neg.js";
const { row, info, attempt, say, st } = rowsFor("inc");
const BED = "/home/ubuntu/percolator-cli/lean-devnet/incentives-14ab47d/state-95b-b1.json", BK = `${HOME}/.config/solana/lean-14ab47d-inc-devnet`;
const bed = JSON.parse(fs.readFileSync(BED, "utf8")).setup, users = ["hana", "tom"].map((n) => loadKp(`${BK}/b1-wallet-${n}.json`)), rcs = [bed.rcHana, bed.rcTom].map((x: string) => new PublicKey(x));
const T1KEY = Keypair.fromSeed(Buffer.alloc(32, 9)).publicKey, GOV = Keypair.fromSeed(Buffer.alloc(32, 10)).publicKey;
const INIT = 1_000_000n, RAMP = 1_000n, TERM = 2_000_000n;
const le8 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };
const cuOf = async (sig: string) => (await txCu(sig))?.progs.find((x) => x.prog === I.toBase58() && x.depth === 1)?.consumed ?? null;
const cu = async ({ sig }: { sig: string }) => ({ cu: await cuOf(sig) });
const slot = async () => BigInt(await conn.getSlot("confirmed"));
const until = async (s: bigint) => { while ((await slot()) < s) await sleep(700); };

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`INC ${LABEL}: incentives ${I.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  { const h = await programCodeHash(conn, I, Number(process.env.SMOKE_RLEN));
    row("R0.code", h?.sha256 === process.env.SMOKE_RSHA && !!h?.restZero, "on-chain incentives code sha256 == the local ELF, rest zero", process.env.SMOKE_RSHA!.slice(0, 16), `${h?.sha256?.slice(0, 16)} restZero=${h?.restZero}`); }
  const r0 = L.incReceiptView((await acct(conn, rcs[0]))!)!, r1 = L.incReceiptView((await acct(conn, rcs[1]))!)!;
  const INSM = (await conn.getAccountInfo(rcs[0], "confirmed"))!.owner, T0KEY = r0.targetKey;
  row("R0.receipts", r0.shares === 1n && r1.shares === 1n && r0.owner.equals(users[0].publicKey) && r1.owner.equals(users[1].publicKey) && r1.targetKey.equals(T0KEY), "both old receipts hold 1 share of one pool", "1 / 1", `${r0.shares} / ${r1.shares}`);

  const find = (...s: Uint8Array[]) => PublicKey.findProgramAddressSync(s, I), T = (s: string) => Buffer.from(s);
  function grind(): Keypair { for (;;) { const k = Keypair.generate(), c = k.publicKey.toBuffer(); let ok = find(T("incm"), c)[1] === 255;
    for (const r of rcs) ok = ok && find(T("incc"), c, r.toBuffer())[1] === 255;
    for (const t of [T0KEY, T1KEY]) { if (!ok) break; const [rec, b] = find(T("inct"), c, t.toBuffer()); ok = b === 255 && [0n, 1n].every((e) => find(T("incp"), rec.toBuffer(), le8(e))[1] === 255); }
    if (ok) return k; } }
  async function dist(epochLen: bigint) {
    const cfg = grind(), c = cfg.publicKey, mint = Keypair.generate();
    const targets: L.IncGenesisTarget[] = [{ kind: 1, targetKey: T0KEY, receiptProgram: INSM, weight: 6_000n }, { kind: 0, targetKey: T1KEY, receiptProgram: INSM, weight: 4_000n }];
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mint.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(MINT_SIZE), space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }),
      createInitializeMint2Instruction(mint.publicKey, 0, O, null), createSetAuthorityInstruction(mint.publicKey, O, AuthorityType.MintTokens, L.deriveIncMintAuthority(I, c)),
      ...L.incAllocGenesisTargets(I, { payer: O, cfg: c, targets, lamports: BigInt(await conn.getMinimumBalanceForRentExemption(L.INC_TARGET_SIZE)) })], [mint]);
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: c, lamports: await conn.getMinimumBalanceForRentExemption(L.INC_CFG_SIZE), space: L.INC_CFG_SIZE, programId: I }),
      L.incInitIncentives(I, { cfg: c, mint: mint.publicKey, initEpochMint: INIT, rampStep: RAMP, terminalEpochMint: TERM, epochLenSlots: epochLen, activationDelayEpochs: 1n, maxTargets: 4n, govProgram: GOV, govRealm: GOV, genesisTargets: targets })], [cfg]);
    const genesis = L.parseIncentiveConfig((await acct(conn, c))!).genesisSlot;
    info("cfg", `distributor ${c.toBase58()} epoch ${epochLen} slots`);
    return { cfg: c, mint: mint.publicKey, genesis, rec: (t: PublicKey) => L.deriveIncTarget(I, c, t) };
  }
  const rP = BigInt(await conn.getMinimumBalanceForRentExemption(L.INC_POOL_SIZE)), rK = BigInt(await conn.getMinimumBalanceForRentExemption(L.INC_CHECKPOINT_SIZE));
  type D = Awaited<ReturnType<typeof dist>>;
  const alloc = (d: D, t: PublicKey, e: bigint) => L.incAllocPool(I, { payer: O, cfg: d.cfg, targetKey: t, epoch: e, lamports: rP });
  const open = (d: D, t: PublicKey, e: bigint, pool = L.deriveIncPool(I, d.rec(t), e)) => { const ix = L.incInitEpochPool(I, { cfg: d.cfg, targetKey: t, epoch: e }); ix.keys[2] = { ...ix.keys[2], pubkey: pool }; return ix; };
  /** the two keys are checked against this side's own keys BEFORE they are masked; everything else is printed raw */
  async function poolRow(id: string, d: D, t: PublicKey, e: bigint, cap: bigint) {
    const b = (await acct(conn, L.deriveIncPool(I, d.rec(t), e)))!, keysOk = b.subarray(8, 40).equals(d.cfg.toBuffer()) && b.subarray(72, 104).equals(d.rec(t).toBuffer());
    const norm = Buffer.from(b); norm.fill(0xaa, 8, 40); norm.fill(0xbb, 72, 104);
    row(id, keysOk && b.length === 104 && b.readUInt32LE(0) === L.MAGIC_INC_POOL && b.readBigUInt64LE(48) === cap && b.readBigUInt64LE(40) === e, `pool bytes: cfg @8 and target @72 are this side's own keys, cap ${cap}`, "keys ok", `keys ${keysOk} | word0 ${b.subarray(0, 8).toString("hex")} epoch ${b.readBigUInt64LE(40)} cap ${b.readBigUInt64LE(48)} score ${b.readBigUInt64LE(56)} minted ${b.readBigUInt64LE(64)}`, undefined, { norm: norm.toString("hex") });
  }

  // ---------------------------------------------------------------- Bed A: epoch 0 stays open
  const A = await dist(1_000_000_000n), [t0, t1] = [T0KEY, T1KEY];
  info("N.fresh", `variants: ${await neg("Op1.fresh", [alloc(A, t0, 0n)], open(A, t0, 0n))}`);
  info("N.epoch1", `variants, data epoch 1 and its own pool (epoch 0 is current): ${await neg("Op1.epoch1", [alloc(A, t0, 1n)], open(A, t0, 1n))}`);
  info("N.otherTarget", `variants, pool of the other target: ${await neg("Op1.otherTarget", [alloc(A, t1, 0n)], open(A, t0, 0n, L.deriveIncPool(I, A.rec(t1), 0n)))}`);
  info("N.otherEpoch", `variants, pool of another epoch: ${await neg("Op1.otherEpoch", [alloc(A, t0, 1n)], open(A, t0, 0n, L.deriveIncPool(I, A.rec(t0), 1n)))}`);
  info("N.unalloc", `variants, pool address not allocated yet: ${await neg("Op1.unalloc", [], open(A, t0, 0n))}`);
  await attempt("A.epoch1", "InitEpochPool for epoch 1 while epoch 0 runs", "Custom:803", [alloc(A, t0, 1n), open(A, t0, 1n)], [], funder, 600_000);
  await attempt("A.open", "AllocRecord + InitEpochPool, target 0, epoch 0", "OK", [alloc(A, t0, 0n), open(A, t0, 0n)], [], funder, 600_000);
  await attempt("A.open1", "InitEpochPool target 1, epoch 0 (own transaction)", "OK", [alloc(A, t1, 0n), open(A, t1, 0n)], [], funder, 600_000);
  await poolRow("A.pool0", A, t0, 0n, 600_000n); await poolRow("A.pool1", A, t1, 0n, 400_000n);
  const before = await acct(conn, L.deriveIncPool(I, A.rec(t0), 0n));
  info("N.open", `variants, pool already open: ${await neg("Op1.open", [], open(A, t0, 0n))}`);
  info("N.openOther", `variants, open pool of the other target: ${await neg("Op1.openOther", [], open(A, t0, 0n, L.deriveIncPool(I, A.rec(t1), 0n)))}`);
  await attempt("A.again", "InitEpochPool again on the open pool", "AccountAlreadyInitialized", [open(A, t0, 0n)], [], funder, 600_000, cu);
  await attempt("A.otherTarget", "pool of the other target (open)", "Custom:708", [open(A, t0, 0n, L.deriveIncPool(I, A.rec(t1), 0n))], [], funder, 600_000, cu);
  await attempt("A.otherEpoch", "fresh pool of another epoch, data epoch 0", "Custom:708", [alloc(A, t0, 1n), open(A, t0, 0n, L.deriveIncPool(I, A.rec(t0), 1n))], [], funder, 600_000);
  row("A.unchanged", !!before && before.equals((await acct(conn, L.deriveIncPool(I, A.rec(t0), 0n)))!), "pool 0 bytes unchanged by the refusals", "same", `diff ${diff(before, await acct(conn, L.deriveIncPool(I, A.rec(t0), 0n)))}`);

  // ---------------------------------------------------------------- Bed B: open, submit, claim
  const LEN = 300n, B = await dist(LEN), end = B.genesis + LEN;
  await attempt("B.alloc", "AllocRecord pool target 0 epoch 0 + pool target 1 epoch 0 + both checkpoints", "OK", [alloc(B, t0, 0n), alloc(B, t1, 0n), ...rcs.map((r) => L.incAllocRecord(I, { payer: O, kind: 1, record: L.deriveIncCheckpoint(I, B.cfg, r), cfg: B.cfg, key2: r.toBuffer(), lamports: rK }))]);
  await attempt("B.open", "InitEpochPool alone in its transaction", "OK", [open(B, t0, 0n)], [], funder, 600_000, cu);
  const sub = (i: number) => L.incSubmitReceipt(I, { cfg: B.cfg, targetKey: t0, epoch: 0n, receipt: rcs[i], owner: users[i].publicKey });
  info("N.submit", `SubmitReceipt variants: ${await neg("Op2", [], sub(0))}`);
  await until(end + 2n);
  for (const i of [0, 1]) await attempt(`B.submit${i}`, "SubmitReceipt in the grace window (1 share, whole epoch)", "OK", [sub(i)], [users[i]], funder, 600_000, cu);
  await attempt("B.rolled-open", "InitEpochPool on the open pool after its epoch ended (both faults)", "AccountAlreadyInitialized", [open(B, t0, 0n)], [], funder, 600_000, cu);
  await attempt("B.rolled-fresh", "InitEpochPool of epoch 0 on a fresh pool after the epoch ended", "Custom:803", [open(B, t1, 0n)], [], funder, 600_000, cu);
  await attempt("B.epoch1", "InitEpochPool of epoch 1 (ramp in force)", "OK", [alloc(B, t0, 1n), open(B, t0, 1n)], [], funder, 600_000);
  await poolRow("B.pool1", B, t0, 1n, ((INIT + RAMP) * 6_000n) / 10_000n);
  info("N.rolled", `variants, open pool after its epoch: ${await neg("Op1.rolled", [], open(B, t0, 0n))}`);
  await until(end + LEN / 2n + 1n);
  const ata = users.map((u) => getAssociatedTokenAddressSync(B.mint, u.publicKey));
  await sendTx(conn, funder, users.map((u, i) => createAssociatedTokenAccountIdempotentInstruction(O, ata[i], u.publicKey, B.mint)));
  const claim = (i: number) => L.incClaimEpoch(I, { cfg: B.cfg, targetRecord: B.rec(t0), epoch: 0n, receipt: rcs[i], owner: users[i].publicKey, mint: B.mint, destToken: ata[i] });
  info("N.claim", `ClaimEpoch variants: ${await neg("Op3", [], claim(0))}`);
  for (const i of [0, 1]) await attempt(`B.claim${i}`, "ClaimEpoch", "OK", [claim(i)], [users[i]], funder, 600_000, cu);
  await attempt("B.claim-again", "ClaimEpoch twice", "Custom:808", [claim(0)], [users[0]], funder, 600_000, cu);
  row("B.paid", (await bal(ata[0])) === 300_000n && (await bal(ata[1])) === 300_000n, "each receipt gets half of the cap", "300000 / 300000", `${await bal(ata[0])} / ${await bal(ata[1])}`);
  { const b = (await acct(conn, L.deriveIncPool(I, B.rec(t0), 0n)))!; row("B.pool0", b.readBigUInt64LE(56) === 2n && b.readBigUInt64LE(64) === 600_000n && b.subarray(8, 40).equals(B.cfg.toBuffer()), "pool after both claims", "score 2 minted 600000", `word0 ${b.subarray(0, 8).toString("hex")} score ${b.readBigUInt64LE(56)} minted ${b.readBigUInt64LE(64)}`); }
  say(`DONE ${LABEL}: ${st.pass} pass, ${st.fail} fail, ${st.notrun} not run; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(st.fail ? 1 : 0);
})().catch((e) => { console.error(`FATAL ${L.maskSecrets(String(e?.stack ?? e))}`); process.exit(2); });
