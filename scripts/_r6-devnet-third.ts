/** DEVNET ONLY. The third parties of the round-6 rehearsal (scripts/lean-mainnet-r6-migrate.ts --devnet), with THEIR OWN
 *  keys (created 0600 in the mirror's key directory; never printed):
 *    setup            the live layout's strangers on the mirror: hunter H with an ETH long and an equal ETH short on two
 *                     portfolios of its own (bilateral, like owner 3fwMAk… on mainnet), T2 with a BTC long opened through
 *                     the OracleAmm (the LP then holds inventory that faces a third party), T3 with idle collateral
 *                     ($44.71), and an empty portfolio
 *    withdraw         every third party takes ALL its collateral out with its own signature (after the wind-down)
 *    rival <SYM> <after-us|empty> [mult]
 *                     a competing bidder on the reward pot of the old market SYM: `after-us` waits for an epoch that
 *                     holds a bid and adds mult x that bid (default 3); `empty` waits for an epoch WITHOUT a bid whose
 *                     reserve rate is <= R6_RIVAL_RATE (default 8000) and bids its best response sqrt(V L) - L.
 *                     Settles / claims afterwards and prints what it took.
 *  Env: R6_MANIFEST (the mirror's funded manifest), R6_KEY_DIR. */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction, NATIVE_MINT } from "@solana/spl-token";
import * as fs from "fs";
import {
  assertDevnet, maskSecrets, TRADE_MODE, SIDE, STATUS, PORTFOLIO_SIZE, oracleAmmTradeFresh, parseMarket, parsePortfolio, parseOracleAmmCtx, initPortfolio, depositCollateral, withdrawCollateral, claimResolved,
  trade, withLegRefresh, deriveDexVault, parseRewardCfg, parseEpochState, rewardSubmitBid, rewardSettleEpoch, rewardClaimQuote, discoverBidReceipts, BIDDER_SIZE, BID_RECEIPT_RENT_LAMPORTS,
  quoteValueInTarget, rewardPayout, maxNetBid, fetchHermesLatest, PYTH_SOL_USD_FEED_ID, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, readManifest, sendTx, acct, sleep, parseUsd, errName } from "./_r4-eth-lib.js";
import { keypairFile } from "./_r5-lib.js";

const mode = process.argv[2];
const mani = readManifest(process.env.R6_MANIFEST!), KEYS = process.env.R6_KEY_DIR!;
if (!String(mani.cluster).startsWith("devnet")) throw new Error("not a devnet manifest");
const conn = makeConn(process.env.SOLANA_RPC_URL ?? `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`);
const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const P = new PublicKey(mani.percolator), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc), AMM = new PublicKey(mani.oracleAmmMatcher), RM = new PublicKey(mani.rewardModule);
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const say = (l: string) => console.log(maskSecrets(l));
const key = (n: string) => keypairFile(`${KEYS}/r6-third-${n}.json`, true).kp;
const STATE = `${KEYS}/r6-third.json`;
const st: any = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { portfolios: {} };
const save = () => fs.writeFileSync(STATE, JSON.stringify(st, null, 2) + "\n");
const tokenBal = (k: PublicKey) => conn.getTokenAccountBalance(k).then((b) => BigInt(b.value.amount)).catch(() => 0n);
async function send(ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 600_000) { await assertDevnet(conn); const s = await sendTx(conn, funder, ixs, signers, cu); await sleep(600); return s; }
async function pfl(name: string, owner: Keypair, usd: string): Promise<PublicKey> {
  if (st.portfolios[name]) return new PublicKey(st.portfolios[name].key);
  const kp = Keypair.generate(), amount = parseUsd(usd);
  const ixs = [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }), initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: owner.publicKey }),
    ...(amount > 0n ? [depositCollateral(P, VA, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount })] : [])];
  const sig = await send(ixs, [kp, owner]);
  st.portfolios[name] = { key: kp.publicKey.toBase58(), owner: owner.publicKey.toBase58(), deposited: amount.toString() }; save();
  say(`  ${name}: portfolio ${kp.publicKey.toBase58()} owner ${owner.publicKey.toBase58()} with $${U(amount)} (${sig})`);
  return kp.publicKey;
}

