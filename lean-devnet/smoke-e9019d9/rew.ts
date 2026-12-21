/** DEVNET ONLY. smoke-e9019d9 / REVIEW-7cfca10 §1: Reward Op 0 (InitReward) runs requireCollateralMint on the dex's quote mint with
 *  the dex's allowFreeze. percProg is caller-supplied, and an e9019d9 core cannot create a PermanentDelegate dex, so the flip is only
 *  observable against a dex made by the CONTROL core (b524fb4). Every dex below except R4 / R7 is made by SMOKE_CTLCORE on both runs;
 *  only the reward program differs (NEW 166d9b2d vs CONTROL db6e906d). Each case gets its own market whose rewardRecipient is the
 *  rewm PDA of a fresh cfg under THIS reward program. cfg = RewOff.size 408 B (source b524fb4 == e9019d9).
 *    R0  on-chain reward code sha == the local ELF
 *    R1  PermanentDelegate quote mint (dex af 1, ctl core): FLIP control OK -> new InvalidAccountData
 *    R2  safe KYC mint DAS(Init) + MetadataPointer (af 1, ctl core): OK          R3  classic 82 B (af 0, ctl core): OK
 *    R4  safe KYC dex made by the core under test: OK
 *    R5  classic quote, Token-2022 PermanentDelegate TARGET mint (target arm, unchanged): same reject on both
 *    R6  MULTI-FAULT: PD dex + market whose rewardRecipient is NOT the rewm PDA (control: recipientBad, new: IAD expected)
 *    R7  Reward Ops 1-4 compact cycle on a classic dex of the core under test (fee 10 bps): StartEpoch (CPI Op 21), SubmitBid,
 *        SettleEpoch (burn), ClaimQuote; amounts compared new vs ctl. */
