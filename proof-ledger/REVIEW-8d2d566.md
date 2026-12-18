# Proof-ledger review: de890ba → 5ba449b → 8d2d566 (lean-svm c65f8d4 → a0e812a → 91c5254)

This file covers both upstream commits since REVIEW-de890ba. The 5ba449b step is reviewed in full in
`REVIEW-5ba449b.md`, which has its verdicts and remap table. This file summarizes it and reviews 8d2d566 in detail.

- **5ba449b** "Check both insurance request outcomes and the exact cap on live pools" (#232, #206).
- **8d2d566** "Connect the insurance queue and both ELF outcomes to the same contracts" (parent 5ba449b). The commit
  says it "Advances #232, #229 and #206".
- **lean-svm a0e812a → 91c5254**, one commit: 91c5254 "Lift contract success and rejection through both checked ELF ABIs".

```
LEDGER de890ba: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (REVIEW-de890ba)
LEDGER 5ba449b: 21 same, 0 changed, 2 missing-unreviewed, 191 replaced-ok, 546 replaced-WEAKER   (before REVIEW-5ba449b)
LEDGER 5ba449b: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (after REVIEW-5ba449b)
LEDGER 8d2d566: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (before and after; re-pinned at 8d2d566)
```

Date: 2026-12-18. This review is read-only: `git show` / `git diff` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c`
and `/home/ubuntu/build-tree/lean-svm`, plus the ledger indexer. Nothing was built.

Abbreviations: as in REVIEW-5ba449b (`IC`, `FWD`, `P6R`, `AIS`, `HS`), plus `HCe` = lean-svm
`LeanSVM/Verify/HandlerCertified.lean` and `EVA` = lean-svm `LeanSVM/Verify/ExitViewAuto.lean`.

## Result

**5ba449b (summary of REVIEW-5ba449b):**

- RequestWithdraw is a `HandlerContract` instance (`requestContract` IC:119). `request_enabled` (IC:125) holds only
  under `RequestReady` (IC:85: live market plus overflow bounds).
- `Validates` is still hand-written (`validate_request` FWD:412). `request_step` (P6R:845) is bridged via `contract_step`.
- Ledger: `compiled_requestWithdraw_live_binds_marketId` EQUIVALENT → **STRONGER** (two extra conclusion conjuncts),
  and `ins_buf_cancel_exists` keeps its verdict (definitional `cancelFields` refactor). No row restored.
- Verify +69 LOC.

**8d2d566:**

- **(1) ELF lift: instantiated, for CancelWithdraw only.**
  - `cancel_checked` (FWD:344) is the first use of the checked-ELF lift in `Percolator/`, via
    `Contract.Validates.checked_result` (HCe, new).
  - It covers **both outcomes**. Its conclusion is `CheckedResult`: the ELF halts, never traps, and is deterministic,
    with `(retCode == 0) ↔ Enabled` and `machineAccounts` = contract commit on success, or `c.accts` on a nonzero code.
    `agrees` adds: every halting run has the same success bit and the same accounts as `executeChainTxn … dispatch`.
  - **RequestWithdraw has no checked lift.** `validate_request` was not generalized to an arbitrary stack pointer, and
    there is no `request_checked`.
- **(2) Premises of `cancel_checked`: runtime evidence is assumed, not constructed.**
  - `art : CheckedArtifact expectedElfSize expectedSha256Hex` is a parameter.
  - `obs : CheckedCursorRuntimeObligations art InsuranceModule.dispatch lowerPriv x (serializeTxSp …)` is a parameter;
    `lowerPriv` is arbitrary.
  - The remaining premises are `x.ptr = ACC_MEM_LO`, `41 ≤ sp ≤ STACK_MEM_HI`, `sp % 8 = 0`, `S : LocalTxSetup` and `tag`.
  - `git grep CheckedCursorRuntimeObligations` finds no constructor or instance for the insurance ELF. PROOFS.md:1702
    (G6) still states no concrete `CheckedArtifact` or discharged runtime obligations exist for any of the 12 ELFs.
    PROOFS §6.10 (:1097-1104) says so too.
  - What is new and real: no cross-stack agreement premise. Validation runs at the actual entry `sp`, and `stack_input`
    and `execute_words_at` (HS) make the SolanaM proof stack-pointer-generic.
- **(3) Queue refinement now consumes the contract steps.**
  - `insurance_request_refines` (P6R:873) and `insurance_cancel_refines` (P6R:899) take their
    `CompiledPercolator6Step` from `request_step` / `cancel_step` (P6R:887/914), with `Funded.existing` as the
    funding argument, instead of `queue_refines` / `local_rely`.
  - Both gain two conclusion conjuncts: `LedgerFunds c → LedgerFunds y`, and `y.accts = contract.commit …` (the
    exact committed database).
  - `queue_refines` / `local_rely` remain, used only by the vault queue (P6R:763/780).
  - **But the queue refinements themselves have zero consumers**: `git grep` shows only their definitions plus
    PROOFS/README. They still go through `ins_buf_*_exists` (`ExitStep`, so `Funded` + `P.Signed`). `LedgerTrace` and
    `CompiledPercolator6Trace` are untouched, so there is still no trace that threads `LedgerFunds` through companion steps.
- **(4) Contract-step funding is generalized (#229).** `contract_rely`, `contract_step`, `cancel_step` and
  `request_step` now take `ExistingFunded c metas` (EVA:205: every *writable* meta that exists has nonzero lamports)
  instead of `LedgerFunds c`. They return `LedgerFunds c → LedgerFunds next` instead of `LedgerFunds next`.
  - The old statement follows from the new one: the old proof passed `fun k _ => funds.live k` to the same
    `Outcome.protects` slot, so `LedgerFunds c` gives `ExistingFunded`, and then the implication fires.
  - So all four are **STRONGER**: the premise is weaker and the conclusion is the same once `LedgerFunds c` is
    supplied. The step no longer needs global ledger funding to be a six-program step.
- **(5) No legacy statement was weakened.**
  - Statement-level sweep 5ba449b → 8d2d566: 0 gone, 1 new (`cancel_checked`), 7 changed (`contract_rely`,
    `contract_step`, `cancel_step`, `request_step`, `insurance_request_refines`, `insurance_cancel_refines`,
    `validate_cancel`), 0 fingerprint-only. The private `receipt_owned` was deleted; it is unused now.
  - Every changed statement is STRONGER or a generalization. `validate_cancel` is now over any `sp` with
    `StackRoom (entry S sp) 41` and alignment, and the old statement is its `sp := STACK_MEM_HI` instance, exactly as
    `cancel_refines` uses it.
  - No ledger row moved. The checker is green at 8d2d566 with the 5ba449b pins; it was re-pinned at 8d2d566.
- **(6) Rows restorable: none.**
  - `TypedCertifiedInsuranceModule.*` WEAKER rows are withdraw payment existence (`certified_insuranceModule_withdraw_
    {insurance,buffer}_payment_exists`); `cancel_checked` is about cancel, and it is conditional on `art` / `obs`.
  - The `ins_cancel_request_exists` family still has no cancel → re-request composition, and re-request is still
    `RequestReady`-only. Its residual was refreshed.
  - The pool-NAV / buffer / no-dilution rows (#220 Stage 1 checked) need a trace consumer, and there is none.
- **(7) LOC:** Verify 42,419 → 42,488 (5ba449b, +69) → **42,532** (8d2d566, +44) in 101 files. That is now **2,532**
  over the 40K goal, and +365 since 7666726. lean-svm: a0e812a +14 / −1 (HS); 91c5254 +96 / −10 (HCe +59 / −7, HS +37 / −3).
- **No forbidden construct** in either repo's added lines. **No new distinct issue** (§3).

## 1. 8d2d566 detail

**Verify** (+82 / −38 in 2 files: P6R +25 / −16, FWD +57 / −22):

| Item | Where | Change |
|---|---|---|
| `contract_rely` / `contract_step` | P6R:799/815 | `LedgerFunds c` → `ExistingFunded c s.metas`; conclusion `LedgerFunds next` → `LedgerFunds c → LedgerFunds next` |
| `cancel_step` / `request_step` | P6R:830/842 | Same change |
| `insurance_request_refines` | P6R:873 | Step via `request_step S R core token funded.existing`; `+ (LedgerFunds c → LedgerFunds y) ∧ y.accts = requestContract.commit` |
| `insurance_cancel_refines` | P6R:899 | Step via `cancel_step`; same two conjuncts with `cancelContract.commit` |
| `cancel_required` / `cancel_forward` (private), `validate_cancel` | FWD | Run at `entry S sp = {sPre with stackSp := sp}` for any `sp` with room 41 and alignment |
| `cancel_checked` | FWD:344 | ELF lift (above) |

**lean-svm a0e812a → 91c5254:**

| Item | Where | Note |
|---|---|---|
| `machineAccounts` | HCe:28 | Commits machine memory on `retCode = 0`, else `c.accts` |
| `CheckedResult` | HCe:33 | Loaded artifact binding, halts, never traps, deterministic, and `a.Outcome … (retCode == 0) (machineAccounts …)` |
| `Validates.checked_result` | HCe:45 | Generic: `Validates` + (cursor or direct) runtime obligations + `AgaveTxBounds` ⇒ `CheckedResult`, for **both** outcomes. A source error of 0 is normalized to `customBase` |
| `Validates.checked` | HCe:72 | Re-proved from `checked_result` (statement unchanged) |
| `CheckedResult.agrees` | HCe:87 | Any other `Outcome` (for example at the canonical `sp`) has the same success bit and database |
| `stack8/32/64`, `stackKey`, `stack_input`, `execute_words_at` | HS | Stack-pointer-generic input layout and word encoding; `execute_words` is now its `STACK_MEM_HI` instance |

- `CheckedDispatch`, `Compiler/CertifiedAdmissibility`, `World`, `Compiler/*` and `HandlerContract.lean` are untouched
  (`git diff --stat a0e812a 91c5254` lists only HCe and HS).
- **#232 ask 3 (ELF lift) is met in form for one handler.** The lift is generic and covers both outcomes. Its runtime
  premises are G6 / #169, still open.

## 2. Premises

`cancel_checked` (FWD:344-356):

| Premise | Class | Note |
|---|---|---|
| `art : CheckedArtifact expectedElfSize expectedSha256Hex` | **ASSUMED artifact** | No concrete value in Verify (G6) |
| `obs : CheckedCursorRuntimeObligations art dispatch lowerPriv x (serializeTxSp c cm sg ix pid sp)` | **ASSUMED runtime evidence** | Not constructed; `lowerPriv` is arbitrary. It is the only link between machine input `x` and the serialized transaction |
| `ptr : x.ptr = ACC_MEM_LO` | PRE | |
| `room`, `align` | PRE (runtime) | `41 ≤ sp ≤ STACK_MEM_HI`, `sp % 8 = 0` |
| `S : LocalTxSetup c (cancelMetas …)`, `tag` | PRE (tx shape) | Same as `cancel_refines`; any signers, no `Funded` |

`insurance_{request,cancel}_refines` premises are unchanged (`Funded`, `P.Signed`, `RequestReady` + `idle` for request,
plus the view premises). `ExistingFunded` is derived from `Funded` (`Funded.existing`, EVA:208), so the new
conjuncts cost nothing extra.

## 3. Verdict and asks (all fit #220 / #229 / #232 / #206 / #169; no new issue)

- **#232:**
  - ask 1 (generic `Validates`): **not met**. Cancel and request are still hand-validated.
  - ask 2 (retire duplicates): **partly**. The insurance queue no longer uses `queue_refines` / `local_rely`, but
    `ins_buf_*_exists` (the `ExitStep` route) and the contract route both remain, and each refinement now runs both.
  - ask 3 (ELF lift): **met in form** for CancelWithdraw, conditional on G6 runtime evidence.
  - ask 4 (contract → queue / trace): **step level met** for the insurance queue. Nothing consumes the queue
    refinements, and there is still no trace.
- **#229:** advanced. Contract steps need only `ExistingFunded` for the touched writable metas, and they carry
  `LedgerFunds` forward as an implication. That is the right shape to thread through a trace, but no trace does.
- **#206:** opcode 5 now has a total contract (any inputs of the 2-meta shape) plus an ELF lift. Opcode 4 is still
  `RequestReady`-domain only.
- **Docs, minor:** PROOFS §6.10 (:1100-1101) says every halting execution has "the success bit and persistent accounts
  used in the transaction trace". It matches `executeChainTxn`, but no trace theorem consumes `cancel_checked`. The
  surrounding text is accurate about the artifact and runtime premises. Not filed: wording scope.

Asks, in order of leverage:

1. **(#169 / G6) Construct `CheckedCursorRuntimeObligations` and a concrete `CheckedArtifact` for the insurance ELF.**
   Until then `cancel_checked` is a conditional theorem.
2. **(#220 Stage 2 / #229) One trace consumer.** A `LedgerTrace` / `CompiledPercolator6Trace` companion constructor
   fed by contract steps (with `LedgerFunds c → LedgerFunds next`), and one trace theorem using
   `insurance_{request,cancel}_refines`. That is the gate for the pool-NAV / queue rows.
3. **(#232 ask 1) Generic `Validates`.** Every new handler still costs a hand-written forward and backward proof, now
   also stack-pointer-generic.
4. **(#232 ask 2) Retire `ins_buf_{request_withdraw,cancel}_exists` as derived corollaries** of the contract refinements,
   or drop the `ExitStep` route from the queue refinements. Also add `request_checked` (generalize `validate_request` to `sp`).
5. **(#206) Total opcode-4 contract** (live-market / fit checks inside `Enabled`, plus the closed-market cap-0 branch),
   as in REVIEW-5ba449b ask 3.

**#232 status:** ask 3 met in form (one handler, conditional on G6). Ask 4 met at queue-step level (no trace consumer).
Ask 2 partly met. Ask 1 open. No row restored; 546 WEAKER.

## Files

- `proof-ledger/REVIEW-8d2d566.md` (this file) and `proof-ledger/REVIEW-5ba449b.md` (5ba449b detail; this commit
  softens one indexer-artifact sentence, adds the `InsRecKept|Shielded` and `Validates.checked` grep results, and
  notes the first `Validates.checked` use at 8d2d566).
- `proof-ledger/make_replacements.py`: new section `5ba449b..8d2d566`, which refreshes the residual of
  `TypedCancelRequeue.ins_cancel_request_exists`.
- `proof-ledger/replacements.tsv`: regenerated, with pins at 8d2d566 (only that row's reason and `reviewed_at` differ
  in content).
