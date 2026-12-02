/** DEVNET ONLY probes for the 9431d62 / b8cca72 -> e3e534d ("zero admin keys") in-place upgrade proof, against a mirror
 *  in the current mainnet shape (scripts/lean-upgrade-mirror-current.sh + Pyth rotation + tight AMM params).
 *    dump <tag>            every account of the mirror's core / oracle_adapter / reward_module / OracleAmm programs ->
 *                          $OUT_DIR/e3e-bytes-<tag>.json (base64), + conservation line
 *    diff <tagA> <tagB>    accounts whose bytes differ between two dumps (an upgrade with nothing running must show none)
 *    inventory             make the OracleAmm LP hold inventory on BOTH markets (probe taker trades and stays open)
 *    zero                  (OLD binaries only) explicit burns with the rightful key: Market admin -> 0 (UpdateMarketAuth
 *                          role 0), adapter admin -> 0 (BurnAdmin), OracleAmm owner -> 0 (BurnAmmOwner), DEX admin ->
 *                          the incinerator address (UpdateCreateFee cannot store a zero key). ZERO=market,adapter,amm,dex
 *    ops <alive|dead>      simulate every admin/owner-gated op with the key that holds (held) the role and print the
 *                          result; `dead` = expect 102 from all of them (e3e534d), plus the ops whose gate CHANGED:
 *                          StartWindDown (stale-only), SweepSurplus (any signer), Liquidate mode 2 (rejected)
 *    volbook               the keepers' vol-booking transaction on a market where the LP holds inventory, with a MOVED
 *                          feed price: bare [feed write, quote] vs [feed write, RefreshLeg(LP), quote] — result + CU
 *    pythctx               (e3e534d matcher) the NO-FEED-AUTHORITY alternative: a NEW ownerless ctx whose slots read the
 *                          markets' own Pyth price accounts (the adapter cfg's feed, pinned by InitOracleAmm), a fresh
 *                          LP bound to it, one taker round trip per market; also shows that a ctx on the keeper-written
 *                          Custom feed can no longer be CREATED (feed != the market's adapter feed)
 *    volwatch <seconds>    sample the ctx's per-market vol / flow state every ~4 s (keepers running) -> min / mean / max
 *  Usage: OUT_DIR=<mirror> scripts/lean-r4-eth-devnet-run.sh scripts/_lean-upgrade-e3e534d-probes.ts <mode> [...] */
import { Keypair, PublicKey, Transaction, TransactionInstruction, ComputeBudgetProgram } from "@solana/web3.js";
import { getAssociatedTokenAddress } from "@solana/spl-token";
import { createHash } from "crypto";
import * as fs from "fs";
import {
  GENESIS, PORTFOLIO_SIZE, TRADE_MODE, POS_SCALE, initPortfolio, depositCollateral, oracleAmmQuoteIx, oracleAmmTradeFresh, refreshLeg, customFeedWrite,
  parseOracleAmmCtx, parseMarket, parsePortfolio, parseDex, parseAdapterConfig, openLegs, burnMarketAdmin, transferMarketAdmin, rotateOracleAuth, updateCreateFee,
  oracleAmmBurnOwner, oracleAmmUpdate, oracleAmmInit, setPortfolioMatcher, adapterInitEwma, adapterPushEwmaMark, startWindDown, sweepSurplus, liquidate, leanErrorName, ADAPTER_CFG_SIZE, MAGIC,
  type VaultAccounts, type OracleAmmParams,
} from "../src/lean/index.js";
import { HOME, U, mask, loadKp, makeConn, sendTx, newAccountIx, acct, waitFor, readManifest, Checks, conservation, deriveDexVault, legOf, sleep } from "./_r4-eth-lib.js";

