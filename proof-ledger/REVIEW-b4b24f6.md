# Proof-ledger review: 0686163 → b4b24f6 (lean-svm be6aa01 → d8e90a6): the #124 purge, `LeanSVM.Svm.*`, and the 4b9f90e items
One commit, **b4b24f6** "Pin lean-svm d8e90a63 (-57.7K purge) + LeanSVM.Svm.{Decl,Checker} + close 4b9f90e review items".
- **Changed:** lean-svm re-pinned (9 commits; `iris` / `batteries` / `Qq` dropped); `AuditChecker` rewritten on `LeanSVM.Svm.Checker`; Audit/Core gains the op 22 frame and NV pins; Proofs/Core +544 code lines; Impl moves onto `LeanSVM.Svm.Decl`.
- **Unchanged:** `Verify/` is byte-identical, so Verify is **59,518 (+0)** and no Verify statement changed textually. `Audit/Withdraw` and `Proofs/Withdraw` are byte-identical too. No `sorry` / `axiom` / `native_decide`.
- **Nothing compiled here:** byte-identity, SvmAud 2119 and "checker passes" are upstream's claims (compile-gated).
```
LEDGER b4b24f6: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER   (nothing re-pinned)
AUDIT  b4b24f6b d8e90a63: insurance surface 5121, P1 822, 83 promises, 72 no-witness, 2 upstream Audit/ files (+1 neg fixture)
UPSTREAM AUDIT_SURFACE[Percolator.Core]: Impl 206, Audit 181, SvmAud 2119, Proofs 3218, Abi 180 -> 0.88x / 1.88x, 7/7
```
My code-line recount reproduces 206 (87+119), 181 (78+103), 3218 (1227+1991) and 180. The checker is 380 code lines (was 408).

**Headline. The purge is clean: 24,896 + 20,885 + ~3,240 code LOC removed, nothing percolator needs is lost, and the build pins and codegen are untouched. On #247, op 22 now has a frame and real handler↔dispatch refinements, and every NV pins the tx. But op 7 is unchanged (P5 payment/frame, #245 in P6), witnesses are still nominal, the reach whitelist grew to 36, and the 2,667 lines of reached Core are still uncounted.**
## 1. The lean-svm purge (Q1)
- **Size.** −58,433 / +4,478 raw lines over 9 commits. The purge commits are 7ca3081 (−30,821) and 3f43b6c (−26,942), the "57.7K". Code LOC 309,699 → 263,886; files 448 → 358.
- **7ca3081 = PURGE.md T1 + T2 exactly:** 76 files, 24,896 code LOC (= 25,066 − 170). The 170 is `ReadBytesInverse`, which was **kept correctly**: Percolator imports it at `PromiseCoreDebitFwd:9`, an edge our PURGE.md missed.
- **3f43b6c = the TCB ruling:** `equiv-asymmetric-svm/` (19,099); CertifiedCounter, Issue47Regression, ProgramDataExec and UpgradeAuth (1,786, PURGE's figure); the CompileProofs `SolanaProg` front end (3,507 → 529, −2,978 against PURGE's 2,980); `ProgramLoaderLinked*`, `LoaderAgreement`, `loadedElf_execution`, `*_outcome_loader_exec`; and `replay_sound`'s `LoaderAgreement` conjunct. Still to do: 54.9K dead declarations in kept files and 12.2K of SDK automation (F).
- **Chain needs, all kept.** CheckedArtifact and `CertificateSHA256{,Chunks}` are unchanged. `executeChainTxnWithCpi_slot` moved verbatim to `Verify/ProgramTrace:42` (Percolator uses it 6× in Promise6ProgCompiledRefinement). `SBPF/ELF`, `Main.lean`, Lower*, RegAlloc, CodeGen, Optimize, `SBPF.Peephole` and `lean-toolchain` are untouched. All 89 LeanSVM modules Percolator imports exist at d8e90a6, and none of the removed loader theorems is used.
- **The 505 stage-soundness theorems (7,266 LOC) were neither composed nor deleted.** All 505 are present at d8e90a6 (503 by script; the 2 `?`-named ones checked by hand). The only new consumer is `Svm/Chain:127`, which uses `assemble_sound`. No owner decision appears in the commits or ZTS.
- **ELF.** `TypedCertifiedIndex` and the 12 leaves are unchanged; the pin agrees across lakefile, manifest, README, INVARIANTS and AUDIT_CORE; `build-and-test.sh` is unchanged. "12/12 byte-identical" is upstream's claim, plausible because no emitter changed.
- **Caveat.** lean-svm #110 changed the `SpillTransfer` / `SpillReachability` validators. They are reached through `FullCursorReplayCertificate` → `checkSpillProgFrame` (via `--why` from `TypedCertifiedCore.certified_core_full_cursor_replay_chain_step`), not through `CheckedArtifact`. So the cursor-replay chain hypotheses **changed meaning without changing text**: +163 statement lines, all compiler (§2).
## 2. `LeanSVM.Svm.*` and the surface (Q2)
- **New modules, 1,442 code LOC.**
  - **`Svm/Spec` (273) is defined but is a zero-import clean-room account-db DSL** (`Db` / `Ix` / `V` / `C` / `E` / `H` / `Step` / `Reach`), **not SURFACE §5's keep list.** It has no refinement to `Verify.World`, and Percolator does not import it.
  - `Svm/Decl` (15) only re-exports `Verify.{Query,VerifiedHandler,VerifiedCpiHandler}`; Impl/Core imports it.
  - `Svm/Chain` (205) is SURFACE §2's `ChainRefines`: ELF literal, `RawOutcome`, no-trap and determinism. But `of_assembledMachine` (:127) takes the machine refinement as hypotheses `hOk` / `hErr`, so the §2 "step 2" blocker remains. The only instance (:206) is a no-op program; no Percolator ELF instantiates it.
