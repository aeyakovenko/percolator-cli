# Proof-ledger review: 33dcebd → 329a9a1 (lean-svm a942c29 → bf70fd8)

Upstream commit 329a9a1, "Derive nested Core success for both insurance and buffer withdrawals" (parent 33dcebd,
"Advances #227, #220 and #200"). It is origin/main.

```
LEDGER 329a9a1: 21 same, 0 changed, 0 missing-unreviewed, 193 replaced-ok, 546 replaced-WEAKER   (no fingerprint moved)
```

Date: 2026-12-18. This review is read-only: `git show` / `git diff` / `git grep` in `/home/ubuntu/build-tree/read-bec5e1c`
and `/home/ubuntu/build-tree/lean-svm`. Nothing was built. Commit and doc text were treated as untrusted and checked
against the source. All line numbers are at 329a9a1 unless stated. `IBW` = `Percolator/Verify/PromiseInsBufWithdrawFwd.lean`,
`CDF` = `Percolator/Verify/PromiseCoreDebitFwd.lean` (new).

**Result.**

- **`CoreReady.callee` (nested Core success) is now derivable, not assumed, but only by a lemma that nothing calls,
  and only from intermediate-state premises.**
  - `CoreCaller.ready` (IBW:636) builds `CoreReady` from `CoreCaller` + `Registered` + `runtime` + `DebitInputs`.
  - `Settlement.of_inputs` (IBW:755) wraps it, together with `of_ledger`, into a `Settlement` → payment statement.
  - `of_inputs` has no caller; `CoreCaller.ready`'s only caller is `of_inputs` (IBW:763). `linked_withdraw` (IBW:785) and `delayed_settlement` (IBW:865) have **no hunk**. They still
    conclude `Settlement` (IBW:738), which keeps both `CoreReady →` and `FundedSite →`.
- **The derivation is genuine.** Nested success is not assumed anywhere on the new path.
  - `CDF.invoke` (:294) runs the real Core dispatcher (`dispatch_draw` :160; `insurance_draw` / `buffer_draw` :57-58 are
    `rfl` against `handleWithdrawInsurance` / `handleWithdrawBuffer`).
  - It runs through the three checked subtractions and the signed classic SPL transfer (`dispatch_paid` :181, via
    lean-svm `tokenTransferCheckedSigned_succeeds_linked`).
  - It then goes through lean-svm `depth_success` and `data_commit` to the caller-visible `(0, prop)`, writeback and
    zero-growth facts.
- **The premises it is derived from are not pre-state.**
  - `CoreCaller` sits on the existential site state.
  - `DebitInputs` quantifies over every CPI-wire state `u`, then over the marshalled callee state. Its `Payment`
    (`CDF:173`) sits on the callee's *staged* state, after Core's three ledger writes.
  - Under REVIEW-1618a1f rule 1 (the rule that kept `FundedSite` WEAKER), these do not count as discharge.
  - PROOFS:1063-1064 concedes this itself: "The proof does not yet derive all those facts from a pre-transaction
    account database or provide a concrete linked withdrawal witness."
- **No row is restored.** The 10 insurance/buffer exit WEAKER rows stay WEAKER. Their residual text is refreshed:
  `CoreReady.callee` changes from "ASSUMED" to "derivable via `of_inputs` from intermediate-state `DebitInputs`; no
  caller".
- **The lean-svm pin change is not purely additive** (+203/−20). The changed statements are compatible, and no
  definition reached by a ledger row changed (§4).
- **Verify grows to 41,971 LOC (+377)**, in 98 files (+1). That is 1,971 over the 40K goal.

## 1. What was added

### `PromiseCoreDebitFwd.lean` (new, 324 lines)

