/** DEVNET ONLY. End-to-end test #3: the AnTT-compiled FULL InsuranceModule (ops 0-5; insfull.so sha256 92e2b3f8...,
 *  184,992 B) vs lean's current upstream insurance module (percolator-lean 032604b insurance_module.so, sha256
 *  d7bb33e1..., 29,352 B), swapped IN PLACE on test #1's stack (percolator DCsAd2..., insurance 4if5gP..., both
 *  upgradeable by the funder) whose Core is first upgraded to 032604b's percolator.so (642e7ef2..., 113,920 B), driven by
 *  the UNCHANGED client library (src/lean). Extends test #2 (scripts/_antt-insfull-devnet.ts):
 *    - the full test #2 matrix (ops 0-5, both pool kinds, the delay path, error cases) on four sides
 *        ML (lean p1 + p2), MA (AnTT p1 + p2), MX2 (lean p1 -> AnTT p2), MX1 (AnTT p1 -> lean p2)
 *      on a FRESH matrix DEX over the stack's test mint, PLUS part-2 Deposits into pools / receipts made by the OTHER
 *      binary (existing receipts on an instant and a delayed pool, a fresh receipt in an old pool, minShares 510 / ok);
 *    - the 032604b SATURATION path (#238): per side a fresh 6-decimal mint (authority = the funder, so ~2^64 atoms can be
 *      minted without using up the shared test mint's u64 supply), a fresh DEX and a market Ms (maxFrontBps 10000,
 *      insuranceAuth = its kind-0 pool with delay D). insurance + insFronted is pushed above 2^64 by recycling tokens:
 *      whale LP + seeds -> core donation of the rest of u64::MAX -> a 9e10-qty trade (notional 9e16 <= the 1e17 cap) -> oracle walk -50% -> the WINNER is refreshed
 *      first (posPnl fronted from I: I -> F) -> the winner withdraws its free capital and donates it back as
 *      insurance, so I + F (= everything ever put in as insurance) > 2^64 while the vault holds < 2^64. Then
 *        (a) RequestWithdraw prices at satAdd64(I, F) = u64::MAX (a checked add used to fail) -> saturated exit cap
 *        (b) Deposit while I + F >= 2^64 mints floor((amount >> 1) * totSh / halfDen), halfDen = ceil((I + F) / 2)
 *        (c) Withdraw still pays min(floor(burn * I / totSh), cap) from CASH
 *      every saturated row is checked against a port of lean's satAdd64 / depositMintShares (the client predictor
 *      insDepositMint is unsaturated: shown, not trusted); then a wind-down unwind (StartWindDown, op 13 closes,
 *      ResolveMarket, ClaimResolved, WithdrawCollateral, CloseAccount).
 *  Phases (run.sh <phase>; long phases stop at a segment boundary after BUDGET_MS (5 min): exit 3 = run it again):
 *    prep core extend to-lean setup rehearse (RH: the saturation path alone under lean, full scale)
 *    lean (ML p1, MX2 p1, ML p2) to-antt antt (MA p1, MX1 p1, MX2 p2, MA p2) to-lean lean2 (MX1 p2) cleanup
 *    token-deltas programdata compare.   restore = to-lean (idempotent; extends the programdata when needed).
 *  Rows record status, error, CU of every program, all log lines (normalized), the Core and module events and the
 *  8-byte-word deltas of every touched account. Genesis asserted before every signature; the Helius key and keypairs
 *  are never printed. */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, type Connection } from "@solana/web3.js";
import { MINT_SIZE, TOKEN_PROGRAM_ID, createInitializeMint2Instruction, createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAssociatedTokenAddressSync,
  createTransferInstruction, createCloseAccountInstruction, createBurnInstruction } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { assertCluster, maskSecrets, depositBuffer, depositInsurance, writeSecretFile, deriveDexVault, createMarket, parseMarket, parseInsPool, parseModuleInsReceipt, insInitPool, insDeposit, insWithdraw,
  insRequestWithdraw, insCancelWithdraw, insCloseReceipt, deriveInsPool, decodeSolLog64, insDepositMint, insPoolView, insQueuedWithdrawPayout, discoverModuleInsReceipts, MARKET_SIZE, MODULE_INS_RECEIPT_SIZE, POS_SCALE,
  withLegRefresh, initDex, initPortfolio, depositCollateral, withdrawCollateral, updateOracle, refreshLeg, tradeOpen, startWindDown, clearDeadLeg, resolveMarket, claimResolved, closeAccount, parsePortfolio, DEX_SIZE, PORTFOLIO_SIZE,
  type InsPoolKind, type VaultAccounts } from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, sendNoPreflight, acct, conservation, programCodeHash, sleep } from "./_lean-lib.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = `${REPO}/lean-devnet/antt-insfull-032604b`, STATE = `${OUT}/state.json`, ROWS = `${OUT}/rows.jsonl`;
const STACK = `${REPO}/lean-devnet/antt-ins-ea503af/state.json`;   // test #1's stack (read only)
const FROZEN = "/home/ubuntu/build-tree/frozen-032604b";            // read only
const ANTT_SRC = "/tmp/claude-1000/-home-ubuntu-percolator-cli/86a7f330-0131-4870-b7ed-781044ceeb98/scratchpad/insfull.so";
/** the AnTT ELF is copied next to the rows (*.so is ignored by the repo) by `prep` after its sha256 is checked */
const ELF = { lean: `${FROZEN}/insurance_module.so`, antt: `${OUT}/insfull.so`, core: `${FROZEN}/percolator.so` };
const EXPECT = { lean: "d7bb33e107f13d1e366bbfb612ba0a8fa9a19d328720810e5bd19122e98bcba4", antt: "92e2b3f84aa5c09c21179f168c186fe6e0d2b66c02cdb0d81c36c78571c44a7d",
  core: "642e7ef273b8affe89242caf1aea61f7cf2b9dc5dd31dc156f96e3186b3cccdd" } as const;
const KEYS0 = `${HOME}/.config/solana/antt-ins-swap-devnet`, KEYS = `${KEYS0}/insfull-032604b`, FUNDER = `${HOME}/.config/solana/id.json`;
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
const T0 = Date.now(), BUDGET_MS = Number(process.env.BUDGET_MS ?? 300_000);
class MoreToDo extends Error {}
const key = (name: string): Keypair => { const f = `${KEYS}/${name}.json`; if (!fs.existsSync(f)) writeSecretFile(f, JSON.stringify(Array.from(Keypair.generate().secretKey))); return loadKp(f); };
const J = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v instanceof PublicKey ? v.toBase58() : v));
async function devnet() { await assertCluster(conn, "devnet"); }
async function retry<T>(f: () => Promise<T>, what: string): Promise<T> {
  for (let i = 0; ; i++) { try { return await f(); } catch (e) { if (i >= 6) throw e; say(`  (${what}: ${maskSecrets(String((e as Error)?.message ?? e)).slice(0, 120)}; retry ${i + 1})`); await sleep(1500 * (i + 1)); } }
}
const getAcc = (k: PublicKey) => retry(() => conn.getAccountInfo(k, "confirmed"), "getAccountInfo");
const getSlot = () => retry(() => conn.getSlot("confirmed"), "getSlot");
const acctR = (k: PublicKey) => retry(() => acct(conn, k), "acct");

// ------------------------------------------------------------------ the stack (test #1's programs + mint; a fresh matrix DEX)
const P = new PublicKey(stack.percolator), INSM = new PublicKey(stack.insuranceModule), MINT = new PublicKey(stack.mint);
let DEX = st.dexM ? new PublicKey(st.dexM) : PublicKey.default;
let VAULT = deriveDexVault(P, DEX)[0];
let VA: VaultAccounts = { dex: DEX, mint: MINT, vault: VAULT };
const bindDex = () => { DEX = new PublicKey(st.dexM); VAULT = deriveDexVault(P, DEX)[0]; VA = { dex: DEX, mint: MINT, vault: VAULT }; };
const ata = (owner: PublicKey, mint = MINT) => getAssociatedTokenAddressSync(mint, owner);
const stranger = () => loadKp(`${KEYS0}/stranger.json`);
type Impl = "lean" | "antt";
type SideName = "ML" | "MA" | "MX1" | "MX2" | "RH";
const SIDES: SideName[] = ["ML", "MA", "MX1", "MX2"];
const SAT_SIDES: SideName[] = ["RH", "ML", "MA", "MX1", "MX2"];
type PoolName = "Ma.ins" | "Ma.buf" | "Mb.ins" | "Mb.buf";
const POOLS: Record<PoolName, { m: "Ma" | "Mb"; kind: InsPoolKind; delay: bigint }> = {
  "Ma.ins": { m: "Ma", kind: 0, delay: D }, "Ma.buf": { m: "Ma", kind: 1, delay: 0n }, "Mb.ins": { m: "Mb", kind: 0, delay: 0n }, "Mb.buf": { m: "Mb", kind: 1, delay: D },
};
const USERS = ["U1", "U2", "U3"] as const;
type UserName = (typeof USERS)[number];
/** the receipts every side gets (each one receives a successful deposit, so every one can be closed at the end) */
const RECEIPTS: [UserName, PoolName][] = [["U1", "Ma.ins"], ["U1", "Ma.buf"], ["U1", "Mb.ins"], ["U1", "Mb.buf"], ["U2", "Ma.ins"], ["U2", "Ma.buf"], ["U2", "Mb.ins"], ["U2", "Mb.buf"], ["U3", "Ma.ins"], ["U3", "Mb.buf"],
  ["U3", "Ma.buf"]];   // U3@Ma.buf: first used in PART 2 (a fresh receipt in a pool made by the part-1 binary)

// ------------------------------------------------------------------ the saturation market (one fresh mint + DEX per side)
const M64 = (1n << 64n) - 1n;
/** Core caps a market's notional at MAX_MKT_NOTIONAL = 1e17 atoms, so one trade fronts at most ~5e16: I + F > 2^64 is
 *  reached by minting the WHOLE u64 supply of the side's mint and putting all of it but the two margins and the users'
 *  spare into insurance; the front F (4.5e16) + the recycled winner capital then exceed what is outside I (~2.5e16). */
const SAT_USER: Record<string, bigint> = { WH: 1_000_000_000_000n, U1: 10_000_000_000_000n, U2: 30_000_000_000_000n, U3: 200_000_000_000_000n };
const SAT_COLLAT = 12_500_000_000_000_000n;   // each portfolio (IM 13% of 9e16 = 1.17e16)
const SAT = {
  p0: 1_000_000_000_000n,             // MAX_PRICE
  qty: 90_000_000_000n,               // notional qty * p0 / POS_SCALE = 9e16 (<= MAX_MKT_NOTIONAL 1e17); maxOi 1e11
  maxOi: 100_000_000_000n,
  imBps: 1300n, mmBps: 1100n, maxMoveBps: 200n, maxStaleness: 300n,
  stepBps: 99n,                       // < maxMoveBps / 2 (the clamp halves on consecutive slots)
  collat: SAT_COLLAT,
  whale: 1_000_000_000_000n,          // the whale LP's FIRST deposit ($1,000,000): totalShares ~ 1e12, dead fraction 1e-9
  donation: M64 - Object.values(SAT_USER).reduce((a, x) => a + x, 0n) - 2n * SAT_COLLAT,   // core op 8 into Ms: the rest of u64::MAX
  user: SAT_USER,
};
const SAT_USERS = ["WH", "U1", "U2", "U3"] as const;
type SatUser = (typeof SAT_USERS)[number];
/** lean 032604b InsuranceModule.satAdd64 / depositMintShares (kind 0) / RequestWithdraw cap, ported */
const satAdd64 = (a: bigint, b: bigint) => (a > M64 - b ? M64 : a + b);
function leanDepositMint(totSh: bigint, I: bigint, F: bigint, amount: bigint): { minted: bigint; path: "half" | "exact" } {
  if (totSh === 0n) return { minted: amount - 1000n, path: "exact" };
  if (I > M64 - F) { const halfDen = (I >> 1n) + (F >> 1n) + ((I & 1n) | (F & 1n)); return { minted: ((amount >> 1n) * totSh) / halfDen, path: "half" }; }
  return { minted: (amount * totSh) / (I + F), path: "exact" };
}
const leanReqCap = (sh: bigint, I: bigint, F: bigint, totSh: bigint) => (sh * satAdd64(I, F)) / totSh;

