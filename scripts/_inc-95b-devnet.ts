/** DEVNET ONLY. percolator-lean 14ab47d "fix(incentives): owner-signed SubmitReceipt + zero-delta watermark preservation
 *  (#95-B)": issue #95 finding 2 reproduced on the OLD build (fe3ad04, BJo1TfY4…) and the same epoch on the NEW build
 *  (14ab47d, fresh id), side by side.
 *
 *  Bed: the round-11 devnet mirror (lean-devnet/f55ecf6/manifest-v8-devnet.json), its ETH insurance pool (share price
 *  exactly 1: a 1-atom deposit mints 1 share). Two receipts of 1 share each, deposited BEFORE the test epoch:
 *    hana (the victim) and tom (her unattacked twin, the control). sam = a stranger.
 *  Two distributors (OLD program / NEW program) created in ONE transaction (same genesis slot), one genesis target each
 *  (the ETH insurance pool, weight 10000), 1,000,000 atoms per epoch flat, epoch L slots (INC95_EPOCH, default 200).
 *  A 1-share receipt scores floor(1 x dt / L): 1 for the whole window, 0 for any part of it.
 *
 *  Epoch E:
 *    OLD  sam submits hana's receipt early (the 5-account fe3ad04 form, signed by sam only): credits 0 but moves her
 *         watermark -> her honest grace-window submit counts the rest of the epoch only: 0 -> her claim is refused;
 *         tom (never touched) scores 1 and takes the whole epoch.
 *    NEW  sam's submits of hana's receipt are refused: sam as the 6th account (816), hana's key unsigned
 *         (MissingRequiredSignature), the 5-account form (NotEnoughAccountKeys) — checkpoint and pool bytes unchanged.
 *         hana's OWN early submit credits 0 and leaves lastCountedSlot where it was; her grace submit (incSubmitNow) scores
 *         the full window: hana 1 + tom 1 -> 500,000 each.
 *
 *  Run: lean-devnet/incentives-14ab47d/run.sh <log> scripts/_inc-95b-devnet.ts <phase>
 *    deploy | setup | dist | run | fixtures. Keys: ~/.config/solana/lean-14ab47d-inc-devnet (never printed). */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { MINT_SIZE, AuthorityType, createInitializeMint2Instruction, createAssociatedTokenAccountIdempotentInstruction, createSetAuthorityInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  assertCluster, maskSecrets, TOKEN_PROGRAM_ID, MODULE_INS_RECEIPT_SIZE, insDeposit, parseModuleInsReceipt, deriveDexVault,
  INC_CFG_SIZE, INC_TARGET_SIZE, INC_POOL_SIZE, INC_CHECKPOINT_SIZE, INC_RECORD, deriveIncMintAuthority, deriveIncTarget, deriveIncPool, deriveIncCheckpoint,
  incInitIncentives, incAllocGenesisTargets, incAllocRecord, incAllocPool, incInitEpochPool, incSubmitReceipt, incSubmitNow, incReader, incClaimEpoch, incEpochSlots, incScoreDelta, incReceiptView,
  parseIncentiveConfig, parseIncEpochPool, parseIncReceiptCheckpoint, explainLeanError, type IncGenesisTarget, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, loadKp, makeConn, sendTx, sendNoPreflight, acct, keypairFile, sleep, Checks, programCodeHash, readManifest } from "./_lean-lib.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = process.env.INC95_OUT ?? `${REPO}/lean-devnet/incentives-14ab47d`, KEY_DIR = `${HOME}/.config/solana/lean-14ab47d-inc-devnet`;
