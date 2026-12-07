/** DEVNET ONLY. percolator-lean issue #24 on a v2 deployment made by scripts/lean-v2-deploy.ts --devnet. At dcf6996 it
 *  REPRODUCED the issue (text below); 06b4f17 fixes it (handleResolveMarket zeroes insFronted itself): the same steps
 *  must now end in "RESOLVED with insFronted $0 == 0 (FIXED)" while totalPosPnl is still > 0. dcf6996:
 *  ResolveMarket with totalPosPnl > 0 leaves Market.insFronted > 0 in STATUS_RESOLVED (sweepResolvedDust
 *  Program.lean :133-172 does everything, the `insFronted := 0` of :151 included, only when totalPosPnl == 0), until the
 *  last winner is claimed (ClaimResolved :2093-2126 ends with the same sweep).
 *
 *  The state needs a front that the losers did not repay, i.e. a bankruptcy the buffer did not cover. A tiny
 *  operator-oracle market (no AMM, no buffer, insurance $0.50, maxFrontBps 5000, insuranceAuth = the funder):
 *    1. long / short 0.1 unit at $100 ($10 notional), the short with $4.05;
 *    2. mark to +40%: the short is refreshed (pays $4.00 into the pool), the long is refreshed (takes it);
 *    3. mark to +42%: the long is refreshed — its $0.20 gain finds an empty pool and is FRONTED from the insurance
 *       (realizeWinnerPnl :565-609 fronts only when pool + front room covers ALL pending PnL; the cap is $0.25);
 *       mark to +45%: the long is refreshed again — $0.30 more, the room left is $0.05: it stays pending (totalPosPnl);
 *    4. Liquidate mode 0 of the bankrupt short: its last $0.05 repays part of the front (insFronted $0.15 left), the bad
 *       debt meets an empty buffer -> WINDDOWN in the liquidation;
 *    5. after the exit window: ClearDeadLeg of the long, then ResolveMarket (anybody may) -> the state of the issue;
 *    6. what it blocks (TombstoneMarket) and what it does not (WithdrawInsurance of the cash), then ClaimResolved.
 *  Env: V2_MANIFEST (a devnet v2 manifest), OUT (state file directory). No secret is printed. */
import { Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as fs from "fs";
import {
  LEAN_ABI, PORTFOLIO_SIZE, POS_SCALE, STATUS, assertDevnet, maskSecrets, manifestAbi, clampPush,
  createMarketV2, marketParamsV2Problem, updateOracle, initPortfolio, depositCollateral, depositInsuranceV2, withdrawInsuranceV2, trade, withLegRefresh, refreshLeg, liquidate,
  clearDeadLeg, resolveMarket, claimResolved, tombstoneMarket, closeAccount, deriveDexVault, parseMarket, parsePortfolio, type MarketParamsV2, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, sleep, customCode, errName } from "./_r4-eth-lib.js";

const mani = readManifest(process.env.V2_MANIFEST!), OUT = process.env.OUT!;
if (manifestAbi(mani) !== "v2" || !String(mani.cluster).startsWith("devnet")) throw new Error("not a devnet v2 manifest");
fs.mkdirSync(OUT, { recursive: true });
const ST = `${OUT}/issue24.json`;
const st: any = fs.existsSync(ST) ? JSON.parse(fs.readFileSync(ST, "utf8")) : {};
const save = () => fs.writeFileSync(ST, JSON.stringify(st, null, 1) + "\n");
const conn = makeConn(process.env.SOLANA_RPC_URL ?? `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`);
const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const V2 = LEAN_ABI.v2;
const P = new PublicKey(mani.percolator), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const VAULT = deriveDexVault(P, DEX)[0], V: VaultAccounts = { dex: DEX, mint: MINT, vault: VAULT };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const say = (l: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${maskSecrets(l)}`);
const rentOf = (n: number) => conn.getMinimumBalanceForRentExemption(n);
const send = async (label: string, ixs: TransactionInstruction[], signers: Keypair[] = []) => { await assertDevnet(conn); const s = await sendTx(conn, funder, ixs, signers, 600_000); (st.signatures ??= {})[label] = s; save(); await sleep(900); return s; };
/** program error of a transaction that is NOT sent (null = it would pass) */
async function wouldFail(ixs: TransactionInstruction[]): Promise<string | null> {
  const tx = new Transaction({ feePayer: O, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(...ixs);
  const r = await conn.simulateTransaction(tx);
  return r.value.err ? errName(new Error(JSON.stringify(r.value.err))) : null;
}
const E6 = 1_000_000n, P0 = 100n * E6, QTY = POS_SCALE / 10n;

async function main() {
  await assertDevnet(conn);
  if (!st.market) {
    const params: MarketParamsV2 = { initPrice: P0, imBps: 4000n, mmBps: 2000n, liqFeeBps: 50n, tradeFeeBps: 0n, maxMoveBps: 300n, maxOi: 1_000_000n * POS_SCALE, exitWindow: 10n, maxStaleness: 600n, minMm: 10_000n,
      maxFrontBps: 5000n, insuranceAuth: O, bufferAuth: undefined };
    const prob = marketParamsV2Problem(params); if (prob) throw new Error(prob);
    const mKp = Keypair.generate();
    await send("market.create", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: mKp.publicKey, lamports: await rentOf(V2.sizes.market), space: V2.sizes.market, programId: P }),
      createMarketV2(P, { dex: DEX, market: mKp.publicKey, mint: MINT, oracleAuth: O, creator: O, params }),
      depositInsuranceV2(P, V, { market: mKp.publicKey, depositor: O, sourceToken: fTok, amount: E6 / 2n })], [mKp]);
    st.market = mKp.publicKey.toBase58(); save();
  }
  const M = new PublicKey(st.market);
  const mk = async () => parseMarket((await acct(conn, M))!);
  const pf = async (k: string) => parsePortfolio((await acct(conn, new PublicKey(k)))!);
  const show = async (what: string) => {
    const m = await mk(), w = await pf(st.long), l = await pf(st.short);
    const legs = (p: typeof w) => p.legs.filter((x) => x.marketId === m.marketId).map((x) => `side ${x.side} raw ${x.rawBasis} posPnl $${U(x.posPnl)}`).join("; ") || "no leg";
    say(`${what} | status ${m.statusName} mark $${U(m.markPrice)} | insurance $${U(m.insurance)} insFronted $${U(m.insFronted)} realizedPool $${U(m.realizedPool)} totalPosPnl $${U(m.totalPosPnl)} buffer $${U(m.buffer ?? 0n)} oi ${m.oiLong}/${m.oiShort} | long: capital $${U(w.capital + w.totalLockedMm)} ${legs(w)} | short: capital $${U(l.capital + l.totalLockedMm)} ${legs(l)}`);
    return m;
  };
  const newPfl = async (label: string, amount: bigint) => {
    if (st[label]) return;
    const kp = Keypair.generate();
    await send(`pfl.${label}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rentOf(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
      initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: O }), depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount })], [kp]);
    st[label] = kp.publicKey.toBase58(); save();
  };
  await newPfl("long", 20n * E6); await newPfl("short", (405n * E6) / 100n);
  const L = new PublicKey(st.long), S = new PublicKey(st.short);
  const walk = async (target: bigint) => {
    for (let i = 0; i < 80; i++) {
      const m = await mk();
      if (m.markPrice === target) return;
      await send(`oracle.${target}.${i}`, [updateOracle(P, { market: M, oracleAuth: O, price: clampPush(m.markPrice, target, m.maxMoveBps, 1n) })]);
    }
    throw new Error(`mark did not reach ${target}`);
  };
  const step = async (name: string, f: () => Promise<unknown>) => { if (st.done?.[name]) return; await f(); (st.done ??= {})[name] = true; save(); await show(name); };

  await step("1 open 0.1 long vs 0.1 short at $100", async () => {
    await send("oracle.fresh", [updateOracle(P, { market: M, oracleAuth: O, price: P0 })]);
    await send("open", (await withLegRefresh(conn, [trade(P, { dex: DEX, market: M, longPortfolio: L, longOwner: O, shortPortfolio: S, shortOwner: O, mode: 0, qty: QTY })], { percolator: P })).instructions);
  });
  await step("2 mark +40%: RefreshLeg short (pays its loss), RefreshLeg long (takes it)", async () => {
    await walk(140n * E6);
    await send("refresh.short.40", [refreshLeg(P, { dex: DEX, market: M, portfolio: S })]);
    await send("refresh.long.40", [refreshLeg(P, { dex: DEX, market: M, portfolio: L })]);
  });
  await step("3a mark +42%: RefreshLeg long — the pool is empty, the insurance FRONTS the gain (inside its cap)", async () => {
    await walk(142n * E6);
    await send("refresh.long.42", [refreshLeg(P, { dex: DEX, market: M, portfolio: L })]);
  });
  await step("3b mark +45%: RefreshLeg long — the cap has no room for the new gain: it stays pending", async () => {
    await walk(145n * E6);
    await send("refresh.long.45", [refreshLeg(P, { dex: DEX, market: M, portfolio: L })]);
  });
  await step("4 Liquidate mode 0 of the bankrupt short: the buffer is empty -> WINDDOWN", async () => {
    await send("liquidate.short", [liquidate(P, V, { market: M, portfolio: S, liquidatorToken: fTok, mode: 0 })]);
  });
  await step("5a ClearDeadLeg of the long (after the exit window)", async () => {
    for (let i = 0; i < 40; i++) { const e = await wouldFail([clearDeadLeg(P, { dex: DEX, market: M, portfolio: L })]); if (!e) break; say(`   ClearDeadLeg not yet: ${e}`); await sleep(2500); }
    await send("close.long", [clearDeadLeg(P, { dex: DEX, market: M, portfolio: L })]);
  });
  await step("5b ResolveMarket with totalPosPnl > 0 (permissionless)", async () => { await send("resolve", [resolveMarket(P, { dex: DEX, market: M })]); });
  {
    const m = await mk();
    if (m.status === STATUS.RESOLVED && !st.done?.["7 ClaimResolved of the long (permissionless): the same sweep now runs"]) {
      say(`ISSUE #24 STATE: status RESOLVED with insFronted $${U(m.insFronted)} ${m.insFronted > 0n ? "> 0 (the issue: dcf6996 behaviour)" : `== 0 (FIXED at ${LEAN_ABI.v2.commit}: ResolveMarket zeroes it with pending PnL)`} and totalPosPnl $${U(m.totalPosPnl)}`);
      say(`   TombstoneMarket (op 18) now: ${(await wouldFail([tombstoneMarket(P, { market: M })])) ?? "would PASS"}; CloseAccount of the market now: ${(await wouldFail([closeAccount(P, { account: M, authority: O, destination: O })])) ?? "would PASS"}`);
      say(`   WithdrawInsurance of the whole cash $${U(m.insurance)} by insuranceAuth now: ${m.insurance === 0n ? "nothing to withdraw" : (await wouldFail([withdrawInsuranceV2(P, V, { market: M, insuranceAuth: O, destToken: fTok, amount: m.insurance })])) ?? "would PASS (the cash is not held back by the stale insFronted)"}`);
      say(`   DepositInsurance of $1 now: ${(await wouldFail([depositInsuranceV2(P, V, { market: M, depositor: O, sourceToken: fTok, amount: E6 })])) ?? "would PASS"} (so the InsuranceModule cannot mint shares at the stale I + F)`);
    }
  }
  await step("7 ClaimResolved of the long (permissionless): the same sweep now runs", async () => { await send("claim.long", [claimResolved(P, { dex: DEX, market: M, portfolio: L })]); });
  const m = await mk();
  say(`after the last claim: insFronted $${U(m.insFronted)}, totalPosPnl $${U(m.totalPosPnl)}, insurance $${U(m.insurance)}, realizedPool $${U(m.realizedPool)}`);
  if (m.insurance > 0n) say(`   WithdrawInsurance of $${U(m.insurance)} now: ${(await wouldFail([withdrawInsuranceV2(P, V, { market: M, insuranceAuth: O, destToken: fTok, amount: m.insurance })])) ?? "would PASS"}`);
}
main().then(() => process.exit(0)).catch((e) => { console.error(`FATAL ${maskSecrets(String(e?.message ?? e)).slice(0, 500)}${customCode(e) === null ? "" : ` [${errName(e)}]`}`); process.exit(1); });
