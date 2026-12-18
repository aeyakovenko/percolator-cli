# Proof-ledger review: f216be7 → b6cec87 (lean-svm ce3aca1 → 5219241)

Commit: b6cec87 "Derive trace funding and insurance CPI balances from a funded ledger" (parent f216be7, "Advances #227").

```
LEDGER b6cec87: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (no fingerprint moved)
```

Date: 2026-12-18. This review is read-only: `git show` / `git diff` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c`
and `/home/ubuntu/build-tree/lean-svm`. Nothing was built, so the `#print axioms` output of the new lean-svm file was
not observed. Commit and doc text were treated as untrusted and checked against the source.

**Result.**

- **#227 item 1 is partial.** The nonzero-lamport half of the per-step funding premise is now a real trace invariant
  along a new, parallel `LedgerTrace`, starting from one initial `LedgerFunds c0`. The native-reserve half is
  **relocated, not removed**. It becomes a per-step `NativeAccounting` premise on every Core step's commit result and
  on every external SPL Token step.
  - `StepScope.funds`, `TypedChainStep.live` and every ledger row are unchanged.
  - `AgaveExternalIxStep` is unchanged. Reaping is modeled by a `reapLedger` wrapper inside the trace.
- **#227 item 2 is partial.** On insurance/buffer, a lemma now discharges `FundedSite` (`Settlement.of_ledger`), but
  nothing calls it. `linked_withdraw` and `delayed_settlement` still conclude a `Settlement` that contains
  `FundedSite →`. Two premises are added: `LedgerFunds c` and the new `CallKeys`. The vault `CalleeFunds` is not touched.
- **#226 item 9 (funding bundle) is not started.** Verify is **41,519 LOC (+100)**.
- **The lean-svm pin change is additive only**, +250/−0 in three files. No definition reached by a ledger row changed.
- **No row is restored or weakened.** The 10 insurance and 7 vault WEAKER residual texts are still accurate, so no
  re-pin is needed.

## Scope

- **Percolator diff.** Verify is +127/−27, in two files:
  - `PromiseCoreCompiledBridge.lean` +51 (`LedgerTrace`, `.typed`, `.safety`);
  - `PromiseInsBufWithdrawFwd.lean` +76/−27 (`CallKeys`, `fundedSite_of_ledger`, `Payment`, `Settlement.of_ledger`, and
    `Ready.*` → `Entry.*` renames).
- **Docs:** PROOFS +75/−56, README, INVARIANTS, AUDIT_CORE, ARCHITECTURE; also the lean-svm pin in `lakefile.toml` and
  `lake-manifest.json`.
- **No program-source or ELF-pin change.** Nothing outside `Percolator/Verify` and the docs moved.
- **Forbidden constructs:** none were added in Percolator. lean-svm adds two `#print axioms` lines
  (`AccountFunding.lean:143-144`); these are not axiom declarations.

## 1. #227 item 1: `StepScope.funds` and external deletion

### What was added

`LedgerTrace` (`PromiseCoreCompiledBridge.lean:126`) is a new trace inductive with four constructors.

| Constructor | Premises | Notes |
|---|---|---|
| `start` | none | |
| `idle` (:128) | `next.accts = c.accts` | Same as `tick`. |
| `external` (:130) | `ext ≠ progId`; `AgaveExternalIxStep … c raw`; **`token : ext = splTokenProgId → NativeAccounting c raw ∧ (∀ k a, raw.accts k = some a → a.isInitSplTokenV1 → a.lamports ≠ 0)`** (:132) | Next state is `reapLedger raw` (lean-svm `AccountFunding.lean:79`): zero-lamport records are dropped. |
| `core` (:135) | Same as `TypedChainStep.live`, except `StepScope` is replaced by `seed : VaultSeedScope` and **`accounting : NativeAccounting c (commitTx c ms sg post)`** (:141) | |

- **`LedgerTrace.typed` (:145)** proves `LedgerFunds next ∧ TypedChainTrace w log c next` from `LedgerFunds c`. The proof
  is one induction. In the `core` case, the old `StepScope.funds` is **derived** as `ih.1.transfer _`
  (`LedgerFunds.transfer`, `AccountFunding.lean:20`).