async function setup() {
  const H = key("hunter"), T2 = key("amm-taker"), T3 = key("idle");
  for (const k of [H, T2, T3]) if ((await conn.getBalance(k.publicKey)) < 20_000_000) await send([SystemProgram.transfer({ fromPubkey: O, toPubkey: k.publicKey, lamports: 50_000_000 })]);
  const hL = await pfl("hunterLong", H, "67.43"), hS = await pfl("hunterShort", H, "62.81");
  const t2 = await pfl("ammTaker", T2, "30"), t3 = await pfl("idle", T3, "44.71"); await pfl("empty", T3, "0");
  void t3;
  const ETH = new PublicKey(mani.markets.ETH.market), BTC = new PublicKey(mani.markets.BTC.market);
  // opening 249,195 units needs the 20 % initial margin (~$71 per side at $1,430): top both up before the open
  if (!st.hunterTop) {
    await send([depositCollateral(P, VA, { portfolio: hL, depositor: O, sourceToken: fTok, amount: 12_000_000n }), depositCollateral(P, VA, { portfolio: hS, depositor: O, sourceToken: fTok, amount: 12_000_000n })]);
    for (const n of ["hunterLong", "hunterShort"]) st.portfolios[n].deposited = (BigInt(st.portfolios[n].deposited) + 12_000_000n).toString();
    st.hunterTop = true; save();
  }
  if (!st.hunterPair) for (let i = 0; ; i++) {
    try {
      const sig = await send((await withLegRefresh(conn, [trade(P, { dex: DEX, market: ETH, longPortfolio: hL, longOwner: H.publicKey, shortPortfolio: hS, shortOwner: H.publicKey, mode: 0, qty: 249_195n })], { percolator: P })).instructions, [H]);
      st.hunterPair = { market: ETH.toBase58(), qty: "249195", sig }; save(); say(`  hunter: ETH long 249195 on ${hL.toBase58()} vs its own short on ${hS.toBase58()} (${sig})`); break;
    } catch (e) { if (i >= 5) throw e; say(`    retry hunter pair (${errName(e)})`); await sleep(2500); }
  }
  if (!st.ammLong) for (let i = 0; ; i++) {
    try {
      const CTX = new PublicKey(mani.ammVault.ctx), LP = new PublicKey(mani.prizes.ammLp), ctx = parseOracleAmmCtx((await acct(conn, CTX))!), m = parseMarket((await acct(conn, BTC))!);
      const qty = ctx.slots.find((x) => x.marketId === m.marketId)!.maxFillQty / 2n;
      const sig = await send(await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: t2, taker: T2.publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: BTC, mode: TRADE_MODE.NETTED, takerIsLong: true, maxQty: qty } as any }), [T2], 800_000);
      st.ammLong = { market: BTC.toBase58(), qty: qty.toString(), sig }; save(); say(`  amm taker: BTC long ${qty} through the OracleAmm — the LP ${LP.toBase58()} now holds the short (${sig})`); break;
    } catch (e) { if (i >= 6) throw e; say(`    retry AMM open (${errName(e)})`); await sleep(3000); }
  }
  for (const [n, e] of Object.entries<any>(st.portfolios)) { const p = parsePortfolio((await acct(conn, new PublicKey(e.key)))!); say(`  ${n} ${e.key}: capital $${U(p.capital)} + locked $${U(p.totalLockedMm)}, ${p.legs.filter((l) => l.side !== SIDE.FLAT).map((l) => `${l.sideName} ${l.rawBasis}@m${l.marketId}`).join(", ") || "flat"}`); }
  say("R6-THIRD setup done");
}

