# Proof-ledger review: 38314b3 → 74c779d (lean-svm 5430cfc, unchanged)

One upstream commit: **74c779d** "Simplify InsuranceModule withdrawCompute via Query.Scalar (#232), trim dead helpers,
tighten boring_99".

What changed:
- **Program source:** `Percolator/InsuranceModule.lean` +55 / −177.
- **Verify:** 4 files, +117 / −311.
- **Tests:** `svm-runner/src/boring_tests.rs` +9 / −5 (boring_99).
- **Docs:** `PROOFS.md` / `INVARIANTS.md`, mostly line-number refreshes.
- **Unchanged:** pins, lake manifest, ABI. No `sorry` / `axiom` / `native_decide` added.

```
LEDGER 74c779d before: 19 same, 19 changed, 28 missing-unreviewed, 166 ok, 528 WEAKER
LEDGER 74c779d after:  19 same,  0 changed,  0 missing-unreviewed, 213 ok, 528 WEAKER   (47 re-pinned, 0 weakened)
```

Date: 2026-12-19. Method: read-only `git show` / `git diff`, the checker, an indexer statement / tdeps diff
38314b3 → 74c779d, and our autobuild ELF at 74c779d. **No proofs were compiled here.** Proofs are compile-gated on
`proofs-74c779d`; that autobuild was still running when this was written.

## Result

| Q | Answer |
|---|---|
| 1 Op 2 behaviour | **Identical.** The ELF is byte-identical: autobuild `bc2a0c6/src/build/insurance_module.so` @74c779d (13:19Z) `cmp`s equal to `frozen-032604b/insurance_module.so`, 29,352 B `d7bb33e1…`. The pin is unchanged, and there is no objdump diff to summarise |
| 2 Theorem statements | **None weakened.** 43 of the 44 moved declarations have identical statements. One premise is re-spelled over the same function (`handleWithdrawK_rejects_below_minPayout`). `withdraw_cpi_settled` / `_checked`, `withdraw_zero_*`, `InsExitTrace` / `LedgerTrace`, and the Core debit contract all have identical statements. `delayed_settlement_of_ledger`, `withdraw_enabled` and `withdraw_eval_ok_iff` did not move at all |
| 3 boring_99 | Each site now asserts its exact code: `InvalidAccountData` ×4, `Custom(505)` for Vault Op 4, `Custom(413)` for SubmitBid. **There is still no pre-fix fault control, and still only 0-byte cases** |
| 4 Ledger | 47 rows re-pinned with verdicts unchanged → 213 ok / 528 WEAKER. Verify **48,618 → 48,424 (−194)** |
| 5 AnTT | **No change needed.** svm-antt `InsFull.antt` `withdrawPre` / `withdrawInv` and percolator-antt-core `Ins/Module.antt` `withdrawChecks` still match. The only drift is in 2 comments that name the deleted lean defs |

## 1. InsuranceModule (Q1)

- **Deleted program defs:** `exitCapLimit`, `commitExitQueue` and `marketCash`.
  - At 38314b3 none of them had a program caller (`git grep`): they were used only by Verify lemmas, left over from
    before the CpiUpdate2 port.
  - The live queue gate and commit are the `delay > 0` branch of `withdrawCompute` and `mkWithdrawPlan`'s
    `newPending` / `newReqSlot` / `newUnlock` / `newCap`. Both are unchanged.
  - The live reaped-market guard is `withdrawQuery`, also unchanged.
- **`withdrawComputeRun` is the old run with the helpers inlined by hand.** The old `withdrawCheckCdRun`,
  `withdrawCapRun` and `withdrawGatesRun` were all `@[inline]`. The check order is the same:
  1. cooldown: `checkedAdd64` (overflow), then `cooldownActive`;
  2. if `delay > 0`: 511 `withdrawNotRequested`, 512 `withdrawExceedsRequest`, 513 `withdrawTimerActive`, then the
     cap `mulDiv64`;
  3. live `mulDiv64`;
  4. 515 `minPayoutNotMet`;
  5. if `payout > 0`: writable dex / mkt / dest / vault (`InvalidAccountData`), then `invalidTokenProg`.
- **Eval:** the old hand-written `withdrawComputeEval` and its `*Valid` proofs are replaced by
  `withdrawComputeSpec : Scalar WithdrawPlan`. The proof `withdrawCompute_run_eq` shows that `spec.run` equals the
  run. The eval is fixed by the run (`valid`, and `result` is injective), so the old and new evals are the same
  function.
- **Writes, event and CPI** (`withdrawAfter`, the Core Op 9 / 25 invoke, `log` 53) are not touched.
- **ELF:** confirmed byte-identical, as in the table. The compiler emits code reachable from the entrypoint only,
  so removing the unreachable `@[noinline] exitCapLimit` has no effect on the bytes.

## 2. Proofs (Q2)

- **Moved declarations:** 44 ledger-relevant declarations moved fingerprint. By `explain_tdeps`, the only moved
  reachable definitions are `withdrawCompute{,Run,Eval,Spec}` plus the deleted `withdrawCheckCd*` / `withdrawCap*` /
  `withdrawGates*`.
