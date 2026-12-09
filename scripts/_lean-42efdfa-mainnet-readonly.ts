/**
 * MAINNET, READ-ONLY (getAccountInfo / getProgramAccounts; no keypair is loaded, no transaction is built):
 * what an in-place upgrade of the five live round-7 programs to percolator-lean 42efdfa would meet.
 *   npx tsx scripts/_lean-42efdfa-mainnet-readonly.ts [manifest] [out.json]
 * For every account owned by the five programs: its kind and size (does the 42efdfa code still accept the size?), and
 *   - every Market: status, margins, per side oi / rawBasis / stored adl (is the side ADL-reduced? — only then does the
 *     42efdfa margin arithmetic differ), insurance / buffer / fronted, funding cap;
 *   - every Portfolio leg: cachedMm / cachedIm as stored vs what 08abab6 and 42efdfa compute for it now;
 *   - every adapter cfg: size and the hybrid flag (42efdfa hybrid adapters need the 328 B layout);
 *   - every reward cfg: burn mode and the token accounts InitReward would now refuse (never re-checked after init);
 *   - every insurance pool / receipt: seeds, cooldown, bytes 80..87 of the receipt (42efdfa: lastDepositSlot);
 *   - D3: would a mode-0 bankruptcy close of each open leg put its market into WINDDOWN under 42efdfa.
 */
import fs from "fs";
import crypto from "crypto";
import { PublicKey } from "@solana/web3.js";
import {
  maskSecrets, accountKind, parseDex, parseMarket, parsePortfolio, parseAdapterConfig, parseRewardCfg, parseOracleAmmCtx, parseInsPool, parseModuleInsReceipt,
  insPoolSeedsOf, V2_CODE_BY_REV, V2_PROGRAMS, SIDE, STATUS, MAGIC_INS_POOL, MAGIC_INS_RECEIPT, INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE,
  legMarginBy, legEffQtyBy, liquidationHitsAdlMin, V2_REV_CAPS, type V2Program, type V2Rev, type Market,
} from "../src/lean/index.js";
import { HOME, U, makeConn, readManifest, writeManifest, programCodeHash } from "./_r4-eth-lib.js";

const MANI = process.argv[2] ?? "lean-mainnet-v4.json", OUT = process.argv[3] ?? "lean-devnet/42efdfa/proof/mainnet-readonly.json";
const mani = readManifest(MANI);
const conn = makeConn(process.env.MAINNET_RPC_URL ?? `https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`);
const say = (l: string) => console.log(maskSecrets(l));
const IDS: Record<V2Program, string> = { percolator: mani.percolator, oracle_adapter: mani.oracleAdapter, reward_module: mani.rewardModule, insurance_module: mani.insuranceModule, oracle_amm_matcher: mani.oracleAmmMatcher };
/** the candidate revision (default c1edaff: 42efdfa / b81cc58 + the same-side liquidation guard + the InitReward rules
 *  of 55c7815 + the c1edaff OracleAmm matcher) */
const CAND = (process.env.X42_CANDIDATE ?? "c1edaff") as V2Rev;
const NEW = V2_CODE_BY_REV[CAND], GUARD = V2_REV_CAPS[CAND].liqSameSideGuard;
const sideOf = (m: Market, side: number) => side === SIDE.LONG ? { oi: m.oiLong, raw: m.rawBasisLong, adl: m.adlLong } : { oi: m.oiShort, raw: m.rawBasisShort, adl: m.adlShort };
const label = (k: string): string => {
  const hit: string[] = [];
  const walk = (o: any, path: string) => { if (typeof o === "string") { if (o === k) hit.push(path); } else if (o && typeof o === "object") for (const [n, v] of Object.entries(o)) if (n !== "signatures" && n !== "fills") walk(v, path ? `${path}.${n}` : n); };
  walk(mani, "");
  return hit.length ? hit.slice(0, 3).join(" = ") : "NOT IN THE MANIFEST";
};