async function withdrawAll() {
  let ok = 0, fail = 0, total = 0n, dep = 0n;
  const owners: Record<string, Keypair> = { hunterLong: key("hunter"), hunterShort: key("hunter"), ammTaker: key("amm-taker"), idle: key("idle"), empty: key("idle") };
  for (const [n, e] of Object.entries<any>(st.portfolios)) {
    const k = new PublicKey(e.key), owner = owners[n], dest = getAssociatedTokenAddressSync(MINT, owner.publicKey);
    let p = parsePortfolio((await acct(conn, k))!);
    // a pending gain on a RESOLVED market: ClaimResolved is permissionless — here its owner sends it, if nobody has
    const claims = [] as TransactionInstruction[];
    for (const l of p.legs) if (l.side === SIDE.FLAT && l.posPnl > 0n) { const m = parseMarket((await acct(conn, l.market))!); if (m.status === STATUS.RESOLVED) claims.push(claimResolved(P, { dex: DEX, market: l.market, portfolio: k })); }
    if (claims.length) { await send(claims); p = parsePortfolio((await acct(conn, k))!); }
    dep += BigInt(e.deposited);
    if (p.capital === 0n) { say(`  ${n} ${e.key}: nothing to withdraw (deposited $${U(BigInt(e.deposited))})`); continue; }
    const before = await tokenBal(dest);
    try {
      const sig = await send([createAssociatedTokenAccountIdempotentInstruction(O, dest, owner.publicKey, MINT), withdrawCollateral(P, VA, { portfolio: k, owner: owner.publicKey, destToken: dest, amount: p.capital })], [owner]);
      const got = (await tokenBal(dest)) - before, after = parsePortfolio((await acct(conn, k))!);
      total += got; ok++;
      say(`  OK   ${n} ${e.key}: its owner ${owner.publicKey.toBase58()} withdrew ALL $${U(got)} (deposited $${U(BigInt(e.deposited))}: ${got >= BigInt(e.deposited) ? "+" : "-"}$${U(got >= BigInt(e.deposited) ? got - BigInt(e.deposited) : BigInt(e.deposited) - got)} of trading PnL and fees); left in the portfolio $${U(after.capital + after.totalLockedMm)} (${sig})`);
    } catch (err) { fail++; say(`  FAIL ${n} ${e.key}: WithdrawCollateral of $${U(p.capital)} by its owner failed: ${errName(err)}`); }
  }
  say(`R6-THIRD withdraw: ${ok} ok, ${fail} failed; third parties deposited $${U(dep)} and took out $${U(total)}`);
  process.exit(fail ? 1 : 0);
}

