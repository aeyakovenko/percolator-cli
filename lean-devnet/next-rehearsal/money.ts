/**
 * Live test of the way out: a trader with open positions asks for too much (refused), takes $1 out and pays it in again.
 *
 *   npx tsx lean-devnet/next-rehearsal/money.ts <deployment.json> <portfolio>
 *
 * Environment: RPC_URL; TRADER_KEY, the owner's key file. It sends.
 */
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import { errText, maskSecrets } from "../../src/lean/mask.js";
import { attempt, readAll } from "../../src/next/chain.js";
import * as core from "../../src/next/core.js";

const plan = JSON.parse(fs.readFileSync(process.argv[2], "utf8")), pub = (v: string) => new PublicKey(v);
const d: core.DexKeys = { program: pub(plan.core), dex: pub(plan.dex), mint: pub(plan.mint), vault: pub(plan.vault) };
const conn = new Connection(process.env.RPC_URL ?? "", "confirmed"), key = pub(process.argv[3]);
const me = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(process.env.TRADER_KEY ?? "", "utf8"))));

async function main() {
  const tokens = getAssociatedTokenAddressSync(d.mint, me.publicKey);
  const p = (await readAll(conn, d.program, [key])).portfolios[0].value;
  const account = createAssociatedTokenAccountIdempotentInstruction(me.publicKey, tokens, me.publicKey, d.mint);
  const fresh = core.refresh(d, key, p);
  const much = await attempt(conn, me, [account, fresh, core.withdrawCollateral(d, key, p, tokens, p.capital)], { live: false });
  console.log(`everything (${p.capital}): ${much.kind}${much.kind === "refused" ? ` ${much.text}` : ""}`);
  if (much.kind !== "refused") throw new Error("a trader with positions could take out everything");
  const out = await attempt(conn, me, [account, fresh, core.withdrawCollateral(d, key, p, tokens, 1_000_000n)], { live: true });
  console.log("one dollar out:", JSON.stringify(out));
  if (out.kind !== "sent") throw new Error("the withdrawal did not work");
  const back = await attempt(conn, me, [core.depositCollateral(d, key, me.publicKey, tokens, 1_000_000n)], { live: true, minContextSlot: out.slot });
  console.log("one dollar in:", JSON.stringify(back));
}
main().then(() => process.exit(0)).catch((e) => { console.log("FAILED: " + maskSecrets(errText(e))); process.exit(1); });
