# Proof-ledger review: 483c8ae → d1a497b (lean-svm 094a37f → 643880a)

This review covers one upstream commit:

- **d1a497b** "Carry insurance queue outcomes through funded ledger histories" (#232, #229). Parent 483c8ae.
  lean-svm 094a37f → 643880a ("Derive the external ledger step from a local contract outcome":
  `HandlerContract.lean` +19 / −11, `HandlerLedger.lean` +36 / −2).

```
LEDGER 483c8ae: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (REVIEW-483c8ae)
LEDGER d1a497b: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (before this review)
LEDGER d1a497b: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (after; 8 WEAKER reasons refreshed)
```

Date: 2026-12-18. This review is read-only: `git show` / `git diff` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c`
and `/home/ubuntu/build-tree/lean-svm`, plus the ledger indexer. Nothing was built.

Abbreviations: as in REVIEW-483c8ae, plus `P6R` = `Percolator/Verify/Promise6ProgCompiledRefinement.lean`,
`CCB` = `Percolator/Verify/PromiseCoreCompiledBridge.lean`, `IC` = `Percolator/Verify/InsuranceContract.lean`,
`HL` = lean-svm `LeanSVM/Verify/HandlerLedger.lean`, `HCo` = lean-svm `LeanSVM/Verify/HandlerContract.lean`.

## Result

**#232 ask 4 / #220 / #229, one line:** the trace-consumer part is met for the Core-free queue ops; the rest is still
open. REVIEW-8d2d566 / REVIEW-483c8ae asked for "one trace theorem using `insurance_{request,cancel}_refines`" on a
`LedgerTrace` fed by contract steps. `cancel_safe` and `request_safe` are that consumer: each takes an **arbitrary**
`LedgerTrace` prefix and appends **one** enabled insurance Cancel or Request to it. They carry `LedgerFunds` and `w.Inv`
from the trace start, and they derive receipt funding instead of assuming `ExistingFunded`. What remains open: no
theorem composes them (no cancel → request → withdraw), the six-program `GlobalSafe` is a premise on the current state
rather than derived from `start`, and Core-CPI companions still cannot enter the history.

- **(1) What is new (P6R +115 / −15).**
  - `Appends w c next` (P6R:833): for every `LedgerTrace w start log c` with `LedgerFunds start`, the chain
    `next` extends the history as `log ++ [⟨.idle, c, next⟩]`.
  - `local_step` (P6R:836) is the generic step for any `HandlerContract` whose call tree has **no** foreign subcall
    (`localOnly : ∀ k, s.program ≠ k → a.Foreign k s.program`). It gives the old `contract_step` pair plus `Appends`.
    The extension uses the **`external`** constructor of `LedgerTrace` (CCB:130). The premise
    `AgaveExternalIxStep` comes from the new lean-svm `Outcome.external` (HL), and `reapLedger next = next` comes from
    `LedgerFunds.reap_eq` (HL).
  - `cancel_step` (P6R:856) and `request_step` (P6R:870) now go through `local_step`. Both outcomes, committed and
    rejected, gain `Appends`. `insurance_{request,cancel}_refines` (P6R:901/927) add `Appends w c y` to their
    conclusion.
  - `receipt_funded` (P6R:957, private) proves `Funded c ms` from `LedgerFunds c`, the receipt size, and "only the
    receipt is writable".
  - `QueueSafe` (P6R:972) is `LedgerTrace w start (log ++ [step]) next ∧ LedgerFunds next ∧ w.Inv next ∧
    GlobalSafe rules auth₀ cap (insuranceView s next pool keys)`.
  - `safe_edit` (P6R:977, private) gets `w.Inv next` from `typedChainTrace_preserves_globalInv (core_wave_handlers w)`
    over the extended typed trace. It gets `GlobalSafe` by applying `percolator6_global_safety` to a one-step `Star`
    (or reuses it unchanged when the view did not change).
  - **Head theorems:** `cancel_safe` (P6R:990) and `request_safe` (P6R:1011). Their conclusions are `QueueSafe … c y`
    plus `(recOf y receipt).pending = 0` for cancel, or `recOf y receipt = requested c pool mkt ix (recOf c receipt)`
    for request.
- **(2) Which steps.**
  - **Prefix: any `LedgerTrace` interleaving** (CCB:126-142). That covers `idle` (account database unchanged), any
    `external` program `ext ≠ w.progId` under `AgaveExternalIxStep` (SPL Token with the native-accounting and survival
    side condition; any other program, companion or foreign, only when its effect fits the external owner rule, which
    in practice means it makes no Core-account write), and direct Core live ops (`core`, with `bounds`, `policy`, `guard`, `signed`, `run`, `seed` and
    `accounting` per step; `LedgerTrace.handler` CCB:168 derives `accounting` for DirectOp / TokenOp).
  - **Not representable:** companion transactions that CPI into Core and change Core accounts, such as insurance
    Deposit and Withdraw. `LedgerTrace` still has no companion constructor, and `Outcome.external` needs `localOnly`.
  - **Appended step: exactly one** insurance CancelWithdraw or RequestWithdraw, and only the enabled outcome for the
    `*_safe` theorems. Rejected attempts get only `Appends` via `cancel_step` / `request_step`, which still assume
    `ExistingFunded`.
  - The step is logged as `.idle`. The log does not record that it was an insurance op.
- **(3) Premises of the head theorems.**

  | Premise | `cancel_safe` | `request_safe` | Class |
  |---|---|---|---|
  | `hist : LedgerTrace w start log c` | yes | yes | trace (any interleaving above) |
  | `initial : LedgerFunds start`, `inv : w.Inv start` | yes | yes | **Inv** (start state only) |
  | `safe : GlobalSafe rules auth₀ cap (insuranceView s c pool (receipt :: rs))` | yes | yes | **MID** (current state `c`; `s : W` free, no `Percolator6ChainRel`; `rs` caller-selected) |
  | `core : pid ≠ w.progId`, `token : pid ≠ splTokenProgId` | yes | yes | CFG |
  | `S : LocalTxSetup c (cancel/requestMetas …) sg ix pid` | yes | yes | PRE (tx shape, distinct keys) |
  | `signed : P.Signed sg`, `auth : owner ∈ sg` | yes | yes | PRE |
  | `tag` = 5, `own`, `size`, `magic`, `mine` on the receipt at `c` | yes | via `R` | MID |
  | `R : RequestReady c pid pool receipt owner mkt ix` (IC:78: pool owner / size / magic, `market = mkt`, delay > 0, `totalShares > 0`, receipt fields, `0 < ixReq ≤ shares`, **live market owned by `pool.core` with magic and matching `marketId`**, `navFit`, `capFit`) | — | yes | MID |
  | `idle : (recOf c receipt).pending = 0` | — | yes | MID |
  | `cover : (insuranceView s c pool rs).iQueued + shares ≤ totalShares` | — | yes | MID (over the selected `rs`) |
  | `ne : pool ≠ receipt`, `other : receipt ∉ rs` | yes | `other` | PRE |

  `ExistingFunded` / `Funded` is **no longer a premise** of the `*_safe` theorems (`receipt_funded`).
- **(4) What is carried across steps.**
  - `LedgerFunds` and `w.Inv` (Core's invariant) are carried from `start` across the whole prefix and the new step,
    using head-state premises only. This part is a real trace consumer.
  - The six-program `GlobalSafe` is **not** carried across the prefix. It is a premise at `c` and is preserved over
    the one queue step. `insuranceView` overrides only `iShares` (pool `totalShares`) and `iQueued` (the sum of
    `pending` over the caller's `receipt :: rs`). Every other field of `s` is free and never tied to the chain. So
    the chain content of the safety conclusion is `iQueued ≤ iShares` on the selected receipts, plus `pending = 0` or
    the `requested` record.
  - No theorem re-establishes `safe` after an intervening Core, vault, insurance Deposit or insurance Withdraw step.
    Chaining two queue ops therefore needs `GlobalSafe`, `LocalTxSetup` and (for request) `RequestReady` re-supplied at
    the intermediate state.
- **(5) CoreRely / StepScope.funds: neither removed.**
  - `CoreRely` is still discharged by `contract_rely` (P6R:801) only for contracts with no Core or SPL call. It is
    still a premise for the CPI companions (P6R:471/519/524; `Promise6ProgRg.lean:162`; PROOFS G2 "#220 Stage 2").
    The new route avoids it by entering the history through `external`, not through `CompiledPercolator6Step.companion`.
  - `StepScope.funds` is untouched. `LedgerTrace.handler` (CCB:179) already derived it before this commit.
  - `ExistingFunded` remains a premise of `local_step`, `contract_step`, `cancel_step` and `request_step`. Only the two
    `*_safe` theorems discharge it.
- **(6) Composition.** `cancel_safe` / `request_safe` consume `insurance_{cancel,request}_refines`, but
  `git grep cancel_safe request_safe QueueSafe` finds nothing beyond their own definitions (P6R:972-1018). No theorem
  composes them: there is no cancel→request, request→withdraw or cancel→requeue→withdraw theorem.
- **(7) ELF: unchanged.** No program file and no `TypedCertified*` file was touched. The lean-svm bump touches no
  `Compiler/*`.
- **(8) LOC.**
  - Verify 42,437 → **42,537 (+100)** in 101 files. That is now **2,537** over the 40K goal. PROOFS.md agrees.
  - Percolator docs change +106 / −100.
  - lean-svm +55 / −13 (`Outcome.keep_credit` factored out of `Outcome.protects`; new `Outcome.external`;
    `LedgerFunds.reap_eq`).
- **(9) No forbidden construct** (`sorry` / `axiom` / `admit` / `native_decide` / `implemented_by` / `extern` / `unsafe`)
  in the added lines of either repo. The only grep hits are the identifier `external`.

## 1. Ledger rows

No row moved. The checker result is identical before and after (21 / 0 / 0 / 193 / 546).

**Restore test (requeue / queue / S01 rows): none restored.** A restore needs an unconditional head theorem, with
pre-state or Inv-only premises, that implies the old statement. The new head theorems fail this in every case:

| Row(s) | Old statement needs | d1a497b gives | Verdict |
|---|---|---|---|
| `TypedInsCancelRequeueExit.ins_cancel_requeue_delayed_exit_end_to_end`, `TypedInsDelayedExitEndToEnd.ins_delayed_exit_end_to_end`, `TypedInsDelayedExitGenesis.*`, `TypedInsResolvedExit*` (S01) | end-to-end exit with payout (cancel/requeue, delayed, resolved, from genesis with other users) | one-step append, no withdraw or payout, MID `GlobalSafe` / `RequestReady` | WEAKER (kept) |
| `TypedInsDelayedExitMath.compiled_ins_buf_queue_summary` | pool NAV / `InsPoolTrace` / buffer cash over a queue trace | one queue step on a `LedgerTrace`; no NAV, no buffer, no `InsPoolTrace` | WEAKER (kept) |
| `TypedInsNoDilutionStep.full_step_preserves_lp_holding`, `TypedInsNoDilutionTrace.lp_no_dilution_over_full_interleaved_trace` | `LpHolding` and NAV over full interleaved traces | `LedgerFunds` / `w.Inv` over a `LedgerTrace` prefix only; no `LpHolding`, no NAV | WEAKER (kept; reason refreshed) |
| `TypedCancelRequeue.ins_cancel_request_exists` | cancel then re-request existence | two separate one-step appends; the composition is not stated; request is RequestReady-only | WEAKER (kept; reason refreshed) |

**Reasons refreshed** (`make_replacements.py` section `483c8ae..d1a497b`): the 7 pool-NAV / history rows from the
de890ba section (`lp_no_dilution_over_full_interleaved_trace`, `agaveTrace_general_pool_nav`,
`interleaved_agave_module_pool_nav`, `combinedBufTrace_refines_bufferTrace`,
`compiled_core_liveOps_discharge_ins_buf_laws`, `history_pool_nav`, `compiled_core_and_pool_trace_nav`) and
`ins_cancel_request_exists`. Their earlier wording ("cancel_step has zero consumers", "no trace threads LedgerFunds
through companion steps") is now stale: local, Core-free insurance queue steps do enter `LedgerTrace`. All verdicts
stay WEAKER.

## 2. lean-svm 094a37f → 643880a

| Item | Where | Note |
|---|---|---|
| `Outcome.keep_credit` | HCo | Factored out of `Outcome.protects`: a protected account keeps its data and owner, and its lamports never drop. |
| `Outcome.external` | HL | For a contract outcome with no foreign subcalls, a non-SPL program and an unchanged slot, under `ExistingFunded`, it proves `AgaveExternalIxStep s.program …`. This is the bridge into `LedgerTrace.external`. |
| `LedgerFunds.reap_eq` | HL | `reapLedger c = c` for a funded ledger. |

`Compiler/*`, `CheckedDispatch`, `HandlerGuard` and `RecordAction` are not touched.

## 3. Verdict and asks (all fit #232 / #229 / #220; no new issue)

- **#232 ask 4 / #229 (trace consumer): met for the Core-free queue ops; composition still open.** The insurance
  queue contract steps now feed a theorem on the funded ledger history. That theorem carries `LedgerFunds` and Core's
  `w.Inv` from Inv-only start premises across arbitrary `idle` / `external` / direct-Core interleavings, and derives
  receipt funding. It appends one step, no theorem composes it, and its six-program part is a MID premise.
- **#220 Stage 2:** unchanged. `CoreRely` remains a premise for Core- or SPL-calling companions, and the history type
  cannot hold them.
- asks 1–3: unchanged from REVIEW-483c8ae.

Asks, in order of leverage:

1. **(#229) Carry the insurance projection across the history.** Either prove that every `LedgerTrace` constructor
   other than an insurance op leaves `insuranceView` (pool `totalShares`, receipts' `pending`) unchanged, or relate it
   through `Percolator6ChainRel`. Then derive `safe` from `start` instead of assuming it at `c`. Use all receipts of
   the pool, not a caller-selected `rs`.
2. **(#232 ask 4) State the multi-op story.** Give a cancel → re-request → withdraw theorem over a `LedgerTrace`, with
   payout. This needs a companion (CPI-to-Core) constructor in `LedgerTrace`, which is #220 Stage 2.
3. **(#229) Label the step in the log.** Insurance ops are logged `.idle`, so log-indexed facts cannot refer to them.

**Distinct-finding check.** The free `s` / selected-`rs` scope of `GlobalSafe` is new to this ledger. It is a proof-scope
limit, not a user-money flow gap, and it fits #229 (funded histories / projection). No new issue is filed (memory rule:
user-action gaps only).

**#232 status:** ask 4's trace consumer is met for Cancel/Request. `cancel_safe` / `request_safe` append one enabled
insurance queue op to any funded `LedgerTrace` and carry LedgerFunds and Core Inv from the start. Still open: GlobalSafe
is MID, and no theorem composes the ops. CoreRely is unchanged. No row restored; 546 WEAKER.

## Files

- `proof-ledger/REVIEW-d1a497b.md` (this file).
- `proof-ledger/make_replacements.py`: new section `483c8ae..d1a497b`, which refreshes 8 WEAKER reasons (§1).
- `proof-ledger/replacements.tsv`: regenerated, with pins at d1a497b.