const BUILD_NEW = "/home/ubuntu/build-tree/14ab47d/percolator-lean/build", BUILD_OLD = "/home/ubuntu/build-tree/fe3ad04/percolator-lean/build";
const OLD = new PublicKey("BJo1TfY4ypKyAXiKbTGqXHqiPDnXz2nNL4BR9xtLbZHP"), GOV = new PublicKey("CanbFWMBBXQyrupbrTHfUuvRS8aPBpsfmcDthdYyQHhN");
const L = BigInt(process.env.INC95_EPOCH ?? "200"), MINT_PER_EPOCH = 1_000_000n, TAG = process.env.INC95_TAG ?? "b1";
const RPC = process.env.SOLANA_RPC_URL ?? "";
if (!/devnet/.test(RPC)) throw new Error("SOLANA_RPC_URL must be a devnet URL");
const conn = makeConn(RPC), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const mani = readManifest(`${REPO}/lean-devnet/f55ecf6/manifest-v8-devnet.json`);
if (!String(mani.cluster).startsWith("devnet")) throw new Error("not a devnet manifest");
const P = new PublicKey(mani.percolator), DEX = new PublicKey(mani.dex), USDC = new PublicKey(mani.usdc), INSM = new PublicKey(mani.insuranceModule);
const ETH = mani.markets.ETH, ETHM = new PublicKey(ETH.market), ETHINS = new PublicKey(ETH.insPool);
const VA: VaultAccounts = { dex: DEX, mint: USDC, vault: deriveDexVault(P, DEX)[0] };
const SF = `${OUT}/state-95b-${TAG}.json`, ROWS = `${OUT}/txs-95b-${TAG}.jsonl`, CAP = `${OUT}/captures-95b-${TAG}.jsonl`;
const J = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v instanceof PublicKey ? v.toBase58() : Buffer.isBuffer(v) ? v.toString("base64") : v));
const st = (): any => (fs.existsSync(SF) ? JSON.parse(fs.readFileSync(SF, "utf8")) : {});
const save = (x: any) => fs.writeFileSync(SF, JSON.stringify(JSON.parse(J(x)), null, 1) + "\n");
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${maskSecrets(l)}`);
const row = (x: Record<string, unknown>) => fs.appendFileSync(ROWS, J({ at: new Date().toISOString(), ...x }) + "\n");
const ck = new Checks();
fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
const key = (n: string) => keypairFile(`${KEY_DIR}/${n}.json`, true).kp;
const ata = (mint: PublicKey, owner: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true);
const slotNow = async () => BigInt(await conn.getSlot("confirmed"));
async function until(s: bigint) { for (;;) { const c = await slotNow(); if (c >= s) return c; await sleep(Math.min(6_000, Number(s - c) * 350 + 150)); } }
const rent = (n: number) => conn.getMinimumBalanceForRentExemption(n);
const NEWKP = `${KEY_DIR}/incentives_module-14ab47d-keypair.json`;
const NEW = () => new PublicKey(st().incNew);
const PROGS = () => ({ [st().incNew ?? "x"]: "incentives" as const, [OLD.toBase58()]: "incentives" as const, [INSM.toBase58()]: "insurance" as const });

// ------------------------------------------------------------------ sending
interface Landed { sig: string; slot: bigint }
async function sigSlot(sig: string): Promise<bigint> { for (let i = 0; i < 20; i++) { const s = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: true })).value[0]; if (s?.slot) return BigInt(s.slot); await sleep(400); } return 0n; }
async function land(label: string, payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[] = []): Promise<Landed> {
  await assertCluster(conn, "devnet");
  try { const sig = await sendTx(conn, payer, ixs, signers), slot = await sigSlot(sig); row({ label, ok: true, sig, slot }); say(`  tx  ${label}: slot ${slot} [${sig}]`); return { sig, slot }; }
  catch (e) { const m = maskSecrets(String((e as Error).message)); row({ label, ok: false, err: m }); say(`  ERR ${label}: ${m.slice(0, 300)}`); throw e; }
}
/** an expected on-chain refusal (no preflight, the fee is paid): `want` = a custom code or the runtime error name */
async function refuse(label: string, payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[], want: number | string): Promise<{ sig: string; code: number | null; err: string | null }> {
  await assertCluster(conn, "devnet");
  const r = await sendNoPreflight(conn, payer, ixs, signers), slot = await sigSlot(r.sig);
  let line = "";
  if (!r.ok) { const tx = await conn.getTransaction(r.sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null); line = explainLeanError(PROGS(), tx?.meta?.logMessages ?? [], r.err ?? undefined).line; }
  const good = !r.ok && (typeof want === "number" ? r.code === want : (r.err ?? "").includes(want));
  ck.ok(good, `REFUSED ${label}: ${r.ok ? "LANDED (expected a refusal)" : `${r.code ?? r.err} — client text: "${line}"`} (expected ${want}) slot ${slot} [${r.sig}]`);
  row({ label, ok: r.ok, refusedAsExpected: good, sig: r.sig, code: r.code, err: r.err, expected: want, slot, text: line });
  return { sig: r.sig, code: r.code, err: r.err };
}
async function capture(name: string, k: PublicKey) { const b = await acct(conn, k); fs.appendFileSync(CAP, J({ kind: "account", name, key: k, len: b?.length ?? 0, data: b ?? Buffer.alloc(0) }) + "\n"); return b; }
async function captureTx(name: string, sig: string, progs: PublicKey[]) {
  const tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  if (!tx) return;
  const msg = tx.transaction.message, keys = msg.staticAccountKeys, ixs = msg.compiledInstructions.map((ci) => ({ programId: keys[ci.programIdIndex], keys: ci.accountKeyIndexes.map((i) => ({ pubkey: keys[i], isSigner: msg.isAccountSigner(i), isWritable: msg.isAccountWritable(i) })), data: Buffer.from(ci.data) }));
  fs.appendFileSync(CAP, J({ kind: "tx", name, sig, slot: tx.slot, ixs: ixs.filter((x) => progs.some((p) => x.programId.equals(p))), logs: tx.meta?.logMessages ?? [] }) + "\n");
}

// ------------------------------------------------------------------ deploy
async function deploy() {
  const s = st(), cli = process.env.SOLANA_CLI ?? `${HOME}/.local/agave-latest/bin/solana`;
  await assertCluster(conn, "devnet");
  const f = `${BUILD_NEW}/incentives_module.so`, b = fs.readFileSync(f);
  keypairFile(NEWKP, true);
  const id = loadKp(NEWKP).publicKey;
  if (!(await conn.getAccountInfo(id))) {
    say(`deploying incentives_module.so 14ab47d (${b.length} B, sha256 ${sha(b)}) -> ${id.toBase58()} (devnet, fresh id)`);
    const res = spawnSync(cli, ["program", "deploy", f, "--program-id", NEWKP, "-u", RPC, "-k", `${HOME}/.config/solana/id.json`, "--upgrade-authority", `${HOME}/.config/solana/id.json`], { encoding: "utf8", maxBuffer: 1 << 24 });
    for (const l of `${res.stdout ?? ""}\n${res.stderr ?? ""}`.split("\n").filter((x) => /^(Program Id|Signature|Error)/.test(x.trim()))) say(`    ${maskSecrets(l)}`);
  }
  let h = await programCodeHash(conn, id, b.length); for (let i = 0; i < 20 && h?.sha256 !== sha(b); i++) { await sleep(800); h = await programCodeHash(conn, id, b.length); }
  ck.ok(h?.sha256 === sha(b) && !!h?.restZero && h?.authority === O.toBase58(), `incentives_module 14ab47d ${id.toBase58()}: on-chain code sha256 ${h?.sha256} == the 14ab47d build (${b.length} B), upgrade authority = the funder`);
  const ob = fs.readFileSync(`${BUILD_OLD}/incentives_module.so`), oh = await programCodeHash(conn, OLD, ob.length);
  ck.ok(oh?.sha256 === sha(ob) && !!oh?.restZero, `OLD incentives ${OLD.toBase58()}: on-chain sha256 ${oh?.sha256} == the fe3ad04 build (${ob.length} B)`);
  s.incNew = id.toBase58(); s.incNewSha256 = sha(b); s.incNewLen = b.length; s.incOld = OLD.toBase58(); s.incOldSha256 = oh?.sha256; save(s);
}

// ------------------------------------------------------------------ setup: wallets + 1-share receipts
const wallet = (n: string) => key(`${TAG}-wallet-${n}`);
const rcKey = (n: string) => key(`${TAG}-rc-${n}`);
async function setup() {
  const s = st();
  await assertCluster(conn, "devnet");
  for (const n of ["hana", "tom", "sam"]) {
    const k = wallet(n).publicKey, ixs: TransactionInstruction[] = [];
    if ((await conn.getBalance(k, "confirmed")) < 30_000_000) ixs.push(SystemProgram.transfer({ fromPubkey: O, toPubkey: k, lamports: 60_000_000 }));
    if (n !== "sam") {
      ixs.push(createAssociatedTokenAccountIdempotentInstruction(O, ata(USDC, k), k, USDC));
      const have = (await acct(conn, ata(USDC, k)))?.readBigUInt64LE(64) ?? 0n;
      if (have < 10n) ixs.push(createTransferInstruction(ata(USDC, O), ata(USDC, k), O, 10n - have));
    }
    if (ixs.length) await land(`fund ${n} ${k.toBase58()} (SOL${n !== "sam" ? " + 10 atoms of bed USDC" : ""})`, funder, ixs);
  }
  for (const n of ["hana", "tom"]) {
    const u = wallet(n), r = rcKey(n);
    if (await acct(conn, r.publicKey)) { say(`  ${n}'s receipt exists`); continue; }
    const t = await land(`${n}: ETH insurance pool Deposit of 1 atom (share price 1: 1 share) — receipt ${r.publicKey.toBase58()}`, u, [
      SystemProgram.createAccount({ fromPubkey: u.publicKey, newAccountPubkey: r.publicKey, lamports: await rent(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM }),
      insDeposit(INSM, VA, { market: ETHM, receipt: r.publicKey, owner: u.publicKey, percolatorProgram: P, poolCooldownSlots: BigInt(ETH.insCooldownSlots), poolWithdrawDelaySlots: BigInt(ETH.insWithdrawDelaySlots), poolKind: 0, sourceToken: ata(USDC, u.publicKey), amount: 1n, receiptSigner: true })], [r]);
    const rc = parseModuleInsReceipt((await acct(conn, r.publicKey))!);
    ck.ok(rc.shares === 1n && rc.owner.equals(u.publicKey), `${n}'s receipt: ${rc.shares} share, owner ${rc.owner.toBase58()} [${t.sig}]`);
  }
  s.setup = { hana: wallet("hana").publicKey, tom: wallet("tom").publicKey, sam: wallet("sam").publicKey, rcHana: rcKey("hana").publicKey, rcTom: rcKey("tom").publicKey }; save(s);
}

