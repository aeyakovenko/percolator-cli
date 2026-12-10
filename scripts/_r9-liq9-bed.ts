/** DEVNET ONLY. Operator tool of the round-9 core-upgrade liquidation rehearsal on mirror 3 (see _r9-liq9-mock.ts for
 *  the feed fixture, _r9-liq9-drive.ts for the price driver; the liquidator is the PRODUCTION keeper, started by
 *  scripts/_r9-liq.sh liq-start through scripts/lean-r5-liquidator-start.sh). Everything this tool SENDS is setup by the
 *  funder and is logged as "SETUP ..."; liquidations / unloads / repay and own-winner refreshes are the liquidator's.
 *
 *    goto <BTC pct> <ETH pct> [label]   set the driver's goal (pct from the initial prices) and wait until both marks are there
 *    state [label]                       markets (oi / raw / adl, insurance, insFronted + counters, buffer, cumBadDebtPaid),
 *                                        every watched portfolio (legs, margins, liquidatable?), conservation
 *    sizes                               the six programs' on-chain hashes vs the 2bb0aa2 / 6addc73 ELFs, account sizes
 *    victim <name> <SYM> <long|short> <usd> <leverage>   a funder-owned portfolio that opens against the vault's OracleAmm
 *    refresh <name> <SYM>                RefreshLeg of that portfolio's leg (permissionless; SETUP of a front)
 *    probe <name>                        simulated Liquidate of each leg of that portfolio (modes 0 / 1; nothing is sent)
 *    unbuffer <SYM>                      op 25 WithdrawBuffer of the whole buffer by bufferAuth (the funder)
 *    upgrade-slot                        record the core's "last deployed" slot (splits the CU table)
 *    cu                                  CU of every transaction the liquidator logged, per kind, old core vs new core */
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import * as crypto from "crypto";
import * as fs from "fs";
import {
  PORTFOLIO_SIZE, POS_SCALE, SIDE, TRADE_MODE, appendLegMarkets, clearDeadLeg, initPortfolio, depositCollateral, liquidate, oracleAmmTradeFresh, parseMarket, parseOracleAmmCtx, parsePortfolio, refreshLeg, withdrawBuffer, withdrawCollateral, writeSecretFile,
} from "../src/lean/index.js";
import { U, acct, parseUsd, programCodeHash, sendTx, simulate, sleep, readManifest } from "./_lean-lib.js";
import { AMM, CTX, DEX, KEY_DIR, LP, MANI_PATH, MK, O, OUT, P, P0, SYMS, TARGETS_PATH, V, bedState, conn, devnet, fTok, fmtPct, funder, liqKey, liqTok, mani, marketLine, portfolioLine, saveBedState, say, snapshot, symOf, sideName, watched } from "./_r9-liq9-lib.js";

