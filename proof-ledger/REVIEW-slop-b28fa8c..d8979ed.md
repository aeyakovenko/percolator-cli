# Slop / proof-gap review: 8f7b265 → d8979ed (b8b7b98 … d8979ed; Verify-only)

Date: 2026-12-18. Read-only: `git show` / `git diff` in `/home/ubuntu/build-tree/read-bec5e1c` (origin/main = d8979ed).
Nothing rebuilt; strict build + ledger (546 WEAKER, 0 changed) and ELF identity to d37b2e8 were given as already passing.
0bfa911 / d37b2e8 / 8f7b265 are covered by REVIEW-d37b2e8.md and are excluded here.

## Method

- **Every public theorem, not just ledger rows.** `scripts/proof_ledger.py`'s `Index` was run per consecutive pair
  8f7b265 → b8b7b98 → 8e2ed39 → 26ea7ea → 09a77ad → 13b6307 → d053371 → b46e2f8 → 3bc673c → d8979ed, and net
  b28fa8c → d8979ed. For each public theorem it compares statement text, section context (`variable`/`include`/
  notation) and the transitive-definition fingerprint (so a def change under an unchanged statement is caught).
  Every `def`/`abbrev`/`structure`/`inductive` (private included) was diffed the same way.
- **Macro inlining (b46e2f8).** All 8 public statements and 2 defs that changed text (`Post.exit`, `wire`,
  `op10/op13/op17_*_constructive`, `unpack_ok`, `handleTrade_wire`, `core_dispatch_bilateral_reduce_close_exists`,
  `Wired`, `TradeWire`) were compared at d053371 vs b46e2f8 after substituting `M₃/M₀/H₀/L₀/M₆` by their expansions:
  all **EQUAL** token-for-token modulo redundant parentheses (and `i.toNat` = `UInt64.toNat i`).
- **"Astra P0".** The repo has no Astra list (`git grep -i astra` hits nothing relevant), so the "close … P0" titles
  were checked only against the diff itself and the open #220 items of REVIEW-b28fa8c.md.
- No added line contains `sorry`/`axiom`/`admit`/`native_decide`/`implemented_by`/`unsafe`.

### Public-statement changes per commit (complete list)

| Commit | Public theorem statement changes | Def changes |
|---|---|---|
| b8b7b98 | +`liquidate_both_and_auth` (was private; gains `DmpAuth` conjunct). `SweepStep.toCore` / `SweepTrace.toStar` (form), `core_txTrace_inv` (arg order). TDEPS: `CoreDexStep/CoreOpStep/CoreOpTrace/ClaimResolvedCoreStep.toStar`, `core_committed_opStep`, `core_committed_sim`, `core_compiled_refines_opStep`, `liq_body` | `CoreBodySpec`, `CoreDexStep`, `CoreOpStep`, `SweepStep`, `LiqFeeRun` (+`isMode1`), +`liqDexOk`, +`vDep`/`vWdr` |
| 8e2ed39 | none | none |
| 26ea7ea | none | none |
| 09a77ad | `SweepStep.toCore` (back to constructor match), `core_txTrace_inv` (arg order back) | `SweepStep` (back to inductive) |
| 13b6307 | none | private `MdBase`/`MdFrame`, private `startEpochWriteBody` |
| d053371 | CTX only (hygiene-false local macros → mkIdent macros), reviewed EQUIVALENT in REVIEW-d053371.md | none |
| b46e2f8 | 8 statements: macro inlining only, EQUAL modulo parens (see Method) | `Wired`, `TradeWire` (same, EQUAL); private `startEpochWriteBody` (proof-side) |
| 3bc673c | **17 public theorems deleted** (see §2) | none |
| d8979ed | 5 of the 17 restored with byte-identical statements; 4 VaultCpi helper theorems deleted; CTX of the two `token*_commit` theorems (same `include` set, reordered) | 4 public `noncomputable def` producers deleted (`token2022TransferRun_of_{signed,unsigned}`, `token2022TransferRunDirty_of_{mirror,signed}`), replaced by one private `token2022TransferRun_of_mirror` (`AbstractToken2022VaultCpi.lean:1108`). The structures `Token2022TransferRun{,Dirty}` (`AbstractToken2022VaultCpiTypes.lean:220,255`) are unchanged and still produced. +private `SlotPtrFacts`; `mirrorExecTransferChecked_prep` proof-only. |

