/**
 * DEVNET ONLY. Upstream issues #42 (post-ADL margin understatement), #45 (funding overcharge on a heavily ADL'd side)
 * and #46 (a dust liquidation snaps both sides' OI to 0), replayed with REAL transactions against a core of the
 * revision named on the command line — the same instruction sequence on the LIVE core (8dc1bbe = the 08abab6
 * percolator.so) and on 42efdfa, to see which of them the new core fixes and how.
 *
 *   npx tsx scripts/_lean-42efdfa-issues-devnet.ts <8dc1bbe|42efdfa> <i45|i42|i46|floor|all>
 *
 * The bed per revision: ONE core program on its own devnet id (the pinned ELF of that revision, upgrade authority = the
 * funder), ONE Dex on a test mint, and per scenario a fresh market whose oracle authority is the FUNDER KEY (UpdateOracle
 * is signed directly: price and funding are ours) and fresh portfolios, each owned by its own throw-away key.
 *
 *   i45    upstream's c2 witness: $1 market (IM 15 % / MM 12 % / liqFee 50 / maxMove 200 / funding cap 1000), Alice long
 *          999,999,999 + Carol long 1 against Sam; nine legal -2 % moves; Liquidate mode 0 of the bankrupt Alice (the
 *          $20 buffer pays) leaves the short side at oi 1 / raw 1e9 (adl 1). Bob then opens short 9,999,999 at exactly
 *          IM; three zero-move funding updates of 1 micro-USD per unit, a keeper refreshing after each. The CONTROL is
 *          the same without the Alice part.
 *   i42    the same market without funding, Carol long 2: the short side ends at oi 2 / raw 1,000,000,001, whose stored
 *          adl floors to 1 (true 1.999999998). Bob opens short 10,000,000 with the IM the 08abab6 formula asks for
 *          (half the true one); four legal +2 % moves; Liquidate mode 0 of Bob.
 *   i46    upstream's c1 witness: $100,000 market (IM 13 % / MM 11 %), whale long 999,999,999 + Eve long 1 against Bob;
 *          seven -2 % moves; Liquidate mode 0 of the whale; Alice opens long 9,999,999 with $500,000; Liquidate mode 0
 *          of Eve's bankrupt $0.10; ClearDeadLeg of Alice and of Bob by a stranger.
 *   floor  the deepest ADL the 42efdfa core keeps a market ACTIVE through (1000 : 1): Alice long 999,000,000 + Carol
 *          long 1,000,001 against Sam, nine -2 % moves, Alice liquidated -> short side oi 1,000,001 / raw 1,000,000,001.
 *          Bob opens short 9,999,999; margins as stored vs both formulas; three funding updates with a keeper.
 *   g3     the dust variant of #46 that 42efdfa still has and 55c7815 closes (its "eff == minOi same-side guard"): a
 *          1000 : 1 ADL (Alice long 999 units + Carol long 1 against Sam short 999 + Sue short 1; nine -2 % moves; Alice
 *          liquidated) leaves the short side at oi 1 / raw 1000 on an ACTIVE market on every revision. Sue is refreshed, then two
 *          +2 % moves with a refresh in between make her 1-unit short bankrupt by 1 micro-USD; Liquidate mode 0 of Sue: her
 *          proportional cut ceil(1 x 1 / 1000) = 1 is ALL the open interest while Sam is still on her side.
 * Every step is one landed transaction (skipPreflight, so a program error LANDS and is recorded with its signature).
 * No secret is printed: the owner keys are generated in memory and never written.
 */
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { createMint, getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as fs from "fs";
import {
  LEAN_ABI, PORTFOLIO_SIZE, SIDE, STATUS, V2_CODE_BY_REV, V2_REV_CAPS, assertDevnet, maskSecrets, leanErrorName,
  initDexV2, createMarketV2, initPortfolio, depositCollateral, depositBuffer, updateOracle, trade, liquidate, refreshLeg, clearDeadLeg,
  deriveDexVault, parseDex, parseMarket, parsePortfolio, legMarginBy, legEffQtyBy, effQtyAdlFloor, marginReq,
  type MarketParamsV2, type VaultAccounts, type V2Rev, type Market, type CoreMath,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, acct, programCodeHash, sleep } from "./_r4-eth-lib.js";

const REV = process.argv[2] as V2Rev, WHICH = process.argv[3] ?? "all";
if (REV !== "8dc1bbe" && REV !== "42efdfa" && REV !== "55c7815") throw new Error("usage: <8dc1bbe|42efdfa|55c7815> <i45-control|i45|i42|i46|floor|g3|all>");
const KEY_DIR = process.env.X42_KEY_DIR ?? `${HOME}/.config/solana/lean-42efdfa-issues-devnet`, OUT = process.env.X42_OUT ?? "lean-devnet/42efdfa/issues";
const BUILD = { "8dc1bbe": "/home/ubuntu/build-tree/8dc1bbe/0bf0352/percolator-lean/build", "42efdfa": "/home/ubuntu/build-tree/42efdfa/f9d2737/percolator-lean/build", "55c7815": "/home/ubuntu/build-tree/55c7815/f9d2737/percolator-lean/build" }[REV as "8dc1bbe" | "42efdfa" | "55c7815"];
const SOLANA_CLI = process.env.SOLANA_CLI ?? `${HOME}/.local/agave-latest/bin/solana`, FUNDER_KEY = `${HOME}/.config/solana/id.json`;
const rpcUrl = process.env.SOLANA_RPC_URL ?? `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = makeConn(rpcUrl), funder = loadKp(FUNDER_KEY), O = funder.publicKey;
const V2 = LEAN_ABI.v2, CODE = V2_CODE_BY_REV[REV].percolator, MATH: CoreMath = V2_REV_CAPS[REV].coreMath;
fs.mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 }); fs.mkdirSync(OUT, { recursive: true });
const ST_PATH = `${OUT}/state-${REV}.json`, RES_PATH = `${OUT}/issues-${REV}.json`;
const st: any = fs.existsSync(ST_PATH) ? JSON.parse(fs.readFileSync(ST_PATH, "utf8")) : { rev: REV };
const res: any = fs.existsSync(RES_PATH) ? JSON.parse(fs.readFileSync(RES_PATH, "utf8")) : { rev: REV, cluster: "devnet", scenarios: {} };
const save = () => { fs.writeFileSync(ST_PATH, JSON.stringify(st, null, 1) + "\n"); fs.writeFileSync(RES_PATH, JSON.stringify(res, (_, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n"); };
const say = (l: string) => console.log(maskSecrets(l));
const rentOf = (n: number) => conn.getMinimumBalanceForRentExemption(n);

let P: PublicKey, DEX: PublicKey, MINT: PublicKey, V: VaultAccounts, fTok: PublicKey;
let cur: { name: string; steps: any[] };

interface Sent { ok: boolean; sig: string; err: string | null; code: number | null; slot: number }
/** Send with skipPreflight and wait for the result: a program error LANDS and comes back with its signature. */
async function send(label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 600_000): Promise<Sent> {
  await assertDevnet(conn);
  for (let attempt = 0; ; attempt++) {
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
    const tx = new Transaction({ feePayer: O, recentBlockhash: blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs);
    const uniq = new Map<string, Keypair>([[O.toBase58(), funder]]); for (const s of signers) uniq.set(s.publicKey.toBase58(), s);
    tx.sign(...uniq.values());
    const raw = tx.serialize();
    const sig = await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 });
    let status: any = null;
    for (let i = 0; i < 60; i++) {
      const r = await conn.getSignatureStatuses([sig]).catch(() => null);
      status = r?.value[0] ?? null;
      if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) break;
      if (i % 3 === 2) await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => undefined);
      if ((await conn.getBlockHeight("confirmed").catch(() => 0)) > lastValidBlockHeight) { status = null; break; }
      await sleep(500);
    }
    if (!status) { if (attempt < 3) continue; throw new Error(`${label}: the transaction did not land`); }
    let err: string | null = null, code: number | null = null;
    if (status.err) {
      const ie = (status.err as any).InstructionError;
      if (ie && typeof ie[1] === "object" && "Custom" in ie[1]) { code = ie[1].Custom; err = `${code} ${leanErrorName(code!)}`; } else err = JSON.stringify(status.err);
    }
    const out = { ok: !status.err, sig, err, code, slot: status.slot as number };
    cur?.steps.push({ step: label, ok: out.ok, err, sig, slot: out.slot });
    say(`    ${out.ok ? "OK  " : "ERR "} ${label}${err ? ` -> ${err}` : ""}  ${sig}`);
    save();
    return out;
  }
}
const must = async (label: string, ixs: TransactionInstruction[], signers: Keypair[] = [], cu?: number) => { const r = await send(label, ixs, signers, cu); if (!r.ok) throw new Error(`${label} failed: ${r.err}`); return r; };

async function bed() {
  await assertDevnet(conn);
  const kpPath = `${KEY_DIR}/percolator-${REV}-keypair.json`;
  if (!fs.existsSync(kpPath)) fs.writeFileSync(kpPath, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  P = loadKp(kpPath).publicKey;
  let h = await programCodeHash(conn, P, CODE.len);
  if (!h) {
    say(`deploying the ${REV} percolator.so (${CODE.len} B) -> ${P.toBase58()} …`);
    const r = spawnSync(SOLANA_CLI, ["program", "deploy", `${BUILD}/percolator.so`, "--program-id", kpPath, "-u", rpcUrl, "-k", FUNDER_KEY, "--upgrade-authority", FUNDER_KEY], { encoding: "utf8", maxBuffer: 1 << 24 });
    for (const l of `${r.stdout ?? ""}\n${r.stderr ?? ""}`.split("\n").filter((x) => /^(Program Id|Signature|Error|error)/.test(x))) say(`    ${maskSecrets(l)}`);
    for (let i = 0; i < 30 && !(h = await programCodeHash(conn, P, CODE.len)); i++) await sleep(1500);
    if (!h) throw new Error("the deploy did not produce a program account");
    await sleep(4000);
  }
  if (h.sha256 !== CODE.sha256 || !h.restZero) throw new Error(`program ${P.toBase58()} does not run the pinned ${REV} percolator.so (${h.sha256})`);
  st.percolator = P.toBase58(); res.percolator = P.toBase58(); res.sha256 = h.sha256; res.coreMath = MATH;
  if (!st.mint) { st.mint = (await createMint(conn, funder, O, null, 6)).toBase58(); save(); }
  MINT = new PublicKey(st.mint); fTok = getAssociatedTokenAddressSync(MINT, O);
  await getOrCreateAssociatedTokenAccount(conn, funder, MINT, O);
  const bal = await conn.getTokenAccountBalance(fTok).then((b) => BigInt(b.value.amount)).catch(() => 0n);
  if (bal < 200_000_000_000_000n) await mintTo(conn, funder, MINT, fTok, funder, 400_000_000_000_000n);   // $400M of test tokens
  if (!st.dex) {
    const kp = Keypair.generate();
    await must("InitDex", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rentOf(V2.sizes.dex), space: V2.sizes.dex, programId: P }), initDexV2(P, { dex: kp.publicKey, admin: O, mint: MINT, decimals: 6, allowFreeze: 0 })], [kp]);
    st.dex = kp.publicKey.toBase58(); save();
  }
  DEX = new PublicKey(st.dex); V = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
  say(`bed ${REV}: percolator ${P.toBase58()} (sha256 ${h.sha256.slice(0, 16)}…, core math ${MATH}), Dex ${DEX.toBase58()}, mint ${MINT.toBase58()}`);
}

// ---------------------------------------------------------------- scenario helpers
interface Pfl { name: string; key: PublicKey; owner: Keypair }
let MKT: PublicKey;
async function newMarket(params: MarketParamsV2, bufferUsd: bigint) {
  const kp = Keypair.generate(); MKT = kp.publicKey;
  await must("CreateMarket", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: MKT, lamports: await rentOf(V2.sizes.market), space: V2.sizes.market, programId: P }),
    createMarketV2(P, { dex: DEX, market: MKT, mint: MINT, oracleAuth: O, params })], [kp]);
  if (bufferUsd > 0n) await must(`DepositBuffer $${U(bufferUsd)}`, [depositBuffer(P, V, { market: MKT, depositor: O, sourceToken: fTok, amount: bufferUsd })]);
  (res.scenarios[cur.name] ??= {}).market = MKT.toBase58();
}
async function newPfl(name: string, deposit: bigint): Promise<Pfl> {
  const kp = Keypair.generate(), owner = Keypair.generate();
  await must(`portfolio ${name} + deposit $${U(deposit)}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rentOf(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
    initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: owner.publicKey }), ...(deposit > 0n ? [depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount: deposit })] : [])], [kp, owner]);
  return { name, key: kp.publicKey, owner };
}
const deposit = (f: Pfl, amount: bigint) => must(`deposit $${U(amount)} -> ${f.name}`, [depositCollateral(P, V, { portfolio: f.key, depositor: O, sourceToken: fTok, amount })]);
const mkt = async () => parseMarket((await acct(conn, MKT))!);
const pfl = async (f: Pfl) => parsePortfolio((await acct(conn, f.key))!);
const open = (long: Pfl, short: Pfl, qty: bigint) => send(`Trade open: ${long.name} long ${qty} vs ${short.name}`, [trade(P, { dex: DEX, market: MKT, longPortfolio: long.key, longOwner: long.owner.publicKey, shortPortfolio: short.key, shortOwner: short.owner.publicKey, mode: 0, qty })], [long.owner, short.owner]);
const refresh = (f: Pfl) => send(`RefreshLeg ${f.name}`, [refreshLeg(P, { dex: DEX, market: MKT, portfolio: f.key }, "v2")]);
const liq = (f: Pfl) => send(`Liquidate mode 0 ${f.name}`, [liquidate(P, V, { market: MKT, portfolio: f.key, liquidatorToken: fTok, mode: 0 })]);
const clear = (f: Pfl) => send(`ClearDeadLeg ${f.name} (no signature of its owner)`, [clearDeadLeg(P, { dex: DEX, market: MKT, portfolio: f.key })]);
/** UpdateOracle signed by the funder; waits until the chain is at least `gap` slots past the market's last update. */
async function oracle(price: bigint, fund?: { sign: 0 | 1; e6: bigint }, gap = 2): Promise<Sent> {
  for (let i = 0; i < 40; i++) { const m = await mkt(); if (BigInt(await conn.getSlot("confirmed")) >= m.lastOracleSlot + BigInt(gap)) break; await sleep(300); }
  return send(`UpdateOracle ${price}${fund ? ` funding sign ${fund.sign} e6 ${fund.e6}` : ""}`, [updateOracle(P, { market: MKT, oracleAuth: O, price, fundingSign: fund?.sign ?? 0, fundingE6: fund?.e6 ?? 0n })]);
}
/** n legal moves of 2 % of the mark each (the clamp at maxMove 200, more than one slot apart). dir -1 = down. */
async function walk(n: number, dir: 1 | -1) {
  for (let i = 0; i < n; i++) { const p = (await mkt()).markPrice, d = (p * 200n) / 10_000n; const r = await oracle(dir > 0 ? p + d : p - d); if (!r.ok) throw new Error(`the walk stopped: ${r.err}`); }
}
const sideOf = (m: Market, side: number) => (side === SIDE.LONG ? { oi: m.oiLong, raw: m.rawBasisLong, adl: m.adlLong } : { oi: m.oiShort, raw: m.rawBasisShort, adl: m.adlShort });
const mktLine = (m: Market) => `status ${m.statusName} mark ${m.markPrice} | long oi ${m.oiLong} raw ${m.rawBasisLong} adl ${m.adlLong} | short oi ${m.oiShort} raw ${m.rawBasisShort} adl ${m.adlShort} | buffer $${U(m.buffer ?? 0n)} badDebtPaid $${U(m.cumBadDebtPaid ?? 0n)} R $${U(m.realizedPool)} P+ $${U(m.totalPosPnl)} legs ${m.activeLegs}`;
async function snap(label: string, who: Pfl[] = []) {
  const m = await mkt();
  const rec: any = { at: label, market: { status: m.statusName, mark: m.markPrice, oiLong: m.oiLong, rawLong: m.rawBasisLong, adlLong: m.adlLong, oiShort: m.oiShort, rawShort: m.rawBasisShort, adlShort: m.adlShort, kLong: m.kLong - (1n << 62n), kShort: m.kShort - (1n << 62n), buffer: m.buffer ?? 0n, cumBadDebtPaid: m.cumBadDebtPaid ?? 0n, realizedPool: m.realizedPool, totalPosPnl: m.totalPosPnl, activeLegs: m.activeLegs }, portfolios: {} };
  say(`  [${label}] ${mktLine(m)}`);
  for (const f of who) {
    const p = await pfl(f), l = p.legs.find((x) => x.market.equals(MKT));
    const row: any = { capital: p.capital, lockedMm: p.totalLockedMm, totalMm: p.totalMm, totalIm: p.totalIm, equity: p.capital + p.totalLockedMm + (l?.posPnl ?? 0n) };
    if (l && l.side !== SIDE.FLAT) {
      const s = sideOf(m, l.side);
      Object.assign(row, { side: l.sideName, rawBasis: l.rawBasis, posPnl: l.posPnl, cachedMm: l.cachedMm, cachedIm: l.cachedIm,
        eff08abab6: legEffQtyBy("adlFloor", l.rawBasis, s), eff42efdfa: legEffQtyBy("exactCeil", l.rawBasis, s), trueEff: (l.rawBasis * s.oi) / (s.raw === 0n ? 1n : s.raw),
        im08abab6: legMarginBy("adlFloor", l.rawBasis, s, m.markPrice, m.imBps, m.minMm), im42efdfa: legMarginBy("exactCeil", l.rawBasis, s, m.markPrice, m.imBps, m.minMm) });
      say(`      ${f.name}: ${l.sideName} raw ${l.rawBasis} (eff: 08abab6 ${row.eff08abab6}, 42efdfa ${row.eff42efdfa}) capital $${U(p.capital)} locked $${U(p.totalLockedMm)} posPnl $${U(l.posPnl)} | IM stored ${l.cachedIm} (08abab6 formula ${row.im08abab6}, 42efdfa formula ${row.im42efdfa}) MM stored ${l.cachedMm}`);
    } else say(`      ${f.name}: no open leg; capital $${U(p.capital)} locked $${U(p.totalLockedMm)}${l ? ` posPnl $${U(l.posPnl)}` : ""}`);
    rec.portfolios[f.name] = row;
  }
  cur.steps.push(rec); save();
  return rec;
}
const scenario = (name: string) => { cur = { name, steps: [] }; res.scenarios[name] = { ranAt: new Date().toISOString(), steps: cur.steps }; say(`\n=== ${name} on ${REV} (${MATH}) ===`); };
const verdict = (v: Record<string, unknown>) => { res.scenarios[cur.name].verdict = v; save(); say(`  VERDICT ${JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x))}`); };
const USD = (x: number) => BigInt(Math.round(x * 1e6));
const P1: MarketParamsV2 = { initPrice: 1_000_000n, imBps: 1500n, mmBps: 1200n, liqFeeBps: 50n, tradeFeeBps: 0n, maxMoveBps: 200n, maxOi: 10_000_000_000_000n, maxStaleness: 9000n, minMm: 1n };

