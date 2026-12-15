/** DEVNET ONLY. The two PercolatorVault fixes of percolator-lean f55ecf6, proven with REAL transactions on the migrated
 *  devnet round 11 (lean-devnet/f55ecf6/manifest-v8-devnet.json: the production keepers and liquidator running). Every
 *  refusal is SENT without preflight and its on-chain error read back; every row is also predicted by the client
 *  (pvAmmExitGate) before it is sent.
 *    (a) LIVE MARK: a DepositVault (and a RequestWithdrawVault on an ACTIVE market) priced on the mark of the last keeper
 *        tick — RefreshLegs only, no oracle update in its slot — is refused (106 oracleStale); the same with the adapter
 *        cranks at the head of the transaction (pvLiveMarkIxs) lands. WithdrawVault stays lax (RefreshLegs only).
 *    (b) VAULT AMM EXIT: ops 7 RequestVaultAmmExit / 8 CancelVaultAmmExit are permissionless and signed by a GRIEFER key
 *        (its own SOL, its own $1 in the vault): nothing pending -> 512; a dust request -> 517 (cannot start an exit);
 *        op 8 with only dust pending passes the vault (the matcher: 608 none pending); the LP prize queued in full (a real
 *        cash shortfall) -> op 8 refused 515, op 7 LANDS (the ctx's exit cooldown starts for the vault's LP), op 7 again
 *        607; before exitUnlockSlot an opening fill still quotes, after it an opening fill fails 600 while a reducing
 *        fill lands; the LP's request cancelled -> only the griefer's dust is left -> op 8 LANDS (the dust cannot keep the
 *        exit alive) and opening fills quote again. totalPendingShares == the sum of the receipts' queued shares after
 *        every vault transaction.
 *  Resumable: rows already proven are recorded in lean-devnet/f55ecf6/proof/vault-proof-state.json and skipped.
 *  Run: lean-devnet/f55ecf6/r11.sh runnew <log> scripts/_r11-vault-proof-devnet.ts   (env R9_MANIFEST, R9_KEY_DIR, SOLANA_RPC_URL) */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  assertCluster, deriveDexVault, parseMarket, parsePortfolio, parseOracleAmmCtx, parseAdapterConfig, parsePvVault, parsePvReceipt, refreshLeg, depositCollateral, withdrawCollateral, oracleAmmTradeFresh,
  pvDeposit, pvWithdraw, pvRequestWithdraw, pvCancelWithdraw, pvRequestVaultAmmExit, pvCancelVaultAmmExit, pvLiveMarkIxs, pvAmmExitGate,
  LEAN_CODE, PV_VAULT_SIZE, PV_RECEIPT_SIZE, MAGIC_PVREC, SIDE, TRADE_MODE, maskSecrets, type VaultAccounts, type Portfolio,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, sendNoPreflight, simulate, acct, readManifest, keypairFile, conservation, programCodeHash, sleep, pythCranker, customCode, errName } from "./_lean-lib.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MANI = process.env.R9_MANIFEST ?? `${REPO}/lean-devnet/f55ecf6/manifest-v8-devnet.json`, KEY_DIR = process.env.R9_KEY_DIR!;
