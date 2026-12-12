// READ-ONLY mainnet scan for REPORT-final.txt (sends nothing, signs nothing). It instantiates the hypotheses of the
// upstream exit theorems against the REAL frozen mainnet state (lean-mainnet-v8.json, round 11):
//   - how many DEXes the core program holds (#80 multi-DEX scope),
//   - the bucket-sum / conservation invariant of the DEX (#78 TypedChainBucketSumsConserved; the DEX predates the last
//     in-place core upgrade, so the "from genesis" theorems do not cover the real history -- this checks the state),
//   - our holdings and the exact parameters the exit theorems are conditional on (vault withdrawDelaySlots, LP legs,
//     pool delays, pending requests, reward-module bids).
//   npx tsx lean-devnet/burn-verify-db65e9d/mainnet-readonly-final-state.ts
import { Connection, PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE } from "../../src/lean/constants.js";
import { parseDex, parseMarket, parsePortfolio, checkDexInvariants, parseRewardCfg, parseEpochState, parseBidReceipt } from "../../src/lean/parsers.js";
import { parsePvVault, parsePvReceipt, PV_RECEIPT_SIZE } from "../../src/lean/percolator-vault.js";
import { parseInsPool, parseModuleInsReceipt } from "../../src/lean/insurance-module.js";

const RPC = process.env.MAINNET_READ_RPC ?? "https://api.mainnet-beta.solana.com";
const conn = new Connection(RPC, "confirmed");
const m = JSON.parse(readFileSync(new URL("../../lean-mainnet-v8.json", import.meta.url), "utf8"));
const P = m.programs;
const CORE = new PublicKey(P.percolator.id);
const VAULT_PROG = new PublicKey(P.percolator_vault.id);
const REW = new PublicKey(P.reward_module.id);
const usd = (x: bigint) => `${x / 1_000_000n}.${(x % 1_000_000n).toString().padStart(6, "0")}`;
let bad = 0;
const ok = (c: boolean, s: string) => { if (!c) bad++; console.log(`  ${c ? "OK  " : "FAIL"} ${s}`); };

async function acc(k: string | PublicKey) {
  const a = await conn.getAccountInfo(new PublicKey(k));
  if (!a) throw new Error(`missing account ${k}`);
  return a;
}

