/** Round-4 AMM vault: change the OracleAmm spread parameters IN PLACE on the EXISTING ctx (UpdateOracleAmm, op 1).
 *  No new ctx, no rebind, no program change: one owner-signed instruction rewrites the twelve global params.
 *
 *  DRY by default (reads + prints the plan, sends nothing); --live sends ONE transaction and updates the manifest.
 *  Params come from the live ctx; override any of them with env:
 *    AMM_BASE_SPREAD_BPS  AMM_REDUCE_SPREAD_BPS  AMM_MAX_SKEW_BPS  AMM_CROSS_BETA_BPS   (the four that set the floor)
 *    AMM_IMPACT_BPS  AMM_QUAD_IMPACT_BPS  AMM_TOXIC_FLOW_MAX_BPS  AMM_VOL_MULT_BPS  AMM_BASIS_SURCHARGE_BPS
 *    AMM_CONF_MULT_BPS  AMM_MAX_UTIL_BPS  AMM_EWMA_DECAY_SLOTS
 *    AMM_MIN_HALF_SPREAD_BPS = the NET floor the new params must still guarantee (default: whatever they give)
 *  Floor arithmetic (fee-on-top ctx):
 *    LP NET edge  = min(base - crossBeta, reduce - maxSkew)          (after the LP pays the open fee itself)
 *    taker-facing = min(base - crossBeta + fee, reduce - maxSkew)    (increasing fills carry the market's trade fee on top)
 *    feed band    = mark +/- (maxMove - (floor + fee) - 2) bps       (keepers: FEED_BAND_FLOOR_BPS = floor + fee)
 *  Guards: maxSkew + crossBeta <= base + reduce (author's bound), net floor >= AMM_MIN_HALF_SPREAD_BPS, the band fits.
 *  ORDER when the floor goes DOWN (band gets wider): update the ctx first, restart the keepers after (the old, narrower
 *  band is still safe). When the floor goes UP: restart the keepers with the new FEED_BAND_FLOOR_BPS FIRST.
 *  Env: SOLANA_RPC_URL, LEAN_MANIFEST (default lean-mainnet-r4.json), FUNDER_KEYPAIR (ctx owner; default ~/.config/solana/id.json). */
import { PublicKey } from "@solana/web3.js";
import {
  BPS_DEN, oracleAmmUpdate, parseOracleAmmCtx, parseMarket, oracleAmmMinHalfSpreadBps, oracleAmmFeedBandBps, type OracleAmmParams,
} from "../src/lean/index.js";
import { HOME, mask, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, Checks, errName, detectOracleAmmRev, sleep } from "./_r4-eth-lib.js";

const LIVE = process.argv.includes("--live");
const env = (k: string, d: string) => (process.env[k] === undefined || process.env[k] === "" ? d : process.env[k]!);
const MANI_PATH = env("LEAN_MANIFEST", "lean-mainnet-r4.json");
if (!process.env.SOLANA_RPC_URL) throw new Error("set SOLANA_RPC_URL");
const conn = makeConn(process.env.SOLANA_RPC_URL);
const m = readManifest(MANI_PATH);
const funder = loadKp(env("FUNDER_KEYPAIR", `${HOME}/.config/solana/id.json`));
const CTX = new PublicKey(m.ammVault.ctx), AMM = new PublicKey(m.ammVault.matcherProgram);
const ck = new Checks();
void BPS_DEN;

