/** DEVNET ONLY. Helpers of the round 8 -> 9 migration rehearsal on the devnet mirror (the migration script itself signs
 *  with the funder only and never for anybody else). Raw round-8 (2bb0aa2) instructions, as in lean-mainnet-r9-migrate.ts.
 *    canary        a small second taker of the funder against the mirror's OLD ctx (long BTC + short ETH, ~$4 a leg),
 *                  recorded as the mirror manifest's `canary`: the close-out then has two takers, like mainnet
 *    third-exit    the THIRD PARTY (key r9-third.json) leaves the BTC insurance pool with ITS OWN key: Withdraw of its
 *                  104 B receipt T under its matured request + CloseReceipt
 *  Env: R9_MANIFEST, R9_KEY_DIR, SOLANA_RPC_URL. */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { assertCluster, deriveDexVault, maskSecrets, parseMarket, parsePortfolio, initPortfolio, depositCollateral, depositBuffer, tradeWithMatcher, withLegRefresh, PORTFOLIO_SIZE, SIDE, TRADE_MODE, type VaultAccounts } from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, writeManifest, keypairFile, conservation, pythCranker, sleep, errName } from "./_lean-lib.js";

const cmd = process.argv[2];
const MANI = process.env.R9_MANIFEST!, mani = readManifest(MANI), KEY_DIR = process.env.R9_KEY_DIR!;
if (!String(mani.cluster).startsWith("devnet")) throw new Error("devnet manifests only");
const conn = makeConn(process.env.SOLANA_RPC_URL!), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), INSM = new PublicKey(mani.insuranceModule), AMM = new PublicKey(mani.oracleAmmMatcher), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc);
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const say = (l: string) => console.log(maskSecrets(l));
const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });

