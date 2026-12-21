/** DEVNET ONLY. smoke-e9019d9 / REVIEW-7cfca10 §1: Core Op 0 (InitDex) x Token-2022 mint shapes x allowFreeze, plus the 170 B ATA
 *  deposit / withdraw paths on a safe-KYC dex. The SAME vectors run on NEW (e9019d9 core d43c661b) and CONTROL (b524fb4 core 23910543).
 *  Expected: the ONLY difference is allowFreeze = 1 + a mint carrying PermanentDelegate (ty 12): control OK, new InvalidAccountData
 *  (plus the listed multi-fault flips, whose control code is the other fault's). Every Op 0 attempt uses a FRESH dex.
 *    A  classic 82 B (freeze authority x af 1 / 0; no freeze af 0)          B  Token-2022 base 82 B, af 1 / 0
 *    C  PermanentDelegate shapes (only / + freeze authority / 275 B PD+DAS(Frozen)+MP / PD LAST after MP+DAS), af 1 (FLIP) / af 0
 *    D  safe extended mints: 239 B DAS(Init)+MP, DAS(Frozen)+MP, MP only, af 1 / 0
 *    E  rejected-by-KYC extensions under af 1: TransferFee, MintCloseAuthority, NonTransferable, InterestBearing, TransferHook, Pausable
 *    F  multi-fault: PD + decimals mismatch (mint 9, ix 6) [FLIP 103 -> IAD], PD + ix decimals 7, PD + uninitialized (if the
 *       type byte is set by Token-2022 before InitializeMint), safe mint + decimals mismatch (control shape)
 *    G  lenErr / owner: a 165 B Token-2022 token account as the mint, a 355 B Token-2022 multisig, T22 mint + classic token program,
 *       classic mint + Token-2022 program
 *    V  170 B ImmutableOwner ATAs on the safe-KYC dex: Op 6 deposit from / Op 7 withdraw to, exact books; CpiGuard source and
 *       MemoTransfer destination revert
 *  Every landed attempt records the core's own CU. Accepted dexes carry a normalized sha (mint / vault keys + bump masked). */
import { Keypair, PublicKey, SystemProgram, LAMPORTS_PER_SOL, TransactionInstruction } from "@solana/web3.js";
import { createMint, createAccount, mintTo, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ExtensionType, getMintLen, getAccountLen,
  createInitializePermanentDelegateInstruction, createInitializeDefaultAccountStateInstruction, createInitializeMintInstruction,
  createInitializeMetadataPointerInstruction, createInitializeTransferFeeConfigInstruction, createInitializeTransferHookInstruction,
  createInitializeNonTransferableMintInstruction, createInitializeInterestBearingMintInstruction, createInitializeMintCloseAuthorityInstruction,
  createInitializeAccount3Instruction, createEnableCpiGuardInstruction, createEnableRequiredMemoTransfersInstruction,
  createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, createMultisig, AccountState } from "@solana/spl-token";
import * as crypto from "crypto";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { conservation } from "../../scripts/_lean-lib.js";
import { LABEL, P, funder, O, conn, E6, rowsFor, sendTx, acct, sleep, m, raw, createIx, txCu, bal } from "./_h.js";

const { row, info, notRun, attempt, say, st } = rowsFor("t22");
const T22 = TOKEN_2022_PROGRAM_ID, SYS = SystemProgram.programId, IAD = "InvalidAccountData";
const FLIP = { new: IAD, ctl: "OK" };
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex").slice(0, 16);
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
type Ext = "PD" | "DASI" | "DASF" | "MP" | "TF" | "TH" | "NT" | "IB" | "MCA" | "PAUSE";
const EXT_LEN: Record<Ext, number> = { PD: 32, DASI: 1, DASF: 1, MP: 64, TF: 108, TH: 64, NT: 0, IB: 52, MCA: 32, PAUSE: 33 };
const cuOf = async (sig: string) => { const c = await txCu(sig); const p = c?.progs.find((x) => x.prog === P.toBase58() && x.depth === 1); return p ? p.consumed : null; };

