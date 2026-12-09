/**
 * DEVNET ONLY. In-place upgrade rehearsal of the reward module (live cac0572 build 2adc3842 -> 96d7760 build) on a
 * private mirror. Only reward / generic helpers are imported, so this file does not depend on the insurance ABI.
 *
 *   R9_MANIFEST=<devnet manifest> R9_OUT=<evidence dir> npx tsx scripts/_r9-reward-upgrade-devnet.ts <phase> ...
 *
 *   code                         which ELF the reward module runs (old / new / unknown), code space, deploy slot
 *   fees <sym> <usd>             trade fees into the market's reward pot (bilateral OPEN + CLOSE between two fresh
 *                                portfolios of the funder) until rollover + rewardAccrued >= usd
 *   snap <label>                 raw bytes of EVERY account the module owns + each cfg's 3 token accounts + the markets
 *   diff <a> <b>                 byte diff of two snapshots (field names from RewOff / EpochOff / BidOff)
 *   check                        vault / escrow invariants of every cfg
 *   open <sym> none|healthy|<n>  ONE tx: create EpochState + StartEpoch (+ wrap + create BidReceipt + SubmitBid)
 *   bid <sym> topup|fresh <n>    SubmitBid into the open epoch: top up the first receipt / a fresh receipt
 *   settle <sym>                 wait for endSlot, SettleEpoch (burn path + the client's arithmetic); NO claim
 *   claim <sym> <epochId>        ClaimQuote for every unclaimed receipt of ours in that epoch
 *   switch <sym> <buffer> <elf> <label>
 *                                open + bid, snapshot, `solana program upgrade <buffer> <reward id>`, on-chain hash ==
 *                                <elf>, snapshot, byte diff, then a top-up and a fresh bid into the SAME epoch
 * No secret is printed: RPC keys are masked, keypairs are only loaded.
 */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { NATIVE_MINT, createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction, getAssociatedTokenAddressSync, mintTo } from "@solana/spl-token";
import { spawnSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import {
  assertDevnet, maskSecrets, PORTFOLIO_SIZE, EPOCH_SIZE, BIDDER_SIZE, RewOff, EpochOff, BidOff, TRADE_MODE,
  parseMarket, parsePortfolio, parseRewardCfg, parseEpochState, parseBidReceipt, accountKind, deriveDexVault,
  initPortfolio, depositCollateral, withdrawCollateral, trade, rewardStartEpoch, rewardSubmitBid, rewardSettleEpoch, rewardClaimQuote,
  type VaultAccounts,
} from "../src/lean/index.js";
import { rewardVirtBids, rewardQuotePaid, rewardPayout, rewardNextReserveRate } from "../src/lean/reward-module.js";
import { HOME, U, loadKp, makeConn, sendTx, acct, readManifest, Checks, conservation, programCodeHash, sleep, pythCranker, customCode } from "./_lean-lib.js";

const MANI = process.env.R9_MANIFEST!, OUT = process.env.R9_OUT!;
const OLD_ELF = process.env.R9_OLD_ELF ?? "/home/ubuntu/build-tree/2bb0aa2/percolator-lean/build/reward_module.so";
const NEW_ELF = process.env.R9_NEW_ELF ?? "/home/ubuntu/build-tree/96d7760/percolator-lean/build/reward_module.so";
const SOLANA_CLI = process.env.SOLANA_CLI ?? `${HOME}/.local/agave-latest/bin/solana`;
const [PHASE, A1, A2, A3, A4] = process.argv.slice(2);
const mani = readManifest(MANI);
if (!String(mani.cluster).startsWith("devnet")) throw new Error(`${MANI} is not a devnet manifest`);
const rpcUrl = `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").replace(/\s/g, "")}`;
const KEY = `${HOME}/.config/solana/id.json`;
const conn = makeConn(rpcUrl), funder = loadKp(KEY), O = funder.publicKey;
const P = new PublicKey(mani.percolator), ADP = new PublicKey(mani.oracleAdapter), RM = new PublicKey(mani.rewardModule), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc), VAULT = deriveDexVault(P, DEX)[0];
const say = (l: string) => console.log(maskSecrets(l));
const ck = new Checks();
fs.mkdirSync(OUT, { recursive: true });
const j = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v instanceof PublicKey ? v.toBase58() : v), 1) + "\n";
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
/** R9_ELFS="name=path,name=path" names further builds (e.g. efb6525) */
const ELFS = [{ name: "cac0572 (live)", file: OLD_ELF }, { name: "96d7760 (new)", file: NEW_ELF }, ...(process.env.R9_ELFS ?? "").split(",").filter(Boolean).map((x) => ({ name: x.slice(0, x.indexOf("=")), file: x.slice(x.indexOf("=") + 1) }))].map((e) => { const b = fs.readFileSync(e.file); return { ...e, len: b.length, sha256: sha(b) }; });
const mkOf = (sym: string) => { const e = mani.markets[sym]; if (!e) throw new Error(`no market ${sym}`); return e; };
const cons = async (what: string) => { const c = await conservation(conn, P, DEX); ck.ok(c.ok, `core conservation after ${what}: ${c.line}`); };
const tokAmt = (d: Buffer) => d.readBigUInt64LE(64);
const tokBal = async (k: PublicKey) => tokAmt((await acct(conn, k))!);
const SF = `${OUT}/state.json`;
const readS = (): any => (fs.existsSync(SF) ? JSON.parse(fs.readFileSync(SF, "utf8")) : { BTC: { epochs: [] }, ETH: { epochs: [] } });
const writeS = (s: any) => fs.writeFileSync(SF, j(s));