/** the ADL part shared by i45 / i42 / floor: Alice long `a` + Carol long `c` against Sam, nine -2 % moves, Alice liquidated */
async function adlSetup(a: bigint, c: bigint, aliceUsd: bigint) {
  const alice = await newPfl("Alice", aliceUsd), carol = await newPfl("Carol", USD(10_000)), sam = await newPfl("Sam", USD(1_000));
  if (!(await open(alice, sam, a)).ok || !(await open(carol, sam, c)).ok) throw new Error("the opening trades failed");
  await walk(9, -1);
  await snap("before Alice's liquidation", [alice, carol, sam]);
  const l = await liq(alice);
  const after = await snap("after Alice's liquidation (mode 0, the buffer pays)", [alice, carol, sam]);
  return { alice, carol, sam, liq: l, after };
}

async function i45(adl: boolean) {
  scenario(adl ? "i45" : "i45-control");
  await newMarket({ ...P1, fundingCfg: 1000n << 32n }, USD(20));
  let carol: Pfl, alice: Pfl | null = null, sam: Pfl | null = null, liqA: Sent | null = null;
  if (adl) ({ alice, carol, sam, liq: liqA } = await adlSetup(999_999_999n, 1n, USD(150)));
  else carol = await newPfl("Carol", USD(10_000));
  const m0 = await mkt();
  const bobQty = 9_999_999n;
  // exactly the IM the core of THIS revision will ask for is not known before the trade: deposit what the 08abab6
  // formula asks for an unreduced 9,999,999 at this mark (the witness' "exactly IM"), top up if the trade says 107
  const bob = await newPfl("Bob", marginReq(bobQty, m0.markPrice, m0.imBps));
  let t = await open(carol, bob, bobQty);
  if (!t.ok && t.code === 107) { await deposit(bob, USD(2)); t = await open(carol, bob, bobQty); }
  const who = [bob, carol];
  const s0 = await snap("after Bob opens short 9,999,999", who);
  if (!t.ok) { verdict({ reachable: false, aliceLiquidation: liqA?.err ?? "OK", marketAfterAliceLiquidation: (await mkt()).statusName, bobOpen: t.err, note: "the ADL'd ACTIVE market of the issue does not exist on this core: nobody can open into it" }); return; }
  const eq = (r: any) => BigInt(r.portfolios.Bob.equity);
  const charges: bigint[] = []; let prev = s0;
  for (let i = 1; i <= 3; i++) {
    const p = (await mkt()).markPrice;
    const o = await oracle(p, { sign: 1, e6: 1n }, 1);
    const rb = await refresh(bob), rc = await refresh(carol);
    const s = await snap(`after funding update ${i} (0 price move, 1 micro-USD per unit, shorts pay) + keeper refresh`, who);
    if (!o.ok || !rb.ok) { charges.push(-1n); continue; }
    charges.push(eq(prev) - eq(s)); prev = s; void rc;
  }
  const honest = (bobQty * 1n) / 1_000_000n;   // fundE6 x quantity / POS_SCALE
  const lb = await liq(bob);
  const end = await snap("after Liquidate mode 0 of Bob", who);
  verdict({ reachable: true, adlShortAfterAlice: adl ? (await mkt()).adlShort : null, bobChargePerUpdateMicroUsd: charges, honestChargeMicroUsd: honest, overchargeFactor: charges[0] > 0n && honest > 0n ? Number(charges[0]) / Number(honest) : null, bobLiquidation: lb.err ?? "OK", bufferPaidMicroUsd: end.market.cumBadDebtPaid, marketEnd: end.market.status });
}

