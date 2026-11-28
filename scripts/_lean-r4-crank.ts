/** Lazy BTC oracle keeper for the mainnet round-4 bounty (9b45ad1; built-in funding accrues on each push, fundE6 stays 0). Reads Coinbase BTC/USD and pushes it to
 *  the market's pushed oracle via UpdateOracle — ONLY when the oracle is within 1/3 of its staleness
 *  window of expiring (minimal SOL). `lazy` arg = skip if fresh.
 *  The pushed price is clamped by src/lean/oracle-clamp.ts, which mirrors handleUpdateOracle exactly:
 *  maxAllowed = floor(mark * maxMoveBps / 10000) with maxMoveBps read from the Market (halved at dt == 1),
 *  and the keeper moves at most (maxAllowed >> 1) - 1 per push — below the "saturated ramp" threshold that
 *  pauses I_m fronting (75% on deployed 9b45ad1, 50% in the pending source) and leaving > 50% of the budget to funding.
 *  LEAN_SYMBOL=ETH cranks manifest.markets.ETH (default BTC = manifest.market). When the market entry has a Custom
 *  `ammFeed`, the OracleAmm feed is written in the same transaction (price = the live spot target, same oracle key).
 *  Env (defaults = the live mainnet round-4 keeper): LEAN_MANIFEST (manifest json), ORACLE_KEYPAIR
 *  (oracle authority keypair), LEAN_RPC_URL (RPC endpoint; default mainnet Helius). */
import { Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import * as fs from "fs";
import { updateOracle, customFeedWrite, clampFeedToMark, parseMarket, clampPush, maxAllowedMove, stampsRamp, SPOT_PAIRS, coinbaseV2SpotUrl, spotSanityBand } from "../src/lean/index.js";

const HOME = process.env.HOME;
const mani = JSON.parse(fs.readFileSync(process.env.LEAN_MANIFEST ?? `${HOME}/percolator-cli/lean-mainnet-r4.json`, "utf8"));
const rpc = process.env.LEAN_RPC_URL ?? `https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = new Connection(rpc, "confirmed");
const P = new PublicKey(mani.percolator);
// LEAN_SYMBOL (default BTC = manifest.market, unchanged) selects manifest.markets[SYMBOL].market, e.g. LEAN_SYMBOL=ETH.
const SYMBOL = (process.env.LEAN_SYMBOL ?? "BTC").toUpperCase();
if (!SPOT_PAIRS[SYMBOL]) throw new Error(`LEAN_SYMBOL=${SYMBOL} is not supported (${Object.keys(SPOT_PAIRS).join(", ")})`);
const ENTRY = mani.markets?.[SYMBOL] ?? (SYMBOL === "BTC" ? { market: mani.market } : null);
if (!ENTRY?.market) throw new Error(`manifest has no market for LEAN_SYMBOL=${SYMBOL}`);
const MARKET = new PublicKey(ENTRY.market);
/** OracleAmm Custom FEED of this market (written in the SAME tx as the oracle push, by the same oracle key), if any. */
const FEED = ENTRY.ammFeed?.kind === "custom" ? { account: new PublicKey(ENTRY.ammFeed.account), program: new PublicKey(ENTRY.ammFeed.program) } : null;
const AMM_FLOOR_BPS = BigInt(process.env.FEED_BAND_FLOOR_BPS ?? mani.ammVault?.feedBandFloorBps ?? process.env.AMM_MIN_HALF_SPREAD_BPS ?? mani.ammVault?.minHalfSpreadBps ?? 20);
const oracle = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(process.env.ORACLE_KEYPAIR ?? `${HOME}/.config/solana/lean-mainnet-r4-oracle.json`, "utf8"))));
const funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`${HOME}/.config/solana/id.json`, "utf8"))));
const u = (n: bigint) => (Number(n) / 1e6).toFixed(2);

async function btc(): Promise<bigint> {
  const r = await fetch(coinbaseV2SpotUrl(SYMBOL));
  const j: any = await r.json();
  const px = Math.round(parseFloat(j?.data?.amount) * 1e6);
  const band = spotSanityBand(SYMBOL);
  if (!Number.isSafeInteger(px) || px < band.minPrice * 1e6 || px > band.maxPrice * 1e6) throw new Error(`bad ${SYMBOL} price from Coinbase: ${JSON.stringify(j).slice(0, 80)}`);
  return BigInt(px);
}
async function main() {
  const lazy = process.argv.includes("lazy");
  const m = parseMarket(Buffer.from((await conn.getAccountInfo(MARKET))!.data));
  if (m.statusName !== "Active") { console.log(`market ${m.statusName}; skip`); return; }
  const slot = BigInt(await conn.getSlot("confirmed"));
  const age = slot >= m.lastOracleSlot ? slot - m.lastOracleSlot : 0n;
  if (lazy && age < m.maxStaleness / 3n) { console.log(`fresh: age=${age}/${m.maxStaleness} (< ${m.maxStaleness / 3n}); skip`); return; }
  // Clamp toward the live BTC target with the program's own rule. `age` is a lower bound of the landing
  // dt (the tx lands after `slot`), so age <= 1 conservatively takes the dt == 1 half step.
  const target = await btc();
  const push = clampPush(m.markPrice, target, m.maxMoveBps, age);
  const diff = push >= m.markPrice ? push - m.markPrice : m.markPrice - push;
  const maxAllowed = maxAllowedMove(m.markPrice, m.maxMoveBps, age);
  const tx = new Transaction().add(updateOracle(P, { market: MARKET, oracleAuth: oracle.publicKey, price: push }));
  // AMM feed = live spot (clamped into the band around the PUSHED mark that keeps the AMM's minimum half-spread), same tx
  if (FEED) tx.add(customFeedWrite(FEED.program, { feed: FEED.account, authority: oracle.publicKey, price: clampFeedToMark(target, push, m.maxMoveBps, AMM_FLOOR_BPS), publishSlot: slot }));
  // Confirm by POLLING the signature status (bounded): the websocket confirmation of sendAndConfirmTransaction can hang
  // forever on some RPC endpoints (seen on devnet), which would leave a cron run stuck.
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  tx.feePayer = funder.publicKey; tx.recentBlockhash = blockhash;
  tx.sign(funder, oracle);
  const raw = tx.serialize();
  const sig = await conn.sendRawTransaction(raw, { preflightCommitment: "confirmed", maxRetries: 0 });
  for (let i = 0; ; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const st = (await conn.getSignatureStatuses([sig]).catch(() => null))?.value[0];
    if (st?.err) throw new Error(`push failed: ${JSON.stringify(st.err)}`);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) break;
    if (i % 4 === 3) {
      if ((await conn.getBlockHeight("confirmed").catch(() => 0)) > lastValidBlockHeight) throw new Error("push not confirmed before its blockhash expired");
      await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => undefined);
    }
  }
  console.log(`cranked ${SYMBOL}${FEED ? " +feed" : ""}: mark $${u(m.markPrice)} -> $${u(push)} (target $${u(target)}, age ${age}, step ${diff}/${maxAllowed} maxMoveBps=${m.maxMoveBps}${stampsRamp(maxAllowed, diff) ? " RAMP" : ""}) ${sig.slice(0, 12)}…`);
}
main().then(() => process.exit(0)).catch(e => { console.error(String(e).replace(/api-key=[^&\s"']+/g, "api-key=***").slice(0, 200)); process.exit(1); });
