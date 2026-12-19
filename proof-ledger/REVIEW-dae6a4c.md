# Proof-ledger review: 20b21d9 → dae6a4c (lean-svm 0de4c33 → 980cd3c → 5a1e7ed)

This review covers two upstream commits:

- **6891075** "Recover nested Core debit certificates from actual CPI slots" (#228, #232). Proof-only:
  `PromiseCoreDebitFwd.lean` and `PromiseLinkedCoreCpi.lean`. lean-svm moves from 0de4c33 to 980cd3c.
- **dae6a4c** "Guard reaped market reads and extend queue histories to wallet transactions" (#234, #229, #232).
  - Program: `InsuranceModule.lean` +19 / −14 (Withdraw and RequestWithdraw). The insurance ELF is re-pinned.
  - Proofs: `AbstractInsuranceSpecs`, `InsuranceContract`, `PromiseInsBufDelayedExitFwd`, `Promise6ProgCompiledRefinement`,
    `RefineWindDown`, plus small proof edits.
  - svm-runner: LiteSVM is built with the 258 active mainnet features, and test 75 gains a reaped-market case.
  - lean-svm moves from 980cd3c to 5a1e7ed ("arbitrary aliases beyond the required account prefix").

```
LEDGER 20b21d9:  21 same, 0 changed,  0 missing-unreviewed, 196 replaced-ok, 543 replaced-WEAKER   (REVIEW-20b21d9)
LEDGER dae6a4c:  21 same, 11 changed, 15 missing-unreviewed, 170 replaced-ok, 543 replaced-WEAKER  (before this review)
LEDGER dae6a4c:  21 same, 0 changed,  0 missing-unreviewed, 196 replaced-ok, 543 replaced-WEAKER   (after; 0 restored, 0 weakened)
```

Date: 2026-12-19. This review is read-only: `git show` / `git diff` / `git archive` in `/home/ubuntu/build-tree/read-bec5e1c`
and `/home/ubuntu/build-tree/lean-svm`, plus the ledger indexer. Nothing was built and nothing was run on an SVM. Issue
#234 text was treated as untrusted and was used only as a pointer. The claims about the insurance handlers come from
reading them in full. The table of other programs in §1 was seeded from the issue's list and checked line by line; it is
not an exhaustive audit.

Abbreviations: `IM` = `Percolator/InsuranceModule.lean`, `IC` = `InsuranceContract.lean`, `FWD` =
`PromiseInsBufDelayedExitFwd.lean`, `P6R` = `Promise6ProgCompiledRefinement.lean`, `PV` = `Percolator/PercolatorVault.lean`.

## Result

**#234, one line: the program is fixed, the model is not.** At dae6a4c both insurance market reads are guarded by
`owner && data_len >= Market.size` before any market data load. lean-svm still models a load past `data_len` as returning
0 (or the growth-space byte), so no theorem distinguishes the guarded binary from the faulting one. The fix is enforced
only by the LiteSVM test corpus, which now runs on the live mainnet feature set.

**Correction to the framing "fault → clean error".** The guard does not turn the fault into an error. On a reaped or
short market, `marketCash` and the nested `branch` return 0, so:
- Withdraw **succeeds** with payout 0, burns the shares, and lets `CloseReceipt` reclaim the rent;
- RequestWithdraw **succeeds** with `exitCapPayout = 0`.

The proofs always claimed this (for example, `stale_cap` and the comment at IM:716-718). So the old forward rows were
**unsound vs mainnet (SIMD-0460)** for the r16 / 20b21d9 binaries, and the dae6a4c binary now honours them.

**Deploy relevance (r16, keys burned).** The r16 insurance source (85709e4; ELF 28,056 B, `6602dad3…`) has the same
hoisted, unguarded reads in both handlers. That the r16 ELF faults is **inferred from source**: nobody has run
`/home/ubuntu/build-tree/frozen-85709e4/insurance_module.so` on the live feature set. The error name
(`AccountDataTooSmall`) comes from the issue. Core `CloseAccount` (op 19) on a resolved, drained market needs only *some* signer: the market
branch has no authority check (`Core/SimpleOps.lean:324-350`). So anyone can close such a market. After that, an LP who
still holds shares in its insurance or buffer pool cannot Withdraw or RequestWithdraw, and the InsReceipt rent stays
locked.

The money at stake is bounded to receipt rent. A market closes only with `insurance == 0` and `buffer == 0`, so those
shares are worth 0.

**Ops rule for r16 wind-downs:** have every LP (ours included) burn shares and `CloseReceipt` *before* anyone closes the
market. The fix ships only with new program ids, under the upgrade rule. It is not urgent on its own.

## 1. Program change (Q1)

`git diff 20b21d9 dae6a4c -- Percolator/` changes only one program file, `IM`. Two handlers changed:

| Handler | Old (20b21d9, and the same at r16 85709e4) | New (dae6a4c) |
|---|---|---|
| Op 2 `Withdraw` → `handleWithdrawK` (IM:719) | `if (← pubkeyEq owner percProg) && (← dataLen mkt) >= size && (← loadU32 mkt magic) == … && (← loadU64 mkt marketId) == … then load cash else 0`. Lean's `do` hoists every `(← …)`, so the magic and marketId loads ran unconditionally. | `marketCash (eligible := owner && dataLen >= Market.size) …` (IM:643). The magic, marketId and cash loads happen only inside `if eligible`, and only in that branch's own `do`. |
| Op 4 `RequestWithdraw` → `quote` (IM:819-828) | `branch ((← same owner) && (← size mkt) >= … && (← tag mkt magic) == … && (← word mkt marketId) == …) nav 0`. The tag and word reads were hoisted in the same way. | `branch (owner && size >= Market.size) (do branch (magic && marketId) nav 0) 0`. lean-svm `Query.branch` is a real conditional: `fun p => if b then yes.run p else no.run p` (Query.lean:92). |

**Is every insurance market load now behind a `data_len` check?** Yes.
- `InitPool` (IM:440) and `Deposit` (IM:544) use `SolanaM.require` before their loads, so they short-circuit.
- `Withdraw` and `Request` are guarded as described above.
- `CloseReceipt` and `CancelWithdraw` do not read the market.
- `peekPoolKind` (IM:496) guards the pool read with `dataLen pool > poolKind`.

A grep of every program file for a `dataLen` / `size` test that shares a statement with a load found nothing else.
That grep used a two-line window, so it is a heuristic, not a proof.

**Unchanged and still unguarded in other programs** (their pins did not move):

| Location | Why it does not matter for users |
|---|---|
| PV Op 9 `SettleMaturedWithdrawVault`: `dex.quoteMint` (PV:1831) | `dex` is pinned to `vault.dex` first (PV:1814), so it is the genuine Dex. Core has **no** Dex-close path: `CloseAccount` accepts only portfolio or market magic (`SimpleOps.lean:333-350`). So the load is never short in an honest flow. |
| PV Op 9: `vaultPfl.totalIm` (PV:1836) | This load comes *before* the key pin (`pvDepositMktCount`, PV:783), so any caller can pass a short account. That only changes the error code of the caller's own failing transaction. The genuine vault portfolio is closable only by `CloseAccount` signed by `vaultAuthPda`. The vault never CPIs `closeAccount`: it uses only `depositCollateral`, `withdrawCollateral`, `initPortfolio`, `liquidate` and `setPortfolioMatcher`. The only foreign program that receives `vaultAuthPda` as a signer is the vault's `allowedMatcherProg`, via `cpiVaultAmmExit` (PV:1659). The pinned `OracleAmmMatcher` makes no Core CPI. So the case is unreachable for r16 and for any vault bound to the pinned AMM. A vault created with a malicious matcher is outside this claim. |
| PV Op 3 `vaultPfl.totalIm` (PV:1395) | Same as Op 9. |
| PV Op 4 `vaultFeeTok` (PV:1518) | Error code only. |
| `RewardModule` SubmitBid `targetEscrow` (`RewardModule.lean:990`) | Error code only. |
| Core `CloseAccount` magic before `dlen` (`SimpleOps.lean:333`) | Error code only (the transaction fails either way). |

None of these rows changes what an honest user can do.

The AnTT port's flag on vault Op 9 is right about the load order, but in an honest flow it can only change an error
code. No ask is needed.

## 2. ELF (Q2)

**Pins.** Only the insurance module changed between 20b21d9 and dae6a4c. Every other `TypedCertifiedIndex` entry is
byte-identical.

| | Size | sha256 |
|---|---|---|
| r16 deployed (85709e4) | 28,056 B | `6602dad35552568a7d97a3d61a654cad4724868d32cfb650bab12ac0fd111164` |
| 20b21d9 | 27,976 B | `2bfb61905f8eff14497a4f58dfe3b0ce49162ca7ee1f0c4f4d9b733f3cb618ea` |
| dae6a4c | **27,944 B** | **`2e5dab4759f2358113e4dbe277ad58fc48fb53a8768af8d14371ad714ccec40b`** |

Relative to r16, 10 of the 12 pins differ at dae6a4c; governance and evil-matcher are the exceptions. The causes are
compiler and import changes, Core op 14 (`windDownAction`, REVIEW-e4589eb), and RewardModule edits (stat only here; see
REVIEW-d37b2e8). So a
dae6a4c deployment is a full new round, not an insurance-only swap.

**Behavioural diff vs the r16 insurance binary.**

- **Withdraw and RequestWithdraw on a reaped or short market** (system-owned with 0 bytes, or Core-owned with
  `data_len < Market.size`):
  - r16 faults (`AccountDataTooSmall`, a runtime error rather than a program code), and the transaction fails.
  - dae6a4c succeeds with payout 0 or cap 0.
  - This is a fail → success change. The new success is exactly what the theorems already promised.
- **Everything else** gets the same values, the same `require` order and the same error codes.
  - Withdraw: the guard is evaluated at the same point (after `exitCapLimit`). `eligible` covers the same owner and
    length tests. The magic / marketId / cash order is unchanged.
  - Request: the only error inside the branch is `navQuote`'s checked add, which is unchanged.
  - The RequestWithdraw and CancelWithdraw rewrites into `Query.Update` and `RecordAction` landed before 20b21d9
    (r16 → 20b21d9). REVIEW-40245d6 (request) and REVIEW-483c8ae (cancel) record them as the same order and codes.
    Nothing in dae6a4c moves them.
- **CU:** not measured, because nothing was built. Upstream gives no CU numbers. Structurally, a live-market Withdraw
  runs the same loads. A dead-market Withdraw or Request skips 2 or 3 loads, and the ELF is 32 B smaller than at 20b21d9.
- **ABI:** compatible. Instruction encodings, account lists, account layouts (`Layout.lean` changed imports only) and
  error codes are unchanged, and existing pools and receipts are read the same way. Deploying it still means new ids,
  because the r16 upgrade keys are burned.

## 3. Model (Q3): the gap remains

- `LeanSVM/Verify/World.lean` and `LeanSVM/Runtime.lean` are **not** in `git diff 0de4c33 5a1e7ed`.
- `serializeTx_data_byte_padded` (World.lean:838) still states that every byte in
  `[0, data_len + maxPermittedDataIncrease)` reads back as `byteArrayRead data i`, which is 0 past `data_len`.
- `Query.Fits` (Query.lean:25) is still `off + width ≤ maxPermittedDataIncrease`, independent of `data_len`.
- `Decodes` (Query.lean:53-55) still promises `loadU8` / `loadU32` / `loadU64` = `.ok` at any `Fits` offset.
- The 5a1e7ed `QueryDecode` change only generalises `decode_after` to `decodeSlots` over a slot bundle, for the alias
  work. It does not touch the byte semantics.

**Consequences.**
- Every withdraw row is `stmt_same` across the fix, and `marketCash_run` (AbstractInsuranceSpecs.lean:15) is a pure
  value equation. Its docstring says "returns zero without evaluating any market field", but the statement cannot say
  that, because model loads never fail. The model cannot tell the guarded handler from the unguarded one.
- An unguarded read anywhere else, such as the vault and reward rows above, would still verify.
- Upstream's own doc says so (PROOFS "Direct account mapping": "These executions do not discharge the binary runtime
  obligations").
- The only evidence at the ELF level is upstream test 75 on `mainnet_svm()` (`svm-runner/src/main.rs:2142`, 258 features
  incl. `virtual_address_space_adjustments` and `account_data_direct_mapping`). It covers data lengths 0, 1,
  `MKT_MARKET_ID+7` and `MKT_SIZE-1` (`boring_tests.rs:15157-15186`). **We have not reproduced it.**

So the proofs now match mainnet for these two handlers only because the program no longer exercises the gap.

## 4. Queue histories (Q4, #229 residual)

**Dispatch level (lean-svm 5a1e7ed `StrictInput.Prefix n`).** `Prefix n` is `AgaveTxBounds` plus `Nodup` of the **first
n keys only**. `Prefix.ofLocal` derives it from any `LocalTxSetup`. The following now take `Prefix 4` / `Prefix 2`:
- `request_forward`, `request_verified`, `request_refines`, `request_checked`, `request_dispatch`, `price` and
  `request_enabled`;
- `cancel_verified`, `cancel_refines`, `cancel_checked` and `cancel_record`.

So the REVIEW-20b21d9 residual is **closed at the dispatch level**. That residual was a key reappearing at a trailing
index, including a trailing copy of the owner or fee payer. `request_forward`'s `wr` is now `metaIsWritable RM receipt`
(any occurrence is writable). That is implied by `q.receipt = true`, so it is a weaker premise.

**History level.** `Action.cancel` / `Action.request` (P6R:1034), `cancel_safe` (:1081), `request_safe` (:1110),
`replace` (:1160) and `insurance_{request,cancel}_refines` (:903 / :935) now range over any `flags : QueueShape`, with
two new premises:
- `wr : flags.receipt = true`;
- `Extras` (P6R:972): every *other* writable account has nonzero lamports. This is vacuous at the default shape. Receipt
  funding is derived from the ledger.

So "wallet transactions" are covered for distinct keys: the owner as a writable fee payer, any signer list, and extra
accounts.

**Not covered:**
- The history constructors still take `LocalTxSetup`, which requires all keys distinct. Trailing aliases inside a history
  are therefore covered only by the dispatch theorems.
- The ExitStep forms `ins_buf_cancel_exists`, `ins_buf_request_withdraw_exists` and
  `ins_buf_cancel_and_rerequest_exists` still take `LocalTxSetup` plus `Funded`.
- The other #229 items are unchanged: histories are queue-only (no deposit, withdraw, close, payout, Core or vault step),
  single-slot, and `Safe` is assumed at the start rather than derived from genesis.

## 5. Ledger (Q5)

The checker found 26 rows (11 changed, 15 missing-unreviewed). For every pin, the indexer diff 20b21d9 → dae6a4c
(`stmt` / `ctx` / reachable defs) is listed below. **0 restored, 0 weakened.**

| Group | Rows | What moved | Verdict |
|---|---|---|---|
| Withdraw backward | `TypedInsuranceSpecs.{combinedInsTrace_refines_insPoolTrace, compiled_buffer_pool_withdraw_cpi_op25, compiled_insWithdraw_refines_insPoolStep, compiled_withdraw_consumes_pending, compiled_withdraw_exact_payout, compiled_withdraw_timer_gate, withdraw_exact_payout_nonzero, insuranceModule_withdrawK_payout_requires_live_matching_marketId}`, `TypedInsWithdrawMinPayout.handleWithdrawK_minPayout_enforced` (9) | Pins are `stmt_same` / `ctx_same`; the reachable defs `handleWithdrawK` and `marketCash` moved. `marketCash_run` equals the old condition's value. The rows are success-conditional, so they were sound for the old binary too. | Kept (EQUIVALENT / STRONGER) |
| Request backward | `compiled_requestWithdraw_locks_timer` (×2), `compiled_requestWithdraw_requires_delay`, `compiled_requestWithdraw_live_binds_marketId`, `insuranceModule_requestWithdraw_mismatched_marketId_zero_cap` (5) | `quote` moved (nested branch, same value). Statements are identical; only the proofs gained `all_goals`. | Kept |
| Index over-approximation | `compiled_cancelWithdraw_resets_start_slot` (×2), `compiled_withdrawInsurance_ins_buf_laws` (×2), `compiled_core_liveOp_tracked_market_ins_buf_laws`, `mktInsStepLaw_of_repayRecord` (6) | The only change is the insurance `handleWithdrawK` / `marketCash` reached through shared Kit lemmas. Their own program, pin and statement are unchanged. | Kept |
| `op14_startWindDown_constructive` | 1 | Statement identical. The section ctx gained a `marketInput` notation. `windDown_verified` is now public and covers any metas or signers with `0 < length` (a stronger helper). | Kept |
| `TypedCertifiedInsuranceModule.entry_ok_iff` | 1 | `certified_insuranceModule_withdraw_sound` statement identical. ELF re-pinned to 27,944 B / `2e5dab47…`. | Kept (EQUIVALENT) |
| Queue dispatch | `ins_requestWithdraw_dispatch_exists`, `handleRequestWithdrawK_exists`, `ins_cancel_dispatch_exists`, `ins_cancel_request_exists` (4) | The pins' statements changed only `LocalTxSetup` → `Prefix 4/2` and `wr` → `metaIsWritable`. Both are weaker premises, so the statements are stronger. | Kept (STRONGER / SUBSUMED-HELPER). Reason records the SIMD-0460 note below. |

**SIMD-0460 classification (per the coordinator's rule).** `RequestReady` does not require a live market: `stale_cap`
(IC:122) gives `exitCap = 0` on a closed, short or mismatched market. Two old claims therefore predicted success where
the r16 / 20b21d9 ELF faults on mainnet (by source; not reproduced by us):
- the success claim on a reaped or short market in the 3 request-side rows (`ins_requestWithdraw_dispatch_exists`,
  `handleRequestWithdrawK_exists`, `ins_cancel_request_exists`). `ins_cancel_dispatch_exists` never reads the market,
  so the note does not apply to it;
- the 1fe22d9 `ReqHyps` `reqLive = false` case.

These are **"old row unsound vs mainnet (SIMD-0460)"**, not WEAKER. They are recorded in the row reasons under the
existing accepted verdict, since the checker has no separate token for this.

**Refreshed WEAKER reasons.** The 7 queue-history WEAKER rows now say:
- the #229 shape part is closed for distinct keys (flags + `Extras`);
- `LocalTxSetup` remains;
- queue-only / single-slot / `Safe`-at-start remain.

They stay WEAKER.

**6891075 (proof-only).**
- `Payment` loses its three assumed `CallerSlotCert` fields.
- `dispatch_paid` loses its assumed `cpiBaselineMem` / `cpiBaselineSlots` premises. It takes `layout : CalleeEntry s specs
  9` instead.
- `linked_paid` derives that layout from the marshal, `res : resolveCpiInfos … = some resolved` and the key `Nodup`. Its
  only caller, `invoke`, already has both.
- `marshal_default` is deleted, and nothing references it.

Assumptions are derived rather than assumed, so the change is stronger. lean-svm `CalleeEntry.of_marshal`
(980cd3c `CalleeEntry.lean:21`) derives `base`, `slots` and the caller privileges from the marshal; the rest of
0de4c33..980cd3c was read as a stat only. No ledger row pins these declarations.

Ten WEAKER payment rows (the `*_payment_exists` and `*_end_to_end` insurance / buffer rows) listed "Payment = 3
CallerSlotCert" as a MID residual. Their reasons are refreshed to say those fields are now derived. They stay WEAKER:
`Checks` (23 fields) and the per-CPI-wire-state `DebitInputs.accounts` obligation are unchanged.

**LOC.**
- Verify: 42,697 (20b21d9) → 42,682 (6891075, −15) → **42,752** (dae6a4c, +70). Net +55, which is 2,752 over the 40K goal.
  README states 42,752.
- Implementation: README still says 13,114. Our `wc -l` over non-Verify `Percolator/**/*.lean` gives 13,139 → 13,144
  (+5, all in IM). The two counts are not reconciled.

**Forbidden constructs.** There is no `sorry` / `axiom` / `admit` / `native_decide` / `implemented_by` / `extern` /
`unsafe` in the added lines.

## 6. Verdict and asks

1. **#234:** the program half and the svm-runner half (live feature set) are done. The model half (#234 Fix item 2) is
   **not** done, so #234 should stay open for the model, or be split. The ask, phrased as an issue if upstream splits it:
   - **Title:** lean-svm: loads past `data_len` succeed in the model but fault on mainnet (SIMD-0460 / direct mapping).
   - **Lost user guarantee:** the proofs cannot show that a handler never reads past `data_len`. Any unguarded read of a
     closable account verifies while the ELF faults. At dae6a4c no user-reachable instance remains (§1), so this is
     proof-trust, not money.
   - **File:line:** lean-svm `LeanSVM/Verify/World.lean:838` (`serializeTx_data_byte_padded`), `LeanSVM/Verify/Query.lean:25`
     (`Fits`) and `:53-55` (`Decodes`), and `LeanSVM/Runtime.lean` (the growth window).
   - **Ask:** model the readable data region as exactly `data_len` bytes, with growth only for stores to writable owned
     accounts. Then `marketCash_run` can state "no market load when ineligible".
2. **(#229)** Keep it open. Remaining items: history constructors on `Prefix` instead of `LocalTxSetup`, non-queue
   Actions, multi-slot, and `Safe` from genesis.
3. **(ours, ops)** r16 wind-down: have LPs burn shares and `CloseReceipt` before the market is closed. After op 19 the r16
   insurance binary strands their receipt rent.

**Distinct-finding check.** There is no new user-money gap. The guard's behaviour change is fail → success with payout 0,
which matches the existing theorems. The vault, reward and Core unguarded loads are error-code-only for honest flows. The
model gap is #234's own item 2, so no new issue is needed beyond keeping #234 open or splitting it.

## Files

- `proof-ledger/REVIEW-dae6a4c.md` (this file).
- `proof-ledger/make_replacements.py`: new section `20b21d9..dae6a4c`, with 26 re-reviewed rows (0 restored, 0 weakened),
  7 WEAKER history reasons refreshed and 10 WEAKER payment reasons refreshed (6891075). That is 43 rows tagged
  `20b21d9..dae6a4c re-review`.
- `proof-ledger/replacements.tsv`: regenerated, with pins at dae6a4c.