/** which ELF the module runs */
async function code(): Promise<string> {
  for (const e of ELFS) { const h = await programCodeHash(conn, RM, e.len); if (h && h.sha256 === e.sha256 && h.restZero) return `${e.name} ${e.sha256.slice(0, 8)}`; }
  return "UNKNOWN CODE";
}
async function codeLine() {
  const c = await code(), h = (await programCodeHash(conn, RM, ELFS[0].len))!;
  const pd = await conn.getAccountInfo(new PublicKey((await conn.getAccountInfo(RM))!.data.subarray(4, 36)));
  say(`  reward_module ${RM.toBase58()} runs ${c}; code space ${h.codeLen} B, last deploy slot ${Buffer.from(pd!.data).readBigUInt64LE(4)}, upgrade authority ${h.authority}`);
  return c;
}

// ------------------------------------------------------------------ snapshots
type Snap = { label: string; slot: number; code: string; accounts: Record<string, { role: string; owner: string; lamports: number; data: string; parsed?: unknown }> };
async function snap(label: string, quiet = false): Promise<Snap> {
  const r = await conn.getProgramAccounts(RM, { commitment: "confirmed" });
  const out: Snap = { label, slot: await conn.getSlot("confirmed"), code: await code(), accounts: {} };
  const extra: [string, PublicKey][] = [];
  for (const a of r) {
    const d = Buffer.from(a.account.data), k = accountKind(d);
    let parsed: unknown; let role = k ?? `other(${d.length} B, magic ${d.subarray(0, 4).toString("hex")})`;
    if (k === "rewardCfg") { const c = parseRewardCfg(d); parsed = c; extra.push([`quoteVault of ${a.pubkey.toBase58().slice(0, 8)}`, c.quoteVault], [`targetEscrow of ${a.pubkey.toBase58().slice(0, 8)}`, c.targetEscrow], [`burnSink of ${a.pubkey.toBase58().slice(0, 8)}`, c.burnSinkTok], [`market of ${a.pubkey.toBase58().slice(0, 8)}`, c.market]); }
    else if (k === "epochState") parsed = parseEpochState(d);
    else if (k === "bidReceipt") parsed = parseBidReceipt(d);
    out.accounts[a.pubkey.toBase58()] = { role, owner: a.account.owner.toBase58(), lamports: a.account.lamports, data: d.toString("base64"), parsed };
  }
  const infos = await conn.getMultipleAccountsInfo(extra.map((e) => e[1]), "confirmed");
  extra.forEach(([role, k], i) => { const a = infos[i]!; const d = Buffer.from(a.data); out.accounts[k.toBase58()] = { role, owner: a.owner.toBase58(), lamports: a.lamports, data: d.toString("base64"), parsed: role.startsWith("market") ? { rewardAccrued: parseMarket(d).rewardAccrued } : { amount: tokAmt(d) } }; });
  fs.writeFileSync(`${OUT}/snap-${label}.json`, j(out));
  const kinds: Record<string, number> = {}; for (const a of Object.values(out.accounts)) { const t = a.role.replace(/ of .*/, ""); kinds[t] = (kinds[t] ?? 0) + 1; }
  if (!quiet) say(`  snapshot ${label} @slot ${out.slot} under ${out.code}: ${Object.keys(out.accounts).length} accounts ${JSON.stringify(kinds)} -> snap-${label}.json`);
  return out;
}
const fieldOf = (role: string, off: number): string => {
  const T = role === "rewardCfg" ? RewOff : role === "epochState" ? EpochOff : role === "bidReceipt" ? BidOff : null;
  if (!T) return role.startsWith("market") ? `market@${off}` : off >= 64 && off < 72 ? "token amount" : `@${off}`;
  let best = "?", bo = -1; for (const [n, o] of Object.entries(T)) if (o <= off && o > bo) { best = n; bo = o; }
  return best;
};
function diff(a: Snap, b: Snap, expectIdentical: boolean): number {
  let changed = 0; const keys = new Set([...Object.keys(a.accounts), ...Object.keys(b.accounts)]);
  for (const k of keys) {
    const x = a.accounts[k], y = b.accounts[k];
    if (!x || !y) { changed++; say(`    ${k} (${(x ?? y).role}): ${x ? "GONE" : "NEW"} in ${b.label}`); continue; }
    const dx = Buffer.from(x.data, "base64"), dy = Buffer.from(y.data, "base64");
    if (x.owner === y.owner && x.lamports === y.lamports && dx.equals(dy)) continue;
    changed++;
    const fields = new Set<string>(); for (let i = 0; i < Math.max(dx.length, dy.length); i++) if (dx[i] !== dy[i]) fields.add(fieldOf(x.role, i));
    say(`    ${k} (${x.role}): ${x.owner !== y.owner ? `owner ${x.owner} -> ${y.owner}; ` : ""}${dx.length !== dy.length ? `size ${dx.length} -> ${dy.length}; ` : ""}${x.lamports !== y.lamports ? `lamports ${x.lamports} -> ${y.lamports}; ` : ""}fields changed: ${[...fields].join(", ") || "none"}`);
  }
  const line = `${a.label} (slot ${a.slot}, ${a.code}) vs ${b.label} (slot ${b.slot}, ${b.code}): ${keys.size} accounts, ${changed} differ`;
  if (expectIdentical) ck.ok(changed === 0, `BYTE-IDENTICAL across the program switch (data, lamports, owner of every reward-module account, token account and market): ${line}`);
  else say(`  diff ${line}`);
  return changed;
}

