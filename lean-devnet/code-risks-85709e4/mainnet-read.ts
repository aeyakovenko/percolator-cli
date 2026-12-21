/** READ ONLY mainnet probe for CODE-RISKS-85709e4 (sends nothing): round-16 market pools, the cross prize legs,
 *  the AMM LP vault portfolio vs its exit gate, and vault receipts by owner.
 *  npx tsx lean-devnet/code-risks-85709e4/mainnet-read.ts */
import { Connection, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import { parseMarket, parsePortfolio, maskSecrets } from "../../src/lean/index.js";
const m = JSON.parse(fs.readFileSync(new URL("../../lean-mainnet-v13.json", import.meta.url), "utf8"));
const conn = new Connection(`https://mainnet.helius-rpc.com/?api-key=${fs.readFileSync(`${process.env.HOME}/.helius`, "utf8").trim()}`, "confirmed");
const U = (x: bigint) => `${x < 0n ? "-" : ""}${(x < 0n ? -x : x) / 1_000_000n}.${((x < 0n ? -x : x) % 1_000_000n).toString().padStart(6, "0")}`;
(async () => {
  const slot = await conn.getSlot();
  console.log(`mainnet slot ${slot}`);
  const mk: Record<string, ReturnType<typeof parseMarket>> = {};
  for (const sym of Object.keys(m.markets)) {
    const a = await conn.getAccountInfo(new PublicKey(m.markets[sym].market));
    const x = parseMarket(Buffer.from(a!.data)); mk[m.markets[sym].market] = x;
    console.log(`${sym} ${x.statusName} mark ${x.markPrice} lastOracle ${x.lastOracleSlot} (age ${BigInt(slot) - x.lastOracleSlot}) im ${x.imBps} mm ${x.mmBps} liqFee ${x.liqFeeBps} maxFront ${x.maxFrontBps} I $${U(x.insurance)} F $${U(x.insFronted)} R $${U(x.realizedPool)} P+ $${U(x.totalPosPnl)} B $${U(x.buffer)} oiL ${x.oiLong} oiS ${x.oiShort} cumFronted $${U(x.cumFronted)} cumRepaid $${U(x.cumRepaid)}`);
  }
  for (const [name, key] of [["userCross", m.prizes.cross.portfolio], ["ammLp(vaultPfl)", m.ammVault.vault.portfolio], ["liquidator", m.liquidator.portfolios.shared]] as const) {
    const a = await conn.getAccountInfo(new PublicKey(key));
    const p = parsePortfolio(Buffer.from(a!.data));
    console.log(`${name} ${key}: capital $${U(p.capital)} lockedMm $${U(p.totalLockedMm)} totalMm $${U(p.totalMm)} totalIm $${U(p.totalIm)}`);
    for (const l of p.legs) {
      const x = [...Object.entries(m.markets)].find(([, v]: any) => v.market === l.market.toBase58())?.[0];
      console.log(`   leg ${x} ${l.sideName} raw ${l.rawBasis} posPnl $${U(l.posPnl)} lockedMm $${U(l.lockedMm)} cachedMm $${U(l.cachedMm)} cachedIm $${U(l.cachedIm)} lastRefresh ${l.lastRefreshSlot} (age ${BigInt(slot) - l.lastRefreshSlot})`);
    }
    if (name.startsWith("ammLp")) {
      const eq = p.capital + p.totalLockedMm;
      console.log(`   exit gate: equity $${U(eq)}, 5 x totalIm $${U(5n * p.totalIm)} -> max paying withdrawal now ~$${U(eq > 5n * p.totalIm ? eq - 5n * p.totalIm : 0n)} (postIm <= postEq/5)`);
    }
  }
  // vault state + receipts by owner
  const VP = new PublicKey(m.ammVault.vault.program);
  const all = await conn.getProgramAccounts(VP);
  const st = all.find((a) => a.pubkey.toBase58() === m.ammVault.vault.state);
  if (st) { const d = st.account.data; console.log(`vault state ${st.pubkey.toBase58()} totalShares ${d.readBigUInt64LE(152)} withdrawDelay ${d.readBigUInt64LE(264)} lockup ${d.readBigUInt64LE(136)} totalPending ${d.readBigUInt64LE(296)}`); }
  for (const a of all) {
    const d = a.account.data; if (d.length < 8 || d.readUInt32LE(0) !== 0x524c5650) continue;
    console.log(`   vault receipt ${a.pubkey.toBase58()} owner ${new PublicKey(d.subarray(40, 72)).toBase58()} shares ${d.readBigUInt64LE(72)} pending ${d.readBigUInt64LE(88)} exitCap ${d.readBigUInt64LE(120)} bytes ${d.length}`);
  }
})().catch((e) => { console.error(maskSecrets(String(e?.stack ?? e))); process.exit(1); });