class Side {
  constructor(readonly name: SideName) {}
  get s() { return (st.sides[this.name] ??= {}); }
  market(m: "Ma" | "Mb") { return new PublicKey(this.s.markets[m]); }
  user(u: UserName | SatUser) { return key(`${this.name}-${u}`); }
  pool(p: PoolName) { const d = POOLS[p]; return deriveInsPool(INSM, this.market(d.m), 0n, d.delay, d.kind); }
  rk(u: UserName, p: PoolName) { return key(`${this.name}-R-${u}-${p}`); }
  base(p: PoolName, owner: PublicKey) { const d = POOLS[p]; return { market: this.market(d.m), owner, percolatorProgram: P, poolCooldownSlots: 0n, poolWithdrawDelaySlots: d.delay, poolKind: d.kind }; }
  // --- saturation
  get sat() { return this.s.sat; }
  sMint() { return new PublicKey(this.sat.mint); }
  sDex() { return new PublicKey(this.sat.dex); }
  sVault() { return deriveDexVault(P, this.sDex())[0]; }
  sVA(): VaultAccounts { return { dex: this.sDex(), mint: this.sMint(), vault: this.sVault() }; }
  sMkt() { return new PublicKey(this.sat.market); }
  sPool() { return deriveInsPool(INSM, this.sMkt(), 0n, D, 0); }
  sRk(u: SatUser) { return key(`${this.name}-S-R-${u}`); }
  sOwner(w: "OW" | "OL") { return key(`${this.name}-S-${w}`); }
  sPfl(w: "PW" | "PL") { return key(`${this.name}-S-${w}`); }
  sAta(owner: PublicKey) { return ata(owner, this.sMint()); }
  sBase(owner: PublicKey) { return { market: this.sMkt(), owner, percolatorProgram: P, poolCooldownSlots: 0n, poolWithdrawDelaySlots: D, poolKind: 0 as InsPoolKind }; }
  /** symbolic name -> key: what is normalized in account bytes and logs */
  names(): [string, PublicKey][] {
    const n: [string, PublicKey][] = [["F", O], ["F.ata", ata(O)], ["S", stranger().publicKey], ["P", P], ["INS", INSM], ["DEX", DEX], ["MINT", MINT], ["VAULT", VAULT],
      ["SYS", SystemProgram.programId], ["TOKEN", TOKEN_PROGRAM_ID]];
    if (st.mint2) n.push(["MINT2", new PublicKey(st.mint2)]);
    if (this.s?.markets) {
      for (const m of ["Ma", "Mb"] as const) n.push([m, this.market(m)]);
      for (const p of Object.keys(POOLS) as PoolName[]) n.push([p, this.pool(p)[0]]);
      for (const [u, p] of RECEIPTS) n.push([`R.${u}.${p}`, this.rk(u, p).publicKey]);
    }
    for (const u of USERS) { n.push([u, this.user(u).publicKey], [`${u}.ata`, ata(this.user(u).publicKey)]); }
    if (this.sat?.market) {
      n.push(["SM", this.sMint()], ["SD", this.sDex()], ["SV", this.sVault()], ["Ms", this.sMkt()], ["Ms.ins", this.sPool()[0]], ["F.sata", this.sAta(O)]);
      for (const u of SAT_USERS) { if (u === "WH") n.push(["WH", this.user("WH").publicKey]); n.push([`${u}.sata`, this.sAta(this.user(u).publicKey)], [`SR.${u}`, this.sRk(u).publicKey]); }
      for (const w of ["OW", "OL"] as const) n.push([w, this.sOwner(w).publicKey], [`${w}.sata`, this.sAta(this.sOwner(w).publicKey)]);
      for (const w of ["PW", "PL"] as const) n.push([w, this.sPfl(w).publicKey]);
    }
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
async function ok(label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], quiet = false) {
  await devnet();
  const sig = await sendTx(conn, funder, ixs, signers, CU);
  st.fees += 5000 * (1 + new Set(signers.map((s) => s.publicKey.toBase58()).filter((k) => k !== O.toBase58())).size); save();
  if (!quiet) say(`  ${label}: ${sig}`);
  return sig;
}

// ------------------------------------------------------------------ program upgrades (insurance swaps + the Core upgrade)
function solana(args: string[]) {
  const r = spawnSync(SOLANA, [...args, "-u", RPC, "-k", FUNDER], { encoding: "utf8", maxBuffer: 1 << 24 });
  const out = maskSecrets(`${r.stdout ?? ""}\n${r.stderr ?? ""}`);
  for (const l of out.split("\n").filter((x) => /^(Program Id|Signature|Error|error|Extended)/i.test(x.trim()))) say(`    ${l.trim()}`);
  if (r.status !== 0) throw new Error(`solana ${args[0]} ${args[1]} failed (exit ${r.status}): ${out.slice(-600)}`);
  return out;
}
async function programData(prog: PublicKey): Promise<{ addr: PublicKey; lamports: number; codeLen: number }> {
  const p = (await getAcc(prog))!, pd = new PublicKey(p.data.subarray(4, 36)), a = (await getAcc(pd))!;
  return { addr: pd, lamports: a.lamports, codeLen: a.data.length - 45 };
}
async function extendTo(prog: PublicKey, need: number, tag: string) {
  await devnet();
  const pd0 = await programData(prog);
  if (pd0.codeLen >= need) { say(`${tag} programdata already ${pd0.codeLen} B >= ${need} B`); return; }
  const bal0 = await conn.getBalance(O, "confirmed");
  say(`== EXTEND ${tag} programdata ${pd0.addr.toBase58()} from ${pd0.codeLen} B by ${need - pd0.codeLen} B (lamports ${pd0.lamports})`);
  solana(["program", "extend", prog.toBase58(), String(Math.max(need - pd0.codeLen, 10_240))]);   // the loader's minimum extend is 10,240 B
  let pd1 = await programData(prog);
  for (let i = 0; i < 20 && pd1.codeLen < need; i++) { await sleep(1000); pd1 = await programData(prog); }
  const bal1 = await conn.getBalance(O, "confirmed");
  (st.extends ??= []).push({ tag, fromLen: pd0.codeLen, toLen: pd1.codeLen, lamportsBefore: pd0.lamports, lamportsAfter: pd1.lamports, rentLamports: pd1.lamports - pd0.lamports, funderDelta: bal1 - bal0 }); save();
  say(`  programdata now ${pd1.codeLen} B, lamports ${pd1.lamports} (+${(pd1.lamports - pd0.lamports) / 1e9} SOL rent); funder delta ${(bal1 - bal0) / 1e9} SOL`);
  const s = await getSlot(); while ((await getSlot()) < s + 3) await sleep(500);
}
async function deploy(prog: PublicKey, progKey: string, elf: string, want: string, tag: string) {
  const b = fs.readFileSync(elf);
  if (sha(b) !== want) throw new Error(`${elf}: sha256 ${sha(b)} != ${want}`);
  await extendTo(prog, b.length, tag);
  const bal0 = await conn.getBalance(O, "confirmed"), s0 = await getSlot(), n = st.swaps.length + 1;
  say(`== UPGRADE ${tag} ${prog.toBase58()} -> ${path.basename(elf)} (sha256 ${sha(b)}, ${b.length} B)`);
  const bufName = `buffer-${n}`; key(bufName);
  st.swaps.push({ n, tag, elf: path.basename(elf), fromSlot: s0, buffer: bufName, pending: true }); save();
  solana(["program", "deploy", elf, "--program-id", `${KEYS0}/${progKey}.json`, "--buffer", `${KEYS}/${bufName}.json`, "--upgrade-authority", FUNDER, "--no-auto-extend"]);
  let h = await programCodeHash(conn, prog, b.length);
  for (let i = 0; i < 30 && h?.sha256 !== sha(b); i++) { await sleep(1000); h = await programCodeHash(conn, prog, b.length); }
  if (h?.sha256 !== sha(b) || !h.restZero || h.authority !== O.toBase58()) throw new Error(`${tag}: on-chain ${h?.sha256} != ${sha(b)}`);
  const s1 = await getSlot(); while ((await getSlot()) < s1 + 3) await sleep(500);
  const bal1 = await conn.getBalance(O, "confirmed"), pd = await programData(prog);
  Object.assign(st.swaps[n - 1], { slot: s1, onchainSha: h.sha256, codeLen: h.codeLen, programDataLamports: pd.lamports, funderDeltaLamports: bal1 - bal0, pending: false }); save();
  say(`  ${tag} ${prog.toBase58()}: on-chain sha256 ${h.sha256} (${b.length} B of ${h.codeLen} B code space, rest zero), authority = the funder; #${n} at slot ${s1}; programdata ${pd.codeLen} B / ${pd.lamports} lamports; funder delta ${(bal1 - bal0) / 1e9} SOL`);
}
async function upgradeIns(to: Impl) {
  await devnet();
  const cur = await liveImpl();
  if (cur === to) { say(`insurance program already ${to} (on-chain hash)`); return; }
  say(`insurance live: ${cur} -> ${to}`);
  await deploy(INSM, "insurance_module", ELF[to], EXPECT[to], `insurance(${to})`);
}
async function upgradeCore() {
  await devnet();
  const b = fs.readFileSync(ELF.core), h = await programCodeHash(conn, P, b.length);
  if (h?.sha256 === sha(b) && h.restZero) { say(`Core already 032604b percolator.so (on-chain sha256 ${h.sha256})`); return; }
  await deploy(P, "percolator", ELF.core, EXPECT.core, "core(032604b)");
}
function prep() {
  for (const [k, f] of [["lean", ELF.lean], ["core", ELF.core]] as const) { const h = sha(fs.readFileSync(f)); say(`${k}: ${f} ${fs.statSync(f).size} B sha256 ${h} ${h === EXPECT[k] ? "== expected" : "!= EXPECTED"}`); if (h !== EXPECT[k]) throw new Error("sha mismatch"); }
  if (!fs.existsSync(ELF.antt)) { const h = sha(fs.readFileSync(ANTT_SRC)); if (h !== EXPECT.antt) throw new Error(`AnTT source sha ${h}`); fs.copyFileSync(ANTT_SRC, ELF.antt); }
  const h = sha(fs.readFileSync(ELF.antt)); say(`antt: ${ELF.antt} ${fs.statSync(ELF.antt).size} B sha256 ${h} ${h === EXPECT.antt ? "== expected" : "!= EXPECTED"}`); if (h !== EXPECT.antt) throw new Error("sha mismatch");
}

// ------------------------------------------------------------------ setup (Core only + account creation; no module op)
async function setup() {
  await devnet();
  st.balanceStart ??= await conn.getBalance(O, "confirmed"); save();
  say(`insurance ${INSM.toBase58()} live: ${await liveImpl()}`);
  const rent = (n: number) => conn.getMinimumBalanceForRentExemption(n);
  const S = stranger();
  if ((await conn.getBalance(S.publicKey, "confirmed")) < 20_000_000) await ok("fund the stranger to 0.03 SOL", [SystemProgram.transfer({ fromPubkey: O, toPubkey: S.publicKey, lamports: 30_000_000 - (await conn.getBalance(S.publicKey, "confirmed")) })]);
  if (!st.dexM) {
    const d = key("dexM");
    await ok("matrix InitDex (fresh DEX over the stack's test mint, Core 032604b)", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: d.publicKey, lamports: await rent(DEX_SIZE), space: DEX_SIZE, programId: P }),
      initDex(P, { dex: d.publicKey, admin: O, mint: MINT, decimals: 6, allowFreeze: 0 })], [d]);
    st.dexM = d.publicKey.toBase58(); save();
  }
  bindDex();
  if (!st.mint2) {
    const m = key("mint2");
    await ok("a second test mint (wrong-mint cases)", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: m.publicKey, lamports: await rent(MINT_SIZE), space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }),
      createInitializeMint2Instruction(m.publicKey, 6, O, null)], [m]);
    st.mint2 = m.publicKey.toBase58(); save();
  }
  for (const n of SIDES) {
    const sd = side(n);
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
      for (let i = 0; i < RECEIPTS.length; i += 6) {
        const chunk = RECEIPTS.slice(i, i + 6), ks = chunk.map(([u, p]) => sd.rk(u, p));
        await ok(`${n}: receipt accounts ${chunk.map(([u, p]) => `${u}@${p}`).join(", ")} (136 B, owner = the module, zeroed)`,
          ks.map((k) => SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: lam, space: MODULE_INS_RECEIPT_SIZE, programId: INSM })), ks);
      }
      sd.s.receiptsCreated = true; save();
    }
  }
  for (const n of SIDES) { const sd = side(n); sd.s.marketIds = {}; for (const m of ["Ma", "Mb"] as const) sd.s.marketIds[m] = parseMarket((await acctR(sd.market(m)))!).marketId.toString(); }
  save();
  say(`matrix markets: ${SIDES.map((n) => `${n} ${JSON.stringify(st.sides[n].marketIds)}`).join("; ")}`);
  for (const n of SAT_SIDES) await satSetup(side(n));
  say(`conservation (matrix DEX): ${(await conservation(conn, P, DEX)).line}`);
}
/** per side: a fresh mint (authority = funder), DEX, market Ms, two portfolios, ATAs, the minted supply */
async function satSetup(sd: Side) {
  const rent = (n: number) => conn.getMinimumBalanceForRentExemption(n);
  sd.s.sat ??= {};
  if (!sd.sat.mint) {
    const m = key(`${sd.name}-S-mint`);
    await ok(`${sd.name}.sat: fresh mint (6 decimals, authority = the funder)`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: m.publicKey, lamports: await rent(MINT_SIZE), space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }),
      createInitializeMint2Instruction(m.publicKey, 6, O, null)], [m]);
    sd.sat.mint = m.publicKey.toBase58(); save();
  }
  if (!sd.sat.dex) {
    const d = key(`${sd.name}-S-dex`);
    await ok(`${sd.name}.sat: InitDex over that mint`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: d.publicKey, lamports: await rent(DEX_SIZE), space: DEX_SIZE, programId: P }),
      initDex(P, { dex: d.publicKey, admin: O, mint: sd.sMint(), decimals: 6, allowFreeze: 0 })], [d]);
    sd.sat.dex = d.publicKey.toBase58(); save();
  }
  if (!sd.sat.market) {
    const kp = key(`${sd.name}-S-Ms`), mk = kp.publicKey;
    const params = { initPrice: SAT.p0, imBps: SAT.imBps, mmBps: SAT.mmBps, liqFeeBps: 0n, tradeFeeBps: 0n, maxMoveBps: SAT.maxMoveBps, maxOi: SAT.maxOi, maxStaleness: SAT.maxStaleness, minMm: 1_000_000n,
      maxFrontBps: 10_000n, insuranceAuth: deriveInsPool(INSM, mk, 0n, D, 0)[0] };
    await ok(`${sd.name}.sat: CreateMarket Ms (p0 1e12, maxOi 1e11, IM 13%, MM 11%, maxMove 200 bps, maxStaleness 300, maxFrontBps 10000, insuranceAuth = kind-0 pool delay ${D})`, [
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mk, lamports: await rent(MARKET_SIZE), space: MARKET_SIZE, programId: P }),
      createMarket(P, { dex: sd.sDex(), market: mk, mint: sd.sMint(), oracleAuth: O, params })], [kp]);
    sd.sat.market = mk.toBase58(); save();
  }
  if (!sd.sat.pfls) {
    const ixs: TransactionInstruction[] = [], signers: Keypair[] = [];
    for (const [pw, ow] of [["PW", "OW"], ["PL", "OL"]] as const) {
      const p = sd.sPfl(pw), o = sd.sOwner(ow);
      ixs.push(SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: p.publicKey, lamports: await rent(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }), initPortfolio(P, { dex: sd.sDex(), portfolio: p.publicKey, owner: o.publicKey }));
      signers.push(p, o);
    }
    await ok(`${sd.name}.sat: portfolios PW (winner, owner OW) + PL (loser, owner OL)`, ixs, signers);
    sd.sat.pfls = true; save();
  }
  if (!sd.sat.minted) {
    const sm = sd.sMint();
    const owners: [string, PublicKey, bigint][] = [["F", O, SAT.donation + 2n * SAT.collat], ...SAT_USERS.map((u) => [u, sd.user(u).publicKey, SAT.user[u]] as [string, PublicKey, bigint]),
      ["OW", sd.sOwner("OW").publicKey, 0n], ["OL", sd.sOwner("OL").publicKey, 0n]];
    const ixs: TransactionInstruction[] = [];
    for (const [, k, amt] of owners) { ixs.push(createAssociatedTokenAccountIdempotentInstruction(O, sd.sAta(k), k, sm)); if (amt > 0n) ixs.push(createMintToInstruction(sm, sd.sAta(k), O, amt)); }
    await ok(`${sd.name}.sat: ATAs + mint ${owners.map(([n, , a]) => `${n} ${a}`).join(", ")} (total ${owners.reduce((a, x) => a + x[2], 0n)} of u64::MAX ${M64})`, ixs);
    sd.sat.minted = true; save();
  }
  if (!sd.sat.receipts) {
    const lam = await rent(MODULE_INS_RECEIPT_SIZE), ks = SAT_USERS.map((u) => sd.sRk(u));
    await ok(`${sd.name}.sat: receipt accounts ${SAT_USERS.join(", ")} @Ms.ins`, ks.map((k) => SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: lam, space: MODULE_INS_RECEIPT_SIZE, programId: INSM })), ks);
    sd.sat.receipts = true; save();
  }
  { const u1 = sd.user("U1").publicKey, b = await conn.getBalance(u1, "confirmed");   // U1 pays InitPool's rent (matrix sides: funded above)
    if (b < 10_000_000) await ok(`${sd.name}.sat: U1 0.02 SOL (InitPool rent)`, [SystemProgram.transfer({ fromPubkey: O, toPubkey: u1, lamports: 20_000_000 - b })]); }
  sd.s.marketIds ??= {}; sd.s.marketIds.Ms =parseMarket((await acctR(sd.sMkt()))!).marketId.toString(); save();
}

