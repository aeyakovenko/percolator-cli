# Proof-ledger review: 7872a27 → … → f8be70e → fc374b5 (lean-svm 7dc0f93 → 3a06576 → 69cb22d)

Date: 2026-12-17. This review is read-only. Statements, section contexts and definitions were read with
`git show` / `git diff` in the read-only tree at f8be70e. The lean-svm side was read from a bare scratch clone at
7dc0f93 and 3a06576. Nothing was rebuilt, so every verdict below comes from reading the source.

```
before: LEDGER f8be70e: 28 same, 13 changed, 0 missing-unreviewed, 167 replaced-ok, 552 replaced-WEAKER
after:  LEDGER f8be70e: 28 same,  0 changed, 0 missing-unreviewed, 182 replaced-ok, 550 replaced-WEAKER
```

The range does not touch program source. `git diff --stat 7872a27 f8be70e -- ':!Percolator/Verify'` shows only docs,
`Percolator.lean` imports, `lakefile.toml` and `lake-manifest.json`. `Verify` shrinks from 39,680 to 38,346 lines
(`wc -l` over 94 files), which stays under the 40K cap.

## lean-svm 7dc0f93 → 3a06576: additive only

The bump has three commits (`0097b18` OpContractAuto, `20a6287` audit fixes, `3a06576` linked-CPI composition). They
touch four files:

- `LeanSVM/Verify/OpContractAuto.lean` (new);
- `LeanSVM/Verify/LinkedCpiAuto.lean` (appended);
- `LeanSVM/Verify.lean` (one import);
- a SKILL.md.

The only lines removed are two imports in `LinkedCpiAuto.lean`. Nothing under `LeanSVM.Compiler.*` changed. That
covers `CheckedArtifact`, `CheckedCursorRuntimeObligations`, `CheckedCursorMachineOutcome`, `CheckedElfExec`,
`lift_chain_txn_*` and `StackSpAccAgreement`. Every lean-svm definition the 13 rows reach is therefore
byte-identical. The checker cannot see lean-svm, so this was checked by hand.

## (1) The 13 FOUND-CHANGED rows: none WEAKER

Twelve rows are in `TypedCertified*.lean`. The thirteenth is `combinedInsTrace_refines_insPoolTrace` in
`AbstractInsuranceSpecsTrace.lean`. The checker's per-row diff is against baseline 1fe22d9, but the meaningful
comparison is 7872a27 → f8be70e, and that is what was reviewed.

| Row | Verdict | What changed 7872a27 → f8be70e |
|---|---|---|
| `TypedCertifiedCore.certified_core_chain_step_preserves_globalInv` | **STRONGER** | The `(H : WaveHandlers w)` premise is **dropped**. It is discharged inside the proof (`commit_step_facts` → `core_wave_handlers w`). The 8 conclusion conjuncts are folded into the new `abbrev CoreStepFacts`, which has the identical conjunct list. Still conditional on the artifact and per-tx obligations (G6). |
| `TypedCertifiedCore.certified_core_refines_dispatch_ok` | STRONGER (kept) | Section move: binders became a `variable` with the same names, order and explicitness. Statement identical. |
| `TypedCertifiedCore.certified_core_refines_dispatch_err` | STRONGER (kept) | Section move, as above. |
| `TypedCertifiedEwmaOracle.certified_ewmaOracle_crank_sound` | STRONGER (kept) | Section move, as above. |
| `TypedCertifiedEwmaOracle.certified_ewmaOracle_init_pins_authorities` | STRONGER (kept) | Section move, and the conclusion is now `type_of% (ewmaOracle_init_pins_authorities x.ptr s post …)`. |
| `TypedCertifiedLimitMatcher.certified_limitMatcher_cancel_clears_slot` | STRONGER (kept) | Section move, and `type_of% (limitMatcher_oco_cancel_clears_slot …)`. |
| `TypedCertifiedMatcher.certified_matcher_config_requires_authority` | STRONGER (kept) | Section move. |
| `TypedCertifiedMatcher.certified_matcher_quote_bounds` | STRONGER (kept) | Section move. |
| `TypedCertifiedOracleAdapter.certified_oracleAdapter_crank_sound` | STRONGER (kept) | Section move, and `type_of% (oracleAdapter_crank_respects_pin_and_auth …)`. |
| `TypedCertifiedOracleAdapter.certified_oracleAdapter_init_sound` | STRONGER (kept) | Section move, and `type_of% (oracleAdapter_init_pins_feed_and_market …)`. |
| `TypedCertifiedOracleAmmMatcher.certified_oracleAmm_config_requires_authority` | STRONGER (kept) | Section move. |
| `TypedCertifiedOracleAmmMatcher.certified_oracleAmm_quote_sound` | STRONGER (kept) | Section move, and `type_of% (oracleAmm_match_bounds_and_return_header …)`. |
| `TypedInsuranceSpecs.combinedInsTrace_refines_insPoolTrace` (now `AbstractInsuranceSpecs.`) | EQUIVALENT | `CombinedInsStep.modDeposit/modWithdraw` moved field-for-field into the new `ModuleInsStep`, wrapped by the single constructor `CombinedInsStep.module`. `coreMktStep` is unchanged and still takes `MktInsStepLaw`. The relation is the same up to an injective wrapper, and the statement is identical. The `InsDepositLayoutOk → GONE` delta is a reachability artefact: the structure still exists unchanged. |

