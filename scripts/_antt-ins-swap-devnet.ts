/** DEVNET ONLY. The AnTT-compiled InsuranceModule (svm-antt-sbf f9b6e11 `insElf`: ops 3 CloseReceipt, 4 RequestWithdraw,
 *  5 CancelWithdraw; ops 0-2 return 123) swapped IN PLACE for the lean-built insurance_module.so (percolator-lean ea503af,
 *  strict-certified) under the unchanged client library (src/lean). Same scenario, same error cases on both binaries.
 *
 *    deploy    fresh program ids (keys in ~/.config/solana/antt-ins-swap-devnet, 0600, never printed): percolator.so +
 *              insurance_module.so of ea503af, upgrade authority = the funder; a test USDC mint, a DEX, two markets
 *              (oracleAuth = the funder wallet, tradeFeeBps 0: no adapter, no reward module):
 *                M1: insurance pool kind 0 with withdraw delay DELAY  +  buffer pool kind 1 instant (delay 0)
 *                M2: insurance pool kind 0 instant                    +  buffer pool kind 1 with withdraw delay DELAY
 *    receipts  (lean) a seed receipt per pool, then on each DELAYED pool the twin receipts L (lean control) and A (AnTT) in
 *              ONE transaction (same slot, same shares), and an X receipt on M1's instant buffer pool
 *    run-lean  the scenario on the L receipts (rows impl=lean)
 *    to-antt   upgrade the insurance program in place to antt-ins.so
 *    run-antt  the scenario on the A receipts (rows impl=antt) + ops 0/1/2 -> 123 under AnTT
 *    to-lean   upgrade back to the lean ELF
 *    withdraw  (lean, after the delay) Withdraw all of L and A (op 2); X too (instant)
 *    close-lean  [close L, cancel L] (fails as a whole), close by a stranger, close L         (rows impl=lean)
 *    to-antt   again
 *    close-antt  the same on A                                                              (rows impl=antt)
 *    to-lean   again
 *    cleanup   (lean) request + wait + withdraw + close the seed receipts; close X
 *    compare   the lean vs AnTT table from rows.jsonl
 *    restore   upgrade to lean (idempotent: the crash path while AnTT is live)
 *  Env: SOLANA_RPC_URL (Helius devnet; masked in every output). Genesis hash asserted before every signature. */
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, type Connection } from "@solana/web3.js";
import { MINT_SIZE, TOKEN_PROGRAM_ID, createInitializeMint2Instruction, createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { assertCluster, maskSecrets, depositBuffer, writeSecretFile, deriveDexVault, initDex, createMarket, parseMarket, parseInsPool, parseModuleInsReceipt, insInitPool, insDeposit, insWithdraw,
  insRequestWithdraw, insCancelWithdraw, insCloseReceipt, deriveInsPool, decodeSolLog64, DEX_SIZE, MARKET_SIZE, MODULE_INS_RECEIPT_SIZE, POS_SCALE, InsRecOff, type InsPoolKind, type VaultAccounts } from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, sendNoPreflight, acct, conservation, programCodeHash, sleep } from "./_lean-lib.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = `${REPO}/lean-devnet/antt-ins-ea503af`, STATE = `${OUT}/state.json`, ROWS = `${OUT}/rows.jsonl`;
const ELF = { percolator: `${REPO}/antt-elf/percolator.so`, lean: `${REPO}/antt-elf/insurance_module.so`, antt: `${REPO}/antt-elf/antt-ins.so` };
const KEYS = `${HOME}/.config/solana/antt-ins-swap-devnet`, FUNDER = `${HOME}/.config/solana/id.json`;
const SOLANA = process.env.SOLANA_CLI ?? `${HOME}/.local/agave-latest/bin/solana`;
const DELAY = 30n;
const RPC = process.env.SOLANA_RPC_URL ?? "";
if (!/devnet/.test(RPC) || /mainnet/.test(RPC)) throw new Error("SOLANA_RPC_URL must be a devnet URL");
const conn: Connection = makeConn(RPC);
const funder = loadKp(FUNDER), O = funder.publicKey;
const say = (l: string) => console.log(maskSecrets(l));
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync(KEYS, { recursive: true, mode: 0o700 });
const st: any = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { done: {}, receipts: {}, fees: 0 };
const save = () => fs.writeFileSync(STATE, JSON.stringify(st, null, 1) + "\n");
const key = (name: string): Keypair => { const f = `${KEYS}/${name}.json`; if (!fs.existsSync(f)) writeSecretFile(f, JSON.stringify(Array.from(Keypair.generate().secretKey))); return loadKp(f); };
const J = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v instanceof PublicKey ? v.toBase58() : v));
async function devnet() { await assertCluster(conn, "devnet"); }

// ------------------------------------------------------------------ the stack
const P = () => new PublicKey(st.percolator), INSM = () => new PublicKey(st.insuranceModule), DEX = () => new PublicKey(st.dex), MINT = () => new PublicKey(st.mint);
const VA = (): VaultAccounts => ({ dex: DEX(), mint: MINT(), vault: deriveDexVault(P(), DEX())[0] });
const fTok = () => getAssociatedTokenAddressSync(MINT(), O);
interface PoolRef { tag: string; market: string; kind: InsPoolKind; delay: bigint }
const POOLS: Record<string, PoolRef> = {
  M1ins: { tag: "M1ins", market: "M1", kind: 0, delay: DELAY }, M1buf: { tag: "M1buf", market: "M1", kind: 1, delay: 0n },
  M2ins: { tag: "M2ins", market: "M2", kind: 0, delay: 0n }, M2buf: { tag: "M2buf", market: "M2", kind: 1, delay: DELAY },
};
const mk = (p: PoolRef) => new PublicKey(st.markets[p.market]);
const poolKey = (p: PoolRef) => deriveInsPool(INSM(), mk(p), 0n, p.delay, p.kind)[0];
const base = (p: PoolRef) => ({ market: mk(p), owner: O, percolatorProgram: P(), poolCooldownSlots: 0n, poolWithdrawDelaySlots: p.delay, poolKind: p.kind });

