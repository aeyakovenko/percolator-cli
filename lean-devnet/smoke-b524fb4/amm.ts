/** DEVNET ONLY. percolator-lean a989425: Core Op 23 TradeWithMatcher on the #128 DSL (Impl/TradeMatcherDsl.lean). The SAME vectors
 *  run on the new core and on the CONTROL (de9dd95 core a505c801, hand-written handleTradeWithMatcher). REVIEW-a989425 §1 list.
 *  REAL OracleAmmMatcher (oracle_amm_matcher.so 2a227b13, same bytes as the a989425 build) on a mock CUSTOM feed through the
 *  OracleAdapter, quotes made stateless (no skew / impact / EWMA / basis / conf) so new and ctl see identical prices:
 *    A  in-band fills: mode 0 buy (limit 0, limit hit, limit miss 130), fill == maxQty, partial fill (maxQty > maxFillQty), mode 0 on
 *       an AMM-reducing fill (AMM 103), mode 4 sells (limit hit / miss), mode 1 reduce long and short (limit side flips), mode 4 flip;
 *       band edge (250 bps ctx == im - mm band) and out of band (300 bps ctx, AMM 604)
 *    F  stale feed (AMM 300), stale market oracle on open / reduce, wind-down open / reduce (MKS)
 *    I  taker IM +-1 after the fill (buy and sell, probe-pair method); LP side: AMM entry cap 609 +-1 (the core IM can't bind for an
 *       AMM LP: the entry cap is 10x stricter), core LP IM +-1 through the scripted matcher
 *    U  unbound / revoked / wrong ctx / wrong program / prog = core / non-exec prog / short ctx -> 131
 *  SCRIPTED / HOSTILE matcher (hostile_matcher.so, this dir): bad magic / status / stale seq / wrong seq / price 0 / > MAX_PRICE /
 *    == MAX_PRICE (band 130) / fill 0 / maxQty+1 / u64 max / limit wrong side buy and sell (130) / out of band / garbage / CPI error /
 *    post-CPI shrink of the ctx (#33) / write to a read-only account; k = 2 (long + short) with extraAcc, k = 8, k = 0 / 9 (103)
 *  ALIAS: takerPfl == lpPfl, extra == ctx, extra == market, repeated market -> 109; VAULT bound as the matcher ctx (prog SPL Token /
 *    hostile / AMM): fails, vault bytes + balance unchanged
 *  V16 (the one expected DSL difference): n <= 5 accounts -> NotEnoughAccountKeys on new (InvalidInstructionData on ctl); dup
 *    prefix + short ix -> 109 on new (InvalidInstructionData on ctl); n == 6 -> InvalidInstructionData on both
 *  V after every block: Dex V == SPL == C+I+R+Rew+B, tokens == minted, Dex.totalCapital == sum(capital + lockedMm).
 *  Env as trade.ts plus ${OUT}/aux.json {feedProgram, adapter, matcher, hostile}. */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, LAMPORTS_PER_SOL, type AccountMeta } from "@solana/web3.js";
