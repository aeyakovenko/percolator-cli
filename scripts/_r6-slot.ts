/** READ-ONLY: measured slot time over the last 9,000 slots (the staleness window) on mainnet and devnet. */
import * as fs from "fs";
import { makeConn, HOME } from "./_r4-eth-lib.js";
import { maskSecrets } from "../src/lean/index.js";
(async () => {
  for (const cl of ["mainnet", "devnet"]) {
    const c = makeConn(`https://${cl}.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`);
    const s = await c.getSlot("finalized"), t1 = await c.getBlockTime(s);
    let t0: number | null = null, back = 9000;
    for (; back < 9020 && t0 === null; back++) t0 = await c.getBlockTime(s - back).catch(() => null);
    console.log(cl, "slot", s, t0 && t1 ? `${(((t1 - t0) / (back - 1)) * 1000).toFixed(0)} ms/slot -> 9,001 slots = ${(((t1 - t0) / (back - 1)) * 9001 / 60).toFixed(1)} min` : "?");
  }
})().catch((e) => { console.error(maskSecrets(String(e))); process.exit(1); });
