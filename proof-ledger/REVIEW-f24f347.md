# Proof-ledger review: 0991e38 → f24f347 (lean-svm 5430cfc, unchanged)

One upstream commit, **f24f347** "Restore Vault Op 3 backward strength, add shared Core transfer & CoreCollatContract (P18 H1a)". Its message says "Fixes #241", so GitHub auto-closed #241.
**Only Verify and docs changed** (4 Verify files, +503 / −182). There are no program, pin or ABI edits, so **every ELF is unchanged** (vault 72,992 B `0030eca5`). No `sorry` / `axiom`. Verify LOC **49,186 → 49,507 (+321)**.

```
LEDGER f24f347 before: 19 same, 1 changed, 1 missing-unreviewed, 211 ok, 528 WEAKER   (the 2 #241 rows, stale)
LEDGER f24f347 after:  19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER   (1 restored, 1 still WEAKER on one conjunct)
```
Method: read-only `git show` / `git diff`, a binder grep, and the checker. **No proofs were compiled here; this is compile-gated on proofs-f24f347.**

| Q | Answer |
|---|---|
| 1 #241 | **The literal ask is met:** both statements conclude `withdrawQuery.run … s = .ok a s` and `withdrawComputeRun a slot _ = .ok b _`. **One listed loss remains:** `cap` is not tied to the NAV load (§1). Closing or reopening is the owner's call |
| 2 Core | `dispatch_paid_of_staged` and `data_only_of_owned` are refactors: the `dispatch_paid` / `data_only` statements are identical. `coreCollatContract` is a **standalone spec**: proved about itself, not realised by `Core.dispatch`, and unused. No existing theorem gains a premise |
| 3 ELF | Unchanged: no `.lean` file outside Verify was touched |
| 4 Ledger | `payout_le_spot_equity` is restored to **STRONGER**. `nav_bounds` **stays WEAKER**, with the reason narrowed to one conjunct. The 7 vault exit rows stay WEAKER (#230) |

## 1. Statement diff (f24f347 vs 0991e38 / e37bfd9)
- **`WithdrawChecks`** (the conclusion of nav_bounds; it feeds `certified_percolatorVault_withdraw_sound`) adds:
  - **The query run:** the full 11-account cursor chain and `withdrawQuery.run (withdrawCursor …) s = .ok a s`. `withdrawQuery_run_ok` is now public and gives all 18 `WithdrawRead` fields as `s` reads, plus owner-signer / receipt magic / binding.
  - **The compute run:** `withdrawComputeRun a slot navOut = .ok b queueOut`.
  - **The `b` fields:** explicit `b.newTotSh = totSh - burn`, `newRecSh = curSh - burn`, plus `newVaultPend`, `newRecPend` and `newCum`.
  - **The cap:** `cap = freeCap + lockedMm` at `s`, with no wrap.
  - Net effect: the delay gate and the stores are now over pinned values.
- **`handleWithdrawVault_payout_le_spot_equity`**:
  - Adds the same two run conjuncts and the five `b` equations over `s` reads.
  - The CPI tail's `a.preIm` (market count) and `a.bump` are now determined by `s`.
- **Residual (both theorems): `cap` vs `capNav`.**
  - The payout is priced by the entry-state `cap` (pfl `capital + totalLockedMm` at `s`). `capNav` (the `loadFreshPvNav` output = the same words at `freshOut` / `spotIn`) floats beside it.
  - There is **no public pfl frame from `s` to `freshOut`**. `freshNav` only describes the final state, and the `PromiseVault*Fwd` NAV lemmas are forward lemmas under premises. `withdrawVault_zero_*` takes `withdrawClock` success as a hypothesis (`time`).
  - At e37bfd9, `cap` was the NAV-load output itself. The code is equivalent (REVIEW-0991e38 §1), but the statement no longer implies that conjunct.
  - In `WithdrawChecks` `navIn` is free, so nothing ties it to `s` and the tie is not even derivable → nav_bounds stays WEAKER.
  - spot_equity's state chain from `s` to `spotIn` is concrete, and every loss its 0991e38 row cited is fixed → STRONGER, with this note.
  - **The split between the two rows is a judgment call for the owner.**

## 2. New Core / Vault lemmas
- **`dispatch_paid_of_staged`** takes `hReach : Core.dispatch = tokenTransferCheckedSigned … stg`. Only `dispatch_paid` (the insurance pool bucket) discharges it today.
- **`coreCollatContract`** (Op 7: dex `totalCapital` / `vaultBalance` −amt, pfl `capital` −amt, SPL transfer): its `_foreign`, `_enabled_of_spl` and `_apply_effects` theorems are proved. **Nothing proves Core Op 7 realises it.** This is P19 scaffolding, so no #230 gap closes.
- **`pvRequireExitGate_of_post_pfl`**: a pure gate discharge from post-call pfl reads. Unused so far.
- **Removed:** a duplicate `PureOp requireNonDup` instance and the unused `liveFloor` (neither is a ledger row). `withdrawVault_zero_*` changed in docstrings and proof only.

## 3. Suggested #241 comment
f24f347 reviewed at statement level (not compiled here; compile-gated on our proofs-f24f347). The ask is met. `WithdrawChecks` and `handleWithdrawVault_payout_le_spot_equity` now conclude `withdrawQuery.run (withdrawCursor …) s = .ok a s` and `withdrawComputeRun a slot _ = .ok b queueOut`, plus explicit `b.newTotSh` / `newRecSh` / `newVaultPend` / `newRecPend` / `newCum`. So the reads, the plan, the stores, the delay gate and the CPI bump / market count are pinned to the entry state. There is no ELF change. The ledger restores spot_equity to STRONGER.

One loss from this issue remains. The payout is priced by the entry-state `cap`, but neither statement ties it to `loadFreshPvNav`'s `capNav`. There is no public pfl frame from `s` to `freshOut` / `spotIn`, and `WithdrawChecks` leaves `navIn` free. As a result nav_bounds stays WEAKER on that single conjunct. Ask: add `cap = capNav` (or `equityOf pfl s = equityOf pfl spotIn`) to both statements. Your call whether to reopen this issue or track it under #232.

Files: this review; `proof-ledger/make_replacements.py` (section "0991e38..f24f347"); `replacements.tsv` regenerated at f24f347.
