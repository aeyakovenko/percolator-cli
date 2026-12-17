# Proof-ledger review: 1258d35 → 5da2c1f (#220 Stage 1B-1 "full MktBufStepLaw" + "close 1258d35 SLOP items"; no lean-svm bump)

Date: 2026-12-17. This review is read-only. Statements, contexts and definitions were read with `git show` / `git diff`
in the read-only tree `/home/ubuntu/build-tree/read-bec5e1c`. Nothing was rebuilt, so every verdict below comes from
reading the source.

```
before: LEDGER 5da2c1f: 28 same, 0 changed, 0 missing-unreviewed, 184 replaced-ok, 548 replaced-WEAKER
after:  LEDGER 5da2c1f: 28 same, 0 changed, 0 missing-unreviewed, 186 replaced-ok, 546 replaced-WEAKER   (pins refreshed at 5da2c1f)
```

**Result: 2 rows restored.**

- `compiled_core_liveOp_tracked_market_ins_buf_laws` is restored as STRONGER. The 5da2c1f `MktBufStepLaw` implies the
  1fe22d9 law.
- `compiled_sweep_resolved_fields` is restored as EQUIVALENT, through the new `sweep_dust_spec`.

Of the seven 1258d35 SLOP/WEAKER items, 1 is FIXED, 1 is PARTIAL and 5 are NOT fixed. The commit title's "close
1258d35d SLOP items" overclaims.

## Scope

- The range has 2 commits: **cb51910** (Token-2022 vault-CPI compression, −162 net) and **5da2c1f**.
- cb51910 has no REVIEW file of its own. The checker shows that no pinned row or replacement fingerprint moved across
  it: 0 changed, and 184 ok both before and after the range.
- `Verify` went from 38,879 lines to 38,717 (cb51910) to 39,194 (5da2c1f), all in 94 files. 5da2c1f alone is
  +924 / −447, net +477. The total is 806 lines under the 40K cap.
- The commit is proof-only, plus docs (AUDIT_CORE, INVARIANTS, PROOFS, README).
- No added line contains `sorry`, `axiom`, `admit`, `native_decide`, `implemented_by` or `unsafe`.

## 1. The 1258d35 SLOP/WEAKER items at 5da2c1f

| # | 1258d35 item | Verdict | Evidence |
|---|---|---|---|
| 1 | `MktBufStepLaw` redefined weaker under the old name | **FIXED** | `AbstractInsuranceSpecs.lean:994-1031`; see §2 |
| 2 | `buf_lp_share_conservation_unconditional_core`: per-step `w.Inv` and `noBadDebt` | **PARTIAL** | `PromiseCoreMktInsLaw.lean:344-436` |
| 3 | `vaultTradePnl` / `lowerVNav` refinement-only insertion; `vNav` / `iReserved` / `insFronted` untied; `iReserved` pinned to 0 | **NOT** | `Promise6ProgCompiledRefinement.lean:130` (`reservedZero`), `:134` (`lowerVNav`) unchanged; `PromiseCrossProgram6.lean:80` unchanged |
| 4 | `DexStep` `realizePnl` / `liqFee` amounts unconstrained | **NOT** | `AbstractKernelSpecsCtx.lean:328-` (`DexStep`) not touched by the diff; `realizePnl` at `:332` |
| 5 | Unguarded `d' = d` alternative in deposit/withdraw | **NOT** | `PromiseCoreWaveHandlersVault.lean:202`, `:204`; the file is not in the commit |
| 6 | `True` authority specs | **NOT** (one more added) | `PromiseCoreWaveHandlersSimple.lean:710` `SimpleAuth … \| _ => True` unchanged; the new `opAuth` adds `\| x => if isSimpleOp x then SimpleAuth … else True` (`Promise6ProgCompiledRefinement.lean:38`), which covers RefreshLeg, ClearDeadLeg, ResolveMarket and ClaimResolved (correctly permissionless, but enabling preconditions are still unstated) |
| 7 | `CoreRely` still a premise | **NOT** | `progAdm` (`Promise6ProgCompiledRefinement.lean:362-368`) still puts `CoreRely w c (executeChainTxnWithCpi …)` into the admissibility of the five companions; `Promise6ProgRg.lean:30`, `:298` say "ASSUMED"; PROOFS G2 still says "#220 Stage 2" |

