/** Round-4 deposit-only top-up: bring each of the 5 prize targets to exactly TOTAL_USD / 5 (default $6,942.00 -> $1,388.40).
 *  No-admin safe: only DepositInsurance (our receipts) and DepositCollateral (our portfolios) — no UpdateOracleAmm, no
 *  trades. Values: insurance = receipt shares x market insurance / total shares; portfolios = capital + lockedMm + posPnl.
 *  DRY by default; --live (mainnet needs CONFIRM_MAINNET=yes). Idempotent: a target already at/above its goal is skipped.
 *  Conservation V == SPL == C+I+R+S+Rew is printed after the deposits (scripts/_r4-eth-lib.ts) — also standalone via --check.
 *  Usage: SOLANA_RPC_URL=... [TOTAL_USD=6942] npx tsx scripts/lean-mainnet-r4-topup.ts [--live] */
import { Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { getAssociatedTokenAddress, getAccount } from "@solana/spl-token";
import * as fs from "fs";
import { depositCollateral, depositInsurance, deriveDexVault, parseInsReceipt, parseMarket, parsePortfolio, type VaultAccounts } from "../src/lean/index.js";
import { makeConn, readManifest, pflValue, insValue, mask, U, conservation } from "./_r4-eth-lib.js";

const LIVE = process.argv.includes("--live");
const conn = makeConn(process.env.SOLANA_RPC_URL!);
const MANI = process.env.LEAN_MANIFEST ?? "lean-mainnet-r4.json";
const m = readManifest(MANI);
const TOTAL = BigInt(Math.round(Number(process.env.TOTAL_USD ?? "6942") * 1e6));
const GOAL = TOTAL / 5n;
const funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`${process.env.HOME}/.config/solana/id.json`, "utf8"))));
const P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex), USDC = new PublicKey(m.usdc);
const V: VaultAccounts = { dex: DEX, mint: USDC, vault: deriveDexVault(P, DEX)[0] };

type T = { name: string; kind: "ins" | "pfl"; acct: PublicKey; market?: PublicKey };
const TARGETS: T[] = [
  { name: "btcInsurance", kind: "ins", acct: new PublicKey(m.markets.BTC.insReceipt), market: new PublicKey(m.markets.BTC.market) },
  { name: "ethInsurance", kind: "ins", acct: new PublicKey(m.markets.ETH.insReceipt), market: new PublicKey(m.markets.ETH.market) },
  { name: "vaultPortfolio", kind: "pfl", acct: new PublicKey(m.prizes.vaultPortfolio) },
  { name: "userCross", kind: "pfl", acct: new PublicKey(m.prizes.userCross) },
  { name: "ammLp", kind: "pfl", acct: new PublicKey(m.ammVault.lpPortfolio) },
];

async function valueOf(t: T): Promise<bigint> {
  if (t.kind === "pfl") return pflValue(parsePortfolio(Buffer.from((await conn.getAccountInfo(t.acct, "confirmed"))!.data)));
  const [r, mk] = await conn.getMultipleAccountsInfo([t.acct, t.market!], "confirmed");
  return insValue(parseInsReceipt(Buffer.from(r!.data)).shares, parseMarket(Buffer.from(mk!.data)));
}

(async () => {
  const cluster = (await conn.getGenesisHash()) === "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" ? "mainnet-beta" : "devnet";
  if (LIVE && cluster === "mainnet-beta" && process.env.CONFIRM_MAINNET !== "yes") throw new Error("refusing mainnet without CONFIRM_MAINNET=yes");
  const tok = await getAssociatedTokenAddress(USDC, funder.publicKey);
  const bal = (await getAccount(conn, tok, "confirmed")).amount;
  console.log(`${LIVE ? "LIVE" : "DRY"} round-4 TOP-UP on ${cluster}: total $${U(TOTAL)} = 5 x $${U(GOAL)}; wallet USDC $${U(bal)}`);
  const plan: { t: T; now: bigint; add: bigint }[] = [];
  for (const t of TARGETS) { const now = await valueOf(t); plan.push({ t, now, add: now >= GOAL ? 0n : GOAL - now }); }
  const need = plan.reduce((a, p) => a + p.add, 0n);
  for (const p of plan) console.log(`  ${p.t.name.padEnd(15)} now $${U(p.now).padStart(12)} -> +$${U(p.add).padStart(10)}  (${p.t.acct.toBase58()})`);
  console.log(`  total deposits $${U(need)}; wallet $${U(bal)} ${bal >= need ? "OK" : "INSUFFICIENT"}`);
  if (bal < need) throw new Error("not enough USDC in the funder wallet");
  if (process.argv.includes("--check")) { console.log(`  conservation: ${JSON.stringify(await conservation(conn, P, DEX), (_, v) => typeof v === "bigint" ? U(v) : v)}`); }
  if (!LIVE) { console.log("TOP-UP DRY: nothing sent"); return; }
  let ok = 0;
  for (const p of plan) {
    if (p.add === 0n) { console.log(`  skip ${p.t.name} (already at the goal)`); continue; }
    const ix = p.t.kind === "ins"
      ? depositInsurance(P, V, { market: p.t.market!, receipt: p.t.acct, lp: funder.publicKey, sourceToken: tok, amount: p.add })
      : depositCollateral(P, V, { portfolio: p.t.acct, depositor: funder.publicKey, sourceToken: tok, amount: p.add });
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [funder], { commitment: "confirmed" });
    const after = await valueOf(p.t);
    const hit = after >= GOAL && after - GOAL <= 10n; // insurance share rounding may land a few micro-USDC off
    console.log(`  ${hit ? "OK  " : "WARN"} ${p.t.name}: +$${U(p.add)} -> $${U(after)} (${sig.slice(0, 16)}…)`);
    if (hit) ok++;
  }
  const fin: bigint[] = []; for (const t of TARGETS) fin.push(await valueOf(t));
  console.log(`  final: ${TARGETS.map((t, i) => `${t.name} $${U(fin[i])}`).join(" | ")} | TOTAL $${U(fin.reduce((a, b) => a + b, 0n))}`);
  const c = await conservation(conn, P, DEX);
  console.log(`  conservation: ${JSON.stringify(c, (_, v) => typeof v === "bigint" ? U(v) : v)}`);
  console.log(`TOP-UP LIVE: ${ok} topped up`);
})().catch((e) => { console.error("ERR", mask(String((e as Error)?.message ?? e)).slice(0, 400)); process.exit(1); });
