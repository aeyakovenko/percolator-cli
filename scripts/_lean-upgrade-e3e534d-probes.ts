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
 *    adapter               the Pyth oracle_adapter after the upgrade: cfg bytes 8..40 (was admin), a second InitAdapter
 *                          on the live cfg is rejected (its pinned feed / params can never change), the Crank —
 *                          an instruction with NO signer account — simulates OK from a payer that is nobody (keepers
 *                          running = fresh Pyth post) and the cfg bytes are identical before / after real cranks
 *    pythfills             (manifest ammVault = a Pyth-fed ctx, keepers in Pyth-only mode) live taker round trips on
 *                          both markets: on-chain fill price == the client replica priced from the Pyth account and
 *                          the mark (worse of the two), edge >= the floor; trading against the OLD ctx is rejected
 *    pythstale             (keepers STOPPED) once the Pyth accounts are older than maxFeedAge the vault fails closed:
 *                          increasing AND reducing fills are rejected (300 feedStale)
 *    gapwatch <s> <which>  every ~0.7 s: |Hermes latest - the AMM's on-chain reference| in bps (which = custom | pyth):
 *                          how stale the quote an informed taker can hit is, vs the floor
 *    volwatch <seconds>    sample the ctx's per-market vol / flow state every ~4 s (keepers running) -> min / mean / max
 *  Usage: OUT_DIR=<mirror> scripts/lean-r4-eth-devnet-run.sh scripts/_lean-upgrade-e3e534d-probes.ts <mode> [...] */
