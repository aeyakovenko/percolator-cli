/** DEVNET ONLY. Pool / vault side of the round-9 liquidation rehearsal (scripts/_r9-liq9.sh): the InsuranceModule's
 *  insurance and buffer pools (168 B, 136 B receipts, withdraw queue) and the PercolatorVault (296 B / 152 B, queue) of
 *  the liq9 deployment, read and driven with this client's builders and predictors. Everything sent is the funder's.
 *    pool <SYM> <ins|buf> [receipt name]      the pool (shares, cash, fronted) and a receipt (ours by default): shares, live
 *                                             cash value, its part of the front, the queue (pending, unlock, exitCapPayout)
 *    fresh <name> <SYM> <ins|buf> <usd>       a new 136 B receipt of the funder (remembered in the bed state as rc:<name>)
 *    request <name|ours> <SYM> <ins|buf> [shares]   RequestWithdraw (default: all its shares)
 *    withdraw <name|ours> <SYM> <ins|buf> [nowait]  Withdraw of the queued shares once matured (waits for the unlock slot):
 *                                             paid vs the client's prediction, the live value and the request's cap
 *    simwithdraw <name|ours> <SYM> <ins|buf>  the same Withdraw simulated now (nothing sent)
 *    drain <SYM> buf                          OUR buffer receipt: RequestWithdraw all (to empty the market's buffer later)
 *    vault                                    the vault: NAV, shares, our receipt (value, queue), the 5 x IM rule (free excess, max burn)
 *    vault-request [shares]  | vault-withdraw [burn]  | vault-sim <burn>
 *  Env: R9_MANIFEST, SOLANA_RPC_URL, LIQ_OUT (scripts/_r9-liq9.sh run). */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import {
  MODULE_INS_RECEIPT_SIZE, SIDE, insDeposit, insPoolView, insQueuedWithdrawPayout, insRequestWithdraw, insShareValue, insWithdraw, parseInsPool, parseMarket, parseModuleInsReceipt, parsePortfolio,
  parsePvReceipt, parsePvVault, pvFreeExcess, pvNav, pvQueuedPayout, pvRequestWithdraw, pvWithdraw, pvWithdrawPayout, pvWithdrawProblem, pvWithdrawReadySlot, refreshLeg, vaultMaxBurn, type InsPoolKind,
} from "../src/lean/index.js";
import { U, acct, conservation, parseUsd, readManifest, sendTx, simulate, sleep } from "./_lean-lib.js";
import { DEX, MANI_PATH, MK, O, P, V, bedState, conn, devnet, fTok, funder, saveBedState, say } from "./_r9-liq9-lib.js";

const mani = readManifest(MANI_PATH), INSM = new PublicKey(mani.insuranceModule);
const kindOf = (k: string): InsPoolKind => (k === "buf" ? 1 : 0) as InsPoolKind;
const pl = (sym: string, kind: InsPoolKind) => { const e = mani.markets[sym]; return { sym, kind, market: MK(sym), pool: new PublicKey(kind === 1 ? e.bufPool : e.insPool), ours: new PublicKey(kind === 1 ? e.bufReceipt : e.insReceipt),
  base: { market: MK(sym), owner: O, percolatorProgram: P, poolCooldownSlots: BigInt((kind === 1 ? e.bufCooldownSlots : e.insCooldownSlots) ?? "0"), poolWithdrawDelaySlots: BigInt((kind === 1 ? e.bufWithdrawDelaySlots : e.insWithdrawDelaySlots) ?? "0"), poolKind: kind } }; };