const send = async (label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 900_000) => {
  await devnet();
  const sig = await sendTx(conn, funder, ixs, signers, cu);
  const st = bedState(); (st.signatures ??= []).push({ label, sig, at: new Date().toISOString() }); saveBedState(st);
  say(`SETUP ${label} | ${sig}`);
  return sig;
};
async function printState(label: string) {
  const s = await snapshot();
  say(`STATE ${label} @slot ${s.slot}`);
  for (const x of SYMS) say(`  ${marketLine(x, s.mk[x], s.pct[x])}`);
  for (const n of Object.keys(s.pf)) say(`  ${portfolioLine(n, s.pf[n])}`);
  say(`  conservation ${s.cons.ok ? "OK" : "DEVIATION"}: ${s.cons.line}`);
  return s;
}
async function goto(btc: string, eth: string, label: string) {
  const t = { BTC: Number(btc), ETH: Number(eth), ms: Number(process.env.DRIVE_MS ?? "450"), leadBps: Number(process.env.LEAD_BPS ?? "5"), label: `${label} @${Date.now()}` };
  fs.writeFileSync(TARGETS_PATH, JSON.stringify(t) + "\n");
  const goal = (x: string) => (P0(x) * BigInt(Math.round((100 + Number((t as any)[x])) * 10_000))) / 1_000_000n;
  let s = await snapshot();
  say(`GOTO BTC ${fmtPct(t.BTC)} / ETH ${fmtPct(t.ETH)} (${label}) from BTC ${fmtPct(s.pct.BTC)} / ETH ${fmtPct(s.pct.ETH)} @slot ${s.slot}`);
  const t0 = Date.now();
  for (;;) {
    await sleep(2000);
    s = await snapshot();
    if (SYMS.every((x) => s.mk[x].markPrice === goal(x) || s.mk[x].statusName !== "Active")) break;
    if (Date.now() - t0 > Number(process.env.GOTO_TIMEOUT_S ?? "900") * 1000) { say("GOTO timeout"); break; }
  }
  say(`GOTO done: BTC ${fmtPct(s.pct.BTC)} ($${U(s.mk.BTC.markPrice)}) / ETH ${fmtPct(s.pct.ETH)} ($${U(s.mk.ETH.markPrice)}) @slot ${s.slot} after ${((Date.now() - t0) / 1000).toFixed(0)} s | conservation ${s.cons.ok ? "OK" : "DEVIATION"}`);
}
async function sizes() {
  const m = readManifest(MANI_PATH);
  const progs: [string, string, string][] = [["percolator", m.percolator, "percolator.so"], ["oracle_adapter", m.oracleAdapter, "oracle_adapter.so"], ["reward_module", m.rewardModule, "reward_module.so"], ["insurance_module", m.insuranceModule, "insurance_module.so"], ["oracle_amm_matcher", m.oracleAmmMatcher, "oracle_amm_matcher.so"], ["percolator_vault", m.percolatorVault, "percolator_vault.so"]];
  for (const [name, id, file] of progs) {
    const elf = (rev: string) => { const b = fs.readFileSync(`/home/ubuntu/build-tree/${rev}/percolator-lean/build/${file}`); return { len: b.length, sha: crypto.createHash("sha256").update(b).digest("hex") }; };
    const live = elf("6addc73"), next = elf("747e2c9");
    const hl = await programCodeHash(conn, new PublicKey(id), live.len), hn = await programCodeHash(conn, new PublicKey(id), next.len);
    const which = hn && hn.sha256 === next.sha && hn.restZero ? `747e2c9 build (${next.len} B)` : hl && hl.sha256 === live.sha && hl.restZero ? `6addc73 build (${live.len} B)` : `NEITHER build (${hl?.sha256.slice(0, 16)}…)`;
    say(`  program ${name} ${id}: on-chain code sha256 ${(which.startsWith("747e2c9") ? hn : hl)?.sha256} = ${which}${live.sha === next.sha ? " [6addc73 == 747e2c9 byte-identical]" : ""}; code space ${hl?.codeLen} B`);
  }
  const size = async (k: string | undefined) => (k ? (await conn.getAccountInfo(new PublicKey(k), "confirmed"))?.data.length ?? null : null);
  for (const x of SYMS) say(`  ${x}: market ${m.markets[x].market} ${await size(m.markets[x].market)} B | adapter cfg ${m.markets[x].adapterCfg} ${await size(m.markets[x].adapterCfg)} B | insurance pool ${m.markets[x].insPool} ${await size(m.markets[x].insPool)} B | insurance receipt ${m.markets[x].insReceipt} ${await size(m.markets[x].insReceipt)} B | buffer pool ${m.markets[x].bufPool} ${await size(m.markets[x].bufPool)} B | buffer receipt ${m.markets[x].bufReceipt} ${await size(m.markets[x].bufReceipt)} B | Market.bufferAuth ${parseMarket((await acct(conn, MK(x)))!).bufferAuth?.toBase58()} / insuranceAuth ${parseMarket((await acct(conn, MK(x)))!).insuranceAuth?.toBase58()}`);
  const v = m.ammVault?.vault ?? {};
  say(`  OracleAmm ctx ${m.ammVault.ctx} ${await size(m.ammVault.ctx)} B | PercolatorVault state ${v.state} ${await size(v.state)} B | vault receipt ${v.receipt} ${await size(v.receipt)} B | LP portfolio ${m.ammVault.lpPortfolio} ${await size(m.ammVault.lpPortfolio)} B owned by ${parsePortfolio((await acct(conn, LP()))!).owner.toBase58()} (vault authority ${v.authority})`);
}
async function victim(name: string, sym: string, side: string, usdS: string, levS: string) {
  const st = bedState(), usd = parseUsd(usdS), long = side === "long";
  if (!st.portfolios[name]) {
    const kp = Keypair.generate();
    writeSecretFile(`${KEY_DIR}/r9-liq-${name}.json`, JSON.stringify(Array.from(kp.secretKey)));
    await send(`${name}: InitPortfolio + DepositCollateral $${U(usd)}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
      initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: O }), depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount: usd })], [kp]);
    const s2 = bedState(); s2.portfolios[name] = kp.publicKey.toBase58(); saveBedState(s2);
  }
  const pk = new PublicKey(bedState().portfolios[name]);
  const m = parseMarket((await acct(conn, MK(sym)))!), want = (usd * BigInt(Math.round(Number(levS) * 100)) * POS_SCALE) / 100n / m.markPrice;
  for (let i = 0; i < 12; i++) {
    const held = parsePortfolio((await acct(conn, pk))!).legs.find((l) => l.market.equals(MK(sym)) && l.rawBasis > 0n)?.rawBasis ?? 0n;
    if (held >= want) break;
    const mk = parseMarket((await acct(conn, MK(sym)))!), limitPrice = long ? mk.markPrice + (mk.markPrice * 40n) / 10_000n : mk.markPrice - (mk.markPrice * 40n) / 10_000n;
    try { await send(`${name}: ${side} ${want - held} ${sym} against the vault's OracleAmm`, await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: pk, taker: O, lpPortfolio: LP(), matcherProgram: AMM, matcherCtx: CTX(), leg: { market: MK(sym), mode: TRADE_MODE.NETTED, takerIsLong: long, maxQty: want - held, limitPrice } })); }
    catch (e) { say(`  fill refused (${String((e as Error).message).slice(0, 200)}), retrying`); await sleep(1500); }
  }
  const p = parsePortfolio((await acct(conn, pk))!), leg = p.legs.find((l) => l.rawBasis > 0n), mk = parseMarket((await acct(conn, MK(sym)))!);
  const notional = ((leg?.rawBasis ?? 0n) * mk.markPrice) / POS_SCALE, eq = p.capital + p.totalLockedMm;
  say(`victim ${name} ${pk.toBase58()}: $${U(usd)} deposited, ${side} ${leg?.rawBasis ?? 0n} ${sym} (notional $${U(notional)}), capital $${U(p.capital)} + locked $${U(p.totalLockedMm)} = $${U(eq)} -> ${notional > 0n ? (Number((notional * 100n) / eq) / 100).toFixed(2) : "0"}x; below maintenance after ~${notional > 0n ? (Number(((eq - (notional * mk.mmBps) / 10_000n) * 1_000_000n) / notional) / 10_000).toFixed(2) : "-"} %, bankrupt after ~${notional > 0n ? (Number((eq * 1_000_000n) / notional) / 10_000).toFixed(2) : "-"} % against it`);
}
/** SETUP: DepositCollateral into a watched portfolio (anyone may fund any portfolio) */
async function deposit(name: string, usdS: string) {
  const pk = new PublicKey(watched()[name]), usd = parseUsd(usdS);
  await send(`DepositCollateral $${U(usd)} into ${name} ${pk.toBase58()}`, [depositCollateral(P, V, { portfolio: pk, depositor: O, sourceToken: fTok, amount: usd })]);
}
/** SETUP: fills of a FUNDER-OWNED watched portfolio against the vault's OracleAmm until its leg on <SYM> is <qty> on <side> */
async function open(name: string, sym: string, side: string, qtyS: string) {
  const pk = new PublicKey(watched()[name]), long = side === "long", want = BigInt(qtyS);
  const ctx = parseOracleAmmCtx((await acct(conn, CTX()))!), mid = parseMarket((await acct(conn, MK(sym)))!).marketId, maxFill = ctx.slots.find((x) => x.marketId === mid)!.maxFillQty;
  for (let i = 0; i < 30; i++) {
    const held = parsePortfolio((await acct(conn, pk))!).legs.find((l) => l.market.equals(MK(sym)) && l.rawBasis > 0n && l.side === (long ? SIDE.LONG : SIDE.SHORT))?.rawBasis ?? 0n;
    if (held >= want) break;
    const q = want - held < maxFill ? want - held : maxFill, mk = parseMarket((await acct(conn, MK(sym)))!), limitPrice = long ? mk.markPrice + (mk.markPrice * 40n) / 10_000n : mk.markPrice - (mk.markPrice * 40n) / 10_000n;
    try { await send(`${name}: ${side} ${q} ${sym} against the vault's OracleAmm (held ${held} of ${want})`, await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: pk, taker: O, lpPortfolio: LP(), matcherProgram: AMM, matcherCtx: CTX(), leg: { market: MK(sym), mode: TRADE_MODE.NETTED, takerIsLong: long, maxQty: q, limitPrice } })); }
    catch (e) { say(`  fill refused (${String((e as Error).message).slice(0, 200)}), retrying`); await sleep(1500); }
  }
}
/** SETUP: a new funder-owned portfolio with <usd> of collateral, watched under <name> */
async function newPortfolio(name: string, usdS: string) {
  const st = bedState(), usd = parseUsd(usdS);
  if (st.portfolios[name]) { say(`${name} exists: ${st.portfolios[name]}`); return; }
  const kp = Keypair.generate();
  writeSecretFile(`${KEY_DIR}/r9-liq-${name}.json`, JSON.stringify(Array.from(kp.secretKey)));
  await send(`${name}: InitPortfolio + DepositCollateral $${U(usd)}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
    initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: O }), depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount: usd })], [kp]);
  const s2 = bedState(); s2.portfolios[name] = kp.publicKey.toBase58(); saveBedState(s2);
}
/** stop watching a bed portfolio (it stays on chain) */
function unwatch(name: string) { const st = bedState(); (st.retired ??= {})[name] = st.portfolios[name]; delete st.portfolios[name]; saveBedState(st); say(`${name} is no longer watched`); }
async function refresh(name: string, sym: string) {
  const pk = new PublicKey(watched()[name]), before = await printState(`before the SETUP RefreshLeg of ${name} ${sym}`);
  const sig = await send(`RefreshLeg ${name} ${sym} (by the funder, permissionless)`, [refreshLeg(P, { dex: DEX, market: MK(sym), portfolio: pk })], [], 400_000);
  const tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  const after = await printState(`after the SETUP RefreshLeg of ${name} ${sym}`);
  const a = before.mk[sym], b = after.mk[sym];
  say(`RefreshLeg ${name} ${sym}: ${tx?.meta?.computeUnitsConsumed} CU, slot ${tx?.slot}; ${sym} insFronted $${U(a.insFronted)} -> $${U(b.insFronted)}, cumFronted $${U(a.cumFronted)} -> $${U(b.cumFronted)}, cumRepaid $${U(a.cumRepaid)} -> $${U(b.cumRepaid)}, insurance $${U(a.insurance)} -> $${U(b.insurance)}`);
}
async function probe(name: string) {
  const s = await snapshot(), p = s.pf[name];
  if (!p) throw new Error(`no portfolio ${name}`);
  const tk = new PublicKey(watched().takeover);
  say(`PROBE ${name} at BTC ${fmtPct(s.pct.BTC)} / ETH ${fmtPct(s.pct.ETH)} (slot ${s.slot}); ${portfolioLine(name, p)}`);
  const open = p.st.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
  for (const l of open) {
    const sibs = open.filter((o) => o.index !== l.index).map((o) => new PublicKey(o.market)), mkt = new PublicKey(l.market), pk = new PublicKey(p.key);
    const liq = (mode: 0 | 1) => liquidate(P, V, { market: mkt, portfolio: pk, liquidatorToken: liqTok, mode, reqQty: 0n, ...(mode === 1 ? { liqPortfolio: tk, liqOwner: liqKey.publicKey } : {}) });
    for (const mode of [1, 0] as const) {
      const long = await simulate(conn, liqKey.publicKey, [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 0 }), ...sibs.map((k) => refreshLeg(P, { dex: DEX, market: k, portfolio: pk })), appendLegMarkets(liq(mode), sibs)]);
      say(`   Liquidate mode ${mode} of the ${symOf(l.market)} ${sideName(l.side)} ${l.rawBasis} leg (whole leg${sibs.length ? ", siblings refreshed first" : ""}) simulates ${long.name} (${long.cu} CU)`);
    }
  }
}
async function unbuffer(sym: string) {
  const mk = parseMarket((await acct(conn, MK(sym)))!);
  if (mk.buffer > 0n) await send(`${sym}: op 25 WithdrawBuffer $${U(mk.buffer)} by bufferAuth (the funder)`, [withdrawBuffer(P, V, { market: MK(sym), bufferAuth: O, destToken: fTok, amount: mk.buffer })]);
  say(`${sym}: buffer $${U(mk.buffer)} -> $${U(parseMarket((await acct(conn, MK(sym)))!).buffer)}: a bankruptcy on this market now winds it down in the liquidation itself`);
}
async function upgradeSlot() {
  const p = await conn.getAccountInfo(P, "confirmed"), pd = await conn.getAccountInfo(new PublicKey(p!.data.subarray(4, 36)), "confirmed");
  const slot = Number(Buffer.from(pd!.data).readBigUInt64LE(4));
  const st = bedState(); st.coreLastDeployedSlot = slot; saveBedState(st);
  say(`core ${P.toBase58()}: program data last deployed in slot ${slot}`);
}
async function cu() {
  const st = bedState(), up = Number(st.coreLastDeployedSlot ?? 0), log = fs.readFileSync(`${OUT}/liquidator.out`, "utf8").split("\n");
  const rows: { kind: string; sig: string }[] = [];
  for (const l of log) {
    const m = /\b(LIQUIDATED mode [01]|UNLOADED mode \d|UNLOADED|REFRESHED|RECYCLED|TOPPED UP|WIND-DOWN [A-Za-z0-9-]+)\b.*\| ([1-9A-HJ-NP-Za-km-z]{80,90})\s*$/.exec(l);
    if (m) rows.push({ kind: m[1], sig: m[2] });
  }
  const agg = new Map<string, number[]>();
  for (const r of rows) {
    const tx = await conn.getTransaction(r.sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    if (!tx?.meta) { say(`  (no transaction for ${r.sig})`); continue; }
    const key = `${up && tx.slot >= up ? "new core 6addc73" : "old core 2bb0aa2"} | ${r.kind}`;
    (agg.get(key) ?? agg.set(key, []).get(key)!).push(tx.meta.computeUnitsConsumed ?? 0);
    say(`  slot ${tx.slot} ${tx.meta.err ? "FAILED" : "ok"} ${tx.meta.computeUnitsConsumed} CU ${r.kind} ${r.sig}`);
  }
  say(`CU per transaction kind the liquidator sent (core upgraded in slot ${up || "?"}):`);
  for (const k of [...agg.keys()].sort()) { const a = agg.get(k)!; say(`  ${k}: n ${a.length}, min ${Math.min(...a)}, avg ${Math.round(a.reduce((x, y) => x + y, 0) / a.length)}, max ${Math.max(...a)}`); }
}
(async () => {
  const [cmd, ...a] = process.argv.slice(2);
  if (cmd === "goto") await goto(a[0], a[1], a[2] ?? "");
  else if (cmd === "state") await printState(a.join(" ") || "now");
  else if (cmd === "sizes") await sizes();
  else if (cmd === "victim") await victim(a[0], a[1], a[2], a[3], a[4]);
  else if (cmd === "refresh") await refresh(a[0], a[1]);
  else if (cmd === "deposit") await deposit(a[0], a[1]);
  else if (cmd === "open") await open(a[0], a[1], a[2], a[3]);
  else if (cmd === "new") await newPortfolio(a[0], a[1]);
  else if (cmd === "unwatch") unwatch(a[0]);
  else if (cmd === "flat") {
    // SETUP: a FUNDER-OWNED watched portfolio closes its leg on <SYM> against the vault's OracleAmm (netted fills of the leg's size)
    const pk = new PublicKey(watched()[a[0]]), sym = a[1];
    const ctx = parseOracleAmmCtx((await acct(conn, CTX()))!), mid = parseMarket((await acct(conn, MK(sym)))!).marketId, maxFill = ctx.slots.find((x) => x.marketId === mid)!.maxFillQty;
    for (let i = 0; i < 30; i++) {
      const leg = parsePortfolio((await acct(conn, pk))!).legs.find((l) => l.market.equals(MK(sym)) && l.rawBasis > 0n && l.side !== SIDE.FLAT);
      if (!leg) break;
      const buy = leg.side === SIDE.SHORT, q = leg.rawBasis < maxFill ? leg.rawBasis : maxFill, mk = parseMarket((await acct(conn, MK(sym)))!), limitPrice = buy ? mk.markPrice + (mk.markPrice * 40n) / 10_000n : mk.markPrice - (mk.markPrice * 40n) / 10_000n;
      try { await send(`${a[0]}: ${buy ? "buy" : "sell"} ${q} ${sym} to close (leg ${leg.rawBasis})`, await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: pk, taker: O, lpPortfolio: LP(), matcherProgram: AMM, matcherCtx: CTX(), leg: { market: MK(sym), mode: TRADE_MODE.NETTED, takerIsLong: buy, maxQty: q, limitPrice } })); }
      catch (e) { say(`  fill refused (${String((e as Error).message).replace(/\s+/g, " ").slice(0, 200)}), retrying`); await sleep(1500); }
    }
  }
  else if (cmd === "clear-dead") {
    // op 13 ClearDeadLeg of a watched portfolio's leg on <SYM> (permissionless): simulated first, sent with `send`
    const pk = new PublicKey(watched()[a[0]]), sym = a[1], p = parsePortfolio((await acct(conn, pk))!);
    const others = p.legs.filter((l) => l.rawBasis > 0n && !l.market.equals(MK(sym))).map((l) => l.market);
    const ixs = [...others.map((k) => refreshLeg(P, { dex: DEX, market: k, portfolio: pk })), clearDeadLeg(P, { dex: DEX, market: MK(sym), portfolio: pk, otherMarkets: others })];
    const sim = await simulate(conn, O, ixs);
    say(`ClearDeadLeg ${a[0]} ${sym} simulates ${sim.name} (${sim.cu} CU)`);
    if (a[2] === "send" && sim.ok) await send(`op 13 ClearDeadLeg ${a[0]} ${sym} (by the funder, permissionless)`, ixs);
  }
  else if (cmd === "takeover-to") {
    // SETUP: the takeover portfolio back to an equity of <usd> (WithdrawCollateral signed by the liquidator key, paid to
    // the FUNDER's token account so that the keeper's fee recycling does not put it back): same capital for both runs
    const tk = new PublicKey(watched().takeover), p = parsePortfolio((await acct(conn, tk))!), want = parseUsd(a[0]);
    if (p.legs.some((l) => l.rawBasis > 0n)) throw new Error("the takeover portfolio holds a leg");
    if (p.capital > want) await send(`WithdrawCollateral $${U(p.capital - want)} from the takeover portfolio (liquidator key signs; to the funder's token account): equity $${U(p.capital)} -> $${U(want)}`, [withdrawCollateral(P, V, { portfolio: tk, owner: liqKey.publicKey, destToken: fTok, amount: p.capital - want })], [liqKey]);
    else say(`takeover portfolio capital $${U(p.capital)} <= $${U(want)}: nothing to do`);
  }
  else if (cmd === "probe") await probe(a[0]);
  else if (cmd === "unbuffer") await unbuffer(a[0]);
  else if (cmd === "upgrade-slot") await upgradeSlot();
  else if (cmd === "cu") await cu();
  else throw new Error("usage: _r9-liq9-bed.ts goto | state | sizes | victim | refresh | probe | unbuffer | upgrade-slot | cu");
  void mani;
  process.exit(0);
})().catch((e) => { console.error("ERR", String((e as Error)?.stack ?? e).replace(/api-key=[^ &"]+/g, "api-key=***").slice(0, 1200)); process.exit(1); });