**Net b28fa8c → d8979ed:** `SweepStep` and `core_txTrace_inv` are back to their b28fa8c text; the only public
`Promise6ProgCompiledRefinement` def changes that survive are `CoreDexStep.frontAndSettle` (`0 < t` → `f ≤ t`) and
`CoreBodySpec`/`CoreOpStep` Op 12 (`opDexOk ix .liquidate` → `liqDexOk ix`). Both are strengthenings.

## 1. "Close P0/SLOP" claims

| Commit | Claim | Verdict | Evidence |
|---|---|---|---|
| b8b7b98 | close Op12 / `frontAndSettle` P0 | **TRUE as a narrowing; #220 item 4 still open** | `liqDexOk` (`PromiseCoreWaveHandlersLiq.lean:890-891`): mode 1 = {pnl, loser, liqFee}, mode 0 = {pnl, loser, badDebt}. The old `opDexOk ix .liquidate` (`PromiseCoreWaveHandlers.lean:109`) also allowed `liqFee` in mode 0. This is derived, not assumed: `LiqFeeRun.isMode1 : m1 = true` (`:271`) is a new *conclusion* of `liq_body`, used at `:964` / `:1008`. `frontAndSettle` (`Promise6ProgCompiledRefinement.lean:154`) now needs `f ≤ t` instead of `0 < t` (strictly stronger, since `0 < f`). **But** `f ≤ t` holds only because the simulation itself chooses `t = fromR + fromIns` in `dexStep_coreDexStep`. The kernel `DexStep.realizePnl` / `liqFee` amounts stay existential, and `DexStep` / `AbstractKernelSpecsCtx` are untouched in the range. |
| b8b7b98 | "dedup Promise6ProgCompiledRefinement" | **Introduced two regressions (fixed in 09a77ad)** | (a) `SweepStep` was redefined as `CoreStep s s' ∧ ∃ a, s' = <one of 5 sweep shapes>`, with no sweep guards (`0 < a`, `a ≤ payout`, `a + iReserved ≤ insurance`, …). So `SweepTrace` (Op 16, Op 17 tail) no longer meant "only the 5 sweep constructors"; any `CoreStep` with a sweep-shaped post-state qualified. (b) `compiled_6prog_refinement_witness` was re-proved with the `core_compiled_refines_opStep` result discarded (`obtain ⟨s₁', hR₁, -⟩`) and the `CoreStep` built by `decide` (`.userWithdraw 40 (by decide) …`). |
| 09a77ad | close Promise6ProgCompiledRefinement and Liq P0s | **TRUE, but it mostly undoes b8b7b98** | `SweepStep` is back to the 5-constructor inductive (`:137`), identical to b28fa8c. The witness proof again extracts `CoreOpStep`, resolves the stutter branch and builds `hCore₁ : CoreStep witS₀ s₁'` from it. `core_txTrace_inv` arg order restored. In Liq, `set_option hygiene false` + local tactic macros became `mkIdent \`hk` macros (`:404-411`). Those still capture a hypothesis named `hk` by name (same behaviour, different spelling), but they are tactic macros, so they cannot hide premises. **The witness statement is still weak: see finding F1.** |
| b46e2f8 | close Astra P0 macro/SLOP items | **TRUE for the two files with macros** (the third Lean file, `TypedRewardModuleSpecs`, is proof-only plus a change to the private `startEpochWriteBody`) | `M₃/M₀/H₀/L₀` (`PromiseCoreCranksFwd`) and `M₆` (`PromiseCoreTradeFwd`) are inlined, and all affected statements are EQUAL after expansion (see Method). **Residual, pre-existing, low:** term-level `set_option hygiene false` notations/macros used in theorem statements remain elsewhere (`AbstractInsuranceSpecs.lean:33-34,572-576`, `AbstractInsuranceSpecsModel.lean:285-297`, `AbstractKernelSpecs.lean:217-218,764-765`, `AbstractKernelSpecsCtx.lean:88` (file-wide `set_option hygiene false`, not `… in`), `:274-275`, `AbstractTradeAndLiqSpecs.lean:768-769`, `PromiseInsuranceTxSpecs.lean:143-144`). Not touched in this range, and the ledger hashes them through ctx. |
| d8979ed | close RewardModule P0 | **TRUE as proof hygiene only; no guarantee changed** | The only `TypedRewardModuleSpecs` hunk rewrites the proof of the **private** `startEpoch_prefix_of_accounts` (`:673-737`). The 33-name `rcases` and the giant `simp only [bind_ok …]` list become a `repeat' first \| rw [...]` loop. The header and all public statements are unchanged. The REVIEW-d37b2e8 residuals were already addressed upstream in 8f7b265, not here. `rewardModule_startEpoch_requires_vault_owner` (`:742`) states the `:916` owner pin at handler level. `rewardModule_startEpoch_recreated_clears` (`:804`) is handler/`dispatch`/`entrypoint`-level and covers both `roll < minBatch` and the `≥ minBatch` path. d8979ed changes none of their statements. |

