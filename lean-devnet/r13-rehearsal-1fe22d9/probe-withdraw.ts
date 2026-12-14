/** DEVNET ONLY, SIMULATION ONLY (nothing is sent). How much WithdrawCollateral does the core accept from a multi-leg
 *  portfolio of the funder (legs refreshed + markets trailing via withLegRefresh)? Binary search of the largest accepted
 *  amount, and the portfolio state the simulation returns after the largest accepted withdraw.
 *    PROBE_MANIFEST=<devnet manifest> npx tsx probe-withdraw.ts <portfolio>   (SOLANA_RPC_URL = devnet) */
import { PublicKey, Transaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { assertCluster, deriveDexVault, parsePortfolio, parseMarket, withdrawCollateral, withLegRefresh, leanErrorName, maskSecrets } from "../../src/lean/index.js";
import { HOME, loadKp, makeConn, readManifest, U, acct } from "../../scripts/_lean-lib.js";

(async () => {
  const conn = makeConn(process.env.SOLANA_RPC_URL!); await assertCluster(conn, "devnet");
  const m = readManifest(process.env.PROBE_MANIFEST!), P = new PublicKey(m.percolator), DEX = new PublicKey(m.dex), MINT = new PublicKey(m.usdc);
  const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey, fTok = getAssociatedTokenAddressSync(MINT, O), VA = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
  const pk = new PublicKey(process.argv[2]), p = parsePortfolio((await acct(conn, pk))!);
  if (!p.owner.equals(O)) throw new Error("not the funder's portfolio");
  const legs = p.legs.filter((l) => l.side !== 0 && l.rawBasis > 0n);
  console.log(`portfolio ${pk.toBase58()} (core ${P.toBase58()}): capital $${U(p.capital)} lockedMm $${U(p.totalLockedMm)} totalMm $${U(p.totalMm)} totalIm $${U(p.totalIm)} | legs ${legs.map((l) => `${l.sideName} ${l.rawBasis} @${l.market.toBase58().slice(0, 6)} lockedMm ${U(l.lockedMm)} cachedMm ${U(l.cachedMm)} cachedIm ${U(l.cachedIm)} posPnl ${U(l.posPnl)}`).join("; ")}`);
  for (const l of legs) { const mk = parseMarket((await acct(conn, l.market))!); console.log(`  market ${l.market.toBase58().slice(0, 8)}: mark $${U(mk.markPrice)} IM ${mk.imBps} MM ${mk.mmBps} minMm? notional $${U((l.rawBasis * mk.markPrice) / 1_000_000n)}`); }
  const ixsFor = async (amount: bigint) => (await withLegRefresh(conn, [withdrawCollateral(P, VA, { portfolio: pk, owner: O, destToken: fTok, amount })], { percolator: P })).instructions;
  const sim = async (amount: bigint) => {
    const { blockhash } = await conn.getLatestBlockhash();
    const t = new Transaction({ feePayer: O, recentBlockhash: blockhash }).add(...(await ixsFor(amount)));
    const r = await conn.simulateTransaction(t, undefined, [pk]);
    const err: any = r.value.err, code = err?.InstructionError?.[1]?.Custom ?? null;
    const after = r.value.accounts?.[0]?.data ? parsePortfolio(Buffer.from(r.value.accounts[0].data[0], "base64")) : null;
    return { ok: !err, code, name: err ? (code !== null ? `${code} ${leanErrorName(code)}` : JSON.stringify(err)) : "OK", after, logs: r.value.logs ?? [] };
  };
  for (const a of [p.capital, p.capital + 1n, p.capital + p.totalLockedMm - p.totalIm, p.capital + p.totalLockedMm, p.capital + p.totalLockedMm + 1n]) { const r = await sim(a); console.log(`  withdraw $${U(a)}: ${r.name}${r.after ? ` -> capital $${U(r.after.capital)} lockedMm $${U(r.after.totalLockedMm)} totalIm $${U(r.after.totalIm)}` : ""}`); }
  let lo = 0n, hi = p.capital + p.totalLockedMm + 10_000_000n;
  while (hi - lo > 1n) { const mid = (lo + hi) / 2n; if ((await sim(mid)).ok) lo = mid; else hi = mid; }
  const best = await sim(lo), refused = await sim(lo + 1n);
  console.log(`LARGEST accepted withdraw: $${U(lo)} (capital before $${U(p.capital)}, capital+lockedMm $${U(p.capital + p.totalLockedMm)}, IM $${U(p.totalIm)}) -> after: capital $${U(best.after?.capital ?? 0n)} lockedMm $${U(best.after?.totalLockedMm ?? 0n)} totalIm $${U(best.after?.totalIm ?? 0n)} totalMm $${U(best.after?.totalMm ?? 0n)} legs ${best.after?.legs.filter((l) => l.side !== 0 && l.rawBasis > 0n).map((l) => `${l.sideName} ${l.rawBasis} lockedMm ${U(l.lockedMm)}`).join(", ")}`);
  console.log(`  +1 atom: ${refused.name}`);
  for (const l of refused.logs.slice(-6)) console.log(`    ${l}`);
  process.exit(0);
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1500)); process.exit(1); });
