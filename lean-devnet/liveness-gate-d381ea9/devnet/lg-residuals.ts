/** DEVNET ONLY (liveness-gate d381ea9 bed; adapted from burn-verify-db65e9d/devnet/bv-residuals.ts). The end state of the bed: EVERY account owned by each of the 6 programs (getProgramAccounts),
 *  its size / lamports / what it holds, classified; the dex vault's SPL balance split into C / I / R / F / B; and the two
 *  things that could still release a residual, simulated by the cranker (nothing sent): CloseAccount of each RESOLVED
 *  market (any signer may close a fully drained market) and the reward module's StartEpoch rule (pot >= minBatchQuote). */
import { PublicKey } from "@solana/web3.js";
import * as L from "../../../src/lean/index.js";
import { U, acct, readManifest, keypairFile, simulate } from "../../../scripts/_lean-lib.js";
import { conn, say, KEY_DIR, MANI_PATH } from "../../../scripts/_r9-liq9-lib.js";

const m = readManifest(MANI_PATH), cranker = keypairFile(`${KEY_DIR}/ub-wes.json`, false).kp;   // a third-party signer for the simulations
const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex);
const sol = (l: number) => (l / 1e9).toFixed(6);
(async () => {
  await L.assertCluster(conn, "devnet");
  const c = await L.parseDex((await acct(conn, DEX))!), spl = (await acct(conn, L.deriveDexVault(P, DEX)[0]))!.readBigUInt64LE(64);
  say(`dex vault SPL $${U(spl)} = C $${U(c.totalCapital)} + I $${U(c.totalInsurance)} + R $${U(c.totalResidual)} + F $${U(c.totalRewards)} + B $${U(c.totalBuffer)} (sum $${U(c.totalCapital + c.totalInsurance + c.totalResidual + c.totalRewards + c.totalBuffer)}; Dex.vaultBalance $${U(c.vaultBalance)})`);
  let totalLam = 0;
  for (const [name, id] of [["percolator", m.percolator], ["oracle_adapter", m.oracleAdapter], ["reward_module", m.rewardModule], ["insurance_module", m.insuranceModule], ["oracle_amm_matcher", m.oracleAmmMatcher], ["percolator_vault", m.percolatorVault]] as const) {
    const accs = await conn.getProgramAccounts(new PublicKey(id), { commitment: "confirmed" });
    say(`${name} ${id}: ${accs.length} account(s)`);
    for (const a of accs) {
      const b = Buffer.from(a.account.data), mg = b.length >= 4 ? b.readUInt32LE(0) : 0; totalLam += a.account.lamports;
      let what = `magic 0x${mg.toString(16)}`;
      try {
        if (name === "percolator" && b.length === L.MARKET_SIZE) { const k = L.parseMarket(b); what = `Market id ${k.marketId} ${k.statusName}: I $${U(k.insurance)} B $${U(k.buffer)} rewardPot $${U(k.rewardAccrued)} realizedPool $${U(k.realizedPool)}`; }
        else if (name === "percolator" && b.length === L.PORTFOLIO_SIZE) { const p = L.parsePortfolio(b); what = `Portfolio owner ${p.owner.toBase58()} capital $${U(p.capital)} slots ${p.legs.length}`; }
        else if (name === "percolator" && b.length === L.DEX_SIZE) what = "Dex";
        else if (name === "insurance_module" && b.length === L.INS_POOL_SIZE) { const q = L.parseInsPool(b); what = `pool kind ${q.poolKind} totalShares ${q.totalShares} (dead shares)`; }
        else if (name === "percolator_vault" && b.length === L.PV_VAULT_SIZE) { const v = L.parsePvVault(b); what = `PercolatorVault totalShares ${v.totalShares} pending ${v.totalPendingShares}`; }
        else if (name === "reward_module" && b.length === L.REWARD_CFG_SIZE) { const r = L.parseRewardCfg(b); what = `RewardCfg minBatchQuote $${U(r.minBatchQuote)} activeEpoch ${r.activeEpochId}`; }
        else if (name === "oracle_adapter" && b.length === L.ADAPTER_CFG_SIZE) what = "AdapterConfig (feed id pinned, immutable)";
        else if (name === "oracle_amm_matcher") what = `OracleAmm ctx ${b.length} B`;
      } catch (e) { what += ` (${String((e as Error).message).slice(0, 60)})`; }
      say(`  ${a.pubkey.toBase58()} ${b.length} B ${sol(a.account.lamports)} SOL — ${what}`);
    }
  }
  say(`rent locked in accounts owned by the 6 programs: ${sol(totalLam)} SOL`);
  for (const s of ["BTC", "ETH"]) {
    const mk = new PublicKey(m.markets[s].market), k = L.parseMarket((await acct(conn, mk))!), rc = L.parseRewardCfg((await acct(conn, new PublicKey(m.markets[s].rewardCfg)))!);
    const sim = await simulate(conn, cranker.publicKey, [L.closeAccount(P, { account: mk, authority: cranker.publicKey, destination: cranker.publicKey })]);
    say(`${s}: CloseAccount of the RESOLVED market (cranker) simulates ${sim.name}; reward pot $${U(k.rewardAccrued)} vs the reward cfg's minBatchQuote $${U(rc.minBatchQuote)} -> StartEpoch ${k.rewardAccrued >= rc.minBatchQuote ? "possible" : "REFUSED (pot below minBatchQuote; a resolved market earns no more fees)"}`);
  }
  process.exit(0);
})().catch((e) => { console.error("ERR", L.maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1500)); process.exit(1); });
