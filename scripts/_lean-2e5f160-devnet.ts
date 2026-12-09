/**
 * DEVNET ONLY. What percolator-lean 2e5f160 changes (oracle_adapter F3, reward_module F7), on the round-7 mirror of
 * lean-devnet/42efdfa (scripts/lean-2e5f160-devnet.sh; the program switch itself is scripts/_lean-42efdfa-devnet.ts set):
 *
 *   state <label>            both markets: mark, last oracle slot and its age, K indices / net funding; the adapter cfgs
 *                            (maxFeedAge); the reward cfgs (rate, pot, open epoch); conservation -> state-<label>.json
 *   watch <label> <seconds>  samples both markets every 4 s: how often lastOracleSlot advanced (the Pyth cranks through
 *                            the adapter), the largest age seen, whether the funding indices moved; conservation
 *   f3 <label>               SIMULATES (nothing lands) [create cfg + InitAdapter] on the BTC market with maxFeedAge 9000,
 *                            9001 and 60: the result tells which adapter is deployed (c1edaff accepts 9001)
 *   fees <sym> <usd>         fills the reward pot from trade fees: bilateral OPEN + CLOSE between two new portfolios
 *                            of the funder until the pot is >= <usd>
 *   reward-open <sym>        ONE transaction: create the EpochState + StartEpoch (reward op 1 -> core op 21) + wrap +
 *                            create the bid receipt + SubmitBid (bid = the virtual reserve); the stored virtBids against
 *                            the client's ceil(Q * r / 1e6)
 *   reward-settle <sym>      waits for the epoch's end slot, SettleEpoch, ClaimQuote: quotePaid, the next reserve rate
 *                            and the payout against the client's arithmetic; conservation
 * No secret is printed; the RPC key is masked.
 */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { NATIVE_MINT, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction } from "@solana/spl-token";
import * as fs from "fs";
import {
  LEAN_ABI, V2_CODE_BY_REV, V2_PROGRAMS, V2_REVS, assertDevnet, maskSecrets, parseMarket, parseAdapterConfig, parseRewardCfg, parseEpochState, parseBidReceipt,
  adapterInit, initPortfolio, depositCollateral, withdrawCollateral, trade, parsePortfolio, TRADE_MODE, PORTFOLIO_SIZE, type VaultAccounts, rewardStartEpoch, rewardSubmitBid, rewardSettleEpoch, rewardClaimQuote, deriveDexVault, oracleFundingNetE6, FEED_TYPE, EPOCH_SIZE, BIDDER_SIZE,
  type V2Program, type V2Rev,
} from "../src/lean/index.js";
import { rewardVirtBids, rewardVirtBidsRejected, rewardQuotePaid, rewardPayout, rewardNextReserveRate } from "../src/lean/reward-module.js";
import { HOME, U, loadKp, makeConn, sendTx, newAccountIx, acct, readManifest, programCodeHash, sleep, Checks, conservation } from "./_r4-eth-lib.js";
import { simulate } from "./_r5-lib.js";

