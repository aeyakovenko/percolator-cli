# Proof-ledger review: d05d826 → 1258d35 (#220 Stage 1; lean-svm 69cb22d → 9e1783a)

Date: 2026-12-17. This review is read-only. Statements, section contexts and definitions were read with
`git show` / `git diff` in the read-only tree `/home/ubuntu/build-tree/read-bec5e1c`. lean-svm was read with `git diff`
in the package checkout under `/home/ubuntu/build-tree/bc2a0c6/src/.lake/packages/lean-svm`. Nothing was rebuilt, so
every verdict below comes from reading the source.

```
before: LEDGER 1258d35: 28 same, 0 changed, 0 missing-unreviewed, 182 replaced-ok, 550 replaced-WEAKER
after:  LEDGER 1258d35: 28 same, 0 changed, 0 missing-unreviewed, 184 replaced-ok, 548 replaced-WEAKER   (pins refreshed at 1258d35)
```

**Result: 2 rows restored (EQUIVALENT), neither by #220 Stage 1: the two single-handler `compiled_withdrawInsurance_ins_buf_laws` rows, by a composition available since f8be70e. 9 WEAKER rows got refreshed notes. No reviewed row regressed.**

## Scope

The commit is proof-only:

- 23 `Verify` files change, with +2,793 / −1,580 lines.
- `Verify` grows from 37,666 to 38,879 lines (94 files, `git grep -c ''`). That is +1,213 lines, under the 40K cap.
- Outside `Verify`, the commit touches only docs and the lean-svm pin (`lakefile.toml`, `lake-manifest.json`).
- No added line contains `sorry`, `axiom`, `admit`, `native_decide`, `implemented_by` or `unsafe`.

None of the 28 SAME rows or the 182 pinned replacements changes fingerprint.

## 1. #220 ask by ask

### (a) Replace `coreRebalance` with per-op steps that carry signer and amount: PARTIAL

**What is delivered:**

- **`CoreStep.coreRebalance` is gone** (`PromiseCrossProgram6.lean`). Thirteen concrete constructors were added:
  - `insDeposit`, `insWithdraw`;
  - `depositBuffer`, `withdrawBuffer`;
  - `liqFee`, `claimReward`;
  - `settleLoser`, `badDebtCover`;
  - `sweepDustToIns`, `sweepDustToFee`, `sweepOrphanIns`, `sweepOrphanBufToFee`, `sweepOrphanBufToIns`;
  - plus the existing user, fee, front, repay, payout and tick steps.
- **Per-opcode spec.** `CoreOpSpec w op` (`Promise6ProgCompiledRefinement.lean:56`) now cases on the opcode through
  `CoreBodySpec` (`:36`). `core_committed_sim` (`:283`) maps each opcode to a `Star` of these constructors:
  - token ops go through `vaultOp_sim` (`:246`);
  - kernel ops go through `dexTrace_sim` / `dexStep_sim` (`:161`, `:232`).
- **Kernel classification.** A new kernel inductive `DexStep` (`AbstractKernelSpecsCtx.lean:328`, 10 constructors) is
  proved per handler. `HandlerBoth` gives `DexBucketsRel (opDexOk ix o)`, and `opDexOk` restricts each opcode to the step
  *kinds* it may perform. This is real per-opcode content. For example: `resolveMarket` only sweeps, `refreshLeg`
  cannot touch fee, buffer or vault, and simple ops leave every DEX bucket unchanged.

**Per-opcode table** (compiled `CoreBodySpec` → model constructors):

