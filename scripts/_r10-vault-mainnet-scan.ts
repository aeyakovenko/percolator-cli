/** READ ONLY (no keypair is loaded, nothing is sent). The gate before oracle_amm_matcher (and percolator_vault) are
 *  upgraded IN PLACE to 9db4c10 (round 10). The ctx layout changes (1,792 -> 1,856 B): the 9db4c10 matcher rejects every
 *  quote on a 1,792 B ctx with InvalidAccountData — also reduce-only ones — so inventory an LP still holds against
 *  such a ctx can never be reduced again (and 5 x its initial margin stays pinned in the LP's vault). Vault (296 B)
 *  and receipt (152 B) layouts do NOT change: deposits / withdrawals of an existing vault keep working under the
 *  9db4c10 vault program; only its ctx is dead. The legacy sizes are local constants here on purpose: src/lean
 *  speaks 9db4c10 and its discovery filters do not match a 1,792 B ctx.
 *  Usage: npx tsx scripts/_r10-vault-mainnet-scan.ts <manifest.json>      (exit 1 while the upgrade is NOT safe) */
import * as fs from "fs";
import { PublicKey, type GetProgramAccountsFilter } from "@solana/web3.js";
import { maskSecrets, parsePortfolio, PORTFOLIO_SIZE, PflOff, SIDE } from "../src/lean/index.js";
import { makeConn, readManifest, U } from "./_lean-lib.js";

const mani = readManifest(process.argv[2]), DEVNET = String(mani.cluster).startsWith("devnet");
const conn = makeConn(`https://${DEVNET ? "devnet" : "mainnet"}.helius-rpc.com/?api-key=${fs.readFileSync(`${process.env.HOME}/.helius`, "utf8").trim()}`);
const say = (l: string) => console.log(maskSecrets(l));
const P = new PublicKey(mani.percolator), PV = new PublicKey(mani.percolatorVault), AMM = new PublicKey(mani.oracleAmmMatcher), DEX = new PublicKey(mani.dex);
const OLD = { vault: 264, receipt: 88, ctx: 1792 }, NEW = { vault: 296, receipt: 152, ctx: 1856 };
const MAGIC = { PVLT: 0x544c5650, PVLR: 0x524c5650, MRET: 0x5445524d, DEAD: 0x44414544 };
const NEW_ELF: Record<string, number> = { percolator_vault: 40952, oracle_amm_matcher: 30856, insurance_module: 22800, reward_module: 27560, percolator: 92696, oracle_adapter: 23904 };
const magicName = (m: number) => Object.entries(MAGIC).find(([, v]) => v === m)?.[0] ?? (m === 0 ? "ZERO" : `0x${m.toString(16)}`);
const pk = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32)).toBase58();
const memcmp = (offset: number, k: PublicKey): GetProgramAccountsFilter => ({ memcmp: { offset, bytes: k.toBase58() } });
let blockers = 0;
const block = (l: string) => { blockers++; say(`  BLOCKER ${l}`); };

