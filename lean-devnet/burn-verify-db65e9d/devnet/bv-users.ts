/** DEVNET ONLY. Burn-verify bed (percolator-lean db65e9d ELFs == mainnet pins, fresh ids): the THIRD-PARTY users and the
 *  permissionless cranker. Every user is a fresh throwaway keypair in <R9_KEY_DIR>/bv-<name>.json that signs and pays for
 *  ITS OWN transactions; the funder only gives them devnet SOL + test USDC in `setup` (the funder is the test mint's
 *  authority) — that is setup, before the burn. After the burn the funder signs only (a) as the OWNER of its own prize
 *  accounts (cross portfolio, its insurance / buffer / vault receipts) and (b) the mock-Pyth feed writes (bv-drive.ts).
 *  Permissionless steps (StartWindDown, RefreshLeg probe, ClearDeadLeg, ResolveMarket, ClaimResolved, market close) are
 *  signed by the FRESH cranker key bv-cranker.json.
 *
 *    keys                                 create the throwaway keys (cranker, users) — prints public keys only
 *    setup                                fund the users; trader + victim1 portfolios with legs against the vault's AMM; ins
 *                                         (BTC + ETH insurance receipts), buf (BTC + ETH buffer receipts), vault (a vault receipt)
 *    pfl <name> <usd>                     a user's portfolio (created on first use) + DepositCollateral of <usd>
 *    open <name> <SYM> <long|short> <qty> fills of that user's portfolio against the vault's OracleAmm (the user signs)
 *    winddown <SYM...>                    op 14 StartWindDown (cranker)
 *    closeout                             every open leg of every portfolio in the dex: ClearDeadLeg (op 13), with a RefreshLeg
 *                                         probe (op 10 optFlag 2) when the plain clear is refused (cranker)
 *    resolve                              op 16 ResolveMarket of every market whose legs are all gone (cranker)
 *    claim                                op 17 ClaimResolved of every remaining leg slot of every portfolio (cranker)
 *    exit-request                         every receipt (users' AND the funder's): RequestWithdraw / RequestWithdrawVault of all shares
 *    exit                                 every owner: WithdrawCollateral of all capital + CloseAccount of its portfolio; matured
 *                                         receipts: Withdraw + CloseReceipt (ins / buf), WithdrawVault (vault)
 *    state [label]                        conservation + every account of the bed
 *  Every signature sent is appended to bed/bv-sigs.json with its label and the signer names. */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../../src/lean/index.js";
import { HOME, U, loadKp, sendTx, acct, readManifest, keypairFile, simulate, sleep, parseUsd } from "../../../scripts/_lean-lib.js";
import { conn, say, snapshot, KEY_DIR, OUT, MANI_PATH, liqKey } from "../../../scripts/_r9-liq9-lib.js";
import { mockFeedFor } from "../../../scripts/_r9-liq9-mock.js";