### #220 open items (REVIEW-b28fa8c.md) at d8979ed

| # | Item | At d8979ed | Evidence |
|---|---|---|---|
| 2 | buffer trace `noBadDebt` / per-segment `w.Inv` | **unchanged** (not weakened, not fixed) | `PromiseCoreMktInsLaw.lean` not in `git diff --stat 8f7b265 d8979ed` |
| 3 | `vNav` pinned / `insFronted` untied | **unchanged** | `Percolator6ChainRel.vNavZero : s.vNav = 0` still at `Promise6ProgCompiledRefinement.lean:262` (`reservedZero` `:261`). No `insFronted` field; `CoreDexStep` still writes it (`:156,161,164`). |
| 4 | `DexStep` `realizePnl` / `liqFee` amounts free | **narrowed, not closed** | Op 12 mode separation plus `frontAndSettle f ≤ t` (above). `DexStep` (`AbstractKernelSpecsCtx`) is untouched; `CoreOpTrace` amounts are still existential. PROOFS.md:1425 still calls `CoreBodySpec` an "Exact per-opcode post-state relation" (doc overclaim, already noted). |
| 7 | `CoreRely` premise | **unchanged** | `progAdm` (`:518`) is unchanged. `nonCoreContract` changed only in its `sound` proof (`go` helper inlined `progIdOf` rewrite). `Promise6ProgRg.lean` not in the diff. |

None of the five items got weaker.

## 2. Compression commits: public statements that got weaker or were deleted

**Lost a conjunct or gained a premise: none.** Every changed public statement in the range is listed in the table
above. All of them are equal (macro inlining, argument order, `∀` vs implicit binder form) or stronger (Op 12,
`frontAndSettle`, `liquidate_both_and_auth` gains `DmpAuth`).

**Deleted without a same-name replacement: 16 net.** All are unused leaves and absent from the docs and the ledger
(0 references at b46e2f8 outside their own definition). Each was classified by whether its content is still a
surviving statement:

| Theorem (b46e2f8 line) | Kind | Classification |
|---|---|---|
| `incentives_genesis_to_target_indexed_issuance` (`AbstractIncentivesSpecs.lean:1538`) | composite from genesis | **Composition deleted; see finding F2.** It was `incentives_registry_trace_global_cap … |>.1` plugged into `incentives_target_indexed_global_issuance` (4-line proof). |
| `incentives_cross_target_handler_isolated` (`:1575`) | **compiled** (`handleSubmitReceipt`) | **Subsumed by composition.** `Submitted`'s `WritesOnly s s' [(chk), (pool)]` (`d8979ed:563-…`) plus the surviving `WritesOnly.pool_kept` (`d8979ed:530`) gives `EpochPool.read s' other = EpochPool.read s other`, and the ratio equality follows by rewriting. The restored `incentives_cross_target_cap_isolated` (`d8979ed:1217`) is a *Nat model* lemma, so the only *compiled* statement of cross-target isolation is now unstated (low). |
| `incentives_addTarget_migrates_without_mutating_existing` (`:1317`) | compiled | **Subsumed.** Every conjunct is in `Applied` (`d8979ed:304-…`: receiptProgram copy, `weightOf = ⟨0, newValue, cur+delay⟩`, `1 ≤ delay`, `WritesOnly [cfg, applied, target]`), which `incentives_applyGov_cpi_free_timelocked_and_schedule_immutable` (`d8979ed:335`) concludes. The trailing "other span untouched" conjunct is `WritesOnly.kept` (`AbstractGovernanceSpecsCore.lean:360`). |
| `submitReceipt_zero_delta_preserves_watermark` (`:724`) | compiled | **Subsumed.** `Submitted` has `lastCountedSlot' = if delta > 0 then … else prevCounted` under the same span premises (`incentives_submitReceipt_readonly_and_anti_double_count`, `d8979ed:614`). |
| `incentives_pool_submission_target_bound` (`:1556`) | compiled composite | **Subsumed.** It is `PoolOpened`'s `.target` conjunct plus `Submitted`'s `p.target` / checkpoint `.target` conjuncts (`d8979ed:662-…`, `:563-…`). |
| `incentives_future_epoch_starts_after_last_counted`, `incentives_weight_reserve_replaced`, `graceRule_rejects_grace_window_promotion` | Nat arithmetic / `decide` example | **Model-dropped**, with no compiled consequence. |
| `Kit.apply_added_receiptProgram`, `Kit.apply_guard` | projections of `Applied` | **Subsumed.** Note the churn: 1671213 deleted them, 0bfa911 restored them, and 3bc673c deleted them again. |
| `Kit.disj_inSpan`, `WritesOnly.checkpoint_kept` | 1-line helpers | Inlined / `read_congr` + `WritesOnly.kept` |
| `AbstractToken2022VaultCpi.{deposit_slots_frame, withdraw_slots_frame, finalizeTok22, tcs_def}` and the 4 `token2022TransferRun*_of_*` defs (d8979ed) | proof helpers / producers | **Subsumed.** No hypothesis of type `Token2022TransferRun{,Dirty}` is left without a producer. Consumers `tokenTransferChecked{,Signed}_token2022_commit` and every vault-op spec have unchanged statements and unchanged transitive-def fingerprints. |

The 5 theorems restored in d8979ed (`baseEpochMint_monotone_and_capped`, `cross_target_cap_isolated`,
`drainClosedAccount_effect`, `veto_reserve_nat`, `warmup_epoch0_and_step_bound`) are byte-identical to b46e2f8. The
only difference is that `warmup` picks up an in-scope `kindNe` term macro, used only in proofs.

## 3. New slop