| Op | Auth in `CoreBodySpec` | DEX bucket relation | Model steps |
|---|---|---|---|
| 6 DepositCollateral | `slotKey ms 2 ∈ sg` | exact `+amt` (ix) to vault/capital, **or unchanged** | `userDeposit` |
| 7 WithdrawCollateral | portfolio owner signs | exact `−amt` to vault/capital, or unchanged | `vaultTradePnl`? + `userWithdraw` |
| 8 DepositInsurance | `slotKey ms 2 ∈ sg` | exact `+amt`, or unchanged | `insDeposit` |
| 9 WithdrawInsurance | `insuranceAuth` ≠ 0 signs | exact `−amt`, or unchanged | `insWithdraw` |
| 21 ClaimReward | `rewardRecipient` ≠ 0 signs | exact `−claimAmt`, or unchanged | `claimReward` |
| 24 DepositBuffer | `slotKey ms 2 ∈ sg` | exact `+amt`, or unchanged | `depositBuffer` |
| 25 WithdrawBuffer | `bufferAuth` ≠ 0 signs | exact `−amt`, or unchanged | `withdrawBuffer` |
| 0 InitDex | `slotKey ms 1 ∈ sg` | `DexBucketsEq` | none (stutter) |
| 2 CreateMarket | **`True`** | `DexBucketsEq` | none |
| 4 UpdateOracle | `oracleAuth` signs | `DexBucketsEq` | none |
| 5 InitPortfolio | `slotKey ms 2 ∈ sg` | `DexBucketsEq` | none |
| 14 StartWindDown | **`True`** (permissionless, staleness not stated) | `DexBucketsEq` | none |
| 19 CloseAccount | closer signs and owns, or market RESOLVED | `DexBucketsEq` | none |
| 22 SetPortfolioMatcher | portfolio owner signs | `DexBucketsEq` | none |
| 10 RefreshLeg | **none** | `Star` of `{pnl, loser}` | `front`/`settlePayout`/`settleLoser` |
| 11 Trade | both owners sign, distinct portfolios | `Star` of `{fee, pnl, loser}` | `chargeFee`/`front`/`settlePayout`/`settleLoser` |
| 12 Liquidate | mode 1: liquidator owner signs; mode 0: **none** | `Star` of `{liqFee, pnl, loser, badDebt if mode ≠ 1}` | `liqFee`/`badDebtCover`/… |
| 13 ClearDeadLeg | **none** | `Star` of `{pnl, loser, badDebt}` | as above |
| 16 ResolveMarket | **none** (OI = 0 not stated) | `Star` of `{sweep}` | `sweep*` |
| 17 ClaimResolved | **none** | `Star` of `{pnl, sweep}` | `front`/`settlePayout`/`sweep*` |
| 23 TradeWithMatcher | `MatcherAuth` (taker signs, LP ctx, executable matcher) | `Star` of `{fee, pnl, loser}` | as Trade |

The program source confirms that `StartWindDown`, `ResolveMarket` and the leg cranks are permissionless
(`Core/SimpleOps.lean:272`, `:287`), so a missing signer there is correct. What is missing from the spec is the
*enabling precondition* (oracle staleness, OI = 0).

**Why "partial", with `file:line`:**

1. **Kernel-op amounts are free in size; only the direction is typed.**
   - `DexBucketsRel ok D D'` (`AbstractKernelSpecsCtx.lean:382`) is an unbounded `Star` of `DexStep`s whose amounts
     are existential. They are bounded only by the bucket totals.
   - #220's own counterexample still refines. `refreshLeg`, which has no signer, admits `realizePnl 0
     D.totalInsurance` (`:332`), so the spec allows moving **all** DEX insurance into `userCash`.
   - Mode-0 `liquidate`, also unsigned, admits `liqFee f` for any `f ≤ min(totalCapital, vaultBalance)` (`:350`). That
     pays any amount of user capital out of the vault.
   - Nothing ties a kernel step's amount to the old portfolio, leg, oracle or fee bps. The per-market `MktInsStepLaw`
     conjunct of `CoreOpSpec` limits fronting to `maxFrontBps` of `I + F`. That limit does not bind when `maxFrontBps`
     is 10000.
2. **The token-op "or unchanged" disjunct is unguarded.** `depDex` / `wdrDex`
   (`PromiseCoreWaveHandlersVault.lean:201-204`) are `d' = d ∨ (…exact…)`. The identity branch is needed when the
   instruction's DEX is not `w.dexKey`, but the spec does not require that. A deposit on the tracked DEX that leaves its
   buckets unchanged also satisfies `VaultOpSpec`.
3. **The signer facts never reach the model.**
   - `core_committed_sim` uses only the bucket half of `CoreBodySpec`: `hBody.2` for trade, liquidate and matcher
     (`:309`), and `hBody` for the vault ops through `vaultOp_sim`.
   - `Percolator6World` has no signer or authority field, so `GlobalSafe` / `percolator6_compiled_trace_safe` say
     nothing about who may move a bucket.
   - The signer content exists only as a compiled-level `CoreOpSpec` conjunct. Its parts (`SimpleAuth`, `TradeAuth`,
     `LiqMode1Auth`, `MatcherAuth`, the `VaultOpSpec` auth) are new names for backward handler facts that largely
     existed before (`*_auth_spec`, `handle*_complete`).
