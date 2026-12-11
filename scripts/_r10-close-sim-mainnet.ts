/** READ ONLY (no keypair is loaded; simulations only, nothing is sent). The round-9 close-out of the round-10 migration
 *  on the state as it is NOW: for the cross and the canary of lean-mainnet-v6.json
 *    - a ladder of reduce-only slices (TradeWithMatcher mode 1 against the 1,792 B ctx, read raw) WITHOUT a top-up,
 *    - the same first maxFillQty slice of each leg AFTER the top-up, as ONE simulated transaction
 *      [DepositCollateral(top-up) from the funder's wallet, RefreshLegs, the fill] — the top-up sized exactly as
 *      scripts/lean-mainnet-r10-migrate.ts sizes it (initial margin + cushion - equity).
 *    npx tsx scripts/_r10-close-sim-mainnet.ts [manifest]        env R10_TOPUP_CUSHION_BPS (300) */
import * as fs from "fs";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { deriveDexVault, maskSecrets, parseMarket, parsePortfolio, tradeWithMatcher, withLegRefresh, depositCollateral, notionalAtMark, SIDE, TRADE_MODE, type VaultAccounts } from "../src/lean/index.js";
import { makeConn, readManifest, acct, simulate, U } from "./_lean-lib.js";

const mani = readManifest(process.argv[2] ?? "lean-mainnet-v6.json"), DEVNET = String(mani.cluster).startsWith("devnet");
const conn = makeConn(`https://${DEVNET ? "devnet" : "mainnet"}.helius-rpc.com/?api-key=${fs.readFileSync(`${process.env.HOME}/.helius`, "utf8").trim()}`);
const say = (l: string) => console.log(maskSecrets(l));
const P = new PublicKey(mani.percolator), DEX = new PublicKey(mani.dex), AMM = new PublicKey(mani.oracleAmmMatcher), O = new PublicKey(mani.upgradeAuthority), MINT = new PublicKey(mani.usdc);
const CTX = new PublicKey(mani.ammVault.ctx), LP = new PublicKey(mani.ammVault.vault.portfolio), VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] }, fTok = getAssociatedTokenAddressSync(MINT, O);
const CUSHION = BigInt(process.env.R10_TOPUP_CUSHION_BPS ?? "300");
(async () => {
  const slot = BigInt(await conn.getSlot("confirmed")), ctx = (await acct(conn, CTX))!, wallet = BigInt((await conn.getTokenAccountBalance(fTok)).value.amount);
  if (ctx.length !== 1792) throw new Error(`ctx ${CTX.toBase58()} is ${ctx.length} B: this script reads the round-9 layout (1,792 B)`);
  say(`[${DEVNET ? "devnet" : "MAINNET, read only"}] slot ${slot}; round-9 ctx ${CTX.toBase58()} (${ctx.length} B); the funder ${O.toBase58()} holds $${U(wallet)} USDC`);
  let used = 0n;
  for (const [name, key] of [["canary", mani.canary?.closedAt ? undefined : mani.canary?.portfolio], ["userCross", mani.prizes.userCross]] as const) {
    if (!key) continue;
    const pf = new PublicKey(key), p = parsePortfolio((await acct(conn, pf))!), legs = p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n);
    let N = 0n, imBps = 0n; const ms = new Map<string, ReturnType<typeof parseMarket>>();
    for (const l of legs) { const m = parseMarket((await acct(conn, l.market))!); ms.set(l.market.toBase58(), m); N += notionalAtMark(l.rawBasis, m.markPrice); if (m.imBps > imBps) imBps = m.imBps; }
    let im = (N * imBps) / 10_000n; if (p.totalIm > im) im = p.totalIm;
    const eq = p.capital + p.totalLockedMm, want = (im * (10_000n + CUSHION)) / 10_000n, need = eq >= want ? 0n : ((want - eq) / 10_000n + 1n) * 10_000n;
    say(`${name} ${key}: capital $${U(p.capital)} + locked $${U(p.totalLockedMm)} = $${U(eq)} = ${(Number((eq * 1_000_000n) / (N || 1n)) / 10_000).toFixed(2)} % of its $${U(N)} notional; initial margin $${U(im)}; top-up the migration would deposit: ${need ? `$${U(need)} (to $${U(want)} = IM + ${CUSHION} bps); the wallet has $${U(wallet - used)} left for it: ${wallet - used >= need ? "ENOUGH" : `$${U(need - (wallet - used))} SHORT`}` : "none (equity above IM + cushion)"}`);
    for (const l of legs) {
      const m = ms.get(l.market.toBase58())!, i = [...Array(Math.min(ctx.readUInt8(169), 8)).keys()].find((k) => ctx.readBigUInt64LE(176 + 8 * k) === m.marketId)!;
      const s = 384 + i * 176, maxFill = ctx.readBigUInt64LE(s + 16), feed = new PublicKey(ctx.subarray(s + 40, s + 72)), long = l.side === SIDE.LONG;
      const fill = async (q: bigint) => (await withLegRefresh(conn, [tradeWithMatcher(P, { dex: DEX, takerPortfolio: pf, taker: O, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, extraAccounts: [feed], legs: [{ market: l.market, mode: TRADE_MODE.CLOSE, takerIsLong: long, maxQty: q, limitPrice: long ? 1n : m.markPrice * 2n }] })], { percolator: P })).instructions;
      say(`  ${long ? "LONG" : "SHORT"} ${l.rawBasis} of market id ${m.marketId}: mark $${U(m.markPrice)}, oracle age ${slot - m.lastOracleSlot} slots, ctx maxFillQty ${maxFill}`);
      for (const q of [maxFill / 10n, maxFill / 2n, maxFill < l.rawBasis ? maxFill : l.rawBasis].filter((x, k, a) => x > 0n && a.indexOf(x) === k)) { const r = await simulate(conn, O, await fill(q));
        say(`      WITHOUT a top-up: close ${String(q).padStart(9)} (~$${U(notionalAtMark(q, m.markPrice))}): ${r.ok ? `OK (${r.cu} CU)` : r.name}`); }
      if (need) { const q = maxFill < l.rawBasis ? maxFill : l.rawBasis;
        if (wallet - used < need) say(`      WITH the top-up: not simulated — the wallet cannot fund $${U(need)}`);
        else { const r = await simulate(conn, O, [depositCollateral(P, VA, { portfolio: pf, depositor: O, sourceToken: fTok, amount: need }), ...(await fill(q))]);
          say(`      WITH the top-up, ONE transaction [DepositCollateral $${U(need)} + RefreshLegs + close ${q}]: ${r.ok ? `OK (${r.cu} CU)` : r.name}`); } }
    }
    used += need;
  }
  say(`top-ups in all: $${U(used)} of the wallet's $${U(wallet)} (${wallet >= used ? `$${U(wallet - used)} to spare` : `$${U(used - wallet)} SHORT`}); they return with the collateral in step 2`);
})().catch((e) => { console.error(maskSecrets(String((e as Error)?.stack ?? e)).slice(0, 1500)); process.exit(1); });
