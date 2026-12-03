/** Round 4 -> "NO ADMIN": upgrade the live deployment IN PLACE from percolator-lean 9431d62 (core / oracle_adapter /
 *  reward_module) + b8cca72 (OracleAmmMatcher) to e3e534d, and burn every admin / owner role we hold EXCEPT the program
 *  upgrade authorities. No account is migrated: e3e534d keeps every layout and turns the admin / owner keys into
 *  ignored padding (Dex@8, Market@80, AdapterCfg@8, OracleAmmCtx@144).
 *
 *  DRY by default: reads, simulates and prints the plan; sends nothing and deploys nothing.
 *  --live does it (mainnet-beta additionally needs CONFIRM_MAINNET=yes). Idempotent: every step first checks whether it
 *  is already done, so an interrupted run is simply started again.
 *
 *  Steps
 *   0 preflight  staged ELFs == the pinned e3e534d sha256s; every program is at a KNOWN old/new code hash, upgradeable
 *                by our key and its programdata is large enough; both markets' oracleAuth is the Pyth adapter PDA (it
 *                can never be rotated again); the AMM ctx params == the manifest's (they become PERMANENT); V == SPL ==
 *                C+I+R+S+Rew
 *   1 zero       (old binaries only; skipped with --skip-zero or once a program is upgraded) explicit burns with the
 *                rightful key so the role bytes are really gone and stay gone under ANY binary:
 *                  Market admin -> 0      core op 3 UpdateMarketAuth role 0 (per market)
 *                  adapter admin -> 0     oracle_adapter op 4 BurnAdmin (per cfg)
 *                  OracleAmm owner -> 0   OracleAmmMatcher op 3 BurnAmmOwner
 *                  DEX admin -> 1nc1nerator…  core op 1 UpdateCreateFee (it cannot store a zero key; the incinerator
 *                                             address has no private key). Skip with ZERO=market,adapter,amm.
 *   2 upgrade    core -> oracle_adapter -> reward_module -> OracleAmmMatcher (`solana program deploy`, Agave 4.4.1);
 *                after each: on-chain code == staged ELF, V == SPL == sum. The new core runs with the OLD matcher
 *                (devnet-proven), so nothing is down between the deploys.
 *   3 amm-pyth   (default; --keep-custom-feed skips it) "Pyth fed only": remove the AMM's Custom-feed authority: a ctx's feed binding is IMMUTABLE in
 *                every matcher revision (there is no owner op that re-points it), so this creates a NEW ctx on the e3e534d
 *                matcher — ownerless and immutable from birth, each slot reading the market's own Pyth price account
 *                (the adapter cfg's feed, pinned by InitOracleAmm against Market.oracleAuth) — with the FINAL params
 *                (the live ctx's, or AMM_* / PYTH_AMM_MAX_FEED_AGE / PYTH_AMM_MAX_CONF_BPS overrides), and re-binds
 *                the LP portfolio to it (LP owner signs SetPortfolioMatcher; inventory and cash stay in the LP
 *                portfolio, nothing moves) — ONE transaction [create, InitOracleAmm, SetPortfolioMatcher].
 *                Manifest: ammVault -> the new ctx (previousCtx kept), markets.*.ammFeed -> ammFeedRetired.
 *                KEEPERS MUST THEN RUN PYTH-ONLY: FEED_ONLY=0 (no Custom feed writes), THRESHOLD_BPS = the move
 *                trigger, HEARTBEAT_FRACTION small enough to post at least every ~40 s (the vault fails closed when
 *                the Pyth account is older than maxFeedAge seconds).
 *                WHAT CHANGES FOR TAKERS (measured on devnet, real Pyth data): the program adds the Pyth CONFIDENCE
 *                interval to both sides of the reference (confMultBps >= 10000 is enforced by e3e534d), ~5.8 bps on
 *                BTC and ~9.4 bps on ETH at the time of the test — the "4 bps" vault quotes ~10-14 bps from the mark.
 *                Pyth-only keepers at a 2 bps trigger cost ~0.18 SOL/day (two markets) and there is no vol booking
 *                in that mode. scripts/lean-mainnet-r4-amm-b8208ca.ts (the live smoke) and lean-r4-keepers-start.sh
 *                are NOT adapted to a Pyth-fed vault yet: the smoke for that state is step 4's simulated quotes.
 *   4 verify     every admin op, simulated with the key that used to hold the role, fails 102; StartWindDown on a live
 *                oracle fails 105; the keepers' vol-booking transaction: bare = 606, with the LP's RefreshLeg = OK
 *   5 manifest   commit e3e534d + a `noAdmin` record (code hashes, role bytes, what was burned how, signatures)
 *  AFTER it: restart the keepers (the client detects the e3e534d matcher at start and adds the LP RefreshLeg to the vol
 *  booking; until then every booking fails 606 and the feed is rewritten without it), then run the usual live smoke
 *  (scripts/lean-mainnet-r4-amm-b8208ca.ts --live) and the reward keeper.
 *
 *  Usage:  SOLANA_RPC_URL=... npx tsx scripts/lean-mainnet-r4-e3e534d.ts [--live] [--skip-zero] [--keep-custom-feed] [--only=preflight|zero|upgrade|amm-pyth|verify]
 *  Env:    LEAN_MANIFEST (lean-mainnet-r4.json), FUNDER_KEYPAIR (~/.config/solana/id.json: admin of everything + upgrade
 *          authority + payer), STAGING (/home/ubuntu/build-tree/staging/e3e534d), SOLANA_CLI (~/.local/agave-latest/bin/solana),
 *          ZERO (market,adapter,amm,dex), CONFIRM_MAINNET=yes. */
