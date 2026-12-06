/** MAINNET round-4 UNWIND (percolator-lean e3e534d, adminless markets): get every prize dollar of ours back into the
 *  funder wallet and leave both r4 markets RESOLVED, so that every third party withdraws with instructions that need
 *  nobody but themselves. The programs are not upgraded and not touched; nothing here needs an admin.
 *
 *  DRY by default: reads mainnet, plans, SIMULATES every transaction against the live state (sigVerify off) and prints
 *  the report. Nothing is sent, no keypair file is opened, no manifest is written.
 *    --live            send on MAINNET (needs CONFIRM_MAINNET=yes; genesis hash asserted; the funder key must be the
 *                      on-chain owner of the prize accounts)
 *    --phase=p1|p2|p3  one phase (default: all three, in this order)
 *    --wait            (with --live, p2) poll until the oracle is stale instead of reporting the wait and stopping
 *  Every phase derives what is left to do from CHAIN STATE ONLY: an interrupted run is simply started again.
 *
 *  P1  no keeper stop needed
 *      - WithdrawInsurance of OUR receipts on both markets (burn only our shares). On a market with open interest the
 *        program wants insFronted == 0, adl == ADL_ONE on both sides and the 160-slot deposit cooldown (118 otherwise).
 *        A market's closes below are NOT sent while our receipt on it still holds shares (a dust-ADL pin is healed
 *        with our own legs: scripts/lean-mainnet-r5-fronting.ts --only=migrate, src/lean/adl-heal.ts).
 *      - WithdrawCollateral of every flat portfolio of ours (the vault portfolio). The matcher-bound LP keeps, while a
 *        market it quotes is ACTIVE, max(LP_KEEP_USD, the equity under which the OracleAmm would reject a hunter's
 *        exit with 603): third-party open interest notional x nMarkets x 1e4 / maxUtilBps x KEEP_NOTIONAL_BPS.
 *        LP_EXIT_COVER=0 drops that cover (then only LP_KEEP_USD stays and most hunters have NO exit until P2).
 *      - `Trade mode=1` closes between OUR long and OUR short legs (both owners sign). Whatever part of our legs is the
 *        counterparty of THIRD-PARTY legs cannot be closed without their signature: it stays open until the wind-down.
 *      - WithdrawCollateral of the legged portfolios down to max(RESIDUAL_IM_MULT x IM, KEEP_NOTIONAL_BPS of the
 *        residual legs' notional): with >= 100 % of the notional a long can never go bankrupt, so the hunters' winnings
 *        against it stay fully backed whatever the price does until the wind-down.
 *  P2  wind-down — needs the ORACLE TO GO STALE: the operator stops the r4 keepers first (this script never does):
 *        touch ~/.lean-r4-keepers.pause; kill the two quote keepers (lock files $TMPDIR/lean-quote-keeper-<market>.lock)
 *        AND disable the two `lean-r4-crank-cron.sh` crontab lines (the lazy crank pushes Pyth at 1/3 of the window).
 *      - StartWindDown (e3e534d Program.lean:2035-2050): any signer, ONLY when `slot - lastOracleSlot > maxStaleness`
 *        (105 oracleNotStale before). First accepted slot = lastOracleSlot + maxStaleness + 1. The adapter crank is
 *        permissionless: ANY crank by anyone restarts the wait (the timing is recomputed from chain on every run).
 *      - after windDownSlot + exitWindow: permissionless ForceClosePair (op 15, no signer) long-vs-short until oi = 0,
 *        ClearDeadLeg for a leg on a side whose oi is already 0.
 *      - ResolveMarket (no signer), ClaimResolved for every flat leg with posPnl (ours AND third parties'), SweepSurplus.
 *  P3  drain + close what is ours: realize, WithdrawCollateral of everything, CloseAccount (portfolios, empty receipts),
 *      the oracle key's SOL (only once every market is resolved; ORACLE_KEYPAIR), final wallet balance, and the proof
 *      that every third-party portfolio / receipt is withdrawable (simulated with THEIR owner as the unsigned signer).
 *  V == SPL == C + I + R + S + Rew is checked before and after every phase and on the post-state of every simulation.
 *
 *  Env: SOLANA_RPC_URL, LEAN_MANIFEST (lean-mainnet-r4.json), FUNDER_KEYPAIR (~/.config/solana/id.json; --live only),
 *       ORACLE_KEYPAIR (~/.config/solana/lean-mainnet-r4-oracle.json; --live p3 only, optional),
 *       RESIDUAL_IM_MULT (3), KEEP_NOTIONAL_BPS (11000), LP_KEEP_USD (25), LP_EXIT_COVER (1; 0 = keep only LP_KEEP_USD),
 *       OUR_EXTRA_OWNERS ("name=pubkey[=keypairPath],..." — further keys of ours that the manifest does not name, e.g.
 *       the liquidator / reward bidder; the keypair path is opened with --live only), CONFIRM_MAINNET=yes. */
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  assertMainnet, manifestCluster, ADL_ONE, SIDE, TRADE_MODE, STATUS, openLegs, parseDex, parseMarket, parsePortfolio, snapshotDex, discoverBidReceipts, leanErrorName,
  withdrawCollateral, withdrawInsurance, refreshLeg, trade, closeAccount, clearDeadLeg, forceClosePair, startWindDown, resolveMarket, claimResolved, sweepSurplus,
  withLegRefresh, insWithdrawReadyAt, maskSecrets, parseOracleAmmCtx, oracleAmmSlotFor, oracleAmmTradeFresh, lpExitKeep, IX,
  windDownTiming, slotsToSeconds, pendingLegPnl, notionalAtMark, planOwnCloses, residualKeep, withdrawable, planWindDownE3, marketPhase, receiptPayout,
  type Market, type Portfolio, type InsReceipt, type VaultAccounts, type PlanLeg, type AdlMarketState,
} from "../src/lean/index.js";
import { HOME, U, mask, parseUsd, loadKp, makeConn, sendTx, readManifest, Checks, deriveDexVault, sleep } from "./_r4-eth-lib.js";

const argv = process.argv.slice(2);
const LIVE = argv.includes("--live"), WAIT = argv.includes("--wait");
const PHASE = argv.find((a) => a.startsWith("--phase="))?.slice(8) ?? "all";
if (!["p1", "p2", "p3", "all"].includes(PHASE)) throw new Error("--phase must be p1 | p2 | p3 (default: all)");
for (const a of argv) if (!["--live", "--wait"].includes(a) && !a.startsWith("--phase=")) throw new Error(`unknown argument ${a}`);
const env = (k: string, d: string) => (process.env[k] === undefined || process.env[k] === "" ? d : process.env[k]!);
if (!process.env.SOLANA_RPC_URL) throw new Error("set SOLANA_RPC_URL");
if (LIVE && process.env.CONFIRM_MAINNET !== "yes") throw new Error("--live sends on MAINNET: set CONFIRM_MAINNET=yes");
const conn = makeConn(process.env.SOLANA_RPC_URL);
const MANI_PATH = env("LEAN_MANIFEST", "lean-mainnet-r4.json");
const M = readManifest(MANI_PATH);
if ((manifestCluster(M) ?? "mainnet") !== "mainnet") throw new Error(`manifest ${MANI_PATH} is not a mainnet manifest`);
if (M.round !== 4 || M.commit !== "e3e534d") throw new Error(`manifest ${MANI_PATH} is not the round-4 e3e534d manifest (round ${M.round}, commit ${M.commit})`);
const P = new PublicKey(M.percolator), DEX = new PublicKey(M.dex), MINT = new PublicKey(M.usdc), RM = new PublicKey(M.rewardModule);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const AMM = new PublicKey(M.ammVault?.matcherProgram ?? M.oracleAmmMatcher);
const IM_MULT = BigInt(env("RESIDUAL_IM_MULT", "3")), KEEP_NOTIONAL_BPS = BigInt(env("KEEP_NOTIONAL_BPS", "11000")), LP_KEEP = parseUsd(env("LP_KEEP_USD", "25"));
const LP_EXIT_COVER = env("LP_EXIT_COVER", "1") !== "0";
if (KEEP_NOTIONAL_BPS < 10_000n) throw new Error("KEEP_NOTIONAL_BPS < 10000 would leave a leg that faces third parties able to go bankrupt");
const SYMS: Record<string, string> = Object.fromEntries(Object.entries(M.markets ?? {}).map(([s, v]: [string, any]) => [v.market, s]));
const sym = (mk: PublicKey | string) => SYMS[String(mk)] ?? `${String(mk).slice(0, 6)}…`;
const short = (k: PublicKey | string) => `${String(k).slice(0, 8)}…`;
const ck = new Checks();
const big = (_: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);
void big;

