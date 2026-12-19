# Proof-ledger review: f24f347 → 44b620b (lean-svm 5430cfc, unchanged)

One upstream commit, **44b620b** "Add Core Op 7 collat_invoke stack & close Astra #241 capNav tie (P19 H1a)".
**Only Verify and docs changed** (5 Verify files, +890 / −43; no program, pin or ABI edits), so **every ELF is unchanged** (vault 72,992 B `0030eca5`). No `sorry` / `axiom`. Verify LOC **49,507 → 50,354 (+847)**, which matches ZTS. Method: read-only `git show` / `git diff` and the checker. **Nothing compiled here; compile-gated on proofs-44b620b.**

```
LEDGER 44b620b before: 19 same, 1 changed, 1 missing-unreviewed, 211 ok, 528 WEAKER   (the 2 #241 rows, stale)
LEDGER 44b620b after:  19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER   (both re-pinned, verdicts kept)
```

| Q | Answer |
|---|---|
| 1 #241 | **Only partly.** spot_equity now concludes `capNav = cap`, but only under a layout condition. `WithdrawChecks` **does not conclude it**: the tie can now be derived there, but only under premises that nav_bounds does not assume. **nav_bounds is NOT restored** (§1) |
| 2 Core Op 7 | **Proved** (no sorry/axiom) on the real `Core.dispatch` / `handleWithdrawCollateral`, callee side only. It is **conditional** on `CollatChecks` / `CollatInputs`, including a `fresh` field that assumes `checkAllLegsFreshLoop` succeeds. **Nothing outside its own file uses it.** No existing theorem gains a premise (every removed line in the `PromiseCoreDebitFwd` diff is a proof body or docstring). **No #230 progress** |
| 3 ELF | Unchanged: no `.lean` file outside Verify was touched |
| 4 Ledger | Both rows re-pinned. spot_equity stays STRONGER (residual narrowed). nav_bounds stays WEAKER (reason narrowed). The 7 vault exit rows stay WEAKER (#230) |

## 1. #241 capNav tie
- **spot_equity** gains one conjunct, proved via the new public `withdraw_nav_mem_above`: `s.stackSp ≤ pfl.dataPtr → pfl.dataPtr + PflOff.size < 2^64 → capNav = cap`.
  The lemma shows that the clock, the `mCtx` setup and `loadFreshPvNav` write only stack memory below `s.stackSp`. The antecedent is true on-chain (accounts lie above the stack) but is neither a hypothesis nor implied by `hSp`, so the caller must supply it.
- **WithdrawChecks** gains the `getClockSlot s → pvDepositMktCount → mktStart → mCtx` chain `s → clkOut → navIn`. **`navIn` is no longer free** (this was the f24f347 blocker).
  - `capNav = cap` therefore follows from `withdraw_nav_mem_above` + `readU64_eq_of_mem_agree` (shapes match), but it still needs `256 ≤ s.stackSp`, `s.stackSp ≤ pfl.dataPtr` and no-wrap. nav_bounds assumes **none** of these, and the tie is **not concluded**.
  - At e37bfd9 the payout was priced by the NAV-load output itself, so one conjunct is still lost and nav_bounds stays WEAKER. The fix is one line; restoring now on derivability alone is the owner's call.

## 2. New lemmas (P19 scaffolding)
- **Core Op 7 callee proofs:** `collat_reaches_transfer`, `dispatch_collat`, `collat_dispatch_paid` (via the shared `dispatch_paid_of_staged`), `collat_linked_paid_exact` and `collat_invoke`.
- **Contract lemmas:** `coreCollatContract_apply_nat_exact` and `collat_post_pfl_exit_gate` (in `PromiseVaultPayFwd`); the latter **assumes** the post-state matches `coreCollatContract.apply` (its `hRead` hypothesis).
- **Nothing proves that `collatStaged` realises `coreCollatContract`**, and no Vault Op 3 theorem uses the stack. `verify_cpi` is still unwired.

## 3. Suggested #241 comment
44b620b reviewed at statement level (not compiled here). spot_equity now ties `capNav = cap` under `s.stackSp ≤ pfl.dataPtr` + no-wrap, and `WithdrawChecks` pins `navIn` to `s`. No ELF change.
Remaining gap: `WithdrawChecks` (nav_bounds) does not conclude the tie. It can be derived via `withdraw_nav_mem_above`, but only under `256 ≤ s.stackSp` / `s.stackSp ≤ pfl.dataPtr` / no-wrap, none of which nav_bounds assumes. So the ledger keeps nav_bounds WEAKER on that one conjunct.
Ask: add spot_equity's conditional `capNav = cap` conjunct to `WithdrawChecks` (or a layout premise plus an unconditional tie). Then both rows restore.

Files: this review; `proof-ledger/make_replacements.py` (section "f24f347..44b620b"); `replacements.tsv` regenerated at 44b620b.