| Item | Line | Content |
|---|---|---|
| `draw` | :29 | One shared computation for Core opcodes 9 and 25, parameterized by `Bucket` (authority / cash / total offsets). |
| `insurance_draw`, `buffer_draw` | :57, :58 | `handleWithdrawInsurance = draw insurance := rfl`, and the same for buffer. This is a real definitional check against the production handlers. |
| `Checks` | :73 | The handler's guards, on the callee input state `s`. |
| `reaches_transfer` | :124 | Under `Checks`, `draw` reduces to the signed transfer on the `staged` state (after three subtractions). |
| `dispatch_draw` | :160 | `Core.dispatch = draw (bucket k)` under a valid serialization and the opcode byte. |
| `Payment` (CDF) | :173 | `TransferInputsGeneral` on `staged` (with `cpiHandler := defaultCpiHandler`), seed span, vault PDA derivation, off-curve. |
| `dispatch_paid` | :181 | `Core.dispatch = .ok () t`, SPL debit and credit, and baseline refresh. |
| `data_only` | :231 | The whole run writes only account-data bytes (`DataByte`). |
| `linked_paid` | :248 | The linked handler returns `(0, commitCpiCalleeWritable …)`, using `depth_success`. |
| `Inputs` | :284 | `safe`, `bounds`, `sizes`, `ready : ∀ s, marshal = some s → Checks s ∧ Payment s`. |
| `invoke` | :294 | Nested success, `cpiDataLensValid`, `cpiCommittedWritebackOk`, zero data increase, budget. |

The CDF docstring (:10-11) says "No success or post-state of either program appears among the inputs". That is
accurate: no premise says Core or SPL returns `ok`. But `Payment.accounts.baseline` is a predicate on Core's own
mid-run memory (see §2).

### `PromiseInsBufWithdrawFwd.lean` (+66/−13)

- **`CoreReady` is split.** `CoreCaller` (:426) holds the eight caller fields that were in `CoreReady` before, with
  identical text. `CoreReady` (:439) `extends CoreCaller` and keeps only `callee` (:440).
  - This is a field-identical refactor. The structure text changed and no ledger fingerprint moved. The 10 insurance
    rows pin no new names (`-` in `replacements.tsv`), so nothing in the ledger tracks `CoreReady`.
- **`call_geometry` (:509)** is the factored-out `serialized_geometry` block from `paid_change`. It is a pure refactor.
- **`DebitInputs` (:630)**: `∀ u, CpiInvokeSpec v u … → packet bytes → cpiPrivilegesValid → CDF.Inputs … u.mem (inv u) kind`.
- **`CoreCaller.ready` (:636)**: `Entry → AtCore → CoreCaller → Registered → runtime → DebitInputs → CoreReady`.
- **`Settlement.of_inputs` (:755)**: `Settlement → Entry → LedgerFunds c → CallKeys b → ∃ site, AtCore ∧ (CoreCaller
  site → DebitInputs site → Payment)`. Here `runtime` is supplied from `reach.2.2.1.1` (AtCore), and `Registered` is
  supplied from `Payment`'s own antecedent.
- **Callers.** A grep for `of_inputs|CoreCaller.ready|DebitInputs` finds only the definitions and the single internal
  use of `CoreCaller.ready` inside `of_inputs` (IBW:763). Of the docs, only PROOFS (:1058, :1497, :1581) and README
  (:681) link them. README:681 says `of_inputs` discharges the nested call "from the serialized account checks". That
  hides the staged-state `baseline`, `budget` and caller-slot facts. PROOFS §6.9 states them correctly.

## 2. Premises of the end-to-end withdraw statement

There is still **no single shipped head theorem**. The strongest statement a user can assemble is
`Settlement.of_inputs (linked_withdraw b h tag nd) h.toEntry funded keys`. This composition is not in the tree; it is
done by hand here. For the delayed path, the inner statement is `delayed_settlement`'s `Settlement`, under the
post-wait chain `next`.

Classes:

- **PRE** — a fact on the entry serialized state (`start` / `b.sPre`) or the pre-tx chain `c`; checkable before the
  transaction.
- **CFG** — a fact about the program registry and runtime configuration, not about account state.
- **MID** — a fact on an existential or intermediate state produced by the handler (site / CPI wire / marshalled
  callee / staged). Computable in principle, but not derived from PRE.
- **POST** — an assumption about runtime or other-program behaviour, or about a post-state.

### 2a. 329a9a1 composed premise list (linked_withdraw ∘ of_inputs)

