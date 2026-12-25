/**
 * Writes the plan of a round (round.json for `next-setup.ts`) at the prices of now. On devnet it makes a USDC-like test
 * token too. On mainnet it sends nothing, and BUDGET_USD is all the USDC of the round: 100 stay in the wallet, the keeper
 * and two small traders get theirs, and the rest is ten equal parts: four pools, five and a half for the maker, a half for
 * the big trader. Environment: CLUSTER, RPC_URL, PAYER_KEY; arguments: <round.json> <programs.json>.
 */
import { maxOiAt } from "../src/next/round.js";
import { NATIVE_MINT, createInitializeMint2Instruction, createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction,
  getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import * as fs from "fs";
import { assertCluster } from "../src/lean/cluster.js";
import { TOKEN_PROGRAM } from "../src/next/wire.js";

const [out, programs] = process.argv.slice(2);
const fromFile = (f: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(f, "utf8"))));
const payer = fromFile(process.env.PAYER_KEY!), me = payer.publicKey, conn = new Connection(process.env.RPC_URL!, "confirmed");
const FEEDS = { BTC: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", ETH: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace" };
const USD = 1_000_000n, USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
async function spot(pair: string): Promise<number> {
  const r = await fetch(`https://api.coinbase.com/v2/prices/${pair}/spot`);
  const v = Number((await r.json() as { data: { amount: string } }).data.amount);
  if (!(v > 0)) throw new Error(`no price of ${pair}`);
  return v;
}
/** Contracts, 10^6 for one coin, worth so many dollars; a short is negative. */
const worth = (dollars: number, price: number) => String(Math.trunc((dollars * 1e6) / price));

async function testToken(): Promise<PublicKey> {
  const mint = Keypair.generate(), mine = getAssociatedTokenAddressSync(mint.publicKey, me);
  await sendAndConfirmTransaction(conn, new Transaction().add(
    SystemProgram.createAccount({ fromPubkey: me, newAccountPubkey: mint.publicKey, space: 82, programId: TOKEN_PROGRAM,
      lamports: await conn.getMinimumBalanceForRentExemption(82) }),
    createInitializeMint2Instruction(mint.publicKey, 6, me, me), // like USDC: somebody can freeze it
    createAssociatedTokenAccountIdempotentInstruction(me, mine, me, mint.publicKey),
    createMintToInstruction(mint.publicKey, mine, me, 1_000_000n * USD)), [payer, mint]);
  return mint.publicKey;
}

const usd = (dollars: number) => String(Math.floor(dollars * 100) * 10_000); // whole cents
/** What everybody gets, in dollars. */
function amounts(cluster: string) {
  if (cluster === "devnet") return { part: 250, maker: 2_000, keeper: 300, big: 250, bigEach: 500, small: 50, smallEach: 150 };
  const budget = Number(process.env.BUDGET_USD), keeper = 440, small = 15;
  if (!(budget >= 2_000)) throw new Error("BUDGET_USD is not set, or below 2000");
  const part = Math.floor(((budget - 100 - keeper - 2 * small) / 10) * 100) / 100;
  return { part, maker: 5.5 * part, keeper, big: part / 2, bigEach: (part / 2) * 9, small, smallEach: small * 18 };
}

async function main() {
  const cluster = process.env.CLUSTER;
  if (cluster !== "devnet" && cluster !== "mainnet") throw new Error("CLUSTER is not devnet or mainnet");
  if (fs.existsSync(out)) throw new Error(`${out} is there already`);
  const a = amounts(cluster), live = cluster === "mainnet";
  await assertCluster(conn, cluster);
  const [btc, eth, sol] = await Promise.all(["BTC-USD", "ETH-USD", "SOL-USD"].map(spot));
  const mint = live ? USDC : await testToken();
  const rate = Math.round(1e9 / sol); // lamports for 10^-6 dollars, times 10^6
  const wait = live ? "2800" : "300", epochSlots = live ? "9000" : "300", minBatch = live ? "1000000" : "1000";
  const plan = {
    cluster, ...JSON.parse(fs.readFileSync(programs, "utf8")) as Record<string, string>,
    mint, targetMint: NATIVE_MINT as PublicKey, allowFreeze: true,
    settings: {
      terms: { imBps: "500", mmBps: "250", liqFeeBps: "50", tradeFeeBps: "2", maxMoveBps: "5", maxStaleness: "9000",
        minMm: "1000000", maxFrontBps: "5000", fundCapBps: 5, fundFadeSlots: 18000 },
      pools: { insurance: { cooldown: wait, delay: wait }, buffer: { cooldown: wait, delay: wait } },
      feed: { maxFeedAge: "60", maxConfBps: "100" },
      reward: { epochSlots, minBatch, rate: String(rate), lowestRate: String(Math.round(rate / 100)) },
      amm: { paused: false, halfSpreadBps: "4", impactBps: "2", maxFillQty: live ? "100000" : "10000", maxAge: "15", maxConfBps: "50", staleCentiBps: "50" },
    },
    markets: Object.entries(FEEDS).map(([symbol, feedId]) => {
      const price = BigInt(Math.round({ BTC: btc, ETH: eth }[symbol]! * 1e6));
      return { symbol, feedId, price: String(price), maxOi: String(maxOiAt(price)) };
    }),
    money: { maker: usd(a.maker), keeper: usd(a.keeper), insurance: usd(a.part), buffer: usd(a.part) },
    traders: [
      { name: "both", money: usd(a.big), positions: { BTC: worth(a.bigEach, btc), ETH: worth(-a.bigEach, eth) } },
      { name: "btc", money: usd(a.small), positions: { BTC: worth(-a.smallEach, btc) } },
      { name: "eth", money: usd(a.small), positions: { ETH: worth(a.smallEach, eth) } },
    ],
  };
  fs.writeFileSync(out, JSON.stringify(plan, null, 2) + "\n");
  console.log(`plan written; BTC ${btc}, ETH ${eth}, SOL ${sol}, starting rate ${rate}`);
}
main().then(() => process.exit(0)).catch((e) => { console.error(String(e).replace(/api-key=[^\s"&]+/g, "api-key=***")); process.exit(1); });
