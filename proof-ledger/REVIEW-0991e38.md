# Proof-ledger review: e37bfd9 → 0991e38 (lean-svm 5430cfc, unchanged)

One upstream commit: **0991e38** "Migrate PercolatorVault Op 3 WithdrawVault onto Query.CpiUpdate2 (P17)".
`handleWithdrawVault` is now 11×nonDup + `(withdrawAction n).run (withdrawClock …)`. Verify: 7 files, +1,226 / −508.
**Pin:** `percolator_vault.so` 70,640 B `3e79c6b2…` → **72,992 B `0030eca5…`**. Our autobuild `bc2a0c6` @0991e38 reproduces it, and it still has exactly 2 `sol_log_64_` sites, so there is **no new event**. ABI and other ELFs are unchanged. No `sorry` / `axiom`.

```
LEDGER 0991e38 before: 19 same, 1 changed, 5 missing-unreviewed, 207 ok, 528 WEAKER
LEDGER 0991e38 after:  19 same, 0 changed, 0 missing-unreviewed, 211 ok, 530 WEAKER   (4 re-pinned, 2 WEAKENED)
```
Method: read-only `git show` / `git diff`, an indexer statement diff, and the checker. **No proofs were compiled here** (`proofs-0991e38` is still running).

| Q | Answer |
|---|---|
| 1 Op 3 | **With one fault (or none), codes, writes and CPI are the same.** The multi-fault first-error order changed. No events, no ABI change, ELF +2,352 B |
| 2 after_ok/req | **Neither discharged nor assumed.** `verify_cpi` is not instantiated (deferred to P18). Only `verify_local` is used, for a partial zero-payout burn. **No #230 gap closes.** 2 statements are weaker (§2) |
| 3 Ledger | 4 re-pinned with verdicts unchanged, 2 → WEAKER. **The 7 vault exit rows stay WEAKER** (`linked_withdraw` / `delayed_settlement` / `paying_transfer` stmt+ctx identical). Verify **48,468 → 49,186 (+718)**, matching ZTS |
| 4 events.ts | No change needed |

## 1. Op 3 behaviour
- **New order:**
  1. `n>=11`, nonDup ×11, then `ix>=9` (`CpiUpdate2.run`).
  2. Query: signer, writable ×3, vault≠receipt (new, unreachable), receipt≠owner, `checkPvVault`, percProg, dex, tokProg, receipt ×5, **then the pfl key / owner / size / magic (hoisted)**.
  3. `withdrawClock`: clock, `pvDepositMktCount`, MAX_LEGS, `n>=11+nMkts`, `loadFreshPvNav` (result discarded), spot-aligned.
  4. Compute: lockup, `lockupActive` ×2, pending sub, `insufficientFunds`, cap+mm, `mulDiv`, delay gates.
  5. Writes, close-if-empty, CPI, exit gate.
- **Same:**
  - Codes: compute is `checkedAdd64` / `checkedSub64` / `mulDiv64`. The dropped `cap==0` shortcut is harmless (`mulDiv64 x 0 d = 0`, Math.lean:95).
  - NAV basis: `cap = capital + totalLockedMm` at entry is `loadFreshPvNav`'s first component.
  - Pending store: the early `totalPendingShares` store moved after the scan, which reads neither it nor the receipt.
  - Receipt: the 8 words equal accrue + `pvApplyWithdrawReceipt` / `pvCommitExitQueue`. An emptied receipt is still zeroed + `MAGIC_CLOSED` + rent refund.
  - CPI: `nMkts` is recomputed equal to `pvDepositMktCount(n-1)`. The new MAX_LEGS require duplicates `cpiVaultTransfer7`'s first check.
- **Changed (multi-fault only):**
  - Short ix + dup now gives `aliasedAccounts`.
  - A bad pfl key / owner / magic now beats the clock and lockup checks.
  - **NAV-scan / spot-alignment errors now come before `lockupActive`, the same-slot lock and the pending underflow.**
  - CU is slightly higher (pfl key checked 3×, cap+mm added twice).

