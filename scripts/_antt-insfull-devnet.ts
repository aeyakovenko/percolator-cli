/** DEVNET ONLY. End-to-end test #2: the FULL AnTT-compiled InsuranceModule (svm-antt b689e55 `insFullElf`, ops 0-5,
 *  sha256 74d8793f..., 180,592 B) swapped IN PLACE for the lean-built insurance_module.so (percolator-lean ea503af) on
 *  the stack of test #1 (scripts/_antt-ins-swap-devnet.ts: percolator DCsAd2..., insurance 4if5gP..., upgradeable by
 *  the funder), driven by the UNCHANGED client library (src/lean). Every row is run on four "sides" of identical
 *  fresh markets, so the lean and the AnTT runs see the same numbers:
 *      ML  : part 1 + part 2 under lean          (the control)
 *      MA  : part 1 + part 2 under AnTT
 *      MX2 : part 1 under lean,  part 2 under AnTT  (cross: lean-made pools / receipts operated by AnTT)
 *      MX1 : part 1 under AnTT,  part 2 under lean  (cross: AnTT-made pools / receipts operated by lean)
 *  A side = two markets Ma (insurance pool kind 0 with withdraw delay D + buffer pool kind 1 instant) and Mb (insurance
 *  pool instant + buffer pool with delay D), three users U1..U3 (owners; U1 also pays InitPool's rent), receipts.
 *    part 1  InitPool (errors + the four pools + double init), Deposit (errors, both kinds, uneven amounts, core
 *            donations so NAV/share != 1, minShares, a $5,000 deposit for the > 2^64 products), queued requests
 *    part 2  Withdraw on the instant pools (errors, partial, minPayout), the queue on the delayed pools (511 / 512 /
 *            513, cancel, re-request, cap that binds after a donation, matured cross-binary requests, 128-bit
 *            request + withdraw), CloseReceipt (509, stranger, all)
 *  Phases (run.sh <phase>):  setup (lean live: users, mint2, 8 markets, receipt accounts) -> lean (ML p1, MX2 p1, ML p2)
 *    -> extend (insurance programdata to 180,592 B) -> to-antt -> antt (MA p1, MX1 p1, MX2 p2, MA p2) -> to-lean
 *    -> lean2 (MX1 p2) -> cleanup (sweep users, nothing live) -> compare.   restore = to-lean (idempotent).
 *  Rows record status, error, CU of every program, all log lines (normalized: keys -> names, the tx slot / slot + D ->
 *  <S> / <S+D>), the Core and module events and the 8-byte-word deltas of every touched account (pool / receipt /
 *  market / user token accounts absolute, Dex / vault / funder ATA as numeric deltas). Genesis asserted before every
 *  signature; the Helius key and keypairs are never printed. */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, type Connection } from "@solana/web3.js";
import { MINT_SIZE, TOKEN_PROGRAM_ID, createInitializeMint2Instruction, createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAssociatedTokenAddressSync,
  createTransferInstruction, createCloseAccountInstruction } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { assertCluster, maskSecrets, depositBuffer, depositInsurance, writeSecretFile, deriveDexVault, createMarket, parseMarket, parseInsPool, parseModuleInsReceipt, insInitPool, insDeposit, insWithdraw,
  insRequestWithdraw, insCancelWithdraw, insCloseReceipt, deriveInsPool, decodeSolLog64, insDepositMint, insPoolView, insQueuedWithdrawPayout, discoverModuleInsReceipts, MARKET_SIZE, MODULE_INS_RECEIPT_SIZE, POS_SCALE,
  type InsPoolKind, type VaultAccounts } from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, sendNoPreflight, acct, conservation, programCodeHash, sleep } from "./_lean-lib.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = `${REPO}/lean-devnet/antt-insfull-ea503af`, STATE = `${OUT}/state.json`, ROWS = `${OUT}/rows.jsonl`;
const STACK = `${REPO}/lean-devnet/antt-ins-ea503af/state.json`;   // test #1's stack (read only)
const ELF = { lean: `${REPO}/antt-elf/insurance_module.so`, antt: `${REPO}/antt-elf/antt-insfull.so` };
const EXPECT_ANTT_SHA = "74d8793fdfab5d5eeecbb8d2e8d90fe0698700cb87cdd9ed117150cede1ccf45";
const KEYS0 = `${HOME}/.config/solana/antt-ins-swap-devnet`, KEYS = `${KEYS0}/insfull`, FUNDER = `${HOME}/.config/solana/id.json`;
const SOLANA = process.env.SOLANA_CLI ?? `${HOME}/.local/agave-latest/bin/solana`;
const D = 150n;          // withdraw delay of the delayed pools (slots)
const CU = 1_400_000;
const RPC = process.env.SOLANA_RPC_URL ?? "";
if (!/devnet/.test(RPC) || /mainnet/.test(RPC)) throw new Error("SOLANA_RPC_URL must be a devnet URL");
const conn: Connection = makeConn(RPC);
const funder = loadKp(FUNDER), O = funder.publicKey;
const say = (l: string) => console.log(maskSecrets(l));
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync(KEYS, { recursive: true, mode: 0o700 });
const stack = JSON.parse(fs.readFileSync(STACK, "utf8"));
const st: any = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { sides: {}, fees: 0, swaps: [] };
const save = () => fs.writeFileSync(STATE, JSON.stringify(st, null, 1) + "\n");
const key = (name: string): Keypair => { const f = `${KEYS}/${name}.json`; if (!fs.existsSync(f)) writeSecretFile(f, JSON.stringify(Array.from(Keypair.generate().secretKey))); return loadKp(f); };
const J = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v instanceof PublicKey ? v.toBase58() : v));
async function devnet() { await assertCluster(conn, "devnet"); }
async function retry<T>(f: () => Promise<T>, what: string): Promise<T> {
  for (let i = 0; ; i++) { try { return await f(); } catch (e) { if (i >= 6) throw e; say(`  (${what}: ${maskSecrets(String((e as Error)?.message ?? e)).slice(0, 120)}; retry ${i + 1})`); await sleep(1500 * (i + 1)); } }
}
const getAcc = (k: PublicKey) => retry(() => conn.getAccountInfo(k, "confirmed"), "getAccountInfo");
const getSlot = () => retry(() => conn.getSlot("confirmed"), "getSlot");

// ------------------------------------------------------------------ the stack (test #1's programs, dex, mint)
const P = new PublicKey(stack.percolator), INSM = new PublicKey(stack.insuranceModule), DEX = new PublicKey(stack.dex), MINT = new PublicKey(stack.mint);
const VAULT = deriveDexVault(P, DEX)[0];
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: VAULT };
const ata = (owner: PublicKey, mint = MINT) => getAssociatedTokenAddressSync(mint, owner);
const stranger = () => loadKp(`${KEYS0}/stranger.json`);
type Impl = "lean" | "antt";
type SideName = "ML" | "MA" | "MX1" | "MX2";
const SIDES: SideName[] = ["ML", "MA", "MX1", "MX2"];
type PoolName = "Ma.ins" | "Ma.buf" | "Mb.ins" | "Mb.buf";
const POOLS: Record<PoolName, { m: "Ma" | "Mb"; kind: InsPoolKind; delay: bigint }> = {
  "Ma.ins": { m: "Ma", kind: 0, delay: D }, "Ma.buf": { m: "Ma", kind: 1, delay: 0n }, "Mb.ins": { m: "Mb", kind: 0, delay: 0n }, "Mb.buf": { m: "Mb", kind: 1, delay: D },
};
const USERS = ["U1", "U2", "U3"] as const;
type UserName = (typeof USERS)[number];
/** the receipts every side gets (each one receives a successful deposit, so every one can be closed at the end) */
const RECEIPTS: [UserName, PoolName][] = [["U1", "Ma.ins"], ["U1", "Ma.buf"], ["U1", "Mb.ins"], ["U1", "Mb.buf"], ["U2", "Ma.ins"], ["U2", "Ma.buf"], ["U2", "Mb.ins"], ["U2", "Mb.buf"], ["U3", "Ma.ins"], ["U3", "Mb.buf"]];

class Side {
  constructor(readonly name: SideName) {}
  get s() { return st.sides[this.name]; }
  market(m: "Ma" | "Mb") { return new PublicKey(this.s.markets[m]); }
  user(u: UserName) { return key(`${this.name}-${u}`); }
  pool(p: PoolName) { const d = POOLS[p]; return deriveInsPool(INSM, this.market(d.m), 0n, d.delay, d.kind); }
  rk(u: UserName, p: PoolName) { return key(`${this.name}-R-${u}-${p}`); }
  base(p: PoolName, owner: PublicKey) { const d = POOLS[p]; return { market: this.market(d.m), owner, percolatorProgram: P, poolCooldownSlots: 0n, poolWithdrawDelaySlots: d.delay, poolKind: d.kind }; }
  /** symbolic name -> key: what is normalized in account bytes and logs */
  names(): [string, PublicKey][] {
    const n: [string, PublicKey][] = [["F", O], ["F.ata", ata(O)], ["S", stranger().publicKey], ["P", P], ["INS", INSM], ["DEX", DEX], ["MINT", MINT], ["VAULT", VAULT],
      ["SYS", SystemProgram.programId], ["TOKEN", TOKEN_PROGRAM_ID]];
    if (st.mint2) n.push(["MINT2", new PublicKey(st.mint2)]);
    if (!this.s?.markets) return n;
    for (const m of ["Ma", "Mb"] as const) n.push([m, this.market(m)]);
    for (const p of Object.keys(POOLS) as PoolName[]) n.push([p, this.pool(p)[0]]);
    for (const u of USERS) { n.push([u, this.user(u).publicKey], [`${u}.ata`, ata(this.user(u).publicKey)]); }
    for (const [u, p] of RECEIPTS) n.push([`R.${u}.${p}`, this.rk(u, p).publicKey]);
    return n;
  }
}
const side = (n: SideName) => new Side(n);

