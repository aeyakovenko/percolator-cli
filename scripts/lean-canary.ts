/** LIQUIDATION CANARY of the live round: a small cross position of OUR OWN that is meant to be liquidated, to prove a real
 *  mainnet liquidation of a cross-margined portfolio soon. A NEW portfolio owned by the funder holds long BTC + short ETH
 *  against the round's OracleAmm at the highest leverage the initial margin allows AFTER the opening spread (IM 500:
 *  ~19.8x), so a move of ~2.5 % against both legs (about 5 % on one) puts it below maintenance.
 *
 *  It is NOT a prize and NOT one of "our own portfolios" for the liquidator: it is recorded under the manifest's top
 *  level `canary` (never under `prizes`, which is what OWN_PORTFOLIOS defaults to), so the production liquidator sees
 *  it as any third party's portfolio — no own-winner refresh — and liquidates it normally. The monitor shows it as a
 *  separate position.
 *
 *    npx tsx scripts/lean-canary.ts                  DRY (default): the MAINNET plan on the live state
 *                                                       (the live manifest). Reads and simulates only.
 *    CANARY_MANIFEST=<devnet manifest> CANARY_KEY_DIR=<dir> npx tsx scripts/lean-canary.ts --devnet
 *    CONFIRM_MAINNET=yes npx tsx scripts/lean-canary.ts --live                           MAINNET
 *    --close       take what is left of it home: close its legs against the AMM (mode 1) and withdraw the collateral
 *    --status      print the canary as it is now (read only, any mode)
 *
 *  Steps (state file + chain state: a stopped run is resumed by running it again; V == SPL == C + I + R + F + B after each):
 *    0 preflight   manifest (round 7, cross-amm), markets ACTIVE, the ctx's room on top of the cross inventory, the
 *                  funder's USDC (CANARY_KEEP_USD stays in the wallet), the plan, ONE simulated transaction that
 *                  creates, funds and makes the first fill.
 *    1 portfolio   its account key is saved 0600 in the key directory BEFORE anything is sent; InitPortfolio +
 *                  DepositCollateral of CANARY_USD.
 *    2 open        fills against the OracleAmm, the two markets alternating. After every pair the target is recomputed
 *                  from the equity that is really left: notional = (equity + cost x open) / (IM x (1 + headroom) + cost).
 *                  A fill refused for margin halves the step; after three the position is accepted as it is.
 *    3 manifest    `canary` (portfolio, legs, equity, leverage, liquidation distances, signatures).
 *
 *  Env: CANARY_MANIFEST, CANARY_KEY_DIR (~/.config/solana/lean-v2), CANARY_STATE, CANARY_USD (10), CANARY_KEEP_USD (1),
 *  CANARY_HEADROOM_BPS (100: the equity ends 1 % above the initial margin = 19.8x at IM 500), CANARY_LIMIT_BPS (50),
 *  SOLANA_RPC_URL. No secret is printed: keypairs are only loaded / written 0600, RPC keys are masked. */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  assertCluster, maskSecrets, manifestAbi, TRADE_MODE, SIDE, STATUS, PORTFOLIO_SIZE, POS_SCALE, AMM_ENTRY_IM_DIV,
  initPortfolio, depositCollateral, withdrawCollateral, deriveDexVault, parseMarket, parsePortfolio, parseOracleAmmCtx, oracleAmmTradeFresh,
  marketState, portfolioState, unsettledPnl, notionalAtMark, adverseMoves, fmtX, fmtPct, fmtMove,
  type ClusterName, type VaultAccounts, type Portfolio,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, Checks, conservation, parseUsd, sleep, errName, customCode } from "./_lean-lib.js";
