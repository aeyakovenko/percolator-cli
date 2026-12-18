# Proof-ledger review: 5da2c1f → b28fa8c (1671213 compression + #220 Stage 1B-2 "close Core refinement P0s"; no lean-svm bump)

Date: 2026-12-18. This review is read-only. Statements, contexts and definitions were read with `git show` / `git diff`
in the read-only tree `/home/ubuntu/build-tree/read-bec5e1c`. Nothing was rebuilt, so every verdict below comes from
reading the source.

```
before: LEDGER b28fa8c: 28 same, 0 changed, 1 missing-unreviewed, 185 replaced-ok, 546 replaced-WEAKER
after:  LEDGER b28fa8c: 28 same, 0 changed, 0 missing-unreviewed, 186 replaced-ok, 546 replaced-WEAKER   (pins refreshed at b28fa8c)
```

**Result: no row regressed and none was newly restored.**

- The one missing row is `compiled_core_liveOp_tracked_market_ins_buf_laws`, which was restored at 5da2c1f. Its
  replacement's fingerprint moved only because `MktBufStepLaw` got **stronger**. It is re-reviewed and still STRONGER.
- Of the seven #220 SLOP/WEAKER items:

  | Verdict | Count |
  |---|---|
  | FIXED | 3 (1 already closed at 5da2c1f, now strengthened further) |
  | PARTIAL | 2 |
  | NOT | 2 |

## Scope

- **1671213** (Incentives / VaultCpi compression, −121 net Verify LOC):
  - 3 new `Token2022TransferRun.{source,destination,frame}` exports.
  - 2 removed: `AbstractIncentivesSpecs.Kit.apply_added_receiptProgram` and `Kit.apply_guard`. Their content was folded
    into the kit's `post` (the callers now destructure `post geo`).
  - No statement changed.
  - The checker at 1671213: 28 / 0 / 0 / 186 / 546, so no pin moved.
- **b28fa8c** (+737 / −337, all files):
  - Verify only: +650 / −255, net **+395**.
  - `Verify` LOC: 39,194 at 5da2c1f, 39,073 at 1671213 and **39,468** at b28fa8c, all in 94 files. That leaves
    **532 lines** under the 40K cap.
- No added line contains `sorry`, `axiom`, `admit`, `native_decide`, `implemented_by` or `unsafe`.

### Theorem index (b28fa8c vs 1671213, public theorems)

- **11 new:**
  - `CoreOpStep.toStar`, `CoreDexStep.toStar`, `CoreOpTrace.toStar`, `ClaimResolvedCoreStep.toStar`;
  - `SweepStep.toCore`, `SweepTrace.toStar`;
  - `core_committed_opStep`, `core_compiled_refines_opStep`;
  - `refreshLeg_auth_spec`, `clearDeadLeg_auth_spec`, `claimResolved_dex_auth_spec`.
- **2 removed:** `dexStep_sim` and `dexTrace_sim`. Their private replacements are `dexStep_coreDexStep` and
  `dexTrace_opTrace`. Neither removed theorem is a ledger replacement.
- **1 changed statement:** `simple_auth_spec` gains `ho : isSimpleOp o ∨ o = .resolveMarket`. This is discharged at the
  call sites.
- **Unchanged statements:** `core_compiled_refines_star`, `core_committed_sim`, `percolator6_compiled_trace_safe` and
  `percolator6_multiProg_*`. Their meaning moves only through `Percolator6ChainRel`, which gains `vNavZero` (see item 3).

## 0. The missing row

| Row | Verdict | Replacement | Why |
|---|---|---|---|
| `TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws` | **STRONGER** (re-pinned) | `PromiseCoreMktInsLaw.core_op_mktStepLaws` (`@671288b5870a`) | The `core_op_mktStepLaws` statement and section context are unchanged. `explain_tdeps` 5da2c1f→b28fa8c shows exactly one moved reachable def: `MktBufStepLaw` (`3c3b6f446b0c → ad17064f9daa`). |

