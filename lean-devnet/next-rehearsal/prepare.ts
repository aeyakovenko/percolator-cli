/** DEVNET ONLY. Makes a USDC-like test token and the round's plan, with positions worth what the round will have. */
import { NATIVE_MINT, createInitializeMint2Instruction, createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction,
  getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import * as fs from "fs";
import { assertCluster } from "../../src/lean/cluster.js";
import { TOKEN_PROGRAM } from "../../src/next/wire.js";

const [out, programs] = process.argv.slice(2);
const fromFile = (f: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(f, "utf8"))));
const payer = fromFile(process.env.PAYER_KEY!), me = payer.publicKey, conn = new Connection(process.env.RPC_URL!, "confirmed");
const FEEDS = { BTC: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", ETH: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace" };
const USD = 1_000_000n;
async function spot(pair: string): Promise<number> {
  const r = await fetch(`https://api.coinbase.com/v2/prices/${pair}/spot`);
  const v = Number((await r.json() as { data: { amount: string } }).data.amount);
  if (!(v > 0)) throw new Error(`no price of ${pair}`);
  return v;
}
/** Contracts, 10^6 for one coin, worth so many dollars; a short is negative. */
const worth = (dollars: number, price: number) => String(Math.trunc((dollars * 1e6) / price));

async function main() {
  if (fs.existsSync(out)) throw new Error(`${out} is there already`);
  await assertCluster(conn, "devnet");
  const [btc, eth, sol] = await Promise.all(["BTC-USD", "ETH-USD", "SOL-USD"].map(spot));
  const mint = Keypair.generate(), mine = getAssociatedTokenAddressSync(mint.publicKey, me);
  await sendAndConfirmTransaction(conn, new Transaction().add(
    SystemProgram.createAccount({ fromPubkey: me, newAccountPubkey: mint.publicKey, space: 82, programId: TOKEN_PROGRAM,
      lamports: await conn.getMinimumBalanceForRentExemption(82) }),
    createInitializeMint2Instruction(mint.publicKey, 6, me, me), // like USDC: somebody can freeze it
    createAssociatedTokenAccountIdempotentInstruction(me, mine, me, mint.publicKey),
    createMintToInstruction(mint.publicKey, mine, me, 1_000_000n * USD)), [payer, mint]);
  const rate = Math.round(1e9 / sol); // lamports for 10^-6 dollars, times 10^6
  const plan = {
    cluster: "devnet", ...JSON.parse(fs.readFileSync(programs, "utf8")) as Record<string, string>,
    mint: mint.publicKey, targetMint: NATIVE_MINT as PublicKey, allowFreeze: true,
    settings: {
      terms: { imBps: "500", mmBps: "250", liqFeeBps: "50", tradeFeeBps: "2", maxMoveBps: "5", maxOi: "1000000000000", maxStaleness: "9000",
        minMm: "1000000", maxFrontBps: "5000", fundCapBps: 5, fundFadeSlots: 18000 },
      pools: { insurance: { cooldown: "300", delay: "300" }, buffer: { cooldown: "300", delay: "300" } }, // mainnet: 2800
      feed: { maxFeedAge: "60", maxConfBps: "100" },
      reward: { epochSlots: "300", minBatch: "1000", rate: String(rate), lowestRate: String(Math.round(rate / 100)) },
      amm: { paused: false, halfSpreadBps: "4", impactBps: "2", maxFillQty: "10000" },
    },
    markets: Object.entries(FEEDS).map(([symbol, feedId]) => ({ symbol, feedId })),
    money: { maker: "2000000000", keeper: "300000000", insurance: "250000000", buffer: "250000000" },
    traders: [
      { name: "both", money: "250000000", positions: { BTC: worth(500, btc), ETH: worth(-500, eth) } },
      { name: "btc", money: "50000000", positions: { BTC: worth(-150, btc) } },
      { name: "eth", money: "50000000", positions: { ETH: worth(150, eth) } },
    ],
  };
  fs.writeFileSync(out, JSON.stringify(plan, null, 2) + "\n");
  console.log(`plan written; BTC ${btc}, ETH ${eth}, SOL ${sol}, starting rate ${rate}`);
}
main().then(() => process.exit(0)).catch((e) => { console.error(String(e).replace(/api-key=[^\s"&]+/g, "api-key=***")); process.exit(1); });