/** vault == activeQuote + rollover + pendingClaims; escrow == totalBids of the open epoch (0 when none) */
async function check(what: string) {
  for (const [sym, e] of Object.entries<any>(mani.markets)) {
    const c = parseRewardCfg((await acct(conn, new PublicKey(e.rewardCfg)))!), m = parseMarket((await acct(conn, c.market))!);
    const qv = await tokBal(c.quoteVault), esc = await tokBal(c.targetEscrow), sink = await tokBal(c.burnSinkTok);
    const open = c.activeQuote > 0n && c.activeEpochAcc ? parseEpochState((await acct(conn, c.activeEpochAcc))!) : null;
    const want = c.activeQuote + c.rolloverQuote + c.pendingClaims;
    ck.ok(qv === want && esc === (open?.totalBids ?? 0n) && sink === c.totalTargetBurned,
      `${sym} ${what}: quote vault $${U(qv)} == active $${U(c.activeQuote)} + rollover $${U(c.rolloverQuote)} + pendingClaims $${U(c.pendingClaims)}; escrow ${esc} == open bids ${open?.totalBids ?? 0n}; dead sink ${sink} == totalTargetBurned ${c.totalTargetBurned}; rate ${c.reserveRateE6}, epoch #${c.activeEpochId}${open ? ` OPEN until slot ${open.endSlot}` : " closed"}, market rewardAccrued $${U(m.rewardAccrued)}`);
  }
}