async function feeOf(sig: string): Promise<number> {
  for (let i = 0; i < 40; i++) { const t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null); if (t) return t.meta?.fee ?? 0; await sleep(750); }
  return 0;
}
async function ok(label: string, ixs: TransactionInstruction[], signers: Keypair[] = []) {
  await devnet();
  const sig = await sendTx(conn, funder, ixs, signers);
  st.fees += await feeOf(sig); save();
  say(`  ${label}: ${sig}`); return sig;
}

async function solDeploy(elf: string, programKp: string, bufName: string): Promise<string> {
  await devnet();
  const bufKp = `${KEYS}/${bufName}.json`; if (!fs.existsSync(bufKp)) key(bufName);
  const r = spawnSync(SOLANA, ["program", "deploy", elf, "--program-id", programKp, "--buffer", bufKp, "-u", RPC, "-k", FUNDER, "--upgrade-authority", FUNDER], { encoding: "utf8", maxBuffer: 1 << 24 });
  const out = maskSecrets(`${r.stdout ?? ""}\n${r.stderr ?? ""}`);
  for (const l of out.split("\n").filter((x) => /^(Program Id|Signature|Error|error)/.test(x.trim()))) say(`    ${l.trim()}`);
  if (r.status !== 0) throw new Error(`solana program deploy failed (exit ${r.status}); buffer keypair ${bufName} kept for 'solana program close <buffer>'`);
  return out;
}
async function verifyCode(id: PublicKey, elf: string, what: string) {
  const b = fs.readFileSync(elf);
  let h = await programCodeHash(conn, id, b.length);
  for (let i = 0; i < 30 && h?.sha256 !== sha(b); i++) { await sleep(1000); h = await programCodeHash(conn, id, b.length); }
  if (h?.sha256 !== sha(b) || !h.restZero || h.authority !== O.toBase58()) throw new Error(`${what}: on-chain code ${h?.sha256} != ${sha(b)} (restZero ${h?.restZero}, authority ${h?.authority})`);
  say(`  ${what} ${id.toBase58()}: on-chain sha256 ${h.sha256} (${b.length} B; code space ${h.codeLen} B, rest zero), upgrade authority = the funder`);
}
async function upgradeIns(to: "lean" | "antt") {
  if (st.live === to) { say(`insurance program already ${to}`); return; }
  const bal0 = await conn.getBalance(O, "confirmed"), s0 = await conn.getSlot("confirmed");
  say(`== UPGRADE insurance ${st.insuranceModule} ${st.live} -> ${to} (${path.basename(ELF[to])}, sha256 ${sha(fs.readFileSync(ELF[to]))})`);
  st.swaps = (st.swaps ?? 0) + 1; save();
  await solDeploy(ELF[to], `${KEYS}/insurance_module.json`, `ins-buffer-${st.swaps}`);
  await verifyCode(INSM(), ELF[to], `insurance (${to})`);
  // LoaderV3: the new code is visible from the slot after the upgrade
  const s1 = await conn.getSlot("confirmed"); while ((await conn.getSlot("confirmed")) < s1 + 3) await sleep(500);
  const bal1 = await conn.getBalance(O, "confirmed");
  st.live = to; (st.swapLog ??= []).push({ n: st.swaps, to, fromSlot: s0, slot: s1, funderDeltaLamports: bal1 - bal0 }); save();
  say(`  swap #${st.swaps} done at slot ${s1}; funder balance delta ${(bal1 - bal0) / 1e9} SOL (other agents share the funder: indicative only)`);
}

