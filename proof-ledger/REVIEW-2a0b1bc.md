# Proof-ledger review: fea4a5d → 2a0b1bc (lean-svm 4674001 → 8a5c936), cumulative with fea4a5d

This review covers both functional-contract commits. fea4a5d (Op 14 wind-down) is reviewed in detail in
`REVIEW-fea4a5d.md`. This file reviews the increment and gives the cumulative #232 verdict.

- **2a0b1bc** "Validate owner-authorized insurance cancellation and every receipt byte" (parent fea4a5d). The commit
  says it "Advances #232, #227 and #206".
- **lean-svm 4674001 → 8a5c936**, two commits:
  - 32ebe1f "Lift a sequence of word stores to an exact account image";
  - 8a5c936 "Lift enabled contracts to checked ELF commits and derive output bounds".

```
LEDGER 7666726: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (REVIEW-7666726)
LEDGER fea4a5d: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (REVIEW-fea4a5d)
LEDGER 2a0b1bc: 21 same, 0 changed, 1 missing-unreviewed, 192 replaced-ok, 546 replaced-WEAKER   (before: stale pin)
LEDGER 2a0b1bc: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (after this review)
```

Date: 2026-12-18. This review is read-only: `git show` / `git diff` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c`
and `/home/ubuntu/build-tree/lean-svm`. Nothing was built. The AnTT comparison uses `src/Ins/Promises.antt` from
github.com/aeyakovenko/percolator-rattle (HEAD, read via `gh api`).

Abbreviations:

| Short | File |
|---|---|
| `IC` | `Percolator/Verify/InsuranceContract.lean` |
| `DX` | `Percolator/Verify/PromiseInsBufDelayedExitFwd.lean` |
| `RWD` | `Percolator/Verify/RefineWindDown.lean` |
| `HC` / `HS` / `HCert` | lean-svm `LeanSVM/Verify/HandlerContract.lean` / `HandlerStore.lean` / `HandlerCertified.lean` |

**Result.**

- **Shared or duplicated?** The *machinery* is shared, proved once in lean-svm:
  - `refines` (HC:230);
  - `Validates.of_runs` (HC:212), now used by both handlers;
  - `encode_store` / `encode_data` / `encode_words` (HS:104/231);
  - `words_enabled` (HS:168);
  - the new checked-ELF lift `Validates.checked` / `checked_cursor` (HCert).
- **The refinement proof is duplicated per handler.** `validate_cancel` is backed by two per-handler SolanaM proofs:
  - `cancel_required` (DX:239): backward `svm_symexec` over `handleCancelWithdraw`;
  - `cancel_forward` (DX:263): forward `cancel_exec` / `svm_fwd`.
  - Together these are 86 lines (DX:228-313, including both 1-line wrappers), the same shape and cost as Op 14's `windDown_forward` /
    `windDown_enabled` (RWD:35-137).
  - Two handlers means two hand-written symbolic executions, plus a contract written separately, plus a proof that they
    agree.
  - This is "validate the handler against a contract", not "derive the handler's refinement from the contract".
- **The cancel promise is in the #232 shape and better than Op 14's:**
  - `cancel_enabled` (IC:40) is an iff over the contract with pre-state premises.
  - `cancel_refines` (DX:307) has premises `LocalTxSetup` + tag only: no `Funded`, no `AgavePolicy.Signed`.
  - The scope's signer list `sg` is **arbitrary**. So "compiled success ⇔ the stored owner signs ∧ receipt is
    owned/sized/magic" holds for any signer set, and the committed DB is byte-exact (all five words, every other byte
    and account kept).
  - The metas are still fixed to `[receipt (w), owner]`.
- **Ledger: no row restored or remapped.**
  - One stale pin (`ins_cancel_dispatch_exists` → `ins_buf_cancel_exists`) is re-pinned. Its statement is identical;
    the fingerprint moved through proof dependencies (§3).
  - `ins_cancel_request_exists` stays WEAKER, with its residual refreshed.
- **Verify grows to 42,374 LOC (+107; cumulative +207 since 7666726)** in 101 files, now 2,374 over the 40K goal.
- **lean-svm:** `CheckedDispatch`, `CertifiedAdmissibility`, `World` and `Compiler/*` are untouched. `HCert` *imports*
  `CheckedDispatch` and adds an ELF lift (§4).
- **No forbidden construct and no new distinct issue.** The follow-ups fit #232 (§6).

## 1. What changed

**Verify:**

| File | Δ | Content |
|---|---|---|
| IC (new) | +56 | `InsReceipt` `svm_struct`, `recOf` and `cancelMetas`, moved verbatim from DX. New: `cancelFields slot : Words` (IC:28), the five u64 stores (pending, requestSlot, unlock, exitCap := 0; startSlot := slot). `cancelContract` (IC:33) = `seq (signed owner) (seq (require (size ∧ magic ∧ stored owner = owner)) (words receipt fields))`. `cancel_enabled` (IC:40): Enabled ↔ owner ∈ sg ∧ owned ∧ size ∧ magic ∧ stored owner |
| DX | +94 / −39 | `cancel_exec` (DX:131) gains a conjunct, `t.mem = (writeWords dp 0 w fields).mem` (internal, strengthening). New private `cancel_input` / `cancel_required` / `cancel_forward`, then `validate_cancel` (DX:300) and `cancel_refines` (DX:307). `ins_buf_cancel_exists` (DX:315) has the same statement and is re-proved via `cancel_enabled` + `cancel_forward` |
| RWD | +11 / −15 | `validate_windDown` now uses the shared `Validates.of_runs` instead of a local `by_cases` |

**lean-svm 4674001 → 8a5c936** (+222 / −18; only `Verify.lean`, HC, HS and HCert):

| Item | Where | Note |
|---|---|---|
| `Validates.of_runs` | HC:212 | Validator from necessity (success ⇒ Enabled) + constructive run (Enabled ⇒ ok ∧ Encodes) |
| `replaceData`, `encode_data` | HS:94, :104 | Any known new data image of one slot ⇒ `Encodes`. `encode_store` is re-proved through it |
| `Words`, `words`, `Fits`, `words_enabled`, `writeWords`, `encode_words` | HS:159-231 | A u64 word-store sequence as a contract, its enabledness, and its byte-exact encoding from the machine-side `writeWords` |
| `commit_bounds`, `Validates.checked`, `Validates.checked_cursor` | HCert (new, 67 LOC) | Enabled + Validates + checked-ELF runtime obligations ⇒ the certified ELF execution commits exactly `a.commit s c` |

## 2. Shared vs duplicated (the coordinator's question)

| Layer | Op 14 (fea4a5d) | CancelWithdraw (2a0b1bc) | Shared? |
|---|---|---|---|
| Contract DSL / `apply` / `Enabled` / `commit` / `Outcome` | HC | HC | **once** |
| Commit / rollback / reaping (`commit_eq`, `refines`) | HC:192/230 | same | **once** |
| Validator assembly | `Validates.of_runs` | `Validates.of_runs` | **once** (since 2a0b1bc) |
| Effect encoder | `encode_store` (1 byte) | `encode_words` (5 words) | **once per effect kind**, generic |
| Contract instance | PWD:15 (2 lines) | IC:33 (3 lines) | per handler (expected: this *is* the spec) |
| Enabled ⇔ pre-state facts | `eligible` (PWD:23, about 10 lines) | `cancel_enabled` (IC:40, about 12 lines) | per handler (expected) |
| **Success ⇒ Enabled** (backward SolanaM) | `windDown_enabled` (RWD:100) via `startWindDown_checked` | `cancel_required` (DX:239), a fresh `svm_symexec` | **per handler, duplicated** |
| **Enabled ⇒ run + bytes** (forward SolanaM) | `windDown_forward` (RWD:48) | `cancel_forward` (DX:263) via `cancel_exec` | **per handler, duplicated** |
| ELF lift | (did not exist at fea4a5d) | `Validates.checked` / `checked_cursor` (lean-svm 8a5c936) | **once**, conditional and success-only; unused by Percolator |

- **Per-handler refinement cost:** about 85-100 LOC each. The "one line per handler" target is met only by the final
  `*_refines` wrappers (RWD:139, DX:307), which are 1-line applications of `Contract.refines`.
- **Old and new forward statements coexist** for both handlers (`op14_startWindDown_constructive`,
  `ins_buf_cancel_exists`). The old ones are now re-proved over the new private forwards, so the bodies are shared
  rather than copied. The backward SolanaM work is new, though, and the legacy backward specs (`startWindDown_effect`;
  `compiled_cancelWithdraw_resets_start_slot`, AbstractInsuranceSpecs:945) are kept.

**A third, unlinked refinement of the same handler.**

- `insurance_cancel_refines` (`Promise6ProgCompiledRefinement.lean:838`, pre-existing, unchanged here) refines the
  same compiled CancelWithdraw into the `OpContract` / `QueueResult` / `InsStep` queue model.
- It consumes `ins_buf_cancel_exists` and still takes `Funded` + `P.Signed`.
- That framework (`OpContractAuto.refines_star`) is the one that reaches traces. The new `HandlerContract` route is not
  linked to it, so CancelWithdraw now has two contract frameworks side by side.
- Bridging `HandlerContract.Outcome` to `OpContract` (or replacing one with the other) is the concrete form of ask 4
  (§6).

**Commit-message claims.**

- **#227 holds only partly.** The "funding separate from authorization" claim holds for `cancel_refines`, which takes no
  `Funded`. But `ins_buf_cancel_exists` and `insurance_cancel_refines` still take `Funded`, and #227's post-state
  `StepScope.funds` / `FundedSite` premises are untouched.
- **#206 is not visibly advanced.** No change addresses the insurance/buffer trace laws.
- **The docs do not overclaim.** PROOFS §6.10, README and INVARIANTS state 42,374 LOC and flag ELF replay as separate.

**AnTT comparison** (`percolator-rattle/src/Ins/Promises.antt:366-405`):

- `cancelC = stepContract cancelChecks cancelEffects` instantiates the generic contract in one line.
- `cancel-tx-frame` comes from the generic `runTx-frame` with no proof of its own.
- `cancel-promise` (about 16 lines) states owner ∈ signers, the five fields and a frame for all other keys, from
  `cancel ix db ≡ ok db'`. It covers arbitrary `ix` (any account keys and signers) on the model.
- The byte-level side is the generic `Serial.runB-refines` (svm-antt), proved once for every contract-built handler. There
  is **no per-handler symbolic execution**, because the handler *is* the contract.
- In Lean, the handler is hand-written `SolanaM` and the contract is a second artifact. Each pair needs a per-handler
  agreement proof (forward plus backward, about 85-100 LOC). That is the structural gap to #232 (1).

## 3. Ledger (Q3, Q5)

- **Stale pin.** `TypedInsCancelExists.ins_cancel_dispatch_exists` → `PromiseInsBufDelayedExitFwd.ins_buf_cancel_exists`
  (STRONGER since 128902b / b238c4d).
  - The statement text is identical.
  - `explain_tdeps` attributes the move to `cancelContract` / `cancelFields` entering the tracked closure. Cause: the new section context (`ctx_fp` changed) declares local notations `cm` / `cs` / `en`, and `en` names `cancelContract`. Proof bodies are not fingerprinted (op14's proof was rewritten at fea4a5d with no pin move).
  - The section's new `open`s (`HandlerContract`, `DoStep`, `LeanSVM.Input`) define none of the statement's identifiers (`LocalTxSetup`, `Funded`, `ExitStep`, `recOf`, `cancelMetas`, `commitTx`), so the statement cannot re-resolve.
  - `InsReceipt` / `recOf` / `cancelMetas` moved verbatim into IC in the same namespace.
  - Verdict kept and re-pinned (5852b7fd1b7b → 388c190a7ee9). The reason now records `cancel_refines` as a stronger
    companion.
- **`TypedCancelRequeue.ins_cancel_request_exists`** stays WEAKER. The cancel half now has a contract refinement; the
  re-request half (RequestWithdraw needs `RequestReady`, a live market) is untouched. Residual refreshed.
- **S09 rows:** unchanged since REVIEW-fea4a5d. Still 33 WEAKER.
- **Remap test.** `cancel_refines` does not give the `ExitStep` / `ProgramAgaveStep` in the old conclusion, so it is
  recorded, not remapped. No row moves verdict.
- **The regenerated `replacements.tsv` was diffed** against fea4a5d's on `old_name`, `new_names`, `verdict` and
  `reviewed_fp`. There is one difference, the re-pin above. 2 reasons changed.
- `check 2a0b1bc` gives 21 / 0 / 0 / 193 / 546.

**Indexer, fea4a5d → 2a0b1bc:**

- **Removed:** none.
- **Added (3):** `cancel_enabled`, `validate_cancel`, `cancel_refines`.
- **Text changed (1):** `cancel_exec` (an added conjunct; internal and strengthening).
- **Fingerprint moved (1):** `ins_buf_cancel_exists` (above).

## 4. lean-svm 4674001 → 8a5c936

- **Changed files:** `LeanSVM/Verify.lean`, HC (+17), HS (+155 / −18) and HCert (+67, new). Nothing else.
  `CheckedDispatch`, `Compiler/CertifiedAdmissibility`, `World` and `Compiler/*` are untouched.
- **HCert gives a generic, conditional ELF lift**, not a closed composition:
  - `Validates.checked_cursor` takes `CheckedCursorRuntimeObligations`, `StackSpAccAgreement`, `AgaveTxBounds`,
    `Validates` and `Enabled`.
  - From these it gives a `CheckedElfExec` whose commit equals `a.commit s c`.
  - It is a success-direction lift only; there is no ELF rejection counterpart.
  - It is stated over `serializeTxWithCpi` / `serializeTxWithCpiSp`. The runtime-obligation and stack-agreement
    premises are not constructed anywhere; PROOFS §6.10 says "Construction of replay evidence remains separate".
  - Percolator does not use it yet (`git grep Validates.checked` at 2a0b1bc returns 0 hits under `Percolator/`).
- **Forbidden constructs:** none were added in either repo. A grep of the added lines for
  `axiom`/`sorry`/`admit`/`native_decide`/`unsafe`/`partial def` returns 0 in each.

## 5. LOC

**Verify: 42,267 → 42,374 (+107)** in 101 files. That is +207 since 7666726, and 2,374 over the 40K goal.

| Change | LOC |
|---|---|
| CancelWithdraw cluster (IC +56, DX +55 net) | **+111** |
| RWD (`of_runs`) | **−4** |

- **Running total for the two contract handlers:** Op 14 +143 (after the RWD −4), cancel +111, against −47 of #231 dedup.
- **Nothing is retired yet.** The contract path is still additive, at about 110–150 LOC per handler.

## 6. Verdict and asks (all fit #232; no new issue)

**On track for #232 in statement shape and generic machinery, not yet in proof economy.**

What is right:

- The contract DSL, commit / rollback / reaping, the validator assembly, the effect encoders and now the checked-ELF
  lift are proved once in lean-svm.
- The promises (`permissionless`, `cancel_enabled`) and the refinement theorems (`*_refines`) have PRE-only premises and
  whole-DB conclusions.
- `cancel_refines` quantifies over arbitrary signers, so it is also an owner-only *safety* statement for that shape.

What is not:

- Each handler still needs a hand-written forward and backward SolanaM proof against its contract (about 85-100 LOC).
- Legacy statements are kept, and nothing consumes `*_refines` (no trace / Inv).
- So Verify grows about 110–150 LOC per converted handler.

Asks, in order of leverage:

1. **Generic `Validates`.** Either generate the `SolanaM` handler from the `Contract` and prove generator ⇒
   `Validates` once (AnTT `Serial.runB-refines`), or provide a tactic or generic lemma that discharges `required` and
   `forward` from a handler written as require / word-store combinators. Without this, the 21 Core + companion handlers
   cost about 2–3K new LOC for store-only handlers alone (CPI and transfer handlers have no encoder yet).
2. **Retire what is subsumed.** For a converted handler, derive the legacy forward theorem from `*_refines` plus a
   generic `Outcome → ProgramAgaveStep` bridge (none exists yet), and drop the legacy backward spec.
   - **Prerequisite:** generalize the fixed `Scope.metas` to any transaction containing the accounts. Otherwise
     adversarial-shape safety, today carried only by the `AgaveTxBounds` backward specs, is lost.
3. **Use the ELF lift.** Instantiate `Validates.checked_cursor` for Core / InsuranceModule so the promise reaches the
   certified binary, and add the rejection direction.
4. **Consumers.** Connect `Outcome` to the trace / `Inv` layer (S09 compositions, S01/S02 exit games). That is what
   would restore ledger rows.

## Files

- `proof-ledger/REVIEW-2a0b1bc.md` (this file).
- `proof-ledger/REVIEW-fea4a5d.md`: the fea4a5d detail (committed earlier on this branch).
- `proof-ledger/make_replacements.py`: new section `fea4a5d..2a0b1bc`, which re-pins `ins_cancel_dispatch_exists` and
  refreshes `ins_cancel_request_exists`.
- `proof-ledger/replacements.tsv`: regenerated, with pins at 2a0b1bc.