import { errText } from "../src/lean/mask.js";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { spawnSync } from "child_process";
import { createHash } from "crypto";
import * as fs from "fs";
import {
  GENESIS, TRADE_MODE, parseDex, parseMarket, parsePortfolio, parseOracleAmmCtx, parseAdapterConfig, deriveOracleAuth, openLegs, leanErrorName,
  burnMarketAdmin, rotateOracleAuth, updateCreateFee, oracleAmmBurnOwner, oracleAmmUpdate, adapterInitEwma, startWindDown, refreshLeg, customFeedWrite, oracleAmmQuoteIx,
  ORACLE_AMM_CODE, ORACLE_AMM_CTX_SIZE, oracleAmmInit, setPortfolioMatcher, oracleAmmQuote, readOracleFeed, oracleAmmMinHalfSpreadBps, type OracleAmmParams,
} from "../src/lean/index.js";
import { HOME, mask, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, Checks, conservation, programCodeHash, sleep } from "./_r4-eth-lib.js";

const argv = process.argv.slice(2);
const LIVE = argv.includes("--live"), SKIP_ZERO = argv.includes("--skip-zero"), SKIP_AMM_PYTH = argv.includes("--keep-custom-feed");
const ONLY = argv.find((a) => a.startsWith("--only="))?.slice(7);
const env = (k: string, d: string) => (process.env[k] === undefined || process.env[k] === "" ? d : process.env[k]!);
const MANI_PATH = env("LEAN_MANIFEST", "lean-mainnet-r4.json");
if (!process.env.SOLANA_RPC_URL) throw new Error("set SOLANA_RPC_URL");
const RPC = process.env.SOLANA_RPC_URL;
const conn = makeConn(RPC);
const m = readManifest(MANI_PATH);
const KP_PATH = env("FUNDER_KEYPAIR", `${HOME}/.config/solana/id.json`);
const funder = loadKp(KP_PATH), O = funder.publicKey;
const STAGING = env("STAGING", "/home/ubuntu/build-tree/staging/e3e534d");
const SOLANA = env("SOLANA_CLI", `${HOME}/.local/agave-latest/bin/solana`);
const ZERO = env("ZERO", "market,adapter,amm,dex").split(",");
const INCINERATOR = new PublicKey("1nc1nerator11111111111111111111111111111111");
const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex), ADP = new PublicKey(m.oracleAdapter), RWD = new PublicKey(m.rewardModule);
const AMM = new PublicKey(m.ammVault.matcherProgram), LP = new PublicKey(m.ammVault.lpPortfolio);
let CTX = new PublicKey(m.ammVault.ctx);
const SYMS = Object.keys(m.pythOracle?.markets ?? {}).filter((s) => m.markets?.[s]);
const MKT = (s: string) => new PublicKey(m.markets[s].market), ADPCFG = (s: string) => new PublicKey(m.pythOracle.markets[s].adapterCfg);
const ck = new Checks();
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const key32 = (b: Buffer, o: number) => { const s = b.subarray(o, o + 32); return s.every((x) => x === 0) ? "ZERO" : new PublicKey(s).toBase58(); };
const adapterBurnAdmin = (cfg: PublicKey) => new TransactionInstruction({ programId: ADP, keys: [{ pubkey: cfg, isSigner: false, isWritable: true }, { pubkey: O, isSigner: true, isWritable: false }], data: Buffer.from([4]) });

/** e3e534d ELFs built from the tagged source with lean-svm 8abb4ca (scripts/build-and-test.sh, 17/17 suites) and what they replace */
const PROGRAMS = [
  { name: "percolator", id: P, so: "percolator.so", sha256: "0cd5124bcb5a9e1a1aa8b31ef53e3a6097eddef0bde96ebe3cb0e94a15d945e3", len: 106_544, old: [{ rev: "9431d62", len: 91_872, sha256: "61760d52a284e087998124817590895aa11686601a89cbbaea8024c28020f1b4" }] },
  { name: "oracle_adapter", id: ADP, so: "oracle_adapter.so", sha256: "819948679688d31ffafc77bd9f8e5bd56da04ec8bf1784948b20875ce7728522", len: 18_616, old: [{ rev: "887ba02..9431d62", len: 20_360, sha256: "9968940f63c2c3552750b1115cb2c264a2f0bf282bbba75bde113e5b4c65fe14" }] },
  { name: "reward_module", id: RWD, so: "reward_module.so", sha256: "2f184aec8fad54187d8e9535057706204a20803c74e56155c4966d28929d321e", len: 21_856, old: [{ rev: "887ba02..9431d62", len: 20_728, sha256: "2d91c613f5f8642a63680100f374e79eeafd76c1c77d1605da3f2e3436b2fd5d" }] },
  { name: "oracle_amm_matcher", id: AMM, so: "oracle_amm_matcher.so", sha256: ORACLE_AMM_CODE.e3e534d.sha256, len: ORACLE_AMM_CODE.e3e534d.len, old: [{ rev: "b8cca72", ...ORACLE_AMM_CODE.b8cca72 }] },
] as const;
/** revisions deployed AFTER this runbook that it must accept as "already done" (never downgrade): program name -> builds */
const LATER: Record<string, { rev: string; len: number; sha256: string }[]> = { oracle_amm_matcher: [{ rev: "217e27a", ...ORACLE_AMM_CODE["217e27a"] }] };
type Prog = (typeof PROGRAMS)[number];
const state: Record<string, "old" | "new" | "unknown"> = {};
const sigs: Record<string, string> = {};