import { createMint, createAccount, mintTo, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { loadKp, makeConn, sendTx, sendNoPreflight, acct, conservation, sleep, U } from "../../scripts/_lean-lib.js";

const LABEL = process.env.SMOKE_LABEL!, P = new PublicKey(process.env.SMOKE_CORE!), FUNDER = process.env.SMOKE_FUNDER!, OUT = process.env.SMOKE_OUT!;
if (/\/\.config\/solana\/id\.json$/.test(FUNDER)) throw new Error("id.json not used by this smoke");
const AUX = JSON.parse(fs.readFileSync(`${OUT}/aux.json`, "utf8"));
const FEEDPROG = new PublicKey(AUX.feedProgram), ADP = new PublicKey(AUX.adapter), AMM = new PublicKey(AUX.matcher), HOST = new PublicKey(AUX.hostile);
const funder = loadKp(FUNDER), O = funder.publicKey, conn = makeConn(process.env.SOLANA_RPC_URL!);
const E6 = 1_000_000n, MINTED = 300_000n * E6, MAX_PRICE = 1_000_000_000_000n, MRET = 0x5445524d, U64MAX = (1n << 64n) - 1n;
const ROWS = `${OUT}/rows-amm-${LABEL}.json`, rows: any[] = [];
const save = () => fs.writeFileSync(ROWS, JSON.stringify(rows, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n");
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${L.maskSecrets(l)}`);
let pass = 0, fail = 0;
function row(id: string, ok: boolean, what: string, expect: string, actual: string, sig?: string, extra?: any) {
  ok ? pass++ : fail++; rows.push({ id, ok, what, expect, actual, sig: sig ?? null, ...(extra ?? {}) }); save();
  say(`${ok ? "PASS" : "FAIL"} ${id}: ${what} | expect ${expect} | actual ${actual}${sig ? ` | ${sig}` : ""}`);
}
const info = (id: string, what: string) => { rows.push({ id, ok: null, what, actual: what }); save(); say(`info ${id}: ${what}`); };
function outcome(err: string | null): { tag: string; ix: number | null } {
  if (!err) return { tag: "OK", ix: null };
  let j: any; try { j = JSON.parse(err); } catch { return { tag: err.slice(0, 80), ix: null }; }
  const ie = j?.InstructionError; if (!ie) return { tag: err.slice(0, 80), ix: null };
  const v = ie[1]; return { tag: typeof v === "string" ? v : "Custom" in v ? `Custom:${v.Custom}` : JSON.stringify(v), ix: ie[0] };
}
const name = (t: string) => (t === "!OK" ? "(any failure; compared new vs ctl)" : t === "*" ? "(any; compared new vs ctl)" : t.startsWith("Custom:") ? `${t} ${L.leanErrorName(Number(t.slice(7)))}` : t);
const m = (k: PublicKey, w: boolean, s = false): AccountMeta => ({ pubkey: k, isWritable: w, isSigner: s });
const balOf = async (k: PublicKey) => BigInt((await conn.getTokenAccountBalance(k, "confirmed").catch(() => ({ value: { amount: "0" } }))).value.amount);
/** the one expected DSL difference (REVIEW-a989425 vector 16): new code vs control code */
// smoke-b524fb4: BOTH cores now carry the a989425 Op 23 DSL (the ctl is a989425), so both expect the a989425 codes; the de9dd95 codes
// (onCtl) are kept for reference. The amm-ctl run of smoke-b524fb4 predates this line: its 6 V16 FAIL rows are these stale expectations.
const V16 = (onNew: string, _onCtl: string) => onNew;

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`AMM ${LABEL}: core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL); feed ${FEEDPROG.toBase58()} adapter ${ADP.toBase58()} amm ${AMM.toBase58()} hostile ${HOST.toBase58()}`);
  // ================================================================ bed
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const fTok = await createAccount(conn, funder, mint, O, Keypair.generate(), { commitment: "confirmed" });
  await mintTo(conn, funder, mint, fTok, funder, MINTED, [], { commitment: "confirmed" });
  const dexK = Keypair.generate(), DEX = dexK.publicKey;
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: DEX, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: P }), L.initDex(P, { dex: DEX, admin: O, mint, decimals: 6 })], [dexK]);
  const VAULT = L.deriveDexVault(P, DEX)[0], V: L.VaultAccounts = { dex: DEX, mint, vault: VAULT };
  const orc = Keypair.generate(), rewK = Keypair.generate();
  const params = (stale: bigint): L.MarketParams => ({ initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 2n, maxMoveBps: 40n, maxOi: 1_000_000n * E6, maxStaleness: stale, minMm: E6, rewardRecipient: rewK.publicKey });
  const newMarket = async (oracleAuth: PublicKey, stale: bigint) => { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: P }),
      L.createMarket(P, { dex: DEX, market: k.publicKey, mint, oracleAuth, params: params(stale) })], [k]); return k.publicKey; };
  // adapter markets: MKA (vectors) and MKS (stale / wind-down), each on its own mock CUSTOM feed
  const feedWrite = (feed: PublicKey, price: bigint, slot: bigint) => { const d = Buffer.alloc(32); d.writeUInt32LE(L.MAGIC.FEED, 0); d.writeBigUInt64LE(price, 8); d.writeBigUInt64LE(0n, 16); d.writeBigUInt64LE(slot, 24);
    return new TransactionInstruction({ programId: FEEDPROG, keys: [m(feed, true), m(O, false, true)], data: d }); };
  async function adapterMarket(stale: bigint) {
    const feedK = Keypair.generate(), cfgK = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: feedK.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(64), space: 64, programId: FEEDPROG })], [feedK]);
    await sendTx(conn, funder, [feedWrite(feedK.publicKey, 100n * E6, BigInt(await conn.getSlot("confirmed")))]);
    const mk = await newMarket(L.deriveOracleAuth(ADP, cfgK.publicKey)[0], stale);
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: cfgK.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.ADAPTER_CFG_SIZE), space: L.ADAPTER_CFG_SIZE, programId: ADP }),
      L.adapterInit(ADP, { cfg: cfgK.publicKey, payer: O, percolator: P, market: mk, feed: feedK.publicKey, feedType: L.FEED_TYPE.CUSTOM, maxFeedAge: 9000n, maxConfBps: 50n, fundingBpsPerStep: 0n })], [cfgK]);
    return { mk, feed: feedK.publicKey, cfg: cfgK.publicKey };
  }
  const A = await adapterMarket(150n), S = await adapterMarket(30n);
  const MKA = A.mk, FEED = A.feed, MKS = S.mk, FEED2 = S.feed;
  const MAN: PublicKey[] = []; for (let i = 0; i < 8; i++) MAN.push(await newMarket(orc.publicKey, 150n));   // MKB .. MKI (manual oracle)
  const MKB = MAN[0], MKC = MAN[1];
  const mkName = (k: PublicKey) => k.equals(MKA) ? "MKA" : k.equals(MKS) ? "MKS" : MAN.findIndex((x) => x.equals(k)) >= 0 ? `MK${"BCDEFGHI"[MAN.findIndex((x) => x.equals(k))]}` : k.toBase58().slice(0, 6);
  const mkt = async (k: PublicKey) => L.parseMarket((await acct(conn, k))!);
  async function push(k: PublicKey, px = 100n * E6) {
    for (let i = 0; i < 25; i++) {
      const slot = BigInt(await conn.getSlot("confirmed"));
      const ad = k.equals(MKA) ? A : k.equals(MKS) ? S : null;
      const ixs = ad ? [feedWrite(ad.feed, px, slot), L.adapterCrank(ADP, { cfg: ad.cfg, market: k, feed: ad.feed, percolator: P })] : [L.updateOracle(P, { market: k, oracleAuth: orc.publicKey, price: px })];
      const r = await sendNoPreflight(conn, funder, ixs, ad ? [] : [orc]);
      if (r.ok) return;
      const t = outcome(r.err).tag; if (t !== "Custom:104" && t !== "Custom:126") throw new Error(`oracle push ${mkName(k)} ${name(t)} ${r.err}`);
      await sleep(450);
    }
    throw new Error("oracle push never landed");
  }
  // portfolios
  const users: Record<string, Keypair> = {}, pfls: Record<string, PublicKey> = {};
  async function pfl(nm: string, dep: bigint, ownerKp?: Keypair) { const kp = ownerKp ?? Keypair.generate(); users[nm] = kp; const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: P }),
      L.initPortfolio(P, { dex: DEX, portfolio: k.publicKey, owner: kp.publicKey }), ...(dep > 0n ? [L.depositCollateral(P, V, { portfolio: k.publicKey, depositor: O, sourceToken: fTok, amount: dep })] : [])], [k, kp]);
    pfls[nm] = k.publicKey; return k.publicKey; }
  const deposit = (nm: string, amt: bigint) => sendTx(conn, funder, [L.depositCollateral(P, V, { portfolio: pfls[nm], depositor: O, sourceToken: fTok, amount: amt })]);
  const bind = (nm: string, ctx: PublicKey | null) => sendTx(conn, funder, [L.setPortfolioMatcher(P, { portfolio: pfls[nm], owner: users[nm].publicKey, matcherCtx: ctx })], [users[nm]]);
  // OracleAmm ctxs (stateless quotes): ctx pins its LP
  const mA = await mkt(MKA), mS = await mkt(MKS);
  async function ammCtx(lpNm: string, spread: bigint, mk: { mk: PublicKey; feed: PublicKey; cfg: PublicKey }, marketId: bigint) {
    const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.ORACLE_AMM_CTX_SIZE), space: L.ORACLE_AMM_CTX_SIZE, programId: AMM }),
      L.oracleAmmInit(AMM, { ctx: k.publicKey, percolator: P, lpPortfolio: pfls[lpNm], paused: false, cooldownSlots: 0n, maxUtilBps: 20_000n, baseSpreadBps: spread, reduceSpreadBps: spread, maxSkewBps: 0n, impactBps: 0n, confMultBps: 10_000n,
        crossBetaBps: 0, toxicFlowMaxBps: 0, basisSurchargeBps: 0, quadImpactBps: 0, volMultBps: 0, ewmaDecaySlots: 0,
        markets: [{ marketId, feed: mk.feed, feedType: L.FEED_TYPE.CUSTOM, market: mk.mk, adapterCfg: mk.cfg, maxInvQty: 1000n * E6, maxFillQty: 5n * E6, maxFeedAge: 50n, maxConfBps: 50n }] })], [k], 600_000);
    await bind(lpNm, k.publicKey); return k.publicKey;
  }
  await pfl("LP", 50_000n * E6); const CTX = await ammCtx("LP", 5n, A, mA.marketId);
  await pfl("LPe", 5_000n * E6); const CTXe = await ammCtx("LPe", 248n, A, mA.marketId);   // + tradeFee 2 = 250 bps = the band
  await pfl("LPw", 5_000n * E6); const CTXw = await ammCtx("LPw", 249n, A, mA.marketId);   // 251 bps: 1 bp past the band
  await pfl("LPs", 5_000n * E6); const CTXs = await ammCtx("LPs", 5n, S, mS.marketId);
  await pfl("LPc", 10n * E6 - 1n); const CTXc = await ammCtx("LPc", 5n, A, mA.marketId);   // entry cap: 10 x minMm - 1
  await pfl("LP0", 1_000n * E6);                                                          // never bound
  for (const nm of ["TA", "TB", "TC", "TD", "TS", "TP", "TPs", "TR", "TR2"]) await pfl(nm, 5_000n * E6);
  // hostile matcher ctxs (owned by the hostile program; not pinned to an LP)
  const HCTX = Keypair.generate(), HSM = Keypair.generate();
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: HCTX.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(512), space: 512, programId: HOST }),
    SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: HSM.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(24), space: 24, programId: HOST })], [HCTX, HSM]);
  const HC = HCTX.publicKey;
  for (const [nm, d, c] of [["HLP", 5_000n, HC], ["HLPk", 20_000n, HC], ["HLPpr", 5_000n, HC], ["LPsm", 1_000n, HSM.publicKey], ["LPv", 1_000n, VAULT]] as const) { await pfl(nm, d * E6); await bind(nm, c); }
  for (const nm of ["HT", "HTk", "HTpr", "HTim"]) await pfl(nm, 5_000n * E6);
  const bed = { core: P.toBase58(), mint: mint.toBase58(), dex: DEX.toBase58(), vault: VAULT.toBase58(), MKA: MKA.toBase58(), MKS: MKS.toBase58(), MAN: MAN.map((k) => k.toBase58()), feed: FEED.toBase58(), feed2: FEED2.toBase58(),
    ctx: CTX.toBase58(), ctxEdge: CTXe.toBase58(), ctxWide: CTXw.toBase58(), ctxS: CTXs.toBase58(), ctxCap: CTXc.toBase58(), hctx: HC.toBase58(), hsm: HSM.publicKey.toBase58(), pfls: Object.fromEntries(Object.entries(pfls).map(([k, v]) => [k, v.toBase58()])) };
  fs.writeFileSync(`${OUT}/bed-amm-${LABEL}.json`, JSON.stringify(bed, null, 1) + "\n"); say(`bed ${JSON.stringify(bed)}`);

  // ================================================================ helpers
  async function books(id: string) {
    const c = await conservation(conn, P, DEX); let ok = c.ok && c.spl === c.V;
    const tot = (await balOf(fTok)) + (await balOf(VAULT)); ok &&= tot === MINTED;
    let sum = 0n; for (const k of Object.values(pfls)) { const b = await acct(conn, k); if (b && b.readUInt32LE(0) === L.MAGIC.PORTFOLIO) { const p = L.parsePortfolio(b); if (p.dex.equals(DEX)) sum += p.capital + p.totalLockedMm; } }
    const dx = L.parseDex((await acct(conn, DEX))!); ok &&= dx.totalCapital === sum;
    row(`${id}.V`, ok, "Dex V == SPL == C+I+R+Rew+B; tokens == minted; Dex.totalCapital == sum(capital + lockedMm)", "all equal", `${c.line.replace(/@slot \d+ /, "")}; tokens ${U(tot)}; C ${U(dx.totalCapital)} vs pfls ${U(sum)}`);
  }
  const P_ = async (nm: string) => L.parsePortfolio((await acct(conn, pfls[nm]))!);
  const legOf = (p: L.Portfolio, mk: PublicKey) => p.legs.find((l) => l.market.equals(mk));
  const eq = (p: L.Portfolio) => p.capital + p.totalLockedMm;
  const pos = (p: L.Portfolio, mk: PublicKey) => { const l = legOf(p, mk); return !l ? 0n : l.side === L.SIDE.LONG ? l.rawBasis : l.side === L.SIDE.SHORT ? -l.rawBasis : 0n; };
  type Leg = { mode: number; long: boolean; maxQty: bigint; limit?: bigint };
  const twmData = (legs: Leg[], kOverride?: number, len?: number) => {
    const d = Buffer.alloc(len ?? 2 + 18 * legs.length); d[0] = 23; if (d.length > 1) d[1] = kOverride ?? legs.length;
    legs.forEach((l, i) => { const o = 2 + 18 * i; if (o + 18 > d.length) return; d[o] = l.mode; d[o + 1] = l.long ? 1 : 0; d.writeBigUInt64LE(l.maxQty, o + 2); d.writeBigUInt64LE(l.limit ?? 0n, o + 10); });
    return d; };
  const twmKeys = (t: string, lp: string, prog: PublicKey, ctx: PublicKey, mkts: PublicKey[], extras: PublicKey[] = []) =>
    [m(DEX, true), m(pfls[t], true), m(users[t].publicKey, false, true), m(pfls[lp], true), m(prog, false), m(ctx, true), ...mkts.map((k) => m(k, true)), ...extras.map((k) => m(k, false))];
  const tix = (keys: AccountMeta[], d: Buffer) => new TransactionInstruction({ programId: P, keys, data: d });
  const amm = (t: string, lp: string, ctx: PublicKey, leg: Leg, mk = MKA, feed = FEED) => tix(twmKeys(t, lp, AMM, ctx, [mk], [feed]), twmData([leg]));
  async function attempt(id: string, what: string, expect: string | string[], ixs: TransactionInstruction[], signers: Keypair[] = [], watch: PublicKey[] = [], fresh = true, cu = 600_000) {
    await L.assertCluster(conn, "devnet");
    const before = await Promise.all(watch.map((k) => acct(conn, k)));
    const list = fresh ? (await L.withLegRefresh(conn, ixs, { percolator: P })).instructions : ixs;
    const r = await sendNoPreflight(conn, funder, list, signers, cu);
    const o = outcome(r.err), exp = Array.isArray(expect) ? expect : [expect];
    const okv = exp.includes(o.tag) || exp.includes("*") || (exp.includes("!OK") && o.tag !== "OK");
    row(id, okv, what, exp.map(name).join(" | "), `${name(o.tag)}${o.ix !== null ? ` (ix#${o.ix} of ${list.length})` : ""}`, r.sig, { tag: o.tag, ixs: list.length });
    if (o.tag !== "OK" && watch.length) {
      const after = await Promise.all(watch.map((k) => acct(conn, k)));
      if (!before.every((b, i) => (b === null && after[i] === null) || (!!b && !!after[i] && b.equals(after[i]!)))) row(`${id}.frame`, false, "rejected but watched bytes moved", "unchanged", "CHANGED");
    }
    if (o.tag === "OK" && !exp.includes("OK") && !exp.includes("*")) row(`${id}.NEW-ACCEPTANCE`, false, "a reject vector was ACCEPTED", "rejected", "OK");
    return { ...r, tag: o.tag };
  }
  const quote = async (ctx: PublicKey) => { const b = (await acct(conn, ctx))!; return { seq: b.readBigUInt64LE(8), price: b.readBigUInt64LE(16), fill: b.readBigUInt64LE(24) }; };
  /** one real-AMM fill with its exact effect: taker / LP position delta == the quoted fill, OI, and the exec price */
  async function ammFill(id: string, what: string, t: string, lp: string, ctx: PublicKey, leg: Leg, expFill: bigint, mk = MKA, feed = FEED) {
    await push(mk);
    const t0 = await P_(t), l0 = await P_(lp), m0 = await mkt(mk);
    const r = await attempt(id, what, "OK", [amm(t, lp, ctx, leg, mk, feed)], [users[t]]);
    if (r.tag !== "OK") return null;
    const t1 = await P_(t), l1 = await P_(lp), m1 = await mkt(mk), q = await quote(ctx);
    const buying = (leg.mode !== 1 && leg.long) || (leg.mode === 1 && !leg.long);
    const dT = pos(t1, mk) - pos(t0, mk), dL = pos(l1, mk) - pos(l0, mk);
    row(`${id}.books`, q.fill === expFill && dT === (buying ? q.fill : -q.fill) && dL === -dT,
      "taker / LP position moved by exactly the quoted fill, opposite signs", `fill ${U(expFill)}`, `quote (${U(q.price)}, ${U(q.fill)}) seq ${q.seq}; taker ${U(dT)} LP ${U(dL)}; oi ${U(m0.oiLong)}/${U(m0.oiShort)} -> ${U(m1.oiLong)}/${U(m1.oiShort)}; taker eq ${U(eq(t0))} -> ${U(eq(t1))}; LP eq ${U(eq(l0))} -> ${U(eq(l1))}`);
    info(`${id}.q`, `exec ${U(q.price)} fill ${U(q.fill)} mark ${U(m1.markPrice)} | taker d(eq) ${U(eq(t1) - eq(t0))} LP d(eq) ${U(eq(l1) - eq(l0))} | pot +${U(m1.rewardAccrued - m0.rewardAccrued)}`);
    return q;
  }
  // hostile ctx staging: template reply @256..400, behaviour @400, shrink @402, fillBps @404, price offset @406, fillAdd @408
  async function hpoke(beh: number, o: { magic?: number; status?: number; seq?: bigint; quotes?: [bigint, bigint][]; shrink?: number; fillBps?: number; off?: number; fillAdd?: number } = {}) {
    const b = Buffer.alloc(154);
    b.writeUInt32LE(o.magic ?? MRET, 0); b.writeUInt32LE(o.status ?? 0, 4); b.writeBigUInt64LE(o.seq ?? 0n, 8);
    (o.quotes ?? []).forEach(([p, f], j) => { b.writeBigUInt64LE(p, 16 + 16 * j); b.writeBigUInt64LE(f, 24 + 16 * j); });
    b[144] = beh; b.writeUInt16LE(o.shrink ?? 0, 146); b.writeUInt16LE(o.fillBps ?? 10_000, 148); b.writeInt16LE(o.off ?? 0, 150); b.writeInt16LE(o.fillAdd ?? 0, 152);
    const d = Buffer.concat([Buffer.from([0xa0, 0, 1]), b]);   // offset 256
    await sendTx(conn, funder, [new TransactionInstruction({ programId: HOST, keys: [m(HC, true), m(O, false, true)], data: d })]);
  }
  const host = (t: string, lp: string, legs: Leg[], mkts: PublicKey[], extras: PublicKey[] = []) => tix(twmKeys(t, lp, HOST, HC, mkts, extras), twmData(legs));
  await books("S");

  // ================================================================ A: real OracleAmm, in band
  const W = (...n: string[]) => [...n.map((x) => pfls[x]), MKA, DEX];
  const a1 = await ammFill("A1.buy-limit0", "mode 0 TA BUYS 1 from the AMM, limitPrice 0", "TA", "LP", CTX, { mode: 0, long: true, maxQty: E6 }, E6);
  const pAsk = a1?.price ?? 0n;
  await ammFill("A2.buy-limit-hit", `mode 0 TA buys 1 with limitPrice == the ask (${U(pAsk)})`, "TA", "LP", CTX, { mode: 0, long: true, maxQty: E6, limit: pAsk }, E6);
  await push(MKA);
  await attempt("A3.buy-limit-miss", `mode 0 TA buys 1 with limitPrice = ask - 1 (${U(pAsk - 1n)})`, "Custom:130", [amm("TA", "LP", CTX, { mode: 0, long: true, maxQty: E6, limit: pAsk - 1n })], [users.TA], W("TA", "LP"));
  await ammFill("A4.fill-eq-maxQty", "mode 0 TA buys maxQty 5 == the ctx maxFillQty: fill == maxQty", "TA", "LP", CTX, { mode: 0, long: true, maxQty: 5n * E6 }, 5n * E6);
  await ammFill("A5.partial", "mode 0 TA buys maxQty 8 > maxFillQty 5: PARTIAL fill 5, books move by 5", "TA", "LP", CTX, { mode: 0, long: true, maxQty: 8n * E6 }, 5n * E6);
  await push(MKA);
  await attempt("A6.mode0-amm-reducing", "mode 0 TB SELLS 1 to the AMM (which is short: a reducing fill must be mode 1 / 4)", "Custom:103", [amm("TB", "LP", CTX, { mode: 0, long: false, maxQty: E6 })], [users.TB], W("TB", "LP"));
  const a7 = await ammFill("A7.sell-mode4", "mode 4 TB sells 1 (AMM reducing; reduce spread)", "TB", "LP", CTX, { mode: 4, long: false, maxQty: E6 }, E6);
  const pBid = a7?.price ?? 0n;
  await push(MKA);
  await attempt("A8.sell-limit-miss", `mode 4 TB sells 1 with limitPrice = bid + 1 (${U(pBid + 1n)})`, "Custom:130", [amm("TB", "LP", CTX, { mode: 4, long: false, maxQty: E6, limit: pBid + 1n })], [users.TB], W("TB", "LP"));
  await ammFill("A8b.sell-limit-hit", `mode 4 TB sells 1 with limitPrice == the bid (${U(pBid)})`, "TB", "LP", CTX, { mode: 4, long: false, maxQty: E6, limit: pBid }, E6);
  await ammFill("A9.mode1-reduce-long", "mode 1 TA reduces its LONG by 2 (takerIsLong = 1: taker sells)", "TA", "LP", CTX, { mode: 1, long: true, maxQty: 2n * E6 }, 2n * E6);
  await push(MKA);
  await attempt("A9b.mode1-long-limit-miss", `mode 1 reduce long with limit = bid + 1 (a floor: taker sells)`, "Custom:130", [amm("TA", "LP", CTX, { mode: 1, long: true, maxQty: E6, limit: pBid + 1n })], [users.TA], W("TA", "LP"));
  // mode 1 reducing a SHORT needs the LP on the long side: on MKS (AMM flat) TR sells first, then buys back
  await ammFill("A10a.tr-sell", "MKS: mode 0 TR SELLS 2 (AMM flat -> long 2)", "TR", "LPs", CTXs, { mode: 0, long: false, maxQty: 2n * E6 }, 2n * E6, MKS, FEED2);
  { const q = await ammFill("A10.mode1-reduce-short", "MKS: mode 1 TR reduces its SHORT by 1 (takerIsLong = 0: taker buys back; LP reduces its long)", "TR", "LPs", CTXs, { mode: 1, long: false, maxQty: E6 }, E6, MKS, FEED2);
    const ask = q?.price ?? 0n; await push(MKS);
    await attempt("A10b.mode1-short-limit-miss", `MKS: mode 1 reduce short with limit = ask - 1 (${U(ask - 1n)}; a ceiling: taker buys)`, "Custom:130", [amm("TR", "LPs", CTXs, { mode: 1, long: false, maxQty: E6, limit: ask - 1n }, MKS, FEED2)], [users.TR], [pfls.TR, pfls.LPs, MKS, DEX]); }
  await ammFill("A10c.reduce-capped", "MKS: mode 4 TR2 buys maxQty 5 while the AMM is long 1: the reducing fill is capped at its inventory (fill 1)", "TR2", "LPs", CTXs, { mode: 4, long: true, maxQty: 5n * E6 }, E6, MKS, FEED2);
  await ammFill("A11a.tc-open", "mode 0 TC buys 1", "TC", "LP", CTX, { mode: 0, long: true, maxQty: E6 }, E6);
  { const q = await ammFill("A11.mode4-flip", "mode 4 TC sells 3: flips long 1 -> short 2", "TC", "LP", CTX, { mode: 4, long: false, maxQty: 3n * E6 }, 3n * E6);
    const p = await P_("TC"); row("A11.flip", pos(p, MKA) === -2n * E6, "TC is SHORT 2 after the flip", "-2", U(pos(p, MKA))); void q; }
  await ammFill("A12.band-edge", "mode 0 TD buys 1 from the 248 bps ctx (+ fee 2 bps: ask == mark + (im - mm) band exactly)", "TD", "LPe", CTXe, { mode: 0, long: true, maxQty: E6 }, E6);
  await push(MKA);
  await attempt("A13.out-of-band", "mode 0 TD buys 1 from the 249 bps ctx (ask 1 bp past the band: AMM oracleDiverged)", "Custom:604", [amm("TD", "LPw", CTXw, { mode: 0, long: true, maxQty: E6 })], [users.TD], W("TD", "LPw"));
  await books("A");

  // ================================================================ F: feeds, staleness, wind-down
  await push(MKA);
  { const slot = BigInt(await conn.getSlot("confirmed"));
    await sendTx(conn, funder, [feedWrite(FEED, 100n * E6, slot - 120n)]);   // feed 120 slots old (AMM maxFeedAge 50), market oracle fresh
    await attempt("F1.stale-feed", "AMM feed 120 slots old (ctx maxFeedAge 50), market oracle fresh", "Custom:300", [amm("TA", "LP", CTX, { mode: 0, long: true, maxQty: E6 })], [users.TA], W("TA", "LP")); }
  await push(MKA);
  await ammFill("F2.feed-restored", "feed fresh again: mode 0 TA buys 1", "TA", "LP", CTX, { mode: 0, long: true, maxQty: E6 }, E6);
  await ammFill("F3.mks-open", "MKS: mode 0 TS buys 2 (fresh)", "TS", "LPs", CTXs, { mode: 0, long: true, maxQty: 2n * E6 }, 2n * E6, MKS, FEED2);
  { let ms = await mkt(MKS);
    while (BigInt(await conn.getSlot("confirmed")) - ms.lastOracleSlot <= 30n + 3n) await sleep(1000);
    await sendTx(conn, funder, [feedWrite(FEED2, 100n * E6, BigInt(await conn.getSlot("confirmed")))]);   // feed fresh, market oracle stale
    const WS = [pfls.TS, pfls.LPs, MKS, DEX];
    await attempt("F4.stale-open", "MKS market oracle stale (> 30 slots), feed fresh: mode 0 TS buys 1", "Custom:106", [amm("TS", "LPs", CTXs, { mode: 0, long: true, maxQty: E6 }, MKS, FEED2)], [users.TS], WS);
    await attempt("F5.stale-reduce", "MKS oracle stale: mode 1 TS reduces 1 (compared new vs ctl)", "*", [amm("TS", "LPs", CTXs, { mode: 1, long: true, maxQty: E6 }, MKS, FEED2)], [users.TS], WS);
    await attempt("F6.winddown", "StartWindDown MKS", "OK", [L.startWindDown(P, { market: MKS })], [], [], false);
    await sendTx(conn, funder, [feedWrite(FEED2, 100n * E6, BigInt(await conn.getSlot("confirmed")))]);
    await attempt("F7.wd-open", "MKS WINDDOWN: mode 0 TS buys 1", "!OK", [amm("TS", "LPs", CTXs, { mode: 0, long: true, maxQty: E6 }, MKS, FEED2)], [users.TS], WS);
    await attempt("F8.wd-reduce", "MKS WINDDOWN: mode 1 TS reduces 1 (compared new vs ctl)", "*", [amm("TS", "LPs", CTXs, { mode: 1, long: true, maxQty: E6 }, MKS, FEED2)], [users.TS], WS);
    info("F.mks", `MKS status ${(await mkt(MKS)).status}; TS pos ${U(pos(await P_("TS"), MKS))}, LPs pos ${U(pos(await P_("LPs"), MKS))}`); }
  await books("F");

  // ================================================================ I: IM boundary +-1 after the fill
  const Q = 2n * E6;
  for (const [side, leg, probe] of [["buy", { mode: 0, long: true, maxQty: Q }, "TP"], ["sell", { mode: 4, long: false, maxQty: Q }, "TPs"]] as const) {
    await push(MKA);
    const p0 = await P_(probe);
    await attempt(`I0.${side}-probe`, `probe ${probe}: ${side} 2 through the AMM`, "OK", [amm(probe, "LP", CTX, leg)], [users[probe]]);
    const p1 = await P_(probe), need = p1.totalIm + (eq(p0) - eq(p1));
    info(`I0.${side}-need`, `after ${side} 2: totalIm ${U(p1.totalIm)} + (fee + spread) ${U(eq(p0) - eq(p1))} = ${U(need)}`);
    for (const d of [-1n, 0n]) {
      const nm = `TIM${side}${d === 0n ? "0" : "m1"}`; await pfl(nm, need + d); await push(MKA);
      await attempt(`I.${side}${d === 0n ? "-exact" : "-minus1"}`, `TAKER ${side}s 2 via the AMM with ${d === 0n ? "exactly" : "1 atom less than"} totalIm + fee + spread (${U(need + d)})`, d === 0n ? "OK" : "Custom:107", [amm(nm, "LP", CTX, leg)], [users[nm]], d === 0n ? [] : W(nm, "LP"));
      if (d === 0n) { const p = await P_(nm); row(`I.${side}-at-im`, eq(p) === p.totalIm, "taker capital + lockedMm == totalIm exactly after the fill", "equal", `${U(p.capital)} + ${U(p.totalLockedMm)} vs ${U(p.totalIm)}`); }
    }
  }
  // LP side 1: the AMM entry cap (lp.totalIm + max(linear IM, minMm) <= floor(equity / 10)); LPc holds 10 x minMm - 1
  await push(MKA);
  await attempt("I.lp-cap-minus1", "AMM LP equity = 10 x minMm - 1: a 0.1 fill (IM = minMm 1.0) -> AMM imCapExceeded", "Custom:609", [amm("TA", "LPc", CTXc, { mode: 0, long: true, maxQty: E6 / 10n })], [users.TA], W("TA", "LPc"));
  await deposit("LPc", 1n);
  await ammFill("I.lp-cap-exact", "AMM LP equity = 10 x minMm exactly: the 0.1 fill lands", "TA", "LPc", CTXc, { mode: 0, long: true, maxQty: E6 / 10n }, E6 / 10n);
  // LP side 2: core IM of the LP via the scripted matcher (price = mark, fill = maxQty) on MKB
  await push(MKB);
  await hpoke(3);
  { const l0 = await P_("HLPpr");
    await attempt("I1.lp-probe", "probe: HTpr buys 2 from HLPpr through the scripted matcher at mark", "OK", [host("HTpr", "HLPpr", [{ mode: 0, long: true, maxQty: Q }], [MKB])], [users.HTpr]);
    const l1 = await P_("HLPpr"), need = l1.totalIm + (eq(l0) - eq(l1));
    info("I1.lp-need", `LP after selling 2 at mark: totalIm ${U(l1.totalIm)} + fee ${U(eq(l0) - eq(l1))} = ${U(need)}`);
    users.HLPim = Keypair.generate(); await pfl("HLPim", need - 1n, users.HLPim); await bind("HLPim", HC); await push(MKB);
    await attempt("I1.lp-minus1", `LP (scripted matcher) holds 1 atom less than totalIm + fee (${U(need - 1n)}): HTim buys 2`, "Custom:107", [host("HTim", "HLPim", [{ mode: 0, long: true, maxQty: Q }], [MKB])], [users.HTim], [pfls.HTim, pfls.HLPim, MKB, DEX]);
    await deposit("HLPim", 1n); await push(MKB);
    await attempt("I1.lp-exact", `LP holds exactly totalIm + fee (${U(need)}): HTim buys 2`, "OK", [host("HTim", "HLPim", [{ mode: 0, long: true, maxQty: Q }], [MKB])], [users.HTim]);
    const p = await P_("HLPim"); row("I1.lp-at-im", eq(p) === p.totalIm, "LP capital + lockedMm == totalIm exactly after the fill", "equal", `${U(p.capital)} + ${U(p.totalLockedMm)} vs ${U(p.totalIm)}`); }
  await books("I");

  // ================================================================ U: unbound / wrong matcher
  await push(MKA);
  { const notExec = fTok;
    await attempt("U1.unbound", "LP0 never bound a matcher: TWM with the AMM ctx", "Custom:131", [amm("TA", "LP0", CTX, { mode: 0, long: true, maxQty: E6 })], [users.TA], W("TA", "LP0"));
    await attempt("U2.wrong-ctx", "LP bound CTX, the ix passes CTXe (another live AMM ctx)", "Custom:131", [amm("TA", "LP", CTXe, { mode: 0, long: true, maxQty: E6 })], [users.TA], W("TA", "LP"));
    await attempt("U3.ctx-not-owned-by-prog", "matcherProg = hostile, ctx = CTX (owned by the AMM)", "Custom:131", [tix(twmKeys("TA", "LP", HOST, CTX, [MKA], [FEED]), twmData([{ mode: 0, long: true, maxQty: E6 }]))], [users.TA], W("TA", "LP"));
    await attempt("U4.prog-is-core", "matcherProg = the core program itself", "Custom:131", [tix(twmKeys("TA", "LP", P, CTX, [MKA], [FEED]), twmData([{ mode: 0, long: true, maxQty: E6 }]))], [users.TA], W("TA", "LP"));
    await attempt("U5.prog-not-exec", "matcherProg = a token account (not executable)", "Custom:131", [tix(twmKeys("TA", "LP", notExec, CTX, [MKA], [FEED]), twmData([{ mode: 0, long: true, maxQty: E6 }]))], [users.TA], W("TA", "LP"));
    await attempt("U6.amm-prog-hostile-ctx", "HLP bound HCTX (hostile-owned), matcherProg = the AMM", "Custom:131", [tix(twmKeys("HT", "HLP", AMM, HC, [MKB]), twmData([{ mode: 0, long: true, maxQty: E6 }]))], [users.HT], [pfls.HT, pfls.HLP, MKB, DEX, HC]);
    await attempt("U7.ctx-too-short", "LPsm bound a 24-byte hostile-owned ctx (< 16 + 16k)", "Custom:131", [tix(twmKeys("HT", "LPsm", HOST, HSM.publicKey, [MKB]), twmData([{ mode: 0, long: true, maxQty: E6 }]))], [users.HT], [pfls.HT, pfls.LPsm, MKB, DEX]);
    await bind("LPe", null);
    await attempt("U8.revoked", "LPe revoked its matcher (Op 22 null): TWM with CTXe", "Custom:131", [amm("TD", "LPe", CTXe, { mode: 0, long: true, maxQty: E6 })], [users.TD], W("TD", "LPe"));
    await bind("LPe", CTXe); }
  await books("U");

  // ================================================================ H: scripted / hostile matcher on MKB (HT taker, HLP LP)
  const WH = [pfls.HT, pfls.HLP, MKB, DEX, HC];
  const M = 100n * E6, one = E6;
  const buy1 = (limit = 0n): Leg => ({ mode: 0, long: true, maxQty: one, limit });
  async function hv(id: string, what: string, expect: string | string[], beh: number, o: Parameters<typeof hpoke>[1], legs: Leg[], extras: PublicKey[] = [], watch = WH) {
    await push(MKB); await hpoke(beh, o);
    return attempt(id, what, expect, [host("HT", "HLP", legs, [MKB], extras)], [users.HT], expect === "OK" ? [] : watch);
  }
  { const h0 = await P_("HT");
    await hv("H0.valid", "valid scripted reply: (mark, 1) for maxQty 1", "OK", 0, { quotes: [[M, one]] }, [buy1()]);
    const h1 = await P_("HT"); row("H0.books", pos(h1, MKB) - pos(h0, MKB) === one, "HT +1 long on MKB", "+1", U(pos(h1, MKB) - pos(h0, MKB))); }
  await hv("H1.bad-magic", "reply magic 0x12345678", "Custom:131", 0, { magic: 0x12345678, quotes: [[M, one]] }, [buy1()]);
  await hv("H2.bad-status", "reply status 1", "Custom:131", 0, { status: 1, quotes: [[M, one]] }, [buy1()]);
  await hv("H3.stale-seq-noop", "matcher writes nothing (header seq stays at the previous request)", "Custom:131", 2, {}, [buy1()]);
  { const s = (await acct(conn, HC))!.readBigUInt64LE(8);
    await hv("H3b.wrong-seq", `reply seq = preSeq (${s}), not preSeq + 1`, "Custom:131", 1, { seq: s, quotes: [[M, one]] }, [buy1()]);
    await hv("H3c.seq-plus2", `reply seq = preSeq + 2 (${s + 2n})`, "Custom:131", 1, { seq: s + 2n, quotes: [[M, one]] }, [buy1()]); }
  await hv("H4.price0", "price 0", "Custom:131", 0, { quotes: [[0n, one]] }, [buy1()]);
  await hv("H5.price-over-max", "price MAX_PRICE + 1", "Custom:131", 0, { quotes: [[MAX_PRICE + 1n, one]] }, [buy1()]);
  await hv("H5b.price-max", "price == MAX_PRICE (valid quote, far outside the band)", "Custom:130", 0, { quotes: [[MAX_PRICE, one]] }, [buy1()]);
  await hv("H6.fill0", "fill 0", "Custom:131", 0, { quotes: [[M, 0n]] }, [buy1()]);
  await hv("H7.fill-over-maxQty", "OVERSIZED fill: maxQty + 1", "Custom:131", 0, { quotes: [[M, one + 1n]] }, [buy1()]);
  await hv("H7c.fill-u64max", "fill u64::MAX", "Custom:131", 0, { quotes: [[M, U64MAX]] }, [buy1()]);
  await hv("H7b.fill-eq-maxQty", "fill == maxQty 2", "OK", 0, { quotes: [[M, 2n * one]] }, [{ mode: 0, long: true, maxQty: 2n * one }]);
  await hv("H8.buy-wrong-side", "taker BUYS with limit = mark, matcher returns mark + 1 (wrong side of the limit)", "Custom:130", 0, { quotes: [[M + 1n, one]] }, [buy1(M)]);
  await hv("H8a.buy-limit-hit", "taker buys with limit = mark, matcher returns mark", "OK", 0, { quotes: [[M, one]] }, [buy1(M)]);
  await hv("H8b.sell-wrong-side", "taker SELLS (mode 4) with limit = mark, matcher returns mark - 1", "Custom:130", 0, { quotes: [[M - 1n, one]] }, [{ mode: 4, long: false, maxQty: one, limit: M }]);
  await hv("H8c.sell-limit-hit", "taker sells (mode 4) with limit = mark, matcher returns mark", "OK", 0, { quotes: [[M, one]] }, [{ mode: 4, long: false, maxQty: one, limit: M }]);
  await hv("H8d.mode1-wrong-side", "mode 1 reduce long (taker sells), limit = mark, matcher returns mark - 1", "Custom:130", 0, { quotes: [[M - 1n, one]] }, [{ mode: 1, long: true, maxQty: one, limit: M }]);
  await hv("H9.out-of-band", "limit 0, matcher returns mark + 3% (past the 250 bps band)", "Custom:130", 0, { quotes: [[M + 3n * E6, one]] }, [buy1()]);
  await hv("H10.garbage", "matcher writes 144 pseudo-random bytes", "Custom:131", 6, {}, [buy1()]);
  await hv("H11.cpi-error", "matcher returns Custom(777)", "Custom:777", 7, {}, [buy1()]);
  await hv("H12.shrink-24", "valid reply, then the matcher SHRINKS the ctx to 24 B (fill past the new length; #33)", ["AccountDataTooSmall", "Custom:131"], 4, { quotes: [[M, one]], shrink: 24 }, [buy1()]);
  await hv("H12b.shrink-16", "valid reply, then the ctx shrinks to 16 B (price and fill past the new length)", ["AccountDataTooSmall", "Custom:131"], 4, { quotes: [[M, one]], shrink: 16 }, [buy1()]);
  await hv("H13.write-readonly", "valid reply, then the matcher flips a byte of lpPfl (3-account CPI; read-only for it)", ["ReadonlyDataModified", "ExternalAccountDataModified"], 5, { quotes: [[M, one]] }, [buy1()], [FEED]);
  await books("H");

  // ================================================================ K: leg counts (scripted matcher, AUTO: price = mark, fill = maxQty)
  for (const k of MAN) await push(k);
  await hpoke(3);
  { const t0 = await P_("HTk");
    await attempt("K2.long-short", "k = 2: HTk LONG 1 on MKB + SHORT 1 on MKC in one TWM, extraAcc = FEED (3-account CPI)", "OK", [host("HTk", "HLPk", [{ mode: 0, long: true, maxQty: one }, { mode: 0, long: false, maxQty: one }], [MKB, MKC], [FEED])], [users.HTk]);
    const t1 = await P_("HTk"); row("K2.books", pos(t1, MKB) - pos(t0, MKB) === one && pos(t1, MKC) - pos(t0, MKC) === -one, "HTk +1 MKB / -1 MKC", "+1 / -1", `${U(pos(t1, MKB) - pos(t0, MKB))} / ${U(pos(t1, MKC) - pos(t0, MKC))}`); }
  for (const k of MAN) await push(k);
  { const legs: Leg[] = MAN.map((_k, i) => ({ mode: 4, long: i % 2 === 0, maxQty: one }));
    const t0 = await P_("HTk");
    await attempt("K8.eight-legs", "k = 8: mode 4 on MKB..MKI, alternating long / short, 1-account CPI", "OK", [host("HTk", "HLPk", legs, MAN)], [users.HTk], [], true, 1_400_000);
    const t1 = await P_("HTk"); row("K8.books", MAN.every((k, i) => pos(t1, k) - pos(t0, k) === (i % 2 === 0 ? one : -one)), "every leg moved by +-1", "8 x +-1", MAN.map((k) => U(pos(t1, k) - pos(t0, k))).join(" ")); }
  { const WK = [pfls.HTk, pfls.HLPk, MKB, DEX];
    await attempt("K0.k0", "k = 0 (20-byte ix)", "Custom:103", [tix(twmKeys("HTk", "HLPk", HOST, HC, [MKB]), twmData([{ mode: 0, long: true, maxQty: one }], 0, 20))], [users.HTk], WK, false);
    const nine: Leg[] = [...MAN, MKB].map(() => ({ mode: 0, long: true, maxQty: one }));
    await attempt("K9.k9", "k = 9 (2 + 18 x 9 bytes, 6 + 9 accounts: MKB..MKI + MKS)", "Custom:103", [tix([...twmKeys("HTk", "HLPk", HOST, HC, MAN), m(MKS, true)], twmData(nine))], [users.HTk], WK, false);
    await attempt("K1.mode2", "k = 1 with mode 2 (only 0 / 1 / 4 allowed)", "Custom:103", [tix(twmKeys("HTk", "HLPk", HOST, HC, [MKB]), twmData([{ mode: 2, long: true, maxQty: one }]))], [users.HTk], WK, false);
    await attempt("K1.maxQty0", "k = 1 with maxQty 0", "Custom:103", [tix(twmKeys("HTk", "HLPk", HOST, HC, [MKB]), twmData([{ mode: 0, long: true, maxQty: 0n }]))], [users.HTk], WK, false); }
  await books("K");

  // ================================================================ X: aliasing
  await push(MKB); await hpoke(0, { quotes: [[M, one]] });
  { const WX = [pfls.HT, pfls.HLP, MKB, DEX];
    await attempt("X1.taker-eq-lp", "takerPfl == lpPfl (HLP both, its owner signs)", "Custom:109", [tix(twmKeys("HLP", "HLP", HOST, HC, [MKB]), twmData([buy1()]))], [users.HLP], WX, false);
    await attempt("X2.extra-eq-ctx", "extraAcc == the matcher ctx", "Custom:109", [host("HT", "HLP", [buy1()], [MKB], [HC])], [users.HT], WX, false);
    await attempt("X3.extra-eq-market", "extraAcc == market 0", "Custom:109", [host("HT", "HLP", [buy1()], [MKB], [MKB])], [users.HT], WX, false);
    await attempt("X4.repeated-market", "k = 2 with MKB twice", "Custom:109", [host("HT", "HLP", [buy1(), buy1()], [MKB, MKB])], [users.HT], WX, false);
    await attempt("X5.ctx-eq-lp", "matcherCtx == lpPfl (prefix dup)", "Custom:109", [tix(twmKeys("HT", "HLP", HOST, pfls.HLP, [MKB]), twmData([buy1()]))], [users.HT], WX, false);
    await attempt("X6.prog-eq-ctx", "matcherProg == matcherCtx (prefix dup)", "Custom:109", [tix(twmKeys("HT", "HLP", HC, HC, [MKB]), twmData([buy1()]))], [users.HT], WX, false); }
  await books("X");

  // ================================================================ VAULT bound as the matcher ctx
  await push(MKB);
  { const WV = [VAULT, pfls.HT, pfls.LPv, MKB, DEX]; const vb0 = await balOf(VAULT);
    info("VA.bound", `LPv matcherCtx = ${(await P_("LPv")).matcherCtx.toBase58() === VAULT.toBase58() ? "the DEX VAULT (Op 22 stores any key)" : "?"}`);
    await attempt("VA1.vault-spl", "LPv bound the DEX VAULT; matcherProg = SPL Token, ctx = VAULT (1-account CPI: Token ix 2 on an initialized account)", "!OK", [tix(twmKeys("HT", "LPv", TOKEN_PROGRAM_ID, VAULT, [MKB]), twmData([buy1()]))], [users.HT], WV);
    await attempt("VA2.vault-spl-3acc", "same with extraAcc = FEED (3-account CPI)", "!OK", [tix(twmKeys("HT", "LPv", TOKEN_PROGRAM_ID, VAULT, [MKB], [FEED]), twmData([buy1()]))], [users.HT], WV);
    await attempt("VA3.vault-hostile", "matcherProg = hostile, ctx = VAULT (owner mismatch)", "Custom:131", [tix(twmKeys("HT", "LPv", HOST, VAULT, [MKB]), twmData([buy1()]))], [users.HT], WV);
    await attempt("VA4.vault-amm", "matcherProg = the AMM, ctx = VAULT", "Custom:131", [tix(twmKeys("HT", "LPv", AMM, VAULT, [MKB]), twmData([buy1()]))], [users.HT], WV);
    row("VA.balance", (await balOf(VAULT)) === vb0, "vault token balance unchanged", U(vb0), U(await balOf(VAULT))); }
  await books("VA");

  // ================================================================ V16: the expected DSL difference (n <= 5; dup prefix + short ix)
  await push(MKB); await hpoke(0, { quotes: [[M, one]] });
  { const k6 = twmKeys("HT", "HLP", HOST, HC, [MKB]), d = twmData([buy1()]), WV = [pfls.HT, pfls.HLP, MKB, DEX];
    const IID = "InvalidInstructionData", NEAK = "NotEnoughAccountKeys";
    await attempt("V16.n5-full-ix", "5 accounts (no ctx, no market), full 20-byte ix", V16(NEAK, IID), [tix(k6.slice(0, 5), d)], [users.HT], WV, false);
    await attempt("V16.n3-short-ix", "3 accounts, 2-byte ix", V16(NEAK, IID), [tix(k6.slice(0, 3), d.subarray(0, 2))], [users.HT], WV, false);
    await attempt("V16.n0", "0 accounts, full ix", V16(NEAK, IID), [tix([], d)], [], [], false);
    await attempt("V16.n6-full-ix", "6 accounts (no market), full ix: n >= 7 fails on both", IID, [tix(k6.slice(0, 6), d)], [users.HT], WV, false);
    await attempt("V16.n7-short-ix", "7 accounts, 2-byte ix (no dup): ix length fails on both", IID, [tix(k6, d.subarray(0, 2))], [users.HT], WV, false);
    const dupKeys = [...k6]; dupKeys[3] = m(pfls.HT, true);   // lpPfl := takerPfl
    await attempt("V16.dup-short-ix", "7 accounts with takerPfl == lpPfl and a 2-byte ix", V16("Custom:109", IID), [tix(dupKeys, d.subarray(0, 2))], [users.HT], WV, false);
    await attempt("V16.dup-full-ix", "7 accounts with takerPfl == lpPfl and a full ix (109 on both)", "Custom:109", [tix(dupKeys, d)], [users.HT], WV, false);
    await attempt("V16.dup-n5", "5 accounts with a dup (slot 3 = slot 1), full ix", V16(NEAK, IID), [tix(dupKeys.slice(0, 5), d)], [users.HT], WV, false);
    const dup2 = [...k6]; dup2[5] = m(pfls.HT, true);           // matcherCtx := takerPfl
    await attempt("V16.dup-ctx-short-ix", "7 accounts with matcherCtx == takerPfl and a 19-byte ix", V16("Custom:109", IID), [tix(dup2, d.subarray(0, 19))], [users.HT], WV, false); }
  await books("V16");

  // ================================================================ last (it may leave HCTX at 32 B): shrink to exactly 16 + 16k
  await hv("H12c.shrink-32", "valid reply, then the ctx shrinks to 32 B (exactly 16 + 16k: the reply is still complete)", "OK", 4, { quotes: [[M, one]], shrink: 32 }, [buy1()]);
  info("H12c.ctx-len", `HCTX length after H12c: ${(await conn.getAccountInfo(HC, "confirmed"))?.data.length}`);
  await books("Z");

  say(`DONE ${LABEL}: ${pass} pass, ${fail} fail; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { say(`ABORT ${LABEL}: ${L.maskSecrets(String(e?.stack ?? e))}`); save(); process.exit(2); });
