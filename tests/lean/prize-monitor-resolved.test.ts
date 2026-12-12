// Issue #142: the prize monitor must value a stored gain on a RESOLVED market at what ClaimResolved pays,
// floor(posPnl * resolvedNum / resolvedDen), not at face value.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { decodeBountySnapshot } from "../../src/lean/prize-monitor.js";
import { MAGIC, MARKET_SIZE, PORTFOLIO_SIZE, STATUS, MktOff, PflOff, LegOff } from "../../src/lean/constants.js";

const U = 1_000_000n;
const PROG = new PublicKey(Buffer.alloc(32, 7)), MKT = new PublicKey(Buffer.alloc(32, 8)), PFL_OWNER = new PublicKey(Buffer.alloc(32, 9));

function market(status: number, num: bigint, den: bigint): Buffer {
  const m = Buffer.alloc(MARKET_SIZE);
  m.writeUInt32LE(MAGIC.MARKET, MktOff.magic);
  m[MktOff.status] = status;
  m.writeBigUInt64LE(1n, MktOff.marketId);
  m.writeBigUInt64LE(200n * U, MktOff.markPrice);
  m.writeBigUInt64LE(num, MktOff.resolvedNum);
  m.writeBigUInt64LE(den, MktOff.resolvedDen);
  return m;
}
function flatPortfolioWithGain(capital: bigint, posPnl: bigint): Buffer {
  const p = Buffer.alloc(PORTFOLIO_SIZE);
  p.writeUInt32LE(MAGIC.PORTFOLIO, PflOff.magic);
  PFL_OWNER.toBuffer().copy(p, PflOff.owner);
  p.writeBigUInt64LE(capital, PflOff.capital);
  const h = PflOff.headerSize;
  p[h + LegOff.active] = 1; // flat leg slot (side 0, rawBasis 0) still holding a stored gain
  MKT.toBuffer().copy(p, h + LegOff.market);
  p.writeBigInt64LE(posPnl, h + LegOff.posPnl);
  return p;
}
const snap = (m: Buffer, p: Buffer) => decodeBountySnapshot(PROG, [{ symbol: "BTC", key: MKT }], [{ name: "user" }],
  [{ owner: PROG, data: m }, { owner: PROG, data: p }]).portfolios[0];

test("#142: a gain on a RESOLVED market is valued at the frozen payout ratio", () => {
  // $10 capital + $100 stored gain, market resolved at 25 / 100 -> ClaimResolved pays $25 -> equity $35
  const s = snap(market(STATUS.RESOLVED, 25n * U, 100n * U), flatPortfolioWithGain(10n * U, 100n * U));
  assert.equal(s.value, 35n * U);
  assert.equal(s.posPnl, 25n * U);
});

test("#142: rounding is floor, like ClaimResolved", () => {
  const s = snap(market(STATUS.RESOLVED, 1n, 3n), flatPortfolioWithGain(0n, 100n));
  assert.equal(s.posPnl, 33n);
});

test("#142: a resolved market with resolvedDen 0 pays nothing", () => {
  const s = snap(market(STATUS.RESOLVED, 0n, 0n), flatPortfolioWithGain(10n * U, 5n * U));
  assert.equal(s.value, 10n * U);
});

test("#142: on an ACTIVE market the stored gain is still counted at face value", () => {
  const s = snap(market(STATUS.ACTIVE, 25n * U, 100n * U), flatPortfolioWithGain(10n * U, 100n * U));
  assert.equal(s.value, 110n * U);
});
