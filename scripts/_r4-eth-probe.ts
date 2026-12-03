/** READ-ONLY probe: round-4 manifest state (markets, prize targets, AMM LP) + the Pyth sponsored push-feed accounts
 *  (BTC/USD, ETH/USD) the OracleAmmMatcher would pin. Env: LEAN_MANIFEST, LEAN_RPC_URL (default mainnet Helius). */
import { maskSecrets } from "../src/lean/mask.js";
import { Connection, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import { parseDex, parseMarket, parsePortfolio, deriveDexVault } from "../src/lean/index.js";

const HOME = process.env.HOME!;
const rpc = process.env.LEAN_RPC_URL ?? `https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`;
const conn = new Connection(rpc, "confirmed");
const m = JSON.parse(fs.readFileSync(process.env.LEAN_MANIFEST ?? "lean-mainnet-r4.json", "utf8"));
const U = (n: bigint) => (Number(n) / 1e6).toFixed(6);
const PUSH = new PublicKey("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT");
const FEEDS: Record<string, string> = {
  BTC: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
  ETH: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
};
(async () => {
  const slot = await conn.getSlot("confirmed");
  const now = Math.floor(Date.now() / 1000);
  for (const [sym, fid] of Object.entries(FEEDS)) {
    const [addr] = PublicKey.findProgramAddressSync([Buffer.from([0, 0]), Buffer.from(fid, "hex")], PUSH);
    const a = await conn.getAccountInfo(addr);
    if (!a) { console.log(`pyth ${sym} ${addr.toBase58()} MISSING`); continue; }
    const d = Buffer.from(a.data);
    const ex = d.readInt32LE(89);
    console.log(`pyth ${sym} ${addr.toBase58()} owner ${a.owner.toBase58()} len ${d.length} ver ${d[40]} price ${Number(d.readBigInt64LE(73)) * 10 ** ex} conf ${Number(d.readBigUInt64LE(81)) * 10 ** ex} age ${now - Number(d.readBigInt64LE(93))}s postedSlotAge ${slot - Number(d.readBigUInt64LE(125))}`);
  }
  if (process.argv.includes("feeds")) return;
  const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex);
  const keys: [string, string][] = [["dex", m.dex], ["market", m.market], ["vaultPfl", m.prizes.vaultPortfolio], ["user", m.prizes.userLong], ["counterparty", m.counterpartyShort], ["ammLp", m.ammVault?.lpPortfolio]].filter(x => x[1]) as any;
  const r = await conn.getMultipleAccountsInfoAndContext([...keys.map(k => new PublicKey(k[1])), deriveDexVault(P, DEX)[0]], "confirmed");
  console.log(`slot ${r.context.slot}`);
  keys.forEach(([name], i) => {
    const b = Buffer.from(r.value[i]!.data);
    if (name === "dex") { const d = parseDex(b); console.log(`dex V=${U(d.vaultBalance)} C=${U(d.totalCapital)} I=${U(d.totalInsurance)} R=${U(d.totalResidual)} S=${U(d.totalSurplus)} Rew=${U(d.totalRewards)} nextMarketId=${d.nextMarketId} admin=${d.admin.toBase58()}`); }
    else if (name === "market") { const k = parseMarket(b); console.log(`market id=${k.marketId} mark=${U(k.markPrice)} ins=${U(k.insurance)} shares=${k.totalInsShares} oiL=${k.oiLong} oiS=${k.oiShort} age=${r.context.slot - Number(k.lastOracleSlot)} rewardBps=${k.rewardBps} admin=${k.marketAdmin.toBase58()} oracle=${k.oracleAuth.toBase58()} im=${k.imBps} mm=${k.mmBps} maxOi=${k.maxOi} minMm=${k.minMm} maxInsDraw=${k.maxInsDrawBps} maxFront=${k.maxFrontBps} exitW=${k.exitWindow} fundingCfg=${JSON.stringify(k.funding, (_, v) => typeof v === "bigint" ? v.toString() : v)}`); }
    else { const p = parsePortfolio(b); console.log(`${name} cap=${U(p.capital)} locked=${U(p.totalLockedMm)} mm=${U(p.totalMm)} im=${U(p.totalIm)} matcher=${p.matcherCtx.toBase58().slice(0, 8)} legs=${p.legs.map(l => `[mid ${l.marketId} side ${l.side} raw ${l.rawBasis} posPnl ${l.posPnl} lockedMm ${l.lockedMm}]`).join("")}`); }
  });
  console.log(`spl=${U(Buffer.from(r.value[keys.length]!.data).readBigUInt64LE(64))}`);
})().catch(e => { console.error("ERR", maskSecrets(e).slice(0, 400)); process.exit(1); });
