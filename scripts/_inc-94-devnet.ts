/** DEVNET ONLY. percolator-lean fe3ad04 "fix(incentives): per-target EpochPool + global weightReserve cap (#94)":
 *  the #94 cross-target dilution reproduced on the OLD build (8b17ebc, CQRNKW8u…, one global EpochPool per epoch) and
 *  the same scenario on the NEW build (fe3ad04, fresh id), side by side, on a REALLY drained buffer pool.
 *
 *  Bed: lean-devnet/incentives-fe3ad04/drain.sh (a fresh round-11-layout deployment with mock-Pyth feeds; the BTC
 *  market's buffer pool is a module pool). A bankruptcy driven on BTC charges a chosen bad debt to the buffer, so the
 *  buffer pool's NAV collapses while its share count stays: a later $1 deposit mints ~1000x the shares per dollar.
 *  Two distributors (old program / new program), same genesis targets (ETH insurance pool 5000, BTC buffer pool 5000),
 *  1,000,000 atoms per epoch flat; the SAME receipts (alice: ETH insurance $100; bob: BTC buffer $5 before the drain;
 *  mallory: BTC buffer $1 after the drain) are scored in both, in the same epochs. Epoch C (control: alice + bob), epoch
 *  M (alice + bob + mallory). Every mint is checked against the exact client math.
 *
 *    deploy   fe3ad04 incentives_module.so at a fresh id (+ on-chain hash checks of the 8b17ebc incentives and the governance)
 *    setup    wallets alice / bob / mallory (SOL + bed USDC); alice -> ETH insurance pool $100, bob -> BTC buffer pool $5
 *    liq      Liquidate mode 0 of the bed's victim (needs a bad debt strictly below the BTC buffer): the drain
 *    dist     the two distributors (genesis targets), both InitIncentives in one transaction
 *    run      epochs C and M: pools, mallory's deposit, grace-window submits, claims, the item-4 claim-binding probe,
 *             mallory's full exit; the comparison table and the within-target numbers (item 2)
 *    fixtures accounts / instructions captured by dist / run -> tests/lean/fixtures/inc-fe3ad04.json
 *
 *  Run: lean-devnet/incentives-fe3ad04/drain.sh run scripts/_inc-94-devnet.ts <phase>. Keys:
 *  ~/.config/solana/lean-fe3ad04-inc-devnet (never printed). Env INC94_EPOCH (slots, default 200). */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, ComputeBudgetProgram } from "@solana/web3.js";