// ------------------------------------------------------------------ dist: two distributors, one transaction
const genesis = (): IncGenesisTarget[] => [{ kind: 1, targetKey: ETHINS, receiptProgram: INSM, weight: 10_000n }];
async function dist() {
  const s = st(), I = NEW();
  if (s.dist) { say("  distributors exist"); return; }
  const mOld = key(`${TAG}-mint-old`), mNew = key(`${TAG}-mint-new`), cOld = key(`${TAG}-cfg-old`), cNew = key(`${TAG}-cfg-new`);
  const realm = Keypair.generate().publicKey;   // governance is never used here
  const rT = BigInt(await rent(INC_TARGET_SIZE));
  await land("AllocRecord: the genesis target record of each program", funder, [
    ...incAllocGenesisTargets(OLD, { payer: O, cfg: cOld.publicKey, targets: genesis(), lamports: rT }), ...incAllocGenesisTargets(I, { payer: O, cfg: cNew.publicKey, targets: genesis(), lamports: rT })]);
  for (const [m, c, prog] of [[mOld, cOld, OLD], [mNew, cNew, I]] as [Keypair, Keypair, PublicKey][])
    await land(`${prog.equals(OLD) ? "OLD" : "NEW"}: reward mint (authority -> PDA [incm, cfg]) + cfg account ${INC_CFG_SIZE} B`, funder, [
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: m.publicKey, lamports: await rent(MINT_SIZE), space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }), createInitializeMint2Instruction(m.publicKey, 0, O, null),
      createSetAuthorityInstruction(m.publicKey, O, AuthorityType.MintTokens, deriveIncMintAuthority(prog, c.publicKey)),
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: c.publicKey, lamports: await rent(INC_CFG_SIZE), space: INC_CFG_SIZE, programId: prog })], [m, c]);
  const args = (prog: PublicKey, c: Keypair, m: Keypair) => incInitIncentives(prog, { cfg: c.publicKey, mint: m.publicKey, initEpochMint: MINT_PER_EPOCH, rampStep: 0n, terminalEpochMint: MINT_PER_EPOCH, epochLenSlots: L, activationDelayEpochs: 1n, maxTargets: 1n, govProgram: GOV, govRealm: realm, genesisTargets: genesis() });
  const t = await land(`InitIncentives OLD (fe3ad04) + NEW (14ab47d) in ONE transaction: genesis ETH insurance pool weight 10000, ${MINT_PER_EPOCH} / epoch, ${L}-slot epochs`, funder, [args(OLD, cOld, mOld), args(I, cNew, mNew)], [cOld, cNew]);
  const co = parseIncentiveConfig((await acct(conn, cOld.publicKey))!), cn = parseIncentiveConfig((await capture("cfg-new", cNew.publicKey))!);
  ck.ok(co.genesisSlot === cn.genesisSlot && cn.epochLenSlots === L, `both distributors: genesis slot ${cn.genesisSlot}, epoch ${L} slots [${t.sig}]`);
  s.dist = { sig: t.sig, genesis: cn.genesisSlot, cfgOld: cOld.publicKey, cfgNew: cNew.publicKey, mintOld: mOld.publicKey, mintNew: mNew.publicKey }; save(s);
}