const MANI = process.env.X2E_MANIFEST!, OUT = process.env.X2E_OUT!;
const [PHASE, A1, A2] = process.argv.slice(2);
const mani = readManifest(MANI);
if (!String(mani.cluster).startsWith("devnet")) throw new Error(`${MANI} is not a devnet manifest`);
const rpcUrl = process.env.SOLANA_RPC_URL ?? `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = makeConn(rpcUrl), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const IDS: Record<V2Program, PublicKey> = { percolator: new PublicKey(mani.percolator), oracle_adapter: new PublicKey(mani.oracleAdapter), reward_module: new PublicKey(mani.rewardModule), insurance_module: new PublicKey(mani.insuranceModule), oracle_amm_matcher: new PublicKey(mani.oracleAmmMatcher) };
const P = IDS.percolator, ADP = IDS.oracle_adapter, RM = IDS.reward_module, DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc), VAULT = deriveDexVault(P, DEX)[0];
const say = (l: string) => console.log(maskSecrets(l));
const ck = new Checks();
fs.mkdirSync(OUT, { recursive: true });
const j = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v), 1) + "\n";
const cons = async (what: string) => { const c = await conservation(conn, P, DEX); ck.ok(c.ok, `conservation after ${what}: ${c.line}`); return c; };
const mkOf = (sym: string) => { const e = mani.markets[sym]; if (!e) throw new Error(`no market ${sym}`); return e; };

/** the revisions whose ELF of `p` is deployed */
async function revOf(p: V2Program): Promise<string> {
  const revs: V2Rev[] = [];
  for (const r of V2_REVS) { const want = V2_CODE_BY_REV[r][p], h = await programCodeHash(conn, IDS[p], want.len); if (h && h.sha256 === want.sha256 && h.restZero) revs.push(r); }
  return revs.length ? revs.join(" = ") : "UNKNOWN CODE";
}
async function codeLine() { const a = await revOf("oracle_adapter"), r = await revOf("reward_module"); say(`  code: oracle_adapter ${a}; reward_module ${r}`); return { oracle_adapter: a, reward_module: r }; }

async function state(label: string) {
  const slot = BigInt(await conn.getSlot("confirmed")), out: any = { label, at: new Date().toISOString(), slot: slot.toString(), code: await codeLine(), programs: {}, markets: {} };
  for (const p of V2_PROGRAMS) out.programs[p] = await revOf(p);
  for (const [sym, e] of Object.entries<any>(mani.markets)) {
    const m = parseMarket((await acct(conn, new PublicKey(e.market)))!), a = parseAdapterConfig((await acct(conn, new PublicKey(e.adapterCfg)))!), c = parseRewardCfg((await acct(conn, new PublicKey(e.rewardCfg)))!);
    const fund = oracleFundingNetE6(m, BigInt(e.initPrice), LEAN_ABI.v2.kScale), pot = c.rolloverQuote + m.rewardAccrued;
    out.markets[sym] = { status: m.statusName, mark: m.markPrice, lastOracleSlot: m.lastOracleSlot, age: slot - m.lastOracleSlot, fundingNetE6: fund, adapter: { size: 312, feedType: a.feedType, maxFeedAge: a.maxFeedAge, maxConfBps: a.maxConfBps, fundingBpsPerStep: a.fundingBpsPerStep },
      reward: { reserveRateE6: c.reserveRateE6, minBatchQuote: c.minBatchQuote, epochSlots: c.epochSlots, activeEpochId: c.activeEpochId, activeQuote: c.activeQuote, rolloverQuote: c.rolloverQuote, rewardAccrued: m.rewardAccrued, pot, virtBids: rewardVirtBids(pot, c.reserveRateE6), rejected2e5f160: rewardVirtBidsRejected(pot, c.reserveRateE6), targetMint: c.targetMint.toBase58(), burnMode: c.burnMode } };
    say(`  ${sym}: ${m.statusName}, mark ${m.markPrice}, last oracle slot ${m.lastOracleSlot} (${slot - m.lastOracleSlot} slots ago), net funding ${fund ?? "n/a"}; adapter maxFeedAge ${a.maxFeedAge} s, fundingBpsPerStep ${a.fundingBpsPerStep}; reward: rate ${c.reserveRateE6}, epoch ${c.epochSlots} slots, minBatch $${U(c.minBatchQuote)}, pot $${U(pot)} (rollover ${c.rolloverQuote} + accrued ${m.rewardAccrued}), ${c.activeQuote > 0n ? `epoch #${c.activeEpochId} OPEN with $${U(c.activeQuote)}` : `no open epoch (last #${c.activeEpochId})`}`);
  }
  const c = await cons(`state ${label}`); out.conservation = c.line;
  fs.writeFileSync(`${OUT}/state-${label}.json`, j(out));
}

async function watch(label: string, seconds: number) {
  const code0 = await codeLine(), t0 = Date.now(), per: Record<string, { seen: Set<string>; maxAge: bigint; marks: Set<string>; k0: string; k1: string; fund0: bigint | null; fund1: bigint | null }> = {};
  let samples = 0, consOk = 0, consBad = 0;
  while (Date.now() - t0 < seconds * 1000) {
    const slot = BigInt(await conn.getSlot("confirmed"));
    for (const [sym, e] of Object.entries<any>(mani.markets)) {
      const m = parseMarket((await acct(conn, new PublicKey(e.market)))!), kk = `${m.kLong}/${m.kShort}`, f = oracleFundingNetE6(m, BigInt(e.initPrice), LEAN_ABI.v2.kScale);
      const r = (per[sym] ??= { seen: new Set(), maxAge: 0n, marks: new Set(), k0: kk, k1: kk, fund0: f, fund1: f });
      r.seen.add(m.lastOracleSlot.toString()); r.marks.add(m.markPrice.toString()); r.k1 = kk; r.fund1 = f;
      const age = slot > m.lastOracleSlot ? slot - m.lastOracleSlot : 0n; if (age > r.maxAge) r.maxAge = age;
    }
    const c = await conservation(conn, P, DEX); if (c.ok) consOk++; else { consBad++; say(`  CONSERVATION BROKEN ${c.line}`); }
    samples++; await sleep(4000);
  }
  const code1 = await codeLine(), out: any = { label, seconds, samples, codeAtStart: code0, codeAtEnd: code1, markets: {}, conservation: { ok: consOk, bad: consBad } };
  for (const [sym, r] of Object.entries(per)) {
    out.markets[sym] = { oracleSlotsSeen: r.seen.size, marksSeen: r.marks.size, maxAgeSlots: r.maxAge, kChanged: r.k0 !== r.k1, fundingNetE6: [r.fund0, r.fund1] };
    ck.ok(r.seen.size >= Math.max(2, Math.floor(samples / 4)), `${sym}: lastOracleSlot advanced ${r.seen.size - 1} times in ${samples} samples over ${seconds} s (${r.marks.size} distinct marks), largest age seen ${r.maxAge} slots; K indices ${r.k0 !== r.k1 ? "moved" : "did not move"}, net funding ${r.fund0} -> ${r.fund1}`);
    ck.ok(r.maxAge < 150n, `${sym}: the mark was never older than ${r.maxAge} slots (limit used here: 150 = 60 s)`);
  }
  ck.ok(consBad === 0, `conservation ${consOk} of ${samples} samples`);
  fs.writeFileSync(`${OUT}/watch-${label}.json`, j(out));
}

async function f3(label: string) {
  const code = await codeLine(), e = mkOf("BTC"), feed = new PublicKey(mani.pythOracle.markets.BTC.priceFeedAccount), feedId = Buffer.from(String(mani.pythOracle.markets.BTC.feedId).replace(/^0x/, ""), "hex");
  const isNew = code.oracle_adapter.includes("2e5f160"), out: any = { label, code, cases: {} };
  for (const age of [60n, 9_000n, 9_001n, 1_000_000n]) {
    const kp = Keypair.generate();
    const r = await simulate(conn, O, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(312), space: 312, programId: ADP }),
      adapterInit(ADP, { cfg: kp.publicKey, admin: O, percolator: P, market: new PublicKey(e.market), feed, feedType: FEED_TYPE.PYTH_V2, maxFeedAge: age, maxConfBps: 50n, fundingBpsPerStep: 1n, feedId, cfgSigns: true })]);
    out.cases[age.toString()] = { ok: r.ok, name: r.name };
    const want = age <= 9_000n || !isNew;
    ck.ok(r.ok === want && (want || r.code === 103), `InitAdapter(maxFeedAge ${age}) on a fresh 312 B cfg, SIMULATED under ${code.oracle_adapter}: ${r.ok ? "accepted" : r.name} (expected ${want ? "accepted" : "103 invalidParams"})`);
  }
  fs.writeFileSync(`${OUT}/f3-${label}.json`, j(out));
}

/** trade fees for the reward pot (tradeFee -> the market's rewardAccrued): two NEW single-leg portfolios of the funder,
 *  bilateral Trade OPEN then CLOSE of ~$5,000 at the mark, repeated until the pot reaches `targetUsd`; then the
 *  collateral is withdrawn. The market's open interest is back where it was after every round. */
async function fees(sym: string, targetUsd: number) {
  await codeLine();
  const e = mkOf(sym), mk = new PublicKey(e.market), cfgK = new PublicKey(e.rewardCfg), V: VaultAccounts = { dex: DEX, mint: MINT, vault: VAULT }, fTok = getAssociatedTokenAddressSync(MINT, O);
  const target = BigInt(Math.round(targetUsd * 1e6)), pot = async () => (parseRewardCfg((await acct(conn, cfgK))!)).rolloverQuote + parseMarket((await acct(conn, mk))!).rewardAccrued;
  const p0 = await pot(); if (p0 >= target) { say(`  ${sym}: pot $${U(p0)} already >= $${U(target)}`); return; }
  const rent = await conn.getMinimumBalanceForRentExemption(PORTFOLIO_SIZE), L = Keypair.generate(), S = Keypair.generate(), dep = 400_000_000n, sigs: string[] = [];
  for (const kp of [L, S]) sigs.push(await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: rent, space: PORTFOLIO_SIZE, programId: P }), initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: O }), depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount: dep })], [kp], 400_000));
  const m0 = parseMarket((await acct(conn, mk))!), qty = (5_000_000_000n * 1_000_000n) / m0.markPrice;
  let rounds = 0;
  for (; rounds < 12 && (await pot()) < target; rounds++) {
    const b = await pot();
    const t = (mode: number) => trade(P, { dex: DEX, market: mk, longPortfolio: L.publicKey, longOwner: O, shortPortfolio: S.publicKey, shortOwner: O, mode, qty });
    sigs.push(await sendTx(conn, funder, [t(TRADE_MODE.OPEN)], [], 600_000));
    sigs.push(await sendTx(conn, funder, [t(TRADE_MODE.CLOSE)], [], 600_000));
    say(`  ${sym}: round ${rounds + 1}: OPEN + CLOSE of ${qty} units (~$5,000) -> pot $${U(b)} -> $${U(await pot())}`);
  }
  const m1 = parseMarket((await acct(conn, mk))!);
  ck.ok(m1.oiLong === m0.oiLong && m1.oiShort === m0.oiShort, `${sym}: open interest back at ${m1.oiLong} / ${m1.oiShort} after ${rounds} OPEN + CLOSE rounds (tradeFee ${m0.tradeFeeBps} bps)`);
  let back = 0n;
  for (const kp of [L, S]) { const pf = parsePortfolio((await acct(conn, kp.publicKey))!); if (pf.capital > 0n) { sigs.push(await sendTx(conn, funder, [withdrawCollateral(P, V, { portfolio: kp.publicKey, owner: O, destToken: fTok, amount: pf.capital })], [], 400_000)); back += pf.capital; } }
  const p1 = await pot();
  ck.ok(p1 >= target, `${sym}: reward pot $${U(p0)} -> $${U(p1)} from trade fees; $${U(2n * dep)} deposited, $${U(back)} withdrawn (the difference is the fees); ${sigs.length} transactions, last ${sigs[sigs.length - 1]}`);
  await cons(`${sym} fee trades`);
}

const rf = (sym: string) => `${OUT}/reward-${sym}.json`;
const readR = (sym: string): any => (fs.existsSync(rf(sym)) ? JSON.parse(fs.readFileSync(rf(sym), "utf8")) : { epochs: [] });
const writeR = (sym: string, r: any) => fs.writeFileSync(rf(sym), j(r));

/** ONE transaction, as the production bidder sends it: [create EpochState, StartEpoch, wrap, create BidReceipt, SubmitBid]
 *  (the mirror's epochs are 32 slots long: a bid in a second transaction after a program switch would be too late) */
async function rewardOpen(sym: string) {
  const code = await codeLine(), e = mkOf(sym), cfgK = new PublicKey(e.rewardCfg), mk = new PublicKey(e.market);
  const c = parseRewardCfg((await acct(conn, cfgK))!), m = parseMarket((await acct(conn, mk))!), pot = c.rolloverQuote + m.rewardAccrued;
  if (c.activeQuote > 0n) throw new Error(`${sym}: an epoch is open`);
  if (pot < c.minBatchQuote) throw new Error(`${sym}: pot $${U(pot)} < minBatch $${U(c.minBatchQuote)}`);
  if (!c.targetMint.equals(NATIVE_MINT)) throw new Error(`${sym}: the target mint is not wSOL`);
  const predicted = rewardVirtBids(pot, c.reserveRateE6), amount = predicted > 10_000n ? predicted : 10_000n;   // B >= B_virt: a healthy epoch
  const ep = Keypair.generate(), rc = Keypair.generate(), ata = getAssociatedTokenAddressSync(NATIVE_MINT, O);
  const ixs: TransactionInstruction[] = [
    SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: ep.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(EPOCH_SIZE), space: EPOCH_SIZE, programId: RM }),
    rewardStartEpoch(RM, { cfg: cfgK, epochAcc: ep.publicKey, dex: DEX, market: mk, quoteMint: c.quoteMint, dexVault: VAULT, quoteVault: c.quoteVault, percolator: P }),
    createAssociatedTokenAccountIdempotentInstruction(O, ata, O, NATIVE_MINT), SystemProgram.transfer({ fromPubkey: O, toPubkey: ata, lamports: Number(amount) }), createSyncNativeInstruction(ata),
    SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rc.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(BIDDER_SIZE), space: BIDDER_SIZE, programId: RM }),
    rewardSubmitBid(RM, { cfg: cfgK, epochAcc: ep.publicKey, bidReceipt: rc.publicKey, bidder: O, bidderTargetTok: ata, targetEscrow: c.targetEscrow, targetMint: c.targetMint, amount }),
  ];
  const sig = await sendTx(conn, funder, ixs, [ep, rc], 600_000);
  const es = parseEpochState((await acct(conn, ep.publicKey))!), c1 = parseRewardCfg((await acct(conn, cfgK))!), m1 = parseMarket((await acct(conn, mk))!), b = parseBidReceipt((await acct(conn, rc.publicKey))!);
  ck.ok(es.quotePot >= pot && es.virtBids === rewardVirtBids(es.quotePot, c.reserveRateE6) && !rewardVirtBidsRejected(es.quotePot, c.reserveRateE6), `${sym} StartEpoch #${es.epochId} under reward_module ${code.reward_module}: pot $${U(es.quotePot)} (read before: $${U(pot)}), virtBids ${es.virtBids} == ceil(Q * ${c.reserveRateE6} / 1e6) (client), slots ${es.startSlot}..${es.endSlot} [${sig}]`);
  ck.ok(c1.activeQuote === es.quotePot && c1.rolloverQuote === 0n && m1.rewardAccrued < c.minBatchQuote, `${sym}: cfg.activeQuote $${U(c1.activeQuote)}, rollover 0, the market's rewardAccrued pulled by core op 21 (now ${m1.rewardAccrued})`);
  ck.ok(es.totalBids === amount && b.amount === amount, `${sym} SubmitBid in the same transaction: ${amount} wSOL atoms, totalBids ${es.totalBids}, receipt ${rc.publicKey.toBase58()}`);
  await cons(`${sym} StartEpoch + SubmitBid`);
  const r = readR(sym); r.epochs.push({ epoch: ep.publicKey.toBase58(), epochId: es.epochId, startedUnder: code.reward_module, bidUnder: code.reward_module, startSig: sig, bidSig: sig, receipt: rc.publicKey.toBase58(), bid: amount, quotePot: es.quotePot, virtBids: es.virtBids, rateAtStart: c.reserveRateE6, startSlot: es.startSlot, endSlot: es.endSlot }); writeR(sym, r);
}