async function codeState(p: Prog): Promise<{ st: "old" | "new" | "unknown"; authority: string | null; capacity: number; sha: string }> {
  const n = await programCodeHash(conn, p.id, p.len);
  if (n && n.sha256 === p.sha256 && n.restZero) return { st: "new", authority: n.authority, capacity: n.codeLen, sha: n.sha256 };
  for (const l of LATER[p.name] ?? []) { const h = await programCodeHash(conn, p.id, l.len); if (h && h.sha256 === l.sha256 && h.restZero) return { st: "new", authority: h.authority, capacity: h.codeLen, sha: h.sha256 }; }
  for (const o of p.old) { const h = await programCodeHash(conn, p.id, o.len); if (h && h.sha256 === o.sha256 && h.restZero) return { st: "old", authority: h.authority, capacity: h.codeLen, sha: h.sha256 }; }
  return { st: "unknown", authority: n?.authority ?? null, capacity: n?.codeLen ?? 0, sha: n?.sha256 ?? "not deployed" };
}
async function sim(ixs: TransactionInstruction[]): Promise<{ ok: boolean; code: number | null; name: string; cu: number }> {
  const tx = new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...ixs);
  const r = (await conn.simulateTransaction(tx)).value; const cu = r.unitsConsumed ?? 0;
  if (!r.err) return { ok: true, code: null, name: "OK", cu };
  const ie = (r.err as any).InstructionError;
  if (ie && typeof ie[1] === "object" && "Custom" in ie[1]) return { ok: false, code: ie[1].Custom, name: `${ie[1].Custom} ${leanErrorName(ie[1].Custom)}`, cu };
  return { ok: false, code: null, name: JSON.stringify(r.err), cu };
}
const cons = async (tag: string) => { const c = await conservation(conn, P, DEX); ck.ok(c.ok, `V == SPL == C+I+R+S+Rew ${tag}: ${c.line}`); return c; };
async function roles() {
  const out: Record<string, string> = { dexAdmin: key32((await acct(conn, DEX))!, 8), ammOwner: key32((await acct(conn, CTX))!, 144) };
  for (const s of SYMS) { out[`${s}.marketAdmin`] = key32((await acct(conn, MKT(s)))!, 80); out[`${s}.adapterAdmin`] = key32((await acct(conn, ADPCFG(s)))!, 8); }
  return out;
}

async function preflight() {
  console.log("\n[0 preflight]");
  for (const p of PROGRAMS) {
    let staged = "missing";
    try { const b = fs.readFileSync(`${STAGING}/${p.so}`); staged = sha(b); ck.ok(staged === p.sha256 && b.length === p.len, `staged ${p.so}: ${b.length} B sha256 ${staged.slice(0, 16)}… == pinned e3e534d build`); }
    catch { ck.ok(false, `staged ${STAGING}/${p.so} is readable`); }
    const c = await codeState(p); state[p.name] = c.st;
    ck.ok(c.st !== "unknown", `${p.name} ${p.id.toBase58()}: on-chain code is ${c.st === "new" ? "ALREADY e3e534d (or a later accepted build)" : c.st === "old" ? `the expected old build (${p.old[0].rev})` : `UNKNOWN (sha256 ${c.sha.slice(0, 16)}…)`}`);
    ck.ok(c.authority === O.toBase58(), `${p.name}: upgrade authority ${c.authority} is our key (it is KEPT)`);
    if (c.st === "old") {
      if (c.capacity >= p.len) console.log(`  programdata capacity ${c.capacity} B >= ${p.len} B`);
      else ck.note(`${p.name}: programdata capacity ${c.capacity} B < ${p.len} B — the Agave 4.x CLI extends it during the deploy (devnet-proven on the mirror); mainnet percolator has 160,000 B`);
    }
  }
  const slot = BigInt(await conn.getSlot("confirmed"));
  for (const s of SYMS) {
    const mk = parseMarket((await acct(conn, MKT(s)))!), cfg = parseAdapterConfig((await acct(conn, ADPCFG(s)))!);
    const [pda] = deriveOracleAuth(ADP, ADPCFG(s));
    ck.ok(mk.oracleAuth.equals(pda), `${s}: market oracleAuth ${mk.oracleAuth.toBase58()} == the Pyth adapter PDA of cfg ${ADPCFG(s).toBase58()} — PERMANENT after the upgrade (no rotation, no rollback to the operator key)`);
    ck.ok(cfg.market.equals(MKT(s)) && cfg.feed.toBase58() === m.pythOracle.markets[s].priceFeedAccount && cfg.ewmaAlphaBps === 0n && !cfg.hybridAfterHours, `${s}: adapter cfg -> feed ${cfg.feed.toBase58()} (type ${cfg.feedType}, maxFeedAge ${cfg.maxFeedAge} s, maxConf ${cfg.maxConfBps} bps), EWMA off — PERMANENT`);
    ck.ok(mk.statusName === "Active" && slot - mk.lastOracleSlot <= mk.maxStaleness, `${s}: market Active, oracle age ${slot - mk.lastOracleSlot}/${mk.maxStaleness} slots, adl ${mk.adlLong}/${mk.adlShort}`);
    if (mk.adlLong < 1_000_000_000n || mk.adlShort < 1_000_000_000n) ck.note(`${s}: an ADL index is below 1e9 — the e3e534d core reports isRamping to the matcher, the AMM will refuse inventory-increasing fills on this market`);
  }
  const c = parseOracleAmmCtx((await acct(conn, CTX))!), a = m.ammVault;
  const want = { base: BigInt(a.baseSpreadBps), reduce: BigInt(a.reduceSpreadBps), skew: BigInt(a.maxSkewBps), cross: BigInt(a.crossBetaBps), vol: BigInt(a.volMultBps), impact: BigInt(a.impactBps), quad: BigInt(a.quadImpactBps), tox: BigInt(a.toxicFlowMaxBps), basis: BigInt(a.basisSurchargeBps), decay: BigInt(a.ewmaDecaySlots), conf: BigInt(a.confMultBps), util: BigInt(a.maxUtilBps) };
  const have = { base: c.baseSpreadBps, reduce: c.reduceSpreadBps, skew: c.maxSkewBps, cross: c.crossBetaBps, vol: c.volMultBps, impact: c.impactBps, quad: c.quadImpactBps, tox: c.toxicFlowMaxBps, basis: c.basisSurchargeBps, decay: c.ewmaDecaySlots, conf: c.confMultBps, util: c.maxUtilBps };
  ck.ok(JSON.stringify(have, (_, v) => (typeof v === "bigint" ? v.toString() : v)) === JSON.stringify(want, (_, v) => (typeof v === "bigint" ? v.toString() : v)) && !c.paused,
    `AMM ctx ${CTX.toBase58()} params == manifest, not paused — PERMANENT: base ${have.base} reduce ${have.reduce} maxSkew ${have.skew} crossBeta ${have.cross} volMult ${have.vol} impact ${have.impact} quad ${have.quad} toxicFlowMax ${have.tox} basisSurcharge ${have.basis} ewmaDecaySlots ${have.decay} confMult ${have.conf} maxUtil ${have.util}`);
  for (const sl of c.slots) {
    const e = (a.markets as any[]).find((x) => BigInt(x.marketId) === sl.marketId);
    ck.ok(!!e && BigInt(e.maxInvQty) === sl.maxInvQty && BigInt(e.maxFillQty) === sl.maxFillQty && BigInt(e.maxFeedAge) === sl.maxFeedAge,
      `AMM slot ${e?.symbol ?? sl.marketId}: caps maxInv ${sl.maxInvQty} / maxFill ${sl.maxFillQty}, maxFeedAge ${sl.maxFeedAge} ${sl.feedType === 1 ? "s" : "slots"}, feed ${sl.feedAccount.toBase58()} (type ${sl.feedType}) == manifest — PERMANENT for this ctx`);
  }
  console.log(`  AMM feed: ${c.slots.every((x) => x.feedType === 1) ? "the markets' Pyth price accounts (no feed-authority key)" : `Custom feed accounts written by the operator key ${m.markets?.[SYMS[0]]?.ammFeed?.authority ?? "?"}${SKIP_AMM_PYTH ? " — KEPT (--keep-custom-feed: the operator key stays the AMM's feed authority)" : " — step 3 replaces them with the Pyth price accounts"}`}`);
  const lp = parsePortfolio((await acct(conn, LP))!);
  ck.ok(lp.matcherCtx.equals(CTX), `LP ${LP.toBase58()} is bound to the ctx; capital $${(Number(lp.capital) / 1e6).toFixed(6)}, legs [${openLegs(lp).map((l) => `${l.sideName} ${l.rawBasis}@id${l.marketId}`).join(", ") || "flat"}] (the LP owner keeps SetPortfolioMatcher / Withdraw: ownership, not an admin role)`);
  console.log(`  role bytes now: ${JSON.stringify(await roles())}`);
  await cons("before");
}