async function deploy() {
  await devnet();
  st.balanceStart ??= await conn.getBalance(O, "confirmed"); save();
  for (const [name, elf] of [["percolator", ELF.percolator], ["insurance_module", ELF.lean]] as const) {
    const kp = key(name), id = kp.publicKey;
    if (!(await conn.getAccountInfo(id, "confirmed"))) { say(`deploying ${name} (${fs.statSync(elf).size} B) -> ${id.toBase58()}`); await solDeploy(elf, `${KEYS}/${name}.json`, `${name}-deploy-buffer`); }
    await verifyCode(id, elf, name);
    st[name === "percolator" ? "percolator" : "insuranceModule"] = id.toBase58(); save();
  }
  st.live ??= "lean"; save();
  const rent = (n: number) => conn.getMinimumBalanceForRentExemption(n);
  if (!st.mint) {
    const m = key("usdc-mint");
    await ok("test USDC mint (6 decimals) + funder ATA + mint 100 USDC", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: m.publicKey, lamports: await rent(MINT_SIZE), space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }),
      createInitializeMint2Instruction(m.publicKey, 6, O, null), createAssociatedTokenAccountIdempotentInstruction(O, getAssociatedTokenAddressSync(m.publicKey, O), O, m.publicKey),
      createMintToInstruction(m.publicKey, getAssociatedTokenAddressSync(m.publicKey, O), O, 100_000_000n)], [m]);
    st.mint = m.publicKey.toBase58(); save();
  }
  if (!st.dex) {
    const d = key("dex");
    await ok("InitDex", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: d.publicKey, lamports: await rent(DEX_SIZE), space: DEX_SIZE, programId: P() }), initDex(P(), { dex: d.publicKey, admin: O, mint: MINT(), decimals: 6, allowFreeze: 0 })], [d]);
    st.dex = d.publicKey.toBase58(); save();
  }
  st.markets ??= {};
  for (const M of ["M1", "M2"]) {
    if (st.markets[M]) continue;
    const kp = key(`market-${M}`), m = kp.publicKey;
    const [ins, buf] = (M === "M1" ? [POOLS.M1ins, POOLS.M1buf] : [POOLS.M2ins, POOLS.M2buf]);
    const insPda = deriveInsPool(INSM(), m, 0n, ins.delay, 0)[0], bufPda = deriveInsPool(INSM(), m, 0n, buf.delay, 1)[0];
    const params = { initPrice: 100_000_000n, imBps: 2000n, mmBps: 1000n, liqFeeBps: 50n, tradeFeeBps: 0n, maxMoveBps: 5n, maxOi: 1_000_000n * POS_SCALE, maxStaleness: 9000n, minMm: 1_000_000n, maxFrontBps: 0n, insuranceAuth: insPda, bufferAuth: bufPda };
    await ok(`${M}: CreateMarket (oracleAuth = funder, insuranceAuth = kind-0 pool delay ${ins.delay}, bufferAuth = kind-1 pool delay ${buf.delay}) + InitPool x2`, [
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: m, lamports: await rent(MARKET_SIZE), space: MARKET_SIZE, programId: P() }),
      createMarket(P(), { dex: DEX(), market: m, mint: MINT(), oracleAuth: O, params }),
      insInitPool(INSM(), { payer: O, market: m, dex: DEX(), quoteMint: MINT(), percolatorProgram: P(), cooldownSlots: 0n, withdrawDelaySlots: ins.delay, poolKind: 0 }),
      insInitPool(INSM(), { payer: O, market: m, dex: DEX(), quoteMint: MINT(), percolatorProgram: P(), cooldownSlots: 0n, withdrawDelaySlots: buf.delay, poolKind: 1 })], [kp]);
    st.markets[M] = m.toBase58(); save();
  }
  for (const p of Object.values(POOLS)) { const pl = parseInsPool((await acct(conn, poolKey(p)))!); say(`  pool ${p.tag} ${poolKey(p).toBase58()}: kind ${pl.poolKind} delay ${pl.withdrawDelaySlots} totalShares ${pl.totalShares}`); }
  say(`conservation: ${(await conservation(conn, P(), DEX())).line}`);
}

// ------------------------------------------------------------------ receipts (lean ops 1)
async function newReceipts(p: PoolRef, names: string[], amount: bigint) {
  const ks = names.map((n) => key(`receipt-${n}`)), lam = await conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE);
  const ixs = ks.flatMap((k) => [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: lam, space: MODULE_INS_RECEIPT_SIZE, programId: INSM() }),
    insDeposit(INSM(), VA(), { ...base(p), receipt: k.publicKey, sourceToken: fTok(), amount, receiptSigner: true })]);
  const sig = await ok(`${p.tag}: ${names.join(" + ")} Deposit $${U(amount)} each (one tx)`, ixs, ks);
  const slot = (await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }))!.slot;
  names.forEach((n, i) => { st.receipts[n] = { key: ks[i].publicKey.toBase58(), pool: p.tag, depositSlot: slot }; });
  save();
}
async function receipts() {
  if (st.live !== "lean") throw new Error("receipts need the lean binary (op 1)");
  if (!st.receipts.seedM1ins) for (const p of Object.values(POOLS)) await newReceipts(p, [`seed${p.tag}`], 1_000_000n);
  if (!st.receipts.L0) await newReceipts(POOLS.M1ins, ["L0", "A0"], 5_000_000n);
  if (!st.receipts.L1) await newReceipts(POOLS.M2buf, ["L1", "A1"], 5_000_000n);
  if (!st.receipts.XL) await newReceipts(POOLS.M1buf, ["XL", "XA"], 2_000_000n);
  for (const n of Object.keys(st.receipts)) { const r = st.receipts[n], rc = parseModuleInsReceipt((await acct(conn, new PublicKey(r.key)))!); say(`  ${n} ${r.key} (${r.pool}): shares ${rc.shares}`); }
  say(`conservation: ${(await conservation(conn, P(), DEX())).line}`);
}