// ------------------------------------------------------------------ who we are (DRY: public keys only, read from chain / manifest)
let OWNER: PublicKey;                       // on-chain owner of the prize accounts == the funder
let fTok: PublicKey;                        // the funder's USDC token account: every withdrawal lands here
const ours = new Map<string, { name: string; kp: Keypair | null }>();
const isOurs = (k: PublicKey) => ours.has(k.toBase58());
const ORACLE_KEY: string | undefined = M.pythOracle?.markets?.BTC?.operatorOracleAuth ?? M.oracleAuth;
async function identify() {
  const vb = await conn.getAccountInfo(new PublicKey(M.prizes.vaultPortfolio), "confirmed");
  const onChainOwner = vb ? parsePortfolio(Buffer.from(vb.data)).owner : M.noAdmin?.upgradeAuthorityKept ? new PublicKey(M.noAdmin.upgradeAuthorityKept) : null;
  if (!onChainOwner) throw new Error("cannot determine the prize owner: the vault portfolio is closed and the manifest has no noAdmin.upgradeAuthorityKept");
  if (LIVE) {
    const funder = loadKp(env("FUNDER_KEYPAIR", `${HOME}/.config/solana/id.json`));
    if (!funder.publicKey.equals(onChainOwner)) throw new Error(`FUNDER_KEYPAIR ${funder.publicKey.toBase58()} is not the on-chain owner of the prize accounts (${onChainOwner.toBase58()})`);
    ours.set(onChainOwner.toBase58(), { name: "funder", kp: funder });
  } else ours.set(onChainOwner.toBase58(), { name: "funder", kp: null });
  OWNER = onChainOwner; fTok = getAssociatedTokenAddressSync(MINT, OWNER);
  // other keys of ours named by the manifest: a portfolio / receipt counts as OURS only by its on-chain owner
  const smoke = M.ethExpansion?.smokeTaker;
  if (smoke?.owner) {
    const f = String(smoke.keyFile ?? "").replace("<manifest>", MANI_PATH);
    ours.set(smoke.owner, { name: "smoke taker", kp: LIVE && f && fs.existsSync(f) ? loadKp(f) : null });
  }
  if (ORACLE_KEY) {
    const f = env("ORACLE_KEYPAIR", `${HOME}/.config/solana/lean-mainnet-r4-oracle.json`);
    let kp: Keypair | null = null;
    if (LIVE && fs.existsSync(f)) { kp = loadKp(f); if (kp.publicKey.toBase58() !== ORACLE_KEY) kp = null; }
    ours.set(ORACLE_KEY, { name: "oracle key", kp });
  }
  for (const item of env("OUR_EXTRA_OWNERS", "").split(",").map((x) => x.trim()).filter(Boolean)) {
    const [name, pk, file] = item.split("=");
    const key = new PublicKey(pk).toBase58();
    let kp: Keypair | null = null;
    if (LIVE && file && fs.existsSync(file)) { kp = loadKp(file); if (kp.publicKey.toBase58() !== key) throw new Error(`OUR_EXTRA_OWNERS ${name}: ${file} is not the keypair of ${key}`); }
    if (!ours.has(key)) ours.set(key, { name, kp });
  }
}
const signerOf = (k: PublicKey): Keypair => {
  const o = ours.get(k.toBase58());
  if (!o?.kp) throw new Error(`no keypair loaded for ${k.toBase58()} (${o?.name ?? "not ours"})`);
  return o.kp;
};
const signable = (k: PublicKey) => !LIVE ? isOurs(k) : !!ours.get(k.toBase58())?.kp;

// ------------------------------------------------------------------ state
interface PRow { key: PublicKey; p: Portfolio; lamports: number; ours: boolean; name: string }
interface MRow { key: PublicKey; m: Market; sym: string }
interface RRow { key: PublicKey; r: InsReceipt; lamports: number; ours: boolean }
interface State { slot: bigint; dex: ReturnType<typeof parseDex>; spl: bigint; markets: MRow[]; portfolios: PRow[]; receipts: RRow[] }
const PNAMES: Record<string, string> = {};
for (const [k, n] of [[M.prizes?.vaultPortfolio, "vault portfolio"], [M.prizes?.userCross ?? M.prizes?.userLong, "userCross"], [M.ammVault?.lpPortfolio, "AMM LP"], [M.ethExpansion?.smokeTaker?.portfolio, "smoke taker"], [M.counterpartyShort, "counterparty (retired)"]] as [string | undefined, string][]) if (k) PNAMES[k] = n;
async function load(): Promise<State> {
  const [s, slot] = await Promise.all([snapshotDex(conn, P, DEX), conn.getSlot("confirmed")]);
  return {
    slot: BigInt(slot), dex: s.dex, spl: s.vaultTokenBalance,
    markets: s.markets.map((x) => ({ key: x.address, m: x.data, sym: sym(x.address) })).sort((a, b) => (a.m.marketId < b.m.marketId ? -1 : 1)),
    portfolios: s.portfolios.map((x) => ({ key: x.address, p: x.data, lamports: x.lamports, ours: isOurs(x.data.owner), name: PNAMES[x.address.toBase58()] ?? `portfolio ${short(x.address)}` })),
    receipts: s.receipts.map((x) => ({ key: x.address, r: x.data, lamports: x.lamports, ours: isOurs(x.data.owner) })),
  };
}
const mktOf = (s: State, k: PublicKey) => s.markets.find((x) => x.key.equals(k));
const adlOf = (m: Market): AdlMarketState => ({ oiLong: m.oiLong, oiShort: m.oiShort, rawLong: m.rawBasisLong, rawShort: m.rawBasisShort });
const isEmpty = (m: Market) => m.oiLong === 0n && m.oiShort === 0n && m.rawBasisLong === 0n && m.rawBasisShort === 0n;
const legsOn = (s: State, mk: PublicKey, side: number, pred: (r: PRow) => boolean = () => true): (PlanLeg & { row: PRow })[] =>
  s.portfolios.filter(pred).flatMap((r) => r.p.legs.filter((l) => l.market.equals(mk) && l.side === side && l.rawBasis > 0n).map((l) => ({ key: r.key.toBase58(), raw: l.rawBasis, row: r })));
const legsStr = (p: Portfolio) => openLegs(p).map((l) => `${l.sideName} ${l.rawBasis}@${sym(l.market)}`).join(", ") || "flat";
const conserved = (d: ReturnType<typeof parseDex>, spl: bigint) => d.vaultBalance === spl && spl === d.totalCapital + d.totalInsurance + d.totalResidual + d.totalSurplus + d.totalRewards;
const consLine = (d: ReturnType<typeof parseDex>, spl: bigint) => `V=$${U(d.vaultBalance)} SPL=$${U(spl)} C=$${U(d.totalCapital)} I=$${U(d.totalInsurance)} R=$${U(d.totalResidual)} S=$${U(d.totalSurplus)} Rew=$${U(d.totalRewards)}`;
/** V == SPL == C + I + R + S + Rew from ONE getMultipleAccountsInfo (same slot). */
async function conservation(tag: string) {
  const r = await conn.getMultipleAccountsInfoAndContext([DEX, V.vault], "confirmed");
  const d = parseDex(Buffer.from(r.value[0]!.data)), spl = Buffer.from(r.value[1]!.data).readBigUInt64LE(64);
  ck.ok(conserved(d, spl), `conservation ${tag} @slot ${r.context.slot}: ${consLine(d, spl)}`);
}
async function tokenBalance(k: PublicKey): Promise<bigint | null> { const a = await conn.getAccountInfo(k, "confirmed"); return a && a.data.length >= 72 ? Buffer.from(a.data).readBigUInt64LE(64) : null; }

// ------------------------------------------------------------------ simulate / send
interface Sim { ok: boolean; code: number | null; name: string; cu: number; post: Map<string, Buffer | null>; bytes: number; conserved: boolean | null }
/** simulateTransaction WITHOUT signatures (sigVerify off) against the live state, fee payer = the funder's public key.
 *  Returns the post-state of `watch` (+ DEX and its SPL vault, on which conservation is re-checked). Sends nothing. */