async function rival(sym: string, how: string, mult: number) {
  const R = key(`rival-${sym.toLowerCase()}`), e = mani.markets[sym], cfgPk = new PublicKey(e.rewardCfg), wsol = getAssociatedTokenAddressSync(NATIVE_MINT, R.publicKey), rTok = getAssociatedTokenAddressSync(MINT, R.publicKey);
  if ((await conn.getBalance(R.publicKey)) < 3_000_000_000) await send([SystemProgram.transfer({ fromPubkey: O, toPubkey: R.publicKey, lamports: 4_000_000_000 })]);
  let pythKey: string | undefined; try { pythKey = fs.readFileSync(`${HOME}/.pyth`, "utf8").replace(/\s/g, "") || undefined; } catch { pythKey = undefined; }
  const px = Number((await fetchHermesLatest([PYTH_SOL_USD_FEED_ID], { apiKey: pythKey, timeoutMs: 5000 })).update.updates[0].priceE6) / 1e6;
  const maxRate = BigInt(process.env.R6_RIVAL_RATE ?? "8000");
  say(`rival ${R.publicKey.toBase58()} on the ${sym} pot (reward cfg ${cfgPk.toBase58()}), mode ${how}${how === "after-us" ? ` x ${mult}` : ` at reserve rate <= ${maxRate}`}; SOL/USD $${px.toFixed(2)}`);
  for (let i = 0; i < 30000; i++) {
    const cb = await acct(conn, cfgPk); const cfg = parseRewardCfg(cb!);
    if (cfg.activeQuote > 0n && cfg.activeEpochAcc) {
      const ep = parseEpochState((await acct(conn, cfg.activeEpochAcc))!), slot = BigInt(await conn.getSlot("confirmed"));
      const V = quoteValueInTarget(ep.quotePot, 6, 9, px);
      const amount = how === "after-us" ? (ep.totalBids > 0n ? (ep.totalBids * BigInt(Math.round(mult * 100))) / 100n : 0n) : ep.totalBids === 0n && cfg.reserveRateE6 <= maxRate ? maxNetBid(V, ep.virtBids) : 0n;
      if (amount > 0n && !ep.settled && slot < ep.endSlot) {
        const rk = Keypair.generate();
        const sig = await sendTx(conn, R, [createAssociatedTokenAccountIdempotentInstruction(R.publicKey, wsol, R.publicKey, NATIVE_MINT), SystemProgram.transfer({ fromPubkey: R.publicKey, toPubkey: wsol, lamports: amount }), createSyncNativeInstruction(wsol),
          SystemProgram.createAccount({ fromPubkey: R.publicKey, newAccountPubkey: rk.publicKey, lamports: BID_RECEIPT_RENT_LAMPORTS, space: BIDDER_SIZE, programId: RM }),
          rewardSubmitBid(RM, { cfg: cfgPk, epochAcc: cfg.activeEpochAcc, bidReceipt: rk.publicKey, bidder: R.publicKey, bidderTargetTok: wsol, targetEscrow: cfg.targetEscrow, targetMint: cfg.targetMint, amount, targetTokProg: cfg.targetTokProg })], [rk], 400_000);
        say(`  rival bid ${amount} lamports ($${((Number(amount) / 1e9) * px).toFixed(2)}) into epoch ${ep.epochId} (pot $${U(ep.quotePot)} worth ${(Number(V) / 1e9).toFixed(4)} SOL, Bvirt ${ep.virtBids}, bids before ${ep.totalBids}, ${ep.endSlot - slot} slots before its end): ${sig}`);
        const epochAcc = cfg.activeEpochAcc;
        for (let k = 0; k < 200; k++) { const x = parseEpochState((await acct(conn, epochAcc))!); if (x.settled) break; if (BigInt(await conn.getSlot("confirmed")) >= x.endSlot + 20n) { try { await sendTx(conn, R, [rewardSettleEpoch(RM, { cfg: cfgPk, epochAcc, targetEscrow: cfg.targetEscrow, targetMint: cfg.targetMint, burnSink: cfg.burnSinkTok, burnMode: cfg.burnMode as 0 | 1, targetTokProg: cfg.targetTokProg })]); } catch { /* settled by the other side */ } } await sleep(1500); }
        const fin = parseEpochState((await acct(conn, epochAcc))!);
        let got = 0n;
        for (const r of await discoverBidReceipts(conn, RM, { bidder: R.publicKey, epochAcc })) { await sendTx(conn, R, [createAssociatedTokenAccountIdempotentInstruction(R.publicKey, rTok, R.publicKey, MINT), rewardClaimQuote(RM, { cfg: cfgPk, epochAcc, bidReceipt: r.address, bidder: R.publicKey, quoteVault: cfg.quoteVault, bidderQuoteTok: rTok, quoteMint: cfg.quoteMint })]); got += rewardPayout(fin.quotePot, r.data.amount, fin.totalBids, fin.virtBids); }
        const others = fin.totalBids - amount;
        say(`R6-RIVAL ${sym} epoch ${fin.epochId}: pot $${U(fin.quotePot)}, Bvirt ${fin.virtBids}, total bids ${fin.totalBids} (rival ${amount}, the migration's bidder ${others}) -> the rival took $${U(got)} (${((Number(got) / Number(fin.quotePot)) * 100).toFixed(2)}% of the pot) for $${((Number(amount) / 1e9) * px).toFixed(2)} of wSOL; the migration's bidder got $${U(rewardPayout(fin.quotePot, others, fin.totalBids, fin.virtBids))} for $${((Number(others) / 1e9) * px).toFixed(2)}; rolled over $${U(fin.quotePot - fin.quotePaid)}`);
        process.exit(0);
      }
    }
    await sleep(350);
  }
  say("R6-RIVAL: no epoch to bid in appeared"); process.exit(0);
}

(async () => {
  await assertDevnet(conn);
  if (mode === "setup") await setup();
  else if (mode === "withdraw") await withdrawAll();
  else if (mode === "rival") await rival(process.argv[3], process.argv[4] ?? "after-us", Number(process.argv[5] ?? "3"));
  else throw new Error("usage: setup | withdraw | rival <SYM> <after-us|empty> [mult]");
  process.exit(0);
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.message ?? e)).slice(0, 600)); process.exit(1); });