// ------------------------------------------------------------------ one recorded row
const SLOT_FIELDS: [string, number][] = [["lastDepositSlot", InsRecOff.lastDepositSlot], ["withdrawUnlockSlot", InsRecOff.withdrawUnlockSlot], ["startSlot", InsRecOff.startSlot], ["withdrawRequestSlot", InsRecOff.withdrawRequestSlot]];
/** the receipt with every slot field written as an anchor of this receipt's history (deposit slot "D", a row's tx slot "#<row>", "+delay") */
function normReceipt(b: Buffer | null, anchors: [string, number][], delay: bigint): string {
  if (!b) return "(gone)";
  const c = Buffer.from(b), sym: string[] = [];
  for (const [f, off] of SLOT_FIELDS) {
    const v = c.readBigUInt64LE(off); let s = "0";
    if (v !== 0n) { const a = anchors.find(([, x]) => BigInt(x) === v) ?? anchors.find(([, x]) => BigInt(x) + delay === v); s = a ? (BigInt(a[1]) === v ? a[0] : `${a[0]}+delay`) : `?${v}`; }
    sym.push(`${f}=${s}`); c.fill(0, off, off + 8);
  }
  return `${sym.join(" ")} rest-sha256=${sha(c).slice(0, 16)}`;
}
async function txInfo(sig: string) {
  for (let i = 0; i < 60; i++) { const t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null); if (t) return t; await sleep(750); }
  throw new Error(`getTransaction(${sig}) never answered`);
}
async function row(impl: "lean" | "antt", label: string, rName: string | null, ixs: TransactionInstruction[], signers: Keypair[] = [], note = "", payer: Keypair = funder) {
  await devnet();
  if (st.live !== impl) throw new Error(`row ${label}: ${impl} expected, ${st.live} is live`);
  const r = rName ? st.receipts[rName] : null, p = r ? POOLS[r.pool] : null, rk = r ? new PublicKey(r.key) : null;
  const pool0 = p ? await acct(conn, poolKey(p)) : null, ownL0 = await conn.getBalance(O, "confirmed"), recL0 = rk ? await conn.getBalance(rk, "confirmed") : 0;
  let res: Awaited<ReturnType<typeof sendNoPreflight>> | null = null;
  for (let i = 0; i < 4 && !res; i++) { try { res = await sendNoPreflight(conn, payer, ixs, signers, 200_000); } catch (e) { if (!/expired without landing/.test(String(e))) throw e; say(`  (${label}: expired without landing, resend)`); } }
  const t = await txInfo(res!.sig), logs = t.meta?.logMessages ?? [];
  st.fees += t.meta?.fee ?? 0;
  const ins = INSM().toBase58(), cuLine = logs.map((l) => new RegExp(`^Program ${ins} consumed (\\d+) of`).exec(l)).filter(Boolean).map((m) => Number(m![1]));
  const events = decodeSolLog64(logs, { program: ins }).map((e) => ({ tag: Number(e.tag), name: e.name, args: e.args.map(String) }));
  const anchors: [string, number][] = r ? [["D", r.depositSlot], ...((r.anchors ?? []) as [string, number][]), [`#${label}`, t.slot]] : [];
  const evNorm = events.map((e) => `${e.tag}(${e.args.map((a) => { const v = BigInt(a), an = anchors.find(([, x]) => BigInt(x) === v && v > 1000n), ad = anchors.find(([, x]) => BigInt(x) + (p?.delay ?? 0n) === v && v > 1000n); return an ? an[0] : ad ? `${ad[0]}+delay` : a; }).join(",")})`);
  const recB = rk ? await acct(conn, rk) : null, pool1 = p ? await acct(conn, poolKey(p)) : null;
  const out = {
    impl, label, receipt: rName, pool: p?.tag ?? null, sig: res!.sig, slot: t.slot, ok: res!.ok, code: res!.code, err: res!.err, cu: cuLine, events, evNorm,
    progLogs: logs.filter((l) => l.startsWith("Program log:")),
    receiptNorm: r ? normReceipt(recB, anchors, p!.delay) : null, receiptHex: recB?.toString("hex") ?? null,
    receiptParsed: recB && recB.readUInt32LE(0) === 0x52534e49 ? parseModuleInsReceipt(recB) : null,
    poolUnchanged: pool0 && pool1 ? pool0.equals(pool1) : null, poolSha: pool1 ? sha(pool1).slice(0, 16) : null,
    receiptLamportsBefore: recL0, receiptLamportsAfter: rk ? await conn.getBalance(rk, "confirmed") : 0, funderLamportDelta: (await conn.getBalance(O, "confirmed")) - ownL0, fee: t.meta?.fee ?? 0, note,
  };
  if (r) { (r.anchors ??= []).push([`#${label}`, t.slot]); }
  save(); fs.appendFileSync(ROWS, J(out) + "\n");
  say(`  [${impl}] ${label.padEnd(30)} ${out.ok ? "OK " : "ERR"} ${out.code ?? (out.err ?? "")} cu ${cuLine.join("/")} ev ${evNorm.join(" ")} ${r ? `| ${out.receiptNorm}` : ""}${out.poolUnchanged === false ? " | POOL CHANGED" : ""} ${res!.sig}`);
  return out;
}

