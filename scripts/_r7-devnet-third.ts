/** DEVNET ONLY. A third party of the round-7 rehearsal (scripts/lean-mainnet-r7-migrate.ts --devnet) with ITS OWN key
 *  (created 0600 in the mirror's key directory; never printed):
 *    setup   T deposits $30 into a portfolio of its own and buys a quarter of maxFillQty of BTC from the OLD OracleAmm
 *            (the old LP then holds inventory that faces a third party), and parks $20 of idle collateral in a second one
 *    out     T closes its leg against the old AMM (mode 1, unbanded) and takes ALL its collateral out with its own signature
 *  Env: R7_MANIFEST (the round-6 mirror's manifest), R7_KEY_DIR. */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import * as fs from "fs";
import { assertDevnet, maskSecrets, TRADE_MODE, SIDE, PORTFOLIO_SIZE, oracleAmmTradeFresh, parseMarket, parsePortfolio, parseOracleAmmCtx, initPortfolio, depositCollateral, withdrawCollateral, deriveDexVault, type VaultAccounts } from "../src/lean/index.js";
import { HOME, U, loadKp, makeConn, readManifest, sendTx, acct, sleep, parseUsd, errName } from "./_r4-eth-lib.js";
import { keypairFile } from "./_r5-lib.js";

const mode = process.argv[2];
const mani = readManifest(process.env.R7_MANIFEST!), KEYS = process.env.R7_KEY_DIR!;
if (!String(mani.cluster).startsWith("devnet")) throw new Error("not a devnet manifest");
const conn = makeConn(process.env.SOLANA_RPC_URL ?? `https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").trim()}`);
const funder = loadKp(`${HOME}/.config/solana/id.json`), O = funder.publicKey;
const P = new PublicKey(mani.percolator), DEX = new PublicKey(mani.dex), MINT = new PublicKey(mani.usdc), AMM = new PublicKey(mani.oracleAmmMatcher);
const CTX = new PublicKey(mani.ammVault.ctx), LP = new PublicKey(mani.prizes.ammLp), BTC = new PublicKey(mani.markets.BTC.market);
const VA: VaultAccounts = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
const fTok = getAssociatedTokenAddressSync(MINT, O);
const say = (l: string) => console.log(maskSecrets(l));
const T = keypairFile(`${KEYS}/r7-third.json`, true).kp;
const STATE = `${KEYS}/r7-third-state.json`;
const st: any = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : {};
const save = () => fs.writeFileSync(STATE, JSON.stringify(st, null, 2) + "\n");
async function send(ixs: TransactionInstruction[], signers: Keypair[] = [], cu = 800_000) { await assertDevnet(conn); const s = await sendTx(conn, funder, ixs, signers, cu); await sleep(600); return s; }
async function pfl(name: string, usd: string): Promise<PublicKey> {
  if (st[name]) return new PublicKey(st[name]);
  const kp = Keypair.generate(), rent = await conn.getMinimumBalanceForRentExemption(PORTFOLIO_SIZE);
  // the funder pays rent and hands over the devnet test USDC; the OWNER of the portfolio is T
  await send([SystemProgram.createAccount({ fromPubkey: O, newAccountPubkey: kp.publicKey, lamports: rent, space: PORTFOLIO_SIZE, programId: P }),
    initPortfolio(P, { dex: DEX, portfolio: kp.publicKey, owner: T.publicKey }), depositCollateral(P, VA, { portfolio: kp.publicKey, depositor: O, sourceToken: fTok, amount: parseUsd(usd) })], [kp, T]);
  st[name] = kp.publicKey.toBase58(); save();
  return kp.publicKey;
}
(async () => {
  await assertDevnet(conn);
  if ((await conn.getBalance(T.publicKey)) < 20_000_000) await send([SystemProgram.transfer({ fromPubkey: O, toPubkey: T.publicKey, lamports: 50_000_000 })]);
  const ctx = parseOracleAmmCtx((await acct(conn, CTX))!), m = parseMarket((await acct(conn, BTC))!), slot = ctx.slots.find((x) => x.marketId === m.marketId)!;
  if (mode === "setup") {
    const taker = await pfl("taker", "30"), idle = await pfl("idle", "20");
    const p = parsePortfolio((await acct(conn, taker))!);
    if (!p.legs.some((l) => l.rawBasis > 0n)) for (let i = 0; ; i++) {
      try { const sig = await send(await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: taker, taker: T.publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: BTC, mode: TRADE_MODE.NETTED, takerIsLong: true, maxQty: slot.maxFillQty / 4n } }), [T]); say(`third party ${T.publicKey.toBase58()}: bought ${slot.maxFillQty / 4n} BTC units from the old OracleAmm (${sig})`); break; }
      catch (e) { if (i >= 5) throw e; say(`  retry (${errName(e)})`); await sleep(2500); }
    }
    const a = parsePortfolio((await acct(conn, taker))!), lp = parsePortfolio((await acct(conn, LP))!);
    say(`THIRD-SETUP: owner ${T.publicKey.toBase58()}; taker ${taker.toBase58()} $${U(a.capital + a.totalLockedMm)} [${a.legs.filter((l) => l.rawBasis > 0n).map((l) => `${l.sideName} ${l.rawBasis}`).join(", ")}]; idle ${idle.toBase58()} $20; the old LP ${LP.toBase58()} now holds [${lp.legs.filter((l) => l.rawBasis > 0n).map((l) => `${l.sideName} ${l.rawBasis}`).join(", ") || "flat"}]`);
  } else if (mode === "out") {
    const taker = new PublicKey(st.taker), idle = new PublicKey(st.idle), tTok = getAssociatedTokenAddressSync(MINT, T.publicKey);
    let p = parsePortfolio((await acct(conn, taker))!);
    const leg = p.legs.find((l) => l.rawBasis > 0n && l.side === SIDE.LONG);
    if (leg) for (let i = 0; ; i++) {
      try { const sig = await send(await oracleAmmTradeFresh(conn, P, { dex: DEX, takerPortfolio: taker, taker: T.publicKey, lpPortfolio: LP, matcherProgram: AMM, matcherCtx: CTX, leg: { market: BTC, mode: TRADE_MODE.CLOSE, takerIsLong: true, maxQty: leg.rawBasis, limitPrice: 1n } }), [T]); say(`third party: closed ${leg.rawBasis} BTC units against the old OracleAmm, mode 1 (${sig})`); break; }
      catch (e) { if (i >= 5) throw e; say(`  retry (${errName(e)})`); await sleep(2500); }
    }
    let out = 0n;
    for (const k of [taker, idle]) {
      p = parsePortfolio((await acct(conn, k))!);
      if (p.capital === 0n) continue;
      const sig = await send([createAssociatedTokenAccountIdempotentInstruction(O, tTok, T.publicKey, MINT), withdrawCollateral(P, VA, { portfolio: k, owner: T.publicKey, destToken: tTok, amount: p.capital })], [T]);
      out += p.capital; say(`third party: WithdrawCollateral of ALL $${U(p.capital)} of ${k.toBase58()} with ITS OWN key (${sig})`);
    }
    const left = (await Promise.all([taker, idle].map(async (k) => parsePortfolio((await acct(conn, k))!)))).reduce((a, x) => a + x.capital + x.totalLockedMm, 0n);
    say(`THIRD-OUT: took out $${U(out)} of $50.000000 deposited (the difference is its own trading PnL and fees); left on the Dex: $${U(left)}`);
    if (left !== 0n) process.exit(1);
  } else throw new Error("usage: _r7-devnet-third.ts setup | out");
  process.exit(0);
})().catch((e) => { console.error("ERR", maskSecrets(String((e as Error)?.message ?? e)).slice(0, 500)); process.exit(1); });
