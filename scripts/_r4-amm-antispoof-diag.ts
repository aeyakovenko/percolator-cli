/** READ-ONLY diagnostic for the OracleAmm (b8208ca) anti-spoof check — works on mainnet and devnet, SENDS NOTHING
 *  (getMultipleAccounts + simulateTransaction of the permissionless 0-signer OracleAmmQuote only).
 *
 *  For each market, N times: read ctx + LP + market + feed in ONE call (context slot = readSlot), simulate direct
 *  OracleAmmQuote calls claiming BUY/SELL x qty 1 / maxFill / 1000 x maxFill and decode the ctx the simulation returns.
 *  The simulated state write stores the program's own Clock slot in `lastQuoteSlot`, so the slot the simulation REALLY
 *  ran at is read back from the result instead of being guessed. The toxic-flow / vol EWMAs it wrote are then compared
 *  with the client replica evaluated at exactly that slot:
 *     flow' = decay(flow, simSlot - lastQuoteSlot) +/- (|LP inventory now - lastAmmInv|) * 1e6 / maxInv   (authenticated delta)
 *  => any dependence on the CLAIMED side / size would show up as a difference between the 6 claims or vs the replica.
 *  Env: SOLANA_RPC_URL, LEAN_MANIFEST; argv: [rounds=5] */
import { errText, maskSecrets } from "../src/lean/mask.js";
import { PublicKey, Transaction } from "@solana/web3.js";
import * as fs from "fs";
import { TRADE_MODE, SIDE, parseOracleAmmCtx, parsePortfolio, parseMarket, oracleAmmQuote, oracleAmmQuoteIx, oracleAmmSlotFor, readOracleFeed } from "../src/lean/index.js";
import { makeConn, readManifest, loadKp, HOME, sleep, detectOracleAmmRev } from "./_r4-eth-lib.js";

