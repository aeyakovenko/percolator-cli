/**
 * DEVNET ONLY. A DEX of its own on the rehearsal's programs, whose prices this script signs, to see what the real feeds do
 * not show on demand: a keeper that comes late to a position at risk (X) and to a broke one (Y), and then the end of both
 * markets, until every token is back. Before that, what the PropAMM asks while the mark lags behind the real price: its real
 * prices are Pyth's, from adapters of a second DEX, whose markets have the same numbers. It uses the keeper's own steps. Environment: RPC_URL, PAYER_KEY; argument: programs.json.
 */
import { createAssociatedTokenAccountIdempotentInstruction, createInitializeMint2Instruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import assert from "node:assert/strict";
import * as fs from "fs";
import { assertCluster } from "../../src/lean/cluster.js";
import { errText, maskSecrets } from "../../src/lean/mask.js";
import { attempt, caughtUp, readAll, type Seen } from "../../src/next/chain.js";
import * as adapter from "../../src/next/adapter.js";
import * as core from "../../src/next/core.js";
import { feedAccount, feedsOf, type Feed } from "../../src/next/feed.js";
import { towards } from "../../src/next/positions.js";
import { initPropAmm } from "../../src/next/prop-amm.js";
import * as rec from "../../src/next/records.js";
import { tending } from "../../src/next/tend.js";
import { TOKEN_PROGRAM, call, read as reads, signs, u64, u8, write } from "../../src/next/wire.js";

const USD = 1_000_000n, COIN = 1_000_000n, SPREAD = 4n, STALE = 50n, FILL = 300_000n, STEP = 75n, POT = 100n * USD;
const programs = JSON.parse(fs.readFileSync(process.argv[2], "utf8")) as Record<string, string>;
const conn = new Connection(process.env.RPC_URL!, "confirmed");
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(process.env.PAYER_KEY!, "utf8")))), me = payer.publicKey;
const log = (l: string) => console.log(`${new Date().toISOString()} ${maskSecrets(l)}`);
const P = new PublicKey(programs.core), AMM = new PublicKey(programs.propAmm), ORACLE = new PublicKey(programs.oracleAdapter);
const FEEDS = { X: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", Y: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace" };
const K = Object.fromEntries(["mint", "dex", "X", "Y", "context", "makerOwner", "trader", "maker", "taker", "risky", "broke", "stays", "thin", "borrower", "dex2", "X2", "Y2", "adapterX", "adapterY"].map((n) => [n, Keypair.generate()]));
const d: core.DexKeys = { program: P, dex: K.dex.publicKey, mint: K.mint.publicKey, vault: core.vaultOf(P, K.dex.publicKey) };
const tokens = getAssociatedTokenAddressSync(d.mint, me), ALL = 10_000n * USD;
const keys = ["X", "Y", "maker", "taker", "risky", "broke", "stays", "thin", "borrower"].map((n) => K[n].publicKey);

let ours = 0;
async function send(what: string, steps: TransactionInstruction[], signers: Keypair[] = []) {
  const o = await attempt(conn, payer, steps, { live: true, signers, minContextSlot: ours });
  if (o.kind === "sent") ours = Math.max(ours, o.slot);
  if (!what.startsWith("price")) log(`${what}: ${o.kind === "sent" ? o.signature : o.kind === "refused" ? `REFUSED ${o.text}` : o.kind}`);
  return o;
}
async function must(what: string, steps: TransactionInstruction[], signers: Keypair[] = []) {
  const o = await send(what, steps, signers);
  if (o.kind !== "sent") throw new Error(`${what} was refused`);
}
const read = () => caughtUp(() => readAll(conn, P, keys, ours || undefined));
const empty = async (k: Keypair, space: number, programId: PublicKey) => SystemProgram.createAccount({
  fromPubkey: me, newAccountPubkey: k.publicKey, space, programId, lamports: await conn.getMinimumBalanceForRentExemption(space) });
