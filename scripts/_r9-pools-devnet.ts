/** DEVNET ONLY. What the 9f41737 dual-mode pools really do, on a round-9-shaped devnet deployment (insurance AND buffer
 *  are module pools with a withdraw delay; our prizes are 136 B receipts of the funder):
 *    hole        "latest startSlot": does a deposit / the new fields stop a request queued at deposit time from being an
 *                instant exit later? (insurance pool, BTC) — deposit, request, wait, deposit again, Withdraw at once
 *    cap         exitCapPayout on a BUFFER pool (ETH): deposit, request, somebody donates to the buffer (core op 24),
 *                wait, Withdraw half -> paid the CAP, not the live value; CancelWithdraw + a new request + wait ->
 *                the rest at the live value
 *    reversible  OUR buffer receipt and OUR insurance receipt of one market (BTC): RequestWithdraw all, wait, Withdraw all
 *                (what comes back, what stays with the dead shares), then the same receipts are funded again
 *    front       insurance FRONTING with a queued exit: RefreshLeg of the cross portfolio's legs first (a winner refreshed
 *                before the loser is paid from the market's insurance: insFronted > 0), then on that market's insurance
 *                pool a fresh receipt bought at NAV = I + F, RequestWithdraw (cap = its NAV incl. the front), wait,
 *                Withdraw while F > 0 (cash only: the front's share is forfeited) or after the LP's refresh repaid it
 *                (FRONT_REPAY=1: RefreshLeg of the LP's legs before the Withdraw)
 *    auth        the funder's core WithdrawBuffer (op 25) / WithdrawInsurance on a pool-owned market: refused
 *  Env: R9_MANIFEST (the round-9 devnet manifest), SOLANA_RPC_URL. */
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { assertCluster, deriveDexVault, maskSecrets, parseMarket, parseInsPool, parseModuleInsReceipt, insDeposit, insWithdraw, insRequestWithdraw, insCancelWithdraw, insCloseReceipt, insPoolView, insQueuedWithdrawPayout, insShareValue,
  depositBuffer, withdrawBuffer, withdrawInsurance, refreshLeg, MODULE_INS_RECEIPT_SIZE, type InsPoolKind, type VaultAccounts } from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, conservation, simulate, sleep } from "./_lean-lib.js";

const cmd = process.argv[2];
const mani = readManifest(process.env.R9_MANIFEST!);
if (!String(mani.cluster).startsWith("devnet")) throw new Error("devnet manifests only");
const conn = makeConn(process.env.SOLANA_RPC_URL!);
const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const P = new PublicKey(mani.percolator), INSM = new PublicKey(mani.insuranceModule), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const say = (l: string) => console.log(maskSecrets(l));
interface Pl { sym: string; kind: InsPoolKind; market: PublicKey; pool: PublicKey; base: { market: PublicKey; owner: PublicKey; percolatorProgram: PublicKey; poolCooldownSlots: bigint; poolWithdrawDelaySlots: bigint; poolKind: InsPoolKind }; ours: PublicKey }
function pl(sym: string, kind: InsPoolKind): Pl {
  const e = mani.markets[sym], market = new PublicKey(e.market);
  return { sym, kind, market, pool: new PublicKey(kind === 1 ? e.bufPool : e.insPool), ours: new PublicKey(kind === 1 ? e.bufReceipt : e.insReceipt),
    base: { market, owner: O, percolatorProgram: P, poolCooldownSlots: BigInt((kind === 1 ? e.bufCooldownSlots : e.insCooldownSlots) ?? "0"), poolWithdrawDelaySlots: BigInt((kind === 1 ? e.bufWithdrawDelaySlots : e.insWithdrawDelaySlots) ?? "0"), poolKind: kind } };
}
const state = async (p: Pl, receipt: PublicKey) => {
  const pool = parseInsPool((await acct(conn, p.pool))!), m = parseMarket((await acct(conn, p.market))!), rb = await acct(conn, receipt), rc = rb && rb.readUInt32LE(0) === 0x52534e49 ? parseModuleInsReceipt(rb) : null;
  const view = insPoolView(p.kind, { insurance: m.insurance, insFronted: m.insFronted, buffer: m.buffer ?? 0n });
  return { pool, m, rc, view, slot: BigInt(await conn.getSlot("confirmed")) };
};
const line = (p: Pl, s: Awaited<ReturnType<typeof state>>) => `${p.sym} ${p.kind === 1 ? "BUFFER" : "INSURANCE"} pool: totalShares ${s.pool.totalShares}, cash $${U(s.view.insurance)}${s.view.insFronted > 0n ? ` + fronted $${U(s.view.insFronted)}` : ""}` +
  (s.rc ? ` | receipt: shares ${s.rc.shares} (worth $${U(insShareValue(s.rc.shares, s.pool.totalShares, s.view).cash)} cash) pending ${s.rc.pendingWithdrawShares} unlock ${s.rc.withdrawUnlockSlot} exitCapPayout ${s.rc.exitCapPayout} startSlot ${s.rc.startSlot} requestSlot ${s.rc.withdrawRequestSlot} minShares ${s.rc.minShares}` : " | receipt: none") + ` @${s.slot}`;
