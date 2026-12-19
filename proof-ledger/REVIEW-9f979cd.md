# Proof-ledger review: 9d8b384 → 9f979cd (lean-svm 5430cfc → be6aa01)

One upstream commit, **9f979cd** "Pin lean-svm be6aa01 (VerifiedHandler DSL) and deduplicate Vault/Ins withdraw proofs (#232, #240)". It references the issues but does not close them; both stay OPEN.
**Changed:** 5 Verify files, docs, `ZTS.md` and the lean-svm pin (`lakefile.toml` / `lake-manifest.json`). No program source, `TypedCertified*` leaf, ELF SHA pin or script changed. No new `sorry` / `axiom` / `native_decide` / `opaque` in either repo's diff. **Verify LOC 59,280 → 59,204 (−76):** PayFwd −75, InsBufWithdrawCpi −38, VaultDelayedExitFwd +37. Method: read-only `git show` / `diff`, the checker, and a fingerprint diff of every public decl. **Nothing compiled here; compile-gated on proofs-9f979cd.**

```
LEDGER 9f979cd before: 19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER
LEDGER 9f979cd after:  19 same, 0 changed, 0 missing-unreviewed, 212 ok, 529 WEAKER   (replacements.tsv: reviewed_at column only)
```

| Q | Answer |
|---|---|
| 1 DSL | **Partial #232 point 1; nothing for point 2.** Details in §1 |
| 2 dedup | **No weakening, and the full-burn family is not merged.** All 130 public theorems in the 5 files (by file path) have identical statement and fingerprint (incl. transitive Percolator defs). Only private helpers were added (§2). The partial and full families (`withdrawVault_{cpi,zero}_*` / `withdrawVault_full_{cpi,zero}_*`, `delayed_{,full_}settlement_of_ledger`) remain separate public theorems; there is no `burn ≤ shares` statement |
| 3 ELF | **Pins unchanged** (no `TypedCertified*` / `expectedSha256Hex` edit). lean-svm's `Compiler/` diff is only `Spill*` (the #110 spill-safety analysis, used by `Driver` / `CertifyDriver` only as an accept/reject gate via `validateTraceSpillSafe`) and cert-literal updates for the reshaped `SpillProgCert` in `StrictElfDischarge*`. No emission / ELF-writer file changed. The SDK `Verify/` hunks (`QueryUpdate`, `QueryCpiUpdate`, `HandlerCpiForwarded`) are all inside theorems or the new `Performs` Prop; no `run` body changed. "12/12 byte-identical" is upstream's ZTS claim and was not rebuilt here. Live r16 bytes are unaffected |
| 4 ledger | Before = after. **Nothing re-pinned, nothing restored**: no public statement moved and no new public theorem. The 9d8b384 §2 residuals (ACTIVE-arm expo = 0 / unpinned feed, active-flat totalIm = 0, pay = 0 clock) are untouched |

## 1. lean-svm be6aa01: `VerifiedHandler` DSL (+986 `VerifiedHandler.lean`, +772 `VerifiedCpiHandler.lean`, +2,011 tests; the rest of the +12.1K is #110 spill work)
- **What a handler declares:** `AccountSpec` per slot (`writable`, `signer`, `owner` ∈ any / program / account j / ownerOf j, `minSize`, a u64 `magic` and a u32 `tag` at offsets, error codes), `distinct` key pairs, a `read : Query`, `compute`, and `fields` (word writes) plus `event`. Handler = model: it compiles to the existing `Query.Update` / `Update2` / `CpiUpdate2` / `Close` via thin wrappers (`toUpdate` …), and `entry` = `parsePrefixStrict n` + `run`.
- **Shapes:** `VerifiedHandler` (1 write target), `VerifiedHandler2` (2), `VerifiedCpiHandler2` (2 local targets + `after : … → SolanaM Unit`), `VerifiedCloseHandler` (target → dest). **CPI is not declared.** `after` is raw SolanaM. `cpi_compose_*` still take per-handler `after_ok` / `FwdStep` / `CpiWriteback` premises over `midState`; `cpi_compose_handler` composes a caller with a callee `VerifiedHandler`.
- **Proved once:** `bounded` / `safe` from WellFormed specs.
  - Read-off: existential-free `backward_ok` / `PostSpec` (every guard, the read value, the compute value, exact memory writes).
  - Frames: `protects` (foreign owner), `nonTarget_unchanged` (needs `live`), close `outcome_reclaimed` (target reaped, dest += lamports).
  - Refinement: `verify_prefix` = `verifySlots` on any `StrictInput.Prefix n`, giving `Verified model` (forward + bidirectional) for `entry` → SolanaM.
  - `checked_result` / `cpi_checked_result` lift to `Contract.CheckedResult`.