// ------------------------------------------------------------------ which binary is live (from the chain)
async function liveImpl(): Promise<Impl | "?"> {
  for (const impl of ["antt", "lean"] as Impl[]) {
    const b = fs.readFileSync(ELF[impl]), h = await retry(() => programCodeHash(conn, INSM, b.length), "programCodeHash");
    if (h?.sha256 === sha(b) && h.restZero) return impl;
  }
  return "?";
}
async function requireLive(impl: Impl) { const l = await liveImpl(); if (l !== impl) throw new Error(`${impl} expected on ${INSM.toBase58()}, chain has ${l}`); }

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

// ------------------------------------------------------------------ program swaps
function solana(args: string[]) {
  const r = spawnSync(SOLANA, [...args, "-u", RPC, "-k", FUNDER], { encoding: "utf8", maxBuffer: 1 << 24 });
  const out = maskSecrets(`${r.stdout ?? ""}\n${r.stderr ?? ""}`);
  for (const l of out.split("\n").filter((x) => /^(Program Id|Signature|Error|error|Extended)/i.test(x.trim()))) say(`    ${l.trim()}`);
  if (r.status !== 0) throw new Error(`solana ${args[0]} ${args[1]} failed (exit ${r.status}): ${out.slice(-600)}`);
  return out;
}
async function programData(): Promise<{ addr: PublicKey; lamports: number; codeLen: number }> {
  const p = (await getAcc(INSM))!, pd = new PublicKey(p.data.subarray(4, 36)), a = (await getAcc(pd))!;
  return { addr: pd, lamports: a.lamports, codeLen: a.data.length - 45 };
}
async function extend() {
  await devnet();
  const need = fs.statSync(ELF.antt).size, pd0 = await programData();
  if (pd0.codeLen >= need) { say(`insurance programdata already ${pd0.codeLen} B >= ${need} B`); return; }
  const bal0 = await conn.getBalance(O, "confirmed");
  say(`== EXTEND insurance programdata ${pd0.addr.toBase58()} from ${pd0.codeLen} B by ${need - pd0.codeLen} B (lamports ${pd0.lamports})`);
  solana(["program", "extend", INSM.toBase58(), String(need - pd0.codeLen)]);
  let pd1 = await programData();
  for (let i = 0; i < 20 && pd1.codeLen < need; i++) { await sleep(1000); pd1 = await programData(); }
  const bal1 = await conn.getBalance(O, "confirmed");
  st.extend = { fromLen: pd0.codeLen, toLen: pd1.codeLen, programDataLamportsBefore: pd0.lamports, programDataLamportsAfter: pd1.lamports, rentLamports: pd1.lamports - pd0.lamports, funderDelta: bal1 - bal0 }; save();
  say(`  programdata now ${pd1.codeLen} B, lamports ${pd1.lamports} (+${(pd1.lamports - pd0.lamports) / 1e9} SOL rent, locked in the programdata until the program is closed); funder delta ${(bal1 - bal0) / 1e9} SOL`);
  const s = await getSlot(); while ((await getSlot()) < s + 3) await sleep(500);
}
async function upgradeIns(to: Impl) {
  await devnet();
  const cur = await liveImpl();
  if (cur === to) { say(`insurance program already ${to} (on-chain hash)`); return; }
  const b = fs.readFileSync(ELF[to]);
  if (to === "antt" && sha(b) !== EXPECT_ANTT_SHA) throw new Error(`antt ELF sha ${sha(b)} != ${EXPECT_ANTT_SHA}`);
  const pd = await programData();
  if (pd.codeLen < b.length) throw new Error(`programdata ${pd.codeLen} B < ${b.length} B: run 'extend' first`);
  const bal0 = await conn.getBalance(O, "confirmed"), s0 = await getSlot(), n = st.swaps.length + 1;
  say(`== UPGRADE insurance ${INSM.toBase58()} ${cur} -> ${to} (${path.basename(ELF[to])}, sha256 ${sha(b)}, ${b.length} B)`);
  const bufName = `insfull-buffer-${n}`; key(bufName);
  st.swaps.push({ n, to, fromSlot: s0, buffer: bufName, pending: true }); save();
  solana(["program", "deploy", ELF[to], "--program-id", `${KEYS0}/insurance_module.json`, "--buffer", `${KEYS}/${bufName}.json`, "--upgrade-authority", FUNDER, "--no-auto-extend"]);
  let h = await programCodeHash(conn, INSM, b.length);
  for (let i = 0; i < 30 && h?.sha256 !== sha(b); i++) { await sleep(1000); h = await programCodeHash(conn, INSM, b.length); }
  if (h?.sha256 !== sha(b) || !h.restZero || h.authority !== O.toBase58()) throw new Error(`insurance (${to}): on-chain ${h?.sha256} != ${sha(b)}`);
  const s1 = await getSlot(); while ((await getSlot()) < s1 + 3) await sleep(500);
  const bal1 = await conn.getBalance(O, "confirmed");
  Object.assign(st.swaps[n - 1], { slot: s1, funderDeltaLamports: bal1 - bal0, pending: false }); save();
  say(`  insurance ${INSM.toBase58()}: on-chain sha256 ${h.sha256} (${b.length} B of ${h.codeLen} B code space, rest zero), authority = the funder; swap #${n} at slot ${s1}; funder delta ${(bal1 - bal0) / 1e9} SOL (shared wallet: indicative)`);
}

// ------------------------------------------------------------------ setup (lean live; no module op is used here)
async function setup() {
  await devnet();
  st.balanceStart ??= await conn.getBalance(O, "confirmed"); save();
  const live = await liveImpl(); say(`insurance ${INSM.toBase58()} live: ${live}`);
  const aSha = sha(fs.readFileSync(ELF.antt)); say(`AnTT ELF ${ELF.antt}: sha256 ${aSha} (${fs.statSync(ELF.antt).size} B) ${aSha === EXPECT_ANTT_SHA ? "== expected" : "!= EXPECTED"}`);
  const rent = (n: number) => conn.getMinimumBalanceForRentExemption(n);
  const S = stranger();
  if ((await conn.getBalance(S.publicKey, "confirmed")) < 20_000_000) await ok("fund the stranger to 0.03 SOL", [SystemProgram.transfer({ fromPubkey: O, toPubkey: S.publicKey, lamports: 30_000_000 - (await conn.getBalance(S.publicKey, "confirmed")) })]);
  if (!st.mint2) {
    const m = key("mint2");
    await ok("a second test mint (wrong-mint cases)", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: m.publicKey, lamports: await rent(MINT_SIZE), space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }),
      createInitializeMint2Instruction(m.publicKey, 6, O, null)], [m]);
    st.mint2 = m.publicKey.toBase58(); save();
  }
  for (const n of SIDES) {
    st.sides[n] ??= {}; const sd = side(n);
    // users: SOL for InitPool rent + their own ATA with test USDC (U3: $5,010 for the > 2^64 deposit)
    if (!sd.s.usersFunded) {
      const ixs: TransactionInstruction[] = [];
      for (const u of USERS) {
        const k = sd.user(u).publicKey;
        ixs.push(SystemProgram.transfer({ fromPubkey: O, toPubkey: k, lamports: 20_000_000 }), createAssociatedTokenAccountIdempotentInstruction(O, ata(k), k, MINT),
          createMintToInstruction(MINT, ata(k), O, u === "U3" ? 5_010_000_000n : 20_000_000n));
      }
      await ok(`${n}: users U1..U3 (0.02 SOL + ATA + test USDC each)`, ixs);
      sd.s.usersFunded = true; save();
    }
    sd.s.markets ??= {};
    for (const m of ["Ma", "Mb"] as const) {
      if (sd.s.markets[m]) continue;
      const kp = key(`${n}-${m}`), mk = kp.publicKey;
      const [ins, buf] = m === "Ma" ? [POOLS["Ma.ins"], POOLS["Ma.buf"]] : [POOLS["Mb.ins"], POOLS["Mb.buf"]];
      const params = { initPrice: 100_000_000n, imBps: 2000n, mmBps: 1000n, liqFeeBps: 50n, tradeFeeBps: 0n, maxMoveBps: 5n, maxOi: 1_000_000n * POS_SCALE, maxStaleness: 9000n, minMm: 1_000_000n, maxFrontBps: 0n,
        insuranceAuth: deriveInsPool(INSM, mk, 0n, ins.delay, 0)[0], bufferAuth: deriveInsPool(INSM, mk, 0n, buf.delay, 1)[0] };
      await ok(`${n}.${m}: CreateMarket (insuranceAuth = ins pool delay ${ins.delay}, bufferAuth = buf pool delay ${buf.delay}; NO InitPool)`, [
        SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mk, lamports: await rent(MARKET_SIZE), space: MARKET_SIZE, programId: P }),
        createMarket(P, { dex: DEX, market: mk, mint: MINT, oracleAuth: O, params })], [kp]);
      sd.s.markets[m] = mk.toBase58(); save();
    }
    if (!sd.s.receiptsCreated) {
      const lam = await rent(MODULE_INS_RECEIPT_SIZE);
      for (let i = 0; i < RECEIPTS.length; i += 5) {
        const chunk = RECEIPTS.slice(i, i + 5), ks = chunk.map(([u, p]) => sd.rk(u, p));
        await ok(`${n}: receipt accounts ${chunk.map(([u, p]) => `${u}@${p}`).join(", ")} (136 B, owner = the module, zeroed)`,
          ks.map((k) => SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: lam, space: MODULE_INS_RECEIPT_SIZE, programId: INSM })), ks);
      }
      sd.s.receiptsCreated = true; save();
    }
  }
  for (const n of SIDES) { const sd = side(n); sd.s.marketIds = {}; for (const m of ["Ma", "Mb"] as const) sd.s.marketIds[m] = parseMarket((await acct(conn, sd.market(m)))!).marketId.toString(); }
  save();
  say(`markets: ${SIDES.map((n) => `${n} ${JSON.stringify(st.sides[n].marketIds)}`).join("; ")}`);
  say(`conservation: ${(await conservation(conn, P, DEX)).line}`);
}

