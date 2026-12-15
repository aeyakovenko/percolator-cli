# Checker change: section-context fingerprints (2026-12-15)

`scripts/proof_ledger.py` now records `ctx` for every declaration. `ctx` holds the normalized in-scope `variable`, `include`, `omit`, `universe` and `set_option` commands of every enclosing namespace and section, including the file level. A `... in` command applies to the next declaration only.

- **Where it is used:**
  - its hash is pinned per ledger row as `ctx_fp`;
  - it is part of every replacement fingerprint;
  - its tokens feed the definition-dependency closure.
- **Effect:** adding, removing or editing a premise through `variable` + `include` flips a row to FOUND-CHANGED and prints a context diff.
- **What is hashed:** the whole in-scope set. The checker does not try to decide which variables Lean actually includes. False positives are accepted, misses are not.
- **`open` lines are not hashed.** Their effect is name resolution, which the resolved-definition fingerprints already capture.
- **Self-test:** `scripts/proof-ledger-selftest.sh` builds a throwaway repository and checks four cases:

  | case | expected |
  |---|---|
  | baseline | SAME |
  | an included `(hq : Q)` is added | CHANGED |
  | `include hp` is removed | CHANGED |
  | an unrelated theorem is added (control) | SAME |

  All four pass.
- **Migration:** `proof_ledger.py refresh-ledger` recomputed `deps`, `tdeps_fp` and `ctx_fp` for all 760 rows at each row's own baseline revision. Statements were not touched. `make_replacements.py` was then re-run at **e3c58de**, the revision every existing pin was reviewed at, so the only new information is the context.

## Re-review of rows whose section context differs from baseline (at e3c58de)

32 (row, target) pairs differ. All of them were checked:

- **Explicit premises moved into section variables.**
  - `ins_delayed_request_and_withdraw_from_genesis` and `op7_withdraw_open_multiLeg_from_genesis` (e3c58de): `variable (w …) (genesis …) (step …) (scope …)` with `include genesis step scope`.
  - `multiDex_core_flat_withdraw_from_genesis` (481bf2e): `include d mnt hOwnerSign bounds distinct hd hdst hmnt hvlt tokId dexMint splOwn splSz mintInit mintDec destSt destMint vaultNN destNN splNoOv pda`.
  - For all three, the set of explicit binders is identical to the baseline's (the only difference is that `cN` is split into its own group). Every explicit section variable is either included or mentioned in the statement. All three stay **EQUIVALENT**, and nothing was added.
- **Replacement targets in other files.**
  - Examples: `settleFirewallLoss_spec`, with `include f hD hM hH hL h` and `set_option hygiene`; the `TypedToken2022Chain.RecordLift.*` targets; `handleWithdrawVault_open_lp_of_core_op7`.
  - The context differs only because the target lives in a different file from the deleted original. Each target's own context is unchanged since it was reviewed, and the verdicts stand.
- **Rows whose statement was SAME but whose context changed.**
  - `FinancialTrade.{owned_valid, owned_quad, qf_cond, op23_setup'}`: only the implicit `variable {Q : Quad} {b : Bool}` was added. Recorded as SUBSUMED-HELPER.
  - `TypedSimpleWire.core_checkSysProg_ok`: a false positive. Binder names in the old file's `variable` lines resolved to defs of the same name. Recorded as EQUIVALENT.

```
LEDGER e3c58de: 495 same, 0 changed, 0 missing-unreviewed, 253 replaced-ok, 12 replaced-WEAKER
```