// ------------------------------------------------------------------ one recorded row
const PAD = (b: Buffer) => (b.length % 8 ? Buffer.concat([b, Buffer.alloc(8 - (b.length % 8))]) : b);
const DELTA_MODE = new Set(["DEX", "VAULT", "F.ata"]);
const IS_POOL = /^(M[ab]\.(ins|buf)|Ms\.ins)$/;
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
  const isPool = IS_POOL.test(name);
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
async function snapAccounts(names: [string, PublicKey][], track: string[]) {
  const m = new Map(names), keys = track.map((t) => { const k = m.get(t); if (!k) throw new Error(`unknown tracked name ${t}`); return k; });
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
    catch (e) { const m = String((e as Error)?.message ?? e); if (/expired without landing/.test(m)) { say(`  (${label}: expired without landing, resend)`); continue; } if (i < 4 && /fetch|ECONN|429|5\d\d|timeout|socket|blockhash/i.test(m)) { await sleep(2000); continue; } throw e; }
  }
  const t = await txInfo(res!.sig), logs = t.meta?.logMessages ?? [];
  st.fees += t.meta?.fee ?? 0;
  const post = await snapAccounts(names, track);
  const bumps = new Set<bigint>();
  if (sd.s.markets) for (const p of Object.keys(POOLS) as PoolName[]) bumps.add(BigInt(sd.pool(p)[1]));
  if (sd.sat?.market) bumps.add(BigInt(sd.sPool()[1]));
  const x: Ctx = { slot: BigInt(t.slot), mids: new Map(Object.entries(sd.s.marketIds ?? {}).map(([m, v]) => [BigInt(v as string), m])), bumps };
  const nameOf = new Map(names.map(([n, k]) => [k.toBase58(), n]));
  const cu = logs.map((l) => /^Program (\S+) consumed (\d+) of/.exec(l)).filter(Boolean).map((m) => `${nameOf.get(m![1]) ?? m![1].slice(0, 6)}:${m![2]}`);
  const ev = (prog: PublicKey) => decodeSolLog64(logs, { program: prog }).map((e) => `${e.tag}(${e.args.map((a) => nv(a, x, true)).join(",")})`);
  const deltas: Record<string, string[]> = {};
  for (const tname of track) { const d = delta(tname, pre.get(tname)!, post.get(tname)!, names, x); if (d.length) deltas[tname] = d; }
  const out = { type: "row", side: sd.name, part: curPart, impl: curImpl, label, sig: res!.sig, slot: t.slot, ok: res!.ok, code: res!.code, err: res!.err, cu,
    insEvents: ev(INSM), coreEvents: ev(P), logs: normLogs(logs, names, x), deltas, fee: t.meta?.fee ?? 0, note: o.note ?? "" };
  fs.appendFileSync(ROWS, J(out) + "\n");
  (st.done ??= {})[`${sd.name}|${label}`] = { ok: out.ok, code: out.code, err: out.err, sig: out.sig }; save();
  say(`  [${sd.name}/${curImpl}] ${label.padEnd(58)} ${out.ok ? "OK " : "ERR"} ${out.code ?? out.err ?? ""} cu ${cu.filter((c) => c.startsWith("INS") || c.startsWith("P:")).join(" ")} ${res!.sig}${o.note ? `  | ${o.note}` : ""}`);
  return out;
}
st.done ??= {};
/** a row that MUST land / fail as stated (setup steps whose failure would make the next rows meaningless) */
async function rowMust(want: "ok" | number, sd: Side, label: string, ixs: TransactionInstruction[], o: Parameters<typeof row>[3] = {}) {
  const r: any = await row(sd, label, ixs, o);
  if (want === "ok" ? !r.ok : r.code !== want) throw new Error(`[${sd.name}] ${label}: expected ${want}, got ${r.ok ? "ok" : r.code ?? r.err} (${r.sig})`);
  return r;
}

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