// ------------------------------------------------------------------ fees
async function fees(sym: string, targetUsd: number) {
  const e = mkOf(sym), mk = new PublicKey(e.market), cfgK = new PublicKey(e.rewardCfg), V: VaultAccounts = { dex: DEX, mint: MINT, vault: VAULT }, fTok = getAssociatedTokenAddressSync(MINT, O);
  const target = BigInt(Math.round(targetUsd * 1e6)), pot = async () => parseRewardCfg((await acct(conn, cfgK))!).rolloverQuote + parseMarket((await acct(conn, mk))!).rewardAccrued;
  const p0 = await pot(); if (p0 >= target) { say(`  ${sym}: pot $${U(p0)} already >= $${U(target)}`); return; }
  const pe = mani.pythOracle.markets[sym];
  // R9_NO_CRANK=1: production keepers are cranking this mirror (a second cranker would only add same-slot races)
  if (process.env.R9_NO_CRANK !== "1") await pythCranker(conn, funder, { adapter: ADP, adapterCfg: new PublicKey(e.adapterCfg), percolator: P, market: mk, feedId: pe.feedId, symbol: sym, shardId: mani.pythOracle.shardId, treasuryId: mani.pythOracle.treasuryId, seedTag: "r9r", log: () => undefined }).crank().then((r) => say(`  ${sym}: Pyth crank ${r.sig ?? "(fresh)"} mark ${r.market.markPrice}`)).catch((err) => say(`  ${sym}: Pyth crank failed (${maskSecrets(String(err?.message ?? err)).slice(0, 120)}); trading at the stored mark`));
  const dep = 1_500_000_000n;
  if ((await tokBal(fTok)) < 2n * dep) await mintTo(conn, funder, MINT, fTok, funder, 4n * dep);
  const rent = await conn.getMinimumBalanceForRentExemption(PORTFOLIO_SIZE), L = Keypair.generate(), S = Keypair.generate(), sigs: string[] = [];
  for (const kp of [L, S]) sigs.push(await sendTx(conn, funder, [SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: rent, space: PORTFOLIO_SIZE, programId: P }), initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: O }), depositCollateral(P, V, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount: dep })], [kp], 400_000));
  const m0 = parseMarket((await acct(conn, mk))!), qty = (5_000_000_000n * 1_000_000n) / m0.markPrice;
  let rounds = 0;
  for (; rounds < 12 && (await pot()) < target; rounds++) {
    const b = await pot();
    const t = (mode: number) => trade(P, { dex: DEX, market: mk, longPortfolio: L.publicKey, longOwner: O, shortPortfolio: S.publicKey, shortOwner: O, mode, qty });
    sigs.push(await sendTx(conn, funder, [t(TRADE_MODE.OPEN)], [], 600_000));
    sigs.push(await sendTx(conn, funder, [t(TRADE_MODE.CLOSE)], [], 600_000));
    say(`  ${sym}: round ${rounds + 1}: OPEN + CLOSE of ${qty} units (~$5,000) -> pot $${U(b)} -> $${U(await pot())}`);
  }
  let back = 0n;
  for (const kp of [L, S]) { const pf = parsePortfolio((await acct(conn, kp.publicKey))!); if (pf.capital > 0n) { sigs.push(await sendTx(conn, funder, [withdrawCollateral(P, V, { portfolio: kp.publicKey, owner: O, destToken: fTok, amount: pf.capital })], [], 400_000)); back += pf.capital; } }
  const p1 = await pot();
  ck.ok(p1 >= target, `${sym}: reward pot $${U(p0)} -> $${U(p1)} from trade fees (${rounds} OPEN + CLOSE rounds, tradeFee ${m0.tradeFeeBps} bps); $${U(2n * dep)} deposited, $${U(back)} withdrawn; ${sigs.length} transactions, last ${sigs[sigs.length - 1]}`);
  await cons(`${sym} fee trades`);
}

// ------------------------------------------------------------------ epochs
const wrapIxs = (ata: PublicKey, amount: bigint) => [createAssociatedTokenAccountIdempotentInstruction(O, ata, O, NATIVE_MINT), SystemProgram.transfer({ fromPubkey: O, toPubkey: ata, lamports: Number(amount) }), createSyncNativeInstruction(ata)];

