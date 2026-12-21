# Review 97abf93..d62c15b (#330 B1 ZTS Half 1: 5f0ac1f / f9da7b2 / d62c15b)
Static only (git show / archive on read-bec5e1c; lean-svm 81e160f via read-lean-svm). Nothing built: upstream's "Astra 0/0/0 PASS, 12/12 certified" is unreproduced. Diff: 5 Lean files, +2244 / −20 raw (3 new `Percolator/Audit/ExitStep*.lean`, `Core/Proofs/VaultPayoutsFwd.lean`, `Percolator.lean` imports).
## 1. The generic (Q1)
- **Schema.** `def ExitStepIff P op roles Pre Enabled eff Eff` (Audit/ExitStep.lean:483). Under `PrefixWithDup n roles` (AgaveTxBounds + n ≤ len + `RolesAccept`, no LocalTxSetup), op byte and `Pre x c`, it gives four arms: `ok ↔ Enabled ∧ SplPre eff`; the `= false` form; rollback on ¬; exact `accts = Eff x s c` on success. Alias arm (:498): AgaveTxBounds ∧ `DupViolates roles ms` ⇒ `ok = false ∧ accts = c.accts`. `SplPre` (:435) = src / dst writable ∧ (signer ∨ pda) ∧ amt ≤ src ∧ no overflow.
- **Deviations from the #330 shape:**
  - (a) **Extra free `Pre` parameter.** The instances put `SplChainPre*SelfAuth` (owners, sizes, mint, state, not-native, self-auth) and the pda link there. The iff says nothing for txs outside `Pre`, and `Pre := False` makes any instance vacuous, so every instance's `Pre` must be audited.
  - (b) The alias arm drops the error code (no `.err 109`).
  - (c) Route, alias reject and pinned distinctness are hypotheses that each instance discharges.
- **Theorems** (Audit/ExitStepProofs.lean):
  - `exitStep_iff` (:475) is the "one-call" form, but it is specialised: roles all `.distinct`, `parsePrefixStrict` routing through `h.entry`, `VerifiedCpiEffectHandler (Fin n)`, self-auth SPL only (`hAuthSelf : spl.authAcct = spl.src`).
  - Arbitrary `roles`: `exitStep_iff_spl_selfAuth` :166, `_splDyn_selfAuth` :229, `_splClockDyn_selfAuth` :292 (Token-2022 only).
  - `exitStep_iff_nonCpi` (:101) is `.distinct` only.
  - There is no signer-authority (auth ≠ src) arm, so the user-signed Deposit / SubmitBid stages are not covered. There is no burn arm (SettleEpoch burnMode 1) and no hand-written-dispatch form (Reward 5/5, the Insurance / Vault queue ops).
  - So it is generic over the handler, but only for one effect shape, and only over `Fin n`-indexed handlers.
- **Repeated `[vault, mint, dst, vault]`: yes, the #34 form.** Every SPL arm requires `auth = src`. `hNodup4` (:486) is over the instruction slots `[tokProg, src, mint, dst]`, not the #22 CPI list with auth.
- **Duplicate accounts (DUP-TABLE).**
  - Core 9 / 21 / 25 are neutral. The instances use all-`.distinct` plus a proven 109 reject (`payout_alias_reject`, Instances:147, via `parseStrict7`), so that matches.
  - The must-cover ops (Core 11 / 19, Reward 0) have no instance. The only dup witness is the synthetic `mixedDupRoles6_witness` (:367), and the non-CPI arm cannot take `.dupOf` roles at all (Core 19 close, Reward 0 init).
## 2. Instances (Q2)
- **Per-op glue.** The six `{withdrawInsurance,withdrawBuffer,claimReward}_exitStep_{v1,dyn2022}` (Instances:331-416) are 2 lines each, over the shared `payout_exitStep_v1` (:233, 41 lines) and `payout_exitStep_dyn2022` (:277, 50 lines).
- **They are not derived from `exitStep_iff`.** `exitStep_iff*` has 0 consumers repo-wide (only `exitStep_iff` → `_spl{,Dyn}_selfAuth`, internally). The family proof transports `payout_spl*_prefix_iff` (VaultPayoutsFwd:458 / :551) from `VaultSlot` to `Fin 7`: `vaultToFin7` / `vaultInputs_eq` 29, `splModelPred_iff_payoutPre` 56, `parseStrict7_reject_alias` 53, `payout_alias_reject` 25. That is ≈ 290 raw lines, and it re-proves `splModelPred_iff_eval_splPre` (:48) and `alias_reject_of_parsePrefixStrict` (:406).
- **Verdict.** These are schema instances (one family proof for 3 DSL-declared ops), but bespoke content: the generic is missing a handler slot-type / index-map parameter (ACCEPT: > ~10 lines ⇒ fix the generic).
- **Other glue:**
  - `*_iff_of_exitStep` ×6: 2 lines each, plus private bridges of 37 / 29 lines;
  - `withdrawInsurance_exitStep_toStage`: 3 lines;
  - `withdrawInsurance_solventVC` (:755): 7 lines, but it rests on the private `withdrawIns_eff_delta` + `dex_withdrawIns_ledger_step` (≈ 190 raw). This is an Op 9-only, classic-only per-op ledger proof: `solvent_targetStep` / `preserves_chainTrace_step` require `cpiHandler = defaultCpiHandler`.