The `MktBufStepLaw` change (`AbstractInsuranceSpecs.lean:1027-1031`) touches only the charge disjunct:

```
5da2c1f: B2 ≤ B1 ∧ (B2 < B1 → cum2 = cum1 + (B1 − B2)) ∧ I1+F1 ≤ I2+F2 ∧ BufStatusMono
b28fa8c: B2 ≤ B1 ∧ st2 ≠ RESOLVED ∧ cum2 = cum1 + (B1 − B2) ∧ I1+F1 ≤ I2+F2 ∧ BufStatusMono
```

- One conjunct is added, one is made unconditional, and none is dropped.
- So the b28fa8c law implies the 5da2c1f law, which implies the 1fe22d9 law (REVIEW-5da2c1f.md §2).
- The proof in `stepLaws_of_opRel` (`PromiseCoreMktInsLaw.lean:58-74`) supplies the new conjunct from
  `h2 : (mktOf a').status ≠ STATUS_RESOLVED`. That is the negative arm of the `by_cases` on the post-status at `:61`,
  which is already the case in which the charge branch is chosen.
- No new premise.
- `core_dispatch_buf_drop_only_authed_or_badDebt` lost 8 lines of `B2 < B1` case-split, because the equation is now
  unconditional.

## 1. The 7 #220 SLOP/WEAKER items at b28fa8c

| # | Item (REVIEW-5da2c1f) | Verdict | Evidence |
|---|---|---|---|
| 1 | `MktBufStepLaw` redefined weaker | **FIXED** (still; strengthened again) | `AbstractInsuranceSpecs.lean:1012`, charge branch `:1027-1031`; see §0 |
| 2 | `buf_lp_share_conservation_*`: per-step `w.Inv` / `noBadDebt` | **PARTIAL** (unchanged) | `PromiseCoreMktInsLaw.lean:339-350`: `CompiledCoreBufStep` still has the `noBadDebt` field (`:349`). `:379`: `CompiledBufStep.coreTrace` still takes `hInv0 : w.Inv c0` per segment, with `S` free. No `CombinedBufStep` / `BufferTrace` / `CoreBufLiveOpRecord` anywhere (git grep: 0 hits). |
| 3 | `vaultTradePnl` / `lowerVNav` refinement-only insertion; `vNav` / `iReserved` / `insFronted` untied | **PARTIAL** | See below |
| 4 | `DexStep` `realizePnl` / `liqFee` amounts unconstrained | **NOT** | See below |
| 5 | Unguarded `d' = d` alternative in deposit/withdraw | **FIXED** | See below |
| 6 | `True` authority specs (incl. `opAuth` `else True`) | **FIXED** | See below |
| 7 | `CoreRely` premise | **NOT** | See below |

### Item 3 (PARTIAL): `lowerVNav` removed by pinning `vNav = 0`, not by tying it

What is fixed:

- `lowerVNav` is deleted.
- No `vaultTradePnl` step is inserted by the Core simulation any more. `dexStep_coreDexStep`
  (`Promise6ProgCompiledRefinement.lean:307`) maps every `DexStep` to exactly one `CoreDexStep` with `s.vNav` untouched.
- That was the "model steps added only to make refinement go through" P0, and it is gone.

The cost is that `vNav` is now pinned instead of tied:

- **The pin.** `DexMatch` (`:285-288`) and `Percolator6ChainRel` (`:289-299`) gain `vNavZero : s.vNav = 0`, next to
  `reservedZero : s.iReserved = 0` (`:298`).
  - Consequence: every `a + s.vNav ≤ s.userCash` guard in `CoreDexStep` (`:176-195`) and in the withdraw clause of
    `CoreOpStep` collapses to `a ≤ s.userCash`.
  - The abstract `CoreStep.vaultTradePnl` (`PromiseCrossProgram6.lean:80`) still exists, but no compiled step ever
    refines to it.
  - Companions stutter the abstract state (`noncore_compiled_refines_star`, `:531-545`, via `rely_preserves_rel`), so
    the PercolatorVault NAV is never modelled.
