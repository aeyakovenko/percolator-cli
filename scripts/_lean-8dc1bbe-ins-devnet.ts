/**
 * DEVNET ONLY. percolator-lean 8dc1bbe insurance_module (#35 / #36) — two runs, one script (scripts/lean-8dc1bbe-devnet.sh):
 *
 *   IN-PLACE REHEARSAL on an 08abab6 deployment in the mainnet layout (`mirror`): phases, in this order
 *     pre       module == 08abab6; the BTC / ETH pools are 2-seed PDAs at cooldown 0 holding our receipts; a second LP
 *               deposits and withdraws a part (the exit works before the upgrade)
 *     upgrade   ONLY the insurance_module is upgraded in place to the 8dc1bbe ELF (ExtendProgram first: +432 B)
 *     post      on the OLD pools under the NEW code: deposits (existing receipt, fresh receipt with / without its
 *               signature) and withdraws (ours, the second LP's; every one LANDED with skipPreflight so the failure has
 *               a signature and logs), no way to re-create the pool under the new seeds, conservation
 *     rollback  the module goes back to the 08abab6 ELF (same id)
 *     after     every receipt withdraws again
 *
 *   FRESH SMOKE on an 8dc1bbe deployment (`fresh`): 3-seed pools made with their markets by the deploy script, a first
 *     deposit signed by its receipt, withdraw, a pool with a cooldown (a stranger cannot pick another one; 505 inside the
 *     cooldown, paid after it), the late-deposit guard (front over the cap: 103; WINDDOWN / RESOLVED market: 101),
 *     conservation.
 *
 * env: INS_MANIFEST (the deployment's manifest), INS_KEY_DIR (its key directory; this script adds its own LP keys),
 *      INS_OUT (evidence JSON: every signature, error and log tail). RPC: SOLANA_RPC_URL or the Helius devnet endpoint.
 */
import fs from "fs";
import path from "path";
import { spawnSync } from "child_process";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { createTransferInstruction, getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount } from "@solana/spl-token";
import {
  LEAN_ABI, V2_CODE_BY_REV, V2_PROGRAMS, assertDevnet, maskSecrets, writeSecretFile, manifestAbi, leanErrorName, PORTFOLIO_SIZE, TRADE_MODE, STATUS, RAMP_FRONT_COOLDOWN,
  parseMarket, deriveDexVault, createMarketV2, initPortfolio, depositCollateral, trade, withLegRefresh, refreshLeg, updateOracle, clampPush, startWindDown, resolveMarket, withdrawInsuranceV2,
  deriveInsPool, insPoolSeedsOf, insPoolPayable, insLateDepositProblem, insModuleRevOfCode, insInitPool, insDeposit, insWithdraw, parseInsPool, parseModuleInsReceipt, insDepositMint, insWithdrawPayout,
  discoverModuleInsReceipts, checkInsPoolInvariants, INS_MODULE_ERRORS, INS_MAX_COOLDOWN_SLOTS, MODULE_INS_RECEIPT_SIZE, DEAD_INS_SHARES, type MarketParamsV2, type VaultAccounts, type InsPoolSeeds,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, Checks, conservation, programCodeHash, sleep } from "./_r4-eth-lib.js";
import { simulate } from "./_r5-lib.js";

