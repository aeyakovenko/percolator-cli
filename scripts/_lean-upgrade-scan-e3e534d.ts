/** READ-ONLY scan for the 9431d62 -> e3e534d in-place upgrade decision. Sends NO transaction (never loads a keypair).
 *  e3e534d re-labels every admin/owner key as "unused32B" padding and turns the ops gated on it into unconditional
 *  failures. This prints, for the deployment in LEAN_MANIFEST (default lean-mainnet-r4.json):
 *    - each program: upgrade authority, programdata capacity vs the staged e3e534d ELF, sha256 of the deployed ELF;
 *    - Dex bytes 8..40 (was admin), every Market bytes 80..112 (was marketAdmin) + oracleAuth, fundingCfg / rewardBps /
 *      tradeFeeBps (new CreateMarket rule: irrecFeeBps > 0), adlLong/adlShort (new: adl < ADL_ONE => matcher sees isRamping);
 *    - every oracle_adapter cfg bytes 8..40 (was admin), EWMA state (new: ewmaMaxDevBps clamp is live when EWMA is on);
 *    - every OracleAmm ctx bytes 144..176 (was owner), paused flag, params vs the NEW InitOracleAmm bounds, LP legs;
 *    - reward cfgs (no layout change).
 *    [SOLANA_RPC_URL=<rpc>] [LEAN_MANIFEST=..] [STAGING=/home/ubuntu/build-tree/staging/e3e534d] npx tsx scripts/_lean-upgrade-scan-e3e534d.ts */
import { maskSecrets } from "../src/lean/mask.js";
import { Connection, PublicKey } from "@solana/web3.js";
import { createHash } from "crypto";
import * as fs from "fs";
import { MAGIC, MARKET_SIZE, PORTFOLIO_SIZE, DEX_SIZE, ADAPTER_CFG_SIZE, parseMarket, parsePortfolio, parseDex, parseAdapterConfig, parseOracleAmmCtx, parseRewardCfg, openLegs, deriveOracleAuth } from "../src/lean/index.js";

