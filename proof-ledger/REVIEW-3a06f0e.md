# Proof-ledger review @3a06f0e (range 11d265c..3a06f0e: ede7025, 2972f7a, 3a06f0e)

LEDGER 3a06f0e: 250 same, 0 changed, 0 missing-unreviewed, 506 replaced-ok, 4 replaced-WEAKER

Program source is unchanged, and the range adds no `sorry`/`axiom`/`native_decide`.

- **2972f7a** adds a conjunct to the private lemma `freshSetup_below_lift`, and its callers discard it. None of the 8
  multi-leg rows from 11d265c moved, so those verdicts stand.
- **Moved rows, EQUIVALENT:** 13 Op23 dispatch rows plus `close_long_mode1_adl`, `close_short_mode4` and the 3
  winner-fronted chains. The only changes are inlined `let`s and binder edits; `Below` and `findLegIdx` are identical.
- **Reduce-only rows, SUBSUMED.** The deleted multi-leg rows (`dispatch_matcher_reducing_multi_exists`,
  `tradeNettedCore_reducing_multi_exists`) already ASSUMED `multiGate`. The settled family covers them in strictly more
  generality: any posPnl, post-ADL, both modes and directions, and the same sibling frame. The premises map by hand,
  not by a compiled corollary. `legCloseCapU64_noAdl_ok` is replaced by `legCloseCapU64_exact`, and the forward
  matcher row by the dispatch-level settled theorem.
- **4 off-mark rows: WEAKER** (draft below).

## DRAFT [proof regression] (not filed): the compiled guarantee that an under-IM trader can fully close off-mark was deleted in ede7025

Lineage is the same as #178/#182/#184: a user-story theorem was deleted during a #171 strangle.

Deleted, with no compiled replacement (11d265c `Percolator/Verify/TypedReduceOnlyOffMark.lean`):
- `tradeCore_mode1_offMark_exists` (l.1992)
- `tradeNettedCore_reducing_offMark_exists` (l.2333)
- `oracleAmm_and_tradeCore_reducing_offMark_exists` (l.2656)
- `oracleAmm_and_tradeNettedCore_reducing_offMark_exists` (l.2742)

Old guarantee, from the docstrings: compiled `Core.Kernels.tradeCore` / `tradeNettedCore` (and the compiled
OracleAmmMatcher + Core composition) execute a reducing close at ANY off-mark `execPrice`, as follows:
- They admit the receiving side with ZERO `requirePortfolioIm` check.
- They admit the paying side **even when pre-trade under-IM and below `minMm` on a full close**.

The paying-side pass of `requirePortfolioIm` was DERIVED (`offMark_payingImStep`) from these state-level premises:
```
otherFlatL : execPrice ≠ 0 → execPrice < M.markPrice →
  ∀ j, j.toNat < 8 → j ≠ slotL → (Leg.read s (legPtrAt pL j)).active = 0 ∨ (Leg.read s (legPtrAt pL j)).side = SIDE_FLAT
singleImL  : execPrice ≠ 0 → execPrice < M.markPrice → LL.rawBasis = qty → HL.totalIm ≤ LL.cachedIm
fitCapFullL: execPrice ≠ 0 → execPrice < M.markPrice → LL.rawBasis = qty →
  (HL'.capital.toNat - execSpreadNat qty execPrice M.markPrice) + HL'.totalLockedMm.toNat < 2 ^ 64
(+ symmetric S fields; partial closes used partialGateL/S)
```

New: the only surviving off-mark existence theorems are the settled ones:
- `TypedOp23SettledTradeCore.tradeCore_mode1_settled_exists`
- `TypedOp23SettledNettedCore.tradeNettedCore_settled_exists`
- `TypedOp23SettledOracleAmmDispatch.dispatch_oracleAmm_reducing_settled_exists`

For EVERY off-mark fill, including a full close, they take the post-trade IM gate as a hypothesis
(`TypedOp23SettledHyps.SettledMultiHyps`):
```
multiGateL : execPrice ≠ 0 → execPrice < M.markPrice → … ∀ t, … →
  Hpost.capital.toNat + Hpost.totalLockedMm.toNat < 2 ^ 64 ∧
  Hpost.totalIm.toNat ≤ Hpost.capital.toNat + Hpost.totalLockedMm.toNat ∧
  LockedPortfolio pL freshCtx s.slot t
```
No lemma at 3a06f0e derives `multiGate` from the old full-close premises:
- `offMark_payingImStep`, `requirePortfolioIm_full_close_single_exists` and `requirePortfolioIm_of_payingGate` are gone.
- Every `multiGateL :=` in the tree is either a pass-through or a fixture.

User-flow impact: "an underwater single-leg trader can always fully exit against the Oracle AMM" (the reduce-only
exit-liveness story) is no longer a compiled theorem. AMM reducing fills are off-mark by construction (reduce spread
and skew), so this is the normal exit path, not a corner case. The receiving-side and partial-close cases are unaffected.

**Fix:** restore a compiled full-close corollary. Derive `multiGateL/S` from `otherFlat` + `singleIm` + `fitCapFull`
(post-close `totalIm` = 0, and `LockedPortfolio` holds vacuously because the other legs are flat). Or restate the 4
deleted theorems as corollaries of the settled ones.
