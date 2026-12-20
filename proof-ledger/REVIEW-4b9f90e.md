# Proof-ledger review: fad1533 → 4b9f90e (lean-svm be6aa01, unchanged): #247 pivot to the real `Core.dispatch`
One commit, **4b9f90e** "Pivot #247 to REAL Percolator.Core.dispatch on VerifiedHandler + close all 6 AuditChecker holes (ZTS P29 H1)". It deletes `AuditSvm.lean` (the toy `coreModel` is gone; grep finds no reference), rewrites `Core/{Impl,Audit,Proofs,Abi}/Core.lean` and `AuditChecker.lean`, and adds the `AuditCheckerNeg/{Audit/Bad,Proofs/Secret}` fixtures. **No program module, `Verify/` file, manifest or lean-svm pin changed, so all 12 ELFs are unchanged.** Verify **59,518 (+0)**. No `sorry` / `axiom` / `native_decide` / `implemented_by`. **Nothing compiled here; "checker passes" and SvmAud 2420 are upstream's claims (compile-gated).**
```
LEDGER 4b9f90e: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER   (nothing re-pinned)
AUDIT  4b9f90e6 be6aa017: insurance surface 5121, P1 822, 83 promises, 72 no-witness, 1 upstream Audit/ file (+1 negative fixture)
UPSTREAM AUDIT_SURFACE[Percolator.Core]: Impl 87, Audit 71, SvmAud 2420, Proofs 676, Abi 80 -> 0.82x / 1.82x, 4/4
```
My code-line recount reproduces 87 / 71 / 676 / 80 (raw lines 123 / 110 / 750 / 115). The checker is 406 code lines, plus 24 for the fixtures and 9 for `Check.lean`, all uncounted.

**Headline. The 4 promises are now stated directly on `executeChainTxn … Percolator.Core.dispatch` (Audit:23-27), which is the strongest form. But they cover only ops 14 (StartWindDown) and 22 (SetPortfolioMatcher). The C0 funds promises (`BooksTrace`, `BooksExact`, `WithdrawSafe7`, `OracleOk`) were deleted, not fixed, so no funds promise remains.**
## 1. Real dispatch vs VerifiedHandler (Q1)
- **Audit uses only `windDownMetas` / `bindMatcherMetas` from Impl, never a handler.** No refinement premise is assumed: `audit_complete` is a closed term, and the only premises are `LocalTxSetup` (ConstructiveChainAuto:88: size bounds plus `Nodup` keys, so duplicate-meta transactions fall outside every promise) and `Live` on the clause at Audit:67.
- **Op 14:** `startWindDown_handler_refines_dispatch` (Proofs:279) is proved, but it is a model equality to the program's own `Core.SimpleOps.windDownAction` (:293-336) on top of the existing `windDown_refines` (Verify/RefineWindDown:55, :287), not a `verify_prefix`. Promise 1's success and effect come from the existing `op14_startWindDown_constructive` (:367). The handler supplies only the frame (:376) and promise 2, so it is a second declaration of an op the program already declares.
- **Op 22:** the proof goes straight through `dispatch_route` and `AbstractSimpleSpecs.setPortfolioMatcher_effect` (:403-450). **`clearMatcherHandler` and `bindMatcherHandler` (Impl:74-109) never reach dispatch.** Their `verify_prefix` (:100, :135) and op 14's (:64) prove each handler's own generated `.entry`, which is not the deployed code, and nothing calls them.
- **So no deployed handler runs on VerifiedHandler yet,** and 2 of Impl's 3 handlers plus all 3 `*_verify_prefix` theorems are dead audit weight.
- **The 0.82× ratio is Audit over these 87 lines, not over the program.** The promises' real subject is the Core that `dispatch` reaches: Dispatch 55, Kernels 932, SimpleOps 314, VaultOps 211, TradeAndLiqOps 581, Layout 375 and TypedAccounts 199, **2,667 code lines that no column counts** (§2). **Audit / real Core = 71 / 2,667 ≈ 0.03×**, a file-level upper bound with 2 of 21 ops covered. Impl now imports `Percolator.Layout`, which fixes review (c).

## 2. The six checker holes (line numbers are `AuditChecker.lean` lines)
| # | verdict | evidence / remaining |
|---|---|---|
| 1 LeanSVM whitelist | **narrowed, not closed** | The wildcard is replaced by explicit lists (:44-57, :61-92), but the reach list is 31 modules (≈31.8K raw lines), mostly proof-bearing `Verify.*` (ConstructiveChainAuto 159 theorems, CommitLift 96, DoStep 94, TypedStruct 76). Not restricted to Spec / Decl: be6aa01 has no `LeanSVM/Svm/` dir, so that request needs lean-svm to split one out first. The import list also admits `TxForward` / `TxCommitFrame` / `CheckedDispatch` / `StrictInput`, which the reach list does not. |
| 2 SvmAud = 0 | **closed** | `.lake/packages/lean-svm/` is resolved (:129-133) and a missing file is an error (:408). **New:** a single `thmValues = true` walk (:329) feeds SvmAud too (:387), so reached LeanSVM *proof* bodies are counted. That is an over-count, so 2420 is not like-for-like with fad1533's 148. The reference counts with `false` (`lean-audit-ins` Checker:80) and checks the bad set with `true` (:81). **New:** the `allowedProgReachMods` (:100-106) reached through dispatch are counted nowhere. |
| 3 theorem values | **closed** | `walkReach … true` (:329), and the negative test covers a theorem-value leak. |
| 4 witness | **blocklist, not semantic** | It rejects a literal `True`, an *outermost* `False →`, and bodies with no `Exists` anywhere (:270-290). These all pass: `∀ n : Nat, False → ∃ …`, `(0 = 1) → ∃ …`, `∃ _ : Unit, True` and `(∃ n, n = n) → True`. Nothing requires premises(P), and `stripForalls` (:227, :354) still strips implications. |
| 5 negative tests | **closed for the cases listed** | The fixture is now a separate module, so the production path is exercised (:458-472). Still missing: a forbidden-axiom case for rule 3 (only the type mismatch is tested), a `Percolator.Verify` or non-whitelisted LeanSVM import for rule 1, and any rule-5 test. |
| 6 `OracleOkNV` | **closed by deletion** | Op 4 is gone, and review (b) went with it. |