const mode = process.argv[2];
const OUT = process.env.OUT_DIR!;
const conn = makeConn(process.env.SOLANA_RPC_URL!);
const m = readManifest(process.env.LEAN_MANIFEST!);
const funder = loadKp(`${HOME}/.config/solana/id.json`);
const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex), MINT = new PublicKey(m.usdc), ADP = new PublicKey(m.oracleAdapter), RWD = new PublicKey(m.rewardModule);
const CTX = new PublicKey(m.ammVault.ctx), AMM = new PublicKey(m.ammVault.matcherProgram), LP = new PublicKey(m.ammVault.lpPortfolio);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
type Sym = "BTC" | "ETH";
const SYMS: Sym[] = ["BTC", "ETH"];
const MKT = (s: Sym) => new PublicKey(m.markets[s].market), FEED = (s: Sym) => new PublicKey(m.markets[s].ammFeed.account), ID = (s: Sym) => BigInt(m.markets[s].marketId);
const ADPCFG = (s: Sym) => new PublicKey(m.pythOracle.markets[s].adapterCfg);
const INCINERATOR = new PublicKey("1nc1nerator11111111111111111111111111111111");
const ck = new Checks();
const send = (ixs: TransactionInstruction[], s: Keypair[] = []) => sendTx(conn, funder, ixs, s);
const key32 = (b: Buffer, o: number) => { const s = b.subarray(o, o + 32); return s.every((x) => x === 0) ? "ZERO" : new PublicKey(s).toBase58(); };
const adapterBurnAdmin = (cfg: PublicKey, admin: PublicKey) => new TransactionInstruction({ programId: ADP, keys: [{ pubkey: cfg, isSigner: false, isWritable: true }, { pubkey: admin, isSigner: true, isWritable: false }], data: Buffer.from([4]) });

