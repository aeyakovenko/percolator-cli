/** DEVNET ONLY. Ops 0 / 2 / 4 / 13 / 17 (Core DSL Wave 4, b524fb4): the 20 vectors of proof-ledger/REVIEW-b524fb4.md §1, on the new
 *  core and the CONTROL (a989425). Expected differences (hard-coded per core): a LARGER program-owned account of the wrong kind ->
 *  100 (new) vs InvalidAccountData (ctl) for Market / Portfolio as the Op 2 / 17 dex and Portfolio as the Op 4 / 17 mkt;
 *  AccountAlreadyInitialized (new) vs InvalidAccountData (ctl) for an initialized larger account as the Op 0 dex / Op 2 mkt.
 *  Multi-fault rows are "*" (compared new vs ctl). Every accept writes the same bytes (normalized sha256 of the account, keys and
 *  slots masked, compared via info rows).
 *    Z   Op 0: classic mint (freeze 0), Token-2022 KYC mint (PermanentDelegate + DefaultAccountState, freeze authority, freeze 1);
 *        rejects (ix 11 B, unsigned admin, read-only vault, wrong vault, initialized / 135 / 137 B / foreign dex, token / system
 *        program swaps, freeze 2, rent - 1, freeze-authority mint with freeze 0, decimals mismatch, wrong-kind dex)
 *    M   Op 2: ix 81 / 113 / 121 / 123 / 155 / 187 B (bytes + nextMarketId), every bound and bound + 1, mint mismatch, initialized /
 *        wrong-kind / undersize mkt and dex
 *    O   Op 4 (direct, keypair authority): empty snap, clamp exact / +1 at dt >= 2, dt = 1 (opportunistic), funding cap / cap + 1 /
 *        sign 2 / cfg 0, up / down / equal + funding (side flip), premium decay, same slot, foreign signer, WINDDOWN, price 0 / MAX + 1,
 *        short ix, wrong-kind mkt; adapter CPI (Custom feed) same slot + WINDDOWN
 *    D   Op 13: ACTIVE cap > 0 -> nonzeroOi; WINDDOWN pro-rata + last-leg snap; settlement loss with buffer > 0 (charge) and
 *        buffer = 0 (write-off), each with the sibling refresh + trailing market (and 122 without); RESOLVED / flat / no leg
 *    Q   Op 17: haircut claims, last-winner sweep x {ins+rew, ins, rew, neither}, posPnl 0 claim, rejects + wrong-kind
 *    V   conservation after every block */
import { Keypair, PublicKey, SystemProgram, LAMPORTS_PER_SOL, TransactionInstruction } from "@solana/web3.js";
import { createMint, createAccount, mintTo, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ExtensionType, getMintLen, createInitializePermanentDelegateInstruction,
  createInitializeDefaultAccountStateInstruction, createInitializeMintInstruction, AccountState } from "@solana/spl-token";
import * as crypto from "crypto";
import * as fs from "fs";
import * as L from "../../src/lean/index.js";
import { conservation } from "../../scripts/_lean-lib.js";
import { LABEL, P, funder, O, conn, AUX, E6, rowsFor, sendTx, sendNoPreflight, acct, sleep, outcome, name, m, raw, diff, mkAcct, createIx } from "./_h.js";

const FEEDPROG = new PublicKey(AUX.feedProgram), ADP = new PublicKey(AUX.adapter);
const { row, info, notRun, attempt, say, st } = rowsFor("w4");
const STALE = 20n, IAD = "InvalidAccountData", SYS = SystemProgram.programId;
const WK = { new: "Custom:100", ctl: IAD }, WKI = { new: "AccountAlreadyInitialized", ctl: IAD };
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex").slice(0, 16);
/** market bytes with pubkeys / slot masked */
function normMarket(b: Buffer) { const c = Buffer.from(b); for (const [o, n] of [[16, 32], [48, 32], [88, 8], [312, 32], [368, 32], [408, 32]] as const) c.fill(0, o, o + n); return c; }

