# Proof-ledger review: 338740e → d05d826 (lean-svm unchanged, 69cb22d)

Date: 2026-12-17. This review is read-only. Statements, section contexts and definitions were read with
`git show` / `git diff` in the read-only tree `/home/ubuntu/build-tree/read-bec5e1c`. Nothing was rebuilt, so every
verdict below comes from reading the source and from normalised text comparison of the statements.

```
before: LEDGER d05d826: 28 same, 19 changed, 3 missing-unreviewed, 160 replaced-ok, 550 replaced-WEAKER
after:  LEDGER d05d826: 28 same,  0 changed, 0 missing-unreviewed, 182 replaced-ok, 550 replaced-WEAKER
```

The previous head, 338740e, was already clean against the fc374b5 pins (28 same, 0 changed, 182 ok, 550 WEAKER), so
the range reviewed here is the single upstream commit d05d826 ("Cleanup Layer-0 vault CPI, simple, insurance specs and
Astra redundancies").

- **Scope.** The commit is proof-only. Outside `Percolator/Verify` it touches only docs (`AUDIT_CORE.md`, `INVARIANTS.md`,
  `PROOFS.md`, `README.md`). `lakefile.toml`, `lake-manifest.json` and program source are unchanged, so lean-svm is still
  69cb22d.
- **Files.** Seven `Verify` files change, with 420 insertions and 539 deletions (net −119 lines, so `Verify` stays
  under the 40K cap): `AbstractCompanionSuite`, `AbstractInsuranceSpecs`, `AbstractInsuranceSpecsModel`,
  `AbstractSimpleSpecs`, `AbstractToken2022VaultCpi`, `TypedHygieneCheck` and `TypedOracleAmmSpecs`.
- **Unsafe constructs.** No added line contains `sorry`, `axiom`, `admit`, `native_decide`, `implemented_by` or
  `unsafe`.

## (1) The 19 FOUND-CHANGED rows: none WEAKER

All 19 rows live in `AbstractInsuranceSpecs.lean`. I compared each row between 338740e and d05d826 using
`proof_ledger.Index`.

- **Statements and definitions.** For every row, the statement text is byte-identical and the transitive definition
  closure is identical: the per-definition hash diff is empty for all 19.
- **Section context.** The only fingerprint input that moved is the section context (`ctx_fp`). It gained two new
  macros and nothing else, and none of the 19 statements uses either macro:
  - `local macro "commitExitPost%"` (d05d826:197) is the old inline conclusion of `Kit.commitExitFrame`, verbatim.
  - `local macro "withdrawAccs%"` (d05d826:572) expands to `insAccounts% destTok, parseIxOnly input s = .ok (n, pool,
    ix, progId) s ∧ cursorChain% destTok, _`, which is the old inline prefix, verbatim.
- **Deleted `open` lines.** Four `open` lines were removed: 338740e:258, 560, 847 and 848. They re-opened
  `WireAuto.CpiBufAuto (inAccMem_sub …)`, `LeanSVM.Verify LeanSVM.Input` and `Percolator.InsuranceModule`, all of which
  are already opened at file level (lines 2–6). Name resolution in the statements is therefore unchanged.
- **Reachable definitions.** The checker's list of changed reachable definitions (`InsWithdrawLayoutOk: - -> …`,
  `inAccMem: - -> …`, `… -> GONE`) is measured against the 1fe22d9 baseline, not 338740e. It was already reviewed at
  7872a27 (see `_N787`), and none of those definitions changed in this range.