- **`insFronted` is still untied.** `CoreDexStep.frontAndSettle` / `settleLoser` / `badDebtCover` (`:180-189`) write
  `s.insFronted`, and `Percolator6ChainRel` has no `insFronted` field.
- **Applicability is narrower.** `percolator6_compiled_trace_safe` (`:547`), whose statement text is unchanged, now
  applies only to initial abstract states with `vNav = 0`.
- **Docs are honest.** PROOFS "Honest scope" says the relation pins `iReserved = 0` and `vNav = 0`, and that
  vault / insurance linking stays in Stage 2A/2B.

### Item 4 (NOT): kernel amounts are still free

- `DexStep` (`AbstractKernelSpecsCtx.lean:328`) is not in the diff.
- `CoreDexStep` (`:176`) mirrors it one-for-one with the same existential amounts.
- For Ops 10, 12, 13 and 23, `CoreOpStep` (`:205-232`) is `CoreOpTrace (opDexOk ix o)` (`:194`). That is a finite trace
  of any length, where each step's amount is any value meeting its bound, and it is never tied to the instruction or to
  the compiled settlement arithmetic.
- Only the step kinds are restricted, by `opDexOk` (`PromiseCoreWaveHandlers.lean:103`, unchanged).
- **One real narrowing, Op 17.** `ClaimResolvedDexRel` (`PromiseCoreWaveHandlersTrade.lean:241`) is proved from the run
  by `claimResolved_dex_auth_spec` (`:960`).
  - Before: `.pnl` with `fromIns > 0` (fronting) and any number of pnl steps.
  - Now: at most one residual-only `realizePnl pay 0`, then `.sweep` steps only.
  - `pay` is still existential, though; it is not the leg's computed payout.

### Item 5 (FIXED): the no-op branch is guarded and derived

- `depDex` / `wdrDex` (`PromiseCoreWaveHandlersVault.lean:204-208`) now read
  `(¬ isTrackedDex w ms ∧ d' = d) ∨ (isTrackedDex w ms ∧ … ∧ d' = u)`, with `isTrackedDex` at `:202`.
- So a tracked-DEX deposit or withdraw can no longer satisfy the spec as a no-op.
- The guard is derived from the compiled `DexMoved` via `trackedDex_iff` (`:249`, used in `dm_dep` / `dm_wdr_bucket`).
  It is not assumed.
- `CoreOpStep` carries it through `trackedOrStutter` (`Promise6ProgCompiledRefinement.lean:200`).

### Item 6 (FIXED): no `True` branch remains

- **`opAuth`** (`Promise6ProgCompiledRefinement.lean:38-57`) is now explicit for all 21 opcodes, with no catch-all:
  - the vault ops get signer / auth-key clauses;
  - Ops 10, 13 and 17 get `DmpAuth` with a status guard (`PromiseCoreWaveHandlersTrade.lean:236`);
  - Liquidate gets `DmpAuth ∧ (mode 1 → LiqMode1Auth)`.
- **`SimpleAuth`** (`PromiseCoreWaveHandlersSimple.lean:698-719`) adds clauses for createMarket, startWindDown and
  resolveMarket, and its catch-all is now `| _ => False`. `simple_auth_spec` is restricted to the simple ops plus
  resolveMarket, so that branch is unreachable.
- `TradeAuth`, `MatcherAuth` and `LiqMode1Auth` have no `True` branch.
- Every clause is discharged from the compiled run:
  - `refreshLeg_auth_spec` / `clearDeadLeg_auth_spec` / `claimResolved_dex_auth_spec`;
  - `liq_dmp_auth` (`:76`);
  - `simple_auth_spec`. The new createMarket / startWindDown / resolveMarket clauses are projections of
    `createMarket_effect` / `startWindDown_effect` / `resolveMarket_effect` (`AbstractSimpleSpecs.lean`, not in the
    diff).