(async () => {
  if ((await conn.getGenesisHash()) !== "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d") throw new Error("not mainnet-beta");
  const slot = await conn.getSlot("confirmed");
  say(`mainnet (READ-ONLY) @slot ${slot}, manifest ${MANI} (round ${mani.round}, commit ${mani.commit}); candidate ${CAND} ("42efdfa" below = the exact-ceil arithmetic that 42efdfa, b81cc58, 55c7815 and c1edaff share)`);
  const out: any = { readAt: new Date().toISOString(), slot, cluster: "mainnet-beta", readOnly: true, manifest: MANI, candidate: CAND, programs: {}, accounts: {}, markets: {}, portfolios: {}, adapters: {}, rewardCfgs: {}, insPools: {}, insReceipts: {}, problems: [] as string[] };
  const problem = (s: string) => { out.problems.push(s); say(`  PROBLEM ${s}`); };

  // ---- programs: deployed code, code space vs the 42efdfa ELF
  for (const p of V2_PROGRAMS) {
    const id = new PublicKey(IDS[p]);
    const pa = await conn.getAccountInfo(id, "confirmed");
    const pd = await conn.getAccountInfo(new PublicKey(pa!.data.subarray(4, 36)), "confirmed");
    const code = Buffer.from(pd!.data).subarray(45);
    let end = code.length; while (end > 0 && code[end - 1] === 0) end--;
    const liveRev = Object.entries(V2_CODE_BY_REV).filter(([, t]) => crypto.createHash("sha256").update(code.subarray(0, t[p].len)).digest("hex") === t[p].sha256 && code.subarray(t[p].len).every((x) => x === 0)).map(([r]) => r);
    const h = (await programCodeHash(conn, id, liveRev.length ? V2_CODE_BY_REV[liveRev[0] as keyof typeof V2_CODE_BY_REV][p].len : end))!;
    const need = NEW[p].len - h.codeLen;
    out.programs[p] = { id: id.toBase58(), sha256: h.sha256, liveRevs: liveRev, codeSpace: h.codeLen, upgradeAuthority: h.authority, new: NEW[p], sameElf: h.sha256 === NEW[p].sha256, extendBy: need > 0 ? need : 0 };
    say(`  ${p.padEnd(18)} ${id.toBase58()} live ${h.sha256.slice(0, 8)}… (${liveRev.join(" = ") || "UNKNOWN"}) code space ${h.codeLen} B; ${CAND} ELF ${NEW[p].len} B ${NEW[p].sha256.slice(0, 8)}… -> ${h.sha256 === NEW[p].sha256 ? "IDENTICAL (no upgrade)" : need > 0 ? `ExtendProgram by ${need} B first` : `fits (${-need} B spare)`}; upgrade authority ${h.authority}`);
  }

  // ---- every account each program owns
  const owned: Record<V2Program, { pubkey: PublicKey; data: Buffer }[]> = {} as any;
  for (const p of V2_PROGRAMS) {
    const r = await conn.getProgramAccounts(new PublicKey(IDS[p]), { commitment: "confirmed" });
    owned[p] = r.map((x) => ({ pubkey: x.pubkey, data: Buffer.from(x.account.data) }));
    const kinds: Record<string, number> = {};
    for (const a of owned[p]) {
      let k = accountKind(a.data) as string | null;
      if (!k && a.data.length === INS_POOL_SIZE && a.data.readUInt32LE(0) === MAGIC_INS_POOL) k = "insPool";
      if (!k && a.data.length === MODULE_INS_RECEIPT_SIZE && a.data.readUInt32LE(0) === MAGIC_INS_RECEIPT) k = "moduleInsReceipt";
      if (!k) k = `unknown(${a.data.length} B, magic 0x${a.data.length >= 4 ? a.data.readUInt32LE(0).toString(16) : "?"})`;
      kinds[`${k}:${a.data.length}`] = (kinds[`${k}:${a.data.length}`] ?? 0) + 1;
    }
    out.accounts[p] = kinds;
    say(`  ${p} owns ${owned[p].length} accounts: ${Object.entries(kinds).map(([k, n]) => `${n} x ${k}`).join(", ") || "none"}`);
  }

  // ---- core: markets
  const P = new PublicKey(IDS.percolator);
  const mkts = new Map<string, Market>();
  for (const a of owned.percolator) if (accountKind(a.data) === "market") mkts.set(a.pubkey.toBase58(), parseMarket(a.data));
  for (const a of owned.percolator) if (accountKind(a.data) === "dex") { const d = parseDex(a.data); say(`  DEX ${a.pubkey.toBase58()} (${label(a.pubkey.toBase58())}): V $${U(d.vaultBalance)} = C $${U(d.totalCapital)} + I $${U(d.totalInsurance)} + R $${U(d.totalResidual)} + F $${U(d.totalRewards)} + B $${U((d as any).totalBuffer ?? 0n)}; nextMarketId ${d.nextMarketId}`); }
  for (const [k, m] of mkts) {
    const reducedL = m.oiLong < m.rawBasisLong, reducedS = m.oiShort < m.rawBasisShort;
    const live = m.status === STATUS.ACTIVE || m.status === STATUS.WINDDOWN;
    out.markets[k] = { label: label(k), marketId: m.marketId.toString(), status: m.statusName, imBps: m.imBps.toString(), mmBps: m.mmBps.toString(), liqFeeBps: m.liqFeeBps.toString(), tradeFeeBps: m.tradeFeeBps.toString(), maxMoveBps: m.maxMoveBps.toString(), minMm: m.minMm.toString(), markPrice: m.markPrice.toString(),
      oiLong: m.oiLong.toString(), oiShort: m.oiShort.toString(), rawBasisLong: m.rawBasisLong.toString(), rawBasisShort: m.rawBasisShort.toString(), adlLong: m.adlLong.toString(), adlShort: m.adlShort.toString(), reducedLong: reducedL, reducedShort: reducedS,
      insurance: m.insurance.toString(), insFronted: m.insFronted.toString(), maxFrontBps: m.maxFrontBps.toString(), buffer: (m.buffer ?? 0n).toString(), bufferAuth: m.bufferAuth?.toBase58() ?? null, insuranceAuth: m.insuranceAuth?.toBase58() ?? null, realizedPool: m.realizedPool.toString(), totalPosPnl: m.totalPosPnl.toString(), rewardAccrued: m.rewardAccrued.toString(), activeLegs: m.activeLegs.toString(), fundingCfg: m.fundingCfg.toString(), oracleAuth: m.oracleAuth.toBase58() };
    say(`  MARKET ${k} id ${m.marketId} (${label(k)}) ${m.statusName}: IM ${m.imBps} / MM ${m.mmBps} bps, mark ${m.markPrice}; long oi ${m.oiLong} raw ${m.rawBasisLong} adl ${m.adlLong}${reducedL ? " REDUCED" : ""}; short oi ${m.oiShort} raw ${m.rawBasisShort} adl ${m.adlShort}${reducedS ? " REDUCED" : ""}; I $${U(m.insurance)} fronted $${U(m.insFronted)} B $${U(m.buffer ?? 0n)} R $${U(m.realizedPool)} F $${U(m.rewardAccrued)} P+ $${U(m.totalPosPnl)}; legs ${m.activeLegs}`);
    if (live && (reducedL || reducedS)) problem(`market ${k} id ${m.marketId} has an ADL-reduced side: the 42efdfa margin / K arithmetic differs for its legs`);
  }

  // ---- core: portfolios and their legs
  for (const a of owned.percolator) {
    if (accountKind(a.data) !== "portfolio") continue;
    const f = parsePortfolio(a.data), k = a.pubkey.toBase58();
    const rows: any[] = [];
    for (const l of f.legs) {
      const m = mkts.get(l.market.toBase58());
      if (!m) { problem(`portfolio ${k} leg ${l.index}: market ${l.market.toBase58()} is not an account of the program`); continue; }
      if (l.side === SIDE.FLAT || l.rawBasis === 0n) { rows.push({ leg: l.index, market: l.market.toBase58(), side: l.sideName, rawBasis: l.rawBasis.toString(), posPnl: l.posPnl.toString(), lockedMm: l.lockedMm.toString(), cachedMm: l.cachedMm.toString() }); continue; }
      const s = sideOf(m, l.side);
      const oldEff = legEffQtyBy("adlFloor", l.rawBasis, s), newEff = legEffQtyBy("exactCeil", l.rawBasis, s);
      const oldMm = legMarginBy("adlFloor", l.rawBasis, s, m.markPrice, m.mmBps, m.minMm), newMm = legMarginBy("exactCeil", l.rawBasis, s, m.markPrice, m.mmBps, m.minMm);
      const oldIm = legMarginBy("adlFloor", l.rawBasis, s, m.markPrice, m.imBps, m.minMm), newIm = legMarginBy("exactCeil", l.rawBasis, s, m.markPrice, m.imBps, m.minMm);
      const live = m.status === STATUS.ACTIVE;
      const d3 = live && liquidationHitsAdlMin(m, l.side === SIDE.LONG ? "long" : "short", l.rawBasis, GUARD);
      rows.push({ leg: l.index, market: l.market.toBase58(), marketId: l.marketId.toString(), side: l.sideName, rawBasis: l.rawBasis.toString(), eff08abab6: oldEff.toString(), eff42efdfa: newEff.toString(), cachedMm: l.cachedMm.toString(), cachedIm: l.cachedIm.toString(), mm08abab6: oldMm.toString(), mm42efdfa: newMm.toString(), im08abab6: oldIm.toString(), im42efdfa: newIm.toString(), lockedMm: l.lockedMm.toString(), posPnl: l.posPnl.toString(), sameMargin: oldMm === newMm && oldIm === newIm && oldEff === newEff, fullCloseBankruptWouldWindDown42efdfa: d3 });
      if (oldMm !== newMm || oldIm !== newIm || oldEff !== newEff) problem(`portfolio ${k} leg on market ${m.marketId}: 08abab6 eff ${oldEff} MM ${oldMm} IM ${oldIm} -> 42efdfa eff ${newEff} MM ${newMm} IM ${newIm}`);
    }
    const open = rows.filter((r) => r.eff42efdfa !== undefined);
    out.portfolios[k] = { label: label(k), owner: f.owner.toBase58(), capital: f.capital.toString(), totalLockedMm: f.totalLockedMm.toString(), totalMm: f.totalMm.toString(), totalIm: f.totalIm.toString(), matcherCtx: f.matcherCtx.toBase58(), legs: rows };
    if (f.capital > 0n || f.totalLockedMm > 0n || rows.length) {
      say(`  PORTFOLIO ${k} (${label(k)}) owner ${f.owner.toBase58()}: capital $${U(f.capital)} locked $${U(f.totalLockedMm)} MM $${U(f.totalMm)} IM $${U(f.totalIm)}; ${rows.length} leg slot(s), ${open.length} open`);
      for (const r of open) say(`      market ${r.marketId} ${r.side} raw ${r.rawBasis}: eff ${r.eff08abab6} -> ${r.eff42efdfa}; MM cached ${r.cachedMm}, 08abab6 now ${r.mm08abab6}, 42efdfa now ${r.mm42efdfa}; IM cached ${r.cachedIm}, 08abab6 ${r.im08abab6}, 42efdfa ${r.im42efdfa}${r.sameMargin ? " (SAME)" : " (DIFFERENT)"}; bankrupt full close under 42efdfa: ${r.fullCloseBankruptWouldWindDown42efdfa ? "market -> WINDDOWN (D3)" : "ADL as today"}`);
    }
  }

  // ---- adapter cfgs
  for (const a of owned.oracle_adapter) {
    const k = a.pubkey.toBase58();
    if (accountKind(a.data) !== "adapterCfg") { out.adapters[k] = { size: a.data.length, kind: "unknown" }; continue; }
    const c = parseAdapterConfig(a.data);
    const ok = !c.hybridAfterHours || a.data.length === 328;
    out.adapters[k] = { label: label(k), size: a.data.length, feedType: c.feedType, flags: c.flags, hybrid: c.hybridAfterHours, ewmaAlphaBps: c.ewmaAlphaBps.toString(), market: c.market.toBase58(), cranksUnder42efdfa: ok };
    say(`  ADAPTER ${k} (${label(k)}): ${a.data.length} B, feedType ${c.feedType}, flags 0b${c.flags.toString(2)}, hybrid ${c.hybridAfterHours}, ewmaAlpha ${c.ewmaAlphaBps}, market ${c.market.toBase58()} -> 42efdfa crank ${ok ? "accepts it (312 B, not hybrid)" : "REFUSES it (hybrid needs 328 B)"}`);
    if (!ok) problem(`adapter cfg ${k} is hybrid at ${a.data.length} B: every 42efdfa crank fails InvalidAccountData`);
  }

  // ---- OracleAmm ctxs: the c1edaff matcher changes (a) what a slot does BEFORE its first authenticated fill
  // (lastQuoteSlot == 0) and (b) the inventory-skew rebate of a REDUCING fill while the market is ADL-reduced
  out.ammCtxs = {};
  for (const a of owned.oracle_amm_matcher) {
    if (accountKind(a.data) !== "oracleAmmCtx") continue;
    const c = parseOracleAmmCtx(a.data), k = a.pubkey.toBase58();
    const slots = c.slots.filter((x) => x.marketId !== 0n || x.maxInvQty !== 0n).map((x) => ({ marketId: x.marketId.toString(), maxInvQty: x.maxInvQty.toString(), maxFillQty: x.maxFillQty.toString(), lastQuoteSlot: x.lastQuoteSlot.toString(), lastFeedPrice: x.lastFeedPrice.toString(), volEwmaBps: x.volEwmaBps.toString(), hadAFill: x.lastQuoteSlot !== 0n }));
    out.ammCtxs[k] = { label: label(k), size: a.data.length, lpPfl: c.lpPfl?.toBase58() ?? null, paused: (c as any).paused ?? null, baseSpreadBps: c.baseSpreadBps.toString(), reduceSpreadBps: c.reduceSpreadBps.toString(), maxSkewBps: c.maxSkewBps.toString(), ewmaDecaySlots: c.ewmaDecaySlots.toString(), slots };
    say(`  AMM CTX ${k} (${label(k)}): LP ${c.lpPfl?.toBase58() ?? "unpinned"}, base ${c.baseSpreadBps} / reduce ${c.reduceSpreadBps} / maxSkew ${c.maxSkewBps} bps, ewmaDecaySlots ${c.ewmaDecaySlots}; ${slots.map((x) => `market ${x.marketId}: lastQuoteSlot ${x.lastQuoteSlot}${x.hadAFill ? "" : " (NO FILL YET: the c1edaff first-fill rule applies)"} lastFeedPrice ${x.lastFeedPrice} vol ${x.volEwmaBps}`).join("; ")}`);
  }

  // ---- reward cfgs
  for (const a of owned.reward_module) {
    if (accountKind(a.data) !== "rewardCfg") continue;
    const c = parseRewardCfg(a.data), k = a.pubkey.toBase58();
    const toks = [["quoteVault", c.quoteVault], ["targetEscrow", c.targetEscrow], ...(c.burnMode === 1 ? [["burnSinkTok", c.burnSinkTok]] : [])] as [string, PublicKey][];
    const infos = await conn.getMultipleAccountsInfo([c.targetMint, ...toks.map((t) => t[1])], "confirmed");
    const mint = infos[0]!;
    const freeze = mint.data.readUInt32LE(46) !== 0;
    const tokRows = toks.map(([n, key], i) => { const d = infos[i + 1]?.data; return { name: n, key: key.toBase58(), delegate: d ? d.readUInt32LE(72) !== 0 : null, closeAuthority: d ? d.readUInt32LE(129) !== 0 : null, amount: d ? d.readBigUInt64LE(64).toString() : null }; });
    out.rewardCfgs[k] = { label: label(k), burnMode: c.burnMode, market: c.market.toBase58(), targetMint: c.targetMint.toBase58(), targetMintFreezeAuthority: freeze, activeEpoch: c.activeEpochAcc?.toBase58() ?? null, activeQuote: c.activeQuote.toString(), rolloverQuote: c.rolloverQuote.toString(), pendingClaims: c.pendingClaims.toString(), tokenAccounts: tokRows };
    say(`  REWARD CFG ${k} (${label(k)}): burnMode ${c.burnMode}, target mint ${c.targetMint.toBase58()} (freeze authority ${freeze}), active epoch ${c.activeEpochAcc?.toBase58() ?? "none"}, activeQuote ${c.activeQuote} rollover ${c.rolloverQuote} pendingClaims ${c.pendingClaims}; ${tokRows.map((t) => `${t.name} delegate ${t.delegate} closeAuth ${t.closeAuthority}`).join("; ")}`);
  }

  // ---- insurance module pools and receipts
  const INSM = new PublicKey(IDS.insurance_module);
  for (const a of owned.insurance_module) {
    const k = a.pubkey.toBase58();
    if (a.data.length === INS_POOL_SIZE && a.data.readUInt32LE(0) === MAGIC_INS_POOL) {
      const pl = parseInsPool(a.data), seeds = insPoolSeedsOf(INSM, pl.market, a.pubkey, pl.cooldownSlots), m = mkts.get(pl.market.toBase58());
      out.insPools[k] = { label: label(k), market: pl.market.toBase58(), marketStatus: m?.statusName ?? null, seeds, cooldownSlots: pl.cooldownSlots.toString(), totalShares: pl.totalShares.toString(), insurance: m?.insurance.toString() ?? null };
      say(`  INS POOL ${k} (${label(k)}): market ${pl.market.toBase58()} (${m?.statusName ?? "?"}), seeds ${seeds}, cooldown ${pl.cooldownSlots}, totalShares ${pl.totalShares}, market insurance $${m ? U(m.insurance) : "?"}`);
      if (seeds !== "cooldown" && m && m.insurance > 10_000n) problem(`insurance pool ${k} is a ${seeds} pool with $${U(m.insurance)} behind it`);
    } else if (a.data.length === MODULE_INS_RECEIPT_SIZE && a.data.readUInt32LE(0) === MAGIC_INS_RECEIPT) {
      const r = parseModuleInsReceipt(a.data), tail = a.data.readBigUInt64LE(80);
      out.insReceipts[k] = { label: label(k), pool: r.pool.toBase58(), owner: r.owner.toBase58(), shares: r.shares.toString(), lastDepositBucket: r.lastDepositBucket, bytes80: tail.toString() };
      say(`  INS RECEIPT ${k} (${label(k)}): pool ${r.pool.toBase58()} owner ${r.owner.toBase58()} shares ${r.shares}, lastDepositBucket ${r.lastDepositBucket} (slot ~${BigInt(r.lastDepositBucket) << 4n}), bytes 80..87 = ${tail} (42efdfa reads them as lastDepositSlot; only matters when the pool's cooldown > 0)`);
    }
  }
  // receipts on pools with a cooldown: 42efdfa reads lastDepositSlot @80 = 0 for a receipt written by older code -> no cooldown left
  for (const [k, r] of Object.entries<any>(out.insReceipts)) { const pl = out.insPools[r.pool]; if (pl && pl.cooldownSlots !== "0" && r.bytes80 === "0" && r.shares !== "0") problem(`receipt ${k}: pool cooldown ${pl.cooldownSlots} but lastDepositSlot 0 under 42efdfa (its cooldown is skipped once)`); }

  say(out.problems.length ? `${out.problems.length} finding(s) that change behaviour under 42efdfa` : "no live account is read differently by the 42efdfa code");
  fs.mkdirSync(OUT.replace(/\/[^/]+$/, ""), { recursive: true });
  writeManifest(OUT, out);
  say(`-> ${OUT}`);
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e))); process.exit(1); });