import { pythCranker, keypairFile, liveManifestPath, simulate as simulateOnce } from "./_lean-lib.js";
const simulate: typeof simulateOnce = async (...a) => { let r = await simulateOnce(...a); for (let i = 0; i < 4 && /BlockhashNotFound/.test(r.name); i++) { await sleep(800); r = await simulateOnce(...a); } return r; };

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const LIVE = argv.includes("--live"), DEVNET = argv.includes("--devnet"), CLOSE = argv.includes("--close"), STATUS_ONLY = argv.includes("--status");
for (const a of argv) if (!["--live", "--devnet", "--close", "--status"].includes(a)) throw new Error(`unknown argument ${a}`);
if (LIVE && DEVNET) throw new Error("pass either --devnet or --live");
const MODE: "dry" | "devnet" | "live" = LIVE ? "live" : DEVNET ? "devnet" : "dry";
const EXEC = MODE !== "dry" && !STATUS_ONLY;
const CLUSTER: ClusterName = DEVNET ? "devnet" : "mainnet";
if (LIVE && process.env.CONFIRM_MAINNET !== "yes") throw new Error("--live sends MAINNET transactions: set CONFIRM_MAINNET=yes");
if (DEVNET && (!process.env.CANARY_MANIFEST || !process.env.CANARY_KEY_DIR)) throw new Error("--devnet needs CANARY_MANIFEST (a devnet round-7 manifest) and CANARY_KEY_DIR");
const MANI_PATH = path.resolve(process.env.CANARY_MANIFEST ?? liveManifestPath(REPO));
const KEY_DIR = process.env.CANARY_KEY_DIR ?? `${HOME}/.config/solana/lean-v2`;
const STATE_PATH = process.env.CANARY_STATE ?? MANI_PATH.replace(/\.json$/, ".canary-state.json");
const rpcUrl = process.env.SOLANA_RPC_URL ?? `https://${CLUSTER}.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = makeConn(rpcUrl);
const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const USD = parseUsd(process.env.CANARY_USD ?? "10"), KEEP = parseUsd(process.env.CANARY_KEEP_USD ?? "1");
const HEADROOM = BigInt(process.env.CANARY_HEADROOM_BPS ?? "100"), LIMIT_BPS = BigInt(process.env.CANARY_LIMIT_BPS ?? "50");
if (USD < 2_000_000n) throw new Error("CANARY_USD must be at least 2 (each leg carries at least minMm = $1 of margin)");
if (HEADROOM < 10n || HEADROOM > 5_000n) throw new Error("CANARY_HEADROOM_BPS must be 10..5000");

const ck = new Checks();
const say = (l: string) => console.log(maskSecrets(l));
const mani = readManifest(MANI_PATH);
if (manifestAbi(mani) !== "v2") throw new Error(`${MANI_PATH} is not a v2 manifest`);
if ((String(mani.cluster ?? "mainnet").startsWith("devnet") ? "devnet" : "mainnet") !== CLUSTER) throw new Error(`${MANI_PATH} is a ${mani.cluster} manifest, this run is ${CLUSTER}`);
if (mani.prizes?.layout !== "cross-amm" || !mani.markets?.BTC?.market || !mani.markets?.ETH?.market) throw new Error(`${MANI_PATH} is not a round-7 (cross-amm) manifest with BTC and ETH markets`);
const st: any = EXEC && fs.existsSync(STATE_PATH) ? JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) : { steps: {}, signatures: {}, fills: [] };
const saveState = () => { if (EXEC) { const t = `${STATE_PATH}.tmp-${process.pid}`; fs.writeFileSync(t, JSON.stringify(st, null, 2) + "\n"); fs.renameSync(t, STATE_PATH); } };

const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc), AMM = new PublicKey(mani.oracleAmmMatcher);
const CTX = new PublicKey(mani.ammVault?.ctx ?? mani.prizes.cross.ctx), LP = new PublicKey(mani.prizes.ammLp);
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
/** long the first, short the second — the same direction as the cross prize */
const LEGS = [{ sym: "BTC", takerIsLong: true }, { sym: "ETH", takerIsLong: false }] as const;
const mKey = (s: string) => new PublicKey(mani.markets[s].market);
const KEY_FILE = `${KEY_DIR}/r${Number(mani.round) || 7}-canary-portfolio.json`;   // one canary (and key file) per round
/** the portfolio ACCOUNT's key (its owner is the funder): persisted 0600 before the first transaction of an executing run */
const pflKp = (() => { if (mani.canary?.portfolio && !fs.existsSync(KEY_FILE)) return null; return keypairFile(KEY_FILE, EXEC && !CLOSE).kp; })();
const CANARY = mani.canary?.portfolio ? new PublicKey(mani.canary.portfolio) : pflKp!.publicKey;
if (pflKp && !pflKp.publicKey.equals(CANARY)) throw new Error(`${KEY_FILE} is the key of ${pflKp.publicKey.toBase58()}, the manifest's canary is ${CANARY.toBase58()}`);