/** simulate unsigned (sigVerify off): { ok, code, name, cu } */
async function sim(ixs: TransactionInstruction[], payer = funder.publicKey): Promise<{ ok: boolean; code: number | null; name: string; cu: number; ix: number | null }> {
  const tx = new Transaction({ feePayer: payer, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...ixs);
  const r = (await conn.simulateTransaction(tx)).value;
  const cu = r.unitsConsumed ?? 0;
  if (!r.err) return { ok: true, code: null, name: "OK", cu, ix: null };
  const ie = (r.err as any).InstructionError;
  if (ie && typeof ie[1] === "object" && "Custom" in ie[1]) return { ok: false, code: ie[1].Custom, name: `${ie[1].Custom} ${leanErrorName(ie[1].Custom)}`, cu, ix: ie[0] - 1 };
  return { ok: false, code: null, name: JSON.stringify(r.err), cu, ix: ie ? ie[0] - 1 : null };
}

async function taker() {
  const path = `${OUT}/e3e-taker-keypair.json`, pp = `${OUT}/e3e-taker-portfolio.txt`;
  if (!fs.existsSync(path)) fs.writeFileSync(path, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  const kp = loadKp(path), O = funder.publicKey, fTok = await getAssociatedTokenAddress(MINT, O);
  if (!fs.existsSync(pp)) {
    const a = await newAccountIx(conn, O, PORTFOLIO_SIZE, P);
    fs.writeFileSync(pp, a.kp.publicKey.toBase58());
    await send([a.ix, initPortfolio(P, { dex: DEX, portfolio: a.kp.publicKey, owner: kp.publicKey }), depositCollateral(P, V, { portfolio: a.kp.publicKey, depositor: O, sourceToken: fTok, amount: 20n * POS_SCALE })], [a.kp, kp]);
    await waitFor(conn, a.kp.publicKey, (b) => parsePortfolio(b).capital > 0n, "e3e taker");
  }
  return { kp, TP: new PublicKey(fs.readFileSync(pp, "utf8").trim()) };
}

async function dump(tag: string) {
  const out: Record<string, Record<string, string>> = {};
  let n = 0; const h = createHash("sha256");
  for (const [name, prog] of [["percolator", P], ["oracle_adapter", ADP], ["reward_module", RWD], ["oracle_amm_matcher", AMM]] as [string, PublicKey][]) {
    const accs = (await conn.getProgramAccounts(prog, { commitment: "confirmed" })).sort((a, b) => a.pubkey.toBase58().localeCompare(b.pubkey.toBase58()));
    out[name] = {};
    for (const a of accs) { out[name][a.pubkey.toBase58()] = Buffer.from(a.account.data).toString("base64"); h.update(a.pubkey.toBuffer()); h.update(a.account.data); n++; }
    console.log(`  ${name} ${prog.toBase58()}: ${accs.length} accounts`);
  }
  fs.writeFileSync(`${OUT}/e3e-bytes-${tag}.json`, JSON.stringify(out));
  const c = await conservation(conn, P, DEX);
  console.log(`dump ${tag}: ${n} accounts, sha256 over (key, data) ${h.digest("hex")}`);
  console.log(`conservation @${tag}: ${c.line}`);
  ck.ok(c.ok, `V == SPL == C+I+R+S+Rew @${tag}`);
}

function diff(a: string, b: string) {
  const A = JSON.parse(fs.readFileSync(`${OUT}/e3e-bytes-${a}.json`, "utf8")), B = JSON.parse(fs.readFileSync(`${OUT}/e3e-bytes-${b}.json`, "utf8"));
  let changed = 0, total = 0;
  for (const prog of Object.keys(A)) {
    const keys = new Set([...Object.keys(A[prog]), ...Object.keys(B[prog] ?? {})]);
    for (const k of keys) {
      total++;
      const x = A[prog][k], y = B[prog]?.[k];
      if (x === y) continue;
      changed++;
      if (!x || !y) { console.log(`  ${prog} ${k}: ${x ? "REMOVED" : "ADDED"}`); continue; }
      const bx = Buffer.from(x, "base64"), by = Buffer.from(y, "base64"); const offs: number[] = [];
      for (let i = 0; i < Math.max(bx.length, by.length); i++) if (bx[i] !== by[i]) offs.push(i);
      console.log(`  ${prog} ${k}: ${bx.length} -> ${by.length} B, ${offs.length} bytes differ (offsets ${offs.slice(0, 24).join(",")}${offs.length > 24 ? ",…" : ""})`);
    }
  }
  console.log(`diff ${a} -> ${b}: ${changed} of ${total} accounts changed`);
  if (process.argv.includes("--expect-none")) ck.ok(changed === 0, `no account byte changed between ${a} and ${b}`);
}

async function inventory() {
  const t = await taker();
  for (const s of SYMS) {
    const lp = parsePortfolio((await acct(conn, LP))!);
    const have = legOf(lp, ID(s));
    if (have !== 0n) { console.log(`  LP already holds ${have} on ${s}`); continue; }
    const qty = s === "BTC" ? 100n : 3_000n;
    const ixs = await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: t.TP, taker: t.kp.publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MKT(s), mode: TRADE_MODE.NETTED, takerIsLong: s === "BTC", maxQty: qty } });
    const sig = await send(ixs, [t.kp]);
    console.log(`  taker ${s === "BTC" ? "bought" : "sold"} ${qty} ${s} vs the AMM ${sig.slice(0, 12)}…`);
  }
  await sleep(1500);
  const lp = parsePortfolio((await acct(conn, LP))!);
  for (const s of SYMS) ck.ok(legOf(lp, ID(s)) !== 0n, `LP holds inventory on ${s}: ${legOf(lp, ID(s))}`);
  console.log(`conservation: ${(await conservation(conn, P, DEX)).line}`);
}