async function i42() {
  scenario("i42");
  await newMarket(P1, USD(20));
  const { carol, liq: liqA } = await adlSetup(999_999_999n, 2n, USD(150));
  const m0 = await mkt();
  const Q = 10_000_000n;
  // what the 08abab6 formula will store as IM for the leg this open mints: rawAdd = floor(Q * rawS / oiS), eff = floor(rawAdd * adl' / 1e9)
  const rawAdd = m0.oiShort === 0n ? Q : (Q * m0.rawBasisShort) / m0.oiShort, oi2 = m0.oiShort + Q, raw2 = m0.rawBasisShort + rawAdd;
  const adl2 = raw2 === 0n || oi2 >= raw2 ? 1_000_000_000n : (1_000_000_000n * oi2) / raw2;
  const imOld = marginReq(effQtyAdlFloor(rawAdd, adl2), m0.markPrice, m0.imBps), imTrue = marginReq(Q, m0.markPrice, m0.imBps);
  say(`  Bob will open short ${Q}: true notional IM ${imTrue}, the 08abab6 formula asks ${imOld} (${(Number(imOld) / Number(imTrue) * 100).toFixed(1)} %)`);
  const bob = await newPfl("Bob", imOld < 1n ? 1n : imOld);
  const t = await open(carol, bob, Q);
  const s0 = await snap(`after Bob's open with $${U(imOld)} of collateral`, [bob, carol]);
  if (!t.ok) { verdict({ reachable: (await mkt()).status === STATUS.ACTIVE, aliceLiquidation: liqA.err ?? "OK", marketAfterAliceLiquidation: (await mkt()).statusName, bobOpenWithHalfIm: t.err, imTrue, im08abab6Formula: imOld }); return; }
  await walk(4, 1);
  await snap("after four +2 % moves", [bob, carol]);
  const lb = await liq(bob);
  const end = await snap("after Liquidate mode 0 of Bob", [bob, carol]);
  verdict({ reachable: true, bobOpenWithHalfIm: "OK", imStored: s0.portfolios.Bob.cachedIm, imTrue, im08abab6Formula: imOld, bobLiquidation: lb.err ?? "OK", badDebtPaidByBufferMicroUsd: end.market.cumBadDebtPaid - s0.market.cumBadDebtPaid, bufferEnd: end.market.buffer, marketEnd: end.market.status });
}

