// Devnet rehearsal layout for the CH9WN rescue: copy program 2q8UKd7f (mainnet CH9WN ELF), two "cfg" accounts owned
// by it (400 B, like RewardCfg) + one 104 B "epoch" account, and per cfg: a 6-dec mock-USDC token account and a wSOL
// token account owned by PDA ["rewm", cfg] (same seeds as RewardModule.lean), funded. Writes the rescue plan JSON.
import { Connection, PublicKey, Keypair, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createMint, mintTo, createAccount, createWrappedNativeAccount, NATIVE_MINT } from "@solana/spl-token";
import { readFileSync, writeFileSync } from "fs"; import { homedir } from "os";
const c = new Connection(`https://devnet.helius-rpc.com/?api-key=${readFileSync(homedir() + "/.helius", "utf8").trim()}`, "confirmed");
const kp = (p: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p, "utf8"))));
const D = homedir() + "/.config/solana/cleanup-rescue-devnet/";
const funder = kp(homedir() + "/.config/solana/id.json"); const prog = kp(D + "program.json").publicKey;
(async () => {
  const cfgs = [kp(D + "cfg1.json"), kp(D + "cfg2.json")]; const epoch = Keypair.generate();
  const tx = new Transaction();
  for (const [k, n] of [[cfgs[0], 400], [cfgs[1], 400], [epoch, 104]] as [Keypair, number][])
    tx.add(SystemProgram.createAccount({ fromPubkey: funder.publicKey, newAccountPubkey: k.publicKey, space: n, lamports: await c.getMinimumBalanceForRentExemption(n), programId: prog }));
  console.log("program-owned accts:", await sendAndConfirmTransaction(c, tx, [funder, cfgs[0], cfgs[1], epoch]));
  const mint = await createMint(c, funder, funder.publicKey, null, 6); console.log("mock USDC mint", mint.toBase58());
  const tokens: any[] = []; const amounts = [335485n, 8326n];
  for (let i = 0; i < 2; i++) {
    const [pda] = PublicKey.findProgramAddressSync([Buffer.from("rewm"), cfgs[i].publicKey.toBuffer()], prog);
    const ta = await createAccount(c, funder, mint, pda, Keypair.generate()); await mintTo(c, funder, mint, ta, funder, amounts[i]);
    const wa = await createWrappedNativeAccount(c, funder, pda, i === 0 ? 5896368 : 119259, Keypair.generate());
    tokens.push({ prefix: "rewm", seedKey: cfgs[i].publicKey.toBase58(), source: ta.toBase58() }, { prefix: "rewm", seedKey: cfgs[i].publicKey.toBase58(), source: wa.toBase58() });
    console.log(`cfg${i + 1} ${cfgs[i].publicKey.toBase58()} pda ${pda.toBase58()} usdc ${ta.toBase58()} (${amounts[i]}) wsol ${wa.toBase58()}`);
  }
  const plan = { tokens, sweep: [cfgs[0].publicKey.toBase58(), cfgs[1].publicKey.toBase58(), epoch.publicKey.toBase58()], mockMint: mint.toBase58() };
  writeFileSync(process.argv[2], JSON.stringify(plan, null, 1)); console.log("plan written");
})().catch((e) => { console.error(String(e).replace(/api-key=[^&\s"]*/g, "api-key=***")); process.exit(1); });