const bal = async () => BigInt((await conn.getTokenAccountBalance(fTok)).value.amount);
const waitSlot = async (s: bigint) => { for (;;) { const c = BigInt(await conn.getSlot("confirmed")); if (c >= s) return c; await sleep(Math.min(20_000, Number(s - c) * 300 + 500)); } };
const fresh = async (p: Pl, amount: bigint) => {
  const k = Keypair.generate();
  const sig = await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM }),
    insDeposit(INSM, VA, { ...p.base, receipt: k.publicKey, sourceToken: fTok, amount, receiptSigner: true })], [k]);
  say(`  fresh 136 B receipt ${k.publicKey.toBase58()}: Deposit $${U(amount)} ${sig}`);
  return k.publicKey;
};
const withdraw = async (p: Pl, receipt: PublicKey, burn: bigint, what: string) => {
  const s = await state(p, receipt), pred = insQueuedWithdrawPayout(s.pool, s.rc!, burn, s.view.insurance), b0 = await bal();
  const sig = await sendTx(conn, funder, [insWithdraw(INSM, VA, { ...p.base, receipt, destToken: fTok, burnShares: burn })]);
  const got = (await bal()) - b0;
  say(`  ${what}: Withdraw ${burn} shares ${sig} -> PAID $${U(got)} (client predicted $${U(pred.payout)}; live value $${U(pred.live)}; the cap left $${U(pred.left)} in the pool)${got === pred.payout ? "" : "  <-- PREDICTION WRONG"}`);
  return got;
};