const PHASE = process.argv[2] ?? "";
const MANI_PATH = process.env.INS_MANIFEST!, KEY_DIR = process.env.INS_KEY_DIR!, OUT_PATH = process.env.INS_OUT!;
if (!MANI_PATH || !KEY_DIR || !OUT_PATH) throw new Error("INS_MANIFEST, INS_KEY_DIR and INS_OUT are required");
const mani = readManifest(MANI_PATH);
if (manifestAbi(mani) !== "v2" || !String(mani.cluster).startsWith("devnet")) throw new Error(`${MANI_PATH} is not a devnet v2 manifest`);
const rpcUrl = process.env.SOLANA_RPC_URL ?? `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
if (!/devnet/.test(rpcUrl)) throw new Error("the RPC is not a devnet endpoint");
const conn = makeConn(rpcUrl);
const FUNDER_KEY = `${HOME}/.config/solana/id.json`, funder = loadKp(FUNDER_KEY), O = funder.publicKey;
const SOLANA_CLI = process.env.SOLANA_CLI ?? `${HOME}/.local/agave-latest/bin/solana`;
const V2 = LEAN_ABI.v2;
const P = new PublicKey(mani.percolator), INSM = new PublicKey(mani.insuranceModule), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const BUILD = { "08abab6": "/home/ubuntu/build-tree/08abab6/0bf0352/percolator-lean/build", "8dc1bbe": "/home/ubuntu/build-tree/8dc1bbe/0bf0352/percolator-lean/build" } as const;
const OLD = V2_CODE_BY_REV["08abab6"].insurance_module, NEW = V2_CODE_BY_REV["8dc1bbe"].insurance_module;
const ck = new Checks();
const say = (l: string) => console.log(maskSecrets(l));
fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
const out: any = fs.existsSync(OUT_PATH) ? readManifest(OUT_PATH) : { cluster: "devnet", manifest: path.basename(MANI_PATH), insuranceModule: INSM.toBase58(), percolator: P.toBase58(), dex: DEX.toBase58(), state: {}, txs: {}, phases: {} };
const save = () => writeManifest(OUT_PATH, out);
const st: any = out.state;
const namedKey = (name: string) => { const p = `${KEY_DIR}/${name}.json`; if (fs.existsSync(p)) return loadKp(p); const kp = Keypair.generate(); writeSecretFile(p, JSON.stringify(Array.from(kp.secretKey))); return kp; };
const LP2 = namedKey("ins-smoke-lp2");
const market = async (k: PublicKey) => parseMarket((await acct(conn, k))!);
const tokBal = async (k: PublicKey) => conn.getTokenAccountBalance(k, "confirmed").then((b) => BigInt(b.value.amount)).catch(() => 0n);
const rentOf = (n: number) => conn.getMinimumBalanceForRentExemption(n);
const shares = async (rc: PublicKey) => parseModuleInsReceipt((await acct(conn, rc))!).shares;
const poolSt = async (pool: PublicKey) => parseInsPool((await acct(conn, pool))!);

type Landed = { label: string; sig: string; ok: boolean; err: string; code: number | null; name: string; logs: string[] };
/** Send with skipPreflight and wait: a FAILING transaction lands too, with a signature and its logs. Never throws on a
 *  program error (the caller asserts what it expects). */
async function land(label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 600_000): Promise<Landed> {
  await assertDevnet(conn);
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: O, recentBlockhash: blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs);
  const uniq = new Map<string, Keypair>([[O.toBase58(), funder]]);
  for (const s of signers) uniq.set(s.publicKey.toBase58(), s);
  tx.sign(...uniq.values());
  const raw = tx.serialize(), sig = await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 });
  for (let i = 0; ; i++) {
    await sleep(500);
    const s = (await conn.getSignatureStatuses([sig]).catch(() => null))?.value[0];
    if (s && (s.err || s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) break;
    if (i % 4 === 3) {
      if ((await conn.getBlockHeight("confirmed").catch(() => 0)) > lastValidBlockHeight + 5) throw new Error(`${label}: the transaction expired unlanded (${sig})`);
      await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => undefined);
    }
  }
  let t = null;
  for (let i = 0; i < 20 && !t; i++) { t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null); if (!t) await sleep(700); }
  if (!t) throw new Error(`${label}: landed but getTransaction has no record (${sig})`);
  const e: any = t.meta?.err ?? null, ie = e?.InstructionError;
  const code: number | null = ie && typeof ie[1] === "object" && "Custom" in ie[1] ? ie[1].Custom : null;
  const name = !e ? "OK" : code !== null ? `ix#${ie[0]} custom ${code} ${INS_MODULE_ERRORS[code] ?? leanErrorName(code)}` : ie ? `ix#${ie[0]} ${typeof ie[1] === "string" ? ie[1] : JSON.stringify(ie[1])}` : JSON.stringify(e);
  const logs = (t.meta?.logMessages ?? []).filter((l) => !/ComputeBudget/.test(l)).slice(-9).map((l) => maskSecrets(l));
  const r: Landed = { label, sig, ok: !e, err: e ? JSON.stringify(e) : "", code, name, logs };
  out.txs[label] = { sig, slot: t.slot, result: name, ...(e ? { err: r.err, logs } : {}) }; save();
  say(`    tx ${label}: ${name} ${sig}`);
  await sleep(900);
  return r;
}
async function must(label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 600_000) {
  const r = await land(label, ixs, signers, cu);
  if (!r.ok) throw new Error(`${label}: expected to succeed, got ${r.name} (${r.sig}) | ${r.logs.join(" | ")}`);
  return r;
}
const simName = (r: { code: number | null; name: string }) => (r.code !== null && INS_MODULE_ERRORS[r.code] ? `${r.name.replace(/ unknown.*$/, "")} ${INS_MODULE_ERRORS[r.code]}` : r.name).replace(/\s+/g, " ");
async function cons(label: string) {
  const c = await conservation(conn, P, DEX);
  ck.ok(c.ok, `${label}: conservation V == SPL == C + I + R + F + B ${c.line}`);
  (out.conservation ??= {})[label] = c.line; save();
}
/** which insurance_module ELF is deployed (the 08abab6 one may sit in a program-data account that was extended) */
async function moduleCode(): Promise<{ rev: "legacy" | "8dc1bbe" | null; sha256: string | null; codeLen: number; authority: string | null }> {
  for (const want of [NEW, OLD]) {
    const h = await programCodeHash(conn, INSM, want.len);
    if (!h) return { rev: null, sha256: null, codeLen: 0, authority: null };
    if (h.sha256 === want.sha256 && h.restZero) return { rev: insModuleRevOfCode(h.sha256), sha256: h.sha256, codeLen: h.codeLen, authority: h.authority };
  }
  const h = await programCodeHash(conn, INSM, OLD.len);
  return { rev: null, sha256: h?.sha256 ?? null, codeLen: h?.codeLen ?? 0, authority: h?.authority ?? null };
}
async function lpToken(lp: Keypair, need: bigint): Promise<PublicKey> {
  if (lp === funder) return fTok;
  const ata = (await getOrCreateAssociatedTokenAccount(conn, funder, MINT, lp.publicKey)).address, bal = await tokBal(ata);
  if (bal < need) await must(`fund.${PHASE}.${lp.publicKey.toBase58().slice(0, 6)}.${Date.now()}`, [createTransferInstruction(fTok, ata, O, need - bal)]);
  return ata;
}
const createReceiptIx = async (rc: PublicKey) => SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rc, lamports: await rentOf(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM });
type PoolRef = { market: PublicKey; pool: PublicKey; seeds: InsPoolSeeds; cooldown: bigint };
async function poolRef(mkt: PublicKey): Promise<PoolRef> {
  const m = await market(mkt), pool = m.insuranceAuth!, pl = await poolSt(pool), seeds = insPoolSeedsOf(INSM, mkt, pool, pl.cooldownSlots);
  if (!seeds) throw new Error(`${mkt.toBase58()}: insuranceAuth ${pool.toBase58()} is not a pool PDA of the module`);
  return { market: mkt, pool, seeds, cooldown: pl.cooldownSlots };
}
const cdArg = (p: PoolRef) => (p.seeds === "cooldown" ? { poolCooldownSlots: p.cooldown } : {});
const depIx = (p: PoolRef, rc: PublicKey, owner: PublicKey, tok: PublicKey, amount: bigint, receiptSigner = false) =>
  insDeposit(INSM, V, { market: p.market, receipt: rc, owner, percolatorProgram: P, sourceToken: tok, amount, ...cdArg(p), ...(receiptSigner ? { receiptSigner: true } : {}) });
const wdIx = (p: PoolRef, rc: PublicKey, owner: PublicKey, tok: PublicKey, burn: bigint) =>
  insWithdraw(INSM, V, { market: p.market, receipt: rc, owner, percolatorProgram: P, destToken: tok, burnShares: burn, ...cdArg(p) });