// ------------------------------------------------------------------ matrix part 1: InitPool + Deposit + requests (test #2, unchanged rows)
const trackPool = (p: PoolName, extra: string[] = []) => [POOLS[p].m, p, ...extra];
const mx = (sd: Side) => {
  const U = (u: UserName) => sd.user(u), R = (u: UserName, p: PoolName) => sd.rk(u, p).publicKey;
  const dep = (u: UserName, p: PoolName, amount: bigint, extra: { minShares?: bigint; receiptSigner?: boolean; receipt?: PublicKey; owner?: PublicKey; source?: PublicKey } = {}) =>
    insDeposit(INSM, VA, { ...sd.base(p, extra.owner ?? U(u).publicKey), receipt: extra.receipt ?? R(u, p), sourceToken: extra.source ?? ata(U(u).publicKey), amount, minShares: extra.minShares, receiptSigner: extra.receiptSigner ?? true });
  const tD = (u: UserName, p: PoolName, more: string[] = []) => [...trackPool(p), `R.${u}.${p}`, u, `${u}.ata`, ...more];
  const sgn = (u: UserName, p: PoolName) => [U(u), sd.rk(u, p)];
  const req = (u: UserName, p: PoolName, shares: bigint) => insRequestWithdraw(INSM, { ...sd.base(p, U(u).publicKey), receipt: R(u, p), shares });
  const rc = async (u: UserName, p: PoolName) => parseModuleInsReceipt((await acctR(R(u, p)))!);
  const wd = (u: UserName, p: PoolName, burn: bigint, extra: { minPayout?: bigint; owner?: PublicKey } = {}) =>
    insWithdraw(INSM, VA, { ...sd.base(p, extra.owner ?? U(u).publicKey), receipt: R(u, p), destToken: ata(U(u).publicKey), burnShares: burn, minPayout: extra.minPayout });
  const live = async (u: UserName, p: PoolName, burn: bigint) => {
    const pool = parseInsPool((await acctR(sd.pool(p)[0]))!), mk = parseMarket((await acctR(sd.market(POOLS[p].m)))!), r = await rc(u, p);
    const cash = POOLS[p].kind === 1 ? mk.buffer ?? 0n : mk.insurance;
    return insQueuedWithdrawPayout(pool, r, burn, cash);
  };
  const predict = async (p: PoolName, amount: bigint) => {
    const pool = parseInsPool((await acctR(sd.pool(p)[0]))!), mk = parseMarket((await acctR(sd.market(POOLS[p].m)))!);
    const pr = insDepositMint(pool.totalShares, insPoolView(POOLS[p].kind, { insurance: mk.insurance, insFronted: mk.insFronted, buffer: mk.buffer ?? 0n }), amount);
    if (!pr.ok) throw new Error(`predict: ${(pr as any).why}`);
    return pr.minted;
  };
  return { U, R, dep, tD, sgn, req, rc, wd, live, predict, S: stranger() };
};
async function p1init(sd: Side) {
  const { U } = mx(sd), S = stranger();
  const Ma = sd.market("Ma"), Mb = sd.market("Mb"), u1 = U("U1").publicKey;
  const [insPda, insBump] = sd.pool("Ma.ins");
  const tI = ["Ma", "Ma.ins", "U1"];
  const okInit = (p: PoolName, rent?: bigint) => insInitPool(INSM, { payer: u1, market: sd.market(POOLS[p].m), dex: DEX, quoteMint: MINT, percolatorProgram: P, cooldownSlots: 0n, withdrawDelaySlots: POOLS[p].delay, poolKind: POOLS[p].kind, rentLamports: rent });
  const u1s = { signers: [U("U1")] };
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
  for (const p of Object.keys(POOLS) as PoolName[]) await row(sd, `InitPool ${p} (kind ${POOLS[p].kind}, delay ${POOLS[p].delay})`, [okInit(p)], { ...u1s, track: [POOLS[p].m, p, "U1"] });
  await row(sd, "init Ma.ins again (double init)", [okInit("Ma.ins")], { ...u1s, track: tI });
  await row(sd, "init Ma.buf again, rent 3,000,000 (double init)", [okInit("Ma.buf", 3_000_000n)], { ...u1s, track: ["Ma", "Ma.buf", "U1"] });
}
async function p1dep(sd: Side) {
  const { U, R, dep, tD, sgn, predict } = mx(sd), S = stranger();
  const Ma = sd.market("Ma"), Mb = sd.market("Mb");
  await row(sd, "dep Ma.ins U1: first deposit 1000 atoms (<= dead shares)", [dep("U1", "Ma.ins", 1000n)], { signers: sgn("U1", "Ma.ins"), track: tD("U1", "Ma.ins") });
  await row(sd, "dep Ma.ins U1: amount 0 [hand]", [withKeys(dep("U1", "Ma.ins", 1n), (k) => k, Buffer.concat([Buffer.from([1]), Buffer.alloc(8)]))], { signers: sgn("U1", "Ma.ins"), track: tD("U1", "Ma.ins") });
  await row(sd, "dep Ma.ins U1: fresh receipt not signer", [dep("U1", "Ma.ins", 1_000_001n, { receiptSigner: false })], { signers: [U("U1")], track: tD("U1", "Ma.ins") });
  await row(sd, "dep Ma.ins U1: mint = MINT2 [hand]", [withKeys(dep("U1", "Ma.ins", 1_000_001n), (k) => { k[6] = rK(new PublicKey(st.mint2)); return k; })], { signers: sgn("U1", "Ma.ins"), track: tD("U1", "Ma.ins") });
  await row(sd, "dep Ma.ins U1: source = U2's ATA", [dep("U1", "Ma.ins", 1_000_001n, { source: ata(U("U2").publicKey) })], { signers: sgn("U1", "Ma.ins"), track: tD("U1", "Ma.ins", ["U2.ata"]) });
  await row(sd, "dep Ma.ins U1: owner not signer (stranger pays) [hand]", [withKeys(dep("U1", "Ma.ins", 1_000_001n), (k) => { k[2] = rK(k[2].pubkey); return k; })], { payer: S, signers: [sd.rk("U1", "Ma.ins")], track: tD("U1", "Ma.ins", ["S"]) });
  await row(sd, "dep Ma.ins U1: market = Mb [hand]", [withKeys(dep("U1", "Ma.ins", 1_000_001n), (k) => { k[4] = wK(Mb); return k; })], { signers: sgn("U1", "Ma.ins"), track: tD("U1", "Ma.ins", ["Mb"]) });
  await row(sd, "dep Ma.ins U1: vault = U2's ATA [hand]", [withKeys(dep("U1", "Ma.ins", 1_000_001n), (k) => { k[7] = wK(ata(U("U2").publicKey)); return k; })], { signers: sgn("U1", "Ma.ins"), track: tD("U1", "Ma.ins", ["U2.ata"]) });
  for (const p of Object.keys(POOLS) as PoolName[]) await row(sd, `dep ${p} U1: $1.000001 (first)`, [dep("U1", p, 1_000_001n)], { signers: sgn("U1", p), track: tD("U1", p) });
  for (const m of ["Ma", "Mb"] as const) {
    await row(sd, `core op 8 DepositInsurance $0.333333 -> ${m}`, [depositInsurance(P, VA, { market: sd.market(m), depositor: O, sourceToken: ata(O), amount: 333_333n })], { track: [m] });
    await row(sd, `core op 24 DepositBuffer $0.333333 -> ${m}`, [depositBuffer(P, VA, { market: sd.market(m), depositor: O, sourceToken: ata(O), amount: 333_333n })], { track: [m] });
  }
  for (const p of Object.keys(POOLS) as PoolName[]) await row(sd, `dep ${p} U2: $2.345679 (NAV != 1)`, [dep("U2", p, 2_345_679n)], { signers: sgn("U2", p), track: tD("U2", p) });
  await row(sd, "dep Ma.ins U3: 1 atom (mints 0 shares)", [dep("U3", "Ma.ins", 1n)], { signers: sgn("U3", "Ma.ins"), track: tD("U3", "Ma.ins") });
  await row(sd, "dep Ma.ins U3: $0.500000", [dep("U3", "Ma.ins", 500_000n)], { signers: sgn("U3", "Ma.ins"), track: tD("U3", "Ma.ins") });
  await row(sd, "dep Ma.ins U2 onto U1's receipt", [dep("U2", "Ma.ins", 1_000_000n, { receipt: R("U1", "Ma.ins"), receiptSigner: false })], { signers: [U("U2")], track: [...tD("U2", "Ma.ins"), "R.U1.Ma.ins"] });
  await row(sd, "dep U1's Ma.ins receipt via Ma.buf pool", [dep("U1", "Ma.buf", 1_000_000n, { receipt: R("U1", "Ma.ins"), receiptSigner: false })], { signers: [U("U1")], track: [...tD("U1", "Ma.buf"), "R.U1.Ma.ins"] });
  { const pm = await predict("Ma.ins", 1_234_567n);
    await row(sd, "dep Ma.ins U1: $1.234567 minShares = predicted + 1", [dep("U1", "Ma.ins", 1_234_567n, { minShares: pm + 1n, receiptSigner: false })], { signers: [U("U1")], track: tD("U1", "Ma.ins"), note: `predicted ${pm}` });
    await row(sd, "dep Ma.ins U1: $1.234567 minShares = predicted", [dep("U1", "Ma.ins", 1_234_567n, { minShares: pm, receiptSigner: false })], { signers: [U("U1")], track: tD("U1", "Ma.ins"), note: `predicted ${pm}` }); }
  await row(sd, "dep Mb.buf U3: $5,000 (for the > 2^64 products)", [dep("U3", "Mb.buf", 5_000_000_000n)], { signers: sgn("U3", "Mb.buf"), track: tD("U3", "Mb.buf") });
  await row(sd, "core op 24 DepositBuffer $1.234567 -> Mb (odd NAV)", [depositBuffer(P, VA, { market: Mb, depositor: O, sourceToken: ata(O), amount: 1_234_567n })], { track: ["Mb"] });
  await row(sd, "unknown op 6", [new TransactionInstruction({ programId: INSM, keys: [], data: Buffer.from([6]) })]);
  await row(sd, "empty ix data", [new TransactionInstruction({ programId: INSM, keys: [], data: Buffer.alloc(0) })]);
  void Ma;
}
async function p1req(sd: Side) {
  const { U, tD, req, rc } = mx(sd);
  await row(sd, "req Ma.buf U1: 1 share on an instant pool", [req("U1", "Ma.buf", 1n)], { signers: [U("U1")], track: tD("U1", "Ma.buf") });
  await row(sd, "req Ma.ins U1: all", [req("U1", "Ma.ins", (await rc("U1", "Ma.ins")).shares)], { signers: [U("U1")], track: tD("U1", "Ma.ins") });
  await row(sd, "req Ma.ins U3: all", [req("U3", "Ma.ins", (await rc("U3", "Ma.ins")).shares)], { signers: [U("U3")], track: tD("U3", "Ma.ins") });
  { const sh = (await rc("U3", "Mb.buf")).shares, mk = parseMarket((await acctR(sd.market("Mb")))!), nav = mk.buffer ?? 0n;
    await row(sd, "req Mb.buf U3: all (shares x NAV > 2^64)", [req("U3", "Mb.buf", sh)], { signers: [U("U3")], track: tD("U3", "Mb.buf"), note: `shares ${sh} x nav ${nav} = ${sh * nav} ${sh * nav >= 1n << 64n ? ">=" : "<"} 2^64` }); }
  await snapshot(sd, "after part 1");
  say(`conservation (matrix DEX): ${(await conservation(conn, P, DEX)).line}`);
}

// ------------------------------------------------------------------ matrix part 2: cross-binary Deposits + Withdraw + queue + CloseReceipt
async function waitSlot(target: bigint, why: string) {
  let s = BigInt(await getSlot()); if (s >= target) return;
  say(`  (waiting for slot ${target}: ${why}; now ${s})`);
  while (s < target) { await sleep(2000); s = BigInt(await getSlot()); }
}
async function p2dep(sd: Side) {
  const { U, dep, tD, sgn, predict } = mx(sd);
  // pools AND receipts made by the part-1 binary, deposited into by the part-2 binary (test #2 gap)
  const pm = await predict("Mb.ins", 1_500_000n);
  await row(sd, "p2 dep Mb.ins U1: $1.500000 onto the part-1 receipt, minShares = predicted + 1 (510?)", [dep("U1", "Mb.ins", 1_500_000n, { minShares: pm + 1n, receiptSigner: false })], { signers: [U("U1")], track: tD("U1", "Mb.ins"), note: `predicted ${pm}` });
  await row(sd, "p2 dep Mb.ins U1: $1.500000 onto the part-1 receipt, minShares = predicted", [dep("U1", "Mb.ins", 1_500_000n, { minShares: pm, receiptSigner: false })], { signers: [U("U1")], track: tD("U1", "Mb.ins"), note: `predicted ${pm}` });
  const pq = await predict("Ma.ins", 654_321n);
  await row(sd, "p2 dep Ma.ins U2: $0.654321 onto the part-1 receipt (delayed pool)", [dep("U2", "Ma.ins", 654_321n, { receiptSigner: false })], { signers: [U("U2")], track: tD("U2", "Ma.ins"), note: `predicted ${pq}` });
  const pb = await predict("Mb.buf", 2_222_222n);
  await row(sd, "p2 dep Mb.buf U2: $2.222222 onto the part-1 receipt (delayed buffer pool)", [dep("U2", "Mb.buf", 2_222_222n, { minShares: pb, receiptSigner: false })], { signers: [U("U2")], track: tD("U2", "Mb.buf"), note: `predicted ${pb}` });
  const pr = await predict("Ma.buf", 750_000n);
  await row(sd, "p2 dep Ma.buf U3: fresh receipt not signer", [dep("U3", "Ma.buf", 750_000n, { receiptSigner: false })], { signers: [U("U3")], track: tD("U3", "Ma.buf") });
  await row(sd, "p2 dep Ma.buf U3: $0.750000 FRESH receipt in a part-1 pool", [dep("U3", "Ma.buf", 750_000n, { minShares: pr })], { signers: sgn("U3", "Ma.buf"), track: tD("U3", "Ma.buf"), note: `predicted ${pr}` });
}
async function p2instant(sd: Side) {
  const { U, tD, rc, wd, live, S } = mx(sd);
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
  await row(sd, "wd Ma.buf U3: all (the part-2 receipt)", [wd("U3", "Ma.buf", (await rc("U3", "Ma.buf")).shares)], { signers: [U("U3")], track: tD("U3", "Ma.buf") });
  for (const u of ["U1", "U2"] as const) await row(sd, `wd Mb.ins ${u}: all (instant kind 0)`, [wd(u, "Mb.ins", (await rc(u, "Mb.ins")).shares)], { signers: [U(u)], track: tD(u, "Mb.ins") });
}
async function p2queue(sd: Side) {
  const { U, R, tD, rc, wd, req } = mx(sd);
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
}
async function p2matured(sd: Side) {
  const { U, tD, rc, wd, req, live } = mx(sd);
  { const r = await rc("U1", "Ma.ins"); await waitSlot(r.withdrawUnlockSlot, "U1's Ma.ins request (made in part 1)");
    const third = r.pendingWithdrawShares / 3n, pv = await live("U1", "Ma.ins", third);
    await row(sd, "wd Ma.ins U1: a third of the matured request", [wd("U1", "Ma.ins", third)], { signers: [U("U1")], track: tD("U1", "Ma.ins"), note: `expected payout ${pv.payout} (live ${pv.live}, left in pool ${pv.left})` });
    const r2 = await rc("U1", "Ma.ins"), pv2 = await live("U1", "Ma.ins", r2.pendingWithdrawShares);
    await row(sd, "wd Ma.ins U1: the rest", [wd("U1", "Ma.ins", r2.pendingWithdrawShares)], { signers: [U("U1")], track: tD("U1", "Ma.ins"), note: `expected payout ${pv2.payout} (live ${pv2.live}, left ${pv2.left})` });
    const r3 = await rc("U3", "Ma.ins"), pv3 = await live("U3", "Ma.ins", r3.pendingWithdrawShares);
    await row(sd, "wd Ma.ins U3: all (matured)", [wd("U3", "Ma.ins", r3.pendingWithdrawShares)], { signers: [U("U3")], track: tD("U3", "Ma.ins"), note: `expected payout ${pv3.payout} (live ${pv3.live}, left ${pv3.left})` }); }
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
}
async function p2close(sd: Side) {
  const { U, R, S } = mx(sd);
  await row(sd, "close Ma.ins U1 by the stranger", [insCloseReceipt(INSM, { receipt: R("U1", "Ma.ins"), owner: S.publicKey })], { signers: [S], track: ["R.U1.Ma.ins", "S"] });
  for (const [u, p] of RECEIPTS) await row(sd, `close ${p} ${u}`, [insCloseReceipt(INSM, { receipt: R(u, p), owner: U(u).publicKey })], { signers: [U(u)], track: [`R.${u}.${p}`, u] });
  await snapshot(sd, "after part 2");
  say(`conservation (matrix DEX): ${(await conservation(conn, P, DEX)).line}`);
}