async function open(sym: string, mode: string) {
  const cd = await code(), e = mkOf(sym), cfgK = new PublicKey(e.rewardCfg), mk = new PublicKey(e.market);
  const c = parseRewardCfg((await acct(conn, cfgK))!), m = parseMarket((await acct(conn, mk))!), pot = c.rolloverQuote + m.rewardAccrued;
  if (c.activeQuote > 0n) throw new Error(`${sym}: an epoch is open`);
  if (pot < c.minBatchQuote) throw new Error(`${sym}: pot $${U(pot)} < minBatch $${U(c.minBatchQuote)}`);
  const predicted = rewardVirtBids(pot, c.reserveRateE6);
  const amount = mode === "none" ? 0n : mode === "healthy" ? (predicted > 10_000n ? predicted : 10_000n) : BigInt(mode);
  const ep = Keypair.generate(), rc = Keypair.generate(), ata = getAssociatedTokenAddressSync(NATIVE_MINT, O);
  const ixs: TransactionInstruction[] = [
    SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: ep.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(EPOCH_SIZE), space: EPOCH_SIZE, programId: RM }),
    rewardStartEpoch(RM, { cfg: cfgK, epochAcc: ep.publicKey, dex: DEX, market: mk, quoteMint: c.quoteMint, dexVault: VAULT, quoteVault: c.quoteVault, percolator: P }),
  ];
  if (amount > 0n) ixs.push(...wrapIxs(ata, amount),
    SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rc.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(BIDDER_SIZE), space: BIDDER_SIZE, programId: RM }),
    rewardSubmitBid(RM, { cfg: cfgK, epochAcc: ep.publicKey, bidReceipt: rc.publicKey, bidder: O, bidderTargetTok: ata, targetEscrow: c.targetEscrow, targetMint: c.targetMint, amount }));
  const sig = await sendTx(conn, funder, ixs, amount > 0n ? [ep, rc] : [ep], 600_000);
  const es = parseEpochState((await acct(conn, ep.publicKey))!), c1 = parseRewardCfg((await acct(conn, cfgK))!), m1 = parseMarket((await acct(conn, mk))!);
  ck.ok(es.quotePot >= pot && es.virtBids === rewardVirtBids(es.quotePot, c.reserveRateE6) && es.epochId === c.activeEpochId + 1n, `${sym} StartEpoch #${es.epochId} under ${cd}: pot $${U(es.quotePot)} = rollover $${U(c.rolloverQuote)} + pulled $${U(es.quotePot - c.rolloverQuote)} (read before: $${U(pot)}), virtBids ${es.virtBids} == ceil(Q * ${c.reserveRateE6} / 1e6) (client), slots ${es.startSlot}..${es.endSlot} [${sig}]`);
  ck.ok(c1.activeQuote === es.quotePot && c1.rolloverQuote === 0n && c1.activeEpochAcc?.equals(ep.publicKey) === true && m1.rewardAccrued < c.minBatchQuote, `${sym}: cfg.activeQuote $${U(c1.activeQuote)}, rollover $${U(c1.rolloverQuote)} (0: the pot is under the cap), activeEpochAcc = the new epoch; market.rewardAccrued pulled by core op 21 (now ${m1.rewardAccrued})`);
  if (amount > 0n) { const b = parseBidReceipt((await acct(conn, rc.publicKey))!); ck.ok(es.totalBids === amount && b.amount === amount, `${sym} SubmitBid in the same transaction under ${cd}: ${amount} wSOL atoms, totalBids ${es.totalBids}, receipt ${rc.publicKey.toBase58()}`); }
  else ck.ok(es.totalBids === 0n, `${sym}: no bid (this epoch is meant to roll its whole pot over)`);
  const s = readS(); s[sym].epochs.push({ epoch: ep.publicKey.toBase58(), epochId: es.epochId, startedUnder: cd, startSig: sig, quotePot: es.quotePot, virtBids: es.virtBids, rateAtStart: c.reserveRateE6, startSlot: es.startSlot, endSlot: es.endSlot, receipts: amount > 0n ? [{ receipt: rc.publicKey.toBase58(), amount, bids: [{ under: cd, sig, amount }] }] : [] }); writeS(s);
  await check(`after StartEpoch #${es.epochId}`);
}

/** SubmitBid into the open epoch; retried on non-program errors (a just-upgraded program is not invocable in its
 *  deployment slot) until the epoch's end slot. */