/** a deposit that must succeed, checked against the client's share math */
async function deposit(label: string, p: PoolRef, lp: Keypair, rc: PublicKey, amount: bigint, o: { create?: Keypair; receiptSigner?: Keypair } = {}) {
  const tok = await lpToken(lp, amount), m0 = await market(p.market), p0 = await poolSt(p.pool), s0 = o.create ? 0n : (await acct(conn, rc))!.readUInt32LE(0) === 0 ? 0n : await shares(rc);
  const pred = insDepositMint(p0.totalShares, m0, amount);
  if (!pred.ok) throw new Error(`${label}: the client predicts ${pred.code} (${pred.why})`);
  const signers = [lp, ...(o.create ? [o.create] : []), ...(o.receiptSigner ? [o.receiptSigner] : [])];
  const r = await must(label, [...(o.create ? [await createReceiptIx(rc)] : []), depIx(p, rc, lp.publicKey, tok, amount, !!o.receiptSigner)], signers);
  const m1 = await market(p.market), p1 = await poolSt(p.pool), s1 = await shares(rc);
  ck.ok(s1 - s0 === pred.minted && p1.totalShares === pred.newTotalShares && m1.insurance === m0.insurance + amount,
    `${label}: $${U(amount)} deposited at NAV $${U(pred.nav)} -> ${s1 - s0} shares minted (client predicted ${pred.minted}), insurance $${U(m0.insurance)} -> $${U(m1.insurance)}${o.receiptSigner ? " — the receipt signed" : ""} [${r.sig}]`);
  return r;
}
/** a withdraw that must succeed: cash = floor(burn x I / totalShares) */
async function withdraw(label: string, p: PoolRef, lp: Keypair, rc: PublicKey, burn?: bigint) {
  const tok = await lpToken(lp, 0n), m0 = await market(p.market), p0 = await poolSt(p.pool), s0 = await shares(rc), b = burn ?? s0, t0 = await tokBal(tok);
  const pred = insWithdrawPayout(b, m0.insurance, p0.totalShares);
  const r = await must(label, [wdIx(p, rc, lp.publicKey, tok, b)], [lp]);
  const m1 = await market(p.market), p1 = await poolSt(p.pool), s1 = await shares(rc), t1 = await tokBal(tok);
  ck.ok(t1 - t0 === pred && s0 - s1 === b && p1.totalShares === p0.totalShares - b && m1.insurance === m0.insurance - pred,
    `${label}: burned ${b} of ${p0.totalShares} shares for $${U(t1 - t0)} (client predicted $${U(pred)}), insurance $${U(m0.insurance)} -> $${U(m1.insurance)} [${r.sig}]`);
  return { paid: t1 - t0, sig: r.sig };
}
/** a withdraw / deposit that must FAIL on chain with nothing moved */
async function refused(label: string, p: PoolRef, ix: TransactionInstruction, signers: Keypair[], rc: PublicKey, want: (r: Landed) => boolean, what: string) {
  const m0 = await market(p.market), p0 = await poolSt(p.pool), s0 = (await acct(conn, rc))!.readUInt32LE(0) === 0 ? 0n : await shares(rc);
  const r = await land(label, [ix], signers);
  const m1 = await market(p.market), p1 = await poolSt(p.pool), s1 = (await acct(conn, rc))!.readUInt32LE(0) === 0 ? 0n : await shares(rc);
  ck.ok(!r.ok && want(r) && m1.insurance === m0.insurance && p1.totalShares === p0.totalShares && s1 === s0, `${label}: ${what} -> FAILED on chain: ${r.name} (nothing moved: insurance $${U(m1.insurance)}, receipt ${s1} shares) [${r.sig}]`);
  return r;
}

// ============================================================================ in-place rehearsal (mirror = 08abab6)
const SYMS = ["BTC", "ETH"] as const;
const MKT = (s: string) => new PublicKey(mani.markets[s].market), RC = (s: string) => new PublicKey(mani.markets[s].insReceipt);

async function pre() {
  say("\n[pre — the mirror before the upgrade: 08abab6 module, 2-seed pools at cooldown 0]");
  const code = await moduleCode();
  ck.ok(code.rev === "legacy" && code.sha256 === OLD.sha256 && code.authority === O.toBase58(), `insurance_module ${INSM.toBase58()}: on-chain code sha256 ${code.sha256?.slice(0, 16)}… == the 08abab6 build (${OLD.len} B in ${code.codeLen} B of code space), upgrade authority = funder`);
  for (const s of SYMS) {
    const p = await poolRef(MKT(s)), m = await market(MKT(s)), pl = await poolSt(p.pool);
    ck.ok(p.seeds === "legacy" && p.cooldown === 0n && p.pool.equals(deriveInsPool(INSM, MKT(s))[0]) && !p.pool.equals(deriveInsPool(INSM, MKT(s), 0n)[0]) && m.status === STATUS.ACTIVE,
      `${s} market ${MKT(s).toBase58()}: insuranceAuth = pool ${p.pool.toBase58()} = PDA(["ins_pool", market]) (the 3-seed address at cooldown 0 would be ${deriveInsPool(INSM, MKT(s), 0n)[0].toBase58()}), cooldown ${pl.cooldownSlots}, insurance $${U(m.insurance)}, maxFrontBps ${m.maxFrontBps}, our receipt ${RC(s).toBase58()} holds ${await shares(RC(s))} of ${pl.totalShares} shares`);
  }
  const btc = await poolRef(MKT("BTC"));
  if (!st.lp2Receipt) {
    const rc = namedKey("ins-smoke-lp2-receipt-BTC");
    await deposit("pre.BTC.lp2-deposit-fresh-receipt", btc, LP2, rc.publicKey, 20_000_000n, { create: rc });
    st.lp2Receipt = rc.publicKey.toBase58(); save();
  }
  if (!st.preWithdraw) { const w = await withdraw("pre.BTC.lp2-withdraw-part", btc, LP2, new PublicKey(st.lp2Receipt), 5_000_000n); st.preWithdraw = w.sig; save(); }
  await cons("pre");
}

async function setModule(to: "8dc1bbe" | "08abab6") {
  say(`\n[${PHASE} — insurance_module ${INSM.toBase58()} -> the ${to} ELF, IN PLACE (the other four programs are not touched)]`);
  const want = to === "8dc1bbe" ? NEW : OLD, elf = `${BUILD[to]}/insurance_module.so`;
  const local = fs.readFileSync(elf);
  if (local.length !== want.len) throw new Error(`${elf} is not the pinned ${to} build`);
  const cli = (args: string[]) => {
    const r = spawnSync(SOLANA_CLI, [...args, "-u", rpcUrl, "-k", FUNDER_KEY], { encoding: "utf8", maxBuffer: 1 << 24 });
    // the CLI prints a recovery seed phrase for the intermediate buffer keypair: keep only the result lines
    return `${r.stdout ?? ""}\n${r.stderr ?? ""}`.split("\n").filter((l) => /^(Program Id|Signature|Error|error|Extended)/.test(l)).map((l) => maskSecrets(l));
  };
  await assertDevnet(conn);
  let h = await programCodeHash(conn, INSM, want.len);
  if (!h) throw new Error("the module program is not there");
  const rec: any = { to, at: new Date().toISOString(), codeSpaceBefore: h.codeLen };
  if (h.codeLen < want.len) {
    const add = Math.max(want.len - h.codeLen, 10_240);   // Agave: ExtendProgram takes at least 10,240 B
    say(`  the new ELF (${want.len} B) is larger than the program-data account's code space (${h.codeLen} B): ExtendProgram by ${add} B`);
    rec.extend = cli(["program", "extend", INSM.toBase58(), String(add)]); for (const l of rec.extend) say(`    ${l}`);
    for (let i = 0; i < 20; i++) { h = await programCodeHash(conn, INSM, want.len); if (h && h.codeLen >= want.len) break; await sleep(1500); }
    if (!h || h.codeLen < want.len) throw new Error("the program data account was not extended");
  }
  rec.deploy = cli(["program", "deploy", elf, "--program-id", INSM.toBase58(), "--upgrade-authority", FUNDER_KEY]); for (const l of rec.deploy) say(`    ${l}`);
  let code = await moduleCode();
  for (let i = 0; i < 30 && code.sha256 !== want.sha256; i++) { await sleep(1500); code = await moduleCode(); }
  ck.ok(code.sha256 === want.sha256 && code.rev === (to === "8dc1bbe" ? "8dc1bbe" : "legacy"), `insurance_module ${INSM.toBase58()}: on-chain code sha256 ${code.sha256?.slice(0, 16)}… == the ${to} build (${want.len} B in ${code.codeLen} B of code space, the rest zero)`);
  rec.sha256 = code.sha256; rec.codeSpaceAfter = code.codeLen; rec.slot = await conn.getSlot("confirmed");
  out.phases[PHASE] = rec; save();
  await sleep(4000);   // the new code is live from the slot after the deployment
}