const mask = maskSecrets;
const rpc = process.env.SOLANA_RPC_URL ?? `https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${process.env.HOME}/.helius`, "utf8").replace(/\s/g, "")}`;
const conn = new Connection(rpc, "confirmed");
const m = JSON.parse(fs.readFileSync(process.env.LEAN_MANIFEST ?? "lean-mainnet-r4.json", "utf8"));
const STAGING = process.env.STAGING ?? "/home/ubuntu/build-tree/staging/e3e534d";
const U = (n: bigint) => (Number(n) / 1e6).toFixed(6);
const ADL_ONE = 1_000_000_000n;
const hex32 = (b: Buffer, o: number) => { const s = b.subarray(o, o + 32); return s.every((x) => x === 0) ? "ZERO" : new PublicKey(s).toBase58(); };
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const notes: string[] = [];
const note = (s: string) => { notes.push(s); };

async function program(name: string, id: string | undefined, so: string) {
  if (!id) { console.log(`  ${name}: not in manifest`); return; }
  const pi = await conn.getAccountInfo(new PublicKey(id));
  if (!pi) { console.log(`  ${name} ${id}: NOT DEPLOYED`); return; }
  const pd = new PublicKey(pi.data.subarray(4, 36));
  const pdi = (await conn.getAccountInfo(pd))!;
  const auth = pdi.data[12] === 1 ? new PublicKey(pdi.data.subarray(13, 45)).toBase58() : "NONE (immutable)";
  const elf = Buffer.from(pdi.data.subarray(45));
  let end = elf.length; while (end > 0 && elf[end - 1] === 0) end--;
  let staged = "(no staged ELF)"; let fits = "";
  try {
    const s = fs.readFileSync(`${STAGING}/${so}`); staged = `${s.length} B sha256 ${sha(s)}`;
    fits = s.length <= elf.length ? "fits" : `DOES NOT FIT (extend by ${s.length - elf.length} B)`;
    if (s.length <= elf.length && elf.subarray(0, s.length).equals(s) && elf.subarray(s.length).every((x) => x === 0)) fits += "; DEPLOYED BYTES == STAGED";
  } catch { /* none staged */ }
  console.log(`  ${name} ${id}: upgradeAuthority=${auth} deployedSlot=${pdi.data.readBigUInt64LE(4)} capacity=${elf.length} B, deployed ELF ~${end} B sha256(trimmed)=${sha(elf.subarray(0, end)).slice(0, 16)}… | staged ${so}: ${staged} ${fits}`);
}

async function main() {
  console.log(`cluster genesis ${await conn.getGenesisHash()} | manifest commit ${m.commit}`);
  console.log("PROGRAMS");
  await program("percolator", m.percolator, "percolator.so");
  await program("oracle_adapter", m.oracleAdapter, "oracle_adapter.so");
  await program("reward_module", m.rewardModule, "reward_module.so");
  await program("oracle_amm_matcher", m.oracleAmmMatcher ?? m.ammVault?.matcherProgram, "oracle_amm_matcher.so");
  await program("percolator_vault", m.percolatorVault, "percolator_vault.so");
  const P = new PublicKey(m.percolator);
  const slot = BigInt(await conn.getSlot("confirmed"));
  const accs = await conn.getProgramAccounts(P, { commitment: "confirmed" });
  console.log(`CORE ACCOUNTS (${accs.length}) @~slot ${slot}`);
  const mkts = new Map<string, ReturnType<typeof parseMarket>>();
  for (const a of accs) {
    const b = Buffer.from(a.account.data); const k = a.pubkey.toBase58(); const magic = b.length >= 4 ? b.readUInt32LE(0) : 0;
    if (magic === MAGIC.DEX && b.length === DEX_SIZE) {
      const d = parseDex(b);
      console.log(`  dex ${k}: bytes 8..40 (was admin) = ${hex32(b, 8)} createFee=${d.createFee} feeVault=${d.feeVault.toBase58()} S=$${U(d.totalSurplus)} sumOK=${d.vaultBalance === d.totalCapital + d.totalInsurance + d.totalResidual + d.totalSurplus + d.totalRewards}`);
      if (hex32(b, 8) !== "ZERO") note(`dex ${k}: admin ${hex32(b, 8)} is ignored after the upgrade: UpdateCreateFee fails for everyone (createFee frozen at ${d.createFee}); SweepSurplus becomes permissionless (still only to feeVault ${d.feeVault.toBase58()})`);
    } else if (magic === MAGIC.MARKET && b.length === MARKET_SIZE) {
      const x = parseMarket(b); mkts.set(k, x);
      const rewShare = (x.tradeFeeBps * x.rewardBps) / 10_000n; const irrec = x.tradeFeeBps > rewShare ? x.tradeFeeBps - rewShare : 0n;
      console.log(`  market ${k} id=${x.marketId} ${x.statusName}: bytes 80..112 (was marketAdmin) = ${hex32(b, 80)} oracleAuth=${x.oracleAuth.toBase58()} oracleAge=${slot - x.lastOracleSlot}/${x.maxStaleness} exitWindow=${x.exitWindow} tradeFeeBps=${x.tradeFeeBps} rewardBps=${x.rewardBps} irrecFeeBps=${irrec} funding=${JSON.stringify(x.funding)} adlL/S=${x.adlLong}/${x.adlShort} lastRampSlot=${x.lastRampSlot} oiL/S=${x.oiLong}/${x.oiShort}`);
      if (hex32(b, 80) !== "ZERO") note(`market id ${x.marketId}: marketAdmin ${hex32(b, 80)} is ignored after the upgrade: UpdateMarketAuth (oracleAuth rotation/rollback, admin transfer/burn) fails for everyone; StartWindDown only when the oracle is stale > ${x.maxStaleness} slots; oracleAuth stays ${x.oracleAuth.toBase58()} FOREVER`);
      if (x.fundingCfg !== 0n && irrec === 0n) note(`market id ${x.marketId}: fundingCfg != 0 with irrecFeeBps == 0 (tradeFee ${x.tradeFeeBps} bps, rewardBps ${x.rewardBps}): GRANDFATHERED (checkFundingCfg runs only in CreateMarket) but a NEW market with these params is rejected by e3e534d`);
      if (x.adlLong < ADL_ONE || x.adlShort < ADL_ONE) note(`market id ${x.marketId}: adl index below ADL_ONE (${x.adlLong}/${x.adlShort}): e3e534d core reports isRamping=1 to matchers => the OracleAmm refuses inventory-increasing fills on this market`);
    }
  }
  console.log("PORTFOLIOS bound to a matcher ctx");
  for (const a of accs) {
    const b = Buffer.from(a.account.data); if (b.length !== PORTFOLIO_SIZE || b.readUInt32LE(0) !== MAGIC.PORTFOLIO) continue;
    const p = parsePortfolio(b); if (p.matcherCtx.equals(PublicKey.default)) continue;
    console.log(`  ${a.pubkey.toBase58()} owner=${p.owner.toBase58()} ctx=${p.matcherCtx.toBase58()} capital=$${U(p.capital)} legs=${openLegs(p).map((l) => `${l.sideName}:${l.rawBasis}@mkt${l.marketId}`).join(", ") || "-"}`);
  }
  if (m.oracleAdapter) {
    const A = new PublicKey(m.oracleAdapter);
    const cfgs = await conn.getProgramAccounts(A, { commitment: "confirmed" });
    console.log(`ORACLE_ADAPTER ACCOUNTS (${cfgs.length})`);
    for (const a of cfgs) {
      const b = Buffer.from(a.account.data); if (b.length !== ADAPTER_CFG_SIZE || b.readUInt32LE(0) !== MAGIC.ADAPTER) { console.log(`  ${a.pubkey.toBase58()}: ${b.length} B (not a cfg)`); continue; }
      const c = parseAdapterConfig(b); const [pda] = deriveOracleAuth(A, a.pubkey); const mk = mkts.get(c.market.toBase58());
      console.log(`  cfg ${a.pubkey.toBase58()}: bytes 8..40 (was admin) = ${hex32(b, 8)} market=${c.market.toBase58()} feedType=${c.feedType} flags=${c.flags} feed=${c.feed.toBase58()} maxFeedAge=${c.maxFeedAge} maxConfBps=${c.maxConfBps} ewmaAlphaBps=${c.ewmaAlphaBps} ewmaMaxDevBps=${c.ewmaMaxDevBps} ewmaPrice=${c.ewmaPrice} hybridAH=${c.hybridAfterHours} | PDA ${pda.toBase58()} ${mk ? (mk.oracleAuth.equals(pda) ? "== market.oracleAuth (LIVE)" : "!= market.oracleAuth (not live)") : "(market not found)"}`);
      if (c.ewmaAlphaBps !== 0n || c.hybridAfterHours) note(`adapter cfg ${a.pubkey.toBase58()}: EWMA is ON: e3e534d Crank additionally clamps the raw price to +-ewmaMaxDevBps (${c.ewmaMaxDevBps}) of the carried EWMA`);
      else if (hex32(b, 8) !== "ZERO") note(`adapter cfg ${a.pubkey.toBase58()}: admin ${hex32(b, 8)} is ignored after the upgrade: InitEwma / PushEwmaMark / BurnAdmin fail for everyone (EWMA is off here and stays off forever); Crank is unchanged for an EWMA-off cfg`);
    }
  }
  const MP = m.oracleAmmMatcher ?? m.ammVault?.matcherProgram;
  if (MP) {
    const ctxs = await conn.getProgramAccounts(new PublicKey(MP), { commitment: "confirmed" });
    console.log(`ORACLE_AMM_MATCHER ACCOUNTS (${ctxs.length})`);
    for (const a of ctxs) {
      const b = Buffer.from(a.account.data); let c; try { c = parseOracleAmmCtx(b); } catch { console.log(`  ${a.pubkey.toBase58()}: ${b.length} B (not an OracleAmm ctx)`); continue; }
      const live = a.pubkey.toBase58() === m.ammVault?.ctx;
      const O144 = c.layout === "b8208ca" ? hex32(b, 144) : `(${c.layout} layout) ${c.owner?.toBase58() ?? "ZERO"}`;
      console.log(`  ctx ${a.pubkey.toBase58()}${live ? " [LIVE]" : ""} ${b.length} B layout=${c.layout}: bytes 144..176 (was owner) = ${O144} paused=${c.paused} base/reduce/skew/impact=${c.baseSpreadBps}/${c.reduceSpreadBps}/${c.maxSkewBps}/${c.impactBps} confMult=${c.confMultBps} maxUtil=${c.maxUtilBps} crossBeta=${c.crossBetaBps} tox=${c.toxicFlowMaxBps} basis=${c.basisSurchargeBps} quad=${c.quadImpactBps} volMult=${c.volMultBps} decay=${c.ewmaDecaySlots} percolatorProg=${c.percolatorProgram?.toBase58()}`);
      for (const s of c.slots) console.log(`      slot mkt ${s.marketId}: feedType=${s.feedType} feed=${s.feedAccount.toBase58()} feedOwner=${s.feedOwner.toBase58()} maxInv=${s.maxInvQty} maxFill=${s.maxFillQty} maxFeedAge=${s.maxFeedAge} maxConfBps=${s.maxConfBps} tradeFeeBps=${s.tradeFeeBps} lastFeedPrice=${s.lastFeedPrice} vol=${s.volEwmaBps} flow=${s.flowEwmaBiased} lastAmmInv=${s.lastAmmInv}/${s.lastAmmSide}`);
      if (live) {
        note(`LIVE OracleAmm ctx ${a.pubkey.toBase58()}: owner ${O144} is ignored by the e3e534d matcher: UpdateOracleAmm (spreads, caps, PAUSE) and BurnAmmOwner fail for everyone => every parameter above is FROZEN (paused stays ${c.paused})`);
        const bad: string[] = [];
        if (c.baseSpreadBps < 1n) bad.push("baseSpreadBps < 1");
        if (c.confMultBps < 10_000n) bad.push(`confMultBps ${c.confMultBps} < 10000`);
        if (c.maxUtilBps < 1n || c.maxUtilBps > 20_000n) bad.push(`maxUtilBps ${c.maxUtilBps} not in 1..20000`);
        for (const s of c.slots) {
          if (s.maxFeedAge > 300n) bad.push(`mkt ${s.marketId} maxFeedAge ${s.maxFeedAge} > 300`);
          if (s.maxConfBps > 500n) bad.push(`mkt ${s.marketId} maxConfBps ${s.maxConfBps} > 500`);
          bad.push(`mkt ${s.marketId}: slot feed ${s.feedAccount.toBase58().slice(0, 8)}… (type ${s.feedType}) must equal the feed of the market's OracleAdapter cfg (new InitOracleAmm pins it by sha256 PDA check)`);
        }
        note(`LIVE ctx vs the NEW InitOracleAmm rules (they only matter for a NEW ctx; the quote path does not re-check them): ${bad.join("; ")}`);
      }
    }
  }
  const rcs: [string, string][] = [];
  if (m.rewardCfg) rcs.push(["BTC", m.rewardCfg]);
  for (const [sym, e] of Object.entries<any>(m.markets ?? {})) if (e.rewardCfg && e.rewardCfg !== m.rewardCfg) rcs.push([sym, e.rewardCfg]);
  for (const [sym, rc] of rcs) {
    const i = await conn.getAccountInfo(new PublicKey(rc)); if (!i) continue;
    const c = parseRewardCfg(Buffer.from(i.data));
    console.log(`REWARD cfg ${sym} ${rc}: ${i.data.length} B market=${c.market.toBase58()} activeEpoch=${c.activeEpochAcc?.toBase58() ?? "-"} epochId=${c.activeEpochId} activeQuote=$${U(c.activeQuote)} rollover=$${U(c.rolloverQuote)} pendingClaims=$${U(c.pendingClaims)}`);
  }
  console.log("\nWHAT e3e534d CHANGES FOR THESE ACCOUNTS");
  for (const n of notes) console.log(`  - ${n}`);
}
main().then(() => process.exit(0)).catch((e) => { console.error("ERR", mask(String(e?.stack ?? e)).slice(0, 600)); process.exit(1); });