- **`LedgerTrace.safety` (:164)** restates `reaped_trace_safety`, `typedChainTrace_vault_never_insolvent` and
  `typedChainTrace_bounty_not_claimable` on the derived trace, under `LedgerFunds c` and `w.Inv c`.

### lean-svm support (`AccountFunding.lean`, new)

- **`LedgerFunds` (:14)** has two fields: `live` (every stored account has nonzero lamports) and `backed` (a native SPL
  account has `amount < lamports`).
- **`LedgerFunds.commit` (:47)** preserves `live` through `commitTx`'s own reaping. It needs `NativeAccounting` only for
  `backed`.
- **`AgaveExternalIxStep.reap` (:121):** a reaped external step is still an `AgaveExternalIxStep`. It needs the SPL
  `spl` premise because `splTokenRule` keeps initialized records.
- **`AgaveExternalIxStep.native_of_ne` (:98):** for a non-SPL external program, `NativeAccounting` is derived from
  `ownerRule` and `assignZeroInit`. A newly assigned record has a zero native flag, so it is not native.

### Premises removed and added (LedgerTrace route only)

| Premise | Before (TypedChainTrace) | `LedgerTrace` | Rule from REVIEW-1618a1f §1 |
|---|---|---|---|
| `StepScope.funds : TransferFunds c metas`, per Core step (`TypedChainComposition.lean:317-318`) | assumed | **removed**: derived from `LedgerFunds` | – |
| Live-lamport half of funding | per step | **invariant** from one `LedgerFunds c0` (initial) | Passes: pre-state, forced by reaping, true of Agave |
| `NativeAccounting c (commitTx …)`, per Core step (`PromiseCoreCompiledBridge.lean:141`) | – | **added, undischarged** | **Fails rule 1**: a relation on the post-commit state. It is true of real Agave (SPL native transfer moves lamports and amount together; SyncNative/Init set `amount = lamports − reserve`). |
| `token`, per external SPL Token instruction (:132) | – | **added, undischarged** | Not a pre-state fact. It is an assumption about SPL Token v1 behavior (native accounting; closed records zeroed rather than left initialized at 0 lamports). True of the mainnet program. |

- **This relocates the native-reserve half of the obligation.** The "funded ledger" hypothesis itself (`LedgerFunds c0`)
  is fine: it is a single initial-state fact true of every Agave ledger. The relocated part is the per-step
  `NativeAccounting`.
- **For Core steps, nothing discharges it.** A grep at b6cec87 finds no Percolator use of `NativeAccounting.of_frame`
  (`AccountFunding.lean:32`). No handler lemma shows that a Core op frames native records.
- **The lean-svm SPL transfer specs** cover only non-native accounts (`splIsNative = 0` in `HandlerFootprint.lean:1034`
  and `SplTokenSpecs.lean:2035`). The modeled CPI therefore says nothing that would discharge `accounting` for a
  native-mint market.
- **The `LedgerTrace.safety` docstring overstates** (:162-163). It says "The only input balance hypothesis is on the
  initial ledger", but the `core`/`external` constructors still carry `accounting` / `token`. PROOFS states this
  correctly: "Core and external SPL steps still require native balance accounting."

### Did `AgaveExternalIxStep` gain deletion?

- **No.** `MessageLayer.lean:358` is untouched; the lean-svm diff touches only `Verify.lean`, `AccountFunding.lean` and
  `CpiFunding.lean`. Deletion is modeled by the trace applying `reapLedger raw`.
- Lamport changes on externally owned accounts are still unconstrained, which is faithful. A drained record now
  disappears instead of persisting as a zero-lamport `some`.
- **Fidelity note (low).** `AgaveExternalIxStep` is a post-*instruction* relation (its docstring, `MessageLayer.lean:350`),
  and `external` reaps after each one.
  - The commit message says reaping happens "after their last instruction". That is accurate only if each external
    transaction is one step.
  - A multi-instruction external transaction that zeroes and then refunds an account cannot be represented exactly.
    The trace drops it at the intermediate state.
  - This only narrows coverage. It affects accounts that Percolator does not own.

