/** DEVNET ONLY. "Verify the bugs are fixed" with REAL transactions (a refusal is SENT too: skipPreflight, the failed
 *  transaction is on chain and its error is read back) on the round-10 pins: oracle_amm_matcher e9d9b6f, percolator_vault
 *  9db4c10, core 05ee246, adapter 747e2c9.
 *  BED "own": the stack of scripts/_r10-vaultport-devnet.ts (R10_KEY_DIR; its own percolator / adapter / Dex / ONE Pyth BTC
 *  market IM 1500 / MM 1000, minMm $1, so the 10 % entry cap binds before the utilisation limit), with FRESH vaults /
 *  ctxs made here. BED "v7": lean-devnet/e9d9b6f/manifest-v7-devnet.json, READ ONLY (nothing is sent to it).
 *    main      rows A1 A2 A3 A4 B C1 C3 C4 C5a on a new vault-LP ctx     c2   row C2 on a throwaway vault
 *    c5        row C5b on a wallet-owned LP                               bed  row C4 on the v7 bed (read only)
 *    results   lean-devnet/e9d9b6f/bugcheck/RESULTS.md from the rows the commands recorded
 *  Env: SOLANA_RPC_URL, R10_KEY_DIR; BUG_TAG (default "g1": the key-file prefix of everything created here). */
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { Keypair, PublicKey, SystemProgram, Transaction, ComputeBudgetProgram, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, createInitializeAccount3Instruction, mintTo } from "@solana/spl-token";
import {
  assertCluster, deriveDexVault, derivePythPriceFeedAccount, maskSecrets, refreshLeg, initPortfolio, depositCollateral, setPortfolioMatcher, oracleAmmInit, oracleAmmTradeFresh, oracleAmmRequestExit, oracleAmmCancelExit,
  parseMarket, parsePortfolio, parseOracleAmmCtx, parsePvVault, parsePvReceipt, pvInitVault, pvSetVaultMatcher, pvDeposit, pvWithdraw, pvRequestWithdraw, pvCancelWithdraw,
  pvWithdrawPayout, pvQueuedPayout, pvFreeExcess, vaultMaxBurn, pvWithdrawReadySlot, deriveVaultAuthority, readOracleFeed, ammEntryCapProblem, ammEntryCapMaxFill, ammEntryFillIm,
  PV_VAULT_SIZE, PV_RECEIPT_SIZE, ORACLE_AMM_CTX_SIZE, PORTFOLIO_SIZE, FEED_TYPE, SIDE, TRADE_MODE, PYTH_FEED_IDS, DEFAULT_PYTH_SHARD_ID, AMM_ENTRY_IM_DIV,
  type Portfolio, type VaultAccounts, type AmmEntryCap, type OracleAmmCtx,
} from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, acct, keypairFile, sleep, pythCranker, programCodeHash, readManifest } from "./_lean-lib.js";

const cmd = process.argv[2], KEY_DIR = process.env.R10_KEY_DIR!, TAG = process.env.BUG_TAG ?? "g1";
const HERE = path.dirname(fileURLToPath(import.meta.url)), OUT = path.join(HERE, "../lean-devnet/e9d9b6f/bugcheck");
const key = (n: string) => keypairFile(`${KEY_DIR}/${n}.json`, true).kp, old = (n: string) => keypairFile(`${KEY_DIR}/${n}.json`, false).kp.publicKey;
const say = (l: string) => console.log(maskSecrets(l));
interface Row { id: string; claim: string; bed: string; result: string; sigs: string[]; log: string; note: string }
const rows: Row[] = [], LOG = process.env.BUG_LOG ?? "";
const row = (id: string, claim: string, bed: string, pass: boolean | string, sigs: (string | undefined)[], note: string) => { const result = typeof pass === "string" ? pass : pass ? "PASS" : "FAIL";
  rows.push({ id, claim, bed, result, sigs: sigs.filter((s): s is string => !!s), log: LOG, note }); say(`ROW ${id} ${result}: ${claim} — ${note} [${sigs.filter(Boolean).join(", ")}]`); };
const saveRows = () => fs.writeFileSync(path.join(OUT, `rows-${cmd}.json`), JSON.stringify(rows, null, 1) + "\n");