async function i46() {
  scenario("i46");
  await newMarket({ initPrice: 100_000_000_000n, imBps: 1300n, mmBps: 1100n, liqFeeBps: 0n, tradeFeeBps: 0n, maxMoveBps: 200n, maxOi: 10_000_000_000n, maxStaleness: 9000n, minMm: 1n }, USD(1_000_000));
  const whale = await newPfl("Whale", 12_999_999_987_000n), eve = await newPfl("Eve", 13_000n), bob = await newPfl("Bob", USD(20_000_000)), alice = await newPfl("Alice", USD(500_000));
  if (!(await open(whale, bob, 999_999_999n)).ok || !(await open(eve, bob, 1n)).ok) throw new Error("the opening trades failed");
  await walk(7, -1);
  const lw = await liq(whale);
  const s1 = await snap("after the whale's liquidation (mode 0)", [whale, eve, bob]);
  const ta = await open(alice, bob, 9_999_999n);
  const s2 = await snap("after Alice opens long 9,999,999 with $500,000", [alice, bob, eve]);
  const le = await liq(eve);
  const s3 = await snap("after Liquidate mode 0 of Eve's $0.10 long", [alice, bob, eve]);
  const ca = await clear(alice), cb = await clear(bob);
  const s4 = await snap("after ClearDeadLeg of Alice and of Bob by a stranger", [alice, bob]);
  verdict({ whaleLiquidation: lw.err ?? "OK", marketAfterWhale: s1.market.status, adlShortAfterWhale: s1.market.adlShort, aliceOpen: ta.err ?? "OK", eveLiquidation: le.err ?? "OK",
    oiAfterEve: { long: s3.market.oiLong, short: s3.market.oiShort }, aliceLegAfterEve: s3.portfolios.Alice.rawBasis ?? null, aliceEffAfterEve: s3.portfolios.Alice.trueEff ?? null,
    clearAlice: ca.err ?? "OK", clearBob: cb.err ?? "OK", aliceLegAtEnd: s4.portfolios.Alice.rawBasis ?? null, bothSidesWiped: ta.ok && s3.market.oiLong === 0n && s3.market.oiShort === 0n && s2.market.oiLong > 0n });
}