| Row (`TypedInsuranceSpecs.` unless noted; now `AbstractInsuranceSpecs.`) | Verdict | Note |
|---|---|---|
| `compiled_buffer_pool_withdraw_cpi_op25` | EQUIVALENT (kept) | ctx only. Statement chain goes through `Kit.withdrawalRun` (see Details), now pinned |
| `compiled_cancelWithdraw_resets_start_slot` | EQUIVALENT (kept) | ctx only |
| `compiled_deposit_binds_marketId` | EQUIVALENT (kept) | ctx only |
| `compiled_deposit_minShares_and_latest_startSlot` | STRONGER (kept) | ctx only. The replacement `tx_insDeposit_refines_gen` is unchanged |
| `compiled_deposit_pricing_and_cpi` | EQUIVALENT (kept) | ctx only |
| `compiled_insDeposit_refines_insPoolStep` | EQUIVALENT (kept) | ctx only |
| `compiled_insWithdraw_refines_insPoolStep` | EQUIVALENT (kept) | ctx only. Goes through `Kit.withdrawalRun`, now pinned |
| `compiled_requestWithdraw_live_binds_marketId` | EQUIVALENT (kept) | ctx only |
| `compiled_requestWithdraw_locks_timer` | EQUIVALENT (kept) | ctx only |
| `compiled_requestWithdraw_requires_delay` | EQUIVALENT (kept) | ctx only |
| `compiled_withdraw_consumes_pending` | EQUIVALENT (kept) | ctx only. Goes through `Kit.withdrawalRun`, now pinned |
| `compiled_withdraw_exact_payout` | EQUIVALENT (kept) | ctx only. Goes through `Kit.withdrawalRun`, now pinned |
| `compiled_withdraw_timer_gate` | EQUIVALENT (kept) | ctx only. Goes through `Kit.withdrawalRun`, now pinned |
| `depositSpec_of_run` | EQUIVALENT (kept) | ctx only |
| `insuranceModule_depositK_rejects_truncated_minShares` | EQUIVALENT (kept) | ctx only |
| `insuranceModule_deposit_enforces_ix_len` | EQUIVALENT (kept) | ctx only |
| `insuranceModule_initPool_enforces_rent_floor_168` | EQUIVALENT (kept) | ctx only |
| `insuranceModule_requestWithdraw_mismatched_marketId_zero_cap` | EQUIVALENT (kept) | ctx only |
| `withdraw_exact_payout_nonzero` | EQUIVALENT (kept) | ctx only |

## (2) The 3 MISSING rows: replacements found, all EQUIVALENT

| Row | Replacement | Verdict | Note |
|---|---|---|---|
| `TypedInsSlippageAndNoSat.compiled_cancelWithdraw_resets_start_slot` | `AbstractInsuranceSpecs.compiled_cancelWithdraw_resets_start_slot` | EQUIVALENT | This was already the pinned replacement. Only its fingerprint went stale, through the ctx change above. Statement and definitions are identical |
| `TypedInsSlippageAndNoSat.compiled_requestWithdraw_locks_timer` | `AbstractInsuranceSpecs.compiled_requestWithdraw_locks_timer` | EQUIVALENT | Same as the row above |
| `TypedInsuranceSpecs.insuranceModule_withdrawK_payout_requires_live_matching_marketId` | `AbstractInsuranceSpecs.insuranceModule_withdrawK_payout_requires_live_matching_marketId` (d05d826:1029) | EQUIVALENT | Statement changed from `type_of% (withdrawK_marketId_run hSpLo hSpHi h).1` to `type_of% (withdrawalKRun rfl rfl rfl rfl hSpLo hSpHi h).2.1`. It elaborates to the identical proposition (see Details). No premise added |

### Details: the `withdrawalKRun` merge

Upstream merged two private symbolic-execution runs over `handleWithdrawK` into one:

- `Kit.withdrawalRun` (338740e:577), the 5-conjunct timer / live / consume / exact-payout spec;
- `withdrawK_marketId_run` (338740e:954, private, deleted), the #98 Item 4 marketId binding and mismatch zero-payout.

They became the single run `private theorem withdrawalKRun` (d05d826:590). Its conclusion is `(OLD ∧ mktId ∧ mismatch)`.
I checked this by normalised text comparison, after expanding `withdrawAccs%`:

- **`OLD` matches the old `Kit.withdrawalRun` conclusion token for token.** `withdrawalKRun` has the same binders as the
  old `Kit.withdrawalRun`: `offEq`, `opEq`, `tagEq`, `contractEq`, `888 < sp` and `sp ≤ STACK_MEM_HI`. The only
  difference is that it takes the `handleWithdrawK k` run directly instead of `peekPoolKind` plus the `handleWithdraw`
  run.
- **`Kit.withdrawalRun` keeps its old binders.** It is now (d05d826:817) `type_of% (withdrawalKRun offEq opEq tagEq
  contractEq hSpLo hSpHi (runOfPoolKind hK h)).1`, with exactly the old binders, including `hK` and the
  `handleWithdraw` run. Its type is therefore exactly the old conclusion. Every `type_of% ((withdrawalRun …).i)` row
  projection is unchanged:
  - `compiled_withdraw_timer_gate` (:832), `compiled_withdraw_consumes_pending` (:834) and
    `compiled_withdraw_exact_payout` (:837);
  - `compiled_insWithdraw_refines_insPoolStep` (:853) and `compiled_buffer_pool_withdraw_cpi_op25` (:859);
  - the `PromiseInsuranceTxSpecs.tx_*` replacements, which reach it through `compiled_withdraw_timer_gate` and through
    `txWithdrawalRun`'s explicit statement (that file is not in the diff).
- **`mktId ∧ mismatch` matches the old run.** It is token for token the old `withdrawK_marketId_run` conclusion `.1 ∧ .2`.
  The `rfl` arguments only fix `cashOff`, `op`, `tag` and `contract`, and `.2.x` does not mention them. So the #98 Item 4
  guarantees are unchanged:
  - **Live matching market on CPI.** If `handleWithdrawK` emits a Core CPI, then `mkt` is `percProg`-owned, has
    `≥ MktOff.size` bytes, carries `MAGIC_MARKET`, and `mkt.marketId = pool.marketId`.
  - **Mismatch exit.** On a `marketId` mismatch there is no CPI, and shares are still burnt from both the receipt and
    the pool.
- **Non-row siblings, same reasoning.** `insuranceModule_withdrawK_mismatched_marketId_zero_payout_no_cpi` (:1036) and
  `compiled_withdraw_live_binds_marketId` (:1042) are not ledger rows. They changed the same way and are equally
  unchanged in meaning.
- **`Kit.commitExitFrame` keeps its statement.** It is now a wrapper over the private `commitExitCore` (:212), which
  additionally proves `u.cpiTrace = s.cpiTrace`. The public statement is unchanged up to the `commitExitPost%` macro,
  whose body is the old inline text verbatim. No row statement references it.

**Ledger mechanics.** The fingerprint hashes definitions but not referenced theorems. Following the fc374b5 precedent,
`AbstractInsuranceSpecs.Kit.withdrawalRun` is pinned as an extra replacement on the five rows whose statement chain goes
through it. Those are timer_gate, consumes_pending, exact_payout, insWithdraw_refines_insPoolStep and op25.

- **Blind spot.** `withdrawalKRun` is `private`, and the checker's `Index.full` skips private theorems, so it cannot be
  pinned. A later upstream edit to `withdrawalKRun`'s statement alone, without the public wrappers' text changing, would
  **not** be flagged.
  - **Rows affected:** the five rows above and the marketId row.
  - **Fix options:** extend the checker to index private theorems by `name#file`, or re-check `withdrawalKRun` by hand
    whenever `AbstractInsuranceSpecs.lean` is in a diff.

## (3) Other files in the commit: no ledger row reaches them

Using `proof_ledger.Index` (`decls`, which includes private declarations and defs), I listed every declaration in the 7
touched files that changed between 338740e and d05d826 in either of two ways:

- its statement text changed;
- its in-scope `variable` / `include` / `omit` / `universe` context changed. This catches premises added silently
  through `include`.

I also listed the declarations that appeared or disappeared, and searched every head statement for references to the
changed declarations. Apart from the insurance items above, the changes are:

- **`AbstractToken2022VaultCpi`.**
  - Nine premises moved verbatim from binders into the section `variable … include`: `hTok`, `srcSize`, `dstSize`,
    `srcOwner`, `dstOwner`, `srcMint`, `dstMint`, `srcWrite` and `dstWrite`.
    - The binder context changed for exactly 4 declarations: `tokenTransferChecked_token2022_commit`,
      `tokenTransferCheckedSigned_token2022_commit`, `token2022TransferRun_of_signed` and
      `token2022TransferRun_of_unsigned`.
    - Each of the four had exactly those nine binders in its statement at 338740e, and they were deleted from the
      statement. The premise set is identical.
    - No other existing declaration's binder context changed. So the widened `include` adds premises only to the new
      private helpers.
  - Five defs had their text changed: `mirrorExecTransferChecked_prep`, `token2022TransferRun_of_unsigned`,
    `token2022TransferRun_of_signed`, `token2022TransferRunDirty_of_signed` and `token2022TransferRunDirty_of_mirror`.
    All five are proof-valued `def`s. A token diff shows only the binder move above, dropped `classical` lines, and a
    `mirrorExecTransferChecked_prep` proof body rewritten to use `CpiScratchBudget.alloc_frame_eq` / `step_storeU8`.
    No premise was added and no type changed.
  - Five new private lemmas were added: `slot_*`, `legs_of_agree` and `tokenDataByte_not_inSpan`.
  - None of these is a ledger row or a pinned replacement (grep of `replacements.tsv` / `ledger.tsv`: 0 hits). No pinned
    fingerprint moved, so no row reaches the changed defs.
- **`AbstractCompanionSuite`.** The `iteBind` helper was deleted. It is not referenced by any statement.
  `TypedOracleAmmSpecs` now uses the existing `TypedEwmaAndOcoSpecs.ite_bind_solana` in four proof `rw` / `simp`
  steps; I read the diff.
- **`TypedHygieneCheck`.** I read the diff. It changes only the docstring count of namespace-audited theorems, from
  9,330 (476 + 8,854) to 9,301 (476 + 8,825). That matches the theorems deleted in this cleanup. No audit prefix,
  allowlist or gate changed.
- **`AbstractSimpleSpecs`, `AbstractInsuranceSpecsModel`.** No declaration's statement or binder context changed.
  `AbstractInsuranceSpecsModel` changed one line of a proof `obtain`.

## (4) Slop / new undischarged premises

None. No row gains a premise, and no conditional theorem is introduced. I checked this at both statement-text level and
binder-context level (`variable` / `include` / `omit`) across all 7 touched files. The merge strictly reduces duplicated
symbolic execution: `withdrawK_marketId_run` re-ran `handleWithdrawK` symbolically a second time, and it is gone.

## (5) Bookkeeping note (not a verdict change)

`TypedToken2022Chain.RecordLift.stepFacts_core` stays **WEAKER**: it was deleted at ca1d7ab, and S12 Token-2022 trace
preservation is lost (#180). Its `reviewed_fp` column changed `869c327cd882 → cc3b8099d05c` on regeneration, for the
following reasons:

- The checker matches the dead name by short name to `PromiseCoreWaveHandlers.stepFacts_core`, which is an unrelated
  helper.
- That helper's fingerprint moved in 338740e. It is identical between 338740e and d05d826.
- The fingerprint is informational only for a WEAKER row, and the 338740e pass did not regenerate the TSV.

## Counts

- 22 rows re-reviewed: 21 EQUIVALENT and 1 STRONGER (kept).
- 0 rows WEAKER.
- 0 rows restored.
- 550 rows WEAKER, unchanged.