4. **`vaultTradePnl` is now a refinement helper, and the abstract vNav and iReserved guards are vacuous.**
   - `lowerVNav` (`Promise6ProgCompiledRefinement.lean:150-155`) inserts a `CoreStep.vaultTradePnl`
     (`PromiseCrossProgram6.lean:80`) before every cash-decreasing step that would violate `a + vNav ≤ userCash`. It
     sets `vNav := userCash − amt`. These are `userWithdraw`, `chargeFee`, `liqFee` and `settleLoser`.
   - `vNav` is not in `Percolator6ChainRel`, so the model's promise that "a withdrawal or fee never touches cash
     backing vault NAV" has no compiled content.
   - Likewise `reservedZero : s.iReserved = 0` (`:145`) makes the `a + iReserved ≤ insurance` guards on `front` and
     `insWithdraw` trivial. `insFronted` is also unmapped.

### (b) Replace the `CoreRely` premise on companions with a theorem: NOT DELIVERED

`CompiledPercolator6Step.companion (rely : CoreRely …)` (`Promise6ProgRg.lean:319`) is unchanged.
`noncore_compiled_refines_star` returns a stutter from it (`Promise6ProgCompiledRefinement.lean:363`). In the new
multi-program form, `progAdm` (`:391-397`) puts `CoreRely w c (executeChainTxnWithCpi …)` into the **admissibility
predicate** of the five companions. That is a premise on the transaction's own post-state. The commit header and
PROOFS.md say this is deferred to "#220 Stage 2".

Vault and insurance Deposit/Withdraw/Takeover, which CPI into Core and debit the vault, are still not steps of any
compiled trace.

### (c) A per-opcode `OpContract` with forward existence: PARTIAL

- **Per-opcode `Spec`: yes.** `coreOpContract w op` has `Spec := CoreOpSpec w op`, which picks `CoreBodySpec o` for the
  `o` with `o.code = op`. It is not the f8be70e shared spec any more.
- **`Foot` is still generic.** It is "writable meta", with the runtime `commitTx_not_writable_eq` frame.
- **`Enabled` is the same for every opcode.** It is `CoreAdm ∧ w.Inv`, and it is never used as an enabling
  condition.
- **No forward existence.** `git grep OpContractFwd` over `Percolator/` finds no use. Only one forward fact is used:
  the existing Op 7 `op7_flat_withdraw_exists`, as a non-vacuity witness (`compiled_6prog_refinement_witness`).

So G3-style forward existence per opcode is not delivered.

## 2. Restoration check: 2 of 550 restored (neither by Stage 1)

### Restored (2): single-handler WithdrawInsurance rows

These are `TypedCoreInsBufLink.compiled_withdrawInsurance_ins_buf_laws` and
`TypedCoreLiveOpsDischarge.compiled_withdrawInsurance_ins_buf_laws` (the latter adds
`ResolvedFrontedZero m1 → ResolvedFrontedZero m2`).

| Replacement | Verdict | Premises |
|---|---|---|
| `AbstractVaultSpecs.handleWithdrawInsurance_gen` + `PromiseCoreMktInsLaw.law_withdraw` | **EQUIVALENT** | The same as the old ones: bounds, `CpiPolicyAgave pid hCpi`, `pid ≠ Token-2022`, the run. No `w.Inv`. |

How the old conclusion follows:

- `handleWithdrawInsurance_gen` (`AbstractVaultSpecsCollateral.lean:192`, the `MarketTransferSpecs.insurance` field)
  gives a slot bundle `b` with:
  - `MarketDebitFacts`: `Authorization` (signer `metas[2]`), `insuranceAuth m = metas[2] ≠ 0` and `0 < amt ≤ m.insurance`;
  - `PreGen.stPresent` / `stOwner` / `stSize` / `stMagic`;
  - `PostGen.stateCommit`: the committed account at `b.key 1`, with the same owner and size and
    `Market.readBytes = {m with insurance := m.insurance − amt}`.