// ------------------------------------------------------------------ saturation part 1 (pool + seeds + I + F > 2^64 + (b) + (a))
const satState = async (sd: Side) => {
  const m = parseMarket((await acctR(sd.sMkt()))!), b = await acctR(sd.sPool()[0]), pool = b ? parseInsPool(b) : null;
  return { m, pool, I: m.insurance, F: m.insFronted, totSh: pool?.totalShares ?? 0n };
};
const satRc = async (sd: Side, u: SatUser) => parseModuleInsReceipt((await acctR(sd.sRk(u).publicKey))!);
const satDep = (sd: Side, u: SatUser, amount: bigint, o: { minShares?: bigint; fresh?: boolean } = {}) =>
  insDeposit(INSM, sd.sVA(), { ...sd.sBase(sd.user(u).publicKey), receipt: sd.sRk(u).publicKey, sourceToken: sd.sAta(sd.user(u).publicKey), amount, minShares: o.minShares, receiptSigner: o.fresh ?? false });
const satWd = (sd: Side, u: SatUser, burn: bigint, minPayout?: bigint) =>
  insWithdraw(INSM, sd.sVA(), { ...sd.sBase(sd.user(u).publicKey), receipt: sd.sRk(u).publicKey, destToken: sd.sAta(sd.user(u).publicKey), burnShares: burn, minPayout });
