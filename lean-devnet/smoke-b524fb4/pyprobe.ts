import { Connection, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as P from "../../src/lean/pyth.js";
const conn = new Connection(`https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(process.env.HOME + "/.helius", "utf8").trim()}`, "confirmed");
(async () => {
  if ((await conn.getGenesisHash()) !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") throw new Error("not devnet");
  const btc = "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43";
  for (const k of [P.PYTH_RECEIVER_PROGRAM_ID, P.PYTH_PUSH_ORACLE_PROGRAM_ID, P.derivePythConfig(), P.derivePythPriceFeedAccount(0, btc), P.derivePythPriceFeedAccount(7, btc)]) {
    const a = await conn.getAccountInfo(k);
    let extra = "";
    if (a && a.data.length > 100 && !a.executable) { try { const u = P.parsePriceUpdateV2(Buffer.from(a.data)); extra = ` price ${u.priceE6} publish ${u.publishTime} (now ${Math.floor(Date.now()/1000)})`; } catch (e) { extra = " (not PriceUpdateV2)"; } }
    console.log(k.toBase58(), a ? `owner ${a.owner.toBase58()} len ${a.data.length} exec ${a.executable}${extra}` : "MISSING");
  }
})();