async function floor() {
  scenario("floor");
  await newMarket({ ...P1, fundingCfg: 1000n << 32n }, USD(20));
  const { carol, liq: liqA, after } = await adlSetup(999_000_000n, 1_000_001n, USD(149.85));
  const m0 = await mkt(), bobQty = 9_999_999n;
  const bob = await newPfl("Bob", marginReq(bobQty, m0.markPrice, m0.imBps) + 10n);
  let t = await open(carol, bob, bobQty);
  if (!t.ok && t.code === 107) { await deposit(bob, USD(2)); t = await open(carol, bob, bobQty); }
  const who = [bob, carol];
  const s0 = await snap("after Bob opens short 9,999,999", who);
  if (!t.ok) { verdict({ reachable: false, aliceLiquidation: liqA.err ?? "OK", marketAfterAliceLiquidation: after.market.status, bobOpen: t.err }); return; }
  const eq = (r: any) => BigInt(r.portfolios.Bob.equity);
  const charges: bigint[] = []; let prev = s0;
  for (let i = 1; i <= 3; i++) {
    const o = await oracle((await mkt()).markPrice, { sign: 1, e6: 1n }, 1);
    const rb = await refresh(bob); await refresh(carol);
    const s = await snap(`after funding update ${i} + keeper refresh`, who);
    charges.push(o.ok && rb.ok ? eq(prev) - eq(s) : -1n); prev = s;
  }
  // a price move and a funding payment in OPPOSITE directions in one update: 08abab6 pays both ways (two ceilings), 42efdfa nets them
  const p = (await mkt()).markPrice;
  const k0 = await mkt();
  const o = await oracle(p + 2n, { sign: 0, e6: 1n }, 2);
  const k1 = await mkt();
  await refresh(bob); await refresh(carol);
  await snap("after +2 of price with funding 1 the other way (longs pay)", who);
  verdict({ reachable: true, marketAfterAliceLiquidation: after.market.status, adlShort: after.market.adlShort, bobImStored: s0.portfolios.Bob.cachedIm, bobIm08abab6Formula: s0.portfolios.Bob.im08abab6, bobIm42efdfaFormula: s0.portfolios.Bob.im42efdfa,
    bobChargePerUpdateMicroUsd: charges, honestChargeMicroUsd: bobQty / 1_000_000n, opposingUpdate: o.err ?? "OK", opposingUpdateKLongDelta: k1.kLong - k0.kLong, opposingUpdateKShortDelta: k1.kShort - k0.kShort });
}