async function simulate(ixs: TransactionInstruction[], watch: PublicKey[] = []): Promise<Sim> {
  const keys = [DEX, V.vault, ...watch.filter((k) => !k.equals(DEX) && !k.equals(V.vault))];
  const tx = new Transaction({ feePayer: OWNER, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs);
  let bytes = 0;
  try { const msg = tx.compileMessage(); bytes = msg.serialize().length + 1 + 64 * msg.header.numRequiredSignatures; } catch { bytes = 9999; }
  const post = new Map<string, Buffer | null>();
  if (bytes > 1232) return { ok: false, code: null, name: `transaction too large (${bytes} B > 1232)`, cu: 0, post, bytes, conserved: null };
  let r;
  try { r = (await conn.simulateTransaction(tx, undefined, keys)).value; }
  catch (e) { return { ok: false, code: null, name: mask(String((e as Error)?.message ?? e)).replace(/\s+/g, " ").slice(0, 200), cu: 0, post, bytes, conserved: null }; }
  const cu = r.unitsConsumed ?? 0;
  if (r.err) {
    const ie = (r.err as any).InstructionError;
    if (ie && typeof ie[1] === "object" && "Custom" in ie[1]) return { ok: false, code: ie[1].Custom, name: `ix#${ie[0]} ${ie[1].Custom} ${leanErrorName(ie[1].Custom)}`, cu, post, bytes, conserved: null };
    return { ok: false, code: null, name: JSON.stringify(r.err), cu, post, bytes, conserved: null };
  }
  (r.accounts ?? []).forEach((a, i) => post.set(keys[i].toBase58(), a ? Buffer.from(a.data[0], "base64") : null));
  const d = post.get(DEX.toBase58()), v = post.get(V.vault.toBase58());
  const cons = d && v ? conserved(parseDex(d), v.readBigUInt64LE(64)) : null;
  return { ok: true, code: null, name: "OK", cu, post, bytes, conserved: cons };
}
const postTok = (s: Sim, k: PublicKey) => { const b = s.post.get(k.toBase58()); return b && b.length >= 72 ? b.readBigUInt64LE(64) : null; };
const postPfl = (s: Sim, k: PublicKey) => { const b = s.post.get(k.toBase58()); try { return b ? parsePortfolio(b) : null; } catch { return null; } };
const postMkt = (s: Sim, k: PublicKey) => { const b = s.post.get(k.toBase58()); try { return b ? parseMarket(b) : null; } catch { return null; } };

let armed = false, txCount = 0;
const sigs: [string, string][] = [];
/** THE ONLY SIGNING PATH: --live + CONFIRM_MAINNET=yes + mainnet genesis asserted; simulated first, sent only when the simulation passes. */
async function send(label: string, ixs: TransactionInstruction[], signers: PublicKey[] = []): Promise<boolean> {
  if (!LIVE || !armed) throw new Error(`refusing to send "${label}": DRY run or cluster not asserted`);
  const pre = await simulate(ixs);
  if (!pre.ok) { ck.ok(false, `${label}: pre-send simulation failed (${pre.name}) — NOT sent`); return false; }
  const funder = signerOf(OWNER);
  const sig = await sendTx(conn, funder, ixs, signers.map(signerOf), Math.min(1_400_000, Math.max(200_000, pre.cu * 2)));
  txCount++; sigs.push([label, sig]); console.log(`    tx ${label}: ${sig}`);
  // RPC read lag: do not go on before the node we read from has passed the slot this transaction landed in
  for (let j = 0; j < 40; j++) { const st = (await conn.getSignatureStatus(sig).catch(() => null))?.value; if (st?.slot && (await conn.getSlot("confirmed")) > st.slot) break; await sleep(300); }
  return true;
}
const fresh = async (ixs: TransactionInstruction[]) => (await withLegRefresh(conn, ixs, { percolator: P, matcher: AMM })).instructions;
/** RefreshLeg (market ACTIVE / WINDDOWN) or ClaimResolved (RESOLVED) for every FLAT leg of `row` that still carries posPnl. Permissionless. */
function realizeIxs(s: State, row: PRow): TransactionInstruction[] {
  const out: TransactionInstruction[] = [];
  for (const l of row.p.legs) {
    if (l.side !== SIDE.FLAT) continue;
    const mk = mktOf(s, l.market); if (!mk) continue;
    if (mk.m.status === STATUS.RESOLVED) out.push(claimResolved(P, { dex: DEX, market: l.market, portfolio: row.key }));
    else if (mk.m.status !== STATUS.TOMBSTONED && l.posPnl > 0n) out.push(refreshLeg(P, { dex: DEX, market: l.market, portfolio: row.key }));
  }
  return out;
}
const ataIx = async (owner: PublicKey) => { const ata = getAssociatedTokenAddressSync(MINT, owner, true); return (await conn.getAccountInfo(ata, "confirmed")) ? [] : [createAssociatedTokenAccountIdempotentInstruction(OWNER, ata, owner, MINT)]; };

// ------------------------------------------------------------------ overview
function pendingOf(s: State, row: PRow) {
  let gain = 0n, loss = 0n, pos = 0n;
  for (const l of row.p.legs) {
    pos += l.posPnl;
    const mk = mktOf(s, l.market); if (!mk || l.side === SIDE.FLAT) continue;
    const x = pendingLegPnl(l.rawBasis, l.entryK, l.side === SIDE.LONG ? mk.m.kLong : mk.m.kShort);
    if (x > 0n) gain += x; else loss += -x;
  }
  return { gain, loss, pos };
}
/** min(1, (R + collectible pending losses) / (P+ + pending gains)) per market: what a winner's claim pays once every leg is settled. */
function haircut(s: State, mk: MRow): { num: bigint; den: bigint } {
  let R = mk.m.realizedPool, Pp = mk.m.totalPosPnl;
  for (const row of s.portfolios) for (const l of row.p.legs) {
    if (!l.market.equals(mk.key) || l.side === SIDE.FLAT) continue;
    const x = pendingLegPnl(l.rawBasis, l.entryK, l.side === SIDE.LONG ? mk.m.kLong : mk.m.kShort);
    if (x > 0n) Pp += x; else { const can = l.posPnl + row.p.capital + l.lockedMm; R += -x < can ? -x : can; }
  }
  return Pp === 0n || R >= Pp ? { num: 1n, den: 1n } : { num: R, den: Pp };
}
function expectedOf(s: State, row: PRow): bigint {
  const { gain, loss, pos } = pendingOf(s, row);
  let h = { num: 1n, den: 1n };
  for (const l of row.p.legs) { const mk = mktOf(s, l.market); if (!mk) continue; const x = haircut(s, mk); if (x.num * h.den < h.num * x.den) h = x; }
  const base = row.p.capital + row.p.totalLockedMm;
  return (base > loss ? base - loss : 0n) + ((pos + gain) * h.num) / h.den;
}
async function overview(s: State) {
  console.log(`\n[state @slot ${s.slot}] ${consLine(s.dex, s.spl)}`);
  for (const mk of s.markets) {
    const m = mk.m, h = haircut(s, mk);
    console.log(`  market ${mk.sym} ${mk.key.toBase58()} (id ${m.marketId}): ${m.statusName}, mark $${U(m.markPrice)}, oi ${m.oiLong}/${m.oiShort}, rawBasis ${m.rawBasisLong}/${m.rawBasisShort}, adl ${m.adlLong === ADL_ONE && m.adlShort === ADL_ONE ? "ONE/ONE" : `${m.adlLong}/${m.adlShort}`}, activeLegs ${m.activeLegs}, insurance $${U(m.insurance)} (${m.totalInsShares} shares, fronted ${m.insFronted}, maxFrontBps ${m.maxFrontBps}), R $${U(m.realizedPool)} P+ $${U(m.totalPosPnl)}, rewards $${U(m.rewardAccrued)}, admin ${m.marketAdmin ? m.marketAdmin.toBase58() : "NONE"}, winner payout ratio once settled ${h.den === 1n ? "100%" : `${(Number(h.num) / Number(h.den) * 100).toFixed(4)}%`}`);
  }
  const mine = s.portfolios.filter((r) => r.ours), theirs = s.portfolios.filter((r) => !r.ours);
  console.log(`  OUR portfolios (owner on chain ∈ {${[...ours.entries()].map(([k, v]) => `${v.name} ${short(k)}`).join(", ")}}):`);
  for (const r of mine) { const pd = pendingOf(s, r); console.log(`    ${r.name} ${r.key.toBase58()}: capital $${U(r.p.capital)} + locked $${U(r.p.totalLockedMm)}, IM $${U(r.p.totalIm)}, legs [${legsStr(r.p)}]${pd.pos ? `, posPnl $${U(pd.pos)}` : ""}${pd.gain ? `, unsettled gain $${U(pd.gain)}` : ""}${pd.loss ? `, unsettled loss $${U(pd.loss)}` : ""}${r.p.matcherCtx.equals(PublicKey.default) ? "" : " [matcher-bound]"} -> expected $${U(expectedOf(s, r))}`); }
  for (const r of s.receipts.filter((x) => x.ours)) { const mk = mktOf(s, r.r.market)!; console.log(`    insurance receipt ${r.key.toBase58()} on ${mk.sym}: ${r.r.shares} of ${mk.m.totalInsShares} shares = $${U(receiptPayout(r.r.shares, mk.m.insurance, mk.m.totalInsShares))}`); }
  const tCap = theirs.reduce((a, r) => a + r.p.capital + r.p.totalLockedMm, 0n), tPnl = theirs.reduce((a, r) => a + r.p.legs.reduce((b, l) => b + l.posPnl, 0n), 0n);
  console.log(`  THIRD-PARTY portfolios: ${theirs.length} (${theirs.filter((r) => r.p.capital + r.p.totalLockedMm > 0n).length} with collateral, ${theirs.filter((r) => openLegs(r.p).length).length} with open legs): collateral $${U(tCap)}, booked posPnl $${U(tPnl)}`);
  for (const r of theirs.filter((x) => openLegs(x.p).length || x.p.legs.some((l) => l.posPnl > 0n))) { const pd = pendingOf(s, r); console.log(`    ${short(r.key)} owner ${short(r.p.owner)}: capital $${U(r.p.capital)} + locked $${U(r.p.totalLockedMm)}, legs [${legsStr(r.p)}]${pd.pos ? `, posPnl $${U(pd.pos)}` : ""}${pd.gain ? `, unsettled gain $${U(pd.gain)}` : ""}${pd.loss ? `, unsettled loss $${U(pd.loss)}` : ""}`); }
  for (const r of s.receipts.filter((x) => !x.ours)) { const mk = mktOf(s, r.r.market)!; console.log(`    third-party insurance receipt ${short(r.key)} owner ${short(r.r.owner)} on ${mk.sym}: ${r.r.shares} shares = $${U(receiptPayout(r.r.shares, mk.m.insurance, mk.m.totalInsShares))}`); }
}

// ====================================================================== P1
interface P1Result { recovered: bigint; after: State }
async function p1(s0: State): Promise<P1Result> {
  console.log(`\n[P1: insurance receipts, flat portfolios, our own bilateral closes, residual collateral — no keeper stop needed]`);
  let s = s0, recovered = 0n;
  const wallet0 = (await tokenBalance(fTok)) ?? 0n;
  const mkAta = (await conn.getAccountInfo(fTok, "confirmed")) ? [] : [createAssociatedTokenAccountIdempotentInstruction(OWNER, fTok, OWNER, MINT)];

  // ---- what a matcher-bound LP of ours keeps while a market it quotes is ACTIVE: the hunters' exit through the vault
  const lpKeep = new Map<string, bigint>(), lpCtx = new Map<string, ReturnType<typeof parseOracleAmmCtx>>();
  for (const row of s.portfolios.filter((x) => x.ours && !x.p.matcherCtx.equals(PublicKey.default))) {
    let keep = s.markets.some((x) => x.m.status === STATUS.ACTIVE) ? LP_KEEP : 0n;
    const ci = await conn.getAccountInfo(row.p.matcherCtx, "confirmed");
    try {
      const ctx = parseOracleAmmCtx(Buffer.from(ci!.data)); lpCtx.set(row.key.toBase58(), ctx);
      let third = 0n;
      for (const mk of s.markets.filter((x) => x.m.status === STATUS.ACTIVE && ctx.allowedMarkets.includes(x.m.marketId))) {
        const sumN = (side: number) => legsOn(s, mk.key, side, (r) => !r.ours).reduce((a, x) => a + notionalAtMark(x.raw, mk.m.markPrice), 0n);
        const a = sumN(SIDE.LONG), b = sumN(SIDE.SHORT); third += a > b ? a : b;
      }
      const cover = LP_EXIT_COVER ? lpExitKeep(third, BigInt(ctx.allowedMarkets.length), ctx.maxUtilBps, KEEP_NOTIONAL_BPS) : 0n;
      if (cover > keep) keep = cover;
      console.log(`  ${row.name} ${short(row.key)}: bound to OracleAmm ctx ${short(row.p.matcherCtx)} (maxUtilBps ${ctx.maxUtilBps} over ${ctx.allowedMarkets.length} markets); third-party open interest it can be asked to take over: $${U(third)} -> keeps $${U(keep)} while a market is ACTIVE${LP_EXIT_COVER ? "" : " (LP_EXIT_COVER=0: hunters larger than that have NO exit through the vault until the wind-down)"}`);
    } catch { ck.note(`${row.name} ${short(row.key)}: matcher ctx ${short(row.p.matcherCtx)} is not a readable OracleAmm ctx — keeps LP_KEEP_USD only`); }
    lpKeep.set(row.key.toBase58(), keep);
  }
  const insuranceOut = new Set<string>();
  // ---- A + B: independent of every leg: our insurance receipts, then every FLAT portfolio of ours
  const ab: { label: string; ixs: TransactionInstruction[]; signer: PublicKey; expect: bigint; receipt?: PublicKey }[] = [];
  for (const r of s.receipts.filter((x) => x.ours && x.r.shares > 0n)) {
    const mk = mktOf(s, r.r.market)!, m = mk.m, pay = receiptPayout(r.r.shares, m.insurance, m.totalInsShares);
    const rdy = insWithdrawReadyAt(r.r, s.slot), healthy = m.adlLong === ADL_ONE && m.adlShort === ADL_ONE;
    const gate = isEmpty(m) ? "market empty: no gate" : `fronted ${m.insFronted} / adl ${healthy ? "ONE" : "HAIRCUT"} / cooldown ${rdy.ready ? "over" : `${rdy.slotsLeft} slots left`}`;
    if (!ck.ok(m.status !== STATUS.TOMBSTONED && (isEmpty(m) || (m.insFronted === 0n && healthy && rdy.ready)), `${mk.sym}: our receipt ${short(r.key)} is withdrawable now (${gate}) — burn ${r.r.shares} of ${m.totalInsShares} shares -> $${U(pay)}${m.totalInsShares > r.r.shares ? `; the other ${m.totalInsShares - r.r.shares} shares ($${U(m.insurance - pay)}) are THIRD-PARTY and stay` : ""}`)) continue;
    if (!signable(r.r.owner)) { ck.note(`${mk.sym}: receipt ${short(r.key)} is owned by ${ours.get(r.r.owner.toBase58())?.name} whose key is not loaded — skipped`); continue; }
    ab.push({ label: `p1.withdraw-insurance.${mk.sym}`, ixs: [withdrawInsurance(P, V, { market: mk.key, receipt: r.key, lp: r.r.owner, destToken: fTok, burnShares: r.r.shares })], signer: r.r.owner, expect: pay, receipt: r.key });
  }
  for (const row of s.portfolios.filter((x) => x.ours && !openLegs(x.p).length)) {
    const keep = lpKeep.get(row.key.toBase58()) ?? 0n, amount = withdrawable(row.p.capital, row.p.totalLockedMm, keep);
    if (amount === 0n) continue;
    if (!signable(row.p.owner)) { ck.note(`${row.name}: owner key (${ours.get(row.p.owner.toBase58())?.name}) not loaded — $${U(amount)} skipped`); continue; }
    ab.push({ label: `p1.withdraw.${row.name.replace(/\W+/g, "-")}`, ixs: [...realizeIxs(s, row), withdrawCollateral(P, V, { portfolio: row.key, owner: row.p.owner, destToken: fTok, amount })], signer: row.p.owner, expect: amount });
    console.log(`  ${row.name} ${short(row.key)}: flat, capital $${U(row.p.capital)} -> withdraw $${U(amount)}${keep ? ` (keeps $${U(keep)}: the vault it backs still quotes on an ACTIVE market)` : ""}`);
  }
  if (ab.length) {
    const ixs = [...mkAta, ...ab.flatMap((x) => x.ixs)], want = ab.reduce((a, x) => a + x.expect, 0n);
    const sim = await simulate(ixs, [fTok]);
    const got = sim.ok ? (postTok(sim, fTok) ?? 0n) - wallet0 : 0n;
    ck.ok(sim.ok && got === want && sim.conserved === true, `P1 tx 1 [${ab.map((x) => x.label.replace(/^p1\./, "")).join(", ")}] simulates ${sim.name} against live mainnet (${sim.cu} CU, ${sim.bytes} B): wallet +$${U(got)} (planned $${U(want)}), conservation on the post-state ${sim.conserved ? "holds" : "FAILS"}`);
    if (LIVE && sim.ok) {
      const signers = [...new Map(ab.map((x) => [x.signer.toBase58(), x.signer])).values()];
      if (await send("p1.insurance+flat", ixs, signers)) { recovered += want; s = await load(); }
    } else if (sim.ok) recovered += got;
    if (sim.ok && !LIVE) for (const x of ab) if (x.receipt) insuranceOut.add(x.receipt.toBase58());
  } else console.log("  nothing left to withdraw from receipts / flat portfolios");

  // ---- C: closes between OUR long and OUR short legs, market by market
  const closeIxs: TransactionInstruction[] = [], closeSigners = new Map<string, PublicKey>();
  const touched = new Map<string, PRow>();
  for (const mk of s.markets) {
    if (mk.m.status !== STATUS.ACTIVE && mk.m.status !== STATUS.WINDDOWN) continue;
    const L = legsOn(s, mk.key, SIDE.LONG, (r) => r.ours && signable(r.p.owner)), S = legsOn(s, mk.key, SIDE.SHORT, (r) => r.ours && signable(r.p.owner));
    const tL = legsOn(s, mk.key, SIDE.LONG, (r) => !r.ours), tS = legsOn(s, mk.key, SIDE.SHORT, (r) => !r.ours);
    const sum = (xs: PlanLeg[]) => xs.reduce((a, x) => a + x.raw, 0n);
    if (!L.length && !S.length) { if (tL.length || tS.length) console.log(`  ${mk.sym}: we hold no leg; third-party longs ${sum(tL)} / shorts ${sum(tS)}`); continue; }
    // never close our own legs while our insurance on this market is still inside: a dust-ADL pin (118) is healed WITH them
    const pinned = s.receipts.filter((r) => r.ours && r.r.shares > 0n && r.r.market.equals(mk.key) && !insuranceOut.has(r.key.toBase58()));
    if (pinned.length && L.length && S.length) { ck.note(`${mk.sym}: our insurance receipt ${pinned.map((r) => short(r.key)).join(", ")} still holds shares — our own legs are NOT closed (they are what heals a dust-ADL pin: scripts/lean-mainnet-r5-fronting.ts --only=migrate); re-run P1 once it is out`); continue; }
    const plan = planOwnCloses(adlOf(mk.m), L, S);
    console.log(`  ${mk.sym}: our longs ${sum(L)} [${L.map((x) => `${x.row.name} ${x.raw}`).join(", ") || "-"}], our shorts ${sum(S)} [${S.map((x) => `${x.row.name} ${x.raw}`).join(", ") || "-"}]; third-party longs ${sum(tL)} (${tL.length} legs), shorts ${sum(tS)} (${tS.length} legs)`);
    for (const c of plan.closes) {
      const l = L.find((x) => x.key === c.long)!.row, sh = S.find((x) => x.key === c.short)!.row;
      closeIxs.push(trade(P, { dex: DEX, market: mk.key, longPortfolio: l.key, longOwner: l.p.owner, shortPortfolio: sh.key, shortOwner: sh.p.owner, mode: TRADE_MODE.CLOSE, qty: c.qty }));
      closeSigners.set(l.p.owner.toBase58(), l.p.owner); closeSigners.set(sh.p.owner.toBase58(), sh.p.owner);
      touched.set(l.key.toBase58(), l); touched.set(sh.key.toBase58(), sh);
      console.log(`    close ${c.qty} bilaterally: ${l.name} (long) x ${sh.name} (short) — Trade mode=1 at the mark, both signed by us`);
    }
    const left = [...plan.longs.map((x) => `long ${x.raw} (${L.find((y) => y.key === x.key)!.row.name})`), ...plan.shorts.map((x) => `short ${x.raw} (${S.find((y) => y.key === x.key)!.row.name})`)];
    if (left.length) ck.note(`${mk.sym}: ${left.join(", ")} is the counterparty of THIRD-PARTY legs and CANNOT be closed before the wind-down (a bilateral close needs their signature; ForceClosePair needs WINDDOWN) — market oi after our closes ${plan.m.oiLong}/${plan.m.oiShort}`);
  }
  // every legged portfolio of ours gets its residual-collateral withdrawal, whether or not it takes part in a close
  for (const row of s.portfolios.filter((x) => x.ours && openLegs(x.p).length && signable(x.p.owner))) touched.set(row.key.toBase58(), row);
  const legged = [...touched.values()];
  if (legged.length) {
    const watch = [fTok, ...legged.map((r) => r.key), ...s.markets.map((x) => x.key)];
    const baseWallet = (await tokenBalance(fTok)) ?? 0n;
    // step 1: the closes alone -> the post-state the residual withdrawals are sized on
    let postState = new Map<string, Portfolio>(legged.map((r) => [r.key.toBase58(), r.p]));
    let postMarkets = new Map<string, Market>(s.markets.map((x) => [x.key.toBase58(), x.m]));
    const preIxs = closeIxs.length ? await fresh(closeIxs) : legged.flatMap((r) => openLegs(r.p).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: r.key })));
    const sim1 = await simulate(preIxs, watch);
    if (closeIxs.length) ck.ok(sim1.ok && sim1.conserved === true, `P1 tx 2 [${closeIxs.length} bilateral close(s) between our own portfolios, legs refreshed in the same tx] simulates ${sim1.name} (${sim1.cu} CU, ${sim1.bytes} B)`);
    if (sim1.ok) { for (const r of legged) { const p = postPfl(sim1, r.key); if (p) postState.set(r.key.toBase58(), p); } for (const x of s.markets) { const m = postMkt(sim1, x.key); if (m) postMarkets.set(x.key.toBase58(), m); } }
    if (LIVE && closeIxs.length && sim1.ok) {
      if (await send("p1.close-own-legs", preIxs, [...closeSigners.values()])) {
        s = await load();
        postState = new Map(s.portfolios.filter((r) => touched.has(r.key.toBase58())).map((r) => [r.key.toBase58(), r.p]));
        postMarkets = new Map(s.markets.map((x) => [x.key.toBase58(), x.m]));
      }
    }
    // step 2: residual withdrawals, sized on the post-close state
    const wd: TransactionInstruction[] = [], wdSigners = new Map<string, PublicKey>();
    let want = 0n;
    for (const r of legged) {
      const p = postState.get(r.key.toBase58())!;
      const res = openLegs(p).map((l) => ({ side: l.side === SIDE.LONG ? "long" as const : "short" as const, raw: l.rawBasis, market: l.market }));
      const floor = lpKeep.get(r.key.toBase58()) ?? 0n;
      const keep = residualKeep({ legs: res, mark: (l) => postMarkets.get((l as typeof res[number]).market.toBase58())!.markPrice, totalIm: p.totalIm, imMult: IM_MULT, notionalBps: KEEP_NOTIONAL_BPS, floor });
      const amount = withdrawable(p.capital, p.totalLockedMm, keep);
      const notional = res.reduce((a, l) => a + notionalAtMark(l.raw, postMarkets.get(l.market.toBase58())!.markPrice), 0n);
      console.log(`  ${r.name} ${short(r.key)} after the closes: capital $${U(p.capital)} + locked $${U(p.totalLockedMm)}, legs [${legsStr(p)}] (notional $${U(notional)}, IM $${U(p.totalIm)}) -> keep $${U(keep)}${res.length ? ` (max of ${IM_MULT} x IM and ${Number(KEEP_NOTIONAL_BPS) / 100}% of the notional that faces third parties)` : floor ? " (the vault keeps quoting the hunters' exit)" : ""}, withdraw $${U(amount)}`);
      if (amount === 0n) continue;
      wd.push(withdrawCollateral(P, V, { portfolio: r.key, owner: r.p.owner, destToken: fTok, amount })); wdSigners.set(r.p.owner.toBase58(), r.p.owner); want += amount;
    }
    if (wd.length) {
      if (LIVE) {
        const ixs = await fresh([...mkAta, ...wd]);
        const before = (await tokenBalance(fTok)) ?? 0n;
        if (await send("p1.withdraw-residual", ixs, [...wdSigners.values()])) { recovered += ((await tokenBalance(fTok)) ?? 0n) - before; s = await load(); }
      } else {
        // DRY: the dependent sequence [refresh, closes, withdrawals] as ONE simulated transaction
        const ixs = await fresh([...mkAta, ...closeIxs, ...wd]);
        const sim2 = await simulate(ixs, watch);
        const got = sim2.ok ? (postTok(sim2, fTok) ?? 0n) - baseWallet : 0n;
        ck.ok(sim2.ok && got === want && sim2.conserved === true, `P1 tx 2+3 as ONE transaction [refresh legs, ${closeIxs.length} close(s), ${wd.length} WithdrawCollateral] simulates ${sim2.name} (${sim2.cu} CU, ${sim2.bytes} B): wallet +$${U(got)} (planned $${U(want)}), conservation on the post-state ${sim2.conserved ? "holds" : "FAILS"}`);
        if (sim2.ok) {
          recovered += got;
          // the hunters' exit AFTER P1: the largest third-party leg closes through the vault in the SAME simulated transaction
          for (const lpRow of legged.filter((r) => lpCtx.has(r.key.toBase58()))) {
            const ctx = lpCtx.get(lpRow.key.toBase58())!;
            const cands = s.markets.filter((x) => x.m.status === STATUS.ACTIVE && ctx.allowedMarkets.includes(x.m.marketId)).flatMap((mk) => [SIDE.LONG, SIDE.SHORT].flatMap((sd) => legsOn(s, mk.key, sd, (r) => !r.ours).map((x) => ({ ...x, mk, side: sd })))).sort((a, b) => (b.raw > a.raw ? 1 : -1));
            for (const c of cands.slice(0, 2)) {
              const cap = oracleAmmSlotFor(ctx, c.mk.m.marketId)?.maxFillQty ?? c.raw, qty = c.raw < cap ? c.raw : cap;
              const tr = await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: c.row.key, taker: c.row.p.owner, lpPortfolio: lpRow.key, matcherProgram: AMM, matcherCtx: lpRow.p.matcherCtx, leg: { market: c.mk.key, mode: TRADE_MODE.NETTED, takerIsLong: c.side === SIDE.SHORT, maxQty: qty, limitPrice: 0n } });
              const dup = (ix: TransactionInstruction) => ix.programId.equals(P) && ix.data[0] === IX.RefreshLeg && ixs.some((o) => o.programId.equals(P) && o.data[0] === IX.RefreshLeg && o.keys[1].pubkey.equals(ix.keys[1].pubkey) && o.keys[2].pubkey.equals(ix.keys[2].pubkey));
              const sim3 = await simulate([...ixs, ...tr.filter((ix) => !dup(ix))], [lpRow.key, c.row.key]);
              const hp = sim3.ok ? postPfl(sim3, c.row.key) : null, lp2 = sim3.ok ? postPfl(sim3, lpRow.key) : null;
              (LP_EXIT_COVER ? (m: string) => { ck.ok(sim3.ok && sim3.conserved === true, m); } : (m: string) => ck.note(m))(`after P1 the vault ${sim3.ok ? "still gives" : "does NOT give"} hunter ${short(c.row.key)} (${c.side === SIDE.LONG ? "long" : "short"} ${c.raw}@${c.mk.sym}) an exit: [P1 tx 2+3, its TradeWithMatcher for ${qty} (the ctx's maxFillQty is ${cap})] simulates ${sim3.name}${hp && lp2 ? ` — hunter left [${legsStr(hp)}], LP takes over [${legsStr(lp2)}] with $${U(lp2.capital + lp2.totalLockedMm)}` : ""}${sim3.code === 603 ? " — the LP keeps too little: this hunter has no exit through the vault until the wind-down" : ""}`);
            }
          }
          // carry the simulated post-P1 state forward so that P2 / P3 are planned on what P1 leaves behind
          s = { ...s, portfolios: s.portfolios.map((r) => { const p = postPfl(sim2, r.key); return p ? { ...r, p } : r; }), markets: s.markets.map((x) => { const m = postMkt(sim2, x.key); return m ? { ...x, m } : x; }) };
        }
      }
    }
  } else console.log("  no legged portfolio of ours");
  console.log(`  P1 ${LIVE ? "recovered" : "would recover"}: $${U(recovered)} into ${fTok.toBase58()}`);
  return { recovered, after: s };
}

