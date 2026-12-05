/** Regenerates r4-golden.json: instruction bytes / account metas / parser output of the r4 (e3e534d) ABI on fixed inputs.
 *  The committed JSON was produced at 6d1cfb4 (BEFORE the dual-ABI port); tests/lean/abi-v2.test.ts asserts the ported
 *  client still produces exactly these bytes.  npx tsx tests/lean/fixtures/_gen-r4-golden.ts > tests/lean/fixtures/r4-golden.json */
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import * as L from "../../../src/lean/index.js";

export const K = (n: number) => new PublicKey(Buffer.alloc(32, n));
const P = K(1);
/** deterministic pseudo-random bytes */
export function fill(size: number, seed: number): Buffer {
  const b = Buffer.alloc(size); let x = seed >>> 0;
  for (let i = 0; i < size; i++) { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; b[i] = x >>> 24; }
  return b;
}
const ixj = (i: TransactionInstruction) => ({ p: i.programId.toBase58(), d: Buffer.from(i.data).toString("hex"), k: i.keys.map((k) => `${k.pubkey.toBase58()}:${k.isSigner ? "s" : "-"}${k.isWritable ? "w" : "-"}`) });
const js = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => typeof x === "bigint" ? `${x}n` : x?.type === "Buffer" ? Buffer.from(x.data).toString("hex") : x));
export function golden() {
  const V = { dex: K(2), mint: K(3), vault: K(4) };
  const mp: L.MarketParams = { initPrice: 60_000_000_000n, exitWindow: 100n, maxStaleness: 9000n, fundingCfg: 0n, imBps: 1000n, mmBps: 600n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 100n,
    maxInsDrawBps: 0n, maxOi: 1_000_000_000n, minMm: 1_000_000n, maxFrontBps: 0n };
  const amm = { baseSpreadBps: 5n, reduceSpreadBps: 5n, maxSkewBps: 1n, impactBps: 5n, confMultBps: 10000n, maxUtilBps: 20000n, crossBetaBps: 1, toxicFlowMaxBps: 20, basisSurchargeBps: 10000, quadImpactBps: 20, volMultBps: 5000, ewmaDecaySlots: 150 };
  const ixs: Record<string, unknown> = {
    initDex: ixj(L.initDex(P, { dex: K(2), admin: K(5), mint: K(3), feeVault: K(6), decimals: 6, createFee: 7n, allowFreeze: 1, vault: K(4), vaultBump: 254 })),
    createMarket100: ixj(L.createMarket(P, { dex: K(2), market: K(7), mint: K(3), oracleAuth: K(8), creator: K(5), creatorToken: K(9), feeVault: K(6), params: mp })),
    createMarket140: ixj(L.createMarket(P, { dex: K(2), market: K(7), mint: K(3), oracleAuth: K(8), creator: K(5), creatorToken: K(9), feeVault: K(6),
      params: { ...mp, fundingCfg: L.packFundingCfg({ baseIntE6: 100, deadbandE6: 500, maxFund8hBps: 100, decaySlots: 1440 }), rewardBps: 10000n, rewardRecipient: K(10), maxFrontBps: 10000n, maxInsDrawBps: 10000n } })),
    updateOracle: ixj(L.updateOracle(P, { market: K(7), oracleAuth: K(8), price: 123n })),
    initPortfolio: ixj(L.initPortfolio(P, { dex: K(2), portfolio: K(11), owner: K(5) })),
    depositCollateral: ixj(L.depositCollateral(P, V, { portfolio: K(11), depositor: K(5), sourceToken: K(9), amount: 5n })),
    withdrawCollateral: ixj(L.withdrawCollateral(P, V, { portfolio: K(11), owner: K(5), destToken: K(9), amount: 5n })),
    depositInsurance: ixj(L.depositInsurance(P, V, { market: K(7), receipt: K(12), lp: K(5), sourceToken: K(9), amount: 5n })),
    withdrawInsurance: ixj(L.withdrawInsurance(P, V, { market: K(7), receipt: K(12), lp: K(5), destToken: K(9), burnShares: 5n })),
    refreshLeg: ixj(L.refreshLeg(P, { dex: K(2), market: K(7), portfolio: K(11) })),
    liquidate0: ixj(L.liquidate(P, V, { market: K(7), portfolio: K(11), liquidatorToken: K(9), mode: 0, reqQty: 0n })),
    liquidate1: ixj(L.liquidate(P, V, { market: K(7), portfolio: K(11), liquidatorToken: K(9), mode: 1, reqQty: 3n, liqPortfolio: K(13), liqOwner: K(5) })),
    sweepSurplus: ixj(L.sweepSurplus(P, V, { admin: K(5), feeVault: K(6) })),
    claimReward: ixj(L.claimReward(P, V, { market: K(7), rewardAuth: K(10), destToken: K(9) })),
    adapterInit: ixj(L.adapterInit(K(20), { cfg: K(21), admin: K(5), percolator: P, market: K(7), feed: K(22), feedType: 1, maxFeedAge: 60n, maxConfBps: 50n, fundingBpsPerStep: 0n, feedId: Buffer.alloc(32, 9), cfgSigns: true })),
    adapterCrank: ixj(L.adapterCrank(K(20), { cfg: K(21), market: K(7), feed: K(22), percolator: P })),
    oracleAmmInit: ixj(L.oracleAmmInit(K(30), { ctx: K(31), owner: K(5), percolator: P, ...amm,
      markets: [{ marketId: 1n, feed: K(22), feedType: 1, feedId: Buffer.alloc(32, 9), corrGroup: 1, market: K(7), adapterCfg: K(21), maxInvQty: 100n, maxFillQty: 10n, maxFeedAge: 60n, maxConfBps: 50n }] })),
  };
  const mag = (b: Buffer, m: number) => { b.writeUInt32LE(m, 0); return b; };
  const dexB = mag(fill(208, 1), L.MAGIC.DEX), mktB = mag(fill(416, 2), L.MAGIC.MARKET), adpB = mag(fill(352, 3), L.MAGIC.ADAPTER);
  const ammB = mag(fill(1744, 4), L.MAGIC.MRET); ammB.writeUInt8(2, 201);
  const pflB = mag(fill(976, 5), L.MAGIC.PORTFOLIO);
  const parsed = {
    dex: js(L.parseDex(dexB)), market: js(L.parseMarket(mktB)), adapter: js(L.parseAdapterConfig(adpB)), amm: js(L.parseOracleAmmCtx(ammB)),
    marketState: js(L.marketState("m", mktB)), kinds: [dexB, mktB, adpB, ammB, pflB].map((b) => L.accountKind(b)),
  };
  return { ixs, parsed };
}
if (process.argv[1]?.endsWith("_gen-r4-golden.ts")) console.log(JSON.stringify(golden(), null, 1));