// ------------------------------------------------------------------ the scenario (ops 3/4/5 only), identical for both binaries
const stranger = () => key("stranger");
function withKeys(ix: TransactionInstruction, f: (k: TransactionInstruction["keys"]) => TransactionInstruction["keys"], data?: Buffer) {
  return new TransactionInstruction({ programId: ix.programId, keys: f(ix.keys.map((k) => ({ ...k }))), data: data ?? ix.data });
}
async function scenario(impl: "lean" | "antt") {
  const t = impl === "lean" ? "L" : "A", r0 = `${t}0`, r1 = `${t}1`, x = `X${t}`;
  const R = (n: string) => new PublicKey(st.receipts[n].key), S = stranger();
  const sh0 = parseModuleInsReceipt((await acct(conn, R(r0)))!).shares, sh1 = parseModuleInsReceipt((await acct(conn, R(r1)))!).shares;
  const p0 = POOLS.M1ins, p1 = POOLS.M2buf;
  const req = (p: PoolRef, n: string, shares: bigint, owner = O) => insRequestWithdraw(INSM(), { ...base(p), owner, receipt: R(n), shares });
  // --- kind 0 (M1 insurance pool, delay 30) ---
  await row(impl, "k0 cancel nothing queued", r0, [insCancelWithdraw(INSM(), { receipt: R(r0), owner: O })]);
  await row(impl, "k0 close with shares left", r0, [insCloseReceipt(INSM(), { receipt: R(r0), owner: O })]);
  await row(impl, "k0 request by stranger", r0, [req(p0, r0, sh0 / 2n, S.publicKey)], [S]);
  await row(impl, "k0 request via M1 buf pool (kind 1)", r0, [insRequestWithdraw(INSM(), { ...base(POOLS.M1buf), receipt: R(r0), shares: sh0 / 2n })]);
  await row(impl, "k0 request > shares", r0, [req(p0, r0, sh0 + 1n)]);
  await row(impl, "k0 request 0 shares [hand]", r0, [withKeys(req(p0, r0, 1n), (k) => k, Buffer.concat([Buffer.from([4]), Buffer.alloc(8)]))]);
  await row(impl, "k0 request wrong market (M2) [hand]", r0, [withKeys(req(p0, r0, 1n), (k) => { k[3] = { pubkey: mk(p1), isSigner: false, isWritable: false }; return k; })]);
  await row(impl, "k0 request aliased mkt=receipt [hand]", r0, [withKeys(req(p0, r0, 1n), (k) => { k[3] = { pubkey: R(r0), isSigner: false, isWritable: true }; return k; })]);
  await row(impl, "k0 request owner not signer [hand]", r0, [withKeys(req(p0, r0, 1n), (k) => { k[2] = { ...k[2], isSigner: false }; return k; })]);
  await row(impl, "k0 request short data [hand]", r0, [withKeys(req(p0, r0, 1n), (k) => k, Buffer.from([4, 1, 0, 0]))]);
  await row(impl, "k0 S1 request half", r0, [req(p0, r0, sh0 / 2n)]);
  await row(impl, "k0 double request", r0, [req(p0, r0, 1n)]);
  await row(impl, "k0 cancel by stranger", r0, [insCancelWithdraw(INSM(), { receipt: R(r0), owner: S.publicKey })], [S]);
  await row(impl, "k0 S2 cancel", r0, [insCancelWithdraw(INSM(), { receipt: R(r0), owner: O })]);
  await row(impl, "k0 S3 request all", r0, [req(p0, r0, sh0)]);
  await row(impl, "k0 close while queued", r0, [insCloseReceipt(INSM(), { receipt: R(r0), owner: O })]);
  // --- kind 1 (M2 buffer pool, delay 30) ---
  await row(impl, "k1 request via M2 ins pool (kind 0)", r1, [insRequestWithdraw(INSM(), { ...base(POOLS.M2ins), receipt: R(r1), shares: sh1 / 2n })]);
  await row(impl, "k1 S1 request half", r1, [req(p1, r1, sh1 / 2n)]);
  await row(impl, "k1 double request", r1, [req(p1, r1, sh1 / 2n)]);
  await row(impl, "k1 S2 cancel", r1, [insCancelWithdraw(INSM(), { receipt: R(r1), owner: O })]);
  await row(impl, "k1 S3 request all", r1, [req(p1, r1, sh1)]);
  // --- instant pool (M1 buffer, delay 0): no queue ---
  await row(impl, "instant pool request (delay 0)", x, [insRequestWithdraw(INSM(), { ...base(POOLS.M1buf), receipt: R(x), shares: 1n })]);
  await row(impl, "unknown op 9", null, [new TransactionInstruction({ programId: INSM(), keys: [], data: Buffer.from([9]) })]);
  await row(impl, "empty ix data", null, [new TransactionInstruction({ programId: INSM(), keys: [], data: Buffer.alloc(0) })]);
  if (impl === "antt") {   // ops 0-2 are not compiled: 123 expected (lean would run them)
    await row(impl, "op 2 Withdraw (not in AnTT)", r0, [insWithdraw(INSM(), VA(), { ...base(p0), receipt: R(r0), destToken: fTok(), burnShares: 1n })]);
    await row(impl, "op 1 Deposit (not in AnTT)", r0, [insDeposit(INSM(), VA(), { ...base(p0), receipt: R(r0), sourceToken: fTok(), amount: 1_000_000n })]);
    await row(impl, "op 0 InitPool (not in AnTT)", null, [insInitPool(INSM(), { payer: O, market: mk(p0), dex: DEX(), quoteMint: MINT(), percolatorProgram: P(), cooldownSlots: 7n, withdrawDelaySlots: 0n, poolKind: 0 })]);
  }
  say(`conservation: ${(await conservation(conn, P(), DEX())).line}`);
}
async function withdrawAll() {
  if (st.live !== "lean") throw new Error("withdraw needs lean (op 2)");
  for (const n of ["L0", "A0", "L1", "A1"]) {
    const r = st.receipts[n], p = POOLS[r.pool], k = new PublicKey(r.key), rc = parseModuleInsReceipt((await acct(conn, k))!);
    if (rc.shares === 0n) continue;
    while (BigInt(await conn.getSlot("confirmed")) < rc.withdrawUnlockSlot + 1n) await sleep(1500);
    const b0 = BigInt((await conn.getTokenAccountBalance(fTok())).value.amount);
    await row("lean", `withdraw ${n} (op 2, lean)`, n, [insWithdraw(INSM(), VA(), { ...base(p), receipt: k, destToken: fTok(), burnShares: rc.shares })]);
    say(`    paid $${U(BigInt((await conn.getTokenAccountBalance(fTok())).value.amount) - b0)} for ${rc.shares} shares (cap ${rc.exitCapPayout})`);
  }
  for (const n of ["XL", "XA"]) {
    const r = st.receipts[n], p = POOLS[r.pool], k = new PublicKey(r.key), rc = parseModuleInsReceipt((await acct(conn, k))!);
    if (rc.shares > 0n) await row("lean", `withdraw ${n} instant (op 2, lean)`, n, [insWithdraw(INSM(), VA(), { ...base(p), receipt: k, destToken: fTok(), burnShares: rc.shares })]);
  }
  say(`conservation: ${(await conservation(conn, P(), DEX())).line}`);
}
async function closeRun(impl: "lean" | "antt") {
  const t = impl === "lean" ? "L" : "A", S = stranger();
  for (const n of [`${t}0`, `${t}1`, `X${t}`]) {
    const k = new PublicKey(st.receipts[n].key);
    if (!(await acct(conn, k))) continue;
    const g = n.startsWith("X") ? "x" : n.slice(1) === "0" ? "k0" : "k1";
    await row(impl, `${g} [close, cancel] same tx (tombstone)`, n, [insCloseReceipt(INSM(), { receipt: k, owner: O }), insCancelWithdraw(INSM(), { receipt: k, owner: O })]);
    await row(impl, `${g} close by stranger`, n, [insCloseReceipt(INSM(), { receipt: k, owner: S.publicKey })], [S]);
    await row(impl, `${g} close owner read-only [hand]`, n, [withKeys(insCloseReceipt(INSM(), { receipt: k, owner: O }), (ks) => { ks[1] = { ...ks[1], isWritable: false }; return ks; })]);
    await row(impl, `${g} S5 close`, n, [insCloseReceipt(INSM(), { receipt: k, owner: O })]);
  }
  say(`conservation: ${(await conservation(conn, P(), DEX())).line}`);
}
async function cleanup() {
  if (st.live !== "lean") throw new Error("cleanup needs lean");
  for (const p of Object.values(POOLS)) {
    const n = `seed${p.tag}`, k = new PublicKey(st.receipts[n].key), b = await acct(conn, k);
    if (!b) continue;
    let rc = parseModuleInsReceipt(b);
    if (rc.shares > 0n) {
      if (p.delay > 0n) {
        if (rc.pendingWithdrawShares === 0n) await ok(`${n}: RequestWithdraw ${rc.shares}`, [insRequestWithdraw(INSM(), { ...base(p), receipt: k, shares: rc.shares })]);
        rc = parseModuleInsReceipt((await acct(conn, k))!);
        while (BigInt(await conn.getSlot("confirmed")) < rc.withdrawUnlockSlot + 1n) await sleep(1500);
      }
      await ok(`${n}: Withdraw ${rc.shares}`, [insWithdraw(INSM(), VA(), { ...base(p), receipt: k, destToken: fTok(), burnShares: rc.shares })]);
    }
    await ok(`${n}: CloseReceipt`, [insCloseReceipt(INSM(), { receipt: k, owner: O })]);
  }
  for (const p of Object.values(POOLS)) { const pl = parseInsPool((await acct(conn, poolKey(p)))!), m = parseMarket((await acct(conn, mk(p)))!); say(`  pool ${p.tag}: totalShares ${pl.totalShares} (the 1000 dead shares), market ${p.kind === 0 ? `insurance $${U(m.insurance)}` : `buffer $${U(m.buffer ?? 0n)}`}`); }
  say(`conservation: ${(await conservation(conn, P(), DEX())).line}`);
  const usdc = BigInt((await conn.getTokenAccountBalance(fTok())).value.amount);
  say(`funder test-USDC now $${U(usdc)} of $100.000000 minted (the rest is the dead shares' value, locked in the markets for good)`);
  st.balanceEnd = await conn.getBalance(O, "confirmed"); save();
  say(`funder SOL: start ${st.balanceStart / 1e9}, now ${st.balanceEnd / 1e9}, delta ${(st.balanceEnd - st.balanceStart) / 1e9} (shared wallet: indicative); our recorded tx fees ${st.fees / 1e9} SOL`);
}

