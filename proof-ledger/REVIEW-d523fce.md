# Ledger review 923aafc..d523fce

Ledger: 9 same / 0 changed / 0 missing / 232 ok / 519 WEAKER (was 9 / 0 / 0 / 234 / 517). Two verdicts got worse, both by design.
Strict build of d523fce8 is clean (48/48 certified, PROOF-EXIT=0, sorryAx=0, not-in-index=0). acb052ea did not build (#382), so
this review covers #342, #378, the Governance port (#274) and the Reward port (#273) together.

**90 rows were flagged.** In 88 of them every statement is word for word the same; only program code or a pinned size/hash below it
changed. They keep their verdict and are pinned again.

**Two statements changed:**

| Row | Was | Now | Why |
|---|---|---|---|
| `tradeCore_openImChecks` | EQUIVALENT | WEAKER | #342: the check on both sides of an opening trade is `requireTradeIm`, which counts funded gains of sibling legs, no longer the strict `requirePortfolioIm` |
| `vault_cancel_dispatch_exists` | STRONGER | WEAKER | #378: new premise `pvCancelHeld = false`. A request queued before the takeover was armed cannot be cancelled while other armed shares would remain (error 515) |

The first one has two open risks, #380 (leverage) and #381 (the same gain counted twice). The second one closes an attack; the exit
itself is not affected.

`PvCancelReady` in the cancel / re-queue chains has the same new premise. Those rows were WEAKER already.

Behaviour of the changed programs, old against new: smoke-4b69e13 (#342), smoke-5dc01fc (#378), smoke-acb052e (#273, #274).

Not re-judged: `compiled_gov_trace_escrow_solvency`.