- **Grep check:** `git grep -nE "=> True|:= True|else True"` at b28fa8c over `Percolator/Verify/Promise*.lean` finds
  only `TxPreserves … (fun _ => True)` companion footprints, the `witPolicy` fixture, a `TxExecution` frame and the LP
  exit game's `ready`. None is in an auth, `Enabled` or `Spec` position on the Core refinement path.
- **Residual (not a `True`):** the permissionless clauses state only what the handler checks before writing:
  - Ops 10 and 13: account typing plus `status ≠ RESOLVED`;
  - liquidate mode 0: no victim-unhealthy precondition;
  - createMarket: no signer, which matches `createMarket_effect` (it is permissionless).

### Item 7 (NOT): `CoreRely` is still a premise

- `progAdm` (`Promise6ProgCompiledRefinement.lean:568-574`) still puts `CoreRely w c (executeChainTxnWithCpi …)` into
  the admissibility of the five CPI companions.
- `CompiledPercolator6Step.companion` (`Promise6ProgRg.lean:317`) carries `rely`.
- `Promise6ProgRg.lean:30` still says "ASSUMED".
- The b28fa8c header (`:7`) and PROOFS G2 say "Stage 2 `CoreRely` removal remains open".

## 2. Restorability of WEAKER rows

**None restored.** The new unconditional content is:

- `core_compiled_refines_opStep` / `core_committed_opStep`: backward, Core-only, aggregate buckets plus `opAuth`;
- `refreshLeg_auth_spec` / `clearDeadLeg_auth_spec` / `claimResolved_dex_auth_spec`: account typing plus a status
  guard, and for Op 17 the `ClaimResolvedDexRel` shape;
- the `isTrackedDex`-guarded `VaultOpSpec`.

Why each group stays WEAKER:

- **S10 trace / genesis / owner-NI / multi-DEX** (e.g. `core_unconditional_flat_withdraw_from_genesis`,
  `core_dispatch_preserves_flat_nondelegated`). These need forward existence, per-portfolio fields or `CoreWorld`
  refinement. `CoreOpStep` is over the 6-bucket `W` only, and backward.
- **Cross-program / 6-program.** `percolator6_compiled_trace_safe` is still conditional on `CoreRely` for companion
  steps, and its relation now also pins `vNav = 0`.
- **The 6 pool-NAV / buffer-trace rows.** Item 2 is unchanged.
- **`compiled_core_liveOps_discharge_ins_buf_laws`.** There is still no `CombinedBufStep` / `BufferTrace` (0 git-grep
  hits).
- **`resolved_dust_routing_exhaustive`.** There is still no Dex half (`Dex.read t d = (dustSweepSpec …).1`) and no
  `DustRouting`. Op 17's `ClaimResolvedDexRel` is a bucket-shape relation, not the routing formula.
- **Op 10 / 13 / 17 rows that need exact amounts or legs.** These are `compiled_claimResolved_payout_effect`
  (`pay` = leg payout with `findLegIdx`), `handleClearDeadLeg_core_spec` (active non-flat leg plus `TxCert`) and the
  `op1x_*_constructive` / `*_exists` rows. `DmpAuth` gives only account typing plus status.
- **The strengthened charge branch (§0).** It adds no row:
  - `CompiledCoreBufStep` still excludes charging steps through `noBadDebt` (`PromiseCoreMktInsLaw.lean:349`).
  - The counter-frame rows (`compiled_refreshLeg_counter_frame`, `compiled_resolveMarket_counter_frame`,
    `CounterTrade.*`, `nonbankrupt_ops_never_charge_buffer`) need exact per-op frames (buffer and `cumBadDebtPaid`
    unchanged). A law disjunct that still admits the charge branch cannot give them.
  - Their recorded gaps are per-op frame / provenance gaps, not the conditional cum delta.