// ------------------------------------------------------------------ one recorded row
const PAD = (b: Buffer) => (b.length % 8 ? Buffer.concat([b, Buffer.alloc(8 - (b.length % 8))]) : b);
const DELTA_MODE = new Set(["DEX", "VAULT", "F.ata"]);
function symbolize(b: Buffer, names: [string, PublicKey][], isPool: boolean): Buffer {
  const c = Buffer.from(b);
  if (isPool && c.length > 5) c[4] = 0;   // the bump: per address
  for (const [n, k] of names) {
    const kb = k.toBuffer(), ph = crypto.createHash("sha256").update(`K:${n}`).digest();
    for (let i = c.indexOf(kb); i >= 0; i = c.indexOf(kb, i + 32)) ph.copy(c, i);
  }
  return c;
}
interface Ctx { slot: bigint; mids: Map<bigint, string>; bumps: Set<bigint> }
/** slots -> <S> / <S+D>; marketIds only where `mid` (pool @160, events): elsewhere a small number is a number */
const nv = (v: bigint, x: Ctx, mid = false) => (v === x.slot ? "<S>" : v === x.slot + D ? "<S+D>" : mid && x.mids.has(v) ? `<MID:${x.mids.get(v)}>` : `0x${v.toString(16)}`);
function delta(name: string, pre: { data: Buffer; lamports: number } | null, post: { data: Buffer; lamports: number } | null, names: [string, PublicKey][], x: Ctx): string[] {
  if (!pre && !post) return [];
  const out: string[] = [];
  if (!pre) out.push("created"); if (!post) out.push("gone");
  const isPool = /^M[ab]\.(ins|buf)$/.test(name);
  const a = PAD(symbolize(pre?.data ?? Buffer.alloc(post!.data.length), names, isPool)), b = PAD(symbolize(post?.data ?? Buffer.alloc(pre!.data.length), names, isPool));
  if (a.length !== b.length) out.push(`len ${pre?.data.length}->${post?.data.length}`);
  const n = Math.max(a.length, b.length), A = Buffer.concat([a, Buffer.alloc(n - a.length)]), B = Buffer.concat([b, Buffer.alloc(n - b.length)]);
  const dm = DELTA_MODE.has(name);
  for (let o = 0; o < n; o += 8) {
    const va = A.readBigUInt64LE(o), vb = B.readBigUInt64LE(o);
    if (va !== vb) out.push(dm ? `@${o}:${vb - va >= 0n ? "+" : ""}${vb - va}` : `@${o}=${nv(vb, x, isPool && o === 160)}`);
  }
  const la = pre?.lamports ?? 0, lb = post?.lamports ?? 0;
  if (la !== lb) out.push(`lamports ${lb - la >= 0 ? "+" : ""}${lb - la}`);
  return out;
}
function normLogs(logs: string[], names: [string, PublicKey][], x: Ctx): string[] {
  return logs.filter((l) => !/ consumed \d+ of \d+ compute units$/.test(l)).map((l) => {
    let s = l;
    for (const [n, k] of names) s = s.split(k.toBase58()).join(`<${n}>`);
    return s.replace(/0x[0-9a-f]+/g, (h) => { const v = BigInt(h); return v === x.slot ? "<S>" : v === x.slot + D ? "<S+D>" : x.mids.has(v) && v > 0n ? `<MID:${x.mids.get(v)}>` : x.bumps.has(v) && /^Program log: 0x33,/.test(l) ? "<bump>" : h; });
  });
}
async function txInfo(sig: string) {
  for (let i = 0; i < 80; i++) { const t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null); if (t) return t; await sleep(750); }
  throw new Error(`getTransaction(${sig}) never answered`);
}
/** the tracked accounts of a row (by symbolic name): defaults = market(s), pool(s), receipt(s), their owners and ATAs, Dex, vault, funder ATA */
async function snapAccounts(names: [string, PublicKey][], track: string[]) {
  const m = new Map(names), keys = track.map((t) => m.get(t)!);
  const infos = await retry(() => conn.getMultipleAccountsInfo(keys, "confirmed"), "getMultipleAccountsInfo");
  return new Map(track.map((t, i) => [t, infos[i] ? { data: Buffer.from(infos[i]!.data), lamports: infos[i]!.lamports } : null]));
}
let curImpl: Impl | null = null, curPart = 0;
async function row(sd: Side, label: string, ixs: TransactionInstruction[], o: { signers?: Keypair[]; payer?: Keypair; track?: string[]; note?: string } = {}) {
  await devnet();
  const names = sd.names(), track = [...new Set([...(o.track ?? []), "DEX", "VAULT", "F.ata"])];
  if ((st.done[`${sd.name}|${label}`])) { say(`  [${sd.name}] ${label}: already recorded, skip`); return st.done[`${sd.name}|${label}`]; }
  const pre = await snapAccounts(names, track);
  let res: Awaited<ReturnType<typeof sendNoPreflight>> | null = null;
  for (let i = 0; i < 5 && !res; i++) {
    try { res = await sendNoPreflight(conn, o.payer ?? funder, ixs, o.signers ?? [], CU); }
    catch (e) { const m = String((e as Error)?.message ?? e); if (/expired without landing/.test(m)) { say(`  (${label}: expired without landing, resend)`); continue; } if (i < 4 && /fetch|ECONN|429|5\d\d|timeout|socket/i.test(m)) { await sleep(2000); continue; } throw e; }
  }
  const t = await txInfo(res!.sig), logs = t.meta?.logMessages ?? [];
  st.fees += t.meta?.fee ?? 0;
  const post = await snapAccounts(names, track);
  const x: Ctx = { slot: BigInt(t.slot), mids: new Map(Object.entries(sd.s.marketIds ?? {}).map(([m, v]) => [BigInt(v as string), m])), bumps: new Set((Object.keys(POOLS) as PoolName[]).map((p) => BigInt(sd.pool(p)[1]))) };
  const nameOf = new Map(names.map(([n, k]) => [k.toBase58(), n]));
  const cu = logs.map((l) => /^Program (\S+) consumed (\d+) of/.exec(l)).filter(Boolean).map((m) => `${nameOf.get(m![1]) ?? m![1].slice(0, 6)}:${m![2]}`);
  const ev = (prog: PublicKey) => decodeSolLog64(logs, { program: prog }).map((e) => `${e.tag}(${e.args.map((a) => nv(a, x, true)).join(",")})`);
  const deltas: Record<string, string[]> = {};
  for (const tname of track) { const d = delta(tname, pre.get(tname)!, post.get(tname)!, names, x); if (d.length) deltas[tname] = d; }
  const out = { type: "row", side: sd.name, part: curPart, impl: curImpl, label, sig: res!.sig, slot: t.slot, ok: res!.ok, code: res!.code, err: res!.err, cu,
    insEvents: ev(INSM), coreEvents: ev(P), logs: normLogs(logs, names, x), deltas, fee: t.meta?.fee ?? 0, note: o.note ?? "" };
  fs.appendFileSync(ROWS, J(out) + "\n");
  (st.done ??= {})[`${sd.name}|${label}`] = { ok: out.ok, code: out.code, err: out.err, sig: out.sig }; save();
  say(`  [${sd.name}/${curImpl}] ${label.padEnd(58)} ${out.ok ? "OK " : "ERR"} ${out.code ?? out.err ?? ""} cu ${cu.filter((c) => c.startsWith("INS") || c.startsWith("P:")).join(" ")} ${res!.sig}`);
  return out;
}
st.done ??= {};

// ------------------------------------------------------------------ hand-built instructions
const wK = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: true });
const rK = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: false });
function initData(o: { bump: number; cooldown: bigint; rent?: bigint; delay?: bigint; kind?: number; len?: number }) {
  const len = o.len ?? (o.kind !== undefined && o.kind !== 0 ? 27 : (o.delay ?? 0n) > 0n ? 26 : 18), d = Buffer.alloc(Math.max(len, 27));
  d.writeUInt8(0, 0); d.writeUInt8(o.bump, 1); d.writeBigUInt64LE(o.cooldown, 2); d.writeBigUInt64LE(o.rent ?? 2_060_160n, 10); d.writeBigUInt64LE(o.delay ?? 0n, 18); d.writeUInt8(o.kind ?? 0, 26);
  return d.subarray(0, len);
}
function initIx(a: { pool: PublicKey; payer: PublicKey; payerSigner?: boolean; market: PublicKey; dex?: PublicKey; mint?: PublicKey; perc?: PublicKey; sys?: PublicKey; data: Buffer }) {
  return new TransactionInstruction({ programId: INSM, keys: [wK(a.pool), wK(a.payer, a.payerSigner ?? true), rK(a.market), rK(a.dex ?? DEX), rK(a.mint ?? MINT), rK(a.perc ?? P), rK(a.sys ?? SystemProgram.programId)], data: a.data });
}
function withKeys(ix: TransactionInstruction, f: (k: TransactionInstruction["keys"]) => TransactionInstruction["keys"], data?: Buffer) {
  return new TransactionInstruction({ programId: ix.programId, keys: f(ix.keys.map((k) => ({ ...k }))), data: data ?? ix.data });
}