// ====================================================================== P2
function keeperStatus(): string[] {
  const out: string[] = [];
  for (const [mk, s] of Object.entries(SYMS)) {
    const f = path.join(os.tmpdir(), `lean-quote-keeper-${mk}.lock`);
    let st = "no lock file";
    if (fs.existsSync(f)) { const pid = Number(fs.readFileSync(f, "utf8").trim().split(/\s+/)[0]); let alive = false; try { if (pid > 0) { process.kill(pid, 0); alive = true; } } catch { /* gone */ } st = alive ? `RUNNING (pid ${pid})` : "stale lock (process gone)"; }
    out.push(`${s} quote keeper: ${st} [${f}]`);
  }
  out.push(`keeper pause file ${HOME}/.lean-r4-keepers.pause: ${fs.existsSync(`${HOME}/.lean-r4-keepers.pause`) ? "present (cron will not relaunch them)" : "ABSENT (cron relaunches the keepers every 5 min)"}`);
  return out;
}
async function msPerSlot(): Promise<number> {
  try { const xs = await conn.getRecentPerformanceSamples(30); const sl = xs.reduce((a, x) => a + x.numSlots, 0), sec = xs.reduce((a, x) => a + x.samplePeriodSecs, 0); return sl > 0 ? (sec * 1000) / sl : 400; } catch { return 400; }
}
const fmtDur = (sec: number) => (sec >= 3600 ? `${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min` : sec >= 60 ? `${Math.floor(sec / 60)} min ${sec % 60} s` : `${sec} s`);
function windDownPlan(s: State, mk: MRow) {
  const L = legsOn(s, mk.key, SIDE.LONG), S = legsOn(s, mk.key, SIDE.SHORT);
  return { plan: planWindDownE3(adlOf(mk.m), L, S), L, S };
}
const nameOf = (s: State, k: string) => { const r = s.portfolios.find((x) => x.key.toBase58() === k); return r ? (r.ours ? r.name : `hunter ${short(k)}`) : short(k); };
const stepIx = (mk: MRow, st: ReturnType<typeof planWindDownE3>["steps"][number]) => st.op === "forceClosePair"
  ? forceClosePair(P, { dex: DEX, market: mk.key, longPortfolio: new PublicKey(st.long), shortPortfolio: new PublicKey(st.short) })
  : clearDeadLeg(P, { dex: DEX, market: mk.key, portfolio: new PublicKey(st.portfolio) });