- **Section context:** 17 `AbstractInsuranceSpecs` declarations also show a ctx change. The only cause is the
  deleted `local macro commitExitPost%`.
- **The one statement change:** `handleWithdrawK_rejects_below_minPayout` (PromiseInsBufDelayedExitFwd:690) changes
  `hMin : withdrawComputeEval v c.slot = .error …` to `hMin : (withdrawCompute v c.slot).eval = .error …`.
  - The old definition was literally the eval field of `withdrawCompute`, and the new eval is the same function
    (§1).
  - **Verdict: EQUIVALENT.** The premise is just as dischargeable.
- **Deleted Verify lemmas:** `marketCash_run`, `Kit.exitCapOfRun`, `Kit.commitExitFrame` and `Kit.withdrawCooldown`
  (plus the private `peel_marketCash` and `commitExitCore`).
  - All of them were about the dead helpers (`withdrawCooldown` unfolded an old inline cooldown shape).
  - No ledger row pins any of them, and the replacements in the tree still compile against the remaining lemmas
    (compile-gated).
- **`Kit.withdrawComputeEval_ok`:** its premise is re-spelled the same way, with the same meaning.
- **`PromiseCoreDebitFwd`:** an unused `hj` argument is dropped from a local `have`. The statement is untouched.

## 3. boring_99 (Q3, our #235 nit)

- **Done:** `assert_clean_guard` now takes an `expected_err`. The test still asserts the result is not
  `AccountDataTooSmall` / `InvalidRealloc` / `AccessViolation`, and then requires that exact string. This pins each
  guard against an earlier unrelated reject.
- **Not done:**
  - There is no negative control, i.e. the same tx against the r16 / pre-38314b3 ELFs showing
    `AccountDataTooSmall` under the 258-gate env.
  - There are no 1..164 B or `DexOff.size − 1` cases.
- **Minor:** `contains("Custom(505)")` is a substring match on debug output. That is fine, but `Custom(5050)` would
  also match. Matching `"Custom(505))"` or the error enum would be tighter.

## 4. Ledger (Q4)

- **Re-pin:** `make_replacements.py` gets a new section "38314b3..74c779d" (`_M232` = the 44 moved names). It
  re-pins every row whose old or replacement name is in that set: 19 changed + 28 missing = 47 rows. Verdicts are
  unchanged and each reason is prefixed with `_P232`.
- **`replacements.tsv`:** regenerated at 74c779d.
- **Verify LOC:** 48,618 → **48,424** (empty-tree shortstat of `Percolator/Verify`).

## 5. AnTT (Q5)

- **svm-antt `src/sBPF/InsFull.antt`** (svm-antt d154a6a; the sibling trees carry the same file): the bytes
  are unchanged, so the existing differential vectors against `d7bb33e1` still apply.
  - `withdrawPre` encodes cooldown 505 → 511 / 512 / 513 → cap mulDiv → owner+dlen-guarded market cash → live
    mulDiv → 515, then the writes.
  - `withdrawInv` then encodes the writable / tokProg gates and the CPI.
  - The model applies its writes before the gates, whereas lean puts the gates before its writes. That is
    unobservable, because the writes cannot fail and an error rolls the writes back. This is the same as at 38314b3.
- **percolator-antt-core `src/Ins/Module.antt`:** `withdrawChecks`, `wQueue` and `payChecks` are the same sequence.
  Only the comments at `:86` (`marketCash`), `:200` (`exitCapLimit`) and `:253` (`commitExitQueue`) now cite deleted
  lean names. Suggested re-cites:
  - `:86` → `withdrawQuery` market guard;
  - `:200` → the `delay > 0` branch of `withdrawComputeSpec`;
  - `:253` → `mkWithdrawPlan` `newPending` / `newCap`.

  No proof change is needed.

## 6. Suggested comments (Q6)

**#232:**
> 74c779d reviewed: `withdrawCompute` as a `Query.Scalar` spec (`withdrawComputeSpec` + `withdrawCompute_run_eq`) has
> the same checks, order and codes as before. `exitCapLimit` / `commitExitQueue` / `marketCash` had no program caller.
> `insurance_module.so` is rebuilt byte-identical (`d7bb33e1…`, 29,352 B). No user-facing theorem is weaker. The only
> statement change, the `hMin` of `handleWithdrawK_rejects_below_minPayout`, is over the same eval. Verify −194.

**#235:**
> 74c779d: boring_99 now pins exact codes per site (`InvalidAccountData` ×4 / `Custom(505)` / `Custom(413)`), thanks.
> Still open from the earlier note: a pre-fix control (dropped per owner: not needed) (the r16 ELFs in the same 258-gate env should give
> `AccountDataTooSmall`), non-zero short lengths (1..164 B, `DexOff.size − 1`), and the lean-svm model side
> (`rawLoadU64` / `slotByte` are still total at 5430cfc).

## Files

- `proof-ledger/REVIEW-74c779d.md` (this file).
- `proof-ledger/make_replacements.py`: new section "38314b3..74c779d".
- `proof-ledger/replacements.tsv`: regenerated at 74c779d.