async function bid(sym: string, kind: string, amountS: string) {
  const e = mkOf(sym), cfgK = new PublicKey(e.rewardCfg), s = readS(), cur = s[sym].epochs[s[sym].epochs.length - 1], ep = new PublicKey(cur.epoch), amount = BigInt(amountS);
  const c = parseRewardCfg((await acct(conn, cfgK))!), ata = getAssociatedTokenAddressSync(NATIVE_MINT, O), es0 = parseEpochState((await acct(conn, ep))!);
  const fresh = kind === "fresh", rc = fresh ? Keypair.generate() : null, rcK = fresh ? rc!.publicKey : new PublicKey(cur.receipts[0].receipt);
  const before = fresh ? 0n : parseBidReceipt((await acct(conn, rcK))!).amount, rawBefore = fresh ? null : (await acct(conn, rcK))!;
  const ixs: TransactionInstruction[] = [...wrapIxs(ata, amount)];
  if (fresh) ixs.push(SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: rcK, lamports: await conn.getMinimumBalanceForRentExemption(BIDDER_SIZE), space: BIDDER_SIZE, programId: RM }));
  ixs.push(rewardSubmitBid(RM, { cfg: cfgK, epochAcc: ep, bidReceipt: rcK, bidder: O, bidderTargetTok: ata, targetEscrow: c.targetEscrow, targetMint: c.targetMint, amount, receiptSigns: fresh }));
  let sig = "", tries = 0;
  for (;;) {
    tries++;
    try { sig = await sendTx(conn, funder, ixs, fresh ? [rc!] : [], 400_000); break; }
    catch (err) {
      const slot = BigInt(await conn.getSlot("confirmed")), cc = customCode(err);
      say(`    bid attempt ${tries} at slot ${slot} failed: ${cc !== null ? `custom ${cc}` : maskSecrets(String((err as Error).message)).replace(/\s+/g, " ").slice(0, 200)}`);
      if (cc !== null || slot >= BigInt(cur.endSlot)) throw err;
      await sleep(400);
    }
  }
  const cd = await code(), es = parseEpochState((await acct(conn, ep))!), b = parseBidReceipt((await acct(conn, rcK))!), tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  ck.ok(es.totalBids === es0.totalBids + amount && b.amount === before + amount && b.epochAcc.equals(ep) && b.epochId === es.epochId, `${sym} SubmitBid (${fresh ? "FRESH receipt" : `TOP-UP of receipt ${rcK.toBase58().slice(0, 8)}… created under ${cur.receipts[0].bids[0].under}`}) into epoch #${es.epochId} (started under ${cur.startedUnder}) under ${cd}: +${amount} wSOL atoms at slot ${tx?.slot} (epoch ${es.startSlot}..${es.endSlot}), receipt ${before} -> ${b.amount}, totalBids ${es0.totalBids} -> ${es.totalBids}, ${tries} attempt(s) [${sig}]`);
  if (rawBefore) { const now = (await acct(conn, rcK))!; ck.ok(now.subarray(0, BidOff.amount).equals(rawBefore.subarray(0, BidOff.amount)), `${sym}: the topped-up receipt's bytes 0..${BidOff.amount} (magic, cfg, epochAcc, bidder, epochId) are untouched; only amount@${BidOff.amount} moved`); }
  if (fresh) cur.receipts.push({ receipt: rcK.toBase58(), amount, bids: [{ under: cd, sig, amount }] });
  else { cur.receipts[0].amount = b.amount; cur.receipts[0].bids.push({ under: cd, sig, amount }); }
  writeS(s);
}