// ------------------------------------------------------------------ extra: real signer / writable checks (stranger pays) + odd NAV, 128-bit product
/** the first run's "owner not signer" / "close owner read-only" rows had the owner = the fee payer (the runtime merges
 *  signer / writable into the meta): here the STRANGER pays, the funder (owner) does not sign / signs as a read-only key.
 *  Z twins: $5,000 each on M2's delayed buffer pool + an odd core DepositBuffer donation -> exitCapPayout =
 *  floor(5e9 * nav / tot) with a product > 2^64 (AnTT's 128-bit mulDiv path) and a non-zero remainder. */
async function extraSetup() {
  if (st.live !== "lean") throw new Error("extra-setup needs lean");
  const S = stranger();
  if ((await conn.getBalance(S.publicKey, "confirmed")) < 10_000_000) await ok("fund the stranger 0.02 SOL (fee payer of the signer cases)", [SystemProgram.transfer({ fromPubkey: O, toPubkey: S.publicKey, lamports: 20_000_000 })]);
  if (!st.extraMint) { await ok("mint 10,010 test USDC to the funder", [createMintToInstruction(MINT(), fTok(), O, 10_010_000_000n)]); st.extraMint = true; save(); }
  if (!st.receipts.YL) await newReceipts(POOLS.M1buf, ["YL", "YA"], 1_000_000n);
  if (!st.receipts.ZL) await newReceipts(POOLS.M2buf, ["ZL", "ZA"], 5_000_000_000n);
  if (!st.donated) { await ok("core DepositBuffer $1.234567 onto M2 (NAV per share != 1)", [depositBuffer(P(), VA(), { market: mk(POOLS.M2buf), depositor: O, sourceToken: fTok(), amount: 1_234_567n })]); st.donated = true; save(); }
  const pl = parseInsPool((await acct(conn, poolKey(POOLS.M2buf)))!), m = parseMarket((await acct(conn, mk(POOLS.M2buf)))!);
  const sh = parseModuleInsReceipt((await acct(conn, new PublicKey(st.receipts.ZL.key)))!).shares, nav = m.buffer ?? 0n;
  st.zExpect = { shares: sh.toString(), nav: nav.toString(), tot: pl.totalShares.toString(), cap: ((sh * nav) / pl.totalShares).toString(), rem: ((sh * nav) % pl.totalShares).toString(), productGt2p64: sh * nav >= 1n << 64n }; save();
  say(`  Z: shares ${sh}, nav ${nav}, totalShares ${pl.totalShares}: expected cap floor = ${st.zExpect.cap} (remainder ${st.zExpect.rem}; product ${sh * nav} ${sh * nav >= 1n << 64n ? ">=" : "<"} 2^64)`);
  say(`conservation: ${(await conservation(conn, P(), DEX())).line}`);
}
async function extraRun(impl: "lean" | "antt") {
  const t = impl === "lean" ? "L" : "A", S = stranger(), y = new PublicKey(st.receipts[`Y${t}`].key), z = new PublicKey(st.receipts[`Z${t}`].key);
  await row(impl, "y request, owner NOT signer (stranger pays)", `Y${t}`, [withKeys(insRequestWithdraw(INSM(), { ...base(POOLS.M1buf), receipt: y, shares: 1n }), (k) => { k[2] = { ...k[2], isSigner: false }; return k; })], [], "", S);
  await row(impl, "y cancel, owner NOT signer (stranger pays)", `Y${t}`, [withKeys(insCancelWithdraw(INSM(), { receipt: y, owner: O }), (k) => { k[1] = { ...k[1], isSigner: false }; return k; })], [], "", S);
  await row(impl, "y close, owner NOT signer (stranger pays)", `Y${t}`, [withKeys(insCloseReceipt(INSM(), { receipt: y, owner: O }), (k) => { k[1] = { ...k[1], isSigner: false }; return k; })], [], "", S);
  await row(impl, "y close, owner signs READ-ONLY (stranger pays)", `Y${t}`, [withKeys(insCloseReceipt(INSM(), { receipt: y, owner: O }), (k) => { k[1] = { ...k[1], isSigner: true, isWritable: false }; return k; })], [funder], "", S);
  await row(impl, "y request, receipt READ-ONLY", `Y${t}`, [withKeys(insRequestWithdraw(INSM(), { ...base(POOLS.M1buf), receipt: y, shares: 1n }), (k) => { k[1] = { ...k[1], isWritable: false }; return k; })]);
  const sh = parseModuleInsReceipt((await acct(conn, z))!).shares;
  const r = await row(impl, "z request all at odd NAV (128-bit product)", `Z${t}`, [insRequestWithdraw(INSM(), { ...base(POOLS.M2buf), receipt: z, shares: sh })]);
  say(`    exitCapPayout ${r.receiptParsed?.exitCapPayout} (expected floor ${st.zExpect.cap}) ${String(r.receiptParsed?.exitCapPayout) === st.zExpect.cap ? "OK" : "MISMATCH"}`);
  say(`conservation: ${(await conservation(conn, P(), DEX())).line}`);
}
async function extraCleanup() {
  if (st.live !== "lean") throw new Error("extra-cleanup needs lean");
  for (const n of ["ZL", "ZA", "YL", "YA"]) {
    const r = st.receipts[n], p = POOLS[r.pool], k = new PublicKey(r.key), b = await acct(conn, k);
    if (!b) continue;
    const rc = parseModuleInsReceipt(b);
    if (rc.shares > 0n) {
      if (p.delay > 0n) while (BigInt(await conn.getSlot("confirmed")) < rc.withdrawUnlockSlot + 1n) await sleep(1500);
      const b0 = BigInt((await conn.getTokenAccountBalance(fTok())).value.amount);
      await row("lean", `withdraw ${n} (op 2, lean)`, n, [insWithdraw(INSM(), VA(), { ...base(p), receipt: k, destToken: fTok(), burnShares: rc.shares })]);
      say(`    paid ${BigInt((await conn.getTokenAccountBalance(fTok())).value.amount) - b0} atoms for ${rc.shares} shares (cap ${rc.exitCapPayout})`);
    }
    await ok(`${n}: CloseReceipt`, [insCloseReceipt(INSM(), { receipt: k, owner: O })]);
  }
  for (const p of [POOLS.M1buf, POOLS.M2buf]) { const pl = parseInsPool((await acct(conn, poolKey(p)))!), m = parseMarket((await acct(conn, mk(p)))!); say(`  pool ${p.tag}: totalShares ${pl.totalShares}, market buffer ${m.buffer}`); }
  await verifyCode(INSM(), ELF.lean, "insurance (lean, final)");
  say(`conservation: ${(await conservation(conn, P(), DEX())).line}`);
  say(`funder test-USDC now $${U(BigInt((await conn.getTokenAccountBalance(fTok())).value.amount))}`);
  st.balanceEnd2 = await conn.getBalance(O, "confirmed"); save();
  say(`funder SOL: start ${st.balanceStart / 1e9}, now ${st.balanceEnd2 / 1e9}, delta ${(st.balanceEnd2 - st.balanceStart) / 1e9} (shared wallet: indicative); our recorded tx fees ${st.fees / 1e9} SOL (excl. the solana CLI's deploy / upgrade fees)`);
}