- From these, `insuranceAuth` signs, insurance strictly drops, and `insFronted` and `status` are equal.
- `law_withdraw` gives `MktInsStepLaw`.
- The **1fe22d9** `MktBufStepLaw`, which is not defined at head, holds by its top-up branch: `B2 = B1`, `F2 = F1`,
  status kept. Its resolution clause holds by status and `F` kept. This is the deleted 1fe22d9
  `mktBufStepLaw_of_keepRecord` argument and is pure unfolding.
- `ResolvedFrontedZero` is preserved the same way.

All three ingredients have existed since f8be70e (`law_withdraw` is from G5). The row was missed at f8be70e, fc374b5 and
d05d826 because only the 21-opcode law was tested against it. It is the same kind of late find as
`core_entrypoint_protocol` at f8be70e.

### MktBufStepLaw rows over all opcodes (2): still WEAKER

These are `compiled_core_liveOp_tracked_market_ins_buf_laws` and `compiled_core_liveOps_discharge_ins_buf_laws`.

`MktBufStepLaw` exists again (`AbstractInsuranceSpecs.lean:992`). `core_dispatch_mktBufStepLaw` /
`core_op_mktBufStepLaw` (`PromiseCoreMktInsLaw.lean:213-231`) discharge it for 21 of 21 opcodes under the usual G1
premises, all of which hold on reachable states. But it is a **new definition under the old name**
(1fe22d9 `TypedBufferNavAndBounty.lean:111`):

| Clause | 1fe22d9 | 1258d35 |
|---|---|---|
| Resolved is sticky | yes | yes |
| Resolution ⇒ `insFronted = 0` | in the law | only in `MktInsStepLaw` (so recoverable) |
| Signed buffer withdraw | `B2 ≤ B1 ∧ I2 = I1 ∧ F2 = F1` | `B2 ≤ B1 ∧ cumBadDebtPaid` kept (**no I/F frame**) |
| Top-up | `B1 ≤ B2 ∧ F2 ≤ F1 ∧ status kept` | `B1 ≤ B2 ∧ cumBadDebtPaid` kept (no status, no F) |
| Charge | `B2 ≤ B1 ∧ I1+F1 ≤ I2+F2 ∧ BufStatusMono` | `B2 < B1 ∧ cum' = cum + (B1 − B2)` (**new bad-debt link**, no I+F, no status mono) |
| Resolution / claim sweep | `BufResolvedSweep`: exact `dustSweepSpec` routing | `bufferAuth ≠ 0 ⇒ B1 ≤ B2`; **nothing** when `bufferAuth = 0` |

The head conjunction `MktInsStepLaw ∧ MktBufStepLaw` does not imply the old law. Take a step where `insuranceAuth` and
`bufferAuth` both sign, `I` and `B` both drop and status is kept:

- head allows it (both "signed" branches);
- old branch 1 needs `I2 = I1`;
- old branch 3 needs `I1 + F1 ≤ I2 + F2`.

An orphan-buffer sweep on resolution (`bufferAuth = 0`) is also unconstrained at head, where the old law required the
exact routing.

The head law gains something the old one lacked, the `cumBadDebtPaid` link. It is still not the old guarantee. The row
notes are rewritten, because the f8be70e note "MktBufStepLaw no longer exists at head" is now stale.

### Buffer / pool-NAV trace rows (6): still WEAKER

These are `agaveTrace_general_pool_nav`, `interleaved_agave_module_pool_nav`, `history_pool_nav`,
`compiled_core_and_pool_trace_nav`, `lp_no_dilution_over_full_interleaved_trace` and
`combinedBufTrace_refines_bufferTrace`.

The new `buf_lp_share_conservation_unconditional_core` (`PromiseCoreMktInsLaw.lean:405`) is buffer cash/shares ratio
monotonicity over `CompiledBufStep` (`:351-365`):

- **`CompiledBufStep.core` carries `inv : w.Inv c` per step**, which is not derived along the ledger trace. This is the
  same defect as the insurance twin.
- **It also carries `noBadDebt : cumBadDebtPaid m2 = cumBadDebtPaid m1`.** Core steps that charge the buffer are
  excluded from the trace by construction, not handled. Excluding them is economically why the ratio can be monotone,
  but it means "unconditional" covers only non-charging steps.
- `ModuleBufStep` carries `layout` and `contract` premises.
- There is no `BufferTrace` (cumIn/cumOut/cumCharged), no combined insurance+buffer snapshot log and no `w.Inv cN`.

None of the old conclusions follows.

### S10 / A-cluster and vault/insurance cross-program rows: still WEAKER