const OUT = `${REPO}/lean-devnet/f55ecf6/proof`, STATE = `${OUT}/vault-proof-state.json`;
const mani = readManifest(MANI);
if (!String(mani.cluster).startsWith("devnet") || Number(mani.round) !== 11) throw new Error(`${MANI} is not a devnet round-11 manifest`);
const conn = makeConn(process.env.SOLANA_RPC_URL!), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const griefer = keypairFile(`${KEY_DIR}/r11-griefer.json`, true).kp, G = griefer.publicKey;
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc), AMM = new PublicKey(mani.oracleAmmMatcher);
const vi = mani.ammVault.vault, PV = new PublicKey(vi.program), VAULT = new PublicKey(vi.state), LP = new PublicKey(vi.portfolio), CTX = new PublicKey(mani.ammVault.ctx), PRIZE_RC = new PublicKey(vi.receipt);
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] }, fTok = getAssociatedTokenAddressSync(MINT, O), gTok = getAssociatedTokenAddressSync(MINT, G);
const TAKER = new PublicKey(mani.prizes.retired.userCrossRound10);   // the funder's emptied round-10 cross portfolio: the fills' taker
const SYMS = ["BTC", "ETH"] as const, MK = (s: string) => new PublicKey(mani.markets[s].market);
const EXIT = { vault: VAULT, vaultPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX };
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${maskSecrets(l)}`);
const st: any = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { rows: {} };
const save = () => { fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(STATE, JSON.stringify(st, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n"); };
const rows: { id: string; ok: boolean; text: string }[] = [];
function row(id: string, ok: boolean, text: string, extra: any = {}) { rows.push({ id, ok, text }); st.rows[id] = { ok, text, ...extra, at: new Date().toISOString() }; save(); say(`${ok ? "PASS" : "FAIL"} ${id}: ${text}`); }
const done = (id: string) => st.rows[id]?.ok === true;
const conserve = async (what: string) => { const c = await conservation(conn, P, DEX); if (!c.ok) row(`conservation.${what}`, false, c.line); return c; };

const openOf = (p: Portfolio) => p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
/** [adapter cranks (live) +] RefreshLegs of the counterparties, then of the vault's legs */
async function vaultIxs(live: boolean): Promise<{ ixs: TransactionInstruction[]; markets: PublicKey[] }> {
  const ixs: TransactionInstruction[] = [], lp = parsePortfolio((await acct(conn, LP))!), markets = openOf(lp).map((l) => l.market);
  if (live) {
    const syms = SYMS.filter((s) => markets.some((m) => m.equals(MK(s))));
    let last = 0n;
    for (const s of syms) { const r = await cranker(s).crank(); if (r.market.lastOracleSlot > last) last = r.market.lastOracleSlot; }
    for (let i = 0; i < 40 && BigInt(await conn.getSlot("confirmed")) <= last; i++) await sleep(250);   // past the slot of our own pushes: a preflight on the bank of that slot would see oracleSameSlot (126)
    ixs.push(...pvLiveMarkIxs(ADP, P, await Promise.all(syms.map(async (s) => { const cfg = new PublicKey(mani.markets[s].adapterCfg), a = parseAdapterConfig((await acct(conn, cfg))!); return { market: MK(s), adapterCfg: cfg, feed: a.feed }; }))));
  }
  for (const k of [mani.prizes?.userCross, mani.canary?.portfolio, TAKER.toBase58()].filter((x) => typeof x === "string")) { const b = await acct(conn, new PublicKey(k)); if (b) for (const l of openOf(parsePortfolio(b))) ixs.push(refreshLeg(P, { dex: DEX, market: l.market, portfolio: new PublicKey(k) })); }
  for (const m of markets) ixs.push(refreshLeg(P, { dex: DEX, market: m, portfolio: LP }));
  return { ixs, markets };
}
const crankers = new Map<string, ReturnType<typeof pythCranker>>();
const cranker = (s: string) => { let c = crankers.get(s); if (!c) { c = pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(mani.markets[s].adapterCfg), percolator: P, market: MK(s), feedId: mani.pythOracle.markets[s].feedId, symbol: s, shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "r11p", log: () => undefined }); crankers.set(s, c); } return c; };
/** send a live-mark transaction, rebuilt on 126 (a keeper cranked the same slot) */
async function sendLive(label: string, payer: Keypair, build: () => Promise<TransactionInstruction[]>, signers: Keypair[] = []): Promise<string> {
  for (let i = 0; ; i++) {
    try { const s = await sendTx(conn, payer, await build(), signers, 1_000_000); say(`  tx ${label}: ${s}`); (st.sigs ??= {})[label] = s; save(); return s; }
    catch (e) { const c = customCode(e); if (i >= 5 || (c !== 126 && c !== 106 && c !== 122)) throw e; say(`  ${label}: ${c === 126 ? "a keeper cranked the same slot (126)" : `refused ${c}`} — again`); await sleep(1200); }
  }
}
/** a refusal SENT without preflight: { sig, code } read back from the chain */
async function refused(label: string, payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[] = []) {
  await assertCluster(conn, "devnet");
  const r = await sendNoPreflight(conn, payer, ixs, signers, 1_000_000); (st.sigs ??= {})[label] = r.sig; save();
  say(`  sent ${label} without preflight: ${r.ok ? "LANDED" : `failed on chain with ${r.code ?? r.err}`} (${r.sig})`);
  return r;
}
async function vaultState() { const v = parsePvVault((await acct(conn, VAULT))!), lp = parsePortfolio((await acct(conn, LP))!), ctx = parseOracleAmmCtx((await acct(conn, CTX))!); return { v, lp, ctx, gate: pvAmmExitGate(v, lp) }; }
/** totalPendingShares == the sum of every receipt's queued shares (a scan of the vault's receipts) */
async function invariant(after: string) {
  const v = parsePvVault((await acct(conn, VAULT))!), rs = await conn.getProgramAccounts(PV, { commitment: "confirmed", filters: [{ dataSize: PV_RECEIPT_SIZE }, { memcmp: { offset: 8, bytes: VAULT.toBase58() } }] });
  const sum = rs.reduce((a, x) => { const b = Buffer.from(x.account.data); return b.readUInt32LE(0) === MAGIC_PVREC ? a + parsePvReceipt(b).pendingWithdrawShares : a; }, 0n);
  row(`invariant.${after}`, v.totalPendingShares === sum, `after ${after}: vault.totalPendingShares ${v.totalPendingShares} == sum of the queued shares of its ${rs.length} receipt(s) ${sum}`);
}
/** an OracleAmm fill of the taker; takerIsLong on BTC: the LP SELLS (its short grows = inventory-INCREASING) */
async function fill(takerIsLong: boolean, qty: bigint) {
  const m = parseMarket((await acct(conn, MK("BTC")))!), limitPrice = takerIsLong ? m.markPrice + (m.markPrice * 50n) / 10_000n : m.markPrice - (m.markPrice * 50n) / 10_000n;
  return oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: TAKER, taker: O, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MK("BTC"), mode: TRADE_MODE.NETTED, takerIsLong, maxQty: qty, limitPrice } });
}
const fresh = async () => { const m = parseMarket((await acct(conn, MK("BTC")))!); if (BigInt(await conn.getSlot("confirmed")) - m.lastOracleSlot > 20n) await cranker("BTC").crank(); };

(async () => {
  await assertCluster(conn, "devnet");
  say(`R11 VAULT PROOF on devnet: ${path.relative(REPO, MANI)}; vault ${VAULT.toBase58()} (program ${PV.toBase58()}), LP ${LP.toBase58()}, ctx ${CTX.toBase58()}; griefer ${G.toBase58()} (its own key); taker ${TAKER.toBase58()} (the funder's)`);
  { const h = await programCodeHash(conn, PV, LEAN_CODE.percolator_vault.len), vb = (await acct(conn, VAULT))!;
    row("S0.code", !!h && h.sha256 === LEAN_CODE.percolator_vault.sha256 && h.restZero && vb.length === PV_VAULT_SIZE, `percolator_vault ${PV.toBase58()} on chain sha256 ${h?.sha256.slice(0, 16)}… == the f55ecf6 pin; the vault account is ${vb.length} B`); }
  // the griefer: its own SOL and test USDC (the funder is the devnet mint's authority)
  if ((await conn.getBalance(G)) < 50_000_000) say(`  griefer SOL: ${await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: G, lamports: 150_000_000 })])}`);
  await getOrCreateAssociatedTokenAccount(conn, funder, MINT, G);
  if (BigInt((await conn.getTokenAccountBalance(gTok)).value.amount) < 2_000_000n) await mintTo(conn, funder, MINT, gTok, funder, 5_000_000n);
  const gRc = keypairFile(`${KEY_DIR}/r11-griefer-receipt.json`, true).kp, rent = await conn.getMinimumBalanceForRentExemption(PV_RECEIPT_SIZE);
  const gBase = async () => ({ vault: VAULT, receipt: gRc.publicKey, owner: G, vaultPortfolio: LP, percolatorProgram: P, openLegMarkets: (await vaultIxs(false)).markets });

  // ---------------------------------------------------------------- (a) the live mark, deposit
  if (!done("A1.stale-deposit")) {
    let r: Awaited<ReturnType<typeof refused>> | null = null, info = "";
    for (let i = 0; i < 3; i++) {
      const tk = Keypair.generate(), x = await vaultIxs(false);
      const ixs = [...x.ixs, SystemProgram.createAccount({ fromPubkey: G, newAccountPubkey: tk.publicKey, lamports: rent, space: PV_RECEIPT_SIZE, programId: PV }), pvDeposit(PV, VA, { vault: VAULT, receipt: tk.publicKey, owner: G, vaultPortfolio: LP, percolatorProgram: P, openLegMarkets: x.markets, sourceToken: gTok, amount: 1_000_000n, receiptSigner: true })];
      const sim = await simulate(conn, G, ixs);
      r = await refused(`A1.stale-deposit.${i}`, griefer, ixs, [tk]);
      const tx = await conn.getTransaction(r.sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }), slot = BigInt(tx?.slot ?? 0);
      const marks = await Promise.all(x.markets.map(async (m) => parseMarket((await acct(conn, m))!).lastOracleSlot));
      info = `simulated ${sim.name}; the transaction (RefreshLegs of every open leg, NO oracle update) landed in slot ${slot}, the markets' last oracle update before it: [${marks.map((s) => (s >= slot ? `${s} (a keeper tick in that very slot)` : `${s} = ${slot - s} slots earlier`)).join(", ")}]`;
      if (!r.ok) break;
      say(`  A1: it LANDED (${info}): a keeper's crank shared its slot — once more`);
    }
    row("A1.stale-deposit", !!r && !r.ok && r.code === 106, `(a) DepositVault $1 priced on the last keeper tick's mark: failed ON CHAIN with ${r?.code} ${r?.code === 106 ? "oracleStale" : ""} (${r?.sig}); ${info}. Round 10's vault accepted exactly this (bug check C1)`, { sig: r?.sig, code: r?.code });
  }
  if (!done("A2.live-deposit")) {
    if (!(await acct(conn, gRc.publicKey))) await sendLive("A2.live-deposit", griefer, async () => { const x = await vaultIxs(true); return [...x.ixs, SystemProgram.createAccount({ fromPubkey: G, newAccountPubkey: gRc.publicKey, lamports: rent, space: PV_RECEIPT_SIZE, programId: PV }),
      pvDeposit(PV, VA, { vault: VAULT, receipt: gRc.publicKey, owner: G, vaultPortfolio: LP, percolatorProgram: P, openLegMarkets: x.markets, sourceToken: gTok, amount: 1_000_000n, receiptSigner: true })]; }, [gRc]);
    const rc = parsePvReceipt((await acct(conn, gRc.publicKey))!);
    row("A2.live-deposit", rc.shares > 0n && rc.owner.equals(G), `(a) the same $1 DepositVault with the adapter Crank of both markets at the head of the transaction (pvLiveMarkIxs: oracle updated in its own slot, then the RefreshLegs) LANDED (${st.sigs["A2.live-deposit"]}): the griefer's receipt ${gRc.publicKey.toBase58()} holds ${rc.shares} shares`);
    await conserve("A2"); await invariant("A2 deposit");
  }
  // ---------------------------------------------------------------- (b) nothing pending: op 7 -> 512
  if (!done("B1.exit-nothing-pending")) {
    const s = await vaultState(), r = await refused("B1.op7-nothing-pending", griefer, [pvRequestVaultAmmExit(PV, EXIT)]);
    row("B1.exit-nothing-pending", s.v.totalPendingShares === 0n && s.gate.requestCode === 512 && r.code === 512, `(b) nothing queued (totalPendingShares ${s.v.totalPendingShares}): the griefer's op 7 RequestVaultAmmExit failed on chain with ${r.code} withdrawNotRequested (client: ${s.gate.requestCode}) (${r.sig})`);
  }
  // ---------------------------------------------------------------- (a) the live mark, request
  if (!done("A3.stale-request")) {
    const rc = parsePvReceipt((await acct(conn, gRc.publicKey))!), x = await vaultIxs(false);
    const r = rc.pendingWithdrawShares > 0n ? null : await refused("A3.stale-request", griefer, [...x.ixs, pvRequestWithdraw(PV, { ...(await gBase()), shares: rc.shares })]);
    if (rc.pendingWithdrawShares === 0n) await sendLive("A3.live-request", griefer, async () => { const y = await vaultIxs(true); return [...y.ixs, pvRequestWithdraw(PV, { ...(await gBase()), openLegMarkets: y.markets, shares: rc.shares })]; });
    const rc2 = parsePvReceipt((await acct(conn, gRc.publicKey))!);
    row("A3.stale-request", (r === null || (!r.ok && r.code === 106)) && rc2.pendingWithdrawShares === rc.shares, `(a) RequestWithdrawVault on the ACTIVE markets without the oracle update failed on chain with ${r?.code ?? "(sent before)"} (${r?.sig ?? "-"}); with the live mark it LANDED (${st.sigs["A3.live-request"]}): the griefer queued all ${rc2.pendingWithdrawShares} shares (exit cap $${U(rc2.exitCapPayout)}), unlock slot ${rc2.withdrawUnlockSlot}`);
    await invariant("A3 griefer request");
  }
  // the client's test fixture (tests/lean/round8-accounts.test.ts): the 304 B vault with the griefer's request queued,
  // that receipt, the LP portfolio with its inventory, the ctx — real accounts of the f55ecf6 program
  const FIX = `${REPO}/tests/lean/fixtures/devnet-r11-vault-accounts.json`;
  if (!fs.existsSync(FIX)) {
    const keys = { vault: VAULT, vaultReceipt: gRc.publicKey, vaultPortfolio: LP, ctx: CTX };
    const infos = await conn.getMultipleAccountsInfo(Object.values(keys), "confirmed"), slot = await conn.getSlot("confirmed");
    const fx = { note: "devnet round 11 (f55ecf6 PercolatorVault, 304 B) after the r11 migration rehearsal: written by scripts/_r11-vault-proof-devnet.ts with the griefer's request queued", slot,
      keys: Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, v.toBase58()])),
      ids: { percolatorVault: PV.toBase58(), percolator: P.toBase58(), oracleAmmMatcher: AMM.toBase58(), vaultAuthority: vi.authority, vaultLockupSlots: String(vi.lockupSlots), vaultWithdrawDelaySlots: String(vi.withdrawDelaySlots), owner: G.toBase58() },
      accounts: Object.fromEntries(Object.keys(keys).map((k, i) => [k, { owner: infos[i]!.owner.toBase58(), lamports: infos[i]!.lamports, data: Buffer.from(infos[i]!.data).toString("base64") }])) };
    fs.writeFileSync(FIX, JSON.stringify(fx, null, 1) + "\n"); say(`  fixture written: ${path.relative(REPO, FIX)} @slot ${slot}`);
  }
  // ---------------------------------------------------------------- (b) dust pending: op 7 -> 517, op 8 not blocked (608)
  if (!done("B2.exit-dust")) {
    const s = await vaultState(), r7 = await refused("B2.op7-dust", griefer, [pvRequestVaultAmmExit(PV, EXIT)]), r8 = await refused("B2.op8-dust", griefer, [pvCancelVaultAmmExit(PV, EXIT)]);
    row("B2.exit-dust", s.gate.requestCode === 517 && r7.code === 517 && s.gate.cancelCodePre181 === null && r8.code === 608 && s.ctx.exitRequestSlot === 0n,
      `(b) only the griefer's dust queued (${s.gate.why}): op 7 failed on chain with ${r7.code} insufficientLiquidity (client ${s.gate.requestCode}; ${r7.sig}) — a dust request cannot start an exit; op 8 passed the vault's gate (client: ${s.gate.cancelCodePre181 ?? "pass"}) and the matcher answered ${r8.code} exitNotPending (${r8.sig}) — the dust does not block a cancel`);
  }
  // ---------------------------------------------------------------- (b) a REAL shortfall: the LP prize queued in full
  if (!done("B3.shortfall")) {
    const rc = parsePvReceipt((await acct(conn, PRIZE_RC))!);
    if (rc.pendingWithdrawShares === 0n) await sendLive("B3.prize-request-all", funder, async () => { const y = await vaultIxs(true); return [...y.ixs, pvRequestWithdraw(PV, { vault: VAULT, receipt: PRIZE_RC, owner: O, vaultPortfolio: LP, percolatorProgram: P, openLegMarkets: y.markets, shares: rc.shares })]; });
    await invariant("B3 prize request");
    const s = await vaultState(), r8 = await refused("B3.op8-shortfall", griefer, [pvCancelVaultAmmExit(PV, EXIT)]);
    row("B3.shortfall", s.gate.shortfall && s.gate.cancelCodePre181 === 515 && r8.code === 515, `(b) the LP prize receipt queued ALL its ${rc.shares} shares (${st.sigs["B3.prize-request-all"] ?? "earlier"}): ${s.gate.why}; the griefer's op 8 CancelVaultAmmExit failed on chain with ${r8.code} withdrawAlreadyPending (client ${s.gate.cancelCodePre181}; ${r8.sig}) — nobody can cancel while the queue is short of cash`);
  }
  if (!done("B4.exit-started")) {
    let s = await vaultState();
    if (s.ctx.exitRequestSlot === 0n) { const sig = await sendTx(conn, griefer, [pvRequestVaultAmmExit(PV, EXIT)]); (st.sigs ??= {})["B4.op7-lands"] = sig; save(); say(`  tx B4.op7-lands: ${sig}`); s = await vaultState(); }
    const again = await refused("B4.op7-again", griefer, [pvRequestVaultAmmExit(PV, EXIT)]);
    st.exit = { requestSlot: s.ctx.exitRequestSlot, unlockSlot: s.ctx.exitUnlockSlot }; save();
    row("B4.exit-started", s.ctx.exitRequestSlot > 0n && s.ctx.exitUnlockSlot === s.ctx.exitRequestSlot + s.ctx.cooldownSlots && again.code === 607,
      `(b) the GRIEFER (no stake in the LP prize, no signature of the vault) sent op 7 and it LANDED (${st.sigs["B4.op7-lands"]}): the vault's PDA signed the matcher's RequestAmmExit — ctx.exitRequestSlot ${s.ctx.exitRequestSlot}, exitUnlockSlot ${s.ctx.exitUnlockSlot} (= + cooldown ${s.ctx.cooldownSlots}); op 7 again failed on chain with ${again.code} (exit already pending; ${again.sig})`);
  }
  // ---------------------------------------------------------------- (b) quotes: live until exitUnlockSlot, then reducing only
  if (!done("B5.cooldown")) {
    const unlock = BigInt(st.exit.unlockSlot), tp = parsePortfolio((await acct(conn, TAKER))!);
    if (tp.capital < 20_000_000n) say(`  taker collateral: ${await sendTx(conn, funder, [depositCollateral(P, VA, { portfolio: TAKER, depositor: O, sourceToken: fTok, amount: 20_000_000n - tp.capital })])}`);
    const q = 100n;   // 100 BTC units (~$5)
    let pre = "(the cooldown had passed already)";
    if (BigInt(await conn.getSlot("confirmed")) < unlock) { await fresh(); const sim = await simulate(conn, O, await fill(true, q)); pre = `before exitUnlockSlot an inventory-INCREASING fill simulated ${sim.name} (quotes stay live during the cooldown)`; }
    for (;;) { const sl = BigInt(await conn.getSlot("confirmed")); if (sl >= unlock + 2n) break; say(`  waiting for exitUnlockSlot ${unlock} (now ${sl})`); await sleep(Math.min(15_000, Number(unlock + 2n - sl) * 400)); }
    await fresh();
    const open = await refused("B5.open-after-unlock", funder, await fill(true, q));
    await fresh();
    const red = await sendTx(conn, funder, await fill(false, q)); (st.sigs ??= {})["B5.reduce-after-unlock"] = red; save();
    const held = openOf(parsePortfolio((await acct(conn, TAKER))!)).find((l) => l.market.equals(MK("BTC")));
    row("B5.cooldown", open.code === 600 && !!held && held.side === SIDE.SHORT, `(b) ${pre}; after exitUnlockSlot ${unlock}: the taker's BUY of ${q} BTC units (the LP's short would grow) failed on chain with ${open.code} paused (${open.sig}); the taker's SELL of ${q} (the LP's short shrinks) LANDED (${red}): reducing quotes never stop — the taker is now ${held ? `${held.sideName} ${held.rawBasis}` : "flat"}`);
    await conserve("B5");
  }
  // ---------------------------------------------------------------- (b) the LP's request cancelled: the dust cannot keep the exit alive
  if (!done("B6.exit-cancelled")) {
    const rc = parsePvReceipt((await acct(conn, PRIZE_RC))!);
    if (rc.pendingWithdrawShares > 0n) { const s = await sendTx(conn, funder, [pvCancelWithdraw(PV, { vault: VAULT, receipt: PRIZE_RC, owner: O })]); (st.sigs ??= {})["B6.prize-cancel"] = s; save(); say(`  tx B6.prize-cancel: ${s}`); }
    await invariant("B6 prize cancel");
    let s = await vaultState();
    const pend = s.v.totalPendingShares, gate = s.gate;
    if (s.ctx.exitRequestSlot !== 0n) { const sig = await sendTx(conn, griefer, [pvCancelVaultAmmExit(PV, EXIT)]); (st.sigs ??= {})["B6.op8-lands"] = sig; save(); say(`  tx B6.op8-lands: ${sig}`); s = await vaultState(); }
    await fresh();
    const sim = await simulate(conn, O, await fill(true, 100n));
    row("B6.exit-cancelled", pend > 0n && gate.cancelCodePre181 === null && s.ctx.exitRequestSlot === 0n && s.ctx.exitUnlockSlot === 0n && sim.ok,
      `(b) the LP prize's request cancelled (${st.sigs["B6.prize-cancel"]}): ${pend} dust shares of the griefer stay queued (${gate.why}); the griefer's op 8 LANDED (${st.sigs["B6.op8-lands"]}): ctx.exitRequestSlot ${s.ctx.exitRequestSlot}, exitUnlockSlot ${s.ctx.exitUnlockSlot} — the dust could not keep the exit alive; an inventory-INCREASING fill simulates ${sim.name} again`);
  }
  // ---------------------------------------------------------------- cleanup: the taker flat and out; the griefer's $1 out through the LAX WithdrawVault
  if (!done("C1.cleanup")) {
    const held = openOf(parsePortfolio((await acct(conn, TAKER))!)).find((l) => l.market.equals(MK("BTC")));
    if (held) { await fresh(); say(`  tx C1.taker-close: ${await sendTx(conn, funder, await fill(held.side === SIDE.SHORT, held.rawBasis))}`); }
    const tp = parsePortfolio((await acct(conn, TAKER))!);
    if (!openOf(tp).length && tp.capital > 0n) say(`  tx C1.taker-out: ${await sendTx(conn, funder, [withdrawCollateral(P, VA, { portfolio: TAKER, owner: O, destToken: fTok, amount: tp.capital })])}`);
    const rb = await acct(conn, gRc.publicKey); let paid = 0n, sigW = "-";
    if (rb && rb.readUInt32LE(0) === MAGIC_PVREC) {
      const rc = parsePvReceipt(rb), v = parsePvVault((await acct(conn, VAULT))!), ready = (rc.lastDepositSlot + v.lockupSlots > rc.withdrawUnlockSlot ? rc.lastDepositSlot + v.lockupSlots : rc.withdrawUnlockSlot) + 2n;
      for (;;) { const sl = BigInt(await conn.getSlot("confirmed")); if (sl >= ready) break; say(`  waiting for the griefer's request (slot ${ready}, now ${sl})`); await sleep(Math.min(15_000, Number(ready - sl) * 400)); }
      const b0 = BigInt((await conn.getTokenAccountBalance(gTok)).value.amount), x = await vaultIxs(false);
      sigW = await sendTx(conn, griefer, [...x.ixs, pvWithdraw(PV, VA, { vault: VAULT, receipt: gRc.publicKey, owner: G, vaultPortfolio: LP, percolatorProgram: P, openLegMarkets: x.markets, destToken: gTok, burnShares: rc.shares })], [], 1_000_000);
      paid = BigInt((await conn.getTokenAccountBalance(gTok)).value.amount) - b0;
    }
    await invariant("C1 griefer withdraw");
    const v = parsePvVault((await acct(conn, VAULT))!), c = await conserve("C1");
    row("C1.cleanup", v.totalPendingShares === 0n && !openOf(parsePortfolio((await acct(conn, TAKER))!)).length && c.ok, `cleanup: the taker is flat and emptied; the griefer's queued shares paid $${U(paid)} by a WithdrawVault with RefreshLegs only (the LAX rule: no oracle update needed to leave; ${sigW}); totalPendingShares ${v.totalPendingShares}; ${c.line}`);
  }
  const all = Object.entries<any>(st.rows), bad = all.filter(([, r]) => !r.ok);
  say(`R11 VAULT PROOF: ${all.length - bad.length} rows PASS, ${bad.length} FAIL${bad.length ? `: ${bad.map(([k]) => k).join(", ")}` : ""} (state ${path.relative(REPO, STATE)})`);
  process.exit(bad.length ? 1 : 0);
})().catch((e) => { console.error(maskSecrets(`R11 VAULT PROOF ERR ${String((e as Error)?.stack ?? e)}`).slice(0, 2000)); process.exit(1); });
