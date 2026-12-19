# Proof-ledger review: 032604b → 4255f5c (lean-svm 955345a → 5196e53)

One upstream commit: **4255f5c** "Pin lean-svm 5196e53, switch CloseReceipt to runNoClock, and add minPayout rejection &
withdraw_zero_checked".

- **Files (10, +146 / −116):** `InsuranceModule.lean` (3 lines: CloseReceipt + a docstring comma), `AISM` (−21: the
  hand `readU32` / `readU64` bit proof replaced by lean-svm `readU32_eq_readU64_toUInt32`), `DFWD` (+55 / −11: close
  re-proof, two new theorems), the lake pin, PROOFS / INVARIANTS / README / ARCHITECTURE / AUDIT_CORE.

```
LEDGER 032604b:  20 same, 0 changed, 0 missing-unreviewed,  201 replaced-ok, 539 replaced-WEAKER  (clean)
LEDGER 4255f5c:  20 same, 0 changed, 19 missing-unreviewed, 192 replaced-ok, 529 replaced-WEAKER (before review)
LEDGER 4255f5c:  20 same, 0 changed, 0 missing-unreviewed,  202 replaced-ok, 538 replaced-WEAKER (after review)
```

Date: 2026-12-19. Read-only: `git show` / `git diff` in `build-tree/read-bec5e1c` and `build-tree/read-lean-svm`
(both fetched), `svm-antt` `src/sBPF/Ins.antt` @ 9026162, the ELF from our autobuild (§1b), the ledger checker and its
selftest. This review compiled no Lean.

**Our autobuild compiled 4255f5c**, but the run was not complete when this review was committed. `build-tree/bc2a0c6/proofs-4255f5c.log`
is at 783/791 (last line 08:25Z), and no `PROOF-EXIT` line has been written yet.
- **Built:** every module this commit touches, each with its Hygiene & Axiom Audit PASSED
  (`[propext, Classical.choice, Quot.sound]`): `InsuranceContract`, `AbstractInsuranceSpecsModel` and
  `PromiseInsBufDelayedExitFwd` (624 theorems, including the two new ones).
- **Log so far:** 0 `error` / `sorry` / `FAILED` lines.
- **Not yet confirmed:** the final exit code.

Abbreviations as in REVIEW-032604b (`DFWD` =
`Verify/PromiseInsBufDelayedExitFwd.lean`, `AISM` = `Verify/AbstractInsuranceSpecsModel.lean`).

## Result

| Question | Answer |
|---|---|
| CloseReceipt (Q1) | `closeAction.run (AccountView.lamports receipt)` → `closeAction.runNoClock` (`slot := 0`). `closeAction.event` now reads the new 4th `Close.event` arg, which is the lamports drained from the target. **Event 54 logs the same value** (the receipt lamports). No behaviour or ABI change |
| ELF (Q1) | **Byte-identical: 29,352 B `d7bb33e1…bca4`**, the same as 032604b and the unchanged upstream pin. Our autobuild of 4255f5c (08:17Z, `--certify-strict`, CERTIFIED) reproduced it |
| AnTT `closeP` | **Still matches.** `Ins.antt:111-130` logs `log5 54 (lam 0) 0 0 0` (the receipt lamports). Checks and their order are unchanged |
| lean-svm (Q2) | 11 commits. Verify: `Close.runNoClock` / `verifyNoClock`, the `Close.event` lamports arg, alias-rejection lemmas, `readU32_eq_readU64_toUInt32`, `CpiUpdate2` non-vacuity witnesses (+577), `HandlerCpiValidate` (+271). Compiler: `SpillCertSynth`, `MachineReplayFast`, kernel-checked replay certificates. **No proof-trust change** (§2) |
| minPayout rejection (Q3) | **Restored.** `handleWithdrawK_rejects_below_minPayout` (DFWD:699) is exactly our REVIEW-677ca71 2b ask: the exact code 515 at dispatch, plus `executeChainTxn` unchanged. Ledger row WEAKER → EQUIVALENT |
| `withdraw_zero_checked` (Q3) | **Yes, this is the ELF link for the zero path** (DFWD:732). Pinned `CheckedArtifact` + the standard `CheckedCursorRuntimeObligations` give `CheckedResult` and machine-halt agreement (return code, and accounts = `executeChainTxn`) whenever `eval` forces `payout = 0` |
| Ledger (Q4) | 19 rows re-pinned (stale only via `closeAction` / `handleCloseReceipt`). **1 restored, 0 weakened** |
| LOC | Verify **45,294 → 45,317 (+23)** (+57 / −34). Program ±0 |
| Asks (Q5) | **Closed:** the fake clock in close, the minPayout `run_error` corollary, the zero-path ELF link, the PROOFS.md overclaims. **Still open:** `verify_cpi` unused on the paying path, #228 gaps for payout > 0, slop |