async function zero() {
  console.log("\n[1 zero: explicit burns under the OLD binaries]");
  if (SKIP_ZERO) { console.log("  skipped (--skip-zero): the role bytes stay as they are and are IGNORED by e3e534d"); return; }
  const burn = async (what: string, need: boolean, prog: string, target: PublicKey, off: number, want: string, ixn: () => TransactionInstruction) => {
    if (!need) return;
    const now = key32((await acct(conn, target))!, off);
    if (now === want) { console.log(`  ${what}: already ${want}`); return; }
    if (state[prog] !== "old") { ck.note(`${what}: still ${now} but ${prog} is already e3e534d — the op is dead there (102); the bytes are ignored padding`); return; }
    ck.ok(now === O.toBase58(), `${what}: the role is held by our key (${now})`);
    const s = await sim([ixn()]);
    if (!LIVE) { ck.ok(s.ok, `${what}: -> ${want} simulates OK (${s.name}, ${s.cu} CU) — TODO with --live`); return; }
    const sig = await sendTx(conn, funder, [ixn()]); sigs[`zero.${what}`] = sig;
    for (let i = 0; i < 20 && key32((await acct(conn, target))!, off) !== want; i++) await sleep(500);
    ck.ok(key32((await acct(conn, target))!, off) === want, `${what}: ${now} -> ${want} (${sig.slice(0, 16)}…)`);
  };
  for (const s of SYMS) await burn(`${s} market admin`, ZERO.includes("market"), "percolator", MKT(s), 80, "ZERO", () => burnMarketAdmin(P, { market: MKT(s), admin: O }));
  for (const s of SYMS) await burn(`${s} adapter admin`, ZERO.includes("adapter"), "oracle_adapter", ADPCFG(s), 8, "ZERO", () => adapterBurnAdmin(ADPCFG(s)));
  await burn("OracleAmm ctx owner", ZERO.includes("amm"), "oracle_amm_matcher", CTX, 144, "ZERO", () => oracleAmmBurnOwner(AMM, { ctx: CTX, owner: O }));
  const fee = parseDex((await acct(conn, DEX))!).createFee;
  await burn("DEX admin", ZERO.includes("dex"), "percolator", DEX, 8, INCINERATOR.toBase58(), () => updateCreateFee(P, { dex: DEX, admin: O, newFee: fee, newAdmin: INCINERATOR }));
  await cons("after the burns");
}

async function upgrade() {
  console.log("\n[2 upgrade in place]");
  for (const p of PROGRAMS) {
    const c = await codeState(p); state[p.name] = c.st;
    if (c.st === "new") { console.log(`  ${p.name}: already e3e534d (or later)`); continue; }
    if (c.st !== "old") { ck.ok(false, `${p.name}: unknown on-chain code — not touching it`); return; }
    if (!LIVE) { console.log(`  -> TODO ${SOLANA.replace(HOME, "~")} program deploy ${STAGING}/${p.so} --program-id ${p.id.toBase58()} --upgrade-authority <funder> --use-rpc   (${p.len} B, sha256 ${p.sha256.slice(0, 16)}…)`); continue; }
    const r = spawnSync(SOLANA, ["program", "deploy", `${STAGING}/${p.so}`, "--program-id", p.id.toBase58(), "-u", RPC, "-k", KP_PATH, "--upgrade-authority", KP_PATH, "--use-rpc"], { encoding: "utf8" });
    const out = mask(`${r.stdout ?? ""}\n${r.stderr ?? ""}`).split("\n").filter((l) => /^(Program Id|Signature|Error|error)/.test(l));   // never echo the buffer seed phrase
    console.log(`  ${p.name}: ${out.join(" | ") || `(no result line, exit ${r.status})`}`);
    const sig = out.find((l) => l.startsWith("Signature"))?.split(/\s+/)[1]; if (sig) sigs[`deploy.${p.name}`] = sig;
    let after = await codeState(p);
    for (let i = 0; i < 30 && after.st !== "new"; i++) { await sleep(1000); after = await codeState(p); }
    state[p.name] = after.st;
    if (!ck.ok(after.st === "new" && after.authority === O.toBase58(), `${p.name}: on-chain code == staged e3e534d ELF (sha256 ${after.sha.slice(0, 16)}…), upgrade authority unchanged`)) return;
    await sleep(2500);                                  // a freshly deployed program is callable from the next slot
    await cons(`after ${p.name}`);
  }
}