async function g3() {
  scenario("g3");
  await newMarket(P1, USD(20));
  const alice = await newPfl("Alice", 150n), carol = await newPfl("Carol", USD(10_000)), sam = await newPfl("Sam", USD(1_000)), sue = await newPfl("Sue", 1n);
  if (!(await open(alice, sam, 999n)).ok || !(await open(carol, sue, 1n)).ok) throw new Error("the opening trades failed");
  await walk(9, -1);
  const la = await liq(alice);
  const s1 = await snap("after Alice's liquidation (1000 : 1 ADL of the short side)", [carol, sam, sue]);
  if (!la.ok) { verdict({ aliceLiquidation: la.err }); return; }
  await refresh(sue);            // her entry K is now the post-ADL K: from here every adverse move costs her ceil(...) = 1 micro-USD
  await walk(1, 1);
  const r1 = await refresh(sue);   // pays the first micro-USD: equity 0
  await walk(1, 1);                // the second one is bad debt
  const s2 = await snap("after two +2 % moves (Sue refreshed after the first)", [carol, sam, sue]);
  const ls = await liq(sue);
  const s3 = await snap("after Liquidate mode 0 of Sue's 1-unit short", [carol, sam, sue]);
  const cc = await clear(carol), cs = await clear(sam);
  const s4 = await snap("after ClearDeadLeg of Carol and of Sam by a stranger", [carol, sam]);
  verdict({ aliceLiquidation: "OK", marketAfterAlice: s1.market.status, shortSideAfterAlice: { oi: s1.market.oiShort, raw: s1.market.rawShort, adl: s1.market.adlShort }, sueRefresh: r1.err ?? "OK", sueLiquidation: ls.err ?? "OK",
    marketAfterSue: s3.market.status, oiBeforeSue: { long: s2.market.oiLong, short: s2.market.oiShort }, oiAfterSue: { long: s3.market.oiLong, short: s3.market.oiShort }, rawAfterSue: { long: s3.market.rawLong, short: s3.market.rawShort },
    badDebtPaidMicroUsd: s3.market.cumBadDebtPaid - s1.market.cumBadDebtPaid, clearCarol: cc.err ?? "OK", clearSam: cs.err ?? "OK", marketEnd: s4.market.status,
    bothSidesWipedOnAnActiveMarket: ls.ok && s3.market.status === "Active" && s3.market.oiLong === 0n && s3.market.oiShort === 0n && s2.market.oiLong > 0n });
}

