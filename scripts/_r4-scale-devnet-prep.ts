/** DEVNET ONLY: put a current-mainnet-shape mirror (lean-upgrade-mirror-current.sh) into the state the mainnet scale-up
 *  (scripts/lean-mainnet-r4-scale.ts) will meet: a THIRD-PARTY taker (the mirror's probe taker — a key the funder does
 *  not use) trades against the OracleAmm vault until the LP holds LP_BTC_INV (default +800 = LONG 0.0008 BTC, like
 *  mainnet), so the user's BTC re-open starts with an inventory-REDUCING partial fill. Needs the feed keepers running.
 *    OUT_DIR=<mirror dir> scripts/lean-r4-eth-devnet-run.sh scripts/_r4-scale-devnet-prep.ts
 *  Env: LP_BTC_INV (800), LP_ETH_INV (unset = leave), PROBE_USD (40) */
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddress } from "@solana/spl-token";
import * as fs from "fs";
import { GENESIS, LEAN_MAINNET, TRADE_MODE, depositCollateral, oracleAmmTradeFresh, parsePortfolio, parseOracleAmmCtx, oracleAmmSlotFor, deriveDexVault } from "../src/lean/index.js";
import { U, mask, loadKp, makeConn, sendTx, acct, waitFor, readManifest, legOf, errName, sleep, parseUsd, HOME } from "./_r4-eth-lib.js";

const OUT_DIR = process.env.OUT_DIR!;
const conn = makeConn(process.env.SOLANA_RPC_URL!);
const m = readManifest(process.env.LEAN_MANIFEST!);
const funder = loadKp(`${HOME}/.config/solana/id.json`);
const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex), MINT = new PublicKey(m.usdc);
const LP = new PublicKey(m.ammVault.lpPortfolio), CTX = new PublicKey(m.ammVault.ctx), AMM = new PublicKey(m.ammVault.matcherProgram);
const FUND = parseUsd(process.env.PROBE_USD ?? "40");

(async () => {
  if ((await conn.getGenesisHash()) !== GENESIS.devnet || P.equals(LEAN_MAINNET.percolator)) throw new Error("refusing: not a devnet mirror");
  const taker = loadKp(`${OUT_DIR}/probe-taker-keypair.json`), TP = new PublicKey(fs.readFileSync(`${OUT_DIR}/probe-taker-portfolio.txt`, "utf8").trim());
  const pfl = async (k: PublicKey) => parsePortfolio((await acct(conn, k))!);
  const tp = await pfl(TP);
  if (!tp.owner.equals(taker.publicKey)) throw new Error("probe taker portfolio is not owned by the probe taker key");
  if (tp.capital < FUND) {
    const fTok = await getAssociatedTokenAddress(MINT, funder.publicKey);
    await sendTx(conn, funder, [depositCollateral(P, { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] }, { portfolio: TP, depositor: funder.publicKey, sourceToken: fTok, amount: FUND - tp.capital })]);
    await waitFor(conn, TP, (b) => parsePortfolio(b).capital >= FUND, "probe taker funded");
  }
  for (const [sym, envK] of [["BTC", "LP_BTC_INV"], ["ETH", "LP_ETH_INV"]] as const) {
    const want = process.env[envK] !== undefined ? BigInt(process.env[envK]!) : sym === "BTC" ? 800n : null;
    if (want === null) continue;
    const id = BigInt(m.markets[sym].marketId), MKT = new PublicKey(m.markets[sym].market);
    for (let i = 0; i < 12; i++) {
      const inv = legOf(await pfl(LP), id);
      if (inv === want) break;
      const cap = oracleAmmSlotFor(parseOracleAmmCtx((await acct(conn, CTX))!), id)!.maxFillQty;
      const d = want - inv, qty = (d < 0n ? -d : d) < cap ? (d < 0n ? -d : d) : cap;     // LP must gain d  =>  the taker SELLS when d > 0
      const ixs = await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: TP, taker: taker.publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: MKT, mode: TRADE_MODE.NETTED, takerIsLong: d < 0n, maxQty: qty } });
      try { await sendTx(conn, funder, ixs, [taker]); } catch (e) { console.log(`  ${sym} fill ${i + 1} failed: ${errName(e)} (retrying)`); await sleep(3000); continue; }
      await waitFor(conn, LP, (b) => legOf(parsePortfolio(b), id) !== inv, "LP inventory change", 60);
    }
    const inv = legOf(await pfl(LP), id);
    console.log(`${sym}: AMM LP inventory ${inv} (wanted ${want}); third-party taker ${TP.toBase58()} leg ${legOf(await pfl(TP), id)}, capital $${U((await pfl(TP)).capital)}`);
    if (inv !== want) throw new Error(`${sym}: could not reach the wanted LP inventory`);
  }
  console.log("SCALE-PREP: ok");
})().then(() => process.exit(0)).catch((e) => { console.error("ERR", mask(String((e as Error)?.message ?? e)).replace(/\s+/g, " ").slice(0, 600)); process.exit(1); });
