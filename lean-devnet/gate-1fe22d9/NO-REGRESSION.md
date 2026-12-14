# No-regression proof audit: percolator-lean d8dee78 (round 12) vs 1fe22d9 (round-13 candidate)

Date 2026-12-14. Read-only.
- Source: `/home/ubuntu/build-tree/read-bec5e1c` (`git show <rev>:<path>`; no checkout).
- lean-svm: a fresh read-only clone in the scratchpad (`git show 343d639:<path>`).
- Gate evidence: `/home/ubuntu/percolator-cli/lean-devnet/{gate-1fe22d9,user-behaviors-{864fb73,bec5e1c,de29e0e,aef8ab0},liveness-gate-d381ea9}`.
- GitHub (read only): percolator-lean #105 and #116–#165, lean-svm #69/#70. The #116–#163 issues have no closing comments; only #153 has one. Theorem names come from the closing commits and the 1fe22d9 docstrings.

Verdict words follow the task: **SAME** (identical statement), **STRONGER**, **WEAKER** (any added hypothesis, removed conjunct or narrowed scope, judged against that row's baseline), **MISSING**. Where a change both adds and removes something I write **MIXED** and spell out both sides.

## 0. Verdict

**Against round 12 (d8dee78): no regression. 0 WEAKER, 0 MISSING.**
- Every one of the 4,295 public theorems at d8dee78 exists at 1fe22d9 under the same fully qualified name. 4,291 have a byte-identical statement after normalizing whitespace and stripping comments.
  - The other 4 are 3 STRONGER (`open_*_delta`, generalized to `∀ allowMatcher`) and 1 SAME (`zw_ok`, proof-only change).
- Every changed d8dee78 definition that a public statement depends on is either equivalent or a weaker hypothesis bundle, which makes the theorem STRONGER (§2a). This includes private defs.
- Program source is identical: `git diff d8dee78 1fe22d9 -- Percolator ':!Percolator/Verify'` is empty. lean-svm 4adb202 → 343d639 changes no runtime or semantic-model file (§6).

**Compression commits.** The commits named "compress / refactor / collapse" changed **27** public theorem statements and 16 defs. All are SAME in meaning:
- 8c6502f: a binder rename `hM`→`_hM`, reverted in b5f5683.
- 6edd77b: `zw_ok`, where only the pattern-match proof changed.
- 0dc05e6, the "collapse TypedCertified\*" commit, which is also a #105 fix: 25 statements.
  - 21 of them only fold the conclusion into `CertifiedElfExec` / `CertifiedChainCommitOutcome` (TypedCertifiedElfBridge.lean), whose bodies are the removed conjuncts verbatim.
  - The Ewma and Matcher conclusions move into `EwmaCrankPost` / `MatcherConfigFields` (TypedCertifiedEwmaOracle.lean:78, TypedCertifiedMatcher.lean:33). Those bodies contain every old conjunct, and the new statements add machine-state readback, so they are STRONGER.
  - `certified_matcher_quote_bounds` now reads `machineSvmState z` instead of `post`; these are equal on account memory via the `AccMemEq` conjunct of `CertifiedElfWitness`.
  - `helperCall_serializeTxWithCpiSp_satisfiable` gains a conjunct.
- Defs touched by compression are each checked in §2a. The 12 public theorems deleted by a compression commit (0dc05e6) were moved verbatim to lean-svm `CertifiedProgramAuto.lean:30-59`.

**Theorems added after d8dee78 (the #130–#163 closures, issue by issue in §7).** I compared each one's baseline (the gate report that cited it, otherwise its first appearance) with 1fe22d9 (§2b). Every statement change came from a reviewer "fix" commit, not from compression. The changes that are WEAKER or MIXED in form against their own baseline are:

1. `genesis_resolve_insLp_queued_payout_loss_bound` (#158, cited by the UB-aef8ab0 REPORT): adds `hNoOrphan`, and the bound moves to the post-sweep state. Satisfied on round 12/13 (C-1).
2. `ins_delayed_request_and_withdraw_from_genesis` (#136): adds `hpeekR` (C-2).
3. `dispatch_oracleAmm_reducing_adl_exists`, `dispatch_oracleAmm_close_short_mode4_exists` (and `close_long_mode1_adl`, which is SAME against its de29e0e gate baseline): add the `link` premise.
4. `vault_lp_history_rule_bounded_ni` (#131/#150): adds `hLive`.
5. `step_vaultWithdrawCpi_ni` and the `VaultLpStep` / `CompiledVaultQueueStep` / `CompiledInsBufQueueStep` / `DebtChainStep` / `LinkedInsWithdrawExec` step relations: assumed effects were replaced by actual compiled dispatch runs. Side conditions were added (wire, `hRecRO`, `hRetain`, `hDisp`/`hOp`), and `corePflCredit` was dropped.
6. `winddown_composed_exit_from_genesis_book` (#146, UB-aef8ab0): a future-state hypothesis was replaced by a present-state one. Not formally comparable.
7. `winner_fronted_op23_op10_op7_exact_chain` (#162): the free `payout` is now fixed to the full balance (partial withdrawals are no longer covered), and `destOwner` was added.
8. Gov/Inc: `compiled_inc_trace_projects_to_{claimTrace,targetClaimTrace}` (`hEp` / `hWf`), `GovRealmCfg.WellFormed.canonicalPda`, and the certified Gov/Inc liveness theorems (`initSp`, `hSp`, `hFit`, added by aef8ab0 because the previous form was unsatisfiable).

For every item, the added premise holds in a real round-12/13 flow, or it replaces something that was previously assumed or vacuous. The evidence is per row in §2b/§2c.

**#105.** It went from absent at d8dee78 (a stated trust assumption of the round-12 gate) to a kernel theorem at 1fe22d9 that binds the exact SHA-256 of both ELFs. It is still conditional on `art` and `obs`, and `obs.sourceCorr` is not discharged for Core or Vault anywhere (§5). This is STRONGER than round 12.

**Residual items (not regressions).**
- (a) The open #105 obligations (§5).
- (b) 43 Verify files are not reachable from `Percolator.lean`, including the #105, #162 and #163 headline files. Upstream's default `lake build` skips them; our gate builds every `Percolator/Verify/*.lean` and covers them (§6).
- (c) The lean-svm hygiene/axiom auditor was reimplemented. For the headline money theorems, the standard `#print axioms` output independently shows only `[propext, Classical.choice, Quot.sound]` (§6).
- (d) About 280 changed statements of **non-headline** theorems (helpers, witnesses) were not read individually. All of them changed in fix commits, none in compression commits.

## 1. Method and limits

- **Extraction.** I wrote my own extractor (`tools/extract.py`) over every `Percolator/Verify/*.lean` file at d8dee78, at 1fe22d9, and at each of the 108 linear commits between them.
  - It strips comments, tracks namespaces, and records each declaration with its file and line.
  - For a theorem it keeps the statement, which is the text before the top-level proof `:=`. It handles `let`/`have` inside statements.
  - For a def, structure or inductive it keeps the full text.
- **Comparison.** Textual, with whitespace normalized, for public and private declarations.
  - Per name I tracked the first-appearance statement, every change and its commit, and deletion.
  - A deleted name was matched to a renamed or moved name by identical statement body or by short name.
- **Defs behind identical text.** For each SAME headline theorem I computed the transitive def-closure of its 1fe22d9 statement (short-name resolution, depth 5). I intersected it with the defs whose text differs between that row's baseline and 1fe22d9 (`tools/defhit2.py`).
  - The semantic hits are judged in §2c. Witness fixture data (`mwChain`, `mw*Acct`, `wit*`, `wWord`, `ammTxSpecs`, …) only feeds non-vacuity witnesses, which the green build re-proves.
  - Private defs used in d8dee78 public statements: 79 changed and 101 gone. The ones referenced by a public statement are only `private` → public (`DepositLayout`, `DepositReadback`, `DepositCpiFrame`, `DepositCfg`) or witness state (`pvState`, `pvAcc`, `insState`, `insAcc`, `wit*`).
- **`include` / `variable`.**
  - The `include` lines are identical at d8dee78 and 1fe22d9 (23 = 23).
  - The new `variable` lines are implicit data binders. One hypothesis-typed variable, `{h : GeneralOp7TrailHyps …}`, is confined to private sections (`TypedVaultOpenTrailGeneral.lean:1019-1182, 1495-1731`).
  - `variable {Q : Quad}` became `{Q : PBQuad}` in `TypedBufferShortfallAccounting`. `PBQuad` (`TypedPoolBucketTradeRules.lean:38`) has the same three fields `d m p` as the old private `Quad`, and the binder is used only by private helpers.
- **Headline set: 475 theorems.** It is the union of:
  - (i) every theorem name cited in the gate reports (UB-864fb73, UB-bec5e1c, UB-de29e0e, UB-aef8ab0, the LG-d381ea9 REPORT and its `LivenessChain*`/`SafetyMap*` `.lean` files, gate-38ebfbc) and in issue bodies #105 and #116–#165;
  - (ii) every 1fe22d9 theorem whose docstring says "Headline" or names one of those issues;
  - (iii) every public theorem first introduced by a commit whose message references #116–#163 and that falls in (i) or (ii) (§7).
- **Baseline per theorem.**
  - d8dee78 if the theorem exists there (313 theorems).
  - Otherwise the gate rev that cited it (de29e0e or aef8ab0).
  - Otherwise its first appearance.
- **Not done.** I did not rebuild. I relied on `gate-1fe22d9/proofs-log.txt` (PROOF-EXIT=0, 1553 "Audit PASSED", 0 FAILED). I did not read the ~280 changed non-headline statements one by one.

**Counts over the 475 headline theorems: SAME 410 (311 with baseline d8dee78), CHANGED 63, ABSENT 2 (moved).** All 65 non-SAME rows are in §2.

**Deletions.** 97 public theorems were deleted within the window. None existed at d8dee78, and none was cited by any gate report or issue.
- 12 were moved to lean-svm by 0dc05e6; I verified them identical.
- For the rest I spot-checked only `TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_equity`. It became `totalFee_le_equity_no_gain` (:257, with the `hNoGain` struct field moved to an explicit `AllSteps` premise) plus the unconditional `totalFee_le_equity_plus_gain` (:227).
- I did not check whether every other deleted theorem is subsumed.

## 2. Headline rows that are not textually SAME (65 rows)

### 2a. Theorems and defs that exist at d8dee78

| theorem / def | d8dee78 → 1fe22d9 | verdict | exact diff |
|---|---|---|---|
| `TypedOpenOwnerScopedNi.open_simple_and_vault_delta` | :2636 → :2606 | STRONGER | Adds `{allowMatcher : Bool}`; the conclusion `OpenPortfolioRuleDelta` becomes `OpenPortfolioRuleDeltaWith allowMatcher`. `OpenPortfolioRuleDelta := OpenPortfolioRuleDeltaWith true` at both revs (d8 :1279, final :1333), so `true` gives the old statement, and `false` also excludes the `matcherFill` constructor (36396f7). |
| `…open_refresh_clear_claim_delta` | :3943 → :2957 | STRONGER | Same change. |
| `…open_liquidate_delta` | :4588 → :3538 | STRONGER | Same change. |
| `TypedVaultWithdrawExists.zw_ok` | :422 → :401 | SAME | The signature is unchanged; only the pattern-match proof changed (6edd77b). |
| `TypedVaultCpiDischarge.pv_coreFacts_pda` / `_offCurve` (#165) | :2463/:2468 → :1215/:1222 | SAME | `private` was removed (1fe22d9); `AccountView.dataPtr (pvAcc 4)` became `(pvAcc 4).dataPtr`. They were absent between 6edd77b and 38ebfbc, which was the #165 red build. |
| def `TypedLiqMultiLegComplete.MultiLegMode0Conditions` | :188 → :37 | STRONGER | Hypothesis bundle. bee5fb1 (#143) replaces fields `equityBreach` and `eligible : capital+lockedMm+posPnl < cachedMm` with `cachedPositive : 0 < cachedMm`, which `eligible` implies. The old form still converts (TypedLiqMultiLegComplete.lean:541). |
| def `TypedLiqMultiLegComplete.TargetBreach` | :1004 → :209 | STRONGER | Hypothesis bundle. `… < newMarginNat` becomes `… < newMarginNat + legLossNat` (bee5fb1). |
| def `TypedToken2022Chain.DmpLift.UPred` | | SAME | `:= TypedTradeWire1.UPred w _k a` (TypedTradeWire1.lean:694), which is the old body verbatim (2c859fc). |
| defs `TypedVaultWithdrawSpotSafety.ActiveSpotSpec` / `ActiveSpotInputSpec` / `ActiveLegValuation` | | SAME | bcbfcff factors them into `private def ActiveSpotCore … (post)` (:21-37); the `post` lambdas (:40, :1363, :1386) are the old trailing conjuncts. |
| defs `TypedSameSlotPoolTrace.insStepFlow` / `vaultStepFlow` | | SAME | 7a96b0e factors them into `mkStepFlow` (:66) with `(1,2)` and `(2,3)`, the old opcodes. |
| def `TypedRewardLinkedStrip.setLink` | | SAME | `swapCpi h l` = `{ s with cpiHandler := h, linkedCalleeProgs := l }` (lean-svm LinkedCpiAuto.lean:33). |
| witness or proof-valued defs (`mwChain` ×3, `witChain`, `positiveCapTwo_mode0`, `mode0ConditionsOfCovered`, `Token2022*Run_of_*`, `thaw_scope`, `mkTwoLegMode1Core`, `batch_step_buildHyps`) | | n/a | Only bodies changed; the build re-checks them. |

### 2b. Theorems added after d8dee78

| theorem | base: file:line → 1fe22d9 | changed in | verdict | exact diff / note |
|---|---|---|---|---|
| **C-1** `TypedResolveDebtTrace.genesis_resolve_insLp_queued_payout_loss_bound` (#158; UB-aef8ab0 REPORT) | aef8ab0 :214 → :217 | 0f40193 (fix) | **MIXED** | **Added hypothesis**: `(hNoOrphan : ∀ b m, cN.accts b.mktKey = some m → (mktOf m).insuranceAuth ≠ 0 ∨ (mktOf m).rewardRecipient = 0)`. **Changed conclusion**: the bounds use `Market.read t` (post-`sweepResolvedDust`, the real post-state) instead of `mid`, and a new conjunct gives `ins(mid) ≤ ins(t)`. The new bound does not imply the old `mid`-bound. `hNoOrphan` feeds only `sweepResolvedDust_ins_nondec`, and it holds on round 12/13: all four markets have `insuranceAuth` = InsuranceModule pool PDA (`lean-mainnet-v9.json:321,356,620,663`, `insuranceAuthMode: module`). |
| **C-2** `TypedGenesisNonFlatExits.ins_delayed_request_and_withdraw_from_genesis` (#136) | 6854d4d :162 → :170 | 79a2aea | **MIXED** | Adds the hypothesis `(hpeekR : peekPoolKind inputR s0 = .ok kind s0)`, which names the pool-kind byte. Adds the conjunct `handleRequestWithdraw inputR s0 = .ok () s1`. This predates both gate reports. |
| `TypedWindDownGenesisFull.winddown_composed_exit_from_genesis_book` (#146; UB-aef8ab0) | aef8ab0 :60 → :61 | e5d5ab2 | MIXED (not formally comparable) | The hypothesis `∀ c', (∃ tr : AgaveTrace cN c', VaultScopedTrace tr) → DynMarginFits w c'` (a per-leg `MarginFits` assumption over every future state) becomes `BookMarginFits w mk cN`: a present-state, per-portfolio u64-sum bound (`PflMarginFits`) for portfolios with an open leg on `mk` (TypedWindDownDynProbe.lean:51). Neither implies the other formally. The new one can be checked against the actual state. |
| `TypedLiqMode1Headline.handleLiquidate_mode1_exact` (#132; UB-de29e0e) | de29e0e :93 → :539 | c3cd007, ec0463a, 5d9b7c3, 2ea06f1 | STRONGER | `hPF`, `hKeepFrame` and `hCpiFrame` gain antecedents, so these hypotheses are weaker. The conclusion pins the compiled chain (`settleAndRefreshLeg … = .ok 0`, `liqFreshCheck`, `liqFeePrep`, `liqFeeBlock`, `liqTail`, `MPq`). |
| `TypedOpenStepLiqTx.handleLiquidate_step_equity` (UB-de29e0e) | de29e0e :46 → :138 | c3cd007 | STRONGER | The existentials `i`, `mode`, `rawClose`, `eqSettle`, `legEqSettle`, `feeBase` become `let`s computed from the compiled run. All old conjuncts are kept. |
| `TypedVaultLpHistory.vault_lp_history_rule_bounded_ni` (#131/#150) | 5c1ad72 :240 → :149 | f479637, 82070cc | MIXED | **Adds** `(hLive : VaultLiveAt … c0)`: the vault exists and is live at the start. **Adds** conjuncts `onlyCap = true → NavPerShareNonDecreasing …` and `VaultLiveAt … cN`. The step relation changed too; see `VaultLpStep` in §2c. |
| `TypedVaultLpStepProof.step_vaultWithdrawCpi_ni` (#150) | f479637 :142 → :148 | 82070cc, ed4c182, 36396f7, 3786193 | MIXED | **Removes** the assumed `hTotPost`, `hCoreCpi`, `hMag0`, `hHdr0` and `hCapLe`; the Core CPI now actually runs under `vaultLinkedPre`. **Adds** wire premises `hWr5`, `hRecRO`, `hRoom`, `hFit`, `hNmLe`, `hTrailNd` and `hTrailMk`. |
| `TypedVaultLpHistory.vault_lp_delta_no_unpinned_matcher_fill` (#150) | ed4c182 :257 → :242 | 36396f7, 3786193 | MIXED | **Adds** `∧ OpenPortfolioRuleDeltaWith false before after`. In the takeover branch, `∃ cPv, TakeoverKeeperDelta … ∧ VaultTakeoverGateCert` becomes `VaultTakeoverGateCert cfg c after`, now built from a linked-CPI run (`hLiq`, `hFeeLe`) instead of constructor fields that were assumed. |
| `TypedVaultLpTakeoverCore.core_liquidate_takeover_keeper_delta` (#150) | 5c1ad72 :70 → :71 | ed4c182 | MIXED (no net loss) | Drops the hypotheses `hInv`, `h22`, `hSig`, `hScope` **and** the conjunct `w.Inv c'`. Invariant preservation for this step is still proven by `vault_takeover_cpi_preserves_world_inv` (TypedVaultLpStepProof.lean:227) and `pv_takeover_preserves_world_inv` (TypedVaultLpTakeoverLink.lean:201). |
| `TypedOracleFieldFrameFinal.dispatchFrame` (#139) | fb45546 :464 → :258 | 79a2aea | STRONGER | Hypothesis `hInv` deleted. |
| `TypedClearDeadLegFresh(Tx).core_dispatch_clearDeadLeg_shortfall_siblings_fresh`, `…_witness` (#160) | afb9d03 :244 → TypedClearDeadLegFreshTx.lean:18 | 4042543 | STRONGER | Conclusion adds sibling `lastRefreshSlot = curSlot` and market-provenance conjuncts. |
| `TypedOp23OracleAmmDispatch.dispatch_oracleAmm_reducing_adl_exists`, `TypedOp23CloseShortCor.dispatch_oracleAmm_close_short_mode4_exists` (#140) | 318af23 :35/:98 → :46/:101 | a6e636e | **WEAKER (one premise)** | Adds `(link : q.pfl = f.lpData ∧ pre.M.marketId = q.mid ∧ q.ramping = marketRampingFlags pre.M sM.slot)`, which ties the quote to the real accounts. Any real matcher call satisfies it. This predates both gate reports; `dispatch_oracleAmm_close_long_mode1_adl_exists` (UB-de29e0e) is SAME against de29e0e. |
| `TypedOp23LpGrowDispatch.dispatch_oracleAmm_lpGrow_mode4_exists` (#157) | 042a877 :80 → :179 | 6c0518c | MIXED (abstract → real) | The free `q.quote` is replaced by the real `OracleAmmMatcher.dispatch/entrypoint ammInput`, with the account links `hCtxAcc`, `hSlotAcc`, `hLpAcc` and `entryPre`. |
| `TypedOp23SettledBatch.dispatch_op23_reducing_batch_settled_{exists,of_cpiReady}` (#145) | d1ca5c3 :134/:183 → :141/:199 | 042a877 | STRONGER | Each offer adds the exact compiled steps (`matcherOfferRead`, `validateMatcherLeg`, `matcherOfferWrite`, `dispatchOfferCore`). |
| `TypedMode4BothImDispatch.entrypoint_op23_bothIm`, `TypedMode4BothIm.tradeNettedCore_bothIm` (#159) | c6d3023 → :248 / :112 | e28b85c, 4d3f969 | STRONGER | Conclusion becomes `Op23BothImPost`, which contains every old conjunct plus `k` = the instruction byte, settle-context bindings and the `settleMatcherOffersLoop` run. `NettedBothImEnforced` adds the `nettedBilateralClose` run. |
| ABSENT `TypedMode4BothImOp23.{dispatch_op23_bothIm, handleTradeWithMatcher_bothIm}` | f451d32 → `TypedMode4BothImDispatch.*` | 4d3f969 | moved, STRONGER | Same hypotheses; conclusion is `Op23BothImPost`. |
| `TypedAuthenticInterleavedPoolHistory.interleaved_agave_module_pool_nav`, `TypedAgavePoolHistoryProjection.agaveTrace_{general_pool_nav,projects_committedPoolHistory}` (#133/#149) | 1bb309f → :191 / :156 / :107 | ad302a4, 65c5165 | MIXED (trace type replaced) | The input trace becomes the authentic `InterleavedPoolTrace` / `AgavePoolTrace` / `AgaveGeneralPoolTrace` instead of `w.AgaveTrace` + `VaultScopedTrace` + assumed `AgaveTracePoolOk`/`Exact`. The conclusion adds `log.length = tr.length`, `log.map … = tr.chains`, `SnapLogContinuous` and per-edge `nav.Good ∧ PoolNavEdgeFacts`. |
| `TypedResolveDebtTrace.genesis_agaveTrace_establishes_marketDebtHistory` (#158; UB-aef8ab0) | aef8ab0 :132 → :133 | 0f40193 | STRONGER | Conclusion adds `AgaveTraceAligned w tr log`. |
| `TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_freeCap_plus_lockedMm` (#137) | d0353f9 :259 → :274 | a9dc74e | SAME in meaning | `hNoGain` moved from a `SlotLiqStep` field into an explicit `AllSteps` premise. |
| `TypedGovSafetyTrace.compiled_gov_dispatch_owner_only_decrease_or_close`, `TypedIncDispatchStep.compiled_inc_dispatch_cross_user_non_interference` (#154) | 92f6533 :251/:184 → :253/:205 | 5355d77 | STRONGER | `hUniq` gains antecedents (`ix[0]=2/3 → metas[0] ≠ realm/cfg →`). |
| `TypedIncDispatchStep.compiled_inc_trace_mint_cap_and_supply` (#154) | 92f6533 → :186 | 5355d77 | SAME in meaning | The trace index `cum` is removed. `supply = supply0 + cum` becomes `supply0 ≤ supply`, and the exact link reappears as `subCum ≤ supply − supply0` in the projections. |
| `TypedIncSafetyTrace.compiled_inc_trace_projects_to_claimTrace` (#156) | 92f6533 :170 → :270 | 5355d77 | MIXED | The per-step `hEpochClaim` (a claim about all steps) is replaced by the present-state `hEp`. The conclusion adds `subCum = sumTo …` and `subCum ≤ supply − supply0`. |
| `TypedIncSafetyTrace.compiled_inc_trace_projects_to_targetClaimTrace` (#156) | 92f6533 :46 → :137 | 5355d77 | MIXED | **Adds** `(hWf : cfg.WellFormed)`. `hCap` changes from all `c'` to the present `c` (weaker). The conclusion bound is `supply − supply0` instead of `cum`. |
| `TypedGovPropAuthTrace.compiled_gov_trace_proposal_passed_authorized` (#154) | 92f6533 :101 → :94 | 5355d77 | changed predicate | `PropFinalizeWitness` gains a `c0` argument (def changed; not judged further, governance only). |
| `TypedCertified*` (19 rows, #105) | da25606/916ea13 → final | aef8ab0, 0dc05e6 | STRONGER, except Gov/Inc liveness = MIXED | aef8ab0 binds `StrictElfArtifact env entry opts` to `expectedElfSize expectedSha256Hex`; before, any artifact qualified. `CertifiedMachineOutcome` gains `a.elfBytes.size = sz`. 0dc05e6 folds the conclusions into abbreviations with identical bodies (§0). For Gov/Inc liveness, aef8ab0 **adds** `initSp`, `hSp : StackSpAccAgreement` and `hFit : CommitSlotsInAccMem`; the earlier `serializeTx` (`STACK_MEM_HI`) premise is unsatisfiable for helper-calling programs (`TypedCertifiedElfNonVacuity.lean` header), so the earlier statement was vacuous. |
| `TypedWinnerFrontedChain.winner_fronted_op23_op10_op7_exact_chain` (#162) | bf8983b :49 → :51 | 1f570c9 | **MIXED: narrowed** | **Removed**: the free AMM premises (`hCpi`, `ammEntry`, `retAgree`, `ammHdr` over an arbitrary `tAmm`), replaced by the concrete `oracleAmmCpiHandler K.matcherProgKey c0.slot` plus `mcRet`. **Narrowed**: the free `{payout}` binder and its withdraw premise (`0 < payout ≤ H2.capital …`) are gone, so payout is fixed to `H1.capital + L1.posPnl` (full withdrawal; final capital `= 0` instead of `capital − payout`). Partial withdrawals after the fronted close are no longer covered. **Added**: `WinnerFrontedSplPre.destOwner : tokW0.splOwner = K.ownerWKey`, which is also concluded. See §3. |
| `TypedWinnerFrontedWitness.winner_fronted_op23_op10_op7_concrete_witness` (#162), and witnesses `witness_history_*_headline`, `witness_vaultSetMatcherCpi_headline`, `witness_case{A,B,C}_*`, `issue157_all_three_lp_regimes_witnessed`, `gRunMode4Entry`, `same_market_three_tx_no_loop_witness`, `inc_two_lp_claim_liveness_witness` | various | fix commits | STRONGER (witness) | Each adds conjuncts: real `OracleAmmMatcher.entrypoint` runs, `ed25519IsOffCurve … = false`, InitEpochPool birth, and similar. |

### 2c. SAME-text headline rows whose hypothesis or conclusion types changed after their baseline

| def (used by) | changed in | verdict for the theorems using it | note |
|---|---|---|---|
| `TypedLiqSlotFeeBound.SlotLiqStep` (7 rows, #137) | a9dc74e | STRONGER | A step structure used as a hypothesis. The `hNoGain` field was removed, so more traces qualify; the no-gain variants take it explicitly (above). |
| `MultiLegMode0Conditions`, `TargetBreach` (4 rows) | bee5fb1 | STRONGER | §2a. |
| `TypedVaultLpStep.VaultLpStep` (`vault_lp_*` rows, #131/#150) | 3786193 (P0) | MIXED | The withdraw/takeover constructors now carry a single atomic linked-CPI run (`vaultLinkedPre`): "ZERO `deferredCoreCpiHandler`, ZERO assumed `pvRequireExitGate` / `hPostTakeoverGates`". Wire side-conditions were added. The modelling premise `hRecRO` (protected receipt not writable) now also applies to `vaultWithdrawCpi` and `vaultTakeoverCpi` (:128, :147); before, only `bPv.key 1/2 ≠ otherRecKey` was required. It was already present for `coreDispatchNonOwner`, `coreOracleAmmFill` and `vaultDispatchRO` (3786193^:50,66,88). Steps that list the protected receipt as writable are excluded, not proven harmless. |
| `TypedVaultLpDelta.VaultLpConfig` | 36396f7 | MIXED (config) | Adds a field `allowedMatcherProg` and the facts `≠ splTokenProgId`, `≠ systemProgId`. |
| `TypedVaultQueueNiTrace.CompiledVaultQueueStep` (`compiled_vault_queue_ni`, #134; SAME against de29e0e) | a517a18, a9207b0 | MIXED | The assumed `hCpiPost` is replaced by `VaultWithdrawCpiContract`. **The `corePflCredit` constructor, which carried an assumed `hNonLoss`, is removed**, so the trace covers fewer Core steps. The linked CPI comes in a9207b0. All of this predates the de29e0e gate citation. |
| `TypedInsQueueNiTrace.CompiledInsBufQueueStep` (#134/#148/#163) | a517a18, a9207b0, d059781 | MIXED → mostly STRONGER | Adds `hDisj` and `hExt` to the external-step constructor. Assumed `buffer = …` / `insurance = …` equalities become `SameGhostCounters` plus pool read-only facts. a9207b0 **deletes** the assumed `mktBufEq` / `mktInsEq`. d059781 **adds** an `insLiquidityLinked` constructor, so more steps are covered. |
| `TypedInsQueueNiOpp.LinkedInsWithdrawExec` | 697b5ef | MIXED (assumed → derived) | About ten assumed wire facts (`hKind`, `hRun`, `hParse`, `hCore`, `hMkt`, …) are replaced by a real `InsuranceModule.dispatch` run (`hDisp`) plus `hOp`, `hPool0` and **`hRetain : burn < pool.totalShares`**: another LP's withdrawal in the trace must leave shares in the pool. That holds whenever the protected LP still holds shares. |
| `TypedResolveDebtSteps.DebtChainStep` (#158/#163) | 0f40193 | MIXED (narrowed to real txs) | The `live` constructor adds `hOp : ix[0] = o.code` and `hDisp : Core.dispatch … = .ok () sPost`. Every real Core transaction satisfies them; steps that run a handler without dispatch no longer count. |
| `TypedSameSlotPoolTrace.insWithdrawPayout` (#138) | 2855f55 | changed model | The modelled insurance payout is now 0 unless the market account is owned by Core, has the market magic, and its `marketId` matches the pool. These are the same checks the handler performs; I did not verify that equivalence. This predates both gate reports. |
| `TypedGovUnlockLayout.GovRealmCfg.WellFormed` (gov rows) | 92f6533 | WEAKER-form (one hypothesis field) | Adds `canonicalPda : tryFindPda … = some (escAuthKey, bump)`, meaning the realm uses the canonical bump. Governance only. |
| `TypedGovSafetyTrace.CompiledGovStep` | 5355d77 | STRONGER | Same `hUniq` antecedents as above. |
| `TypedMode4BothIm.NettedBothImEnforced`, `Op11BothImPost` (#159) | e28b85c | STRONGER | Adds the `nettedBilateralClose … = .ok () s3 ∧ s3 = post` binding. |
| `TypedOp23BatchTypes.BatchStepReady`, `TypedOp23SettledOracleAmmHyps.SettledMatcherPreCoreHyps` | a6e636e, 042a877 | technical | The stack bound reference changes from `sI.stackSp` / `s.stackSp` to `f.ctxBuf` / `freshCtx`. |
| `TypedCertifiedElfBridge.{StrictElfArtifact, CursorScratchRuntimeObligations, CertifiedMachineOutcome}` | aef8ab0, 0dc05e6 | STRONGER / SAME | Now bound to `sz hex`; moved verbatim to lean-svm `CertifiedProgramAuto.lean:30-124`. |

## 3. Re-read at 1fe22d9 of theorems with post-closure reviewer fixes

- **#162, `winner_fronted_op23_op10_op7_exact_chain`** (TypedWinnerFrontedChain.lean:51-147; I read the binder list).
  - There is no `maxFrontBps = 0` or `insFronted = 0` hypothesis. Instead, `hPost1` (:93-105) requires `0 < M1.maxFrontBps` and `M1.realizedPool < L1.posPnl`, which forces the fronted branch.
  - The conclusion gives `(Market m2).insFronted = M1.insFronted + fromIns ∧ 0 < insFronted` (:139-140), `tokWFinal.splAmount = tokW0.splAmount + payout` and `vltFinal.splAmount = vlt0.splAmount − payout`, with `payout = H1.capital + L1.posPnl`.
  - Scope limits:
    - `hMode : mode = 1`, `hSide : takerIsLong = 1`.
    - `hOtherFlat`: every other leg of the winner is flat. A cross portfolio (long BTC + short ETH) is outside this theorem.
    - After 1f570c9, full withdrawal only.
    - `hWdr` requires the payout to fit the dex `totalCapital`, `vaultBalance` and SPL vault balance. These are assumed, not derived.
- **#150, TypedVaultLp\* (3786193 P0)**: §2b and §2c `VaultLpStep`.
- **#152, a112c9b**:
  - `compiled_lp_a_end_to_end_queued_payout` (TypedVaultQueueStory.lean:56) has an unchanged statement since 249c330.
  - `compiled_lp_a_exit_liveness` is SAME against its aef8ab0 baseline. dc42c7f, before that gate, had replaced its disconnected `EndToEndVaultHyps input a ix progId s` with the actual linked withdraw tx.
  - a112c9b changed witness and helper theorems and `LegitimateTradingLoss` (takeover branch → `AuthenticTakeoverKeeperDelta` + the 3786193 fee-gate cert).
  - The loss budget `L` of `CompiledVaultLiveQueueTrace` is accumulated from actual per-step `vaultCapNav` deltas (TypedVaultQueueLiveStep.lean, `snoc … addStepOpt L lossDelta`). It is not assumed.
  - LP matcher fills are their own constructor (`coreOracleAmmFill`, `target : lpPflKey = b.key 3`); `coreDispatchNonOwner.hNoLpMatcherFill` only partitions the cases.
- **#105, 0dc05e6**: §0 and §5.

## 4. #163: `ins_resolved_delayed_exit_end_to_end` (TypedInsResolvedExitEndToEnd.lean:109-224)

**Conclusion (:179-224).** Here `sR` is the RequestWithdraw tx and `sW` is the Withdraw tx; `xCap = req*(i0+f0)/s0Sh` comes from request-time state, and `pay = wdPayNat …`. The theorem proves:

- `InsuranceModule.dispatch sR = .ok () s1` and `a.chain = commitTx … s1`.
- `ProtectedInsReceipt b.chain …` with cap `xCap`.
- At withdrawal time: `STATUS_RESOLVED` with `insFronted = 0`, and `0 < sPre`.
- `InsuranceModule.dispatch sW = .ok () sPost`, with exact pool `totalShares` and receipt-shares debits.
- Payout floor: `proratedClaimPayout burn i1 s1Sh xCap req ≤ pay`, with `=` when the delay is greater than 0.
- Write-off loss bound: `burn*xCap/req − ceilDivN(burn*traceTotalDebt) sPre ≤ pay`, and `xCap − … ≤ pay` when `burn = req`.
- The no-saturation case is **not a hypothesis**; it is a conditional conjunct. Under `(∀ r ∈ debtLog, AllActiveNoSatLoss …)` the same bounds hold with `traceUncoveredDebt`, and `traceUncoveredDebt = 0 → burn*xCap/req ≤ pay ∧ (burn=req → xCap ≤ pay)`.
- **Payout conjunct**: `0 < pay → ∃ payout, payout.toNat = pay ∧ splBalance sPost destW = splBalance sW destW + payout ∧ splBalance sPost vaultW = splBalance sW vaultW − payout ∧ mkt.insurance(sPost) = mkt.insurance(sW) − payout`.

**Derived inside the proof (not hypotheses).**
- Pre- and post-resolve `InsPoolTrace`, from `CompiledInsBufQueueTrace` `preTrace` / `postTrace` (other users' compiled module steps; the step relation is in §2c).
- Fronted debt ≤ `traceTotalDebt`, plus `insFronted = 0`, the resolved status, and insurance non-decrease across resolve. These come from `CleanGenesis`, `InitDexStep`, `DebtChainTrace` and the actual `Core.dispatch` op 16 (`runRes`), via `resolveMarket_commit_post_facts` (:250-253).
- Insurance non-decrease uses the tracked `insuranceAuth = t.insPool ≠ 0` (TypedInsResolvedExitBridge.lean:213-236), so no `hNoOrphan`-style premise is needed.
- The request-time cap (`hCapEq`).
- The binder list contains none of `InsPoolTrace`, `MarketDebtHistory`, `InsCrossTxSync` or `actB`, which matches the docstring.

**Assumed (hypotheses).**
- **`Hw`** (:169-175): `DelayedReady sW pool rec ix → EndToEndPoolHyps 0 sW … (acctMktInsurance b.nav.market)`. **Assumed; not derived from the trace.** The `DelayedReady` antecedent is discharged inside the proof from the request + `hMatured` + `hBurnLeReq`. `EndToEndPoolHyps` (TypedCoreCpiDischarge.lean:4141-4203) contains:
  - Withdraw-tx wire and guard facts: `Parsed10`; `WdGuards` (owner signs, writable flags, pool owner and magic, Core program key); stack room and alignment; account placement; market owner, magic and id; `poolPda` / `poolOffCurve`; `handler` (Core linked); `mktCash : mkt.insurance = ins`.
  - `minOk`: the user's `minPayout` argument is ≤ `pay`.
  - `coreCpi : payout > 0 → CorePoolCpiPremises` (:2655-2703). Besides layout facts, this contains the **solvency premises** `cashGe` (payout ≤ market insurance), `totGe` (payout ≤ `dex.totalInsurance`), `vBalGe` (payout ≤ `dex.vaultBalance`), `debit` (payout ≤ SPL vault balance) and `credit` (no u64 overflow at the destination).
  - I did not check whether any theorem derives the solvency premises from the Core invariant `w.Inv`; in this theorem they are assumed.
  - **Satisfiability evidence**: `TypedInsResolvedExitWitnessWd.lean:127` builds `EndToEndPoolHyps 0` and `CorePoolCpiPremises 0` on a concrete `STATUS_RESOLVED` state (`ins = 3949`, `totSh = 4000`, `burn = 1000`, `payout = 987`). `ins_resolved_delayed_exit_5stage_witness` (TypedInsResolvedExitWitness.lean:46) runs the 5-stage flow (request → another LP deposits → bankruptcy/wind-down → resolve → withdraw +987) with compiled dispatches.
- **Cap and user hypotheses**: `hBurnLeReq` (burn ≤ requested shares) and `hMatured` (`cPre.slot + withdrawDelaySlots ≤ b.chain.slot`). Both are under the user's control in a real exit. `xCap` is defined, not assumed.
- **History and shape facts**: `hLiveReq`, `actA` / `actPre`, `goodA`; `hpeekR … = .ok 0` and `kindByteW = 0` (insurance pool, not buffer); `hCommitA` / `hCommitRes`; `runRes`; `debtTr`; and account-position facts (`hPoolAt0R` …).

## 5. Certified-ELF binding (#105, lean-svm #69/#70)

**Hashes.** `sha256sum /home/ubuntu/build-tree/frozen-1fe22d9/{percolator,percolator_vault}.so` gives `f42021c4…7e0b0` (113,504 B) and `9c1b3cec…dc097a` (63,656 B). These match:
- `TypedCertifiedCore.lean:18-20`: `expectedElfSize := 113504`, `expectedSha256Hex := "f42021c413162f962fd0ceacae23ec896f4015c9d5ca2a0d28739383f7d7e0b0"`.
- `TypedCertifiedPercolatorVault.lean:20-22`: `63656`, `"9c1b3cec992cd3fa4996f08edbbc8988b0bc9501c98a9958c7112cb1e8dc097a"`.
- `gate-1fe22d9/elf-strict-log.txt`: translation / lower cert / opt cert / refinement CERTIFIED, 0 unverified peephole rewrites.

These are **not** the round-12 bytes (`pins-d8dee78.json`: percolator 113,544 B `8187a207…`), so round 13 is a new deployment.

**How the hash is bound.** Through a hypothesis; the ELF bytes are not embedded in Lean.
- Each theorem takes `(art : StrictElfArtifact env ``Percolator.Core.entrypoint opts expectedElfSize expectedSha256Hex)`.
- `StrictElfArtifact` (lean-svm 343d639 `LeanSVM/Verify/CertifiedProgramAuto.lean:30-39`) has the fields:
  - `compiled : compileEntrypointCertifiedStrict env entry opts = .ok result`
  - `sha256_eq : CertificateSHA256.sha256 result.elfBytes = elfSha256` (a pure Lean SHA-256)
  - `size_eq`
  - `digest_eq : toHex elfSha256 = expectedSha256Hex`
- Because `compiled` fixes `result`, any `art` has exactly those bytes. Whether such an `art` exists for the real `env` is established by the native `lean-svm build --certify-strict` run (the gate ELF log), not in the kernel. No kernel term constructs `art` for Core or Vault.

**What it concludes.**
- `certified_core_refines_dispatch_ok` (TypedCertifiedCore.lean:26): from `art`, `obs : CursorScratchRuntimeObligations art Core.dispatch lowerPriv x s` and `Core.dispatch x.ptr s = .ok () post`, it concludes `Core.entrypoint x.ptr s = (0, post) ∧ CertifiedMachineOutcome art x 0 post`.
  - Expanded (CertifiedProgramAuto.lean:98-114), `CertifiedMachineOutcome` says there exist `a z` with `a.elfBytes = art.result.elfBytes`, size 113504, `sha256Hex = f420…`, `ArtifactBinding`, `MachineHalts insns rodata x z`, `z.retCode = 0`, `observeHost z.finalHost = observeHost post.toMeta` (equal except `stackSp`), `AccMemEq (machineSvmState z) post` (all account memory equals the Lean post-state), no trap at any step count, and a unique halting output.
- `…_dispatch_err` gives the same with the normalized nonzero error code.
- `certified_core_chain_step_preserves_globalInv` (:83) proves that `commitTx … (machineSvmState z) = executeChainTxnWithCpi … Core.dispatch …`, plus `TypedChainStep`, `w.Inv`, `TypedChainGlobalInv`, `Frozen`, `liabilities = vaultBal ≤ splBal`, `splBal` surplus monotonicity, and no outflow unless an outflow op.
  - Its premises are `WaveHandlers w`, `obs`, `hSp`, `hFit`, `AgaveTxBounds`, `w.Inv c`, `CpiPolicyAgave`, `Token2022NoOwnerEscalation`, `ExtendedSignerOk` and `TxVaultScope`.
- Vault: `certified_percolatorVault_{request,withdraw}_delayed_exists` (TypedCertifiedPercolatorVault.lean:44, :65) are the analogous results for Ops 5 and 3.

**Trust that remains in the certified chain.**
1. **`art`.** The native run of `compileEntrypointCertifiedStrict` must agree with its Lean definition (Lean's compiled-code trust).
   - There is no `native_decide` / `ofReduceBool` in the chain. The gate log shows only `[propext, Classical.choice, Quot.sound]` for `LeanSVM.Compiler.Certified*`, `LeanSVM.Verify.CertifiedProgramAuto` and `Percolator.Verify.TypedCertifiedCore` (proofs-log.txt:472-531, :976-977).
2. **`obs`** (CertifiedProgramAuto.lean:64-85) is a per-input hypothesis. Its `sourceCorr : SourceCorrespondence dispatch art.evidence.monoProg art.evidence.rodata` is "a source obligation" (EntrypointSemantics.lean:72-79): the Lean `SolanaM` entrypoint must match the extracted LCNF/Mono program.
   - In lean-svm 343d639 all 30 occurrences of `SourceCorrespondence` are either hypotheses (`hs`, `hsource`) or proofs for example entrypoints (`constOk`, `constErr`, `counter`, `dispatcher`, `extracted_dispatcher`, `error`, `evil`, `packed`, `packedFallible`).
   - In percolator-lean it appears only inside the `obs` abbreviation, and no `CursorScratchRuntimeObligations` value is constructed anywhere.
   - So the LCNF-extraction step is still trusted, along with the per-input `RuntimeAdmissibility`, `InputRep` and `scratch` / `access` / `frontier` / `clock` obligations. `TypedCertifiedElfNonVacuity` shows they are jointly satisfiable only for a toy two-function IR program.
3. **lean-svm #69 and #70** are CLOSED (2026-12-14T14:37Z, by 80f7c43). The closing comments say Lower (LCNF→IR) translation validation is now kernel-proven for 12/12 binaries under `--certify-strict`, and that the general theorem `compileEntrypointCertified_cursorScratch_refines_obs` exists. That theorem still takes `hs : SourceCorrespondence …` (CertifiedEndToEnd.lean:56); I read this from the code, not the issue text.
4. **Loader agreement.** Transport to a real executor (`certified_outcome_loader_exec`) takes a `LoaderAgreement exec` hypothesis.

Against d8dee78: there were zero `TypedCertified*` files, and the round-12 gate listed #105 as an open trust assumption (liveness-gate-d381ea9/REPORT.txt header). So this is **STRONGER**. README.md:22 and :339 at 1fe22d9 still say "#105 remains in progress … No completed production binary/deployment theorem is claimed", which matches item 2.

## 6. Build-coverage, axiom and model checks

- **Program source**: unchanged. `Percolator.lean` only gains imports (0 removed lines). `lakefile.toml` and `lake-manifest.json` change only the lean-svm rev 4adb202 → 343d639.
- **lean-svm 4adb202 → 343d639 (113 commits)**: `git diff --diff-filter=M` outside `LeanSVM/Compiler` shows only:
  - `LeanSVM/Verify.lean` (+9 imports);
  - `Verify/Hygiene.lean` (+159/−26);
  - `Verify/SvmPeel.lean` and `Verify/PeelFrameAuto.lean` (+2 each, a tactic guard `unless lhs.isApp do throwError`).
  - No runtime or semantic-model file changed, and no files were deleted. Everything else is new kits, compiler files or tests.
- **Axioms**:
  - `Hygiene.lean` now uses its own dependency walker (`auditAxioms`, via `exportedAxiomsExt`) instead of `Lean.collectAxioms`.
  - Standard `#print axioms` lines in the gate log independently show `[propext, Classical.choice, Quot.sound]` for `winner_fronted_op23_op10_op7_exact_chain`, `ins_resolved_delayed_exit_end_to_end`, `vault_lp_history_rule_bounded_ni`, `compiled_lp_a_end_to_end_queued_payout`, `genesis_resolve_insLp_queued_payout_loss_bound`, `op7_withdraw_open_multiLeg_from_genesis`, `winddown_composed_exit_from_genesis_book` and `handleLiquidate_mode1_exact`.
  - Over the whole log, every printed axiom set is a subset of those three. No `sorryAx`, `ofReduceBool` or `trustCompiler` appears.
  - `TypedCertified*` theorems are covered by the custom auditor only.
- **Audit coverage**: `TypedHygieneCheck.lean` gains 3 namespaces and loses none relative to d8dee78. The new files each end with `auditNamespace`; the gate logs 1553 PASSED / 0 FAILED.
- **Import closure**: 43 of the 1,304 Verify files are not transitively imported by `Percolator.lean` at 1fe22d9. Among them are `TypedCertifiedCore`, `TypedCertifiedPercolatorVault`, `TypedCertifiedElfBridge`, `TypedWinnerFrontedChain`/`Setup`/`Fixture`/`Witness*`, `TypedInsResolvedExitMath`/`Bridge`/`Witness*`, `TypedInsDelayedExitAuthExec` and `TypedVaultLpFlatCpiCheck`.
  - Upstream's default `lake build` does not check them.
  - Our gate builds `Percolator $(ls Percolator/Verify/*.lean)` (gate-bc2a0c6/build-bc2a0c6.sh:26-28, same recipe for 1fe22d9) with PROOF-EXIT=0. The log shows `TypedCertifiedCore` replayed with its audit passing (:976-977) and `TypedInsResolvedExitEndToEnd` built (:5580-5584).

## 7. Per issue (#116–#163): closing commits → headline rows → verdicts

- **#116–#129** were closed at or before d8dee78. Their theorems exist at d8dee78 and fall under "all 4,295 d8dee78 public theorems present, 4,291 identical, 3 STRONGER, 1 SAME".
- **#153** was closed with a comment and no theorem ("no concrete user flow of its own", which points to #148–#152 and #154).
- For each issue, the "rows" are the headline-set theorems first introduced by the issue's commits, plus those whose docstrings name the issue. Verdicts refer to §2.

| issue | closing / referencing commits | headline rows: verdicts | examples |
|---|---|---|---|
| #130 | 028e7b0 | 4: SAME: 4 | completeRewardDbTrace_claimQuote_liveness, completeRewardDbTrace_settleEpoch_liveness_spl_burn, dustStep_spec, startEpochTail_tight |
| #131 | ed4c182,82070cc,f479637,5c1ad72 | 14: CHANGED: 9, SAME: 5 | core_liquidate_takeover_keeper_delta, feeBlock_frame_and_room, pv_takeover_preserves_world_inv, queued_payout_le_live |
| #132 | 2ea06f1,5d9b7c3,ec0463a,c3cd007,de29e0e | 4: SAME: 2, CHANGED: 2 | core_dispatch_liquidate_mode1_exact, handleLiquidate_mode1_exact, handleLiquidate_mode1_exact_nonvacuous, handleLiquidate_step_equity |
| #133 | 65c5165,ad302a4,1bb309f | 6: SAME: 3, CHANGED: 3 | agaveTrace_general_pool_nav, agaveTrace_projects_committedPoolHistory, full_step_preserves_lp_holding, interleaved_agave_module_pool_nav |
| #134 | a9207b0,a517a18,c39244b | 2: SAME: 2 | compiled_ins_buf_queue_summary, compiled_vault_queue_ni |
| #135 | 8803df3,27ed494 | 1: SAME: 1 | reachable_winddown_composed_exit_from_genesis |
| #136 | 79a2aea,6854d4d | 2: CHANGED: 1, SAME: 1 | ins_delayed_request_and_withdraw_from_genesis, op7_withdraw_open_multiLeg_from_genesis |
| #137 | a9dc74e,d0353f9 | 12: SAME: 11, CHANGED: 1 | handleLiquidate_call_fee_and_capital, handleLiquidate_partial_after_other_markets_errors, handleLiquidate_partial_immediate_retry_errors, handleLiquidate_partial_post_healthy |
| #138 | 2855f55,b3b046b | 3: SAME: 3 | fresh_slot_net, fresh_slot_payout, ins_dispatch_step |
| #139 | 3393ed3,79a2aea,fb45546 | 2: CHANGED: 1, SAME: 1 | dispatchFrame, dmp_frozen_of_oracleEq |
| #140 | a6e636e,318af23 | 4: CHANGED: 2, SAME: 2 | dispatch_op23_reducing_batch_exists, dispatch_oracleAmm_close_long_mode1_adl_exists, dispatch_oracleAmm_close_short_mode4_exists, dispatch_oracleAmm_reducing_adl_exists |
| #141 | cf5e1b8 | 1: SAME: 1 | vault_withdraw_delayed_flat_dispatch |
| #142 | 17fef63,44d53e8 | 7: SAME: 7 | compiled_bufferDeposit_pricing_and_cpi, ins_cancel_dispatch_exists, ins_cancel_request_exists, ins_cancel_requeue_cap_growth |
| #143 | bee5fb1 | 2: SAME: 2 | liquidate_selected_live, live_stored_healthy_witness |
| #144 | 65c5165,1f2eade,18f6e1f | 2: SAME: 2 | permissionless_live_realize_flat_winner_exact_seq, winner_open_close_realise_withdraw_exact_payout |
| #145 | 6c0518c,042a877,d1ca5c3 | 15: SAME: 7, CHANGED: 8 | dispatch_op23_lpFlip_closeLong_mode4_exists, dispatch_op23_lpFlip_closeShort_mode4_exists, dispatch_op23_reducing_batch_settled_exists, dispatch_op23_reducing_batch_settled_of_cpiReady |
| #146 | e5d5ab2,65c5270,cefe4c5 | 2: CHANGED: 1, SAME: 1 | winddown_composed_exit_from_genesis_book, witness_flat_claimant_winddown_resolve_claim |
| #147 | 66394a9 | 1: SAME: 1 | completeRewardDbTrace_settleEpoch_liveness_wsol_sink |
| #148 | 697b5ef,d059781,e47bdd6 | 5: SAME: 5 | compiled_ins_buf_queue_summary, ins_cancel_requeue_delayed_exit_end_to_end, ins_delayed_exit_end_to_end, ins_delayed_exit_from_genesis_other_users |
| #149 | 91267a1 | 2: SAME: 2 | full_step_preserves_lp_holding, lp_no_dilution_over_full_interleaved_trace |
| #150 | 3786193,bbd9f2b,36396f7,ed4c182,82070cc | 12: CHANGED: 8, SAME: 4 | core_liquidate_takeover_keeper_delta, feeBlock_frame_and_room, pv_takeover_preserves_world_inv, vault_lp_delta_no_unpinned_matcher_fill |
| #151 | 689359f,c56d732 | 3: SAME: 3 | openRewardDbTrace_claimQuote_liveness, openRewardDbTrace_full_lifecycle_witness, wStart_exec |
| #152 | 3786193,a112c9b,dc42c7f,249c330 | 2: SAME: 2 | compiled_lp_a_end_to_end_queued_payout, compiled_lp_a_exit_liveness |
| #153 | - | none (closed with a comment, no theorem) | |
| #154 | 8e8b186,5355d77,92f6533 | 9: CHANGED: 6, SAME: 3 | compiled_gov_dispatch_owner_only_decrease_or_close, compiled_gov_trace_escrow_solvency, compiled_gov_trace_projects_to_escrowTrace, compiled_gov_trace_proposal_passed_authorized |
| #155 | 8e8b186,5355d77,92f6533,c917545 | 10: CHANGED: 6, SAME: 4 | compiled_gov_dispatch_owner_only_decrease_or_close, compiled_gov_trace_escrow_solvency, compiled_gov_trace_projects_to_escrowTrace, compiled_gov_trace_proposal_passed_authorized |
| #156 | c7f834a,9c1bfda,5b22bbd | 2: CHANGED: 1, SAME: 1 | inc_two_lp_claim_liveness_story, inc_two_lp_claim_liveness_witness |
| #157 | 05ae643,6c0518c,042a877 | 10: CHANGED: 6, SAME: 4 | dispatch_op23_lpFlip_closeLong_mode4_exists, dispatch_op23_lpFlip_closeShort_mode4_exists, dispatch_oracleAmm_lpGrow_mode4_entry_exists, dispatch_oracleAmm_lpGrow_mode4_exists |
| #158 | 0f40193,f451d32 | 4: CHANGED: 2, SAME: 2 | genesis_agaveTrace_establishes_marketDebtHistory, genesis_debtChainTrace_establishes_marketDebtHistory, genesis_dispatch_resolveMarket_fronted_le_trace_debt, genesis_resolve_insLp_queued_payout_loss_bound |
| #159 | 4d3f969,e28b85c,c6d3023 | 13: SAME: 9, ABSENT: 2, CHANGED: 2 | dispatch_op11_bothIm, dispatch_op23_bothIm, dispatch_op23_bothIm, entrypoint_op11_bothIm |
| #160 | 4042543,afb9d03 | 3: CHANGED: 2, SAME: 1 | core_dispatch_clearDeadLeg_shortfall_siblings_fresh, handleClearDeadLeg_shortfall_siblings_fresh, handleClearDeadLeg_shortfall_siblings_fresh_witness |
| #161 | 4d3f969,e28b85c,95da09b | 6: SAME: 5, CHANGED: 1 | adlDust_jump_boundary, dispatch_op23_bothIm, handleLiquidate_partial_after_mixed_mkts_errors, handleTradeWithMatcher_bothIm |
| #162 | 1f570c9,bf8983b | 2: CHANGED: 2 | winner_fronted_op23_op10_op7_concrete_witness, winner_fronted_op23_op10_op7_exact_chain |
| #163 | 38ebfbc | 2: SAME: 2 | ins_resolved_delayed_exit_end_to_end, ins_resolved_delayed_exit_from_genesis |

The CHANGED rows are those in §2b. Every ABSENT row is a move whose statement is STRONGER (#159). No issue in #130–#163 other than #153 lacks a headline theorem in the set.

## Appendix A: SAME headline theorems (410)

"cited by" values:
- `UB-*`: `user-behaviors-<rev>` reports.
- `LG-d381ea9`: liveness-gate REPORT, LivenessChain and SafetyMap.
- `issue`: an issue body.
- `issue-map`: an issue-tagged or "Headline" docstring at 1fe22d9.

| # | theorem | cited by | baseline rev : file:line | 1fe22d9 file:line | verdict |
|---|---|---|---|---|---|
| 1 | `Percolator.Core.Kernels.Specs.settleAndRefreshLeg_spec` | UB-bec5e1c,issue | d8dee78:TypedKernelSpecs.lean:1632 | TypedKernelSpecs.lean:1671 | SAME |
| 2 | `Percolator.Core.Kernels.Specs.syncLegMargins_spec` | issue | d8dee78:TypedKernelSpecs.lean:1074 | TypedKernelSpecs.lean:1095 | SAME |
| 3 | `PureLiquidateAndWindDown.liq_struct` | issue | d8dee78:PureLiquidateAndWindDown.lean:449 | PureLiquidateAndWindDown.lean:449 | SAME |
| 4 | `PureTradeCore.pureOp23MatcherBatch_preserves_all_invariants` | UB-864fb73 | d8dee78:PureTradeCore.lean:1061 | PureTradeCore.lean:1061 | SAME |
| 5 | `PureTradeCore.pureTradeCore_hand_im` | UB-864fb73 | d8dee78:PureTradeCore.lean:924 | PureTradeCore.lean:924 | SAME |
| 6 | `TypedAdlSafety.reduced_adl_five_move_keeper_firewall_unconditional` | LG-d381ea9 | d8dee78:TypedAdlSafety.lean:145 | TypedAdlSafety.lean:145 | SAME |
| 7 | `TypedAdlSafety.reduced_adl_five_move_keeper_firewall_zero_hHead` | issue | d8dee78:TypedAdlSafety.lean:170 | TypedAdlSafety.lean:170 | SAME |
| 8 | `TypedBufferExitLiveness.bufferTrace_cash_conservation` | LG-d381ea9,UB-864fb73 | d8dee78:TypedBufferExitLiveness.lean:129 | TypedBufferExitLiveness.lean:105 | SAME |
| 9 | `TypedBufferExitLiveness.bufferTrace_sequential_residual_redemption` | UB-864fb73 | d8dee78:TypedBufferExitLiveness.lean:201 | TypedBufferExitLiveness.lean:177 | SAME |
| 10 | `TypedBufferMintExact.compiled_bufferDeposit_pricing_and_cpi` | UB-aef8ab0,UB-de29e0e | de29e0e:TypedBufferMintExact.lean:215 | TypedBufferMintExact.lean:215 | SAME |
| 11 | `TypedBufferNavAndBounty.bounty_unconditional_witness` | LG-d381ea9 | d8dee78:TypedBufferNavAndBounty.lean:1044 | TypedBufferNavAndBounty.lean:971 | SAME |
| 12 | `TypedBufferNavAndBounty.combinedBufTrace_refines_bufferTrace` | LG-d381ea9 | d8dee78:TypedBufferNavAndBounty.lean:516 | TypedBufferNavAndBounty.lean:517 | SAME |
| 13 | `TypedBufferNavAndBounty.insPoolTrace_nav_nondecreasing` | LG-d381ea9 | d8dee78:TypedBufferNavAndBounty.lean:606 | TypedBufferNavAndBounty.lean:607 | SAME |
| 14 | `TypedBufferNavAndBounty.typed_chain_bounty_not_claimable_from_insTrace` | LG-d381ea9 | d8dee78:TypedBufferNavAndBounty.lean:637 | TypedBufferNavAndBounty.lean:638 | SAME |
| 15 | `TypedBufferNavAndBounty.typed_chain_bounty_not_claimable_unconditional` | LG-d381ea9 | d8dee78:TypedBufferNavAndBounty.lean:585 | TypedBufferNavAndBounty.lean:586 | SAME |
| 16 | `TypedBufferShortfallAccounting.compiled_clearDeadLeg_charge_effect` | issue | d8dee78:TypedBufferShortfallAccounting.lean:1879 | TypedBufferShortfallAccounting.lean:1766 | SAME |
| 17 | `TypedCancelRequeue.ins_cancel_request_exists` | UB-de29e0e | de29e0e:TypedCancelRequeue.lean:197 | TypedCancelRequeue.lean:197 | SAME |
| 18 | `TypedCancelRequeue.ins_cancel_requeue_cap_growth` | issue | 17fef63:TypedCancelRequeue.lean:289 | TypedCancelRequeue.lean:289 | SAME |
| 19 | `TypedCancelRequeue.vault_cancel_request_exists` | UB-aef8ab0,UB-de29e0e | de29e0e:TypedCancelRequeue.lean:222 | TypedCancelRequeue.lean:222 | SAME |
| 20 | `TypedCancelRequeue.vault_cancel_requeue_cap_growth` | issue | 17fef63:TypedCancelRequeue.lean:340 | TypedCancelRequeue.lean:340 | SAME |
| 21 | `TypedCensorshipBounds.compiled_handleUpdateOracle_effMaxMove_matches` | issue | d8dee78:TypedCensorshipBounds.lean:205 | TypedCensorshipBounds.lean:205 | SAME |
| 22 | `TypedCertifiedCore.certified_core_refines_dispatch_err` | issue-map | 916ea13:TypedCertifiedCore.lean:60 | TypedCertifiedCore.lean:35 | SAME |
| 23 | `TypedCertifiedCore.certified_core_refines_dispatch_ok` | issue-map | 916ea13:TypedCertifiedCore.lean:49 | TypedCertifiedCore.lean:26 | SAME |
| 24 | `TypedCertifiedCore.entry_ok_iff` | LG-d381ea9,issue | 916ea13:TypedCertifiedCore.lean:33 | TypedCertifiedCore.lean:20 | SAME |
| 25 | `TypedCertifiedEvilMatcher.entry_ok_iff` | LG-d381ea9,issue | da25606:TypedCertifiedEvilMatcher.lean:48 | TypedCertifiedEvilMatcher.lean:33 | SAME |
| 26 | `TypedCertifiedEwmaOracle.entry_ok_iff` | LG-d381ea9,issue | da25606:TypedCertifiedEwmaOracle.lean:38 | TypedCertifiedEwmaOracle.lean:18 | SAME |
| 27 | `TypedCertifiedGovernanceModule.entry_ok_iff` | LG-d381ea9,issue | da25606:TypedCertifiedGovernanceModule.lean:41 | TypedCertifiedGovernanceModule.lean:21 | SAME |
| 28 | `TypedCertifiedIncentivesModule.entry_ok_iff` | LG-d381ea9,issue | da25606:TypedCertifiedIncentivesModule.lean:41 | TypedCertifiedIncentivesModule.lean:21 | SAME |
| 29 | `TypedCertifiedInsuranceModule.entry_ok_iff` | LG-d381ea9,issue | da25606:TypedCertifiedInsuranceModule.lean:39 | TypedCertifiedInsuranceModule.lean:19 | SAME |
| 30 | `TypedCertifiedLimitMatcher.entry_ok_iff` | LG-d381ea9,issue | da25606:TypedCertifiedLimitMatcher.lean:38 | TypedCertifiedLimitMatcher.lean:19 | SAME |
| 31 | `TypedCertifiedMatcher.entry_ok_iff` | LG-d381ea9,issue | da25606:TypedCertifiedMatcher.lean:38 | TypedCertifiedMatcher.lean:18 | SAME |
| 32 | `TypedCertifiedOracleAdapter.entry_ok_iff` | LG-d381ea9,issue | da25606:TypedCertifiedOracleAdapter.lean:38 | TypedCertifiedOracleAdapter.lean:19 | SAME |
| 33 | `TypedCertifiedOracleAmmMatcher.entry_ok_iff` | LG-d381ea9,issue | da25606:TypedCertifiedOracleAmmMatcher.lean:38 | TypedCertifiedOracleAmmMatcher.lean:19 | SAME |
| 34 | `TypedCertifiedPercolatorVault.entry_ok_iff` | LG-d381ea9,issue | da25606:TypedCertifiedPercolatorVault.lean:41 | TypedCertifiedPercolatorVault.lean:22 | SAME |
| 35 | `TypedCertifiedRewardModule.entry_ok_iff` | LG-d381ea9,issue | da25606:TypedCertifiedRewardModule.lean:39 | TypedCertifiedRewardModule.lean:19 | SAME |
| 36 | `TypedChainComposition.typed_of_exec` | LG-d381ea9,issue | d8dee78:TypedChainComposition.lean:565 | TypedChainComposition.lean:565 | SAME |
| 37 | `TypedClearDeadLegFresh.handleClearDeadLeg_shortfall_siblings_fresh` | UB-aef8ab0 | aef8ab0:TypedClearDeadLegFresh.lean:155 | TypedClearDeadLegFresh.lean:155 | SAME |
| 38 | `TypedCloseAccountExists.closeAccount_concrete_witness` | LG-d381ea9 | d8dee78:TypedCloseAccountExists.lean:1202 | TypedCloseAccountExists.lean:1202 | SAME |
| 39 | `TypedCloseAccountExists.handleCloseAccount_guard_spec` | UB-bec5e1c | d8dee78:TypedCloseAccountExists.lean:436 | TypedCloseAccountExists.lean:436 | SAME |
| 40 | `TypedCloseAccountExists.op19_closeAccount_dispatch_exists` | LG-d381ea9,UB-aef8ab0,UB-bec5e1c | d8dee78:TypedCloseAccountExists.lean:959 | TypedCloseAccountExists.lean:959 | SAME |
| 41 | `TypedCloseAccountExists.op19_closeAccount_owner_dispatch_exists` | LG-d381ea9 | d8dee78:TypedCloseAccountExists.lean:973 | TypedCloseAccountExists.lean:973 | SAME |
| 42 | `TypedCompanionFixes.percolatorVault_depositVault_enforces_ix_len` | UB-864fb73 | d8dee78:TypedCompanionFixes.lean:315 | TypedCompanionFixes.lean:315 | SAME |
| 43 | `TypedCompanionFixes.percolatorVault_initVault_enforces_minDeposit_le_depositCap` | UB-864fb73 | d8dee78:TypedCompanionFixes.lean:299 | TypedCompanionFixes.lean:299 | SAME |
| 44 | `TypedCompanionStrengthened.oracleAmm_match_enforces_paused_allowed_and_caps` | UB-864fb73 | d8dee78:TypedCompanionStrengthened.lean:1078 | TypedCompanionStrengthened.lean:1042 | SAME |
| 45 | `TypedCompanionSuite.percolatorVault_deposit_withdraw_nav_bounds` | LG-d381ea9,UB-864fb73 | d8dee78:TypedCompanionSuite.lean:948 | TypedCompanionSuite.lean:948 | SAME |
| 46 | `TypedCompanionSuite.pv_dust_burn_exit_gate_passes` | UB-864fb73 | d8dee78:TypedCompanionSuite.lean:851 | TypedCompanionSuite.lean:851 | SAME |
| 47 | `TypedComposition.bounty_not_claimable` | LG-d381ea9,UB-864fb73,issue | d8dee78:TypedComposition.lean:86 | TypedComposition.lean:86 | SAME |
| 48 | `TypedComposition.no_unauthorized_outflow` | LG-d381ea9,UB-864fb73,issue | d8dee78:TypedComposition.lean:72 | TypedComposition.lean:72 | SAME |
| 49 | `TypedComposition.programAgaveTrace_vault_never_insolvent` | UB-864fb73 | d8dee78:TypedComposition.lean:97 | TypedComposition.lean:97 | SAME |
| 50 | `TypedComposition.vault_never_insolvent` | LG-d381ea9,UB-864fb73 | d8dee78:TypedComposition.lean:64 | TypedComposition.lean:64 | SAME |
| 51 | `TypedCoreCpiDischarge.core_dispatch_withdrawCollateral` | UB-de29e0e | d8dee78:TypedCoreCpiDischarge.lean:2538 | TypedCoreCpiDischarge.lean:1425 | SAME |
| 52 | `TypedCoreCpiDischarge.handleWithdrawBuffer_end_to_end` | LG-d381ea9 | d8dee78:TypedCoreCpiDischarge.lean:7752 | TypedCoreCpiDischarge.lean:4372 | SAME |
| 53 | `TypedCoreCpiDischarge.handleWithdrawInsurance_end_to_end` | LG-d381ea9 | d8dee78:TypedCoreCpiDischarge.lean:7744 | TypedCoreCpiDischarge.lean:4364 | SAME |
| 54 | `TypedCoreCpiDischarge.handleWithdrawK_end_to_end` | UB-bec5e1c | d8dee78:TypedCoreCpiDischarge.lean:7723 | TypedCoreCpiDischarge.lean:4351 | SAME |
| 55 | `TypedCoreCpiDischarge.handleWithdraw_end_to_end` | LG-d381ea9,issue | d8dee78:TypedCoreCpiDischarge.lean:7761 | TypedCoreCpiDischarge.lean:4380 | SAME |
| 56 | `TypedCoreExactRules.adlActive_winddown_iff_adl_guard` | UB-864fb73 | d8dee78:TypedCoreExactRules.lean:1320 | TypedCoreExactRules.lean:1320 | SAME |
| 57 | `TypedCoreExactRules.applyExecSpread_clamp_band` | UB-864fb73 | d8dee78:TypedCoreExactRules.lean:1118 | TypedCoreExactRules.lean:1118 | SAME |
| 58 | `TypedCoreExactRules.applySidePay_long_exact` | LG-d381ea9 | d8dee78:TypedCoreExactRules.lean:106 | TypedCoreExactRules.lean:106 | SAME |
| 59 | `TypedCoreExactRules.compiled_applySidePay_reduced_bound` | UB-864fb73 | d8dee78:TypedCoreExactRules.lean:154 | TypedCoreExactRules.lean:154 | SAME |
| 60 | `TypedCoreExactRules.computeMarginReq_exact` | UB-864fb73 | d8dee78:TypedCoreExactRules.lean:1107 | TypedCoreExactRules.lean:1107 | SAME |
| 61 | `TypedCoreExactRules.handleLiquidate_active_preserves_adl_min_or_winddown` | UB-864fb73 | d8dee78:TypedCoreExactRules.lean:933 | TypedCoreExactRules.lean:933 | SAME |
| 62 | `TypedCoreExactRules.handleLiquidate_rejects_healthy_victim` | LG-d381ea9,UB-864fb73,UB-bec5e1c,issue | d8dee78:TypedCoreExactRules.lean:774 | TypedCoreExactRules.lean:774 | SAME |
| 63 | `TypedCoreExactRules.handleLiquidate_trigger_and_exact_fee` | LG-d381ea9,UB-864fb73,UB-bec5e1c,issue | d8dee78:TypedCoreExactRules.lean:705 | TypedCoreExactRules.lean:705 | SAME |
| 64 | `TypedCoreExactRules.handleTradeWithMatcher_binds_limit_and_buy` | UB-864fb73,UB-bec5e1c | d8dee78:TypedCoreExactRules.lean:1073 | TypedCoreExactRules.lean:1073 | SAME |
| 65 | `TypedCoreExactRules.handleTrade_open_arm_spread_band` | UB-864fb73 | d8dee78:TypedCoreExactRules.lean:1222 | TypedCoreExactRules.lean:1222 | SAME |
| 66 | `TypedCoreExactRules.handleUpdateOracle_funding_and_snap` | LG-d381ea9,issue | d8dee78:TypedCoreExactRules.lean:489 | TypedCoreExactRules.lean:489 | SAME |
| 67 | `TypedCoreExactRules.mode0_winddown_iff_adl_guard` | UB-864fb73 | d8dee78:TypedCoreExactRules.lean:1347 | TypedCoreExactRules.lean:1347 | SAME |
| 68 | `TypedCoreExactRules.op12_anti_selective_sibling_fresh` | UB-864fb73 | d8dee78:TypedCoreExactRules.lean:968 | TypedCoreExactRules.lean:968 | SAME |
| 69 | `TypedCoreExactRules.settleMatcherOffersLoop_leg_step` | UB-864fb73 | d8dee78:TypedCoreExactRules.lean:1037 | TypedCoreExactRules.lean:1037 | SAME |
| 70 | `TypedCoreExactRules.tradeCore_mode0_spread_band` | UB-864fb73 | d8dee78:TypedCoreExactRules.lean:1197 | TypedCoreExactRules.lean:1197 | SAME |
| 71 | `TypedCoreInsBufLink.combinedInsStep_withdrawal_obstruction` | LG-d381ea9 | d8dee78:TypedCoreInsBufLink.lean:975 | TypedCoreInsBufLink.lean:814 | SAME |
| 72 | `TypedCoreInsBufLink.compiled_withdrawInsurance_ins_buf_laws` | LG-d381ea9 | d8dee78:TypedCoreInsBufLink.lean:989 | TypedCoreInsBufLink.lean:828 | SAME |
| 73 | `TypedCoreLiveOpsDischarge.compiled_core_liveOps_discharge_ins_buf_laws` | LG-d381ea9 | d8dee78:TypedCoreLiveOpsDischarge.lean:2842 | TypedCoreLiveOpsDischarge.lean:2910 | SAME |
| 74 | `TypedCoreLiveOpsDischarge.compiled_withdrawInsurance_ins_buf_laws` | LG-d381ea9 | d8dee78:TypedCoreLiveOpsDischarge.lean:138 | TypedCoreLiveOpsDischarge.lean:143 | SAME |
| 75 | `TypedCoreNiTrade.liquidate_preserves_flat_nondelegated` | UB-864fb73 | d8dee78:TypedCoreNiTrade.lean:436 | TypedCoreNiTrade.lean:436 | SAME |
| 76 | `TypedCoreNiTrade.tradeWithMatcher_preserves_flat_nondelegated` | UB-864fb73 | d8dee78:TypedCoreNiTrade.lean:599 | TypedCoreNiTrade.lean:599 | SAME |
| 77 | `TypedCoreNoninterference.initPortfolio_preserves_flat_nondelegated` | UB-864fb73 | d8dee78:TypedCoreNoninterference.lean:41 | TypedCoreNoninterference.lean:41 | SAME |
| 78 | `TypedCoreOwnerScopedNi.core_unconditional_flat_withdraw_with_owner_other_txs` | LG-d381ea9,UB-864fb73 | d8dee78:TypedCoreOwnerScopedNi.lean:171 | TypedCoreOwnerScopedNi.lean:171 | SAME |
| 79 | `TypedCorePoolHistoryProjection.authenticCpi_f13_wellFormed_compatible` | issue | d8dee78:TypedCorePoolHistoryProjection.lean:274 | TypedCorePoolHistoryProjection.lean:270 | SAME |
| 80 | `TypedCorePoolHistoryProjection.history_pool_nav` | UB-bec5e1c,issue | d8dee78:TypedCorePoolHistoryProjection.lean:650 | TypedCorePoolHistoryProjection.lean:641 | SAME |
| 81 | `TypedCorePoolNavComplete.compiled_bufferDeposit_fair` | UB-bec5e1c | d8dee78:TypedCorePoolNavComplete.lean:1342 | TypedCorePoolNavComplete.lean:1159 | SAME |
| 82 | `TypedCorePoolNavComplete.compiled_buffer_withdraw_exact_share_burn` | LG-d381ea9 | d8dee78:TypedCorePoolNavComplete.lean:1836 | TypedCorePoolNavComplete.lean:1554 | SAME |
| 83 | `TypedCorePoolNavComplete.compiled_core_and_pool_trace_nav` | LG-d381ea9,issue | d8dee78:TypedCorePoolNavComplete.lean:1771 | TypedCorePoolNavComplete.lean:1489 | SAME |
| 84 | `TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws` | LG-d381ea9 | d8dee78:TypedCorePoolNavComplete.lean:1272 | TypedCorePoolNavComplete.lean:1119 | SAME |
| 85 | `TypedCorePoolNavComplete.compiled_insurance_withdraw_exact_share_burn` | LG-d381ea9 | d8dee78:TypedCorePoolNavComplete.lean:1811 | TypedCorePoolNavComplete.lean:1529 | SAME |
| 86 | `TypedCoreUnconditionalExit.core_dispatch_preserves_flat_nondelegated` | LG-d381ea9,issue | d8dee78:TypedCoreUnconditionalExit.lean:19 | TypedCoreUnconditionalExit.lean:19 | SAME |
| 87 | `TypedDustRouting.resolved_dust_routing_exhaustive` | UB-864fb73 | d8dee78:TypedDustRouting.lean:303 | TypedDustRouting.lean:303 | SAME |
| 88 | `TypedEntrypointDispatch.core_entrypoint_exit_exists` | LG-d381ea9,issue | d8dee78:TypedEntrypointDispatch.lean:578 | TypedEntrypointDispatch.lean:578 | SAME |
| 89 | `TypedEntrypointDispatch.core_entrypoint_noninterference` | LG-d381ea9,issue | d8dee78:TypedEntrypointDispatch.lean:514 | TypedEntrypointDispatch.lean:514 | SAME |
| 90 | `TypedEntrypointDispatch.core_entrypoint_protocol` | LG-d381ea9,issue | d8dee78:TypedEntrypointDispatch.lean:456 | TypedEntrypointDispatch.lean:456 | SAME |
| 91 | `TypedEntrypointDispatch.entry_ok_iff` | LG-d381ea9,issue | d8dee78:TypedEntrypointDispatch.lean:114 | TypedEntrypointDispatch.lean:114 | SAME |
| 92 | `TypedEntrypointDispatch.entry_opcode_iff` | LG-d381ea9,issue | d8dee78:TypedEntrypointDispatch.lean:211 | TypedEntrypointDispatch.lean:211 | SAME |
| 93 | `TypedEntrypointDispatch.insurance_withdraw_buffer_payment_exists` | LG-d381ea9 | d8dee78:TypedEntrypointDispatch.lean:437 | TypedEntrypointDispatch.lean:437 | SAME |
| 94 | `TypedEntrypointDispatch.insurance_withdraw_insurance_payment_exists` | LG-d381ea9 | d8dee78:TypedEntrypointDispatch.lean:423 | TypedEntrypointDispatch.lean:423 | SAME |
| 95 | `TypedEntrypointDispatch.vault_request_delayed_exists` | LG-d381ea9,issue | d8dee78:TypedEntrypointDispatch.lean:292 | TypedEntrypointDispatch.lean:292 | SAME |
| 96 | `TypedEntrypointDispatch.vault_withdraw_delayed_exists` | LG-d381ea9,issue | d8dee78:TypedEntrypointDispatch.lean:307 | TypedEntrypointDispatch.lean:307 | SAME |
| 97 | `TypedFrozenAndGenesis.compiled_initPool_binds_cooldown_seed` | issue | d8dee78:TypedFrozenAndGenesis.lean:221 | TypedFrozenAndGenesis.lean:221 | SAME |
| 98 | `TypedGeneralLiveness.op13_clearDeadLeg_winddown_nonlosing` | UB-864fb73,issue | d8dee78:TypedGeneralLiveness.lean:576 | TypedGeneralLiveness.lean:576 | SAME |
| 99 | `TypedGeneralLiveness.op13_clearDeadLeg_winddown_nonzero_oi` | LG-d381ea9,UB-864fb73,UB-bec5e1c | d8dee78:TypedGeneralLiveness.lean:691 | TypedGeneralLiveness.lean:691 | SAME |
| 100 | `TypedGeneralLiveness.op17_claimResolved_final_sweep` | UB-bec5e1c | d8dee78:TypedGeneralLiveness.lean:490 | TypedGeneralLiveness.lean:490 | SAME |
| 101 | `TypedGeneralLiveness.op7_withdraw_open_leg_stale_oracle` | UB-864fb73 | d8dee78:TypedGeneralLiveness.lean:808 | TypedGeneralLiveness.lean:808 | SAME |
| 102 | `TypedGenesisFlatExit.core_unconditional_flat_withdraw_from_genesis` | issue | d8dee78:TypedGenesisFlatExit.lean:95 | TypedGenesisFlatExit.lean:95 | SAME |
| 103 | `TypedGenesisNonFlatExits.op7_withdraw_open_multiLeg_from_genesis` | UB-aef8ab0,UB-de29e0e,issue | de29e0e:TypedGenesisNonFlatExits.lean:38 | TypedGenesisNonFlatExits.lean:38 | SAME |
| 104 | `TypedGovPropAuthTrace.compiled_gov_trace_veto_is_terminal` | issue-map | 92f6533:TypedGovPropAuthTrace.lean:118 | TypedGovPropAuthTrace.lean:111 | SAME |
| 105 | `TypedGovSafetyTrace.compiled_gov_trace_escrow_solvency` | UB-aef8ab0 | aef8ab0:TypedGovSafetyTrace.lean:240 | TypedGovSafetyTrace.lean:240 | SAME |
| 106 | `TypedGovSafetyTrace.compiled_gov_trace_projects_to_escrowTrace` | issue-map | 92f6533:TypedGovSafetyTrace.lean:185 | TypedGovSafetyTrace.lean:187 | SAME |
| 107 | `TypedGovUnlockStory.gov_lock_vote_wait_unlock_liveness` | UB-aef8ab0 | aef8ab0:TypedGovUnlockStory.lean:45 | TypedGovUnlockStory.lean:45 | SAME |
| 108 | `TypedGovernanceSpecs.gov_escrow_solvency_trace` | issue | d8dee78:TypedGovernanceSpecs.lean:1473 | TypedGovernanceSpecs.lean:1324 | SAME |
| 109 | `TypedGovernanceSpecs.gov_participation_risk_free` | issue | d8dee78:TypedGovernanceSpecs.lean:1515 | TypedGovernanceSpecs.lean:1366 | SAME |
| 110 | `TypedGovernanceSpecs.gov_unlock_owner_only_and_disjoint_from_voting` | issue | d8dee78:TypedGovernanceSpecs.lean:947 | TypedGovernanceSpecs.lean:887 | SAME |
| 111 | `TypedIncClaimStory.inc_two_lp_claim_liveness_story` | UB-aef8ab0 | aef8ab0:TypedIncClaimStory.lean:123 | TypedIncClaimStory.lean:123 | SAME |
| 112 | `TypedIncentivesGenesisSpecs.incentives_genesis_sole_submitter_payout` | issue | d8dee78:TypedIncentivesGenesisSpecs.lean:153 | TypedIncentivesGenesisSpecs.lean:153 | SAME |
| 113 | `TypedIncentivesSpecs.incentives_claimEpoch_strictly_bounded` | issue | d8dee78:TypedIncentivesSpecs.lean:216 | TypedIncentivesSpecs.lean:216 | SAME |
| 114 | `TypedInsCancelExists.ins_cancel_dispatch_exists` | UB-aef8ab0,UB-de29e0e | de29e0e:TypedInsCancelExists.lean:121 | TypedInsCancelExists.lean:121 | SAME |
| 115 | `TypedInsCancelRequeueExit.ins_cancel_requeue_delayed_exit_end_to_end` | UB-aef8ab0 | aef8ab0:TypedInsCancelRequeueExit.lean:67 | TypedInsCancelRequeueExit.lean:67 | SAME |
| 116 | `TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end` | UB-aef8ab0 | aef8ab0:TypedInsDelayedExitBridge.lean:53 | TypedInsDelayedExitBridge.lean:53 | SAME |
| 117 | `TypedInsDelayedExitEndToEnd.ins_delayed_exit_end_to_end` | UB-aef8ab0,issue | aef8ab0:TypedInsDelayedExitEndToEnd.lean:119 | TypedInsDelayedExitEndToEnd.lean:119 | SAME |
| 118 | `TypedInsDelayedExitGenesis.ins_delayed_exit_from_genesis_other_users` | UB-aef8ab0,issue | aef8ab0:TypedInsDelayedExitGenesis.lean:32 | TypedInsDelayedExitGenesis.lean:32 | SAME |
| 119 | `TypedInsDelayedExitMath.compiled_ins_buf_queue_summary` | issue-map | e47bdd6:TypedInsDelayedExitMath.lean:218 | TypedInsDelayedExitMath.lean:223 | SAME |
| 120 | `TypedInsNoDilutionStep.full_step_preserves_lp_holding` | issue-map | 91267a1:TypedInsNoDilutionStep.lean:192 | TypedInsNoDilutionStep.lean:192 | SAME |
| 121 | `TypedInsNoDilutionTrace.lp_no_dilution_over_full_interleaved_trace` | issue-map | 91267a1:TypedInsNoDilutionTrace.lean:92 | TypedInsNoDilutionTrace.lean:92 | SAME |
| 122 | `TypedInsRequestCloseExists.handleCloseReceipt_exists` | UB-bec5e1c | d8dee78:TypedInsRequestCloseExists.lean:72 | TypedInsRequestCloseExists.lean:74 | SAME |
| 123 | `TypedInsRequestCloseExists.handleRequestWithdrawK_exists` | issue | d8dee78:TypedInsRequestCloseExists.lean:454 | TypedInsRequestCloseExists.lean:360 | SAME |
| 124 | `TypedInsRequestCloseExists.ins_closeReceipt_dispatch_exists` | LG-d381ea9 | d8dee78:TypedInsRequestCloseExists.lean:751 | TypedInsRequestCloseExists.lean:567 | SAME |
| 125 | `TypedInsRequestCloseExists.ins_requestWithdraw_dispatch_exists` | LG-d381ea9,UB-bec5e1c | d8dee78:TypedInsRequestCloseExists.lean:779 | TypedInsRequestCloseExists.lean:579 | SAME |
| 126 | `TypedInsRequestCloseExists.ins_requestWithdraw_live_witness` | LG-d381ea9 | d8dee78:TypedInsRequestCloseExists.lean:1452 | TypedInsRequestCloseExists.lean:1087 | SAME |
| 127 | `TypedInsResolvedExitEndToEnd.ins_resolved_delayed_exit_end_to_end` | issue-map | 38ebfbc:TypedInsResolvedExitEndToEnd.lean:109 | TypedInsResolvedExitEndToEnd.lean:109 | SAME |
| 128 | `TypedInsResolvedExitGenesis.ins_resolved_delayed_exit_from_genesis` | issue-map | 38ebfbc:TypedInsResolvedExitGenesis.lean:37 | TypedInsResolvedExitGenesis.lean:37 | SAME |
| 129 | `TypedInsSlippageAndNoSat.compiled_cancelWithdraw_resets_start_slot` | UB-864fb73,UB-bec5e1c | d8dee78:TypedInsSlippageAndNoSat.lean:110 | TypedInsSlippageAndNoSat.lean:110 | SAME |
| 130 | `TypedInsSlippageAndNoSat.compiled_deposit_min_shares_floor` | UB-864fb73 | d8dee78:TypedInsSlippageAndNoSat.lean:76 | TypedInsSlippageAndNoSat.lean:76 | SAME |
| 131 | `TypedInsSlippageAndNoSat.compiled_requestWithdraw_locks_timer` | UB-864fb73 | d8dee78:TypedInsSlippageAndNoSat.lean:104 | TypedInsSlippageAndNoSat.lean:104 | SAME |
| 132 | `TypedInsSlippageAndNoSat.ins_deposit_min_shares_bound` | UB-864fb73 | d8dee78:TypedInsSlippageAndNoSat.lean:55 | TypedInsSlippageAndNoSat.lean:55 | SAME |
| 133 | `TypedInsWithdrawExists.handleWithdrawK_exists` | UB-864fb73 | d8dee78:TypedInsWithdrawExists.lean:1190 | TypedInsWithdrawExists.lean:1092 | SAME |
| 134 | `TypedInsWithdrawMinPayout.handleWithdrawK_legacy9_minPayout_zero` | issue-map | d8dee78:TypedInsWithdrawMinPayout.lean:388 | TypedInsWithdrawMinPayout.lean:388 | SAME |
| 135 | `TypedInsWithdrawMinPayout.handleWithdrawK_minPayout_enforced` | UB-bec5e1c | d8dee78:TypedInsWithdrawMinPayout.lean:92 | TypedInsWithdrawMinPayout.lean:92 | SAME |
| 136 | `TypedInsWithdrawMinPayout.handleWithdrawK_rejects_below_minPayout` | UB-bec5e1c | d8dee78:TypedInsWithdrawMinPayout.lean:223 | TypedInsWithdrawMinPayout.lean:223 | SAME |
| 137 | `TypedInsWithdrawPayment.handleWithdrawK_payment_exists` | UB-864fb73 | d8dee78:TypedInsWithdrawPayment.lean:246 | TypedInsWithdrawPayment.lean:246 | SAME |
| 138 | `TypedInsuranceSpecs.combinedInsTrace_refines_insPoolTrace` | LG-d381ea9,UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:1714 | TypedInsuranceSpecs.lean:1735 | SAME |
| 139 | `TypedInsuranceSpecs.compiled_buffer_pool_withdraw_cpi_op25` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:1458 | TypedInsuranceSpecs.lean:1479 | SAME |
| 140 | `TypedInsuranceSpecs.compiled_cancelWithdraw_resets_start_slot` | UB-864fb73,UB-bec5e1c | d8dee78:TypedInsuranceSpecs.lean:1528 | TypedInsuranceSpecs.lean:1549 | SAME |
| 141 | `TypedInsuranceSpecs.compiled_deposit_binds_marketId` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:1548 | TypedInsuranceSpecs.lean:1569 | SAME |
| 142 | `TypedInsuranceSpecs.compiled_deposit_minShares_and_latest_startSlot` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:969 | TypedInsuranceSpecs.lean:1003 | SAME |
| 143 | `TypedInsuranceSpecs.compiled_deposit_pricing_and_cpi` | UB-bec5e1c | d8dee78:TypedInsuranceSpecs.lean:958 | TypedInsuranceSpecs.lean:992 | SAME |
| 144 | `TypedInsuranceSpecs.compiled_insDeposit_refines_insPoolStep` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:961 | TypedInsuranceSpecs.lean:995 | SAME |
| 145 | `TypedInsuranceSpecs.compiled_insWithdraw_refines_insPoolStep` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:1452 | TypedInsuranceSpecs.lean:1473 | SAME |
| 146 | `TypedInsuranceSpecs.compiled_requestWithdraw_live_binds_marketId` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:1563 | TypedInsuranceSpecs.lean:1584 | SAME |
| 147 | `TypedInsuranceSpecs.compiled_requestWithdraw_locks_timer` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:1476 | TypedInsuranceSpecs.lean:1497 | SAME |
| 148 | `TypedInsuranceSpecs.compiled_requestWithdraw_requires_delay` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:1519 | TypedInsuranceSpecs.lean:1540 | SAME |
| 149 | `TypedInsuranceSpecs.compiled_withdraw_consumes_pending` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:1421 | TypedInsuranceSpecs.lean:1442 | SAME |
| 150 | `TypedInsuranceSpecs.compiled_withdraw_exact_payout` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:1424 | TypedInsuranceSpecs.lean:1445 | SAME |
| 151 | `TypedInsuranceSpecs.compiled_withdraw_timer_gate` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:1419 | TypedInsuranceSpecs.lean:1440 | SAME |
| 152 | `TypedInsuranceSpecs.depositSpec_of_run` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:965 | TypedInsuranceSpecs.lean:999 | SAME |
| 153 | `TypedInsuranceSpecs.insuranceModule_depositK_rejects_truncated_minShares` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:1744 | TypedInsuranceSpecs.lean:1765 | SAME |
| 154 | `TypedInsuranceSpecs.insuranceModule_deposit_enforces_ix_len` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:1726 | TypedInsuranceSpecs.lean:1747 | SAME |
| 155 | `TypedInsuranceSpecs.insuranceModule_initPool_enforces_rent_floor_168` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:1767 | TypedInsuranceSpecs.lean:1788 | SAME |
| 156 | `TypedInsuranceSpecs.insuranceModule_requestWithdraw_mismatched_marketId_zero_cap` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:2074 | TypedInsuranceSpecs.lean:2083 | SAME |
| 157 | `TypedInsuranceSpecs.insuranceModule_withdrawK_payout_requires_live_matching_marketId` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:1909 | TypedInsuranceSpecs.lean:1938 | SAME |
| 158 | `TypedInsuranceSpecs.withdraw_cash_only_preserves_both` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:248 | TypedInsuranceSpecs.lean:251 | SAME |
| 159 | `TypedInsuranceSpecs.withdraw_exact_payout_nonzero` | UB-864fb73 | d8dee78:TypedInsuranceSpecs.lean:1438 | TypedInsuranceSpecs.lean:1459 | SAME |
| 160 | `TypedLiqBankruptcyFee.mode0_handleLiquidate_zero_fee` | UB-bec5e1c | d8dee78:TypedLiqBankruptcyFee.lean:257 | TypedLiqBankruptcyFee.lean:257 | SAME |
| 161 | `TypedLiqBankruptcyFee.mode0_liqFee_zero` | issue-map | d8dee78:TypedLiqBankruptcyFee.lean:244 | TypedLiqBankruptcyFee.lean:244 | SAME |
| 162 | `TypedLiqCallFee.handleLiquidate_call_fee_and_capital` | issue-map | d0353f9:TypedLiqCallFee.lean:78 | TypedLiqCallFee.lean:73 | SAME |
| 163 | `TypedLiqCrossNoLoop.handleLiquidate_partial_after_other_markets_errors` | issue | a9dc74e:TypedLiqCrossNoLoop.lean:61 | TypedLiqCrossNoLoop.lean:61 | SAME |
| 164 | `TypedLiqForwardHelpers.settleAndRefreshLeg_exists` | LG-d381ea9 | d8dee78:TypedLiqForwardHelpers.lean:395 | TypedLiqForwardHelpers.lean:395 | SAME |
| 165 | `TypedLiqLiveSelected.liquidate_selected_live` | UB-aef8ab0,UB-de29e0e | de29e0e:TypedLiqLiveSelected.lean:109 | TypedLiqLiveSelected.lean:109 | SAME |
| 166 | `TypedLiqLiveWitness.live_stored_healthy_witness` | issue-map | bee5fb1:TypedLiqLiveWitness.lean:315 | TypedLiqLiveWitness.lean:315 | SAME |
| 167 | `TypedLiqMode1Chain.undercollateralized_portfolio_admits_liquidation` | UB-864fb73 | d8dee78:TypedLiqMode1Chain.lean:580 | TypedLiqMode1Chain.lean:580 | SAME |
| 168 | `TypedLiqMode1Dispatch.core_dispatch_liquidate_mode1_exact` | UB-aef8ab0 | aef8ab0:TypedLiqMode1Dispatch.lean:20 | TypedLiqMode1Dispatch.lean:20 | SAME |
| 169 | `TypedLiqMode1Dispatch.handleLiquidate_mode1_exact_nonvacuous` | issue-map | c3cd007:TypedLiqMode1Dispatch.lean:79 | TypedLiqMode1Dispatch.lean:100 | SAME |
| 170 | `TypedLiqMultiLegComplete.CoverageWitness.complete_theorem_instantiation_witness` | issue | d8dee78:TypedLiqMultiLegComplete.lean:2173 | TypedLiqMultiLegComplete.lean:1177 | SAME |
| 171 | `TypedLiqMultiLegComplete.multiLeg_equity_below_mm_liquidation_complete` | UB-bec5e1c,issue | d8dee78:TypedLiqMultiLegComplete.lean:1574 | TypedLiqMultiLegComplete.lean:643 | SAME |
| 172 | `TypedLiqMultiLegComplete.multiLeg_mode0_constructive` | UB-bec5e1c | d8dee78:TypedLiqMultiLegComplete.lean:778 | TypedLiqMultiLegComplete.lean:188 | SAME |
| 173 | `TypedLiqMultiLegComplete.multiLeg_mode1_mtm_constructive` | UB-bec5e1c | d8dee78:TypedLiqMultiLegComplete.lean:1427 | TypedLiqMultiLegComplete.lean:497 | SAME |
| 174 | `TypedLiqMultiLegCover.multiLeg_mode1_general_constructive` | UB-bec5e1c | d8dee78:TypedLiqMultiLegCover.lean:1819 | TypedLiqMultiLegCover.lean:1561 | SAME |
| 175 | `TypedLiqMultiLegExists.multiLeg_mode0_constructive` | UB-bec5e1c | d8dee78:TypedLiqMultiLegExists.lean:3152 | TypedLiqMultiLegExists.lean:2422 | SAME |
| 176 | `TypedLiqMultiLegFinal.multiLeg_mode1_mtm_constructive` | UB-bec5e1c | d8dee78:TypedLiqMultiLegFinal.lean:1625 | TypedLiqMultiLegFinal.lean:1718 | SAME |
| 177 | `TypedLiqNoLoop.handleLiquidate_partial_immediate_retry_errors` | issue-map | d0353f9:TypedLiqNoLoop.lean:230 | TypedLiqNoLoop.lean:230 | SAME |
| 178 | `TypedLiqNoLoop.handleLiquidate_partial_second_errors_of_post` | issue | d0353f9:TypedLiqNoLoop.lean:175 | TypedLiqNoLoop.lean:175 | SAME |
| 179 | `TypedLiqPartialRem.handleLiquidate_partial_post_healthy` | UB-aef8ab0 | aef8ab0:TypedLiqPartialRem.lean:78 | TypedLiqPartialRem.lean:78 | SAME |
| 180 | `TypedLiqPhases.liqPostFresh_split` | issue | d8dee78:TypedLiqPhases.lean:299 | TypedLiqPhases.lean:299 | SAME |
| 181 | `TypedLiqSameMktMath.adlDust_jump_boundary` | issue-map | 95da09b:TypedLiqSameMktMath.lean:276 | TypedLiqSameMktMath.lean:276 | SAME |
| 182 | `TypedLiqSameMktNoLoop.handleLiquidate_partial_after_mixed_mkts_errors` | UB-aef8ab0 | aef8ab0:TypedLiqSameMktNoLoop.lean:168 | TypedLiqSameMktNoLoop.lean:168 | SAME |
| 183 | `TypedLiqSameMktWitness.same_market_three_tx_headline_instantiation` | issue-map | e28b85c:TypedLiqSameMktWitness.lean:147 | TypedLiqSameMktWitness.lean:150 | SAME |
| 184 | `TypedLiqSelected.liquidate_selected` | issue | d8dee78:TypedLiqSelected.lean:295 | TypedLiqSelected.lean:295 | SAME |
| 185 | `TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_eff_slack` | issue-map | d0353f9:TypedLiqSlotFeeBound.lean:170 | TypedLiqSlotFeeBound.lean:155 | SAME |
| 186 | `TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_equity_no_gain` | issue-map | a9dc74e:TypedLiqSlotFeeBound.lean:257 | TypedLiqSlotFeeBound.lean:257 | SAME |
| 187 | `TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_equity_plus_gain` | issue-map | a9dc74e:TypedLiqSlotFeeBound.lean:227 | TypedLiqSlotFeeBound.lean:227 | SAME |
| 188 | `TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_notional_bps` | issue-map | d0353f9:TypedLiqSlotFeeBound.lean:160 | TypedLiqSlotFeeBound.lean:145 | SAME |
| 189 | `TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_le_raw_slack` | issue-map | d0353f9:TypedLiqSlotFeeBound.lean:187 | TypedLiqSlotFeeBound.lean:172 | SAME |
| 190 | `TypedLiqSlotFeeBound.SlotLiqSeq.totalFee_unhaircutted_uniform` | issue-map | d0353f9:TypedLiqSlotFeeBound.lean:208 | TypedLiqSlotFeeBound.lean:193 | SAME |
| 191 | `TypedLiquidationExists.bankrupt_or_dead_portfolio_admits_unsigned_liquidation` | UB-864fb73 | d8dee78:TypedLiquidationExists.lean:150 | TypedLiquidationExists.lean:150 | SAME |
| 192 | `TypedLiquidationExists.liquidate_mode0_constructive` | UB-864fb73 | d8dee78:TypedLiquidationExists.lean:120 | TypedLiquidationExists.lean:120 | SAME |
| 193 | `TypedLiveRefresh.dispatch_refreshLeg_active_exists` | UB-bec5e1c | d8dee78:TypedLiveRefresh.lean:510 | TypedLiveRefresh.lean:510 | SAME |
| 194 | `TypedLiveRefresh.settle_live_nonbankrupt_exists` | UB-bec5e1c | d8dee78:TypedLiveRefresh.lean:379 | TypedLiveRefresh.lean:379 | SAME |
| 195 | `TypedLiveRefresh.winner_exists` | UB-bec5e1c,issue | d8dee78:TypedLiveRefresh.lean:131 | TypedLiveRefresh.lean:131 | SAME |
| 196 | `TypedLiveWinnerSeq.permissionless_live_realize_flat_winner_exact_seq` | UB-aef8ab0 | aef8ab0:TypedLiveWinnerSeq.lean:68 | TypedLiveWinnerSeq.lean:68 | SAME |
| 197 | `TypedMarketSumsTrace.programAgaveTrace_preserves_fullInv` | UB-864fb73 | d8dee78:TypedMarketSumsTrace.lean:148 | TypedMarketSumsTrace.lean:148 | SAME |
| 198 | `TypedMigrationBounty.bounty_ins_resolved_front_zero` | LG-d381ea9 | d8dee78:TypedMigrationBounty.lean:496 | TypedMigrationBounty.lean:496 | SAME |
| 199 | `TypedMigrationBounty.bounty_pv_sequential_redemptions` | LG-d381ea9 | d8dee78:TypedMigrationBounty.lean:472 | TypedMigrationBounty.lean:472 | SAME |
| 200 | `TypedMode4BothIm.tradeNettedCore_flip_or_grow_im` | issue-map | c6d3023:TypedMode4BothIm.lean:278 | TypedMode4BothIm.lean:261 | SAME |
| 201 | `TypedMode4BothImDispatch.dispatch_op23_bothIm` | issue-map | 4d3f969:TypedMode4BothImDispatch.lean:230 | TypedMode4BothImDispatch.lean:230 | SAME |
| 202 | `TypedMode4BothImDispatch.entrypoint_op11_bothIm` | issue-map | c6d3023:TypedMode4BothImDispatch.lean:48 | TypedMode4BothImDispatch.lean:219 | SAME |
| 203 | `TypedMode4BothImDispatch.handleTradeWithMatcher_bothIm` | issue-map | 4d3f969:TypedMode4BothImDispatch.lean:89 | TypedMode4BothImDispatch.lean:89 | SAME |
| 204 | `TypedMode4BothImOp11.dispatch_op11_bothIm` | issue-map | c6d3023:TypedMode4BothImOp11.lean:260 | TypedMode4BothImOp11.lean:260 | SAME |
| 205 | `TypedMode4BothImOp11.handleTrade_bothIm` | issue-map | c6d3023:TypedMode4BothImOp11.lean:218 | TypedMode4BothImOp11.lean:218 | SAME |
| 206 | `TypedMode4FlipWitness.witness_flip_q6_accepts_bothIm` | issue-map | ad302a4:TypedMode4FlipWitness.lean:188 | TypedMode4FlipWitness.lean:188 | SAME |
| 207 | `TypedMode4FlipWitness.witness_flip_q7_rejects_im` | issue-map | ad302a4:TypedMode4FlipWitness.lean:171 | TypedMode4FlipWitness.lean:171 | SAME |
| 208 | `TypedModuleMathAndIns.first_ins_deposit_locks_donation` | UB-864fb73 | d8dee78:TypedModuleMathAndIns.lean:50 | TypedModuleMathAndIns.lean:50 | SAME |
| 209 | `TypedModuleMathAndIns.insModule_close_requires_empty_receipt` | UB-864fb73 | d8dee78:TypedModuleMathAndIns.lean:482 | TypedModuleMathAndIns.lean:482 | SAME |
| 210 | `TypedModuleMathAndIns.insModule_deposit_fresh_receipt_requires_signer` | UB-864fb73 | d8dee78:TypedModuleMathAndIns.lean:435 | TypedModuleMathAndIns.lean:435 | SAME |
| 211 | `TypedModuleMathAndIns.insModule_deposit_share_mint` | UB-864fb73 | d8dee78:TypedModuleMathAndIns.lean:448 | TypedModuleMathAndIns.lean:448 | SAME |
| 212 | `TypedModuleMathAndIns.insModule_deposit_withdraw_share_conserved` | UB-864fb73,issue | d8dee78:TypedModuleMathAndIns.lean:488 | TypedModuleMathAndIns.lean:488 | SAME |
| 213 | `TypedModuleMathAndIns.insModule_late_depositor_unconditional_cash_floor` | issue | d8dee78:TypedModuleMathAndIns.lean:127 | TypedModuleMathAndIns.lean:127 | SAME |
| 214 | `TypedModuleMathAndIns.insModule_withdraw_share_burn` | UB-864fb73 | d8dee78:TypedModuleMathAndIns.lean:473 | TypedModuleMathAndIns.lean:473 | SAME |
| 215 | `TypedModuleMathAndIns.mktInsStepLaw_of_repayRecord` | UB-864fb73 | d8dee78:TypedModuleMathAndIns.lean:251 | TypedModuleMathAndIns.lean:251 | SAME |
| 216 | `TypedMultiDexIsolation.multiDex_other_dex_preserves_world` | LG-d381ea9 | d8dee78:TypedMultiDexIsolation.lean:87 | TypedMultiDexIsolation.lean:87 | SAME |
| 217 | `TypedMultiDexUnscopedExit.multiDex_core_flat_withdraw_from_genesis` | UB-bec5e1c | d8dee78:TypedMultiDexUnscopedExit.lean:167 | TypedMultiDexUnscopedExit.lean:167 | SAME |
| 218 | `TypedMultiDexUnscopedExit.multiDex_portfolio_le_vault_from_genesis` | UB-864fb73 | d8dee78:TypedMultiDexUnscopedExit.lean:157 | TypedMultiDexUnscopedExit.lean:157 | SAME |
| 219 | `TypedMultiMarketOutageExit.multiMarket_withdraw_stale_sibling_ok` | UB-864fb73 | d8dee78:TypedMultiMarketOutageExit.lean:847 | TypedMultiMarketOutageExit.lean:847 | SAME |
| 220 | `TypedMultiMarketOutageExit.op10_refreshLeg_constructive` | LG-d381ea9 | d8dee78:TypedMultiMarketOutageExit.lean:117 | TypedMultiMarketOutageExit.lean:117 | SAME |
| 221 | `TypedMultiMarketOutageExit.op7_withdraw_open_constructive` | UB-864fb73 | d8dee78:TypedMultiMarketOutageExit.lean:584 | TypedMultiMarketOutageExit.lean:584 | SAME |
| 222 | `TypedOp23BatchDispatch.dispatch_op23_reducing_batch_exists` | UB-de29e0e,issue | de29e0e:TypedOp23BatchDispatch.lean:180 | TypedOp23BatchDispatch.lean:180 | SAME |
| 223 | `TypedOp23CloseLongCor.dispatch_oracleAmm_close_long_mode1_adl_exists` | UB-de29e0e | de29e0e:TypedOp23CloseLongCor.lean:102 | TypedOp23CloseLongCor.lean:102 | SAME |
| 224 | `TypedOp23LpGrowDispatch.dispatch_oracleAmm_lpGrow_mode4_entry_exists` | UB-aef8ab0 | aef8ab0:TypedOp23LpGrowDispatch.lean:77 | TypedOp23LpGrowDispatch.lean:77 | SAME |
| 225 | `TypedOp23LpGrowFlipDispatch.dispatch_op23_lpFlip_closeLong_mode4_exists` | issue-map | 042a877:TypedOp23LpGrowFlipDispatch.lean:87 | TypedOp23LpGrowFlipDispatch.lean:87 | SAME |
| 226 | `TypedOp23LpGrowFlipDispatch.dispatch_op23_lpFlip_closeShort_mode4_exists` | issue-map | 042a877:TypedOp23LpGrowFlipDispatch.lean:126 | TypedOp23LpGrowFlipDispatch.lean:126 | SAME |
| 227 | `TypedOp23SettledCloseLongCor.dispatch_oracleAmm_close_long_mode1_settled_exists` | UB-aef8ab0 | aef8ab0:TypedOp23SettledCloseLongCor.lean:31 | TypedOp23SettledCloseLongCor.lean:31 | SAME |
| 228 | `TypedOp23SettledOracleAmmDispatch.dispatch_oracleAmm_reducing_settled_exists` | issue-map | d1ca5c3:TypedOp23SettledOracleAmmDispatch.lean:40 | TypedOp23SettledOracleAmmDispatch.lean:40 | SAME |
| 229 | `TypedOp23SettledWitness.witness_op23_winning_long_settled` | issue-map | d1ca5c3:TypedOp23SettledWitness.lean:102 | TypedOp23SettledWitness.lean:103 | SAME |
| 230 | `TypedOp23SettledWitnessK2.witness_op23_k2_multi_offer_settled` | issue-map | 6c0518c:TypedOp23SettledWitnessK2.lean:72 | TypedOp23SettledWitnessK2.lean:72 | SAME |
| 231 | `TypedOpenOwnerScopedHistory.open_owner_scoped_history_delta` | UB-bec5e1c,issue | d8dee78:TypedOpenOwnerScopedHistory.lean:93 | TypedOpenOwnerScopedHistory.lean:93 | SAME |
| 232 | `TypedOpenOwnerScopedNi.oracle_funding_and_snap_rule` | issue | d8dee78:TypedOpenOwnerScopedNi.lean:395 | TypedOpenOwnerScopedNi.lean:383 | SAME |
| 233 | `TypedOracleAmmSpecs.oracleAmm_match_bounds_and_return_header` | issue | d8dee78:TypedOracleAmmSpecs.lean:216 | TypedOracleAmmSpecs.lean:216 | SAME |
| 234 | `TypedOracleAmmSpecs.quoteBody_risk_and_header` | UB-864fb73 | d8dee78:TypedOracleAmmSpecs.lean:97 | TypedOracleAmmSpecs.lean:97 | SAME |
| 235 | `TypedOracleTradeIdK.dmp_frozen_of_oracleEq` | issue-map | fb45546:TypedOracleTradeIdK.lean:785 | TypedOracleTradeIdK.lean:516 | SAME |
| 236 | `TypedOutageExit.constructive_outage_exit_claim_to_withdraw` | UB-aef8ab0 | d8dee78:TypedOutageExit.lean:529 | TypedOutageExit.lean:529 | SAME |
| 237 | `TypedOutageExit.constructive_outage_exit_two_portfolio_full` | UB-864fb73 | d8dee78:TypedOutageExit.lean:594 | TypedOutageExit.lean:594 | SAME |
| 238 | `TypedOutageExit.op7_withdraw_constructive` | UB-bec5e1c | d8dee78:TypedOutageExit.lean:156 | TypedOutageExit.lean:156 | SAME |
| 239 | `TypedPnlSolvent.liquidation_dust_snap` | UB-864fb73 | d8dee78:TypedPnlSolvent.lean:333 | TypedPnlSolvent.lean:333 | SAME |
| 240 | `TypedPnlSolvent.typed_bounty_not_claimable_maxFront5000` | UB-864fb73 | d8dee78:TypedPnlSolvent.lean:79 | TypedPnlSolvent.lean:79 | SAME |
| 241 | `TypedPnlSolvent.typed_chain_bounty_not_claimable_maxFront5000` | UB-864fb73 | d8dee78:TypedPnlSolvent.lean:541 | TypedPnlSolvent.lean:541 | SAME |
| 242 | `TypedPnlSolvent.winddown_shortfall_proRata_exit_solvent` | UB-864fb73 | d8dee78:TypedPnlSolvent.lean:581 | TypedPnlSolvent.lean:581 | SAME |
| 243 | `TypedReduceOnlyForward.trader_reducing_close_forward_core_and_matcher` | UB-864fb73 | d8dee78:TypedReduceOnlyForward.lean:653 | TypedReduceOnlyForward.lean:708 | SAME |
| 244 | `TypedReduceOnlyMultiLegDispatch.dispatch_matcher_reducing_multi_exists` | UB-bec5e1c,UB-de29e0e,issue | d8dee78:TypedReduceOnlyMultiLegDispatch.lean:2141 | TypedReduceOnlyMultiLegDispatch.lean:1162 | SAME |
| 245 | `TypedReduceOnlyMultiLegDispatch.tradeNettedCore_reducing_multi_exists` | UB-bec5e1c | d8dee78:TypedReduceOnlyMultiLegDispatch.lean:833 | TypedReduceOnlyMultiLegDispatch.lean:346 | SAME |
| 246 | `TypedReduceOnlyOffMark.legCloseCapU64_noAdl_ok` | UB-bec5e1c | d8dee78:TypedReduceOnlyOffMark.lean:2641 | TypedReduceOnlyOffMark.lean:2175 | SAME |
| 247 | `TypedReduceOnlyOffMark.oracleAmm_and_tradeCore_reducing_offMark_exists` | LG-d381ea9,UB-bec5e1c | d8dee78:TypedReduceOnlyOffMark.lean:3472 | TypedReduceOnlyOffMark.lean:2856 | SAME |
| 248 | `TypedReduceOnlyOffMark.oracleAmm_and_tradeNettedCore_reducing_offMark_exists` | LG-d381ea9 | d8dee78:TypedReduceOnlyOffMark.lean:3585 | TypedReduceOnlyOffMark.lean:2942 | SAME |
| 249 | `TypedReduceOnlyOffMark.tradeCore_mode1_offMark_exists` | LG-d381ea9 | d8dee78:TypedReduceOnlyOffMark.lean:1956 | TypedReduceOnlyOffMark.lean:2133 | SAME |
| 250 | `TypedReduceOnlyOffMark.tradeNettedCore_reducing_offMark_exists` | LG-d381ea9 | d8dee78:TypedReduceOnlyOffMark.lean:2748 | TypedReduceOnlyOffMark.lean:2533 | SAME |
| 251 | `TypedResolveDebtTrace.genesis_debtChainTrace_establishes_marketDebtHistory` | issue-map | f451d32:TypedResolveDebtTrace.lean:109 | TypedResolveDebtTrace.lean:109 | SAME |
| 252 | `TypedResolveDebtTrace.genesis_dispatch_resolveMarket_fronted_le_trace_debt` | issue-map | f451d32:TypedResolveDebtTrace.lean:147 | TypedResolveDebtTrace.lean:149 | SAME |
| 253 | `TypedResolveFrontedDebt.compiled_settleAndRefreshLeg_preserves_debt` | UB-de29e0e | d8dee78:TypedResolveFrontedDebt.lean:621 | TypedResolveFrontedDebt.lean:621 | SAME |
| 254 | `TypedResolveFrontedDebt.dispatch_resolveMarket_fronted_le_uncovered_debt` | UB-de29e0e,issue | d8dee78:TypedResolveFrontedDebt.lean:1218 | TypedResolveFrontedDebt.lean:1218 | SAME |
| 255 | `TypedResolveFrontedDebt.frontedDebtInv_trace` | UB-de29e0e | d8dee78:TypedResolveFrontedDebt.lean:204 | TypedResolveFrontedDebt.lean:204 | SAME |
| 256 | `TypedRewardAccountDbOpPres.verifiedRewardDbTrace_claimQuote_liveness` | LG-d381ea9 | d8dee78:TypedRewardAccountDbOpPres.lean:1508 | TypedRewardAccountDbOpPres.lean:1097 | SAME |
| 257 | `TypedRewardAccountDbOpPres.verifiedRewardDbTrace_preserves_inv` | LG-d381ea9,issue | d8dee78:TypedRewardAccountDbOpPres.lean:1391 | TypedRewardAccountDbOpPres.lean:980 | SAME |
| 258 | `TypedRewardAccountDbOpPres.verifiedRewardDbTrace_settleEpoch_liveness_wsol_sink` | issue | d8dee78:TypedRewardAccountDbOpPres.lean:1469 | TypedRewardAccountDbOpPres.lean:1058 | SAME |
| 259 | `TypedRewardBurnReachable.completeRewardDbTrace_claimQuote_liveness` | UB-de29e0e | de29e0e:TypedRewardBurnReachable.lean:79 | TypedRewardBurnReachable.lean:79 | SAME |
| 260 | `TypedRewardBurnReachable.completeRewardDbTrace_settleEpoch_liveness_spl_burn` | issue | 028e7b0:TypedRewardBurnReachable.lean:98 | TypedRewardBurnReachable.lean:98 | SAME |
| 261 | `TypedRewardClaimExists.handleClaimQuote_closed_no_post` | UB-864fb73 | d8dee78:TypedRewardClaimExists.lean:220 | TypedRewardClaimExists.lean:220 | SAME |
| 262 | `TypedRewardClaimExists.handleClaimQuote_unsettled_no_post` | issue | d8dee78:TypedRewardClaimExists.lean:203 | TypedRewardClaimExists.lean:203 | SAME |
| 263 | `TypedRewardClaimTail.claimTail_zero_succeeds` | UB-864fb73 | d8dee78:TypedRewardClaimTail.lean:990 | TypedRewardClaimTail.lean:883 | SAME |
| 264 | `TypedRewardClaimTail.handleClaimQuote_exists` | UB-864fb73,UB-bec5e1c | d8dee78:TypedRewardClaimTail.lean:1206 | TypedRewardClaimTail.lean:1184 | SAME |
| 265 | `TypedRewardClaimTail.reward_claim_quote_liveness_and_solvency` | UB-864fb73 | d8dee78:TypedRewardClaimTail.lean:1364 | TypedRewardClaimTail.lean:1231 | SAME |
| 266 | `TypedRewardDbOp1Tail.startEpochTail_tight` | UB-de29e0e | de29e0e:TypedRewardDbOp1Tail.lean:76 | TypedRewardDbOp1Tail.lean:153 | SAME |
| 267 | `TypedRewardDbOp4Dust.dustStep_spec` | UB-de29e0e | de29e0e:TypedRewardDbOp4Dust.lean:18 | TypedRewardDbOp4Dust.lean:14 | SAME |
| 268 | `TypedRewardExitLiveness.reward_claims_solvent` | LG-d381ea9,UB-864fb73 | d8dee78:TypedRewardExitLiveness.lean:140 | TypedRewardExitLiveness.lean:140 | SAME |
| 269 | `TypedRewardExitLiveness.reward_epoch_conserved` | LG-d381ea9,UB-864fb73 | d8dee78:TypedRewardExitLiveness.lean:131 | TypedRewardExitLiveness.lean:131 | SAME |
| 270 | `TypedRewardExitLiveness.reward_resolved_submin_zero_virt_clears` | UB-864fb73 | d8dee78:TypedRewardExitLiveness.lean:457 | TypedRewardExitLiveness.lean:457 | SAME |
| 271 | `TypedRewardFullTrace.compiled_bid_measured_credit` | UB-bec5e1c | d8dee78:TypedRewardFullTrace.lean:321 | TypedRewardFullTrace.lean:321 | SAME |
| 272 | `TypedRewardModuleSpecs.rewardModule_deposit_claim_conserved` | UB-864fb73 | d8dee78:TypedRewardModuleSpecs.lean:39 | TypedRewardModuleSpecs.lean:39 | SAME |
| 273 | `TypedRewardModuleSpecs.rewardModule_startEpoch_resolved_submin_clears` | UB-864fb73 | d8dee78:TypedRewardModuleSpecs.lean:989 | TypedRewardModuleSpecs.lean:655 | SAME |
| 274 | `TypedRewardModuleSpecs.startEpochTail_terminal_dust_succeeds` | UB-864fb73 | d8dee78:TypedRewardModuleSpecs.lean:833 | TypedRewardModuleSpecs.lean:527 | SAME |
| 275 | `TypedRewardOpenTrace.openRewardDbTrace_claimQuote_liveness` | UB-aef8ab0 | aef8ab0:TypedRewardOpenTrace.lean:144 | TypedRewardOpenTrace.lean:144 | SAME |
| 276 | `TypedRewardOpenWitness.wStart_exec` | issue-map | 689359f:TypedRewardOpenWitness.lean:48 | TypedRewardOpenWitness.lean:48 | SAME |
| 277 | `TypedRewardOpenWitnessFull.openRewardDbTrace_full_lifecycle_witness` | issue-map | 689359f:TypedRewardOpenWitnessFull.lean:59 | TypedRewardOpenWitnessFull.lean:59 | SAME |
| 278 | `TypedRewardSettleAndTrace.handleSettleEpoch_exists` | UB-bec5e1c | d8dee78:TypedRewardSettleAndTrace.lean:2874 | TypedRewardSettleAndTrace.lean:1811 | SAME |
| 279 | `TypedRewardSettleAndTrace.reward_settleEpoch_dispatch_exists` | LG-d381ea9 | d8dee78:TypedRewardSettleAndTrace.lean:2898 | TypedRewardSettleAndTrace.lean:1827 | SAME |
| 280 | `TypedRewardSinkReachable.completeRewardDbTrace_settleEpoch_liveness_wsol_sink` | UB-aef8ab0 | aef8ab0:TypedRewardSinkReachable.lean:30 | TypedRewardSinkReachable.lean:30 | SAME |
| 281 | `TypedSameSlotPool.fresh_slot_net` | issue-map | b3b046b:TypedSameSlotPool.lean:272 | TypedSameSlotPool.lean:268 | SAME |
| 282 | `TypedSameSlotPool.fresh_slot_payout` | issue-map | b3b046b:TypedSameSlotPool.lean:254 | TypedSameSlotPool.lean:250 | SAME |
| 283 | `TypedSameSlotPoolInsWithdraw.ins_dispatch_step` | issue-map | b3b046b:TypedSameSlotPoolInsWithdraw.lean:269 | TypedSameSlotPoolInsWithdraw.lean:241 | SAME |
| 284 | `TypedShareLedgerInsWithdraw.ins_compiled_trace_dead_immutable` | LG-d381ea9 | d8dee78:TypedShareLedgerInsWithdraw.lean:2034 | TypedShareLedgerInsWithdraw.lean:1271 | SAME |
| 285 | `TypedShareLedgerInsWithdraw.ins_compiled_trace_preserves_shareLedgerInv` | LG-d381ea9 | d8dee78:TypedShareLedgerInsWithdraw.lean:1974 | TypedShareLedgerInsWithdraw.lean:1218 | SAME |
| 286 | `TypedShareLedgerOps.ins_cancel_effect` | UB-bec5e1c | d8dee78:TypedShareLedgerOps.lean:377 | TypedShareLedgerOps.lean:339 | SAME |
| 287 | `TypedShareLedgerOps.ins_dispatch_cancel_run` | UB-bec5e1c | d8dee78:TypedShareLedgerOps.lean:1870 | TypedShareLedgerOps.lean:1596 | SAME |
| 288 | `TypedShareLedgerOps.ins_init_ledger` | LG-d381ea9 | d8dee78:TypedShareLedgerOps.lean:1644 | TypedShareLedgerOps.lean:1424 | SAME |
| 289 | `TypedShareLedgerVault.vault_dispatch_cancel_run` | UB-bec5e1c | d8dee78:TypedShareLedgerVault.lean:951 | TypedShareLedgerVault.lean:755 | SAME |
| 290 | `TypedShareLedgerVault.vault_init_ledger` | LG-d381ea9 | d8dee78:TypedShareLedgerVault.lean:333 | TypedShareLedgerVault.lean:322 | SAME |
| 291 | `TypedShareLedgerVaultTrace.vault_compiled_trace_bootstrapped_dead_immutable` | LG-d381ea9 | d8dee78:TypedShareLedgerVaultTrace.lean:2320 | TypedShareLedgerVaultTrace.lean:1394 | SAME |
| 292 | `TypedShareLedgerVaultTrace.vault_compiled_trace_preserves_ledger` | LG-d381ea9 | d8dee78:TypedShareLedgerVaultTrace.lean:2305 | TypedShareLedgerVaultTrace.lean:1379 | SAME |
| 293 | `TypedSimpleSpecs.handleCloseAccount_spec` | UB-864fb73 | d8dee78:TypedSimpleSpecs.lean:541 | TypedSimpleSpecs.lean:541 | SAME |
| 294 | `TypedSimpleSpecs.handleInitPortfolio_spec` | UB-864fb73 | d8dee78:TypedSimpleSpecs.lean:205 | TypedSimpleSpecs.lean:205 | SAME |
| 295 | `TypedSimpleWire.closeAccount_pres` | UB-864fb73 | d8dee78:TypedSimpleWire.lean:506 | TypedSimpleWire.lean:506 | SAME |
| 296 | `TypedTradeAndLiqSpecs.checkAllLegsFreshLoop_snapshot` | issue | d8dee78:TypedTradeAndLiqSpecs.lean:123 | TypedTradeAndLiqSpecs.lean:123 | SAME |
| 297 | `TypedTradeAndLiqSpecs.handleClaimResolved_spec` | UB-864fb73 | d8dee78:TypedTradeAndLiqSpecs.lean:286 | TypedTradeAndLiqSpecs.lean:286 | SAME |
| 298 | `TypedTradeAndLiqSpecs.handleClearDeadLeg_spec` | UB-864fb73,issue | d8dee78:TypedTradeAndLiqSpecs.lean:433 | TypedTradeAndLiqSpecs.lean:433 | SAME |
| 299 | `TypedTradeAndLiqSpecs.handleRefreshLeg_spec` | UB-864fb73,UB-bec5e1c | d8dee78:TypedTradeAndLiqSpecs.lean:327 | TypedTradeAndLiqSpecs.lean:327 | SAME |
| 300 | `TypedTradeAndLiqSpecs.requirePortfolioIm_header` | UB-864fb73 | d8dee78:TypedTradeAndLiqSpecs.lean:137 | TypedTradeAndLiqSpecs.lean:137 | SAME |
| 301 | `TypedTradeAndLiqSpecs.tradeCore_openImChecks` | UB-864fb73,issue | d8dee78:TypedTradeAndLiqSpecs.lean:152 | TypedTradeAndLiqSpecs.lean:152 | SAME |
| 302 | `TypedTradeWire1.handleClearDeadLeg_core_spec` | issue | d8dee78:TypedTradeWire1.lean:1290 | TypedTradeWire1.lean:1257 | SAME |
| 303 | `TypedTradeWire1.o13_fresh_branch` | issue | d8dee78:TypedTradeWire1.lean:1260 | TypedTradeWire1.lean:1227 | SAME |
| 304 | `TypedTradeWire3.handleTradeWithMatcher_h2b_im_enforced` | UB-864fb73,UB-bec5e1c | d8dee78:TypedTradeWire3.lean:3170 | TypedTradeWire3.lean:3062 | SAME |
| 305 | `TypedTradeWire3.handleTradeWithMatcher_pres` | UB-864fb73 | d8dee78:TypedTradeWire3.lean:3160 | TypedTradeWire3.lean:3052 | SAME |
| 306 | `TypedTradeWire3.tradeDispatch_spec` | issue | d8dee78:TypedTradeWire3.lean:1720 | TypedTradeWire3.lean:1606 | SAME |
| 307 | `TypedVaultAmmExit.amm_exit_mode_reduce_only` | UB-864fb73 | d8dee78:TypedVaultAmmExit.lean:271 | TypedVaultAmmExit.lean:271 | SAME |
| 308 | `TypedVaultAmmExit.dust_request_cannot_trigger_amm_exit` | UB-864fb73 | d8dee78:TypedVaultAmmExit.lean:99 | TypedVaultAmmExit.lean:99 | SAME |
| 309 | `TypedVaultAmmExit.vault_amm_exit_enables_lp_withdraw` | LG-d381ea9,UB-864fb73 | d8dee78:TypedVaultAmmExit.lean:466 | TypedVaultAmmExit.lean:466 | SAME |
| 310 | `TypedVaultAmmExit.vault_amm_exit_request_spec` | LG-d381ea9 | d8dee78:TypedVaultAmmExit.lean:67 | TypedVaultAmmExit.lean:67 | SAME |
| 311 | `TypedVaultAmmExit.vault_amm_exit_trigger_iff` | UB-864fb73 | d8dee78:TypedVaultAmmExit.lean:31 | TypedVaultAmmExit.lean:31 | SAME |
| 312 | `TypedVaultAmmExit.vault_pending_deltas_compiled` | UB-864fb73 | d8dee78:TypedVaultAmmExit.lean:441 | TypedVaultAmmExit.lean:441 | SAME |
| 313 | `TypedVaultAmmExit.vault_totalPendingShares_conserved` | LG-d381ea9,UB-864fb73 | d8dee78:TypedVaultAmmExit.lean:432 | TypedVaultAmmExit.lean:432 | SAME |
| 314 | `TypedVaultAmmRewards.compiled_pvDepositPairAligned_spec` | LG-d381ea9 | d8dee78:TypedVaultAmmRewards.lean:478 | TypedVaultAmmRewards.lean:478 | SAME |
| 315 | `TypedVaultAmmRewards.compiled_pv_cancelWithdraw_resets_start_slot` | UB-864fb73 | d8dee78:TypedVaultAmmRewards.lean:46 | TypedVaultAmmRewards.lean:46 | SAME |
| 316 | `TypedVaultAmmRewards.compiled_pv_deposit_updates_minShares_and_startSlot` | UB-864fb73 | d8dee78:TypedVaultAmmRewards.lean:176 | TypedVaultAmmRewards.lean:176 | SAME |
| 317 | `TypedVaultAmmRewards.compiled_pv_exitCap_gate_and_cap` | LG-d381ea9,UB-864fb73 | d8dee78:TypedVaultAmmRewards.lean:214 | TypedVaultAmmRewards.lean:214 | SAME |
| 318 | `TypedVaultAmmRewards.compiled_pv_requestWithdraw_locks_timer_and_cap` | LG-d381ea9,UB-864fb73,UB-bec5e1c | d8dee78:TypedVaultAmmRewards.lean:77 | TypedVaultAmmRewards.lean:77 | SAME |
| 319 | `TypedVaultAmmRewards.compiled_pv_withdraw_caps_reward_at_request` | LG-d381ea9,UB-864fb73 | d8dee78:TypedVaultAmmRewards.lean:277 | TypedVaultAmmRewards.lean:277 | SAME |
| 320 | `TypedVaultAmmRewards.handleDepositVault_open_requires_spot_aligned` | LG-d381ea9,UB-864fb73 | d8dee78:TypedVaultAmmRewards.lean:579 | TypedVaultAmmRewards.lean:579 | SAME |
| 321 | `TypedVaultAmmRewards.vault_bounty_not_claimable` | LG-d381ea9 | d8dee78:TypedVaultAmmRewards.lean:600 | TypedVaultAmmRewards.lean:600 | SAME |
| 322 | `TypedVaultAuditSpecs.handleWithdrawVault_totalPendingShares` | LG-d381ea9,UB-864fb73 | d8dee78:TypedVaultAuditSpecs.lean:982 | TypedVaultAuditSpecs.lean:697 | SAME |
| 323 | `TypedVaultAuditSpecs.op7_full_preconditions_and_ungriefability` | UB-864fb73 | d8dee78:TypedVaultAuditSpecs.lean:589 | TypedVaultAuditSpecs.lean:368 | SAME |
| 324 | `TypedVaultAuditSpecs.op8_full_preconditions_and_symmetric_ungriefability` | UB-864fb73 | d8dee78:TypedVaultAuditSpecs.lean:653 | TypedVaultAuditSpecs.lean:432 | SAME |
| 325 | `TypedVaultAuditSpecs.verifyLeg_mode0_allows_stale_gen` | LG-d381ea9 | d8dee78:TypedVaultAuditSpecs.lean:539 | TypedVaultAuditSpecs.lean:317 | SAME |
| 326 | `TypedVaultCancelExists.vault_cancel_dispatch_exists` | UB-de29e0e | de29e0e:TypedVaultCancelExists.lean:262 | TypedVaultCancelExists.lean:262 | SAME |
| 327 | `TypedVaultCpiDischarge.handleWithdrawVault_end_to_end` | LG-d381ea9 | d8dee78:TypedVaultCpiDischarge.lean:1609 | TypedVaultCpiDischarge.lean:901 | SAME |
| 328 | `TypedVaultCpiDischarge.vault_withdraw_dispatch_end_to_end` | LG-d381ea9,UB-bec5e1c | d8dee78:TypedVaultCpiDischarge.lean:1634 | TypedVaultCpiDischarge.lean:923 | SAME |
| 329 | `TypedVaultCpiDischarge.vault_withdraw_end_to_end_witness` | LG-d381ea9 | d8dee78:TypedVaultCpiDischarge.lean:3886 | TypedVaultCpiDischarge.lean:1478 | SAME |
| 330 | `TypedVaultDelayedFlat.vault_withdraw_delayed_flat_dispatch` | UB-aef8ab0,UB-de29e0e | de29e0e:TypedVaultDelayedFlat.lean:165 | TypedVaultDelayedFlat.lean:165 | SAME |
| 331 | `TypedVaultDepositNavPost.dispatch_spot_no_dilution_final_nav` | LG-d381ea9,UB-bec5e1c | d8dee78:TypedVaultDepositNavPost.lean:1715 | TypedVaultDepositNavPost.lean:1482 | SAME |
| 332 | `TypedVaultDepositNoDilution.dispatch_spot_no_dilution` | LG-d381ea9 | d8dee78:TypedVaultDepositNoDilution.lean:1225 | TypedVaultDepositNoDilution.lean:1152 | SAME |
| 333 | `TypedVaultDepositNoDilution.handleDepositVault_spot_no_dilution` | LG-d381ea9,issue | d8dee78:TypedVaultDepositNoDilution.lean:1064 | TypedVaultDepositNoDilution.lean:1004 | SAME |
| 334 | `TypedVaultDepositWitnessFinal.open_vault_deposit_dispatch_no_dilution_witness` | LG-d381ea9 | d8dee78:TypedVaultDepositWitnessFinal.lean:1164 | TypedVaultDepositWitnessFinal.lean:874 | SAME |
| 335 | `TypedVaultLpHistory.vault_lp_nonNegPnl_history_nav_ni` | issue-map | 82070cc:TypedVaultLpHistory.lean:235 | TypedVaultLpHistory.lean:192 | SAME |
| 336 | `TypedVaultLpNavMath.queued_payout_le_live` | LG-d381ea9 | 5c1ad72:TypedVaultLpNavMath.lean:111 | TypedVaultLpNavMath.lean:139 | SAME |
| 337 | `TypedVaultLpStepProof.vault_takeover_cpi_preserves_world_inv` | issue-map | ed4c182:TypedVaultLpStepProof.lean:256 | TypedVaultLpStepProof.lean:227 | SAME |
| 338 | `TypedVaultLpTakeoverCert.feeBlock_frame_and_room` | issue-map | ed4c182:TypedVaultLpTakeoverCert.lean:135 | TypedVaultLpTakeoverCert.lean:135 | SAME |
| 339 | `TypedVaultLpTakeoverLink.pv_takeover_preserves_world_inv` | issue-map | ed4c182:TypedVaultLpTakeoverLink.lean:201 | TypedVaultLpTakeoverLink.lean:201 | SAME |
| 340 | `TypedVaultOpenDelayedDischarge.handleWithdrawVault_delayed_of_core_op7` | LG-d381ea9 | d8dee78:TypedVaultOpenDelayedDischarge.lean:1366 | TypedVaultOpenDelayedDischarge.lean:1200 | SAME |
| 341 | `TypedVaultOpenDelayedDischarge.handleWithdrawVault_open_lp_of_core_op7` | LG-d381ea9 | d8dee78:TypedVaultOpenDelayedDischarge.lean:1401 | TypedVaultOpenDelayedDischarge.lean:1235 | SAME |
| 342 | `TypedVaultOpenDelayedDischarge.linked_core_op7_trail_exists` | LG-d381ea9 | d8dee78:TypedVaultOpenDelayedDischarge.lean:1072 | TypedVaultOpenDelayedDischarge.lean:1011 | SAME |
| 343 | `TypedVaultOpenDelayedDischarge.payContractTrail5x_of_core_op7` | LG-d381ea9 | d8dee78:TypedVaultOpenDelayedDischarge.lean:1351 | TypedVaultOpenDelayedDischarge.lean:1185 | SAME |
| 344 | `TypedVaultOpenDelayedDischarge.payContractTrail_of_core_op7` | LG-d381ea9 | d8dee78:TypedVaultOpenDelayedDischarge.lean:1359 | TypedVaultOpenDelayedDischarge.lean:1193 | SAME |
| 345 | `TypedVaultOpenDelayedDischarge.vault_delayed_request_and_dispatch_of_core_op7` | LG-d381ea9,issue | d8dee78:TypedVaultOpenDelayedDischarge.lean:1542 | TypedVaultOpenDelayedDischarge.lean:1367 | SAME |
| 346 | `TypedVaultOpenDelayedDischarge.vault_withdraw_delayed_of_core_op7` | LG-d381ea9,issue | d8dee78:TypedVaultOpenDelayedDischarge.lean:1486 | TypedVaultOpenDelayedDischarge.lean:1311 | SAME |
| 347 | `TypedVaultOpenDelayedDischarge.vault_withdraw_open_lp_of_core_op7` | LG-d381ea9 | d8dee78:TypedVaultOpenDelayedDischarge.lean:1523 | TypedVaultOpenDelayedDischarge.lean:1348 | SAME |
| 348 | `TypedVaultOpenDelayedFinal.open_delayed_fixture_core_facts` | LG-d381ea9 | d8dee78:TypedVaultOpenDelayedFinal.lean:1203 | TypedVaultOpenDelayedFinal.lean:310 | SAME |
| 349 | `TypedVaultOpenDelayedFinal.open_delayed_vault_dispatch_op3_witness` | LG-d381ea9 | d8dee78:TypedVaultOpenDelayedFinal.lean:1467 | TypedVaultOpenDelayedFinal.lean:408 | SAME |
| 350 | `TypedVaultOpenDelayedWitness.requested_delayed_open_op7_incompatible` | LG-d381ea9,issue | d8dee78:TypedVaultOpenDelayedWitness.lean:176 | TypedVaultOpenDelayedWitness.lean:176 | SAME |
| 351 | `TypedVaultOpenTrailGeneral.vault_delayed_request_and_dispatch_general` | UB-bec5e1c | d8dee78:TypedVaultOpenTrailGeneral.lean:2484 | TypedVaultOpenTrailGeneral.lean:2230 | SAME |
| 352 | `TypedVaultOpenTrailGeneral.vault_withdraw_delayed_dispatch_general` | UB-bec5e1c,UB-de29e0e,issue | d8dee78:TypedVaultOpenTrailGeneral.lean:2441 | TypedVaultOpenTrailGeneral.lean:2187 | SAME |
| 353 | `TypedVaultQueueNiTrace.compiled_vault_queue_ni` | UB-de29e0e,issue | de29e0e:TypedVaultQueueNiTrace.lean:190 | TypedVaultQueueNiTrace.lean:193 | SAME |
| 354 | `TypedVaultQueueStory.compiled_lp_a_end_to_end_queued_payout` | UB-aef8ab0 | aef8ab0:TypedVaultQueueStory.lean:58 | TypedVaultQueueStory.lean:58 | SAME |
| 355 | `TypedVaultQueueStory.compiled_lp_a_exit_liveness` | UB-aef8ab0 | aef8ab0:TypedVaultQueueStory.lean:150 | TypedVaultQueueStory.lean:150 | SAME |
| 356 | `TypedVaultSpecs.handleDepositCollateral_complete` | UB-864fb73 | d8dee78:TypedVaultSpecs.lean:1276 | TypedVaultSpecs.lean:1245 | SAME |
| 357 | `TypedVaultSpecs.handleDepositCollateral_spec` | UB-bec5e1c | d8dee78:TypedVaultSpecs.lean:1294 | TypedVaultSpecs.lean:1263 | SAME |
| 358 | `TypedVaultSpecs.handleWithdrawCollateral_spec` | UB-864fb73 | d8dee78:TypedVaultSpecs.lean:1402 | TypedVaultSpecs.lean:1371 | SAME |
| 359 | `TypedVaultSpotAlignedSufficiency.pvCheckDepositSpotAligned_exists` | LG-d381ea9 | d8dee78:TypedVaultSpotAlignedSufficiency.lean:364 | TypedVaultSpotAlignedSufficiency.lean:364 | SAME |
| 360 | `TypedVaultSpotAlignedSufficiency.pvCheckDepositSpotAligned_exists_of_flat` | LG-d381ea9 | d8dee78:TypedVaultSpotAlignedSufficiency.lean:401 | TypedVaultSpotAlignedSufficiency.lean:401 | SAME |
| 361 | `TypedVaultSpotAlignedSufficiency.withdrawSafety_of_spot_aligned` | LG-d381ea9,UB-bec5e1c | d8dee78:TypedVaultSpotAlignedSufficiency.lean:423 | TypedVaultSpotAlignedSufficiency.lean:423 | SAME |
| 362 | `TypedVaultWithdrawFinal.handleWithdrawVault_flat_exists` | UB-864fb73 | d8dee78:TypedVaultWithdrawFinal.lean:490 | TypedVaultWithdrawFinal.lean:490 | SAME |
| 363 | `TypedVaultWithdrawFull.handleRequestWithdrawVault_delayed_exists` | LG-d381ea9 | d8dee78:TypedVaultWithdrawFull.lean:2036 | TypedVaultWithdrawFull.lean:1530 | SAME |
| 364 | `TypedVaultWithdrawFull.handleWithdrawVault_delayed_exists` | LG-d381ea9 | d8dee78:TypedVaultWithdrawFull.lean:5462 | TypedVaultWithdrawFull.lean:3746 | SAME |
| 365 | `TypedVaultWithdrawFull.handleWithdrawVault_full_exists` | UB-bec5e1c | d8dee78:TypedVaultWithdrawFull.lean:5419 | TypedVaultWithdrawFull.lean:3707 | SAME |
| 366 | `TypedVaultWithdrawFull.handleWithdrawVault_open_lp_exists` | LG-d381ea9 | d8dee78:TypedVaultWithdrawFull.lean:5881 | TypedVaultWithdrawFull.lean:4031 | SAME |
| 367 | `TypedVaultWithdrawFull.vault_delayed_request_and_withdraw_pos_cross_tx` | LG-d381ea9 | d8dee78:TypedVaultWithdrawFull.lean:5719 | TypedVaultWithdrawFull.lean:3935 | SAME |
| 368 | `TypedVaultWithdrawFull.withdrawSafety_open_one_market_witness` | LG-d381ea9 | d8dee78:TypedVaultWithdrawFull.lean:6409 | TypedVaultWithdrawFull.lean:4292 | SAME |
| 369 | `TypedVaultWithdrawSpotSafety.checked_live_spot_equity_equals_nav` | LG-d381ea9 | d8dee78:TypedVaultWithdrawSpotSafety.lean:2413 | TypedVaultWithdrawSpotSafety.lean:1442 | SAME |
| 370 | `TypedVaultWithdrawSpotSafety.compiled_pricing_le_spot_equity` | LG-d381ea9 | d8dee78:TypedVaultWithdrawSpotSafety.lean:2196 | TypedVaultWithdrawSpotSafety.lean:1252 | SAME |
| 371 | `TypedVaultWithdrawSpotSafety.dispatch_diverged_active_leg_rejects` | LG-d381ea9 | d8dee78:TypedVaultWithdrawSpotSafety.lean:2155 | TypedVaultWithdrawSpotSafety.lean:1226 | SAME |
| 372 | `TypedVaultWithdrawSpotSafety.flat_withdraw_safety` | LG-d381ea9 | d8dee78:TypedVaultWithdrawSpotSafety.lean:2273 | TypedVaultWithdrawSpotSafety.lean:1329 | SAME |
| 373 | `TypedVaultWithdrawSpotSafety.handleWithdrawVault_flat_trailing_exists` | UB-bec5e1c | d8dee78:TypedVaultWithdrawSpotSafety.lean:2291 | TypedVaultWithdrawSpotSafety.lean:1347 | SAME |
| 374 | `TypedVaultWithdrawSpotSafety.handleWithdrawVault_payout_le_spot_equity` | LG-d381ea9 | d8dee78:TypedVaultWithdrawSpotSafety.lean:2487 | TypedVaultWithdrawSpotSafety.lean:1516 | SAME |
| 375 | `TypedVaultWithdrawSpotSafety.handleWithdrawVault_winddown_without_live_feed_exists` | LG-d381ea9 | d8dee78:TypedVaultWithdrawSpotSafety.lean:1828 | TypedVaultWithdrawSpotSafety.lean:887 | SAME |
| 376 | `TypedVaultWithdrawSpotSafety.mid_ramp_withdrawal_rejection_witness` | LG-d381ea9 | d8dee78:TypedVaultWithdrawSpotSafety.lean:963 | TypedVaultWithdrawSpotSafety.lean:600 | SAME |
| 377 | `TypedVaultWithdrawSpotSafety.queued_payout_le_live` | LG-d381ea9 | d8dee78:TypedVaultWithdrawSpotSafety.lean:2181 | TypedVaultWithdrawSpotSafety.lean:1237 | SAME |
| 378 | `TypedVaultWithdrawSpotSafety.resolved_zero_feed_withdrawal_witness` | LG-d381ea9 | d8dee78:TypedVaultWithdrawSpotSafety.lean:1863 | TypedVaultWithdrawSpotSafety.lean:953 | SAME |
| 379 | `TypedVaultWithdrawSpotSafety.vault_stalled_oracle_winddown_exit_exists` | LG-d381ea9 | d8dee78:TypedVaultWithdrawSpotSafety.lean:1879 | TypedVaultWithdrawSpotSafety.lean:964 | SAME |
| 380 | `TypedWindDownAndLiveness.op10_probeBankrupt_constructive` | UB-864fb73,UB-bec5e1c | d8dee78:TypedWindDownAndLiveness.lean:474 | TypedWindDownAndLiveness.lean:474 | SAME |
| 381 | `TypedWindDownAndLiveness.op14_startWindDown_constructive` | LG-d381ea9,UB-864fb73,UB-bec5e1c | d8dee78:TypedWindDownAndLiveness.lean:104 | TypedWindDownAndLiveness.lean:104 | SAME |
| 382 | `TypedWindDownAndLiveness.op16_resolveMarket_constructive` | UB-864fb73,UB-bec5e1c | d8dee78:TypedWindDownAndLiveness.lean:146 | TypedWindDownAndLiveness.lean:146 | SAME |
| 383 | `TypedWindDownAndLiveness.op17_claimResolved_constructive` | UB-864fb73,UB-bec5e1c,issue | d8dee78:TypedWindDownAndLiveness.lean:686 | TypedWindDownAndLiveness.lean:686 | SAME |
| 384 | `TypedWindDownClearClaim.winddown_drain_resolve_same_claimants` | UB-bec5e1c,issue | d8dee78:TypedWindDownClearClaim.lean:376 | TypedWindDownClearClaim.lean:376 | SAME |
| 385 | `TypedWindDownComplete.claim_step` | LG-d381ea9 | d8dee78:TypedWindDownComplete.lean:196 | TypedWindDownComplete.lean:196 | SAME |
| 386 | `TypedWindDownComplete.winddown_settled_zero_oi_clear_sequence` | issue | d8dee78:TypedWindDownComplete.lean:118 | TypedWindDownComplete.lean:118 | SAME |
| 387 | `TypedWindDownComplete.winddown_zero_oi_exit_claim_prefix` | LG-d381ea9 | d8dee78:TypedWindDownComplete.lean:319 | TypedWindDownComplete.lean:319 | SAME |
| 388 | `TypedWindDownFlatClaimantWitness.witness_flat_claimant_winddown_resolve_claim` | issue-map | cefe4c5:TypedWindDownFlatClaimantWitness.lean:180 | TypedWindDownFlatClaimantWitness.lean:181 | SAME |
| 389 | `TypedWindDownLosingComplete.drain_mixed_oi_zero` | LG-d381ea9,UB-bec5e1c | d8dee78:TypedWindDownLosingComplete.lean:340 | TypedWindDownLosingComplete.lean:340 | SAME |
| 390 | `TypedWindDownLosingComplete.winddown_mixed_drain_resolve_claim` | LG-d381ea9,issue | d8dee78:TypedWindDownLosingComplete.lean:413 | TypedWindDownLosingComplete.lean:413 | SAME |
| 391 | `TypedWindDownLosingComplete.winddown_three_leg_mixed_sibling_witness` | LG-d381ea9 | d8dee78:TypedWindDownLosingComplete.lean:765 | TypedWindDownLosingComplete.lean:765 | SAME |
| 392 | `TypedWindDownLosingLeg.op10_probeBankrupt_winddown_constructive` | LG-d381ea9 | d8dee78:TypedWindDownLosingLeg.lean:1989 | TypedWindDownLosingLeg.lean:1633 | SAME |
| 393 | `TypedWindDownLosingLeg.op10_refreshLeg_winddown_zero_shortfall_constructive` | LG-d381ea9,issue | d8dee78:TypedWindDownLosingLeg.lean:1869 | TypedWindDownLosingLeg.lean:1528 | SAME |
| 394 | `TypedWindDownLosingLeg.op13_clearDeadLeg_losing_constructive` | LG-d381ea9,UB-aef8ab0 | d8dee78:TypedWindDownLosingLeg.lean:3237 | TypedWindDownLosingLeg.lean:2755 | SAME |
| 395 | `TypedWindDownLosingLeg.probe_and_clear_losing_step` | LG-d381ea9 | d8dee78:TypedWindDownLosingLeg.lean:4352 | TypedWindDownLosingLeg.lean:3440 | SAME |
| 396 | `TypedWindDownMulti.probeBankrupt_sequence_marks_all_bankrupt_legs` | UB-864fb73 | d8dee78:TypedWindDownMulti.lean:209 | TypedWindDownMulti.lean:209 | SAME |
| 397 | `TypedWindDownMulti.winddown_all_claimants_rounding_bound` | UB-864fb73 | d8dee78:TypedWindDownMulti.lean:541 | TypedWindDownMulti.lean:541 | SAME |
| 398 | `TypedWindDownMulti.winddown_zero_oi_exit_all_claimants` | UB-864fb73,issue | d8dee78:TypedWindDownMulti.lean:452 | TypedWindDownMulti.lean:452 | SAME |
| 399 | `TypedWindDownReachablePlan.reachable_winddown_composed_exit_from_genesis` | UB-de29e0e,issue | de29e0e:TypedWindDownReachablePlan.lean:148 | TypedWindDownReachablePlan.lean:148 | SAME |
| 400 | `TypedWindDownTrace.op13_clearDeadLeg_constructive` | UB-864fb73 | d8dee78:TypedWindDownTrace.lean:1074 | TypedWindDownTrace.lean:1015 | SAME |
| 401 | `TypedWinnerPayoutChain.winner_open_close_realise_withdraw_exact_payout` | UB-aef8ab0,issue | aef8ab0:TypedWinnerPayoutChain.lean:237 | TypedWinnerPayoutChain.lean:237 | SAME |
| 402 | `TypedWithdrawOpenMultiLeg.op7_withdraw_open_multiLeg_live_constructive` | LG-d381ea9,UB-bec5e1c,issue | d8dee78:TypedWithdrawOpenMultiLeg.lean:1239 | TypedWithdrawOpenMultiLeg.lean:1132 | SAME |
| 403 | `TypedWithdrawOpenMultiLeg.op7_withdraw_two_leg_live_witness` | LG-d381ea9 | d8dee78:TypedWithdrawOpenMultiLeg.lean:1966 | TypedWithdrawOpenMultiLeg.lean:1668 | SAME |
| 404 | `TypedWithdrawQueueNi.insRequest_receipt_ni` | LG-d381ea9 | d8dee78:TypedWithdrawQueueNi.lean:224 | TypedWithdrawQueueNi.lean:224 | SAME |
| 405 | `TypedWithdrawQueueNi.protected_payout_never_shrinks` | LG-d381ea9 | d8dee78:TypedWithdrawQueueNi.lean:82 | TypedWithdrawQueueNi.lean:82 | SAME |
| 406 | `TypedWithdrawQueueNiAgave.insClose_requires_owner_signer` | LG-d381ea9,UB-864fb73 | d8dee78:TypedWithdrawQueueNiAgave.lean:114 | TypedWithdrawQueueNiAgave.lean:115 | SAME |
| 407 | `TypedWithdrawQueueNiAgave.protected_matured_receipt_ni` | UB-864fb73,issue | d8dee78:TypedWithdrawQueueNiAgave.lean:240 | TypedWithdrawQueueNiAgave.lean:235 | SAME |
| 408 | `TypedWithdrawQueueNiAgave.pvCancel_requires_owner_signer` | UB-864fb73 | d8dee78:TypedWithdrawQueueNiAgave.lean:143 | TypedWithdrawQueueNiAgave.lean:144 | SAME |
| 409 | `TypedWithdrawQueueNiAgave.pvDeposit_requires_owner_signer` | LG-d381ea9,UB-864fb73 | d8dee78:TypedWithdrawQueueNiAgave.lean:198 | TypedWithdrawQueueNiAgave.lean:199 | SAME |
| 410 | `TypedWithdrawQueueNiAgave.pvWithdraw_requires_owner_signer` | UB-864fb73 | d8dee78:TypedWithdrawQueueNiAgave.lean:170 | TypedWithdrawQueueNiAgave.lean:171 | SAME |

## Appendix B: working files (scratchpad)
`tools/extract.py`, `tools/hist.py`, `tools/table.py`, `tools/bdiff.py`, `d8.json`, `revs/<rev>.json` (per-commit extraction), `hist.json` (all changes and deletions), `table.json`, `bdiff.txt`, `cited.json`, `issue_map.txt`, `iss/*.txt` (issue bodies).