import { MINT_SIZE, AuthorityType, createInitializeMint2Instruction, createAssociatedTokenAccountIdempotentInstruction, createSetAuthorityInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  assertCluster, maskSecrets, TOKEN_PROGRAM_ID, MODULE_INS_RECEIPT_SIZE, insDeposit, insRequestWithdraw, insWithdraw, parseInsPool, parseModuleInsReceipt, parseMarket, liquidate, refreshLeg, appendLegMarkets,
  INC_CFG_SIZE, INC_TARGET_SIZE, INC_POOL_SIZE, INC_CHECKPOINT_SIZE, INC_IX, INC_RECORD, deriveIncMintAuthority, deriveIncTarget, deriveIncPool, deriveIncCheckpoint,
  incInitIncentives, incAllocGenesisTargets, incAllocRecord, incAllocPool, incInitEpochPool, incSubmitReceipt, incClaimEpoch, incEpochSlots, incScoreDelta, incReceiptView, incTargetCap,
  parseIncentiveConfig, parseIncEpochPool, parseIncReceiptCheckpoint, parseIncentiveTarget, explainLeanError, SIDE, type IncGenesisTarget,
} from "../src/lean/index.js";
import { HOME, U, loadKp, sendTx, sendNoPreflight, acct, keypairFile, sleep, Checks, programCodeHash } from "./_lean-lib.js";
import { P, DEX, V, MK, mani, conn, funder, O, liqKey, liqTok, snapshot, watched, marketLine, portfolioLine } from "./_r9-liq9-lib.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Re-runs for a later incentives build (14ab47d: owner-signed SubmitReceipt) on the SAME drained bed and the same alice / bob
// wallets + receipts (bob's buffer receipt predates the drain): INC94_VER=<commit> INC94_OUT=<evidence dir> INC94_RUN=<key
// prefix of this run's distributors and mallory's new receipt>. Defaults = the fe3ad04 run.
const VER = process.env.INC94_VER ?? "fe3ad04", RUN = process.env.INC94_RUN ?? "";
const OUT = process.env.INC94_OUT ?? `${REPO}/lean-devnet/incentives-fe3ad04`, KEY_DIR = `${HOME}/.config/solana/lean-fe3ad04-inc-devnet`;
const BUILD_NEW = `/home/ubuntu/build-tree/${VER}/percolator-lean/build`, BUILD_OLD = "/home/ubuntu/build-tree/8b17ebc/percolator-lean/build";
const BUILD_GOV = "/home/ubuntu/build-tree/fe3ad04/percolator-lean/build";   // the reused governance = the 8b17ebc / fe3ad04 governance_module.so
const OLD = new PublicKey("CQRNKW8uKiozHDmGryWk7FtuyJRxrtcquXnWZrrgzfCc"), GOV = new PublicKey("CanbFWMBBXQyrupbrTHfUuvRS8aPBpsfmcDthdYyQHhN");
const L = BigInt(process.env.INC94_EPOCH ?? "200"), MINT_PER_EPOCH = 1_000_000n;
const SF = `${OUT}/state-94.json`, ROWS = `${OUT}/txs-94.jsonl`, CAP = `${OUT}/captures-94.jsonl`;
const J = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v instanceof PublicKey ? v.toBase58() : Buffer.isBuffer(v) ? v.toString("base64") : v));
const st = (): any => (fs.existsSync(SF) ? JSON.parse(fs.readFileSync(SF, "utf8")) : {});
const save = (x: any) => fs.writeFileSync(SF, JSON.stringify(JSON.parse(J(x)), null, 1) + "\n");
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${maskSecrets(l)}`);
const row = (x: Record<string, unknown>) => fs.appendFileSync(ROWS, J({ at: new Date().toISOString(), ...x }) + "\n");
const ck = new Checks();
fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
const key = (n: string) => keypairFile(`${KEY_DIR}/${n}.json`, true).kp;
const USDC = new PublicKey(mani.usdc), INSM = new PublicKey(mani.insuranceModule);
const BTC = mani.markets.BTC, ETH = mani.markets.ETH, BUFP = new PublicKey(BTC.bufPool), ETHINS = new PublicKey(ETH.insPool);
const ata = (mint: PublicKey, owner: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true);
const slotNow = async () => BigInt(await conn.getSlot("confirmed"));
async function until(s: bigint) { for (;;) { const c = await slotNow(); if (c >= s) return c; await sleep(Math.min(6_000, Number(s - c) * 350 + 150)); } }
const rent = (n: number) => conn.getMinimumBalanceForRentExemption(n);
const le8 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };
const PROGS = () => ({ [st().incNew ?? "x"]: "incentives" as const, [OLD.toBase58()]: "incentives" as const, [INSM.toBase58()]: "insurance" as const, [P.toBase58()]: "core" as const });

// ------------------------------------------------------------------ sending
interface Landed { sig: string; slot: bigint }
async function sigSlot(sig: string): Promise<bigint> { for (let i = 0; i < 20; i++) { const s = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: true })).value[0]; if (s?.slot) return BigInt(s.slot); await sleep(400); } return 0n; }
async function land(label: string, payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 400_000): Promise<Landed> {
  await assertCluster(conn, "devnet");
  try { const sig = await sendTx(conn, payer, ixs, signers, cu), slot = await sigSlot(sig); row({ label, ok: true, sig, slot }); say(`  tx  ${label}: slot ${slot} [${sig}]`); return { sig, slot }; }
  catch (e) { const m = maskSecrets(String((e as Error).message)); row({ label, ok: false, err: m }); say(`  ERR ${label}: ${m.slice(0, 300)}`); throw e; }
}
async function refuse(label: string, payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[], code: number): Promise<{ sig: string; code: number | null }> {
  await assertCluster(conn, "devnet");
  const r = await sendNoPreflight(conn, payer, ixs, signers), slot = await sigSlot(r.sig);
  let line = "";
  if (!r.ok) { const tx = await conn.getTransaction(r.sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null); line = explainLeanError(PROGS(), tx?.meta?.logMessages ?? [], r.err ?? undefined).line; }
  const good = !r.ok && r.code === code;
  ck.ok(good, `REFUSED ${label}: ${r.ok ? "LANDED (expected a refusal)" : `${r.code ?? r.err} — client text: "${line}"`} (expected ${code}) slot ${slot} [${r.sig}]`);
  row({ label, ok: r.ok, refusedAsExpected: good, sig: r.sig, code: r.code, err: r.err, expected: code, slot, text: line });
  return { sig: r.sig, code: r.code };
}
async function capture(name: string, k: PublicKey, extra: Record<string, unknown> = {}) { const b = await acct(conn, k); fs.appendFileSync(CAP, J({ kind: "account", name, key: k, len: b?.length ?? 0, data: b ?? Buffer.alloc(0), ...extra }) + "\n"); return b; }
async function captureTx(name: string, sig: string, progs: PublicKey[]) {
  const tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  if (!tx) return;
  const msg = tx.transaction.message, keys = msg.staticAccountKeys, ixs = msg.compiledInstructions.map((ci) => ({ programId: keys[ci.programIdIndex], keys: ci.accountKeyIndexes.map((i) => ({ pubkey: keys[i], isSigner: msg.isAccountSigner(i), isWritable: msg.isAccountWritable(i) })), data: Buffer.from(ci.data) }));
  fs.appendFileSync(CAP, J({ kind: "tx", name, sig, slot: tx.slot, ixs: ixs.filter((x) => progs.some((p) => x.programId.equals(p))), logs: tx.meta?.logMessages ?? [] }) + "\n");
}

// ------------------------------------------------------------------ the OLD (8b17ebc) layout, kept here so the repro still runs with the fe3ad04 client
const OLD_CFG_SIZE = 200, OLD_POOL_SIZE = 72;
const pdaOf = (prog: PublicKey, ...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, prog)[0];
const oldPool = (cfg: PublicKey, e: bigint) => pdaOf(OLD, Buffer.from("incp"), cfg.toBuffer(), le8(e));
const oldAllocPool = (payer: PublicKey, cfg: PublicKey, e: bigint, lamports: bigint) => incAllocRecord(OLD, { payer, kind: INC_RECORD.Pool, record: oldPool(cfg, e), cfg, key2: le8(e), lamports });
const oldInitPool = (cfg: PublicKey, e: bigint) => new TransactionInstruction({ programId: OLD, keys: [{ pubkey: cfg, isSigner: false, isWritable: false }, { pubkey: oldPool(cfg, e), isSigner: false, isWritable: true }], data: Buffer.concat([Buffer.from([INC_IX.InitEpochPool]), le8(e)]) });
// 8b17ebc's SubmitReceipt: the 5-account form (no owner signer; the 14ab47d client appends the owner as a 6th account)
const oldSubmit = (cfg: PublicKey, targetKey: PublicKey, e: bigint, receipt: PublicKey, owner: PublicKey) => { const ix = incSubmitReceipt(OLD, { cfg, targetKey, epoch: e, receipt, owner }); ix.keys = ix.keys.slice(0, 5); ix.keys[2] = { pubkey: oldPool(cfg, e), isSigner: false, isWritable: true }; return ix; };
const oldClaim = (cfg: PublicKey, e: bigint, receipt: PublicKey, owner: PublicKey, mint: PublicKey) => { const ix = incClaimEpoch(OLD, { cfg, targetRecord: PublicKey.default, epoch: e, receipt, owner, mint, destToken: ata(mint, owner) }); ix.keys[1] = { pubkey: oldPool(cfg, e), isSigner: false, isWritable: true }; return ix; };
const parseOldPool = (b: Buffer) => ({ epoch: b.readBigUInt64LE(40), epochMintCap: b.readBigUInt64LE(48), totalScore: b.readBigUInt64LE(56), totalMinted: b.readBigUInt64LE(64) });

// ------------------------------------------------------------------ deploy
async function deploy() {
  const s = st(), cli = process.env.SOLANA_CLI ?? `${HOME}/.local/agave-latest/bin/solana`, RPC = process.env.SOLANA_RPC_URL!;
  await assertCluster(conn, "devnet");
  const f = `${BUILD_NEW}/incentives_module.so`, b = fs.readFileSync(f), kf = process.env.INC94_NEW_KEYPAIR ?? `${KEY_DIR}/incentives_module-${VER}-keypair.json`;   // a deployment shared with another script: its keypair file
  keypairFile(kf, true);
  const id = loadKp(kf).publicKey;
  if (!(await conn.getAccountInfo(id))) {
    say(`deploying incentives_module.so (${b.length} B, sha256 ${sha(b)}) -> ${id.toBase58()} (devnet)`);
    const res = spawnSync(cli, ["program", "deploy", f, "--program-id", kf, "-u", RPC, "-k", `${HOME}/.config/solana/id.json`, "--upgrade-authority", `${HOME}/.config/solana/id.json`], { encoding: "utf8", maxBuffer: 1 << 24 });
    for (const l of `${res.stdout ?? ""}\n${res.stderr ?? ""}`.split("\n").filter((x) => /^(Program Id|Signature|Error)/.test(x.trim()))) say(`    ${maskSecrets(l)}`);
  }
  let h = await programCodeHash(conn, id, b.length); for (let i = 0; i < 20 && h?.sha256 !== sha(b); i++) { await sleep(800); h = await programCodeHash(conn, id, b.length); }
  ck.ok(h?.sha256 === sha(b) && !!h?.restZero && h?.authority === O.toBase58(), `incentives_module ${VER} ${id.toBase58()}: on-chain code sha256 ${h?.sha256} == the ${VER} build (${b.length} B), upgrade authority = the funder`);
  const ob = fs.readFileSync(`${BUILD_OLD}/incentives_module.so`), oh = await programCodeHash(conn, OLD, ob.length);
  ck.ok(oh?.sha256 === sha(ob) && !!oh?.restZero, `OLD incentives ${OLD.toBase58()}: on-chain sha256 ${oh?.sha256} == the 8b17ebc build (${ob.length} B)`);
  const gb = fs.readFileSync(`${BUILD_GOV}/governance_module.so`), gh = await programCodeHash(conn, GOV, gb.length);
  ck.ok(gh?.sha256 === sha(gb) && !!gh?.restZero, `governance ${GOV.toBase58()} (deployed for 8b17ebc): on-chain sha256 ${gh?.sha256} == the fe3ad04 governance_module.so (${gb.length} B; identical to 8b17ebc's): reused, not redeployed`);
  s.incNew = id.toBase58(); s.incNewSha256 = sha(b); s.incNewLen = b.length; s.incOld = OLD.toBase58(); s.gov = GOV.toBase58(); save(s);
}
const NEW = () => new PublicKey(st().incNew);