type Pl = ReturnType<typeof pl>;
const rcKey = (p: Pl, name: string) => (name === "ours" ? p.ours : new PublicKey(bedState().receipts?.[name] ?? (() => { throw new Error(`no receipt ${name}`); })()));
const send = async (label: string, ixs: TransactionInstruction[], signers: Keypair[] = []) => { await devnet(); const sig = await sendTx(conn, funder, ixs, signers, 600_000); const st = bedState(); (st.signatures ??= []).push({ label, sig, at: new Date().toISOString() }); saveBedState(st); say(`SETUP ${label} | ${sig}`); return sig; };
const bal = async () => BigInt((await conn.getTokenAccountBalance(fTok)).value.amount);
const waitSlot = async (s: bigint) => { for (;;) { const c = BigInt(await conn.getSlot("confirmed")); if (c >= s) return c; await sleep(Math.min(15_000, Number(s - c) * 350 + 400)); } };
async function poolState(p: Pl, receipt: PublicKey) {
  const pool = parseInsPool((await acct(conn, p.pool))!), m = parseMarket((await acct(conn, p.market))!), rb = await acct(conn, receipt), rc = rb && rb.length === MODULE_INS_RECEIPT_SIZE ? parseModuleInsReceipt(rb) : null;
  const view = insPoolView(p.kind, { insurance: m.insurance, insFronted: m.insFronted, buffer: m.buffer ?? 0n });
  return { pool, m, rc, view, slot: BigInt(await conn.getSlot("confirmed")) };
}
function poolLine(p: Pl, name: string, s: Awaited<ReturnType<typeof poolState>>): string {
  const v = s.rc ? insShareValue(s.rc.shares, s.pool.totalShares, s.view) : null;
  return `${p.sym} ${p.kind === 1 ? "BUFFER" : "INSURANCE"} pool ${p.pool.toBase58()} (market ${s.m.statusName}; Market.${p.kind === 1 ? `buffer $${U(s.m.buffer)}, cumBadDebtPaid $${U(s.m.cumBadDebtPaid)}` : `insurance $${U(s.m.insurance)}, insFronted $${U(s.m.insFronted)}`}): totalShares ${s.pool.totalShares}, cash $${U(s.view.insurance)}${s.view.insFronted > 0n ? ` + fronted $${U(s.view.insFronted)}` : ""}` +
    (s.rc && v ? ` | receipt ${name}: shares ${s.rc.shares}, live value $${U(v.cash)} cash${v.fronted > 0n ? ` + $${U(v.fronted)} of the front` : ""}; queued ${s.rc.pendingWithdrawShares} (unlock slot ${s.rc.withdrawUnlockSlot}, exitCapPayout $${U(s.rc.exitCapPayout)})` : ` | receipt ${name}: none`) + ` @slot ${s.slot}`;
}
async function vaultState() {
  const v = mani.ammVault.vault, vault = parsePvVault((await acct(conn, new PublicKey(v.state)))!), rc = parsePvReceipt((await acct(conn, new PublicKey(v.receipt)))!), lp = parsePortfolio((await acct(conn, new PublicKey(v.portfolio)))!);
  const open = lp.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
  const f = { capital: lp.capital, totalLockedMm: lp.totalLockedMm, totalIm: lp.totalIm, posPnlSum: lp.legs.reduce((a, l) => a + l.posPnl, 0n) };
  return { v, vault, rc, lp, open, f, slot: BigInt(await conn.getSlot("confirmed")) };
}
function vaultLine(s: Awaited<ReturnType<typeof vaultState>>): string {
  const nav = pvNav(s.f), mb = vaultMaxBurn(s.vault, s.f, s.rc);
  return `PercolatorVault ${s.v.state}: NAV $${U(nav)} (LP capital $${U(s.f.capital)} + lockedMm $${U(s.f.totalLockedMm)}; totalIm $${U(s.f.totalIm)}, posPnl $${U(s.f.posPnlSum)}; ${s.open.length} open leg(s)), totalShares ${s.vault.totalShares} | our receipt: shares ${s.rc.shares} worth $${U(pvWithdrawPayout(s.rc.shares, s.vault.totalShares, s.f))}; queued ${s.rc.pendingWithdrawShares} (unlock slot ${s.rc.withdrawUnlockSlot}, exitCapPayout $${U(s.rc.exitCapPayout)}) | 5 x IM rule: free excess $${U(pvFreeExcess(s.f))} = min(capital, NAV - 5 x totalIm $${U(5n * s.f.totalIm)}); largest burn accepted now ${mb.burn} shares -> $${U(mb.payout)} @slot ${s.slot}`;
}
const vaultArgs = (s: Awaited<ReturnType<typeof vaultState>>) => ({ vault: new PublicKey(s.v.state), receipt: new PublicKey(s.v.receipt), owner: O, vaultPortfolio: new PublicKey(s.v.portfolio), percolatorProgram: P, openLegMarkets: s.open.map((l) => l.market) });
const vaultPre = (s: Awaited<ReturnType<typeof vaultState>>) => s.open.map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: new PublicKey(s.v.portfolio) }));

