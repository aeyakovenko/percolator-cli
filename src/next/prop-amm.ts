/** The PropAMM: the matcher of a liquidity provider's portfolio. Pages: `Percolator/Matchers/Audit/PropAmm*`. */
import { PublicKey } from "@solana/web3.js";
import { call, read, signs, u64, u8, write } from "./wire.js";

/** `maxAge` (seconds) and `maxConfBps` say which real prices it takes. The spread grows by `staleCentiBps` hundredths of a
 * basis point for each second of the real price's age. */
export interface Quoting { paused: boolean; halfSpreadBps: bigint; impactBps: bigint; maxFillQty: bigint; maxAge: bigint; maxConfBps: bigint; staleCentiBps: bigint }

/** From here on a fill costs the maker nothing but rounding (`WithCore.SpreadCoversTheFee`). */
export const spreadCoversTheFee = (q: Quoting, m: { tradeFeeBps: bigint; mmBps: bigint; imBps: bigint }): boolean =>
  2n * m.tradeFeeBps <= q.halfSpreadBps && m.tradeFeeBps + m.mmBps <= m.imBps;

const settings = (op: number, q: Quoting, markets: number) => [
  u8(op), u8(q.paused ? 1 : 0), u8(markets), u8(0), u64(q.halfSpreadBps), u64(q.impactBps), u64(q.maxFillQty)];

/** `context` is a new, empty account of the PropAMM. It quotes only for these markets, with these adapters, for ever. */
export function initPropAmm(program: PublicKey, context: PublicKey, owner: PublicKey, q: Quoting, oracle: PublicKey,
  markets: { id: bigint; adapter: PublicKey }[]) {
  const ids = markets.map((m) => m.id);
  if (ids.length < 1 || ids.length > 8 || ids.includes(0n) || new Set(ids).size < ids.length)
    throw new Error("initPropAmm: 1 to 8 market numbers, none of them 0 and none twice");
  const eight = [0, 1, 2, 3, 4, 5, 6, 7];
  return call(program, [signs(write(context)), signs(read(owner))], ...settings(0, q, ids.length), ...eight.map((i) => u64(ids[i] ?? 0n)),
    u64(q.maxAge), u64(q.maxConfBps), u64(q.staleCentiBps), oracle.toBuffer(), ...eight.map((i) => (markets[i]?.adapter ?? PublicKey.default).toBuffer()));
}
export const updatePropAmm = (program: PublicKey, context: PublicKey, owner: PublicKey, q: Quoting) =>
  call(program, [write(context), signs(read(owner))], ...settings(1, q, 0), u64(q.maxAge), u64(q.maxConfBps), u64(q.staleCentiBps));

/** Shows it the real price of the market at `place` in its list. It serves until it is older than
 * `maxAge`, and a young one costs less, so this goes into the transaction of the trade, after the record in the adapter. Anybody may do it. */
export const note = (program: PublicKey, context: PublicKey, adapter: PublicKey, place: number) =>
  call(program, [write(context), read(adapter)], u8(3), u8(place));
