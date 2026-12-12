import { Connection, PublicKey } from "@solana/web3.js"; import { readFileSync } from "fs"; import { homedir } from "os";
const c = new Connection(`https://devnet.helius-rpc.com/?api-key=${readFileSync(homedir()+"/.helius","utf8").trim()}`);
(async () => { for (const id of readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean)) {
  for (let i = 0; i < 5; i++) { try { const a = await c.getProgramAccounts(new PublicKey(id), { dataSlice: { offset: 0, length: 0 } });
    console.log(`${id} accounts=${a.length} rentSOL=${(a.reduce((s, x) => s + x.account.lamports, 0) / 1e9).toFixed(4)}`); break; } catch (e) { if (i === 4) console.log(`${id} ERR ${String(e).replace(/api-key=[^&\s"]*/g,"api-key=***").slice(0,120)}`); await new Promise(r => setTimeout(r, 2000)); } } } })();
