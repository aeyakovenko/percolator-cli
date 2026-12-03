/** DEVNET in-place upgrade proof: FULL NO-STRANDING UNWIND of a mirror in the CURRENT MAINNET SHAPE
 *  (lean-r4-eth-devnet-mirror.sh + lean-mainnet-r4-eth.ts + the b8208ca OracleAmm migration): BTC + ETH markets,
 *  cross-margin prize portfolio (long BTC / short ETH) vs counterparty, OracleAmm LP holding inventory, loose-collateral
 *  vault portfolio, smoke taker, insurance receipts on both markets, and a THIRD-PARTY "hunter" long whose key nobody has.
 *
 *  Generic (reads everything from chain): 1. settle every leg; 2. per market, bilaterally close every pair of positions
 *  whose owners can sign (fixed client: withLegRefresh => trailing leg markets); 3. what is left is open interest against
 *  the third party: market admin StartWindDown -> exit window -> permissionless ForceClosePair; 4. every signable
 *  portfolio: realize, unbind matcher, withdraw ALL, CloseAccount; 5. burn every insurance receipt; 6. resolve + sweep;
 *  7. accounting: C == the third party's own collateral, I == 0, token supply fully accounted.
 *    OUT_DIR=<mirror dir> npx -y tsx scripts/_lean-upgrade-unwind-r4.ts */
import { maskSecrets } from "../src/lean/mask.js";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as fs from "fs";
import {
  POS_SCALE, TRADE_MODE, SIDE, trade, refreshLeg, withdrawCollateral, withdrawInsurance, closeAccount, clearDeadLeg, forceClosePair, startWindDown, resolveMarket,
  sweepSurplus, setPortfolioMatcher, withLegRefresh, realizeFlatLegs, deriveDexVault, openLegs, type VaultAccounts,
} from "../src/lean/index.js";
import { conn, funder, guard, PROG, send, sim, kpFile, OUT_DIR, MANI_PATH, snapshot, sleep, U, mkt, pfl, acct, ok, note, fails, notes, pass, mask, tokBal, CU, cuOf } from "./_lean-upgrade-lib.js";

const m = JSON.parse(fs.readFileSync(MANI_PATH, "utf8"));
const P = PROG.percolator, O = funder.publicKey;
if (m.percolator !== P.toBase58() || !String(m.cluster).startsWith("devnet")) throw new Error("refusing: manifest is not this devnet mirror");
const DEX = new PublicKey(m.dex), MINT = new PublicKey(m.usdc), FEEV = new PublicKey(m.feeVault);
const V: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const FTOK = getAssociatedTokenAddressSync(MINT, O);
const opts = { percolator: P, matcher: PROG.matcher };
const fresh = async (ixs: TransactionInstruction[]) => (await withLegRefresh(conn, ixs, opts)).instructions;
// every key we hold (the funder + whatever keypair files live next to the manifest); the hunter's is NOT among them
const keys = new Map<string, Keypair>([[O.toBase58(), funder]]);
for (const f of fs.readdirSync(OUT_DIR)) if (/keypair\.json$/.test(f)) { try { const k = kpFile(`${OUT_DIR}/${f}`); keys.set(k.publicKey.toBase58(), k); } catch { /* not a keypair */ } }
const names = new Map<string, string>();
const nm = (k: string, n: string) => { if (k) names.set(k, n); };
nm(m.prizes?.vaultPortfolio, "prize vault portfolio"); nm(m.prizes?.userCross ?? m.prizes?.userLong, "prize cross portfolio (long BTC / short ETH)"); nm(m.counterpartyShort, "counterparty");
nm(m.ammVault?.lpPortfolio, "OracleAmm LP"); nm(m.ethExpansion?.smokeTaker?.portfolio, "smoke taker");
for (const f of fs.readdirSync(OUT_DIR)) if (/-portfolio\.txt$/.test(f)) nm(fs.readFileSync(`${OUT_DIR}/${f}`, "utf8").trim(), f.replace(/-portfolio\.txt$/, "")); nm(m.devnet?.hunterPortfolio, "third-party hunter (key not held)");
const label = (k: string) => names.get(k) ?? `portfolio ${k.slice(0, 8)}…`;
const mname = (k: string) => Object.entries(m.markets ?? {}).find(([, v]: any) => v.market === k)?.[0] ?? (k === m.devnet?.hunterMarket ? "hunter-mkt" : k.slice(0, 6));