/** The Pyth E6 reading of a ctx slot's feed account as the program computes it (price, conf), or null when unreadable / stale. */
async function pythReading(sl: { feedAccount: PublicKey; maxFeedAge: bigint; feedId: Buffer }) {
  const r = await conn.getAccountInfoAndContext(sl.feedAccount, "confirmed");
  if (!r.value) return null;
  try { return { ...readOracleFeed(1, Buffer.from(r.value.data), sl.maxFeedAge, { slot: BigInt(r.context.slot), unixTs: BigInt(Math.floor(Date.now() / 1000)) }, { feedId: sl.feedId }), slot: BigInt(r.context.slot), err: null as string | null }; }
  catch (e) { return { price: 0n, conf: 0n, slot: BigInt(r.context.slot), err: errText(e) }; }
}

async function ammPyth() {
  console.log("\n[3 amm-pyth: ownerless ctx on the markets' Pyth price accounts, LP re-bound]");
  if (SKIP_AMM_PYTH) { console.log("  skipped (--keep-custom-feed): the vault keeps reading the Custom feeds written by the operator key; keepers unchanged except the LP RefreshLeg in the vol booking"); return; }
  const live = parseOracleAmmCtx((await acct(conn, CTX))!);
  const cfgs = Object.fromEntries(await Promise.all(SYMS.map(async (s) => [s, parseAdapterConfig((await acct(conn, ADPCFG(s)))!)] as const)));
  const mids = Object.fromEntries(await Promise.all(SYMS.map(async (s) => [s, parseMarket((await acct(conn, MKT(s)))!).marketId] as const)));
  if (live.slots.every((sl) => sl.feedType === 1 && SYMS.some((s) => mids[s] === sl.marketId && cfgs[s].feed.equals(sl.feedAccount)))) { console.log(`  already done: ctx ${CTX.toBase58()} reads the Pyth price accounts`); return; }
  if (state.oracle_amm_matcher !== "new") { console.log("  -> TODO after the matcher upgrade (the ownerless InitOracleAmm form exists only on e3e534d): create the ctx + re-bind the LP in one transaction"); return; }
  const lp = parsePortfolio((await acct(conn, LP))!);
  if (!ck.ok(lp.owner.equals(O) && lp.matcherCtx.equals(CTX), `LP ${LP.toBase58()} is owned by our key and bound to the current ctx`)) return;
  const n = (k: string, d: bigint | number) => (process.env[k] === undefined || process.env[k] === "" ? d : typeof d === "bigint" ? BigInt(process.env[k]!) : Number(process.env[k]!));
  const params = { paused: false, baseSpreadBps: n("AMM_BASE_SPREAD_BPS", live.baseSpreadBps), reduceSpreadBps: n("AMM_REDUCE_SPREAD_BPS", live.reduceSpreadBps), maxSkewBps: n("AMM_MAX_SKEW_BPS", live.maxSkewBps),
    impactBps: n("AMM_IMPACT_BPS", live.impactBps), confMultBps: n("AMM_CONF_MULT_BPS", live.confMultBps), maxUtilBps: n("AMM_MAX_UTIL_BPS", live.maxUtilBps),
    crossBetaBps: n("AMM_CROSS_BETA_BPS", Number(live.crossBetaBps)), toxicFlowMaxBps: n("AMM_TOXIC_FLOW_MAX_BPS", Number(live.toxicFlowMaxBps)), basisSurchargeBps: n("AMM_BASIS_SURCHARGE_BPS", Number(live.basisSurchargeBps)),
    quadImpactBps: n("AMM_QUAD_IMPACT_BPS", Number(live.quadImpactBps)), volMultBps: n("AMM_VOL_MULT_BPS", Number(live.volMultBps)), ewmaDecaySlots: n("AMM_EWMA_DECAY_SLOTS", Number(live.ewmaDecaySlots)) } as unknown as OracleAmmParams & { paused: boolean };
  const maxAge = BigInt(env("PYTH_AMM_MAX_FEED_AGE", "60")), maxConf = BigInt(env("PYTH_AMM_MAX_CONF_BPS", "50"));
  const markets = live.slots.map((sl) => { const s = SYMS.find((x) => mids[x] === sl.marketId)!; return { symbol: s, marketId: sl.marketId, feed: cfgs[s].feed, feedType: cfgs[s].feedType, feedId: cfgs[s].feedId, corrGroup: sl.corrGroup, market: MKT(s), adapterCfg: ADPCFG(s), maxInvQty: sl.maxInvQty, maxFillQty: sl.maxFillQty, maxFeedAge: maxAge, maxConfBps: maxConf }; });
  const kpPath = `${MANI_PATH}.amm-pyth-ctx-keypair.json`;
  if (!fs.existsSync(kpPath)) fs.writeFileSync(kpPath, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  const ctxKp = loadKp(kpPath), NEW = ctxKp.publicKey;
  const floor = oracleAmmMinHalfSpreadBps({ baseSpreadBps: BigInt(params.baseSpreadBps as any), reduceSpreadBps: BigInt(params.reduceSpreadBps as any), maxSkewBps: BigInt(params.maxSkewBps as any), crossBetaBps: BigInt(params.crossBetaBps as any) } as any);
  console.log(`  new ctx ${NEW.toBase58()}: base ${params.baseSpreadBps} reduce ${params.reduceSpreadBps} maxSkew ${params.maxSkewBps} crossBeta ${params.crossBetaBps} volMult ${params.volMultBps} impact ${params.impactBps} quad ${params.quadImpactBps} toxicFlowMax ${params.toxicFlowMaxBps} basisSurcharge ${params.basisSurchargeBps} ewmaDecaySlots ${params.ewmaDecaySlots} confMult ${params.confMultBps} maxUtil ${params.maxUtilBps} => net floor ${floor} bps — IMMUTABLE FROM BIRTH (no owner)`);
  for (const k of markets) console.log(`    ${k.symbol}: Pyth account ${k.feed.toBase58()} (feed id pinned), maxFeedAge ${k.maxFeedAge} s, maxConf ${k.maxConfBps} bps, caps ${k.maxInvQty} / ${k.maxFillQty}`);
  const exists = await conn.getAccountInfo(NEW, "confirmed");
  const ixs: TransactionInstruction[] = [];
  if (!exists) ixs.push(SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: NEW, lamports: await conn.getMinimumBalanceForRentExemption(ORACLE_AMM_CTX_SIZE), space: ORACLE_AMM_CTX_SIZE, programId: AMM }));
  if (!exists || Buffer.from(exists.data).readUInt32LE(0) === 0) ixs.push(oracleAmmInit(AMM, { ctx: NEW, owner: O, percolator: P, ...params, markets }));
  ixs.push(setPortfolioMatcher(P, { portfolio: LP, owner: O, matcherCtx: NEW }));
  const s = await sim(ixs);
  if (!ck.ok(s.ok, `[create ctx, InitOracleAmm, SetPortfolioMatcher(LP -> new ctx)] simulates OK (${s.name}, ${s.cu} CU)`)) return;
  if (!LIVE) { console.log("  -> TODO with --live (one transaction; LP inventory and cash do not move)"); return; }
  const before = { capital: lp.capital, legs: openLegs(lp).map((l) => `${l.sideName} ${l.rawBasis}@${l.marketId}`).join(",") };
  const sig = await sendTx(conn, funder, ixs, [ctxKp]); sigs["ammPyth.rebind"] = sig;
  let lp2 = parsePortfolio((await acct(conn, LP))!);
  for (let i = 0; i < 20 && !lp2.matcherCtx.equals(NEW); i++) { await sleep(500); lp2 = parsePortfolio((await acct(conn, LP))!); }
  const nb = (await acct(conn, NEW))!, nc = parseOracleAmmCtx(nb);
  ck.ok(lp2.matcherCtx.equals(NEW) && lp2.capital === before.capital && openLegs(lp2).map((l) => `${l.sideName} ${l.rawBasis}@${l.marketId}`).join(",") === before.legs, `LP re-bound to ${NEW.toBase58()} (${sig.slice(0, 16)}…): capital $${(Number(lp2.capital) / 1e6).toFixed(6)} and legs [${before.legs || "flat"}] unchanged`);
  ck.ok(key32(nb, 144) === "ZERO" && nc.slots.every((sl) => sl.feedType === 1), "new ctx: bytes 144..176 ZERO (ownerless), every slot reads a Pyth PriceUpdateV2 account");
  const mm = readManifest(MANI_PATH);
  mm.ammVault = { ...mm.ammVault, ctx: NEW.toBase58(), previousCtx: CTX.toBase58(), previousFeed: "custom", layout: "b8208ca", matcherRev: "e3e534d", ownerKey: null, feed: "pyth", createdAt: new Date().toISOString(),
    baseSpreadBps: Number(nc.baseSpreadBps), reduceSpreadBps: Number(nc.reduceSpreadBps), maxSkewBps: Number(nc.maxSkewBps), crossBetaBps: Number(nc.crossBetaBps), volMultBps: Number(nc.volMultBps), impactBps: Number(nc.impactBps), quadImpactBps: Number(nc.quadImpactBps),
    toxicFlowMaxBps: Number(nc.toxicFlowMaxBps), basisSurchargeBps: Number(nc.basisSurchargeBps), ewmaDecaySlots: Number(nc.ewmaDecaySlots), confMultBps: Number(nc.confMultBps), maxUtilBps: Number(nc.maxUtilBps), minHalfSpreadBps: Number(floor),
    markets: (mm.ammVault.markets as any[]).map((x) => { const k = markets.find((y) => y.marketId === BigInt(x.marketId))!; return { ...x, feedType: 1, feedAccount: k.feed.toBase58(), feedProgram: nc.slots.find((sl) => sl.marketId === k.marketId)!.feedOwner.toBase58(), maxFeedAge: k.maxFeedAge.toString(), maxFeedAgeUnit: "seconds", maxConfBps: k.maxConfBps.toString() }; }) };
  for (const sym of SYMS) if (mm.markets?.[sym]?.ammFeed) { mm.markets[sym].ammFeedRetired = mm.markets[sym].ammFeed; delete mm.markets[sym].ammFeed; }
  writeManifest(MANI_PATH, mm); Object.assign(m, mm);
  CTX = NEW;
  console.log("  manifest: ammVault -> the Pyth-fed ctx, markets.*.ammFeed -> ammFeedRetired. Keepers: Pyth-only mode from now on (FEED_ONLY=0).");
}