| # | Commit | Where | What | Severity |
|---|---|---|---|---|
| F1 | pre-existing; b8b7b98 exposed it, 09a77ad did not fix it | `Promise6ProgCompiledRefinement.lean:618-622`, PROOFS.md:1431 | `compiled_6prog_refinement_witness` concludes `∃ s₁ sₙ, CoreStep witS₀ s₁ ∧ s₁ ≠ witS₀ ∧ s₁.coreVault = 60 ∧ s₁.userCash = 60 ∧ Percolator6ChainRel … witC₂ sₙ ∧ …`. Nothing ties `s₁` to the compiled chain: there is no `Percolator6ChainRel … witC₁ s₁` and no `Star` from `s₁` to `sₙ`. b8b7b98 proved this same statement keeping only `hR₁` from `core_compiled_refines_opStep` and discarding its step component (`obtain ⟨s₁', hR₁, -⟩`), building the `CoreStep` by `decide`. The statement is unchanged since b28fa8c, so this range left it rather than introduced it. So the PROOFS claim "non-stutter `CoreStep.userWithdraw 40` linked directly through `core_compiled_refines_opStep`" is true of the *proof* at d8979ed, not of the *theorem*. The non-vacuity witness therefore does not certify that the Core refinement yields a non-stutter step. **Fix:** add `Percolator6ChainRel concreteTypedWorld witC₁ s₁` (the proof already has `hR₁`). | Low–medium (non-vacuity witness, not a safety theorem) |
| F2 | 3bc673c | `AbstractIncentivesSpecs.lean:1363` (`incentives_target_indexed_global_issuance`), `PromiseGovernanceAndIncentives.lean:219-220` | The headline issuance theorem (cited in INVARIANTS.md:198/210 and PROOFS.md:329) keeps its premise `weights : (keys.map weight).sum ≤ 10_000`. Its only discharge in the tree was the deleted `incentives_genesis_to_target_indexed_issuance`, which derived it from a governance `RegistryTrace 0 [] …` via `incentives_registry_trace_global_cap`. The story theorem `inc_registry_claim_conserved` is a bare *conjunction* of the two, not their composition. So since 3bc673c, the "global issuance from genesis" promise has an undischarged hypothesis in the tree. This is a Nat-model composition, and both halves survive, so it is recoverable in 4 lines and nothing is unprovable. Strictly it is a §2 deletion without replacement, not a new conditional theorem. **Fix:** restore the composite, or make the story conjunct the composite. | Low (model-level; the documented promise is now stated conditionally) |
| F3 | b8b7b98 | `PromiseCoreWaveHandlersLiq.lean:890` vs `PromiseCoreWaveHandlers.lean:109`; `:1024-1030` | Duplicated, divergent liquidation op-set. `liqDexOk` is introduced for the Promise6 path. `opDexOk ix .liquidate` stays with the old, looser set: mode 0 still allows `liqFee`. `liquidate_both` (`:1024`) proves `liqDexOk`, then `mono`-weakens it back to `opDexOk` so that `HandlerBoth` / `core_wave_handlers` / `tradeOpsPres` keep stating the weaker relation. Four `o = .liquidate` special cases exist only to route around this: `CoreBodySpec` (`Promise6ProgCompiledRefinement.lean:56`), `coreBodySpec_of_run` (`:77`), `CoreOpStep` (`:204`) and `core_committed_opStep` (`:424`). **Fix:** redefine `opDexOk ix .liquidate := liqDexOk ix`. That strengthens the public `HandlerBoth` statements and deletes the special cases. | Low (public `WaveHandlers` statement weaker than what is proved; no gap) |
| F4 | 3bc673c / d8979ed | `AbstractIncentivesSpecs` | Deletions are not reviewed per theorem. The "compress" commit deleted 17 public theorems, including 4 compiled-handler statements, and d8979ed restored 5 of them. This is the third delete/restore cycle for `Kit.apply_*` (1671213 → 0bfa911 → 3bc673c). Every deletion is subsumed (§2) apart from F2's composition. But the ledger does not pin any of them, so nothing would flag a real loss in this file. | Process (no current loss) |

**New conditional theorems with hypotheses never discharged: none.** F2 is an existing theorem whose only discharge was deleted. The only new public theorem is
`liquidate_both_and_auth`. Its premises are the standard run/admissibility hypotheses and are discharged in
`coreBodySpec_of_run`.

**Macros that hide premises: none new.** The range removed statement macros and added none. 09a77ad's `mkIdent`
tactic macros are proof-only.

**Duplicated machinery:** F3. The `SweepStep` ↔ `CoreStep.sweep*` duplication flagged in REVIEW-b28fa8c remains: b8b7b98
tried to remove it, weakened it, and 09a77ad reverted. `vDep` / `vWdr` (b8b7b98) are a real dedup.

## Verdict

- **No public theorem got weaker in the range.** Net statement changes are Op 12 `liqDexOk`, `frontAndSettle f ≤ t`
  and `liquidate_both_and_auth` + `DmpAuth`, all stronger. b8b7b98's two regressions (`SweepStep`, witness proof)
  were reverted by 09a77ad.
- **#220 items:** 2, 3 and 7 are unchanged. Item 4 is narrowed (Op 12 mode-0 `liqFee` excluded,
  `frontAndSettle f ≤ t`) but not closed, because the amounts are still free.
- **"Close" titles:** b8b7b98 (narrowing), 09a77ad (mostly a self-revert), b46e2f8 (two files) and d8979ed (proof
  hygiene) are accurate for what they touch. None of them closes an open #220 or REVIEW-d37b2e8 item.
- **Findings** (none is a user-flow money/profit gap; all are claim accuracy or slop):
  - F1 (low–medium): the witness statement does not link `s₁` to the compiled chain. Pre-existing, exposed by b8b7b98.
  - F2 (low): the issuance headline premise is undischarged since 3bc673c.
  - F3 (low): `opDexOk` and `liqDexOk` diverge for Op 12.
- `PromiseMasterIndex.lean` changed in docstring only (Op 12 → `liqDexOk`).