async function conservation(tag: string) {
  const s = await snapshot(P, DEX, V.vault);
  ok(s.conserved && s.inv.ok, `${tag}: conservation @slot ${s.slot} V=$${U(s.dex.vaultBalance)} C=$${U(s.dex.totalCapital)} I=$${U(s.dex.totalInsurance)} R=$${U(s.dex.totalResidual)} S=$${U(s.dex.totalSurplus)} Rew=$${U(s.dex.totalRewards)} ${s.inv.problems.join("; ")}`);
  return s;
}
async function show() {
  const s = await snapshot(P, DEX, V.vault);
  for (const [k, a] of s.markets) { const raw = await acct(new PublicKey(k)); console.log(`    market ${mname(k)}: ${a.statusName} mark $${U(a.markPrice)} oi ${a.oiLong}/${a.oiShort} raw ${a.rawBasisLong}/${a.rawBasisShort} R $${U(a.realizedPool)} P+ $${U(a.totalPosPnl)} ins $${U(a.insurance)} rew $${U(a.rewardAccrued)} premiumE6 ${a.premiumE6} deficit ${raw[5]}`); }
  for (const [k, p] of s.portfolios) console.log(`    ${label(k)}: owner ${keys.has(p.owner.toBase58()) ? "signable" : "NOT signable"} capital $${U(p.capital)} locked $${U(p.totalLockedMm)} legs [${p.legs.map((l) => `${l.sideName} ${l.rawBasis}@${mname(l.market.toBase58())} pnl ${l.posPnl}`).join(", ")}]${p.matcherCtx.equals(PublicKey.default) ? "" : " [matcher-bound]"}`);
  return s;
}

/** StartWindDown. Up to 9431d62 the market admin may do it at any time; from e3e534d on NOBODY can before the oracle is
 *  stale (age > maxStaleness, 109 oracleNotStale otherwise) — so with the keepers stopped this waits for the mark to go
 *  stale and then sends the PERMISSIONLESS wind-down (the only exit of open interest held against a third party). */
async function windDown(market: PublicKey, tag: string) {
  let r = await sim([startWindDown(P, { market, caller: O })]);
  if (r.code === 105) {
    const a = await mkt(market); const t0 = Date.now();
    const age = BigInt(await conn.getSlot("confirmed")) - a.lastOracleSlot;
    note(`${tag}: StartWindDown by the former admin is rejected (105 oracleNotStale) — no early wind-down without an admin; waiting for the oracle to go stale (age ${age} of maxStaleness ${a.maxStaleness} slots; the keepers must be stopped)`);
    for (let i = 0; i < 2400 && r.code === 105; i++) { await sleep(5000); r = await sim([startWindDown(P, { market, caller: O })]); }
    ok(r.ok, `${tag}: after ${Math.round((Date.now() - t0) / 1000)} s without an oracle update StartWindDown is accepted from anyone (${r.name})`);
  }
  await send([startWindDown(P, { market, caller: O })]);
}