async function post() {
  say("\n[post — the OLD pools (2-seed PDAs, created by 08abab6) under the NEW 8dc1bbe module]");
  const code = await moduleCode();
  ck.ok(code.rev === "8dc1bbe", `insurance_module ${INSM.toBase58()} runs the 8dc1bbe ELF (sha256 ${code.sha256?.slice(0, 16)}…)`);
  const btc = await poolRef(MKT("BTC")), eth = await poolRef(MKT("ETH")), rc2 = new PublicKey(st.lp2Receipt), tok2 = await lpToken(LP2, 0n);
  ck.ok(btc.seeds === "legacy" && eth.seeds === "legacy" && !insPoolPayable(btc.seeds, "cooldown"), `the pools are still the 2-seed PDAs the markets pin as insuranceAuth (immutable); the client says an 8dc1bbe module cannot pay out of them (insPoolPayable = false)`);

  say("  (a) DEPOSITS into the old pool");
  if (!st.postDepOurs) { st.postDepOurs = (await deposit("post.BTC.deposit-our-existing-receipt", btc, funder, RC("BTC"), 5_000_000n)).sig; save(); }
  if (!st.postDepLp2) { st.postDepLp2 = (await deposit("post.BTC.deposit-lp2-existing-receipt", btc, LP2, rc2, 5_000_000n)).sig; save(); }
  const rc3 = namedKey("ins-smoke-lp2-receipt2-BTC");
  if (!st.rc3Created) { await must("post.BTC.create-empty-receipt", [await createReceiptIx(rc3.publicKey)], [rc3]); st.rc3Created = true; st.lp2Receipt2 = rc3.publicKey.toBase58(); save(); }
  if (!st.postDepFresh) {
    await lpToken(LP2, 5_000_000n);
    await refused("post.BTC.deposit-fresh-receipt-UNSIGNED", btc, depIx(btc, rc3.publicKey, LP2.publicKey, tok2, 5_000_000n), [LP2], rc3.publicKey, (r) => /MissingRequiredSignature/.test(r.err), "Deposit into a fresh (magic 0) receipt that does not sign");
    st.postDepFresh = (await deposit("post.BTC.deposit-fresh-receipt-signed", btc, LP2, rc3.publicKey, 5_000_000n, { receiptSigner: rc3 })).sig; save();
  }

  say("  (b) WITHDRAWS from the old pool");
  const sOurs = await shares(RC("BTC")), s2 = await shares(rc2), pb = await poolSt(btc.pool), mb = await market(MKT("BTC"));
  // The 8dc1bbe Withdraw signs its CPI with ["ins_pool", market, cooldown u64 LE, the pool's stored bump]. For a 2-seed pool
  // that is never the pool's address; the stored bump belongs to the OTHER derivation, so either the seeds hash onto the
  // curve (the runtime cannot build a program address at all: "Could not create program address with signer seeds",
  // ProgramFailedToComplete) or they give some other PDA (the pool's signature is refused: PrivilegeEscalation).
  const badSeeds = (r: Landed) => /ProgramFailedToComplete/.test(r.err) && r.logs.some((l) => /Could not create program address with signer seeds/.test(l));
  const isEsc = (r: Landed) => /PrivilegeEscalation/.test(r.err) || badSeeds(r);
  const w1 = await refused("post.BTC.withdraw-ours-all", btc, wdIx(btc, RC("BTC"), O, fTok, sOurs), [], RC("BTC"), isEsc, `Withdraw of ALL our ${sOurs} shares (worth $${U(insWithdrawPayout(sOurs, mb.insurance, pb.totalShares))})`);
  await refused("post.BTC.withdraw-ours-1usd", btc, wdIx(btc, RC("BTC"), O, fTok, 1_000_000n), [], RC("BTC"), isEsc, "Withdraw of 1,000,000 of our shares");
  await refused("post.BTC.withdraw-lp2-all", btc, wdIx(btc, rc2, LP2.publicKey, tok2, s2), [LP2], rc2, isEsc, `Withdraw of ALL of the second LP's ${s2} shares`);
  await refused("post.BTC.withdraw-lp2-receipt2", btc, wdIx(btc, rc3.publicKey, LP2.publicKey, tok2, await shares(rc3.publicKey)), [LP2], rc3.publicKey, isEsc, "Withdraw of the shares deposited AFTER the upgrade");
  const sEth = await shares(RC("ETH"));
  await refused("post.ETH.withdraw-ours-all", eth, wdIx(eth, RC("ETH"), O, fTok, sEth), [], RC("ETH"), isEsc, `Withdraw of ALL our ${sEth} shares of the ETH pool`);
  const wE = await refused("post.ETH.withdraw-ours-1usd", eth, wdIx(eth, RC("ETH"), O, fTok, 1_000_000n), [], RC("ETH"), isEsc, "Withdraw of 1,000,000 of our shares of the ETH pool");
  for (const w of [w1, wE]) { say(`    logs of ${w.label} (${w.name}):`); for (const l of w.logs) say(`      ${l}`); }

  say("  (c) no way around it");
  const newSeedPool = { ...btc, seeds: "cooldown" as const };
  const viaNew = await simulate(conn, O, [wdIx(newSeedPool, RC("BTC"), O, fTok, 1_000_000n)]);
  const reinit = await simulate(conn, O, [insInitPool(INSM, { payer: O, market: MKT("BTC"), dex: DEX, quoteMint: MINT, percolatorProgram: P, cooldownSlots: 0n, poolSeeds: "cooldown" })]);
  const reinitOld = await simulate(conn, O, [insInitPool(INSM, { payer: O, market: MKT("BTC"), dex: DEX, quoteMint: MINT, percolatorProgram: P, cooldownSlots: 0n })]);
  const core = await simulate(conn, O, [withdrawInsuranceV2(P, V, { market: MKT("BTC"), insuranceAuth: O, destToken: fTok, amount: 1n })]);
  ck.ok(!viaNew.ok && !reinit.ok && !reinitOld.ok && !core.ok,
    `Withdraw naming the 3-seed address ${deriveInsPool(INSM, MKT("BTC"), 0n)[0].toBase58()} as the pool simulates ${simName(viaNew)} (no such account); InitPool of a 3-seed pool for this market simulates ${simName(reinit)} (the market's insuranceAuth is the old address, frozen at CreateMarket); InitPool again on the old address simulates ${simName(reinitOld)}; core WithdrawInsurance signed by our wallet simulates ${simName(core)} (only the pool PDA is insuranceAuth)`);
  out.phases.post = { simulations: { withdrawNamingThe3SeedAddress: simName(viaNew), initPool3SeedForTheOldMarket: simName(reinit), initPoolAgainOldAddress: simName(reinitOld), coreWithdrawByWallet: simName(core) }, stranded: {} as any };
  for (const s of SYMS) {
    const p = await poolRef(MKT(s)), m = await market(MKT(s)), pl = await poolSt(p.pool), rcs = await discoverModuleInsReceipts(conn, INSM, { pool: p.pool });
    const inv = checkInsPoolInvariants(pl, rcs.map((r) => r.data));
    out.phases.post.stranded[s] = { pool: p.pool.toBase58(), insurance: m.insurance.toString(), totalShares: pl.totalShares.toString(), receipts: rcs.map((r) => ({ receipt: r.address.toBase58(), owner: r.data.owner.toBase58(), shares: r.data.shares.toString(), cash: insWithdrawPayout(r.data.shares, m.insurance, pl.totalShares).toString() })) };
    ck.ok(inv.ok, `${s}: STRANDED under 8dc1bbe — insurance $${U(m.insurance)} in pool ${p.pool.toBase58()}, ${rcs.length} receipt(s) with ${inv.receiptShares} of ${pl.totalShares} shares; none of it can be withdrawn while the module runs this code`);
  }
  save();
  await cons("post");
}