async function zero() {
  const what = (process.env.ZERO ?? "market,adapter,amm,dex").split(",");
  const O = funder.publicKey;
  if (what.includes("market")) for (const s of SYMS) {
    const before = key32((await acct(conn, MKT(s)))!, 80);
    if (before === "ZERO") { console.log(`  ${s} market admin already ZERO`); continue; }
    const sig = await send([burnMarketAdmin(P, { market: MKT(s), admin: O })]);
    await sleep(1200);
    ck.ok(key32((await acct(conn, MKT(s)))!, 80) === "ZERO", `${s} market admin ${before} -> ZERO (UpdateMarketAuth role 0, ${sig.slice(0, 12)}…)`);
  }
  if (what.includes("adapter")) for (const s of SYMS) {
    const before = key32((await acct(conn, ADPCFG(s)))!, 8);
    if (before === "ZERO") { console.log(`  ${s} adapter admin already ZERO`); continue; }
    const sig = await send([adapterBurnAdmin(ADPCFG(s), O)]);
    await sleep(1200);
    ck.ok(key32((await acct(conn, ADPCFG(s)))!, 8) === "ZERO", `${s} adapter cfg admin ${before} -> ZERO (BurnAdmin op 4, ${sig.slice(0, 12)}…)`);
  }
  if (what.includes("amm")) {
    const before = key32((await acct(conn, CTX))!, 144);
    if (before === "ZERO") console.log("  OracleAmm owner already ZERO");
    else { const sig = await send([oracleAmmBurnOwner(AMM, { ctx: CTX, owner: O })]); await sleep(1200); ck.ok(key32((await acct(conn, CTX))!, 144) === "ZERO", `OracleAmm ctx owner ${before} -> ZERO (BurnAmmOwner op 3, ${sig.slice(0, 12)}…)`); }
  }
  if (what.includes("dex")) {
    const d = (await acct(conn, DEX))!; const before = key32(d, 8);
    if (before === INCINERATOR.toBase58() || before === "ZERO") console.log(`  DEX admin already ${before}`);
    else { const sig = await send([updateCreateFee(P, { dex: DEX, admin: O, newFee: parseDex(d).createFee, newAdmin: INCINERATOR })]); await sleep(1200); ck.ok(key32((await acct(conn, DEX))!, 8) === INCINERATOR.toBase58(), `DEX admin ${before} -> ${INCINERATOR.toBase58()} (keyless; UpdateCreateFee cannot store zero, ${sig.slice(0, 12)}…)`); }
  }
  console.log(`conservation: ${(await conservation(conn, P, DEX)).line}`);
}