**New:** `allowedProg*` (:95-106) hard-codes `Percolator.Core.*`, so the checker is no longer prefix-generic. The fixture is imported by the checker itself (:2).
## 3. Promises and witnesses on the real dispatch (Q3)
- **Faithful by construction (they are about `dispatch`).** Promise 1 (Audit:34) gives success, a `status`-only change and a frame on the other accounts; promise 2 (:47) gives a rollback; promise 4 (:74) gives unsigned-call rejection. The empty-market `OracleOk` false promise no longer exists, because op 4 has no promise at all.
- **Gap, `SetMatcherOwnerOnly`:** the backward clause (:67-70) has **no frame**. It shows that ms[0]'s stored owner signed, not that a successful op 22 leaves every other account unchanged. The only frame (:66) is for the exact 3-meta, `sg = [owner]` case, so "only my owner can change my portfolio" is not stated for a portfolio passed at ms[k≠0]. Clear mode (2 metas) has its auth covered (:67, :74) but no effect promise.
- **Witnesses.** The proofs (Proofs:669-736) instantiate each promise with its full premises (`LocalTxSetup`, the op byte) on concrete chains, which is good. But **no stated NV contains `LocalTxSetup` or the op byte.**
  - The two success NVs are pinned to an effect (status flips to WINDDOWN; `matcherCtx` changes).
  - `StartWindDownRejectsFreshNV` (Audit:87-91) and `SetMatcherRejectsUnsignedNV` (:99-102) leave `ix` free, so **any failing transaction satisfies them** (an empty `ix` fails at Dispatch:14). That is the hole-6 pattern again.
- **Abi:** the 7 `#guard`s run the Lean `Core.entrypoint` (Abi:57), not ELF bytes, so there is still no real-ELF case. The ELF lift is deferred (ZTS P30 H2).
- **Ledger:** the only op 14 / 22 WEAKER rows are `token2022_{startWindDown,setPortfolioMatcher}_preserves_globalInv` (ca1d7ab REMOVED, global-invariant preservation over compiled traces). The new frames don't state globalInv, so no row is restored or re-pinned.
## 4. Suggested #247 comment
**4b9f90e review, statement-level, not compiled here.** Right:
- the promises are on the real `Core.dispatch`, the toy model is deleted, and the op 14 refinement is proved;
- Impl uses `Percolator.Layout`;
- the theorem-value walk is on, a missing file now fails, and the imported-module negative tests exist;
- the witness proofs instantiate the full premises;
- the 3 standard axioms; ELF untouched.

Remaining (C1):
- **(a) Funds promises are gone.** Re-add ops 1/4/7 on `dispatch`, with `OracleOk` covering the SimpleOps:207 snap.
- **(b) 4-bucket solvency, the capital + lock ledger, #245 with `HeaderLedger` discharged, liquidation, owner-only for every owner op, wind-down / resolve / claim, close-rent.**
- **(c) Deployed handlers on VerifiedHandler:** `verify_prefix` of the real entry, not `handler.entry`. Drop the unused clear / bind handlers or link them to dispatch.
- **(d) An ELF lift plus real-ELF Abi cases.**
- **(e) Count the reached program (2,667 lines) as Impl.**

New holes:
1. **Witness rule 4** (AuditChecker:270-290) is a blocklist. Require `PNV := ∃ args, premises(P) ∧ …`.
2. **`RejectsFreshNV` / `RejectsUnsignedNV`** (Audit:87-102) are satisfied by any failing transaction. Pin the op byte and `LocalTxSetup`.
3. **`SetMatcherOwnerOnly`'s backward clause has no frame** (Audit:67-70).
4. **SvmAud uses the `thmValues = true` walk** (:329/:387). Count with `false`, as the reference does at :80.
5. **The reached `Percolator.Core.*` is uncounted** (:100-106, :384-409).
6. **The reach whitelist is still 31 LeanSVM modules, mostly proofs** (:61-92). Missing negative tests: rule 3 axioms, a rule 1 Verify import, rule 5.

Files: this review; `make_replacements.py` (comment section 4b9f90e, no rows); `audit-surface/track.tsv` +1 row. `audit-surface/out/` not re-committed (stays at the a148dd5 baseline of LEAN-insurance.md).
