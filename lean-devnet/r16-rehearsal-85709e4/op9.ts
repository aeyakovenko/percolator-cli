/** DEVNET ONLY. percolator-lean #194 on DEPLOYED bytes: PercolatorVault op 9 SettleMaturedWithdrawVault (85709e4, round 16)
 *  and, as the CONTROL, the round-15 vault bytes (a5dd64b vault = frozen-a653dcf, no op 9). Each run is on a FRESH bed of
 *  its own (r16.sh op9bed new|ctl: scripts/_ub-deploy.ts = full deployment, mock-Pyth feeds, the cross as the vault's
 *  inventory; vault lockup 60, request delay 150, ctx cooldown 150 slots); nothing of the migration rehearsal is touched.
 *  Actors (fresh keys under OP9_KEYS, each signs for itself; the funder only hands out SOL and bed USDC):
 *    alice (big LP), bob (dust LP: receipt b1 queues ONE share and never acts again; receipt b2 a whole $1 receipt), carol
 *    (twin receipts for the payout cap), dave (a matured LP request for the #189 bundle), mallory (the bundle's depositor),
 *    keeper (SOL only, an EMPTY USDC ATA: runs every op 7 / 8 / 9), taker (a portfolio for the risk-increasing quote).
 *  Every refusal is SENT without preflight and read back from the chain (code, failing ix index; ix#0 = compute budget).
 *  Rows (new bed):
 *    D0       vault code == the 85709e4 pin (ctl: == the round-15 vault 593c60c7)
 *    B1..B3   (b) op 9 during the lockup -> 501; after the lockup before the request's unlock -> 514; on a receipt with no
 *             request -> 512
 *    C1..C4   (c) payout cap: twin receipts (same shares, requested in ONE tx = the same cap); per pair a same-state
 *             simulation of op 9 vs op 3 on twin A (payouts from the returned token accounts), then ONE tx with op 9 on one twin
 *             and op 3 on the other (both orders); C1/C2 after a NAV RISE (the cap binds), C3/C4 after a NAV FALL (live binds)
 *    D5       (d) #189 with op 9: [live mark + DepositVault (mallory) + op 9 of dave's MATURED request + op 8] fired slot by slot
 *             around exitUnlockSlot while alice's request (made in the SAME tx as op 7: same unlock) is still queued: every shot
 *             that reaches op 8 fails 515 there (op 9 before it passed); never lands
 *    B4..B8   (b) on dave's matured receipt: paid to the keeper's ATA -> 111; owner account = the keeper -> 111; a dave-owned
 *             account of ANOTHER mint -> 112; [op 9, op 9] in one tx -> the 2nd fails (closed receipt), nothing paid; op 9
 *             LANDS (dave paid exactly min(live, cap) on his ATA, receipt closed, rent to dave); op 9 again -> refused, no 2nd pay
 *    B9       bob's whole $1 receipt b2 settled by the keeper: bob's ATA + exactly the prediction, the receipt's rent to BOB's wallet
 *    A1..A5   (a) the #194 repro: the cross unwound against the reduce-only AMM, alice paid by her op 3 -> ONLY bob's 1 share
 *             queued: op 8 515, an inventory-increasing quote 600; keeper op 9 on bob's b1 -> bob's ATA + exactly the capped
 *             payout, totalPendingShares 0, op 8 LANDS, the same quote LANDS; op 9 on b1 again -> 512
 *    E1       (e) the keeper: USDC ATA unchanged (0), SOL changed by exactly the fees of the keeper-paid transactions
 *  Control bed (round-15 vault bytes): D0, A-rows: op 9 -> 123 invalidInstruction (unknown op) before and after the
 *  unwind; alice paid; op 8 515 and the quote 600 while bob's share is queued — again after more slots ("forever": bob never
 *  acts); only bob's own op 6 clears it -> op 8 lands, the quote lands.
 *  Env: OP9_MANIFEST, OP9_LABEL (new|ctl), OP9_KEYS, OP9_STATE, SOLANA_RPC_URL. Resumable (rows + sigs in the state file). */
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { createAccount, createMint, getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, keypairFile, conservation, programCodeHash, sleep, customCode } from "../../scripts/_lean-lib.js";
import { clusterClock, mockPythWrite, readMockFeed } from "../../scripts/_r9-liq9-mock.js";