## 3. Slop check (+395 net Verify LOC, 532 lines of headroom left)

**Per-file `git show --numstat b28fa8c` (+ / −):**

| File | + | − |
|---|---:|---:|
| `Promise6ProgCompiledRefinement` | 383 | 160 |
| `PromiseCoreWaveHandlersTrade` | 170 | 38 |
| `Simple` | 44 | 12 |
| `Vault` | 33 | 19 |
| `MasterIndex` | 10 | 7 |
| `MktInsLaw` | 6 | 11 |
| `TradeMatcher` | 2 | 6 |
| `AbstractInsuranceSpecs` | 2 | 2 |

The strength is real and compiled:

- the per-opcode abstract step;
- the Op 17 narrowing;
- the tracked-DEX guard;
- explicit auth;
- the stronger charge law.

No new undischarged *binder* reaches a headline. There is one new **unpinned weakening**: `vNavZero`
(`Promise6ProgCompiledRefinement.lean:299`, in `DexMatch` at `:285`) strengthens the `Percolator6ChainRel` hypothesis
of these theorems, whose statement text is unchanged:

- `percolator6_compiled_trace_safe` (`:547`);
- `core_compiled_refines_star` (`:512`);
- `percolator6_multiProg_refines_star` / `_preserves_inv` (`:627`, `:635`).

Each now applies only to abstract states with `vNav = 0` (item 3). None of these theorems is a ledger replacement, so
the checker cannot flag it.

**Duplication worth flagging given the headroom:**

- `SweepStep` (`Promise6ProgCompiledRefinement.lean:162-173`) re-declares the five `CoreStep.sweep*` constructors
  verbatim, and needs `SweepStep.toCore` (`:234-239`) to map them back. About 20 lines. `CoreDexStep` (`:176-192`)
  likewise mirrors `DexStep` in `W` space.
- `mktKeyAuth` (`:33-36`) is a copy of the private `mktAuth` (`PromiseCoreWaveHandlersVault.lean:209`).
- `liq_dmp_auth` (`:76-91`) re-derives the `DmpInfo.auth` pattern (`PromiseCoreWaveHandlersTrade.lean:272-283`) for
  Liquidate.
- `core_committed_opStep` (`:390-475`) has seven near-identical vault cases of 4 lines each (deposit / withdraw ×
  coll / ins / buf, plus claimReward), each rebuilding a `DexMatch` tuple by hand. A single `bucket` lemma would halve
  this block.
- `refreshLeg_both_and_auth`, `clearDeadLeg_both_and_auth` and `claimResolved_both_and_dex` follow a split-and-project
  pattern: a private `*_and_*` theorem, then two one-line public projections each.

None of these is a correctness problem. Together they are roughly 80–100 lines that could be recovered before the next
stage, which needs headroom for Stage 2 (`CoreRely`).

## Verdict for b28fa8c

- **Missing row:** STRONGER, re-pinned. The b28fa8c `MktBufStepLaw` implies the 5da2c1f law.
- **Counts:** 186 ok / 546 WEAKER (unchanged from 5da2c1f). No row regressed and no premise was added to a pinned
  theorem.
- **#220 items:**
  - FIXED: 1, 5, 6.
  - PARTIAL: 2 (unchanged) and 3 (`lowerVNav` gone, but `vNav` is now pinned to 0 like `iReserved`, and `insFronted` is
    untied).
  - NOT: 4 (amounts free; only Op 17's shape is narrowed) and 7 (`CoreRely`).
- **Commit title vs content:** "close Core refinement P0s" is accurate for the refinement-only insertion, auth and the
  tracked-DEX no-op. It is not accurate for the kernel amounts or for state linking.
- **Doc overclaim:** PROOFS calls `CoreBodySpec` an "Exact per-opcode post-state relation" and `CoreOpStep`
  transitions "exact". For Ops 10, 12, 13 and 23, the amounts inside `CoreOpTrace` are free (item 4).