### Ledger effect

- **None.** The ledger rows are stated over `TypedChainTrace`, whose `live` step still takes `hScope : StepScope`
  (`TypedChainComposition.lean:496`).
- Those rows were already accepted as EQUIVALENT under the funding rule, so no row was WEAKER because of
  `StepScope.funds`. `LedgerTrace.safety` is a parallel front-end, not a replacement.
- **Indexer blind spot.** Its conclusion is written as `type_of% (…)`, so the text indexer cannot see the statement.
  This is the same blind spot as the macro-generated certified theorems (REVIEW-f216be7 §1).

## 2. #227 item 2: `FundedSite` / `CalleeFunds` on the CPI paths

### Insurance/buffer (`PromiseInsBufWithdrawFwd.lean`)

- **`fundedSite_of_ledger` (:634)** proves `FundedSite` (:497) from these inputs:
  - `eq : b.sPre.mem = s.mem`;
  - `Entry` (:96);
  - `AtCore`;
  - `CoreReady` (only `core.distinct` is used);
  - **`LedgerFunds c`**;
  - **`CallKeys b`** (:631, new): the 7 forwarded keys (dex, mkt, pool, destTok, mint, vault, tokProg; slots
    3,4,0,5,6,7,8) all exist in `c`.
- **How it is proved.** lean-svm `CpiFunding.FundedView.of_slot` (`CpiFunding.lean:21`) is applied per slot.
  `CpiFunding.callee_funds` (:70) then transports the facts through resolution: header lamports and the native
  token fields above the scratch stack. The pool and receipt are excluded from the token-data frame by the
  length/region argument. This is a genuine derivation.
- **`Settlement.of_ledger` (:694)** turns a `Settlement` (:687) into `∃ site, AtCore ∧ (CoreReady → Payment)`, with
  `FundedSite` removed.

**Not applied.**

- `linked_withdraw` (:706) and `delayed_settlement` (:785) have no hunks, and they still conclude `Settlement`, which
  contains `FundedSite →` (:690). `Settlement.of_ledger` has no caller in the tree.
- In the delayed chain, `of_ledger` would need `LedgerFunds` of the post-wait chain
  `advanceSlot (commitTx c req …) unlock`. Nothing composes `LedgerFunds.commit` across the request to supply it.
- So the obligation is dischargeable by hand, but no shipped theorem discharges it.

**Premises, `FundedSite` → `of_ledger`.**

| Change | Premise | Verdict |
|---|---|---|
| Removed | `FundedSite` on the existential site state | The premise #227 asked to remove. |
| Added | `LedgerFunds c` | Pre-state; acceptable. Along a trace it needs the relocated `NativeAccounting` (§1). |
| Added | `CallKeys` | Pre-state and entry-checkable. It is not derived from `Entry`, even though `Entry` pins the pool's owner/magic. Acceptable. |
| Still assumed | `CoreReady.callee` (:437, nested Core success) | Unchanged. |
| Still assumed | The six post-commit survival facts | Now factored into `Payment` (:666): three for the market, three for the destination. |
| Still assumed | `Registered` | Unchanged. |

- **`Payment` is a pure refactor.** It is an `abbrev` whose text is identical to the old inline body of `Settlement`.
- **`Ready.{poolRegion,receiptRegion,poolMem,headers,callHeaders}` → `Entry.*`** is a generalization: `Ready extends
  Entry`.
- **`callIndex` (:412)** now also returns membership in the index list. This only adds to the conclusion.

### Vault (`PromiseVaultPayFwd.lean`)

- The file has **zero hunks**. `CalleeFunds` is still assumed at `:768` (`AtCore.finish` `funds`) and at `:843`
  (inside `Paid`).
- There is no vault analogue of `fundedSite_of_ledger`. The lean-svm `CpiFunding` lemmas are generic enough to make
  one; the vault forwards its own key list.

### WEAKER rows

- **Insurance (10 rows).** The residual "`FundedSite` on the site state" is still accurate, because the
  ledger-pinned theorems still carry it. The other residuals (`CoreReady.callee`, survival facts, not ELF-level) are
  unchanged.