const stepStr = (s: State, st: ReturnType<typeof planWindDownE3>["steps"][number]) => st.op === "forceClosePair" ? `ForceClosePair(${nameOf(s, st.long)} long x ${nameOf(s, st.short)} short) closes ${st.q}` : `ClearDeadLeg(${nameOf(s, st.portfolio)} ${st.side} ${st.raw})`;

async function p2(s0: State, viaP1: boolean): Promise<State> {
  console.log(`\n[P2: wind-down — StartWindDown once the oracle is stale, ForceClosePair after the exit window, ResolveMarket, claim, sweep]`);
  const ms = await msPerSlot();
  for (const l of keeperStatus()) console.log(`  ${l}`);
  let s = s0;
  for (const mk0 of s0.markets) {
    for (let iter = 0; iter < 400; iter++) {
      const mk = mktOf(s, mk0.key)!; const m = mk.m;
      const phase = marketPhase({ ...m, status: m.statusName }, s.slot), t = windDownTiming({ ...m, status: m.statusName }, s.slot);
      const { plan } = windDownPlan(s, mk);
      if (iter === 0) {
        console.log(`  ${mk.sym}: ${phase}; oracle age ${t.age} of maxStaleness ${m.maxStaleness} slots (lastOracleSlot ${m.lastOracleSlot}), exitWindow ${m.exitWindow} slots`);
        if (phase === "active-fresh") console.log(`      StartWindDown is accepted from slot ${t.startSlot} = lastOracleSlot + ${m.maxStaleness} + 1: ${t.slotsToStart} slots from now (~${fmtDur(slotsToSeconds(t.slotsToStart, ms))} at ${ms.toFixed(0)} ms/slot) IF no adapter crank lands meanwhile; from a keeper stop it is ${m.maxStaleness + 1n} slots (~${fmtDur(slotsToSeconds(m.maxStaleness + 1n, ms))}); ForceClosePair ${m.exitWindow} slots (~${slotsToSeconds(m.exitWindow, ms)} s) after StartWindDown lands`);
        console.log(`      exit plan${viaP1 && !LIVE ? " (on the simulated post-P1 state)" : ""}: ${plan.steps.length ? plan.steps.map((x) => stepStr(s, x)).join("; ") : "no open leg — StartWindDown then ResolveMarket back to back (ResolveMarket has no exit window)"}`);
        ck.ok(plan.done && !plan.stuck, `${mk.sym}: the planner replay of e3e534d ForceClosePair / ClearDeadLeg ends with oi ${plan.m.oiLong}/${plan.m.oiShort}, rawBasis ${plan.m.rawLong}/${plan.m.rawShort}, no open leg after ${plan.steps.length} permissionless instruction(s)${plan.stuck ? " — STUCK: open interest is left that no permissionless instruction removes" : ""}`);
      }
      if (phase === "tombstoned") break;
      // flat legs with posPnl (ours and third parties'): RefreshLeg while ACTIVE / WINDDOWN, ClaimResolved once RESOLVED
      const flats = s.portfolios.filter((r) => r.p.legs.some((l) => l.market.equals(mk.key) && l.side === SIDE.FLAT && (l.posPnl > 0n || phase === "resolved")));
      const flatIxs = flats.map((r) => (phase === "resolved" ? claimResolved : refreshLeg)(P, { dex: DEX, market: mk.key, portfolio: r.key }));
      if (!LIVE) {
        // DRY: simulate whatever the CURRENT on-chain phase accepts, and probe the later instructions for their gate
        if (flatIxs.length) { const sim = await simulate(flatIxs, flats.map((r) => r.key)); const paid = flats.map((r) => { const p = sim.ok ? postPfl(sim, r.key) : null; return `${r.ours ? r.name : `hunter ${short(r.key)}`} ${p ? `+$${U(p.capital - r.p.capital)}` : "?"}`; }); ck.ok(sim.ok && sim.conserved === true, `${mk.sym}: ${phase === "resolved" ? "ClaimResolved" : "RefreshLeg"} of ${flats.length} flat leg(s) with booked posPnl simulates ${sim.name} — permissionless, pays [${paid.join(", ")}]`); }
        const sw = await simulate([startWindDown(P, { market: mk.key, caller: OWNER })], [mk.key]);
        if (phase === "active-fresh") ck.ok(sw.code === 105, `${mk.sym}: StartWindDown right now simulates ${sw.name} — no admin bypass at e3e534d, the oracle must be stale first`);
        else if (phase === "active-stale") ck.ok(sw.ok, `${mk.sym}: the oracle is stale — StartWindDown from any signer simulates ${sw.name}`);
        if (plan.steps.length) {
          const fc = await simulate([stepIx(mk, plan.steps[0])], [mk.key]);
          if (phase === "winddown-open") ck.ok(fc.ok && fc.conserved === true, `${mk.sym}: ${stepStr(s, plan.steps[0])} simulates ${fc.name} with NO signature of either owner`);
          else ck.ok(fc.code === (phase === "winddown-exit-window" ? 117 : 101), `${mk.sym}: op 15 ForceClosePair exists at e3e534d and is gated only by the market state — unsigned, it simulates ${fc.name} now (it would be 123 invalidInstruction if the opcode were gone, 102 if it needed an admin)`);
        }
        const rs = await simulate([resolveMarket(P, { dex: DEX, market: mk.key })], [mk.key]);
        if (phase === "winddown-empty") ck.ok(rs.ok && rs.conserved === true, `${mk.sym}: ResolveMarket simulates ${rs.name}`);
        else if (phase !== "resolved") ck.ok(rs.code === (phase.startsWith("active") ? 101 : 118), `${mk.sym}: ResolveMarket now simulates ${rs.name} (needs WINDDOWN and oi = rawBasis = activeLegs = 0)`);
        const todo = phase === "active-fresh" ? `stop the keepers + the crank cron, wait ${m.maxStaleness + 1n} slots, StartWindDown, wait ${m.exitWindow} slots, ${plan.steps.length} ForceClosePair, ResolveMarket, ClaimResolved x flat legs, SweepSurplus`
          : phase === "active-stale" ? `StartWindDown, wait ${m.exitWindow} slots, ${plan.steps.length} ForceClosePair, ResolveMarket, ClaimResolved, SweepSurplus`
          : phase === "resolved" ? "ClaimResolved for the flat legs above, SweepSurplus" : `${plan.steps.length} ForceClosePair / ClearDeadLeg, ResolveMarket, ClaimResolved, SweepSurplus`;
        console.log(`  -> TODO ${mk.sym}: ${todo}`);
        break;
      }
      // LIVE: one action per iteration, the state is re-read after each
      if (phase === "resolved") {
        for (let i = 0; i < flatIxs.length; i += 6) await send(`p2.${mk.sym}.claim-resolved-${i / 6 + 1}`, flatIxs.slice(i, i + 6));
        s = await load();
        const left = s.portfolios.filter((r) => r.p.legs.some((l) => l.market.equals(mk.key) && l.posPnl > 0n));
        ck.ok(left.length === 0, `${mk.sym}: RESOLVED (resolvedNum/Den ${m.resolvedNum}/${m.resolvedDen}); ${flatIxs.length} flat leg(s) claimed, ${left.length} still carry posPnl`);
        break;
      }
      if (iter === 0 && flatIxs.length && phase !== "winddown-exit-window" && phase !== "winddown-empty") for (let i = 0; i < flatIxs.length; i += 6) await send(`p2.${mk.sym}.realize-flat-${i / 6 + 1}`, flatIxs.slice(i, i + 6));
      if (phase === "active-fresh") {
        if (!WAIT) { ck.note(`${mk.sym}: waiting for the oracle to go stale — ${t.slotsToStart} slots (~${fmtDur(slotsToSeconds(t.slotsToStart, ms))}) if nothing cranks it; re-run --phase=p2 then (or pass --wait)`); break; }
        await sleep(Math.min(60_000, Math.max(2_000, Number(t.slotsToStart) * ms)));
      } else if (phase === "active-stale") { if (!(await send(`p2.${mk.sym}.start-wind-down`, [startWindDown(P, { market: mk.key, caller: OWNER })]))) break; }
      else if (phase === "winddown-exit-window") await sleep(Math.max(1_000, Number(t.slotsToForceClose) * ms + 500));
      else if (phase === "winddown-open") {
        if (!plan.steps.length) { ck.ok(false, `${mk.sym}: WINDDOWN with oi ${m.oiLong}/${m.oiShort}, activeLegs ${m.activeLegs} and no permissionless step left — needs owner-signed closes`); break; }
        if (!(await send(`p2.${mk.sym}.${plan.steps[0].op}-${iter}`, [stepIx(mk, plan.steps[0])]))) break;
      } else if (phase === "winddown-empty") { if (!(await send(`p2.${mk.sym}.resolve`, [resolveMarket(P, { dex: DEX, market: mk.key })]))) break; }
      s = await load();
    }
  }
  // SweepSurplus: any signer, only ever to the DEX's pinned fee vault
  if (s.dex.totalSurplus > 0n) {
    const ix = sweepSurplus(P, V, { admin: OWNER, feeVault: s.dex.feeVault });
    if (LIVE) { await send("p2.sweep-surplus", [ix]); s = await load(); }
    else { const sim = await simulate([ix], [s.dex.feeVault]); ck.ok(sim.ok && sim.conserved === true, `SweepSurplus of S = $${U(s.dex.totalSurplus)} to the pinned fee vault ${s.dex.feeVault.toBase58()} simulates ${sim.name}`); }
  }
  return s;
}