These need either a `CoreWorld` refinement (`flat_exit_lifts_to_compiled`, still open per PROOFS.md G2) or companion
CPI steps in the trace. Ask (b) is not delivered, and the model tracks only aggregate buckets of one DEX (no portfolio,
LP share or queue identity), so none of the 30 A-cluster rows is implied. The vault / insurance / reward / governance
parts of `GlobalSafe` are still carried from `s₀` by companion stutters.

### Other new or changed theorems

There are 40 new and 37 changed public theorems (`proof_ledger.py index` d05d826 vs 1258d35). All were scanned against the
WEAKER clusters.

- The new `*_auth_spec` theorems (`simple_auth_spec`, `trade_auth_spec`, `liq_mode1_auth_spec`,
  `tradeWithMatcher_auth_spec`) give signer facts only. They restore no row. For example,
  `handleCloseAccount_guard_spec` also needs zero capital/MM/IM, flat legs and lamport transfer.
- `simple_auth_spec` narrows the `dispatchFrame` delta (b); its note is updated.
- The `_21` frames cited by the two PARTIAL notes (`core_dispatch_oracle_field_frame_21`,
  `core_dispatch_nonbankrupt_preserves_{buffer,cumBadDebtPaid}_21`) are still present
  (`PromiseCoreWaveHandlersLiq.lean:1121-1146`).
- Removed: the three `*_refines_stutter` refinement theorems and the private-ish `postGen_law`. None of them is a ledger
  replacement.

## 3. lean-svm 69cb22d → 9e1783a (9 commits, 31 files): no reachable definition changed

Every touched declaration was listed from `git diff -U0 … | grep '^@@'` hunk headers, and each `def`, `structure` and
`abbrev` hunk was read. The definition changes fall into four groups.

**Semantic change, not reached:**

- `SBPF/V3Machine.v3StepAt` CALL_REG now pushes the frame before the bounds check and relaxes the
  instruction-boundary test. `hasSlotBoundary` and its lemmas are deleted.
- The files that transitively import `V3Machine` are `V3MachineCu`, `AgaveRefinementPilot`, `CostedLiveness`,
  `CostedSyscallRegression`, `DiffOracle(Vectors)`, `HygieneCheck`, the umbrellas and Examples.
- No Percolator file names any declaration from them (git grep).
- `Compiler/CheckedArtifact`'s import closure does not contain `V3Machine`, so the `TypedCertified*` rows'
  `CheckedArtifact` path is unaffected.
- `CheckedElfExec` is a Percolator `abbrev` (`TypedCertifiedElfBridge.lean:126`) over `Compiler.ProgramMachine`
  (`machineRun` / `MachineHalts` / `ArtifactBinding`), not over the V3 VM. The lean-svm names it and `PromiseCertifiedForward`
  use (`CheckedCursorRuntimeObligations` / `CheckedCursorMachineOutcome` in `Verify/CheckedProgramAuto`,
  `StackSpAccAgreement` in `Verify/CertifiedProgramAuto`) live in files outside the `V3Machine` reverse import closure.
  Neither LeanSVM nor Percolator imports the `equiv-asymmetric-svm` subpackage.

**Moved verbatim:**

- The `neg32Opc`/`callRegOpc`/`leOpc`/`beOpc`/`jmp32*Opc` constants moved from `V3Decode` to `SBPF/ISA` with identical
  bodies. `V3Decode` re-exports them.
- `ChainInvTactic.star_single` / `star_trans` became `ProgramTrace.Star.single` / `Star.trans` with the same statements.

**Equivalent redefinitions:**

- `TxCpiFrameAuto.Rec` became `abbrev Rec := WSpan`. `Rec.iff_sub` proves the old body `(x − b).toNat < n`.
- `ActPost` now `extends AccountFrameAuto.StepFrame` (`mem`, `stack`, `slotEq`) plus `cfg`.
  `StepFrame.iff_symFrame : StepFrame W k s s' ↔ SymFrame W s s' ∧ StackStep s s' k`, so it equals the old
  `SymFrame ∧ StackStep ∧ CfgEq`.