const satReq = (sd: Side, u: SatUser, shares: bigint) => insRequestWithdraw(INSM, { ...sd.sBase(sd.user(u).publicKey), receipt: sd.sRk(u).publicKey, shares });
const tS = (u: SatUser, more: string[] = []) => ["Ms", "Ms.ins", `SR.${u}`, `${u}.sata`, "SV", ...more];
const satSigners = (sd: Side, u: SatUser, fresh = false) => (fresh ? [sd.user(u), sd.sRk(u)] : [sd.user(u)]);
/** a (b) deposit row with the prediction from the lean port; asserts the recorded shares equal it on success */
async function satDepRow(sd: Side, label: string, u: SatUser, amount: bigint, o: { minShares?: "pred" | "pred+1" | "client"; fresh?: boolean } = {}) {
  const s0 = await satState(sd), pr = leanDepositMint(s0.totSh, s0.I, s0.F, amount);
  const cli = insDepositMint(s0.totSh, insPoolView(0, { insurance: s0.I, insFronted: s0.F, buffer: 0n }), amount);
  const unsat = s0.I + s0.F > 0n ? (amount * s0.totSh) / (s0.I + s0.F) : 0n;
  const minShares = o.minShares === "pred" ? pr.minted : o.minShares === "pred+1" ? pr.minted + 1n : o.minShares === "client" ? (cli.ok ? cli.minted : 0n) : undefined;
  const r0 = await satRc(sd, u).catch(() => null);
  const note = `I ${s0.I} F ${s0.F} I+F ${s0.I + s0.F} (${s0.I + s0.F > M64 ? ">" : "<="} u64::MAX) totSh ${s0.totSh}; lean port: ${pr.path} path mints ${pr.minted}; unsaturated amount*totSh/(I+F) = ${unsat}; client insDepositMint: ${cli.ok ? cli.minted : `err ${(cli as any).code}`}`;
  const r: any = await row(sd, label, [satDep(sd, u, amount, { minShares, fresh: o.fresh })], { signers: satSigners(sd, u, o.fresh), track: tS(u, [u === "WH" ? "WH" : u]), note });
  if (r.ok && !r.skip) {
    const r1 = await satRc(sd, u), got = r1.shares - (r0?.shares ?? 0n), s1 = await satState(sd);
    const okP = got === pr.minted && s1.totSh === (s0.totSh === 0n ? s0.I + s0.F + amount : s0.totSh + pr.minted);
    (st.satChecks ??= []).push({ side: sd.name, label, kind: "deposit", amount: amount.toString(), path: pr.path, predicted: pr.minted.toString(), minted: got.toString(), client: cli.ok ? cli.minted.toString() : null, unsat: unsat.toString(), match: okP, sig: r.sig }); save();
    say(`    -> minted ${got} vs lean port ${pr.minted} (${pr.path}) ${okP ? "MATCH" : "**MISMATCH**"}; client predictor ${cli.ok ? cli.minted : "err"}${cli.ok && cli.minted !== got ? " (differs: unsaturated)" : ""}`);
  }
  return r;
}
async function satReqRow(sd: Side, label: string, u: SatUser, shares: bigint) {
  const s0 = await satState(sd), cap = leanReqCap(shares, s0.I, s0.F, s0.totSh);
  const note = `I ${s0.I} F ${s0.F} I+F ${s0.I + s0.F} satAdd64 ${satAdd64(s0.I, s0.F)}; shares ${shares} totSh ${s0.totSh}; lean port cap ${cap}; unsaturated cap ${(shares * (s0.I + s0.F)) / s0.totSh}; checked-add I+F ${s0.I + s0.F > M64 ? "OVERFLOWS u64 (ea503af: error)" : "fits"}`;
  const r: any = await row(sd, label, [satReq(sd, u, shares)], { signers: [sd.user(u)], track: tS(u), note });
  if (r.ok && !r.skip) {
    const r1 = await satRc(sd, u), okP = r1.exitCapPayout === cap && r1.pendingWithdrawShares === shares;
    (st.satChecks ??= []).push({ side: sd.name, label, kind: "request", shares: shares.toString(), predictedCap: cap.toString(), cap: r1.exitCapPayout.toString(), saturated: s0.I + s0.F > M64, match: okP, sig: r.sig }); save();
    say(`    -> exitCapPayout ${r1.exitCapPayout} vs lean port ${cap} ${okP ? "MATCH" : "**MISMATCH**"}`);
  }
  return r;
}
async function satWdRow(sd: Side, label: string, u: SatUser, burn: bigint, o: { minPayout?: "pred" | "pred+1" } = {}) {
  const s0 = await satState(sd), r0 = await satRc(sd, u);
  const pv = insQueuedWithdrawPayout(s0.pool!, r0, burn, s0.I);
  const minPayout = o.minPayout === "pred" ? pv.payout : o.minPayout === "pred+1" ? pv.payout + 1n : undefined;
  const note = `cash I ${s0.I} F ${s0.F} totSh ${s0.totSh}; burn ${burn} of pending ${r0.pendingWithdrawShares}, cap ${r0.exitCapPayout}; live floor(burn*I/totSh) ${pv.live}, capped ${pv.payout} (left ${pv.left})`;
  const bal0 = BigInt((await retry(() => conn.getTokenAccountBalance(sd.sAta(sd.user(u).publicKey)), "bal")).value.amount);
  const r: any = await row(sd, label, [satWd(sd, u, burn, minPayout)], { signers: [sd.user(u)], track: tS(u), note });
  if (r.ok && !r.skip) {
    const bal1 = BigInt((await retry(() => conn.getTokenAccountBalance(sd.sAta(sd.user(u).publicKey)), "bal")).value.amount), s1 = await satState(sd);
    const okP = bal1 - bal0 === pv.payout && s0.I - s1.I === pv.payout && s1.F === s0.F;
    (st.satChecks ??= []).push({ side: sd.name, label, kind: "withdraw", burn: burn.toString(), predicted: pv.payout.toString(), paid: (bal1 - bal0).toString(), live: pv.live.toString(), cap: r0.exitCapPayout.toString(), fromCash: s0.I - s1.I === bal1 - bal0, fUnchanged: s1.F === s0.F, match: okP, sig: r.sig }); save();
    say(`    -> paid ${bal1 - bal0} vs predicted ${pv.payout} ${okP ? "MATCH (from cash I; F unchanged)" : "**MISMATCH**"}`);
  }
  return r;
}
async function sat1a(sd: Side) {
  const u1 = sd.user("U1").publicKey, VAs = sd.sVA(), Ms = sd.sMkt();
  await row(sd, "sat init Ms.ins: market from another DEX's quote mint = MINT [hand]", [initIx({ pool: sd.sPool()[0], payer: u1, market: Ms, dex: sd.sDex(), mint: MINT, data: initData({ bump: sd.sPool()[1], cooldown: 0n, delay: D }) })], { signers: [sd.user("U1")], track: ["Ms", "Ms.ins", "U1"] });
  await rowMust("ok", sd, "sat InitPool Ms.ins (kind 0, delay 150)", [insInitPool(INSM, { payer: u1, market: Ms, dex: sd.sDex(), quoteMint: sd.sMint(), percolatorProgram: P, cooldownSlots: 0n, withdrawDelaySlots: D, poolKind: 0 })], { signers: [sd.user("U1")], track: ["Ms", "Ms.ins", "U1"] });
  await satDepRow(sd, "sat dep Ms.ins WH: $1,000,000 (first: totalShares ~ 1e12)", "WH", SAT.whale, { fresh: true });
  await satDepRow(sd, "sat dep Ms.ins U1: $1.000001", "U1", 1_000_001n, { fresh: true });
  await satDepRow(sd, "sat dep Ms.ins U2: $2.345679", "U2", 2_345_679n, { fresh: true });
  await rowMust("ok", sd, "sat core op 8 DepositInsurance: the rest of u64::MAX -> Ms (funder)", [depositInsurance(P, VAs, { market: Ms, depositor: O, sourceToken: sd.sAta(O), amount: SAT.donation })], { track: ["Ms", "F.sata", "SV"] });
  for (const w of ["PW", "PL"] as const)
    await rowMust("ok", sd, `sat core op 6 DepositCollateral 1.25e16 -> ${w}`, [depositCollateral(P, VAs, { portfolio: sd.sPfl(w).publicKey, depositor: O, sourceToken: sd.sAta(O), amount: SAT.collat })], { track: [w, "F.sata", "SV"] });
  await rowMust("ok", sd, "sat core op 4 UpdateOracle p0 (fresh oracle, empty market)", [updateOracle(P, { market: Ms, oracleAuth: O, price: SAT.p0 })], { track: ["Ms"] });
  await rowMust("ok", sd, "sat core op 11 Trade OPEN qty 9e10 at mark (PL long / PW short, notional 9e16)", [tradeOpen(P, { dex: sd.sDex(), market: Ms, longPortfolio: sd.sPfl("PL").publicKey, longOwner: sd.sOwner("OL").publicKey, shortPortfolio: sd.sPfl("PW").publicKey, shortOwner: sd.sOwner("OW").publicKey, qty: SAT.qty })],
    { signers: [sd.sOwner("OL"), sd.sOwner("OW")], track: ["Ms", "PW", "PL"] });
  await satSnap(sd, "sat after trade");
}
/** the oracle walk: deterministic prices p -> p - floor(p * 99 / 10000) down to <= p0 / 2 (not recorded: 70 txs) */
async function sat1walk(sd: Side) {
  const target = SAT.p0 / 2n;
  for (let i = 0; ; i++) {
    const m = parseMarket((await acctR(sd.sMkt()))!);
    if (m.markPrice <= target) { sd.sat.walk = { steps: i, finalMark: m.markPrice.toString() }; save(); say(`  walk done: mark ${m.markPrice} (${(sd.sat.walkSigs ?? []).length} updates)`); break; }
    const next = m.markPrice - (m.markPrice * SAT.stepBps) / 10_000n;
    for (let a = 0; ; a++) {
      try { const sig = await ok(`walk ${m.markPrice} -> ${next}`, [updateOracle(P, { market: sd.sMkt(), oracleAuth: O, price: next })], [], true); (sd.sat.walkSigs ??= []).push(sig); save(); break; }
      catch (e) { const msg = String((e as Error)?.message ?? e); if (a < 5) { say(`  (walk step retry: ${/0x7e/.test(msg) ? "126 oracle already updated in this slot" : maskSecrets(msg).slice(0, 140).replace(/\n/g, " ")})`); await sleep(1500); const m2 = parseMarket((await acctR(sd.sMkt()))!); if (m2.markPrice !== m.markPrice) break; continue; } throw e; }
    }
    if (i % 10 === 0) say(`  walk step ${i}: ${m.markPrice} -> ${next}`);
  }
}
async function sat1front(sd: Side) {
  const VAs = sd.sVA(), Ms = sd.sMkt(), PW = sd.sPfl("PW").publicKey, OW = sd.sOwner("OW");
  await rowMust("ok", sd, "sat core op 10 RefreshLeg PW (the WINNER first: posPnl fronted from I -> F)", [refreshLeg(P, { dex: sd.sDex(), market: Ms, portfolio: PW })], { track: ["Ms", "PW", "SD"] });
  const pw = parsePortfolio((await acctR(PW))!), free = pw.capital + pw.totalLockedMm - pw.totalIm, amt = free < pw.capital ? free : pw.capital;
  const m1 = parseMarket((await acctR(Ms))!);
  say(`    after the front: I ${m1.insurance} F ${m1.insFronted} (I+F ${m1.insurance + m1.insFronted}); PW capital ${pw.capital} lockedMm ${pw.totalLockedMm} totalIm ${pw.totalIm} -> withdraw ${amt}`);
  const wix = (await withLegRefresh(conn, [withdrawCollateral(P, VAs, { portfolio: PW, owner: OW.publicKey, destToken: sd.sAta(OW.publicKey), amount: amt })], { percolator: P })).instructions;
  await rowMust("ok", sd, "sat core op 7 WithdrawCollateral PW: all free capital (client withLegRefresh: RefreshLeg + the leg's market)", wix,
    { signers: [OW], track: ["Ms", "PW", "OW.sata", "SV"], note: `capital ${pw.capital} + lockedMm ${pw.totalLockedMm} - totalIm ${pw.totalIm} = ${free}` });
  const bal = BigInt((await retry(() => conn.getTokenAccountBalance(sd.sAta(OW.publicKey)), "bal")).value.amount);
  await rowMust("ok", sd, "sat core op 8 DepositInsurance: OW donates the withdrawn capital back -> Ms (I + F > 2^64)", [depositInsurance(P, VAs, { market: Ms, depositor: OW.publicKey, sourceToken: sd.sAta(OW.publicKey), amount: bal })], { signers: [OW], track: ["Ms", "OW.sata", "SV"], note: `amount ${bal}` });
  const s = await satState(sd), supply = BigInt((await retry(() => conn.getTokenSupply(sd.sMint()), "supply")).value.amount), vault = BigInt((await retry(() => conn.getTokenAccountBalance(sd.sVault()), "bal")).value.amount);
  sd.sat.saturated = { I: s.I.toString(), F: s.F.toString(), sum: (s.I + s.F).toString(), over: s.I + s.F > M64, totSh: s.totSh.toString(), supply: supply.toString(), vault: vault.toString() }; save();
  say(`    SATURATION: I ${s.I} + F ${s.F} = ${s.I + s.F} ${s.I + s.F > M64 ? ">" : "<="} u64::MAX ${M64}; vault ${vault}, mint supply ${supply}, totalShares ${s.totSh}`);
  if (s.I + s.F <= M64) throw new Error(`${sd.name}: I + F did not pass u64::MAX`);
  await satSnap(sd, "sat saturated");
}
async function sat1ba(sd: Side) {
  // (b) deposits while I + F >= 2^64
  await satDepRow(sd, "sat dep Ms.ins U2: $1.000000 mints 0 at NAV/share ~1.8e7 (103?)", "U2", 1_000_000n);
  await satDepRow(sd, "sat dep Ms.ins U3: $100,000,000 FRESH receipt (half-amount mint)", "U3", 100_000_000_000_000n, { fresh: true });
  { // an amount just over a share boundary: the unsaturated formula (client insDepositMint) says k, the half-amount mint k - 1
    const s0 = await satState(sd), N = s0.I + s0.F, t = s0.totSh;
    let amt = 0n;
    for (let k = 1000n; k < 2_000_000n && amt === 0n; k++) { const c = (k * N + t - 1n) / t; if (c % 2n === 1n && (c * t) / N === k && leanDepositMint(t, s0.I, s0.F, c).minted === k - 1n) amt = c; }
    if (amt === 0n) throw new Error("no boundary amount found");
    await satDepRow(sd, "sat dep Ms.ins U2: share-boundary amount, minShares = client insDepositMint (unsaturated: one share too many) (510?)", "U2", amt, { minShares: "client" });
    await satDepRow(sd, "sat dep Ms.ins U2: share-boundary amount, minShares = lean port (half-amount mint: k - 1)", "U2", amt, { minShares: "pred" }); }
  await satDepRow(sd, "sat dep Ms.ins U1: $3,333,333.333333 minShares = predicted + 1 (510?)", "U1", 3_333_333_333_333n, { minShares: "pred+1" });
  await satDepRow(sd, "sat dep Ms.ins U1: $3,333,333.333333 minShares = predicted (odd amount: amount >> 1 drops an atom)", "U1", 3_333_333_333_333n, { minShares: "pred" });
  // (a) requests at the saturated NAV
  await satReqRow(sd, "sat req Ms.ins WH: all (nav = satAdd64(I, F) = u64::MAX)", "WH", (await satRc(sd, "WH")).shares);
  await satReqRow(sd, "sat req Ms.ins U1: all", "U1", (await satRc(sd, "U1")).shares);
  await satReqRow(sd, "sat req Ms.ins U3: half", "U3", (await satRc(sd, "U3")).shares / 2n);
  await satSnap(sd, "sat after part 1");
  say(`conservation (sat DEX): ${(await conservation(conn, P, sd.sDex())).line}`);
}
// ------------------------------------------------------------------ saturation part 2 (other binary: deposits into old receipts, (c) withdraws, closes)
async function sat2(sd: Side) {
  await satDepRow(sd, "sat p2 dep Ms.ins U2: $20,000,000 onto the part-1 receipt (half-amount mint)", "U2", 20_000_000_000_000n);
  await satDepRow(sd, "sat p2 dep Ms.ins U3: $1,234,567.891011 onto the part-1 receipt with a pending request", "U3", 1_234_567_891_011n);
  await satWdRow(sd, "sat wd Ms.ins U2: no request (511?)", "U2", 1n);
  { const r = await satRc(sd, "WH"); await waitSlot(r.withdrawUnlockSlot, "WH's request (part 1)"); }
  { const r = await satRc(sd, "WH");
    await satWdRow(sd, "sat wd Ms.ins WH: all matured, minPayout = payout + 1 (515?)", "WH", r.pendingWithdrawShares, { minPayout: "pred+1" });
    await satWdRow(sd, "sat wd Ms.ins WH: all matured, minPayout = payout (cash: burn x I / totSh < cap)", "WH", r.pendingWithdrawShares, { minPayout: "pred" }); }
  await satWdRow(sd, "sat wd Ms.ins U1: all matured", "U1", (await satRc(sd, "U1")).pendingWithdrawShares);
  await satWdRow(sd, "sat wd Ms.ins U3: the requested half", "U3", (await satRc(sd, "U3")).pendingWithdrawShares);
  await satReqRow(sd, "sat req Ms.ins U2: all", "U2", (await satRc(sd, "U2")).shares);
  await satReqRow(sd, "sat req Ms.ins U3: the rest", "U3", (await satRc(sd, "U3")).shares);
  { const a = await satRc(sd, "U2"), b = await satRc(sd, "U3"); await waitSlot(a.withdrawUnlockSlot > b.withdrawUnlockSlot ? a.withdrawUnlockSlot : b.withdrawUnlockSlot, "U2 / U3 requests"); }
  await satWdRow(sd, "sat wd Ms.ins U2: all", "U2", (await satRc(sd, "U2")).pendingWithdrawShares);
  await satWdRow(sd, "sat wd Ms.ins U3: the rest", "U3", (await satRc(sd, "U3")).pendingWithdrawShares);
  for (const u of SAT_USERS) await row(sd, `sat close Ms.ins ${u}`, [insCloseReceipt(INSM, { receipt: sd.sRk(u).publicKey, owner: sd.user(u).publicKey })], { signers: [sd.user(u)], track: [`SR.${u}`, u === "WH" ? "WH" : u] });
  await satSnap(sd, "sat after part 2");
  say(`conservation (sat DEX): ${(await conservation(conn, P, sd.sDex())).line}`);
}
/** Core-only unwind of the trade (rows, so both binaries' sides show the same Core behaviour) */
async function sat2unwind(sd: Side) {
  const Ms = sd.sMkt(), dx = sd.sDex(), VAs = sd.sVA();
  { const m = parseMarket((await acctR(Ms))!); if (m.status === 0) await waitSlot(m.lastOracleSlot + SAT.maxStaleness + 2n, "the sat oracle to go stale (StartWindDown)"); }
  await row(sd, "sat core op 14 StartWindDown Ms (oracle stale)", [startWindDown(P, { market: Ms })], { track: ["Ms"] });
  for (const w of ["PL", "PW"] as const) await row(sd, `sat core op 13 ClearDeadLeg ${w} (wind-down close)`, [clearDeadLeg(P, { dex: dx, market: Ms, portfolio: sd.sPfl(w).publicKey })], { track: ["Ms", w, "SD"] });
  await row(sd, "sat core op 16 ResolveMarket Ms", [resolveMarket(P, { dex: dx, market: Ms })], { track: ["Ms", "SD"] });
  for (const w of ["PW", "PL"] as const) await row(sd, `sat core op 17 ClaimResolved ${w}`, [claimResolved(P, { dex: dx, market: Ms, portfolio: sd.sPfl(w).publicKey })], { track: ["Ms", w, "SD"] });
  for (const [w, o] of [["PW", "OW"], ["PL", "OL"]] as const) {
    const pf = parsePortfolio((await acctR(sd.sPfl(w).publicKey))!), own = sd.sOwner(o);
    if (pf.capital > 0n) await row(sd, `sat core op 7 WithdrawCollateral ${w}: all capital`, (await withLegRefresh(conn, [withdrawCollateral(P, VAs, { portfolio: sd.sPfl(w).publicKey, owner: own.publicKey, destToken: sd.sAta(own.publicKey), amount: pf.capital })], { percolator: P })).instructions, { signers: [own], track: [w, `${o}.sata`, "SV", "SD"], note: `capital ${pf.capital}` });
    await row(sd, `sat core op 19 CloseAccount ${w}`, [closeAccount(P, { account: sd.sPfl(w).publicKey, authority: own.publicKey, destination: O })], { signers: [own], track: [w] });
  }
  await satSnap(sd, "sat after unwind");
  say(`conservation (sat DEX): ${(await conservation(conn, P, dx)).line}`);
}
/** parsed sat state (no slot fields / keys): must be equal between paired sides */
async function satSnap(sd: Side, label: string) {
  const s = await satState(sd), out: Record<string, unknown> = {};
  out.Ms = { insurance: s.m.insurance, insFronted: s.m.insFronted, buffer: s.m.buffer, status: s.m.status, markPrice: s.m.markPrice, realizedPool: s.m.realizedPool, totalPosPnl: s.m.totalPosPnl, oiLong: s.m.oiLong, oiShort: s.m.oiShort };
  out["Ms.ins"] = s.pool ? { totalShares: s.pool.totalShares } : null;
  for (const u of SAT_USERS) { const b = await acctR(sd.sRk(u).publicKey); out[`SR.${u}`] = !b ? "(gone)" : b.readUInt32LE(0) !== 0x52534e49 ? `magic 0x${b.readUInt32LE(0).toString(16)}` : (({ shares, pendingWithdrawShares, exitCapPayout, minShares }) => ({ shares, pendingWithdrawShares, exitCapPayout, minShares }))(parseModuleInsReceipt(b)); }
  for (const w of ["PW", "PL"] as const) { const b = await acctR(sd.sPfl(w).publicKey); if (!b || b.readUInt32LE(0) !== 0x4f4c4650) { out[w] = "(closed)"; continue; } const p = parsePortfolio(b); out[w] = { capital: p.capital, lockedMm: p.totalLockedMm, totalIm: p.totalIm, legs: p.legs.map((l) => ({ side: l.side, rawBasis: l.rawBasis, posPnl: l.posPnl })) }; }
  for (const u of [...SAT_USERS, "OW", "OL"] as const) { const k = u === "OW" || u === "OL" ? sd.sOwner(u).publicKey : sd.user(u as SatUser).publicKey; const b = await getAcc(sd.sAta(k)); out[`${u}.sata`] = b ? Buffer.from(b.data).readBigUInt64LE(64) : "(closed)"; }
  { const b = await getAcc(sd.sVault()); out.SV = b ? Buffer.from(b.data).readBigUInt64LE(64) : null; }
  fs.appendFileSync(ROWS, J({ type: "snap", side: sd.name, label, impl: curImpl, state: out }) + "\n");
  say(`  snapshot ${sd.name} ${label}: ${J(out).slice(0, 400)}...`);
}

