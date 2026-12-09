/** DEVNET ONLY. Is an IN-PLACE upgrade of the insurance module 2bb0aa2 -> 9f41737 safe for the accounts of a live round?
 *  Works on a devnet mirror of round 8 (160 B pools with a withdraw delay, 104 B receipts with money). The instruction
 *  bytes are built HERE, raw, for both receipt sizes and both RequestWithdraw account lists, so the same script runs
 *  against either build whatever ABI src/lean speaks.
 *    setup     (old code) on the BTC pool: receipt A ($3, all shares queued), B ($3, nothing queued), E ($2, queued,
 *              withdrawn after the delay: EMPTY, not closed), T (a third party's $2, queued); waits until A / T matured
 *    matrix    simulate (nothing is sent) every op on every receipt of both pools: Deposit, RequestWithdraw with 3 and
 *              with 4 accounts, CancelWithdraw, Withdraw, CloseReceipt — what the DEPLOYED code answers right now
 *    new136    (new code) a fresh 136 B receipt on the OLD 160 B pool: deposit, request, early withdraw, cancel, request,
 *              wait, withdraw, close
 *    rescue    (old code again, after a rollback) receipt A: Withdraw under its matured request + CloseReceipt
 *  Env: R9_MANIFEST, R9_KEY_DIR, SOLANA_RPC_URL. */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { assertCluster, deriveDexVault, maskSecrets, parseMarket } from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, keypairFile, conservation, simulate, sleep, programCodeHash } from "./_lean-lib.js";

const cmd = process.argv[2];
const mani = readManifest(process.env.R9_MANIFEST!), KEY_DIR = process.env.R9_KEY_DIR!;
if (!String(mani.cluster).startsWith("devnet")) throw new Error("devnet manifests only");
const conn = makeConn(process.env.SOLANA_RPC_URL!);
const funder = loadKp(`${HOME}/.config/solana/id.json`), third = keypairFile(`${KEY_DIR}/r9-third.json`, true).kp;
const P = new PublicKey(mani.percolator), INSM = new PublicKey(mani.insuranceModule), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const VAULT = deriveDexVault(P, DEX)[0];
const say = (l: string) => console.log(maskSecrets(l));
const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });
const u64 = (op: number, ...v: bigint[]) => { const b = Buffer.alloc(1 + 8 * v.length); b.writeUInt8(op, 0); v.forEach((x, i) => b.writeBigUInt64LE(x, 1 + 8 * i)); return b; };
const ix = (keys: AccountMeta[], data: Buffer) => new TransactionInstruction({ programId: INSM, keys, data });
interface Mk { sym: string; market: PublicKey; pool: PublicKey; delay: bigint }
const mk = (s: string): Mk => ({ sym: s, market: new PublicKey(mani.markets[s].market), pool: new PublicKey(mani.markets[s].insPool), delay: BigInt(mani.markets[s].insWithdrawDelaySlots ?? "0") });
const move = (m: Mk, receipt: PublicKey, owner: PublicKey, tok: PublicKey, receiptSigner = false) =>
  [w(m.pool), w(receipt, receiptSigner), r(owner, true), w(DEX), w(m.market), w(tok), r(MINT), w(VAULT), r(TOKEN_PROGRAM_ID), r(P)];
const ixDeposit = (m: Mk, receipt: PublicKey, owner: PublicKey, tok: PublicKey, amount: bigint, receiptSigner = false) => ix(move(m, receipt, owner, tok, receiptSigner), u64(1, amount));
const ixWithdraw = (m: Mk, receipt: PublicKey, owner: PublicKey, tok: PublicKey, burn: bigint) => ix(move(m, receipt, owner, tok), u64(2, burn));
const ixClose = (receipt: PublicKey, owner: PublicKey) => ix([w(receipt), w(owner, true)], Buffer.from([3]));
/** 2bb0aa2: pool, receipt, owner. 9f41737: pool, receipt, owner, market. */
const ixRequest = (m: Mk, receipt: PublicKey, owner: PublicKey, shares: bigint, withMarket: boolean) => ix([r(m.pool), w(receipt), r(owner, true), ...(withMarket ? [r(m.market)] : [])], u64(4, shares));
const ixCancel = (receipt: PublicKey, owner: PublicKey) => ix([w(receipt), r(owner, true)], Buffer.from([5]));
const rec = async (k: PublicKey) => { const d = await acct(conn, k); return d ? { size: d.length, magic: d.readUInt32LE(0), shares: d.readBigUInt64LE(8), owner: new PublicKey(d.subarray(48, 80)), pending: d.length >= 104 ? d.readBigUInt64LE(88) : 0n, unlock: d.length >= 104 ? d.readBigUInt64LE(96) : 0n, cap: d.length >= 136 ? d.readBigUInt64LE(120) : null, start: d.length >= 136 ? d.readBigUInt64LE(104) : null, min: d.length >= 136 ? d.readBigUInt64LE(128) : null } : null; };
const mkAcc = async (payer: PublicKey, k: PublicKey, size: number) => SystemProgram.createAccount({ fromPubkey: payer, newAccountPubkey: k, lamports: await conn.getMinimumBalanceForRentExemption(size), space: size, programId: INSM });
const waitSlot = async (s: bigint) => { for (;;) { const c = BigInt(await conn.getSlot("confirmed")); if (c >= s) return c; await sleep(Math.min(20_000, Number(s - c) * 300 + 500)); } };
const code = async () => { for (const [rev, len] of [["2bb0aa2", 19_120], ["9f41737", 21_704]] as const) { const h = await programCodeHash(conn, INSM, len); if (h?.restZero) return `insurance_module ${INSM.toBase58()} runs the ${rev} build (${len} B, sha256 ${h.sha256.slice(0, 16)}…)`; } return `insurance_module ${INSM.toBase58()}: unknown code`; };