const mani = readManifest(MANI_PATH);
if (!String(mani.cluster).startsWith("devnet")) throw new Error("devnet manifests only");
const funder = loadKp(`${HOME}/.config/solana/id.json`), F = funder.publicKey;
const P = new PublicKey(mani.percolator), INSM = new PublicKey(mani.insuranceModule), ADP = new PublicKey(mani.oracleAdapter), AMM = new PublicKey(mani.oracleAmmMatcher);
const DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const VA: L.VaultAccounts = { dex: DEX, mint: MINT, vault: L.deriveDexVault(P, DEX)[0] };
const vi = mani.ammVault.vault, PV = new PublicKey(vi.program), VAULT = new PublicKey(vi.state), LP = new PublicKey(mani.ammVault.lpPortfolio), CTX = new PublicKey(mani.ammVault.ctx);
const SYMS = ["BTC", "ETH"] as const, MK = (s: string) => new PublicKey(mani.markets[s].market);
const USERS = ["trader", "victim1", "victim2", "ins", "buf", "vault"] as const;
const userKp = (n: string) => keypairFile(`${KEY_DIR}/bv-${n}.json`, true).kp;
const cranker = () => userKp("cranker");
const tokOf = (o: PublicKey) => getAssociatedTokenAddressSync(MINT, o);
const SIGS = `${OUT}/bv-sigs.json`;
const nameOf = (k: PublicKey): string => {
  if (k.equals(F)) return "FUNDER(owner of its own prize accounts / mock-Pyth writer)";
  if (k.equals(liqKey.publicKey)) return "liquidator";
  for (const n of [...USERS, "cranker"]) if (k.equals(userKp(n).publicKey)) return n;
  return k.toBase58();
};
async function send(label: string, payer: Keypair, ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 900_000): Promise<string> {
  await L.assertCluster(conn, "devnet");
  const sig = await sendTx(conn, payer, ixs, signers, cu);
  const all = fs.existsSync(SIGS) ? JSON.parse(fs.readFileSync(SIGS, "utf8")) : [];
  all.push({ label, sig, signers: [payer, ...signers].map((k) => nameOf(k.publicKey)), at: new Date().toISOString() });
  fs.writeFileSync(SIGS, JSON.stringify(all, null, 1) + "\n");
  say(`SENT ${label} | signers ${[payer, ...signers].map((k) => nameOf(k.publicKey)).join(", ")} | ${sig}`);
  return sig;
}
const pflKey = (n: string) => keypairFile(`${KEY_DIR}/bv-${n}-pfl.json`, true).kp;
const insRc = (n: string, s: string, kind: 0 | 1) => keypairFile(`${KEY_DIR}/bv-${n}-rc-${kind ? "buf" : "ins"}-${s}.json`, true).kp;
const vaultRc = (n: string) => keypairFile(`${KEY_DIR}/bv-${n}-rc-vault.json`, true).kp;
const poolBase = (s: string, kind: 0 | 1, owner: PublicKey, receipt: PublicKey) => { const e = mani.markets[s];
  return { market: MK(s), owner, receipt, percolatorProgram: P, poolCooldownSlots: BigInt((kind ? e.bufCooldownSlots : e.insCooldownSlots) ?? "0"), poolWithdrawDelaySlots: BigInt((kind ? e.bufWithdrawDelaySlots : e.insWithdrawDelaySlots) ?? "0"), poolKind: kind }; };
const openLegs = (p: L.Portfolio) => p.legs.filter((l) => l.side !== L.SIDE.FLAT && l.rawBasis > 0n);
const waitSlot = async (s: bigint) => { for (;;) { const c = BigInt(await conn.getSlot("confirmed")); if (c > s) return; await sleep(Math.min(15_000, Number(s - c) * 300 + 500)); } };
const bal = async (o: PublicKey) => { try { return BigInt((await conn.getTokenAccountBalance(tokOf(o))).value.amount); } catch { return 0n; } };

/** every portfolio of the dex (getProgramAccounts on the core, Portfolio size, dex at its offset) */
async function allPortfolios(): Promise<{ key: PublicKey; p: L.Portfolio }[]> {
  const r = await conn.getProgramAccounts(P, { commitment: "confirmed", filters: [{ dataSize: L.PORTFOLIO_SIZE }] });
  const out: { key: PublicKey; p: L.Portfolio }[] = [];
  for (const a of r) { try { const p = L.parsePortfolio(Buffer.from(a.account.data)); if (p.dex.equals(DEX)) out.push({ key: a.pubkey, p }); } catch { /* closed */ } }
  return out;
}
/** the vault op prefix: live mark (adapter cranks) of the vault's markets when they are Active, then counterparty + own refreshes */
async function vaultPrefix(owner: PublicKey) {
  const lp = L.parsePortfolio((await acct(conn, LP))!), markets = openLegs(lp).map((l) => l.market);
  const ixs: TransactionInstruction[] = [];
  const active = [] as L.PvLiveMarket[];
  for (const s of SYMS) { const m = L.parseMarket((await acct(conn, MK(s)))!); if (m.statusName === "Active" && markets.some((k) => k.equals(MK(s)))) active.push({ market: MK(s), adapterCfg: new PublicKey(mani.markets[s].adapterCfg), feed: mockFeedFor(s) }); }
  ixs.push(...L.pvLiveMarkIxs(ADP, P, active));
  for (const { key, p } of await allPortfolios()) { if (key.equals(LP)) continue; for (const l of openLegs(p)) if (markets.some((k) => k.equals(l.market))) ixs.push(L.refreshLeg(P, { dex: DEX, market: l.market, portfolio: key })); }
  for (const m of markets) ixs.push(L.refreshLeg(P, { dex: DEX, market: m, portfolio: LP }));
  return { ixs, base: { vault: VAULT, owner, vaultPortfolio: LP, percolatorProgram: P, openLegMarkets: markets } };
}
async function retry<T>(what: string, f: () => Promise<T>, n = 6): Promise<T> {
  for (let i = 0; ; i++) { try { return await f(); } catch (e) { if (i >= n) throw e; say(`  ${what}: ${String((e as Error).message).replace(/\s+/g, " ").slice(0, 220)} — retry`); await sleep(2500); } }
}