async function settle(sym: string) {
  const cd = await code(), e = mkOf(sym), cfgK = new PublicKey(e.rewardCfg), s = readS(), cur = s[sym].epochs[s[sym].epochs.length - 1];
  if (!cur || cur.settleSig) throw new Error(`${sym}: no open epoch of ours on file`);
  const ep = new PublicKey(cur.epoch);
  let es = parseEpochState((await acct(conn, ep))!);
  for (;;) { const sl = BigInt(await conn.getSlot("confirmed")); if (sl > es.endSlot) break; await sleep(Math.min(20_000, Number(es.endSlot - sl + 2n) * 400)); }
  const c = parseRewardCfg((await acct(conn, cfgK))!);
  const esc0 = await tokBal(c.targetEscrow), sink0 = await tokBal(c.burnSinkTok);
  const sigS = await sendTx(conn, funder, [rewardSettleEpoch(RM, { cfg: cfgK, epochAcc: ep, targetEscrow: c.targetEscrow, targetMint: c.targetMint, burnSink: c.burnSinkTok, burnMode: c.burnMode as 0 | 1 })], [], 400_000);
  es = parseEpochState((await acct(conn, ep))!);
  const c1 = parseRewardCfg((await acct(conn, cfgK))!), esc1 = await tokBal(c.targetEscrow), sink1 = await tokBal(c.burnSinkTok);
  ck.ok(esc0 - esc1 === es.totalBids && sink1 - sink0 === es.totalBids && c1.totalTargetBurned === c.totalTargetBurned + es.totalBids, `${sym} burn path (burnMode ${c.burnMode}, wSOL) under ${cd}: escrow ${esc0} -> ${esc1}, dead sink +${sink1 - sink0} wSOL atoms == totalBids ${es.totalBids}; cfg.totalTargetBurned ${c.totalTargetBurned} -> ${c1.totalTargetBurned}`);
  const paid = rewardQuotePaid(es.quotePot, es.totalBids, es.virtBids), next = rewardNextReserveRate(c.reserveRateE6, es.quotePot, es.totalBids, es.virtBids);
  ck.ok(es.settled && es.quotePaid === paid && c1.activeQuote === 0n && c1.rolloverQuote === c.rolloverQuote + es.quotePot - paid && c1.pendingClaims === c.pendingClaims + paid && c1.totalQuoteSpent === c.totalQuoteSpent + paid,
    `${sym} SettleEpoch #${es.epochId} under ${cd} (started under ${cur.startedUnder}; bids under ${cur.receipts.flatMap((r: any) => r.bids.map((b: any) => b.under)).join(" | ") || "none"}): quotePaid $${U(es.quotePaid)} == floor(Q*B/(B+Bvirt)) (client) of the $${U(es.quotePot)} pot, rollover $${U(c.rolloverQuote)} -> $${U(c1.rolloverQuote)}${es.totalBids === 0n ? " (EMPTY epoch: the whole pot rolled over)" : ""}, pendingClaims $${U(c.pendingClaims)} -> $${U(c1.pendingClaims)} [${sigS}]`);
  ck.ok(c1.reserveRateE6 === next, `${sym}: reserve rate ${c.reserveRateE6} -> ${c1.reserveRateE6} (client's rewardNextReserveRate: ${next})`);
  cur.settledUnder = cd; cur.settleSig = sigS; cur.quotePaid = es.quotePaid; cur.totalBids = es.totalBids; cur.rateAfter = c1.reserveRateE6; writeS(s);
  await check(`after SettleEpoch #${es.epochId}`);
}

async function claim(sym: string, epochId: string) {
  const cd = await code(), e = mkOf(sym), cfgK = new PublicKey(e.rewardCfg), s = readS(), cur = s[sym].epochs.find((x: any) => String(x.epochId) === epochId);
  if (!cur) throw new Error(`${sym}: no epoch #${epochId} on file`);
  const ep = new PublicKey(cur.epoch), fTok = getAssociatedTokenAddressSync(MINT, O);
  for (const r of cur.receipts) {
    if (r.claimSig) continue;
    const rc = new PublicKey(r.receipt), c = parseRewardCfg((await acct(conn, cfgK))!), es = parseEpochState((await acct(conn, ep))!), b0 = parseBidReceipt((await acct(conn, rc))!);
    const t0 = await tokBal(fTok), pay = rewardPayout(es.quotePot, b0.amount, es.totalBids, es.virtBids), lam0 = (await conn.getAccountInfo(rc))!.lamports;
    const sig = await sendTx(conn, funder, [rewardClaimQuote(RM, { cfg: cfgK, epochAcc: ep, bidReceipt: rc, bidder: O, quoteVault: c.quoteVault, bidderQuoteTok: fTok, quoteMint: c.quoteMint })], [], 400_000);
    const t1 = await tokBal(fTok), c1 = parseRewardCfg((await acct(conn, cfgK))!), es1 = parseEpochState((await acct(conn, ep))!), gone = await conn.getAccountInfo(rc);
    ck.ok(t1 - t0 === pay && c1.pendingClaims === c.pendingClaims - pay && es1.claimedQuote === es.claimedQuote + pay && (gone === null || gone.lamports === 0),
      `${sym} ClaimQuote under ${cd} for epoch #${es.epochId} (started under ${cur.startedUnder}, settled under ${cur.settledUnder}; receipt ${rc.toBase58().slice(0, 8)}… bid under ${r.bids.map((x: any) => x.under).join(" + ")}): paid $${U(t1 - t0)} == floor(Q*b/(B+Bvirt)) (client $${U(pay)}), pendingClaims $${U(c.pendingClaims)} -> $${U(c1.pendingClaims)}, epoch.claimedQuote $${U(es1.claimedQuote)} of quotePaid $${U(es1.quotePaid)}, receipt closed (rent ${lam0} lamports back) [${sig}]`);
    r.claimSig = sig; r.claimedUnder = cd; r.paid = t1 - t0; writeS(s);
  }
  await check(`after ClaimQuote #${epochId}`);
}