| # | Premise | Location | Class | Status |
|---|---|---|---|---|
| 1 | `Ready start …` (`Entry` + enough/covered/mature/payable/floor) | IBW:124 (`Entry` :96) | PRE | unchanged |
| 2 | `tag : opcode byte = 2` | IBW:787 | PRE | unchanged |
| 3 | `nd : b.nonDup mk` | IBW:788 | PRE | unchanged |
| 4 | `LedgerFunds c` | IBW:756 (`of_ledger` :746) | PRE (initial-ledger fact) | unchanged from b6cec87; along a trace it needs per-step `NativeAccounting` (REVIEW-33dcebd §1) |
| 5 | `CallKeys b` (7 forwarded keys exist in `c`) | IBW:688 | PRE | unchanged |
| 6 | `Registered pid reg fb caller stack` | IBW:618; antecedent of `Payment` :724 | CFG | unchanged |
| 7 | `runtime : site.cpiHandler = linkedCore …` | IBW:639 | — | **discharged** from `AtCore` (:763, `reach.2.2.1.1`) |
| 8 | `CoreCaller site`: `caller`, `distinct`, `writable`, `slots`, `pid`, `pda`, `curve`, `base` | IBW:426-436 | MID (site) | unchanged; it was 8 of the 9 `CoreReady` fields |
| 9 | `DebitInputs site` → `Inputs.safe` (no indirect reentrancy) | CDF:285 | CFG (call stack; with a nonempty stack, `isIndirectReentrancy` reads only `stack` and `pid`, lean-svm `CalleeLinkDepth.lean@bf70fd8:52`) | **new** |
| 10 | → `Inputs.bounds` (`CpiCalleeMarshalBounds u.mem inv`) | CDF:286 | MID (wire `u`) | **new** |
| 11 | → `Inputs.sizes` (info dataLen = serialized len ∧ ≤ MAX) | CDF:287-288 | MID (wire `u`) | **new** |
| 12 | → `Inputs.ready` → `Checks s` on the marshalled callee state: valid serialization, signer, writable, owned/magic/size for dex and market, dex key, authority ≠ 0 and = signer, `token = splTokenProgId`, mint and vault keys and owners, dest ≠ vault, amount > 0, `cash`, **`total` (on `firstDebit`)**, **`balance` (on `secondDebit`)** | CDF:73-96 | MID (callee) | **new**. Mostly the PRE `Entry` facts transported through the marshal, but nothing transports them. `total` and `balance` are Core-side solvency guards on intermediate states and are not implied by `Ready`. |
| 13 | → `Inputs.ready` → `CDF.Payment.accounts` (`TransferInputsGeneral` on `staged`): spans, owners, sizes, init flags, mints, **`sourceNonNative` / `destNonNative`**, authority, delegate, distinctness and disjointness, `debit` / `credit` bounds, **`budget`**, **`baseline` (runtime `cpiDirectDiffValid` accepts Core's three ledger writes)**, **`directMode`**, **`callerSlots` / `*SlotOk`** | CDF:174-175; lean-svm `ConstructiveAuto.lean@bf70fd8:764` | MID (staged); `baseline` is effectively POST-of-own-writes | **new** |
| 14 | → `CDF.Payment.seed` / `derived` (vault PDA from the dex key and bump in `staged`) / `curve` | CDF:176-179 | MID (staged) | **new** |
| 15 | Destination credit antecedents: Core ∈ `linked`, `accKey slot 8 = splTokenProgId`, `nonDup dest`, size 165 | IBW:730-732 | PRE / CFG | unchanged |
| — | `CoreReady.callee` (nested Core success) | IBW:440 | was POST | **replaced** by #9–#14 on the `of_inputs` route; still a premise of the shipped `Settlement` |
| — | `FundedSite` | IBW:500 | was MID | **replaced** by #4–#5 on the `of_ledger` / `of_inputs` route; still a premise of the shipped `Settlement` |

`delayed_settlement` (IBW:865) adds `S`, `signed`, `auth`, `Funded c req`, `RequestReady`, `idle` (request tx,
PRE on `c`) and, under `∀ b` on `next`: `Entry`, tag, `b.key rec`, two `nonDup`, `le`, `value`, `floor` (PRE on the
post-wait state). To apply `of_inputs` there, `LedgerFunds next` is needed, and nothing composes
`LedgerFunds.commit` across the request (REVIEW-33dcebd §2, unchanged).

### 2b. Comparison with the 33dcebd list

| 33dcebd premise | 329a9a1 |
|---|---|
| `CoreReady.callee` (nested Core success, POST) | **Derivable** (`CoreCaller.ready`) from MID `DebitInputs`. No longer an assumption about Core's behaviour, but not PRE. **Unapplied** in the shipped theorems. |
| `FundedSite` (MID) | Unchanged: dischargeable via `of_ledger` (PRE `LedgerFunds` + `CallKeys`), unapplied. |
| `CallKeys` (PRE) | Unchanged. |
| `NativeAccounting` (per Core step, POST relation) | Unchanged: `PromiseCoreCompiledBridge` has no hunk. This route also adds `sourceNonNative` / `destNonNative`, so native-mint DEXes are outside it entirely. |
| `token` (external SPL step, model axiom) | Unchanged. |
| `Registered` (CFG) | Unchanged. |
| `CoreCaller` fields (MID; were inside `CoreReady`) | Unchanged, now named separately. |
| — | **New MID:** `DebitInputs` (#9–#14). |

### 2c. Notable new MID facts

- **`baseline`** (`TransferInputsGeneral.baseline` on `staged`).
  - The callee's baseline is `some` (`dispatch_paid` takes `base`), so this obligation is live. It says the runtime's
    direct-write diff check accepts Core's own three writes to dex and market data before the token CPI.
  - For accounts Core owns, this should follow from ownership and writability, but nothing derives it. CDF:10 says so:
    "the runtime must accept the direct ledger writes before the token CPI".
- **`Checks.token : accKey slot 6 = splTokenProgId`.** `Entry.token` (IBW:118) admits Token-2022. This route covers
  classic SPL only.
- **`total` / `balance`.** If the DEX `totalInsurance` / `totalBuffer` or `vaultBalance` is below the amount, Core
  rejects. These are genuine conditions, not slop. But they are stated on `firstDebit` / `secondDebit` rather than on
  the entry DEX record. They are DEX-level solvency facts and would come from the world invariant on `c`, not from
  `Entry`.
- **There is no non-vacuity witness.** Nothing shows that `DebitInputs` is satisfiable for a concrete withdrawal.

## 3. Ledger verdicts

**Rule** (REVIEW-1618a1f §1, carried forward): a row is restored only if a head theorem whose premises are all
pre-state (or configuration) implies the old statement. The baselines (`*_payment_exists`, `*_end_to_end`,
`ins_withdraw_dispatch_end_to_end`) were unconditional existence claims.

- **There is no such head theorem.**
  1. `of_inputs` / `CoreCaller.ready` have no caller, and the shipped `linked_withdraw` / `delayed_settlement` still
     carry `CoreReady →` and `FundedSite →`.
  2. Even composed by hand, the premises include `CoreCaller` and `DebitInputs` on existential intermediate states
     (#8, #10–#14). That is the same class as `FundedSite`, which rule 1 already rejected.
  3. On the delayed path, `LedgerFunds next` is not composed.
- **The 10 insurance/buffer exit rows stay WEAKER.** Their residual text is refreshed in `make_replacements.py`,
  section `33dcebd..329a9a1`:
  - `TypedCertifiedInsuranceModule.certified_insuranceModule_withdraw_{buffer,insurance}_payment_exists`;
  - `TypedCoreCpiDischarge.handleWithdraw{Buffer,Insurance,K,}_end_to_end`;
  - `TypedInsDelayedExitBridge.ins_withdraw_dispatch_end_to_end`;
  - `TypedInsWithdrawPayment.handleWithdrawK_payment_exists`;
  - `TypedEntrypointDispatch.insurance_withdraw_{buffer,insurance}_payment_exists`.
- **The 7 vault rows are unchanged.** `PromiseVaultPayFwd` has no hunk. `Admitted` (nested Core success),
  `CalleeFunds` and the three destination survival facts are still premises. `CDF` is insurance/buffer only; there is
  no vault twin.
- **No other fingerprint moved.** Checker before and after the pin refresh: 21 / 0 / 0 / 193 / 546.

## 4. lean-svm a942c29 → bf70fd8

One commit, "Prove signed SPL transfers and zero-growth writeback inside linked calls". It is +203/−20:

| File | +/− | Change |
|---|---|---|
| `ConstructiveAuto.lean` | +53/−13 | New `invoke_baseline`. The private `transferInvokeSignedGeneral` now takes `TransferInputsGeneral {s with cpiHandler := defaultCpiHandler}` plus `spl` (the handler agrees with SPL on SPL invocations), and adds a baseline-refresh conjunct. New public `tokenTransferCheckedSigned_succeeds_linked`. `tokenTransferCheckedSigned_succeeds_general` is **reproved through `_linked` with an identical statement** (checked line by line). |
| `TxForward.lean` | +18/−7 | New `strict7_of_valid`. `fwd_parseStrict7` is **reproved through it with an identical statement**. |
| `CpiSlotEffect.lean` | +132/−0 | New: `DataByte`, `Region.word`, `data_headers`, `refreshed_valid`, `committed_headers`, `data_commit`, `depth_success`. |

- **Untouched:** `CheckedDispatch.lean`, `CertifiedAdmissibility.lean`, `World.lean` (`commitTx`) and every
  `Compiler/*` file.
- **No `def` or `structure` changed.** `TransferInputsGeneral` and `TransferInputs` are unchanged. The only removed
  lines are proof bodies and two signatures of private or reproved theorems.
- **No changed definition is reached by a ledger row.**
- **Forbidden constructs:** none were added in either repo (diff grep for
  `axiom`/`sorry`/`admit`/`native_decide`/`partial`/`unsafe`).
- **`depth_success`** (`CpiSlotEffect.lean@bf70fd8:273`) takes the callee `run` result and `cpiDirectDiffValid` as
  hypotheses. `linked_paid` supplies both from `dispatch_paid` and `refreshed_valid`, so nothing is assumed there.

## 5. LOC

- **Verify: 41,594 → 41,971 (+377)**, measured with `git grep -c ""` over `Percolator/Verify/*.lean`.
  - `PromiseCoreDebitFwd` +324 (new);
  - `PromiseInsBufWithdrawFwd` +53 net (+66/−13).
  - INVARIANTS:17, PROOFS:33 and README:16 state the same 41,971 in 98 files.
- Since f216be7 the total is **+552** (41,419 → 41,971). The stack is now **1,971 over the 40K goal**.
- **The code is substantive, not bloat.** It is a real forward proof of Core opcodes 9/25 inside a linked CPI. The
  sharing of the two opcodes via `draw` is the right shape.
- **However, the 324 lines buy a lemma with no caller.** No user-facing theorem got stronger. That is acceptable as
  progress toward #227 item 2, but per the proof-size goal it should not grow further before it is wired in.

## 6. Open items

1. **Wire `of_inputs` into a shipped head theorem.** Restate `linked_withdraw` / `delayed_settlement` (or add
   corollaries) without `CoreReady →` / `FundedSite →`. For the delayed path, derive `LedgerFunds next` via
   `LedgerFunds.commit` across the request.
2. **Derive `CoreCaller` and `DebitInputs` from PRE facts.**
   - The keys, owners, magic, sizes, authority, PDA and token-account fields are all PRE facts on `start` that survive
     the module's own writes (pool/receipt only) and the marshal. A frame lemma from `Entry` + `b.acct` to `Checks` /
     `Payment` on the marshalled state would make the head theorem PRE-only.
   - `baseline` needs a lemma that the runtime accepts writes by an owning, writable program.
   - Only then can the 10 rows be reconsidered.
3. **Non-vacuity:** provide a concrete linked-withdrawal witness. PROOFS:1063-1064 acknowledges this.
4. **Token-2022 and native mint:** `Checks.token` and `sourceNonNative` / `destNonNative` exclude them. This should be
   documented as a scope limit of the derived route.
5. **Vault twin:** the vault `Admitted` (nested success) and `CalleeFunds` are untouched.
6. Carried over from REVIEW-33dcebd: per-step `NativeAccounting`, the external SPL `token` model axiom, the
   `LedgerTrace.safety` docstring, and #226 item 9.

### #227 after 329a9a1

| Item | Status |
|---|---|
| 1 | **Partial**: the native-reserve half is relocated (unchanged). |
| 2 (insurance/buffer) | **Survival discharged.** `FundedSite` and `CoreReady.callee` are both *derivable* (`of_ledger`, `of_inputs`), with no shipped caller. `of_inputs` rests on MID `CoreCaller` + `DebitInputs`. |
| 2 (vault) | `Admitted`, `CalleeFunds` and the destination survival facts are still assumed. |
| 3 | Unchanged. |

## Files

- `proof-ledger/REVIEW-329a9a1.md` (this file).
- `proof-ledger/make_replacements.py`: new section `33dcebd..329a9a1`, which refreshes the residual text of the 10
  insurance/buffer WEAKER rows.
- `proof-ledger/replacements.tsv`: regenerated, with pins at 329a9a1.