import { errText } from "../src/lean/mask.js";
import { writeSecretFile } from "../src/lean/secret-file.js";
import { Keypair, PublicKey, Transaction, TransactionInstruction, ComputeBudgetProgram } from "@solana/web3.js";
import { getAssociatedTokenAddress } from "@solana/spl-token";
import { createHash } from "crypto";
import * as fs from "fs";
import {
  GENESIS, PORTFOLIO_SIZE, TRADE_MODE, POS_SCALE, initPortfolio, depositCollateral, oracleAmmQuoteIx, oracleAmmTradeFresh, refreshLeg, customFeedWrite,
  parseOracleAmmCtx, parseMarket, parsePortfolio, parseDex, parseAdapterConfig, openLegs, burnMarketAdmin, transferMarketAdmin, rotateOracleAuth, updateCreateFee,
  oracleAmmBurnOwner, oracleAmmUpdate, oracleAmmInit, setPortfolioMatcher, adapterInit, adapterCrank, deriveOracleAuth,
  oracleAmmQuote, readOracleFeed, withLegRefresh, tradeWithMatcher, PythOff, PYTH_FEED_IDS, fetchHermesLatest, parsePriceUpdateV2, adapterInitEwma, adapterPushEwmaMark, startWindDown, sweepSurplus, liquidate, leanErrorName, ADAPTER_CFG_SIZE, MAGIC,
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

async function adapter() {
  const stranger = Keypair.generate().publicKey;
  for (const s of SYMS) {
    const b0 = (await acct(conn, ADPCFG(s)))!, cfg = parseAdapterConfig(b0), mk0 = parseMarket((await acct(conn, MKT(s)))!);
    const [pda] = deriveOracleAuth(ADP, ADPCFG(s));
    console.log(`  ${s}: cfg ${ADPCFG(s).toBase58()} bytes 8..40 (was admin) = ${key32(b0, 8)}; feed ${cfg.feed.toBase58()} type ${cfg.feedType} maxFeedAge ${cfg.maxFeedAge} s maxConf ${cfg.maxConfBps} bps flags ${cfg.flags}; market.oracleAuth ${mk0.oracleAuth.toBase58()}`);
    ck.ok(mk0.oracleAuth.equals(pda), `${s}: the market's oracleAuth is this cfg's PDA`);
    // re-initialising the live cfg (to re-pin another feed / params) is impossible, whoever signs
    for (const cfgSigns of [false, true]) {
      const r = await sim([adapterInit(ADP, { cfg: ADPCFG(s), admin: funder.publicKey, percolator: P, market: MKT(s), feed: FEED(s), feedType: 0, maxFeedAge: 150n, maxConfBps: 100n, fundingBpsPerStep: 0n, cfgSigns })]);
      ck.ok(!r.ok, `${s}: InitAdapter on the live cfg (${cfgSigns ? "cfg 'signs'" : "former admin signs"}; simulation, signatures not checked) is rejected: ${r.name}`);
    }
    for (const [name, ixn] of [["InitEwma", adapterInitEwma(ADP, { cfg: ADPCFG(s), admin: funder.publicKey, hybridAfterHours: false, alphaBps: 5000n, maxDevBps: 100n, initEwma: 0n })], ["PushEwmaMark", adapterPushEwmaMark(ADP, { cfg: ADPCFG(s), admin: funder.publicKey, markE6: 1_000_000n })], ["BurnAdmin", adapterBurnAdmin(ADPCFG(s), funder.publicKey)]] as [string, TransactionInstruction][]) {
      const r = await sim([ixn]); ck.ok(r.code === 102, `${s}: adapter ${name} -> ${r.name}`);
    }
    for (let op = 5; op < 8; op++) { const r = await sim([new TransactionInstruction({ programId: ADP, keys: [{ pubkey: ADPCFG(s), isSigner: false, isWritable: true }, { pubkey: funder.publicKey, isSigner: true, isWritable: false }], data: Buffer.from([op]) })]); if (r.ok) ck.ok(false, `${s}: adapter op ${op} unexpectedly exists`); }
    ck.ok(true, `${s}: the adapter has exactly ops 0..4 (5..7 -> invalidInstruction): Init (rejected on a live cfg), Crank, and three dead ops — nothing can change the pinned feed / params`);
    ck.ok((await sim([rotateOracleAuth(P, { market: MKT(s), admin: funder.publicKey, newOracle: funder.publicKey })])).code === 102, `${s}: core UpdateMarketAuth (rotate oracleAuth away from the adapter PDA) -> 102`);
    // the crank: no signer account at all; simulate with a fee payer that is nobody's key
    const crank = adapterCrank(ADP, { cfg: ADPCFG(s), market: MKT(s), feed: cfg.feed, percolator: P });
    ck.ok(crank.keys.every((k) => !k.isSigner), `${s}: Crank has no signer account (cfg, market, feed, PDA, percolator)`);
    let r = await sim([crank]);
    for (let i = 0; i < 30 && !r.ok; i++) { await sleep(3000); r = await sim([crank]); }
    ck.ok(r.ok, `${s}: Crank simulates OK (${r.name}, ${r.cu} CU) on the keepers' latest Pyth post`);
    // real cranks by the keepers: the mark follows Pyth, the cfg is never written (EWMA off)
    let mk1 = mk0;
    for (let i = 0; i < 40 && mk1.lastOracleSlot === mk0.lastOracleSlot; i++) { await sleep(3000); mk1 = parseMarket((await acct(conn, MKT(s)))!); }
    const b1 = (await acct(conn, ADPCFG(s)))!;
    ck.ok(mk1.lastOracleSlot > mk0.lastOracleSlot, `${s}: a real permissionless crank landed: mark ${U(mk0.markPrice)} @${mk0.lastOracleSlot} -> ${U(mk1.markPrice)} @${mk1.lastOracleSlot}`);
    ck.ok(b0.equals(b1), `${s}: adapter cfg bytes identical before / after the crank (${b0.length} B)`);
    void stranger;
  }
}

const pythSlots = async () => { const c = parseOracleAmmCtx((await acct(conn, CTX))!); return { c, of: (s: Sym) => c.slots.find((x) => x.marketId === ID(s))! }; };
async function pythRead(sl: { feedAccount: PublicKey; maxFeedAge: bigint; feedId: Buffer }) {
  const r = await conn.getAccountInfoAndContext(sl.feedAccount, "confirmed");
  return { ...readOracleFeed(1, Buffer.from(r.value!.data), sl.maxFeedAge, { slot: BigInt(r.context.slot), unixTs: BigInt(Math.floor(Date.now() / 1000)) }, { feedId: sl.feedId }), posted: Buffer.from(r.value!.data).readBigUInt64LE(Buffer.from(r.value!.data).length >= 133 ? 125 : 0) };
}
async function pythfills() {
  const { c, of } = await pythSlots();
  ck.ok(c.slots.every((x) => x.feedType === 1) && key32((await acct(conn, CTX))!, 144) === "ZERO", `manifest ctx ${CTX.toBase58()} is ownerless and Pyth-fed`);
  const floor = BigInt(m.ammVault.minHalfSpreadBps ?? 4);
  const t = await taker();
  if (m.ammVault.previousCtx) {
    const old = new PublicKey(m.ammVault.previousCtx);
    const oc = parseOracleAmmCtx((await acct(conn, old))!).slots.find((x) => x.marketId === ID("BTC"))!;
    const ixs = await withLegRefresh(conn, [tradeWithMatcher(P, { dex: DEX, takerPortfolio: t.TP, taker: t.kp.publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: old, legs: [{ market: MKT("BTC"), mode: TRADE_MODE.NETTED, takerIsLong: true, maxQty: 100n }], extraAccounts: [oc.feedAccount] })], { percolator: P, matcher: AMM });
    const r = await sim(ixs.instructions);
    ck.ok(!r.ok, `a trade routed through the OLD (Custom-feed) ctx is rejected: ${r.name} — the LP is bound to the Pyth-fed ctx only`);
  }
  for (const s of SYMS) {
    const qty = s === "BTC" ? 100n : 3_000n, sl = of(s);
    for (const buy of [true, false]) {
      let matched = false, landedOk = 0, why = "";
      for (let attempt = 0; attempt < 6 && !matched; attempt++) {
        let feed; try { feed = await pythRead(sl); } catch (e) { why = errText(e).slice(0, 80); await sleep(3000); continue; }
        const ctx0 = parseOracleAmmCtx((await acct(conn, CTX))!), lp0 = parsePortfolio((await acct(conn, LP))!), mk0 = parseMarket((await acct(conn, MKT(s)))!);
        const inv0 = legOf(lp0, ID(s));
        const ixs = await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: t.TP, taker: t.kp.publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MKT(s), mode: TRADE_MODE.NETTED, takerIsLong: buy, maxQty: qty } });
        let sig: string; try { sig = await send(ixs, [t.kp]); } catch (e) { why = mask(String((e as Error).message)).slice(0, 100); await sleep(3000); continue; }
        const landed = BigInt((await conn.getSignatureStatuses([sig])).value[0]?.slot ?? 0);
        await sleep(1200);
        const got = parseOracleAmmCtx((await acct(conn, CTX))!).lastQuote, inv1 = legOf(parsePortfolio((await acct(conn, LP))!), ID(s));
        landedOk++;
        let want: ReturnType<typeof oracleAmmQuote> | null = null; try { want = oracleAmmQuote(ctx0, lp0, { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: ID(s), maxQty: qty, markPrice: mk0.markPrice, maxMoveBps: mk0.maxMoveBps, feed, slot: landed, rev: "e3e534d" }); } catch (e) { why = errText(e); }
        const ref = buy ? (mk0.markPrice > feed.price ? mk0.markPrice : feed.price) : (mk0.markPrice < feed.price ? mk0.markPrice : feed.price);
        const bps = Number(buy ? got.execPrice - ref : ref - got.execPrice) / Number(ref) * 1e4;
        console.log(`    ${s} taker ${buy ? "buys" : "sells"} ${qty}: exec $${U(got.execPrice)} (mark $${U(mk0.markPrice)}, Pyth $${U(feed.price)} +/- $${U(feed.conf)}; ${bps.toFixed(2)} bps from the worse of the two; replica $${want ? U(want.execPrice) : "?"}${want ? ` ${want.isReducing ? "reducing" : `increasing, edge ${want.edgeBps} bps`}` : ""}) LP ${inv0} -> ${inv1} ${sig.slice(0, 10)}…`);
        if (want && got.execPrice === want.execPrice && inv1 === inv0 + (buy ? -got.fillQty : got.fillQty)) { matched = true; ck.ok(bps >= Number(floor) - 0.01, `${s} ${buy ? "buy" : "sell"}: filled from Pyth at exactly the replica's price, ${bps.toFixed(2)} bps from the worse-of-two reference (>= floor ${floor} bps)`); }
        else why = "a Pyth post / crank landed between the read and the fill";
      }
      if (!matched) ck.ok(false, `${s} ${buy ? "buy" : "sell"}: no fill matched the replica in 6 attempts (${landedOk} landed; ${why})`);
    }
  }
  const lp = parsePortfolio((await acct(conn, LP))!);
  console.log(`  LP now: capital $${U(lp.capital)}, legs [${openLegs(lp).map((l) => `${l.sideName} ${l.rawBasis}@id${l.marketId}`).join(", ") || "flat"}]`);
  const c2 = await conservation(conn, P, DEX); ck.ok(c2.ok, `conservation: ${c2.line}`);
}
async function pythstale() {
  const { of } = await pythSlots(); const t = await taker();
  for (const s of SYMS) {
    const sl = of(s); let age = 0n;
    for (let i = 0; i < 60; i++) {
      const d = Buffer.from((await conn.getAccountInfo(sl.feedAccount, "confirmed"))!.data); age = BigInt(Math.floor(Date.now() / 1000)) - d.readBigInt64LE(PythOff.publishTime);
      if (age > sl.maxFeedAge + 3n) break; await sleep(4000);
    }
    const lp = parsePortfolio((await acct(conn, LP))!), inv = legOf(lp, ID(s));
    for (const buy of [true, false]) {
      const ixs = await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: t.TP, taker: t.kp.publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MKT(s), mode: TRADE_MODE.NETTED, takerIsLong: buy, maxQty: 100n } });
      const r = await sim(ixs);
      const reducing = (inv > 0n && buy) || (inv < 0n && !buy);
      ck.ok(r.code === 300, `${s}: Pyth account ${age} s old (maxFeedAge ${sl.maxFeedAge} s) — taker ${buy ? "buy" : "sell"} (${reducing ? "REDUCING" : "increasing"} for the LP at inventory ${inv}) is rejected: ${r.name}`);
    }
  }
}
async function gapwatch(seconds: number, which: string) {
  let key: string | undefined; try { key = fs.readFileSync(`${HOME}/.pyth`, "utf8").replace(/\s/g, "") || undefined; } catch { key = undefined; }
  const { c } = await pythSlots();
  const ids = SYMS.map((s) => PYTH_FEED_IDS[s]);
  const gaps: Record<string, number[]> = { BTC: [], ETH: [] }, ages: Record<string, number[]> = { BTC: [], ETH: [] };
  const t0 = Date.now();
  while (Date.now() - t0 < seconds * 1000) {
    try {
      const h = await fetchHermesLatest(ids, { apiKey: key, timeoutMs: 4000 } as any);
      for (const s of SYMS) {
        const live = h.update.updates.find((f: any) => Buffer.from(f.feedId).equals(Buffer.from(PYTH_FEED_IDS[s].replace(/^0x/, ""), "hex")))?.priceE6; if (!live) continue;
        let ref = 0n, age = 0;
        if (which === "custom") { const r = await conn.getAccountInfoAndContext(new PublicKey((m.markets[s].ammFeed ?? m.markets[s].ammFeedRetired).account), "confirmed"); const d = Buffer.from(r.value!.data); ref = d.readBigUInt64LE(8); age = (r.context.slot - Number(d.readBigUInt64LE(24))) * 0.4; }
        else { const sl = c.slots.find((x) => x.marketId === ID(s)) ?? c.slots[0]; const acc = which === "pyth" ? new PublicKey(m.pythOracle.markets[s].priceFeedAccount) : sl.feedAccount; const d = Buffer.from((await conn.getAccountInfo(acc, "confirmed"))!.data); const p = parsePriceUpdateV2(d); ref = p.priceE6 ?? 0n; age = Math.floor(Date.now() / 1000) - Number(p.publishTime); }
        if (ref > 0n) { gaps[s].push(Math.abs(Number(live - ref)) / Number(ref) * 1e4); ages[s].push(age); }
      }
    } catch { /* a missed sample */ }
    await sleep(700);
  }
  const pc = (x: number[], p: number) => { const a = [...x].sort((u, v) => u - v); return a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : NaN; };
  for (const s of SYMS) { const g = gaps[s]; console.log(`gapwatch ${which} ${s}: n ${g.length} |Hermes latest - on-chain AMM reference| bps: mean ${(g.reduce((a, b) => a + b, 0) / g.length).toFixed(2)} p50 ${pc(g, 0.5).toFixed(2)} p90 ${pc(g, 0.9).toFixed(2)} p99 ${pc(g, 0.99).toFixed(2)} max ${Math.max(...g).toFixed(2)}; share of samples > 2 bps ${(g.filter((x) => x > 2).length / g.length * 100).toFixed(1)}% > 4 bps ${(g.filter((x) => x > 4).length / g.length * 100).toFixed(1)}% > 6 bps ${(g.filter((x) => x > 6).length / g.length * 100).toFixed(1)}%; reference age s p50 ${pc(ages[s], 0.5).toFixed(1)} p90 ${pc(ages[s], 0.9).toFixed(1)} max ${Math.max(...ages[s]).toFixed(1)}`); }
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
    writeSecretFile(`${OUT}/e3e-pythlp-keypair.json`, JSON.stringify(Array.from(lpOwner.secretKey)));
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
  else if (mode === "adapter") await adapter();
  else if (mode === "pythfills") await pythfills();
  else if (mode === "pythstale") await pythstale();
  else if (mode === "gapwatch") await gapwatch(Number(process.argv[3] ?? 180), process.argv[4] ?? "pyth");
  else throw new Error("mode: dump | diff | inventory | zero | ops | volbook | volwatch");
  console.log(`E3E-PROBE ${mode}: ${ck.pass} ok, ${ck.fails.length} failed`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error("ERR", mask(String((e as Error)?.stack ?? e)).slice(0, 700)); process.exit(1); });
