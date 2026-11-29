/** DEVNET ONLY (refuses any other cluster): what a permissionless, 0-signer, DIRECT OracleAmmQuote (b8208ca) can and
 *  cannot do to the vault's adaptive state — with REAL transactions (not simulations).
 *
 *  A. toxic-flow EWMA (anti-spoof): after a real fill and some slots, direct quotes that CLAIM huge BUY / SELL sizes are
 *     SENT. The state they write must equal the replica at their landing slot: decay + the authenticated change of the
 *     LP's real inventory — independent of the claim.
 *  B. volatility EWMA (cadence): every state write blends vol' = max(inst, (decayed * 3 + inst) >> 2). With the feed
 *     unchanged (inst = 0) each direct quote in a NEW slot therefore multiplies the stored vol by ~3/4, on top of the slot
 *     decay — so a caller who spams one direct quote per slot strips the volatility pad in seconds, where it would
 *     otherwise take ~ewmaDecaySlots. Measured against the no-spam control computed from the same start state.
 *  Env via scripts/lean-r4-eth-devnet-run.sh (SOLANA_RPC_URL, LEAN_MANIFEST, ORACLE_KEYPAIR). argv: [symbol=ETH] [spam=8] */
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  GENESIS, TRADE_MODE, BPS_DEN, customFeedWrite, oracleAmmQuoteIx, parseOracleAmmCtx, parsePortfolio, parseMarket, oracleAmmQuote, oracleAmmSlotFor, readOracleFeed,
} from "../src/lean/index.js";
import { HOME, mask, loadKp, makeConn, sendTx, readManifest, Checks, sleep, detectOracleAmmRev } from "./_r4-eth-lib.js";

const conn = makeConn(process.env.SOLANA_RPC_URL!);
const m = readManifest(process.env.LEAN_MANIFEST!);
const funder = loadKp(`${HOME}/.config/solana/id.json`), oracle = loadKp(process.env.ORACLE_KEYPAIR!);
const SYM = process.argv[2] ?? "ETH", SPAM = Number(process.argv[3] ?? 8);
const CTX = new PublicKey(m.ammVault.ctx), AMM = new PublicKey(m.ammVault.matcherProgram), LP = new PublicKey(m.ammVault.lpPortfolio);
const MKT = new PublicKey(m.markets[SYM].market), FEED = new PublicKey(m.markets[SYM].ammFeed.account), FEEDP = new PublicKey(m.feedProgram);
const ck = new Checks();
const send = (ixs: any[], s: Keypair[] = []) => sendTx(conn, funder, ixs, s);