/** parsed pools / markets / receipts with the slot fields and the per-side keys left out: must be equal between paired sides */
async function snapshot(sd: Side, label: string) {
  const out: Record<string, unknown> = {};
  for (const p of Object.keys(POOLS) as PoolName[]) { const b = await acctR(sd.pool(p)[0]); out[p] = b ? (({ totalShares, poolKind, cooldownSlots, withdrawDelaySlots }) => ({ totalShares, poolKind, cooldownSlots, withdrawDelaySlots }))(parseInsPool(b)) : null; }
  for (const m of ["Ma", "Mb"] as const) { const k = parseMarket((await acctR(sd.market(m)))!); out[m] = { insurance: k.insurance, insFronted: k.insFronted, buffer: k.buffer, status: k.status }; }
  for (const [u, p] of RECEIPTS) { const b = await acctR(sd.rk(u, p).publicKey); out[`R.${u}.${p}`] = !b ? "(gone)" : b.readUInt32LE(0) !== 0x52534e49 ? `magic 0x${b.readUInt32LE(0).toString(16)}` : (({ shares, pendingWithdrawShares, exitCapPayout, minShares }) => ({ shares, pendingWithdrawShares, exitCapPayout, minShares }))(parseModuleInsReceipt(b)); }
  for (const u of USERS) out[`${u}.usdc`] = (await retry(() => conn.getTokenAccountBalance(ata(sd.user(u).publicKey)), "tokenBalance")).value.amount;
  fs.appendFileSync(ROWS, J({ type: "snap", side: sd.name, label, impl: curImpl, state: out }) + "\n");
  say(`  snapshot ${sd.name} ${label}: ${J(out).slice(0, 300)}...`);
}

// ------------------------------------------------------------------ phases (segments: each runs to completion; the budget is checked between them)
type Seg = [string, (sd: Side) => Promise<void>];
const SEGS: Record<1 | 2 | 3, Seg[]> = {
  1: [["init", p1init], ["dep", p1dep], ["req", p1req], ["sat1a", sat1a], ["sat1walk", sat1walk], ["sat1front", sat1front], ["sat1ba", sat1ba]],
  2: [["p2dep", p2dep], ["instant", p2instant], ["queue", p2queue], ["matured", p2matured], ["close", p2close], ["sat2", sat2], ["sat2unwind", sat2unwind]],
  3: [["sat1a", sat1a], ["sat1walk", sat1walk], ["sat1front", sat1front], ["sat1ba", sat1ba], ["sat2", sat2], ["sat2unwind", sat2unwind]],   // rehearsal: saturation only
};
async function phase(impl: Impl, work: [SideName, 1 | 2 | 3][]) {
  await requireLive(impl); curImpl = impl;
  for (const [n, part] of work) {
    const sd = side(n);
    for (const [seg, f] of SEGS[part]) {
      const k = `${n}.p${part}.${seg}`;
      if (st.segDone?.[k]) continue;
      if (Date.now() - T0 > BUDGET_MS) throw new MoreToDo(`budget used: next segment ${k}`);
      say(`== ${n} part ${part} segment ${seg} under ${impl}`);
      curPart = part === 3 ? 0 : part;
      await f(sd);
      await requireLive(impl);
      (st.segDone ??= {})[k] = impl; save();
    }
  }
}
async function cleanup() {
  await requireLive("lean");
  const allLive = await discoverModuleInsReceipts(conn, INSM);
  const ours = new Set<string>();
  for (const n of SIDES) for (const p of Object.keys(POOLS) as PoolName[]) ours.add(side(n).pool(p)[0].toBase58());
  for (const n of SAT_SIDES) if (side(n).sat?.market) ours.add(side(n).sPool()[0].toBase58());
  const live = allLive.filter((r) => ours.has(r.data.pool.toBase58()));
  say(`live receipts of our pools: ${live.length}; of the whole insurance program ${INSM.toBase58()}: ${allLive.length}`);
  if (live.length) throw new Error("receipts still live: run the parts first");
  for (const n of SIDES) {
    const sd = side(n);
    for (const p of Object.keys(POOLS) as PoolName[]) { const pl = parseInsPool((await acctR(sd.pool(p)[0]))!), m = parseMarket((await acctR(sd.market(POOLS[p].m)))!);
      say(`  ${n} pool ${p}: totalShares ${pl.totalShares} (dead shares only), residue $${U(POOLS[p].kind === 0 ? m.insurance : m.buffer ?? 0n)} in ${POOLS[p].m}.${POOLS[p].kind === 0 ? "insurance" : "buffer"}`); }
    for (const u of USERS) {
      const kp = sd.user(u), a = ata(kp.publicKey), info = await getAcc(a);
      if (info) {
        const amt = BigInt((await conn.getTokenAccountBalance(a)).value.amount);
        await ok(`${n}.${u}: USDC $${U(amt)} back to the funder + close the ATA`, [...(amt > 0n ? [createTransferInstruction(a, ata(O), kp.publicKey, amt)] : []), createCloseAccountInstruction(a, kp.publicKey, kp.publicKey)], [kp]);
      }
    }
  }
  for (const n of SAT_SIDES) {
    const sd = side(n); if (!sd.sat?.market) continue;
    const s = await satState(sd), vault = BigInt((await retry(() => conn.getTokenAccountBalance(sd.sVault()), "bal")).value.amount);
    say(`  ${n} sat: pool totalShares ${s.totSh}, Ms insurance ${s.I} insFronted ${s.F} status ${s.m.status}; vault ${vault}`);
    // burn every sat-mint token held by our wallets and close the ATAs (the mint is throwaway)
    const holders: [string, Keypair | null, PublicKey][] = [["F", null, O], ...SAT_USERS.map((u) => [u, sd.user(u), sd.user(u).publicKey] as [string, Keypair, PublicKey]), ["OW", sd.sOwner("OW"), sd.sOwner("OW").publicKey], ["OL", sd.sOwner("OL"), sd.sOwner("OL").publicKey]];
    for (const [nm, kp, k] of holders) {
      const a = sd.sAta(k), info = await getAcc(a); if (!info) continue;
      const amt = Buffer.from(info.data).readBigUInt64LE(64);
      await ok(`${n}.sat ${nm}: burn ${amt} + close the ATA`, [...(amt > 0n ? [createBurnInstruction(a, sd.sMint(), k, amt)] : []), createCloseAccountInstruction(a, k, k)], kp ? [kp] : []);
    }
    const supply = BigInt((await retry(() => conn.getTokenSupply(sd.sMint()), "supply")).value.amount);
    sd.sat.end = { supply: supply.toString(), vault: vault.toString(), I: s.I.toString(), F: s.F.toString(), status: s.m.status }; save();
    say(`  ${n} sat: mint supply after the burns ${supply} (= what stays in the sat vault ${vault})`);
  }
  // sweep SOL of every wallet we made
  const wallets: [string, Keypair][] = [];
  for (const n of SIDES) for (const u of USERS) wallets.push([`${n}.${u}`, side(n).user(u)]);
  for (const n of SAT_SIDES) { const sd = side(n); if (!sd.sat?.market) continue; wallets.push([`${n}.WH`, sd.user("WH")], [`${n}.OW`, sd.sOwner("OW")], [`${n}.OL`, sd.sOwner("OL")]); if (n === "RH") for (const u of USERS) wallets.push([`RH.${u}`, sd.user(u)]); }
  for (const [nm, kp] of wallets) { const bal = await conn.getBalance(kp.publicKey, "confirmed"); if (bal > 0) await ok(`${nm}: sweep ${bal / 1e9} SOL to the funder`, [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: O, lamports: bal })], [kp]); }
  say(`conservation (matrix DEX): ${(await conservation(conn, P, DEX)).line}`);
  st.balanceEnd = await conn.getBalance(O, "confirmed"); save();
  say(`funder SOL: start ${st.balanceStart / 1e9}, now ${st.balanceEnd / 1e9}, delta ${(st.balanceEnd - st.balanceStart) / 1e9} (shared wallet: indicative); recorded tx fees ${st.fees / 1e9} SOL`);
}

// ------------------------------------------------------------------ token deltas of the shared accounts (from the tx meta)
const TOKD = `${OUT}/token-deltas.json`;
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
  const pi = await programData(INSM), pc = await programData(P);
  st.programDataEnd = { ins: { codeLen: pi.codeLen, lamports: pi.lamports }, core: { codeLen: pc.codeLen, lamports: pc.lamports } }; save();
  for (const [n, prog, elf] of [["insurance", INSM, ELF.lean], ["core", P, ELF.core]] as const) {
    const b = fs.readFileSync(elf), h = await programCodeHash(conn, prog, b.length);
    say(`${n} ${prog.toBase58()}: on-chain sha256 ${h?.sha256} ${h?.sha256 === sha(b) && h?.restZero ? `== ${path.basename(elf)} 032604b` : "!= 032604b"}, code space ${h?.codeLen} B, authority ${h?.authority}`);
  }
}