async function fund(n: string, usd: bigint) {
  const k = userKp(n).publicKey;
  if ((await conn.getBalance(k)) < 150_000_000) await send(`fund ${n} with 0.2 devnet SOL (SETUP)`, funder, [SystemProgram.transfer({ fromPubkey: F, toPubkey: k, lamports: 200_000_000 })]);
  if (usd > 0n) { await getOrCreateAssociatedTokenAccount(conn, funder, MINT, k); if ((await bal(k)) < usd) { await mintTo(conn, funder, MINT, tokOf(k), funder, usd); say(`  minted $${U(usd)} test USDC to ${n} (SETUP)`); } }
}
async function pfl(n: string, usd: bigint) {
  const o = userKp(n), pk = pflKey(n);
  const ixs: TransactionInstruction[] = [];
  if (!(await acct(conn, pk.publicKey))) ixs.push(SystemProgram.createAccount({ fromPubkey: o.publicKey, newAccountPubkey: pk.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }), L.initPortfolio(P, { dex: DEX, portfolio: pk.publicKey, owner: o.publicKey }));
  ixs.push(L.depositCollateral(P, VA, { portfolio: pk.publicKey, depositor: o.publicKey, sourceToken: tokOf(o.publicKey), amount: usd }));
  await send(`${n}: ${ixs.length > 1 ? "InitPortfolio + " : ""}DepositCollateral $${U(usd)} into ${pk.publicKey.toBase58()}`, o, ixs, ixs.length > 1 ? [pk] : []);
}
async function open(n: string, s: string, side: string, qty: bigint) {
  const o = userKp(n), pk = pflKey(n).publicKey, long = side === "long";
  const ctx = L.parseOracleAmmCtx((await acct(conn, CTX))!), mid = L.parseMarket((await acct(conn, MK(s)))!).marketId, maxFill = ctx.slots.find((x) => x.marketId === mid)!.maxFillQty;
  for (let i = 0; i < 30; i++) {
    const held = L.parsePortfolio((await acct(conn, pk))!).legs.find((l) => l.market.equals(MK(s)) && l.side === (long ? L.SIDE.LONG : L.SIDE.SHORT))?.rawBasis ?? 0n;
    if (held >= qty) break;
    const q = qty - held < maxFill ? qty - held : maxFill, mk = L.parseMarket((await acct(conn, MK(s)))!), lim = long ? mk.markPrice + (mk.markPrice * 40n) / 10_000n : mk.markPrice - (mk.markPrice * 40n) / 10_000n;
    const others = openLegs(L.parsePortfolio((await acct(conn, pk))!)).filter((l) => !l.market.equals(MK(s))).map((l) => l.market);
    try { await send(`${n}: ${side} ${q} ${s} against the vault's OracleAmm (held ${held} of ${qty})`, o, await L.oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: pk, taker: o.publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MK(s), mode: L.TRADE_MODE.NETTED, takerIsLong: long, maxQty: q, limitPrice: lim }, otherLegMarkets: others })); }
    catch (e) { say(`  fill refused (${String((e as Error).message).replace(/\s+/g, " ").slice(0, 200)}), retrying`); await sleep(2000); }
  }
}
async function insDep(n: string, s: string, kind: 0 | 1, usd: bigint) {
  const o = userKp(n), rk = insRc(n, s, kind);
  if (await acct(conn, rk.publicKey)) { say(`  ${n} ${s} ${kind ? "buffer" : "insurance"} receipt exists`); return; }
  await send(`${n}: $${U(usd)} into the ${s} ${kind ? "BUFFER" : "INSURANCE"} pool on a fresh 136 B receipt ${rk.publicKey.toBase58()}`, o,
    [SystemProgram.createAccount({ fromPubkey: o.publicKey, newAccountPubkey: rk.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.MODULE_INS_RECEIPT_SIZE), space: L.MODULE_INS_RECEIPT_SIZE, programId: INSM }),
      L.insDeposit(INSM, VA, { ...poolBase(s, kind, o.publicKey, rk.publicKey), sourceToken: tokOf(o.publicKey), amount: usd, receiptSigner: true })], [rk]);
}
async function vaultDep(n: string, usd: bigint) {
  const o = userKp(n), rk = vaultRc(n);
  if (await acct(conn, rk.publicKey)) { say("  vault receipt exists"); return; }
  await retry("vault deposit", async () => { const vp = await vaultPrefix(o.publicKey);
    return send(`${n}: $${U(usd)} into the LP vault on a fresh 152 B receipt ${rk.publicKey.toBase58()} (live mark: adapter cranks in the same tx)`, o,
      [...vp.ixs, SystemProgram.createAccount({ fromPubkey: o.publicKey, newAccountPubkey: rk.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PV_RECEIPT_SIZE), space: L.PV_RECEIPT_SIZE, programId: PV }),
        L.pvDeposit(PV, VA, { ...vp.base, receipt: rk.publicKey, sourceToken: tokOf(o.publicKey), amount: usd, receiptSigner: true })], [rk], 1_200_000); });
}