async function main() {
  await guard();
  console.log(`=== upgrade-proof UNWIND (mainnet shape) on ${P.toBase58()} ===`);
  let s = await show();
  await conservation("start");
  const supply = BigInt((await conn.getTokenSupply(MINT)).value.amount);

  // ---- 1. settle every open leg (permissionless RefreshLeg), losers and winners alike
  let n = 0;
  for (const [k, p] of s.portfolios) for (const l of openLegs(p)) { await send([refreshLeg(P, { dex: DEX, market: l.market, portfolio: new PublicKey(k) })]); n++; }
  ok(n > 0, `RefreshLeg settled all ${n} open legs on the upgraded program`);
  await conservation("after settling");

  // ---- 2. bilateral closes between signable owners, market by market
  for (const [mk] of s.markets) {
    const market = new PublicKey(mk);
    for (let round = 0; round < 12; round++) {
      s = await snapshot(P, DEX, V.vault);
      const side = (sd: number) => [...s.portfolios.entries()].filter(([, p]) => keys.has(p.owner.toBase58()) && p.legs.some((l) => l.market.equals(market) && l.side === sd && l.rawBasis > 0n));
      const longs = side(SIDE.LONG), shorts = side(SIDE.SHORT);
      if (!longs.length || !shorts.length) break;
      const [lk, lp] = longs[0], [sk, sp] = shorts[0];
      const lq = lp.legs.find((l) => l.market.equals(market))!.rawBasis, sq = sp.legs.find((l) => l.market.equals(market))!.rawBasis;
      const qty = lq < sq ? lq : sq;
      const ixs = await fresh([trade(P, { dex: DEX, market, longPortfolio: new PublicKey(lk), longOwner: lp.owner, shortPortfolio: new PublicKey(sk), shortOwner: sp.owner, mode: TRADE_MODE.CLOSE, qty })]);
      const sig = await send([CU(), ...ixs], [keys.get(lp.owner.toBase58())!, keys.get(sp.owner.toBase58())!]);
      const l2 = (await pfl(new PublicKey(lk))).legs.find((l) => l.market.equals(market))?.rawBasis ?? 0n, s2 = (await pfl(new PublicKey(sk))).legs.find((l) => l.market.equals(market))?.rawBasis ?? 0n;
      ok(l2 === lq - qty && s2 <= sq - qty, `${mname(mk)}: closed ${qty} between ${label(lk)} (long ${lq}->${l2}) and ${label(sk)} (short ${sq}->${s2}) [${ixs.length} ixs, ${await cuOf(sig)} CU]`);
    }
  }
  s = await show();
  await conservation("after bilateral closes");

  // ---- 3. open interest left against the third party: admin wind-down + permissionless ForceClosePair
  for (const [mk, a] of s.markets) {
    if (a.oiLong === 0n && a.rawBasisLong === 0n && a.rawBasisShort === 0n) continue;
    const market = new PublicKey(mk);
    const holders = [...s.portfolios.entries()].filter(([, p]) => p.legs.some((l) => l.market.equals(market) && l.rawBasis > 0n));
    const third = holders.filter(([, p]) => !keys.has(p.owner.toBase58()));
    ok(third.length > 0, `${mname(mk)}: remaining OI ${a.oiLong}/${a.oiShort} is held against a third party we cannot sign for (${third.map(([k]) => label(k)).join(", ")})`);
    await windDown(market, mname(mk));
    const longs = holders.filter(([, p]) => p.legs.some((l) => l.market.equals(market) && l.side === SIDE.LONG)), shorts = holders.filter(([, p]) => p.legs.some((l) => l.market.equals(market) && l.side === SIDE.SHORT));
    for (const [lk] of longs) for (const [sk] of shorts) {
      const ix = () => forceClosePair(P, { dex: DEX, market, longPortfolio: new PublicKey(lk), shortPortfolio: new PublicKey(sk) });
      let r = await sim([ix()]);
      for (let i = 0; i < 40 && r.code === 117; i++) { await sleep(1500); r = await sim([ix()]); }
      let rounds = 0;
      for (; rounds < 6 && r.ok; rounds++) { await send([CU(), ix()]); r = await sim([ix()]); }
      if (rounds) ok(true, `${mname(mk)}: ForceClosePair x${rounds} (permissionless, no owner signature) closed ${label(lk)} against ${label(sk)}`);
    }
    for (const [k, p] of holders) { const leg = (await pfl(new PublicKey(k))).legs.find((l) => l.market.equals(market)); void p; if (leg && leg.rawBasis > 0n) { const cd = await sim([clearDeadLeg(P, { dex: DEX, market, portfolio: new PublicKey(k) })]); if (cd.ok) await send([clearDeadLeg(P, { dex: DEX, market, portfolio: new PublicKey(k) })]); } }
    const b = await mkt(market);
    ok(b.oiLong === 0n && b.rawBasisLong === 0n && b.rawBasisShort === 0n, `${mname(mk)}: zero OI / raw basis after the wind-down exit`);
  }
  s = await show();
  await conservation("after third-party exit");

  // ---- 4. drain every signable portfolio
  let thirdCapital = 0n;
  for (const [k, p0] of s.portfolios) {
    const key = new PublicKey(k), owner = keys.get(p0.owner.toBase58());
    for (let i = 0; i < 3; i++) { const r = await realizeFlatLegs(conn, key, opts); if (!r.length) break; await send(r); }
    let p = await pfl(key);
    if (!owner) { thirdCapital += p.capital + p.totalLockedMm; note(`${label(k)}: left as is — $${U(p.capital)} free collateral, ${p.legs.length} legs; withdrawable by its owner (flat portfolio, plain WithdrawCollateral)`); continue; }
    if (openLegs(p).length) { ok(false, `${label(k)}: still has open legs`); continue; }
    if (!p.matcherCtx.equals(PublicKey.default)) await send([setPortfolioMatcher(P, { portfolio: key, owner: owner.publicKey, matcherCtx: null })], [owner]);
    const cap = p.capital, b0 = await tokBal(FTOK);
    if (cap > 0n) await send([CU(), ...await fresh([withdrawCollateral(P, V, { portfolio: key, owner: owner.publicKey, destToken: FTOK, amount: cap })])], [owner]);
    p = await pfl(key);
    const got = (await tokBal(FTOK)) - b0;
    if (p.legCount === 0 && p.totalLockedMm === 0n && p.capital === 0n) {
      await send([closeAccount(P, { account: key, authority: owner.publicKey, destination: O })], [owner]);
      ok(got === cap && (await conn.getAccountInfo(key, "confirmed")) === null, `${label(k)}: withdrew ALL $${U(cap)} and closed the account`);
    } else ok(false, `${label(k)}: NOT closable — capital $${U(p.capital)} locked $${U(p.totalLockedMm)} legs ${p.legCount} (posPnl ${p.legs.map((l) => l.posPnl).join(",")})`);
  }
  await conservation("after draining portfolios");

  // ---- 5. insurance receipts
  s = await snapshot(P, DEX, V.vault);
  for (const [k, r] of s.receipts) {
    if (r.shares === 0n) continue;
    const owner = keys.get(r.owner.toBase58()); if (!owner) { note(`insurance receipt ${k.slice(0, 8)}… belongs to a third party`); continue; }
    const b0 = await tokBal(FTOK);
    await send([withdrawInsurance(P, V, { market: r.market, receipt: new PublicKey(k), lp: r.owner, destToken: FTOK, burnShares: r.shares })], [owner]);
    const got = (await tokBal(FTOK)) - b0;
    ok(got > 0n, `insurance receipt on ${mname(r.market.toBase58())}: burned ${r.shares} shares -> $${U(got)}`);
    await send([closeAccount(P, { account: new PublicKey(k), authority: r.owner, destination: O })], [owner]);
  }
  // ---- 6. resolve what can be resolved (orphan fee insurance -> surplus), sweep
  s = await snapshot(P, DEX, V.vault);
  for (const [k, a] of s.markets) {
    const market = new PublicKey(k);
    if (a.statusName === "Active" && a.insurance > 0n && a.totalInsShares === 0n) await windDown(market, mname(k)).catch((e) => note(`StartWindDown ${mname(k)}: ${maskSecrets(e).slice(0, 80)}`));
    const b = await mkt(market);
    if (b.statusName === "WindDown") { let r = await sim([resolveMarket(P, { dex: DEX, market })]); for (let i = 0; i < 30 && !r.ok; i++) { await sleep(1500); r = await sim([resolveMarket(P, { dex: DEX, market })]); } if (r.ok) await send([resolveMarket(P, { dex: DEX, market })]); else note(`ResolveMarket ${mname(k)}: ${r.name}`); }
  }
  s = await snapshot(P, DEX, V.vault);
  if (s.dex.totalSurplus > 0n) { const b0 = await tokBal(FEEV); await send([sweepSurplus(P, V, { admin: O, feeVault: FEEV })]); ok((await tokBal(FEEV)) - b0 === s.dex.totalSurplus, `SweepSurplus moved S = $${U(s.dex.totalSurplus)} to the fee vault`); }

  // ---- 7. accounting
  s = await show();
  await conservation("final");
  const d = s.dex;
  ok(d.totalCapital === thirdCapital, `C == $${U(d.totalCapital)} == exactly the third party's own collateral ($${U(thirdCapital)}): every other portfolio was withdrawn to zero and closed`);
  ok(d.totalInsurance === 0n, `I == 0: all insurance withdrawn / swept (I=$${U(d.totalInsurance)})`);
  const quote = [m.quoteVault, m.markets?.ETH?.quoteVault].filter(Boolean).map((x: string) => new PublicKey(x));
  let q = 0n; for (const k of quote) q += await tokBal(k);
  const fT = await tokBal(FTOK), fV = await tokBal(FEEV);
  console.log(`    token accounting: funder $${U(fT)} + feeVault $${U(fV)} + reward quote vaults $${U(q)} + DEX vault $${U(s.spl)} = $${U(fT + fV + q + s.spl)} (mint supply $${U(supply)})`);
  ok(fT + fV + q + s.spl === supply, "no token created or lost: funder + feeVault + reward modules + DEX vault == mint supply");
  console.log(`    left in the DEX vault: third-party collateral $${U(thirdCapital)}, R $${U(d.totalResidual)} (rounding dust), Rew $${U(d.totalRewards)} (reward fees awaiting the next epoch)`);
  console.log(`\nUNWIND-R4: ${pass} ok, ${fails.length} failed${notes.length ? `, ${notes.length} notes` : ""}`);
  if (fails.length) { console.log("FAILED:\n  " + fails.join("\n  ")); process.exit(1); }
  process.exit(0);
}
main().catch((e) => { console.error("ERR", mask(String((e as Error).stack ?? e)).slice(0, 1500)); process.exit(1); });
void POS_SCALE;