// ------------------------------------------------------------------ compare
function compare() {
  const all = fs.readFileSync(ROWS, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const rows = all.filter((r) => r.type === "row"), snaps = all.filter((r) => r.type === "snap");
  const tok: Record<string, { vault: string; fAta: string }> = fs.existsSync(TOKD) ? JSON.parse(fs.readFileSync(TOKD, "utf8")) : {};
  const by = (s: string, sat: boolean) => new Map<string, any>(rows.filter((r) => r.side === s && r.label.startsWith("sat ") === sat).map((r) => [r.label, { ...canon(r), tok: tok[r.sig] ?? null }]));
  const res = (r: any) => (r ? (r.ok ? "ok" : r.code !== null ? `err ${r.code}` : `err ${String(r.err).replace(/[{}"]/g, "").replace("InstructionError:", "")}`) : "-");
  const cuOf = (r: any, who: string) => r?.cu?.filter((c: string) => c.startsWith(`${who}:`)).map((c: string) => c.split(":")[1]).join("+") || "-";
  const lines: string[] = [];
  let totalMism = 0, totalPaired = 0;
  const section = (title: string, a: string, b: string, sat: boolean) => {
    const A = by(a, sat), B = by(b, sat);
    lines.push(`## ${title}`, "", `| step | ${a} | ${b} | INS CU ${a} / ${b} | Core CU | module events | Core events | account deltas | SPL vault / funder ATA (tx meta) | logs |`, "|---|---|---|---|---|---|---|---|---|---|");
    let mism = 0, paired = 0;
    for (const label of [...new Set([...A.keys(), ...B.keys()])]) {
      const x = A.get(label), y = B.get(label);
      if (!x || !y) { lines.push(`| ${label} | ${res(x)} ${x?.impl ?? ""} | ${res(y)} ${y?.impl ?? ""} | | | | | (one side only) | | |`); mism++; continue; }
      paired++;
      const same = { st: x.ok === y.ok && x.code === y.code && x.err === y.err, ie: J(x.insEvents) === J(y.insEvents), ce: J(x.coreEvents) === J(y.coreEvents), d: J(x.deltas) === J(y.deltas), t: x.tok !== null && J(x.tok) === J(y.tok), l: J(x.logs) === J(y.logs) };
      const allSame = Object.values(same).every(Boolean); if (!allSame) mism++;
      const tag = (q: boolean) => (q ? "" : " **DIFF**");
      lines.push(`| ${label} | ${res(x)} (${x.impl}) | ${res(y)} (${y.impl})${tag(same.st)} | ${cuOf(x, "INS")} / ${cuOf(y, "INS")} | ${cuOf(x, "P")} / ${cuOf(y, "P")} | ${x.insEvents.join(" ") || "-"}${tag(same.ie)} | ${x.coreEvents.join(" ") || "-"}${tag(same.ce)} | ${same.d ? `same (${Object.keys(x.deltas).filter((k) => !["DEX", "VAULT", "F.ata"].includes(k) || x.deltas[k].length).join(",") || "none"})` : "**DIFF**"} | ${x.tok ? `${x.tok.vault} / ${x.tok.fAta}` : "?"}${same.t ? "" : " **DIFF**"} | ${same.l ? `same (${x.logs.length})` : "**DIFF**"} |`);
      if (!allSame) lines.push(`|  ↳ ${x.sig} / ${y.sig} | | | | | | | ${same.d ? "" : J({ [a]: x.deltas, [b]: y.deltas }).replace(/\|/g, "/").slice(0, 1500)} | | ${same.l ? "" : J(diffLines(x.logs, y.logs)).replace(/\|/g, "/").slice(0, 1500)} |`);
    }
    const labs = [...new Set(snaps.filter((s) => (s.side === a || s.side === b) && s.label.startsWith("sat ") === sat).map((s) => s.label))];
    for (const lab of labs) {
      const sa = snaps.filter((s) => s.side === a && s.label === lab).pop(), sb = snaps.filter((s) => s.side === b && s.label === lab).pop();
      const eq = sa && sb && J(sa.state) === J(sb.state); if (!eq) mism++;
      lines.push(`| snapshot ${lab} | | | | | | | ${eq ? "same" : `**DIFF** ${J(sa?.state).slice(0, 700)} / ${J(sb?.state).slice(0, 700)}`} | | |`);
    }
    lines.push("", `**${mism} mismatch(es) of ${paired} paired rows** (${title})`, "");
    totalMism += mism; totalPaired += paired;
  };
  section("Matrix, lean control (ML, lean) vs AnTT (MA, AnTT)", "ML", "MA", false);
  section("Matrix, cross-binary: MX2 (part 1 lean -> part 2 AnTT) vs MX1 (part 1 AnTT -> part 2 lean)", "MX2", "MX1", false);
  section("Saturation (I + F > 2^64), lean control (ML) vs AnTT (MA)", "ML", "MA", true);
  section("Saturation, cross-binary: MX2 (part 1 lean -> part 2 AnTT) vs MX1 (part 1 AnTT -> part 2 lean)", "MX2", "MX1", true);
  // the saturation checks against the lean port
  const checks: any[] = st.satChecks ?? [];
  const chk = ["## Saturation checks against the port of lean's satAdd64 / depositMintShares / request cap (every side, incl. the RH rehearsal)", "",
    "| side | step | kind | path / saturated | predicted (lean port) | on chain | client insDepositMint | match |", "|---|---|---|---|---|---|---|---|",
    ...checks.map((c) => `| ${c.side} | ${c.label} | ${c.kind} | ${c.kind === "deposit" ? c.path : c.kind === "request" ? (c.saturated ? "saturated" : "fits") : `live ${c.live} / cap ${c.cap}${c.fromCash ? ", from cash" : ""}${c.fUnchanged ? ", F unchanged" : ""}`} | ${c.predicted ?? c.predictedCap} | ${c.minted ?? c.cap ?? c.paid} | ${c.kind === "deposit" ? `${c.client ?? "err"}${c.client !== null && c.client !== c.minted ? " (≠)" : ""}` : ""} | ${c.match ? "yes" : "**NO**"} |`),
    "", `${checks.filter((c) => c.match).length} / ${checks.length} match.`, ""];
  const sats = SAT_SIDES.map((n) => st.sides[n]?.sat?.saturated ? `${n}: I ${st.sides[n].sat.saturated.I} + F ${st.sides[n].sat.saturated.F} = ${st.sides[n].sat.saturated.sum} (vault ${st.sides[n].sat.saturated.vault}, supply ${st.sides[n].sat.saturated.supply}, totalShares ${st.sides[n].sat.saturated.totSh})` : `${n}: -`).join("; ");
  const head = [`# AnTT InsFull (ops 0-5) vs lean 032604b insurance_module.so on devnet (test #3)`, "",
    `AnTT ELF: insfull.so sha256 ${EXPECT.antt} (184,992 B); lean: frozen-032604b insurance_module.so sha256 ${EXPECT.lean} (29,352 B); Core: frozen-032604b percolator.so sha256 ${EXPECT.core} (113,920 B).`,
    `Stack (test #1): percolator ${P.toBase58()}, insurance ${INSM.toBase58()}; matrix DEX ${DEX.toBase58()} (fresh, stack test mint ${MINT.toBase58()}). Withdraw delay D = ${D} slots.`,
    `Upgrades: ${J((st.swaps ?? []).map((s: any) => `${s.n}:${s.tag}@${s.slot} sha ${String(s.onchainSha).slice(0, 8)} (${s.codeLen} B)`))}. Extends: ${J((st.extends ?? []).map((e: any) => `${e.tag} ${e.fromLen}->${e.toLen} (+${e.rentLamports / 1e9} SOL)`))}.`,
    `Saturation state reached (before (a)/(b)): ${sats}.`,
    "", `Columns as in test #2: status (impl), CU module / Core, events (slot -> <S>, slot + D -> <S+D>, marketId -> <MID>), account deltas (changed 8-byte words, keys symbolized, pool bump masked; matrix Dex / vault / funder ATA numeric, not compared) and the full log.`,
    `TOTAL: ${totalMism} mismatch(es) of ${totalPaired} paired rows`, ""];
  const text = [...head, ...lines, ...chk].join("\n");
  console.log(text); fs.writeFileSync(`${OUT}/compare.md`, text + "\n" + (fs.existsSync(`${OUT}/notes.md`) ? fs.readFileSync(`${OUT}/notes.md`, "utf8") : ""));
}
/** compare-time normalization (as test #2): receipt word @0 bucket -> <S/16>; event 51's bump; small error codes that
 *  equal a marketId; DEX / VAULT / F.ata (matrix-shared) deltas shown, not compared */
function canon(r: any) {
  const mids: Record<string, string> = st.sides[r.side]?.marketIds ?? {};
  const deltas: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(r.deltas as Record<string, string[]>)) {
    deltas[k] = !(k.startsWith("R.") || k.startsWith("SR.")) ? v : v.map((w) => { const m = /^@0=0x([0-9a-f]+)$/.exec(w); if (!m) return w; const n = BigInt(`0x${m[1]}`), hi = n >> 32n, lo = n & 0xffffffffn;
      return `@0=magic 0x${lo.toString(16)} bucket ${hi === BigInt(r.slot) / 16n ? "<S/16>" : `0x${hi.toString(16)}`}`; });
  }
  // each fresh DEX numbers its markets from 1: on a matrix row a marketId equal to the sat market's id is the MATRIX market
  const alias = !r.label.startsWith("sat ") ? (["Ma", "Mb"] as const).find((m) => mids[m] !== undefined && mids[m] === mids.Ms) : undefined;
  if (alias) for (const k of Object.keys(deltas)) deltas[k] = deltas[k].map((w) => w.split("<MID:Ms>").join(`<MID:${alias}>`));
  const cmpDeltas = Object.fromEntries(Object.entries(deltas).filter(([k]) => !["DEX", "VAULT", "F.ata"].includes(k)));
  const insEvents = (r.insEvents as string[]).map((e) => e.replace(/^51\((0x[0-9a-f]+),0x[0-9a-f]+,/, "51($1,<bump>,"));
  const logs = (r.logs as string[]).map((l) => l.replace(/custom program error: <MID:(\w+)>/, (_: string, m: string) => `custom program error: 0x${BigInt(mids[m]).toString(16)}`));
  return { ...r, deltas: cmpDeltas, deltasShown: deltas, insEvents, logs };
}
function diffLines(a: string[], b: string[]) { const out: string[] = []; for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) out.push(`#${i}: ${a[i] ?? "-"} ≠ ${b[i] ?? "-"}`); return out.slice(0, 8); }

// ------------------------------------------------------------------ main
(async () => {
  const cmd = process.argv[2];
  if (cmd !== "compare" && cmd !== "prep") await devnet();
  if (cmd === "prep") prep();
  else if (cmd === "core") await upgradeCore();
  else if (cmd === "setup") await setup();
  else if (cmd === "live") say(`insurance ${INSM.toBase58()} live: ${await liveImpl()}`);
  else if (cmd === "rehearse") await phase("lean", [["RH", 3]]);
  else if (cmd === "lean") await phase("lean", [["ML", 1], ["MX2", 1], ["ML", 2]]);
  else if (cmd === "extend") await extendTo(INSM, fs.statSync(ELF.antt).size, "insurance");
  else if (cmd === "to-antt") await upgradeIns("antt");
  else if (cmd === "antt") await phase("antt", [["MA", 1], ["MX1", 1], ["MX2", 2], ["MA", 2]]);
  else if (cmd === "to-lean" || cmd === "restore") await upgradeIns("lean");
  else if (cmd === "lean2") await phase("lean", [["MX1", 2]]);
  else if (cmd === "cleanup") await cleanup();
  else if (cmd === "token-deltas") await tokenDeltas();
  else if (cmd === "programdata") await programDataNow();
  else if (cmd === "compare") compare();
  else throw new Error("usage: _antt-insfull-devnet-032604b.ts prep|core|extend|to-lean|setup|rehearse|lean|to-antt|antt|lean2|cleanup|token-deltas|programdata|compare|restore|live");
})().catch((e) => {
  if (e instanceof MoreToDo) { console.log(`MORE TO DO: ${e.message} (run the phase again)`); process.exit(3); }
  console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 2500)); process.exit(1);
});
