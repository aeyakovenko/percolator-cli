/** DEVNET ONLY (copied from lean-devnet/r15-rehearsal-a653dcf/op8.ts; round 16's vault (85709e4) adds op 9 and keeps op 8's
 *  #189 gate, so this is the regression check of the same rows on the round-16 deployment, plus ONE change in D7: the
 *  funder's matured $1 dust request is settled by the SIGNER's op 9 (permissionless, paid to the funder's ATA: #194)
 *  instead of the funder's own op 6). Round 14's vault change (percolator-lean #181 + #189, a5dd64b): PercolatorVault op 8
 *  CancelVaultAmmExit is refused (515 withdrawAlreadyPending) whenever totalPendingShares > 0 — before AND after the ctx's
 *  exitUnlockSlot, also when a deposit in the same transaction cures the cash shortfall (the #189 bundle) — and still
 *  lands once nothing is queued. Run on the migrated devnet round 16 (manifest-v13-devnet.json, the production keepers and
 *  liquidator running), after the step-6 smoke (past exitUnlockSlot the AMM is reduce-only) and BEFORE the burn. Ends with
 *  totalPendingShares == 0, the exit cancelled and no receipt of anybody but the funder.
 *  Keys: ops 7 / 8 and the bundle are signed and paid by a SIGNER key (<keys>/r16-op8-signer.json) that holds no vault
 *  share (permissionless ops); the queued shares are the FUNDER's only: a fresh $1 "dust" receipt and the LP prize receipt.
 *  Every refusal is SENT without preflight and read back from the chain: code, failing instruction index (0 = the compute
 *  budget ix), landing slot. Round 13's gate (cancelCodePre181) is printed next to each row for the contrast.
 *    D0 code        vault on chain == the 85709e4 pin (op 9; op 8 unchanged)
 *    D1 nothing queued, no exit: op 8 passes the vault, the matcher answers 608 (exitNotPending)
 *    D2 a $1 dust request queued: op 7 517; op 8 515 (round 13: through to the matcher, 608)
 *    D3 the LP prize queued in full (a real shortfall): op 8 515; op 7 LANDS (exit pending); op 7 again 607
 *    D4 before exitUnlockSlot: op 8 515
 *    D5 the #189 bundle [live mark + DepositVault of D (cures the shortfall: round 13's gate would pass) + op 8] fired
 *       slot by slot around exitUnlockSlot of its OWN exit cycle (prize queued -> op 7 -> burst -> op 6 -> op 8 lands):
 *       every one that reaches op 8 fails 515 at op 8; the slot each landed in vs the unlock slot is recorded (the row
 *       needs one at exitUnlockSlot - 1; a cycle that misses it is repeated, at most 3)
 *    D6 after exitUnlockSlot: op 8 515; the bundle 515
 *    D7 the prize request cancelled by its owner (op 6, D5); the funder's MATURED dust request settled by the SIGNER's op 9
 *       (no owner signature; paid to the funder's ATA, receipt closed): totalPendingShares 0 -> op 8 LANDS, ctx exit slots 0
 *    D8 cleanup: the dust receipt is gone (D7); pending 0
 *  Env: R16_OP8_MANIFEST, R16_OP8_KEYS, R16_OP8_STATE, SOLANA_RPC_URL. Resumable (rows recorded in the state file). */
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, simulate, acct, readManifest, keypairFile, conservation, programCodeHash, sleep, pythCranker, customCode } from "../../scripts/_lean-lib.js";

