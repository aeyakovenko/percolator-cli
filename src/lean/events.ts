/**
 * Decoder for the programs' structured `sol_log_64_` events.
 *
 * Runtime line format (Agave `SyscallLogU64`): five lower-case, 0x-prefixed, non-padded u64 values separated by ", ":
 *
 *     Program log: 0x29, 0x6, 0x62901fd4, 0x0, 0x4a4
 *
 * The first is the event tag. The percolator core, the oracle adapter and the matcher emit NO events; the satellite
 * modules do (`log64 <tag> a b c d`):
 *  reward module
 *  41 EVT_EPOCH_START   (epochId, quotePot, virtBids, endSlot)
 *  42 EVT_SUBMIT_BID    (epochId, received, receiptAmount, epochTotalBids)
 *  43 EVT_SETTLE_EPOCH  (epochId, quotePaid, totalBids, nextReserveRateE6)
 *  44 EVT_CLAIM_QUOTE   (epochId, bidAmount, payout, epochClaimedQuote)
 *  insurance module
 *  51 EVT_INS_INIT      (cooldownSlots, bump)
 *  52 EVT_INS_DEPOSIT   (amount, minted, totalShares, nav)
 *  53 EVT_INS_WITHDRAW  (burnShares, payout, totalShares, insurance)
 *  54 EVT_INS_CLOSE     (lamports)
 *  55 EVT_INS_REQ_WITHDRAW (shares, unlockSlot, exitCapPayout, slot)
 *  56 EVT_INS_CANCEL_WITHDRAW (slot)
 *  65 EVT_PV_REQ_WITHDRAW (shares, unlockSlot, exitCapPayout, slot)
 *  66 EVT_PV_CANCEL_WITHDRAW (oldPending, newPending, slot)
 *
 * A log line carries no program id, so the decoder follows the `Program <id> invoke [n]` / `success` / `failed`
 * lines and attaches the emitting program to every event; pass `opts.program` to keep only that program's events
 * (any other program can print five hex words). Unrelated and malformed lines are skipped — this never throws.
 */
import { PublicKey } from "@solana/web3.js";

/** reward module event tags — the program's own identifiers. */
export const EVT_EPOCH_START = 41;
export const EVT_SUBMIT_BID = 42;
export const EVT_SETTLE_EPOCH = 43;
export const EVT_CLAIM_QUOTE = 44;

interface TagSpec { name: string; fields: readonly [string, string, string, string] }
const z = "_zero";
/** tag -> name + the four argument names (`_zero*` = always-0 padding, omitted from `fields`). */
export const SOL_LOG64_EVENTS: Readonly<Record<number, TagSpec>> = {
  [EVT_EPOCH_START]: { name: "EVT_EPOCH_START", fields: ["epochId", "quotePot", "virtBids", "endSlot"] },
  [EVT_SUBMIT_BID]: { name: "EVT_SUBMIT_BID", fields: ["epochId", "received", "receiptAmount", "totalBids"] },
  [EVT_SETTLE_EPOCH]: { name: "EVT_SETTLE_EPOCH", fields: ["epochId", "quotePaid", "totalBids", "nextRateE6"] },
  [EVT_CLAIM_QUOTE]: { name: "EVT_CLAIM_QUOTE", fields: ["epochId", "bidAmount", "payout", "claimedQuote"] },
  // InsuranceModule
  51: { name: "EVT_INS_INIT", fields: ["cooldownSlots", "bump", z, z] },
  52: { name: "EVT_INS_DEPOSIT", fields: ["amount", "minted", "totalShares", "nav"] },
  53: { name: "EVT_INS_WITHDRAW", fields: ["burnShares", "payout", "totalShares", "insurance"] },
  54: { name: "EVT_INS_CLOSE", fields: ["lamports", z, z, z] },
  55: { name: "EVT_INS_REQ_WITHDRAW", fields: ["shares", "unlockSlot", "exitCapPayout", "slot"] },
  56: { name: "EVT_INS_CANCEL_WITHDRAW", fields: ["slot", z, z, z] },
  // PercolatorVault (e37bfd9+)
  65: { name: "EVT_PV_REQ_WITHDRAW", fields: ["shares", "unlockSlot", "exitCapPayout", "slot"] },
  66: { name: "EVT_PV_CANCEL_WITHDRAW", fields: ["oldPending", "newPending", "slot", z] },
};

export interface SolLog64Event {
  /** raw first word */
  tag: bigint;
  /** the program's identifier for the tag, or null for a tag the pinned source does not emit */
  name: string | null;
  /** the four words after the tag */
  args: [bigint, bigint, bigint, bigint];
  /** named arguments (null for an unknown tag) */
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
    }
    out.push({ tag: w[0], name: spec?.name ?? null, args: [w[1], w[2], w[3], w[4]], fields, program, logIndex: i });
  }
  return out;
}
