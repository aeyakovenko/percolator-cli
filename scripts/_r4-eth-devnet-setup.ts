/** DEVNET ONLY: recreate the live mainnet round-4 state on FRESH program ids so scripts/lean-mainnet-r4-eth.ts can be
 *  rehearsed against it. Run it while the core program is still the round-4 LAUNCH build (887ba02: it accepts
 *  funding + rewardBps 10000, which 8774e86+ rejects), then upgrade the core in place to 55c167f — exactly what mainnet did.
 *    test 6-dec mint, DEX, BTC/USD market (same params as mainnet, wSOL reward cfg), a throwaway "hunter" market (so the
 *    next market id is not 2), insurance $23, vault portfolio $23, user 0.003 BTC LONG vs counterparty SHORT,
 *    PropAMM ctx [BTC] + LP portfolio $10.45 holding hunter BTC inventory.
 *  Writes $OUT_DIR/manifest.json in the lean-mainnet-r4.json shape (+ devnet-only keys). Re-run = refuses (manifest exists).
 *  Env: OUT_DIR (scratch dir holding <name>-keypair.json program keypairs; never committed). */
import { Keypair, PublicKey } from "@solana/web3.js";
import { createMint, createAccount, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import * as fs from "fs";
import {
  GENESIS, LEAN_DEVNET, LEAN_MAINNET, DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, INS_RECEIPT_SIZE, REWARD_CFG_SIZE, PROP_CTX_SIZE, POS_SCALE, TRADE_MODE,
  initDex, createMarket, initPortfolio, depositCollateral, depositInsurance, trade, rewardInit, packFundingCfg, propAmmInit, setPortfolioMatcher,
  tradeWithMatcherFresh, withLegRefresh, deriveRewAuth, parseMarket, parsePortfolio, type MarketParams, type VaultAccounts,
} from "../src/lean/index.js";
import { HOME, U, mask, loadKp, makeConn, sendTx, newAccountIx, acct, waitFor, writeManifest, conservation, crossCheckedSpot, deriveDexVault, legOf } from "./_r4-eth-lib.js";

const OUT_DIR = process.env.OUT_DIR;
if (!OUT_DIR) throw new Error("set OUT_DIR");
const conn = makeConn(`https://devnet.helius-rpc.com/?api-key=${fs.readFileSync(`${HOME}/.helius`, "utf8").replace(/\s/g, "")}`);
const funder = loadKp(`${HOME}/.config/solana/id.json`);
const prog = (n: string) => loadKp(`${OUT_DIR}/${n}-keypair.json`).publicKey;
const P = prog("percolator"), M = prog("matcher"), RM = prog("reward_module");
const WSOL = new PublicKey("So11111111111111111111111111111111111111112");
const MANI = `${OUT_DIR}/manifest.json`;
const send = (ixs: any[], s: Keypair[] = []) => sendTx(conn, funder, ixs, s);

async function main() {
  if ((await conn.getGenesisHash()) !== GENESIS.devnet) throw new Error("refusing: not devnet");
  for (const set of [LEAN_DEVNET, LEAN_MAINNET]) for (const o of Object.values(set)) if (o.equals(P) || o.equals(M) || o.equals(RM)) throw new Error("refusing: shared/live program id");
  if (fs.existsSync(MANI)) throw new Error(`${MANI} already exists — refusing to create a second rehearsal state`);
  const O = funder.publicKey;
  const btc = (await crossCheckedSpot("BTC")).px;
  console.log(`devnet r4 rehearsal: percolator ${P.toBase58()} BTC init $${U(btc)}`);

  const oraclePath = `${OUT_DIR}/oracle-keypair.json`;
  if (!fs.existsSync(oraclePath)) fs.writeFileSync(oraclePath, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  const oracle = loadKp(oraclePath);

  const mint = await createMint(conn, funder, O, null, 6);
  const fTok = (await getOrCreateAssociatedTokenAccount(conn, funder, mint, O)).address;
  await mintTo(conn, funder, mint, fTok, funder, 5_000n * POS_SCALE);
  const feeVault = await createAccount(conn, funder, mint, O, Keypair.generate());

  const dexA = await newAccountIx(conn, O, DEX_SIZE, P);
  await send([dexA.ix, initDex(P, { dex: dexA.kp.publicKey, admin: O, mint, feeVault, decimals: 6, createFee: 0n })], [dexA.kp]);
  const dex = dexA.kp.publicKey;
  const V: VaultAccounts = { dex, mint, vault: deriveDexVault(P, dex)[0] };

  // BTC/USD: same params as mainnet round 4 (rewardBps 10000 grandfathered from the launch build)
  const cfgA = await newAccountIx(conn, O, REWARD_CFG_SIZE, RM);
  await send([cfgA.ix], [cfgA.kp]);
  const [rewAuth] = deriveRewAuth(RM, cfgA.kp.publicKey);
  const fc = { baseIntE6: 100, deadbandE6: 500, maxFund8hBps: 100, decaySlots: 1440 };
  const fundingCfg = packFundingCfg(fc);
  const params: MarketParams = { initPrice: btc, exitWindow: 10n, maxStaleness: 9000n, fundingCfg,
    imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n, maxInsDrawBps: 2500n,
    maxOi: 1_000_000n * POS_SCALE, minMm: 0n, rewardBps: 10000n, rewardRecipient: rewAuth };
  const mkA = await newAccountIx(conn, O, MARKET_SIZE, P);
  await send([mkA.ix, createMarket(P, { dex, market: mkA.kp.publicKey, mint, oracleAuth: oracle.publicKey, creator: O, creatorToken: fTok, feeVault, params })], [mkA.kp]);
  const mkt = mkA.kp.publicKey;
  const quoteVault = await createAccount(conn, funder, mint, rewAuth, Keypair.generate());
  const targetEscrow = await createAccount(conn, funder, WSOL, rewAuth, Keypair.generate());
  const burnSink = await createAccount(conn, funder, WSOL, rewAuth, Keypair.generate());
  await send([rewardInit(RM, { cfg: cfgA.kp.publicKey, mktAdmin: O, percolator: P, dex, market: mkt, quoteMint: mint, quoteVault, targetMint: WSOL, targetEscrow, burnSink, burnMode: 1, epochSlots: 32n, minBatchQuote: 1n * POS_SCALE, reserveRateE6: 1n * POS_SCALE })]);

  // a throwaway "hunter" market so nextMarketId != 2 (mainnet is at 6)
  const hunterOracle = Keypair.generate();
  const hmA = await newAccountIx(conn, O, MARKET_SIZE, P);
  await send([hmA.ix, createMarket(P, { dex, market: hmA.kp.publicKey, mint, oracleAuth: hunterOracle.publicKey, creator: O, creatorToken: fTok, feeVault,
    params: { ...params, initPrice: 1_000_000n, fundingCfg: 0n, rewardBps: 0n, rewardRecipient: undefined } })], [hmA.kp]);

  // prize 1: insurance $23
  const insA = await newAccountIx(conn, O, INS_RECEIPT_SIZE, P);
  await send([insA.ix, depositInsurance(P, V, { market: mkt, receipt: insA.kp.publicKey, lp: O, sourceToken: fTok, amount: 23n * POS_SCALE })], [insA.kp]);
  // prize 2 vault $23, prize 3 user $23 (0.003 BTC long) vs counterparty $25 short
  const mkPfl = async (owner: Keypair, amount: bigint) => {
    const a = await newAccountIx(conn, O, PORTFOLIO_SIZE, P);
    await send([a.ix, initPortfolio(P, { dex, portfolio: a.kp.publicKey, owner: owner.publicKey }), depositCollateral(P, V, { portfolio: a.kp.publicKey, depositor: O, sourceToken: fTok, amount })], [a.kp, owner]);
    return a.kp.publicKey;
  };
  const pflV = await mkPfl(funder, 23n * POS_SCALE), pflU = await mkPfl(funder, 23n * POS_SCALE), pflC = await mkPfl(funder, 25n * POS_SCALE);
  await send((await withLegRefresh(conn, [trade(P, { dex, market: mkt, longPortfolio: pflU, longOwner: O, shortPortfolio: pflC, shortOwner: O, mode: TRADE_MODE.OPEN, qty: 3000n })], { percolator: P, matcher: M })).instructions);

  // PropAMM vault: LP $10.45, ctx [BTC], halfSpread 20 / impact 5 / maxFill 200
  const marketId = parseMarket((await acct(conn, mkt))!).marketId;
  const lp = await mkPfl(funder, 10_450_000n);
  const ctxA = await newAccountIx(conn, O, PROP_CTX_SIZE, M);
  await send([ctxA.ix, propAmmInit(M, { ctx: ctxA.kp.publicKey, owner: O, allowedMarketIds: [marketId], halfSpreadBps: 20n, impactBps: 5n, maxFillQty: 200n })], [ctxA.kp]);
  await send([setPortfolioMatcher(P, { portfolio: lp, owner: O, matcherCtx: ctxA.kp.publicKey })]);
  // a hunter buys 0.0001 BTC from the vault and keeps it: the LP now holds SHORT inventory (like mainnet did)
  const hunter = Keypair.generate();
  const hp = await mkPfl(hunter, 5n * POS_SCALE);
  await waitFor(conn, lp, (b) => parsePortfolio(b).matcherCtx.equals(ctxA.kp.publicKey), "LP bound");
  await send(await tradeWithMatcherFresh(conn, P, { dex, takerPortfolio: hp, taker: hunter.publicKey, lpPortfolio: lp, matcherProgram: M, matcherCtx: ctxA.kp.publicKey,
    legs: [{ market: mkt, mode: TRADE_MODE.NETTED, takerIsLong: true, maxQty: 100n }] }), [hunter]);
  const lpP = parsePortfolio(await waitFor(conn, lp, (b) => legOf(parsePortfolio(b), marketId) !== 0n, "LP inventory"));

  writeManifest(MANI, {
    commit: "8dc071b", round: 4, cluster: "devnet-rehearsal", percolator: P.toBase58(), rewardModule: RM.toBase58(), matcher: M.toBase58(),
    oracleAdapter: prog("oracle_adapter").toBase58(), usdc: mint.toBase58(), dex: dex.toBase58(), market: mkt.toBase58(),
    oracleAuth: oracle.publicKey.toBase58(), feeVault: feeVault.toBase58(), fundingCfg: { ...fc, packed: fundingCfg.toString() },
    rewardCfg: cfgA.kp.publicKey.toBase58(), rewAuth: rewAuth.toBase58(), quoteVault: quoteVault.toBase58(), targetEscrow: targetEscrow.toBase58(), burnSink: burnSink.toBase58(),
    insReceipt: insA.kp.publicKey.toBase58(), ownersKey: "funder/id.json", counterpartyShort: pflC.toBase58(),
    prizes: { insurance: mkt.toBase58(), vaultPortfolio: pflV.toBase58(), userLong: pflU.toBase58() }, launchCommit: "9b45ad1",
    ammVault: { kind: "PropAMM", matcherProgram: M.toBase58(), ctx: ctxA.kp.publicKey.toBase58(), lpPortfolio: lp.toBase58(), ownerKey: "funder/id.json",
      halfSpreadBps: 20, impactBps: 5, maxFillQty: "200", lpCapitalUsd: 10.45, allowedMarketIds: [marketId.toString()], createdAt: new Date().toISOString() },
    oracleAmmMatcher: prog("oracle_amm_matcher").toBase58(), feedProgram: prog("feed_program").toBase58(),
    devnet: { hunterMarket: hmA.kp.publicKey.toBase58(), hunterPortfolio: hp.toBase58() },
  });
  const c = await conservation(conn, P, dex);
  console.log(`state ready: dex ${dex.toBase58()} market ${mkt.toBase58()} (id ${marketId}) LP inventory ${legOf(lpP, marketId)} | conservation ${c.ok} ${c.line}`);
  console.log(`manifest -> ${MANI}`);
  if (!c.ok) process.exit(1);
}
main().then(() => process.exit(0)).catch((e) => { console.error("ERR", mask(String((e as Error)?.message ?? e)).slice(0, 700)); process.exit(1); });
