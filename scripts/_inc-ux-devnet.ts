/** DEVNET ONLY. USER-JOURNEY test of earning and claiming IncentivesModule rewards while STAYING deposited in a
 *  PercolatorVault (f55ecf6, 304 B: live-mark deposits), an InsurancePool (kind 0) and a BufferPool (kind 1).
 *  Not a protocol proof: it walks the steps a depositor takes with the client as it is, and records what the user sees
 *  (status view, error text), how many transactions / signatures each step costs, the SOL fees and rent paid / refunded,
 *  and where a reward is lost by an ordinary mistake.
 *
 *  Bed: the round-11 devnet mirror (lean-devnet/f55ecf6/manifest-v8-devnet.json: vault 85FE…, BTC insurance pool and
 *  BTC buffer pool), read-only. A NEW distributor on the deployed incentives program (default Qh251WQv…, percolator-lean
 *  14ab47d: owner-signed SubmitReceipt; BJo1… = fe3ad04 with IUX_INC, same 208 B cfg / per-target 104 B pools — this client
 *  no longer reads the 8b17ebc deployment CQRN… (200 B cfg, 72 B pools))
 *  is created per run (IUX_TAG) with three genesis targets: vault 5000, insurance pool 3000, buffer pool 2000 bps.
 *  Four fresh wallets per run, each paying its own fees, rent and Pyth pushes (the funder only hands out SOL and test
 *  USDC): vera (vault), ivan (insurance), bea (buffer), alex (all three).
 *
 *  Run: IUX_TAG=<new tag> lean-devnet/incentive-ux/run.sh <log>   (env IUX_EPOCH, default 400 slots: devnet slots run
 *  at ~0.25 s, and a live-mark vault step takes ~10 s). Output: lean-devnet/incentive-ux/journey-<tag>.jsonl
 *  (one row per user step) + the masked console log. Keys: ~/.config/solana/lean-incentive-ux-devnet (never printed). */
import { Keypair, PublicKey, SystemProgram, Transaction, ComputeBudgetProgram, type TransactionInstruction } from "@solana/web3.js";
import { MINT_SIZE, TOKEN_PROGRAM_ID, createInitializeMint2Instruction, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, createMintToInstruction } from "@solana/spl-token";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  assertCluster, deriveDexVault, parsePortfolio, parseAdapterConfig, parsePvReceipt, parseModuleInsReceipt, refreshLeg, SIDE, maskSecrets,
  pvDeposit, pvWithdraw, pvRequestWithdraw, pvCancelWithdraw, insCancelWithdraw, pvLiveMarkIxs, insDeposit, insWithdraw, insRequestWithdraw, insCloseReceipt, deriveInsPool,
  PV_RECEIPT_SIZE, MODULE_INS_RECEIPT_SIZE, INC_CFG_SIZE, INC_TARGET_SIZE, INC_POOL_SIZE, INC_CHECKPOINT_SIZE,
  deriveIncMintAuthority, deriveIncCheckpoint, deriveIncPool, deriveIncTarget, incInitIncentives, incAllocGenesisTargets, incSubmitReceipt, incClaimEpoch, incCloseReceiptCheckpoint, incSubmitFirst, incSubmitNow, incSplitSetup, incAllocRecord, incReader,
  incEpochSlots, incEpochAt, parseIncentiveConfig, parseIncReceiptCheckpoint, parseIncEpochPool, incReceiptView, incRewardStatusFor, discoverIncCheckpoints, explainLeanError,
  pvDepositWithSubmit, insDepositWithSubmit, pvCancelWithdrawWithSubmit, insCancelWithdrawWithSubmit, pvRequestWithdrawWithSubmit, insRequestWithdrawWithSubmit, incClaimIxs,
  type VaultAccounts, type Portfolio, type IncBinding, type LeanProgramKind, type IncRewardStatus,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, simulate, acct, readManifest, keypairFile, sleep, pythCranker, customCode, errName } from "./_lean-lib.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = process.env.IUX_OUT ?? `${REPO}/lean-devnet/incentive-ux`, KEY_DIR = process.env.IUX_KEY_DIR ?? `${HOME}/.config/solana/lean-incentive-ux-devnet`;