async function verify() {
  console.log("\n[4 verify: the roles are dead]");
  for (const p of PROGRAMS) state[p.name] = (await codeState(p)).st;
  const all = PROGRAMS.every((p) => state[p.name] === "new");
  if (!all) { console.log(`  not everything is e3e534d yet (${JSON.stringify(state)}): showing what each op returns NOW`); }
  const c = parseOracleAmmCtx((await acct(conn, CTX))!);
  const params = { paused: c.paused, baseSpreadBps: c.baseSpreadBps, reduceSpreadBps: c.reduceSpreadBps, maxSkewBps: c.maxSkewBps, impactBps: c.impactBps, confMultBps: c.confMultBps, maxUtilBps: c.maxUtilBps,
    crossBetaBps: Number(c.crossBetaBps), toxicFlowMaxBps: Number(c.toxicFlowMaxBps), basisSurchargeBps: Number(c.basisSurchargeBps), quadImpactBps: Number(c.quadImpactBps), volMultBps: Number(c.volMultBps), ewmaDecaySlots: Number(c.ewmaDecaySlots) } as unknown as OracleAmmParams;
  const fee = parseDex((await acct(conn, DEX))!).createFee;
  const rows: [string, TransactionInstruction, number][] = [
    ["core UpdateCreateFee", updateCreateFee(P, { dex: DEX, admin: O, newFee: fee }), 102],
    ...SYMS.flatMap((s): [string, TransactionInstruction, number][] => [
      [`core UpdateMarketAuth ${s} (rotate oracleAuth)`, rotateOracleAuth(P, { market: MKT(s), admin: O, newOracle: O }), 102],
      [`core UpdateMarketAuth ${s} (burn admin)`, burnMarketAdmin(P, { market: MKT(s), admin: O }), 102],
      [`core StartWindDown ${s} on a LIVE oracle`, startWindDown(P, { market: MKT(s), caller: O }), 105],
      [`adapter InitEwma ${s}`, adapterInitEwma(ADP, { cfg: ADPCFG(s), admin: O, hybridAfterHours: false, alphaBps: 5000n, maxDevBps: 100n, initEwma: 0n }), 102],
      [`adapter BurnAdmin ${s}`, adapterBurnAdmin(ADPCFG(s)), 102],
    ]),
    ["OracleAmm UpdateOracleAmm (pause)", oracleAmmUpdate(AMM, { ctx: CTX, owner: O, ...params, paused: true }), 102],
    ["OracleAmm BurnAmmOwner", oracleAmmBurnOwner(AMM, { ctx: CTX, owner: O }), 102],
  ];
  // a Pyth-fed ctx: simulated direct quotes (free) must equal the client replica priced from the Pyth account + the mark
  if (c.slots.every((sl) => sl.feedType === 1)) {
    const lpNow = parsePortfolio((await acct(conn, LP))!);
    for (const s of SYMS) {
      const mk = parseMarket((await acct(conn, MKT(s)))!), sl = c.slots.find((x) => x.marketId === mk.marketId)!;
      const hasLeg = openLegs(lpNow).some((l) => l.marketId === mk.marketId);
      let done = false, last = "";
      for (let attempt = 0; attempt < 12 && !done; attempt++) {
        const feed = await pythReading(sl);
        if (!feed || feed.err) { last = feed?.err ?? "no feed account"; await sleep(3000); continue; }
        const res: string[] = []; let okAll = true;
        for (const buy of [true, false]) {
          const ctxNow = parseOracleAmmCtx((await acct(conn, CTX))!), lpP = parsePortfolio((await acct(conn, LP))!), mkNow = parseMarket((await acct(conn, MKT(s)))!);
          const offer = { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: mk.marketId, maxQty: 1n, markPrice: mkNow.markPrice, maxMoveBps: mkNow.maxMoveBps };
          const tx = new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(...(hasLeg ? [refreshLeg(P, { dex: DEX, market: MKT(s), portfolio: LP })] : []), oracleAmmQuoteIx(AMM, { ctx: CTX, feed: sl.feedAccount, lpPortfolio: LP, seq: 5n, offer }));
          const r = await conn.simulateTransaction(tx, undefined, [CTX]);
          if (r.value.err) { okAll = false; last = JSON.stringify(r.value.err); break; }
          const got = parseOracleAmmCtx(Buffer.from(r.value.accounts![0]!.data[0], "base64")).lastQuote.execPrice;
          let want = 0n; try { want = oracleAmmQuote(ctxNow, lpP, { ...offer, feed, slot: BigInt(r.context.slot), rev: "e3e534d" }).execPrice; } catch (e) { last = errText(e); }
          const ref = buy ? (mkNow.markPrice > feed.price ? mkNow.markPrice : feed.price) : (mkNow.markPrice < feed.price ? mkNow.markPrice : feed.price);
          res.push(`${buy ? "ask" : "bid"} $${(Number(got) / 1e6).toFixed(6)} = ${(Number(buy ? got - ref : ref - got) / Number(ref) * 1e4).toFixed(2)} bps ${buy ? "above max" : "below min"}(mark $${(Number(mkNow.markPrice) / 1e6).toFixed(4)}, Pyth $${(Number(feed.price) / 1e6).toFixed(4)})`);
          if (got !== want) { okAll = false; last = `on-chain ${got} != replica ${want} (a Pyth post / crank landed in between: retrying)`; break; }
        }
        if (okAll) { done = true; ck.ok(true, `${s}: the vault quotes from the Pyth account, worse-of-two vs the mark, exactly as the client replica: ${res.join("; ")}`); } else await sleep(2500);
      }
      if (!done) ck.ok(false, `${s}: simulated quote from the Pyth-fed ctx == replica (${last}) — are the keepers posting Pyth updates?`);
    }
  }
  for (const [name, ixn, code] of rows) {
    const r = await sim([ixn]);
    if (all) ck.ok(r.code === code, `${name}: ${r.name} (expected ${code} ${leanErrorName(code)})`);
    else console.log(`  ${r.ok ? "STILL ALIVE" : "rejected   "} ${name}: ${r.name}`);
  }
  // the keepers' vol booking on the new matcher (simulated; signatures are not checked in a simulation)
  const lp = parsePortfolio((await acct(conn, LP))!);
  for (const s of SYMS) {
    const e = m.markets[s]; if (!e.ammFeed) continue;
    const feed = new PublicKey(e.ammFeed.account), auth = new PublicKey(e.ammFeed.authority), mk = parseMarket((await acct(conn, MKT(s)))!);
    const feedP = (await acct(conn, feed))!.readBigUInt64LE(8), moved = feedP + (feedP * 3n) / 10_000n, slot = BigInt(await conn.getSlot("confirmed"));
    const write = customFeedWrite(new PublicKey(e.ammFeed.program), { feed, authority: auth, price: moved, publishSlot: slot });
    const quote = oracleAmmQuoteIx(AMM, { ctx: CTX, feed, lpPortfolio: LP, seq: 7n, offer: { mode: TRADE_MODE.NETTED, takerIsLong: true, marketId: mk.marketId, maxQty: 1n, markPrice: moved, maxMoveBps: mk.maxMoveBps } });
    const hasLeg = openLegs(lp).some((l) => l.marketId === mk.marketId);
    const bare = await sim([write, quote]), fixed = hasLeg ? await sim([write, refreshLeg(P, { dex: DEX, market: MKT(s), portfolio: LP }), quote]) : bare;
    console.log(`  ${s} vol booking (LP ${hasLeg ? "holds" : "has no"} inventory): bare [feed write, quote] = ${bare.name}; with RefreshLeg(LP) = ${fixed.name} (${fixed.cu} CU)`);
    if (state.oracle_amm_matcher === "new") { ck.ok(fixed.ok, `${s}: the keepers' vol booking works with the LP RefreshLeg in front`); if (hasLeg) ck.ok(bare.code === 606, `${s}: the OLD keeper transaction (no RefreshLeg) is rejected with 606 — restart the keepers on the new client`); }
  }
  await cons("after");
  return all;
}

