# Proof-ledger review: 44b620b → 4e85373 (lean-svm 5430cfc, unchanged)

One upstream commit, **4e85373** "Verify WithdrawVault two-level CPI settlement via CpiUpdate2.verify_cpi" ("Fixes #230", issue now CLOSED).
**Only Verify and docs changed** (4 Verify files; `PromiseVaultPayFwd` 1,611 → 2,997 lines), so **every ELF is unchanged**. No `sorry` / `axiom` / `native_decide`.
The legacy `linked_withdraw`, `delayed_settlement`, `paying_transfer`, `paying_reaches_core`, `dust_burn`, `idle_reaches_core`, `Paid` and `MarketChecks` are **deleted**.
Verify LOC **50,354 → 51,969 (+1,615)**, matching ZTS P20 (legacy retired, 1,319 lines deleted, but net +1,615; soft cap 40K).
Method: read-only `git show` / `git diff` and the checker. **Nothing compiled here; compile-gated on proofs-4e85373.**

```
LEDGER 4e85373 before: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER   (clean only because the 7 vault exit rows had no pins)
LEDGER 4e85373 after:  19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER   (the 7 rows now pin the new theorems, still WEAKER)
```

| Q | Answer |
|---|---|
| 1 paying path | **Mostly yes, but not end to end.** `withdrawVault_cpi_validates` (:2216) instantiates `verify_cpi`, and the whole chain is now proved: vault → Core Op 7 (real `Core.dispatch` via `Registered.dispatch`, `collat_invoke` :2094) → classic SPL transfer. `settled` (:2421) concludes the exact chain-level debits and credit, plus `LedgerFunds` and `Protects`; `checked` (:2671) lifts this to the ELF. **Gone:** `Admitted` (proved at :2085), `CalleeFunds`, the post-call `ExitGate` (now the pre-state `pflExitGate` :621), and the `hRead` of `collat_post_pfl_exit_gate` (discharged :2151). `after_ok` / `after_req` are discharged. **Residual:** 3 premises (§1) |
| 2 7 rows | **None restored.** All 7 now pin `withdrawVault_cpi_settled` / `_checked` / `delayed_settlement_of_ledger` / `withdrawVault_zero_checked`, and stay WEAKER with a refreshed reason (`make_replacements.py` section "44b620b..4e85373") |
| 3 ELF | Unchanged: no `.lean` file outside Verify was touched; the commit reports 12/12 ELFs byte-identical |
| 4 #241 | Not touched (both rows fingerprint-identical). nav_bounds stays WEAKER on the one `capNav = cap` conjunct, as at 44b620b. #241 is CLOSED |

## 1. Residual premises (PromiseVaultPayFwd.lean @4e85373)
- **`VaultClockWitness` (:641)** assumes that `withdrawClock` runs successfully (`exec : TxExecState …`): the clock read, `loadFreshPvNav` and the spot-alignment scan. This is the content of the old `MarketChecks`, renamed.
  - It is **never constructed anywhere**, not even for idle portfolios. At 44b620b, `idle_reaches_core` discharged it for idle portfolios. `room` / `cfg` / `alloc` are assumed as well.
- **`CollatFreshFor` (:538, a field of `VaultCoreLedger` :636) is vacuous for open portfolios.** It must hold for **every** marshalled callee state `cs` / `vs` / `st`, with only the pfl image pinned.
  - `ValidSerializedInput`, `AccountImage` and `MemStackOr` (lean-svm 5430cfc Layout.lean:143, CalleeImage.lean:11, HandlerScaffolding.lean:129) constrain memory only, so **`cs.slot` is free**.
  - Re-slotting the real callee state keeps every antecedent. For any active non-flat leg, `checkAllLegsFreshLoop` then fails at `rSlot == curSlot` (Core/Kernels.lean:397). The `vs.length = 7` instance fails as well, at `mFound != 0` (:381).
  - So `VaultCoreLedger` is **uninhabited whenever a non-flat leg is open**. The claimed "open 0 < m ≤ 8" coverage is idle-only in substance; the baseline `vault_withdraw_delayed_dispatch_general` covered open legs.
  - This is a statement-level reading; no fixture instantiates `settled`.