(async () => {
  const slot = BigInt(await conn.getSlot("confirmed"));
  say(`[${DEVNET ? "devnet" : "MAINNET, read only"}] slot ${slot}; vault program ${PV.toBase58()}, matcher program ${AMM.toBase58()}, percolator ${P.toBase58()}, dex ${DEX.toBase58()}`);
  const ours = { vault: mani.ammVault.vault.state as string, receipt: mani.ammVault.vault.receipt as string, lp: mani.ammVault.vault.portfolio as string, ctx: mani.ammVault.ctx as string };
  // ---- 1. everything the vault program owns, whatever its size (no filter at all: nothing can hide behind one)
  const va = await conn.getProgramAccounts(PV, { commitment: "confirmed" });
  say(`percolator_vault owns ${va.length} account(s):`);
  for (const { pubkey, account } of [...va].sort((a, b) => a.account.data.length - b.account.data.length)) {
    const d = Buffer.from(account.data), m = d.length >= 4 ? d.readUInt32LE(0) : -1, k = pubkey.toBase58();
    if (m === MAGIC.PVLT && (d.length === OLD.vault || d.length === NEW.vault)) {
      const lp = pk(d, 72), ts = d.readBigUInt64LE(152), lpAcc = await conn.getAccountInfo(new PublicKey(lp), "confirmed"), f = lpAcc ? parsePortfolio(Buffer.from(lpAcc.data)) : null;
      const nav = f ? f.capital + f.totalLockedMm : 0n, legs = f ? f.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n) : [];
      say(`  vault ${k} (${d.length} B${k === ours.vault ? ", OURS" : ", NOT in the manifest"}): totalShares ${ts}, lockup ${d.readBigUInt64LE(136)}, portfolio ${lp} NAV $${U(nav)}, totalIm $${U(f ? f.totalIm : 0n)} (entry cap NAV / 10 = $${U(nav / 10n)}; exit gate NAV / 5 = $${U(nav / 5n)}), legs [${legs.map((l) => `${l.sideName} ${l.rawBasis} m${l.marketId}`).join(", ") || "flat"}], pending gains $${U(f ? f.legs.reduce((a, l) => a + l.posPnl, 0n) : 0n)}`);
      if (d.length === OLD.vault && ts > 1000n) block(`vault ${k}: ${ts - 1000n} shares above the 1,000 dead ones are still out (NAV $${U(nav)}): they could not be withdrawn under 9db4c10`);
      if (d.length === OLD.vault && legs.length) block(`vault ${k}: its portfolio still holds inventory`);
    } else if (m === MAGIC.PVLR && (d.length === OLD.receipt || d.length === NEW.receipt)) {
      const sh = d.readBigUInt64LE(72), owner = pk(d, 40), vault = pk(d, 8);
      say(`  receipt ${k} (${d.length} B${k === ours.receipt ? ", OURS" : ""}): vault ${vault}, owner ${owner}${owner === (mani.funder ?? mani.upgradeAuthority) ? " (the funder)" : " (THIRD PARTY)"}, shares ${sh}, lastDepositSlot ${d.readBigUInt64LE(80)}`);
      if (d.length === OLD.receipt) block(`${d.length} B receipt ${k} of ${owner} holds ${sh} shares: frozen by the upgrade`);
    } else say(`  ${k}: ${d.length} B, magic ${magicName(m)}, ${account.lamports} lamports${m === MAGIC.DEAD ? " (a closed receipt: nothing in it)" : m === 0 ? " (never initialised)" : "  <-- UNKNOWN KIND"}`);
  }
  // ---- 2. everything the matcher program owns
  const ma = await conn.getProgramAccounts(AMM, { commitment: "confirmed", dataSlice: { offset: 0, length: 144 } });
  say(`oracle_amm_matcher owns ${ma.length} account(s):`);
  const allPfl = await conn.getProgramAccounts(P, { commitment: "confirmed", filters: [{ dataSize: PORTFOLIO_SIZE }, memcmp(PflOff.dex, DEX)] });
  const pfls = allPfl.map(({ pubkey, account }) => ({ key: pubkey.toBase58(), f: parsePortfolio(Buffer.from(account.data)) }));
  for (const { pubkey, account } of ma) {
    const full = await conn.getAccountInfo(pubkey, "confirmed"), size = full!.data.length, d = Buffer.from(account.data), m = d.readUInt32LE(0), k = pubkey.toBase58();
    if (m !== MAGIC.MRET) { say(`  ${k}: ${size} B, magic ${magicName(m)}  <-- not a ctx`); continue; }
    const lp = pk(d, 80), bound = pfls.filter((p) => p.f.matcherCtx.toBase58() === k), lpP = pfls.find((p) => p.key === lp);
    const legs = lpP ? lpP.f.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n) : [];
    say(`  ctx ${k} (${size} B${k === ours.ctx ? ", OURS" : ", NOT in the manifest"}): pinned LP ${lp}${lpP ? ` (equity $${U(lpP.f.capital + lpP.f.totalLockedMm)}, legs [${legs.map((l) => `${l.sideName} ${l.rawBasis} m${l.marketId}`).join(", ") || "flat"}])` : " (not a portfolio of this dex)"}; portfolios whose matcherCtx is this ctx: [${bound.map((p) => p.key).join(", ") || "none"}]`);
    if (!lpP && lp !== PublicKey.default.toBase58()) say(`  WARNING ctx ${k}: its pinned LP ${lp} is not a portfolio of this dex (another dex, or not created yet): look at it by hand`);
    if (size === OLD.ctx && legs.length) block(`ctx ${k}: its LP ${lp} still holds inventory — under 9db4c10 no fill against it can ever reduce it`);
    if (size === OLD.ctx && lpP && lpP.f.capital + lpP.f.totalLockedMm > 10_000n && bound.length) say(`  NOTE ctx ${k}: the LP still has $${U(lpP.f.capital + lpP.f.totalLockedMm)} and stays bound to a ctx that will never quote again`);
  }
  // ---- 3. who still holds a position on this dex (the LP's inventory is the mirror of these)
  say(`portfolios of the dex with an open leg (${pfls.length} portfolios in all):`);
  for (const p of pfls) { const legs = p.f.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n); if (legs.length) say(`  ${p.key} owner ${p.f.owner.toBase58()}${p.key === ours.lp ? " (the vault's LP)" : ""}: [${legs.map((l) => `${l.sideName} ${l.rawBasis} m${l.marketId}`).join(", ")}], capital $${U(p.f.capital)}, matcherCtx ${p.f.matcherCtx.equals(PublicKey.default) ? "-" : p.f.matcherCtx.toBase58()}`); }
  // ---- 4. the code space of every program vs the 9db4c10 ELF, and what ExtendProgram costs (>= 10,240 B per call)
  const perByte = (await conn.getMinimumBalanceForRentExemption(10_240)) - (await conn.getMinimumBalanceForRentExemption(0));
  let total = 0;
  for (const [name, e] of Object.entries(mani.programs as Record<string, { id: string }>)) {
    const prog = await conn.getAccountInfo(new PublicKey(e.id), "confirmed"), pd = await conn.getAccountInfo(new PublicKey(prog!.data.subarray(4, 36)), "confirmed");
    const space = pd!.data.length - 45, need = NEW_ELF[name] ?? 0, add = need > space ? Math.max(10_240, need - space) : 0, cost = add ? (perByte * add) / 10_240 : 0; total += cost;
    say(`  ${name.padEnd(20)} ${e.id}: code space ${space} B, 9db4c10 ELF ${need} B -> ${add ? `ExtendProgram by ${add} B (needed ${need - space}; minimum 10,240): ${(cost / 1e9).toFixed(6)} SOL of rent` : "fits, no extend"}`);
  }
  say(`  ExtendProgram rent in all: ${(total / 1e9).toFixed(6)} SOL (plus the write-buffer rent of each ELF, returned when the buffer is consumed by the upgrade)`);
  say(blockers ? `NOT SAFE to upgrade percolator_vault / oracle_amm_matcher in place: ${blockers} blocker(s)` : "no old-layout account holds money or inventory: the in-place upgrade of percolator_vault / oracle_amm_matcher strands nothing");
  if (blockers) process.exitCode = 1;
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1500)); process.exit(1); });