- **Whitelist.** The import list went 14 → 3 (`Svm.{Spec,Decl,Chain}`, AuditChecker:53). The **reach list went 33 → 36** (the old 33 plus the 3 Svm modules, :60-97), because Audit reaches `Verify.World` / `executeChainTxn` through `Core.Dispatch`. lean-svm's own `Svm.Checker` stops the walk at Decl / Chain and rejects any `Verify` module (Checker:51, :60-86). It therefore cannot audit a real `dispatch`, which is why the wrapper stays (AuditChecker:23 TODO).
- **svm_surface.py at b4b24f6 / d8e90a6.** **Today: 18,270** (be6aa01 baseline 18,107). The +163 is all compiler (12,680 → 12,843: SpillTransfer `callEntryBoxSlots` / `instBoxWrites`, via `FullCursorReplayCertificate`). **The purge removed 0 statement lines**, since all of it was unreachable. Minimal figures are unchanged: promises + link 5,039, MIN 3,981, MIN-A 2,423.
## 3. 4b9f90e / 0686163 items (Q3)
| item | verdict | evidence |
|---|---|---|
| witness rule semantic | **no, structural** | New checks: an outermost `∃` (`isOuterExistential`, :231), no `∃ _ : False`, no ∀-wrapped witness conjunct, and no promise conjunct with a literal `False` binder. Pairing is still by name (P ↔ PNV, :343-357; unchanged). `∃ n : Nat, n = n` passes, and so does a promise conjunct under `(0 = 1) →`. `Bad.lean` is unchanged, so none of the new checks has a negative test; rule 3 axioms and rule 5 are still untested. |
| SvmAud counts proof bodies | **closed** | Sizing walks with `thmValues=false` (:308); the leak check still uses `true` (:305). |
| reached Core counted | **open** | `allowedProgReachMods` (:104) is not in the `AUDIT_SURFACE` line: 2,667 lines, so **Audit / real Core = 181 / 2,667 ≈ 0.07×**. |
| loose op 14/22 NVs | **closed** | All 4 pin `LocalTxSetup`, `0 < ix.size` and the op byte (Audit/Core:81, 88, 95, 102). |
| `SetMatcherOwnerOnly` frame | **closed** | The backward clause (Audit/Core:59-68) gives the header with only `matcherCtx` changed, the slot list unchanged, and `∀ k ≠ pfl` unchanged (Proofs/Core:1065). |
| clear/bind dead | **linked** | `setMatcher_{clear,bind}_handler_refines_dispatch` (Proofs/Core:829, 898) are two-way `Contract.refines` of the handler *models* to `Core.dispatch` and feed the frame; op 7's is still one-way. Audit names no handler and the `*_verify_prefix` theorems are dead, so **deployed handlers on `.entry` are still 0.** |
| P5 payment + frame; #245 in P6 | **open** | Audit/Withdraw is byte-identical: no `VaultPost.debit` / `.credit` / `untouched` (:35), and `sumOpenCachedIm ≤ totalIm →` is still an antecedent (:71). The P7 arms and the op 7 handler are unchanged. |
## 4. Optimizations (Q4)
**Adopted from OPTIMIZE-0686163:** #3 only, and partly (clear/bind linked, not deleted). #1, #2, #4-#10 and #11(a-d) were not adopted. New in this diff (PC = Core/Proofs/Core.lean; raw lines; compile-gated):
- **(a) Dead declarations, ~77.** The 3 `*_verify_prefix` and 3 `*_bounded` theorems (PC:45-149) are used only by each other (1 and 2 occurrences).
- **(b) Share clear/bind, ~−130 (estimate).** They have different types (`VerifiedHandler (Fin 2) 1 Unit Unit` vs `(Fin 3) 1 Pubkey Pubkey`), but the same 4-word write. Yet `*_eval_ok_iff` (PC:440/484, 44/47), `*_handler_refines_dispatch` (PC:829/898, 69/118) and the two backward branches (PC:1105-1123) are written twice. Use one generic-ι lemma over the written words.
- **(c) Op 22 is peeled twice, ~−50, ≤ ~−420.** `handleSetPortfolioMatcher_ok_preds` (PC:770, 59) re-derives 5 of its 6 conjuncts from Verify's `setPortfolioMatcher_effect` (AbstractSimpleSpecs:227-241); writability is not in that statement. The effect lemma also has a frame (:237-238), but it excludes writable keys with no account. Those need their own commit lemma (the `MemStackOr` / 0-lamport argument of `commit_untouched_of_handler`, PC:1038). With that lemma, the ~612-line handler section (PC:404-1015) is needed only if the handler models are kept. Pick one route.
- **(d) AuditChecker, ~122 code lines** (:32-52, 139-260), re-declares Svm.Checker's private `walkReach` / `rangeOf` / `stripForalls` / `hasFalseBinder` / `checkExistsBody` / `isOuterExistential` / `subDirOf`. Export these and parameterize the reach predicate with a runtime boundary that admits `Verify.World` and co.; the wrapper then shrinks to ~100.
## 5. Numbers and ledger (Q5, Q6)
- **Checker:** Impl / Audit / Proofs / Abi reproduced as above. SvmAud 2119 is upstream's (it needs `findDeclarationRanges?`).
- **Reached Core:** 2,667, unchanged (Layout 375, Dispatch 55, TypedAccounts 199, Kernels 932, SimpleOps 314, VaultOps 211, TradeAndLiqOps 581).
- **audit_surface.py:** `b4b24f6b d8e90a63 5121 822 83 72 2`, unchanged; appended to track.tsv.
- **Ledger:** same counts, nothing re-pinned. The op 22 frame does not state globalInv, so `token2022_setPortfolioMatcher_preserves_globalInv` (ca1d7ab REMOVED) stays WEAKER. Op 7 rows are as in REVIEW-0686163.
## 6. Suggested comments
**#247:** b4b24f6 review, statement-level, not compiled here.
- **Right:** op 22 backward now has the full frame (Audit/Core:59-68), and clear/bind refine the real `dispatch` (Proofs/Core:829, 898). All 4 Core NVs pin `LocalTxSetup` and the op byte. SvmAud sizes with `thmValues=false` (AuditChecker:308). The ELF pins and index are unchanged.
- **Remaining:**
  - (1) Op 7 is untouched. P5 needs `VaultPost.debit` / `.credit` and `untouched` (Audit/Withdraw:35); P6 still assumes #245 (:71).
  - (2) Witnesses are nominal: `∃ n, n = n` passes `isOuterExistential` (:231), and a promise conjunct under `(0 = 1) →` passes too. Pair each witness semantically (`Witnessed P`). Add fixtures for the new outer-∃ / ∀-wrap / `∃ _ : False` / False-binder checks, rule 3 axioms and rule 5. Deployed `.entry` handlers are still 0.
  - (3) The reach whitelist is 36 modules (:60-97). Count the reached Core (2,667, :104).
  - (4) Dead: 3 `*_verify_prefix` + 3 `*_bounded` (Proofs/Core:45-149).
  - (5) Clear/bind proofs are duplicated (PC:440/484, 829/898). `_ok_preds` re-derives 5 of 6 conjuncts from `setPortfolioMatcher_effect` (AbstractSimpleSpecs:227-241), whose frame (:237) needs only an absent-writable-key lemma.