- `CpiSlotCallReady` lost the field `infoBound`, which is now the unconditional theorem `cpiCallArgs_info_bound`.
- `WritableSlotCommit` lost the field `acct`, which is now a theorem from `lookup`.
- No Percolator file names `CpiSlotCallReady` or `WritableSlotCommit`. `ActPost` / `Rec` are used only by footprint
  helpers (`PromiseCompanionFootprints`, `PromiseCoreKernelFootprints`, `PromiseVaultWithdrawStack`), which are not
  ledger rows. Their `.fr` / `.sp` accessors became `.toSymFrame` / `.stack`.

**Proof-only or additive:**

- Proof-only: the `CertifiedAdmissibility`/`CertifiedIR`/`LowerNarrowMask`/`LowerScalar`/`Layout` proofs became
  `grind`.
- Tactic-only: `AutoCong`, `MetaTacticCore`, `StepWp`, `TxForward`, `DispatchWaveAuto`, `ExecAuto`, `HandlerAuto`,
  `MonoTransportTactic`, `AccountHeaderTactic`, and the `@[grind]` / `@[auto_cong_*]` attributes.
- Additive in `OpContractAuto`: `refines_star`, `MultiProgTxStep`, `multiProg_refines_star`, `multiProg_preserves_inv`.
  `refines_stutter` is re-derived with the same statement.

## 4. Slop and conditional theorems

1. **The model step is used to make the refinement go through.** `CoreStep.vaultTradePnl` (`PromiseCrossProgram6.lean:80`)
   is the only model step that `lowerVNav` (`Promise6ProgCompiledRefinement.lean:150`) uses. Its purpose is to satisfy
   the `vNav` guard of the next step, and `vNav` / `insFronted` / `iReserved` are not mapped by the refinement relation.
   The headline docstrings say "amount/signer-bounded per-opcode constructors"; the model constructors carry no
   signer at all.
2. **The companion premise only moved.** `progAdm` (`:391-397`) states `CoreRely` on the transaction's own post-state.
   `percolator6_multiProg_*` is therefore unconditional only for Core and the two matchers, as before.
3. **`buf_lp_share_conservation_unconditional_core` is conditional despite its name** (`PromiseCoreMktInsLaw.lean:405`).
   Each trace step must carry `inv` and `noBadDebt`, as described in section 2.
4. **`CoreBodySpec` has weak arms** (`Promise6ProgCompiledRefinement.lean:36-53`):
   - `SimpleAuth … | _ => True` (`PromiseCoreWaveHandlersSimple.lean:684`) covers CreateMarket and StartWindDown;
   - the unguarded `d' = d` disjunct in every token op;
   - the kernel ops have existential amounts.
5. **`coreOpContract.Enabled`** is the same for every opcode and is never exercised (no `OpContractFwd`).

**LOC.** Of the +1,213 lines:

- About 270 are the refinement file (`dexStep_sim`, `vaultOp_sim`, `core_committed_sim`, the multi-program form);
- about 190 are `PromiseCoreMktInsLaw` (buffer law across 21 ops plus buffer share conservation);
- about 230 are kernel `DexStep` / `BufRel` / `MktRel.dex` (`AbstractKernelSpecs*`);
- the rest re-threads `HandlerBoth` (`DexBucketsRel` + `BufRel`) through the eight wave-handler files.

What these lines deliver:

- per-opcode DEX-bucket step *kinds* (new, real);
- `MktBufStepLaw` with a bad-debt link across 21 ops (new, real, but not the old law);
- a refinement whose abstract content beyond G1 is the kind classification only.

Partly justified: the kind classification and `cumBadDebtPaid` link are genuine compiled facts. They do not restore any
#200 row, and #220's closure criterion (G2 rows restored) is not met.

## Verdict for 1258d35

- No reviewed row changed and no premise was added to a pinned theorem.
- The lean-svm bump changes no definition that a reviewed row reaches.
- 2 rows restored (the single-handler `compiled_withdrawInsurance_ins_buf_laws` pair, EQUIVALENT, available since f8be70e);
  548 WEAKER; 9 WEAKER notes refreshed (`make_replacements.py` block `_P12`). One of those is `dispatchFrame`: delta (b)
  is narrowed because `simple_auth_spec` now gives the UpdateOracle authority on a `serializeTxWithCpi … hCpi` run, but
  `lastOracleSlot < slot` is still only on `serializeTx`.
- #220: (a) PARTIAL, (b) NOT delivered (explicitly "Stage 2"), (c) PARTIAL (per-op `Spec` only; no forward
  existence). #220's G2 closure criterion is not met.