The `CoreBodySpec` rewrite (`Promise6ProgCompiledRefinement.lean:40-44`) is a compression of the same content:
`if tokenOp then VaultOpSpec else opAuth ∧ DexsRel (if isSimpleOp then DexBucketsEq else DexBucketsRel (opDexOk ix o))`.
Every opcode gets the same relation as at 1258d35. It adds no strength and removes none.

### Item 2 in detail (PARTIAL)

- **Renamed honestly.** The theorem is now `buf_lp_share_conservation_noBadDebt_core` (`:429`), and PROOFS / README /
  the MasterIndex say "non-bad-debt".
- **New: `CompiledCoreBufStep` (`:344`) has no `inv` field.** `core_buf_trace_preserves` (`:358`) derives `w.Inv cN`
  along a multi-transaction Core segment from `w.Inv c0`, through `TypedChainStep.facts (core_wave_handlers w)`. That is
  real.
- **Still assumed:**
  - `CompiledBufStep.coreTrace` (`:381-388`) takes `hInv0 : w.Inv c0` **per segment**. Segments are not chained to the
    previous segment or to module steps, because the ledger state is a `BufLedger` tuple. One-step segments make it the
    old per-step premise again.
  - `S` is free per `coreTrace`.
  - `noBadDebt : cumBadDebtPaid m2 = cumBadDebtPaid m1` is still a constructor field (`:355`), so charging Core steps
    are excluded rather than handled.
  - `ModuleBufStep` still carries the `layout` / `contract` premises.
  - There is still no `BufferTrace` (cumIn/cumOut/cumCharged), no combined insurance+buffer snapshot log, and no
    `w.Inv cN` across the interleaved trace.
- So the 6 pool-NAV / buffer-trace rows stay WEAKER (their notes are refreshed).

## 2. Does the new `MktBufStepLaw` imply the old one? Yes, pointwise.

The 1fe22d9 law is at `TypedBufferNavAndBounty.lean:111`. The 5da2c1f law is at `AbstractInsuranceSpecs.lean:1012`.

| Clause | 1fe22d9 | 5da2c1f | New ⇒ old |
|---|---|---|---|
| Resolved is sticky | yes | identical | = |
| Resolution ⇒ `F2 = 0` (guarded) | yes | identical | = |
| Signed buffer withdraw | `auth ≠ 0 ∧ signs ∧ B2 ≤ B1 ∧ I2 = I1 ∧ F2 = F1` | same + `cum2 = cum1` | drop a conjunct |
| Top-up | `B1 ≤ B2 ∧ F2 ≤ F1 ∧ st2 = st1` | same + `cum2 = cum1` | drop a conjunct |
| Charge | `B2 ≤ B1 ∧ I1+F1 ≤ I2+F2 ∧ BufStatusMono` | same + `B2 < B1 → cum2 = cum1 + (B1 − B2)` | drop a conjunct |
| `BufResolvedSweep` | `(WD ∨ RES) ∧ st2 = RES ∧ F2 = 0 ∧ B2 ≤ B1 ∧ BufResolvedRouting` | `F2 = 0` now only under `(st1 ≠ RES ∨ F1 = 0)` | see below |

**Definitions are text-identical** to 1fe22d9:

- `BufStatusMono`;
- `bufPreSweep` (now `bufPreSweepM` on `Market.readBytes`, the same as `mktOf`);
- `BufResolvedRouting`, including the `totalPosPnl` monotonicity and the `M' = after` equation;
- `dustSweepSpec` and its three stages `stageResidual`, `stageOrphanIns` and `stageOrphanBuf`. These moved from
  `TypedDustRouting` to `AbstractKernelSpecsCtx.lean:388-429`.
- The byte accessors (`acctMktBuffer` etc.) agree with the record fields by `rfl`. The head itself uses this in
  `bufResolvedSweep_authed_buffer_ge`, `PromiseCoreMktInsLaw.lean:226-241`.

**The one weakened conjunct is recovered from the routing.** Case split on a new `BufResolvedSweep` step:

- **`st1 = WINDDOWN`:** the guard `st1 ≠ RES` holds, so `F2 = 0`. The old sweep branch holds.
- **`st1 = RESOLVED` and the pre-sweep `totalPosPnl = 0`:**
  - `mktOf m2 = (dustSweepSpec …).2`.
  - Every branch of `stageOrphanIns` sets `insFronted := 0`, and `stageOrphanBuf` does not touch it, so `F2 = 0`.
  - The old sweep branch holds.
