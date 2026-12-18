# Proof-ledger review: 13b6307 → d053371 (Verify-only refactor of `PromiseCoreCranksFwd`, 717 → 667 LOC)

Date: 2026-12-18. Read-only review: `git show` / `git diff` in `/home/ubuntu/build-tree/read-bec5e1c`. Nothing was
rebuilt, so the verdicts come from reading the source.

```
13b6307 (old pins): LEDGER 13b6307: 24 same, 0 changed, 0 missing-unreviewed, 190 replaced-ok, 546 replaced-WEAKER
before:             LEDGER d053371: 24 same, 0 changed, 2 missing-unreviewed, 188 replaced-ok, 546 replaced-WEAKER
after:              LEDGER d053371: 24 same, 0 changed, 0 missing-unreviewed, 190 replaced-ok, 546 replaced-WEAKER   (pins refreshed at d053371)
```

**Result:** both rows keep their verdict, **EQUIVALENT**. Nothing got weaker.

## Scope

- `git diff --stat 13b6307 d053371`: `Percolator/Verify/PromiseCoreCranksFwd.lean` +197 / −247 (net −50). The other
  changes are docs only (`AUDIT_CORE.md`, `INVARIANTS.md`, `PROOFS.md`, `README.md`): line-anchor and LOC updates.
- There is no program source, lakefile or manifest change.
- **Banned constructs:** no added or removed line contains `sorry`, `axiom`, `admit`, `native_decide`,
  `implemented_by`, `extern` or `unsafe`.

## The 2 rows

| Row (old) | Replacement | Pin | Verdict |
|---|---|---|---|
| `TypedWindDownTrace.op13_clearDeadLeg_constructive` | `PromiseCoreCranksFwd.op13_clearDeadLeg_constructive` | `0f984baa8ffb` → `456a9eb15f60` | **EQUIVALENT** (unchanged) |
| `TypedWindDownAndLiveness.op17_claimResolved_constructive` | `PromiseCoreCranksFwd.op17_claimResolved_constructive` | `e042ff06d30f` → `b4ded2f85a99` | **EQUIVALENT** (unchanged) |

The fingerprint has three parts. For both theorems they compare as follows, checked with `proof_ledger.index` at both
revisions:

- **Statement text:** identical.
- **Transitive-def fingerprint:** identical (`a110922109f5` for op13, `ded648117c05` for op17). `explain_tdeps`
  lists no moved reachable def, so `CrankWire`, `Wired`, `SyncFits`, `ClaimFits`, `clearedMkt`, `deadLong` /
  `deadShort` / `deadAdl`, `Landed` and the handlers are unchanged.
- **Section context:** changed. This is the only thing that moved the pins, and it is more than deleting the
  `set_option hygiene false in` lines. The four abbreviations used in the statements were rewritten:

  | 13b6307 | d053371 |
  |---|---|
  | `set_option hygiene false in scoped notation "M₃" => crankMetas dex mkt pfl` | `local macro "M₃" : term => `(crankMetas $(mkIdent `dex) $(mkIdent `mkt) $(mkIdent `pfl))` |
  | `… scoped notation "M₀" => mktOf ch mkt` | `local macro "M₀" … `(mktOf $(mkIdent `ch) $(mkIdent `mkt))` |
  | `… scoped notation "H₀" => hdrOf ch pfl` | `local macro "H₀" … `(hdrOf $(mkIdent `ch) $(mkIdent `pfl))` |
  | `… scoped notation "L₀" => legOf ch pfl (UInt64.toNat i)` | `local macro "L₀" … `(legOf $(mkIdent `ch) $(mkIdent `pfl) (UInt64.toNat $(mkIdent `i)))` |

  The expansions are the same. Before, the hygiene-free notation resolved `dex mkt pfl ch i` at the use site. Now
  `Lean.mkIdent` builds unhygienic identifiers for the same names, which also resolve at the use site, to the section
  `variable`s or the theorem binders. The head constants (`crankMetas`, `mktOf`, `hdrOf`, `legOf`) are now resolved
  hygienically, at the macro's definition site. That site is the same file and namespace, so they are the same
  constants. Changing `scoped` to `local` hides nothing a client used: no other `.lean` file references
  `PromiseCoreCranksFwd` or these notations. The other context items (`slot!`, `ptr`, `dat`, the `variable` lines)
  are byte-identical.

**Proof bodies:** the changes are refactors only.
- Five new private helpers: `slotPrep`, `exitStruct`, `mktUpd`, `closeSide_fwd` and `crankClockLeg`.
- The `kw` / `ksub` / `close_side` tactic macros were removed.
- The witnesses use `wWire!` / `wSetup!` / `witSigned`.
- `refresh_witness`, `clear_witness` and `claim_witness` still instantiate op10, op13 and op17 on the concrete chains.

**Side effect of regeneration:** the WEAKER row `TypedMultiMarketOutageExit.op10_refreshLeg_constructive` has no
replacement pin. Only its informational `reviewed_fp` (the same-short-name lookup) moved, `269e0f7b765d` →
`9de41f538ff7`, for the same context reason. Its verdict and reason are unchanged. No other row's pin, verdict or
reason changed; only the `reviewed_at` column now reads d053371.

**Caveat:** we did not rebuild d053371 with `lake build`. That the refactored proofs compile rests on upstream CI.