const MANI = process.env.R16_OP8_MANIFEST!, KEY_DIR = process.env.R16_OP8_KEYS!, STATE = process.env.R16_OP8_STATE!;
const mani = readManifest(MANI);
if (!String(mani.cluster).startsWith("devnet") || Number(mani.round) !== 16) throw new Error(`${MANI} is not a devnet round-16 manifest`);
const conn = makeConn(process.env.SOLANA_RPC_URL!), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const signer = keypairFile(`${KEY_DIR}/r16-op8-signer.json`, true).kp, G = signer.publicKey;
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc), AMM = new PublicKey(mani.oracleAmmMatcher);
const vi = mani.ammVault.vault, PV = new PublicKey(vi.program), VAULT = new PublicKey(vi.state), LP = new PublicKey(vi.portfolio), CTX = new PublicKey(mani.ammVault.ctx), PRIZE_RC = new PublicKey(vi.receipt);
const VA: L.VaultAccounts = { dex: DEX, mint: MINT, vault: L.deriveDexVault(P, DEX)[0] }, fTok = getAssociatedTokenAddressSync(MINT, O), gTok = getAssociatedTokenAddressSync(MINT, G);
const EXIT = { vault: VAULT, vaultPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX };
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${L.maskSecrets(l)}`);
const j = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));
const st: any = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { rows: {}, sigs: {} };
const save = () => fs.writeFileSync(STATE, JSON.stringify(j(st), null, 2) + "\n");
function row(id: string, ok: boolean, text: string, extra: any = {}) { st.rows[id] = j({ ok, text, ...extra, at: new Date().toISOString() }); save(); say(`${ok ? "PASS" : "FAIL"} ${id}: ${text}`); }
const done = (id: string) => st.rows[id]?.ok === true;
const SYMS = Object.keys(mani.markets);
const open = (p: L.Portfolio) => p.legs.filter((l) => l.side !== L.SIDE.FLAT && l.rawBasis > 0n);
const crankers = new Map<string, ReturnType<typeof pythCranker>>();
const cranker = (s: string) => { let c = crankers.get(s); if (!c) { c = pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(mani.markets[s].adapterCfg), percolator: P, market: new PublicKey(mani.markets[s].market), feedId: mani.pythOracle.markets[s].feedId, symbol: s, shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "r16o8", log: () => undefined }); crankers.set(s, c); } return c; };

/** [Pyth push + wait past its slot (push)] [adapter cranks in the tx (live)] RefreshLegs (counterparties, then the LP) + spotAlign */
async function vaultIxs(live: boolean, push = live) {
  const lp = L.parsePortfolio((await acct(conn, LP))!), markets = open(lp).map((l) => l.market), syms = SYMS.filter((s) => markets.some((m) => m.toBase58() === mani.markets[s].market));
  const ixs: TransactionInstruction[] = [];
  if (live) {
    if (push) { let last = 0n; for (const s of syms) { const r = await cranker(s).crank(); if (r.market.lastOracleSlot > last) last = r.market.lastOracleSlot; }
      for (let i = 0; i < 40 && BigInt(await conn.getSlot("confirmed")) <= last; i++) await sleep(250); }
    ixs.push(...L.pvLiveMarkIxs(ADP, P, await Promise.all(syms.map(async (s) => { const cfg = new PublicKey(mani.markets[s].adapterCfg), a = L.parseAdapterConfig((await acct(conn, cfg))!); return { market: new PublicKey(mani.markets[s].market), adapterCfg: cfg, feed: a.feed, quoteFeed: a.quoteFeed }; }))));
  }
  for (const k of [mani.prizes?.userCross, mani.canary?.portfolio].filter((x) => typeof x === "string")) { const b = await acct(conn, new PublicKey(k)); if (b) for (const l of open(L.parsePortfolio(b))) ixs.push(L.refreshLeg(P, { dex: DEX, market: l.market, portfolio: new PublicKey(k) })); }
  for (const m of markets) ixs.push(L.refreshLeg(P, { dex: DEX, market: m, portfolio: LP }));
  let spotAlign: { ammCtx: PublicKey; feeds: PublicKey[] } | undefined;
  if (markets.length) { const ctx = L.parseOracleAmmCtx((await acct(conn, CTX))!), feeds: PublicKey[] = [];
    for (const m of markets) { const id = L.parseMarket((await acct(conn, m))!).marketId; feeds.push(ctx.slots.find((x) => x.marketId === id)!.feedAccount); }
    spotAlign = { ammCtx: CTX, feeds }; }
  return { ixs, markets, spotAlign };
}
const LIVE_RETRY = new Set([126, 106, 122, 509, 300, 301]);
async function sendLive(label: string, payer: Keypair, build: () => Promise<TransactionInstruction[]>, signers: Keypair[] = []): Promise<string> {
  if (st.sigs[label]) return st.sigs[label];
  for (let i = 0; ; i++) {
    try { const s = await sendTx(conn, payer, await build(), signers, 1_000_000); st.sigs[label] = s; save(); say(`  tx ${label}: ${s}`); return s; }
    catch (e) { const c = customCode(e); if (i >= 7 || c === null || !LIVE_RETRY.has(c)) throw e; say(`  ${label}: refused ${c} (live-mark race) — again`); await sleep(1500); }
  }
}
interface Landed { sig: string; ok: boolean; code: number | null; ix: number | null; slot: bigint; cu: number | null; err: string | null }
/** sign + send WITHOUT preflight and without waiting; landed() reads the result back */
async function fire(payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[] = [], blockhash?: string): Promise<string> {
  const bh = blockhash ?? (await conn.getLatestBlockhash("confirmed")).blockhash;
  const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: bh }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...ixs);
  const uniq = new Map<string, Keypair>([[payer.publicKey.toBase58(), payer]]); for (const s of signers) uniq.set(s.publicKey.toBase58(), s);
  tx.sign(...uniq.values());
  const raw = tx.serialize(), sig = await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 });
  RAW.set(sig, raw); return sig;
}
const RAW = new Map<string, Buffer>();
async function landed(sig: string, rebroadcast = true): Promise<Landed | null> {
  for (let i = 0; i < 90; i++) {
    const s0 = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: i > 5 }).catch(() => null))?.value[0];
    const seen = !!s0 && (s0.confirmationStatus === "confirmed" || s0.confirmationStatus === "finalized");
    if (!seen) { const raw = RAW.get(sig); if (rebroadcast && raw && i < 60 && i % 2 === 0) await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => null); await sleep(1000); continue; }
    const t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
    if (t) { const e: any = t.meta?.err ?? null, ie = e?.InstructionError;
      return { sig, ok: !e, code: ie && typeof ie[1] === "object" && "Custom" in ie[1] ? ie[1].Custom : null, ix: ie ? ie[0] : null, slot: BigInt(t.slot), cu: t.meta?.computeUnitsConsumed ?? null, err: e ? JSON.stringify(e) : null }; }
    await sleep(1000);
  }
  return null;   // dropped (never landed: e.g. an expired blockhash)
}
async function refused(label: string, payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[] = []): Promise<Landed> {
  await L.assertCluster(conn, "devnet");
  let r: Landed | null = null;
  for (let i = 0; i < 4 && !r; i++) { r = await landed(await fire(payer, ixs, signers)); if (!r) say(`  ${label}: dropped (never landed) — sent again`); }
  if (!r) throw new Error(`${label}: four sends never landed`);
  st.sigs[label] = r.sig; save();
  say(`  sent ${label} without preflight: ${r.ok ? "LANDED" : `failed on chain with ${r.code ?? r.err} at ix#${r.ix}`} in slot ${r.slot} (${r.sig})`);
  return r;
}
async function vs() { const v = L.parsePvVault((await acct(conn, VAULT))!), lp = L.parsePortfolio((await acct(conn, LP))!), ctx = L.parseOracleAmmCtx((await acct(conn, CTX))!); return { v, lp, ctx, gate: L.pvAmmExitGate(v, lp) }; }
async function invariant(after: string) {
  const v = L.parsePvVault((await acct(conn, VAULT))!), rs = await conn.getProgramAccounts(PV, { commitment: "confirmed", filters: [{ dataSize: L.PV_RECEIPT_SIZE }, { memcmp: { offset: 8, bytes: VAULT.toBase58() } }] });
  const live = rs.filter((x) => Buffer.from(x.account.data).readUInt32LE(0) === L.MAGIC_PVREC).map((x) => ({ key: x.pubkey, rc: L.parsePvReceipt(Buffer.from(x.account.data)) }));
  const sum = live.reduce((a, x) => a + x.rc.pendingWithdrawShares, 0n), foreign = live.filter((x) => !x.rc.owner.equals(O) && x.rc.shares > 0n);
  row(`invariant.${after}`, v.totalPendingShares === sum && !foreign.length, `after ${after}: totalPendingShares ${v.totalPendingShares} == sum of the queued shares of the vault's ${live.length} receipt(s) ${sum}; receipts with shares of anybody but the funder: ${foreign.length}`);
}
const op7 = () => L.pvRequestVaultAmmExit(PV, EXIT), op8 = () => L.pvCancelVaultAmmExit(PV, EXIT);
const gateTxt = (g: ReturnType<typeof L.pvAmmExitGate>) => `client 85709e4 (== a5dd64b's op 7 / 8 gates): op 7 ${g.requestCode ?? "pass"}, op 8 ${g.cancelCode ?? "pass"}; round 13's gate (pre-#181): op 8 ${g.cancelCodePre181 ?? "pass"}`;

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`R16 OP 8 CHECK on devnet: ${MANI}; vault ${VAULT.toBase58()} (program ${PV.toBase58()}), LP ${LP.toBase58()}, ctx ${CTX.toBase58()}; ops 7/8 signer ${G.toBase58()} (no shares); queued shares = the funder's`);
  if (!done("D0.code")) { const h = await programCodeHash(conn, PV, L.LEAN_CODE.percolator_vault.len), c = L.parseOracleAmmCtx((await acct(conn, CTX))!);
    row("D0.code", !!h && h.sha256 === L.LEAN_CODE.percolator_vault.sha256 && h.restZero && L.LEAN_CODE.percolator_vault.since === "85709e4", `percolator_vault ${PV.toBase58()} on chain ${L.LEAN_CODE.percolator_vault.len} B sha256 ${h?.sha256.slice(0, 16)}… == the 85709e4 pin (#194 op 9; op 8 = #181 + #189 unchanged); ctx cooldown ${c.cooldownSlots} slots, exitRequestSlot ${c.exitRequestSlot}`); }
  if ((await conn.getBalance(G)) < 200_000_000) say(`  signer SOL: ${await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: G, lamports: 300_000_000 })])}`);
  await getOrCreateAssociatedTokenAccount(conn, funder, MINT, G);
  const dust = keypairFile(`${KEY_DIR}/r16-op8-dust-receipt.json`, true).kp, rent = await conn.getMinimumBalanceForRentExemption(L.PV_RECEIPT_SIZE);
  const base = (rc: PublicKey, x: { markets: PublicKey[] }) => ({ vault: VAULT, receipt: rc, owner: O, vaultPortfolio: LP, percolatorProgram: P, openLegMarkets: x.markets });

  // D1 nothing queued, no exit
  if (!done("D1.nothing")) { const s = await vs(), r = await refused("D1.op8", signer, [op8()]);
    row("D1.nothing", s.v.totalPendingShares === 0n && s.ctx.exitRequestSlot === 0n && s.gate.cancelCode === null && r.code === 608 && r.ix === 1, `nothing queued (totalPendingShares ${s.v.totalPendingShares}), no exit pending: op 8 passed the VAULT and the matcher answered ${r.code} exitNotPending at ix#${r.ix} (${r.sig}); ${gateTxt(s.gate)}`, { code: r.code, ix: r.ix, sig: r.sig, slot: r.slot }); }
  // D2 a $1 dust request of the funder
  if (!done("D2.dust")) {
    if (!(await acct(conn, dust.publicKey))) await sendLive("D2.dust-deposit", funder, async () => { const x = await vaultIxs(true); return [...x.ixs, SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: dust.publicKey, lamports: rent, space: L.PV_RECEIPT_SIZE, programId: PV }), L.pvDeposit(PV, VA, { ...base(dust.publicKey, x), sourceToken: fTok, amount: 1_000_000n, receiptSigner: true, spotAlign: x.spotAlign })]; }, [dust]);
    const rc = L.parsePvReceipt((await acct(conn, dust.publicKey))!);
    if (rc.pendingWithdrawShares === 0n) await sendLive("D2.dust-request", funder, async () => { const x = await vaultIxs(true); return [...x.ixs, L.pvRequestWithdraw(PV, { ...base(dust.publicKey, x), shares: rc.shares })]; });
    await invariant("D2");
    const s = await vs(), r7 = await refused("D2.op7", signer, [op7()]), r8 = await refused("D2.op8", signer, [op8()]);
    row("D2.dust", s.v.totalPendingShares > 0n && !s.gate.shortfall && r7.code === 517 && r8.code === 515 && r8.ix === 1 && s.gate.cancelCode === 515 && s.gate.cancelCodePre181 === null,
      `the funder's $1 dust queued (${s.gate.why}): op 7 failed ${r7.code} insufficientLiquidity (${r7.sig}); op 8 failed ${r8.code} withdrawAlreadyPending at ix#${r8.ix} = the VAULT (${r8.sig}) — round 13's vault let this through to the matcher (608); ${gateTxt(s.gate)}`, { op7: r7.code, op8: r8.code, ix: r8.ix, sig7: r7.sig, sig8: r8.sig }); }
  // D3 a real shortfall: the LP prize queued in full; op 7 lands
  if (!done("D3.shortfall")) {
    const rc = L.parsePvReceipt((await acct(conn, PRIZE_RC))!);
    if (rc.pendingWithdrawShares === 0n) await sendLive("D3.prize-request-all", funder, async () => { const x = await vaultIxs(true); return [...x.ixs, L.pvRequestWithdraw(PV, { ...base(PRIZE_RC, x), shares: rc.shares })]; });
    await invariant("D3 prize request");
    let s = await vs(); const g0 = s.gate, r8 = await refused("D3.op8-shortfall", signer, [op8()]);
    if (s.ctx.exitRequestSlot === 0n) { const sig = await sendTx(conn, signer, [op7()]); st.sigs["D3.op7-lands"] = sig; save(); say(`  tx D3.op7-lands: ${sig}`); s = await vs(); }
    const again = await refused("D3.op7-again", signer, [op7()]);
    st.exit = { requestSlot: s.ctx.exitRequestSlot, unlockSlot: s.ctx.exitUnlockSlot }; save();
    row("D3.shortfall", g0.shortfall && g0.cancelCode === 515 && r8.code === 515 && s.ctx.exitRequestSlot > 0n && s.ctx.exitUnlockSlot === s.ctx.exitRequestSlot + s.ctx.cooldownSlots && again.code === 607,
      `the LP prize receipt queued ALL ${rc.shares} shares (${st.sigs["D3.prize-request-all"]}): ${g0.why}; op 8 failed ${r8.code} at ix#${r8.ix} (${r8.sig}); the signer's op 7 LANDED (${st.sigs["D3.op7-lands"]}): ctx.exitRequestSlot ${s.ctx.exitRequestSlot}, exitUnlockSlot ${s.ctx.exitUnlockSlot} (+ cooldown ${s.ctx.cooldownSlots}); op 7 again ${again.code} exitAlreadyPending (${again.sig})`, { op8: r8.code, exit: st.exit }); }
  const unlock = BigInt(st.exit.unlockSlot);
  // D4 before exitUnlockSlot
  if (!done("D4.before-unlock")) { const s = await vs(), r = await refused("D4.op8-before-unlock", signer, [op8()]);
    row("D4.before-unlock", r.code === 515 && r.ix === 1 && r.slot < unlock && s.v.totalPendingShares > 0n, `exit pending, slot ${r.slot} < exitUnlockSlot ${unlock} (${unlock - r.slot} slots before): op 8 failed ${r.code} at ix#${r.ix} (${r.sig}); ${gateTxt(s.gate)}`, { code: r.code, slot: r.slot }); }
  // D5 / D6 the #189 bundle: live mark + DepositVault of D (cures the shortfall) + op 8, fired slot by slot around the unlock
  if (!done("D5.bundle")) {
    // own exit cycle(s): the prize queued in full -> op 7 -> the burst around THIS cycle's unlock -> prize request cancelled
    // (op 6) -> op 8 lands. A cycle that misses unlock - 1 is repeated (at most 3).
    const shots: any[] = (st.bundle?.shots ?? []).filter((x: any) => x.cycle !== undefined);
    // a resumed run (the cycles already fired) reads the cycle's numbers back from the state file
    let dep = BigInt(st.bundle?.dep ?? 0), after: { why: string; cancelCodePre181: number | null } | null = st.bundle?.after ? { why: st.bundle.after, cancelCodePre181: st.bundle.pre181 ?? null } : null, simName = st.bundle?.simulated ?? "";
    for (let cycle = (st.bundle?.cycle ?? 0) + 1; cycle <= 3 && !shots.some((x) => x.rel === -1 && x.atOp8 && x.code === 515); cycle++) {
      st.bundle = { ...(st.bundle ?? {}), cycle, shots }; save();
      let s = await vs();
      const prc = L.parsePvReceipt((await acct(conn, PRIZE_RC))!);
      if (prc.pendingWithdrawShares === 0n) await sendLive(`D5.c${cycle}.prize-request-all`, funder, async () => { const x = await vaultIxs(true); return [...x.ixs, L.pvRequestWithdraw(PV, { ...base(PRIZE_RC, x), shares: prc.shares })]; });
      s = await vs();
      if (s.ctx.exitRequestSlot === 0n) { const sig = await sendTx(conn, signer, [op7()]); st.sigs[`D5.c${cycle}.op7-lands`] = sig; save(); say(`  tx D5.c${cycle}.op7-lands: ${sig}`); s = await vs(); }
      const unl = s.ctx.exitUnlockSlot;
      dep = s.gate.pendVal + 5n * s.lp.totalIm + 50_000_000n;   // enough cash that pendVal <= capital and totalIm <= remEq / 5 afterwards
      const est = L.pvDepositMint(s.v, { capital: s.lp.capital, totalLockedMm: s.lp.totalLockedMm, totalIm: s.lp.totalIm, posPnlSum: s.lp.legs.reduce((a, l) => a + l.posPnl, 0n) }, dep);
      after = L.pvAmmExitGate({ totalShares: s.v.totalShares + (est.ok ? est.minted : 0n), totalPendingShares: s.v.totalPendingShares }, { capital: s.lp.capital + dep, totalLockedMm: s.lp.totalLockedMm, totalIm: s.lp.totalIm });
      say(`  cycle ${cycle}: exit requested at ${s.ctx.exitRequestSlot}, exitUnlockSlot ${unl}; bundle deposit $${U(dep)}: after it ${after.why}; round 13's op 8 gate would answer ${after.cancelCodePre181 ?? "PASS"}, #181 (12262dc) would pass only before exitUnlockSlot, a5dd64b: ${after.cancelCode}`);
      if (BigInt((await conn.getTokenAccountBalance(gTok)).value.amount) < dep) say(`  signer test USDC: ${await mintTo(conn, funder, MINT, gTok, funder, dep * 2n)}`);
      const shot = (x: Awaited<ReturnType<typeof vaultIxs>>) => { const rk = Keypair.generate();
        const ixs = [...x.ixs, SystemProgram.createAccount({ fromPubkey: G, newAccountPubkey: rk.publicKey, lamports: rent, space: L.PV_RECEIPT_SIZE, programId: PV }), L.pvDeposit(PV, VA, { vault: VAULT, receipt: rk.publicKey, owner: G, vaultPortfolio: LP, percolatorProgram: P, openLegMarkets: x.markets, sourceToken: gTok, amount: dep, receiptSigner: true, spotAlign: x.spotAlign }), op8()];
        return { ixs, rk, op8Ix: ixs.length };   // ix index of op 8 incl. the compute-budget ix at 0
      };
      const sim = await simulate(conn, G, shot(await vaultIxs(true)).ixs); simName = sim.name;
      say(`  bundle simulated: ${sim.name} (${sim.cu} CU) — the deposit passes, op 8 is what fails`);
      let now = BigInt(await conn.getSlot("processed"));
      // devnet runs ~250 ms slots today: the Pyth push + crank before the burst takes > 25 slots (r16 first run: 0 shots), so start 70 slots early
      while (now < unl - 70n) { await sleep(Math.min(5_000, Number(unl - 70n - now) * 150)); now = BigInt(await conn.getSlot("processed")); }
      const x0 = await vaultIxs(true);   // ONE Pyth push; every shot reuses it (feed age << 60 s) and cranks the adapter in its own slot
      const bh = (await conn.getLatestBlockhash("confirmed")).blockhash, sent: { sig: string; sentAt: bigint; op8Ix: number }[] = [];
      for (;;) { now = BigInt(await conn.getSlot("processed")); if (now > unl + 1n) break;
        if (now >= unl - 8n) { const b = shot(x0); try { sent.push({ sig: await fire(signer, b.ixs, [b.rk], bh), sentAt: now, op8Ix: b.op8Ix }); } catch (e) { say(`  send: ${String(e).slice(0, 120)}`); } await sleep(120); }
        else await sleep(100); }
      for (const x of sent) { const r = await landed(x.sig, false); if (!r) { shots.push({ cycle, sig: x.sig, sentAt: String(x.sentAt), dropped: true }); continue; }
        shots.push(j({ cycle, unlock: unl, sig: r.sig, sentAt: x.sentAt, slot: r.slot, rel: Number(r.slot - unl), ok: r.ok, code: r.code, ix: r.ix, atOp8: r.ix === x.op8Ix, cu: r.cu })); }
      st.bundle = { cycle, dep, shots, simulated: sim.name, after: after.why, pre181: after.cancelCodePre181 }; save();
      // restore: the prize request cancelled by its owner, then the exit cancelled (pending 0)
      const pr2 = L.parsePvReceipt((await acct(conn, PRIZE_RC))!);
      if (pr2.pendingWithdrawShares > 0n) { const sig = await sendTx(conn, funder, [L.pvCancelWithdraw(PV, { vault: VAULT, receipt: PRIZE_RC, owner: O })]); st.sigs[`D5.c${cycle}.prize-cancel`] = sig; save(); say(`  tx D5.c${cycle}.prize-cancel: ${sig}`); }
      // r15 / r16: the funder's D2 dust request is still queued here, so op 8 cannot land yet (#194: ONE queued share keeps op 8 at
      // 515); the exit stays armed for D6 and is cancelled in D7 once the dust request is cancelled too
      { const vv = await vs(); if (vv.ctx.exitRequestSlot !== 0n && vv.v.totalPendingShares === 0n) { const sig = await sendTx(conn, signer, [op8()]); st.sigs[`D5.c${cycle}.op8-lands`] = sig; save(); say(`  tx D5.c${cycle}.op8-lands (nothing queued): ${sig}`); } }
      await invariant(`D5 cycle ${cycle} restored`);
    }
    for (const x of shots) say(`  bundle c${x.cycle} ${x.sig.slice(0, 12)}… sent at ${x.sentAt}: ${x.dropped ? "DROPPED" : `slot ${x.slot} (unlock ${x.rel >= 0 ? "+" : ""}${x.rel}) ${x.ok ? "LANDED" : `failed ${x.code} at ix#${x.ix}${x.atOp8 ? " = op 8" : " (before op 8)"}`}`}`);
    const reached = shots.filter((x) => !x.dropped && x.atOp8), before = reached.filter((x) => x.rel < 0), oneBefore = reached.filter((x) => x.rel === -1), afterU = reached.filter((x) => x.rel >= 0);
    const fin = await vs(), prFin = L.parsePvReceipt((await acct(conn, PRIZE_RC))!);
    // the round-16 vault keeps #189: the prize request cancelled, ONLY the funder's $1 dust request queued -> op 8 still 515 (D7: op 9 settles it)
    const r194 = st.rows["D5.194"] ? null : await refused("D5.194-op8-dust-only", signer, [op8()]);
    if (r194) row("D5.194", r194.code === 515 && fin.v.totalPendingShares > 0n && prFin.pendingWithdrawShares === 0n && fin.ctx.exitRequestSlot > 0n, `#189 kept in 85709e4: the prize request cancelled, only the funder's dust request queued (totalPendingShares ${fin.v.totalPendingShares}), exit armed: op 8 failed ${r194.code} at ix#${r194.ix} (${r194.sig}) — op 8 still needs NOTHING queued; since #194 a MATURED queued share no longer needs its owner: anybody settles it with op 9 (D7)`);
    row("D5.bundle", !shots.some((x) => x.ok) && reached.every((x) => x.code === 515) && before.length > 0 && oneBefore.length > 0 && after?.cancelCodePre181 === null && prFin.pendingWithdrawShares === 0n,
      `the #189 bundle [adapter cranks + RefreshLegs + DepositVault $${U(dep)} by the signer + op 8] — the deposit cures the shortfall (${after?.why}; round 13's gate: ${after?.cancelCodePre181 ?? "PASS"}; simulated ${simName}): ${shots.length} fired over ${st.bundle.cycle} exit cycle(s), NONE landed; ${reached.length} reached op 8 and ALL failed 515 there (${before.length} before exitUnlockSlot, of them ${oneBefore.length} landed in slot unlock - 1: ${oneBefore.map((x) => `${x.sig} (slot ${x.slot}, unlock ${x.unlock})`).join(", ") || "-"}; ${afterU.length} at/after it); failed before op 8 (live-mark race): ${shots.filter((x) => !x.dropped && !x.atOp8).map((x) => x.code).join(",") || "none"}; dropped ${shots.filter((x) => x.dropped).length}. Restored: totalPendingShares ${fin.v.totalPendingShares}, exitRequestSlot ${fin.ctx.exitRequestSlot}`, { dep, pre181: after?.cancelCodePre181 });
  }
  if (!done("D6.after-unlock")) {
    for (;;) { const sl = BigInt(await conn.getSlot("confirmed")); if (sl >= unlock + 2n) break; await sleep(1500); }
    const s = await vs(), r = await refused("D6.op8-after-unlock", signer, [op8()]);
    let b: Landed | null = null;
    for (let i = 0; i < 6; i++) { const rk = Keypair.generate(), x = await vaultIxs(true), dep = BigInt(st.bundle.dep);
      const ixs = [...x.ixs, SystemProgram.createAccount({ fromPubkey: G, newAccountPubkey: rk.publicKey, lamports: rent, space: L.PV_RECEIPT_SIZE, programId: PV }), L.pvDeposit(PV, VA, { vault: VAULT, receipt: rk.publicKey, owner: G, vaultPortfolio: LP, percolatorProgram: P, openLegMarkets: x.markets, sourceToken: gTok, amount: dep, receiptSigner: true, spotAlign: x.spotAlign }), op8()];
      b = await refused(`D6.bundle-after-unlock.${i}`, signer, ixs, [rk]); if (b.ix === ixs.length) break; await sleep(1200); }
    row("D6.after-unlock", r.code === 515 && r.ix === 1 && r.slot >= unlock && !!b && !b.ok && b.code === 515 && s.ctx.exitRequestSlot > 0n, `after exitUnlockSlot ${unlock} (slot ${r.slot}, the AMM reduce-only): op 8 failed ${r.code} at ix#${r.ix} (${r.sig}); the deposit + op 8 bundle failed ${b?.code} at ix#${b?.ix} = op 8 in slot ${b?.slot} (${b?.sig}); ${gateTxt(s.gate)}`, { code: r.code, bundle: b && { code: b.code, ix: b.ix, slot: b.slot, sig: b.sig } }); }
  // D7 the prize request is cancelled by its owner (op 6); the funder's MATURED dust request is settled by the SIGNER's op 9
  // (#194: permissionless, no owner signature, paid to the funder's own ATA) -> pending 0 -> op 8 lands
  if (!done("D7.cancelled")) {
    { const rc = L.parsePvReceipt((await acct(conn, PRIZE_RC))!);
      if (rc.pendingWithdrawShares > 0n && !st.sigs["D7.prize-cancel"]) { const s = await sendTx(conn, funder, [L.pvCancelWithdraw(PV, { vault: VAULT, receipt: PRIZE_RC, owner: O })]); st.sigs["D7.prize-cancel"] = s; save(); say(`  tx D7.prize-cancel: ${s}`); } }
    { const db = await acct(conn, dust.publicKey);
      if (db && db.readUInt32LE(0) === L.MAGIC_PVREC && L.parsePvReceipt(db).pendingWithdrawShares > 0n && !st.sigs["D7.dust-op9"]) {
        const rc = L.parsePvReceipt(db), v = L.parsePvVault((await acct(conn, VAULT))!), ready = (rc.lastDepositSlot + v.lockupSlots > rc.withdrawUnlockSlot ? rc.lastDepositSlot + v.lockupSlots : rc.withdrawUnlockSlot) + 2n;
        for (;;) { const sl = BigInt(await conn.getSlot("confirmed")); if (sl >= ready) break; say(`  waiting for the dust request to mature (slot ${ready}, now ${sl})`); await sleep(Math.min(15_000, Number(ready - sl) * 400)); }
        const f0 = BigInt((await conn.getTokenAccountBalance(fTok)).value.amount), lp = L.parsePortfolio((await acct(conn, LP))!), pred = L.pvSettlePayout(v, rc, lp);
        const sig = await sendLive("D7.dust-op9", signer, async () => { const x = await vaultIxs(true); return [...x.ixs, L.pvSettleMaturedWithdraw(PV, VA, { vault: VAULT, receipt: dust.publicKey, owner: O, vaultPortfolio: LP, percolatorProgram: P, openLegMarkets: x.markets, destToken: fTok, spotAlign: x.spotAlign })]; });
        st.dustOp9 = { sig, paid: (BigInt((await conn.getTokenAccountBalance(fTok)).value.amount) - f0).toString(), pred: pred.toString(), cap: rc.exitCapPayout.toString(), closed: !(await acct(conn, dust.publicKey)) }; save(); } }
    await invariant("D7 cancel + op 9");
    let s = await vs(); const g = s.gate, pend = s.v.totalPendingShares, req0 = s.ctx.exitRequestSlot;
    if (s.ctx.exitRequestSlot !== 0n && !st.sigs["D7.op8-lands"]) { const sig = await sendTx(conn, signer, [op8()]); st.sigs["D7.op8-lands"] = sig; save(); say(`  tx D7.op8-lands: ${sig}`); s = await vs(); }
    const t = st.sigs["D7.op8-lands"] ? await conn.getTransaction(st.sigs["D7.op8-lands"], { commitment: "confirmed", maxSupportedTransactionVersion: 0 }) : null;
    // the payout is min(live, cap) of the in-tx (cranked + refreshed) state; pred was read before it (a live-Pyth market moves): <= cap, within 0.05 %
    const pd = st.dustOp9 ? BigInt(st.dustOp9.paid) : 0n, pp = st.dustOp9 ? BigInt(st.dustOp9.pred) : 0n;
    row("D7.cancelled", pend === 0n && !!st.dustOp9 && pd > 0n && pd <= BigInt(st.dustOp9.cap) && (pd > pp ? pd - pp : pp - pd) * 2000n <= pp && st.dustOp9.closed && g.cancelCode === null && req0 > 0n && s.ctx.exitRequestSlot === 0n && s.ctx.exitUnlockSlot === 0n, `the prize request cancelled by its owner (op 6: ${st.sigs["D5.c1.prize-cancel"] ?? st.sigs["D7.prize-cancel"] ?? "-"}); the funder's MATURED $1 dust request settled by the SIGNER's op 9 (no owner signature; ${st.dustOp9?.sig}): the funder's ATA +$${U(BigInt(st.dustOp9?.paid ?? 0))} <= its exitCapPayout $${U(BigInt(st.dustOp9?.cap ?? 0))} (pvSettlePayout read before the in-tx crank + RefreshLegs: $${U(BigInt(st.dustOp9?.pred ?? 0))}), receipt ${st.dustOp9?.closed ? "closed" : "NOT closed"}: totalPendingShares ${pend}; the signer's op 8 LANDED (${st.sigs["D7.op8-lands"]}, slot ${t?.slot}, ${t?.meta?.computeUnitsConsumed} CU): ctx.exitRequestSlot ${req0} -> ${s.ctx.exitRequestSlot}, exitUnlockSlot -> ${s.ctx.exitUnlockSlot}; opening quotes live again`, { sig: st.sigs["D7.op8-lands"], cu: t?.meta?.computeUnitsConsumed }); }
  // D8 cleanup: the dust receipt out (request, lockup + delay, withdraw); pending 0
  if (!done("D8.cleanup")) {
    const rb = await acct(conn, dust.publicKey); let paid = 0n;
    if (rb && rb.readUInt32LE(0) === L.MAGIC_PVREC) {
      let rc = L.parsePvReceipt(rb);
      if (rc.pendingWithdrawShares === 0n) { await sendLive("D8.dust-request", funder, async () => { const x = await vaultIxs(true); return [...x.ixs, L.pvRequestWithdraw(PV, { ...base(dust.publicKey, x), shares: rc.shares })]; }); rc = L.parsePvReceipt((await acct(conn, dust.publicKey))!); }
      const v = L.parsePvVault((await acct(conn, VAULT))!), ready = (rc.lastDepositSlot + v.lockupSlots > rc.withdrawUnlockSlot ? rc.lastDepositSlot + v.lockupSlots : rc.withdrawUnlockSlot) + 2n;
      for (;;) { const sl = BigInt(await conn.getSlot("confirmed")); if (sl >= ready) break; say(`  waiting for the dust request (slot ${ready}, now ${sl})`); await sleep(Math.min(15_000, Number(ready - sl) * 400)); }
      const b0 = BigInt((await conn.getTokenAccountBalance(fTok)).value.amount);
      await sendLive("D8.dust-withdraw", funder, async () => { const x = await vaultIxs(true); return [...x.ixs, L.pvWithdraw(PV, VA, { ...base(dust.publicKey, x), destToken: fTok, burnShares: rc.shares, spotAlign: x.spotAlign })]; });
      paid = BigInt((await conn.getTokenAccountBalance(fTok)).value.amount) - b0;
    }
    await invariant("D8 cleanup");
    const v = L.parsePvVault((await acct(conn, VAULT))!), c = await conservation(conn, P, DEX), ctx = L.parseOracleAmmCtx((await acct(conn, CTX))!), gone = !(await acct(conn, dust.publicKey));
    row("D8.cleanup", v.totalPendingShares === 0n && ctx.exitRequestSlot === 0n && gone && c.ok, `cleanup: the dust receipt ${st.dustOp9 ? `was settled by op 9 in D7 (${st.dustOp9.sig})` : `paid $${U(paid)} (${st.sigs["D8.dust-withdraw"]})`} and is closed; totalPendingShares ${v.totalPendingShares}; ctx exitRequestSlot ${ctx.exitRequestSlot}; ${c.line}`); }
  const all = Object.entries<any>(st.rows), bad = all.filter(([, r]) => !r.ok);
  say(`R16 OP 8 CHECK: ${all.length - bad.length} rows PASS, ${bad.length} FAIL${bad.length ? `: ${bad.map(([k]) => k).join(", ")}` : ""} (state ${STATE})`);
  process.exit(bad.length ? 1 : 0);
})().catch((e) => { console.error(L.maskSecrets(`R16 OP 8 ERR ${String((e as Error)?.stack ?? e)}`).slice(0, 2000)); process.exit(1); });
