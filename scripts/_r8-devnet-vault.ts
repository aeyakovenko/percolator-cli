/** DEVNET ONLY (rehearsal of round 8): is the LP vault reversible for us?
 *    partial   with the cross position OPEN against the vault: a WithdrawVault of ALL our shares is refused (the open
 *              inventory's initial margin must stay), the largest burn the client computes (vaultMaxBurn) simulates
 *              OK, and $100 is really withdrawn.
 *    unwind    the way the next migration takes the LP money home: the canary and the cross are closed against the
 *              vault's ctx (reduce-only OracleAmm fills in maxFillQty slices — the vault's portfolio signs nothing),
 *              pending gains are realized, then ONE WithdrawVault burns all our shares: the receipt closes, the vault
 *              keeps only what belongs to its 1,000 dead shares. The cross / canary collateral is withdrawn too.
 *  Env: R8_NEW_MANIFEST (the devnet round-8 manifest), SOLANA_RPC_URL. */
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  assertCluster, deriveDexVault, maskSecrets, refreshLeg, withdrawCollateral, oracleAmmTradeFresh, parseMarket, parsePortfolio, parseOracleAmmCtx, parsePvVault, parsePvReceipt, pvWithdraw, pvWithdrawPayout, pvWithdrawProblem, vaultMaxBurn,
  SIDE, TRADE_MODE, type Portfolio, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, conservation, simulate, sleep, errName, pythCranker } from "./_lean-lib.js";

const cmd = process.argv[2];
if (cmd !== "partial" && cmd !== "unwind") throw new Error("usage: _r8-devnet-vault.ts partial | unwind");
const mani = readManifest(process.env.R8_NEW_MANIFEST!);
if (!String(mani.cluster).startsWith("devnet")) throw new Error("devnet manifests only");
const conn = makeConn(process.env.SOLANA_RPC_URL!), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), AMM = new PublicKey(mani.oracleAmmMatcher), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] }, fTok = getAssociatedTokenAddressSync(MINT, O);
const vi = mani.ammVault.vault, PV = new PublicKey(vi.program), VAULT = new PublicKey(vi.state), LP = new PublicKey(vi.portfolio), RC = new PublicKey(vi.receipt), CTX = new PublicKey(mani.ammVault.ctx);
const TAKERS: [string, PublicKey][] = [["canary", new PublicKey(mani.canary.portfolio)], ["userCross", new PublicKey(mani.prizes.userCross)]];
const symOf = new Map<string, string>(Object.keys(mani.markets).map((s) => [mani.markets[s].market as string, s]));
const say = (l: string) => console.log(maskSecrets(l));
const pfl = async (k: PublicKey) => parsePortfolio((await acct(conn, k))!);
const open = (p: Portfolio) => p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
const bal = () => conn.getTokenAccountBalance(fTok).then((b) => BigInt(b.value.amount));
const send = async (label: string, ixs: TransactionInstruction[]) => { await assertCluster(conn, "devnet"); const s = await sendTx(conn, funder, ixs, [], 900_000); say(`    tx ${label}: ${s}`); return s; };
/** counterparties first (their loss pays the vault's gain), then the vault's own legs; + the withdraw's base arguments */
async function refreshed() {
  const ixs: TransactionInstruction[] = [];
  for (const [, k] of TAKERS) for (const l of open(await pfl(k))) ixs.push(refreshLeg(P, { dex: DEX, market: l.market, portfolio: k }));
  const lp = await pfl(LP), markets = open(lp).map((l) => l.market);
  for (const m of markets) ixs.push(refreshLeg(P, { dex: DEX, market: m, portfolio: LP }));
  return { ixs, lp, base: { vault: VAULT, receipt: RC, owner: O, vaultPortfolio: LP, percolatorProgram: P, openLegMarkets: markets, destToken: fTok } };
}
const view = async () => { const v = parsePvVault((await acct(conn, VAULT))!), rb = await acct(conn, RC), rc = rb ? parsePvReceipt(rb) : null, lp = await pfl(LP); return { v, rc, lp, nav: lp.capital + lp.totalLockedMm }; };