/** the mid-flight program switch */
async function sw(sym: string, buffer: string, elf: string, label: string) {
  const want = fs.readFileSync(elf), wantSha = sha(want);
  await codeLine();
  await open(sym, "healthy");
  const s = readS(), cur = s[sym].epochs[s[sym].epochs.length - 1];
  const before = await snap(`${label}-before`);
  const args = ["program", "upgrade", buffer, RM.toBase58(), "--upgrade-authority", KEY, "-u", rpcUrl, "-k", KEY, "--commitment", "confirmed"];
  say(`  $ solana ${args.join(" ").replace(HOME, "~").replace(HOME, "~")}`);
  const t0 = Date.now(), r = spawnSync(SOLANA_CLI, args, { encoding: "utf8", maxBuffer: 1 << 24 });
  for (const l of `${r.stdout ?? ""}\n${r.stderr ?? ""}`.split("\n").filter((x) => x.trim())) say(`    ${l}`);
  say(`    (exit ${r.status}, ${Date.now() - t0} ms)`);
  if (r.status !== 0) throw new Error("program upgrade failed");
  let h = await programCodeHash(conn, RM, want.length);
  for (let i = 0; i < 20 && h?.sha256 !== wantSha; i++) { await sleep(300); h = await programCodeHash(conn, RM, want.length); }
  const pd = await conn.getAccountInfo(new PublicKey((await conn.getAccountInfo(RM))!.data.subarray(4, 36))), deploySlot = Buffer.from(pd!.data).readBigUInt64LE(4);
  ck.ok(h!.sha256 === wantSha && h!.restZero && h!.authority === O.toBase58(), `reward_module ${RM.toBase58()} upgraded IN PLACE at slot ${deploySlot} (epoch #${cur.epochId} of ${sym} open: slots ${cur.startSlot}..${cur.endSlot}): on-chain sha256 ${h!.sha256} == ${elf.replace(/^.*build-tree\//, "")} (${want.length} B), the rest of the ${h!.codeLen} B code space is zero, upgrade authority unchanged`);
  const after = await snap(`${label}-after`);
  diff(before, after, true);
  cur.switch = { label, buffer, deploySlot, to: await code() }; writeS(s);
  await bid(sym, "topup", String(BigInt(cur.receipts[0].amount) / 2n));
  await bid(sym, "fresh", String(BigInt(cur.receipts[0].bids[0].amount) / 4n)).catch((err) => say(`  NOTE ${sym}: the FRESH-receipt bid missed the epoch (${customCode(err) ?? maskSecrets(String(err.message)).slice(0, 100)}); the top-up above is the required post-switch bid`));
  await check(`after the post-switch bids`);
}

(async () => {
  await assertDevnet(conn);
  say(`[${[PHASE, A1, A2, A3, A4].filter(Boolean).join(" ")}] ${new Date().toISOString()} mirror ${MANI.replace(/^.*lean-devnet/, "lean-devnet")}`);
  if (PHASE === "code") await codeLine();
  else if (PHASE === "fees") await fees(A1!, Number(A2 ?? "2"));
  else if (PHASE === "snap") { await codeLine(); await snap(A1!); }
  else if (PHASE === "diff") { const x = JSON.parse(fs.readFileSync(`${OUT}/snap-${A1}.json`, "utf8")), y = JSON.parse(fs.readFileSync(`${OUT}/snap-${A2}.json`, "utf8")); diff(x, y, A3 === "identical"); }
  else if (PHASE === "check") { await codeLine(); await check("check"); await cons("check"); }
  else if (PHASE === "open") { await codeLine(); await open(A1!, A2 ?? "healthy"); }
  else if (PHASE === "bid") await bid(A1!, A2!, A3!);
  else if (PHASE === "settle") await settle(A1!);
  else if (PHASE === "claim") await claim(A1!, A2!);
  else if (PHASE === "switch") await sw(A1!, A2!, A3!, A4!);
  else throw new Error("phase: code | fees | snap | diff | check | open | bid | settle | claim | switch");
  say(`  => ${ck.pass} ok, ${ck.fails.length} failed`);
  if (ck.fails.length) process.exit(1);
})().catch((e) => { console.error(maskSecrets(String(e?.stack ?? e))); process.exit(1); });