- **`st1 = RESOLVED` and the pre-sweep `totalPosPnl ≠ 0`:**
  - `mktOf m2 = bufPreSweep = {m1 with totalPosPnl, realizedPool}`.
  - So `B2 = B1`, `F2 = F1` and `st2 = st1`. That is the old **top-up** branch.

The old law needed no `ResolvedFrontedZero` premise for this, and the implication does not use one either.

### Rows

| Row | Verdict | Replacement | Why |
|---|---|---|---|
| `TypedCorePoolNavComplete.compiled_core_liveOp_tracked_market_ins_buf_laws` | **RESTORED, STRONGER** | `PromiseCoreMktInsLaw.core_op_mktStepLaws` (`:144`) | See below. |
| `TypedCoreLiveOpsDischarge.compiled_core_liveOps_discharge_ins_buf_laws` | WEAKER, narrowed | — | See below. |
| `TypedResolveWinnerHaircut.compiled_sweep_resolved_fields` | **RESTORED, EQUIVALENT** | `PromiseCoreWaveHandlersTrade.sweep_dust_spec` (`:618`) + `PFrame.leg` | See below. |
| `TypedDustRouting.resolved_dust_routing_exhaustive` | WEAKER, narrowed | — | See below. |
| 6 pool-NAV / buffer-trace rows | WEAKER | — | Item 2 above. |

**`compiled_core_liveOp_tracked_market_ins_buf_laws` (restored, STRONGER).**

- `core_op_mktStepLaws` has the same binders: `w`, `AgaveTxBounds`, `w.Inv c`, `CpiPolicyAgave`,
  `Token2022NoOwnerEscalation`, `ExtendedSignerOk`, `w.VaultSeedScope o metas`, the `o.handler` run, and the pre/post
  lookups.
- It does not need `live1` / `live2` / `zero`.
- `MktInsStepLaw` is text-identical to 1fe22d9.
- `MktBufStepLaw` implies the old law (§2 above).
- `ResolvedFrontedZero m2` follows from `MktInsStepLaw` clause 2 plus `zero`.
- **Transitive-definition diff** (`proof_ledger` `explain_tdeps`, old row at 1fe22d9 vs `core_op_mktStepLaws` at
  5da2c1f):
  - Moved: only `MktBufStepLaw`, `BufResolvedSweep`, `BufResolvedRouting(M)`, `bufPreSweep(M)` and
    `acctMktCumBadDebtPaid`, plus defs that appear only through the section context.
  - Hash-identical: `TypedChainGlobalInvAt` (the body of `w.Inv`), `VaultSeedScope`, `isLiveMktAcct`, `MktInsStepLaw`
    and the `LiveOp` handlers.
  - So the shared premises have the same meaning.

**`compiled_core_liveOps_discharge_ins_buf_laws` (still WEAKER, narrowed).**

- The three law conjuncts are now implied, as in the row above.
- The fourth conjunct is `op ≠ withdrawInsurance → … CombinedInsStep ∧ ∃ a b, CombinedBufStep ∧ BufferTrace a b`.
  - Its insurance half exists at head (`CombinedInsStep.coreMktStep`).
  - Its buffer half does not. `CombinedBufStep`, `BufferTrace`, `CoreBufExecution` and `CoreBufLiveOpRecord` are
    absent at 5da2c1f.
- **Why the WithdrawInsurance precedent does not extend.** At 1fe22d9 (`TypedBufferNavAndBounty.lean:415-440`; proof
  at `TypedCoreLiveOpsDischarge.lean:2910-`) that half was built from per-op `CoreBufLiveOpRecord` exact-amount
  records and opcode classes:
  - `coreDeposit` / `coreWithdraw` with `net` equations;
  - `coreCharge` with `BufChargeOp`;
  - `coreKeep` with `BufKeepOp`;
  - `cumIn` / `cumOut` / `cumCharged` accounting.
- That is more than the inequality-shaped law. The precedent restored a Prop law by unfolding; this conjunct is an
  inductive trace whose constructors need facts the head does not state.
- **Of the two all-opcode rows the caller named, only one is restored.**

**`compiled_sweep_resolved_fields` (restored, EQUIVALENT).**

- The premises are the same: `PFrame`, resolved, `insFronted = 0`, and the run. `PFrame` is text-identical at the
  row's baseline 2a912a9 (`TypedKernelSpecs.lean:232`) and at head.