/** every receipt of the bed: [label, owner kp, kind, sym, receipt] */
function receipts(): { label: string; owner: Keypair; kind: 0 | 1 | "vault"; sym?: string; rc: PublicKey }[] {
  const r: ReturnType<typeof receipts> = [];
  for (const s of SYMS) { r.push({ label: `FUNDER ${s} insurance`, owner: funder, kind: 0, sym: s, rc: new PublicKey(mani.markets[s].insReceipt) }); r.push({ label: `FUNDER ${s} buffer`, owner: funder, kind: 1, sym: s, rc: new PublicKey(mani.markets[s].bufReceipt) }); }
  r.push({ label: "FUNDER vault", owner: funder, kind: "vault", rc: new PublicKey(vi.receipt) });
  for (const s of SYMS) { r.push({ label: `ins ${s} insurance`, owner: userKp("ins"), kind: 0, sym: s, rc: insRc("ins", s, 0).publicKey }); r.push({ label: `buf ${s} buffer`, owner: userKp("buf"), kind: 1, sym: s, rc: insRc("buf", s, 1).publicKey }); }
  r.push({ label: "vault-user vault", owner: userKp("vault"), kind: "vault", rc: vaultRc("vault").publicKey });
  return r;
}
/** owner of a portfolio among the keys we hold (users, funder, liquidator) */
function ownerKp(o: PublicKey): Keypair | null {
  if (o.equals(F)) return funder; if (o.equals(liqKey.publicKey)) return liqKey;
  for (const n of USERS) if (userKp(n).publicKey.equals(o)) return userKp(n);
  return null;
}