// ====================================================================== P3
async function p3(s0: State, viaDry: boolean): Promise<State> {
  console.log(`\n[P3: drain + close everything of ours that is flat; reclaim rent]`);
  let s = s0;
  const live = viaDry ? await load() : s; // DRY: self-contained simulations against the REAL chain state (P1 was not sent)
  const allResolved = live.markets.every((x) => x.m.status === STATUS.RESOLVED || x.m.status === STATUS.TOMBSTONED);
  const mkAta = (await conn.getAccountInfo(fTok, "confirmed")) ? [] : [createAssociatedTokenAccountIdempotentInstruction(OWNER, fTok, OWNER, MINT)];
  for (const r of live.receipts.filter((x) => x.ours)) {
    const mk = mktOf(live, r.r.market)!;
    if (!signable(r.r.owner)) continue;
    const ixs = [...(r.r.shares > 0n ? [...mkAta, withdrawInsurance(P, V, { market: mk.key, receipt: r.key, lp: r.r.owner, destToken: fTok, burnShares: r.r.shares })] : []), closeAccount(P, { account: r.key, authority: r.r.owner, destination: OWNER })];
    if (LIVE) await send(`p3.close-receipt.${mk.sym}`, ixs, [r.r.owner]);
    else { const sim = await simulate(ixs, [r.key]); ck.ok(sim.ok && sim.conserved === true, `${mk.sym} receipt ${short(r.key)}: [${r.r.shares > 0n ? "WithdrawInsurance (P1), " : ""}CloseAccount] simulates ${sim.name} — rent ${(r.lamports / LAMPORTS_PER_SOL).toFixed(6)} SOL back to the funder`); }
  }
  for (const row of live.portfolios.filter((x) => x.ours)) {
    if (!signable(row.p.owner)) { ck.note(`${row.name} ${short(row.key)}: owner key (${ours.get(row.p.owner.toBase58())?.name}) not loaded — left as is (capital $${U(row.p.capital)})`); continue; }
    if (openLegs(row.p).length) { ck.note(`${row.name} ${short(row.key)}: still holds [${legsStr(row.p)}] against third parties — drained and closed after P2 (expected $${U(expectedOf(live, row))})`); continue; }
    const bound = !row.p.matcherCtx.equals(PublicKey.default);
    if (bound && !allResolved && (LP_KEEP > 0n || LP_EXIT_COVER)) { ck.note(`${row.name} ${short(row.key)}: matcher-bound and a market is not resolved yet — keeps its exit cover ($${U(row.p.capital + row.p.totalLockedMm)}) until P2 is done`); continue; }
    const pre = realizeIxs(live, row);
    // the capital after realizing flat-leg posPnl is only known on chain: simulate the realize step to size the withdrawal
    let cap = row.p.capital;
    if (pre.length) { const sim0 = await simulate(pre, [row.key]); const p = sim0.ok ? postPfl(sim0, row.key) : null; if (p) cap = p.capital; }
    const ixs = [...pre, ...(cap > 0n ? [...mkAta, withdrawCollateral(P, V, { portfolio: row.key, owner: row.p.owner, destToken: fTok, amount: cap })] : [])];
    if (!ixs.length && row.p.legs.length) { ck.note(`${row.name} ${short(row.key)}: empty but a flat leg slot remains (not closable yet)`); continue; }
    const close = closeAccount(P, { account: row.key, authority: row.p.owner, destination: OWNER });
    // CloseAccount needs capital = locked = legCount = 0: try with it, fall back to the plain drain when a flat leg remains
    let sim = await simulate([...ixs, close], [row.key, fTok]), closed = true;
    if (!sim.ok && ixs.length) { sim = await simulate(ixs, [row.key, fTok]); closed = false; }
    const label = `[${pre.length ? `${pre.length} realize, ` : ""}${cap > 0n ? `WithdrawCollateral $${U(cap)}, ` : ""}${closed ? "CloseAccount" : "no CloseAccount yet: a flat leg remains"}]`;
    if (LIVE) { if (sim.ok) await send(`p3.drain${closed ? "-close" : ""}.${row.name.replace(/\W+/g, "-")}`, closed ? [...ixs, close] : ixs, [row.p.owner]); else ck.ok(false, `${row.name} ${short(row.key)}: ${label} simulates ${sim.name} — not sent`); }
    else ck.ok(sim.ok && sim.conserved === true, `${row.name} ${short(row.key)}: ${label} simulates ${sim.name}${closed ? ` — rent ${(row.lamports / LAMPORTS_PER_SOL).toFixed(6)} SOL back to the funder` : ""}`);
  }
  if (LIVE) s = await load();
  // the oracle key's SOL: ours, only useful while the keepers run -> swept once every market is resolved
  if (ORACLE_KEY) {
    const ok = new PublicKey(ORACLE_KEY), lam = await conn.getBalance(ok, "confirmed");
    if (lam > 0 && allResolved) {
      const ix = SystemProgram.transfer({ fromPubkey: ok, toPubkey: OWNER, lamports: lam });
      if (LIVE && ours.get(ORACLE_KEY)?.kp) await send("p3.sweep-oracle-key-sol", [ix], [ok]);
      else if (LIVE) ck.note(`oracle key ${short(ok)}: ${(lam / LAMPORTS_PER_SOL).toFixed(6)} SOL — keypair not loaded (ORACLE_KEYPAIR), not swept`);
      else { const sim = await simulate([ix]); ck.ok(sim.ok, `oracle key ${short(ok)}: transfer of its ${(lam / LAMPORTS_PER_SOL).toFixed(6)} SOL to the funder simulates ${sim.name}`); }
    } else if (lam > 0) ck.note(`oracle key ${short(ok)} holds ${(lam / LAMPORTS_PER_SOL).toFixed(6)} SOL: swept to the funder by P3 once both markets are RESOLVED (it pays the keepers until they are stopped)`);
  }
  return s;
}