## 1. Program (Q1)

### 1a. CloseReceipt

- **Before:** `Close.run clock p` binds `slot ← clock`. CloseReceipt passed `AccountView.lamports receipt` as the clock,
  so `slot` = receipt lamports (the "fake clock"), and `event := fun _ lam _ => ⟨54, lam, 0, 0, 0⟩` logged that slot.
- **After:** lean-svm `Close.run` calls `u.event a slot b lam`, where `lam ← AccountView.lamports (p.slot u.target)` is
  the amount it is about to drain. `runNoClock = run (pure 0)`, and
  `closeAction.event := fun _ _ _ lam => ⟨54, lam, 0, 0, 0⟩`.
- **Same value:** both are reads of `receipt.lamports` before any store (`read` / `compute` are pure, and the stores
  come after `lam`). The owner still receives `dstLam + lam` (`checkedAdd64`), the receipt is set to 0 lamports, and
  its bytes are zeroed and stamped `DEAD`.
- **Proof coverage of the event:** none, before or after. `Close.Performs` / `Written` quantify the event
  existentially, so event 54's argument is established by the bytes (§1b), not by a theorem.
- **ABI:** unchanged (accounts, ix `[3]`, event id 54, arg positions).
- **Other:** the `depositMintShares` docstring `;` → `,` is a comment-only change.

### 1b. ELF

| | Size | sha256 | Source |
|---|---|---|---|
| 032604b | 29,352 B | `d7bb33e107f13d1e366bbfb612ba0a8fa9a19d328720810e5bd19122e98bcba4` | autobuild 07:30Z (copy saved before the rebuild) |
| 4255f5c | **29,352 B** | **`d7bb33e107f13d1e366bbfb612ba0a8fa9a19d328720810e5bd19122e98bcba4`** | `build-tree/bc2a0c6/src/build/insurance_module.so`, rebuilt 08:17:51Z on lean-svm 5196e53. `elf-4255f5c-strict.log`: translation / lower / opt (191 steps) / refinement CERTIFIED, `ELF-DONE` |

**`cmp` of the two files: identical**, so the objdump diff is empty.
- **Why the bytes did not move:** the compiler already emitted the old `AccountView.lamports receipt` clock read and
  the `lam` read as the same code as the new single read.
- **`CodeGen` refactor:** did not move these bytes.
- **Upstream pin** (`TypedCertifiedInsuranceModule:13-14`, unchanged): correct, so `close_checked` /
  `withdraw_zero_checked` instantiate on the real binary.
- **Deployment:** r16 mainnet still runs 85709e4 (`6602dad3…`, 28,056 B).

## 2. lean-svm 955345a → 5196e53 (Q2)

