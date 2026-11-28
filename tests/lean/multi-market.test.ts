/**
 * Pure tests for the multi-market additions of the round-4 ETH expansion:
 *  - per-symbol spot sources (src/lean/spot-source.ts: SPOT_PAIRS, URL builders, sanity band, ETH payloads through SpotGuard)
 *  - multi-market bounty snapshot (src/lean/prize-monitor.ts: decodeBountySnapshot)
 *
 *   npx -y tsx --test tests/lean/multi-market.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  SPOT_PAIRS, coinbaseTickerUrl, coinbaseV2SpotUrl, krakenTickerUrl, spotSanityBand, COINBASE_TICKER_URL, COINBASE_V2_SPOT_URL, KRAKEN_TICKER_URL,
  parseCoinbaseTicker, parseKrakenTicker, parseCoinbaseV2Spot, SpotGuard, coinbaseSource, krakenSource,
} from "../../src/lean/spot-source.js";
import { decodeBountySnapshot, decodePrizeSnapshot, type RawAccount } from "../../src/lean/prize-monitor.js";
import { MAGIC, MARKET_SIZE, PORTFOLIO_SIZE, MktOff, PflOff, LegOff } from "../../src/lean/constants.js";

// ---------------------------------------------------------------- spot sources
test("BTC URLs are unchanged (default symbol) and ETH maps to the venues' ETH pairs", () => {
  assert.equal(COINBASE_TICKER_URL, "https://api.exchange.coinbase.com/products/BTC-USD/ticker");
  assert.equal(COINBASE_V2_SPOT_URL, "https://api.coinbase.com/v2/prices/BTC-USD/spot");
  assert.equal(KRAKEN_TICKER_URL, "https://api.kraken.com/0/public/Ticker?pair=XBTUSD");
  assert.equal(coinbaseTickerUrl("BTC"), COINBASE_TICKER_URL);
  assert.equal(coinbaseTickerUrl("ETH"), "https://api.exchange.coinbase.com/products/ETH-USD/ticker");
  assert.equal(coinbaseV2SpotUrl("eth"), "https://api.coinbase.com/v2/prices/ETH-USD/spot");       // case-insensitive
  assert.equal(krakenTickerUrl("ETH"), "https://api.kraken.com/0/public/Ticker?pair=ETHUSD");
  assert.deepEqual(Object.keys(SPOT_PAIRS).sort(), ["BTC", "ETH"]);
});

test("an unsupported symbol is refused instead of silently falling back to BTC", () => {
  assert.throws(() => coinbaseTickerUrl("SOL"), /unsupported spot symbol "SOL"/);
  assert.throws(() => krakenTickerUrl(""), /unsupported spot symbol/);
  assert.throws(() => spotSanityBand("DOGE"), /unsupported/);
});

test("sources are named per venue (not per symbol) and constructing them does no I/O", () => {
  assert.equal(coinbaseSource({ symbol: "ETH" }).name, "coinbase");
  assert.equal(krakenSource({ symbol: "ETH" }).name, "kraken");
  assert.equal(coinbaseSource().name, "coinbase");
});

test("ETH payloads parse with the same parsers (Kraken result key XETHZUSD is taken as the first pair)", () => {
  const now = Date.parse("2026-11-28T22:00:00Z");
  const cb = parseCoinbaseTicker({ bid: "1641.28", ask: "1641.30", time: "2026-11-28T21:59:59Z" }, now);
  assert.equal(cb.price, 1641.29);
  const kr = parseKrakenTicker({ error: [], result: { XETHZUSD: { a: ["1641.29000", "84", "84.000"], b: ["1641.28000", "1", "1.000"] } } }, now);
  assert.ok(Math.abs(kr.price - 1641.285) < 1e-9);
  assert.equal(parseCoinbaseV2Spot({ data: { amount: "1641.325", base: "ETH", currency: "USD" } }, now).price, 1641.325);
});

test("the per-symbol sanity band stops a BTC price from ever being accepted for the ETH market (and vice versa)", () => {
  const now = 1_000_000;
  const r = (p: number) => ({ price: p, tsMs: now, fetchedMs: now });
  const eth = new SpotGuard({ ...spotSanityBand("ETH"), maxMarkGapBps: 10_000 });
  const ok = eth.evaluate({ coinbase: r(1641.29), kraken: r(1641.30) }, 1_641_000_000n, now);
  assert.equal(ok.status, "ok");
  assert.equal(ok.spot, 1_641_295_000n);
  // both venues wrongly report BTC: each reading is individually out of the ETH band -> no spot at all
  const wrong = new SpotGuard({ ...spotSanityBand("ETH"), maxMarkGapBps: 1_000_000 }).evaluate({ coinbase: r(590_000), kraken: r(590_010) }, 1_641_000_000n, now);
  assert.equal(wrong.spot, null);
  assert.equal(wrong.status, "none");
  assert.ok(wrong.rejected.every((x) => /out-of-range/.test(x)));
  const btc = new SpotGuard({ ...spotSanityBand("BTC"), maxMarkGapBps: 1_000_000 }).evaluate({ coinbase: r(164.1), kraken: r(164.1) }, 59_000_000_000n, now);
  assert.equal(btc.spot, null);
  assert.deepEqual(spotSanityBand("ETH"), { minPrice: 50, maxPrice: 100_000 });
});

// ---------------------------------------------------------------- multi-market bounty snapshot
const PROG = Keypair.generate().publicKey;
const USDC = 1_000_000n;
function market(o: { insurance: bigint; mark: bigint; status?: number; oiLong?: bigint; oiShort?: bigint; owner?: PublicKey; size?: number }): RawAccount {
  const b = Buffer.alloc(o.size ?? MARKET_SIZE);
  b.writeUInt32LE(MAGIC.MARKET, 0);
  b.writeUInt8(o.status ?? 0, MktOff.status);
  b.writeBigUInt64LE(o.mark, MktOff.markPrice);
  b.writeBigUInt64LE(o.insurance, MktOff.insurance);
  b.writeBigUInt64LE(o.oiLong ?? 0n, MktOff.oiLong);
  b.writeBigUInt64LE(o.oiShort ?? 0n, MktOff.oiShort);
  return { owner: o.owner ?? PROG, data: b };
}
function pfl(o: { capital: bigint; locked?: bigint; legs?: { posPnl: bigint; rawBasis: bigint }[]; magic?: number }): RawAccount {
  const b = Buffer.alloc(PORTFOLIO_SIZE);
  b.writeUInt32LE(o.magic ?? MAGIC.PORTFOLIO, 0);
  b.writeBigUInt64LE(o.locked ?? 0n, PflOff.totalLockedMm);
  b.writeBigUInt64LE(o.capital, PflOff.capital);
  (o.legs ?? []).forEach((l, i) => {
    const base = PflOff.headerSize + i * PflOff.legStride;
    b.writeUInt8(1, base + LegOff.active);
    b.writeBigUInt64LE(l.rawBasis, base + LegOff.rawBasis);
    b.writeBigUInt64LE(l.posPnl, base + LegOff.posPnl);
  });
  return { owner: PROG, data: b };
}
const MK = [{ symbol: "BTC" }, { symbol: "ETH" }];
const PF = [{ name: "vaultPfl", mode: "collateral" as const }, { name: "userCross", mode: "collateral" as const }, { name: "ammLp", mode: "amm" as const }];
const BTC = market({ insurance: 84_138_000n, mark: 59_200n * USDC, oiLong: 3800n, oiShort: 3800n });
const ETH = market({ insurance: 84_138_000n, mark: 1_641n * USDC, oiLong: 100_000n, oiShort: 100_000n });
const VAULT = pfl({ capital: 84_138_000n });
const USER = pfl({ capital: 60n * USDC, locked: 24_138_000n, legs: [{ posPnl: 0n, rawBasis: 3000n }, { posPnl: 0n, rawBasis: 100_000n }] });
const LP = pfl({ capital: 84n * USDC, legs: [{ posPnl: 138_000n, rawBasis: 0n }] });
const snap = (a: (RawAccount | null)[]) => decodeBountySnapshot(PROG, MK, PF, a);

test("multi-market line: every market's insurance/status/mark/OI + the three portfolios", () => {
  const s = snap([BTC, ETH, VAULT, USER, LP]);
  assert.deepEqual(s.problems, []);
  assert.equal(s.line, "BTC ins=$84.138 status=Active mark=$59200 oi=3800/3800 | ETH ins=$84.138 status=Active mark=$1641 oi=100000/100000 | vaultPfl=$84.138 | userCross=$84.138 | ammLp=$84.138");
  assert.equal(s.portfolios[1].legs, 2);
  assert.equal(s.portfolios[2].value, 84_138_000n);          // amm mode counts stored posPnl
  assert.throws(() => snap([BTC, ETH, VAULT]), /expected 5 accounts/);
});

test("key ignores mark / OI and sub-dollar AMM LP moves; fires on insurance, status, prize portfolios and >= $1 LP moves", () => {
  const k0 = snap([BTC, ETH, VAULT, USER, LP]).key;
  const moved = market({ insurance: 84_138_000n, mark: 1_700n * USDC, oiLong: 107_200n, oiShort: 107_200n });
  assert.equal(snap([BTC, moved, VAULT, USER, LP]).key, k0);                                              // oracle push + hunter OI
  assert.equal(snap([BTC, ETH, VAULT, USER, pfl({ capital: 84_300_000n, legs: [{ posPnl: 138_000n, rawBasis: 200n }] })]).key, k0);   // LP earned cents
  assert.notEqual(snap([BTC, ETH, VAULT, USER, pfl({ capital: 82n * USDC })]).key, k0);                   // LP down > $1
  assert.notEqual(snap([BTC, market({ insurance: 80n * USDC, mark: 1_641n * USDC }), VAULT, USER, LP]).key, k0);   // ETH insurance drained
  assert.notEqual(snap([market({ insurance: 84_138_000n, mark: 59_200n * USDC, status: 1 }), ETH, VAULT, USER, LP]).key, k0);   // BTC wind-down
  assert.notEqual(snap([BTC, ETH, pfl({ capital: 84_120_000n }), USER, LP]).key, k0);                     // vault lost 1.8 cents
  // user: collateral moving between free and locked margin is NOT a change, losing 1 cent of the sum is
  assert.equal(snap([BTC, ETH, VAULT, pfl({ capital: 50n * USDC, locked: 34_138_000n }), LP]).key, k0);
  assert.notEqual(snap([BTC, ETH, VAULT, pfl({ capital: 50n * USDC, locked: 34_128_000n }), LP]).key, k0);
});

test("validation: wrong owner / closed account / bad magic surface as ALERT and enter the key", () => {
  const foreign = market({ insurance: 1n, mark: 1n, owner: Keypair.generate().publicKey });
  const s = snap([BTC, foreign, VAULT, null, pfl({ capital: 1n, magic: MAGIC.MARKET })]);
  assert.equal(s.markets[1].status, "INVALID");
  assert.equal(s.portfolios[1].state, "closed");
  assert.equal(s.portfolios[2].state, "invalid");
  assert.match(s.line, /ETH INVALID .* userCross=\$CLOSED \| ammLp=\$INVALID \| ALERT=ETH market: owner .*; ammLp: magic/);
  assert.notEqual(s.key, snap([BTC, ETH, VAULT, USER, LP]).key);
  assert.match(snap([BTC, null, VAULT, USER, LP]).line, /ETH MISSING .*ALERT=ETH market: account not found/);
});

test("legacy single-market decoder is untouched", () => {
  const s = decodePrizeSnapshot(PROG, [market({ insurance: 1000n * USDC, mark: 94_000n * USDC }), pfl({ capital: 500n * USDC }), pfl({ capital: 60n * USDC, locked: 40n * USDC })]);
  assert.equal(s.line, "insurance=$1000 | vaultPfl=$500 | userLong=$100 | status=Active | mark=$94000");
});