// ====================================================================== third-party safety + SOL inventory
async function thirdPartyProof(s: State) {
  console.log(`\n[third parties: every portfolio / receipt is withdrawable by its own owner — simulated with THEIR key as the (unsigned) signer]`);
  const theirs = s.portfolios.filter((r) => !r.ours);
  let okCount = 0, total = 0n, n = 0;
  for (const r of theirs) {
    const p0 = r.p, open = openLegs(p0);
    const flatPnl = p0.legs.filter((l) => l.side === SIDE.FLAT && l.posPnl > 0n);
    if (p0.capital + p0.totalLockedMm === 0n && !flatPnl.length) continue;
    // settle first (permissionless RefreshLeg / ClaimResolved): an unsettled loss comes out of the free capital and the
    // margin is re-priced at the current mark, so the withdrawable amount is only known on the settled state
    const pre = realizeIxs(s, r), settle = [...pre, ...open.map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: r.key }))];
    let p = p0;
    if (settle.length) { const s0 = await simulate(settle, [r.key]); const x = s0.ok ? postPfl(s0, r.key) : null; if (x) p = x; else { ck.ok(false, `hunter ${short(r.key)}: settling its legs simulates ${s0.name}`); continue; } }
    const amount = openLegs(p).length ? withdrawable(p.capital, p.totalLockedMm, p.totalIm) : p.capital;
    if (amount === 0n) { ck.note(`hunter ${short(r.key)}: $${U(p.capital + p.totalLockedMm)} is all initial margin of [${legsStr(p)}] at the current mark — free once the leg is closed (by its owner now, by ForceClosePair in the wind-down)`); continue; }
    n++; total += p.capital + p.totalLockedMm;
    const dest = getAssociatedTokenAddressSync(MINT, p.owner, true);
    const wd = await fresh([withdrawCollateral(P, V, { portfolio: r.key, owner: p.owner, destToken: dest, amount })]);
    const sim = await simulate([...(await ataIx(p.owner)), ...pre, ...wd], [r.key, dest]);
    const after = sim.ok ? postPfl(sim, r.key) : null;
    const good = sim.ok && sim.conserved === true;
    if (good) okCount++;
    ck.ok(good, `hunter ${short(r.key)} (owner ${short(p.owner)}): ${open.length ? `open [${legsStr(p)}], collateral above its initial margin` : "flat, ALL collateral"} $${U(amount)}${flatPnl.length ? ` (incl. booked posPnl $${U(flatPnl.reduce((x, l) => x + l.posPnl, 0n))}, realized permissionlessly first)` : ""} — ${pre.length ? `${pre.length} realize + ` : ""}WithdrawCollateral simulates ${sim.name}${after ? `; left in the portfolio $${U(after.capital + after.totalLockedMm)}${open.length ? " (margin of the open leg)" : ""}` : ""}`);
  }
  for (const r of s.receipts.filter((x) => !x.ours && x.r.shares > 0n)) {
    const mk = mktOf(s, r.r.market)!, dest = getAssociatedTokenAddressSync(MINT, r.r.owner, true);
    const sim = await simulate([...(await ataIx(r.r.owner)), withdrawInsurance(P, V, { market: mk.key, receipt: r.key, lp: r.r.owner, destToken: dest, burnShares: r.r.shares })], [dest]);
    ck.ok(sim.ok && sim.conserved === true, `third-party insurance receipt ${short(r.key)} on ${mk.sym} (owner ${short(r.r.owner)}): WithdrawInsurance of its ${r.r.shares} shares ($${U(receiptPayout(r.r.shares, mk.m.insurance, mk.m.totalInsShares))}) simulates ${sim.name}; it stays withdrawable in WINDDOWN and RESOLVED (only TOMBSTONED with insurance > 0 blocks it, and TombstoneMarket itself requires insurance == 0)`);
  }
  console.log(`  ${okCount}/${n} third-party portfolios with something to take out simulate OK now ($${U(total)} collateral in them)`);
  console.log(`  argued from source + the planner replay (not simulable before the wind-down exists): legs still open at the wind-down are closed by ForceClosePair at the frozen mark with NO owner signature (settled first, margin released to free capital); after ResolveMarket every leg is FLAT, WithdrawCollateral checks only OPEN legs (Program.lean:1139-1151) and never a market status, and a flat leg's posPnl is paid by the permissionless ClaimResolved.`);
}
async function solInventory(s: State) {
  console.log(`\n[SOL / rent inventory]`);
  const rows: [string, PublicKey, string][] = [];
  for (const [k, v] of ours) rows.push([`${v.name} wallet`, new PublicKey(k), "OURS — wallet balance"]);
  for (const r of s.portfolios.filter((x) => x.ours)) rows.push([r.name, r.key, "OURS — rent back via CloseAccount in P3"]);
  for (const r of s.receipts.filter((x) => x.ours)) rows.push([`insurance receipt ${sym(r.r.market)}`, r.key, "OURS — rent back via CloseAccount in P3"]);
  for (const mk of s.markets) rows.push([`market ${mk.sym}`, mk.key, mk.m.totalInsShares > s.receipts.filter((x) => x.ours && x.r.market.equals(mk.key)).reduce((a, x) => a + x.r.shares, 0n) ? "NOT reclaimed: third-party insurance stays in it (never tombstoned)" : "reclaimable by ANYONE only after TombstoneMarket (needs insurance = R = rewardAccrued = 0); left alone"]);
  const add = (n: string, k: string | undefined, why: string) => { if (k) rows.push([n, new PublicKey(k), why]); };
  add("OracleAmm ctx", M.ammVault?.ctx, "ownerless (owner burned 12-02): no close path");
  add("OracleAmm ctx (previous)", M.ammVault?.previousCtx, "retired ctx: no close instruction in the matcher");
  add("OracleAmm ctx (ETH expansion)", M.ethExpansion?.oracleAmmCtx, "retired ctx: no close instruction in the matcher");
  add("PropAMM ctx", M.ammVaultPropAmm?.ctx, "program closed 11-30: rent stays");
  for (const [sy, e] of Object.entries(M.pythOracle?.markets ?? {}) as [string, any][]) add(`adapter cfg ${sy}`, e.adapterCfg, "adminless: no close path");
  for (const [sy, e] of Object.entries(M.markets ?? {}) as [string, any][]) {
    add(`reward cfg ${sy}`, e.rewardCfg ?? M.rewardCfg, "reward module state: no close path");
    add(`reward quote vault ${sy}`, e.quoteVault ?? M.quoteVault, "token account of the reward PDA");
    add(`reward target escrow ${sy}`, e.targetEscrow ?? M.targetEscrow, "token account of the reward PDA");
    add(`reward burn sink ${sy}`, e.burnSink ?? M.burnSink, "token account of the reward PDA");
    add(`retired custom feed ${sy}`, e.ammFeedRetired?.account, "feed program account (authority = the oracle key); no close instruction");
  }
  const infos = await conn.getMultipleAccountsInfo(rows.map((r) => r[1]), "confirmed");
  let oursLam = 0;
  rows.forEach(([n, k, why], i) => { const lam = infos[i]?.lamports ?? 0; if (why.startsWith("OURS")) oursLam += lam; console.log(`  ${(lam / LAMPORTS_PER_SOL).toFixed(6).padStart(12)} SOL  ${n.padEnd(34)} ${k.toBase58()}  ${infos[i] ? why : "(account does not exist)"}`); });
  let bids = 0, bidLam = 0;
  for (const [k] of ours) { try { const rs = await discoverBidReceipts(conn, RM, { bidder: new PublicKey(k) }); bids += rs.length; bidLam += rs.reduce((a, r) => a + r.lamports, 0); } catch { /* scan not supported by the RPC */ } }
  console.log(`  open reward BidReceipts of our keys: ${bids} (${(bidLam / LAMPORTS_PER_SOL).toFixed(6)} SOL rent)${bids ? " — claimed (ClaimQuote, rent back) by the reward-bid reconcile: scripts/_lean-r3-reward-bid.ts" : ""}`);
  const rew = s.markets.reduce((a, x) => a + x.m.rewardAccrued, 0n);
  if (rew > 0n) console.log(`  market reward pots: $${U(rew)} accrued — claimable only by each market's reward PDA (buy-and-burn auction); not ours to withdraw`);
  console.log(`  ours in total (wallets + reclaimable rent): ${(oursLam / LAMPORTS_PER_SOL).toFixed(6)} SOL`);
}

