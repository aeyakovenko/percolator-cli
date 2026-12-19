# Audit surface: InsuranceModule promises (percolator-lean a148dd5, lean-svm 5430cfce)

The surface is what an auditor must read once the kernel has checked every proof. Proof bodies are not counted, and LOC means non-blank lines with comments removed.
Reproduce: `nice python3 audit_surface.py --perc <clone> --perc-rev a148dd5 --svm <lean-svm clone> --svm-rev 5430cfce --promises promises-insurance.tsv --out out [--loose]`. The analysis is static and read-only (`git archive`); rows are in `out/closure.tsv` and `out/per-promise.tsv`.

## Totals (strict; loose upper bound in brackets)
| part | LOC | decls | content |
|---|---:|---:|---|
| P1 program | **822** | 142 | closure of `InsuranceModule.entrypoint`: `InsuranceModule.lean` 728 (its theorems excluded) + `Layout.lean` 94 |
| P2 statements | **788** | 83 | `promises-insurance.tsv`: ledger insurance rows, INVARIANTS rows 18/19/23 and the InsuranceModule row, `certified_insuranceModule_*` |
| P3 spec defs | 1,297 | 271 | Verify defs, structures, notations and `variable` binders reached |
| P3 lemma statements | 178 | 18 | lemmas whose statements P2 types cite, e.g. `withdrawalKRun` (67 lines) behind `compiled_withdraw_*` |
| P3 other program | 2,036 | 174 | **all of Core** (`Core.dispatch`, 21 handlers, kernels), reached through the CPI target in families E and H |
| **surface** | **5,121** [6,712] | | **6.2× P1** [7.2×]; 3.8× with Core excluded (3,085, since Core code is Core's own P1); 2.75× for statements + spec alone (2,263) |

Verdict: **not a win** (target ≤2×). Even with Core excluded, the statements plus spec defs are 2.75× the program.

## Per-promise split (closures overlap, so the rows don't add up; full table in `out/per-family.tsv`, per theorem in `out/per-promise.tsv`)
| family | # | P2 | closure excl P1 | of which Core | O1 (of which compiler) |
|---|--:|--:|--:|--:|--:|
| A certified ELF `certified_insuranceModule_*_sound` | 2 | 15 | 224 | 1 | 13,901 (10,750) |
| B handler specs `compiled_*`, `insuranceModule_*` | 24 | 213 | 581 | 1 | 2,120 (0) |
| C tx specs `tx_*` | 7 | 46 | 349 | 1 | 1,921 (0) |
| D delayed-exit forward `request/cancel/close_*`, `withdraw_zero_*` | 22 | 136 | 359 | 0 | 13,606 (9,945) |
| E CPI settlement `withdraw_cpi_settled/checked`, lifecycle traces | 8 | 288 | 2,825 | 2,035 | 14,421 (9,953) |
| F Op 2 contract `withdraw_bounded/enabled/eval_ok_iff` | 5 | 20 | 181 | 0 | 1,680 (0) |
| G LP economics `ins_lp_share_conservation*`, cap rows | 6 | 51 | 267 | 1 | 1,982 (0) |
| H Core ins/buf laws `core_dispatch_mkt{Ins,Buf}StepLaw` | 9 | 19 | 2,713 | 2,036 | 2,679 (0) |

68 of the 83 promises close in under 300 Percolator LOC. Core enters only through the CPI and Core-law rows (E, H). The compiler chain enters only through `CheckedArtifact`, in A plus the `*_checked` theorems of D and E.

## 10 largest declarations in P3 (Percolator)
- `handleLiquidate` 154, `Kernels.tradeCore` 142, `handleTradeWithMatcher` 74, `handleCreateMarket` 68, `handleUpdateOracle` 68
- `withdrawalKRun` (statement) 67, `InsExitStep` 60, `bilateralReduceCore` 57, `handleTrade` 52, `Core.dispatch` 47
- Excluding Core, the largest are `MarketTransferSpecs` 39, `depositRun` 33, `CoreLedger` 33, `PostGen` 32 and `txWithdrawalRun` 32.

## P4: witnesses (column `witness` in `promises-insurance.tsv`; the tally is printed in `out/summary.tsv`)
- **Witnessed: 3**, all model-level or negative witnesses (5 statements, 17 LOC, closures 14–415 LOC): `ins_ledger_witness` for `ins_lp_share_conservation`, `ins_exit_witness` plus the self `∃ Play` for `ins_delayed_exit_request_cap_fair`, and `unguardedWithdraw_not_bounded` (negative) for `withdraw_bounded`. `percolator6_trace_witness` and `master_promise_layers_inhabited` cover the 6-program model only.
- **U: 8.** No premise bundle, so vacuity does not apply (arithmetic, iff, unconditional), e.g. `cancel_enabled`, `nav_ok_overflow_saturates`, `law_withdraw`.
- **No witness: 72** = 36 **C-run** (premise: a successful handler or dispatch run; all of B and C, most of G and H) + 31 **C-setup** (premise: `Prefix`, `LocalTxSetup`, `CoreLedger`, `Registered`, `WithdrawEnabled` or `CheckedArtifact`; A, D, E, F) + 5 **C-trace** (premise: a trace, inhabited only by the empty one). `ins_buf_*_exists` and `cpiWithdrawInsurance_exists` are conditional forward existence, not witnesses.
- No closed term builds any of these premises for an insurance transaction. The concrete `LocalTxSetup`s are Core-only (`compiled_6prog_refinement_witness`, `PromiseCoreTradeFwd.partial_witness`). `CheckedArtifact 29352 d7bb…` is never constructed in Lean: `TypedCertifiedElfNonVacuity` uses a toy `helperCallProg`. The `Hygiene` vacuity lints are not witnesses.

## O1: lean-svm reached (one-time cost)
- **15,437** of LeanSVM's 69,583 non-theorem LOC are reached.
- Semantics 4,677. P1 alone needs 1,881: `Runtime` 810, the `svm_struct` elaborator 299, `Query` 149, `Input` 147, `Sha256` 84, `CPI` 70.
- Compiler / ELF chain 10,760, all through `CheckedArtifact` (`LowerRegFacts`, `LowerNarrowMask`, `LowerHelperABI`, `OptimizeEndToEnd`, `CodeGen`). Largest O1 definitions: `elabSvmStruct` 298, `defaultCpiHandler` 281, `emitStmtWith` 189, `elabSvmAccounts` 146, `generateFuncCodeWith` 120.

## O2: trusted base beyond the kernel (both trees, code with comments stripped; `out/o2-trusted.tsv`)
- No `axiom`, `sorry`, `native_decide`, `ofReduceBool`, `extern` or `opaque`. None of these reaches the surface: `implemented_by` ×2 and `unsafe` ×3 (all in `Hygiene.lean`), `@[csimp]` ×30, 123 meta `partial def`s. Witnesses use `decide +kernel`, which the kernel checks.
- **The ELF↔Lean link is trusted at build time.** No `CheckedArtifact` is ever constructed in Lean. `build-and-test.sh` runs the natively compiled `lean-svm build … --certify`, so the `validate* = true` fields run as native code, a trust level comparable to `native_decide`. `check_certified_artifacts.py` then checks only index parity, ELF size and SHA-256.
- Also trusted: the Lean toolchain, and Batteries/Iris/Qq (not measured). Doc drift: INVARIANTS gives `insurance_module.so` as 27,944 B, but the Lean pin is 29,352 B.

## Approximation and error modes
- **Extraction.** A theorem's statement runs up to the first depth-0 `:=` (skipping `let`/`have :=`). A `variable` counts only if its names are used. Theorems cited inside types count by statement, e.g. `compiled_withdraw_*` := `type_of% (withdrawalKRun …)`, a private 67-line lemma.
- **Resolution.** Namespaces, `open`s (relative ones too) and the import closure, longest dotted prefix first. Private names and `local notation` are file-scoped. Custom commands (`svm_struct`, `view_write`, `checked_dispatch`) map to their generator; macros and elaborators are leaves.
- **Fields and instances.** `x.f` and `.ctor` resolve only against types already reached. An instance counts only if its header names a reached type and its class is reached or from Lean core.
- **Misses:** unification-only instances, symbolic notation, coercions, `.eq_def`. **Over-counts:** whole structures, proof terms inside defs. `--loose` (short-name suffix matching) is the upper bound, dominated by Core and compiler code.
- **Checks.** The parse finds 2,273 theorems and 1,723 defs, matching grep. The closure of `certified_..._withdraw_sound` contains `CheckedArtifact`, `HandlerGuarantee`, `peekPoolKind`, `OpcodeInput`, `CheckedCursorRuntimeObligations` and its 4 `compiled_*` statements. The closure of `withdraw_cpi_settled` contains `CoreLedger`, `withdrawFullContract`, `Core.dispatch` and `LedgerFunds`. `Distinct10` is only derived inside proofs and appears in no statement.
