# Proof-ledger review: aee6d71 → 36a41e8 (lean-svm d8e90a6 → 2b23f06): "close all b4b24f6/0686163 Core/Withdraw review items"
One commit, **36a41e8** "Pin lean-svm 2b23f06d + harden AuditChecker + close all b4b24f6b/06861637 Core/Withdraw review items (#247, ZTS P32 H2a)", 13 files, +344 / −499.
- **Changed:** `AuditChecker` (+90 code lines), `Core/Audit/Withdraw` (P5 + 1 NV), `Core/Proofs/{Core,Withdraw}` (−209 / −45), `Impl/Withdraw` (2 lines), and the pin plus docs (pin swaps only).
- **Unchanged:** every `Verify/` file (Verify **59,857, +0**), `Audit/Core`, Abi, `Core/Check`, the AuditCheckerNeg fixtures, all program modules, `TypedCertifiedIndex` and `build-and-test.sh`. No `sorry` / `axiom` / `native_decide`.
- **Nothing compiled here (statement-level).** ProgImpl, SvmAud and "12/12 byte-identical" are upstream's claims (compile-gated).
```
LEDGER 36a41e8: 19 same, 0 changed, 0 missing-unreviewed, 207 ok, 534 WEAKER   (nothing re-pinned, nothing restored)
AUDIT  36a41e83 2b23f06d: insurance surface 5131, P1 822, 83 promises, 72 no-witness, 2 upstream Audit/ files
UPSTREAM AUDIT_SURFACE[Percolator.Core]: Impl 207, ProgImpl 2254, Audit 191, SvmAud 2119, Proofs 3064, Abi 180 -> 0.08x / 1.08x, 7/7
```
My recount reproduces 207 (87+120), 191 (78+113), 3064 (1018+2046) and 180. The checker is 470 code lines (was 380).