async function read(minSlot = 0n) {
  for (let i = 0; ; i++) {
    const r = await conn.getMultipleAccountsInfoAndContext([CTX, LP, MKT, FEED], "confirmed");
    const ctx = parseOracleAmmCtx(Buffer.from(r.value[0]!.data)), lp = parsePortfolio(Buffer.from(r.value[1]!.data)), mk = parseMarket(Buffer.from(r.value[2]!.data));
    const slot = oracleAmmSlotFor(ctx, mk.marketId)!;
    if (BigInt(r.context.slot) >= minSlot || i > 40) {
      const feedRaw = Buffer.from(r.value[3]!.data);
      const feed = readOracleFeed(slot.feedType, feedRaw, slot.maxFeedAge, { slot: BigInt(r.context.slot) });
      return { ctx, lp, mk, slot, feed, at: BigInt(r.context.slot) };
    }
    await sleep(400);
  }
}
/** SEND a direct quote with an arbitrary claim; return the pre-state, the landing slot and the post-state. */
async function direct(buy: boolean, qty: bigint) {
  const pre = await read();
  const sig = await send([oracleAmmQuoteIx(AMM, { ctx: CTX, feed: FEED, lpPortfolio: LP, seq: 9n, offer: { mode: TRADE_MODE.NETTED, takerIsLong: buy, marketId: pre.mk.marketId, maxQty: qty, markPrice: pre.mk.markPrice, maxMoveBps: pre.mk.maxMoveBps } })]);
  let landed = 0n;
  for (let i = 0; i < 40 && !landed; i++) { const st = (await conn.getSignatureStatuses([sig])).value[0]; if (st?.slot) landed = BigInt(st.slot); else await sleep(300); }
  const post = await read(landed);
  const want = oracleAmmQuote(pre.ctx, pre.lp, { mode: TRADE_MODE.NETTED, takerIsLong: true, marketId: pre.mk.marketId, maxQty: 1n, markPrice: pre.mk.markPrice, maxMoveBps: pre.mk.maxMoveBps, feed: pre.feed, slot: landed }).next;
  return { pre, post, landed, want };
}
const volPad = (st: Awaited<ReturnType<typeof read>>, atSlot: bigint) => {
  try { return oracleAmmQuote(st.ctx, st.lp, { mode: TRADE_MODE.NETTED, takerIsLong: st.lp.legs.every((l) => l.marketId !== st.mk.marketId || l.side !== 1), marketId: st.mk.marketId, maxQty: 1n, markPrice: st.mk.markPrice, maxMoveBps: st.mk.maxMoveBps, feed: st.feed, slot: atSlot }).parts.vol; } catch { return -1n; }
};
async function setFeed(px: bigint) {
  await send([customFeedWrite(FEEDP, { feed: FEED, authority: oracle.publicKey, price: px, publishSlot: BigInt(await conn.getSlot("confirmed")) })], [oracle]);
  for (let i = 0; i < 40; i++) { const r = await conn.getAccountInfo(FEED, "confirmed"); if (r && Buffer.from(r.data).readBigUInt64LE(8) === px) return; await sleep(300); }
}

