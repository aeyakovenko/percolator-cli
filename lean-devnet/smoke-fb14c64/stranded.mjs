// DEVNET ONLY. Tally the data accounts still owned by this run's programs (rent that cannot be reclaimed once the programs close).
import fs from "fs"; import { Connection, PublicKey } from "@solana/web3.js";
const conn = new Connection(`https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(process.env.HOME + "/.helius", "utf8").trim()}`, "confirmed");
if ((await conn.getGenesisHash()) !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") throw new Error("not devnet");
const P = { "core-new": "6ib2aakCRk1VMEU7NiN4WVNUFUemdBT4DUhrWwcbL4Zy", "core-ctl": "CnwZGohCvdGHA25W27wDvFYhfnRVhNGqcMFW3QS4GZJZ", "ins-new": "HMYHRTzYSNVGzn1A6eUgVPiQrejfnz9AwBSRbHP9tgZH", "ins-ctl": "BiRXj17NsRvbigzVHPMAuzu82i7uhtKbwLqofBpLXWWF", adapter: "EH49Fj6cXVQcV4GCfHE8xNmHRyZ5Bmn3SLFb8a8eJq8j", matcher: "9WkN9JJyoHoa3hXhrg8tmtuM7shsybxtnudBPxmLoSnA", feed: "HYqS9K4jz3SPaSby51JAfbFGkgjYEWLVDAGKb14uzy3F" };
let all = 0;
for (const [n, id] of Object.entries(P)) {
  const a = await conn.getProgramAccounts(new PublicKey(id), { dataSlice: { offset: 0, length: 0 } });
  const lam = a.reduce((s, x) => s + x.account.lamports, 0); all += lam;
  console.log(`${n.padEnd(9)} ${String(a.length).padStart(4)} accounts ${(lam / 1e9).toFixed(6)} SOL`);
}
console.log(`total stranded-on-close ${(all / 1e9).toFixed(6)} SOL (program-owned data accounts; token vaults / mints / ATAs of SPL not counted)`);
