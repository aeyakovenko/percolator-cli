# Proof-ledger review: 1ae80c7 → fad1533 (lean-svm be6aa01, unchanged): #247 C0, checker + Core slice
One commit, **fad1533** "Add audit-surface checker and Core C0 audit slice (#247 C0, ZTS P28 H1)". It adds `AuditChecker.lean` (290 lines), `AuditSvm.lean` (194), `Core/{Impl,Audit,Proofs,Abi}/Core.lean` and `Core/Check.lean`. `Check.lean` is imported by `Percolator.lean` and run in `build-and-test.sh`. **No program module or `Verify/` file changed, and the manifest is unchanged, so every ELF is unchanged.** Verify **59,518 (+0)**, but 949 new proof lines sit in `Core/Proofs`, outside the soft-cap metric. No `sorry` / `axiom` / `native_decide` / `implemented_by` / `variable`. Method: read-only `git show` / `archive`, line-by-line reading, `diff` against our clean room. **Nothing compiled here; every "checker passes" claim is upstream's (compile-gated).**
```
LEDGER fad1533: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER   (no row touches the new files; nothing re-pinned)
AUDIT  fad15331 be6aa017: insurance surface 5121, P1 822, 83 promises, 72 no-witness, 1 upstream Audit/ file (Core/Audit/Core.lean)
UPSTREAM AUDIT_SURFACE[Percolator.Core]: Impl 194, Audit 89, SvmAud 148, Proofs 863, Abi 132 -> 0.46x / 1.46x, 4/4
```
My code-line recount reproduces 194 / 89 / 863 / 132. SvmAud 148 needs a build to reproduce; the upper bound is AuditSvm's 154 code lines.

**Headline. The checker is a faithful, enforcing port of ours. But C0's 4 promises are proved about `coreModel`, a 194-line model in a private DSL (`Percolator.AuditSvm`), which nothing ties to the program.**
- No file outside the 6 new ones references `coreModel`, `Core.Impl` or `AuditSvm`. There is no `verify_prefix` refinement to `Core.Dispatch` (§3) and no VerifiedHandler.
- The real Core is ≈2,100 code lines (Kernels 932, TradeAndLiqOps 581, SimpleOps 314, VaultOps 211, Dispatch 55) plus Layout 375. **So 0.46× is Audit over a 3-op model, not yet the §1 metric.**

## 1. Checker (Percolator/AuditChecker.lean; line numbers are file lines)
The 5 rules are near-verbatim from cleanroom `lean-audit-ins/Svm/Checker.lean`, keyed by a program prefix. Upstream adds a type check that `audit_complete : AllPromises` (:190-196) and rule 4, neither of which the reference has. It drops the reference's UNUSED Svm / Proofs pass.
- **Enforcing:** `#audit_check` uses `logError`. The default `lake build Percolator` imports `Core.Check`, and `build-and-test.sh` adds `-DwarningAsError`. There is no `.github/` CI. §5 C0 asked for report-only first; going straight to enforcing is fine.