async function state(label: string) {
  const s = await snapshot();
  say(`STATE ${label} @slot ${s.slot}: conservation ${s.cons.ok ? "OK" : "DEVIATION"} ${s.cons.line}`);
  for (const x of SYMS) { const m = s.mk[x]; say(`  ${x} ${m.statusName} mark $${U(m.markPrice)} lastOracleSlot ${m.lastOracleSlot} | oi L ${m.oiLong} S ${m.oiShort} activeLegs ${m.activeLegs} | I $${U(m.insurance)} insFronted $${U(m.insFronted)} B $${U(m.buffer)} realizedPool $${U(m.realizedPool)} totalPosPnl $${U(m.totalPosPnl)} rewardPot $${U(m.rewardAccrued)}`); }
  for (const { key, p } of await allPortfolios()) say(`  portfolio ${key.toBase58()} owner ${nameOf(p.owner)}: capital $${U(p.capital)} lockedMm $${U(p.totalLockedMm)} | ${p.legs.map((l) => `${l.market.equals(MK("BTC")) ? "BTC" : "ETH"} ${l.sideName} ${l.rawBasis} posPnl ${l.posPnl}`).join(", ") || "no slots"}`);
  for (const r of receipts()) { const b = await acct(conn, r.rc); if (!b) { say(`  receipt ${r.label} ${r.rc.toBase58()}: CLOSED`); continue; }
    if (r.kind === "vault") { if (b.readUInt32LE(0) !== L.MAGIC_PVREC) { say(`  receipt ${r.label}: not a live vault receipt (magic 0x${b.readUInt32LE(0).toString(16)})`); continue; } const rc = L.parsePvReceipt(b); say(`  receipt ${r.label} ${r.rc.toBase58()}: ${rc.shares} shares, queued ${rc.pendingWithdrawShares} unlock ${rc.withdrawUnlockSlot}`); }
    else { const rc = L.parseModuleInsReceipt(b); say(`  receipt ${r.label} ${r.rc.toBase58()}: ${rc.shares} shares, queued ${rc.pendingWithdrawShares} unlock ${rc.withdrawUnlockSlot}`); } }
  const v = L.parsePvVault((await acct(conn, VAULT))!); say(`  vault ${VAULT.toBase58()}: totalShares ${v.totalShares} pending ${v.totalPendingShares}`);
  for (const s of SYMS) for (const kind of [0, 1] as const) { const pk = new PublicKey(kind ? mani.markets[s].bufPool : mani.markets[s].insPool), b = await acct(conn, pk); say(`  ${s} ${kind ? "buffer" : "insurance"} pool ${pk.toBase58()}: ${b ? `totalShares ${L.parseInsPool(b).totalShares}` : "gone"}`); }
}

