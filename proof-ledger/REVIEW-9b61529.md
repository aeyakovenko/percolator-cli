# Proof-ledger review: caf9b3f → 9b61529 (lean-svm 5196e53 → 5430cfc)

One upstream commit: **9b61529** "verify(#239): pin lean-svm 5430cfc, lift CPI writeback to HandlerCpiForwarded
(−1,880 Verify LOC)".

What changed:
- **Files:** `PromiseInsBufWithdrawCpi` −1,535, `PromiseCoreDebitFwd` −273, `PromiseInsBufDelayedExitFwd` −72, lake pin,
  docs. Nothing outside `Percolator/Verify/` + docs + the pin.
- **New imports:** `LeanSVM.Verify.HandlerCpiForwarded`, `HandlerCpiWriteback`. Both exist at 5430cfc.
- **No `sorry` / `axiom` / `native_decide` / `implemented_by` / `admit`** added in percolator or lean-svm (diff grep).

Build status: **no autobuild of 9b61529 yet, so everything below is compile-gated on `proofs-9b61529`.**

```
LEDGER 9b61529 before: 20 same, 0 changed, 10 missing-unreviewed, 202 ok, 528 WEAKER
LEDGER 9b61529 after:  20 same, 0 changed,  0 missing-unreviewed, 212 ok, 528 WEAKER   (10 re-pinned, 0 weakened)
```

Date: 2026-12-19. Method: read-only `git show` / `git diff` and the checker. No Lean compiled.

## Result

| Q | Answer |
|---|---|
| 1 lean-svm 5430cfc | `HandlerCpiForwarded`: the generic `CpiWriteback.of_forwarded` + `of_forwarded_words2_spl`, fully proved. Only trust-adjacent change: the Hygiene linter cache stamp (linter only, not kernel) (§1) |
| 2 Percolator statements | `withdraw_cpi_validates` / `_settled` / `_checked`, `delayed_settlement_of_ledger`, `cancel_request_withdraw_close_trace` and `reaped_market_withdraw_close_trace`: **byte-identical statements.** No new premise. The lifecycle conclusions are **stronger** (`InsExitStep` is tightened). `linked_core_debit_realizes_contract` changed shape, but it has no consumer, so no user loss (§2) |
| 3 Program / ELF | Insurance / Core source is untouched. lean-svm compiler files did change, but only in **certificate checkers** (the `SpillSafe` validator, `AllocFrontierCert`, `SpillTransfer` proofs). Lowering, RegAlloc and CodeGen are untouched. The commit claims "12/12 certified ELFs unchanged". **ELF bytes are expected unchanged; confirm on the autobuild** (§3) |
| 4 Ledger | 10 rows re-pinned, verdicts unchanged. Verify **50,497 → 48,617 (−1,880, confirmed** via numstat +364 / −2,244) |
| 5 #239 | **Closable.** Item 1 is done here, items 2/3 in 42fd853. About 780 lines of the caf9b3f bulk remain, and 8.6K over the 40K soft cap (§4) |

## 1. lean-svm 5196e53 → 5430cfc

**Commits:**
- 9ab1046, 0d8276d, b5f789f: #110 spill / frontier certificate work.
- 4139545: `Scalar.require` / `ite` / `when` / `satAdd` for #232, unused here.
- 2c3b831: `HandlerCpiWriteback` (496 lines: patch / words / byte-array lemmas) plus a Hygiene fix.
- 5430cfc: `HandlerCpiForwarded` (902 lines).

**`ForwardedCpi S hn route a mid v u t post cs tCal …`** is a structure bundling one committed forwarded CPI:
- `CpiForwardSpec`, `proposal = commitCpiCalleeWritable`, `cpiModeOf = .committed`;
- `ValidSerializedInput` of the callee buffer, a data-only frame `cs → tCal`;
- injective `route`, header equality, slot geometry, `Contract.Encodes` of `a.apply` at `mid`;
- caller writability for every writable forwarded slot.

These are exactly the facts the hand transport had already established inside `withdraw_after_run` /
`withdraw_cpi_writeback`.

**`CpiWriteback.of_forwarded` (HCF:615):**
- Premises:
  - `F : ForwardedCpi`;
  - `hChildRo`: slots that are not forwarded-writable are read-only in the child scope;
  - `hWrSlot`: per writable forwarded slot, `CommittedSlot → readChainAcctFromSlot post … = body.apply …`.