## 2. Proofs
- **New theorems:** `withdrawVault_{bounded,safe,route,zero_verified,zero_refines,zero_checked}`.
  - `Bounded` covers `withdrawQuery` only. The clock-time scan and the reads in `withdrawAfter` are outside it.
  - The `zero_*` theorems use `verify_local`, with `after_mem` discharged from pre-state (`S.facts 5` + write frame). They assume `time` (`withdrawClock` succeeds, i.e. the NAV scan and spot check pass) and `partialZero` (`newRecSh ≠ 0 ∧ payout = 0`). Not a payout theorem.
- **New premises:** `paying_reaches_core` / `idle_reaches_core` gain `limit : markets ≤ MAX_LEGS`. It is pre-state, the callers already had it, and no row pins either theorem. `Entry` gains `vaultApart`, which nonDup already guarantees.
- **WEAKENED: `WithdrawChecks`** (the conclusion of `percolatorVault_deposit_withdraw_nav_bounds`; also feeds `certified_percolatorVault_withdraw_sound`) **and `handleWithdrawVault_payout_le_spot_equity`.**
  - Both bind `(a : WithdrawRead) (b : WithdrawPlan)` as free existentials, with only `a.burnSh` / `a.totSh` tied to `s`.
  - Stores: they are `withdrawVaultWrites a slot b` with `b.newTotSh` / `newRecSh` / … untied. They were `storeU64 totalShares (shares - burn)` + `pvApplyWithdrawReceipt (curSh - burn)`.
  - nav_bounds: `cap = a.freeCap + a.lockedMm` is untied (`capNav` unused), and the delay gate ranges over an untied `a`.
  - spot_equity: keeps the pricing (cap = equity at `s`, `QueuePrice s … b.payout`), but **loses the exact share burn and receipt debit**. `a.preIm` / `a.bump` in the CPI tail are untied.
- **Re-pins** (stmt+ctx identical): `certified_percolatorVault_withdraw_sound` (EQUIVALENT), `pvWithdraw_requires_owner_signer` (EQUIVALENT), `vault_cancel_withdraw_exists` (STRONGER), `handleWithdrawK_minPayout_enforced` (STRONGER; it only re-spells `InsuranceModule.WithdrawPlan`).
- **AnTT:** `Vault/Module.antt` Op 3 still encodes lockup-before-NAV. Single-fault results match.

## 3. Suggested comments
**#232:** 0991e38 reviewed (Op 3 on `CpiUpdate2`). Our build reproduces the ELF (72,992 B `0030eca5`), and there is no new event. With one fault, codes, writes and CPI are unchanged; the multi-fault order changed (NAV/spot errors now precede `lockupActive`). Two regressions: `WithdrawChecks` (nav_bounds / certified_withdraw_sound) and `handleWithdrawVault_payout_le_spot_equity` bind `a : WithdrawRead` / `b : WithdrawPlan` existentially, with only `burnSh` and `totSh` tied to `s`. They no longer conclude the `shares - burn` / receipt / pending stores or the NAV-tied cap. Ask: conclude `withdrawQuery.run p s = .ok a s ∧ withdrawComputeRun a slot = .ok b` (or the `withdrawAction.eval` result). For P18: derive `after_ok` / `after_req` from pre-state, as 0f6e98d did for insurance.

**#230:** 0991e38 proves only the partial zero-payout local branch (`verify_local`, assuming `withdrawClock` succeeds). The paying path is still `linked_withdraw` with `Admitted`, `CalleeFunds`, `ExitGate` and idle-only `MarketChecks`, so the 7 vault exit rows remain WEAKER, pending P18 `verify_cpi`.

Files: this review; `proof-ledger/make_replacements.py` (section "e37bfd9..0991e38"); `replacements.tsv` regenerated at 0991e38.