(async () => {
  await L.assertCluster(conn, "devnet");
  say(`W4 ${LABEL}: core ${P.toBase58()} funder ${O.toBase58()} (${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL)`);
  const mint = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const mint2 = await createMint(conn, funder, O, null, 6, Keypair.generate(), { commitment: "confirmed" });
  const mintF = await createMint(conn, funder, O, O, 6, Keypair.generate(), { commitment: "confirmed" });   // freeze authority set
  const mint9 = await createMint(conn, funder, O, null, 9, Keypair.generate(), { commitment: "confirmed" });
  const fTok = await createAccount(conn, funder, mint, O, Keypair.generate(), { commitment: "confirmed" });
  await mintTo(conn, funder, mint, fTok, funder, 100_000n * E6, [], { commitment: "confirmed" });
  const orc = Keypair.generate(), insK = Keypair.generate(), rewK = Keypair.generate(), bufK = Keypair.generate(), stranger = Keypair.generate(), admin = Keypair.generate();
  await sendTx(conn, funder, [SystemProgram.transfer({ fromPubkey: O, toPubkey: stranger.publicKey, lamports: 20_000_000 }), SystemProgram.transfer({ fromPubkey: O, toPubkey: admin.publicKey, lamports: 60_000_000 })]);
  const books = async (id: string, dexes: PublicKey[]) => { for (const d of dexes) { const c = await conservation(conn, P, d); row(`${id}.V.${d.toBase58().slice(0, 4)}`, c.ok, "conservation V == SPL == C+I+R+Rew+B", "ok", c.line.replace(/@slot \d+ /, "")); } };

  // ================================================================ Z: Op 0
  const op0d = (bump: number, dec = 6, freeze = 0, rent = 2_039_280n, len = 12) => { const d = Buffer.alloc(len); d.writeUInt8(0, 0); d.writeUInt8(bump, 1); d.writeUInt8(dec, 2); d.writeUInt8(freeze, 3); if (len >= 12) d.writeBigUInt64LE(rent, 4); return d; };
  const op0 = (o: { dex: PublicKey; adm?: PublicKey; admSigns?: boolean; mt?: PublicKey; vault?: PublicKey; vW?: boolean; tp?: PublicKey; sp?: PublicKey; data?: Buffer; bump?: number }) => {
    const [v, b] = L.deriveDexVault(P, o.dex);
    return raw([m(o.dex, true), m(o.adm ?? admin.publicKey, true, o.admSigns ?? true), m(o.mt ?? mint, false), m(o.vault ?? v, o.vW ?? true), m(o.tp ?? TOKEN_PROGRAM_ID, false), m(o.sp ?? SYS, false)], o.data ?? op0d(o.bump ?? b)); };
  const bumpOf = (dex: PublicKey) => L.deriveDexVault(P, dex)[1];
  const freshDex = async (sz = L.DEX_SIZE, owner = P) => { const k = Keypair.generate(); await sendTx(conn, funder, [await createIx(k, sz, owner)], [k]); return k.publicKey; };
  async function dexNorm(d: PublicKey) { const b = (await acct(conn, d))!; const c = Buffer.from(b); c.fill(0, 8, 8 + 64); return { b, h: sha(c) }; }   // mint + vault keys masked
  const D1 = await freshDex(); const d1b0 = await acct(conn, D1);
  await attempt("Z1.classic", "Op 0 classic SPL mint, no freeze authority, freeze 0", "OK", [op0({ dex: D1 })], [admin]);
  { const { b, h } = await dexNorm(D1); const dx = L.parseDex(b); const vi = await conn.getAccountInfo(dx.vault, "confirmed");
    const ok = dx.quoteMint.equals(mint) && dx.vault.equals(L.deriveDexVault(P, D1)[0]) && dx.decimals === 6 && dx.allowFreeze === 0 && dx.nextMarketId === 1n && dx.vaultBalance === 0n && !!vi && vi.owner.equals(TOKEN_PROGRAM_ID);
    row("Z1.bytes", ok, "Dex: mint, vault PDA, decimals 6, freeze 0, nextMarketId 1, buckets 0; vault = a Token account", "ok", `bump ${dx.vaultBump} dec ${dx.decimals} frz ${dx.allowFreeze} next ${dx.nextMarketId} vault ${vi ? `${vi.owner.toBase58().slice(0, 6)} ${vi.data.length} B ${vi.lamports} lamports` : "none"}; changed ${diff(d1b0, b)}`);
    info("Z1.norm", `dex bytes (mint / vault masked) sha ${h}`); }
  // Token-2022 KYC mint: PermanentDelegate + DefaultAccountState, freeze authority set
  const kycK = Keypair.generate(), KYC = kycK.publicKey, mlen = getMintLen([ExtensionType.PermanentDelegate, ExtensionType.DefaultAccountState]);
  await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: KYC, lamports: await conn.getMinimumBalanceForRentExemption(mlen), space: mlen, programId: TOKEN_2022_PROGRAM_ID }),
    createInitializePermanentDelegateInstruction(KYC, O, TOKEN_2022_PROGRAM_ID), createInitializeDefaultAccountStateInstruction(KYC, AccountState.Initialized, TOKEN_2022_PROGRAM_ID),
    createInitializeMintInstruction(KYC, 6, O, O, TOKEN_2022_PROGRAM_ID)], [kycK]);
  const D2 = await freshDex();
  await attempt("Z2.kyc-freeze0", "Op 0 Token-2022 KYC mint with freeze 0 (freeze authority + KYC extensions)", "*", [op0({ dex: D2, mt: KYC, tp: TOKEN_2022_PROGRAM_ID, data: op0d(bumpOf(D2), 6, 0, 3_000_000n) })], [admin]);
  await attempt("Z3.kyc", "Op 0 Token-2022 KYC mint (PermanentDelegate + DefaultAccountState), freeze 1", "OK", [op0({ dex: D2, mt: KYC, tp: TOKEN_2022_PROGRAM_ID, data: op0d(bumpOf(D2), 6, 1, 3_000_000n) })], [admin]);
  { const { b, h } = await dexNorm(D2); const dx = L.parseDex(b); const vi = await conn.getAccountInfo(dx.vault, "confirmed");
    row("Z3.bytes", dx.allowFreeze === 1 && dx.quoteMint.equals(KYC) && !!vi && vi.owner.equals(TOKEN_2022_PROGRAM_ID), "Dex freeze 1, mint KYC; vault = a Token-2022 account", "ok", `frz ${dx.allowFreeze} vault ${vi ? `${vi.owner.toBase58().slice(0, 6)} ${vi.data.length} B` : "none"}`);
    info("Z3.norm", `dex bytes (mint / vault masked) sha ${h}`); }
  { const D = await freshDex();
    await attempt("Z4.ix11", "Op 0 with an 11-byte ix", "InvalidInstructionData", [op0({ dex: D, data: op0d(bumpOf(D), 6, 0, 0n, 11) })], [admin]);
    await attempt("Z5.unsigned", "Op 0 with the admin NOT signing", "MissingRequiredSignature", [op0({ dex: D, admSigns: false })]);
    await attempt("Z6.ro-vault", "Op 0 with the vault READ-ONLY", "*", [op0({ dex: D, vW: false })], [admin]);
    await attempt("Z7.wrong-vault", "Op 0 with a vault that is not the PDA", "*", [op0({ dex: D, vault: Keypair.generate().publicKey })], [admin]);
    await attempt("Z8.wrong-bump", "Op 0 with a wrong bump byte", "*", [op0({ dex: D, bump: (bumpOf(D) + 255) % 256 })], [admin]);
    await attempt("Z9.tok-sys", "Op 0 with the System program as the token program", "*", [op0({ dex: D, tp: SYS })], [admin]);
    await attempt("Z10.sys-tok", "Op 0 with the Token program as the system program", "*", [op0({ dex: D, sp: TOKEN_PROGRAM_ID })], [admin]);
    await attempt("Z11.freeze2", "Op 0 with freeze 2", "*", [op0({ dex: D, data: op0d(bumpOf(D), 6, 2) })], [admin]);
    await attempt("Z12.rent-1", "Op 0 with rent 2,039,279 (< 2,039,280)", "*", [op0({ dex: D, data: op0d(bumpOf(D), 6, 0, 2_039_279n) })], [admin]);
    await attempt("Z13.freeze-mint-0", "Op 0 with a freeze-authority mint and freeze 0", "*", [op0({ dex: D, mt: mintF })], [admin]);
    await attempt("Z14.decimals", "Op 0 with a 9-decimal mint (ix decimals 6)", "*", [op0({ dex: D, mt: mint9 })], [admin]);
    await attempt("Z15.decimals-ix", "Op 0 with ix decimals 9 on a 6-decimal mint", "*", [op0({ dex: D, data: op0d(bumpOf(D), 9) })], [admin]);
    await attempt("Z16.mint-not-token", "Op 0 with the mint slot = a System account", "*", [op0({ dex: D, mt: stranger.publicKey })], [admin]);
    await attempt("Z17.multi", "MULTI-FAULT: unsigned admin + read-only vault", "*", [op0({ dex: D, admSigns: false, vW: false })]);
    await attempt("Z18.ok-after", "Op 0 on the same fresh dex, all valid (control accept after the rejects)", "OK", [op0({ dex: D })], [admin]); }
  await attempt("Z19.initialized", "Op 0 on an initialized Dex", "*", [op0({ dex: D1 })], [admin]);
  for (const [id, sz] of [["Z20.135", 135], ["Z21.137", 137]] as const) { const D = await freshDex(sz); await attempt(id, `Op 0 on a zero program-owned ${sz} B dex`, "*", [op0({ dex: D })], [admin]); }
  { const D = await freshDex(L.DEX_SIZE, FEEDPROG); await attempt("Z22.foreign-dex", "Op 0 on a 136 B dex owned by another program", "*", [op0({ dex: D })], [admin]); }
  // wrong-kind LARGER initialized accounts as the Op 0 dex: #20 class (new accountAlreadyInitialized, ctl IAD)
  const DEX = D1, V: L.VaultAccounts = { dex: DEX, mint, vault: L.deriveDexVault(P, DEX)[0] };
  const DEX2 = await freshDex(); await sendTx(conn, funder, [op0({ dex: DEX2 })], [admin]);
  const base = (): L.MarketParams => ({ initPrice: 100n * E6, imBps: 500n, mmBps: 250n, liqFeeBps: 25n, tradeFeeBps: 0n, maxMoveBps: 40n, maxOi: 1_000_000n * E6, maxStaleness: STALE, minMm: E6 });
  async function newMarket(extra: Partial<L.MarketParams> = {}, dex = DEX, oa = orc.publicKey) { const k = Keypair.generate();
    await sendTx(conn, funder, [await createIx(k, L.MARKET_SIZE), L.createMarket(P, { dex, market: k.publicKey, mint, oracleAuth: oa, params: { ...base(), ...extra } })], [k]); return k.publicKey; }
  const users: Record<string, Keypair> = {}, pfls: Record<string, PublicKey> = {};
  async function pfl(nm: string, dep: bigint, dex = DEX) { const kp = Keypair.generate(), k = Keypair.generate(); users[nm] = kp;
    await sendTx(conn, funder, [await createIx(k, L.PORTFOLIO_SIZE), L.initPortfolio(P, { dex, portfolio: k.publicKey, owner: kp.publicKey }),
      ...(dep > 0n ? [L.depositCollateral(P, V, { portfolio: k.publicKey, depositor: O, sourceToken: fTok, amount: dep })] : [])], [k, kp]); pfls[nm] = k.publicKey; return k.publicKey; }
  const MKw = await newMarket(); await pfl("W", 0n);
  await attempt("Z23.market-as-dex", "Op 0 with an initialized Market (464 B) as the dex", WKI, [op0({ dex: MKw })], [admin]);
  await attempt("Z24.pfl-as-dex", "Op 0 with an initialized Portfolio (976 B) as the dex", WKI, [op0({ dex: pfls.W })], [admin]);
  notRun("Z.signer-vault", "a SIGNING vault: the vault is a PDA of the core, so no client can sign for it");
  await books("Z", [DEX, D2]);

  // ================================================================ M: Op 2
  interface CM { initPrice: bigint; im: bigint; mm: bigint; liq: bigint; fee: bigint; move: bigint; maxOi: bigint; stale: bigint; minMm: bigint; rew?: PublicKey; fcfg?: bigint; front?: number; ins?: PublicKey; buf?: PublicKey }
  const cmBase = (): CM => ({ initPrice: 100n * E6, im: 500n, mm: 250n, liq: 25n, fee: 0n, move: 40n, maxOi: 1_000_000n * E6, stale: STALE, minMm: E6 });
  const cmData = (c: CM, len: number) => { const d = Buffer.alloc(Math.max(len, 187)); d.writeUInt8(2, 0);
    [c.initPrice, c.im, c.mm, c.liq, c.fee, c.move, c.maxOi, 0n, c.stale, c.minMm].forEach((v, i) => d.writeBigUInt64LE(v, 1 + 8 * i));
    if (len >= 113 && c.rew) c.rew.toBuffer().copy(d, 81); if (len >= 121) d.writeBigUInt64LE(c.fcfg ?? 0n, 113); if (len >= 123) d.writeUInt16LE(c.front ?? 0, 121);
    if (len >= 155 && c.ins) c.ins.toBuffer().copy(d, 123); if (len >= 187 && c.buf) c.buf.toBuffer().copy(d, 155); return d.subarray(0, len); };
  const op2 = (mk: PublicKey, c: CM, len = 81, o: { dex?: PublicKey; mt?: PublicKey; dW?: boolean; mW?: boolean } = {}) => raw([m(o.dex ?? DEX, o.dW ?? true), m(mk, o.mW ?? true), m(o.mt ?? mint, false), m(orc.publicKey, false)], cmData(c, len));
  async function cm(id: string, what: string, expect: any, c: CM, len = 81, o: { dex?: PublicKey; mt?: PublicKey; dW?: boolean; mW?: boolean; mk?: PublicKey } = {}) {
    const mk = o.mk ?? (await mkAcct(L.MARKET_SIZE)); const nxOf = async () => { try { return L.parseDex((await acct(conn, o.dex ?? DEX))!).nextMarketId; } catch { return -1n; } }; const nx0 = await nxOf();
    const r = await attempt(id, what, expect, [op2(mk, c, len, o)]);
    if (r.tag === "OK") { const b = (await acct(conn, mk))!; const mm = L.parseMarket(b); const nx1 = await nxOf();
      const keysOk = mm.dex.equals(o.dex ?? DEX) && mm.oracleAuth.equals(orc.publicKey) && (c.rew && len >= 113 ? mm.rewardRecipient.equals(c.rew) : true) && (c.ins && len >= 155 ? !!mm.insuranceAuth?.equals(c.ins) : mm.insuranceAuth === null) && (c.buf && len >= 187 ? !!mm.bufferAuth?.equals(c.buf) : mm.bufferAuth === null);
      row(`${id}.bytes`, keysOk && nx1 === nx0 + 1n && mm.marketId === nx0, "market keys as given, marketId == old nextMarketId, nextMarketId + 1", "ok", `keys ${keysOk} id ${mm.marketId} next ${nx0} -> ${nx1}`);
      info(`${id}.norm`, `market bytes (keys / slot masked) sha ${sha(normMarket(b))}; status ${mm.status} mark ${mm.markPrice} front ${mm.maxFrontBps} fcfg ${mm.fundingCfg}`); }
    return r; }
  const rk = rewK.publicKey, ik = insK.publicKey, bk = bufK.publicKey;
  await cm("M1.len81", "Op 2 ix 81 B", "OK", cmBase(), 81);
  await cm("M2.len113", "Op 2 ix 113 B (+ rewardRecipient, fee 2)", "OK", { ...cmBase(), fee: 2n, rew: rk }, 113);
  await cm("M3.len121", "Op 2 ix 121 B (+ fundingCfg cap 100 / decay 500)", "OK", { ...cmBase(), rew: rk, fcfg: L.packFundingCap(100) | (500n << 48n) }, 121);
  await cm("M4.len123", "Op 2 ix 123 B (+ maxFrontBps 5000)", "OK", { ...cmBase(), rew: rk, fcfg: L.packFundingCap(100), front: 5000 }, 123);
  await cm("M5.len155", "Op 2 ix 155 B (+ insuranceAuth)", "OK", { ...cmBase(), rew: rk, front: 5000, ins: ik }, 155);
  await cm("M6.len187", "Op 2 ix 187 B (+ bufferAuth)", "OK", { ...cmBase(), rew: rk, front: 10000, ins: ik, buf: bk }, 187);
  await cm("M7.len80", "Op 2 ix 80 B", "*", cmBase(), 80);
  await cm("M8.len82", "Op 2 ix 82 B (between forms)", "*", cmBase(), 82);
  await cm("M9.len188", "Op 2 ix 188 B (one byte past the longest form)", "*", { ...cmBase(), rew: rk, ins: ik, buf: bk }, 188);
  const B = cmBase();
  const bounds: [string, string, any, CM, number][] = [
    ["M10.minMm1", "minMm 1", "OK", { ...B, minMm: 1n }, 81], ["M11.minMm0", "minMm 0", "Custom:103", { ...B, minMm: 0n }, 81],
    ["M12.front10000", "maxFrontBps 10,000", "OK", { ...B, front: 10000 }, 123], ["M13.front10001", "maxFrontBps 10,001", "Custom:103", { ...B, front: 10001 }, 123],
    ["M14.fee-nokey", "tradeFee 1 without a rewardRecipient", "Custom:103", { ...B, fee: 1n }, 81], ["M15.fee-zerokey", "tradeFee 1 with a ZERO rewardRecipient (113 B)", "Custom:103", { ...B, fee: 1n }, 113],
    ["M16.fee1000", "tradeFee 1000 with a key", "OK", { ...B, fee: 1000n, rew: rk }, 113], ["M17.fee1001", "tradeFee 1001 with a key", "Custom:103", { ...B, fee: 1001n, rew: rk }, 113],
    ["M18.priceMax", "initPrice MAX_PRICE (maxOi 1e12)", "*", { ...B, initPrice: L.MAX_PRICE }, 81], ["M19.priceMax1", "initPrice MAX_PRICE + 1", "Custom:103", { ...B, initPrice: L.MAX_PRICE + 1n }, 81],
    ["M20.price0", "initPrice 0", "Custom:103", { ...B, initPrice: 0n }, 81],
    ["M21.stale1", "maxStaleness 1", "OK", { ...B, stale: 1n }, 81], ["M22.stale0", "maxStaleness 0", "Custom:103", { ...B, stale: 0n }, 81],
    ["M23.stale9000", "maxStaleness 9000", "OK", { ...B, stale: 9000n }, 81], ["M24.stale9001", "maxStaleness 9001", "Custom:103", { ...B, stale: 9001n }, 81],
    ["M25.mm-eq-im", "mm == im", "Custom:103", { ...B, mm: 500n }, 81], ["M26.im10000", "im 10,000 (mm 9,000, move 40)", "OK", { ...B, im: 10000n, mm: 9000n }, 81],
    ["M27.im10001", "im 10,001", "Custom:103", { ...B, im: 10001n, mm: 9000n }, 81], ["M28.mm0", "mm 0", "Custom:103", { ...B, mm: 0n, liq: 0n, move: 0n }, 81],
    ["M29.liq-eq-mm", "liqFee == mm (move 0)", "OK", { ...B, liq: 250n, move: 0n }, 81], ["M30.liq-gt-mm", "liqFee == mm + 1 (move 0)", "Custom:103", { ...B, liq: 251n, move: 0n }, 81],
    ["M31.move1500", "maxMove 1,500 (mm 9,000, im 10,000: k5 envelope 10,200 > mm)", "Custom:103", { ...B, move: 1500n, mm: 9000n, im: 10000n, liq: 0n }, 81],
    ["M32.move1501", "maxMove 1,501", "Custom:103", { ...B, move: 1501n, mm: 9000n, im: 10000n, liq: 0n }, 81],
    ["M33.k5-exact", "k5 envelope exact (move 10, liq 25: 51 + 26 = 77 == mm, im 100)", "OK", { ...B, move: 10n, liq: 25n, mm: 77n, im: 100n }, 81],
    ["M34.k5-over", "k5 envelope + 1 (mm 76)", "Custom:103", { ...B, move: 10n, liq: 25n, mm: 76n, im: 100n }, 81],
    ["M35.mm+move-eq-im", "mm + maxMove == im (250 + 40 = 290)", "OK", { ...B, im: 290n }, 81], ["M36.mm+move-gt-im", "mm + maxMove == im + 1 (im 289)", "Custom:103", { ...B, im: 289n }, 81],
    ["M37.oiMax", "maxOi MAX_OI (price 100)", "*", { ...B, maxOi: L.MAX_OI }, 81], ["M38.oiMax1", "maxOi MAX_OI + 1", "Custom:103", { ...B, maxOi: L.MAX_OI + 1n }, 81], ["M39.oi0", "maxOi 0", "Custom:103", { ...B, maxOi: 0n }, 81],
    ["M40.fund1000", "funding cap 1000", "OK", { ...B, fcfg: L.packFundingCap(1000) }, 121], ["M41.fund1001", "funding cap 1001", "Custom:103", { ...B, fcfg: 1001n << 32n }, 121],
    ["M42.fund-nocap", "fundingCfg != 0 with cap bits 0 (decay only)", "Custom:103", { ...B, fcfg: 500n << 48n }, 121],
  ];
  for (const [id, what, exp, c, len] of bounds) await cm(id, `Op 2 ${what}`, exp, c, len);
  await cm("M43.mint", "Op 2 with another mint", "Custom:112", B, 81, { mt: mint2 });
  await cm("M44.initialized", "Op 2 on an initialized Market", "*", B, 81, { mk: MKw });
  await cm("M45.pfl-as-mkt", "Op 2 with an initialized Portfolio (976 B) as the market", WKI, B, 81, { mk: pfls.W });
  await cm("M46.465", "Op 2 on a zero program-owned 465 B market", "*", B, 81, { mk: await mkAcct(465) });
  await cm("M47.463", "Op 2 on a zero program-owned 463 B market", IAD, B, 81, { mk: await mkAcct(463) });
  await cm("M48.foreign-mkt", "Op 2 on a 464 B market owned by another program", "*", B, 81, { mk: await mkAcct(L.MARKET_SIZE, FEEDPROG) });
  await cm("M49.mkt-as-dex", "Op 2 with an initialized Market (464 B) as the dex", WK, B, 81, { dex: MKw });
  await cm("M50.pfl-as-dex", "Op 2 with an initialized Portfolio (976 B) as the dex", WK, B, 81, { dex: pfls.W });
  await cm("M51.ro-dex", "Op 2 with the dex READ-ONLY", IAD, B, 81, { dW: false });
  await cm("M52.ro-mkt", "Op 2 with the market READ-ONLY", IAD, B, 81, { mW: false });
  await cm("M53.multi", "MULTI-FAULT: read-only dex + a Portfolio as the market", "*", B, 81, { dW: false, mk: pfls.W });
  await cm("M54.multi2", "MULTI-FAULT: minMm 0 + another mint", "*", { ...B, minMm: 0n }, 81, { mt: mint2 });
  await cm("M55.dex2", "Op 2 into the second Dex", "OK", B, 81, { dex: DEX2 });
  await books("M", [DEX]);

  // ================================================================ O: Op 4 (direct)
  const mkt = async (k: PublicKey) => L.parseMarket((await acct(conn, k))!);
  const prem = async (k: PublicKey) => (await acct(conn, k))!.readBigUInt64LE(352);
  const op4 = (mk: PublicKey, price: bigint, sign = 0, f = 0n, o: { auth?: PublicKey; signs?: boolean; mW?: boolean; len?: number } = {}) => {
    const d = Buffer.alloc(o.len ?? 18); d.writeUInt8(4, 0); if ((o.len ?? 18) >= 18) { d.writeBigUInt64LE(price, 1); d.writeUInt8(sign, 9); d.writeBigUInt64LE(f, 10); }
    return raw([m(mk, o.mW ?? true), m(o.auth ?? orc.publicKey, false, o.signs ?? true)], d); };
  async function oracle(px: bigint, k: PublicKey) {
    for (let i = 0; i < 25; i++) { const r = await sendNoPreflight(conn, funder, [L.updateOracle(P, { market: k, oracleAuth: orc.publicKey, price: px })], [orc]);
      if (r.ok) return; const t = outcome(r.err).tag; if (t !== "Custom:104" && t !== "Custom:126") throw new Error(`updateOracle ${name(t)}`); await sleep(450); }
    throw new Error("updateOracle never landed"); }
  async function trade(longNm: string, shortNm: string, qty: bigint, k: PublicKey, mode = 0, execPrice = 0n) {
    await oracle((await mkt(k)).markPrice, k);
    const ixs = (await L.withLegRefresh(conn, [L.trade(P, { dex: DEX, market: k, longPortfolio: pfls[longNm], longOwner: users[longNm].publicKey, shortPortfolio: pfls[shortNm], shortOwner: users[shortNm].publicKey, mode, qty, execPrice })], { percolator: P })).instructions;
    const r = await sendNoPreflight(conn, funder, ixs, [users[longNm], users[shortNm]], 800_000);
    if (!r.ok) throw new Error(`trade ${longNm}/${shortNm} mode ${mode}: ${name(outcome(r.err).tag)}`); return r; }
  /** wait until the cluster is >= `n` slots past the market's lastOracleSlot (so the update lands at dt >= n) */
  async function past(k: PublicKey, n: bigint) { const last = (await mkt(k)).lastOracleSlot; for (let i = 0; i < 40; i++) { if (BigInt(await conn.getSlot("confirmed")) >= last + n) return; await sleep(300); } }
  /** send an Op 4 at dt >= 2 and report the dt it landed at and the k / premium deltas */
  async function o4(id: string, what: string, expect: any, k: PublicKey, price: (mk: L.Market) => bigint, sign = 0, f: (mk: L.Market) => bigint = () => 0n, o: Parameters<typeof op4>[4] = {}, signers = [orc]) {
    await past(k, 2n); const m0 = await mkt(k), p0 = await prem(k);
    const r = await attempt(id, what, expect, [op4(k, price(m0), sign, f(m0), o)], signers);
    if (r.tag === "OK") { const m1 = await mkt(k), p1 = await prem(k); info(`${id}.fx`, `dt ${m1.lastOracleSlot - m0.lastOracleSlot}; mark ${m0.markPrice} -> ${m1.markPrice}; dkL ${m1.kLong - m0.kLong} dkS ${m1.kShort - m0.kShort}; premium ${p0} -> ${p1}`); }
    return r; }
  const MO = await newMarket({ fundingCfg: L.packFundingCap(1000) | (1000n << 48n) }), MZ = await newMarket(), ME = await newMarket({ fundingCfg: L.packFundingCap(1000) });
  await pfl("A", 200n * E6); await pfl("Bs", 200n * E6); await pfl("A2", 200n * E6); await pfl("B2", 200n * E6);
  await trade("A", "Bs", 3n * E6, MO); await trade("A2", "B2", 2n * E6, MZ);
  const clampOf = (mk: L.Market) => (mk.markPrice * mk.maxMoveBps) / 10_000n;
  await o4("O1.empty-snap", "Op 4 on an EMPTY market: snap to 80 (any distance)", "OK", ME, () => 80n * E6);
  await o4("O2.empty-fund", "Op 4 on an empty market with funding 1", "Custom:104", ME, (mk) => mk.markPrice, 0, () => 1n);
  await o4("O3.clamp-exact", "Op 4 move == clamp (dt >= 2: old x 40 bps)", "OK", MO, (mk) => mk.markPrice + clampOf(mk));
  await o4("O4.clamp+1", "Op 4 move == clamp + 1", "Custom:104", MO, (mk) => mk.markPrice + clampOf(mk) + 1n);
  await o4("O5.clamp-down", "Op 4 move == -clamp", "OK", MO, (mk) => mk.markPrice - clampOf(mk));
  // dt = 1, opportunistic: the second update is sent right after the first confirms
  { await past(MO, 2n); await oracle((await mkt(MO)).markPrice, MO); const m0 = await mkt(MO), half = (m0.markPrice * (m0.maxMoveBps >> 1n)) / 10_000n;
    const r = await sendNoPreflight(conn, funder, [op4(MO, m0.markPrice + half + 1n)], [orc]); const m1 = await mkt(MO), t = outcome(r.err).tag;
    const dt = t === "OK" ? m1.lastOracleSlot - m0.lastOracleSlot : BigInt(((await conn.getTransaction(r.sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }))?.slot ?? 0)) - m0.lastOracleSlot;
    info("O6.dt1", `half-clamp + 1 sent right after an update: landed at dt ${dt} -> ${name(t)} (dt 1 -> 104 expected, dt >= 2 -> OK, dt 0 -> 126)`, r.sig);
    row("O6.dt1-consistent", (dt === 1n && t === "Custom:104") || (dt >= 2n && t === "OK") || (dt === 0n && t === "Custom:126"), "outcome consistent with the dt it landed at", "consistent", `dt ${dt} ${name(t)}`, r.sig, { tag: dt === 1n ? t : `dt${dt >= 2n ? "2+" : dt}:${t}` }); }
  // funding: remB = clamp - diff binds (diff = clamp - 50): fE6 50 OK, 51 -> 104
  await o4("O7.fund-cap", "Op 4 diff = clamp - 50, funding 50 (== remaining budget)", "OK", MO, (mk) => mk.markPrice + clampOf(mk) - 50n, 0, () => 50n);
  await o4("O8.fund-cap+1", "Op 4 diff = clamp - 50, funding 51", "Custom:104", MO, (mk) => mk.markPrice + clampOf(mk) - 50n, 0, () => 51n);
  await o4("O9.sign2", "Op 4 funding sign 2", "Custom:104", MO, (mk) => mk.markPrice, 2, () => 1n);
  await o4("O10.cfg0-fund", "Op 4 on a fundingCfg 0 market with funding 1", "Custom:104", MZ, (mk) => mk.markPrice, 0, () => 1n);
  await o4("O11.rate-cap", "Op 4 equal price, funding 138 (<= rate cap x dt at dt >= 1)", "OK", MO, (mk) => mk.markPrice, 1, () => 138n);
  await o4("O12.up-opp-flip", "Op 4 up 10 + longs pay 40 (diff < fE6: net side flips)", "OK", MO, (mk) => mk.markPrice + 10n, 0, () => 40n);
  await o4("O13.up-same", "Op 4 up 10 + shorts pay 40", "OK", MO, (mk) => mk.markPrice + 10n, 1, () => 40n);
  await o4("O14.down-fund", "Op 4 down 10 + longs pay 40", "OK", MO, (mk) => mk.markPrice - 10n, 0, () => 40n);
  await o4("O15.down-opp", "Op 4 down 10 + shorts pay 40 (net flips)", "OK", MO, (mk) => mk.markPrice - 10n, 1, () => 40n);
  await o4("O16.equal-fund", "Op 4 equal price + longs pay 40", "OK", MO, (mk) => mk.markPrice, 0, () => 40n);
  // premium: a fill off the mark on a funding market sets premiumEwma; the next updates decay it (decay slots 1000)
  { await trade("A", "Bs", E6, MO, 0, 0n); const p0 = await prem(MO);
    const mk0 = await mkt(MO); await trade("A", "Bs", E6, MO, 0, mk0.markPrice + (mk0.markPrice * 20n) / 10_000n); const p1 = await prem(MO);
    info("O17.premium-set", `premiumEwma ${p0} -> ${p1} after a fill 20 bps over the mark`); }
  await o4("O18.decay", "Op 4 (equal price) decays the premium (dt < decay slots)", "OK", MO, (mk) => mk.markPrice);
  { await past(MO, 2n); const px = (await mkt(MO)).markPrice; await attempt("O19b.same-slot", "two Op 4 in ONE tx: the second -> oracleSameSlot", "Custom:126", [op4(MO, px), op4(MO, px)], [orc]); }
  await o4("O20.foreign", "Op 4 signed by a stranger", "Custom:102", MO, (mk) => mk.markPrice, 0, () => 0n, { auth: stranger.publicKey }, [stranger]);
  await o4("O21.unsigned", "Op 4 with the oracle authority NOT signing", "*", MO, (mk) => mk.markPrice, 0, () => 0n, { signs: false }, []);
  await o4("O22.price0", "Op 4 price 0", "Custom:103", MO, () => 0n);
  await o4("O23.priceMax1", "Op 4 price MAX_PRICE + 1", "Custom:103", ME, () => L.MAX_PRICE + 1n);
  await o4("O24.priceMax", "Op 4 price MAX_PRICE on the empty market (snap)", "OK", ME, () => L.MAX_PRICE);
  await o4("O25.ix17", "Op 4 with a 17-byte ix", "InvalidInstructionData", MO, (mk) => mk.markPrice, 0, () => 0n, { len: 17 });
  await o4("O26.ro-mkt", "Op 4 with the market READ-ONLY", IAD, MO, (mk) => mk.markPrice, 0, () => 0n, { mW: false });
  await attempt("O27.pfl-as-mkt", "Op 4 with a Portfolio (976 B) as the market", WK, [op4(pfls.A, 100n * E6)], [orc]);
  await attempt("O28.dex-as-mkt", "Op 4 with the Dex (136 B) as the market", IAD, [op4(DEX, 100n * E6)], [orc]);
  await attempt("O29.multi", "MULTI-FAULT: oracle authority NOT signing + a Portfolio as the market", "*", [op4(pfls.A, 100n * E6, 0, 0n, { signs: false })], []);
  notRun("O.notional", "notional > MAX_MKT_NOTIONAL -> oiLimitExceeded: needs OI x price beyond what maxOi lets a devnet bed open");
  // adapter CPI on a Custom feed: same slot and WINDDOWN through the keeper's crank shape
  { const feedK = Keypair.generate(), FEED = feedK.publicKey, cfgK = Keypair.generate(), CFG = cfgK.publicKey;
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: FEED, lamports: await conn.getMinimumBalanceForRentExemption(64), space: 64, programId: FEEDPROG })], [feedK]);
    const feedWrite = (price: bigint, slot: bigint) => { const d = Buffer.alloc(32); d.writeUInt32LE(L.MAGIC.FEED, 0); d.writeBigUInt64LE(price, 8); d.writeBigUInt64LE(0n, 16); d.writeBigUInt64LE(slot, 24);
      return new TransactionInstruction({ programId: FEEDPROG, keys: [m(FEED, true), m(O, false, true)], data: d }); };
    await sendTx(conn, funder, [feedWrite(100n * E6, BigInt(await conn.getSlot("confirmed")))]);
    const MA = await newMarket({}, DEX, L.deriveOracleAuth(ADP, CFG)[0]);
    await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: CFG, lamports: await conn.getMinimumBalanceForRentExemption(L.ADAPTER_CFG_SIZE), space: L.ADAPTER_CFG_SIZE, programId: ADP }),
      L.adapterInit(ADP, { cfg: CFG, payer: O, percolator: P, market: MA, feed: FEED, feedType: L.FEED_TYPE.CUSTOM, maxFeedAge: 9000n, maxConfBps: 50n, fundingBpsPerStep: 0n })], [cfgK]);
    const crank = () => L.adapterCrank(ADP, { cfg: CFG, market: MA, feed: FEED, percolator: P });
    await attempt("O30.adapter-ok", "adapter Crank -> Core Op 4 (CU limit 40,000 as the keeper)", "OK", [feedWrite(101n * E6, BigInt(await conn.getSlot("confirmed"))), crank()], [], funder, 40_000);
    await sleep(900);
    await attempt("O31.adapter-same-slot", "two adapter Cranks in one tx: the second CPI -> oracleSameSlot", "Custom:126", [crank(), crank()], [], funder, 80_000);
    for (let i = 0; i < 60; i++) { const r = await sendNoPreflight(conn, funder, [L.startWindDown(P, { market: MA })]); if (r.ok) break; await sleep(1500); }
    await attempt("O32.adapter-winddown", "adapter Crank on a WINDDOWN market (CPI Op 4 -> invalidStatus)", "Custom:101", [crank()], [], funder, 40_000); }
  { for (let i = 0; i < 60; i++) { const r = await sendNoPreflight(conn, funder, [L.startWindDown(P, { market: ME })]); if (r.ok) break; await sleep(1500); }
    await attempt("O33.winddown", "Op 4 on a WINDDOWN market", "Custom:101", [op4(ME, L.MAX_PRICE)], [orc]); }
  await books("O", [DEX]);

  // ================================================================ D + Q: Op 13 and Op 17
  const cdl = (mk: PublicKey, p: PublicKey, other: PublicKey[] = []) => L.clearDeadLeg(P, { dex: DEX, market: mk, portfolio: p, otherMarkets: other });
  async function windDown(k: PublicKey) { for (let i = 0; i < 60; i++) { const r = await sendNoPreflight(conn, funder, [L.startWindDown(P, { market: k })]); if (r.ok) return; const t = outcome(r.err).tag; if (t !== "Custom:105") throw new Error(`op14 ${name(t)}`); await sleep(1500); } throw new Error("op14 never landed"); }
  async function climb(k: PublicKey, targetPx: bigint) { let px = (await mkt(k)).markPrice; while (px < targetPx) { await past(k, 2n); px = px + (px * 39n) / 10_000n; if (px > targetPx) px = targetPx; await oracle(px, k); } }
  const PF = async (k: PublicKey) => L.parsePortfolio((await acct(conn, k))!);
  const legOf = (p: L.Portfolio, mk: PublicKey) => p.legs.find((l) => l.market.equals(mk));
  const bk3 = (mm: L.Market) => `oi ${mm.oiLong}/${mm.oiShort} raw ${mm.rawBasisLong}/${mm.rawBasisShort} legs ${mm.activeLegs} R ${mm.realizedPool} totPnl ${mm.totalPosPnl} I ${mm.insurance} B ${mm.buffer} badDebt ${mm.cumBadDebtPaid} status ${mm.status}`;
  // D1: ACTIVE, cap > 0 -> nonzeroOi
  await attempt("D1.active-cap", "ClearDeadLeg of a normal leg on an ACTIVE market (cap = rawLeg > 0)", "Custom:118", [cdl(MO, pfls.A)]);
  // D2: WINDDOWN pro-rata + snap: longs L1 (2) and L2 (1) vs short S1 (3)
  const MW = await newMarket({ insuranceAuth: ik });
  await pfl("L1", 100n * E6); await pfl("L2", 100n * E6); await pfl("S1", 100n * E6); await pfl("N", 10n * E6);
  await trade("L1", "S1", 2n * E6, MW); await trade("L2", "S1", 1n * E6, MW);
  await past(MW, 2n); await oracle(100_350_000n, MW);
  // D3/D4: a settlement loss with buffer > 0 (MB, buffer $1) and buffer 0 (MZ0); the loser also holds a leg on MT (sibling)
  const MB = await newMarket({ insuranceAuth: ik, rewardRecipient: rk }), MZ0 = await newMarket({ insuranceAuth: ik, rewardRecipient: rk }), MT = await newMarket();
  await sendTx(conn, funder, [L.depositBuffer(P, V, { market: MB, depositor: O, sourceToken: fTok, amount: E6 }), L.depositInsurance(P, V, { market: MB, depositor: O, sourceToken: fTok, amount: 2n * E6 })]);
  for (const [lw, ls, mk] of [["WB", "XB", MB], ["WZ", "XZ", MZ0]] as const) { await pfl(lw, 200n * E6); await pfl(ls, 60n * E6); await pfl(`${ls}t`, 50n * E6);
    await trade(lw, ls, 10n * E6, mk); await trade(`${ls}t`, ls, E6 / 10n, MT); }
  await climb(MB, 107_000_000n); await climb(MZ0, 107_000_000n);
  for (const nm of ["XB", "XZ"]) { const p = await PF(pfls[nm]); info(`D.${nm}.state`, `${nm} capital ${p.capital} lockedMm ${p.totalLockedMm} legs ${p.legs.map((l) => `${l.sideName} raw ${l.rawBasis} lock ${l.lockedMm}`).join("; ")}`); }
  await windDown(MW); await windDown(MB); await windDown(MZ0);
  { const m0 = await mkt(MW); info("D2.pre", `MW ${bk3(m0)}`);
    await attempt("D2.prorata", "WINDDOWN ClearDeadLeg of L1 (2 of 3 long raw): side loses floor(raw x oi / rawSide)", "OK", [cdl(MW, pfls.L1)]);
    const m1 = await mkt(MW); row("D2.prorata.fx", m1.oiLong === m0.oiLong - (2n * E6 * m0.oiLong) / m0.rawBasisLong && m1.rawBasisLong === m0.rawBasisLong - 2n * E6, "oiLong -= floor(2e6 x oi / raw); rawLong -= 2e6", "exact", bk3(m1));
    await attempt("D2.flat-again", "ClearDeadLeg of L1 again (its leg is flat / freed)", "*", [cdl(MW, pfls.L1)]);
    await attempt("D2.snap", "WINDDOWN ClearDeadLeg of L2, the side's last leg (rawB == raw: snap all oi)", "OK", [cdl(MW, pfls.L2)]);
    const m2 = await mkt(MW); row("D2.snap.fx", m2.oiLong === 0n && m2.rawBasisLong === 0n, "long oi and raw both 0", "0 / 0", bk3(m2));
    await attempt("D2.noleg", "ClearDeadLeg of a portfolio with no leg on the market", "Custom:125", [cdl(MW, pfls.N)]);
    await attempt("D2.short", "WINDDOWN ClearDeadLeg of S1 (short side's only leg)", "OK", [cdl(MW, pfls.S1)]);
    info("D2.post", `MW ${bk3(await mkt(MW))}`); }
  // settlement loss: XB / XZ are underwater at the frozen mark; their MT leg must be refreshed + trail (122 without)
  for (const [id, ls, mk, bufWhat] of [["D3", "XB", MB, "buffer $1 > 0: charged"], ["D4", "XZ", MZ0, "buffer 0: written off"]] as const) {
    const m0 = await mkt(mk), p0 = await PF(pfls[ls]); const l0 = legOf(p0, mk)!;
    info(`${id}.pre`, `${ls}: capital ${p0.capital} lockedMm ${l0.lockedMm}; market ${bk3(m0)}`);
    await attempt(`${id}.no-sibling`, `ClearDeadLeg of ${ls} (shortfall) WITHOUT the sibling refresh / trailing market`, "Custom:122", [cdl(mk, pfls[ls])]);
    await oracle((await mkt(MT)).markPrice, MT);
    await attempt(`${id}.shortfall`, `ClearDeadLeg of ${ls} with a settlement shortfall (${bufWhat}), sibling MT refreshed + trailing`, "OK", [L.refreshLeg(P, { dex: DEX, market: MT, portfolio: pfls[ls] }), cdl(mk, pfls[ls], [MT])]);
    const m1 = await mkt(mk), p1 = await PF(pfls[ls]);
    const charged = m0.buffer - m1.buffer;
    row(`${id}.fx`, (m0.buffer > 0n ? charged > 0n && charged <= m0.buffer : charged === 0n) && m1.cumBadDebtPaid - m0.cumBadDebtPaid === charged && m1.status === 1, "buffer charged min(sf, B) (0 when B = 0), cumBadDebtPaid += charge, status stays WINDDOWN", bufWhat,
      `charged ${charged}; ${bk3(m1)}; ${ls} capital ${p1.capital} legs ${p1.legs.length}`); }
  // the winners' legs are cleared too, then resolve: R < totPnl -> HAIRCUT claims
  for (const [lw, mk] of [["WB", MB], ["WZ", MZ0]] as const) await attempt(`D5.clear-${lw}`, `WINDDOWN ClearDeadLeg of the winner ${lw}`, "OK", [cdl(mk, pfls[lw])]);
  // resolve MW / MB / MZ0
  for (const [id, mk] of [["W", MW], ["B", MB], ["Z", MZ0]] as const) { const mm = await mkt(mk); info(`D6.${id}.pre`, bk3(mm)); await attempt(`D6.resolve-${id}`, `ResolveMarket M${id}`, "OK", [L.resolveMarket(P, { dex: DEX, market: mk })]); const m1 = await mkt(mk); info(`D6.${id}.post`, `num/den ${m1.resolvedNum}/${m1.resolvedDen} ${bk3(m1)}`); }
  await attempt("D7.resolved", "ClearDeadLeg on a RESOLVED market (WB still holds its flat leg + posPnl)", "*", [cdl(MB, pfls.WB)]);
  // Q: claims
  async function claim(id: string, what: string, mk: PublicKey, nm: string, expect: any = "OK") {
    const m0 = await mkt(mk), p0 = await PF(pfls[nm]), l0 = legOf(p0, mk); const d0 = L.parseDex((await acct(conn, DEX))!);
    const r = await attempt(id, what, expect, [L.claimResolved(P, { dex: DEX, market: mk, portfolio: pfls[nm] })]);
    if (r.tag === "OK" && l0) { const m1 = await mkt(mk), p1 = await PF(pfls[nm]), l1 = legOf(p1, mk), d1 = L.parseDex((await acct(conn, DEX))!);
      const pay = m0.resolvedDen === 0n || l0.posPnl === 0n ? 0n : (l0.posPnl * m0.resolvedNum) / m0.resolvedDen;
      const ok = p1.capital - p0.capital === pay && m1.totalPosPnl === m0.totalPosPnl - l0.posPnl && d1.totalCapital - d0.totalCapital === pay;
      row(`${id}.fx`, ok, `pay = floor(posPnl ${l0.posPnl} x ${m0.resolvedNum} / ${m0.resolvedDen}); totPnl -= posPnl`, `+${pay}`, `+${p1.capital - p0.capital}; leg ${l1 ? `kept (posPnl ${l1.posPnl} lock ${l1.lockedMm})` : "freed"}; ${bk3(m1)} Rew ${m1.rewardAccrued}`);
      return { m0, m1, pay }; }
    return null; }
  // haircut claims: the only winner on MB / MZ0 is also the LAST winner (sweep after the payout)
  for (const [lw, mk] of [["WB", MB], ["WZ", MZ0]] as const) { const mm = await mkt(mk);
    row(`Q1.${lw}.pre`, mm.realizedPool < mm.totalPosPnl && mm.resolvedNum < mm.resolvedDen, "precondition: R < totPnl (haircut)", "R < totPnl", `R ${mm.realizedPool} totPnl ${mm.totalPosPnl} num/den ${mm.resolvedNum}/${mm.resolvedDen}`);
    await claim(`Q1.haircut-${lw}`, `ClaimResolved ${lw}: HAIRCUT claim (and last winner)`, mk, lw); }
  for (const nm of ["S1", "L1", "L2"]) await claim(`Q2.claim-${nm}`, `ClaimResolved ${nm} on MW`, MW, nm, "*");
  // last winner x {ins+rew, ins, rew, neither}: one winner, one loser, insurance + buffer > 0, no bufferAuth
  const LW: { id: string; ins: boolean; rew: boolean; mk?: PublicKey }[] = [{ id: "IW", ins: true, rew: true }, { id: "Iw", ins: true, rew: false }, { id: "iW", ins: false, rew: true }, { id: "iw", ins: false, rew: false }];
  for (const c of LW) { c.mk = await newMarket({ ...(c.ins ? { insuranceAuth: ik } : {}), ...(c.rew ? { rewardRecipient: rk } : {}) });
    await sendTx(conn, funder, [L.depositInsurance(P, V, { market: c.mk, depositor: O, sourceToken: fTok, amount: 3n * E6 }), L.depositBuffer(P, V, { market: c.mk, depositor: O, sourceToken: fTok, amount: 2n * E6 })]);
    await pfl(`LW${c.id}`, 50n * E6); await pfl(`LL${c.id}`, 50n * E6); await trade(`LW${c.id}`, `LL${c.id}`, 1_234_567n, c.mk); }
  for (const c of LW) { await past(c.mk!, 2n); await oracle(100_333_333n, c.mk!); }
  for (const c of LW) await windDown(c.mk!);
  for (const c of LW) { await sendTx(conn, funder, [cdl(c.mk!, pfls[`LL${c.id}`])]); await sendTx(conn, funder, [cdl(c.mk!, pfls[`LW${c.id}`])]); await sendTx(conn, funder, [L.resolveMarket(P, { dex: DEX, market: c.mk! })]); }
  for (const c of LW) {
    await claim(`Q3.loser-${c.id}`, `ClaimResolved of the loser (posPnl 0) on LW-${c.id}`, c.mk!, `LL${c.id}`, "*");
    const mm = await mkt(c.mk!), pw = await PF(pfls[`LW${c.id}`]), lw = legOf(pw, c.mk!)!;
    row(`Q4.${c.id}.pre`, lw.posPnl === mm.totalPosPnl && mm.totalPosPnl > 0n && mm.insurance > 0n && mm.buffer > 0n, "precondition: the claimant's posPnl == totalPosPnl (last winner); I > 0; B > 0", "posPnl == totPnl", `posPnl ${lw.posPnl} totPnl ${mm.totalPosPnl} R ${mm.realizedPool} I ${mm.insurance} B ${mm.buffer} num/den ${mm.resolvedNum}/${mm.resolvedDen}`);
    const d0 = L.parseDex((await acct(conn, DEX))!);
    const r = await claim(`Q4.last-${c.id}`, `ClaimResolved of the LAST winner (${c.ins ? "insAuth" : "no insAuth"}, ${c.rew ? "rewRec" : "no rewRec"}, no bufAuth): payout + sweep`, c.mk!, `LW${c.id}`);
    if (r) { const { m0, m1, pay } = r; const d1 = L.parseDex((await acct(conn, DEX))!);
      let R = m0.realizedPool - pay, I = m0.insurance, Bf = m0.buffer, W = m0.rewardAccrued;
      if (c.ins || !c.rew) I += R; else W += R; R = 0n;
      if (!c.ins && c.rew) { W += I; I = 0n; }
      if (c.rew) { W += Bf; Bf = 0n; } else if (c.ins) { I += Bf; Bf = 0n; }
      const ok = m1.realizedPool === R && m1.insurance === I && m1.buffer === Bf && m1.rewardAccrued === W && d1.totalResidual - d0.totalResidual === R - m0.realizedPool && d1.totalInsurance - d0.totalInsurance === I - m0.insurance && d1.totalBuffer - d0.totalBuffer === Bf - m0.buffer && d1.totalRewards - d0.totalRewards === W - m0.rewardAccrued;
      row(`Q4.${c.id}.sweep`, ok, "buckets after the last-winner sweep == the REVIEW arm table (market + Dex totals)", `R ${R} I ${I} B ${Bf} Rew ${W}`, `R ${m1.realizedPool} I ${m1.insurance} B ${m1.buffer} Rew ${m1.rewardAccrued}; dex dR ${d1.totalResidual - d0.totalResidual} dI ${d1.totalInsurance - d0.totalInsurance} dB ${d1.totalBuffer - d0.totalBuffer} dW ${d1.totalRewards - d0.totalRewards}`); } }
  // Q rejects
  const MQ = LW[0].mk!;
  await attempt("Q5.active", "ClaimResolved on an ACTIVE market (A holds an open leg on MO)", "Custom:101", [L.claimResolved(P, { dex: DEX, market: MO, portfolio: pfls.A })]);
  { const MWD = await newMarket(); await pfl("Y1", 50n * E6); await pfl("Y2", 50n * E6); await trade("Y1", "Y2", E6, MWD); await windDown(MWD);
    await attempt("Q6.winddown-open", "ClaimResolved on a WINDDOWN market, leg still open", "*", [L.claimResolved(P, { dex: DEX, market: MWD, portfolio: pfls.Y1 })]); }
  notRun("Q.nonzeroOi", "side / raw != 0 on a RESOLVED market: ResolveMarket requires activeLegs == 0, so no open leg can exist there");
  await attempt("Q7.noleg", "ClaimResolved of a portfolio with no leg on the market", "Custom:125", [L.claimResolved(P, { dex: DEX, market: MQ, portfolio: pfls.N })]);
  const q17 = (d: PublicKey, mk: PublicKey, p: PublicKey, w: [boolean, boolean, boolean] = [true, true, true]) => raw([m(d, w[0]), m(mk, w[1]), m(p, w[2])], [17]);
  await attempt("Q8.foreign-dex", "ClaimResolved with another Dex", "Custom:127", [q17(DEX2, MQ, pfls.N)]);
  await attempt("Q9.dup", "ClaimResolved with dex == market", "Custom:109", [q17(DEX, DEX, pfls.N)]);
  await attempt("Q10.dup2", "ClaimResolved with market == portfolio", "Custom:109", [q17(DEX, MQ, MQ)]);
  await attempt("Q11.mkt-as-dex", "ClaimResolved with a Market (464 B) as the dex", WK, [q17(MO, MQ, pfls.N)]);
  await attempt("Q12.pfl-as-dex", "ClaimResolved with a Portfolio (976 B) as the dex", WK, [q17(pfls.A, MQ, pfls.N)]);
  await attempt("Q13.pfl-as-mkt", "ClaimResolved with a Portfolio (976 B) as the market", WK, [q17(DEX, pfls.A, pfls.N)]);
  await attempt("Q14.mkt-as-pfl", "ClaimResolved with a Market (464 B, undersize) as the portfolio", IAD, [q17(DEX, MQ, MO)]);
  await attempt("Q15.ro-dex", "ClaimResolved with the dex READ-ONLY", IAD, [q17(DEX, MQ, pfls.N, [false, true, true])]);
  await attempt("Q16.ro-pfl", "ClaimResolved with the portfolio READ-ONLY", IAD, [q17(DEX, MQ, pfls.N, [true, true, false])]);
  await attempt("Q17.multi", "MULTI-FAULT: read-only dex + a Portfolio as the market", "*", [q17(DEX, pfls.A, pfls.N, [false, true, true])]);
  await attempt("Q18.multi2", "MULTI-FAULT: read-only portfolio + a Market as the dex", "*", [q17(MO, MQ, pfls.N, [true, true, false])]);
  await attempt("Q19.multi3", "MULTI-FAULT: read-only market + a Portfolio as the dex", "*", [q17(pfls.A, MQ, pfls.N, [true, false, true])]);
  notRun("D.active-flip", "Op 13 ACTIVE dead leg with a settlement shortfall and buffer 0 (the tx flips the market to WINDDOWN): needs a bankrupt one-sided book on devnet; the ACTIVE dead-leg close itself is in the keeper replay (keeper.ts phase 3)");
  await books("Q", [DEX, DEX2]);
  fs.writeFileSync(`${process.env.SMOKE_OUT}/bed-w4-${LABEL}.json`, JSON.stringify({ core: P.toBase58(), dex: DEX.toBase58(), dex2: DEX2.toBase58() }, null, 1) + "\n");
  say(`DONE ${LABEL}: ${st.pass} pass, ${st.fail} fail, ${st.notrun} not run; funder ${(await conn.getBalance(O)) / LAMPORTS_PER_SOL} SOL`);
  process.exit(st.fail ? 1 : 0);
})().catch((e) => { console.error(`FATAL ${L.maskSecrets(String(e?.stack ?? e))}`); process.exit(2); });