(async () => {
  const [cmd, ...a] = process.argv.slice(2);
  if (cmd === "pool") { const p = pl(a[0], kindOf(a[1])); say(poolLine(p, a[2] ?? "ours", await poolState(p, rcKey(p, a[2] ?? "ours")))); }
  else if (cmd === "fresh") {
    const p = pl(a[1], kindOf(a[2])), k = Keypair.generate(), amount = parseUsd(a[3]);
    await send(`fresh 136 B ${a[2]} receipt ${a[0]} on ${a[1]}: Deposit $${U(amount)}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: INSM }),
      insDeposit(INSM, V, { ...p.base, receipt: k.publicKey, sourceToken: fTok, amount, receiptSigner: true })], [k]);
    const st = bedState(); (st.receipts ??= {})[a[0]] = k.publicKey.toBase58(); saveBedState(st);
    say(poolLine(p, a[0], await poolState(p, k.publicKey)));
  } else if (cmd === "request" || cmd === "drain") {
    const name = cmd === "drain" ? "ours" : a[0], p = cmd === "drain" ? pl(a[0], kindOf(a[1])) : pl(a[1], kindOf(a[2])), r = rcKey(p, name);
    let s = await poolState(p, r);
    const shares = cmd === "request" && a[3] ? BigInt(a[3]) : s.rc!.shares;
    const sim = await simulate(conn, O, [insRequestWithdraw(INSM, { ...p.base, receipt: r, shares })]);
    say(`RequestWithdraw ${shares} shares of ${name} (${p.sym} ${a[cmd === "drain" ? 1 : 2]}; market ${s.m.statusName}) simulates ${sim.name}`);
    if (sim.ok) { await send(`RequestWithdraw ${shares} shares of the ${p.sym} ${p.kind === 1 ? "buffer" : "insurance"} receipt ${name}`, [insRequestWithdraw(INSM, { ...p.base, receipt: r, shares })]); s = await poolState(p, r); say(poolLine(p, name, s)); }
  } else if (cmd === "withdraw" || cmd === "simwithdraw") {
    const p = pl(a[1], kindOf(a[2])), r = rcKey(p, a[0]);
    let s = await poolState(p, r);
    if (cmd === "withdraw" && a[3] !== "nowait") { say(`waiting for the unlock slot ${s.rc!.withdrawUnlockSlot} (now ${s.slot})`); await waitSlot(s.rc!.withdrawUnlockSlot + 2n); s = await poolState(p, r); }
    say(poolLine(p, a[0], s));
    const burn = s.rc!.pendingWithdrawShares > 0n ? s.rc!.pendingWithdrawShares : s.rc!.shares, pred = insQueuedWithdrawPayout(s.pool, s.rc!, burn, s.view.insurance);
    const ix = insWithdraw(INSM, V, { ...p.base, receipt: r, destToken: fTok, burnShares: burn }), sim = await simulate(conn, O, [ix]);
    say(`Withdraw ${burn} shares of ${a[0]} (market ${s.m.statusName}) simulates ${sim.name}; client predicts a payout of $${U(pred.payout)} (live value $${U(pred.live)}, the request's cap $${U(s.rc!.exitCapPayout)})`);
    if (cmd === "withdraw" && sim.ok) {
      const b0 = await bal(); await send(`Withdraw ${burn} shares of the ${p.sym} ${p.kind === 1 ? "buffer" : "insurance"} receipt ${a[0]}`, [ix]);
      const got = (await bal()) - b0;
      say(`PAID $${U(got)} (predicted $${U(pred.payout)}${got === pred.payout ? ": MATCH" : ": PREDICTION WRONG"}; live value $${U(pred.live)}, cap $${U(s.rc!.exitCapPayout)}${pred.live < s.rc!.exitCapPayout ? ": the cap did NOT protect the queued exit from the fall of the live value" : ""})`);
      say(poolLine(p, a[0], await poolState(p, r)));
    }
  } else if (cmd === "vault") say(vaultLine(await vaultState()));
  else if (cmd === "vault-request") {
    const s = await vaultState(), shares = a[0] ? BigInt(a[0]) : s.rc.shares, ixs = [...vaultPre(s), pvRequestWithdraw(new PublicKey(s.v.program), { ...vaultArgs(s), shares })];
    const sim = await simulate(conn, O, ixs); say(`RequestWithdrawVault ${shares} shares simulates ${sim.name}`);
    if (sim.ok) { await send(`RequestWithdrawVault ${shares} shares of our vault receipt`, ixs); say(vaultLine(await vaultState())); }
  } else if (cmd === "vault-withdraw" || cmd === "vault-sim") {
    let s = await vaultState();
    if (cmd === "vault-withdraw") { const ready = pvWithdrawReadySlot(s.vault, s.rc); if (ready === null) throw new Error("nothing queued: vault-request first"); say(`waiting for slot ${ready} (now ${s.slot})`); await waitSlot(ready + 2n); s = await vaultState(); }
    say(vaultLine(s));
    const burn = a[0] ? BigInt(a[0]) : vaultMaxBurn(s.vault, s.f, s.rc).burn, prob = pvWithdrawProblem(s.vault, s.rc, burn, s.slot, s.f), pay = pvQueuedPayout(s.vault, s.rc, burn, s.f);
    const ixs = [...vaultPre(s), pvWithdraw(new PublicKey(s.v.program), V, { ...vaultArgs(s), destToken: fTok, burnShares: burn })], sim = await simulate(conn, O, ixs);
    say(`WithdrawVault ${burn} shares simulates ${sim.name}; client: ${prob ? `problem ${prob.code} ${prob.why}` : "no slot / queue problem"}, payout $${U(pay)} vs free excess $${U(pvFreeExcess(s.f))}${pay > pvFreeExcess(s.f) ? " (above it: the 5 x IM rule refuses, 510)" : ""}`);
    if (cmd === "vault-withdraw" && sim.ok) { const b0 = await bal(); await send(`WithdrawVault ${burn} shares of our vault receipt`, ixs); const got = (await bal()) - b0; say(`PAID $${U(got)} (predicted $${U(pay)}${got === pay ? ": MATCH" : ": PREDICTION WRONG"})`); say(vaultLine(await vaultState())); }
  } else throw new Error("usage: _r9-liq9-pools.ts pool | fresh | request | withdraw | simwithdraw | drain | vault | vault-request | vault-withdraw | vault-sim");
  say(`conservation: ${(await conservation(conn, P, DEX)).line}`);
  process.exit(0);
})().catch((e) => { console.error("ERR", String((e as Error)?.stack ?? e).replace(/api-key=[^ &"]+/g, "api-key=***").slice(0, 1200)); process.exit(1); });