// ------------------------------------------------------------------ setup: wallets + deposits
const wallet = (n: string) => key(`wallet-${n}`);
const rcKey = (n: string) => key(`rc-${n}`);
async function deposit(who: string, rc: string, market: any, kind: 0 | 1, usd: bigint) {
  const u = wallet(who), r = rcKey(rc), delay = BigInt(kind === 1 ? market.bufWithdrawDelaySlots : market.insWithdrawDelaySlots);
  if (await acct(conn, r.publicKey)) { say(`  ${rc} exists`); return null; }
  return land(`${who}: ${kind ? "BUFFER" : "insurance"} pool Deposit $${U(usd)} on ${market === BTC ? "BTC" : "ETH"} (receipt ${r.publicKey.toBase58()})`, u, [
    SystemProgram.createAccount({ fromPubkey: u.publicKey, newAccountPubkey: r.publicKey, lamports: await rent(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM }),
    insDeposit(INSM, V, { market: new PublicKey(market.market), receipt: r.publicKey, owner: u.publicKey, percolatorProgram: P, poolCooldownSlots: BigInt(market[kind ? "bufCooldownSlots" : "insCooldownSlots"]), poolWithdrawDelaySlots: delay, poolKind: kind, sourceToken: ata(USDC, u.publicKey), amount: usd, receiptSigner: true })], [r]);
}
async function setup() {
  const s = st();
  for (const n of ["alice", "bob", "mallory"]) {
    const k = wallet(n).publicKey, want: bigint = n === "alice" ? 100_000_000n : n === "bob" ? 5_000_000n : 1_000_000n;
    const ixs: TransactionInstruction[] = [];
    if ((await conn.getBalance(k, "confirmed")) < 100_000_000) ixs.push(SystemProgram.transfer({ fromPubkey: O, toPubkey: k, lamports: 250_000_000 }));
    ixs.push(createAssociatedTokenAccountIdempotentInstruction(O, ata(USDC, k), k, USDC));
    const have = (await acct(conn, ata(USDC, k)))?.readBigUInt64LE(64) ?? 0n;
    if (have < want) ixs.push(createTransferInstruction(ata(USDC, O), ata(USDC, k), O, want - have));
    await land(`fund ${n} ${k.toBase58()} (SOL + $${U(want)} bed USDC)`, funder, ixs);
  }
  await deposit("alice", "alice-ethins", ETH, 0, 100_000_000n);
  await deposit("bob", "bob-btcbuf", BTC, 1, 5_000_000n);
  await poolLine("after the setup deposits");
  s.setup = { alice: wallet("alice").publicKey, bob: wallet("bob").publicKey, mallory: wallet("mallory").publicKey, rcAlice: rcKey("alice-ethins").publicKey, rcBob: rcKey("bob-btcbuf").publicKey, rcMallory: rcKey(`${RUN}mallory-btcbuf`).publicKey };
  save(s);
}
async function bufState() {
  const m = parseMarket((await acct(conn, MK("BTC")))!), p = parseInsPool((await acct(conn, BUFP))!);
  return { buffer: m.buffer, cumBadDebtPaid: m.cumBadDebtPaid, totalShares: p.totalShares, status: m.statusName };
}
async function sharesOf(rc: PublicKey) { const b = await acct(conn, rc); return b ? parseModuleInsReceipt(b).shares : 0n; }
async function poolLine(label: string) {
  const b = await bufState(), e = parseMarket((await acct(conn, MK("ETH")))!), ep = parseInsPool((await acct(conn, ETHINS))!);
  say(`  [${label}] BTC buffer pool: Market.buffer $${U(b.buffer)} (NAV), totalShares ${b.totalShares}, cumBadDebtPaid $${U(b.cumBadDebtPaid)}, market ${b.status}; ETH insurance pool: NAV $${U(e.insurance + e.insFronted)}, totalShares ${ep.totalShares}`);
  return b;
}

// ------------------------------------------------------------------ liq: the drain
async function liq() {
  const s = await snapshot(), w = watched(), name = process.argv[3] ?? "victim", pf = s.pf[name];
  if (!pf) throw new Error(`no watched portfolio ${name}`);
  say(`  ${marketLine("BTC", s.mk.BTC, s.pct.BTC)}`);
  say(`  ${portfolioLine(name, pf)}`);
  const leg = pf.st.legs.find((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n)!, ev = pf.ev.find((x) => x.legIndex === leg.index)!;
  const bd = ev.liq.settle.badDebt, buf = s.mk.BTC.buffer;
  say(`  victim bad debt (client simulator) $${U(bd)} vs BTC buffer $${U(buf)}: left after the charge $${U(buf - bd)}`);
  if (!(bd > 0n && bd < buf)) throw new Error("need 0 < bad debt < buffer (a charge >= the buffer winds the market down)");
  if (process.argv[4] !== "send") { say("  (dry: pass 'send' to liquidate)"); return; }
  const before = await poolLine("before the liquidation");
  const pk = new PublicKey(w[name]), mkt = new PublicKey(leg.market);
  const t = await land(`Liquidate mode 0 of ${name} ${pk.toBase58()} BTC leg (bad debt -> the BTC buffer)`, liqKey, [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 0 }), appendLegMarkets(liquidate(P, V, { market: mkt, portfolio: pk, liquidatorToken: liqTok, mode: 0, reqQty: 0n }), [])], [], 900_000);
  const after = await poolLine("after the liquidation");
  ck.ok(after.buffer < before.buffer && after.buffer > 0n && after.totalShares === before.totalShares && after.status === "Active",
    `the drain: BTC buffer $${U(before.buffer)} -> $${U(after.buffer)} (${Number((after.buffer * 1_000_000n) / before.buffer) / 10_000}% left), cumBadDebtPaid +$${U(after.cumBadDebtPaid - before.cumBadDebtPaid)}, buffer-pool shares unchanged ${after.totalShares}, market still Active [${t.sig}]`);
  const x = st(); x.drain = { sig: t.sig, slot: t.slot, bufferBefore: before.buffer, bufferAfter: after.buffer, badDebt: after.cumBadDebtPaid - before.cumBadDebtPaid, totalShares: after.totalShares }; save(x);
}