// ====================================================================== main
async function main() {
  await assertMainnet(conn);
  await identify();
  if (LIVE) armed = true;
  console.log(`=== round-4 UNWIND on mainnet — ${LIVE ? "LIVE" : "DRY (nothing is sent)"} — phase ${PHASE} — program ${P.toBase58()} (e3e534d), DEX ${DEX.toBase58()} ===`);
  console.log(`    RPC ${maskSecrets(conn.rpcEndpoint)}; prize owner ${OWNER.toBase58()}; proceeds -> ${fTok.toBase58()}`);
  let s = await load();
  await overview(s);
  for (const mk of s.markets) ck.ok(mk.m.marketAdmin === null, `${mk.sym}: market admin is burned — every step below is owner-signed (our own accounts) or permissionless`);
  const wallet0 = (await tokenBalance(fTok)) ?? 0n;
  const feeVaultInfo = await conn.getAccountInfo(s.dex.feeVault, "confirmed");
  const feeVaultOwner = feeVaultInfo && feeVaultInfo.data.length >= 64 ? new PublicKey(Buffer.from(feeVaultInfo.data).subarray(32, 64)) : null;
  const expInsurance = s.receipts.filter((x) => x.ours).reduce((a, r) => { const mk = mktOf(s, r.r.market)!; return a + receiptPayout(r.r.shares, mk.m.insurance, mk.m.totalInsShares); }, 0n);
  const expPortfolios = s.portfolios.filter((x) => x.ours).reduce((a, r) => a + expectedOf(s, r), 0n);
  const want = (p: string) => PHASE === "all" || PHASE === p;
  let p1Recovered = 0n, viaP1 = false;
  if (want("p1")) { await conservation("before P1"); const r = await p1(s); p1Recovered = r.recovered; s = r.after; viaP1 = true; await conservation("after P1"); }
  if (want("p2")) { await conservation("before P2"); s = await p2(s, viaP1); await conservation("after P2"); }
  if (want("p3")) { await conservation("before P3"); s = await p3(s, !LIVE); await conservation("after P3"); }
  const final = LIVE ? await load() : s;
  await thirdPartyProof(LIVE ? final : await load());
  await solInventory(LIVE ? final : await load());

  const wallet1 = (await tokenBalance(fTok)) ?? 0n;
  console.log(`\n[totals]`);
  console.log(`  funder USDC now: $${U(wallet1)}${LIVE ? ` (was $${U(wallet0)} at the start of this run: +$${U(wallet1 - wallet0)})` : ""}`);
  console.log(`  ours still inside the DEX at the start of this run: insurance receipts $${U(expInsurance)} + portfolios $${U(expPortfolios)} (capital + locked margin + booked posPnl + unsettled leg PnL at the current mark) = $${U(expInsurance + expPortfolios)}`);
  if (want("p1")) console.log(`  P1 ${LIVE ? "recovered" : "recovers"} $${U(p1Recovered)}; left for P2 + P3: ~$${U(expInsurance + expPortfolios > p1Recovered ? expInsurance + expPortfolios - p1Recovered : 0n)} (moves with the mark until the oracle stops)`);
  console.log(`  expected funder USDC when everything is out: ~$${U(wallet0 + expInsurance + expPortfolios)}`);
  console.log(`  DEX fee vault ${s.dex.feeVault.toBase58()}: token-account owner ${feeVaultOwner ? `${feeVaultOwner.toBase58()}${isOurs(feeVaultOwner) ? " (OURS: swept surplus is ours too)" : " (not one of our keys)"}` : "?"}`);
  if (LIVE) { console.log(`  transactions sent: ${txCount}`); for (const [l, g] of sigs) console.log(`    ${l}: ${g}`); }
  console.log(`\nR4-UNWIND ${LIVE ? "LIVE" : "DRY"}: ${ck.pass} ok, ${ck.fails.length} failed, ${ck.notes.length} notes`);
  if (ck.fails.length) { console.log("FAILED:\n  " + ck.fails.join("\n  ")); process.exit(1); }
  process.exit(0);
}
main().catch((e) => { console.error("ERR", mask(String((e as Error)?.stack ?? e)).slice(0, 1500)); process.exit(1); });