- **Vault (7 rows).** Unchanged (REVIEW-f216be7 §3).
- **Result: no row is restored, and no residual needs a text refresh.** An optional note: "dischargeable via
  `Settlement.of_ledger` given `LedgerFunds` + `CallKeys`".

## 3. #226 item 9 (funding bundle) and LOC

- **Item 9 is not started.** Item 9 asks for one bundled funding field (for example on `Slots` / `TxSlotBundle`) to
  replace about 30 handler lemmas that each take `funds` / `funded`. No handler lemma changed.
- **Count of `(funds :` / `(funded :` binders in Verify:** 66 in 24 files → **69 in 25 files**. The three new ones are
  `fundedSite_of_ledger`, `Settlement.of_ledger` and the `LedgerTrace` consumers.
- `LedgerTrace.typed` supplies funding once, at trace level. That helps trace users, not the handler threading that
  item 9 targets.
- **Verify LOC: 41,419 → 41,519 (+100)**, measured with `git grep -c ""`:
  - `PromiseCoreCompiledBridge` +51;
  - `PromiseInsBufWithdrawFwd` +49 net (+76/−27).
  - INVARIANTS:17 and PROOFS:33 state the same 41,519.
- This moves further from the 40K goal. The added code is substantive. `Payment` is a zero-net refactor, and
  `Settlement.of_ledger` (7 lines) is a wrapper with no caller.

## 4. lean-svm ce3aca1 → 5219241

- **One commit (5219241), +250/−0, additive only.**
  - `AccountFunding.lean` +145 (new).
  - `CpiFunding.lean` +103 (new).
  - `Verify.lean` +2 imports.
- **Untouched:**
  - `CheckedDispatch.lean`, including the `checked_dispatch` macro, `runEntry_ok_iff` and `dispatchRows_eq`;
  - `CertifiedAdmissibility.lean`;
  - `World.lean` (`commitTx` and its reaping);
  - every `Compiler/*` file, including `HostCompatibility.lean`;
  - `MessageLayer.lean` (`AgaveExternalIxStep`);
  - `ExitViewAuto.lean` (`TransferFunds`).
- **No changed definition is reached by any ledger row.** The new definitions (`NativeAccount`, `LedgerFunds`,
  `NativeAccounting`, `reapLedger`, `CpiFunding.FundedView`) are reached only by the two new Percolator theorem
  families above.
- **#227 item 3 (host obs)** is unchanged. `HostCompatibility` is still not imported by any Percolator file. PROOFS
  only links it.

## 5. Open items

1. **Per-step `NativeAccounting` on Core steps (`PromiseCoreCompiledBridge.lean:141`).**
   - Dischargeable for ops that do not touch native records, via `NativeAccounting.of_frame` plus handler footprints.
   - For native-mint vault transfers, it needs a native-aware SPL transfer spec in lean-svm.
   - Until then, `LedgerTrace` relocates the native-reserve half of #227 item 1 rather than closing it.
2. **External SPL `token` premise (:132).** This is an assumption about SPL Token behavior. It is reasonable as a model
   axiom, but should be documented as one.
3. **Bridge `Settlement.of_ledger` into the shipped theorems.**
   - Restate `delayed_settlement` (or a corollary) without `FundedSite`, deriving the post-wait `LedgerFunds` via
     `LedgerFunds.commit` across the request.
   - Write a vault twin that discharges `CalleeFunds` (`PromiseVaultPayFwd.lean:768`, `:843`) with
     `CpiFunding.callee_funds`.
4. **Docstring fix:** `LedgerTrace.safety` (:162-163) "only input balance hypothesis".
5. **#226 item 9:** the funding bundle is still not done (binders 66 → 69).
6. **Low:** `external` reaps per instruction, not per transaction (§1).
7. **Indexer blind spot:** the `type_of%` statement of `LedgerTrace.safety`.

## Files

- `proof-ledger/REVIEW-b6cec87.md` (this file).
- No change to `make_replacements.py` or `replacements.tsv`. No fingerprint moved, and no residual text is now
  inaccurate.