async function ops(expect: "alive" | "dead") {
  const O = funder.publicKey, rnd = Keypair.generate().publicKey;
  const dexB = (await acct(conn, DEX))!; const dex = parseDex(dexB);
  const c = parseOracleAmmCtx((await acct(conn, CTX))!);
  const params: OracleAmmParams = { paused: c.paused, baseSpreadBps: c.baseSpreadBps, reduceSpreadBps: c.reduceSpreadBps, maxSkewBps: c.maxSkewBps, impactBps: c.impactBps, confMultBps: c.confMultBps, maxUtilBps: c.maxUtilBps,
    crossBetaBps: Number(c.crossBetaBps), toxicFlowMaxBps: Number(c.toxicFlowMaxBps), basisSurchargeBps: Number(c.basisSurchargeBps), quadImpactBps: Number(c.quadImpactBps), volMultBps: Number(c.volMultBps), ewmaDecaySlots: Number(c.ewmaDecaySlots) } as any;
  console.log(`role bytes now: DEX@8 ${key32(dexB, 8)}; ${(await Promise.all(SYMS.map(async (s) => `${s} market@80 ${key32((await acct(conn, MKT(s)))!, 80)} adapter@8 ${key32((await acct(conn, ADPCFG(s)))!, 8)}`))).join("; ")}; OracleAmm ctx@144 ${key32((await acct(conn, CTX))!, 144)}`);
  const rows: [string, TransactionInstruction[], PublicKey?][] = [
    ["core op 1 UpdateCreateFee (DEX admin)", [updateCreateFee(P, { dex: DEX, admin: O, newFee: dex.createFee })]],
    ...SYMS.flatMap((s): [string, TransactionInstruction[]][] => [
      [`core op 3 UpdateMarketAuth role 1 ${s}: rotate oracleAuth (market admin)`, [rotateOracleAuth(P, { market: MKT(s), admin: O, newOracle: new PublicKey(m.markets[s].oracleAuth ?? m.oracleAuth) })]],
      [`core op 3 UpdateMarketAuth role 0 ${s}: transfer admin`, [transferMarketAdmin(P, { market: MKT(s), admin: O, newAdmin: rnd })]],
      [`core op 3 UpdateMarketAuth role 0 ${s}: burn admin`, [burnMarketAdmin(P, { market: MKT(s), admin: O })]],
      [`core op 14 StartWindDown ${s} by the (former) admin, oracle FRESH`, [startWindDown(P, { market: MKT(s), caller: O })]],
      [`adapter op 2 InitEwma ${s} (adapter admin)`, [adapterInitEwma(ADP, { cfg: ADPCFG(s), admin: O, hybridAfterHours: false, alphaBps: 5000n, maxDevBps: 100n, initEwma: 0n })]],
      [`adapter op 3 PushEwmaMark ${s} (adapter admin)`, [adapterPushEwmaMark(ADP, { cfg: ADPCFG(s), admin: O, markE6: 1_000_000n })]],
      [`adapter op 4 BurnAdmin ${s} (adapter admin)`, [adapterBurnAdmin(ADPCFG(s), O)]],
    ]),
    ["OracleAmm op 1 UpdateOracleAmm: same params (ctx owner)", [oracleAmmUpdate(AMM, { ctx: CTX, owner: O, ...params })]],
    ["OracleAmm op 1 UpdateOracleAmm: PAUSE (ctx owner)", [oracleAmmUpdate(AMM, { ctx: CTX, owner: O, ...params, paused: true })]],
    ["OracleAmm op 1 UpdateOracleAmm: BTC caps (ctx owner)", [oracleAmmUpdate(AMM, { ctx: CTX, owner: O, ...params, slot: { index: 0, maxInvQty: c.slots[0].maxInvQty, maxFillQty: c.slots[0].maxFillQty } })]],
    ["OracleAmm op 3 BurnAmmOwner (ctx owner)", [oracleAmmBurnOwner(AMM, { ctx: CTX, owner: O })]],
    ["core op 20 SweepSurplus by the (former) DEX admin", [sweepSurplus(P, V, { admin: O, feeVault: dex.feeVault })]],
    ["core op 20 SweepSurplus by a RANDOM signer", [sweepSurplus(P, V, { admin: rnd, feeVault: dex.feeVault })]],
    ["core op 12 Liquidate mode 2 (a healthy portfolio; e3e534d rejects the mode itself)", [...openLegs(parsePortfolio((await acct(conn, LP))!)).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: LP })), (() => { const ix = liquidate(P, V, { market: MKT("BTC"), portfolio: LP, liquidatorToken: dex.feeVault, mode: 0, reqQty: 0n }); const d = Buffer.from(ix.data); d.writeUInt8(2, 1); return new TransactionInstruction({ programId: ix.programId, keys: [...ix.keys, ...SYMS.map((s) => ({ pubkey: MKT(s), isSigner: false, isWritable: false })).filter((k) => !ix.keys.some((x) => x.pubkey.equals(k.pubkey)))], data: d }); })()]],
  ];
  const res: Record<string, string> = {};
  for (const [name, ixs, payer] of rows) {
    const r = await sim(ixs, payer ?? O);
    res[name] = r.name;
    console.log(`  ${r.ok ? "OK      " : "REJECTED"} ${name}: ${r.name} (${r.cu} CU)`);
  }
  if (expect === "dead") {
    for (const [name] of rows) {
      if (/UpdateCreateFee|UpdateMarketAuth|InitEwma|PushEwmaMark|BurnAdmin|UpdateOracleAmm|BurnAmmOwner/.test(name)) ck.ok(res[name].startsWith("102 "), `${name} -> 102 unauthorized for the rightful key`);
      else if (/StartWindDown/.test(name)) ck.ok(!res[name].startsWith("OK"), `${name} -> rejected (${res[name]}): no early wind-down, stale-oracle only`);
      else if (/RANDOM/.test(name)) ck.ok(!res[name].startsWith("102 "), `${name} -> not an authorization failure (${res[name]}): SweepSurplus is permissionless, destination still the pinned feeVault`);
      else if (/Liquidate mode 2/.test(name)) ck.ok(res[name].startsWith("103 "), `${name} -> 103 invalidParams`);
    }
  }
  fs.writeFileSync(`${OUT}/e3e-ops-${expect}-${Date.now()}.json`, JSON.stringify(res, null, 1));
}