(async () => {
  if ((await conn.getGenesisHash()) !== GENESIS.devnet) throw new Error("refusing: not devnet");
  const det = await detectOracleAmmRev(conn, AMM);
  console.log(`matcher ${AMM.toBase58()} code = ${det.rev ?? "UNKNOWN " + det.sha256} (the replica follows it)`);
  const s0 = await read();
  if (s0.ctx.layout !== "b8208ca") throw new Error("the vault ctx is not b8208ca");
  const D = s0.ctx.ewmaDecaySlots;
  console.log(`${SYM}: ctx ${CTX.toBase58()} ewmaDecaySlots ${D} toxicFlowMax ${s0.ctx.toxicFlowMaxBps} volMult ${s0.ctx.volMultBps}; stored flow ${s0.slot.flowEwmaBiased} vol ${s0.slot.volEwmaBps} lastQuoteSlot ${s0.slot.lastQuoteSlot} (age ${s0.at - s0.slot.lastQuoteSlot}) lastAmmInv ${s0.slot.lastAmmInv} side ${s0.slot.lastAmmSide}`);

  // ---------------------------------------------------------------- A. sent direct quotes with spoofed claims
  console.log("\nA. SENT direct quotes with spoofed size / side claims");
  for (const [buy, mult] of [[false, 1000n], [true, 1000n], [false, 1n]] as const) {
    const r = await direct(buy, r0qty(s0) * mult);
    const wrote = r.post.slot.lastQuoteSlot === r.landed;
    ck.ok(r.post.slot.flowEwmaBiased === r.want.flowEwmaBiased && r.post.slot.lastAmmInv === r.want.lastAmmInv && r.post.slot.volEwmaBps === r.want.volEwmaBps,
      `direct quote claiming ${buy ? "BUY" : "SELL"} ${r0qty(s0) * mult} (landed slot ${r.landed}, ${wrote ? "state written" : "no write"}): flow ${r.pre.slot.flowEwmaBiased} -> ${r.post.slot.flowEwmaBiased} == replica ${r.want.flowEwmaBiased} (decay over ${r.landed - r.pre.slot.lastQuoteSlot} slots${r.pre.slot.lastAmmInv === r.want.lastAmmInv && r.pre.slot.lastAmmSide === r.want.lastAmmSide ? "" : " + authenticated inventory change"}); the claim is ignored`);
  }

  // ---------------------------------------------------------------- B. vol EWMA: cadence of direct quotes
  console.log("\nB. volatility EWMA vs the cadence of direct quotes");
  const a = await read();
  const jump = a.slot.lastFeedPrice + (a.slot.lastFeedPrice * 30n) / BPS_DEN;          // +30 bps vs the last quoted feed price
  await setFeed(jump);
  const q0 = await direct(true, 1n);                                                   // books the jump: vol = max(inst, blend)
  const v0 = q0.post.slot.volEwmaBps, slot0 = q0.landed;
  ck.ok(v0 === q0.want.volEwmaBps && v0 >= 29n, `feed moved +30 bps and one quote booked it: stored vol EWMA = ${v0} bps (replica ${q0.want.volEwmaBps})`);
  const st0 = await read(slot0);
  const pad0 = volPad(st0, slot0 + 1n);
  const seq: string[] = [];
  let last = q0;
  for (let i = 0; i < SPAM; i++) {
    const r = await direct(i % 2 === 0, 1n);
    ck.ok(r.post.slot.volEwmaBps === r.want.volEwmaBps, `spam quote ${i + 1} (slot ${r.landed}, +${r.landed - r.pre.slot.lastQuoteSlot} slots): vol ${r.pre.slot.volEwmaBps} -> ${r.post.slot.volEwmaBps} == replica`);
    seq.push(`${r.post.slot.volEwmaBps}@+${r.landed - slot0}`);
    last = r;
  }
  const vSpam = last.post.slot.volEwmaBps, DT = last.landed - slot0;
  const HAWKES = det.rev === "b8cca72";
  // What the NEXT quote would see as volatility (uncapped), from a stored (vol, lastQuoteSlot), `dt` slots later, feed unchanged:
  //   b8208ca: (stored * (D - dt) / D * 3) >> 2        b8cca72: stored * (D - dt) / D   (pure time decay)
  const eff = (stored: bigint, dt: bigint) => { const dec = dt >= D ? 0n : (stored * (D - dt)) / D; return HAWKES ? dec : (dec * 3n) >> 2n; };
  const next = last.landed + 1n;
  const effSpam = eff(vSpam, next - last.post.slot.lastQuoteSlot);     // after the spam (stored state as the spam left it)
  const effCtl = eff(v0, next - slot0);                                // control: nobody quoted since the jump was booked
  const cap = (v: bigint) => { const c = st0.ctx.toxicFlowMaxBps; const pp = (v * st0.ctx.volMultBps) / BPS_DEN; return c > 0n && pp > c ? c : pp; };
  const stF = await read(last.landed);
  const padSpam = volPad(stF, next);
  console.log(`  stored vol after each spam quote (bps@slots since the jump): ${seq.join(", ")}`);
  console.log(`  ${DT} slots after the jump: stored vol ${vSpam} bps (lastQuoteSlot +${last.post.slot.lastQuoteSlot - slot0}) after ${SPAM} direct quotes`);
  console.log(`  volatility the NEXT quote sees: ${effSpam} bps after the spam  vs  ${effCtl} bps if nobody had quoted since the jump (pure time decay of ${v0} over ${next - slot0} of ${D} slots = ${(v0 * (D - (next - slot0))) / D})`);
  console.log(`  volatility pad in the next inventory-increasing quote: right after the jump ${pad0} bps -> after the spam ${padSpam} bps (control ${cap(effCtl)} bps; cap toxicFlowMax ${st0.ctx.toxicFlowMaxBps} bps)`);
  if (HAWKES) {
    ck.ok(vSpam === v0 && last.post.slot.lastQuoteSlot === slot0, `b8cca72: ${SPAM} direct quotes wrote NOTHING (stored vol ${v0} -> ${vSpam}, lastQuoteSlot unchanged)`);
    ck.ok(effSpam === effCtl && padSpam === cap(effCtl), `b8cca72: NO stripping — the next quote sees ${effSpam} bps with or without the spam (pad ${padSpam} bps): only wall-clock time decays the vol`);
  } else {
    ck.ok(effSpam < effCtl, `b8208ca CADENCE EFFECT: ${SPAM} permissionless direct quotes (no fill, ${SPAM} x 5000 lamports) cut the volatility the next quote sees to ${effSpam} bps in ${DT} slots; without them it would be ${effCtl} bps (stored ${v0} -> ${vSpam})`);
  }

  // ---------------------------------------------------------------- C. sampling a zig-zagging feed
  // The feed authority (keeper) moves the feed +Z / -Z bps around the mark. Sampled = a direct quote right after every
  // feed write; control = the same feed path with NO quote until the end. (b8cca72 accumulates |jump| per write.)
  console.log("\nC. direct quote after every feed write (zig-zag feed) vs no quotes");
  const Z = 6n, STEPS = 6;
  const base = a.mk.markPrice;
  /** anchor lastFeedPrice at the mark, then wait (feed kept fresh, price unchanged) until the booked vol has fully decayed */
  const settle = async () => {
    await setFeed(base); await direct(true, 1n);
    for (let i = 0; i < 60; i++) {
      const x = await read();
      const dt = x.at - x.slot.lastQuoteSlot;
      if (x.slot.volEwmaBps === 0n || dt >= D) return;
      await sleep(4000); await setFeed(base);
      if (!HAWKES) await direct(true, 1n);                    // b8208ca only decays the STORED value when a quote rewrites it
    }
  };
  const zig = async (sample: boolean) => {
    await settle();
    const z0 = await read();
    const start = z0.slot.volEwmaBps, startSlot = z0.at;
    for (let i = 0; i < STEPS; i++) {
      await setFeed(i % 2 === 0 ? base + (base * Z) / BPS_DEN : base);
      if (sample) await direct(i % 2 === 0, 1n);
    }
    const end = await direct(true, 1n);
    // report what the NEXT quote would see (a stale stored value whose decay window has passed counts as 0)
    return { start, end: eff(end.post.slot.volEwmaBps, end.landed + 1n - end.post.slot.lastQuoteSlot), stored: end.post.slot.volEwmaBps, slots: end.landed - startSlot, ok: end.post.slot.volEwmaBps === end.want.volEwmaBps };
  };
  const ctl = await zig(false);
  const smp = await zig(true);
  ck.ok(ctl.ok && smp.ok, "zig-zag: every state write == replica");
  console.log(`  feed zig-zags ${STEPS} x ${Z} bps and ends at the mark: the next quote sees vol ${ctl.end} bps with NO quotes in between (${ctl.slots} slots)  vs  ${smp.end} bps when a direct quote samples every feed write (${smp.slots} slots; stored ${smp.stored}); pad cap ${st0.ctx.toxicFlowMaxBps} bps`);
  if (smp.end > ctl.end) ck.note(`SAMPLING EFFECT (${det.rev}): quoting after every feed write books the path length (sum of |moves|) instead of the net move: ${smp.end} vs ${ctl.end} bps => the volatility pad can be pushed UP (to at most toxicFlowMax ${st0.ctx.toxicFlowMaxBps} bps) by ${STEPS + 2} permissionless direct quotes; it widens the vault's quotes, never tightens them`);
  await setFeed(a.mk.markPrice);
  console.log(`\nDIRECT-QUOTE PROBE: ${ck.pass} ok, ${ck.fails.length} failed`);
  process.exit(ck.fails.length ? 1 : 0);
})().catch((e) => { console.error("ERR", mask(String((e as Error)?.stack ?? e)).slice(0, 900)); process.exit(1); });
function r0qty(s: Awaited<ReturnType<typeof read>>) { return s.slot.maxFillQty; }