const place = (seen: Seen, k: Keypair) => seen.portfolios.find((p) => p.key.equals(k.publicKey))!;
const marketIn = (seen: Seen, k: Keypair) => seen.markets.get(k.publicKey.toBase58())!;
const price = (k: Keypair, p: bigint) => call(P, [write(k.publicKey), signs(reads(me))], u8(4), u64(p));

/** Largest steps to a target, in all markets, and nobody else does anything. */
async function pricesTo(targets: Map<Keypair, bigint>) {
  for (;;) {
    const seen = await read(), steps: TransactionInstruction[] = [];
    for (const k of [K.X, K.Y]) {
      const m = marketIn(seen, k), target = targets.get(k) ?? m.markPrice, most = (m.markPrice * STEP) / 10_000n;
      if (m.status !== 0 || (m.markPrice === target && steps.length === 0 && !targets.has(k))) continue;
      const next = target < m.markPrice - most ? m.markPrice - most : target > m.markPrice + most ? m.markPrice + most : target;
      steps.push(price(k, next));
    }
    if ([...targets].every(([k, t]) => marketIn(seen, k).markPrice === t || marketIn(seen, k).status !== 0)) return;
    await send("price", steps); // in the slot after the last one only half a step is allowed: then it is tried again
    await new Promise((r) => setTimeout(r, 900));
  }
}
let feeds: Feed[] = [];
const pyth = feedsOf({ conn, payer, oracle: ORACLE, live: true, send: (what, steps) => send(what, steps), log });
/** Shows the PropAMM the real prices; tried again while the feeds are being written. */
async function shown(...markets: PublicKey[]): Promise<TransactionInstruction[]> {
  for (let n = 0; n < 10; n++) {
    const steps = await pyth.show(feeds, markets, { program: AMM, context: K.context.publicKey, maxAge: 15n });
    if (steps) return steps;
  }
  throw new Error("there is no real price");
}
const inCoins = (dollars: bigint, price: bigint) => (dollars * USD * COIN) / price;
async function order(who: Keypair, market: Keypair, takerBuys: boolean, real: TransactionInstruction[], limitBps = 250n) {
  const seen = await read(), t = place(seen, who), m = place(seen, K.maker), x = marketIn(seen, market), off = (x.markPrice * limitBps) / 10_000n;
  return { mark: x.markPrice, steps: [...real, core.refresh(d, t.key, t.value), core.refresh(d, m.key, m.value),
    core.tradeWithMatcher(d, { takerKey: t.key, taker: t.value, makerKey: m.key, maker: m.value, matcherProgram: AMM, orders: [
      { market: market.publicKey, marketId: x.marketId, takerBuys, maxQty: 100n, limit: takerBuys ? x.markPrice + off : x.markPrice - off }] })] };
}
async function position(who: Keypair, market: Keypair, wanted: bigint) {
  for (let n = 0; n < 20; n++) {
    const seen = await read(), t = place(seen, who), m = place(seen, K.maker);
    const orders = towards(t.value, seen.markets, new Map([[market.publicKey.toBase58(), wanted]]), FILL, 100n);
    if (orders.length === 0) return;
    await must("trade", [...await shown(market.publicKey), core.refresh(d, t.key, t.value), core.refresh(d, m.key, m.value),
      core.tradeWithMatcher(d, { takerKey: t.key, taker: t.value, makerKey: m.key, maker: m.value, matcherProgram: AMM, orders })], [K.trader]);
  }
  throw new Error("the position was not reached");
}
/** A keeper without any money: in one transaction it borrows, takes a position over, sells it and pays the loan back. */
async function withBorrowedMoney() {
  const LOAN = 200n * USD, real = await shown(K.X.publicKey), before = await read();
  const [thin, empty, maker] = [K.thin, K.borrower, K.maker].map((k) => place(before, k)), m = marketIn(before, K.X);
  assert.equal(empty.value.capital, 0n);
  const x = { market: K.X.publicKey, marketId: m.marketId }, holds = { ...empty.value, legs: [{ ...thin.value.legs[0], ...x }] };
  const contracts = thin.value.legs[0].rawBasis / 10n; // less than what may be taken, so exactly this is sold
  const had = BigInt((await conn.getTokenAccountBalance(tokens, "confirmed")).value.amount);
  await must("borrow, take over, sell and pay back", [...real, core.depositCollateral(d, empty.key, me, tokens, LOAN),
    core.refresh(d, thin.key, thin.value), core.takeover(d, { market: x.market, loserKey: thin.key, loser: thin.value, takerKey: empty.key, taker: empty.value, contracts }),
    core.refresh(d, maker.key, maker.value),
    core.tradeWithMatcher(d, { takerKey: empty.key, taker: holds, makerKey: maker.key, maker: maker.value, matcherProgram: AMM,
      orders: [{ ...x, takerBuys: false, maxQty: contracts, limit: (m.markPrice * 9_750n) / 10_000n, onlyReduce: true }] }),
    core.withdrawCollateral(d, empty.key, empty.value, tokens, LOAN)]);
  const seen = await read(), left = place(seen, K.borrower).value, now = BigInt((await conn.getTokenAccountBalance(tokens, "confirmed")).value.amount);
  assert.equal(now, had, "the loan is paid back");
  assert.ok(left.capital > 0n && left.legs.every((l) => l.side === 0), "it keeps the fee and no position");
  log(`earned with borrowed money: ${left.capital}; the loser's position went from ${thin.value.legs[0].rawBasis} to ${place(seen, K.thin).value.legs[0]?.rawBasis ?? 0n}`);
}
const pots = (m: rec.Market) => `buffer ${m.buffer}, insurance ${m.insurance}, lent ${m.insFronted}`;

