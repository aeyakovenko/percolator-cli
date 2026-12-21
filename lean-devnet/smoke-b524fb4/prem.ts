/** DEVNET ONLY. Op 4 premium decay (REVIEW-b524fb4 §1 vector 5), new vs CONTROL. w4.ts O17 / O18 did not move the premium: a
 *  fill only samples premiumEwma when it charges a fee, and w4's MO has tradeFee 0. Here: tradeFee 2 + rewardRecipient,
 *  fundingCfg cap 1000 / decay 30 slots. A fill 20 bps over the mark sets the premium; Op 4 at dt < 30 decays it linearly
 *  (PREM_ZERO + (p - PREM_ZERO) x (30 - dt) / 30, floor); Op 4 at dt >= 30 resets it to PREM_ZERO. Exact values asserted. */
import { Keypair, PublicKey, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { createMint, createAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { conservation } from "../../scripts/_lean-lib.js";
import { LABEL, P, funder, O, conn, E6, rowsFor, sendTx, sendNoPreflight, acct, sleep, outcome, name, createIx } from "./_h.js";

const { row, info, attempt, say, st } = rowsFor("prem");
const PZ = 1n << 62n, DECAY = 30n;
(async () => {
  await L.assertCluster(conn, "devnet");
  say(`PREM ${LABEL}: core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const fTok = await createAccount(conn, funder, mint, O, Keypair.generate(), { commitment: "confirmed" });
  await mintTo(conn, funder, mint, fTok, funder, 10_000n * E6, [], { commitment: "confirmed" });
  const dk = Keypair.generate(), DEX = dk.publicKey; await sendTx(conn, funder, [await createIx(dk, L.DEX_SIZE), L.initDex(P, { dex: DEX, admin: O, mint, decimals: 6 })], [dk]);
  const V: L.VaultAccounts = { dex: DEX, mint, vault: L.deriveDexVault(P, DEX)[0] };
  const orc = Keypair.generate(), rew = Keypair.generate(), mk = Keypair.generate(), MK = mk.publicKey;
  await sendTx(conn, funder, [await createIx(mk, L.MARKET_SIZE), L.createMarket(P, { dex: DEX, market: MK, mint, oracleAuth: orc.publicKey,
    params: { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 2n, maxMoveBps: 40n, maxOi: 1_000_000n * E6, maxStaleness: 200n, minMm: E6, rewardRecipient: rew.publicKey, fundingCfg: L.packFundingCap(1000) | (DECAY << 48n) } })], [mk]);
  const us = [Keypair.generate(), Keypair.generate()], pf: PublicKey[] = [];
  for (const u of us) { const k = Keypair.generate(); await sendTx(conn, funder, [await createIx(k, L.PORTFOLIO_SIZE), L.initPortfolio(P, { dex: DEX, portfolio: k.publicKey, owner: u.publicKey }), L.depositCollateral(P, V, { portfolio: k.publicKey, depositor: O, sourceToken: fTok, amount: 200n * E6 })], [k, u]); pf.push(k.publicKey); }
  const mkt = async () => L.parseMarket((await acct(conn, MK))!), prem = async () => (await acct(conn, MK))!.readBigUInt64LE(352);
  const op4 = (px: bigint) => L.updateOracle(P, { market: MK, oracleAuth: orc.publicKey, price: px });
  const tr = async (qty: bigint, execPrice = 0n) => (await L.withLegRefresh(conn, [L.trade(P, { dex: DEX, market: MK, longPortfolio: pf[0], longOwner: us[0].publicKey, shortPortfolio: pf[1], shortOwner: us[1].publicKey, mode: 0, qty, execPrice })], { percolator: P })).instructions;
  await attempt("T1.open", "open 3 at the mark (oracle update in the same tx)", "OK", [op4(100n * E6), ...(await tr(3n * E6))], [...us, orc]);
  info("T1.prem", `premium after an at-mark fill: ${await prem()} (PREM_ZERO ${PZ})`);
  const m0 = await mkt();
  await sleep(1200);
  await attempt("T2.off-mark", "fill 1 at mark + 20 bps (fee 2 bps charged: samples the premium)", "OK", [op4(m0.markPrice), ...(await tr(E6, m0.markPrice + (m0.markPrice * 20n) / 10_000n))], [...us, orc]);
  const p1 = await prem(), s1 = (await mkt()).lastOracleSlot;
  row("T2.prem-set", p1 > PZ, "premiumEwma above PREM_ZERO after a fill over the mark", "> PREM_ZERO", `${p1} (PREM_ZERO + ${p1 - PZ})`);
  // decay at dt < DECAY: wait ~5 slots
  for (let i = 0; i < 40 && BigInt(await conn.getSlot("confirmed")) < s1 + 5n; i++) await sleep(250);
  const r2 = await attempt("T3.decay", `Op 4 at equal price, dt < ${DECAY}`, "OK", [op4(m0.markPrice)], [orc]);
  { const p2 = await prem(), dt = (await mkt()).lastOracleSlot - s1; const exp = dt >= DECAY ? PZ : PZ + ((p1 - PZ) * (DECAY - dt)) / DECAY;
    row("T3.fx", p2 === exp, `premium == PREM_ZERO + (p - PREM_ZERO) x (${DECAY} - dt) / ${DECAY} at dt ${dt}`, `${exp}`, `${p2} (PREM_ZERO + ${p2 - PZ})`, r2.sig, { tag: r2.tag, dt: String(dt) }); }
  // dt >= DECAY: reset
  const s2 = (await mkt()).lastOracleSlot;
  for (let i = 0; i < 80 && BigInt(await conn.getSlot("confirmed")) < s2 + DECAY + 2n; i++) await sleep(300);
  await attempt("T4.reset", `Op 4 at equal price, dt >= ${DECAY}`, "OK", [op4(m0.markPrice)], [orc]);
  { const p3 = await prem(); row("T4.fx", p3 === PZ, "premium == PREM_ZERO (dt >= decay slots)", `${PZ}`, `${p3}`); }
  const c = await conservation(conn, P, DEX); row("Z.cons", c.ok, "conservation", "ok", c.line.replace(/@slot \d+ /, ""));
  fs.writeFileSync(`${process.env.SMOKE_OUT}/bed-prem-${LABEL}.json`, JSON.stringify({ core: P.toBase58(), dex: DEX.toBase58(), market: MK.toBase58() }, null, 1) + "\n");
  say(`DONE ${LABEL}: ${st.pass} pass, ${st.fail} fail; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(st.fail ? 1 : 0);
})().catch((e) => { console.error(`FATAL ${L.maskSecrets(String(e?.stack ?? e))}`); process.exit(2); });
