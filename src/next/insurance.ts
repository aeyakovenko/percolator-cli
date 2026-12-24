/** The insurance program: pools for a market's insurance and buffer. Pages: `Percolator/Insurance/Audit`. */
import { PublicKey, SystemProgram } from "@solana/web3.js";
import type { DexKeys } from "./core.js";
import { TOKEN_PROGRAM, addressOf, call, read, signs, u64, u8, write } from "./wire.js";

export type PoolKind = "insurance" | "buffer";
const INIT = { insurance: 0, buffer: 7 };
const WITHDRAW = { insurance: 2, buffer: 8 };
const TAG = { insurance: "insp", buffer: "bufp" };

/** The market names this address as its `insuranceAuth` or `bufferAuth`, so it is fixed before the market is made. */
export const poolOf = (program: PublicKey, kind: PoolKind, market: PublicKey, cooldown: bigint, delay: bigint) =>
  addressOf(program, Buffer.from(TAG[kind]), market.toBuffer(), u64(cooldown), u64(delay));

export interface PoolKeys { program: PublicKey; kind: PoolKind; pool: PublicKey; market: PublicKey }

export const initPool = (p: PoolKeys, d: DexKeys, payer: PublicKey, cooldown: bigint, delay: bigint) => call(p.program,
  [write(p.pool), signs(write(payer)), read(p.market), read(d.dex), read(d.mint), read(d.program),
    read(SystemProgram.programId)],
  u8(INIT[p.kind]), u64(cooldown), u64(delay));

/** The receipt signs its first deposit. `leastShares` and `leastPaid` are what you accept at least. */
export function deposit(p: PoolKeys, d: DexKeys, a: {
  receipt: PublicKey; newReceipt: boolean; owner: PublicKey; tokens: PublicKey; amount: bigint; leastShares: bigint;
}) {
  const receipt = write(a.receipt);
  return call(p.program,
    [write(p.pool), a.newReceipt ? signs(receipt) : receipt, signs(read(a.owner)), write(d.dex), write(p.market),
      write(a.tokens), read(d.mint), write(d.vault), read(TOKEN_PROGRAM), read(d.program)],
    u8(1), u64(a.amount), u64(a.leastShares));
}
export const withdraw = (p: PoolKeys, d: DexKeys, a: {
  receipt: PublicKey; owner: PublicKey; tokens: PublicKey; shares: bigint; leastPaid: bigint;
}) => call(p.program,
  [write(p.pool), write(a.receipt), signs(read(a.owner)), read(d.dex), write(p.market), write(a.tokens), read(d.mint),
    write(d.vault), read(TOKEN_PROGRAM), read(d.program)],
  u8(WITHDRAW[p.kind]), u64(a.shares), u64(a.leastPaid));

/** In a pool with a waiting time, shares are requested first and withdrawn when the time is over. */
export const requestWithdraw = (p: PoolKeys, receipt: PublicKey, owner: PublicKey, shares: bigint) =>
  call(p.program, [read(p.pool), write(receipt), signs(read(owner)), read(p.market)], u8(4), u64(shares));
export const cancelWithdraw = (program: PublicKey, receipt: PublicKey, owner: PublicKey) =>
  call(program, [write(receipt), signs(read(owner))], u8(5));
/** Gives up shares that are worth nothing, so that the receipt can be closed. */
export const forfeit = (p: PoolKeys, receipt: PublicKey, owner: PublicKey) =>
  call(p.program, [write(p.pool), write(receipt), signs(read(owner)), read(p.market)], u8(6));
export const closeReceipt = (program: PublicKey, receipt: PublicKey, owner: PublicKey) =>
  call(program, [write(receipt), signs(write(owner))], u8(3));