// ------------------------------------------------------------------ part 1: InitPool + Deposit + requests
const trackPool = (p: PoolName, extra: string[] = []) => [POOLS[p].m, p, ...extra];
async function part1(sd: Side) {
  const U = (u: UserName) => sd.user(u), R = (u: UserName, p: PoolName) => sd.rk(u, p).publicKey, S = stranger();
  const Ma = sd.market("Ma"), Mb = sd.market("Mb"), u1 = U("U1").publicKey;
  const [insPda, insBump] = sd.pool("Ma.ins");
  const tI = ["Ma", "Ma.ins", "U1"];
  const okInit = (p: PoolName, rent?: bigint) => insInitPool(INSM, { payer: u1, market: sd.market(POOLS[p].m), dex: DEX, quoteMint: MINT, percolatorProgram: P, cooldownSlots: 0n, withdrawDelaySlots: POOLS[p].delay, poolKind: POOLS[p].kind, rentLamports: rent });
  const u1s = { signers: [U("U1")] };
  // --- InitPool errors (Ma.ins: kind 0, delay D)
  await row(sd, "init Ma.ins: cooldown 7 (PDA != market.insuranceAuth)", [insInitPool(INSM, { payer: u1, market: Ma, dex: DEX, quoteMint: MINT, percolatorProgram: P, cooldownSlots: 7n, withdrawDelaySlots: D, poolKind: 0 })], { ...u1s, track: [...tI] });
  await row(sd, "init Ma.ins: percolatorProgram = token program [hand]", [initIx({ pool: insPda, payer: u1, market: Ma, perc: TOKEN_PROGRAM_ID, data: initData({ bump: insBump, cooldown: 0n, delay: D }) })], { ...u1s, track: tI });
  await row(sd, "init Ma.ins: dex = Mb [hand]", [initIx({ pool: insPda, payer: u1, market: Ma, dex: Mb, data: initData({ bump: insBump, cooldown: 0n, delay: D }) })], { ...u1s, track: tI });
  await row(sd, "init Ma.ins: quoteMint = MINT2", [insInitPool(INSM, { payer: u1, market: Ma, dex: DEX, quoteMint: new PublicKey(st.mint2), percolatorProgram: P, cooldownSlots: 0n, withdrawDelaySlots: D, poolKind: 0 })], { ...u1s, track: tI });
  await row(sd, "init Ma.ins: market = Mb with Ma's PDA [hand]", [initIx({ pool: insPda, payer: u1, market: Mb, data: initData({ bump: insBump, cooldown: 0n, delay: D }) })], { ...u1s, track: [...tI, "Mb"] });
  { const big = 1_512_001n, [pk, b] = deriveInsPool(INSM, Ma, big, D, 0);
    await row(sd, "init Ma.ins: cooldown 1,512,001 > max (own PDA) [hand]", [initIx({ pool: pk, payer: u1, market: Ma, data: initData({ bump: b, cooldown: big, delay: D }) })], { ...u1s, track: tI }); }
  { const [pk, b] = deriveInsPool(INSM, Ma, 0n, 1_512_001n, 0);
    await row(sd, "init Ma.ins: withdrawDelay 1,512,001 > max (own PDA) [hand]", [initIx({ pool: pk, payer: u1, market: Ma, data: initData({ bump: b, cooldown: 0n, delay: 1_512_001n }) })], { ...u1s, track: tI }); }
  await row(sd, "init Ma.ins: rentLamports 2,039,279 [hand]", [initIx({ pool: insPda, payer: u1, market: Ma, data: initData({ bump: insBump, cooldown: 0n, delay: D, rent: 2_039_279n }) })], { ...u1s, track: tI });
  await row(sd, "init Ma.ins: rentLamports 2,039,280 (< rent-exempt 2,060,160) [hand]", [initIx({ pool: insPda, payer: u1, market: Ma, data: initData({ bump: insBump, cooldown: 0n, delay: D, rent: 2_039_280n }) })], { ...u1s, track: tI });
  await row(sd, "init Ma.ins: bump + 1 [hand]", [initIx({ pool: insPda, payer: u1, market: Ma, data: initData({ bump: (insBump + 1) & 0xff, cooldown: 0n, delay: D }) })], { ...u1s, track: tI });
  await row(sd, "init Ma.buf: poolKind 2 [hand]", [initIx({ pool: sd.pool("Ma.buf")[0], payer: u1, market: Ma, data: initData({ bump: sd.pool("Ma.buf")[1], cooldown: 0n, kind: 2 }) })], { ...u1s, track: ["Ma", "Ma.buf", "U1"] });
  await row(sd, "init Ma.ins PDA with kind byte 1 [hand]", [initIx({ pool: insPda, payer: u1, market: Ma, data: initData({ bump: insBump, cooldown: 0n, delay: D, kind: 1 }) })], { ...u1s, track: tI });
  await row(sd, "init Ma.ins: 17-byte data [hand]", [initIx({ pool: insPda, payer: u1, market: Ma, data: initData({ bump: insBump, cooldown: 0n, len: 17 }) })], { ...u1s, track: tI });
  await row(sd, "init Ma.ins: 26-byte data with delay 0 (PDA has D) [hand]", [initIx({ pool: insPda, payer: u1, market: Ma, data: initData({ bump: insBump, cooldown: 0n, delay: 0n, len: 26 }) })], { ...u1s, track: tI });
  await row(sd, "init Ma.ins: system program = token program [hand]", [initIx({ pool: insPda, payer: u1, market: Ma, sys: TOKEN_PROGRAM_ID, data: initData({ bump: insBump, cooldown: 0n, delay: D }) })], { ...u1s, track: tI });
  { const [pk, b] = deriveInsPool(INSM, u1, 0n, D, 0);
    await row(sd, "init: market = wallet U1 (not a Core account) [hand]", [initIx({ pool: pk, payer: u1, market: u1, data: initData({ bump: b, cooldown: 0n, delay: D }) })], { ...u1s, track: ["U1"] }); }
  await row(sd, "init Ma.ins: payer U1 not signer (stranger pays) [hand]", [initIx({ pool: insPda, payer: u1, payerSigner: false, market: Ma, data: initData({ bump: insBump, cooldown: 0n, delay: D }) })], { payer: S, track: [...tI, "S"] });
  // --- the four pools
  for (const p of Object.keys(POOLS) as PoolName[]) await row(sd, `InitPool ${p} (kind ${POOLS[p].kind}, delay ${POOLS[p].delay})`, [okInit(p)], { ...u1s, track: [POOLS[p].m, p, "U1"] });
  await row(sd, "init Ma.ins again (double init)", [okInit("Ma.ins")], { ...u1s, track: tI });
  await row(sd, "init Ma.buf again, rent 3,000,000 (double init)", [okInit("Ma.buf", 3_000_000n)], { ...u1s, track: ["Ma", "Ma.buf", "U1"] });
  // --- Deposit errors on Ma.ins (U1's fresh receipt)
  const dep = (u: UserName, p: PoolName, amount: bigint, extra: { minShares?: bigint; receiptSigner?: boolean; receipt?: PublicKey; owner?: PublicKey; source?: PublicKey } = {}) =>
    insDeposit(INSM, VA, { ...sd.base(p, extra.owner ?? U(u).publicKey), receipt: extra.receipt ?? R(u, p), sourceToken: extra.source ?? ata(U(u).publicKey), amount, minShares: extra.minShares, receiptSigner: extra.receiptSigner ?? true });
  const tD = (u: UserName, p: PoolName, more: string[] = []) => [...trackPool(p), `R.${u}.${p}`, u, `${u}.ata`, ...more];
  const sgn = (u: UserName, p: PoolName) => [U(u), sd.rk(u, p)];
  await row(sd, "dep Ma.ins U1: first deposit 1000 atoms (<= dead shares)", [dep("U1", "Ma.ins", 1000n)], { signers: sgn("U1", "Ma.ins"), track: tD("U1", "Ma.ins") });
  await row(sd, "dep Ma.ins U1: amount 0 [hand]", [withKeys(dep("U1", "Ma.ins", 1n), (k) => k, Buffer.concat([Buffer.from([1]), Buffer.alloc(8)]))], { signers: sgn("U1", "Ma.ins"), track: tD("U1", "Ma.ins") });
  await row(sd, "dep Ma.ins U1: fresh receipt not signer", [dep("U1", "Ma.ins", 1_000_001n, { receiptSigner: false })], { signers: [U("U1")], track: tD("U1", "Ma.ins") });
  await row(sd, "dep Ma.ins U1: mint = MINT2 [hand]", [withKeys(dep("U1", "Ma.ins", 1_000_001n), (k) => { k[6] = rK(new PublicKey(st.mint2)); return k; })], { signers: sgn("U1", "Ma.ins"), track: tD("U1", "Ma.ins") });
  await row(sd, "dep Ma.ins U1: source = U2's ATA", [dep("U1", "Ma.ins", 1_000_001n, { source: ata(U("U2").publicKey) })], { signers: sgn("U1", "Ma.ins"), track: tD("U1", "Ma.ins", ["U2.ata"]) });
  await row(sd, "dep Ma.ins U1: owner not signer (stranger pays) [hand]", [withKeys(dep("U1", "Ma.ins", 1_000_001n), (k) => { k[2] = rK(k[2].pubkey); return k; })], { payer: S, signers: [sd.rk("U1", "Ma.ins")], track: tD("U1", "Ma.ins", ["S"]) });
  await row(sd, "dep Ma.ins U1: market = Mb [hand]", [withKeys(dep("U1", "Ma.ins", 1_000_001n), (k) => { k[4] = wK(Mb); return k; })], { signers: sgn("U1", "Ma.ins"), track: tD("U1", "Ma.ins", ["Mb"]) });
  await row(sd, "dep Ma.ins U1: vault = U2's ATA [hand]", [withKeys(dep("U1", "Ma.ins", 1_000_001n), (k) => { k[7] = wK(ata(U("U2").publicKey)); return k; })], { signers: sgn("U1", "Ma.ins"), track: tD("U1", "Ma.ins", ["U2.ata"]) });
  // --- U1 first deposits (one atom over the minimum on purpose: 1,000,001)
  for (const p of Object.keys(POOLS) as PoolName[]) await row(sd, `dep ${p} U1: $1.000001 (first)`, [dep("U1", p, 1_000_001n)], { signers: sgn("U1", p), track: tD("U1", p) });
  // --- core donations so NAV per share != 1 (ANYONE: op 8 insurance, op 24 buffer)
  for (const m of ["Ma", "Mb"] as const) {
    await row(sd, `core op 8 DepositInsurance $0.333333 -> ${m}`, [depositInsurance(P, VA, { market: sd.market(m), depositor: O, sourceToken: ata(O), amount: 333_333n })], { track: [m] });
    await row(sd, `core op 24 DepositBuffer $0.333333 -> ${m}`, [depositBuffer(P, VA, { market: sd.market(m), depositor: O, sourceToken: ata(O), amount: 333_333n })], { track: [m] });
  }
  for (const p of Object.keys(POOLS) as PoolName[]) await row(sd, `dep ${p} U2: $2.345679 (NAV != 1)`, [dep("U2", p, 2_345_679n)], { signers: sgn("U2", p), track: tD("U2", p) });
  await row(sd, "dep Ma.ins U3: 1 atom (mints 0 shares)", [dep("U3", "Ma.ins", 1n)], { signers: sgn("U3", "Ma.ins"), track: tD("U3", "Ma.ins") });
  await row(sd, "dep Ma.ins U3: $0.500000", [dep("U3", "Ma.ins", 500_000n)], { signers: sgn("U3", "Ma.ins"), track: tD("U3", "Ma.ins") });
  await row(sd, "dep Ma.ins U2 onto U1's receipt", [dep("U2", "Ma.ins", 1_000_000n, { receipt: R("U1", "Ma.ins"), receiptSigner: false })], { signers: [U("U2")], track: [...tD("U2", "Ma.ins"), "R.U1.Ma.ins"] });
  await row(sd, "dep U1's Ma.ins receipt via Ma.buf pool", [dep("U1", "Ma.buf", 1_000_000n, { receipt: R("U1", "Ma.ins"), receiptSigner: false })], { signers: [U("U1")], track: [...tD("U1", "Ma.buf"), "R.U1.Ma.ins"] });
  {
    const pool = parseInsPool((await acct(conn, sd.pool("Ma.ins")[0]))!), mk = parseMarket((await acct(conn, Ma))!);
    const pr = insDepositMint(pool.totalShares, insPoolView(0, { insurance: mk.insurance, insFronted: mk.insFronted, buffer: mk.buffer ?? 0n }), 1_234_567n);
    if (!pr.ok) throw new Error(`predict: ${(pr as any).why}`);
    await row(sd, "dep Ma.ins U1: $1.234567 minShares = predicted + 1", [dep("U1", "Ma.ins", 1_234_567n, { minShares: pr.minted + 1n, receiptSigner: false })], { signers: [U("U1")], track: tD("U1", "Ma.ins"), note: `predicted ${pr.minted}` });
    await row(sd, "dep Ma.ins U1: $1.234567 minShares = predicted", [dep("U1", "Ma.ins", 1_234_567n, { minShares: pr.minted, receiptSigner: false })], { signers: [U("U1")], track: tD("U1", "Ma.ins"), note: `predicted ${pr.minted}` });
  }
  await row(sd, "dep Mb.buf U3: $5,000 (for the > 2^64 products)", [dep("U3", "Mb.buf", 5_000_000_000n)], { signers: sgn("U3", "Mb.buf"), track: tD("U3", "Mb.buf") });
  await row(sd, "core op 24 DepositBuffer $1.234567 -> Mb (odd NAV)", [depositBuffer(P, VA, { market: Mb, depositor: O, sourceToken: ata(O), amount: 1_234_567n })], { track: ["Mb"] });
  await row(sd, "unknown op 6", [new TransactionInstruction({ programId: INSM, keys: [], data: Buffer.from([6]) })]);
  await row(sd, "empty ix data", [new TransactionInstruction({ programId: INSM, keys: [], data: Buffer.alloc(0) })]);
  // --- requests carried into part 2 (cross: made by this binary, matured and withdrawn under the other)
  const req = (u: UserName, p: PoolName, shares: bigint) => insRequestWithdraw(INSM, { ...sd.base(p, U(u).publicKey), receipt: R(u, p), shares });
  const shares = async (u: UserName, p: PoolName) => parseModuleInsReceipt((await acct(conn, R(u, p)))!).shares;
  await row(sd, "req Ma.buf U1: 1 share on an instant pool", [req("U1", "Ma.buf", 1n)], { signers: [U("U1")], track: tD("U1", "Ma.buf") });
  await row(sd, "req Ma.ins U1: all", [req("U1", "Ma.ins", await shares("U1", "Ma.ins"))], { signers: [U("U1")], track: tD("U1", "Ma.ins") });
  await row(sd, "req Ma.ins U3: all", [req("U3", "Ma.ins", await shares("U3", "Ma.ins"))], { signers: [U("U3")], track: tD("U3", "Ma.ins") });
  {
    const sh = await shares("U3", "Mb.buf"), mk = parseMarket((await acct(conn, Mb))!), nav = mk.buffer ?? 0n;
    await row(sd, "req Mb.buf U3: all (shares x NAV > 2^64)", [req("U3", "Mb.buf", sh)], { signers: [U("U3")], track: tD("U3", "Mb.buf"), note: `shares ${sh} x nav ${nav} = ${sh * nav} ${sh * nav >= 1n << 64n ? ">=" : "<"} 2^64` });
  }
  await snapshot(sd, "after part 1");
  say(`conservation: ${(await conservation(conn, P, DEX)).line}`);
}