(async () => {
  await L.assertCluster(conn, "devnet");
  const [cmd, ...a] = process.argv.slice(2);
  if (cmd === "keys") { for (const n of ["cranker", ...USERS]) say(`  ${n} ${userKp(n).publicKey.toBase58()}`); }
  else if (cmd === "setup") {
    await fund("cranker", 0n);
    await fund("trader", 60_000_000n); await fund("victim1", 20_000_000n); await fund("victim2", 20_000_000n);
    await fund("ins", 20_000_000n); await fund("buf", 20_000_000n); await fund("vault", 40_000_000n);
    if (!(await acct(conn, pflKey("trader").publicKey))) await pfl("trader", 40_000_000n);
    await open("trader", "BTC", "short", 4000n); await open("trader", "ETH", "long", 50000n);
    if (!(await acct(conn, pflKey("victim1").publicKey))) await pfl("victim1", 10_000_000n);
    await open("victim1", "ETH", "long", 100000n);
    for (const s of SYMS) { await insDep("ins", s, 0, 5_000_000n); await insDep("buf", s, 1, 5_000_000n); }
    await vaultDep("vault", 30_000_000n);
    await state("after the third-party setup");
  }
  else if (cmd === "fund") await fund(a[0], parseUsd(a[1]));
  else if (cmd === "pfl") await pfl(a[0], parseUsd(a[1]));
  else if (cmd === "open") await open(a[0], a[1], a[2], BigInt(a[3]));
  else if (cmd === "winddown") { for (const s of a) { const sim = await simulate(conn, cranker().publicKey, [L.startWindDown(P, { market: MK(s) })]); say(`StartWindDown ${s} simulates ${sim.name}`); if (sim.ok) await send(`op 14 StartWindDown ${s} (cranker, permissionless)`, cranker(), [L.startWindDown(P, { market: MK(s) })]); } }
  else if (cmd === "closeout") {
    for (let pass = 0; pass < 3; pass++) {
      let left = 0;
      for (const { key, p } of await allPortfolios()) for (const l of openLegs(p)) {
        const others = openLegs(p).filter((o) => !o.market.equals(l.market)).map((o) => o.market), sym = l.market.equals(MK("BTC")) ? "BTC" : "ETH";
        const variants: [string, TransactionInstruction[]][] = [
          ["plain", [L.clearDeadLeg(P, { dex: DEX, market: l.market, portfolio: key, otherMarkets: others })]],
          ["probe siblings", [...others.map((m) => L.refreshLegProbe(P, { dex: DEX, market: m, portfolio: key })), L.clearDeadLeg(P, { dex: DEX, market: l.market, portfolio: key, otherMarkets: others })]],
          ["refresh siblings", [...others.map((m) => L.refreshLeg(P, { dex: DEX, market: m, portfolio: key })), L.clearDeadLeg(P, { dex: DEX, market: l.market, portfolio: key, otherMarkets: others })]],
          ["probe self + siblings", [L.refreshLegProbe(P, { dex: DEX, market: l.market, portfolio: key }), ...others.map((m) => L.refreshLegProbe(P, { dex: DEX, market: m, portfolio: key })), L.clearDeadLeg(P, { dex: DEX, market: l.market, portfolio: key, otherMarkets: others })]],
        ];
        let done = false;
        for (const [vn, ixs] of variants) { const sim = await simulate(conn, cranker().publicKey, ixs); say(`  ClearDeadLeg ${key.toBase58()} (${nameOf(p.owner)}) ${sym} ${l.sideName} ${l.rawBasis} [${vn}] simulates ${sim.name}`);
          if (sim.ok) { await send(`op 13 ClearDeadLeg ${sym} of ${nameOf(p.owner)}'s portfolio ${key.toBase58()} [${vn}] (cranker, permissionless)`, cranker(), ixs); done = true; break; } }
        if (!done) left++;
      }
      if (left === 0) break;
    }
    await state("after closeout");
  }
  else if (cmd === "resolve") { for (const s of SYMS) { const ix = L.resolveMarket(P, { dex: DEX, market: MK(s) }), sim = await simulate(conn, cranker().publicKey, [ix]); say(`ResolveMarket ${s} simulates ${sim.name}`); if (sim.ok) await send(`op 16 ResolveMarket ${s} (cranker, permissionless)`, cranker(), [ix]); } }
  else if (cmd === "claim") {
    for (const { key, p } of await allPortfolios()) for (const l of p.legs) { const sym = l.market.equals(MK("BTC")) ? "BTC" : "ETH", ix = L.claimResolved(P, { dex: DEX, market: l.market, portfolio: key }), sim = await simulate(conn, cranker().publicKey, [ix]);
      say(`  ClaimResolved ${sym} slot of ${key.toBase58()} (${nameOf(p.owner)}; posPnl ${l.posPnl}) simulates ${sim.name}`); if (sim.ok) await send(`op 17 ClaimResolved ${sym} of ${nameOf(p.owner)}'s portfolio ${key.toBase58()} (cranker, permissionless)`, cranker(), [ix]); }
    await state("after claims");
  }
  else if (cmd === "outage-probe") {
    // what a user can do while the feeds are DEAD and the markets still Active (nothing sent: simulations only)
    const t = userKp("trader"), tp = pflKey("trader").publicKey, p = L.parsePortfolio((await acct(conn, tp))!);
    for (const amt of [1_000_000n, p.capital]) { const sim = await simulate(conn, t.publicKey, [L.withdrawCollateral(P, VA, { portfolio: tp, owner: t.publicKey, destToken: tokOf(t.publicKey), amount: amt })]);
      say(`  trader (open legs, stale oracle) WithdrawCollateral $${U(amt)} of capital $${U(p.capital)} simulates ${sim.name}`);
      const simR = await simulate(conn, t.publicKey, [...openLegs(p).map((l) => L.refreshLeg(P, { dex: DEX, market: l.market, portfolio: tp })), L.withdrawCollateral(P, VA, { portfolio: tp, owner: t.publicKey, destToken: tokOf(t.publicKey), amount: amt })]);
      say(`  trader (open legs, stale oracle) RefreshLeg x${openLegs(p).length} + WithdrawCollateral $${U(amt)} simulates ${simR.name}`); }
    const sim2 = await simulate(conn, t.publicKey, await L.oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: tp, taker: t.publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MK("ETH"), mode: L.TRADE_MODE.NETTED, takerIsLong: false, maxQty: 1000n, limitPrice: 1n }, otherLegMarkets: [MK("BTC")] }));
    say(`  trader closes 1000 ETH against the AMM on the stale mark simulates ${sim2.name}`);
    const v = userKp("vault"), vp = await vaultPrefix(v.publicKey), rc = L.parsePvReceipt((await acct(conn, vaultRc("vault").publicKey))!);
    const sim3 = await simulate(conn, v.publicKey, [...vp.ixs, L.pvRequestWithdraw(PV, { ...vp.base, receipt: vaultRc("vault").publicKey, shares: rc.shares })]);
    say(`  vault user RequestWithdrawVault (with the adapter cranks the live-mark rule asks for) simulates ${sim3.name}`);
    const sim4 = await simulate(conn, v.publicKey, [L.pvRequestWithdraw(PV, { ...vp.base, receipt: vaultRc("vault").publicKey, shares: rc.shares })]);
    say(`  vault user RequestWithdrawVault without any crank simulates ${sim4.name}`);
    for (const s of SYMS) { const sim5 = await simulate(conn, cranker().publicKey, [L.startWindDown(P, { market: MK(s) })]); say(`  StartWindDown ${s} now simulates ${sim5.name}`); }
  }
  else if (cmd === "ammexit") {
    // op 7 RequestVaultAmmExit — PERMISSIONLESS (no signer in the instruction; the cranker only pays the fee)
    const ix = L.pvRequestVaultAmmExit(PV, { vault: VAULT, vaultPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX }), sim = await simulate(conn, cranker().publicKey, [ix]);
    say(`RequestVaultAmmExit (vault op 7) simulates ${sim.name}`); if (sim.ok) await send("vault op 7 RequestVaultAmmExit (cranker pays; no signer in the instruction)", cranker(), [ix]);
  }
  else if (cmd === "exit-request") {
    const only = a[0];
    for (const r of receipts()) { if (only && !r.label.includes(only)) continue; const b = await acct(conn, r.rc); if (!b) { say(`  ${r.label}: closed`); continue; }
      if (r.kind === "vault") { if (b.readUInt32LE(0) !== L.MAGIC_PVREC) continue; const rc = L.parsePvReceipt(b); if (rc.shares === 0n || rc.pendingWithdrawShares === rc.shares) { say(`  ${r.label}: ${rc.shares} shares, ${rc.pendingWithdrawShares} queued — nothing to request`); continue; }
        await retry(`${r.label} request`, async () => { const vp = await vaultPrefix(r.owner.publicKey); const ixs = [...vp.ixs, ...(rc.pendingWithdrawShares > 0n ? [L.pvCancelWithdraw(PV, { vault: VAULT, receipt: r.rc, owner: r.owner.publicKey })] : []), L.pvRequestWithdraw(PV, { ...vp.base, receipt: r.rc, shares: rc.shares })];
          const sim = await simulate(conn, r.owner.publicKey, ixs); say(`  ${r.label}: RequestWithdrawVault ${rc.shares} simulates ${sim.name}`); if (!sim.ok) throw new Error(sim.name); return send(`${r.label}: RequestWithdrawVault of all ${rc.shares} shares (owner signs)`, r.owner, ixs, [], 1_200_000); }); }
      else { const rc = L.parseModuleInsReceipt(b); if (rc.shares === 0n || rc.pendingWithdrawShares === rc.shares) { say(`  ${r.label}: ${rc.shares} shares, ${rc.pendingWithdrawShares} queued — nothing to request`); continue; }
        const ix = L.insRequestWithdraw(INSM, { ...poolBase(r.sym!, r.kind, r.owner.publicKey, r.rc), shares: rc.shares }), sim = await simulate(conn, r.owner.publicKey, [ix]); say(`  ${r.label}: RequestWithdraw ${rc.shares} simulates ${sim.name}`);
        if (sim.ok) await send(`${r.label}: RequestWithdraw of all ${rc.shares} shares (owner signs)`, r.owner, [ix]); } }
    await state("after the exit requests");
  }
  else if (cmd === "exit") {
    const only = a[0] && a[0] !== "all" ? a[0] : undefined;
    for (const r of receipts()) { if (only && !r.label.includes(only)) continue; const b = await acct(conn, r.rc); if (!b) { say(`  ${r.label}: closed already`); continue; }
      const b0 = await bal(r.owner.publicKey);
      if (r.kind === "vault") { if (b.readUInt32LE(0) !== L.MAGIC_PVREC) { say(`  ${r.label}: not live`); continue; } const rc = L.parsePvReceipt(b), v = L.parsePvVault((await acct(conn, VAULT))!), ready = L.pvWithdrawReadySlot(v, rc);
        if (rc.shares === 0n || ready === null) { say(`  ${r.label}: ${rc.shares} shares, nothing queued`); continue; } await waitSlot(ready + 1n);
        await retry(`${r.label} withdraw`, async () => { const vp = await vaultPrefix(r.owner.publicKey), ixs = [...vp.ixs, L.pvWithdraw(PV, VA, { ...vp.base, receipt: r.rc, destToken: tokOf(r.owner.publicKey), burnShares: rc.shares })];
          const sim = await simulate(conn, r.owner.publicKey, ixs); say(`  ${r.label}: WithdrawVault ${rc.shares} simulates ${sim.name}`); if (!sim.ok) throw new Error(sim.name); return send(`${r.label}: WithdrawVault of all ${rc.shares} shares (owner signs)`, r.owner, ixs, [], 1_200_000); }); }
      else { const rc = L.parseModuleInsReceipt(b); if (rc.shares > 0n && rc.pendingWithdrawShares === 0n) { say(`  ${r.label}: nothing queued`); continue; } await waitSlot(rc.withdrawUnlockSlot + 1n);
        const ixs = [...(rc.shares > 0n ? [L.insWithdraw(INSM, VA, { ...poolBase(r.sym!, r.kind, r.owner.publicKey, r.rc), destToken: tokOf(r.owner.publicKey), burnShares: rc.shares })] : []), L.insCloseReceipt(INSM, { receipt: r.rc, owner: r.owner.publicKey })];
        const sim = await simulate(conn, r.owner.publicKey, ixs); say(`  ${r.label}: Withdraw ${rc.shares} + CloseReceipt simulates ${sim.name}`); if (sim.ok) await send(`${r.label}: Withdraw all ${rc.shares} shares + CloseReceipt (owner signs)`, r.owner, ixs); }
      const after = await acct(conn, r.rc); say(`  ${r.label}: PAID $${U((await bal(r.owner.publicKey)) - b0)}; receipt ${after ? (r.kind === "vault" && after.readUInt32LE(0) !== L.MAGIC_PVREC ? "closed (magic)" : "STILL THERE") : "closed"}`); }
    for (const { key, p } of await allPortfolios()) { if (only) break; if (key.equals(LP)) continue; const o = ownerKp(p.owner); if (!o) { say(`  portfolio ${key.toBase58()}: owner ${p.owner.toBase58()} is not a key of this bed`); continue; }
      if (openLegs(p).length || p.legs.length) { say(`  portfolio ${key.toBase58()} (${nameOf(p.owner)}): still ${p.legs.length} slot(s) — not exiting`); continue; }
      const b0 = await bal(o.publicKey), ixs = [...(p.capital > 0n ? [L.withdrawCollateral(P, VA, { portfolio: key, owner: o.publicKey, destToken: tokOf(o.publicKey), amount: p.capital })] : []), L.closeAccount(P, { account: key, authority: o.publicKey, destination: o.publicKey })];
      const sim = await simulate(conn, o.publicKey, ixs); say(`  portfolio ${key.toBase58()} (${nameOf(p.owner)}): WithdrawCollateral $${U(p.capital)} + CloseAccount simulates ${sim.name}`);
      if (sim.ok) { await send(`${nameOf(p.owner)}: WithdrawCollateral $${U(p.capital)} + CloseAccount of its portfolio ${key.toBase58()} (owner signs)`, o, ixs); say(`    PAID $${U((await bal(o.publicKey)) - b0)}`); } }
    await state("after the exits");
  }
  else if (cmd === "state") await state(a.join(" ") || "now");
  else throw new Error("usage: bv-users.ts keys | setup | fund | pfl | open | winddown | closeout | resolve | claim | exit-request | exit | state");
  process.exit(0);
})().catch((e) => { console.error("ERR", L.maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1500)); process.exit(1); });