(async () => {
  await assertCluster(conn, "devnet");
  const fTok = getAssociatedTokenAddressSync(MINT, funder.publicKey), tTok = getAssociatedTokenAddressSync(MINT, third.publicKey);
  const B = mk("BTC");
  say(`[${cmd}] ${await code()}; slot ${await conn.getSlot("confirmed")}`);
  if (cmd === "setup") {
    if ((await conn.getBalance(third.publicKey)) < 20_000_000) await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: third.publicKey, lamports: 50_000_000 })]);
    await getOrCreateAssociatedTokenAccount(conn, funder, MINT, third.publicKey);
    await mintTo(conn, funder, MINT, tTok, funder, 20_000_000n);
    const plan: [string, Keypair, PublicKey, bigint, boolean][] = [["A", funder, fTok, 3_000_000n, true], ["B", funder, fTok, 3_000_000n, false], ["E", funder, fTok, 2_000_000n, true], ["T", third, tTok, 2_000_000n, true]];
    let unlock = 0n;
    for (const [name, owner, tok, amount, queue] of plan) {
      const k = keypairFile(`${KEY_DIR}/r9-receipt-${name}.json`, true).kp;
      if (await acct(conn, k.publicKey)) { say(`  ${name} exists`); continue; }
      const s1 = await sendTx(conn, owner, [await mkAcc(owner.publicKey, k.publicKey, 104), ixDeposit(B, k.publicKey, owner.publicKey, tok, amount, true)], [k]);
      let x = (await rec(k.publicKey))!;
      const s2 = queue ? await sendTx(conn, owner, [ixRequest(B, k.publicKey, owner.publicKey, x.shares, false)]) : "-";
      x = (await rec(k.publicKey))!; if (x.unlock > unlock) unlock = x.unlock;
      say(`  ${name} ${k.publicKey.toBase58()} (104 B, owner ${owner === third ? "THIRD PARTY" : "funder"}): $${U(amount)} -> ${x.shares} shares (${s1}); request ${s2}: pending ${x.pending} unlock ${x.unlock}`);
    }
    say(`  waiting for slot ${unlock} (the delay is ${B.delay} slots) …`); await waitSlot(unlock + 2n);
    const E = loadKp(`${KEY_DIR}/r9-receipt-E.json`).publicKey, e = (await rec(E))!;
    if (e.shares > 0n) say(`  E: Withdraw ${e.shares} shares under the matured request: ${await sendTx(conn, funder, [ixWithdraw(B, E, funder.publicKey, fTok, e.shares)])} -> shares ${(await rec(E))!.shares} (EMPTY, not closed)`);
  } else if (cmd === "matrix") {
    const all = await conn.getProgramAccounts(INSM, { commitment: "confirmed" });
    for (const s of Object.keys(mani.markets)) {
      const m = mk(s), pd = (await acct(conn, m.pool))!, M = parseMarket((await acct(conn, m.market))!);
      say(`${s} pool ${m.pool.toBase58()}: ${pd.length} B, byte 5 ${pd[5]}, totalShares ${pd.readBigUInt64LE(16)}, delay ${pd.readBigUInt64LE(152)}; I $${U(M.insurance)}`);
      for (const a of all) {
        const d = a.account.data;
        if (d.length === 160 || d.length < 80 || !new PublicKey(d.subarray(16, 48)).equals(m.pool)) continue;
        const x = (await rec(a.pubkey))!, own = x.owner, tok = own.equals(third.publicKey) ? tTok : fTok, slot = BigInt(await conn.getSlot("confirmed"));
        const burn = x.pending > 0n ? x.pending : x.shares > 0n ? x.shares : 1n;
        const ops: [string, TransactionInstruction][] = [["Deposit $1", ixDeposit(m, a.pubkey, own, tok, 1_000_000n)], ["RequestWithdraw (3 accounts, 2bb0aa2)", ixRequest(m, a.pubkey, own, x.shares > 0n ? x.shares : 1n, false)],
          ["RequestWithdraw (4 accounts, 9f41737)", ixRequest(m, a.pubkey, own, x.shares > 0n ? x.shares : 1n, true)], ["CancelWithdraw", ixCancel(a.pubkey, own)], [`Withdraw ${burn}`, ixWithdraw(m, a.pubkey, own, tok, burn)], ["CloseReceipt", ixClose(a.pubkey, own)]];
        say(`  receipt ${a.pubkey.toBase58()} ${x.size} B magic 0x${x.magic.toString(16)} owner ${own.equals(funder.publicKey) ? "funder" : own.equals(third.publicKey) ? "THIRD PARTY" : own.toBase58()} shares ${x.shares} pending ${x.pending} unlock ${x.unlock}${x.pending > 0n ? (slot >= x.unlock ? " (MATURED)" : " (not matured)") : ""}${x.cap !== null ? ` cap ${x.cap} start ${x.start} minShares ${x.min}` : ""}`);
        for (const [name, i] of ops) { const sim = await simulate(conn, own, [i]); say(`      ${name.padEnd(40)} ${sim.ok ? "OK" : `FAIL ${sim.name}`}`); }
      }
    }
  } else if (cmd === "new136") {
    const k = Keypair.generate();
    say(`  a fresh 136 B receipt ${k.publicKey.toBase58()} on the OLD 160 B BTC pool ${B.pool.toBase58()}`);
    say(`  Deposit $2 (fresh receipt signs): ${await sendTx(conn, funder, [await mkAcc(funder.publicKey, k.publicKey, 136), ixDeposit(B, k.publicKey, funder.publicKey, fTok, 2_000_000n, true)], [k])}`);
    let x = (await rec(k.publicKey))!; say(`    shares ${x.shares} start ${x.start} minShares ${x.min}`);
    say(`  RequestWithdraw with 3 accounts (the 2bb0aa2 client): ${(await simulate(conn, funder.publicKey, [ixRequest(B, k.publicKey, funder.publicKey, x.shares, false)])).name}`);
    say(`  RequestWithdraw (4 accounts): ${await sendTx(conn, funder, [ixRequest(B, k.publicKey, funder.publicKey, x.shares, true)])}`);
    x = (await rec(k.publicKey))!; say(`    pending ${x.pending} unlock ${x.unlock} exitCapPayout ${x.cap}`);
    say(`  Withdraw before the unlock slot: ${(await simulate(conn, funder.publicKey, [ixWithdraw(B, k.publicKey, funder.publicKey, fTok, x.shares)])).name}`);
    say(`  CancelWithdraw: ${await sendTx(conn, funder, [ixCancel(k.publicKey, funder.publicKey)])}`);
    say(`  RequestWithdraw again: ${await sendTx(conn, funder, [ixRequest(B, k.publicKey, funder.publicKey, x.shares, true)])}`);
    x = (await rec(k.publicKey))!; say(`    pending ${x.pending} unlock ${x.unlock} start ${x.start}; waiting …`); await waitSlot(x.unlock + 2n);
    const before = BigInt((await conn.getTokenAccountBalance(fTok)).value.amount);
    say(`  Withdraw + CloseReceipt: ${await sendTx(conn, funder, [ixWithdraw(B, k.publicKey, funder.publicKey, fTok, x.shares), ixClose(k.publicKey, funder.publicKey)])} -> paid $${U(BigInt((await conn.getTokenAccountBalance(fTok)).value.amount) - before)}`);
  } else if (cmd === "rescue") {
    const A = loadKp(`${KEY_DIR}/r9-receipt-A.json`).publicKey, x = (await rec(A))!;
    const before = BigInt((await conn.getTokenAccountBalance(fTok)).value.amount);
    say(`  receipt A ${A.toBase58()} (${x.size} B, ${x.shares} shares, pending ${x.pending}): Withdraw + CloseReceipt ${await sendTx(conn, funder, [ixWithdraw(B, A, funder.publicKey, fTok, x.shares), ixClose(A, funder.publicKey)])} -> paid $${U(BigInt((await conn.getTokenAccountBalance(fTok)).value.amount) - before)}`);
  } else throw new Error("usage: _r9-inplace-devnet.ts setup | matrix | new136 | rescue");
  say(`conservation: ${(await conservation(conn, P, DEX)).line}`);
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1200)); process.exit(1); });