**Headline. Four items are really closed: P5 classic-SPL payment + frame, the reached-Core count, the dead `verify_prefix` / `bounded` theorems, and the op 7 RejectsUnsigned NV. "Close all" is not accurate. P6's #245 antecedent, nominal witnesses, the 36-module reach list, the op 22 double peel, docs naming the dead `syncLegMargins_sums`, and aee6d71 (a)-(e) are unchanged. The wrapper now copies 204 lines of lean-svm `Svm.Checker` helpers.**
## 1. Prior items (Q1). AW / PW / PC = Core/{Audit,Proofs}/{Withdraw,Core}.lean, AC = AuditChecker.lean
| item | verdict | evidence |
|---|---|---|
| op 7 P5 payment + frame | **PARTIAL** | Classic SPL is closed: AW:55-63 gives `vault −amt`, `destTok +amt` and a frame on every other existing account, from `_complete`'s `hRes.2 = VaultPost.{debit,credit,untouched}` (PW:340, :398). The clause sits under `tok.key = splTokenProgId →`, so **a Token-2022 withdraw gets no payment and no frame**. Yet `hRes.1 : PostGen` already carries a token-independent `others` (owner + data kept) and `othersNone` (AbstractToken2022VaultCpi:42-45), and neither is used, so absent keys are not framed even for SPL. `BooksAndOwnerNV` (AW:99-113) states no debit or credit. |
| P6 #245 antecedent | **OPEN** | AW:80 still has `sumOpenCachedIm ≤ totalIm →`; P6 is byte-identical. The Verify ban is intact (AC:61, :128-133), and `TypedChainTrace` / `CustodyInv` are still in Verify. Nothing reconciles them: `Svm.Spec`'s new `Reach.preserves_inv` has 0 Percolator uses, and the unconditional theorem (PW:2068) appears once, at its definition. |
| semantic witness rule | **OPEN** | `checkExistsBody` / `isOuterExistential` (AC:214-245) are untouched, so `∃ n, n = n` passes, and so does a promise conjunct under `(0 = 1) →`. New: 1-to-1 bijective pairing (AC:412-440), but still by name. `Witnessed` has 0 uses. **No new negative fixtures** (`AuditCheckerNeg/*`, `Core/Check` untouched). |
| reach whitelist 36 → Svm.{Spec,Decl} | **OPEN** | Still 36 modules (AC:62-98). Import adds `Core.Kernels` (:103), which `allowedProgReachMods` then lists twice (:103, :110). |
| reached Core counted | **CLOSED** | `ProgImpl` sums the reached-declaration ranges in the prog modules (AC:464-469) and enters the ratio (:492). 2,254 is upstream's figure (`findDeclarationRanges?`); my whole-module count is 2,667. |
| dead `*_verify_prefix` / `*_bounded` | **CLOSED** | Deleted: 3 `_wf`, 3 `_bounded` and 3 `_verify_prefix` (83 lines), plus `withdrawCollateral_{bounded,safe}` and `*_fields_readBytes`. Stale docstrings remain at PC:11 and PW:13. |
| clear/bind duplication | **PARTIAL** | Shared helpers now: `mkPortfolioSpecSat` / `mkSignerSpecSat` / `setMatcher_pfl_size_nat` / `_fits_words` (PC:348-646). But the `eval_ok_iff` pair (PC:374/400, 25+28) and the `refines_dispatch` pair (PC:649/704, 52+96) are still written twice: net −21 lines, not ~−130. `pubkeyCopy_ok_iff` cut the copy proof 120 → 15. |
| op 22 double peel | **OPEN** | `handleSetPortfolioMatcher_prefix_ok` + `_ok_preds` (PC:467, 562; 94+56) unchanged; `setPortfolioMatcher_effect` is still used once (PC:874). |
| AC duplicates `Svm.Checker` | **OPEN, worse** | 204 helper lines re-declare 23 lean-svm privates (`walkReach` 26, `walkProofReach` 16, `isUserDecl` 11, `collectDeadDecls` 9, …), plus `collectAuditReport` (157 vs 260). The blocker is on the lean-svm side: `svmDeclSurfaceMods` lacks 15 runtime modules (AC:23-27), and `isSafeExtraMod` rejects any `Verify` segment in `extraAllowed`. |
| open-leg NV for unconditional op 7 | **OPEN** | PW:2068 has no consumer and no witness. The new DEAD PROOFS rule would list it, but DEAD lists are `logInfo`, not errors (AC:509-512). |
| docs cite dead `syncLegMargins_sums` | **OPEN** | AUDIT_CORE:146, :202 and PROOFS:267. Neither aee6d71 theorem is cited in PROOFS / INVARIANTS / AUDIT_CORE. |
| aee6d71 optimizations (a)-(e) | **0 adopted** | No Verify file touched. (e): `foldl_ite_add_eq_map_sum` (PW:2028) still duplicates `foldl_ite_congr` (PW:1020). |
| also | | **Closed:** `RejectsUnsignedNV` proves adding the owner's signature alone succeeds (AW:140). **Open:** `withdrawCollateralHandler` is unnamed in Audit, refines one-way and omits the freshness loop. P7 has no NV for the `amt = 0` / margin-short arms. |
## 2. lean-svm d8e90a6 → 2b23f06 (Q2): 3 commits, 13 files, +1,660 / −731
- **#110 (72a5f22, bea15e4):** only `Spill{CertSynth,Reachability,Safe,SafeProofs,Transfer}`. No emitter (Lower*, RegAlloc, CodeGen, Optimize, `SBPF.ELF`), `CheckedArtifact` or SHA file is touched. `TypedCertifiedIndex` and the 12 leaves are untouched too, so the **ELFs are unchanged by construction**. The pin agrees across lakefile, manifest and docs; the only `d8e90a63` left is in ZTS history.
- **2b23f06 Svm:** `Spec` gains `Witnessed` / `of_promise` / `Reach.preserves_inv` and still has 0 imports. `Decl` imports and re-exports them. `Checker` adds ProgImpl, DEAD IMPL / DEAD PROOFS and `svmDeclSurfaceMods` (10 modules), and accepts `Witnessed` (:317-333). It checks Pre / Post / Extra separately with `checkExistsBody`, and **nothing ties them to the paired promise**. `Hygiene` gets `headBeta`.
- **Unchanged:** `Svm/Chain`, so `of_assembledMachine` still takes `hOk` / `hErr`. The 505 stage theorems: every root outside the 5 Spill files is in an unchanged file, and all 22 Spill-file roots are present at both pins.
- **After the pin:** lean-svm main is 2 commits further (b47696d, a9cc73b). a9cc73b adds `Verify.Memory` to `svmDeclSurfaceMods`, but 14 of the wrapper's 15 modules are still missing.
- **svm_surface.py at 36a41e8 / 2b23f06:** **today 18,305** (d8e90a6: 18,270). The +35 is all compiler (12,843 → 12,878; SpillTransfer 984). Minimal is unchanged: promises + link 5,039, MIN 3,981, MIN-A 2,423.
## 3. Weakened? Restorations (Q3)
- **Nothing on the audit surface is weakened.** P5 and `RejectsUnsignedNV` each gain a conjunct, and the refinement gains `.after` + SPL. The deleted theorems are neither promises nor ledger rows. `copy_matcherCtx_eq_writeWords` (private) gains `hDisj`.
- **`legAdlDustNat` now calls `Kernels.adlDustMargin (UInt64.ofNat eff)`** inside the P6 / NV-reached spec. The meaning is unchanged, since the only caller passes `legEffQtyNat ≤ rawBasis < 2^64`. But the spec now reuses the compiled kernel's formula, so P6 can no longer catch a dust bug.
- **Ledger:** 207 ok / 534 WEAKER, unchanged. **No restoration.** There is still no compiled genesis/init ⇒ `w.Inv` (Verify untouched), so the 5 aee6d71-demoted rows stay. `core_dispatch_withdrawCollateral` narrows its gap: backward exact payment now holds for classic SPL, but forward existence and Token-2022 are still LOST. The 2-leg and genesis op 7 rows are unchanged.
## 4. Numbers (Q4)
- Checker: reproduced above (SvmAud 2119 and ProgImpl 2254 are upstream's). Reached Core, whole module: Layout 375, TypedAccounts 199, Dispatch 55, Kernels 932, SimpleOps 314, VaultOps 211, TradeAndLiqOps 581 = 2,667. audit_surface.py: `36a41e83 2b23f06d 5131 822 83 72 2`, appended to track.tsv.
## 5. Optimizations (Q5; non-blank decl lines; compile-gated)
- **Adopted:** OPTIMIZE #3 (dead extractors, ~−100); #4's free extra (P5 SPL legs from `hRes`, ~10 lines, as predicted); #5 partly (`adlDustMargin`, dust proof in `computeMarginWithAdlFloor_eq` 22 → 1); #11(b) dead-decl as info and #11(c) ProgImpl; b4b24f6 (b) partly (−21); pubkey copy (−105).
- **Not adopted:** aee6d71 (a)-(e) (~−145..−185); #1 PVPF SHA (−560, deferred to H2b); #2 `open_checkFresh_ok` (PW:1331, 335); #4 core (`withdraw_prefix_extract` grew to 144 at PW:152; `checkAllLegsFreshLoop_expIm` PW:804, 215); #6 `Witnessed` / `mk_*_nv` (PW:1868, 1953); #7 op 22 forward (PC:910, 54); #8 fixtures (H2b); op 22 double peel (~−50..−150).
- **New:** **(N1) ~−420:** have lean-svm export its Checker helpers and take an SDK-side extra-reach list; the wrapper drops from 470 to ~50. **(N2) ~−20:** `.after` / `sMid` (PW:152 +~18, PW:303 statement +3) is discarded (`_`) by both consumers (PW:424, :2105); drop it, or derive SPL from it instead of re-calling `_complete` (PW:340). **(N3) −9:** the SPL clause is written twice (AW:55-63, PW:322-332); name it once in Impl. **(N4):** the duplicate `Kernels` (AC:110) and the stale docstrings (PC:11, PW:13).
## 6. Suggested comments
**#247:** aee6d71 + 36a41e8 review, statement-level, not compiled here.
- **Right:** aee6d71 makes the #245 ledger a constructed chain invariant inside `w.Inv`. 36a41e8: P5 now pays exactly `amt` from vault to destTok, with a frame (classic SPL, AW:55-63). The reached Core is counted (ProgImpl), the dead extractors are gone, and `RejectsUnsignedNV` shows the signature alone flips the result.
- **Remaining:**
  - (1) P6 still assumes `sumOpenCachedIm ≤ totalIm` (AW:80). The unconditional PW:2068 has no consumer while AC:128-133 bans Verify; move the trace/Inv defs out, or whitelist a shim.
  - (2) P5 is SPL-only; promote `PostGen.others` / `othersNone` unconditionally.
  - (3) Witnesses are still name-paired: `∃ n, n = n` passes, there are no new negative fixtures, and the BooksAndOwner NV omits the payment.
  - (4) Still open: reach list of 36; clear/bind pairs (PC:374/400, 649/704); op 22 double peel (PC:467/562); DEAD reports `logInfo` only; `syncLegMargins_sums` in AUDIT_CORE:146/202 and PROOFS:267; aee6d71 (a)-(e). (5) The wrapper now copies 204 lines of `Svm.Checker` helpers (N1).

**#245 residual:** P6 (AW:80) keeps the antecedent, there is no open-leg NV, and there is no compiled genesis ⇒ `w.Inv` (5 ledger rows stay WEAKER until it lands).

**lean-svm#124:** 2b23f06 review.
- **Right:** `Witnessed`, `Reach.preserves_inv`, ProgImpl and the DEAD reports. No emitter changed; surface 18,305 (+35, spill validators), minimum unchanged.
- **Open:** (1) The `Witnessed` check (Checker:317-333) does not tie Pre/Post to the paired promise. (2) `svmDeclSurfaceMods` is still missing 14 runtime modules at a9cc73b, and `isSafeExtraMod` blocks `Verify` in `extraAllowed`, so Percolator keeps a 470-line copy; export the helpers. (3) `of_assembledMachine` still takes `hOk` / `hErr`. (4) The 505 stage theorems are untouched.

Files: this review; `make_replacements.py` (comment section aee6d71..36a41e8, no rows); `audit-surface/track.tsv` +1 row. `lean-svm-surface/out` not re-committed.