// ------------------------------------------------------------------ compare
function compare() {
  const rows = fs.readFileSync(ROWS, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const lean = new Map<string, any>(), antt = new Map<string, any>();
  for (const r of rows) (r.impl === "lean" ? lean : antt).set(r.label, r);
  const res = (r: any) => (r ? (r.ok ? "ok" : r.code !== null ? `err ${r.code}` : `err ${r.err}`) : "-");
  const lines = ["| step | lean | AnTT | CU lean / AnTT | events lean | events AnTT | receipt post-state | pool untouched | logs equal |", "|---|---|---|---|---|---|---|---|---|"];
  let mism = 0;
  for (const label of [...new Set([...lean.keys(), ...antt.keys()])]) {
    const a = lean.get(label), b = antt.get(label);
    if (!a || !b) { lines.push(`| ${label} | ${res(a)} | ${res(b)} | ${a?.cu?.join("/") ?? "-"} / ${b?.cu?.join("/") ?? "-"} | ${a?.evNorm?.join(" ") ?? "-"} | ${b?.evNorm?.join(" ") ?? "-"} | (one side only) | | |`); continue; }
    const same = { st: a.ok === b.ok && a.code === b.code && a.err === b.err, ev: J(a.evNorm) === J(b.evNorm), rc: a.receiptNorm === b.receiptNorm, pool: a.poolUnchanged === b.poolUnchanged, logs: J(a.progLogs.map(normLog(a))) === J(b.progLogs.map(normLog(b))) };
    const all = same.st && same.ev && same.rc && same.pool && same.logs; if (!all) mism++;
    lines.push(`| ${label} | ${res(a)} | ${res(b)}${same.st ? "" : " **DIFF**"} | ${a.cu.join("/")} / ${b.cu.join("/")} | ${a.evNorm.join(" ") || "-"} | ${b.evNorm.join(" ") || "-"}${same.ev ? "" : " **DIFF**"} | ${same.rc ? "same" : `**DIFF** lean ${a.receiptNorm} / antt ${b.receiptNorm}`} | ${a.poolUnchanged}/${b.poolUnchanged} | ${same.logs ? "yes" : "**no**"} |`);
  }
  lines.push("", `${mism} mismatching step(s) of ${[...lean.keys()].filter((k) => antt.has(k)).length} paired`, "", "Notes:",
    "- `k0 request owner not signer [hand]` and `k0/k1/x close owner read-only [hand]` are MIS-SPECIFIED: the owner is also the fee payer, so the runtime merges signer / writable into its meta. They ran as a 1-share request and a normal close (identically on both). Knock-ons: `k0 S1 request half` -> 514 (a request was pending), `S5 close` -> runtime IllegalOwner (the receipt was already closed). The real checks are the `y ... (stranger pays)` rows.",
    "- `[close, cancel] same tx`: err index 2 (ComputeBudget is ix 0) = the cancel sees a non-INSR magic after the close in the same tx -> 100. It shows the close's writes are visible to the next instruction and both binaries agree; it does NOT distinguish which tombstone constant was written.",
    "- RequestWithdraw rows other than `z ...` run at NAV 1:1 with a product < 2^64; `z request all at odd NAV` exercises floor + the 128-bit product.");
  console.log(lines.join("\n"));
  fs.writeFileSync(`${OUT}/compare.md`, lines.join("\n") + "\n");
}
/** a log line with the row's tx slot and slot + DELAY (RequestWithdraw's unlock) written symbolically */
const normLog = (r: any) => (l: string) => { let s = l; for (const [n, v] of ([[`slot+delay`, r.slot + Number(DELAY)], [`slot`, r.slot]] as [string, number][])) s = s.split(`0x${Number(v).toString(16)},`).join(`<${n}>,`).replace(new RegExp(`0x${Number(v).toString(16)}$`), `<${n}>`); return s; };

// ------------------------------------------------------------------ main
(async () => {
  const cmd = process.argv[2];
  if (cmd !== "compare") await devnet();
  if (cmd === "deploy") await deploy();
  else if (cmd === "receipts") await receipts();
  else if (cmd === "run-lean") await scenario("lean");
  else if (cmd === "run-antt") await scenario("antt");
  else if (cmd === "to-antt") await upgradeIns("antt");
  else if (cmd === "to-lean" || cmd === "restore") await upgradeIns("lean");
  else if (cmd === "withdraw") await withdrawAll();
  else if (cmd === "close-lean") await closeRun("lean");
  else if (cmd === "close-antt") await closeRun("antt");
  else if (cmd === "cleanup") await cleanup();
  else if (cmd === "extra-setup") await extraSetup();
  else if (cmd === "extra-lean") await extraRun("lean");
  else if (cmd === "extra-antt") await extraRun("antt");
  else if (cmd === "extra-cleanup") await extraCleanup();
  else if (cmd === "compare") compare();
  else throw new Error("usage: _antt-ins-swap-devnet.ts deploy|receipts|run-lean|to-antt|run-antt|to-lean|withdraw|close-lean|close-antt|cleanup|compare|restore");
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 2000)); process.exit(1); });