| rule | verdict | holes |
|---|---|---|
| (1) imports | ✓ Impl may import core / LeanSVM / AuditSvm / Impl; Audit additionally Audit (:47-53). | `isLeanSvmMod` (:37) whitelists **all of `LeanSVM.*`**, including `LeanSVM.Verify.*` proofs, where §4 says Svm/ only. `Percolator.AuditSvm.*` and `Abi/` get no import rule. **Impl cannot import `Percolator.Layout`**, so sizes, magics and offsets are retyped literals (Impl:26-65), and no `#guard` pins them to Layout. |
| (2) reach | ✓ walks definition values, so proofs inside defs are followed (:111). | The bad-set walk uses `thmValues = false` (:184); the reference uses `true` (ref :81), so Audit theorem proofs are not walked. The same LeanSVM-wide whitelist applies (:56). |
| (3) axioms | ✓ `collectAxioms audit_complete` ⊆ {propext, Choice, Quot.sound}, plus type defEq `AllPromises`. | `AllPromises` is found by name, not by module, which is fine today. |
| (4) witness | Only a **nominal name pairing:** a conjunct head `P` needs a conjunct `PNV` / `PWitness` (:148, :205-218). | `def FooNV : Prop := True` passes. `stripForalls` (:130) also strips implications, so `∀ W p, False → BooksTrace W p` counts as BooksTrace. A bundle conjunct (like the clean room's `CorePromises`) counts as 1 promise. A bound-variable head is silently dropped. Audit Props outside `AllPromises` are unchecked. |
| (5) report | ✓ Impl / Audit / SvmAud / Proofs / Abi plus both ratios. | `srcPath` is cwd-relative and behind `pathExists` (:232), so **reached LeanSVM lines (in `.lake/packages`) count 0 silently**, which will happen once C2 moves to lean-svm. A wrong cwd yields an all-zero table with no error. The checker (241 code lines) and `Check.lean` are uncounted. |

- **Negative test (:273-290).** The `SelfTest` decls are in the same module, so `modOf = none` and only the name-based `isForbiddenLocalConst` branch (:119) runs. **The production path** (imported module, :116) **is untested**, and rules 1, 3 and 4 have no negative test at all.
- **Source vs term.** `export`, `open`, instances, macros and private defs elaborate to real constants, so the module walk catches them. `implemented_by` / `extern` / `csimp` would change only what the compiled `#guard`s run, and nothing flags them (none are present now). Only modules imported by `Check.lean` are seen: an unimported `Audit/` file is invisible.

## 2. Core C0 slice (`Core/Audit/Core.lean`); all 4 are our clean-room `Audit/Core.lean` defs, verbatim apart from `OracleOk`
| promise | kind | notes |
|---|---|---|
| `BooksTrace` :39 | Real trace invariant | `cap + ins ≤ vaultBalance` covers only 2 of the 4 buckets (the clean room's `SystemSolvent` has 4). It holds only over traces of ops 1/4/7 plus foreign programs; the other ~18 of Dispatch's 21 handlers are absent from `Reach`. |
| `BooksExact` :42 | Restated effect (Δvault = Δcap + Δins) | Nothing promises that a deposit credits the portfolio. |
| `WithdrawSafe7` :93 | **Real** (IM at current marks via 8-leg `expMN`) | Premises are pre-state only, but it is conditional on `HeaderLedger` (:90, Σ cachedIm ≤ totalIm), which C0 never discharges. The clean room's `WithdrawSafeTrace` does; #245 asks for the equality. `Wd.legC` is a straight port of clean-room op 7, which #247 §2 calls faithful. There is no op 7 ELF case, and it was not line-checked against Kernels here. |
| `OracleOk` :99 | Restated guards (signer, slot advance, clamp) | **False on the real handler (counterexample below).** |

- **`OracleOk` vs `handleUpdateOracle`.** When `oiL = oiS = rawL = rawS = 0`, the real handler fast-snaps with **no clamp** (SimpleOps.lean:207). The model always clamps when mark ≠ 0 (Impl:146-147). It also adds `maxMove ≤ BPS` (Impl:143), which the real handler lacks. The model omits the halved clamp on consecutive slots (:214), funding, the OI cap (:235), `applySidePay`'s k writes (:253) and `premiumEwma` (:257). **Op 4 is the clean room's toy, yet Impl:5 calls the slice "Faithful byte-level".**
- **Witnesses** (Proofs:890-943, `decide +kernel` over a `noopW` world). `BooksTraceNV`, `BooksExactNV` (op 1 only) and `WithdrawSafe7NV` (leg 0 live, cIm = expM = 1e5 = totalIm) inhabit their full premise sets. **`OracleOkNV` omits `mark ≠ 0`, so the clamp branch is not visibly witnessed** (the fixture's mark is 1e6).
- **Abi** (12 `#guard`s): they test `coreModel` against hand-written expected values. **None is a real-ELF case**, whereas the clean room has 220/229 for insurance and 33/33 and 43/43 for Core.
## 3. Suggested #247 comment
**fad1533 (C0) review, statement-level, not compiled here.** Good:
- the checker is our reference's 5 rules, keyed per program and enforcing in the default `lake build`;
- the reach walk follows definition bodies;
- it adds a type check on `audit_complete` and a witness rule;
- 4/4 promises are proved with the 3 standard axioms, with the ELF untouched;
- `WithdrawSafe7` is a real IM-at-current-marks promise.
Missing vs §3 / §5:
- **(a) `coreModel` is not the program.** There is no refinement to `Core.Dispatch` and no VerifiedHandler, and Abi has no real-ELF case. Until one exists, the 4 promises (and the 0.46×) are about a model.
- **(b) Op 4 is unfaithful.** `OracleOk`'s clamp fails on the real empty-market snap (SimpleOps.lean:207 vs Impl:146), and `applySidePay` / `premiumEwma` / funding / the OI cap are missing. Drop "Faithful" (Impl:5) or model them.
- **(c) Constants.** Let Impl import `Percolator.Layout`, or `#guard` every literal against it.
- **(d) C1 not started:** 4-bucket solvency, the capital + lock ledger, the #245 equality with `HeaderLedger` discharged on traces, liquidation, owner-only, wind-down, close-rent.
Checker holes:
1. `LeanSVM.*` is whitelisted wholesale (AuditChecker:37/48/56). This is latent today but bites once C2 moves onto lean-svm. Restrict it to `LeanSVM.Svm.{Spec,Decl}`.
2. SvmAud silently counts LeanSVM as 0 (:232). Resolve the package path and fail if a file is missing.
3. Walk theorem values in the bad-set (:184), as the reference does at :81.
4. The witness rule is name-only (:148, :205-218). Require `PNV` to be `∃ …, premises(P) ∧ …`, or at least reject a `True` / `False →` body.
5. The negative test covers only the same-module path (:273-290). Add an imported-module leak test and negative tests for rules 1, 3 and 4.
6. `OracleOkNV` should state `mark ≠ 0`.

Files: this review; `make_replacements.py` (comment section fad1533, no rows; replacements.tsv not re-pinned); `audit-surface/track.tsv` +1 row.