async function after() {
  say("\n[after — the module is back on the 08abab6 ELF: the same receipts withdraw]");
  const code = await moduleCode();
  ck.ok(code.rev === "legacy" && code.sha256 === OLD.sha256, `insurance_module ${INSM.toBase58()} runs the 08abab6 ELF again (sha256 ${code.sha256?.slice(0, 16)}…, ${OLD.len} B in ${code.codeLen} B of code space, the rest zero)`);
  const btc = await poolRef(MKT("BTC")), eth = await poolRef(MKT("ETH")), rc2 = new PublicKey(st.lp2Receipt), rc3 = new PublicKey(st.lp2Receipt2);
  const paid: Record<string, string> = {};
  for (const [label, p, lp, rc] of [["after.BTC.withdraw-ours-all", btc, funder, RC("BTC")], ["after.BTC.withdraw-lp2-all", btc, LP2, rc2], ["after.BTC.withdraw-lp2-receipt2", btc, LP2, rc3], ["after.ETH.withdraw-ours-all", eth, funder, RC("ETH")]] as const) {
    if ((await shares(rc)) === 0n) continue;
    paid[label] = (await withdraw(label, p, lp, rc)).paid.toString();
  }
  for (const s of SYMS) { const p = await poolRef(MKT(s)), m = await market(MKT(s)), pl = await poolSt(p.pool);
    ck.ok(pl.totalShares === DEAD_INS_SHARES && m.insurance < 10_000n, `${s}: every receipt is out — pool totalShares ${pl.totalShares} (the dead shares), insurance left $${U(m.insurance)} (dust of the dead shares)`); }
  out.phases.after = { paid }; save();
  await cons("after");
}

// ============================================================================ fresh 8dc1bbe smoke
const OP_PARAMS: MarketParamsV2 = { initPrice: 100_000_000n, imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n, maxOi: 1_000_000_000_000n, maxStaleness: 400n, minMm: 1_000_000n, rewardRecipient: O };
/** an operator-oracle market (oracleAuth = funder) whose insuranceAuth is the 3-seed pool of `cooldown`; InitPool in the same transaction unless `noPool` */
async function newMarket(label: string, params: MarketParamsV2, cooldown: bigint, noPool = false): Promise<PublicKey> {
  const mKp = Keypair.generate(), pool = deriveInsPool(INSM, mKp.publicKey, cooldown)[0];
  await must(`${label}.market${noPool ? "" : "+pool"}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mKp.publicKey, lamports: await rentOf(V2.sizes.market), space: V2.sizes.market, programId: P }),
    createMarketV2(P, { dex: DEX, market: mKp.publicKey, mint: MINT, oracleAuth: O, creator: O, params: { ...params, insuranceAuth: pool } }),
    ...(noPool ? [] : [insInitPool(INSM, { payer: O, market: mKp.publicKey, dex: DEX, quoteMint: MINT, percolatorProgram: P, cooldownSlots: cooldown, poolSeeds: "cooldown" })])], [mKp]);
  return mKp.publicKey;
}
async function walk(mkt: PublicKey, target: bigint) {
  for (let i = 0; i < 150; i++) {
    const m = await market(mkt);
    if (m.markPrice === target && i > 0) return m;
    const slot = BigInt(await conn.getSlot("confirmed")), dt = slot > m.lastOracleSlot ? slot - m.lastOracleSlot : 1n;
    const px = m.markPrice === target ? target : clampPush(m.markPrice, target, m.maxMoveBps, dt);
    await sendTx(conn, funder, [updateOracle(P, { market: mkt, oracleAuth: O, price: px })], [], 200_000).catch(() => undefined);
    await sleep(700);
  }
  throw new Error("walk: the mark did not reach the target");
}
async function waitSlotPast(target: bigint, why: string, keepFresh: PublicKey[] = []) {
  for (let first = true; ; first = false) {
    const cur = BigInt(await conn.getSlot("confirmed"));
    if (cur > target) return;
    if (first) say(`    waiting ${target - cur + 1n} slots (${why})`);
    for (const k of keepFresh) await walk(k, (await market(k)).markPrice);
    await sleep(Math.min(15_000, Number(target - cur) * 400 + 500));
  }
}
async function newPortfolio(label: string, owner: Keypair, amount: bigint): Promise<PublicKey> {
  const kp = Keypair.generate();
  await must(`pfl.${label}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rentOf(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
    initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: owner.publicKey }), depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount })], [kp, owner]);
  return kp.publicKey;
}

