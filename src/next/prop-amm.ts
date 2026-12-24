/** The PropAMM: the matcher of a liquidity provider's portfolio. Pages: `Percolator/Matchers/Audit/PropAmm*`. */
import { PublicKey } from "@solana/web3.js";
import { call, read, signs, u64, u8, write } from "./wire.js";

export interface Quoting { paused: boolean; halfSpreadBps: bigint; impactBps: bigint; maxFillQty: bigint }

/** From here on a fill costs the maker nothing but rounding (`WithCore.SpreadCoversTheFee`). */
export const spreadCoversTheFee = (q: Quoting, m: { tradeFeeBps: bigint; mmBps: bigint; imBps: bigint }): boolean =>
  2n * m.tradeFeeBps <= q.halfSpreadBps && m.tradeFeeBps + m.mmBps <= m.imBps;

const settings = (op: number, q: Quoting, markets: number) => [
  u8(op), u8(q.paused ? 1 : 0), u8(markets), u8(0), u64(q.halfSpreadBps), u64(q.impactBps), u64(q.maxFillQty)];

/** `context` is a new, empty account of the PropAMM. It quotes only for the markets with these numbers, for ever. */
export function initPropAmm(program: PublicKey, context: PublicKey, owner: PublicKey, q: Quoting, marketIds: bigint[]) {
  if (marketIds.length < 1 || marketIds.length > 8 || marketIds.includes(0n))
    throw new Error("initPropAmm: 1 to 8 market numbers, none of them 0");
  const places = Array.from({ length: 8 }, (_, i) => u64(marketIds[i] ?? 0n));
  return call(program, [signs(write(context)), signs(read(owner))], ...settings(0, q, marketIds.length), ...places);
}
export const updatePropAmm = (program: PublicKey, context: PublicKey, owner: PublicKey, q: Quoting) =>
  call(program, [write(context), signs(read(owner))], ...settings(1, q, 0));