(async () => {
  await assertCluster(conn, "devnet");
  const a = await view(), slot = BigInt(await conn.getSlot("confirmed"));
  if (!a.rc) throw new Error("our vault receipt is closed already");
  say(`vault ${VAULT.toBase58()}: NAV $${U(a.nav)} (capital $${U(a.lp.capital)} + locked $${U(a.lp.totalLockedMm)}), initial margin of the open inventory $${U(a.lp.totalIm)}, totalShares ${a.v.totalShares}; our receipt ${RC.toBase58()} holds ${a.rc.shares} (= $${U(pvWithdrawPayout(a.rc.shares, a.v.totalShares, a.lp))}); legs [${open(a.lp).map((l) => `${l.sideName} ${l.rawBasis} ${symOf.get(l.market.toBase58())}`).join(", ") || "flat"}]`);
  const lock = pvWithdrawProblem(a.v, a.rc, 1n, slot);
  if (lock) throw new Error(`the receipt is still locked (${lock.why}): wait`);
  if (cmd === "partial") {
    const r = await refreshed(), mb = vaultMaxBurn(a.v, r.lp, a.rc.shares);
    const all = await simulate(conn, O, [...r.ixs, pvWithdraw(PV, VA, { ...r.base, burnShares: a.rc.shares })]);
    const max = await simulate(conn, O, [...r.ixs, pvWithdraw(PV, VA, { ...r.base, burnShares: (mb.burn * 995n) / 1000n })]);
    say(`  ${!all.ok ? "OK  " : "FAIL"} WithdrawVault of ALL ${a.rc.shares} shares with the inventory open simulates ${all.name} (refused: the initial margin must stay)`);
    say(`  ${max.ok ? "OK  " : "FAIL"} the largest burn the client computes (vaultMaxBurn ${mb.burn} shares = $${U(mb.payout)} of the $${U(a.nav)} NAV, free excess $${U(mb.freeExcess)}; sent at 99.5 % of it for the mark's drift) simulates ${max.name}`);
    const burn = (100_000_000n * a.v.totalShares) / a.nav, before = await bal(), r2 = await refreshed();
    const sig = await send("vault.partial-withdraw", [...r2.ixs, pvWithdraw(PV, VA, { ...r2.base, burnShares: burn })]);
    const got = (await bal()) - before, b = await view();
    say(`  ${got >= 99_900_000n && got <= 100_100_000n && b.rc!.shares === a.rc.shares - burn ? "OK  " : "FAIL"} WithdrawVault of ${burn} shares with the cross position open paid $${U(got)} (${sig}); the receipt keeps ${b.rc!.shares} shares, NAV $${U(b.nav)}`);
    if (all.ok || !max.ok) process.exitCode = 1;
  } else {
    const ctx = parseOracleAmmCtx((await acct(conn, CTX))!);
    for (const [name, k] of TAKERS) for (let i = 0; i < 80; i++) {
      const l = open(await pfl(k))[0]; if (!l) break;
      const s = symOf.get(l.market.toBase58())!, m = parseMarket((await acct(conn, l.market))!), slotC = ctx.slots.find((x) => x.marketId === m.marketId)!, q = l.rawBasis < slotC.maxFillQty ? l.rawBasis : slotC.maxFillQty, long = l.side === SIDE.LONG;
      try { await send(`unwind.${name}.${s}.${l.rawBasis}`, await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: k, taker: O, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: l.market, mode: TRADE_MODE.CLOSE, takerIsLong: long, maxQty: q, limitPrice: long ? 1n : m.markPrice * 2n } })); }
      catch (e) { say(`    retry ${name} ${s} (${errName(e)})`); const e2 = mani.pythOracle.markets[s];
        await pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(mani.markets[s].adapterCfg), percolator: P, market: l.market, feedId: e2.feedId, symbol: s, shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "r8v", log: () => undefined }).crank().catch(() => undefined); await sleep(1500); }
    }
    // gains left pending on flat slots are realized by a RefreshLeg (a withdrawal forfeits what is not realized)
    for (const k of [...TAKERS.map(([, x]) => x), LP]) for (let i = 0; i < 4; i++) { const pend = (await pfl(k)).legs.filter((l) => l.side === SIDE.FLAT && l.posPnl > 0n); if (!pend.length) break; await send("unwind.realize", pend.map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: k }))); }
    const b = await view();
    if (open(b.lp).length || b.lp.legs.some((l) => l.posPnl > 0n)) throw new Error(`the vault's portfolio is not flat and settled: [${open(b.lp).map((l) => `${l.sideName} ${l.rawBasis}`).join(", ")}]`);
    say(`  OK   canary and cross closed against the vault's ctx: the vault's portfolio is flat, capital $${U(b.lp.capital)}, locked $${U(b.lp.totalLockedMm)}, no pending gain`);
    const before = await bal(), want = pvWithdrawPayout(b.rc!.shares, b.v.totalShares, b.lp);
    const sig = await send("unwind.vault-withdraw-all", [pvWithdraw(PV, VA, { vault: VAULT, receipt: RC, owner: O, vaultPortfolio: LP, percolatorProgram: P, destToken: fTok, burnShares: b.rc!.shares })]);
    const got = (await bal()) - before, c = await view();
    say(`  ${got === want && c.rc === null ? "OK  " : "FAIL"} WithdrawVault of ALL ${b.rc!.shares} shares paid $${U(got)} (= floor(shares x NAV / totalShares) $${U(want)}; ${sig}); the receipt is closed (rent back); the vault keeps $${U(c.nav)} for its ${c.v.totalShares} dead shares`);
    for (const [name, k] of TAKERS) { const p = await pfl(k); if (p.capital > 0n) { await send(`unwind.withdraw.${name}`, [withdrawCollateral(P, VA, { portfolio: k, owner: O, destToken: fTok, amount: p.capital })]); say(`  ${name}: $${U(p.capital)} back to the wallet`); } }
    if (got !== want || c.rc !== null) process.exitCode = 1;
  }
  say(`conservation: ${(await conservation(conn, P, DEX)).line}`);
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1200)); process.exit(1); });