async function fresh() {
  say("\n[fresh — an 8dc1bbe deployment: 3-seed pools, signed first deposits, cooldown in the seeds, the late-deposit guard]");
  // ---- 1 code
  for (const p of V2_PROGRAMS) {
    const id = new PublicKey(mani.programs[p].id), want = V2_CODE_BY_REV["8dc1bbe"][p], h = await programCodeHash(conn, id, want.len);
    ck.ok(!!h && h.sha256 === want.sha256 && h.restZero, `${p} ${id.toBase58()}: on-chain sha256 ${h?.sha256.slice(0, 16)}… == the 8dc1bbe build (${want.len} B)${p !== "insurance_module" ? " == the 08abab6 ELF" : " — the NEW module"}`);
  }
  ck.ok((await moduleCode()).rev === "8dc1bbe" && mani.commit === "8dc1bbe", "the module's code hash says 8dc1bbe rules (3-seed pools, receipt signer, late-deposit guard); manifest commit 8dc1bbe");

  // ---- 2 what the deploy script made: CreateMarket + InitPool in ONE transaction, receipt created + first deposit signed by the receipt
  say("  [2 the deploy script's markets]");
  for (const s of SYMS) {
    const p = await poolRef(MKT(s)), m = await market(MKT(s)), pl = await poolSt(p.pool), legacyAddr = deriveInsPool(INSM, MKT(s))[0];
    const tx = await conn.getTransaction(mani.signatures[`${s}.market+adapter`], { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    const keys = tx!.transaction.message.getAccountKeys().staticAccountKeys.map((k) => k.toBase58());
    const depTx = await conn.getTransaction(mani.signatures[`${s}.insurance`], { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    const hdr = depTx!.transaction.message.header, depSigners = depTx!.transaction.message.getAccountKeys().staticAccountKeys.slice(0, hdr.numRequiredSignatures).map((k) => k.toBase58());
    ck.ok(p.seeds === "cooldown" && p.cooldown === 0n && p.pool.equals(deriveInsPool(INSM, MKT(s), 0n)[0]) && pl.bump === deriveInsPool(INSM, MKT(s), 0n)[1] && (await acct(conn, legacyAddr)) === null
      && keys.includes(MKT(s).toBase58()) && keys.includes(p.pool.toBase58()) && keys.includes(INSM.toBase58()) && !tx!.meta!.err && depSigners.includes(RC(s).toBase58()) && !depTx!.meta!.err,
      `${s} market ${MKT(s).toBase58()}: insuranceAuth = pool ${p.pool.toBase58()} = PDA(["ins_pool", market, cooldown 0 as u64 LE]) (bump ${pl.bump}; nothing exists at the 2-seed address ${legacyAddr.toBase58()}), created by InitPool in the market's transaction ${mani.signatures[`${s}.market+adapter`]}; first deposit $${U(BigInt(mani.markets[s].insuranceDeposited))} signed by the receipt ${RC(s).toBase58()} in ${mani.signatures[`${s}.insurance`]}; insurance $${U(m.insurance)}, receipt ${await shares(RC(s))} of ${pl.totalShares} shares`);
  }
  const btc = await poolRef(MKT("BTC")), tok2 = await lpToken(LP2, 0n);
  // ---- 3 receipt signer
  say("  [3 receipt signer]");
  const rcA = namedKey("ins-smoke-lp2-receipt-BTC"), rcB = namedKey("ins-smoke-lp2-receipt2-BTC");
  if (!st.depA) { st.depA = (await deposit("fresh.BTC.lp2-deposit-new-receipt-signed", btc, LP2, rcA.publicKey, 20_000_000n, { create: rcA, receiptSigner: rcA })).sig; save(); }
  if (!st.rcB) { await must("fresh.BTC.create-empty-receipt", [await createReceiptIx(rcB.publicKey)], [rcB]); st.rcB = true; save(); }
  if (!st.depB) {
    await lpToken(LP2, 5_000_000n);
    // #35: anybody could initialize a pre-allocated receipt for an owner of their choice — now only with the receipt's key
    await refused("fresh.BTC.deposit-empty-receipt-UNSIGNED", btc, depIx(btc, rcB.publicKey, LP2.publicKey, tok2, 5_000_000n), [LP2], rcB.publicKey, (r) => /MissingRequiredSignature/.test(r.err), "Deposit into a pre-allocated empty receipt WITHOUT its signature");
    st.depB = (await deposit("fresh.BTC.deposit-empty-receipt-signed", btc, LP2, rcB.publicKey, 5_000_000n, { receiptSigner: rcB })).sig; save();
  }
  if (!st.depA2) { st.depA2 = (await deposit("fresh.BTC.lp2-deposit-again-no-receipt-signature", btc, LP2, rcA.publicKey, 3_000_000n)).sig; save(); }
  // ---- 4 withdraw: the CPI into core op 9 signed with the 3-seed derivation
  say("  [4 withdraw]");
  if (!st.wdOurs) { st.wdOurs = (await withdraw("fresh.BTC.withdraw-ours-part", btc, funder, RC("BTC"), 100_000_000n)).sig; save(); }
  if (!st.wdA) { st.wdA = (await withdraw("fresh.BTC.lp2-withdraw-all", btc, LP2, rcA.publicKey)).sig; save(); }
  if (!st.wdB) { st.wdB = (await withdraw("fresh.BTC.lp2-withdraw-all-receipt2", btc, LP2, rcB.publicKey)).sig; save(); }
  { const wrongPool = await simulate(conn, O, [insWithdraw(INSM, V, { market: MKT("BTC"), receipt: RC("BTC"), owner: O, percolatorProgram: P, destToken: fTok, burnShares: 1n })]);
    ck.ok(!wrongPool.ok, `the 08abab6-form Withdraw (2-seed pool address) against this module simulates ${simName(wrongPool)}`); }
  await cons("fresh BTC");

  // ---- 5 start the clocks: RS (to be wound down: oracle left stale) and CD (cooldown 160 in the seeds)
  say("  [5 a pool with a cooldown: the cooldown is part of the address]");
  if (!st.rs) { st.rs = (await newMarket("RS", { ...OP_PARAMS, maxStaleness: 60n, maxFrontBps: 5000n }, 0n)).toBase58(); save(); }
  const RS = new PublicKey(st.rs), rsRc = namedKey("ins-smoke-receipt-RS");
  if (!st.rsDep) { const p = await poolRef(RS); st.rsDep = (await deposit("RS.deposit", p, funder, rsRc.publicKey, 5_000_000n, { create: rsRc, receiptSigner: rsRc })).sig; save(); }
  const CDS = 160n;
  if (!st.cd) { st.cd = (await newMarket("CD", { ...OP_PARAMS, maxFrontBps: 5000n }, CDS, true)).toBase58(); save(); }   // the market pins the 160-slot pool; nobody has created it yet
  const CD = new PublicKey(st.cd), cdPool = deriveInsPool(INSM, CD, CDS)[0], cdRc = namedKey("ins-smoke-receipt-CD");
  if (!st.cdPool) {
    if ((await conn.getBalance(LP2.publicKey)) < 20_000_000) await must("fund.lp2.sol", [SystemProgram.transfer({ fromPubkey: O, toPubkey: LP2.publicKey, lamports: 30_000_000 })]);
    const S = LP2.publicKey, base = { payer: S, market: CD, dex: DEX, quoteMint: MINT, percolatorProgram: P };
    // a STRANGER front-runs InitPool (08abab6: whoever came first picked the immutable cooldown, up to 7 days)
    const other = await simulate(conn, S, [insInitPool(INSM, { ...base, cooldownSlots: INS_MAX_COOLDOWN_SLOTS, poolSeeds: "cooldown" })]);
    const zero = await simulate(conn, S, [insInitPool(INSM, { ...base, cooldownSlots: 0n, poolSeeds: "cooldown" })]);
    const forged = insInitPool(INSM, { ...base, cooldownSlots: CDS, poolSeeds: "cooldown" }); forged.data.writeBigUInt64LE(INS_MAX_COOLDOWN_SLOTS, 2);   // the pinned address, another cooldown in the data
    const forgedSim = await simulate(conn, S, [forged]);
    const legacySim = await simulate(conn, S, [insInitPool(INSM, { ...base, cooldownSlots: CDS })]);
    ck.ok(!other.ok && !zero.ok && !forgedSim.ok && !legacySim.ok && !deriveInsPool(INSM, CD, 0n)[0].equals(cdPool) && !deriveInsPool(INSM, CD, INS_MAX_COOLDOWN_SLOTS)[0].equals(cdPool),
      `CD market ${CD.toBase58()} pins pool ${cdPool.toBase58()} = PDA(…, cooldown ${CDS}); a stranger's InitPool with the 7-day cooldown (address ${deriveInsPool(INSM, CD, INS_MAX_COOLDOWN_SLOTS)[0].toBase58()}) simulates ${simName(other)}, with cooldown 0 (${deriveInsPool(INSM, CD, 0n)[0].toBase58()}) ${simName(zero)}, with the pinned address but the 7-day cooldown in the data ${simName(forgedSim)}, with the 2-seed address ${simName(legacySim)}`);
    out.phases.cooldownSeeds = { market: CD.toBase58(), pinnedPool: cdPool.toBase58(), strangerSevenDays: simName(other), strangerZero: simName(zero), pinnedAddressOtherCooldownInData: simName(forgedSim), legacySeeds: simName(legacySim) };
    const r = await must("CD.init-pool-by-stranger-pinned-cooldown", [insInitPool(INSM, { ...base, cooldownSlots: CDS, poolSeeds: "cooldown" })], [LP2]);
    const pl = await poolSt(cdPool);
    ck.ok(pl.cooldownSlots === CDS && pl.market.equals(CD), `the only InitPool that works is the one with the pinned cooldown — sent by the stranger: pool ${cdPool.toBase58()} cooldownSlots ${pl.cooldownSlots} [${r.sig}]`);
    st.cdPool = cdPool.toBase58(); save();
  }
  const cd = await poolRef(CD);
  if (!st.cdDep) {
    st.cdDep = (await deposit("CD.deposit", cd, funder, cdRc.publicKey, 5_000_000n, { create: cdRc, receiptSigner: cdRc })).sig; save();
    await refused("CD.withdraw-inside-cooldown", cd, wdIx(cd, cdRc.publicKey, O, fTok, 1_000_000n), [], cdRc.publicKey, (r) => r.code === 505, "Withdraw right after the deposit");
  }

  // ---- 6 late-deposit guard: front over the cap
  say("  [6 late-deposit guard — insFronted > floor(NAV x maxFrontBps / 10000)]");
  const FRONT = 2000n, Q = 1_000_000n, loser = namedKey("ins-smoke-loser");
  if (!st.frt) { st.frt = (await newMarket("FRT", { ...OP_PARAMS, maxFrontBps: FRONT }, 0n)).toBase58(); save(); }
  const FRT = new PublicKey(st.frt), frt = await poolRef(FRT), f1 = namedKey("ins-smoke-receipt-FRT-lp1"), f2 = namedKey("ins-smoke-receipt-FRT-lp2");
  if (!st.frtLp) {
    await deposit("FRT.lp1-deposit", frt, funder, f1.publicKey, 12_000_000n, { create: f1, receiptSigner: f1 });
    await deposit("FRT.lp2-deposit", frt, LP2, f2.publicKey, 8_000_000n, { create: f2, receiptSigner: f2 });
    st.frtLp = true; save();
  }
  if (!st.frtW) { st.frtW = (await newPortfolio("FRT.winner", funder, 15_000_000n)).toBase58(); save(); }
  if (!st.frtL) { st.frtL = (await newPortfolio("FRT.loser", loser, 11_000_000n)).toBase58(); save(); }
  const W = new PublicKey(st.frtW), L = new PublicKey(st.frtL);
  if (!st.frtOpen) {
    await walk(FRT, 100_000_000n);
    await must("FRT.open", (await withLegRefresh(conn, [trade(P, { dex: DEX, market: FRT, longPortfolio: W, longOwner: O, shortPortfolio: L, shortOwner: loser.publicKey, mode: TRADE_MODE.OPEN, qty: Q })], { percolator: P })).instructions, [loser], 800_000);
    st.frtOpen = true; save();
  }
  if (!st.frtFront) {
    await walk(FRT, 103_000_000n);
    const m = await market(FRT); if (m.lastRampSlot > 0n) await waitSlotPast(m.lastRampSlot + RAMP_FRONT_COOLDOWN, "RAMP_FRONT_COOLDOWN after the oracle walk", [FRT]);
    const m0 = await market(FRT), r = await must("FRT.refresh-winner", [refreshLeg(P, { dex: DEX, market: FRT, portfolio: W })]), m1 = await market(FRT);
    ck.ok(m1.insFronted > 0n && m0.insurance - m1.insurance === m1.insFronted && insLateDepositProblem(m1) === null,
      `FRT (maxFrontBps ${FRONT}): the winner refreshed before the loser — fronted $${U(m1.insFronted)} of NAV $${U(m1.insurance + m1.insFronted)} (cap $${U(((m1.insurance + m1.insFronted) * FRONT) / 10_000n)}): the front is inside the cap, the client says a deposit passes [${r.sig}]`);
    st.frtFront = r.sig; save();
  }
  if (!st.frtGuard) {
    await walk(FRT, (await market(FRT)).markPrice);
    const okDep = await deposit("FRT.deposit-while-fronted-inside-cap", frt, funder, f1.publicKey, 1_000_000n);
    // LPs leave with CASH while the front is out: NAV = I + F shrinks under the front
    await withdraw("FRT.lp2-withdraw-all-while-fronted", frt, LP2, f2.publicKey);
    for (let i = 0; i < 4 && insLateDepositProblem(await market(FRT)) === null; i++) await withdraw(`FRT.lp1-withdraw-half-while-fronted.${i}`, frt, funder, f1.publicKey, (await shares(f1.publicKey)) / 2n);
    const m2 = await market(FRT), prob = insLateDepositProblem(m2), cap = ((m2.insurance + m2.insFronted) * FRONT) / 10_000n;
    ck.ok(prob?.code === 103 && m2.insFronted > cap && m2.status === STATUS.ACTIVE, `after the cash withdrawals: insurance $${U(m2.insurance)}, insFronted $${U(m2.insFronted)} > cap floor(NAV $${U(m2.insurance + m2.insFronted)} x ${FRONT} / 10000) = $${U(cap)} — the client predicts Deposit fails 103`);
    const rf = await refused("FRT.deposit-while-front-over-cap", frt, depIx(frt, f1.publicKey, O, fTok, 1_000_000n), [], f1.publicKey, (r) => r.code === 103, "Deposit into the existing receipt while the front is over the cap");
    const f3 = Keypair.generate();
    const rf2 = await land("FRT.deposit-new-receipt-while-front-over-cap", [await createReceiptIx(f3.publicKey), depIx(frt, f3.publicKey, O, fTok, 5_000_000n, true)], [f3]);
    ck.ok(!rf2.ok && rf2.code === 103, `a NEW depositor (fresh signed receipt, $5) is refused the same way: ${rf2.name} [${rf2.sig}]`);
    // the loser repays the front: deposits are open again
    await walk(FRT, (await market(FRT)).markPrice);
    const rl = await must("FRT.refresh-loser", [refreshLeg(P, { dex: DEX, market: FRT, portfolio: L })]), m3 = await market(FRT);
    ck.ok(m3.insFronted === 0n && m3.insurance === m2.insurance + m2.insFronted && insLateDepositProblem(m3) === null, `the loser's refresh repays the front: insFronted $${U(m3.insFronted)}, insurance $${U(m3.insurance)} [${rl.sig}]`);
    const again = await deposit("FRT.deposit-after-repay", frt, funder, f1.publicKey, 1_000_000n);
    st.frtGuard = { insideCap: okDep.sig, overCap: rf.sig, overCapNewReceipt: rf2.sig, afterRepay: again.sig, insurance: m2.insurance.toString(), insFronted: m2.insFronted.toString(), cap: cap.toString() }; save();
  }
  await cons("fresh FRT");

  // ---- 7 cooldown pool pays after the cooldown: Withdraw's signer seeds carry cooldown 160
  say("  [7 cooldown pool: paid after the cooldown]");
  if (!st.cdWd) {
    const rcD = parseModuleInsReceipt((await acct(conn, cdRc.publicKey))!);
    await waitSlotPast((BigInt(rcD.lastDepositBucket) << 4n) + CDS + 2n, "the pool's 160-slot cooldown");
    st.cdWd = (await withdraw("CD.withdraw-after-cooldown", cd, funder, cdRc.publicKey)).sig; save();
  }

  // ---- 8 late-deposit guard: the market is not ACTIVE
  say("  [8 late-deposit guard — market not ACTIVE]");
  const rs = await poolRef(RS);
  if (!st.rsGuard) {
    const m0 = await market(RS);
    await waitSlotPast(m0.lastOracleSlot + m0.maxStaleness + 2n, "RS oracle past maxStaleness");
    const act = await deposit("RS.deposit-ACTIVE-stale-oracle", rs, funder, rsRc.publicKey, 1_000_000n);   // a stale oracle alone does not stop deposits
    await must("RS.start-wind-down", [startWindDown(P, { market: RS, caller: O })]);
    const m1 = await market(RS);
    ck.ok(m1.status === STATUS.WINDDOWN && insLateDepositProblem(m1)?.code === 101, `RS market ${RS.toBase58()}: StartWindDown (oracle stale) -> status WINDDOWN; the client predicts Deposit fails 101`);
    const w = await refused("RS.deposit-WINDDOWN", rs, depIx(rs, rsRc.publicKey, O, fTok, 1_000_000n), [], rsRc.publicKey, (r) => r.code === 101, "Deposit into a WINDDOWN market (08abab6 took it)");
    let res: Landed | null = null;
    for (let i = 0; i < 6 && !res?.ok; i++) { res = await land(`RS.resolve${i ? `.${i}` : ""}`, [resolveMarket(P, { dex: DEX, market: RS })]); if (!res.ok) await sleep(6000); }
    const m2 = await market(RS);
    ck.ok(!!res?.ok && m2.status === STATUS.RESOLVED, `RS resolved (empty market): status RESOLVED [${res?.sig}]`);
    const r2 = await refused("RS.deposit-RESOLVED", rs, depIx(rs, rsRc.publicKey, O, fTok, 1_000_000n), [], rsRc.publicKey, (r) => r.code === 101, "Deposit into a RESOLVED market");
    const exit = await withdraw("RS.withdraw-all-RESOLVED", rs, funder, rsRc.publicKey);   // the exit stays open on a market that is not ACTIVE
    st.rsGuard = { activeStale: act.sig, windDown: w.sig, resolved: r2.sig, exit: exit.sig }; save();
  }
  // ---- 9 the books
  for (const [n, k] of [["BTC", MKT("BTC")], ["ETH", MKT("ETH")], ["FRT", FRT], ["CD", CD], ["RS", RS]] as const) {
    const p = await poolRef(k), pl = await poolSt(p.pool), rcs = await discoverModuleInsReceipts(conn, INSM, { pool: p.pool }), inv = checkInsPoolInvariants(pl, rcs.map((r) => r.data)), m = await market(k);
    ck.ok(inv.ok && p.seeds === "cooldown", `${n}: pool ${p.pool.toBase58()} (3-seed, cooldown ${p.cooldown}) totalShares ${pl.totalShares} = ${rcs.length} receipt(s) ${inv.receiptShares} + dead ${inv.deadShares}; insurance $${U(m.insurance)}, insFronted $${U(m.insFronted)}`);
  }
  out.phases.fresh = { markets: { BTC: MKT("BTC").toBase58(), ETH: MKT("ETH").toBase58(), FRT: FRT.toBase58(), CD: CD.toBase58(), RS: RS.toBase58() } }; save();
  await cons("fresh end");
}

(async () => {
  await assertDevnet(conn);
  say(`8dc1bbe insurance_module — DEVNET, phase ${PHASE} | manifest ${MANI_PATH} | module ${INSM.toBase58()} | evidence ${OUT_PATH}`);
  if (PHASE === "pre") await pre();
  else if (PHASE === "upgrade") await setModule("8dc1bbe");
  else if (PHASE === "post") await post();
  else if (PHASE === "rollback") await setModule("08abab6");
  else if (PHASE === "after") await after();
  else if (PHASE === "fresh") await fresh();
  else throw new Error("phase must be pre | upgrade | post | rollback | after | fresh");
  (out.results ??= {})[PHASE] = { at: new Date().toISOString(), ok: ck.pass, failed: ck.fails }; save();
  say(`\n${PHASE}: ${ck.pass} ok, ${ck.fails.length} failed`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e))); process.exit(1); });
