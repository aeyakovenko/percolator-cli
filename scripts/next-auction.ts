/**
 * One step of a reward's auction. Anybody can start and settle; a bid cannot be taken back.
 *
 *   npx tsx scripts/next-auction.ts <deployment.json> <symbol> start|bid <amount>|settle|claim|show [--live]
 *
 * The amount is in smallest units of the bid token; for wrapped SOL the lamports are wrapped in the same transaction.
 * Environment: RPC_URL; PAYER_KEY, the bidder; KEYS, a directory for the keys of the receipts.
 */
import { createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { assertCluster, manifestCluster } from "../src/lean/cluster.js";
import { errText, maskSecrets } from "../src/lean/mask.js";
import { attempt } from "../src/next/chain.js";
import type { DexKeys } from "../src/next/core.js";
import * as rec from "../src/next/records.js";
import * as reward from "../src/next/reward.js";

const LIVE = process.argv.includes("--live");
const [file, symbol, what, amountText] = process.argv.slice(2).filter((a) => a !== "--live");
if (!file || !symbol || !what) throw new Error("usage: next-auction.ts <deployment.json> <symbol> start|bid <amount>|settle|claim|show [--live]");
const env = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
};
const log = (l: string) => console.log(`${new Date().toISOString()} ${maskSecrets(l)}`);
const pub = (v: string) => new PublicKey(v);
const plan = JSON.parse(fs.readFileSync(file, "utf8"));
const d: DexKeys = { program: pub(plan.core), dex: pub(plan.dex), mint: pub(plan.mint), vault: pub(plan.vault) };
const conn = new Connection(env("RPC_URL"), "confirmed");
const fromFile = (f: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(f, "utf8"))));
const payer = fromFile(env("PAYER_KEY")), me = payer.publicKey;

async function data(at: PublicKey): Promise<Buffer> {
  const a = await conn.getAccountInfo(at, "confirmed");
  if (!a) throw new Error(`there is no account ${at.toBase58()}`);
  return a.data;
}
const empty = async (at: PublicKey, space: number, programId: PublicKey) => SystemProgram.createAccount({
  fromPubkey: me, newAccountPubkey: at, space, programId, lamports: await conn.getMinimumBalanceForRentExemption(space) });

async function main() {
  await assertCluster(conn, manifestCluster(plan) ?? "mainnet");
  const m = plan.markets.find((x: { symbol: string }) => x.symbol === symbol);
  if (!m) throw new Error(`the deployment has no market ${symbol}`);
  const k: reward.RewardKeys = { program: pub(plan.reward), config: pub(m.reward), market: pub(m.market), quoteVault: pub(m.quoteVault),
    targetMint: pub(plan.targetMint), escrow: pub(m.escrow) };
  const cfg = rec.readReward(await data(k.config)), epoch = cfg.activeEpochAcc;
  const receiptFile = path.join(env("KEYS"), `${symbol}.bid-${cfg.activeEpochId}.json`);
  const send = async (steps: TransactionInstruction[], signers: Keypair[] = []) => {
    const o = await attempt(conn, payer, steps, { live: LIVE, signers });
    if (o.kind === "refused") throw new Error(`${what}: ${o.text}`);
    log(`${symbol} ${what}: ${o.kind === "sent" ? o.signature : "would work (dry run)"}`);
  };
  switch (what) {
    case "show": {
      log(`${symbol}: fees ${rec.readMarket(await data(k.market)).rewardAccrued}, rate ${cfg.rate}, for sale ${cfg.activeQuote}, rollover ${
        cfg.rollover}, owed ${cfg.pendingClaims}`);
      if (cfg.activeEpochId > 0n) {
        const e = rec.readEpoch(await data(epoch)), slot = BigInt(await conn.getSlot("confirmed"));
        log(`  epoch ${e.epochId}: pot ${e.pot}, reserve bid ${e.virtBids}, bids ${e.totalBids}, paid ${e.quotePaid}, ${
          e.settled ? "settled" : e.endSlot > slot ? `${e.endSlot - slot} slots left` : "over"}`);
      }
      return;
    }
    case "start": {
      const next = Keypair.generate(); // it signs only here
      return send([await empty(next.publicKey, rec.EPOCH_SIZE, k.program), reward.startEpoch(k, d, next.publicKey)], [next]);
    }
    case "bid": {
      const amount = BigInt(amountText), tokens = getAssociatedTokenAddressSync(k.targetMint, me);
      const isNew = !fs.existsSync(receiptFile), receipt = isNew ? Keypair.generate() : fromFile(receiptFile);
      if (isNew && LIVE) fs.writeFileSync(receiptFile, JSON.stringify([...receipt.secretKey]), { mode: 0o600, flag: "wx" });
      const made = await conn.getAccountInfo(receipt.publicKey, "confirmed");
      const wrap = plan.isWrappedSol ? [SystemProgram.transfer({ fromPubkey: me, toPubkey: tokens, lamports: amount }), createSyncNativeInstruction(tokens)] : [];
      return send([createAssociatedTokenAccountIdempotentInstruction(me, tokens, me, k.targetMint), ...wrap,
        ...(made ? [] : [await empty(receipt.publicKey, rec.BID_SIZE, k.program)]),
        reward.submitBid(k, { epoch, receipt: receipt.publicKey, newReceipt: !made, bidder: me, tokens, amount })], made ? [] : [receipt]);
    }
    case "settle": return send([reward.settleEpoch(k, epoch)]);
    case "claim": {
      const receipt = fromFile(receiptFile).publicKey, tokens = getAssociatedTokenAddressSync(d.mint, me);
      return send([createAssociatedTokenAccountIdempotentInstruction(me, tokens, me, d.mint),
        reward.claimQuote(k, d.mint, { epoch, receipt, bidder: me, tokens })]);
    }
    default: throw new Error(`there is no step ${what}`);
  }
}
main().then(() => process.exit(0)).catch((e) => { log(`FAILED: ${errText(e)}`); process.exit(1); });