async function volbook() {
  const lp = parsePortfolio((await acct(conn, LP))!);
  const oracle = loadKp(process.env.ORACLE_KEYPAIR!);
  for (const s of SYMS) {
    const inv = legOf(lp, ID(s));
    const mk = parseMarket((await acct(conn, MKT(s)))!);
    const fb = (await acct(conn, FEED(s)))!; const feedP = fb.readBigUInt64LE(8);
    const slot = BigInt(await conn.getSlot("confirmed"));
    const moved = feedP + feedP * 3n / 10_000n;        // a 3 bps move, like a keeper MOVE write
    const write = customFeedWrite(new PublicKey(m.markets[s].ammFeed.program), { feed: FEED(s), authority: oracle.publicKey, price: moved, publishSlot: slot });
    const quote = (buy: boolean) => oracleAmmQuoteIx(AMM, { ctx: CTX, feed: FEED(s), lpPortfolio: LP, seq: 7n, offer: { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: mk.marketId, maxQty: 1n, markPrice: moved, maxMoveBps: mk.maxMoveBps } });
    const refresh = refreshLeg(P, { dex: DEX, market: MKT(s), portfolio: LP });
    const bare = await sim([write, quote(true)]), withR = inv !== 0n ? await sim([write, refresh, quote(true)]) : null;
    const calm = await sim([quote(true)]);
    console.log(`  ${s}: LP inventory ${inv}, mark ${U(mk.markPrice)}, feed ${U(feedP)} -> ${U(moved)}`);
    console.log(`     bare   [feed write, quote]                 : ${bare.name} (${bare.cu} CU)`);
    if (withR) console.log(`     fixed  [feed write, RefreshLeg(LP), quote] : ${withR.name} (${withR.cu} CU)`);
    console.log(`     direct [quote] at the stored feed price    : ${calm.name} (${calm.cu} CU)`);
    if (process.env.EXPECT === "e3e534d") {
      ck.ok(inv !== 0n, `${s}: the LP holds inventory (the check is not vacuous)`);
      ck.ok(bare.code === 606, `${s}: bare booking with LP inventory and a moved feed -> 606 stalePortfolio (got ${bare.name})`);
      ck.ok(!!withR?.ok, `${s}: booking with the LP's RefreshLeg in front -> OK (${withR?.name}, ${withR?.cu} CU)`);
    } else if (process.env.EXPECT === "b8cca72") ck.ok(bare.ok, `${s}: bare booking works on b8cca72 (${bare.name})`);
  }
}

async function volwatch(seconds: number) {
  const stat: Record<string, number[]> = { BTC: [], ETH: [] }; const t0 = Date.now();
  while (Date.now() - t0 < seconds * 1000) {
    const r = await conn.getAccountInfoAndContext(CTX, "confirmed"); const c = parseOracleAmmCtx(Buffer.from(r.value!.data));
    const line = SYMS.map((s) => { const sl = c.slots.find((x) => x.marketId === ID(s))!; stat[s].push(Number(sl.volEwmaBps)); return `${s} vol ${sl.volEwmaBps} bps flow ${sl.flowEwmaBiased} lastWrite ${BigInt(r.context.slot) - sl.lastQuoteSlot} slots ago inv ${sl.lastAmmInv}/${sl.lastAmmSide}`; }).join(" | ");
    console.log(`  +${String(Math.round((Date.now() - t0) / 1000)).padStart(4)} s slot ${r.context.slot}: ${line}`);
    await sleep(4000);
  }
  const c = parseOracleAmmCtx((await acct(conn, CTX))!);
  for (const s of SYMS) { const x = stat[s]; console.log(`volwatch ${s}: n ${x.length} vol bps min ${Math.min(...x)} mean ${(x.reduce((a, b) => a + b, 0) / x.length).toFixed(2)} max ${Math.max(...x)}; vol pad = vol * volMult ${c.volMultBps} / 1e4 capped at toxicFlowMax ${c.toxicFlowMaxBps} => mean pad ${(Math.min(Number(c.toxicFlowMaxBps) || 1e9, (x.reduce((a, b) => a + b, 0) / x.length) * Number(c.volMultBps) / 1e4)).toFixed(2)} bps (ewmaDecaySlots ${c.ewmaDecaySlots})`); }
}

