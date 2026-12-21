# Proof-ledger review: 161e0dd → 3d55ef7 (56aefa5 + 1b25b65 + 3d55ef7; lean-svm pin 343d639 unchanged): Vault #200 S03
+5,997 / −15 in 12 files, all under `Percolator/Vault/` plus `ZTS.md`. **ELF unchanged:** `PercolatorVault.lean` is byte-identical (cmp), and no pin, manifest, toolchain or script changed. No `sorry` / `axiom` / `native_decide` / heartbeat bump was added. On origin/main (ZTS names branch `p6-vault-s03`). Files: this review; `audit-surface/vault-track.tsv` +1. Static review only (git show / archive); nothing was compiled.
```
LEDGER 3d55ef7: 18 same, 0 changed, 0 missing-unreviewed, 213 ok, 529 WEAKER   (= 161e0dd; no row moves)
VAULT  Audit/ 915 stripped (Vault 406 + VaultCpi 345 + SpotEquity 157 + All 7) + CrossAudit 422 = 1337 vs Impl 1795 = 0.74x (was 1179 / 0.66x); Audit/ alone 0.51x
       closure derived (not re-dumped): Audit/ alone ~834 / 1920 = 0.43x (0 Core: SpotEquity imports VaultCpi only); with CrossAudit ~3570 / 1920 = 1.86x (Core-only 2263 unchanged); PROOFS Vault 15,808 -> 21,195 stripped (+7 VaultSpot* files: Cpi7 1025, CpiBase 609, Equity 1227, Settle 1031, NoDilution 925, Frames 419, NV 148)
```
## 1. S03 statements (`Audit/VaultSpotEquity.lean`, in `VaultAllPromises` via `VaultAll:27`, proved by `vault_all_complete` `VaultWitnessOp29:317`; the AuditChecker covers Core only, so Vault pairing is by bundle, not checked)
- **S03.b `WithdrawVaultSpotEquityCap` (:81-102). Backward.** ∀ cpiH, a passing Op 3 / Op 9 under `LocalTxSetup` gives:
  - `0 < burn ≤ r0.shares ≤ S`, `E < 2^64` and the request `WithdrawCpiPayout` (`pay = 0 ∧ cpiTrace = []`, or one 9-byte `WithdrawCollateral(pay)` packet to `percProg`);
  - `pay ≤ ⌊burn·E/S⌋ ∧ pay ≤ E`, where `E = spotEquityOf pfl = capital + totalLockedMm` (pre-state bytes, :42);
  - `vault.lamports ≠ 0 → S' = S − burn`.
  - **vs old** `handleWithdrawVault_payout_le_spot_equity` (backward, under ~12 Verify hyps + a payment contract): that one bounded the actual SPL delta and stated `payout = payoutOfFull`, `delay = 0 → payout = live`. The new one bounds only the requested amount and has no equality. Exact pay exists only forward, in CrossAudit `WithdrawVaultSettles` (unchanged). It matches the ask's shape (bound from pre-state pfl), for any cpiH, with no Verify hyps.
  - **Status: partial** (≈BND + requested ≠ paid; it would be restored once ask 0 is accepted and the equality is stated backward). The proved theorem `withdrawVaultSpotEquityCap_proved` (`VaultSpotSettle:1046`) takes no extra hypotheses.
- **S03.a `VaultSpotNoDilution` (:124-170). Backward.**
  - Op 2: `0 < deposit` and a `DepositCollateral(deposit)` packet. Then `0 < S → vault.lamports ≠ 0 →` `0 < E`, `E + d < 2^64`, `0 < minted`, `S' = S + minted`, **`minted ≤ ⌊d·S/E⌋`** and `E·(S+minted) ≤ (E+d)·S`.
  - Ops 3 / 9 repeat the S03.b bound, adding `E·(S−burn) ≤ (E−pay)·S`.
  - **vs old `dispatch_spot_no_dilution`** (`mintSh = amount·totSh/navDep` exactly, plus the linked Core credit `capital' = capital + amount`, plus `_final_nav`):
    - **lost:** the equality (impl `:1323` is an exact `mulDiv64`, so under-minting a newcomer is unstated); the receipt credit `r1.shares = r0.shares + minted`; the `S = 0` dead-share arm (`:1316-1320`); and any Core credit. 3d55ef7 itself documents that CrossAudit is withdrawal-only, so `(E + d)` is hypothetical: with the stub cpiH that the NV uses, shares are minted and no tokens move.
    - **gained:** E is tied to pre-state bytes (impl enforces `navDep == totCap`, `:1310`); the bound holds for any cpiH.
  - **Status: partial.** `_final_nav` stays lost.
- **"Vault-only liveness" (Astra P1, 1b25b65)** swaps the premise `VaultLive c ms` (every writable account has lamports) for a guard on the `S'` conjunct only (`vault.lamports ≠ 0`; Agave reaps 0-lamport accounts on commit). It is a stronger statement than 56aefa5, and it is not exit liveness. It excludes nothing about Core: cpiH is arbitrary, and nothing is said about what Core does. **CPI boundary (P2, 3d55ef7):** docstrings only. The bounds cover requested packets, and only Ops 3 / 9 have linked token effects.
- **Hidden scope:** `vaultPfl` is pinned only on Op 3 (`VaultCpi:221`). Neither `DepositVaultSafetyAndAuth` nor `SettleMaturedChecks` states `vaultPfl.key = v0.vaultPortfolio`, so on Ops 2 / 9 the E in the bound belongs to an unpinned positional account (the impl checks it, `:757`). The fix is one conjunct.
- **Witnesses** (`VaultSpotEquityNV:90, :126`, `acceptMatcherCpi` stub, `mkChainTs` byte fixtures, not reached from genesis):
  - nonzero deposit into a non-empty vault: **yes**. 200k into S = E = 1M mints 200k, so 1:1 with no rounding.
  - Op 3 / Op 9 `pay > 0`: **yes**. 100k, where live = exitCap = 100k. **Not exercised:** a capped payout (exitCap < live), rounding, a `lockedMm > 0` term, an open-leg vault.