- Concludes `Query.CpiUpdate2.CpiWriteback c scope child a body mid post`, the same obligation `verify_cpi` consumed
  before.
- Unforwarded slots are discharged generically (`slot_unchanged_other`).

**`of_forwarded_words2_spl` (HCF:694)** is the 2-account word patch + SPL transfer instance, with `Words2SplCallee`
(distinctness, sizes, images, the SPL `transferBalanceWrites` frame, debit / credit, staged-byte equalities).

**Proof status:**
- Fully proved, with a non-vacuous regression witness (`reg_of_forwarded_witness`) and a namespace Hygiene audit.
- Strength is not affected by construction: the CpiWriteback obligation is internal to `withdraw_cpi_writeback`, and
  every public statement it feeds is byte-identical (§2). So none of its premises reached a user-facing theorem.

**Trust:** `Hygiene.sameEnvImpl` (a `private unsafe` function behind `@[implemented_by]` on a meta helper) now keys
the `autoCloses` cache on the simp-extension and instance-extension state instead of the whole-Environment pointer.
- This is a less conservative cache. It can go stale only if a non-simp / non-instance environment change (for
  example `attribute [local reducible]`) would flip `autoCloses`.
- It is **linter only** (vacuity / auto-close audit), not in the kernel-checked TCB of any theorem. **No kernel trust
  change.**

## 2. Percolator statements (Q2, key-exit watch)

**Statement and context, caf9b3f → 9b61529** (`proof_ledger.py stmt`):

| Theorem | Stmt + ctx | tdeps moves |
|---|---|---|
| `withdraw_cpi_validates` (Cpi:1710) | identical | (a), (b) |
| `withdraw_cpi_settled` (Cpi:1877) | identical | (a), (b) |
| `withdraw_cpi_checked` (Cpi:2120) | identical | (a), (b) |
| `delayed_settlement_of_ledger` (Cpi:2303) | identical | (a), (b) |
| `withdraw_zero_checked` (DEF) | identical | none (fp same) |
| `cancel_request_withdraw_close_trace` (Cpi:3037) | identical | `InsExitStep` (stronger, see below) |
| `reaped_market_withdraw_close_trace` (Cpi:3179) | identical | `InsExitStep` (stronger) |

Notes on the tdeps moves:
- **(a)** `coreWithdrawBody` / `splWithdrawScope` are deleted. `withdrawFullContract` now names
  `PromiseCoreDebitFwd.coreDebitContract` / `coreSplScope` directly. The bodies are **textually identical**: these were
  the caf9b3f `rfl` bridges. `preSplWithdrawContract` (proof-internal, reached via a `local notation`) is gone.
- **(b)** Checker short-name artifacts: `AccountDb` leaves the reachable set (the reverse of the caf9b3f artifact), and
  `PromiseLinkedCoreCpi.nested` enters it (that file is unchanged).

**`InsExitStep` tightened:**
- `cancel` gains `tag = 5`, and `request` gains `tag = 4`.
- `withdrawZero` gains `evalOk : ∃ …, eval … = .ok _`, and `close` gains `closeOk : ∃ fs, closeAction.eval … = .ok fs`.
- In the lifecycle theorems `InsExitTrace` is a **conclusion**, so the derived trace now certifies opcode and success
  for each step. This closes the caf9b3f note that "`close` / `withdrawZero` carry no enabledness".
- The generic `preserves_ledgerFunds` / `toLedgerTrace` / `slot_mono` take a trace as a premise, but they are only
  ever applied to derived traces.
- **Stronger.**

**`linked_core_debit_realizes_contract` (CDF:744). Changed, not ledger-pinned, no consumer (unchanged since caf9b3f):**
- Removed: free `{mint} {sc : Scope}` and 5 premises (`sc.program = pid`, `sc` writable for dex / mkt / vault / dst).
- `mint` is now bound to `accKey s (slot 4)`, and `sc := coreDebitScope pid dex mkt auth dst mint vault tok`, the
  canonical Core Op 9/25 scope.
- Added 2 frame conjuncts: callee slots 2, 4, 6 (auth, mint, tok) are unchanged, and `ct.apply db x = db x` for x ∉
  {dex, mkt, vault, dst}.
