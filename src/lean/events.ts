/**
 * Decoder for the programs' structured `sol_log_64_` events (percolator-lean @ b8208ca).
 *
 * Runtime line format (Agave `SyscallLogU64`: `format!("{arg1:#x}, {arg2:#x}, {arg3:#x}, {arg4:#x}, {arg5:#x}")`
 * emitted through `stable_log::program_log`), confirmed against real mainnet logs of the round-4 program:
 *
 *     Program log: 0x1, 0x6, 0x62901fd4, 0x0, 0x4a4
 *
 * i.e. five lower-case, 0x-prefixed, non-padded u64 values separated by ", ". The first is the event tag.
 *
 * Every emission in the program source is `log64 <tag> a b c d`. There are 13 tags in two programs (field meanings
 * from the call sites; they agree with the Layout.lean:268-279 doc comment, which lists only the 9 core tags):
 *
 *  percolator core — `EvtTag` (Layout.lean:281-291)
 *   1 oracle       Program.lean:1090  (marketId, newPrice, effFundSign, effFundE6)   fundSign 0 = longs pay, 1 = shorts pay
 *   2 trade        Program.lean:1675  ((marketId << 8) | mode, qty, execPrice, markPrice)
 *   3 liquidate    Program.lean:1994  ((marketId << 8) | mode, rawClose, liqFee, shortfall)
 *   4 deposit      Program.lean:1128  (portfolioId, amount, newFreeCapital, 0)
 *   5 withdraw     Program.lean:1173  (portfolioId, amount, newFreeCapital, 0)
 *   6 forceClose   Program.lean:2148  (marketId, closedQty, remainingOiLong, slot)   r4 only: v2 (since d5d3ee7) has no op 15 and
 *                  never emits it (the single-leg op 13 wind-down close logs nothing)
 *   7 resolve      Program.lean:2170  (marketId, resolvedNum, resolvedDen (= totalPosPnl at resolve), 0)
 *   8 sweepSurplus Program.lean:2289  (sweepAmt, remainingSurplus, 0, 0)
 *                  (r4 only: v2 @ 1ec11db has no surplus bucket, op 20 and this event do not exist there. On v2 the
 *                   `liquidate` event shortfall is always the FULL bad debt — nothing is written off against insurance.)
 *   9 claimReward  Program.lean:2323  (marketId, claimAmt, remainingRewardAccrued, 0)
 *  reward module — `EVT_*` (RewardModule.lean:55-58)
 *  41 EVT_EPOCH_START   RewardModule.lean:696  (epochId, quotePot, virtBids, endSlot)
 *  42 EVT_SUBMIT_BID    RewardModule.lean:783  (epochId, received, receiptAmount, epochTotalBids)
 *  43 EVT_SETTLE_EPOCH  RewardModule.lean:869  (epochId, quotePaid, totalBids, nextReserveRateE6)
 *  44 EVT_CLAIM_QUOTE   RewardModule.lean:959  (epochId, bidAmount, payout, epochClaimedQuote)
 *
 * The matchers, the oracle adapter and the vault program emit no `log64`.
 *
 * A log line carries no program id, so the decoder follows the `Program <id> invoke [n]` / `success` / `failed`
 * lines and attaches the emitting program to every event; pass `opts.program` to keep only that program's events
 * (any other program can print five hex words). Unrelated and malformed lines are skipped — this never throws.
 */
import { PublicKey } from "@solana/web3.js";

/** percolator core event tags — the program's own identifiers (Layout.lean `namespace EvtTag`). */
export const EvtTag = {
  oracle: 1, trade: 2, liquidate: 3, deposit: 4, withdraw: 5, forceClose: 6, resolve: 7, sweepSurplus: 8, claimReward: 9,
} as const;
/** reward module event tags — the program's own identifiers (RewardModule.lean:55-58). */
export const EVT_EPOCH_START = 41;
export const EVT_SUBMIT_BID = 42;
export const EVT_SETTLE_EPOCH = 43;
export const EVT_CLAIM_QUOTE = 44;