const conn = makeConn(process.env.SOLANA_RPC_URL!);
const m = readManifest(process.env.LEAN_MANIFEST ?? "lean-mainnet-r4.json");
const payer = loadKp(`${HOME}/.config/solana/id.json`).publicKey;   // fee payer of the SIMULATION only (never signs, nothing is sent)
const CTX = new PublicKey(m.ammVault.ctx), AMM = new PublicKey(m.ammVault.matcherProgram), LP = new PublicKey(m.ammVault.lpPortfolio);
const ROUNDS = Number(process.argv[2] ?? 5);
void fs;
(async () => {
  let checks = 0, bad = 0;
  const det = await detectOracleAmmRev(conn, AMM);
  console.log(`matcher ${AMM.toBase58()} code = ${det.rev ?? "UNKNOWN " + det.sha256} (the replica follows it)`);
  const lags: number[] = [];
  for (const s of ["BTC", "ETH"]) {
    const MKT = new PublicKey(m.markets[s].market), FEED = new PublicKey(m.markets[s].ammFeed.account);
    for (let round = 0; round < ROUNDS; round++) {
      const r = await conn.getMultipleAccountsInfoAndContext([CTX, LP, MKT, FEED], "confirmed");
      const ctx = parseOracleAmmCtx(Buffer.from(r.value[0]!.data)), lp = parsePortfolio(Buffer.from(r.value[1]!.data)), mk = parseMarket(Buffer.from(r.value[2]!.data));
      const slot = oracleAmmSlotFor(ctx, mk.marketId)!;
      const readSlot = BigInt(r.context.slot);
      let feed; try { feed = readOracleFeed(slot.feedType, Buffer.from(r.value[3]!.data), slot.maxFeedAge, { slot: readSlot }); } catch (e) { console.log(`  ${s}: feed not usable (${errText(e).slice(0, 60)}) — skipping round`); await sleep(1500); continue; }
      const leg = lp.legs.find((l) => l.marketId === mk.marketId);
      const inv = leg ? (leg.side === SIDE.LONG ? leg.rawBasis : -leg.rawBasis) : 0n, last = slot.lastAmmSide === SIDE.LONG ? slot.lastAmmInv : slot.lastAmmSide === SIDE.SHORT ? -slot.lastAmmInv : 0n;
      const results: string[] = []; const flows = new Set<string>();
      for (const buy of [true, false]) for (const qty of [1n, slot.maxFillQty, slot.maxFillQty * 1000n]) {
        const ixn = oracleAmmQuoteIx(AMM, { ctx: CTX, feed: FEED, lpPortfolio: LP, seq: 9n, offer: { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: mk.marketId, maxQty: qty, markPrice: mk.markPrice, maxMoveBps: mk.maxMoveBps } });
        const sim = await conn.simulateTransaction(new Transaction({ feePayer: payer, recentBlockhash: (await conn.getLatestBlockhash("confirmed")).blockhash }).add(ixn), undefined, [CTX]);
        if (sim.value.err) { results.push(`${buy ? "BUY" : "SELL"} ${qty}: err ${JSON.stringify(sim.value.err).slice(0, 50)}`); continue; }
        const after = oracleAmmSlotFor(parseOracleAmmCtx(Buffer.from(sim.value.accounts![0]!.data[0], "base64")), mk.marketId)!;
        const wrote = after.lastQuoteSlot !== slot.lastQuoteSlot || after.flowEwmaBiased !== slot.flowEwmaBiased;
        const simSlot = wrote ? after.lastQuoteSlot : null;
        // replica at EXACTLY the slot the simulation ran at (when it wrote); when nothing was written the state must be unchanged
        let expFlow = slot.flowEwmaBiased, expVol = slot.volEwmaBps;
        if (simSlot !== null) { const q = oracleAmmQuote(ctx, lp, { mode: TRADE_MODE.NETTED, takerIsLong: true, marketId: mk.marketId, maxQty: 1n, markPrice: mk.markPrice, maxMoveBps: mk.maxMoveBps, feed, slot: simSlot }); expFlow = q.next.flowEwmaBiased; expVol = q.next.volEwmaBps; lags.push(Number(simSlot - readSlot)); }
        const ok = after.flowEwmaBiased === expFlow && after.volEwmaBps === expVol;
        checks++; if (!ok) bad++;
        flows.add(`${after.flowEwmaBiased}@${after.lastQuoteSlot}`);
        results.push(`${buy ? "BUY" : "SELL"} ${qty}: flow ${after.flowEwmaBiased} vol ${after.volEwmaBps} simSlot ${simSlot ?? "(no write)"} ${ok ? "== replica" : `!= replica (flow ${expFlow} vol ${expVol})`}`);
      }
      console.log(`  ${s} round ${round + 1}: readSlot ${readSlot} stored flow ${slot.flowEwmaBiased} vol ${slot.volEwmaBps} lastQuoteSlot ${slot.lastQuoteSlot} (age ${readSlot - slot.lastQuoteSlot}) lastAmmInv ${last} LP inventory now ${inv} (pending authenticated delta ${inv - last}) maxInv ${slot.maxInvQty} ewmaDecay ${ctx.ewmaDecaySlots}`);
      for (const x of results) console.log(`      ${x}`);
      console.log(`      distinct (flow@slot) across the 6 claimed side/size combinations: ${flows.size} ${flows.size === 1 ? "(claims have no effect)" : "(differences are only the simulation slot, see simSlot)"}`);
      await sleep(1200);
    }
  }
  lags.sort((a, b) => a - b);
  console.log(`simulation slot minus read context slot over ${lags.length} simulations: min ${lags[0]} median ${lags[lags.length >> 1]} max ${lags[lags.length - 1]}`);
  console.log(`ANTISPOOF-DIAG: ${checks - bad} of ${checks} simulated direct quotes left exactly the replica's state (decay to the simulation's own slot + authenticated inventory delta); ${bad} did not`);
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error("ERR", maskSecrets(e).slice(0, 500)); process.exit(1); });
