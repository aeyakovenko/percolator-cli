/**
 * MAINNET, READ-ONLY (getAccountInfo / getProgramAccounts; no keypair is loaded, no transaction is built): what an
 * in-place upgrade of oracle_adapter and reward_module from c1edaff to percolator-lean 2e5f160 would meet.
 *   npx tsx scripts/_lean-2e5f160-mainnet-readonly.ts [manifest] [out.json]
 *   - the five programs: deployed code (revision by hash), code space vs the 2e5f160 ELF;
 *   - F3 (InitAdapter refuses maxFeedAge > 9000): EVERY account the adapter owns — size, feed type, the stored
 *     maxFeedAge (parser and the raw u64 at the Lean offset 104), hybrid flag;
 *   - F7 (StartEpoch rejects ceil(pot * reserveRateE6 / 1e6) > 2^62 - 1): EVERY reward cfg the module owns — the rate,
 *     rollover, the market's rewardAccrued, the active epoch and its stored virtBids, and the pot at which StartEpoch
 *     would fail at the stored rate, after n doublings, and at MAX_RATE_E6.
 */
import fs from "fs";
import crypto from "crypto";
import { PublicKey } from "@solana/web3.js";
import {
  maskSecrets, accountKind, parseMarket, parseAdapterConfig, parseRewardCfg, parseEpochState, V2_CODE_BY_REV, V2_PROGRAMS, type V2Program,
} from "../src/lean/index.js";
import { rewardVirtBids, rewardVirtBidsRejected, REWARD_MAX_VIRT_BIDS } from "../src/lean/reward-module.js";
import { HOME, makeConn, readManifest, programCodeHash } from "./_r4-eth-lib.js";

const MANI = process.argv[2] ?? "lean-mainnet-v4.json", OUT = process.argv[3] ?? "lean-devnet/2e5f160/proof/mainnet-readonly.json";
const mani = readManifest(MANI);
const conn = makeConn(process.env.MAINNET_RPC_URL ?? `https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`);
const lines: string[] = [];
const say = (l: string) => { const m = maskSecrets(l); lines.push(m); console.log(m); };
const IDS: Record<V2Program, string> = { percolator: mani.percolator, oracle_adapter: mani.oracleAdapter, reward_module: mani.rewardModule, insurance_module: mani.insuranceModule, oracle_amm_matcher: mani.oracleAmmMatcher };
const NEW = V2_CODE_BY_REV["2e5f160"], MAX_ORACLE_STALENESS = 9_000n, MAX_RATE_E6 = 1_000_000_000_000n, E6 = 1_000_000n, U64 = (1n << 64n) - 1n;
const label = (k: string): string => {
  const hit: string[] = [];
  const walk = (o: any, path: string) => { if (typeof o === "string") { if (o === k) hit.push(path); } else if (o && typeof o === "object") for (const [n, v] of Object.entries(o)) if (n !== "signatures" && n !== "fills") walk(v, path ? `${path}.${n}` : n); };
  walk(mani, "");
  return hit.length ? hit.slice(0, 2).join(" = ") : "NOT IN THE MANIFEST";
};
/** the largest pot StartEpoch accepts at `rate` under 2e5f160 (capped at u64: the pot is a u64) */
const maxPot = (rate: bigint): bigint => { const p = (REWARD_MAX_VIRT_BIDS * E6) / rate; return p > U64 ? U64 : p; };