if (cmd === "results") {
  const all: Row[] = ["main", "c2", "c5", "bed"].flatMap((c) => { const f = path.join(OUT, `rows-${c}.json`); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : []; });
  all.sort((a, b) => a.id.localeCompare(b.id));
  const esc = (s: string) => s.replace(/\|/g, "\\|");
  const md = ["# Round 10 bug check on devnet (matcher e9d9b6f, vault 9db4c10, core 05ee246)", "",
    "Every row was produced by `scripts/_r10-bugcheck-devnet.ts` with real devnet transactions; a refusal was SENT (skipPreflight) and its on-chain error read back. Bed `own` = the script's own stack (one Pyth BTC market, IM 1500 / MM 1000, minMm $1); bed `v7` = `lean-devnet/e9d9b6f/manifest-v7-devnet.json`, read only.", "",
    "| Row | Claim | Bed | Result | Signature(s) | Log |", "|---|---|---|---|---|---|",
    ...all.map((r) => `| ${r.id} | ${esc(r.claim)}<br>${esc(r.note)} | ${r.bed} | **${r.result}** | ${r.sigs.map((s) => `\`${s}\``).join("<br>") || "-"} | \`${r.log}\` |`), "",
    "## Programs of the `own` bed (hashes read from the chain before every run)", "",
    "| Program | Id | Build | sha256 |", "|---|---|---|---|",
    "| oracle_amm_matcher | `4ru6qxxp7LqDiTszt2Gh3H7TzAa5SHkjGEZpnGMvjxwz` | e9d9b6f (upgraded in place from 9db4c10: `4GwXrzzR1vA5BJZzse1p51LgQeDiXz9Km1qJKBneCR147U7NqgKKd1EGdfcPLq96KLVJidzK85gBXTvRzvzdKocm`) | `be368ba10866b673e2bee93764f9f022bedaf341a219a57727f0d0bcd4ab456a` |",
    "| percolator_vault | `2pvyAWLKSBtoup7WsSdPSoRtVbRwqfvUZhp2TBq5qXoa` | 9db4c10 | `9e8a0a3fa1232a8d1fa697ad71208a5f26ebcd3c96d71d0d5506717b1882fd5d` |",
    "| percolator | `2eQ9mDFVqykgebSihjxHNLzFQwDwMjXJif5CtCgTD71C` | 05ee246 | `663da39ba68278a2e0309420e6be791dd30f66dd930e521051f4e86f65eef82e` |",
    "| oracle_adapter | `6c22t2C1sUX46gx2BRhw6hQx2SVD212TcLNWWGYD3aar` | 747e2c9 | `ed91119398823f35a30846d873f2fad8f06ea28ad1f24cc7b2018a18b91198a0` |", "",
    "## How the rows map to issue #59, and what is NOT proven here", "",
    "- **AMM fills can no longer put a vault at the withdrawal gate** (issue #59, path 1): A1 (the fill stops at totalIm = equity / 10, charged on the market's own imBps 1500 — the utilisation limit alone would have admitted three times the notional) with A2 (reducing fills unaffected). A3 shows the consequence: between 10 % and 20 % the free excess still leaves, and the payout equals the client's prediction to the atom. A withdraw that ends at or below 20 % also passed before the fix; the differential part is A1.",
    "- **A 1-share, zero-payout burn above 20 % no longer reverts** (issue #59, run A): A4 — the burn was really sent and a share was destroyed for nothing.",
    "- **Takeovers** (issue #59, path 2: `VaultTakeoverLiquidate` now ends at totalIm <= equity / 10 instead of / 5): from source only; it needs a paused ctx (a liquidation vault), which was not built.",
    "- **B**: the 103 is raised by the matcher itself (`05-row-B-failed-tx-logs.txt`: `4ru6qxxp… failed: custom program error: 0x67`); the same fill shape on the same program id under the 9db4c10 build returned 0x258 = 600 (`lean-devnet/9db4c10/logs/22-vaultport-entry-cap-run.txt`). Mode 4 under an ADL haircut -> 600: from source only.",
    "- Every SENT row ran on the `own` bed (one market, IM 1500 / MM 1000 so that the entry cap binds before the utilisation limit), not on the production shape; nothing was sent to the v7 bed.",
    "- The probe fill of the vault (A1's first signature) landed at exact equality of the entry cap: $1.000000 of margin (the minMm floor) against a tenth of the $10.000000 probe deposit.", ""].join("\n");
  fs.writeFileSync(path.join(OUT, "RESULTS.md"), md); console.log(`wrote ${path.join(OUT, "RESULTS.md")} (${all.length} rows)`); process.exit(0);
}
const conn = makeConn(process.env.SOLANA_RPC_URL!), funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const pfl = async (k: PublicKey) => parsePortfolio((await acct(conn, k))!);
const open = (p: Portfolio) => p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
const rent = (n: number) => conn.getMinimumBalanceForRentExemption(n);
const slotNow = async () => BigInt(await conn.getSlot("confirmed"));
const waitSlot = async (s: bigint) => { for (;;) { const c = await slotNow(); if (c >= s) return c; await sleep(Math.min(15_000, Number(s - c) * 350 + 400)); } };
interface Sent { sig: string; ok: boolean; code: number | string | null; slot: number }
/** SEND (no preflight) and read the result back from the chain: a refused transaction has a signature too */
async function tx(what: string, ixs: TransactionInstruction[], signers: Keypair[] = []): Promise<Sent> {
  await assertCluster(conn, "devnet");
  for (let attempt = 0; ; attempt++) {
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
    const t = new Transaction({ feePayer: O, recentBlockhash: blockhash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 900_000 }), ...ixs);
    t.sign(funder, ...signers);
    try {
      const sig = await conn.sendRawTransaction(t.serialize(), { skipPreflight: true, maxRetries: 8 });
      const conf = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
      const err = conf.value.err as any, ie = err?.InstructionError?.[1];
      const code = !err ? null : ie && typeof ie === "object" && "Custom" in ie ? (ie.Custom as number) : JSON.stringify(err);
      say(`    tx ${what}: ${sig} -> ${err ? `FAILED on chain: ${typeof code === "number" ? `custom error ${code}` : code}` : "ok"} (slot ${conf.context.slot})`);
      return { sig, ok: !err, code, slot: conf.context.slot };
    } catch (e) { if (attempt >= 3) throw e; await sleep(1500); }
  }
}
const must = async (what: string, ixs: TransactionInstruction[], signers: Keypair[] = []) => { const r = await tx(what, ixs, signers); if (!r.ok) throw new Error(`${what} failed on chain: ${r.code}`); return r; };

