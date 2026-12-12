/** DEVNET ONLY, simulation only (plus the Pyth pushes the live mark needs, paid by the funder). How big is a vault
 *  top-up that keeps its incentives score (SubmitReceipt + DepositVault) under the f55ecf6 LIVE MARK, and which
 *  RefreshLegs does it really need? Simulates, for an existing receipt of the incentives UX journey (IUX_TAG):
 *    A  adapter cranks + RefreshLegs of the counterparties + of the vault's legs + SubmitReceipt + DepositVault  (what r11 does)
 *    B  adapter cranks + RefreshLegs of the vault's legs only + SubmitReceipt + DepositVault
 *  and prints each one's serialized size against the 1232-byte packet limit. Sends no deposit. */
import { PublicKey, Transaction, ComputeBudgetProgram, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as path from "path";
import { fileURLToPath } from "url";
import { assertCluster, deriveDexVault, parsePortfolio, parseAdapterConfig, refreshLeg, SIDE, maskSecrets, pvDeposit, pvLiveMarkIxs, incSubmitReceipt, type Portfolio } from "../src/lean/index.js";
import { HOME, loadKp, makeConn, simulate, acct, readManifest, keypairFile, sleep, pythCranker } from "./_lean-lib.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RPC = process.env.SOLANA_RPC_URL ?? ""; if (!/devnet/.test(RPC)) throw new Error("devnet only");
const mani = readManifest(`${REPO}/lean-devnet/f55ecf6/manifest-v8-devnet.json`), conn = makeConn(RPC), funder = loadKp(`${HOME}/.config/solana/id.json`);
const KEY_DIR = `${HOME}/.config/solana/lean-incentive-ux-devnet`, TAG = process.env.IUX_TAG ?? "r2";
const INC = new PublicKey("E9fWJWhB6qVCaTiwBDLFhAoyX6sJam3rLyvB5Hs1GsAm"), P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), DEX = new PublicKey(mani.dex), USDC = new PublicKey(mani.usdc);
const vi = mani.ammVault.vault, PV = new PublicKey(vi.program), VAULT = new PublicKey(vi.state), LP = new PublicKey(vi.portfolio), MK = (s: string) => new PublicKey(mani.markets[s].market);
const say = (l: string) => console.log(maskSecrets(l));
const openOf = (p: Portfolio) => p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
(async () => {
  await assertCluster(conn, "devnet");
  const alex = keypairFile(`${KEY_DIR}/${TAG}-alex.json`, false).kp, rc = keypairFile(`${KEY_DIR}/${TAG}-alex-rc-vault.json`, false).kp, cfg = keypairFile(`${KEY_DIR}/${TAG}-cfg.json`, false).kp.publicKey;
  const lp = parsePortfolio((await acct(conn, LP))!), markets = openOf(lp).map((l) => l.market), syms = ["BTC", "ETH"].filter((s) => markets.some((m) => m.equals(MK(s))));
  let last = 0n;
  for (const s of syms) { const c = pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(mani.markets[s].adapterCfg), percolator: P, market: MK(s), feedId: mani.pythOracle.markets[s].feedId, symbol: s, shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "iuxp", log: () => undefined }); const r = await c.crank(); if (r.market.lastOracleSlot > last) last = r.market.lastOracleSlot; }
  for (let i = 0; i < 40 && BigInt(await conn.getSlot("confirmed")) <= last; i++) await sleep(250);
  const cranks = pvLiveMarkIxs(ADP, P, await Promise.all(syms.map(async (s) => { const c = new PublicKey(mani.markets[s].adapterCfg), a = parseAdapterConfig((await acct(conn, c))!); return { market: MK(s), adapterCfg: c, feed: a.feed }; })));
  const cps: TransactionInstruction[] = [];
  for (const k of [mani.prizes?.userCross, mani.canary?.portfolio, mani.prizes?.retired?.userCrossRound10].filter((x) => typeof x === "string")) { const b = await acct(conn, new PublicKey(k)); if (b) for (const l of openOf(parsePortfolio(b))) cps.push(refreshLeg(P, { dex: DEX, market: l.market, portfolio: new PublicKey(k) })); }
  const own = markets.map((m) => refreshLeg(P, { dex: DEX, market: m, portfolio: LP }));
  const tail = [incSubmitReceipt(INC, { cfg, targetKey: VAULT, epoch: 0n, receipt: rc.publicKey, owner: alex.publicKey }),
    pvDeposit(PV, { dex: DEX, mint: USDC, vault: deriveDexVault(P, DEX)[0] }, { vault: VAULT, receipt: rc.publicKey, owner: alex.publicKey, vaultPortfolio: LP, percolatorProgram: P, openLegMarkets: markets, sourceToken: getAssociatedTokenAddressSync(USDC, alex.publicKey), amount: 1_000_000n })];
  const size = async (ixs: TransactionInstruction[]) => { const tx = new Transaction({ feePayer: alex.publicKey, recentBlockhash: (await conn.getLatestBlockhash()).blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...ixs);
    return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length; };
  for (const [name, ixs] of [["A cranks + counterparty refreshes + vault refreshes + submit + deposit", [...cranks, ...cps, ...own, ...tail]], ["B cranks + vault refreshes + submit + deposit", [...cranks, ...own, ...tail]], ["C cranks + vault refreshes + deposit (no submit)", [...cranks, ...own, tail[1]]]] as [string, TransactionInstruction[]][]) {
    const n = await size(ixs), sim = await simulate(conn, alex.publicKey, ixs.filter((x) => !x.programId.equals(INC)));
    say(`${name}: ${ixs.length} ix (${ixs.filter((x) => cps.includes(x)).length} counterparty refreshes), ${n} bytes (limit 1232) -> ${n > 1232 ? "TOO LARGE" : "fits"}; simulation of its vault part (without the submit): ${sim.ok ? "OK" : sim.name}`);
    for (const l of sim.logs.filter((x) => /failed|Error/.test(x)).slice(0, 2)) say(`   log: ${l}`);
  }
})().catch((e) => { say(`FATAL ${String((e as Error)?.stack ?? e)}`); process.exit(1); });