// ------------------------------------------------------------------ dist: two distributors, one transaction
const genesis = (): IncGenesisTarget[] => [{ kind: 1, targetKey: ETHINS, receiptProgram: INSM, weight: 5_000n }, { kind: 2, targetKey: BUFP, receiptProgram: INSM, weight: 5_000n }];
async function dist() {
  const s = st(), I = NEW();
  if (s.dist) { say("  distributors exist"); return; }
  const mOld = key(`${RUN}mint-old`), mNew = key(`${RUN}mint-new`), cOld = key(`${RUN}cfg-old`), cNew = key(`${RUN}cfg-new`);
  const realm = Keypair.generate().publicKey;   // governance is never used by this bed
  const rT = BigInt(await rent(INC_TARGET_SIZE));
  await land("2 reward mints (0 decimals) + AllocRecord x2 genesis target records per program", funder, [
    ...incAllocGenesisTargets(OLD, { payer: O, cfg: cOld.publicKey, targets: genesis(), lamports: rT }), ...incAllocGenesisTargets(I, { payer: O, cfg: cNew.publicKey, targets: genesis(), lamports: rT })]);
  for (const [m, c, prog, size] of [[mOld, cOld, OLD, OLD_CFG_SIZE], [mNew, cNew, I, INC_CFG_SIZE]] as [Keypair, Keypair, PublicKey, number][])
    await land(`${prog.equals(OLD) ? "OLD" : "NEW"}: reward mint (authority -> PDA [incm, cfg]) + cfg account ${size} B`, funder, [
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: m.publicKey, lamports: await rent(MINT_SIZE), space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }), createInitializeMint2Instruction(m.publicKey, 0, O, null),
      createSetAuthorityInstruction(m.publicKey, O, AuthorityType.MintTokens, deriveIncMintAuthority(prog, c.publicKey)),
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: c.publicKey, lamports: await rent(size), space: size, programId: prog })], [m, c]);
  const args = (prog: PublicKey, c: Keypair, m: Keypair) => incInitIncentives(prog, { cfg: c.publicKey, mint: m.publicKey, initEpochMint: MINT_PER_EPOCH, rampStep: 0n, terminalEpochMint: MINT_PER_EPOCH, epochLenSlots: L, activationDelayEpochs: 1n, maxTargets: 2n, govProgram: GOV, govRealm: realm, genesisTargets: genesis() });
  const t = await land("InitIncentives OLD + InitIncentives NEW in ONE transaction (same genesis slot): genesis ETH insurance pool 5000 + BTC buffer pool 5000, 1,000,000 / epoch", funder, [args(OLD, cOld, mOld), args(I, cNew, mNew)], [cOld, cNew]);
  await captureTx("InitIncentives(old+new)", t.sig, [OLD, I]);
  const co = await acct(conn, cOld.publicKey), cn = await acct(conn, cNew.publicKey);
  const gOld = co!.readBigUInt64LE(136), cfgN = parseIncentiveConfig(cn!);
  await capture("cfg-new-genesis", cNew.publicKey); await capture("target-new-ethins", deriveIncTarget(I, cNew.publicKey, ETHINS)); await capture("target-new-btcbuf", deriveIncTarget(I, cNew.publicKey, BUFP));
  ck.ok(co!.length === 200 && cn!.length === 208 && gOld === cfgN.genesisSlot && cfgN.weightReserve === 10_000n && cfgN.targetCount === 2n,
    `OLD cfg 200 B / NEW cfg 208 B, both genesis slot ${gOld}; NEW weightReserve @200 = ${cfgN.weightReserve} (5000 + 5000) [${t.sig}]`);
  s.dist = { sig: t.sig, genesis: gOld, cfgOld: cOld.publicKey, cfgNew: cNew.publicKey, mintOld: mOld.publicKey, mintNew: mNew.publicKey, realm }; save(s);
}