- **S03 row:** a lost → partial, b lost → partial; c–h unchanged (this range adds no forward statement). **0r/5p/3l** (was 0r/3p/5l); **0r/6p/2l** if S03.c credits CrossAudit's `WithdrawVaultSettles` (47ccb3a). Story stays **partial**.
## 2. Weakening / ELF / restore candidates (for the replacements owner; I edited nothing)
No statement is weakened. Vault.lean, VaultCpi.lean and CrossAudit are unchanged; `VaultAllPromises` only gains a conjunct. ELF unchanged.
- `TypedVaultDepositNoDilution.dispatch_spot_no_dilution`: **keep WEAKER**. Add `Vault.Proofs.SpotNoDilution.vaultSpotNoDilution_proved@3b911f34f8d0` as a partial lift (≤ in place of =, no Core credit, no receipt credit). `TypedVaultWithdrawSpotSafety.handleWithdrawVault_payout_le_spot_equity` (STRONGER via the Verify theorem): add `Vault.Proofs.SpotSettle.withdrawVaultSpotEquityCap_proved@4e2fd3bcb8cd` as the Audit lift. It is weaker than the Verify form (requested not paid, no `delay = 0` equality), so `PromiseCompBackwardSafety` stays protected. `dispatch_spot_no_dilution_final_nav`: no counterpart.
## 3. Issue drafts (FILED.tsv checked; dsl-sweep drafts grepped, no overlap; packet predicate → lean-svm#138; Op 9 `VaultSpotSettle` vs Op 3 `VaultSpotEquity` proofs measured: 175 / 1031 normalized lines shared, 106 in 9 runs ≥ 8, so small, no #294-scale mirror)
- **[dup] S03 arms restated.** `VaultSpotEquity:149-170` repeats the Cap `:81-102` binder for binder, and its extra NAV line is `withdraw_no_dilution_nat` (`CpiBase:57`, pure Nat). Likewise `:147-148` follows from `:146` (`deposit_no_dilution_nat` `:71`). The NV `:233-241` repeats `:190-195` on the same fixture. Change: drop the Ops 3/9 arm and both corollary lines, and keep Op 2. About −35 of 157.
- **[dup] Equity / runner helpers.** `spotEquityOf` (:42, Nat sum over bytes) is the same sum as `realizedEquity` (`Vault.lean:106`, wrapping UInt64 over the header). The same sum is open-coded at `CrossAudit:82, :95`, `VaultCpi:230` and `Vault.lean:184, :214`, so use one Nat def. `runVaultWith` (:34) duplicates `runVaultFull` (`VaultCpi:42`; identical if `linked = []` is the serialize default).
- **[lean-svm primitive] CPI-runtime lemmas in a Vault file.** The private `cpiAccountWritable_false_of_disjoint` (`CpiBase:418`) reuses the name of a lean-svm theorem with a different form (`CpiInvokeAuto:3592` @343d639). `cpiWritebackDataLen_le_max` / `_realloc` (:443, :451) belong next to `Runtime:354 cpiWritebackDataLen_le`. `decodeCpiInfos_mem_*` exists 3× (`CpiBase:288`, `Cpi7:506`, `Reward/Proofs/RewardCrossGuards:505`); one `decodeCpiInfos_mem_iff` (∃ k < n, info at base + 56k) replaces all three. `slot_isDup_false` (`CpiBase:84`) is also in Governance (`GovernanceHelpers:161`); make it `LocalTxSetup.slot_isDup_false`. Related: lean-svm#150.
## 4. Suggested comments
> **#200 (S03 row, 161e0dd..3d55ef7).** S03.a and S03.b move lost → **partial** (now 0r/5p/3l; 0r/6p/2l with CrossAudit). `WithdrawVaultSpotEquityCap` and `VaultSpotNoDilution` are backward, hold for any cpiH, and use E = capital + lockedMm from pre-state bytes, in `VaultAllPromises`. Not yet equal to 3cd058e:
> (1) Op 2 states `minted ≤ ⌊d·S/E⌋`, but the impl and the old theorem are exact: please state `=`, plus `r1.shares = r0.shares + minted` and the `S = 0` dead-share arm.
> (2) No linked Op 2 statement exists (Core credits `capital + d`), so the `(E+d)` NAV bound is about a request.
> (3) Op 3/9 bound the requested packet with no equality backward; state `pay = auditWithdrawPayout` in `Audit/`.
> (4) Pin `vaultPfl.key = v0.vaultPortfolio` on Ops 2/9.
> (5) Witness a capped payout (exitCap < live), rounding and `lockedMm > 0`; today's fixtures are 1:1 and flat.
> (6) ≈BND (`LocalTxSetup`) is still pending ask 0.
> ELF unchanged; no statement weakened.
>
> **#247 (Vault, 3d55ef7).** Audit/ 757 → 915 stripped (+157 SpotEquity, 0 Core); with CrossAudit 1337 / 1795 = 0.74×. Proofs +5.4K (7 VaultSpot* files). Savings: drop S03.a's Ops 3/9 arm and the corollary lines (−35 Audit); use one equity def and `runVaultFull`; move the CPI-runtime lemmas to lean-svm (lean-svm#150).