- **`hPartial : ixReq ix < receipt.shares`** sits on validates/settled/checked (:2220 / :2428 / :2675) and is used at :1872 (`newRecSh ≠ 0`).
  - A **full exit** (burn = all shares → `pvCloseReceipt` + rent refund, PercolatorVault.lean:1560) has **no forward/settlement theorem**, for either positive or zero payout.
    - `withdrawVault_zero_verified` (:266) is partial-only and `Prefix 11` (no trailing markets).
    - Only the backward theorems still cover that branch (AbstractCompanionSuite.lean:677, PromiseCompBackwardSafety.lean:202).
  - At 44b620b, `Ready.burned` had a `by_cases full : shares = burn` branch → `closeReceipt` (pay :741-743). The deleted PROOFS/README text said "full and partial burns" and "closes and refunds its lamports to the owner".
- **Assumed, acceptable for liveness** (same as the insurance `withdraw_cpi_settled`, which is EQUIVALENT): the pre-state `VaultCoreLedger` chain facts (PDAs, sizes, pay ≤ capital / totalCapital / vaultBalance, `pflExitGate`, classic SPL), plus `Registered`, `member` and `LedgerFunds`.
  - `dest.splOwner = owner` is only a restatement of the premise `destOwner`.
  - `delayed_settlement_of_ledger` (:2888) takes `VaultWithdrawBase` / `VaultCoreLedger` / `LedgerFunds` / `VaultClockWitness` on the post-wait state. This is the same shape as the insurance twin (PromiseInsBufWithdrawCpi.lean:2303).

## 2. Suggested #230 comment (issue is closed; reopen or track)
4e85373 reviewed at statement level (not compiled here). Real progress: `Admitted`, `CalleeFunds` and the post-call `ExitGate` are gone, and Core Op 7 is proved against `Core.dispatch` via `collat_invoke`. But the 7 vault exit rows stay WEAKER:
(1) `VaultClockWitness` (PromiseVaultPayFwd.lean:641) assumes `withdrawClock` succeeds (NAV + spot scan = the old `MarketChecks`) and is never discharged, not even for idle portfolios.
(2) `CollatFreshFor` (:538) quantifies over all marshalled callee states; `cs.slot` is free (the lean-svm `ValidSerializedInput` / `AccountImage` / `MemStackOr` constrain memory only), so it is false for any active non-flat leg (`rSlot == curSlot`, Kernels.lean:397). The open-portfolio claim is therefore vacuous. Ask: pin `vs.length = 7 + m`, the trailing images and `cs.slot = c.slot`.
(3) Full exit is excluded (see the new issue). Please reopen or track.

## 3. Draft new issue
**Title:** [proof regression] 4e85373: full vault exit (burn = all shares, receipt close + rent refund) has no forward WithdrawVault theorem
**Body:** Every new Op 3 theorem (`withdrawVault_cpi_validates` / `_settled` / `_checked` PromiseVaultPayFwd.lean:2220/2428/2675, `delayed_settlement_of_ledger` :2888) assumes `hPartial : ixReq ix < receipt.shares`. `withdrawVault_zero_verified` (:266) is also partial-only, and `Prefix 11`.
The deleted `paying_reaches_core` / `dust_burn` handled `shares = burn` via `Ready.burned` / `closeReceipt` (44b620b PromiseVaultPayFwd.lean:741-743; PROOFS said "full and partial burns … closes and refunds its lamports to the owner"). So an LP redeeming the whole position, with `pvCloseReceipt` and the rent refund (PercolatorVault.lean:1560), now has no forward settlement or liveness proof. Only the backward specs remain (AbstractCompanionSuite.lean:677).
Ask: a full-burn `verify_cpi` case (close receipt, refund lamports to owner, plus the same 7 effects), and a full-burn zero-payout case.

Files: this review; `proof-ledger/make_replacements.py` (section "44b620b..4e85373"); `replacements.tsv` regenerated at 4e85373.