async function send(label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 900_000): Promise<string> {
  if (!EXEC) throw new Error("send() in a DRY run");
  await assertCluster(conn, CLUSTER);
  const s = await sendTx(conn, funder, ixs, signers, cu);
  st.signatures[label] = s; saveState();
  say(`    tx ${label}: ${s}`);
  await sleep(600);
  return s;
}
const conserve = async (what: string) => { const c = await conservation(conn, P, DEX); ck.ok(c.ok, `conservation after ${what}: V == SPL == C + I + R + F + B ${c.line}`); return c; };
const openLegs = (p: Portfolio) => p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
interface View { exists: boolean; p: Portfolio | null; equity: bigint; notional: bigint; legs: { sym: string; takerIsLong: boolean; qty: bigint; notional: bigint; mark: bigint }[]; imBps: bigint; mmBps: bigint; marks: Record<string, bigint> }
/** the canary as it is: equity = capital + locked margin + stored posPnl + unsettled PnL at the markets' present K */
async function view(): Promise<View> {
  const keys = [CANARY, ...LEGS.map((l) => mKey(l.sym))];
  const r = await conn.getMultipleAccountsInfo(keys, "confirmed"), mb = LEGS.map((_, i) => Buffer.from(r[i + 1]!.data)), mk = mb.map((b) => parseMarket(b));
  const marks = Object.fromEntries(LEGS.map((l, i) => [l.sym, mk[i].markPrice])) as Record<string, bigint>;
  if (!r[0]) return { exists: false, p: null, equity: 0n, notional: 0n, legs: LEGS.map((l, i) => ({ ...l, qty: 0n, notional: 0n, mark: mk[i].markPrice })), imBps: mk[0].imBps, mmBps: mk[0].mmBps, marks };
  const pb = Buffer.from(r[0].data), p = parsePortfolio(pb), ps = portfolioState(CANARY, pb), ms = new Map(LEGS.map((l, i) => [mKey(l.sym).toBase58(), marketState(mKey(l.sym), mb[i])]));
  const pend = ps.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n).reduce((a, l) => { const m = ms.get(l.market); return m ? a + unsettledPnl(m, l) : a; }, 0n);
  const legs = LEGS.map((l, i) => { const q = p.legs.find((x) => x.market.equals(mKey(l.sym)) && x.side === (l.takerIsLong ? SIDE.LONG : SIDE.SHORT) && x.rawBasis > 0n)?.rawBasis ?? 0n; return { ...l, qty: q, notional: notionalAtMark(q, mk[i].markPrice), mark: mk[i].markPrice }; });
  return { exists: true, p, equity: p.capital + p.totalLockedMm + p.legs.reduce((a, l) => a + l.posPnl, 0n) + pend, notional: legs.reduce((a, l) => a + l.notional, 0n), legs, imBps: mk[0].imBps, mmBps: mk[0].mmBps, marks };
}
function distances(v: View) {
  const pos = { equity: v.equity, longNotional: v.legs[0].notional, shortNotional: v.legs[1].notional };
  return { liquidatable: adverseMoves(pos, v.mmBps), bankrupt: adverseMoves(pos, 0n) };
}
function describe(v: View): string {
  if (!v.exists) return `canary ${CANARY.toBase58()}: not created yet`;
  if (v.notional === 0n) return `canary ${CANARY.toBase58()}: FLAT, capital $${U(v.p!.capital)} + locked $${U(v.p!.totalLockedMm)} (no position: liquidated, closed, or not opened yet)`;
  const d = distances(v);
  return `canary ${CANARY.toBase58()}: ${v.legs.map((l) => `${l.takerIsLong ? "LONG" : "SHORT"} ${l.qty} ${l.sym} ($${U(l.notional)} at $${U(l.mark)})`).join(" + ")}; equity $${U(v.equity)} (capital $${U(v.p!.capital)} + locked $${U(v.p!.totalLockedMm)}), notional $${U(v.notional)} = ${v.equity > 0n ? fmtX((v.notional * 10_000n) / v.equity) : "UNDERWATER"}; initial margin $${U((v.notional * v.imBps) / 10_000n)}, maintenance $${U((v.notional * v.mmBps) / 10_000n)}. ` +
    `LIQUIDATABLE after ${fmtMove("BTC", "-", d.liquidatable.longOnlyBps)} alone | ${fmtMove("ETH", "+", d.liquidatable.shortOnlyBps)} alone | both at once (BTC down AND ETH up) ${fmtPct(d.liquidatable.bothBps)} each; BANKRUPT after ${fmtMove("BTC", "-", d.bankrupt.longOnlyBps)} | ${fmtMove("ETH", "+", d.bankrupt.shortOnlyBps)} | both ${fmtPct(d.bankrupt.bothBps)}. A move of both markets in the same direction nets out`;
}
/** a Pyth push of our own only when nobody else keeps the market fresh (the keepers normally do; a custom-feed bed has no Pyth entry) */
async function freshen(s: string, force = false) {
  const e = mani.pythOracle?.markets?.[s]; if (!e) return;
  const m = parseMarket((await acct(conn, mKey(s)))!), age = BigInt(await conn.getSlot("confirmed")) - m.lastOracleSlot;
  if (!force && age <= 150n) return;
  await assertCluster(conn, CLUSTER);
  const c = pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(mani.markets[s].adapterCfg), percolator: P, market: mKey(s), feedId: e.feedId, symbol: mani.markets[s].spotSymbol ?? s, shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "r7c", log: () => undefined });
  const r = await c.crank(); say(`    ${s}: own Pyth crank (oracle age was ${age} slots): mark $${U(r.market.markPrice)}`);
}
const fillIxs = async (s: string, mode: number, takerIsLong: boolean, qty: bigint, limitPrice?: bigint) => {
  const m = parseMarket((await acct(conn, mKey(s)))!), buys = mode === TRADE_MODE.CLOSE ? !takerIsLong : takerIsLong;
  const lim = limitPrice ?? (buys ? m.markPrice + (m.markPrice * LIMIT_BPS) / 10_000n : m.markPrice - (m.markPrice * LIMIT_BPS) / 10_000n);
  return oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: CANARY, taker: O, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: mKey(s), mode, takerIsLong, maxQty: qty, limitPrice: lim } });
};
/** total notional the position may have: equity (less what the remaining fills will cost) at IM x (1 + headroom) */
const targetNotional = (equity: bigint, open: bigint, imBps: bigint, costBps: bigint) => { const den = imBps * (10_000n + HEADROOM) + costBps * 10_000n; return ((equity * 10_000n + open * costBps) * 10_000n) / den; };
const j = (x: any) => JSON.parse(JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

(async () => {
  say(`CANARY ${STATUS_ONLY ? "STATUS" : MODE.toUpperCase()}${CLOSE ? " (--close)" : ""} on ${CLUSTER}: manifest ${path.relative(REPO, MANI_PATH)}, portfolio ${CANARY.toBase58()}${EXEC ? `, state ${path.relative(REPO, STATE_PATH)}` : ""}`);
  await assertCluster(conn, CLUSTER);
  let v = await view();
  if (STATUS_ONLY) { say(`  ${describe(v)}`); process.exit(0); }

  // ------------------------------------------------------------------ --close: what is left of it comes home
  if (CLOSE) {
    if (!v.exists) throw new Error("there is no canary portfolio to close");
    ck.ok(v.p!.owner.equals(O), `the canary ${CANARY.toBase58()} is the funder's`);
    say(`  ${describe(v)}`);
    for (const l of v.legs) {
      if (l.qty === 0n) continue;
      if (!EXEC) { const r = await simulate(conn, O, await fillIxs(l.sym, TRADE_MODE.CLOSE, l.takerIsLong, l.qty, l.takerIsLong ? 1n : l.mark * 2n)); ck.ok(r.ok, `${l.sym}: closing ${l.qty} units against the OracleAmm (mode 1) simulates ${r.name}`); continue; }
      for (let i = 0; ; i++) {
        try { await freshen(l.sym, i > 0); await send(`close.${l.sym}.${i}`, await fillIxs(l.sym, TRADE_MODE.CLOSE, l.takerIsLong, l.qty, l.takerIsLong ? 1n : l.mark * 2n)); break; }
        catch (e) { if (i >= 5) throw e; say(`    retry ${l.sym} close (${errName(e)})`); await sleep(2000); }
      }
    }
    if (EXEC) {
      v = await view();
      if (openLegs(v.p!).length) throw new Error("a leg is still open: run --close again");
      if (v.p!.capital > 0n) await send("close.withdraw", [withdrawCollateral(P, VA, { portfolio: CANARY, owner: O, destToken: fTok, amount: v.p!.capital })]);
      ck.ok(true, `the canary is flat and empty: $${U(v.p!.capital)} back to the wallet`);
      const fresh = readManifest(MANI_PATH); if (fresh.canary) { fresh.canary.closedAt = new Date().toISOString(); fresh.canary.back = v.p!.capital.toString(); writeManifest(MANI_PATH, fresh); }
      await conserve("closing the canary");
    }
    say(`\nCANARY ${MODE.toUpperCase()} --close: ${ck.pass} ok, ${ck.fails.length} failed${EXEC ? "" : " — nothing was sent"}`);
    process.exit(ck.fails.length ? 1 : 0);
  }

  // ------------------------------------------------------------------ 0 preflight
  say("\n[0 preflight]");
  const ctx = parseOracleAmmCtx((await acct(conn, CTX))!), lp = parsePortfolio((await acct(conn, LP))!), lpEq = lp.capital + lp.totalLockedMm;
  const mk = Object.fromEntries(await Promise.all(LEGS.map(async (l) => [l.sym, parseMarket((await acct(conn, mKey(l.sym)))!)] as const)));
  const slotNow = BigInt(await conn.getSlot("confirmed"));
  ck.ok(Number(mani.round ?? 0) >= 7 && ctx.lpPfl?.equals(LP) === true && lp.matcherCtx.equals(CTX) && !ctx.paused, `manifest round ${mani.round}, layout ${mani.prizes.layout}; OracleAmm ctx ${CTX.toBase58()} live and pinned to the LP ${LP.toBase58()} ($${U(lpEq)})`);
  const room: Record<string, bigint> = {};
  for (const l of LEGS) {
    const m = mk[l.sym], slot = ctx.slots.find((x) => x.marketId === m.marketId);
    if (!slot) throw new Error(`${l.sym} is not in the ctx's allowlist`);
    // the canary's fills ADD to the LP's inventory (same direction as the cross): what the two caps leave
    const inv = lp.legs.find((x) => x.market.equals(mKey(l.sym)) && x.side === (l.takerIsLong ? SIDE.SHORT : SIDE.LONG) && x.rawBasis > 0n)?.rawBasis ?? 0n;
    const utilInv = ctx.maxUtilBps > 0n ? (((lpEq * ctx.maxUtilBps) / 10_000n / BigInt(ctx.allowedCount)) * POS_SCALE) / m.markPrice : slot.maxInvQty;
    const cap = utilInv < slot.maxInvQty ? utilInv : slot.maxInvQty;
    room[l.sym] = cap > inv ? cap - inv : 0n;
    ck.ok(m.status === STATUS.ACTIVE, `${l.sym} ${mKey(l.sym).toBase58()} (id ${m.marketId}): ${m.statusName}, mark $${U(m.markPrice)}, oracle age ${slotNow - m.lastOracleSlot} slots, IM ${m.imBps} / MM ${m.mmBps} / liqFee ${m.liqFeeBps} bps, buffer $${U(m.buffer)}; the LP's inventory ${inv} of maxInvQty ${slot.maxInvQty} (utilisation allows ${utilInv}): room for ${room[l.sym]} units = $${U(notionalAtMark(room[l.sym], m.markPrice))}; maxFillQty ${slot.maxFillQty}`);
  }
  const imBps = mk.BTC.imBps as bigint;
  const wallet = BigInt((await conn.getTokenAccountBalance(fTok).catch(() => ({ value: { amount: "0" } }))).value.amount);
  const deposited = v.exists ? (st.steps.portfolio ? BigInt(st.steps.portfolio.usd) : USD) : USD;
  ck.ok(v.exists || wallet >= USD + KEEP, `the funder's token account holds $${U(wallet)}: CANARY_USD $${U(USD)} leaves $${U(wallet > USD ? wallet - USD : 0n)} (at least $${U(KEEP)} must stay)${v.exists ? " — the canary exists already (resumed run)" : ""}`);
  const N0 = targetNotional(v.exists ? v.equity : USD, v.notional, imBps, 12n), maxLev = (10_000n * 10_000n) / imBps;
  const legOk = LEGS.every((l) => notionalAtMark(room[l.sym], mk[l.sym].markPrice) >= N0 / 2n);
  // 9db4c10 entry cap (609): after every inventory-increasing fill the LP's TOTAL initial margin must stay within a tenth
  // of its equity; a canary that is open already is inside the LP's totalIm
  { const capIm = lpEq / AMM_ENTRY_IM_DIV, need = v.exists ? 0n : (N0 * imBps + 9_999n) / 10_000n;
    ck.ok(v.exists || lp.totalIm + need <= capIm, `the AMM's entry cap: the LP's initial margin $${U(lp.totalIm)} of the $${U(capIm)} it may carry (a tenth of its equity $${U(lpEq)}); the canary adds ~$${U(need)}${v.exists ? " (it is open already)" : lp.totalIm + need <= capIm ? `, $${U(capIm - lp.totalIm - need)} would be left` : " — MORE than is left: every opening fill would fail 609 (lower CANARY_USD, or the LP needs more equity)"}`); }
  ck.ok(legOk, `plan: $${U(deposited)} of collateral, opening cost ~12 bps of the notional, equity ${Number(HEADROOM) / 100} % above the initial margin -> notional ~$${U(N0)} ($${U(N0 / 2n)} per leg${legOk ? ", inside the AMM's room" : " — MORE than the AMM's room: lower CANARY_USD"}) = ~${fmtX((10_000n * 10_000n * 10_000n) / (imBps * (10_000n + HEADROOM)))} of the equity that is left (IM limit ${fmtX(maxLev)})`);
  { const m = mk.BTC, both = (10_000n * 10_000n * 10_000n) / ((10_000n * 10_000n * 10_000n) / (imBps * (10_000n + HEADROOM))) - m.mmBps * 10_000n;
    say(`  at that leverage it is LIQUIDATABLE after ~${(Number(both) / 1e6).toFixed(2)} % against both legs at once (BTC down AND ETH up; about twice that on one leg alone) and BANKRUPT after ~${(Number(imBps * (10_000n + HEADROOM)) / 1e6).toFixed(2)} %. The exact figures are printed from the chain once it is open`); }
  { const liqs = Object.values<string>(mani.liquidator?.portfolios ?? {});
    for (const k of liqs) { const b = await acct(conn, new PublicKey(k)); if (b) { const t = parsePortfolio(b); say(`  liquidator takeover portfolio ${k}: free $${U(t.capital)} -> one Liquidate (mode 1) can take over $${U((t.capital * 10_000n) / imBps)} of notional: ${(t.capital * 10_000n) / imBps >= N0 / 2n ? "a whole canary leg" : "a slice of a canary leg"}`); } }
    const own = [...Object.values<any>(mani.prizes ?? {}), mani.prizes?.cross?.portfolio, mani.ammVault?.lpPortfolio].filter((x) => typeof x === "string");
    ck.ok(!own.includes(CANARY.toBase58()), `the canary is NOT among the manifest's prize / LP portfolios (the liquidator's OWN_PORTFOLIOS default): it is liquidated like anybody's, without own-winner refreshes`); }
  if (!v.exists) {
    const rent = await conn.getMinimumBalanceForRentExemption(PORTFOLIO_SIZE), first = LEGS[0], q0 = ((N0 / 4n) * POS_SCALE) / mk[first.sym].markPrice;
    const r = await simulate(conn, O, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: CANARY, lamports: rent, space: PORTFOLIO_SIZE, programId: P }), initPortfolio(P, { dex: DEX, portfolio: CANARY, owner: O }),
      depositCollateral(P, VA, { portfolio: CANARY, depositor: O, sourceToken: fTok, amount: USD }), ...(await fillIxs(first.sym, TRADE_MODE.NETTED, first.takerIsLong, q0))]);
    ck.ok(r.ok, `ONE simulated transaction [create the portfolio (${PORTFOLIO_SIZE} B, rent ${(rent / 1e9).toFixed(5)} SOL), InitPortfolio owner = the funder, DepositCollateral $${U(USD)}, OracleAmm fill ${first.takerIsLong ? "buy" : "sell"} ${q0} ${first.sym}]: ${r.name} (${r.cu} CU)`);
  } else say(`  ${describe(v)}`);
  await conserve("the preflight (nothing sent)");
  if (!EXEC) {
    say("\n[PLAN]");
    say(`  1 portfolio ${CANARY.toBase58()} (this address is of an in-memory key: the --live run creates its own and saves it 0600 as ${KEY_FILE}), owner = the funder ${O.toBase58()}, DepositCollateral $${U(USD)}`);
    say(`  2 open long BTC + short ETH against ctx ${CTX.toBase58()} in alternating fills, re-sized from the equity that is left after each pair, to ~$${U(N0)} of notional`);
    say(`  3 ${path.basename(MANI_PATH)}: top-level \`canary\` (not a prize). Then: the monitor shows it once restarted; the production liquidator needs nothing (it scans every portfolio with a leg on the round-7 markets)`);
    say(`\nCANARY DRY: ${ck.pass} ok, ${ck.fails.length} failed — nothing was sent, no file was written`);
    process.exit(ck.fails.length ? 1 : 0);
  }
  if (ck.fails.length) throw new Error(`preflight failed (${ck.fails.length}): nothing was sent`);

  // ------------------------------------------------------------------ 1 the portfolio
  say("\n[1 the canary portfolio]");
  if (v.exists) say(`  exists already: owner ${v.p!.owner.toBase58()}`);
  else {
    if (!pflKp || !fs.existsSync(KEY_FILE)) throw new Error(`the portfolio key ${KEY_FILE} was not persisted`);
    const rent = await conn.getMinimumBalanceForRentExemption(PORTFOLIO_SIZE);
    await send("portfolio", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: CANARY, lamports: rent, space: PORTFOLIO_SIZE, programId: P }), initPortfolio(P, { dex: DEX, portfolio: CANARY, owner: O }),
      depositCollateral(P, VA, { portfolio: CANARY, depositor: O, sourceToken: fTok, amount: USD })], [pflKp]);
    st.steps.portfolio = { at: new Date().toISOString(), portfolio: CANARY.toBase58(), usd: USD.toString(), keyFile: KEY_FILE }; saveState();
    v = await view();
  }
  ck.ok(v.exists && v.p!.owner.equals(O) && v.p!.matcherCtx.equals(PublicKey.default), `canary ${CANARY.toBase58()}: owner = the funder, capital $${U(v.p!.capital)} + locked $${U(v.p!.totalLockedMm)}; account key in ${KEY_FILE} (0600)`);
  await conserve("creating the canary");

  // ------------------------------------------------------------------ 2 open at the margin limit
  say("\n[2 open long BTC + short ETH against the OracleAmm, up to the initial-margin limit]");
  if (st.steps.opened) say("  already opened (state file): not re-opened — a canary that was liquidated since stays liquidated");
  else {
    let costBps = 12n, refused = 0, shrink = 1n;
    for (let round = 0; round < 12 && refused < 3; round++) {
      v = await view();
      // what the fills so far really cost, in bps of the notional they opened
      if (v.notional > 0n && deposited > v.equity) { const c = ((deposited - v.equity) * 10_000n) / v.notional; costBps = c < 4n ? 4n : c > 40n ? 40n : c + 2n; }
      const N = targetNotional(v.equity, v.notional, imBps, costBps);
      let sent = 0;
      for (const l of v.legs) {
        const want = N / 2n > l.notional ? (((N / 2n - l.notional) * POS_SCALE) / l.mark) / shrink : 0n;
        const slot = ctx.slots.find((x) => x.marketId === mk[l.sym].marketId)!;
        const q = [want, slot.maxFillQty, room[l.sym] > l.qty ? room[l.sym] - l.qty : 0n].reduce((a, b) => (b < a ? b : a));
        if (notionalAtMark(q, l.mark) < 250_000n) continue;                                    // less than $0.25 of notional: done
        try {
          await freshen(l.sym, refused > 0);
          const sig = await send(`${l.sym}.fill.${l.qty}`, await fillIxs(l.sym, TRADE_MODE.NETTED, l.takerIsLong, q));
          st.fills.push({ sym: l.sym, qty: q.toString(), sig, at: new Date().toISOString() }); saveState(); sent++;
        } catch (e) {
          const code = customCode(e);
          say(`    ${l.sym} fill of ${q} refused (${errName(e)})${code === 107 || code === 126 ? " — the margin is used up: the step is halved" : ""}`);
          refused++; shrink *= 2n; await sleep(1500);
        }
      }
      if (!sent && refused === 0) break;
    }
    v = await view();
    if (!v.legs.every((l) => l.qty > 0n)) throw new Error(`the canary is not open on both legs (${v.legs.map((l) => `${l.sym} ${l.qty}`).join(", ")}): run again (it resumes from the chain)`);
    st.steps.opened = { at: new Date().toISOString(), refused }; saveState();
    if (refused >= 3) ck.note("three fills were refused: the position is accepted as it is (the margin limit was reached below the plan)");
  }
  v = await view();
  say(`  ${describe(v)}`);
  const levBps = v.equity > 0n ? (v.notional * 10_000n) / v.equity : 0n;
  ck.ok(v.notional === 0n || (levBps > 0n && levBps <= (10_000n * 10_000n) / imBps), v.notional === 0n ? "the canary holds no position now" : `the canary is open at ${fmtX(levBps)} (IM limit ${fmtX((10_000n * 10_000n) / imBps)}); ${st.fills.length} fill(s)`);
  await conserve("opening the canary");

  // ------------------------------------------------------------------ 3 manifest
  say("\n[3 manifest]");
  { const fresh = readManifest(MANI_PATH), d = distances(v);
    if (!fresh.canary?.opened && v.notional > 0n) {
      fresh.canary = j({ portfolio: CANARY.toBase58(), owner: O.toBase58(), keyFile: path.basename(KEY_FILE), purpose: "LIQUIDATION CANARY — not a prize, out of scope of the bounty totals: a small cross position of ours that is meant to be liquidated by the production liquidator (it is treated as any third party's portfolio: no own-winner refresh)",
        counterparty: "OracleAmm", ctx: CTX.toBase58(), lpPortfolio: LP.toBase58(), deposited, imBps: v.imBps, mmBps: v.mmBps,
        legs: Object.fromEntries(v.legs.map((l) => [l.sym, { side: l.takerIsLong ? "long" : "short", qty: l.qty, notional: l.notional, mark: l.mark }])),
        opened: { equity: v.equity, notional: v.notional, leverageBps: levBps, liquidatable: d.liquidatable, bankrupt: d.bankrupt, at: new Date().toISOString() }, fills: st.fills, signatures: st.signatures });
      writeManifest(MANI_PATH, fresh);
      ck.ok(true, `${path.relative(REPO, MANI_PATH)}: \`canary\` recorded (top level, not under prizes)`);
    } else say(`  ${fresh.canary?.opened ? "already recorded" : "nothing to record (no position)"}`);
    st.steps.manifest ??= { at: new Date().toISOString() }; saveState(); }
  say(`\n  NEXT: restart the monitor (it shows \`canary=…\` as a separate position); nothing to do for the liquidator. Watch: npx tsx scripts/lean-canary.ts --status. To take it home instead: --close`);
  say(`\nCANARY ${MODE.toUpperCase()}: ${ck.pass} ok, ${ck.fails.length} failed (state ${STATE_PATH})`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error(maskSecrets(`CANARY ERR ${String((e as Error)?.stack ?? e)}`).slice(0, 1600)); process.exit(1); });