| Area | Change |
|---|---|
| `QueryClose` | `event` gains the drained-lamports arg; new `runNoClock`, `verifyNoClock`, `disabled_of_eval_err`, `disabled_of_alias`, `reject_alias`, `reject_alias_keys`, `reject_alias_txn` (#232) |
| `QueryUpdate` | new `outcome_rollback_of_disabled`, `disabled_of_except_err`, `disabled_of_eval_err`, `reject_alias`, `reject_alias_txn` |
| `QueryCpiUpdate` (+50) / `QueryCpiUpdateWitness` (+577) | `CpiUpdate2.Bounded` docs; non-vacuous local / CPI witnesses and an unguarded-#235 witness (`c8a797d`) |
| `HandlerCpiValidate` (+271) | new file; `splTransfer` refined to `splTokenTransferV1` (`b287cd6`) |
| `Runtime` / `World` | `u32_or_shl32_toUInt32`, `readU32_eq_readU64_toUInt32`, `byteArrayReadU32_eq_u64_toUInt32` |
| `Hygiene` | `autoCloses` memoised per environment |
| Compiler | `SpillCertSynth` (fixed-point spill-cert synthesiser, `--check-spill`), `MachineReplayFast` + mirrors (shares the CodeGen emitter), kernel-checked `FullCursorReplayCertificate` for example shapes, looping helper walks (#110); `CodeGen` refactor |

**Trust.** Checked against the full diff: `CpiUpdate2.Bounded` changed in its docstring only (no definition change).
`splTransfer` → `splTokenTransferV1` adds refinement theorems (`CpiWriteback.of_splTokenTransferV1`,
`splTransfer_apply_*`) and leaves the `Contract.splTransfer` model unchanged. The only removed `def`s are in `CodeGen`
(moved to the shared emitter) and `Hygiene.autoCloses`. `CheckedArtifact` / `CheckedCursorRuntimeObligations` are
untouched. The `+` lines of `git diff 955345a 5196e53 -- LeanSVM` add no `axiom` / `sorry` / `admit` /
`native_decide`. The only `unsafe` / `implemented_by` additions are in `Verify/Hygiene.lean`: the `autoCloses` cache
keyed by `ptrAddrUnsafe` environment equality (meta level). That code can affect only the hygiene audit's existential
check, not kernel-checked statements or axioms. The `CodeGen` refactor is the one change that could move bytes; see
§1b for whether it did for this program.

## 3. New theorems (Q3)

### 3a. `handleWithdrawK_rejects_below_minPayout` (DFWD:699): restored

- **Premises:** `Prefix 10`, tag 2, `9 ≤ ix.size`, `withdrawQuery` eval `= .ok v`, and
  `withdrawComputeEval v c.slot = .error minPayoutNotMet`.
- **Conclusion:** `∃ t, dispatch = .err 515 t` ∧ `executeChainTxn … = c`.
- **The premise is the old one in Except form.** 515 is thrown only by `withdrawGatesEval`'s first check
  (`payout < minPayout`, where `minPayout = ix[9..17]` when `ix.len = 17`, else 0). That check runs only after the
  cooldown, cap and `mulDiv` steps succeed. `withdrawQuery` success plays the role of the old `WithdrawPreconditions`.
  Any pool kind, any queue / cash mode.
- **The conclusion vs the old one** (any `SvmState`, handler level, frame on account memory and high stack): the new
  one gives the exact code at dispatch level and whole-chain rollback, scoped to the serialized `Prefix 10` tx. For
  users that is equal or stronger.
- **Proof:** `CpiUpdate2.run_error` + `withdraw_bounded` + `withdraw_route` + `fwd_clock_of`, as we asked.
- **Caveats (not weakenings):** the `executeChainTxn … = c` conjunct is definitional once dispatch errs. The premise is
  the model-level `withdrawComputeEval = .error 515`, not an unfolded `wdPayNat < minPayout`. The old in-memory
  "no account write before the reject" frame is not restated; on-chain the failed tx rolls back anyway.
- **Ledger:** `TypedInsWithdrawMinPayout.handleWithdrawK_rejects_below_minPayout` goes WEAKER → **EQUIVALENT**.

### 3b. `withdraw_zero_checked` (DFWD:732)

- **Premises:**
  - `art : CheckedArtifact expectedElfSize expectedSha256Hex`, the pinned 29,352 B ELF;
  - `obs : CheckedCursorRuntimeObligations …`, the same runtime assumption as `close_checked` / `request_checked` /
    `cancel_checked` (PROOFS: "The ELF transfer still assumes …");
  - stack room and alignment;
  - `zero : eval ok → payout = 0`.
- **Conclusion:** `Contract.CheckedResult`, and for every halting machine run, `retCode == 0 ↔ dispatch succeeded`
  and the machine accounts equal the `executeChainTxn` accounts.
- **This is the zero-path ELF link we asked for.** It covers the #234 reaped market and zero-payout instant pools.
  Positive payouts still lack one, since there is no `verify_cpi` instance.

### 3c. PROOFS.md

- "zero account reads in `withdrawAfter`" is gone. PROOFS:1611-1614 now says `writeInsPoolPdaSeedsD` loads `pool+152`
  and seed bytes outside `CpiUpdate2.Bounded`. **Closed.**
- `withdraw_zero_*` is now scoped to "zero-payout instant pools; positive-payout instant and queued pools await
  `CpiUpdate2.verify_cpi`" (PROOFS:1626-1627). **Closed.**

## 4. Ledger (Q4)

- **Before:** 19 missing-unreviewed: the 10 payment rows, the close / request / cancel rows and `entry_ok_iff`.
- **What changed:** I ran `explain_tdeps` 032604b → 4255f5c for every pinned replacement. **Only `closeAction` and
  `handleCloseReceipt` changed.** Statement text and ctx are identical except `close_verified`, where
  `Written cargs (receipt lamports)` became `Written cargs 0`. `closeQuery` / `compute` / `closeWrites` ignore the slot,
  so the two are equal.
- **Verdicts:** all 19 kept. The 10 payment rows stay WEAKER on the e0db2ac residual, and the `entry_ok_iff` pin is
  unchanged.
- **Restored:** `handleWithdrawK_rejects_below_minPayout` (§3a).
- **After:** **20 same, 0 changed, 0 missing-unreviewed, 202 ok, 538 WEAKER**. The selftest passes.
- **Files:** `make_replacements.py` (new section "032604b..4255f5c") and `replacements.tsv` (regenerated at 4255f5c).
  `ledger.tsv` is unchanged.

## 5. Asks and comments (Q5)

| Ask (REVIEW-362edcb / 677ca71 / 032604b) | Status |
|---|---|
| Fake clock in close (receipt lamports passed as `slot` and logged as such) | **Closed** (`runNoClock` + the `Close.event` lamports arg) |
| 2b: `run_error` corollary restoring the minPayout rejection | **Closed** (§3a); ledger row restored |
| ELF link for the zero-payout withdraw path | **Closed** (`withdraw_zero_checked`) |
| PROOFS.md overclaims | **Closed** (§3c) |
| `verify_cpi` / `ledger_cpi` / `protects_cpi` unused; `after_ok` neither discharged nor assumed | Open |
| #228 gaps 1 (instant pools with payout > 0) and 3-6 | Open |
| Slop: duplicated `withdrawQuery` unfolds, hand Scalar triples, `satAdd64_toNat` proved twice, `depositNavOfRun` hand peels, unused `satAdd64_ge_left`, WFWD:327 docstring | Open. AISM's hand bit proof is now a one-line lean-svm lemma (−21) |
| Op 2 error precedence vs AnTT | Unchanged (Op 2 untouched) |

### #232 (suggested)

> 4255f5c (lean-svm 5196e53):
> - **Close fake clock: fixed.** CloseReceipt runs `closeAction.runNoClock`, and event 54 takes the drained lamports
>   from the new `Close.event` arg. The logged value is the same (the receipt lamports). The ELF is byte-identical (29,352 B `d7bb33e1…`, our rebuild on 5196e53), so the pin stays valid.
> - **2b: done.** `handleWithdrawK_rejects_below_minPayout` (`PromiseInsBufDelayedExitFwd.lean:699`) gives the exact
>   515 at dispatch plus chain rollback via `CpiUpdate2.run_error`. Our ledger row is restored.
> - **Zero-path ELF link: done** (`withdraw_zero_checked`, :732). The PROOFS.md overclaims are fixed.
> - **Still open:**
>   1. The paying path is not on `CpiUpdate2.verify_cpi`, so `after_ok` / `after_req` are neither discharged nor
>      assumed.
>   2. The duplicated `withdrawQuery` unfolds, the hand Scalar triples, and `satAdd64_toNat` proved twice remain.
>   3. Event 54's value is not in the `Close` contract: `Performs` / `Written` quantify the event existentially.
>
> (Review: percolator-cli proof-ledger/REVIEW-4255f5c.md.)

### #228 (suggested)

> 4255f5c: the zero-payout path now has an ELF-level theorem (`withdraw_zero_checked`), covering reaped markets and
> zero-payout instant pools. Gaps 1 (instant pools with payout > 0) and 3-6 are unchanged, and the 10 payment rows stay
> WEAKER.

## 6. Verdict

1. **Q1.** CloseReceipt drops the fake clock. Event 54 still logs the receipt lamports, and there is no behaviour or
   ABI change. The ELF is byte-identical (29,352 B `d7bb33e1…`, rebuilt locally on 5196e53). AnTT `closeP` still matches.
2. **Q2.** lean-svm adds close / update rejection lemmas, `runNoClock`, CPI non-vacuity witnesses, and compiler replay
   / spill tooling. No proof-trust change.
3. **Q3.** The minPayout rejection is restored (EQUIVALENT), and `withdraw_zero_checked` is the zero-path ELF link.
4. **Q4.** 19 rows re-pinned, 1 restored, 0 weakened: 202 ok / 538 WEAKER. Verify +23 = 45,317.
5. **Q5.** All four named asks are closed. `verify_cpi`, #228 payout > 0 and the slop items remain.

## Files

- `proof-ledger/REVIEW-4255f5c.md` (this file).
- `proof-ledger/make_replacements.py` (section "032604b..4255f5c").
- `proof-ledger/replacements.tsv` (regenerated at 4255f5c).
