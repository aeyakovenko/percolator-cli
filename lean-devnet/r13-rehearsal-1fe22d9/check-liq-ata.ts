/** DEVNET ONLY: does the bed liquidator's USDC ATA exist? (explains the bed probe's mode-1 InvalidAccountData) */
import { liqTok, liqKey, conn } from "../../scripts/_r9-liq9-lib.js";
(async () => {
  const i = await conn.getAccountInfo(liqTok, "confirmed");
  console.log(`bed liquidator ${liqKey.publicKey.toBase58()} ATA ${liqTok.toBase58()}: ${i ? `exists, owner ${i.owner.toBase58()}, ${i.data.length} B` : "DOES NOT EXIST"}`);
  process.exit(0);
})();