### Details

- **The `variable` sections.** In each section, `variable (art : CheckedArtifact expectedElfSize expectedSha256Hex)
  {lowerPriv} {op} {x} {s post}` replaces the per-theorem binders in the same order. `{op}` is included only by
  statements that mention it, which are the unknown-opcode and `oracleAmm_config` theorems; they had `{op}` in that
  position before. `expectedSha256Hex` was only re-wrapped onto one line, so all 12 hashes are unchanged.
- **The `type_of%` conclusions.** `type_of% (lemma x.ptr s post (handler_ok_of_entry (dispatch_eq_of_opcode hOp)
  hEntry))` elaborates to the spec lemma's conclusion at `input := x.ptr`, `s' := post`. The five spec lemmas'
  files (`TypedEwmaAndOcoSpecs`, `TypedOracleAdapterSpecs`, `TypedOracleAmmSpecs`) are not in the 7872a27..f8be70e
  diff, so the spec statements are byte-identical, and they match the old inline conclusions.
  - **Ledger mechanics:** the fingerprint hashes definitions but not referenced theorems. The spec lemma is
    therefore pinned as a second `new_names` entry, so that a future edit to the spec conclusion flags the row.
- **`TypedCertifiedElfBridge` re-exports.** The `abbrev X := @CheckedProgramAuto.X` re-exports became `export
  CheckedProgramAuto (X …)`. These are the same constants.

## (2) Do G2 / G5 / G6 restore WEAKER rows? Two rows restored, neither by G2

### Restored (2)

| Row | Replacement | Verdict | Premises |
|---|---|---|---|
| `TypedEntrypointDispatch.core_entrypoint_protocol` | `TypedCertifiedCore.entry_ok_iff` + `TypedChainComposition.typed_of_exec` + `TypedChainStep.facts` + `PromiseCoreWaveHandlersLiq.core_wave_handlers` | EQUIVALENT | Same as the old theorem: bounds, `w.Inv c`, `CpiPolicyAgave`, `Token2022NoOwnerEscalation`, `ExtendedSignerOk`, `TxVaultScope`. The conclusion (Inv, Frozen, splBal surplus) is exactly `StepFacts` of the typed step. This is a **G1** composition that has been available since 7872a27 and was missed there. The G6 lift review surfaced it: `commit_step_facts` is the same composition. |
| `TypedModuleMathAndIns.mktInsStepLaw_of_repayRecord` | `PromiseCoreMktInsLaw.law_of_insRel` + `Percolator.Core.Kernels.Specs.InsRel.repay` (both new, G5) | EQUIVALENT | No new premise. With `r := minU capDeb insFronted`, the old record equation and `hNW` are `InsRel.repay`'s premises. `MktInsStepLaw`'s own `isLiveMktAcct` premise lets `law_of_insRel` identify the raw `acctMkt*` reads with the record fields. |

### G5 (`PromiseCoreMktInsLaw`): checked, only the record-shape row is restored

- **`core_dispatch_mktInsStepLaw` / `core_op_mktInsStepLaw`.** These are real: 21 of 21 opcodes, with no
  `WaveHandlers` premise. They need `AgaveTxBounds`, `w.Inv c`, `CpiPolicyAgave`, `Token2022NoOwnerEscalation`,
  `ExtendedSignerOk` and the vault scope, all dischargeable on reachable typed steps.
  - They give `MktInsStepLaw` only, and `MktBufStepLaw` no longer exists at head. So the four rows concluding
    `MktInsStepLaw ∧ MktBufStepLaw [∧ ResolvedFrontedZero]` stay WEAKER. They are the two
    `compiled_withdrawInsurance_ins_buf_laws`, `compiled_core_liveOp_tracked_market_ins_buf_laws` and
    `compiled_core_liveOps_discharge_ins_buf_laws`. Annotated.
- **`ins_lp_share_conservation_unconditional_core`.** This is insurance-only `(I+F)/S` monotonicity over
  `CompiledInsStep`. It is a genuine compiled trace theorem with no `MktInsStepLaw` hypothesis, but it does not
  restore any row:
  - It assumes `w.Inv c` **per Core step**, which is not derived along the trace because the trace state is a ledger
    tuple, not an account DB. The old pool-NAV theorems took only `hInv0` and derived `w.Inv cN`.
  - It has no `BufferTrace`, buffer cash conservation, snapshot log or `LpHolding`.
  - So these rows stay WEAKER: `agaveTrace_general_pool_nav`, `interleaved_agave_module_pool_nav`,
    `history_pool_nav`, `compiled_core_and_pool_trace_nav` and `lp_no_dilution_over_full_interleaved_trace`.
    Annotated.
- **Layer 0 is unchanged.** `ins_lp_share_conservation_compiled` / `CombinedInsStep.coreMktStep` still take
  `MktInsStepLaw` as a hypothesis.

### G2 (`Promise6ProgCompiledRefinement`, "close 6-program compiled stuttering refinement"): 0 rows

The theorem `percolator6_compiled_trace_safe` is proved, but it says nothing about the final state beyond what G1
already gives:

- **The relation pins only DEX totals.** `Percolator6ChainRel` pins `w.Inv c`, the slot, the six DEX aggregate fields
  and `s.iReserved = 0`.
- **Core steps hit a catch-all.** Every bucket-changing Core commit maps to the new **`CoreStep.coreRebalance`**, added
  to the Layer-2 model in this range (#218). It accepts *any* reassignment of
  `coreVault/userCash/insurance/buffer/payout/fee/vNav` with `bucketSum = vault`, `nav ≤ cash` and
  `iReserved ≤ ins`. The other new step, `CoreStep.vaultTradePnl`, moves `vNav` arbitrarily. So the "refinement"
  carries no per-opcode content beyond the `w.Inv` ledger equation that G1 already proves.
- **Companion steps are always stutters.** `noncore_compiled_refines_stutter` returns `Or.inl rfl` for every
  companion. The model's `VaultStep` / `InsStep` / reward / governance steps are never the image of a compiled step,
  so the vault, insurance, reward, governance and oracle parts of `GlobalSafe` are carried over from `s₀`.
- **CPI-bearing companion transactions are excluded, not proved.** They enter the trace only through
  `CompiledPercolator6Step.companion (rely : CoreRely w c c')`, a constructor *field* that is never derived from
  companion dispatch. `CoreRely` forbids any change to Core-owned account data and any vault SPL debit, which rules
  out every vault or insurance deposit, withdraw or takeover that CPIs into Core. Those transactions are simply not
  steps of the trace.
- **Upstream agrees.** `PROOFS.md` (G2 row) says the `CoreWorld` `RefinesStep` (`flat_exit_lifts_to_compiled`) is
  still open. None of the 30 A-cluster rows (flat exit, custody NI, multi-DEX, bounty, haircut/debt) is implied.

### G6 (`PromiseCertifiedForward` §3, `CertifiedCoreTrace`): 0 rows

`certified_core_exec_commit`, `certified_core_trace_preserves_globalInv` and
`certified_core_trace_no_unauthorized_outflow` are the G1 trace theorems over `CertifiedCoreExec` steps.
`CertifiedCoreExec art w c c'` bundles `CheckedElfExec`, the cursor runtime obligations, `StackSpAccAgreement`,
`CommitSlotsInAccMem` and the typed-step premises. It has no inhabitant, because no concrete `CheckedArtifact` or
replay certificate exists for any of the 12 ELFs (PROOFS.md G6, #169). The eight G6-cluster rows
(`TypedEntrypointDispatch.*`) are Lean `entrypoint`-level, not ELF-level. Only `core_entrypoint_protocol` follows
(above, via G1). The other seven stay WEAKER for the following reasons:

- `core_entrypoint_noninterference`: `FlatNonDelegatedPortfolioAt` is gone at head.
- `entry_opcode_iff`: `BinaryEntrypoint` routing is gone.
- The other five are forward existence (G3).

### PARTIAL rows whose cited replacement was deleted (#219 cut of `PromiseCoreFullFrame`): still WEAKER, notes rewritten

#### `TypedOracleFieldFrameFinal.dispatchFrame`

`core_dispatch_oracle_field_frame_21` now covers Liquidate (both modes) and CreateMarket, and every market of every
DEX. Two deltas remain:

- **(a)** a new premise, `w.Inv c`. Neither the old theorem nor the deleted `_20` had it.
- **(b)** the `op = UpdateOracle → UpdateOK` conjunct (oracle authority signed, newer slot) exists only on
  `serializeTx` (`AbstractSimpleSpecs.oracle_effect`, `updateOracle_summary`), not for a general `hCpi`.

#### `TypedBufferShortfallAccounting.nonbankrupt_ops_never_charge_buffer`

`core_dispatch_nonbankrupt_preserves_buffer_21` / `_cumBadDebtPaid_21` now cover mode-1 Liquidate, which was the
previously noted gap, and frame every initialised market. The user-level "non-bankrupt ops never charge the buffer"
is recovered. Four structural deltas remain:

- the run is dispatch-level instead of handler-level;
- `TxVaultScope` is required for all ops;
- the mode is stated as `ix[1] = 1`;
- the old theorem derived that the instruction's market slots `metas[1]` / `metas[6+i]` exist, but `MktKept` takes
  `c.accts k = some a ∧ IsMktAcct` as caller input.

#### A side regression (not a ledger row)

The deleted `core_dispatch_*_20` frames needed only `AgaveTxBounds`, `CpiPolicyAgave`, `pid ≠ Token-2022` and two
op-local side conditions. Their `_21` replacements additionally need `w.Inv c`, `Token2022NoOwnerEscalation`,
`ExtendedSignerOk` and `TxVaultScope`. The result is equal on reachable states but conditional on more for the 20
opcodes the `_20` versions already covered.

## (3) Slop: premise structures and conditional theorems with undischarged hypotheses

1. **`CompiledPercolator6Step.companion (rely : CoreRely …)`** (`Promise6ProgRg.lean:~315`) together with
   **`CoreStep.coreRebalance` / `vaultTradePnl`** (`PromiseCrossProgram6.lean`). The headline
   `percolator6_compiled_trace_safe` (`Promise6ProgCompiledRefinement.lean:179`) is advertised as "0 undischarged
   `RefinesStutterStep`", but it gets there in two ways:
   - it widens the abstract Core step to "any ledger-balanced rebalance";
   - it admits companion transactions only when they leave Core data untouched (`CoreRely` is never derived), so
     every companion step is a stutter.

   The `VaultStep.cancel` / `InsStep.cancel` / `depositBuffer` / `withdrawBuffer` constructors added to the model in
   this range are never targeted by any compiled step. The file is about 280 LOC and the model change about 45 LOC,
   all with no guarantee beyond G1.
2. **`coreOpContract`** (`Promise6ProgCompiledRefinement.lean:~37`). This is a single `OpContract` for all 21
   opcodes:
   - its `Spec` (`CoreOpSpec`) is the same for every `op` (StepFacts + slot + `MktInsStepLaw`);
   - `Foot` is "writable meta", and `frame` is the generic `commitTx_not_writable_eq` runtime frame;
   - `Enabled` is never used, because no `OpContractFwd` is instantiated.

   So the per-opcode `iff` contract and forward completeness that the #200 coverage plan asked for (G3) are not
   delivered by "OpContractAuto".
3. **`CertifiedCoreExec`** (`PromiseCertifiedForward.lean:300`) and `CertifiedCoreTrace`. These are premise
   bundles with no inhabitant (G6). Upstream acknowledges this in the docstring.
4. **`CompiledInsStep.core`** (`PromiseCoreMktInsLaw.lean`). Each Core step carries `inv : w.Inv c`. The
   share-conservation theorem never derives it along the trace, so a user must already know every intermediate DB
   satisfies `w.Inv`. That is true on reachable states by G1, but not stated or composed here.

None of these is a compiled-level *weakness* of an existing guarantee. They are new theorems whose stated scope is
narrower than their names and commit messages claim.

## Compiled/ELF-level weakness found (f8be70e)

No WEAKER verdict among the 13 rows. No previously OK row regressed. The 550 WEAKER rows are unchanged, apart from 2
restorations and 11 refreshed notes.

---

# Addendum: f8be70e → fc374b5 ("pin lean-svm 69cb22d, strip CPI-wall/stack boilerplate"), lean-svm 3a06576 → 69cb22d

```
LEDGER fc374b5: 28 same, 0 changed, 0 missing-unreviewed, 182 replaced-ok, 550 replaced-WEAKER   (pins refreshed at fc374b5)
```

This commit is proof-only: no program source changed. It touches six `Verify` files:
`PromiseCompanionFootprints`, `PromiseCoreMatcherFootprints`, `PromiseVaultWithdrawStack`,
`PromiseCoreKernelFootprints`, `PromiseCrossProgram6` and `Promise6ProgCompiledRefinement`. `PromiseMasterIndex` and
`TypedHygieneCheck` change only in docs. `Verify` is now 38,130 lines. None of the changed files is a ledger row
file, and the checker sees no ledger row change.

## lean-svm 3a06576 → 69cb22d (one commit, `69cb22d`)

Two files are new:

- `TxCpiFrameAuto.lean` (`ActPost`, `ActFrame`, `Rec`, …);
- `TxCpiWallAuto.lean` (`InWindow`, `cpi_wall`, `cpi_wall_direct`, `cpi_keeps_meta`, …).

`CpiChainStepAuto.lean` changes four theorems from private to public and adds `composeInvokeFrame`, which is the
existing proof factored out. `OpContractAuto.lean` changes only `composeLinkedStep`'s signature:

- it drops `installed : s.cpiHandler = handler` and the program-header premise;
- it adds `preFree : SwapCpiFree (pre …)`, `inLinked` and `target`;
- its conclusion gains `∃ u, Wire ∧ SignedCpiCallSpec ∧ cpiModeOf … = .committed`.

No Percolator file uses `composeLinkedStep`.

**No pre-existing lean-svm `def`/`structure` changed**, so no reviewed row reaches a changed lean-svm definition.

## What the "strip" actually did

1. **The CPI write wall moved verbatim.** `cpi_wall`, `cpi_wall_direct`, `cpi_keeps_meta`, `InWindow` and
   `direct_of_unlinked` were deleted from `PromiseCompanionFootprints` and now live in lean-svm `TxCpiWallAuto`.
   - The statements are identical, compared text-to-text.
   - `InWindow` has the identical body.
   - `committed_of_beq` is now private there.
2. **`Foot` (PromiseCompanionFootprints) → `ActFrame` (lean-svm).** The old `Foot W k m` was "∀ s r t, k ≤ sp →
   m s = ok r t → SymFrame W s t ∧ StackStep s t k". `ActFrame W k m` has the same shape, but its post
   `ActPost` = `SymFrame ∧ StackStep ∧ CfgEq`. That is **strictly stronger**: it adds handler, linked-callee and
   privilege tables unchanged.
   - Every `*_Foot` theorem now concludes `ActFrame` with the same `W` and `k`: `body`, `clearAll`, `clearOrderSlot`,
     `computeTrig`, `feed`, `fillBatch`, `imCap`, `initLoop`, `noDup`, `persist`, `rewards`, `scan`, `seed`,
     `sumCorr` and `tryFill`. STRONGER.
   - No theorem takes `ActFrame` as an external hypothesis, so no premise got harder to satisfy.
3. **`Uses` (PromiseVaultWithdrawStack).**
   - The old definition was its own `def`: room → run → `sp ≤ sp' + k ∧ sp' ≤ sp ∧ mem ≥ sp unchanged`.
   - It is now `abbrev Uses k m := ActFrame (fun _ => False) k m`. That is the same frame plus `CfgEq`, so the
     premise order (room before run) is immaterial and the result is STRONGER.
   - The only consumer of a `Uses` hypothesis is the internal `key` lemma inside `spotCheck_sp`, which is proved
     from `navUses` / `pairsUses`.
   - The public `navUses`, `spotCheck_sp` and `withdraw_room` are unchanged statement-for-statement.
4. **`Rec` moved to lean-svm** with the identical body. Only the `@[irreducible]` attribute is gone, which is not a
   semantic change.
5. **`PromiseCoreMatcherFootprints` and the kernel clock lemma.** In `PromiseCoreMatcherFootprints`, the
   `InfoAt.*` / `info_miss` / `active_miss` helpers were replaced by `inWindow_contra` / `callExternalSigned_stack`.
   `matcherCpi_single_stack` / `matcherCpi_three_stack` are statement-identical. In `PromiseCoreKernelFootprints`,
   `getClockSlot_foot` is statement-identical and re-proved through `ActFrame.clockWrap`.
6. **Model cleanup confirms slop item (3).1 above.** The dead `CoreStep.depositBuffer` / `withdrawBuffer`
   constructors added at f8be70e are removed again, so the model is stricter. `coreRebalance` / `vaultTradePnl`
   remain. `CoreOpSpec` now takes `CoreAdm w … → w.Inv c → …`, the same premises curried as one bundle, so it is
   equivalent. The G2 assessment above is unchanged: still 0 rows restored, and the companions are still admitted
   only under `CoreRely`.

**Verdict for fc374b5:** no premise was added to any surviving theorem, and no guarantee was removed. Every deleted
helper either moved verbatim to lean-svm or was subsumed by the stronger `ActFrame`. There is no ledger row change
and no new slop.