async function rewardSettle(sym: string) {
  const code = await codeLine(), e = mkOf(sym), cfgK = new PublicKey(e.rewardCfg), r = readR(sym), cur = r.epochs[r.epochs.length - 1];
  if (!cur || cur.settleSig) throw new Error(`${sym}: no open epoch of ours on file`);
  const ep = new PublicKey(cur.epoch), rc = new PublicKey(cur.receipt);
  let es = parseEpochState((await acct(conn, ep))!);
  for (;;) { const s = BigInt(await conn.getSlot("confirmed")); if (s > es.endSlot) break; say(`  ${sym}: slot ${s}, the epoch ends at ${es.endSlot}`); await sleep(Math.min(20_000, Number(es.endSlot - s + 2n) * 400)); }
  const c = parseRewardCfg((await acct(conn, cfgK))!), fTok = getAssociatedTokenAddressSync(MINT, O);
  const tokBal = async (k: PublicKey) => BigInt((await conn.getTokenAccountBalance(k, "confirmed")).value.amount);
  const esc0 = await tokBal(c.targetEscrow), sink0 = c.burnMode === 1 ? await tokBal(c.burnSinkTok) : 0n;
  const sigS = await sendTx(conn, funder, [rewardSettleEpoch(RM, { cfg: cfgK, epochAcc: ep, targetEscrow: c.targetEscrow, targetMint: c.targetMint, burnSink: c.burnSinkTok, burnMode: c.burnMode as 0 | 1 })], [], 400_000);
  es = parseEpochState((await acct(conn, ep))!);
  if (c.burnMode === 1) {
    const esc1 = await tokBal(c.targetEscrow), sink1 = await tokBal(c.burnSinkTok), cB = parseRewardCfg((await acct(conn, cfgK))!);
    ck.ok(esc0 - esc1 === es.totalBids && sink1 - sink0 === es.totalBids && cB.totalTargetBurned === c.totalTargetBurned + es.totalBids, `${sym} burn path (burnMode 1) under reward_module ${code.reward_module}: the escrow ${esc0} -> ${esc1}, the dead sink ${c.burnSinkTok.toBase58().slice(0, 8)}… +${sink1 - sink0} wSOL atoms == totalBids ${es.totalBids}; cfg.totalTargetBurned ${c.totalTargetBurned} -> ${cB.totalTargetBurned}`);
  }
  const c1 = parseRewardCfg((await acct(conn, cfgK))!), paid = rewardQuotePaid(es.quotePot, es.totalBids, es.virtBids), next = rewardNextReserveRate(c.reserveRateE6, es.quotePot, es.totalBids, es.virtBids, "v2");
  ck.ok(es.settled && es.quotePaid === paid && c1.activeQuote === 0n && c1.rolloverQuote === c.rolloverQuote + es.quotePot - paid, `${sym} SettleEpoch #${es.epochId} under reward_module ${code.reward_module} (started under ${cur.startedUnder}, bid under ${cur.bidUnder}): quotePaid $${U(es.quotePaid)} == floor(Q*B/(B+Bvirt)) (client) of the $${U(es.quotePot)} pot, rollover $${U(c1.rolloverQuote)} [${sigS}]`);
  ck.ok(c1.reserveRateE6 === next, `${sym}: reserve rate ${c.reserveRateE6} -> ${c1.reserveRateE6} (client's nextReserveRate: ${next})`);
  const b0 = parseBidReceipt((await acct(conn, rc))!) as any, t0 = BigInt((await conn.getTokenAccountBalance(fTok, "confirmed")).value.amount), pay = rewardPayout(es.quotePot, b0.amount, es.totalBids, es.virtBids);
  const sigC = await sendTx(conn, funder, [rewardClaimQuote(RM, { cfg: cfgK, epochAcc: ep, bidReceipt: rc, bidder: O, quoteVault: c.quoteVault, bidderQuoteTok: fTok, quoteMint: c.quoteMint })], [], 400_000);
  const t1 = BigInt((await conn.getTokenAccountBalance(fTok, "confirmed")).value.amount);
  ck.ok(t1 - t0 === pay, `${sym} ClaimQuote under reward_module ${code.reward_module}: paid $${U(t1 - t0)} == floor(Q*b/(B+Bvirt)) (client: $${U(pay)}) [${sigC}]`);
  await cons(`${sym} SettleEpoch + ClaimQuote`);
  cur.settledUnder = code.reward_module; cur.settleSig = sigS; cur.claimSig = sigC; cur.quotePaid = es.quotePaid; cur.claimed = t1 - t0; cur.rateAfter = c1.reserveRateE6; writeR(sym, r);
}

(async () => {
  await assertDevnet(conn);
  say(`[${PHASE} ${A1 ?? ""} ${A2 ?? ""}] mirror ${MANI.replace(/^.*lean-devnet/, "lean-devnet")}`);
  if (PHASE === "state") await state(A1 ?? "now");
  else if (PHASE === "watch") await watch(A1 ?? "now", Number(A2 ?? "120"));
  else if (PHASE === "f3") await f3(A1 ?? "now");
  else if (PHASE === "fees") await fees(A1!, Number(A2 ?? "1.2"));
  else if (PHASE === "reward-open") await rewardOpen(A1!);
  else if (PHASE === "reward-settle") await rewardSettle(A1!);
  else throw new Error("phase: state <label> | watch <label> <seconds> | f3 <label> | fees <sym> <usd> | reward-open <sym> | reward-settle <sym>");
  say(`${PHASE}: ${ck.pass} ok, ${ck.fails.length} failed`);
  if (ck.fails.length) process.exit(1);
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e))); process.exit(1); });