const MANI = process.env.OP9_MANIFEST!, LABEL = process.env.OP9_LABEL!, KEY_DIR = process.env.OP9_KEYS!, STATE = process.env.OP9_STATE!;
const NEW = LABEL === "new";
if (!["new", "ctl"].includes(LABEL)) throw new Error("OP9_LABEL new|ctl");
const mani = readManifest(MANI);
if (!String(mani.cluster).startsWith("devnet")) throw new Error(`${MANI} is not a devnet manifest`);
const conn = makeConn(process.env.SOLANA_RPC_URL!), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const kp = (n: string) => keypairFile(`${KEY_DIR}/op9-${n}.json`, true).kp;
const alice = kp("alice"), bob = kp("bob"), carol = kp("carol"), dave = kp("dave"), mallory = kp("mallory"), keeper = kp("keeper"), taker = kp("taker");
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc), AMM = new PublicKey(mani.oracleAmmMatcher);
const vi = mani.ammVault.vault, PV = new PublicKey(vi.program), VAULT = new PublicKey(vi.state), LP = new PublicKey(vi.portfolio), CTX = new PublicKey(mani.ammVault.ctx), CROSS = new PublicKey(mani.prizes.userCross), PRIZE_RC = new PublicKey(vi.receipt);
const VA: L.VaultAccounts = { dex: DEX, mint: MINT, vault: L.deriveDexVault(P, DEX)[0] };
const ata = (k: PublicKey) => getAssociatedTokenAddressSync(MINT, k);
const EXIT = { vault: VAULT, vaultPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX };
const SYMS = Object.keys(mani.markets);
const MK = (s: string) => new PublicKey(mani.markets[s].market);
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${L.maskSecrets(l)}`);
const j = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));
const st: any = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { rows: {}, sigs: {}, keeperSigs: [] };
st.keeperSigs ??= [];
const save = () => fs.writeFileSync(STATE, JSON.stringify(j(st), null, 2) + "\n");
function row(id: string, ok: boolean, text: string, extra: any = {}) { st.rows[id] = j({ ok, text, ...extra, at: new Date().toISOString() }); save(); say(`${ok ? "PASS" : "FAIL"} ${id}: ${text}`); }
const done = (id: string) => st.rows[id] !== undefined;
const open = (p: L.Portfolio) => p.legs.filter((l) => l.side !== L.SIDE.FLAT && l.rawBasis > 0n);
const tok = async (k: PublicKey) => { const b = await acct(conn, k); return b && b.length >= 72 ? b.readBigUInt64LE(64) : 0n; };
const sol = async (k: PublicKey) => BigInt(await conn.getBalance(k, "confirmed"));
const slotNow = async () => BigInt(await conn.getSlot("confirmed"));
async function waitSlot(target: bigint, what: string) { for (;;) { const s = await slotNow(); if (s >= target) return s; say(`  waiting for ${what} (slot ${target}, now ${s})`); await sleep(Math.min(15_000, Math.max(400, Number(target - s) * 400))); } }

// ------------------------------------------------------------------ the oracle (mock Pyth: our own writes) and the live mark
const cfgOf = async (s: string) => { const cfg = new PublicKey(mani.markets[s].adapterCfg); return { cfg, feed: L.parseAdapterConfig((await acct(conn, cfg))!).feed }; };
/** [mock feed write at `price` (default: the market's mark, so mark == feed after the crank), adapter crank] */
async function pushIxs(s: string, price?: bigint) {
  const { cfg, feed } = await cfgOf(s), m = L.parseMarket((await acct(conn, MK(s)))!), c = await clusterClock(conn);
  return [mockPythWrite({ feed, authority: O, feedId: L.PYTH_FEED_IDS[s], priceE6: price ?? m.markPrice, publishTime: c.unixTs, postedSlot: c.slot }), L.adapterCrank(ADP, { cfg, market: MK(s), feed, percolator: P })];
}
/** move a market's mark (and feed) by `bps` from where it is, in steps of 4 bps (maxMove 5), one crank per transaction */
async function moveBy(s: string, bps: number) {
  const m0 = L.parseMarket((await acct(conn, MK(s)))!), goal = (m0.markPrice * BigInt(10_000 + bps)) / 10_000n;
  for (let i = 0; i < 400; i++) {
    const m = L.parseMarket((await acct(conn, MK(s)))!).markPrice; if (m === goal) break;
    const step = (m * 4n) / 10_000n || 1n, next = goal > m ? (m + step > goal ? goal : m + step) : (m - step < goal ? goal : m - step);
    try { await sendTx(conn, funder, await pushIxs(s, next)); await sleep(450); } catch (e) { say(`  move ${s}: ${String(e).replace(/\s+/g, " ").slice(0, 160)}`); await sleep(800); }
  }
  const m1 = L.parseMarket((await acct(conn, MK(s)))!).markPrice;
  say(`  ${s} mark $${U(m0.markPrice)} -> $${U(m1)} (${bps} bps asked)`); return { from: m0.markPrice, to: m1 };
}
/** the vault op's prefix: push + crank of every market (live mark, mark == feed), RefreshLeg of the counterparties (cross,
 *  taker) then of the LP; spotAlign for the LP's open legs */
async function liveIxs() {
  // the mock feeds are written in a transaction of their own (= the marks: mark == feed after the crank; 2 x 133 B of feed
  // bytes do not fit next to a vault op), the adapter cranks go into the vault op's transaction (its own slot), as with
  // the real Pyth push + crank of production
  { const c = await clusterClock(conn), w: TransactionInstruction[] = [];
    for (const s of SYMS) { const { feed } = await cfgOf(s), m = L.parseMarket((await acct(conn, MK(s)))!); w.push(mockPythWrite({ feed, authority: O, feedId: L.PYTH_FEED_IDS[s], priceE6: m.markPrice, publishTime: c.unixTs, postedSlot: c.slot })); }
    await sendTx(conn, funder, w); }
  const ixs: TransactionInstruction[] = [];
  const lp = L.parsePortfolio((await acct(conn, LP))!), markets = open(lp).map((l) => l.market), onLp = (m: PublicKey) => markets.some((x) => x.equals(m));
  for (const s of SYMS) if (onLp(MK(s))) { const { cfg, feed } = await cfgOf(s); ixs.push(L.adapterCrank(ADP, { cfg, market: MK(s), feed, percolator: P })); }
  for (const k of [CROSS, takerPfl()]) { const b = await acct(conn, k); if (b) for (const l of open(L.parsePortfolio(b))) if (onLp(l.market)) ixs.push(L.refreshLeg(P, { dex: DEX, market: l.market, portfolio: k })); }
  for (const m of markets) ixs.push(L.refreshLeg(P, { dex: DEX, market: m, portfolio: LP }));
  let spotAlign: { ammCtx: PublicKey; feeds: PublicKey[] } | undefined;
  if (markets.length) { const ctx = L.parseOracleAmmCtx((await acct(conn, CTX))!), feeds: PublicKey[] = [];
    for (const m of markets) { const id = L.parseMarket((await acct(conn, m))!).marketId; feeds.push(ctx.slots.find((x) => x.marketId === id)!.feedAccount); }
    spotAlign = { ammCtx: CTX, feeds }; }
  return { ixs, markets, spotAlign };
}
const base = (rc: PublicKey, owner: PublicKey, x: { markets: PublicKey[] }) => ({ vault: VAULT, receipt: rc, owner, vaultPortfolio: LP, percolatorProgram: P, openLegMarkets: x.markets });
const op9 = (rc: PublicKey, owner: PublicKey, dest: PublicKey, x: Awaited<ReturnType<typeof liveIxs>>) => L.pvSettleMaturedWithdraw(PV, VA, { ...base(rc, owner, x), destToken: dest, spotAlign: x.spotAlign });
const op3 = (rc: PublicKey, owner: PublicKey, dest: PublicKey, burn: bigint, x: Awaited<ReturnType<typeof liveIxs>>) => L.pvWithdraw(PV, VA, { ...base(rc, owner, x), destToken: dest, burnShares: burn, spotAlign: x.spotAlign });
const op7 = () => L.pvRequestVaultAmmExit(PV, EXIT), op8 = () => L.pvCancelVaultAmmExit(PV, EXIT);

// ------------------------------------------------------------------ sending
/** the funder co-signs a transaction only for the mock-Pyth feed writes (it is the mock feed's authority; it never signs
 *  for a vault receipt / portfolio of anybody else) */
const coSign = (ixs: TransactionInstruction[], signers: Keypair[]) => (ixs.some((ix) => ix.keys.some((k) => k.isSigner && k.pubkey.equals(O))) && !signers.some((x) => x.publicKey.equals(O)) ? [...signers, funder] : signers);
const LIVE_RETRY = new Set([126, 106, 122, 509, 300, 301]);
async function sendLive(label: string, payer: Keypair, build: () => Promise<TransactionInstruction[]>, signers: Keypair[] = []): Promise<string> {
  if (st.sigs[label]) return st.sigs[label];
  for (let i = 0; ; i++) {
    try { const ixs = await build(), s = await sendTx(conn, payer, ixs, coSign(ixs, signers), 1_000_000); st.sigs[label] = s; if (payer === keeper) st.keeperSigs.push(s); save(); say(`  tx ${label}: ${s}`); return s; }
    catch (e) { const c = customCode(e); if (i >= 7 || c === null || !LIVE_RETRY.has(c)) throw e; say(`  ${label}: refused ${c} (live-mark race) — again`); await sleep(1500); }
  }
}
interface Landed { sig: string; ok: boolean; code: number | null; ix: number | null; slot: bigint; cu: number | null; err: string | null; fee: number }
const RAW = new Map<string, Buffer>();
async function fire(payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[] = [], blockhash?: string): Promise<string> {
  const bh = blockhash ?? (await conn.getLatestBlockhash("confirmed")).blockhash;
  const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: bh }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs);
  const uniq = new Map<string, Keypair>([[payer.publicKey.toBase58(), payer]]); for (const s of coSign(ixs, signers)) uniq.set(s.publicKey.toBase58(), s);
  tx.sign(...uniq.values());
  const raw = tx.serialize(), sig = await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 });
  RAW.set(sig, raw); if (payer === keeper) { st.keeperSigs.push(sig); save(); } return sig;
}
async function landed(sig: string, rebroadcast = true): Promise<Landed | null> {
  for (let i = 0; i < 90; i++) {
    const s0 = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: i > 5 }).catch(() => null))?.value[0];
    const seen = !!s0 && (s0.confirmationStatus === "confirmed" || s0.confirmationStatus === "finalized");
    if (!seen) { const raw = RAW.get(sig); if (rebroadcast && raw && i < 60 && i % 2 === 0) await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => null); await sleep(1000); continue; }
    const t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
    if (t) { const e: any = t.meta?.err ?? null, ie = e?.InstructionError;
      return { sig, ok: !e, code: ie && typeof ie[1] === "object" && "Custom" in ie[1] ? ie[1].Custom : null, ix: ie ? ie[0] : null, slot: BigInt(t.slot), cu: t.meta?.computeUnitsConsumed ?? null, err: e ? JSON.stringify(e) : null, fee: t.meta?.fee ?? 0 }; }
    await sleep(1000);
  }
  return null;
}
/** SENT without preflight; the result read back from the chain */
async function sendRaw(label: string, payer: Keypair, build: () => Promise<TransactionInstruction[]>, signers: Keypair[] = []): Promise<Landed> {
  await L.assertCluster(conn, "devnet");
  let r: Landed | null = null;
  for (let i = 0; i < 4 && !r; i++) { r = await landed(await fire(payer, await build(), signers)); if (!r) say(`  ${label}: dropped (never landed) — sent again`); }
  if (!r) throw new Error(`${label}: four sends never landed`);
  st.sigs[label] = r.sig; save();
  say(`  sent ${label} without preflight: ${r.ok ? "LANDED" : `failed on chain with ${r.code ?? r.err} at ix#${r.ix}`} in slot ${r.slot} (${r.sig})`);
  return r;
}
/** the same, retried while the failure is only the live-mark race (a stale push / crank in the slot) */
async function sendRawLive(label: string, payer: Keypair, build: () => Promise<TransactionInstruction[]>, signers: Keypair[] = []): Promise<Landed> {
  let r = await sendRaw(label, payer, build, signers);
  for (let i = 0; i < 5 && !r.ok && r.code !== null && LIVE_RETRY.has(r.code); i++) { await sleep(1200); r = await sendRaw(`${label}.retry${i + 1}`, payer, build, signers); }
  return r;
}
/** the vault + LP as they are AFTER the live-mark prefix (adapter cranks + RefreshLegs: losses settled, the LP's gains
 *  realised) — simulated, nothing sent */
async function simPostRefresh(x: Awaited<ReturnType<typeof liveIxs>>) {
  const tx = new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...x.ixs);
  const r: any = (await conn.simulateTransaction(tx, undefined, [VAULT, LP])).value;
  if (r.err || !r.accounts?.[0] || !r.accounts?.[1]) throw new Error(`simPostRefresh: ${JSON.stringify(r.err)}`);
  return { v: L.parsePvVault(Buffer.from(r.accounts[0].data[0], "base64")), lp: L.parsePortfolio(Buffer.from(r.accounts[1].data[0], "base64")) };
}
/** simulate with the post-state of `watch` token accounts */
async function simTok(payer: PublicKey, ixs: TransactionInstruction[], watch: PublicKey[]) {
  const tx = new Transaction({ feePayer: payer, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs);
  const r: any = (await conn.simulateTransaction(tx, undefined, watch)).value;
  const after = (r.accounts ?? []).map((a: any) => (a ? Buffer.from(a.data[0], "base64").readBigUInt64LE(64) : null));
  const ie = r.err?.InstructionError;
  return { ok: !r.err, code: ie && typeof ie[1] === "object" && "Custom" in ie[1] ? ie[1].Custom : null, err: r.err ? JSON.stringify(r.err) : null, after, slot: BigInt(r.context?.slot ?? 0) };
}

// ------------------------------------------------------------------ state readers
const takerPfl = () => kp("taker-portfolio").publicKey;
const rcKey = (n: string) => kp(`rc-${n}`).publicKey;
async function rc(n: string) { const b = await acct(conn, rcKey(n)); return b && b.readUInt32LE(0) === L.MAGIC_PVREC ? L.parsePvReceipt(b) : null; }
async function vs() { const v = L.parsePvVault((await acct(conn, VAULT))!), lp = L.parsePortfolio((await acct(conn, LP))!), ctx = L.parseOracleAmmCtx((await acct(conn, CTX))!); return { v, lp, ctx, gate: L.pvAmmExitGate(v, lp) }; }
async function invariant(after: string) {
  const v = L.parsePvVault((await acct(conn, VAULT))!), rs = await conn.getProgramAccounts(PV, { commitment: "confirmed", filters: [{ dataSize: L.PV_RECEIPT_SIZE }, { memcmp: { offset: 8, bytes: VAULT.toBase58() } }] });
  const live = rs.filter((x) => Buffer.from(x.account.data).readUInt32LE(0) === L.MAGIC_PVREC).map((x) => L.parsePvReceipt(Buffer.from(x.account.data)));
  const sum = live.reduce((a, x) => a + x.pendingWithdrawShares, 0n), c = await conservation(conn, P, DEX);
  const ok = v.totalPendingShares === sum && c.ok;
  st.inv = { ...(st.inv ?? {}), [after]: ok }; save();
  say(`  invariant after ${after}: totalPendingShares ${v.totalPendingShares} == sum ${sum} over ${live.length} receipts; ${c.line} -> ${ok ? "OK" : "BROKEN"}`);
  if (!ok) row(`INV.${after}`, false, `invariant broken after ${after}: pending ${v.totalPendingShares} vs ${sum}; ${c.line}`);
  return ok;
}

// ------------------------------------------------------------------ actors
async function setup() {
  if (st.setup) return;
  const rent = await conn.getMinimumBalanceForRentExemption(L.PV_RECEIPT_SIZE);
  for (const [k, lam] of [[alice, 0.3], [bob, 0.1], [carol, 0.4], [dave, 0.1], [mallory, 0.3], [keeper, 0.2], [taker, 0.2]] as const)
    if ((await conn.getBalance(k.publicKey)) < lam * 5e8) say(`  SOL -> ${k.publicKey.toBase58().slice(0, 8)}: ${await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: k.publicKey, lamports: Math.round(lam * 1e9) })])}`);
  for (const k of [alice, bob, carol, dave, mallory, keeper, taker]) await getOrCreateAssociatedTokenAccount(conn, funder, MINT, k.publicKey);
  const USD = (x: number) => BigInt(Math.round(x * 1e6));
  for (const [k, amt] of [[alice, 2000], [bob, 2], [carol, 40], [dave, 5], [mallory, 4000], [taker, 100]] as const) if ((await tok(ata(k.publicKey))) < USD(amt)) await mintTo(conn, funder, MINT, ata(k.publicKey), funder, USD(amt));
  // bob's account of ANOTHER mint (the wrong-mint refusal) and carol's second account of the bed mint (twin payouts apart)
  if (!st.otherMint) { const m2 = await createMint(conn, funder, O, null, 6); st.otherMint = m2.toBase58(); save(); }
  if (!st.daveOther) { const a = await getOrCreateAssociatedTokenAccount(conn, funder, new PublicKey(st.otherMint), dave.publicKey); st.daveOther = a.address.toBase58(); save(); }
  if (!st.carol2) { const a = await createAccount(conn, funder, MINT, carol.publicKey, kp("carol-second-tok")); st.carol2 = a.toBase58(); save(); }
  // the taker's portfolio (collateral for the risk-increasing quote of A-rows)
  if (!(await acct(conn, takerPfl()))) await sendTx(conn, taker, [SystemProgram.createAccount({ fromPubkey: taker.publicKey, newAccountPubkey: takerPfl(), lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
    L.initPortfolio(P, { dex: DEX, portfolio: takerPfl(), owner: taker.publicKey }), L.depositCollateral(P, VA, { portfolio: takerPfl(), depositor: taker.publicKey, sourceToken: ata(taker.publicKey), amount: USD(50) })], [kp("taker-portfolio")]);
  st.setup = { at: new Date().toISOString(), rent }; save();
}
async function deposit(n: string, who: Keypair, usd: number) {
  if ((await rc(n)) || st.sigs[`deposit.${n}`]) return;
  if ((await conn.getBalance(who.publicKey)) < 30_000_000) await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: who.publicKey, lamports: 100_000_000 })]);
  await getOrCreateAssociatedTokenAccount(conn, funder, MINT, who.publicKey);
  { const need = BigInt(Math.round(usd * 1e6)); if ((await tok(ata(who.publicKey))) < need) await mintTo(conn, funder, MINT, ata(who.publicKey), funder, need * 2n); }
  const k = kp(`rc-${n}`), rent = await conn.getMinimumBalanceForRentExemption(L.PV_RECEIPT_SIZE);
  await sendLive(`deposit.${n}`, who, async () => { const x = await liveIxs(); return [...x.ixs, SystemProgram.createAccount({ fromPubkey: who.publicKey, newAccountPubkey: k.publicKey, lamports: rent, space: L.PV_RECEIPT_SIZE, programId: PV }),
    L.pvDeposit(PV, VA, { ...base(k.publicKey, who.publicKey, x), sourceToken: ata(who.publicKey), amount: BigInt(Math.round(usd * 1e6)), receiptSigner: true, spotAlign: x.spotAlign })]; }, [k]);
}
async function request(label: string, who: Keypair, reqs: [string, bigint][]) {
  await sendLive(label, who, async () => { const x = await liveIxs(); return [...x.ixs, ...reqs.map(([n, sh]) => L.pvRequestWithdraw(PV, { ...base(rcKey(n), who.publicKey, x), shares: sh }))]; });
}
/** a small opening quote: the taker buys `usd` of BTC from the AMM (the AMM's short grows: inventory-increasing) */
async function quoteIxs(usd: bigint) {
  const s = SYMS[0], m = L.parseMarket((await acct(conn, MK(s)))!), qty = (usd * 1_000_000n) / m.markPrice || 1n;
  const t = await L.oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: takerPfl(), taker: taker.publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MK(s), mode: L.TRADE_MODE.NETTED, takerIsLong: true, maxQty: qty, limitPrice: m.markPrice + (m.markPrice * 50n) / 10_000n } });
  return [...(await pushIxs(s)), ...t];
}

(async () => {
  await L.assertCluster(conn, "devnet");
  const k0 = { sol: await sol(keeper.publicKey), tok: await tok(ata(keeper.publicKey)) };
  st.keeper0 ??= j(k0); save();
  say(`#194 OP 9 CHECK (${LABEL}) on devnet: ${MANI}; vault ${VAULT.toBase58()} (program ${PV.toBase58()}), LP ${LP.toBase58()}, ctx ${CTX.toBase58()}; keeper ${keeper.publicKey.toBase58()} (SOL only, empty USDC ATA)`);
  if (!done("D0.code")) { const h = await programCodeHash(conn, PV, NEW ? L.LEAN_CODE.percolator_vault.len : 63_288), want = NEW ? L.LEAN_CODE.percolator_vault.sha256 : "593c60c71659f3d562efa83f6765a81bb02de784a616705c823cc99bdb4d1066";
    const c = L.parseOracleAmmCtx((await acct(conn, CTX))!), v = L.parsePvVault((await acct(conn, VAULT))!);
    row("D0.code", !!h && h.sha256 === want && h.restZero, `percolator_vault ${PV.toBase58()} on chain sha256 ${h?.sha256.slice(0, 16)}… == ${NEW ? "the 85709e4 pin (op 9)" : "the round-15 vault 593c60c7 (a5dd64b bytes, NO op 9) — CONTROL"}; vault lockup ${v.lockupSlots} / request delay ${v.withdrawDelaySlots} slots; ctx cooldown ${c.cooldownSlots}`); }
  await setup();
  const s0 = await vs();
  say(`  vault NAV $${U(L.pvNav(s0.lp))} (capital $${U(s0.lp.capital)} + lockedMm $${U(s0.lp.totalLockedMm)}), totalIm $${U(s0.lp.totalIm)}, ${s0.v.totalShares} shares; LP legs: ${open(s0.lp).map((l) => `${SYMS.find((s) => MK(s).equals(l.market))} ${l.sideName} ${l.rawBasis}`).join(", ")}`);

  // ---------------- (b) B1 lockup, then bob's 1-share request (b1) and his whole $1 receipt (b2)
  if (!done("B1.lockup")) {
    await deposit("b1", bob, 1); if (NEW) await deposit("b2", bob, 1);
    const r1 = (await rc("b1"))!, r2 = NEW ? (await rc("b2"))! : null;
    if (r1.pendingWithdrawShares === 0n) await request("request.b1+b2", bob, [["b1", 1n], ...(r2 ? [["b2", r2.shares] as [string, bigint]] : [])]);
    const r = await sendRaw("B1.op9-lockup", keeper, async () => [op9(rcKey("b1"), bob.publicKey, ata(bob.publicKey), await liveIxs())]);
    const v = L.parsePvVault((await acct(conn, VAULT))!), rr = (await rc("b1"))!;
    const want = NEW ? 501 : 123;
    row("B1.lockup", !r.ok && r.code === want && r.slot < rr.lastDepositSlot + v.lockupSlots, `bob's receipt b1 (${rr.shares} shares, ONE queued; deposited slot ${rr.lastDepositSlot}, lockup until ${rr.lastDepositSlot + v.lockupSlots}): the keeper's op 9 in slot ${r.slot} failed ${r.code} at ix#${r.ix} (${r.sig}) — expected ${want}${NEW ? " lockupActive" : " invalidInstruction (round-15 vault: no op 9)"}`, { code: r.code, slot: r.slot }); }
  if (NEW) {
    // the twins for the payout cap and dave's request are made NOW (they mature during the later rows)
    await deposit("alice", alice, 2000);
    for (const n of ["c1a", "c1b", "c2a", "c2b"]) await deposit(n, carol, 5);
    await deposit("dave", dave, 5);
    if (!done("B2.timer")) {
      const v = L.parsePvVault((await acct(conn, VAULT))!), rr = (await rc("b1"))!;
      await waitSlot(rr.lastDepositSlot + v.lockupSlots + 1n, "the end of b1's lockup");
      const r = await sendRaw("B2.op9-timer", keeper, async () => [op9(rcKey("b1"), bob.publicKey, ata(bob.publicKey), await liveIxs())]);
      row("B2.timer", !r.ok && r.code === 514 && r.slot < rr.withdrawUnlockSlot, `b1 after its lockup, before its request's unlock ${rr.withdrawUnlockSlot}: the keeper's op 9 in slot ${r.slot} failed ${r.code} at ix#${r.ix} (${r.sig}) — 514 withdrawTimerActive`, { code: r.code, slot: r.slot }); }
    if (!done("B3.no-request")) {
      const v = L.parsePvVault((await acct(conn, VAULT))!), ra = (await rc("alice"))!;
      await waitSlot(ra.lastDepositSlot + v.lockupSlots + 1n, "the end of alice's lockup");
      const r = await sendRaw("B3.op9-no-request", keeper, async () => [op9(rcKey("alice"), alice.publicKey, ata(alice.publicKey), await liveIxs())]);
      row("B3.no-request", !r.ok && r.code === 512 && ra.pendingWithdrawShares === 0n, `alice's receipt (${ra.shares} shares, NOTHING queued, past its lockup): the keeper's op 9 failed ${r.code} at ix#${r.ix} (${r.sig}) — 512 withdrawNotRequested`, { code: r.code }); }
    // dave's request (all of it) and the cap-binding twins c1a / c1b (same shares, ONE tx = one cap snapshot)
    { const rd = await rc("dave"); if (rd && rd.pendingWithdrawShares === 0n && !st.sigs["request.dave"]) await request("request.dave", dave, [["dave", rd.shares]]); }
    { const a = await rc("c1a"), b = await rc("c1b"); if (a && b && a.pendingWithdrawShares === 0n && !st.sigs["request.c1-twins"]) { const q = a.shares < b.shares ? a.shares : b.shares; st.c1q = q; save(); await request("request.c1-twins", carol, [["c1a", q], ["c1b", q]]); } }
  }

  // ---------------- (c) the payout cap: C1/C2 after a NAV rise (cap binds)
  const lpSide = async (s: string) => { const l = open(L.parsePortfolio((await acct(conn, LP))!)).find((x) => x.market.equals(MK(s))); return l?.side ?? null; };
  /** move BTC so the LP's NAV rises (`up`) or falls */
  const navMove = async (up: boolean) => { const side = await lpSide(SYMS[0]); const bps = (side === L.SIDE.SHORT) === up ? -100 : 100; return moveBy(SYMS[0], bps); };
  async function twinPair(id: string, twinA: string, twinB: string, op9First: boolean, why: string, wantCap: boolean) {
    if (done(id)) return;
    const ra = (await rc(twinA))!, rb = (await rc(twinB))!, v = L.parsePvVault((await acct(conn, VAULT))!);
    await waitSlot((ra.withdrawUnlockSlot > rb.withdrawUnlockSlot ? ra.withdrawUnlockSlot : rb.withdrawUnlockSlot) + 1n, `the twins ${twinA}/${twinB}`);
    const cAta = ata(carol.publicKey), c2 = new PublicKey(st.carol2);
    // same-state counterfactual: op 9 on twin A vs op 3 on twin A (simulated from the same bank state; payouts from the
    // returned token accounts)
    const x = await liveIxs(), pre = await tok(cAta), pre2 = await tok(c2), s9 = await simTok(carol.publicKey, [...x.ixs, op9(rcKey(twinA), carol.publicKey, cAta, x)], [cAta]),
      s3 = await simTok(carol.publicKey, [...x.ixs, op3(rcKey(twinA), carol.publicKey, cAta, ra.pendingWithdrawShares, x)], [cAta]);
    const sim9 = s9.ok && s9.after[0] !== null ? s9.after[0]! - pre : null, sim3 = s3.ok && s3.after[0] !== null ? s3.after[0]! - pre : null;
    const sv = await simPostRefresh(x), live = L.pvWithdrawPayout(ra.pendingWithdrawShares, sv.v.totalShares, sv.lp), pred9 = L.pvSettlePayout(sv.v, ra, sv.lp);
    // the real thing: ONE tx with op 9 on one twin (to carol's ATA) and op 3 on the other (to carol's second account)
    const r = await sendRawLive(`${id}.pair`, carol, async () => { const y = await liveIxs(); const a9 = op9(rcKey(op9First ? twinA : twinB), carol.publicKey, cAta, y), a3 = op3(rcKey(op9First ? twinB : twinA), carol.publicKey, c2, (op9First ? rb : ra).pendingWithdrawShares, y);
      return [...y.ixs, ...(op9First ? [a9, a3] : [a3, a9])]; });
    const paid9 = (await tok(cAta)) - pre, paid3 = (await tok(c2)) - pre2;
    const cap = ra.exitCapPayout, capBinds = cap < live;
    row(id, r.ok && sim9 !== null && sim3 !== null && sim9 <= sim3 && sim9 === pred9 && paid9 <= paid3 + (op9First ? 0n : 1n) && paid9 > 0n && (capBinds ? paid9 === cap && paid3 === cap : paid9 < cap) && capBinds === wantCap,
      `${why}: twins ${twinA}/${twinB}, ${ra.pendingWithdrawShares} shares each queued in ONE tx (exitCapPayout $${U(cap)} each); now live $${U(live)} (simulated after the in-tx crank + RefreshLegs) -> ${capBinds ? "the CAP binds" : "LIVE binds"} (wanted: ${wantCap ? "cap" : "live"}). Same-state simulation on twin ${twinA}: op 9 pays $${sim9 === null ? `FAILED ${s9.code ?? s9.err}` : U(sim9)}, op 3 by the owner $${sim3 === null ? `FAILED ${s3.code ?? s3.err}` : U(sim3)} (client pvSettlePayout $${U(pred9)}). Sent [${op9First ? "op 9 (A), op 3 (B)" : "op 3 (A), op 9 (B)"}] in one tx ${r.ok ? "LANDED" : `FAILED ${r.code} ix#${r.ix}`} (${r.sig}): op 9 paid $${U(paid9)} to carol's ATA, op 3 paid $${U(paid3)} to her second account`,
      { cap, live, sim9, sim3, pred9, paid9, paid3, capBinds, sig: r.sig });
  }
  if (NEW) {
    if (!st.navUp) { st.navUp = j(await navMove(true)); save(); }
    if (!done("C1.cap-binds.op9-first") && !done("C2.cap-binds.op3-first")) {
      for (const n of ["c5a", "c5b", "c6a", "c6b"]) await deposit(n, carol, 5);
      if (!st.c56Requested) { const a5 = (await rc("c5a"))!, b5 = (await rc("c5b"))!, a6 = (await rc("c6a"))!, b6 = (await rc("c6b"))!;
        await waitSlot([a5, b5, a6, b6].reduce((m, r) => (r.lastDepositSlot > m ? r.lastDepositSlot : m), 0n) + 1n, "a slot after the c5/c6 deposits");
        const q5 = a5.shares < b5.shares ? a5.shares : b5.shares, q6 = a6.shares < b6.shares ? a6.shares : b6.shares;
        await request("request.c5c6-twins", carol, [["c5a", q5], ["c5b", q5], ["c6a", q6], ["c6b", q6]]); st.c56Requested = true; save(); }
      if (!st.navUp3) { st.navUp3 = j(await navMove(true)); save(); }
    }
    await twinPair("C1.cap-binds.op9-first", "c5a", "c5b", true, "NAV ROSE after the request (BTC moved against the cross, for the LP; the LP's gain realised by the tx's own RefreshLegs)", true);
    await twinPair("C2.cap-binds.op3-first", "c6a", "c6b", false, "NAV ROSE after the request", true);
    // C3 / C4: live binds — request, then the NAV falls
    for (const n of ["c3a", "c3b", "c4a", "c4b"]) await deposit(n, carol, 5);
    if (!st.c34Requested) { const a3 = (await rc("c3a"))!, b3 = (await rc("c3b"))!, a4 = (await rc("c4a"))!, b4 = (await rc("c4b"))!;
      const v = L.parsePvVault((await acct(conn, VAULT))!); await waitSlot([a3, b3, a4, b4].reduce((m, r) => (r.lastDepositSlot > m ? r.lastDepositSlot : m), 0n) + 1n, "a slot after the c3/c4 deposits"); void v;
      const q3 = a3.shares < b3.shares ? a3.shares : b3.shares, q4 = a4.shares < b4.shares ? a4.shares : b4.shares;
      await request("request.c3c4-twins", carol, [["c3a", q3], ["c3b", q3], ["c4a", q4], ["c4b", q4]]); st.c34Requested = true; save(); }
    if (!st.navDown) { st.navDown = j(await navMove(false)); save(); }
    // C3 on fresh twins c7 (the first attempt on c3 is kept as C0.C3: its prediction was read before the in-tx refresh)
    if (!done("C3.live-binds.op9-first")) {
      for (const n of ["c7a", "c7b"]) await deposit(n, carol, 5);
      if (!st.c7Requested) { const a7 = (await rc("c7a"))!, b7 = (await rc("c7b"))!; await waitSlot((a7.lastDepositSlot > b7.lastDepositSlot ? a7.lastDepositSlot : b7.lastDepositSlot) + 1n, "a slot after the c7 deposits");
        const q7 = a7.shares < b7.shares ? a7.shares : b7.shares; await request("request.c7-twins", carol, [["c7a", q7], ["c7b", q7]]); st.c7Requested = true; save();
        if (!st.navDown2) { st.navDown2 = j(await navMove(false)); save(); } }
    }
    await twinPair("C3.live-binds.op9-first", "c7a", "c7b", true, "NAV FELL after the request (BTC moved for the cross, against the LP; the LP's loss settled by the tx's own RefreshLegs)", false);
    await twinPair("C4.live-binds.op3-first", "c4a", "c4b", false, "NAV FELL after the request", false);
    await invariant("C rows");
  }

  // ---------------- (d) the #189 bundle with op 9: alice requests ALL + op 7 in ONE tx (same unlock), dave matured
  const ra0 = (await rc("alice")) ?? null;
  if (!NEW && !(await rc("alice"))) await deposit("alice", alice, 2000);
  if (!st.exitArmed) {
    const ra = (await rc("alice"))!, v = L.parsePvVault((await acct(conn, VAULT))!);
    await waitSlot(ra.lastDepositSlot + v.lockupSlots + 1n, "alice's lockup (not needed for a request; keeps the rows apart)");
    // the bed's own LP receipt (the funder's prize LP, $1.1k) is queued in the same tx: with it and alice queued the rest of
    // the vault's equity is far below 5 x its inventory's IM (a SHORTFALL, so op 7 is accepted); both are paid in A1
    const prc = L.parsePvReceipt((await acct(conn, PRIZE_RC))!);
    const sig = await sendLive("D.alice-request-all+op7", alice, async () => { const x = await liveIxs(); return [...x.ixs, L.pvRequestWithdraw(PV, { ...base(rcKey("alice"), alice.publicKey, x), shares: ra.shares }),
      ...(prc.pendingWithdrawShares === 0n ? [L.pvRequestWithdraw(PV, { ...base(PRIZE_RC, O, x), shares: prc.shares })] : []), op7()]; }, [funder]);
    const s = await vs(), ra2 = (await rc("alice"))!;
    st.exitArmed = { sig, requestSlot: s.ctx.exitRequestSlot, unlockSlot: s.ctx.exitUnlockSlot, aliceUnlock: ra2.withdrawUnlockSlot }; save();
    row("D.armed", s.ctx.exitRequestSlot > 0n && ra2.pendingWithdrawShares === ra.shares && ra2.withdrawUnlockSlot === s.ctx.exitUnlockSlot, `alice queued ALL ${ra.shares} shares (and the bed's LP receipt all ${prc.shares}) and op 7 armed the AMM exit in the SAME tx (${sig}): ${s.gate.why}; ctx exitRequestSlot ${s.ctx.exitRequestSlot}, exitUnlockSlot ${s.ctx.exitUnlockSlot} == alice's request unlock ${ra2.withdrawUnlockSlot}`);
  }
  void ra0;
  const unl = BigInt(st.exitArmed.unlockSlot);
  if (st.rows["D5.bundle"] && st.rows["D5.bundle"].ok === false && !st.d5FirstAttempt) { st.d5FirstAttempt = { ...st.rows["D5.bundle"], why: "harness: the bundle of exit cycle 1 (both markets open: 2 cranks + 4 RefreshLegs + createAccount + deposit + op 9 + op 8) was 1273 B > 1232: not one shot was sent; redone as D5 on exit cycle 2 (after A5) with the live-mark prefix limited to the LP's open-leg market" }; delete st.rows["D5.bundle"]; save(); }
  // ---------------- (b) B4..B8 on dave's matured receipt; B9 bob's whole $1 receipt b2
  if (NEW) {
    if (!done("B4.to-keeper")) { const r = await sendRaw("B4.op9-to-keeper", keeper, async () => [op9(rcKey("dave"), dave.publicKey, ata(keeper.publicKey), await liveIxs())]);
      row("B4.to-keeper", !r.ok && r.code === 111, `dave's MATURED request paid to the KEEPER's USDC ATA: op 9 failed ${r.code} at ix#${r.ix} (${r.sig}) — 111 ownerMismatch (destTok.owner != receipt.owner)`); }
    if (!done("B5.owner-keeper")) { const r = await sendRaw("B5.op9-owner-keeper", keeper, async () => [op9(rcKey("dave"), keeper.publicKey, ata(keeper.publicKey), await liveIxs())]);
      row("B5.owner-keeper", !r.ok && r.code === 111, `the same with the KEEPER's wallet as the owner account: op 9 failed ${r.code} at ix#${r.ix} (${r.sig}) — 111 (receipt.owner != owner)`); }
    if (!done("B6.wrong-mint")) { const r = await sendRaw("B6.op9-wrong-mint", keeper, async () => [op9(rcKey("dave"), dave.publicKey, new PublicKey(st.daveOther), await liveIxs())]);
      row("B6.wrong-mint", !r.ok && r.code === 112, `paid to dave's OWN token account of ANOTHER mint (${st.daveOther}): op 9 failed ${r.code} at ix#${r.ix} (${r.sig}) — 112 mintMismatch`); }
    if (!done("B7.double-in-one-tx")) { const d0 = await tok(ata(dave.publicKey));
      const r = await sendRaw("B7.op9-op9-one-tx", keeper, async () => { const x = await liveIxs(); return [...x.ixs, op9(rcKey("dave"), dave.publicKey, ata(dave.publicKey), x), op9(rcKey("dave"), dave.publicKey, ata(dave.publicKey), x)]; });
      const d1 = await tok(ata(dave.publicKey)), rd = await rc("dave");
      row("B7.double-in-one-tx", !r.ok && r.ix !== null && d1 === d0 && !!rd && rd.pendingWithdrawShares > 0n, `[op 9, op 9] on dave's whole request in ONE tx: failed ${r.code ?? r.err} at ix#${r.ix} (the SECOND op 9: the first closed the receipt) (${r.sig}); dave's ATA unchanged ($${U(d1 - d0)}), the request still queued (rolled back)`, { code: r.code, err: r.err, ix: r.ix }); }
    if (!done("B8.settle-dave")) {
      const sv = await vs(), rd = (await rc("dave"))!, pred = L.pvSettlePayout(sv.v, rd, sv.lp), d0 = await tok(ata(dave.publicKey)), ds0 = await sol(dave.publicKey), recLam = BigInt((await conn.getAccountInfo(rcKey("dave"), "confirmed"))!.lamports);
      const r = await sendRawLive("B8.op9-dave", keeper, async () => { const x = await liveIxs(); return [...x.ixs, op9(rcKey("dave"), dave.publicKey, ata(dave.publicKey), x)]; });
      const paid = (await tok(ata(dave.publicKey))) - d0, dsol = (await sol(dave.publicKey)) - ds0, gone = !(await conn.getAccountInfo(rcKey("dave"), "confirmed"));
      const again = await sendRaw("B8.op9-dave-again", keeper, async () => [op9(rcKey("dave"), dave.publicKey, ata(dave.publicKey), await liveIxs())]), paid2 = (await tok(ata(dave.publicKey))) - d0 - paid;
      row("B8.settle-dave", r.ok && paid === pred && paid > 0n && gone && dsol === recLam && !again.ok && paid2 === 0n, `the keeper's op 9 on dave's whole matured request LANDED (${r.sig}): dave's ATA +$${U(paid)} == pvSettlePayout min(live, cap) $${U(pred)} (cap $${U(rd.exitCapPayout)}); the receipt CLOSED, its ${recLam} lamports of rent to DAVE's wallet (+${dsol}). op 9 again: failed ${again.code ?? again.err} at ix#${again.ix} (${again.sig}) — nothing paid twice ($${U(paid2)})`, { paid, pred, again: again.code ?? again.err });
      await invariant("B8"); }
    if (!done("B9.bob-whole")) {
      const sv = await vs(), r2 = (await rc("b2"))!, pred = L.pvSettlePayout(sv.v, r2, sv.lp), b0 = await tok(ata(bob.publicKey)), bs0 = await sol(bob.publicKey), recLam = BigInt((await conn.getAccountInfo(rcKey("b2"), "confirmed"))!.lamports);
      const r = await sendRawLive("B9.op9-bob-b2", keeper, async () => { const x = await liveIxs(); return [...x.ixs, op9(rcKey("b2"), bob.publicKey, ata(bob.publicKey), x)]; });
      const paid = (await tok(ata(bob.publicKey))) - b0, bsol = (await sol(bob.publicKey)) - bs0, gone = !(await conn.getAccountInfo(rcKey("b2"), "confirmed"));
      row("B9.bob-whole", r.ok && paid === pred && paid > 0n && gone && bsol === recLam, `bob's whole $1 receipt b2 (${r2.pendingWithdrawShares} shares queued, matured) settled by the KEEPER (bob signs nothing) (${r.sig}): bob's ATA +$${U(paid)} == prediction $${U(pred)}; receipt closed, its rent ${recLam} lamports to BOB's wallet (+${bsol})`, { paid, pred });
      await invariant("B9"); }
  }

  // ---------------- (a) the #194 repro: unwind, alice paid, only bob's ONE share queued
  if (!done("A1.only-bob")) {
    await waitSlot(unl + 2n, "the exit unlock (the AMM reduce-only)");
    // unwind: the cross closes against the (reduce-only) AMM, in maxFillQty slices; the LP ends flat
    for (let i = 0; i < 40; i++) {
      const cp = L.parsePortfolio((await acct(conn, CROSS))!), legs = open(cp); if (!legs.length) break;
      const l = legs[0], s = SYMS.find((x) => MK(x).equals(l.market))!, m = L.parseMarket((await acct(conn, l.market))!), ctx = L.parseOracleAmmCtx((await acct(conn, CTX))!), sl = ctx.slots.find((x) => x.marketId === m.marketId)!;
      const q = l.rawBasis < sl.maxFillQty ? l.rawBasis : sl.maxFillQty, crossLong = l.side === L.SIDE.LONG;
      try { await sendTx(conn, funder, [...(await pushIxs(s)), ...(await L.oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: CROSS, taker: O, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, otherLegMarkets: legs.filter((x) => !x.market.equals(l.market)).map((x) => x.market),
        leg: { market: l.market, mode: L.TRADE_MODE.CLOSE, takerIsLong: crossLong, maxQty: q, limitPrice: crossLong ? 1n : m.markPrice * 2n } }))], [], 1_000_000); }
      catch (e) { say(`  unwind ${s}: ${String(e).slice(0, 140)}`); await sleep(1500); }
    }
    const lp = L.parsePortfolio((await acct(conn, LP))!);
    say(`  unwound: LP legs ${open(lp).length}, totalIm $${U(lp.totalIm)}`);
    // alice is paid by her own op 3 (the vault is flat: no / 5 gate)
    const ra = (await rc("alice"));
    if (ra && ra.pendingWithdrawShares > 0n) { const a0 = await tok(ata(alice.publicKey));
      await sendLive("A.alice-op3", alice, async () => { const x = await liveIxs(); return [...x.ixs, op3(rcKey("alice"), alice.publicKey, ata(alice.publicKey), ra.pendingWithdrawShares, x)]; });
      st.alicePaid = ((await tok(ata(alice.publicKey))) - a0).toString(); save(); }
    const prc = L.parsePvReceipt((await acct(conn, PRIZE_RC))!);
    if (prc.pendingWithdrawShares > 0n) await sendLive("A.bed-lp-op3", funder, async () => { const x = await liveIxs(); return [...x.ixs, op3(PRIZE_RC, O, ata(O), prc.pendingWithdrawShares, x)]; });
    await invariant("alice paid");
    const s = await vs(), r1 = (await rc("b1"))!;
    const r8 = await sendRaw("A1.op8", keeper, async () => [op8()]);
    const rq = await sendRaw("A1.quote", taker, () => quoteIxs(20_000_000n));
    row("A1.only-bob", s.v.totalPendingShares === 1n && r1.pendingWithdrawShares === 1n && open(s.lp).length === 0 && !r8.ok && r8.code === 515 && !rq.ok && rq.code === 600,
      `the cross unwound against the reduce-only AMM (LP flat), alice paid $${U(BigInt(st.alicePaid ?? 0))} by her own op 3 (${st.sigs["A.alice-op3"]}), the bed's LP receipt by its owner's op 3 (${st.sigs["A.bed-lp-op3"]}); now ONLY bob's ONE share is queued (totalPendingShares ${s.v.totalPendingShares}; b1 unlock ${r1.withdrawUnlockSlot}, matured): op 8 failed ${r8.code} at ix#${r8.ix} (${r8.sig}); the taker's inventory-increasing $20 buy failed ${rq.code} at ix#${rq.ix} (${rq.sig}) — 600: the AMM stays reduce-only (#194)`); }
  if (NEW) {
    if (!done("A2.keeper-settles-bob")) {
      const sv = await vs(), r1 = (await rc("b1"))!, pred = L.pvSettlePayout(sv.v, r1, sv.lp), live = L.pvWithdrawPayout(1n, sv.v.totalShares, sv.lp), b0 = await tok(ata(bob.publicKey)), k0t = await tok(ata(keeper.publicKey));
      const r = await sendRawLive("A2.op9-bob-b1", keeper, async () => { const x = await liveIxs(); return [...x.ixs, op9(rcKey("b1"), bob.publicKey, ata(bob.publicKey), x)]; });
      const paid = (await tok(ata(bob.publicKey))) - b0, s2 = await vs(), r1b = (await rc("b1"))!;
      row("A2.keeper-settles-bob", r.ok && paid === pred && s2.v.totalPendingShares === 0n && r1b.pendingWithdrawShares === 0n && r1b.shares === r1.shares - 1n && (await tok(ata(keeper.publicKey))) === k0t,
        `the KEEPER's op 9 on bob's matured 1-share request LANDED (${r.sig}; bob signed nothing): bob's ATA +${paid} atom(s) == min(live ${live}, exitCapPayout ${r1.exitCapPayout}) = ${pred}; b1 keeps ${r1b.shares} shares, nothing queued; totalPendingShares ${sv.v.totalPendingShares} -> ${s2.v.totalPendingShares}; the keeper's USDC unchanged`, { paid, pred, live, cap: r1.exitCapPayout }); }
    if (!done("A3.op8-lands")) { const s = await vs(), r = await sendRaw("A3.op8", keeper, async () => [op8()]), s2 = await vs();
      row("A3.op8-lands", r.ok && s.ctx.exitRequestSlot > 0n && s2.ctx.exitRequestSlot === 0n && s2.ctx.exitUnlockSlot === 0n, `op 8 (keeper) LANDED (${r.sig}, ${r.cu} CU): ctx exitRequestSlot ${s.ctx.exitRequestSlot} -> ${s2.ctx.exitRequestSlot}, exitUnlockSlot -> ${s2.ctx.exitUnlockSlot}`); }
    if (!done("A4.quote-admitted")) { await deposit("erin", kp("erin"), 60); await deposit("frank", kp("frank"), 60); const t0 = L.parsePortfolio((await acct(conn, takerPfl()))!), r = await sendRaw("A4.quote", taker, () => quoteIxs(20_000_000n)), t1 = L.parsePortfolio((await acct(conn, takerPfl()))!);
      row("A4.quote-admitted", r.ok && open(t1).length > open(t0).length, `the same inventory-increasing $20 buy by the taker LANDED (${r.sig}): taker legs ${open(t0).length} -> ${open(t1).map((l) => `${l.sideName} ${l.rawBasis}`).join(", ")} — risk-increasing quotes are admitted again`); }
    if (!done("A5.bob-again")) { const r = await sendRaw("A5.op9-bob-again", keeper, async () => [op9(rcKey("b1"), bob.publicKey, ata(bob.publicKey), await liveIxs())]);
      row("A5.bob-again", !r.ok && r.code === 512, `op 9 on b1 again (nothing queued any more): failed ${r.code} at ix#${r.ix} (${r.sig}) — 512, no second payout`); }
    // (d) the #189 bundle with op 9, exit cycle 2: erin's request matured, frank's request made in the SAME tx as op 7 (so it
    // is still queued at exitUnlockSlot - 1); the vault's inventory is the taker's BTC long (the AMM short)
    if (!done("D5.bundle")) {
      const erin = kp("erin"), frank = kp("frank");
      if (!st.d5c2?.setup) {
        for (const k of [erin, frank]) { if ((await conn.getBalance(k.publicKey)) < 50_000_000) await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: k.publicKey, lamports: 100_000_000 })]); await getOrCreateAssociatedTokenAccount(conn, funder, MINT, k.publicKey); }
        // inventory: the taker buys more BTC (risk-increasing, admitted since A3), so the AMM is short ~$300
        const tp = L.parsePortfolio((await acct(conn, takerPfl()))!); if (tp.capital < 40_000_000n) await sendTx(conn, taker, [L.depositCollateral(P, VA, { portfolio: takerPfl(), depositor: taker.publicKey, sourceToken: ata(taker.publicKey), amount: 40_000_000n })]);
        await deposit("erin", erin, 60); await deposit("frank", frank, 60);
        if (L.parsePortfolio((await acct(conn, LP))!).totalIm === 0n) await sendLive("D5c2.taker-inventory", taker, () => quoteIxs(20_000_000n));   // the A4 buy already left the AMM short: enough IM for a shortfall once erin + frank queue all
        st.d5c2 = { setup: true }; save();
      }
      if (!st.d5c2.erinRequested) { const re = (await rc("erin"))!; await request("D5c2.erin-request-all", erin, [["erin", re.shares]]); st.d5c2.erinRequested = true; save(); await sleep(3000); }
      if (!st.d5c2.armed) {
        const rf = (await rc("frank"))!;
        const sig = await sendLive("D5c2.frank-request-all+op7", frank, async () => { const x = await liveIxs(); return [...x.ixs, L.pvRequestWithdraw(PV, { ...base(rcKey("frank"), frank.publicKey, x), shares: rf.shares }), op7()]; });
        const s = await vs(), rf2 = (await rc("frank"))!, re2 = (await rc("erin"))!;
        st.d5c2.armed = { sig, requestSlot: s.ctx.exitRequestSlot, unlockSlot: s.ctx.exitUnlockSlot, frankUnlock: rf2.withdrawUnlockSlot, erinUnlock: re2.withdrawUnlockSlot, why: s.gate.why }; save();
        row("D5.armed", s.ctx.exitRequestSlot > 0n && rf2.withdrawUnlockSlot === s.ctx.exitUnlockSlot && re2.withdrawUnlockSlot < s.ctx.exitUnlockSlot - 1n, `exit cycle 2: erin queued all (unlock ${re2.withdrawUnlockSlot}); frank queued all and op 7 armed the exit in the SAME tx (${sig}): ${s.gate.why}; exitUnlockSlot ${s.ctx.exitUnlockSlot} == frank's request unlock ${rf2.withdrawUnlockSlot}`);
      }
      const unl2 = BigInt(st.d5c2.armed.unlockSlot), re = (await rc("erin"))!;
      say(`  D5 expectations (exit cycle 2): erin's request (${re.pendingWithdrawShares} shares) matures at slot ${re.withdrawUnlockSlot} (< exitUnlockSlot ${unl2} - 1); frank's request unlocks at ${st.d5c2.armed.frankUnlock} == exitUnlockSlot. Every shot from unlock-8 to unlock+1 that reaches op 8: op 9 (erin) PASSES at its index, op 8 FAILS 515 (frank's request still queued, matured or not); none lands.`);
      const rent = await conn.getMinimumBalanceForRentExemption(L.PV_RECEIPT_SIZE), s = await vs();
      const dep = s.gate.pendVal + 5n * s.lp.totalIm + 50_000_000n;   // after it pendVal <= capital and totalIm <= remEq / 5 (round 13's op 8 gate would pass)
      if ((await tok(ata(mallory.publicKey))) < dep) await mintTo(conn, funder, MINT, ata(mallory.publicKey), funder, dep * 2n);
      const shot = (x: Awaited<ReturnType<typeof liveIxs>>) => { const rk = Keypair.generate();
        const ixs = [...x.ixs, SystemProgram.createAccount({ fromPubkey: mallory.publicKey, newAccountPubkey: rk.publicKey, lamports: rent, space: L.PV_RECEIPT_SIZE, programId: PV }),
          L.pvDeposit(PV, VA, { ...base(rk.publicKey, mallory.publicKey, x), sourceToken: ata(mallory.publicKey), amount: dep, receiptSigner: true, spotAlign: x.spotAlign }),
          op9(rcKey("erin"), erin.publicKey, ata(erin.publicKey), x), op8()];
        return { ixs, rk, op9Ix: ixs.length - 1, op8Ix: ixs.length };   // indices incl. the compute-budget ix at 0
      };
      const shots: any[] = st.bundleShots2 ?? [];
      if (!shots.length) {
        { const x = await liveIxs(), b = shot(x), tx = new Transaction({ feePayer: mallory.publicKey, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...b.ixs);
          tx.sign(mallory, b.rk); const size = tx.serialize().length; st.bundleSize2 = size; save(); say(`  bundle size ${size} B (<= 1232), ${b.ixs.length + 1} instructions`); }
        await waitSlot(re.withdrawUnlockSlot + 1n, "erin's request");
        for (;;) { const n = BigInt(await conn.getSlot("processed")); if (n >= unl2 - 25n) break; await sleep(Math.min(5_000, Number(unl2 - 25n - n) * 150)); }
        const sent: { sig: string; sentAt: bigint; op8Ix: number; op9Ix: number }[] = [];
        let x0 = await liveIxs(), bh = (await conn.getLatestBlockhash("confirmed")).blockhash, lastPush = BigInt(await conn.getSlot("processed"));
        for (;;) { const now = BigInt(await conn.getSlot("processed")); if (now > unl2 + 1n) break;
          if (now >= unl2 - 8n) { if (now > lastPush + 3n) { x0 = await liveIxs(); lastPush = now; }
            const b = shot(x0); try { sent.push({ sig: await fire(mallory, b.ixs, [b.rk], bh), sentAt: now, op8Ix: b.op8Ix, op9Ix: b.op9Ix }); } catch (e) { say(`  send: ${String(e).slice(0, 120)}`); } await sleep(150); }
          else await sleep(100); }
        for (const x of sent) { const r = await landed(x.sig, false); if (!r) { shots.push({ sig: x.sig, sentAt: String(x.sentAt), dropped: true }); continue; }
          shots.push(j({ unlock: unl2, sig: r.sig, sentAt: x.sentAt, slot: r.slot, rel: Number(r.slot - unl2), ok: r.ok, code: r.code, ix: r.ix, atOp8: r.ix === x.op8Ix, op9Ix: x.op9Ix, cu: r.cu })); }
        st.bundleShots2 = shots; st.bundleDep2 = dep; save();
      }
      for (const x of shots) say(`  bundle ${x.sig.slice(0, 12)}… sent at ${x.sentAt}: ${x.dropped ? "DROPPED" : `slot ${x.slot} (unlock ${x.rel >= 0 ? "+" : ""}${x.rel}) ${x.ok ? "LANDED" : `failed ${x.code} at ix#${x.ix}${x.atOp8 ? " = op 8 (op 9 at ix#" + x.op9Ix + " passed)" : " (before op 8)"}`}`}`);
      const reached = shots.filter((x: any) => !x.dropped && x.atOp8), oneBefore = reached.filter((x: any) => x.rel === -1), before = reached.filter((x: any) => x.rel < 0);
      const re2 = (await rc("erin"))!, s2 = await vs();
      row("D5.bundle", !shots.some((x: any) => x.ok) && reached.length > 0 && reached.every((x: any) => x.code === 515) && before.length > 0 && re2.pendingWithdrawShares === re.pendingWithdrawShares && s2.ctx.exitRequestSlot > 0n,
        `#189 stays closed with op 9 (exit cycle 2; bundle ${st.bundleSize2} B): [crank + RefreshLegs + DepositVault $${U(BigInt(st.bundleDep2))} by mallory (cures the shortfall) + op 9 of erin's MATURED request + op 8] fired around exitUnlockSlot ${unl2}: ${shots.length} shots, NONE landed; ${reached.length} reached op 8 (op 9 passed before it) and ALL failed 515 there (${before.length} before the unlock, ${oneBefore.length} in slot unlock - 1: ${oneBefore.map((x: any) => x.sig).join(", ") || "-"}); failed before op 8 (live-mark race): ${shots.filter((x: any) => !x.dropped && !x.atOp8).map((x: any) => `${x.code}@ix${x.ix}`).join(",") || "none"}; dropped ${shots.filter((x: any) => x.dropped).length}. After: erin still queued (${re2.pendingWithdrawShares}: every shot rolled back), exit armed (${s2.ctx.exitRequestSlot})`, { dep: st.bundleDep2, reached: reached.length, oneBefore: oneBefore.length, size: st.bundleSize2 });
    }
    // restore after cycle 2: erin settled by the keeper's op 9, frank cancels (op 6) -> nothing queued -> op 8 lands
    if (!done("D6.restore")) {
      const erin = kp("erin"), frank = kp("frank"), re = await rc("erin");
      if (re && re.pendingWithdrawShares > 0n) await sendLive("D6.erin-op9", keeper, async () => { const x = await liveIxs(); return [...x.ixs, op9(rcKey("erin"), erin.publicKey, ata(erin.publicKey), x)]; });
      const rf = await rc("frank"); if (rf && rf.pendingWithdrawShares > 0n) await sendLive("D6.frank-op6", frank, async () => [L.pvCancelWithdraw(PV, { vault: VAULT, receipt: rcKey("frank"), owner: frank.publicKey })]);
      const s = await vs(); let r8: Landed | null = null; if (s.ctx.exitRequestSlot !== 0n) r8 = await sendRaw("D6.op8", keeper, async () => [op8()]);
      const s2 = await vs();
      row("D6.restore", s.v.totalPendingShares === 0n && s2.ctx.exitRequestSlot === 0n && (!r8 || r8.ok), `after cycle 2: erin settled by the keeper's op 9 (${st.sigs["D6.erin-op9"]}), frank cancelled his own request (op 6, ${st.sigs["D6.frank-op6"]}): totalPendingShares ${s.v.totalPendingShares}; op 8 ${r8 ? (r8.ok ? "LANDED" : `failed ${r8.code}`) : "not needed"} (${r8?.sig ?? "-"}); exitRequestSlot -> ${s2.ctx.exitRequestSlot}`);
      await invariant("D6");
    }
    // (e) the keeper earned nothing: its USDC ATA unchanged, its SOL down by exactly the fees it paid
    if (!done("E1.keeper")) {
      // from the chain: EVERY transaction that touched the keeper's wallet; the keeper's lamport delta per transaction
      const K = keeper.publicKey, sigs = (await conn.getSignaturesForAddress(K, { limit: 1000 }, "confirmed")).map((x) => x.signature);
      let fees = 0n, paidTx = 0, inflow = 0n, badTx: string[] = [];
      for (const sig of sigs) { const t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }); if (!t?.meta) { badTx.push(`${sig}: unreadable`); continue; }
        const keys = t.transaction.message.getAccountKeys().staticAccountKeys, i = keys.findIndex((k) => k.equals(K)); if (i < 0) continue;
        const d = BigInt(t.meta.postBalances[i]) - BigInt(t.meta.preBalances[i]), fee = BigInt(t.meta.fee);
        if (i === 0) { paidTx++; fees += fee; if (d !== -fee) badTx.push(`${sig}: keeper-paid, delta ${d} != -fee ${fee}`); }
        else { inflow += d; if (!keys[0].equals(O)) badTx.push(`${sig}: not keeper-paid, payer ${keys[0].toBase58()}, delta ${d}`); } }
      const k1 = { sol: await sol(K), tok: await tok(ata(K)) };
      row("E1.keeper", !badTx.length && k1.tok === 0n && k1.sol === inflow - fees && paidTx > 0, `the keeper ${K.toBase58()}: ${sigs.length} transactions touched its wallet — ${paidTx} it paid (every op 7 / 8 / 9 and refusal above), in each its lamports moved by EXACTLY -fee (sum ${fees}); the rest = the funder's SOL top-up(s) +${inflow}; now ${k1.sol} == ${inflow} - ${fees}; its USDC ATA $${U(k1.tok)} (never credited)${badTx.length ? `; ANOMALIES: ${badTx.join("; ")}` : ""}`, { fees, inflow, paidTx }); }
  } else {
    // CONTROL (round-15 vault bytes): no op 9 at all; bob's ONE share pins op 8 until BOB acts
    if (!done("A2.ctl-op9")) { const r = await sendRaw("A2.ctl-op9", keeper, async () => [op9(rcKey("b1"), bob.publicKey, ata(bob.publicKey), await liveIxs())]);
      row("A2.ctl-op9", !r.ok && r.code === 123, `round-15 vault: the keeper's op 9 on bob's MATURED share failed ${r.code} at ix#${r.ix} (${r.sig}) — 123 invalidInstruction: op 9 does not exist on these bytes`); }
    if (!done("A3.ctl-forever")) { const s1 = await slotNow(); await waitSlot(s1 + 150n, "150 more slots (bob still does nothing)");
      const r8 = await sendRaw("A3.ctl-op8-later", keeper, async () => [op8()]), rq = await sendRaw("A3.ctl-quote-later", taker, () => quoteIxs(20_000_000n)), s = await vs();
      row("A3.ctl-forever", !r8.ok && r8.code === 515 && !rq.ok && rq.code === 600 && s.v.totalPendingShares === 1n, `150 slots later, bob still idle: op 8 failed ${r8.code} (${r8.sig}); the quote failed ${rq.code} (${rq.sig}): on the round-15 bytes nothing but bob's own op 6 / op 3 can ever clear it`); }
    if (!done("A4.ctl-bob-cancels")) { await sendLive("A4.ctl-bob-op6", bob, async () => [L.pvCancelWithdraw(PV, { vault: VAULT, receipt: rcKey("b1"), owner: bob.publicKey })]);
      const r8 = st.sigs["A4.ctl-op8"] ? (await landed(st.sigs["A4.ctl-op8"], false))! : await sendRaw("A4.ctl-op8", keeper, async () => [op8()]); await deposit("erin", kp("erin"), 60); const t0 = L.parsePortfolio((await acct(conn, takerPfl()))!), rq = await sendRaw("A4.ctl-quote", taker, () => quoteIxs(20_000_000n)), s = await vs(), t1 = L.parsePortfolio((await acct(conn, takerPfl()))!);
      row("A4.ctl-bob-cancels", r8.ok && rq.ok && open(t1).length > open(t0).length && s.ctx.exitRequestSlot === 0n && s.v.totalPendingShares === 0n, `only after BOB's own op 6 (${st.sigs["A4.ctl-bob-op6"]}): op 8 LANDED (${r8.sig}), then (an LP erin deposits $60 so the entry cap has room) the quote LANDED (${rq.sig}): taker legs ${open(t0).length} -> ${open(t1).map((l) => `${l.sideName} ${l.rawBasis}`).join(", ")}`); }
  }
  await invariant("end");
  const c = await conservation(conn, P, DEX);
  const all = Object.entries<any>(st.rows), bad = all.filter(([, r]) => !r.ok);
  say(`#194 OP 9 CHECK (${LABEL}): ${all.length - bad.length} rows PASS, ${bad.length} FAIL${bad.length ? `: ${bad.map(([k]) => k).join(", ")}` : ""}; ${c.line} (state ${STATE})`);
  process.exit(bad.length ? 1 : 0);
})().catch((e) => { console.error(L.maskSecrets(`OP9 ERR ${String((e as Error)?.stack ?? e)}`).slice(0, 2400)); process.exit(1); });