(async () => {
  if ((await conn.getGenesisHash()) !== "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d") throw new Error("not mainnet-beta");
  const slot = await conn.getSlot("confirmed");
  say(`mainnet (READ-ONLY) @slot ${slot}, manifest ${MANI} (round ${mani.round}, commit ${mani.commit}); candidate 2e5f160`);
  const out: any = { readAt: new Date().toISOString(), slot, cluster: "mainnet-beta", readOnly: true, manifest: MANI, candidate: "2e5f160", programs: {}, adapters: {}, rewardCfgs: {}, problems: [] as string[] };
  const problem = (s: string) => { out.problems.push(s); say(`  PROBLEM ${s}`); };

  for (const p of V2_PROGRAMS) {
    const id = new PublicKey(IDS[p]);
    const pa = await conn.getAccountInfo(id, "confirmed");
    const pdKey = new PublicKey(pa!.data.subarray(4, 36)), pd = await conn.getAccountInfo(pdKey, "confirmed");
    const code = Buffer.from(pd!.data).subarray(45);
    let end = code.length; while (end > 0 && code[end - 1] === 0) end--;
    const liveRev = Object.entries(V2_CODE_BY_REV).filter(([, t]) => crypto.createHash("sha256").update(code.subarray(0, t[p].len)).digest("hex") === t[p].sha256 && code.subarray(t[p].len).every((x) => x === 0)).map(([r]) => r);
    const h = (await programCodeHash(conn, id, liveRev.length ? V2_CODE_BY_REV[liveRev[0] as keyof typeof V2_CODE_BY_REV][p].len : end))!;
    const need = NEW[p].len - h.codeLen, same = h.sha256 === NEW[p].sha256;
    out.programs[p] = { id: id.toBase58(), programData: pdKey.toBase58(), sha256: h.sha256, liveRevs: liveRev, codeSpace: h.codeLen, lastDeploySlot: Number(Buffer.from(pd!.data).readBigUInt64LE(4)), upgradeAuthority: h.authority, new: NEW[p], sameElf: same, extendBy: need > 0 ? need : 0 };
    say(`  ${p.padEnd(18)} ${id.toBase58()} live ${h.sha256.slice(0, 8)}… (${liveRev.join(" = ") || "UNKNOWN"}) code space ${h.codeLen} B; 2e5f160 ELF ${NEW[p].len} B ${NEW[p].sha256.slice(0, 8)}… -> ${same ? "IDENTICAL (no upgrade)" : need > 0 ? `ExtendProgram by ${need} B first` : `UPGRADE, fits (${-need} B spare)`}; upgrade authority ${h.authority}`);
    if (!liveRev.includes("c1edaff")) problem(`${p} does not run the c1edaff ELF`);
  }

  // ---- F3: every account the adapter owns
  const adapters = await conn.getProgramAccounts(new PublicKey(IDS.oracle_adapter), { commitment: "confirmed" });
  say(`F3 — oracle_adapter owns ${adapters.length} accounts; InitAdapter of 2e5f160 refuses maxFeedAge > ${MAX_ORACLE_STALENESS} (never re-checked afterwards)`);
  for (const a of adapters) {
    const k = a.pubkey.toBase58(), d = Buffer.from(a.account.data);
    if (accountKind(d) !== "adapterCfg") { out.adapters[k] = { size: d.length, kind: "unknown" }; problem(`adapter account ${k}: ${d.length} B, not an adapter cfg the client knows`); continue; }
    const c = parseAdapterConfig(d), raw = d.readBigUInt64LE(104), above = c.maxFeedAge > MAX_ORACLE_STALENESS;
    out.adapters[k] = { label: label(k), size: d.length, feedType: c.feedType, maxFeedAge: c.maxFeedAge.toString(), rawU64At104: raw.toString(), maxConfBps: c.maxConfBps.toString(), fundingBpsPerStep: c.fundingBpsPerStep.toString(), hybrid: c.hybridAfterHours, market: c.market.toBase58(), aboveNewCap: above };
    say(`  ADAPTER ${k} (${label(k)}): ${d.length} B, feedType ${c.feedType}${c.feedType === 1 ? " (Pyth: seconds)" : " (slots)"}, maxFeedAge ${c.maxFeedAge} (raw @104 ${raw}), maxConf ${c.maxConfBps} bps, fundingBpsPerStep ${c.fundingBpsPerStep}, hybrid ${c.hybridAfterHours} -> ${above ? "ABOVE the new init cap (still cranks: Crank does not re-check)" : "within the new cap"}`);
    if (raw !== c.maxFeedAge) problem(`adapter cfg ${k}: parser maxFeedAge ${c.maxFeedAge} != raw u64 @104 ${raw}`);
    if (above) problem(`adapter cfg ${k}: maxFeedAge ${c.maxFeedAge} > ${MAX_ORACLE_STALENESS} (a re-init with the same parameters would be refused)`);
    if (d.length !== 312 || c.hybridAfterHours) problem(`adapter cfg ${k}: ${d.length} B hybrid ${c.hybridAfterHours}`);
  }

  // ---- F7: every reward cfg the module owns
  const rew = await conn.getProgramAccounts(new PublicKey(IDS.reward_module), { commitment: "confirmed" });
  const cfgs = rew.filter((a) => accountKind(Buffer.from(a.account.data)) === "rewardCfg");
  say(`F7 — reward_module owns ${rew.length} accounts, ${cfgs.length} reward cfgs; StartEpoch of 2e5f160 fails (103 invalidParams) when ceil(pot * reserveRateE6 / 1e6) > 2^62 - 1 = ${REWARD_MAX_VIRT_BIDS}; at MAX_RATE_E6 that is a pot above ${maxPot(MAX_RATE_E6)} quote atoms`);
  let worst = 0n;
  for (const a of cfgs) {
    const k = a.pubkey.toBase58(), c = parseRewardCfg(Buffer.from(a.account.data));
    const ma = await conn.getAccountInfo(c.market, "confirmed");
    let accrued = 0n, mStatus = "closed / not a Market";
    if (ma && ma.owner.toBase58() === IDS.percolator && accountKind(Buffer.from(ma.data)) === "market") { const m = parseMarket(Buffer.from(ma.data)); accrued = m.rewardAccrued; mStatus = m.statusName; }
    const pot = c.rolloverQuote + accrued, v = (pot * c.reserveRateE6 + E6 - 1n) / E6, rejected = rewardVirtBidsRejected(pot, c.reserveRateE6);
    // how many healthy epochs in a row (each at most doubles the rate) until the CURRENT pot would be rejected
    let dbl = 0, r = c.reserveRateE6; while (r < MAX_RATE_E6 && !rewardVirtBidsRejected(pot, r)) { r = r * 2n > MAX_RATE_E6 ? MAX_RATE_E6 : r * 2n; dbl++; }
    const atMax = rewardVirtBidsRejected(pot, MAX_RATE_E6);
    let active: any = null;
    if (c.activeEpochAcc) { const ea = await conn.getAccountInfo(c.activeEpochAcc, "confirmed"); if (ea) { const e = parseEpochState(Buffer.from(ea.data)); active = { epoch: c.activeEpochAcc.toBase58(), epochId: e.epochId.toString(), quotePot: e.quotePot.toString(), virtBids: e.virtBids.toString(), endSlot: e.endSlot.toString(), settled: e.settled, wouldBeRejectedNow: rewardVirtBidsRejected(e.quotePot, c.reserveRateE6) }; } }
    if (v > worst) worst = v;
    out.rewardCfgs[k] = { label: label(k), market: c.market.toBase58(), marketStatus: mStatus, quoteMint: c.quoteMint.toBase58(), quoteDecimals: c.quoteDecimals, reserveRateE6: c.reserveRateE6.toString(), minBatchQuote: c.minBatchQuote.toString(), epochSlots: c.epochSlots.toString(), activeEpochId: c.activeEpochId.toString(), activeQuote: c.activeQuote.toString(), rolloverQuote: c.rolloverQuote.toString(), marketRewardAccrued: accrued.toString(), pot: pot.toString(), virtBidsNow: v.toString(), virtBidsOldCode: rewardVirtBids(pot, c.reserveRateE6).toString(), rejectedNow: rejected, maxPotAtStoredRate: maxPot(c.reserveRateE6).toString(), maxPotAtMaxRate: maxPot(MAX_RATE_E6).toString(), rejectedAtMaxRate: atMax, doublingsToMaxRate: dbl, active };
    say(`  REWARD ${k} (${label(k)}): market ${c.market.toBase58().slice(0, 8)}… ${mStatus}, quote ${c.quoteDecimals} dec, reserveRateE6 ${c.reserveRateE6}, rollover ${c.rolloverQuote} + rewardAccrued ${accrued} = pot ${pot} atoms (minBatch ${c.minBatchQuote}); Q*r = ${pot * c.reserveRateE6}, virtBids ${v} (old code: ${rewardVirtBids(pot, c.reserveRateE6)}) -> ${rejected ? "REJECTED" : "accepted, same value"}; largest pot accepted at this rate ${maxPot(c.reserveRateE6)}${maxPot(c.reserveRateE6) === U64 ? " (any u64)" : ""}, at MAX_RATE ${maxPot(MAX_RATE_E6)} (this pot there: ${atMax ? "REJECTED" : "accepted"}); cfg.activeQuote ${c.activeQuote} (${c.activeQuote > 0n ? "an epoch is OPEN" : "no open epoch"}); epoch account on file ${active ? `#${active.epochId} settled ${active.settled} pot ${active.quotePot} virtBids ${active.virtBids} (stored at its StartEpoch, never recomputed)` : `none (last id ${c.activeEpochId})`}`);
    if (rejected) problem(`reward cfg ${k}: StartEpoch of the current pot would be rejected`);
    if (atMax) problem(`reward cfg ${k}: the current pot would be rejected at MAX_RATE_E6`);
  }
  out.f7 = { maxVirtBids: REWARD_MAX_VIRT_BIDS.toString(), largestVirtBidsOfAnyLivePot: worst.toString(), headroomFactor: worst > 0n ? (REWARD_MAX_VIRT_BIDS / worst).toString() : "infinite (every pot is 0)", maxPotAtMaxRate: maxPot(MAX_RATE_E6).toString() };
  say(`F7 summary: the largest ceil(Q*r/1e6) of any live pot is ${worst}; the bound is ${REWARD_MAX_VIRT_BIDS}${worst > 0n ? ` (${REWARD_MAX_VIRT_BIDS / worst}x above)` : ""}`);
  say(`${out.problems.length} problem(s)`);
  fs.mkdirSync(OUT.replace(/\/[^/]*$/, ""), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1) + "\n");
  fs.writeFileSync(OUT.replace(/\.json$/, ".txt"), lines.join("\n") + "\n");
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e))); process.exit(1); });
