/** DEVNET ONLY (rehearsal of scripts/lean-mainnet-r8-migrate.ts): what mainnet has and the fresh mirror lacks.
 *    setup   a THIRD PARTY (its own key, KEY_DIR/third.json) deposits $5 into the old BTC insurance pool on a fresh
 *            88 B receipt — the migration must STOP on it; and the funder gets two EMPTY 88 B receipts ($2 in and out
 *            again) like the ones the round-7 smoke left on mainnet — the migration must close them.
 *    out     the third party withdraws its shares and closes its receipt (the old module must still be live).
 *  Env: R8_MANIFEST (the mirror's manifest), R8_KEY_DIR, SOLANA_RPC_URL. The old receipts are 88 B: the client's builders
 *  give the same Deposit / Withdraw / CloseReceipt bytes and the same delay-0 pool address as the old module's. */
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { assertCluster, deriveDexVault, insDeposit, insWithdraw, insCloseReceipt, maskSecrets, type VaultAccounts } from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, keypairFile, conservation } from "./_lean-lib.js";

const OLD_RECEIPT = 88;
const cmd = process.argv[2];
if (cmd !== "setup" && cmd !== "out") throw new Error("usage: _r8-devnet-third.ts setup | out");
const mani = readManifest(process.env.R8_MANIFEST!), KEY_DIR = process.env.R8_KEY_DIR!;
if (!String(mani.cluster).startsWith("devnet")) throw new Error("devnet manifests only");
const conn = makeConn(process.env.SOLANA_RPC_URL!);
const funder = loadKp(`${HOME}/.config/solana/id.json`), third = keypairFile(`${KEY_DIR}/third.json`, true).kp;
const P = new PublicKey(mani.percolator), INSM = new PublicKey(mani.insuranceModule), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const say = (l: string) => console.log(maskSecrets(l));
const shares = async (k: PublicKey) => (await acct(conn, k))!.readBigUInt64LE(8);
const base = (s: string, owner: PublicKey) => ({ market: new PublicKey(mani.markets[s].market), owner, percolatorProgram: P, poolCooldownSlots: BigInt(mani.markets[s].insCooldownSlots ?? "0") });

(async () => {
  await assertCluster(conn, "devnet");
  const rent = await conn.getMinimumBalanceForRentExemption(OLD_RECEIPT);
  const mk = (payer: PublicKey, k: PublicKey) => SystemProgram.createAccount({ fromPubkey: payer, newAccountPubkey: k, lamports: rent, space: OLD_RECEIPT, programId: INSM });
  const stateFile = `${KEY_DIR}/third-receipt.json`;
  if (cmd === "setup") {
    if ((await conn.getBalance(third.publicKey)) < 20_000_000) await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: third.publicKey, lamports: 50_000_000 })]);
    const tTok = (await getOrCreateAssociatedTokenAccount(conn, funder, MINT, third.publicKey)).address;
    await mintTo(conn, funder, MINT, tTok, funder, 20_000_000n);
    const rc = keypairFile(stateFile, true).kp;
    const sig = await sendTx(conn, third, [mk(third.publicKey, rc.publicKey), insDeposit(INSM, VA, { ...base("BTC", third.publicKey), receipt: rc.publicKey, sourceToken: tTok, amount: 5_000_000n, receiptSigner: true })], [rc]);
    say(`third party ${third.publicKey.toBase58()}: $5 into the old BTC pool on the 88 B receipt ${rc.publicKey.toBase58()} = ${await shares(rc.publicKey)} shares (${sig})`);
    const fTok = getAssociatedTokenAddressSync(MINT, funder.publicKey);
    for (const s of ["BTC", "ETH"]) {
      const e = Keypair.generate();
      const s1 = await sendTx(conn, funder, [mk(funder.publicKey, e.publicKey), insDeposit(INSM, VA, { ...base(s, funder.publicKey), receipt: e.publicKey, sourceToken: fTok, amount: 2_000_000n, receiptSigner: true })], [e]);
      const s2 = await sendTx(conn, funder, [insWithdraw(INSM, VA, { ...base(s, funder.publicKey), receipt: e.publicKey, destToken: fTok, burnShares: await shares(e.publicKey) })]);
      say(`funder: an EMPTY 88 B receipt ${e.publicKey.toBase58()} of the old ${s} pool ($2 in ${s1}, out ${s2}): ${await shares(e.publicKey)} shares`);
    }
  } else {
    const rc = loadKp(stateFile).publicKey, tTok = getAssociatedTokenAddressSync(MINT, third.publicKey), sh = await shares(rc);
    const sig = await sendTx(conn, third, [...(sh > 0n ? [insWithdraw(INSM, VA, { ...base("BTC", third.publicKey), receipt: rc, destToken: tTok, burnShares: sh })] : []), insCloseReceipt(INSM, { receipt: rc, owner: third.publicKey })]);
    say(`third party ${third.publicKey.toBase58()}: withdrew its ${sh} shares and closed its receipt ${rc.toBase58()} (${sig}); it holds $${U(BigInt((await conn.getTokenAccountBalance(tTok)).value.amount))}`);
  }
  say(`conservation: ${(await conservation(conn, P, DEX)).line}`);
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 900)); process.exit(1); });