// ------------------------------------------------------------------ run: epoch E
async function run() {
  const s = st(), I = NEW(), d = s.dist, G = BigInt(d.genesis);
  const CO = new PublicKey(d.cfgOld), CN = new PublicKey(d.cfgNew), MO = new PublicKey(d.mintOld), MN = new PublicKey(d.mintNew);
  const hana = wallet("hana"), tom = wallet("tom"), sam = wallet("sam"), RH = rcKey("hana").publicKey, RT = rcKey("tom").publicKey;
  const E0 = (e: bigint) => incEpochSlots({ genesisSlot: G, epochLenSlots: L }, e);
  const res: any = s.run ?? {}; s.run = res;
  const rcStart = (await Promise.all([RH, RT].map(async (k) => incReceiptView((await acct(conn, k))!)!.startSlot))).reduce((a, b) => (a > b ? a : b));
  // the first epoch that starts after both receipts were deposited and after now: both hold 1 share for all of it
  if (!res.E) { const now = await slotNow(), from = rcStart > now ? rcStart : now; res.E = (from - G) / L + 1n; }
  const Ep = BigInt(res.E), S = E0(Ep); save(s);
  say(`=== run: genesis ${G}, epoch ${L} slots; test epoch E = ${Ep} (slots ${S.start}..${S.end - 1n}, grace until ${S.claimOpen}); receipts start at <= ${rcStart}`);
  const tr = (prog: PublicKey, cfg: PublicKey) => deriveIncTarget(prog, cfg, ETHINS);
  const chkOf = (prog: PublicKey, cfg: PublicKey, rc: PublicKey) => deriveIncCheckpoint(prog, cfg, rc);
  const poolOf = (prog: PublicKey, cfg: PublicKey) => deriveIncPool(prog, tr(prog, cfg), Ep);
  const rK = BigInt(await rent(INC_CHECKPOINT_SIZE)), rP = BigInt(await rent(INC_POOL_SIZE));
  const submit = (prog: PublicKey, cfg: PublicKey, rc: PublicKey, owner: PublicKey) => incSubmitReceipt(prog, { cfg, targetKey: ETHINS, epoch: Ep, receipt: rc, owner });
  const fiveAcct = (ix: TransactionInstruction) => { ix.keys = ix.keys.slice(0, 5); return ix; };
  const chkRead = async (prog: PublicKey, cfg: PublicKey, rc: PublicKey) => { const b = await acct(conn, chkOf(prog, cfg, rc)); return b && b.readUInt32LE(0) !== 0 ? parseIncReceiptCheckpoint(b) : null; };

  // 1. pools of E + the four checkpoints (all permissionless, the funder pays)
  if (!res.setup) {
    await until(S.start + 1n);
    const ixs: TransactionInstruction[] = [];
    for (const [prog, cfg] of [[OLD, CO], [I, CN]] as [PublicKey, PublicKey][]) {
      if (!(await acct(conn, poolOf(prog, cfg)))) ixs.push(incAllocPool(prog, { payer: O, cfg, targetKey: ETHINS, epoch: Ep, lamports: rP }), incInitEpochPool(prog, { cfg, targetKey: ETHINS, epoch: Ep }));
      for (const rc of [RH, RT]) if (!(await acct(conn, chkOf(prog, cfg, rc)))) ixs.push(incAllocRecord(prog, { payer: O, kind: INC_RECORD.Checkpoint, record: chkOf(prog, cfg, rc), cfg, key2: rc.toBuffer(), lamports: rK }));
    }
    const t = await land(`open epoch ${Ep}: the target's pool in OLD and NEW + checkpoints of hana and tom in both (permissionless, the funder pays)`, funder, ixs);
    const po = parseIncEpochPool((await acct(conn, poolOf(OLD, CO)))!), pn = parseIncEpochPool((await capture("pool-new-open", poolOf(I, CN)))!);
    ck.ok(po.epochMintCap === MINT_PER_EPOCH && pn.epochMintCap === MINT_PER_EPOCH, `epoch ${Ep} pools: OLD cap ${po.epochMintCap}, NEW cap ${pn.epochMintCap} [${t.sig}]`);
    res.setup = t.sig; save(s);
  }
  // 2. OLD: sam (a stranger) submits hana's receipt early — the 5-account fe3ad04 form, sam signs alone
  if (!res.attackOld) {
    const t = await land(`(a) OLD fe3ad04: sam submits HANA's receipt (5 accounts, no owner, sam signs and pays) early in epoch ${Ep}`, sam, [fiveAcct(submit(OLD, CO, RH, hana.publicKey))]);
    const k = (await chkRead(OLD, CO, RH))!, exp = incScoreDelta({ shares: 1n, pendingShares: 0n, startSlot: rcStart, requestSlot: 0n, countedSlot: 0n, epochLenSlots: L, epochStart: S.start, epochEnd: S.end, slot: t.slot });
    ck.ok(exp === 0n && k.epochScore === 0n && k.lastCountedSlot === t.slot && k.lastEpoch === Ep,
      `(a) OLD: the stranger's submit credited ${k.epochScore} (1 share x ${t.slot - S.start} slots / ${L} floors to 0) but MOVED hana's watermark lastCountedSlot 0 -> ${k.lastCountedSlot} (= its slot) [${t.sig}]`);
    res.attackOld = { sig: t.sig, slot: t.slot, watermark: k.lastCountedSlot }; save(s);
  }
  // 3. NEW: the same attack is refused three ways; nothing changes
  if (!res.refusedNew) {
    const k0 = await acct(conn, chkOf(I, CN, RH)), p0 = await acct(conn, poolOf(I, CN));
    const asOwner = submit(I, CN, RH, sam.publicKey);
    const r816 = await refuse(`(b) NEW 14ab47d: sam submits hana's receipt with HIMSELF as the 6th (owner) account, signed`, sam, [asOwner], [], 816);
    const unsigned = submit(I, CN, RH, hana.publicKey); unsigned.keys[5] = { ...unsigned.keys[5], isSigner: false };
    const rSig = await refuse(`(b) NEW 14ab47d: sam submits hana's receipt naming HANA as the owner, unsigned`, sam, [unsigned], [], "MissingRequiredSignature");
    const rFive = await refuse(`(b) NEW 14ab47d: sam submits hana's receipt in the 5-account fe3ad04 form (what an old client sends)`, sam, [fiveAcct(submit(I, CN, RH, hana.publicKey))], [], "NotEnoughAccountKeys");
    const k1 = await acct(conn, chkOf(I, CN, RH)), p1 = await acct(conn, poolOf(I, CN));
    ck.ok(!!k0 && !!p0 && k0.equals(k1!) && p0.equals(p1!), `(b) NEW: hana's checkpoint (${k0?.length} B, magic ${k0?.readUInt32LE(0)}) and the pool (${p0?.length} B) are byte-identical after the three refusals`);
    res.refusedNew = { notOwner816: r816.sig, missingSignature: rSig.sig, notEnoughAccounts: rFive.sig }; save(s);
  }
  // 4. NEW: hana's OWN early submit credits 0 and does not move the watermark
  if (!res.zeroNew) {
    const before = await chkRead(I, CN, RH), pBefore = parseIncEpochPool((await acct(conn, poolOf(I, CN)))!);
    const t = await land(`(b) NEW 14ab47d: hana submits her own receipt early in epoch ${Ep} (owner-signed, zero credit)`, hana, [submit(I, CN, RH, hana.publicKey)]);
    const k = (await chkRead(I, CN, RH))!, p = parseIncEpochPool((await capture("pool-new-after-zero", poolOf(I, CN)))!);
    await capture("chk-new-hana-after-zero", chkOf(I, CN, RH)); await captureTx("SubmitReceipt(hana, zero-delta)", t.sig, [I]);
    const exp = incScoreDelta({ shares: 1n, pendingShares: 0n, startSlot: rcStart, requestSlot: 0n, countedSlot: 0n, epochLenSlots: L, epochStart: S.start, epochEnd: S.end, slot: t.slot });
    if (exp !== 0n) ck.note(`MISSED: hana's zero-delta submit landed at slot ${t.slot} with an expected delta ${exp}`);
    ck.ok(exp === 0n && before === null && k.lastCountedSlot === 0n && k.epochScore === 0n && k.lastEpoch === Ep && p.totalScore === pBefore.totalScore,
      `(b) NEW: hana's zero-credit submit at slot ${t.slot} (${t.slot - S.start} slots into the epoch) left lastCountedSlot at ${k.lastCountedSlot} (fresh checkpoint: 0), score ${k.epochScore}, lastEpoch ${k.lastEpoch}; pool totalScore ${p.totalScore} [${t.sig}]`);
    res.zeroNew = { sig: t.sig, slot: t.slot }; save(s);
  }
  // 5. grace window of E: the honest submits (OLD: the 14ab47d client's 6-account form, owner-signed; NEW: incSubmitNow)
  if (!res.grace) {
    await until(S.end + 1n);
    const g: any = {};
    for (const [n, u, rc] of [["hana", hana, RH], ["tom", tom, RT]] as [string, Keypair, PublicKey][]) {
      const t = await land(`OLD fe3ad04: ${n}'s honest grace-window submit of epoch ${Ep} (6-account owner-signed form of this client)`, u, [submit(OLD, CO, rc, u.publicKey)]);
      const k = (await chkRead(OLD, CO, rc))!;
      g[`old_${n}`] = { sig: t.sig, slot: t.slot, score: k.epochScore, watermark: k.lastCountedSlot };
    }
    ck.ok(g.old_hana.score === 0n && g.old_tom.score === 1n,
      `(a) OLD: after the stranger's early submit hana's honest grace submit scores ${g.old_hana.score} (only ${S.end - BigInt(res.attackOld.watermark)} slots were left: floor(1 x ${S.end - BigInt(res.attackOld.watermark)} / ${L}) = 0); her untouched twin tom scores ${g.old_tom.score} [${g.old_hana.sig}] [${g.old_tom.sig}]`);
    ck.ok(true, `the 14ab47d client's 6-account SubmitReceipt (owner as an extra signer) lands on fe3ad04 [${g.old_tom.sig}]`);
    const rd = incReader(conn), bind = { program: I, cfg: CN };
    const notMine = await incSubmitNow(rd, bind, { receipt: RH, targetKey: ETHINS, owner: sam.publicKey });
    ck.ok(notMine.status === "not-owner" && notMine.ixs.length === 0, `client: incSubmitNow(sam, hana's receipt) -> ${notMine.status}, ${notMine.ixs.length} instructions ("${notMine.why}")`);
    for (const [n, u, rc] of [["hana", hana, RH], ["tom", tom, RT]] as [string, Keypair, PublicKey][]) {
      const plan = await incSubmitNow(rd, bind, { receipt: rc, targetKey: ETHINS, owner: u.publicKey });
      const sub = plan.ixs.find((x) => x.programId.equals(I) && x.data[0] === 2);
      ck.ok(plan.status === "submit-prev" && plan.ixs.length === 1 && !!sub && sub.keys.length === 6 && sub.keys[5].pubkey.equals(u.publicKey) && sub.keys[5].isSigner && !sub.keys[5].isWritable,
        `client: incSubmitNow(${n}) in the grace window -> ${plan.status}: SubmitReceipt(${plan.epoch}) with ${n} as the 6th account (signer, read-only) — ${plan.why}`);
      const t = await land(`NEW 14ab47d: ${n}'s honest grace-window submit (incSubmitNow, ${n} signs)`, u, plan.ixs);
      const k = (await capture(`chk-new-${n}-grace`, chkOf(I, CN, rc)))!;
      if (n === "hana") await captureTx("SubmitReceipt(hana, grace)", t.sig, [I]);
      g[`new_${n}`] = { sig: t.sig, slot: t.slot, score: parseIncReceiptCheckpoint(k).epochScore, watermark: parseIncReceiptCheckpoint(k).lastCountedSlot };
    }
    await capture("pool-new-after-grace", poolOf(I, CN));
    ck.ok(g.new_hana.score === 1n && g.new_tom.score === 1n && g.new_hana.watermark === S.end,
      `(b) NEW: hana's grace submit scores ${g.new_hana.score} = floor(1 x ${L} / ${L}) — the FULL window (watermark now ${g.new_hana.watermark} = epoch end), tom ${g.new_tom.score} [${g.new_hana.sig}] [${g.new_tom.sig}]`);
    res.grace = g; save(s);
  }
  // 6. claims
  if (!res.claims) {
    await until(S.claimOpen + 1n);
    const bal = async (mint: PublicKey, u: Keypair) => (await acct(conn, ata(mint, u.publicKey)))?.readBigUInt64LE(64) ?? 0n;
    const claim = (prog: PublicKey, cfg: PublicKey, mint: PublicKey, u: Keypair, rc: PublicKey) => [createAssociatedTokenAccountIdempotentInstruction(u.publicKey, ata(mint, u.publicKey), u.publicKey, mint),
      incClaimEpoch(prog, { cfg, targetRecord: tr(prog, cfg), epoch: Ep, receipt: rc, owner: u.publicKey, mint, destToken: ata(mint, u.publicKey) })];
    const c: any = {};
    c.oldHana = (await refuse(`(a) OLD: hana's ClaimEpoch(${Ep}) — score 0 after the stranger's submit`, hana, claim(OLD, CO, MO, hana, RH), [], 810)).sig;
    const tOld = await land(`(a) OLD: tom's ClaimEpoch(${Ep})`, tom, claim(OLD, CO, MO, tom, RT)); c.oldTom = { sig: tOld.sig, minted: await bal(MO, tom) };
    for (const [n, u, rc] of [["hana", hana, RH], ["tom", tom, RT]] as [string, Keypair, PublicKey][]) {
      const t = await land(`(b) NEW: ${n}'s ClaimEpoch(${Ep})`, u, claim(I, CN, MN, u, rc)); c[`new_${n}`] = { sig: t.sig, minted: await bal(MN, u) };
    }
    ck.ok(c.oldTom.minted === MINT_PER_EPOCH, `(a) OLD fe3ad04: hana (1 share all epoch) gets 0; tom (1 share all epoch) gets ${c.oldTom.minted} — the whole epoch [${c.oldTom.sig}]`);
    ck.ok(c.new_hana.minted === MINT_PER_EPOCH / 2n && c.new_tom.minted === MINT_PER_EPOCH / 2n, `(b) NEW 14ab47d: hana ${c.new_hana.minted} + tom ${c.new_tom.minted} (equal receipts, equal pay) [${c.new_hana.sig}] [${c.new_tom.sig}]`);
    res.claims = c; save(s);
  }
}

