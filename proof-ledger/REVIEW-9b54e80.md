# Proof-ledger review: 56d60c7 → 9b54e80 (lean-svm 5430cfc, unchanged)

One upstream commit, **9b54e80** "Verify full-burn WithdrawVault receipt closure & rent refund, and fix Ops 7/8 sPreCpi" (Closes #242; #242 now CLOSED, #244 OPEN).
**Only Verify and docs changed** (`PromiseVaultPayFwd` +2,824/−74 → 7,265 lines, `PromiseVaultDelayedExitFwd` +71/−57; no `lake-manifest` diff), so **every ELF is unchanged**. No `sorry` / `axiom` / `native_decide`.
Verify LOC **53,600 → 56,364 (+2,764)** (soft cap 40K). Method: read-only `git show` / `git diff` and the checker. **Nothing compiled here; compile-gated on proofs-9b54e80.**

```
LEDGER 9b54e80 before: 19 same, 0 changed, 2 missing-unreviewed, 212 ok, 527 WEAKER   (op7/op8 pins stale)
LEDGER 9b54e80 after:  19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER   (op7/op8 re-pinned; 7 vault exit rows + full-burn pins)
```

| Q | Answer |
|---|---|
| 1 #242 | **Met: the letter of the ask and the done-criterion.** There are forward theorems for `burn = shares` with positive payout (`full_cpi_validates` :6652 / `_settled` :6839 / `_checked` :7135, plus `delayed_full_settlement_of_ledger` :7181) and with zero payout (`full_zero_validates` :5422 / `_settled` :5648 / `_checked` :5758). Each concludes that the receipt is reaped and its rent is refunded to the owner. No new vacuous premise. **No concrete witness** for either premise set (as for the partial path). Residual: the zero case assumes clock execution (§1) |
| 2 sPreCpi | **Yes: a statement bug, and it changes REVIEW-a148dd5.** The a148dd5 `vault_{request,cancel}_amm_exit_ok_sound` were **vacuous** (§2). They are now stated for every CPI handler, which is equal-or-stronger and non-vacuous |
| 3 #244 | **Substance unchanged:** `VaultClockReady` is byte-identical (still idle-only, `of_idle` its only builder), and the new full-burn theorems inherit the limit. **Doc half addressed:** README / PROOFS / INVARIANTS and the docstrings (:3776 / :4062 / :6649 / :6836) now attribute idle to `VaultClockReady` and open `0 < m ≤ 8` only to `CollatFreshFor`. The residual is that `CollatFreshFor`'s open-leg coverage is unreachable through any settled theorem |
| 4 ledger | op7/op8 re-pinned with an erratum, still WEAKER (`LocalTxSetup`; the proof stops at the CPI handoff). The 7 vault exit rows gain the full-burn pins and their #242 clause is rewritten. **None restored:** #244 still excludes active legs (`make_replacements.py` section "56d60c7..9b54e80") |
| 5 ELF | Unchanged: no `.lean` file outside `Verify/` was touched |

## 1. #242 statement diff (PromiseVaultPayFwd.lean @9b54e80; pre-existing public statements unchanged, `withdrawVault_cpi_writeback` now a wrapper of the private `_of`)
- **Positive payout, `full_cpi_{validates,settled,checked}` vs the partial trio:** the premises are identical except that `hPartial : ixReq ix < shares` becomes `hFull : ixReq ix = shares`, and `hLamFit` is added (owner + receipt lamports < 2^64, a benign pre-state fact; the overflow error is proved in `pvCloseReceipt_overflow_err`).
  - Contract: `vaultWithdrawFull` → `vaultWithdrawFullBurn` = local ; `pvCloseReceiptContract` (store `MAGIC_CLOSED` + 148 zero bytes ; transfer all receipt lamports → owner) ; Core `invoke` on the post-close accounts.
  - `WithdrawFullSettled` drops the 4 receipt-field conjuncts and adds `c'.accts receipt = none`, receipt lamports 0 and data empty, and owner lamports + receipt lamports (in both `UInt64` and `Nat`). The other 7 effects and `recOf.owner = owner` stay verbatim.
  - `VaultCoreLedger` / `CollatFreshFor` / `VaultClockReady` are byte-identical to 56d60c7.
- **Delayed:** the delayed theorem gets the same swap plus `ixW ≤ ixReq0`. It is satisfiable: `requested` keeps `shares` and `leReq` allows `ixReq0 = shares`, so the user must request the whole position.
- **Zero payout, `full_zero_*`:** these use `Prefix 11`, `en`, `hFull`, `hPay0`, `hLamFit` and `funded`, and conclude the same closure facts with Protects for every foreign program.
  - The refund target `wm[2]` is tied to `receipt.owner` only through `en` (the query checks owner match + signer); it is not a conjunct of the conclusion.
  - **Residual:** the clock is **not** discharged. All three take `time : TxExecState … withdrawClock … (vEntry S sp)`, an assumed execution of the clock read (and `_checked` also takes `timeHi`), not `VaultClockReady`. `withdrawClock_of_ready` is private and stated over `swapCpi`.
  - This is inherited from the partial `withdrawVault_zero_*`, so it is not a regression, but it is the #243 class. The commit's "strictly from pre-state … for both" holds only for positive payout. There is no delayed zero-payout composition.
- **Size:** the full-burn work is a second validates/settled/checked family (+2.7K LOC). Generalizing the trio to `burn ≤ shares` with a close branch would avoid the duplicate (#200 size goal).
## 2. Ops 7/8 sPreCpi (PromiseVaultDelayedExitFwd.lean :1124-1245)
- **Before:** the theorems were stated over `σ S = TxSlotBundle.sPre = serializeTx`, whose `cpiHandler := defaultCpiHandler` (lean-svm World.lean:383). `sysInvokeSignedC` returns `.err rc` whenever `s.cpiHandler` gives rc ≠ 0 (Runtime.lean:3531), with no bypass. For the 1-byte data `[3]` / `[4]`, every branch of `defaultCpiHandler` gives rc = 1: unknown program → `(1, mem)`; System needs `dataLen ≥ 4`; SPL Token op 3 needs 9 bytes, and op 4 is unhandled (Runtime.lean:1165-1385).
- **So `dispatch … (σ S) = .ok () post` was unsatisfiable for every matcher key.** Both `*_ok_sound` held vacuously. The `*_dispatch` equations were true, but their `.ok` branch always failed at the CPI. The Query-level `*_sound` / `*_bounded` are unaffected.
- **Now:** the theorems are stated over `sPreCpi S cpiH = {σ S with cpiHandler := cpiH}` for every `cpiH`. Taking `cpiH := defaultCpiHandler` recovers the old statement, so the new form is strictly stronger. The deleted `ammExitBaseQuery_bounded` is not in the ledger and is subsumed by the per-op `_bounded` (both queries are built on the base query).
- **Erratum, REVIEW-a148dd5:** its op7/op8 "PARTIAL restore" rested on vacuous theorems. Our a148dd5 review missed this. The rows were WEAKER then and remain WEAKER; they are real only from 9b54e80.
## 3. Suggested comments
**#242 (closed, ack):** 9b54e80 reviewed at statement level (not compiled here). The done-criterion is met. `withdrawVault_full_cpi_settled` / `_checked` / `delayed_full_settlement_of_ledger` (0 < pay) and `withdrawVault_full_zero_settled` / `_checked` (pay = 0) cover `burn = receipt.shares` and conclude `c'.accts receipt = none` plus the owner refund of the receipt lamports (UInt64 + Nat). The paying family uses the same pre-state premises as the partial trio plus `hLamFit`. Two residuals:
- `full_zero_*` still take the `time` / `timeHi` withdrawClock execution witness (as the partial `withdrawVault_zero_*` do). It is not `VaultClockReady`, so the zero-payout exit is not "strictly from pre-state". A public idle builder (`withdrawClock_of_ready` for the plain `vEntry`) would close this.
- There is no concrete witness for either full-burn premise set.

**#244 (open):** 9b54e80 keeps `VaultClockReady` unchanged (idle-only, `of_idle` its only builder), so the new full-burn theorems (`withdrawVault_full_cpi_*`, `delayed_full_settlement_of_ledger`) inherit the open-leg exclusion. The doc half is addressed: README / PROOFS / INVARIANTS and the docstrings now say idle-only for `VaultClockReady`, and scope 'open 0 < m ≤ 8' to `CollatFreshFor`. The done-criterion (a settled instance with an active, non-flat, fresh leg) is unchanged.

No new issue: the zero-payout `time` premise is the #243/#244 clock class and is pre-existing, so it goes in the #242 comment. The Ops 7/8 vacuity is fixed in this commit. Files: this review; `proof-ledger/make_replacements.py` (section "56d60c7..9b54e80"); `replacements.tsv` regenerated at 9b54e80.