const MANI = process.env.IUX_MANIFEST ?? `${REPO}/lean-devnet/f55ecf6/manifest-v8-devnet.json`;
const TAG = process.env.IUX_TAG ?? "r1", L = BigInt(process.env.IUX_EPOCH ?? "400"), GRACE = L / 2n;
const RPC = process.env.SOLANA_RPC_URL ?? "";
if (!/devnet/.test(RPC)) throw new Error("SOLANA_RPC_URL must be a devnet URL");
const mani = readManifest(MANI);
if (!String(mani.cluster).startsWith("devnet")) throw new Error(`${MANI} is not a devnet manifest`);
const conn = makeConn(RPC), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const INC = new PublicKey(process.env.IUX_INC ?? "Qh251WQvodn1SSQFVb6VhFxDFbEQcZohVGaBpP3BCmD"), GOV = new PublicKey(process.env.IUX_GOV ?? "CanbFWMBBXQyrupbrTHfUuvRS8aPBpsfmcDthdYyQHhN");
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), DEX = new PublicKey(mani.dex), USDC = new PublicKey(mani.usdc), INSM = new PublicKey(mani.insuranceModule);
const vi = mani.ammVault.vault, PV = new PublicKey(vi.program), VAULT = new PublicKey(vi.state), LP = new PublicKey(vi.portfolio);
const VA: VaultAccounts = { dex: DEX, mint: USDC, vault: deriveDexVault(P, DEX)[0] };
const BTC = mani.markets.BTC, MKT = new PublicKey(BTC.market), INS_DELAY = BigInt(BTC.insWithdrawDelaySlots), BUF_DELAY = BigInt(BTC.bufWithdrawDelaySlots);
const INSP = deriveInsPool(INSM, MKT, 0n, INS_DELAY, 0)[0], BUFP = deriveInsPool(INSM, MKT, 0n, BUF_DELAY, 1)[0];
if (!INSP.equals(new PublicKey(BTC.insPool)) || !BUFP.equals(new PublicKey(BTC.bufPool))) throw new Error("pool PDAs do not match the manifest");
const SYMS = ["BTC", "ETH"] as const, MK = (s: string) => new PublicKey(mani.markets[s].market);
const PROGRAMS: Record<string, LeanProgramKind> = { [P.toBase58()]: "core", [PV.toBase58()]: "vault", [INSM.toBase58()]: "insurance", [INC.toBase58()]: "incentives", [ADP.toBase58()]: "adapter" };
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${maskSecrets(l)}`);
const J = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v instanceof PublicKey ? v.toBase58() : v));
fs.mkdirSync(OUT, { recursive: true });
const ROWS = `${OUT}/journey-${TAG}.jsonl`;
const rec = (row: Record<string, unknown>) => fs.appendFileSync(ROWS, J({ at: new Date().toISOString(), ...row }) + "\n");

// ------------------------------------------------------------------ wallets
type Kind = "vault" | "ins" | "buf";
interface User { name: string; kp: Keypair; pk: PublicKey; rc: Partial<Record<Kind, Keypair>>; usdc: PublicKey; reward?: PublicKey; sol0?: bigint; crank?: Map<string, ReturnType<typeof pythCranker>> }
const mk = (name: string): User => { const kp = keypairFile(`${KEY_DIR}/${TAG}-${name}.json`, true).kp; return { name, kp, pk: kp.publicKey, rc: {}, usdc: getAssociatedTokenAddressSync(USDC, kp.publicKey) }; };
const rcKp = (u: User, k: Kind) => (u.rc[k] ??= keypairFile(`${KEY_DIR}/${TAG}-${u.name}-rc-${k}.json`, true).kp);
const vera = mk("vera"), ivan = mk("ivan"), bea = mk("bea"), alex = mk("alex"), USERS = [vera, ivan, bea, alex];
const lamports = async (k: PublicKey) => BigInt(await conn.getBalance(k, "confirmed"));
const targetOf = (k: Kind) => (k === "vault" ? VAULT : k === "ins" ? INSP : BUFP);

// ------------------------------------------------------------------ distributor (per run)
const cfgKp = keypairFile(`${KEY_DIR}/${TAG}-cfg.json`, true).kp, mintKp = keypairFile(`${KEY_DIR}/${TAG}-mint.json`, true).kp;
const CFG = cfgKp.publicKey, RMINT = mintKp.publicKey, BIND: IncBinding = { program: INC, cfg: CFG };
const rd = incReader(conn);
let G = 0n;
const S = (e: bigint, off: bigint) => G + e * L + off;
const slotNow = async () => BigInt(await conn.getSlot("confirmed"));
const epochNow = async () => (await slotNow() - G) / L;
/** wait until slot `s`; returns false (and records MISSED) when we are already more than `late` slots past it */
async function until(s: bigint, what: string, late = 1_000_000n): Promise<boolean> {
  for (;;) { const c = await slotNow(); if (c >= s) { if (c - s > late) { say(`  MISSED window for ${what}: now ${c}, wanted ${s} (+${late})`); rec({ step: what, missed: true, now: c, wanted: s }); return false; } return true; } await sleep(Math.min(8_000, Number(s - c) * 380 + 200)); }
}
const chkOf = (u: User, k: Kind) => deriveIncCheckpoint(INC, CFG, rcKp(u, k).publicKey);
async function chk(u: User, k: Kind) { const b = await acct(conn, chkOf(u, k)); return b && b.length === INC_CHECKPOINT_SIZE && b.readUInt32LE(0) !== 0 && b.readUInt32LE(0) !== 0x44454144 ? parseIncReceiptCheckpoint(b) : null; }
const tr = (k: Kind) => deriveIncTarget(INC, CFG, targetOf(k));
/** fe3ad04: one EpochPool per TARGET (["incp", target record, epoch]) */
async function pool(e: bigint, k: Kind) { const b = await acct(conn, deriveIncPool(INC, tr(k), e)); return b && b.length === INC_POOL_SIZE ? parseIncEpochPool(b) : null; }
async function rewardBal(k: PublicKey) { const b = await acct(conn, getAssociatedTokenAddressSync(RMINT, k)); return b ? b.readBigUInt64LE(64) : null; }
async function status(u: User, k: Kind, label = ""): Promise<IncRewardStatus> {
  const s = await incRewardStatusFor(conn, BIND, { receipt: rcKp(u, k).publicKey, targetKey: targetOf(k) });
  say(`  [status ${u.name}/${k}${label ? " " + label : ""}] slot ${s.slot} epoch ${s.epochNow}: next=${s.next} — ${s.text}`);
  rec({ step: `status ${label}`, user: u.name, kind: k, status: s });
  return s;
}

// ------------------------------------------------------------------ steps: signatures, fees, rent, outcome
async function sigsOf(k: PublicKey, limit = 30) { return (await conn.getSignaturesForAddress(k, { limit }, "confirmed")).map((x) => x.signature); }
interface StepOut { ok: boolean; sigs: string[]; err?: string; seen?: string; today?: string; code?: number | null }
/** run one user step: counts the user's NEW signatures (Pyth pushes included), the fees they paid and the rest of the
 *  SOL delta (rent in < 0 / out > 0) */
async function step(u: User, name: string, fn: () => Promise<StepOut | void>, extra: Record<string, unknown> = {}): Promise<StepOut> {
  const before = await lamports(u.pk), seen = new Set(await sigsOf(u.pk)), slot0 = await slotNow();
  let out: StepOut;
  try { out = (await fn()) ?? { ok: true, sigs: [] }; }
  catch (e) { out = { ok: false, sigs: [], err: maskSecrets(String((e as Error)?.message ?? e)).slice(0, 400) }; }
  await sleep(1200);
  const after = await lamports(u.pk), fresh = (await sigsOf(u.pk)).filter((s) => !seen.has(s));
  let fees = 0n, nsig = 0;
  for (const s of fresh) { const t = await conn.getTransaction(s, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null); if (t?.meta && t.transaction.message.staticAccountKeys[0].equals(u.pk)) { fees += BigInt(t.meta.fee); nsig += t.transaction.signatures.length; } }
  const delta = after - before, rent = delta + fees;
  say(`${out.ok ? "OK  " : "FAIL"} [e${G ? (slot0 - G) / L : "-"}+${G ? (slot0 - G) % L : "-"}] ${u.name}: ${name} — ${fresh.length} tx (${nsig} signatures), fees ${fees} lamports, rent ${rent >= 0n ? "+" : ""}${rent} lamports${out.err ? ` | ${out.err}` : ""}${out.seen ? ` | user sees: ${out.seen}` : ""}`);
  rec({ step: name, user: u.name, epoch: G ? (slot0 - G) / L : null, epochOffset: G ? (slot0 - G) % L : null, ok: out.ok, txs: fresh.length, signatures: nsig, feeLamports: fees, rentLamports: rent, solDelta: delta, sigs: fresh, err: out.err, seen: out.seen, today: out.today, slot0, ...extra });
  return { ...out, sigs: fresh };
}
/** send as the user (preflight like a wallet); a refusal is decoded the way a user would see it */
async function send(u: User, ixs: TransactionInstruction[], signers: Keypair[] = []): Promise<StepOut> {
  await assertCluster(conn, "devnet");
  try { const sig = await sendTx(conn, u.kp, ixs, signers, 1_000_000); return { ok: true, sigs: [sig] }; }
  catch (e) { const sim = await simulate(conn, u.pk, ixs); const x = explainLeanError(PROGRAMS, sim.logs, sim.ok ? e : sim.name);
    return { ok: false, sigs: [], err: errName(e), code: customCode(e) ?? x.code, seen: x.line, today: `${errName(e)} (scripts/_lean-lib errName / leanErrorName)` }; }
}
/** an expected refusal: simulated (what a wallet shows) AND landed without preflight (on-chain evidence, fee paid) */
async function refuse(u: User, ixs: TransactionInstruction[], signers: Keypair[] = []): Promise<StepOut> {
  await assertCluster(conn, "devnet");
  const sim = await simulate(conn, u.pk, ixs), x = explainLeanError(PROGRAMS, sim.logs, sim.name);
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: u.pk, recentBlockhash: blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...ixs);
  tx.sign(u.kp, ...signers.filter((s) => !s.publicKey.equals(u.pk)));
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 3 });
  let err: string | null = null;
  for (let i = 0; i < 40; i++) { await sleep(600); const st = (await conn.getSignatureStatuses([sig])).value[0]; if (st && (st.err || st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) { err = st.err ? JSON.stringify(st.err) : null; break; } }
  return { ok: err === null, sigs: [sig], err: err ?? "LANDED (expected a refusal)", seen: x.line, today: sim.name };
}

// ------------------------------------------------------------------ vault: live mark
const openOf = (p: Portfolio) => p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
const cranker = (u: User, s: string) => { u.crank ??= new Map(); let c = u.crank.get(s); if (!c) { c = pythCranker(conn, u.kp, { adapter: ADP, adapterCfg: new PublicKey(mani.markets[s].adapterCfg), percolator: P, market: MK(s), feedId: mani.pythOracle.markets[s].feedId, symbol: s, shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: `iux${u.name.slice(0, 3)}`, log: () => undefined }); u.crank.set(s, c); } return c; };
/** [user's Pyth pushes, then in the tx: adapter cranks] + RefreshLegs of the counterparties and of the vault's legs */
async function vaultIxs(u: User, live: boolean): Promise<{ ixs: TransactionInstruction[]; markets: PublicKey[] }> {
  const ixs: TransactionInstruction[] = [], lp = parsePortfolio((await acct(conn, LP))!), markets = openOf(lp).map((l) => l.market);
  if (live) {
    const syms = SYMS.filter((s) => markets.some((m) => m.equals(MK(s))));
    let last = 0n;
    for (const s of syms) { const r = await cranker(u, s).crank(); if (r.market.lastOracleSlot > last) last = r.market.lastOracleSlot; }
    for (let i = 0; i < 40 && (await slotNow()) <= last; i++) await sleep(250);
    ixs.push(...pvLiveMarkIxs(ADP, P, await Promise.all(syms.map(async (s) => { const cfg = new PublicKey(mani.markets[s].adapterCfg), a = parseAdapterConfig((await acct(conn, cfg))!); return { market: MK(s), adapterCfg: cfg, feed: a.feed }; }))));
  }
  for (const k of [mani.prizes?.userCross, mani.canary?.portfolio, mani.prizes?.retired?.userCrossRound10].filter((x) => typeof x === "string")) { const b = await acct(conn, new PublicKey(k)); if (b) for (const l of openOf(parsePortfolio(b))) ixs.push(refreshLeg(P, { dex: DEX, market: l.market, portfolio: new PublicKey(k) })); }
  for (const m of markets) ixs.push(refreshLeg(P, { dex: DEX, market: m, portfolio: LP }));
  return { ixs, markets };
}
/** a live-mark vault transaction, rebuilt on 126 / 106 / 122 (a keeper or our own push shared the slot) */
async function sendLive(u: User, build: (x: { ixs: TransactionInstruction[]; markets: PublicKey[] }) => Promise<TransactionInstruction[]>, signers: Keypair[] = []): Promise<StepOut> {
  for (let i = 0; ; i++) {
    const x = await vaultIxs(u, true), ixs = await build(x);
    const r = await send(u, ixs, signers);
    if (r.ok) return r;
    const c = r.code ?? null;
    if (i >= 4 || (c !== 126 && c !== 106 && c !== 122)) return r;
    say(`  ${u.name}: live-mark retry (${c})`); await sleep(1500);
  }
}
/** a live-mark vault change wrapped by a ...WithSubmit helper: its one-off setup (checkpoint / pool records, an older
 *  claim) goes first in its own transaction (incSplitSetup), so the live-mark transaction stays under 1,232 bytes */
async function liveChange(u: User, wrapped: (markets: PublicKey[]) => Promise<TransactionInstruction[]>): Promise<StepOut> {
  let setupSigs: string[] = [];
  const r = await sendLive(u, async (x) => {
    let w = await wrapped(x.markets);
    const sp = incSplitSetup(INC, w);
    if (sp.setup.length) { const s0 = await send(u, sp.setup); if (!s0.ok) throw new Error(`setup transaction failed: ${s0.seen}`); setupSigs = s0.sigs; say(`  ${u.name}: setup sent first (${sp.setup.length} ix: ${s0.sigs[0]})`); w = sp.rest; }
    return [...x.ixs, ...w];
  });
  return { ...r, sigs: [...setupSigs, ...r.sigs] };
}
const vArgs = (u: User, markets: PublicKey[]) => ({ vault: VAULT, receipt: rcKp(u, "vault").publicKey, owner: u.pk, vaultPortfolio: LP, percolatorProgram: P, openLegMarkets: markets });
const iArgs = (u: User, k: "ins" | "buf") => ({ market: MKT, receipt: rcKp(u, k).publicKey, owner: u.pk, percolatorProgram: P, poolCooldownSlots: 0n, poolWithdrawDelaySlots: k === "ins" ? INS_DELAY : BUF_DELAY, poolKind: (k === "ins" ? 0 : 1) as 0 | 1 });

// ------------------------------------------------------------------ user actions
const DEP = 5_000_000n;
async function depositFresh(u: User, k: Kind) {
  const r = rcKp(u, k);
  if (k === "vault") {
    const rent = await conn.getMinimumBalanceForRentExemption(PV_RECEIPT_SIZE);
    return step(u, `deposit $5 into the VAULT (fresh receipt, live mark)`, () => sendLive(u, async (x) => [...x.ixs, SystemProgram.createAccount({ fromPubkey: u.pk, newAccountPubkey: r.publicKey, lamports: rent, space: PV_RECEIPT_SIZE, programId: PV }),
      ...(await pvDepositWithSubmit(rd, PV, VA, { ...vArgs(u, x.markets), sourceToken: u.usdc, amount: DEP, receiptSigner: true }, BIND, u.pk))], [r]));
  }
  const rent = await conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE);
  return step(u, `deposit $5 into the ${k === "ins" ? "INSURANCE" : "BUFFER"} pool (fresh receipt)`, async () => send(u, [SystemProgram.createAccount({ fromPubkey: u.pk, newAccountPubkey: r.publicKey, lamports: rent, space: MODULE_INS_RECEIPT_SIZE, programId: INSM }),
    ...(await insDepositWithSubmit(rd, INSM, VA, { ...iArgs(u, k), sourceToken: u.usdc, amount: DEP, receiptSigner: true }, BIND, u.pk))], [r]));
}
/** the plain "submit for rewards" button: incSubmitNow (claims an open older score first; in a grace window it submits
 *  the previous epoch) */
async function submitNow(u: User, k: Kind, name: string) {
  return step(u, name, async () => {
    const plan = await incSubmitNow(rd, BIND, { receipt: rcKp(u, k).publicKey, targetKey: targetOf(k), owner: u.pk });
    say(`  plan ${u.name}/${k}: ${plan.status} (epoch ${plan.epoch}) — ${plan.why}`);
    if (!plan.ixs.length) return { ok: true, sigs: [], seen: `nothing sent: ${plan.status}: ${plan.why}` };
    const r = await send(u, plan.ixs); return { ...r, seen: r.seen ?? `${plan.status} (epoch ${plan.epoch})` };
  }, { kind: k });
}
const incAllocRecordChk = (u: User, k: Kind) => incAllocRecord(INC, { payer: u.pk, kind: 1, record: chkOf(u, k), cfg: CFG, key2: rcKp(u, k).publicKey.toBuffer(), lamports: 741_600n });
const rawSubmit = (u: User, k: Kind, e: bigint) => incSubmitReceipt(INC, { cfg: CFG, targetKey: targetOf(k), epoch: e, receipt: rcKp(u, k).publicKey, owner: u.pk });
const rawClaim = (u: User, k: Kind, e: bigint, dest: PublicKey) => incClaimEpoch(INC, { cfg: CFG, targetRecord: tr(k), epoch: e, receipt: rcKp(u, k).publicKey, owner: u.pk, mint: RMINT, destToken: dest });
const scoreLine = async (u: User, k: Kind) => { const c = await chk(u, k); return c ? `checkpoint epoch ${c.lastEpoch} score ${c.epochScore} claimed ${c.hasClaimed} counted-to ${c.lastCountedSlot}` : "no checkpoint"; };

// ================================================================== the journey
/** IUX_CLEANUP=1: an earlier run's wallets (same IUX_TAG) leave everything they still hold — cancel + queue ALL of
 *  every receipt, wait out the delay, withdraw, close the receipts, claim what is owed, close the checkpoints. */
async function cleanup() {
  const c = await acct(conn, CFG); if (!c) throw new Error(`no distributor for tag ${TAG}`);
  G = parseIncentiveConfig(c).genesisSlot;
  say(`CLEANUP tag ${TAG}: distributor ${CFG.toBase58()}`);
  const kinds = ["vault", "ins", "buf"] as Kind[];
  const live = async (u: User, k: Kind) => { const b = await acct(conn, rcKp(u, k).publicKey); return b && b.readUInt32LE(0) !== 0 ? b : null; };
  let unlock = 0n;
  for (const u of USERS) for (const k of kinds) {
    const b = await live(u, k); if (!b) continue;
    const r = k === "vault" ? parsePvReceipt(b) : parseModuleInsReceipt(b);
    if (r.shares === 0n) continue;
    if (r.pendingWithdrawShares !== r.shares) {
      if (k === "vault") {
        if (r.pendingWithdrawShares > 0n) await step(u, "cleanup: CancelWithdrawVault", () => send(u, [pvCancelWithdraw(PV, { vault: VAULT, receipt: rcKp(u, k).publicKey, owner: u.pk })]));
        await step(u, "cleanup: RequestWithdrawVault ALL (live mark)", () => sendLive(u, async (x) => [...x.ixs, pvRequestWithdraw(PV, { ...vArgs(u, x.markets), shares: r.shares })]));
      } else {
        if (r.pendingWithdrawShares > 0n) await step(u, `cleanup: CancelWithdraw ${k}`, () => send(u, [insCancelWithdraw(INSM, { receipt: rcKp(u, k).publicKey, owner: u.pk })]));
        await step(u, `cleanup: RequestWithdraw ${k} ALL`, () => send(u, [insRequestWithdraw(INSM, { ...iArgs(u, k as "ins" | "buf"), shares: r.shares })]));
      }
    }
    const nb = (await live(u, k))!, s = k === "vault" ? parsePvReceipt(nb).withdrawUnlockSlot : parseModuleInsReceipt(nb).withdrawUnlockSlot;
    if (s > unlock) unlock = s;
  }
  if (unlock) await until(unlock + 3n, "cleanup unlock");
  for (const u of USERS) for (const k of kinds) {
    const b = await live(u, k); if (!b) continue;
    if (k === "vault") { const r = parsePvReceipt(b); await step(u, "cleanup: WithdrawVault ALL", () => sendLive(u, async (x) => [...x.ixs, pvWithdraw(PV, VA, { ...vArgs(u, x.markets), destToken: u.usdc, burnShares: r.shares })])); }
    else { const r = parseModuleInsReceipt(b); if (r.shares > 0n) await step(u, `cleanup: Withdraw ${k} ALL`, () => send(u, [insWithdraw(INSM, VA, { ...iArgs(u, k as "ins" | "buf"), destToken: u.usdc, burnShares: r.shares })]));
      await step(u, `cleanup: CloseReceipt ${k}`, () => send(u, [insCloseReceipt(INSM, { receipt: rcKp(u, k).publicKey, owner: u.pk })])); }
  }
  for (const u of USERS) for (const f of await discoverIncCheckpoints(conn, INC, { owner: u.pk, cfg: CFG })) {
    const open = incEpochSlots({ genesisSlot: G, epochLenSlots: L }, f.chk.lastEpoch).claimOpen;
    await until(open + 2n, "cleanup claim open");
    if (f.chk.epochScore > 0n && !f.chk.hasClaimed) await step(u, `cleanup: ClaimEpoch(${f.chk.lastEpoch})`, () => send(u, incClaimIxs(INC, { cfg: CFG, targetRecord: f.chk.target, mint: RMINT, epoch: f.chk.lastEpoch, receipt: f.chk.receiptKey, owner: u.pk })));
    await step(u, "cleanup: CloseReceiptCheckpoint", () => send(u, [incCloseReceiptCheckpoint(INC, { cfg: CFG, receipt: f.chk.receiptKey, owner: u.pk })]));
  }
  for (const u of USERS) say(`  ${u.name}: ${(await Promise.all(kinds.map(async (k) => `${k} receipt ${(await live(u, k)) ? "OPEN" : "closed"}`))).join(", ")}; checkpoints left ${(await discoverIncCheckpoints(conn, INC, { owner: u.pk, cfg: CFG })).length}`);
  say("CLEANUP DONE");
}

(async () => {
  await assertCluster(conn, "devnet");
  if (process.env.IUX_CLEANUP === "1") return cleanup();
  say(`INCENTIVE UX JOURNEY (devnet) tag ${TAG}: incentives ${INC.toBase58()}, vault ${VAULT.toBase58()} (program ${PV.toBase58()}), insurance pool ${INSP.toBase58()}, buffer pool ${BUFP.toBase58()}; epoch ${L} slots (grace ${GRACE}); client: this checkout`);
  rec({ step: "start", tag: TAG, epochLen: L, inc: INC, vault: VAULT, insPool: INSP, bufPool: BUFP, users: Object.fromEntries(USERS.map((u) => [u.name, u.pk.toBase58()])) });

  // ---------------------------------------------------------------- 0 wallets: SOL + test USDC from the funder (the faucet)
  for (const u of USERS) {
    const ixs: TransactionInstruction[] = [];
    if ((await lamports(u.pk)) < 400_000_000n) ixs.push(SystemProgram.transfer({ fromPubkey: O, toPubkey: u.pk, lamports: 500_000_000 }));
    ixs.push(createAssociatedTokenAccountIdempotentInstruction(O, u.usdc, u.pk, USDC), createMintToInstruction(USDC, u.usdc, O, 30_000_000n));
    await assertCluster(conn, "devnet"); await sendTx(conn, funder, ixs);
    u.sol0 = await lamports(u.pk);
    say(`  wallet ${u.name} ${u.pk.toBase58()}: ${Number(u.sol0) / 1e9} SOL, $30 test USDC`);
  }

  // ---------------------------------------------------------------- 1 deposits (before the distributor starts: the receipts exist at genesis)
  say("\n=== 1 deposits");
  await depositFresh(vera, "vault"); await depositFresh(ivan, "ins"); await depositFresh(bea, "buf");
  await depositFresh(alex, "vault"); await depositFresh(alex, "ins"); await depositFresh(alex, "buf");
  for (const u of USERS) for (const k of ["vault", "ins", "buf"] as Kind[]) if (u.rc[k]) { const b = await acct(conn, rcKp(u, k).publicKey); say(`  ${u.name}/${k} receipt ${rcKp(u, k).publicKey.toBase58()}: ${b ? `${b.length} B` : "MISSING"}`); }

  // ---------------------------------------------------------------- 2 the distributor (operator side; genesis targets)
  say("\n=== 2 distributor (operator)");
  {
    const R = { cfg: await conn.getMinimumBalanceForRentExemption(INC_CFG_SIZE), target: await conn.getMinimumBalanceForRentExemption(INC_TARGET_SIZE), mint: await conn.getMinimumBalanceForRentExemption(MINT_SIZE) };
    const targets = [{ kind: 0 as const, targetKey: VAULT, receiptProgram: PV, weight: 5_000n }, { kind: 1 as const, targetKey: INSP, receiptProgram: INSM, weight: 3_000n }, { kind: 2 as const, targetKey: BUFP, receiptProgram: INSM, weight: 2_000n }];
    if (await acct(conn, CFG)) throw new Error(`cfg ${CFG.toBase58()} exists: use a new IUX_TAG`);
    await assertCluster(conn, "devnet");
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: RMINT, lamports: R.mint, space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }), createInitializeMint2Instruction(RMINT, 6, deriveIncMintAuthority(INC, CFG), null),
      ...incAllocGenesisTargets(INC, { payer: O, cfg: CFG, targets, lamports: BigInt(R.target) })], [mintKp]);
    const sig = await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: CFG, lamports: R.cfg, space: INC_CFG_SIZE, programId: INC }),
      incInitIncentives(INC, { cfg: CFG, mint: RMINT, initEpochMint: 10_000_000n, rampStep: 1_000_000n, terminalEpochMint: 12_000_000n, epochLenSlots: L, activationDelayEpochs: 1n, maxTargets: 3n, govProgram: GOV, govRealm: Keypair.generate().publicKey, genesisTargets: targets })], [cfgKp]);
    const c = parseIncentiveConfig((await acct(conn, CFG))!); G = c.genesisSlot;
    say(`  distributor ${CFG.toBase58()} reward mint ${RMINT.toBase58()} (authority = PDA only): genesis slot ${G}, epoch ${L}, targetCount ${c.targetCount} [${sig}]`);
    rec({ step: "distributor", cfg: CFG, mint: RMINT, genesis: G, epochLen: L, sig });
  }
  const E = (e: bigint) => incEpochSlots({ genesisSlot: G, epochLenSlots: L }, e);

  // ---------------------------------------------------------------- 3 epoch 0: the first submit (a fresh deposit submitted nothing)
  const at = (e: bigint, pct: bigint) => S(e, (L * pct) / 100n);
  say("\n=== 3 epoch 0: first submits (bea forgets)");
  await until(at(0n, 3n), "e0 first submits");
  await submitNow(vera, "vault", "first submit (incSubmitNow: checkpoint + pool + SubmitReceipt)");
  await submitNow(ivan, "ins", "first submit (incSubmitNow)");
  for (const k of ["vault", "ins", "buf"] as Kind[]) await submitNow(alex, k, `first submit ${k} (incSubmitNow)`);
  for (const [u, k] of [[vera, "vault"], [ivan, "ins"], [bea, "buf"]] as [User, Kind][]) { say(`  ${u.name}/${k}: ${await scoreLine(u, k)}`); await status(u, k, "e0 mid"); }
  await step(vera, "ClaimEpoch(0) BEFORE the claim window (mid epoch 0)", () => refuse(vera, incClaimIxs(INC, { cfg: CFG, targetRecord: tr("vault"), mint: RMINT, epoch: 0n, receipt: rcKp(vera, "vault").publicKey, owner: vera.pk })));
  await step(vera, "CloseReceiptCheckpoint while the receipt is live and epoch 0 unclaimed", () => refuse(vera, [incCloseReceiptCheckpoint(INC, { cfg: CFG, receipt: rcKp(vera, "vault").publicKey, owner: vera.pk })]));

  // ---------------------------------------------------------------- 4 grace of epoch 0 (first half of epoch 1)
  say("\n=== 4 grace window of epoch 0");
  if (await until(at(1n, 3n), "e0 grace", GRACE / 2n)) {
    for (const [u, k] of [[vera, "vault"], [ivan, "ins"], [bea, "buf"], [alex, "vault"]] as [User, Kind][]) await status(u, k, "e0 grace");
    const v0 = (await chk(vera, "vault"))!.epochScore;
    await step(vera, "SubmitReceipt(0) again in the grace window (raw instruction)", () => send(vera, [rawSubmit(vera, "vault", 0n)]));
    say(`  vera/vault: epoch-0 score ${v0} -> ${(await chk(vera, "vault"))!.epochScore}`);
    await step(alex, "incSubmitFirst (the pre-change helper) in the grace window: refuses, says when", async () => {
      try { await incSubmitFirst(rd, BIND, { receipt: rcKp(alex, "vault").publicKey, targetKey: VAULT, owner: alex.pk }); return { ok: true, sigs: [], seen: "no throw" }; }
      catch (e) { return { ok: false, sigs: [], err: "client threw (expected: a change now would cost epoch 0 or epoch 1)", seen: maskSecrets(String((e as Error).message)) }; } });
    for (const k of ["vault", "ins", "buf"] as Kind[]) await submitNow(alex, k, `submit ${k} in the grace window (incSubmitNow)`);
    // bea forgot epoch 0 and comes back inside its grace window
    const sim = await simulate(conn, bea.pk, [incAllocRecordChk(bea, "buf"), rawSubmit(bea, "buf", 0n)]);
    say(`  bea: a raw SubmitReceipt(0) now would be ${sim.ok ? "ACCEPTED" : sim.name} (simulated)`);
    await submitNow(bea, "buf", "forgot epoch 0, returns in its grace window (incSubmitNow)");
    say(`  bea/buf: ${await scoreLine(bea, "buf")}`);
    await step(bea, "SubmitReceipt(1) (raw: what the master-branch helper sent here) — refused now that epoch 0 holds a score", () => refuse(bea, [rawSubmit(bea, "buf", 1n)]));
  }

  // ---------------------------------------------------------------- 5 claims of epoch 0
  say("\n=== 5 claims of epoch 0");
  await until(E(0n).claimOpen + 2n, "e0 claims");
  for (const [u, k] of [[vera, "vault"], [ivan, "ins"], [bea, "buf"], [alex, "vault"]] as [User, Kind][]) await status(u, k, "e0 claim open");
  for (const k of ["vault", "ins", "buf"] as Kind[]) { const p0 = await pool(0n, k); say(`  pool 0 ${k}: cap ${p0?.epochMintCap} totalScore ${p0?.totalScore} minted ${p0?.totalMinted}`); }
  await step(vera, "ClaimEpoch(0) (incClaimIxs: creates the reward ATA + claim)", () => send(vera, incClaimIxs(INC, { cfg: CFG, targetRecord: tr("vault"), mint: RMINT, epoch: 0n, receipt: rcKp(vera, "vault").publicKey, owner: vera.pk })));
  say(`  vera reward balance ${await rewardBal(vera.pk)}`);
  await step(vera, "ClaimEpoch(0) AGAIN", () => refuse(vera, [rawClaim(vera, "vault", 0n, getAssociatedTokenAddressSync(RMINT, vera.pk))]));
  await step(ivan, "ClaimEpoch(0) into its reward ATA that does not exist yet (raw claim, no ATA)", () => refuse(ivan, [rawClaim(ivan, "ins", 0n, getAssociatedTokenAddressSync(RMINT, ivan.pk))]));
  await step(ivan, "ClaimEpoch(0) into its USDC account (wrong mint)", () => refuse(ivan, [rawClaim(ivan, "ins", 0n, ivan.usdc)]));
  await step(alex, "ClaimEpoch(0) x3 (one tx: ATA + 3 claims)", () => send(alex, [...incClaimIxs(INC, { cfg: CFG, targetRecord: tr("vault"), mint: RMINT, epoch: 0n, receipt: rcKp(alex, "vault").publicKey, owner: alex.pk }),
    rawClaim(alex, "ins", 0n, getAssociatedTokenAddressSync(RMINT, alex.pk)), rawClaim(alex, "buf", 0n, getAssociatedTokenAddressSync(RMINT, alex.pk))]));
  const a0 = await rewardBal(alex.pk);
  await step(ivan, "ClaimEpoch(0) into ALEX's reward ATA (pasted the wrong address; raw claim)", () => send(ivan, [rawClaim(ivan, "ins", 0n, getAssociatedTokenAddressSync(RMINT, alex.pk))]));
  say(`  alex reward balance ${a0} -> ${await rewardBal(alex.pk)}; ivan ${await rewardBal(ivan.pk)}; ivan/ins ${await scoreLine(ivan, "ins")}`);
  await step(ivan, "ClaimEpoch(0) again into its own ATA after the mistake", () => refuse(ivan, incClaimIxs(INC, { cfg: CFG, targetRecord: tr("ins"), mint: RMINT, epoch: 0n, receipt: rcKp(ivan, "ins").publicKey, owner: ivan.pk })));
  { const c = await chk(bea, "buf"); if (c && c.lastEpoch === 0n && c.epochScore > 0n) await step(bea, "ClaimEpoch(0) (the forgotten epoch, rescued in its grace window)", () => send(bea, incClaimIxs(INC, { cfg: CFG, targetRecord: tr("buf"), mint: RMINT, epoch: 0n, receipt: rcKp(bea, "buf").publicKey, owner: bea.pk }))); }
  await step(ivan, "ClaimEpoch(1) for an epoch it never submitted", () => refuse(ivan, [rawClaim(ivan, "ins", 1n, ivan.usdc)]));

  // ---------------------------------------------------------------- 6 epoch 1, second half: top-up mid-epoch (alex), mid submits; ivan forgets epoch 1
  say("\n=== 6 epoch 1 second half: top-up (alex), mid submits; ivan forgets epoch 1");
  await until(at(1n, 60n), "e1 top-up", L / 4n);
  {
    const before = await chk(alex, "vault");
    await step(alex, "top-up $2 of the vault receipt mid-epoch (pvDepositWithSubmit, live mark)", () => liveChange(alex, async (m) => pvDepositWithSubmit(rd, PV, VA, { ...vArgs(alex, m), sourceToken: alex.usdc, amount: 2_000_000n }, BIND, alex.pk)));
    const after = await chk(alex, "vault"), rc = parsePvReceipt((await acct(conn, rcKp(alex, "vault").publicKey))!);
    say(`  alex/vault: checkpoint before ${before?.lastEpoch}/${before?.epochScore} -> after ${after?.lastEpoch}/${after?.epochScore} (counted-to ${after?.lastCountedSlot}); receipt startSlot ${rc.startSlot}`);
  }
  await submitNow(vera, "vault", "mid-epoch submit (incSubmitNow)");
  await submitNow(bea, "buf", "mid-epoch submit (incSubmitNow)");
  for (const k of ["ins", "buf"] as Kind[]) await submitNow(alex, k, `mid-epoch submit ${k} (incSubmitNow)`);

  // ---------------------------------------------------------------- 7 epoch 2, first half: the diligent submitter cannot top up; grace submits of epoch 1
  say("\n=== 7 epoch 2 first half: blocked top-up (vera), grace submits of epoch 1");
  if (await until(at(2n, 3n), "e1 grace", GRACE / 2n)) {
    await step(vera, "top-up $1 in the first half of epoch 2 (pvDepositWithSubmit; epoch-1 score unclaimed)", async () => {
      try { const x = await pvDepositWithSubmit(rd, PV, VA, { ...vArgs(vera, []), sourceToken: vera.usdc, amount: 1_000_000n }, BIND, vera.pk); return { ok: true, sigs: [], seen: `planned ${x.length} ix (not sent)` }; }
      catch (e) { return { ok: false, sigs: [], err: "client refused before signing", seen: maskSecrets(String((e as Error).message)) }; } });
    for (const [u, k] of [[vera, "vault"], [alex, "vault"], [alex, "ins"], [alex, "buf"], [bea, "buf"]] as [User, Kind][]) await submitNow(u, k, `grace submit ${k} (incSubmitNow)`);
    await status(ivan, "ins", "forgot epoch 1 (grace)");
  }
  await until(E(1n).claimOpen + 2n, "e1 claims");
  for (const [u, k] of [[vera, "vault"], [bea, "buf"], [alex, "vault"], [alex, "ins"], [alex, "buf"]] as [User, Kind][]) await step(u, `ClaimEpoch(1) ${k} (incClaimIxs)`, () => send(u, incClaimIxs(INC, { cfg: CFG, targetRecord: tr(k), mint: RMINT, epoch: 1n, receipt: rcKp(u, k).publicKey, owner: u.pk })), { kind: k });
  await status(ivan, "ins", "after epoch-1 claims (ivan forgot epoch 1)");

  // ---------------------------------------------------------------- 8 epoch 2: partial RequestWithdraw then CancelWithdraw
  say("\n=== 8 epoch 2: partial request + cancel");
  await until(at(2n, 55n), "e2 partial requests", L / 4n);
  {
    await submitNow(vera, "vault", "submit (rolls the claimed epoch 1 into 2)");
    const vrc = parsePvReceipt((await acct(conn, rcKp(vera, "vault").publicKey))!), arc = parseModuleInsReceipt((await acct(conn, rcKp(alex, "ins").publicKey))!);
    await sleep(12_000);
    const v0 = await chk(vera, "vault"), a0c = await chk(alex, "ins");
    await step(vera, "partial RequestWithdrawVault (half the shares) WITHOUT a submit first (raw, live mark)", () => sendLive(vera, async (x) => [...x.ixs, pvRequestWithdraw(PV, { ...vArgs(vera, x.markets), shares: vrc.shares / 2n })]));
    await step(alex, "partial RequestWithdraw insurance (half) WITH a submit first (insRequestWithdrawWithSubmit)", async () => send(alex, await insRequestWithdrawWithSubmit(rd, INSM, { ...iArgs(alex, "ins"), shares: arc.shares / 2n }, BIND, alex.pk)));
    const v1r = (await chk(vera, "vault"))?.epochScore, a1r = (await chk(alex, "ins"))?.epochScore;
    await sleep(12_000);
    await step(vera, "submit after the request (raw)", () => send(vera, [rawSubmit(vera, "vault", 2n)]));
    await step(alex, "submit after the request (raw)", () => send(alex, [rawSubmit(alex, "ins", 2n)]));
    const v1 = await chk(vera, "vault"), a1 = await chk(alex, "ins");
    say(`  vera/vault (NO submit before the request): score ${v0?.epochScore} -> ${v1r} at the request -> ${v1?.epochScore} after a submit; alex/ins (submit first): ${a0c?.epochScore} -> ${a1r} -> ${a1?.epochScore}`);
    rec({ step: "partial request scores", vera: { before: v0?.epochScore, atRequest: v1r, after: v1?.epochScore, counted: v1?.lastCountedSlot }, alex: { before: a0c?.epochScore, atRequest: a1r, after: a1?.epochScore } });
    await status(vera, "vault", "queued half"); await status(alex, "ins", "queued half");
    await sleep(12_000);
    const v2 = (await chk(vera, "vault"))?.epochScore;
    await step(vera, "submit again 12 s later, still half queued (raw)", () => send(vera, [rawSubmit(vera, "vault", 2n)]));
    say(`  vera/vault score while half queued: ${v2} -> ${(await chk(vera, "vault"))?.epochScore} (the unqueued half earns nothing either)`);
    await step(vera, "CancelWithdrawVault (pvCancelWithdrawWithSubmit)", async () => send(vera, await pvCancelWithdrawWithSubmit(rd, PV, { vault: VAULT, receipt: rcKp(vera, "vault").publicKey, owner: vera.pk }, BIND, vera.pk)));
    await step(alex, "CancelWithdraw insurance (insCancelWithdrawWithSubmit)", async () => send(alex, await insCancelWithdrawWithSubmit(rd, INSM, { receipt: rcKp(alex, "ins").publicKey, owner: alex.pk }, BIND, alex.pk)));
    await status(vera, "vault", "after cancel");
  }

  // ---------------------------------------------------------------- 9 epoch 3: grace submits of 2, claims, then the full exits
  say("\n=== 9 epoch 3: grace submits + claims of epoch 2, full exit requests");
  if (await until(at(3n, 3n), "e2 grace", GRACE / 2n)) {
    for (const [u, k] of [[vera, "vault"], [alex, "vault"], [alex, "ins"], [alex, "buf"], [bea, "buf"]] as [User, Kind][]) await submitNow(u, k, `grace submit ${k} (incSubmitNow)`);
    const s = await status(ivan, "ins", "returns after forgetting epoch 1 (grace of epoch 2)");
    await submitNow(ivan, "ins", `returns: follows the status view (${s.next}) with incSubmitNow`);
  }
  await until(E(2n).claimOpen + 2n, "e2 claims");
  for (const u of USERS) for (const k of ["vault", "ins", "buf"] as Kind[]) { if (!u.rc[k]) continue; const c = await chk(u, k); if (c && c.lastEpoch === 2n && c.epochScore > 0n && !c.hasClaimed) await step(u, `ClaimEpoch(2) ${k} (incClaimIxs)`, () => send(u, incClaimIxs(INC, { cfg: CFG, targetRecord: tr(k), mint: RMINT, epoch: 2n, receipt: rcKp(u, k).publicKey, owner: u.pk })), { kind: k }); }
  await until(at(3n, 65n), "e3 exits", L / 4n);
  {
    const vrc = parsePvReceipt((await acct(conn, rcKp(vera, "vault").publicKey))!);
    await step(vera, "FULL RequestWithdrawVault WITHOUT a submit first (raw, live mark; nothing submitted in epoch 3 yet)", () => sendLive(vera, async (x) => [...x.ixs, pvRequestWithdraw(PV, { ...vArgs(vera, x.markets), shares: vrc.shares })]));
    await submitNow(vera, "vault", "submit after the full request (incSubmitNow)");
    const arc = parsePvReceipt((await acct(conn, rcKp(alex, "vault").publicKey))!);
    await step(alex, "FULL RequestWithdrawVault WITH a submit first (pvRequestWithdrawWithSubmit, live mark)", () => liveChange(alex, async (m) => pvRequestWithdrawWithSubmit(rd, PV, { ...vArgs(alex, m), shares: arc.shares }, BIND, alex.pk)));
    for (const [u, k] of [[alex, "ins"], [alex, "buf"], [ivan, "ins"], [bea, "buf"]] as [User, "ins" | "buf"][]) {
      const r = parseModuleInsReceipt((await acct(conn, rcKp(u, k).publicKey))!);
      await step(u, `FULL RequestWithdraw ${k} WITH a submit first (insRequestWithdrawWithSubmit)`, async () => send(u, await insRequestWithdrawWithSubmit(rd, INSM, { ...iArgs(u, k), shares: r.shares }, BIND, u.pk)), { kind: k });
    }
    for (const [u, k] of [[vera, "vault"], [alex, "vault"], [ivan, "ins"]] as [User, Kind][]) say(`  ${u.name}/${k}: ${await scoreLine(u, k)}`);
    rec({ step: "full request scores", vera: await chk(vera, "vault"), alex: await chk(alex, "vault") });
  }

  // ---------------------------------------------------------------- 10 the queue matures; grace submits + claims of epoch 3; withdraw everything
  say("\n=== 10 queued epochs, claims of epoch 3, withdrawals, closes");
  if (await until(at(4n, 3n), "e3 grace", GRACE / 2n)) {
    for (const [u, k] of [[vera, "vault"], [alex, "vault"], [ivan, "ins"]] as [User, Kind][]) await status(u, k, "queued, grace of epoch 3");
  }
  await until(E(3n).claimOpen + 2n, "e3 claims");
  for (const u of USERS) for (const k of ["vault", "ins", "buf"] as Kind[]) { if (!u.rc[k]) continue; const c = await chk(u, k); if (c && c.lastEpoch === 3n && c.epochScore > 0n && !c.hasClaimed) await step(u, `ClaimEpoch(3) ${k} (incClaimIxs)`, () => send(u, incClaimIxs(INC, { cfg: CFG, targetRecord: tr(k), mint: RMINT, epoch: 3n, receipt: rcKp(u, k).publicKey, owner: u.pk })), { kind: k }); }
  {
    let unlock = 0n;
    for (const u of USERS) for (const k of ["vault", "ins", "buf"] as Kind[]) { if (!u.rc[k]) continue; const b = await acct(conn, rcKp(u, k).publicKey); if (!b) continue; const s = k === "vault" ? parsePvReceipt(b).withdrawUnlockSlot : parseModuleInsReceipt(b).withdrawUnlockSlot; if (s > unlock) unlock = s; }
    await until(unlock + 3n, "withdraw unlock");
  }
  for (const u of [vera, alex]) {
    const rcv = parsePvReceipt((await acct(conn, rcKp(u, "vault").publicKey))!);
    await step(u, "WithdrawVault ALL shares (receipt closes, rent back)", () => sendLive(u, async (x) => [...x.ixs, pvWithdraw(PV, VA, { ...vArgs(u, x.markets), destToken: u.usdc, burnShares: rcv.shares })]));
    say(`  ${u.name}/vault receipt now: ${(await acct(conn, rcKp(u, "vault").publicKey)) ? "still there" : "CLOSED"}`);
  }
  for (const [u, k] of [[alex, "ins"], [alex, "buf"], [ivan, "ins"], [bea, "buf"]] as [User, "ins" | "buf"][]) {
    const r = parseModuleInsReceipt((await acct(conn, rcKp(u, k).publicKey))!);
    await step(u, `Withdraw ALL ${k} shares`, () => send(u, [insWithdraw(INSM, VA, { ...iArgs(u, k), destToken: u.usdc, burnShares: r.shares })]), { kind: k });
    await step(u, `CloseReceipt ${k} (rent back)`, () => send(u, [insCloseReceipt(INSM, { receipt: rcKp(u, k).publicKey, owner: u.pk })]), { kind: k });
  }
  await step(vera, "SubmitReceipt on the CLOSED vault receipt", async () => refuse(vera, [rawSubmit(vera, "vault", await epochNow())]));

  // ---------------------------------------------------------------- 11 after the exit: find the checkpoints, claim what is left, close them
  say("\n=== 11 after the exit: discover checkpoints, claim, close");
  for (const u of USERS) {
    const found = await discoverIncCheckpoints(conn, INC, { owner: u.pk, cfg: CFG });
    say(`  ${u.name}: ${found.length} checkpoint(s): ${found.map((f) => `${f.key.toBase58().slice(0, 8)}… epoch ${f.chk.lastEpoch} score ${f.chk.epochScore} claimed ${f.chk.hasClaimed} (${f.lamports} lamports)`).join("; ")}`);
    for (const k of ["vault", "ins", "buf"] as Kind[]) if (u.rc[k]) await status(u, k, "after exit");
    for (const f of found) {
      const k = (["vault", "ins", "buf"] as Kind[]).find((x) => u.rc[x] && rcKp(u, x).publicKey.equals(f.chk.receiptKey))!;
      const open = E(f.chk.lastEpoch).claimOpen;
      if (f.chk.epochScore > 0n && !f.chk.hasClaimed) {
        await step(u, `CloseReceiptCheckpoint ${k} with an UNCLAIMED reward`, () => refuse(u, [incCloseReceiptCheckpoint(INC, { cfg: CFG, receipt: f.chk.receiptKey, owner: u.pk })]), { kind: k });
        await until(open + 2n, `claim ${u.name}/${k}`);
        await step(u, `ClaimEpoch(${f.chk.lastEpoch}) ${k} after the exit (client incClaimIxs)`, () => send(u, incClaimIxs(INC, { cfg: CFG, targetRecord: f.chk.target, mint: RMINT, epoch: f.chk.lastEpoch, receipt: f.chk.receiptKey, owner: u.pk })), { kind: k });
      }
      await until(open + 2n, `close ${u.name}/${k}`);
      await step(u, `CloseReceiptCheckpoint ${k} (rent back to the owner)`, () => send(u, [incCloseReceiptCheckpoint(INC, { cfg: CFG, receipt: f.chk.receiptKey, owner: u.pk })]), { kind: k, chkLamports: f.lamports });
    }
  }

  // ---------------------------------------------------------------- 12 ledger
  say("\n=== 12 ledger per user");
  for (const u of USERS) {
    const sol = await lamports(u.pk), usdc = (await acct(conn, u.usdc))!.readBigUInt64LE(64), rw = await rewardBal(u.pk);
    const left = await Promise.all((["vault", "ins", "buf"] as Kind[]).filter((k) => u.rc[k]).map(async (k) => `${k}: receipt ${(await acct(conn, rcKp(u, k).publicKey)) ? "OPEN" : "closed"}, checkpoint ${(await acct(conn, chkOf(u, k))) ? "OPEN" : "closed"}`));
    say(`  ${u.name}: SOL ${Number(sol) / 1e9} (spent ${Number(u.sol0! - sol) / 1e9}), test USDC $${U(usdc)} (of $30), reward ${rw ?? "no ATA"} atoms; ${left.join("; ")}`);
    rec({ step: "ledger", user: u.name, sol0: u.sol0, sol, spentLamports: u.sol0! - sol, usdc, reward: rw, left });
  }
  for (let e = 0n; e <= 4n; e++) for (const k of ["vault", "ins", "buf"] as Kind[]) { const p = await pool(e, k); say(`  pool ${e} ${k}: ${p ? `cap ${p.epochMintCap} totalScore ${p.totalScore} minted ${p.totalMinted} (unminted ${p.epochMintCap - p.totalMinted})` : "none"}`); }
  say("DONE");
})().catch((e) => { say(`FATAL ${String((e as Error)?.stack ?? e)}`); process.exit(1); });