- `PFrame.leg (i := 0)` and `Ctx.init` give the `Frame` / `Ctx`.
- `sweep_dust_spec` gives `Market.read t m = if totalPosPnl = 0 then (dustSweepSpec …).2 else M`.
- No stage writes `resolvedNum`, `resolvedDen`, `totalPosPnl`, `status` or `marketId`, and `stageOrphanIns` zeroes
  `insFronted`.
- This is exactly the 2a912a9 proof, which went through `resolved_dust_routing_exhaustive .1.2`.

**`resolved_dust_routing_exhaustive` (still WEAKER, narrowed).**

- The market half is restored by `sweep_dust_spec`.
- The `Dex.read t d = (dustSweepSpec …).1` half and `DustRouting` are not stated at head. `sweep_keeps` gives only a
  `DexTrace` of `.sweep` steps.

**Also checked and still WEAKER:**

- `resolved_routing_counter_frame` and `dust_counter_frame`. They hold by unfolding the head definitions plus a case
  split on the stage `if`s, because no stage writes `cumBadDebtPaid`. No head theorem states them, so nothing can be
  pinned.
- The resolve / claim story rows of the S08 cluster. They need the genesis and trace-level debt / haircut results,
  which are untouched.

## 3. How the new strength is derived, and slop check of the +477 net LOC

**How the strength is derived** (compiled, not assumed):

- **`BufRel` gains two fields.** `mono : BufStatusMonoM ∨ (WD → RES)` is added. `res` is now
  `(st, B, cum kept ∧ F2 ≤ F1) ∨ BufResolvedSweepM` (`AbstractKernelSpecsCtx.lean:479-490`).
- **`MktRel` gains `mono`** (`AbstractKernelSpecs.lean:176`), threaded through `firewall_outcome`, `winner_norm_rel`
  and `settleAndRefreshLeg_core`. The latter proves the `ACTIVE → WINDDOWN` flip at `:1049`.
- **ResolveMarket.** `ResolveRel` (`PromiseCoreWaveHandlersSimple.lean:498`) is now `InsRel ∨ (BufResolvedSweepM ∧ …)`.
  `resolveMarket_both` proves it from the compiled run through `sweep_dust_spec`, `dustSweepSpec_props` and
  `dustSweepSpec_indep`. The `WINDDOWN` pre-status comes from `resolveMarket_effect` (`AbstractSimpleSpecs.lean:286`),
  whose existential gains this conjunct. That theorem is not a ledger replacement.
- **ClaimResolved.** `ClaimRel := InsRel ∧ (M' = M ∨ BufResolvedSweepM)`. `claimResolved_both`
  (`PromiseCoreWaveHandlersTrade.lean:681`) derives `bufPreSweepM M0 M' = Mk` from the compiled `claimed` / `pay`.
- **`DM.bufRel` is now guarded by `M.status ≠ RESOLVED`** (`PromiseCoreWaveHandlersTrade.lean:65`). Resolved-market
  steps get their buffer relation from `ResolveRel` / `ClaimRel` instead. `stepLaws_of_opRel`
  (`PromiseCoreMktInsLaw.lean:58`) consumes the per-op `opRel`.
- **Vault ops.** `bufLaw_withdraw` (`:102`) now proves `I` and `F` are kept, and `bufLaw_kept` (`:81`) keeps five
  fields, adding `insFronted`.

**`DM.bufRel` is now guarded by a pre-status ≠ RESOLVED.** For ops 10/11/12/13/23 the unguarded `BufRel` that
`HandlerBoth` needs is recovered from the compiled run, not assumed:

- refreshLeg: `live0` (`PromiseCoreWaveHandlersTrade.lean:398`, used at `:415`);
- clearDeadLeg: `:948` / `:964` / `:1001`;
- Trade: `tradeCore_live` / `tradeNettedCore_live` (`PromiseCoreWaveHandlersTradeCore.lean:582`, `:593`). Their only
  premises are the frame and the `tradeCore` / `tradeNettedCore` run, and they conclude
  `(Market.read s m).status ≠ STATUS_RESOLVED`;
- Liquidate: `PromiseCoreWaveHandlersLiq.lean:359`, `:416`;
- TradeWithMatcher: `hLive` (`PromiseCoreWaveHandlersTradeMatcher.lean:70`).

`DmpEntry.finish` takes `hLiveOrBuf : pre ≠ RESOLVED ∨ BufRel` and every caller supplies the left disjunct from these
facts.

**Theorem index** (`proof_ledger.py` index, 1258d35 vs 5da2c1f, public theorems):