- **Still premises:**
  - the clock execution `time : TxExecState clock … slot w`, except `noClock`;
  - `safe` / `bound` read obligations;
  - the per-input `obs : CheckedCursorRuntimeObligations` (`sourceCorr`, scratch, access, frontier, clock, `runtimeAdm`, `inputRep`). So the ELF half is the pre-existing conditional bridge, not "ELF ≈ SolanaM ≈ model" proved once.
  - No `Inv` / trace / funded-ledger machinery. The CPI boundary is still a premise: `protects_cpi` takes `body.Foreign owner`, and `ChildRoUnforwarded` (unforwarded caller slots read-only in the child) is a hypothesis of `cpi_compose_*`. Neither replaces `CoreRely`.
- **Trust:** no axiom, sorry, native_decide, `decide +native`, bv_decide, implemented_by or opaque added. Non-vacuity demos (`demoDeposit` / `demoTransfer` `_nonvacuous_ok`, reject tests, and the closed linked-CPI witness `demoCaller_linked_cpi_ok`: concrete chain, commits 125/25/35) exist in lean-svm only.
- **Library side effect:** `Query.Update.enabled` / `verifySlots` / `verify` now take an explicit `slot` instead of `c.slot`. This is more general. Percolator passes `c.slot` (InsuranceContract:268, PromiseInsBufDelayedExitFwd:279); `OpcodeInput` / `bind_ok` were moved verbatim to `CheckedDispatchPrelude`.

## 2. What was deduplicated (all `private`, proof-only)
- **PayFwd:** `withdrawVault_disabled_validates` (error branch of `cpi_validates` + `full_cpi_validates`); `withdrawVault_core_effects` (Core-debit read-off of `cpi_settled` + `full_cpi_settled`); `withdrawVault_checked_of_validates` (ELF lift of `cpi_checked` + `full_cpi_checked`).
- **InsBufWithdrawCpi:** `withdraw_dispatch_st` (shared by `withdraw_route` / `withdraw_cpi_validates`).
- **VaultDelayedExitFwd:** `parseVault5Raw` / `parseVault5` (Verify-side mirror of the 5-account parse, checked by `simp` + `rfl` against `handleRequestWithdrawVault` / `runVaultAmmExit`, not trusted). Ops 7/8 now route through `VerifiedHandler.cursor_query_bind_eq`, **the only DSL use in percolator-lean**. Zero Percolator handlers are declared as `VerifiedHandler*`.

## 3. vs our #232 draft (Impl / Audit / Proofs + checker + witnesses)
- **Covered:** "declared handler = model" (our `Impl/`, #240 direction 1) and generic read-off and frames (our `Svm/Decl`), at lean-svm level, for ≤ 2 write targets.
- **Missing:** (a) any Percolator migration: the audit surface is unchanged, and lean-svm grew +1,758 for −76 in Percolator, against #240's "Every generic addition has to remove more per-program lines than it adds"; (b) one unconditional ELF refinement theorem (`obs` is still per input); (c) declared CPI effects; (d) `Inv` / trace invariants and ledger tactics; (e) the Impl / Audit / Proofs split and the audit checker (Audit ↛ Proofs, reachability, axiom audit, surface report); (f) witness-per-promise for Percolator promises; (g) the metric is still Verify LOC (ZTS P25 goal: "slash Vault Verify LOC `< 2x`"), not the audit surface.

## 4. Suggested comments
**#232:** be6aa01 adds the declared-handler DSL (AccountSpec + Query read/compute/fields) with generic `verify_prefix` (entry → `Verified model`), `backward_ok`, `protects` and `outcome_reclaimed`. That is the SolanaM half of point 1, for 1–2-target / CPI2 / close shapes. Still open: (i) the ELF half needs per-input `CheckedCursorRuntimeObligations`; (ii) CPI `after` is raw SolanaM with per-handler `FwdStep` / `CpiWriteback`; (iii) point 2 (`Inv` / trace / funded ledger) is absent; (iv) no Percolator handler is declared yet (9f979cd uses only `cursor_query_bind_eq`), so no `Promise*` premise has disappeared. Done-criterion unmet.

**#240:** 9f979cd: Verify 59,280 → 59,204 (−76), with every public statement identical (ledger unchanged); lean-svm +1,758 DSL lines (+2,011 tests). The first measurable step will be one program (insurance) fully declared, with the per-program proof / source ratio reported in the README. Suggest also reporting the audit surface (statements + reachable defs + witnesses) next to LOC.

Files: this review; `proof-ledger/make_replacements.py` (comment section "9d8b384..9f979cd"); `replacements.tsv` regenerated at 9f979cd (`reviewed_at` only).