interface TagSpec { name: string; fields: readonly [string, string, string, string]; packedMode?: boolean }
const z = "_zero";
/** tag -> name + the four argument names (`_zero*` = always-0 padding, omitted from `fields`). */
export const SOL_LOG64_EVENTS: Readonly<Record<number, TagSpec>> = {
  [EvtTag.oracle]: { name: "oracle", fields: ["marketId", "newPrice", "fundSign", "fundE6"] },
  [EvtTag.trade]: { name: "trade", fields: ["marketIdMode", "qty", "execPrice", "markPrice"], packedMode: true },
  [EvtTag.liquidate]: { name: "liquidate", fields: ["marketIdMode", "rawClose", "liqFee", "shortfall"], packedMode: true },
  [EvtTag.deposit]: { name: "deposit", fields: ["portfolioId", "amount", "newCapital", z] },
  [EvtTag.withdraw]: { name: "withdraw", fields: ["portfolioId", "amount", "newCapital", z] },
  [EvtTag.forceClose]: { name: "forceClose", fields: ["marketId", "closedQty", "remainingOiLong", "slot"] },
  [EvtTag.resolve]: { name: "resolve", fields: ["marketId", "resolvedNum", "resolvedDen", z] },
  [EvtTag.sweepSurplus]: { name: "sweepSurplus", fields: ["sweepAmt", "remainingSurplus", z, z] },
  [EvtTag.claimReward]: { name: "claimReward", fields: ["marketId", "claimAmt", "remainingReward", z] },
  [EVT_EPOCH_START]: { name: "EVT_EPOCH_START", fields: ["epochId", "quotePot", "virtBids", "endSlot"] },
  [EVT_SUBMIT_BID]: { name: "EVT_SUBMIT_BID", fields: ["epochId", "received", "receiptAmount", "totalBids"] },
  [EVT_SETTLE_EPOCH]: { name: "EVT_SETTLE_EPOCH", fields: ["epochId", "quotePaid", "totalBids", "nextRateE6"] },
  [EVT_CLAIM_QUOTE]: { name: "EVT_CLAIM_QUOTE", fields: ["epochId", "bidAmount", "payout", "claimedQuote"] },
  // InsuranceModule (v2 @ 1ec11db, InsuranceModule.lean EVT_INS_*)
  51: { name: "EVT_INS_INIT", fields: ["cooldownSlots", "bump", z, z] },
  52: { name: "EVT_INS_DEPOSIT", fields: ["amount", "minted", "totalShares", "nav"] },
  53: { name: "EVT_INS_WITHDRAW", fields: ["burnShares", "payout", "totalShares", "insurance"] },
  54: { name: "EVT_INS_CLOSE", fields: ["lamports", z, z, z] },
};

export interface SolLog64Event {
  /** raw first word */
  tag: bigint;
  /** the program's identifier for the tag, or null for a tag the pinned source does not emit */
  name: string | null;
  /** the four words after the tag */
  args: [bigint, bigint, bigint, bigint];
  /** named arguments (null for an unknown tag). `trade` / `liquidate` additionally carry the unpacked `marketId` and `mode`. */
  fields: Record<string, bigint> | null;
  /** base58 id of the program that was executing when the line was logged (null if the invoke line is not in `logs`) */
  program: string | null;
  /** index of the line in `logs` */
  logIndex: number;
}

const LINE = /^Program log: (0x[0-9a-f]{1,16}), (0x[0-9a-f]{1,16}), (0x[0-9a-f]{1,16}), (0x[0-9a-f]{1,16}), (0x[0-9a-f]{1,16})$/;
const INVOKE = /^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) invoke \[(\d+)\]$/;
const EXIT = /^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) (?:success$|failed)/;

/**
 * Decode every `sol_log_64_` line of a transaction's `meta.logMessages`.
 * @param opts.program keep only events logged while this program (or one of these) was executing
 */
export function decodeSolLog64(
  logs: readonly string[] | null | undefined, opts: { program?: PublicKey | string | readonly (PublicKey | string)[] } = {},
): SolLog64Event[] {
  const out: SolLog64Event[] = [];
  if (!Array.isArray(logs)) return out;
  const only = opts.program === undefined ? null
    : new Set((Array.isArray(opts.program) ? opts.program : [opts.program]).map((p) => (typeof p === "string" ? p : (p as PublicKey).toBase58())));
  const stack: string[] = [];
  for (let i = 0; i < logs.length; i++) {
    const line = logs[i];
    if (typeof line !== "string") continue;
    const inv = INVOKE.exec(line);
    if (inv) {
      // `invoke [n]` gives the depth: resync the stack to it (tolerates truncated / partial logs)
      const depth = Number(inv[2]);
      if (depth >= 1 && depth <= 64) { stack.length = Math.min(stack.length, depth - 1); stack.push(inv[1]); }
      continue;
    }
    const ex = EXIT.exec(line);
    if (ex) { const at = stack.lastIndexOf(ex[1]); if (at >= 0) stack.length = at; continue; }
    const m = LINE.exec(line);
    if (!m) continue;
    const program = stack.length ? stack[stack.length - 1] : null;
    if (only && (program === null || !only.has(program))) continue;
    const w = [BigInt(m[1]), BigInt(m[2]), BigInt(m[3]), BigInt(m[4]), BigInt(m[5])];
    const spec = w[0] <= 0xffffn ? SOL_LOG64_EVENTS[Number(w[0])] : undefined;
    let fields: Record<string, bigint> | null = null;
    if (spec) {
      fields = {};
      spec.fields.forEach((f, j) => { if (f !== z) fields![f] = w[j + 1]; });
      if (spec.packedMode) { fields.marketId = w[1] >> 8n; fields.mode = w[1] & 0xffn; }
    }
    out.push({ tag: w[0], name: spec?.name ?? null, args: [w[1], w[2], w[3], w[4]], fields, program, logIndex: i });
  }
  return out;
}