// ------------------------------------------------------------------ run: epochs C and M
async function run() {
  const s = st(), I = NEW(), d = s.dist, G = BigInt(d.genesis);
  const CO = new PublicKey(d.cfgOld), CN = new PublicKey(d.cfgNew), MO = new PublicKey(d.mintOld), MN = new PublicKey(d.mintNew);
  const E = (e: bigint) => incEpochSlots({ genesisSlot: G, epochLenSlots: L }, e);
  const alice = wallet("alice"), bob = wallet("bob"), mallory = wallet("mallory");
  const RC = { alice: rcKey("alice-ethins").publicKey, bob: rcKey("bob-btcbuf").publicKey, mallory: rcKey(`${RUN}mallory-btcbuf`).publicKey };
  const TK = { alice: ETHINS, bob: BUFP, mallory: BUFP } as const;
  const OWN = { alice, bob, mallory } as const;
  type Who = keyof typeof RC;
  const TR = { ins: deriveIncTarget(I, CN, ETHINS), buf: deriveIncTarget(I, CN, BUFP) }, trOf = (w: Who) => (TK[w].equals(ETHINS) ? TR.ins : TR.buf);
  const rP = BigInt(await rent(INC_POOL_SIZE)), rPo = BigInt(await rent(OLD_POOL_SIZE)), rK = BigInt(await rent(INC_CHECKPOINT_SIZE));
  const C = s.run?.C ? BigInt(s.run.C) : ((await slotNow()) - G) / L + 1n, M = C + 1n;
  const res: any = s.run ?? { C, M }; s.run = res; save(s);
  say(`=== run: genesis ${G}, epoch ${L} slots; control epoch C = ${C} (slots ${E(C).start}..${E(C).end - 1n}), Mallory epoch M = ${M}`);

  const openPools = async (e: bigint) => {
    await until(E(e).start + 1n);
    const ixs = [...((await acct(conn, oldPool(CO, e))) ? [] : [oldAllocPool(O, CO, e, rPo), oldInitPool(CO, e)]),
      ...((await acct(conn, deriveIncPool(I, TR.ins, e))) ? [] : [incAllocPool(I, { payer: O, cfg: CN, targetKey: ETHINS, epoch: e, lamports: rP }), incInitEpochPool(I, { cfg: CN, targetKey: ETHINS, epoch: e })]),
      ...((await acct(conn, deriveIncPool(I, TR.buf, e))) ? [] : [incAllocPool(I, { payer: O, cfg: CN, targetKey: BUFP, epoch: e, lamports: rP }), incInitEpochPool(I, { cfg: CN, targetKey: BUFP, epoch: e })])];
    if (!ixs.length) return;
    const t = await land(`open epoch ${e}: OLD one global pool (72 B) + NEW one pool per target (104 B, ["incp", target record, ${e}])`, funder, ixs);
    await captureTx(`InitEpochPool(${e})`, t.sig, [OLD, I]);
    const po = parseOldPool((await acct(conn, oldPool(CO, e)))!), pi = parseIncEpochPool((await capture(`pool-new-ins-e${e}`, deriveIncPool(I, TR.ins, e)))!), pb = parseIncEpochPool((await capture(`pool-new-buf-e${e}`, deriveIncPool(I, TR.buf, e)))!);
    const cfgN = parseIncentiveConfig((await acct(conn, CN))!), tIns = parseIncentiveTarget((await acct(conn, TR.ins))!);
    ck.ok(po.epochMintCap === MINT_PER_EPOCH && pi.epochMintCap === 500_000n && pb.epochMintCap === 500_000n && pi.target.equals(TR.ins) && pb.target.equals(TR.buf) && incTargetCap(cfgN, tIns, e) === pi.epochMintCap,
      `epoch ${e} caps: OLD global ${po.epochMintCap}; NEW ETH-insurance target ${pi.epochMintCap} (pool.target = its record) + BTC-buffer target ${pb.epochMintCap} = floor(1,000,000 x 5000 / 10000) each (client incTargetCap ${incTargetCap(cfgN, tIns, e)}) [${t.sig}]`);
  };
  /** SubmitReceipt of `e` for `who` in both programs (one tx; checkpoints allocated on first use) */
  const submitBoth = async (who: Who, e: bigint) => {
    const rc = RC[who], kO = deriveIncCheckpoint(OLD, CO, rc), kN = deriveIncCheckpoint(I, CN, rc);
    const ixs = [...((await acct(conn, kO)) ? [] : [incAllocRecord(OLD, { payer: O, kind: INC_RECORD.Checkpoint, record: kO, cfg: CO, key2: rc.toBuffer(), lamports: rK })]),
      ...((await acct(conn, kN)) ? [] : [incAllocRecord(I, { payer: O, kind: INC_RECORD.Checkpoint, record: kN, cfg: CN, key2: rc.toBuffer(), lamports: rK })]),
      oldSubmit(CO, TK[who], e, rc, OWN[who].publicKey), incSubmitReceipt(I, { cfg: CN, targetKey: TK[who], epoch: e, receipt: rc, owner: OWN[who].publicKey })];
    // 14ab47d: the receipt owner signs its SubmitReceipt (the funder only pays)
    const t = await land(`SubmitReceipt(${e}) ${who} in OLD and NEW (grace window: counts the whole epoch; ${who} signs, the funder pays)`, funder, ixs, [OWN[who]]);
    const ko = parseIncReceiptCheckpoint((await acct(conn, kO))!), kn = parseIncReceiptCheckpoint((await capture(`chk-new-${who}-e${e}`, kN))!), rv = incReceiptView((await acct(conn, rc))!)!, ep = E(e);
    const exp = incScoreDelta({ shares: rv.shares, pendingShares: rv.pendingShares, startSlot: rv.startSlot, requestSlot: rv.requestSlot, countedSlot: 0n, epochLenSlots: L, epochStart: ep.start, epochEnd: ep.end, slot: t.slot });
    // OLD: floor(floor(shares x dt / L) x 5000 / 10000); NEW: floor(shares x dt / L) (raw, within the target)
    ck.ok(kn.epochScore === exp && ko.epochScore === (exp * 5_000n) / 10_000n && kn.target.equals(trOf(who)),
      `${who} epoch ${e}: ${rv.shares} shares, counted ${ep.end - (rv.startSlot > ep.start ? rv.startSlot : ep.start)} slots: NEW score ${kn.epochScore} (raw share-time, client ${exp}); OLD score ${ko.epochScore} (x weight 5000 / 10000) [${t.sig}]`);
    if (e === M) await captureTx(`SubmitReceipt(${who})`, t.sig, [I]);
    return { sig: t.sig, old: ko.epochScore, neu: kn.epochScore, shares: rv.shares };
  };
  const bal = async (mint: PublicKey, who: Who) => (await acct(conn, ata(mint, OWN[who].publicKey)))?.readBigUInt64LE(64) ?? 0n;
  const claimBoth = async (who: Who, e: bigint) => {
    const u = OWN[who], rc = RC[who], b0 = { o: await bal(MO, who), n: await bal(MN, who) };
    const t = await land(`ClaimEpoch(${e}) ${who} in OLD and NEW (own ATAs)`, u, [createAssociatedTokenAccountIdempotentInstruction(u.publicKey, ata(MO, u.publicKey), u.publicKey, MO), createAssociatedTokenAccountIdempotentInstruction(u.publicKey, ata(MN, u.publicKey), u.publicKey, MN),
      oldClaim(CO, e, rc, u.publicKey, MO), incClaimEpoch(I, { cfg: CN, targetRecord: trOf(who), epoch: e, receipt: rc, owner: u.publicKey, mint: MN, destToken: ata(MN, u.publicKey) })]);
    if (e === M && who === "alice") await captureTx("ClaimEpoch(alice)", t.sig, [I]);
    return { sig: t.sig, old: (await bal(MO, who)) - b0.o, neu: (await bal(MN, who)) - b0.n };
  };

  // ---- epoch C: pools; mallory deposits during C but is never submitted for it
  if (!res.Cdone) {
    await openPools(C);
    await until(E(C).start + L / 2n);
    const before = await poolLine("epoch C, before mallory's deposit");
    const t = await deposit("mallory", `${RUN}mallory-btcbuf`, BTC, 1, 1_000_000n);
    const after = await poolLine("after mallory's $1 deposit into the drained buffer pool");
    const mSh = await sharesOf(RC.mallory), bSh = await sharesOf(RC.bob);
    res.mallory = { sig: t?.sig, shares: mSh, bobShares: bSh, navBefore: before.buffer, navAfter: after.buffer, totalSharesBefore: before.totalShares, totalSharesAfter: after.totalShares };
    ck.ok(mSh > 100n * bSh / 5n, `mallory's $1 minted ${mSh} shares; bob's $5 (before the drain) holds ${bSh}: per dollar ${mSh / (bSh / 5n)}x bob's [${t?.sig}]`);
    res.Cdone = true; save(s);
  }
  // ---- grace of C (first half of M): open M's pools, submit alice + bob for C; claims of C at claimOpen
  if (!res.Cscores) {
    await openPools(M);
    res.Cscores = { alice: await submitBoth("alice", C), bob: await submitBoth("bob", C) }; save(s);
  }
  if (!res.Cclaims) {
    await until(E(C).claimOpen + 1n);
    // item 4: claim binding — alice's checkpoint (ETH-insurance target) against the BTC-buffer target's pool of C: 802
    const wrong = incClaimEpoch(I, { cfg: CN, targetRecord: TR.buf, epoch: C, receipt: RC.alice, owner: alice.publicKey, mint: MN, destToken: ata(MN, alice.publicKey) });
    res.bindingRefused = (await refuse(`item 4: alice's checkpoint (target ETH insurance) claims from the BTC-buffer target's pool of epoch ${C} (pool exists, claims open, score > 0, real owner, own ATA)`, alice,
      [createAssociatedTokenAccountIdempotentInstruction(alice.publicKey, ata(MN, alice.publicKey), alice.publicKey, MN), wrong], [], 802)).sig;
    res.Cclaims = { alice: await claimBoth("alice", C), bob: await claimBoth("bob", C) };
    ck.ok(res.Cclaims.alice.neu > 0n, `item 4 control: alice's claim from her OWN target's pool landed right after (${res.Cclaims.alice.neu} atoms) [${res.Cclaims.alice.sig}]`);
    save(s);
  }
  // ---- grace of M (first half of M+1): submit everyone for M; claims of M
  if (!res.Mscores) {
    await until(E(M).end + 1n);
    res.Mscores = { alice: await submitBoth("alice", M), bob: await submitBoth("bob", M), mallory: await submitBoth("mallory", M) }; save(s);
  }
  if (!res.Mclaims) {
    await until(E(M).claimOpen + 1n);
    res.Mclaims = { alice: await claimBoth("alice", M), bob: await claimBoth("bob", M), mallory: await claimBoth("mallory", M) }; save(s);
  }
  report(res, C, M);
  // ---- mallory leaves with her $1 (the issue's step 6)
  if (!res.exit) {
    const u = mallory, sh = await sharesOf(RC.mallory), delay = BigInt(BTC.bufWithdrawDelaySlots);
    const usd0 = (await acct(conn, ata(USDC, u.publicKey)))!.readBigUInt64LE(64);
    const rq = await land(`mallory: RequestWithdraw all ${sh} buffer-pool shares`, u, [insRequestWithdraw(INSM, { market: MK("BTC"), receipt: RC.mallory, owner: u.publicKey, poolCooldownSlots: 0n, poolWithdrawDelaySlots: delay, poolKind: 1, shares: sh })]);
    await until(rq.slot + delay + 2n);
    const wd = await land("mallory: Withdraw (after the pool's delay)", u, [insWithdraw(INSM, V, { market: MK("BTC"), receipt: RC.mallory, owner: u.publicKey, percolatorProgram: P, poolCooldownSlots: 0n, poolWithdrawDelaySlots: delay, poolKind: 1, destToken: ata(USDC, u.publicKey), burnShares: sh })]);
    const got = (await acct(conn, ata(USDC, u.publicKey)))!.readBigUInt64LE(64) - usd0;
    ck.ok(got > 990_000n, `mallory withdrew $${U(got)} of her $1.000000 [${wd.sig}]`);
    res.exit = { request: rq.sig, withdraw: wd.sig, usd: got }; save(s);
  }
}
function report(res: any, C: bigint, M: bigint) {
  const n = (x: any) => BigInt(x ?? 0);
  const Co = { a: n(res.Cclaims.alice.old), b: n(res.Cclaims.bob.old) }, Cn = { a: n(res.Cclaims.alice.neu), b: n(res.Cclaims.bob.neu) };
  const Mo = { a: n(res.Mclaims.alice.old), b: n(res.Mclaims.bob.old), m: n(res.Mclaims.mallory.old) }, Mn = { a: n(res.Mclaims.alice.neu), b: n(res.Mclaims.bob.neu), m: n(res.Mclaims.mallory.neu) };
  const pct = (x: bigint, t: bigint) => (t ? (Number((x * 1_000_000n) / t) / 10_000).toFixed(2) + "%" : "-");
  say(`\n=== #94 comparison (atoms of 1,000,000 per epoch)`);
  say(`  epoch C=${C} (control: alice $100 ETH insurance, bob $5 drained BTC buffer)`);
  say(`    OLD 8b17ebc  alice ${Co.a} (${pct(Co.a, MINT_PER_EPOCH)})  bob ${Co.b} (${pct(Co.b, MINT_PER_EPOCH)})`);
  say(`    NEW ${VER}  alice ${Cn.a} (${pct(Cn.a, MINT_PER_EPOCH)})  bob ${Cn.b} (${pct(Cn.b, MINT_PER_EPOCH)})`);
  say(`  epoch M=${M} (+ mallory $1 into the drained BTC buffer)`);
  say(`    OLD 8b17ebc  alice ${Mo.a} (${pct(Mo.a, MINT_PER_EPOCH)})  bob ${Mo.b} (${pct(Mo.b, MINT_PER_EPOCH)})  mallory ${Mo.m} (${pct(Mo.m, MINT_PER_EPOCH)})`);
  say(`    NEW ${VER}  alice ${Mn.a} (${pct(Mn.a, MINT_PER_EPOCH)})  bob ${Mn.b} (${pct(Mn.b, MINT_PER_EPOCH)})  mallory ${Mn.m} (${pct(Mn.m, MINT_PER_EPOCH)})`);
  ck.ok(Mo.m > Mo.a && Mo.a * 2n < Co.a, `#94 REPRODUCED on 8b17ebc: mallory's $1 takes ${pct(Mo.m, MINT_PER_EPOCH)} of the whole epoch; alice ($100, another market's healthy pool) drops ${Co.a} -> ${Mo.a}`);
  ck.ok(Mn.a === Cn.a && Mn.a === 500_000n, `#94 FIXED on ${VER}: alice's ETH-insurance slice is ${Cn.a} in C and ${Mn.a} in M (her target's cap is 500,000 whatever the buffer pool does)`);
  ck.ok(Mn.b + Mn.m <= 500_000n && Mn.m > 0n, `${VER}: mallory takes only from the BTC-buffer target's slice: bob ${Mn.b} + mallory ${Mn.m} = ${Mn.b + Mn.m} <= 500,000`);
  // item 2: within the buffer target
  const ml = res.mallory, bSh = n(ml.bobShares), mSh = n(ml.shares), tot = n(ml.totalSharesAfter), nav = n(ml.navAfter);
  const val = (sh: bigint) => (sh * nav) / tot;
  say(`\n=== item 2: within ONE target (the drained BTC buffer pool), epoch M, NEW build`);
  say(`  bob     deposited $5.000000 BEFORE the drain: ${bSh} shares, worth $${U(val(bSh))} now; reward ${Mn.b}`);
  say(`  mallory deposited $1.000000 AFTER the drain:  ${mSh} shares, worth $${U(val(mSh))} now; reward ${Mn.m}`);
  say(`  pool: NAV $${U(nav)}, totalShares ${tot} (incl. the funder's deploy deposit and 1000 dead shares)`);
  const per = (r: bigint, d: bigint) => (d ? Number((r * 1_000_000n) / d) / 1_000_000 : 0);
  say(`  reward per share:            bob ${per(Mn.b, bSh).toExponential(4)}  mallory ${per(Mn.m, mSh).toExponential(4)}  (equal by design: share-time)`);
  say(`  reward per $ of NAV now:     bob ${(Number(Mn.b) / Number(val(bSh) || 1n) * 1e6).toFixed(2)}  mallory ${(Number(Mn.m) / Number(val(mSh) || 1n) * 1e6).toFixed(2)}  atoms per $`);
  say(`  reward per $ deposited:      bob ${(Number(Mn.b) / 5).toFixed(2)}  mallory ${(Number(Mn.m) / 1).toFixed(2)}  atoms per $  -> mallory ${(Number(Mn.m) / 1 / (Number(Mn.b) / 5)).toFixed(1)}x bob per dollar put in`);
  res.item2 = { bobShares: bSh, malloryShares: mSh, totalShares: tot, nav, bobValue: val(bSh), malloryValue: val(mSh), bobReward: Mn.b, malloryReward: Mn.m };
}

