/** What the owner of a portfolio or of pool shares does next to get everything out. No network and no keys here. */
import type { Market, Pool, Portfolio, Receipt } from "./records.js";

export type ReceiptStep =
  | { do: "close" }
  | { do: "request"; shares: bigint }
  | { do: "wait"; why: string }
  | { do: "withdraw"; shares: bigint; leastPaid: bigint };

/**
 * One step for a receipt. While insurance is lent out a withdrawal would give up its part of the loan for ever, so that
 * waits. With a waiting time the request fixed the most that is paid (`Insurance.withdraw`), so a deposit made since then
 * does not raise it. A withdrawal names 99% of what it will be paid as the least that is accepted, and never 0, which is refused.
 */
export function receiptStep(r: Receipt, pool: Pool, m: Market, slot: bigint): ReceiptStep {
  if (r.shares === 0n) return { do: "close" };
  if (r.pendingWithdrawShares === 0n) return { do: "request", shares: r.shares };
  if (slot < r.withdrawUnlockSlot) return { do: "wait", why: `${r.withdrawUnlockSlot - slot} slots are left of the waiting time` };
  const isInsurance = pool.poolKind === 0;
  if (isInsurance && m.insFronted > 0n) return { do: "wait", why: "the market has lent insurance: refresh the losing portfolios" };
  const shares = r.pendingWithdrawShares, worth = (shares * (isInsurance ? m.insurance : m.buffer)) / pool.totalShares;
  const paid = pool.withdrawDelaySlots > 0n && r.exitCapPayout < worth ? r.exitCapPayout : worth;
  if (paid === 0n) return { do: "wait", why: "the shares are worth nothing: they can only be forfeited" };
  return { do: "withdraw", shares, leastPaid: (paid * 99n + 99n) / 100n };
}

/** Everything can be taken out and the portfolio closed: no position is open and no gain is unpaid. */
export const isFlat = (p: Portfolio): boolean => p.legs.length === 0;