// ------------------------------------------------------------------ part 2: Withdraw + queue + CloseReceipt
async function waitSlot(target: bigint, why: string) {
  let s = BigInt(await getSlot()); if (s >= target) return;
  say(`  (waiting for slot ${target}: ${why}; now ${s})`);
  while (s < target) { await sleep(2000); s = BigInt(await getSlot()); }
}
async function part2(sd: Side) {
  const U = (u: UserName) => sd.user(u), R = (u: UserName, p: PoolName) => sd.rk(u, p).publicKey, S = stranger();
  const rc = async (u: UserName, p: PoolName) => parseModuleInsReceipt((await acct(conn, R(u, p)))!);
  const tD = (u: UserName, p: PoolName, more: string[] = []) => [...trackPool(p), `R.${u}.${p}`, u, `${u}.ata`, ...more];
  const wd = (u: UserName, p: PoolName, burn: bigint, extra: { minPayout?: bigint; owner?: PublicKey } = {}) =>
    insWithdraw(INSM, VA, { ...sd.base(p, extra.owner ?? U(u).publicKey), receipt: R(u, p), destToken: ata(U(u).publicKey), burnShares: burn, minPayout: extra.minPayout });
  const req = (u: UserName, p: PoolName, shares: bigint) => insRequestWithdraw(INSM, { ...sd.base(p, U(u).publicKey), receipt: R(u, p), shares });
  const live = async (u: UserName, p: PoolName, burn: bigint) => {
    const pool = parseInsPool((await acct(conn, sd.pool(p)[0]))!), mk = parseMarket((await acct(conn, sd.market(POOLS[p].m)))!), r = await rc(u, p);
    const cash = POOLS[p].kind === 1 ? mk.buffer ?? 0n : mk.insurance;
    return insQueuedWithdrawPayout(pool, r, burn, cash);
  };
  // --- instant pools
  { const sh = (await rc("U2", "Ma.buf")).shares;
    await row(sd, "wd Ma.buf U2: burn > shares", [wd("U2", "Ma.buf", sh + 1n)], { signers: [U("U2")], track: tD("U2", "Ma.buf") });
    const half = sh / 2n, pv = await live("U2", "Ma.buf", half);
    await row(sd, "wd Ma.buf U2: half, minPayout = payout + 1", [wd("U2", "Ma.buf", half, { minPayout: pv.payout + 1n })], { signers: [U("U2")], track: tD("U2", "Ma.buf"), note: `payout ${pv.payout}` });
    await row(sd, "wd Ma.buf U2: stranger as owner", [wd("U2", "Ma.buf", half, { owner: S.publicKey })], { signers: [S], track: tD("U2", "Ma.buf", ["S"]) });
    await row(sd, "wd Ma.buf U2: burn 0 [hand]", [withKeys(wd("U2", "Ma.buf", 1n), (k) => k, Buffer.concat([Buffer.from([2]), Buffer.alloc(8)]))], { signers: [U("U2")], track: tD("U2", "Ma.buf") });
    await row(sd, "wd Ma.buf U2: dest = U1's ATA [hand]", [withKeys(wd("U2", "Ma.buf", half), (k) => { k[5] = wK(ata(U("U1").publicKey)); return k; })], { signers: [U("U2")], track: tD("U2", "Ma.buf", ["U1.ata"]) });
    await row(sd, "wd Ma.buf U2: half, minPayout = payout", [wd("U2", "Ma.buf", half, { minPayout: pv.payout })], { signers: [U("U2")], track: tD("U2", "Ma.buf"), note: `payout ${pv.payout}` });
    await row(sd, "wd Ma.buf U2: rest", [wd("U2", "Ma.buf", sh - half)], { signers: [U("U2")], track: tD("U2", "Ma.buf") }); }
  await row(sd, "wd Ma.buf U1: all", [wd("U1", "Ma.buf", (await rc("U1", "Ma.buf")).shares)], { signers: [U("U1")], track: tD("U1", "Ma.buf") });
  for (const u of ["U1", "U2"] as const) await row(sd, `wd Mb.ins ${u}: all (instant kind 0)`, [wd(u, "Mb.ins", (await rc(u, "Mb.ins")).shares)], { signers: [U(u)], track: tD(u, "Mb.ins") });
  // --- the queue on Ma.ins (kind 0, delay D)
  const u2sh = (await rc("U2", "Ma.ins")).shares;
  await row(sd, "wd Ma.ins U2: no request (511?)", [wd("U2", "Ma.ins", 1n)], { signers: [U("U2")], track: tD("U2", "Ma.ins") });
  await row(sd, "req Ma.ins U2: half", [req("U2", "Ma.ins", u2sh / 2n)], { signers: [U("U2")], track: tD("U2", "Ma.ins") });
  await row(sd, "wd Ma.ins U2: burn > pending (512?)", [wd("U2", "Ma.ins", u2sh / 2n + 1n)], { signers: [U("U2")], track: tD("U2", "Ma.ins") });
  { const r = await rc("U2", "Ma.ins"), s = BigInt(await getSlot());
    await row(sd, "wd Ma.ins U2: pending, before unlock (513?)", [wd("U2", "Ma.ins", 1n)], { signers: [U("U2")], track: tD("U2", "Ma.ins"), note: `sent at ~slot ${s}, unlock ${r.withdrawUnlockSlot} (${r.withdrawUnlockSlot - s} slots ahead)` }); }
  await row(sd, "cancel Ma.ins U2", [insCancelWithdraw(INSM, { receipt: R("U2", "Ma.ins"), owner: U("U2").publicKey })], { signers: [U("U2")], track: tD("U2", "Ma.ins") });
  await row(sd, "cancel Ma.ins U2 again (nothing queued)", [insCancelWithdraw(INSM, { receipt: R("U2", "Ma.ins"), owner: U("U2").publicKey })], { signers: [U("U2")], track: tD("U2", "Ma.ins") });
  await row(sd, "req Ma.ins U2: all", [req("U2", "Ma.ins", u2sh)], { signers: [U("U2")], track: tD("U2", "Ma.ins") });
  await row(sd, "req Ma.ins U2: again while pending (514?)", [req("U2", "Ma.ins", 1n)], { signers: [U("U2")], track: tD("U2", "Ma.ins") });
  await row(sd, "close Ma.ins U2: shares left (509?)", [insCloseReceipt(INSM, { receipt: R("U2", "Ma.ins"), owner: U("U2").publicKey })], { signers: [U("U2")], track: ["R.U2.Ma.ins", "U2"] });
  await row(sd, "core op 8 DepositInsurance $0.500000 -> Ma (after the requests: the caps bind)", [depositInsurance(P, VA, { market: sd.market("Ma"), depositor: O, sourceToken: ata(O), amount: 500_000n })], { track: ["Ma"] });
  { const r = await rc("U1", "Ma.ins"); await waitSlot(r.withdrawUnlockSlot, "U1's Ma.ins request (made in part 1)");
    const third = r.pendingWithdrawShares / 3n, pv = await live("U1", "Ma.ins", third);
    await row(sd, "wd Ma.ins U1: a third of the matured request", [wd("U1", "Ma.ins", third)], { signers: [U("U1")], track: tD("U1", "Ma.ins"), note: `expected payout ${pv.payout} (live ${pv.live}, left in pool ${pv.left})` });
    const r2 = await rc("U1", "Ma.ins"), pv2 = await live("U1", "Ma.ins", r2.pendingWithdrawShares);
    await row(sd, "wd Ma.ins U1: the rest", [wd("U1", "Ma.ins", r2.pendingWithdrawShares)], { signers: [U("U1")], track: tD("U1", "Ma.ins"), note: `expected payout ${pv2.payout} (live ${pv2.live}, left ${pv2.left})` });
    const r3 = await rc("U3", "Ma.ins"), pv3 = await live("U3", "Ma.ins", r3.pendingWithdrawShares);
    await row(sd, "wd Ma.ins U3: all (matured)", [wd("U3", "Ma.ins", r3.pendingWithdrawShares)], { signers: [U("U3")], track: tD("U3", "Ma.ins"), note: `expected payout ${pv3.payout} (live ${pv3.live}, left ${pv3.left})` }); }
  // --- Mb.buf (kind 1, delay D): the 128-bit withdraw, then U1 / U2 through the queue
  { const r = await rc("U3", "Mb.buf"); await waitSlot(r.withdrawUnlockSlot, "U3's Mb.buf request");
    const pv = await live("U3", "Mb.buf", r.pendingWithdrawShares);
    await row(sd, "wd Mb.buf U3: all (burn x cap > 2^64)", [wd("U3", "Mb.buf", r.pendingWithdrawShares)], { signers: [U("U3")], track: tD("U3", "Mb.buf"), note: `expected payout ${pv.payout}; burn x cap = ${r.pendingWithdrawShares * r.exitCapPayout}` }); }
  for (const u of ["U1", "U2"] as const) await row(sd, `req Mb.buf ${u}: all`, [req(u, "Mb.buf", (await rc(u, "Mb.buf")).shares)], { signers: [U(u)], track: tD(u, "Mb.buf") });
  await row(sd, "core op 24 DepositBuffer $0.100000 -> Mb (caps bind)", [depositBuffer(P, VA, { market: sd.market("Mb"), depositor: O, sourceToken: ata(O), amount: 100_000n })], { track: ["Mb"] });
  { const r = await rc("U2", "Ma.ins"); await waitSlot(r.withdrawUnlockSlot, "U2's Ma.ins request");
    const pv = await live("U2", "Ma.ins", r.pendingWithdrawShares);
    await row(sd, "wd Ma.ins U2: all (cap binds)", [wd("U2", "Ma.ins", r.pendingWithdrawShares)], { signers: [U("U2")], track: tD("U2", "Ma.ins"), note: `expected payout ${pv.payout} (live ${pv.live}, left ${pv.left})` }); }
  for (const u of ["U1", "U2"] as const) {
    const r = await rc(u, "Mb.buf"); await waitSlot(r.withdrawUnlockSlot, `${u}'s Mb.buf request`);
    const pv = await live(u, "Mb.buf", r.pendingWithdrawShares);
    await row(sd, `wd Mb.buf ${u}: all (cap binds)`, [wd(u, "Mb.buf", r.pendingWithdrawShares)], { signers: [U(u)], track: tD(u, "Mb.buf"), note: `expected payout ${pv.payout} (live ${pv.live}, left ${pv.left})` });
  }
  // --- CloseReceipt
  await row(sd, "close Ma.ins U1 by the stranger", [insCloseReceipt(INSM, { receipt: R("U1", "Ma.ins"), owner: S.publicKey })], { signers: [S], track: ["R.U1.Ma.ins", "S"] });
  for (const [u, p] of RECEIPTS) await row(sd, `close ${p} ${u}`, [insCloseReceipt(INSM, { receipt: R(u, p), owner: U(u).publicKey })], { signers: [U(u)], track: [`R.${u}.${p}`, u] });
  await snapshot(sd, "after part 2");
  say(`conservation: ${(await conservation(conn, P, DEX)).line}`);
}

