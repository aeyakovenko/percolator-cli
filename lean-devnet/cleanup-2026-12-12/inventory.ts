// Read-only inventory of program-owned accounts + token accounts held by them / their PDAs.
// usage: tsx inventory.ts <mainnet|devnet> <programId>...
import { Connection, PublicKey } from "@solana/web3.js";
import { readFileSync } from "fs";
import { homedir } from "os";
const key = readFileSync(homedir() + "/.helius", "utf8").trim();
const cl = process.argv[2];
const url = `https://${cl}.helius-rpc.com/?api-key=${key}`;
const c = new Connection(url, "confirmed");
const FUNDER = new PublicKey("A3Mu2nQdjJXhJkuUDBbF2BdvgDs5KodNE9XsetXNMrCK");
const WATCH = (process.env.WATCH ?? "").split(",").filter(Boolean).map((x) => new PublicKey(x));
const TAGS = ["dvlt", "orac", "rewm", "pvlt", "ins_pool", "buf_pool"].map((s) => Buffer.from(s));
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const T22 = new PublicKey("TokenzQdBNbLvnmKE8hjEn34Lg7nQ8YgsXChNvqpu5b");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function tokensOf(owner: PublicKey) {
  const out: string[] = [];
  for (const pid of [TOKEN]) {
    for (let i = 0; ; i++) {
      try {
        const r = await c.getParsedTokenAccountsByOwner(owner, { programId: pid });
        for (const a of r.value) {
          const info: any = a.account.data.parsed.info;
          out.push(`${a.pubkey.toBase58()} mint=${info.mint} amount=${info.tokenAmount.amount} (ui ${info.tokenAmount.uiAmountString}) lamports=${a.account.lamports}`);
        }
        break;
      } catch (e) { if (i > 4) throw e; await sleep(1000 * (i + 1)); }
    }
  }
  return out;
}
(async () => {
  for (const p of process.argv.slice(3)) {
    const prog = new PublicKey(p);
    const accs = await c.getProgramAccounts(prog);
    let lam = 0;
    const bySize: Record<number, number> = {};
    for (const a of accs) { lam += a.account.lamports; bySize[a.account.data.length] = (bySize[a.account.data.length] ?? 0) + 1; }
    console.log(`\n### program ${p} (${cl}): ${accs.length} accounts, ${(lam / 1e9).toFixed(6)} SOL rent; sizes ${JSON.stringify(bySize)}`);
    const funderBytes = FUNDER.toBuffer();
    for (const a of accs) {
      const d = a.account.data;
      const hasFunder = d.indexOf(funderBytes) >= 0;
      const watchHits = WATCH.filter((w) => d.indexOf(w.toBuffer()) >= 0).map((w) => w.toBase58());
      const owners = new Map<string, PublicKey>();
      owners.set("self", a.pubkey);
      for (const t of TAGS) owners.set(t.toString(), PublicKey.findProgramAddressSync([t, a.pubkey.toBuffer()], prog)[0]);
      const toks: string[] = [];
      for (const [lbl, o] of owners) for (const t of await tokensOf(o)) toks.push(`    [${lbl} ${o.toBase58()}] ${t}`);
      // 32-byte pubkey candidates in data that are non-funder (first one only, for portfolio-like owner field)
      console.log(`  acct ${a.pubkey.toBase58()} size=${d.length} lamports=${a.account.lamports} magic=${d.subarray(0, 4).toString("hex")} funderRef=${hasFunder}${watchHits.length ? " WATCH-HIT=" + watchHits.join(",") : ""}`);
      for (const t of toks) console.log(t);
    }
  }
})().catch((e) => { console.error(String(e).replace(/api-key=[^&\s"]*/g, "api-key=***")); process.exit(1); });
