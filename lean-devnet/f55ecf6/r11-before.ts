/** DEVNET ONLY. The BEFORE of the two f55ecf6 vault fixes, on the round-10 mirror (296 B vault of 9db4c10), with the
 *  PRISTINE ROUND-10 client (/home/ubuntu/build-tree/staging/cli-93d4fa0) imported by absolute path:
 *    stale   DepositVault $1 of the FUNDER onto a fresh receipt with RefreshLegs only (no oracle update in its slot), SENT
 *            without preflight: round 10 accepts it (bug check C1). The receipt is ours: the migration's step 2 queues and
 *            withdraws it with the prize receipt.
 *    exit    the vault has no AMM-exit instruction: data [7] to the round-10 vault program fails; the matcher's own
 *            RequestAmmExit signed by our wallet as "lpOwner" fails 111 (the LP's owner is the vault's PDA: bug check C3)
 *  Env: R11_MIRROR, R9_KEY_DIR, SOLANA_RPC_URL (lean-devnet/f55ecf6/r11.sh old <log> npx tsx <this file> ...). */
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as L from "/home/ubuntu/build-tree/staging/cli-93d4fa0/src/lean/index.js";
import { HOME, U, loadKp, makeConn, acct, readManifest, conservation, sleep } from "/home/ubuntu/build-tree/staging/cli-93d4fa0/scripts/_lean-lib.js";

const [cmd] = process.argv.slice(2);
const mani = readManifest(process.env.R11_MIRROR ?? process.env.R9_MANIFEST!);
if (!String(mani.cluster).startsWith("devnet") || Number(mani.round) !== 10) throw new Error("a devnet round-10 manifest only");
const conn = makeConn(process.env.SOLANA_RPC_URL!), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const P = new PublicKey(mani.percolator), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc), AMM = new PublicKey(mani.oracleAmmMatcher);
const VA: L.VaultAccounts = { dex: DEX, mint: MINT, vault: L.deriveDexVault(P, DEX)[0] }, fTok = getAssociatedTokenAddressSync(MINT, O);
const vi = mani.ammVault.vault, PV = new PublicKey(vi.program), VAULT = new PublicKey(vi.state), LP = new PublicKey(vi.portfolio), CTX = new PublicKey(mani.ammVault.ctx);
const say = (l: string) => console.log(L.maskSecrets(l));
const open = (p: L.Portfolio) => p.legs.filter((l) => l.side !== L.SIDE.FLAT && l.rawBasis > 0n);
async function noPreflight(ixs: TransactionInstruction[], signers: Keypair[] = []) {
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: O, recentBlockhash: blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...ixs);
  tx.sign(funder, ...signers);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 3 });
  for (let i = 0; i < 120; i++) { await sleep(500); const st = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: i > 8 })).value[0];
    if (st && (st.err || st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) { const tx2 = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }); return { sig, err: st.err ? JSON.stringify(st.err) : null, slot: BigInt(tx2?.slot ?? 0), logs: tx2?.meta?.logMessages ?? [] }; } }
  throw new Error(`${sig} not confirmed`);
}

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`ROUND-10 BEFORE on ${mani.dex}: vault ${VAULT.toBase58()} (${(await acct(conn, VAULT))!.length} B), program ${PV.toBase58()}`);
  if (cmd === "stale") {
    const ixs: TransactionInstruction[] = [];
    for (const k of [mani.prizes?.userCross, mani.canary?.portfolio].filter((x) => typeof x === "string")) { const b = await acct(conn, new PublicKey(k)); if (b) for (const l of open(L.parsePortfolio(b))) ixs.push(L.refreshLeg(P, { dex: DEX, market: l.market, portfolio: new PublicKey(k) })); }
    const markets = open(L.parsePortfolio((await acct(conn, LP))!)).map((l) => l.market);
    for (const m of markets) ixs.push(L.refreshLeg(P, { dex: DEX, market: m, portfolio: LP }));
    const rk = Keypair.generate();
    ixs.push(SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rk.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PV_RECEIPT_SIZE), space: L.PV_RECEIPT_SIZE, programId: PV }),
      L.pvDeposit(PV, VA, { vault: VAULT, receipt: rk.publicKey, owner: O, vaultPortfolio: LP, percolatorProgram: P, openLegMarkets: markets, sourceToken: fTok, amount: 1_000_000n, receiptSigner: true }));
    const r = await noPreflight(ixs, [rk]);
    const marks = await Promise.all(markets.map(async (m) => L.parseMarket((await acct(conn, m))!).lastOracleSlot));
    const rc = r.err ? null : L.parsePvReceipt((await acct(conn, rk.publicKey))!);
    say(`  DepositVault $1 with RefreshLegs only (NO oracle update in the transaction), sent without preflight: ${r.err ? `FAILED ${r.err}` : "LANDED"} in slot ${r.slot} (${r.sig}); the markets' last oracle update: [${marks.map((s) => (s >= r.slot ? `${s} (same slot)` : `${s} = ${r.slot - s} slots before`)).join(", ")}]${rc ? `; receipt ${rk.publicKey.toBase58()} holds ${rc.shares} shares` : ""}`);
    say(`  ${!r.err ? "REPRODUCES (round 10): a deposit priced on the mark of the last keeper tick is accepted" : "did not reproduce"}`);
  } else if (cmd === "exit") {
    const r7 = await noPreflight([new TransactionInstruction({ programId: PV, keys: [{ pubkey: VAULT, isSigner: false, isWritable: false }, { pubkey: LP, isSigner: false, isWritable: false }, { pubkey: L.deriveVaultAuthority(PV, VAULT)[0], isSigner: false, isWritable: false }, { pubkey: AMM, isSigner: false, isWritable: false }, { pubkey: CTX, isSigner: false, isWritable: true }], data: Buffer.from([7]) })]);
    say(`  data [7] (f55ecf6's RequestVaultAmmExit) to the round-10 vault program: ${r7.err ? `FAILED ${r7.err}` : "LANDED?!"} (${r7.sig}) — round 10 has no such instruction`);
    const rm = await noPreflight([L.oracleAmmRequestExit(AMM, { ctx: CTX, lpPortfolio: LP, lpOwner: O })]);
    say(`  the matcher's RequestAmmExit with our wallet as lpOwner: ${rm.err ? `FAILED ${rm.err}` : "LANDED?!"} (${rm.sig}) — the LP's owner is the vault's PDA, and the round-10 vault never signs it: the ctx's exit cooldown is unusable for the vault LP`);
    say(`  ctx.exitRequestSlot ${L.parseOracleAmmCtx((await acct(conn, CTX))!).exitRequestSlot}`);
  } else throw new Error("usage: r11-before.ts stale | exit");
  say(`conservation: ${(await conservation(conn, P, DEX)).line}`);
  process.exit(0);
})().catch((e) => { console.error(L.maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1500)); process.exit(1); });
