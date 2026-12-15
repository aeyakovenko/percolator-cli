# Proof-ledger review: percolator-lean 1fe22d9 → 0babd6a (#171 strangler-fig swaps)

Date 2026-12-15. Read-only (`git show` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c`).
Statements were **read, not rebuilt**: no `lake build` was run for this review.

Upstream head reviewed: **0babd6a** (Swap #6, 2026-12-15 02:05Z). That is 42 commits after 1fe22d9 and includes bbefb1e and 0babd6a, which landed during the review.

Program source is unchanged: `git diff 1fe22d9 0babd6a -- Percolator ':!Percolator/Verify'` is empty, and the lean-svm pin is unchanged. Every loss below is therefore a loss of a proof, not a program change.

## Summary

```
LEDGER 0babd6a: 520 same, 0 changed, 0 missing-unreviewed, 209 replaced-ok, 31 replaced-WEAKER
```

The 31 replaced-WEAKER rows are 12 WEAKER and 19 LOST. The checker exits 1 on purpose: they stay red until upstream restores them.

- **Ledger.** 760 entries:
  - (a) 473 headline rows of `lean-devnet/gate-1fe22d9/NO-REGRESSION.md`;
  - (b) 36 closing-commit headline rows of #162/#163/#166/#167/#168;
  - (c) 251 public theorems gone since 1fe22d9, either from deleted or trimmed compiled-level `Typed*` files (all of them) or from `Pure*` files (only those with a user-flow name or used by an (a)/(b) file). The other 136 `Pure*` theorems are listed in `ledger-excluded.tsv`.
- **Deleted files since 1fe22d9:**

  | file | commit |
  |---|---|
  | PureChainInvariants | ef580aa |
  | PureLiquidateAndWindDown | ef580aa |
  | TypedAuditIndex | ef580aa |
  | PureKernels | 4f0055c |
  | AbstractRelyDemo | 4f0055c (created after 1fe22d9) |
  | TypedTokenOwnerPin | b038316 |
  | TypedBufferShortfallAccounting | b1cd24e |
  | TypedCompanionStrengthened | bbefb1e |
  | TypedToken2022Chain | 0babd6a |

  PureTradeCore was trimmed (4f0055c).
- **Every (a) and (b) row outside those files is SAME at 0babd6a.** "SAME" here means the statement text and every definition reachable from it, transitively, are unchanged; definitions that only moved to a new namespace still count as SAME. There are two exceptions, both reviewed:
  - the #163 rows, which dcd6e13 made STRONGER;
  - rows whose only change is a reachable definition (`sumBy` moved, `VaultLpStep` opcode-3 premise, a new `CompiledInsBufQueueStep` constructor, the `QR.badDebt` field). These are EQUIVALENT or STRONGER.
- **`TypedAuditIndex`** contained no theorems of its own, only 209 `audit_alias` wrappers. Their targets at 0babd6a:
  - 159 resolve to identical statements;
  - 8 are `story_theorem` macro declarations (`story_gov_*`, `story_incentives_*`, `gov_51pct_*`), present at both revisions;
  - 1 is ambiguous (`c_max`);
  - 41 point at deleted `Pure*` lemmas.
- **Hygiene.** Under `Abstract*`, `TypedLiqId` and `TypedCoreLiveOpsDischarge` there is no `sorry`, `admit` or `native_decide`. There is no `axiom` anywhere in `Percolator/`. Every `Percolator/Verify` file was reachable from `Percolator.lean` at bbefb1e (1,396 of 1,396), and 0babd6a adds the two new `AbstractToken2022*` files to `Percolator.lean`. `AbstractToken2022*` also contains no `sorry`, `admit` or `native_decide`.
- **Calibration.** `AbsRel progId c (abstractOf progId c)` holds for every `AccountDb` (`AbstractWorld.absRel_abstractOf`, AbstractWorld.lean:127). An `AbsRel` premise therefore never counts against a replacement. Replacements were judged on their other premises and on their conclusions.

### Compiled-level losses (draft issues below)

| | user flow | lost at the compiled level | introduced by |
|---|---|---|---|
| A | a bankrupt position is liquidated (Op 12 mode 0) or its dead leg is cleared (Op 13) | the buffer charge equals `min(genuine shortfall of that position, buffer)`, per transaction and along a trace (provenance) | b1cd24e |
| B | a keeper or vault liquidates by takeover (Op 12 mode 1) | the takeover never charges the buffer or `cumBadDebtPaid` | b1cd24e |
| C | users deposit, withdraw, trade, LP and are liquidated on a Token-2022 collateral market | the multi-transaction custody invariant (`TypedToken2022GlobalInvAt ∧ Frozen`) across every Core op | 0babd6a |

### Related upstream issues filed during this review (#175, #176, #177)

These were read as data and are not duplicated here.

- **#175**: Layer-2 `TierAInv.singleDex` and `CompiledCore14Step.admin` are voided by one permissionless `InitDex`.
  - This also limits `compiled_core21_buffer_shortfall_trace_conservation`, the nearest replacement in A.
  - It notes that a Token-2022 DEX fails `TierAInv.dexBacked` under the classic `AbsRel`.
  - Draft C is narrower and was not covered when #175 was filed at bbefb1e: 0babd6a deleted the compiled Token-2022 trace, and its replacement `CompiledToken2022Step` omits every value-moving op.
- **#176**: the 6-program RG trace omits the money-moving companion handlers.
  - No ledger row depends on it. The compiled LP and vault exit theorems in the ledger (#148/#152/#163/#167 rows) are SAME at 0babd6a.
- **#177**: the Layer-2 Op 10/11/12/13/23 steps leave portfolio capital unconstrained.
  - It covers the portfolio-credit side of the same `LiquidateStep` / `.clearDeadLeg` relations.
  - Draft A covers the market-side `∃ sf` buffer charge and its per-transaction provenance. #177 explicitly notes that b1cd24e "threaded buffer/cumBadDebtPaid, not portfolio credit", so A is not a duplicate.
- Draft B is covered by none of them.

### Already filed or not drafted

- bd627d7 (#168 P0) restricted the 3-transaction deferred-fronting chain to `takerIsLong = 1`. That chain is the (b) baseline for #168, so the narrowing does not appear in the ledger diff. It is already filed as **#172**; #173 and #174 are open, related gaps. No new draft.
- `Pure*` removals are model-level and were never ELF guarantees. The ledger marks them **MODEL-DROPPED** (counted as replaced-ok) and they are listed at the end. The three headline `Pure*` rows are `liq_struct`, `pureOp23MatcherBatch_preserves_all_invariants` and `pureTradeCore_hand_im`. PROOFS.md now points to `AbstractCore21TierA.compiled_core21_trace_tierA` as their compiled counterpart.
- The per-handler Token-2022 exact-amount theorems were not touched. These are `TypedToken2022Ops.handle{Deposit,Withdraw}{Collateral,Insurance,Buffer}_token2022_exact`, `handleClaimReward_token2022_exact` and `handleLiquidate_token2022_fee_exact` (TypedToken2022Ops.lean:595–1134). `git diff 1fe22d9 0babd6a` on TypedToken2022Ops and TypedToken2022Guard is empty, so the single-transaction exact amounts and the no-owner-escalation guard survive. Issue C concerns only the trace-level invariant.

## Evidence for the losses

### A/B: `TypedBufferShortfallAccounting` → `AbstractBufferShortfall{,Kernels}` (b1cd24e)

**Baseline (1fe22d9, TypedBufferShortfallAccounting.lean):**

- `CounterLiquidation.compiled_liquidation_charge_effect` (:1950) takes a successful `handleLiquidate` on `serializeTxWithCpi c metas sg ix`. It concludes that the committed market (`commitTx`, key `b.key 1`) has `ChargeEffect (mktOf m1) (mktOf m2) sf`, that `TransactionSettlementOrigin b (mktOf m1) sf` holds, and that `(liquidationInputMode … = some 1 → sf = 0)`.
- `TransactionSettlementOrigin` (:381) binds `sf` to this transaction's own `settleAndRefreshLeg` call: the victim's leg `i` found by `findLegLoop` and `SettlementExact M H L sf`, where `sf = genuineShortfall(settlementLoss M L, posPnl, capital, lockedMm)`.
- `compiled_clearDeadLeg_charge_effect` (:1766) proves the same for `handleClearDeadLeg`.
- `compiled_takeover_counter_frame` (:2092) proves that mode 1 leaves both buffer and `cumBadDebtPaid` unchanged at commitTx.
- `nonbankrupt_ops_never_charge_buffer` (:2133) proves the same frame for refresh, trade, every op23 batch market and mode-1 liquidate, with no extra premise.
- `buffer_shortfall_trace_conservation` (:2386) is built over `CompiledBufferTrace`, a trace made only of actual compiled handler runs. Its conclusion includes provenance: `∀ e ∈ events, ∃ step, e = step.event ∧ StepExtractedEvent step e`. Each event's `shortfall` is the `TransactionSettlementOrigin` amount of that step, and every non-bankrupt step records 0.

**At 0babd6a:**

- `AbstractCoreLiqBridge.liq_commit_effect` (:43) and `AbstractCoreOp13.clearDeadLeg_commit_effect` (:278) end with `∃ sf : UInt64, m'.buffer = m.buffer - minU sf m.buffer ∧ m'.cumBadDebtPaid = m.cumBadDebtPaid + minU sf m.buffer` (AbstractCoreLiqBridge.lean:73, AbstractCoreOp13.lean:296).
  - `sf` is unconstrained: there is no `SettlementExact` or `TransactionSettlementOrigin` conjunct and no mode distinction.
  - The abstract steps say the same thing: `LiquidateStep` (AbstractCoreTradeOps.lean:83) and `.clearDeadLeg` (AbstractCoreMaintOps.lean:56).
  - `SettlementExact`, `settlementLoss`, `genuineShortfall` and `TransactionSettlementOrigin` appear in no theorem outside `AbstractBufferShortfallKernels.lean`. The kernel theorem `compiled_settle_charge_effect` survives unchanged (AbstractBufferShortfallKernels.lean:134), but nothing lifts it to a serialized transaction any more.
- `AbstractBufferShortfall.compiled_core21_buffer_shortfall_trace_conservation` (:265) is MIXED:
  - coverage went up, to any of the 21 Core opcodes;
  - `events` is existentially quantified, and each event is built as `⟨sf.toNat, m₂.buffer.toNat⟩` from the free `sf` of `abstractCore21Step_badDebt`. The `¬IsBankruptcyStep → sf = 0` half is discarded (`obtain ⟨sf, -, hc⟩`).
  - As a result `sumGenuineShortfalls` and `sumUncovered` are unconstrained. Only the `cumBadDebtPaid` correspondence carries information.
- `compiled_core21_nonbankrupt_ops_never_charge_buffer` (:253) adds `hNB : ∀ w', AbsRel progId c' w' → ¬ IsBankruptcyStep w w'`.
  - `IsBankruptcyStep` (AbstractBufferShortfall.lean:101) means "(w, w') is consistent with *some* Op 13 or Op 12 step". It is used nowhere else, and no theorem discharges it.
  - For a takeover liquidation it is false by construction. For trades that touch at most one market and two portfolios with fee 0, it is not obviously dischargeable.
  - The conclusion also dropped the `buffer` equality.
- Scenario-scoped survivors are unchanged and still pin the exact market post-state under their own preconditions:
  - `TypedLiquidationExists.liquidate_mode0_constructive` (`Mode0Post`, with `Mode0Data` requiring `posPnl = 0 ∧ capital = 0`);
  - `TypedLiqMultiLegExists.multiLeg_mode0_constructive` (`lossMkt`: `buffer - c`, `cumBadDebtPaid + c`);
  - `TypedWindDownLosingLeg.op13_clearDeadLeg_losing_constructive` (`losingClearedM` = `waterfallM … bufChargeOf`, wind-down only).

  These are existence results for prepared states. They do not say that *every* successful run charges exactly the victim's shortfall.
- Shape-only survivors:
  - `TypedCoreLiveOpsDischarge.compiled_liquidate_ins_buf_laws` gives `BufChargeShape`: some `chg` with `buffer' + chg = buffer`, with `chg` unconstrained.
  - The `TypedResolveDebtT2*` liquidation lemmas preserve the aggregate `mc = insurance + buffer + rewardAccrued` debt invariant.
- Partial survivals:
  - The refresh, trade and op23 frames survive at commitTx (`refresh_commit_effect`, `trade_commit_effect`, `matcher_commit_effect`): EQUIVALENT.
  - The mode-1 frame survives only at memory level (`TypedLiqId.mode1_badDebt`, TypedLiqId.lean:257, a phase lemma). `CounterLiquidation.mode1_effect` lost its bad-debt conjunct when `FinancialEffect` was trimmed.
  - `TypedLiqMode1Headline.handleLiquidate_mode1_exact` is SAME but says nothing about the buffer.

### C: `TypedToken2022Chain` → `AbstractToken2022Chain` (0babd6a)

**Baseline (1fe22d9, TypedToken2022Chain.lean):**

- `token2022_trace_preserves_globalInv` (:2161) works over `Token2022ScopedTrace`. Its step relation `Token2022ScopedStep` (:2031) has these constructors:
  - `live`: any `LiveOp` under `Token2022CoreScope`, with `Core.dispatch` and the handler run;
  - `core`: 11 lifecycle, refresh and clear ops;
  - `trading`: Op 11 and Op 23;
  - `transfer`: Op 6/7/8/9/24/25/21;
  - `external` (the Token-2022 program itself), `foreign`, `tick` and `revert`.
- It concludes `TypedToken2022GlobalInvAt` (TypedChainComposition.lean:906): the vault is the Token-2022 collateral account of the mint, owner-pinned with no delegate, `vaultBalance ≤ splAmount`, `DexBucketsConserved`, every market satisfies `MktGlobalInv`, and every portfolio satisfies `PflMmExact`. It also concludes `w.Frozen c0 cN`.
- `token2022_core_preserves_globalInv` (:2004) states the single-step version for every `LiveOp`.

**At 0babd6a (AbstractToken2022Chain.lean):**

- `compiled_token2022_trace_tierA` (:290) and `compiled_token2022_step_tierA` (:239) work over `CompiledToken2022Step` (:163). Its constructors are only `external`, `foreign`, `tick`, `revert` and `corePfl`, where `corePfl` requires `o = .initPortfolio ∨ o = .setPortfolioMatcher`.
- Not covered by any Token-2022 trace theorem any more: deposit and withdraw collateral, insurance and buffer deposit/withdraw, claim reward, trade, op23, liquidate, refresh, clear dead leg, resolve, claim resolved, start wind-down and the admin lifecycle ops.
- The conclusion is `Token2022TierAInv`: Tier-A plus vault custody. It drops `PflMmExact` and `Frozen`.
- The comment "covering ALL 21 Core opcodes" is true only of the abstract `AbstractToken2022Step.core`. The compiled-to-abstract bridge for Token-2022 accounts exists only for `corePfl`.
- `AbstractCore21TierA` does not fill the gap: `AbsRel` / `abstractOf` count only classic SPL accounts (`owner == splTokenProgId`, state 1) in `splBalances`.

## Verdict rule

- **EQUIVALENT** or **STRONGER**: the surviving compiled theorem's conclusion contains the old fact after unfolding definitions, or after a case split on that conclusion's own disjunction or inductive constructor. A pure-arithmetic step is also allowed.
  - Examples: the Op 24/25 counter frames come from `AbstractPoolStep` cases, and the Op 16 frame comes from `ResolveStep`.
- **LOST** or **WEAKER**: recovering the old fact needs new compiled-level composition across handler phases, or between kernel lemmas and `commitTx`, even if every ingredient survives.
  - Example: the takeover frame from `TypedLiqId.mode1_badDebt` + `nonbankrupt_settle_never_charges_buffer` + a handler prefix lemma.
- **Search for surviving facts.** For A and B, I searched every theorem at 0babd6a over `handleLiquidate` / `handleClearDeadLeg` whose statement, or any transitively reachable definition, mentions `buffer`, `cumBadDebtPaid`, `waterfallM`, `bufChargeOf` or `ChargeEffect`.
  - Partial survivors are named in the drafts.
  - None is a universally quantified, per-run exact-charge-with-origin theorem, and none is a commitTx-level mode-1 zero-charge theorem.

## Full table of non-SAME entries

Verdicts:

- **LOST**: no compiled-level counterpart.
- **WEAKER**: the nearest compiled counterpart has a weaker conclusion, a narrower scope or an extra premise.
- **STRONGER** or **EQUIVALENT**: still proven at the compiled level, at least as strongly.
- **SUBSUMED-HELPER**: a helper whose content lives in a named surviving theorem.
- **MODEL-DROPPED**: a pure-model lemma that was never an ELF guarantee.

Every row is also in `replacements.tsv`, with the replacement's fingerprint pinned.

| # | ledger entry (cat) | baseline file:line | verdict | replacement @ 0babd6a file:line | evidence |
|---|---|---|---|---|---|
| 1 | `TypedBufferShortfallAccounting.CompiledBufferStep.event_spec` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:2350 | **LOST** | `AbstractBufferShortfall.compiled_core21_buffer_shortfall_trace_conservation` AbstractBufferShortfall.lean:265 | as extract. draft issue A (REVIEW): per-transaction bankruptcy charge provenance |
| 2 | `TypedBufferShortfallAccounting.CompiledBufferStep.extract` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:2303 | **LOST** | `AbstractBufferShortfall.compiled_core21_buffer_shortfall_trace_conservation` AbstractBufferShortfall.lean:265 | per-step event extraction from the actual compiled run (StepOriginSpec) has no counterpart; new trace events are existential. draft issue A (REVIEW): per-transaction bankruptcy charge provenance |
| 3 | `TypedBufferShortfallAccounting.CompiledBufferTrace.provenance` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:2371 | **LOST** | `AbstractBufferShortfall.compiled_core21_buffer_shortfall_trace_conservation` AbstractBufferShortfall.lean:265 | no `∀ e ∈ events, e = step.event ∧ StepExtractedEvent step e`; in the new theorem `events` is ∃-chosen and each e.shortfall is the free sf of the abstract step, so sumGenuineShortfalls/sumUncovered are unconstrained. draft issue A (REVIEW): per-transaction bankruptcy charge provenance |
| 4 | `TypedBufferShortfallAccounting.clearDeadLeg_charge_effect` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:1715 | **LOST** | `AbstractCoreOp13.clearDeadLeg_commit_effect` AbstractCoreOp13.lean:278 | pre-commit form of the above (DMPCtx market read + TransactionSettlementOrigin); no handler-level origin theorem at head. draft issue A (REVIEW): per-transaction bankruptcy charge provenance |
| 5 | `TypedBufferShortfallAccounting.compiled_takeover_counter_frame` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:2092 | **LOST** | - | Op12 with liquidationInputMode = 1 keeps buffer and cumBadDebtPaid at commitTx: no compiled statement at head (TypedLiqId.mode1_badDebt is a memory-level phase lemma; liq_commit_effect allows any sf). draft issue B (REVIEW): Op12 mode-1 takeover zero-charge |
| 6 | `TypedBufferShortfallAccounting.transaction_settlement_origin` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:399 | **LOST** | - | TransactionSettlementOrigin/SettlementExact are referenced by no theorem outside AbstractBufferShortfallKernels at head; the kernel fact compiled_settle_charge_effect survives but is never lifted to a serialized transaction. draft issue A (REVIEW): per-transaction bankruptcy charge provenance |
| 7 | `TypedToken2022Chain.DmpLift.core` (c) | 1fe22d9:TypedToken2022Chain.lean:1223 | **LOST** | - | per-op Token-2022 invariant lift used by token2022_core_preserves_globalInv; no counterpart. draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 8 | `TypedToken2022Chain.LiquidationLift.core` (c) | 1fe22d9:TypedToken2022Chain.lean:1952 | **LOST** | - | per-op Token-2022 invariant lift used by token2022_core_preserves_globalInv; no counterpart. draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 9 | `TypedToken2022Chain.RecordLift.closeAccount_default` (c) | 1fe22d9:TypedToken2022Chain.lean:612 | **LOST** | - | per-op Token-2022 invariant lift used by token2022_core_preserves_globalInv; no counterpart. draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 10 | `TypedToken2022Chain.RecordLift.createMarket_default` (c) | 1fe22d9:TypedToken2022Chain.lean:686 | **LOST** | - | per-op Token-2022 invariant lift used by token2022_core_preserves_globalInv; no counterpart. draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 11 | `TypedToken2022Chain.RecordLift.initDex_token2022` (c) | 1fe22d9:TypedToken2022Chain.lean:766 | **LOST** | - | per-op Token-2022 invariant lift used by token2022_core_preserves_globalInv; no counterpart. draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 12 | `TypedToken2022Chain.RecordLift.lifecycle` (c) | 1fe22d9:TypedToken2022Chain.lean:784 | **LOST** | - | per-op Token-2022 invariant lift used by token2022_core_preserves_globalInv; no counterpart. draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 13 | `TypedToken2022Chain.RecordLift.resolveMarket_default` (c) | 1fe22d9:TypedToken2022Chain.lean:665 | **LOST** | - | per-op Token-2022 invariant lift used by token2022_core_preserves_globalInv; no counterpart. draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 14 | `TypedToken2022Chain.RecordLift.trade` (c) | 1fe22d9:TypedToken2022Chain.lean:1471 | **LOST** | - | per-op Token-2022 invariant lift used by token2022_core_preserves_globalInv; no counterpart. draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 15 | `TypedToken2022Chain.RecordLift.tradeWithMatcher` (c) | 1fe22d9:TypedToken2022Chain.lean:1491 | **LOST** | - | per-op Token-2022 invariant lift used by token2022_core_preserves_globalInv; no counterpart. draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 16 | `TypedToken2022Chain.RecordLift.updateOracle_default` (c) | 1fe22d9:TypedToken2022Chain.lean:539 | **LOST** | - | per-op Token-2022 invariant lift used by token2022_core_preserves_globalInv; no counterpart. draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 17 | `TypedToken2022Chain.RecordLift.vault` (c) | 1fe22d9:TypedToken2022Chain.lean:980 | **LOST** | - | per-op Token-2022 invariant lift used by token2022_core_preserves_globalInv; no counterpart. draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 18 | `TypedToken2022Chain.token2022_core_preserves_globalInv` (c) | 1fe22d9:TypedToken2022Chain.lean:2004 | **LOST** | - | every LiveOp handler on a Token-2022 market preserves TypedToken2022GlobalInvAt ∧ Frozen at commitTx: no counterpart. draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 19 | `TypedToken2022Chain.token2022_startWindDown_preserves_globalInv` (c) | 1fe22d9:TypedToken2022Chain.lean:303 | **LOST** | - | per-op Token-2022 invariant lift used by token2022_core_preserves_globalInv; no counterpart. draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 20 | `TypedBufferShortfallAccounting.CounterLiquidation.compiled_liquidation_charge_effect` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:1950 | **WEAKER** | `AbstractCoreLiqBridge.liq_commit_effect` AbstractCoreLiqBridge.lean:43 | handler->commitTx charge survives only as `∃ sf, buffer' = buffer - minU sf buffer ∧ cum' = cum + minU sf buffer`; sf no longer = SettlementExact (genuineShortfall of the victim leg via TransactionSettlementOrigin) and the `mode = 1 -> sf = 0` conjunct is gone. draft issue A (REVIEW): per-transaction bankruptcy charge provenance |
| 21 | `TypedBufferShortfallAccounting.buffer_shortfall_trace_conservation` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:2386 | **WEAKER** | `AbstractBufferShortfall.compiled_core21_buffer_shortfall_trace_conservation` AbstractBufferShortfall.lean:265 | MIXED: coverage up (any of 21 Core opcodes, not 6 step kinds) but the provenance conjunct is dropped and events/shortfalls are existential, so the waterfall identity only constrains cumBadDebtPaid. draft issue A (REVIEW): per-transaction bankruptcy charge provenance |
| 22 | `TypedBufferShortfallAccounting.compiled_clearDeadLeg_charge_effect` (a) | 1fe22d9:TypedBufferShortfallAccounting.lean:1766 | **WEAKER** | `AbstractCoreOp13.clearDeadLeg_commit_effect` AbstractCoreOp13.lean:278 | same as liquidation: Op13 commit effect has `∃ sf` unconstrained; TransactionSettlementOrigin/SettlementExact link lost. draft issue A (REVIEW): per-transaction bankruptcy charge provenance |
| 23 | `TypedBufferShortfallAccounting.nonbankrupt_ops_never_charge_buffer` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:2133 | **WEAKER** | `AbstractBufferShortfall.compiled_core21_nonbankrupt_ops_never_charge_buffer` AbstractBufferShortfall.lean:253<br>`AbstractCoreOp10Op11.refresh_commit_effect` AbstractCoreOp10Op11.lean:30<br>`AbstractCoreOp10Op11.trade_commit_effect` AbstractCoreOp10Op11.lean:172<br>`AbstractCoreOp23.matcher_commit_effect` AbstractCoreOp23.lean:32 | refresh/trade/op23 branches: EQUIVALENT via *_commit_effect (buffer and cumBadDebtPaid fixed). liquidate-mode-1 branch: LOST. The generic compiled_core21_nonbankrupt_ops_never_charge_buffer needs `hNB : ∀ w', AbsRel c' w' -> ¬ IsBankruptcyStep w w'`, which no theorem discharges and which is false for a takeover liquidation; it also drops the buffer conjunct. draft issue B (REVIEW): Op12 mode-1 takeover zero-charge |
| 24 | `TypedToken2022Chain.NonVacuity.test92_genesis_thaw_core_witness` (c) | 1fe22d9:TypedToken2022Chain.lean:2580 | **WEAKER** | `AbstractToken2022Witness.test92_genesis_thaw_core_witness` AbstractToken2022Witness.lean:268 | witness now ends in Token2022TierAInv instead of TypedToken2022GlobalInvAt ∧ Frozen genesis cN. draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 25 | `TypedToken2022Chain.token2022_accts_eq_preserves_globalInv` (c) | 1fe22d9:TypedToken2022Chain.lean:147 | **WEAKER** | `AbstractToken2022Chain.compiled_token2022_step_tierA` AbstractToken2022Chain.lean:239 | op still covered by CompiledToken2022Step, but conclusion is Token2022TierAInv (drops PflMmExact and Frozen). draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 26 | `TypedToken2022Chain.token2022_external_preserves_globalInv` (c) | 1fe22d9:TypedToken2022Chain.lean:125 | **WEAKER** | `AbstractToken2022Chain.compiled_token2022_step_tierA` AbstractToken2022Chain.lean:239 | op still covered by CompiledToken2022Step, but conclusion is Token2022TierAInv (drops PflMmExact and Frozen). draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 27 | `TypedToken2022Chain.token2022_foreign_preserves_globalInv` (c) | 1fe22d9:TypedToken2022Chain.lean:135 | **WEAKER** | `AbstractToken2022Chain.compiled_token2022_step_tierA` AbstractToken2022Chain.lean:239 | op still covered by CompiledToken2022Step, but conclusion is Token2022TierAInv (drops PflMmExact and Frozen). draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 28 | `TypedToken2022Chain.token2022_initPortfolio_preserves_globalInv` (c) | 1fe22d9:TypedToken2022Chain.lean:246 | **WEAKER** | `AbstractToken2022Chain.compiled_token2022_step_tierA` AbstractToken2022Chain.lean:239 | op still covered by CompiledToken2022Step, but conclusion is Token2022TierAInv (drops PflMmExact and Frozen). draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 29 | `TypedToken2022Chain.token2022_setPortfolioMatcher_preserves_globalInv` (c) | 1fe22d9:TypedToken2022Chain.lean:326 | **WEAKER** | `AbstractToken2022Chain.compiled_token2022_step_tierA` AbstractToken2022Chain.lean:239 | op still covered by CompiledToken2022Step, but conclusion is Token2022TierAInv (drops PflMmExact and Frozen). draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 30 | `TypedToken2022Chain.token2022_step_preserves_globalInv` (c) | 1fe22d9:TypedToken2022Chain.lean:2097 | **WEAKER** | `AbstractToken2022Chain.compiled_token2022_step_tierA` AbstractToken2022Chain.lean:239 | same narrowing per step. draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 31 | `TypedToken2022Chain.token2022_trace_preserves_globalInv` (c) | 1fe22d9:TypedToken2022Chain.lean:2161 | **WEAKER** | `AbstractToken2022Chain.compiled_token2022_trace_tierA` AbstractToken2022Chain.lean:290 | old Token2022ScopedTrace: live (any LiveOp under Token2022CoreScope), core (11 ops), trading (Op11/Op23), transfer (Op6/7/8/9/24/25/21), external, foreign, tick, revert; concluded TypedToken2022GlobalInvAt (incl. PflMmExact) ∧ w.Frozen. New CompiledToken2022Step: external, foreign, tick, revert, corePfl (initPortfolio/setPortfolioMatcher only); concludes Token2022TierAInv (no PflMmExact, no Frozen). draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 32 | `TypedBufferShortfallAccounting.cross_bankruptcy_sibling_frame_and_nat_order` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:479 | **STRONGER** | `AbstractBufferShortfall.cross_bankruptcy_sibling_lockedMm_isolated_and_order_witness` AbstractBufferShortfall.lean:51 | Nat-arithmetic order example replaced by a kernel-checked execution of the compiled firewall in both orders |
| 33 | `TypedInsCancelRequeueExit.ins_cancel_requeue_delayed_exit_end_to_end` (a #162) | 1fe22d9:TypedInsCancelRequeueExit.lean:67 | **STRONGER** | `TypedInsCancelRequeueExit.ins_cancel_requeue_delayed_exit_end_to_end` TypedInsCancelRequeueExit.lean:67 | dbeb8a9 adds CompiledInsBufQueueStep.bufLiquidityLinked: the other-users trace may now also contain linked buffer-LP withdrawals |
| 34 | `TypedInsDelayedExitEndToEnd.ins_delayed_exit_end_to_end` (a #162) | 1fe22d9:TypedInsDelayedExitEndToEnd.lean:119 | **STRONGER** | `TypedInsDelayedExitEndToEnd.ins_delayed_exit_end_to_end` TypedInsDelayedExitEndToEnd.lean:119 | dbeb8a9 adds CompiledInsBufQueueStep.bufLiquidityLinked: the other-users trace may now also contain linked buffer-LP withdrawals |
| 35 | `TypedInsDelayedExitGenesis.ins_delayed_exit_from_genesis_other_users` (a #162) | 1fe22d9:TypedInsDelayedExitGenesis.lean:32 | **STRONGER** | `TypedInsDelayedExitGenesis.ins_delayed_exit_from_genesis_other_users` TypedInsDelayedExitGenesis.lean:32 | dbeb8a9 adds CompiledInsBufQueueStep.bufLiquidityLinked: the other-users trace may now also contain linked buffer-LP withdrawals |
| 36 | `TypedInsDelayedExitMath.compiled_ins_buf_queue_summary` (a #134) | 1fe22d9:TypedInsDelayedExitMath.lean:223 | **STRONGER** | `TypedInsDelayedExitMath.compiled_ins_buf_queue_summary` TypedInsDelayedExitMath.lean:233 | dbeb8a9 adds CompiledInsBufQueueStep.bufLiquidityLinked: the other-users trace may now also contain linked buffer-LP withdrawals |
| 37 | `TypedInsResolvedExitEndToEnd.ins_resolved_delayed_exit_end_to_end` (a #162) | 1fe22d9:TypedInsResolvedExitEndToEnd.lean:109 | **STRONGER** | `TypedInsResolvedExitEndToEnd.ins_resolved_delayed_exit_end_to_end` TypedInsResolvedExitEndToEnd.lean:105 | dcd6e13 adds committed SPL dest/vault balance readback conjuncts; CompiledInsBufQueueStep gains a constructor (more interleavings covered) |
| 38 | `TypedInsResolvedExitGenesis.ins_resolved_delayed_exit_from_genesis` (a #162) | 1fe22d9:TypedInsResolvedExitGenesis.lean:37 | **STRONGER** | `TypedInsResolvedExitGenesis.ins_resolved_delayed_exit_from_genesis` TypedInsResolvedExitGenesis.lean:37 | as end_to_end |
| 39 | `TypedInsResolvedExitWitness.ins_resolved_delayed_exit_5stage_witness` (b #163) | 1fe22d9:TypedInsResolvedExitWitness.lean:46 | **STRONGER** | `TypedInsResolvedExitWitness.ins_resolved_delayed_exit_5stage_witness` TypedInsResolvedExitWitness.lean:60 | witness: InsShareLedgerInv + frozen rules + linked deposit + SPL readback + exact payout equality |
| 40 | `TypedInsResolvedExitWitnessStepsA.stage2a_core_deposit_insurance` (c) | 1fe22d9:TypedInsResolvedExitWitnessStepsA.lean:133 | **STRONGER** | `TypedInsResolvedExitWitnessDep.stage2_lpB_deposit` TypedInsResolvedExitWitnessDep.lean:197 | dcd6e13: separate Core deposit + module pre-program replaced by one linked InsuranceModule->Core->SPL deposit |
| 41 | `TypedInsResolvedExitWitnessStepsA.stage2b_lpB_deposit_mod` (c) | 1fe22d9:TypedInsResolvedExitWitnessStepsA.lean:199 | **STRONGER** | `TypedInsResolvedExitWitnessDep.stage2_lpB_deposit` TypedInsResolvedExitWitnessDep.lean:197 | as stage2a |
| 42 | `TypedInsResolvedExitWitnessWd.stage5_resolved_withdraw` (b #163) | 1fe22d9:TypedInsResolvedExitWitnessWd.lean:161 | **STRONGER** | `TypedInsResolvedExitWitnessWd.stage5_resolved_withdraw` TypedInsResolvedExitWitnessWd.lean:165 | adds SPL readback conjuncts |
| 43 | `TypedTradeWire3.tradeDispatch_spec` (a) | 1fe22d9:TypedTradeWire3.lean:1606 | **STRONGER** | `TypedTradeWire3.tradeDispatch_spec` TypedTradeWire3.lean:1582 | TradeStep's QR result gains the badDebt frame (b1cd24e) |
| 44 | `TypedBufferNavAndBounty.bounty_unconditional_witness` (a) | 1fe22d9:TypedBufferNavAndBounty.lean:971 | **EQUIVALENT** | `TypedBufferNavAndBounty.bounty_unconditional_witness` TypedBufferNavAndBounty.lean:971 | only reachable change: PureChainInvariants.sumBy moved verbatim into TypedPnlSolvent.lean (ef580aa) |
| 45 | `TypedBufferNavAndBounty.typed_chain_bounty_not_claimable_from_insTrace` (a) | 1fe22d9:TypedBufferNavAndBounty.lean:638 | **EQUIVALENT** | `TypedBufferNavAndBounty.typed_chain_bounty_not_claimable_from_insTrace` TypedBufferNavAndBounty.lean:638 | only reachable change: PureChainInvariants.sumBy moved verbatim into TypedPnlSolvent.lean (ef580aa) |
| 46 | `TypedBufferNavAndBounty.typed_chain_bounty_not_claimable_unconditional` (a) | 1fe22d9:TypedBufferNavAndBounty.lean:586 | **EQUIVALENT** | `TypedBufferNavAndBounty.typed_chain_bounty_not_claimable_unconditional` TypedBufferNavAndBounty.lean:586 | only reachable change: PureChainInvariants.sumBy moved verbatim into TypedPnlSolvent.lean (ef580aa) |
| 47 | `TypedBufferShortfallAccounting.CounterTrade.compiled_trade_counter_frame` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:1658 | **EQUIVALENT** | `AbstractCoreOp10Op11.trade_commit_effect` AbstractCoreOp10Op11.lean:172 | Op11 frame at commitTx |
| 48 | `TypedBufferShortfallAccounting.CounterTrade.matcher_counter_frame` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:1598 | **EQUIVALENT** | `AbstractCoreOp23.matcher_commit_effect` AbstractCoreOp23.lean:32 | every batch market keeps buffer and cumBadDebtPaid |
| 49 | `TypedBufferShortfallAccounting.compiled_bankruptcy_settle_buffer_charge_exact` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:418 | **EQUIVALENT** | `AbstractBufferShortfallKernels.compiled_bankruptcy_settle_buffer_charge_exact` AbstractBufferShortfallKernels.lean:255 | dropped conjuncts `charge = min ..` / `uncovered = ..` are the let-definitions themselves (rfl) |
| 50 | `TypedBufferShortfallAccounting.compiled_depositBuffer_counter_frame` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:603 | **EQUIVALENT** | `AbstractCorePoolOps.compiled_op24_refines_abstract` AbstractCorePoolOps.lean:149 | derivable: every AbstractPoolOp step leaves cumBadDebtPaid fixed (abstractCore21Step_badDebt pool case is `rfl`); not restated as a theorem |
| 51 | `TypedBufferShortfallAccounting.compiled_matcher_first_counter_frame` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:2115 | **EQUIVALENT** | `AbstractCoreOp23.matcher_commit_effect` AbstractCoreOp23.lean:32 | as matcher_counter_frame |
| 52 | `TypedBufferShortfallAccounting.compiled_order_witness` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:750 | **EQUIVALENT** | `AbstractBufferShortfall.compiled_order_witness` AbstractBufferShortfall.lean:47 | moved; compiledOrderProbe rewritten with tuple lets, same computation |
| 53 | `TypedBufferShortfallAccounting.compiled_refreshLeg_counter_frame` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:1188 | **EQUIVALENT** | `AbstractCoreOp10Op11.refresh_commit_effect` AbstractCoreOp10Op11.lean:30 | commitTx-level buffer and cumBadDebtPaid frame for Op10; market key existential but AbsRel covers every market |
| 54 | `TypedBufferShortfallAccounting.compiled_resolveMarket_counter_frame` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:672 | **EQUIVALENT** | `AbstractCoreStep.compiled_op16_refines_op` AbstractCoreStep.lean:168 | ResolveStep carries the cumBadDebtPaid frame (used by abstractCore21Step_badDebt) |
| 55 | `TypedBufferShortfallAccounting.compiled_withdrawBuffer_counter_frame` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:620 | **EQUIVALENT** | `AbstractCorePoolOps.compiled_op25_refines_abstract` AbstractCorePoolOps.lean:169 | as op24 |
| 56 | `TypedBufferShortfallAccounting.compiled_writeOff_counter` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:55 | **EQUIVALENT** | `AbstractBufferShortfallKernels.compiled_writeOff_counter` AbstractBufferShortfallKernels.lean:56 | two conjuncts folded into ChargeEffect (same def) |
| 57 | `TypedBufferShortfallAccounting.cross_bankruptcy_sibling_lockedMm_isolated_and_order_witness` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:757 | **EQUIVALENT** | `AbstractBufferShortfall.cross_bankruptcy_sibling_lockedMm_isolated_and_order_witness` AbstractBufferShortfall.lean:51 | moved; compiledOrderProbe rewritten with tuple lets, same computation |
| 58 | `TypedCompanionStrengthened.ewmaAfterHoursBanded_exact` (c) | 1fe22d9:TypedCompanionStrengthened.lean:1328 | **EQUIVALENT** | `AbstractCompanionEwmaCrank.ewmaAfterHoursBanded_exact` AbstractCompanionEwmaCrank.lean:33 | moved (bbefb1e); `TypedEwmaAndOcoSpecs.ewmaAfterHoursBanded` written unqualified |
| 59 | `TypedCompanionStrengthened.limitMatcher_oco_sync_reduces_sibling` (c) | 1fe22d9:TypedCompanionStrengthened.lean:188 | **EQUIVALENT** | `AbstractCompanionOco.limitMatcher_oco_sync_reduces_sibling` AbstractCompanionOco.lean:183 | moved; ocoCommit inlines `let dec`, same program |
| 60 | `TypedInsResolvedExitWitnessStepsB.stage3a_refresh_winner` (c) | 1fe22d9:TypedInsResolvedExitWitnessStepsB.lean:59 | **EQUIVALENT** | `TypedInsResolvedExitWitnessSteps3a.stage3a_refresh_winner` TypedInsResolvedExitWitnessSteps3a.lean:80 | moved; genesis-compatible fixture chain (dcd6e13) |
| 61 | `TypedInsResolvedExitWitnessStepsB.stage3b_liquidate_bankrupt` (c) | 1fe22d9:TypedInsResolvedExitWitnessStepsB.lean:120 | **EQUIVALENT** | `TypedInsResolvedExitWitnessSteps3b.stage3b_liquidate_bankrupt` TypedInsResolvedExitWitnessSteps3b.lean:114 | moved; genesis-compatible fixture chain (dcd6e13) |
| 62 | `TypedPnlSolvent.typed_bounty_not_claimable_maxFront5000` (a) | 1fe22d9:TypedPnlSolvent.lean:79 | **EQUIVALENT** | `TypedPnlSolvent.typed_bounty_not_claimable_maxFront5000` TypedPnlSolvent.lean:79 | only reachable change: PureChainInvariants.sumBy moved verbatim into TypedPnlSolvent.lean (ef580aa) |
| 63 | `TypedPnlSolvent.typed_chain_bounty_not_claimable_maxFront5000` (a) | 1fe22d9:TypedPnlSolvent.lean:541 | **EQUIVALENT** | `TypedPnlSolvent.typed_chain_bounty_not_claimable_maxFront5000` TypedPnlSolvent.lean:541 | only reachable change: PureChainInvariants.sumBy moved verbatim into TypedPnlSolvent.lean (ef580aa) |
| 64 | `TypedResolveDebtTrace.genesis_agaveTrace_establishes_marketDebtHistory` (a #162) | 1fe22d9:TypedResolveDebtTrace.lean:133 | **EQUIVALENT** | `TypedResolveDebtTrace.genesis_agaveTrace_establishes_marketDebtHistory` TypedResolveDebtTrace.lean:133 | only reachable change: PureChainInvariants.sumBy moved verbatim into TypedPnlSolvent.lean (ef580aa) |
| 65 | `TypedResolveDebtTrace.genesis_debtChainTrace_establishes_marketDebtHistory` (a #162) | 1fe22d9:TypedResolveDebtTrace.lean:109 | **EQUIVALENT** | `TypedResolveDebtTrace.genesis_debtChainTrace_establishes_marketDebtHistory` TypedResolveDebtTrace.lean:109 | only reachable change: PureChainInvariants.sumBy moved verbatim into TypedPnlSolvent.lean (ef580aa) |
| 66 | `TypedResolveFrontedDebt.dispatch_resolveMarket_fronted_le_uncovered_debt` (a) | 1fe22d9:TypedResolveFrontedDebt.lean:1218 | **EQUIVALENT** | `TypedResolveFrontedDebt.dispatch_resolveMarket_fronted_le_uncovered_debt` TypedResolveFrontedDebt.lean:1218 | only reachable change: PureChainInvariants.sumBy moved verbatim into TypedPnlSolvent.lean (ef580aa) |
| 67 | `TypedResolveWinnerHaircut.dispatch_resolveMarket_winner_haircut_le_uncovered_debt` (b #166) | 2a912a9:TypedResolveWinnerHaircut.lean:214 | **EQUIVALENT** | `TypedResolveWinnerHaircut.dispatch_resolveMarket_winner_haircut_le_uncovered_debt` TypedResolveWinnerHaircut.lean:214 | only reachable change: PureChainInvariants.sumBy moved verbatim into TypedPnlSolvent.lean (ef580aa) |
| 68 | `TypedResolveWinnerHaircut.resolveMarket_winner_haircut_le_uncovered_debt` (b #166) | 2a912a9:TypedResolveWinnerHaircut.lean:149 | **EQUIVALENT** | `TypedResolveWinnerHaircut.resolveMarket_winner_haircut_le_uncovered_debt` TypedResolveWinnerHaircut.lean:149 | only reachable change: PureChainInvariants.sumBy moved verbatim into TypedPnlSolvent.lean (ef580aa) |
| 69 | `TypedResolveWinnerWitness.concrete_nonzero_debt_haircut_witness` (b #166) | 2a912a9:TypedResolveWinnerWitness.lean:210 | **EQUIVALENT** | `TypedResolveWinnerWitness.concrete_nonzero_debt_haircut_witness` TypedResolveWinnerWitness.lean:210 | only reachable change: PureChainInvariants.sumBy moved verbatim into TypedPnlSolvent.lean (ef580aa) |
| 70 | `TypedResolveWinnerWitness.concrete_zero_debt_full_payout_witness` (b #166) | 2a912a9:TypedResolveWinnerWitness.lean:189 | **EQUIVALENT** | `TypedResolveWinnerWitness.concrete_zero_debt_full_payout_witness` TypedResolveWinnerWitness.lean:189 | only reachable change: PureChainInvariants.sumBy moved verbatim into TypedPnlSolvent.lean (ef580aa) |
| 71 | `TypedToken2022Chain.NonVacuity.preparation_runtime` (c) | 1fe22d9:TypedToken2022Chain.lean:2333 | **EQUIVALENT** | `AbstractToken2022Witness.preparation_runtime` AbstractToken2022Witness.lean:150 | moved witness |
| 72 | `TypedTokenOwnerPin.companion_linkedCore_ownerPin` (c) | 1fe22d9:TypedTokenOwnerPin.lean:665 | **EQUIVALENT** | `AbstractTokenOwnerPinCore.companion_linkedCore_ownerPin` AbstractTokenOwnerPinCore.lean:179 | identical except `CpiInvokeAuto.SignedCpiCallSpec` written unqualified |
| 73 | `TypedTokenOwnerPin.core_claimReward_ownerPin` (c) | 1fe22d9:TypedTokenOwnerPin.lean:125 | **EQUIVALENT** | `AbstractTokenOwnerPinCore.core_spl_transfer_ownerPin` AbstractTokenOwnerPinCore.lean:105 | kind-parametric theorem over the same 8 handlers and the same parsers (CoreTransferKind.accounts); only the projection of non-token accounts is dropped |
| 74 | `TypedTokenOwnerPin.core_depositBuffer_ownerPin` (c) | 1fe22d9:TypedTokenOwnerPin.lean:84 | **EQUIVALENT** | `AbstractTokenOwnerPinCore.core_spl_transfer_ownerPin` AbstractTokenOwnerPinCore.lean:105 | kind-parametric theorem over the same 8 handlers and the same parsers (CoreTransferKind.accounts); only the projection of non-token accounts is dropped |
| 75 | `TypedTokenOwnerPin.core_depositInsurance_ownerPin` (c) | 1fe22d9:TypedTokenOwnerPin.lean:58 | **EQUIVALENT** | `AbstractTokenOwnerPinCore.core_spl_transfer_ownerPin` AbstractTokenOwnerPinCore.lean:105 | kind-parametric theorem over the same 8 handlers and the same parsers (CoreTransferKind.accounts); only the projection of non-token accounts is dropped |
| 76 | `TypedTokenOwnerPin.core_deposit_ownerPin` (c) | 1fe22d9:TypedTokenOwnerPin.lean:45 | **EQUIVALENT** | `AbstractTokenOwnerPinCore.core_spl_transfer_ownerPin` AbstractTokenOwnerPinCore.lean:105 | kind-parametric theorem over the same 8 handlers and the same parsers (CoreTransferKind.accounts); only the projection of non-token accounts is dropped |
| 77 | `TypedTokenOwnerPin.core_liquidate_ownerPin` (c) | 1fe22d9:TypedTokenOwnerPin.lean:177 | **EQUIVALENT** | `AbstractTokenOwnerPinCore.core_spl_transfer_ownerPin` AbstractTokenOwnerPinCore.lean:105 | kind-parametric theorem over the same 8 handlers and the same parsers (CoreTransferKind.accounts); only the projection of non-token accounts is dropped |
| 78 | `TypedTokenOwnerPin.core_withdrawBuffer_ownerPin` (c) | 1fe22d9:TypedTokenOwnerPin.lean:97 | **EQUIVALENT** | `AbstractTokenOwnerPinCore.core_spl_transfer_ownerPin` AbstractTokenOwnerPinCore.lean:105 | kind-parametric theorem over the same 8 handlers and the same parsers (CoreTransferKind.accounts); only the projection of non-token accounts is dropped |
| 79 | `TypedTokenOwnerPin.core_withdrawInsurance_ownerPin` (c) | 1fe22d9:TypedTokenOwnerPin.lean:71 | **EQUIVALENT** | `AbstractTokenOwnerPinCore.core_spl_transfer_ownerPin` AbstractTokenOwnerPinCore.lean:105 | kind-parametric theorem over the same 8 handlers and the same parsers (CoreTransferKind.accounts); only the projection of non-token accounts is dropped |
| 80 | `TypedTokenOwnerPin.core_withdraw_ownerPin` (c) | 1fe22d9:TypedTokenOwnerPin.lean:110 | **EQUIVALENT** | `AbstractTokenOwnerPinCore.core_spl_transfer_ownerPin` AbstractTokenOwnerPinCore.lean:105 | kind-parametric theorem over the same 8 handlers and the same parsers (CoreTransferKind.accounts); only the projection of non-token accounts is dropped |
| 81 | `TypedTokenOwnerPin.reward_init_targets_ownerPin` (c) | 1fe22d9:TypedTokenOwnerPin.lean:373 | **EQUIVALENT** | `AbstractTokenOwnerPinReward.reward_init_targets_ownerPin` AbstractTokenOwnerPinReward.lean:149 | moved; rewardInitTargets/rewardSettleTargets only rename binders |
| 82 | `TypedTokenOwnerPin.reward_settleEpoch_ownerPin` (c) | 1fe22d9:TypedTokenOwnerPin.lean:444 | **EQUIVALENT** | `AbstractTokenOwnerPinReward.reward_settleEpoch_ownerPin` AbstractTokenOwnerPinReward.lean:188 | moved; rewardInitTargets/rewardSettleTargets only rename binders |
| 83 | `TypedVaultLpCompiledWitness.witness_vaultSetMatcherCpi_headline` (a #162) | 1fe22d9:TypedVaultLpCompiledWitness.lean:184 | **EQUIVALENT** | `TypedVaultLpCompiledWitness.witness_vaultSetMatcherCpi_headline` TypedVaultLpCompiledWitness.lean:184 | 58e3afd adds `byteArrayRead pvIx 0 = 3` to VaultLpStep.vaultWithdrawCpi; PercolatorVault.dispatch reaches pvWithdrawPreCpi only for op 3 (PercolatorVault.lean:1785), so no executable history is excluded |
| 84 | `TypedVaultLpHistory.vault_lp_history_rule_bounded_ni` (a #131,#150) | 1fe22d9:TypedVaultLpHistory.lean:149 | **EQUIVALENT** | `TypedVaultLpHistory.vault_lp_history_rule_bounded_ni` TypedVaultLpHistory.lean:149 | 58e3afd adds `byteArrayRead pvIx 0 = 3` to VaultLpStep.vaultWithdrawCpi; PercolatorVault.dispatch reaches pvWithdrawPreCpi only for op 3 (PercolatorVault.lean:1785), so no executable history is excluded |
| 85 | `TypedVaultLpHistory.vault_lp_nonNegPnl_history_nav_ni` (a #162) | 1fe22d9:TypedVaultLpHistory.lean:192 | **EQUIVALENT** | `TypedVaultLpHistory.vault_lp_nonNegPnl_history_nav_ni` TypedVaultLpHistory.lean:192 | 58e3afd adds `byteArrayRead pvIx 0 = 3` to VaultLpStep.vaultWithdrawCpi; PercolatorVault.dispatch reaches pvWithdrawPreCpi only for op 3 (PercolatorVault.lean:1785), so no executable history is excluded |
| 86 | `TypedVaultLpNonVacuity.witness_history_cancel_headline` (a #162) | 1fe22d9:TypedVaultLpNonVacuity.lean:123 | **EQUIVALENT** | `TypedVaultLpNonVacuity.witness_history_cancel_headline` TypedVaultLpNonVacuity.lean:124 | 58e3afd adds `byteArrayRead pvIx 0 = 3` to VaultLpStep.vaultWithdrawCpi; PercolatorVault.dispatch reaches pvWithdrawPreCpi only for op 3 (PercolatorVault.lean:1785), so no executable history is excluded |
| 87 | `TypedVaultLpNonVacuity.witness_history_deposit_headline` (a #162) | 1fe22d9:TypedVaultLpNonVacuity.lean:59 | **EQUIVALENT** | `TypedVaultLpNonVacuity.witness_history_deposit_headline` TypedVaultLpNonVacuity.lean:60 | 58e3afd adds `byteArrayRead pvIx 0 = 3` to VaultLpStep.vaultWithdrawCpi; PercolatorVault.dispatch reaches pvWithdrawPreCpi only for op 3 (PercolatorVault.lean:1785), so no executable history is excluded |
| 88 | `TypedVaultLpNonVacuity.witness_history_positive_withdraw_headline` (a #162) | 1fe22d9:TypedVaultLpNonVacuity.lean:95 | **EQUIVALENT** | `TypedVaultLpNonVacuity.witness_history_positive_withdraw_headline` TypedVaultLpNonVacuity.lean:96 | 58e3afd adds `byteArrayRead pvIx 0 = 3` to VaultLpStep.vaultWithdrawCpi; PercolatorVault.dispatch reaches pvWithdrawPreCpi only for op 3 (PercolatorVault.lean:1785), so no executable history is excluded |
| 89 | `TypedVaultLpRequestWitness.witness_history_requestWithdraw_headline` (a #162) | 1fe22d9:TypedVaultLpRequestWitness.lean:170 | **EQUIVALENT** | `TypedVaultLpRequestWitness.witness_history_requestWithdraw_headline` TypedVaultLpRequestWitness.lean:170 | 58e3afd adds `byteArrayRead pvIx 0 = 3` to VaultLpStep.vaultWithdrawCpi; PercolatorVault.dispatch reaches pvWithdrawPreCpi only for op 3 (PercolatorVault.lean:1785), so no executable history is excluded |
| 90 | `TypedWithdrawOpenMultiLeg.op7_withdraw_two_leg_live_witness` (a) | 1fe22d9:TypedWithdrawOpenMultiLeg.lean:1668 | **EQUIVALENT** | `TypedWithdrawOpenMultiLeg.op7_withdraw_two_leg_live_witness` TypedWithdrawOpenMultiLeg.lean:1546 | fixture accounts rebuilt with WitnessAuto.mkAcct (compression); statement text identical |
| 91 | `TypedBufferShortfallAccounting.CompiledBufferTrace.counterTrace` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:2363 | **SUBSUMED-HELPER** | `AbstractBufferShortfall.compiled_core21_buffer_shortfall_trace_conservation` AbstractBufferShortfall.lean:265 | modular cumBadDebtPaid correspondence is a conjunct of the new trace theorem |
| 92 | `TypedBufferShortfallAccounting.CounterLiquidation.mode0_effect` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:1895 | **SUBSUMED-HELPER** | `TypedLiqId.mode0_badDebt` TypedLiqId.lean:234<br>`TypedLiqId.mode1_badDebt` TypedLiqId.lean:257 | moved to TypedCoreLiveOpsDischarge.FinancialLiquidation.*; bad-debt frame now in TypedLiqId.mode{0,1}_badDebt (memory level). Not lifted to commitTx: see draft issue B (REVIEW): Op12 mode-1 takeover zero-charge |
| 93 | `TypedBufferShortfallAccounting.CounterLiquidation.mode1_effect` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:1916 | **SUBSUMED-HELPER** | `TypedLiqId.mode0_badDebt` TypedLiqId.lean:234<br>`TypedLiqId.mode1_badDebt` TypedLiqId.lean:257 | moved to TypedCoreLiveOpsDischarge.FinancialLiquidation.*; bad-debt frame now in TypedLiqId.mode{0,1}_badDebt (memory level). Not lifted to commitTx: see draft issue B (REVIEW): Op12 mode-1 takeover zero-charge |
| 94 | `TypedBufferShortfallAccounting.CounterTrade.FinancialEffect.of_fields` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:1226 | **SUBSUMED-HELPER** | `TypedCoreLiveOpsDischarge.FinancialTrade.FinancialEffect.of_fields` TypedCoreLiveOpsDischarge.lean:1350 | FinancialEffect lost its buffer/cumBadDebtPaid conjuncts; those moved to TypedTradeWire3.QR.badDebt and the *_commit_effect theorems |
| 95 | `TypedBufferShortfallAccounting.CounterTrade.FinancialEffect.trans` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:1239 | **SUBSUMED-HELPER** | - | moved to TypedCoreLiveOpsDischarge.FinancialTrade.*; FinancialEffect no longer carries the bad-debt frame, which is now TypedTradeWire3.QR.badDebt (tradeDispatch_spec) and trade/matcher_commit_effect at commitTx |
| 96 | `TypedBufferShortfallAccounting.CounterTrade.core_top` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:1397 | **SUBSUMED-HELPER** | - | moved to TypedCoreLiveOpsDischarge.FinancialTrade.*; FinancialEffect no longer carries the bad-debt frame, which is now TypedTradeWire3.QR.badDebt (tradeDispatch_spec) and trade/matcher_commit_effect at commitTx |
| 97 | `TypedBufferShortfallAccounting.CounterTrade.financial_stack` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:1244 | **SUBSUMED-HELPER** | - | moved to TypedCoreLiveOpsDischarge.FinancialTrade.*; FinancialEffect no longer carries the bad-debt frame, which is now TypedTradeWire3.QR.badDebt (tradeDispatch_spec) and trade/matcher_commit_effect at commitTx |
| 98 | `TypedBufferShortfallAccounting.CounterTrade.md_dispatch` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:1441 | **SUBSUMED-HELPER** | - | moved to TypedCoreLiveOpsDischarge.FinancialTrade.*; FinancialEffect no longer carries the bad-debt frame, which is now TypedTradeWire3.QR.badDebt (tradeDispatch_spec) and trade/matcher_commit_effect at commitTx |
| 99 | `TypedBufferShortfallAccounting.CounterTrade.netted_top` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:1404 | **SUBSUMED-HELPER** | - | moved to TypedCoreLiveOpsDischarge.FinancialTrade.*; FinancialEffect no longer carries the bad-debt frame, which is now TypedTradeWire3.QR.badDebt (tradeDispatch_spec) and trade/matcher_commit_effect at commitTx |
| 100 | `TypedBufferShortfallAccounting.CounterTrade.settleDelta` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:1540 | **SUBSUMED-HELPER** | - | moved to TypedCoreLiveOpsDischarge.FinancialTrade.*; FinancialEffect no longer carries the bad-debt frame, which is now TypedTradeWire3.QR.badDebt (tradeDispatch_spec) and trade/matcher_commit_effect at commitTx |
| 101 | `TypedBufferShortfallAccounting.CounterTrade.trade_md` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:1411 | **SUBSUMED-HELPER** | - | moved to TypedCoreLiveOpsDischarge.FinancialTrade.*; FinancialEffect no longer carries the bad-debt frame, which is now TypedTradeWire3.QR.badDebt (tradeDispatch_spec) and trade/matcher_commit_effect at commitTx |
| 102 | `TypedBufferShortfallAccounting.chargeEffect_zero` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:212 | **SUBSUMED-HELPER** | `AbstractBufferShortfallKernels.compiled_settle_charge_effect` AbstractBufferShortfallKernels.lean:134 | internal step of compiled_settle_charge_effect (unchanged) |
| 103 | `TypedBufferShortfallAccounting.compiled_firewall_counter` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:72 | **SUBSUMED-HELPER** | `AbstractBufferShortfallKernels.compiled_bankruptcy_firewall_buffer_charge_exact` AbstractBufferShortfallKernels.lean:112 | now private; content in the exact firewall theorem |
| 104 | `TypedBufferShortfallAccounting.compiled_firewall_sibling_frame` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:462 | **SUBSUMED-HELPER** | `Specs.settleFirewallLoss_spec` TypedKernelSpecs.lean:1421<br>`AbstractBufferShortfall.cross_bankruptcy_sibling_lockedMm_isolated_and_order_witness` AbstractBufferShortfall.lean:51 | whole sibling-leg frame is `c.other_leg` of settleFirewallLoss_spec (unchanged); headline keeps lockedMm/posPnl |
| 105 | `TypedBufferShortfallAccounting.compiled_settle_counter_certificate` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:580 | **SUBSUMED-HELPER** | `AbstractBufferShortfallKernels.compiled_settle_charge_effect` AbstractBufferShortfallKernels.lean:134 | kernel settle certificate; compiled_settle_charge_effect (ChargeEffect ∧ SettlementExact) is unchanged |
| 106 | `TypedBufferShortfallAccounting.counterTrace_modular` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:548 | **SUBSUMED-HELPER** | `AbstractBufferShortfall.compiled_core21_buffer_shortfall_trace_conservation` AbstractBufferShortfall.lean:265 | arithmetic over CounterTrace; folded into the new trace theorem's induction |
| 107 | `TypedBufferShortfallAccounting.counter_certificate_trace_conservation` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:564 | **SUBSUMED-HELPER** | `AbstractBufferShortfall.compiled_core21_buffer_shortfall_trace_conservation` AbstractBufferShortfall.lean:265 | certificate-only (assumed per-step counters) version; strictly subsumed |
| 108 | `TypedBufferShortfallAccounting.dust_counter_frame` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:637 | **SUBSUMED-HELPER** | `AbstractCoreStep.compiled_op16_refines_op` AbstractCoreStep.lean:168 | resolve-internal stage frame |
| 109 | `TypedBufferShortfallAccounting.fin_counter_frame` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:191 | **SUBSUMED-HELPER** | `AbstractBufferShortfallKernels.compiled_settle_charge_effect` AbstractBufferShortfallKernels.lean:134 | internal step of compiled_settle_charge_effect (unchanged) |
| 110 | `TypedBufferShortfallAccounting.liq_prefix_state_with_mode` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:1804 | **SUBSUMED-HELPER** | `TypedLiqMode1.liq_prefix_state` TypedLiqMode1.lean:147 | liquidation prefix helper |
| 111 | `TypedBufferShortfallAccounting.refreshLeg_counter_fields` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:1117 | **SUBSUMED-HELPER** | `AbstractCoreOp10Op11.refresh_commit_effect` AbstractCoreOp10Op11.lean:30 | memory-level part of the refresh frame |
| 112 | `TypedBufferShortfallAccounting.resolved_routing_counter_frame` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:657 | **SUBSUMED-HELPER** | `AbstractCoreStep.compiled_op16_refines_op` AbstractCoreStep.lean:168 | resolve-internal stage frame |
| 113 | `TypedBufferShortfallAccounting.tail_counter_frame` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:167 | **SUBSUMED-HELPER** | `AbstractBufferShortfallKernels.compiled_settle_charge_effect` AbstractBufferShortfallKernels.lean:134 | internal step of compiled_settle_charge_effect (unchanged) |
| 114 | `TypedBufferShortfallAccounting.winner_counter_frame` (c) | 1fe22d9:TypedBufferShortfallAccounting.lean:150 | **SUBSUMED-HELPER** | `AbstractBufferShortfallKernels.compiled_settle_charge_effect` AbstractBufferShortfallKernels.lean:134 | internal step of compiled_settle_charge_effect (unchanged) |
| 115 | `TypedToken2022Chain.DmpLift.caseA_pre` (c) | 1fe22d9:TypedToken2022Chain.lean:1090 | **SUBSUMED-HELPER** | `TypedTradeWire1.caseA_pre` TypedTradeWire1.lean:711 | Token-2022 copy of a classic-SPL helper that still exists; the Token-2022 instance is part of draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 116 | `TypedToken2022Chain.DmpLift.dexOut` (c) | 1fe22d9:TypedToken2022Chain.lean:1100 | **SUBSUMED-HELPER** | `TypedTradeWire1.dexOut` TypedTradeWire1.lean:721 | Token-2022 copy of a classic-SPL helper that still exists; the Token-2022 instance is part of draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 117 | `TypedToken2022Chain.DmpLift.dmp_stepFacts` (c) | 1fe22d9:TypedToken2022Chain.lean:1147 | **SUBSUMED-HELPER** | `TypedTradeWire1.dmp_stepFacts` TypedTradeWire1.lean:773 | Token-2022 copy of a classic-SPL helper that still exists; the Token-2022 instance is part of draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 118 | `TypedToken2022Chain.DmpLift.frozen_out` (c) | 1fe22d9:TypedToken2022Chain.lean:1126 | **SUBSUMED-HELPER** | `TypedTradeWire1.frozen_out` TypedTradeWire1.lean:749 | Token-2022 copy of a classic-SPL helper that still exists; the Token-2022 instance is part of draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 119 | `TypedToken2022Chain.DmpLift.uPred_empty` (c) | 1fe22d9:TypedToken2022Chain.lean:1083 | **SUBSUMED-HELPER** | - | same statement already in TypedTradeWire1/2 (classic helpers); only reachable defs moved |
| 120 | `TypedToken2022Chain.DmpLift.uPred_lam` (c) | 1fe22d9:TypedToken2022Chain.lean:1081 | **SUBSUMED-HELPER** | - | same statement already in TypedTradeWire1/2 (classic helpers); only reachable defs moved |
| 121 | `TypedToken2022Chain.DmpLift.uPred_old` (c) | 1fe22d9:TypedToken2022Chain.lean:1085 | **SUBSUMED-HELPER** | `TypedTradeWire1.uPred_old` TypedTradeWire1.lean:707 | Token-2022 copy of a classic-SPL helper that still exists; the Token-2022 instance is part of draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 122 | `TypedToken2022Chain.DmpLift.uPred_post` (c) | 1fe22d9:TypedToken2022Chain.lean:1114 | **SUBSUMED-HELPER** | - | same statement already in TypedTradeWire1/2 (classic helpers); only reachable defs moved |
| 123 | `TypedToken2022Chain.DmpLift.vault_kept` (c) | 1fe22d9:TypedToken2022Chain.lean:1117 | **SUBSUMED-HELPER** | `TypedTradeWire1.vault_kept` TypedTradeWire1.lean:742 | Token-2022 copy of a classic-SPL helper that still exists; the Token-2022 instance is part of draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 124 | `TypedToken2022Chain.LiquidationLift.FeeStage.agree6` (c) | 1fe22d9:TypedToken2022Chain.lean:1764 | **SUBSUMED-HELPER** | - | same statement already in TypedTradeWire1/2 (classic helpers); only reachable defs moved |
| 125 | `TypedToken2022Chain.LiquidationLift.fee_stage` (c) | 1fe22d9:TypedToken2022Chain.lean:1626 | **SUBSUMED-HELPER** | `TypedTradeWire2.fee_stage` TypedTradeWire2.lean:141 | Token-2022 copy of a classic-SPL helper that still exists; the Token-2022 instance is part of draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 126 | `TypedToken2022Chain.LiquidationLift.size_le` (c) | 1fe22d9:TypedToken2022Chain.lean:1567 | **SUBSUMED-HELPER** | - | same statement already in TypedTradeWire1/2 (classic helpers); only reachable defs moved |
| 127 | `TypedToken2022Chain.RecordLift.handleTradeWithMatcher_core_spec` (c) | 1fe22d9:TypedToken2022Chain.lean:1423 | **SUBSUMED-HELPER** | `TypedTradeWire3.handleTradeWithMatcher_core_spec` TypedTradeWire3.lean:2823 | Token-2022 copy of a classic-SPL helper that still exists; the Token-2022 instance is part of draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 128 | `TypedToken2022Chain.RecordLift.op23_tail` (c) | 1fe22d9:TypedToken2022Chain.lean:1398 | **SUBSUMED-HELPER** | `TypedTradeWire3.op23_tail` TypedTradeWire3.lean:2442 | Token-2022 copy of a classic-SPL helper that still exists; the Token-2022 instance is part of draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 129 | `TypedToken2022Chain.RecordLift.stepFacts_core` (c) | 1fe22d9:TypedToken2022Chain.lean:405 | **SUBSUMED-HELPER** | `TypedVaultWire.stepFacts_core` TypedVaultWire.lean:70 | Token-2022 copy of a classic-SPL helper that still exists; the Token-2022 instance is part of draft issue C (REVIEW): Token-2022 multi-tx custody invariant lost for value-moving Core ops |
| 130 | `TypedTokenOwnerPin.initializedTokenAccount_owner` (c) | 1fe22d9:TypedTokenOwnerPin.lean:200 | **SUBSUMED-HELPER** | `AbstractTokenOwnerPinReward.reward_init_ownerPin` AbstractTokenOwnerPinReward.lean:103 | now private initTokOwner, consumed by reward_init_ownerPin |
| 131 | `TypedVaultLpOpenWdBridge.open_wd_dispatch_to_pre_cpi` (c) | 1fe22d9:TypedVaultLpOpenWdBridge.lean:245 | **SUBSUMED-HELPER** | `TypedVaultOpenDelayedDischarge.handleWithdrawVault_open_lp_of_core_op7` TypedVaultOpenDelayedDischarge.lean:1233 | 58e3afd narrowed this bridge to the witness constants (was general with a `dispatch = handleWithdrawVault` premise); it had no users at 1fe22d9; the general op-3 open-LP withdraw flow stays in TypedVaultOpenDelayedDischarge.*_of_core_op7 (SAME) |

MODEL-DROPPED (109 pure-model `Pure*` lemmas; none was a compiled/ELF guarantee; headline ones marked *):

- PureChainInvariants.lean (7): `late_depositor_insurance_floor`, `proRata_withdrawal_safe`, `pureChainTrace_bounty_not_claimable`, `pureChainTrace_exact_vault`, `pureChainTrace_vault_never_insolvent`, `pureStep_late_depositor_floor`, `pureStep_proRata_insurance_withdrawal`
- PureKernels.lean (25): `PureMarket.pnlSolvent_iff_settled`, `PureMarket.pnlSolvent_implies_le_realized_plus_fronted`, `mulDiv64_some`, `pureClaimResolved_spec`, `pureClaimReward_conserves_buckets`, `pureCreditMarketFromLoser_preserves_pnlSolvent`, `pureDepositBuffer_conserves_buckets`, `pureDepositCollateral_conserves_buckets`, `pureDepositInsurance_conserves_buckets`, `pureRealizeFrontedPnl_preserves_pnlSolvent`, `pureRealizeFrontedPnl_spec`, `pureRealizeWinnerPnl_spec`, `pureResolveMarket_spec`, `pureSettleAndRefreshLeg_spec`, `pureSettleFirewallLoss_spec`, `pureSweepResolvedDust_spec`, `pureSyncLegMargins_other_legs_lockedMm_unchanged`, `pureSyncLegMargins_preserves_mmTotalsExact`, `pureSyncLegMargins_preserves_totalCap`, `pureVaultDeposit_conserves_buckets`, `pureVaultWithdraw_conserves_buckets`, `pureWithdrawBuffer_conserves_buckets`, `pureWithdrawCollateral_conserves_buckets`, `pureWithdrawInsurance_conserves_buckets`, `pureWriteOffShortfall_spec`
- PureLiquidateAndWindDown.lean (38): `applyFee_inv`, `applyFee_mkt`, `applyFee_other`, `applyFee_slot`, `capFee_eq_min`, `claimPay_le_realized`, `clear_step`, `closeLeg_notOpen`, `countOpen_capital`, `liqTail_fresh`, `liqTail_vault`, `*liq_struct`, `mktPnlBacked_solvent`, `pureGenesis_reaches_windDownReady`, `pureOp10RefreshLeg_bankrupt_stamp`, `pureOp12Liquidate_anti_selective_all_active_legs_fresh`, `pureOp12Liquidate_fee_exact`, `pureOp12Liquidate_preserves_bucketConserved_and_mktPnlSolvent`, `pureOp13ClearDeadLeg_strictly_decreases_activeLegs`, `pureOp16ResolveMarket_inv`, `pureOp17ClaimResolved_solvent_and_conserved`, `pureWindDown_terminates_to_resolved`, `settleApply_activeLegs`, `settleApply_backed`, `settleApply_count`, `settleApply_inv`, `settleApply_isOpen`, `settleApply_other`, `settleApply_slot`, `settleApply_winddown`, `settleLeg_backed`, `settleLeg_form`, `settleLeg_inv`, `settleLeg_other`, `settleLeg_slot`, `settleLeg_total`, `settleLeg_vault`, `syncLeg_fresh`
- PureTradeCore.lean (39): `Inv.all`, `Inv.core`, `Inv.leg_settled`, `MktInv.solvent`, `PGood.inv`, `Settled.congr`, `chargeFee_core`, `chargeFee_pres`, `core_pay`, `imAfterClose_core`, `imAfterClose_pres`, `inv_pay`, `lossSplit_spec`, `pureOp11Trade_preserves_Core`, `pureOp11Trade_preserves_all_invariants`, `*pureOp23MatcherBatch_preserves_all_invariants`, `pureTradeCore_core`, `*pureTradeCore_hand_im`, `pureTradeCore_j`, `pureTradeCore_mode0_im`, `pureTradeCore_pres`, `pureTradeCore_preserves_Core`, `pureTradeCore_preserves_Inv`, `pureTradeCore_preserves_bucketConserved`, `pureTradeCore_preserves_mktPnlSolvent`, `pureTradeCore_preserves_oiBalanced`, `pureTradeCore_preserves_pflMmExact`, `pureTradeNettedCore_j`, `pureTradeNettedCore_preserves_Core`, `pureTradeNettedCore_preserves_all_invariants`, `realizeLeg_core`, `realizeLeg_pres`, `settleK_core`, `settleK_id`, `settleK_pres`, `settleLeg_core`, `settleLeg_pres`, `settleLoss_core`, `tcCloseBody_pres`

## Draft issues (compiled-level losses only; not filed)

### A. [proof regression] Bankrupt liquidation / dead-leg clear: no general compiled theorem that the buffer charge equals the position's genuine shortfall, and no trace provenance (b1cd24e)

**User flow.** Alice's position on market M goes bankrupt. A keeper sends `Liquidate` (Op 12, mode 0), or `ClearDeadLeg` (Op 13) after wind-down. The program pays the uncovered loss out of M's buffer. Buffer LPs need to know that this charge is exactly `min(Alice's genuine shortfall, buffer)` for this transaction, and that the bad-debt history over many transactions is made of such real charges.

**What was proven at 1fe22d9.**

- `TypedBufferShortfallAccounting.CounterLiquidation.compiled_liquidation_charge_effect` (TypedBufferShortfallAccounting.lean:1950) and `compiled_clearDeadLeg_charge_effect` (:1766) cover a successful handler run on the serialized transaction.
  - They conclude `ChargeEffect (mktOf m1) (mktOf m2) sf`, with buffer and `cumBadDebtPaid` both moving by `minU sf buffer` at `commitTx`.
  - They also conclude `TransactionSettlementOrigin b (mktOf m1) sf` (:381). This means `sf` is the return value of this transaction's own `settleAndRefreshLeg` on the victim's leg, with `sf = genuineShortfall(settlementLoss M L, posPnl, capital, lockedMm)` (`SettlementExact`).
- `buffer_shortfall_trace_conservation` (:2386) works over `CompiledBufferTrace`, which contains only real compiled runs. It adds the conjunct `∀ e ∈ events, ∃ step, e = step.event ∧ StepExtractedEvent step e` (provenance, :2371). Every recorded shortfall is a real bankruptcy's amount, and non-bankrupt, LP and resolve steps record 0.

**What remains at 0babd6a.**

- `AbstractCoreLiqBridge.liq_commit_effect` (AbstractCoreLiqBridge.lean:43) and `AbstractCoreOp13.clearDeadLeg_commit_effect` (AbstractCoreOp13.lean:278) end with `∃ sf : UInt64, m'.buffer = m.buffer - minU sf m.buffer ∧ m'.cumBadDebtPaid = m.cumBadDebtPaid + minU sf m.buffer`. Nothing ties `sf` to the victim's leg or to the transaction.
- `AbstractBufferShortfall.compiled_core21_buffer_shortfall_trace_conservation` (AbstractBufferShortfall.lean:265) returns `∃ … events` whose shortfalls are those free `sf` values. Its proof discards the `¬IsBankruptcyStep → sf = 0` fact. `sumGenuineShortfalls` and `sumUncovered` are therefore unconstrained, and only the `cumBadDebtPaid` counter is pinned.
- The kernel facts still exist (`AbstractBufferShortfallKernels.compiled_settle_charge_effect`, `compiled_bankruptcy_settle_buffer_charge_exact`, :134/:255), but nothing lifts them to `handleLiquidate`/`handleClearDeadLeg` on a serialized transaction any more. `TransactionSettlementOrigin` and `SettlementExact` are referenced by no theorem outside that file.

**What still survives.** These SAME rows still pin the exact market post-state for specific prepared scenarios:

- `TypedLiquidationExists.liquidate_mode0_constructive` (single leg, `posPnl = 0`, `capital = 0`);
- `TypedLiqMultiLegExists.multiLeg_mode0_constructive` (`lossMkt`);
- `TypedWindDownLosingLeg.op13_clearDeadLeg_losing_constructive` (wind-down, `losingClearedM`).

`TypedCoreLiveOpsDischarge.compiled_liquidate_ins_buf_laws` gives only `BufChargeShape`: an unconstrained `chg` with `buffer' + chg = buffer`.

**Consequence.** No theorem at head says that *every* successful Op 12 mode-0 or Op 13 run charges the buffer exactly `min(victim's genuine shortfall, buffer)` for that transaction. The general commitTx statements (`liq_commit_effect`, `clearDeadLeg_commit_effect`, `compiled_liquidate_ins_buf_laws`) are consistent with any charge. The 21-op trace theorem no longer ties recorded shortfalls to real bankruptcies, so per-trace provenance of buffer losses is no longer proven either. Only the prepared-scenario existence theorems pin exact amounts.

Related: #177 covers the portfolio-capital half of the same `LiquidateStep` / `.clearDeadLeg` relations. #175 limits which traces the 21-op trace theorem applies to. This issue is about the market buffer charge only.

**Close by.** Restore a handler-level theorem for Op 12 mode 0 and Op 13. It should conclude `ChargeEffect` at `commitTx` with `sf` equal to the `SettlementExact` / `TransactionSettlementOrigin` amount of this transaction. Then add the provenance conjunct to the 21-op trace theorem: every event equals the extracted event of a real compiled step, and non-bankruptcy steps give `sf = 0`. Equivalently, strengthen `LiquidateStep` and `.clearDeadLeg` so that `sf` is pinned to `genuineShortfall` of the victim leg, and keep `compiled_op12/13_refines_abstract` proving it.

### B. [proof regression] Takeover liquidation (Op 12 mode 1) no longer proven to leave the buffer and bad-debt counter untouched (b1cd24e)

**User flow.** A keeper or vault liquidates an under-margin but solvent position by takeover (`Liquidate`, `liquidationInputMode = 1`). Buffer LPs expect that a takeover never charges the buffer, and that only bankrupt mode-0 liquidations and dead-leg clears can.

**What was proven at 1fe22d9.**

- `TypedBufferShortfallAccounting.compiled_takeover_counter_frame` (TypedBufferShortfallAccounting.lean:2092): a successful `handleLiquidate` with mode 1 on a serialized transaction leaves `(mktOf m2).buffer = (mktOf m1).buffer` and `cumBadDebtPaid` unchanged at `commitTx`.
- The same was the `liquidate` branch of `nonbankrupt_ops_never_charge_buffer` (:2133), and the `sf = 0` conjunct of `compiled_liquidation_charge_effect` (:1950).

**What remains at 0babd6a.**

- `AbstractCoreLiqBridge.liq_commit_effect` (:43) allows any `sf` for every mode.
- `AbstractBufferShortfall.compiled_core21_nonbankrupt_ops_never_charge_buffer` (:253) needs `hNB : ∀ w', AbsRel progId c' w' → ¬ IsBankruptcyStep w w'`. `IsBankruptcyStep` includes every `LiquidateStep`, so `hNB` is false for any liquidation, takeover included. The theorem also states only `cumBadDebtPaid`, not `buffer`.
- `TypedCoreLiveOpsDischarge.compiled_liquidate_ins_buf_laws` allows a charge (`BufChargeShape`) for every liquidation. `TypedResolveDebtT2F.liq_mode1_finish` preserves only the aggregate `DebtChainInv`.
- The only surviving mode-1 fact is memory-level: `TypedLiqId.mode1_badDebt` (TypedLiqId.lean:257), for the `mode1Rest` phase. `TypedCoreLiveOpsDischarge.FinancialLiquidation.mode1_effect` lost its bad-debt conjunct when `FinancialEffect` was trimmed. `TypedLiqMode1Headline.handleLiquidate_mode1_exact` has no buffer conjunct.

**Consequence.** Nothing proven at the compiled level rules out a takeover liquidation debiting the buffer or incrementing `cumBadDebtPaid`.

**Close by.** Restore a commitTx-level theorem: `handleLiquidate` with `liquidationInputMode = some 1` leaves the market's `buffer` and `cumBadDebtPaid` unchanged. For example, compose `handleLiquidate_mode1_exact` (or `liq_prefix_state`) with `nonbankrupt_settle_never_charges_buffer` and `TypedLiqId.mode1_badDebt`. Alternatively, make `IsBankruptcyStep` mode-aware and prove `hNB` for refresh, trade, op23 and mode-1 liquidation runs.

### C. [proof regression] Token-2022 markets: multi-transaction custody invariant now covers only initPortfolio/setPortfolioMatcher, not deposits, withdrawals, trades or liquidations (0babd6a)

**User flow.** On a market whose collateral mint is Token-2022, users deposit collateral, trade (Op 11/23), add and remove insurance or buffer liquidity, claim rewards, get liquidated and withdraw. These transactions interleave with transfers, freezes and thaws by the Token-2022 program itself. Users need the vault custody invariant to hold after any such history: the vault is owner-pinned with no delegate and holds at least the Dex's `vaultBalance`, buckets are conserved, every market satisfies `MktGlobalInv`, every portfolio satisfies `PflMmExact`, and market rules stay frozen.

**What was proven at 1fe22d9.**

- `TypedToken2022Chain.token2022_trace_preserves_globalInv` (TypedToken2022Chain.lean:2161) and `token2022_step_preserves_globalInv` (:2097) cover any `Token2022ScopedTrace` (step relation at :2031).
  - The trace may contain every Core `LiveOp`: `live` / `core` / `trading` / `transfer`, each with the compiled `Core.dispatch` and handler run under `CpiPolicyAgaveToken2022`.
  - It may also contain Token-2022 program steps, foreign programs, ticks and reverts.
  - The conclusion is `TypedToken2022GlobalInvAt … cN ∧ w.Frozen c0 cN`.
- `token2022_core_preserves_globalInv` (:2004) states the same for one handler run of any `LiveOp`.

**What remains at 0babd6a.**

- `AbstractToken2022Chain.compiled_token2022_trace_tierA` (AbstractToken2022Chain.lean:290) and `compiled_token2022_step_tierA` (:239) range over `CompiledToken2022Step` (:163). Its constructors are `external | foreign | tick | revert | corePfl`, and `corePfl` requires `o = .initPortfolio ∨ o = .setPortfolioMatcher`. No value-moving Core opcode can appear in the trace.
- The conclusion `Token2022TierAInv` drops `PflMmExact` and `Frozen`.
- An exhaustive grep at 0babd6a finds `TypedToken2022GlobalInvAt` / `TypedChainGlobalInvAtFor` used only in their definitions and in the genesis theorems (`TypedGenesisReachable.genesis_initDex_token2022_establishes_globalInv` :727, `test92_token2022_genesis_establishes_globalInv` :974, `AbstractToken2022Witness.genesis_inv`). No step or trace theorem preserves them.
- `AbstractCore21TierA` cannot stand in for it: `abstractOf` / `AbsRel` read only classic-SPL token accounts into `splBalances`. #175 made the same observation for `TierAInv.dexBacked`; this issue is about the compiled Token-2022 trace that 0babd6a deleted.
- The per-transaction exact-amount theorems in TypedToken2022Ops.lean (:595–1134) are unchanged, but no trace-level theorem composes them any more.

**Consequence.** For Token-2022 collateral, vault custody and bucket conservation across real multi-user histories (deposits, trades, liquidations and withdrawals interleaved with Token-2022 freeze/thaw/transfer) are no longer proven at the compiled level. Only the single-transaction facts remain.

**Close by.** Either restore the `live` / `core` / `trading` / `transfer` constructors in `CompiledToken2022Step`, proving their Tier-A, custody, `PflMmExact` and `Frozen` preservation from the unchanged TypedToken2022Ops handler theorems, or prove a Token-2022 `AbsRel2022` refinement for all 21 compiled Core opcodes, so that `abstractToken2022Step_tierA` applies to compiled runs. Then restore `PflMmExact` and `Frozen` in the conclusion, or prove them separately along the trace.

## How to re-run

```
git -C /home/ubuntu/build-tree/read-bec5e1c fetch -q origin
scripts/proof-ledger-check.sh origin/main        # summary line + non-SAME rows; exit 1 while A/B/C stand
python3 scripts/proof_ledger.py stmt origin/main <full.theorem.name>   # statement + fingerprint
```

The checker treats a review as stale, and reports the row as unreviewed, in two cases:

- a pinned replacement's fingerprint changes (its statement or any reachable definition);
- a changed ledger entry changes again.

After re-reviewing, record the new verdicts in `proof-ledger/make_replacements.py` and run it.

Known limits:

- `story_theorem` and other macro-generated declarations are not indexed. The `story_gov_*` and `story_incentives_*` names exist at both revisions.
- A changed *definition* is reported by name and hash. Its meaning is reviewed by hand.