/** parsed pools / markets / receipts with the slot fields and the per-side keys left out: must be equal between paired sides */
async function snapshot(sd: Side, label: string) {
  const out: Record<string, unknown> = {};
  for (const p of Object.keys(POOLS) as PoolName[]) { const b = await acct(conn, sd.pool(p)[0]); out[p] = b ? (({ totalShares, poolKind, cooldownSlots, withdrawDelaySlots }) => ({ totalShares, poolKind, cooldownSlots, withdrawDelaySlots }))(parseInsPool(b)) : null; }
  for (const m of ["Ma", "Mb"] as const) { const k = parseMarket((await acct(conn, sd.market(m)))!); out[m] = { insurance: k.insurance, insFronted: k.insFronted, buffer: k.buffer, status: k.status }; }
  for (const [u, p] of RECEIPTS) { const b = await acct(conn, sd.rk(u, p).publicKey); out[`R.${u}.${p}`] = !b ? "(gone)" : b.readUInt32LE(0) !== 0x52534e49 ? `magic 0x${b.readUInt32LE(0).toString(16)}` : (({ shares, pendingWithdrawShares, exitCapPayout, minShares }) => ({ shares, pendingWithdrawShares, exitCapPayout, minShares }))(parseModuleInsReceipt(b)); }
  for (const u of USERS) out[`${u}.usdc`] = (await retry(() => conn.getTokenAccountBalance(ata(sd.user(u).publicKey)), "tokenBalance")).value.amount;
  fs.appendFileSync(ROWS, J({ type: "snap", side: sd.name, label, impl: curImpl, state: out }) + "\n");
  say(`  snapshot ${sd.name} ${label}: ${J(out).slice(0, 300)}...`);
}