async function pythctx() {
  const O = funder.publicKey, fTok = await getAssociatedTokenAddress(MINT, O);
  const live = parseOracleAmmCtx((await acct(conn, CTX))!);
  const params = { paused: false, baseSpreadBps: live.baseSpreadBps, reduceSpreadBps: live.reduceSpreadBps, maxSkewBps: live.maxSkewBps, impactBps: live.impactBps, confMultBps: live.confMultBps, maxUtilBps: live.maxUtilBps,
    crossBetaBps: Number(live.crossBetaBps), toxicFlowMaxBps: Number(live.toxicFlowMaxBps), basisSurchargeBps: Number(live.basisSurchargeBps), quadImpactBps: Number(live.quadImpactBps), volMultBps: Number(live.volMultBps), ewmaDecaySlots: Number(live.ewmaDecaySlots) } as any;
  const spec = (s: Sym, custom: boolean) => {
    const cfg = parseAdapterConfig((await0[s])!), sl = live.slots.find((x) => x.marketId === ID(s))!;
    return custom
      ? { marketId: ID(s), feed: FEED(s), feedType: 0, corrGroup: 1, market: MKT(s), adapterCfg: ADPCFG(s), maxInvQty: sl.maxInvQty, maxFillQty: sl.maxFillQty, maxFeedAge: 150n, maxConfBps: 100n }
      : { marketId: ID(s), feed: cfg.feed, feedType: cfg.feedType, feedId: cfg.feedId, corrGroup: 1, market: MKT(s), adapterCfg: ADPCFG(s), maxInvQty: sl.maxInvQty, maxFillQty: sl.maxFillQty, maxFeedAge: 60n, maxConfBps: 50n };
  };
  const await0: Record<string, Buffer | null> = {}; for (const s of SYMS) await0[s] = await acct(conn, ADPCFG(s));
  // (a) the keeper-written Custom feed can no longer be bound to a market that is driven by a Pyth adapter
  const bad = await newAccountIx(conn, O, 1744, AMM);
  const rBad = await sim([bad.ix, oracleAmmInit(AMM, { ctx: bad.kp.publicKey, owner: O, percolator: P, ...params, markets: SYMS.map((s) => spec(s, true)) })]);
  ck.ok(!rBad.ok, `InitOracleAmm with the keeper-written Custom feeds is rejected on e3e534d: ${rBad.name}`);
  // (b) the old (owner-signed, pairs) form is rejected too
  const rOld = await sim([bad.ix, oracleAmmInit(AMM, { ctx: bad.kp.publicKey, owner: O, percolator: P, ...params, markets: SYMS.map((s) => ({ ...spec(s, false), adapterCfg: undefined })) })]);
  ck.ok(!rOld.ok, `InitOracleAmm in the b8cca72 form (owner signs, (feed, market) pairs) is rejected on e3e534d: ${rOld.name}`);
  // (c) ownerless ctx on the markets' own Pyth price accounts
  const path = `${OUT}/e3e-pythctx.json`;
  let st: any = fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, "utf8")) : null;
  if (!st) {
    const c = await newAccountIx(conn, O, 1744, AMM), lpA = await newAccountIx(conn, O, PORTFOLIO_SIZE, P);
    const lpOwner = Keypair.generate();
    fs.writeFileSync(`${OUT}/e3e-pythlp-keypair.json`, JSON.stringify(Array.from(lpOwner.secretKey)), { mode: 0o600 });
    const sig = await send([c.ix, oracleAmmInit(AMM, { ctx: c.kp.publicKey, owner: O, percolator: P, ...params, markets: SYMS.map((s) => spec(s, false)) })], [c.kp]);
    await waitFor(conn, c.kp.publicKey, (b) => b.readUInt32LE(0) !== 0, "pyth ctx");
    await send([lpA.ix, initPortfolio(P, { dex: DEX, portfolio: lpA.kp.publicKey, owner: lpOwner.publicKey }), depositCollateral(P, V, { portfolio: lpA.kp.publicKey, depositor: O, sourceToken: fTok, amount: 40n * POS_SCALE }),
      setPortfolioMatcher(P, { portfolio: lpA.kp.publicKey, owner: lpOwner.publicKey, matcherCtx: c.kp.publicKey })], [lpA.kp, lpOwner]);
    await waitFor(conn, lpA.kp.publicKey, (b) => parsePortfolio(b).capital > 0n, "pyth LP");
    st = { ctx: c.kp.publicKey.toBase58(), lp: lpA.kp.publicKey.toBase58(), init: sig };
    fs.writeFileSync(path, JSON.stringify(st)); fs.writeFileSync(`${OUT}/e3e-pythlp-portfolio.txt`, st.lp);
  }
  const PCTX = new PublicKey(st.ctx), PLP = new PublicKey(st.lp);
  const cb = (await acct(conn, PCTX))!, pc = parseOracleAmmCtx(cb);
  ck.ok(key32(cb, 144) === "ZERO", `new ctx ${st.ctx}: bytes 144..176 are ZERO — ownerless from birth (created by ${String(st.init).slice(0, 12)}…, signed by the ctx keypair)`);
  for (const s of SYMS) { const sl = pc.slots.find((x) => x.marketId === ID(s))!; const cfg = parseAdapterConfig(await0[s]!); ck.ok(sl.feedType === 1 && sl.feedAccount.equals(cfg.feed), `${s} slot reads the market's own Pyth price account ${sl.feedAccount.toBase58()} (owner ${sl.feedOwner.toBase58().slice(0, 8)}…, maxFeedAge ${sl.maxFeedAge} s): no feed-authority key`); }
  const t = await taker();
  for (const s of SYMS) {
    const qty = s === "BTC" ? 100n : 3_000n;
    const tr = (buy: boolean) => oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: t.TP, taker: t.kp.publicKey, lpPortfolio: PLP, matcherProgram: AMM, matcherCtx: PCTX, leg: { market: MKT(s), mode: TRADE_MODE.NETTED, takerIsLong: buy, maxQty: qty } });
    const before = legOf(parsePortfolio((await acct(conn, PLP))!), ID(s));
    let ok1 = false, why = "";
    for (let i = 0; i < 8 && !ok1; i++) { try { const sig = await send(await tr(true), [t.kp]); why = sig.slice(0, 12); ok1 = true; } catch (e) { why = mask(String((e as Error).message)).slice(0, 120); await sleep(4000); } }
    await sleep(1500);
    const mid = legOf(parsePortfolio((await acct(conn, PLP))!), ID(s));
    ck.ok(ok1 && mid === before - qty, `${s}: taker bought ${qty} from the Pyth-fed ctx with one signature (LP ${before} -> ${mid}; ${why}…)`);
    let ok2 = false;
    for (let i = 0; i < 8 && !ok2; i++) { try { await send(await tr(false), [t.kp]); ok2 = true; } catch (e) { why = mask(String((e as Error).message)).slice(0, 120); await sleep(4000); } }
    await sleep(1500);
    const end = legOf(parsePortfolio((await acct(conn, PLP))!), ID(s));
    ck.ok(ok2 && end === before, `${s}: taker sold it back (LP ${mid} -> ${end})${ok2 ? "" : ` — ${why}`}`);
  }
  const c2 = await conservation(conn, P, DEX); ck.ok(c2.ok, `conservation: ${c2.line}`);
}

(async () => {
  if ((await conn.getGenesisHash()) !== GENESIS.devnet) throw new Error("refusing: not devnet");
  void MAGIC; void ADAPTER_CFG_SIZE; void parseAdapterConfig; void openLegs;
  if (mode === "dump") await dump(process.argv[3]);
  else if (mode === "diff") diff(process.argv[3], process.argv[4]);
  else if (mode === "inventory") await inventory();
  else if (mode === "zero") await zero();
  else if (mode === "ops") await ops(process.argv[3] as "alive" | "dead");
  else if (mode === "volbook") await volbook();
  else if (mode === "volwatch") await volwatch(Number(process.argv[3] ?? 120));
  else if (mode === "pythctx") await pythctx();
  else throw new Error("mode: dump | diff | inventory | zero | ops | volbook | volwatch");
  console.log(`E3E-PROBE ${mode}: ${ck.pass} ok, ${ck.fails.length} failed`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error("ERR", mask(String((e as Error)?.stack ?? e)).slice(0, 700)); process.exit(1); });
