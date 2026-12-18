# Proof-ledger review: d053371 → b46e2f8 (Verify-only: notation macros inlined in `PromiseCoreCranksFwd` / `PromiseCoreTradeFwd`)

Date: 2026-12-18. Read-only review: `git show` / `git diff` in `/home/ubuntu/build-tree/read-bec5e1c` (fetched;
origin/main = b46e2f8). Nothing was rebuilt.

```
before: LEDGER b46e2f8: 24 same, 0 changed, 2 missing-unreviewed, 188 replaced-ok, 546 replaced-WEAKER
after:  LEDGER b46e2f8: 24 same, 0 changed, 0 missing-unreviewed, 190 replaced-ok, 546 replaced-WEAKER   (pins refreshed at b46e2f8)
```

**Result:** both rows remain **EQUIVALENT**. Nothing got weaker.

## Scope

`git diff --stat d053371 b46e2f8` covers one commit, b46e2f8 ("close Astra P0 macro/SLOP items and clean
PromiseCoreTradeFwd"):

- **Lean:** `PromiseCoreCranksFwd.lean` (+/−129), `PromiseCoreTradeFwd.lean` (+/−210) and `TypedRewardModuleSpecs.lean`
  (+/−101).
- **Docs:** `AUDIT_CORE.md`, `INVARIANTS.md`, `PROOFS.md` and `README.md`.
- **Unchanged:** program source, lakefile and manifest.
- **Banned constructs:** no added or removed line under `Percolator/` contains `sorry`, `axiom`, `admit`,
  `native_decide`, `implemented_by`, `extern` or `unsafe`.

## The 2 rows

| Row (old) | Replacement | Pin | Verdict |
|---|---|---|---|
| `TypedWindDownTrace.op13_clearDeadLeg_constructive` | `PromiseCoreCranksFwd.op13_clearDeadLeg_constructive` | `456a9eb15f60` → `fd1b6a0b3da4` | **EQUIVALENT** (unchanged) |
| `TypedWindDownAndLiveness.op17_claimResolved_constructive` | `PromiseCoreCranksFwd.op17_claimResolved_constructive` | `b4ded2f85a99` → `bb784b76b268` | **EQUIVALENT** (unchanged) |

I checked both with `proof_ledger.index` at both revisions:

- **Statement:** I substituted each macro's expansion into the d053371 statement: `M₃` → `(crankMetas dex mkt pfl)`,
  `M₀` → `(mktOf ch mkt)`, `H₀` → `(hdrOf ch pfl)` and `L₀` → `(legOf ch pfl (UInt64.toNat i))`. A token-level diff
  against the b46e2f8 statement then shows only two kinds of change:
  - redundant parentheses dropped, such as `((mktOf ch mkt)).status` → `(mktOf ch mkt).status`, and
    `{ (hdrOf ch pfl) with … }` → `{ hdrOf ch pfl with … }`;
  - `UInt64.toNat i` written as `i.toNat`, which is the same term for `i : UInt64`.

  No macro name is left in either statement.
- **Transitive-def fingerprint:** identical (`a110922109f5` for op13, `ded648117c05` for op17), and `explain_tdeps` is
  empty.
- **Section context:** the four `local macro` lines are gone. `slot!`, `ptr`, `dat` and the `variable` lines are
  byte-identical.

## Other changes in the range

- **Other pins:** I re-fingerprinted all 108 replacement pins at b46e2f8, and only these two moved. That includes
  the three `TypedRewardModuleSpecs` pins (`rewardModule_deposit_claim_conserved`,
  `startEpochTail_terminal_dust_succeeds` and `rewardModule_startEpoch_resolved_submin_clears`). Every indexed
  `TypedRewardModuleSpecs` theorem has the same statement and the same tfp, so that file's change is proof-only.
- **`PromiseCoreTradeFwd`:** the hygiene-false `scoped notation "M₆"` is deleted and `(tradeMetas dex mkt pL oL pS oS)`
  is inlined in `unpack_ok`, `TradeWire`, `handleTrade_wire` and `core_dispatch_bilateral_reduce_close_exists`. The
  file also gains two private helpers, `acctOk` and `slotKeyLink`. No ledger row pins this file.
- **Regeneration side effect:** the WEAKER row `TypedMultiMarketOutageExit.op10_refreshLeg_constructive` has no
  replacement pin. Only its informational `reviewed_fp` moved, `9de41f538ff7` → `3b82d4f07c8f`, because
  `PromiseCoreCranksFwd.op10_refreshLeg_constructive` got the same inlining. Its verdict and reason are unchanged.
  No other row's pin, verdict or reason changed.

**Caveat:** we did not run `lake build` on b46e2f8. That the proofs compile rests on upstream CI.