// ------------------------------------------------------------------ phases
async function phase(impl: Impl, work: [SideName, 1 | 2][]) {
  await requireLive(impl); curImpl = impl;
  for (const [n, part] of work) {
    say(`== ${n} part ${part} under ${impl}`);
    const key = `${n}.p${part}`;
    if (st.phaseDone?.[key]) { say("  done already"); continue; }
    curPart = part;
    if (part === 1) await part1(side(n)); else await part2(side(n));
    (st.phaseDone ??= {})[key] = impl; save();
  }
  await requireLive(impl);
}
async function cleanup() {
  await requireLive("lean");
  const live = (await discoverModuleInsReceipts(conn, INSM)).filter((r) => SIDES.some((n) => (Object.keys(POOLS) as PoolName[]).some((p) => side(n).pool(p)[0].equals(r.data.pool))));
  say(`live receipts of our pools: ${live.length}`);
  if (live.length) throw new Error("receipts still live: run the parts first");
  const allLive = await discoverModuleInsReceipts(conn, INSM);
  say(`live receipts of the whole insurance program ${INSM.toBase58()}: ${allLive.length}`);
  for (const n of SIDES) {
    const sd = side(n);
    for (const p of Object.keys(POOLS) as PoolName[]) { const pl = parseInsPool((await acct(conn, sd.pool(p)[0]))!), m = parseMarket((await acct(conn, sd.market(POOLS[p].m)))!);
      say(`  ${n} pool ${p}: totalShares ${pl.totalShares} (dead shares only), residue $${U(POOLS[p].kind === 0 ? m.insurance : m.buffer ?? 0n)} in ${POOLS[p].m}.${POOLS[p].kind === 0 ? "insurance" : "buffer"} (dead shares + donations + cap cut-offs: nobody can withdraw it)`); }
    for (const u of USERS) {
      const kp = sd.user(u), a = ata(kp.publicKey), info = await getAcc(a);
      if (info) {
        const amt = BigInt((await conn.getTokenAccountBalance(a)).value.amount);
        await ok(`${n}.${u}: USDC $${U(amt)} back to the funder + close the ATA`, [...(amt > 0n ? [createTransferInstruction(a, ata(O), kp.publicKey, amt)] : []), createCloseAccountInstruction(a, kp.publicKey, kp.publicKey)], [kp]);
      }
      const bal = await conn.getBalance(kp.publicKey, "confirmed");
      if (bal > 0) await ok(`${n}.${u}: sweep ${bal / 1e9} SOL to the funder`, [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: O, lamports: bal })], [kp]);
    }
  }
  say(`conservation: ${(await conservation(conn, P, DEX)).line}`);
  st.balanceEnd = await conn.getBalance(O, "confirmed"); save();
  say(`funder SOL: start ${st.balanceStart / 1e9}, now ${st.balanceEnd / 1e9}, delta ${(st.balanceEnd - st.balanceStart) / 1e9} (shared wallet: indicative); recorded tx fees ${st.fees / 1e9} SOL; extend rent ${(st.extend?.rentLamports ?? 0) / 1e9} SOL`);
}

// ------------------------------------------------------------------ token deltas of the shared accounts (from the tx meta)
const TOKD = `${OUT}/token-deltas.json`;
/** For every recorded row: the SPL vault's and the funder ATA's amount change, from meta.pre/postTokenBalances (the
 *  recorder's byte deltas of these shared accounts are not comparable, see canon()). */
async function tokenDeltas() {
  const rows = fs.readFileSync(ROWS, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.type === "row");
  const out: Record<string, { vault: string; fAta: string }> = fs.existsSync(TOKD) ? JSON.parse(fs.readFileSync(TOKD, "utf8")) : {};
  const want = new Map([[VAULT.toBase58(), "vault"], [ata(O).toBase58(), "fAta"]]);
  for (const r of rows) {
    if (out[r.sig]) continue;
    const t = await retry(() => txInfo(r.sig), "getTransaction"), keys = t.transaction.message.getAccountKeys({ accountKeysFromLookups: t.meta?.loadedAddresses }).staticAccountKeys;
    const d: Record<string, bigint> = { vault: 0n, fAta: 0n };
    const amt = (l: any[] | null | undefined) => new Map((l ?? []).map((b) => [keys[b.accountIndex].toBase58(), BigInt(b.uiTokenAmount.amount)]));
    const pre = amt(t.meta?.preTokenBalances), post = amt(t.meta?.postTokenBalances);
    for (const [k, n] of want) d[n] = (post.get(k) ?? pre.get(k) ?? 0n) - (pre.get(k) ?? post.get(k) ?? 0n);
    out[r.sig] = { vault: d.vault.toString(), fAta: d.fAta.toString() };
  }
  fs.writeFileSync(TOKD, JSON.stringify(out, null, 1) + "\n");
  say(`token deltas of ${Object.keys(out).length} rows -> ${TOKD}`);
}
async function programDataNow() {
  const pd = await programData(); st.programDataEnd = { codeLen: pd.codeLen, lamports: pd.lamports }; save();
  say(`insurance programdata ${pd.addr.toBase58()}: ${pd.codeLen} B code space, ${pd.lamports} lamports (before the extend: ${st.extend?.fromLen} B, ${st.extend?.programDataLamportsBefore} lamports)`);
}