(async () => {
  await assertCluster(conn, "devnet");
  if (cmd === "third-exit") {
    const third = loadKp(`${KEY_DIR}/r9-third.json`), T = loadKp(`${KEY_DIR}/r9-receipt-T.json`).publicKey, tTok = getAssociatedTokenAddressSync(MINT, third.publicKey);
    const d = await acct(conn, T); if (!d) { say(`receipt T ${T.toBase58()} is closed already`); return; }
    const shares = d.readBigUInt64LE(8), pool = new PublicKey(d.subarray(16, 48)), market = new PublicKey((await acct(conn, pool))!.subarray(88, 120));
    const before = BigInt((await conn.getTokenAccountBalance(tTok)).value.amount);
    const ixs = [...(shares > 0n ? [new TransactionInstruction({ programId: INSM, data: Buffer.concat([Buffer.from([2]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64LE(shares); return b; })()]),
      keys: [w(pool), w(T), r(third.publicKey, true), w(DEX), w(market), w(tTok), r(MINT), w(VA.vault), r(TOKEN_PROGRAM_ID), r(P)] })] : []),
      new TransactionInstruction({ programId: INSM, data: Buffer.from([3]), keys: [w(T), w(third.publicKey, true)] })];
    const sig = await sendTx(conn, third, ixs);
    say(`THIRD PARTY ${third.publicKey.toBase58()} (its own key signs and pays): Withdraw of the ${shares} shares of its ${d.length} B receipt ${T.toBase58()} under its matured request + CloseReceipt: ${sig} -> paid $${U(BigInt((await conn.getTokenAccountBalance(tTok)).value.amount) - before)} to ITS token account; the receipt account is ${(await acct(conn, T)) ? "STILL THERE" : "closed"}`);
  } else if (cmd === "canary") {
    if (mani.canary?.portfolio) { say(`the mirror already has a canary ${mani.canary.portfolio}`); return; }
    const kp = keypairFile(`${KEY_DIR}/r9-mirror-canary.json`, true).kp, C = kp.publicKey, fTok = getAssociatedTokenAddressSync(MINT, O), CTX = new PublicKey(mani.ammVault.ctx), LP = new PublicKey(mani.ammVault.vault.portfolio);
    if (!(await acct(conn, C))) say(`portfolio ${C.toBase58()} + $3: ${await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: C, lamports: await conn.getMinimumBalanceForRentExemption(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
      initPortfolio(P, { dex: DEX, portfolio: C, owner: O }), depositCollateral(P, VA, { portfolio: C, depositor: O, sourceToken: fTok, amount: 3_000_000n })], [kp as Keypair])}`);
    const ctx = (await acct(conn, CTX))!;   // 1,712 B: slots at 304, stride 176, feed account at +40
    for (const [i, s] of ["BTC", "ETH"].entries()) {
      const market = new PublicKey(mani.markets[s].market), e = mani.pythOracle.markets[s], long = i === 0;
      for (let t = 0; t < 6; t++) {
        if (parsePortfolio((await acct(conn, C))!).legs.some((l) => l.market.equals(market) && l.side !== SIDE.FLAT && l.rawBasis > 0n)) break;
        await pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(mani.markets[s].adapterCfg), percolator: P, market, feedId: e.feedId, symbol: s, shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "r9c", log: () => undefined }).crank().catch((x) => say(`  (crank ${s}: ${errName(x)})`));
        const m = parseMarket((await acct(conn, market))!), qty = (4_000_000n * 1_000_000n) / m.markPrice, feed = new PublicKey(ctx.subarray(304 + i * 176 + 40, 304 + i * 176 + 72));
        const base = tradeWithMatcher(P, { dex: DEX, takerPortfolio: C, taker: O, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, extraAccounts: [feed], legs: [{ market, mode: TRADE_MODE.OPEN, takerIsLong: long, maxQty: qty, limitPrice: long ? (m.markPrice * 101n) / 100n : (m.markPrice * 99n) / 100n }] });
        try { say(`  ${s}: ${long ? "buy" : "sell"} ${qty} against the old ctx: ${await sendTx(conn, funder, (await withLegRefresh(conn, [base], { percolator: P })).instructions, [], 900_000)}`); } catch (x) { say(`  ${s}: refused (${errName(x)}), retrying`); await sleep(1500); }
      }
    }
    const p = parsePortfolio((await acct(conn, C))!), legs = p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
    if (legs.length !== 2) throw new Error("the canary did not open both legs");
    mani.canary = { portfolio: C.toBase58(), usd: "3.000000", note: "rehearsal only: a second taker of the funder against the mirror's round-8 ctx (opened with raw round-8 instructions)", at: new Date().toISOString() };
    writeManifest(MANI, mani);
    say(`canary ${C.toBase58()} (owner = the funder): [${legs.map((l) => `${l.sideName} ${l.rawBasis}`).join(", ")}], capital $${U(p.capital)} + locked $${U(p.totalLockedMm)}; recorded in ${MANI}`);
  } else if (cmd === "topup") {
    // core op 24 DepositBuffer into each mirror market (the funder is their bufferAuth): makes the recovered money
    // large enough that the NEW round's ctx (inventory cap = 110 % of a cross leg) has room for a $2 canary
    const amount = BigInt(Math.round(Number(process.argv[3]) * 1e6)), fTok = getAssociatedTokenAddressSync(MINT, O);
    for (const s of Object.keys(mani.markets)) { const market = new PublicKey(mani.markets[s].market);
      say(`${s}: DepositBuffer $${U(amount)} (core op 24, the funder): ${await sendTx(conn, funder, [depositBuffer(P, VA, { market, depositor: O, sourceToken: fTok, amount })])} -> buffer $${U(parseMarket((await acct(conn, market))!).buffer ?? 0n)}`); }
  } else if (cmd === "dup-exit") {
    // R9_MANIFEST = the NEW (round 9) manifest. The interrupted step-4 run (V2_TEST_ABORT_AFTER=BTC.insurance) exposed a
    // resume bug of the deploy runbook (fixed since): the BTC insurance was deposited TWICE, on two 136 B receipts of
    // the funder. The first one (TARGET - 1000 shares, minted into the empty pool) is the prize as planned: it becomes
    // the manifest's insReceipt; the second one leaves through the pool's queue (RequestWithdraw, delay, Withdraw, Close).
    const L = await import("../src/lean/index.js"), e = mani.markets.BTC, market = new PublicKey(e.market), pool = new PublicKey(e.insPool), fTok = getAssociatedTokenAddressSync(MINT, O);
    const all = (await conn.getProgramAccounts(INSM, { filters: [{ dataSize: L.MODULE_INS_RECEIPT_SIZE }, { memcmp: { offset: 16, bytes: pool.toBase58() } }, { memcmp: { offset: 48, bytes: O.toBase58() } }] })).map((a) => ({ key: a.pubkey, rc: L.parseModuleInsReceipt(Buffer.from(a.account.data)) }));
    const pl = L.parseInsPool((await acct(conn, pool))!), first = all.find((x) => x.rc.shares === BigInt(e.insuranceDeposited) - 1000n), dup = all.find((x) => x !== first && x.rc.shares > 0n);
    say(`BTC insurance pool ${pool.toBase58()}: totalShares ${pl.totalShares}; receipts of the funder: ${all.map((x) => `${x.key.toBase58()} ${x.rc.shares} shares`).join(", ")}`);
    if (!first || !dup) throw new Error("not the two-receipt state this command repairs");
    const base = { market, owner: O, percolatorProgram: P, poolCooldownSlots: BigInt(e.insCooldownSlots), poolWithdrawDelaySlots: BigInt(e.insWithdrawDelaySlots), poolKind: 0 as const };
    if (dup.rc.pendingWithdrawShares === 0n) say(`RequestWithdraw of the duplicate's ${dup.rc.shares} shares: ${await sendTx(conn, funder, [L.insRequestWithdraw(INSM, { ...base, receipt: dup.key, shares: dup.rc.shares })])}`);
    const unlock = L.parseModuleInsReceipt((await acct(conn, dup.key))!).withdrawUnlockSlot;
    for (;;) { const c = BigInt(await conn.getSlot("confirmed")); if (c > unlock) break; await sleep(Math.min(15_000, Number(unlock - c) * 300 + 500)); }
    const before = BigInt((await conn.getTokenAccountBalance(fTok)).value.amount);
    const sig = await sendTx(conn, funder, [L.insWithdraw(INSM, VA, { ...base, receipt: dup.key, destToken: fTok, burnShares: dup.rc.shares }), L.insCloseReceipt(INSM, { receipt: dup.key, owner: O })]);
    mani.markets.BTC.insReceipt = first.key.toBase58(); writeManifest(MANI, mani);
    const m = parseMarket((await acct(conn, market))!);
    say(`duplicate ${dup.key.toBase58()}: Withdraw + CloseReceipt after the delay (unlock slot ${unlock}): ${sig} -> paid $${U(BigInt((await conn.getTokenAccountBalance(fTok)).value.amount) - before)}; the market keeps insurance $${U(m.insurance)} + fronted $${U(m.insFronted)}, totalShares ${L.parseInsPool((await acct(conn, pool))!).totalShares}; manifest insReceipt = ${first.key.toBase58()} (${first.rc.shares} shares)`);
  } else throw new Error("usage: _r9-migrate-rehearsal-devnet.ts canary | third-exit | topup <usd> | dup-exit");
  say(`conservation: ${(await conservation(conn, P, DEX)).line}`);
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1500)); process.exit(1); });