(async () => {
  const g = await conn.getGenesisHash();
  const cluster = g === GENESIS.mainnet ? "mainnet-beta" : g === GENESIS.devnet ? "devnet" : "unknown";
  if (cluster === "unknown") throw new Error("unknown cluster");
  if (cluster === "mainnet-beta" && LIVE && process.env.CONFIRM_MAINNET !== "yes") throw new Error("refusing to send on mainnet-beta without CONFIRM_MAINNET=yes");
  console.log(`${LIVE ? "LIVE" : "DRY"} no-admin upgrade to e3e534d on ${cluster}; manifest ${MANI_PATH}; key ${O.toBase58()}; markets ${SYMS.join(", ")}`);
  const run = (s: string) => !ONLY || ONLY === s;
  await preflight();
  if (ck.fails.length) { console.log(`\nR4-E3E534D ${LIVE ? "LIVE" : "DRY"}: preflight FAILED (${ck.fails.length}) — nothing was changed`); process.exit(1); }
  const rolesBefore = await roles();
  if (run("zero")) await zero();
  if (ck.fails.length) { console.log(`\nR4-E3E534D: a burn failed — stopping before the upgrade`); process.exit(1); }
  if (run("upgrade")) await upgrade();
  if (!ck.fails.length && (run("amm-pyth") || run("upgrade"))) await ammPyth();
  let all = false;
  if (!ck.fails.length && (run("verify") || run("upgrade"))) all = await verify();
  if (LIVE && all && !ck.fails.length) {
    console.log("\n[5 manifest]");
    const mm = readManifest(MANI_PATH);
    mm.noAdmin = { ...(mm.noAdmin ?? {}), commit: "e3e534d", sourceTip: "c63ba59 (0859119 and c63ba59 build byte-identical shared ELFs)", previousCommit: mm.noAdmin?.previousCommit ?? mm.commit, at: new Date().toISOString(), leanSvm: "8abb4ca",
      programs: Object.fromEntries(PROGRAMS.map((p) => [p.name, { id: p.id.toBase58(), sha256: p.sha256, len: p.len }])),
      upgradeAuthorityKept: O.toBase58(), rolesBefore, rolesAfter: await roles(),
      deadOps: ["core 1 UpdateCreateFee", "core 3 UpdateMarketAuth", "adapter 2 InitEwma", "adapter 3 PushEwmaMark", "adapter 4 BurnAdmin", "oracleAmm 1 UpdateOracleAmm", "oracleAmm 3 BurnAmmOwner"],
      changedOps: ["core 14 StartWindDown: stale oracle only", "core 20 SweepSurplus: any signer, to the pinned feeVault", "core 12 Liquidate: mode <= 1", "oracleAmm 2 Quote: LP leg refreshed in the same slot (606)", "reward 2 SubmitBid: a fresh receipt signs"],
      signatures: { ...(mm.noAdmin?.signatures ?? {}), ...sigs } };
    mm.commit = "e3e534d";
    writeManifest(MANI_PATH, mm);
    console.log(`  manifest updated: commit e3e534d, noAdmin record written`);
    if (mm.ammVault?.feed === "pyth") console.log("  NEXT (Pyth-fed vault): run the keepers Pyth-ONLY — TIGHT=1 ORACLE_SOURCE=pyth FEED_ONLY=0 FEED_BOOK_VOL=0 THRESHOLD_BPS=2 MIN_INTERVAL_MS=1000 HEARTBEAT_FRACTION=0.011 BUDGET_SOL_PER_DAY=0.22 in ~/.lean-r4-keepers.env (a post at least every ~40 s; the vault is closed while the Pyth account is older than maxFeedAge). scripts/lean-mainnet-r4-amm-b8208ca.ts and lean-r4-keepers-start.sh are NOT adapted to this state.");
    else console.log("  NEXT (Custom feed kept): restart the keepers on this client (they detect the e3e534d matcher and add the LP RefreshLeg to the vol booking; FEED_BOOK_REFRESH=1 forces it and already works on b8cca72, so they can be restarted BEFORE the matcher deploy), then scripts/lean-mainnet-r4-amm-b8208ca.ts --live and the reward keeper");
  }
  console.log(`\nR4-E3E534D ${LIVE ? "LIVE" : "DRY"}: ${ck.pass} ok, ${ck.fails.length} failed${ck.notes.length ? `, ${ck.notes.length} notes` : ""}`);
  if (ck.fails.length) { console.log("  FAILED: " + ck.fails.join("\n  FAILED: ")); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error("ERR", mask(String((e as Error)?.stack ?? e)).slice(0, 900)); process.exit(1); });