// ------------------------------------------------------------------ compare
function compare() {
  const all = fs.readFileSync(ROWS, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const rows = all.filter((r) => r.type === "row"), snaps = all.filter((r) => r.type === "snap");
  const tok: Record<string, { vault: string; fAta: string }> = fs.existsSync(TOKD) ? JSON.parse(fs.readFileSync(TOKD, "utf8")) : {};
  const by = (s: string) => new Map<string, any>(rows.filter((r) => r.side === s).map((r) => [r.label, { ...canon(r), tok: tok[r.sig] ?? null }]));
  const res = (r: any) => (r ? (r.ok ? "ok" : r.code !== null ? `err ${r.code}` : `err ${String(r.err).replace(/[{}"]/g, "").replace("InstructionError:", "")}`) : "-");
  const cuOf = (r: any, who: string) => r?.cu?.filter((c: string) => c.startsWith(`${who}:`)).map((c: string) => c.split(":")[1]).join("+") || "-";
  const lines: string[] = [];
  let totalMism = 0;
  const section = (title: string, a: string, b: string) => {
    const A = by(a), B = by(b);
    lines.push(`## ${title}`, "", `| step | ${a} | ${b} | INS CU ${a} / ${b} | Core CU | module events | Core events | account deltas | SPL vault / funder ATA (tx meta) | logs |`, "|---|---|---|---|---|---|---|---|---|---|");
    let mism = 0, paired = 0;
    for (const label of [...new Set([...A.keys(), ...B.keys()])]) {
      const x = A.get(label), y = B.get(label);
      if (!x || !y) { lines.push(`| ${label} | ${res(x)} ${x?.impl ?? ""} | ${res(y)} ${y?.impl ?? ""} | | | | | (one side only) | | |`); mism++; continue; }
      paired++;
      const same = { st: x.ok === y.ok && x.code === y.code && x.err === y.err, ie: J(x.insEvents) === J(y.insEvents), ce: J(x.coreEvents) === J(y.coreEvents), d: J(x.deltas) === J(y.deltas), t: x.tok !== null && J(x.tok) === J(y.tok), l: J(x.logs) === J(y.logs) };
      const allSame = Object.values(same).every(Boolean); if (!allSame) mism++;
      const tag = (b: boolean) => (b ? "" : " **DIFF**");
      lines.push(`| ${label} | ${res(x)} (${x.impl}) | ${res(y)} (${y.impl})${tag(same.st)} | ${cuOf(x, "INS")} / ${cuOf(y, "INS")} | ${cuOf(x, "P")} / ${cuOf(y, "P")} | ${x.insEvents.join(" ") || "-"}${tag(same.ie)} | ${x.coreEvents.join(" ") || "-"}${tag(same.ce)} | ${same.d ? `same (${Object.keys(x.deltas).filter((k) => !["DEX", "VAULT", "F.ata"].includes(k) || x.deltas[k].length).join(",") || "none"})` : "**DIFF**"} | ${x.tok ? `${x.tok.vault} / ${x.tok.fAta}` : "?"}${same.t ? "" : " **DIFF**"} | ${same.l ? `same (${x.logs.length})` : "**DIFF**"} |`);
      if (!allSame) lines.push(`|  ↳ ${x.sig} / ${y.sig} | | | | | | | ${same.d ? "" : J({ [a]: x.deltas, [b]: y.deltas }).replace(/\|/g, "/").slice(0, 1500)} | | ${same.l ? "" : J(diffLines(x.logs, y.logs)).replace(/\|/g, "/").slice(0, 1500)} |`);
    }
    for (const lab of ["after part 1", "after part 2"]) {
      const sa = snaps.filter((s) => s.side === a && s.label === lab).pop(), sb = snaps.filter((s) => s.side === b && s.label === lab).pop();
      if (sa || sb) { const eq = sa && sb && J(sa.state) === J(sb.state); if (!eq) mism++; lines.push(`| snapshot ${lab} (pools / markets / receipts / users' USDC) | | | | | | | ${eq ? "same" : `**DIFF** ${J(sa?.state)} / ${J(sb?.state)}`} | | |`); }
    }
    lines.push("", `**${mism} mismatch(es) of ${paired} paired rows** (${title})`, "");
    totalMism += mism;
  };
  section("Lean control (ML, lean) vs AnTT (MA, AnTT): part 1 InitPool / Deposit / requests and part 2 Withdraw / queue / close", "ML", "MA");
  section("Cross-binary: MX2 (part 1 lean -> part 2 AnTT) vs MX1 (part 1 AnTT -> part 2 lean)", "MX2", "MX1");
  const head = [`# AnTT InsFull (ops 0-5) vs lean ea503af insurance_module.so on devnet`, "",
    `AnTT ELF: svm-antt b689e55 \`insFullElf\` sha256 ${EXPECT_ANTT_SHA} (180,592 B); lean: insurance_module.so ea503af sha256 ${sha(fs.readFileSync(ELF.lean))} (27,944 B).`,
    `Stack (test #1): percolator ${P.toBase58()}, insurance ${INSM.toBase58()}, dex ${DEX.toBase58()}. Withdraw delay D = ${D} slots.`,
    `Extend: ${st.extend ? `${st.extend.fromLen} -> ${st.extend.toLen} B, programdata rent +${st.extend.rentLamports / 1e9} SOL${st.programDataEnd ? `; after the swap back the programdata is ${st.programDataEnd.codeLen} B / ${st.programDataEnd.lamports} lamports (before the extend ${st.extend.fromLen} B / ${st.extend.programDataLamportsBefore}): the lean redeploy shrank it and returned the rent, so every future swap to AnTT needs the extend again` : ""}` : "-"}. Swaps: ${J((st.swaps ?? []).map((s: any) => `${s.n}:${s.to}@${s.slot}`))}.`,
    "", `Columns: status (impl that ran it), CU of the module / of Core (inner CPIs; + joins several), events (module sol_log_64 / Core sol_log_64; slot -> <S>, slot + D -> <S+D>, marketId -> <MID>), account deltas (every tracked account's changed 8-byte words, keys symbolized, pool bump masked; Dex / vault / funder ATA as numeric deltas) and the full log (consumed lines stripped, keys symbolized).`,
    `TOTAL: ${totalMism} mismatch(es)`, ""];
  const notes = ["## Notes", "",
    "- `init Ma.ins: bump + 1 [hand]` is ADDRESS-dependent, not binary-dependent: with the canonical bump b the seeds + [b+1 mod 256] are a valid off-curve address only for MX2's pool (then the System CPI is signed for another address -> PrivilegeEscalation); for ML / MA / MX1 it is on the curve (create_program_address fails -> ProgramFailedToComplete). Lean gave both outcomes (ML vs MX2) and AnTT matched lean on ML vs MA; the cross pair MX2 (lean) vs MX1 (AnTT) is the only mismatch and it is this one.",
    "- `wd Ma.buf U2: dest = U1's ATA [hand]` SUCCEEDS on both binaries (by design: the owner signs, the payout goes to any token account of the mint) and burns half of U2's shares; the next rows therefore see half the shares (`rest` -> 108 on both, U2's receipt is empty, U1's ATA ends $2.50 richer on every side).",
    "- `cancel Ma.ins U2 again (nothing queued)` succeeds on both (CancelWithdraw is idempotent).",
    "- Recorder normalization limits (applied at compare time, see canon()): receipt word @0 = magic | lastDepositBucket = floor(slot / 16) -> <S/16>; event 51's bump -> <bump>; the byte deltas of Dex / vault / funder ATA are not compared (the SPL vault and funder ATA amounts ARE, from each transaction's meta.pre/postTokenBalances: column 'SPL vault / funder ATA'; the Dex is display-only) (the System program id = 32 zero bytes is in the symbolized key set, so in accounts whose absolute values differ between sides the first 32-byte zero run lands at a different offset). Token movements are covered by the users' ATAs and the market words (absolute, compared) and conservation() (V == C + I + R + Rew + B == SPL after every part).",
    "- Coverage gaps: AnTT only met the ON-curve bump+1 case (MA, MX1): its PrivilegeEscalation path (bump+1 a valid foreign address) was exercised by lean only (MX2). Part 2 has no Deposit, so a Deposit into a pool / receipt made by the OTHER binary was not exercised cross-binary (Withdraw, RequestWithdraw, CancelWithdraw, CloseReceipt and matured requests were).",
    "- Client doc finding: `rentLamports 2,039,280` fails 103 on BOTH binaries (same CU as 2,039,279), so the program's floor is above 2,039,280; src/lean/insurance-module.ts (INS_POOL_MIN_RENT_LAMPORTS doc) says the program only rejects < 2,039,280 and that 2,039,280 would fail later in Allocate. The client default 2,060,160 is unaffected.",
    "- Checked from the row notes on all four sides: the RequestWithdraw of U3 on Mb.buf has shares x NAV = 18,768,434,423,343,258,840 >= 2^64 and its Withdraw burn x cap = 18,754,634,713,344,752,982 >= 2^64; every 'cap binds' / matured withdraw has live > cap (left in pool 36,205 .. 499,717 atoms); the payouts are equal on all sides (users' ATAs compared).",
    "- Every side ends with the same parsed pools / markets / receipts / users' USDC (snapshot rows); after cleanup no live receipt exists in the whole insurance program and each pool holds only its 1000 dead shares.",
    ""];
  const text = [...head, ...lines, ...notes].join("\n");
  console.log(text); fs.writeFileSync(`${OUT}/compare.md`, text + "\n");
}
/** compare-time normalization of a recorded row (the recorder's normalization left three per-side values in):
 *  - receipt word @0 = magic (low u32) | lastDepositBucket (high u32) = floor(slot / 16): written <S/16>
 *  - event 51 (InitPool: cooldown, bump, delay, kind): the bump is per address -> <bump>
 *  - "custom program error: <MID:x>": a small error code that happened to equal a marketId of that side -> the number back
 *  - DEX / VAULT / F.ata deltas: shown, not compared. The recorder symbolizes every known key incl. the System program
 *    id = 32 zero bytes, so the first 32-byte zero run of an account becomes a placeholder whose offset depends on the
 *    absolute values before it: deterministic for accounts with equal bytes on both sides (markets, pools, receipts,
 *    users), meaningless for these shared accounts whose absolute values differ between sides
 *    (the users ATAs and the market insurance / buffer words cover the token movement; conservation() runs after each part) */
function canon(r: any) {
  const mids: Record<string, string> = st.sides[r.side]?.marketIds ?? {};
  const deltas: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(r.deltas as Record<string, string[]>)) {
    deltas[k] = !k.startsWith("R.") ? v : v.map((w) => { const m = /^@0=0x([0-9a-f]+)$/.exec(w); if (!m) return w; const n = BigInt(`0x${m[1]}`), hi = n >> 32n, lo = n & 0xffffffffn;
      return `@0=magic 0x${lo.toString(16)} bucket ${hi === BigInt(r.slot) / 16n ? "<S/16>" : `0x${hi.toString(16)}`}`; });
  }
  const cmpDeltas = Object.fromEntries(Object.entries(deltas).filter(([k]) => !["DEX", "VAULT", "F.ata"].includes(k)));
  const insEvents = (r.insEvents as string[]).map((e) => e.replace(/^51\((0x[0-9a-f]+),0x[0-9a-f]+,/, "51($1,<bump>,"));
  const logs = (r.logs as string[]).map((l) => l.replace(/custom program error: <MID:(\w+)>/, (_: string, m: string) => `custom program error: 0x${BigInt(mids[m]).toString(16)}`));
  return { ...r, deltas: cmpDeltas, deltasShown: deltas, insEvents, logs };
}
function diffLines(a: string[], b: string[]) { const out: string[] = []; for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) out.push(`#${i}: ${a[i] ?? "-"} ≠ ${b[i] ?? "-"}`); return out.slice(0, 8); }

// ------------------------------------------------------------------ main
(async () => {
  const cmd = process.argv[2];
  if (cmd !== "compare") await devnet();
  if (cmd === "setup") await setup();
  else if (cmd === "live") say(`insurance ${INSM.toBase58()} live: ${await liveImpl()}`);
  else if (cmd === "lean") await phase("lean", [["ML", 1], ["MX2", 1], ["ML", 2]]);
  else if (cmd === "extend") await extend();
  else if (cmd === "to-antt") await upgradeIns("antt");
  else if (cmd === "antt") await phase("antt", [["MA", 1], ["MX1", 1], ["MX2", 2], ["MA", 2]]);
  else if (cmd === "to-lean" || cmd === "restore") await upgradeIns("lean");
  else if (cmd === "lean2") await phase("lean", [["MX1", 2]]);
  else if (cmd === "cleanup") await cleanup();
  else if (cmd === "token-deltas") await tokenDeltas();
  else if (cmd === "programdata") await programDataNow();
  else if (cmd === "compare") compare();
  else throw new Error("usage: _antt-insfull-devnet.ts setup|live|lean|extend|to-antt|antt|to-lean|lean2|cleanup|compare|restore");
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 2500)); process.exit(1); });