(async () => {
  const det = await detectOracleAmmRev(conn, AMM);
  const info = await conn.getAccountInfo(CTX, "confirmed");
  if (!info || !info.owner.equals(AMM)) throw new Error("ctx not found / not owned by the manifest's matcher program");
  const c = parseOracleAmmCtx(Buffer.from(info.data));
  if (c.layout !== "b8208ca") throw new Error("the ctx is not the 1,744 B fee-on-top layout");
  if (!c.owner || !c.owner.equals(funder.publicKey)) throw new Error(`ctx owner ${c.owner?.toBase58() ?? "BURNED"} is not the signer ${funder.publicKey.toBase58()}`);
  const eb = (k: string, cur: bigint | number) => BigInt(env(k, String(cur)));
  const cur: OracleAmmParams = {
    baseSpreadBps: c.baseSpreadBps, reduceSpreadBps: c.reduceSpreadBps, maxSkewBps: c.maxSkewBps, impactBps: c.impactBps, confMultBps: c.confMultBps, maxUtilBps: c.maxUtilBps,
    crossBetaBps: Number(c.crossBetaBps), toxicFlowMaxBps: Number(c.toxicFlowMaxBps), basisSurchargeBps: Number(c.basisSurchargeBps), quadImpactBps: Number(c.quadImpactBps), volMultBps: Number(c.volMultBps), ewmaDecaySlots: Number(c.ewmaDecaySlots),
    paused: c.paused,
  } as OracleAmmParams;
  const next: OracleAmmParams = {
    ...cur,
    baseSpreadBps: eb("AMM_BASE_SPREAD_BPS", c.baseSpreadBps), reduceSpreadBps: eb("AMM_REDUCE_SPREAD_BPS", c.reduceSpreadBps), maxSkewBps: eb("AMM_MAX_SKEW_BPS", c.maxSkewBps),
    impactBps: eb("AMM_IMPACT_BPS", c.impactBps), confMultBps: eb("AMM_CONF_MULT_BPS", c.confMultBps), maxUtilBps: eb("AMM_MAX_UTIL_BPS", c.maxUtilBps),
    crossBetaBps: Number(eb("AMM_CROSS_BETA_BPS", c.crossBetaBps)), toxicFlowMaxBps: Number(eb("AMM_TOXIC_FLOW_MAX_BPS", c.toxicFlowMaxBps)), basisSurchargeBps: Number(eb("AMM_BASIS_SURCHARGE_BPS", c.basisSurchargeBps)),
    quadImpactBps: Number(eb("AMM_QUAD_IMPACT_BPS", c.quadImpactBps)), volMultBps: Number(eb("AMM_VOL_MULT_BPS", c.volMultBps)), ewmaDecaySlots: Number(eb("AMM_EWMA_DECAY_SLOTS", c.ewmaDecaySlots)),
  } as OracleAmmParams;
  const fees = c.slots.slice(0, c.allowedCount).map((s) => s.tradeFeeBps);
  const maxFee = fees.reduce((a, b) => (a > b ? a : b), 0n);
  const shape = (p: OracleAmmParams) => ({ baseSpreadBps: p.baseSpreadBps, reduceSpreadBps: p.reduceSpreadBps, maxSkewBps: p.maxSkewBps, crossBetaBps: BigInt(p.crossBetaBps ?? 0), layout: "b8208ca", slots: fees.map((f) => ({ tradeFeeBps: f })) });
  const net0 = oracleAmmMinHalfSpreadBps(shape(cur), { net: true }), net1 = oracleAmmMinHalfSpreadBps(shape(next), { net: true }), gross1 = oracleAmmMinHalfSpreadBps(shape(next));
  const FLOOR = BigInt(env("AMM_MIN_HALF_SPREAD_BPS", String(net1)));
  const bandFloor = FLOOR + maxFee;
  const mk = await Promise.all(Object.values(m.markets).map(async (x: any) => parseMarket((await acct(conn, new PublicKey(x.market)))!)));
  const minMove = mk.reduce((a, k) => (k.maxMoveBps < a ? k.maxMoveBps : a), 10_000n);
  const show = (p: OracleAmmParams) => `base ${p.baseSpreadBps} reduce ${p.reduceSpreadBps} maxSkew ${p.maxSkewBps} crossBeta ${p.crossBetaBps} | impact ${p.impactBps} quad ${p.quadImpactBps} toxicFlowMax ${p.toxicFlowMaxBps} volMult ${p.volMultBps} basis ${p.basisSurchargeBps} conf ${p.confMultBps} maxUtil ${p.maxUtilBps} ewmaDecay ${p.ewmaDecaySlots}`;
  console.log(`${LIVE ? "LIVE" : "DRY"}: OracleAmm params on the EXISTING ctx ${CTX.toBase58()} (matcher ${AMM.toBase58()} = ${det.rev ?? "UNKNOWN build " + det.sha256?.slice(0, 16)})`);
  console.log(`  now : ${show(cur)}  => LP net floor ${net0} bps`);
  console.log(`  next: ${show(next)}  => LP net floor ${net1} bps, taker-facing ${gross1} bps (opens carry the ${fees.join("/")} bps fee on top)`);
  console.log(`  feed band floor (keepers' FEED_BAND_FLOOR_BPS) ${m.ammVault.feedBandFloorBps ?? "?"} -> ${bandFloor}: feed confined to mark +/- ${oracleAmmFeedBandBps(minMove, bandFloor)} bps (maxMove ${minMove})`);
  if (BigInt(next.maxSkewBps) + BigInt(next.crossBetaBps ?? 0) > next.baseSpreadBps + next.reduceSpreadBps) throw new Error("maxSkew + crossBeta > base + reduce");
  if (net1 < FLOOR) throw new Error(`the params give an LP net floor of ${net1} bps < required ${FLOOR} bps`);
  if (next.reduceSpreadBps < next.maxSkewBps || next.baseSpreadBps < BigInt(next.crossBetaBps ?? 0)) throw new Error("reduce < maxSkew or base < crossBeta: the floor would be negative");
  if (oracleAmmFeedBandBps(minMove, bandFloor) <= 0n) throw new Error("the floor does not fit inside the market's maxMoveBps band");
  const same = (Object.keys(next) as (keyof OracleAmmParams)[]).every((k) => String(next[k] ?? "") === String(cur[k] ?? ""));
  if (same) console.log("  the ctx already carries these params: nothing to send");
  if (!LIVE) { console.log(`\n  (DRY) --live would send ONE UpdateOracleAmm (ctx owner signs) and write the manifest.${net1 < net0 ? " Floor goes DOWN: update the ctx first, then restart the keepers with FEED_BAND_FLOOR_BPS=" + bandFloor + "." : net1 > net0 ? " Floor goes UP: restart the keepers with FEED_BAND_FLOOR_BPS=" + bandFloor + " FIRST." : ""}`); return; }
  if (!same) {
    try { await sendTx(conn, funder, [oracleAmmUpdate(AMM, { ctx: CTX, owner: funder.publicKey, ...next })], []); }
    catch (e) { throw new Error(`UpdateOracleAmm failed: ${errName(e)}`); }
  }
  let after = c;
  for (let i = 0; i < 30; i++) { after = parseOracleAmmCtx((await acct(conn, CTX))!); if (after.baseSpreadBps === next.baseSpreadBps && after.reduceSpreadBps === next.reduceSpreadBps && after.maxSkewBps === next.maxSkewBps && after.crossBetaBps === BigInt(next.crossBetaBps ?? 0)) break; await sleep(500); }
  ck.ok(after.baseSpreadBps === next.baseSpreadBps && after.reduceSpreadBps === next.reduceSpreadBps && after.maxSkewBps === next.maxSkewBps && after.crossBetaBps === BigInt(next.crossBetaBps ?? 0)
    && after.impactBps === next.impactBps && after.quadImpactBps === BigInt(next.quadImpactBps ?? 0) && after.toxicFlowMaxBps === BigInt(next.toxicFlowMaxBps ?? 0) && after.volMultBps === BigInt(next.volMultBps ?? 0)
    && after.ewmaDecaySlots === BigInt(next.ewmaDecaySlots ?? 0) && after.paused === c.paused, "ctx carries the new params (all twelve re-read on-chain), paused flag unchanged");
  ck.ok(after.allowedCount === c.allowedCount && after.slots.every((s, i) => s.maxInvQty === c.slots[i].maxInvQty && s.maxFillQty === c.slots[i].maxFillQty && s.maxFeedAge === c.slots[i].maxFeedAge && s.volEwmaBps === c.slots[i].volEwmaBps && s.flowEwmaBiased === c.slots[i].flowEwmaBiased && s.lastAmmInv === c.slots[i].lastAmmInv),
    "market slots untouched (caps, maxFeedAge, adaptive state, authenticated inventory); same ctx account, no rebind");
  ck.ok(oracleAmmMinHalfSpreadBps(after, { net: true }) === net1, `LP net floor on-chain = ${net1} bps`);
  Object.assign(m.ammVault, { baseSpreadBps: Number(after.baseSpreadBps), reduceSpreadBps: Number(after.reduceSpreadBps), maxSkewBps: Number(after.maxSkewBps), crossBetaBps: Number(after.crossBetaBps), impactBps: Number(after.impactBps),
    toxicFlowMaxBps: Number(after.toxicFlowMaxBps), quadImpactBps: Number(after.quadImpactBps), volMultBps: Number(after.volMultBps), basisSurchargeBps: Number(after.basisSurchargeBps), ewmaDecaySlots: Number(after.ewmaDecaySlots),
    halfSpreadBps: Number(after.baseSpreadBps), minHalfSpreadBps: Number(FLOOR), feedBandFloorBps: Number(bandFloor), paramsUpdatedAt: new Date().toISOString() });
  m.ammMinHalfSpreadBps = Number(FLOOR);
  writeManifest(MANI_PATH, m);
  console.log(`  manifest updated: minHalfSpreadBps ${FLOOR}, feedBandFloorBps ${bandFloor}. Restart the keepers with FEED_BAND_FLOOR_BPS=${bandFloor} (scripts/lean-r4-keepers-start.sh hard-codes the old value).`);
  console.log(`\nAMM-PARAMS LIVE: ${ck.pass} ok, ${ck.fails.length} failed`);
  if (ck.fails.length) process.exit(1);
})().then(() => process.exit(0)).catch((e) => { console.error("ERR", mask(String((e as Error)?.message ?? e)).replace(/\s+/g, " ").slice(0, 700)); process.exit(1); });
