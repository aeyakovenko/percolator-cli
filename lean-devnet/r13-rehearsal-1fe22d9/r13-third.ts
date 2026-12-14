/** DEVNET ONLY. The THIRD PARTY of the round 12 -> 13 migration rehearsal's STOP proof (adapted from
 *  lean-devnet/r12-rehearsal-d8dee78/r13-third.ts). The old side is now the round-12 (d8dee78 == bc2a0c6 bytes) mirror,
 *  whose ABI is the one THIS checkout's client speaks (round 13 changes only the compiler), so it imports this checkout's
 *  src/lean. An OPEN bc2a0c6 vault prices DepositVault / WithdrawVault on the live mark AND mark == feed: the same-slot
 *  adapter crank + `spotAlign` (the bound ctx + the ctx-pinned feed per open-leg market). The third party signs and pays
 *  with ITS OWN key (<key dir>/r13-third.json); the funder only gives it SOL and test USDC first (the funder is the mint
 *  authority of the mirror's test mint).
 *    setup            $2 on a fresh 136 B receipt in the BTC INSURANCE pool, $2 in the ETH BUFFER pool, $3 on a fresh
 *                     152 B receipt in the LP vault
 *    request <which>  RequestWithdraw (ins | buf) / RequestWithdrawVault (vault) of all its shares
 *    exit <which>     after the delay: Withdraw + CloseReceipt (ins | buf); WithdrawVault of all shares (vault)
 *  Env: R13_MIRROR (the round-12 mirror's manifest), R13M_KEYS, SOLANA_RPC_URL. */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import * as L from "../../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, keypairFile, conservation, sleep, pythCranker } from "../../scripts/_lean-lib.js";
import { customCode } from "../../scripts/_lean-lib.js";

const [cmd, which] = process.argv.slice(2);
const mani = readManifest(process.env.R13_MIRROR!), KEY_DIR = process.env.R13M_KEYS!;
if (!String(mani.cluster).startsWith("devnet")) throw new Error("devnet manifests only");
const conn = makeConn(process.env.SOLANA_RPC_URL!), funder = loadKp(`${HOME}/.config/solana/id.json`), third = keypairFile(`${KEY_DIR}/r13-third.json`, true).kp, T = third.publicKey;
const P = new PublicKey(mani.percolator), INSM = new PublicKey(mani.insuranceModule), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const VA: L.VaultAccounts = { dex: DEX, mint: MINT, vault: L.deriveDexVault(P, DEX)[0] }, tTok = getAssociatedTokenAddressSync(MINT, T);
const say = (l: string) => console.log(L.maskSecrets(l));
const vi = mani.ammVault.vault, PV = new PublicKey(vi.program), VAULT = new PublicKey(vi.state), LP = new PublicKey(vi.portfolio);
const key = (n: string) => keypairFile(`${KEY_DIR}/r13-third-receipt-${n}.json`, true).kp;
const pool = (kind: 0 | 1) => { const s = kind === 0 ? "BTC" : "ETH", e = mani.markets[s], market = new PublicKey(e.market);
  return { s, kind, market, pool: new PublicKey(kind === 1 ? e.bufPool : e.insPool), base: { market, owner: T, percolatorProgram: P, poolCooldownSlots: BigInt((kind === 1 ? e.bufCooldownSlots : e.insCooldownSlots) ?? "0"), poolWithdrawDelaySlots: BigInt((kind === 1 ? e.bufWithdrawDelaySlots : e.insWithdrawDelaySlots) ?? "0"), poolKind: kind } }; };