(async () => {
  await assertCluster(conn, "devnet");
  if (cmd === "hole") {
    const p = pl("BTC", 0);
    const r = await fresh(p, 2_000_000n); let s = await state(p, r); say(`  ${line(p, s)}`);
    say(`  RequestWithdraw ALL right after the deposit: ${await sendTx(conn, funder, [insRequestWithdraw(INSM, { ...p.base, receipt: r, shares: s.rc!.shares })])}`);
    s = await state(p, r); say(`  ${line(p, s)}`);
    const pend = s.rc!.pendingWithdrawShares;
    say(`  waiting for the unlock slot ${s.rc!.withdrawUnlockSlot} (delay ${s.pool.withdrawDelaySlots}) — from here on the request stays matured for good …`); await waitSlot(s.rc!.withdrawUnlockSlot + 2n);
    say(`  a LATER Deposit of $1 on the same receipt (sets startSlot = now): ${await sendTx(conn, funder, [insDeposit(INSM, VA, { ...p.base, receipt: r, sourceToken: fTok, amount: 1_000_000n })])}`);
    s = await state(p, r); say(`  ${line(p, s)}`);
    say(`  => startSlot moved to the deposit slot, the request (pending ${s.rc!.pendingWithdrawShares}, unlock ${s.rc!.withdrawUnlockSlot}) is untouched`);
    await withdraw(p, r, pend, "IMMEDIATELY after that deposit, no new wait");
    s = await state(p, r); say(`  ${line(p, s)}`);
    say(`  the shares of the later deposit are NOT covered: Withdraw ${s.rc!.shares} now -> ${(await simulate(conn, O, [insWithdraw(INSM, VA, { ...p.base, receipt: r, destToken: fTok, burnShares: s.rc!.shares })])).name}`);
    say(`  cleanup: RequestWithdraw the rest ${await sendTx(conn, funder, [insRequestWithdraw(INSM, { ...p.base, receipt: r, shares: s.rc!.shares })])}`);
    s = await state(p, r); await waitSlot(s.rc!.withdrawUnlockSlot + 2n); await withdraw(p, r, s.rc!.shares, "after its own delay");
    say(`  CloseReceipt ${await sendTx(conn, funder, [insCloseReceipt(INSM, { receipt: r, owner: O })])}`);
  } else if (cmd === "cap") {
    const p = pl("ETH", 1);
    const r = await fresh(p, 2_000_000n); let s = await state(p, r); say(`  ${line(p, s)}`);
    say(`  RequestWithdraw ALL: ${await sendTx(conn, funder, [insRequestWithdraw(INSM, { ...p.base, receipt: r, shares: s.rc!.shares })])}`);
    s = await state(p, r); say(`  ${line(p, s)}`);
    const don = s.view.insurance / 2n;
    say(`  somebody DONATES $${U(don)} to the market's buffer with core op 24 (NAV per share x 1.5): ${await sendTx(conn, funder, [depositBuffer(P, VA, { market: p.market, depositor: O, sourceToken: fTok, amount: don })])}`);
    s = await state(p, r); say(`  ${line(p, s)}`);
    await waitSlot(s.rc!.withdrawUnlockSlot + 2n);
    const half = s.rc!.pendingWithdrawShares / 2n;
    await withdraw(p, r, half, "half of the queued shares under the matured request");
    s = await state(p, r); say(`  ${line(p, s)}`);
    say(`  CancelWithdraw ${await sendTx(conn, funder, [insCancelWithdraw(INSM, { receipt: r, owner: O })])} + RequestWithdraw the rest again ${await sendTx(conn, funder, [insRequestWithdraw(INSM, { ...p.base, receipt: r, shares: s.rc!.shares })])}`);
    s = await state(p, r); say(`  ${line(p, s)}`); await waitSlot(s.rc!.withdrawUnlockSlot + 2n);
    await withdraw(p, r, s.rc!.shares, "the rest under the NEW request (cap = the live value at the new request)");
    say(`  CloseReceipt ${await sendTx(conn, funder, [insCloseReceipt(INSM, { receipt: r, owner: O })])}`);
    s = await state(p, p.ours); say(`  ${line(p, s)}  <- what the first, capped withdrawal left behind now belongs to the remaining shares (ours and the dead ones)`);
  } else if (cmd === "reversible") {
    for (const p of [pl("BTC", 1), pl("BTC", 0)]) {
      let s = await state(p, p.ours); say(`  ${line(p, s)}`);
      const all = s.rc!.shares, worth = insShareValue(all, s.pool.totalShares, s.view);
      if (s.rc!.pendingWithdrawShares === 0n) say(`  RequestWithdraw ALL ${all} shares of OUR receipt ${p.ours.toBase58()}: ${await sendTx(conn, funder, [insRequestWithdraw(INSM, { ...p.base, receipt: p.ours, shares: all })])}`);
      s = await state(p, p.ours); say(`  ${line(p, s)}`);
      say(`  before the unlock slot: Withdraw -> ${(await simulate(conn, O, [insWithdraw(INSM, VA, { ...p.base, receipt: p.ours, destToken: fTok, burnShares: all })])).name}`);
      await waitSlot(s.rc!.withdrawUnlockSlot + 2n);
      const got = await withdraw(p, p.ours, all, `OUR ${p.kind === 1 ? "buffer" : "insurance"} money`);
      s = await state(p, p.ours); say(`  ${line(p, s)}`);
      say(`  => $${U(got)} of $${U(worth.cash)} cash value came back${worth.fronted > 0n ? ` ($${U(worth.fronted)} was fronted and is forfeited by leaving)` : ""}; $${U(s.view.insurance)} stays in the market for the ${s.pool.totalShares} remaining shares`);
      say(`  funding the SAME receipt again with $${U(got)}: ${await sendTx(conn, funder, [insDeposit(INSM, VA, { ...p.base, receipt: p.ours, sourceToken: fTok, amount: got })])}`);
      s = await state(p, p.ours); say(`  ${line(p, s)}`);
    }
  } else if (cmd === "front") {
    const syms = Object.keys(mani.markets), cross = new PublicKey(mani.prizes.userCross), lp = new PublicKey(mani.prizes.ammLp);
    const F = async () => Object.fromEntries(await Promise.all(syms.map(async (x) => { const m = parseMarket((await acct(conn, new PublicKey(mani.markets[x].market)))!); return [x, { I: m.insurance, F: m.insFronted, R: m.realizedPool }] as const; })));
    const show = (f: Awaited<ReturnType<typeof F>>) => syms.map((x) => `${x} I $${U(f[x].I)} F $${U(f[x].F)} R $${U(f[x].R)}`).join(" | ");
    say(`  before: ${show(await F())}`);
    say(`  RefreshLeg of the CROSS portfolio's legs (the winner is paid before its loser settled): ${await sendTx(conn, funder, syms.map((x) => refreshLeg(P, { dex: DEX, market: new PublicKey(mani.markets[x].market), portfolio: cross })))}`);
    const f1 = await F(); say(`  after:  ${show(f1)}`);
    const sym = syms.find((x) => f1[x].F > 0n);
    if (!sym) { say("  no market fronted anything right now (no leg of the cross is ahead by more than its market's pot): run again after the mark moved"); return; }
    const p = pl(sym, 0);
    const r = await fresh(p, 2_000_000n); let s = await state(p, r); say(`  ${line(p, s)}  <- bought at NAV = I + F: fewer shares than atoms only if NAV per share > 1`);
    say(`  RequestWithdraw ALL while F > 0: ${await sendTx(conn, funder, [insRequestWithdraw(INSM, { ...p.base, receipt: r, shares: s.rc!.shares })])}`);
    s = await state(p, r); say(`  ${line(p, s)}  <- exitCapPayout = the shares' NAV incl. the front`);
    await waitSlot(s.rc!.withdrawUnlockSlot + 2n);
    if (process.env.FRONT_REPAY === "1") { say(`  RefreshLeg of the LP's legs (the loser settles: the front is repaid): ${await sendTx(conn, funder, syms.map((x) => refreshLeg(P, { dex: DEX, market: new PublicKey(mani.markets[x].market), portfolio: lp })))}`); say(`  now:    ${show(await F())}`); }
    else say(`  now:    ${show(await F())}`);
    s = await state(p, r); say(`  ${line(p, s)}`);
    const v = insShareValue(s.rc!.shares, s.pool.totalShares, s.view);
    const got = await withdraw(p, r, s.rc!.shares, `with F = $${U(s.view.insFronted)} outstanding`);
    say(`  => paid $${U(got)} for shares bought with $2.000000: cash value $${U(v.cash)}, its part of the front $${U(v.fronted)} is NOT paid and not owed to the leaver any more (it stays with the remaining shares when the loser repays)`);
    say(`  CloseReceipt ${await sendTx(conn, funder, [insCloseReceipt(INSM, { receipt: r, owner: O })])}`);
    say(`  RefreshLeg of the LP's legs: ${await sendTx(conn, funder, syms.map((x) => refreshLeg(P, { dex: DEX, market: new PublicKey(mani.markets[x].market), portfolio: lp })))}`); say(`  end:    ${show(await F())}`);
  } else if (cmd === "auth") {
    for (const sym of Object.keys(mani.markets)) {
      const m = new PublicKey(mani.markets[sym].market);
      say(`  ${sym}: the funder's core WithdrawBuffer $1 (op 25) -> ${(await simulate(conn, O, [withdrawBuffer(P, VA, { market: m, bufferAuth: O, destToken: fTok, amount: 1_000_000n })])).name}; core WithdrawInsurance $1 (op 9) -> ${(await simulate(conn, O, [withdrawInsurance(P, VA, { market: m, insuranceAuth: O, destToken: fTok, amount: 1_000_000n })])).name}`);
    }
  } else throw new Error("usage: _r9-pools-devnet.ts hole | cap | reversible | auth");
  say(`conservation: ${(await conservation(conn, P, DEX)).line}`);
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1500)); process.exit(1); });