import { Keypair, PublicKey, SystemProgram, LAMPORTS_PER_SOL, TransactionInstruction } from "@solana/web3.js";
import { createMint, createAccount, mintTo, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, getMint,
  createInitializePermanentDelegateInstruction, createInitializeDefaultAccountStateInstruction, createInitializeMintInstruction,
  createInitializeMetadataPointerInstruction, AccountState, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import * as crypto from "crypto";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { conservation, programCodeHash } from "../../scripts/_lean-lib.js";
import { LABEL, funder, O, conn, E6, rowsFor, sendTx, acct, sleep, txCu, bal } from "./_h.js";

const { row, info, notRun, attempt, say, st } = rowsFor("rew");
const RM = new PublicKey(process.env.SMOKE_REWARD!), CC = new PublicKey(process.env.SMOKE_CTLCORE!), PT = new PublicKey(process.env.SMOKE_CORE!);
const T22 = TOKEN_2022_PROGRAM_ID, IAD = "InvalidAccountData", CFG = 408, EPOCH = 112, BID = 120;
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex").slice(0, 16);
const cuOf = async (sig: string) => { const c = await txCu(sig); const p = c?.progs.find((x) => x.prog === RM.toBase58() && x.depth === 1); return p ? p.consumed : null; };

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`REW ${LABEL}: reward ${RM.toBase58()} ctl core ${CC.toBase58()} core under test ${PT.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  { const h = await programCodeHash(conn, RM, Number(process.env.SMOKE_RLEN));
    row("R0.code", h?.sha256 === process.env.SMOKE_RSHA && !!h?.restZero, "on-chain reward code sha256 == the local ELF, rest zero", process.env.SMOKE_RSHA!.slice(0, 16), `${h?.sha256?.slice(0, 16)} restZero=${h?.restZero}`); }
  const admin = Keypair.generate(), orc = Keypair.generate();
  await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: admin.publicKey, lamports: 50_000_000 })]);

  async function t22Mint(pd: boolean, safe: boolean, dec = 6) {
    const k = Keypair.generate(), M = k.publicKey, len = 166 + (pd ? 36 : 0) + (safe ? 5 + 68 : 0);
    const ixs: TransactionInstruction[] = [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: M, lamports: await conn.getMinimumBalanceForRentExemption(len), space: len, programId: T22 })];
    if (pd) ixs.push(createInitializePermanentDelegateInstruction(M, O, T22));
    if (safe) ixs.push(createInitializeDefaultAccountStateInstruction(M, AccountState.Initialized, T22), createInitializeMetadataPointerInstruction(M, O, M, T22));
    ixs.push(createInitializeMintInstruction(M, dec, O, safe ? O : null, T22));
    await sendTx(conn, funder, ixs, [k]); return M;
  }
  const pdMint = await t22Mint(true, false), safeMint = await t22Mint(false, true), classic = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const target = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const pdTarget = await t22Mint(true, false);
  info("R.mints", `PD quote ${(await acct(conn, pdMint))!.length} B; safe quote ${(await acct(conn, safeMint))!.length} B; classic ${(await acct(conn, classic))!.length} B; target classic; PD target ${(await acct(conn, pdTarget))!.length} B`);

  async function mkDex(core: PublicKey, mint: PublicKey, tp: PublicKey, af: 0 | 1) {
    const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.DEX_SIZE), space: L.DEX_SIZE, programId: core }),
      L.initDex(core, { dex: k.publicKey, admin: admin.publicKey, mint, decimals: 6, tokenProgram: tp, allowFreeze: af })], [k, admin]);
    return k.publicKey; }
  async function mkMarket(core: PublicKey, dex: PublicKey, mint: PublicKey, rewardRecipient: PublicKey, fee = 0n) {
    const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.MARKET_SIZE), space: L.MARKET_SIZE, programId: core }),
      L.createMarket(core, { dex, market: k.publicKey, mint, oracleAuth: orc.publicKey, params: { initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: fee, maxMoveBps: 40n, maxOi: 1_000_000n * E6, maxStaleness: 3000n, minMm: E6, rewardRecipient } })], [k]);
    return k.publicKey; }
  const tokAcct = async (mint: PublicKey, owner: PublicKey, tp: PublicKey) => createAccount(conn, funder, mint, owner, Keypair.generate(), { commitment: "confirmed" }, tp);
  type Case = { core: PublicKey; dex: PublicKey; mkt: PublicKey; cfg: Keypair; rewAuth: PublicKey; quoteMint: PublicKey; qtp: PublicKey; qv: PublicKey; tMint: PublicKey; ttp: PublicKey; te: PublicKey };
  /** cfg + rewm PDA first (the market's rewardRecipient must be the PDA), then dex / market / token accounts */
  async function setup(core: PublicKey, quoteMint: PublicKey, qtp: PublicKey, af: 0 | 1, o: { tMint?: PublicKey; ttp?: PublicKey; badRecipient?: boolean; fee?: bigint; dex?: PublicKey } = {}): Promise<Case> {
    const cfg = Keypair.generate(), [rewAuth] = L.deriveRewAuth(RM, cfg.publicKey);
    const dex = o.dex ?? await mkDex(core, quoteMint, qtp, af);
    const mkt = await mkMarket(core, dex, quoteMint, o.badRecipient ? Keypair.generate().publicKey : rewAuth, o.fee ?? 0n);
    const tMint = o.tMint ?? target, ttp = o.ttp ?? TOKEN_PROGRAM_ID;
    return { core, dex, mkt, cfg, rewAuth, quoteMint, qtp, qv: await tokAcct(quoteMint, rewAuth, qtp), tMint, ttp, te: await tokAcct(tMint, rewAuth, ttp) };
  }
  async function init(id: string, what: string, c: Case, expect: any) {
    const ixs = [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: c.cfg.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(CFG), space: CFG, programId: RM }),
      L.rewardInit(RM, { cfg: c.cfg.publicKey, payer: O, percolator: c.core, dex: c.dex, market: c.mkt, quoteMint: c.quoteMint, quoteVault: c.qv, targetMint: c.tMint, targetEscrow: c.te,
        burnMode: 0, epochSlots: 32n, minBatchQuote: 1n, reserveRateE6: 1_000_000n, quoteTokProg: c.qtp, targetTokProg: c.ttp })];
    const r = await attempt(id, what, expect, ixs, [c.cfg], funder, 600_000, async ({ sig }) => ({ cu: await cuOf(sig) }));
    if (r.tag === "OK") {   // raw cfg bytes with every known key and the pda bump masked
      const b = Buffer.from((await acct(conn, c.cfg.publicKey))!);
      for (const k of [c.core, c.dex, c.mkt, c.quoteMint, c.qv, c.tMint, c.te, c.ttp]) { const kb = k.toBuffer(); for (let i = b.indexOf(kb); i >= 0; i = b.indexOf(kb, i + 1)) b.fill(0, i, i + 32); }
      b.fill(0, 4, 5);
      info(`${id}.norm`, `cfg ${b.length} B sha ${sha(b)} (keys / bump masked); magic ${b.readUInt32LE(0).toString(16)}`);
    }
    return r;
  }
  await init("R1.pd", "FLIP: InitReward on a ctl-core dex whose quote mint carries PermanentDelegate (af 1)", await setup(CC, pdMint, T22, 1), { new: IAD, ctl: "OK" });
  await init("R2.safe", "InitReward on a ctl-core safe-KYC dex (DAS(Init) + MetadataPointer, af 1)", await setup(CC, safeMint, T22, 1), "OK");
  await init("R3.classic", "InitReward on a ctl-core classic 82 B dex (af 0)", await setup(CC, classic, TOKEN_PROGRAM_ID, 0), "OK");
  await init("R4.safe-own", "InitReward on a safe-KYC dex made by the core under test (af 1)", await setup(PT, safeMint, T22, 1), "OK");
  await init("R5.pd-target", "InitReward, classic quote, Token-2022 PermanentDelegate TARGET mint (unchanged target arm)", await setup(CC, classic, TOKEN_PROGRAM_ID, 0, { tMint: pdTarget, ttp: T22 }), "!OK");
  await init("R6.pd-badrecip", "MULTI-FAULT: PD quote dex + market rewardRecipient != rewm PDA", await setup(CC, pdMint, T22, 1, { badRecipient: true }), "*");

  // ---------------------------------------------------------------- R7: Reward Ops 1-4 on a classic dex of the core under test
  const fTok = await tokAcct(classic, O, TOKEN_PROGRAM_ID);
  await mintTo(conn, funder, classic, fTok, funder, 10_000n * E6, [], { commitment: "confirmed" });
  const c7 = await setup(PT, classic, TOKEN_PROGRAM_ID, 0, { fee: 10n });
  const V: L.VaultAccounts = { dex: c7.dex, mint: classic, vault: L.deriveDexVault(PT, c7.dex)[0] };
  const us = [Keypair.generate(), Keypair.generate()], pf: PublicKey[] = [];
  for (const u of us) { const k = Keypair.generate();
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: k.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(L.PORTFOLIO_SIZE), space: L.PORTFOLIO_SIZE, programId: PT }),
      L.initPortfolio(PT, { dex: c7.dex, portfolio: k.publicKey, owner: u.publicKey }), L.depositCollateral(PT, V, { portfolio: k.publicKey, depositor: O, sourceToken: fTok, amount: 500n * E6 })], [k, u]); pf.push(k.publicKey); }
  await sendTx(conn, funder, [L.trade(PT, { dex: c7.dex, market: c7.mkt, longPortfolio: pf[0], longOwner: us[0].publicKey, shortPortfolio: pf[1], shortOwner: us[1].publicKey, mode: L.TRADE_MODE.OPEN, qty: 20n * E6 })], us);
  const pot0 = L.parseMarket((await acct(conn, c7.mkt))!).rewardAccrued;
  info("R7.pot", `market rewardAccrued after a 20-unit trade at fee 10 bps: ${pot0}`);
  const r7 = await init("R7.init", "InitReward on the core-under-test classic dex (fee 10 bps)", c7, "OK");
  if (r7.tag !== "OK") notRun("R7", "InitReward failed");
  else {
    const ep = Keypair.generate(), rc = Keypair.generate();
    const s1 = await attempt("R7.start", "StartEpoch (CPI Core Op 21 pulls rewardAccrued into the quote vault)", "OK", [
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: ep.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(EPOCH), space: EPOCH, programId: RM }),
      L.rewardStartEpoch(RM, { cfg: c7.cfg.publicKey, epochAcc: ep.publicKey, dex: c7.dex, market: c7.mkt, quoteMint: classic, dexVault: V.vault, quoteVault: c7.qv, percolator: PT })], [ep], funder, 600_000, async ({ sig }) => ({ cu: await cuOf(sig) }));
    const startSlot = BigInt((await conn.getTransaction(s1.sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }))?.slot ?? 0);
    const m1 = L.parseMarket((await acct(conn, c7.mkt))!);
    row("R7.start.fx", (await bal(c7.qv)) === pot0 && m1.rewardAccrued === 0n, "quote vault == old pot, market pot 0", `${pot0} / 0`, `${await bal(c7.qv)} / ${m1.rewardAccrued}`);
    { const c = await conservation(conn, PT, c7.dex); row("R7.start.V", c.ok, "conservation V == SPL == C+I+R+Rew+B", "ok", c.line.replace(/@slot \d+ /, "")); }
    const bAta = getAssociatedTokenAddressSync(target, O);
    await sendTx(conn, funder, [createAssociatedTokenAccountIdempotentInstruction(O, bAta, O, target)]);
    await mintTo(conn, funder, target, bAta, funder, 50n * E6, [], { commitment: "confirmed" });
    await attempt("R7.bid", "SubmitBid 5 target tokens (fresh receipt signs)", "OK", [
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rc.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(BID), space: BID, programId: RM }),
      L.rewardSubmitBid(RM, { cfg: c7.cfg.publicKey, epochAcc: ep.publicKey, bidReceipt: rc.publicKey, bidder: O, bidderTargetTok: bAta, targetEscrow: c7.te, targetMint: target, amount: 5n * E6 })], [rc], funder, 600_000, async ({ sig }) => ({ cu: await cuOf(sig) }));
    await attempt("R7.settle-early", "SettleEpoch before the end slot", "!OK", [L.rewardSettleEpoch(RM, { cfg: c7.cfg.publicKey, epochAcc: ep.publicKey, targetEscrow: c7.te, targetMint: target, burnMode: 0 })]);
    for (let i = 0; i < 120 && BigInt(await conn.getSlot("confirmed")) <= startSlot + 34n; i++) await sleep(1000);
    const sup0 = (await getMint(conn, target, "confirmed")).supply;
    await attempt("R7.settle", "SettleEpoch after the end slot (burnMode 0: escrow burned)", "OK", [L.rewardSettleEpoch(RM, { cfg: c7.cfg.publicKey, epochAcc: ep.publicKey, targetEscrow: c7.te, targetMint: target, burnMode: 0 })], [], funder, 600_000, async ({ sig }) => ({ cu: await cuOf(sig) }));
    const sup1 = (await getMint(conn, target, "confirmed")).supply, q0 = await bal(fTok), qv0 = await bal(c7.qv);
    await attempt("R7.claim", "ClaimQuote for the receipt", "OK", [L.rewardClaimQuote(RM, { cfg: c7.cfg.publicKey, epochAcc: ep.publicKey, bidReceipt: rc.publicKey, bidder: O, quoteVault: c7.qv, bidderQuoteTok: fTok, quoteMint: classic })], [], funder, 600_000, async ({ sig }) => ({ cu: await cuOf(sig) }));
    const q1 = await bal(fTok), qv1 = await bal(c7.qv);
    info("R7.amounts", `pot ${pot0}; target burned ${sup0 - sup1}; escrow after ${await bal(c7.te)}; quote paid ${q1 - q0}; quote vault ${qv0} -> ${qv1}`);
    row("R7.cons", q1 - q0 === qv0 - qv1 && sup0 - sup1 === 5n * E6, "quote paid == quote vault decrease; 5 target burned", "equal / 5000000", `${q1 - q0} vs ${qv0 - qv1} / ${sup0 - sup1}`);
    await attempt("R7.claim-again", "ClaimQuote again (double claim)", "!OK", [L.rewardClaimQuote(RM, { cfg: c7.cfg.publicKey, epochAcc: ep.publicKey, bidReceipt: rc.publicKey, bidder: O, quoteVault: c7.qv, bidderQuoteTok: fTok, quoteMint: classic })]);
    const e = await acct(conn, ep.publicKey), rb = await acct(conn, rc.publicKey);
    info("R7.after", `epoch ${e ? `${e.length} B magic ${e.readUInt32LE(0).toString(16)}` : "closed"}; receipt ${rb ? `${rb.length} B magic ${rb.readUInt32LE(0).toString(16)}` : "closed (rent reclaimed on claim)"}`);
  }
  say(`DONE ${LABEL}: ${st.pass} pass, ${st.fail} fail, ${st.notrun} not run; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(st.fail ? 1 : 0);
})().catch((e) => { console.error(`FATAL ${L.maskSecrets(String(e?.stack ?? e))}`); process.exit(2); });