// ------------------------------------------------------------------ fixtures
function fixtures() {
  const rows = fs.readFileSync(CAP, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const s = st(), pick: Record<string, unknown> = { incentives: s.incNew, incentivesOld: s.incOld, cfg: s.dist?.cfgNew, mint: s.dist?.mintNew, ethInsPool: ETHINS.toBase58(), btcBufPool: BUFP.toBase58(), insuranceModule: INSM.toBase58(), epochLenSlots: L.toString(), accounts: {}, txs: {} };
  for (const r of rows) { if (r.kind === "account") (pick.accounts as any)[r.name] = r; else (pick.txs as any)[r.name] = { sig: r.sig, slot: r.slot, ixs: r.ixs }; }
  const f = `${REPO}/tests/lean/fixtures/inc-${VER}${RUN ? "-94" : ""}.json`;
  const prev = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {};
  const merged = { ...prev, ...pick, accounts: { ...(prev.accounts ?? {}), ...(pick.accounts as object) }, txs: { ...(prev.txs ?? {}), ...(pick.txs as object) } };
  fs.writeFileSync(f, JSON.stringify(merged, null, 1) + "\n");
  say(`wrote ${path.relative(REPO, f)}: ${Object.keys(merged.accounts).length} accounts, ${Object.keys(merged.txs).length} txs`);
}

(async () => {
  await assertCluster(conn, "devnet");
  const phase = process.argv[2];
  if (phase === "deploy") await deploy();
  else if (phase === "setup") await setup();
  else if (phase === "liq") await liq();
  else if (phase === "dist") await dist();
  else if (phase === "run") await run();
  else if (phase === "state") { await poolLine("now"); }
  else if (phase === "fixtures") fixtures();
  else throw new Error("phase: deploy | setup | liq | dist | run | state | fixtures");
  say(`\n=== ${phase}: ${ck.pass} ok, ${ck.fails.length} failed${ck.fails.length ? `\n  ${ck.fails.join("\n  ")}` : ""}${ck.notes.length ? `\n  notes:\n  ${ck.notes.join("\n  ")}` : ""}`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { say(`FATAL ${maskSecrets(String((e as Error)?.stack ?? e))}`); process.exit(2); });