/** TLV walk of an extended Token-2022 account from byte 166 -> "type:len,..." */
function tlv(b: Buffer): string {
  if (b.length <= 165) return `(base ${b.length} B)`;
  const out: string[] = []; let c = 166;
  while (c + 4 <= b.length) { const ty = b.readUInt16LE(c), n = b.readUInt16LE(c + 2); if (ty === 0) break; out.push(`${ty}:${n}`); c += 4 + n; }
  return `type ${b[165]} tlv [${out.join(",")}]`;
}

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`T22 ${LABEL}: core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  const admin = Keypair.generate(), user = Keypair.generate(), user2 = Keypair.generate();
  await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: admin.publicKey, lamports: 150_000_000 }), SystemProgram.transfer({ fromPubkey: O, toPubkey: user.publicKey, lamports: 30_000_000 }), SystemProgram.transfer({ fromPubkey: O, toPubkey: user2.publicKey, lamports: 10_000_000 })]);

  /** a Token-2022 mint with the given extensions IN THIS TLV ORDER; init = false skips InitializeMint (a separate tx is never sent) */
  async function t22Mint(id: string, exts: Ext[], o: { dec?: number; freeze?: boolean; init?: boolean } = {}): Promise<PublicKey | null> {
    const k = Keypair.generate(), M = k.publicKey, dec = o.dec ?? 6, freeze = o.freeze ?? exts.some((e) => e === "DASI" || e === "DASF");
    const len = exts.length ? 166 + exts.reduce((s, e) => s + 4 + EXT_LEN[e], 0) : 82;
    const ixs: TransactionInstruction[] = [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: M, lamports: await conn.getMinimumBalanceForRentExemption(len), space: len, programId: T22 })];
    for (const e of exts) {
      if (e === "PD") ixs.push(createInitializePermanentDelegateInstruction(M, O, T22));
      else if (e === "DASI" || e === "DASF") ixs.push(createInitializeDefaultAccountStateInstruction(M, e === "DASI" ? AccountState.Initialized : AccountState.Frozen, T22));
      else if (e === "MP") ixs.push(createInitializeMetadataPointerInstruction(M, O, M, T22));
      else if (e === "TF") ixs.push(createInitializeTransferFeeConfigInstruction(M, O, O, 10, 1_000n, T22));
      else if (e === "TH") ixs.push(createInitializeTransferHookInstruction(M, O, MEMO, T22));
      else if (e === "NT") ixs.push(createInitializeNonTransferableMintInstruction(M, T22));
      else if (e === "IB") ixs.push(createInitializeInterestBearingMintInstruction(M, O, 100, T22));
      else if (e === "MCA") ixs.push(createInitializeMintCloseAuthorityInstruction(M, O, T22));
      else if (e === "PAUSE") { const d = Buffer.alloc(34); d[0] = 44; d[1] = 0; O.toBuffer().copy(d, 2); ixs.push(new TransactionInstruction({ programId: T22, keys: [{ pubkey: M, isSigner: false, isWritable: true }], data: d })); }
    }
    if (o.init ?? true) ixs.push(createInitializeMintInstruction(M, dec, O, freeze ? O : null, T22));
    try { await sendTx(conn, funder, ixs, [k]); }
    catch (e: any) { info(`${id}.mint`, `mint [${exts.join("+") || "base"}] NOT CREATED: ${String(e?.message ?? e).slice(0, 160)}`); return null; }
    const b = (await acct(conn, M))!;
    info(`${id}.mint`, `Token-2022 mint [${exts.join("+") || "base"}] dec ${dec} freezeAuth ${freeze ? "set" : "none"} init ${o.init ?? true}: ${b.length} B, byte45 ${b[45]}, ${tlv(b)}`);
    return M;
  }
  const freshDex = async () => { const k = Keypair.generate(); await sendTx(conn, funder, [await createIx(k, L.DEX_SIZE)], [k]); return k.publicKey; };
  const op0 = (dex: PublicKey, mint: PublicKey, tp: PublicKey, dec: number, af: number) => {
    const [vault, bump] = L.deriveDexVault(P, dex), d = Buffer.alloc(12);
    d.writeUInt8(0, 0); d.writeUInt8(bump, 1); d.writeUInt8(dec, 2); d.writeUInt8(af, 3); d.writeBigUInt64LE(2_039_280n, 4);
    return raw([m(dex, true), m(admin.publicKey, true, true), m(mint, false), m(vault, true), m(tp, false), m(SYS, false)], d); };
  const dexes: Record<string, PublicKey> = {};
  /** one Op 0 on a FRESH dex; records core CU; on OK a normalized dex sha + the vault's owner / length / state */
  async function v0(id: string, what: string, mint: PublicKey | null, tp: PublicKey, dec: number, af: number, expect: any) {
    if (!mint) { notRun(id, `${what}: mint could not be created on devnet`); return; }
    const D = await freshDex();
    const r = await attempt(id, what, expect, [op0(D, mint, tp, dec, af)], [admin], funder, 600_000, async ({ sig }) => ({ cu: await cuOf(sig) }));
    if (r.tag === "OK") {
      dexes[id] = D;
      const b = Buffer.from((await acct(conn, D))!); b.fill(0, 5, 6); b.fill(0, 8, 72);
      const va = await conn.getAccountInfo(L.deriveDexVault(P, D)[0], "confirmed");
      info(`${id}.norm`, `dex sha ${sha(b)} (bump / mint / vault masked); vault ${va ? `${va.owner.toBase58().slice(0, 8)} ${va.data.length} B state ${va.data[108]}` : "none"}`);
    }
    return r;
  }

  // ---------------------------------------------------------------- A: classic SPL 82 B
  const cF = await createMint(conn, funder, O, O, 6, Keypair.generate(), { commitment: "confirmed" });
  const cN = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  await v0("A1.classic-frz-af1", "classic 82 B mint with freeze authority, allowFreeze 1", cF, TOKEN_PROGRAM_ID, 6, 1, "OK");
  await v0("A2.classic-frz-af0", "classic 82 B mint with freeze authority, allowFreeze 0", cF, TOKEN_PROGRAM_ID, 6, 0, "Custom:103");
  await v0("A3.classic-af0", "classic 82 B mint, no freeze authority, allowFreeze 0", cN, TOKEN_PROGRAM_ID, 6, 0, "OK");
  await v0("A4.classic-af1", "classic 82 B mint, no freeze authority, allowFreeze 1", cN, TOKEN_PROGRAM_ID, 6, 1, "OK");
  // ---------------------------------------------------------------- B: Token-2022 base 82 B
  const tB = await t22Mint("B0", []);
  await v0("B1.t22base-af1", "Token-2022 82 B base mint, allowFreeze 1", tB, T22, 6, 1, "OK");
  await v0("B2.t22base-af0", "Token-2022 82 B base mint, allowFreeze 0", tB, T22, 6, 0, "OK");
  // ---------------------------------------------------------------- C: PermanentDelegate
  const pd = await t22Mint("C0", ["PD"], { freeze: false });
  await v0("C1.pd-af1", "FLIP: Token-2022 PermanentDelegate only (no freeze authority), allowFreeze 1", pd, T22, 6, 1, FLIP);
  await v0("C2.pd-af0", "Token-2022 PermanentDelegate only, allowFreeze 0", pd, T22, 6, 0, IAD);
  const pdF = await t22Mint("C3", ["PD"], { freeze: true });
  await v0("C3.pd-frz-af1", "FLIP: Token-2022 PermanentDelegate + freeze authority, allowFreeze 1", pdF, T22, 6, 1, FLIP);
  const pd275 = await t22Mint("C4", ["PD", "DASF", "MP"]);
  await v0("C4.pd275-af1", "FLIP: 275 B PermanentDelegate + DefaultAccountState(Frozen) + MetadataPointer, allowFreeze 1", pd275, T22, 6, 1, FLIP);
  await v0("C5.pd275-af0", "275 B PD + DAS(Frozen) + MP, allowFreeze 0", pd275, T22, 6, 0, IAD);
  const pdLast = await t22Mint("C6", ["MP", "DASI", "PD"]);
  await v0("C6.pdlast-af1", "FLIP: PermanentDelegate as the LAST TLV after MetadataPointer + DAS(Init), allowFreeze 1", pdLast, T22, 6, 1, FLIP);
  await v0("C7.pdlast-af0", "PermanentDelegate LAST after MP + DAS(Init), allowFreeze 0", pdLast, T22, 6, 0, IAD);
  // ---------------------------------------------------------------- D: safe extended mints
  const safe = await t22Mint("D0", ["DASI", "MP"]);
  await v0("D1.safe239-af1", "safe 239 B KYC mint DAS(Init) + MetadataPointer (freeze authority), allowFreeze 1", safe, T22, 6, 1, "OK");
  await v0("D2.safe239-af0", "safe 239 B KYC mint, allowFreeze 0", safe, T22, 6, 0, IAD);
  const safeF = await t22Mint("D3", ["DASF", "MP"]);
  await v0("D3.safeFrozen-af1", "DAS(Frozen) + MetadataPointer, allowFreeze 1", safeF, T22, 6, 1, "OK");
  const mpOnly = await t22Mint("D4", ["MP"], { freeze: false });
  await v0("D4.mp-af1", "MetadataPointer only, no freeze authority, allowFreeze 1", mpOnly, T22, 6, 1, "OK");
  await v0("D5.mp-af0", "MetadataPointer only, no freeze authority, allowFreeze 0", mpOnly, T22, 6, 0, "OK");
  // ---------------------------------------------------------------- E: other KYC-rejected extensions, allowFreeze 1
  for (const [id, e, nm] of [["E1", "TF", "TransferFeeConfig (1)"], ["E2", "MCA", "MintCloseAuthority (3)"], ["E3", "NT", "NonTransferable (9)"], ["E4", "IB", "InterestBearingConfig (10)"], ["E5", "TH", "TransferHook (14)"], ["E6", "PAUSE", "Pausable (26)"]] as [string, Ext, string][]) {
    const mt = await t22Mint(id, [e], { freeze: false });
    await v0(`${id}.${e.toLowerCase()}-af1`, `Token-2022 ${nm}, allowFreeze 1`, mt, T22, 6, 1, IAD);
  }
  // ---------------------------------------------------------------- F: multi-fault
  const pd9 = await t22Mint("F1", ["PD"], { dec: 9, freeze: false });
  await v0("F1.pd-dec9-ix6", "MULTI-FAULT FLIP: PermanentDelegate mint with decimals 9, ix decimals 6, allowFreeze 1", pd9, T22, 6, 1, { new: IAD, ctl: "Custom:103" });
  await v0("F2.pd-ix7", "MULTI-FAULT: PermanentDelegate mint decimals 6, ix decimals 7, allowFreeze 1", pd, T22, 7, 1, "*");
  const safe9 = await t22Mint("F3", ["DASI", "MP"], { dec: 9 });
  await v0("F3.safe-dec9-ix6", "control shape: safe mint decimals 9, ix decimals 6, allowFreeze 1", safe9, T22, 6, 1, "Custom:103");
  const pdU = await t22Mint("F4", ["PD"], { init: false, freeze: false });
  if (pdU) {
    const b = (await acct(conn, pdU))!;
    if (b[165] === 1) await v0("F4.pd-uninit", "MULTI-FAULT FLIP: PermanentDelegate mint, InitializeMint never sent (type byte 1, byte 45 0), allowFreeze 1", pdU, T22, 6, 1, { new: IAD, ctl: "UninitializedAccount" });
    else { await v0("F4.pd-uninit", `PermanentDelegate mint without InitializeMint: Token-2022 left type byte ${b[165]} (not 1), so both stop at lenErr`, pdU, T22, 6, 1, IAD);
      notRun("F4.flip", "PD + uninitialized flip needs type byte 1 with byte 45 = 0; Token-2022 does not produce it on devnet (LiteSVM only)"); }
  }
  // ---------------------------------------------------------------- G: lenErr / owner
  const tok165 = await createAccount(conn, funder, tB!, O, Keypair.generate(), { commitment: "confirmed" }, T22);
  info("G1.acct", `the 'mint' is a Token-2022 token account of ${(await acct(conn, tok165))!.length} B`);
  await v0("G1.t22-tokacct", "a 165 B Token-2022 token account as the mint, allowFreeze 1", tok165, T22, 6, 1, IAD);
  const ms = await createMultisig(conn, funder, [O, admin.publicKey], 1, Keypair.generate(), { commitment: "confirmed" }, T22);
  info("G2.acct", `the 'mint' is a Token-2022 multisig of ${(await acct(conn, ms))!.length} B`);
  await v0("G2.t22-multisig355", "a 355 B Token-2022 multisig as the mint, allowFreeze 1", ms, T22, 6, 1, IAD);
  await v0("G3.t22mint-classicprog", "safe Token-2022 mint with the classic Token program, allowFreeze 1", safe, TOKEN_PROGRAM_ID, 6, 1, "IllegalOwner");
  await v0("G4.pdmint-classicprog", "PermanentDelegate mint with the classic Token program, allowFreeze 1", pd, TOKEN_PROGRAM_ID, 6, 1, "IllegalOwner");
  await v0("G5.classic-t22prog", "classic mint with the Token-2022 program, allowFreeze 1", cN, T22, 6, 1, "IllegalOwner");

  // ---------------------------------------------------------------- V: 170 B ATA paths on the safe-KYC dex (D1)
  const DX = dexes["D1.safe239-af1"];
  if (!DX || !safe) { notRun("V", "safe-KYC dex missing"); }
  else {
    const V: L.VaultAccounts = { dex: DX, mint: safe, vault: L.deriveDexVault(P, DX)[0], tokenProgram: T22 };
    const ata = getAssociatedTokenAddressSync(safe, user.publicKey, false, T22), ata2 = getAssociatedTokenAddressSync(safe, user2.publicKey, false, T22);
    await sendTx(conn, funder, [createAssociatedTokenAccountIdempotentInstruction(O, ata, user.publicKey, safe, T22), createAssociatedTokenAccountIdempotentInstruction(O, ata2, user2.publicKey, safe, T22)]);
    await mintTo(conn, funder, safe, ata, funder, 1_000n * E6, [], { commitment: "confirmed" }, T22);
    const ab = (await acct(conn, ata))!;
    row("V0.ata", ab.length === 170 && /7:0/.test(tlv(ab)) && ab[108] === 1, "user ATA is a 170 B Token-2022 account with ImmutableOwner, Initialized", "170 B, tlv 7:0, state 1", `${ab.length} B ${tlv(ab)} state ${ab[108]}`);
    const pk = Keypair.generate();
    await sendTx(conn, funder, [await createIx(pk, L.PORTFOLIO_SIZE), L.initPortfolio(P, { dex: DX, portfolio: pk.publicKey, owner: user.publicKey })], [pk, user]);
    const books = async (id: string) => { const c = await conservation(conn, P, DX); row(`${id}.V`, c.ok, "conservation V == SPL == C+I+R+Rew+B", "ok", c.line.replace(/@slot \d+ /, "")); };
    const snap = async () => ({ a: await bal(ata), a2: await bal(ata2), v: await bal(V.vault), cap: L.parsePortfolio((await acct(conn, pk.publicKey))!).capital });
    let s0 = await snap();
    await attempt("V1.dep-ata170", "Op 6 deposit 100 from the 170 B ATA (owner signs)", "OK", [L.depositCollateral(P, V, { portfolio: pk.publicKey, depositor: user.publicKey, sourceToken: ata, amount: 100n * E6 })], [user], funder, 600_000, async ({ sig }) => ({ cu: await cuOf(sig) }));
    let s1 = await snap();
    row("V1.fx", s0.a - s1.a === 100n * E6 && s1.v - s0.v === 100n * E6 && s1.cap - s0.cap === 100n * E6, "ATA -100, vault +100, capital +100", "-100 / +100 / +100", `${s1.a - s0.a} / ${s1.v - s0.v} / ${s1.cap - s0.cap}`);
    await books("V1");
    s0 = s1;
    await attempt("V2.wd-ata170", "Op 7 withdraw 40 to the user's own 170 B ATA", "OK", [L.withdrawCollateral(P, V, { portfolio: pk.publicKey, owner: user.publicKey, destToken: ata, amount: 40n * E6 })], [user], funder, 600_000, async ({ sig }) => ({ cu: await cuOf(sig) }));
    s1 = await snap();
    row("V2.fx", s1.a - s0.a === 40n * E6 && s0.v - s1.v === 40n * E6 && s0.cap - s1.cap === 40n * E6, "ATA +40, vault -40, capital -40", "+40 / -40 / -40", `${s1.a - s0.a} / ${s1.v - s0.v} / ${s1.cap - s0.cap}`);
    s0 = s1;
    await attempt("V3.wd-ata170-3p", "Op 7 withdraw 10 to a third party's 170 B ATA", "OK", [L.withdrawCollateral(P, V, { portfolio: pk.publicKey, owner: user.publicKey, destToken: ata2, amount: 10n * E6 })], [user], funder, 600_000, async ({ sig }) => ({ cu: await cuOf(sig) }));
    s1 = await snap();
    row("V3.fx", s1.a2 - s0.a2 === 10n * E6 && s0.v - s1.v === 10n * E6 && s0.cap - s1.cap === 10n * E6, "ATA2 +10, vault -10, capital -10", "+10 / -10 / -10", `${s1.a2 - s0.a2} / ${s1.v - s0.v} / ${s1.cap - s0.cap}`);
    await books("V3");
    // CpiGuard source / MemoTransfer destination: Token-2022 accounts with the account extension enabled by the owner
    const extAcct = async (ext: ExtensionType) => { const k = Keypair.generate(), len = getAccountLen([ext]);
      await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(len), space: len, programId: T22 }),
        createInitializeAccount3Instruction(k.publicKey, safe, user.publicKey, T22),
        ext === ExtensionType.CpiGuard ? createEnableCpiGuardInstruction(k.publicKey, user.publicKey, [], T22) : createEnableRequiredMemoTransfersInstruction(k.publicKey, user.publicKey, [], T22)], [k, user]);
      return k.publicKey; };
    const cg = await extAcct(ExtensionType.CpiGuard), mt = await extAcct(ExtensionType.MemoTransfer);
    await mintTo(conn, funder, safe, cg, funder, 50n * E6, [], { commitment: "confirmed" }, T22);
    info("V4.accts", `CpiGuard acct ${(await acct(conn, cg))!.length} B ${tlv((await acct(conn, cg))!)}; MemoTransfer acct ${(await acct(conn, mt))!.length} B ${tlv((await acct(conn, mt))!)}`);
    s0 = await snap();
    await attempt("V4.dep-cpiguard", "Op 6 deposit 5 from a CpiGuard-enabled source (owner signs)", "!OK", [L.depositCollateral(P, V, { portfolio: pk.publicKey, depositor: user.publicKey, sourceToken: cg, amount: 5n * E6 })], [user], funder, 600_000, async ({ sig }) => ({ cu: await cuOf(sig) }));
    await attempt("V5.wd-memo", "Op 7 withdraw 5 to a MemoTransfer-required destination", "!OK", [L.withdrawCollateral(P, V, { portfolio: pk.publicKey, owner: user.publicKey, destToken: mt, amount: 5n * E6 })], [user], funder, 600_000, async ({ sig }) => ({ cu: await cuOf(sig) }));
    s1 = await snap();
    row("V5.frame", s1.v === s0.v && s1.cap === s0.cap, "vault and capital unchanged by the two reverts", "unchanged", `vault ${s1.v - s0.v} cap ${s1.cap - s0.cap}`);
    await books("V5");
  }
  fs.writeFileSync(`${process.env.SMOKE_OUT}/bed-t22-${LABEL}.json`, JSON.stringify({ core: P.toBase58(), dexes: Object.fromEntries(Object.entries(dexes).map(([k, v]) => [k, v.toBase58()])) }, null, 1) + "\n");
  say(`DONE ${LABEL}: ${st.pass} pass, ${st.fail} fail, ${st.notrun} not run; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(st.fail ? 1 : 0);
})().catch((e) => { console.error(`FATAL ${L.maskSecrets(String(e?.stack ?? e))}`); process.exit(2); });