async function main() {
  const genesis = await conn.getGenesisHash();
  const slot = await conn.getSlot("confirmed");
  console.log(`RPC genesis ${genesis} (mainnet-beta = 5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d), slot ${slot}, ${new Date().toISOString()}`);

  console.log("\n[#80 scope] DEX accounts of the core program (getProgramAccounts, dataSize 136)");
  const dexes = await conn.getProgramAccounts(CORE, { filters: [{ dataSize: DEX_SIZE }] });
  for (const d of dexes) console.log(`  dex ${d.pubkey.toBase58()}${d.pubkey.toBase58() === m.dex ? "  (ours)" : "  (FOREIGN)"}`);
  ok(dexes.length >= 1, `${dexes.length} DEX(es); a foreign DEX is outside VaultScopedTrace but inside #80's MultiDexHistory`);

  console.log("\n[#78 bucket sums at the CURRENT state] markets + portfolios of our DEX, SPL vault balance");
  const dexKey = new PublicKey(m.dex);
  const dex = parseDex((await acc(dexKey)).data);
  const mk = await conn.getProgramAccounts(CORE, { filters: [{ dataSize: MARKET_SIZE }, { memcmp: { offset: 16, bytes: dexKey.toBase58() } }] });
  const pf = await conn.getProgramAccounts(CORE, { filters: [{ dataSize: PORTFOLIO_SIZE }] });
  const markets = mk.map((x) => parseMarket(x.account.data)).filter((x) => x.dex.equals(dexKey));
  const portfolios = pf.map((x) => ({ key: x.pubkey, p: (() => { try { return parsePortfolio(x.account.data); } catch { return null; } })() }))
    .filter((x) => x.p && x.p.dex.equals(dexKey)) as { key: PublicKey; p: ReturnType<typeof parsePortfolio> }[];
  const splBal = BigInt((await conn.getTokenAccountBalance(dex.vault)).value.amount);
  console.log(`  ${markets.length} markets, ${portfolios.length} live portfolios (of ${pf.length} portfolio-sized accounts), SPL vault ${usd(splBal)}`);
  console.log(`  V ${usd(dex.vaultBalance)} = C ${usd(dex.totalCapital)} + I ${usd(dex.totalInsurance)} + R ${usd(dex.totalResidual)} + F ${usd(dex.totalRewards)} + B ${usd(dex.totalBuffer)}`);
  const rep = checkDexInvariants(dex, splBal, markets, portfolios.map((x) => x.p));
  ok(rep.ok, `checkDexInvariants (V == SPL, C+I+R+F+B == V, Σ(capital+lockedMm) == C, ΣI == I, ΣR == R, ΣF == F, ΣB == B, per-market OI, per-portfolio leg sums)${rep.ok ? "" : ": " + rep.problems.join("; ")}`);
  for (const x of markets) console.log(`  market ${x.marketId} ${x.statusName} I ${usd(x.insurance)} insFronted ${usd(x.insFronted)} B ${usd(x.buffer)} F ${usd(x.rewardAccrued)} R ${usd(x.realizedPool)} oiL ${x.oiLong} oiS ${x.oiShort} activeLegs ${x.activeLegs} lastOracleSlot ${x.lastOracleSlot} (age ${BigInt(slot) - x.lastOracleSlot}) maxStaleness ${x.maxStaleness}`);

  console.log("\n[our core portfolios] cross prize + canary: open legs => outside FlatNonDelegatedPortfolioAt until closed");
  for (const [name, key] of [["cross", m.prizes.cross.portfolio], ["canary", m.canary.portfolio], ["vault LP (AMM)", m.ammVault.lpPortfolio]] as const) {
    const x = portfolios.find((y) => y.key.toBase58() === key);
    if (!x) { console.log(`  ${name} ${key}: not a live portfolio`); continue; }
    const p = x.p;
    const legs = p.legs.map((l) => `m${l.marketId}:${l.sideName}${l.side ? ` basis ${l.rawBasis}` : ""}`).join(", ");
    console.log(`  ${name} ${key}: capital ${usd(p.capital)} lockedMm ${usd(p.totalLockedMm)} totalIm ${usd(p.totalIm)} totalMm ${usd(p.totalMm)} active legs ${p.legs.length} [${legs}] matcherCtx ${p.matcherCtx.equals(PublicKey.default) ? "0" : p.matcherCtx.toBase58()}`);
  }

  console.log("\n[vault] PercolatorVault state (TypedVaultWithdrawFinal needs withdrawDelaySlots = 0, n = 11 and all 8 LP legs inactive)");
  const v = parsePvVault((await acc(m.ammVault.vault.state)).data);
  console.log(`  lockupSlots ${v.lockupSlots} withdrawDelaySlots ${v.withdrawDelaySlots} totalShares ${v.totalShares} totalPendingShares ${v.totalPendingShares} depositCap ${v.depositCap}`);
  ok(v.withdrawDelaySlots === 0n, `withdrawDelaySlots == 0 (hypothesis B1Hyp.hdel of handleWithdrawVault_flat_exists); immutable (no admin)`);
  const recs = await conn.getProgramAccounts(VAULT_PROG, { filters: [{ dataSize: PV_RECEIPT_SIZE }, { memcmp: { offset: 8, bytes: m.ammVault.vault.state } }] });
  for (const r of recs) {
    try {
      const x = parsePvReceipt(r.account.data);
      console.log(`  receipt ${r.pubkey.toBase58()}${r.pubkey.toBase58() === m.ammVault.vault.receipt ? " (ours)" : ""}: shares ${x.shares} pending ${x.pendingWithdrawShares} unlock ${x.withdrawUnlockSlot} exitCap ${x.exitCapPayout} lastDeposit ${x.lastDepositSlot}`);
    } catch (e) { console.log(`  receipt ${r.pubkey.toBase58()}: ${(e as Error).message}`); }
  }

  console.log("\n[pools] insurance (kind 0) + buffer (kind 1) pools and our receipts");
  for (const [sym, e] of Object.entries<any>(m.markets)) {
    for (const [kind, pool, rec] of [["ins", e.insPool, e.insReceipt], ["buf", e.bufPool, e.bufReceipt]] as const) {
      const pl = parseInsPool((await acc(pool)).data);
      let rs = "receipt missing/closed";
      try { const r = parseModuleInsReceipt((await acc(rec)).data); rs = `our shares ${r.shares} pending ${r.pendingWithdrawShares} unlock ${r.withdrawUnlockSlot} exitCap ${r.exitCapPayout}`; } catch (err) { rs = (err as Error).message; }
      console.log(`  ${sym} ${kind} pool ${pool}: kind ${pl.poolKind} cooldown ${pl.cooldownSlots} withdrawDelay ${pl.withdrawDelaySlots} totalShares ${pl.totalShares} | ${rs}`);
    }
  }

  console.log("\n[reward module] configs / epochs / bid receipts owned by the reward program");
  const rew = await conn.getProgramAccounts(REW);
  const sizes = new Map<number, number>();
  for (const r of rew) sizes.set(r.account.data.length, (sizes.get(r.account.data.length) ?? 0) + 1);
  console.log(`  ${rew.length} accounts; by size: ${[...sizes].map(([s, n]) => `${s}B x${n}`).join(", ")}`);
  const kinds = { cfg: 0, epoch: 0, bid: 0, other: 0 };
  const j = (x: unknown) => JSON.stringify(x, (_k, val) => typeof val === "bigint" ? val.toString() : val instanceof PublicKey ? val.toBase58() : val);
  for (const r of rew) {
    const d = r.account.data;
    try { const c = parseRewardCfg(d); kinds.cfg++; if (c.pendingClaims !== 0n || c.activeQuote !== 0n || c.activeEpochAcc) console.log(`  cfg ${r.pubkey.toBase58()} market ${c.market.toBase58()}: activeEpochId ${c.activeEpochId} activeQuote ${c.activeQuote} rolloverQuote ${c.rolloverQuote} pendingClaims ${c.pendingClaims}`); continue; } catch { /* not a cfg */ }
    try { const e = parseEpochState(d); kinds.epoch++; if (!e.settled || e.quotePaid !== e.claimedQuote) console.log(`  epoch ${r.pubkey.toBase58()} OPEN/UNCLAIMED: ${j(e)}`); continue; } catch { /* not an epoch */ }
    try { const b = parseBidReceipt(d); kinds.bid++; console.log(`  bid receipt ${r.pubkey.toBase58()}: ${j(b)}`); continue; } catch { /* not a bid */ }
    kinds.other++;
  }
  console.log(`  kinds: ${j(kinds)} (an open bid receipt would be a claimable/refundable quote; settled epochs with quotePaid == claimedQuote are fully claimed)`);
  console.log(`\nverdict: ${bad} FAIL line(s) (a FAIL here = a theorem hypothesis that the live mainnet state does NOT satisfy, or an invariant violation)`);
}
main().catch((e) => { console.error(e); process.exit(1); });