- **12 new:**
  - `BufRel.transLive`, `BufStatusMonoM.trans`;
  - `buf_lp_share_conservation_noBadDebt_core`, `core_buf_trace_preserves`;
  - `nonVault_handlerBoth`, `ClaimRel.refl`;
  - `dustSweepSpec_{buf,indep,props}`, `sweep_dust_spec`;
  - `tradeCore_live`, `tradeNettedCore_live`.
- **5 removed:** `BufRel.transOf`, `DexTrace.eq_of_false`, `bufLaw_of_bufRel`,
  `buf_lp_share_conservation_unconditional_core` (renamed) and `TradeCore.mkt_ins`. None of them is a ledger
  replacement.
- **21 with a changed statement.** Three are cb51910 Token-2022 helpers (`tcs_def`, `write{Infos,Metas}List_bind4`).
  The rest are internal kernel and handler plumbing:
  - `MktRel.bufRel`: `hRes` becomes `hNs`;
  - `DM.ofRel`, `settle_dm`: `hRes` dropped or unused;
  - `commit_quad_tail` / `dmpStep` / `DmpEntry.finish`: new relation `R` with a reflexivity witness, plus `hLiveOrBuf`;
  - `matcherStep`: new `hBuf` per market;
  - `core_handler_kept`: `∀ o` becomes a binder.
  - `claimResolved_both` is strengthened (`InsRel` becomes `ClaimRel`), and `resolveMarket_effect` gains the
    `WINDDOWN` pre-status in its existential.
- Every added binder is discharged inside the handler proofs. The headlines `core_wave_handlers` (no hypothesis) and
  `core_op_mktStepLaws` / `core_dispatch_mktBufStepLaw` (unchanged binders) take no new premise.

**Slop check:**

- No new undischarged premise reaches a headline, and no model-only step was added.
- `opAuth` / `isSimpleOp` / `opRel` / `nonVault_handlerBoth` are dispatch tables that replace per-case code.

**Per-file `git diff --numstat` for 5da2c1f (+/−):**

| File | + | − |
|---|---:|---:|
| `PromiseCoreWaveHandlersTrade` (`sweep_dust_spec` + `dustSweepSpec` lemmas, `ClaimRel`, `claimResolved_both`) | 298 | 58 |
| `PromiseCoreMktInsLaw` | 152 | 130 |
| `AbstractKernelSpecsCtx` (stages / `dustSweepSpec` / `bufPreSweepM` / `BufResolvedSweepM` / `BufRel`) | 121 | 22 |
| `TradeCore` | 79 | 22 |
| `Liq` | 69 | 84 |
| `TradeMatcher` | 61 | 18 |
| `Promise6ProgCompiledRefinement` (compression) | 40 | 79 |
| `AbstractInsuranceSpecs` | 35 | 5 |
| `Simple` | 34 | 8 |
| `AbstractKernelSpecs` | 12 | 9 |
| `LiqFee` | 10 | 7 |
| `WaveHandlers` | 6 | 0 |
| `AbstractSimpleSpecs` | 4 | 2 |
| `MasterIndex` | 3 | 3 |

The dust-routing definitions restore content that 1fe22d9 had and ca1d7ab deleted. That is restoration, not bloat.

**Nit.** The `BufResolvedSweep` third conjunct was weakened relative to 1fe22d9 without need. The routing already
forces `F2 = 0` on every path where 1fe22d9 required it, so stating it unconditionally would match the old definition
verbatim.

## Verdict for 5da2c1f

- **Restored (2):** `compiled_core_liveOp_tracked_market_ins_buf_laws` (STRONGER) and `compiled_sweep_resolved_fields`
  (EQUIVALENT).
- **Narrowed, still WEAKER (2):** `compiled_core_liveOps_discharge_ins_buf_laws` (no `CombinedBufStep` / `BufferTrace`)
  and `resolved_dust_routing_exhaustive` (no Dex half).
- **6 pool-NAV notes refreshed:** `noBadDebt`, `hInv0` per segment, no `BufferTrace`.
- No reviewed row regressed and no premise was added to a pinned theorem.
- Counts: 186 ok / 546 WEAKER.
- **#220:** (a) PARTIAL, unchanged since 1258d35. Kernel amounts are still free, the unguarded `d' = d` is still
  there, and `vNav` / `iReserved` / `insFronted` are still untied. (b) NOT delivered (`CoreRely`). (c) PARTIAL, with no
  forward existence. Of the SLOP items, only the `MktBufStepLaw` one is closed.
