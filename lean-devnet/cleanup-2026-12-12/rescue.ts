// Drive the percolator_rescue ELF (build-tree/rescue) after it replaced a retired program's code.
// usage: tsx rescue.ts <mainnet|devnet> <programId> <plan.json> [--live]
// plan: { "tokens": [{ "prefix": "rewm", "seedKey": "<cfg>", "source": "<token acct>" }], "sweep": ["<acct>", ...] }
// Without --live only prints the plan (derives PDAs, checks owners, simulates).
import { Connection, PublicKey, Keypair, Transaction, TransactionInstruction, sendAndConfirmTransaction, ComputeBudgetProgram } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, NATIVE_MINT } from "@solana/spl-token";
import { readFileSync } from "fs"; import { homedir } from "os";
const [cl, pidS, planPath] = process.argv.slice(2); const live = process.argv.includes("--live");
const c = new Connection(`https://${cl}.helius-rpc.com/?api-key=${readFileSync(homedir() + "/.helius", "utf8").trim()}`, "confirmed");
const funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(homedir() + "/.config/solana/id.json", "utf8"))));
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const pid = new PublicKey(pidS); const plan = JSON.parse(readFileSync(planPath, "utf8"));
const mask = (s: string) => s.replace(/api-key=[^&\s"]*/g, "api-key=***");
async function send(ixs: TransactionInstruction[], label: string) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), ...ixs);
  tx.feePayer = funder.publicKey; tx.recentBlockhash = (await c.getLatestBlockhash()).blockhash;
  if (!live) { const s = await c.simulateTransaction(tx, [funder]); console.log(`SIM ${label}: err=${JSON.stringify(s.value.err)}`); (s.value.logs ?? []).slice(-4).forEach((l) => console.log("   " + l)); return; }
  const sig = await sendAndConfirmTransaction(c, tx, [funder], { commitment: "confirmed" }); console.log(`TX ${label}: ${sig}`);
}
(async () => {
  console.log(`program ${pid.toBase58()} on ${cl}, live=${live}, funder SOL before ${(await c.getBalance(funder.publicKey)) / 1e9}`);
  for (const t of plan.tokens ?? []) {
    const seedKey = new PublicKey(t.seedKey); const src = new PublicKey(t.source);
    const [pda, bump] = PublicKey.findProgramAddressSync([Buffer.from(t.prefix), seedKey.toBuffer()], pid);
    const acc = await c.getParsedAccountInfo(src); const info: any = (acc.value?.data as any)?.parsed?.info;
    if (!info) { console.log(`skip ${src.toBase58()}: not a token account (already closed?)`); continue; }
    if (info.owner !== pda.toBase58()) throw new Error(`${src.toBase58()} owner ${info.owner} != PDA ${pda.toBase58()}`);
    const mint = new PublicKey(info.mint); const native = mint.equals(NATIVE_MINT);
    const dest = native ? funder.publicKey : getAssociatedTokenAddressSync(mint, funder.publicKey);
    console.log(`token ${src.toBase58()} mint=${info.mint} amount=${info.tokenAmount.amount} lamports=${acc.value!.lamports} pda=${pda.toBase58()} bump=${bump} -> ${native ? "close to funder (native)" : "transfer to " + dest.toBase58() + " then close"}`);
    const data = Buffer.concat([Buffer.from([0, bump, t.prefix.length]), Buffer.from(t.prefix)]);
    const ixs: TransactionInstruction[] = [];
    if (!native) ixs.push(createAssociatedTokenAccountIdempotentInstruction(funder.publicKey, dest, funder.publicKey, mint));
    ixs.push(new TransactionInstruction({ programId: pid, data, keys: [
      { pubkey: funder.publicKey, isSigner: true, isWritable: true }, { pubkey: TOKEN, isSigner: false, isWritable: false },
      { pubkey: pda, isSigner: false, isWritable: false }, { pubkey: seedKey, isSigner: false, isWritable: false },
      { pubkey: src, isSigner: false, isWritable: true }, { pubkey: dest, isSigner: false, isWritable: true }] }));
    await send(ixs, `rescue ${src.toBase58()}`);
  }
  const sweep: string[] = plan.sweep ?? [];
  for (let i = 0; i < sweep.length; i += 20) {
    const chunk = sweep.slice(i, i + 20).map((s) => new PublicKey(s));
    await send([new TransactionInstruction({ programId: pid, data: Buffer.from([1]), keys: [
      { pubkey: funder.publicKey, isSigner: true, isWritable: true }, ...chunk.map((k) => ({ pubkey: k, isSigner: false, isWritable: true }))] })], `sweep ${i}..${i + chunk.length - 1}`);
  }
  console.log(`funder SOL after ${(await c.getBalance(funder.publicKey)) / 1e9}; program-owned accounts left: ${(await c.getProgramAccounts(pid, { dataSlice: { offset: 0, length: 0 } })).length}`); process.exit(0);
})().catch((e) => { console.error(mask(String(e?.stack ?? e))); process.exit(1); });