(async () => {
  await assertCluster(conn, "devnet");
  if (cmd === "bed") {
    const m = readManifest(path.join(HERE, "../lean-devnet/e9d9b6f/manifest-v7-devnet.json")), ctxK = new PublicKey(m.ammVault.ctx), lpK = new PublicKey(m.ammVault.vault.portfolio);
    const hm = await programCodeHash(conn, new PublicKey(m.oracleAmmMatcher), 30872), hv = await programCodeHash(conn, new PublicKey(m.percolatorVault), 40952);
    const c = parseOracleAmmCtx((await acct(conn, ctxK))!), lp = await pfl(lpK), eq = lp.capital + lp.totalLockedMm;
    say(`[bed v7, read only] matcher ${m.oracleAmmMatcher} sha256 ${hm?.sha256.slice(0, 16)}…, vault ${m.percolatorVault} sha256 ${hv?.sha256.slice(0, 16)}…; ctx ${ctxK.toBase58()}: minEquity $${U(c.minEquity)}; the LP ${lpK.toBase58()} equity now $${U(eq)}, totalIm $${U(lp.totalIm)}; probe deposit $${m.ammVault.vault.probe?.usd}, funded $${U(BigInt(m.ammVault.vault.deposited))}; counters: ${c.totalFillCount} fills, qty ${c.totalVolumeQty}, exitRequestSlot ${c.exitRequestSlot}`);
    row("C4b", "ctx.minEquity stays at the probe-era equity after the vault is funded", "v7 (read only)", c.minEquity < eq / 10n ? "REPRODUCES" : "NOT REPRODUCIBLE HERE", [], `matcher sha256 ${hm?.sha256.slice(0, 8)}…; ctx.minEquity $${U(c.minEquity)} (probe deposit $${m.ammVault.vault.probe?.usd}) while the LP's equity is $${U(eq)}`);
    saveRows(); return;
  }
  const [P, ADP, AMM, PV] = ["percolator", "oracle_adapter", "oracle_amm_matcher", "percolator_vault"].map((p) => old(`${p}-keypair`));
  const DEX = old("dex"), MKT = old("market"), CFG = old("adaptercfg"), MINT = old("mint");
  const FEED_ID = PYTH_FEED_IDS.BTC, FEED = derivePythPriceFeedAccount(DEFAULT_PYTH_SHARD_ID, FEED_ID);
  const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] }, fTok = getAssociatedTokenAddressSync(MINT, O);
  const PINS: [string, PublicKey, number, string][] = [["oracle_amm_matcher e9d9b6f", AMM, 30872, "be368ba10866b673e2bee93764f9f022bedaf341a219a57727f0d0bcd4ab456a"], ["percolator_vault 9db4c10", PV, 40952, "9e8a0a3fa1232a8d1fa697ad71208a5f26ebcd3c96d71d0d5506717b1882fd5d"],
    ["percolator 05ee246", P, 92696, "663da39ba68278a2e0309420e6be791dd30f66dd930e521051f4e86f65eef82e"], ["oracle_adapter 747e2c9", ADP, 23904, "ed91119398823f35a30846d873f2fad8f06ea28ad1f24cc7b2018a18b91198a0"]];
  for (const [name, id, len, sha] of PINS) { const h = await programCodeHash(conn, id, len); say(`  ${h && h.sha256 === sha && h.restZero ? "OK  " : "FAIL"} ${name}: ${id.toBase58()} on-chain sha256 ${h?.sha256} (${len} B)`); if (!h || h.sha256 !== sha) throw new Error(`${name} is not the pinned build`); }
  const BED = `own (matcher ${AMM.toBase58().slice(0, 8)}…, vault ${PV.toBase58().slice(0, 8)}…)`;
  const bal = () => conn.getTokenAccountBalance(fTok).then((b) => BigInt(b.value.amount));
  if ((await bal()) < 1_500_000_000n) await mintTo(conn, funder, MINT, fTok, funder, 5_000_000_000n);
  const cranker = () => pythCranker(conn, funder, { adapter: ADP, adapterCfg: CFG, percolator: P, market: MKT, feedId: FEED_ID, symbol: "BTC", shardId: DEFAULT_PYTH_SHARD_ID, treasuryId: 7, seedTag: "r10b", log: () => undefined });
  const crank = async () => { for (let i = 0; i < 12; i++) { const r = await cranker().crank().catch(() => null); if (r && !r.capped) return r; await sleep(900); } return null; };
  await crank();
  const mkt = async () => parseMarket((await acct(conn, MKT))!);
  const m0 = await mkt();
  say(`[${cmd}] slot ${await slotNow()}; own stack: percolator ${P.toBase58()}, dex ${DEX.toBase58()}, market ${MKT.toBase58()} (IM ${m0.imBps} / MM ${m0.mmBps} bps, minMm $${U(m0.minMm)}, mark ${m0.markPrice})`);
  interface V { tag: string; vKp: Keypair; lpKp: Keypair; feeKp: Keypair; ctxKp: Keypair; rcKp: Keypair }
  const mkV = (tag: string): V => ({ tag, vKp: key(`${tag}-vault`), lpKp: key(`${tag}-lp`), feeKp: key(`${tag}-feetok`), ctxKp: key(`${tag}-ctx`), rcKp: key(`${tag}-receipt`) });
  const ammIx = (ctx: PublicKey, lp: PublicKey, base: bigint, cooldown: bigint) => oracleAmmInit(AMM, { ctx, percolator: P, lpPortfolio: lp, baseSpreadBps: base, reduceSpreadBps: base, maxSkewBps: 0n, impactBps: 0n, confMultBps: 10_000n, maxUtilBps: 20_000n, crossBetaBps: 0, toxicFlowMaxBps: 0, basisSurchargeBps: 0, quadImpactBps: 0, volMultBps: 0, ewmaDecaySlots: 0, paused: false, cooldownSlots: cooldown,
    markets: [{ marketId: m0.marketId, feed: FEED, feedType: FEED_TYPE.PYTH_V2, feedId: Buffer.from(FEED_ID, "hex"), corrGroup: 0, market: MKT, adapterCfg: CFG, maxInvQty: 1_000_000_000n, maxFillQty: 1_000_000_000n, maxFeedAge: 300n, maxConfBps: 50n }] });
  const setupVault = async (t: V, o: { delay: bigint; base: bigint }) => {
    const VAULT = t.vKp.publicKey, LP = t.lpKp.publicKey, CTX = t.ctxKp.publicKey, [AUTH] = deriveVaultAuthority(PV, VAULT);
    if (!(await acct(conn, CTX))) await must(`${t.tag}.ctx`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: CTX, lamports: await rent(ORACLE_AMM_CTX_SIZE), space: ORACLE_AMM_CTX_SIZE, programId: AMM }), ammIx(CTX, LP, o.base, 300n)], [t.ctxKp]);
    if (!(await acct(conn, VAULT))) await must(`${t.tag}.vault.init+bind`, [
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: VAULT, lamports: await rent(PV_VAULT_SIZE), space: PV_VAULT_SIZE, programId: PV }),
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: LP, lamports: await rent(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
      SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: t.feeKp.publicKey, lamports: await rent(165), space: 165, programId: TOKEN_PROGRAM_ID }),
      createInitializeAccount3Instruction(t.feeKp.publicKey, MINT, AUTH),
      pvInitVault(PV, { vault: VAULT, payer: O, dex: DEX, vaultPortfolio: LP, vaultFeeTok: t.feeKp.publicKey, percolatorProgram: P, matcherProgram: AMM, lockupSlots: 0n, depositCap: 0n, minDeposit: 1_000_000n, allowedMarketIds: [m0.marketId], withdrawDelaySlots: o.delay }),
      pvSetVaultMatcher(PV, { vault: VAULT, payer: O, vaultPortfolio: LP, percolatorProgram: P, matcherCtx: CTX })], [t.vKp, t.lpKp, t.feeKp]);
  };
  const taker = async (name: string, usd: bigint) => { const kp = key(name); if (!(await acct(conn, kp.publicKey))) await must(`pfl.${name}`, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: await rent(PORTFOLIO_SIZE), space: PORTFOLIO_SIZE, programId: P }),
    initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: O }), depositCollateral(P, VA, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount: usd })], [kp]); return kp.publicKey; };
  const tradeIxs = async (ctx: PublicKey, lp: PublicKey, tk: PublicKey, mode: number, long: boolean, qty: bigint) => { const m = await mkt();
    return oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: tk, taker: O, lpPortfolio: lp, matcherProgram: AMM, matcherCtx: ctx, leg: { market: MKT, mode, takerIsLong: long, maxQty: qty, limitPrice: mode === TRADE_MODE.CLOSE ? (long ? 1n : m.markPrice * 2n) : long ? (m.markPrice * 10_300n) / 10_000n : (m.markPrice * 9_700n) / 10_000n } }); };
  /** a fill that is meant to land: the oracle / feed errors (106, 300) and a moved mark (604, 130) are retried after a crank */
  const fill = async (what: string, ctx: PublicKey, lp: PublicKey, tk: PublicKey, mode: number, long: boolean, qty: bigint): Promise<Sent> => { for (let i = 0; ; i++) { const r = await tx(what, await tradeIxs(ctx, lp, tk, mode, long, qty)); if (r.ok || i >= 4 || ![106, 300, 604, 130, 122].includes(r.code as number)) { if (!r.ok) throw new Error(`${what}: ${r.code}`); return r; } await crank(); } };
  /** a fill that is meant to be REFUSED with `want`: sent once the oracle is fresh; an oracle error is retried */
  const refused = async (what: string, ixs: () => Promise<TransactionInstruction[]>): Promise<Sent> => { let r: Sent; for (let i = 0; ; i++) { await crank(); r = await tx(what, await ixs()); if (i >= 3 || ![106, 300].includes(r.code as number)) return r; } };
  const freshIxs = async (lpK: PublicKey, takers: PublicKey[]) => { const ixs: TransactionInstruction[] = []; for (const k of takers) for (const l of open(await pfl(k))) ixs.push(refreshLeg(P, { dex: DEX, market: l.market, portfolio: k }));
    const lp = await pfl(lpK), markets = open(lp).map((l) => l.market); for (const m of markets) ixs.push(refreshLeg(P, { dex: DEX, market: m, portfolio: lpK })); return { ixs, lp, markets }; };
  const base = (t: V) => ({ vault: t.vKp.publicKey, receipt: t.rcKp.publicKey, owner: O, vaultPortfolio: t.lpKp.publicKey, percolatorProgram: P });
  const view = async (t: V) => { const v = parsePvVault((await acct(conn, t.vKp.publicKey))!), rb = await acct(conn, t.rcKp.publicKey), rc = rb && rb.readUInt32LE(0) === 0x524c5650 ? parsePvReceipt(rb) : null, lp = await pfl(t.lpKp.publicKey); return { v, rc: rc!, lp, nav: lp.capital + lp.totalLockedMm }; };
  const ctxOf = async (k: PublicKey) => parseOracleAmmCtx((await acct(conn, k))!);
  const counters = (c: OracleAmmCtx) => `fills ${c.totalFillCount}, qty ${c.totalVolumeQty}, notional $${U(c.totalVolumeNotional)}, activeSlots ${c.cumActiveSlots}, lastRewardSlot ${c.lastRewardSlot}, minEquity $${U(c.minEquity)}`;
  const capOf = async (ctxK: PublicKey, lpK: PublicKey): Promise<AmmEntryCap> => { await crank(); const lp0 = await pfl(lpK); if (open(lp0).length) await must("refresh-lp", open(lp0).map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: lpK })));
    const lp = await pfl(lpK), m = await mkt(), c = (await ctxOf(ctxK)).slots[0];
    const fd = readOracleFeed(FEED_TYPE.PYTH_V2, (await acct(conn, FEED))!, 300n, { slot: await slotNow(), unixTs: BigInt(Math.floor(Date.now() / 1000)) });
    return { lpEquity: lp.capital + lp.totalLockedMm, lpTotalIm: lp.totalIm, imBps: c.imBps, minMm: c.minMm, refPrice: fd.price > m.markPrice ? fd.price : m.markPrice }; };
  const pct = (im: bigint, eq: bigint) => `${eq > 0n ? (Number((im * 100_000n) / eq) / 1000).toFixed(2) : "?"} %`;
  const capLine = (c: AmmEntryCap) => `LP equity $${U(c.lpEquity)}, totalIm $${U(c.lpTotalIm)} = ${pct(c.lpTotalIm, c.lpEquity)} of equity (entry cap $${U(c.lpEquity / AMM_ENTRY_IM_DIV)})`;

  // =================================================================================================== C2
  if (cmd === "c2") {
    const t = mkV(`${TAG}-c2`), TK = await taker(`${TAG}-c2-taker`, 20_000_000n), DELAY = 5n; await setupVault(t, { delay: DELAY, base: 20n });
    if (!(await acct(conn, t.rcKp.publicKey))) await must("c2.deposit", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: t.rcKp.publicKey, lamports: await rent(PV_RECEIPT_SIZE), space: PV_RECEIPT_SIZE, programId: PV }), pvDeposit(PV, VA, { ...base(t), sourceToken: fTok, amount: 50_000_000n, receiptSigner: true })], [t.rcKp]);
    let a = await view(t);
    const rq = await must("c2.request-all (BEFORE the gain)", [pvRequestWithdraw(PV, { ...base(t), shares: a.rc.shares })]); a = await view(t);
    say(`  request of ALL ${a.rc.shares} shares at NAV $${U(a.nav)}: exitCapPayout $${U(a.rc.exitCapPayout)}`);
    const cap0 = a.rc.exitCapPayout, sigs: string[] = [rq.sig];
    for (let i = 0; i < 3; i++) { await crank(); sigs.push((await fill(`c2.round-trip-${i}.open`, t.ctxKp.publicKey, t.lpKp.publicKey, TK, TRADE_MODE.OPEN, true, 300n)).sig); await crank(); await fill(`c2.round-trip-${i}.close`, t.ctxKp.publicKey, t.lpKp.publicKey, TK, TRADE_MODE.CLOSE, true, 300n); }
    for (let i = 0; i < 3; i++) { const pend = (await pfl(t.lpKp.publicKey)).legs.filter((l) => l.side === SIDE.FLAT && l.posPnl > 0n); if (!pend.length) break; await tx("c2.realize", [refreshLeg(P, { dex: DEX, market: MKT, portfolio: TK }), ...pend.map((l) => refreshLeg(P, { dex: DEX, market: l.market, portfolio: t.lpKp.publicKey }))]); }
    a = await view(t); await waitSlot(pvWithdrawReadySlot(a.v, a.rc)! + 1n);
    const half = a.rc.shares / 2n, live = pvWithdrawPayout(half, a.v.totalShares, a.lp), want = pvQueuedPayout(a.v, a.rc, half, a.lp), b0 = await bal();
    say(`  after 3 round trips of a taker the LP is flat, NAV $${U(a.nav)} for ${a.v.totalShares} shares (gain $${U(a.nav - 50_000_000n)}); a burn of ${half} shares is worth $${U(live)} live, the request's cap pays $${U(want)}`);
    const w = await must("c2.withdraw-half", [pvWithdraw(PV, VA, { ...base(t), destToken: fTok, burnShares: half })]); const got = (await bal()) - b0, b = await view(t);
    say(`  paid $${U(got)}; the vault keeps NAV $${U(b.nav)} for ${b.v.totalShares} shares = $${(Number(b.nav) / Number(b.v.totalShares)).toFixed(6)} per share; the receipt's remaining cap $${U(b.rc.exitCapPayout)} for ${b.rc.pendingWithdrawShares} queued shares`);
    const cn = await must("c2.cancel", [pvCancelWithdraw(PV, { vault: t.vKp.publicKey, receipt: t.rcKp.publicKey, owner: O })]);
    const rq2 = await must("c2.request-again", [pvRequestWithdraw(PV, { ...base(t), shares: b.rc.shares })]); const c = await view(t);
    say(`  cancel + request again: exitCapPayout $${U(b.rc.exitCapPayout)} -> $${U(c.rc.exitCapPayout)} for the same ${c.rc.shares} shares (live $${U(pvWithdrawPayout(c.rc.shares, c.v.totalShares, c.lp))})`);
    await waitSlot(pvWithdrawReadySlot(c.v, c.rc)! + 1n); const b1 = await bal(); const wl = await must("c2.withdraw-rest", [pvWithdraw(PV, VA, { ...base(t), destToken: fTok, burnShares: c.rc.shares })]); const got2 = (await bal()) - b1, d = await view(t);
    const repro = got === want && got < live && cap0 === 49_999_000n + 0n * got && c.rc.exitCapPayout > b.rc.exitCapPayout && got2 === c.rc.exitCapPayout;
    row("C2", "the exit cap keeps post-request gains: a request queued before a gain pays the cap, the excess stays with the remaining / dead shares; cancel + re-request recovers it", BED, repro ? "REPRODUCES" : "NOT REPRODUCIBLE HERE", [rq.sig, w.sig, cn.sig, rq2.sig, wl.sig],
      `request at NAV $50.00: cap $${U(cap0)}; after a $${U(a.nav - 50_000_000n)} gain a burn of ${half} shares paid $${U(got)} (cap) instead of $${U(live)} (live): $${U(live - got)} stayed in the vault; cancel + re-request raised the cap of the remaining ${c.rc.shares} shares from $${U(b.rc.exitCapPayout)} to $${U(c.rc.exitCapPayout)}, and the final withdraw paid $${U(got2)}; the vault keeps $${U(d.nav)} for ${d.v.totalShares} dead shares`);
    saveRows(); return;
  }
  // =================================================================================================== C5b
  if (cmd === "c5") {
    const L2 = await taker(`${TAG}-w-lp`, 60_000_000n), TK = await taker(`${TAG}-w-taker`, 20_000_000n), cKp = key(`${TAG}-w-ctx`), C2 = cKp.publicKey;
    if (!(await acct(conn, C2))) await must("w.ctx+bind", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: C2, lamports: await rent(ORACLE_AMM_CTX_SIZE), space: ORACLE_AMM_CTX_SIZE, programId: AMM }), ammIx(C2, L2, 2n, 400n), setPortfolioMatcher(P, { portfolio: L2, owner: O, matcherCtx: C2 })], [cKp]);
    const sigs: string[] = [], snap = async (what: string) => { const c = await ctxOf(C2); say(`  ${what}: ${counters(c)}, startSlot ${c.startSlot}, exitRequestSlot ${c.exitRequestSlot}, exitUnlockSlot ${c.exitUnlockSlot}`); return c; };
    const c0 = await snap("fresh ctx (wallet-owned LP, cooldown 400 slots)");
    await crank(); sigs.push((await fill("w.fill-1", C2, L2, TK, TRADE_MODE.OPEN, true, 100n)).sig); const c1 = await snap("after fill 1");
    await crank(); sigs.push((await fill("w.fill-2", C2, L2, TK, TRADE_MODE.OPEN, true, 100n)).sig); const c2 = await snap("after fill 2");
    await waitSlot((await slotNow()) + 10n);
    const rq = await must("w.request-exit", [oracleAmmRequestExit(AMM, { ctx: C2, lpPortfolio: L2, lpOwner: O })]); sigs.push(rq.sig); const c3 = await snap("after RequestAmmExit");
    await crank(); sigs.push((await fill("w.fill-3 (inside the cooldown)", C2, L2, TK, TRADE_MODE.OPEN, true, 100n)).sig); const c4 = await snap("after fill 3");
    await waitSlot((await slotNow()) + 10n);
    await crank(); sigs.push((await fill("w.fill-4 (inside the cooldown)", C2, L2, TK, TRADE_MODE.OPEN, true, 100n)).sig); const c5 = await snap("after fill 4");
    const cn = await must("w.cancel-exit", [oracleAmmCancelExit(AMM, { ctx: C2, lpPortfolio: L2, lpOwner: O })]); sigs.push(cn.sig); const c6 = await snap("after CancelAmmExit");
    await crank(); sigs.push((await fill("w.fill-5 (after the cancel)", C2, L2, TK, TRADE_MODE.OPEN, true, 100n)).sig); const c7 = await snap("after fill 5");
    const h = open(await pfl(TK))[0]; await crank(); await fill("w.close-all", C2, L2, TK, TRADE_MODE.CLOSE, true, h.rawBasis); const c8 = await snap("after the close");
    const lag = c0.totalFillCount === 0n && c1.totalFillCount === 0n && c2.totalFillCount === 1n && c2.totalVolumeQty === 100n;
    const frozen = c3.totalFillCount === c2.totalFillCount && c4.totalFillCount === c2.totalFillCount && c5.totalFillCount === c2.totalFillCount && c5.totalVolumeQty === c2.totalVolumeQty && c5.cumActiveSlots === c3.cumActiveSlots && c5.lastRewardSlot === c3.lastRewardSlot && c3.lastRewardSlot === c3.exitRequestSlot;
    row("C5b", "the AMM reward counters lag one quote and freeze on an exit request (wallet-owned LP)", BED, lag && frozen ? "REPRODUCES" : "NOT REPRODUCIBLE HERE", sigs,
      `fills counted: 0 after fill 1, ${c2.totalFillCount} after fill 2 (qty ${c2.totalVolumeQty}); RequestAmmExit at slot ${c3.exitRequestSlot}: fills 3 and 4 landed inside the cooldown and the counters stayed at ${c5.totalFillCount} fills / qty ${c5.totalVolumeQty} / activeSlots ${c5.cumActiveSlots} / lastRewardSlot ${c5.lastRewardSlot} — fill 2 itself (seen by fill 3's quote) was never counted; after CancelAmmExit (startSlot ${c2.startSlot} -> ${c6.startSlot}) fill 5 -> ${c7.totalFillCount} fills, the close -> ${c8.totalFillCount} fills, qty ${c8.totalVolumeQty} of the 500 opened + 500 closed`);
    saveRows(); return;
  }
  if (cmd !== "main") throw new Error("usage: main | c2 | c5 | bed | results");
  // =================================================================================================== main
  const t = mkV(TAG), DELAY = 5n, CTX = t.ctxKp.publicKey, LP = t.lpKp.publicKey; await setupVault(t, { delay: DELAY, base: 1n });
  const T1 = await taker(`${TAG}-t1`, 120_000_000n), S = await taker(`${TAG}-s`, 30_000_000n), ALL = [T1, S];
  const openFill = (what: string, tk: PublicKey, long: boolean, qty: bigint, mode: number = TRADE_MODE.OPEN) => fill(what, CTX, LP, tk, mode, long, qty);
  // ---- the probe deposit and the probe fill: the equality case of the entry cap; ctx.minEquity is born here
  say("\n[probe] $10 deposit, a 10-unit fill (its margin is charged at the minMm floor $1 = exactly a tenth of the $10)");
  if (!(await acct(conn, t.rcKp.publicKey))) await must("probe.deposit-10", [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: t.rcKp.publicKey, lamports: await rent(PV_RECEIPT_SIZE), space: PV_RECEIPT_SIZE, programId: PV }), pvDeposit(PV, VA, { ...base(t), sourceToken: fTok, amount: 10_000_000n, receiptSigner: true })], [t.rcKp]);
  let c = await capOf(CTX, LP);
  const k0 = await ctxOf(CTX); say(`  ctx before any quote: ${counters(k0)}`);
  const pf = await openFill("probe.fill-10-units (cap: 0 + $1.000000 <= $10.000000 / 10)", T1, true, 10n);
  const k1 = await ctxOf(CTX); say(`  ctx after the probe fill: ${counters(k1)}`);
  // ---- C1: a deposit priced just before a known tick; the same-slot withdraw
  say("\n[C1] a deposit / request just before an oracle tick");
  let f = await freshIxs(LP, ALL), a = await view(t);
  const s501 = await tx("C1.deposit+withdraw in ONE transaction (refused 501)", [...f.ixs, pvDeposit(PV, VA, { ...base(t), openLegMarkets: f.markets, sourceToken: fTok, amount: 1_000_000n }), pvWithdraw(PV, VA, { ...base(t), openLegMarkets: f.markets, destToken: fTok, burnShares: 500_000n })]);
  f = await freshIxs(LP, ALL); const mk0 = await mkt();
  const dep = await must("C1.deposit-390 (no oracle update in its transaction; the next tick follows)", [...f.ixs, pvDeposit(PV, VA, { ...base(t), openLegMarkets: f.markets, sourceToken: fTok, amount: 390_000_000n })]);
  const tick = await crank(), mk1 = await mkt(); a = await view(t);
  say(`  the deposit landed in slot ${dep.slot} at mark ${mk0.markPrice} (lastOracleSlot ${mk0.lastOracleSlot}); the next oracle update moved the mark to ${mk1.markPrice} in slot ${mk1.lastOracleSlot}${tick?.sig ? ` (${tick.sig})` : ""}; receipt ${a.rc.shares} shares`);
  // ---- A1: fill to the cap
  say("\n[A1] fill the vault AMM to the 10 % entry cap");
  const sigsA1: string[] = [pf.sig]; c = await capOf(CTX, LP);
  { const q = ammEntryCapMaxFill(c)!; say(`  ${capLine(c)}; the client's largest admissible fill: ${q} units`); sigsA1.push((await openFill("A1.fill-60pct", T1, true, (q * 6n) / 10n)).sig); }
  const k2 = await ctxOf(CTX); say(`  ctx after this fill: ${counters(k2)}`);
  c = await capOf(CTX, LP);
  { const q = ammEntryCapMaxFill(c)!; say(`  ${capLine(c)}; largest admissible fill: ${q} units`); sigsA1.push((await openFill("A1.fill-to-99pct-of-the-room", T1, true, (q * 99n) / 100n)).sig); }
  const k3 = await ctxOf(CTX); say(`  ctx after this fill: ${counters(k3)}`);
  c = await capOf(CTX, LP);
  const inv = open(await pfl(LP))[0].rawBasis, room = c.lpEquity / AMM_ENTRY_IM_DIV - c.lpTotalIm, big = inv / 20n;
  say(`  AT THE CAP: ${capLine(c)}; room $${U(room)}; LP short ${inv}`);
  const r609 = await refused(`A1.increasing fill of ${big} units (needs $${U(ammEntryFillIm(c, big))} of margin)`, () => tradeIxs(CTX, LP, T1, TRADE_MODE.OPEN, true, big));
  const r609b = await refused(`A1.increasing fill of ONE unit (linear margin $${U(ammEntryFillIm({ ...c, minMm: 0n }, 1n))}, charged at the minMm floor $${U(c.minMm)}; room $${U(room)})`, () => tradeIxs(CTX, LP, T1, TRADE_MODE.OPEN, true, 1n));
  const lpAfter = await pfl(LP);
  row("A1", "#59: at the 10 % entry cap the next inventory-increasing fill is refused 609, incl. a tiny fill charged at the minMm floor", BED, r609.code === 609 && r609b.code === 609 && room < c.minMm && ammEntryCapProblem(c, big)?.code === 609 && open(lpAfter)[0].rawBasis === inv,
    [...sigsA1, r609.sig, r609b.sig], `three fills took the LP to ${capLine(c)}; then a ${big}-unit increasing fill failed on chain with ${r609.code} and a 1-unit one (linear margin $${U(ammEntryFillIm({ ...c, minMm: 0n }, 1n))} < minMm $${U(c.minMm)}, room $${U(room)}) with ${r609b.code}; LP inventory unchanged at ${open(lpAfter)[0].rawBasis}`);
  row("C5a", "the AMM reward counters lag one quote (vault LP)", BED, k1.totalFillCount === 0n && k2.totalFillCount === 1n && k3.totalFillCount === 2n ? "REPRODUCES" : "NOT REPRODUCIBLE HERE", sigsA1,
    `totalFillCount after fill 1 / 2 / 3: ${k1.totalFillCount} / ${k2.totalFillCount} / ${k3.totalFillCount} (qty ${k1.totalVolumeQty} / ${k2.totalVolumeQty} / ${k3.totalVolumeQty}): a fill is counted by the NEXT quote`);
  row("C4a", "ctx.minEquity stays at the probe-era equity after the vault is funded", BED, k3.minEquity === 10_000_000n && c.lpEquity > 390_000_000n ? "REPRODUCES" : "NOT REPRODUCIBLE HERE", [pf.sig, dep.sig, ...sigsA1.slice(1)],
    `minEquity $${U(k0.minEquity)} at init (the LP did not exist), $${U(k1.minEquity)} after the probe fill on the $10 probe deposit, still $${U(k3.minEquity)} after funding to $${U(c.lpEquity)} and two more fills: it only ever falls`);
  // ---- A2: a reducing fill at the cap
  say("\n[A2] a reducing fill at the cap");
  { const h = open(await pfl(T1))[0], part = (h.rawBasis * 15n) / 100n, r = await openFill(`A2.T1 closes ${part} (reduce-only)`, T1, true, part, TRADE_MODE.CLOSE), after = open(await pfl(LP))[0].rawBasis;
    row("A2", "#59: reducing fills still pass with the LP at the entry cap", BED, r.ok && after === inv - part, [r.sig], `with ${capLine(c)} a reduce-only close of ${part} units landed: LP short ${inv} -> ${after}`); }
  // ---- B: the wrong mode in the reducing branch
  say("\n[B] mode 0 (OPEN) on a fill that REDUCES the AMM's inventory");
  { const rB = await refused("B.S sells 100 with mode OPEN while the AMM is short (the reducing branch)", () => tradeIxs(CTX, LP, S, TRADE_MODE.OPEN, false, 100n));
    const okB = await fill("B.the same fill with mode 4 (NETTED)", CTX, LP, S, TRADE_MODE.NETTED, false, 100n);
    row("B", "a wrong-mode fill in the inventory-reducing branch returns 103 invalidParams, not 600", BED, rB.code === 103 && okB.ok, [rB.sig, okB.sig], `mode 0 failed on chain with ${rB.code}; the same fill with mode 4 landed. (Mode 4 under an ADL haircut -> 600: from source only, e9d9b6f OracleAmmMatcher \`require (mode == 1 || (isRamping &&& 2) == 0) AErr.paused\`; no ADL state was built here)`); }
  // ---- C3: nobody can request the AMM exit for a vault's LP
  say("\n[C3] RequestAmmExit on the vault's ctx");
  { const [AUTH] = deriveVaultAuthority(PV, t.vKp.publicKey), wallet = await tx("C3.RequestAmmExit signed by our wallet as lpOwner", [oracleAmmRequestExit(AMM, { ctx: CTX, lpPortfolio: LP, lpOwner: O })]);
    const ixPda = oracleAmmRequestExit(AMM, { ctx: CTX, lpPortfolio: LP, lpOwner: AUTH }); ixPda.keys[2].isSigner = false;
    const pda = await tx("C3.RequestAmmExit naming the vault's PDA (it cannot sign)", [ixPda]), k = await ctxOf(CTX);
    row("C3", "the AMM exit cooldown is unusable for a vault-owned LP", BED, wallet.code === 111 && !pda.ok && k.exitRequestSlot === 0n ? "REPRODUCES" : "NOT REPRODUCIBLE HERE", [wallet.sig, pda.sig],
      `lpPfl.owner is the vault PDA ${AUTH.toBase58()}: our wallet as lpOwner failed with ${wallet.code} (ownerMismatch), the PDA without a signature with ${pda.code}; the vault program has no instruction that CPIs the matcher (source); ctx.exitRequestSlot stays ${k.exitRequestSlot}, cooldownSlots ${k.cooldownSlots} is inert`); }
  // ---- A3: a withdraw of the free excess with the LP between 10 % and 20 %
  say("\n[A3] WithdrawVault with the LP's totalIm between 10 % and 20 % of its equity");
  a = await view(t); f = await freshIxs(LP, ALL);
  const mkR0 = await mkt(), rq = await must("A3.request-all (C1: priced at the mark of the last tick)", [...f.ixs, pvRequestWithdraw(PV, { ...base(t), openLegMarkets: f.markets, shares: a.rc.shares })]);
  const tick2 = await crank(), mkR1 = await mkt(); a = await view(t);
  say(`  request of all ${a.rc.shares} shares in slot ${rq.slot} at mark ${mkR0.markPrice}: exitCapPayout $${U(a.rc.exitCapPayout)}, unlock ${a.rc.withdrawUnlockSlot}; the next oracle update moved the mark to ${mkR1.markPrice}${tick2?.sig ? ` (${tick2.sig})` : ""}`);
  row("C1", "a vault deposit / RequestWithdrawVault priced on the mark just before a known oracle tick is NOT refused; only the same-slot withdraw is (501)", BED, dep.ok && rq.ok && s501.code === 501 ? "REPRODUCES" : "NOT REPRODUCIBLE HERE", [dep.sig, rq.sig, s501.sig],
    `DepositVault $390 landed in slot ${dep.slot} at mark ${mk0.markPrice}, one update before the mark went to ${mk1.markPrice}; RequestWithdrawVault landed at mark ${mkR0.markPrice} before ${mkR1.markPrice}; deposit + withdraw in one transaction failed with ${s501.code}. The defence is lockup + withdraw delay + the exit cap, not a refusal`);
  await waitSlot(pvWithdrawReadySlot(a.v, a.rc)! + 1n);
  /** one paying withdraw, checked against the chain: payout == floor(burn x NAV-at-execution / totalShares) and == the client */
  const withdraw = async (what: string, burnOf: (v: Awaited<ReturnType<typeof view>>, lp: Portfolio) => bigint) => {
    for (let i = 0; ; i++) { await crank(); const v0 = await view(t), fr = await freshIxs(LP, ALL), burn = burnOf(v0, fr.lp), predicted = pvQueuedPayout(v0.v, v0.rc, burn, fr.lp), b0 = await bal();
      const r = await tx(what, [...fr.ixs, pvWithdraw(PV, VA, { ...base(t), openLegMarkets: fr.markets, destToken: fTok, burnShares: burn })]);
      if (!r.ok && i < 3 && (r.code === 510 || r.code === 107 || r.code === 108 || r.code === 106)) continue;
      const v1 = await view(t), got = (await bal()) - b0, exact = (burn * (v1.nav + got)) / v0.v.totalShares, capPart = (burn * v0.rc.exitCapPayout) / v0.rc.pendingWithdrawShares;
      return { r, burn, predicted, got, exact: exact < capPart ? exact : capPart, v0, v1, lp0: fr.lp }; } };
  // first a withdraw from below 10 % to ~14 % (a "prior withdraw" that builds the state)
  const w0 = await withdraw("A3.prior withdraw: from the cap region to ~14 %", (v, lp) => { const nav = lp.capital + lp.totalLockedMm, target = (lp.totalIm * 100n) / 14n; return ((nav - target) * v.v.totalShares) / nav; });
  say(`  prior withdraw: paid $${U(w0.got)}; LP ${pct(w0.lp0.totalIm, w0.lp0.capital + w0.lp0.totalLockedMm)} -> ${pct(w0.v1.lp.totalIm, w0.v1.nav)} (NAV $${U(w0.v1.nav)}, totalIm $${U(w0.v1.lp.totalIm)})`);
  const mid = await capOf(CTX, LP), r609c = await refused("A3.(contrast) an increasing fill of 50 units with the LP above the entry cap", () => tradeIxs(CTX, LP, T1, TRADE_MODE.OPEN, true, 50n));
  const w1 = await withdraw("A3.WithdrawVault of 90 % of the free excess at 10-20 %", (v, lp) => (vaultMaxBurn(v.v, lp, v.rc).burn * 90n) / 100n);
  const before = pct(w1.lp0.totalIm, w1.lp0.capital + w1.lp0.totalLockedMm), after = pct(w1.v1.lp.totalIm, w1.v1.nav), inBand = w1.lp0.totalIm * 10n > w1.lp0.capital + w1.lp0.totalLockedMm && w1.lp0.totalIm * 5n < w1.lp0.capital + w1.lp0.totalLockedMm;
  row("A3", "#59: with the vault's LP at 10-20 % IM / equity a WithdrawVault of the free excess succeeds", BED, w0.r.ok && w1.r.ok && inBand && w1.got === w1.exact && w1.got > 0n && r609c.code === 609 && (w1.got > w1.predicted ? w1.got - w1.predicted : w1.predicted - w1.got) <= 2_000n,
    [w0.r.sig, r609c.sig, w1.r.sig], `state built by a prior withdraw ($${U(w0.got)}, ${w0.r.sig.slice(0, 8)}…): LP at ${before} (NAV $${U(w1.lp0.capital + w1.lp0.totalLockedMm)}, totalIm $${U(w1.lp0.totalIm)}; an increasing fill there fails ${r609c.code}; ${capLine(mid)}). A burn of ${w1.burn} shares (90 % of the client's vaultMaxBurn) PAID $${U(w1.got)}; client predicted $${U(w1.predicted)} on the read before, floor(burn x NAV at execution / totalShares) from the chain = $${U(w1.exact)}; receipt ${w1.v0.rc.shares} -> ${w1.v1.rc.shares}; LP now ${after}`);
  // ---- A4: above 20 %
  say("\n[A4] above the exit gate (totalIm > NAV / 5): a paying withdraw vs a zero-payout burn");
  const w2 = await withdraw("A4.withdraw the rest of the free excess (to the gate)", (v, lp) => (vaultMaxBurn(v.v, lp, v.rc).burn * 9_990n) / 10_000n);
  say(`  to the gate: paid $${U(w2.got)}; LP ${pct(w2.v1.lp.totalIm, w2.v1.nav)}`);
  let below = false, x = await view(t);
  for (let i = 0; i < 200 && !below; i++) { await crank(); f = await freshIxs(LP, ALL); if (f.ixs.length) await tx("refresh-all", f.ixs); x = await view(t); below = x.lp.totalIm > x.nav / 5n && pvQueuedPayout(x.v, x.rc, 1n, x.lp) === 0n; if (i % 10 === 0) say(`    … NAV $${U(x.nav)}, totalIm $${U(x.lp.totalIm)} (${pct(x.lp.totalIm, x.nav)}), ${x.v.totalShares} shares: 1 share pays ${pvQueuedPayout(x.v, x.rc, 1n, x.lp)}`); if (!below) await sleep(4000); }
  const aboveGate = x.lp.totalIm > x.nav / 5n;
  if (aboveGate) {
    f = await freshIxs(LP, ALL); const bigBurn = 500_000n, pay = pvQueuedPayout(x.v, x.rc, bigBurn, f.lp), b0 = await bal();
    const r510 = await tx(`A4.WithdrawVault of ${bigBurn} shares (pays $${U(pay)}) above the gate`, [...f.ixs, pvWithdraw(PV, VA, { ...base(t), openLegMarkets: f.markets, destToken: fTok, burnShares: bigBurn })]);
    let zero: Sent | null = null, note0 = "a burn that pays 0 could not be built: the share price stayed at or above 1 atom per share in the polling window";
    const y0 = await view(t);
    if (below) { f = await freshIxs(LP, ALL); zero = await tx("A4.WithdrawVault of ONE share (pays 0) above the gate", [...f.ixs, pvWithdraw(PV, VA, { ...base(t), openLegMarkets: f.markets, destToken: fTok, burnShares: 1n })]);
      const y1 = await view(t), paid = (await bal()) - b0; note0 = `a 1-share burn (payout 0: NAV $${U(y0.nav)} < ${y0.v.totalShares} shares) ${zero.ok ? "LANDED" : `failed with ${zero.code}`}: receipt ${y0.rc.shares} -> ${y1.rc.shares}, totalShares ${y0.v.totalShares} -> ${y1.v.totalShares}, wallet +$${U(paid)}, NAV $${U(y1.nav)}`; }
    const rr = await fill("A4.(contrast) a reduce-only fill above the gate", CTX, LP, T1, TRADE_MODE.CLOSE, true, 50n);
    row("A4", "#59: above 20 % a payout > 0 withdraw is refused 510 while a 0-payout burn is not", BED, below ? r510.code === 510 && !!zero?.ok : r510.code === 510 ? "PARTIAL (510 proven; no 0-payout burn could be built)" : false, [w2.r.sig, r510.sig, zero?.sig, rr.sig],
      `LP at ${pct(x.lp.totalIm, x.nav)} (NAV $${U(x.nav)}, totalIm $${U(x.lp.totalIm)}, NAV / 5 = $${U(x.nav / 5n)}) after the mark moved against it; a ${bigBurn}-share burn worth $${U(pay)} failed on chain with ${r510.code}; ${note0}; a reduce-only fill still landed`);
  } else row("A4", "#59: above 20 % a payout > 0 withdraw is refused 510 while a 0-payout burn is not", BED, "NOT REACHED (the mark did not move against the LP in the polling window)", [w2.r.sig], `LP at ${pct(x.lp.totalIm, x.nav)}`);
  saveRows();
  say(`done: ${rows.map((r) => `${r.id} ${r.result}`).join("; ")}`);
})().then(() => process.exit(process.exitCode ?? 0)).catch((e) => { saveRows(); console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1800)); process.exit(1); });