const open = (p: L.Portfolio) => p.legs.filter((l) => l.side !== L.SIDE.FLAT && l.rawBasis > 0n);
/** counterparties first, then the vault's own legs (what a vault op needs fresh in the same transaction) */
async function vaultRefresh(live = true) {
  const ixs: TransactionInstruction[] = [];
  // LIVE MARK: the adapter crank of every open-leg market in the transaction's own slot (a Pyth push first)
  if (live) { const ADP = new PublicKey(mani.oracleAdapter); let last = 0n;
    const lm = open(L.parsePortfolio((await acct(conn, LP))!)).map((l) => Object.keys(mani.markets).find((s) => mani.markets[s].market === l.market.toBase58())!);
    for (const s of lm) { const r = await pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(mani.markets[s].adapterCfg), percolator: P, market: new PublicKey(mani.markets[s].market), feedId: mani.pythOracle.markets[s].feedId, symbol: s, shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "r13t", log: () => undefined }).crank(); if (r.market.lastOracleSlot > last) last = r.market.lastOracleSlot; }
    for (let i = 0; i < 40 && BigInt(await conn.getSlot("confirmed")) <= last; i++) await sleep(250);
    ixs.push(...L.pvLiveMarkIxs(ADP, P, await Promise.all(lm.map(async (s) => { const cfg = new PublicKey(mani.markets[s].adapterCfg); return { market: new PublicKey(mani.markets[s].market), adapterCfg: cfg, feed: L.parseAdapterConfig((await acct(conn, cfg))!).feed }; })))); }
  for (const k of [mani.prizes?.userCross, mani.canary?.portfolio].filter((x) => typeof x === "string")) { const b = await acct(conn, new PublicKey(k)); if (b) for (const l of open(L.parsePortfolio(b))) ixs.push(L.refreshLeg(P, { dex: DEX, market: l.market, portfolio: new PublicKey(k) })); }
  const markets = open(L.parsePortfolio((await acct(conn, LP))!)).map((l) => l.market);
  for (const m of markets) ixs.push(L.refreshLeg(P, { dex: DEX, market: m, portfolio: LP }));
  // bc2a0c6 spotAlign: the bound ctx + the ctx-pinned feed of every open-leg market (in openLegMarkets order)
  let spotAlign: { ammCtx: PublicKey; feeds: PublicKey[] } | undefined;
  if (markets.length) { const ctxK = new PublicKey(mani.ammVault.ctx), ctx = L.parseOracleAmmCtx((await acct(conn, ctxK))!);
    spotAlign = { ammCtx: ctxK, feeds: await Promise.all(markets.map(async (m) => { const id = L.parseMarket((await acct(conn, m))!).marketId; return ctx.slots.find((x) => x.marketId === id)!.feedAccount; })) }; }
  return { ixs, spotAlign, base: { vault: VAULT, owner: T, vaultPortfolio: LP, percolatorProgram: P, openLegMarkets: markets } };
}
const waitSlot = async (s: bigint) => { for (;;) { const c = BigInt(await conn.getSlot("confirmed")); if (c > s) return; await sleep(Math.min(15_000, Number(s - c) * 300 + 500)); } };
/** a live-mark vault tx: sent again on a same-slot keeper crank (126), mark not updated (106 / 122), mark != feed (509), feed (300 / 301) */
async function sendLive(build: () => Promise<{ ixs: any[]; signers: Keypair[] }>): Promise<string> {
  for (let i = 0; ; i++) { try { const b = await build(); return await sendTx(conn, third, b.ixs, b.signers, 900_000); }
    catch (e) { const c = customCode(e); if (i >= 7 || c === null || ![126, 106, 122, 509, 300, 301].includes(c)) throw e; say(`  (live-mark race ${c}: again)`); await sleep(1500); } }
}
const bal = async () => BigInt((await conn.getTokenAccountBalance(tTok)).value.amount);

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`THIRD PARTY ${T.toBase58()} (its own key signs and pays) on ${mani.dex}`);
  if (cmd === "setup") {
    if ((await conn.getBalance(T)) < 30_000_000) await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: T, lamports: 80_000_000 })]);
    await getOrCreateAssociatedTokenAccount(conn, funder, MINT, T);
    if ((await bal()) < 8_000_000n) await mintTo(conn, funder, MINT, tTok, funder, 20_000_000n);
    for (const kind of [0, 1] as const) { const p = pool(kind), rk = key(kind === 0 ? "ins" : "buf"); if (await acct(conn, rk.publicKey)) { say(`  ${p.s} ${kind ? "buffer" : "insurance"} receipt exists`); continue; }
      const sig = await sendTx(conn, third, [SystemProgram.createAccount({ fromPubkey: T, newAccountPubkey: rk.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.MODULE_INS_RECEIPT_SIZE), space: L.MODULE_INS_RECEIPT_SIZE, programId: INSM }),
        L.insDeposit(INSM, VA, { ...p.base, receipt: rk.publicKey, sourceToken: tTok, amount: 2_000_000n, receiptSigner: true })], [rk]);
      say(`  $2 into the ${p.s} ${kind ? "BUFFER" : "INSURANCE"} pool ${p.pool.toBase58()} on its fresh 136 B receipt ${rk.publicKey.toBase58()}: ${sig} -> ${L.parseModuleInsReceipt((await acct(conn, rk.publicKey))!).shares} shares`); }
    { const rk = key("vault"); if (await acct(conn, rk.publicKey)) say("  vault receipt exists"); else { const rent = await conn.getMinimumBalanceForRentExemption(L.PV_RECEIPT_SIZE);
      const sig = await sendLive(async () => { const vr = await vaultRefresh(); return { ixs: [...vr.ixs, SystemProgram.createAccount({ fromPubkey: T, newAccountPubkey: rk.publicKey, lamports: rent, space: L.PV_RECEIPT_SIZE, programId: PV }),
        L.pvDeposit(PV, VA, { ...vr.base, receipt: rk.publicKey, sourceToken: tTok, amount: 3_000_000n, receiptSigner: true, spotAlign: vr.spotAlign })], signers: [rk] }; });
      say(`  $3 into the LP vault ${VAULT.toBase58()} on its fresh 152 B receipt ${rk.publicKey.toBase58()}: ${sig} -> ${L.parsePvReceipt((await acct(conn, rk.publicKey))!).shares} shares`); } }
  } else if ((cmd === "request" || cmd === "exit") && (which === "ins" || which === "buf")) {
    const p = pool(which === "ins" ? 0 : 1), rcKey = key(which).publicKey, rb = await acct(conn, rcKey); if (!rb) { say("  the receipt is closed already"); return; }
    let rc = L.parseModuleInsReceipt(rb);
    if (rc.shares > 0n && rc.pendingWithdrawShares === 0n) { say(`  RequestWithdraw of all ${rc.shares} shares of ${rcKey.toBase58()}: ${await sendTx(conn, third, [L.insRequestWithdraw(INSM, { ...p.base, receipt: rcKey, shares: rc.shares })])}`); rc = L.parseModuleInsReceipt((await acct(conn, rcKey))!); }
    say(`  ${p.s} ${which}: ${rc.shares} shares, ${rc.pendingWithdrawShares} queued, unlock slot ${rc.withdrawUnlockSlot}`);
    if (cmd === "exit") { await waitSlot(rc.withdrawUnlockSlot); const b0 = await bal();
      const sig = await sendTx(conn, third, [...(rc.shares > 0n ? [L.insWithdraw(INSM, VA, { ...p.base, receipt: rcKey, destToken: tTok, burnShares: rc.shares })] : []), L.insCloseReceipt(INSM, { receipt: rcKey, owner: T })]);
      say(`  Withdraw + CloseReceipt: ${sig} -> paid $${U((await bal()) - b0)} to ITS token account; the receipt is ${(await acct(conn, rcKey)) ? "STILL THERE" : "closed"}`); }
  } else if ((cmd === "request" || cmd === "exit") && which === "vault") {
    const rcKey = key("vault").publicKey, rb = await acct(conn, rcKey); if (!rb || rb.readUInt32LE(0) !== L.MAGIC_PVREC) { say("  the vault receipt is closed already"); return; }
    let rc = L.parsePvReceipt(rb); const v = L.parsePvVault((await acct(conn, VAULT))!);
    if (v.withdrawDelaySlots > 0n && rc.pendingWithdrawShares === 0n) { say(`  RequestWithdrawVault of all ${rc.shares} shares of ${rcKey.toBase58()}: ${await sendLive(async () => { const vr = await vaultRefresh(); return { ixs: [...vr.ixs, L.pvRequestWithdraw(PV, { ...vr.base, receipt: rcKey, shares: rc.shares })], signers: [] }; })}`); rc = L.parsePvReceipt((await acct(conn, rcKey))!); }
    const ready = L.pvWithdrawReadySlot(v, rc)!; say(`  vault: ${rc.shares} shares, ${rc.pendingWithdrawShares} queued, ready at slot ${ready}`);
    if (cmd === "exit") { await waitSlot(ready); const b0 = await bal();
      const sig = await sendLive(async () => { const vr = await vaultRefresh(); return { ixs: [...vr.ixs, L.pvWithdraw(PV, VA, { ...vr.base, receipt: rcKey, destToken: tTok, burnShares: rc.shares, spotAlign: vr.spotAlign })], signers: [] }; }), after = await acct(conn, rcKey);
      say(`  WithdrawVault of all shares: ${sig} -> paid $${U((await bal()) - b0)} to ITS token account; the receipt is ${after && after.readUInt32LE(0) === L.MAGIC_PVREC ? "STILL THERE" : "closed"}`); }
  } else throw new Error("usage: r13-third.ts setup | request ins|buf|vault | exit ins|buf|vault");
  say(`conservation: ${(await conservation(conn, P, DEX)).line}`);
  process.exit(0);   // the spl-token helpers leave a websocket open
})().catch((e) => { console.error(L.maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1500)); process.exit(1); });