- **Re-proves content:** the payout family transport and the Op 9 delta. Neither is per-row; no row cites them.
## 3. Ledger (Q3)
- **Checker:** before 18 / 0 / 0 / 212 / 530 (97abf93 pins at d62c15b; no drift). Re-pinned at d62c15b (header + `reviewed_at` only): **18 / 0 / 0 / 212 / 530**.
- **B1 restored: 0 / 61.** No B1 group's op has an instance: Core 7 (core7 / -chain / -ni, 24 rows), Insurance 0 / 3 / 4 / 5 (8), Vault queue (11), Reward 0-4 (18).
  - Ops 9 / 21 / 25 are callee contracts for `B2.ownerpin` and `B3.ins-wd` / `B3.rw-core`, not B1 rows.
  - `claimReward_exitStep_*` is Core Op 21, not Reward ClaimQuote (`B1.rw-claim`).
  - Script: 45 new / changed public theorems vs 530 WEAKER baselines, 0 hits; control 18 / 18.
  - Refused: none was offered. Nothing was recorded `ok` in replacements.tsv.
- **For later restores:** an instance of the `ExitStepIff` schema, yes; derived from `exitStep_iff`, no. ACCEPT's restore reason must cite the generic, so decide which one counts before B2 / B3 cite these.
## 4. Audit surface (Q4)
- **Core Audit 1965 → 1965, Impl 1731 → 1731** (core-track +d62c15b). The new `Percolator/Audit/ExitStep*` is outside the counter: 1837 stripped (ExitStep 413, Proofs 709, Instances 715). Its public def + statement surface is ≈ 530. VaultPayoutsFwd 629 → 719. Net: +2224 raw, ≈ +1927 stripped.
- **Added alongside, nothing replaced.**
  - `PayoutSplV1Iff` / `PayoutSplDyn2022Iff` still take `LocalTxSetup`.
  - The promise bundle (BufferAndInsSafety:261 / 377 / 437) and VaultPayoutsNV still use the old `withdrawInsurance_splV1_iff` … and the `*_spl2022_ata170_iff` (VaultPayoutsFwd:658-789). Those now go through the new LocalTxSetup wrappers `payout_spl{V1,Dyn2022}_selfAuth_iff` (:514 / :609, ≈ 90 raw).
- **Dead / duplicate (≥ 100 lines, reportable).**
  - The six `*_iff_of_exitStep` (Instances:420-528, 109 raw) restate the same Props as the old iffs, with 0 consumers.
  - With 0 consumers: `exitStep_iff`, `_nonCpi`, `_splClockDyn_selfAuth`, `ledgerVC`, `ledgerEqVC`, `preserves_chainTrace_step` (+ `ExternalChainPreserves`), `mixedDupRoles6_witness`, `err_of_parsePrefixWithDup`.
  - Fix: point the bundle at the instance-derived iffs, then delete the old six iffs + the two LTS wrappers (≈ −150 raw).
## 5. ELF (Q5): none. No program file is changed, no .so / sha pin changes, and the lean-svm pin stays at 81e160f.
## 6. Verdict on #330 (Q6): PARTIAL (schema only)
- **B1 ops instantiated: 0 / 17** (Core 7 + the 16 hand-written ops). Rows: 0 / 61.
- **Done-when checklist:**
  - box 1: partial. `ExitStepIff` + roles + alias arm landed, but `exitStep_iff` is distinct / self-auth only.
  - box 2: partial. PayoutSpl*Iff restated as twins only; ClaimQuote / SettleEpoch / queue promises not restated.
  - box 3: 0 / 61.
- **Acceptance-rule violations:**
  - (i) Rule (c) / "fix goes into the generic": DSL-declared Ops 9 / 21 / 25 get ≈ 290 lines of family transport instead of instantiating `exitStep_iff_spl_selfAuth`.
  - (ii) §4 premise rule: `Pre` is an unconstrained premise beyond the per-op account-list premise. It should be fixed as a function of `eff` (the declared effect's `SplChainPre*SelfAuth`).
  - (iii) "not grandfathered": the old iffs remain the cited proofs.
- **Suggested #330 comment:** "Reviewed d62c15b (static). `ExitStepIff` (ExitStep.lean:483) with `PrefixWithDup` + `DupViolates` arm: good, and it is the #34 self-auth form. Ledger: 0 / 61 B1 rows. No B1 op (Core 7, Insurance 0 / 3 / 4 / 5, Reward 0-4, Vault queue) has an instance yet; Ops 9 / 21 / 25 feed B2 / B3. Before Half 2: (1) `exitStep_iff*` has no consumer. The 9 / 21 / 25 instances re-derive the iff from `payout_spl*_prefix_iff` through a VaultSlot→Fin 7 transport (≈ 290 lines). Add a slot-type / index-map parameter to `exitStep_iff_spl_selfAuth` so DSL ops instantiate it in ≤ 10 lines. (2) Fix `Pre` to the effect's `SplChainPre*SelfAuth` (a free `Pre` admits vacuous instances), and state `.err 109` in the alias arm. (3) Add a signer-auth arm (Deposit / SubmitBid), a burn arm (SettleEpoch), `.dupOf` for non-CPI (Core 19 / Reward 0) with a real NV, and a hand-written-dispatch form. (4) Point BufferAndInsSafety at the instance-derived iffs and delete the old six iffs + LTS wrappers; `*_iff_of_exitStep` are unused twins today."