// ------------------------------------------------------------------ fixtures
function fixtures() {
  const rows = fs.readFileSync(CAP, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const s = st(), pick: any = { incentives: s.incNew, cfg: s.dist?.cfgNew, genesis: s.dist?.genesis, ethInsPool: ETHINS.toBase58(), insuranceModule: INSM.toBase58(), epochLenSlots: L.toString(), epoch: s.run?.E, receipts: { hana: s.setup?.rcHana, tom: s.setup?.rcTom }, owners: { hana: s.setup?.hana, tom: s.setup?.tom, sam: s.setup?.sam }, accounts: {}, txs: {} };
  for (const r of rows) { if (r.kind === "account") pick.accounts[r.name] = r; else pick.txs[r.name] = { sig: r.sig, slot: r.slot, ixs: r.ixs }; }
  const f = `${REPO}/tests/lean/fixtures/inc-14ab47d.json`;
  fs.writeFileSync(f, JSON.stringify(pick, null, 1) + "\n");
  say(`wrote ${path.relative(REPO, f)}: ${Object.keys(pick.accounts).length} accounts, ${Object.keys(pick.txs).length} txs`);
}

(async () => {
  if (process.argv[2] !== "fixtures") await assertCluster(conn, "devnet");
  const phase = process.argv[2];
  if (phase === "deploy") await deploy();
  else if (phase === "setup") await setup();
  else if (phase === "dist") await dist();
  else if (phase === "run") await run();
  else if (phase === "fixtures") fixtures();
  else throw new Error("phase: deploy | setup | dist | run | fixtures");
  say(`\n=== ${phase}: ${ck.pass} ok, ${ck.fails.length} failed${ck.fails.length ? `\n  ${ck.fails.join("\n  ")}` : ""}${ck.notes.length ? `\n  notes:\n  ${ck.notes.join("\n  ")}` : ""}`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { say(`FATAL ${maskSecrets(String((e as Error)?.stack ?? e))}`); process.exit(2); });