(async () => {
  await bed();
  const run = async (n: string, f: () => Promise<void>) => { if (WHICH === "all" || WHICH === n) { try { await f(); } catch (e) { say(`  SCENARIO ${n} ABORTED: ${maskSecrets(String((e as Error)?.message ?? e))}`); if (cur) { res.scenarios[cur.name].aborted = String((e as Error)?.message ?? e); save(); } } } };
  await run("i45-control", () => i45(false));
  await run("i45", () => i45(true));
  await run("i42", i42);
  await run("i46", i46);
  await run("floor", floor);
  await run("g3", g3);
  const d = parseDex((await acct(conn, DEX))!), spl = (await acct(conn, V.vault))!.readBigUInt64LE(64);
  const sum = d.totalCapital + d.totalInsurance + d.totalResidual + d.totalRewards + (d.totalBuffer ?? 0n);
  res.conservation = { ok: d.vaultBalance === spl && spl === sum, V: d.vaultBalance, spl, sum }; save();
  say(`\nconservation on the bed: V $${U(d.vaultBalance)} == SPL $${U(spl)} == C+I+R+F+B $${U(sum)}: ${d.vaultBalance === spl && spl === sum ? "holds" : "BROKEN"}`);
  say(`-> ${RES_PATH}`);
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e))); process.exit(1); });