**lean-svm#124:** d8e90a6 review.
- **Right:** the purge matches the list exactly: T1 + T2 24,896 code LOC (ReadBytesInverse rightly kept, since PromiseCoreDebitFwd imports it), equiv 19,099, loader 1,786, SolanaProg −2,978. `executeChainTxnWithCpi_slot` moved (ProgramTrace:42); the emitters are untouched.
- **Open:**
  - (1) The 505 stage theorems are all still present; only `assemble_sound` gained a consumer (Svm/Chain:127). Compose or delete.
  - (2) `Svm/Spec` is a clean-room DSL, not the §5 keep list, and Percolator does not use it.
  - (3) `ChainRefines.of_assembledMachine` takes `hOk` / `hErr` (:136-147), so "RuntimeInputContract ⇒ machine refinement" is still a premise.
  - (4) `Svm.Checker` rejects `Verify` modules (:60-86), so it cannot audit a real `dispatch`; add a runtime boundary. `export` keeps Decl's names in `LeanSVM.Verify.*`, so the opaque-Decl stop (:51) likely never fires, and CheckerTest has no Decl-using fixture (unverified).
  - (5) Statement surface is 18,270 today (+163 from the #110 spill validators, via `FullCursorReplayCertificate.checkSpillProgFrame`); the minimum is 5,039 / 3,981 / 2,423.

Files: this review; `make_replacements.py` (comment section b4b24f6, no rows); `audit-surface/track.tsv` +1 row. `lean-svm-surface/out` not re-committed.