async function main() {
  await assertCluster(conn, "devnet");
  await must("token", [await empty(K.mint, 82, TOKEN_PROGRAM), createInitializeMint2Instruction(d.mint, 6, me, null),
    createAssociatedTokenAccountIdempotentInstruction(me, tokens, me, d.mint), createMintToInstruction(d.mint, tokens, me, ALL)], [K.mint]);
  await must("dex", [await empty(K.dex, rec.DEX_SIZE, P), core.initDex(d, me, false)], [K.dex]);
  const terms: core.Terms = { imBps: 1_000n, mmBps: 500n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: STEP, maxOi: 10n ** 12n, maxStaleness: 200n,
    minMm: USD, maxFrontBps: 5_000n, fundingCfg: core.fundingCfg(5, 18_000), rewardRecipient: me, insuranceAuth: me, bufferAuth: me, rentTo: me };
  for (const k of [K.X, K.Y]) await must("market", [await empty(k, rec.MARKET_SIZE, P), core.createMarket(d, k.publicKey, me, terms),
    core.depositInsurance(d, k.publicKey, me, tokens, POT), core.depositBuffer(d, k.publicKey, me, tokens, POT)], [k]);
  await new Promise((r) => setTimeout(r, 1_000));
  const d2: core.DexKeys = { ...d, dex: K.dex2.publicKey, vault: core.vaultOf(P, K.dex2.publicKey) };
  await must("dex 2", [await empty(K.dex2, rec.DEX_SIZE, P), core.initDex(d2, me, false)], [K.dex2]);
  for (const n of ["X", "Y"] as const) {
    const [market, at] = [K[`${n}2`], K[`adapter${n}`]], feedId = Buffer.from(FEEDS[n], "hex");
    await must("adapter", [await empty(market, rec.MARKET_SIZE, P), await empty(at, rec.ADAPTER_SIZE, ORACLE),
      core.createMarket(d2, market.publicKey, adapter.authorityOf(ORACLE, at.publicKey), terms),
      adapter.initPyth(ORACLE, P, { adapter: at.publicKey, market: market.publicKey, feed: feedAccount(feedId), feedId, maxFeedAge: 60n, maxConfBps: 100n })], [market, at]);
  }
  const plans = (["X", "Y"] as const).map((n) => ({ symbol: { X: "BTC", Y: "ETH" }[n], market: K[`${n}2`].publicKey.toBase58(), adapter: K[`adapter${n}`].publicKey.toBase58(), feedId: FEEDS[n] }));
  await new Promise((r) => setTimeout(r, 1_000));
  feeds = (await pyth.open(plans)).map((f, i) => ({ ...f, market: [K.X, K.Y][i].publicKey }));
  await Promise.all(feeds.map((f) => f.source.read(Date.now())));
  const [btc, eth] = feeds.map((f) => f.source.latest()!.priceE6);
  await must("first prices", [price(K.X, btc), price(K.Y, eth)]);
  await must("AMM", [await empty(K.context, rec.PROP_AMM_SIZE, AMM), initPropAmm(AMM, K.context.publicKey, K.makerOwner.publicKey,
    { paused: false, halfSpreadBps: SPREAD, impactBps: 2n, maxFillQty: FILL, maxAge: 15n, maxConfBps: 100n, staleCentiBps: STALE }, ORACLE,
      [1n, 2n].map((id, i) => ({ id, adapter: [K.adapterX, K.adapterY][i].publicKey })))], [K.context, K.makerOwner]);
  const owners = { maker: K.makerOwner, taker: payer, risky: K.trader, broke: K.trader, stays: K.trader, thin: K.trader, borrower: payer };
  const money = { maker: 3_000n, taker: 2_000n, risky: 100n, broke: 100n, stays: 100n, thin: 100n, borrower: 0n };
  for (const [n, owner] of Object.entries(owners)) await must(`portfolio ${n}`, [await empty(K[n], rec.PORTFOLIO_SIZE, P), core.initPortfolio(d, K[n].publicKey, owner.publicKey),
    ...(n === "maker" ? [core.setMatcher(P, K.maker.publicKey, owner.publicKey, K.context.publicKey)] : []),
    ...(money[n as keyof typeof money] > 0n ? [core.depositCollateral(d, K[n].publicKey, me, tokens, money[n as keyof typeof money] * USD)] : [])], [K[n], owner]);

  log("== the mark lags behind the real price");
  const refused = async (what: string, steps: TransactionInstruction[]) =>
    assert.equal((await send(what, steps, [K.trader])).kind, "refused", `${what} has to be refused`);
  await refused("without a real price", (await order(K.stays, K.X, true, [])).steps);
  await refused("with the price of the other market", (await order(K.stays, K.X, true, await shown(K.Y.publicKey))).steps);
  await position(K.stays, K.X, inCoins(100n, btc));
  await pricesTo(new Map([[K.X, (btc * 99n) / 100n]]));
  for (const takerBuys of [true, false]) {
    const o = await order(K.stays, K.X, takerBuys, await shown(K.X.publicKey));
    await must(takerBuys ? "buys" : "sells", o.steps, [K.trader]);
    const context = (await conn.getAccountInfo(K.context.publicKey, "confirmed"))!.data;
    const paid = context.readBigUInt64LE(16), real = context.readBigUInt64LE(584);
    log(`mark ${o.mark}, real ${real}, ${takerBuys ? "bought" : "sold"} at ${paid}`);
    // the age is that of the trade's own slot, so only its limits are known here: 0 to 15 seconds
    const off = takerBuys ? paid - real : o.mark - paid, at = (age: bigint) => (o.mark * (100n * SPREAD + STALE * age)) / 1_000_000n;
    assert.ok(off >= at(0n) && off <= at(15n), `${off} is not a spread of a price 0 to 15 seconds old`);
  }
  await new Promise((r) => setTimeout(r, 60_000));
  await refused("with a real price that is too old", (await order(K.stays, K.X, true, [])).steps);
  await pricesTo(new Map([[K.X, (btc * 97n) / 100n]]));
  await refused("a buy while the real price is outside the band", (await order(K.stays, K.X, true, await shown(K.X.publicKey))).steps);
  await must("a sale there", (await order(K.stays, K.X, false, await shown(K.X.publicKey))).steps, [K.trader]);
  await pricesTo(new Map([[K.X, btc]]));

  await position(K.risky, K.X, inCoins(900n, btc));
  await position(K.broke, K.Y, inCoins(900n, eth));
  await position(K.thin, K.X, inCoins(900n, btc));

  log("== X falls 7%, Y falls 13%, and no keeper comes");
  await pricesTo(new Map([[K.X, (btc * 93n) / 100n], [K.Y, (eth * 87n) / 100n]]));
  await withBorrowedMoney();
  const tend = tending({ conn, d, live: true, self: me, takers: new Set([K.taker.publicKey.toBase58()]), ours: new Set([K.X, K.Y].map((k) => k.publicKey.toBase58())), maker: K.maker.publicKey, show: (m) => shown(m), send, log });
  for (let n = 0; n < 4; n++) {
    await tend.takeOver(await tend.visitAll(await read(), read));
    await tend.sellOff(await read());
  }
  let seen = await read();
  for (const [n, k] of [["X", K.X], ["Y", K.Y]] as const) log(`${n}: status ${marketIn(seen, k).status}, ${pots(marketIn(seen, k))}`);
  for (const n of Object.keys(owners)) {
    const p = place(seen, K[n]).value;
    log(`${n}: money ${p.capital + p.totalLockedMm}, positions ${p.legs.map((l) => `${seen.markets.get(l.market.toBase58())!.marketId}/${l.side}/${l.rawBasis}`).join(" ") || "none"}`);
  }
  assert.equal(marketIn(seen, K.X).buffer, POT, "a position at risk that is taken over costs the buffer nothing");
  assert.ok(marketIn(seen, K.Y).buffer < POT, "a broke one costs some");
  assert.equal(place(seen, K.broke).value.legs.filter((l) => l.side !== 0).length, 0);

  log("== no price comes any more: both markets end, and everything goes home");
  for (const k of [K.X, K.Y]) for (let n = 0; ; n++) {
    if (marketIn(await read(), k).status !== 0) break;
    const o = await send("wind down", [core.startWindDown(P, k.publicKey)]);
    if (o.kind === "sent") break;
    assert.ok(n < 40, "it never got old");
    await new Promise((r) => setTimeout(r, 5_000));
  }
  await tend.visitAll(await read(), read);
  seen = await read();
  for (const p of seen.portfolios) for (const l of p.value.legs) if (l.side !== 0) await must("clear", [core.clearPosition(P, l.market, p.key)]);
  await tend.visitAll(await read(), read);
  for (const k of [K.X, K.Y]) await must("resolve", [core.resolveMarket(P, k.publicKey)]);
  seen = await read();
  for (const p of seen.portfolios) for (const l of p.value.legs) await must("claim", [core.claimResolved(P, l.market, p.key, l.place)]);
  seen = await read();
  for (const [n, owner] of Object.entries(owners)) {
    const p = place(seen, K[n]);
    await must(`${n} leaves with ${p.value.capital}`, [...(p.value.capital > 0n ? [core.withdrawCollateral(d, p.key, p.value, tokens, p.value.capital)] : []),
      core.closePortfolio(P, p.key, owner.publicKey)], [owner]);
  }
  for (const k of [K.X, K.Y]) {
    const m = marketIn(await read(), k), pay = { insurance: core.withdrawInsurance, buffer: core.withdrawBuffer, rewardAccrued: core.claimReward };
    await must(`market closes (${pots(m)}, fees ${m.rewardAccrued})`, [...Object.entries(pay).flatMap(([pot, f]) => {
      const amount = m[pot as keyof typeof pay];
      return amount > 0n ? [f(d, k.publicKey, me, tokens, amount)] : [];
    }), core.closeMarket(P, k.publicKey, me)]);
  }
  const [mine, vault] = await Promise.all([tokens, d.vault].map((a) => conn.getTokenAccountBalance(a, "confirmed")));
  log(`the vault has ${vault.value.amount}, we have ${mine.value.amount} of ${ALL}`);
  assert.deepEqual([vault.value.amount, mine.value.amount], ["0", String(ALL)]);
  log("DONE: every token is back");
}
main().then(() => process.exit(0)).catch((e) => { log(`FAILED: ${errText(e)}`); process.exit(1); });