- The canonical `sc` satisfies the old premises, so the new statement = the old one instantiated + the frame
  conjuncts.
- **Letter-level incomparable** (generality over an arbitrary `sc` / `mint` is lost, frame is gained). **No user
  loss**, and this is more faithful to the real Core input.

**`#228` gaps 5/6:** unchanged from caf9b3f (`WithdrawBase` and `CoreLedger` are still premises).

## 3. Program / ELF (Q3)

- **Percolator:** no program source changed.
- **lean-svm compiler diffs:**
  - `SpillSafe` (imported by `Driver`) gains `WalkKind.atEndIx` / `fixed`, `Acc0Val` and `SpillVal` cases. It is an
    accept / reject trace validator (`validateTraceSpillSafe`), so it can change only whether a build passes, not the
    bytes.
  - `LowerReachAlloc` / `LowerReachEndToEnd` / `SpillTransfer` / `SpillCertSynth` / `SpillReachability` /
    `SpillSafeProofs` / `ReplayLayout` / `StrictElfDischargeCursor` are certificate checkers and proofs
    (`AllocFrontierCert.constU64` and friends).
  - `Lower.lean`, `Optimize`, `RegAlloc`, `CodeGen` and `SBPF/ELF` are untouched.
- **Conclusion:** the ELF is expected unchanged (the upstream "12/12 certified ELFs unchanged" is consistent with
  this). **Confirm the insurance_module `d7bb33e1…` hash on `proofs-9b61529`.**

## 4. Ledger, size and #239 (Q4/Q5)

Ledger: re-pinned (`make_replacements.py` section "caf9b3f..9b61529", 10 rows, verdicts unchanged).

**What is left of the caf9b3f ~1K removable bulk:**

| Block | caf9b3f | 9b61529 |
|---|---|---|
| `CpiWriteback` hand transport (the 0f6e98d / ae05eee ask) | ~1.6K | **gone** (`of_forwarded_words2_spl`) |
| Duplicated `patch_*_disjoint` / `words_other` (2–3 copies) | ~45 + ~60 | one copy of `patch_u32` / `pk_disjoint` (DEF:759/779); `words_other` → lean-svm `words_apply_other` |
| CDF private byte helpers | ~250 | ~110 (CDF:632–743) |
| `linked_core_debit_realizes_contract` (still **no consumer**) | ~490 | ~406 |
| `paid_withdraw_and_close_step` (`Contract.apply` projection by unfolding) | ~267 | ~267 (unchanged) |

Verify is now **48,617**, which is 8.6K over the 40K soft cap. Of that, about 780 lines are local residue. The rest is
spread across the tree and is not #239-specific.

**#239 is closable:** item 1 is done (here), items 2/3 were done in 42fd853, and there was no statement loss. The
"Fixes #239" trailer probably auto-closed it already. The ~780-line residue is a nit and does not need its own issue
unless the size hunt targets it.

### Suggested #239 comment

> Reviewed 9b61529 (lean-svm 5430cfc). `CpiWriteback.of_forwarded{,_words2_spl}` replaces the hand CPI transport. It is
> fully proved (no sorry / axiom / native_decide) and has a non-vacuous regression witness. The only trust-adjacent
> change is the Hygiene `sameEnv` cache stamp, which is linter only.
>
> `withdraw_cpi_validates` / `_settled` / `_checked`, `delayed_settlement_of_ledger` and both lifecycle traces keep
> byte-identical statements. `InsExitStep` now carries opcode tags and `eval = .ok` witnesses, so the derived traces
> are strictly more informative. Our ledger re-pins with no loss (212 ok / 528 WEAKER). Verify −1,880 → 48,617
> (confirmed). Compiler-side lean-svm changes are certificate checkers only, so the ELF should be unchanged.
>
> Items 1–3 are done, so closing is fine from our side. Leftover nits, not blocking:
> - `linked_core_debit_realizes_contract` (~400 lines) still has no consumer. Its `mint` / `sc` are now canonical,
>   which is good.
> - `paid_withdraw_and_close_step` (~267 lines) still projects `Contract.apply` by unfolding.

## Files

- `proof-ledger/REVIEW-9b61529.md` (this file).
- `proof-ledger/make_replacements.py`: new section "caf9b3f..9b61529".
- `proof-ledger/replacements.tsv`: regenerated at 9b61529.
